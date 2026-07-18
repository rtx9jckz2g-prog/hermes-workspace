import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  CompanyReplicaTransportBusyError,
  CompanyReplicaTransportError,
  pullCompanyReplicaTransportSnapshot,
  readCompanyReplicaTransportSnapshot,
} from './company-event-replica-transport'
import type { CompanyReplicaTransportSnapshot } from './company-event-replica-transport'

const MAX_DATE_MS = 8_640_000_000_000_000
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const CHECKSUM = /^[a-f0-9]{64}$/
const ENDPOINT_ID = 'mac-studio-replica-v1' as const
const CONTROLLER = 'mini-authenticated-replica-run-once' as const
const PRODUCTION_ENDPOINT =
  'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot'
const STATE_KEYS = [
  'blocked',
  'consecutiveTransientFailures',
  'controller',
  'enabled',
  'endpointId',
  'lastAttemptAtMs',
  'lastFailureAtMs',
  'lastFailureCode',
  'lastSnapshot',
  'lastSuccessAtMs',
  'nextAttemptAtMs',
  'pending',
  'schemaVersion',
]
const SNAPSHOT_IDENTITY_KEYS = [
  'checksum',
  'generatedAt',
  'lastSequence',
  'sourceEpoch',
  'sourceHostId',
]
const PENDING_KEYS = [
  'candidate',
  'endpointId',
  'phase',
  'requestId',
  'runId',
  'schemaVersion',
  'startedAtMs',
]
const BLOCKED_KEYS = ['atMs', 'code']

export class MiniReplicaRunCrashFault extends Error {}

export type MiniReplicaTransientFailureCode =
  | 'timeout'
  | 'network-unavailable'
  | 'source-busy'
  | 'source-5xx'
  | 'rate-limited'
  | 'snapshot-persist-uncertain'

export type MiniReplicaBlockedCode =
  | 'disabled'
  | 'configuration-invalid'
  | 'controller-state-invalid'
  | 'standby-snapshot-invalid'
  | 'endpoint-rejected'
  | 'response-request-id-mismatch'
  | 'response-invalid'
  | 'snapshot-nonmonotonic'
  | 'storage-integrity-failure'

export type MiniReplicaSnapshotIdentity = {
  checksum: string
  sourceHostId: 'mac-studio'
  sourceEpoch: number
  lastSequence: number
  generatedAt: string
}

export type MiniReplicaRunJournalV1 = {
  schemaVersion: 1
  phase: 'fetching' | 'snapshot-ready'
  runId: string
  requestId: string
  endpointId: typeof ENDPOINT_ID
  startedAtMs: number
  candidate: MiniReplicaSnapshotIdentity | null
}

export type MiniReplicaControllerStateV1 = {
  schemaVersion: 1
  controller: typeof CONTROLLER
  enabled: boolean
  endpointId: typeof ENDPOINT_ID
  nextAttemptAtMs: number
  consecutiveTransientFailures: number
  lastAttemptAtMs: number | null
  lastSuccessAtMs: number | null
  lastFailureAtMs: number | null
  lastFailureCode: MiniReplicaTransientFailureCode | null
  lastSnapshot: MiniReplicaSnapshotIdentity | null
  blocked: { code: MiniReplicaBlockedCode; atMs: number } | null
  pending: MiniReplicaRunJournalV1 | null
}

export type MiniReplicaRunOnceResult = {
  schemaVersion: 1
  state: 'blocked' | 'busy' | 'disabled' | 'not-due' | 'failed' | 'succeeded' | 'recovered'
  code: MiniReplicaBlockedCode | MiniReplicaTransientFailureCode | 'lock-held' | 'not-due' | 'success' | 'recovered-success'
  networkRequestMade: boolean
  snapshotPersisted: boolean
  controllerStatePersisted: boolean
  liveStateChanged: false
  activationApplied: false
  leaseIssued: false
  writeEnabled: false
  automaticFailoverEnabled: false
  remoteDispatchEnabled: false
  productionActionAllowed: false
  humanApprovalRequired: true
  nextAttemptAtMs: number | null
  snapshot: MiniReplicaSnapshotIdentity | null
}

export type MiniReplicaLockFileOps = {
  mkdir: (path: string) => void
  writeOwner: (path: string, content: string) => void
  fsync: (path: string) => void
  remove: (path: string) => void
  fsyncParent: (path: string) => void
}

