import { describe, expect, it } from 'vitest'

import {
  CompanyDispatchClaimConflictError,
  CompanyDispatchClaimFencedError,
  EMPTY_COMPANY_DISPATCH_STATE,
  InvalidCompanyDispatchStateError,
  assertCompanyDispatchFence,
  claimCompanyDispatch,
  expireCompanyDispatch,
  releaseCompanyDispatch,
  renewCompanyDispatch,
  validateCompanyDispatchState,
} from './company-dispatch-lease'
import type {
  ClaimCompanyDispatchInput,
  CompanyDispatchClaimV1,
  CompanyDispatchFence,
  CompanyDispatchStateV1,
} from './company-dispatch-lease'

const NOW = Date.parse('2026-07-18T08:00:00.000Z')

function input(
  overrides: Partial<ClaimCompanyDispatchInput> = {},
): ClaimCompanyDispatchInput {
  return {
    requestId: 'dispatch-request-001',
    taskId: 'TASK-001',
    claimId: 'dispatch-claim-001',
    workerId: 'mac-pm',
    nodeId: 'mac-studio',
    runId: 'run-001',
    nowMs: NOW,
    ttlMs: 30_000,
    ...overrides,
  }
}

function fence(claim: CompanyDispatchClaimV1): CompanyDispatchFence {
  return {
    taskId: claim.taskId,
    claimId: claim.claimId,
    claimEpoch: claim.claimEpoch,
    workerId: claim.workerId,
    nodeId: claim.nodeId,
    runId: claim.runId,
  }
}

function claimed(): {
  state: CompanyDispatchStateV1
  claim: CompanyDispatchClaimV1
} {
  return claimCompanyDispatch(EMPTY_COMPANY_DISPATCH_STATE, input())
}

