import { Suspense, lazy, useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowReloadHorizontalIcon,
  ComputerIcon,
  FlowConnectionIcon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import type {
  FleetAgent,
  FleetNode,
  FleetPresence,
  FleetState,
  MetricsSource,
  SwarmHealthSource,
  TaskSource,
} from '@/lib/fleet-types'
import { mergeFleetSources } from '@/lib/fleet-state'

const FleetGame = lazy(() => import('./fleet-game'))

const PRESENCE_STYLE: Record<FleetPresence, string> = {
  online: 'bg-emerald-400/15 text-emerald-300 border-emerald-400/30',
  stale: 'bg-amber-400/15 text-amber-300 border-amber-400/30',
  offline: 'bg-slate-400/10 text-slate-400 border-slate-400/20',
  unknown: 'bg-slate-400/10 text-slate-400 border-slate-400/20',
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`${url} returned ${response.status}`)
  return response.json() as Promise<T>
}

async function fetchFleetSources(): Promise<{
  base: FleetState
  swarm: SwarmHealthSource
  tasks: TaskSource
  metrics: MetricsSource
}> {
  const [base, swarm, tasks, metrics] = await Promise.all([
    fetchJson<FleetState>('/api/fleet-state'),
    fetchJson<SwarmHealthSource>('/api/swarm-health'),
    fetchJson<TaskSource>('/api/claude-tasks?include_done=true'),
    fetchJson<MetricsSource>('/api/system-metrics'),
  ])
  return { base, swarm, tasks, metrics }
}

