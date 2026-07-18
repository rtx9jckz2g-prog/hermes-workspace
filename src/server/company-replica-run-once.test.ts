import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  MINI_REPLICA_SNAPSHOT_RELATIVE_PATH,
  MINI_REPLICA_STATE_RELATIVE_PATH,
  MiniReplicaRunCrashFault,
  readMiniReplicaControllerState,
  runMiniReplicaOnce,
  validateMiniReplicaControllerState,
} from './company-replica-run-once'
import { createCompanyReplicaTransportSnapshot } from './company-event-replica-transport'
import type {
  MiniReplicaLockFileOps,
  MiniReplicaRunOnceInput,
} from './company-replica-run-once'
import type { CompanyReplicaTransportSnapshot } from './company-event-replica-transport'

const NOW = 100_000
const SECRET = 'replica-secret-value'

function snapshot(nowMs = NOW, epoch = 1): CompanyReplicaTransportSnapshot {
  return createCompanyReplicaTransportSnapshot(
    {
      schemaVersion: 1,
      holderId: 'mac-studio',
      epoch,
      issuedAt: new Date(0).toISOString(),
      lastRenewedAt: new Date(50_000).toISOString(),
      expiresAt: new Date(nowMs + 100_000).toISOString(),
    },
    [],
    { schemaVersion: 1, lastSequence: 0, lastHostEpoch: 0, sourceIntents: {} },
    new Date(nowMs).toISOString(),
    nowMs,
  )
}

function response(value: CompanyReplicaTransportSnapshot, requestId: string) {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      kind: 'company-event-replica-response',
      requestId,
      snapshot: value,
    }),
    {
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json',
        'x-company-replica-request-id': requestId,
      },
    },
  )
}

function fixture() {
  return mkdtempSync(join(tmpdir(), 'mini-replica-controller-'))
}

function input(stateDir: string, nowMs = NOW): MiniReplicaRunOnceInput {
  return {
    stateDir,
    enabled: true,
    nowMs,
    intervalMs: 5_000,
    maxBackoffMs: 60_000,
    timeoutMs: 5_000,
    requestId: `run-${nowMs}`,
    credentialProvider: () => SECRET,
    fetchImpl: (_url, _init) =>
      Promise.resolve(response(snapshot(nowMs), `run-${nowMs}`)),
  }
}

function lockFileOps(): MiniReplicaLockFileOps {
  return {
    mkdir: (path) => mkdirSync(path, { mode: 0o700 }),
    writeOwner: (path, content) => {
      writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
    },
    fsync: () => {},
    remove: (path) => rmSync(path, { recursive: true, force: true }),
    fsyncParent: () => {},
  }
}

