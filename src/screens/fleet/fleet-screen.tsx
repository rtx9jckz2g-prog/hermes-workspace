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
import type {
  ProviderUsageResponse,
  ProviderUsageResult,
} from '@/routes/api/provider-usage'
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

async function fetchProviderUsage(): Promise<ProviderUsageResponse> {
  try {
    const response = await fetch('/api/provider-usage', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    })
    const payload = (await response.json().catch(() => null)) as ProviderUsageResponse | null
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

export function ModelUsageObservatory({
  state,
  providerUsage,
}: {
  state: FleetState
  providerUsage: ProviderUsageResponse | null
}) {
  const compact = (value: number) => new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)
  const referenceTime = Date.parse(state.generatedAt)
  const freshness = (collectedAt: string | null) => {
    if (!collectedAt) return 'unavailable'
    const timestamp = Date.parse(collectedAt)
    if (!Number.isFinite(timestamp) || !Number.isFinite(referenceTime)) return 'unknown'
    const age = referenceTime - timestamp
    if (age < -5 * 60 * 1000) return 'clock-skew'
    if (age <= 2 * 60 * 1000) return 'live'
    if (age <= 24 * 60 * 60 * 1000) return 'stale'
    return 'offline'
  }
  const collectedLabel = (collectedAt: string | null) => {
    if (!collectedAt) return 'No live report'
    const timestamp = Date.parse(collectedAt)
    if (!Number.isFinite(timestamp) || !Number.isFinite(referenceTime)) return 'Collected time unknown'
    const ageMinutes = Math.max(0, Math.floor((referenceTime - timestamp) / 60_000))
    if (ageMinutes < 1) return 'Collected <1m ago'
    if (ageMinutes < 60) return `Collected ${ageMinutes}m ago`
    return `Collected ${Math.floor(ageMinutes / 60)}h ago`
  }
  const codex = providerUsage?.providers.find(
    (provider) => provider.provider === 'codex',
  ) ?? null
  const quotaLines = codex?.lines.filter(
    (line) => line.type === 'progress' && line.used !== undefined,
  ).slice(0, 3) ?? []
  const quotaPercent = (line: ProviderUsageResult['lines'][number]) => {
    if (line.used === undefined) return 0
    if (line.format === 'percent') return Math.max(0, Math.min(100, line.used))
    if (line.limit && line.limit > 0) return Math.max(0, Math.min(100, (line.used / line.limit) * 100))
    return 0
  }

  return (
    <section
      aria-label="Model usage observatory"
      className="mt-2 rounded-xl border border-violet-300/15 bg-[linear-gradient(135deg,#1b2938_0%,#1a2634_55%,#20273b_100%)] p-3 text-xs"
    >
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-semibold tracking-[0.16em] text-[#f8ebc9]">MODEL USAGE OBSERVATORY</h2>
          <p className="mt-1 text-[10px] text-slate-300">30-day node ledger · reported tokens only · cache read/write shown separately</p>
        </div>
        <span className="rounded-full border border-violet-300/20 bg-violet-300/10 px-2 py-1 text-[9px] uppercase tracking-wide text-violet-200">
          No prompts · no credentials · no estimated split
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {state.nodes.map((node) => {
          const usage = node.usage
          const usageFreshness = freshness(usage.collectedAt)
          const nonCacheTokens = usage.inputTokens + usage.outputTokens + usage.reasoningTokens
          return (
            <article key={node.id} className={`min-w-0 rounded-lg border border-white/10 bg-slate-950/25 p-3 ${node.id === 'ice' ? 'sm:col-span-2 xl:col-span-1' : ''}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-cyan-100">{node.shortLabel} TEAM</h3>
                  <p className="text-[10px] uppercase text-slate-400">{usage.windowDays} days · {usage.provenance}</p>
                </div>
                <div className="text-right">
                  <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] uppercase ${usage.status === 'ok' && usageFreshness === 'live' ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : 'border-amber-400/30 bg-amber-400/10 text-amber-200'}`}>
                    {usage.status === 'ok' ? `ok · ${usageFreshness}` : usage.status}
                  </span>
                  <p className="mt-1 text-[10px] text-slate-400">{collectedLabel(usage.collectedAt)}</p>
                </div>
              </div>

              {usage.status === 'ok' ? (
                <>
                  <div className="mt-3 flex items-end justify-between gap-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-slate-400">Non-cache tokens · 30d</p>
                      <p className="text-2xl font-semibold text-violet-200">{compact(nonCacheTokens)}</p>
                    </div>
                    <p className="text-right text-[10px] text-slate-300">{compact(usage.sessions)} sessions<br />{compact(usage.apiCalls)} API calls</p>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                    {[
                      ['Input', usage.inputTokens],
                      ['Output', usage.outputTokens],
                      ['Cache R', usage.cacheReadTokens],
                      ['Cache W', usage.cacheWriteTokens],
                      ['Reason', usage.reasoningTokens],
                    ].map(([label, value]) => (
                      <div key={String(label)} className="rounded border border-white/5 bg-black/15 p-1.5 text-center">
                        <p className="text-[10px] uppercase text-slate-400">{label}</p>
                        <p className="mt-0.5 font-medium text-slate-200">{compact(Number(value))}</p>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 space-y-1.5">
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Top models · non-cache 30d</p>
                    {usage.models.slice(0, 3).map((model, index) => (
                      <div key={`${model.provider}:${model.model}:${index}`} className="flex items-center justify-between gap-2 rounded border border-white/5 bg-[#172832]/70 px-2 py-1.5">
                        <div className="min-w-0">
                          <p className="truncate text-[11px] font-medium text-slate-100" title={model.model}>{model.model}</p>
                          <p className="truncate text-[10px] uppercase text-slate-400">{model.provider}</p>
                        </div>
                        <p className="shrink-0 text-[10px] text-violet-200">{compact(model.inputTokens + model.outputTokens + model.reasoningTokens)}</p>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="mt-3 rounded border border-dashed border-white/10 p-5 text-center text-[10px] text-slate-500">
                  Usage unavailable from this node. No values are estimated.
                </div>
              )}
            </article>
          )
        })}
      </div>

      <div className="mt-3 rounded-lg border border-cyan-300/10 bg-[#142631]/80 p-3 pr-20">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-semibold text-cyan-100">ACCOUNT QUOTA · CODEX</h3>
            <p className="text-[10px] text-slate-400">Account-wide provider quota — not allocated to a team and not an API bill</p>
          </div>
          <span data-testid="codex-quota-status" className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${codex?.status === 'ok' ? 'border-emerald-400/30 text-emerald-200' : 'border-amber-400/30 text-amber-200'}`}>
            {codex?.plan ?? codex?.status ?? 'unavailable'}
          </span>
        </div>
        {quotaLines.length ? (
          <div className="mt-3 grid gap-2 md:grid-cols-3">
            {quotaLines.map((line) => {
              const percent = quotaPercent(line)
              return (
                <div key={line.label} className="rounded border border-white/5 bg-black/15 p-2">
                  <div className="flex justify-between text-[10px]"><span className="text-slate-400">{line.label}</span><span className="text-cyan-100">{percent.toFixed(0)}%</span></div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-violet-400" style={{ width: `${percent}%` }} /></div>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="mt-2 text-[10px] text-slate-400">Quota temporarily unavailable. Team usage above remains independent.</p>
        )}
      </div>
    </section>
  )
}

export function SchedulerObservatory({ state }: { state: FleetState }) {
  const formatTimestamp = (value: string | null, nullLabel = 'Unknown') => {
    if (!value) return nullLabel
    const timestamp = Date.parse(value)
    if (!Number.isFinite(timestamp)) return 'Unknown'
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(timestamp)
  }
  const statusTone = (status: string) => {
    if (status === 'ok') return 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
    if (status === 'error') return 'border-rose-400/30 bg-rose-400/10 text-rose-200'
    if (status === 'running') return 'border-cyan-400/30 bg-cyan-400/10 text-cyan-200'
    if (status === 'paused') return 'border-slate-500/30 bg-slate-500/10 text-slate-400'
    return 'border-amber-400/30 bg-amber-400/10 text-amber-200'
  }
  const schedulerReferenceTime = Date.parse(state.generatedAt)
  const schedulerFreshness = (collectedAt: string) => {
    const timestamp = Date.parse(collectedAt)
    if (!Number.isFinite(timestamp) || !Number.isFinite(schedulerReferenceTime)) return 'unknown'
    const age = schedulerReferenceTime - timestamp
    if (age < -5 * 60 * 1000) return 'clock-skew'
    if (age <= 2 * 60 * 1000) return 'live'
    if (age <= 24 * 60 * 60 * 1000) return 'stale'
    return 'offline'
  }

  return (
    <section
      aria-label="Scheduler observatory"
      className="mt-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs"
    >
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="font-semibold tracking-[0.16em] text-[#f8ebc9]">SCHEDULER OBSERVATORY</p>
          <p className="mt-1 text-[10px] text-slate-400">Hermes Cron · OpenClaw Cron · Windows Task Scheduler · read-only telemetry</p>
        </div>
        <p className="text-[10px] text-slate-500">Times shown in this browser&apos;s timezone</p>
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        {state.nodes.map((node) => {
          const jobs = node.schedulers
            .flatMap((scheduler) => scheduler.jobs)
            .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? '').localeCompare(b.nextRunAt ?? ''))
          const enabledJobs = jobs.filter((job) => job.enabled)
          const schedulerStates = node.schedulers.map((scheduler) => ({
            scheduler,
            freshness: schedulerFreshness(scheduler.collectedAt),
          }))
          const schedulerTelemetryStale = schedulerStates.some(
            ({ freshness }) => freshness !== 'live',
          )
          return (
            <article key={node.id} className="min-w-0 rounded-lg border border-white/10 bg-slate-950/20 p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-cyan-100">{node.shortLabel} TEAM</p>
                  <p className="text-[10px] uppercase text-slate-500">{node.platform} · {node.presence}</p>
                </div>
                <span className="rounded border border-white/10 bg-black/20 px-2 py-1 text-[10px] text-slate-300">
                  {enabledJobs.length} enabled / {jobs.length} total
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {schedulerStates.length ? schedulerStates.map(({ scheduler, freshness }) => (
                  <span key={scheduler.kind} className={`rounded border px-1.5 py-0.5 text-[9px] uppercase ${statusTone(scheduler.status)}`}>
                    {scheduler.label}: {scheduler.status} · {freshness}
                  </span>
                )) : (
                  <span className="rounded border border-slate-500/30 px-1.5 py-0.5 text-[9px] uppercase text-slate-500">No scheduler snapshot</span>
                )}
              </div>
              {(node.presence !== 'online' || schedulerTelemetryStale) && (
                <p className="mt-2 rounded border border-amber-400/20 bg-amber-400/5 px-2 py-1 text-[10px] text-amber-200">
                  {node.presence !== 'online'
                    ? `${node.presence.toUpperCase()} — schedules below are last-known only.`
                    : 'SCHEDULER STALE — node is online, but schedules below are last-known only.'}
                </p>
              )}
              <div className="mt-2 max-h-80 space-y-1.5 overflow-y-auto pr-1">
                {jobs.length ? jobs.map((job) => (
                  <div key={`${job.scheduler}:${job.id}`} className={`rounded border p-2 ${job.enabled ? 'border-white/10 bg-[#172832]' : 'border-white/5 bg-black/10 opacity-60'}`}>
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 truncate font-medium text-slate-100" title={job.name}>{job.name}</p>
                      <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] uppercase ${statusTone(job.lastStatus)}`}>{job.lastStatus}</span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[9px] text-slate-400" title={job.schedule}>{job.schedule}</p>
                    <div className="mt-1 grid grid-cols-2 gap-2 text-[9px]">
                      <p><span className="text-slate-500">LAST</span><br /><span className="text-slate-300">{formatTimestamp(job.lastRunAt, job.lastStatus === 'never' ? 'Never' : 'Unknown')}</span></p>
                      <p><span className="text-slate-500">NEXT</span><br /><span className="text-cyan-200">{job.enabled ? formatTimestamp(job.nextRunAt) : 'Paused'}</span></p>
                    </div>
                    <p className="mt-1 text-[8px] uppercase tracking-wide text-slate-600">{job.scheduler.replaceAll('-', ' ')}</p>
                  </div>
                )) : (
                  <p className="rounded border border-dashed border-white/10 p-3 text-center text-[10px] text-slate-500">
                    {node.presence === 'online' ? 'No scheduler jobs reported' : 'Waiting for this node collector'}
                  </p>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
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

        <ModelUsageObservatory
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
    </div>
  )
}
