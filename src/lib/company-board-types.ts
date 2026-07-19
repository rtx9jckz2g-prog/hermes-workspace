import type { FleetNodeId } from './fleet-types'

export type CompanyTeamId = FleetNodeId
export type CompanyTaskLevel = 'company' | 'team' | 'worker'
export type CompanyTaskSource =
  | 'telegram'
  | 'dashboard'
  | 'recurring'
  | 'handoff'
export type CompanyWorkerRole =
  | 'senior-pm'
  | 'pm'
  | 'developer'
  | 'reviewer'
  | 'qa'
  | 'researcher'
  | 'ops'

export type CompanyWorkerStatus =
  | 'ready'
  | 'working'
  | 'reviewing'
  | 'blocked'
  | 'resting'
  | 'offline'
  | 'needs_onboarding'

export type CompanyTaskStatus =
  | 'queued'
  | 'claimed'
  | 'planning'
  | 'working'
  | 'blocked'
  | 'review_requested'
  | 'pm_review'
  | 'rework'
  | 'mini_review'
  | 'approved'
  | 'done'
  | 'failed'
  | 'cancelled'

export type CompanyTeam = {
  id: CompanyTeamId
  label: string
  roomLabel: string
  pmWorkerId: string
  homeNodeId: FleetNodeId
  responsibilities: Array<string>
}

export type CompanyWorker = {
  id: string
  label: string
  teamId: CompanyTeamId
  role: CompanyWorkerRole
  expertise: Array<string>
  capabilities: Array<string>
  runtime: string
  model: string
  provider: string
  homeNodeId: FleetNodeId
  executionNodeId: FleetNodeId
  managerWorkerId: string | null
  status: CompanyWorkerStatus
  currentTaskId: string | null
  lastSeen: string | null
  onboardingCertifiedAt: string | null
}

export type CompanyTask = {
  id: string
  rootTaskId: string
  parentTaskId: string | null
  level: CompanyTaskLevel
  source: CompanyTaskSource
  title: string
  description: string
  teamId: CompanyTeamId | null
  assignedWorkerId: string | null
  createdBy: string
  originNodeId: FleetNodeId
  homeNodeId: FleetNodeId
  executionNodeId: FleetNodeId
  runtime: string | null
  model: string | null
  provider: string | null
  acceptanceCriteria: Array<string>
  status: CompanyTaskStatus
  revision: number
  reviewReason: string | null
  createdAt: string
  updatedAt: string
}

export type CompanyReviewActor = {
  workerId: string
  role: CompanyWorkerRole
  teamId: CompanyTeamId
}

export type JsonPrimitive = string | number | boolean | null
export type JsonValue =
  | JsonPrimitive
  | Array<JsonValue>
  | { [key: string]: JsonValue }

export type CompanyEventPayloadMap = {
  'worker.registered': {
    workerId: string
    role: CompanyWorkerRole
    runtime: string
    model: string
  }
  'worker.heartbeat': {
    workerId: string
    status: CompanyWorkerStatus
    lastSeen: string
  }
  'task.created': {
    level: CompanyTaskLevel
    parentTaskId: string | null
    source: CompanyTaskSource
    title: string
  }
  'task.assigned': {
    workerId: string
    executionNodeId: FleetNodeId
  }
  'task.transitioned': {
    from: CompanyTaskStatus
    to: CompanyTaskStatus
    revision: number
    reason: string | null
  }
  'task.dispatch_claimed': {
    requestId: string
    claimId: string
    claimEpoch: number
    workerId: string
    nodeId: 'mac-studio' | 'mini'
    runId: string
    expiresAt: string
  }
  'task.dispatch_renewed': {
    claimId: string
    claimEpoch: number
    expiresAt: string
  }
  'task.dispatch_expired': {
    claimId: string
    claimEpoch: number
    expiredAt: string
  }
  'task.dispatch_released': {
    claimId: string
    claimEpoch: number
    reason: 'completed' | 'blocked' | 'cancelled' | 'operator'
  }
  'task.dispatch_reassigned': {
    priorClaimId: string
    priorClaimEpoch: number
    requestId: string
    claimId: string
    claimEpoch: number
    workerId: string
    nodeId: 'mac-studio' | 'mini'
    runId: string
    expiresAt: string
  }
  'task.operation_reserved': {
    operationId: string
    requestDigest: string
    action: 'company-task-run'
    claimId: string
    claimEpoch: number
    workerId: string
    nodeId: 'mac-studio' | 'mini'
    runId: string
    permitExpiresAt: string
  }
  'task.operation_completed': {
    operationId: string
    requestDigest: string
    claimId: string
    claimEpoch: number
    outcome: 'succeeded' | 'failed'
    receiptDigest: string
  }
  'review.requested': {
    stage: 'pm' | 'mini'
    revision: number
  }
  'review.rejected': {
    stage: 'pm' | 'mini'
    revision: number
    reason: string
  }
  'review.approved': {
    stage: 'pm' | 'mini'
    revision: number
  }
  'handoff.created': {
    fromNodeId: FleetNodeId
    toNodeId: FleetNodeId
    artifactRefs: Array<string>
  }
  'host.changed': {
    fromHostId: FleetNodeId | null
    toHostId: FleetNodeId
    epoch: number
    reason: string
  }
}

export type CompanyEventType = keyof CompanyEventPayloadMap

type CompanyEventEnvelopeBase = {
  schemaVersion: 1
  eventId: string
  companyId: 'minisoft-ai'
  sequence: number
  hostEpoch: number
  actorId: string
  teamId: CompanyTeamId
  nodeId: FleetNodeId
  taskId: string | null
  runId: string | null
  occurredAt: string
}

export type CompanyEventEnvelopeV1 = {
  [K in CompanyEventType]: CompanyEventEnvelopeBase & {
    eventType: K
    payload: CompanyEventPayloadMap[K]
    checksum: string
  }
}[CompanyEventType]

export type UnsignedCompanyEventV1 = {
  [K in CompanyEventType]: CompanyEventEnvelopeBase & {
    eventType: K
    payload: CompanyEventPayloadMap[K]
  }
}[CompanyEventType]

export type CompanyHostMode =
  | 'read_only'
  | 'primary'
  | 'failover_primary'
  | 'catching_up'
  | 'unavailable'

export type CompanyHostStatus = {
  activeHostId: FleetNodeId
  preferredHostId: 'mac-studio'
  standbyHostId: 'mini'
  mode: CompanyHostMode
  leaseEpoch: number | null
  leaseExpiresAt: string | null
  failoverReady: boolean
  pendingSyncEvents: number | null
  note: string
}

export type CompanyBoardState = {
  schemaVersion: 1
  generatedAt: string
  writeEnabled: boolean
  host: CompanyHostStatus
  teams: Array<CompanyTeam>
  workers: Array<CompanyWorker>
  tasks: Array<CompanyTask>
  recentEvents: Array<CompanyEventEnvelopeV1>
}
