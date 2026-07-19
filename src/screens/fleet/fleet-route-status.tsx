import type { CompanyBoardRouteResolution } from '@/lib/company-board-resolver'
import type { CompanyBoardState } from '@/lib/company-board-types'

type Props = {
  board: CompanyBoardState
  route: CompanyBoardRouteResolution | null
  boardLive: boolean
  routeLive: boolean
}

function hostLabel(value: string): string {
  return value === 'mac-studio' ? 'Mac Studio' : 'Mini'
}

export function FleetRouteStatus({ board, route, boardLive, routeLive }: Props) {
  return (
    <section
      aria-labelledby="fleet-route-status-title"
      className="mt-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs"
    >
      <h2 id="fleet-route-status-title" className="font-semibold text-[#f8ebc9]">
        Fleet route status
      </h2>
      {!boardLive ? (
        <p className="mt-2 text-amber-100">
          Board truth unavailable or stale. Lease, route, and sync details are hidden.
        </p>
      ) : (
        <dl className="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <div>
            <dt className="font-semibold text-slate-300">Board lease holder</dt>
            <dd>{board.host.leaseEpoch === null ? 'No active lease reported' : hostLabel(board.host.activeHostId)}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-300">Discovery reason</dt>
            <dd>{routeLive && route ? route.reason.replaceAll('-', ' ') : 'Route discovery unavailable or stale'}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-300">Read candidates</dt>
            <dd>{routeLive && route ? (route.readCandidates.map((item) => hostLabel(item.hostId)).join(', ') || 'None reported') : 'Hidden while route discovery is stale or unavailable'}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-300">Discovered write target</dt>
            <dd>{routeLive && route?.writeTarget ? hostLabel(route.writeTarget.hostId) : 'None reported'}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-300">Sync</dt>
            <dd>{board.host.pendingSyncEvents === null ? 'Unknown' : `${board.host.pendingSyncEvents} pending events`}</dd>
          </div>
        </dl>
      )}
      <p className="mt-3 border-t border-white/10 pt-2 font-semibold text-cyan-100">
        Mutation gate: {board.writeEnabled ? 'enabled by Board' : 'read only'}
        {boardLive && routeLive && route?.writeTarget && !board.writeEnabled ? ' · Discovery does not enable writes' : ''}
      </p>
    </section>
  )
}
