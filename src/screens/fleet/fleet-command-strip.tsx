import type { KeyboardEvent } from 'react'
import type { FleetNode, FleetNodeId } from '@/lib/fleet-types'

type FleetCommandNode = FleetNode & {
  freshness?: string
  sourceHealth?: string
}

type Props = {
  nodes: Array<FleetCommandNode>
  selectedNodeId: FleetNodeId
  selectedAgentId: string | null
  onSelectNode: (id: FleetNodeId) => void
  onSelectAgent: (id: string) => void
  campusMode: boolean
  onCampusModeChange: (enabled: boolean) => void
  onFullscreen: (trigger: HTMLButtonElement) => void
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const group = event.currentTarget.closest<HTMLElement>('[data-roving-group]')
  if (!group) return false
  const available = Array.from(
    group.querySelectorAll<HTMLButtonElement>('button'),
  )
  const current = available.findIndex(
    (button) => button === event.currentTarget,
  )
  let next = current
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
    next = (current + 1) % available.length
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
    next = (current - 1 + available.length) % available.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = available.length - 1
  else return false
  event.preventDefault()
  available[next]?.focus()
  return true
}

export function FleetCommandStrip({
  nodes,
  selectedNodeId,
  selectedAgentId,
  onSelectNode,
  onSelectAgent,
  campusMode,
  onCampusModeChange,
  onFullscreen,
}: Props) {
  const selectedNode =
    nodes.find((node) => node.id === selectedNodeId) ?? nodes.at(0)
  const workers = selectedNode?.agents ?? []
  const selected =
    workers.find((worker) => worker.id === selectedAgentId) ?? null

  return (
    <section
      aria-label="Fleet command controls"
      className="rounded-xl border border-white/10 bg-[#192b36] p-2 text-xs shadow-lg sm:p-3"
    >
      <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Office rooms"
          data-roving-group
          className="grid min-w-0 grid-cols-3 gap-2 sm:flex sm:flex-1"
        >
          {nodes.map((node) => (
            <button
              key={node.id}
              id={`fleet-room-tab-${node.id}`}
              type="button"
              role="tab"
              aria-controls="fleet-room-panel"
              aria-selected={node.id === selectedNodeId}
              aria-label={`${node.label}, ${node.presence}, ${node.sourceHealth ?? node.source} source, heartbeat ${node.freshness ?? 'unknown'}, ${node.agents.length} workers`}
              tabIndex={node.id === selectedNodeId ? 0 : -1}
              onClick={() => onSelectNode(node.id)}
              onKeyDown={(event) => {
                if (moveFocus(event)) return
                if (event.key === 'Enter' || event.key === ' ')
                  onSelectNode(node.id)
              }}
              className={`min-h-11 min-w-0 rounded-lg border px-2 py-2 text-center font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-cyan-300 sm:px-4 sm:text-left ${node.id === selectedNodeId ? 'border-cyan-300/60 bg-cyan-300/15 text-cyan-100 ring-1 ring-cyan-300/30' : 'border-white/10 bg-slate-950/25 text-slate-300'}`}
            >
              {node.shortLabel}
              <span className="hidden font-normal text-slate-400 sm:ml-2 sm:inline">
                {node.presence} · {node.sourceHealth ?? node.source}
              </span>
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button
            type="button"
            aria-pressed={campusMode}
            onClick={() => onCampusModeChange(!campusMode)}
            className="min-h-11 min-w-0 rounded-lg border border-white/15 bg-slate-950/30 px-2 py-2 font-semibold text-slate-100 outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 sm:px-3"
          >
            {campusMode ? 'Return to roster' : 'Explore Campus'}
          </button>
          <button
            type="button"
            onClick={(event) => onFullscreen(event.currentTarget)}
            aria-label="Fleet fullscreen"
            className="min-h-11 min-w-0 rounded-lg border border-violet-300/30 bg-violet-300/10 px-2 py-2 font-semibold text-violet-100 outline-none focus-visible:ring-2 focus-visible:ring-violet-300 sm:px-3"
          >
            Fullscreen
          </button>
        </div>
      </div>

      <div
        id="fleet-room-panel"
        role="tabpanel"
        aria-labelledby={`fleet-room-tab-${selectedNodeId}`}
        className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(240px,.45fr)]"
      >
        <ul
          aria-label="Worker roster"
          data-room-label={selectedNode?.label ?? 'Room'}
          data-roving-group
          className="grid min-w-0 list-none grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3"
        >
          {workers.length ? (
            workers.map((worker) => (
              <li key={worker.id} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={worker.id === selectedAgentId}
                  aria-label={`${worker.label}, ${worker.role}, ${worker.activity}${worker.currentTaskId ? `, task ${worker.currentTaskId}` : ', no active task'}`}
                  tabIndex={worker.id === selectedAgentId ? 0 : -1}
                  onClick={() => onSelectAgent(worker.id)}
                  onKeyDown={(event) => {
                    if (moveFocus(event)) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelectAgent(worker.id)
                    }
                  }}
                  className={`min-h-11 w-full min-w-0 rounded-lg border px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${worker.id === selectedAgentId ? 'border-cyan-300/60 bg-cyan-300/15 ring-1 ring-cyan-300/30' : 'border-white/10 bg-slate-950/30'}`}
                >
                  <span className="block font-semibold text-slate-100">
                    {worker.label}
                  </span>
                  <span className="block text-slate-400">
                    {worker.activity} · {worker.role}
                  </span>
                </button>
              </li>
            ))
          ) : (
            <li>
              <p className="py-3 text-slate-400">
                No configured workers reported for this room.
              </p>
            </li>
          )}
        </ul>
        <aside
          aria-label="Selected worker inspector"
          className="rounded-lg border border-white/10 bg-slate-950/25 p-3"
        >
          <p className="font-semibold text-[#f8ebc9]">WORKER INSPECTOR</p>
          {selected ? (
            <>
              <p className="mt-1 text-sm font-semibold text-cyan-100">
                {selected.label}
              </p>
              <p className="text-slate-300">
                {selected.activity} · {selected.role}
              </p>
              <p className="mt-1 text-slate-400">
                {selected.currentTaskId
                  ? `Active task ${selected.currentTaskId}`
                  : 'No active task reported'}
              </p>
              <p className="text-slate-400">
                Last seen {selected.lastSeen ?? 'not reported'}
              </p>
            </>
          ) : (
            <p className="mt-1 text-slate-400">
              Select a worker to inspect truthful runtime state.
            </p>
          )}
        </aside>
      </div>
    </section>
  )
}
