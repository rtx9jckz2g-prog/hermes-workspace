import { createHash } from 'node:crypto'

import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import { projectCompanyDispatchState } from './company-dispatch-projector'
import { loadBundledPmOnboardingCertifications } from './company-pm-onboarding-certification-evidence'
import { projectCompanyTasks } from './company-task-projector'
import type {
  CompanyEventEnvelopeV1,
  CompanyTaskStatus,
} from '../lib/company-board-types'
import type {
  CompanyEventDraft,
  CompanyEventWriter,
} from './company-event-writer'

const MIN_HEARTBEAT_FRESH_MS = 5_000
const MAX_HEARTBEAT_FRESH_MS = 120_000
const MIN_CLAIM_TTL_MS = 15_000
const MAX_CLAIM_TTL_MS = 60_000
const MIN_CONTROLLER_TIME_MS = 0
const MAX_JAVASCRIPT_DATE_MS = 8_640_000_000_000_000
const DISPATCHABLE = new Set<CompanyTaskStatus>([
  'queued',
  'claimed',
  'planning',
  'working',
  'blocked',
  'rework',
])
const HEALTHY_HEARTBEAT_STATUSES = new Set([
  'ready',
  'working',
  'reviewing',
  'resting',
])

export type CompanyDispatchControllerPolicyV1 = {
  schemaVersion: 1
  preferredWorkerId: 'mac-pm'
  preferredNodeId: 'mac-studio'
  fallbackWorkerId: 'builder-mini'
  fallbackNodeId: 'mini'
  heartbeatFreshMs: number
  claimTtlMs: number
}

export const DEFAULT_COMPANY_DISPATCH_CONTROLLER_POLICY: CompanyDispatchControllerPolicyV1 = {
  schemaVersion: 1,
  preferredWorkerId: 'mac-pm',
  preferredNodeId: 'mac-studio',
  fallbackWorkerId: 'builder-mini',
  fallbackNodeId: 'mini',
  heartbeatFreshMs: 30_000,
  claimTtlMs: 30_000,
}

export type CompanyDispatchControllerPlan =
  | {
      action: 'idle'
      reason:
        | 'no-dispatchable-task'
        | 'active-preferred-claim'
        | 'active-fallback-claim'
        | 'awaiting-preferred-claim-expiry'
        | 'fallback-claim-expired'
    }
  | { action: 'append'; reason: string; draft: CompanyEventDraft }

