import { describe, expect, it } from 'vitest'
import { signCompanyEvent } from './company-event-spool'
import { createCompanyReplicaTransportSnapshot } from './company-event-replica-transport'
import { planCompanyFailoverSimulation } from './company-failover-simulation'
import {
  createCompanyWitnessFailoverReceipt,
  verifyCompanyWitnessFailoverReceipt,
} from './company-witness-failover-receipt'
import type {
  BoardHostControlState,
  BoardHostLease,
} from '../lib/company-host-lease'

const KEY = 'host007-witness-test-key'
const ISSUED = 10_000
const GENERATED = 90_000
const EXPIRES = 100_000
const OBSERVED = 101_000
const NOW = 102_000

function lease(
  epoch = 7,
  holderId: 'mini' | 'mac-studio' = 'mac-studio',
  expiresAt = EXPIRES,
): BoardHostLease {
  return {
    schemaVersion: 1,
    holderId,
    epoch,
    issuedAt: new Date(ISSUED).toISOString(),
    lastRenewedAt: new Date(80_000).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
  }
}

function control(source: BoardHostLease | null = lease()): BoardHostControlState {
  return { schemaVersion: 1, lastEpoch: source?.epoch ?? 7, lease: source }
}

function event(epoch = 7) {
  return signCompanyEvent({
    schemaVersion: 1,
    companyId: 'minisoft-ai',
    eventId: `mac-studio:${epoch}:1`,
    sequence: 1,
    hostEpoch: epoch,
    actorId: 'mac-studio',
    teamId: 'mac-studio',
    nodeId: 'mac-studio',
    taskId: null,
    runId: 'HOST-007',
    occurredAt: new Date(GENERATED).toISOString(),
    eventType: 'worker.heartbeat',
    payload: {
      workerId: 'mac-studio',
      status: 'working',
      lastSeen: new Date(GENERATED).toISOString(),
    },
  })
}

function snapshot(source = lease(), generatedAt = GENERATED) {
  const signed = event(source.epoch)
  return createCompanyReplicaTransportSnapshot(
    source,
    [signed],
    {
      schemaVersion: 1,
      lastSequence: 1,
      lastHostEpoch: source.epoch,
      sourceIntents: {},
    },
    new Date(generatedAt).toISOString(),
    generatedAt,
  )
}

function trustedWitness(
  state = control(),
  options: { requestId?: string; observedAt?: number; expectedEpoch?: number } = {},
) {
  const receipt = createCompanyWitnessFailoverReceipt({
    requestId: options.requestId ?? 'host007-simulation-1',
    candidateHostId: 'mini',
    expectedEpoch: options.expectedEpoch ?? state.lastEpoch,
    observedAt: new Date(options.observedAt ?? OBSERVED).toISOString(),
    control: state,
    credential: KEY,
  })
  const trusted = verifyCompanyWitnessFailoverReceipt(receipt, KEY)
  if (!trusted) throw new Error('fixture receipt verification failed')
  return trusted
}

function input() {
  const state = control()
  return {
    schemaVersion: 1,
    requestId: 'host007-simulation-1',
    candidateHostId: 'mini',
    nowMs: NOW,
    requestedTtlMs: 30_000,
    maxWitnessAgeMs: 5_000,
    maxSnapshotAgeMs: 20_000,
    localControl: structuredClone(state),
    witness: trustedWitness(state),
    snapshot: snapshot(),
  }
}

