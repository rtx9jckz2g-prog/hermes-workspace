import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

import {
  MAX_COMPANY_OPERATION_PERMIT_TTL_MS,
  MIN_COMPANY_OPERATION_PERMIT_TTL_MS,
  projectCompanyDispatchOperationState,
} from './company-dispatch-operation-projector'
import { projectCompanyDispatchState } from './company-dispatch-projector'
import { canonicalJson } from './company-event-spool'
import type { JsonValue } from '../lib/company-board-types'
import type { CompanyEventWriter } from './company-event-writer'

const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/
const SHA256 = /^[a-f0-9]{64}$/
const SIGNATURE = /^[a-f0-9]{64}$/
const PERMIT_KEY_BYTES = 32
const MAX_JAVASCRIPT_DATE_MS = 8_640_000_000_000_000

export type CompanyDispatchExecutionRequestV1 = {
  schemaVersion: 1
  operationId: string
  taskId: string
  action: 'company-task-run'
  workSpecDigest: string
}

export type CompanyDispatchOperationPermitV1 = {
  schemaVersion: 1
  kind: 'company-dispatch-operation-permit'
  operationId: string
  taskId: string
  action: 'company-task-run'
  workSpecDigest: string
  requestDigest: string
  claimId: string
  claimEpoch: number
  workerId: string
  nodeId: 'mac-studio' | 'mini'
  runId: string
  issuedAt: string
  expiresAt: string
  signature: string
}

export type CompanySandboxExecutionReceiptV1 = {
  schemaVersion: 1
  operationId: string
  idempotencyKey: string
  outcome: 'succeeded' | 'failed'
  resultCode: 'completed' | 'worker-failed'
  outputDigest: string | null
}

export type CompanySandboxOperationExecutor = (
  request: Readonly<CompanyDispatchExecutionRequestV1>,
  permit: Readonly<CompanyDispatchOperationPermitV1>,
) => CompanySandboxExecutionReceiptV1

export type CompanySandboxOperationRunResultV1 = {
  schemaVersion: 1
  kind: 'company-sandbox-operation-run'
  operationId: string
  status: 'completed' | 'already-completed'
  outcome: 'succeeded' | 'failed'
  receiptDigest: string
  executionInvoked: boolean
  productionExecutionEnabled: false
  networkUsed: false
  processSpawned: false
  serviceInstalled: false
}

export class InvalidCompanyDispatchExecutionRequestError extends Error {}
export class CompanyDispatchOperationConflictError extends Error {}
export class CompanyDispatchOperationPermitNotYetValidError extends Error {}
export class CompanyDispatchOperationPermitExpiredError extends Error {}
export class InvalidCompanySandboxExecutionReceiptError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: Array<string>): boolean {
  const expected = new Set(keys)
  return (
    Object.keys(value).length === expected.size &&
    Object.keys(value).every((key) => expected.has(key))
  )
}

function assertIdentifier(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      `${field} is not a valid identifier`,
    )
  }
}

function assertDigest(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      `${field} must be a SHA-256 digest`,
    )
  }
}

export function validateCompanyDispatchExecutionRequest(
  input: unknown,
): CompanyDispatchExecutionRequestV1 {
  if (
    !isRecord(input) ||
    !hasExactKeys(input, [
      'schemaVersion',
      'operationId',
      'taskId',
      'action',
      'workSpecDigest',
    ]) ||
    input.schemaVersion !== 1 ||
    input.action !== 'company-task-run'
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Execution request schema is invalid',
    )
  }
  assertIdentifier(input.operationId, 'operationId')
  assertIdentifier(input.taskId, 'taskId')
  assertDigest(input.workSpecDigest, 'workSpecDigest')
  return structuredClone(input) as CompanyDispatchExecutionRequestV1
}

function requestDigest(request: CompanyDispatchExecutionRequestV1): string {
  return createHash('sha256')
    .update(canonicalJson(request as unknown as JsonValue))
    .digest('hex')
}

function assertPermitKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== PERMIT_KEY_BYTES) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation permit key must be exactly 32 bytes',
    )
  }
}

