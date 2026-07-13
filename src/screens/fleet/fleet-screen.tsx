import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowReloadHorizontalIcon } from '@hugeicons/core-free-icons'
import type {
  FleetState,
  FleetTaskStatus,
  MetricsSource,
  SwarmHealthSource,
  TaskSource,
} from '@/lib/fleet-types'
import type {
  CompanyBoardState,
  CompanyTaskStatus,
} from '@/lib/company-board-types'
import { mergeFleetSources } from '@/lib/fleet-state'

const FleetGame = lazy(() => import('./fleet-game'))

function fleetTaskStatus(status: CompanyTaskStatus): FleetTaskStatus {
  if (status === 'done' || status === 'approved') return 'done'
  if (status === 'blocked' || status === 'failed') return 'blocked'
  if (
    status === 'review_requested' ||
    status === 'pm_review' ||
    status === 'mini_review'
  ) return 'review'
  if (status === 'queued') return 'backlog'
  if (status === 'claimed' || status === 'planning') return 'todo'
  return 'in_progress'
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`${url} returned ${response.status}`)
  return response.json() as Promise<T>
}

async function fetchOptionalJson<T>(url: string, fallback: T): Promise<T> {
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3_000),
    })
    if (!response.ok) return fallback
    return (await response.json()) as T
  } catch {
    return fallback
  }
}

export async function fetchFleetSources(): Promise<{
  base: FleetState
  swarm: SwarmHealthSource
  tasks: TaskSource
  metrics: MetricsSource
  board: CompanyBoardState
}> {
  const [base, board, swarm, tasks, metrics] = await Promise.all([
    fetchJson<FleetState>('/api/fleet-state'),
    fetchJson<CompanyBoardState>('/api/company-board-state'),
    fetchOptionalJson<SwarmHealthSource>('/api/swarm-health', {}),
    fetchOptionalJson<TaskSource>('/api/claude-tasks?include_done=true', {}),
    fetchOptionalJson<MetricsSource>('/api/system-metrics', {}),
  ])
  return { base, swarm, tasks, metrics, board }
}

export function applyCompanyBoardRegistry(
  state: FleetState,
  board: CompanyBoardState,
): FleetState {
  const nodes = state.nodes.map((node) => {
    const existing = new Map(node.agents.map((agent) => [agent.id, agent]))
    const workers = board.workers.filter((worker) => worker.teamId === node.id)
    const agents = workers.map((worker) => {
      const current = existing.get(worker.id)
      const activity =
        node.presence !== 'online'
          ? ('offline' as const)
          : worker.status === 'working'
            ? ('working' as const)
            : worker.status === 'reviewing'
              ? ('reviewing' as const)
              : worker.status === 'blocked'
                ? ('blocked' as const)
                : worker.status === 'resting'
                  ? ('resting' as const)
                  : worker.status === 'offline'
                    ? ('offline' as const)
                    : (current?.activity ?? ('idle' as const))
      return {
        id: worker.id,
        label: worker.label,
        role: worker.role,
        runtime: worker.runtime,
        model: worker.model,
        provider: worker.provider,
        nodeId: node.id,
        activity,
        currentTaskId: worker.currentTaskId ?? current?.currentTaskId ?? null,
        capabilities: worker.capabilities,
        lastSeen: worker.lastSeen ?? current?.lastSeen ?? node.lastSeen,
      }
    })
    return { ...node, agents: workers.length ? agents : node.agents }
  })
  const boardTaskIds = new Set(board.tasks.map((task) => task.id))
  const tasks = [
    ...state.tasks.filter((task) => !boardTaskIds.has(task.id)),
    ...board.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: fleetTaskStatus(task.status),
      assignee: task.assignedWorkerId,
      createdBy: task.createdBy,
      nodeId: task.executionNodeId,
      updatedAt: task.updatedAt,
    })),
  ]
  return { ...state, nodes, tasks }
}

