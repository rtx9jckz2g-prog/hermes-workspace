import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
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
})
