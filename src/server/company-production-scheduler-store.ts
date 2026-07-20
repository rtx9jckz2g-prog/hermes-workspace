import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { canonicalJson } from './company-event-spool'
import {
  COMPANY_PRODUCTION_SCHEDULER_LEADER,
  assessCompanyProductionSchedulerPolicy,
  validateCompanyProductionSchedulerActivation,
} from './company-production-scheduler-activation'
import type { CompanyHostControlStore } from './company-host-control-store'
import type {
  CompanyProductionSchedulerActivationV1,
  CompanyProductionSchedulerCandidateV1,
} from './company-production-scheduler-activation'
import type { JsonValue } from '../lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

export class CompanyProductionSchedulerStoreError extends Error {}

export type CompanyProductionSchedulerControlV1 = {
  schemaVersion: 1
  activationId: string
  schedulerEnabled: boolean
  productionExecutionEnabled: boolean
  automaticFailoverEnabled: false
  emergencyStopGeneration: number
  killSwitchPath: string
  signature: string
}

export type CompanyProductionSchedulerStoreOptions = {
  faultBeforeLockCleanup?: (lockPath: string) => void
  faultAfterPrivateFileOpen?: (path: string) => void
}

type CompanyProductionSchedulerReservationV1 = {
  schemaVersion: 1
  operationId: string
  candidateDigest: string
  leaderEpoch: number
  emergencyStopGeneration: number
  reservedAt: string
  status: 'reserved' | 'completed'
  completedAt: string | null
  receiptDigest: string | null
}

type CompanyProductionSchedulerStateV1 = {
  schemaVersion: 1
  activationId: string | null
  reservations: Array<CompanyProductionSchedulerReservationV1>
}

export type CompanyProductionSchedulerReservationResultV1 =
  | {
      schemaVersion: 1
      allowed: false
      reason: string
      schedulerActionAllowed: false
      reconciliationActionAllowed: false
      archiveActionAllowed: false
      automaticFailoverAllowed: false
    }
  | {
      schemaVersion: 1
      allowed: true
      replay: false
      activationId: string
      operationId: string
      reservationDigest: string
      leaderEpoch: number
      reservationStatus: 'reserved'
      schedulerActionAllowed: true
      reconciliationActionAllowed: false
      archiveActionAllowed: false
      automaticFailoverAllowed: false
    }
  | {
      schemaVersion: 1
      allowed: true
      replay: true
      activationId: string
      operationId: string
      reservationDigest: string
      leaderEpoch: number
      reservationStatus: 'reserved' | 'completed'
      schedulerActionAllowed: false
      reconciliationActionAllowed: boolean
      archiveActionAllowed: boolean
      automaticFailoverAllowed: false
    }

const EMPTY_STATE: CompanyProductionSchedulerStateV1 = {
  schemaVersion: 1,
  activationId: null,
  reservations: [],
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exact(value: Record<string, unknown>, keys: ReadonlyArray<string>): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function assertSafeMacAcl(path: string, allowStandardAncestorDeny = false): void {
  if (process.platform !== 'darwin') return
  let output: string
  try {
    output = execFileSync('/bin/ls', ['-ldeb', path], {
      encoding: 'utf8',
      env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' },
      timeout: 1_000,
      maxBuffer: 16 * 1024,
    })
  } catch {
    throw new CompanyProductionSchedulerStoreError('Scheduler ACL inspection failed')
  }
  const lines = output.trimEnd().split('\n')
  const token = lines[0]?.trimStart().split(/\s+/, 1)[0] ?? ''
  const aclEntries = lines.slice(1).filter((line) => /^\s*\d+:/.test(line))
  const onlyStandardAncestorDeny = allowStandardAncestorDeny && aclEntries.length > 0 && aclEntries.every((line) =>
    /^\s*\d+:\s+(?:group:everyone|ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C) deny delete(?: inherited)?\s*$/.test(line),
  )
  if ((token.endsWith('+') || aclEntries.length > 0) && !onlyStandardAncestorDeny) throw new CompanyProductionSchedulerStoreError('Scheduler paths must not carry unsafe macOS ACL entries')
}

function assertTrustedDirectory(path: string): void {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync.native(path) !== path) throw new CompanyProductionSchedulerStoreError('Scheduler directory must be absolute and physical')
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  let current: string = sep
  for (const component of path.split(sep).filter(Boolean)) {
    current = join(current, component)
    const stat = lstatSync(current)
    const isTarget = current === path
    if (!stat.isDirectory() || stat.isSymbolicLink() || (isTarget ? (stat.mode & 0o777) !== 0o700 : (stat.mode & 0o022) !== 0) || (uid !== null && stat.uid !== 0 && stat.uid !== uid)) throw new CompanyProductionSchedulerStoreError('Scheduler directories must be private and owner-controlled')
    assertSafeMacAcl(current, !isTarget)
  }
}

