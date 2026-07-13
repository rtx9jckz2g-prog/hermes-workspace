#!/usr/bin/env -S pnpm tsx
import { CompanyLocalTelemetry } from '../src/server/company-local-telemetry'
import { getStateDir } from '../src/server/workspace-state-dir'

function options(args: Array<string>): Partial<Record<string, string>> {
  const parsed: Partial<Record<string, string>> = {}
  for (let index = 0; index < args.length; index += 2) {
    const key = args.at(index)
    const value = args.at(index + 1)
    if (!key?.startsWith('--') || !value) throw new Error(`Invalid option near ${key ?? 'end'}`)
    parsed[key.slice(2)] = value
  }
  return parsed
}

function required(values: Partial<Record<string, string>>, key: string): string {
  const value = values[key]?.trim()
  if (!value) throw new Error(`--${key} is required`)
  return value
}

function print(result: unknown): void {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

const [command, ...raw] = process.argv.slice(2)
const values = options(raw)
const stateDir = values['state-dir'] || getStateDir()
const telemetry = new CompanyLocalTelemetry(stateDir)
const occurredAt = values.at || new Date().toISOString()

switch (command) {
  case 'page-start': {
    const emitted = telemetry.startRecurringPageTask({
      workerId: 'mini',
      taskId: required(values, 'task-id'),
      runId: required(values, 'run-id'),
      occurredAt,
      title: required(values, 'title'),
    })
    print({ mode: 'local-intent-only', command, emitted: emitted.map((item) => item.intentId), pending: telemetry.pending().length })
    break
  }
  case 'page-review': {
    const emitted = telemetry.requestPageReview({
      workerId: 'mini',
      taskId: required(values, 'task-id'),
      runId: required(values, 'run-id'),
      occurredAt,
    })
    print({ mode: 'local-intent-only', command, emitted: emitted.map((item) => item.intentId), pending: telemetry.pending().length })
    break
  }
  case 'page-blocked': {
    const emitted = telemetry.blockPageTask({
      workerId: 'mini',
      taskId: required(values, 'task-id'),
      runId: required(values, 'run-id'),
      occurredAt,
      reason: required(values, 'reason'),
    })
    print({ mode: 'local-intent-only', command, emitted: emitted.map((item) => item.intentId), pending: telemetry.pending().length })
    break
  }
  case 'heartbeat': {
    const status = required(values, 'status')
    if (!['ready', 'working', 'reviewing', 'blocked', 'resting'].includes(status)) {
      throw new Error('--status must be ready, working, reviewing, blocked, or resting')
    }
    const emitted = telemetry.heartbeat(
      values.worker || 'mini',
      status as 'ready' | 'working' | 'reviewing' | 'blocked' | 'resting',
      occurredAt,
    )
    print({ mode: 'local-intent-only', command, emitted: emitted.intentId, pending: telemetry.pending().length })
    break
  }
  case 'status':
    print({ mode: 'local-intent-only', pending: telemetry.pending().map((item) => ({ intentId: item.intentId, eventType: item.eventType, taskId: item.taskId })) })
    break
  default:
    throw new Error('Usage: page-start | page-review | page-blocked | heartbeat | status')
}
