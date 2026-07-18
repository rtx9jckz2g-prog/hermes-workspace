import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { isLeaseActive } from '../lib/company-host-lease'
import { getCompanyBoardPaths } from './company-board-paths'
import { readAllCompanyEvents } from './company-board-store'
import {
  CompanyEventReplicationError,
  planCompanyEventReplication,
} from './company-event-replication'
import {
  readCompanyEventSequenceState,
  validateCompanyEventSequenceState,
} from './company-event-sequence-state'
import { canonicalJson } from './company-event-spool'
import { assertNoCompanyEventReplicaActivationJournal } from './company-event-replica-activation'
import { assertNoCompanyEventWriterCommitJournal } from './company-event-writer-commit'
import type { BoardHostId, BoardHostLease } from '../lib/company-host-lease'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'
import type { CompanyEventSequenceState } from './company-event-sequence-state'
import type { CompanyHostControlStore } from './company-host-control-store'

const CHECKSUM = /^[a-f0-9]{64}$/
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024
const MAX_RESPONSE_BYTES = MAX_SNAPSHOT_BYTES + 512
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const RESPONSE_KEYS = ['kind', 'requestId', 'schemaVersion', 'snapshot']
const SNAPSHOT_KEYS = [
  'checksum',
  'events',
  'generatedAt',
  'kind',
  'schemaVersion',
  'sequenceState',
  'sourceLease',
]
const SOURCE_LEASE_KEYS = [
  'epoch',
  'expiresAt',
  'hostId',
  'issuedAt',
  'lastRenewedAt',
  'schemaVersion',
]

export class CompanyReplicaTransportError extends Error {}
export class CompanyReplicaTransportBusyError extends CompanyReplicaTransportError {}

export type CompanyReplicaTransportSnapshot = {
  schemaVersion: 2
  kind: 'company-event-replica-snapshot'
  generatedAt: string
  sourceLease: {
    schemaVersion: 1
    hostId: BoardHostId
    epoch: number
    issuedAt: string
    lastRenewedAt: string
    expiresAt: string
  }
  events: Array<CompanyEventEnvelopeV1>
  sequenceState: CompanyEventSequenceState
  checksum: string
}

export type CompanyReplicaSnapshotResponseV1 = {
  schemaVersion: 1
  kind: 'company-event-replica-response'
  requestId: string
  snapshot: CompanyReplicaTransportSnapshot
}

export type CompanyReplicaTransportFileOps = {
  writeFile: typeof writeFileSync
  chmod: typeof chmodSync
  fsyncFile: (path: string) => void
  fsyncDirectory: (path: string) => void
  rename: typeof renameSync
}

const DEFAULT_FILE_OPS: CompanyReplicaTransportFileOps = {
  writeFile: writeFileSync,
  chmod: chmodSync,
  fsyncFile: (path) => {
    const descriptor = openSync(path, 'r')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  },
  fsyncDirectory: (path) => {
    const descriptor = openSync(path, 'r')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  },
  rename: renameSync,
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: ReadonlyArray<string>,
): boolean {
  const actual = Object.keys(value).sort()
  const sortedExpected = [...expected].sort()
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  )
}

function snapshotPayload(
  input: Omit<CompanyReplicaTransportSnapshot, 'checksum'>,
): string {
  return canonicalJson(input as never)
}

function snapshotChecksum(
  input: Omit<CompanyReplicaTransportSnapshot, 'checksum'>,
): string {
  return createHash('sha256').update(snapshotPayload(input)).digest('hex')
}

function validateHistoryAndSequence(
  eventsInput: unknown,
  sequenceInput: unknown,
  observedAt: string,
): {
  events: Array<CompanyEventEnvelopeV1>
  sequenceState: CompanyEventSequenceState
} {
  if (!Array.isArray(eventsInput)) {
    throw new CompanyReplicaTransportError('Replica events must be an array')
  }
  let events: Array<CompanyEventEnvelopeV1>
  try {
    planCompanyEventReplication(eventsInput, eventsInput, observedAt)
    events = structuredClone(eventsInput as Array<CompanyEventEnvelopeV1>)
  } catch (error) {
    throw new CompanyReplicaTransportError(
      `Invalid replica event history: ${String(error)}`,
    )
  }
  const sequenceState = validateCompanyEventSequenceState(sequenceInput)
  const last = events.at(-1)
  if (
    sequenceState.lastSequence !== (last?.sequence ?? 0) ||
    sequenceState.lastHostEpoch !== (last?.hostEpoch ?? 0)
  ) {
    throw new CompanyReplicaTransportError(
      'Replica sequence state does not match event history',
    )
  }
  const eventsById = new Map(events.map((event) => [event.eventId, event]))
  for (const record of Object.values(sequenceState.sourceIntents)) {
    const event = eventsById.get(record.event.eventId)
    if (
      !event ||
      event.sequence !== record.event.sequence ||
      event.checksum !== record.event.checksum
    ) {
      throw new CompanyReplicaTransportError(
        'Source intent state diverges from event history',
      )
    }
  }
  return { events, sequenceState }
}

