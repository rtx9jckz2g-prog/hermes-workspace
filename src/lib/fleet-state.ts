import type {
  FleetAgent,
  FleetLineageEdge,
  FleetModelUsage,
  FleetNode,
  FleetNodeId,
  FleetNodeSnapshot,
  FleetPresence,
  FleetState,
  FleetTask,
  FleetTaskStatus,
  MetricsSource,
  SwarmHealthSource,
  TaskSource,
} from './fleet-types'

const ONLINE_WINDOW_MS = 2 * 60 * 1000
const STALE_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000

function unavailableModelUsage(
  source?: FleetModelUsage,
  error = 'Usage source unavailable',
): FleetModelUsage {
  return {
    status: 'unavailable',
    collectedAt: source?.collectedAt ?? null,
    error: source?.error ?? error,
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
  }
}

export function projectLiveModelUsage(
  usage: FleetModelUsage | undefined,
  presence: FleetPresence,
  now = Date.now(),
): FleetModelUsage {
  if (!usage?.collectedAt)
    return unavailableModelUsage(usage, 'Usage timestamp not reported')
  if (presence !== 'online')
    return unavailableModelUsage(usage, `Node presence is ${presence}`)
  const collectedAt = Date.parse(usage.collectedAt)
  if (!Number.isFinite(collectedAt))
    return unavailableModelUsage(usage, 'Usage timestamp is invalid')
  if (collectedAt > now + MAX_FUTURE_SKEW_MS)
    return unavailableModelUsage(usage, 'Usage timestamp is future-skewed')
  if (now - collectedAt > ONLINE_WINDOW_MS)
    return unavailableModelUsage(usage, 'Usage snapshot is stale')
  return usage
}

const DEFAULT_AGENTS: Record<FleetNodeId, Array<FleetAgent>> = {
  mini: [
    {
      id: 'mini',
      label: 'Mini',
      role: 'PM · Final verifier',
      runtime: 'Hermes',
      model: 'Current workspace model',
      provider: 'local gateway',
      nodeId: 'mini',
      activity: 'idle',
      currentTaskId: null,
      capabilities: ['orchestration', 'browser', 'review', 'publishing'],
      lastSeen: null,
    },
  ],
  'mac-studio': [
    {
      id: 'mac-pm',
      label: 'Mac PM',
      role: 'Orchestrator',
      runtime: 'Hermes',
      model: 'Last known',
      provider: 'local / remote',
      nodeId: 'mac-studio',
      activity: 'offline',
      currentTaskId: null,
      capabilities: ['orchestration', 'local-models'],
      lastSeen: null,
    },
    {
      id: 'codex-mac',
      label: 'Codex',
      role: 'Coding worker',
      runtime: 'Codex CLI',
      model: 'Last known',
      provider: 'openai-codex',
      nodeId: 'mac-studio',
      activity: 'offline',
      currentTaskId: null,
      capabilities: ['coding', 'build', 'test'],
      lastSeen: null,
    },
    {
      id: 'ollama-mac',
      label: 'Local AI',
      role: 'Local model worker',
      runtime: 'Ollama',
      model: 'Last known',
      provider: 'local',
      nodeId: 'mac-studio',
      activity: 'offline',
      currentTaskId: null,
      capabilities: ['offline-inference', 'research'],
      lastSeen: null,
    },
  ],
  ice: [
    {
      id: 'ice',
      label: 'Ice',
      role: 'Windows coordinator',
      runtime: 'OpenClaw',
      model: 'Last known',
      provider: 'remote',
      nodeId: 'ice',
      activity: 'offline',
      currentTaskId: null,
      capabilities: ['orchestration', 'windows'],
      lastSeen: null,
    },
    {
      id: 'codex-ice',
      label: 'Codex Ice',
      role: 'Coding worker',
      runtime: 'Codex CLI',
      model: 'Last known',
      provider: 'openai-codex',
      nodeId: 'ice',
      activity: 'offline',
      currentTaskId: null,
      capabilities: ['coding', 'windows-test'],
      lastSeen: null,
    },
  ],
}

