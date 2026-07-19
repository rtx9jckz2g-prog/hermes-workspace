import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HostWriteFencedError } from '../lib/company-host-lease'
import { getCompanyBoardPaths } from './company-board-paths'
import { CompanyEventSpool } from './company-event-spool'
import {
  CompanyWorkerIntentConflictError,
  CompanyWorkerIntentSpool,
  InvalidCompanyWorkerIntentError,
  signCompanyWorkerIntent,
} from './company-worker-event-intent'
import {
  CompanyEventWriter,
  CompanySequenceStoreError,
} from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import { writerCommitJournalPath } from './company-event-writer-commit'
import type { UnsignedCompanyWorkerIntentV1 } from './company-worker-event-intent'

const TEST_KEY = Buffer.alloc(32, 7)

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'company-event-writer-'))
  const paths = getCompanyBoardPaths(root)
  const hostStore = new CompanyHostControlStore(paths.hostControl)
  hostStore.claim('mac-studio', 1_000, 5_000)
  return { root, paths, hostStore }
}

function taskCreatedDraft(taskId = 'worker-1') {
  return {
    eventType: 'task.created' as const,
    actorId: 'codex-mac',
    teamId: 'mac-studio' as const,
    nodeId: 'mac-studio' as const,
    taskId,
    runId: 'run-1',
    occurredAt: '2026-07-11T01:00:00.000Z',
    payload: {
      level: 'worker' as const,
      parentTaskId: null,
      source: 'recurring' as const,
      title: taskId,
    },
  }
}

function transitionDraft() {
  return {
    eventType: 'task.transitioned' as const,
    actorId: 'codex-mac',
    teamId: 'mac-studio' as const,
    nodeId: 'mac-studio' as const,
    taskId: 'missing-task',
    runId: 'run-1',
    occurredAt: '2026-07-11T01:00:00.000Z',
    payload: {
      from: 'working' as const,
      to: 'review_requested' as const,
      revision: 0,
      reason: null,
    },
  }
}

function workerIntent(overrides: Partial<UnsignedCompanyWorkerIntentV1> = {}) {
  return signCompanyWorkerIntent(
    {
      schemaVersion: 1,
      intentId: 'intent-reviewer-001',
      companyId: 'minisoft-ai',
      workerId: 'mini',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: 'MINI-TEAM-004-WORKER-INTENT',
      runId: 'Company-Board',
      occurredAt: '2026-07-12T02:17:00.000Z',
      eventType: 'task.created',
      payload: {
        level: 'worker',
        parentTaskId: null,
        source: 'recurring',
        title: 'Crash-safe task',
      },
      ...overrides,
    } as UnsignedCompanyWorkerIntentV1,
    TEST_KEY,
  )
}

function builderTransitionIntent(intentId: string) {
  return signCompanyWorkerIntent(
    {
      schemaVersion: 1,
      intentId,
      companyId: 'minisoft-ai',
      workerId: 'builder-mini',
      actorId: 'builder-mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: 'unused-task',
      runId: 'Company-Board',
      occurredAt: '2026-07-12T02:17:00.000Z',
      eventType: 'task.transitioned',
      payload: {
        from: 'working',
        to: 'review_requested',
        revision: 0,
        reason: null,
      },
    },
    TEST_KEY,
  )
}

