import { validateCompanyReplicaTransportSnapshot } from './company-event-replica-transport'
import {
  isTrustedCompanyWitnessFailoverReceipt,
  validateExactCompanyHostControlState,
} from './company-witness-failover-receipt'
import type { BoardHostControlState, BoardHostId } from '../lib/company-host-lease'
import type { CompanyReplicaTransportSnapshot } from './company-event-replica-transport'
import type { TrustedCompanyWitnessFailoverReceipt } from './company-witness-failover-receipt'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const MAX_DATE_MS = 8_640_000_000_000_000
const INPUT_KEYS = [
  'candidateHostId',
  'localControl',
  'maxSnapshotAgeMs',
  'maxWitnessAgeMs',
  'nowMs',
  'requestId',
  'requestedTtlMs',
  'schemaVersion',
  'snapshot',
  'witness',
]

export type CompanyFailoverSimulationReason =
  | 'invalid-input'
  | 'candidate-not-mini'
  | 'untrusted-witness'
  | 'witness-stale'
  | 'witness-request-mismatch'
  | 'control-diverged'
  | 'source-lease-missing'
  | 'source-lease-active'
  | 'source-lease-invalid'
  | 'snapshot-invalid'
  | 'snapshot-wrong-source'
  | 'snapshot-epoch-mismatch'
  | 'snapshot-lease-mismatch'
  | 'snapshot-time-invalid'
  | 'snapshot-stale'
  | 'epoch-exhausted'
  | 'simulation-only-proposal'

export type CompanyFailoverSimulationInput = {
  schemaVersion: 1
  requestId: string
  candidateHostId: BoardHostId
  nowMs: number
  requestedTtlMs: number
  maxWitnessAgeMs: number
  maxSnapshotAgeMs: number
  localControl: BoardHostControlState
  witness: TrustedCompanyWitnessFailoverReceipt
  snapshot: CompanyReplicaTransportSnapshot
}

export type CompanyFailoverSimulationResult = {
  schemaVersion: 1
  state: 'blocked' | 'proposed'
  reason: CompanyFailoverSimulationReason
  requestId: string | null
  candidateHostId: 'mini'
  sourceHostId: 'mac-studio'
  observedEpoch: number | null
  proposedLease: {
    holderId: 'mini'
    epoch: number
    issuedAt: string
    expiresAt: string
    authoritative: false
  } | null
  targetLastSequence: number | null
  targetLastEventChecksum: string | null
  sourceSnapshotChecksum: string | null
  simulated: true
  leaseIssued: false
  activationApplied: false
  writeEnabled: false
  sequenceIssued: false
  humanApprovalRequired: true
  productionActionAllowed: false
  automaticFailoverEnabled: false
  remoteDispatchEnabled: false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: ReadonlyArray<string>,
): boolean {
  const actual = Object.keys(value).sort()
  const keys = [...expected].sort()
  return (
    actual.length === keys.length &&
    actual.every((key, index) => key === keys[index])
  )
}

function exactControlState(input: unknown): BoardHostControlState | null {
  try {
    return validateExactCompanyHostControlState(input)
  } catch {
    return null
  }
}

function controlsEqual(
  left: BoardHostControlState,
  right: BoardHostControlState,
): boolean {
  if (left.lastEpoch !== right.lastEpoch) {
    return false
  }
  if (!left.lease || !right.lease) return left.lease === right.lease
  return (
    left.lease.holderId === right.lease.holderId &&
    left.lease.epoch === right.lease.epoch &&
    left.lease.issuedAt === right.lease.issuedAt &&
    left.lease.lastRenewedAt === right.lease.lastRenewedAt &&
    left.lease.expiresAt === right.lease.expiresAt
  )
}

function blocked(
  reason: CompanyFailoverSimulationReason,
  input?: {
    requestId?: string
    observedEpoch?: number
    snapshot?: CompanyReplicaTransportSnapshot
  },
): CompanyFailoverSimulationResult {
  return {
    schemaVersion: 1,
    state: 'blocked',
    reason,
    requestId: input?.requestId ?? null,
    candidateHostId: 'mini',
    sourceHostId: 'mac-studio',
    observedEpoch: input?.observedEpoch ?? null,
    proposedLease: null,
    targetLastSequence: input?.snapshot?.sequenceState.lastSequence ?? null,
    targetLastEventChecksum:
      input?.snapshot?.events.at(-1)?.checksum ?? null,
    sourceSnapshotChecksum: input?.snapshot?.checksum ?? null,
    simulated: true,
    leaseIssued: false,
    activationApplied: false,
    writeEnabled: false,
    sequenceIssued: false,
    humanApprovalRequired: true,
    productionActionAllowed: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
  }
}

