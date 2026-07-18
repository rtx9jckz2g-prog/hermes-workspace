import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from './company-board-paths'
import { CompanyHostControlStore } from './company-host-control-store'
import {
  CompanyReplicaTransportBusyError,
  CompanyReplicaTransportError,
  captureCompanyReplicaTransportSnapshot,
  createCompanyReplicaTransportSnapshot,
  persistCompanyReplicaTransportSnapshot,
  pullCompanyReplicaTransportSnapshot,
  readCompanyReplicaTransportSnapshot,
  validateCompanyReplicaTransportSnapshot,
} from './company-event-replica-transport'
import { canonicalJson, signCompanyEvent } from './company-event-spool'
import { writerCommitJournalPath } from './company-event-writer-commit'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'
import type { CompanyEventSequenceState } from './company-event-sequence-state'
import type {
  CompanyReplicaTransportFileOps,
  CompanyReplicaTransportSnapshot,
} from './company-event-replica-transport'

const NOW = 100_000
const AT = new Date(NOW).toISOString()

function event(
  sequence: number,
  hostEpoch = 1,
  idPrefix = 'mac-studio',
): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    companyId: 'minisoft-ai',
    eventId: `${idPrefix}:${hostEpoch}:${sequence}`,
    sequence,
    hostEpoch,
    actorId: 'mac-studio',
    teamId: 'mac-studio',
    nodeId: 'mac-studio',
    taskId: null,
    runId: 'HOST-005',
    occurredAt: new Date(NOW + sequence).toISOString(),
    eventType: 'worker.heartbeat',
    payload: {
      workerId: 'mac-studio',
      status: 'working',
      lastSeen: new Date(NOW + sequence).toISOString(),
    },
  })
}

function sequenceState(
  events: Array<CompanyEventEnvelopeV1>,
): CompanyEventSequenceState {
  const sourceIntents: CompanyEventSequenceState['sourceIntents'] = {}
  events.forEach((item, index) => {
    sourceIntents[`intent-${index + 1}`] = {
      checksum: String(index + 1).repeat(64),
      event: structuredClone(item),
    }
  })
  const last = events.at(-1)
  return {
    schemaVersion: 1,
    lastSequence: last?.sequence ?? 0,
    lastHostEpoch: last?.hostEpoch ?? 0,
    sourceIntents,
  }
}

function sourceFixture(events: Array<CompanyEventEnvelopeV1>) {
  const root = mkdtempSync(join(tmpdir(), 'company-replica-source-'))
  const paths = getCompanyBoardPaths(root)
  mkdirSync(paths.root, { recursive: true, mode: 0o700 })
  writeFileSync(
    paths.eventHistory,
    events.length
      ? `${events.map((item) => canonicalJson(item as never)).join('\n')}\n`
      : '',
    { mode: 0o600 },
  )
  writeFileSync(
    paths.sequenceState,
    `${JSON.stringify(sequenceState(events), null, 2)}\n`,
    { mode: 0o600 },
  )
  const hostStore = new CompanyHostControlStore(paths.hostControl)
  hostStore.claim('mac-studio', NOW, 300_000)
  return { root, paths, hostStore }
}

function snapshot(events: Array<CompanyEventEnvelopeV1>) {
  const source = sourceFixture(events)
  return captureCompanyReplicaTransportSnapshot(
    source.root,
    source.hostStore,
    'mac-studio',
    1,
    NOW,
  )
}

function snapshotAt(
  hostId: 'mini' | 'mac-studio',
  epoch: number,
  generatedMs: number,
  events: Array<CompanyEventEnvelopeV1>,
) {
  const issuedAt = new Date(generatedMs - 1_000).toISOString()
  return createCompanyReplicaTransportSnapshot(
    {
      schemaVersion: 1,
      holderId: hostId,
      epoch,
      issuedAt,
      lastRenewedAt: issuedAt,
      expiresAt: new Date(generatedMs + 60_000).toISOString(),
    },
    events,
    sequenceState(events),
    new Date(generatedMs).toISOString(),
    generatedMs,
  )
}

