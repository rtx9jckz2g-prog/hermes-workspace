import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'
import { getCompanyBoardPaths } from '../../server/company-board-paths'
import { CompanyHostControlStore } from '../../server/company-host-control-store'
import {
  handleWitnessLeaseSimulation,
  witnessStatus,
} from '../../server/company-witness-pilot'
import { getStateDir } from '../../server/workspace-state-dir'

function unavailable() {
  return json(
    { error: 'Mini witness unavailable', writeEnabled: false },
    { status: 503 },
  )
}

export const Route = createFileRoute('/api/company-board-witness')({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }
        try {
          const paths = getCompanyBoardPaths(getStateDir())
          const state = new CompanyHostControlStore(paths.hostControl).read()
          return Response.json(witnessStatus(state), {
            headers: { 'cache-control': 'no-store' },
          })
        } catch {
          return unavailable()
        }
      },
      POST: async ({ request }) => {
        try {
          const paths = getCompanyBoardPaths(getStateDir())
          const state = new CompanyHostControlStore(paths.hostControl).read()
          return await handleWitnessLeaseSimulation(request, state)
        } catch {
          return unavailable()
        }
      },
    },
  },
})
