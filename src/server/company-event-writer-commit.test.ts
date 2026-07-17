import {
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { signCompanyEvent } from './company-event-spool'
import {
  CompanyEventWriterCommitError,
  CompanyEventWriterCommitStore,
  assertCompanyWriterStateMatchesHistory,
  writerCommitJournalPath,
} from './company-event-writer-commit'
import { readCompanyEventSequenceState } from './company-event-sequence-state'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'
import type { CompanyEventSequenceState } from './company-event-sequence-state'
import type { CompanyEventWriterCommitFaultStage } from './company-event-writer-commit'

const NOW = 50_000

function event(sequence = 1): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    companyId: 'minisoft-ai',
    eventId: `mac-studio:1:${sequence}`,
    sequence,
    hostEpoch: 1,
    actorId: 'mac-studio',
    teamId: 'mac-studio',
    nodeId: 'mac-studio',
    taskId: null,
    runId: 'HOST-006',
    occurredAt: new Date(NOW + sequence).toISOString(),
    eventType: 'worker.heartbeat',
    payload: {
      workerId: 'mac-studio',
      status: 'working',
      lastSeen: new Date(NOW + sequence).toISOString(),
    },
  })
}

const EMPTY_STATE: CompanyEventSequenceState = {
  schemaVersion: 1,
  lastSequence: 0,
  lastHostEpoch: 0,
  sourceIntents: {},
}

function targetState(item: CompanyEventEnvelopeV1): CompanyEventSequenceState {
  return {
    schemaVersion: 1,
    lastSequence: item.sequence,
    lastHostEpoch: item.hostEpoch,
    sourceIntents: {
      'host006-intent': {
        checksum: 'a'.repeat(64),
        event: item,
      },
    },
  }
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'company-writer-commit-'))
  const historyPath = join(root, 'events.jsonl')
  const sequencePath = join(root, 'event-sequence.json')
  return { root, historyPath, sequencePath }
}

function commitInput(item = event()) {
  return {
    hostId: 'mac-studio' as const,
    hostEpoch: 1,
    nowMs: NOW,
    previousEvents: [],
    previousState: EMPTY_STATE,
    targetEvents: [item],
    targetState: targetState(item),
  }
}

function readHistory(path: string): Array<CompanyEventEnvelopeV1> {
  const content = readFileSync(path, 'utf8').trim()
  return content ? content.split('\n').map((line) => JSON.parse(line)) : []
}

