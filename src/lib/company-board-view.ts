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

const HEARTBEAT_FRESH_WINDOW_MS = 2 * 60 * 1000
const HEARTBEAT_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000

function isFreshHeartbeat(
  event: Extract<CompanyEventEnvelopeV1, { eventType: 'worker.heartbeat' }>,
  now: number,
): boolean {
  const occurredAt = Date.parse(event.occurredAt)
  if (!Number.isFinite(occurredAt)) return false
  const age = now - occurredAt
  return (
    age >= -HEARTBEAT_MAX_FUTURE_SKEW_MS && age <= HEARTBEAT_FRESH_WINDOW_MS
  )
}

function roleForAgent(agent: FleetAgent): CompanyWorkerRole {
  if (/review/i.test(agent.role)) return 'reviewer'
  if (/qa|test/i.test(agent.role)) return 'qa'
  if (/research/i.test(agent.role)) return 'researcher'
  if (/ops|page/i.test(agent.role)) return 'ops'
  return 'developer'
}

function statusForActivity(activity: FleetAgentActivity): CompanyWorkerStatus {
  if (activity === 'unknown') return 'offline'
  if (activity === 'idle' || activity === 'walking') return 'ready'
  if (activity === 'offline') return 'offline'
  if (activity === 'reworking') return 'working'
  return activity
}

function discoveredWorker(
  agent: FleetAgent,
  nodeOnline: boolean,
): CompanyWorker {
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
    status: nodeOnline ? 'needs_onboarding' : 'offline',
    currentTaskId: agent.currentTaskId,
    lastSeen: agent.lastSeen,
    onboardingCertifiedAt: null,
  }
}

function projectWorkers(
  fleet: FleetState,
  onboardingCertifications: ReadonlyMap<string, string> = new Map(),
): Array<CompanyWorker> {
  const nodes = new Map(fleet.nodes.map((node) => [node.id, node]))
  const agents = new Map(
    fleet.nodes.flatMap((node) =>
      node.agents.map((agent) => [agent.id, agent]),
    ),
  )
  const workers = DEFAULT_COMPANY_WORKERS.map((worker) => {
    const node = fleet.nodes.find((item) => item.id === worker.homeNodeId)
    const agent = agents.get(worker.id)
    const onboardingCertifiedAt =
      onboardingCertifications.get(worker.id) ?? worker.onboardingCertifiedAt
    if (!agent) {
      return {
        ...worker,
        onboardingCertifiedAt,
        status: 'offline' as const,
        lastSeen: null,
      }
    }
    if (node?.presence !== 'online') {
      return {
        ...worker,
        onboardingCertifiedAt,
        status: 'offline' as const,
        lastSeen: agent.lastSeen ?? null,
      }
    }
    return {
      ...worker,
      runtime: agent.runtime,
      model: agent.model,
      provider: agent.provider,
      executionNodeId: agent.nodeId,
      onboardingCertifiedAt,
      status:
        onboardingCertifiedAt === null
          ? ('needs_onboarding' as const)
          : statusForActivity(agent.activity),
      currentTaskId: agent.currentTaskId,
      lastSeen: agent.lastSeen ?? null,
    }
  })

  const known = new Set(workers.map((worker) => worker.id))
  for (const agent of agents.values()) {
    if (!known.has(agent.id)) {
      workers.push(
        discoveredWorker(agent, nodes.get(agent.nodeId)?.presence === 'online'),
      )
    }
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
              : task.status === 'approved' ||
                  task.status === 'done' ||
                  task.status === 'failed' ||
                  task.status === 'cancelled'
                ? task.status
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
  now: number,
): Array<CompanyWorker> {
  const terminal = new Set(['approved', 'done', 'failed', 'cancelled'])
  const activeTasks = new Map<string, CompanyTask>()
  for (const task of tasks) {
    if (!task.assignedWorkerId || terminal.has(task.status)) continue
    const current = activeTasks.get(task.assignedWorkerId)
    const taskUpdatedAt = Date.parse(task.updatedAt)
    const currentUpdatedAt = current ? Date.parse(current.updatedAt) : NaN
    const taskIsNewer =
      !current ||
      (Number.isFinite(taskUpdatedAt) &&
        (!Number.isFinite(currentUpdatedAt) ||
          taskUpdatedAt > currentUpdatedAt)) ||
      (taskUpdatedAt === currentUpdatedAt && task.id < current.id)
    if (taskIsNewer) {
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
    const candidateHeartbeat = heartbeats.get(worker.id)
    const heartbeat =
      candidateHeartbeat && isFreshHeartbeat(candidateHeartbeat, now)
        ? candidateHeartbeat
        : undefined
    const task = activeTasks.get(worker.id)
    const workerOffline = worker.status === 'offline'
    return {
      ...worker,
      status: workerOffline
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
  onboardingCertifications?: ReadonlyMap<string, string>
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
      pendingSyncEvents: null,
      note: leaseActive
        ? 'Lease is visible, but remote writes remain disabled until authentication and witness partition gates pass.'
        : 'Observer only; no active authoritative host lease.',
    },
    teams: COMPANY_TEAMS,
    workers: projectRuntimeWorkers(
      projectWorkers(fleet, runtime.onboardingCertifications),
      tasks,
      recentEvents,
      now,
    ),
    tasks,
    recentEvents,
  }
}