export type MiniReplicaRunOnceInput = {
  stateDir: string
  enabled: boolean
  nowMs: number
  intervalMs: number
  maxBackoffMs: number
  timeoutMs: number
  requestId: string
  credentialProvider: () => string
  fetchImpl?: typeof fetch
  lockFileOps?: MiniReplicaLockFileOps
  fault?: (stage: 'after-fetching-state' | 'after-snapshot-ready' | 'after-snapshot-persist') => void
}

export const MINI_REPLICA_SNAPSHOT_RELATIVE_PATH =
  'company-board/replica/mini-from-mac-studio.snapshot.json'
export const MINI_REPLICA_STATE_RELATIVE_PATH =
  'company-board/replica/mini-replica-controller-state.json'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, expected: ReadonlyArray<string>) {
  const actual = Object.keys(value).sort()
  const sorted = [...expected].sort()
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index])
}

function isTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_DATE_MS
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value
}

function validateIdentity(value: unknown): MiniReplicaSnapshotIdentity | null {
  if (!isRecord(value) || !hasExactKeys(value, SNAPSHOT_IDENTITY_KEYS)) return null
  if (
    typeof value.checksum !== 'string' ||
    !CHECKSUM.test(value.checksum) ||
    value.sourceHostId !== 'mac-studio' ||
    !Number.isSafeInteger(value.sourceEpoch) ||
    (value.sourceEpoch as number) < 1 ||
    !Number.isSafeInteger(value.lastSequence) ||
    (value.lastSequence as number) < 0 ||
    !isCanonicalTimestamp(value.generatedAt)
  ) return null
  return structuredClone(value) as MiniReplicaSnapshotIdentity
}

function validatePending(value: unknown): MiniReplicaRunJournalV1 | null {
  if (!isRecord(value) || !hasExactKeys(value, PENDING_KEYS)) return null
  if (
    value.schemaVersion !== 1 ||
    (value.phase !== 'fetching' && value.phase !== 'snapshot-ready') ||
    typeof value.runId !== 'string' ||
    !IDENTIFIER.test(value.runId) ||
    typeof value.requestId !== 'string' ||
    !IDENTIFIER.test(value.requestId) ||
    value.endpointId !== ENDPOINT_ID ||
    !isTime(value.startedAtMs)
  ) return null
  const candidate = value.candidate === null ? null : validateIdentity(value.candidate)
  if (
    (value.phase === 'fetching' && candidate !== null) ||
    (value.phase === 'snapshot-ready' && candidate === null)
  ) return null
  return { ...value, candidate } as MiniReplicaRunJournalV1
}

const TRANSIENT_CODES = new Set<MiniReplicaTransientFailureCode>([
  'timeout', 'network-unavailable', 'source-busy', 'source-5xx',
  'rate-limited', 'snapshot-persist-uncertain',
])
const BLOCKED_CODES = new Set<MiniReplicaBlockedCode>([
  'disabled', 'configuration-invalid', 'controller-state-invalid',
  'standby-snapshot-invalid', 'endpoint-rejected',
  'response-request-id-mismatch', 'response-invalid',
  'snapshot-nonmonotonic', 'storage-integrity-failure',
])