function unsignedPermit(
  permit: CompanyDispatchOperationPermitV1,
): Omit<CompanyDispatchOperationPermitV1, 'signature'> {
  const { signature: _signature, ...unsigned } = permit
  return unsigned
}

function signPermit(
  permit: Omit<CompanyDispatchOperationPermitV1, 'signature'>,
  key: Buffer,
): CompanyDispatchOperationPermitV1 {
  assertPermitKey(key)
  const signature = createHmac('sha256', key)
    .update(canonicalJson(permit as unknown as JsonValue))
    .digest('hex')
  return { ...permit, signature }
}

export type CompanyDispatchExecutionIdentityV1 = {
  workerId: string
  nodeId: 'mac-studio' | 'mini'
  runId: string
}

export function verifyCompanyDispatchOperationPermit(
  input: unknown,
  key: Buffer,
  expectedRequest: CompanyDispatchExecutionRequestV1,
  expectedIdentity: CompanyDispatchExecutionIdentityV1,
  nowMs: number,
): CompanyDispatchOperationPermitV1 {
  assertPermitKey(key)
  assertIdentifier(expectedIdentity.workerId, 'expectedIdentity.workerId')
  assertIdentifier(expectedIdentity.runId, 'expectedIdentity.runId')
  if (
    !isRecord(input) ||
    !hasExactKeys(input, [
      'schemaVersion',
      'kind',
      'operationId',
      'taskId',
      'action',
      'workSpecDigest',
      'requestDigest',
      'claimId',
      'claimEpoch',
      'workerId',
      'nodeId',
      'runId',
      'issuedAt',
      'expiresAt',
      'signature',
    ]) ||
    input.schemaVersion !== 1 ||
    input.kind !== 'company-dispatch-operation-permit' ||
    input.action !== 'company-task-run' ||
    (input.nodeId !== 'mac-studio' && input.nodeId !== 'mini') ||
    !Number.isSafeInteger(input.claimEpoch) ||
    (input.claimEpoch as number) < 1 ||
    typeof input.signature !== 'string' ||
    !SIGNATURE.test(input.signature) ||
    typeof input.issuedAt !== 'string' ||
    typeof input.expiresAt !== 'string'
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation permit schema is invalid',
    )
  }
  for (const [field, value] of [
    ['operationId', input.operationId],
    ['taskId', input.taskId],
    ['claimId', input.claimId],
    ['workerId', input.workerId],
    ['runId', input.runId],
  ] as const) {
    assertIdentifier(value, field)
  }
  assertDigest(input.workSpecDigest, 'workSpecDigest')
  assertDigest(input.requestDigest, 'requestDigest')
  const permit = structuredClone(input) as CompanyDispatchOperationPermitV1
  const expectedSignature = createHmac('sha256', key)
    .update(canonicalJson(unsignedPermit(permit) as unknown as JsonValue))
    .digest()
  const actualSignature = Buffer.from(permit.signature, 'hex')
  if (
    actualSignature.length !== expectedSignature.length ||
    !timingSafeEqual(actualSignature, expectedSignature)
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation permit signature is invalid',
    )
  }
  const issuedAtMs = Date.parse(permit.issuedAt)
  const expiresAtMs = Date.parse(permit.expiresAt)
  if (
    !Number.isFinite(issuedAtMs) ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs - issuedAtMs < MIN_COMPANY_OPERATION_PERMIT_TTL_MS ||
    expiresAtMs - issuedAtMs > MAX_COMPANY_OPERATION_PERMIT_TTL_MS
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation permit timing is invalid',
    )
  }
  const canonicalIssuedAt = new Date(issuedAtMs).toISOString()
  const canonicalExpiresAt = new Date(expiresAtMs).toISOString()
  if (
    canonicalIssuedAt !== permit.issuedAt ||
    canonicalExpiresAt !== permit.expiresAt ||
    permit.operationId !== expectedRequest.operationId ||
    permit.taskId !== expectedRequest.taskId ||
    permit.workSpecDigest !== expectedRequest.workSpecDigest ||
    permit.requestDigest !== requestDigest(expectedRequest) ||
    permit.workerId !== expectedIdentity.workerId ||
    permit.nodeId !== expectedIdentity.nodeId ||
    permit.runId !== expectedIdentity.runId
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation permit does not bind the expected request',
    )
  }
  if (
    !Number.isSafeInteger(nowMs) ||
    nowMs < 0 ||
    nowMs > MAX_JAVASCRIPT_DATE_MS
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation permit verification time is invalid',
    )
  }
  if (nowMs < issuedAtMs) {
    throw new CompanyDispatchOperationPermitNotYetValidError(
      'Operation permit is not yet valid',
    )
  }
  if (nowMs >= expiresAtMs) {
    throw new CompanyDispatchOperationPermitExpiredError(
      'Operation permit is expired',
    )
  }
  return permit
}

