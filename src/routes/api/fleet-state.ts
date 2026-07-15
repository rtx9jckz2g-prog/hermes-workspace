import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'
import { getClaudeRoot } from '../../server/claude-paths'
import { FLEET_NODE_MANIFEST, applyNodeSnapshot } from '../../lib/fleet-state'
import type {
  FleetNodeId,
  FleetNodeSnapshot,
  FleetState,
} from '../../lib/fleet-types'

const SNAPSHOT_LIMIT_BYTES = 512 * 1024

function snapshotDirectory(): string {
  return (
    process.env.HERMES_FLEET_STATE_DIR?.trim() ||
    join(getClaudeRoot(), 'fleet', 'nodes')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
) {
  return Object.keys(value).every((key) => allowed.has(key))
}

const SNAPSHOT_KEYS = new Set([
  'schemaVersion',
  'id',
  'collectedAt',
  'lastSeen',
  'gatewayHealthy',
  'metrics',
  'agents',
  'schedulers',
  'usage',
])
const METRIC_KEYS = new Set(['cpuPercent', 'memoryPercent', 'diskPercent'])
const AGENT_KEYS = new Set([
  'id',
  'label',
  'role',
  'runtime',
  'model',
  'provider',
  'activity',
  'currentTaskId',
  'capabilities',
  'lastSeen',
])
const SCHEDULER_KEYS = new Set([
  'kind',
  'label',
  'status',
  'collectedAt',
  'error',
  'jobs',
])
const SCHEDULED_JOB_KEYS = new Set([
  'id',
  'name',
  'teamId',
  'scheduler',
  'schedule',
  'enabled',
  'state',
  'lastRunAt',
  'nextRunAt',
  'lastStatus',
])
const AGENT_ACTIVITIES = new Set([
  'idle',
  'walking',
  'working',
  'reviewing',
  'blocked',
  'resting',
  'offline',
])
const USAGE_KEYS = new Set([
  'status',
  'collectedAt',
  'error',
  'windowDays',
  'provenance',
  'sessions',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
  'apiCalls',
  'models',
])
const USAGE_MODEL_KEYS = new Set([
  'model',
  'provider',
  'sessions',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
  'apiCalls',
])
const USAGE_COUNTER_KEYS = [
  'sessions',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
  'apiCalls',
] as const
const SAFE_USAGE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._+:/-]{0,79}$/
const SENSITIVE_USAGE_IDENTIFIER =
  /(?:api[_-]?key|authorization|bearer|credential|password|prompt|secret|token|sk-[A-Za-z0-9_-]{8,}|gh[oprsu]_[A-Za-z0-9]{8,}|xox[baprs]-|eyJ[A-Za-z0-9_-]{12,})/i
const SCHEDULER_TELEMETRY_ERRORS = new Set([
  'Hermes cron document invalid',
  'Hermes cron jobs list invalid',
  'Hermes cron source unreadable',
  'OpenClaw executable unavailable',
  'OpenClaw cron query failed',
  'OpenClaw cron response invalid',
  'PowerShell unavailable',
  'Windows Task Scheduler query failed',
])
const USAGE_TELEMETRY_ERRORS = new Set([
  'Hermes usage ledger unavailable',
  'Hermes usage collector unavailable',
  'Hermes usage ledger schema incomplete',
  'Hermes usage collector failed',
])
const SAFE_USAGE_PROVIDERS = new Set([
  'anthropic',
  'codex',
  'custom',
  'gemini',
  'google',
  'kimi',
  'local',
  'minimax',
  'openai',
  'openai-codex',
  'openrouter',
  'other',
  'tokenrouter',
  'unknown',
  'zai',
])
const SAFE_MODEL_PREFIXES = [
  'claude',
  'codex',
  'command',
  'deepseek',
  'gemini',
  'glm',
  'gpt-',
  'kimi',
  'llama',
  'meta-llama',
  'minimax',
  'mistral',
  'o1',
  'o3',
  'o4',
  'ollama/',
  'openai/',
  'other',
  'phi',
  'qwen',
  'unknown',
]

