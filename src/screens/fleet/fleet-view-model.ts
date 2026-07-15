import type {
  CompanyBoardState,
  CompanyTaskStatus,
} from '@/lib/company-board-types'
import type {
  FleetPresence,
  FleetState,
  FleetTaskStatus,
} from '@/lib/fleet-types'

const BOARD_TERMINAL_TASKS = new Set<CompanyTaskStatus>([
  'approved',
  'done',
  'failed',
  'cancelled',
])
const FLEET_TERMINAL_TASKS = new Set<FleetTaskStatus>([
  'approved',
  'done',
  'failed',
  'cancelled',
])
const LIVE_WINDOW_MS = 2 * 60_000
const MAX_FUTURE_SKEW_MS = 5 * 60_000

export type FleetFreshness = 'live' | 'stale' | 'offline' | 'unknown'
export type FleetSourceHealth = 'healthy' | 'degraded' | 'unavailable'
export type FleetSourceStatus = 'live' | 'stale' | 'unavailable'
export type FleetSourceEvidence = {
  available: boolean
  timestamp: string | number | null
  error: string | null
}
export type FleetSourceObservation = {
  status: FleetSourceStatus
  timestamp: string | null
  ageMs: number | null
  error: string | null
}
export type FleetRuntimeSourceAvailability = {
  swarm: boolean
  tasks: boolean
  metrics: boolean
}
export type FleetSourceEvidenceMap = {
  fleet: FleetSourceEvidence
  board: FleetSourceEvidence
  swarm: FleetSourceEvidence
  tasks: FleetSourceEvidence
  metrics: FleetSourceEvidence
}

const ALL_RUNTIME_SOURCES_AVAILABLE: FleetRuntimeSourceAvailability = {
  swarm: true,
  tasks: true,
  metrics: true,
}

function timestampToIso(value: string | number | null): string | null {
  if (value === null) return null
  if (typeof value === 'string')
    return Number.isFinite(Date.parse(value)) ? value : null
  const numeric = value < 10_000_000_000 ? value * 1000 : value
  return Number.isFinite(numeric) ? new Date(numeric).toISOString() : null
}

export function classifyFleetSource(
  evidence: FleetSourceEvidence,
  now = Date.now(),
): FleetSourceObservation {
  const timestamp = timestampToIso(evidence.timestamp)
  const rawAgeMs = timestamp ? now - Date.parse(timestamp) : null
  if (!evidence.available) {
    return {
      status: 'unavailable',
      timestamp,
      ageMs:
        rawAgeMs !== null && rawAgeMs >= -MAX_FUTURE_SKEW_MS
          ? Math.max(0, rawAgeMs)
          : null,
      error: evidence.error ?? 'Source request failed',
    }
  }
  if (!timestamp) {
    return {
      status: 'unavailable',
      timestamp: null,
      ageMs: null,
      error: evidence.error ?? 'Timestamp not reported',
    }
  }
  const ageMs = rawAgeMs!
  if (ageMs < -MAX_FUTURE_SKEW_MS) {
    return {
      status: 'unavailable',
      timestamp,
      ageMs: null,
      error: evidence.error ?? 'Timestamp is in the future',
    }
  }
  return {
    status: ageMs <= LIVE_WINDOW_MS ? 'live' : 'stale',
    timestamp,
    ageMs: Math.max(0, ageMs),
    error: evidence.error,
  }
}

export function formatSourceAge(ageMs: number | null): string {
  if (ageMs === null) return 'age unknown'
  if (ageMs < 60_000) return `${Math.floor(ageMs / 1000)}s old`
  if (ageMs < 60 * 60_000) return `${Math.floor(ageMs / 60_000)}m old`
  return `${Math.floor(ageMs / (60 * 60_000))}h old`
}

