import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
  CompanyEventWriter,
  CompanySequenceStoreError,
} from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'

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
})
