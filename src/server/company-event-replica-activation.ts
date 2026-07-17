import { randomUUID } from 'node:crypto'
import {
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
import { readAllCompanyEvents } from './company-board-store'
import {
  readCompanyEventReplicaBundle,
} from './company-event-replica-bundle'
import { planCompanyEventReplication } from './company-event-replication'
import { assertNoCompanyEventWriterCommitJournal } from './company-event-writer-commit'
import {
  readCompanyEventSequenceState,
  validateCompanyEventSequenceState,
} from './company-event-sequence-state'
import { canonicalJson } from './company-event-spool'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'
import type { CompanyHostControlStore } from './company-host-control-store'
import type { CompanyEventSequenceState } from './company-event-sequence-state'
import type { HostReplicaCheckpoint } from '../lib/company-host-failback'

export class CompanyEventReplicaActivationError extends Error {}

export type CompanyEventReplicaActivationFileOps = {
  writeFile: typeof writeFileSync
  chmod: typeof chmodSync
  rename: typeof renameSync
}

const DEFAULT_FILE_OPS: CompanyEventReplicaActivationFileOps = {
  writeFile: writeFileSync,
  chmod: chmodSync,
  rename: renameSync,
}

const JOURNAL_KEYS = [
  'createdAt',
  'expectedMiniEpoch',
  'schemaVersion',
  'targetEvents',
  'targetSequenceState',
]

export type CompanyEventReplicaActivationJournal = {
  schemaVersion: 1
  createdAt: string
  expectedMiniEpoch: number
  targetEvents: Array<CompanyEventEnvelopeV1>
  targetSequenceState: CompanyEventSequenceState
}

function exactKeys(input: Record<string, unknown>, expected: Array<string>) {
  const keys = Object.keys(input).sort()
  return keys.length === expected.length && keys.every((key, index) => key === expected[index])
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
}

export function companyEventReplicaActivationJournalPath(
  sequenceStatePath: string,
): string {
  return `${sequenceStatePath}.replica-activation.json`
}

export function assertNoCompanyEventReplicaActivationJournal(
  sequenceStatePath: string,
): void {
  if (existsSync(companyEventReplicaActivationJournalPath(sequenceStatePath))) {
    throw new CompanyEventReplicaActivationError(
      'Unfinished replica activation journal fences the live writer',
    )
  }
}

function validateHistorySequence(
  events: Array<CompanyEventEnvelopeV1>,
  sequence: CompanyEventSequenceState,
): void {
  const last = events.at(-1)
  if (
    sequence.lastSequence !== (last?.sequence ?? 0) ||
    sequence.lastHostEpoch !== (last?.hostEpoch ?? 0)
  ) {
    throw new CompanyEventReplicaActivationError(
      'Sequence state does not match event history',
    )
  }
  const eventById = new Map(events.map((event) => [event.eventId, event]))
  for (const record of Object.values(sequence.sourceIntents)) {
    const event = eventById.get(record.event.eventId)
    if (
      !event ||
      event.sequence !== record.event.sequence ||
      event.checksum !== record.event.checksum
    ) {
      throw new CompanyEventReplicaActivationError(
        'Source intent event is missing or divergent from event history',
      )
    }
  }
}

function validateJournal(input: unknown): CompanyEventReplicaActivationJournal {
  if (!isRecord(input) || !exactKeys(input, JOURNAL_KEYS)) {
    throw new CompanyEventReplicaActivationError('Invalid replica activation journal')
  }
  if (
    input.schemaVersion !== 1 ||
    typeof input.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(input.createdAt)) ||
    !Number.isSafeInteger(input.expectedMiniEpoch) ||
    (input.expectedMiniEpoch as number) < 1 ||
    !Array.isArray(input.targetEvents)
  ) {
    throw new CompanyEventReplicaActivationError('Invalid replica activation journal')
  }
  const sequence = validateCompanyEventSequenceState(input.targetSequenceState)
  planCompanyEventReplication(
    input.targetEvents,
    input.targetEvents,
    input.createdAt,
  )
  const targetEvents = structuredClone(
    input.targetEvents as Array<CompanyEventEnvelopeV1>,
  )
  validateHistorySequence(targetEvents, sequence)
  return {
    schemaVersion: 1,
    createdAt: input.createdAt,
    expectedMiniEpoch: input.expectedMiniEpoch as number,
    targetEvents,
    targetSequenceState: sequence,
  }
}

function readJournal(path: string): CompanyEventReplicaActivationJournal | null {
  if (!existsSync(path)) return null
  try {
    return validateJournal(JSON.parse(readFileSync(path, 'utf8')))
  } catch (error) {
    if (error instanceof CompanyEventReplicaActivationError) throw error
    throw new CompanyEventReplicaActivationError(
      `Unable to read replica activation journal: ${String(error)}`,
    )
  }
}

