import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HostLeaseConflictError,
  HostWriteFencedError,
} from '../lib/company-host-lease'
import {
  CompanyHostControlStore,
  HostControlStoreBusyError,
  InvalidHostControlStoreError,
} from './company-host-control-store'

function fixturePath() {
  return join(
    mkdtempSync(join(tmpdir(), 'company-host-control-')),
    'state.json',
  )
}

type ControlledFailbackInput = Parameters<
  CompanyHostControlStore['controlledFailback']
>[0]

function readyFailbackInput(
  overrides: Partial<ControlledFailbackInput> = {},
): ControlledFailbackInput {
  const checkpoint = {
    schemaVersion: 1 as const,
    lastSequence: 12,
    lastEventChecksum: 'a'.repeat(64),
    observedAt: new Date(10_000).toISOString(),
  }
  return {
    authoritative: { ...checkpoint, hostId: 'mini' },
    returning: { ...checkpoint, hostId: 'mac-studio' },
    pendingSyncCount: 0,
    healthySinceMs: 9_000,
    nowMs: 10_000,
    stabilizationMs: 1_000,
    expectedMiniEpoch: 2,
    requestedTtlMs: 5_000,
    ...overrides,
  }
}

describe('CompanyHostControlStore', () => {
  it('persists monotonic leases atomically across store instances', () => {
    const path = fixturePath()
    const first = new CompanyHostControlStore(path)
    const mac = first.claim('mac-studio', 1_000, 5_000)
    expect(mac.lease?.epoch).toBe(1)
    expect(statSync(path).mode & 0o777).toBe(0o600)

    const restarted = new CompanyHostControlStore(path)
    expect(restarted.read()).toEqual(mac)
    expect(() => restarted.claim('mini', 5_999, 5_000)).toThrow(
      HostLeaseConflictError,
    )
    const mini = restarted.claim('mini', 6_001, 5_000)
    expect(mini.lease).toMatchObject({ holderId: 'mini', epoch: 2 })
  })

  it('renews only the expected holder epoch and fences stale writers', () => {
    const path = fixturePath()
    const store = new CompanyHostControlStore(path)
    store.claim('mac-studio', 1_000, 5_000)
    const renewed = store.renew('mac-studio', 1, 1_500, 5_000)
    expect(renewed.lease?.expiresAt).toBe(new Date(6_500).toISOString())
    expect(() => store.renew('mac-studio', 2, 1_600, 5_000)).toThrow(
      HostLeaseConflictError,
    )
    expect(() => store.assertAuthority('mini', 1, 1_600)).toThrow(
      HostWriteFencedError,
    )
  })

  it('requires controlled release before preferred Mac failback', () => {
    const path = fixturePath()
    const store = new CompanyHostControlStore(path)
    store.claim('mac-studio', 1_000, 5_000)
    store.claim('mini', 6_001, 5_000)
    expect(() => store.claim('mac-studio', 6_100, 5_000)).toThrow(
      HostLeaseConflictError,
    )
    store.release('mini', 2)
    const failedBack = store.claim('mac-studio', 6_101, 5_000)
    expect(failedBack.lease).toMatchObject({ holderId: 'mac-studio', epoch: 3 })
  })

  it('persists controlled failback atomically after exact catch-up', () => {
    const path = fixturePath()
    const store = new CompanyHostControlStore(path)
    store.claim('mac-studio', 1_000, 5_000)
    const mini = store.claim('mini', 6_001, 60_000)
    const before = store.read()
    const checkpoint = {
      schemaVersion: 1 as const,
      lastSequence: 12,
      lastEventChecksum: 'a'.repeat(64),
      observedAt: new Date(10_000).toISOString(),
    }

    const failedBack = store.controlledFailback({
      authoritative: { ...checkpoint, hostId: 'mini' },
      returning: { ...checkpoint, hostId: 'mac-studio' },
      pendingSyncCount: 0,
      healthySinceMs: 9_000,
      nowMs: 10_000,
      stabilizationMs: 1_000,
      expectedMiniEpoch: mini.lease!.epoch,
      requestedTtlMs: 5_000,
    })

    expect(before.lease).toMatchObject({ holderId: 'mini', epoch: 2 })
    expect(failedBack.lease).toMatchObject({ holderId: 'mac-studio', epoch: 3 })
    expect(new CompanyHostControlStore(path).read()).toEqual(failedBack)
    expect(() => store.assertAuthority('mini', 2, 10_001)).toThrow(
      HostWriteFencedError,
    )
  })

  it('keeps the persisted Mini lease unchanged when failback is not ready', () => {
    const path = fixturePath()
    const store = new CompanyHostControlStore(path)
    store.claim('mac-studio', 1_000, 5_000)
    const mini = store.claim('mini', 6_001, 60_000)
    const before = store.read()
    const checkpoint = {
      schemaVersion: 1 as const,
      lastSequence: 12,
      lastEventChecksum: 'a'.repeat(64),
      observedAt: new Date(10_000).toISOString(),
    }

    expect(() =>
      store.controlledFailback({
        authoritative: { ...checkpoint, hostId: 'mini' },
        returning: { ...checkpoint, hostId: 'mac-studio' },
        pendingSyncCount: 1,
        healthySinceMs: 9_000,
        nowMs: 10_000,
        stabilizationMs: 1_000,
        expectedMiniEpoch: mini.lease!.epoch,
        requestedTtlMs: 5_000,
      }),
    ).toThrow('Host failback is not ready: pending-sync')
    expect(new CompanyHostControlStore(path).read()).toEqual(before)
  })

  it('keeps persisted state byte-identical for a stale Mini epoch', () => {
    const path = fixturePath()
    const store = new CompanyHostControlStore(path)
    store.claim('mac-studio', 1_000, 5_000)
    store.claim('mini', 6_001, 60_000)
    const beforeState = store.read()
    const beforeBytes = readFileSync(path, 'utf8')

    expect(() =>
      store.controlledFailback(readyFailbackInput({ expectedMiniEpoch: 1 })),
    ).toThrow(HostLeaseConflictError)
    expect(store.read()).toEqual(beforeState)
    expect(readFileSync(path, 'utf8')).toBe(beforeBytes)
  })

  it('does not persist the in-memory release when the Mac claim fails', () => {
    const path = fixturePath()
    const store = new CompanyHostControlStore(path)
    store.claim('mac-studio', 1_000, 5_000)
    store.claim('mini', 6_001, 60_000)
    const beforeState = store.read()
    const beforeBytes = readFileSync(path, 'utf8')

    expect(() =>
      store.controlledFailback(readyFailbackInput({ requestedTtlMs: 1 })),
    ).toThrow('Host lease TTL must be between 5 seconds and 5 minutes')
    expect(store.read()).toEqual(beforeState)
    expect(readFileSync(path, 'utf8')).toBe(beforeBytes)
  })

  it('uses the host-control lock for controlled failback', () => {
    const path = fixturePath()
    const store = new CompanyHostControlStore(path)
    store.claim('mac-studio', 1_000, 5_000)
    store.claim('mini', 6_001, 60_000)
    const before = store.read()
    mkdirSync(`${path}.lock`, { recursive: true, mode: 0o700 })

    expect(() => store.controlledFailback(readyFailbackInput())).toThrow(
      HostControlStoreBusyError,
    )
    expect(store.read()).toEqual(before)
  })

  it('serializes promotion behind an authorized event commit', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-host-authority-race-'))
    const store = new CompanyHostControlStore(join(root, 'host-control.json'))
    store.claim('mac-studio', 1_000, 5_000)

    const result = store.withAuthority('mac-studio', 1, 1_100, () => {
      expect(() => store.claim('mini', 6_001, 5_000)).toThrow(
        HostControlStoreBusyError,
      )
      return 'committed'
    })

    expect(result).toBe('committed')
    expect(store.claim('mini', 6_001, 5_000).lease).toMatchObject({
      holderId: 'mini',
      epoch: 2,
    })
  })

  it('fails closed when persisted state is corrupt', () => {
    const path = fixturePath()
    writeFileSync(path, '{not-json', { mode: 0o600 })
    const store = new CompanyHostControlStore(path)
    expect(() => store.read()).toThrow(InvalidHostControlStoreError)
    expect(() => store.claim('mini', 1_000, 1_000)).toThrow(
      InvalidHostControlStoreError,
    )
  })

  it('refuses mutation while another process holds the lock', () => {
    const path = fixturePath()
    mkdirSync(`${path}.lock`, { recursive: true })
    chmodSync(`${path}.lock`, 0o700)
    const store = new CompanyHostControlStore(path)
    expect(() => store.claim('mac-studio', 1_000, 1_000)).toThrow(
      HostControlStoreBusyError,
    )
  })

  it('recovers stale host-control locks from a dead local owner', () => {
    const path = fixturePath()
    const lockPath = `${path}.lock`
    mkdirSync(lockPath, { recursive: true, mode: 0o700 })
    writeFileSync(
      join(lockPath, 'owner.json'),
      JSON.stringify({
        schemaVersion: 1,
        machineHost: hostname(),
        pid: 999_999_999,
        createdAtMs: 0,
      }),
      { mode: 0o600 },
    )

    const state = new CompanyHostControlStore(path).claim(
      'mac-studio',
      60_001,
      5_000,
    )
    expect(state.lease).toMatchObject({ holderId: 'mac-studio', epoch: 1 })
    expect(existsSync(lockPath)).toBe(false)
  })

  it('never recovers a stale authority lock when recovery is disabled', () => {
    const path = fixturePath()
    const lockPath = `${path}.lock`
    mkdirSync(lockPath, { recursive: true, mode: 0o700 })
    writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
      schemaVersion: 1,
      machineHost: hostname(),
      pid: 999_999_999,
      createdAtMs: 0,
    }), { mode: 0o600 })

    const store = new CompanyHostControlStore(path, { allowLockRecovery: false })
    expect(() => store.claim('mac-studio', 60_001, 5_000)).toThrow(HostControlStoreBusyError)
    expect(existsSync(lockPath)).toBe(true)
  })

  it('recovers an ownerless host-control lock only after it is stale', () => {
    const stalePath = fixturePath()
    const staleLock = `${stalePath}.lock`
    mkdirSync(staleLock, { recursive: true, mode: 0o700 })
    utimesSync(staleLock, new Date(0), new Date(0))
    expect(
      new CompanyHostControlStore(stalePath).claim(
        'mac-studio',
        60_001,
        5_000,
      ).lease,
    ).toMatchObject({ holderId: 'mac-studio', epoch: 1 })

    const freshPath = fixturePath()
    mkdirSync(`${freshPath}.lock`, { recursive: true, mode: 0o700 })
    expect(() =>
      new CompanyHostControlStore(freshPath).claim(
        'mac-studio',
        Date.now(),
        5_000,
      ),
    ).toThrow(HostControlStoreBusyError)
  })
})
