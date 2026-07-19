import { createHash, createPublicKey, randomBytes } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { CompanyPrivateOperationReceiptStore } from '../src/server/company-private-operation-receipt-store'
import { createCompanyPrivateOperationHttpServer } from '../src/server/company-private-operation-transport'
import type {
  CompanyDispatchExecutionRequestV1,
  CompanyDispatchOperationPermitV1,
  CompanySandboxExecutionReceiptV1,
} from '../src/server/company-dispatch-operation-adapter'
import type { KeyObject } from 'node:crypto'
import type { Server } from 'node:http'

const CONFIG_KEYS = [
  'allowlistedWorkSpecDigests',
  'bearerCredentialPath',
  'expectedClientAddress',
  'expectedSigningKeyId',
  'killSwitchPath',
  'listenAddress',
  'listenPort',
  'publicVerificationKeyPath',
  'schemaVersion',
  'stateDir',
] as const
const SHA256 = /^[a-f0-9]{64}$/
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const MAX_CONFIG_BYTES = 16 * 1024
const MAX_SECRET_BYTES = 4 * 1024
const PILOT_PORT = 43_192

export type CompanyPrivateOperationPilotConfigV1 = {
  schemaVersion: 1
  listenAddress: string
  listenPort: 43192
  expectedClientAddress: string
  expectedSigningKeyId: string
  publicVerificationKeyPath: string
  bearerCredentialPath: string
  killSwitchPath: string
  stateDir: string
  allowlistedWorkSpecDigests: Array<string>
}

export class CompanyPrivateOperationPilotConfigurationError extends Error {}

type PilotReadinessState = 'starting' | 'ready' | 'blocked' | 'stopped'

function writePilotReadiness(
  config: Readonly<CompanyPrivateOperationPilotConfigV1>,
  state: PilotReadinessState,
  reasonCode: 'none' | 'disabled' | 'bind-mismatch' | 'operator-stop',
): void {
  const target = join(config.stateDir, 'safe-pilot-readiness.json')
  const temporary = join(config.stateDir, `.safe-pilot-readiness.${process.pid}.${randomBytes(12).toString('hex')}.tmp`)
  const payload = `${JSON.stringify({
    schemaVersion: 1,
    service: 'company-private-operation-safe-pilot',
    state,
    configFingerprint: createHash('sha256').update(JSON.stringify({
      schemaVersion: config.schemaVersion,
      listenAddress: config.listenAddress,
      listenPort: config.listenPort,
      expectedClientAddress: config.expectedClientAddress,
      expectedSigningKeyId: config.expectedSigningKeyId,
      allowlistedWorkSpecDigests: config.allowlistedWorkSpecDigests,
      sandboxImplementation: 'deterministic-digest-v1',
    })).digest('hex'),
    boundAddress: state === 'ready' ? config.listenAddress : null,
    boundPort: state === 'ready' ? config.listenPort : null,
    observedAt: new Date().toISOString(),
    reasonCode,
    sandboxOnly: true,
    productionExecutorEnabled: false,
    automaticFailoverEnabled: false,
  })}\n`
  let fileDescriptor: number | null = null
  let directoryDescriptor: number | null = null
  try {
    fileDescriptor = openSync(temporary, 'wx', 0o600)
    writeFileSync(fileDescriptor, payload, 'utf8')
    fsyncSync(fileDescriptor)
    closeSync(fileDescriptor)
    fileDescriptor = null
    renameSync(temporary, target)
    directoryDescriptor = openSync(config.stateDir, 'r')
    fsyncSync(directoryDescriptor)
    closeSync(directoryDescriptor)
    directoryDescriptor = null
  } catch (error) {
    if (fileDescriptor !== null) closeSync(fileDescriptor)
    if (directoryDescriptor !== null) closeSync(directoryDescriptor)
    try { unlinkSync(temporary) } catch {}
    throw error
  }
}

function clearPilotReadinessBestEffort(config: Readonly<CompanyPrivateOperationPilotConfigV1>): void {
  try {
    unlinkSync(join(config.stateDir, 'safe-pilot-readiness.json'))
    const directoryDescriptor = openSync(config.stateDir, 'r')
    try { fsyncSync(directoryDescriptor) } finally { closeSync(directoryDescriptor) }
  } catch {}
}

function exactKeys(value: Record<string, unknown>): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...CONFIG_KEYS].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function isTailscaleIpv4(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 4) return false
  const octets = parts.map(Number)
  return octets.every((octet, index) => Number.isInteger(octet) && octet >= 0 && octet <= 255 && String(octet) === parts[index]) && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

