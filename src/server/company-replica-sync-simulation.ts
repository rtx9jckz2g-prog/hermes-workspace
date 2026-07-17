import { basename, isAbsolute, normalize } from 'node:path'
import type { BoardHostId } from '../lib/company-host-lease'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const CHECKSUM = /^[a-f0-9]{64}$/
const MAX_DATE_MS = 8_640_000_000_000_000
const INPUT_KEYS = [
  'clientHostId',
  'destinationPath',
  'enabled',
  'intervalMs',
  'maxBackoffMs',
  'nowMs',
  'requestId',
  'schemaVersion',
  'sourceUrl',
  'state',
  'timeoutMs',
]
const STATE_KEYS = [
  'consecutiveFailures',
  'lastAttemptAtMs',
  'lastSequence',
  'lastSnapshotChecksum',
  'lastSourceEpoch',
  'lastSuccessAtMs',
  'nextAttemptAtMs',
  'schemaVersion',
]

export type CompanyReplicaSyncSimulationState = {
  schemaVersion: 1
  lastAttemptAtMs: number | null
  lastSuccessAtMs: number | null
  nextAttemptAtMs: number
  consecutiveFailures: number
  lastSnapshotChecksum: string | null
  lastSourceEpoch: number | null
  lastSequence: number | null
}

export type CompanyReplicaSyncSimulationReason =
  | 'invalid-input'
  | 'disabled'
  | 'not-due'
  | 'dry-run-pull-proposal'

export type CompanyReplicaSyncSimulationResult = {
  schemaVersion: 1
  state: 'blocked' | 'idle' | 'proposed'
  reason: CompanyReplicaSyncSimulationReason
  requestId: string | null
  clientHostId: 'mini'
  expectedSourceHostId: 'mac-studio'
  sourceUrl: string | null
  destinationPath: string | null
  dueAtMs: number | null
  proposedAtMs: number | null
  timeoutMs: number | null
  observedSourceEpoch: number | null
  observedSequence: number | null
  observedSnapshotChecksum: string | null
  simulated: true
  credentialIncluded: false
  credentialRequired: true
  networkRequestMade: false
  snapshotPersisted: false
  liveStateChanged: false
  activationApplied: false
  leaseIssued: false
  writeEnabled: false
  automaticFailoverEnabled: false
  remoteDispatchEnabled: false
  productionActionAllowed: false
  humanApprovalRequired: true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: ReadonlyArray<string>,
): boolean {
  const actual = Object.keys(value).sort()
  const keys = [...expected].sort()
  return actual.length === keys.length && actual.every((key, index) => key === keys[index])
}

function isSafeNullableInteger(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 0)
}

function isPrivateReplicaUrl(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 2_048) return false
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return false
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/v1/company-event-replica'
  ) {
    return false
  }
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return true
  const parts = host.split('.')
  if (parts.length !== 4) return false
  const octets = parts.map((part) => Number(part))
  if (
    octets.some(
      (part, index) =>
        !Number.isInteger(part) ||
        part < 0 ||
        part > 255 ||
        String(part) !== parts[index],
    )
  ) {
    return false
  }
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

function isIsolatedStandbyPath(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 4_096 || !isAbsolute(input)) {
    return false
  }
  const path = normalize(input)
  return basename(path) === 'company-event-replica-standby.json'
}

