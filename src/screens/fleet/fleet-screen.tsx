import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowReloadHorizontalIcon } from '@hugeicons/core-free-icons'
import { FleetCommandStrip } from './fleet-command-strip'
import { FleetAudioControl } from './fleet-audio-control'
import { authoritativeFleetAudioTasks } from './fleet-audio-policy'
import { enterFleetFullscreen } from './fleet-fullscreen'
import { fleetActivityForCompanyState } from './fleet-motion'
import {
  buildFleetViewModel,
  classifyFleetSource,
  formatSourceAge,
} from './fleet-view-model'
import { SchedulerObservatory } from './scheduler-observatory'
import { UsageObservatory } from './usage-observatory'
import { FleetRoomRoster } from './fleet-room-roster'
import { FleetRouteStatus } from './fleet-route-status'
import { FleetTaskLineage } from './fleet-task-lineage'
import type { CompanyBoardRouteResolution } from '@/lib/company-board-resolver'
import type {
  FleetRuntimeSourceAvailability,
  FleetSourceEvidenceMap,
} from './fleet-view-model'
import type { ProviderUsageResponse } from '@/lib/provider-usage-types'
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

// Swarm health reports these runtime IDs for the canonical Mini Board workers.
// Keep this explicit: labels are presentation data and must never define identity.
const MINI_RUNTIME_WORKER_ALIASES: Readonly<Record<string, string>> = {
  'km-agent': 'km-mini',
  qa: 'qa-mini',
  researcher: 'researcher-mini',
  reviewer: 'reviewer-mini',
}

function canonicalRuntimeWorkerId(id: string): string {
  return MINI_RUNTIME_WORKER_ALIASES[id] ?? id
}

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

async function fetchJson<T>(url: string, timeoutMs = 10_000): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`${url} returned ${response.status}`)
  return response.json() as Promise<T>
}

async function fetchOptionalJson<T>(
  url: string,
  fallback: T,
  timeoutMs = 3_000,
): Promise<{ data: T; available: boolean; error: string | null }> {
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      return {
        data: fallback,
        available: false,
        error: `${url} returned ${response.status}`,
      }
    }
    return {
      data: (await response.json()) as T,
      available: true,
      error: null,
    }
  } catch (error) {
    return {
      data: fallback,
      available: false,
      error: error instanceof Error ? error.message : String(error),
    }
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
      pendingSyncEvents: null,
      note: 'Company Board source unavailable; Fleet is showing node truth only.',
    },
    teams: [],
    workers: [],
    tasks: [],
    recentEvents: [],
  }
}

export interface FleetCriticalSources {
  base: FleetState
  board: CompanyBoardState
  route: CompanyBoardRouteResolution | null
  boardAvailable: boolean
  sourceEvidence: Pick<FleetSourceEvidenceMap, 'fleet' | 'board'>
}

export interface FleetOptionalSources {
  swarm: SwarmHealthSource
  tasks: TaskSource
  metrics: MetricsSource
  sourceAvailability: FleetRuntimeSourceAvailability
  sourceEvidence: Pick<FleetSourceEvidenceMap, 'swarm' | 'tasks' | 'metrics'>
}

export type FleetSources = FleetCriticalSources & FleetOptionalSources

export async function fetchFleetCriticalSources(): Promise<FleetCriticalSources> {
  const [base, boardResult, routeResult] = await Promise.all([
    fetchJson<FleetState>('/api/fleet-state'),
    fetchOptionalJson<CompanyBoardState | null>(
      '/api/company-board-state',
      null,
      10_000,
    ),
    fetchOptionalJson<CompanyBoardRouteResolution | null>(
      '/api/company-board-route',
      null,
      10_000,
    ),
  ])
  return {
    base,
    board: boardResult.data ?? unavailableCompanyBoard(),
    route: routeResult.available ? routeResult.data : null,
    boardAvailable: boardResult.available && boardResult.data !== null,
    sourceEvidence: {
      fleet: { available: true, timestamp: base.generatedAt, error: null },
      board: {
        available: boardResult.available && boardResult.data !== null,
        timestamp: boardResult.data?.generatedAt ?? null,
        error: boardResult.error,
      },
    },
  }
}

