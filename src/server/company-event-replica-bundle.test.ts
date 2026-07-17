import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { signCompanyEvent } from './company-event-spool'
import {
  CompanyEventReplicaBundleError,
  applyCompanyEventReplicaBundle,
  readCompanyEventReplicaBundle,
} from './company-event-replica-bundle'
import type { CompanyEventReplicaBundleFileOps } from './company-event-replica-bundle'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'

const OBSERVED_AT = new Date(20_000).toISOString()
const REAL_FILE_OPS: CompanyEventReplicaBundleFileOps = {
  writeFile: writeFileSync,
  chmod: chmodSync,
  rename: renameSync,
}

function pathFixture() {
  return join(mkdtempSync(join(tmpdir(), 'company-event-replica-')), 'bundle.json')
}

function event(
  sequence: number,
  hostEpoch: number,
  actorId: 'mac-studio' | 'mini' = hostEpoch === 1 ? 'mac-studio' : 'mini',
): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    companyId: 'minisoft-ai',
    eventId: `${actorId}:${hostEpoch}:${sequence}`,
    sequence,
    hostEpoch,
    actorId,
    teamId: actorId,
    nodeId: actorId,
    taskId: null,
    runId: 'HOST-004D',
    occurredAt: new Date(10_000 + sequence).toISOString(),
    eventType: 'worker.heartbeat',
    payload: {
      workerId: actorId,
      status: 'working',
      lastSeen: new Date(10_000 + sequence).toISOString(),
    },
  })
}

