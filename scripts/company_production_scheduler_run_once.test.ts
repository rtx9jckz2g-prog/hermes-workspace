import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canonicalJson } from '../src/server/company-event-spool'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import { CompanyEventWriter } from '../src/server/company-event-writer'
import { CompanyPrivateOperationTransportUncertainError } from '../src/server/company-private-operation-transport'
import {
  COMPANY_PRODUCTION_SCHEDULER_LEADER,
  COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS,
  createCompanyProductionSchedulerActivationSignature,
} from '../src/server/company-production-scheduler-activation'
import {
  AUDITED_ADAPTER_ID,
  AUDITED_CAPABILITY_REGISTRY_DIGEST,
  AUDITED_CAPABILITY_REGISTRY_VERSION,
} from '../src/server/company-private-operation-production-executor'
import {
  CompanyProductionSchedulerReservationStore,
  createCompanyProductionSchedulerControlSignature,
  readCompanyProductionSchedulerPrivateFile,
} from '../src/server/company-production-scheduler-store'
import { runCompanyProductionSchedulerOnce } from './company_production_scheduler_run_once'
import { reconcileCompanyPrivateOperationManualDispatch, runCompanyPrivateOperationManualDispatch } from './company_private_operation_manual_dispatch'
import type { CompanyProductionSchedulerActivationV1, CompanyProductionSchedulerCandidateV1 } from '../src/server/company-production-scheduler-activation'
import type { CompanyProductionSchedulerControlV1 } from '../src/server/company-production-scheduler-store'
import type { JsonValue } from '../src/lib/company-board-types'

const KEY = Buffer.alloc(32, 17)
const NOW = Date.parse('2026-07-20T00:10:00.000Z')
const DIGEST = 'a'.repeat(64)

function completedResult(operationId = 'operation-once-1') {
  return { schemaVersion: 1, kind: 'company-private-operation-run', operationId, status: 'completed', outcome: 'succeeded', receiptDigest: 'b'.repeat(64), transportRequestMade: true, remoteReceiptAccepted: true, networkUsed: true }
}

function failedResult(operationId = 'operation-once-1') {
  return { schemaVersion: 1, kind: 'company-private-operation-run', operationId, status: 'completed', outcome: 'failed', receiptDigest: 'c'.repeat(64), transportRequestMade: true, remoteReceiptAccepted: true, networkUsed: true }
}

function writeCanonical(path: string, value: JsonValue): void {
  writeFileSync(path, `${canonicalJson(value)}\n`, { mode: 0o600 })
}