export async function fetchFleetOptionalSources(): Promise<FleetOptionalSources> {
  // These collectors may run synchronous local probes. Keep them sequential so
  // one probe cannot starve the other responses on the single local Vite server.
  const swarmResult = await fetchOptionalJson<SwarmHealthSource>(
    '/api/swarm-health',
    {},
  )
  const taskResult = await fetchOptionalJson<TaskSource>(
    '/api/claude-tasks?include_done=true',
    {},
  )
  const metricsResult = await fetchOptionalJson<MetricsSource>(
    '/api/system-metrics',
    {},
  )
  return {
    swarm: swarmResult.data,
    tasks: taskResult.data,
    metrics: metricsResult.data,
    sourceAvailability: {
      swarm: swarmResult.available,
      tasks: taskResult.available,
      metrics: metricsResult.available,
    },
    sourceEvidence: {
      swarm: {
        available: swarmResult.available,
        timestamp: swarmResult.data.checkedAt ?? null,
        error: swarmResult.error,
      },
      tasks: {
        available: taskResult.available,
        timestamp: taskResult.data.checkedAt ?? null,
        error: taskResult.error,
      },
      metrics: {
        available: metricsResult.available,
        timestamp: metricsResult.data.checkedAt ?? null,
        error: metricsResult.error,
      },
    },
  }
}

function pendingFleetOptionalSources(): FleetOptionalSources {
  const pending = { available: false, timestamp: null, error: 'signal pending' }
  return {
    swarm: {},
    tasks: {},
    metrics: {},
    sourceAvailability: { swarm: false, tasks: false, metrics: false },
    sourceEvidence: { swarm: pending, tasks: pending, metrics: pending },
  }
}

export function combineFleetSources(
  critical: FleetCriticalSources,
  optional: FleetOptionalSources | null,
): FleetSources {
  const resolvedOptional = optional ?? pendingFleetOptionalSources()
  return {
    ...critical,
    ...resolvedOptional,
    sourceEvidence: {
      ...critical.sourceEvidence,
      ...resolvedOptional.sourceEvidence,
    },
  }
}

