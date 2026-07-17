import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from './company-board-paths'
import { CompanyHostControlStore } from './company-host-control-store'
import { applyCompanyEventReplicaBundle } from './company-event-replica-bundle'
import {
  CompanyEventReplicaActivationError,
  activateCompanyEventReplicaBundle,
  companyEventReplicaActivationJournalPath,
} from './company-event-replica-activation'
import { CompanyEventWriter } from './company-event-writer'
import { writerCommitJournalPath } from './company-event-writer-commit'
import { canonicalJson, signCompanyEvent } from './company-event-spool'
import type { CompanyEventReplicaActivationFileOps } from './company-event-replica-activation'
import type { CompanyEventSequenceState } from './company-event-sequence-state'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'

const NOW = 100_000
const OBSERVED_AT = new Date(NOW).toISOString()
const REAL_FILE_OPS: CompanyEventReplicaActivationFileOps = {
  writeFile: writeFileSync,
  chmod: chmodSync,
  rename: renameSync,
}

function event(sequence: number): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    companyId: 'minisoft-ai',
    eventId: `mini:1:${sequence}`,
    sequence,
    hostEpoch: 1,
    actorId: 'mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: null,
    runId: 'HOST-004E',
    occurredAt: new Date(NOW + sequence).toISOString(),
    eventType: 'worker.heartbeat',
    payload: {
      workerId: 'mini',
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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'company-replica-activation-'))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace, { recursive: true, mode: 0o700 })
  const paths = getCompanyBoardPaths(workspace)
  const bundlePath = join(root, 'standby-bundle.json')
  const hostStore = new CompanyHostControlStore(paths.hostControl)
  hostStore.claim('mini', NOW, 60_000)
  return { root, workspace, paths, bundlePath, hostStore }
}

function seedLive(
  paths: ReturnType<typeof getCompanyBoardPaths>,
  events: Array<CompanyEventEnvelopeV1>,
  sequence = sequenceState(events),
) {
  writeFileSync(
    paths.eventHistory,
    events.length
      ? `${events.map((item) => canonicalJson(item as never)).join('\n')}\n`
      : '',
    { mode: 0o600 },
  )
  writeFileSync(paths.sequenceState, `${JSON.stringify(sequence, null, 2)}\n`, {
    mode: 0o600,
  })
}