function assertSafeMacAcl(path: string, allowStandardAncestorDeny = false): void {
  if (process.platform !== 'darwin') return
  let output: string
  try {
    output = execFileSync('/bin/ls', ['-ldeb', path], {
      encoding: 'utf8',
      env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' },
      maxBuffer: 16 * 1024,
      timeout: 1_000,
    })
  } catch {
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot ACL inspection failed')
  }
  const lines = output.trimEnd().split('\n')
  const permissionToken = lines[0]?.trimStart().split(/\s+/, 1)[0] ?? ''
  const aclEntries = lines.slice(1).filter((line) => /^\s*\d+:/.test(line))
  const onlyStandardAncestorDeny =
    allowStandardAncestorDeny &&
    aclEntries.length > 0 &&
    aclEntries.every((line) =>
      /^\s*\d+:\s+group:everyone deny delete\s*$/.test(line),
    )
  if ((permissionToken.endsWith('+') || aclEntries.length > 0) && !onlyStandardAncestorDeny) {
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot paths must not carry unsafe macOS ACL entries')
  }
}

function assertTrustedParentPath(path: string): void {
  const parent = dirname(path)
  const components = parent.split(sep).filter(Boolean)
  let current: string = sep
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null
  for (const component of ['', ...components]) {
    if (component !== '') current = join(current, component)
    const stat = lstatSync(current)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o022) !== 0 || (currentUid !== null && stat.uid !== 0 && stat.uid !== currentUid)) {
      throw new CompanyPrivateOperationPilotConfigurationError('Pilot parent paths must be trusted directories')
    }
    assertSafeMacAcl(current, true)
  }
}

export function readPrivateRegularFile(path: string, maximumBytes: number): string {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync.native(path) !== path) {
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot file path must be physical and canonical')
  }
  assertTrustedParentPath(path)
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 1 || stat.size > maximumBytes || (stat.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot file must be private and owner-controlled')
  }
  assertSafeMacAcl(path)
  return readFileSync(path, 'utf8')
}

export function readCompanyPrivateOperationPilotConfig(configPath: string): CompanyPrivateOperationPilotConfigV1 {
  let raw: unknown
  try {
    raw = JSON.parse(readPrivateRegularFile(configPath, MAX_CONFIG_BYTES)) as unknown
  } catch (error) {
    if (error instanceof CompanyPrivateOperationPilotConfigurationError) throw error
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot configuration is malformed')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !exactKeys(raw as Record<string, unknown>)) {
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot configuration schema is invalid')
  }
  const config = raw as CompanyPrivateOperationPilotConfigV1
  if (
    (raw as { schemaVersion?: unknown }).schemaVersion !== 1 ||
    (raw as { listenPort?: unknown }).listenPort !== PILOT_PORT ||
    !isTailscaleIpv4(config.listenAddress) ||
    !isTailscaleIpv4(config.expectedClientAddress) ||
    config.listenAddress === config.expectedClientAddress ||
    !IDENTIFIER.test(config.expectedSigningKeyId) ||
    !Array.isArray(config.allowlistedWorkSpecDigests) ||
    config.allowlistedWorkSpecDigests.length < 1 ||
    config.allowlistedWorkSpecDigests.length > 8 ||
    new Set(config.allowlistedWorkSpecDigests).size !== config.allowlistedWorkSpecDigests.length ||
    config.allowlistedWorkSpecDigests.some((digest) => !SHA256.test(digest))
  ) {
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot configuration values are invalid')
  }
  realpathSync.native(config.stateDir)
  return structuredClone(config)
}

function readKillSwitch(path: string): boolean {
  return readPrivateRegularFile(path, 32) === 'enabled\n'
}

export function requireEnabled(path: string): void {
  if (!readKillSwitch(path)) {
    throw new CompanyPrivateOperationPilotConfigurationError('Private operation pilot is disabled')
  }
}

export function readBearer(path: string): string {
  const value = readPrivateRegularFile(path, MAX_SECRET_BYTES).trim()
  const bytes = Buffer.byteLength(value)
  if (bytes < 32 || bytes > 256) throw new CompanyPrivateOperationPilotConfigurationError('Pilot Bearer credential is invalid')
  return value
}

export function readPublicKey(path: string): KeyObject {
  try {
    const key = createPublicKey(readPrivateRegularFile(path, MAX_SECRET_BYTES))
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('wrong-key-type')
    return key
  } catch {
    throw new CompanyPrivateOperationPilotConfigurationError('Pilot verification key is invalid')
  }
}

let pilotExecutorActive = false

export function createCompanyPrivateOperationPilotSandboxExecutor(
  config: Readonly<CompanyPrivateOperationPilotConfigV1>,
): (
  request: Readonly<CompanyDispatchExecutionRequestV1>,
  permit: Readonly<CompanyDispatchOperationPermitV1>,
) => CompanySandboxExecutionReceiptV1 {
  const allowlist = new Set(config.allowlistedWorkSpecDigests)
  return (request, permit) => {
    if (pilotExecutorActive) {
      throw new CompanyPrivateOperationPilotConfigurationError('Sandbox executor is busy')
    }
    pilotExecutorActive = true
    try {
      requireEnabled(config.killSwitchPath)
      if ((request as { action: string }).action !== 'company-task-run' || !allowlist.has(request.workSpecDigest)) {
        throw new CompanyPrivateOperationPilotConfigurationError('Sandbox operation is not allowlisted')
      }
      return {
        schemaVersion: 1,
        operationId: request.operationId,
        idempotencyKey: request.operationId,
        outcome: 'succeeded',
        resultCode: 'completed',
        outputDigest: createHash('sha256')
          .update(`safe-pilot-v1:${request.operationId}:${permit.requestDigest}:${request.workSpecDigest}`)
          .digest('hex'),
      }
    } finally {
      pilotExecutorActive = false
    }
  }
}