export function FleetScreen() {
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>('mini')
  const [reducedMotion, setReducedMotion] = useState(false)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReducedMotion(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const query = useQuery({
    queryKey: ['fleet-office'],
    queryFn: fetchFleetSources,
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  })

  const state = useMemo(() => {
    if (!query.data) return null
    const merged = mergeFleetSources(
      query.data.base,
      query.data.swarm,
      query.data.tasks,
      query.data.metrics,
    )
    return applyCompanyBoardRegistry(merged, query.data.board)
  }, [query.data])

  if (query.isError) {
    return (
      <div className="flex h-full items-center justify-center bg-[#101c26] p-6 text-center">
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
            className="mt-4 rounded-lg bg-cyan-300 px-4 py-2 text-sm font-semibold text-slate-950"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!state) {
    return (
      <div className="flex h-full items-center justify-center bg-[#101c26] text-sm text-slate-400">
        Loading pixel office…
      </div>
    )
  }

  const selectedAgent =
    state.nodes
      .flatMap((node) => node.agents)
      .find((agent) => agent.id === selectedAgentId) ?? null
  const activeTasks = query.data.board.tasks.filter(
    (task) => task.status !== 'done',
  ).length

  return (
    <div className="h-full overflow-y-auto bg-[#101c26] text-slate-100">
      <div className="relative mx-auto min-h-full max-w-[1700px] p-2 pb-24 sm:p-3">
        <section
          aria-label="Mobile fleet operational summary"
          className="mb-2 grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs sm:hidden"
        >
          <div>
            <p className="font-semibold text-[#f8ebc9]">Selected worker</p>
            <p className="mt-1 truncate text-cyan-200">
              {selectedAgent?.label ?? 'None selected'}
            </p>
            <p className="uppercase text-slate-400">
              {selectedAgent?.activity ?? 'unknown'}
            </p>
          </div>
          <div>
            <p className="font-semibold text-[#f8ebc9]">Board truth</p>
            <p className="mt-1">{activeTasks} active tasks</p>
            <p className="text-slate-400">
              {query.data.board.writeEnabled ? 'Writes enabled' : 'Read only'}
            </p>
          </div>
          <div className="col-span-2 flex gap-2 overflow-x-auto pt-1">
            {state.nodes.map((node) => (
              <span
                key={node.id}
                className="shrink-0 rounded border border-white/10 bg-slate-950/30 px-2 py-1"
              >
                {node.label}: {node.agents.length} · {node.presence}
              </span>
            ))}
          </div>
          <p className="col-span-2 text-[10px] text-slate-400">
            Swipe the office horizontally to inspect rooms. Operational state remains visible here.
          </p>
        </section>

        <section className="relative h-fit min-h-[420px] min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#101c26] shadow-[0_24px_80px_rgba(0,0,0,0.4)]">
          <Suspense
            fallback={
              <div className="flex min-h-[420px] items-center justify-center text-sm text-slate-500">
                Loading production pixel office…
              </div>
            }
          >
            <FleetGame
              state={state}
              selectedAgentId={selectedAgentId}
              onSelectAgent={setSelectedAgentId}
              reducedMotion={reducedMotion}
            />
          </Suspense>

          <button
            type="button"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            title="Refresh Board and fleet state"
            aria-label="Refresh Board and fleet state"
            className="absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded border border-slate-700/70 bg-[#132634]/90 px-2.5 py-1.5 text-[10px] font-semibold text-slate-200 shadow-lg backdrop-blur hover:bg-[#1b3443] disabled:opacity-50"
          >
            <HugeiconsIcon
              icon={ArrowReloadHorizontalIcon}
              size={13}
              className={query.isFetching ? 'animate-spin' : ''}
            />
            {query.data.board.writeEnabled ? 'WRITES ENABLED' : 'READ ONLY'} · 30s
          </button>
        </section>

        <section
          aria-label="Company Board operational status"
          className="mt-2 grid gap-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs sm:grid-cols-3"
        >
          <p><span className="font-semibold text-[#f8ebc9]">Registry:</span> {query.data.board.workers.length} workers / {query.data.board.teams.length} teams</p>
          <p><span className="font-semibold text-[#f8ebc9]">Tasks:</span> {query.data.board.tasks.filter((task) => task.status !== 'done').length} active from Board projection</p>
          <p><span className="font-semibold text-[#f8ebc9]">Host:</span> {query.data.board.host.mode.replaceAll('_', ' ')} · epoch {query.data.board.host.leaseEpoch ?? 'none'} · {query.data.board.host.failoverReady ? 'failover ready' : 'failover not ready'}</p>
          <p className="text-slate-300 sm:col-span-3">Status uses text as well as color. Motion preference: {reducedMotion ? 'reduced' : 'standard'}.</p>
        </section>

        <p className="px-2 pt-2 text-center text-[9px] text-slate-600">
          ChatGPT/Codex scene provenance in{' '}
          <code>public/assets/fleet/chatgpt-art/SCENE-PROVENANCE.json</code>
          {' · '}Character provenance in{' '}
          <code>public/assets/fleet/company/ASSET-PROVENANCE.json</code>
        </p>
      </div>
    </div>
  )
}
