import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { projectCompanyDispatchState } from './company-dispatch-projector'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import { getCompanyBoardPaths } from './company-board-paths'
import { readAllCompanyEvents } from './company-board-store'
import { projectCompanyTasks } from './company-task-projector'
import {
  CompanyWorkerIntentSpool,
  signCompanyWorkerIntent,
} from './company-worker-event-intent'
import type {
  CompanyWorkerIntent,
  UnsignedCompanyWorkerIntentV2,
} from './company-worker-event-intent'
import type { CompanyEventDraft } from './company-event-writer'

const CLAIM_NOW = Date.parse('2026-07-18T08:00:00.000Z')
const MAC_KEY = Buffer.alloc(32, 17)

function fixture(nowMs = 1_000, leaseDurationMs = 30_000) {
  const root = mkdtempSync(join(tmpdir(), 'company-dispatch-writer-'))
  const paths = getCompanyBoardPaths(root)
  const hostStore = new CompanyHostControlStore(paths.hostControl)
  hostStore.claim('mini', nowMs, leaseDurationMs)
  const writer = new CompanyEventWriter(root, hostStore, 'mini', 1)
  return { root, paths, writer }
}

function created(): CompanyEventDraft {
  return {
    eventType: 'task.created',
    actorId: 'mini',
    teamId: 'mac-studio',
    nodeId: 'mini',
    taskId: 'TASK-001',
    runId: null,
    occurredAt: '2026-07-18T08:00:00.000Z',
    payload: {
      level: 'worker',
      parentTaskId: null,
      source: 'dashboard',
      title: 'Central dispatch task',
    },
  }
}

function assigned(): CompanyEventDraft {
  return {
    eventType: 'task.assigned',
    actorId: 'mini',
    teamId: 'mac-studio',
    nodeId: 'mini',
    taskId: 'TASK-001',
    runId: null,
    occurredAt: '2026-07-18T08:00:00.000Z',
    payload: { workerId: 'mac-pm', executionNodeId: 'mac-studio' },
  }
}

function claimed(
  overrides: Partial<Extract<CompanyEventDraft, { eventType: 'task.dispatch_claimed' }>> = {},
): CompanyEventDraft {
  return {
    eventType: 'task.dispatch_claimed',
    actorId: 'mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: 'TASK-001',
    runId: 'run-001',
    occurredAt: '2026-07-18T08:00:00.000Z',
    payload: {
      requestId: 'dispatch-request-001',
      claimId: 'dispatch-claim-001',
      claimEpoch: 1,
      workerId: 'mac-pm',
      nodeId: 'mac-studio',
      runId: 'run-001',
      expiresAt: '2026-07-18T08:00:30.000Z',
    },
    ...overrides,
  } as CompanyEventDraft
}

function claimedWorkerIntent(
  overrides: Partial<
    Extract<UnsignedCompanyWorkerIntentV2, { eventType: 'task.transitioned' }>
  > = {},
) {
  return signCompanyWorkerIntent(
    {
      schemaVersion: 2,
      intentId: 'intent-mac-claim-001',
      companyId: 'minisoft-ai',
      workerId: 'mac-pm',
      actorId: 'mac-pm',
      teamId: 'mac-studio',
      nodeId: 'mac-studio',
      taskId: 'TASK-001',
      runId: 'run-001',
      occurredAt: '2026-07-18T08:00:05.000Z',
      dispatch: { claimId: 'dispatch-claim-001', claimEpoch: 1 },
      eventType: 'task.transitioned',
      payload: {
        from: 'queued',
        to: 'claimed',
        revision: 0,
        reason: null,
      },
      ...overrides,
    },
    MAC_KEY,
  )
}

