import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from './company-board-paths'
import {
  InvalidCompanyBoardStoreError,
  readCompanyEvents,
  readCompanyTasks,
} from './company-board-store'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import type { CompanyTask } from '../lib/company-board-types'

function root() {
  return mkdtempSync(join(tmpdir(), 'company-board-store-'))
}

function task(overrides: Partial<CompanyTask> = {}): CompanyTask {
  return {
    id: 'task-1',
    rootTaskId: 'task-1',
    parentTaskId: null,
    level: 'company',
    source: 'dashboard',
    title: 'Build Company AI Board',
    description: '',
    teamId: 'mini',
    assignedWorkerId: 'mini',
    createdBy: 'mini',
    originNodeId: 'mini',
    homeNodeId: 'mini',
    executionNodeId: 'mini',
    runtime: null,
    model: null,
    provider: null,
    acceptanceCriteria: ['reviewed'],
    status: 'queued',
    revision: 0,
    reviewReason: null,
    createdAt: '2026-07-11T01:00:00.000Z',
    updatedAt: '2026-07-11T01:00:00.000Z',
    ...overrides,
  }
}

describe('Company Board durable read model', () => {
  it('returns empty collections when state has not been created', () => {
    const workspaceStateDir = root()
    expect(readCompanyTasks(workspaceStateDir)).toEqual([])
    expect(readCompanyEvents(workspaceStateDir)).toEqual([])
  })

  it('loads validated task snapshots and authoritative event history', () => {
    const workspaceStateDir = root()
    const paths = getCompanyBoardPaths(workspaceStateDir)
    mkdirSync(paths.root, { recursive: true })
    writeFileSync(
      paths.taskStore,
      `${JSON.stringify({ schemaVersion: 1, tasks: [task()] })}\n`,
      { mode: 0o600 },
    )
    const hostStore = new CompanyHostControlStore(paths.hostControl)
    hostStore.claim('mac-studio', 1_000, 5_000)
    const writer = new CompanyEventWriter(
      workspaceStateDir,
      hostStore,
      'mac-studio',
      1,
    )
    writer.append(
      {
        eventType: 'task.created',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'task-1',
        runId: null,
        payload: {
          level: 'company',
          parentTaskId: null,
          source: 'dashboard',
          title: 'AI Board',
        },
      },
      1_100,
    )

    expect(readCompanyTasks(workspaceStateDir)).toEqual([task()])
    expect(readCompanyEvents(workspaceStateDir)).toMatchObject([
      { eventType: 'task.created', sequence: 1, taskId: 'task-1' },
    ])
  })

  it('fails closed for duplicate tasks or malformed history', () => {
    const workspaceStateDir = root()
    const paths = getCompanyBoardPaths(workspaceStateDir)
    mkdirSync(paths.root, { recursive: true })
    writeFileSync(
      paths.taskStore,
      JSON.stringify({ schemaVersion: 1, tasks: [task(), task()] }),
    )
    expect(() => readCompanyTasks(workspaceStateDir)).toThrow(
      InvalidCompanyBoardStoreError,
    )

    writeFileSync(paths.eventHistory, '{broken}\n')
    expect(() => readCompanyEvents(workspaceStateDir)).toThrow(
      InvalidCompanyBoardStoreError,
    )
  })
})
