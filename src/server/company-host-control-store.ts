import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import {
  EMPTY_HOST_CONTROL_STATE,
  assertHostWriteAuthority,
  claimHostLease,
  releaseHostLease,
  renewHostLease,
} from '../lib/company-host-lease'
import type {
  BoardHostControlState,
  BoardHostId,
} from '../lib/company-host-lease'

export class HostControlStoreBusyError extends Error {}
export class InvalidHostControlStoreError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateHostControlState(
  input: unknown,
): BoardHostControlState {
  if (!isRecord(input)) {
    throw new InvalidHostControlStoreError(
      'Host control state must be an object',
    )
  }
  if (
    input.schemaVersion !== 1 ||
    !Number.isSafeInteger(input.lastEpoch) ||
    (input.lastEpoch as number) < 0
  ) {
    throw new InvalidHostControlStoreError('Invalid host control state header')
  }
  if (input.lease === null) {
    return input as BoardHostControlState
  }
  if (!isRecord(input.lease)) {
    throw new InvalidHostControlStoreError(
      'Host lease must be null or an object',
    )
  }
  const lease = input.lease
  if (
    lease.schemaVersion !== 1 ||
    (lease.holderId !== 'mini' && lease.holderId !== 'mac-studio') ||
    !Number.isSafeInteger(lease.epoch) ||
    (lease.epoch as number) < 1 ||
    lease.epoch !== input.lastEpoch ||
    typeof lease.issuedAt !== 'string' ||
    typeof lease.lastRenewedAt !== 'string' ||
    typeof lease.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(lease.issuedAt)) ||
    !Number.isFinite(Date.parse(lease.lastRenewedAt)) ||
    !Number.isFinite(Date.parse(lease.expiresAt))
  ) {
    throw new InvalidHostControlStoreError('Invalid host lease')
  }
  return input as BoardHostControlState
}

export class CompanyHostControlStore {
  private readonly lockPath: string

  constructor(private readonly statePath: string) {
    this.lockPath = `${statePath}.lock`
  }

  read(): BoardHostControlState {
    if (!existsSync(this.statePath)) {
      return structuredClone(EMPTY_HOST_CONTROL_STATE)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8'))
    } catch (error) {
      throw new InvalidHostControlStoreError(
        `Unable to read host control state: ${String(error)}`,
      )
    }
    return validateHostControlState(parsed)
  }

  claim(requesterId: BoardHostId, nowMs: number, ttlMs: number) {
    return this.mutate((current) =>
      claimHostLease(current, requesterId, nowMs, ttlMs),
    )
  }

  renew(
    requesterId: BoardHostId,
    expectedEpoch: number,
    nowMs: number,
    ttlMs: number,
  ) {
    return this.mutate((current) =>
      renewHostLease(current, requesterId, expectedEpoch, nowMs, ttlMs),
    )
  }

  release(requesterId: BoardHostId, expectedEpoch: number) {
    return this.mutate((current) =>
      releaseHostLease(current, requesterId, expectedEpoch),
    )
  }

  assertAuthority(hostId: BoardHostId, epoch: number, nowMs: number) {
    return assertHostWriteAuthority(this.read(), hostId, epoch, nowMs)
  }

  withAuthority<T>(
    hostId: BoardHostId,
    epoch: number,
    nowMs: number,
    operation: () => T,
  ): T {
    return this.withLock(() => {
      assertHostWriteAuthority(this.read(), hostId, epoch, nowMs)
      return operation()
    })
  }

  private mutate(
    update: (current: BoardHostControlState) => BoardHostControlState,
  ): BoardHostControlState {
    return this.withLock(() => {
      const next = validateHostControlState(update(this.read()))
      const temporaryPath = `${this.statePath}.${randomUUID()}.tmp`
      try {
        writeFileSync(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        })
        chmodSync(temporaryPath, 0o600)
        renameSync(temporaryPath, this.statePath)
        chmodSync(this.statePath, 0o600)
      } finally {
        rmSync(temporaryPath, { force: true })
      }
      return next
    })
  }

  private withLock<T>(operation: () => T): T {
    mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 })
    try {
      mkdirSync(this.lockPath, { mode: 0o700 })
    } catch {
      throw new HostControlStoreBusyError(
        'Host control store lock is already held; refusing concurrent mutation',
      )
    }

    try {
      return operation()
    } finally {
      rmSync(this.lockPath, { recursive: true, force: true })
    }
  }
}