describe('simulation-only Company failover planner', () => {
  it('returns only a non-authoritative proposal and never mutates inputs', () => {
    const value = input()
    const before = JSON.stringify(value)
    const first = planCompanyFailoverSimulation(value)
    const second = planCompanyFailoverSimulation(value)
    expect(first).toEqual(second)
    expect(first).toEqual({
      schemaVersion: 1,
      state: 'proposed',
      reason: 'simulation-only-proposal',
      requestId: value.requestId,
      candidateHostId: 'mini',
      sourceHostId: 'mac-studio',
      observedEpoch: 7,
      proposedLease: {
        holderId: 'mini',
        epoch: 8,
        issuedAt: new Date(NOW).toISOString(),
        expiresAt: new Date(NOW + 30_000).toISOString(),
        authoritative: false,
      },
      targetLastSequence: 1,
      targetLastEventChecksum: value.snapshot.events[0]?.checksum,
      sourceSnapshotChecksum: value.snapshot.checksum,
      simulated: true,
      leaseIssued: false,
      activationApplied: false,
      writeEnabled: false,
      sequenceIssued: false,
      humanApprovalRequired: true,
      productionActionAllowed: false,
      automaticFailoverEnabled: false,
      remoteDispatchEnabled: false,
    })
    expect(JSON.stringify(value)).toBe(before)
  })

  it('blocks a caller-crafted boolean witness that never passed verification', () => {
    const value = input() as unknown as Record<string, unknown>
    value.witness = {
      ...structuredClone(value.witness as object),
      authenticated: true,
    }
    expect(planCompanyFailoverSimulation(value)).toMatchObject({
      state: 'blocked',
      reason: 'untrusted-witness',
      proposedLease: null,
      productionActionAllowed: false,
    })
  })

  it('blocks a cloned trusted receipt because trust is opaque and non-transferable', () => {
    const value = input() as unknown as Record<string, unknown>
    value.witness = structuredClone(value.witness)
    expect(planCompanyFailoverSimulation(value)).toMatchObject({
      reason: 'untrusted-witness',
    })
  })

  it('blocks while the Mac lease is active', () => {
    const value = input()
    value.nowMs = 99_000
    value.witness = trustedWitness(control(), { observedAt: 99_000 })
    expect(planCompanyFailoverSimulation(value)).toMatchObject({
      state: 'blocked',
      reason: 'source-lease-active',
    })
  })

  it.each([
    [110_000, OBSERVED, 'witness-stale'],
    [100_000, OBSERVED, 'witness-stale'],
  ])('blocks stale/future witness evidence', (nowMs, observedAt, reason) => {
    const value = input()
    value.nowMs = nowMs
    value.witness = trustedWitness(control(), { observedAt })
    expect(planCompanyFailoverSimulation(value)).toMatchObject({ reason })
  })

  it('requires request binding and exact local/witness control equality', () => {
    const request = input()
    request.witness = trustedWitness(control(), { requestId: 'different-request' })
    expect(planCompanyFailoverSimulation(request)).toMatchObject({
      reason: 'witness-request-mismatch',
    })

    const diverged = input()
    diverged.localControl = control(lease(6))
    expect(planCompanyFailoverSimulation(diverged)).toMatchObject({
      reason: 'control-diverged',
    })
  })

  it('requires an expired final Mac lease', () => {
    const missingState = control(null)
    const missing = input()
    missing.localControl = structuredClone(missingState)
    missing.witness = trustedWitness(missingState)
    expect(planCompanyFailoverSimulation(missing)).toMatchObject({
      reason: 'source-lease-missing',
    })

    const miniState = control(lease(7, 'mini'))
    const wrong = input()
    wrong.localControl = structuredClone(miniState)
    wrong.witness = trustedWitness(miniState)
    expect(planCompanyFailoverSimulation(wrong)).toMatchObject({
      reason: 'source-lease-invalid',
    })
  })

  it('rejects unknown input fields and malformed freshness/TTL bounds', () => {
    expect(
      planCompanyFailoverSimulation({ ...input(), writeEnabled: true }),
    ).toMatchObject({ reason: 'invalid-input' })
    for (const [field, value] of [
      ['requestedTtlMs', 4_999],
      ['requestedTtlMs', 300_001],
      ['maxWitnessAgeMs', 60_001],
      ['maxSnapshotAgeMs', 300_001],
    ] as const) {
      const candidate = { ...input(), [field]: value }
      expect(planCompanyFailoverSimulation(candidate)).toMatchObject({
        reason: 'invalid-input',
      })
    }
  })

  it('rejects invalid snapshots without exposing unvalidated metadata', () => {
    const value = input() as unknown as Record<string, unknown>
    const invalid = structuredClone(value.snapshot as object) as Record<string, unknown>
    invalid.checksum = '0'.repeat(64)
    value.snapshot = invalid
    expect(planCompanyFailoverSimulation(value)).toMatchObject({
      reason: 'snapshot-invalid',
      targetLastSequence: null,
      sourceSnapshotChecksum: null,
    })
  })

  it('requires Mac source, exact final epoch and full lease generation', () => {
    const wrongSource = input()
    wrongSource.snapshot = snapshot(lease(7, 'mini'))
    expect(planCompanyFailoverSimulation(wrongSource)).toMatchObject({
      reason: 'snapshot-wrong-source',
    })

    const wrongEpoch = input()
    wrongEpoch.snapshot = snapshot(lease(6))
    expect(planCompanyFailoverSimulation(wrongEpoch)).toMatchObject({
      reason: 'snapshot-epoch-mismatch',
    })

    const changedLease = lease()
    changedLease.lastRenewedAt = new Date(81_000).toISOString()
    const wrongLease = input()
    wrongLease.snapshot = snapshot(changedLease)
    expect(planCompanyFailoverSimulation(wrongLease)).toMatchObject({
      reason: 'snapshot-lease-mismatch',
    })
  })

  it('blocks stale snapshots and unsafe integer epochs', () => {
    const stale = input()
    stale.maxSnapshotAgeMs = 10_000
    expect(planCompanyFailoverSimulation(stale)).toMatchObject({
      reason: 'snapshot-stale',
    })

    const maximum = Number.MAX_SAFE_INTEGER
    const state = control(lease(maximum))
    const exhausted = input()
    exhausted.localControl = structuredClone(state)
    exhausted.witness = trustedWitness(state)
    exhausted.snapshot = snapshot(state.lease!)
    expect(planCompanyFailoverSimulation(exhausted)).toMatchObject({
      reason: 'epoch-exhausted',
      proposedLease: null,
    })
  })

  it('fails closed when the proposed lease expiry exceeds the JS Date range', () => {
    const value = input()
    value.nowMs = 8_640_000_000_000_000 - 1_000
    value.requestedTtlMs = 5_000
    expect(() => planCompanyFailoverSimulation(value)).not.toThrow()
    expect(planCompanyFailoverSimulation(value)).toMatchObject({
      state: 'blocked',
      reason: 'invalid-input',
      proposedLease: null,
      productionActionAllowed: false,
    })
  })

  it('accepts exact freshness and TTL boundaries without taking action', () => {
    for (const ttl of [5_000, 300_000]) {
      const value = input()
      value.requestedTtlMs = ttl
      value.maxWitnessAgeMs = NOW - OBSERVED
      value.maxSnapshotAgeMs = NOW - GENERATED
      expect(planCompanyFailoverSimulation(value)).toMatchObject({
        state: 'proposed',
        leaseIssued: false,
        activationApplied: false,
        productionActionAllowed: false,
      })
    }
  })
})