function relativeTime(value: string | null): string {
  if (!value) return 'No snapshot yet'
  const delta = Date.now() - Date.parse(value)
  if (!Number.isFinite(delta)) return 'Unknown'
  const seconds = Math.max(0, Math.round(delta / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

function metricLabel(value: number | null): string {
  return value === null ? '—' : `${value}%`
}

function MachineCard({
  node,
  selected,
  onSelect,
}: {
  node: FleetNode
  selected: boolean
  onSelect: () => void
}) {
  const activeTasks = node.agents.filter((agent) => agent.currentTaskId).length
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full min-w-[205px] flex-none rounded-xl border p-3 text-left transition xl:min-w-0 ${
        selected
          ? 'border-cyan-400/50 bg-cyan-400/10 shadow-[0_0_24px_rgba(34,211,238,0.08)]'
          : 'border-white/10 bg-white/[0.035] hover:border-white/20 hover:bg-white/[0.055]'
      }`}
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-slate-100">{node.label}</p>
          <p className="text-[11px] text-slate-500">{node.roomLabel}</p>
        </div>
        <span
          className={`rounded-full border px-2 py-0.5 text-[9px] font-bold tracking-widest ${PRESENCE_STYLE[node.presence]}`}
        >
          {node.presence.toUpperCase()}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2 text-[10px] text-slate-400">
        <span>
          <b className="block text-sm text-slate-200">{node.agents.length}</b>
          agents
        </span>
        <span>
          <b className="block text-sm text-slate-200">{activeTasks}</b>running
        </span>
        <span>
          <b className="block text-sm text-slate-200">
            {metricLabel(node.metrics.memoryPercent)}
          </b>
          memory
        </span>
      </div>
      <p className="mt-2 truncate text-[10px] text-slate-500">
        Last seen {relativeTime(node.lastSeen)}
      </p>
    </button>
  )
}

function FleetControlPanel({
  state,
  selectedNodeId,
  onSelectNode,
}: {
  state: FleetState
  selectedNodeId: string
  onSelectNode: (node: FleetNode) => void
}) {
  const activeTasks = state.tasks.filter((task) => task.status !== 'done')
  return (
    <aside className="min-w-0 rounded-2xl border border-emerald-300/10 bg-[#0a1a24]/95 p-3 shadow-2xl">
      <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-300">
            Squads & nodes
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Live + last-known fleet
          </p>
        </div>
        <HugeiconsIcon
          icon={ComputerIcon}
          size={18}
          className="text-emerald-300"
        />
      </div>

      <div className="flex gap-2 overflow-x-auto pb-2 xl:flex-col xl:overflow-visible">
        {state.nodes.map((node) => (
          <MachineCard
            key={node.id}
            node={node}
            selected={node.id === selectedNodeId}
            onSelect={() => onSelectNode(node)}
          />
        ))}
      </div>

      <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-amber-300">
          <HugeiconsIcon icon={FlowConnectionIcon} size={14} /> Live activity
        </div>
        {activeTasks.length ? (
          <div className="mt-2 space-y-2">
            {activeTasks.slice(0, 4).map((task) => (
              <div key={task.id} className="border-l-2 border-cyan-400/40 pl-2">
                <p className="truncate text-[11px] text-slate-200">
                  {task.title}
                </p>
                <p className="mt-0.5 text-[9px] uppercase tracking-wide text-slate-500">
                  {task.status} · {task.assignee || 'unassigned'}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            No active task events. The office stays calm instead of simulating
            work.
          </p>
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-[9px] uppercase tracking-wider text-slate-500">
        <span className="rounded-lg border border-emerald-400/15 bg-emerald-400/5 px-2 py-2">
          <b className="block text-emerald-300">Live</b> local APIs
        </span>
        <span className="rounded-lg border border-slate-400/15 bg-slate-400/5 px-2 py-2">
          <b className="block text-slate-300">Cached</b> remote nodes
        </span>
      </div>
    </aside>
  )
}

function AgentPanel({
  agent,
  node,
  state,
}: {
  agent: FleetAgent | null
  node: FleetNode | null
  state: FleetState
}) {
  if (!agent || !node) {
    return (
      <div className="flex h-full min-h-64 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.025] p-6 text-center text-sm text-slate-500">
        Click a character in the office to inspect its live or last-known state.
      </div>
    )
  }
  const task = agent.currentTaskId
    ? (state.tasks.find((item) => item.id === agent.currentTaskId) ?? null)
    : null
  const inbound = state.lineage.filter((edge) => edge.toAgentId === agent.id)
  const outbound = state.lineage.filter((edge) => edge.fromAgentId === agent.id)
  return (
    <aside className="h-full min-w-0 rounded-2xl border border-white/10 bg-[#0d1728]/95 p-4 shadow-2xl">
      <div className="mb-4 flex items-start justify-between gap-3 border-b border-white/10 pb-4">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-cyan-300">
            Agent inspector
          </p>
          <h2 className="mt-1 text-xl font-semibold text-white">
            {agent.label}
          </h2>
          <p className="text-xs text-slate-400">{agent.role}</p>
        </div>
        <span
          className={`rounded-full border px-2 py-1 text-[9px] font-bold tracking-wider ${
            agent.activity === 'offline'
              ? PRESENCE_STYLE.offline
              : agent.activity === 'blocked'
                ? 'border-rose-400/30 bg-rose-400/10 text-rose-300'
                : 'border-cyan-400/30 bg-cyan-400/10 text-cyan-300'
          }`}
        >
          {agent.activity.toUpperCase()}
        </span>
      </div>

      <dl className="space-y-3 text-xs">
        <div>
          <dt className="text-slate-500">Machine</dt>
          <dd className="mt-0.5 text-slate-200">{node.label}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Runtime</dt>
          <dd className="mt-0.5 text-slate-200">{agent.runtime}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Model / provider</dt>
          <dd className="mt-0.5 break-words text-slate-200">
            {agent.model} · {agent.provider}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Last seen</dt>
          <dd className="mt-0.5 text-slate-200">
            {relativeTime(agent.lastSeen || node.lastSeen)}
          </dd>
        </div>
      </dl>

      <div className="mt-5 rounded-xl border border-white/10 bg-black/20 p-3">
        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
          Current task
        </p>
        {task ? (
          <div className="mt-2">
            <p className="text-sm font-medium text-white">{task.title}</p>
            <div className="mt-2 flex items-center gap-2 text-[10px] text-slate-400">
              <span className="rounded bg-cyan-400/10 px-2 py-1 text-cyan-300">
                {task.status}
              </span>
              <span>{task.id}</span>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-xs text-slate-500">
            No active task · character may idle or rest.
          </p>
        )}
      </div>

      <div className="mt-4 rounded-xl border border-white/10 bg-black/20 p-3">
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          <HugeiconsIcon icon={FlowConnectionIcon} size={14} /> Execution
          lineage
        </div>
        <p className="mt-2 text-xs text-slate-300">
          Inbound {inbound.length} · Outbound {outbound.length}
        </p>
        {inbound.slice(0, 3).map((edge) => (
          <p key={edge.id} className="mt-2 truncate text-[10px] text-slate-500">
            {edge.fromAgentId} → {edge.toAgentId} · {edge.taskId}
          </p>
        ))}
      </div>

      <div className="mt-4">
        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
          Capabilities
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {agent.capabilities.length ? (
            agent.capabilities.map((capability) => (
              <span
                key={capability}
                className="rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[9px] text-slate-300"
              >
                {capability}
              </span>
            ))
          ) : (
            <span className="text-xs text-slate-600">
              No capability snapshot
            </span>
          )}
        </div>
      </div>
    </aside>
  )
}

export function FleetScreen() {
  const [selectedNodeId, setSelectedNodeId] = useState<string>('mini')
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>('mini')
  const query = useQuery({
    queryKey: ['fleet-office'],
    queryFn: fetchFleetSources,
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  })

  const state = useMemo(() => {
    if (!query.data) return null
    return mergeFleetSources(
      query.data.base,
      query.data.swarm,
      query.data.tasks,
      query.data.metrics,
    )
  }, [query.data])

  const selectedAgent =
    state?.nodes
      .flatMap((node) => node.agents)
      .find((agent) => agent.id === selectedAgentId) ?? null
  const selectedNode =
    state?.nodes.find(
      (node) => node.id === (selectedAgent?.nodeId || selectedNodeId),
    ) ?? null

  if (query.isError) {
    return (
      <div className="flex h-full items-center justify-center bg-[#07101e] p-6 text-center">
        <div>
          <h1 className="text-xl font-semibold text-white">
            AI Fleet Office could not load
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            {query.error instanceof Error
              ? query.error.message
              : 'Unknown error'}
          </p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="mt-4 rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!state) {
    return (
      <div className="flex h-full items-center justify-center bg-[#07101e] text-sm text-slate-400">
        Loading fleet state…
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto bg-[#07101e] text-slate-100">
      <div className="mx-auto flex min-h-full max-w-[1760px] flex-col gap-4 p-4 pb-24 sm:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0c1728]/90 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-cyan-400/10 text-cyan-300">
              <HugeiconsIcon icon={UserGroupIcon} size={22} />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-semibold text-white">
                  AI Fleet Office
                </h1>
                <span className="rounded-full bg-cyan-400/10 px-2 py-0.5 text-[9px] font-bold tracking-widest text-cyan-300">
                  ISOMETRIC BETA
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Real tasks drive a WebGL pixel office · offline nodes keep their
                last-known state
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-[10px] text-slate-500">
            <span>Updated {relativeTime(state.generatedAt)}</span>
            <button
              type="button"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
              className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-slate-300 hover:bg-white/10 disabled:opacity-50"
            >
              <HugeiconsIcon
                icon={ArrowReloadHorizontalIcon}
                size={14}
                className={query.isFetching ? 'animate-spin' : ''}
              />{' '}
              Refresh
            </button>
          </div>
        </header>

        <main className="grid min-h-[650px] min-w-0 grid-cols-[minmax(0,1fr)] flex-1 gap-4 xl:grid-cols-[230px_minmax(0,1fr)_300px]">
          <FleetControlPanel
            state={state}
            selectedNodeId={selectedNodeId}
            onSelectNode={(node) => {
              setSelectedNodeId(node.id)
              setSelectedAgentId(node.agents[0]?.id ?? null)
            }}
          />
          <section className="h-fit min-h-[420px] min-w-0 max-w-full self-start overflow-hidden rounded-2xl border border-white/10 bg-[#08101f] p-2 shadow-[0_24px_80px_rgba(0,0,0,0.35)]">
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center text-sm text-slate-500">
                  Loading WebGL office…
                </div>
              }
            >
              <FleetGame
                state={state}
                selectedAgentId={selectedAgentId}
                onSelectAgent={(agentId) => {
                  const agent = state.nodes
                    .flatMap((node) => node.agents)
                    .find((item) => item.id === agentId)
                  setSelectedAgentId(agentId)
                  if (agent) setSelectedNodeId(agent.nodeId)
                }}
              />
            </Suspense>
          </section>
          <AgentPanel agent={selectedAgent} node={selectedNode} state={state} />
        </main>

        <footer className="grid gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-slate-400">
            <HugeiconsIcon
              icon={ComputerIcon}
              size={15}
              className="mr-2 inline text-cyan-300"
            />
            Rooms represent machines, not permanent agent ownership.
          </div>
          <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-slate-400">
            <HugeiconsIcon
              icon={FlowConnectionIcon}
              size={15}
              className="mr-2 inline text-amber-300"
            />
            Animated rails appear when tasks cross machines.
          </div>
          <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-slate-400">
            <HugeiconsIcon
              icon={UserGroupIcon}
              size={15}
              className="mr-2 inline text-violet-300"
            />
            Offline rooms never pretend their last-known agents are working.
          </div>
        </footer>
      </div>
    </div>
  )
}
