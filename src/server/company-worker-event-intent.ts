import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  DEFAULT_COMPANY_WORKERS,
  InvalidTaskTransitionError,
  assertCompanyTaskStatusTransition,
} from '../lib/company-board-state'
import { loadBundledPmOnboardingCertifications } from './company-pm-onboarding-certification-evidence'
import {
  InvalidCompanyEventError,
  assertCompanyEventPayload,
  canonicalJson,
} from './company-event-spool'
import type { FleetNodeId } from '../lib/fleet-types'
import type {
  CompanyEventPayloadMap,
  CompanyEventType,
  JsonValue,
} from '../lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/
const CHECKSUM = /^[a-f0-9]{64}$/
const MAX_INTENT_BYTES = 24 * 1024
const INTENT_KEY_BYTES = 32
const DEVELOPER_TASK_TRANSITIONS = new Set([
  'queued->claimed',
  'claimed->planning',
  'claimed->queued',
  'planning->working',
  'planning->blocked',
  'working->review_requested',
  'working->blocked',
  'working->failed',
  'blocked->working',
  'rework->working',
])
const REVIEW_STATE_TRANSITIONS = new Set([
  'review_requested',
  'pm_review',
  'mini_review',
])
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
  | 'worker.registered'
  | 'host.changed'
  | 'task.dispatch_claimed'
  | 'task.dispatch_renewed'
  | 'task.dispatch_expired'
  | 'task.dispatch_released'
  | 'task.dispatch_reassigned'
  | 'task.operation_reserved'
  | 'task.operation_completed'
>

type WorkerIntentBase = {
  intentId: string
  companyId: 'minisoft-ai'
  workerId: string
  actorId: string
  teamId: FleetNodeId
  nodeId: FleetNodeId
  taskId: string | null
  runId: string | null
  occurredAt: string
}

export type CompanyWorkerDispatchBindingV1 = {
  claimId: string
  claimEpoch: number
}

export type UnsignedCompanyWorkerIntentV1 = {
  [K in WorkerEventType]: WorkerIntentBase & {
    schemaVersion: 1
    eventType: K
    payload: CompanyEventPayloadMap[K]
  }
}[WorkerEventType]

export type UnsignedCompanyWorkerIntentV2 = {
  [K in WorkerEventType]: WorkerIntentBase & {
    schemaVersion: 2
    dispatch: K extends 'worker.heartbeat'
      ? null
      : CompanyWorkerDispatchBindingV1
    eventType: K
    payload: CompanyEventPayloadMap[K]
  }
}[WorkerEventType]

export type UnsignedCompanyWorkerIntent =
  | UnsignedCompanyWorkerIntentV1
  | UnsignedCompanyWorkerIntentV2

export type CompanyWorkerIntentV1 = UnsignedCompanyWorkerIntentV1 & {
  checksum: string
}

export type CompanyWorkerIntentV2 = UnsignedCompanyWorkerIntentV2 & {
  checksum: string
}

export type CompanyWorkerIntent =
  | CompanyWorkerIntentV1
  | CompanyWorkerIntentV2

export type CompanyWorkerIntentEnqueueResult<TIntent extends CompanyWorkerIntent = CompanyWorkerIntent> =
  | { status: 'accepted'; fileName: string; intent: TIntent }
  | { status: 'replayed'; fileName: string; intent: TIntent }

export type PendingCompanyWorkerIntent<TIntent extends CompanyWorkerIntent = CompanyWorkerIntent> =
  | { status: 'accepted'; fileName: string; intent: TIntent }
  | { status: 'rejected'; fileName: string; error: unknown }

export type CompanyWorkerIntentKeyResolver = (
  workerId: string,
) => Buffer | undefined

export class InvalidCompanyWorkerIntentError extends Error {}
export class CompanyWorkerIntentStorageError extends InvalidCompanyWorkerIntentError {}
export class CompanyWorkerIntentConflictError extends Error {}

export function createCompanyWorkerIntentKey(path: string): Buffer {
  const directory = dirname(path)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  assertPrivateIntentDirectory(directory)
  const key = randomBytes(INTENT_KEY_BYTES)
  writeFileSync(path, key, { flag: 'wx', mode: 0o600 })
  chmodSync(path, 0o600)
  return key
}

