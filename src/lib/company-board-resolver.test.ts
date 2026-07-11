import { describe, expect, it } from 'vitest'
import {
  InvalidCompanyBoardResolverInputError,
  resolveCompanyBoardRoute,
} from './company-board-resolver'
import type { BoardHostControlState } from './company-host-lease'

const now = Date.parse('2026-07-12T02:00:00.000Z')
const endpoints = [
  { hostId: 'mac-studio' as const, baseUrl: 'http://mac-studio.tailnet:3200/' },
  { hostId: 'mini' as const, baseUrl: 'http://mini.tailnet:3200/' },
]
const healthy = [
  {
    hostId: 'mac-studio' as const,
    reachable: true,
    checkedAt: new Date(now).toISOString(),
  },
  {
    hostId: 'mini' as const,
    reachable: true,
    checkedAt: new Date(now).toISOString(),
  },
]

function control(
  holderId: 'mac-studio' | 'mini',
  epoch: number,
  expiresAt = now + 30_000,
): BoardHostControlState {
  return {
    schemaVersion: 1,
    lastEpoch: epoch,
    lease: {
      schemaVersion: 1,
      holderId,
      epoch,
      issuedAt: new Date(now - 1_000).toISOString(),
      lastRenewedAt: new Date(now - 1_000).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
    },
  }
}

describe('Company Board logical resolver', () => {
  it('routes reads and writes to healthy Mac while Mac owns the lease', () => {
    const route = resolveCompanyBoardRoute(
      control('mac-studio', 4),
      endpoints,
      healthy,
      now,
    )
    expect(route.readCandidates.map((item) => item.hostId)).toEqual([
      'mac-studio',
      'mini',
    ])
    expect(route.writeTarget).toMatchObject({
      hostId: 'mac-studio',
      leaseEpoch: 4,
    })
    expect(route.reason).toBe('lease-holder-ready')
  })

  it('routes writes to Mini only after the authoritative lease promotes Mini', () => {
    const route = resolveCompanyBoardRoute(
      control('mini', 5),
      endpoints,
      healthy,
      now,
    )
    expect(route.readCandidates.map((item) => item.hostId)).toEqual([
      'mini',
      'mac-studio',
    ])
    expect(route.writeTarget).toMatchObject({ hostId: 'mini', leaseEpoch: 5 })
  })

  it('fails closed for writes when the lease holder is unreachable', () => {
    const route = resolveCompanyBoardRoute(
      control('mac-studio', 4),
      endpoints,
      healthy.map((item) =>
        item.hostId === 'mac-studio' ? { ...item, reachable: false } : item,
      ),
      now,
    )
    expect(route.readCandidates.map((item) => item.hostId)).toEqual(['mini'])
    expect(route.writeTarget).toBeNull()
    expect(route.reason).toBe('lease-holder-unreachable')
  })

  it('allows read fallback but no writes when the lease is expired', () => {
    const route = resolveCompanyBoardRoute(
      control('mac-studio', 4, now),
      endpoints,
      healthy,
      now,
    )
    expect(route.readCandidates.map((item) => item.hostId)).toEqual([
      'mac-studio',
      'mini',
    ])
    expect(route.writeTarget).toBeNull()
    expect(route.reason).toBe('no-active-lease')
  })

  it('rejects credential-bearing or duplicated endpoints', () => {
    expect(() =>
      resolveCompanyBoardRoute(
        control('mac-studio', 4),
        [
          {
            hostId: 'mac-studio',
            baseUrl: 'https://user:secret@mac-studio.tailnet/',
          },
        ],
        healthy,
        now,
      ),
    ).toThrow(InvalidCompanyBoardResolverInputError)
    expect(() =>
      resolveCompanyBoardRoute(
        control('mac-studio', 4),
        [endpoints[0], endpoints[0]],
        healthy,
        now,
      ),
    ).toThrow(InvalidCompanyBoardResolverInputError)
  })
})
