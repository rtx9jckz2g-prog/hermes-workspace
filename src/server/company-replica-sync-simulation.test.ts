import { describe, expect, it } from 'vitest'
import {
  expectedCompanyReplicaSourceHost,
  planCompanyReplicaSyncSimulation,
  recordCompanyReplicaSyncSimulationOutcome,
} from './company-replica-sync-simulation'
import type { CompanyReplicaSyncSimulationState } from './company-replica-sync-simulation'

const CHECKSUM = 'a'.repeat(64)

function input() {
  return {
    schemaVersion: 1,
    enabled: true,
    clientHostId: 'mini',
    requestId: 'host008-tick-1',
    sourceUrl: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
    destinationPath: '/tmp/host008/company-event-replica-standby.json',
    nowMs: 10_000,
    intervalMs: 5_000,
    maxBackoffMs: 60_000,
    timeoutMs: 5_000,
    state: {
      schemaVersion: 1,
      lastAttemptAtMs: 5_000,
      lastSuccessAtMs: 5_000,
      nextAttemptAtMs: 10_000,
      consecutiveFailures: 0,
      lastSnapshotChecksum: CHECKSUM,
      lastSourceEpoch: 7,
      lastSequence: 42,
    } as CompanyReplicaSyncSimulationState,
  }
}

function expectNoActions(result: ReturnType<typeof planCompanyReplicaSyncSimulation>) {
  expect(result).toMatchObject({
    simulated: true,
    credentialIncluded: false,
    credentialRequired: true,
    networkRequestMade: false,
    snapshotPersisted: false,
    liveStateChanged: false,
    activationApplied: false,
    leaseIssued: false,
    writeEnabled: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
    productionActionAllowed: false,
    humanApprovalRequired: true,
  })
}

function expectNoTransitionActions(
  result: ReturnType<typeof recordCompanyReplicaSyncSimulationOutcome>,
) {
  expect(result).toMatchObject({
    simulated: true,
    credentialIncluded: false,
    credentialRequired: true,
    statePersisted: false,
    networkRequestMade: false,
    snapshotPersisted: false,
    liveStateChanged: false,
    activationApplied: false,
    leaseIssued: false,
    writeEnabled: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
    productionActionAllowed: false,
    humanApprovalRequired: true,
  })
}