export type CompanyDispatchControllerRunResult = {
  schemaVersion: 1
  kind: 'company-dispatch-controller-run'
  applied: boolean
  action: CompanyDispatchControllerPlan['action']
  reason: string
  event: CompanyEventEnvelopeV1 | null
  automaticSchedulerEnabled: false
  remoteExecutionStarted: false
  serviceInstalled: false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validatePolicy(
  input: unknown,
): CompanyDispatchControllerPolicyV1 {
  const expectedKeys = [
    'schemaVersion',
    'preferredWorkerId',
    'preferredNodeId',
    'fallbackWorkerId',
    'fallbackNodeId',
    'heartbeatFreshMs',
    'claimTtlMs',
  ]
  if (
    !isRecord(input) ||
    Object.keys(input).length !== expectedKeys.length ||
    Object.keys(input).some((key) => !expectedKeys.includes(key)) ||
    input.schemaVersion !== 1 ||
    input.preferredWorkerId !== 'mac-pm' ||
    input.preferredNodeId !== 'mac-studio' ||
    input.fallbackWorkerId !== 'builder-mini' ||
    input.fallbackNodeId !== 'mini' ||
    !Number.isSafeInteger(input.heartbeatFreshMs) ||
    (input.heartbeatFreshMs as number) < MIN_HEARTBEAT_FRESH_MS ||
    (input.heartbeatFreshMs as number) > MAX_HEARTBEAT_FRESH_MS ||
    !Number.isSafeInteger(input.claimTtlMs) ||
    (input.claimTtlMs as number) < MIN_CLAIM_TTL_MS ||
    (input.claimTtlMs as number) > MAX_CLAIM_TTL_MS
  ) {
    throw new Error('Company dispatch controller policy is invalid')
  }
  return structuredClone(input) as CompanyDispatchControllerPolicyV1
}

function assertEligibleWorker(workerId: string, nodeId: string): void {
  const worker = DEFAULT_COMPANY_WORKERS.find((candidate) => candidate.id === workerId)
  const certifiedAt =
    loadBundledPmOnboardingCertifications().get(workerId) ??
    worker?.onboardingCertifiedAt ??
    null
  if (
    !worker ||
    worker.executionNodeId !== nodeId ||
    worker.status === 'offline' ||
    certifiedAt === null
  ) {
    throw new Error(`Dispatch controller worker ${workerId} is not eligible`)
  }
}

function latestPreferredHeartbeat(
  events: ReadonlyArray<CompanyEventEnvelopeV1>,
  workerId: string,
  nodeId: string,
): CompanyEventEnvelopeV1 | null {
  const worker = DEFAULT_COMPANY_WORKERS.find(
    (candidate) => candidate.id === workerId,
  )
  if (!worker) return null
  return [...events]
    .reverse()
    .find(
      (event) =>
        event.eventType === 'worker.heartbeat' &&
        event.actorId === workerId &&
        event.payload.workerId === workerId &&
        event.teamId === worker.teamId &&
        event.nodeId === nodeId,
    ) ?? null
}

function preferredHealthy(
  events: ReadonlyArray<CompanyEventEnvelopeV1>,
  nowMs: number,
  policy: CompanyDispatchControllerPolicyV1,
): boolean {
  const heartbeat = latestPreferredHeartbeat(
    events,
    policy.preferredWorkerId,
    policy.preferredNodeId,
  )
  if (
    !heartbeat ||
    heartbeat.eventType !== 'worker.heartbeat' ||
    !HEALTHY_HEARTBEAT_STATUSES.has(heartbeat.payload.status)
  ) {
    return false
  }
  const heartbeatMs = Date.parse(heartbeat.occurredAt)
  return heartbeatMs <= nowMs && nowMs - heartbeatMs <= policy.heartbeatFreshMs
}

function stableId(kind: string, taskId: string, epoch: number): string {
  const digest = createHash('sha256')
    .update(`${kind}\0${taskId}\0${epoch}`)
    .digest('hex')
    .slice(0, 32)
  return `${kind}-${digest}`
}

function targetForHealth(
  healthy: boolean,
  policy: CompanyDispatchControllerPolicyV1,
) {
  return healthy
    ? {
        workerId: policy.preferredWorkerId,
        nodeId: policy.preferredNodeId,
      }
    : {
        workerId: policy.fallbackWorkerId,
        nodeId: policy.fallbackNodeId,
      }
}

export function planCompanyDispatchController(
  input: ReadonlyArray<CompanyEventEnvelopeV1>,
  nowMs: number,
  requestedPolicy: CompanyDispatchControllerPolicyV1 =
    DEFAULT_COMPANY_DISPATCH_CONTROLLER_POLICY,
): CompanyDispatchControllerPlan {
  const policy = validatePolicy(requestedPolicy)
  if (
    !Number.isSafeInteger(nowMs) ||
    nowMs < MIN_CONTROLLER_TIME_MS ||
    nowMs > MAX_JAVASCRIPT_DATE_MS - policy.claimTtlMs
  ) {
    throw new Error('Controller time is outside the supported Date range')
  }
  const occurredAt = new Date(nowMs).toISOString()
  assertEligibleWorker(policy.preferredWorkerId, policy.preferredNodeId)
  assertEligibleWorker(policy.fallbackWorkerId, policy.fallbackNodeId)
  const events = structuredClone(input) as Array<CompanyEventEnvelopeV1>
  const tasks = projectCompanyTasks(events)
  const dispatch = projectCompanyDispatchState(events)
  const healthy = preferredHealthy(events, nowMs, policy)

  const active = dispatch.claims.find((claim) => claim.status === 'active')
  if (active) {
    const expired = nowMs >= Date.parse(active.expiresAt)
    if (!expired) {
      if (active.nodeId === policy.preferredNodeId && !healthy) {
        return { action: 'idle', reason: 'awaiting-preferred-claim-expiry' }
      }
      return {
        action: 'idle',
        reason:
          active.nodeId === policy.preferredNodeId
            ? 'active-preferred-claim'
            : 'active-fallback-claim',
      }
    }
    if (active.nodeId !== policy.preferredNodeId) {
      return { action: 'idle', reason: 'fallback-claim-expired' }
    }
    const task = tasks.find((candidate) => candidate.id === active.taskId)
    if (!task || !DISPATCHABLE.has(task.status)) {
      return { action: 'idle', reason: 'no-dispatchable-task' }
    }
    const nextEpoch = active.claimEpoch + 1
    const runId = stableId('dispatch-run', task.id, nextEpoch)
    return {
      action: 'append',
      reason: 'preferred-claim-expired-takeover',
      draft: {
        eventType: 'task.dispatch_reassigned',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: task.id,
        runId,
        occurredAt,
        payload: {
          priorClaimId: active.claimId,
          priorClaimEpoch: active.claimEpoch,
          requestId: stableId('dispatch-request', task.id, nextEpoch),
          claimId: stableId('dispatch-claim', task.id, nextEpoch),
          claimEpoch: nextEpoch,
          workerId: policy.fallbackWorkerId,
          nodeId: policy.fallbackNodeId,
          runId,
          expiresAt: new Date(nowMs + policy.claimTtlMs).toISOString(),
        },
      },
    }
  }

  const task = tasks.find(
    (candidate) =>
      candidate.teamId === 'mac-studio' && DISPATCHABLE.has(candidate.status),
  )
  if (!task) return { action: 'idle', reason: 'no-dispatchable-task' }
  const target = targetForHealth(healthy, policy)
  if (
    task.assignedWorkerId !== target.workerId ||
    task.executionNodeId !== target.nodeId
  ) {
    return {
      action: 'append',
      reason: healthy ? 'assign-preferred-worker' : 'assign-fallback-worker',
      draft: {
        eventType: 'task.assigned',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: task.id,
        runId: null,
        occurredAt,
        payload: {
          workerId: target.workerId,
          executionNodeId: target.nodeId,
        },
      },
    }
  }

  const latestEpoch = dispatch.claims
    .filter((claim) => claim.taskId === task.id)
    .reduce((epoch, claim) => Math.max(epoch, claim.claimEpoch), 0)
  const nextEpoch = latestEpoch + 1
  const runId = stableId('dispatch-run', task.id, nextEpoch)
  return {
    action: 'append',
    reason: healthy ? 'claim-preferred-worker' : 'claim-fallback-worker',
    draft: {
      eventType: 'task.dispatch_claimed',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: task.id,
      runId,
      occurredAt,
      payload: {
        requestId: stableId('dispatch-request', task.id, nextEpoch),
        claimId: stableId('dispatch-claim', task.id, nextEpoch),
        claimEpoch: nextEpoch,
        workerId: target.workerId,
        nodeId: target.nodeId,
        runId,
        expiresAt: new Date(nowMs + policy.claimTtlMs).toISOString(),
      },
    },
  }
}

export function runCompanyDispatchControllerOnce(input: {
  writer: CompanyEventWriter
  nowMs?: number
  policy?: CompanyDispatchControllerPolicyV1
}): CompanyDispatchControllerRunResult {
  const nowMs = input.nowMs ?? Date.now()
  let plan: CompanyDispatchControllerPlan = {
    action: 'idle',
    reason: 'no-dispatchable-task',
  }
  const event = input.writer.appendPlanned((history) => {
    plan = planCompanyDispatchController(history, nowMs, input.policy)
    return plan.action === 'append' ? plan.draft : null
  }, nowMs)
  if (event === null) {
    return {
      schemaVersion: 1,
      kind: 'company-dispatch-controller-run',
      applied: false,
      action: 'idle',
      reason: plan.reason,
      event: null,
      automaticSchedulerEnabled: false,
      remoteExecutionStarted: false,
      serviceInstalled: false,
    }
  }
  return {
    schemaVersion: 1,
    kind: 'company-dispatch-controller-run',
    applied: true,
    action: 'append',
    reason: plan.reason,
    event,
    automaticSchedulerEnabled: false,
    remoteExecutionStarted: false,
    serviceInstalled: false,
  }
}
