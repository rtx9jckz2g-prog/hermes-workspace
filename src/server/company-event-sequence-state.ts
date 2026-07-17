import { existsSync, readFileSync } from 'node:fs'
import { validateCompanyEvent } from './company-event-spool'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/
const CHECKSUM = /^[a-f0-9]{64}$/
const EXACT_STATE_KEYS = [
  'lastHostEpoch',
  'lastSequence',
  'schemaVersion',
  'sourceIntents',
]
const LEGACY_STATE_KEYS = ['lastHostEpoch', 'lastSequence', 'schemaVersion']
const EXACT_INTENT_KEYS = ['checksum', 'event']

export type CompanySourceIntentRecord = {
  checksum: string
  event: CompanyEventEnvelopeV1
}

export type CompanyEventSequenceState = {
  schemaVersion: 1
  lastSequence: number
  lastHostEpoch: number
  /** Authoritative source identity, persisted before projection or ACK. */
  sourceIntents: Record<string, CompanySourceIntentRecord>
}

export class CompanySequenceStateValidationError extends Error {}

function exactKeys(input: Record<string, unknown>, expected: Array<string>): boolean {
  const keys = Object.keys(input).sort()
  return keys.length === expected.length && keys.every((key, index) => key === expected[index])
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
}

export function validateCompanyEventSequenceState(
  input: unknown,
): CompanyEventSequenceState {
  if (
    !isRecord(input) ||
    (!exactKeys(input, EXACT_STATE_KEYS) &&
      !exactKeys(input, LEGACY_STATE_KEYS))
  ) {
    throw new CompanySequenceStateValidationError(
      'Invalid Company event sequence state',
    )
  }
  if (
    input.schemaVersion !== 1 ||
    !Number.isSafeInteger(input.lastSequence) ||
    (input.lastSequence as number) < 0 ||
    !Number.isSafeInteger(input.lastHostEpoch) ||
    (input.lastHostEpoch as number) < 0 ||
    (input.sourceIntents !== undefined && !isRecord(input.sourceIntents))
  ) {
    throw new CompanySequenceStateValidationError(
      'Invalid Company event sequence state',
    )
  }

  const sourceIntents: Record<string, CompanySourceIntentRecord> = {}
  for (const [intentId, value] of Object.entries(
    input.sourceIntents ?? {},
  )) {
    if (
      !IDENTIFIER.test(intentId) ||
      !isRecord(value) ||
      !exactKeys(value, EXACT_INTENT_KEYS) ||
      typeof value.checksum !== 'string' ||
      !CHECKSUM.test(value.checksum)
    ) {
      throw new CompanySequenceStateValidationError(
        'Invalid source intent state',
      )
    }
    sourceIntents[intentId] = {
      checksum: value.checksum,
      event: validateCompanyEvent(value.event),
    }
  }

  return {
    schemaVersion: 1,
    lastSequence: input.lastSequence as number,
    lastHostEpoch: input.lastHostEpoch as number,
    sourceIntents,
  }
}

export function readCompanyEventSequenceState(
  path: string,
): CompanyEventSequenceState {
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
    throw new CompanySequenceStateValidationError(
      `Unable to read Company event sequence: ${String(error)}`,
    )
  }
  return validateCompanyEventSequenceState(parsed)
}
