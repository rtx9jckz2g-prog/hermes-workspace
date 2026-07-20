import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { completeControlledHostFailback } from '../lib/company-host-failback'
import {
  EMPTY_HOST_CONTROL_STATE,
  assertHostWriteAuthority,
  claimHostLease,
  isLeaseActive,
  releaseHostLease,
  renewHostLease,
} from '../lib/company-host-lease'
import type { CompleteHostFailbackInput } from '../lib/company-host-failback'
import type {
  BoardHostControlState,
  BoardHostId,
} from '../lib/company-host-lease'

export class HostControlStoreBusyError extends Error {}
export class InvalidHostControlStoreError extends Error {}
export class StandbyActivationNotAllowedError extends Error {}

type HostControlLockOwner = {
  schemaVersion: 1
  machineHost: string
  pid: number
  createdAtMs: number
}

const STALE_HOST_CONTROL_LOCK_MS = 30_000

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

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

  constructor(
    private readonly statePath: string,
    private readonly options: {
      readStateFile?: (path: string) => string
      allowLockRecovery?: boolean
    } = {},
  ) {
    this.lockPath = `${statePath}.lock`
  }

  read(): BoardHostControlState {
    if (!this.options.readStateFile && !existsSync(this.statePath)) {
      return structuredClone(EMPTY_HOST_CONTROL_STATE)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(this.options.readStateFile?.(this.statePath) ?? readFileSync(this.statePath, 'utf8'))
    } catch (error) {
      throw new InvalidHostControlStoreError(
        `Unable to read host control state: ${String(error)}`,
      )
    }
    return validateHostControlState(parsed)
  }

  claim(requesterId: BoardHostId, nowMs: number, ttlMs: number) {
    return this.mutate(
      (current) => claimHostLease(current, requesterId, nowMs, ttlMs),
      nowMs,
    )
  }

  renew(
    requesterId: BoardHostId,
    expectedEpoch: number,
    nowMs: number,
    ttlMs: number,
  ) {
    return this.mutate(
      (current) =>
        renewHostLease(current, requesterId, expectedEpoch, nowMs, ttlMs),
      nowMs,
    )
  }

  release(requesterId: BoardHostId, expectedEpoch: number) {
    return this.mutate(
      (current) => releaseHostLease(current, requesterId, expectedEpoch),
      Date.now(),
    )
  }

  controlledFailback(input: Omit<CompleteHostFailbackInput, 'control'>) {
    return this.mutate(
      (current) => completeControlledHostFailback({ ...input, control: current }),
      input.nowMs,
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
    return this.withLock(
      () => {
        assertHostWriteAuthority(this.read(), hostId, epoch, nowMs)
        return operation()
      },
      nowMs,
    )
  }

  withStandbyActivation<T>(
    expectedMiniEpoch: number,
    nowMs: number,
    operation: () => T,
  ): T {
    return this.withLock(
      () => {
        const current = this.read()
        if (
          !isLeaseActive(current.lease, nowMs) ||
          current.lease.holderId !== 'mini' ||
          current.lease.epoch !== expectedMiniEpoch
        ) {
          throw new StandbyActivationNotAllowedError(
            'Standby activation requires the expected active Mini lease',
          )
        }
        return operation()
      },
      nowMs,
    )
  }

  private mutate(
    update: (current: BoardHostControlState) => BoardHostControlState,
    nowMs: number,
  ): BoardHostControlState {
    return this.withLock(
      () => {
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
      },
      nowMs,
    )
  }

  private withLock<T>(operation: () => T, nowMs: number): T {
    mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 })
    this.acquireLock(nowMs)
    try {
      return operation()
    } finally {
      rmSync(this.lockPath, { recursive: true, force: true })
    }
  }

  private acquireLock(nowMs: number): void {
    const owner: HostControlLockOwner = {
      schemaVersion: 1,
      machineHost: hostname(),
      pid: process.pid,
      createdAtMs: nowMs,
    }
    try {
      mkdirSync(this.lockPath, { mode: 0o700 })
    } catch {
      if (this.options.allowLockRecovery === false || !this.recoverLock(nowMs)) {
        throw new HostControlStoreBusyError(
          'Host control store lock is already held; refusing concurrent mutation',
        )
      }
    }
    try {
      writeFileSync(
        join(this.lockPath, 'owner.json'),
        `${JSON.stringify(owner, null, 2)}\n`,
        { encoding: 'utf8', flag: 'wx', mode: 0o600 },
      )
    } catch (error) {
      rmSync(this.lockPath, { recursive: true, force: true })
      throw new HostControlStoreBusyError(
        `Unable to record host control lock owner: ${String(error)}`,
      )
    }
  }

  private recoverLock(nowMs: number): boolean {
    const recoveryPath = `${this.lockPath}.recovery`
    try {
      mkdirSync(recoveryPath, { mode: 0o700 })
    } catch {
      return false
    }
    try {
      if (!this.canRecoverLock(nowMs)) return false
      rmSync(this.lockPath, { recursive: true, force: true })
      try {
        mkdirSync(this.lockPath, { mode: 0o700 })
      } catch {
        return false
      }
      return true
    } finally {
      rmSync(recoveryPath, { recursive: true, force: true })
    }
  }

  private canRecoverLock(nowMs: number): boolean {
    const ownerPath = join(this.lockPath, 'owner.json')
    let owner: Record<string, unknown>
    try {
      const parsed = JSON.parse(readFileSync(ownerPath, 'utf8')) as unknown
      if (!isRecord(parsed)) return false
      owner = parsed
    } catch {
      try {
        const touchedAtMs = Math.max(
          statSync(this.lockPath).mtimeMs,
          existsSync(ownerPath) ? statSync(ownerPath).mtimeMs : 0,
        )
        return nowMs - touchedAtMs >= STALE_HOST_CONTROL_LOCK_MS
      } catch {
        return false
      }
    }
    return (
      owner.schemaVersion === 1 &&
      owner.machineHost === hostname() &&
      typeof owner.pid === 'number' &&
      Number.isSafeInteger(owner.pid) &&
      owner.pid > 0 &&
      typeof owner.createdAtMs === 'number' &&
      Number.isFinite(owner.createdAtMs) &&
      nowMs - owner.createdAtMs >= STALE_HOST_CONTROL_LOCK_MS &&
      !processIsAlive(owner.pid)
    )
  }
}