export function createCompanyReplicaTransportSnapshot(
  sourceLease: BoardHostLease,
  eventsInput: unknown,
  sequenceInput: unknown,
  generatedAt: string,
  nowMs: number,
): CompanyReplicaTransportSnapshot {
  const generatedAtMs = Date.parse(generatedAt)
  const issuedAtMs = Date.parse(sourceLease.issuedAt)
  const renewedAtMs = Date.parse(sourceLease.lastRenewedAt)
  const expiresAtMs = Date.parse(sourceLease.expiresAt)
  if (
    !isCanonicalTimestamp(generatedAt) ||
    !isCanonicalTimestamp(sourceLease.issuedAt) ||
    !isCanonicalTimestamp(sourceLease.lastRenewedAt) ||
    !isCanonicalTimestamp(sourceLease.expiresAt) ||
    !isLeaseActive(sourceLease, nowMs) ||
    generatedAtMs !== nowMs ||
    issuedAtMs > renewedAtMs ||
    renewedAtMs > generatedAtMs ||
    generatedAtMs >= expiresAtMs
  ) {
    throw new CompanyReplicaTransportError(
      'Replica snapshot requires generation during the active source lease',
    )
  }
  const { events, sequenceState } = validateHistoryAndSequence(
    eventsInput,
    sequenceInput,
    generatedAt,
  )
  if (sourceLease.epoch < sequenceState.lastHostEpoch) {
    throw new CompanyReplicaTransportError(
      'Source lease epoch is older than event history',
    )
  }
  const payload: Omit<CompanyReplicaTransportSnapshot, 'checksum'> = {
    schemaVersion: 2,
    kind: 'company-event-replica-snapshot',
    generatedAt,
    sourceLease: {
      schemaVersion: 1,
      hostId: sourceLease.holderId,
      epoch: sourceLease.epoch,
      issuedAt: sourceLease.issuedAt,
      lastRenewedAt: sourceLease.lastRenewedAt,
      expiresAt: sourceLease.expiresAt,
    },
    events,
    sequenceState,
  }
  return { ...payload, checksum: snapshotChecksum(payload) }
}

export function validateCompanyReplicaTransportSnapshot(
  input: unknown,
): CompanyReplicaTransportSnapshot {
  if (!isRecord(input) || !hasExactKeys(input, SNAPSHOT_KEYS)) {
    throw new CompanyReplicaTransportError('Invalid replica snapshot envelope')
  }
  if (
    input.schemaVersion !== 2 ||
    input.kind !== 'company-event-replica-snapshot' ||
    !isCanonicalTimestamp(input.generatedAt) ||
    typeof input.checksum !== 'string' ||
    !CHECKSUM.test(input.checksum) ||
    !isRecord(input.sourceLease) ||
    !hasExactKeys(input.sourceLease, SOURCE_LEASE_KEYS) ||
    input.sourceLease.schemaVersion !== 1 ||
    (input.sourceLease.hostId !== 'mini' &&
      input.sourceLease.hostId !== 'mac-studio') ||
    !Number.isSafeInteger(input.sourceLease.epoch) ||
    (input.sourceLease.epoch as number) < 1 ||
    !isCanonicalTimestamp(input.sourceLease.issuedAt) ||
    !isCanonicalTimestamp(input.sourceLease.lastRenewedAt) ||
    !isCanonicalTimestamp(input.sourceLease.expiresAt)
  ) {
    throw new CompanyReplicaTransportError('Invalid replica snapshot header')
  }
  const generatedAtMs = Date.parse(input.generatedAt)
  const issuedAtMs = Date.parse(input.sourceLease.issuedAt)
  const renewedAtMs = Date.parse(input.sourceLease.lastRenewedAt)
  const expiresAtMs = Date.parse(input.sourceLease.expiresAt)
  if (
    issuedAtMs > renewedAtMs ||
    renewedAtMs > generatedAtMs ||
    generatedAtMs >= expiresAtMs
  ) {
    throw new CompanyReplicaTransportError(
      'Replica snapshot was not generated during its source lease',
    )
  }
  const { events, sequenceState } = validateHistoryAndSequence(
    input.events,
    input.sequenceState,
    input.generatedAt,
  )
  if ((input.sourceLease.epoch as number) < sequenceState.lastHostEpoch) {
    throw new CompanyReplicaTransportError(
      'Source lease epoch is older than event history',
    )
  }
  const payload: Omit<CompanyReplicaTransportSnapshot, 'checksum'> = {
    schemaVersion: 2,
    kind: 'company-event-replica-snapshot',
    generatedAt: input.generatedAt,
    sourceLease: {
      schemaVersion: 1,
      hostId: input.sourceLease.hostId,
      epoch: input.sourceLease.epoch as number,
      issuedAt: input.sourceLease.issuedAt,
      lastRenewedAt: input.sourceLease.lastRenewedAt,
      expiresAt: input.sourceLease.expiresAt,
    },
    events,
    sequenceState,
  }
  if (snapshotChecksum(payload) !== input.checksum) {
    throw new CompanyReplicaTransportError('Replica snapshot checksum mismatch')
  }
  return structuredClone({ ...payload, checksum: input.checksum })
}

