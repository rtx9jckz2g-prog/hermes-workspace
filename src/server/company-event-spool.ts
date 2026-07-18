import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { isCompanyTaskStatus } from '../lib/company-board-state'
import type {
  CompanyEventEnvelopeV1,
  CompanyEventType,
  JsonValue,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/
const MAX_PAYLOAD_BYTES = 16 * 1024
const FORBIDDEN_KEY =
  /(^|_)(authorization|cookie|password|passwd|secret|token|api_?key|connection_?string|private_?key)($|_)/i

const EVENT_TYPES = new Set<CompanyEventEnvelopeV1['eventType']>([
  'worker.registered',
  'worker.heartbeat',
  'task.created',
  'task.assigned',
  'task.transitioned',
  'task.dispatch_claimed',
  'task.dispatch_renewed',
  'task.dispatch_expired',
  'task.dispatch_released',
  'task.dispatch_reassigned',
  'task.operation_reserved',
  'task.operation_completed',
  'review.requested',
  'review.rejected',
  'review.approved',
  'handoff.created',
  'host.changed',
])
const TEAM_IDS = new Set(['mini', 'mac-studio', 'ice'])

export class InvalidCompanyEventError extends Error {}

function canonicalize(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalize(child)]),
    )
  }
  return value
}

export function canonicalJson(value: JsonValue): string {
  return JSON.stringify(canonicalize(value))
}

function unsignedAsJson(event: UnsignedCompanyEventV1): JsonValue {
  return event as unknown as JsonValue
}

export function checksumCompanyEvent(event: UnsignedCompanyEventV1): string {
  return createHash('sha256')
    .update(canonicalJson(unsignedAsJson(event)))
    .digest('hex')
}

export function signCompanyEvent<T extends UnsignedCompanyEventV1>(
  event: T,
): T & { checksum: string } {
  return { ...event, checksum: checksumCompanyEvent(event) }
}

function assertSafePayload(value: JsonValue, path = 'payload'): void {
  if (Array.isArray(value)) {
    value.forEach((child, index) =>
      assertSafePayload(child, `${path}[${index}]`),
    )
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEY.test(key)) {
      throw new InvalidCompanyEventError(
        `Secret-like field is not allowed in company events: ${path}.${key}`,
      )
    }
    assertSafePayload(child, `${path}.${key}`)
  }
}

function assertIdentifier(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new InvalidCompanyEventError(`${field} is not a valid identifier`)
  }
}

function assertSha256(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new InvalidCompanyEventError(`${field} must be a SHA-256 digest`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertExactKeys(
  payload: Record<string, unknown>,
  allowed: Array<string>,
): void {
  const expected = new Set(allowed)
  if (
    Object.keys(payload).length !== expected.size ||
    Object.keys(payload).some((key) => !expected.has(key))
  ) {
    throw new InvalidCompanyEventError(
      `Invalid payload fields; expected only: ${allowed.join(', ')}`,
    )
  }
}

function assertShortString(
  value: unknown,
  field: string,
  maxLength = 256,
): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > maxLength ||
    [...value].some((character) => character.charCodeAt(0) < 32)
  ) {
    throw new InvalidCompanyEventError(`${field} must be a bounded safe string`)
  }
}

function assertIsoTimestamp(value: unknown, field: string): void {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new InvalidCompanyEventError(`${field} must be an ISO timestamp`)
  }
}