function expectNoAuthority(result: Awaited<ReturnType<typeof runMiniReplicaOnce>>) {
  expect(result).toMatchObject({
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

describe('Mini authenticated replica run-once controller', () => {
  it('performs one authenticated pull and durably records isolated success', async () => {
    const root = fixture()
    const fetchImpl = vi.fn<typeof fetch>((_url, _init) =>
      Promise.resolve(response(snapshot(), 'run-100000')),
    )
    const result = await runMiniReplicaOnce({ ...input(root), fetchImpl })

    expect(result).toMatchObject({
      state: 'succeeded',
      code: 'success',
      networkRequestMade: true,
      snapshotPersisted: true,
      controllerStatePersisted: true,
      nextAttemptAtMs: 105_000,
    })
    expectNoAuthority(result)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
    )
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: `Bearer ${SECRET}`,
      'x-company-replica-client': 'mini',
      'x-company-replica-request-id': 'run-100000',
    })

    const snapshotPath = join(root, MINI_REPLICA_SNAPSHOT_RELATIVE_PATH)
    const statePath = join(root, MINI_REPLICA_STATE_RELATIVE_PATH)
    expect(existsSync(snapshotPath)).toBe(true)
    expect(statSync(snapshotPath).mode & 0o777).toBe(0o600)
    expect(statSync(statePath).mode & 0o777).toBe(0o600)
    expect(readMiniReplicaControllerState(statePath)).toMatchObject({
      pending: null,
      consecutiveTransientFailures: 0,
      lastSuccessAtMs: NOW,
      lastSnapshot: { sourceHostId: 'mac-studio', sourceEpoch: 1 },
    })
  })

  it('does no filesystem or network work when disabled', async () => {
    const root = fixture()
    const fetchImpl = vi.fn()
    const result = await runMiniReplicaOnce({
      ...input(root),
      enabled: false,
      fetchImpl,
    })
    expect(result).toMatchObject({
      state: 'disabled',
      networkRequestMade: false,
      snapshotPersisted: false,
      controllerStatePersisted: false,
    })
    expectNoAuthority(result)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'company-board'))).toBe(false)
  })

  it('does not pull before the durable next-attempt time', async () => {
    const root = fixture()
    await runMiniReplicaOnce(input(root))
    const fetchImpl = vi.fn()
    const result = await runMiniReplicaOnce({
      ...input(root, 102_000),
      requestId: 'not-due',
      fetchImpl,
    })
    expect(result).toMatchObject({ state: 'not-due', code: 'not-due' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expectNoAuthority(result)
  })

  it('returns busy without mutation or fetch under controller lock contention', async () => {
    const root = fixture()
    const lockPath = join(root, `${MINI_REPLICA_STATE_RELATIVE_PATH}.lock`)
    mkdirSync(lockPath, { recursive: true, mode: 0o700 })
    writeFileSync(join(lockPath, 'owner.json'), '{}', { mode: 0o600 })
    const fetchImpl = vi.fn()
    const result = await runMiniReplicaOnce({ ...input(root), fetchImpl })
    expect(result).toMatchObject({ state: 'busy', code: 'lock-held' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expectNoAuthority(result)
  })

  it('classifies non-EEXIST lock creation failure without fetching', async () => {
    const root = fixture()
    const fetchImpl = vi.fn()
    const ops = lockFileOps()
    ops.mkdir = () => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    }
    const result = await runMiniReplicaOnce({
      ...input(root),
      fetchImpl,
      lockFileOps: ops,
    })
    expect(result).toMatchObject({
      state: 'blocked',
      code: 'storage-integrity-failure',
      networkRequestMade: false,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('classifies owner fsync failure and cleans the uncommitted lock without fetching', async () => {
    const root = fixture()
    const fetchImpl = vi.fn()
    const ops = lockFileOps()
    ops.fsync = () => {
      throw new Error('owner fsync failed')
    }
    const result = await runMiniReplicaOnce({
      ...input(root),
      fetchImpl,
      lockFileOps: ops,
    })
    expect(result).toMatchObject({
      state: 'blocked',
      code: 'storage-integrity-failure',
      networkRequestMade: false,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(existsSync(join(root, `${MINI_REPLICA_STATE_RELATIVE_PATH}.lock`))).toBe(false)
  })

  it('classifies lock removal failure after a bounded pull and does not recover it blindly', async () => {
    const root = fixture()
    const fetchImpl = vi.fn<typeof fetch>((_url, _init) =>
      Promise.resolve(response(snapshot(), 'run-100000')),
    )
    const ops = lockFileOps()
    ops.remove = () => {
      throw new Error('lock removal failed')
    }
    const result = await runMiniReplicaOnce({
      ...input(root),
      fetchImpl,
      lockFileOps: ops,
    })
    expect(result).toMatchObject({
      state: 'blocked',
      code: 'storage-integrity-failure',
      networkRequestMade: true,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(existsSync(join(root, `${MINI_REPLICA_STATE_RELATIVE_PATH}.lock`))).toBe(true)
  })

  it('classifies release parent-fsync failure deterministically', async () => {
    const root = fixture()
    const ops = lockFileOps()
    let calls = 0
    ops.fsyncParent = () => {
      calls += 1
      if (calls === 2) throw new Error('release parent fsync failed')
    }
    const result = await runMiniReplicaOnce({ ...input(root), lockFileOps: ops })
    expect(result).toMatchObject({
      state: 'blocked',
      code: 'storage-integrity-failure',
      networkRequestMade: true,
    })
    expect(calls).toBe(2)
  })

  it('records bounded transient backoff and preserves the last valid snapshot', async () => {
    const root = fixture()
    await runMiniReplicaOnce(input(root))
    const snapshotPath = join(root, MINI_REPLICA_SNAPSHOT_RELATIVE_PATH)
    const before = readFileSync(snapshotPath)

    const first = await runMiniReplicaOnce({
      ...input(root, 105_000),
      fetchImpl: () => Promise.reject(new Error('partition')),
    })
    expect(first).toMatchObject({
      state: 'failed',
      code: 'network-unavailable',
      nextAttemptAtMs: 110_000,
    })
    expect(readFileSync(snapshotPath)).toEqual(before)

    const second = await runMiniReplicaOnce({
      ...input(root, 110_000),
      fetchImpl: () => Promise.reject(new Error('partition')),
    })
    expect(second).toMatchObject({
      state: 'failed',
      code: 'network-unavailable',
      nextAttemptAtMs: 120_000,
    })
    expect(readFileSync(snapshotPath)).toEqual(before)
    expectNoAuthority(second)
  })

  it('permanently blocks request-binding failures and preserves standby bytes', async () => {
    const root = fixture()
    await runMiniReplicaOnce(input(root))
    const snapshotPath = join(root, MINI_REPLICA_SNAPSHOT_RELATIVE_PATH)
    const before = readFileSync(snapshotPath)
    const wrong = response(snapshot(105_000), 'another-run')

    const result = await runMiniReplicaOnce({
      ...input(root, 105_000),
      fetchImpl: () => Promise.resolve(wrong),
    })
    expect(result).toMatchObject({
      state: 'blocked',
      code: 'response-request-id-mismatch',
    })
    expect(readFileSync(snapshotPath)).toEqual(before)
    expect(readMiniReplicaControllerState(
      join(root, MINI_REPLICA_STATE_RELATIVE_PATH),
    )?.blocked?.code).toBe('response-request-id-mismatch')
    expectNoAuthority(result)
  })

  it('recovers an exact snapshot-ready generation without another fetch', async () => {
    const root = fixture()
    await expect(
      runMiniReplicaOnce({
        ...input(root),
        fault: (stage) => {
          if (stage === 'after-snapshot-persist') {
            throw new MiniReplicaRunCrashFault('simulated-process-crash')
          }
        },
      }),
    ).rejects.toThrow(MiniReplicaRunCrashFault)

    const fetchImpl = vi.fn()
    const recovered = await runMiniReplicaOnce({
      ...input(root, 101_000),
      requestId: 'recovery-run',
      fetchImpl,
    })
    expect(recovered).toMatchObject({
      state: 'recovered',
      code: 'recovered-success',
      networkRequestMade: false,
      snapshotPersisted: false,
      controllerStatePersisted: true,
      nextAttemptAtMs: 106_000,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(readMiniReplicaControllerState(
      join(root, MINI_REPLICA_STATE_RELATIVE_PATH),
    )?.pending).toBeNull()
    expectNoAuthority(recovered)
  })

  it('turns a fetching-only crash into one uncertain failure without refetch', async () => {
    const root = fixture()
    await expect(
      runMiniReplicaOnce({
        ...input(root),
        fault: (stage) => {
          if (stage === 'after-fetching-state') {
            throw new MiniReplicaRunCrashFault('simulated-process-crash')
          }
        },
      }),
    ).rejects.toThrow(MiniReplicaRunCrashFault)

    const fetchImpl = vi.fn()
    const recovered = await runMiniReplicaOnce({
      ...input(root, 101_000),
      requestId: 'recover-fetching',
      fetchImpl,
    })
    expect(recovered).toMatchObject({
      state: 'failed',
      code: 'snapshot-persist-uncertain',
      networkRequestMade: false,
      nextAttemptAtMs: 106_000,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expectNoAuthority(recovered)
  })

  it('rejects contradictory or unknown controller state fields', () => {
    const base = {
      schemaVersion: 1,
      controller: 'mini-authenticated-replica-run-once',
      enabled: true,
      endpointId: 'mac-studio-replica-v1',
      nextAttemptAtMs: 0,
      consecutiveTransientFailures: 0,
      lastAttemptAtMs: null,
      lastSuccessAtMs: null,
      lastFailureAtMs: null,
      lastFailureCode: null,
      lastSnapshot: null,
      blocked: null,
      pending: null,
    }
    expect(() => validateMiniReplicaControllerState({ ...base, extra: true })).toThrow(
      'controller-state-invalid',
    )
    expect(() => validateMiniReplicaControllerState({
      ...base,
      lastAttemptAtMs: NOW,
      consecutiveTransientFailures: 1,
      lastFailureCode: null,
    })).toThrow('controller-state-invalid')

    const fetching = {
      schemaVersion: 1,
      phase: 'fetching',
      runId: 'pending-run',
      requestId: 'pending-request',
      endpointId: 'mac-studio-replica-v1',
      startedAtMs: NOW,
      candidate: null,
    }
    expect(() => validateMiniReplicaControllerState({
      ...base,
      pending: fetching,
    })).toThrow('controller-state-invalid')
    expect(() => validateMiniReplicaControllerState({
      ...base,
      lastAttemptAtMs: NOW,
      pending: { ...fetching, startedAtMs: NOW + 1 },
    })).toThrow('controller-state-invalid')
    expect(() => validateMiniReplicaControllerState({
      ...base,
      lastAttemptAtMs: NOW,
      pending: {
        ...fetching,
        phase: 'snapshot-ready',
        candidate: {
          checksum: 'a'.repeat(64),
          sourceHostId: 'mac-studio',
          sourceEpoch: 1,
          lastSequence: 0,
          generatedAt: new Date(NOW).toISOString(),
        },
        startedAtMs: NOW - 1,
      },
    })).toThrow('controller-state-invalid')
  })

  it('rejects a symlinked write surface before network or state mutation', async () => {
    const root = fixture()
    const outside = fixture()
    symlinkSync(outside, join(root, 'company-board'))
    const fetchImpl = vi.fn()
    const result = await runMiniReplicaOnce({ ...input(root), fetchImpl })
    expect(result).toMatchObject({
      state: 'blocked',
      code: 'storage-integrity-failure',
      networkRequestMade: false,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(existsSync(join(outside, 'replica'))).toBe(false)
    expectNoAuthority(result)
  })

  it('does not alter live board files while persisting isolated standby data', async () => {
    const root = fixture()
    const companyDirectory = join(root, 'company-board')
    mkdirSync(companyDirectory, { mode: 0o700 })
    const liveFiles = [
      join(companyDirectory, 'events.jsonl'),
      join(companyDirectory, 'event-sequence.json'),
      join(companyDirectory, 'host-control.json'),
    ]
    for (const path of liveFiles) writeFileSync(path, `live:${path}\n`, { mode: 0o600 })
    const before = liveFiles.map((path) => readFileSync(path))

    const result = await runMiniReplicaOnce(input(root))
    expect(result.state).toBe('succeeded')
    liveFiles.forEach((path, index) => {
      expect(readFileSync(path)).toEqual(before[index])
    })
    expectNoAuthority(result)
  })

  it('never serializes the credential into result, state, snapshot or lock files', async () => {
    const root = fixture()
    const result = await runMiniReplicaOnce(input(root))
    expect(JSON.stringify(result)).not.toContain(SECRET)
    const replicaDir = join(root, 'company-board', 'replica')
    for (const name of [
      'mini-from-mac-studio.snapshot.json',
      'mini-replica-controller-state.json',
    ]) {
      expect(readFileSync(join(replicaDir, name), 'utf8')).not.toContain(SECRET)
    }
  })
})