export function readCompanyWorkerIntentKey(path: string): Buffer {
  let key: Buffer
  try {
    assertPrivateIntentDirectory(dirname(path))
    const stat = lstatSync(path)
    const mode = stat.mode & 0o777
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new CompanyWorkerIntentStorageError(
        'Worker intent key must be a regular file, not a symlink',
      )
    }
    if (mode !== 0o600) {
      throw new CompanyWorkerIntentStorageError(
        'Worker intent key must have mode 0600',
      )
    }
    key = readFileSync(path)
  } catch (error) {
    if (error instanceof InvalidCompanyWorkerIntentError) throw error
    throw new CompanyWorkerIntentStorageError(
      `Worker intent key is unavailable: ${String(error)}`,
    )
  }
  if (key.length !== INTENT_KEY_BYTES) {
    throw new CompanyWorkerIntentStorageError('Worker intent key is corrupt')
  }
  return key
}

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

export function getCompanyWorkerIntentKeyPath(
  directory: string,
  workerId: string,
): string {
  assertIdentifier(workerId, 'workerId')
  return join(directory, `${workerId}.key`)
}

function unsignedJson(intent: UnsignedCompanyWorkerIntent): JsonValue {
  return intent as unknown as JsonValue
}

export function checksumCompanyWorkerIntent(
  intent: UnsignedCompanyWorkerIntent,
  key: Buffer,
): string {
  if (!Buffer.isBuffer(key) || key.length !== INTENT_KEY_BYTES) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker intent HMAC key is missing or corrupt',
    )
  }
  return createHmac('sha256', key)
    .update(canonicalJson(unsignedJson(intent)))
    .digest('hex')
}

export function signCompanyWorkerIntent(
  intent: UnsignedCompanyWorkerIntentV1,
  key: Buffer,
): CompanyWorkerIntentV1
export function signCompanyWorkerIntent(
  intent: UnsignedCompanyWorkerIntentV2,
  key: Buffer,
): CompanyWorkerIntentV2
export function signCompanyWorkerIntent(
  intent: UnsignedCompanyWorkerIntent,
  key: Buffer,
): CompanyWorkerIntent {
  validateUnsignedWorkerIntent(intent)
  return { ...intent, checksum: checksumCompanyWorkerIntent(intent, key) }
}

