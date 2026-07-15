import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  OnboardingCertificationError,
  computeOnboardingRegistryDigest,
  runLocalOnboardingCertification,
  validateCertificationTranscript,
  verifyOnboardingCertification,
  writeLocalOnboardingCertification,
} from './company-pm-onboarding-certification'
import type { OnboardingCandidate, OnboardingIdentity } from './company-pm-onboarding-certification'

const execFileAsync = promisify(execFile)
const contract = `contract:sha256:${'a'.repeat(64)}`
const skill = `skill:sha256:${'b'.repeat(64)}`
const remoteAck = 'remote-ack:local-sandbox-ack-001'
const ownerAck = 'remote-ack:mini-owner-telegram-20260715'

const identities = {
  mini: { workerId: 'mini', role: 'senior-pm', teamId: 'mini', homeNodeId: 'mini', executionNodeId: 'mini', runtime: 'Hermes', model: 'gpt-5.6-sol', provider: 'openai-codex' },
  builder: { workerId: 'builder-mini', role: 'developer', teamId: 'mini', homeNodeId: 'mini', executionNodeId: 'mini', runtime: 'Hermes', model: 'gpt-5.6-terra', provider: 'openai-codex' },
  macPm: { workerId: 'mac-pm', role: 'pm', teamId: 'mac-studio', homeNodeId: 'mac-studio', executionNodeId: 'mac-studio', runtime: 'Hermes', model: 'gpt-5.6-sol', provider: 'openai-codex' },
  codexMac: { workerId: 'codex-mac', role: 'developer', teamId: 'mac-studio', homeNodeId: 'mac-studio', executionNodeId: 'mac-studio', runtime: 'Hermes', model: 'gpt-5.6-sol', provider: 'openai-codex' },
  ice: { workerId: 'ice', role: 'pm', teamId: 'ice', homeNodeId: 'ice', executionNodeId: 'ice', runtime: 'OpenClaw', model: 'gpt-5.6-sol', provider: 'openai-codex' },
  iceOps: { workerId: 'ice-page-ops', role: 'ops', teamId: 'ice', homeNodeId: 'ice', executionNodeId: 'ice', runtime: 'OpenClaw', model: 'gpt-5.6-sol', provider: 'openai-codex' },
} satisfies Record<string, OnboardingIdentity>

function candidate(pm: OnboardingIdentity, assignedWorker: OnboardingIdentity, extra: Partial<OnboardingCandidate> = {}): OnboardingCandidate {
  return {
    pm,
    assignedWorker,
    finalApprover: identities.mini,
    registryDigest: computeOnboardingRegistryDigest(pm, assignedWorker, identities.mini),
    certifiedAt: '2026-07-15T11:00:00.000Z',
    observations: [remoteAck],
    evidenceRefs: [
      contract,
      skill,
      remoteAck,
      ...(pm.workerId === 'mini' ? [ownerAck] : []),
    ],
    ...(pm.workerId === 'mini' ? { ownerAttestation: ownerAck } : {}),
    ...extra,
  }
}

