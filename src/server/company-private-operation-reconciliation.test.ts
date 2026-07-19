import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canonicalJson } from './company-event-spool'
import { AUDITED_CAPABILITY_REGISTRY_DIGEST, AUDITED_CAPABILITY_REGISTRY_VERSION, createCompanyPrivateProductionExecutor } from './company-private-operation-production-executor'
import { reconcileCompanyPrivateOperation } from './company-private-operation-reconciliation'
import { CompanyPrivateOperationReceiptStore } from './company-private-operation-receipt-store'
import type { CompanyDispatchExecutionRequestV1, CompanyDispatchOperationPermitV1 } from './company-dispatch-operation-adapter'
import type { JsonValue } from '../lib/company-board-types'

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'production-reconcile-'))); chmodSync(root, 0o700)
  const specs = join(root, 'specs'); const results = join(root, 'results'); const journals = join(root, 'journals'); for (const path of [specs, results, journals]) mkdirSync(path, { mode: 0o700 })
  const adapterPath = join(root, 'adapter.py'); writeFileSync(adapterPath, readFileSync(resolve('scripts/company_hermes_safe_readonly_wrapper.py')), { mode: 0o700 })
  const killSwitchPath = join(root, 'kill'); writeFileSync(killSwitchPath, 'enabled\n', { mode: 0o600 })
  const spec = { schemaVersion: 1, capabilityId: 'hermes-safe-readonly-v1', taskId: 'TASK-1', operationId: 'operation-1', workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-1', taskInput: { instruction: 'fail before runtime\u0001' } }; const bytes = Buffer.from(canonicalJson(spec as JsonValue)); const workSpecDigest = createHash('sha256').update(bytes).digest('hex'); writeFileSync(join(specs, `${workSpecDigest}.json`), bytes, { mode: 0o600 })
  const configPath = join(root, 'executor.json'); writeFileSync(configPath, canonicalJson({ schemaVersion: 1, capabilityId: 'hermes-safe-readonly-v1', capabilityRegistryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION, capabilityRegistryDigest: AUDITED_CAPABILITY_REGISTRY_DIGEST, productionExecutionEnabled: true, killSwitchPath, workSpecDirectory: specs, resultDirectory: results, journalDirectory: journals, adapterPath } as JsonValue), { mode: 0o600 })
  const request: CompanyDispatchExecutionRequestV1 = { schemaVersion: 1, operationId: 'operation-1', taskId: 'TASK-1', action: 'company-task-run', workSpecDigest }
  const permit: CompanyDispatchOperationPermitV1 = { schemaVersion: 1, kind: 'company-dispatch-operation-permit', operationId: 'operation-1', taskId: 'TASK-1', action: 'company-task-run', workSpecDigest, requestDigest: 'a'.repeat(64), claimId: 'claim-1', claimEpoch: 1, workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-1', issuedAt: '2026-07-19T00:00:00.000Z', expiresAt: '2026-07-19T00:05:00.000Z', signature: 'b'.repeat(64) }
  return { root, results, journals, configPath, request, permit, workSpecDigest }
}

describe('manual production reconciliation', () => {
  it('settles the post-result/pre-receipt crash window without re-execution', async () => {
    const value = fixture(); const store = new CompanyPrivateOperationReceiptStore(value.root); expect(store.claim(value.request, value.permit).status).toBe('acquired')
    await createCompanyPrivateProductionExecutor(value.configPath)(value.request, value.permit)
    expect(store.read('operation-1')).toBeNull()
    const receipt = reconcileCompanyPrivateOperation({ stateDir: value.root, resultDirectory: value.results, journalDirectory: value.journals, operationId: 'operation-1', workSpecDigest: value.workSpecDigest })
    expect(receipt).toMatchObject({ operationId: 'operation-1', outcome: 'failed' }); expect(store.read('operation-1')).toEqual(receipt)
  }, 15_000)

  it('leaves mismatched and nonterminal artifacts reconciliation-required', async () => {
    for (const change of ['binding', 'started'] as const) {
      const value = fixture(); const store = new CompanyPrivateOperationReceiptStore(value.root); store.claim(value.request, value.permit); await createCompanyPrivateProductionExecutor(value.configPath)(value.request, value.permit)
      const journalPath = join(value.journals, `operation-1.${value.workSpecDigest}.json`); const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as Record<string, unknown>
      if (change === 'binding') journal.claimEpoch = 2; else journal.state = 'started'
      writeFileSync(journalPath, `${JSON.stringify(journal)}\n`, { mode: 0o600 })
      expect(() => reconcileCompanyPrivateOperation({ stateDir: value.root, resultDirectory: value.results, journalDirectory: value.journals, operationId: 'operation-1', workSpecDigest: value.workSpecDigest })).toThrow()
      expect(store.read('operation-1')).toBeNull(); expect(store.claim(value.request, value.permit).status).toBe('reconciliation-required')
    }
  }, 20_000)
})
