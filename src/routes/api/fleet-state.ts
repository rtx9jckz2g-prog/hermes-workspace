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

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export function isFleetNodeSnapshot(
  value: unknown,
  nodeId: FleetNodeId,
): value is FleetNodeSnapshot {
  if (!isRecord(value)) return false
  if (
    value.schemaVersion !== 1 ||
    value.id !== nodeId ||
    !isIsoDate(value.collectedAt) ||
    !isIsoDate(value.lastSeen)
  ) {
    return false
  }
  if (
    value.gatewayHealthy !== undefined &&
    value.gatewayHealthy !== null &&
    typeof value.gatewayHealthy !== 'boolean'
  ) {
    return false
  }
  if (value.metrics !== undefined) {
    if (!isRecord(value.metrics)) return false
    for (const key of ['cpuPercent', 'memoryPercent', 'diskPercent']) {
      const metric = value.metrics[key]
      if (
        metric !== undefined &&
        metric !== null &&
        (typeof metric !== 'number' ||
          !Number.isFinite(metric) ||
          metric < 0 ||
          metric > 100)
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
        typeof agent.id !== 'string' ||
        agent.id.length < 1 ||
        agent.id.length > 64 ||
        typeof agent.label !== 'string' ||
        agent.label.length < 1 ||
        agent.label.length > 80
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
        !schedulerKinds.has(String(scheduler.kind)) ||
        typeof scheduler.label !== 'string' ||
        scheduler.label.length < 1 ||
        scheduler.label.length > 80 ||
        !schedulerStatuses.has(String(scheduler.status)) ||
        !isIsoDate(scheduler.collectedAt) ||
        !Array.isArray(scheduler.jobs) ||
        scheduler.jobs.length > 128
      ) return false
      for (const job of scheduler.jobs) {
        if (
          !isRecord(job) ||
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
        ) return false
      }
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
