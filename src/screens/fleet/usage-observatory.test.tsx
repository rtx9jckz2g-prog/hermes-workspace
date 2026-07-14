import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UsageObservatory } from './usage-observatory'

const usage = {
  status: 'ok',
  collectedAt: '2026-07-14T12:00:00Z',
  windowDays: 30,
  provenance: 'reported',
  sessions: 2,
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 300,
  cacheWriteTokens: 4,
  reasoningTokens: 5,
  apiCalls: 6,
  models: [],
}
const node = (id: string, status: string) => ({
  id,
  label: id,
  shortLabel: id.toUpperCase(),
  platform: 'macos',
  roomLabel: 'Ops',
  accent: 0,
  presence: 'online',
  lastSeen: '2026-07-14T12:00:00Z',
  source: 'local',
  gatewayHealthy: true,
  capabilities: [],
  metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null },
  schedulers: [],
  agents: [],
  usage:
    status === 'ok'
      ? usage
      : { ...usage, status, collectedAt: null, provenance: 'unavailable' },
})

describe('UsageObservatory', () => {
  it('labels stale node and provider usage with timestamp, age, and error truth', () => {
    const html = renderToStaticMarkup(
      createElement(UsageObservatory, {
        state: {
          generatedAt: '2026-07-14T12:00:00Z',
          nodes: [node('mini', 'ok')],
          tasks: [],
          lineage: [],
          snapshotDirectory: '',
        } as never,
        providerUsage: {
          ok: false,
          updatedAt: Date.parse('2026-07-14T11:00:00Z'),
          providers: [],
          error: 'quota collector stalled',
        },
        now: Date.parse('2026-07-14T13:00:00Z'),
      }),
    )

    expect(html).toContain('usage source · stale · 1h old')
    expect(html).toContain('provider usage · unavailable')
    expect(html).toContain('quota collector stalled')
  })

  it('renders node usage error identity without estimating values', () => {
    const errorNode = node('mini', 'error')
    errorNode.usage = {
      ...errorNode.usage,
      error: 'Hermes usage ledger schema incomplete',
    } as never
    const html = renderToStaticMarkup(
      createElement(UsageObservatory, {
        state: {
          generatedAt: '2026-07-14T12:00:00Z',
          nodes: [errorNode],
        } as never,
        providerUsage: null,
        now: Date.parse('2026-07-14T12:00:00Z'),
      }),
    )

    expect(html).toContain('Hermes usage ledger schema incomplete')
    expect(html).toContain('No values are estimated')
  })

  it('puts degraded sources ahead of usage totals and keeps operational text at 12px', () => {
    const html = renderToStaticMarkup(
      createElement(UsageObservatory, {
        state: {
          generatedAt: '2026-07-14T12:00:00Z',
          nodes: [node('mini', 'ok'), node('ice', 'unavailable')],
          tasks: [],
          lineage: [],
          snapshotDirectory: '',
        } as never,
        providerUsage: null,
      }),
    )
    expect(html.indexOf('1 usage source unavailable')).toBeLessThan(
      html.indexOf('NON-CACHE TOKENS'),
    )
    expect(html).toContain('No values are estimated')
    expect(html).not.toContain('text-[9px]')
    expect(html).not.toContain('text-[10px]')
  })
})
