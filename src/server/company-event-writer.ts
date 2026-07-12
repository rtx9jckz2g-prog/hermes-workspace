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
import { dirname } from 'node:path'
import { getCompanyBoardPaths } from './company-board-paths'
import {
  CompanyEventSpool,
  canonicalJson,
  signCompanyEvent,
} from './company-event-spool'
import type {
  CompanyEventEnvelopeV1,
  CompanyEventPayloadMap,
  CompanyEventType,
  CompanyTeamId,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'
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

type SequenceState = {
  schemaVersion: 1
  lastSequence: number
  lastHostEpoch: number
}

export class CompanySequenceStoreError extends Error {}

function readSequenceState(path: string): SequenceState {
  if (!existsSync(path)) {
    return { schemaVersion: 1, lastSequence: 0, lastHostEpoch: 0 }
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
    (record.lastHostEpoch as number) < 0
  ) {
    throw new CompanySequenceStoreError('Invalid Company event sequence state')
  }
  return parsed as SequenceState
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
          const sequence = this.reserveSequence()
          const unsigned = {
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
          } as UnsignedCompanyEventV1
          const event = signCompanyEvent(unsigned)
          this.spool.enqueue(event)
          appendFileSync(
            this.paths.eventHistory,
            `${canonicalJson(event as never)}\n`,
            { encoding: 'utf8', mode: 0o600 },
          )
          chmodSync(this.paths.eventHistory, 0o600)
          return event
        } finally {
          rmSync(this.sequenceLockPath, { recursive: true, force: true })
        }
      },
    )
  }

  private reserveSequence(): number {
    const current = readSequenceState(this.paths.sequenceState)
    if (this.hostEpoch < current.lastHostEpoch) {
      throw new CompanySequenceStoreError(
        'Host epoch is older than the authoritative sequence state',
      )
    }
    const next = current.lastSequence + 1
    const state: SequenceState = {
      schemaVersion: 1,
      lastSequence: next,
      lastHostEpoch: this.hostEpoch,
    }
    const temporary = `${this.paths.sequenceState}.${process.pid}.${next}.tmp`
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
    return next
  }
}
