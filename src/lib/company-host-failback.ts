import {
  claimHostLease,
  isLeaseActive,
  releaseHostLease,
} from './company-host-lease'
import type {
  BoardHostControlState,
  BoardHostId,
} from './company-host-lease'

const SHA256_PATTERN = /^[a-f0-9]{64}$/

export type HostReplicaCheckpoint = {
  schemaVersion: 1
  hostId: BoardHostId
  lastSequence: number
  lastEventChecksum: string | null
  observedAt: string
}

export type HostFailbackInput = {
  control: BoardHostControlState
  authoritative: HostReplicaCheckpoint
  returning: HostReplicaCheckpoint
  pendingSyncCount: number
  healthySinceMs: number
  nowMs: number
  stabilizationMs: number
}

export type HostFailbackReason =
  | 'invalid-checkpoint'
  | 'mini-not-active-holder'
  | 'replica-ahead'
  | 'replica-behind'
  | 'checksum-diverged'
  | 'pending-sync'
  | 'stabilizing'
  | 'ready-for-controlled-failback'

export type HostFailbackReadiness = {
  state: 'blocked' | 'catching-up' | 'ready'
  reason: HostFailbackReason
  sequenceLag: number | null
  failbackAllowed: boolean
}

export type CompleteHostFailbackInput = HostFailbackInput & {
  expectedMiniEpoch: number
  requestedTtlMs: number
}

function validCheckpoint(
  checkpoint: HostReplicaCheckpoint,
  expectedHost: BoardHostId,
): boolean {
  const runtimeSchemaVersion = (
    checkpoint as unknown as Record<string, unknown>
  ).schemaVersion
  if (
    runtimeSchemaVersion !== 1 ||
    checkpoint.hostId !== expectedHost ||
    !Number.isSafeInteger(checkpoint.lastSequence) ||
    checkpoint.lastSequence < 0 ||
    !Number.isFinite(Date.parse(checkpoint.observedAt))
  ) {
    return false
  }
  if (checkpoint.lastSequence === 0) {
    return checkpoint.lastEventChecksum === null
  }
  return (
    typeof checkpoint.lastEventChecksum === 'string' &&
    SHA256_PATTERN.test(checkpoint.lastEventChecksum)
  )
}

function result(
  state: HostFailbackReadiness['state'],
  reason: HostFailbackReason,
  sequenceLag: number | null,
): HostFailbackReadiness {
  return {
    state,
    reason,
    sequenceLag,
    failbackAllowed: state === 'ready',
  }
}

export function evaluateHostFailback(
  input: HostFailbackInput,
): HostFailbackReadiness {
  const {
    authoritative,
    control,
    healthySinceMs,
    nowMs,
    pendingSyncCount,
    returning,
    stabilizationMs,
  } = input

  if (
    !validCheckpoint(authoritative, 'mini') ||
    !validCheckpoint(returning, 'mac-studio') ||
    !Number.isSafeInteger(pendingSyncCount) ||
    pendingSyncCount < 0 ||
    !Number.isFinite(healthySinceMs) ||
    healthySinceMs > nowMs ||
    !Number.isSafeInteger(stabilizationMs) ||
    stabilizationMs < 0
  ) {
    return result('blocked', 'invalid-checkpoint', null)
  }

  if (
    !isLeaseActive(control.lease, nowMs) ||
    control.lease.holderId !== 'mini'
  ) {
    return result('blocked', 'mini-not-active-holder', null)
  }

  const sequenceLag = authoritative.lastSequence - returning.lastSequence
  if (sequenceLag < 0) {
    return result('blocked', 'replica-ahead', sequenceLag)
  }
  if (sequenceLag > 0) {
    return result('catching-up', 'replica-behind', sequenceLag)
  }
  if (authoritative.lastEventChecksum !== returning.lastEventChecksum) {
    return result('blocked', 'checksum-diverged', 0)
  }
  if (pendingSyncCount > 0) {
    return result('catching-up', 'pending-sync', 0)
  }
  if (nowMs - healthySinceMs < stabilizationMs) {
    return result('catching-up', 'stabilizing', 0)
  }

  return result('ready', 'ready-for-controlled-failback', 0)
}

export function completeControlledHostFailback(
  input: CompleteHostFailbackInput,
): BoardHostControlState {
  const readiness = evaluateHostFailback(input)
  if (!readiness.failbackAllowed) {
    throw new Error(`Host failback is not ready: ${readiness.reason}`)
  }

  const released = releaseHostLease(
    input.control,
    'mini',
    input.expectedMiniEpoch,
  )
  return claimHostLease(
    released,
    'mac-studio',
    input.nowMs,
    input.requestedTtlMs,
  )
}
