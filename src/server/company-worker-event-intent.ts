import { createHash } from 'node:crypto'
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
import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import {
  InvalidCompanyEventError,
  assertCompanyEventPayload,
  canonicalJson,
} from './company-event-spool'
import type {
  CompanyEventPayloadMap,
  CompanyEventType,
  JsonValue,
} from '../lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/
const CHECKSUM = /^[a-f0-9]{64}$/
const MAX_INTENT_BYTES = 24 * 1024
const WORKER_EVENT_TYPES = new Set<WorkerEventType>([
  'worker.heartbeat',
  'task.created',
  'task.assigned',
  'task.transitioned',
  'review.requested',
  'review.rejected',
  'review.approved',
  'handoff.created',
])

export type WorkerEventType = Exclude<
  CompanyEventType,
  'worker.registered' | 'host.changed'
>

type WorkerIntentBase = {
  schemaVersion: 1
  intentId: string
  companyId: 'minisoft-ai'
  workerId: string
  actorId: string
  teamId: 'mini'
  nodeId: 'mini'
  taskId: string | null
  runId: string | null
  occurredAt: string
}

export type UnsignedCompanyWorkerIntentV1 = {
  [K in WorkerEventType]: WorkerIntentBase & {
    eventType: K
    payload: CompanyEventPayloadMap[K]
  }
}[WorkerEventType]

export type CompanyWorkerIntentV1 = UnsignedCompanyWorkerIntentV1 & {
  checksum: string
}

export class InvalidCompanyWorkerIntentError extends Error {}
export class CompanyWorkerIntentConflictError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertIdentifier(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new InvalidCompanyWorkerIntentError(`${field} is invalid`)
  }
}

function unsignedJson(intent: UnsignedCompanyWorkerIntentV1): JsonValue {
  return intent as unknown as JsonValue
}

export function checksumCompanyWorkerIntent(
  intent: UnsignedCompanyWorkerIntentV1,
): string {
  return createHash('sha256')
    .update(canonicalJson(unsignedJson(intent)))
    .digest('hex')
}

export function signCompanyWorkerIntent(
  intent: UnsignedCompanyWorkerIntentV1,
): CompanyWorkerIntentV1 {
  validateUnsignedWorkerIntent(intent)
  return { ...intent, checksum: checksumCompanyWorkerIntent(intent) }
}

function validateUnsignedWorkerIntent(
  input: unknown,
): asserts input is UnsignedCompanyWorkerIntentV1 {
  if (!isRecord(input)) {
    throw new InvalidCompanyWorkerIntentError('Worker intent must be an object')
  }
  const expectedKeys = new Set([
    'schemaVersion',
    'intentId',
    'companyId',
    'workerId',
    'actorId',
    'teamId',
    'nodeId',
    'taskId',
    'runId',
    'occurredAt',
    'eventType',
    'payload',
  ])
  if (
    Object.keys(input).length !== expectedKeys.size ||
    Object.keys(input).some((key) => !expectedKeys.has(key))
  ) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker intent contains missing or non-allowlisted fields',
    )
  }
  if (
    input.schemaVersion !== 1 ||
    input.companyId !== 'minisoft-ai' ||
    input.teamId !== 'mini' ||
    input.nodeId !== 'mini'
  ) {
    throw new InvalidCompanyWorkerIntentError('Worker intent header is invalid')
  }
  assertIdentifier(input.intentId, 'intentId')
  assertIdentifier(input.workerId, 'workerId')
  assertIdentifier(input.actorId, 'actorId')
  if (input.actorId !== input.workerId) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker intent actorId must match workerId',
    )
  }
  for (const [field, value] of [
    ['taskId', input.taskId],
    ['runId', input.runId],
  ] as const) {
    if (value !== null) assertIdentifier(value, field)
  }
  if (
    typeof input.occurredAt !== 'string' ||
    !Number.isFinite(Date.parse(input.occurredAt))
  ) {
    throw new InvalidCompanyWorkerIntentError('occurredAt is invalid')
  }
  if (
    typeof input.eventType !== 'string' ||
    !WORKER_EVENT_TYPES.has(input.eventType as WorkerEventType)
  ) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker event type is not allowed for local intents',
    )
  }
  if (!isRecord(input.payload)) {
    throw new InvalidCompanyWorkerIntentError('payload must be an object')
  }
  try {
    assertCompanyEventPayload(input.eventType as WorkerEventType, input.payload)
  } catch (error) {
    if (error instanceof InvalidCompanyEventError) {
      throw new InvalidCompanyWorkerIntentError(error.message)
    }
    throw error
  }
  const worker = DEFAULT_COMPANY_WORKERS.find(
    (candidate) => candidate.id === input.workerId,
  )
  if (
    !worker ||
    worker.teamId !== 'mini' ||
    worker.onboardingCertifiedAt === null ||
    worker.status !== 'ready'
  ) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker is unknown, uncertified, or not ready',
    )
  }
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_INTENT_BYTES) {
    throw new InvalidCompanyWorkerIntentError('Worker intent is too large')
  }
}

export function validateCompanyWorkerIntent(
  input: unknown,
): CompanyWorkerIntentV1 {
  if (!isRecord(input) || typeof input.checksum !== 'string') {
    throw new InvalidCompanyWorkerIntentError(
      'Worker intent checksum is missing',
    )
  }
  const { checksum, ...unsigned } = input
  validateUnsignedWorkerIntent(unsigned)
  if (
    !CHECKSUM.test(checksum) ||
    checksumCompanyWorkerIntent(unsigned) !== checksum
  ) {
    throw new InvalidCompanyWorkerIntentError('Worker intent checksum mismatch')
  }
  return input as CompanyWorkerIntentV1
}

export class CompanyWorkerIntentSpool {
  private readonly pendingDirectory: string
  private readonly acknowledgedDirectory: string

  constructor(rootDirectory: string) {
    this.pendingDirectory = join(rootDirectory, 'pending')
    this.acknowledgedDirectory = join(rootDirectory, 'acknowledged')
    mkdirSync(this.pendingDirectory, { recursive: true, mode: 0o700 })
    mkdirSync(this.acknowledgedDirectory, { recursive: true, mode: 0o700 })
  }

  enqueue(intent: CompanyWorkerIntentV1): CompanyWorkerIntentV1 {
    validateCompanyWorkerIntent(intent)
    const path = join(this.pendingDirectory, `${intent.intentId}.json`)
    if (existsSync(path)) {
      const existing = validateCompanyWorkerIntent(
        JSON.parse(readFileSync(path, 'utf8')),
      )
      if (existing.checksum !== intent.checksum) {
        throw new CompanyWorkerIntentConflictError(
          'Worker intent ID already exists with different content',
        )
      }
      return existing
    }
    const temporary = `${path}.${process.pid}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(intent, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      })
      renameSync(temporary, path)
      chmodSync(path, 0o600)
    } finally {
      rmSync(temporary, { force: true })
    }
    return intent
  }

  pending(): Array<CompanyWorkerIntentV1> {
    return readdirSync(this.pendingDirectory)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) =>
        validateCompanyWorkerIntent(
          JSON.parse(readFileSync(join(this.pendingDirectory, name), 'utf8')),
        ),
      )
  }

  acknowledge(intentId: string): void {
    assertIdentifier(intentId, 'intentId')
    const source = join(this.pendingDirectory, `${intentId}.json`)
    if (!existsSync(source)) return
    const target = join(this.acknowledgedDirectory, `${intentId}.json`)
    renameSync(source, target)
    chmodSync(target, 0o600)
  }
}