export function validateCompanySandboxExecutionReceipt(
  input: unknown,
  operationId: string,
): CompanySandboxExecutionReceiptV1 {
  if (
    !isRecord(input) ||
    !hasExactKeys(input, [
      'schemaVersion',
      'operationId',
      'idempotencyKey',
      'outcome',
      'resultCode',
      'outputDigest',
    ]) ||
    input.schemaVersion !== 1 ||
    input.operationId !== operationId ||
    input.idempotencyKey !== operationId ||
    !['succeeded', 'failed'].includes(input.outcome as string) ||
    !['completed', 'worker-failed'].includes(
      input.resultCode as string,
    ) ||
    (input.outputDigest !== null &&
      (typeof input.outputDigest !== 'string' || !SHA256.test(input.outputDigest))) ||
    (input.outcome === 'succeeded' &&
      (input.resultCode !== 'completed' || input.outputDigest === null)) ||
    (input.outcome === 'failed' && input.resultCode !== 'worker-failed')
  ) {
    throw new InvalidCompanySandboxExecutionReceiptError(
      'Sandbox execution receipt is invalid',
    )
  }
  return structuredClone(input) as CompanySandboxExecutionReceiptV1
}

function receiptDigest(receipt: CompanySandboxExecutionReceiptV1): string {
  return createHash('sha256')
    .update(canonicalJson(receipt as unknown as JsonValue))
    .digest('hex')
}

export function completeSandboxCompanyDispatchOperation(input: {
  writer: CompanyEventWriter
  request: unknown
  receipt: unknown
  nowMs: number
}): {
  outcome: 'succeeded' | 'failed'
  receiptDigest: string
  replayed: boolean
} {
  const request = validateCompanyDispatchExecutionRequest(input.request)
  const receipt = validateCompanySandboxExecutionReceipt(input.receipt, request.operationId)
  const digest = requestDigest(request)
  const completedDigest = receiptDigest(receipt)
  if (
    !Number.isSafeInteger(input.nowMs) ||
    input.nowMs < 0 ||
    input.nowMs > MAX_JAVASCRIPT_DATE_MS
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation completion time is invalid',
    )
  }
  let replayed = false
  input.writer.appendPlanned((history) => {
    const state = projectCompanyDispatchOperationState([...history])
    const current = state.operations.find(
      (candidate) => candidate.operationId === request.operationId,
    )
    if (!current || current.requestDigest !== digest) {
      throw new CompanyDispatchOperationConflictError(
        'Operation reservation changed before completion',
      )
    }
    if (current.status === 'completed') {
      if (
        current.outcome !== receipt.outcome ||
        current.receiptDigest !== completedDigest
      ) {
        throw new CompanyDispatchOperationConflictError(
          'Completed operation receipt conflicts with retry',
        )
      }
      replayed = true
      return null
    }
    return {
      eventType: 'task.operation_completed',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: current.taskId,
      runId: current.runId,
      occurredAt: new Date(input.nowMs).toISOString(),
      payload: {
        operationId: current.operationId,
        requestDigest: current.requestDigest,
        claimId: current.claimId,
        claimEpoch: current.claimEpoch,
        outcome: receipt.outcome,
        receiptDigest: completedDigest,
      },
    }
  }, input.nowMs)
  return {
    outcome: receipt.outcome,
    receiptDigest: completedDigest,
    replayed,
  }
}

