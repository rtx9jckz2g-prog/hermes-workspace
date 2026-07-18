import type { FleetNodeId } from './fleet-types'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const CLAIM_STATUSES = new Set<CompanyDispatchClaimStatus>([
  'active',
  'released',
  'expired',
])
const ALLOWED_NODES = new Set<FleetNodeId>(['mac-studio', 'mini'])
const MIN_TTL_MS = 15_000
const MAX_TTL_MS = 60_000
const MAX_DATE_MS = 8_640_000_000_000_000
const MAX_CLAIMS = 10_000

export type CompanyDispatchClaimStatus = 'active' | 'released' | 'expired'

export type CompanyDispatchClaimV1 = {
  schemaVersion: 1
  requestId: string
  taskId: string
  claimId: string
  claimEpoch: number
  workerId: string
  nodeId: 'mac-studio' | 'mini'
  runId: string
  issuedAt: string
  initialExpiresAt: string
  renewedAt: string
  expiresAt: string
  status: CompanyDispatchClaimStatus
}

export type CompanyDispatchStateV1 = {
  schemaVersion: 1
  claims: Array<CompanyDispatchClaimV1>
}

export type ClaimCompanyDispatchInput = {
  requestId: string
  taskId: string
  claimId: string
  workerId: string
  nodeId: 'mac-studio' | 'mini'
  runId: string
  nowMs: number
  ttlMs: number
}

export type CompanyDispatchFence = Pick<
  CompanyDispatchClaimV1,
  'taskId' | 'claimId' | 'claimEpoch' | 'workerId' | 'nodeId' | 'runId'
>

export const EMPTY_COMPANY_DISPATCH_STATE: CompanyDispatchStateV1 = {
  schemaVersion: 1,
  claims: [],
}

export class InvalidCompanyDispatchStateError extends Error {}
export class CompanyDispatchClaimConflictError extends Error {}
export class CompanyDispatchClaimFencedError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertExactKeys(
  value: Record<string, unknown>,
  expected: ReadonlyArray<string>,
  name: string,
): void {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (
    actual.length !== wanted.length ||
    actual.some((key, index) => key !== wanted[index])
  ) {
    throw new InvalidCompanyDispatchStateError(
      `${name} contains missing or non-allowlisted fields`,
    )
  }
}

function assertIdentifier(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new InvalidCompanyDispatchStateError(`${name} is invalid`)
  }
}

function assertRuntimeMs(value: unknown, name: string): asserts value is number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) > MAX_DATE_MS
  ) {
    throw new InvalidCompanyDispatchStateError(`${name} is invalid`)
  }
}

function toIso(nowMs: number): string {
  assertRuntimeMs(nowMs, 'nowMs')
  return new Date(nowMs).toISOString()
}

function assertCanonicalIso(value: unknown, name: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(Date.parse(value)).toISOString() !== value
  ) {
    throw new InvalidCompanyDispatchStateError(`${name} is invalid`)
  }
}

function assertTtl(ttlMs: number): void {
  if (
    !Number.isSafeInteger(ttlMs) ||
    ttlMs < MIN_TTL_MS ||
    ttlMs > MAX_TTL_MS
  ) {
    throw new InvalidCompanyDispatchStateError(
      `ttlMs must be between ${MIN_TTL_MS} and ${MAX_TTL_MS}`,
    )
  }
}