function validateState(input: unknown): CompanyReplicaSyncSimulationState | null {
  if (!isRecord(input) || !hasExactKeys(input, STATE_KEYS)) return null
  if (
    input.schemaVersion !== 1 ||
    !isSafeNullableInteger(input.lastAttemptAtMs) ||
    !isSafeNullableInteger(input.lastSuccessAtMs) ||
    !Number.isSafeInteger(input.nextAttemptAtMs) ||
    (input.nextAttemptAtMs as number) < 0 ||
    (input.nextAttemptAtMs as number) > MAX_DATE_MS ||
    !Number.isSafeInteger(input.consecutiveFailures) ||
    (input.consecutiveFailures as number) < 0 ||
    (input.consecutiveFailures as number) > 1_000_000 ||
    (input.lastSnapshotChecksum !== null &&
      (typeof input.lastSnapshotChecksum !== 'string' ||
        !CHECKSUM.test(input.lastSnapshotChecksum))) ||
    !isSafeNullableInteger(input.lastSourceEpoch) ||
    !isSafeNullableInteger(input.lastSequence)
  ) {
    return null
  }
  const lastAttemptAtMs = input.lastAttemptAtMs
  const lastSuccessAtMs = input.lastSuccessAtMs
  const nextAttemptAtMs = input.nextAttemptAtMs as number
  const consecutiveFailures = input.consecutiveFailures as number
  const lastSnapshotChecksum = input.lastSnapshotChecksum
  const lastSourceEpoch = input.lastSourceEpoch
  const lastSequence = input.lastSequence
  const hasSnapshot = lastSnapshotChecksum !== null
  if (
    (lastAttemptAtMs === null &&
      (lastSuccessAtMs !== null || consecutiveFailures !== 0)) ||
    (lastAttemptAtMs !== null &&
      consecutiveFailures === 0 &&
      lastSuccessAtMs !== lastAttemptAtMs) ||
    (lastAttemptAtMs !== null &&
      consecutiveFailures > 0 &&
      lastSuccessAtMs !== null &&
      lastSuccessAtMs >= lastAttemptAtMs) ||
    (lastAttemptAtMs !== null && nextAttemptAtMs < lastAttemptAtMs) ||
    (lastSuccessAtMs !== null &&
      (lastAttemptAtMs === null || lastSuccessAtMs > lastAttemptAtMs)) ||
    (lastSuccessAtMs === null && hasSnapshot) ||
    hasSnapshot !== (lastSourceEpoch !== null) ||
    hasSnapshot !== (lastSequence !== null) ||
    (lastSourceEpoch !== null && lastSourceEpoch < 1)
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    lastAttemptAtMs,
    lastSuccessAtMs,
    nextAttemptAtMs,
    consecutiveFailures,
    lastSnapshotChecksum,
    lastSourceEpoch,
    lastSequence,
  }
}

function result(
  state: CompanyReplicaSyncSimulationResult['state'],
  reason: CompanyReplicaSyncSimulationReason,
  input?: {
    requestId: string
    sourceUrl: string
    destinationPath: string
    dueAtMs: number
    nowMs?: number
    timeoutMs: number
    syncState: CompanyReplicaSyncSimulationState
  },
): CompanyReplicaSyncSimulationResult {
  return {
    schemaVersion: 1,
    state,
    reason,
    requestId: input?.requestId ?? null,
    clientHostId: 'mini',
    expectedSourceHostId: 'mac-studio',
    sourceUrl: input?.sourceUrl ?? null,
    destinationPath: input?.destinationPath ?? null,
    dueAtMs: input?.dueAtMs ?? null,
    proposedAtMs: input?.nowMs ?? null,
    timeoutMs: input?.timeoutMs ?? null,
    observedSourceEpoch: input?.syncState.lastSourceEpoch ?? null,
    observedSequence: input?.syncState.lastSequence ?? null,
    observedSnapshotChecksum: input?.syncState.lastSnapshotChecksum ?? null,
    simulated: true,
    credentialIncluded: false,
    credentialRequired: true,
    networkRequestMade: false,
    snapshotPersisted: false,
    liveStateChanged: false,
    activationApplied: false,
    leaseIssued: false,
    writeEnabled: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
    productionActionAllowed: false,
    humanApprovalRequired: true,
  }
}

