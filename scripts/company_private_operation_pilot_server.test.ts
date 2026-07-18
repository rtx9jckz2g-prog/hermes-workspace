import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  CompanyPrivateOperationPilotConfigurationError,
  createCompanyPrivateOperationPilotSandboxExecutor,
  createCompanyPrivateOperationPilotService,
  readCompanyPrivateOperationPilotConfig,
} from './company_private_operation_pilot_server'
import type { CompanyDispatchExecutionRequestV1, CompanyDispatchOperationPermitV1 } from '../src/server/company-dispatch-operation-adapter'

const services: Array<ReturnType<typeof createCompanyPrivateOperationPilotService>> = []
const DIGEST = 'a'.repeat(64)

afterEach(async () => {
  await Promise.all(services.splice(0).map(async (service) => {
    if (service.server.listening) await service.close()
  }))
})

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'operation-safe-pilot-')))
  chmodSync(root, 0o700)
  const { publicKey } = generateKeyPairSync('ed25519')
  const paths = {
    config: join(root, 'config.json'),
    bearer: join(root, 'bearer'),
    publicKey: join(root, 'public.pem'),
    kill: join(root, 'enabled'),
  }
  writeFileSync(paths.bearer, `${'b'.repeat(32)}\n`, { mode: 0o600 })
  writeFileSync(paths.publicKey, publicKey.export({ format: 'pem', type: 'spki' }), { mode: 0o600 })
  writeFileSync(paths.kill, 'enabled\n', { mode: 0o600 })
  const config = {
    schemaVersion: 1,
    listenAddress: '100.64.34.12',
    listenPort: 43192,
    expectedClientAddress: '100.82.226.48',
    expectedSigningKeyId: 'mini-safe-pilot-v1',
    publicVerificationKeyPath: paths.publicKey,
    bearerCredentialPath: paths.bearer,
    killSwitchPath: paths.kill,
    stateDir: root,
    allowlistedWorkSpecDigests: [DIGEST],
  }
  writeFileSync(paths.config, `${JSON.stringify(config)}\n`, { mode: 0o600 })
  return { root, paths, config }
}

function request(digest = DIGEST): CompanyDispatchExecutionRequestV1 {
  return { schemaVersion: 1, operationId: 'operation-safe-pilot-001', taskId: 'TASK-SAFE-PILOT-001', action: 'company-task-run', workSpecDigest: digest }
}

function permit(): CompanyDispatchOperationPermitV1 {
  return {
    schemaVersion: 1,
    kind: 'company-dispatch-operation-permit',
    operationId: 'operation-safe-pilot-001',
    taskId: 'TASK-SAFE-PILOT-001',
    action: 'company-task-run',
    workSpecDigest: DIGEST,
    requestDigest: 'c'.repeat(64),
    claimId: 'claim-safe-pilot-001',
    claimEpoch: 1,
    workerId: 'mac-pm',
    nodeId: 'mac-studio',
    runId: 'run-safe-pilot-v1',
    issuedAt: '2026-07-18T14:00:00.000Z',
    expiresAt: '2026-07-18T14:00:05.000Z',
    signature: 'd'.repeat(64),
  }
}

