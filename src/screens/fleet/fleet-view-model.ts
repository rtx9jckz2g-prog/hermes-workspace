import type { CompanyBoardState, CompanyTaskStatus } from '@/lib/company-board-types'
import type { FleetPresence, FleetState } from '@/lib/fleet-types'

const TERMINAL_TASKS = new Set<CompanyTaskStatus>([
  'approved', 'done', 'failed', 'cancelled',
])

export type FleetFreshness = 'live' | 'stale' | 'offline' | 'unknown'
export type FleetSourceHealth = 'healthy' | 'degraded' | 'unavailable'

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
) {
  return {
    activeTaskCount: board.tasks.filter((task) => !TERMINAL_TASKS.has(task.status)).length,
    writeEnabled: board.writeEnabled,
    nodes: state.nodes.map((node) => {
      const nodeFreshness = freshness(node.lastSeen, node.presence, now)
      const sourceHealth: FleetSourceHealth = node.source === 'manifest'
        ? 'unavailable'
        : nodeFreshness === 'live'
          ? 'healthy'
          : 'degraded'
      return {
        ...node,
        freshness: nodeFreshness,
        sourceHealth,
        isLive: node.presence === 'online' && nodeFreshness === 'live',
        accessibleStatus: `${node.label}, ${node.presence}, ${sourceHealth} source, ${node.agents.length} workers`,
      }
    }),
  }
}