describe('pure Company dispatch lease fencing model', () => {
  it('creates one bounded active claim without mutating input state', () => {
    const original = structuredClone(EMPTY_COMPANY_DISPATCH_STATE)
    const result = claimed()

    expect(EMPTY_COMPANY_DISPATCH_STATE).toEqual(original)
    expect(result.claim).toMatchObject({
      schemaVersion: 1,
      taskId: 'TASK-001',
      claimEpoch: 1,
      workerId: 'mac-pm',
      nodeId: 'mac-studio',
      status: 'active',
      issuedAt: '2026-07-18T08:00:00.000Z',
      initialExpiresAt: '2026-07-18T08:00:30.000Z',
      renewedAt: '2026-07-18T08:00:00.000Z',
      expiresAt: '2026-07-18T08:00:30.000Z',
    })
    expect(
      assertCompanyDispatchFence(result.state, fence(result.claim), NOW + 1),
    ).toEqual(result.claim)
  })

  it('permits exactly one current claim per task', () => {
    const first = claimed()
    expect(() =>
      claimCompanyDispatch(
        first.state,
        input({
          requestId: 'dispatch-request-002',
          claimId: 'dispatch-claim-002',
          workerId: 'mini',
          nodeId: 'mini',
          runId: 'run-002',
          nowMs: NOW + 1,
        }),
      ),
    ).toThrow(CompanyDispatchClaimConflictError)
  })

  it('replays an exact claim request and conflicts on changed content', () => {
    const first = claimed()
    expect(claimCompanyDispatch(first.state, input())).toEqual(first)

    expect(() =>
      claimCompanyDispatch(first.state, input({ workerId: 'mini' })),
    ).toThrow('request ID was reused with different claim content')
    expect(() =>
      claimCompanyDispatch(first.state, input({ ttlMs: 45_000 })),
    ).toThrow('request ID was reused with different claim content')

    const renewed = renewCompanyDispatch(
      first.state,
      fence(first.claim),
      NOW + 10_000,
      30_000,
    )
    expect(claimCompanyDispatch(renewed.state, input())).toEqual(renewed)
  })

  it('renews only the exact fresh fence while moving expiry forward', () => {
    const first = claimed()
    const renewed = renewCompanyDispatch(
      first.state,
      fence(first.claim),
      NOW + 10_000,
      30_000,
    )
    expect(renewed.claim).toMatchObject({
      claimEpoch: 1,
      renewedAt: '2026-07-18T08:00:10.000Z',
      expiresAt: '2026-07-18T08:00:40.000Z',
    })
    expect(() =>
      renewCompanyDispatch(
        renewed.state,
        { ...fence(renewed.claim), runId: 'stale-run' },
        NOW + 11_000,
        30_000,
      ),
    ).toThrow(CompanyDispatchClaimFencedError)
    expect(() =>
      renewCompanyDispatch(
        renewed.state,
        fence(renewed.claim),
        NOW + 11_000,
        15_000,
      ),
    ).toThrow('renewal must move time and expiry forward')
  })

  it('never renews at or after expiry', () => {
    const first = claimed()
    expect(() =>
      renewCompanyDispatch(
        first.state,
        fence(first.claim),
        Date.parse(first.claim.expiresAt),
        30_000,
      ),
    ).toThrow('Expired dispatch claim cannot renew')
  })

  it('durably expires before reassignment and increments the fencing epoch', () => {
    const first = claimed()
    const expiryMs = Date.parse(first.claim.expiresAt)
    expect(() =>
      claimCompanyDispatch(
        first.state,
        input({
          requestId: 'dispatch-request-002',
          claimId: 'dispatch-claim-002',
          nowMs: expiryMs,
        }),
      ),
    ).toThrow('must be durably expired before reassignment')

    const expired = expireCompanyDispatch(
      first.state,
      fence(first.claim),
      expiryMs,
    )
    expect(expireCompanyDispatch(expired.state, fence(first.claim), expiryMs)).toEqual(
      expired,
    )
    const reassigned = claimCompanyDispatch(
      expired.state,
      input({
        requestId: 'dispatch-request-002',
        claimId: 'dispatch-claim-002',
        workerId: 'mini',
        nodeId: 'mini',
        runId: 'run-002',
        nowMs: expiryMs,
      }),
    )
    expect(reassigned.claim.claimEpoch).toBe(2)
    expect(() =>
      assertCompanyDispatchFence(
        reassigned.state,
        fence(first.claim),
        expiryMs + 1,
      ),
    ).toThrow('superseded')
    expect(
      assertCompanyDispatchFence(
        reassigned.state,
        fence(reassigned.claim),
        expiryMs + 1,
      ),
    ).toEqual(reassigned.claim)
  })

  it('releases idempotently and allows a greater-epoch successor', () => {
    const first = claimed()
    const released = releaseCompanyDispatch(first.state, fence(first.claim))
    expect(releaseCompanyDispatch(released.state, fence(first.claim))).toEqual(
      released,
    )
    const next = claimCompanyDispatch(
      released.state,
      input({
        requestId: 'dispatch-request-002',
        claimId: 'dispatch-claim-002',
        runId: 'run-002',
        nowMs: NOW + 1,
      }),
    )
    expect(next.claim.claimEpoch).toBe(2)
  })

  it('rejects malformed state histories and non-allowlisted fields', () => {
    const first = claimed()
    expect(() =>
      validateCompanyDispatchState({ ...first.state, extra: true }),
    ).toThrow(InvalidCompanyDispatchStateError)
    expect(() =>
      validateCompanyDispatchState({
        schemaVersion: 1,
        claims: [first.claim, { ...first.claim, claimId: 'dispatch-claim-002' }],
      }),
    ).toThrow('Duplicate dispatch request IDs')
    expect(() =>
      validateCompanyDispatchState({
        schemaVersion: 1,
        claims: [
          first.claim,
          {
            ...first.claim,
            requestId: 'dispatch-request-002',
            claimId: 'dispatch-claim-002',
            claimEpoch: 2,
          },
        ],
      }),
    ).toThrow('active dispatch claim cannot have a successor')

    const renewed = renewCompanyDispatch(
      first.state,
      fence(first.claim),
      NOW + 10_000,
      30_000,
    )
    for (const windowMs of [14_999, 60_001]) {
      expect(() =>
        validateCompanyDispatchState({
          schemaVersion: 1,
          claims: [
            {
              ...renewed.claim,
              expiresAt: new Date(NOW + 10_000 + windowMs).toISOString(),
            },
          ],
        }),
      ).toThrow('timestamps are incoherent')
    }
  })

  it('rejects unsafe TTL, node, identifiers, and Date overflow', () => {
    expect(() =>
      claimCompanyDispatch(EMPTY_COMPANY_DISPATCH_STATE, input({ ttlMs: 14_999 })),
    ).toThrow('ttlMs must be between')
    expect(() =>
      claimCompanyDispatch(EMPTY_COMPANY_DISPATCH_STATE, input({ ttlMs: 60_001 })),
    ).toThrow('ttlMs must be between')
    expect(() =>
      claimCompanyDispatch(
        EMPTY_COMPANY_DISPATCH_STATE,
        input({ nodeId: 'ice' as 'mini' }),
      ),
    ).toThrow('nodeId is invalid')
    expect(() =>
      claimCompanyDispatch(
        EMPTY_COMPANY_DISPATCH_STATE,
        input({ taskId: '../escape' }),
      ),
    ).toThrow('taskId is invalid')
    expect(() =>
      claimCompanyDispatch(
        EMPTY_COMPANY_DISPATCH_STATE,
        input({ nowMs: 8_640_000_000_000_000, ttlMs: 15_000 }),
      ),
    ).toThrow('expiry exceeds Date limit')
  })

  it('expires only at Mini-authoritative deadline and fences terminal claims', () => {
    const first = claimed()
    expect(() =>
      expireCompanyDispatch(
        first.state,
        fence(first.claim),
        Date.parse(first.claim.expiresAt) - 1,
      ),
    ).toThrow('has not expired')
    const expired = expireCompanyDispatch(
      first.state,
      fence(first.claim),
      Date.parse(first.claim.expiresAt),
    )
    expect(() =>
      assertCompanyDispatchFence(
        expired.state,
        fence(first.claim),
        Date.parse(first.claim.expiresAt),
      ),
    ).toThrow('inactive or expired')
  })
})