describe('Company event replica bundle', () => {
  it('atomically persists history and sequence metadata in one bundle', () => {
    const path = pathFixture()
    const authoritative = [event(1, 1), event(2, 2)]

    const bundle = applyCompanyEventReplicaBundle(
      path,
      authoritative,
      OBSERVED_AT,
    )

    expect(bundle.sequence).toEqual({ lastSequence: 2, lastHostEpoch: 2 })
    expect(bundle.sourceCheckpoint).toMatchObject({
      hostId: 'mini',
      lastSequence: 2,
      lastEventChecksum: authoritative[1].checksum,
    })
    expect(bundle.replicaCheckpoint).toMatchObject({
      hostId: 'mac-studio',
      lastSequence: 2,
      lastEventChecksum: authoritative[1].checksum,
    })
    expect(readCompanyEventReplicaBundle(path)).toEqual(bundle)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readdirSync(join(path, '..')).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('applies only a verified missing suffix across restarts', () => {
    const path = pathFixture()
    const first = event(1, 1)
    applyCompanyEventReplicaBundle(path, [first], OBSERVED_AT)
    const authoritative = [first, event(2, 2), event(3, 2)]

    const updated = applyCompanyEventReplicaBundle(
      path,
      authoritative,
      new Date(30_000).toISOString(),
    )

    expect(updated.events).toEqual(authoritative)
    expect(updated.sequence).toEqual({ lastSequence: 3, lastHostEpoch: 2 })
  })

  it('keeps bytes unchanged when authoritative history diverges', () => {
    const path = pathFixture()
    const current = [event(1, 1), event(2, 2)]
    applyCompanyEventReplicaBundle(path, current, OBSERVED_AT)
    const before = readFileSync(path, 'utf8')

    expect(() =>
      applyCompanyEventReplicaBundle(
        path,
        [event(1, 1), event(2, 2, 'mac-studio')],
        new Date(30_000).toISOString(),
      ),
    ).toThrow(CompanyEventReplicaBundleError)
    expect(readFileSync(path, 'utf8')).toBe(before)
  })

  it('fails closed for a corrupt existing bundle', () => {
    const path = pathFixture()
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, events: [] }), {
      mode: 0o600,
    })
    const before = readFileSync(path, 'utf8')

    expect(() =>
      applyCompanyEventReplicaBundle(path, [event(1, 1)], OBSERVED_AT),
    ).toThrow(CompanyEventReplicaBundleError)
    expect(readFileSync(path, 'utf8')).toBe(before)
  })

  it('refuses concurrent bundle writers without mutation', () => {
    const path = pathFixture()
    applyCompanyEventReplicaBundle(path, [event(1, 1)], OBSERVED_AT)
    const before = readFileSync(path, 'utf8')
    mkdirSync(`${path}.lock`, { mode: 0o700 })

    expect(() =>
      applyCompanyEventReplicaBundle(
        path,
        [event(1, 1), event(2, 2)],
        new Date(30_000).toISOString(),
      ),
    ).toThrow('Replica bundle is busy')
    expect(readFileSync(path, 'utf8')).toBe(before)
  })

  it('rejects unknown fields including source-intent state', () => {
    const path = pathFixture()
    applyCompanyEventReplicaBundle(path, [event(1, 1)], OBSERVED_AT)
    const valid = JSON.parse(readFileSync(path, 'utf8')) as Record<
      string,
      unknown
    >
    const withSourceIntents = { ...valid, sourceIntents: {} }
    const withSequenceExtra = structuredClone(valid)
    ;(withSequenceExtra.sequence as Record<string, unknown>).unexpected = true
    const withCheckpointExtra = structuredClone(valid)
    ;(
      withCheckpointExtra.sourceCheckpoint as Record<string, unknown>
    ).unexpected = true

    for (const candidate of [
      withSourceIntents,
      withSequenceExtra,
      withCheckpointExtra,
    ]) {
      writeFileSync(path, `${JSON.stringify(candidate)}\n`, { mode: 0o600 })
      expect(() => readCompanyEventReplicaBundle(path)).toThrow(
        CompanyEventReplicaBundleError,
      )
    }
  })

  it('rejects valid-looking but tampered persisted headers', () => {
    const path = pathFixture()
    applyCompanyEventReplicaBundle(path, [event(1, 1)], OBSERVED_AT)
    const valid = JSON.parse(readFileSync(path, 'utf8')) as Record<
      string,
      unknown
    >
    const wrongMetadata = structuredClone(valid)
    ;(wrongMetadata.sequence as Record<string, unknown>).lastSequence = 2
    const wrongCheckpoint = structuredClone(valid)
    ;(
      wrongCheckpoint.replicaCheckpoint as Record<string, unknown>
    ).schemaVersion = 2
    const wrongTimestamp = { ...valid, updatedAt: 'not-a-date' }
    const wrongSequenceType = structuredClone(valid)
    ;(wrongSequenceType.sequence as Record<string, unknown>).lastHostEpoch = '1'

    for (const candidate of [
      wrongMetadata,
      wrongCheckpoint,
      wrongTimestamp,
      wrongSequenceType,
    ]) {
      writeFileSync(path, `${JSON.stringify(candidate)}\n`, { mode: 0o600 })
      expect(() => readCompanyEventReplicaBundle(path)).toThrow(
        CompanyEventReplicaBundleError,
      )
    }
  })

  it.each(['writeFile', 'chmod', 'rename'] as const)(
    'keeps the old commit and cleans temp/lock after %s failure',
    (operation) => {
      const path = pathFixture()
      applyCompanyEventReplicaBundle(path, [event(1, 1)], OBSERVED_AT)
      const before = readFileSync(path, 'utf8')
      const failingOps: CompanyEventReplicaBundleFileOps = {
        ...REAL_FILE_OPS,
        [operation]: () => {
          throw new Error(`simulated ${operation} failure`)
        },
      }

      expect(() =>
        applyCompanyEventReplicaBundle(
          path,
          [event(1, 1), event(2, 2)],
          new Date(30_000).toISOString(),
          failingOps,
        ),
      ).toThrow(`simulated ${operation} failure`)
      expect(readFileSync(path, 'utf8')).toBe(before)
      expect(existsSync(`${path}.lock`)).toBe(false)
      expect(
        readdirSync(join(path, '..')).filter((name) => name.endsWith('.tmp')),
      ).toEqual([])
    },
  )

  it('does not create or modify live writer files', () => {
    const path = pathFixture()
    const root = join(path, '..')
    const liveFiles = ['events.jsonl', 'event-sequence.json', 'source-intents.json']
    for (const name of liveFiles) {
      writeFileSync(join(root, name), `unchanged:${name}\n`, { mode: 0o600 })
    }

    applyCompanyEventReplicaBundle(path, [event(1, 1)], OBSERVED_AT)

    for (const name of liveFiles) {
      expect(readFileSync(join(root, name), 'utf8')).toBe(
        `unchanged:${name}\n`,
      )
    }
  })

  it('returns detached state that cannot mutate the persisted bundle', () => {
    const path = pathFixture()
    const bundle = applyCompanyEventReplicaBundle(
      path,
      [event(1, 1)],
      OBSERVED_AT,
    )

    bundle.events[0].actorId = 'mutated'
    expect(readCompanyEventReplicaBundle(path)?.events[0].actorId).toBe(
      'mac-studio',
    )
  })
})
