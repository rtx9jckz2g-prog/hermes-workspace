import { createHash } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'

import { canonicalJson } from './company-event-spool'
import type {
  CompanyDispatchExecutionRequestV1,
  CompanyDispatchOperationPermitV1,
  CompanySandboxExecutionReceiptV1,
} from './company-dispatch-operation-adapter'
import type { JsonValue } from '../lib/company-board-types'

const SHA256 = /^[a-f0-9]{64}$/
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const MAX_FILE_BYTES = 64 * 1024
const MAX_CAPTURE_BYTES = 64 * 1024
let productionExecutorActive = false

export class CompanyPrivateProductionExecutorError extends Error {}

export type CompanyPrivateProductionExecutorConfigV1 = {
  schemaVersion: 1
  capabilityId: 'hermes-safe-readonly-v1'
  capabilityRegistryVersion: 'company-production-capabilities-v1'
  capabilityRegistryDigest: string
  productionExecutionEnabled: boolean
  killSwitchPath: string
  workSpecDirectory: string
  resultDirectory: string
  journalDirectory: string
  adapterPath: string
}

export type CompanyPrivateProductionExecutorOptions = {
  faultBeforeFinishPersistence?: () => void
}

type CompanyPrivateProductionWorkSpecV1 = {
  schemaVersion: 1
  capabilityId: 'hermes-safe-readonly-v1'
  taskId: string
  operationId: string
  workerId: string
  nodeId: 'mac-studio' | 'mini'
  runId: string
  taskInput: JsonValue
}

export const AUDITED_ADAPTER_ID = 'hermes-safe-readonly-v1'
// SHA-256 of scripts/company_hermes_safe_readonly_wrapper.py. Updating the
// audited wrapper requires an explicit source change and review here as well.
export const AUDITED_HERMES_SAFE_READONLY_WRAPPER_SHA256 = '75f25448877d92b7c1cb20858b36905c4927da633189eedadc0f81c1179c619c'
export const AUDITED_CAPABILITY_REGISTRY_VERSION = 'company-production-capabilities-v1'
export const AUDITED_CAPABILITY_REGISTRY = {
  schemaVersion: 1,
  registryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION,
  capabilities: [{
    id: AUDITED_ADAPTER_ID,
    classification: 'read-only',
    action: 'company-task-run',
    adapterSha256: AUDITED_HERMES_SAFE_READONLY_WRAPPER_SHA256,
    provider: 'openrouter',
    model: 'openai/gpt-oss-20b:free',
    toolsEnabled: false,
    workSpecSchemaVersion: 1,
  }],
} as const
export const AUDITED_CAPABILITY_REGISTRY_DIGEST = createHash('sha256')
  .update(canonicalJson(AUDITED_CAPABILITY_REGISTRY as unknown as JsonValue))
  .digest('hex')
const ADAPTER_TIMEOUT_MS = 300_000
const ADAPTER_TERMINATION_GRACE_MS = 1_000

function exact(value: Record<string, unknown>, keys: Array<string>): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertTrustedDirectory(path: string): void {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync.native(path) !== path) {
    throw new CompanyPrivateProductionExecutorError('Production executor path must be absolute and physical')
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  let current: string = sep
  for (const component of path.split(sep).filter(Boolean)) {
    current = join(current, component)
    const stat = lstatSync(current)
    const isTarget = current === path
    if (!stat.isDirectory() || stat.isSymbolicLink() || (isTarget ? (stat.mode & 0o777) !== 0o700 : (stat.mode & 0o022) !== 0) || (uid !== null && stat.uid !== 0 && stat.uid !== uid)) {
      throw new CompanyPrivateProductionExecutorError('Production executor directories must be private and owner-controlled')
    }
    assertSafeMacAcl(current, !isTarget)
  }
}

function assertSafeMacAcl(path: string, allowStandardAncestorDeny = false): void {
  if (process.platform !== 'darwin') return
  // The same-UID owner is the trusted administrative boundary. Ancestors may
  // carry only macOS's standard deny-delete entry; every other ACL is rejected.
  let output: string
  try {
    output = execFileSync('/bin/ls', ['-ldeb', path], { encoding: 'utf8', env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' }, timeout: 1_000, maxBuffer: 16 * 1024 })
  } catch {
    throw new CompanyPrivateProductionExecutorError('Production executor ACL inspection failed')
  }
  const lines = output.trimEnd().split('\n')
  const token = lines[0]?.trimStart().split(/\s+/, 1)[0] ?? ''
  const aclEntries = lines.slice(1).filter((line) => /^\s*\d+:/.test(line))
  const onlyStandardAncestorDeny =
    allowStandardAncestorDeny &&
    aclEntries.length > 0 &&
    aclEntries.every((line) =>
      /^\s*\d+:\s+(?:group:everyone|ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C) deny delete(?: inherited)?\s*$/.test(line),
    )
  if ((token.endsWith('+') || aclEntries.length > 0) && !onlyStandardAncestorDeny) {
    throw new CompanyPrivateProductionExecutorError('Production executor paths must not carry unsafe macOS ACL entries')
  }
}

function assertTrustedExecutable(path: string): void {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync.native(path) !== path) throw new CompanyPrivateProductionExecutorError('Production executable must be absolute and physical')
  const stat = lstatSync(path)
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o022) !== 0 || (stat.mode & 0o111) === 0 || (uid !== null && stat.uid !== 0 && stat.uid !== uid)) throw new CompanyPrivateProductionExecutorError('Production executable is not trusted')
  let current = dirname(path)
  while (current !== dirname(current)) {
    const parent = lstatSync(current)
    if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o022) !== 0) throw new CompanyPrivateProductionExecutorError('Production executable parent is not trusted')
    current = dirname(current)
  }
  assertSafeMacAcl(path, true)
}


