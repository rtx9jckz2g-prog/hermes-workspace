import { existsSync } from 'node:fs'
import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import { getCompanyBoardPaths } from './company-board-paths'
import {
  CompanyWorkerIntentSpool,
  createCompanyWorkerIntentKey,
  getCompanyWorkerIntentKeyPath,
  readCompanyWorkerIntentKey,
  signCompanyWorkerIntent,
} from './company-worker-event-intent'
import type {
  CompanyWorkerIntentKeyResolver,
  CompanyWorkerIntentV1,
  UnsignedCompanyWorkerIntentV1,
} from './company-worker-event-intent'
import type { CompanyEventWriter } from './company-event-writer'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'

const ID = /^[A-Za-z0-9._:-]{1,96}$/
const ARTIFACT_REF = /^(?:artifact|commit|evidence|kanban|receipt|research|test):[A-Za-z0-9._:/-]{1,180}$/
const FORBIDDEN = /(?:prompt|transcript|credential|authorization|cookie|token|password|api[-_]?key|private.?key|command|script|environment)/i
const ROLE_WORKERS = new Set([
  'mini',
  'builder-mini',
  'reviewer-mini',
  'researcher-mini',
  'qa-mini',
  'km-mini',
])

export type CompanyRoleRunStep =
  | 'mini-create'
  | 'builder-start'
  | 'builder-submit'
  | 'reviewer-rework'
  | 'mini-pm-rework'
  | 'researcher-evidence'
  | 'builder-resubmit'
  | 'reviewer-approve'
  | 'mini-pm-approve'
  | 'qa-evidence'
  | 'km-lineage'
  | 'mini-final-approve'

export type CompanyRoleRunReceipt = {
  schemaVersion: 1
  receiptId: string
  workerId: string
  taskId: string
  runId: string
  step: CompanyRoleRunStep
  revision: number
  outcome: 'succeeded' | 'failed' | 'timeout'
  occurredAt: string
  artifactRefs: Array<string>
  reason: string | null
}

export type CompanyRoleWrapperExecution = {
  step: CompanyRoleRunStep
  workerId: string
  wrapperId: string
  runtime: string
  model: string
  provider: string
  nodeId: string
  exitCode: 0
  outputBytes: number
  completedAt: string
  artifactRef: string
}

export type CompanyRoleWrapperProvenance = {
  schemaVersion: 1
  taskId: string
  runId: string
  executions: Array<CompanyRoleWrapperExecution>
}

const STEP_WORKER: Record<CompanyRoleRunStep, string> = {
  'mini-create': 'mini',
  'builder-start': 'builder-mini',
  'builder-submit': 'builder-mini',
  'reviewer-rework': 'reviewer-mini',
  'mini-pm-rework': 'mini',
  'researcher-evidence': 'researcher-mini',
  'builder-resubmit': 'builder-mini',
  'reviewer-approve': 'reviewer-mini',
  'mini-pm-approve': 'mini',
  'qa-evidence': 'qa-mini',
  'km-lineage': 'km-mini',
  'mini-final-approve': 'mini',
}

export const COMPANY_ROLE_RUN_SEQUENCE: ReadonlyArray<{
  step: CompanyRoleRunStep
  revision: number
}> = [
  { step: 'mini-create', revision: 0 },
  { step: 'builder-start', revision: 0 },
  { step: 'builder-submit', revision: 0 },
  { step: 'reviewer-rework', revision: 1 },
  { step: 'mini-pm-rework', revision: 1 },
  { step: 'researcher-evidence', revision: 1 },
  { step: 'builder-resubmit', revision: 1 },
  { step: 'reviewer-approve', revision: 1 },
  { step: 'mini-pm-approve', revision: 1 },
  { step: 'qa-evidence', revision: 1 },
  { step: 'km-lineage', revision: 1 },
  { step: 'mini-final-approve', revision: 1 },
]

const ARTIFACT_REQUIRED = new Set<CompanyRoleRunStep>([
  'builder-submit',
  'reviewer-rework',
  'researcher-evidence',
  'builder-resubmit',
  'reviewer-approve',
  'qa-evidence',
  'km-lineage',
])

