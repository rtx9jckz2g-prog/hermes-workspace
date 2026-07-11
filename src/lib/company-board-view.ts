import { COMPANY_TEAMS, DEFAULT_COMPANY_WORKERS } from './company-board-state'
import type {
  CompanyBoardState,
  CompanyTask,
  CompanyWorker,
  CompanyWorkerRole,
  CompanyWorkerStatus,
} from './company-board-types'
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
    if (!agent || node?.presence === 'offline') {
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
      lastSeen: agent.lastSeen ?? node?.lastSeen ?? null,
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

export function buildCompanyBoardState(
  fleet: FleetState,
  activeHostId: FleetNodeId,
  now = Date.now(),
): CompanyBoardState {
  const generatedAt = new Date(now).toISOString()
  return {
    schemaVersion: 1,
    generatedAt,
    writeEnabled: false,
    host: {
      activeHostId,
      preferredHostId: 'mac-studio',
      standbyHostId: 'mini',
      mode: 'read_only',
      leaseEpoch: null,
      leaseExpiresAt: null,
      failoverReady: false,
      pendingSyncEvents: 0,
      note: 'Observer only; host lease and write failover are not enabled yet.',
    },
    teams: COMPANY_TEAMS,
    workers: projectWorkers(fleet),
    tasks: projectTasks(fleet, generatedAt),
    recentEvents: [],
  }
}
