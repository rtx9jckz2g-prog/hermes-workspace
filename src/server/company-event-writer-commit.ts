import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import {
  canonicalJson,
  validateCompanyEvent,
} from './company-event-spool'
import {
  readCompanyEventSequenceState,
  validateCompanyEventSequenceState,
} from './company-event-sequence-state'
import type { BoardHostId } from '../lib/company-host-lease'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'
import type { CompanyEventSequenceState } from './company-event-sequence-state'

const CHECKSUM = /^[a-f0-9]{64}$/
const JOURNAL_KEYS = [
  'checksum',
  'createdAt',
  'hostEpoch',
  'hostId',
  'kind',
  'previousEvents',
  'previousHistory',
  'previousState',
  'schemaVersion',
  'targetEvents',
  'targetState',
]
const CHECKPOINT_KEYS = ['lastEventChecksum', 'lastSequence']

export class CompanyEventWriterCommitError extends Error {}

export type CompanyEventWriterCommitFaultStage =
  | 'after-journal'
  | 'after-history'
  | 'after-sequence'

export type CompanyEventWriterCommitJournal = {
  schemaVersion: 1
  kind: 'company-event-writer-commit'
  hostId: BoardHostId
  hostEpoch: number
  createdAt: string
  previousHistory: {
    lastSequence: number
    lastEventChecksum: string | null
  }
  previousEvents: Array<CompanyEventEnvelopeV1>
  previousState: CompanyEventSequenceState
  targetEvents: Array<CompanyEventEnvelopeV1>
  targetState: CompanyEventSequenceState
  checksum: string
}

export type CompanyEventWriterCommitInput = {
  hostId: BoardHostId
  hostEpoch: number
  nowMs: number
  previousEvents: Array<CompanyEventEnvelopeV1>
  previousState: CompanyEventSequenceState
  targetEvents: Array<CompanyEventEnvelopeV1>
  targetState: CompanyEventSequenceState
}

type JournalPayload = Omit<CompanyEventWriterCommitJournal, 'checksum'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  )
}

function checksumPayload(payload: JournalPayload): string {
  return createHash('sha256')
    .update(canonicalJson(payload as never))
    .digest('hex')
}

function checkpoint(events: Array<CompanyEventEnvelopeV1>) {
  const last = events.at(-1)
  return {
    lastSequence: last?.sequence ?? 0,
    lastEventChecksum: last?.checksum ?? null,
  }
}

function sameState(
  left: CompanyEventSequenceState,
  right: CompanyEventSequenceState,
): boolean {
  return canonicalJson(left as never) === canonicalJson(right as never)
}

function sameEvents(
  left: Array<CompanyEventEnvelopeV1>,
  right: Array<CompanyEventEnvelopeV1>,
): boolean {
  return canonicalJson(left as never) === canonicalJson(right as never)
}

function validateHistory(input: unknown): Array<CompanyEventEnvelopeV1> {
  if (!Array.isArray(input)) {
    throw new CompanyEventWriterCommitError('Writer history must be an array')
  }
  const events = input.map((event) => validateCompanyEvent(event))
  const ids = new Set<string>()
  let previousEpoch = 0
  events.forEach((event, index) => {
    if (
      event.sequence !== index + 1 ||
      event.hostEpoch < 1 ||
      event.hostEpoch < previousEpoch ||
      ids.has(event.eventId)
    ) {
      throw new CompanyEventWriterCommitError(
        'Writer history sequence, epoch or identity is invalid',
      )
    }
    previousEpoch = event.hostEpoch
    ids.add(event.eventId)
  })
  return structuredClone(events)
}

export function assertCompanyWriterStateMatchesHistory(
  eventsInput: unknown,
  stateInput: unknown,
): void {
  const events = validateHistory(eventsInput)
  const state = validateCompanyEventSequenceState(stateInput)
  const last = events.at(-1)
  if (
    state.lastSequence !== (last?.sequence ?? 0) ||
    state.lastHostEpoch !== (last?.hostEpoch ?? 0)
  ) {
    throw new CompanyEventWriterCommitError(
      'Writer sequence state does not match event history',
    )
  }
  const eventsById = new Map(events.map((event) => [event.eventId, event]))
  for (const record of Object.values(state.sourceIntents)) {
    const event = eventsById.get(record.event.eventId)
    if (
      !event ||
      event.sequence !== record.event.sequence ||
      event.checksum !== record.event.checksum
    ) {
      throw new CompanyEventWriterCommitError(
        'Writer source-intent state diverges from event history',
      )
    }
  }
}

