import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { canonicalJson } from '../src/server/company-event-spool'
import { AUDITED_CAPABILITY_REGISTRY_DIGEST, AUDITED_CAPABILITY_REGISTRY_VERSION } from '../src/server/company-private-operation-production-executor'
import { createCompanyPrivateOperationProductionService } from './company_private_operation_production_server'
import type { JsonValue } from '../src/lib/company-board-types'

const services: Array<ReturnType<typeof createCompanyPrivateOperationProductionService>> = []
afterEach(async () => { await Promise.all(services.splice(0).map(async (service) => { if (service.server.listening) await service.close() })) })

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'production-server-'))); chmodSync(root, 0o700)
  const specs = join(root, 'specs'); const cwd = join(root, 'cwd'); const results = join(root, 'results'); const journals = join(root, 'journals')
  for (const path of [specs, cwd, results, journals]) mkdirSync(path, { mode: 0o700 })
  const kill = join(root, 'kill'); const bearer = join(root, 'bearer'); const publicKeyPath = join(root, 'public.pem'); const executable = join(root, 'adapter')
  writeFileSync(kill, 'enabled\n', { mode: 0o600 }); writeFileSync(bearer, `${'b'.repeat(32)}\n`, { mode: 0o600 }); writeFileSync(executable, readFileSync(new URL('./company_hermes_safe_readonly_wrapper.py', import.meta.url)), { mode: 0o700 })
  const { publicKey } = generateKeyPairSync('ed25519'); writeFileSync(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 })
  const pilot = { schemaVersion: 1, listenAddress: '100.64.34.12', listenPort: 43192, expectedClientAddress: '100.82.226.48', expectedSigningKeyId: 'mini-signing-v1', publicVerificationKeyPath: publicKeyPath, bearerCredentialPath: bearer, killSwitchPath: kill, stateDir: root, allowlistedWorkSpecDigests: ['a'.repeat(64)] }
  const pilotPath = join(root, 'pilot.json'); writeFileSync(pilotPath, `${JSON.stringify(pilot)}\n`, { mode: 0o600 })
  const executor = { schemaVersion: 1, capabilityId: 'hermes-safe-readonly-v1', capabilityRegistryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION, capabilityRegistryDigest: AUDITED_CAPABILITY_REGISTRY_DIGEST, productionExecutionEnabled: true, killSwitchPath: kill, workSpecDirectory: specs, resultDirectory: results, journalDirectory: journals, adapterPath: executable }
  const executorPath = join(root, 'executor.json'); writeFileSync(executorPath, canonicalJson(executor as JsonValue), { mode: 0o600 })
  const config = { schemaVersion: 1, pilotConfigPath: pilotPath, executorConfigPath: executorPath, workerId: 'mac-pm', runId: 'run-production-canary-v1' }
  const configPath = join(root, 'production.json'); const writeConfig = () => writeFileSync(configPath, canonicalJson(config as JsonValue), { mode: 0o600 }); writeConfig()
  return { root, kill, config, configPath, writeConfig }
}

describe('manual production canary server readiness', () => {
  it('rejects changed production configuration before readiness', async () => {
    const value = fixture(); const service = createCompanyPrivateOperationProductionService(value.configPath, { listenAddress: '127.0.0.1', expectedClientAddress: '127.0.0.1', listenPort: 0 }); services.push(service)
    value.config.runId = 'changed-after-construction'; value.writeConfig()
    await expect(service.listen()).rejects.toThrow('readiness')
  })

  it('rejects an exact IPv4 bind mismatch', async () => {
    const value = fixture(); const service = createCompanyPrivateOperationProductionService(value.configPath, { listenAddress: '127.0.0.1', expectedClientAddress: '127.0.0.1', listenPort: 0, expectedBoundAddress: '127.0.0.2' }); services.push(service)
    await expect(service.listen()).rejects.toThrow('readiness')
  })

  it('refuses readiness while the kill switch is disabled', () => {
    const value = fixture(); writeFileSync(value.kill, 'disabled\n', { mode: 0o600 })
    expect(() => createCompanyPrivateOperationProductionService(value.configPath, { listenAddress: '127.0.0.1', expectedClientAddress: '127.0.0.1', listenPort: 0 })).toThrow('disabled')
  })

  it('publishes the fixed identity, exact loopback socket, and disabled automation flags', async () => {
    const value = fixture(); const service = createCompanyPrivateOperationProductionService(value.configPath, { listenAddress: '127.0.0.1', expectedClientAddress: '127.0.0.1', listenPort: 0 }); services.push(service); await service.listen()
    const ready = JSON.parse(readFileSync(join(value.root, 'production-canary-readiness.json'), 'utf8')) as Record<string, unknown>
    expect(ready).toMatchObject({ state: 'ready', workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-production-canary-v1', boundAddress: '127.0.0.1', productionExecutionEnabled: true, automaticFailoverEnabled: false, schedulerEnabled: false })
    expect(ready.boundPort).toBe((service.server.address() as { port: number }).port)
    await service.close(); expect(JSON.parse(readFileSync(join(value.root, 'production-canary-readiness.json'), 'utf8'))).toMatchObject({ state: 'stopped', productionExecutionEnabled: false })
  })
})
