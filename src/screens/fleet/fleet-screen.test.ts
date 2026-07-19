import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyCompanyBoardRegistry,
  buildFleetOfficeProjection,
  combineFleetSources,
  companyRouteIsLive,
  fetchFleetCriticalSources,
  fetchFleetOptionalSources,
  reconcileFleetSelection,
} from './fleet-screen'
import { mergeFleetSources } from '@/lib/fleet-state'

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
  vi.restoreAllMocks()
})

describe('Company Board route freshness', () => {
  const now = Date.parse('2026-07-19T00:02:00.000Z')
  const route = {
    schemaVersion: 1,
    resolvedAt: '2026-07-19T00:01:00.000Z',
    reason: 'lease-holder-ready',
    readCandidates: [],
    writeTarget: null,
  } as const

  it('accepts only a live route observation', () => {
    expect(companyRouteIsLive(route as never, now)).toBe(true)
    expect(companyRouteIsLive({ ...route, resolvedAt: '2026-07-18T23:00:00.000Z' } as never, now)).toBe(false)
    expect(companyRouteIsLive({ ...route, resolvedAt: 'invalid' } as never, now)).toBe(false)
    expect(companyRouteIsLive({ ...route, resolvedAt: '2026-07-19T00:08:00.001Z' } as never, now)).toBe(false)
    expect(companyRouteIsLive(null, now)).toBe(false)
  })
})

