import { assertCompanyDispatchFence } from '../lib/company-dispatch-lease'
import { validateCompanyEvent } from './company-event-spool'
import { projectCompanyDispatchState } from './company-dispatch-projector'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'

export const MIN_COMPANY_OPERATION_PERMIT_TTL_MS = 100
// Production event persistence can legitimately exceed five seconds on the
// Mini authority host. Keep the permit bounded, but leave enough time for the
// durable reservation to reach the already-audited transport boundary.
export const MAX_COMPANY_OPERATION_PERMIT_TTL_MS = 15_000

export type CompanyDispatchOperationV1 = {
  schemaVersion: 1
  operationId: string
  requestDigest: string
  action: 'company-task-run'
  taskId: string
  runId: string
  claimId: string
  claimEpoch: number
  workerId: string
  nodeId: 'mac-studio' | 'mini'
  issuedAt: string
  permitExpiresAt: string
  status: 'reserved' | 'completed'
  outcome: 'succeeded' | 'failed' | null
  receiptDigest: string | null
  completedAt: string | null
}

export type CompanyDispatchOperationStateV1 = {
  schemaVersion: 1
  operations: Array<CompanyDispatchOperationV1>
}

export const EMPTY_COMPANY_DISPATCH_OPERATION_STATE: CompanyDispatchOperationStateV1 = {
  schemaVersion: 1,
  operations: [],
}

export class InvalidCompanyDispatchOperationProjectionError extends Error {}

function assertMiniAuthority(event: CompanyEventEnvelopeV1): void {
  if (
    event.actorId !== 'mini' ||
    event.teamId !== 'mini' ||
    event.nodeId !== 'mini' ||
    event.taskId === null ||
    event.runId === null
  ) {
    throw new InvalidCompanyDispatchOperationProjectionError(
      'Operation events require Mini authority, taskId and runId',
    )
  }
  if (new Date(Date.parse(event.occurredAt)).toISOString() !== event.occurredAt) {
    throw new InvalidCompanyDispatchOperationProjectionError(
      'Operation event occurredAt must be canonical UTC ISO',
    )
  }
}

function cloneState(
  state: CompanyDispatchOperationStateV1,
): CompanyDispatchOperationStateV1 {
  return structuredClone(state)
}

function assertLivePermitsMatchDispatch(
  state: CompanyDispatchOperationStateV1,
  history: Array<CompanyEventEnvelopeV1>,
  nowMs: number,
): void {
  const dispatch = projectCompanyDispatchState(history)
  for (const operation of state.operations) {
    if (
      operation.status !== 'reserved' ||
      nowMs >= Date.parse(operation.permitExpiresAt)
    ) {
      continue
    }
    try {
      assertCompanyDispatchFence(
        dispatch,
        {
          taskId: operation.taskId,
          claimId: operation.claimId,
          claimEpoch: operation.claimEpoch,
          workerId: operation.workerId,
          nodeId: operation.nodeId,
          runId: operation.runId,
        },
        nowMs,
      )
    } catch {
      throw new InvalidCompanyDispatchOperationProjectionError(
        'Live operation permit diverges from dispatch authority',
      )
    }
  }
}

export function projectCompanyDispatchOperationState(
  input: Array<CompanyEventEnvelopeV1>,
): CompanyDispatchOperationStateV1 {
  const history: Array<CompanyEventEnvelopeV1> = []
  const state = cloneState(EMPTY_COMPANY_DISPATCH_OPERATION_STATE)
  let previousSequence = -1

  for (const rawEvent of input) {
    const event = validateCompanyEvent(rawEvent)
    if (event.sequence <= previousSequence) {
      throw new InvalidCompanyDispatchOperationProjectionError(
        'Event sequence must be strictly increasing',
      )
    }
    previousSequence = event.sequence
    history.push(event)
    if (
      event.eventType !== 'task.operation_reserved' &&
      event.eventType !== 'task.operation_completed'
    ) {
      assertLivePermitsMatchDispatch(
        state,
        history,
        Date.parse(event.occurredAt),
      )
      continue
    }
    assertMiniAuthority(event)

    if (event.eventType === 'task.operation_reserved') {
      if (
        event.runId !== event.payload.runId ||
        state.operations.some(
          (operation) => operation.operationId === event.payload.operationId,
        )
      ) {
        throw new InvalidCompanyDispatchOperationProjectionError(
          'Operation reservation conflicts with existing authority',
        )
      }
      const nowMs = Date.parse(event.occurredAt)
      const permitExpiresMs = Date.parse(event.payload.permitExpiresAt)
      const permitTtlMs = permitExpiresMs - nowMs
      if (
        permitTtlMs < MIN_COMPANY_OPERATION_PERMIT_TTL_MS ||
        permitTtlMs > MAX_COMPANY_OPERATION_PERMIT_TTL_MS
      ) {
        throw new InvalidCompanyDispatchOperationProjectionError(
          'Operation permit TTL is outside the bounded window',
        )
      }
      const dispatch = projectCompanyDispatchState(history)
      const claim = assertCompanyDispatchFence(
        dispatch,
        {
          taskId: event.taskId as string,
          claimId: event.payload.claimId,
          claimEpoch: event.payload.claimEpoch,
          workerId: event.payload.workerId,
          nodeId: event.payload.nodeId,
          runId: event.payload.runId,
        },
        nowMs,
      )
      if (permitExpiresMs > Date.parse(claim.expiresAt)) {
        throw new InvalidCompanyDispatchOperationProjectionError(
          'Operation permit cannot outlive its dispatch claim',
        )
      }
      state.operations.push({
        schemaVersion: 1,
        operationId: event.payload.operationId,
        requestDigest: event.payload.requestDigest,
        action: event.payload.action,
        taskId: event.taskId as string,
        runId: event.payload.runId,
        claimId: event.payload.claimId,
        claimEpoch: event.payload.claimEpoch,
        workerId: event.payload.workerId,
        nodeId: event.payload.nodeId,
        issuedAt: event.occurredAt,
        permitExpiresAt: event.payload.permitExpiresAt,
        status: 'reserved',
        outcome: null,
        receiptDigest: null,
        completedAt: null,
      })
      assertLivePermitsMatchDispatch(state, history, nowMs)
      continue
    }

    const operation = state.operations.find(
      (candidate) => candidate.operationId === event.payload.operationId,
    )
    if (
      !operation ||
      operation.status !== 'reserved' ||
      event.taskId !== operation.taskId ||
      event.runId !== operation.runId ||
      event.payload.claimId !== operation.claimId ||
      event.payload.claimEpoch !== operation.claimEpoch ||
      event.payload.requestDigest !== operation.requestDigest ||
      Date.parse(event.occurredAt) < Date.parse(operation.issuedAt)
    ) {
      throw new InvalidCompanyDispatchOperationProjectionError(
        'Operation completion does not match one reserved operation',
      )
    }
    operation.status = 'completed'
    operation.outcome = event.payload.outcome
    operation.receiptDigest = event.payload.receiptDigest
    operation.completedAt = event.occurredAt
    assertLivePermitsMatchDispatch(
      state,
      history,
      Date.parse(event.occurredAt),
    )
  }

  return cloneState(state)
}
