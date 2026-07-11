import { describe, expect, it } from 'vitest'
import {
  EMPTY_HOST_CONTROL_STATE,
  HostLeaseConflictError,
  HostWriteFencedError,
  assertHostWriteAuthority,
  claimHostLease,
  releaseHostLease,
  renewHostLease,
} from './company-host-lease'

const t0 = Date.parse('2026-07-11T01:00:00.000Z')

describe('Company Board host lease', () => {
  it('lets Mac Studio claim and renew the preferred primary lease', () => {
    const claimed = claimHostLease(
      EMPTY_HOST_CONTROL_STATE,
      'mac-studio',
      t0,
      30_000,
    )
    expect(claimed.lease).toMatchObject({
      holderId: 'mac-studio',
      epoch: 1,
    })
    const renewed = renewHostLease(
      claimed,
      'mac-studio',
      1,
      t0 + 10_000,
      30_000,
    )
    expect(renewed.lease?.epoch).toBe(1)
    expect(Date.parse(renewed.lease?.expiresAt ?? '')).toBe(t0 + 40_000)
  })

  it('prevents Mini from claiming while the Mac lease is active', () => {
    const state = claimHostLease(
      EMPTY_HOST_CONTROL_STATE,
      'mac-studio',
      t0,
      30_000,
    )
    expect(() => claimHostLease(state, 'mini', t0 + 29_999)).toThrow(
      HostLeaseConflictError,
    )
  })

  it('promotes Mini after Mac expiry and fences the old Mac epoch', () => {
    const mac = claimHostLease(
      EMPTY_HOST_CONTROL_STATE,
      'mac-studio',
      t0,
      30_000,
    )
    const mini = claimHostLease(mac, 'mini', t0 + 30_001, 30_000)
    expect(mini.lease).toMatchObject({ holderId: 'mini', epoch: 2 })
    expect(() =>
      assertHostWriteAuthority(mini, 'mac-studio', 1, t0 + 30_002),
    ).toThrow(HostWriteFencedError)
    expect(assertHostWriteAuthority(mini, 'mini', 2, t0 + 30_002)).toBe(
      mini.lease,
    )
  })

  it('requires controlled Mini release before Mac failback', () => {
    const mac = claimHostLease(
      EMPTY_HOST_CONTROL_STATE,
      'mac-studio',
      t0,
      30_000,
    )
    const mini = claimHostLease(mac, 'mini', t0 + 30_001, 60_000)
    expect(() => claimHostLease(mini, 'mac-studio', t0 + 35_000)).toThrow(
      HostLeaseConflictError,
    )

    const released = releaseHostLease(mini, 'mini', 2)
    const failedBack = claimHostLease(
      released,
      'mac-studio',
      t0 + 35_001,
      30_000,
    )
    expect(failedBack.lease).toMatchObject({
      holderId: 'mac-studio',
      epoch: 3,
    })
  })

  it('rejects stale renew, release and write epochs', () => {
    const state = claimHostLease(
      EMPTY_HOST_CONTROL_STATE,
      'mac-studio',
      t0,
      30_000,
    )
    expect(() => renewHostLease(state, 'mac-studio', 0, t0 + 1)).toThrow(
      HostLeaseConflictError,
    )
    expect(() => releaseHostLease(state, 'mac-studio', 0)).toThrow(
      HostLeaseConflictError,
    )
    expect(() =>
      assertHostWriteAuthority(state, 'mac-studio', 0, t0 + 1),
    ).toThrow(HostWriteFencedError)
  })
})
