import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_COMPANY_DISPATCH_CONTROLLER_POLICY,
  planCompanyDispatchController,
  runCompanyDispatchControllerOnce,
} from './company-dispatch-controller'
import { projectCompanyDispatchState } from './company-dispatch-projector'
import { CompanyEventWriter } from './company-event-writer'
import { signCompanyEvent } from './company-event-spool'
import { CompanyHostControlStore } from './company-host-control-store'
import {
  CompanyWorkerIntentSpool,
  signCompanyWorkerIntent,
} from './company-worker-event-intent'
import { getCompanyBoardPaths } from './company-board-paths'
import { readAllCompanyEvents } from './company-board-store'
import { projectCompanyTasks } from './company-task-projector'
import type {
  CompanyEventEnvelopeV1,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'
import type { CompanyEventDraft } from './company-event-writer'
import type { CompanyWorkerIntent } from './company-worker-event-intent'

const NOW = Date.parse('2026-07-18T09:00:00.000Z')
const REHEARSAL_MAC_KEY = Buffer.alloc(32, 41)

function event(sequence: number, draft: CompanyEventDraft): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    companyId: 'minisoft-ai',
    eventId: `controller-event-${sequence}`,
    sequence,
    hostEpoch: 1,
    eventType: draft.eventType,
    actorId: draft.actorId,
    teamId: draft.teamId,
    nodeId: draft.nodeId,
    taskId: draft.taskId,
    runId: draft.runId,
    occurredAt: draft.occurredAt ?? new Date(NOW).toISOString(),
    payload: draft.payload,
  } as UnsignedCompanyEventV1)
}

function taskHistory(withHeartbeat = false): Array<CompanyEventEnvelopeV1> {
  const events = [
    event(1, {
      eventType: 'task.created',
      actorId: 'mini',
      teamId: 'mac-studio',
      nodeId: 'mini',
      taskId: 'TASK-001',
      runId: null,
      occurredAt: '2026-07-18T08:59:00.000Z',
      payload: {
        level: 'worker',
        parentTaskId: null,
        source: 'dashboard',
        title: 'Takeover controller task',
      },
    }),
    event(2, {
      eventType: 'task.assigned',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: 'TASK-001',
      runId: null,
      occurredAt: '2026-07-18T08:59:00.000Z',
      payload: { workerId: 'mac-pm', executionNodeId: 'mac-studio' },
    }),
  ]
  if (withHeartbeat) {
    events.push(
      event(3, {
        eventType: 'worker.heartbeat',
        actorId: 'mac-pm',
        teamId: 'mac-studio',
        nodeId: 'mac-studio',
        taskId: null,
        runId: null,
        occurredAt: '2026-07-18T08:59:59.000Z',
        payload: {
          workerId: 'mac-pm',
          status: 'working',
          lastSeen: '2026-07-18T08:59:59.000Z',
        },
      }),
    )
  }
  return events
}

function macClaim(
  sequence: number,
  occurredAt: string,
  expiresAt: string,
): CompanyEventEnvelopeV1 {
  return event(sequence, {
    eventType: 'task.dispatch_claimed',
    actorId: 'mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: 'TASK-001',
    runId: 'run-mac-001',
    occurredAt,
    payload: {
      requestId: 'request-mac-001',
      claimId: 'claim-mac-001',
      claimEpoch: 1,
      workerId: 'mac-pm',
      nodeId: 'mac-studio',
      runId: 'run-mac-001',
      expiresAt,
    },
  })
}