describe('Company Board registry projection', () => {
  it('uses one clock observation across Board projection and source classification', () => {
    const generatedAt = '2026-07-12T00:00:00.000Z'
    const generatedMs = Date.parse(generatedAt)
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(generatedMs + 119_999)
      .mockReturnValueOnce(generatedMs + 120_001)
    const result = buildFleetOfficeProjection({
      base: {
        ...base,
        generatedAt,
        tasks: [
          {
            id: 'runtime',
            title: 'Runtime task',
            status: 'in_progress',
            assignee: 'mini',
            createdBy: 'mini',
            nodeId: 'mini',
            updatedAt: generatedAt,
          },
        ],
      },
      swarm: {},
      tasks: {},
      metrics: {},
      board: {
        ...board,
        generatedAt,
        tasks: ['board-1', 'board-2'].map((id) => ({
          id,
          title: id,
          status: 'working',
          assignedWorkerId: 'mini',
          createdBy: 'mini',
          executionNodeId: 'mini',
          updatedAt: generatedAt,
        })),
      },
      boardAvailable: true,
      sourceAvailability: { swarm: false, tasks: false, metrics: false },
      sourceEvidence: {
        fleet: { available: true, timestamp: generatedAt, error: null },
        board: { available: true, timestamp: generatedAt, error: null },
        swarm: { available: false, timestamp: null, error: 'unavailable' },
        tasks: { available: false, timestamp: null, error: 'unavailable' },
        metrics: { available: false, timestamp: null, error: 'unavailable' },
      },
    } as never)

    expect(now).toHaveBeenCalledTimes(1)
    expect(result.viewModel.sources.board.status).toBe('live')
    expect(result.viewModel.activeTaskCount).toBe(2)
  })

  it('does not let a stale Board snapshot overwrite fresher runtime workers or tasks', () => {
    const current = {
      id: 'builder-mini',
      label: 'Live Runtime Builder',
      role: 'Runtime developer',
      runtime: 'Hermes worker',
      model: 'runtime-model',
      provider: 'runtime-provider',
      nodeId: 'mini',
      activity: 'working',
      currentTaskId: 'runtime-task',
      capabilities: ['runtime-code'],
      lastSeen: '2026-07-12T02:00:00.000Z',
    }
    const state = {
      ...base,
      generatedAt: current.lastSeen,
      nodes: [
        {
          id: 'mini',
          label: 'Mini',
          shortLabel: 'MINI',
          platform: 'macos',
          roomLabel: 'Mission Control',
          accent: 0,
          presence: 'online',
          lastSeen: current.lastSeen,
          source: 'local',
          gatewayHealthy: true,
          capabilities: [],
          metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
          agents: [current],
        },
      ],
      tasks: [
        {
          id: 'runtime-task',
          title: 'Live runtime task',
          status: 'in_progress',
          assignee: 'builder-mini',
          createdBy: 'mini',
          nodeId: 'mini',
          updatedAt: current.lastSeen,
        },
      ],
    }
    const staleWorker = {
      id: 'builder-mini',
      label: 'Stale Registry Builder',
      teamId: 'mini',
      role: 'developer',
      expertise: [],
      capabilities: ['stale-code'],
      runtime: 'Stale runtime',
      model: 'stale-model',
      provider: 'stale-provider',
      homeNodeId: 'mini',
      executionNodeId: 'mini',
      managerWorkerId: 'mini',
      status: 'ready',
      currentTaskId: 'stale-task',
      lastSeen: '2026-07-12T00:00:00.000Z',
      onboardingCertifiedAt: '2026-07-11T00:00:00.000Z',
    }
    const staleTask = {
      id: 'stale-task',
      rootTaskId: 'stale-task',
      parentTaskId: null,
      level: 'worker',
      source: 'dashboard',
      title: 'Stale Board task',
      description: '',
      teamId: 'mini',
      assignedWorkerId: 'builder-mini',
      createdBy: 'mini',
      originNodeId: 'mini',
      homeNodeId: 'mini',
      executionNodeId: 'mini',
      runtime: null,
      model: null,
      provider: null,
      acceptanceCriteria: [],
      status: 'working',
      revision: 0,
      reviewReason: null,
      createdAt: '2026-07-12T00:00:00.000Z',
      updatedAt: '2026-07-12T00:00:00.000Z',
    }

    expect(
      applyCompanyBoardRegistry(
        state as never,
        {
          ...board,
          generatedAt: '2026-07-12T00:00:00.000Z',
          workers: [staleWorker],
          tasks: [staleTask],
        } as never,
        Date.parse(current.lastSeen),
      ),
    ).toEqual(state)
  })

  it('keeps the newer runtime heartbeat when a fresh Board worker is older', () => {
    const runtimeLastSeen = '2026-07-12T02:00:00.000Z'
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
          lastSeen: runtimeLastSeen,
          source: 'local',
          gatewayHealthy: true,
          capabilities: [],
          metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
          agents: [
            {
              id: 'builder-mini',
              label: 'Runtime Builder',
              role: 'Developer',
              runtime: 'Hermes worker',
              model: 'runtime-model',
              provider: 'runtime-provider',
              nodeId: 'mini',
              activity: 'working',
              currentTaskId: 'runtime-task',
              capabilities: ['code'],
              lastSeen: runtimeLastSeen,
            },
          ],
        },
      ],
    }
    const projected = applyCompanyBoardRegistry(
      state as never,
      {
        ...board,
        generatedAt: runtimeLastSeen,
        workers: [
          {
            id: 'builder-mini',
            label: 'Registry Builder',
            teamId: 'mini',
            role: 'developer',
            expertise: [],
            capabilities: ['code'],
            runtime: 'Codex CLI',
            model: 'registry-model',
            provider: 'openai-codex',
            homeNodeId: 'mini',
            executionNodeId: 'mini',
            managerWorkerId: 'mini',
            status: 'ready',
            currentTaskId: null,
            lastSeen: '2026-07-12T01:59:00.000Z',
            onboardingCertifiedAt: '2026-07-11T00:00:00.000Z',
          },
        ],
      } as never,
      Date.parse(runtimeLastSeen),
    )

    expect(projected.nodes[0].agents[0]).toMatchObject({
      activity: 'working',
      currentTaskId: 'runtime-task',
      lastSeen: runtimeLastSeen,
    })
  })

  it('projects live assigned rework task truth into worker activity', () => {
    const observedAt = '2026-07-12T02:00:00.000Z'
    const projected = applyCompanyBoardRegistry(
      {
        ...base,
        generatedAt: observedAt,
        nodes: [
          {
            id: 'mini',
            label: 'Mini',
            shortLabel: 'MINI',
            platform: 'macos',
            roomLabel: 'Mission Control',
            accent: 0,
            presence: 'online',
            lastSeen: observedAt,
            source: 'local',
            gatewayHealthy: true,
            capabilities: [],
            metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
            agents: [],
          },
        ],
      } as never,
      {
        ...board,
        generatedAt: observedAt,
        workers: [
          {
            id: 'builder-mini',
            label: 'Builder',
            teamId: 'mini',
            role: 'developer',
            expertise: [],
            capabilities: ['code'],
            runtime: 'Codex CLI',
            model: 'test-model',
            provider: 'openai-codex',
            homeNodeId: 'mini',
            executionNodeId: 'mini',
            managerWorkerId: 'mini',
            status: 'working',
            currentTaskId: 'rework-task',
            lastSeen: observedAt,
            onboardingCertifiedAt: observedAt,
          },
        ],
        tasks: [
          {
            id: 'rework-task',
            assignedWorkerId: 'builder-mini',
            status: 'rework',
            updatedAt: observedAt,
          },
        ],
      } as never,
      Date.parse(observedAt),
    )

    expect(projected.nodes[0].agents[0]).toMatchObject({
      id: 'builder-mini',
      activity: 'reworking',
      currentTaskId: 'rework-task',
    })
  })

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
      Date.parse(board.generatedAt),
    )
    expect(projected.nodes[0].agents).toMatchObject([
      {
        id: 'builder-mini',
        role: 'developer',
        activity: 'unknown',
        currentTaskId: 'page-round',
        lastSeen: null,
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

  it('preserves runtime-only Mini workers through the complete merge pipeline', () => {
    const runtimeOnly = {
      id: 'runtime-only',
      label: 'Observed Runtime Worker',
      role: 'Developer',
      runtime: 'Hermes worker',
      model: 'gpt-5.6-sol',
      provider: 'openai-codex',
      nodeId: 'mini',
      activity: 'working',
      currentTaskId: 'runtime-task',
      capabilities: ['code'],
      lastSeen: '2026-07-12T00:00:00.000Z',
    }
    const source = {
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
          schedulers: [],
          usage: {
            status: 'unavailable',
            collectedAt: null,
            windowDays: 30,
            provenance: 'unavailable',
            sessions: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            apiCalls: 0,
            models: [],
          },
          agents: [runtimeOnly],
        },
      ],
    }

    const merged = mergeFleetSources(
      source as never,
      { workers: [{ workerId: 'configured', humanLabel: 'Configured' }] },
      null,
      null,
    )
    const projected = applyCompanyBoardRegistry(merged, board as never)

    expect(projected.nodes[0].agents.map((agent) => agent.id)).toEqual([
      'runtime-only',
      'mini',
      'configured',
    ])
    expect(projected.nodes[0].agents[0]).toEqual(runtimeOnly)
  })

  it('reconciles known Swarm aliases into six canonical Mini workers and retains unknown runtime workers', () => {
    const canonicalWorkers = [
      ['mini', 'Mini'],
      ['builder-mini', 'Builder'],
      ['reviewer-mini', 'Reviewer'],
      ['qa-mini', 'QA'],
      ['researcher-mini', 'Researcher'],
      ['km-mini', 'Knowledge manager'],
    ].map(([id, label]) => ({
      id,
      label,
      teamId: 'mini',
      role: id === 'mini' ? 'pm' : 'developer',
      expertise: [],
      capabilities: [],
      runtime: 'Hermes',
      model: 'board-model',
      provider: 'board-provider',
      homeNodeId: 'mini',
      executionNodeId: 'mini',
      managerWorkerId: 'mini',
      status: 'ready',
      currentTaskId: null,
      lastSeen: null,
      onboardingCertifiedAt: null,
    }))
    const runtimeAgents = [
      ['km-agent', 'km-mini'],
      ['qa', 'qa-mini'],
      ['researcher', 'researcher-mini'],
      ['reviewer', 'reviewer-mini'],
      ['future-worker', 'future-worker'],
    ].map(([id, taskId]) => ({
      id,
      label: `Runtime ${id}`,
      role: 'Runtime worker',
      runtime: 'Hermes worker',
      model: 'runtime-model',
      provider: 'runtime-provider',
      nodeId: 'mini',
      activity: 'working',
      currentTaskId: taskId,
      capabilities: ['runtime-proof'],
      lastSeen: '2026-07-12T00:00:00.000Z',
    }))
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
          agents: runtimeAgents,
        },
      ],
    }

    const projected = applyCompanyBoardRegistry(
      state as never,
      { ...board, workers: canonicalWorkers } as never,
      Date.parse('2026-07-12T00:00:30.000Z'),
    )
    const agents = projected.nodes[0].agents

    expect(agents).toHaveLength(7)
    expect(agents.slice(0, 6).map((agent) => agent.id)).toEqual(
      canonicalWorkers.map((worker) => worker.id),
    )
    expect(agents.filter((agent) => agent.id === 'qa-mini')).toHaveLength(1)
    expect(agents.find((agent) => agent.id === 'qa-mini')).toMatchObject({
      activity: 'working',
      currentTaskId: 'qa-mini',
      lastSeen: '2026-07-12T00:00:00.000Z',
    })
    expect(agents.at(-1)).toMatchObject({
      id: 'future-worker',
      currentTaskId: 'future-worker',
    })
  })

  it('retains runtime-only workers instead of replacing the live roster', () => {
    const liveAgent = {
      id: 'runtime-only',
      label: 'Runtime Worker',
      role: 'Developer',
      runtime: 'Hermes worker',
      model: 'gpt-5.6-sol',
      provider: 'openai-codex',
      nodeId: 'mini',
      activity: 'working',
      currentTaskId: 'runtime-task',
      capabilities: ['code'],
      lastSeen: '2026-07-12T00:00:00.000Z',
    }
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
          agents: [liveAgent],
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
            label: 'Builder',
            teamId: 'mini',
            role: 'developer',
            expertise: [],
            capabilities: ['code'],
            runtime: 'Codex CLI',
            model: 'gpt-5.6-sol',
            provider: 'openai-codex',
            homeNodeId: 'mini',
            executionNodeId: 'mini',
            managerWorkerId: 'mini',
            status: 'ready',
            currentTaskId: null,
            lastSeen: null,
            onboardingCertifiedAt: null,
          },
        ],
      } as never,
      Date.parse(board.generatedAt),
    )

    expect(projected.nodes[0].agents.map((agent) => agent.id)).toEqual([
      'builder-mini',
      'runtime-only',
    ])
    expect(projected.nodes[0].agents[1]).toEqual(liveAgent)
  })

  it('reselects a valid worker when a refresh removes the prior selection', () => {
    const state = {
      ...base,
      nodes: [
        {
          id: 'mini',
          agents: [{ id: 'mini' }, { id: 'builder-mini' }],
        },
      ],
    }
    expect(
      reconcileFleetSelection(state as never, 'mini', 'removed-worker'),
    ).toEqual({ selectedNodeId: 'mini', selectedAgentId: 'mini' })
  })

  it('keeps an empty dynamic team selectable without inventing a worker', () => {
    const state = {
      ...base,
      nodes: [{ id: 'mini', agents: [] }],
    }
    expect(
      reconcileFleetSelection(state as never, 'mini', 'removed-worker'),
    ).toEqual({ selectedNodeId: 'mini', selectedAgentId: null })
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
      Date.parse(board.generatedAt),
    )

    expect(projected.tasks.map((task) => task.status)).toEqual([
      'approved',
      'failed',
      'cancelled',
    ])
  })
})

