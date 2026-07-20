import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import { canonicalJson } from './company-event-spool'
import {
  readCompanyProductionSchedulerPrivateFile,
  readCompanyProductionSchedulerPrivateFileSnapshot,
} from './company-production-scheduler-store'
import type { JsonValue } from '../lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/

export class CompanyProductionSchedulerCandidateArchiveError extends Error {}

export type CompanyProductionSchedulerCandidateArchiveRecordV1 = {
  schemaVersion: 1
  slotGeneration: number
  activationId: string
  operationId: string
  candidateDigest: string
  candidateFileDigest: string
  receiptDigest: string
  completedAt: string
  archivedAt: string
  retiredCandidatePath: string
}

type OccupiedSlotV1 = {
  schemaVersion: 1
  operationId: string
  candidateFileDigest: string
  registeredAt: string
}

type CompanyProductionSchedulerCandidateArchiveV1 = {
  schemaVersion: 1
  slotGeneration: number
  slotStatus: 'empty' | 'occupied'
  current: OccupiedSlotV1 | null
  records: Array<CompanyProductionSchedulerCandidateArchiveRecordV1>
}

export type CompanyProductionSchedulerCandidateArchiveOptions = {
  faultBeforeCandidateRetire?: (candidatePath: string) => void
  faultAfterCandidateRetire?: (retiredCandidatePath: string) => void
  authorizeBeforeCandidateRetire?: () => void
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exact(value: Record<string, unknown>, keys: ReadonlyArray<string>): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function canonicalTime(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new CompanyProductionSchedulerCandidateArchiveError(`${name} is invalid`)
  const milliseconds = Date.parse(value)
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) throw new CompanyProductionSchedulerCandidateArchiveError(`${name} is invalid`)
  return value
}

function directRootFile(path: string, trustedRoot: string, name: string): void {
  if (!isAbsolute(path) || resolve(path) !== path || dirname(path) !== trustedRoot) throw new CompanyProductionSchedulerCandidateArchiveError(`${name} must be a direct trusted-root file`)
}

function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (record(error) && error.code === 'ENOENT') return false
    throw error
  }
}

function retiredCandidatePath(archivePath: string, trustedRoot: string, generation: number): string {
  const path = join(trustedRoot, `${archivePath.slice(archivePath.lastIndexOf('/') + 1)}.g${generation}.candidate`)
  directRootFile(path, trustedRoot, 'retired candidate path')
  return path
}

