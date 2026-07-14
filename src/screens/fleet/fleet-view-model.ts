import type { CompanyBoardState, CompanyTaskStatus } from '@/lib/company-board-types'
import type { FleetPresence, FleetState } from '@/lib/fleet-types'

const TERMINAL_TASKS = new Set<CompanyTaskStatus>([
  'approved', 'done', 'failed', 'cancelled',
])

export type FleetFreshness = 'live' | 'stale' | 'offline' | 'unknown'
export type FleetSourceHealth = 'healthy' | 'degraded' | 'unavailable'
export type FleetRuntimeSourceAvailability = {
  swarm: boolean
  tasks: boolean
  metrics: boolean
}

const ALL_RUNTIME_SOURCES_AVAILABLE: FleetRuntimeSourceAvailability = {
  swarm: true,
  tasks: true,
  metrics: true,
}

function freshness(lastSeen: string | null, presence: FleetPresence, now: number): FleetFreshness {
  if (!lastSeen) return presence === 'stale' ? 'stale' : presence === 'offline' ? 'unknown' : 'unknown'
  const seen = Date.parse(lastSeen)
  if (!Number.isFinite(seen) || seen > now + 5 * 60_000) return 'unknown'
  const age = now - seen
  if (presence === 'online' && age <= 2 * 60_000) return 'live'
  if (age <= 24 * 60 * 60_000) return 'stale'
  return 'offline'
}

export function buildFleetViewModel(
  state: FleetState,
  board: CompanyBoardState,
  now = Date.now(),
  sourceAvailability: FleetRuntimeSourceAvailability =
    ALL_RUNTIME_SOURCES_AVAILABLE,
) {
  return {
    activeTaskCount: board.tasks.filter((task) => !TERMINAL_TASKS.has(task.status)).length,
    writeEnabled: board.writeEnabled,
    nodes: state.nodes.map((node) => {
      const nodeFreshness = freshness(node.lastSeen, node.presence, now)
      const baseSourceHealth: FleetSourceHealth = node.source === 'manifest'
        ? 'unavailable'
        : nodeFreshness === 'live'
          ? 'healthy'
          : 'degraded'
      const unavailableSources = [
        ...(!sourceAvailability.swarm ? ['swarm'] : []),
        ...(!sourceAvailability.tasks ? ['tasks'] : []),
        ...(node.id === 'mini' && !sourceAvailability.metrics ? ['metrics'] : []),
      ]
      const sourceHealth: FleetSourceHealth =
        baseSourceHealth === 'unavailable'
          ? 'unavailable'
          : unavailableSources.length
            ? 'degraded'
            : baseSourceHealth
      return {
        ...node,
        freshness: nodeFreshness,
        sourceHealth,
        unavailableSources,
        isLive: node.presence === 'online' && nodeFreshness === 'live',
        accessibleStatus: `${node.label}, ${node.presence}, ${sourceHealth} source, ${node.agents.length} workers${unavailableSources.length ? `, unavailable ${unavailableSources.join(', ')}` : ''}`,
      }
    }),
  }
}