function assertInsideTrustedRoot(path: string, trustedRoot: string): void {
  const suffix = relative(trustedRoot, path)
  if (suffix === '' || suffix.startsWith(`..${sep}`) || suffix === '..' || isAbsolute(suffix)) throw new CompanyProductionSchedulerStoreError('Scheduler control path escapes the trusted root')
  assertTrustedDirectory(trustedRoot)
  if (dirname(path) !== trustedRoot) assertTrustedDirectory(dirname(path))
}

/**
 * Reads one private scheduler authority file through a no-follow descriptor and
 * returns the stable descriptor identity that was also verified against its name.
 */
export function readCompanyProductionSchedulerPrivateFileSnapshot(path: string, trustedRoot: string, maximumBytes = 64 * 1024, afterOpen?: (path: string) => void): { bytes: Buffer; device: number; inode: number } {
  if (!isAbsolute(path) || resolve(path) !== path) throw new CompanyProductionSchedulerStoreError('Scheduler control path must be absolute')
  assertInsideTrustedRoot(path, trustedRoot)
  let descriptor: number
  try { descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW) } catch { throw new CompanyProductionSchedulerStoreError('Scheduler control file is unavailable') }
  try {
    const before = fstatSync(descriptor)
    const uid = typeof process.getuid === 'function' ? process.getuid() : null
    if (!before.isFile() || before.nlink !== 1 || (before.mode & 0o777) !== 0o600 || (uid !== null && before.uid !== uid) || before.size < 1 || before.size > maximumBytes) throw new CompanyProductionSchedulerStoreError('Scheduler control file is not trusted')
    assertSafeMacAcl(path)
    afterOpen?.(path)
    const bytes = readFileSync(descriptor)
    const after = fstatSync(descriptor)
    const named = lstatSync(path)
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || named.isSymbolicLink() || named.dev !== after.dev || named.ino !== after.ino || bytes.length !== after.size) throw new CompanyProductionSchedulerStoreError('Scheduler control file changed during read')
    return { bytes, device: after.dev, inode: after.ino }
  } finally { closeSync(descriptor) }
}

/** Reads one private scheduler authority file through a no-follow descriptor. */
export function readCompanyProductionSchedulerPrivateFile(path: string, trustedRoot: string, maximumBytes = 64 * 1024, afterOpen?: (path: string) => void): Buffer {
  return readCompanyProductionSchedulerPrivateFileSnapshot(path, trustedRoot, maximumBytes, afterOpen).bytes
}

export function createCompanyProductionSchedulerControlSignature(
  control: Omit<CompanyProductionSchedulerControlV1, 'signature'>,
  authorityKey: Buffer,
): string {
  if (authorityKey.length < 32) throw new CompanyProductionSchedulerStoreError('Scheduler activation authority key is too short')
  return createHmac('sha256', authorityKey).update(canonicalJson(control as unknown as JsonValue)).digest('hex')
}

