import { describe, expect, it } from 'vitest'
import {
  completeControlledHostFailback,
  evaluateHostFailback,
} from './company-host-failback'
import {
  EMPTY_HOST_CONTROL_STATE,
  HostWriteFencedError,
  assertHostWriteAuthority,
  claimHostLease,
} from './company-host-lease'

const t0 = Date.parse('2026-07-17T01:00:00.000Z')
const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

function failoverState() {
  const mac = claimHostLease(
    EMPTY_HOST_CONTROL_STATE,
    'mac-studio',
    t0,
    5_000,
  )
  return claimHostLease(mac, 'mini', t0 + 5_001, 60_000)
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    control: failoverState(),
    authoritative: {
      schemaVersion: 1 as const,
      hostId: 'mini' as const,
      lastSequence: 12,
      lastEventChecksum: HASH_A,
      observedAt: new Date(t0 + 10_000).toISOString(),
    },
    returning: {
      schemaVersion: 1 as const,
      hostId: 'mac-studio' as const,
      lastSequence: 12,
      lastEventChecksum: HASH_A,
      observedAt: new Date(t0 + 10_000).toISOString(),
    },
    pendingSyncCount: 0,
    healthySinceMs: t0 + 10_000,
    nowMs: t0 + 20_000,
    stabilizationMs: 10_000,
    ...overrides,
  }
}

describe('Company Board controlled host failback', () => {
  it('keeps a behind returning Mac in catching-up state', () => {
    const result = evaluateHostFailback(
      input({
        returning: {
          ...input().returning,
          lastSequence: 10,
          lastEventChecksum: HASH_B,
        },
      }),
    )
    expect(result).toEqual({
      state: 'catching-up',
      reason: 'replica-behind',
      sequenceLag: 2,
      failbackAllowed: false,
    })
  })

  it('fails closed when equal sequence checkpoints disagree', () => {
    const result = evaluateHostFailback(
      input({
        returning: {
          ...input().returning,
          lastEventChecksum: HASH_B,
        },
      }),
    )
    expect(result).toMatchObject({
      state: 'blocked',
      reason: 'checksum-diverged',
      failbackAllowed: false,
    })
  })

  it('fails closed when the returning replica is ahead of authority', () => {
    const result = evaluateHostFailback(
      input({
        returning: {
          ...input().returning,
          lastSequence: 13,
        },
      }),
    )
    expect(result).toMatchObject({
      state: 'blocked',
      reason: 'replica-ahead',
      failbackAllowed: false,
    })
  })

  it('waits for pending sync and a stable health window', () => {
    expect(
      evaluateHostFailback(input({ pendingSyncCount: 1 })),
    ).toMatchObject({
      state: 'catching-up',
      reason: 'pending-sync',
      failbackAllowed: false,
    })
    expect(
      evaluateHostFailback(input({ healthySinceMs: t0 + 15_001 })),
    ).toMatchObject({
      state: 'catching-up',
      reason: 'stabilizing',
      failbackAllowed: false,
    })
  })

  it('is ready only after exact sync and stabilization', () => {
    expect(evaluateHostFailback(input())).toEqual({
      state: 'ready',
      reason: 'ready-for-controlled-failback',
      sequenceLag: 0,
      failbackAllowed: true,
    })
  })

  it('rejects unsupported or malformed checkpoint input at runtime', () => {
    const unsupportedSchema = input({
      authoritative: {
        ...input().authoritative,
        schemaVersion: 2,
      },
    }) as unknown as Parameters<typeof evaluateHostFailback>[0]
    expect(evaluateHostFailback(unsupportedSchema)).toMatchObject({
      state: 'blocked',
      reason: 'invalid-checkpoint',
      failbackAllowed: false,
    })

    const invalidSequence = input({
      returning: {
        ...input().returning,
        lastSequence: -1,
      },
    }) as unknown as Parameters<typeof evaluateHostFailback>[0]
    expect(evaluateHostFailback(invalidSequence)).toMatchObject({
      state: 'blocked',
      reason: 'invalid-checkpoint',
      failbackAllowed: false,
    })
  })

  it('requires Mini to hold the active failover lease', () => {
    const mac = claimHostLease(
      EMPTY_HOST_CONTROL_STATE,
      'mac-studio',
      t0,
      60_000,
    )
    expect(evaluateHostFailback(input({ control: mac }))).toMatchObject({
      state: 'blocked',
      reason: 'mini-not-active-holder',
      failbackAllowed: false,
    })
  })

  it('performs one controlled Mini release then Mac epoch claim', () => {
    const next = completeControlledHostFailback({
      ...input(),
      expectedMiniEpoch: 2,
      requestedTtlMs: 30_000,
    })
    expect(next.lease).toMatchObject({
      holderId: 'mac-studio',
      epoch: 3,
    })
    expect(next.lastEpoch).toBe(3)
    expect(() =>
      assertHostWriteAuthority(next, 'mini', 2, t0 + 20_001),
    ).toThrow(HostWriteFencedError)
  })

  it('does not release Mini when readiness or epoch checks fail', () => {
    expect(() =>
      completeControlledHostFailback({
        ...input({ pendingSyncCount: 1 }),
        expectedMiniEpoch: 2,
        requestedTtlMs: 30_000,
      }),
    ).toThrow('Host failback is not ready: pending-sync')
    expect(() =>
      completeControlledHostFailback({
        ...input(),
        expectedMiniEpoch: 1,
        requestedTtlMs: 30_000,
      }),
    ).toThrow('Cannot release a foreign host lease')
  })
})