describe('PM-002 local sandbox onboarding certification', () => {
  it.each([
    ['Mini', candidate(identities.mini, identities.builder)],
    ['Mac PM', candidate(identities.macPm, identities.codexMac)],
    ['Ice PM', candidate(identities.ice, identities.iceOps)],
  ])('runs the exact %s PM-to-subordinate pair with PM subject and worker task assignment', (_name, input) => {
    const first = runLocalOnboardingCertification(input)
    const second = runLocalOnboardingCertification(input)
    expect(first).toEqual(second)
    verifyOnboardingCertification(first)
    expect(first.manifest).toMatchObject({
      mode: 'local-sandbox-no-network',
      boardWriteEnabled: false,
      remoteDispatch: false,
      subject: input.pm,
      assignedWorker: input.assignedWorker,
    })
    expect(first.manifest.finalTask).toMatchObject({ assignedWorkerId: input.assignedWorker.workerId, status: 'done', revision: 1 })
    expect(first.transcript.find((event) => event.eventType === 'pm.review.rejected')?.reason).toBeTruthy()
    expect(first.transcript.filter((event) => event.eventType.startsWith('pm.review')).every((event) => event.actor.workerId === input.pm.workerId)).toBe(true)
    expect(first.transcript.find((event) => event.eventType === 'mini.final.approved')?.actor).toMatchObject({ workerId: 'mini', role: 'senior-pm', teamId: 'mini', executionNodeId: 'mini' })
    expect(first.manifest.evidenceRefs).toEqual([
      contract,
      skill,
      remoteAck,
      ...(input.pm.workerId === 'mini' ? [ownerAck] : []),
    ])
  })

  it('rejects self review, cross-team assignment, unknown pair, wrong node, stale identities, missing Mini attestation, and arbitrary registry digests', () => {
    const mac = candidate(identities.macPm, identities.codexMac)
    expect(() => runLocalOnboardingCertification(candidate(identities.mini, identities.mini))).toThrow('exact allowed pair')
    expect(() => runLocalOnboardingCertification(candidate(identities.macPm, { ...identities.codexMac, teamId: 'ice' }))).toThrow('exact allowed pair')
    expect(() => runLocalOnboardingCertification(candidate(identities.macPm, { ...identities.codexMac, executionNodeId: 'ice' }))).toThrow('exact allowed pair')
    expect(() => runLocalOnboardingCertification(candidate({ ...identities.macPm, homeNodeId: 'mini' }, identities.codexMac))).toThrow('exact allowed pair')
    expect(() => runLocalOnboardingCertification(candidate(identities.macPm, { ...identities.codexMac, workerId: 'unknown' }))).toThrow('exact allowed pair')
    expect(() => runLocalOnboardingCertification(candidate(identities.macPm, { ...identities.codexMac, model: 'last-known' }))).toThrow('must be observed')
    expect(() => runLocalOnboardingCertification(candidate(identities.mini, identities.builder, { ownerAttestation: undefined }))).toThrow('ownerAttestation')
    expect(() => runLocalOnboardingCertification({ ...mac, registryDigest: 'a'.repeat(64) })).toThrow('does not match')
    expect(() => runLocalOnboardingCertification({ ...mac, registryDigest: 'A'.repeat(64) })).toThrow('64 lowercase hex')
  })

  it('uses exact input keys and accepts provider, registryDigest, and safe evidence handles without treating their names as secrets', () => {
    const mac = candidate(identities.macPm, identities.codexMac)
    expect(() => runLocalOnboardingCertification({ ...mac, extra: true } as unknown as OnboardingCandidate)).toThrow('missing or non-allowlisted')
    expect(() => runLocalOnboardingCertification({ pm: mac.pm, assignedWorker: mac.assignedWorker } as OnboardingCandidate)).toThrow('missing or non-allowlisted')
    expect(() => runLocalOnboardingCertification({ ...mac, evidenceRefs: ['raw tool output'] })).toThrow('bounded safe handles')
    expect(() => runLocalOnboardingCertification({ ...mac, observations: ['remote-ack:cookie-value'] })).toThrow('bounded safe handles')
    expect(() => runLocalOnboardingCertification({ ...mac, ownerAttestation: 'Bearer bad' })).toThrow('safe handles')
    expect(runLocalOnboardingCertification(mac).manifest.registryDigest).toBe(mac.registryDigest)
  })

  it('rejects forged senior-PM final authority, missing rejection reason, manifest/receipt/final-task/transcript tampering, and duplicate or gapped events', () => {
    const result = runLocalOnboardingCertification(candidate(identities.macPm, identities.codexMac))
    const forgedFinal = structuredClone(result)
    const event = forgedFinal.transcript.find((entry) => entry.eventType === 'mini.final.approved')!
    event.actor.workerId = 'forged-senior-pm'
    event.sha256 = ''
    expect(() => verifyOnboardingCertification(forgedFinal)).toThrow()

    const missingReason = structuredClone(result)
    const rejection = missingReason.transcript.find((entry) => entry.eventType === 'pm.review.rejected')!
    rejection.reason = null
    rejection.sha256 = ''
    expect(() => verifyOnboardingCertification(missingReason)).toThrow()

    for (const tamper of [
      (value: typeof result) => { value.manifest.subject.workerId = 'tampered' },
      (value: typeof result) => { value.receipt.manifestSha256 = '0'.repeat(64) },
      (value: typeof result) => { value.manifest.finalTask.status = 'working' },
      (value: typeof result) => { value.transcript[0].eventId = value.transcript[1].eventId },
      (value: typeof result) => { value.transcript[1].sequence = 9 },
    ]) {
      const tampered = structuredClone(result)
      tamper(tampered)
      expect(() => verifyOnboardingCertification(tampered)).toThrow()
    }
    const eventDigestTamper = structuredClone(result.transcript)
    eventDigestTamper[0].sha256 = '0'.repeat(64)
    expect(() => validateCertificationTranscript(eventDigestTamper)).toThrow('digest')
  })

  it('writes only a unique child below an OS-temp sandbox and rejects path escapes and overwrite', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pm-002-test-'))
    try {
      const output = path.join(root, 'receipt')
      const input = candidate(identities.macPm, identities.codexMac)
      const result = await writeLocalOnboardingCertification({ sandboxRoot: root, outputDir: output, candidate: input, overwrite: false })
      expect(JSON.parse(await readFile(path.join(output, 'receipt.json'), 'utf8'))).toEqual(result.receipt)
      await expect(writeLocalOnboardingCertification({ sandboxRoot: root, outputDir: output, candidate: input, overwrite: false })).rejects.toThrow()
      await expect(writeLocalOnboardingCertification({ sandboxRoot: root, outputDir: path.join(root, '..', 'outside'), candidate: input, overwrite: false })).rejects.toThrow('child')
      await expect(writeLocalOnboardingCertification({ sandboxRoot: process.cwd(), outputDir: path.join(root, 'outside-root'), candidate: input, overwrite: false })).rejects.toThrow('temporary')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a CLI candidate outside temp and has no remote or production imports in harness source', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pm-002-cli-'))
    const outside = path.join(process.cwd(), 'pm-002-candidate.json')
    try {
      await writeFile(outside, JSON.stringify(candidate(identities.macPm, identities.codexMac)))
      await expect(execFileAsync('pnpm', ['company:onboarding-certification', '--', '--output-root', root, '--candidate', outside], { cwd: path.resolve(process.cwd()) })).rejects.toMatchObject({ stderr: expect.stringContaining('--candidate must be under the OS temporary directory') })
      const source = await readFile(new URL('./company-pm-onboarding-certification.ts', import.meta.url), 'utf8')
      expect(source).not.toMatch(/company-event-writer|company-local-intent-consumer|node:(?:http|https|net|tls|child_process)|\bfetch\s*\(/)
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { force: true })
    }
  }, 30_000)
})