function readCompanyProductionSchedulerControl(path: string, trustedRoot: string, authorityKey: Buffer, afterOpen?: (path: string) => void): CompanyProductionSchedulerControlV1 {
  const bytes = readCompanyProductionSchedulerPrivateFile(path, trustedRoot, 64 * 1024, afterOpen)
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString('utf8')) } catch { throw new CompanyProductionSchedulerStoreError('Scheduler control record is malformed') }
  if (!record(parsed) || !exact(parsed, ['schemaVersion', 'activationId', 'schedulerEnabled', 'productionExecutionEnabled', 'automaticFailoverEnabled', 'emergencyStopGeneration', 'killSwitchPath', 'signature']) || parsed.schemaVersion !== 1 || typeof parsed.activationId !== 'string' || !IDENTIFIER.test(parsed.activationId) || typeof parsed.schedulerEnabled !== 'boolean' || typeof parsed.productionExecutionEnabled !== 'boolean' || parsed.automaticFailoverEnabled !== false || !Number.isSafeInteger(parsed.emergencyStopGeneration) || (parsed.emergencyStopGeneration as number) < 1 || typeof parsed.killSwitchPath !== 'string' || typeof parsed.signature !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.signature)) throw new CompanyProductionSchedulerStoreError('Scheduler control record is invalid')
  if (!isAbsolute(parsed.killSwitchPath) || resolve(parsed.killSwitchPath) !== parsed.killSwitchPath || dirname(parsed.killSwitchPath) !== trustedRoot) throw new CompanyProductionSchedulerStoreError('Scheduler kill switch must be a direct trusted-root file')
  const { signature, ...payload } = parsed as unknown as CompanyProductionSchedulerControlV1
  const expected = createCompanyProductionSchedulerControlSignature(payload, authorityKey)
  if (!timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'))) throw new CompanyProductionSchedulerStoreError('Scheduler control signature is invalid')
  const canonical = `${canonicalJson(parsed as JsonValue)}\n`
  if (Buffer.from(canonical).compare(bytes) !== 0) throw new CompanyProductionSchedulerStoreError('Scheduler control record is not canonical')
  return parsed as unknown as CompanyProductionSchedulerControlV1
}

function canonicalTime(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new CompanyProductionSchedulerStoreError(`${name} is invalid`)
  const milliseconds = Date.parse(value)
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) throw new CompanyProductionSchedulerStoreError(`${name} is invalid`)
  return value
}

function validateState(input: unknown): CompanyProductionSchedulerStateV1 {
  if (!record(input) || !exact(input, ['schemaVersion', 'activationId', 'reservations']) || input.schemaVersion !== 1 || (input.activationId !== null && (typeof input.activationId !== 'string' || !IDENTIFIER.test(input.activationId))) || !Array.isArray(input.reservations) || input.reservations.length > 100) {
    throw new CompanyProductionSchedulerStoreError('Scheduler reservation state is invalid')
  }
  const operationIds = new Set<string>()
  const reservations: Array<CompanyProductionSchedulerReservationV1> = []
  for (const item of input.reservations) {
    const legacy = record(item) && exact(item, ['schemaVersion', 'operationId', 'candidateDigest', 'leaderEpoch', 'emergencyStopGeneration', 'reservedAt', 'status', 'completedAt'])
    const current = record(item) && exact(item, ['schemaVersion', 'operationId', 'candidateDigest', 'leaderEpoch', 'emergencyStopGeneration', 'reservedAt', 'status', 'completedAt', 'receiptDigest'])
    if (!record(item) || (!legacy && !current) || item.schemaVersion !== 1 || typeof item.operationId !== 'string' || !IDENTIFIER.test(item.operationId) || typeof item.candidateDigest !== 'string' || !/^[a-f0-9]{64}$/.test(item.candidateDigest) || !Number.isSafeInteger(item.leaderEpoch) || (item.leaderEpoch as number) < 1 || !Number.isSafeInteger(item.emergencyStopGeneration) || (item.emergencyStopGeneration as number) < 1 || (item.status !== 'reserved' && item.status !== 'completed') || operationIds.has(item.operationId)) {
      throw new CompanyProductionSchedulerStoreError('Scheduler reservation entry is invalid')
    }
    canonicalTime(item.reservedAt, 'reservedAt')
    if (item.status === 'reserved' ? item.completedAt !== null : typeof item.completedAt !== 'string') throw new CompanyProductionSchedulerStoreError('Scheduler reservation completion is invalid')
    if (item.completedAt !== null && Date.parse(canonicalTime(item.completedAt, 'completedAt')) < Date.parse(item.reservedAt as string)) throw new CompanyProductionSchedulerStoreError('Scheduler reservation completion precedes reservation')
    const receiptDigest = legacy ? null : item.receiptDigest
    if (receiptDigest !== null && (typeof receiptDigest !== 'string' || !/^[a-f0-9]{64}$/.test(receiptDigest))) throw new CompanyProductionSchedulerStoreError('Scheduler reservation receipt digest is invalid')
    if (item.status === 'reserved' && receiptDigest !== null) throw new CompanyProductionSchedulerStoreError('Reserved scheduler operation cannot have a receipt digest')
    operationIds.add(item.operationId)
    reservations.push({ ...(item as unknown as CompanyProductionSchedulerReservationV1), receiptDigest })
  }
  return { schemaVersion: 1, activationId: input.activationId, reservations }
}