function validateClaim(input: unknown): CompanyDispatchClaimV1 {
  if (!isRecord(input)) {
    throw new InvalidCompanyDispatchStateError('Dispatch claim must be an object')
  }
  assertExactKeys(
    input,
    [
      'schemaVersion',
      'requestId',
      'taskId',
      'claimId',
      'claimEpoch',
      'workerId',
      'nodeId',
      'runId',
      'issuedAt',
      'initialExpiresAt',
      'renewedAt',
      'expiresAt',
      'status',
    ],
    'Dispatch claim',
  )
  if (
    input.schemaVersion !== 1 ||
    !Number.isSafeInteger(input.claimEpoch) ||
    (input.claimEpoch as number) < 1 ||
    !CLAIM_STATUSES.has(input.status as CompanyDispatchClaimStatus) ||
    !ALLOWED_NODES.has(input.nodeId as FleetNodeId)
  ) {
    throw new InvalidCompanyDispatchStateError('Dispatch claim header is invalid')
  }
  for (const [name, value] of [
    ['requestId', input.requestId],
    ['taskId', input.taskId],
    ['claimId', input.claimId],
    ['workerId', input.workerId],
    ['runId', input.runId],
  ] as const) {
    assertIdentifier(value, name)
  }
  assertCanonicalIso(input.issuedAt, 'issuedAt')
  assertCanonicalIso(input.initialExpiresAt, 'initialExpiresAt')
  assertCanonicalIso(input.renewedAt, 'renewedAt')
  assertCanonicalIso(input.expiresAt, 'expiresAt')
  const issuedAtMs = Date.parse(input.issuedAt)
  const initialExpiresAtMs = Date.parse(input.initialExpiresAt)
  const renewedAtMs = Date.parse(input.renewedAt)
  const expiresAtMs = Date.parse(input.expiresAt)
  const initialTtlMs = initialExpiresAtMs - issuedAtMs
  const currentTtlMs = expiresAtMs - renewedAtMs
  if (
    renewedAtMs < issuedAtMs ||
    initialTtlMs < MIN_TTL_MS ||
    initialTtlMs > MAX_TTL_MS ||
    currentTtlMs < MIN_TTL_MS ||
    currentTtlMs > MAX_TTL_MS ||
    (renewedAtMs === issuedAtMs && initialExpiresAtMs !== expiresAtMs)
  ) {
    throw new InvalidCompanyDispatchStateError(
      'Dispatch claim timestamps are incoherent',
    )
  }
  return input as CompanyDispatchClaimV1
}

export function validateCompanyDispatchState(
  input: unknown,
): CompanyDispatchStateV1 {
  if (!isRecord(input)) {
    throw new InvalidCompanyDispatchStateError('Dispatch state must be an object')
  }
  assertExactKeys(input, ['schemaVersion', 'claims'], 'Dispatch state')
  if (
    input.schemaVersion !== 1 ||
    !Array.isArray(input.claims) ||
    input.claims.length > MAX_CLAIMS
  ) {
    throw new InvalidCompanyDispatchStateError('Dispatch state header is invalid')
  }
  const claims = input.claims.map(validateClaim)
  if (new Set(claims.map((claim) => claim.claimId)).size !== claims.length) {
    throw new InvalidCompanyDispatchStateError('Duplicate dispatch claim IDs')
  }
  if (new Set(claims.map((claim) => claim.requestId)).size !== claims.length) {
    throw new InvalidCompanyDispatchStateError('Duplicate dispatch request IDs')
  }
  const lastEpochByTask = new Map<string, number>()
  const lastStatusByTask = new Map<string, CompanyDispatchClaimStatus>()
  for (const claim of claims) {
    const previousEpoch = lastEpochByTask.get(claim.taskId) ?? 0
    if (claim.claimEpoch !== previousEpoch + 1) {
      throw new InvalidCompanyDispatchStateError(
        'Dispatch claim epochs must be contiguous per task',
      )
    }
    if (lastStatusByTask.get(claim.taskId) === 'active') {
      throw new InvalidCompanyDispatchStateError(
        'An active dispatch claim cannot have a successor',
      )
    }
    lastEpochByTask.set(claim.taskId, claim.claimEpoch)
    lastStatusByTask.set(claim.taskId, claim.status)
  }
  return { schemaVersion: 1, claims: structuredClone(claims) }
}

function latestClaim(
  state: CompanyDispatchStateV1,
  taskId: string,
): CompanyDispatchClaimV1 | null {
  for (let index = state.claims.length - 1; index >= 0; index -= 1) {
    if (state.claims[index].taskId === taskId) return state.claims[index]
  }
  return null
}