export const FLEET_NODE_MANIFEST: Array<FleetNode> = [
  {
    id: 'mini',
    label: 'Mini · MacBook',
    shortLabel: 'MINI',
    platform: 'macos',
    roomLabel: 'Mission Control',
    accent: 0x46d9ff,
    presence: 'unknown',
    lastSeen: null,
    source: 'manifest',
    gatewayHealthy: null,
    capabilities: ['orchestration', 'browser', 'review', 'publishing'],
    metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
    schedulers: [],
    usage: unavailableModelUsage(),
    agents: DEFAULT_AGENTS.mini,
  },
  {
    id: 'mac-studio',
    label: 'Mac Studio',
    shortLabel: 'MAC STUDIO',
    platform: 'macos',
    roomLabel: 'Build Lab',
    accent: 0x82e7bd,
    presence: 'unknown',
    lastSeen: null,
    source: 'manifest',
    gatewayHealthy: null,
    capabilities: ['local-models', 'coding', 'build', 'high-memory'],
    metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
    schedulers: [],
    usage: unavailableModelUsage(),
    agents: DEFAULT_AGENTS['mac-studio'],
  },
  {
    id: 'ice',
    label: 'Ice · Windows',
    shortLabel: 'ICE',
    platform: 'windows',
    roomLabel: 'Windows Ops',
    accent: 0xa58bff,
    presence: 'unknown',
    lastSeen: null,
    source: 'manifest',
    gatewayHealthy: null,
    capabilities: ['windows', 'openclaw', 'coding', 'browser'],
    metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
    schedulers: [],
    usage: unavailableModelUsage(),
    agents: DEFAULT_AGENTS.ice,
  },
]

function clampPercent(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : null
}

export function presenceFromLastSeen(
  lastSeen: string | null | undefined,
  now = Date.now(),
): FleetPresence {
  if (!lastSeen) return 'unknown'
  const timestamp = Date.parse(lastSeen)
  if (!Number.isFinite(timestamp)) return 'unknown'
  const rawAge = now - timestamp
  if (rawAge < -5 * 60 * 1000) return 'unknown'
  const age = Math.max(0, rawAge)
  if (age <= ONLINE_WINDOW_MS) return 'online'
  if (age <= STALE_WINDOW_MS) return 'stale'
  return 'offline'
}

function normalizeAgent(
  nodeId: FleetNodeId,
  agent: Partial<FleetAgent> & Pick<FleetAgent, 'id' | 'label'>,
  now: number,
): FleetAgent {
  const presence = presenceFromLastSeen(agent.lastSeen, now)
  const activity =
    presence === 'online'
      ? (agent.activity ?? 'idle')
      : presence === 'stale'
        ? agent.activity === 'working'
          ? 'idle'
          : (agent.activity ?? 'idle')
        : presence === 'offline'
          ? 'offline'
          : 'unknown'
  return {
    id: agent.id,
    label: agent.label,
    role: agent.role ?? 'Worker',
    runtime: agent.runtime ?? 'Unknown runtime',
    model: agent.model ?? 'Unknown model',
    provider: agent.provider ?? 'unknown',
    nodeId,
    activity,
    currentTaskId: agent.currentTaskId ?? null,
    capabilities: Array.isArray(agent.capabilities) ? agent.capabilities : [],
    lastSeen: agent.lastSeen ?? null,
  }
}