function denied(reason: string): CompanyProductionSchedulerReservationResultV1 {
  return { schemaVersion: 1, allowed: false, reason, schedulerActionAllowed: false, reconciliationActionAllowed: false, archiveActionAllowed: false, automaticFailoverAllowed: false }
}

function candidateDigest(candidate: CompanyProductionSchedulerCandidateV1): string {
  return createHash('sha256').update(canonicalJson(candidate as unknown as JsonValue)).digest('hex')
}

function reservationDigest(activationId: string, reservation: CompanyProductionSchedulerReservationV1): string {
  return createHash('sha256').update(canonicalJson({ activationId, ...reservation } as unknown as JsonValue)).digest('hex')
}

export class CompanyProductionSchedulerReservationStore {
  private readonly lockPath: string
  private readonly trustedRoot: string

  constructor(
    private readonly statePath: string,
    private readonly controlPath: string,
    private readonly hostControlStore: CompanyHostControlStore,
    private readonly activationAuthorityKey: Buffer,
    private readonly options: CompanyProductionSchedulerStoreOptions = {},
  ) {
    if (!isAbsolute(statePath) || resolve(statePath) !== statePath) throw new CompanyProductionSchedulerStoreError('Scheduler state path must be absolute')
    this.trustedRoot = dirname(statePath)
    assertTrustedDirectory(this.trustedRoot)
    assertInsideTrustedRoot(statePath, this.trustedRoot)
    if (activationAuthorityKey.length < 32) throw new CompanyProductionSchedulerStoreError('Scheduler activation authority key is too short')
    readCompanyProductionSchedulerControl(controlPath, this.trustedRoot, activationAuthorityKey)
    this.lockPath = `${statePath}.lock`
  }

