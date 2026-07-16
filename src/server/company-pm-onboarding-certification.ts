import { createHash } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  InvalidTaskTransitionError,
  transitionCompanyTask,
} from '../lib/company-board-state'
import type {
  CompanyReviewActor,
  CompanyTask,
  CompanyWorkerRole,
} from '../lib/company-board-types'
import type { FleetNodeId } from '../lib/fleet-types'

const VERSION = 'onboarding-certification.v1' as const
const DIGEST = /^[a-f0-9]{64}$/
const UNOBSERVED = /^(?:last-known|unobserved|unknown)$/i
const FORBIDDEN_KEY = /(?:prompt|tool.?output|credential|authorization|cookie|token|password|api[-_]?key|hmac|private.?key)/i
const FORBIDDEN_VALUE = /(?:bearer\s+|basic\s+|-----begin (?:rsa |ec )?private key-----|(?:api[_-]?key|token|password|cookie|authorization|hmac)\s*[:=]|\bsk-[a-z0-9_-]{12,})/i
const SAFE_HANDLE = /^(?:(?:contract|skill|observation):sha256:[a-f0-9]{64}|remote-ack:[a-z0-9][a-z0-9._:-]{0,119})$/
const MAX_SAFE_HANDLES = 8

export type OnboardingIdentity = {
  workerId: string
  role: CompanyWorkerRole
  teamId: FleetNodeId
  homeNodeId: FleetNodeId
  executionNodeId: FleetNodeId
  runtime: string
  model: string
  provider: string
}

export type OnboardingCandidate = {
  pm: OnboardingIdentity
  assignedWorker: OnboardingIdentity
  finalApprover: OnboardingIdentity
  registryDigest: string
  certifiedAt: string
  ownerAttestation?: string
  observations?: Array<string>
  evidenceRefs?: Array<string>
}

type IdentityTemplate = Pick<OnboardingIdentity, 'workerId' | 'role' | 'teamId' | 'homeNodeId' | 'executionNodeId'>
type AllowedPair = { pm: IdentityTemplate; assignedWorker: IdentityTemplate }

const ALLOWED_PAIRS: ReadonlyArray<AllowedPair> = [
  {
    pm: { workerId: 'mini', role: 'senior-pm', teamId: 'mini', homeNodeId: 'mini', executionNodeId: 'mini' },
    assignedWorker: { workerId: 'builder-mini', role: 'developer', teamId: 'mini', homeNodeId: 'mini', executionNodeId: 'mini' },
  },
  {
    pm: { workerId: 'mac-pm', role: 'pm', teamId: 'mac-studio', homeNodeId: 'mac-studio', executionNodeId: 'mac-studio' },
    assignedWorker: { workerId: 'codex-mac', role: 'developer', teamId: 'mac-studio', homeNodeId: 'mac-studio', executionNodeId: 'mac-studio' },
  },
  {
    pm: { workerId: 'ice', role: 'pm', teamId: 'ice', homeNodeId: 'ice', executionNodeId: 'ice' },
    assignedWorker: { workerId: 'ice-page-ops', role: 'ops', teamId: 'ice', homeNodeId: 'ice', executionNodeId: 'ice' },
  },
]

const MINI_FINAL_APPROVER: IdentityTemplate = {
  workerId: 'mini',
  role: 'senior-pm',
  teamId: 'mini',
  homeNodeId: 'mini',
  executionNodeId: 'mini',
}

export type CertificationActor = Pick<OnboardingIdentity, 'workerId' | 'role' | 'teamId' | 'executionNodeId'>

export type CertificationTranscriptEvent = {
  schemaVersion: 1
  sequence: number
  eventId: string
  eventType: string
  actor: CertificationActor
  taskId: string
  runId: string
  revision: number
  reason: string | null
  sha256: string
}

type FinalTask = Pick<CompanyTask, 'id' | 'rootTaskId' | 'parentTaskId' | 'teamId' | 'assignedWorkerId' | 'homeNodeId' | 'executionNodeId' | 'runtime' | 'model' | 'provider' | 'status' | 'revision'>

export type OnboardingCertificationManifest = {
  schema: typeof VERSION
  certificationId: string
  mode: 'local-sandbox-no-network'
  boardWriteEnabled: false
  remoteDispatch: false
  scope: 'Deterministic local sandbox workflow only; does not prove remote connectivity or liveness.'
  runId: string
  subject: OnboardingIdentity
  assignedWorker: OnboardingIdentity
  finalApprover: OnboardingIdentity
  registryDigest: string
  certifiedAt: string
  lineage: { companyTaskId: string; teamTaskId: string; workerTaskId: string }
  finalTask: FinalTask
  transcriptSha256: string
  finalSnapshotSha256: string
  observations: Array<string>
  evidenceRefs: Array<string>
}