export function planCompanyReplicaSyncSimulation(
  rawInput: unknown,
): CompanyReplicaSyncSimulationResult {
  if (!isRecord(rawInput) || !hasExactKeys(rawInput, INPUT_KEYS)) {
    return result('blocked', 'invalid-input')
  }
  const syncState = validateState(rawInput.state)
  if (
    rawInput.schemaVersion !== 1 ||
    typeof rawInput.enabled !== 'boolean' ||
    rawInput.clientHostId !== 'mini' ||
    typeof rawInput.requestId !== 'string' ||
    !IDENTIFIER.test(rawInput.requestId) ||
    !isPrivateReplicaUrl(rawInput.sourceUrl) ||
    !isIsolatedStandbyPath(rawInput.destinationPath) ||
    !Number.isSafeInteger(rawInput.nowMs) ||
    (rawInput.nowMs as number) < 0 ||
    (rawInput.nowMs as number) > MAX_DATE_MS ||
    !Number.isSafeInteger(rawInput.intervalMs) ||
    (rawInput.intervalMs as number) < 1_000 ||
    (rawInput.intervalMs as number) > 300_000 ||
    !Number.isSafeInteger(rawInput.maxBackoffMs) ||
    (rawInput.maxBackoffMs as number) < (rawInput.intervalMs as number) ||
    (rawInput.maxBackoffMs as number) > 3_600_000 ||
    !Number.isSafeInteger(rawInput.timeoutMs) ||
    (rawInput.timeoutMs as number) < 100 ||
    (rawInput.timeoutMs as number) > 60_000 ||
    !syncState
  ) {
    return result('blocked', 'invalid-input')
  }
  if (
    syncState.lastAttemptAtMs !== null &&
    (rawInput.nowMs as number) < syncState.lastAttemptAtMs
  ) {
    return result('blocked', 'invalid-input')
  }
  const context = {
    requestId: rawInput.requestId,
    sourceUrl: rawInput.sourceUrl,
    destinationPath: normalize(rawInput.destinationPath),
    dueAtMs: syncState.nextAttemptAtMs,
    timeoutMs: rawInput.timeoutMs as number,
    syncState,
  }
  if (!rawInput.enabled) return result('idle', 'disabled', context)
  if ((rawInput.nowMs as number) < syncState.nextAttemptAtMs) {
    return result('idle', 'not-due', context)
  }
  return result('proposed', 'dry-run-pull-proposal', {
    ...context,
    nowMs: rawInput.nowMs as number,
  })
}

export function expectedCompanyReplicaSourceHost(
  clientHostId: BoardHostId,
): BoardHostId {
  return clientHostId === 'mini' ? 'mac-studio' : 'mini'
}

export type CompanyReplicaSyncTransitionResult = {
  schemaVersion: 1
  state: 'blocked' | 'recorded'
  reason: 'invalid-outcome' | 'success-recorded' | 'failure-recorded'
  nextState: CompanyReplicaSyncSimulationState | null
  simulated: true
  credentialIncluded: false
  credentialRequired: true
  statePersisted: false
  networkRequestMade: false
  snapshotPersisted: false
  liveStateChanged: false
  activationApplied: false
  leaseIssued: false
  writeEnabled: false
  automaticFailoverEnabled: false
  remoteDispatchEnabled: false
  productionActionAllowed: false
  humanApprovalRequired: true
}

const OUTCOME_KEYS = [
  'intervalMs',
  'maxBackoffMs',
  'nowMs',
  'outcome',
  'previousState',
  'schemaVersion',
  'snapshot',
]
const OUTCOME_SNAPSHOT_KEYS = [
  'checksum',
  'lastSequence',
  'sourceEpoch',
]

function transition(
  reason: CompanyReplicaSyncTransitionResult['reason'],
  nextState: CompanyReplicaSyncSimulationState | null,
): CompanyReplicaSyncTransitionResult {
  return {
    schemaVersion: 1,
    state: nextState ? 'recorded' : 'blocked',
    reason,
    nextState: nextState ? structuredClone(nextState) : null,
    simulated: true,
    credentialIncluded: false,
    credentialRequired: true,
    statePersisted: false,
    networkRequestMade: false,
    snapshotPersisted: false,
    liveStateChanged: false,
    activationApplied: false,
    leaseIssued: false,
    writeEnabled: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
    productionActionAllowed: false,
    humanApprovalRequired: true,
  }
}

