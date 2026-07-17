import { describe, expect, it } from 'vitest'
import { signCompanyEvent } from './company-event-spool'
import {
  CompanyEventReplicationError,
  planCompanyEventReplication,
} from './company-event-replication'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'

function event(
  sequence: number,
  hostEpoch: number,
  checksumHost: 'mac-studio' | 'mini' = hostEpoch === 1
    ? 'mac-studio'
    : 'mini',
  eventId = `${checksumHost}:${hostEpoch}:${sequence}`,
): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    companyId: 'minisoft-ai',
    eventId,
    sequence,
    hostEpoch,
    actorId: checksumHost,
    teamId: checksumHost,
    nodeId: checksumHost,
    taskId: null,
    runId: 'HOST-004C',
    occurredAt: new Date(10_000 + sequence).toISOString(),
    eventType: 'worker.heartbeat',
    payload: {
      workerId: checksumHost,
      status: 'working',
      lastSeen: new Date(10_000 + sequence).toISOString(),
    },
  })
}

const OBSERVED_AT = new Date(20_000).toISOString()

describe('planCompanyEventReplication', () => {
  it('returns empty converged checkpoints for two empty histories', () => {
    expect(planCompanyEventReplication([], [], OBSERVED_AT)).toEqual({
      schemaVersion: 1,
      authoritative: {
        schemaVersion: 1,
        hostId: 'mini',
        lastSequence: 0,
        lastEventChecksum: null,
        observedAt: OBSERVED_AT,
      },
      returning: {
        schemaVersion: 1,
        hostId: 'mac-studio',
        lastSequence: 0,
        lastEventChecksum: null,
        observedAt: OBSERVED_AT,
      },
      pendingSyncCount: 0,
      missingEvents: [],
    })
  })

  it('plans only the missing authoritative suffix for an exact replica prefix', () => {
    const first = event(1, 1)
    const second = event(2, 2)
    const third = event(3, 2)

    const plan = planCompanyEventReplication(
      [first, second, third],
      [first],
      OBSERVED_AT,
    )

    expect(plan.pendingSyncCount).toBe(2)
    expect(plan.missingEvents).toEqual([second, third])
    expect(plan.authoritative).toMatchObject({
      hostId: 'mini',
      lastSequence: 3,
      lastEventChecksum: third.checksum,
    })
    expect(plan.returning).toMatchObject({
      hostId: 'mac-studio',
      lastSequence: 1,
      lastEventChecksum: first.checksum,
    })
  })

  it('reports exact replicas as converged without replay work', () => {
    const history = [event(1, 1), event(2, 2)]
    const plan = planCompanyEventReplication(history, history, OBSERVED_AT)
    expect(plan.pendingSyncCount).toBe(0)
    expect(plan.missingEvents).toEqual([])
    expect(plan.authoritative.lastEventChecksum).toBe(
      plan.returning.lastEventChecksum,
    )
  })

  it('fails closed when the returning history diverges at an existing sequence', () => {
    const authoritative = [event(1, 1), event(2, 2)]
    const divergent = [event(1, 1), event(2, 2, 'mac-studio')]

    expect(() =>
      planCompanyEventReplication(authoritative, divergent, OBSERVED_AT),
    ).toThrow(CompanyEventReplicationError)
  })

  it('fails closed when the returning replica is ahead', () => {
    expect(() =>
      planCompanyEventReplication(
        [event(1, 1)],
        [event(1, 1), event(2, 2)],
        OBSERVED_AT,
      ),
    ).toThrow('Returning event history is ahead of authoritative history')
  })

  it.each([
    {
      name: 'authoritative sequence gap',
      authoritative: [event(1, 1), event(3, 2)],
      returning: [event(1, 1)],
    },
    {
      name: 'returning sequence gap',
      authoritative: [event(1, 1), event(2, 2), event(3, 2)],
      returning: [event(1, 1), event(3, 2)],
    },
    {
      name: 'host epoch regression',
      authoritative: [event(1, 2), event(2, 1)],
      returning: [],
    },
  ])('rejects $name', ({ authoritative, returning }) => {
    expect(() =>
      planCompanyEventReplication(authoritative, returning, OBSERVED_AT),
    ).toThrow(CompanyEventReplicationError)
  })

  it('rejects duplicate event IDs in either history', () => {
    const first = event(1, 1)
    const second = event(2, 2)
    const duplicateId = event(2, 2, 'mini', first.eventId)

    expect(() =>
      planCompanyEventReplication([first, duplicateId], [], OBSERVED_AT),
    ).toThrow('Authoritative event history contains duplicate event IDs')
    expect(() =>
      planCompanyEventReplication(
        [first, second],
        [first, duplicateId],
        OBSERVED_AT,
      ),
    ).toThrow('Returning event history contains duplicate event IDs')
  })

  it('rejects host epoch zero', () => {
    expect(() =>
      planCompanyEventReplication([event(1, 0)], [], OBSERVED_AT),
    ).toThrow('Authoritative event history host epochs must be monotonic')
  })

  it('rejects tampered events and invalid observation timestamps', () => {
    const valid = event(1, 1)
    expect(() =>
      planCompanyEventReplication(
        [{ ...valid, actorId: 'tampered' }],
        [],
        OBSERVED_AT,
      ),
    ).toThrow(CompanyEventReplicationError)
    expect(() => planCompanyEventReplication([], [], 'not-a-date')).toThrow(
      'Replication observation timestamp is invalid',
    )
  })

  it('rejects a checksum-tampered returning event', () => {
    const valid = event(1, 1)
    expect(() =>
      planCompanyEventReplication(
        [valid],
        [{ ...valid, actorId: 'tampered' }],
        OBSERVED_AT,
      ),
    ).toThrow(CompanyEventReplicationError)
  })

  it('rejects runtime non-array and malformed event boundaries', () => {
    expect(() =>
      planCompanyEventReplication(
        'not-an-array' as unknown as Array<CompanyEventEnvelopeV1>,
        [],
        OBSERVED_AT,
      ),
    ).toThrow('Authoritative event history must be an array')
    expect(() =>
      planCompanyEventReplication(
        [],
        [{} as CompanyEventEnvelopeV1],
        OBSERVED_AT,
      ),
    ).toThrow('Returning event 1 is invalid')
  })

  it('returns detached missing events that cannot mutate authoritative input', () => {
    const authoritative = [event(1, 1), event(2, 2)]
    const plan = planCompanyEventReplication(
      authoritative,
      [authoritative[0]],
      OBSERVED_AT,
    )

    plan.missingEvents[0].actorId = 'mutated'
    ;(plan.missingEvents[0].payload as { status: string }).status = 'offline'
    expect(authoritative[1].actorId).toBe('mini')
    expect(authoritative[1].payload).toMatchObject({ status: 'working' })
  })
})