function sameClaimRequest(
  claim: CompanyDispatchClaimV1,
  input: ClaimCompanyDispatchInput,
): boolean {
  return (
    claim.requestId === input.requestId &&
    claim.taskId === input.taskId &&
    claim.claimId === input.claimId &&
    claim.workerId === input.workerId &&
    claim.nodeId === input.nodeId &&
    claim.runId === input.runId &&
    claim.issuedAt === toIso(input.nowMs) &&
    Date.parse(claim.initialExpiresAt) - Date.parse(claim.issuedAt) ===
      input.ttlMs
  )
}

export function claimCompanyDispatch(
  current: CompanyDispatchStateV1,
  input: ClaimCompanyDispatchInput,
): { state: CompanyDispatchStateV1; claim: CompanyDispatchClaimV1 } {
  const state = validateCompanyDispatchState(current)
  for (const [name, value] of [
    ['requestId', input.requestId],
    ['taskId', input.taskId],
    ['claimId', input.claimId],
    ['workerId', input.workerId],
    ['runId', input.runId],
  ] as const) {
    assertIdentifier(value, name)
  }
  if (!ALLOWED_NODES.has(input.nodeId)) {
    throw new InvalidCompanyDispatchStateError('nodeId is invalid')
  }
  assertTtl(input.ttlMs)
  const nowIso = toIso(input.nowMs)
  if (input.nowMs + input.ttlMs > MAX_DATE_MS) {
    throw new InvalidCompanyDispatchStateError('Dispatch claim expiry exceeds Date limit')
  }

  const matchingRequest = state.claims.find(
    (claim) => claim.requestId === input.requestId,
  )
  if (matchingRequest) {
    if (!sameClaimRequest(matchingRequest, input)) {
      throw new CompanyDispatchClaimConflictError(
        'Dispatch request ID was reused with different claim content',
      )
    }
    return { state, claim: structuredClone(matchingRequest) }
  }
  if (state.claims.some((claim) => claim.claimId === input.claimId)) {
    throw new CompanyDispatchClaimConflictError(
      'Dispatch claim ID already exists',
    )
  }

  const previous = latestClaim(state, input.taskId)
  if (previous?.status === 'active') {
    const expiresAtMs = Date.parse(previous.expiresAt)
    if (input.nowMs < expiresAtMs) {
      throw new CompanyDispatchClaimConflictError(
        'Task already has an active dispatch claim',
      )
    }
    throw new CompanyDispatchClaimConflictError(
      'Expired active claim must be durably expired before reassignment',
    )
  }
  const claim: CompanyDispatchClaimV1 = {
    schemaVersion: 1,
    requestId: input.requestId,
    taskId: input.taskId,
    claimId: input.claimId,
    claimEpoch: (previous?.claimEpoch ?? 0) + 1,
    workerId: input.workerId,
    nodeId: input.nodeId,
    runId: input.runId,
    issuedAt: nowIso,
    initialExpiresAt: new Date(input.nowMs + input.ttlMs).toISOString(),
    renewedAt: nowIso,
    expiresAt: new Date(input.nowMs + input.ttlMs).toISOString(),
    status: 'active',
  }
  return {
    state: validateCompanyDispatchState({
      schemaVersion: 1,
      claims: [...state.claims, claim],
    }),
    claim: structuredClone(claim),
  }
}

function findClaimIndex(
  state: CompanyDispatchStateV1,
  fence: CompanyDispatchFence,
): number {
  const index = state.claims.findIndex(
    (claim) => claim.taskId === fence.taskId && claim.claimId === fence.claimId,
  )
  if (index < 0) throw new CompanyDispatchClaimFencedError('Dispatch claim is unknown')
  const claim = state.claims[index]
  if (
    claim.claimEpoch !== fence.claimEpoch ||
    claim.workerId !== fence.workerId ||
    claim.nodeId !== fence.nodeId ||
    claim.runId !== fence.runId
  ) {
    throw new CompanyDispatchClaimFencedError('Dispatch claim identity is fenced')
  }
  if (latestClaim(state, fence.taskId)?.claimId !== claim.claimId) {
    throw new CompanyDispatchClaimFencedError('Dispatch claim was superseded')
  }
  return index
}