export function applyCompanyBoardRegistry(
  state: FleetState,
  board: CompanyBoardState,
  now = Date.now(),
): FleetState {
  const boardSource = classifyFleetSource(
    { available: true, timestamp: board.generatedAt, error: null },
    now,
  )
  if (boardSource.status !== 'live') return state

  const nodes = state.nodes.map((node) => {
    const workers = board.workers.filter((worker) => worker.teamId === node.id)
    const boardWorkerIds = new Set(workers.map((worker) => worker.id))
    const existing = new Map(
      node.agents.map((agent) => [
        canonicalRuntimeWorkerId(agent.id),
        agent,
      ]),
    )
    const agents = workers.map((worker) => {
      const current = existing.get(worker.id)
      const workerLastSeen = worker.lastSeen ? Date.parse(worker.lastSeen) : NaN
      const currentLastSeen = current?.lastSeen
        ? Date.parse(current.lastSeen)
        : NaN
      const workerHeartbeatFresh =
        Number.isFinite(workerLastSeen) &&
        workerLastSeen <= now + 5 * 60_000 &&
        now - workerLastSeen <= 2 * 60_000
      const runtimeHeartbeatFresh =
        Number.isFinite(currentLastSeen) &&
        currentLastSeen <= now + 5 * 60_000 &&
        now - currentLastSeen <= 2 * 60_000
      const workerObservationNewer =
        Number.isFinite(workerLastSeen) &&
        (!Number.isFinite(currentLastSeen) || workerLastSeen >= currentLastSeen)
      const boardHeartbeatWins = workerHeartbeatFresh && workerObservationNewer
      const runtimeHeartbeatWins = runtimeHeartbeatFresh && !boardHeartbeatWins
      const currentBoardTask = worker.currentTaskId
        ? board.tasks.find(
            (task) =>
              task.id === worker.currentTaskId &&
              task.assignedWorkerId === worker.id,
          )
        : null
      const activity =
        node.presence !== 'online'
          ? ('offline' as const)
          : !workerHeartbeatFresh && !runtimeHeartbeatFresh
            ? ('unknown' as const)
            : boardHeartbeatWins
              ? fleetActivityForCompanyState(
                  worker.status,
                  currentBoardTask?.status ?? null,
                )
              : runtimeHeartbeatWins
                ? (current?.activity ?? ('unknown' as const))
                : ('idle' as const)
      const lastSeen = workerObservationNewer
        ? worker.lastSeen
        : (current?.lastSeen ?? worker.lastSeen ?? null)
      return {
        id: worker.id,
        label: worker.label,
        role: worker.role,
        runtime: worker.runtime,
        model: worker.model,
        provider: worker.provider,
        nodeId: node.id,
        activity,
        currentTaskId: boardHeartbeatWins
          ? (worker.currentTaskId ?? current?.currentTaskId ?? null)
          : (current?.currentTaskId ?? worker.currentTaskId ?? null),
        capabilities: worker.capabilities,
        lastSeen,
      }
    })
    const runtimeOnlyAgents = node.agents.filter(
      (agent) => !boardWorkerIds.has(canonicalRuntimeWorkerId(agent.id)),
    )
    return {
      ...node,
      agents: workers.length ? [...agents, ...runtimeOnlyAgents] : node.agents,
    }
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

export function buildFleetOfficeProjection(
  data: FleetSources,
  now = Date.now(),
) {
  const merged = mergeFleetSources(
    data.base,
    data.swarm,
    data.tasks,
    data.metrics,
    now,
  )
  const state = applyCompanyBoardRegistry(merged, data.board, now)
  return {
    state,
    viewModel: buildFleetViewModel(state, data.board, now, data.sourceEvidence),
  }
}

export function companyRouteIsLive(
  route: CompanyBoardRouteResolution | null,
  now = Date.now(),
): boolean {
  return classifyFleetSource(
    {
      available: route !== null,
      timestamp: route?.resolvedAt ?? null,
      error: route === null ? 'Route discovery unavailable' : null,
    },
    now,
  ).status === 'live'
}

export function reconcileFleetSelection(
  state: FleetState,
  selectedNodeId: FleetNodeId,
  selectedAgentId: string | null,
): { selectedNodeId: FleetNodeId; selectedAgentId: string | null } {
  const selectedNode =
    state.nodes.find((node) => node.id === selectedNodeId) ?? state.nodes[0]
  const selectedAgent = selectedNode.agents.find(
    (agent) => agent.id === selectedAgentId,
  )
  return {
    selectedNodeId: selectedNode.id,
    selectedAgentId: selectedAgent?.id ?? selectedNode.agents.at(0)?.id ?? null,
  }
}

export function FleetScreen() {
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>('mini')
  const [selectedNodeId, setSelectedNodeId] = useState<FleetNodeId>('mini')
  const [campusMode, setCampusMode] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [desktopViewport, setDesktopViewport] = useState(false)
  const campusRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReducedMotion(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const media = window.matchMedia('(min-width: 640px)')
    const update = () => setDesktopViewport(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    if (!campusMode) return
    const frame = window.requestAnimationFrame(() => {
      campusRef.current?.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: 'start',
      })
      campusRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [campusMode, reducedMotion])
  const criticalQuery = useQuery({
    queryKey: ['fleet-office-critical'],
    queryFn: fetchFleetCriticalSources,
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  })
  const optionalQuery = useQuery({
    queryKey: ['fleet-office-optional'],
    queryFn: fetchFleetOptionalSources,
    enabled: false,
    placeholderData: keepPreviousData,
  })
  const refetchOptionalSources = optionalQuery.refetch
  useEffect(() => {
    if (criticalQuery.dataUpdatedAt === 0) return
    void refetchOptionalSources()
  }, [criticalQuery.dataUpdatedAt, refetchOptionalSources])
  const providerUsageQuery = useQuery({
    queryKey: ['fleet-provider-usage'],
    queryFn: fetchProviderUsage,
    refetchInterval: 60_000,
    retry: false,
  })

  const data = useMemo(
    () =>
      criticalQuery.data
        ? combineFleetSources(criticalQuery.data, optionalQuery.data ?? null)
        : null,
    [criticalQuery.data, optionalQuery.data],
  )
  const projection = useMemo(
    () => (data ? buildFleetOfficeProjection(data) : null),
    [data],
  )
  const state = projection?.state ?? null

  useEffect(() => {
    if (!state) return
    const next = reconcileFleetSelection(state, selectedNodeId, selectedAgentId)
    if (next.selectedNodeId !== selectedNodeId)
      setSelectedNodeId(next.selectedNodeId)
    if (next.selectedAgentId !== selectedAgentId)
      setSelectedAgentId(next.selectedAgentId)
  }, [selectedAgentId, selectedNodeId, state])

  if (criticalQuery.isError) {
    return (
      <div className="flex h-full items-center justify-center bg-[#101c26] p-6 text-center">
        <div>
          <h1 className="text-xl font-semibold text-white">
            AI Fleet Office could not load
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            {criticalQuery.error instanceof Error
              ? criticalQuery.error.message
              : 'Unknown error'}
          </p>
          <button
            type="button"
            onClick={() => void criticalQuery.refetch()}
            className="mt-4 rounded-lg bg-cyan-300 px-4 py-2 text-sm font-semibold text-slate-950"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!state || !data || !projection) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex h-full items-center justify-center bg-[#101c26] text-sm text-slate-400"
      >
        Loading pixel office…
      </div>
    )
  }

  const viewModel = projection.viewModel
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
        <header className="px-1 pb-2">
          <h1 className="text-lg font-semibold tracking-[0.14em] text-[#f8ebc9]">
            AI FLEET OFFICE
          </h1>
          <p className="text-xs text-slate-300">
            Read-only command center for workers, tasks, sources, and schedules
          </p>
        </header>
        <FleetAudioControl
          tasks={authoritativeFleetAudioTasks(data.board.tasks)}
          boardLive={viewModel.sources.board.status === 'live'}
        />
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

        <FleetRoomRoster
          board={data.board}
          boardLive={viewModel.sources.board.status === 'live'}
        />

        <section
          aria-label="Fleet source health"
          className="mt-2 grid gap-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs sm:grid-cols-2 xl:grid-cols-5"
        >
          {Object.entries(viewModel.sources).map(([name, source]) => (
            <p
              key={name}
              className={
                source.status === 'live' ? 'text-emerald-100' : 'text-amber-100'
              }
            >
              <span className="font-semibold capitalize">{name}:</span>{' '}
              {source.status} · {formatSourceAge(source.ageMs)}
              {source.timestamp ? ` · ${source.timestamp}` : ''}
              {source.error ? ` · ${source.error}` : ''}
            </p>
          ))}
          {viewModel.nodes.map((node) => (
            <p
              key={node.id}
              className={
                node.sourceHealth === 'healthy'
                  ? 'text-emerald-100'
                  : 'text-amber-100'
              }
            >
              <span className="font-semibold">{node.shortLabel} node:</span>{' '}
              {node.sourceHealth} · node observation {node.freshness} ·{' '}
              {node.presence}
              {node.unavailableSources.length
                ? ` · unavailable ${node.unavailableSources.join(', ')}`
                : ''}
              {node.staleSources.length
                ? ` · stale ${node.staleSources.join(', ')}`
                : ''}
            </p>
          ))}
        </section>

        <section
          ref={campusRef}
          tabIndex={-1}
          aria-label="HD AI Office campus"
          className={`relative mt-2 h-fit min-h-[420px] min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#101c26] shadow-[0_24px_80px_rgba(0,0,0,0.4)] ${campusMode ? 'block' : 'hidden sm:block'}`}
        >
          <p
            aria-live="polite"
            className="relative z-10 mx-2 mt-14 rounded border border-cyan-300/20 bg-[#132634]/90 px-3 py-2 text-xs text-cyan-50 sm:hidden"
          >
            Room tabs reposition this campus. Showing{' '}
            {state.nodes.find((node) => node.id === selectedNodeId)
              ?.shortLabel ?? selectedNodeId}
            .
          </p>
          {(desktopViewport || campusMode) && (
            <Suspense
              fallback={
                <div className="flex min-h-[420px] items-center justify-center text-sm text-slate-400">
                  Loading HD AI Office…
                </div>
              }
            >
              <FleetGame
                state={state}
                selectedNodeId={selectedNodeId}
                selectedAgentId={selectedAgentId}
                onSelectAgent={setSelectedAgentId}
                reducedMotion={reducedMotion}
              />
            </Suspense>
          )}

          <button
            type="button"
            onClick={() => void criticalQuery.refetch()}
            disabled={criticalQuery.isFetching || optionalQuery.isFetching}
            title="Refresh Board and fleet state"
            aria-label="Refresh Board and fleet state"
            className="absolute left-1/2 top-2 z-10 flex min-h-11 -translate-x-1/2 items-center gap-1.5 rounded border border-slate-700/70 bg-[#132634]/90 px-3 py-2 text-xs font-semibold text-slate-200 shadow-lg backdrop-blur hover:bg-[#1b3443] disabled:opacity-50"
          >
            <HugeiconsIcon
              icon={ArrowReloadHorizontalIcon}
              size={13}
              className={
                (criticalQuery.isFetching || optionalQuery.isFetching) &&
                !reducedMotion
                  ? 'animate-spin'
                  : ''
              }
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
              viewModel.sources.board.status === 'live'
                ? 'text-emerald-100'
                : 'text-amber-100'
            }
          >
            <span className="font-semibold">Board source:</span>{' '}
            {viewModel.sources.board.status} ·{' '}
            {formatSourceAge(viewModel.sources.board.ageMs)}
            {viewModel.sources.board.error
              ? ` · ${viewModel.sources.board.error}`
              : ''}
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
            {viewModel.sources.board.status === 'live'
              ? data.board.host.mode.replaceAll('_', ' ')
              : 'hidden while Board truth is stale or unavailable'}
          </p>
          <p className="text-slate-300 sm:col-span-4">
            Status uses text as well as color. Motion preference:{' '}
            {reducedMotion ? 'reduced' : 'standard'}.
          </p>
        </section>

        <FleetRouteStatus
          board={data.board}
          route={data.route}
          boardLive={viewModel.sources.board.status === 'live'}
          routeLive={companyRouteIsLive(data.route)}
        />

        <FleetTaskLineage
          board={data.board}
          boardLive={viewModel.sources.board.status === 'live'}
        />

        <SchedulerObservatory state={state} />

        <UsageObservatory
          state={state}
          providerUsage={providerUsageQuery.data ?? null}
        />

        <p className="px-2 pt-2 text-center text-xs text-slate-400">
          HD scene provenance in{' '}
          <code>public/assets/fleet/hd/ASSET-PROVENANCE.json</code>
          {' · '}Character provenance in{' '}
          <code>public/assets/fleet/company/ASSET-PROVENANCE.json</code>
        </p>
      </div>
    </section>
  )
}
