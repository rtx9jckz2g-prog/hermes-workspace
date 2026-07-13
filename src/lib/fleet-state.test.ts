import { describe, expect, it } from 'vitest'
import {
  FLEET_NODE_MANIFEST,
  applyNodeSnapshot,
  mergeFleetSources,
  presenceFromLastSeen,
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
})
