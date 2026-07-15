import { useMemo, useState } from 'react'
import type { FleetScheduledJob, FleetState } from '@/lib/fleet-types'

const PAGE_SIZE = 20
const EXCEPTIONS = new Set(['error', 'unknown', 'never'])

function formatTimestamp(value: string | null, nullLabel = 'Unknown') {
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

function freshness(collectedAt: string, reference: number) {
  const timestamp = Date.parse(collectedAt)
  if (!Number.isFinite(timestamp) || !Number.isFinite(reference))
    return 'unknown'
  const age = reference - timestamp
  if (age < -5 * 60_000) return 'clock-skew'
  if (age <= 2 * 60_000) return 'live'
  if (age <= 24 * 60 * 60_000) return 'stale'
  return 'offline'
}

function tone(status: string) {
  if (status === 'ok')
    return 'border-emerald-400/30 bg-emerald-400/10 text-emerald-100'
  if (status === 'error')
    return 'border-rose-400/40 bg-rose-400/10 text-rose-100'
  if (status === 'running')
    return 'border-cyan-400/30 bg-cyan-400/10 text-cyan-100'
  return 'border-amber-400/30 bg-amber-400/10 text-amber-100'
}

function exceptionFirst(a: FleetScheduledJob, b: FleetScheduledJob) {
  return (
    Number(EXCEPTIONS.has(b.lastStatus)) -
      Number(EXCEPTIONS.has(a.lastStatus)) ||
    Number(b.enabled) - Number(a.enabled) ||
    (a.nextRunAt ?? '').localeCompare(b.nextRunAt ?? '')
  )
}

export function selectSchedulerJobs(
  jobs: Array<FleetScheduledJob>,
  filter: string,
  limit = PAGE_SIZE,
) {
  const query = filter.trim().toLocaleLowerCase()
  const matches = jobs
    .filter(
      (job) =>
        !query ||
        `${job.name} ${job.schedule} ${job.scheduler} ${job.lastStatus}`
          .toLocaleLowerCase()
          .includes(query),
    )
    .sort(exceptionFirst)
  return { visible: matches.slice(0, limit), total: matches.length }
}

export function summarizeSchedulerTelemetry(
  state: FleetState,
  now = Date.now(),
) {
  const reference = now
  const schedulers = state.nodes.flatMap((node) => node.schedulers)
  const exceptionCount = schedulers
    .flatMap((scheduler) => scheduler.jobs)
    .filter((job) => EXCEPTIONS.has(job.lastStatus)).length
  if (exceptionCount > 0) {
    return { status: 'exceptions' as const, exceptionCount }
  }
  const unavailable =
    state.nodes.length === 0 ||
    state.nodes.some(
      (node) =>
        node.presence === 'offline' ||
        node.presence === 'unknown' ||
        node.schedulers.length === 0 ||
        node.schedulers.some((scheduler) => scheduler.status !== 'ok'),
    )
  if (unavailable) {
    return { status: 'unavailable' as const, exceptionCount: 0 }
  }
  const stale = state.nodes.some(
    (node) =>
      node.presence !== 'online' ||
      node.schedulers.some(
        (scheduler) => freshness(scheduler.collectedAt, reference) !== 'live',
      ),
  )
  return {
    status: stale ? ('stale' as const) : ('healthy' as const),
    exceptionCount: 0,
  }
}

export function SchedulerObservatory({
  state,
  now = Date.now(),
}: {
  state: FleetState
  now?: number
}) {
  const [filter, setFilter] = useState('')
  const [limits, setLimits] = useState<Record<string, number>>({})
  const reference = now
  const nodeJobs = useMemo(
    () =>
      state.nodes.map((node) => ({
        node,
        jobs: selectSchedulerJobs(
          node.schedulers.flatMap((scheduler) => scheduler.jobs),
          filter,
          Number.POSITIVE_INFINITY,
        ).visible,
      })),
    [filter, state.nodes],
  )
  const summary = summarizeSchedulerTelemetry(state, now)
  const summaryLabel =
    summary.status === 'exceptions'
      ? `${summary.exceptionCount} exceptions`
      : summary.status === 'unavailable'
        ? 'SCHEDULER TELEMETRY UNAVAILABLE'
        : summary.status === 'stale'
          ? 'SCHEDULER TELEMETRY STALE'
          : '0 exceptions'
  const summaryTone =
    summary.status === 'exceptions'
      ? 'border-rose-400/40 bg-rose-400/10 text-rose-100'
      : summary.status === 'healthy'
        ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-100'
        : 'border-amber-400/30 bg-amber-400/10 text-amber-100'

  return (
    <section
      aria-label="Scheduler observatory"
      className="mt-3 rounded-xl border border-white/10 bg-[#162631] p-3 text-xs shadow-xl"
    >
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-white/10 pb-3">
        <div>
          <h2 className="font-semibold tracking-[0.16em] text-[#f8ebc9]">
            SCHEDULER OBSERVATORY
          </h2>
          <p className="mt-1 text-xs text-slate-300">
            Read-only telemetry · exceptions first · times use this
            browser&apos;s timezone
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            role="status"
            className={`rounded-lg border px-3 py-2 font-semibold ${summaryTone}`}
          >
            {summaryLabel}
          </span>
          <label className="sr-only" htmlFor="scheduler-filter">
            Filter scheduler jobs
          </label>
          <input
            id="scheduler-filter"
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter jobs"
            aria-label="Filter scheduler jobs"
            className="min-h-11 rounded-lg border border-white/15 bg-slate-950/40 px-3 text-xs text-slate-100 outline-none placeholder:text-slate-400 focus-visible:ring-2 focus-visible:ring-cyan-300"
          />
        </div>
      </div>
      <div className="grid gap-3 pt-3 xl:grid-cols-3">
        {nodeJobs.map(({ node, jobs }) => {
          const limit = limits[node.id] ?? PAGE_SIZE
          const visible = jobs.slice(0, limit)
          const remaining = jobs.length - visible.length
          const snapshots = node.schedulers.map((scheduler) => ({
            scheduler,
            freshness: freshness(scheduler.collectedAt, reference),
          }))
          const schedulerUnavailable =
            snapshots.length === 0 ||
            snapshots.some((item) => item.scheduler.status !== 'ok')
          const telemetryStale = snapshots.some(
            (item) => item.freshness !== 'live',
          )
          return (
            <article
              key={node.id}
              aria-label={`${node.shortLabel} scheduler`}
              className="min-w-0 rounded-lg border border-white/10 bg-slate-950/25 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-cyan-100">
                    {node.shortLabel} TEAM
                  </h3>
                  <p className="text-xs text-slate-400">
                    {node.platform} · {node.presence}
                  </p>
                </div>
                <span className="rounded border border-white/10 bg-black/20 px-2 py-1 text-xs text-slate-300">
                  {jobs.filter((job) => job.enabled).length} enabled /{' '}
                  {jobs.length} shown
                </span>
              </div>
              {snapshots.length ? (
                <ul
                  aria-label="Scheduler source summary"
                  className="mt-2 grid list-none gap-1"
                >
                  {snapshots.map(
                    ({ scheduler, freshness: statusFreshness }) => (
                      <li
                        key={scheduler.kind}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1 text-xs ${tone(statusFreshness === 'live' ? scheduler.status : statusFreshness)}`}
                      >
                        <strong>{scheduler.label}</strong>
                        <span>
                          {scheduler.status} · {statusFreshness} ·{' '}
                          {scheduler.jobs.filter((job) => job.enabled).length}{' '}
                          enabled / {scheduler.jobs.length} total
                          {scheduler.error ? ` · ${scheduler.error}` : ''}
                        </span>
                      </li>
                    ),
                  )}
                </ul>
              ) : (
                <span className="mt-2 inline-block rounded border border-amber-400/30 px-2 py-1 text-xs text-amber-100">
                  No scheduler snapshot
                </span>
              )}
              {(schedulerUnavailable ||
                node.presence !== 'online' ||
                telemetryStale) && (
                <p
                  role="status"
                  className="mt-2 rounded border border-amber-400/25 bg-amber-400/10 px-2 py-2 text-xs text-amber-100"
                >
                  {schedulerUnavailable
                    ? 'SCHEDULER UNAVAILABLE — no scheduler snapshot was reported.'
                    : node.presence !== 'online'
                      ? `${node.presence.toUpperCase()} — schedules are last-known only.`
                      : 'SCHEDULER STALE — schedules are last-known only.'}
                </p>
              )}
              <div aria-label="Scheduler job list" className="mt-2 space-y-2">
                {visible.length ? (
                  visible.map((job) => (
                    <div
                      data-testid="scheduler-job"
                      key={`${job.scheduler}:${job.id}`}
                      className={`rounded-lg border p-2 ${job.enabled ? 'border-white/10 bg-[#172832]' : 'border-white/5 bg-black/10 opacity-70'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p
                          className="min-w-0 truncate text-xs font-medium text-slate-100"
                          title={job.name}
                        >
                          {job.name}
                        </p>
                        <span
                          className={`shrink-0 rounded border px-2 py-0.5 text-xs uppercase ${tone(job.lastStatus)}`}
                        >
                          {job.lastStatus}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-slate-300">
                        Source:{' '}
                        {node.schedulers.find(
                          (scheduler) => scheduler.kind === job.scheduler,
                        )?.label ?? job.scheduler}
                      </p>
                      <p className="mt-1 truncate font-mono text-xs text-slate-400">
                        {job.schedule}
                      </p>
                      <div className="mt-1 grid grid-cols-2 gap-2 text-xs">
                        <p>
                          <span className="text-slate-400">LAST</span>
                          <br />
                          <span className="text-slate-300">
                            {formatTimestamp(
                              job.lastRunAt,
                              job.lastStatus === 'never' ? 'Never' : 'Unknown',
                            )}
                          </span>
                        </p>
                        <p>
                          <span className="text-slate-400">NEXT</span>
                          <br />
                          <span className="text-cyan-100">
                            {job.enabled
                              ? formatTimestamp(job.nextRunAt)
                              : 'Paused'}
                          </span>
                        </p>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="rounded border border-dashed border-white/10 p-4 text-center text-xs text-slate-400">
                    {filter.trim()
                      ? 'No jobs match this filter'
                      : node.presence === 'online'
                        ? 'No scheduler jobs reported'
                        : 'Waiting for this node collector'}
                  </p>
                )}
              </div>
              {remaining > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setLimits((current) => ({
                      ...current,
                      [node.id]: limit + PAGE_SIZE,
                    }))
                  }
                  className="mt-3 min-h-11 w-full rounded-lg border border-cyan-300/25 bg-cyan-300/10 px-3 py-2 font-semibold text-cyan-100 outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                >
                  Show {Math.min(PAGE_SIZE, remaining)} more{' '}
                  <span className="font-normal text-slate-400">
                    ({remaining} remaining)
                  </span>
                </button>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}