export function planCompanyFailoverSimulation(
  rawInput: unknown,
): CompanyFailoverSimulationResult {
  if (!isRecord(rawInput) || !hasExactKeys(rawInput, INPUT_KEYS)) {
    return blocked('invalid-input')
  }
  if (
    rawInput.schemaVersion !== 1 ||
    typeof rawInput.requestId !== 'string' ||
    !IDENTIFIER.test(rawInput.requestId) ||
    (rawInput.candidateHostId !== 'mini' &&
      rawInput.candidateHostId !== 'mac-studio') ||
    !Number.isSafeInteger(rawInput.nowMs) ||
    (rawInput.nowMs as number) < 0 ||
    (rawInput.nowMs as number) > MAX_DATE_MS ||
    !Number.isSafeInteger(rawInput.requestedTtlMs) ||
    (rawInput.requestedTtlMs as number) < 5_000 ||
    (rawInput.requestedTtlMs as number) > 300_000 ||
    (rawInput.nowMs as number) >
      MAX_DATE_MS - (rawInput.requestedTtlMs as number) ||
    !Number.isSafeInteger(rawInput.maxWitnessAgeMs) ||
    (rawInput.maxWitnessAgeMs as number) < 100 ||
    (rawInput.maxWitnessAgeMs as number) > 60_000 ||
    !Number.isSafeInteger(rawInput.maxSnapshotAgeMs) ||
    (rawInput.maxSnapshotAgeMs as number) < 100 ||
    (rawInput.maxSnapshotAgeMs as number) > 300_000
  ) {
    return blocked('invalid-input')
  }
  const requestId = rawInput.requestId
  if (rawInput.candidateHostId !== 'mini') {
    return blocked('candidate-not-mini', { requestId })
  }
  const localControl = exactControlState(rawInput.localControl)
  if (!localControl) return blocked('invalid-input', { requestId })
  if (!isTrustedCompanyWitnessFailoverReceipt(rawInput.witness)) {
    return blocked('untrusted-witness', { requestId })
  }
  const witness = rawInput.witness
  if (
    witness.requestId !== requestId ||
    witness.expectedEpoch !== witness.control.lastEpoch
  ) {
    return blocked('witness-request-mismatch', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
    })
  }
  const nowMs = rawInput.nowMs as number
  const observedAtMs = Date.parse(witness.observedAt)
  if (
    observedAtMs > nowMs ||
    nowMs - observedAtMs > (rawInput.maxWitnessAgeMs as number)
  ) {
    return blocked('witness-stale', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
    })
  }
  if (!controlsEqual(localControl, witness.control)) {
    return blocked('control-diverged', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
    })
  }
  const sourceLease = witness.control.lease
  if (!sourceLease) {
    return blocked('source-lease-missing', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
    })
  }
  const issuedAtMs = Date.parse(sourceLease.issuedAt)
  const renewedAtMs = Date.parse(sourceLease.lastRenewedAt)
  const expiresAtMs = Date.parse(sourceLease.expiresAt)
  if (expiresAtMs > nowMs) {
    return blocked('source-lease-active', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
    })
  }
  if (
    sourceLease.holderId !== 'mac-studio' ||
    sourceLease.epoch !== witness.control.lastEpoch ||
    issuedAtMs > renewedAtMs ||
    renewedAtMs >= expiresAtMs ||
    expiresAtMs > observedAtMs
  ) {
    return blocked('source-lease-invalid', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
    })
  }
  let snapshot: CompanyReplicaTransportSnapshot
  try {
    snapshot = validateCompanyReplicaTransportSnapshot(rawInput.snapshot)
  } catch {
    return blocked('snapshot-invalid', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
    })
  }
  if (snapshot.sourceLease.hostId !== 'mac-studio') {
    return blocked('snapshot-wrong-source', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
      snapshot,
    })
  }
  if (snapshot.sourceLease.epoch !== sourceLease.epoch) {
    return blocked('snapshot-epoch-mismatch', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
      snapshot,
    })
  }
  if (
    snapshot.sourceLease.issuedAt !== sourceLease.issuedAt ||
    snapshot.sourceLease.lastRenewedAt !== sourceLease.lastRenewedAt ||
    snapshot.sourceLease.expiresAt !== sourceLease.expiresAt
  ) {
    return blocked('snapshot-lease-mismatch', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
      snapshot,
    })
  }
  const generatedAtMs = Date.parse(snapshot.generatedAt)
  if (
    generatedAtMs < renewedAtMs ||
    generatedAtMs > expiresAtMs ||
    generatedAtMs > observedAtMs
  ) {
    return blocked('snapshot-time-invalid', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
      snapshot,
    })
  }
  if (nowMs - generatedAtMs > (rawInput.maxSnapshotAgeMs as number)) {
    return blocked('snapshot-stale', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
      snapshot,
    })
  }
  if (!Number.isSafeInteger(witness.control.lastEpoch + 1)) {
    return blocked('epoch-exhausted', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
      snapshot,
    })
  }
  return {
    ...blocked('simulation-only-proposal', {
      requestId,
      observedEpoch: witness.control.lastEpoch,
      snapshot,
    }),
    state: 'proposed',
    proposedLease: {
      holderId: 'mini',
      epoch: witness.control.lastEpoch + 1,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(
        nowMs + (rawInput.requestedTtlMs as number),
      ).toISOString(),
      authoritative: false,
    },
  }
}