function validateUnsignedWorkerIntent(
  input: unknown,
): asserts input is UnsignedCompanyWorkerIntent {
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
  if (input.schemaVersion === 2) expectedKeys.add('dispatch')
  if (
    Object.keys(input).length !== expectedKeys.size ||
    Object.keys(input).some((key) => !expectedKeys.has(key))
  ) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker intent contains missing or non-allowlisted fields',
    )
  }
  if (
    ![1, 2].includes(input.schemaVersion as number) ||
    input.companyId !== 'minisoft-ai'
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
  const worker = DEFAULT_COMPANY_WORKERS.find(
    (candidate) => candidate.id === input.workerId,
  )
  const certifiedAt =
    loadBundledPmOnboardingCertifications().get(input.workerId) ??
    worker?.onboardingCertifiedAt ??
    null
  if (
    !worker ||
    worker.teamId !== input.teamId ||
    worker.executionNodeId !== input.nodeId ||
    certifiedAt === null
  ) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker is unknown, uncertified, or mismatched with team/execution node',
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
    !Number.isFinite(Date.parse(input.occurredAt)) ||
    (input.schemaVersion === 2 &&
      new Date(Date.parse(input.occurredAt)).toISOString() !== input.occurredAt)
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
  if (input.eventType !== 'worker.heartbeat' && input.taskId === null) {
    throw new InvalidCompanyWorkerIntentError(
      `${String(input.eventType)} requires taskId`,
    )
  }
  if (input.schemaVersion === 2) {
    if (input.eventType === 'worker.heartbeat') {
      if (input.dispatch !== null) {
        throw new InvalidCompanyWorkerIntentError(
          'Heartbeat intent must not carry a dispatch fence',
        )
      }
    } else {
      if (input.runId === null) {
        throw new InvalidCompanyWorkerIntentError(
          'Task-scoped V2 intent requires runId',
        )
      }
      if (!isRecord(input.dispatch)) {
        throw new InvalidCompanyWorkerIntentError(
          'Task-scoped V2 intent requires a dispatch fence',
        )
      }
      const dispatchKeys = Object.keys(input.dispatch)
      if (
        dispatchKeys.length !== 2 ||
        !dispatchKeys.includes('claimId') ||
        !dispatchKeys.includes('claimEpoch')
      ) {
        throw new InvalidCompanyWorkerIntentError(
          'Dispatch fence contains missing or non-allowlisted fields',
        )
      }
      assertIdentifier(input.dispatch.claimId, 'dispatch.claimId')
      if (
        !Number.isSafeInteger(input.dispatch.claimEpoch) ||
        (input.dispatch.claimEpoch as number) < 1
      ) {
        throw new InvalidCompanyWorkerIntentError(
          'dispatch.claimEpoch must be a positive safe integer',
        )
      }
    }
  }
  try {
    assertCompanyEventPayload(input.eventType as WorkerEventType, input.payload)
  } catch (error) {
    if (error instanceof InvalidCompanyEventError) {
      throw new InvalidCompanyWorkerIntentError(error.message)
    }
    throw error
  }
  if (
    input.eventType === 'worker.heartbeat' &&
    (input.payload as { workerId?: unknown }).workerId !== input.actorId
  ) {
    throw new InvalidCompanyWorkerIntentError(
      'Heartbeat workerId must match actor',
    )
  }
  if (
    input.eventType === 'handoff.created' &&
    (input.payload as { fromNodeId?: unknown }).fromNodeId !== input.nodeId
  ) {
    throw new InvalidCompanyWorkerIntentError(
      'Handoff source node must match authenticated worker node',
    )
  }
  const stage = (input.payload as { stage?: unknown }).stage
  if (input.eventType === 'task.transitioned') {
    const transition =
      input.payload as CompanyEventPayloadMap['task.transitioned']
    try {
      assertCompanyTaskStatusTransition(
        transition.from,
        transition.to,
        transition.reason,
      )
    } catch (error) {
      if (error instanceof InvalidTaskTransitionError) {
        throw new InvalidCompanyWorkerIntentError(error.message)
      }
      throw error
    }
    if (
      REVIEW_STATE_TRANSITIONS.has(transition.from) ||
      ['pm_review', 'mini_review', 'approved'].includes(transition.to)
    ) {
      throw new InvalidCompanyWorkerIntentError(
        'Review workflow transitions require dedicated review events',
      )
    }
    if (
      worker.role === 'developer' &&
      !DEVELOPER_TASK_TRANSITIONS.has(`${transition.from}->${transition.to}`)
    ) {
      throw new InvalidCompanyWorkerIntentError(
        'Developer task transition is not authorized',
      )
    }
  }
  const roleAuthorized = Boolean(
    worker.role === 'senior-pm' ||
    input.eventType === 'worker.heartbeat' ||
    (worker.role === 'pm' &&
      input.schemaVersion === 2 &&
      ['task.transitioned', 'handoff.created'].includes(input.eventType)) ||
    (worker.role === 'developer' &&
      ['task.transitioned', 'handoff.created'].includes(input.eventType)) ||
    (worker.role === 'reviewer' &&
      (input.eventType === 'handoff.created' ||
        (['review.requested', 'review.rejected', 'review.approved'].includes(
          input.eventType,
        ) &&
          stage === 'pm'))) ||
    (['qa', 'researcher', 'ops'].includes(worker.role) &&
      input.eventType === 'handoff.created'),
  )
  if (!roleAuthorized) {
    throw new InvalidCompanyWorkerIntentError(
      `${worker.id} is not authorized for ${String(input.eventType)}`,
    )
  }
  if (input.eventType === 'task.assigned') {
    const assigned = DEFAULT_COMPANY_WORKERS.find(
      (candidate) =>
        candidate.id === (input.payload as { workerId?: unknown }).workerId,
    )
    if (
      !assigned ||
      assigned.teamId !== worker.teamId ||
      assigned.executionNodeId !==
        (input.payload as { executionNodeId?: unknown }).executionNodeId ||
      assigned.onboardingCertifiedAt === null ||
      assigned.status !== 'ready'
    ) {
      throw new InvalidCompanyWorkerIntentError(
        'Assigned worker must be certified, ready, and on the same team',
      )
    }
  }
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_INTENT_BYTES) {
    throw new InvalidCompanyWorkerIntentError('Worker intent is too large')
  }
}