export function applyNodeSnapshot(
  manifest: FleetNode,
  snapshot: FleetNodeSnapshot | null,
  now = Date.now(),
): FleetNode {
  if (!snapshot) {
    const presence: FleetPresence =
      manifest.id === 'mini' ? 'unknown' : 'offline'
    return {
      ...manifest,
      presence,
      lastSeen: null,
      source: 'manifest',
      agents: manifest.agents.map((agent) => ({
        ...agent,
        activity: 'offline',
        lastSeen: null,
      })),
    }
  }
  const presence = presenceFromLastSeen(snapshot.lastSeen, now)
  const agentsById = new Map<string, FleetAgent>(
    manifest.agents.map((agent): [string, FleetAgent] => [
      agent.id,
      {
        ...agent,
        activity: 'unknown',
        lastSeen: null,
      },
    ]),
  )
  for (const agent of snapshot.agents ?? []) {
    agentsById.set(agent.id, normalizeAgent(manifest.id, agent, now))
  }
  const agents: Array<FleetAgent> = Array.from(agentsById.values())
  return {
    ...manifest,
    id: manifest.id,
    source: manifest.id === 'mini' ? 'local' : 'snapshot',
    presence,
    lastSeen: snapshot.lastSeen,
    gatewayHealthy: snapshot.gatewayHealthy ?? null,
    schedulers: snapshot.schedulers ?? [],
    usage: projectLiveModelUsage(snapshot.usage, presence, now),
    agents,
    metrics: {
      cpuPercent: clampPercent(snapshot.metrics?.cpuPercent),
      memoryPercent: clampPercent(snapshot.metrics?.memoryPercent),
      diskPercent: clampPercent(snapshot.metrics?.diskPercent),
    },
  }
}

function mapTaskStatus(value: string): FleetTaskStatus {
  if (
    value === 'todo' ||
    value === 'in_progress' ||
    value === 'review' ||
    value === 'blocked' ||
    value === 'approved' ||
    value === 'done' ||
    value === 'failed' ||
    value === 'cancelled'
  ) {
    return value
  }
  return 'backlog'
}

export function isTerminalFleetTaskStatus(status: FleetTaskStatus): boolean {
  return (
    status === 'approved' ||
    status === 'done' ||
    status === 'failed' ||
    status === 'cancelled'
  )
}

function inferNodeId(agentId: string | null): FleetNodeId | null {
  if (!agentId) return null
  if (/ice|openclaw/i.test(agentId)) return 'ice'
  if (/mac|ollama/i.test(agentId)) return 'mac-studio'
  return 'mini'
}