describe('Company replica transport snapshot', () => {
  it('captures one checksummed history + source-intent envelope under authority', () => {
    const events = [event(1), event(2)]
    const source = sourceFixture(events)
    const beforeHistory = readFileSync(source.paths.eventHistory, 'utf8')
    const beforeSequence = readFileSync(source.paths.sequenceState, 'utf8')

    const result = captureCompanyReplicaTransportSnapshot(
      source.root,
      source.hostStore,
      'mac-studio',
      1,
      NOW,
    )

    expect(result).toMatchObject({
      schemaVersion: 2,
      kind: 'company-event-replica-snapshot',
      sourceLease: { hostId: 'mac-studio', epoch: 1 },
      checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(result.events).toEqual(events)
    expect(result.sequenceState).toEqual(sequenceState(events))
    expect(readFileSync(source.paths.eventHistory, 'utf8')).toBe(beforeHistory)
    expect(readFileSync(source.paths.sequenceState, 'utf8')).toBe(beforeSequence)
  })

  it('rejects tampering, unknown fields and source-intent divergence', () => {
    const valid = snapshot([event(1)])
    const checksumTamper = structuredClone(valid)
    checksumTamper.events[0].payload = {
      workerId: 'mac-studio',
      status: 'offline',
      lastSeen: AT,
    }
    const unknown = { ...valid, sourceIntents: {} }
    const intentDivergence = structuredClone(valid)
    intentDivergence.sequenceState.sourceIntents['intent-1'].event = event(2)

    expect(() =>
      validateCompanyReplicaTransportSnapshot(checksumTamper),
    ).toThrow(CompanyReplicaTransportError)
    expect(() => validateCompanyReplicaTransportSnapshot(unknown)).toThrow(
      'Invalid replica snapshot envelope',
    )
    expect(() =>
      validateCompanyReplicaTransportSnapshot(intentDivergence),
    ).toThrow('Source intent state diverges')
  })

  it('binds full source lease timing and rejects counterfactual generation time', () => {
    const valid = snapshot([event(1)])
    expect(valid.sourceLease).toMatchObject({
      schemaVersion: 1,
      issuedAt: expect.any(String),
      lastRenewedAt: expect.any(String),
      expiresAt: expect.any(String),
    })

    const sourceLease = {
      schemaVersion: 1 as const,
      holderId: 'mac-studio' as const,
      epoch: 1,
      issuedAt: new Date(NOW - 2_000).toISOString(),
      lastRenewedAt: new Date(NOW - 1_000).toISOString(),
      expiresAt: new Date(NOW + 60_000).toISOString(),
    }
    expect(() =>
      createCompanyReplicaTransportSnapshot(
        sourceLease,
        [event(1)],
        sequenceState([event(1)]),
        new Date(NOW).toISOString(),
        NOW - 1,
      ),
    ).toThrow('generation during the active source lease')
    expect(() =>
      createCompanyReplicaTransportSnapshot(
        sourceLease,
        [event(1)],
        sequenceState([event(1)]),
        new Date(NOW - 1_001).toISOString(),
        NOW,
      ),
    ).toThrow('generation during the active source lease')
    expect(() =>
      createCompanyReplicaTransportSnapshot(
        sourceLease,
        [event(1)],
        sequenceState([event(1)]),
        sourceLease.expiresAt,
        NOW,
      ),
    ).toThrow('generation during the active source lease')

    const legacy = { ...valid, schemaVersion: 1 }
    expect(() => validateCompanyReplicaTransportSnapshot(legacy)).toThrow(
      'Invalid replica snapshot header',
    )

    const impossible = structuredClone(valid)
    impossible.sourceLease.lastRenewedAt = impossible.sourceLease.expiresAt
    expect(() =>
      validateCompanyReplicaTransportSnapshot(impossible),
    ).toThrow('not generated during its source lease')
  })

  it('rejects capture during sequence contention or unfinished activation', () => {
    const source = sourceFixture([event(1)])
    mkdirSync(`${source.paths.sequenceState}.lock`, { mode: 0o700 })
    expect(() =>
      captureCompanyReplicaTransportSnapshot(
        source.root,
        source.hostStore,
        'mac-studio',
        1,
        NOW,
      ),
    ).toThrow(CompanyReplicaTransportBusyError)

    const second = sourceFixture([event(1)])
    writeFileSync(
      `${second.paths.sequenceState}.replica-activation.json`,
      '{}',
      { mode: 0o600 },
    )
    expect(() =>
      captureCompanyReplicaTransportSnapshot(
        second.root,
        second.hostStore,
        'mac-studio',
        1,
        NOW,
      ),
    ).toThrow('activation journal')

    const third = sourceFixture([event(1)])
    writeFileSync(writerCommitJournalPath(third.paths.sequenceState), '{}', {
      mode: 0o600,
    })
    expect(() =>
      captureCompanyReplicaTransportSnapshot(
        third.root,
        third.hostStore,
        'mac-studio',
        1,
        NOW,
      ),
    ).toThrow('writer commit journal')
  })
})

describe('Company replica standby persistence', () => {
  it('persists monotonic detached snapshots as one 0600 file', () => {
    const path = join(
      mkdtempSync(join(tmpdir(), 'company-replica-target-')),
      'replica',
      'mac-to-mini.snapshot.json',
    )
    const first = snapshot([event(1)])
    const second = snapshot([event(1), event(2)])
    persistCompanyReplicaTransportSnapshot(path, first)
    const result = persistCompanyReplicaTransportSnapshot(path, second)

    expect(result.events).toHaveLength(2)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    result.events[0].eventId = 'mutated'
    expect(readCompanyReplicaTransportSnapshot(path)?.events[0].eventId).toBe(
      event(1).eventId,
    )
    expect(existsSync(`${path}.lock`)).toBe(false)
  })

  it('fsyncs the parent directory after snapshot rename and lock removal', () => {
    const path = join(
      mkdtempSync(join(tmpdir(), 'company-replica-durability-')),
      'snapshot.json',
    )
    const directories: Array<string> = []
    const fileOps: CompanyReplicaTransportFileOps = {
      writeFile: writeFileSync,
      chmod: chmodSync,
      fsyncFile: () => {},
      fsyncDirectory: (directory) => directories.push(directory),
      rename: renameSync,
    }
    persistCompanyReplicaTransportSnapshot(path, snapshot([event(1)]), fileOps)
    expect(directories).toEqual([dirname(path), dirname(path)])
  })

  it('rejects source epoch and same-epoch generation rollback', () => {
    const path = join(
      mkdtempSync(join(tmpdir(), 'company-replica-target-')),
      'snapshot.json',
    )
    const current = snapshotAt('mac-studio', 2, NOW + 2_000, [event(1)])
    persistCompanyReplicaTransportSnapshot(path, current)
    const before = readFileSync(path)

    expect(() =>
      persistCompanyReplicaTransportSnapshot(
        path,
        snapshotAt('mac-studio', 1, NOW + 3_000, [event(1)]),
      ),
    ).toThrow('rolls back standby authority metadata')
    expect(() =>
      persistCompanyReplicaTransportSnapshot(
        path,
        snapshotAt('mac-studio', 2, NOW + 1_000, [event(1)]),
      ),
    ).toThrow('rolls back standby authority metadata')
    expect(readFileSync(path)).toEqual(before)
  })

  it('preserves prior bytes for divergent history and pre-rename failures', () => {
    const path = join(
      mkdtempSync(join(tmpdir(), 'company-replica-target-')),
      'snapshot.json',
    )
    persistCompanyReplicaTransportSnapshot(path, snapshot([event(1)]))
    const before = readFileSync(path)
    const divergent = snapshot([event(1, 1, 'other'), event(2)])
    expect(() =>
      persistCompanyReplicaTransportSnapshot(path, divergent),
    ).toThrow(CompanyReplicaTransportError)
    expect(readFileSync(path)).toEqual(before)

    const failingOps: CompanyReplicaTransportFileOps = {
      writeFile: writeFileSync,
      chmod: chmodSync,
      fsyncFile: () => {},
      fsyncDirectory: () => {},
      rename: () => {
        throw new Error('simulated rename failure')
      },
    }
    expect(() =>
      persistCompanyReplicaTransportSnapshot(
        path,
        snapshot([event(1), event(2)]),
        failingOps,
      ),
    ).toThrow('simulated rename failure')
    expect(readFileSync(path)).toEqual(before)
    expect(existsSync(`${path}.lock`)).toBe(false)
  })

  it('fails closed under direct lock contention', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-replica-target-'))
    const path = join(root, 'snapshot.json')
    mkdirSync(`${path}.lock`, { mode: 0o700 })
    expect(() =>
      persistCompanyReplicaTransportSnapshot(path, snapshot([event(1)])),
    ).toThrow(CompanyReplicaTransportBusyError)
  })
})

function replicaResponse(
  snapshotValue: CompanyReplicaTransportSnapshot,
  requestId: string,
): Response {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      kind: 'company-event-replica-response',
      requestId,
      snapshot: snapshotValue,
    }),
    {
      status: 200,
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8',
        'x-company-replica-request-id': requestId,
      },
    },
  )
}