const WRAPPER_STEPS: ReadonlyArray<{
  step: CompanyRoleRunStep
  workerId: string
  wrapperId: string
}> = [
  { step: 'builder-submit', workerId: 'builder-mini', wrapperId: 'builder:task' },
  { step: 'reviewer-rework', workerId: 'reviewer-mini', wrapperId: 'reviewer:gate' },
  { step: 'researcher-evidence', workerId: 'researcher-mini', wrapperId: 'researcher:quick' },
  { step: 'builder-resubmit', workerId: 'builder-mini', wrapperId: 'builder:task' },
  { step: 'reviewer-approve', workerId: 'reviewer-mini', wrapperId: 'reviewer:gate' },
  { step: 'qa-evidence', workerId: 'qa-mini', wrapperId: 'qa:smoke' },
  { step: 'km-lineage', workerId: 'km-mini', wrapperId: 'km:health' },
]

export class InvalidCompanyRoleRunReceiptError extends Error {}

function assertExactKeys(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidCompanyRoleRunReceiptError('receipt must be an object')
  }
  const expected = [
    'schemaVersion',
    'receiptId',
    'workerId',
    'taskId',
    'runId',
    'step',
    'revision',
    'outcome',
    'occurredAt',
    'artifactRefs',
    'reason',
  ].sort()
  const actual = Object.keys(value).sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new InvalidCompanyRoleRunReceiptError('receipt contains missing or non-allowlisted fields')
  }
}

function assertId(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !ID.test(value)) {
    throw new InvalidCompanyRoleRunReceiptError(`${field} is invalid`)
  }
}

function assertSafeReason(value: unknown): asserts value is string | null {
  if (value === null) return
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > 300 ||
    FORBIDDEN.test(value) ||
    /[\r\n]/.test(value)
  ) {
    throw new InvalidCompanyRoleRunReceiptError('reason must be bounded secret-safe text')
  }
}

export function validateCompanyRoleRunReceipt(input: unknown): CompanyRoleRunReceipt {
  assertExactKeys(input)
  if (input.schemaVersion !== 1) throw new InvalidCompanyRoleRunReceiptError('schemaVersion is unsupported')
  const receipt = input as unknown as CompanyRoleRunReceipt
  assertId(receipt.receiptId, 'receiptId')
  assertId(receipt.workerId, 'workerId')
  assertId(receipt.taskId, 'taskId')
  assertId(receipt.runId, 'runId')
  if (!Object.hasOwn(STEP_WORKER, receipt.step)) throw new InvalidCompanyRoleRunReceiptError('step is unsupported')
  if (!ROLE_WORKERS.has(receipt.workerId) || STEP_WORKER[receipt.step] !== receipt.workerId) {
    throw new InvalidCompanyRoleRunReceiptError('receipt worker is not authorized for step')
  }
  const worker = DEFAULT_COMPANY_WORKERS.find((candidate) => candidate.id === receipt.workerId)
  if (!worker || worker.teamId !== 'mini' || worker.status !== 'ready' || worker.onboardingCertifiedAt === null) {
    throw new InvalidCompanyRoleRunReceiptError('receipt worker is not a certified ready Mini worker')
  }
  if (!Number.isInteger(receipt.revision) || receipt.revision < 0 || receipt.revision > 100) {
    throw new InvalidCompanyRoleRunReceiptError('revision is invalid')
  }
  if (!['succeeded', 'failed', 'timeout'].includes(receipt.outcome)) {
    throw new InvalidCompanyRoleRunReceiptError('outcome is unsupported')
  }
  if (typeof receipt.occurredAt !== 'string' || new Date(receipt.occurredAt).toISOString() !== receipt.occurredAt) {
    throw new InvalidCompanyRoleRunReceiptError('occurredAt must be canonical ISO')
  }
  if (!Array.isArray(receipt.artifactRefs) || receipt.artifactRefs.length > 6) {
    throw new InvalidCompanyRoleRunReceiptError('artifactRefs is invalid')
  }
  if (receipt.artifactRefs.some((ref) => typeof ref !== 'string' || !ARTIFACT_REF.test(ref))) {
    throw new InvalidCompanyRoleRunReceiptError('artifactRefs must contain bounded safe handles')
  }
  if (new Set(receipt.artifactRefs).size !== receipt.artifactRefs.length) {
    throw new InvalidCompanyRoleRunReceiptError('artifactRefs must not contain duplicates')
  }
  if (receipt.outcome === 'succeeded' && ARTIFACT_REQUIRED.has(receipt.step) && receipt.artifactRefs.length === 0) {
    throw new InvalidCompanyRoleRunReceiptError('successful evidence step requires an artifact reference')
  }
  assertSafeReason(receipt.reason)
  if (['reviewer-rework', 'mini-pm-rework'].includes(receipt.step) && receipt.outcome === 'succeeded' && receipt.reason === null) {
    throw new InvalidCompanyRoleRunReceiptError('reviewer rework requires a reason')
  }
  if (receipt.outcome !== 'succeeded' && receipt.reason === null) {
    throw new InvalidCompanyRoleRunReceiptError('failed or timeout receipt requires a reason')
  }
  return receipt
}

