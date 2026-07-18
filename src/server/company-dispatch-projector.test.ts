import { describe, expect, it } from 'vitest'

import {
  InvalidCompanyDispatchProjectionError,
  projectCompanyDispatchState,
} from './company-dispatch-projector'
import {
  InvalidCompanyEventError,
  signCompanyEvent,
} from './company-event-spool'
import { projectCompanyTasks } from './company-task-projector'
import type {
  CompanyEventEnvelopeV1,
  CompanyEventType,
  JsonValue,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'

const START = '2026-07-18T08:00:00.000Z'
const EXPIRY = '2026-07-18T08:00:30.000Z'

type EventOverrides = Partial<
  Omit<UnsignedCompanyEventV1, 'eventType' | 'payload'>
>

function event(
  sequence: number,
  eventType: CompanyEventType,
  payload: JsonValue,
  overrides: EventOverrides = {},
): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    eventId: `event-${sequence}`,
    companyId: 'minisoft-ai',
    sequence,
    hostEpoch: 1,
    actorId: 'mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: 'TASK-001',
    runId: 'run-001',
    occurredAt: START,
    eventType,
    payload,
    ...overrides,
  } as UnsignedCompanyEventV1)
}

function taskHistory(): Array<CompanyEventEnvelopeV1> {
  return [
    event(
      1,
      'task.created',
      {
        level: 'worker',
        parentTaskId: null,
        source: 'dashboard',
        title: 'Dispatch test task',
      },
      { teamId: 'mac-studio', runId: null },
    ),
    event(
      2,
      'task.assigned',
      { workerId: 'mac-pm', executionNodeId: 'mac-studio' },
      { teamId: 'mac-studio', runId: null },
    ),
  ]
}

function claimedEvent(
  sequence = 3,
  overrides: Record<string, JsonValue> = {},
): CompanyEventEnvelopeV1 {
  return event(sequence, 'task.dispatch_claimed', {
    requestId: 'dispatch-request-001',
    claimId: 'dispatch-claim-001',
    claimEpoch: 1,
    workerId: 'mac-pm',
    nodeId: 'mac-studio',
    runId: 'run-001',
    expiresAt: EXPIRY,
    ...overrides,
  })
}