export function validateMiniReplicaControllerState(input: unknown): MiniReplicaControllerStateV1 {
  if (!isRecord(input) || !hasExactKeys(input, STATE_KEYS)) throw new Error('controller-state-invalid')
  const lastSnapshot = input.lastSnapshot === null ? null : validateIdentity(input.lastSnapshot)
  const pending = input.pending === null ? null : validatePending(input.pending)
  const blocked = input.blocked
  if (
    input.schemaVersion !== 1 || input.controller !== CONTROLLER ||
    typeof input.enabled !== 'boolean' || input.endpointId !== ENDPOINT_ID ||
    !isTime(input.nextAttemptAtMs) ||
    !Number.isSafeInteger(input.consecutiveTransientFailures) ||
    (input.consecutiveTransientFailures as number) < 0 ||
    (input.consecutiveTransientFailures as number) > 1_000_000 ||
    !(input.lastAttemptAtMs === null || isTime(input.lastAttemptAtMs)) ||
    !(input.lastSuccessAtMs === null || isTime(input.lastSuccessAtMs)) ||
    !(input.lastFailureAtMs === null || isTime(input.lastFailureAtMs)) ||
    !(input.lastFailureCode === null || TRANSIENT_CODES.has(input.lastFailureCode as MiniReplicaTransientFailureCode)) ||
    (input.lastSnapshot !== null && lastSnapshot === null) ||
    (input.pending !== null && pending === null) ||
    !(blocked === null || (isRecord(blocked) && hasExactKeys(blocked, BLOCKED_KEYS) &&
      BLOCKED_CODES.has(blocked.code as MiniReplicaBlockedCode) && isTime(blocked.atMs)))
  ) throw new Error('controller-state-invalid')
  const attempt = input.lastAttemptAtMs
  const success = input.lastSuccessAtMs
  const failure = input.lastFailureAtMs
  const failureCode = input.lastFailureCode as MiniReplicaTransientFailureCode | null
  const failures = input.consecutiveTransientFailures as number
  if (
    pending !== null &&
    (
      attempt === null ||
      pending.startedAtMs !== attempt ||
      (success !== null && success > pending.startedAtMs) ||
      (failure !== null && failure > pending.startedAtMs)
    )
  ) throw new Error('controller-state-invalid')
  if (
    (attempt === null && (success !== null || failure !== null || failureCode !== null || failures !== 0 || lastSnapshot !== null)) ||
    (success !== null && success > input.nextAttemptAtMs) ||
    (failure !== null && failure > input.nextAttemptAtMs) ||
    ((failure === null) !== (failureCode === null)) ||
    (failures === 0 && failureCode !== null) ||
    (failures > 0 && failureCode === null) ||
    ((success === null) !== (lastSnapshot === null)) ||
    (blocked !== null && pending !== null)
  ) throw new Error('controller-state-invalid')
  return structuredClone({ ...input, lastSnapshot, pending }) as MiniReplicaControllerStateV1
}

function identity(snapshot: CompanyReplicaTransportSnapshot): MiniReplicaSnapshotIdentity {
  return {
    checksum: snapshot.checksum,
    sourceHostId: 'mac-studio',
    sourceEpoch: snapshot.sourceLease.epoch,
    lastSequence: snapshot.sequenceState.lastSequence,
    generatedAt: snapshot.generatedAt,
  }
}

function defaultState(enabled: boolean): MiniReplicaControllerStateV1 {
  return {
    schemaVersion: 1, controller: CONTROLLER, enabled, endpointId: ENDPOINT_ID,
    nextAttemptAtMs: 0, consecutiveTransientFailures: 0,
    lastAttemptAtMs: null, lastSuccessAtMs: null, lastFailureAtMs: null,
    lastFailureCode: null, lastSnapshot: null, blocked: null, pending: null,
  }
}

function fsyncPath(path: string) {
  const descriptor = openSync(path, 'r')
  try { fsyncSync(descriptor) } finally { closeSync(descriptor) }
}

function assertRegularPrivateFile(path: string) {
  if (!existsSync(path)) return
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('storage-integrity-failure')
}

function assertDirectoryNoSymlink(path: string) {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('storage-integrity-failure')
  }
}

function ensureReplicaDirectory(stateDir: string): string {
  if (!isAbsolute(stateDir)) throw new Error('configuration-invalid')
  const root = resolve(stateDir)
  assertDirectoryNoSymlink(root)
  const companyDirectory = join(root, 'company-board')
  if (!existsSync(companyDirectory)) mkdirSync(companyDirectory, { mode: 0o700 })
  assertDirectoryNoSymlink(companyDirectory)
  chmodSync(companyDirectory, 0o700)
  const directory = join(companyDirectory, 'replica')
  if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700 })
  assertDirectoryNoSymlink(directory)
  chmodSync(directory, 0o700)
  return directory
}