export function assertCompanyEventPayload(
  eventType: CompanyEventType,
  payload: Record<string, unknown>,
): void {
  const exact = (keys: Array<string>) => assertExactKeys(payload, keys)
  const integer = (value: unknown, field: string) => {
    if (!Number.isSafeInteger(value) || (value as number) < 0)
      throw new InvalidCompanyEventError(
        `${field} must be a non-negative integer`,
      )
  }
  const node = (value: unknown, field: string) => {
    if (typeof value !== 'string' || !TEAM_IDS.has(value))
      throw new InvalidCompanyEventError(`${field} must be a known node`)
  }
  const dispatchNode = (value: unknown, field: string) => {
    if (value !== 'mac-studio' && value !== 'mini')
      throw new InvalidCompanyEventError(`${field} must be a dispatch node`)
  }
  const positiveInteger = (value: unknown, field: string) => {
    integer(value, field)
    if ((value as number) < 1)
      throw new InvalidCompanyEventError(`${field} must be positive`)
  }
  const canonicalTimestamp = (value: unknown, field: string) => {
    assertIsoTimestamp(value, field)
    if (new Date(Date.parse(value as string)).toISOString() !== value)
      throw new InvalidCompanyEventError(`${field} must be canonical UTC ISO`)
  }

  switch (eventType) {
    case 'worker.registered':
      exact(['workerId', 'role', 'runtime', 'model'])
      assertIdentifier(payload.workerId, 'payload.workerId')
      assertShortString(payload.role, 'payload.role', 32)
      assertShortString(payload.runtime, 'payload.runtime', 96)
      assertShortString(payload.model, 'payload.model', 128)
      return
    case 'worker.heartbeat':
      exact(['workerId', 'status', 'lastSeen'])
      assertIdentifier(payload.workerId, 'payload.workerId')
      assertShortString(payload.status, 'payload.status', 32)
      assertIsoTimestamp(payload.lastSeen, 'payload.lastSeen')
      return
    case 'task.created':
      exact(['level', 'parentTaskId', 'source', 'title'])
      assertShortString(payload.level, 'payload.level', 16)
      if (payload.parentTaskId !== null)
        assertIdentifier(payload.parentTaskId, 'payload.parentTaskId')
      if (
        !['telegram', 'dashboard', 'recurring', 'handoff'].includes(
          payload.source as string,
        )
      )
        throw new InvalidCompanyEventError('payload.source is invalid')
      assertShortString(payload.title, 'payload.title', 160)
      return
    case 'task.assigned':
      exact(['workerId', 'executionNodeId'])
      assertIdentifier(payload.workerId, 'payload.workerId')
      node(payload.executionNodeId, 'payload.executionNodeId')
      return
    case 'task.transitioned':
      exact(['from', 'to', 'revision', 'reason'])
      if (!isCompanyTaskStatus(payload.from))
        throw new InvalidCompanyEventError(
          'payload.from must be a known task status',
        )
      if (!isCompanyTaskStatus(payload.to))
        throw new InvalidCompanyEventError(
          'payload.to must be a known task status',
        )
      integer(payload.revision, 'payload.revision')
      if (payload.reason !== null)
        assertShortString(payload.reason, 'payload.reason', 500)
      return
    case 'task.dispatch_claimed':
      exact([
        'requestId',
        'claimId',
        'claimEpoch',
        'workerId',
        'nodeId',
        'runId',
        'expiresAt',
      ])
      assertIdentifier(payload.requestId, 'payload.requestId')
      assertIdentifier(payload.claimId, 'payload.claimId')
      positiveInteger(payload.claimEpoch, 'payload.claimEpoch')
      assertIdentifier(payload.workerId, 'payload.workerId')
      dispatchNode(payload.nodeId, 'payload.nodeId')
      assertIdentifier(payload.runId, 'payload.runId')
      canonicalTimestamp(payload.expiresAt, 'payload.expiresAt')
      return
    case 'task.dispatch_renewed':
      exact(['claimId', 'claimEpoch', 'expiresAt'])
      assertIdentifier(payload.claimId, 'payload.claimId')
      positiveInteger(payload.claimEpoch, 'payload.claimEpoch')
      canonicalTimestamp(payload.expiresAt, 'payload.expiresAt')
      return
    case 'task.dispatch_expired':
      exact(['claimId', 'claimEpoch', 'expiredAt'])
      assertIdentifier(payload.claimId, 'payload.claimId')
      positiveInteger(payload.claimEpoch, 'payload.claimEpoch')
      canonicalTimestamp(payload.expiredAt, 'payload.expiredAt')
      return
    case 'task.dispatch_released':
      exact(['claimId', 'claimEpoch', 'reason'])
      assertIdentifier(payload.claimId, 'payload.claimId')
      positiveInteger(payload.claimEpoch, 'payload.claimEpoch')
      if (
        !['completed', 'blocked', 'cancelled', 'operator'].includes(
          payload.reason as string,
        )
      )
        throw new InvalidCompanyEventError('payload.reason is invalid')
      return
    case 'task.dispatch_reassigned':
      exact([
        'priorClaimId',
        'priorClaimEpoch',
        'requestId',
        'claimId',
        'claimEpoch',
        'workerId',
        'nodeId',
        'runId',
        'expiresAt',
      ])
      assertIdentifier(payload.priorClaimId, 'payload.priorClaimId')
      positiveInteger(payload.priorClaimEpoch, 'payload.priorClaimEpoch')
      assertIdentifier(payload.requestId, 'payload.requestId')
      assertIdentifier(payload.claimId, 'payload.claimId')
      positiveInteger(payload.claimEpoch, 'payload.claimEpoch')
      assertIdentifier(payload.workerId, 'payload.workerId')
      dispatchNode(payload.nodeId, 'payload.nodeId')
      assertIdentifier(payload.runId, 'payload.runId')
      canonicalTimestamp(payload.expiresAt, 'payload.expiresAt')
      return
    case 'task.operation_reserved':
      exact([
        'operationId',
        'requestDigest',
        'action',
        'claimId',
        'claimEpoch',
        'workerId',
        'nodeId',
        'runId',
        'permitExpiresAt',
      ])
      assertIdentifier(payload.operationId, 'payload.operationId')
      assertSha256(payload.requestDigest, 'payload.requestDigest')
      if (payload.action !== 'company-task-run')
        throw new InvalidCompanyEventError('payload.action is invalid')
      assertIdentifier(payload.claimId, 'payload.claimId')
      positiveInteger(payload.claimEpoch, 'payload.claimEpoch')
      assertIdentifier(payload.workerId, 'payload.workerId')
      dispatchNode(payload.nodeId, 'payload.nodeId')
      assertIdentifier(payload.runId, 'payload.runId')
      canonicalTimestamp(payload.permitExpiresAt, 'payload.permitExpiresAt')
      return
    case 'task.operation_completed':
      exact([
        'operationId',
        'requestDigest',
        'claimId',
        'claimEpoch',
        'outcome',
        'receiptDigest',
      ])
      assertIdentifier(payload.operationId, 'payload.operationId')
      assertSha256(payload.requestDigest, 'payload.requestDigest')
      assertIdentifier(payload.claimId, 'payload.claimId')
      positiveInteger(payload.claimEpoch, 'payload.claimEpoch')
      if (!['succeeded', 'failed'].includes(payload.outcome as string))
        throw new InvalidCompanyEventError('payload.outcome is invalid')
      assertSha256(payload.receiptDigest, 'payload.receiptDigest')
      return
    case 'review.requested':
    case 'review.approved':
      exact(['stage', 'revision'])
      if (payload.stage !== 'pm' && payload.stage !== 'mini')
        throw new InvalidCompanyEventError('payload.stage must be pm or mini')
      integer(payload.revision, 'payload.revision')
      return
    case 'review.rejected':
      exact(['stage', 'revision', 'reason'])
      if (payload.stage !== 'pm' && payload.stage !== 'mini')
        throw new InvalidCompanyEventError('payload.stage must be pm or mini')
      integer(payload.revision, 'payload.revision')
      assertShortString(payload.reason, 'payload.reason', 500)
      return
    case 'handoff.created':
      exact(['fromNodeId', 'toNodeId', 'artifactRefs'])
      node(payload.fromNodeId, 'payload.fromNodeId')
      node(payload.toNodeId, 'payload.toNodeId')
      if (
        !Array.isArray(payload.artifactRefs) ||
        payload.artifactRefs.length > 20
      )
        throw new InvalidCompanyEventError('payload.artifactRefs is invalid')
      payload.artifactRefs.forEach((ref) =>
        assertShortString(ref, 'payload.artifactRefs[]', 256),
      )
      return
    case 'host.changed':
      exact(['fromHostId', 'toHostId', 'epoch', 'reason'])
      if (payload.fromHostId !== null)
        node(payload.fromHostId, 'payload.fromHostId')
      node(payload.toHostId, 'payload.toHostId')
      integer(payload.epoch, 'payload.epoch')
      assertShortString(payload.reason, 'payload.reason', 256)
      return
    default:
      throw new InvalidCompanyEventError('Unknown company event type')
  }
}

