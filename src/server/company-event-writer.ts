import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import {
  CompanyDispatchClaimFencedError,
  assertCompanyDispatchFence,
} from '../lib/company-dispatch-lease'
import { getCompanyBoardPaths } from './company-board-paths'
import { readAllCompanyEvents, writeCompanyTasks } from './company-board-store'
import {
  CompanyEventSpool,
  signCompanyEvent,
  validateCompanyEvent,
} from './company-event-spool'
import {
  InvalidCompanyDispatchProjectionError,
  projectCompanyDispatchState,
} from './company-dispatch-projector'
import { projectCompanyDispatchOperationState } from './company-dispatch-operation-projector'
import {
  InvalidCompanyTaskProjectionError,
  projectCompanyTasks,
} from './company-task-projector'
import { CompanyWorkerIntentConflictError } from './company-worker-event-intent'
import { assertNoCompanyEventReplicaActivationJournal } from './company-event-replica-activation'
import {
  CompanyEventWriterCommitStore,
  assertCompanyWriterStateMatchesHistory,
} from './company-event-writer-commit'
import { readCompanyEventSequenceState } from './company-event-sequence-state'
import type { CompanyEventSequenceState } from './company-event-sequence-state'
import type { CompanyEventWriterCommitFaultStage } from './company-event-writer-commit'
import type { FleetNodeId } from '../lib/fleet-types'
import type {
  CompanyEventEnvelopeV1,
  CompanyEventPayloadMap,
  CompanyEventType,
  CompanyTask,
  CompanyTeamId,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'
import type { BoardHostId } from '../lib/company-host-lease'
import type {
  CompanyWorkerIntent,
  CompanyWorkerIntentSpool,
} from './company-worker-event-intent'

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

type SequenceLockOwner = {
  schemaVersion: number
  machineHost: string
  writerHostId: BoardHostId
  pid: number
  hostEpoch: number
  createdAtMs: number
}

const STALE_SEQUENCE_LOCK_MS = 30_000

export class CompanySequenceStoreError extends Error {}
export class InvalidCompanyWorkerIntentAuthorityError extends CompanySequenceStoreError {}

function readWriterSequenceState(path: string): CompanyEventSequenceState {
  try {
    return readCompanyEventSequenceState(path)
  } catch (error) {
    throw new CompanySequenceStoreError(String(error))
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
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
  private readonly commitStore: CompanyEventWriterCommitStore

  constructor(
    private readonly workspaceStateDir: string,
    private readonly hostStore: CompanyHostAuthority,
    private readonly hostId: BoardHostId,
    private readonly hostEpoch: number,
    faultInjector?: (stage: CompanyEventWriterCommitFaultStage) => void,
  ) {
    this.paths = getCompanyBoardPaths(workspaceStateDir)
    this.spool = new CompanyEventSpool(this.paths.eventSpool)
    this.sequenceLockPath = `${this.paths.sequenceState}.lock`
    this.commitStore = new CompanyEventWriterCommitStore(
      this.paths.eventHistory,
      this.paths.sequenceState,
      faultInjector,
    )
  }

  readAuthoritativeHistory(): Array<CompanyEventEnvelopeV1> {
    return readAllCompanyEvents(this.workspaceStateDir)
  }

  append(draft: CompanyEventDraft, nowMs = Date.now()): CompanyEventEnvelopeV1 {
    const event = this.appendPlanned(() => draft, nowMs)
    if (!event) throw new CompanySequenceStoreError('Append planner returned no event')
    return event
  }

  appendPlanned(
    planner: (
      history: ReadonlyArray<CompanyEventEnvelopeV1>,
    ) => CompanyEventDraft | null,
    nowMs = Date.now(),
  ): CompanyEventEnvelopeV1 | null {
    return this.withWriterAuthority(nowMs, () => {
      const history = readAllCompanyEvents(this.workspaceStateDir)
      const state = readWriterSequenceState(this.paths.sequenceState)
      assertCompanyWriterStateMatchesHistory(history, state)
      const draft = planner(structuredClone(history))
      if (draft === null) return null
      if (this.hostEpoch < state.lastHostEpoch) {
        throw new CompanySequenceStoreError(
          'Host epoch is older than the authoritative sequence state',
        )
      }
      const sequence = state.lastSequence + 1
      const event = validateCompanyEvent(
        this.createEvent(draft, nowMs, sequence),
      )
      const targetEvents = this.candidateHistory(history, event)
      projectCompanyTasks(targetEvents)
      projectCompanyDispatchState(targetEvents)
      projectCompanyDispatchOperationState(targetEvents)
      const targetState: CompanyEventSequenceState = {
        schemaVersion: 1,
        lastSequence: sequence,
        lastHostEpoch: this.hostEpoch,
        sourceIntents: state.sourceIntents,
      }
      this.commitStore.commit({
        hostId: this.hostId,
        hostEpoch: this.hostEpoch,
        nowMs,
        previousEvents: history,
        previousState: state,
        targetEvents,
        targetState,
      })
      this.project(event)
      this.commitStore.complete()
      return event
    })
  }

  ingestWorkerIntent<TIntent extends CompanyWorkerIntent>(
    input: unknown,
    intentSpool: CompanyWorkerIntentSpool<TIntent>,
    nowMs = Date.now(),
  ): CompanyEventEnvelopeV1 {
    const intent = intentSpool.validate(input)
    return this.withWriterAuthority(nowMs, () => {
      const history = readAllCompanyEvents(this.workspaceStateDir)
      const state = readWriterSequenceState(this.paths.sequenceState)
      assertCompanyWriterStateMatchesHistory(history, state)
      const { event, nextState } = this.prepareIntent(intent, state, nowMs)
      if (nextState) {
        this.assertIntentDispatchFence(history, intent, nowMs)
      }
      const candidateEvents = this.candidateHistory(history, event)
      projectCompanyDispatchState(history)
      projectCompanyDispatchOperationState(history)
      this.assertIntentAuthority(intent, projectCompanyTasks(history))
      const tasks = projectCompanyTasks(candidateEvents)
      projectCompanyDispatchState(candidateEvents)
      projectCompanyDispatchOperationState(candidateEvents)
      if (nextState) {
        this.commitStore.commit({
          hostId: this.hostId,
          hostEpoch: this.hostEpoch,
          nowMs,
          previousEvents: history,
          previousState: state,
          targetEvents: candidateEvents,
          targetState: nextState,
        })
      }
      this.project(event)
      if (nextState) this.commitStore.complete()
      writeCompanyTasks(this.workspaceStateDir, tasks)
      intentSpool.acknowledge(intent.intentId)
      return event
    })
  }

  ingestPendingWorkerIntents<TIntent extends CompanyWorkerIntent>(
    intentSpool: CompanyWorkerIntentSpool<TIntent>,
    afterCommit: (
      events: Array<CompanyEventEnvelopeV1>,
      tasks: Array<CompanyTask>,
    ) => void,
    nowMs = Date.now(),
  ): Array<CompanyEventEnvelopeV1> {
    return this.withWriterAuthority(nowMs, () => {
      const pendingEntries = intentSpool.pendingEntries()
      const previousHistory = readAllCompanyEvents(this.workspaceStateDir)
      const previousState = readWriterSequenceState(this.paths.sequenceState)
      assertCompanyWriterStateMatchesHistory(previousHistory, previousState)
      let history = previousHistory
      let state = previousState
      const events: Array<CompanyEventEnvelopeV1> = []
      const acceptedIntents: Array<TIntent> = []
      const rejectedIntents: Array<TIntent> = []
      let tasks = projectCompanyTasks(history)
      projectCompanyDispatchState(history)
      projectCompanyDispatchOperationState(history)
      let stateChanged = false

      // Validate and project the whole batch in memory before reserving sequence
      // state or appending history. A permanently invalid intent is quarantined
      // without blocking later valid intents.
      for (const entry of pendingEntries) {
        if (entry.status === 'rejected') {
          intentSpool.rejectPendingFile(entry.fileName)
          continue
        }
        const intent = entry.intent
        try {
          const prepared = this.prepareIntent(intent, state, nowMs)
          if (prepared.nextState) {
            this.assertIntentDispatchFence(history, intent, nowMs)
          }
          this.assertIntentAuthority(intent, tasks)
          const candidateEvents = this.candidateHistory(history, prepared.event)
          const candidateTasks = projectCompanyTasks(candidateEvents)
          projectCompanyDispatchState(candidateEvents)
          projectCompanyDispatchOperationState(candidateEvents)

          if (prepared.nextState) {
            state = prepared.nextState
            stateChanged = true
          }
          history = candidateEvents
          tasks = candidateTasks
          events.push(prepared.event)
          acceptedIntents.push(intent)
        } catch (error) {
          if (
            error instanceof InvalidCompanyTaskProjectionError ||
            error instanceof InvalidCompanyDispatchProjectionError ||
            error instanceof InvalidCompanyWorkerIntentAuthorityError ||
            error instanceof CompanyWorkerIntentConflictError
          ) {
            rejectedIntents.push(intent)
            continue
          }
          throw error
        }
      }

      rejectedIntents.forEach((intent) => intentSpool.reject(intent.intentId))
      if (stateChanged) {
        this.commitStore.commit({
          hostId: this.hostId,
          hostEpoch: this.hostEpoch,
          nowMs,
          previousEvents: previousHistory,
          previousState,
          targetEvents: history,
          targetState: state,
        })
      }
      for (const event of events) this.project(event)
      if (stateChanged) this.commitStore.complete()

      // The callback must durably replace the task snapshot or throw. Pending
      // accepted intents remain replayable until it succeeds; rejected intents
      // are never ACKed or entered into authoritative sequence/history.
      afterCommit(events, tasks)
      acceptedIntents.forEach((intent) =>
        intentSpool.acknowledge(intent.intentId),
      )
      return events
    })
  }

  private prepareIntent(
    intent: CompanyWorkerIntent,
    state: CompanyEventSequenceState,
    nowMs: number,
  ): { event: CompanyEventEnvelopeV1; nextState: CompanyEventSequenceState | null } {
    if (Object.hasOwn(state.sourceIntents, intent.intentId)) {
      const recorded = state.sourceIntents[intent.intentId]
      if (recorded.checksum !== intent.checksum) {
        throw new CompanyWorkerIntentConflictError(
          'Worker intent ID already has different authoritative content',
        )
      }
      return { event: recorded.event, nextState: null }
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
    return {
      event,
      nextState: {
        schemaVersion: 1,
        lastSequence: sequence,
        lastHostEpoch: this.hostEpoch,
        sourceIntents: {
          ...state.sourceIntents,
          [intent.intentId]: { checksum: intent.checksum, event },
        },
      },
    }
  }

  private candidateHistory(
    history: Array<CompanyEventEnvelopeV1>,
    event: CompanyEventEnvelopeV1,
  ): Array<CompanyEventEnvelopeV1> {
    const existing = history.find((item) => item.eventId === event.eventId)
    if (existing) {
      if (existing.checksum !== event.checksum) {
        throw new CompanySequenceStoreError(
          'Authoritative event ID conflicts with event history',
        )
      }
      return history
    }
    return [...history, event]
  }

  private assertIntentDispatchFence(
    history: Array<CompanyEventEnvelopeV1>,
    intent: CompanyWorkerIntent,
    nowMs: number,
  ): void {
    if (intent.eventType === 'worker.heartbeat') return
    if (intent.schemaVersion === 1) {
      if (intent.nodeId !== 'mini') {
        throw new InvalidCompanyWorkerIntentAuthorityError(
          'Remote task mutation requires a claim-bound V2 intent',
        )
      }
      return
    }
    if (
      intent.taskId === null ||
      intent.runId === null ||
      (intent.nodeId !== 'mac-studio' && intent.nodeId !== 'mini')
    ) {
      throw new InvalidCompanyWorkerIntentAuthorityError(
        'Claim-bound V2 intent is missing exact dispatch identity',
      )
    }
    try {
      assertCompanyDispatchFence(
        projectCompanyDispatchState(history),
        {
          taskId: intent.taskId,
          workerId: intent.workerId,
          nodeId: intent.nodeId,
          runId: intent.runId,
          claimId: intent.dispatch.claimId,
          claimEpoch: intent.dispatch.claimEpoch,
        },
        nowMs,
      )
    } catch (error) {
      if (error instanceof CompanyDispatchClaimFencedError) {
        throw new InvalidCompanyWorkerIntentAuthorityError(error.message)
      }
      throw error
    }
  }

  private assertIntentAuthority(
    intent: CompanyWorkerIntent,
    tasks: Array<CompanyTask>,
  ): void {
    const worker = DEFAULT_COMPANY_WORKERS.find(
      (item) => item.id === intent.workerId,
    )
    if (
      !worker ||
      worker.teamId !== intent.teamId ||
      worker.executionNodeId !== intent.nodeId
    ) {
      throw new InvalidCompanyWorkerIntentAuthorityError(
        'Worker intent team or execution node does not match worker authority',
      )
    }
    if (intent.eventType === 'worker.heartbeat') return
    if (intent.eventType === 'task.created') {
      if (worker.role !== 'senior-pm') {
        throw new InvalidCompanyWorkerIntentAuthorityError(
          'Only Senior PM may create local tasks',
        )
      }
      return
    }
    const task = tasks.find((item) => item.id === intent.taskId)
    if (!task) return // The candidate projector emits the canonical missing-task error.
    if (task.teamId !== worker.teamId) {
      throw new InvalidCompanyWorkerIntentAuthorityError(
        'Worker may not mutate another team task',
      )
    }
    if (worker.role === 'developer' && task.assignedWorkerId !== worker.id) {
      throw new InvalidCompanyWorkerIntentAuthorityError(
        'Developer may only mutate a task assigned to that worker',
      )
    }
    if (
      intent.eventType.startsWith('review.') &&
      (intent.payload as { stage?: unknown }).stage === 'mini' &&
      worker.role !== 'senior-pm'
    ) {
      throw new InvalidCompanyWorkerIntentAuthorityError(
        'Mini final review requires Senior PM authority',
      )
    }
    if (worker.role === 'reviewer' && intent.eventType.startsWith('review.')) {
      const requiredCapabilities: Partial<Record<CompanyEventType, string>> = {
        'review.requested': 'review',
        'review.rejected': 'request-rework',
        'review.approved': 'approve-team-review',
      }
      const requiredCapability = requiredCapabilities[intent.eventType]
      if (
        !requiredCapability ||
        !worker.capabilities.includes(requiredCapability)
      ) {
        throw new InvalidCompanyWorkerIntentAuthorityError(
          'Reviewer capability is missing',
        )
      }
    }
  }

  private withWriterAuthority<T>(nowMs: number, operation: () => T): T {
    return this.hostStore.withAuthority(
      this.hostId,
      this.hostEpoch,
      nowMs,
      () => {
        mkdirSync(this.paths.root, { recursive: true, mode: 0o700 })
        this.acquireSequenceLock(nowMs)
        try {
          assertNoCompanyEventReplicaActivationJournal(
            this.paths.sequenceState,
          )
          const recovered = this.commitStore.recover(
            this.hostId,
            this.hostEpoch,
          )
          if (recovered) {
            const recoveredHistory = readAllCompanyEvents(this.workspaceStateDir)
            projectCompanyTasks(recoveredHistory)
            projectCompanyDispatchState(recoveredHistory)
            for (const event of recovered.committedEvents) this.project(event)
            this.commitStore.complete()
          }
          return operation()
        } finally {
          rmSync(this.sequenceLockPath, { recursive: true, force: true })
        }
      },
    )
  }

  private acquireSequenceLock(nowMs: number): void {
    const owner: SequenceLockOwner = {
      schemaVersion: 1,
      machineHost: hostname(),
      writerHostId: this.hostId,
      pid: process.pid,
      hostEpoch: this.hostEpoch,
      createdAtMs: nowMs,
    }
    try {
      mkdirSync(this.sequenceLockPath, { mode: 0o700 })
    } catch {
      if (!this.recoverSequenceLock(nowMs)) {
        throw new CompanySequenceStoreError(
          'Company event sequence writer is already active',
        )
      }
    }
    try {
      writeFileSync(
        join(this.sequenceLockPath, 'owner.json'),
        `${JSON.stringify(owner, null, 2)}\n`,
        { encoding: 'utf8', flag: 'wx', mode: 0o600 },
      )
    } catch (error) {
      rmSync(this.sequenceLockPath, { recursive: true, force: true })
      throw new CompanySequenceStoreError(
        `Unable to record Company sequence lock owner: ${String(error)}`,
      )
    }
  }

  private recoverSequenceLock(nowMs: number): boolean {
    const recoveryPath = `${this.sequenceLockPath}.recovery`
    try {
      mkdirSync(recoveryPath, { mode: 0o700 })
    } catch {
      return false
    }
    try {
      // Re-check while holding the recovery fence. This prevents two stale-lock
      // recoverers from deleting one another's newly acquired writer lock.
      if (!this.canRecoverSequenceLock(nowMs)) return false
      rmSync(this.sequenceLockPath, { recursive: true, force: true })
      try {
        mkdirSync(this.sequenceLockPath, { mode: 0o700 })
      } catch {
        return false
      }
      return true
    } finally {
      rmSync(recoveryPath, { recursive: true, force: true })
    }
  }

  private canRecoverSequenceLock(nowMs: number): boolean {
    let owner: SequenceLockOwner
    try {
      owner = JSON.parse(
        readFileSync(join(this.sequenceLockPath, 'owner.json'), 'utf8'),
      ) as SequenceLockOwner
    } catch {
      try {
        const ownerPath = join(this.sequenceLockPath, 'owner.json')
        const touchedAtMs = Math.max(
          statSync(this.sequenceLockPath).mtimeMs,
          existsSync(ownerPath) ? statSync(ownerPath).mtimeMs : 0,
        )
        return nowMs - touchedAtMs >= STALE_SEQUENCE_LOCK_MS
      } catch {
        return false
      }
    }
    return (
      owner.schemaVersion === 1 &&
      owner.machineHost === hostname() &&
      owner.writerHostId === this.hostId &&
      Number.isSafeInteger(owner.pid) &&
      owner.pid > 0 &&
      Number.isSafeInteger(owner.hostEpoch) &&
      owner.hostEpoch <= this.hostEpoch &&
      Number.isFinite(owner.createdAtMs) &&
      nowMs - owner.createdAtMs >= STALE_SEQUENCE_LOCK_MS &&
      !processIsAlive(owner.pid)
    )
  }

  private draftFromIntent(intent: CompanyWorkerIntent): CompanyEventDraft {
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
    const history = readAllCompanyEvents(this.workspaceStateDir)
    const recorded = history.find((item) => item.eventId === event.eventId)
    if (!recorded || recorded.checksum !== event.checksum) {
      throw new CompanySequenceStoreError(
        'Committed Company event is missing or divergent in history',
      )
    }
    this.spool.enqueue(event)
  }
}
