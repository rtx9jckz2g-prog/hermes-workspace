import { isLeaseActive } from './company-host-lease'
import { COMPANY_TEAMS, DEFAULT_COMPANY_WORKERS } from './company-board-state'
import type {
  CompanyBoardState,
  CompanyEventEnvelopeV1,
  CompanyTask,
  CompanyWorker,
  CompanyWorkerRole,
  CompanyWorkerStatus,
} from './company-board-types'
import type { BoardHostControlState } from './company-host-lease'
import type {
  FleetAgent,
  FleetAgentActivity,
  FleetNodeId,
  FleetState,
} from './fleet-types'

function roleForAgent(agent: FleetAgent): CompanyWorkerRole {
  if (/review/i.test(agent.role)) return 'reviewer'
  if (/qa|test/i.test(agent.role)) return 'qa'
  if (/research/i.test(agent.role)) return 'researcher'
  if (/ops|page/i.test(agent.role)) return 'ops'
  return 'developer'
}

function statusForActivity(activity: FleetAgentActivity): CompanyWorkerStatus {
  if (activity === 'idle' || activity === 'walking') return 'ready'
  if (activity === 'offline') return 'offline'
  return activity
}

function discoveredWorker(agent: FleetAgent): CompanyWorker {
  const pm = COMPANY_TEAMS.find((team) => team.id === agent.nodeId)?.pmWorkerId
  return {
    id: agent.id,
    label: agent.label,
    teamId: agent.nodeId,
    role: roleForAgent(agent),
    expertise: agent.capabilities,
    capabilities: agent.capabilities,
    runtime: agent.runtime,
    model: agent.model,
    provider: agent.provider,
    homeNodeId: agent.nodeId,
    executionNodeId: agent.nodeId,
    managerWorkerId: pm ?? null,
    status: 'needs_onboarding',
    currentTaskId: agent.currentTaskId,
    lastSeen: agent.lastSeen,
    onboardingCertifiedAt: null,
  }
}

function projectWorkers(fleet: FleetState): Array<CompanyWorker> {
  const agents = new Map(
    fleet.nodes.flatMap((node) =>
      node.agents.map((agent) => [agent.id, agent]),
    ),
  )
  const workers = DEFAULT_COMPANY_WORKERS.map((worker) => {
    const node = fleet.nodes.find((item) => item.id === worker.homeNodeId)
    const agent = agents.get(worker.id)
    if (!agent || node?.presence !== 'online') {
      return {
        ...worker,
        status: 'offline' as const,
        lastSeen: node?.lastSeen ?? null,
      }
    }
    return {
      ...worker,
      runtime: agent.runtime,
      model: agent.model,
      provider: agent.provider,
      executionNodeId: agent.nodeId,
      status:
        worker.onboardingCertifiedAt === null
          ? ('needs_onboarding' as const)
          : statusForActivity(agent.activity),
      currentTaskId: agent.currentTaskId,
      lastSeen: agent.lastSeen ?? node.lastSeen ?? null,
    }
  })

  const known = new Set(workers.map((worker) => worker.id))
  for (const agent of agents.values()) {
    if (!known.has(agent.id)) workers.push(discoveredWorker(agent))
  }
  return workers
}

function projectTasks(fleet: FleetState, now: string): Array<CompanyTask> {
  return fleet.tasks.map((task) => {
    const nodeId = task.nodeId ?? 'mini'
    return {
      id: task.id,
      rootTaskId: task.id,
      parentTaskId: null,
      level: 'worker',
      source: 'handoff',
      title: task.title,
      description: '',
      teamId: nodeId,
      assignedWorkerId: task.assignee,
      createdBy: task.createdBy,
      originNodeId: 'mini',
      homeNodeId: nodeId,
      executionNodeId: nodeId,
      runtime: null,
      model: null,
      provider: null,
      acceptanceCriteria: [],
      status:
        task.status === 'in_progress'
          ? 'working'
          : task.status === 'review'
            ? 'pm_review'
            : task.status === 'blocked'
              ? 'blocked'
              : task.status === 'done'
                ? 'done'
                : 'queued',
      revision: 0,
      reviewReason: null,
      createdAt: task.updatedAt ?? now,
      updatedAt: task.updatedAt ?? now,
    }
  })
}