describe('authoritative Company dispatch event projector', () => {
  it('projects a Mini-issued claim, renewal, and release', () => {
    const state = projectCompanyDispatchState([
      ...taskHistory(),
      claimedEvent(),
      event(
        4,
        'task.dispatch_renewed',
        {
          claimId: 'dispatch-claim-001',
          claimEpoch: 1,
          expiresAt: '2026-07-18T08:00:40.000Z',
        },
        { occurredAt: '2026-07-18T08:00:10.000Z' },
      ),
      event(
        5,
        'task.dispatch_released',
        {
          claimId: 'dispatch-claim-001',
          claimEpoch: 1,
          reason: 'completed',
        },
        { occurredAt: '2026-07-18T08:00:11.000Z' },
      ),
    ])

    expect(state.claims).toHaveLength(1)
    expect(state.claims[0]).toMatchObject({
      requestId: 'dispatch-request-001',
      claimEpoch: 1,
      workerId: 'mac-pm',
      nodeId: 'mac-studio',
      renewedAt: '2026-07-18T08:00:10.000Z',
      expiresAt: '2026-07-18T08:00:40.000Z',
      status: 'released',
    })
  })

  it('atomically expires an elapsed Mac claim and reassigns a greater epoch', () => {
    const history = [
      ...taskHistory(),
      claimedEvent(),
      event(
        4,
        'task.dispatch_reassigned',
        {
          priorClaimId: 'dispatch-claim-001',
          priorClaimEpoch: 1,
          requestId: 'dispatch-request-002',
          claimId: 'dispatch-claim-002',
          claimEpoch: 2,
          workerId: 'builder-mini',
          nodeId: 'mini',
          runId: 'run-002',
          expiresAt: '2026-07-18T08:01:00.000Z',
        },
        { runId: 'run-002', occurredAt: EXPIRY },
      ),
    ]
    const state = projectCompanyDispatchState(history)

    expect(state.claims).toMatchObject([
      { claimEpoch: 1, status: 'expired', nodeId: 'mac-studio' },
      { claimEpoch: 2, status: 'active', nodeId: 'mini' },
    ])
    expect(projectCompanyTasks(history)[0]).toMatchObject({
      assignedWorkerId: 'builder-mini',
      executionNodeId: 'mini',
      updatedAt: EXPIRY,
    })
  })

  it('rejects non-Mini dispatch authority', () => {
    const maliciousReassignment = event(
      4,
      'task.dispatch_reassigned',
      {
        priorClaimId: 'dispatch-claim-001',
        priorClaimEpoch: 1,
        requestId: 'dispatch-request-002',
        claimId: 'dispatch-claim-002',
        claimEpoch: 2,
        workerId: 'builder-mini',
        nodeId: 'mini',
        runId: 'run-002',
        expiresAt: '2026-07-18T08:01:00.000Z',
      },
      {
        actorId: 'mac-pm',
        teamId: 'mac-studio',
        nodeId: 'mac-studio',
        runId: 'run-002',
        occurredAt: EXPIRY,
      },
    )
    expect(() =>
      projectCompanyTasks([
        ...taskHistory(),
        claimedEvent(),
        maliciousReassignment,
      ]),
    ).toThrow('Dispatch reassignment is not authorized')

    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(3, {}),
        event(
          4,
          'task.dispatch_released',
          {
            claimId: 'dispatch-claim-001',
            claimEpoch: 1,
            reason: 'operator',
          },
          { actorId: 'mac-pm', teamId: 'mac-studio', nodeId: 'mac-studio' },
        ),
      ]),
    ).toThrow('require Mini central authority')
  })

  it('rejects a claim that does not match authoritative task assignment', () => {
    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(3, { workerId: 'builder-mini', nodeId: 'mini' }),
      ]),
    ).toThrow('does not match a dispatchable task assignment')
  })

  it('rejects stale epochs, early reassignment, and mismatched run IDs', () => {
    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(3, { claimEpoch: 2 }),
      ]),
    ).toThrow('epoch is not the next task epoch')

    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(),
        event(
          4,
          'task.dispatch_reassigned',
          {
            priorClaimId: 'dispatch-claim-001',
            priorClaimEpoch: 1,
            requestId: 'dispatch-request-002',
            claimId: 'dispatch-claim-002',
            claimEpoch: 2,
            workerId: 'mac-pm',
            nodeId: 'mac-studio',
            runId: 'run-002',
            expiresAt: '2026-07-18T08:00:31.000Z',
          },
          { runId: 'run-002', occurredAt: '2026-07-18T08:00:01.000Z' },
        ),
      ]),
    ).toThrow('has not expired')

    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(3, { runId: 'different-run' }),
      ]),
    ).toThrow('runId does not match event envelope')
  })

  it('rejects uncertified workers and noncanonical authority time', () => {
    const history = taskHistory()
    history[1] = event(
      2,
      'task.assigned',
      { workerId: 'codex-mac', executionNodeId: 'mac-studio' },
      { teamId: 'mac-studio', runId: null },
    )
    expect(() =>
      projectCompanyDispatchState([
        ...history,
        claimedEvent(3, { workerId: 'codex-mac' }),
      ]),
    ).toThrow('does not match a dispatchable task assignment')

    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        event(
          3,
          'task.dispatch_claimed',
          {
            requestId: 'dispatch-request-001',
            claimId: 'dispatch-claim-001',
            claimEpoch: 1,
            workerId: 'mac-pm',
            nodeId: 'mac-studio',
            runId: 'run-001',
            expiresAt: EXPIRY,
          },
          { occurredAt: '2026-07-18T08:00:00Z' },
        ),
      ]),
    ).toThrow('occurredAt must be canonical UTC ISO')
  })

  it('rejects noncanonical time, forbidden nodes, and extra payload keys', () => {
    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(3, { expiresAt: '2026-07-18T08:00:30Z' }),
      ]),
    ).toThrow(InvalidCompanyEventError)

    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(3, { nodeId: 'ice' }),
      ]),
    ).toThrow('must be a dispatch node')

    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(3, { extra: true }),
      ]),
    ).toThrow('Invalid payload fields')
  })

  it('rejects terminal task claims and non-increasing event sequence', () => {
    const terminal = event(
      3,
      'task.transitioned',
      { from: 'queued', to: 'cancelled', revision: 0, reason: 'operator' },
      { runId: null },
    )
    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        terminal,
        claimedEvent(4),
      ]),
    ).toThrow(InvalidCompanyDispatchProjectionError)

    expect(() =>
      projectCompanyDispatchState([
        ...taskHistory(),
        claimedEvent(2),
      ]),
    ).toThrow('strictly increasing')
  })
})