export function recordCompanyReplicaSyncSimulationOutcome(
  rawInput: unknown,
): CompanyReplicaSyncTransitionResult {
  if (!isRecord(rawInput) || !hasExactKeys(rawInput, OUTCOME_KEYS)) {
    return transition('invalid-outcome', null)
  }
  const previous = validateState(rawInput.previousState)
  if (
    rawInput.schemaVersion !== 1 ||
    !previous ||
    !Number.isSafeInteger(rawInput.nowMs) ||
    (rawInput.nowMs as number) < 0 ||
    (rawInput.nowMs as number) > MAX_DATE_MS ||
    !Number.isSafeInteger(rawInput.intervalMs) ||
    (rawInput.intervalMs as number) < 1_000 ||
    (rawInput.intervalMs as number) > 300_000 ||
    !Number.isSafeInteger(rawInput.maxBackoffMs) ||
    (rawInput.maxBackoffMs as number) < (rawInput.intervalMs as number) ||
    (rawInput.maxBackoffMs as number) > 3_600_000 ||
    (rawInput.outcome !== 'success' && rawInput.outcome !== 'failure') ||
    (rawInput.nowMs as number) < previous.nextAttemptAtMs ||
    (previous.lastAttemptAtMs !== null &&
      (rawInput.nowMs as number) < previous.lastAttemptAtMs)
  ) {
    return transition('invalid-outcome', null)
  }
  const nowMs = rawInput.nowMs as number
  const intervalMs = rawInput.intervalMs as number
  const maxBackoffMs = rawInput.maxBackoffMs as number
  if (rawInput.outcome === 'success') {
    const snapshot = rawInput.snapshot
    if (
      !isRecord(snapshot) ||
      !hasExactKeys(snapshot, OUTCOME_SNAPSHOT_KEYS) ||
      typeof snapshot.checksum !== 'string' ||
      !CHECKSUM.test(snapshot.checksum) ||
      !Number.isSafeInteger(snapshot.sourceEpoch) ||
      (snapshot.sourceEpoch as number) < 1 ||
      !Number.isSafeInteger(snapshot.lastSequence) ||
      (snapshot.lastSequence as number) < 0 ||
      (previous.lastSourceEpoch !== null &&
        (snapshot.sourceEpoch as number) < previous.lastSourceEpoch) ||
      (previous.lastSequence !== null &&
        (snapshot.lastSequence as number) < previous.lastSequence) ||
      nowMs > MAX_DATE_MS - intervalMs
    ) {
      return transition('invalid-outcome', null)
    }
    return transition('success-recorded', {
      schemaVersion: 1,
      lastAttemptAtMs: nowMs,
      lastSuccessAtMs: nowMs,
      nextAttemptAtMs: nowMs + intervalMs,
      consecutiveFailures: 0,
      lastSnapshotChecksum: snapshot.checksum,
      lastSourceEpoch: snapshot.sourceEpoch as number,
      lastSequence: snapshot.lastSequence as number,
    })
  }
  if (rawInput.snapshot !== null || previous.consecutiveFailures >= 1_000_000) {
    return transition('invalid-outcome', null)
  }
  const failureCount = previous.consecutiveFailures + 1
  let delayMs = intervalMs
  for (let index = 1; index < failureCount && delayMs < maxBackoffMs; index += 1) {
    delayMs = Math.min(maxBackoffMs, delayMs * 2)
  }
  if (nowMs > MAX_DATE_MS - delayMs) {
    return transition('invalid-outcome', null)
  }
  return transition('failure-recorded', {
    ...structuredClone(previous),
    lastAttemptAtMs: nowMs,
    nextAttemptAtMs: nowMs + delayMs,
    consecutiveFailures: failureCount,
  })
}
