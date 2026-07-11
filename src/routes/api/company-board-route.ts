import { join } from 'node:path'
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { resolveCompanyBoardRoute } from '../../lib/company-board-resolver'
import { isAuthenticated } from '../../server/auth-middleware'
import { getCompanyBoardPaths } from '../../server/company-board-paths'
import { CompanyHostControlStore } from '../../server/company-host-control-store'
import { getClaudeRoot } from '../../server/claude-paths'
import { getStateDir } from '../../server/workspace-state-dir'
import { buildFleetState } from './fleet-state'
import type {
  CompanyBoardHostEndpoint,
  CompanyBoardHostHealth,
} from '../../lib/company-board-resolver'

function snapshotDirectory(): string {
  return (
    process.env.HERMES_FLEET_STATE_DIR?.trim() ||
    join(getClaudeRoot(), 'fleet', 'nodes')
  )
}

function configuredEndpoints(): Array<CompanyBoardHostEndpoint> {
  const candidates: Array<
    [CompanyBoardHostEndpoint['hostId'], string | undefined]
  > = [
    ['mac-studio', process.env.COMPANY_BOARD_MAC_URL?.trim()],
    ['mini', process.env.COMPANY_BOARD_MINI_URL?.trim()],
  ]
  return candidates.flatMap(([hostId, baseUrl]) =>
    baseUrl ? [{ hostId, baseUrl }] : [],
  )
}

export const Route = createFileRoute('/api/company-board-route')({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }
        try {
          const fleet = buildFleetState(snapshotDirectory())
          const health: Array<CompanyBoardHostHealth> = [
            'mac-studio',
            'mini',
          ].map((hostId) => {
            const node = fleet.nodes.find((item) => item.id === hostId)
            return {
              hostId: hostId as CompanyBoardHostHealth['hostId'],
              reachable: node?.presence === 'online',
              checkedAt: fleet.generatedAt,
            }
          })
          const paths = getCompanyBoardPaths(getStateDir())
          const control = new CompanyHostControlStore(paths.hostControl).read()
          return Response.json(
            resolveCompanyBoardRoute(
              control,
              configuredEndpoints(),
              health,
              Date.now(),
            ),
          )
        } catch {
          return json(
            { error: 'Company Board route unavailable' },
            { status: 503 },
          )
        }
      },
    },
  },
})