export type OnboardingCertificationReceipt = {
  schema: typeof VERSION
  certificationId: string
  runId: string
  certifiedAt: string
  manifestSha256: string
  transcriptSha256: string
  finalSnapshotSha256: string
}

export type CertificationResult = {
  manifest: OnboardingCertificationManifest
  transcript: Array<CertificationTranscriptEvent>
  receipt: OnboardingCertificationReceipt
}

export class OnboardingCertificationError extends Error {}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
}

function sha256(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex')
}

export function computeOnboardingArtifactSha256(value: unknown): string {
  return sha256(value)
}

function assertExactKeys(value: unknown, keys: ReadonlyArray<string>, name: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new OnboardingCertificationError(`${name} must be an object`)
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new OnboardingCertificationError(`${name} must contain exactly: ${expected.join(', ')}`)
  }
}

function assertPlainText(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || FORBIDDEN_VALUE.test(value)) {
    throw new OnboardingCertificationError(`${name} must be an observed secret-safe value`)
  }
}

function assertSafeHandles(value: unknown, name: string): asserts value is Array<string> {
  if (!Array.isArray(value) || value.length > MAX_SAFE_HANDLES || value.some((entry) => typeof entry !== 'string' || !SAFE_HANDLE.test(entry) || FORBIDDEN_KEY.test(entry))) {
    throw new OnboardingCertificationError(`${name} must contain only bounded safe handles`)
  }
}

function assertSecretSafe(value: unknown, pathName = '$'): void {
  if (typeof value === 'string') {
    if (FORBIDDEN_VALUE.test(value)) throw new OnboardingCertificationError(`Forbidden secret-like value at ${pathName}`)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertSecretSafe(entry, `${pathName}[${index}]`))
  } else if (value && typeof value === 'object') {
    Object.entries(value).forEach(([key, entry]) => {
      if (FORBIDDEN_KEY.test(key)) throw new OnboardingCertificationError(`Forbidden secret-like key at ${pathName}.${key}`)
      assertSecretSafe(entry, `${pathName}.${key}`)
    })
  }
}

function assertIdentity(value: unknown, name: string): asserts value is OnboardingIdentity {
  assertExactKeys(value, ['workerId', 'role', 'teamId', 'homeNodeId', 'executionNodeId', 'runtime', 'model', 'provider'], name)
  const identity = value as OnboardingIdentity
  for (const key of ['workerId', 'role', 'teamId', 'homeNodeId', 'executionNodeId', 'runtime', 'model', 'provider'] as const) {
    assertPlainText(identity[key], `${name}.${key}`)
    if (['runtime', 'model', 'provider'].includes(key) && UNOBSERVED.test(identity[key])) {
      throw new OnboardingCertificationError(`${name}.${key} must be observed, not ${identity[key]}`)
    }
  }
}

function identityMatches(identity: OnboardingIdentity, template: IdentityTemplate): boolean {
  return (Object.keys(template) as Array<keyof IdentityTemplate>).every((key) => identity[key] === template[key])
}

function pairFor(candidate: OnboardingCandidate): AllowedPair {
  const pair = ALLOWED_PAIRS.find((entry) => identityMatches(candidate.pm, entry.pm) && identityMatches(candidate.assignedWorker, entry.assignedWorker))
  if (!pair) throw new OnboardingCertificationError('PM and assigned worker must be one exact allowed pair')
  if (candidate.pm.workerId === candidate.assignedWorker.workerId) throw new OnboardingCertificationError('PM cannot certify itself as assigned worker')
  return pair
}

export function computeOnboardingRegistryDigest(
  pm: OnboardingIdentity,
  assignedWorker: OnboardingIdentity,
  finalApprover: OnboardingIdentity,
): string {
  return sha256({ pm, assignedWorker, finalApprover })
}

function assertIsoTimestamp(value: unknown, name: string): asserts value is string {
  assertPlainText(value, name)
  if (new Date(value).toISOString() !== value) {
    throw new OnboardingCertificationError(`${name} must be a canonical ISO timestamp`)
  }
}