export function validateCompanyEvent(input: unknown): CompanyEventEnvelopeV1 {
  if (!isRecord(input)) {
    throw new InvalidCompanyEventError('Company event must be an object')
  }
  const event = input as Partial<CompanyEventEnvelopeV1>
  if (event.schemaVersion !== 1 || event.companyId !== 'minisoft-ai') {
    throw new InvalidCompanyEventError('Unsupported company event schema')
  }
  assertIdentifier(event.eventId, 'eventId')
  assertIdentifier(event.actorId, 'actorId')
  if (event.taskId !== null) assertIdentifier(event.taskId, 'taskId')
  if (event.runId !== null) assertIdentifier(event.runId, 'runId')
  if (
    typeof event.teamId !== 'string' ||
    typeof event.nodeId !== 'string' ||
    !TEAM_IDS.has(event.teamId) ||
    !TEAM_IDS.has(event.nodeId)
  ) {
    throw new InvalidCompanyEventError('Unknown team or node identity')
  }
  if (
    typeof event.eventType !== 'string' ||
    !EVENT_TYPES.has(event.eventType)
  ) {
    throw new InvalidCompanyEventError('Unknown company event type')
  }
  if (!Number.isSafeInteger(event.sequence) || (event.sequence ?? -1) < 0) {
    throw new InvalidCompanyEventError(
      'sequence must be a non-negative integer',
    )
  }
  if (!Number.isSafeInteger(event.hostEpoch) || (event.hostEpoch ?? -1) < 0) {
    throw new InvalidCompanyEventError(
      'hostEpoch must be a non-negative integer',
    )
  }
  if (
    typeof event.occurredAt !== 'string' ||
    !Number.isFinite(Date.parse(event.occurredAt))
  ) {
    throw new InvalidCompanyEventError('occurredAt must be an ISO timestamp')
  }
  if (!isRecord(event.payload)) {
    throw new InvalidCompanyEventError('payload must be an object')
  }
  assertSafePayload(event.payload as JsonValue)
  assertCompanyEventPayload(
    event.eventType,
    event.payload as Record<string, unknown>,
  )
  if (
    Buffer.byteLength(JSON.stringify(event.payload), 'utf8') > MAX_PAYLOAD_BYTES
  ) {
    throw new InvalidCompanyEventError('Company event payload is too large')
  }
  if (typeof event.checksum !== 'string') {
    throw new InvalidCompanyEventError('Company event checksum is required')
  }
  const { checksum, ...unsigned } = event as CompanyEventEnvelopeV1
  if (checksum !== checksumCompanyEvent(unsigned)) {
    throw new InvalidCompanyEventError('Company event checksum mismatch')
  }
  return event as CompanyEventEnvelopeV1
}

