import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canonicalJson } from '../src/server/company-event-spool'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import { CompanyEventWriter } from '../src/server/company-event-writer'
import { CompanyPrivateOperationTransportUncertainError } from '../src/server/company-private-operation-transport'
import { projectCompanyDispatchOperationState } from '../src/server/company-dispatch-operation-projector'
import { readCompanyPrivateOperationManualDispatchConfig, reconcileCompanyPrivateOperationManualDispatch, runCompanyPrivateOperationManualDispatch } from './company_private_operation_manual_dispatch'
import type { JsonValue } from '../src/lib/company-board-types'

const NOW = Date.parse('2026-07-19T00:00:00.000Z')

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'manual-dispatch-'))); chmodSync(root, 0o700); const paths = getCompanyBoardPaths(root); const host = new CompanyHostControlStore(paths.hostControl); host.claim('mini', NOW, 60_000); const writer = new CompanyEventWriter(root, host, 'mini', 1)
  writer.append({ eventType: 'task.created', actorId: 'mini', teamId: 'mac-studio', nodeId: 'mini', taskId: 'TASK-MANUAL-1', runId: null, occurredAt: new Date(NOW).toISOString(), payload: { level: 'worker', parentTaskId: null, source: 'dashboard', title: 'Manual canary' } }, NOW)
  writer.append({ eventType: 'task.assigned', actorId: 'mini', teamId: 'mini', nodeId: 'mini', taskId: 'TASK-MANUAL-1', runId: null, occurredAt: new Date(NOW).toISOString(), payload: { workerId: 'mac-pm', executionNodeId: 'mac-studio' } }, NOW)
  writer.append({ eventType: 'task.dispatch_claimed', actorId: 'mini', teamId: 'mini', nodeId: 'mini', taskId: 'TASK-MANUAL-1', runId: 'run-manual-1', occurredAt: new Date(NOW).toISOString(), payload: { requestId: 'request-manual-1', claimId: 'claim-manual-1', claimEpoch: 1, workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-manual-1', expiresAt: new Date(NOW + 30_000).toISOString() } }, NOW)
  const permit = join(root, 'permit'); const bearer = join(root, 'bearer'); const signing = join(root, 'signing.pem'); writeFileSync(permit, Buffer.alloc(32, 7).toString('base64'), { mode: 0o600 }); writeFileSync(bearer, 'b'.repeat(32), { mode: 0o600 }); const { privateKey } = generateKeyPairSync('ed25519'); writeFileSync(signing, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  const config = { schemaVersion: 1, workspaceStateDir: root, hostEpoch: 1, operationId: 'operation-manual-1', taskId: 'TASK-MANUAL-1', claimId: 'claim-manual-1', claimEpoch: 1, workSpecDigest: 'a'.repeat(64), permitKeyPath: permit, endpoint: 'http://100.64.1.2:43192/internal/company/operations/v1/execute', bearerCredentialPath: bearer, signingKeyPath: signing, signingKeyId: 'mini-signing-v1', timeoutMs: 1000, permitTtlMs: 1000 }
  const configPath = join(root, 'manual.json'); writeFileSync(configPath, canonicalJson(config as JsonValue), { mode: 0o600 }); return { root, writer, config, configPath }
}

describe('manual production dispatch', () => {
  it('uses authoritative Mini epoch/task/claim and leaves transport uncertainty reserved', async () => {
    const value = fixture(); let capturedOperation = ''; let capturedClaim = ''
    await expect(runCompanyPrivateOperationManualDispatch(value.configPath, { now: () => NOW + 1_000, createTransportExecutor: () => (request, permit) => { capturedOperation = request.operationId; capturedClaim = permit.claimId; return Promise.reject(new CompanyPrivateOperationTransportUncertainError('injected network uncertainty')) } })).rejects.toThrow('uncertainty')
    expect(capturedOperation).toBe(value.config.operationId); expect(capturedClaim).toBe(value.config.claimId)
    expect(projectCompanyDispatchOperationState(value.writer.readAuthoritativeHistory()).operations.find((operation) => operation.operationId === value.config.operationId)).toMatchObject({ status: 'reserved', claimId: value.config.claimId })
  })

  it('recovers the exact terminal receipt after permit and claim expiry without normal dispatch', async () => {
    const value = fixture(); let reconciliationCalls = 0
    await expect(runCompanyPrivateOperationManualDispatch(value.configPath, { now: () => NOW + 1_000, createTransportExecutor: () => () => Promise.reject(new CompanyPrivateOperationTransportUncertainError('lost response')) })).rejects.toThrow('lost response')
    await expect(runCompanyPrivateOperationManualDispatch(value.configPath, { now: () => NOW + 31_000, createTransportExecutor: () => () => Promise.reject(new Error('must not normal-dispatch')) })).rejects.toThrow('binding')
    await expect(reconcileCompanyPrivateOperationManualDispatch(value.configPath, { now: () => NOW + 31_000, createTransportExecutor: () => (request, permit) => {
      reconciliationCalls += 1
      expect(permit.expiresAt).toBe(new Date(NOW + 2_000).toISOString())
      return Promise.resolve({ schemaVersion: 1, operationId: request.operationId, idempotencyKey: request.operationId, outcome: 'succeeded', resultCode: 'completed', outputDigest: 'c'.repeat(64) })
    } })).resolves.toMatchObject({ status: 'completed', remoteReceiptAccepted: true, transportRequestMade: true })
    expect(reconciliationCalls).toBe(1)
    expect(projectCompanyDispatchOperationState(value.writer.readAuthoritativeHistory()).operations.find((operation) => operation.operationId === value.config.operationId)).toMatchObject({ status: 'completed', outcome: 'succeeded' })
  })

  it('requires canonical exact-schema config and the current authoritative epoch/claim', async () => {
    const extra = fixture(); writeFileSync(extra.configPath, `${canonicalJson({ ...extra.config, extra: true } as JsonValue)}\n`, { mode: 0o600 }); expect(() => readCompanyPrivateOperationManualDispatchConfig(extra.configPath)).toThrow('invalid')
    const stale = fixture(); stale.config.hostEpoch = 2; writeFileSync(stale.configPath, canonicalJson(stale.config as JsonValue), { mode: 0o600 }); await expect(runCompanyPrivateOperationManualDispatch(stale.configPath, { now: () => NOW + 1_000, createTransportExecutor: () => () => Promise.reject(new Error('must not execute')) })).rejects.toThrow()
  })

  it('accepts the bounded production permit window and rejects anything larger', () => {
    const value = fixture()
    value.config.permitTtlMs = 15_000
    writeFileSync(value.configPath, canonicalJson(value.config as JsonValue), { mode: 0o600 })
    expect(readCompanyPrivateOperationManualDispatchConfig(value.configPath).permitTtlMs).toBe(15_000)
    value.config.permitTtlMs = 15_001
    writeFileSync(value.configPath, canonicalJson(value.config as JsonValue), { mode: 0o600 })
    expect(() => readCompanyPrivateOperationManualDispatchConfig(value.configPath)).toThrow('invalid')
  })
})
