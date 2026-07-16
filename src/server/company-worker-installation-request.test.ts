import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  WorkerInstallationRequestError,
  createWorkerInstallationRequest,
  reviewWorkerInstallationRequest,
  verifyWorkerInstallationRequest,
  verifyWorkerInstallationReview,
} from './company-worker-installation-request'
import type {
  InstallationReviewInput,
  WorkerInstallationRequestInput,
} from './company-worker-installation-request'

const CERTIFIED_AT = '2026-07-15T11:14:20.000Z'

function proposal(): WorkerInstallationRequestInput {
  return {
    requester: {
      workerId: 'mac-pm',
      role: 'pm',
      teamId: 'mac-studio',
      homeNodeId: 'mac-studio',
      executionNodeId: 'mac-studio',
      runtime: 'Hermes',
      model: 'gpt-5.6-sol',
      provider: 'openai-codex',
      onboardingCertifiedAt: CERTIFIED_AT,
    },
    worker: {
      workerId: 'security-reviewer-mac',
      label: 'Security Reviewer',
      teamId: 'mac-studio',
      role: 'reviewer',
      expertise: ['application security'],
      capabilities: ['read-only code review'],
      runtime: 'Hermes',
      model: 'gpt-5.6-terra',
      provider: 'openai-codex',
      homeNodeId: 'mac-studio',
      executionNodeId: 'mac-studio',
      managerWorkerId: 'mac-pm',
    },
    tool: {
      toolId: 'review-helper',
      sourceRef: 'repo:minisoft/review-helper@1234567890abcdef',
      version: '1.0.0',
      costClass: 'free',
      license: 'MIT',
      riskLevel: 'medium',
      permissions: ['read-repository-files'],
      smokeCriteria: ['returns the bounded fixture verdict'],
      uninstallCriteria: ['tool files are absent after manual removal'],
      risks: ['third-party parser may reject valid input'],
      mitigations: ['run only in an isolated worktree'],
    },
    justification: 'Add a dedicated read-only reviewer for bounded security gates.',
    requestedAt: '2026-07-16T03:30:00.000Z',
  }
}

function approval(requestSha256: string): InstallationReviewInput {
  return {
    actor: {
      workerId: 'mini',
      role: 'senior-pm',
      teamId: 'mini',
      onboardingCertifiedAt: CERTIFIED_AT,
    },
    outcome: 'approved_for_manual_install',
    reason: 'Owner approves a separate manual installation and smoke-test step.',
    decidedAt: '2026-07-16T03:35:00.000Z',
    approvalRef: 'remote-ack:pm003-owner-telegram-20260716',
    requestSha256,
  }
}

