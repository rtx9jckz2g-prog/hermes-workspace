import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { canonicalJson } from '../src/server/company-event-spool'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import {
  archiveCompanyProductionSchedulerCandidate,
  createCompanyProductionSchedulerCandidateFileDigest,
  isCompanyProductionSchedulerCandidateSlotEmpty,
  recoverCompanyProductionSchedulerCandidateTransition,
  registerCompanyProductionSchedulerCandidate,
} from '../src/server/company-production-scheduler-candidate-archive'
import {
  CompanyProductionSchedulerReservationStore,
  readCompanyProductionSchedulerPrivateFile,
} from '../src/server/company-production-scheduler-store'
import {
  parseCompanyPrivateOperationManualDispatchConfig,
  reconcileCompanyPrivateOperationManualDispatch,
  runCompanyPrivateOperationManualDispatch,
} from './company_private_operation_manual_dispatch'
import type { CompanyPrivateOperationManualDispatchConfigV1 } from './company_private_operation_manual_dispatch'
import type { CompanyProductionSchedulerCandidateV1 } from '../src/server/company-production-scheduler-activation'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/

export class CompanyProductionSchedulerRunOnceError extends Error {}

type RunOnceConfigV1 = {
  schemaVersion: 1
  trustedRoot: string
  schedulerStatePath: string
  schedulerControlPath: string
  activationPath: string
  candidatePath: string
  terminalArchivePath: string
  activationAuthorityKeyPath: string
  dispatchConfigPath: string
}

type CandidateEnvelopeV1 = {
  schemaVersion: 1
  operationId: string
  taskId: string
  workSpecDigest: string
  dispatchConfigPath: string
  policyCandidate: CompanyProductionSchedulerCandidateV1
}

export type CompanyProductionSchedulerRunOnceDependencies = {
  now?: () => number
  dispatch?: (configPath: string, config: CompanyPrivateOperationManualDispatchConfigV1) => Promise<unknown>
  reconcile?: (configPath: string, config: CompanyPrivateOperationManualDispatchConfigV1) => Promise<unknown>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exact(value: Record<string, unknown>, keys: ReadonlyArray<string>): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function canonicalJsonFile(path: string, root: string, maximumBytes: number): unknown {
  const bytes = readCompanyProductionSchedulerPrivateFile(path, root, maximumBytes)
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString('utf8')) } catch { throw new CompanyProductionSchedulerRunOnceError('Scheduler private JSON is malformed') }
  if (`${canonicalJson(parsed as never)}\n` !== bytes.toString('utf8')) throw new CompanyProductionSchedulerRunOnceError('Scheduler private JSON is not canonical')
  return parsed
}

function directRootFile(path: unknown, root: string, name: string): string {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || dirname(path) !== root) throw new CompanyProductionSchedulerRunOnceError(`${name} must be a direct private-root file`)
  return path
}

function parseRunOnceConfig(value: unknown, root: string): RunOnceConfigV1 {
  if (!record(value) || !exact(value, ['schemaVersion', 'trustedRoot', 'schedulerStatePath', 'schedulerControlPath', 'activationPath', 'candidatePath', 'terminalArchivePath', 'activationAuthorityKeyPath', 'dispatchConfigPath']) || value.schemaVersion !== 1 || value.trustedRoot !== root) throw new CompanyProductionSchedulerRunOnceError('Scheduler run-once configuration is invalid')
  return {
    schemaVersion: 1,
    trustedRoot: root,
    schedulerStatePath: directRootFile(value.schedulerStatePath, root, 'schedulerStatePath'),
    schedulerControlPath: directRootFile(value.schedulerControlPath, root, 'schedulerControlPath'),
    activationPath: directRootFile(value.activationPath, root, 'activationPath'),
    candidatePath: directRootFile(value.candidatePath, root, 'candidatePath'),
    terminalArchivePath: directRootFile(value.terminalArchivePath, root, 'terminalArchivePath'),
    activationAuthorityKeyPath: directRootFile(value.activationAuthorityKeyPath, root, 'activationAuthorityKeyPath'),
    dispatchConfigPath: directRootFile(value.dispatchConfigPath, root, 'dispatchConfigPath'),
  }
}

function parseCandidateEnvelope(value: unknown, root: string): CandidateEnvelopeV1 {
  if (!record(value) || !exact(value, ['schemaVersion', 'operationId', 'taskId', 'workSpecDigest', 'dispatchConfigPath', 'policyCandidate']) || value.schemaVersion !== 1 || typeof value.operationId !== 'string' || !IDENTIFIER.test(value.operationId) || typeof value.taskId !== 'string' || !IDENTIFIER.test(value.taskId) || typeof value.workSpecDigest !== 'string' || !SHA256.test(value.workSpecDigest)) throw new CompanyProductionSchedulerRunOnceError('Scheduler candidate envelope is invalid')
  return {
    schemaVersion: 1,
    operationId: value.operationId,
    taskId: value.taskId,
    workSpecDigest: value.workSpecDigest,
    dispatchConfigPath: directRootFile(value.dispatchConfigPath, root, 'candidate dispatchConfigPath'),
    policyCandidate: value.policyCandidate as CompanyProductionSchedulerCandidateV1,
  }
}