function assertCandidate(candidate: unknown): asserts candidate is OnboardingCandidate {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new OnboardingCertificationError('candidate must be an object')
  }
  const record = candidate as Record<string, unknown>
  const allowed = new Set([
    'pm',
    'assignedWorker',
    'finalApprover',
    'registryDigest',
    'certifiedAt',
    'ownerAttestation',
    'observations',
    'evidenceRefs',
  ])
  const required = [
    'pm',
    'assignedWorker',
    'finalApprover',
    'registryDigest',
    'certifiedAt',
  ]
  if (
    Object.keys(record).some((key) => !allowed.has(key)) ||
    required.some((key) => !(key in record))
  ) {
    throw new OnboardingCertificationError(
      'candidate contains missing or non-allowlisted fields',
    )
  }
  assertIdentity(record.pm, 'candidate.pm')
  assertIdentity(record.assignedWorker, 'candidate.assignedWorker')
  assertIdentity(record.finalApprover, 'candidate.finalApprover')
  if (
    typeof record.registryDigest !== 'string' ||
    !DIGEST.test(record.registryDigest)
  ) {
    throw new OnboardingCertificationError(
      'registryDigest must be exactly 64 lowercase hex',
    )
  }
  assertIsoTimestamp(record.certifiedAt, 'candidate.certifiedAt')
  if ('ownerAttestation' in record) {
    assertSafeHandles([record.ownerAttestation], 'ownerAttestation')
  }
  if ('observations' in record) {
    assertSafeHandles(record.observations, 'observations')
  }
  if ('evidenceRefs' in record) {
    assertSafeHandles(record.evidenceRefs, 'evidenceRefs')
  }

  const input = record as unknown as OnboardingCandidate
  pairFor(input)
  if (!identityMatches(input.finalApprover, MINI_FINAL_APPROVER)) {
    throw new OnboardingCertificationError(
      'Final approval requires exact Mini senior-pm identity',
    )
  }
  if (input.pm.workerId === 'mini') {
    if (!input.ownerAttestation) {
      throw new OnboardingCertificationError(
        'Mini PM certification requires explicit owner attestation',
      )
    }
    if (!input.evidenceRefs?.includes(input.ownerAttestation)) {
      throw new OnboardingCertificationError(
        'Mini owner attestation must be bound into evidenceRefs',
      )
    }
  } else if (input.ownerAttestation !== undefined) {
    throw new OnboardingCertificationError(
      'ownerAttestation is reserved for Mini PM certification',
    )
  }
  const expectedDigest = computeOnboardingRegistryDigest(
    input.pm,
    input.assignedWorker,
    input.finalApprover,
  )
  if (input.registryDigest !== expectedDigest) {
    throw new OnboardingCertificationError(
      'registryDigest does not match exact observed identities',
    )
  }
}

function actor(identity: OnboardingIdentity): CompanyReviewActor {
  return { workerId: identity.workerId, role: identity.role, teamId: identity.teamId }
}

function transcriptActor(identity: OnboardingIdentity): CertificationActor {
  return { workerId: identity.workerId, role: identity.role, teamId: identity.teamId, executionNodeId: identity.executionNodeId }
}