function eventFileName(event: CompanyEventEnvelopeV1): string {
  return `${event.sequence.toString().padStart(16, '0')}-${event.eventId}.json`
}

export class CompanyEventSpool {
  private readonly pendingDirectory: string

  constructor(rootDirectory: string) {
    this.pendingDirectory = join(rootDirectory, 'pending')
    mkdirSync(this.pendingDirectory, { recursive: true, mode: 0o700 })
    chmodSync(this.pendingDirectory, 0o700)
  }

  enqueue(event: CompanyEventEnvelopeV1): string {
    validateCompanyEvent(event)
    const existing = this.findByEventId(event.eventId)
    if (existing) {
      const current = validateCompanyEvent(
        JSON.parse(readFileSync(existing, 'utf8')) as CompanyEventEnvelopeV1,
      )
      if (current.checksum !== event.checksum) {
        throw new InvalidCompanyEventError(
          `Conflicting replay for eventId ${event.eventId}`,
        )
      }
      return existing
    }

    const target = join(this.pendingDirectory, eventFileName(event))
    const temporary = join(
      this.pendingDirectory,
      `.${event.eventId}.${randomUUID()}.tmp`,
    )
    try {
      writeFileSync(
        temporary,
        `${canonicalJson(event as unknown as JsonValue)}\n`,
        {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        },
      )
      renameSync(temporary, target)
      chmodSync(target, 0o600)
      return target
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  }

  listPending(): Array<CompanyEventEnvelopeV1> {
    return readdirSync(this.pendingDirectory)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) =>
        validateCompanyEvent(
          JSON.parse(
            readFileSync(join(this.pendingDirectory, name), 'utf8'),
          ) as CompanyEventEnvelopeV1,
        ),
      )
  }

  acknowledge(eventId: string): boolean {
    assertIdentifier(eventId, 'eventId')
    const existing = this.findByEventId(eventId)
    if (!existing) return false
    rmSync(existing)
    return true
  }

  private findByEventId(eventId: string): string | null {
    if (!existsSync(this.pendingDirectory)) return null
    const suffix = `-${eventId}.json`
    const name = readdirSync(this.pendingDirectory).find((entry) =>
      entry.endsWith(suffix),
    )
    return name ? join(this.pendingDirectory, name) : null
  }
}