async function fetchAllFleetSources() {
  const critical = await fetchFleetCriticalSources()
  return combineFleetSources(critical, await fetchFleetOptionalSources())
}

describe('Fleet source fetches', () => {
  it('publishes Fleet, Board, and route truth before starting optional collectors', async () => {
    const calls: Array<string> = []
    let resolveBoard!: (response: Response) => void
    const boardResponse = new Promise<Response>((resolve) => {
      resolveBoard = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input)
        calls.push(url)
        if (url === '/api/fleet-state')
          return Promise.resolve(new Response(JSON.stringify(base)))
        if (url === '/api/company-board-state') return boardResponse
        if (url === '/api/company-board-route')
          return Promise.resolve(new Response('{}'))
        return Promise.resolve(new Response('{}'))
      }),
    )

    const result = fetchFleetCriticalSources()
    await Promise.resolve()
    expect(calls).toEqual([
      '/api/fleet-state',
      '/api/company-board-state',
      '/api/company-board-route',
    ])

    resolveBoard(new Response(JSON.stringify(board)))
    await expect(result).resolves.toMatchObject({ boardAvailable: true, board })
    expect(calls).toEqual([
      '/api/fleet-state',
      '/api/company-board-state',
      '/api/company-board-route',
    ])

    await expect(fetchFleetOptionalSources()).resolves.toMatchObject({
      sourceAvailability: { swarm: true, tasks: true, metrics: true },
    })
    expect(calls).toEqual([
      '/api/fleet-state',
      '/api/company-board-state',
      '/api/company-board-route',
      '/api/swarm-health',
      '/api/claude-tasks?include_done=true',
      '/api/system-metrics',
    ])
  })

  it('bounds the mandatory Fleet request and can project critical truth while optional signals are pending', async () => {
    let fleetSignal: AbortSignal | null = null
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/fleet-state') {
          fleetSignal = init?.signal ?? null
          return Promise.resolve(new Response(JSON.stringify(base)))
        }
        if (url === '/api/company-board-state')
          return Promise.resolve(new Response(JSON.stringify(board)))
        return Promise.resolve(new Response('{}'))
      }),
    )

    const critical = await fetchFleetCriticalSources()
    expect(fleetSignal).toBeInstanceOf(AbortSignal)
    const combined = combineFleetSources(critical, null)
    expect(combined).toMatchObject({
      board,
      boardAvailable: true,
      sourceAvailability: { swarm: false, tasks: false, metrics: false },
      sourceEvidence: {
        fleet: { available: true },
        board: { available: true },
        swarm: { available: false, error: 'signal pending' },
      },
    })
    expect(buildFleetOfficeProjection(combined).state).toBeDefined()
  })

  it('preserves stale-success timestamps instead of calling sources current', async () => {
    vi.useFakeTimers()
    vi.setSystemTime('2026-07-14T12:00:00Z')
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input)
        if (url === '/api/fleet-state')
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ...base,
                generatedAt: '2026-07-14T11:00:00Z',
              }),
            ),
          )
        if (url === '/api/company-board-state')
          return Promise.resolve(
            new Response(
              JSON.stringify({ ...board, generatedAt: '2026-07-14T11:00:00Z' }),
            ),
          )
        if (url === '/api/swarm-health')
          return Promise.resolve(
            new Response(
              JSON.stringify({ checkedAt: Date.parse('2026-07-14T11:00:00Z') }),
            ),
          )
        if (url.includes('claude-tasks'))
          return Promise.resolve(
            new Response(
              JSON.stringify({
                tasks: [],
                checkedAt: Date.parse('2026-07-14T11:00:00Z'),
              }),
            ),
          )
        return Promise.resolve(
          new Response(
            JSON.stringify({ checkedAt: Date.parse('2026-07-14T11:00:00Z') }),
          ),
        )
      }),
    )

    const result = await fetchAllFleetSources()
    expect(result.sourceEvidence).toMatchObject({
      fleet: { available: true, timestamp: '2026-07-14T11:00:00Z' },
      board: { available: true, timestamp: '2026-07-14T11:00:00Z' },
      swarm: { available: true, timestamp: Date.parse('2026-07-14T11:00:00Z') },
      tasks: { available: true, timestamp: Date.parse('2026-07-14T11:00:00Z') },
      metrics: {
        available: true,
        timestamp: Date.parse('2026-07-14T11:00:00Z'),
      },
    })
  })

  it('preserves Fleet and Board truth after the bounded optional-source budget', async () => {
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

    const result = fetchAllFleetSources()
    await vi.advanceTimersByTimeAsync(3_001)
    await expect(result).resolves.toMatchObject({
      base,
      board,
      tasks: {},
      sourceAvailability: { swarm: true, tasks: false, metrics: true },
    })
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

    await expect(fetchAllFleetSources()).resolves.toMatchObject({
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
