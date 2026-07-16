import { describe, expect, it } from 'vitest'
import { FLEET_NODE_MANIFEST } from './fleet-state'
import { buildCompanyBoardState } from './company-board-view'
import type { FleetState } from './fleet-types'

function fleet(): FleetState {
  const now = '2026-07-11T01:00:00.000Z'
  return {
    generatedAt: now,
    snapshotDirectory: '/private/fleet/nodes',
    nodes: FLEET_NODE_MANIFEST.map((node) => ({
      ...node,
      presence: 'online',
      lastSeen: now,
      agents: node.agents.map((agent) => ({
        ...agent,
        activity: 'idle',
        lastSeen: now,
      })),
    })),
    tasks: [
      {
        id: 'task-1',
        title: 'Build event reducer',
        status: 'in_progress',
        assignee: 'codex-mac',
        createdBy: 'mini',
        nodeId: 'mac-studio',
        updatedAt: now,
      },
    ],
    lineage: [],
  }
}

describe('company board read projection', () => {
  it('does not convert a fresh node observation into worker heartbeat evidence', () => {
    const source = fleet()
    const miniNode = source.nodes.find((node) => node.id === 'mini')!
    miniNode.agents = []

    const state = buildCompanyBoardState(
      source,
      'mini',
      Date.parse(source.generatedAt),
    )
    const miniWorkers = state.workers.filter(
      (worker) => worker.teamId === 'mini',
    )

    expect(miniWorkers.length).toBeGreaterThan(0)
    expect(miniWorkers.every((worker) => worker.lastSeen === null)).toBe(true)
  })

  it('projects all teams, workers and existing Fleet tasks without enabling writes', () => {
    const state = buildCompanyBoardState(
      fleet(),
      'mini',
      Date.parse('2026-07-11T01:00:00Z'),
    )
    expect(state.teams.map((team) => team.id)).toEqual([
      'mini',
      'mac-studio',
      'ice',
    ])
    expect(state.workers.find((worker) => worker.id === 'ice')?.runtime).toBe(
      'OpenClaw',
    )
    expect(state.tasks[0]).toMatchObject({
      id: 'task-1',
      rootTaskId: 'task-1',
      level: 'worker',
      status: 'working',
      executionNodeId: 'mac-studio',
    })
    expect(state.writeEnabled).toBe(false)
    expect(state.host).toMatchObject({
      activeHostId: 'mini',
      preferredHostId: 'mac-studio',
      mode: 'read_only',
      failoverReady: false,
    })
  })

  it('projects verified PM certification timestamps without enabling writes or certifying subordinates', () => {
    const certifiedAt = '2026-07-15T11:14:20.000Z'
    const state = buildCompanyBoardState(
      fleet(),
      'mini',
      Date.parse('2026-07-15T11:15:00.000Z'),
      {
        onboardingCertifications: new Map([
          ['mini', certifiedAt],
          ['mac-pm', certifiedAt],
          ['ice', certifiedAt],
        ]),
      },
    )

    for (const workerId of ['mini', 'mac-pm', 'ice']) {
      expect(state.workers.find((worker) => worker.id === workerId)).toMatchObject(
        {
          status: 'ready',
          onboardingCertifiedAt: certifiedAt,
        },
      )
    }
    expect(
      state.workers.find((worker) => worker.id === 'codex-mac'),
    ).toMatchObject({ status: 'needs_onboarding', onboardingCertifiedAt: null })
    expect(state.writeEnabled).toBe(false)
  })

  it('projects an active Mini lease without enabling writes', () => {
    const state = buildCompanyBoardState(
      fleet(),
      'mac-studio',
      Date.parse('2026-07-11T01:00:01.000Z'),
      {
        tasks: [],
        recentEvents: [],
        hostControl: {
          schemaVersion: 1,
          lastEpoch: 2,
          lease: {
            schemaVersion: 1,
            holderId: 'mini',
            epoch: 2,
            issuedAt: '2026-07-11T01:00:00.000Z',
            lastRenewedAt: '2026-07-11T01:00:00.000Z',
            expiresAt: '2026-07-11T01:00:30.000Z',
          },
        },
      },
    )

    expect(state.host).toMatchObject({
      activeHostId: 'mini',
      mode: 'failover_primary',
      leaseEpoch: 2,
      failoverReady: false,
    })
    expect(state.writeEnabled).toBe(false)
  })

  it('overlays durable Mini task and heartbeat truth onto the worker', () => {
    const at = '2026-07-11T01:00:02.000Z'
    const state = buildCompanyBoardState(fleet(), 'mini', Date.parse(at), {
      tasks: [
        {
          id: 'page-ops-am',
          rootTaskId: 'page-ops-am',
          parentTaskId: null,
          level: 'worker',
          source: 'recurring',
          title: 'Prepare AI Creator page draft',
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
          acceptanceCriteria: [],
          status: 'working',
          revision: 0,
          reviewReason: null,
          createdAt: at,
          updatedAt: at,
        },
      ],
      recentEvents: [
        {
          schemaVersion: 1,
          eventId: 'mini:1:1',
          companyId: 'minisoft-ai',
          sequence: 1,
          hostEpoch: 1,
          eventType: 'worker.heartbeat',
          actorId: 'mini',
          teamId: 'mini',
          nodeId: 'mini',
          taskId: 'page-ops-am',
          runId: 'page-ops-am-r1',
          occurredAt: at,
          payload: { workerId: 'mini', status: 'working', lastSeen: at },
          checksum: '0'.repeat(64),
        },
      ],
    })

    expect(state.workers.find((worker) => worker.id === 'mini')).toMatchObject({
      status: 'working',
      currentTaskId: 'page-ops-am',
      lastSeen: at,
    })
  })

  it('ignores a stale heartbeat instead of overriding an offline worker', () => {
    const source = fleet()
    const miniNode = source.nodes.find((node) => node.id === 'mini')!
    miniNode.presence = 'offline'
    miniNode.lastSeen = '2026-07-11T00:30:00.000Z'
    const miniWorker = miniNode.agents.find((worker) => worker.id === 'mini')!
    miniWorker.activity = 'offline'
    miniWorker.lastSeen = '2026-07-11T00:30:00.000Z'

    const heartbeatAt = '2026-07-11T00:45:00.000Z'
    const state = buildCompanyBoardState(
      source,
      'mini',
      Date.parse('2026-07-11T01:00:00.000Z'),
      {
        tasks: [],
        recentEvents: [
          {
            schemaVersion: 1,
            eventId: 'mini:1:2',
            companyId: 'minisoft-ai',
            sequence: 2,
            hostEpoch: 1,
            eventType: 'worker.heartbeat',
            actorId: 'mini',
            teamId: 'mini',
            nodeId: 'mini',
            taskId: null,
            runId: null,
            occurredAt: heartbeatAt,
            payload: {
              workerId: 'mini',
              status: 'working',
              lastSeen: heartbeatAt,
            },
            checksum: '0'.repeat(64),
          },
        ],
      },
    )

    expect(state.workers.find((worker) => worker.id === 'mini')).toMatchObject({
      status: 'offline',
      lastSeen: '2026-07-11T00:30:00.000Z',
    })
  })

  it('selects the newest active task by parsed time rather than timestamp text', () => {
    const source = fleet()
    source.tasks = []
    const task = {
      id: 'newer-utc',
      rootTaskId: 'newer-utc',
      parentTaskId: null,
      level: 'worker' as const,
      source: 'recurring' as const,
      title: 'Newest work',
      description: '',
      teamId: 'mini' as const,
      assignedWorkerId: 'mini',
      createdBy: 'mini',
      originNodeId: 'mini' as const,
      homeNodeId: 'mini' as const,
      executionNodeId: 'mini' as const,
      runtime: null,
      model: null,
      provider: null,
      acceptanceCriteria: [],
      status: 'working' as const,
      revision: 0,
      reviewReason: null,
      createdAt: '2026-07-12T04:00:00.000Z',
      updatedAt: '2026-07-12T04:00:00.000Z',
    }
    const olderOffset = {
      ...task,
      id: 'older-offset',
      rootTaskId: 'older-offset',
      createdAt: '2026-07-12T10:00:00.000+07:00',
      updatedAt: '2026-07-12T10:00:00.000+07:00',
    }
    const worker = buildCompanyBoardState(
      source,
      'mini',
      Date.parse('2026-07-12T04:01:00.000Z'),
      { tasks: [task, olderOffset] },
    ).workers.find((item) => item.id === 'mini')

    expect(worker?.currentTaskId).toBe('newer-utc')
  })

  it.each(['approved', 'done', 'failed', 'cancelled'] as const)(
    'preserves Fleet %s terminal truth in the Board projection',
    (status) => {
      const source = fleet()
      source.tasks = [
        {
          id: `fleet-${status}`,
          title: 'Terminal Fleet task',
          status,
          assignee: 'mini',
          createdBy: 'mini',
          nodeId: 'mini',
          updatedAt: source.generatedAt,
        },
      ]

      expect(buildCompanyBoardState(source, 'mini').tasks[0]?.status).toBe(
        status,
      )
    },
  )

  it('marks uncategorized Fleet agents as needing PM onboarding', () => {
    const source = fleet()
    source.nodes[0].agents.push({
      id: 'new-researcher',
      label: 'New Researcher',
      role: 'Research worker',
      runtime: 'OpenCode CLI',
      model: 'gpt-5.6-sol',
      provider: 'openai-codex',
      nodeId: 'mini',
      activity: 'idle',
      currentTaskId: null,
      capabilities: ['research'],
      lastSeen: source.generatedAt,
    })
    const worker = buildCompanyBoardState(source, 'mini').workers.find(
      (item) => item.id === 'new-researcher',
    )
    expect(worker).toMatchObject({
      teamId: 'mini',
      role: 'researcher',
      status: 'needs_onboarding',
      managerWorkerId: 'mini',
    })
  })

  it('keeps an uncategorized worker offline when its node is stale', () => {
    const source = fleet()
    source.nodes[0] = {
      ...source.nodes[0],
      presence: 'stale',
      agents: [
        ...source.nodes[0].agents,
        {
          id: 'stale-new-worker',
          label: 'Stale New Worker',
          role: 'Research worker',
          runtime: 'OpenCode CLI',
          model: 'gpt-5.6-sol',
          provider: 'openai-codex',
          nodeId: 'mini',
          activity: 'working',
          currentTaskId: null,
          capabilities: ['research'],
          lastSeen: source.generatedAt,
        },
      ],
    }

    const worker = buildCompanyBoardState(source, 'mini').workers.find(
      (item) => item.id === 'stale-new-worker',
    )
    expect(worker).toMatchObject({
      status: 'offline',
      onboardingCertifiedAt: null,
    })
  })

  it.each(['approved', 'done', 'failed', 'cancelled'] as const)(
    'treats %s tasks as terminal for worker assignment',
    (status) => {
      const source = fleet()
      source.tasks = []
      const at = '2026-07-11T01:00:02.000Z'
      const task = {
        id: `terminal-${status}`,
        rootTaskId: `terminal-${status}`,
        parentTaskId: null,
        level: 'worker' as const,
        source: 'recurring' as const,
        title: 'Terminal work',
        description: '',
        teamId: 'mini' as const,
        assignedWorkerId: 'mini',
        createdBy: 'mini',
        originNodeId: 'mini' as const,
        homeNodeId: 'mini' as const,
        executionNodeId: 'mini' as const,
        runtime: null,
        model: null,
        provider: null,
        acceptanceCriteria: [],
        status,
        revision: 0,
        reviewReason: null,
        createdAt: at,
        updatedAt: at,
      }
      const worker = buildCompanyBoardState(source, 'mini', Date.parse(at), {
        tasks: [task],
      }).workers.find((item) => item.id === 'mini')

      expect(worker?.currentTaskId).toBeNull()
    },
  )

  it('does not let a heartbeat make a stale node worker live', () => {
    const source = fleet()
    source.nodes[0] = {
      ...source.nodes[0],
      presence: 'stale',
      agents: source.nodes[0].agents.map((agent) => ({
        ...agent,
        activity: 'offline',
      })),
    }
    const at = '2026-07-11T01:00:02.000Z'
    const worker = buildCompanyBoardState(source, 'mini', Date.parse(at), {
      recentEvents: [
        {
          schemaVersion: 1,
          eventId: 'mini:1:2',
          companyId: 'minisoft-ai',
          sequence: 2,
          hostEpoch: 1,
          eventType: 'worker.heartbeat',
          actorId: 'mini',
          teamId: 'mini',
          nodeId: 'mini',
          taskId: null,
          runId: null,
          occurredAt: at,
          payload: { workerId: 'mini', status: 'working', lastSeen: at },
          checksum: '0'.repeat(64),
        },
      ],
    }).workers.find((item) => item.id === 'mini')

    expect(worker).toMatchObject({ status: 'offline', currentTaskId: null })
  })
})