function atomicWrite(
  path: string,
  content: string,
  fileOps: CompanyEventReplicaActivationFileOps,
): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    fileOps.writeFile(temporary, content, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
    fileOps.chmod(temporary, 0o600)
    fileOps.rename(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function historyText(events: Array<CompanyEventEnvelopeV1>): string {
  return events.length === 0
    ? ''
    : `${events.map((event) => canonicalJson(event as never)).join('\n')}\n`
}

function sequenceText(sequence: CompanyEventSequenceState): string {
  return `${JSON.stringify(sequence, null, 2)}\n`
}

function validateCurrentSourceIntentSubset(
  current: CompanyEventSequenceState,
  target: CompanyEventSequenceState,
): void {
  for (const [intentId, record] of Object.entries(current.sourceIntents)) {
    if (!Object.hasOwn(target.sourceIntents, intentId)) {
      throw new CompanyEventReplicaActivationError(
        'Current source intent state is not an authoritative subset',
      )
    }
    const authoritative = target.sourceIntents[intentId]
    if (
      authoritative.checksum !== record.checksum ||
      authoritative.event.checksum !== record.event.checksum
    ) {
      throw new CompanyEventReplicaActivationError(
        'Current source intent state is not an authoritative subset',
      )
    }
  }
}

export function activateCompanyEventReplicaBundle(
  workspaceStateDir: string,
  bundlePath: string,
  authoritativeSequenceInput: unknown,
  hostStore: CompanyHostControlStore,
  expectedMiniEpoch: number,
  nowMs: number,
  fileOps: CompanyEventReplicaActivationFileOps = DEFAULT_FILE_OPS,
): HostReplicaCheckpoint {
  const paths = getCompanyBoardPaths(workspaceStateDir)
  const journalPath = companyEventReplicaActivationJournalPath(paths.sequenceState)
  const sequenceLockPath = `${paths.sequenceState}.lock`
  const observedAt = new Date(nowMs).toISOString()

  return hostStore.withStandbyActivation(expectedMiniEpoch, nowMs, () => {
    mkdirSync(dirname(paths.sequenceState), { recursive: true, mode: 0o700 })
    try {
      mkdirSync(sequenceLockPath, { mode: 0o700 })
    } catch {
      throw new CompanyEventReplicaActivationError(
        'Company event sequence writer is already active',
      )
    }
    try {
      assertNoCompanyEventWriterCommitJournal(paths.sequenceState)
      const unfinished = readJournal(journalPath)
      if (unfinished) {
        if (unfinished.expectedMiniEpoch !== expectedMiniEpoch) {
          throw new CompanyEventReplicaActivationError(
            'Activation journal belongs to a different Mini epoch',
          )
        }
        atomicWrite(
          paths.eventHistory,
          historyText(unfinished.targetEvents),
          fileOps,
        )
        atomicWrite(
          paths.sequenceState,
          sequenceText(unfinished.targetSequenceState),
          fileOps,
        )
        rmSync(journalPath, { force: true })
      }

      const bundle = readCompanyEventReplicaBundle(bundlePath)
      if (!bundle) {
        throw new CompanyEventReplicaActivationError(
          'Standby replica bundle is unavailable',
        )
      }
      const targetSequence = validateCompanyEventSequenceState(
        authoritativeSequenceInput,
      )
      validateHistorySequence(bundle.events, targetSequence)

      const currentEvents = readAllCompanyEvents(workspaceStateDir)
      const currentSequence = readCompanyEventSequenceState(paths.sequenceState)
      validateHistorySequence(currentEvents, currentSequence)
      validateCurrentSourceIntentSubset(currentSequence, targetSequence)
      planCompanyEventReplication(bundle.events, currentEvents, observedAt)

      const journal: CompanyEventReplicaActivationJournal = {
        schemaVersion: 1,
        createdAt: observedAt,
        expectedMiniEpoch,
        targetEvents: structuredClone(bundle.events),
        targetSequenceState: structuredClone(targetSequence),
      }
      atomicWrite(journalPath, `${JSON.stringify(journal, null, 2)}\n`, fileOps)
      atomicWrite(paths.eventHistory, historyText(journal.targetEvents), fileOps)
      atomicWrite(
        paths.sequenceState,
        sequenceText(journal.targetSequenceState),
        fileOps,
      )
      rmSync(journalPath, { force: true })
      return structuredClone(bundle.replicaCheckpoint)
    } finally {
      rmSync(sequenceLockPath, { recursive: true, force: true })
    }
  })
}