function assertMonotonicSourceIntents(
  previous: CompanyEventSequenceState,
  target: CompanyEventSequenceState,
): void {
  for (const [intentId, record] of Object.entries(previous.sourceIntents)) {
    const next = target.sourceIntents[intentId]
    if (
      !Object.hasOwn(target.sourceIntents, intentId) ||
      next.checksum !== record.checksum ||
      next.event.eventId !== record.event.eventId ||
      next.event.checksum !== record.event.checksum
    ) {
      throw new CompanyEventWriterCommitError(
        'Writer commit target rewrites source-intent authority',
      )
    }
  }
}

function validateJournal(input: unknown): CompanyEventWriterCommitJournal {
  if (!isRecord(input) || !hasExactKeys(input, JOURNAL_KEYS)) {
    throw new CompanyEventWriterCommitError('Invalid writer commit journal')
  }
  if (
    input.schemaVersion !== 1 ||
    input.kind !== 'company-event-writer-commit' ||
    (input.hostId !== 'mini' && input.hostId !== 'mac-studio') ||
    !Number.isSafeInteger(input.hostEpoch) ||
    (input.hostEpoch as number) < 1 ||
    typeof input.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(input.createdAt)) ||
    typeof input.checksum !== 'string' ||
    !CHECKSUM.test(input.checksum) ||
    !isRecord(input.previousHistory) ||
    !hasExactKeys(input.previousHistory, CHECKPOINT_KEYS) ||
    !Number.isSafeInteger(input.previousHistory.lastSequence) ||
    (input.previousHistory.lastSequence as number) < 0 ||
    (input.previousHistory.lastEventChecksum !== null &&
      (typeof input.previousHistory.lastEventChecksum !== 'string' ||
        !CHECKSUM.test(input.previousHistory.lastEventChecksum)))
  ) {
    throw new CompanyEventWriterCommitError('Invalid writer journal header')
  }
  const previousState = validateCompanyEventSequenceState(input.previousState)
  const targetState = validateCompanyEventSequenceState(input.targetState)
  const previousEvents = validateHistory(input.previousEvents)
  const targetEvents = validateHistory(input.targetEvents)
  const previousHistory = {
    lastSequence: input.previousHistory.lastSequence as number,
    lastEventChecksum: input.previousHistory.lastEventChecksum,
  }
  if (
    previousState.lastSequence !== previousHistory.lastSequence ||
    previousEvents.length !== previousHistory.lastSequence ||
    targetState.lastSequence < previousState.lastSequence ||
    targetState.lastHostEpoch < previousState.lastHostEpoch ||
    (input.hostEpoch as number) !== targetState.lastHostEpoch ||
    previousHistory.lastSequence > targetEvents.length
  ) {
    throw new CompanyEventWriterCommitError(
      'Writer journal sequence metadata is invalid',
    )
  }
  const previousChecksum = previousEvents.at(-1)?.checksum ?? null
  if (
    previousHistory.lastEventChecksum !== previousChecksum ||
    !sameEvents(
      previousEvents,
      targetEvents.slice(0, previousEvents.length),
    )
  ) {
    throw new CompanyEventWriterCommitError(
      'Writer journal previous history checkpoint is invalid',
    )
  }
  assertCompanyWriterStateMatchesHistory(previousEvents, previousState)
  assertCompanyWriterStateMatchesHistory(targetEvents, targetState)
  assertMonotonicSourceIntents(previousState, targetState)
  const payload: JournalPayload = {
    schemaVersion: 1,
    kind: 'company-event-writer-commit',
    hostId: input.hostId,
    hostEpoch: input.hostEpoch as number,
    createdAt: input.createdAt,
    previousHistory,
    previousEvents,
    previousState,
    targetEvents,
    targetState,
  }
  if (checksumPayload(payload) !== input.checksum) {
    throw new CompanyEventWriterCommitError('Writer journal checksum mismatch')
  }
  return structuredClone({ ...payload, checksum: input.checksum })
}

function readHistoryFile(path: string): Array<CompanyEventEnvelopeV1> {
  if (!existsSync(path)) return []
  const content = readFileSync(path, 'utf8').trim()
  if (!content) return []
  try {
    return validateHistory(content.split('\n').map((line) => JSON.parse(line)))
  } catch (error) {
    throw new CompanyEventWriterCommitError(
      `Unable to read writer event history: ${String(error)}`,
    )
  }
}