describe('PM-003 worker installation request contract', () => {
  it('publishes a closed JSON Schema with immutable request-only safety flags', () => {
    const schema = JSON.parse(
      readFileSync(
        new URL(
          '../../schemas/company-worker-installation-request.v1.schema.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      additionalProperties: boolean
      properties: Record<string, { const?: unknown }>
      $defs: {
        requester: { required: Array<string> }
        worker: {
          properties: {
            role: { enum: Array<string> }
            expertise: { minItems: number }
            capabilities: { minItems: number }
          }
        }
      }
    }
    expect(schema.additionalProperties).toBe(false)
    expect(schema.properties.mode.const).toBe('request-only-no-install')
    expect(schema.properties.status.const).toBe('pending_owner_approval')
    expect(schema.properties.boardWriteEnabled.const).toBe(false)
    expect(schema.properties.remoteDispatch.const).toBe(false)
    expect(schema.properties.installationExecuted.const).toBe(false)
    expect(schema.$defs.requester.required).toEqual(expect.arrayContaining(['runtime', 'model', 'provider']))
    expect(schema.$defs.worker.properties.role.enum).toEqual(['developer', 'reviewer', 'qa', 'researcher', 'ops'])
    expect(schema.$defs.worker.properties.expertise.minItems).toBe(1)
    expect(schema.$defs.worker.properties.capabilities.minItems).toBe(1)
  })

  it('creates a deterministic request-only proposal for an onboarding-certified team PM', () => {
    const first = createWorkerInstallationRequest(proposal())
    const second = createWorkerInstallationRequest(proposal())

    expect(first).toEqual(second)
    expect(first.requestId).toMatch(/^pm003-[a-f0-9]{24}$/)
    expect(first.requestSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(first).toMatchObject({
      mode: 'request-only-no-install',
      status: 'pending_owner_approval',
      boardWriteEnabled: false,
      remoteDispatch: false,
      installationExecuted: false,
    })
    expect(() => verifyWorkerInstallationRequest(first)).not.toThrow()
  })

  it('rejects uncertified, stale, self-managed and cross-team proposals', () => {
    const stale = proposal()
    stale.requester.onboardingCertifiedAt = '2026-07-15T11:14:21.000Z'
    expect(() => createWorkerInstallationRequest(stale)).toThrow(/trusted PM-002 evidence/)

    const unknown = proposal()
    unknown.requester.workerId = 'unknown-pm'
    expect(() => createWorkerInstallationRequest(unknown)).toThrow(/onboarding-certified PM/)

    const self = proposal()
    self.worker.workerId = 'mac-pm'
    expect(() => createWorkerInstallationRequest(self)).toThrow(/cannot propose itself/)

    const existing = proposal()
    existing.worker.workerId = 'codex-mac'
    expect(() => createWorkerInstallationRequest(existing)).toThrow(/registered worker ID/)

    const proposedPm = proposal()
    proposedPm.worker.role = 'pm'
    expect(() => createWorkerInstallationRequest(proposedPm)).toThrow(/separate PM onboarding/)

    const crossTeam = proposal()
    crossTeam.worker.teamId = 'ice'
    expect(() => createWorkerInstallationRequest(crossTeam)).toThrow(/inside the requester team/)

    const wrongManager = proposal()
    wrongManager.worker.managerWorkerId = 'mini'
    expect(() => createWorkerInstallationRequest(wrongManager)).toThrow(/manager must be/)

    const forgedIdentity = proposal()
    forgedIdentity.requester.teamId = 'ice'
    forgedIdentity.requester.homeNodeId = 'ice'
    forgedIdentity.requester.executionNodeId = 'ice'
    forgedIdentity.worker.teamId = 'ice'
    forgedIdentity.worker.homeNodeId = 'ice'
    forgedIdentity.worker.executionNodeId = 'ice'
    expect(() => createWorkerInstallationRequest(forgedIdentity)).toThrow(/trusted PM-002 evidence/)

    for (const field of ['runtime', 'model', 'provider'] as const) {
      const forgedRuntimeIdentity = proposal()
      forgedRuntimeIdentity.requester[field] = 'forged-value'
      expect(() => createWorkerInstallationRequest(forgedRuntimeIdentity)).toThrow(/trusted PM-002 evidence/)
    }

    const invalidRole = proposal()
    invalidRole.worker.role = 'not-a-company-role' as 'reviewer'
    expect(() => createWorkerInstallationRequest(invalidRole)).toThrow(/worker.role is unsupported/)
  })

  it('rejects unknown fields, executable fields, secret-like values and unpinned sources', () => {
    const extra = { ...proposal(), installCommand: 'not executed' }
    expect(() => createWorkerInstallationRequest(extra as WorkerInstallationRequestInput)).toThrow(/exactly/)

    const nestedExecutable = proposal() as WorkerInstallationRequestInput & {
      tool: WorkerInstallationRequestInput['tool'] & { script?: string }
    }
    nestedExecutable.tool.script = 'safe-looking'
    expect(() => createWorkerInstallationRequest(nestedExecutable)).toThrow(/Forbidden executable/)

    const secret = proposal()
    secret.justification = 'authorization=do-not-store-this'
    expect(() => createWorkerInstallationRequest(secret)).toThrow(/secret-like/)

    const source = proposal()
    source.tool.sourceRef = 'https://example.com/latest'
    expect(() => createWorkerInstallationRequest(source)).toThrow(/pinned repository/)

    for (const commandLike of ['npm install package', 'rm -rf /tmp/example', 'curl example.invalid']) {
      const command = proposal()
      command.tool.smokeCriteria = [commandLike]
      expect(() => createWorkerInstallationRequest(command)).toThrow(/descriptive text/)
    }

    const permission = proposal()
    permission.tool.permissions = ['arbitrary-root-access' as 'read-repository-files']
    expect(() => createWorkerInstallationRequest(permission)).toThrow(/unsupported capability/)
  })

  it('requires unknown cost or license to remain high risk', () => {
    const input = proposal()
    input.tool.costClass = 'unknown'
    input.tool.riskLevel = 'medium'
    expect(() => createWorkerInstallationRequest(input)).toThrow(/classified high risk/)
  })

  it('detects request payload, digest and safety-flag tampering', () => {
    const request = createWorkerInstallationRequest(proposal())
    expect(() => verifyWorkerInstallationRequest({ ...request, justification: 'Changed after review.' })).toThrow(/digest binding/)
    expect(() => verifyWorkerInstallationRequest({ ...request, requestSha256: '0'.repeat(64) })).toThrow(/digest binding/)
    expect(() => verifyWorkerInstallationRequest({ ...request, installationExecuted: true as false })).toThrow(/safety flags/)
  })

  it('fails closed because no authenticated owner attestation is present in the pinned registry', () => {
    const request = createWorkerInstallationRequest(proposal())
    expect(() => reviewWorkerInstallationRequest(request, approval(request.requestSha256))).toThrow(/failed closed/)

    const badDigest = approval('f'.repeat(64))
    expect(() => reviewWorkerInstallationRequest(request, badDigest)).toThrow(/exact installation request digest/)

    const wrongActor = approval(request.requestSha256)
    wrongActor.actor = { ...wrongActor.actor, workerId: 'mac-pm' as 'mini' }
    expect(() => reviewWorkerInstallationRequest(request, wrongActor)).toThrow(/only Mini owner gate/)
  })

  it('records and verifies rejection without an approval handle or any installation side effect', () => {
    const request = createWorkerInstallationRequest(proposal())
    const input: InstallationReviewInput = {
      ...approval(request.requestSha256),
      outcome: 'rejected',
      approvalRef: null,
      reason: 'Risk mitigation is insufficient.',
    }
    const review = reviewWorkerInstallationRequest(request, input)

    expect(review).toMatchObject({
      status: 'rejected',
      approvedForManualInstall: false,
      approvalRef: null,
      installationExecuted: false,
    })
    expect(() => verifyWorkerInstallationReview(request, review)).not.toThrow()
    expect(() => verifyWorkerInstallationReview(request, { ...review, reason: 'Tampered.' })).toThrow(/review digest binding/)
  })

  it('requires approvals to carry bounded authenticated handles and rejects approval handles on rejections', () => {
    const request = createWorkerInstallationRequest(proposal())
    const noRef = approval(request.requestSha256)
    noRef.approvalRef = null
    expect(() => reviewWorkerInstallationRequest(request, noRef)).toThrow(/authenticated approval reference/)

    const rejection = approval(request.requestSha256)
    rejection.outcome = 'rejected'
    expect(() => reviewWorkerInstallationRequest(request, rejection)).toThrow(/must not carry/)
  })
})