describe('Company dispatch takeover controller', () => {
  it('prefers Mac only with a fresh truthful heartbeat', () => {
    const healthy = planCompanyDispatchController(taskHistory(true), NOW)
    expect(healthy).toMatchObject({
      action: 'append',
      reason: 'claim-preferred-worker',
      draft: {
        eventType: 'task.dispatch_claimed',
        payload: {
          claimEpoch: 1,
          workerId: 'mac-pm',
          nodeId: 'mac-studio',
        },
      },
    })

    const unhealthy = planCompanyDispatchController(taskHistory(false), NOW)
    expect(unhealthy).toMatchObject({
      action: 'append',
      reason: 'assign-fallback-worker',
      draft: {
        eventType: 'task.assigned',
        payload: { workerId: 'builder-mini', executionNodeId: 'mini' },
      },
    })

    const offline = taskHistory(true)
    offline[2] = event(3, {
      eventType: 'worker.heartbeat',
      actorId: 'mac-pm',
      teamId: 'mac-studio',
      nodeId: 'mac-studio',
      taskId: null,
      runId: null,
      occurredAt: '2026-07-18T08:59:59.000Z',
      payload: {
        workerId: 'mac-pm',
        status: 'offline',
        lastSeen: '2026-07-18T08:59:59.000Z',
      },
    })
    expect(planCompanyDispatchController(offline, NOW)).toMatchObject({
      reason: 'assign-fallback-worker',
    })

    const spoofedNode = taskHistory(true)
    spoofedNode[2] = event(3, {
      eventType: 'worker.heartbeat',
      actorId: 'mac-pm',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: null,
      runId: null,
      occurredAt: '2026-07-18T08:59:59.000Z',
      payload: {
        workerId: 'mac-pm',
        status: 'working',
        lastSeen: '2026-07-18T08:59:59.000Z',
      },
    })
    expect(planCompanyDispatchController(spoofedNode, NOW)).toMatchObject({
      reason: 'assign-fallback-worker',
    })
  })

  it('waits for Mac claim expiry, then atomically fences it to Mini', () => {
    const history = [
      ...taskHistory(false),
      macClaim(
        3,
        '2026-07-18T08:59:45.000Z',
        '2026-07-18T09:00:15.000Z',
      ),
    ]
    expect(planCompanyDispatchController(history, NOW)).toEqual({
      action: 'idle',
      reason: 'awaiting-preferred-claim-expiry',
    })

    const takeover = planCompanyDispatchController(history, NOW + 15_000)
    expect(takeover).toMatchObject({
      action: 'append',
      reason: 'preferred-claim-expired-takeover',
      draft: {
        eventType: 'task.dispatch_reassigned',
        payload: {
          priorClaimId: 'claim-mac-001',
          priorClaimEpoch: 1,
          claimEpoch: 2,
          workerId: 'builder-mini',
          nodeId: 'mini',
        },
      },
    })
    if (takeover.action !== 'append') throw new Error('takeover missing')
    const projectedHistory = [
      ...history,
      event(4, takeover.draft),
    ]
    expect(projectCompanyTasks(projectedHistory)[0]).toMatchObject({
      assignedWorkerId: 'builder-mini',
      executionNodeId: 'mini',
    })
    expect(projectCompanyDispatchState(projectedHistory).claims).toMatchObject([
      { claimEpoch: 1, status: 'expired', nodeId: 'mac-studio' },
      { claimEpoch: 2, status: 'active', nodeId: 'mini' },
    ])
  })

  it('fails closed instead of automatically recycling an expired Mini claim', () => {
    const initial = planCompanyDispatchController(taskHistory(false), NOW)
    if (initial.action !== 'append' || initial.draft.eventType !== 'task.assigned') {
      throw new Error('fallback assignment missing')
    }
    const assignedHistory = [...taskHistory(false), event(3, initial.draft)]
    const claim = planCompanyDispatchController(assignedHistory, NOW)
    if (claim.action !== 'append') throw new Error('fallback claim missing')
    const claimedHistory = [...assignedHistory, event(4, claim.draft)]
    expect(
      planCompanyDispatchController(claimedHistory, NOW + 30_000),
    ).toEqual({ action: 'idle', reason: 'fallback-claim-expired' })
  })

  it('is deterministic, immutable, and rejects malformed policy', () => {
    const history = taskHistory(true)
    const before = structuredClone(history)
    expect(planCompanyDispatchController(history, NOW)).toEqual(
      planCompanyDispatchController(history, NOW),
    )
    expect(history).toEqual(before)
    expect(() =>
      planCompanyDispatchController(history, NOW, {
        ...DEFAULT_COMPANY_DISPATCH_CONTROLLER_POLICY,
        claimTtlMs: 60_001,
      }),
    ).toThrow('policy is invalid')
    for (const invalidTime of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      8_640_000_000_000_001,
      8_640_000_000_000_000 -
        DEFAULT_COMPANY_DISPATCH_CONTROLLER_POLICY.claimTtlMs +
        1,
    ]) {
      expect(() =>
        planCompanyDispatchController(history, invalidTime),
      ).toThrow('Controller time is outside the supported Date range')
    }
  })

  it('rehearses isolated Mac Studio to Mini to Mac fencing and controlled failback', () => {
    const root = mkdtempSync(join(tmpdir(), 'dispatch-controller-drill-'))
    const paths = getCompanyBoardPaths(root)
    const hostStore = new CompanyHostControlStore(paths.hostControl)
    hostStore.claim('mini', NOW, 60_000)
    const writer = new CompanyEventWriter(root, hostStore, 'mini', 1)
    for (const item of taskHistory(true)) {
      writer.append(
        {
          eventType: item.eventType,
          actorId: item.actorId,
          teamId: item.teamId,
          nodeId: item.nodeId,
          taskId: item.taskId,
          runId: item.runId,
          occurredAt: item.occurredAt,
          payload: item.payload,
        } as CompanyEventDraft,
        NOW,
      )
    }
    const policy = {
      ...DEFAULT_COMPANY_DISPATCH_CONTROLLER_POLICY,
      claimTtlMs: 15_000,
    }

    const macClaimed = runCompanyDispatchControllerOnce({
      writer,
      nowMs: NOW + 1_000,
      policy,
    })
    expect(macClaimed.event).toMatchObject({
      eventType: 'task.dispatch_claimed',
      payload: { claimEpoch: 1, nodeId: 'mac-studio' },
    })
    if (
      !macClaimed.event ||
      macClaimed.event.eventType !== 'task.dispatch_claimed'
    ) {
      throw new Error('Mac claim missing from rehearsal')
    }

    const miniTakeover = runCompanyDispatchControllerOnce({
      writer,
      nowMs: NOW + 16_000,
      policy,
    })
    expect(miniTakeover.event).toMatchObject({
      eventType: 'task.dispatch_reassigned',
      payload: {
        priorClaimEpoch: 1,
        claimEpoch: 2,
        nodeId: 'mini',
      },
    })
    if (
      !miniTakeover.event ||
      miniTakeover.event.eventType !== 'task.dispatch_reassigned'
    ) {
      throw new Error('Mini takeover missing from rehearsal')
    }

    const historyBeforeStaleIntent = readAllCompanyEvents(root)
    const staleMacIntent = signCompanyWorkerIntent(
      {
        schemaVersion: 2,
        intentId: 'rehearsal-stale-mac-intent-001',
        companyId: 'minisoft-ai',
        workerId: 'mac-pm',
        actorId: 'mac-pm',
        teamId: 'mac-studio',
        nodeId: 'mac-studio',
        taskId: 'TASK-001',
        runId: macClaimed.event.payload.runId,
        occurredAt: new Date(NOW + 17_000).toISOString(),
        dispatch: {
          claimId: macClaimed.event.payload.claimId,
          claimEpoch: 1,
        },
        eventType: 'task.transitioned',
        payload: {
          from: 'queued',
          to: 'claimed',
          revision: 0,
          reason: 'stale Mac must be fenced after Mini takeover',
        },
      },
      REHEARSAL_MAC_KEY,
    )
    const intentSpool = new CompanyWorkerIntentSpool<CompanyWorkerIntent>(
      join(root, 'rehearsal-worker-intents'),
      () => REHEARSAL_MAC_KEY,
    )
    expect(() =>
      writer.ingestWorkerIntent(
        staleMacIntent,
        intentSpool,
        NOW + 17_000,
      ),
    ).toThrow('Dispatch claim was superseded')
    expect(readAllCompanyEvents(root)).toEqual(historyBeforeStaleIntent)

    writer.append(
      {
        eventType: 'worker.heartbeat',
        actorId: 'mac-pm',
        teamId: 'mac-studio',
        nodeId: 'mac-studio',
        taskId: null,
        runId: null,
        occurredAt: new Date(NOW + 30_000).toISOString(),
        payload: {
          workerId: 'mac-pm',
          status: 'ready',
          lastSeen: new Date(NOW + 30_000).toISOString(),
        },
      },
      NOW + 30_000,
    )
    const controlledFailback = writer.append(
      {
        eventType: 'task.dispatch_reassigned',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'TASK-001',
        runId: 'rehearsal-run-mac-epoch-3',
        occurredAt: new Date(NOW + 31_000).toISOString(),
        payload: {
          priorClaimId: miniTakeover.event.payload.claimId,
          priorClaimEpoch: 2,
          requestId: 'rehearsal-request-mac-epoch-3',
          claimId: 'rehearsal-claim-mac-epoch-3',
          claimEpoch: 3,
          workerId: 'mac-pm',
          nodeId: 'mac-studio',
          runId: 'rehearsal-run-mac-epoch-3',
          expiresAt: new Date(NOW + 46_000).toISOString(),
        },
      },
      NOW + 31_000,
    )
    expect(controlledFailback).toMatchObject({
      eventType: 'task.dispatch_reassigned',
      payload: { priorClaimEpoch: 2, claimEpoch: 3, nodeId: 'mac-studio' },
    })
    expect(
      runCompanyDispatchControllerOnce({
        writer,
        nowMs: NOW + 32_000,
        policy,
      }),
    ).toMatchObject({
      applied: false,
      reason: 'active-preferred-claim',
      automaticSchedulerEnabled: false,
      remoteExecutionStarted: false,
      serviceInstalled: false,
    })
    expect(projectCompanyDispatchState(readAllCompanyEvents(root)).claims).toMatchObject([
      { claimEpoch: 1, status: 'expired', nodeId: 'mac-studio' },
      { claimEpoch: 2, status: 'expired', nodeId: 'mini' },
      { claimEpoch: 3, status: 'active', nodeId: 'mac-studio' },
    ])
  })

  it('runs manually under Mini writer authority without enabling a service', () => {
    const root = mkdtempSync(join(tmpdir(), 'dispatch-controller-run-'))
    const paths = getCompanyBoardPaths(root)
    const hostStore = new CompanyHostControlStore(paths.hostControl)
    hostStore.claim('mini', NOW, 60_000)
    const writer = new CompanyEventWriter(root, hostStore, 'mini', 1)
    for (const item of taskHistory(true)) {
      writer.append(
        {
          eventType: item.eventType,
          actorId: item.actorId,
          teamId: item.teamId,
          nodeId: item.nodeId,
          taskId: item.taskId,
          runId: item.runId,
          occurredAt: item.occurredAt,
          payload: item.payload,
        } as CompanyEventDraft,
        NOW,
      )
    }

    const claimed = runCompanyDispatchControllerOnce({
      writer,
      nowMs: NOW + 1_000,
    })
    expect(claimed).toMatchObject({
      applied: true,
      reason: 'claim-preferred-worker',
      automaticSchedulerEnabled: false,
      remoteExecutionStarted: false,
      serviceInstalled: false,
    })
    const beforeIdle = readAllCompanyEvents(root)
    expect(
      runCompanyDispatchControllerOnce({ writer, nowMs: NOW + 2_000 }),
    ).toMatchObject({
      applied: false,
      reason: 'active-preferred-claim',
      event: null,
    })
    expect(readAllCompanyEvents(root)).toEqual(beforeIdle)

    const takenOver = runCompanyDispatchControllerOnce({
      writer,
      nowMs: NOW + 31_000,
    })
    expect(takenOver).toMatchObject({
      applied: true,
      reason: 'preferred-claim-expired-takeover',
      automaticSchedulerEnabled: false,
      remoteExecutionStarted: false,
      serviceInstalled: false,
    })
    const state = projectCompanyDispatchState(readAllCompanyEvents(root))
    expect(state.claims).toMatchObject([
      { status: 'expired', nodeId: 'mac-studio' },
      { status: 'active', nodeId: 'mini' },
    ])
  })
})