function fsyncParentDirectory(path: string): void {
  const descriptor = openSync(dirname(path), 'r')
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, content, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
    chmodSync(temporary, 0o600)
    const descriptor = openSync(temporary, 'r')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    renameSync(temporary, path)
    fsyncParentDirectory(path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function writerCommitJournalPath(sequenceStatePath: string): string {
  return `${sequenceStatePath}.writer-commit.json`
}

export function assertNoCompanyEventWriterCommitJournal(
  sequenceStatePath: string,
): void {
  if (existsSync(writerCommitJournalPath(sequenceStatePath))) {
    throw new CompanyEventWriterCommitError(
      'Company event writer commit journal requires recovery',
    )
  }
}

export type CompanyEventWriterCommitRecovery = {
  committedEvents: Array<CompanyEventEnvelopeV1>
}

export class CompanyEventWriterCommitStore {
  private readonly journalPath: string

  constructor(
    private readonly eventHistoryPath: string,
    private readonly sequenceStatePath: string,
    private readonly faultInjector?: (
      stage: CompanyEventWriterCommitFaultStage,
    ) => void,
  ) {
    this.journalPath = writerCommitJournalPath(sequenceStatePath)
  }

  commit(input: CompanyEventWriterCommitInput): void {
    assertNoCompanyEventWriterCommitJournal(this.sequenceStatePath)
    const previousEvents = validateHistory(input.previousEvents)
    const targetEvents = validateHistory(input.targetEvents)
    const previousState = validateCompanyEventSequenceState(input.previousState)
    const targetState = validateCompanyEventSequenceState(input.targetState)
    assertCompanyWriterStateMatchesHistory(previousEvents, previousState)
    assertCompanyWriterStateMatchesHistory(targetEvents, targetState)
    assertMonotonicSourceIntents(previousState, targetState)
    if (
      !sameEvents(
        previousEvents,
        targetEvents.slice(0, previousEvents.length),
      ) ||
      input.hostEpoch !== targetState.lastHostEpoch
    ) {
      throw new CompanyEventWriterCommitError(
        'Writer commit target is not a valid history extension',
      )
    }
    const payload: JournalPayload = {
      schemaVersion: 1,
      kind: 'company-event-writer-commit',
      hostId: input.hostId,
      hostEpoch: input.hostEpoch,
      createdAt: new Date(input.nowMs).toISOString(),
      previousHistory: checkpoint(previousEvents),
      previousEvents,
      previousState,
      targetEvents,
      targetState,
    }
    const journal = { ...payload, checksum: checksumPayload(payload) }
    atomicWrite(this.journalPath, `${JSON.stringify(journal, null, 2)}\n`)
    this.faultInjector?.('after-journal')
    this.writeTargetHistory(targetEvents)
    this.faultInjector?.('after-history')
    this.writeTargetState(targetState)
    this.faultInjector?.('after-sequence')
  }

  recover(
    expectedHostId: BoardHostId,
    expectedHostEpoch: number,
  ): CompanyEventWriterCommitRecovery | null {
    if (!existsSync(this.journalPath)) return null
    let journal: CompanyEventWriterCommitJournal
    try {
      journal = validateJournal(
        JSON.parse(readFileSync(this.journalPath, 'utf8')),
      )
    } catch (error) {
      throw new CompanyEventWriterCommitError(
        `Unable to recover writer commit journal: ${String(error)}`,
      )
    }
    if (
      journal.hostId !== expectedHostId ||
      journal.hostEpoch !== expectedHostEpoch
    ) {
      throw new CompanyEventWriterCommitError(
        'Writer commit journal belongs to a different host authority',
      )
    }
    const currentEvents = readHistoryFile(this.eventHistoryPath)
    const currentState = readCompanyEventSequenceState(this.sequenceStatePath)
    const historyIsPrevious = sameEvents(
      currentEvents,
      journal.previousEvents,
    )
    const historyIsTarget = sameEvents(currentEvents, journal.targetEvents)
    const stateIsPrevious = sameState(currentState, journal.previousState)
    const stateIsTarget = sameState(currentState, journal.targetState)
    if ((!historyIsPrevious && !historyIsTarget) || (!stateIsPrevious && !stateIsTarget)) {
      throw new CompanyEventWriterCommitError(
        'Writer commit recovery found divergent live state',
      )
    }
    if (historyIsPrevious && stateIsTarget) {
      throw new CompanyEventWriterCommitError(
        'Writer sequence state is ahead of event history',
      )
    }
    if (historyIsPrevious) this.writeTargetHistory(journal.targetEvents)
    if (stateIsPrevious) this.writeTargetState(journal.targetState)
    return {
      committedEvents: structuredClone(
        journal.targetEvents.slice(journal.previousEvents.length),
      ),
    }
  }

  complete(): void {
    if (!existsSync(this.journalPath)) {
      throw new CompanyEventWriterCommitError(
        'Writer commit journal is unavailable for completion',
      )
    }
    rmSync(this.journalPath, { force: true })
    fsyncParentDirectory(this.journalPath)
  }

  private writeTargetHistory(events: Array<CompanyEventEnvelopeV1>): void {
    const content = events.length
      ? `${events.map((event) => canonicalJson(event as never)).join('\n')}\n`
      : ''
    atomicWrite(this.eventHistoryPath, content)
  }

  private writeTargetState(state: CompanyEventSequenceState): void {
    atomicWrite(
      this.sequenceStatePath,
      `${JSON.stringify(state, null, 2)}\n`,
    )
  }
}
