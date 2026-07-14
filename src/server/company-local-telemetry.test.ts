import { existsSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from './company-board-paths'
import { readAllCompanyEvents, readCompanyTasks } from './company-board-store'
import { CompanyHostControlStore } from './company-host-control-store'
import { CompanyLocalIntentConsumer } from './company-local-intent-consumer'
import { CompanyLocalTelemetry } from './company-local-telemetry'

const START = '2026-07-13T11:00:00.000Z'

function input() {
  return {
    workerId: 'mini',
    taskId: 'page-ops-20260713-am',
    runId: 'page-ops-run-20260713-am',
    occurredAt: START,
  }
}

describe('CompanyLocalTelemetry', () => {
  it('spools a truthful recurring Page Ops start lifecycle idempotently', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-local-telemetry-'))
    const telemetry = new CompanyLocalTelemetry(root)
    const first = telemetry.startRecurringPageTask({
      ...input(),
      title: 'Prepare AI Creator morning post',
    })
    const replay = telemetry.startRecurringPageTask({
      ...input(),
      title: 'Prepare AI Creator morning post',
    })

    expect(first).toHaveLength(6)
    expect(replay).toEqual(first)
    expect(telemetry.pending()).toHaveLength(6)
    expect(first.map((intent) => intent.eventType)).toEqual([
      'task.created',
      'task.assigned',
      'task.transitioned',
      'task.transitioned',
      'task.transitioned',
      'worker.heartbeat',
    ])
    const pending = join(
      getCompanyBoardPaths(root).workerIntentSpool,
      'pending',
      `${first[0].intentId}.json`,
    )
    expect(statSync(pending).mode & 0o777).toBe(0o600)
    const paths = getCompanyBoardPaths(root)
    expect(statSync(join(paths.workerIntentKeys, 'mini.key')).mode & 0o777).toBe(
      0o600,
    )
    expect(existsSync(join(paths.root, 'local-intent.key'))).toBe(false)
  })

  it('ends execution at review_requested and never claims publish/done', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-local-telemetry-'))
    const telemetry = new CompanyLocalTelemetry(root)
    telemetry.startRecurringPageTask({
      ...input(),
      title: 'Prepare AI Creator morning post',
    })
    const review = telemetry.requestPageReview(input())

    expect(review).toHaveLength(3)
    expect(review[0]).toMatchObject({
      eventType: 'task.transitioned',
      payload: { from: 'working', to: 'review_requested' },
    })
    expect(
      telemetry.pending().some((intent) =>
        JSON.stringify(intent.payload).includes('done'),
      ),
    ).toBe(false)
  })

  it('ingests a local Page Ops run in an isolated lease sandbox', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-local-e2e-'))
    const paths = getCompanyBoardPaths(root)
    const telemetry = new CompanyLocalTelemetry(root)
    telemetry.startRecurringPageTask({
      ...input(),
      title: 'Prepare AI Creator morning post',
    })
    telemetry.requestPageReview(input())

    const host = new CompanyHostControlStore(paths.hostControl)
    host.claim('mini', Date.parse(START), 60_000)
    const result = new CompanyLocalIntentConsumer(root, 1).drain(
      Date.parse(START) + 1_000,
    )

    expect(result).toEqual({ ingested: 9, pending: 0, tasks: 1 })
    expect(readAllCompanyEvents(root)).toHaveLength(9)
    expect(readCompanyTasks(root)).toMatchObject([
      {
        id: 'page-ops-20260713-am',
        source: 'recurring',
        assignedWorkerId: 'mini',
        status: 'pm_review',
        title: 'Prepare AI Creator morning post',
      },
    ])
  })

  it('records a real blocker instead of leaving false working activity', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-local-blocked-'))
    const telemetry = new CompanyLocalTelemetry(root)
    telemetry.startRecurringPageTask({
      ...input(),
      title: 'Prepare AI Creator morning post',
    })
    expect(
      telemetry.blockPageTask({ ...input(), reason: 'Facebook session expired' }),
    ).toMatchObject([
      {
        eventType: 'task.transitioned',
        payload: { from: 'working', to: 'blocked', reason: 'Facebook session expired' },
      },
      { eventType: 'worker.heartbeat', payload: { status: 'blocked' } },
    ])
  })

  it('rejects non-Mini Page Ops ownership and malformed identifiers', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-local-telemetry-'))
    const telemetry = new CompanyLocalTelemetry(root)
    expect(() =>
      telemetry.startRecurringPageTask({
        ...input(),
        workerId: 'ice',
        title: 'Post without local certification',
      }),
    ).toThrow('certified Mini')
    expect(() =>
      telemetry.startRecurringPageTask({
        ...input(),
        taskId: 'contains spaces',
        title: 'Invalid task',
      }),
    ).toThrow('taskId is invalid')
  })
})