function projectRuntimeWorkers(
  workers: Array<CompanyWorker>,
  tasks: Array<CompanyTask>,
  events: Array<CompanyEventEnvelopeV1>,
): Array<CompanyWorker> {
  const terminal = new Set(['approved', 'done', 'failed', 'cancelled'])
  const activeTasks = new Map<string, CompanyTask>()
  for (const task of tasks) {
    if (!task.assignedWorkerId || terminal.has(task.status)) continue
    const current = activeTasks.get(task.assignedWorkerId)
    if (!current || current.updatedAt < task.updatedAt) {
      activeTasks.set(task.assignedWorkerId, task)
    }
  }
  const heartbeats = new Map<
    string,
    Extract<CompanyEventEnvelopeV1, { eventType: 'worker.heartbeat' }>
  >()
  for (const event of events) {
    if (event.eventType === 'worker.heartbeat') {
      heartbeats.set(event.payload.workerId, event)
    }
  }
  return workers.map((worker) => {
    const heartbeat = heartbeats.get(worker.id)
    const task = activeTasks.get(worker.id)
    const workerOffline = worker.status === 'offline'
    return {
      ...worker,
      status:
        workerOffline
          ? 'offline'
          : worker.onboardingCertifiedAt === null
          ? 'needs_onboarding'
          : (heartbeat?.payload.status ?? worker.status),
      currentTaskId: task?.id ?? null,
      lastSeen: workerOffline
        ? worker.lastSeen
        : (heartbeat?.payload.lastSeen ?? worker.lastSeen),
    }
  })
}

export type CompanyBoardRuntimeProjection = {
  tasks?: Array<CompanyTask>
  recentEvents?: Array<CompanyEventEnvelopeV1>
  hostControl?: BoardHostControlState
}

export function buildCompanyBoardState(
  fleet: FleetState,
  configuredHostId: FleetNodeId,
  now = Date.now(),
  runtime: CompanyBoardRuntimeProjection = {},
): CompanyBoardState {
  const generatedAt = new Date(now).toISOString()
  const lease = runtime.hostControl?.lease ?? null
  const leaseActive = isLeaseActive(lease, now)
  const activeHostId = leaseActive ? lease.holderId : configuredHostId
  const projectedFleetTasks = projectTasks(fleet, generatedAt)
  const durableTasks = runtime.tasks ?? []
  const durableIds = new Set(durableTasks.map((task) => task.id))
  const tasks = [
    ...durableTasks,
    ...projectedFleetTasks.filter((task) => !durableIds.has(task.id)),
  ]
  const recentEvents = runtime.recentEvents ?? []
  return {
    schemaVersion: 1,
    generatedAt,
    writeEnabled: false,
    host: {
      activeHostId,
      preferredHostId: 'mac-studio',
      standbyHostId: 'mini',
      mode: leaseActive
        ? lease.holderId === 'mac-studio'
          ? 'primary'
          : 'failover_primary'
        : 'read_only',
      leaseEpoch: leaseActive ? lease.epoch : null,
      leaseExpiresAt: leaseActive ? lease.expiresAt : null,
      failoverReady: false,
      pendingSyncEvents: 0,
      note: leaseActive
        ? 'Lease is visible, but remote writes remain disabled until authentication and witness partition gates pass.'
        : 'Observer only; no active authoritative host lease.',
    },
    teams: COMPANY_TEAMS,
    workers: projectRuntimeWorkers(projectWorkers(fleet), tasks, recentEvents),
    tasks,
    recentEvents,
  }
}