describe('Company event replica live activation', () => {
  it('activates a converged bundle with authoritative source intents', () => {
    const f = fixture()
    const events = [event(1), event(2)]
    seedLive(f.paths, events.slice(0, 1))
    applyCompanyEventReplicaBundle(f.bundlePath, events, OBSERVED_AT)

    const checkpoint = activateCompanyEventReplicaBundle(
      f.workspace,
      f.bundlePath,
      sequenceState(events),
      f.hostStore,
      1,
      NOW,
    )

    expect(checkpoint).toMatchObject({
      hostId: 'mac-studio',
      lastSequence: 2,
      lastEventChecksum: events[1].checksum,
    })
    expect(readFileSync(f.paths.eventHistory, 'utf8')).toContain(
      events[1].eventId,
    )
    expect(JSON.parse(readFileSync(f.paths.sequenceState, 'utf8'))).toEqual(
      sequenceState(events),
    )
    expect(
      existsSync(companyEventReplicaActivationJournalPath(f.paths.sequenceState)),
    ).toBe(false)
  })

  it('recovers an interrupted history-before-sequence commit', () => {
    const f = fixture()
    const events = [event(1), event(2)]
    seedLive(f.paths, events.slice(0, 1))
    applyCompanyEventReplicaBundle(f.bundlePath, events, OBSERVED_AT)
    let renames = 0
    const failingOps: CompanyEventReplicaActivationFileOps = {
      ...REAL_FILE_OPS,
      rename: (from, to) => {
        renames += 1
        if (renames === 3) throw new Error('simulated sequence commit failure')
        return renameSync(from, to)
      },
    }

    expect(() =>
      activateCompanyEventReplicaBundle(
        f.workspace,
        f.bundlePath,
        sequenceState(events),
        f.hostStore,
        1,
        NOW,
        failingOps,
      ),
    ).toThrow('simulated sequence commit failure')
    const journal = companyEventReplicaActivationJournalPath(
      f.paths.sequenceState,
    )
    expect(existsSync(journal)).toBe(true)
    expect(JSON.parse(readFileSync(f.paths.sequenceState, 'utf8')).lastSequence).toBe(
      1,
    )

    expect(() =>
      new CompanyEventWriter(f.workspace, f.hostStore, 'mini', 1).append(
        {
          eventType: 'worker.heartbeat',
          actorId: 'mini',
          teamId: 'mini',
          nodeId: 'mini',
          taskId: null,
          runId: null,
          payload: {
            workerId: 'mini',
            status: 'working',
            lastSeen: new Date(NOW).toISOString(),
          },
        },
        NOW,
      ),
    ).toThrow(CompanyEventReplicaActivationError)

    activateCompanyEventReplicaBundle(
      f.workspace,
      f.bundlePath,
      sequenceState(events),
      f.hostStore,
      1,
      NOW,
    )
    expect(existsSync(journal)).toBe(false)
    expect(JSON.parse(readFileSync(f.paths.sequenceState, 'utf8')).lastSequence).toBe(
      2,
    )
  })

  it('rejects a stale Mini epoch without changing live bytes', () => {
    const f = fixture()
    const events = [event(1)]
    seedLive(f.paths, [])
    applyCompanyEventReplicaBundle(f.bundlePath, events, OBSERVED_AT)
    const beforeHistory = readFileSync(f.paths.eventHistory, 'utf8')
    const beforeSequence = readFileSync(f.paths.sequenceState, 'utf8')

    expect(() =>
      activateCompanyEventReplicaBundle(
        f.workspace,
        f.bundlePath,
        sequenceState(events),
        f.hostStore,
        2,
        NOW,
      ),
    ).toThrow('expected active Mini lease')
    expect(readFileSync(f.paths.eventHistory, 'utf8')).toBe(beforeHistory)
    expect(readFileSync(f.paths.sequenceState, 'utf8')).toBe(beforeSequence)
  })

  it('rejects source intents whose event is absent from the bundle', () => {
    const f = fixture()
    const events = [event(1)]
    seedLive(f.paths, [])
    applyCompanyEventReplicaBundle(f.bundlePath, events, OBSERVED_AT)
    const target = sequenceState(events)
    target.sourceIntents['intent-missing'] = {
      checksum: 'f'.repeat(64),
      event: event(2),
    }

    expect(() =>
      activateCompanyEventReplicaBundle(
        f.workspace,
        f.bundlePath,
        target,
        f.hostStore,
        1,
        NOW,
      ),
    ).toThrow('Source intent event is missing')
  })

  it('rejects a divergent current source-intent identity', () => {
    const f = fixture()
    const events = [event(1), event(2)]
    const current = sequenceState(events.slice(0, 1))
    current.sourceIntents['intent-1'].checksum = 'e'.repeat(64)
    seedLive(f.paths, events.slice(0, 1), current)
    applyCompanyEventReplicaBundle(f.bundlePath, events, OBSERVED_AT)

    expect(() =>
      activateCompanyEventReplicaBundle(
        f.workspace,
        f.bundlePath,
        sequenceState(events),
        f.hostStore,
        1,
        NOW,
      ),
    ).toThrow('not an authoritative subset')
  })

  it('rejects activation while a regular writer commit needs recovery', () => {
    const f = fixture()
    const events = [event(1)]
    seedLive(f.paths, [])
    applyCompanyEventReplicaBundle(f.bundlePath, events, OBSERVED_AT)
    writeFileSync(writerCommitJournalPath(f.paths.sequenceState), '{}', {
      mode: 0o600,
    })

    expect(() =>
      activateCompanyEventReplicaBundle(
        f.workspace,
        f.bundlePath,
        sequenceState(events),
        f.hostStore,
        1,
        NOW,
      ),
    ).toThrow('writer commit journal')
  })

  it('fails closed while the live sequence lock is held', () => {
    const f = fixture()
    const events = [event(1)]
    seedLive(f.paths, [])
    applyCompanyEventReplicaBundle(f.bundlePath, events, OBSERVED_AT)
    mkdirSync(`${f.paths.sequenceState}.lock`, { mode: 0o700 })

    expect(() =>
      activateCompanyEventReplicaBundle(
        f.workspace,
        f.bundlePath,
        sequenceState(events),
        f.hostStore,
        1,
        NOW,
      ),
    ).toThrow('sequence writer is already active')
  })
})
