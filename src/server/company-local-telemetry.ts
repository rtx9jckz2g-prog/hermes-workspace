import { existsSync } from 'node:fs'
import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import { getCompanyBoardPaths } from './company-board-paths'
import {
  CompanyWorkerIntentSpool,
  createCompanyWorkerIntentKey,
  getCompanyWorkerIntentKeyPath,
  readCompanyWorkerIntentKey,
  signCompanyWorkerIntent,
} from './company-worker-event-intent'
import type {
  CompanyWorkerIntentKeyResolver,
  CompanyWorkerIntentV1,
  UnsignedCompanyWorkerIntentV1,
  WorkerEventType,
} from './company-worker-event-intent'
import type { CompanyEventPayloadMap } from '../lib/company-board-types'

const LOCAL_ID = /^[A-Za-z0-9._:-]{1,80}$/

export type LocalTelemetryInput = {
  workerId: string
  taskId: string
  runId: string
  occurredAt: string
}

function assertLocalIdentifier(value: string, field: string): void {
  if (!LOCAL_ID.test(value)) throw new Error(`${field} is invalid`)
}

export class CompanyLocalTelemetry {
  private readonly spool: CompanyWorkerIntentSpool
  private readonly keyForWorker: CompanyWorkerIntentKeyResolver

  constructor(workspaceStateDir: string) {
    const paths = getCompanyBoardPaths(workspaceStateDir)
    const keys = new Map<string, Buffer>()
    this.keyForWorker = (workerId) => {
      if (!DEFAULT_COMPANY_WORKERS.some((worker) => worker.id === workerId)) {
        return undefined
      }
      const cached = keys.get(workerId)
      if (cached) return cached
      const keyPath = getCompanyWorkerIntentKeyPath(
        paths.workerIntentKeys,
        workerId,
      )
      const key = existsSync(keyPath)
        ? readCompanyWorkerIntentKey(keyPath)
        : createCompanyWorkerIntentKey(keyPath)
      keys.set(workerId, key)
      return key
    }
    this.spool = new CompanyWorkerIntentSpool(
      paths.workerIntentSpool,
      this.keyForWorker,
    )
  }

  pending(): Array<CompanyWorkerIntentV1> {
    return this.spool.pending()
  }

  startRecurringPageTask(
    input: LocalTelemetryInput & { title: string },
  ): Array<CompanyWorkerIntentV1> {
    if (input.workerId !== 'mini') {
      throw new Error('Page Ops telemetry must be emitted by certified Mini')
    }
    if (!input.title.trim() || input.title.length > 160) {
      throw new Error('title must contain 1-160 characters')
    }
    const emitted = [
      this.intent(input, '00-created', 'task.created', {
        level: 'worker',
        parentTaskId: null,
        source: 'recurring',
        title: input.title.trim(),
      }),
      this.intent(input, '01-assigned', 'task.assigned', {
        workerId: input.workerId,
        executionNodeId: 'mini',
      }),
      this.intent(input, '02-claimed', 'task.transitioned', {
        from: 'queued',
        to: 'claimed',
        revision: 0,
        reason: null,
      }),
      this.intent(input, '03-planning', 'task.transitioned', {
        from: 'claimed',
        to: 'planning',
        revision: 0,
        reason: null,
      }),
      this.intent(input, '04-working', 'task.transitioned', {
        from: 'planning',
        to: 'working',
        revision: 0,
        reason: null,
      }),
      this.intent(input, '05-heartbeat-working', 'worker.heartbeat', {
        workerId: input.workerId,
        status: 'working',
        lastSeen: input.occurredAt,
      }),
    ]
    return emitted.map((intent) => this.spool.enqueue(intent))
  }

  requestPageReview(input: LocalTelemetryInput): Array<CompanyWorkerIntentV1> {
    const emitted = [
      this.intent(input, '06-review-requested', 'task.transitioned', {
        from: 'working',
        to: 'review_requested',
        revision: 0,
        reason: null,
      }),
      this.intent(input, '07-pm-review-requested', 'review.requested', {
        stage: 'pm',
        revision: 0,
      }),
      this.intent(input, '08-heartbeat-reviewing', 'worker.heartbeat', {
        workerId: input.workerId,
        status: 'reviewing',
        lastSeen: input.occurredAt,
      }),
    ]
    return emitted.map((intent) => this.spool.enqueue(intent))
  }

  blockPageTask(
    input: LocalTelemetryInput & { reason: string },
  ): Array<CompanyWorkerIntentV1> {
    if (!input.reason.trim() || input.reason.length > 500) {
      throw new Error('reason must contain 1-500 characters')
    }
    const emitted = [
      this.intent(input, '06-blocked', 'task.transitioned', {
        from: 'working',
        to: 'blocked',
        revision: 0,
        reason: input.reason.trim(),
      }),
      this.intent(input, '07-heartbeat-blocked', 'worker.heartbeat', {
        workerId: input.workerId,
        status: 'blocked',
        lastSeen: input.occurredAt,
      }),
    ]
    return emitted.map((intent) => this.spool.enqueue(intent))
  }

  heartbeat(
    workerId: string,
    status: 'ready' | 'working' | 'reviewing' | 'blocked' | 'resting',
    occurredAt: string,
  ): CompanyWorkerIntentV1 {
    const input = {
      workerId,
      taskId: null,
      runId: null,
      occurredAt,
    }
    const intent = this.intent(input, `heartbeat-${status}`, 'worker.heartbeat', {
      workerId,
      status,
      lastSeen: occurredAt,
    })
    return this.spool.enqueue(intent)
  }

  private intent<TEvent extends WorkerEventType>(
    input: {
      workerId: string
      taskId: string | null
      runId: string | null
      occurredAt: string
    },
    step: string,
    eventType: TEvent,
    payload: CompanyEventPayloadMap[TEvent],
  ): CompanyWorkerIntentV1 {
    assertLocalIdentifier(input.workerId, 'workerId')
    if (input.taskId !== null) assertLocalIdentifier(input.taskId, 'taskId')
    if (input.runId !== null) assertLocalIdentifier(input.runId, 'runId')
    if (!Number.isFinite(Date.parse(input.occurredAt))) {
      throw new Error('occurredAt must be an ISO timestamp')
    }
    const identity = input.runId ?? `${input.workerId}-${input.occurredAt}`
    const intentId = `${identity}:${step}`.replaceAll(/[^A-Za-z0-9._:-]/g, '-')
    assertLocalIdentifier(intentId, 'intentId')
    const key = this.keyForWorker(input.workerId)
    if (!key) throw new Error('Worker signing key is unavailable')
    return signCompanyWorkerIntent({
      schemaVersion: 1,
      intentId,
      companyId: 'minisoft-ai',
      workerId: input.workerId,
      actorId: input.workerId,
      teamId: 'mini',
      nodeId: 'mini',
      taskId: input.taskId,
      runId: input.runId,
      occurredAt: input.occurredAt,
      eventType,
      payload,
    } as UnsignedCompanyWorkerIntentV1, key)
  }
}