describe('CompanyEventWriter dispatch authority integration', () => {
  it('commits a Mini claim only after task and dispatch projections agree', () => {
    const { root, writer } = fixture()
    writer.append(created(), 1_100)
    writer.append(assigned(), 1_200)
    const claimEvent = writer.append(claimed(), 1_300)
    const history = readAllCompanyEvents(root)

    expect(claimEvent).toMatchObject({
      eventType: 'task.dispatch_claimed',
      sequence: 3,
      actorId: 'mini',
      nodeId: 'mini',
    })
    expect(projectCompanyDispatchState(history).claims[0]).toMatchObject({
      claimEpoch: 1,
      workerId: 'mac-pm',
      nodeId: 'mac-studio',
      status: 'active',
    })
  })

  it('commits only a fresh exact V2 fence and keeps exact replay idempotent after release', () => {
    const { root, paths, writer } = fixture(CLAIM_NOW, 60_000)
    writer.append(created(), CLAIM_NOW + 100)
    writer.append(assigned(), CLAIM_NOW + 200)
    writer.append(claimed(), CLAIM_NOW + 300)
    const spool = new CompanyWorkerIntentSpool<CompanyWorkerIntent>(
      paths.workerIntentSpool,
      () => MAC_KEY,
    )
    const fresh = claimedWorkerIntent()
    spool.enqueue(fresh)
    const committed = writer.ingestWorkerIntent(
      fresh,
      spool,
      CLAIM_NOW + 5_000,
    )
    expect(committed).toMatchObject({
      eventType: 'task.transitioned',
      sequence: 4,
      actorId: 'mac-pm',
    })
    expect(projectCompanyTasks(readAllCompanyEvents(root))[0].status).toBe(
      'claimed',
    )

    const beforeRejected = readFileSync(paths.eventHistory, 'utf8')
    expect(() =>
      writer.ingestWorkerIntent(
        claimedWorkerIntent({
          intentId: 'intent-mac-claim-wrong-epoch',
          dispatch: { claimId: 'dispatch-claim-001', claimEpoch: 2 },
          payload: {
            from: 'claimed',
            to: 'planning',
            revision: 1,
            reason: null,
          },
        }),
        spool,
        CLAIM_NOW + 6_000,
      ),
    ).toThrow('Dispatch claim identity is fenced')
    expect(() =>
      writer.ingestWorkerIntent(
        claimedWorkerIntent({
          intentId: 'intent-mac-claim-expired',
          occurredAt: '2026-07-18T08:00:31.000Z',
          payload: {
            from: 'claimed',
            to: 'planning',
            revision: 1,
            reason: null,
          },
        }),
        spool,
        CLAIM_NOW + 31_000,
      ),
    ).toThrow('expired')
    expect(readFileSync(paths.eventHistory, 'utf8')).toBe(beforeRejected)

    writer.append(
      {
        eventType: 'task.dispatch_released',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'TASK-001',
        runId: 'run-001',
        occurredAt: '2026-07-18T08:00:10.000Z',
        payload: {
          claimId: 'dispatch-claim-001',
          claimEpoch: 1,
          reason: 'completed',
        },
      },
      CLAIM_NOW + 10_000,
    )
    expect(
      writer.ingestWorkerIntent(fresh, spool, CLAIM_NOW + 11_000).sequence,
    ).toBe(4)
    expect(readAllCompanyEvents(root)).toHaveLength(5)
  })

  it('rejects unauthorized or wrong-epoch dispatch events before history mutation', () => {
    const { root, paths, writer } = fixture()
    writer.append(created(), 1_100)
    writer.append(assigned(), 1_200)
    const before = readFileSync(paths.eventHistory, 'utf8')

    expect(() =>
      writer.append(
        claimed({ actorId: 'mac-pm', teamId: 'mac-studio', nodeId: 'mac-studio' }),
        1_300,
      ),
    ).toThrow('require Mini central authority')
    expect(readFileSync(paths.eventHistory, 'utf8')).toBe(before)

    expect(() =>
      writer.append(
        claimed({
          payload: { ...claimed().payload, claimEpoch: 2 },
        } as Partial<Extract<CompanyEventDraft, { eventType: 'task.dispatch_claimed' }>>),
        1_301,
      ),
    ).toThrow('epoch is not the next task epoch')
    expect(readFileSync(paths.eventHistory, 'utf8')).toBe(before)
    expect(readAllCompanyEvents(root)).toHaveLength(2)
  })

  it('rejects task assignment or terminal transition that diverges an active claim', () => {
    const { root, paths, writer } = fixture()
    writer.append(created(), 1_100)
    writer.append(assigned(), 1_200)
    writer.append(claimed(), 1_300)
    const before = readFileSync(paths.eventHistory, 'utf8')

    expect(() =>
      writer.append(
        {
          eventType: 'task.assigned',
          actorId: 'mini',
          teamId: 'mini',
          nodeId: 'mini',
          taskId: 'TASK-001',
          runId: null,
          occurredAt: '2026-07-18T08:00:01.000Z',
          payload: { workerId: 'builder-mini', executionNodeId: 'mini' },
        },
        1_400,
      ),
    ).toThrow('Active dispatch claim diverges')
    expect(readFileSync(paths.eventHistory, 'utf8')).toBe(before)

    expect(() =>
      writer.append(
        {
          eventType: 'task.transitioned',
          actorId: 'mini',
          teamId: 'mini',
          nodeId: 'mini',
          taskId: 'TASK-001',
          runId: 'run-001',
          occurredAt: '2026-07-18T08:00:01.000Z',
          payload: {
            from: 'queued',
            to: 'cancelled',
            revision: 0,
            reason: 'operator',
          },
        },
        1_401,
      ),
    ).toThrow('Active dispatch claim diverges')
    expect(readFileSync(paths.eventHistory, 'utf8')).toBe(before)
    expect(readAllCompanyEvents(root)).toHaveLength(3)

    writer.append(
      {
        eventType: 'task.dispatch_released',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'TASK-001',
        runId: 'run-001',
        occurredAt: '2026-07-18T08:00:01.000Z',
        payload: {
          claimId: 'dispatch-claim-001',
          claimEpoch: 1,
          reason: 'cancelled',
        },
      },
      1_402,
    )
    writer.append(
      {
        eventType: 'task.transitioned',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'TASK-001',
        runId: 'run-001',
        occurredAt: '2026-07-18T08:00:02.000Z',
        payload: {
          from: 'queued',
          to: 'cancelled',
          revision: 0,
          reason: 'operator',
        },
      },
      1_403,
    )
    const finalHistory = readAllCompanyEvents(root)
    expect(projectCompanyTasks(finalHistory)[0].status).toBe('cancelled')
    expect(projectCompanyDispatchState(finalHistory).claims[0].status).toBe(
      'released',
    )
  })

  it('reassigns task execution and fencing epoch in one authoritative event', () => {
    const { root, writer } = fixture()
    writer.append(created(), 1_100)
    writer.append(assigned(), 1_200)
    writer.append(claimed(), 1_300)
    writer.append(
      {
        eventType: 'task.dispatch_reassigned',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'TASK-001',
        runId: 'run-002',
        occurredAt: '2026-07-18T08:00:30.000Z',
        payload: {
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
      },
      1_400,
    )
    const history = readAllCompanyEvents(root)

    expect(projectCompanyTasks(history)[0]).toMatchObject({
      assignedWorkerId: 'builder-mini',
      executionNodeId: 'mini',
    })
    expect(projectCompanyDispatchState(history).claims).toMatchObject([
      { claimEpoch: 1, status: 'expired', nodeId: 'mac-studio' },
      { claimEpoch: 2, status: 'active', nodeId: 'mini' },
    ])
    expect(history).toHaveLength(4)
  })
})