  reserve(input: {
    activation: unknown
    candidate: CompanyProductionSchedulerCandidateV1
    expectedHostEpoch: number
    operationId: string
    now: string
  }): CompanyProductionSchedulerReservationResultV1 {
    if (!IDENTIFIER.test(input.operationId) || !Number.isSafeInteger(input.expectedHostEpoch) || input.expectedHostEpoch < 1) return denied('reservation-identity-invalid')
    let activation: CompanyProductionSchedulerActivationV1
    try { activation = validateCompanyProductionSchedulerActivation(input.activation, this.activationAuthorityKey) }
    catch { return denied('activation-invalid') }
    const nowMs = Date.parse(input.now)
    if (!Number.isFinite(nowMs) || new Date(nowMs).toISOString() !== input.now) return denied('clock-invalid')

    try {
      return this.hostControlStore.withAuthority('mini', input.expectedHostEpoch, nowMs, () => this.withLock(() => {
        const lease = this.hostControlStore.assertAuthority('mini', input.expectedHostEpoch, nowMs)
        const control = readCompanyProductionSchedulerControl(this.controlPath, this.trustedRoot, this.activationAuthorityKey, this.options.faultAfterPrivateFileOpen)
        if (control.activationId !== activation.activationId || control.emergencyStopGeneration !== activation.emergencyStopGeneration) return denied('authoritative-control-mismatch')
        let killSwitchEnabled = false
        try { killSwitchEnabled = readCompanyProductionSchedulerPrivateFile(control.killSwitchPath, this.trustedRoot, 64, this.options.faultAfterPrivateFileOpen).toString('utf8') === 'enabled\n' } catch { return denied('kill-switch-unavailable') }
        let state = this.read()
        if (state.activationId !== null && state.activationId !== activation.activationId && state.reservations.length > 0) return denied('activation-state-conflict')
        if (state.activationId === null) state = { schemaVersion: 1, activationId: activation.activationId, reservations: [] }

        const digest = candidateDigest(input.candidate)
        const existing = state.reservations.find((item) => item.operationId === input.operationId)
        const runningOperations = state.reservations.filter((item) => item.status === 'reserved' && item.operationId !== existing?.operationId).length
        const completedOperations = state.reservations.filter((item) => item.status === 'completed').length
        const assessment = assessCompanyProductionSchedulerPolicy({
          activation,
          authorityKey: this.activationAuthorityKey,
          runtime: {
            schemaVersion: 1,
            schedulerEnabled: control.schedulerEnabled,
            productionExecutionEnabled: control.productionExecutionEnabled,
            automaticFailoverEnabled: false,
            killSwitchEnabled,
            storageHealthy: true,
            emergencyStopGeneration: control.emergencyStopGeneration,
            runningOperations,
            completedOperations,
            leader: {
              schemaVersion: 1,
              leaderId: COMPANY_PRODUCTION_SCHEDULER_LEADER,
              epoch: lease.epoch,
              acquiredAt: lease.issuedAt,
              expiresAt: lease.expiresAt,
            },
          },
          candidate: input.candidate,
          now: input.now,
        })
        if (existing) {
          if (existing.candidateDigest !== digest || existing.leaderEpoch !== input.expectedHostEpoch || existing.emergencyStopGeneration !== activation.emergencyStopGeneration) return denied('reservation-conflict')
          return {
            schemaVersion: 1,
            allowed: true,
            replay: true,
            activationId: activation.activationId,
            operationId: input.operationId,
            reservationDigest: reservationDigest(activation.activationId, existing),
            leaderEpoch: existing.leaderEpoch,
            reservationStatus: existing.status,
            schedulerActionAllowed: false,
            reconciliationActionAllowed: existing.status === 'reserved' && assessment.eligible,
            archiveActionAllowed: existing.status === 'completed' && assessment.eligible,
            automaticFailoverAllowed: false,
          }
        }
        if (assessment.eligible === false) return denied(assessment.reason)

        const reservation: CompanyProductionSchedulerReservationV1 = {
          schemaVersion: 1,
          operationId: input.operationId,
          candidateDigest: digest,
          leaderEpoch: lease.epoch,
          emergencyStopGeneration: activation.emergencyStopGeneration,
          reservedAt: input.now,
          status: 'reserved',
          completedAt: null,
          receiptDigest: null,
        }
        this.persist({ ...state, reservations: [...state.reservations, reservation] })
        return {
          schemaVersion: 1,
          allowed: true,
          replay: false,
          activationId: activation.activationId,
          operationId: input.operationId,
          reservationDigest: reservationDigest(activation.activationId, reservation),
          leaderEpoch: lease.epoch,
          reservationStatus: 'reserved',
          schedulerActionAllowed: true,
          reconciliationActionAllowed: false,
          archiveActionAllowed: false,
          automaticFailoverAllowed: false,
        }
      }, input.now))
    } catch {
      return denied('authoritative-reservation-unavailable')
    }
  }