export function validateCompanyRoleRunSequence(
  input: ReadonlyArray<unknown>,
): Array<CompanyRoleRunReceipt> {
  if (input.length !== COMPANY_ROLE_RUN_SEQUENCE.length) {
    throw new InvalidCompanyRoleRunReceiptError('exactly 12 ordered role receipts are required')
  }
  const receipts = input.map(validateCompanyRoleRunReceipt)
  receipts.forEach((receipt, index) => {
    const expected = COMPANY_ROLE_RUN_SEQUENCE[index]
    if (receipt.step !== expected.step) {
      throw new InvalidCompanyRoleRunReceiptError('receipt sequence does not match the bounded role workflow')
    }
    if (receipt.revision !== expected.revision) {
      throw new InvalidCompanyRoleRunReceiptError('receipt revision chain is incoherent')
    }
    if (receipt.outcome !== 'succeeded') {
      throw new InvalidCompanyRoleRunReceiptError('real role run cannot certify failed or timeout receipts')
    }
    if (index > 0) {
      const previousTime = Date.parse(receipts[index - 1].occurredAt)
      const currentTime = Date.parse(receipt.occurredAt)
      if (currentTime <= previousTime) {
        throw new InvalidCompanyRoleRunReceiptError('receipt timestamps must be strictly increasing')
      }
    }
  })
  const taskIds = new Set(receipts.map((receipt) => receipt.taskId))
  const runIds = new Set(receipts.map((receipt) => receipt.runId))
  if (taskIds.size !== 1 || runIds.size !== 1) {
    throw new InvalidCompanyRoleRunReceiptError('all receipts must share exact task/run lineage')
  }
  return receipts
}

export function validateCompanyRoleWrapperProvenance(
  input: unknown,
  receipts: ReadonlyArray<CompanyRoleRunReceipt>,
): CompanyRoleWrapperProvenance {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidCompanyRoleRunReceiptError('wrapper provenance must be an object')
  }
  const expectedKeys = ['schemaVersion', 'taskId', 'runId', 'executions'].sort()
  const actualKeys = Object.keys(input).sort()
  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new InvalidCompanyRoleRunReceiptError(
      'wrapper provenance contains missing or non-allowlisted fields',
    )
  }
  const provenance = input as {
    schemaVersion: unknown
    taskId: unknown
    runId: unknown
    executions: unknown
  }
  if (provenance.schemaVersion !== 1) {
    throw new InvalidCompanyRoleRunReceiptError(
      'wrapper provenance schemaVersion is unsupported',
    )
  }
  assertId(provenance.taskId, 'wrapper provenance taskId')
  assertId(provenance.runId, 'wrapper provenance runId')
  if (
    provenance.taskId !== receipts[0]?.taskId ||
    provenance.runId !== receipts[0]?.runId
  ) {
    throw new InvalidCompanyRoleRunReceiptError(
      'wrapper provenance lineage does not match receipts',
    )
  }
  if (
    !Array.isArray(provenance.executions) ||
    provenance.executions.length !== WRAPPER_STEPS.length
  ) {
    throw new InvalidCompanyRoleRunReceiptError(
      'exactly seven wrapper executions are required',
    )
  }
  provenance.executions.forEach((executionInput, index) => {
    if (!executionInput || typeof executionInput !== 'object' || Array.isArray(executionInput)) {
      throw new InvalidCompanyRoleRunReceiptError('wrapper execution must be an object')
    }
    const execution = executionInput as Record<string, unknown>
    const expectedExecutionKeys = [
      'step',
      'workerId',
      'wrapperId',
      'runtime',
      'model',
      'provider',
      'nodeId',
      'exitCode',
      'outputBytes',
      'completedAt',
      'artifactRef',
    ].sort()
    const executionKeys = Object.keys(execution).sort()
    if (
      executionKeys.length !== expectedExecutionKeys.length ||
      executionKeys.some((key, keyIndex) => key !== expectedExecutionKeys[keyIndex])
    ) {
      throw new InvalidCompanyRoleRunReceiptError(
        'wrapper execution contains missing or non-allowlisted fields',
      )
    }
    const expected = WRAPPER_STEPS[index]
    const worker = DEFAULT_COMPANY_WORKERS.find(
      (candidate) => candidate.id === execution.workerId,
    )
    if (
      execution.step !== expected.step ||
      execution.workerId !== expected.workerId ||
      execution.wrapperId !== expected.wrapperId ||
      !worker ||
      execution.runtime !== worker.runtime ||
      execution.model !== worker.model ||
      execution.provider !== worker.provider ||
      execution.nodeId !== worker.executionNodeId ||
      execution.exitCode !== 0
    ) {
      throw new InvalidCompanyRoleRunReceiptError(
        'wrapper execution binding is invalid',
      )
    }
    if (
      typeof execution.outputBytes !== 'number' ||
      !Number.isInteger(execution.outputBytes) ||
      execution.outputBytes < 1 ||
      execution.outputBytes > 64 * 1024
    ) {
      throw new InvalidCompanyRoleRunReceiptError('wrapper output size is invalid')
    }
    if (
      typeof execution.completedAt !== 'string' ||
      new Date(execution.completedAt).toISOString() !== execution.completedAt
    ) {
      throw new InvalidCompanyRoleRunReceiptError(
        'wrapper completedAt must be canonical ISO',
      )
    }
    if (
      typeof execution.artifactRef !== 'string' ||
      !ARTIFACT_REF.test(execution.artifactRef)
    ) {
      throw new InvalidCompanyRoleRunReceiptError('wrapper artifactRef is invalid')
    }
    const receipt = receipts.find((candidate) => candidate.step === execution.step)
    if (
      !receipt ||
      receipt.workerId !== execution.workerId ||
      receipt.occurredAt !== execution.completedAt ||
      !receipt.artifactRefs.includes(execution.artifactRef)
    ) {
      throw new InvalidCompanyRoleRunReceiptError(
        'wrapper execution does not match receipt evidence',
      )
    }
  })
  return provenance as unknown as CompanyRoleWrapperProvenance
}

