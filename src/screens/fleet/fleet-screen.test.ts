import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ModelUsageObservatory,
  SchedulerObservatory,
  applyCompanyBoardRegistry,
  fetchFleetSources,
} from './fleet-screen'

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
    } as never)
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
})

describe('ModelUsageObservatory', () => {
  it('shows reported team totals separately from account-wide quota', () => {
    const usage = {
      status: 'ok',
      collectedAt: '2026-07-12T00:00:00Z',
      windowDays: 30,
      provenance: 'reported',
      sessions: 2,
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 3000,
      cacheWriteTokens: 20,
      reasoningTokens: 50,
      apiCalls: 12,
      models: [{
        model: 'gpt-test',
        provider: 'codex',
        sessions: 2,
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 3000,
        cacheWriteTokens: 20,
        reasoningTokens: 50,
        apiCalls: 12,
      }],
    }
    const node = (id: string, shortLabel: string) => ({
      id,
      label: shortLabel,
      shortLabel,
      platform: id === 'ice' ? 'windows' : 'macos',
      roomLabel: 'Ops',
      accent: 0,
      presence: 'online',
      lastSeen: '2026-07-12T00:00:00Z',
      source: 'snapshot',
      gatewayHealthy: true,
      capabilities: [],
      metrics: { cpuPercent: 1, memoryPercent: 2, diskPercent: 3 },
      schedulers: [],
      usage,
      agents: [],
    })
    const html = renderToStaticMarkup(createElement(ModelUsageObservatory, {
      state: { ...base, nodes: [node('mini', 'MINI'), node('mac-studio', 'MAC STUDIO'), node('ice', 'ICE')] } as never,
      providerUsage: {
        ok: true,
        updatedAt: 1,
        providers: [{
          provider: 'codex',
          displayName: 'Codex',
          status: 'ok',
          plan: 'Pro',
          updatedAt: 1,
          lines: [{ type: 'progress', label: 'Session', used: 18, limit: 100, format: 'percent' }],
        }],
      },
    }))
    expect(html).toContain('MODEL USAGE OBSERVATORY')
    expect(html).toContain('Non-cache tokens · 30d')
    expect(html).toContain('Cache W')
    expect(html).toContain('gpt-test')
    expect(html).toContain('ACCOUNT QUOTA · CODEX')
    expect(html).toContain('not allocated to a team')
    expect(html).toContain('18%')
  })
})

describe('SchedulerObservatory', () => {
  it('shows Hermes, OpenClaw, and Windows schedules with last and next run truth', () => {
    const makeNode = (id: string, shortLabel: string, platform: string, schedulers: Array<unknown>) => ({
      id,
      label: shortLabel,
      shortLabel,
      platform,
      roomLabel: 'Ops',
      accent: 0,
      presence: 'online',
      lastSeen: '2026-07-13T12:00:00Z',
      source: 'snapshot',
      gatewayHealthy: true,
      capabilities: [],
      metrics: { cpuPercent: 1, memoryPercent: 2, diskPercent: 3 },
      schedulers,
      agents: [],
    })
    const scheduler = (kind: string, label: string, teamId: string, name: string) => ({
      kind,
      label,
      status: 'ok',
      collectedAt: '2026-07-13T12:00:00Z',
      jobs: [{
        id: `${kind}-1`,
        name,
        teamId,
        scheduler: kind,
        schedule: '0 8 * * *',
        enabled: true,
        state: 'scheduled',
        lastRunAt: '2026-07-13T01:00:00Z',
        nextRunAt: '2026-07-14T01:00:00Z',
        lastStatus: 'ok',
      }],
    })
    const state = {
      ...base,
      nodes: [
        makeNode('mini', 'MINI', 'macos', [scheduler('hermes-cron', 'Hermes Cron', 'mini', 'Page Ops')]),
        makeNode('mac-studio', 'MAC STUDIO', 'macos', []),
        makeNode('ice', 'ICE', 'windows', [
          scheduler('openclaw-cron', 'OpenClaw Cron', 'ice', 'Market watch'),
          scheduler('windows-task-scheduler', 'Windows Task Scheduler', 'ice', 'Gateway watchdog'),
        ]),
      ],
    }
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, { state: state as never }),
    )
    expect(html).toContain('SCHEDULER OBSERVATORY')
    expect(html).toContain('Page Ops')
    expect(html).toContain('OpenClaw Cron')
    expect(html).toContain('Windows Task Scheduler')
    expect(html).toContain('LAST')
    expect(html).toContain('NEXT')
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
