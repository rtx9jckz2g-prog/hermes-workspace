import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowReloadHorizontalIcon } from '@hugeicons/core-free-icons'
import { FleetCommandStrip } from './fleet-command-strip'
import { enterFleetFullscreen } from './fleet-fullscreen'
import { buildFleetViewModel } from './fleet-view-model'
import { SchedulerObservatory } from './scheduler-observatory'
import { UsageObservatory } from './usage-observatory'
import type { ProviderUsageResponse } from '@/routes/api/provider-usage'
import type {
  CompanyBoardState,
  CompanyTaskStatus,
} from '@/lib/company-board-types'
import type {
  FleetNodeId,
  FleetState,
  FleetTaskStatus,
  MetricsSource,
  SwarmHealthSource,
  TaskSource,
} from '@/lib/fleet-types'
import { mergeFleetSources } from '@/lib/fleet-state'

const FleetGame = lazy(() => import('./fleet-game'))

function fleetTaskStatus(status: CompanyTaskStatus): FleetTaskStatus {
  if (
    status === 'approved' ||
    status === 'done' ||
    status === 'failed' ||
    status === 'cancelled'
  ) {
    return status
  }
  if (status === 'blocked') return 'blocked'
  if (
    status === 'review_requested' ||
    status === 'pm_review' ||
    status === 'mini_review'
  )
    return 'review'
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

async function fetchProviderUsage(): Promise<ProviderUsageResponse> {
  try {
    const response = await fetch('/api/provider-usage', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    })
    const payload = (await response
      .json()
      .catch(() => null)) as ProviderUsageResponse | null
    if (response.ok && payload) return payload
    return {
      ok: false,
      updatedAt: Date.now(),
      providers: [],
      error: payload?.error ?? `Provider usage returned ${response.status}`,
    }
  } catch (error) {
    return {
      ok: false,
      updatedAt: Date.now(),
      providers: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function unavailableCompanyBoard(): CompanyBoardState {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    writeEnabled: false,
    host: {
      activeHostId: 'mac-studio',
      preferredHostId: 'mac-studio',
      standbyHostId: 'mini',
      mode: 'unavailable',
      leaseEpoch: null,
      leaseExpiresAt: null,
      failoverReady: false,
      pendingSyncEvents: 0,
      note: 'Company Board source unavailable; Fleet is showing node truth only.',
    },
    teams: [],
    workers: [],
    tasks: [],
    recentEvents: [],
  }
}

export async function fetchFleetSources(): Promise<{
  base: FleetState
  swarm: SwarmHealthSource
  tasks: TaskSource
  metrics: MetricsSource
  board: CompanyBoardState
  boardAvailable: boolean
}> {
  const [base, boardResult, swarm, tasks, metrics] = await Promise.all([
    fetchJson<FleetState>('/api/fleet-state'),
    fetchOptionalJson<CompanyBoardState | null>(
      '/api/company-board-state',
      null,
    ),
    fetchOptionalJson<SwarmHealthSource>('/api/swarm-health', {}),
    fetchOptionalJson<TaskSource>('/api/claude-tasks?include_done=true', {}),
    fetchOptionalJson<MetricsSource>('/api/system-metrics', {}),
  ])
  return {
    base,
    swarm,
    tasks,
    metrics,
    board: boardResult ?? unavailableCompanyBoard(),
    boardAvailable: boardResult !== null,
  }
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
  const [selectedNodeId, setSelectedNodeId] = useState<FleetNodeId>('mini')
  const [campusMode, setCampusMode] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  const campusRef = useRef<HTMLElement | null>(null)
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
  const providerUsageQuery = useQuery({
    queryKey: ['fleet-provider-usage'],
    queryFn: fetchProviderUsage,
    refetchInterval: 60_000,
    retry: false,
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

  if (!state || !query.data) {
    return (
      <div className="flex h-full items-center justify-center bg-[#101c26] text-sm text-slate-400">
        Loading pixel office…
      </div>
    )
  }

  const data = query.data
  const viewModel = buildFleetViewModel(
    state,
    data.board,
    Date.parse(state.generatedAt),
  )
  const handleSelectNode = (nodeId: FleetNodeId) => {
    setSelectedNodeId(nodeId)
    const firstWorker = state.nodes.find((node) => node.id === nodeId)
      ?.agents[0]
    setSelectedAgentId(firstWorker?.id ?? null)
  }
  const handleFullscreen = (trigger: HTMLButtonElement) => {
    if (!campusRef.current?.requestFullscreen) return
    void enterFleetFullscreen(campusRef.current, trigger).catch(() => undefined)
  }

  return (
    <section
      aria-label="Fleet command center"
      className="h-full max-w-full overflow-x-hidden overflow-y-auto bg-[#101c26] text-slate-100"
    >
      <div className="relative mx-auto min-h-full min-w-0 max-w-[1700px] p-2 pb-24 sm:p-3">
        <FleetCommandStrip
          nodes={viewModel.nodes}
          selectedNodeId={selectedNodeId}
          selectedAgentId={selectedAgentId}
          onSelectNode={handleSelectNode}
          onSelectAgent={setSelectedAgentId}
          campusMode={campusMode}
          onCampusModeChange={setCampusMode}
          onFullscreen={handleFullscreen}
        />

        <section
          aria-label="Fleet source health"
          className="mt-2 grid gap-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs sm:grid-cols-3"
        >
          {viewModel.nodes.map((node) => (
            <p
              key={node.id}
              className={
                node.sourceHealth === 'healthy'
                  ? 'text-emerald-100'
                  : 'text-amber-100'
              }
            >
              <span className="font-semibold">{node.shortLabel}:</span>{' '}
              {node.sourceHealth} source · heartbeat {node.freshness} ·{' '}
              {node.presence}
            </p>
          ))}
        </section>

        <section
          ref={campusRef}
          aria-label="Pixel Office campus"
          className={`relative mt-2 h-fit min-h-[420px] min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#101c26] shadow-[0_24px_80px_rgba(0,0,0,0.4)] ${campusMode ? 'block' : 'hidden sm:block'}`}
        >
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
            className="absolute left-1/2 top-2 z-10 flex min-h-11 -translate-x-1/2 items-center gap-1.5 rounded border border-slate-700/70 bg-[#132634]/90 px-3 py-2 text-xs font-semibold text-slate-200 shadow-lg backdrop-blur hover:bg-[#1b3443] disabled:opacity-50"
          >
            <HugeiconsIcon
              icon={ArrowReloadHorizontalIcon}
              size={13}
              className={query.isFetching ? 'animate-spin' : ''}
            />
            {data.board.writeEnabled ? 'WRITES ENABLED' : 'READ ONLY'} · 30s
          </button>
        </section>

        <section
          aria-label="Company Board operational status"
          className="mt-2 grid gap-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs sm:grid-cols-4"
        >
          <p
            className={
              data.boardAvailable ? 'text-emerald-100' : 'text-amber-100'
            }
          >
            <span className="font-semibold">Board source:</span>{' '}
            {data.boardAvailable
              ? 'available'
              : 'unavailable — node truth only'}
          </p>
          <p>
            <span className="font-semibold text-[#f8ebc9]">Registry:</span>{' '}
            {data.board.workers.length} workers / {data.board.teams.length}{' '}
            teams
          </p>
          <p>
            <span className="font-semibold text-[#f8ebc9]">Tasks:</span>{' '}
            {viewModel.activeTaskCount} active from Board projection
          </p>
          <p>
            <span className="font-semibold text-[#f8ebc9]">Host:</span>{' '}
            {data.board.host.mode.replaceAll('_', ' ')} · epoch{' '}
            {data.board.host.leaseEpoch ?? 'none'} ·{' '}
            {data.board.host.failoverReady
              ? 'failover ready'
              : 'failover not ready'}
          </p>
          <p className="text-slate-300 sm:col-span-4">
            Status uses text as well as color. Motion preference:{' '}
            {reducedMotion ? 'reduced' : 'standard'}.
          </p>
        </section>

        <UsageObservatory
          state={state}
          providerUsage={providerUsageQuery.data ?? null}
        />

        <SchedulerObservatory state={state} />

        <p className="px-2 pt-2 text-center text-[9px] text-slate-600">
          ChatGPT/Codex scene provenance in{' '}
          <code>public/assets/fleet/chatgpt-art/SCENE-PROVENANCE.json</code>
          {' · '}Character provenance in{' '}
          <code>public/assets/fleet/company/ASSET-PROVENANCE.json</code>
        </p>
      </div>
    </section>
  )
}
