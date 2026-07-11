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

export type CompanyEventType =
  | 'worker.registered'
  | 'worker.heartbeat'
  | 'task.created'
  | 'task.assigned'
  | 'task.transitioned'
  | 'review.requested'
  | 'review.rejected'
  | 'review.approved'
  | 'handoff.created'
  | 'host.changed'

export type CompanyEventEnvelopeV1 = {
  schemaVersion: 1
  eventId: string
  companyId: 'minisoft-ai'
  sequence: number
  hostEpoch: number
  eventType: CompanyEventType
  actorId: string
  teamId: CompanyTeamId
  nodeId: FleetNodeId
  taskId: string | null
  runId: string | null
  occurredAt: string
  payload: { [key: string]: JsonValue }
  checksum: string
}

export type UnsignedCompanyEventV1 = Omit<CompanyEventEnvelopeV1, 'checksum'>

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
  pendingSyncEvents: number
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
