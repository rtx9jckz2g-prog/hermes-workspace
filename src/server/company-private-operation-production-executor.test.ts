import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canonicalJson } from './company-event-spool'
import { AUDITED_CAPABILITY_REGISTRY_DIGEST, AUDITED_CAPABILITY_REGISTRY_VERSION, AUDITED_HERMES_SAFE_READONLY_WRAPPER_SHA256, createCompanyPrivateProductionExecutor, readCompanyPrivateProductionExecutorConfig } from './company-private-operation-production-executor'
import type { CompanyDispatchExecutionRequestV1, CompanyDispatchOperationPermitV1 } from './company-dispatch-operation-adapter'
import type { JsonValue } from '../lib/company-board-types'

const WRAPPER = resolve('scripts/company_hermes_safe_readonly_wrapper.py')

function fixture(enabled = true) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'production-executor-'))); chmodSync(root, 0o700)
  const specs = join(root, 'specs'); const results = join(root, 'results'); const journals = join(root, 'journals')
  for (const path of [specs, results, journals]) mkdirSync(path, { mode: 0o700 })
  const kill = join(root, 'kill'); writeFileSync(kill, 'enabled\n', { mode: 0o600 })
  const adapterPath = join(root, 'company_hermes_safe_readonly_wrapper.py'); writeFileSync(adapterPath, readFileSync(WRAPPER), { mode: 0o700 })
  const spec = { schemaVersion: 1, capabilityId: 'hermes-safe-readonly-v1', taskId: 'TASK-1', operationId: 'operation-1', workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-1', taskInput: { instruction: 'fail before runtime\u0001' } }
  const bytes = Buffer.from(canonicalJson(spec as JsonValue)); const digest = createHash('sha256').update(bytes).digest('hex'); writeFileSync(join(specs, `${digest}.json`), bytes, { mode: 0o600 })
  const config = { schemaVersion: 1, capabilityId: 'hermes-safe-readonly-v1', capabilityRegistryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION, capabilityRegistryDigest: AUDITED_CAPABILITY_REGISTRY_DIGEST, productionExecutionEnabled: enabled, killSwitchPath: kill, workSpecDirectory: specs, resultDirectory: results, journalDirectory: journals, adapterPath }
  const configPath = join(root, 'config.json'); const writeConfig = (value: unknown = config) => writeFileSync(configPath, canonicalJson(value as JsonValue), { mode: 0o600 }); writeConfig()
  const request: CompanyDispatchExecutionRequestV1 = { schemaVersion: 1, operationId: 'operation-1', taskId: 'TASK-1', action: 'company-task-run', workSpecDigest: digest }
  const permit: CompanyDispatchOperationPermitV1 = { schemaVersion: 1, kind: 'company-dispatch-operation-permit', operationId: request.operationId, taskId: request.taskId, action: request.action, workSpecDigest: request.workSpecDigest, requestDigest: 'a'.repeat(64), claimId: 'claim-1', claimEpoch: 1, workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-1', issuedAt: '2026-07-19T00:00:00.000Z', expiresAt: '2026-07-19T00:05:00.000Z', signature: 'b'.repeat(64) }
  return { root, results, journals, kill, adapterPath, config, configPath, writeConfig, request, permit, digest }
}

describe('private production process executor', () => {
  it('pins the repository wrapper bytes in source', () => {
    expect(createHash('sha256').update(readFileSync(WRAPPER)).digest('hex')).toBe(AUDITED_HERMES_SAFE_READONLY_WRAPPER_SHA256)
  })

  it('rejects the former arbitrary process registry keys', () => {
    for (const key of ['definitions', 'executable', 'args', 'cwd', 'env', 'timeout', 'grace']) {
      const value = fixture(); value.writeConfig({ ...value.config, [key]: key === 'definitions' ? [] : 'forged' })
      expect(() => readCompanyPrivateProductionExecutorConfig(value.configPath)).toThrow('schema')
    }
    const changedRegistry = fixture()
    changedRegistry.writeConfig({
      ...changedRegistry.config,
      capabilityRegistryDigest: '0'.repeat(64),
    })
    expect(() => readCompanyPrivateProductionExecutorConfig(changedRegistry.configPath)).toThrow('schema')
  })

  it('requires the exact audited digest at load and immediately before spawn', async () => {
    const changedAtLoad = fixture(); writeFileSync(changedAtLoad.adapterPath, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    expect(() => readCompanyPrivateProductionExecutorConfig(changedAtLoad.configPath)).toThrow('digest')
    const changedBeforeSpawn = fixture(); const execute = createCompanyPrivateProductionExecutor(changedBeforeSpawn.configPath); writeFileSync(changedBeforeSpawn.adapterPath, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    await expect(execute(changedBeforeSpawn.request, changedBeforeSpawn.permit)).rejects.toThrow('digest changed')
  })

  it('uses the one capability and writes fully bound terminal result and journal', async () => {
    const value = fixture(); const receipt = await createCompanyPrivateProductionExecutor(value.configPath)(value.request, value.permit)
    expect(receipt).toMatchObject({ operationId: 'operation-1', outcome: 'failed', resultCode: 'worker-failed' })
    for (const directory of [value.results, value.journals]) {
      const artifact = JSON.parse(readFileSync(join(directory, `operation-1.${value.digest}.json`), 'utf8')) as Record<string, unknown>
      expect(artifact).toMatchObject({ actionId: 'hermes-safe-readonly-v1', requestAction: 'company-task-run', workSpecDigest: value.digest, requestDigest: value.permit.requestDigest, taskId: 'TASK-1', runId: 'run-1', workerId: 'mac-pm', nodeId: 'mac-studio', claimId: 'claim-1', claimEpoch: 1, permitIssuedAt: value.permit.issuedAt, permitExpiresAt: value.permit.expiresAt, permitSignature: value.permit.signature })
    }
  }, 15_000)

  it('fails closed on disabled execution, kill switch, and identity mismatch', async () => {
    const disabled = fixture(false); await expect(createCompanyPrivateProductionExecutor(disabled.configPath)(disabled.request, disabled.permit)).rejects.toThrow('disabled')
    const killed = fixture(); writeFileSync(killed.kill, 'disabled\n', { mode: 0o600 }); await expect(createCompanyPrivateProductionExecutor(killed.configPath)(killed.request, killed.permit)).rejects.toThrow('kill switch')
    const mismatch = fixture(); await expect(createCompanyPrivateProductionExecutor(mismatch.configPath)(mismatch.request, { ...mismatch.permit, claimId: 'other', workerId: 'other' })).rejects.toThrow('binding')
  })
})
