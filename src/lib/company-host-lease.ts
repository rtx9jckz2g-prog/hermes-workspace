import type { FleetNodeId } from './fleet-types'

export type BoardHostId = Extract<FleetNodeId, 'mac-studio' | 'mini'>

export type BoardHostLease = {
  schemaVersion: 1
  holderId: BoardHostId
  epoch: number
  issuedAt: string
  lastRenewedAt: string
  expiresAt: string
}

export type BoardHostControlState = {
  schemaVersion: 1
  lastEpoch: number
  lease: BoardHostLease | null
}

export class HostLeaseConflictError extends Error {}
export class HostWriteFencedError extends Error {}

export const EMPTY_HOST_CONTROL_STATE: BoardHostControlState = {
  schemaVersion: 1,
  lastEpoch: 0,
  lease: null,
}

function timestamp(value: string): number {
  const result = Date.parse(value)
  if (!Number.isFinite(result))
    throw new Error(`Invalid lease timestamp: ${value}`)
  return result
}

export function isLeaseActive(
  lease: BoardHostLease | null,
  now = Date.now(),
): lease is BoardHostLease {
  return lease !== null && timestamp(lease.expiresAt) > now
}

function assertTtl(ttlMs: number): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 5_000 || ttlMs > 5 * 60_000) {
    throw new Error('Host lease TTL must be between 5 seconds and 5 minutes')
  }
}

export function claimHostLease(
  state: BoardHostControlState,
  requesterId: BoardHostId,
  now: number,
  ttlMs = 30_000,
): BoardHostControlState {
  assertTtl(ttlMs)
  if (isLeaseActive(state.lease, now)) {
    if (state.lease.holderId !== requesterId) {
      throw new HostLeaseConflictError(
        `${state.lease.holderId} still owns active host lease epoch ${state.lease.epoch}`,
      )
    }
    return renewHostLease(state, requesterId, state.lease.epoch, now, ttlMs)
  }

  const epoch = state.lastEpoch + 1
  const at = new Date(now).toISOString()
  return {
    schemaVersion: 1,
    lastEpoch: epoch,
    lease: {
      schemaVersion: 1,
      holderId: requesterId,
      epoch,
      issuedAt: at,
      lastRenewedAt: at,
      expiresAt: new Date(now + ttlMs).toISOString(),
    },
  }
}

export function renewHostLease(
  state: BoardHostControlState,
  requesterId: BoardHostId,
  expectedEpoch: number,
  now: number,
  ttlMs = 30_000,
): BoardHostControlState {
  assertTtl(ttlMs)
  if (
    !isLeaseActive(state.lease, now) ||
    state.lease.holderId !== requesterId ||
    state.lease.epoch !== expectedEpoch
  ) {
    throw new HostLeaseConflictError(
      'Cannot renew an expired or foreign host lease',
    )
  }
  return {
    ...state,
    lease: {
      ...state.lease,
      lastRenewedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    },
  }
}

export function releaseHostLease(
  state: BoardHostControlState,
  requesterId: BoardHostId,
  expectedEpoch: number,
): BoardHostControlState {
  if (
    state.lease?.holderId !== requesterId ||
    state.lease.epoch !== expectedEpoch
  ) {
    throw new HostLeaseConflictError('Cannot release a foreign host lease')
  }
  return { ...state, lease: null }
}

export function assertHostWriteAuthority(
  state: BoardHostControlState,
  requesterId: BoardHostId,
  expectedEpoch: number,
  now: number,
): BoardHostLease {
  if (!isLeaseActive(state.lease, now)) {
    throw new HostWriteFencedError('No active host lease')
  }
  if (
    state.lease.holderId !== requesterId ||
    state.lease.epoch !== expectedEpoch
  ) {
    throw new HostWriteFencedError(
      `Host write fenced by ${state.lease.holderId} epoch ${state.lease.epoch}`,
    )
  }
  return state.lease
}