describe('Company writer crash-recoverable commit', () => {
  for (const stage of [
    'after-journal',
    'after-history',
    'after-sequence',
  ] as const) {
    it(`recovers exactly once after ${stage}`, () => {
      const paths = fixture()
      const crashing = new CompanyEventWriterCommitStore(
        paths.historyPath,
        paths.sequencePath,
        (current) => {
          if (current === stage) throw new Error(`simulated ${stage} crash`)
        },
      )
      expect(() => crashing.commit(commitInput())).toThrow(
        `simulated ${stage} crash`,
      )
      expect(existsSync(writerCommitJournalPath(paths.sequencePath))).toBe(true)

      const recovering = new CompanyEventWriterCommitStore(
        paths.historyPath,
        paths.sequencePath,
      )
      expect(recovering.recover('mac-studio', 1)).toEqual({
        committedEvents: [event()],
      })
      recovering.complete()
      expect(readHistory(paths.historyPath)).toEqual([event()])
      expect(readCompanyEventSequenceState(paths.sequencePath)).toEqual(
        targetState(event()),
      )
      expect(existsSync(writerCommitJournalPath(paths.sequencePath))).toBe(false)
      expect(statSync(paths.historyPath).mode & 0o777).toBe(0o600)
      expect(statSync(paths.sequencePath).mode & 0o777).toBe(0o600)
      expect(recovering.recover('mac-studio', 1)).toBeNull()
    })
  }

  it('rejects divergent live state and retains the recovery journal', () => {
    const paths = fixture()
    const crashing = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
      (stage) => {
        if (stage === 'after-journal') throw new Error('crash')
      },
    )
    expect(() => crashing.commit(commitInput())).toThrow('crash')
    writeFileSync(
      paths.sequencePath,
      `${JSON.stringify({
        schemaVersion: 1,
        lastSequence: 9,
        lastHostEpoch: 1,
        sourceIntents: {},
      })}\n`,
      { mode: 0o600 },
    )

    const recovering = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
    )
    expect(() => recovering.recover('mac-studio', 1)).toThrow(
      'divergent live state',
    )
    expect(existsSync(writerCommitJournalPath(paths.sequencePath))).toBe(true)
  })

  it('does not let another host or epoch recover the journal', () => {
    const paths = fixture()
    const crashing = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
      () => {
        throw new Error('crash')
      },
    )
    expect(() => crashing.commit(commitInput())).toThrow('crash')
    const recovering = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
    )
    expect(() => recovering.recover('mini', 2)).toThrow(
      'different host authority',
    )
    expect(existsSync(writerCommitJournalPath(paths.sequencePath))).toBe(true)
  })

  it('rejects an earlier-history rewrite even when the last checkpoint is unchanged', () => {
    const paths = fixture()
    const first = event(1)
    const second = event(2)
    const previousState = targetState(first)
    const nextState: CompanyEventSequenceState = {
      schemaVersion: 1,
      lastSequence: 2,
      lastHostEpoch: 1,
      sourceIntents: {
        ...previousState.sourceIntents,
        'host006-intent-2': {
          checksum: 'b'.repeat(64),
          event: second,
        },
      },
    }
    writeFileSync(paths.historyPath, `${JSON.stringify(first)}\n`, { mode: 0o600 })
    writeFileSync(paths.sequencePath, `${JSON.stringify(previousState)}\n`, {
      mode: 0o600,
    })
    const crashing = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
      (stage) => {
        if (stage === 'after-journal') throw new Error('crash')
      },
    )
    expect(() =>
      crashing.commit({
        hostId: 'mac-studio',
        hostEpoch: 1,
        nowMs: NOW,
        previousEvents: [first],
        previousState,
        targetEvents: [first, second],
        targetState: nextState,
      }),
    ).toThrow('crash')
    const { checksum: _checksum, ...unsignedFirst } = first
    const rewrittenFirst = signCompanyEvent({
      ...unsignedFirst,
      occurredAt: new Date(NOW + 999).toISOString(),
    })
    writeFileSync(paths.historyPath, `${JSON.stringify(rewrittenFirst)}\n`, {
      mode: 0o600,
    })

    const recovering = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
    )
    expect(() => recovering.recover('mac-studio', 1)).toThrow(
      'divergent live state',
    )
  })

  it('rejects rewriting previously recorded source-intent authority', () => {
    const paths = fixture()
    const first = event(1)
    const second = event(2)
    const previousState = targetState(first)
    const rewrittenState = targetState(second)
    const store = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
    )
    expect(() =>
      store.commit({
        hostId: 'mac-studio',
        hostEpoch: 1,
        nowMs: NOW,
        previousEvents: [first],
        previousState,
        targetEvents: [first, second],
        targetState: rewrittenState,
      }),
    ).toThrow('rewrites source-intent authority')
    expect(existsSync(writerCommitJournalPath(paths.sequencePath))).toBe(false)
  })

  it('rejects tampered or unknown journal fields', () => {
    const paths = fixture()
    const crashing = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
      () => {
        throw new Error('crash')
      },
    )
    expect(() => crashing.commit(commitInput())).toThrow('crash')
    const journalPath = writerCommitJournalPath(paths.sequencePath)
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as Record<
      string,
      unknown
    >
    journal.writeEnabled = true
    writeFileSync(journalPath, `${JSON.stringify(journal)}\n`, { mode: 0o600 })

    const recovering = new CompanyEventWriterCommitStore(
      paths.historyPath,
      paths.sequencePath,
    )
    expect(() => recovering.recover('mac-studio', 1)).toThrow(
      CompanyEventWriterCommitError,
    )
    expect(existsSync(journalPath)).toBe(true)
  })

  it('rejects sequence or source-intent state ahead of history', () => {
    expect(() =>
      assertCompanyWriterStateMatchesHistory([], {
        schemaVersion: 1,
        lastSequence: 1,
        lastHostEpoch: 1,
        sourceIntents: {},
      }),
    ).toThrow('does not match event history')
    expect(() =>
      assertCompanyWriterStateMatchesHistory([event()], {
        schemaVersion: 1,
        lastSequence: 1,
        lastHostEpoch: 1,
        sourceIntents: {
          broken: {
            checksum: 'b'.repeat(64),
            event: event(2),
          },
        },
      }),
    ).toThrow('diverges from event history')
  })
})