function executableDigest(path: string): string {
  assertTrustedExecutable(path)
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function readPrivateFile(path: string): Buffer {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync.native(path) !== path) {
    throw new CompanyPrivateProductionExecutorError('Production executor file must be absolute and physical')
  }
  assertTrustedDirectory(dirname(path))
  const stat = lstatSync(path)
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 || stat.size < 1 || stat.size > MAX_FILE_BYTES || (uid !== null && stat.uid !== uid)) {
    throw new CompanyPrivateProductionExecutorError('Production executor file must be private, bounded, and owner-controlled')
  }
  assertSafeMacAcl(path)
  return readFileSync(path)
}

export function validateCompanyPrivateProductionExecutorConfig(input: unknown): CompanyPrivateProductionExecutorConfigV1 {
  if (!record(input) || !exact(input, ['schemaVersion', 'capabilityId', 'capabilityRegistryVersion', 'capabilityRegistryDigest', 'productionExecutionEnabled', 'killSwitchPath', 'workSpecDirectory', 'resultDirectory', 'journalDirectory', 'adapterPath']) || input.schemaVersion !== 1 || input.capabilityId !== AUDITED_ADAPTER_ID || input.capabilityRegistryVersion !== AUDITED_CAPABILITY_REGISTRY_VERSION || input.capabilityRegistryDigest !== AUDITED_CAPABILITY_REGISTRY_DIGEST || typeof input.productionExecutionEnabled !== 'boolean' || typeof input.killSwitchPath !== 'string' || typeof input.workSpecDirectory !== 'string' || typeof input.resultDirectory !== 'string' || typeof input.journalDirectory !== 'string' || typeof input.adapterPath !== 'string') {
    throw new CompanyPrivateProductionExecutorError('Production executor configuration schema is invalid')
  }
  assertTrustedDirectory(dirname(input.adapterPath))
  if (executableDigest(input.adapterPath) !== AUDITED_HERMES_SAFE_READONLY_WRAPPER_SHA256) throw new CompanyPrivateProductionExecutorError('Production adapter digest does not match audited capability pin')
  assertTrustedDirectory(input.workSpecDirectory)
  assertTrustedDirectory(input.resultDirectory)
  assertTrustedDirectory(input.journalDirectory)
  readPrivateFile(input.killSwitchPath)
  return { schemaVersion: 1, capabilityId: AUDITED_ADAPTER_ID, capabilityRegistryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION, capabilityRegistryDigest: AUDITED_CAPABILITY_REGISTRY_DIGEST, productionExecutionEnabled: input.productionExecutionEnabled, killSwitchPath: input.killSwitchPath, workSpecDirectory: input.workSpecDirectory, resultDirectory: input.resultDirectory, journalDirectory: input.journalDirectory, adapterPath: input.adapterPath }
}

export function readCompanyPrivateProductionExecutorConfig(path: string): CompanyPrivateProductionExecutorConfigV1 {
  const bytes = readPrivateFile(path)
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString('utf8')) } catch { throw new CompanyPrivateProductionExecutorError('Production executor configuration is malformed') }
  if (Buffer.from(canonicalJson(parsed as JsonValue), 'utf8').compare(bytes) !== 0) throw new CompanyPrivateProductionExecutorError('Production executor configuration is not canonical')
  return validateCompanyPrivateProductionExecutorConfig(parsed)
}

