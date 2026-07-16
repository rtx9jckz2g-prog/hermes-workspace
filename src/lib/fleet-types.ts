export type FleetNodeId = 'mini' | 'mac-studio' | 'ice'

export type FleetPresence = 'online' | 'stale' | 'offline' | 'unknown'

export type FleetAgentActivity =
  | 'unknown'
  | 'idle'
  | 'walking'
  | 'working'
  | 'reviewing'
  | 'reworking'
  | 'blocked'
  | 'resting'
  | 'offline'

export type FleetAgent = {
  id: string
  label: string
  role: string
  runtime: string
  model: string
  provider: string
  nodeId: FleetNodeId
  activity: FleetAgentActivity
  currentTaskId: string | null
  capabilities: Array<string>
  lastSeen: string | null
}

export type FleetMetrics = {
  cpuPercent: number | null
  memoryPercent: number | null
  diskPercent: number | null
}

export type FleetSchedulerKind =
  | 'hermes-cron'
  | 'openclaw-cron'
  | 'windows-task-scheduler'

export type FleetSchedulerStatus = 'ok' | 'unavailable' | 'error'

export type FleetScheduledJobStatus =
  | 'ok'
  | 'error'
  | 'running'
  | 'scheduled'
  | 'paused'
  | 'never'
  | 'unknown'

export type FleetScheduledJob = {
  id: string
  name: string
  teamId: FleetNodeId
  scheduler: FleetSchedulerKind
  schedule: string
  enabled: boolean
  state: string
  lastRunAt: string | null
  nextRunAt: string | null
  lastStatus: FleetScheduledJobStatus
}

export type FleetScheduler = {
  kind: FleetSchedulerKind
  label: string
  status: FleetSchedulerStatus
  collectedAt: string
  error?: string | null
  jobs: Array<FleetScheduledJob>
}

export type FleetModelUsageLine = {
  model: string
  provider: string
  sessions: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  apiCalls: number
}

export type FleetModelUsage = {
  status: 'ok' | 'unavailable' | 'error'
  collectedAt: string | null
  error?: string | null
  windowDays: 30
  provenance: 'reported' | 'unavailable'
  sessions: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  apiCalls: number
  models: Array<FleetModelUsageLine>
}

export type FleetNode = {
  id: FleetNodeId
  label: string
  shortLabel: string
  platform: 'macos' | 'windows'
  roomLabel: string
  accent: number
  presence: FleetPresence
  lastSeen: string | null
  source: 'local' | 'snapshot' | 'manifest'
  gatewayHealthy: boolean | null
  capabilities: Array<string>
  metrics: FleetMetrics
  schedulers: Array<FleetScheduler>
  usage: FleetModelUsage
  agents: Array<FleetAgent>
}

export type FleetTaskStatus =
  | 'backlog'
  | 'todo'
  | 'in_progress'
  | 'review'
  | 'blocked'
  | 'approved'
  | 'done'
  | 'failed'
  | 'cancelled'

export type FleetTask = {
  id: string
  title: string
  status: FleetTaskStatus
  assignee: string | null
  createdBy: string
  nodeId: FleetNodeId | null
  updatedAt: string | null
}

export type FleetLineageEdge = {
  id: string
  taskId: string
  fromAgentId: string
  toAgentId: string
  fromNodeId: FleetNodeId
  toNodeId: FleetNodeId
  kind: 'assigned' | 'delegated' | 'review'
  at: string | null
}

export type FleetState = {
  generatedAt: string
  snapshotDirectory: string
  nodes: Array<FleetNode>
  tasks: Array<FleetTask>
  lineage: Array<FleetLineageEdge>
}

export type FleetNodeSnapshot = Partial<
  Omit<FleetNode, 'id' | 'source' | 'presence'>
> & {
  schemaVersion: 1
  id: FleetNodeId
  collectedAt: string
  lastSeen: string
  agents?: Array<Partial<FleetAgent> & Pick<FleetAgent, 'id' | 'label'>>
}

export type SwarmHealthSource = {
  checkedAt?: number
  workers?: Array<{
    workerId: string
    displayName?: string
    humanLabel?: string
    role?: string
    model?: string
    provider?: string
    capabilities?: Array<string>
  }>
}

export type TaskSource = {
  checkedAt?: number
  tasks?: Array<{
    id: string
    title: string
    column: string
    assignee?: string | null
    created_by?: string
    updated_at?: string
  }>
}

export type MetricsSource = {
  checkedAt?: number
  cpu?: { loadPercent?: number }
  memory?: { usedPercent?: number }
  disk?: { usedPercent?: number }
  hermes?: { health?: boolean }
}
