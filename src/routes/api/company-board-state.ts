import { join } from 'node:path'
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { buildCompanyBoardState } from '../../lib/company-board-view'
import { isAuthenticated } from '../../server/auth-middleware'
import { getCompanyBoardPaths } from '../../server/company-board-paths'
import {
  readCompanyEvents,
  readCompanyTasks,
} from '../../server/company-board-store'
import { CompanyHostControlStore } from '../../server/company-host-control-store'
import { loadBundledPmOnboardingCertifications } from '../../server/company-pm-onboarding-certification-evidence'
import { getClaudeRoot } from '../../server/claude-paths'
import { getStateDir } from '../../server/workspace-state-dir'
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
  return configured === 'mac-studio' ? configured : 'mini'
}

export const Route = createFileRoute('/api/company-board-state')({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }
        try {
          const fleet = buildFleetState(snapshotDirectory())
          const workspaceStateDir = getStateDir()
          const paths = getCompanyBoardPaths(workspaceStateDir)
          const hostControl = new CompanyHostControlStore(
            paths.hostControl,
          ).read()
          return Response.json(
            buildCompanyBoardState(fleet, activeHostId(), Date.now(), {
              tasks: readCompanyTasks(workspaceStateDir),
              recentEvents: readCompanyEvents(workspaceStateDir, 100),
              hostControl,
              onboardingCertifications:
                loadBundledPmOnboardingCertifications(),
            }),
          )
        } catch {
          return json(
            { error: 'Company Board state unavailable' },
            { status: 503 },
          )
        }
      },
    },
  },
})