function assertSourceIntentPrefix(
  current: CompanyEventSequenceState,
  incoming: CompanyEventSequenceState,
): void {
  for (const [intentId, record] of Object.entries(current.sourceIntents)) {
    if (!Object.hasOwn(incoming.sourceIntents, intentId)) {
      throw new CompanyReplicaTransportError(
        'Incoming source-intent history removed an existing identity',
      )
    }
    const next = incoming.sourceIntents[intentId]
    if (
      next.checksum !== record.checksum ||
      next.event.eventId !== record.event.eventId ||
      next.event.checksum !== record.event.checksum
    ) {
      throw new CompanyReplicaTransportError(
        'Incoming source-intent history diverges from standby state',
      )
    }
  }
}

export function readCompanyReplicaTransportSnapshot(
  path: string,
): CompanyReplicaTransportSnapshot | null {
  if (!existsSync(path)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new CompanyReplicaTransportError(
      `Unable to read replica snapshot: ${String(error)}`,
    )
  }
  return validateCompanyReplicaTransportSnapshot(parsed)
}

export function persistCompanyReplicaTransportSnapshot(
  path: string,
  input: unknown,
  fileOps: CompanyReplicaTransportFileOps = DEFAULT_FILE_OPS,
): CompanyReplicaTransportSnapshot {
  const incoming = validateCompanyReplicaTransportSnapshot(input)
  const serialized = `${JSON.stringify(incoming, null, 2)}\n`
  if (Buffer.byteLength(serialized) > MAX_SNAPSHOT_BYTES) {
    throw new CompanyReplicaTransportError('Replica snapshot exceeds size limit')
  }
  const lockPath = `${path}.lock`
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    mkdirSync(lockPath, { mode: 0o700 })
  } catch {
    throw new CompanyReplicaTransportBusyError(
      'Replica snapshot lock is already held',
    )
  }
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const current = readCompanyReplicaTransportSnapshot(path)
    if (current) {
      const sameEpoch =
        incoming.sourceLease.epoch === current.sourceLease.epoch
      if (
        incoming.sourceLease.epoch < current.sourceLease.epoch ||
        (sameEpoch &&
          (incoming.sourceLease.hostId !== current.sourceLease.hostId ||
            Date.parse(incoming.generatedAt) < Date.parse(current.generatedAt)))
      ) {
        throw new CompanyReplicaTransportError(
          'Incoming snapshot rolls back standby authority metadata',
        )
      }
      try {
        planCompanyEventReplication(
          incoming.events,
          current.events,
          incoming.generatedAt,
        )
      } catch (error) {
        if (error instanceof CompanyEventReplicationError) {
          throw new CompanyReplicaTransportError(
            `Incoming snapshot is not an extension: ${error.message}`,
          )
        }
        throw error
      }
      assertSourceIntentPrefix(
        current.sequenceState,
        incoming.sequenceState,
      )
    }
    fileOps.writeFile(temporary, serialized, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
    fileOps.chmod(temporary, 0o600)
    fileOps.fsyncFile(temporary)
    fileOps.rename(temporary, path)
    fileOps.fsyncDirectory(dirname(path))
    return structuredClone(incoming)
  } finally {
    rmSync(temporary, { force: true })
    rmSync(lockPath, { recursive: true, force: true })
    fileOps.fsyncDirectory(dirname(path))
  }
}

