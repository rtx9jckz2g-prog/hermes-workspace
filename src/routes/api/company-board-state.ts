import { join } from 'node:path'
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { buildCompanyBoardState } from '../../lib/company-board-view'
import { isAuthenticated } from '../../server/auth-middleware'
import { getClaudeRoot } from '../../server/claude-paths'
import { buildFleetState } from './fleet-state'
import type { FleetNodeId } from '../../lib/fleet-types'

function snapshotDirectory(): string {
  return (
    process.env.HERMES_FLEET_STATE_DIR?.trim() ||
    join(getClaudeRoot(), 'fleet', 'nodes')
  )
}

function activeHostId(): FleetNodeId {
  const configured = process.env.COMPANY_BOARD_HOST_ID?.trim()
  return configured === 'mac-studio' || configured === 'ice'
    ? configured
    : 'mini'
}

export const Route = createFileRoute('/api/company-board-state')({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }
        const fleet = buildFleetState(snapshotDirectory())
        return Response.json(buildCompanyBoardState(fleet, activeHostId()))
      },
    },
  },
})