function readWorkSpec(config: CompanyPrivateProductionExecutorConfigV1, digest: string): CompanyPrivateProductionWorkSpecV1 {
  if (!SHA256.test(digest)) throw new CompanyPrivateProductionExecutorError('Work spec digest is invalid')
  const bytes = readPrivateFile(join(config.workSpecDirectory, `${digest}.json`))
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new CompanyPrivateProductionExecutorError('Work spec bytes do not match their digest')
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString('utf8')) } catch { throw new CompanyPrivateProductionExecutorError('Work spec is malformed') }
  if (!record(parsed) || !exact(parsed, ['schemaVersion', 'capabilityId', 'taskId', 'operationId', 'workerId', 'nodeId', 'runId', 'taskInput']) || parsed.schemaVersion !== 1 || parsed.capabilityId !== config.capabilityId || typeof parsed.taskId !== 'string' || typeof parsed.operationId !== 'string' || typeof parsed.workerId !== 'string' || parsed.nodeId !== 'mac-studio' || typeof parsed.runId !== 'string' || Buffer.byteLength(canonicalJson(parsed.taskInput as JsonValue)) > 16 * 1024 || ![parsed.taskId, parsed.operationId, parsed.workerId, parsed.runId].every((value) => IDENTIFIER.test(value))) {
    throw new CompanyPrivateProductionExecutorError('Work spec schema is invalid')
  }
  if (Buffer.from(canonicalJson(parsed as JsonValue), 'utf8').compare(bytes) !== 0) throw new CompanyPrivateProductionExecutorError('Work spec bytes are not canonical')
  return parsed as CompanyPrivateProductionWorkSpecV1
}

function enabled(path: string): boolean { return readPrivateFile(path).toString('utf8') === 'enabled\n' }

export function createCompanyPrivateProductionExecutor(configPath: string, options: CompanyPrivateProductionExecutorOptions = {}) {
  const config = readCompanyPrivateProductionExecutorConfig(configPath)
  return async (request: Readonly<CompanyDispatchExecutionRequestV1>, permit: Readonly<CompanyDispatchOperationPermitV1>): Promise<CompanySandboxExecutionReceiptV1> => {
    if (!config.productionExecutionEnabled) throw new CompanyPrivateProductionExecutorError('Production execution is disabled')
    if (productionExecutorActive) throw new CompanyPrivateProductionExecutorError('Production executor is busy')
    productionExecutorActive = true
    try {
      const spec = readWorkSpec(config, request.workSpecDigest)
      if (permit.operationId !== request.operationId || permit.taskId !== request.taskId || spec.taskId !== request.taskId || spec.operationId !== request.operationId || spec.workerId !== permit.workerId || spec.nodeId !== permit.nodeId || spec.runId !== permit.runId || permit.workSpecDigest !== request.workSpecDigest) throw new CompanyPrivateProductionExecutorError('Work spec execution binding is invalid')
      assertTrustedDirectory(dirname(config.adapterPath))
      if (executableDigest(config.adapterPath) !== AUDITED_HERMES_SAFE_READONLY_WRAPPER_SHA256) throw new CompanyPrivateProductionExecutorError('Production adapter digest changed before spawn')
      if (!enabled(config.killSwitchPath)) throw new CompanyPrivateProductionExecutorError('Production execution is disabled by kill switch')
      return await runProcess(config, spec, request, permit, options)
    } finally { productionExecutorActive = false }
  }
}

function durableJson(directory: string, name: string, value: JsonValue): void {
  const target = join(directory, name)
  const temporary = join(directory, `.${name}.${process.pid}.tmp`)
  const descriptor = openSync(temporary, 'wx', 0o600)
  try { writeFileSync(descriptor, `${canonicalJson(value)}\n`); fsyncSync(descriptor) } finally { closeSync(descriptor) }
  renameSync(temporary, target)
  const directoryDescriptor = openSync(directory, 'r')
  try { fsyncSync(directoryDescriptor) } finally { closeSync(directoryDescriptor) }
}