describe('Company replica sync simulation planner', () => {
  it('proposes one dry-run pull without credentials, network or mutation', () => {
    const value = input()
    const before = JSON.stringify(value)
    const first = planCompanyReplicaSyncSimulation(value)
    const second = planCompanyReplicaSyncSimulation(value)
    expect(first).toEqual(second)
    expect(first).toEqual({
      schemaVersion: 1,
      state: 'proposed',
      reason: 'dry-run-pull-proposal',
      requestId: 'host008-tick-1',
      clientHostId: 'mini',
      expectedSourceHostId: 'mac-studio',
      sourceUrl: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
      destinationPath: '/tmp/host008/company-event-replica-standby.json',
      dueAtMs: 10_000,
      proposedAtMs: 10_000,
      timeoutMs: 5_000,
      observedSourceEpoch: 7,
      observedSequence: 42,
      observedSnapshotChecksum: CHECKSUM,
      simulated: true,
      credentialIncluded: false,
      credentialRequired: true,
      networkRequestMade: false,
      snapshotPersisted: false,
      liveStateChanged: false,
      activationApplied: false,
      leaseIssued: false,
      writeEnabled: false,
      automaticFailoverEnabled: false,
      remoteDispatchEnabled: false,
      productionActionAllowed: false,
      humanApprovalRequired: true,
    })
    expect(JSON.stringify(value)).toBe(before)
    expect('credential' in first).toBe(false)
  })

  it('stays idle when disabled or not due', () => {
    const disabled = input()
    disabled.enabled = false
    const notDue = input()
    notDue.nowMs = 9_999
    expect(planCompanyReplicaSyncSimulation(disabled)).toMatchObject({
      state: 'idle',
      reason: 'disabled',
      proposedAtMs: null,
    })
    expect(planCompanyReplicaSyncSimulation(notDue)).toMatchObject({
      state: 'idle',
      reason: 'not-due',
      dueAtMs: 10_000,
      proposedAtMs: null,
    })
  })

  it.each([
    'http://127.0.0.1:3190/api/company-board-replica/v1/snapshot',
    'http://localhost:3190/api/company-board-replica/v1/snapshot',
    'http://[::1]:3190/api/company-board-replica/v1/snapshot',
    'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
  ])('accepts only loopback fixtures or the pinned production endpoint %s', (sourceUrl) => {
    const value = input()
    value.sourceUrl = sourceUrl
    expect(planCompanyReplicaSyncSimulation(value).state).toBe('proposed')
  })

  it.each([
    'http://0.0.0.0:3190/api/company-board-replica/v1/snapshot',
    'http://192.168.1.2:3190/api/company-board-replica/v1/snapshot',
    'http://100.128.0.1:3190/api/company-board-replica/v1/snapshot',
    'https://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
    'https://wrong-host.tail1deb81.ts.net:3190/api/company-board-replica/v1/snapshot',
    'http://example.com/api/company-board-replica/v1/snapshot',
    'ftp://100.64.1.1/api/company-board-replica/v1/snapshot',
    'http://user:secret@100.64.1.1/api/company-board-replica/v1/snapshot',
    'http://100.64.1.1/api/company-board-replica/v1/snapshot?token=secret',
    'http://100.64.1.1/health',
  ])('rejects unsafe endpoint %s', (sourceUrl) => {
    const value = input()
    value.sourceUrl = sourceUrl
    const result = planCompanyReplicaSyncSimulation(value)
    expect(result).toMatchObject({ state: 'blocked', reason: 'invalid-input' })
    expectNoActions(result)
  })

  it.each([
    '/tmp/events.jsonl',
    '/tmp/event-sequence.json',
    '/tmp/company-host-control.json',
    'relative/company-event-replica-standby.json',
    '/tmp/company-event-replica-standby.json/child',
  ])('rejects non-isolated destination %s', (destinationPath) => {
    const value = input()
    value.destinationPath = destinationPath
    expect(planCompanyReplicaSyncSimulation(value)).toMatchObject({
      state: 'blocked',
      reason: 'invalid-input',
    })
  })

  it('rejects malformed or impossible state transitions', () => {
    const cases = [
      { lastAttemptAtMs: null, lastSuccessAtMs: 5_000 },
      { lastAttemptAtMs: null, consecutiveFailures: 1 },
      { lastAttemptAtMs: 5_000, lastSuccessAtMs: null, consecutiveFailures: 0 },
      { lastAttemptAtMs: 5_000, lastSuccessAtMs: 5_000, consecutiveFailures: 1 },
      { lastAttemptAtMs: 5_000, lastSuccessAtMs: 5_001, consecutiveFailures: 1 },
      { lastAttemptAtMs: 5_000, nextAttemptAtMs: 4_999 },
      { lastAttemptAtMs: 5_000, lastSuccessAtMs: 5_001 },
      { lastSnapshotChecksum: null, lastSourceEpoch: 7 },
      { lastSnapshotChecksum: CHECKSUM, lastSourceEpoch: null },
      { lastSnapshotChecksum: CHECKSUM, lastSequence: null },
      { lastSourceEpoch: 0 },
    ]
    for (const patch of cases) {
      const value = input()
      Object.assign(value.state, patch)
      expect(planCompanyReplicaSyncSimulation(value)).toMatchObject({
        state: 'blocked',
        reason: 'invalid-input',
      })
    }
  })

  it('rejects clock rollback even when synchronization is disabled', () => {
    const value = input()
    value.enabled = false
    value.nowMs = 4_999
    expect(planCompanyReplicaSyncSimulation(value)).toMatchObject({
      state: 'blocked',
      reason: 'invalid-input',
    })
  })

  it('accepts a clean first-run state', () => {
    const value = input()
    value.state = {
      schemaVersion: 1,
      lastAttemptAtMs: null,
      lastSuccessAtMs: null,
      nextAttemptAtMs: 0,
      consecutiveFailures: 0,
      lastSnapshotChecksum: null,
      lastSourceEpoch: null,
      lastSequence: null,
    }
    expect(planCompanyReplicaSyncSimulation(value)).toMatchObject({
      state: 'proposed',
      observedSourceEpoch: null,
      observedSequence: null,
      observedSnapshotChecksum: null,
    })
  })

  it('rejects unknown fields and wrong client identity', () => {
    expect(
      planCompanyReplicaSyncSimulation({ ...input(), credential: 'must-not-enter-plan' }),
    ).toMatchObject({ state: 'blocked', reason: 'invalid-input' })
    const wrongClient = input()
    wrongClient.clientHostId = 'mac-studio'
    expect(planCompanyReplicaSyncSimulation(wrongClient)).toMatchObject({
      state: 'blocked',
      reason: 'invalid-input',
    })
  })

  it.each([
    { nowMs: -1 },
    { nowMs: 8_640_000_000_000_001 },
    { intervalMs: 999 },
    { intervalMs: 300_001 },
    { maxBackoffMs: 4_999 },
    { maxBackoffMs: 3_600_001 },
    { timeoutMs: 99 },
    { timeoutMs: 60_001 },
  ])('rejects unsafe timing configuration %#', (patch) => {
    const value = input()
    Object.assign(value, patch)
    expect(planCompanyReplicaSyncSimulation(value)).toMatchObject({
      state: 'blocked',
      reason: 'invalid-input',
    })
  })

  it('records successful dry-run outcome metadata without persisting it', () => {
    const value = input()
    const result = recordCompanyReplicaSyncSimulationOutcome({
      schemaVersion: 1,
      nowMs: 10_000,
      intervalMs: 5_000,
      maxBackoffMs: 60_000,
      outcome: 'success',
      previousState: value.state,
      snapshot: {
        checksum: 'b'.repeat(64),
        sourceEpoch: 8,
        lastSequence: 50,
      },
    })
    expectNoTransitionActions(result)
    expect(result).toMatchObject({
      state: 'recorded',
      reason: 'success-recorded',
      simulated: true,
      statePersisted: false,
      networkRequestMade: false,
      snapshotPersisted: false,
      productionActionAllowed: false,
      nextState: {
        lastAttemptAtMs: 10_000,
        lastSuccessAtMs: 10_000,
        nextAttemptAtMs: 15_000,
        consecutiveFailures: 0,
        lastSnapshotChecksum: 'b'.repeat(64),
        lastSourceEpoch: 8,
        lastSequence: 50,
      },
    })
  })

  it('computes bounded exponential failure backoff without losing the last success', () => {
    let state = input().state
    const expectedDelays = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]
    expectedDelays.forEach((delay, index) => {
      const nowMs = 10_000 + index * 100_000
      const result = recordCompanyReplicaSyncSimulationOutcome({
        schemaVersion: 1,
        nowMs,
        intervalMs: 5_000,
        maxBackoffMs: 60_000,
        outcome: 'failure',
        previousState: state,
        snapshot: null,
      })
      expectNoTransitionActions(result)
      expect(result).toMatchObject({
        state: 'recorded',
        reason: 'failure-recorded',
        nextState: {
          lastAttemptAtMs: nowMs,
          lastSuccessAtMs: 5_000,
          nextAttemptAtMs: nowMs + delay,
          consecutiveFailures: index + 1,
          lastSnapshotChecksum: CHECKSUM,
        },
      })
      state = result.nextState as CompanyReplicaSyncSimulationState
    })
  })

  it('rejects outcome rollback, malformed metadata and Date overflow', () => {
    const previousState = input().state
    const cases = [
      { nowMs: 4_999, outcome: 'failure', snapshot: null },
      {
        nowMs: 10_000,
        outcome: 'success',
        snapshot: { checksum: 'b'.repeat(64), sourceEpoch: 6, lastSequence: 50 },
      },
      {
        nowMs: 10_000,
        outcome: 'success',
        snapshot: { checksum: 'b'.repeat(64), sourceEpoch: 8, lastSequence: 41 },
      },
      { nowMs: 10_000, outcome: 'success', snapshot: null },
      {
        nowMs: 8_640_000_000_000_000,
        outcome: 'failure',
        snapshot: null,
      },
    ]
    for (const candidate of cases) {
      const result = recordCompanyReplicaSyncSimulationOutcome({
        schemaVersion: 1,
        intervalMs: 5_000,
        maxBackoffMs: 60_000,
        previousState,
        ...candidate,
      })
      expectNoTransitionActions(result)
      expect(result).toMatchObject({
        state: 'blocked',
        reason: 'invalid-outcome',
        nextState: null,
        statePersisted: false,
        productionActionAllowed: false,
      })
    }
  })

  it('maps source identity without side effects', () => {
    expect(expectedCompanyReplicaSourceHost('mini')).toBe('mac-studio')
    expect(expectedCompanyReplicaSourceHost('mac-studio')).toBe('mini')
  })
})