export class CompanyRoleRunReceiptAdapter {
  private readonly spool: CompanyWorkerIntentSpool
  private readonly keyForWorker: CompanyWorkerIntentKeyResolver

  constructor(workspaceStateDir: string) {
    const paths = getCompanyBoardPaths(workspaceStateDir)
    const keys = new Map<string, Buffer>()
    this.keyForWorker = (workerId) => {
      if (!ROLE_WORKERS.has(workerId)) return undefined
      const cached = keys.get(workerId)
      if (cached) return cached
      const keyPath = getCompanyWorkerIntentKeyPath(paths.workerIntentKeys, workerId)
      const key = existsSync(keyPath)
        ? readCompanyWorkerIntentKey(keyPath)
        : createCompanyWorkerIntentKey(keyPath)
      keys.set(workerId, key)
      return key
    }
    this.spool = new CompanyWorkerIntentSpool(paths.workerIntentSpool, this.keyForWorker)
  }

  pending(): Array<CompanyWorkerIntentV1> {
    return this.spool.pending()
  }

  ingest(
    writer: CompanyEventWriter,
    now: number,
  ): Array<CompanyEventEnvelopeV1> {
    return this.spool.pending().map((intent, index) =>
      writer.ingestWorkerIntent(intent, this.spool, now + index),
    )
  }

  emit(input: unknown): Array<CompanyWorkerIntentV1> {
    const receipt = validateCompanyRoleRunReceipt(input)
    if (receipt.outcome === 'succeeded') {
      throw new InvalidCompanyRoleRunReceiptError(
        'successful receipts must be emitted through the complete role-run sequence',
      )
    }
    return this.emitValidated(receipt)
  }

  emitSequence(
    input: ReadonlyArray<unknown>,
    provenanceInput: unknown,
  ): Array<CompanyWorkerIntentV1> {
    const receipts = validateCompanyRoleRunSequence(input)
    validateCompanyRoleWrapperProvenance(provenanceInput, receipts)
    const intents = receipts.flatMap((receipt) => this.signDrafts(receipt))
    return this.spool.enqueueBatch(intents)
  }

  private emitValidated(receipt: CompanyRoleRunReceipt): Array<CompanyWorkerIntentV1> {
    return this.spool.enqueueBatch(this.signDrafts(receipt))
  }