export function recoverReservedCompanyDispatchOperationPermit(input: {
  writer: CompanyEventWriter
  request: unknown
  permitKey: Buffer
}): {
  request: CompanyDispatchExecutionRequestV1
  permit: CompanyDispatchOperationPermitV1
} {
  const request = validateCompanyDispatchExecutionRequest(input.request)
  assertPermitKey(input.permitKey)
  const digest = requestDigest(request)
  const operation = projectCompanyDispatchOperationState(
    input.writer.readAuthoritativeHistory(),
  ).operations.find((candidate) => candidate.operationId === request.operationId)
  if (
    !operation ||
    operation.status !== 'reserved' ||
    operation.requestDigest !== digest
  ) {
    throw new CompanyDispatchOperationConflictError(
      'Reserved operation cannot be recovered for this request',
    )
  }
  const permit = signPermit(
    {
      schemaVersion: 1,
      kind: 'company-dispatch-operation-permit',
      operationId: operation.operationId,
      taskId: operation.taskId,
      action: operation.action,
      workSpecDigest: request.workSpecDigest,
      requestDigest: operation.requestDigest,
      claimId: operation.claimId,
      claimEpoch: operation.claimEpoch,
      workerId: operation.workerId,
      nodeId: operation.nodeId,
      runId: operation.runId,
      issuedAt: operation.issuedAt,
      expiresAt: operation.permitExpiresAt,
    },
    input.permitKey,
  )
  verifyCompanyDispatchOperationPermit(
    permit,
    input.permitKey,
    request,
    {
      workerId: operation.workerId,
      nodeId: operation.nodeId,
      runId: operation.runId,
    },
    Date.parse(operation.issuedAt),
  )
  return { request, permit }
}

