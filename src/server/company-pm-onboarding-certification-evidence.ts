import certificationSet from '../../evidence/pm-002/certification-set.json'
import observations from '../../evidence/pm-002/agent-observations.json'
import miniManifest from '../../evidence/pm-002/mini/manifest.json'
import miniReceipt from '../../evidence/pm-002/mini/receipt.json'
import miniTranscript from '../../evidence/pm-002/mini/transcript.json'
import macManifest from '../../evidence/pm-002/mac-pm/manifest.json'
import macReceipt from '../../evidence/pm-002/mac-pm/receipt.json'
import macTranscript from '../../evidence/pm-002/mac-pm/transcript.json'
import iceManifest from '../../evidence/pm-002/ice/manifest.json'
import iceReceipt from '../../evidence/pm-002/ice/receipt.json'
import iceTranscript from '../../evidence/pm-002/ice/transcript.json'
import {
  computeOnboardingArtifactSha256,
  verifyOnboardingCertification,
} from './company-pm-onboarding-certification'
import type {
  CertificationResult,
  OnboardingIdentity,
} from './company-pm-onboarding-certification'

export const PM002_OWNER_TRUST_ANCHOR = {
  sha256: 'd7fc0a2d539d92c67a27d2ab1631b6ecf505e3828cfdb1aea429cf8b07412b9f',
  approvalRef: 'remote-ack:mini-owner-telegram-20260715',
} as const

const BUNDLED_CERTIFICATIONS: ReadonlyArray<CertificationResult> = [
  { manifest: miniManifest, receipt: miniReceipt, transcript: miniTranscript },
  { manifest: macManifest, receipt: macReceipt, transcript: macTranscript },
  { manifest: iceManifest, receipt: iceReceipt, transcript: iceTranscript },
] as unknown as ReadonlyArray<CertificationResult>

type CertificationSetEntry = {
  workerId: string
  certificationId: string
  manifestSha256: string
  transcriptSha256: string
  finalSnapshotSha256: string
}

type CertificationSet = {
  schema: 'pm-onboarding-certification-set.v1'
  scenario: 'PM-002'
  certifiedAt: string
  observationRegistrySha256: string
  subjects: Array<CertificationSetEntry>
}

type Observation = {
  evidenceRef: string
  workerId: string
  role: string
  teamId: string
  nodeId: string
  runtime: string
  model: string
  provider: string
  kind: string
}

type ObservationRegistry = {
  schema: 'pm-onboarding-observations.v1'
  scenario: 'PM-002'
  observations: Array<Observation>
}

function sameObservedIdentity(
  identity: OnboardingIdentity,
  observation: Observation,
): boolean {
  return (
    identity.workerId === observation.workerId &&
    identity.role === observation.role &&
    identity.teamId === observation.teamId &&
    identity.homeNodeId === observation.nodeId &&
    identity.executionNodeId === observation.nodeId &&
    identity.runtime === observation.runtime &&
    identity.model === observation.model &&
    identity.provider === observation.provider
  )
}

export function verifyBundledPmOnboardingCertifications(
  ownerApprovedSetSha256: string,
  ownerApprovalRef: string,
): ReadonlyMap<string, string> {
  if (!/^[a-f0-9]{64}$/.test(ownerApprovedSetSha256)) {
    throw new Error('Owner-approved PM-002 digest must be SHA-256')
  }
  if (ownerApprovalRef !== PM002_OWNER_TRUST_ANCHOR.approvalRef) {
    throw new Error('PM-002 owner approval reference does not match trust anchor')
  }
  const rawSet = certificationSet as unknown as Record<string, unknown>
  const rawRegistry = observations as unknown as Record<string, unknown>
  if (
    rawSet.schema !== 'pm-onboarding-certification-set.v1' ||
    rawSet.scenario !== 'PM-002' ||
    rawRegistry.schema !== 'pm-onboarding-observations.v1' ||
    rawRegistry.scenario !== 'PM-002'
  ) {
    throw new Error('Unsupported PM-002 evidence schema')
  }
  const set = certificationSet as unknown as CertificationSet
  const registry = observations as unknown as ObservationRegistry
  if (computeOnboardingArtifactSha256(set) !== ownerApprovedSetSha256) {
    throw new Error('PM-002 certification set does not match owner trust anchor')
  }
  if (
    computeOnboardingArtifactSha256(registry) !==
    set.observationRegistrySha256
  ) {
    throw new Error('PM-002 observation registry digest mismatch')
  }

  const setEntries = new Map(set.subjects.map((entry) => [entry.workerId, entry]))
  const observationsByRef = new Map(
    registry.observations.map((entry) => [entry.evidenceRef, entry]),
  )
  const ownerApproval = observationsByRef.get(ownerApprovalRef)
  if (
    ownerApproval?.workerId !== 'mini' ||
    ownerApproval.kind !== 'authenticated-owner-attestation'
  ) {
    throw new Error('PM-002 owner approval reference is not authenticated')
  }
  const expectedPmIds = ['mini', 'mac-pm', 'ice']
  if (
    setEntries.size !== expectedPmIds.length ||
    expectedPmIds.some((workerId) => !setEntries.has(workerId))
  ) {
    throw new Error('PM-002 trust set must contain exactly three PM subjects')
  }

  const certifiedAtByWorker = new Map<string, string>()
  for (const result of BUNDLED_CERTIFICATIONS) {
    verifyOnboardingCertification(result)
    const workerId = result.manifest.subject.workerId
    const entry = setEntries.get(workerId)
    if (
      !entry ||
      entry.certificationId !== result.receipt.certificationId ||
      entry.manifestSha256 !== result.receipt.manifestSha256 ||
      entry.transcriptSha256 !== result.receipt.transcriptSha256 ||
      entry.finalSnapshotSha256 !== result.receipt.finalSnapshotSha256 ||
      result.manifest.certifiedAt !== set.certifiedAt
    ) {
      throw new Error(`PM-002 trust-set binding failed for ${workerId}`)
    }
    const observationDigestRef =
      `observation:sha256:${set.observationRegistrySha256}`
    if (!result.manifest.evidenceRefs.includes(observationDigestRef)) {
      throw new Error(`PM-002 observation digest is not bound for ${workerId}`)
    }
    if (
      workerId === 'mini' &&
      (!result.manifest.evidenceRefs.includes(ownerApprovalRef) ||
        !result.manifest.observations.includes(ownerApprovalRef))
    ) {
      throw new Error('PM-002 owner approval is not bound to Mini evidence')
    }
    for (const identity of [
      result.manifest.subject,
      result.manifest.assignedWorker,
    ]) {
      const observed = result.manifest.observations
        .map((reference) => observationsByRef.get(reference))
        .find((item) => item?.workerId === identity.workerId)
      if (!observed || !sameObservedIdentity(identity, observed)) {
        throw new Error(`PM-002 observed identity mismatch for ${identity.workerId}`)
      }
    }
    if (certifiedAtByWorker.has(workerId)) {
      throw new Error(`Duplicate PM onboarding certificate for ${workerId}`)
    }
    certifiedAtByWorker.set(workerId, result.manifest.certifiedAt)
  }
  return certifiedAtByWorker
}

export function loadBundledPmOnboardingCertifications(): ReadonlyMap<
  string,
  string
> {
  return verifyBundledPmOnboardingCertifications(
    PM002_OWNER_TRUST_ANCHOR.sha256,
    PM002_OWNER_TRUST_ANCHOR.approvalRef,
  )
}