export function renewCompanyDispatch(
  current: CompanyDispatchStateV1,
  fence: CompanyDispatchFence,
  nowMs: number,
  ttlMs: number,
): { state: CompanyDispatchStateV1; claim: CompanyDispatchClaimV1 } {
  const state = validateCompanyDispatchState(current)
  assertTtl(ttlMs)
  toIso(nowMs)
  if (nowMs + ttlMs > MAX_DATE_MS) {
    throw new InvalidCompanyDispatchStateError('Dispatch renewal exceeds Date limit')
  }
  const index = findClaimIndex(state, fence)
  const claim = state.claims[index]
  if (claim.status !== 'active' || nowMs >= Date.parse(claim.expiresAt)) {
    throw new CompanyDispatchClaimFencedError('Expired dispatch claim cannot renew')
  }
  const renewedAt = new Date(nowMs).toISOString()
  const expiresAt = new Date(nowMs + ttlMs).toISOString()
  if (
    nowMs < Date.parse(claim.renewedAt) ||
    Date.parse(expiresAt) <= Date.parse(claim.expiresAt)
  ) {
    throw new CompanyDispatchClaimFencedError(
      'Dispatch renewal must move time and expiry forward',
    )
  }
  const renewed: CompanyDispatchClaimV1 = {
    ...claim,
    renewedAt,
    expiresAt,
  }
  const claims = [...state.claims]
  claims[index] = renewed
  return {
    state: validateCompanyDispatchState({ schemaVersion: 1, claims }),
    claim: structuredClone(renewed),
  }
}

export function expireCompanyDispatch(
  current: CompanyDispatchStateV1,
  fence: CompanyDispatchFence,
  nowMs: number,
): { state: CompanyDispatchStateV1; claim: CompanyDispatchClaimV1 } {
  const state = validateCompanyDispatchState(current)
  toIso(nowMs)
  const index = findClaimIndex(state, fence)
  const claim = state.claims[index]
  if (claim.status === 'expired') return { state, claim: structuredClone(claim) }
  if (claim.status !== 'active') {
    throw new CompanyDispatchClaimFencedError('Only an active claim can expire')
  }
  if (nowMs < Date.parse(claim.expiresAt)) {
    throw new CompanyDispatchClaimFencedError('Active dispatch claim has not expired')
  }
  const expired: CompanyDispatchClaimV1 = { ...claim, status: 'expired' }
  const claims = [...state.claims]
  claims[index] = expired
  return {
    state: validateCompanyDispatchState({ schemaVersion: 1, claims }),
    claim: structuredClone(expired),
  }
}

export function releaseCompanyDispatch(
  current: CompanyDispatchStateV1,
  fence: CompanyDispatchFence,
): { state: CompanyDispatchStateV1; claim: CompanyDispatchClaimV1 } {
  const state = validateCompanyDispatchState(current)
  const index = findClaimIndex(state, fence)
  const claim = state.claims[index]
  if (claim.status === 'released') return { state, claim: structuredClone(claim) }
  if (claim.status !== 'active') {
    throw new CompanyDispatchClaimFencedError('Only an active claim can release')
  }
  const released: CompanyDispatchClaimV1 = { ...claim, status: 'released' }
  const claims = [...state.claims]
  claims[index] = released
  return {
    state: validateCompanyDispatchState({ schemaVersion: 1, claims }),
    claim: structuredClone(released),
  }
}

export function assertCompanyDispatchFence(
  current: CompanyDispatchStateV1,
  fence: CompanyDispatchFence,
  nowMs: number,
): CompanyDispatchClaimV1 {
  const state = validateCompanyDispatchState(current)
  toIso(nowMs)
  const claim = state.claims[findClaimIndex(state, fence)]
  if (claim.status !== 'active' || nowMs >= Date.parse(claim.expiresAt)) {
    throw new CompanyDispatchClaimFencedError('Dispatch claim is inactive or expired')
  }
  return structuredClone(claim)
}
