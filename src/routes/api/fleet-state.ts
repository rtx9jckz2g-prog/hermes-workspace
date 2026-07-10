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

function readSnapshot(
  directory: string,
  nodeId: FleetNodeId,
): FleetNodeSnapshot | null {
  const file = join(directory, `${nodeId}.json`)
  if (!existsSync(file)) return null
  try {
    if (statSync(file).size > SNAPSHOT_LIMIT_BYTES) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as FleetNodeSnapshot
    return parsed.id === nodeId ? parsed : null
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