export function mergeFleetSources(
  base: FleetState,
  swarm: SwarmHealthSource | null,
  taskSource: TaskSource | null,
  metrics: MetricsSource | null,
  now = Date.now(),
): FleetState {
  const tasks: Array<FleetTask> = (taskSource?.tasks ?? []).map((task) => ({
    id: task.id,
    title: task.title,
    status: mapTaskStatus(task.column),
    assignee: task.assignee ?? null,
    createdBy: task.created_by ?? 'unknown',
    nodeId: inferNodeId(task.assignee ?? null),
    updatedAt: task.updated_at ?? null,
  }))
  const taskByAssignee = new Map<string, FleetTask>()
  for (const task of tasks) {
    if (
      task.assignee &&
      task.status !== 'backlog' &&
      !isTerminalFleetTaskStatus(task.status)
    ) {
      const current = taskByAssignee.get(task.assignee)
      const taskUpdatedAt = task.updatedAt ? Date.parse(task.updatedAt) : NaN
      const currentUpdatedAt = current?.updatedAt
        ? Date.parse(current.updatedAt)
        : NaN
      const taskIsNewer =
        !current ||
        (Number.isFinite(taskUpdatedAt) &&
          (!Number.isFinite(currentUpdatedAt) ||
            taskUpdatedAt > currentUpdatedAt ||
            (taskUpdatedAt === currentUpdatedAt && task.id < current.id)))
      if (taskIsNewer) taskByAssignee.set(task.assignee, task)
    }
  }

  const configuredLocalAgents = (swarm?.workers ?? []).map((worker) => {
    const task = taskByAssignee.get(worker.workerId) ?? null
    return {
      id: worker.workerId,
      label:
        worker.humanLabel?.trim() || worker.displayName?.trim() || undefined,
      role: worker.role?.trim() || undefined,
      model: worker.model?.trim() || undefined,
      provider: worker.provider?.trim() || undefined,
      capabilities: worker.capabilities?.length
        ? worker.capabilities
        : undefined,
      currentTaskId: task?.id ?? null,
    }
  })

  const nodes = base.nodes.map((node) => {
    if (node.id !== 'mini') return node
    const localAgents = new Map(node.agents.map((agent) => [agent.id, agent]))
    for (const manifestAgent of DEFAULT_AGENTS.mini) {
      if (!localAgents.has(manifestAgent.id)) {
        localAgents.set(manifestAgent.id, {
          ...manifestAgent,
          activity: 'unknown',
        })
      }
    }
    for (const configured of configuredLocalAgents) {
      const runtime = localAgents.get(configured.id)
      localAgents.set(
        configured.id,
        runtime
          ? {
              ...runtime,
              label: configured.label ?? runtime.label,
              role: configured.role ?? runtime.role,
              model: configured.model ?? runtime.model,
              provider: configured.provider ?? runtime.provider,
              capabilities: configured.capabilities ?? runtime.capabilities,
              activity: runtime.activity,
              currentTaskId: runtime.currentTaskId ?? configured.currentTaskId,
              lastSeen: runtime.lastSeen,
            }
          : {
              id: configured.id,
              label: configured.label ?? configured.id,
              role: configured.role ?? 'Worker',
              runtime: 'Hermes worker',
              model: configured.model ?? 'Unknown model',
              provider: configured.provider ?? 'unknown',
              nodeId: 'mini',
              activity: 'unknown',
              currentTaskId: configured.currentTaskId,
              capabilities: configured.capabilities ?? [],
              lastSeen: null,
            },
      )
    }
    const checkedAt = metrics?.checkedAt
    const checkedAtMs =
      typeof checkedAt === 'number' && Number.isFinite(checkedAt)
        ? checkedAt > 10_000_000_000
          ? checkedAt
          : checkedAt * 1000
        : null
    const metricsLastSeen = checkedAtMs
      ? new Date(checkedAtMs).toISOString()
      : null
    return {
      ...node,
      presence: metricsLastSeen
        ? presenceFromLastSeen(metricsLastSeen, now)
        : node.presence,
      lastSeen: metricsLastSeen ?? node.lastSeen,
      source: metricsLastSeen ? ('local' as const) : node.source,
      gatewayHealthy: metrics?.hermes?.health ?? node.gatewayHealthy,
      metrics: {
        cpuPercent: metrics?.cpu
          ? clampPercent(metrics.cpu.loadPercent)
          : node.metrics.cpuPercent,
        memoryPercent: metrics?.memory
          ? clampPercent(metrics.memory.usedPercent)
          : node.metrics.memoryPercent,
        diskPercent: metrics?.disk
          ? clampPercent(metrics.disk.usedPercent)
          : node.metrics.diskPercent,
      },
      agents: Array.from(localAgents.values()),
    }
  })

  const lineage: Array<FleetLineageEdge> = tasks.flatMap((task) => {
    if (
      !task.assignee ||
      task.createdBy === 'unknown' ||
      task.createdBy === task.assignee
    )
      return []
    const toNodeId = task.nodeId ?? 'mini'
    return [
      {
        id: `${task.id}:assigned`,
        taskId: task.id,
        fromAgentId: task.createdBy,
        toAgentId: task.assignee,
        fromNodeId: inferNodeId(task.createdBy) ?? 'mini',
        toNodeId,
        kind: 'assigned' as const,
        at: task.updatedAt,
      },
    ]
  })

  return {
    ...base,
    generatedAt: new Date(now).toISOString(),
    nodes,
    tasks,
    lineage,
  }
}