  private signDrafts(receipt: CompanyRoleRunReceipt): Array<CompanyWorkerIntentV1> {
    const key = this.keyForWorker(receipt.workerId)
    if (!key) throw new InvalidCompanyRoleRunReceiptError('worker signing key is unavailable')
    return this.drafts(receipt).map((draft) => signCompanyWorkerIntent(draft, key))
  }

  private base(receipt: CompanyRoleRunReceipt, index: number) {
    return {
      schemaVersion: 1 as const,
      intentId: `${receipt.runId}:${receipt.receiptId}:${index}`,
      companyId: 'minisoft-ai' as const,
      workerId: receipt.workerId,
      actorId: receipt.workerId,
      teamId: 'mini' as const,
      nodeId: 'mini' as const,
      taskId: receipt.taskId,
      runId: receipt.runId,
      occurredAt: receipt.occurredAt,
    }
  }

  private handoff(receipt: CompanyRoleRunReceipt, index: number): UnsignedCompanyWorkerIntentV1 {
    return {
      ...this.base(receipt, index),
      eventType: 'handoff.created',
      payload: { fromNodeId: 'mini', toNodeId: 'mini', artifactRefs: receipt.artifactRefs },
    }
  }

  private transition(
    receipt: CompanyRoleRunReceipt,
    index: number,
    from: 'queued' | 'claimed' | 'planning' | 'working' | 'rework',
    to: 'claimed' | 'planning' | 'working' | 'review_requested',
  ): UnsignedCompanyWorkerIntentV1 {
    return {
      ...this.base(receipt, index),
      eventType: 'task.transitioned',
      payload: { from, to, revision: receipt.revision, reason: null },
    }
  }

  private drafts(receipt: CompanyRoleRunReceipt): Array<UnsignedCompanyWorkerIntentV1> {
    if (receipt.outcome !== 'succeeded') {
      return [{
        ...this.base(receipt, 0),
        eventType: 'worker.heartbeat',
        payload: { workerId: receipt.workerId, status: 'blocked', lastSeen: receipt.occurredAt },
      }]
    }
    switch (receipt.step) {
      case 'mini-create':
        return [
          {
            ...this.base(receipt, 0),
            eventType: 'task.created',
            payload: { level: 'worker', parentTaskId: null, source: 'telegram', title: 'MINI-TEAM-004 real role receipt gate' },
          },
          {
            ...this.base(receipt, 1),
            eventType: 'task.assigned',
            payload: { workerId: 'builder-mini', executionNodeId: 'mini' },
          },
        ]
      case 'builder-start':
        return [
          this.transition(receipt, 0, 'queued', 'claimed'),
          this.transition(receipt, 1, 'claimed', 'planning'),
          this.transition(receipt, 2, 'planning', 'working'),
        ]
      case 'builder-submit':
        return [this.handoff(receipt, 0), this.transition(receipt, 1, 'working', 'review_requested')]
      case 'reviewer-rework':
        return [this.handoff(receipt, 0)]
      case 'mini-pm-rework':
        return [
          {
            ...this.base(receipt, 0),
            eventType: 'review.requested',
            payload: { stage: 'pm', revision: receipt.revision - 1 },
          },
          {
            ...this.base(receipt, 1),
            eventType: 'review.rejected',
            payload: { stage: 'pm', revision: receipt.revision, reason: receipt.reason as string },
          },
        ]
      case 'researcher-evidence':
      case 'qa-evidence':
      case 'km-lineage':
        return [this.handoff(receipt, 0)]
      case 'builder-resubmit':
        return [
          this.transition(receipt, 0, 'rework', 'working'),
          this.handoff(receipt, 1),
          this.transition(receipt, 2, 'working', 'review_requested'),
        ]
      case 'reviewer-approve':
        return [this.handoff(receipt, 0)]
      case 'mini-pm-approve':
        return [
          {
            ...this.base(receipt, 0),
            eventType: 'review.requested',
            payload: { stage: 'pm', revision: receipt.revision },
          },
          {
            ...this.base(receipt, 1),
            eventType: 'review.approved',
            payload: { stage: 'pm', revision: receipt.revision },
          },
        ]
      case 'mini-final-approve':
        return [{
          ...this.base(receipt, 0),
          eventType: 'review.approved',
          payload: { stage: 'mini', revision: receipt.revision },
        }]
    }
  }
}