function isSafeUsageIdentifier(value: unknown, kind: 'model' | 'provider') {
  if (
    typeof value !== 'string' ||
    !SAFE_USAGE_IDENTIFIER.test(value) ||
    SENSITIVE_USAGE_IDENTIFIER.test(value)
  )
    return false
  const lowered = value.toLowerCase()
  return kind === 'provider'
    ? SAFE_USAGE_PROVIDERS.has(lowered)
    : SAFE_MODEL_PREFIXES.some((prefix) => lowered.startsWith(prefix))
}

function isUsageCounter(value: unknown) {
  return (
    Number.isSafeInteger(value) &&
    Number(value) >= 0 &&
    Number(value) <= 1_000_000_000_000_000
  )
}

function isOptionalBoundedString(value: unknown, maxLength: number) {
  return (
    value === undefined ||
    (typeof value === 'string' && value.length <= maxLength)
  )
}

function isCollectorTelemetryError(
  value: unknown,
  allowedErrors: ReadonlySet<string>,
) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && allowedErrors.has(value))
  )
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isSnapshotTime(value: unknown, now = Date.now()): value is string {
  return isIsoDate(value) && Date.parse(value) <= now + 5 * 60 * 1000
}

export function isFleetNodeSnapshot(
  value: unknown,
  nodeId: FleetNodeId,
): value is FleetNodeSnapshot {
  if (!isRecord(value) || !hasOnlyKeys(value, SNAPSHOT_KEYS)) return false
  if (
    value.schemaVersion !== 1 ||
    value.id !== nodeId ||
    !isSnapshotTime(value.collectedAt) ||
    !isSnapshotTime(value.lastSeen)
  ) {
    return false
  }
  if (
    value.gatewayHealthy !== null &&
    typeof value.gatewayHealthy !== 'boolean'
  ) {
    return false
  }
  if (!isRecord(value.metrics) || !hasOnlyKeys(value.metrics, METRIC_KEYS))
    return false
  {
    for (const key of ['cpuPercent', 'memoryPercent', 'diskPercent']) {
      const metric = value.metrics[key]
      if (
        metric === undefined ||
        (metric !== null &&
          (typeof metric !== 'number' ||
            !Number.isFinite(metric) ||
            metric < 0 ||
            metric > 100))
      ) {
        return false
      }
    }
  }
  if (value.agents !== undefined) {
    if (!Array.isArray(value.agents) || value.agents.length > 32) return false
    for (const agent of value.agents) {
      if (
        !isRecord(agent) ||
        !hasOnlyKeys(agent, AGENT_KEYS) ||
        typeof agent.id !== 'string' ||
        agent.id.length < 1 ||
        agent.id.length > 64 ||
        typeof agent.label !== 'string' ||
        agent.label.length < 1 ||
        agent.label.length > 80 ||
        !isOptionalBoundedString(agent.role, 120) ||
        !isOptionalBoundedString(agent.runtime, 80) ||
        !isOptionalBoundedString(agent.model, 120) ||
        !isOptionalBoundedString(agent.provider, 80) ||
        (agent.activity !== undefined &&
          !AGENT_ACTIVITIES.has(String(agent.activity))) ||
        (agent.currentTaskId !== undefined &&
          agent.currentTaskId !== null &&
          (typeof agent.currentTaskId !== 'string' ||
            agent.currentTaskId.length > 128)) ||
        (agent.capabilities !== undefined &&
          (!Array.isArray(agent.capabilities) ||
            agent.capabilities.length > 32 ||
            agent.capabilities.some(
              (capability) =>
                typeof capability !== 'string' || capability.length > 64,
            ))) ||
        (agent.lastSeen !== undefined &&
          agent.lastSeen !== null &&
          !isIsoDate(agent.lastSeen))
      ) {
        return false
      }
    }
  }
  if (value.schedulers !== undefined) {
    if (!Array.isArray(value.schedulers) || value.schedulers.length > 8)
      return false
    const schedulerKinds = new Set([
      'hermes-cron',
      'openclaw-cron',
      'windows-task-scheduler',
    ])
    const schedulerStatuses = new Set(['ok', 'unavailable', 'error'])
    const jobStatuses = new Set([
      'ok',
      'error',
      'running',
      'scheduled',
      'paused',
      'never',
      'unknown',
    ])
    for (const scheduler of value.schedulers) {
      if (
        !isRecord(scheduler) ||
        !hasOnlyKeys(scheduler, SCHEDULER_KEYS) ||
        !schedulerKinds.has(String(scheduler.kind)) ||
        typeof scheduler.label !== 'string' ||
        scheduler.label.length < 1 ||
        scheduler.label.length > 80 ||
        !schedulerStatuses.has(String(scheduler.status)) ||
        !isSnapshotTime(scheduler.collectedAt) ||
        !isCollectorTelemetryError(
          scheduler.error,
          SCHEDULER_TELEMETRY_ERRORS,
        ) ||
        !Array.isArray(scheduler.jobs) ||
        scheduler.jobs.length > 128
      )
        return false
      for (const job of scheduler.jobs) {
        if (
          !isRecord(job) ||
          !hasOnlyKeys(job, SCHEDULED_JOB_KEYS) ||
          typeof job.id !== 'string' ||
          job.id.length < 1 ||
          job.id.length > 128 ||
          typeof job.name !== 'string' ||
          job.name.length < 1 ||
          job.name.length > 120 ||
          job.teamId !== nodeId ||
          job.scheduler !== scheduler.kind ||
          typeof job.schedule !== 'string' ||
          job.schedule.length > 120 ||
          typeof job.enabled !== 'boolean' ||
          typeof job.state !== 'string' ||
          job.state.length > 40 ||
          !jobStatuses.has(String(job.lastStatus)) ||
          (job.lastRunAt !== null && !isIsoDate(job.lastRunAt)) ||
          (job.nextRunAt !== null && !isIsoDate(job.nextRunAt))
        )
          return false
      }
    }
  }
  if (value.usage !== undefined) {
    const usage = value.usage
    if (
      !isRecord(usage) ||
      !hasOnlyKeys(usage, USAGE_KEYS) ||
      !new Set(['ok', 'unavailable', 'error']).has(String(usage.status)) ||
      usage.windowDays !== 30 ||
      !new Set(['reported', 'unavailable']).has(String(usage.provenance)) ||
      (usage.status === 'ok' && usage.provenance !== 'reported') ||
      (usage.status === 'ok' && usage.collectedAt === null) ||
      (usage.status !== 'ok' && usage.provenance !== 'unavailable') ||
      (usage.collectedAt !== null && !isSnapshotTime(usage.collectedAt)) ||
      !isCollectorTelemetryError(usage.error, USAGE_TELEMETRY_ERRORS) ||
      USAGE_COUNTER_KEYS.some((key) => !isUsageCounter(usage[key])) ||
      !Array.isArray(usage.models) ||
      usage.models.length > 8 ||
      (usage.status !== 'ok' &&
        (usage.models.length > 0 ||
          USAGE_COUNTER_KEYS.some((key) => usage[key] !== 0)))
    )
      return false
    for (const model of usage.models) {
      if (
        !isRecord(model) ||
        !hasOnlyKeys(model, USAGE_MODEL_KEYS) ||
        !isSafeUsageIdentifier(model.model, 'model') ||
        !isSafeUsageIdentifier(model.provider, 'provider') ||
        USAGE_COUNTER_KEYS.some((key) => !isUsageCounter(model[key]))
      )
        return false
    }
  }
  return true
}

function readSnapshot(
  directory: string,
  nodeId: FleetNodeId,
): FleetNodeSnapshot | null {
  const file = join(directory, `${nodeId}.json`)
  if (!existsSync(file)) return null
  try {
    if (statSync(file).size > SNAPSHOT_LIMIT_BYTES) return null
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isFleetNodeSnapshot(parsed, nodeId) ? parsed : null
  } catch {
    return null
  }
}

export function buildFleetState(
  directory: string,
  now = Date.now(),
): FleetState {
  const nodes = FLEET_NODE_MANIFEST.map((manifest) =>
    applyNodeSnapshot(manifest, readSnapshot(directory, manifest.id), now),
  )
  return {
    generatedAt: new Date(now).toISOString(),
    snapshotDirectory: directory,
    nodes,
    tasks: [],
    lineage: [],
  }
}

export const Route = createFileRoute('/api/fleet-state')({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }
        return Response.json(buildFleetState(snapshotDirectory()))
      },
    },
  },
})
