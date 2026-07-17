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
import {
  CompanyEventReplicationError,
  planCompanyEventReplication,
} from './company-event-replication'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'
import type { HostReplicaCheckpoint } from '../lib/company-host-failback'

export class CompanyEventReplicaBundleError extends Error {}

export type CompanyEventReplicaBundle = {
  schemaVersion: 1
  updatedAt: string
  sequence: {
    lastSequence: number
    lastHostEpoch: number
  }
  sourceCheckpoint: HostReplicaCheckpoint
  replicaCheckpoint: HostReplicaCheckpoint
  events: Array<CompanyEventEnvelopeV1>
}

export type CompanyEventReplicaBundleFileOps = {
  writeFile: typeof writeFileSync
  chmod: typeof chmodSync
  rename: typeof renameSync
}

const DEFAULT_FILE_OPS: CompanyEventReplicaBundleFileOps = {
  writeFile: writeFileSync,
  chmod: chmodSync,
  rename: renameSync,
}

function hasExactKeys(
  record: Record<string, unknown>,
  expected: ReadonlyArray<string>,
): boolean {
  const actual = Object.keys(record).sort()
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === [...expected].sort()[index])
  )
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
}

function sameCheckpoint(
  left: HostReplicaCheckpoint,
  right: HostReplicaCheckpoint,
): boolean {
  const runtimeSchemaVersion = (
    left as unknown as Record<string, unknown>
  ).schemaVersion
  return (
    runtimeSchemaVersion === 1 &&
    left.hostId === right.hostId &&
    left.lastSequence === right.lastSequence &&
    left.lastEventChecksum === right.lastEventChecksum &&
    left.observedAt === right.observedAt
  )
}

function validateBundle(input: unknown): CompanyEventReplicaBundle {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new CompanyEventReplicaBundleError('Replica bundle must be an object')
  }
  const record = input as Record<string, unknown>
  const sequence = record.sequence
  const sourceCheckpoint = record.sourceCheckpoint
  const replicaCheckpoint = record.replicaCheckpoint
  if (
    !hasExactKeys(record, [
      'schemaVersion',
      'updatedAt',
      'sequence',
      'sourceCheckpoint',
      'replicaCheckpoint',
      'events',
    ]) ||
    record.schemaVersion !== 1 ||
    typeof record.updatedAt !== 'string' ||
    !Array.isArray(record.events) ||
    !isRecord(sequence) ||
    !hasExactKeys(sequence, ['lastSequence', 'lastHostEpoch']) ||
    !Number.isSafeInteger(sequence.lastSequence) ||
    (sequence.lastSequence as number) < 0 ||
    !Number.isSafeInteger(sequence.lastHostEpoch) ||
    (sequence.lastHostEpoch as number) < 0 ||
    !isRecord(sourceCheckpoint) ||
    !hasExactKeys(sourceCheckpoint, [
      'schemaVersion',
      'hostId',
      'lastSequence',
      'lastEventChecksum',
      'observedAt',
    ]) ||
    !isRecord(replicaCheckpoint) ||
    !hasExactKeys(replicaCheckpoint, [
      'schemaVersion',
      'hostId',
      'lastSequence',
      'lastEventChecksum',
      'observedAt',
    ])
  ) {
    throw new CompanyEventReplicaBundleError('Invalid replica bundle header')
  }
  const bundle = record as unknown as CompanyEventReplicaBundle

  let converged
  try {
    converged = planCompanyEventReplication(
      bundle.events,
      bundle.events,
      bundle.updatedAt,
    )
  } catch (error) {
    throw new CompanyEventReplicaBundleError(
      `Invalid replica bundle history: ${String(error)}`,
    )
  }
  const last = bundle.events.at(-1)
  if (
    bundle.sequence.lastSequence !== (last?.sequence ?? 0) ||
    bundle.sequence.lastHostEpoch !== (last?.hostEpoch ?? 0) ||
    !sameCheckpoint(bundle.sourceCheckpoint, converged.authoritative) ||
    !sameCheckpoint(bundle.replicaCheckpoint, converged.returning)
  ) {
    throw new CompanyEventReplicaBundleError(
      'Replica bundle sequence or checkpoint does not match history',
    )
  }
  return structuredClone(bundle)
}

export function readCompanyEventReplicaBundle(
  bundlePath: string,
): CompanyEventReplicaBundle | null {
  if (!existsSync(bundlePath)) return null
  try {
    return validateBundle(JSON.parse(readFileSync(bundlePath, 'utf8')))
  } catch (error) {
    if (error instanceof CompanyEventReplicaBundleError) throw error
    throw new CompanyEventReplicaBundleError(
      `Unable to read replica bundle: ${String(error)}`,
    )
  }
}

export function applyCompanyEventReplicaBundle(
  bundlePath: string,
  authoritativeEvents: Array<CompanyEventEnvelopeV1>,
  observedAt: string,
  fileOps: CompanyEventReplicaBundleFileOps = DEFAULT_FILE_OPS,
): CompanyEventReplicaBundle {
  const lockPath = `${bundlePath}.lock`
  mkdirSync(dirname(bundlePath), { recursive: true, mode: 0o700 })
  try {
    mkdirSync(lockPath, { mode: 0o700 })
  } catch {
    throw new CompanyEventReplicaBundleError('Replica bundle is busy')
  }

  const temporaryPath = `${bundlePath}.${randomUUID()}.tmp`
  try {
    const current = readCompanyEventReplicaBundle(bundlePath)
    let planned
    try {
      planned = planCompanyEventReplication(
        authoritativeEvents,
        current?.events ?? [],
        observedAt,
      )
    } catch (error) {
      if (error instanceof CompanyEventReplicationError) {
        throw new CompanyEventReplicaBundleError(
          `Replica bundle cannot converge: ${error.message}`,
        )
      }
      throw error
    }
    const events = [...(current?.events ?? []), ...planned.missingEvents]
    const converged = planCompanyEventReplication(
      authoritativeEvents,
      events,
      observedAt,
    )
    const last = events.at(-1)
    const bundle: CompanyEventReplicaBundle = {
      schemaVersion: 1,
      updatedAt: observedAt,
      sequence: {
        lastSequence: last?.sequence ?? 0,
        lastHostEpoch: last?.hostEpoch ?? 0,
      },
      sourceCheckpoint: converged.authoritative,
      replicaCheckpoint: converged.returning,
      events: structuredClone(events),
    }
    fileOps.writeFile(temporaryPath, `${JSON.stringify(bundle, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
    fileOps.chmod(temporaryPath, 0o600)
    fileOps.rename(temporaryPath, bundlePath)
    return structuredClone(bundle)
  } finally {
    rmSync(temporaryPath, { force: true })
    rmSync(lockPath, { recursive: true, force: true })
  }
}