describe('Company replica pull client', () => {
  it('authenticates, validates and persists a successful pull', async () => {
    const received = snapshot([event(1), event(2)])
    const destination = join(
      mkdtempSync(join(tmpdir(), 'company-replica-pull-')),
      'snapshot.json',
    )
    const fetchImpl = (_url: string | URL | Request, init?: RequestInit) => {
      expect(init).toMatchObject({
        method: 'GET',
        redirect: 'error',
        headers: {
          authorization: 'Bearer dedicated-key',
          'x-company-replica-client': 'mini',
          'x-company-replica-request-id': 'pull-1',
        },
      })
      return Promise.resolve(replicaResponse(received, 'pull-1'))
    }

    const result = await pullCompanyReplicaTransportSnapshot({
      url: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
      credential: 'dedicated-key',
      clientHostId: 'mini',
      requestId: 'pull-1',
      destinationPath: destination,
      fetchImpl,
    })
    expect(result).toEqual(received)
    expect(readCompanyReplicaTransportSnapshot(destination)).toEqual(received)
  })

  it('rejects missing or mismatched response request binding before persistence', async () => {
    const received = snapshot([event(1)])
    const wrapper = (bodyRequestId: string) =>
      JSON.stringify({
        schemaVersion: 1,
        kind: 'company-event-replica-response',
        requestId: bodyRequestId,
        snapshot: received,
      })
    const cases = [
      new Response(wrapper('pull-bind'), {
        headers: {
          'cache-control': 'no-store',
          'content-type': 'application/json',
        },
      }),
      new Response(wrapper('pull-bind'), {
        headers: {
          'cache-control': 'no-store',
          'content-type': 'application/json',
          'x-company-replica-request-id': 'another-run',
        },
      }),
      new Response(wrapper('another-run'), {
        headers: {
          'cache-control': 'no-store',
          'content-type': 'application/json',
          'x-company-replica-request-id': 'pull-bind',
        },
      }),
    ]
    for (const response of cases) {
      const destination = join(
        mkdtempSync(join(tmpdir(), 'company-replica-binding-')),
        'snapshot.json',
      )
      await expect(
        pullCompanyReplicaTransportSnapshot({
          url: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
          credential: 'dedicated-key',
          clientHostId: 'mini',
          requestId: 'pull-bind',
          destinationPath: destination,
          fetchImpl: () => Promise.resolve(response),
        }),
      ).rejects.toThrow(/headers|request binding/)
      expect(existsSync(destination)).toBe(false)
    }
  })

  it('rejects a valid snapshot from the client host itself', async () => {
    const destination = join(
      mkdtempSync(join(tmpdir(), 'company-replica-pull-')),
      'snapshot.json',
    )
    const selfSource = snapshotAt('mini', 1, NOW, [])
    await expect(
      pullCompanyReplicaTransportSnapshot({
        url: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
        credential: 'dedicated-key',
        clientHostId: 'mini',
        requestId: 'pull-self',
        destinationPath: destination,
        fetchImpl: () =>
          Promise.resolve(replicaResponse(selfSource, 'pull-self')),
      }),
    ).rejects.toThrow('unexpected source host')
    expect(existsSync(destination)).toBe(false)
  })

  it('bounds streamed responses before buffering the complete body', async () => {
    const destination = join(
      mkdtempSync(join(tmpdir(), 'company-replica-pull-')),
      'snapshot.json',
    )
    persistCompanyReplicaTransportSnapshot(destination, snapshot([event(1)]))
    const before = readFileSync(destination)
    let emitted = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted >= 5) {
          controller.close()
          return
        }
        emitted += 1
        controller.enqueue(new Uint8Array(1024 * 1024))
      },
    })
    await expect(
      pullCompanyReplicaTransportSnapshot({
        url: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
        credential: 'dedicated-key',
        clientHostId: 'mini',
        requestId: 'pull-large',
        destinationPath: destination,
        fetchImpl: () =>
          Promise.resolve(
            new Response(body, {
              headers: {
                'cache-control': 'no-store',
                'content-type': 'application/json',
                'x-company-replica-request-id': 'pull-large',
              },
            }),
          ),
      }),
    ).rejects.toThrow('exceeds size limit')
    expect(readFileSync(destination)).toEqual(before)
  })

  it('aborts stalled pulls at the configured timeout', async () => {
    const destination = join(
      mkdtempSync(join(tmpdir(), 'company-replica-pull-')),
      'snapshot.json',
    )
    await expect(
      pullCompanyReplicaTransportSnapshot({
        url: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
        credential: 'dedicated-key',
        clientHostId: 'mini',
        requestId: 'pull-timeout',
        destinationPath: destination,
        timeoutMs: 100,
        fetchImpl: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'))
            })
          }),
      }),
    ).rejects.toThrow('endpoint unavailable')
    expect(existsSync(destination)).toBe(false)
  })

  it('keeps the prior snapshot when the endpoint is unavailable or invalid', async () => {
    const destination = join(
      mkdtempSync(join(tmpdir(), 'company-replica-pull-')),
      'snapshot.json',
    )
    persistCompanyReplicaTransportSnapshot(destination, snapshot([event(1)]))
    const before = readFileSync(destination)

    await expect(
      pullCompanyReplicaTransportSnapshot({
        url: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
        credential: 'dedicated-key',
        clientHostId: 'mini',
        requestId: 'pull-2',
        destinationPath: destination,
        fetchImpl: () => Promise.reject(new Error('partition')),
      }),
    ).rejects.toThrow('endpoint unavailable')
    expect(readFileSync(destination)).toEqual(before)

    await expect(
      pullCompanyReplicaTransportSnapshot({
        url: 'http://100.64.34.12:3190/api/company-board-replica/v1/snapshot',
        credential: 'dedicated-key',
        clientHostId: 'mini',
        requestId: 'pull-3',
        destinationPath: destination,
        fetchImpl: () =>
          Promise.resolve(
            new Response('{broken', {
              status: 200,
              headers: {
                'cache-control': 'no-store',
                'content-type': 'application/json',
                'x-company-replica-request-id': 'pull-3',
              },
            }),
          ),
      }),
    ).rejects.toThrow('not valid JSON')
    expect(readFileSync(destination)).toEqual(before)
  })
})
