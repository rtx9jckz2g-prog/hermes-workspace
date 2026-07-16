import type {
  CompanyBoardState,
  CompanyTeam,
  CompanyWorker,
} from '@/lib/company-board-types'

export type FleetRoomRoster = {
  team: CompanyTeam
  pmDesk: CompanyWorker | null
  workerDesks: Array<CompanyWorker>
  warning: string | null
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function buildFleetRoomRosters(
  board: Pick<CompanyBoardState, 'teams' | 'workers'>,
): Array<FleetRoomRoster> {
  return [...board.teams]
    .sort((left, right) => compareIds(left.id, right.id))
    .map((team) => {
      const workers = board.workers
        .filter((worker) => worker.teamId === team.id)
        .sort((left, right) => compareIds(left.id, right.id))
      const declaredPm =
        workers.find((worker) => worker.id === team.pmWorkerId) ?? null
      const pmRoleValid =
        declaredPm?.role === 'pm' || declaredPm?.role === 'senior-pm'
      const pmDesk = pmRoleValid ? declaredPm : null
      const workerDesks = workers.filter(
        (worker) => worker.id !== pmDesk?.id,
      )
      const warning = !declaredPm
        ? `PM ${team.pmWorkerId} is not present in this team registry`
        : !pmRoleValid
          ? `Declared PM ${declaredPm.id} has non-PM role ${declaredPm.role}`
          : null
      return { team, pmDesk, workerDesks, warning }
    })
}

type Props = {
  board: Pick<CompanyBoardState, 'teams' | 'workers'>
  boardLive: boolean
}

export function FleetRoomRoster({ board, boardLive }: Props) {
  const rooms = boardLive ? buildFleetRoomRosters(board) : []

  return (
    <section
      aria-label="Registry room and desk map"
      className="mt-2 rounded-xl border border-white/10 bg-[#192b36] p-3"
    >
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold tracking-[0.12em] text-[#f8ebc9]">
            REGISTRY DESK MAP
          </h2>
          <p className="mt-1 text-xs text-slate-300">
            Logical PM and worker desks from live Company Board registry truth
          </p>
        </div>
        <p className="text-xs text-slate-400">
          {boardLive
            ? `${rooms.length} rooms · ${rooms.reduce((count, room) => count + (room.pmDesk ? 1 : 0) + room.workerDesks.length, 0)} assigned desks`
            : 'Board unavailable · desk map suppressed'}
        </p>
      </div>

      {!boardLive ? (
        <p role="status" className="mt-3 text-sm text-amber-100">
          Live Board registry is unavailable. Cached workers are not presented as
          current desk assignments.
        </p>
      ) : rooms.length === 0 ? (
        <p role="status" className="mt-3 text-sm text-amber-100">
          Live Board reported no registered team rooms.
        </p>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rooms.map(({ team, pmDesk, workerDesks, warning }) => (
            <article
              key={team.id}
              className="min-w-0 rounded-lg border border-white/10 bg-[#12232e] p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-white">
                    {team.label}
                  </h3>
                  <p className="truncate text-xs text-slate-400">
                    {team.roomLabel}
                  </p>
                </div>
                <span className="shrink-0 rounded border border-cyan-200/20 px-2 py-1 text-[11px] text-cyan-100">
                  {workerDesks.length} worker desks
                </span>
              </div>

              <dl className="mt-3 grid gap-2 text-xs">
                <div className="rounded border border-amber-200/20 bg-amber-100/5 p-2">
                  <dt className="font-semibold text-amber-100">PM desk</dt>
                  <dd className="mt-1 text-slate-200">
                    {pmDesk
                      ? `${pmDesk.label} · ${pmDesk.role} · ${pmDesk.status}`
                      : `Unassigned · expected ${team.pmWorkerId}`}
                  </dd>
                </div>
                {workerDesks.map((worker) => (
                  <div
                    key={worker.id}
                    className="rounded border border-white/10 p-2"
                  >
                    <dt className="font-semibold text-slate-100">
                      Worker desk · {worker.label}
                    </dt>
                    <dd className="mt-1 text-slate-400">
                      {worker.role} · {worker.status}
                    </dd>
                  </div>
                ))}
                {workerDesks.length === 0 && (
                  <div className="rounded border border-dashed border-white/10 p-2 text-slate-400">
                    No registered worker desks
                  </div>
                )}
              </dl>

              {warning && (
                <p role="alert" className="mt-2 text-xs text-amber-100">
                  {warning}
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