export function runSandboxCompanyDispatchOperation(input: {
  writer: CompanyEventWriter
  request: unknown
  permitKey: Buffer
  nowMs: number
  permitTtlMs?: number
  executor: CompanySandboxOperationExecutor
  faultAfterReservation?: () => void
  faultAfterExecution?: () => void
  completionNowMs?: () => number
}): CompanySandboxOperationRunResultV1 {
  const request = validateCompanyDispatchExecutionRequest(input.request)
  assertPermitKey(input.permitKey)
  const permitTtlMs = input.permitTtlMs ?? 1_000
  if (
    !Number.isSafeInteger(input.nowMs) ||
    input.nowMs < 0 ||
    !Number.isSafeInteger(permitTtlMs) ||
    permitTtlMs < MIN_COMPANY_OPERATION_PERMIT_TTL_MS ||
    permitTtlMs > MAX_COMPANY_OPERATION_PERMIT_TTL_MS
  ) {
    throw new InvalidCompanyDispatchExecutionRequestError(
      'Operation timing is invalid',
    )
  }
  const digest = requestDigest(request)
  let operation = null as ReturnType<
    typeof projectCompanyDispatchOperationState
  >['operations'][number] | null
  const reservationEvent = input.writer.appendPlanned((history) => {
    const operationState = projectCompanyDispatchOperationState([...history])
    const existing = operationState.operations.find(
      (candidate) => candidate.operationId === request.operationId,
    )
    if (existing) {
      if (existing.requestDigest !== digest) {
        throw new CompanyDispatchOperationConflictError(
          'Operation ID is already bound to different request content',
        )
      }
      operation = existing
      return null
    }
    const dispatch = projectCompanyDispatchState([...history])
    const claim = dispatch.claims.find(
      (candidate) =>
        candidate.taskId === request.taskId && candidate.status === 'active',
    )
    if (!claim || input.nowMs >= Date.parse(claim.expiresAt)) {
      throw new CompanyDispatchOperationPermitExpiredError(
        'No active dispatch claim is available for operation',
      )
    }
    const expiresMs = input.nowMs + permitTtlMs
    if (
      !Number.isSafeInteger(expiresMs) ||
      expiresMs > Date.parse(claim.expiresAt)
    ) {
      throw new CompanyDispatchOperationPermitExpiredError(
        'Operation permit would outlive dispatch claim',
      )
    }
    return {
      eventType: 'task.operation_reserved',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: request.taskId,
      runId: claim.runId,
      occurredAt: new Date(input.nowMs).toISOString(),
      payload: {
        operationId: request.operationId,
        requestDigest: digest,
        action: request.action,
        claimId: claim.claimId,
        claimEpoch: claim.claimEpoch,
        workerId: claim.workerId,
        nodeId: claim.nodeId,
        runId: claim.runId,
        permitExpiresAt: new Date(expiresMs).toISOString(),
      },
    }
  }, input.nowMs)
  if (
    reservationEvent &&
    reservationEvent.eventType === 'task.operation_reserved' &&
    reservationEvent.taskId &&
    reservationEvent.runId
  ) {
    operation = {
      schemaVersion: 1,
      operationId: reservationEvent.payload.operationId,
      requestDigest: reservationEvent.payload.requestDigest,
      action: reservationEvent.payload.action,
      taskId: reservationEvent.taskId,
      runId: reservationEvent.runId,
      claimId: reservationEvent.payload.claimId,
      claimEpoch: reservationEvent.payload.claimEpoch,
      workerId: reservationEvent.payload.workerId,
      nodeId: reservationEvent.payload.nodeId,
      issuedAt: reservationEvent.occurredAt,
      permitExpiresAt: reservationEvent.payload.permitExpiresAt,
      status: 'reserved',
      outcome: null,
      receiptDigest: null,
      completedAt: null,
    }
  }
  if (!operation) {
    throw new CompanyDispatchOperationConflictError(
      'Reserved operation state is unavailable',
    )
  }
  if (operation.status === 'completed') {
    return {
      schemaVersion: 1,
      kind: 'company-sandbox-operation-run',
      operationId: operation.operationId,
      status: 'already-completed',
      outcome: operation.outcome as 'succeeded' | 'failed',
      receiptDigest: operation.receiptDigest as string,
      executionInvoked: false,
      productionExecutionEnabled: false,
      networkUsed: false,
      processSpawned: false,
      serviceInstalled: false,
    }
  }
  input.faultAfterReservation?.()
  const permit = signPermit(
    {
      schemaVersion: 1,
      kind: 'company-dispatch-operation-permit',
      operationId: operation.operationId,
      taskId: operation.taskId,
      action: operation.action,
      workSpecDigest: request.workSpecDigest,
      requestDigest: operation.requestDigest,
      claimId: operation.claimId,
      claimEpoch: operation.claimEpoch,
      workerId: operation.workerId,
      nodeId: operation.nodeId,
      runId: operation.runId,
      issuedAt: operation.issuedAt,
      expiresAt: operation.permitExpiresAt,
    },
    input.permitKey,
  )
  verifyCompanyDispatchOperationPermit(
    permit,
    input.permitKey,
    request,
    {
      workerId: operation.workerId,
      nodeId: operation.nodeId,
      runId: operation.runId,
    },
    input.nowMs,
  )
  const receipt = validateCompanySandboxExecutionReceipt(
    input.executor(structuredClone(request), structuredClone(permit)),
    request.operationId,
  )
  input.faultAfterExecution?.()
  const completion = completeSandboxCompanyDispatchOperation({
    writer: input.writer,
    request,
    receipt,
    nowMs: input.completionNowMs?.() ?? input.nowMs,
  })
  return {
    schemaVersion: 1,
    kind: 'company-sandbox-operation-run',
    operationId: request.operationId,
    status: 'completed',
    outcome: completion.outcome,
    receiptDigest: completion.receiptDigest,
    executionInvoked: true,
    productionExecutionEnabled: false,
    networkUsed: false,
    processSpawned: false,
    serviceInstalled: false,
  }
}
