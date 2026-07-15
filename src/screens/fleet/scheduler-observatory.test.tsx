import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  SchedulerObservatory,
  selectSchedulerJobs,
  summarizeSchedulerTelemetry,
} from './scheduler-observatory'

const NOW = Date.parse('2026-07-14T12:00:30Z')

const jobs = Array.from({ length: 45 }, (_, index) => ({
  id: `job-${index}`,
  name: index === 30 ? 'Broken backup' : `Routine ${index}`,
  teamId: 'mini',
  scheduler: 'hermes-cron',
  schedule: '* * * * *',
  enabled: true,
  state: 'scheduled',
  lastRunAt: null,
  nextRunAt: null,
  lastStatus: index === 30 ? 'error' : 'ok',
}))
const state = {
  generatedAt: '2026-07-14T12:00:00Z',
  snapshotDirectory: '',
  tasks: [],
  lineage: [],
  nodes: [
    {
      id: 'mini',
      label: 'Mini',
      shortLabel: 'MINI',
      platform: 'macos',
      roomLabel: 'Ops',
      accent: 0,
      presence: 'online',
      lastSeen: '2026-07-14T12:00:00Z',
      source: 'local',
      gatewayHealthy: true,
      capabilities: [],
      metrics: { cpuPercent: 1, memoryPercent: 2, diskPercent: 3 },
      agents: [],
      usage: {
        status: 'unavailable',
        collectedAt: null,
        windowDays: 30,
        provenance: 'unavailable',
        sessions: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        apiCalls: 0,
        models: [],
      },
      schedulers: [
        {
          kind: 'hermes-cron',
          label: 'Hermes Cron',
          status: 'ok',
          collectedAt: '2026-07-14T12:00:00Z',
          jobs,
        },
      ],
    },
  ],
}

describe('SchedulerObservatory', () => {
  it('is exception-first and bounds each node to 20 jobs before paging', () => {
    const firstPage = selectSchedulerJobs(jobs as never, '', 20)
    expect(firstPage.visible).toHaveLength(20)
    expect(firstPage.visible[0].name).toBe('Broken backup')
    expect(selectSchedulerJobs(jobs as never, '', 40).visible).toHaveLength(40)
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, { state: state as never, now: NOW }),
    )
    expect(html.match(/data-testid="scheduler-job"/g)).toHaveLength(20)
    expect(html).toContain('Show 20 more')
  })

  it('filters jobs and has no nested vertical scroller', () => {
    expect(selectSchedulerJobs(jobs as never, 'Broken', 20)).toMatchObject({
      total: 1,
      visible: [{ name: 'Broken backup' }],
    })
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, { state: state as never, now: NOW }),
    )
    expect(html).not.toContain('overflow-y-auto')
    expect(html).not.toContain('text-slate-500')
    expect(html).toContain('<span class="text-slate-400">LAST</span>')
    expect(html).toContain('aria-label="Filter scheduler jobs"')
  })

  it('makes the aggregate unavailable instead of claiming zero exceptions when telemetry is missing', () => {
    const unavailableState = {
      ...state,
      nodes: state.nodes.map((node) => ({ ...node, schedulers: [] })),
    }
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, {
        state: unavailableState as never,
        now: NOW,
      }),
    )
    expect(html).toContain('SCHEDULER TELEMETRY UNAVAILABLE')
    expect(html).not.toContain('0 exceptions')
    expect(html).toContain('SCHEDULER UNAVAILABLE')
    expect(html).toContain('No scheduler snapshot')
  })

  it('renders scheduler source error identity', () => {
    const errorState = {
      ...state,
      nodes: state.nodes.map((node) => ({
        ...node,
        schedulers: node.schedulers.map((scheduler) => ({
          ...scheduler,
          status: 'error',
          error: 'Hermes cron payload invalid',
          jobs: [],
        })),
      })),
    }
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, {
        state: errorState as never,
        now: NOW,
      }),
    )
    expect(html).toContain('Hermes cron payload invalid')
    expect(html).toContain('SCHEDULER TELEMETRY UNAVAILABLE')
  })

  it('makes the aggregate stale instead of claiming zero exceptions for old snapshots', () => {
    const staleState = {
      ...state,
      nodes: state.nodes.map((node) => ({
        ...node,
        schedulers: node.schedulers.map((scheduler) => ({
          ...scheduler,
          collectedAt: '2026-07-14T11:50:00Z',
          jobs: scheduler.jobs.map((job) => ({ ...job, lastStatus: 'ok' })),
        })),
      })),
    }
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, {
        state: staleState as never,
        now: NOW,
      }),
    )
    expect(html).toContain('SCHEDULER TELEMETRY STALE')
    expect(html).not.toContain('0 exceptions')
  })

  it('uses wall-clock time so an entirely old successful response is stale', () => {
    const oldResponse = {
      ...state,
      generatedAt: '2026-07-14T10:00:00Z',
      nodes: state.nodes.map((node) => ({
        ...node,
        lastSeen: '2026-07-14T10:00:00Z',
        schedulers: node.schedulers.map((scheduler) => ({
          ...scheduler,
          collectedAt: '2026-07-14T10:00:00Z',
          jobs: scheduler.jobs.map((job) => ({ ...job, lastStatus: 'ok' })),
        })),
      })),
    }

    expect(
      summarizeSchedulerTelemetry(oldResponse as never, NOW),
    ).toMatchObject({ status: 'stale', exceptionCount: 0 })
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, {
        state: oldResponse as never,
        now: NOW,
      }),
    )
    expect(html).toContain('SCHEDULER TELEMETRY STALE')
    expect(html).not.toContain('0 exceptions')
  })

  it('claims zero exceptions only with complete live scheduler telemetry', () => {
    const healthyState = {
      ...state,
      nodes: state.nodes.map((node) => ({
        ...node,
        schedulers: node.schedulers.map((scheduler) => ({
          ...scheduler,
          jobs: scheduler.jobs.map((job) => ({ ...job, lastStatus: 'ok' })),
        })),
      })),
    }
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, {
        state: healthyState as never,
        now: NOW,
      }),
    )
    expect(html).toContain('0 exceptions')
    expect(html).not.toContain('SCHEDULER TELEMETRY UNAVAILABLE')
    expect(html).not.toContain('SCHEDULER TELEMETRY STALE')
  })

  it('exposes per-scheduler source status and totals', () => {
    const html = renderToStaticMarkup(
      createElement(SchedulerObservatory, { state: state as never, now: NOW }),
    )
    expect(html).toContain('aria-label="Scheduler source summary"')
    expect(html).toContain('45 total')
    expect(html).toContain('Source: Hermes Cron')
  })
})