export function validateCompanyWorkerIntent(
  input: unknown,
  key?: Buffer,
): CompanyWorkerIntent {
  if (!isRecord(input) || typeof input.checksum !== 'string') {
    throw new InvalidCompanyWorkerIntentError(
      'Worker intent checksum is missing',
    )
  }
  const { checksum, ...unsigned } = input
  validateUnsignedWorkerIntent(unsigned)
  if (!Buffer.isBuffer(key) || key.length !== INTENT_KEY_BYTES) {
    throw new InvalidCompanyWorkerIntentError(
      'Worker intent HMAC key is missing or corrupt',
    )
  }
  const expected = checksumCompanyWorkerIntent(unsigned, key)
  if (
    !CHECKSUM.test(checksum) ||
    !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(checksum, 'hex'))
  ) {
    throw new InvalidCompanyWorkerIntentError('Worker intent checksum mismatch')
  }
  return input as CompanyWorkerIntent
}

function assertPrivateIntentDirectory(path: string): void {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new CompanyWorkerIntentStorageError(
      'Worker intent spool path must be a private directory, not a symlink',
    )
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new CompanyWorkerIntentStorageError(
      'Worker intent spool directory must not be accessible by group or others',
    )
  }
}

function fsyncPath(path: string): void {
  const descriptor = openSync(path, 'r')
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

export class CompanyWorkerIntentSpool<
  TIntent extends CompanyWorkerIntent = CompanyWorkerIntentV1,
> {
  private readonly pendingDirectory: string
  private readonly acknowledgedDirectory: string
  private readonly rejectedDirectory: string

  constructor(
    rootDirectory: string,
    private readonly keyForWorker: CompanyWorkerIntentKeyResolver,
  ) {
    this.pendingDirectory = join(rootDirectory, 'pending')
    this.acknowledgedDirectory = join(rootDirectory, 'acknowledged')
    this.rejectedDirectory = join(rootDirectory, 'rejected')
    mkdirSync(rootDirectory, { recursive: true, mode: 0o700 })
    assertPrivateIntentDirectory(rootDirectory)
    mkdirSync(this.pendingDirectory, { recursive: true, mode: 0o700 })
    mkdirSync(this.acknowledgedDirectory, { recursive: true, mode: 0o700 })
    mkdirSync(this.rejectedDirectory, { recursive: true, mode: 0o700 })
    assertPrivateIntentDirectory(this.pendingDirectory)
    assertPrivateIntentDirectory(this.acknowledgedDirectory)
    assertPrivateIntentDirectory(this.rejectedDirectory)
  }

  validate(input: unknown): TIntent {
    return validateCompanyWorkerIntent(
      input,
      this.resolveKey(input),
    ) as TIntent
  }

  enqueue(intent: TIntent): TIntent {
    return this.enqueueBatch([intent])[0]
  }

  enqueueBatch(
    intents: ReadonlyArray<TIntent>,
  ): Array<TIntent> {
    const validated = intents.map((intent) => this.validate(intent))
    const intentIds = new Set<string>()
    const planned = validated.map((intent) => {
      if (intentIds.has(intent.intentId)) {
        throw new CompanyWorkerIntentConflictError(
          'Worker intent batch contains duplicate intent IDs',
        )
      }
      intentIds.add(intent.intentId)
      const path = join(this.pendingDirectory, `${intent.intentId}.json`)
      if (!existsSync(path)) return { intent, path, existing: false as const }
      const existing = this.validate(JSON.parse(readFileSync(path, 'utf8')))
      if (existing.checksum !== intent.checksum) {
        throw new CompanyWorkerIntentConflictError(
          'Worker intent ID already exists with different content',
        )
      }
      return { intent: existing, path, existing: true as const }
    })
    const created: Array<string> = []
    try {
      planned.forEach(({ intent, path, existing }) => {
        if (existing) return
        writeFileSync(path, `${JSON.stringify(intent, null, 2)}\n`, {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        })
        created.push(path)
        chmodSync(path, 0o600)
        fsyncPath(path)
      })
      if (created.length > 0) fsyncPath(this.pendingDirectory)
    } catch (error) {
      created.forEach((path) => rmSync(path, { force: true }))
      try {
        if (created.length > 0) fsyncPath(this.pendingDirectory)
      } catch {
        // Preserve the original storage failure; exact retries remain idempotent.
      }
      throw error
    }
    return planned.map(({ intent }) => intent)
  }

  pending(): Array<TIntent> {
    return readdirSync(this.pendingDirectory)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) =>
        this.validate(
          JSON.parse(readFileSync(join(this.pendingDirectory, name), 'utf8')),
        ),
      )
  }

  pendingEntries(): Array<PendingCompanyWorkerIntent<TIntent>> {
    return readdirSync(this.pendingDirectory)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((fileName) => {
        try {
          return {
            status: 'accepted' as const,
            fileName,
            intent: this.validate(
              JSON.parse(
                readFileSync(join(this.pendingDirectory, fileName), 'utf8'),
              ),
            ),
          }
        } catch (error) {
          return { status: 'rejected' as const, fileName, error }
        }
      })
  }

  acknowledge(intentId: string): void {
    assertIdentifier(intentId, 'intentId')
    const source = join(this.pendingDirectory, `${intentId}.json`)
    if (!existsSync(source)) return
    const target = join(this.acknowledgedDirectory, `${intentId}.json`)
    renameSync(source, target)
    chmodSync(target, 0o600)
  }

  reject(intentId: string): void {
    assertIdentifier(intentId, 'intentId')
    const source = join(this.pendingDirectory, `${intentId}.json`)
    if (!existsSync(source)) return
    const target = join(this.rejectedDirectory, `${intentId}.json`)
    if (existsSync(target)) {
      if (readFileSync(source, 'utf8') !== readFileSync(target, 'utf8')) {
        throw new CompanyWorkerIntentConflictError(
          'Rejected worker intent ID already has different content',
        )
      }
      rmSync(source, { force: true })
      return
    }
    renameSync(source, target)
    chmodSync(target, 0o600)
  }

  rejectPendingFile(fileName: string): void {
    if (basename(fileName) !== fileName || !fileName.endsWith('.json')) {
      throw new CompanyWorkerIntentConflictError(
        'Invalid pending intent filename',
      )
    }
    const source = join(this.pendingDirectory, fileName)
    if (!existsSync(source)) return
    const target = join(this.rejectedDirectory, fileName)
    if (!existsSync(target)) {
      renameSync(source, target)
      chmodSync(target, 0o600)
      return
    }
    const sourceBytes = readFileSync(source)
    if (sourceBytes.equals(readFileSync(target))) {
      rmSync(source, { force: true })
      return
    }
    const digest = createHash('sha256').update(sourceBytes).digest('hex')
    const conflictTarget = join(
      this.rejectedDirectory,
      `${fileName.slice(0, -5)}.conflict-${digest}.json`,
    )
    if (existsSync(conflictTarget)) {
      if (!sourceBytes.equals(readFileSync(conflictTarget))) {
        throw new CompanyWorkerIntentConflictError(
          'Rejected worker intent conflict quarantine is inconsistent',
        )
      }
      rmSync(source, { force: true })
      return
    }
    renameSync(source, conflictTarget)
    chmodSync(conflictTarget, 0o600)
  }

  private resolveKey(input: unknown): Buffer | undefined {
    if (!isRecord(input) || typeof input.workerId !== 'string') return undefined
    return this.keyForWorker(input.workerId)
  }
}