async function runProcess(config: CompanyPrivateProductionExecutorConfigV1, spec: CompanyPrivateProductionWorkSpecV1, request: Readonly<CompanyDispatchExecutionRequestV1>, permit: Readonly<CompanyDispatchOperationPermitV1>, options: CompanyPrivateProductionExecutorOptions): Promise<CompanySandboxExecutionReceiptV1> {
  const workSpecDigest = request.workSpecDigest
  const operationId = spec.operationId
  const binding = { actionId: AUDITED_ADAPTER_ID, requestAction: request.action, workSpecDigest, requestDigest: permit.requestDigest, taskId: request.taskId, runId: permit.runId, workerId: permit.workerId, nodeId: permit.nodeId, claimId: permit.claimId, claimEpoch: permit.claimEpoch, permitIssuedAt: permit.issuedAt, permitExpiresAt: permit.expiresAt, permitSignature: permit.signature }
  const activeLock = join(config.journalDirectory, '.production-executor-active')
  try { mkdirSync(activeLock, { mode: 0o700 }) } catch { throw new CompanyPrivateProductionExecutorError('Production executor is busy') }
  const journalName = `${operationId}.${workSpecDigest}.json`
  try {
    const existing = readPrivateFile(join(config.journalDirectory, journalName))
    if (existing.length > 0) throw new CompanyPrivateProductionExecutorError('Existing execution requires operator reconciliation')
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || (error as NodeJS.ErrnoException).code !== 'ENOENT') { rmdirSync(activeLock); throw error }
  }
  try {
    durableJson(config.journalDirectory, journalName, { schemaVersion: 1, operationId, ...binding, state: 'started', startedAt: new Date().toISOString() })
    return await new Promise((resolvePromise, reject) => {
    const child = spawn(config.adapterPath, [], { cwd: dirname(config.adapterPath), env: { COMPANY_PRODUCTION_KILL_SWITCH: config.killSwitchPath }, shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = Buffer.alloc(0); let stderr = Buffer.alloc(0); let timedOut = false; let disabled = false; let overflow = false; let terminating = false; let settled = false; let killTimer: NodeJS.Timeout | undefined; let exitCode: number | null = null; let exitSignal: NodeJS.Signals | null = null
    const reconciliation = (reason: string) => {
      try { durableJson(config.journalDirectory, journalName, { schemaVersion: 1, operationId, ...binding, state: 'reconciliation-required', reconciliation: 'outcome-uncertain', reason, observedAt: new Date().toISOString() }) } catch {}
    }
    const finish = () => {
      if (settled) return
      settled = true
      const stdoutDigest = createHash('sha256').update(stdout).digest('hex')
      const stderrDigest = createHash('sha256').update(stderr).digest('hex')
      const outputDigest = createHash('sha256').update(canonicalJson({ code: exitCode, signal: exitSignal, stdoutDigest, stderrDigest } as JsonValue)).digest('hex')
      const succeeded = exitCode === 0 && !timedOut && !disabled && !overflow
      try {
        options.faultBeforeFinishPersistence?.()
        durableJson(config.resultDirectory, `${operationId}.${workSpecDigest}.json`, { schemaVersion: 1, operationId, ...binding, outcome: succeeded ? 'succeeded' : 'failed', resultCode: succeeded ? 'completed' : 'worker-failed', outputDigest, exitCode, exitSignal, timedOut, disabled, overflow, stdoutDigest, stderrDigest })
        durableJson(config.journalDirectory, journalName, { schemaVersion: 1, operationId, ...binding, state: 'finished', reconciliation: disabled ? 'cancelled-uncertain' : timedOut || overflow ? 'failed-deterministic' : 'terminal', finishedAt: new Date().toISOString(), outputDigest })
      } catch {
        reconciliation('finish-persistence-failed')
        reject(new CompanyPrivateProductionExecutorError('Execution outcome persistence failed; operator reconciliation is required'))
        return
      }
      if (disabled) { reject(new CompanyPrivateProductionExecutorError('Execution cancelled by kill switch; outcome is uncertain')); return }
      resolvePromise({ schemaVersion: 1, operationId, idempotencyKey: operationId, outcome: succeeded ? 'succeeded' : 'failed', resultCode: succeeded ? 'completed' : 'worker-failed', outputDigest })
    }
    const terminate = () => {
      if (terminating) return
      terminating = true
      try { process.kill(-child.pid!, 'SIGTERM') } catch {}
      killTimer = setTimeout(() => {
        try { process.kill(-child.pid!, 'SIGKILL') } catch {}
        killTimer = undefined
        if (exitCode !== null || exitSignal !== null) finish()
      }, ADAPTER_TERMINATION_GRACE_MS)
    }
    const capture = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      if (stdout.length + stderr.length + chunk.length > MAX_CAPTURE_BYTES) { overflow = true; terminate(); return }
      if (stream === 'stdout') stdout = Buffer.concat([stdout, chunk]); else stderr = Buffer.concat([stderr, chunk])
    }
    child.stdout.on('data', (chunk: Buffer) => capture('stdout', chunk)); child.stderr.on('data', (chunk: Buffer) => capture('stderr', chunk))
    const timeout = setTimeout(() => { timedOut = true; terminate() }, ADAPTER_TIMEOUT_MS)
    const killPoll = setInterval(() => { try { if (!enabled(config.killSwitchPath)) { disabled = true; terminate() } } catch { disabled = true; terminate() } }, 10)
    child.once('error', () => { clearTimeout(timeout); if (killTimer) clearTimeout(killTimer); clearInterval(killPoll); if (!settled) { settled = true; reconciliation('spawn-error'); reject(new CompanyPrivateProductionExecutorError('Production executable spawn failed; operator reconciliation is required')) } })
    child.once('close', (code, signal) => {
      clearTimeout(timeout)
      clearInterval(killPoll)
      exitCode = code
      exitSignal = signal
      if (!terminating || !killTimer) finish()
    })
    child.stdin.end(canonicalJson(spec as unknown as JsonValue), 'utf8')
    })
  } finally { rmdirSync(activeLock) }
}
