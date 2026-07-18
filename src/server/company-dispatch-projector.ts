import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import {
  EMPTY_COMPANY_DISPATCH_STATE,
  claimCompanyDispatch,
  expireCompanyDispatch,
  releaseCompanyDispatch,
  renewCompanyDispatch,
  validateCompanyDispatchState,
} from '../lib/company-dispatch-lease'
import { validateCompanyEvent } from './company-event-spool'
import { loadBundledPmOnboardingCertifications } from './company-pm-onboarding-certification-evidence'
import { projectCompanyTasks } from './company-task-projector'
import type {
  CompanyEventEnvelopeV1,
  CompanyTask,
} from '../lib/company-board-types'
import type {
  CompanyDispatchClaimV1,
  CompanyDispatchFence,
  CompanyDispatchStateV1,
} from '../lib/company-dispatch-lease'

const DISPATCH_EVENT_TYPES = new Set<CompanyEventEnvelopeV1['eventType']>([
  'task.dispatch_claimed',
  'task.dispatch_renewed',
  'task.dispatch_expired',
  'task.dispatch_released',
  'task.dispatch_reassigned',
])
const DISPATCHABLE_TASK_STATUSES = new Set<CompanyTask['status']>([
  'queued',
  'claimed',
  'planning',
  'working',
  'blocked',
  'rework',
])

export class InvalidCompanyDispatchProjectionError extends Error {}

function assertMiniAuthority(event: CompanyEventEnvelopeV1): void {
  if (
    event.actorId !== 'mini' ||
    event.teamId !== 'mini' ||
    event.nodeId !== 'mini'
  ) {
    throw new InvalidCompanyDispatchProjectionError(
      'Dispatch events require Mini central authority',
    )
  }
  if (!event.taskId || !event.runId) {
    throw new InvalidCompanyDispatchProjectionError(
      'Dispatch events require taskId and runId',
    )
  }
  if (new Date(Date.parse(event.occurredAt)).toISOString() !== event.occurredAt) {
    throw new InvalidCompanyDispatchProjectionError(
      'Dispatch event occurredAt must be canonical UTC ISO',
    )
  }
}

function requireTaskAssignment(
  history: Array<CompanyEventEnvelopeV1>,
  event: CompanyEventEnvelopeV1,
  workerId: string,
  nodeId: 'mac-studio' | 'mini',
): CompanyTask {
  const task = projectCompanyTasks(history).find(
    (candidate) => candidate.id === event.taskId,
  )
  const worker = DEFAULT_COMPANY_WORKERS.find(
    (candidate) => candidate.id === workerId,
  )
  const certifiedAt =
    loadBundledPmOnboardingCertifications().get(workerId) ??
    worker?.onboardingCertifiedAt ??
    null
  if (
    !task ||
    !DISPATCHABLE_TASK_STATUSES.has(task.status) ||
    task.assignedWorkerId !== workerId ||
    task.executionNodeId !== nodeId ||
    !worker ||
    worker.executionNodeId !== nodeId ||
    certifiedAt === null
  ) {
    throw new InvalidCompanyDispatchProjectionError(
      'Dispatch claim does not match a dispatchable task assignment',
    )
  }
  return task
}

function latestClaim(
  state: CompanyDispatchStateV1,
  taskId: string,
): CompanyDispatchClaimV1 {
  for (let index = state.claims.length - 1; index >= 0; index -= 1) {
    const claim = state.claims[index]
    if (claim.taskId === taskId) return claim
  }
  throw new InvalidCompanyDispatchProjectionError(
    'Dispatch claim history is unavailable for task',
  )
}

function fence(claim: CompanyDispatchClaimV1): CompanyDispatchFence {
  return {
    taskId: claim.taskId,
    claimId: claim.claimId,
    claimEpoch: claim.claimEpoch,
    workerId: claim.workerId,
    nodeId: claim.nodeId,
    runId: claim.runId,
  }
}

function ttlMs(occurredAt: string, expiresAt: string): number {
  return Date.parse(expiresAt) - Date.parse(occurredAt)
}

function assertActiveClaimsMatchTasks(
  state: CompanyDispatchStateV1,
  history: Array<CompanyEventEnvelopeV1>,
): void {
  const tasks = new Map(projectCompanyTasks(history).map((task) => [task.id, task]))
  for (const claim of state.claims) {
    if (claim.status !== 'active') continue
    const task = tasks.get(claim.taskId)
    if (
      !task ||
      !DISPATCHABLE_TASK_STATUSES.has(task.status) ||
      task.assignedWorkerId !== claim.workerId ||
      task.executionNodeId !== claim.nodeId
    ) {
      throw new InvalidCompanyDispatchProjectionError(
        'Active dispatch claim diverges from authoritative task assignment',
      )
    }
  }
}