function writeState(path: string, state: MiniReplicaControllerStateV1) {
  const validated = validateMiniReplicaControllerState(state)
  assertRegularPrivateFile(path)
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(validated, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    chmodSync(temporary, 0o600)
    fsyncPath(temporary)
    renameSync(temporary, path)
    fsyncPath(dirname(path))
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function readMiniReplicaControllerState(path: string): MiniReplicaControllerStateV1 | null {
  if (!existsSync(path)) return null
  assertRegularPrivateFile(path)
  try { return validateMiniReplicaControllerState(JSON.parse(readFileSync(path, 'utf8'))) }
  catch { throw new Error('controller-state-invalid') }
}

const DEFAULT_LOCK_FILE_OPS: MiniReplicaLockFileOps = {
  mkdir: (path) => mkdirSync(path, { mode: 0o700 }),
  writeOwner: (path, content) => {
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
  },
  fsync: fsyncPath,
  remove: (path) => rmSync(path, { recursive: true, force: true }),
  fsyncParent: (path) => fsyncPath(dirname(path)),
}

function isAlreadyExists(error: unknown): boolean {
  return isRecord(error) && error.code === 'EEXIST'
}

function acquireLock(
  path: string,
  runId: string,
  nowMs: number,
  fileOps: MiniReplicaLockFileOps,
): boolean {
  try {
    fileOps.mkdir(path)
  } catch (error) {
    if (isAlreadyExists(error)) return false
    throw error
  }
  try {
    const owner = join(path, 'owner.json')
    fileOps.writeOwner(
      owner,
      `${JSON.stringify({ schemaVersion: 1, runId, pid: process.pid, startedAtMs: nowMs })}\n`,
    )
    fileOps.fsync(owner)
    fileOps.fsync(path)
    fileOps.fsyncParent(path)
    return true
  } catch (error) {
    try {
      fileOps.remove(path)
      fileOps.fsyncParent(path)
    } catch {
      // Preserve the original acquisition failure; never treat cleanup as success.
    }
    throw error
  }
}

function releaseLock(path: string, fileOps: MiniReplicaLockFileOps) {
  fileOps.remove(path)
  fileOps.fsyncParent(path)
}

function result(
  state: MiniReplicaRunOnceResult['state'], code: MiniReplicaRunOnceResult['code'],
  networkRequestMade: boolean, snapshotPersisted: boolean,
  controllerStatePersisted: boolean, nextAttemptAtMs: number | null,
  snapshot: MiniReplicaSnapshotIdentity | null,
): MiniReplicaRunOnceResult {
  return {
    schemaVersion: 1, state, code, networkRequestMade, snapshotPersisted,
    controllerStatePersisted, liveStateChanged: false, activationApplied: false,
    leaseIssued: false, writeEnabled: false, automaticFailoverEnabled: false,
    remoteDispatchEnabled: false, productionActionAllowed: false,
    humanApprovalRequired: true, nextAttemptAtMs, snapshot,
  }
}

function nextWithDelay(nowMs: number, delayMs: number): number | null {
  if (nowMs > MAX_DATE_MS - delayMs) return null
  return nowMs + delayMs
}

function failureDelay(intervalMs: number, maxBackoffMs: number, failures: number) {
  let delay = intervalMs
  for (let index = 1; index < failures && delay < maxBackoffMs; index += 1) {
    delay = Math.min(maxBackoffMs, delay > Math.floor(maxBackoffMs / 2) ? maxBackoffMs : delay * 2)
  }
  return delay
}

function classify(error: unknown): MiniReplicaTransientFailureCode | MiniReplicaBlockedCode {
  const message = error instanceof Error ? error.message : ''
  if (message === 'configuration-invalid') return 'configuration-invalid'
  if (message.includes('status 423')) return 'source-busy'
  if (message.includes('status 429')) return 'rate-limited'
  if (/status 5\d\d/.test(message)) return 'source-5xx'
  if (message.includes('endpoint unavailable')) return message.includes('abort') ? 'timeout' : 'network-unavailable'
  if (message.includes('request binding') || message.includes('response headers')) return 'response-request-id-mismatch'
  if (message.includes('rolls back') || message.includes('not an extension') || message.includes('source-intent')) return 'snapshot-nonmonotonic'
  if (error instanceof CompanyReplicaTransportBusyError) return 'source-busy'
  if (error instanceof CompanyReplicaTransportError) return 'response-invalid'
  return 'snapshot-persist-uncertain'
}

function assertInput(input: MiniReplicaRunOnceInput) {
  if (
    !isAbsolute(input.stateDir) || typeof input.enabled !== 'boolean' ||
    !isTime(input.nowMs) || !Number.isSafeInteger(input.intervalMs) ||
    input.intervalMs < 1_000 || input.intervalMs > 300_000 ||
    !Number.isSafeInteger(input.maxBackoffMs) ||
    input.maxBackoffMs < input.intervalMs || input.maxBackoffMs > 3_600_000 ||
    !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 100 || input.timeoutMs > 60_000 ||
    !IDENTIFIER.test(input.requestId) || typeof input.credentialProvider !== 'function'
  ) throw new Error('configuration-invalid')
}

function reconcilePending(
  state: MiniReplicaControllerStateV1, snapshotPath: string, statePath: string,
  nowMs: number, intervalMs: number, maxBackoffMs: number,
): MiniReplicaRunOnceResult | null {
  if (!state.pending) return null
  if (state.pending.phase === 'snapshot-ready') {
    let snapshot: CompanyReplicaTransportSnapshot | null = null
    try { snapshot = readCompanyReplicaTransportSnapshot(snapshotPath) } catch { snapshot = null }
    const found = snapshot ? identity(snapshot) : null
    if (found && JSON.stringify(found) === JSON.stringify(state.pending.candidate)) {
      const next = nextWithDelay(nowMs, intervalMs)
      if (next === null) throw new Error('configuration-invalid')
      const recovered: MiniReplicaControllerStateV1 = {
        ...state, nextAttemptAtMs: next, consecutiveTransientFailures: 0,
        lastSuccessAtMs: nowMs, lastFailureAtMs: null, lastFailureCode: null,
        lastSnapshot: found, blocked: null, pending: null,
      }
      writeState(statePath, recovered)
      return result('recovered', 'recovered-success', false, false, true, next, found)
    }
  }
  const failures = state.consecutiveTransientFailures + 1
  const next = nextWithDelay(nowMs, failureDelay(intervalMs, maxBackoffMs, failures))
  if (next === null) throw new Error('configuration-invalid')
  const failed: MiniReplicaControllerStateV1 = {
    ...state, nextAttemptAtMs: next, consecutiveTransientFailures: failures,
    lastFailureAtMs: nowMs, lastFailureCode: 'snapshot-persist-uncertain',
    blocked: null, pending: null,
  }
  writeState(statePath, failed)
  return result('failed', 'snapshot-persist-uncertain', false, false, true, next, state.lastSnapshot)
}

export async function runMiniReplicaOnce(input: MiniReplicaRunOnceInput): Promise<MiniReplicaRunOnceResult> {
  try { assertInput(input) } catch (error) {
    const code = error instanceof Error && error.message === 'endpoint-rejected' ? 'endpoint-rejected' : 'configuration-invalid'
    return result('blocked', code, false, false, false, null, null)
  }
  if (!input.enabled) return result('disabled', 'disabled', false, false, false, null, null)
  let directory: string
  try { directory = ensureReplicaDirectory(input.stateDir) }
  catch { return result('blocked', 'storage-integrity-failure', false, false, false, null, null) }
  const snapshotPath = join(directory, 'mini-from-mac-studio.snapshot.json')
  const statePath = join(directory, 'mini-replica-controller-state.json')
  const lockPath = `${statePath}.lock`
  const runId = randomUUID()
  const lockFileOps = input.lockFileOps ?? DEFAULT_LOCK_FILE_OPS
  let acquired: boolean
  try {
    acquired = acquireLock(lockPath, runId, input.nowMs, lockFileOps)
  } catch {
    return result('blocked', 'storage-integrity-failure', false, false, false, null, null)
  }
  if (!acquired) return result('busy', 'lock-held', false, false, false, null, null)
  let networkRequestMade = false
  const execute = async (): Promise<MiniReplicaRunOnceResult> => {
    try {
    assertRegularPrivateFile(snapshotPath)
    let state = readMiniReplicaControllerState(statePath) ?? defaultState(true)
    if (!state.enabled || state.blocked) {
      return result('blocked', state.blocked?.code ?? 'disabled', false, false, false, state.nextAttemptAtMs, state.lastSnapshot)
    }
    const recovered = reconcilePending(state, snapshotPath, statePath, input.nowMs, input.intervalMs, input.maxBackoffMs)
    if (recovered) return recovered
    if (input.nowMs < state.nextAttemptAtMs) return result('not-due', 'not-due', false, false, false, state.nextAttemptAtMs, state.lastSnapshot)
    state = {
      ...state, lastAttemptAtMs: input.nowMs,
      pending: { schemaVersion: 1, phase: 'fetching', runId, requestId: input.requestId,
        endpointId: ENDPOINT_ID, startedAtMs: input.nowMs, candidate: null },
    }
    writeState(statePath, state)
    input.fault?.('after-fetching-state')
    const credential = input.credentialProvider()
    if (!credential || Buffer.byteLength(credential) > 256) {
      throw new Error('configuration-invalid')
    }
    networkRequestMade = true
    const snapshot = await pullCompanyReplicaTransportSnapshot({
      url: PRODUCTION_ENDPOINT,
      credential, clientHostId: 'mini', requestId: input.requestId,
      destinationPath: snapshotPath, timeoutMs: input.timeoutMs,
      fetchImpl: input.fetchImpl,
      beforePersist: (candidate) => {
        const candidateIdentity = identity(candidate)
        state = { ...state, pending: { ...state.pending!, phase: 'snapshot-ready', candidate: candidateIdentity } }
        writeState(statePath, state)
        input.fault?.('after-snapshot-ready')
      },
    })
    input.fault?.('after-snapshot-persist')
    const snapshotIdentity = identity(snapshot)
    const next = nextWithDelay(input.nowMs, input.intervalMs)
    if (next === null) throw new Error('configuration-invalid')
    state = {
      ...state, nextAttemptAtMs: next, consecutiveTransientFailures: 0,
      lastSuccessAtMs: input.nowMs, lastFailureAtMs: null, lastFailureCode: null,
      lastSnapshot: snapshotIdentity, blocked: null, pending: null,
    }
    writeState(statePath, state)
    return result('succeeded', 'success', true, true, true, next, snapshotIdentity)
  } catch (error) {
    if (error instanceof MiniReplicaRunCrashFault) throw error
    let state: MiniReplicaControllerStateV1
    try { state = readMiniReplicaControllerState(statePath) ?? defaultState(true) }
    catch { return result('blocked', 'controller-state-invalid', networkRequestMade, false, false, null, null) }
    if (state.pending?.phase === 'snapshot-ready') {
      const reconciled = reconcilePending(
        state,
        snapshotPath,
        statePath,
        input.nowMs,
        input.intervalMs,
        input.maxBackoffMs,
      )
      if (reconciled) {
        return { ...reconciled, networkRequestMade }
      }
    }
    const code = classify(error)
    if (BLOCKED_CODES.has(code as MiniReplicaBlockedCode)) {
      const blockedState: MiniReplicaControllerStateV1 = {
        ...state, blocked: { code: code as MiniReplicaBlockedCode, atMs: input.nowMs }, pending: null,
      }
      try { writeState(statePath, blockedState) } catch {
        return result('blocked', 'storage-integrity-failure', networkRequestMade, false, false, null, state.lastSnapshot)
      }
      return result('blocked', code, networkRequestMade, false, true, null, state.lastSnapshot)
    }
    const failures = state.consecutiveTransientFailures + 1
    const next = nextWithDelay(input.nowMs, failureDelay(input.intervalMs, input.maxBackoffMs, failures))
    if (next === null) return result('blocked', 'configuration-invalid', networkRequestMade, false, false, null, state.lastSnapshot)
    const failedState: MiniReplicaControllerStateV1 = {
      ...state, nextAttemptAtMs: next, consecutiveTransientFailures: failures,
      lastFailureAtMs: input.nowMs, lastFailureCode: code as MiniReplicaTransientFailureCode,
      blocked: null, pending: null,
    }
    try { writeState(statePath, failedState) } catch {
      return result('blocked', 'storage-integrity-failure', networkRequestMade, false, false, null, state.lastSnapshot)
    }
    return result('failed', code, networkRequestMade, false, true, next, state.lastSnapshot)
    }
  }

  let outcome: MiniReplicaRunOnceResult
  try {
    outcome = await execute()
  } catch (error) {
    try {
      releaseLock(lockPath, lockFileOps)
    } catch {
      return result(
        'blocked', 'storage-integrity-failure', networkRequestMade,
        false, false, null, null,
      )
    }
    throw error
  }
  try {
    releaseLock(lockPath, lockFileOps)
  } catch {
    return result(
      'blocked', 'storage-integrity-failure', networkRequestMade,
      false, false, null, null,
    )
  }
  return outcome
}