function validateOccupiedSlot(input: unknown): OccupiedSlotV1 {
  if (!record(input) || !exact(input, ['schemaVersion', 'operationId', 'candidateFileDigest', 'registeredAt']) || input.schemaVersion !== 1 || typeof input.operationId !== 'string' || !IDENTIFIER.test(input.operationId) || typeof input.candidateFileDigest !== 'string' || !SHA256.test(input.candidateFileDigest)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate slot is invalid')
  return { schemaVersion: 1, operationId: input.operationId, candidateFileDigest: input.candidateFileDigest, registeredAt: canonicalTime(input.registeredAt, 'registeredAt') }
}

function validateArchive(input: unknown, archivePath: string, trustedRoot: string): CompanyProductionSchedulerCandidateArchiveV1 {
  if (!record(input) || !exact(input, ['schemaVersion', 'slotGeneration', 'slotStatus', 'current', 'records']) || input.schemaVersion !== 1 || !Number.isSafeInteger(input.slotGeneration) || (input.slotGeneration as number) < 0 || (input.slotStatus !== 'empty' && input.slotStatus !== 'occupied') || !Array.isArray(input.records) || input.records.length > 100) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive is invalid')
  const slotGeneration = input.slotGeneration as number
  const current = input.current === null ? null : validateOccupiedSlot(input.current)
  if ((input.slotStatus === 'empty') !== (current === null)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate slot status is invalid')
  if (current !== null && slotGeneration < 1) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate slot generation is invalid')
  const operationIds = new Set<string>()
  const records = input.records.map((item) => {
    if (!record(item) || !exact(item, ['schemaVersion', 'slotGeneration', 'activationId', 'operationId', 'candidateDigest', 'candidateFileDigest', 'receiptDigest', 'completedAt', 'archivedAt', 'retiredCandidatePath']) || item.schemaVersion !== 1 || !Number.isSafeInteger(item.slotGeneration) || (item.slotGeneration as number) < 1 || typeof item.activationId !== 'string' || !IDENTIFIER.test(item.activationId) || typeof item.operationId !== 'string' || !IDENTIFIER.test(item.operationId) || typeof item.candidateDigest !== 'string' || !SHA256.test(item.candidateDigest) || typeof item.candidateFileDigest !== 'string' || !SHA256.test(item.candidateFileDigest) || typeof item.receiptDigest !== 'string' || !SHA256.test(item.receiptDigest) || typeof item.retiredCandidatePath !== 'string' || operationIds.has(item.operationId)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive record is invalid')
    const generation = item.slotGeneration as number
    if (item.retiredCandidatePath !== retiredCandidatePath(archivePath, trustedRoot, generation)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler retired candidate binding is invalid')
    const completedAt = canonicalTime(item.completedAt, 'completedAt')
    const archivedAt = canonicalTime(item.archivedAt, 'archivedAt')
    if (Date.parse(archivedAt) < Date.parse(completedAt)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive precedes completion')
    operationIds.add(item.operationId)
    return { ...item, slotGeneration: generation, completedAt, archivedAt } as CompanyProductionSchedulerCandidateArchiveRecordV1
  })
  if (records.some((item) => item.slotGeneration > slotGeneration)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler archive record exceeds slot generation')
  if (input.slotStatus === 'empty' && slotGeneration > 0 && records.at(-1)?.slotGeneration !== slotGeneration) throw new CompanyProductionSchedulerCandidateArchiveError('Empty scheduler slot is not bound to its terminal generation')
  return { schemaVersion: 1, slotGeneration, slotStatus: input.slotStatus, current, records }
}

function emptyArchive(): CompanyProductionSchedulerCandidateArchiveV1 {
  return { schemaVersion: 1, slotGeneration: 0, slotStatus: 'empty', current: null, records: [] }
}

function readArchive(path: string, trustedRoot: string): CompanyProductionSchedulerCandidateArchiveV1 {
  const bytes = readCompanyProductionSchedulerPrivateFile(path, trustedRoot, 128 * 1024)
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString('utf8')) } catch { throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive is malformed') }
  const archive = validateArchive(parsed, path, trustedRoot)
  if (`${canonicalJson(archive as unknown as JsonValue)}\n` !== bytes.toString('utf8')) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive is not canonical')
  return archive
}

function fsyncDirectory(path: string): void {
  const descriptor = openSync(path, 'r')
  try { fsyncSync(descriptor) } finally { closeSync(descriptor) }
}

function persistArchive(path: string, trustedRoot: string, archive: CompanyProductionSchedulerCandidateArchiveV1): void {
  directRootFile(path, trustedRoot, 'archivePath')
  const valid = validateArchive(archive, path, trustedRoot)
  const temporary = `${path}.${randomUUID()}.tmp`
  let temporaryExists = false
  try {
    const descriptor = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600)
    temporaryExists = true
    try { writeFileSync(descriptor, `${canonicalJson(valid as unknown as JsonValue)}\n`); fsyncSync(descriptor) } finally { closeSync(descriptor) }
    renameSync(temporary, path)
    temporaryExists = false
    fsyncDirectory(trustedRoot)
    readArchive(path, trustedRoot)
  } catch (error) {
    if (temporaryExists) {
      try { unlinkSync(temporary); fsyncDirectory(trustedRoot) } catch { throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive cleanup failed; operator recovery is required') }
    }
    throw error
  }
}

function withArchiveLock<T>(archivePath: string, trustedRoot: string, now: string, operation: () => T): T {
  const lockPath = `${archivePath}.lock`
  directRootFile(lockPath, trustedRoot, 'archive lock')
  try { mkdirSync(lockPath, { mode: 0o700 }); fsyncDirectory(trustedRoot) } catch { throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive is busy') }
  const ownerPath = `${lockPath}/owner.json`
  let ownerCreated = false
  let result: T | undefined
  let operationError: unknown
  try {
    const descriptor = openSync(ownerPath, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600)
    try { writeFileSync(descriptor, `${canonicalJson({ schemaVersion: 1, pid: process.pid, createdAt: now } as JsonValue)}\n`); fsyncSync(descriptor) } finally { closeSync(descriptor) }
    ownerCreated = true
    fsyncDirectory(lockPath)
    result = operation()
  } catch (error) { operationError = error }
  try {
    if (ownerCreated) { unlinkSync(ownerPath); fsyncDirectory(lockPath) }
    rmdirSync(lockPath)
    fsyncDirectory(trustedRoot)
  } catch { throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive lock cleanup failed; operator recovery is required') }
  if (operationError !== undefined) throw operationError
  return result as T
}

function candidateDigestAtPath(path: string, trustedRoot: string): string {
  return createCompanyProductionSchedulerCandidateFileDigest(readCompanyProductionSchedulerPrivateFile(path, trustedRoot, 64 * 1024))
}

export function createCompanyProductionSchedulerCandidateFileDigest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function registerCompanyProductionSchedulerCandidate(input: { candidatePath: string; archivePath: string; trustedRoot: string; operationId: string; candidateFileDigest: string; now: string }): { slotGeneration: number; replay: boolean } {
  directRootFile(input.candidatePath, input.trustedRoot, 'candidatePath')
  directRootFile(input.archivePath, input.trustedRoot, 'archivePath')
  if (!IDENTIFIER.test(input.operationId) || !SHA256.test(input.candidateFileDigest)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate registration is invalid')
  canonicalTime(input.now, 'registeredAt')
  return withArchiveLock(input.archivePath, input.trustedRoot, input.now, () => {
    if (!pathEntryExists(input.candidatePath) || candidateDigestAtPath(input.candidatePath, input.trustedRoot) !== input.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate changed before registration')
    const archive = pathEntryExists(input.archivePath) ? readArchive(input.archivePath, input.trustedRoot) : emptyArchive()
    if (archive.slotStatus === 'occupied') {
      if (archive.current?.operationId !== input.operationId || archive.current.candidateFileDigest !== input.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate slot is already occupied by different work')
      return { slotGeneration: archive.slotGeneration, replay: true }
    }
    const next = archive.slotGeneration + 1
    persistArchive(input.archivePath, input.trustedRoot, { ...archive, slotGeneration: next, slotStatus: 'occupied', current: { schemaVersion: 1, operationId: input.operationId, candidateFileDigest: input.candidateFileDigest, registeredAt: input.now } })
    return { slotGeneration: next, replay: false }
  })
}

export function recoverCompanyProductionSchedulerCandidateTransition(input: { candidatePath: string; archivePath: string; trustedRoot: string; now: string }): boolean {
  directRootFile(input.candidatePath, input.trustedRoot, 'candidatePath')
  directRootFile(input.archivePath, input.trustedRoot, 'archivePath')
  canonicalTime(input.now, 'recovery time')
  if (!pathEntryExists(input.archivePath)) return false
  return withArchiveLock(input.archivePath, input.trustedRoot, input.now, () => {
    const archive = readArchive(input.archivePath, input.trustedRoot)
    if (archive.slotStatus !== 'occupied' || pathEntryExists(input.candidatePath)) return false
    const retired = retiredCandidatePath(input.archivePath, input.trustedRoot, archive.slotGeneration)
    if (!pathEntryExists(retired) || candidateDigestAtPath(retired, input.trustedRoot) !== archive.current?.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate transition cannot be recovered')
    renameSync(retired, input.candidatePath)
    fsyncDirectory(input.trustedRoot)
    if (candidateDigestAtPath(input.candidatePath, input.trustedRoot) !== archive.current.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate transition recovery is unstable')
    return true
  })
}

export function isCompanyProductionSchedulerCandidateSlotEmpty(input: { candidatePath: string; archivePath: string; trustedRoot: string }): boolean {
  directRootFile(input.candidatePath, input.trustedRoot, 'candidatePath')
  directRootFile(input.archivePath, input.trustedRoot, 'archivePath')
  if (pathEntryExists(input.candidatePath)) return false
  if (!pathEntryExists(input.archivePath)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate slot is missing without durable slot state')
  const archive = readArchive(input.archivePath, input.trustedRoot)
  if (archive.slotStatus !== 'empty') throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler occupied candidate slot is unexpectedly missing')
  const terminal = archive.records.at(-1)
  if (!terminal || terminal.slotGeneration !== archive.slotGeneration || !pathEntryExists(terminal.retiredCandidatePath) || candidateDigestAtPath(terminal.retiredCandidatePath, input.trustedRoot) !== terminal.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler empty slot evidence is unavailable')
  return true
}

export function archiveCompanyProductionSchedulerCandidate(input: {
  candidatePath: string
  archivePath: string
  trustedRoot: string
  record: Omit<CompanyProductionSchedulerCandidateArchiveRecordV1, 'slotGeneration' | 'retiredCandidatePath'>
}, options: CompanyProductionSchedulerCandidateArchiveOptions = {}): { archived: true; replay: boolean; retiredCandidatePath: string } {
  directRootFile(input.candidatePath, input.trustedRoot, 'candidatePath')
  directRootFile(input.archivePath, input.trustedRoot, 'archivePath')
  canonicalTime(input.record.archivedAt, 'archivedAt')
  return withArchiveLock(input.archivePath, input.trustedRoot, input.record.archivedAt, () => {
    if (!pathEntryExists(input.archivePath)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate slot was not registered')
    const archive = readArchive(input.archivePath, input.trustedRoot)
    const existing = archive.records.find((item) => item.operationId === input.record.operationId)
    if (existing) {
      const expectedIdentity = { ...input.record, slotGeneration: existing.slotGeneration, retiredCandidatePath: existing.retiredCandidatePath }
      const { archivedAt: existingArchivedAt, ...existingStable } = existing
      const { archivedAt: expectedArchivedAt, ...expectedStable } = expectedIdentity
      void existingArchivedAt
      void expectedArchivedAt
      if (canonicalJson(existingStable as unknown as JsonValue) !== canonicalJson(expectedStable as unknown as JsonValue) || !pathEntryExists(existing.retiredCandidatePath) || candidateDigestAtPath(existing.retiredCandidatePath, input.trustedRoot) !== existing.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate archive conflicts with durable history')
      return { archived: true, replay: true, retiredCandidatePath: existing.retiredCandidatePath }
    }
    if (archive.slotStatus !== 'occupied' || archive.current?.operationId !== input.record.operationId || archive.current.candidateFileDigest !== input.record.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate slot binding is invalid')
    const retired = retiredCandidatePath(input.archivePath, input.trustedRoot, archive.slotGeneration)
    if (pathEntryExists(retired)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler retired candidate path already exists')
    if (!pathEntryExists(input.candidatePath)) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate changed before archival')
    const candidateSnapshot = readCompanyProductionSchedulerPrivateFileSnapshot(input.candidatePath, input.trustedRoot, 64 * 1024)
    if (createCompanyProductionSchedulerCandidateFileDigest(candidateSnapshot.bytes) !== input.record.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate changed before archival')
    options.authorizeBeforeCandidateRetire?.()
    options.faultBeforeCandidateRetire?.(input.candidatePath)
    const namedBeforeRetire = lstatSync(input.candidatePath)
    if (namedBeforeRetire.isSymbolicLink() || namedBeforeRetire.dev !== candidateSnapshot.device || namedBeforeRetire.ino !== candidateSnapshot.inode) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate identity changed before archival')
    renameSync(input.candidatePath, retired)
    fsyncDirectory(input.trustedRoot)
    const namedAfterRetire = lstatSync(retired)
    if (namedAfterRetire.isSymbolicLink() || namedAfterRetire.dev !== candidateSnapshot.device || namedAfterRetire.ino !== candidateSnapshot.inode) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate identity changed during archival')
    options.faultAfterCandidateRetire?.(retired)
    if (candidateDigestAtPath(retired, input.trustedRoot) !== input.record.candidateFileDigest) throw new CompanyProductionSchedulerCandidateArchiveError('Scheduler candidate changed during archival')
    options.authorizeBeforeCandidateRetire?.()
    const terminal: CompanyProductionSchedulerCandidateArchiveRecordV1 = { ...input.record, slotGeneration: archive.slotGeneration, retiredCandidatePath: retired }
    persistArchive(input.archivePath, input.trustedRoot, { ...archive, slotStatus: 'empty', current: null, records: [...archive.records, terminal] })
    return { archived: true, replay: false, retiredCandidatePath: retired }
  })
}