  withArchiveAuthority<T>(input: {
    activation: unknown
    candidate: CompanyProductionSchedulerCandidateV1
    expectedHostEpoch: number
    operationId: string
    receiptDigest: string
    now: string
  }, action: (revalidate: () => void) => T): T {
    if (!IDENTIFIER.test(input.operationId) || !/^[a-f0-9]{64}$/.test(input.receiptDigest) || !Number.isSafeInteger(input.expectedHostEpoch) || input.expectedHostEpoch < 1) throw new CompanyProductionSchedulerStoreError('Scheduler archive authority input is invalid')
    const activation = validateCompanyProductionSchedulerActivation(input.activation, this.activationAuthorityKey)
    const nowMs = Date.parse(input.now)
    if (!Number.isFinite(nowMs) || new Date(nowMs).toISOString() !== input.now) throw new CompanyProductionSchedulerStoreError('Scheduler archive authority clock is invalid')
    return this.hostControlStore.withAuthority('mini', input.expectedHostEpoch, nowMs, () => this.withLock(() => {
      const revalidate = (): void => {
        const lease = this.hostControlStore.assertAuthority('mini', input.expectedHostEpoch, nowMs)
        const state = this.read()
        const control = readCompanyProductionSchedulerControl(this.controlPath, this.trustedRoot, this.activationAuthorityKey, this.options.faultAfterPrivateFileOpen)
        if (state.activationId !== activation.activationId || control.activationId !== activation.activationId || !control.schedulerEnabled || !control.productionExecutionEnabled || control.emergencyStopGeneration !== activation.emergencyStopGeneration) throw new CompanyProductionSchedulerStoreError('Scheduler archive authority is unavailable')
        let killSwitchEnabled = false
        try { killSwitchEnabled = readCompanyProductionSchedulerPrivateFile(control.killSwitchPath, this.trustedRoot, 64, this.options.faultAfterPrivateFileOpen).toString('utf8') === 'enabled\n' } catch { throw new CompanyProductionSchedulerStoreError('Scheduler archive authority is unavailable') }
        if (!killSwitchEnabled) throw new CompanyProductionSchedulerStoreError('Scheduler archive authority is unavailable')
        const current = state.reservations.find((item) => item.operationId === input.operationId)
        if (!current || current.status !== 'completed' || current.receiptDigest !== input.receiptDigest || current.candidateDigest !== candidateDigest(input.candidate) || current.leaderEpoch !== input.expectedHostEpoch || current.emergencyStopGeneration !== activation.emergencyStopGeneration) throw new CompanyProductionSchedulerStoreError('Scheduler archive authority is fenced')
        const assessment = assessCompanyProductionSchedulerPolicy({
          activation,
          authorityKey: this.activationAuthorityKey,
          runtime: {
            schemaVersion: 1,
            schedulerEnabled: control.schedulerEnabled,
            productionExecutionEnabled: control.productionExecutionEnabled,
            automaticFailoverEnabled: false,
            killSwitchEnabled,
            storageHealthy: true,
            emergencyStopGeneration: control.emergencyStopGeneration,
            runningOperations: state.reservations.filter((item) => item.status === 'reserved').length,
            completedOperations: state.reservations.filter((item) => item.status === 'completed').length,
            leader: { schemaVersion: 1, leaderId: COMPANY_PRODUCTION_SCHEDULER_LEADER, epoch: lease.epoch, acquiredAt: lease.issuedAt, expiresAt: lease.expiresAt },
          },
          candidate: input.candidate,
          now: input.now,
        })
        if (!assessment.eligible) throw new CompanyProductionSchedulerStoreError('Scheduler archive authority is unavailable')
      }
      revalidate()
      return action(revalidate)
    }, input.now))
  }