function fixture() {
  const workspaceStateDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'scheduler-once-')))
  chmodSync(workspaceStateDir, 0o700)
  const boardPaths = getCompanyBoardPaths(workspaceStateDir)
  mkdirSync(boardPaths.root, { mode: 0o700 })
  const root = realpathSync.native(boardPaths.root)
  const host = new CompanyHostControlStore(boardPaths.hostControl)
  const lease = host.claim('mini', NOW - 60_000, 5 * 60_000).lease!
  const writer = new CompanyEventWriter(workspaceStateDir, host, 'mini', lease.epoch)
  writer.append({ eventType: 'task.created', actorId: 'mini', teamId: 'mac-studio', nodeId: 'mini', taskId: 'TASK-ONCE-1', runId: null, occurredAt: new Date(NOW - 500).toISOString(), payload: { level: 'worker', parentTaskId: null, source: 'dashboard', title: 'Scheduler archive canary' } }, NOW - 500)
  writer.append({ eventType: 'task.assigned', actorId: 'mini', teamId: 'mini', nodeId: 'mini', taskId: 'TASK-ONCE-1', runId: null, occurredAt: new Date(NOW - 400).toISOString(), payload: { workerId: 'mac-pm', executionNodeId: 'mac-studio' } }, NOW - 400)
  writer.append({ eventType: 'task.dispatch_claimed', actorId: 'mini', teamId: 'mini', nodeId: 'mini', taskId: 'TASK-ONCE-1', runId: 'run-once-1', occurredAt: new Date(NOW - 300).toISOString(), payload: { requestId: 'request-once-1', claimId: 'claim-once-1', claimEpoch: 1, workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-once-1', expiresAt: new Date(NOW + 30_000).toISOString() } }, NOW - 300)
  const activationPayload: Omit<CompanyProductionSchedulerActivationV1, 'signature'> = {
    schemaVersion: 1, activationId: 'activation-once-1', enabled: true,
    capabilityId: AUDITED_ADAPTER_ID, capabilityRegistryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION, capabilityRegistryDigest: AUDITED_CAPABILITY_REGISTRY_DIGEST,
    allowedTaskClasses: [COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS], approvedBy: 'mini', approvedAt: '2026-07-20T00:00:00.000Z', expiresAt: '2026-07-20T01:00:00.000Z', maintenanceWindowStart: '2026-07-20T00:05:00.000Z', maintenanceWindowEnd: '2026-07-20T01:00:00.000Z', maxConcurrency: 1, maxOperations: 2, maxWallTimeMs: 60_000, emergencyStopGeneration: 3, leaderId: COMPANY_PRODUCTION_SCHEDULER_LEADER,
  }
  const activation = { ...activationPayload, signature: createCompanyProductionSchedulerActivationSignature(activationPayload, KEY) }
  const policyCandidate: CompanyProductionSchedulerCandidateV1 = { schemaVersion: 1, taskClass: COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS, capabilityId: activation.capabilityId, capabilityRegistryVersion: activation.capabilityRegistryVersion, capabilityRegistryDigest: activation.capabilityRegistryDigest, estimatedWallTimeMs: 30_000 }
  const killSwitchPath = join(root, 'kill-switch')
  const controlPayload: Omit<CompanyProductionSchedulerControlV1, 'signature'> = { schemaVersion: 1, activationId: activation.activationId, schedulerEnabled: true, productionExecutionEnabled: true, automaticFailoverEnabled: false, emergencyStopGeneration: 3, killSwitchPath }
  const control = { ...controlPayload, signature: createCompanyProductionSchedulerControlSignature(controlPayload, KEY) }
  const statePath = join(root, 'scheduler-state.json'); const controlPath = join(root, 'scheduler-control.json'); const activationPath = join(root, 'activation.json'); const candidatePath = join(root, 'candidate.json'); const terminalArchivePath = join(root, 'candidate-archive.json'); const authorityPath = join(root, 'authority-key'); const dispatchPath = join(root, 'dispatch.json'); const configPath = join(root, 'run-once.json')
  writeFileSync(killSwitchPath, 'enabled\n', { mode: 0o600 }); writeCanonical(controlPath, control as unknown as JsonValue); writeCanonical(activationPath, activation as unknown as JsonValue); writeFileSync(authorityPath, KEY, { mode: 0o600 })
  const permitKeyPath = join(root, 'permit-key'); const bearerCredentialPath = join(root, 'bearer'); const signingKeyPath = join(root, 'signing.pem')
  writeFileSync(permitKeyPath, Buffer.alloc(32, 23).toString('base64'), { mode: 0o600 }); writeFileSync(bearerCredentialPath, 'b'.repeat(32), { mode: 0o600 }); const { privateKey } = generateKeyPairSync('ed25519'); writeFileSync(signingKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  const dispatch = { schemaVersion: 1, workspaceStateDir, hostEpoch: 0, operationId: 'operation-once-1', taskId: 'TASK-ONCE-1', claimId: 'claim-once-1', claimEpoch: 1, workSpecDigest: DIGEST, permitKeyPath, endpoint: 'http://100.64.1.2:43192/internal/company/operations/v1/execute', bearerCredentialPath, signingKeyPath, signingKeyId: 'mini-signing-v1', timeoutMs: 1000, permitTtlMs: 1000 }
  const candidate = { schemaVersion: 1, operationId: dispatch.operationId, taskId: dispatch.taskId, workSpecDigest: dispatch.workSpecDigest, dispatchConfigPath: dispatchPath, policyCandidate }
  const config = { schemaVersion: 1, trustedRoot: root, schedulerStatePath: statePath, schedulerControlPath: controlPath, activationPath, candidatePath, terminalArchivePath, activationAuthorityKeyPath: authorityPath, dispatchConfigPath: dispatchPath }
  writeFileSync(dispatchPath, canonicalJson(dispatch as unknown as JsonValue), { mode: 0o600 }); writeCanonical(candidatePath, candidate as unknown as JsonValue); writeCanonical(configPath, config as unknown as JsonValue)
  return { root, workspaceStateDir, hostPath: boardPaths.hostControl, host, lease, statePath, controlPath, configPath, candidatePath, terminalArchivePath, dispatchPath, killSwitchPath, candidate, dispatch }
}

describe('Mini production scheduler run-once', () => {
  it('reserves, dispatches exactly once, then completes only confirmed success', async () => {
    const value = fixture(); let dispatches = 0; let authorizedEpoch = 0
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: (_path, config) => { dispatches += 1; authorizedEpoch = config.hostEpoch; return Promise.resolve(completedResult()) } })).resolves.toMatchObject({ status: 'completed', schedulerActionAllowed: true, automaticFailoverAllowed: false })
    expect(authorizedEpoch).toBe(value.lease.epoch)
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW + 250, dispatch: () => { dispatches += 1; return Promise.resolve(undefined) } })).resolves.toMatchObject({ status: 'idle', reason: 'candidate-slot-empty' })
    value.host.release('mini', value.lease.epoch)
    value.host.claim('mini', NOW + 500, 5 * 60_000)
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW + 1_000, dispatch: () => { dispatches += 1; return Promise.resolve(undefined) } })).resolves.toMatchObject({ status: 'idle', reason: 'candidate-slot-empty' })
    expect(dispatches).toBe(1)
    expect(existsSync(value.candidatePath)).toBe(false)
    expect(existsSync(value.terminalArchivePath)).toBe(true)
    expect(new CompanyProductionSchedulerReservationStore(value.statePath, value.controlPath, value.host, KEY).read().reservations).toMatchObject([{ status: 'completed', operationId: value.dispatch.operationId }])
  }, 15_000)

  it('recovers a completed reservation after archive publication fails without dispatching twice', async () => {
    const value = fixture(); let dispatches = 0
    const outside = join(value.root, 'archive-outside.json')
    const retainedArchive = join(value.root, 'archive-retained.json')
    writeCanonical(outside, { schemaVersion: 1, records: [] } as unknown as JsonValue)
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => {
      dispatches += 1
      renameSync(value.terminalArchivePath, retainedArchive)
      symlinkSync(outside, value.terminalArchivePath)
      return Promise.resolve(completedResult())
    } })).rejects.toThrow()
    expect(new CompanyProductionSchedulerReservationStore(value.statePath, value.controlPath, value.host, KEY).read().reservations).toMatchObject([{ status: 'completed', receiptDigest: 'b'.repeat(64) }])
    unlinkSync(value.terminalArchivePath)
    renameSync(retainedArchive, value.terminalArchivePath)
    writeFileSync(value.killSwitchPath, 'disabled\n', { mode: 0o600 })
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW + 125, dispatch: () => { dispatches += 1; return Promise.reject(new Error('must not redispatch')) } })).resolves.toMatchObject({ replay: true, reservationStatus: 'completed', archiveActionAllowed: false })
    expect(existsSync(value.candidatePath)).toBe(true)
    writeFileSync(value.killSwitchPath, 'enabled\n', { mode: 0o600 })
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW + 250, dispatch: () => { dispatches += 1; return Promise.reject(new Error('must not redispatch')) } })).resolves.toMatchObject({ replay: true, status: 'archived', archive: { archived: true, replay: false } })
    expect(dispatches).toBe(1)
    expect(existsSync(value.candidatePath)).toBe(false)
  }, 15_000)

  it('does not dispatch when the signed real control disables scheduling or Mini is no longer leader', async () => {
    const disabled = fixture(); let dispatches = 0
    const control = JSON.parse(readCompanyProductionSchedulerPrivateFile(disabled.controlPath, disabled.root).toString('utf8')) as CompanyProductionSchedulerControlV1
    const payload = { ...control, schedulerEnabled: false }; delete (payload as Partial<CompanyProductionSchedulerControlV1>).signature
    writeCanonical(disabled.controlPath, { ...payload, signature: createCompanyProductionSchedulerControlSignature(payload as Omit<CompanyProductionSchedulerControlV1, 'signature'>, KEY) } as unknown as JsonValue)
    await expect(runCompanyProductionSchedulerOnce(disabled.configPath, { now: () => NOW, dispatch: () => { dispatches += 1; return Promise.resolve(undefined) } })).resolves.toMatchObject({ allowed: false, schedulerActionAllowed: false })
    const foreign = fixture(); foreign.host.release('mini', foreign.lease.epoch); foreign.host.claim('mac-studio', NOW, 60_000)
    await expect(runCompanyProductionSchedulerOnce(foreign.configPath, { now: () => NOW, dispatch: () => { dispatches += 1; return Promise.resolve(undefined) } })).rejects.toThrow()
    expect(dispatches).toBe(0)
  })

  it('rejects mismatched static dispatch binding before reservation', async () => {
    const value = fixture(); const changed = { ...value.dispatch, workSpecDigest: 'b'.repeat(64) }; writeFileSync(value.dispatchPath, canonicalJson(changed as unknown as JsonValue), { mode: 0o600 })
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => Promise.reject(new Error('must not dispatch')) })).rejects.toThrow('binding')
    expect(new CompanyProductionSchedulerReservationStore(value.statePath, value.controlPath, value.host, KEY).read().reservations).toHaveLength(0)
  })

  it('leaves the durable reservation active when dispatch throws', async () => {
    const value = fixture()
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => Promise.reject(new Error('network uncertainty')) })).rejects.toThrow('network uncertainty')
    expect(new CompanyProductionSchedulerReservationStore(value.statePath, value.controlPath, value.host, KEY).read().reservations).toMatchObject([{ status: 'reserved', operationId: value.dispatch.operationId }])
  })

  it('reconciles an uncertain reserved operation without invoking normal dispatch again', async () => {
    const value = fixture(); let dispatches = 0; let reconciliations = 0
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => { dispatches += 1; return Promise.reject(new Error('lost response')) } })).rejects.toThrow('lost response')
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW + 250, dispatch: () => { dispatches += 1; return Promise.reject(new Error('must not redispatch')) }, reconcile: () => { reconciliations += 1; return Promise.resolve(completedResult()) } })).resolves.toMatchObject({ replay: true, status: 'reconciled', schedulerActionAllowed: false, reconciliationActionAllowed: true })
    expect(dispatches).toBe(1)
    expect(reconciliations).toBe(1)
    expect(new CompanyProductionSchedulerReservationStore(value.statePath, value.controlPath, value.host, KEY).read().reservations).toMatchObject([{ status: 'completed', operationId: value.dispatch.operationId }])
  })

  it('runs timeout to exact permit recovery, authoritative completion, archive, and idle replay end to end', async () => {
    const value = fixture(); let normalTransportCalls = 0; let reconciliationTransportCalls = 0
    await expect(runCompanyProductionSchedulerOnce(value.configPath, {
      now: () => NOW + 100,
      dispatch: (path, config) => runCompanyPrivateOperationManualDispatch(path, {
        now: () => NOW + 100,
        readConfig: () => config,
        createTransportExecutor: () => () => { normalTransportCalls += 1; return Promise.reject(new CompanyPrivateOperationTransportUncertainError('lost response')) },
      }),
    })).rejects.toThrow('lost response')
    await expect(runCompanyProductionSchedulerOnce(value.configPath, {
      now: () => NOW + 2_000,
      dispatch: () => Promise.reject(new Error('must not normal-dispatch')),
      reconcile: (path, config) => reconcileCompanyPrivateOperationManualDispatch(path, {
        now: () => NOW + 2_000,
        readConfig: () => config,
        createTransportExecutor: () => (request, permit) => {
          reconciliationTransportCalls += 1
          expect(request.operationId).toBe(value.dispatch.operationId)
          expect(permit.claimId).toBe(value.dispatch.claimId)
          return Promise.resolve({ schemaVersion: 1, operationId: request.operationId, idempotencyKey: request.operationId, outcome: 'succeeded', resultCode: 'completed', outputDigest: 'e'.repeat(64) })
        },
      }),
    })).resolves.toMatchObject({ replay: true, status: 'reconciled', archive: { archived: true } })
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW + 2_500, dispatch: () => Promise.reject(new Error('must not dispatch after archive')) })).resolves.toMatchObject({ status: 'idle', reason: 'candidate-slot-empty' })
    expect(normalTransportCalls).toBe(1)
    expect(reconciliationTransportCalls).toBe(1)
    expect(existsSync(value.candidatePath)).toBe(false)
    expect(existsSync(value.terminalArchivePath)).toBe(true)
  }, 15_000)

  it('keeps failed terminal dispatch and reconciliation outcomes reserved', async () => {
    const dispatched = fixture()
    await expect(runCompanyProductionSchedulerOnce(dispatched.configPath, { now: () => NOW, dispatch: () => Promise.resolve(failedResult()) })).rejects.toThrow('did not confirm')
    expect(new CompanyProductionSchedulerReservationStore(dispatched.statePath, dispatched.controlPath, dispatched.host, KEY).read().reservations).toMatchObject([{ status: 'reserved', operationId: dispatched.dispatch.operationId }])

    const reconciled = fixture()
    await expect(runCompanyProductionSchedulerOnce(reconciled.configPath, { now: () => NOW, dispatch: () => Promise.reject(new Error('lost response')) })).rejects.toThrow('lost response')
    await expect(runCompanyProductionSchedulerOnce(reconciled.configPath, { now: () => NOW + 250, reconcile: () => Promise.resolve(failedResult()) })).rejects.toThrow('did not confirm')
    expect(new CompanyProductionSchedulerReservationStore(reconciled.statePath, reconciled.controlPath, reconciled.host, KEY).read().reservations).toMatchObject([{ status: 'reserved', operationId: reconciled.dispatch.operationId }])
  }, 15_000)

  it('does not complete when the physical kill switch changes during dispatch', async () => {
    const value = fixture()
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => {
      writeFileSync(value.killSwitchPath, 'disabled\n', { mode: 0o600 })
      return Promise.resolve(completedResult())
    } })).rejects.toThrow('Scheduler completion authority is unavailable')
    expect(new CompanyProductionSchedulerReservationStore(value.statePath, value.controlPath, value.host, KEY).read().reservations).toMatchObject([{ status: 'reserved', operationId: value.dispatch.operationId }])
  })

  it('requires the scheduler epoch sentinel instead of accepting a caller-pinned epoch', async () => {
    const value = fixture()
    writeFileSync(value.dispatchPath, canonicalJson({ ...value.dispatch, hostEpoch: value.lease.epoch } as unknown as JsonValue), { mode: 0o600 })
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => Promise.reject(new Error('must not dispatch')) })).rejects.toThrow('configuration is invalid')
    expect(new CompanyProductionSchedulerReservationStore(value.statePath, value.controlPath, value.host, KEY).read().reservations).toHaveLength(0)
  })

  it('rejects a dispatch workspace that is not the scheduler trusted Company Board root', async () => {
    const value = fixture()
    const foreignWorkspace = realpathSync.native(mkdtempSync(join(tmpdir(), 'scheduler-foreign-workspace-')))
    chmodSync(foreignWorkspace, 0o700)
    mkdirSync(getCompanyBoardPaths(foreignWorkspace).root, { mode: 0o700 })
    writeFileSync(value.dispatchPath, canonicalJson({ ...value.dispatch, workspaceStateDir: foreignWorkspace } as unknown as JsonValue), { mode: 0o600 })
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => Promise.reject(new Error('must not dispatch')) })).rejects.toThrow('Company Board root binding is invalid')
  })

  it('rejects a symlink replacement of the authoritative Mini host-control file', async () => {
    const value = fixture()
    const retained = `${value.hostPath}.retained`
    renameSync(value.hostPath, retained)
    symlinkSync(retained, value.hostPath)
    await expect(runCompanyProductionSchedulerOnce(value.configPath, { now: () => NOW, dispatch: () => Promise.reject(new Error('must not dispatch')) })).rejects.toThrow()
  })

  it('rejects symlinked and replaced private candidate authority files', () => {
    const value = fixture(); const retained = `${value.candidatePath}.retained`; renameSync(value.candidatePath, retained); symlinkSync(retained, value.candidatePath)
    expect(() => readCompanyProductionSchedulerPrivateFile(value.candidatePath, value.root)).toThrow()
  })
})
