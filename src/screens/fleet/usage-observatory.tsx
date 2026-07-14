import { classifyFleetSource, formatSourceAge } from './fleet-view-model'
import type { FleetSourceObservation } from './fleet-view-model'
import type { FleetState } from '@/lib/fleet-types'
import type { ProviderUsageResponse } from '@/lib/provider-usage-types'

const compact = (value: number) =>
  new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)

function sourceTone(status: FleetSourceObservation['status']) {
  return status === 'live'
    ? 'border-emerald-400/30 text-emerald-100'
    : 'border-amber-400/30 text-amber-100'
}

function sourceDescription(
  label: string,
  source: FleetSourceObservation,
): string {
  return `${label} · ${source.status} · ${formatSourceAge(source.ageMs)}${source.timestamp ? ` · ${source.timestamp}` : ''}${source.error ? ` · ${source.error}` : ''}`
}

export function UsageObservatory({
  state,
  providerUsage,
  now = Date.now(),
}: {
  state: FleetState
  providerUsage: ProviderUsageResponse | null
  now?: number
}) {
  const usageSources = new Map(
    state.nodes.map((node) => [
      node.id,
      classifyFleetSource(
        {
          available: node.usage.status === 'ok',
          timestamp: node.usage.collectedAt,
          error:
            node.usage.error ??
            (node.usage.status === 'error'
              ? 'Usage collector reported an error'
              : node.usage.status === 'unavailable'
                ? 'Usage source unavailable'
                : null),
        },
        now,
      ),
    ]),
  )
  const unavailable = state.nodes.filter(
    (node) => usageSources.get(node.id)?.status === 'unavailable',
  )
  const stale = state.nodes.filter(
    (node) => usageSources.get(node.id)?.status === 'stale',
  )
  const providerSource = classifyFleetSource(
    {
      available: providerUsage?.ok === true,
      timestamp: providerUsage?.updatedAt ?? null,
      error:
        providerUsage?.error ??
        (providerUsage ? 'Provider usage source unavailable' : 'Not reported'),
    },
    now,
  )
  const codex =
    providerUsage?.providers.find(
      (provider) => provider.provider === 'codex',
    ) ?? null
  const quota =
    codex?.lines
      .filter((line) => line.type === 'progress' && line.used !== undefined)
      .slice(0, 3) ?? []

  return (
    <section
      aria-label="Usage observatory"
      className="mt-3 rounded-xl border border-violet-300/15 bg-[linear-gradient(135deg,#172733_0%,#182633_55%,#20283a_100%)] p-3 text-xs shadow-xl"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3">
        <div>
          <h2 className="font-semibold tracking-[0.16em] text-[#f8ebc9]">
            USAGE OBSERVATORY
          </h2>
          <p className="mt-1 text-xs text-slate-300">
            Reported 30-day node ledger · cache read/write remains separate
          </p>
        </div>
        <span
          role="status"
          className={`rounded-lg border px-3 py-2 font-semibold ${unavailable.length || stale.length ? 'border-amber-400/35 bg-amber-400/10 text-amber-100' : 'border-emerald-400/30 bg-emerald-400/10 text-emerald-100'}`}
        >
          {unavailable.length
            ? `${unavailable.length} usage source unavailable`
            : stale.length
              ? `${stale.length} usage source stale`
              : 'All usage sources live'}
        </span>
      </div>
      {unavailable.length > 0 && (
        <p className="mt-3 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-xs text-amber-100">
          Unavailable: {unavailable.map((node) => node.shortLabel).join(', ')}.
          No values are estimated.
        </p>
      )}
      {stale.length > 0 && (
        <p className="mt-3 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-xs text-amber-100">
          Stale: {stale.map((node) => node.shortLabel).join(', ')}. Values are
          last-known and are not presented as current.
        </p>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {state.nodes.map((node) => {
          const usage = node.usage
          const source = usageSources.get(node.id)!
          const total =
            usage.inputTokens + usage.outputTokens + usage.reasoningTokens
          return (
            <article
              key={node.id}
              className="rounded-lg border border-white/10 bg-slate-950/25 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-cyan-100">
                    {node.shortLabel} TEAM
                  </h3>
                  <p className="text-xs text-slate-400">
                    {usage.windowDays} days · {usage.provenance}
                  </p>
                </div>
                <span
                  className={`rounded border px-2 py-1 text-xs uppercase ${sourceTone(source.status)}`}
                >
                  {source.status}
                </span>
              </div>
              <p className="mt-2 text-xs text-slate-300">
                {sourceDescription('usage source', source)}
              </p>
              {usage.status === 'ok' ? (
                <>
                  <p className="mt-3 text-xs font-medium tracking-wide text-slate-400">
                    NON-CACHE TOKENS · 30D
                  </p>
                  <p className="text-2xl font-semibold text-violet-100">
                    {compact(total)}
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                    {[
                      ['Input', usage.inputTokens],
                      ['Output', usage.outputTokens],
                      ['Reasoning', usage.reasoningTokens],
                      ['Cache read', usage.cacheReadTokens],
                      ['Cache write', usage.cacheWriteTokens],
                      ['API calls', usage.apiCalls],
                    ].map(([label, value]) => (
                      <p
                        key={String(label)}
                        className="rounded border border-white/5 bg-black/15 p-2"
                      >
                        <span className="text-slate-400">{label}</span>
                        <br />
                        <strong className="text-slate-100">
                          {compact(Number(value))}
                        </strong>
                      </p>
                    ))}
                  </div>
                </>
              ) : (
                <p className="mt-3 rounded border border-dashed border-white/10 p-4 text-center text-xs text-slate-400">
                  Usage unavailable from this node. No values are estimated.
                </p>
              )}
            </article>
          )
        })}
      </div>
      <div className="mt-3 rounded-lg border border-cyan-300/10 bg-[#142631] p-3">
        <div className="flex justify-between gap-2">
          <div>
            <h3 className="font-semibold text-cyan-100">
              ACCOUNT QUOTA · CODEX
            </h3>
            <p className="text-xs text-slate-400">
              Account-wide provider quota · not allocated to a team · not an API
              bill
            </p>
          </div>
          <span className="text-xs font-semibold uppercase text-cyan-100">
            {codex?.plan ?? codex?.status ?? 'unavailable'}
          </span>
        </div>
        <p className={`mt-2 text-xs ${sourceTone(providerSource.status)}`}>
          {sourceDescription('provider usage', providerSource)}
        </p>
        {quota.length ? (
          <div className="mt-3 grid gap-2 md:grid-cols-3">
            {quota.map((line) => {
              const percent =
                line.format === 'percent'
                  ? Number(line.used)
                  : line.limit
                    ? (Number(line.used) / line.limit) * 100
                    : 0
              return (
                <p
                  key={line.label}
                  className="rounded border border-white/5 bg-black/15 p-2 text-xs text-slate-300"
                >
                  {line.label}
                  <strong className="float-right text-cyan-100">
                    {Math.max(0, Math.min(100, percent)).toFixed(0)}%
                  </strong>
                </p>
              )
            })}
          </div>
        ) : (
          <p className="mt-2 text-xs text-slate-400">
            Quota temporarily unavailable. Node usage remains independent.
          </p>
        )}
      </div>
    </section>
  )
}