describe('persistent private operation safe pilot', () => {
  it('loads only an exact private Tailnet sandbox configuration', () => {
    const { paths } = fixture()
    expect(readCompanyPrivateOperationPilotConfig(paths.config)).toMatchObject({
      schemaVersion: 1,
      listenPort: 43192,
      allowlistedWorkSpecDigests: [DIGEST],
    })
    const malformed = JSON.parse(readFileSync(paths.config, 'utf8')) as Record<string, unknown>
    malformed.listenAddress = 'localhost'
    malformed.extra = true
    writeFileSync(paths.config, `${JSON.stringify(malformed)}\n`, { mode: 0o600 })
    expect(() => readCompanyPrivateOperationPilotConfig(paths.config)).toThrow(
      CompanyPrivateOperationPilotConfigurationError,
    )
  })

  it('rejects public, symlinked and ACL-bearing pilot configuration files', () => {
    const publicFixture = fixture()
    chmodSync(publicFixture.paths.config, 0o644)
    expect(() => readCompanyPrivateOperationPilotConfig(publicFixture.paths.config)).toThrow('private and owner-controlled')

    const symlinkFixture = fixture()
    const linkedConfig = join(symlinkFixture.root, 'linked-config.json')
    symlinkSync(symlinkFixture.paths.config, linkedConfig)
    expect(() => readCompanyPrivateOperationPilotConfig(linkedConfig)).toThrow('physical and canonical')

    if (process.platform === 'darwin') {
      const aclFixture = fixture()
      execFileSync('/bin/chmod', ['+a', 'group:everyone allow read', aclFixture.paths.config])
      expect(() => readCompanyPrivateOperationPilotConfig(aclFixture.paths.config)).toThrow('must not carry macOS ACL')
    }
  })

  it('executes only the sandbox digest allowlist and honors the runtime kill switch', () => {
    const { paths } = fixture()
    const config = readCompanyPrivateOperationPilotConfig(paths.config)
    const executor = createCompanyPrivateOperationPilotSandboxExecutor(config)
    expect(executor(request(), permit())).toMatchObject({
      operationId: 'operation-safe-pilot-001',
      idempotencyKey: 'operation-safe-pilot-001',
      outcome: 'succeeded',
      resultCode: 'completed',
    })
    expect(() => executor(request('e'.repeat(64)), permit())).toThrow('not allowlisted')
    writeFileSync(paths.kill, 'disabled\n', { mode: 0o600 })
    expect(() => executor(request(), permit())).toThrow('disabled')
  })

  it('shares one in-process busy fence across independently created executors', () => {
    const { paths } = fixture()
    const config = readCompanyPrivateOperationPilotConfig(paths.config)
    const first = createCompanyPrivateOperationPilotSandboxExecutor(config)
    const second = createCompanyPrivateOperationPilotSandboxExecutor(config)
    let nestedError: unknown
    const nestedRequest = {
      ...request(),
      get workSpecDigest() {
        try { second(request(), permit()) } catch (error) { nestedError = error }
        return DIGEST
      },
    } as CompanyDispatchExecutionRequestV1
    expect(first(nestedRequest, permit())).toMatchObject({ outcome: 'succeeded' })
    expect(nestedError).toBeInstanceOf(CompanyPrivateOperationPilotConfigurationError)
    expect((nestedError as Error).message).toContain('busy')
  })

  it('starts only explicitly, uses bounded HTTP timeouts and fails closed after disable', async () => {
    const { root, paths } = fixture()
    const service = createCompanyPrivateOperationPilotService(paths.config, {
      listenAddress: '127.0.0.1', expectedClientAddress: '127.0.0.1', listenPort: 0,
    })
    services.push(service)
    expect(service.server.listening).toBe(false)
    expect(service.server.requestTimeout).toBe(5_000)
    expect(service.server.headersTimeout).toBe(5_000)
    expect(service.server.keepAliveTimeout).toBe(1_000)
    expect(service.server.maxRequestsPerSocket).toBe(1)
    await service.listen()
    const address = service.server.address()
    if (address === null || typeof address === 'string') throw new Error('missing test address')
    expect(JSON.parse(readFileSync(join(root, 'safe-pilot-readiness.json'), 'utf8'))).toMatchObject({
      state: 'ready', sandboxOnly: true, productionExecutorEnabled: false,
    })
    const response = await fetch(`http://127.0.0.1:${address.port}/internal/company/operations/v1/execute`, { method: 'POST' })
    expect(response.status).toBe(401)
    writeFileSync(paths.kill, 'disabled\n', { mode: 0o600 })
    const disabled = await fetch(`http://127.0.0.1:${address.port}/internal/company/operations/v1/execute`, { method: 'POST' })
    expect(disabled.status).toBe(503)
    if (service.server.listening) {
      await new Promise<void>((resolvePromise) => service.server.once('close', resolvePromise))
    }
    expect(service.server.listening).toBe(false)
    expect(JSON.parse(readFileSync(join(root, 'safe-pilot-readiness.json'), 'utf8'))).toMatchObject({
      state: 'blocked', reasonCode: 'disabled', productionExecutorEnabled: false,
    })
  })

  it('closes the listener even when blocked-readiness persistence fails', async () => {
    const { root, paths } = fixture()
    const service = createCompanyPrivateOperationPilotService(paths.config, {
      listenAddress: '127.0.0.1',
      expectedClientAddress: '127.0.0.1',
      listenPort: 0,
      faultBeforeBlockedReadiness: () => { throw new Error('injected readiness failure') },
    })
    services.push(service)
    await service.listen()
    const address = service.server.address()
    if (address === null || typeof address === 'string') throw new Error('missing test address')
    writeFileSync(paths.kill, 'disabled\n', { mode: 0o600 })
    const disabled = await fetch(`http://127.0.0.1:${address.port}/internal/company/operations/v1/execute`, { method: 'POST' })
    expect(disabled.status).toBe(503)
    if (service.server.listening) {
      await new Promise<void>((resolvePromise) => service.server.once('close', resolvePromise))
    }
    expect(service.server.listening).toBe(false)
    expect(existsSync(join(root, 'safe-pilot-readiness.json'))).toBe(false)
  })

  it('marks an explicit operator stop without deleting durable state', async () => {
    const { root, paths } = fixture()
    const service = createCompanyPrivateOperationPilotService(paths.config, {
      listenAddress: '127.0.0.1', expectedClientAddress: '127.0.0.1', listenPort: 0,
    })
    services.push(service)
    await service.listen()
    await service.close()
    expect(JSON.parse(readFileSync(join(root, 'safe-pilot-readiness.json'), 'utf8'))).toMatchObject({
      state: 'stopped', reasonCode: 'operator-stop', productionExecutorEnabled: false,
    })
  })
})
