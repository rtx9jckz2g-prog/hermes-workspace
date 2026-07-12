import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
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
import type { UnsignedCompanyWorkerIntentV1 } from './company-worker-event-intent'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'company-event-writer-'))
  const paths = getCompanyBoardPaths(root)
  const hostStore = new CompanyHostControlStore(paths.hostControl)
  hostStore.claim('mac-studio', 1_000, 5_000)
  return { root, paths, hostStore }
}

function transitionDraft() {
  return {
    eventType: 'task.transitioned' as const,
    actorId: 'codex-mac',
    teamId: 'mac-studio' as const,
    nodeId: 'mac-studio' as const,
    taskId: 'worker-1',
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
  return signCompanyWorkerIntent({
    schemaVersion: 1,
    intentId: 'intent-reviewer-001',
    companyId: 'minisoft-ai',
    workerId: 'reviewer-mini',
    actorId: 'reviewer-mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: 'MINI-TEAM-004-WORKER-INTENT',
    runId: 'Company-Board',
    occurredAt: '2026-07-12T02:17:00.000Z',
    eventType: 'task.transitioned',
    payload: { from: 'pm_review', to: 'rework', revision: 1, reason: null },
    ...overrides,
  } as UnsignedCompanyWorkerIntentV1)
}

describe('CompanyEventWriter', () => {
  it('owns sequence, event ID and checksum across writer restarts', () => {
    const { root, paths, hostStore } = fixture()
    const firstWriter = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    const first = firstWriter.append(transitionDraft(), 1_100)
    const second = new CompanyEventWriter(
      root,
      hostStore,
      'mac-studio',
      1,
    ).append(transitionDraft(), 1_200)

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

  it('continues global sequence after Mini promotion and fences old Mac writer', () => {
    const { root, hostStore } = fixture()
    const mac = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    mac.append(transitionDraft(), 1_100)
    hostStore.claim('mini', 6_001, 5_000)

    expect(() => mac.append(transitionDraft(), 6_100)).toThrow(
      HostWriteFencedError,
    )
    const mini = new CompanyEventWriter(root, hostStore, 'mini', 2)
    expect(mini.append(transitionDraft(), 6_100)).toMatchObject({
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
    expect(() => writer.append(transitionDraft(), 1_100)).toThrow(
      CompanySequenceStoreError,
    )
    expect(existsSync(`${paths.sequenceState}.lock`)).toBe(false)
  })

  it('refuses a second sequence writer while lock is held', () => {
    const { root, paths, hostStore } = fixture()
    mkdirSync(`${paths.sequenceState}.lock`, { recursive: true })
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    expect(() => writer.append(transitionDraft(), 1_100)).toThrow(
      CompanySequenceStoreError,
    )
  })

  it('replays a crash after authoritative intent commit without duplication', () => {
    const { root, paths, hostStore } = fixture()
    const intents = new CompanyWorkerIntentSpool(join(root, 'worker-intents'))
    const intent = workerIntent()
    intents.enqueue(intent)
    mkdirSync(paths.eventHistory, { recursive: true })
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    expect(() => writer.ingestWorkerIntent(intent, intents, 1_100)).toThrow()
    expect(intents.pending()).toEqual([intent])
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      1,
    )

    rmSync(paths.eventHistory, { recursive: true })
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
    const intents = new CompanyWorkerIntentSpool(join(root, 'worker-intents'))
    const first = workerIntent()
    intents.enqueue(first)
    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    writer.ingestWorkerIntent(first, intents, 1_100)
    const conflict = workerIntent({
      payload: {
        from: 'pm_review',
        to: 'rework',
        revision: 1,
        reason: 'changed',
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
    const intents = new CompanyWorkerIntentSpool(join(root, 'worker-intents'))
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
        { ...workerIntent(), workerId: 'mini', actorId: 'mini' },
        intents,
        1_100,
      ),
    ).toThrow(InvalidCompanyWorkerIntentError)
    expect(intents.pending()).toEqual([])
  })

  it('records the five-role workflow and Mini final gate without duplicate replay', () => {
    const { root, paths, hostStore } = fixture()
    const intentSpool = new CompanyWorkerIntentSpool(
      join(root, 'five-role-intents'),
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
    const unsigned: Array<UnsignedCompanyWorkerIntentV1> = [
      {
        ...base,
        intentId: 'demo-builder-review-request',
        workerId: 'builder-mini',
        actorId: 'builder-mini',
        eventType: 'task.transitioned',
        payload: {
          from: 'working',
          to: 'review_requested',
          revision: 0,
          reason: null,
        },
      },
      {
        ...base,
        intentId: 'demo-reviewer-rework',
        workerId: 'reviewer-mini',
        actorId: 'reviewer-mini',
        eventType: 'review.rejected',
        payload: {
          stage: 'pm',
          revision: 1,
          reason: 'Require crash-safe idempotency evidence',
        },
      },
      {
        ...base,
        intentId: 'demo-research-evidence',
        workerId: 'researcher-mini',
        actorId: 'researcher-mini',
        eventType: 'handoff.created',
        payload: {
          fromNodeId: 'mini',
          toNodeId: 'mini',
          artifactRefs: ['evidence:primary-source-assessment'],
        },
      },
      {
        ...base,
        intentId: 'demo-builder-revision',
        workerId: 'builder-mini',
        actorId: 'builder-mini',
        eventType: 'task.transitioned',
        payload: {
          from: 'rework',
          to: 'review_requested',
          revision: 1,
          reason: null,
        },
      },
      {
        ...base,
        intentId: 'demo-reviewer-approve',
        workerId: 'reviewer-mini',
        actorId: 'reviewer-mini',
        eventType: 'review.approved',
        payload: { stage: 'pm', revision: 1 },
      },
      {
        ...base,
        intentId: 'demo-qa-evidence',
        workerId: 'qa-mini',
        actorId: 'qa-mini',
        eventType: 'handoff.created',
        payload: {
          fromNodeId: 'mini',
          toNodeId: 'mini',
          artifactRefs: ['test:13-of-13'],
        },
      },
      {
        ...base,
        intentId: 'demo-km-lineage',
        workerId: 'km-mini',
        actorId: 'km-mini',
        eventType: 'handoff.created',
        payload: {
          fromNodeId: 'mini',
          toNodeId: 'mini',
          artifactRefs: ['kanban:MINI-TEAM-004'],
        },
      },
    ]
    const intents = unsigned.map(signCompanyWorkerIntent)
    intents.forEach((intent, index) => {
      intentSpool.enqueue(intent)
      expect(
        writer.ingestWorkerIntent(intent, intentSpool, 1_100 + index),
      ).toMatchObject({ sequence: index + 1, actorId: intent.actorId })
    })
    expect(
      writer.append(
        {
          eventType: 'review.approved',
          actorId: 'mini',
          teamId: 'mini',
          nodeId: 'mini',
          taskId: base.taskId,
          runId: base.runId,
          occurredAt: '2026-07-12T16:46:00.000Z',
          payload: { stage: 'mini', revision: 1 },
        },
        1_200,
      ),
    ).toMatchObject({ sequence: 8, actorId: 'mini' })

    expect(intentSpool.pending()).toEqual([])
    expect(new CompanyEventSpool(paths.eventSpool).listPending()).toHaveLength(
      8,
    )
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(8)

    intentSpool.enqueue(intents[1])
    expect(
      writer.ingestWorkerIntent(intents[1], intentSpool, 1_300),
    ).toMatchObject({ sequence: 2, eventId: 'mac-studio:1:2' })
    expect(intentSpool.pending()).toEqual([])
    expect(
      readFileSync(paths.eventHistory, 'utf8').trim().split('\n'),
    ).toHaveLength(8)
  })
})
