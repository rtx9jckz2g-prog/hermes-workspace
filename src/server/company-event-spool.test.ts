import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CompanyEventSpool,
  InvalidCompanyEventError,
  checksumCompanyEvent,
  signCompanyEvent,
  validateCompanyEvent,
} from './company-event-spool'
import type {
  CompanyEventEnvelopeV1,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'

const roots: Array<string> = []

type TransitionUnsigned = Extract<
  UnsignedCompanyEventV1,
  { eventType: 'task.transitioned' }
>

function unsigned(
  overrides: Partial<TransitionUnsigned> = {},
): TransitionUnsigned {
  return {
    schemaVersion: 1,
    eventId: 'evt-0001',
    companyId: 'minisoft-ai',
    sequence: 1,
    hostEpoch: 0,
    eventType: 'task.transitioned',
    actorId: 'codex-mac',
    teamId: 'mac-studio',
    nodeId: 'mac-studio',
    taskId: 'worker-1',
    runId: 'run-1',
    occurredAt: '2026-07-11T01:00:00.000Z',
    payload: {
      from: 'working',
      to: 'review_requested',
      revision: 0,
      reason: null,
    },
    ...overrides,
  }
}

function spool(): CompanyEventSpool {
  const root = mkdtempSync(join(tmpdir(), 'company-event-spool-'))
  roots.push(root)
  return new CompanyEventSpool(root)
}

afterEach(async () => {
  const { rmSync } = await import('node:fs')
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})

describe('company event validation', () => {
  it('signs and validates canonical event content', () => {
    const event = signCompanyEvent(unsigned())
    expect(validateCompanyEvent(event)).toEqual(event)
    expect(event.checksum).toMatch(/^[a-f0-9]{64}$/)
  })

  it('rejects non-allowlisted payload keys at any depth', () => {
    const valid = signCompanyEvent(unsigned())
    const { checksum: _checksum, ...unsignedMalformed } = {
      ...valid,
      payload: {
        ...valid.payload,
        safe: { api_token: 'must-not-enter-board' },
      } as unknown as TransitionUnsigned['payload'],
    }
    const malformed = {
      ...unsignedMalformed,
      checksum: checksumCompanyEvent(
        unsignedMalformed as unknown as UnsignedCompanyEventV1,
      ),
    }
    expect(() => validateCompanyEvent(malformed)).toThrow('Secret-like field')
  })

  it('rejects checksum tampering', () => {
    const event: CompanyEventEnvelopeV1 = {
      ...signCompanyEvent(unsigned()),
      payload: {
        from: 'working',
        to: 'done',
        revision: 0,
        reason: null,
      },
    }
    expect(() => validateCompanyEvent(event)).toThrow('checksum mismatch')
  })
})

describe('company event spool', () => {
  it('writes private atomic files and preserves sequence order', () => {
    const store = spool()
    const second = signCompanyEvent(
      unsigned({ eventId: 'evt-0002', sequence: 2 }),
    )
    const first = signCompanyEvent(unsigned())
    const firstPath = store.enqueue(second)
    store.enqueue(first)

    expect(statSync(firstPath).mode & 0o777).toBe(0o600)
    expect(readFileSync(firstPath, 'utf8')).toContain('"schemaVersion":1')
    expect(store.listPending().map((event) => event.eventId)).toEqual([
      'evt-0001',
      'evt-0002',
    ])
  })

  it('treats identical replay as idempotent', () => {
    const store = spool()
    const event = signCompanyEvent(unsigned())
    expect(store.enqueue(event)).toBe(store.enqueue(event))
    expect(store.listPending()).toHaveLength(1)
  })

  it('rejects conflicting replay of the same event ID', () => {
    const store = spool()
    store.enqueue(signCompanyEvent(unsigned()))
    const conflict = signCompanyEvent(
      unsigned({
        payload: {
          from: 'working',
          to: 'blocked',
          revision: 0,
          reason: 'dependency unavailable',
        },
      }),
    )
    expect(() => store.enqueue(conflict)).toThrow(InvalidCompanyEventError)
  })

  it('retains events until explicit acknowledgement', () => {
    const store = spool()
    store.enqueue(signCompanyEvent(unsigned()))
    expect(store.listPending()).toHaveLength(1)
    expect(store.acknowledge('evt-0001')).toBe(true)
    expect(store.listPending()).toEqual([])
    expect(store.acknowledge('evt-0001')).toBe(false)
  })
})
