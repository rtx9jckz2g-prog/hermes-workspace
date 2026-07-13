import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyCompanyBoardRegistry, fetchFleetSources } from './fleet-screen'

const base = {
  generatedAt: '2026-07-12T00:00:00.000Z',
  snapshotDirectory: '/safe',
  nodes: [],
  tasks: [],
  lineage: [],
}
const board = {
  schemaVersion: 1,
  companyId: 'minisoft-ai',
  generatedAt: '2026-07-12T00:00:00.000Z',
  writeEnabled: false,
  teams: [],
  workers: [],
  tasks: [],
  events: [],
  host: {
    mode: 'read_only',
    activeHost: null,
    leaseEpoch: null,
    leaseExpiresAt: null,
    failoverReady: false,
    pendingSync: 0,
  },
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Company Board registry projection', () => {
  it('uses canonical Board workers and roles without inventing activity', () => {
    const state = {
      ...base,
      nodes: [
        {
          id: 'mini',
          label: 'Mini',
          shortLabel: 'MINI',
          platform: 'macos',
          roomLabel: 'Mission Control',
          accent: 0,
          presence: 'online',
          lastSeen: '2026-07-12T00:00:00.000Z',
          source: 'local',
          gatewayHealthy: true,
          capabilities: [],
          metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
          agents: [],
        },
      ],
    }
    const projected = applyCompanyBoardRegistry(
      state as never,
      {
        ...board,
        workers: [
          {
            id: 'builder-mini',
            label: 'Codex Builder',
            teamId: 'mini',
            role: 'developer',
            expertise: [],
            capabilities: ['code'],
            runtime: 'Codex CLI',
            model: 'gpt-5.5',
            provider: 'openai-codex',
            homeNodeId: 'mini',
            executionNodeId: 'mini',
            managerWorkerId: 'mini',
            status: 'working',
            currentTaskId: 'page-round',
            lastSeen: null,
            onboardingCertifiedAt: null,
          },
        ],
        tasks: [
          {
            id: 'page-round',
            rootTaskId: 'page-round',
            parentTaskId: null,
            level: 'worker',
            source: 'recurring',
            title: 'Prepare evening page post',
            description: 'Recurring page operations round',
            teamId: 'mini',
            assignedWorkerId: 'builder-mini',
            createdBy: 'mini',
            originNodeId: 'mini',
            homeNodeId: 'mini',
            executionNodeId: 'mini',
            runtime: 'Hermes',
            model: null,
            provider: null,
            acceptanceCriteria: [],
            status: 'working',
            revision: 0,
            reviewReason: null,
            createdAt: '2026-07-12T00:00:00.000Z',
            updatedAt: '2026-07-12T00:01:00.000Z',
          },
        ],
      } as never,
    )
    expect(projected.nodes[0].agents).toMatchObject([
      {
        id: 'builder-mini',
        role: 'developer',
        activity: 'working',
        currentTaskId: 'page-round',
      },
    ])
    expect(projected.tasks).toMatchObject([
      {
        id: 'page-round',
        title: 'Prepare evening page post',
        status: 'in_progress',
        assignee: 'builder-mini',
      },
    ])
  })

  it('preserves approved, failed, and cancelled terminal task truth', () => {
    const terminalTask = {
      id: 'terminal-task',
      rootTaskId: 'terminal-task',
      parentTaskId: null,
      level: 'worker',
      source: 'dashboard',
      title: 'Terminal task',
      description: 'Terminal fixture',
      teamId: 'mini',
      assignedWorkerId: null,
      createdBy: 'mini',
      originNodeId: 'mini',
      homeNodeId: 'mini',
      executionNodeId: 'mini',
      runtime: null,
      model: null,
      provider: null,
      acceptanceCriteria: [],
      status: 'approved',
      revision: 1,
      reviewReason: null,
      createdAt: '2026-07-12T00:00:00.000Z',
      updatedAt: '2026-07-12T00:01:00.000Z',
    }
    const projected = applyCompanyBoardRegistry(
      base as never,
      {
        ...board,
        tasks: [
          terminalTask,
          { ...terminalTask, id: 'failed-task', status: 'failed' },
          { ...terminalTask, id: 'cancelled-task', status: 'cancelled' },
        ],
      } as never,
    )

    expect(projected.tasks.map((task) => task.status)).toEqual([
      'approved',
      'failed',
      'cancelled',
    ])
  })
})

describe('fetchFleetSources', () => {
  it('does not block Fleet and Board truth when an optional source hangs', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/fleet-state')
          return Promise.resolve(new Response(JSON.stringify(base)))
        if (url === '/api/company-board-state')
          return Promise.resolve(new Response(JSON.stringify(board)))
        if (url.includes('claude-tasks')) {
          return new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('aborted')),
            ),
          )
        }
        return Promise.resolve(new Response('{}'))
      }),
    )

    const result = fetchFleetSources()
    await vi.advanceTimersByTimeAsync(3_001)
    await expect(result).resolves.toMatchObject({ base, board, tasks: {} })
  })

  it('keeps the Fleet usable and marks Company Board unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input)
        if (url === '/api/fleet-state')
          return Promise.resolve(new Response(JSON.stringify(base)))
        if (url === '/api/company-board-state')
          return Promise.resolve(
            new Response(JSON.stringify({ ok: false }), { status: 503 }),
          )
        return Promise.resolve(new Response('{}'))
      }),
    )

    await expect(fetchFleetSources()).resolves.toMatchObject({
      base,
      boardAvailable: false,
      board: {
        writeEnabled: false,
        workers: [],
        tasks: [],
        host: { mode: 'unavailable' },
      },
    })
  })
})
