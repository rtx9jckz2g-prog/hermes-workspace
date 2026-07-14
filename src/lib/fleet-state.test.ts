import { describe, expect, it } from 'vitest'
import {
  FLEET_NODE_MANIFEST,
  applyNodeSnapshot,
  isTerminalFleetTaskStatus,
  mergeFleetSources,
  presenceFromLastSeen,
  projectLiveModelUsage,
} from './fleet-state'
import type { FleetState } from './fleet-types'

function baseState(): FleetState {
  return {
    generatedAt: new Date(0).toISOString(),
    snapshotDirectory: '/tmp/fleet',
    nodes: FLEET_NODE_MANIFEST.map((node) => ({
      ...node,
      agents: [...node.agents],
    })),
    tasks: [],
    lineage: [],
  }
}

describe('fleet state', () => {
  it('classifies online, stale, offline, and unknown snapshots', () => {
    const now = Date.parse('2026-07-10T12:00:00Z')
    expect(presenceFromLastSeen('2026-07-10T11:59:30Z', now)).toBe('online')
    expect(presenceFromLastSeen('2026-07-10T08:00:00Z', now)).toBe('stale')
    expect(presenceFromLastSeen('2026-07-08T08:00:00Z', now)).toBe('offline')
    expect(presenceFromLastSeen('2026-07-10T12:06:00Z', now)).toBe('unknown')
    expect(presenceFromLastSeen(null, now)).toBe('unknown')
  })

  it('fails model usage closed when stale, offline, or future-skewed', () => {
    const now = Date.parse('2026-07-10T12:00:00Z')
    const usage = (collectedAt: string) => ({
      status: 'ok' as const,
      collectedAt,
      windowDays: 30 as const,
      provenance: 'reported' as const,
      sessions: 2,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheWriteTokens: 4,
      reasoningTokens: 5,
      apiCalls: 6,
      models: [],
    })
    expect(
      projectLiveModelUsage(usage('2026-07-10T11:59:30Z'), 'online', now)
        .status,
    ).toBe('ok')
    for (const projected of [
      projectLiveModelUsage(usage('2026-07-10T11:57:00Z'), 'stale', now),
      projectLiveModelUsage(usage('2026-07-09T11:00:00Z'), 'offline', now),
      projectLiveModelUsage(usage('2026-07-10T12:06:00Z'), 'online', now),
    ]) {
      expect(projected).toMatchObject({
        status: 'unavailable',
        collectedAt: null,
        provenance: 'unavailable',
        sessions: 0,
        inputTokens: 0,
        models: [],
      })
    }
  })

  it('keeps manifest agents visible but offline when no remote snapshot exists', () => {
    const mac = FLEET_NODE_MANIFEST.find((node) => node.id === 'mac-studio')!
    const result = applyNodeSnapshot(
      mac,
      null,
      Date.parse('2026-07-10T12:00:00Z'),
    )
    expect(result.presence).toBe('offline')
    expect(result.agents.length).toBeGreaterThan(0)
    expect(result.agents.every((agent) => agent.activity === 'offline')).toBe(
      true,
    )
  })

  it('maps live tasks onto local workers and records assignment lineage', () => {
    const result = mergeFleetSources(
      baseState(),
      {
        workers: [
          {
            workerId: 'builder',
            humanLabel: 'Builder',
            role: 'Coding worker',
            model: 'gpt-5.6',
            provider: 'openai-codex',
            capabilities: ['coding'],
          },
        ],
      },
      {
        tasks: [
          {
            id: 'task-1',
            title: 'Build fleet board',
            column: 'in_progress',
            assignee: 'builder',
            created_by: 'mini',
            updated_at: '2026-07-10T12:00:00Z',
          },
        ],
      },
      {
        cpu: { loadPercent: 12 },
        memory: { usedPercent: 44 },
        disk: { usedPercent: 21 },
        hermes: { health: true },
      },
    )
    const mini = result.nodes.find((node) => node.id === 'mini')!
    const builder = mini.agents.find((agent) => agent.id === 'builder')!
    expect(mini.presence).toBe('unknown')
    expect(builder.activity).toBe('working')
    expect(builder.currentTaskId).toBe('task-1')
    expect(mini.metrics.memoryPercent).toBe(44)
    expect(result.lineage).toEqual([
      expect.objectContaining({
        taskId: 'task-1',
        fromAgentId: 'mini',
        toAgentId: 'builder',
      }),
    ])
  })

  it('keeps failed and cancelled tasks terminal instead of assigning active work', () => {
    const result = mergeFleetSources(
      baseState(),
      {
        workers: [
          {
            workerId: 'builder',
            humanLabel: 'Builder',
            role: 'Coding worker',
          },
        ],
      },
      {
        tasks: [
          {
            id: 'failed-task',
            title: 'Failed task',
            column: 'failed',
            assignee: 'builder',
          },
          {
            id: 'cancelled-task',
            title: 'Cancelled task',
            column: 'cancelled',
            assignee: 'builder',
          },
        ],
      },
      null,
    )

    expect(result.tasks.map((task) => task.status)).toEqual([
      'failed',
      'cancelled',
    ])
    expect(
      result.tasks.every((task) => isTerminalFleetTaskStatus(task.status)),
    ).toBe(true)
    const builder = result.nodes
      .find((node) => node.id === 'mini')!
      .agents.find((agent) => agent.id === 'builder')!
    expect(builder).toMatchObject({ activity: 'idle', currentTaskId: null })
  })

  it('selects the freshest active task independently of API array order', () => {
    const result = mergeFleetSources(
      baseState(),
      { workers: [{ workerId: 'builder', humanLabel: 'Builder' }] },
      {
        tasks: [
          {
            id: 'newer',
            title: 'Newer task',
            column: 'in_progress',
            assignee: 'builder',
            updated_at: '2026-07-10T04:00:00Z',
          },
          {
            id: 'older-with-later-clock-text',
            title: 'Older task',
            column: 'in_progress',
            assignee: 'builder',
            updated_at: '2026-07-10T10:00:00+07:00',
          },
        ],
      },
      null,
    )

    const builder = result.nodes
      .find((node) => node.id === 'mini')!
      .agents.find((agent) => agent.id === 'builder')!
    expect(builder.currentTaskId).toBe('newer')
  })

  it('does not synthesize lastSeen for a configured worker', () => {
    const result = mergeFleetSources(
      baseState(),
      { workers: [{ workerId: 'configured', humanLabel: 'Configured' }] },
      null,
      null,
    )

    const worker = result.nodes
      .find((node) => node.id === 'mini')!
      .agents.find((agent) => agent.id === 'configured')!
    expect(worker.lastSeen).toBeNull()
  })

  it('keeps stale metrics from making an offline node live', () => {
    const now = Date.parse('2026-07-10T12:00:00Z')
    const source = baseState()
    source.nodes[0] = {
      ...source.nodes[0],
      presence: 'offline',
      lastSeen: null,
    }
    const result = mergeFleetSources(
      source,
      null,
      null,
      {
        checkedAt: Date.parse('2026-07-08T12:00:00Z'),
        hermes: { health: true },
      },
      now,
    )

    expect(result.nodes[0]).toMatchObject({ presence: 'offline' })
  })
})