export function createCompanyPrivateOperationPilotService(
  configPath: string,
  testOverride?: {
    listenAddress: '127.0.0.1'
    expectedClientAddress: '127.0.0.1'
    listenPort: 0
    faultBeforeBlockedReadiness?: () => void
  },
): { server: Server; listen: () => Promise<void>; close: () => Promise<void>; config: CompanyPrivateOperationPilotConfigV1 } {
  const config = readCompanyPrivateOperationPilotConfig(configPath)
  requireEnabled(config.killSwitchPath)
  const receiptStore = new CompanyPrivateOperationReceiptStore(config.stateDir)
  writePilotReadiness(config, 'starting', 'none')
  const testMode = testOverride !== undefined
  let blocked = false
  let server: Server | null = null
  const blockAndClose = (reasonCode: 'disabled' | 'bind-mismatch'): void => {
    if (blocked) return
    blocked = true
    const activeServer = server
    if (activeServer?.listening) activeServer.close()
    try {
      testOverride?.faultBeforeBlockedReadiness?.()
      writePilotReadiness(config, 'blocked', reasonCode)
    } catch {
      clearPilotReadinessBestEffort(config)
    }
  }
  const requireRuntimeEnabled = (): void => {
    try {
      requireEnabled(config.killSwitchPath)
    } catch (error) {
      blockAndClose('disabled')
      throw error
    }
  }
  const sandboxExecutor = createCompanyPrivateOperationPilotSandboxExecutor(config)
  server = createCompanyPrivateOperationHttpServer({
    credentialProvider: () => {
      requireRuntimeEnabled()
      return readBearer(config.bearerCredentialPath)
    },
    verificationKeyProvider: () => readPublicKey(config.publicVerificationKeyPath),
    expectedSigningKeyId: config.expectedSigningKeyId,
    transportSecurity: testMode ? 'loopback-test' : 'tailscale-wireguard',
    expectedClientAddress: testOverride?.expectedClientAddress ?? config.expectedClientAddress,
    expectedClientNodeId: 'mini',
    localExecutionIdentity: { workerId: 'mac-pm', nodeId: 'mac-studio', runId: 'run-safe-pilot-v1' },
    nowMs: () => Date.now(),
    receiptStore,
    executor: (request, permit) => {
      requireRuntimeEnabled()
      return sandboxExecutor(request, permit)
    },
  })
  server.requestTimeout = 5_000
  server.headersTimeout = 5_000
  server.keepAliveTimeout = 1_000
  server.maxRequestsPerSocket = 1
  const host = testOverride?.listenAddress ?? config.listenAddress
  const port = testOverride?.listenPort ?? config.listenPort
  return {
    server,
    config,
    listen: () => new Promise((resolvePromise, reject) => {
      requireRuntimeEnabled()
      const fail = (error: Error): void => {
        blockAndClose('bind-mismatch')
        reject(error)
      }
      server.once('error', fail)
      server.listen(port, host, () => {
        server.off('error', fail)
        const address = server.address()
        const exactAddress = address !== null && typeof address !== 'string' && address.address === host && address.family === 'IPv4'
        const exactPort = address !== null && typeof address !== 'string' && (testMode ? address.port > 0 : address.port === port)
        if (!exactAddress || !exactPort) {
          blockAndClose('bind-mismatch')
          reject(new CompanyPrivateOperationPilotConfigurationError('Pilot listener binding does not match configuration'))
          return
        }
        try {
          writePilotReadiness(config, 'ready', 'none')
          resolvePromise()
        } catch (error) {
          blockAndClose('bind-mismatch')
          reject(error)
        }
      })
    }),
    close: () => new Promise((resolvePromise, reject) => {
      const finish = (): void => {
        try {
          writePilotReadiness(config, 'stopped', 'operator-stop')
          resolvePromise()
        } catch (error) {
          reject(error)
        }
      }
      if (!server.listening) {
        finish()
        return
      }
      server.close((error) => error ? reject(error) : finish())
    }),
  }
}

async function main(): Promise<void> {
  const configPath = process.env.COMPANY_PRIVATE_OPERATION_PILOT_CONFIG?.trim() ?? ''
  if (!configPath) throw new CompanyPrivateOperationPilotConfigurationError('COMPANY_PRIVATE_OPERATION_PILOT_CONFIG is required')
  const service = createCompanyPrivateOperationPilotService(configPath)
  await service.listen()
  console.log(JSON.stringify({ service: 'company-private-operation-safe-pilot', host: service.config.listenAddress, port: service.config.listenPort, sandboxOnly: true, productionExecutorEnabled: false, automaticFailoverEnabled: false }))
  const close = () => void service.close().finally(() => process.exit(0))
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof CompanyPrivateOperationPilotConfigurationError ? error.message : 'Private operation pilot failed')
    process.exitCode = 1
  })
}
