import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UsageObservatory } from './usage-observatory'

const usage = { status: 'ok', collectedAt: '2026-07-14T12:00:00Z', windowDays: 30, provenance: 'reported', sessions: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 4, reasoningTokens: 5, apiCalls: 6, models: [] }
const node = (id: string, status: string) => ({ id, label: id, shortLabel: id.toUpperCase(), platform: 'macos', roomLabel: 'Ops', accent: 0, presence: 'online', lastSeen: '2026-07-14T12:00:00Z', source: 'local', gatewayHealthy: true, capabilities: [], metrics: { cpuPercent: null, memoryPercent: null, diskPercent: null }, schedulers: [], agents: [], usage: status === 'ok' ? usage : { ...usage, status, collectedAt: null, provenance: 'unavailable' } })

describe('UsageObservatory', () => {
  it('puts degraded sources ahead of usage totals and keeps operational text at 12px', () => {
    const html = renderToStaticMarkup(createElement(UsageObservatory, {
      state: { generatedAt: '2026-07-14T12:00:00Z', nodes: [node('mini', 'ok'), node('ice', 'unavailable')], tasks: [], lineage: [], snapshotDirectory: '' } as never,
      providerUsage: null,
    }))
    expect(html.indexOf('1 usage source unavailable')).toBeLessThan(html.indexOf('NON-CACHE TOKENS'))
    expect(html).toContain('No values are estimated')
    expect(html).not.toContain('text-[9px]')
    expect(html).not.toContain('text-[10px]')
  })
})