  complete(input: { operationId: string; expectedHostEpoch: number; emergencyStopGeneration: number; receiptDigest: string; now: string }): void {
    const nowMs = Date.parse(input.now)
    if (!IDENTIFIER.test(input.operationId) || !/^[a-f0-9]{64}$/.test(input.receiptDigest) || !Number.isFinite(nowMs) || new Date(nowMs).toISOString() !== input.now) throw new CompanyProductionSchedulerStoreError('Scheduler completion input is invalid')
    this.hostControlStore.withAuthority('mini', input.expectedHostEpoch, nowMs, () => this.withLock(() => {
      const state = this.read()
      const control = readCompanyProductionSchedulerControl(this.controlPath, this.trustedRoot, this.activationAuthorityKey, this.options.faultAfterPrivateFileOpen)
      if (state.activationId === null || control.activationId !== state.activationId || !control.schedulerEnabled || !control.productionExecutionEnabled || control.emergencyStopGeneration !== input.emergencyStopGeneration) throw new CompanyProductionSchedulerStoreError('Scheduler completion authority is unavailable')
      let killSwitchEnabled = false
      try { killSwitchEnabled = readCompanyProductionSchedulerPrivateFile(control.killSwitchPath, this.trustedRoot, 64, this.options.faultAfterPrivateFileOpen).toString('utf8') === 'enabled\n' } catch { throw new CompanyProductionSchedulerStoreError('Scheduler completion authority is unavailable') }
      if (!killSwitchEnabled) throw new CompanyProductionSchedulerStoreError('Scheduler completion authority is unavailable')
      const index = state.reservations.findIndex((item) => item.operationId === input.operationId)
      if (index < 0) throw new CompanyProductionSchedulerStoreError('Scheduler reservation does not exist')
      const current = state.reservations[index]
      if (current.leaderEpoch !== input.expectedHostEpoch || current.emergencyStopGeneration !== input.emergencyStopGeneration) throw new CompanyProductionSchedulerStoreError('Scheduler completion is fenced')
      if (current.status === 'completed') {
        if (current.receiptDigest !== null && current.receiptDigest !== input.receiptDigest) throw new CompanyProductionSchedulerStoreError('Scheduler completion receipt conflicts with durable state')
        if (current.receiptDigest === null) {
          const reservations = [...state.reservations]
          reservations[index] = { ...current, receiptDigest: input.receiptDigest }
          this.persist({ ...state, reservations })
        }
        return
      }
      const reservations = [...state.reservations]
      reservations[index] = { ...current, status: 'completed', completedAt: input.now, receiptDigest: input.receiptDigest }
      this.persist({ ...state, reservations })
    }, input.now))
  }

  read(): CompanyProductionSchedulerStateV1 {
    if (!existsSync(this.statePath)) return structuredClone(EMPTY_STATE)
    let parsed: unknown
    try { parsed = JSON.parse(readCompanyProductionSchedulerPrivateFile(this.statePath, this.trustedRoot).toString('utf8')) } catch { throw new CompanyProductionSchedulerStoreError('Scheduler state is malformed') }
    return validateState(parsed)
  }

  private withLock<T>(operation: () => T, now: string): T {
    try {
      mkdirSync(this.lockPath, { mode: 0o700 })
      this.fsyncDirectory(dirname(this.lockPath))
    } catch {
      throw new CompanyProductionSchedulerStoreError('Scheduler reservation store is busy')
    }

    const ownerPath = `${this.lockPath}/owner.json`
    let ownerCreated = false
    let result: T | undefined
    let operationError: unknown
    try {
      const descriptor = openSync(ownerPath, 'wx', 0o600)
      try {
        writeFileSync(descriptor, `${canonicalJson({ schemaVersion: 1, pid: process.pid, createdAt: now } as JsonValue)}\n`)
        fsyncSync(descriptor)
      } finally { closeSync(descriptor) }
      ownerCreated = true
      this.fsyncDirectory(this.lockPath)
      result = operation()
    } catch (error) {
      operationError = error
    }

    try {
      if (ownerCreated) {
        unlinkSync(ownerPath)
        this.fsyncDirectory(this.lockPath)
      }
      this.options.faultBeforeLockCleanup?.(this.lockPath)
      rmdirSync(this.lockPath)
      this.fsyncDirectory(dirname(this.lockPath))
    } catch {
      throw new CompanyProductionSchedulerStoreError('Scheduler reservation lock cleanup failed; operator recovery is required')
    }
    if (operationError !== undefined) throw operationError
    return result as T
  }

  private fsyncDirectory(path: string): void {
    const descriptor = openSync(path, 'r')
    try { fsyncSync(descriptor) } finally { closeSync(descriptor) }
  }

  private persist(state: CompanyProductionSchedulerStateV1): void {
    const valid = validateState(state)
    const temporary = `${this.statePath}.${randomUUID()}.tmp`
    const descriptor = openSync(temporary, 'wx', 0o600)
    try { writeFileSync(descriptor, `${canonicalJson(valid as unknown as JsonValue)}\n`); fsyncSync(descriptor) } finally { closeSync(descriptor) }
    renameSync(temporary, this.statePath)
    const parent = openSync(dirname(this.statePath), 'r')
    try { fsyncSync(parent) } finally { closeSync(parent) }
  }
}
