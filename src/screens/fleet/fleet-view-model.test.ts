import { describe, expect, it } from 'vitest'
import { buildFleetViewModel } from './fleet-view-model'

const node = (overrides: Record<string, unknown> = {}) => ({
  id: 'mini',
  label: 'Mini',
  shortLabel: 'MINI',
  platform: 'macos',
  roomLabel: 'Mission Control',
  accent: 0,
  presence: 'online',
  lastSeen: '2026-07-14T11:59:30Z',
  source: 'local',
  gatewayHealthy: true,
  capabilities: [],
  metrics: { cpuPercent: 1, memoryPercent: 2, diskPercent: 3 },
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
  agents: [],
  ...overrides,
})

const board = (statuses: Array<string>) => ({
  generatedAt: '2026-07-14T12:00:00Z',
  tasks: statuses.map((status, index) => ({ id: String(index), status })),
  writeEnabled: false,
})

describe('Fleet truthful view model', () => {
  it('carries deterministic status, timestamp, age, and error for every source', () => {
    const now = Date.parse('2026-07-14T12:00:00Z')
    const result = buildFleetViewModel(
      {
        generatedAt: '2026-07-14T11:59:30Z',
        nodes: [node()],
        tasks: [],
        lineage: [],
        snapshotDirectory: '',
      } as never,
      board([]) as never,
      now,
      {
        fleet: {
          available: true,
          timestamp: '2026-07-14T11:59:30Z',
          error: null,
        },
        board: {
          available: true,
          timestamp: '2026-07-14T11:00:00Z',
          error: null,
        },
        swarm: {
          available: false,
          timestamp: '2026-07-14T11:30:00Z',
          error: 'HTTP 503',
        },
        tasks: { available: true, timestamp: null, error: null },
        metrics: {
          available: true,
          timestamp: '2026-07-14T11:59:00Z',
          error: null,
        },
      } as never,
    )

    expect(result.sources).toMatchObject({
      fleet: {
        status: 'live',
        timestamp: '2026-07-14T11:59:30Z',
        ageMs: 30_000,
        error: null,
      },
      board: {
        status: 'stale',
        timestamp: '2026-07-14T11:00:00Z',
        ageMs: 3_600_000,
        error: null,
      },
      swarm: {
        status: 'unavailable',
        timestamp: '2026-07-14T11:30:00Z',
        ageMs: 1_800_000,
        error: 'HTTP 503',
      },
      tasks: {
        status: 'unavailable',
        timestamp: null,
        ageMs: null,
        error: 'Timestamp not reported',
      },
      metrics: {
        status: 'live',
        timestamp: '2026-07-14T11:59:00Z',
        ageMs: 60_000,
        error: null,
      },
    })
  })

  it('counts only non-terminal board tasks as active', () => {
    const result = buildFleetViewModel(
      {
        generatedAt: '2026-07-14T12:00:00Z',
        nodes: [node()],
        tasks: [],
        lineage: [],
        snapshotDirectory: '',
      } as never,
      board(['working', 'approved', 'done', 'failed', 'cancelled']) as never,
      Date.parse('2026-07-14T12:00:00Z'),
    )
    expect(result.activeTaskCount).toBe(1)
  })

  it('does not count stale Board tasks as operationally active', () => {
    const result = buildFleetViewModel(
      {
        generatedAt: '2026-07-14T12:00:00Z',
        nodes: [node()],
        tasks: [
          {
            id: 'runtime-task',
            status: 'in_progress',
          },
        ],
        lineage: [],
        snapshotDirectory: '',
      } as never,
      {
        ...board(['working', 'working']),
        generatedAt: '2026-07-14T10:00:00Z',
      } as never,
      Date.parse('2026-07-14T12:00:00Z'),
    )

    expect(result.sources.board.status).toBe('stale')
    expect(result.activeTaskCount).toBe(1)
  })

  it('exposes source availability and heartbeat freshness without promoting stale nodes', () => {
    const result = buildFleetViewModel(
      {
        generatedAt: '2026-07-14T12:00:00Z',
        nodes: [
          node(),
          node({
            id: 'ice',
            source: 'snapshot',
            presence: 'stale',
            lastSeen: '2026-07-14T11:00:00Z',
          }),
          node({
            id: 'mac-studio',
            source: 'manifest',
            presence: 'offline',
            lastSeen: null,
          }),
        ],
        tasks: [],
        lineage: [],
        snapshotDirectory: '',
      } as never,
      board([]) as never,
      Date.parse('2026-07-14T12:00:00Z'),
    )
    expect(
      result.nodes.map(({ sourceHealth, freshness, isLive }) => ({
        sourceHealth,
        freshness,
        isLive,
      })),
    ).toEqual([
      { sourceHealth: 'healthy', freshness: 'live', isLive: true },
      { sourceHealth: 'degraded', freshness: 'stale', isLive: false },
      { sourceHealth: 'unavailable', freshness: 'unknown', isLive: false },
    ])
  })

  it('degrades source health when optional runtime truth is unavailable', () => {
    const result = buildFleetViewModel(
      {
        generatedAt: '2026-07-14T12:00:00Z',
        nodes: [node()],
        tasks: [],
        lineage: [],
        snapshotDirectory: '',
      } as never,
      board([]) as never,
      Date.parse('2026-07-14T12:00:00Z'),
      { swarm: false, tasks: false, metrics: true },
    )
    expect(result.nodes[0]).toMatchObject({
      sourceHealth: 'degraded',
      unavailableSources: ['swarm', 'tasks'],
    })
  })
})