function freshness(
  lastSeen: string | null,
  presence: FleetPresence,
  now: number,
): FleetFreshness {
  if (!lastSeen)
    return presence === 'stale'
      ? 'stale'
      : presence === 'offline'
        ? 'unknown'
        : 'unknown'
  const seen = Date.parse(lastSeen)
  if (!Number.isFinite(seen) || seen > now + MAX_FUTURE_SKEW_MS)
    return 'unknown'
  const age = now - seen
  if (presence === 'online' && age <= LIVE_WINDOW_MS) return 'live'
  if (age <= 24 * 60 * 60_000) return 'stale'
  return 'offline'
}

function defaultEvidence(
  state: FleetState,
  board: CompanyBoardState,
  availability: FleetRuntimeSourceAvailability,
): FleetSourceEvidenceMap {
  return {
    fleet: { available: true, timestamp: state.generatedAt, error: null },
    board: { available: true, timestamp: board.generatedAt, error: null },
    swarm: {
      available: availability.swarm,
      timestamp: availability.swarm ? state.generatedAt : null,
      error: availability.swarm ? null : 'Source request failed',
    },
    tasks: {
      available: availability.tasks,
      timestamp: availability.tasks ? state.generatedAt : null,
      error: availability.tasks ? null : 'Source request failed',
    },
    metrics: {
      available: availability.metrics,
      timestamp: availability.metrics ? state.generatedAt : null,
      error: availability.metrics ? null : 'Source request failed',
    },
  }
}

export function buildFleetViewModel(
  state: FleetState,
  board: CompanyBoardState,
  now = Date.now(),
  sourceEvidence:
    | FleetSourceEvidenceMap
    | FleetRuntimeSourceAvailability = ALL_RUNTIME_SOURCES_AVAILABLE,
) {
  const evidence =
    'fleet' in sourceEvidence
      ? sourceEvidence
      : defaultEvidence(state, board, sourceEvidence)
  const sources = {
    fleet: classifyFleetSource(evidence.fleet, now),
    board: classifyFleetSource(evidence.board, now),
    swarm: classifyFleetSource(evidence.swarm, now),
    tasks: classifyFleetSource(evidence.tasks, now),
    metrics: classifyFleetSource(evidence.metrics, now),
  }
  const activeTaskCount =
    sources.board.status === 'live'
      ? board.tasks.filter((task) => !BOARD_TERMINAL_TASKS.has(task.status))
          .length
      : state.tasks.filter((task) => !FLEET_TERMINAL_TASKS.has(task.status))
          .length
  return {
    sources,
    activeTaskCount,
    writeEnabled: board.writeEnabled,
    nodes: state.nodes.map((node) => {
      const nodeFreshness = freshness(node.lastSeen, node.presence, now)
      const baseSourceHealth: FleetSourceHealth =
        node.source === 'manifest'
          ? 'unavailable'
          : nodeFreshness === 'live'
            ? 'healthy'
            : 'degraded'
      const unavailableSources = [
        ...(sources.swarm.status === 'unavailable' ? ['swarm'] : []),
        ...(sources.tasks.status === 'unavailable' ? ['tasks'] : []),
        ...(node.id === 'mini' && sources.metrics.status === 'unavailable'
          ? ['metrics']
          : []),
      ]
      const staleSources = [
        ...(sources.swarm.status === 'stale' ? ['swarm'] : []),
        ...(sources.tasks.status === 'stale' ? ['tasks'] : []),
        ...(node.id === 'mini' && sources.metrics.status === 'stale'
          ? ['metrics']
          : []),
      ]
      const sourceHealth: FleetSourceHealth =
        baseSourceHealth === 'unavailable'
          ? 'unavailable'
          : unavailableSources.length || staleSources.length
            ? 'degraded'
            : baseSourceHealth
      return {
        ...node,
        freshness: nodeFreshness,
        sourceHealth,
        unavailableSources,
        staleSources,
        isLive: node.presence === 'online' && nodeFreshness === 'live',
        accessibleStatus: `${node.label}, ${node.presence}, ${sourceHealth} source, ${node.agents.length} workers${unavailableSources.length ? `, unavailable ${unavailableSources.join(', ')}` : ''}${staleSources.length ? `, stale ${staleSources.join(', ')}` : ''}`,
      }
    }),
  }
}