describe('CompanyEventWriter', () => {
  it('owns sequence, event ID and checksum across writer restarts', () => {
    const { root, paths, hostStore } = fixture()
    const firstWriter = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    const first = firstWriter.append(taskCreatedDraft('worker-1'), 1_100)
    const second = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
    ).append(taskCreatedDraft('worker-2'), 1_200)

    expect(first).toMatchObject({
      sequence: 1,
      eventId: 'mac-studio:1:1',
      hostEpoch: 1,
    })
    expect(second).toMatchObject({ sequence: 2, eventId: 'mac-studio:1:2' })
    expect(first.checksum).toMatch(/^[a-f0-9]{64}$/)
    expect(statSync(paths.sequenceState).mode & 0o777).toBe(0o600)
    expect(statSync(paths.eventHistory).mode & 0o777).toBe(0o600)
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(2)
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      2,
    )
  })

  it('recovers a journaled history-first commit before issuing the next sequence', () => {
    const { root, paths, hostStore } = fixture()
    const crashing = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
      (stage) => {
        if (stage === 'after-history') throw new Error('simulated crash')
      },
    )
    expect(() => crashing.append(taskCreatedDraft('worker-1'), 1_100)).toThrow(
      'simulated crash',
    )
    expect(existsSync(writerCommitJournalPath(paths.sequenceState))).toBe(true)

    const next = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
    ).append(taskCreatedDraft('worker-2'), 1_200)
    expect(next).toMatchObject({ sequence: 2, eventId: 'mac-studio:1:2' })
    expect(readFileSync(paths.eventHistory, 'utf8').trim().split('\n')).toHaveLength(
      2,
    )
    expect(
      JSON.parse(readFileSync(paths.sequenceState, 'utf8')),
    ).toMatchObject({ lastSequence: 2, lastHostEpoch: 1 })
    expect(existsSync(writerCommitJournalPath(paths.sequenceState))).toBe(false)
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      2,
    )
  })

  it('recovers a committed worker intent without duplicate history before ACK', () => {
    const { root, paths, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(
      join(root, 'worker-intents'),
      () => TEST_KEY,
    )
    const intent = workerIntent()
    intents.enqueue(intent)
    const crashing = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
      (stage) => {
        if (stage === 'after-sequence') throw new Error('simulated crash')
      },
    )
    expect(() => crashing.ingestWorkerIntent(intent, intents, 1_100)).toThrow(
      'simulated crash',
    )
    expect(intents.pending()).toEqual([intent])

    const replayed = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
    ).ingestWorkerIntent(intent, intents, 1_200)
    expect(replayed).toMatchObject({ sequence: 1, eventId: 'mac-studio:1:1' })
    expect(readFileSync(paths.eventHistory, 'utf8').trim().split('\n')).toHaveLength(
      1,
    )
    expect(intents.pending()).toEqual([])
    expect(existsSync(writerCommitJournalPath(paths.sequenceState))).toBe(false)
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      1,
    )
  })

  it('continues global sequence after Mini promotion and fences old Mac writer', () => {
    const { root, hostStore } = fixture()
    const mac = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    mac.append(taskCreatedDraft('worker-1'), 1_100)
    hostStore.claim('mini', 6_001, 5_000)

    expect(() => mac.append(taskCreatedDraft('worker-2'), 6_100)).toThrow(
      HostWriteFencedError,
    )
    const mini = new CompanyEventWriter(root, hostStore, 'mini', 2)
    expect(mini.append(taskCreatedDraft('worker-2'), 6_100)).toMatchObject({
      sequence: 2,
      eventId: 'mini:2:2',
      hostEpoch: 2,
    })
  })

  it('fails closed for corrupt sequence state', () => {
    const { root, paths, hostStore } = fixture()
    mkdirSync(join(paths.root), { recursive: true })
    writeFileSync(paths.sequenceState, '{broken', { mode: 0o600 })
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    expect(() => writer.append(taskCreatedDraft(), 1_100)).toThrow(
      CompanySequenceStoreError,
    )
    expect(existsSync(`${paths.sequenceState}.lock`)).toBe(false)
  })

  it('refuses a second sequence writer while lock is held', () => {
    const { root, paths, hostStore } = fixture()
    mkdirSync(`${paths.sequenceState}.lock`, { recursive: true })
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    expect(() => writer.append(taskCreatedDraft(), 1_100)).toThrow(
      CompanySequenceStoreError,
    )
  })

  it('replays a crash after authoritative intent commit without duplication', () => {
    const { root, paths, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(
      join(root, 'worker-intents'),
      () => TEST_KEY,
    )
    const intent = workerIntent()
    intents.enqueue(intent)
    mkdirSync(paths.taskStore, { recursive: true })
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    expect(() => writer.ingestWorkerIntent(intent, intents, 1_100)).toThrow()
    expect(intents.pending()).toEqual([intent])
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      1,
    )

    rmSync(paths.taskStore, { recursive: true })
    const replayed = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
    ).ingestWorkerIntent(intent, intents, 1_200)
    expect(replayed).toMatchObject({ sequence: 1, eventId: 'mac-studio:1:1' })
    expect(intents.pending()).toEqual([])
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      1,
    )
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(1)
  })

  it('rejects conflicting source replays and stale writer epochs', () => {
    const { root, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(
      join(root, 'worker-intents'),
      () => TEST_KEY,
    )
    const first = workerIntent()
    intents.enqueue(first)
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    writer.ingestWorkerIntent(first, intents, 1_100)
    const conflict = workerIntent({
      payload: {
        level: 'worker',
        parentTaskId: null,
        source: 'recurring',
        title: 'Changed valid content',
      },
    })
    expect(() => writer.ingestWorkerIntent(conflict, intents, 1_200)).toThrow(
      CompanyWorkerIntentConflictError,
    )
    hostStore.claim('mini', 6_001, 5_000)
    expect(() => writer.ingestWorkerIntent(first, intents, 6_100)).toThrow(
      HostWriteFencedError,
    )
  })

  it('fails closed before authority or ACK for unknown and uncertified workers', () => {
    const { root, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(
      join(root, 'worker-intents'),
      () => TEST_KEY,
    )
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    expect(() =>
      writer.ingestWorkerIntent(
        { ...workerIntent(), workerId: 'unknown', actorId: 'unknown' },
        intents,
        1_100,
      ),
    ).toThrow(InvalidCompanyWorkerIntentError)
    expect(() =>
      writer.ingestWorkerIntent(
        { ...workerIntent(), workerId: 'mac-pm', actorId: 'mac-pm' },
        intents,
        1_100,
      ),
    ).toThrow(InvalidCompanyWorkerIntentError)
    expect(intents.pending()).toEqual([])
  })

  it('validates candidate task semantics before reserving sequence or history', () => {
    const { root, paths, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(
      join(root, 'worker-intents'),
      () => TEST_KEY,
    )
    const invalid = signCompanyWorkerIntent(
      {
        schemaVersion: 1,
        intentId: 'intent-orphan-transition',
        companyId: 'minisoft-ai',
        workerId: 'builder-mini',
        actorId: 'builder-mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'missing-task',
        runId: 'run-1',
        occurredAt: '2026-07-12T02:17:00.000Z',
        eventType: 'task.transitioned',
        payload: {
          from: 'working',
          to: 'review_requested',
          revision: 0,
          reason: null,
        },
      },
      TEST_KEY,
    )
    intents.enqueue(invalid)

    expect(
      new CompanyEventWriter(
        root,
        hostStore,
        'mac-studio',
        1,
      ).ingestPendingWorkerIntents(intents, () => undefined, 1_100),
    ).toEqual([])
    expect(existsSync(paths.sequenceState)).toBe(false)
    expect(existsSync(paths.eventHistory)).toBe(false)
    expect(intents.pending()).toEqual([])
    expect(
      existsSync(
        join(root, 'worker-intents', 'rejected', `${invalid.intentId}.json`),
      ),
    ).toBe(true)
  })

  it.each([
    { name: 'orphan transition', draft: transitionDraft() },
    {
      name: 'schema-invalid payload',
      draft: {
        ...taskCreatedDraft('invalid-payload'),
        payload: { level: 'worker', parentTaskId: null, source: 'recurring' },
      } as never,
    },
  ])(
    'rejects $name before sequence, event spool, or history mutation',
    ({ draft }) => {
      const { root, paths, hostStore } = fixture()
      const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)

      expect(() => writer.append(draft, 1_100)).toThrow()
      expect(existsSync(paths.sequenceState)).toBe(false)
      expect(existsSync(paths.eventHistory)).toBe(false)
      expect(new CompanyEventSpool(paths.eventSpool).listPending()).toEqual([])
    },
  )

  it('rejects an unauthorized append review before sequence or history mutation', () => {
    const { root, paths, hostStore } = fixture()
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    const taskId = 'append-review-authority'
    writer.append(taskCreatedDraft(taskId), 1_100)
    const transitions = [
      ['queued', 'claimed'],
      ['claimed', 'planning'],
      ['planning', 'working'],
      ['working', 'review_requested'],
    ] as const
    transitions.forEach(([from, to], index) =>
      writer.append(
        {
          eventType: 'task.transitioned',
          actorId: 'codex-mac',
          teamId: 'mac-studio',
          nodeId: 'mac-studio',
          taskId,
          runId: 'run-review-authority',
          occurredAt: `2026-07-11T01:00:0${index + 1}.000Z`,
          payload: { from, to, revision: 0, reason: null },
        },
        1_101 + index,
      ),
    )
    const beforeSequence = JSON.parse(
      readFileSync(paths.sequenceState, 'utf8'),
    ).lastSequence
    const beforeHistory = readFileSync(paths.eventHistory, 'utf8')

    expect(() =>
      writer.append(
        {
          eventType: 'review.requested',
          actorId: 'codex-mac',
          teamId: 'mac-studio',
          nodeId: 'mac-studio',
          taskId,
          runId: 'run-review-authority',
          occurredAt: '2026-07-11T01:00:06.000Z',
          payload: { stage: 'pm', revision: 0 },
        },
        1_106,
      ),
    ).toThrow(/PM|authority|actor/i)
    expect(
      JSON.parse(readFileSync(paths.sequenceState, 'utf8')).lastSequence,
    ).toBe(beforeSequence)
    expect(readFileSync(paths.eventHistory, 'utf8')).toBe(beforeHistory)
  })

  it('rejects an invalid batch member without partially committing or blocking later intents', () => {
    const { root, paths, hostStore } = fixture()
    const spoolRoot = join(root, 'worker-intents')
    const intents = new CompanyWorkerIntentSpool(spoolRoot, () => TEST_KEY)
    const first = workerIntent({
      intentId: 'batch-01-create-a',
      taskId: 'batch-task-a',
    })
    const invalid = signCompanyWorkerIntent(
      {
        schemaVersion: 1,
        intentId: 'batch-02-orphan-transition',
        companyId: 'minisoft-ai',
        workerId: 'builder-mini',
        actorId: 'builder-mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'missing-batch-task',
        runId: 'batch-run',
        occurredAt: '2026-07-12T02:17:00.000Z',
        eventType: 'task.transitioned',
        payload: {
          from: 'working',
          to: 'review_requested',
          revision: 0,
          reason: null,
        },
      },
      TEST_KEY,
    )
    const last = workerIntent({
      intentId: 'batch-03-create-b',
      taskId: 'batch-task-b',
    })
    ;[first, invalid, last].forEach((intent) => intents.enqueue(intent))

    let projected: Array<string> = []
    const events = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
    ).ingestPendingWorkerIntents(
      intents,
      (_events, tasks) => {
        projected = tasks.map((task) => task.id)
      },
      1_100,
    )

    expect(events.map((event) => event.taskId)).toEqual([
      'batch-task-a',
      'batch-task-b',
    ])
    expect(projected).toEqual(['batch-task-a', 'batch-task-b'])
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(2)
    expect(intents.pending()).toEqual([])
    expect(
      existsSync(join(spoolRoot, 'rejected', `${invalid.intentId}.json`)),
    ).toBe(true)
    expect(
      existsSync(join(spoolRoot, 'acknowledged', `${invalid.intentId}.json`)),
    ).toBe(false)
  })

  it.each([
    ['malformed JSON', '{broken', undefined],
    ['schema invalid', JSON.stringify({ schemaVersion: 99 }), undefined],
    [
      'bad HMAC',
      JSON.stringify({
        ...workerIntent({ intentId: 'poison-bad-hmac' }),
        checksum: '0'.repeat(64),
      }),
      undefined,
    ],
    [
      'unknown worker',
      JSON.stringify({
        ...workerIntent({ intentId: 'poison-unknown' }),
        workerId: 'unknown',
        actorId: 'unknown',
      }),
      undefined,
    ],
    [
      'missing key',
      JSON.stringify(builderTransitionIntent('poison-missing-key')),
      'builder-mini',
    ],
    [
      'corrupt key',
      JSON.stringify(builderTransitionIntent('poison-corrupt-key')),
      'corrupt',
    ],
    [
      'permission-invalid key',
      JSON.stringify(builderTransitionIntent('poison-permission-key')),
      'permission',
    ],
  ])(
    'quarantines %s without blocking a later valid pending intent',
    (_name, poison, keyFailure) => {
      const { root, paths, hostStore } = fixture()
      const spoolRoot = join(root, 'worker-intents')
      const intents = new CompanyWorkerIntentSpool(spoolRoot, (workerId) => {
        if (keyFailure === workerId) return undefined
        if (keyFailure === 'corrupt' && workerId === 'builder-mini') {
          return Buffer.alloc(4)
        }
        if (keyFailure === 'permission' && workerId === 'builder-mini') {
          throw new InvalidCompanyWorkerIntentError(
            'Worker intent key must have mode 0600',
          )
        }
        return TEST_KEY
      })
      writeFileSync(
        join(spoolRoot, 'pending', 'batch-01-poison.json'),
        poison,
        {
          mode: 0o600,
        },
      )
      const valid = workerIntent({
        intentId: 'batch-02-valid',
        taskId: 'batch-valid-task',
      })
      intents.enqueue(valid)

      const events = new CompanyEventWriter(
        root,
        hostStore,
        'mac-studio',
        1,
      ).ingestPendingWorkerIntents(intents, () => undefined, 1_100)

      expect(events.map((event) => event.taskId)).toEqual(['batch-valid-task'])
      expect(
        readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
      ).toHaveLength(1)
      expect(
        existsSync(join(spoolRoot, 'rejected', 'batch-01-poison.json')),
      ).toBe(true)
      expect(
        existsSync(join(spoolRoot, 'acknowledged', `${valid.intentId}.json`)),
      ).toBe(true)
      expect(intents.pending()).toEqual([])
    },
  )

  it('recovers an atomic multi-intent batch after a history-first crash', () => {
    const { root, paths, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(
      join(root, 'worker-intents'),
      () => TEST_KEY,
    )
    const first = workerIntent({
      intentId: 'crash-batch-01',
      taskId: 'crash-batch-task-a',
    })
    const second = workerIntent({
      intentId: 'crash-batch-02',
      taskId: 'crash-batch-task-b',
    })
    intents.enqueue(first)
    intents.enqueue(second)
    const crashing = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
      (stage) => {
        if (stage === 'after-history') throw new Error('batch crash')
      },
    )
    expect(() =>
      crashing.ingestPendingWorkerIntents(
        intents,
        () => undefined,
        1_100,
      ),
    ).toThrow('batch crash')
    expect(existsSync(writerCommitJournalPath(paths.sequenceState))).toBe(true)

    let taskIds: Array<string> = []
    const replayed = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
    ).ingestPendingWorkerIntents(
      intents,
      (_events, tasks) => {
        taskIds = tasks.map((task) => task.id)
      },
      1_200,
    )
    expect(replayed).toHaveLength(2)
    expect(taskIds).toEqual(['crash-batch-task-a', 'crash-batch-task-b'])
    expect(readFileSync(paths.eventHistory, 'utf8').trim().split('\n')).toHaveLength(
      2,
    )
    expect(
      JSON.parse(readFileSync(paths.sequenceState, 'utf8')),
    ).toMatchObject({ lastSequence: 2, lastHostEpoch: 1 })
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      2,
    )
    expect(intents.pending()).toEqual([])
    expect(existsSync(writerCommitJournalPath(paths.sequenceState))).toBe(false)
  })

  it('ACKs only after task projection is durable and recovers callback failure idempotently', () => {
    const { root, paths, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(
      join(root, 'worker-intents'),
      () => TEST_KEY,
    )
    const intent = workerIntent()
    intents.enqueue(intent)
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)

    expect(() =>
      writer.ingestPendingWorkerIntents(
        intents,
        () => {
          throw new Error('task store unavailable')
        },
        1_100,
      ),
    ).toThrow('task store unavailable')
    expect(intents.pending()).toEqual([intent])
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(1)

    let projectedTaskIds: Array<string> = []
    const replayed = writer.ingestPendingWorkerIntents(
      intents,
      (_events, tasks) => {
        projectedTaskIds = tasks.map((task) => task.id)
      },
      1_200,
    )
    expect(replayed).toHaveLength(1)
    expect(projectedTaskIds).toEqual([intent.taskId])
    expect(intents.pending()).toEqual([])
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(1)
  })

  it('rejects a live lock and recovers a stale dead lock from the same machine', () => {
    const { root, paths, hostStore } = fixture()
    const lockPath = `${paths.sequenceState}.lock`
    mkdirSync(lockPath, { recursive: true })
    writeFileSync(
      join(lockPath, 'owner.json'),
      JSON.stringify({
        schemaVersion: 1,
        machineHost: hostname(),
        writerHostId: 'mac-studio',
        pid: process.pid,
        hostEpoch: 1,
        createdAtMs: 0,
      }),
    )
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    expect(() => writer.append(taskCreatedDraft(), 1_100)).toThrow(
      'already active',
    )

    writeFileSync(
      join(lockPath, 'owner.json'),
      JSON.stringify({
        schemaVersion: 1,
        machineHost: hostname(),
        writerHostId: 'mac-studio',
        pid: 999_999_999,
        hostEpoch: 1,
        createdAtMs: 59_000,
      }),
    )
    hostStore.renew('mac-studio', 1, 2_000, 100_000)
    expect(() => writer.append(taskCreatedDraft(), 60_001)).toThrow(
      'already active',
    )

    writeFileSync(
      join(lockPath, 'owner.json'),
      JSON.stringify({
        schemaVersion: 1,
        machineHost: hostname(),
        writerHostId: 'mac-studio',
        pid: 999_999_999,
        hostEpoch: 1,
        createdAtMs: 0,
      }),
    )
    expect(writer.append(taskCreatedDraft(), 60_001)).toMatchObject({
      sequence: 1,
    })
    expect(existsSync(lockPath)).toBe(false)
  })

  it('recovers an ownerless sequence lock only after the stale threshold', () => {
    const { root, paths, hostStore } = fixture()
    const lockPath = `${paths.sequenceState}.lock`
    mkdirSync(lockPath, { recursive: true, mode: 0o700 })
    utimesSync(lockPath, new Date(0), new Date(0))
    hostStore.renew('mac-studio', 1, 2_000, 100_000)

    expect(
      new CompanyEventWriter(root, hostStore, 'mac-studio', 1).append(
        taskCreatedDraft(),
        60_001,
      ),
    ).toMatchObject({ sequence: 1 })
    expect(existsSync(lockPath)).toBe(false)
  })

  it('records the five-role workflow and Mini final gate without duplicate replay', () => {
    const { root, paths, hostStore } = fixture()
    const intentSpool = new CompanyWorkerIntentSpool(
      join(root, 'five-role-intents'),
      () => TEST_KEY,
    )
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    const base = {
      schemaVersion: 1 as const,
      companyId: 'minisoft-ai' as const,
      teamId: 'mini' as const,
      nodeId: 'mini' as const,
      taskId: 'MINI-TEAM-004-LIVE-DEMO',
      runId: 'run-five-role-001',
      occurredAt: '2026-07-12T16:45:00.000Z',
    }
    const transition = (
      intentId: string,
      from: 'queued' | 'claimed' | 'planning' | 'working' | 'rework',
      to: 'claimed' | 'planning' | 'working' | 'review_requested',
      revision: number,
    ): UnsignedCompanyWorkerIntentV1 => ({
      ...base,
      intentId,
      workerId: 'builder-mini',
      actorId: 'builder-mini',
      eventType: 'task.transitioned',
      payload: { from, to, revision, reason: null },
    })
    const handoff = (
      intentId: string,
      workerId: 'researcher-mini' | 'qa-mini' | 'km-mini',
      artifactRef: string,
    ): UnsignedCompanyWorkerIntentV1 => ({
      ...base,
      intentId,
      workerId,
      actorId: workerId,
      eventType: 'handoff.created',
      payload: {
        fromNodeId: 'mini',
        toNodeId: 'mini',
        artifactRefs: [artifactRef],
      },
    })
    const unsigned: Array<UnsignedCompanyWorkerIntentV1> = [
      {
        ...base,
        intentId: 'demo-create',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'task.created',
        payload: {
          level: 'worker',
          parentTaskId: null,
          source: 'recurring',
          title: 'Phase 0 safety',
        },
      },
      {
        ...base,
        intentId: 'demo-assign',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'task.assigned',
        payload: { workerId: 'builder-mini', executionNodeId: 'mini' },
      },
      transition('demo-claim', 'queued', 'claimed', 0),
      transition('demo-plan', 'claimed', 'planning', 0),
      transition('demo-work', 'planning', 'working', 0),
      transition(
        'demo-builder-review-request',
        'working',
        'review_requested',
        0,
      ),
      {
        ...base,
        intentId: 'demo-pm-review-requested',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'review.requested',
        payload: { stage: 'pm', revision: 0 },
      },
      {
        ...base,
        intentId: 'demo-pm-rework',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'review.rejected',
        payload: {
          stage: 'pm',
          revision: 1,
          reason: 'Require crash-safe idempotency evidence',
        },
      },
      handoff(
        'demo-research-evidence',
        'researcher-mini',
        'evidence:primary-source',
      ),
      transition('demo-builder-revision-work', 'rework', 'working', 1),
      transition(
        'demo-builder-revision-review',
        'working',
        'review_requested',
        1,
      ),
      {
        ...base,
        intentId: 'demo-pm-review-requested-2',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'review.requested',
        payload: { stage: 'pm', revision: 1 },
      },
      {
        ...base,
        intentId: 'demo-pm-approve',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'review.approved',
        payload: { stage: 'pm', revision: 1 },
      },
      handoff('demo-qa-evidence', 'qa-mini', 'test:phase-0'),
      handoff('demo-km-lineage', 'km-mini', 'kanban:MINI-TEAM-004'),
      {
        ...base,
        intentId: 'demo-mini-final',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'review.approved',
        payload: { stage: 'mini', revision: 1 },
      },
    ]
    const intents = unsigned.map((intent) =>
      signCompanyWorkerIntent(intent, TEST_KEY),
    )
    intents.forEach((intent, index) => {
      intentSpool.enqueue(intent)
      expect(
        writer.ingestWorkerIntent(intent, intentSpool, 1_100 + index),
      ).toMatchObject({ sequence: index + 1, actorId: intent.actorId })
    })

    expect(intentSpool.pending()).toEqual([])
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      16,
    )
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(16)

    intentSpool.enqueue(intents[7])
    expect(
      writer.ingestWorkerIntent(intents[7], intentSpool, 1_300),
    ).toMatchObject({
      sequence: 8,
      eventId: 'mac-studio:1:8',
    })
    expect(intentSpool.pending()).toEqual([])
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(16)
  }, 15_000)
})