export function projectCompanyDispatchState(
  input: Array<CompanyEventEnvelopeV1>,
): CompanyDispatchStateV1 {
  const history: Array<CompanyEventEnvelopeV1> = []
  let state = validateCompanyDispatchState(EMPTY_COMPANY_DISPATCH_STATE)
  let previousSequence = -1

  for (const rawEvent of input) {
    const event = validateCompanyEvent(rawEvent)
    if (event.sequence <= previousSequence) {
      throw new InvalidCompanyDispatchProjectionError(
        'Event sequence must be strictly increasing',
      )
    }
    previousSequence = event.sequence
    history.push(event)
    if (!DISPATCH_EVENT_TYPES.has(event.eventType)) {
      assertActiveClaimsMatchTasks(state, history)
      continue
    }
    assertMiniAuthority(event)

    switch (event.eventType) {
      case 'task.dispatch_claimed': {
        if (event.runId !== event.payload.runId) {
          throw new InvalidCompanyDispatchProjectionError(
            'Dispatch claim runId does not match event envelope',
          )
        }
        requireTaskAssignment(
          history,
          event,
          event.payload.workerId,
          event.payload.nodeId,
        )
        const result = claimCompanyDispatch(state, {
          requestId: event.payload.requestId,
          taskId: event.taskId as string,
          claimId: event.payload.claimId,
          workerId: event.payload.workerId,
          nodeId: event.payload.nodeId,
          runId: event.payload.runId,
          nowMs: Date.parse(event.occurredAt),
          ttlMs: ttlMs(event.occurredAt, event.payload.expiresAt),
        })
        if (result.claim.claimEpoch !== event.payload.claimEpoch) {
          throw new InvalidCompanyDispatchProjectionError(
            'Dispatch claim epoch is not the next task epoch',
          )
        }
        state = result.state
        break
      }
      case 'task.dispatch_renewed': {
        const claim = latestClaim(state, event.taskId as string)
        if (
          event.runId !== claim.runId ||
          event.payload.claimId !== claim.claimId ||
          event.payload.claimEpoch !== claim.claimEpoch
        ) {
          throw new InvalidCompanyDispatchProjectionError(
            'Dispatch renewal does not match the active claim',
          )
        }
        state = renewCompanyDispatch(
          state,
          fence(claim),
          Date.parse(event.occurredAt),
          ttlMs(event.occurredAt, event.payload.expiresAt),
        ).state
        break
      }
      case 'task.dispatch_expired': {
        const claim = latestClaim(state, event.taskId as string)
        if (
          event.runId !== claim.runId ||
          event.payload.claimId !== claim.claimId ||
          event.payload.claimEpoch !== claim.claimEpoch ||
          event.payload.expiredAt !== event.occurredAt
        ) {
          throw new InvalidCompanyDispatchProjectionError(
            'Dispatch expiry does not match the active claim',
          )
        }
        state = expireCompanyDispatch(
          state,
          fence(claim),
          Date.parse(event.payload.expiredAt),
        ).state
        break
      }
      case 'task.dispatch_released': {
        const claim = latestClaim(state, event.taskId as string)
        if (
          event.runId !== claim.runId ||
          event.payload.claimId !== claim.claimId ||
          event.payload.claimEpoch !== claim.claimEpoch
        ) {
          throw new InvalidCompanyDispatchProjectionError(
            'Dispatch release does not match the active claim',
          )
        }
        state = releaseCompanyDispatch(state, fence(claim)).state
        break
      }
      case 'task.dispatch_reassigned': {
        const prior = latestClaim(state, event.taskId as string)
        if (
          prior.status !== 'active' ||
          event.payload.priorClaimId !== prior.claimId ||
          event.payload.priorClaimEpoch !== prior.claimEpoch ||
          event.runId !== event.payload.runId
        ) {
          throw new InvalidCompanyDispatchProjectionError(
            'Dispatch reassignment does not match the prior claim',
          )
        }
        requireTaskAssignment(
          history,
          event,
          event.payload.workerId,
          event.payload.nodeId,
        )
        const expired = expireCompanyDispatch(
          state,
          fence(prior),
          Date.parse(event.occurredAt),
        ).state
        const result = claimCompanyDispatch(expired, {
          requestId: event.payload.requestId,
          taskId: event.taskId as string,
          claimId: event.payload.claimId,
          workerId: event.payload.workerId,
          nodeId: event.payload.nodeId,
          runId: event.payload.runId,
          nowMs: Date.parse(event.occurredAt),
          ttlMs: ttlMs(event.occurredAt, event.payload.expiresAt),
        })
        if (result.claim.claimEpoch !== event.payload.claimEpoch) {
          throw new InvalidCompanyDispatchProjectionError(
            'Dispatch reassignment epoch is not the next task epoch',
          )
        }
        state = result.state
        break
      }
      default:
        break
    }
    assertActiveClaimsMatchTasks(state, history)
  }

  return validateCompanyDispatchState(state)
}
