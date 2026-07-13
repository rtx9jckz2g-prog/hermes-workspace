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
    const projected = applyCompanyBoardRegistry(state as never, {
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
          status: 'ready',
          currentTaskId: null,
          lastSeen: null,
          onboardingCertifiedAt: null,
        },
      ],
    } as never)
    expect(projected.nodes[0].agents).toMatchObject([
      { id: 'builder-mini', role: 'developer', activity: 'idle' },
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
})