export function captureCompanyReplicaTransportSnapshot(
  workspaceStateDir: string,
  hostStore: CompanyHostControlStore,
  sourceHostId: BoardHostId,
  expectedEpoch: number,
  nowMs: number,
): CompanyReplicaTransportSnapshot {
  const paths = getCompanyBoardPaths(workspaceStateDir)
  const sequenceLockPath = `${paths.sequenceState}.lock`
  return hostStore.withAuthority(sourceHostId, expectedEpoch, nowMs, () => {
    try {
      mkdirSync(sequenceLockPath, { mode: 0o700 })
    } catch {
      throw new CompanyReplicaTransportBusyError(
        'Company event sequence writer is active',
      )
    }
    try {
      assertNoCompanyEventReplicaActivationJournal(paths.sequenceState)
      assertNoCompanyEventWriterCommitJournal(paths.sequenceState)
      const events = readAllCompanyEvents(workspaceStateDir)
      const sequence = readCompanyEventSequenceState(paths.sequenceState)
      const lease = hostStore.read().lease
      if (
        !lease ||
        lease.holderId !== sourceHostId ||
        lease.epoch !== expectedEpoch
      ) {
        throw new CompanyReplicaTransportError(
          'Source lease changed while capturing snapshot',
        )
      }
      return createCompanyReplicaTransportSnapshot(
        lease,
        events,
        sequence,
        new Date(nowMs).toISOString(),
        nowMs,
      )
    } finally {
      rmSync(sequenceLockPath, { recursive: true, force: true })
    }
  })
}

export type PullCompanyReplicaSnapshotInput = {
  url: string
  credential: string
  clientHostId: BoardHostId
  requestId: string
  destinationPath: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
  beforePersist?: (
    snapshot: CompanyReplicaTransportSnapshot,
  ) => void | Promise<void>
}

async function readBoundedReplicaResponse(
  response: Response,
): Promise<Buffer> {
  if (!response.body) {
    throw new CompanyReplicaTransportError('Replica response body is missing')
  }
  const reader = response.body.getReader()
  const chunks: Array<Buffer> = []
  let bytes = 0
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      bytes += item.value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel('replica response exceeds size limit')
        throw new CompanyReplicaTransportError(
          'Replica response exceeds size limit',
        )
      }
      chunks.push(Buffer.from(item.value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, bytes)
}

export async function pullCompanyReplicaTransportSnapshot(
  input: PullCompanyReplicaSnapshotInput,
): Promise<CompanyReplicaTransportSnapshot> {
  const timeoutMs = input.timeoutMs ?? 5_000
  if (
    !IDENTIFIER.test(input.requestId) ||
    !input.credential ||
    Buffer.byteLength(input.credential) > 256 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 100 ||
    timeoutMs > 60_000
  ) {
    throw new CompanyReplicaTransportError('Invalid replica pull request')
  }
  const fetchImpl = input.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response: Response
  let bytes: Buffer
  try {
    response = await fetchImpl(input.url, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${input.credential}`,
        'x-company-replica-client': input.clientHostId,
        'x-company-replica-request-id': input.requestId,
      },
    })
    if (!response.ok) {
      throw new CompanyReplicaTransportError(
        `Replica endpoint rejected request with status ${response.status}`,
      )
    }
    const contentLength = Number(
      response.headers.get('content-length') ?? '0',
    )
    if (
      !Number.isFinite(contentLength) ||
      contentLength < 0 ||
      contentLength > MAX_RESPONSE_BYTES ||
      !response.headers.get('content-type')?.startsWith('application/json') ||
      response.headers.get('x-company-replica-request-id') !== input.requestId ||
      response.headers.get('cache-control') !== 'no-store'
    ) {
      throw new CompanyReplicaTransportError(
        'Invalid replica response headers',
      )
    }
    bytes = await readBoundedReplicaResponse(response)
  } catch (error) {
    if (error instanceof CompanyReplicaTransportError) throw error
    throw new CompanyReplicaTransportError(
      `Replica endpoint unavailable: ${String(error)}`,
    )
  } finally {
    clearTimeout(timer)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new CompanyReplicaTransportError(
      `Replica response is not valid JSON: ${String(error)}`,
    )
  }
  if (
    !isRecord(parsed) ||
    !hasExactKeys(parsed, RESPONSE_KEYS) ||
    parsed.schemaVersion !== 1 ||
    parsed.kind !== 'company-event-replica-response' ||
    parsed.requestId !== input.requestId
  ) {
    throw new CompanyReplicaTransportError(
      'Replica response request binding is invalid',
    )
  }
  const validated = validateCompanyReplicaTransportSnapshot(parsed.snapshot)
  const expectedSource =
    input.clientHostId === 'mini' ? 'mac-studio' : 'mini'
  if (validated.sourceLease.hostId !== expectedSource) {
    throw new CompanyReplicaTransportError(
      'Replica response came from an unexpected source host',
    )
  }
  await input.beforePersist?.(structuredClone(validated))
  return persistCompanyReplicaTransportSnapshot(
    input.destinationPath,
    validated,
  )
}

export const COMPANY_REPLICA_MAX_SNAPSHOT_BYTES = MAX_SNAPSHOT_BYTES
export const COMPANY_REPLICA_MAX_RESPONSE_BYTES = MAX_RESPONSE_BYTES
