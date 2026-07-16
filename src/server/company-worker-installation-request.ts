import { createHash } from 'node:crypto'
import ownerApprovalRegistry from '../../evidence/pm-003/owner-approvals.json'
import icePmManifest from '../../evidence/pm-002/ice/manifest.json'
import macPmManifest from '../../evidence/pm-002/mac-pm/manifest.json'
import miniPmManifest from '../../evidence/pm-002/mini/manifest.json'
import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import {
  loadBundledPmOnboardingCertifications,
} from './company-pm-onboarding-certification-evidence'
import type { CompanyWorkerRole } from '../lib/company-board-types'
import type { FleetNodeId } from '../lib/fleet-types'

const VERSION = 'worker-installation-request.v1' as const
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/
const SAFE_SOURCE_REF = /^(?:repo:[a-z0-9_.-]+\/[a-z0-9_.-]+@[a-f0-9]{7,64}|package:(?:npm|pip):[a-z0-9@/_.-]+@[a-z0-9][a-z0-9._+-]{0,63}|local-tool:[a-z0-9][a-z0-9._-]{0,79})$/
const SAFE_APPROVAL_REF = /^remote-ack:[a-z0-9][a-z0-9._:-]{0,119}$/
const DIGEST = /^[a-f0-9]{64}$/
const FORBIDDEN_KEY = /(?:prompt|tool.?output|credential|authorization|cookie|token|password|api[-_]?key|hmac|private.?key|command|script|environment)/i
const FORBIDDEN_VALUE = /(?:bearer\s+|basic\s+|-----begin (?:rsa |ec )?private key-----|(?:api[_-]?key|token|password|cookie|authorization|hmac)\s*[:=]|\bsk-[a-z0-9_-]{12,})/i
const SHELL_CONTROL = /(?:\r|\n|&&|\|\||[;`]|\$\(|>\s*\/|<\s*\/)/
const COMMAND_LIKE_VALUE = /(?:^|\s)(?:npm|pnpm|yarn|npx|pip|pip3|python|python3|node|bash|zsh|sh|curl|wget|git|brew|sudo|rm|cp|mv|chmod|chown|powershell|cmd|winget|docker|kubectl)(?:\s|$)/i
const MAX_LIST_ITEMS = 8
const KNOWN_WORKER_IDS = new Set(DEFAULT_COMPANY_WORKERS.map((worker) => worker.id))
const COMPANY_WORKER_ROLES = new Set<CompanyWorkerRole>(['senior-pm', 'pm', 'developer', 'reviewer', 'qa', 'researcher', 'ops'])
const PM003_OWNER_APPROVAL_REGISTRY_SHA256 = 'ba36561976463d6779d35ca9c46ed87b4bec74d392af4d1b921050871ef3ce8b'

export type InstallationRequestPm = {
  workerId: string
  role: 'senior-pm' | 'pm'
  teamId: FleetNodeId
  homeNodeId: FleetNodeId
  executionNodeId: FleetNodeId
  runtime: string
  model: string
  provider: string
  onboardingCertifiedAt: string
}

export type ProposedWorker = {
  workerId: string
  label: string
  teamId: FleetNodeId
  role: CompanyWorkerRole
  expertise: Array<string>
  capabilities: Array<string>
  runtime: string
  model: string
  provider: string
  homeNodeId: FleetNodeId
  executionNodeId: FleetNodeId
  managerWorkerId: string
}

export type InstallationPermission =
  | 'read-repository-files'
  | 'write-isolated-worktree'
  | 'read-local-metadata'
  | 'network-access'
  | 'subprocess-execution'
  | 'filesystem-write'
  | 'system-install'

const INSTALLATION_PERMISSIONS = new Set<InstallationPermission>([
  'read-repository-files',
  'write-isolated-worktree',
  'read-local-metadata',
  'network-access',
  'subprocess-execution',
  'filesystem-write',
  'system-install',
])

export type InstallationToolProposal = {
  toolId: string
  sourceRef: string
  version: string
  costClass: 'free' | 'paid' | 'unknown'
  license: string
  riskLevel: 'low' | 'medium' | 'high'
  permissions: Array<InstallationPermission>
  smokeCriteria: Array<string>
  uninstallCriteria: Array<string>
  risks: Array<string>
  mitigations: Array<string>
}

export type WorkerInstallationRequestInput = {
  requester: InstallationRequestPm
  worker: ProposedWorker
  tool: InstallationToolProposal
  justification: string
  requestedAt: string
}

export type WorkerInstallationRequest = {
  schema: typeof VERSION
  requestId: string
  mode: 'request-only-no-install'
  status: 'pending_owner_approval'
  boardWriteEnabled: false
  remoteDispatch: false
  installationExecuted: false
  requester: InstallationRequestPm
  worker: ProposedWorker
  tool: InstallationToolProposal
  justification: string
  requestedAt: string
  requestSha256: string
}

export type InstallationApprovalActor = {
  workerId: 'mini'
  role: 'senior-pm'
  teamId: 'mini'
  onboardingCertifiedAt: string
}

export type InstallationReviewInput = {
  actor: InstallationApprovalActor
  outcome: 'approved_for_manual_install' | 'rejected'
  reason: string
  decidedAt: string
  approvalRef: string | null
  requestSha256: string
}

export type WorkerInstallationReview = {
  schema: 'worker-installation-review.v1'
  requestId: string
  requestSha256: string
  status: 'approved_for_manual_install' | 'rejected'
  approvalRef: string | null
  actor: InstallationApprovalActor
  reason: string
  decidedAt: string
  approvedForManualInstall: boolean
  installationExecuted: false
  boardWriteEnabled: false
  remoteDispatch: false
  reviewSha256: string
}

export class WorkerInstallationRequestError extends Error {}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
}

function sha256(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex')
}

function assertExactKeys(value: unknown, keys: ReadonlyArray<string>, name: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new WorkerInstallationRequestError(`${name} must be an object`)
  }
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new WorkerInstallationRequestError(`${name} must contain exactly: ${expected.join(', ')}`)
  }
}

function assertText(value: unknown, name: string, max = 160): asserts value is string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > max ||
    FORBIDDEN_VALUE.test(value) ||
    SHELL_CONTROL.test(value) ||
    COMMAND_LIKE_VALUE.test(value)
  ) {
    throw new WorkerInstallationRequestError(`${name} must be bounded secret-safe descriptive text`)
  }
}

function assertId(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    throw new WorkerInstallationRequestError(`${name} must be a bounded stable ID`)
  }
}

function assertIso(value: unknown, name: string): asserts value is string {
  assertText(value, name)
  if (new Date(value).toISOString() !== value) {
    throw new WorkerInstallationRequestError(`${name} must be a canonical ISO timestamp`)
  }
}

function assertTextList(value: unknown, name: string, minimum = 0): asserts value is Array<string> {
  if (!Array.isArray(value) || value.length < minimum || value.length > MAX_LIST_ITEMS) {
    throw new WorkerInstallationRequestError(`${name} must contain ${minimum}-${MAX_LIST_ITEMS} entries`)
  }
  value.forEach((entry, index) => assertText(entry, `${name}[${index}]`))
  if (new Set(value).size !== value.length) {
    throw new WorkerInstallationRequestError(`${name} must not contain duplicates`)
  }
}

function assertNoForbiddenKeys(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoForbiddenKeys(entry, `${path}[${index}]`))
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_KEY.test(key)) {
        throw new WorkerInstallationRequestError(`Forbidden executable or secret-like key at ${path}.${key}`)
      }
      assertNoForbiddenKeys(entry, `${path}.${key}`)
    }
  } else if (typeof value === 'string' && FORBIDDEN_VALUE.test(value)) {
    throw new WorkerInstallationRequestError(`Forbidden secret-like value at ${path}`)
  }
}

type TrustedPmManifest = {
  certifiedAt: string
  subject: Pick<InstallationRequestPm, 'workerId' | 'role' | 'teamId' | 'homeNodeId' | 'executionNodeId' | 'runtime' | 'model' | 'provider'>
}

const TRUSTED_PM_MANIFESTS = [miniPmManifest, macPmManifest, icePmManifest] as unknown as ReadonlyArray<TrustedPmManifest>

function trustedPmIdentity(workerId: string): InstallationRequestPm {
  const certified = loadBundledPmOnboardingCertifications().get(workerId)
  const manifest = TRUSTED_PM_MANIFESTS.find((entry) => entry.subject.workerId === workerId)
  if (!certified || !manifest || certified !== manifest.certifiedAt) {
    throw new WorkerInstallationRequestError('requester must be a bundled onboarding-certified PM')
  }
  return { ...manifest.subject, onboardingCertifiedAt: certified }
}

function assertRequester(value: unknown): asserts value is InstallationRequestPm {
  assertExactKeys(value, ['workerId', 'role', 'teamId', 'homeNodeId', 'executionNodeId', 'runtime', 'model', 'provider', 'onboardingCertifiedAt'], 'requester')
  const requester = value as InstallationRequestPm
  assertId(requester.workerId, 'requester.workerId')
  if (!['senior-pm', 'pm'].includes(requester.role)) throw new WorkerInstallationRequestError('requester.role must be PM authority')
  if (!['mini', 'mac-studio', 'ice'].includes(requester.teamId)) throw new WorkerInstallationRequestError('requester.teamId is unsupported')
  assertText(requester.runtime, 'requester.runtime', 80)
  assertText(requester.model, 'requester.model', 120)
  assertText(requester.provider, 'requester.provider', 80)
  assertIso(requester.onboardingCertifiedAt, 'requester.onboardingCertifiedAt')
  const trusted = trustedPmIdentity(requester.workerId)
  if (
    requester.role !== trusted.role ||
    requester.teamId !== trusted.teamId ||
    requester.homeNodeId !== trusted.homeNodeId ||
    requester.executionNodeId !== trusted.executionNodeId ||
    requester.runtime !== trusted.runtime ||
    requester.model !== trusted.model ||
    requester.provider !== trusted.provider ||
    requester.onboardingCertifiedAt !== trusted.onboardingCertifiedAt
  ) {
    throw new WorkerInstallationRequestError('requester identity does not match trusted PM-002 evidence')
  }
}

function assertWorker(value: unknown, requester: InstallationRequestPm): asserts value is ProposedWorker {
  assertExactKeys(value, ['workerId', 'label', 'teamId', 'role', 'expertise', 'capabilities', 'runtime', 'model', 'provider', 'homeNodeId', 'executionNodeId', 'managerWorkerId'], 'worker')
  const worker = value as ProposedWorker
  assertId(worker.workerId, 'worker.workerId')
  assertText(worker.label, 'worker.label', 80)
  assertTextList(worker.expertise, 'worker.expertise', 1)
  assertTextList(worker.capabilities, 'worker.capabilities', 1)
  assertText(worker.runtime, 'worker.runtime', 80)
  assertText(worker.model, 'worker.model', 120)
  assertText(worker.provider, 'worker.provider', 80)
  assertId(worker.managerWorkerId, 'worker.managerWorkerId')
  if (typeof worker.role !== 'string' || !COMPANY_WORKER_ROLES.has(worker.role)) {
    throw new WorkerInstallationRequestError('worker.role is unsupported')
  }
  if (worker.workerId === requester.workerId) throw new WorkerInstallationRequestError('PM cannot propose itself as a new worker')
  if (KNOWN_WORKER_IDS.has(worker.workerId)) throw new WorkerInstallationRequestError('worker proposal must not reuse a registered worker ID')
  if (worker.role === 'senior-pm' || worker.role === 'pm') throw new WorkerInstallationRequestError('PM identities require the separate PM onboarding workflow')
  if (worker.teamId !== requester.teamId || worker.homeNodeId !== requester.teamId || worker.executionNodeId !== requester.teamId) {
    throw new WorkerInstallationRequestError('worker proposal must remain inside the requester team')
  }
  if (worker.managerWorkerId !== requester.workerId) throw new WorkerInstallationRequestError('worker manager must be the requesting PM')
}

function assertTool(value: unknown): asserts value is InstallationToolProposal {
  assertExactKeys(value, ['toolId', 'sourceRef', 'version', 'costClass', 'license', 'riskLevel', 'permissions', 'smokeCriteria', 'uninstallCriteria', 'risks', 'mitigations'], 'tool')
  const tool = value as InstallationToolProposal
  assertId(tool.toolId, 'tool.toolId')
  if (typeof tool.sourceRef !== 'string' || !SAFE_SOURCE_REF.test(tool.sourceRef)) {
    throw new WorkerInstallationRequestError('tool.sourceRef must be a pinned repository, package, or local-tool handle')
  }
  assertText(tool.version, 'tool.version', 64)
  assertText(tool.license, 'tool.license', 64)
  if (!['free', 'paid', 'unknown'].includes(tool.costClass)) throw new WorkerInstallationRequestError('tool.costClass is unsupported')
  if (!['low', 'medium', 'high'].includes(tool.riskLevel)) throw new WorkerInstallationRequestError('tool.riskLevel is unsupported')
  assertTextList(tool.permissions, 'tool.permissions')
  if (tool.permissions.some((permission) => !INSTALLATION_PERMISSIONS.has(permission))) {
    throw new WorkerInstallationRequestError('tool.permissions contains an unsupported capability')
  }
  assertTextList(tool.smokeCriteria, 'tool.smokeCriteria', 1)
  assertTextList(tool.uninstallCriteria, 'tool.uninstallCriteria', 1)
  assertTextList(tool.risks, 'tool.risks', 1)
  assertTextList(tool.mitigations, 'tool.mitigations', 1)
  if (tool.costClass === 'unknown' || tool.license.toLowerCase() === 'unknown') {
    if (tool.riskLevel !== 'high') throw new WorkerInstallationRequestError('unknown cost or license must be classified high risk')
  }
}

function requestBody(input: WorkerInstallationRequestInput) {
  return {
    schema: VERSION,
    mode: 'request-only-no-install' as const,
    status: 'pending_owner_approval' as const,
    boardWriteEnabled: false as const,
    remoteDispatch: false as const,
    installationExecuted: false as const,
    requester: input.requester,
    worker: input.worker,
    tool: input.tool,
    justification: input.justification,
    requestedAt: input.requestedAt,
  }
}

export function createWorkerInstallationRequest(input: WorkerInstallationRequestInput): WorkerInstallationRequest {
  assertExactKeys(input, ['requester', 'worker', 'tool', 'justification', 'requestedAt'], 'request')
  assertNoForbiddenKeys(input)
  assertRequester(input.requester)
  assertWorker(input.worker, input.requester)
  assertTool(input.tool)
  assertText(input.justification, 'justification', 240)
  assertIso(input.requestedAt, 'requestedAt')
  const body = requestBody(input)
  const requestSha256 = sha256(body)
  return {
    ...body,
    requestId: `pm003-${requestSha256.slice(0, 24)}`,
    requestSha256,
  }
}

export function verifyWorkerInstallationRequest(request: unknown): asserts request is WorkerInstallationRequest {
  assertExactKeys(request, ['schema', 'requestId', 'mode', 'status', 'boardWriteEnabled', 'remoteDispatch', 'installationExecuted', 'requester', 'worker', 'tool', 'justification', 'requestedAt', 'requestSha256'], 'installation request')
  const record = request
  if (
    record.schema !== VERSION ||
    record.mode !== 'request-only-no-install' ||
    record.status !== 'pending_owner_approval' ||
    record.boardWriteEnabled !== false ||
    record.remoteDispatch !== false ||
    record.installationExecuted !== false
  ) {
    throw new WorkerInstallationRequestError('installation request safety flags are invalid')
  }
  const value = record as unknown as WorkerInstallationRequest
  const rebuilt = createWorkerInstallationRequest({
    requester: value.requester,
    worker: value.worker,
    tool: value.tool,
    justification: value.justification,
    requestedAt: value.requestedAt,
  })
  if (value.requestSha256 !== rebuilt.requestSha256 || value.requestId !== rebuilt.requestId) {
    throw new WorkerInstallationRequestError('installation request digest binding failed')
  }
}

function assertApprovalActor(actor: unknown): asserts actor is InstallationApprovalActor {
  assertExactKeys(actor, ['workerId', 'role', 'teamId', 'onboardingCertifiedAt'], 'review.actor')
  const record = actor
  if (record.workerId !== 'mini' || record.role !== 'senior-pm' || record.teamId !== 'mini') {
    throw new WorkerInstallationRequestError('only Mini owner gate may decide an installation request')
  }
  assertIso(record.onboardingCertifiedAt, 'review.actor.onboardingCertifiedAt')
  if (trustedPmIdentity('mini').onboardingCertifiedAt !== record.onboardingCertifiedAt) {
    throw new WorkerInstallationRequestError('review actor certification does not match trusted PM-002 evidence')
  }
}

function verifyPinnedOwnerApproval(
  approvalRef: string,
  requestSha256: string,
  actor: InstallationApprovalActor,
): boolean {
  if (sha256(ownerApprovalRegistry) !== PM003_OWNER_APPROVAL_REGISTRY_SHA256) {
    throw new WorkerInstallationRequestError('pinned owner approval registry digest mismatch')
  }
  assertExactKeys(ownerApprovalRegistry, ['schema', 'approvals'], 'owner approval registry')
  if (ownerApprovalRegistry.schema !== 'pm003-owner-approvals.v1' || !Array.isArray(ownerApprovalRegistry.approvals)) {
    throw new WorkerInstallationRequestError('pinned owner approval registry is invalid')
  }
  return ownerApprovalRegistry.approvals.some((candidate: unknown) => {
    assertExactKeys(candidate, ['approvalRef', 'requestSha256', 'actor', 'authenticatedAt', 'authenticationKind'], 'owner approval')
    assertExactKeys(candidate.actor, ['workerId', 'role', 'teamId', 'onboardingCertifiedAt'], 'owner approval.actor')
    return (
      candidate.approvalRef === approvalRef &&
      candidate.requestSha256 === requestSha256 &&
      candidate.authenticationKind === 'originating-channel-owner-attestation' &&
      candidate.actor.workerId === actor.workerId &&
      candidate.actor.role === actor.role &&
      candidate.actor.teamId === actor.teamId &&
      candidate.actor.onboardingCertifiedAt === actor.onboardingCertifiedAt &&
      typeof candidate.authenticatedAt === 'string' &&
      new Date(candidate.authenticatedAt).toISOString() === candidate.authenticatedAt
    )
  })
}

export function reviewWorkerInstallationRequest(
  request: WorkerInstallationRequest,
  input: InstallationReviewInput,
): WorkerInstallationReview {
  verifyWorkerInstallationRequest(request)
  assertExactKeys(input, ['actor', 'outcome', 'reason', 'decidedAt', 'approvalRef', 'requestSha256'], 'review')
  assertNoForbiddenKeys(input)
  assertApprovalActor(input.actor)
  assertText(input.reason, 'review.reason', 240)
  assertIso(input.decidedAt, 'review.decidedAt')
  if (!DIGEST.test(input.requestSha256) || input.requestSha256 !== request.requestSha256) {
    throw new WorkerInstallationRequestError('review must bind the exact installation request digest')
  }
  if (!['approved_for_manual_install', 'rejected'].includes(input.outcome)) {
    throw new WorkerInstallationRequestError('review outcome is unsupported')
  }
  if (input.outcome === 'approved_for_manual_install') {
    if (typeof input.approvalRef !== 'string' || !SAFE_APPROVAL_REF.test(input.approvalRef)) {
      throw new WorkerInstallationRequestError('manual installation approval requires a bounded authenticated approval reference')
    }
    if (!verifyPinnedOwnerApproval(input.approvalRef, request.requestSha256, input.actor)) {
      throw new WorkerInstallationRequestError('owner approval verification failed closed')
    }
  } else if (input.approvalRef !== null) {
    throw new WorkerInstallationRequestError('rejected requests must not carry an approval reference')
  }
  const body = {
    schema: 'worker-installation-review.v1' as const,
    requestId: request.requestId,
    requestSha256: request.requestSha256,
    status: input.outcome,
    approvalRef: input.approvalRef,
    actor: input.actor,
    reason: input.reason,
    decidedAt: input.decidedAt,
    approvedForManualInstall: input.outcome === 'approved_for_manual_install',
    installationExecuted: false as const,
    boardWriteEnabled: false as const,
    remoteDispatch: false as const,
  }
  return { ...body, reviewSha256: sha256(body) }
}

export function verifyWorkerInstallationReview(
  request: WorkerInstallationRequest,
  review: unknown,
): asserts review is WorkerInstallationReview {
  assertExactKeys(review, ['schema', 'requestId', 'requestSha256', 'status', 'approvalRef', 'actor', 'reason', 'decidedAt', 'approvedForManualInstall', 'installationExecuted', 'boardWriteEnabled', 'remoteDispatch', 'reviewSha256'], 'installation review')
  const record = review
  if (
    record.schema !== 'worker-installation-review.v1' ||
    record.requestId !== request.requestId ||
    record.approvedForManualInstall !== (record.status === 'approved_for_manual_install') ||
    record.installationExecuted !== false ||
    record.boardWriteEnabled !== false ||
    record.remoteDispatch !== false
  ) {
    throw new WorkerInstallationRequestError('installation review safety or request binding is invalid')
  }
  const value = record as unknown as WorkerInstallationReview
  const rebuilt = reviewWorkerInstallationRequest(
    request,
    {
      actor: value.actor,
      outcome: value.status,
      reason: value.reason,
      decidedAt: value.decidedAt,
      approvalRef: value.approvalRef,
      requestSha256: value.requestSha256,
    },
  )
  if (value.reviewSha256 !== rebuilt.reviewSha256) {
    throw new WorkerInstallationRequestError('installation review digest binding failed')
  }
}