function nowIso(now: number): string {
  if (!Number.isFinite(now)) throw new CompanyProductionSchedulerRunOnceError('Scheduler clock is invalid')
  return new Date(now).toISOString()
}

function confirmedDispatchResult(value: unknown, operationId: string): boolean {
  if (!record(value) || value.schemaVersion !== 1 || value.kind !== 'company-private-operation-run' || value.operationId !== operationId || value.outcome !== 'succeeded' || typeof value.receiptDigest !== 'string' || !SHA256.test(value.receiptDigest)) return false
  if (value.status === 'completed') return value.remoteReceiptAccepted === true && value.transportRequestMade === true
  return value.status === 'already-completed' && value.transportRequestMade === false && value.remoteReceiptAccepted === false
}

function confirmedReceiptDigest(value: unknown, operationId: string): string {
  if (!confirmedDispatchResult(value, operationId)) throw new CompanyProductionSchedulerRunOnceError('Scheduler result does not contain an exact terminal receipt')
  return (value as { receiptDigest: string }).receiptDigest
}

/** Runs exactly one pinned candidate. It does not install or start any recurring scheduler. */
export async function runCompanyProductionSchedulerOnce(configPath: string, dependencies: CompanyProductionSchedulerRunOnceDependencies = {}) {
  if (!isAbsolute(configPath) || resolve(configPath) !== configPath) throw new CompanyProductionSchedulerRunOnceError('Scheduler run-once config path must be absolute')
  const root = realpathSync.native(dirname(configPath))
  const config = parseRunOnceConfig(canonicalJsonFile(configPath, root, 16 * 1024), root)
  const startupNow = dependencies.now?.() ?? Date.now()
  const startupTimestamp = nowIso(startupNow)
  recoverCompanyProductionSchedulerCandidateTransition({ candidatePath: config.candidatePath, archivePath: config.terminalArchivePath, trustedRoot: root, now: startupTimestamp })
  if (isCompanyProductionSchedulerCandidateSlotEmpty({ candidatePath: config.candidatePath, archivePath: config.terminalArchivePath, trustedRoot: root })) return { schemaVersion: 1, status: 'idle' as const, reason: 'candidate-slot-empty' as const }
  const activation = canonicalJsonFile(config.activationPath, root, 16 * 1024)
  const candidateValue = canonicalJsonFile(config.candidatePath, root, 16 * 1024)
  const candidate = parseCandidateEnvelope(candidateValue, root)
  const candidateFileDigest = createCompanyProductionSchedulerCandidateFileDigest(Buffer.from(`${canonicalJson(candidateValue as never)}\n`))
  if (candidate.dispatchConfigPath !== config.dispatchConfigPath) throw new CompanyProductionSchedulerRunOnceError('Scheduler candidate dispatch binding is invalid')
  const dispatchConfig = parseCompanyPrivateOperationManualDispatchConfig(readCompanyProductionSchedulerPrivateFile(config.dispatchConfigPath, root, 16 * 1024).toString('utf8'), { schedulerHostEpochSentinel: true })
  if (dispatchConfig.operationId !== candidate.operationId || dispatchConfig.taskId !== candidate.taskId || dispatchConfig.workSpecDigest !== candidate.workSpecDigest) throw new CompanyProductionSchedulerRunOnceError('Scheduler static dispatch binding is invalid')
  const boardPaths = getCompanyBoardPaths(dispatchConfig.workspaceStateDir)
  if (realpathSync.native(boardPaths.root) !== root || dirname(boardPaths.hostControl) !== root) throw new CompanyProductionSchedulerRunOnceError('Scheduler Company Board root binding is invalid')
  const authorityKey = readCompanyProductionSchedulerPrivateFile(config.activationAuthorityKeyPath, root, 128)
  if (authorityKey.length < 32) throw new CompanyProductionSchedulerRunOnceError('Scheduler activation authority key is invalid')
  const emergencyStopGeneration = record(activation) ? activation.emergencyStopGeneration : null
  if (typeof emergencyStopGeneration !== 'number' || !Number.isSafeInteger(emergencyStopGeneration) || emergencyStopGeneration < 1) throw new CompanyProductionSchedulerRunOnceError('Scheduler activation is invalid')
  const confirmedEmergencyStopGeneration = emergencyStopGeneration
  const now = startupNow
  const timestamp = startupTimestamp
  const host = new CompanyHostControlStore(boardPaths.hostControl, {
    readStateFile: (path) => readCompanyProductionSchedulerPrivateFile(path, root, 64 * 1024).toString('utf8'),
    allowLockRecovery: false,
  })
  const lease = host.assertAuthority('mini', host.read().lease?.epoch ?? 0, now)
  const authorizedDispatchConfig = { ...dispatchConfig, hostEpoch: lease.epoch }
  const store = new CompanyProductionSchedulerReservationStore(config.schedulerStatePath, config.schedulerControlPath, host, authorityKey)
  registerCompanyProductionSchedulerCandidate({ candidatePath: config.candidatePath, archivePath: config.terminalArchivePath, trustedRoot: root, operationId: candidate.operationId, candidateFileDigest, now: timestamp })
  const archiveTerminalCandidate = (activationId: string, receiptDigest: string, archivedAt: string) => {
    const terminal = store.read().reservations.find((item) => item.operationId === candidate.operationId)
    if (!terminal || terminal.status !== 'completed' || terminal.completedAt === null || terminal.receiptDigest !== receiptDigest) throw new CompanyProductionSchedulerRunOnceError('Scheduler terminal reservation is not archiveable')
    const completedAt: string = terminal.completedAt
    return store.withArchiveAuthority({ activation, candidate: candidate.policyCandidate, expectedHostEpoch: lease.epoch, operationId: candidate.operationId, receiptDigest, now: archivedAt }, (revalidate) => archiveCompanyProductionSchedulerCandidate({
      candidatePath: config.candidatePath,
      archivePath: config.terminalArchivePath,
      trustedRoot: root,
      record: {
        schemaVersion: 1,
        activationId,
        operationId: candidate.operationId,
        candidateDigest: terminal.candidateDigest,
        candidateFileDigest,
        receiptDigest,
        completedAt,
        archivedAt,
      },
    }, { authorizeBeforeCandidateRetire: revalidate }))
  }
  const reservation = store.reserve({ activation, candidate: candidate.policyCandidate, expectedHostEpoch: lease.epoch, operationId: candidate.operationId, now: timestamp })
  if (!reservation.allowed) return reservation

  if (reservation.replay) {
    if (reservation.reservationStatus === 'completed') {
      if (!reservation.archiveActionAllowed) return reservation
      const terminal = store.read().reservations.find((item) => item.operationId === candidate.operationId)
      if (!terminal?.receiptDigest) throw new CompanyProductionSchedulerRunOnceError('Scheduler completed reservation has no durable receipt digest')
      const archive = archiveTerminalCandidate(reservation.activationId, terminal.receiptDigest, nowIso(dependencies.now?.() ?? Date.now()))
      return { ...reservation, status: 'archived' as const, archive }
    }
    if (!reservation.reconciliationActionAllowed) return reservation
    const reconcile = dependencies.reconcile ?? ((path: string, trusted: CompanyPrivateOperationManualDispatchConfigV1) => reconcileCompanyPrivateOperationManualDispatch(path, { now: dependencies.now, readConfig: (requestedPath) => {
      if (requestedPath !== path) throw new CompanyProductionSchedulerRunOnceError('Scheduler reconciliation config path changed')
      return trusted
    } }))
    const reconciled = await reconcile(config.dispatchConfigPath, authorizedDispatchConfig)
    if (!confirmedDispatchResult(reconciled, candidate.operationId)) throw new CompanyProductionSchedulerRunOnceError('Scheduler reconciliation did not confirm an exact terminal receipt')
    const receiptDigest = confirmedReceiptDigest(reconciled, candidate.operationId)
    store.complete({ operationId: candidate.operationId, expectedHostEpoch: lease.epoch, emergencyStopGeneration: confirmedEmergencyStopGeneration, receiptDigest, now: nowIso(dependencies.now?.() ?? Date.now()) })
    const archive = archiveTerminalCandidate(reservation.activationId, receiptDigest, nowIso(dependencies.now?.() ?? Date.now()))
    return { ...reservation, status: 'reconciled' as const, archive }
  }

  const dispatch = dependencies.dispatch ?? ((path: string, trusted: CompanyPrivateOperationManualDispatchConfigV1) => runCompanyPrivateOperationManualDispatch(path, { now: () => now, readConfig: (requestedPath) => {
    if (requestedPath !== path) throw new CompanyProductionSchedulerRunOnceError('Scheduler dispatch config path changed')
    return trusted
  } }))
  const dispatched = await dispatch(config.dispatchConfigPath, authorizedDispatchConfig)
  if (!confirmedDispatchResult(dispatched, candidate.operationId)) throw new CompanyProductionSchedulerRunOnceError('Scheduler dispatch did not confirm an exact terminal receipt')
  const receiptDigest = confirmedReceiptDigest(dispatched, candidate.operationId)
  store.complete({ operationId: candidate.operationId, expectedHostEpoch: lease.epoch, emergencyStopGeneration: confirmedEmergencyStopGeneration, receiptDigest, now: nowIso(dependencies.now?.() ?? Date.now()) })
  const archive = archiveTerminalCandidate(reservation.activationId, receiptDigest, nowIso(dependencies.now?.() ?? Date.now()))
  return { ...reservation, status: 'completed' as const, archive }
}

async function main(): Promise<void> {
  const configPath = process.env.COMPANY_PRODUCTION_SCHEDULER_RUN_ONCE_CONFIG?.trim()
  if (!configPath) throw new CompanyProductionSchedulerRunOnceError('COMPANY_PRODUCTION_SCHEDULER_RUN_ONCE_CONFIG is required')
  process.stdout.write(`${JSON.stringify(await runCompanyProductionSchedulerOnce(configPath))}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(error instanceof Error ? error.message : 'Scheduler run-once failed'); process.exitCode = 1 })
