import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { getCompanyBoardPaths } from './company-board-paths'
import {
  CompanyEventSpool,
  canonicalJson,
  signCompanyEvent,
  validateCompanyEvent,
} from './company-event-spool'
import {
  CompanyWorkerIntentConflictError,
  validateCompanyWorkerIntent,
} from './company-worker-event-intent'
import type {
  CompanyEventEnvelopeV1,
  CompanyEventPayloadMap,
  CompanyEventType,
  CompanyTeamId,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'
import type { CompanyWorkerIntentSpool ,
  CompanyWorkerIntentV1} from './company-worker-event-intent'
import type { FleetNodeId } from '../lib/fleet-types'
import type { BoardHostId } from '../lib/company-host-lease'

export type CompanyEventDraft = {
  [K in CompanyEventType]: {
    eventType: K
    payload: CompanyEventPayloadMap[K]
    actorId: string
    teamId: CompanyTeamId
    nodeId: FleetNodeId
    taskId: string | null
    runId: string | null
    occurredAt?: string
  }
}[CompanyEventType]

type SourceIntentRecord = {
  checksum: string
  event: CompanyEventEnvelopeV1
}

type SequenceState = {
  schemaVersion: 1
  lastSequence: number
  lastHostEpoch: number
  /** Authoritative source identity, persisted before projection or ACK. */
  sourceIntents: Record<string, SourceIntentRecord>
}

export class CompanySequenceStoreError extends Error {}

function readSequenceState(path: string): SequenceState {
  if (!existsSync(path)) {
    return {
      schemaVersion: 1,
      lastSequence: 0,
      lastHostEpoch: 0,
      sourceIntents: {},
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new CompanySequenceStoreError(
      `Unable to read Company event sequence: ${String(error)}`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CompanySequenceStoreError('Invalid Company event sequence state')
  }
  const record = parsed as Record<string, unknown>
  if (
    record.schemaVersion !== 1 ||
    !Number.isSafeInteger(record.lastSequence) ||
    (record.lastSequence as number) < 0 ||
    !Number.isSafeInteger(record.lastHostEpoch) ||
    (record.lastHostEpoch as number) < 0 ||
    (record.sourceIntents !== undefined &&
      (typeof record.sourceIntents !== 'object' ||
        record.sourceIntents === null ||
        Array.isArray(record.sourceIntents)))
  ) {
    throw new CompanySequenceStoreError('Invalid Company event sequence state')
  }
  const sourceIntents: Record<string, SourceIntentRecord> = {}
  for (const [intentId, value] of Object.entries(
    (record.sourceIntents ?? {}) as Record<string, unknown>,
  )) {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      typeof (value as { checksum?: unknown }).checksum !== 'string'
    ) {
      throw new CompanySequenceStoreError('Invalid source intent state')
    }
    sourceIntents[intentId] = {
      checksum: (value as { checksum: string }).checksum,
      event: validateCompanyEvent((value as { event?: unknown }).event),
    }
  }
  // Older state remains readable; newly written state always includes this map.
  return {
    ...(parsed as Omit<SequenceState, 'sourceIntents'>),
    sourceIntents,
  }
}

export type CompanyHostAuthority = {
  withAuthority: <T>(
    hostId: BoardHostId,
    epoch: number,
    nowMs: number,
    operation: () => T,
  ) => T
}

export class CompanyEventWriter {
  private readonly paths
  private readonly spool: CompanyEventSpool
  private readonly sequenceLockPath: string

  constructor(
    workspaceStateDir: string,
    private readonly hostStore: CompanyHostAuthority,
    private readonly hostId: BoardHostId,
    private readonly hostEpoch: number,
  ) {
    this.paths = getCompanyBoardPaths(workspaceStateDir)
    this.spool = new CompanyEventSpool(this.paths.eventSpool)
    this.sequenceLockPath = `${this.paths.sequenceState}.lock`
  }

  append(draft: CompanyEventDraft, nowMs = Date.now()): CompanyEventEnvelopeV1 {
    return this.withWriterAuthority(nowMs, () => {
      const event = this.createEvent(draft, nowMs, this.reserveSequence())
      this.project(event)
      return event
    })
  }

  /**
   * Ingest one signed worker intent. Source identity is committed with its
   * event before projection; therefore a replay repairs projection instead of
   * allocating a duplicate event. The source spool is ACKed only last.
   */
  ingestWorkerIntent(
    input: unknown,
    intentSpool: CompanyWorkerIntentSpool,
    nowMs = Date.now(),
  ): CompanyEventEnvelopeV1 {
    const intent = validateCompanyWorkerIntent(input)
    return this.withWriterAuthority(nowMs, () =>
      this.ingestWorkerIntentWithAuthority(intent, intentSpool, nowMs),
    )
  }

  ingestPendingWorkerIntents(
    intentSpool: CompanyWorkerIntentSpool,
    afterCommit: (events: Array<CompanyEventEnvelopeV1>) => void,
    nowMs = Date.now(),
  ): Array<CompanyEventEnvelopeV1> {
    return this.withWriterAuthority(nowMs, () => {
      const events = intentSpool
        .pending()
        .map((intent) =>
          this.ingestWorkerIntentWithAuthority(intent, intentSpool, nowMs),
        )
      afterCommit(events)
      return events
    })
  }

  private ingestWorkerIntentWithAuthority(
    intent: CompanyWorkerIntentV1,
    intentSpool: CompanyWorkerIntentSpool,
    nowMs: number,
  ): CompanyEventEnvelopeV1 {
    const state = readSequenceState(this.paths.sequenceState)
    if (Object.hasOwn(state.sourceIntents, intent.intentId)) {
      const recorded = state.sourceIntents[intent.intentId]
      if (recorded.checksum !== intent.checksum) {
        throw new CompanyWorkerIntentConflictError(
          'Worker intent ID already has different authoritative content',
        )
      }
      this.project(recorded.event)
      intentSpool.acknowledge(intent.intentId)
      return recorded.event
    }
    if (this.hostEpoch < state.lastHostEpoch) {
      throw new CompanySequenceStoreError(
        'Host epoch is older than the authoritative sequence state',
      )
    }
    const sequence = state.lastSequence + 1
    const event = this.createEvent(
      this.draftFromIntent(intent),
      nowMs,
      sequence,
    )
    this.writeSequenceState({
      schemaVersion: 1,
      lastSequence: sequence,
      lastHostEpoch: this.hostEpoch,
      sourceIntents: {
        ...state.sourceIntents,
        [intent.intentId]: { checksum: intent.checksum, event },
      },
    })
    this.project(event)
    intentSpool.acknowledge(intent.intentId)
    return event
  }

  private withWriterAuthority<T>(nowMs: number, operation: () => T): T {
    return this.hostStore.withAuthority(
      this.hostId,
      this.hostEpoch,
      nowMs,
      () => {
        mkdirSync(this.paths.root, { recursive: true, mode: 0o700 })
        try {
          mkdirSync(this.sequenceLockPath, { mode: 0o700 })
        } catch {
          throw new CompanySequenceStoreError(
            'Company event sequence writer is already active',
          )
        }
        try {
          return operation()
        } finally {
          rmSync(this.sequenceLockPath, { recursive: true, force: true })
        }
      },
    )
  }

  private draftFromIntent(intent: CompanyWorkerIntentV1): CompanyEventDraft {
    return {
      eventType: intent.eventType,
      actorId: intent.actorId,
      teamId: intent.teamId,
      nodeId: intent.nodeId,
      taskId: intent.taskId,
      runId: intent.runId,
      occurredAt: intent.occurredAt,
      payload: intent.payload,
    } as CompanyEventDraft
  }

  private createEvent(
    draft: CompanyEventDraft,
    nowMs: number,
    sequence: number,
  ): CompanyEventEnvelopeV1 {
    return signCompanyEvent({
      schemaVersion: 1,
      eventId: `${this.hostId}:${this.hostEpoch}:${sequence}`,
      companyId: 'minisoft-ai',
      sequence,
      hostEpoch: this.hostEpoch,
      eventType: draft.eventType,
      actorId: draft.actorId,
      teamId: draft.teamId,
      nodeId: draft.nodeId,
      taskId: draft.taskId,
      runId: draft.runId,
      occurredAt: draft.occurredAt ?? new Date(nowMs).toISOString(),
      payload: draft.payload,
    } as UnsignedCompanyEventV1)
  }

  private project(event: CompanyEventEnvelopeV1): void {
    this.spool.enqueue(event)
    const history = existsSync(this.paths.eventHistory)
      ? readFileSync(this.paths.eventHistory, 'utf8')
      : ''
    const alreadyRecorded = history.split('\n').some((line) => {
      if (!line) return false
      try {
        return (
          (JSON.parse(line) as { eventId?: unknown }).eventId === event.eventId
        )
      } catch {
        throw new CompanySequenceStoreError(
          'Unable to read Company event history',
        )
      }
    })
    if (!alreadyRecorded) {
      appendFileSync(
        this.paths.eventHistory,
        `${canonicalJson(event as never)}\n`,
        {
          encoding: 'utf8',
          mode: 0o600,
        },
      )
      chmodSync(this.paths.eventHistory, 0o600)
    }
  }

  private reserveSequence(): number {
    const current = readSequenceState(this.paths.sequenceState)
    if (this.hostEpoch < current.lastHostEpoch) {
      throw new CompanySequenceStoreError(
        'Host epoch is older than the authoritative sequence state',
      )
    }
    const next = current.lastSequence + 1
    this.writeSequenceState({
      schemaVersion: 1,
      lastSequence: next,
      lastHostEpoch: this.hostEpoch,
      sourceIntents: current.sourceIntents,
    })
    return next
  }

  private writeSequenceState(state: SequenceState): void {
    const temporary = `${this.paths.sequenceState}.${process.pid}.${state.lastSequence}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      })
      renameSync(temporary, this.paths.sequenceState)
      chmodSync(this.paths.sequenceState, 0o600)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
}