function buildTask(candidate: OnboardingCandidate, ids: OnboardingCertificationManifest['lineage']): CompanyTask {
  return {
    id: ids.workerTaskId, rootTaskId: ids.companyTaskId, parentTaskId: ids.teamTaskId, level: 'worker', source: 'handoff',
    title: 'Local onboarding certification scenario', description: 'No remote execution, prompts, or tool output.', teamId: candidate.assignedWorker.teamId,
    assignedWorkerId: candidate.assignedWorker.workerId, createdBy: candidate.pm.workerId, originNodeId: candidate.finalApprover.executionNodeId,
    homeNodeId: candidate.assignedWorker.homeNodeId, executionNodeId: candidate.assignedWorker.executionNodeId,
    runtime: candidate.assignedWorker.runtime, model: candidate.assignedWorker.model, provider: candidate.assignedWorker.provider,
    acceptanceCriteria: ['local deterministic transition workflow', 'secret-safe receipt'], status: 'queued', revision: 0,
    reviewReason: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function finalTaskSnapshot(task: CompanyTask): FinalTask {
  const { id, rootTaskId, parentTaskId, teamId, assignedWorkerId, homeNodeId, executionNodeId, runtime, model, provider, status, revision } = task
  return { id, rootTaskId, parentTaskId, teamId, assignedWorkerId, homeNodeId, executionNodeId, runtime, model, provider, status, revision }
}

function exactActor(actual: CertificationActor, expected: OnboardingIdentity): boolean {
  return canonical(actual) === canonical(transcriptActor(expected))
}

export function validateCertificationTranscript(events: Array<CertificationTranscriptEvent>): void {
  const ids = new Set<string>()
  events.forEach((event, index) => {
    assertExactKeys(event, ['schemaVersion', 'sequence', 'eventId', 'eventType', 'actor', 'taskId', 'runId', 'revision', 'reason', 'sha256'], `transcript[${index}]`)
    if (event.sequence !== index + 1 || ids.has(event.eventId)) throw new OnboardingCertificationError('Transcript sequence or event ID is invalid')
    ids.add(event.eventId)
    const { sha256: digest, ...unsigned } = event
    if (!DIGEST.test(digest) || digest !== sha256(unsigned)) throw new OnboardingCertificationError('Transcript event digest mismatch')
    assertSecretSafe(unsigned)
  })
}

export function verifyOnboardingCertification(result: CertificationResult): void {
  assertExactKeys(result, ['manifest', 'transcript', 'receipt'], 'result')
  const { manifest, transcript, receipt } = result
  assertExactKeys(manifest, ['schema', 'certificationId', 'mode', 'boardWriteEnabled', 'remoteDispatch', 'scope', 'runId', 'subject', 'assignedWorker', 'finalApprover', 'registryDigest', 'certifiedAt', 'lineage', 'finalTask', 'transcriptSha256', 'finalSnapshotSha256', 'observations', 'evidenceRefs'], 'manifest')
  assertExactKeys(receipt, ['schema', 'certificationId', 'runId', 'certifiedAt', 'manifestSha256', 'transcriptSha256', 'finalSnapshotSha256'], 'receipt')
  const rawManifest = manifest as unknown as Record<string, unknown>
  const rawReceipt = receipt as unknown as Record<string, unknown>
  const ownerAttestation =
    manifest.subject.workerId === 'mini'
      ? manifest.evidenceRefs.find((reference) =>
          reference.startsWith('remote-ack:mini-owner-'),
        )
      : undefined
  assertCandidate({
    pm: manifest.subject,
    assignedWorker: manifest.assignedWorker,
    finalApprover: manifest.finalApprover,
    registryDigest: manifest.registryDigest,
    certifiedAt: manifest.certifiedAt,
    ...(ownerAttestation ? { ownerAttestation } : {}),
    observations: manifest.observations,
    evidenceRefs: manifest.evidenceRefs,
  })
  if (rawManifest.schema !== VERSION || rawReceipt.schema !== VERSION || rawManifest.mode !== 'local-sandbox-no-network' || rawManifest.boardWriteEnabled !== false || rawManifest.remoteDispatch !== false) throw new OnboardingCertificationError('Invalid sandbox manifest flags')
  if (!Array.isArray(transcript)) throw new OnboardingCertificationError('Transcript must be an array')
  validateCertificationTranscript(transcript)
  if (manifest.transcriptSha256 !== sha256(transcript) || receipt.transcriptSha256 !== manifest.transcriptSha256) throw new OnboardingCertificationError('Transcript binding mismatch')
  if (manifest.finalSnapshotSha256 !== sha256(manifest.finalTask) || receipt.finalSnapshotSha256 !== manifest.finalSnapshotSha256) throw new OnboardingCertificationError('Final snapshot binding mismatch')
  if (
    receipt.manifestSha256 !== sha256(manifest) ||
    receipt.certificationId !== manifest.certificationId ||
    receipt.runId !== manifest.runId ||
    receipt.certifiedAt !== manifest.certifiedAt
  ) {
    throw new OnboardingCertificationError(
      'Manifest and receipt binding mismatch',
    )
  }
  const expectedId = `onboarding-${manifest.subject.workerId}-${manifest.assignedWorker.workerId}-${manifest.registryDigest.slice(0, 16)}`
  if (manifest.certificationId !== expectedId || manifest.runId !== expectedId) throw new OnboardingCertificationError('Certification ID binding mismatch')
  const lineage = manifest.lineage
  if (canonical(lineage) !== canonical({ companyTaskId: `${manifest.runId}:company`, teamTaskId: `${manifest.runId}:team`, workerTaskId: `${manifest.runId}:worker` })) throw new OnboardingCertificationError('Lineage binding mismatch')
  const finalTask = manifest.finalTask
  if (finalTask.id !== lineage.workerTaskId || finalTask.rootTaskId !== lineage.companyTaskId || finalTask.parentTaskId !== lineage.teamTaskId || finalTask.teamId !== manifest.assignedWorker.teamId || finalTask.assignedWorkerId !== manifest.assignedWorker.workerId || finalTask.homeNodeId !== manifest.assignedWorker.homeNodeId || finalTask.executionNodeId !== manifest.assignedWorker.executionNodeId || finalTask.runtime !== manifest.assignedWorker.runtime || finalTask.model !== manifest.assignedWorker.model || finalTask.provider !== manifest.assignedWorker.provider || finalTask.status !== 'done' || finalTask.revision !== 1) throw new OnboardingCertificationError('Final task does not match certified worker or terminal revision')
  const expected: Array<{ eventType: string; actor: OnboardingIdentity; taskId: string; revision: number; reason: string | null }> = [
    { eventType: 'lineage.company.created', actor: manifest.finalApprover, taskId: lineage.companyTaskId, revision: 0, reason: null },
    { eventType: 'lineage.team.created', actor: manifest.subject, taskId: lineage.teamTaskId, revision: 0, reason: null },
    { eventType: 'task.queued', actor: manifest.subject, taskId: lineage.workerTaskId, revision: 0, reason: null },
    { eventType: 'task.assigned.same_team', actor: manifest.subject, taskId: lineage.workerTaskId, revision: 0, reason: null },
    { eventType: 'task.claimed', actor: manifest.assignedWorker, taskId: lineage.workerTaskId, revision: 0, reason: null },
    { eventType: 'task.planning', actor: manifest.assignedWorker, taskId: lineage.workerTaskId, revision: 0, reason: null },
    { eventType: 'task.working', actor: manifest.assignedWorker, taskId: lineage.workerTaskId, revision: 0, reason: null },
    { eventType: 'task.review_requested', actor: manifest.assignedWorker, taskId: lineage.workerTaskId, revision: 0, reason: null },
    { eventType: 'pm.review.entered', actor: manifest.subject, taskId: lineage.workerTaskId, revision: 0, reason: null },
    { eventType: 'pm.review.rejected', actor: manifest.subject, taskId: lineage.workerTaskId, revision: 1, reason: 'Local deterministic rework required.' },
    { eventType: 'task.working', actor: manifest.assignedWorker, taskId: lineage.workerTaskId, revision: 1, reason: null },
    { eventType: 'task.review_requested', actor: manifest.assignedWorker, taskId: lineage.workerTaskId, revision: 1, reason: null },
    { eventType: 'pm.review.entered', actor: manifest.subject, taskId: lineage.workerTaskId, revision: 1, reason: null },
    { eventType: 'pm.review.approved', actor: manifest.subject, taskId: lineage.workerTaskId, revision: 1, reason: null },
    { eventType: 'mini.final.approved', actor: manifest.finalApprover, taskId: lineage.workerTaskId, revision: 1, reason: null },
    { eventType: 'task.closed', actor: manifest.finalApprover, taskId: lineage.workerTaskId, revision: 1, reason: null },
  ]
  if (transcript.length !== expected.length) throw new OnboardingCertificationError('Transcript event count mismatch')
  expected.forEach((entry, index) => {
    const event = transcript[index]
    if (event.eventType !== entry.eventType || event.taskId !== entry.taskId || event.runId !== manifest.runId || event.revision !== entry.revision || event.reason !== entry.reason || !exactActor(event.actor, entry.actor)) throw new OnboardingCertificationError(`Transcript authority or workflow mismatch at sequence ${index + 1}`)
  })
}

export function runLocalOnboardingCertification(candidate: OnboardingCandidate): CertificationResult {
  assertCandidate(candidate)
  const certificationId = `onboarding-${candidate.pm.workerId}-${candidate.assignedWorker.workerId}-${candidate.registryDigest.slice(0, 16)}`
  const runId = certificationId
  const lineage = { companyTaskId: `${runId}:company`, teamTaskId: `${runId}:team`, workerTaskId: `${runId}:worker` }
  const events: Array<CertificationTranscriptEvent> = []
  const append = (eventType: string, identity: OnboardingIdentity, taskId: string, revision: number, reason: string | null = null) => {
    const unsigned = { schemaVersion: 1 as const, sequence: events.length + 1, eventId: `${runId}:event:${String(events.length + 1).padStart(3, '0')}`, eventType, actor: transcriptActor(identity), taskId, runId, revision, reason }
    events.push({ ...unsigned, sha256: sha256(unsigned) })
  }
  append('lineage.company.created', candidate.finalApprover, lineage.companyTaskId, 0)
  append('lineage.team.created', candidate.pm, lineage.teamTaskId, 0)
  let task = buildTask(candidate, lineage)
  append('task.queued', candidate.pm, task.id, task.revision)
  append('task.assigned.same_team', candidate.pm, task.id, task.revision)
  const transition = (to: CompanyTask['status'], identity: OnboardingIdentity, reason: string | null = null, name = `task.${to}`) => {
    try {
      task = transitionCompanyTask(task, { to, actor: actor(identity), at: `2026-01-01T00:00:${String(events.length).padStart(2, '0')}.000Z`, reason })
    } catch (error) {
      throw error instanceof InvalidTaskTransitionError ? new OnboardingCertificationError(error.message) : error
    }
    append(name, identity, task.id, task.revision, reason)
  }
  transition('claimed', candidate.assignedWorker)
  transition('planning', candidate.assignedWorker)
  transition('working', candidate.assignedWorker)
  transition('review_requested', candidate.assignedWorker)
  transition('pm_review', candidate.pm, null, 'pm.review.entered')
  transition('rework', candidate.pm, 'Local deterministic rework required.', 'pm.review.rejected')
  transition('working', candidate.assignedWorker)
  transition('review_requested', candidate.assignedWorker)
  transition('pm_review', candidate.pm, null, 'pm.review.entered')
  transition('mini_review', candidate.pm, null, 'pm.review.approved')
  transition('approved', candidate.finalApprover, null, 'mini.final.approved')
  transition('done', candidate.finalApprover, null, 'task.closed')
  const finalTask = finalTaskSnapshot(task)
  const transcriptSha256 = sha256(events)
  const finalSnapshotSha256 = sha256(finalTask)
  const observations = candidate.observations ?? []
  const evidenceRefs = candidate.evidenceRefs ?? []
  const manifest: OnboardingCertificationManifest = { schema: VERSION, certificationId, mode: 'local-sandbox-no-network', boardWriteEnabled: false, remoteDispatch: false, scope: 'Deterministic local sandbox workflow only; does not prove remote connectivity or liveness.', runId, subject: candidate.pm, assignedWorker: candidate.assignedWorker, finalApprover: candidate.finalApprover, registryDigest: candidate.registryDigest, certifiedAt: candidate.certifiedAt, lineage, finalTask, transcriptSha256, finalSnapshotSha256, observations, evidenceRefs }
  const receipt: OnboardingCertificationReceipt = { schema: VERSION, certificationId, runId, certifiedAt: candidate.certifiedAt, manifestSha256: sha256(manifest), transcriptSha256, finalSnapshotSha256 }
  const result = { manifest, transcript: events, receipt }
  verifyOnboardingCertification(result)
  return result
}

function assertInside(root: string, target: string, label: string): void {
  const relative = path.relative(root, target)
  if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new OnboardingCertificationError(`${label} must be a child of the disposable sandbox root`)
}

async function assertUnderTemp(target: string, label: string): Promise<void> {
  const temp = await realpath(os.tmpdir())
  const relative = path.relative(temp, target)
  if (
    relative === '' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new OnboardingCertificationError(
      `${label} must be under the OS temporary directory`,
    )
  }
}

export async function writeLocalOnboardingCertification(options: { sandboxRoot: string; outputDir: string; candidate: OnboardingCandidate; overwrite?: false }): Promise<CertificationResult> {
  assertExactKeys(options, ['sandboxRoot', 'outputDir', 'candidate', 'overwrite'], 'write options')
  if (options.overwrite !== false) throw new OnboardingCertificationError('overwrite must be explicitly false')
  const root = await realpath(options.sandboxRoot)
  await assertUnderTemp(root, 'sandbox root')
  const output = path.resolve(root, path.relative(path.resolve(options.sandboxRoot), options.outputDir))
  assertInside(root, output, 'output')
  await assertUnderTemp(output, 'output')
  const result = runLocalOnboardingCertification(options.candidate)
  await mkdir(output, { recursive: false })
  await writeFile(path.join(output, 'manifest.json'), `${canonical(result.manifest)}\n`, { encoding: 'utf8', flag: 'wx' })
  await writeFile(path.join(output, 'transcript.json'), `${canonical(result.transcript)}\n`, { encoding: 'utf8', flag: 'wx' })
  await writeFile(path.join(output, 'receipt.json'), `${canonical(result.receipt)}\n`, { encoding: 'utf8', flag: 'wx' })
  return result
}
