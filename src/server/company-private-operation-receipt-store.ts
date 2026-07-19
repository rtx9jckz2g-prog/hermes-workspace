import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'

import {
  validateCompanyDispatchExecutionRequest,
  validateCompanySandboxExecutionReceipt,
} from './company-dispatch-operation-adapter'
import type {
  CompanyDispatchExecutionRequestV1,
  CompanyDispatchOperationPermitV1,
  CompanySandboxExecutionReceiptV1,
} from './company-dispatch-operation-adapter'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/
const MAX_RECEIPT_BYTES = 2 * 1024
const MAX_CLAIM_BYTES = 2 * 1024
const RECEIPT_DIRECTORY = 'company-board/private-operation-receipts'

export class CompanyPrivateOperationReceiptStoreError extends Error {}
export class CompanyPrivateOperationReceiptConflictError extends CompanyPrivateOperationReceiptStoreError {}

export type CompanyPrivateOperationExecutionClaimV1 = {
  schemaVersion: 1
  operationId: string
  requestDigest: string
  requestAction: 'company-task-run'
  workSpecDigest: string
  taskId: string
  runId: string
  workerId: string
  nodeId: string
  claimId: string
  claimEpoch: number
  permitIssuedAt: string
  permitExpiresAt: string
  permitSignature: string
}

export type CompanyPrivateOperationClaimResult =
  | { status: 'acquired'; claim: CompanyPrivateOperationExecutionClaimV1 }
  | { status: 'reconciliation-required' }
  | { status: 'completed'; receipt: CompanySandboxExecutionReceiptV1 }

export type CompanyPrivateOperationReceiptStoreOptions = {
  faultAfterReceiptTempFsync?: () => void
  faultBeforeFinishPersistence?: () => void
}

function assertSafeMacAcl(path: string, allowStandardAncestorDeny = false): void {
  if (process.platform !== 'darwin') return
  // The same-UID owner is the trusted administrative boundary. Ancestors may
  // carry only macOS's standard deny-delete entry; every other ACL is rejected.
  let output: string
  try {
    output = execFileSync('/bin/ls', ['-ldeb', path], {
      encoding: 'utf8',
      env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' },
      maxBuffer: 16 * 1024,
      timeout: 1_000,
    })
  } catch {
    throw new CompanyPrivateOperationReceiptStoreError(
      'Operation receipt ACL inspection failed',
    )
  }
  const lines = output.trimEnd().split('\n')
  const permissionToken = lines[0]?.trimStart().split(/\s+/, 1)[0] ?? ''
  const aclEntries = lines.slice(1).filter((line) => /^\s*\d+:/.test(line))
  const onlyStandardAncestorDeny =
    allowStandardAncestorDeny &&
    aclEntries.length > 0 &&
    aclEntries.every((line) =>
      /^\s*\d+:\s+(?:group:everyone|ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C) deny delete(?: inherited)?\s*$/.test(line),
    )
  if (
    (permissionToken.endsWith('+') || aclEntries.length > 0) &&
    !onlyStandardAncestorDeny
  ) {
    throw new CompanyPrivateOperationReceiptStoreError(
      'Operation receipt paths must not carry unsafe macOS ACL entries',
    )
  }
}

function assertTrustedPathComponents(path: string): void {
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null
  const components = path.split(sep).filter(Boolean)
  let current: string = sep
  for (const component of ['', ...components]) {
    if (component !== '') current = join(current, component)
    const stat = lstatSync(current)
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o022) !== 0 ||
      (currentUid !== null && stat.uid !== 0 && stat.uid !== currentUid)
    ) {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt path components must be trusted directories',
      )
    }
    assertSafeMacAcl(current, current !== path)
  }
}

function assertPrivateDirectory(path: string): void {
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  ) {
    throw new CompanyPrivateOperationReceiptStoreError(
      'Operation receipt directory must be a private real directory',
    )
  }
  assertSafeMacAcl(path, true)
}

function ensurePrivateDirectory(path: string): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new CompanyPrivateOperationReceiptStoreError(
      'Operation receipt directory must be a real directory',
    )
  }
  chmodSync(path, 0o700)
  assertPrivateDirectory(path)
}

function fsyncDirectory(path: string): void {
  const descriptor = openSync(path, 'r')
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function clearReconciliation(claimDirectory: string): void {
  const path = join(claimDirectory, 'reconciliation.json')
  if (existsSync(path)) { unlinkSync(path); fsyncDirectory(claimDirectory) }
}

function persistBoundedJson(path: string, value: unknown, maximumBytes = MAX_CLAIM_BYTES): void {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8')
  if (bytes.length > maximumBytes) throw new CompanyPrivateOperationReceiptStoreError('Operation journal exceeds bounded size')
  const temporary = `${path}.${randomUUID()}.tmp`; let descriptor = -1
  try { descriptor = openSync(temporary, 'wx', 0o600); writeFileSync(descriptor, bytes); fsyncSync(descriptor) } finally { if (descriptor >= 0) closeSync(descriptor) }
  renameSync(temporary, path); fsyncDirectory(resolve(path, '..'))
}

function validateOperationId(operationId: string): void {
  if (!IDENTIFIER.test(operationId)) {
    throw new CompanyPrivateOperationReceiptStoreError(
      'Operation receipt ID is invalid',
    )
  }
}

function sameReceipt(
  left: CompanySandboxExecutionReceiptV1,
  right: CompanySandboxExecutionReceiptV1,
): boolean {
  return (
    left.operationId === right.operationId &&
    left.idempotencyKey === right.idempotencyKey &&
    left.outcome === right.outcome &&
    left.resultCode === right.resultCode &&
    left.outputDigest === right.outputDigest
  )
}

function executionClaim(
  requestInput: Readonly<CompanyDispatchExecutionRequestV1>,
  permit: Readonly<CompanyDispatchOperationPermitV1>,
): CompanyPrivateOperationExecutionClaimV1 {
  const request = validateCompanyDispatchExecutionRequest(requestInput)
  const values = [
    request.operationId,
    request.taskId,
    permit.runId,
    permit.workerId,
    permit.nodeId,
    permit.claimId,
  ]
  if (
    values.some((value) => !IDENTIFIER.test(value)) ||
    !SHA256.test(permit.requestDigest) ||
    !SHA256.test(permit.signature) ||
    typeof permit.issuedAt !== 'string' ||
    typeof permit.expiresAt !== 'string' ||
    !Number.isSafeInteger(permit.claimEpoch) ||
    permit.claimEpoch < 1 ||
    permit.operationId !== request.operationId ||
    permit.taskId !== request.taskId ||
    permit.workSpecDigest !== request.workSpecDigest
  ) {
    throw new CompanyPrivateOperationReceiptStoreError(
      'Operation execution claim binding is invalid',
    )
  }
  return {
    schemaVersion: 1,
    operationId: request.operationId,
    requestDigest: permit.requestDigest,
    requestAction: request.action,
    workSpecDigest: request.workSpecDigest,
    taskId: request.taskId,
    runId: permit.runId,
    workerId: permit.workerId,
    nodeId: permit.nodeId,
    claimId: permit.claimId,
    claimEpoch: permit.claimEpoch,
    permitIssuedAt: permit.issuedAt,
    permitExpiresAt: permit.expiresAt,
    permitSignature: permit.signature,
  }
}

function sameClaim(left: CompanyPrivateOperationExecutionClaimV1, right: CompanyPrivateOperationExecutionClaimV1): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function readClaimFile(claimDirectory: string): CompanyPrivateOperationExecutionClaimV1 {
  const path = join(claimDirectory, 'claim.json')
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 2 || stat.size > MAX_CLAIM_BYTES || (stat.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) throw new CompanyPrivateOperationReceiptStoreError('Operation execution claim integrity is invalid')
  assertSafeMacAcl(path)
  let value: unknown
  try { value = JSON.parse(readFileSync(path, 'utf8')) } catch { throw new CompanyPrivateOperationReceiptStoreError('Operation execution claim is malformed') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CompanyPrivateOperationReceiptStoreError('Operation execution claim is invalid')
  const record = value as Record<string, unknown>
  const expectedKeys = ['schemaVersion','operationId','requestDigest','requestAction','workSpecDigest','taskId','runId','workerId','nodeId','claimId','claimEpoch','permitIssuedAt','permitExpiresAt','permitSignature'].sort()
  if (Object.keys(record).sort().join(',') !== expectedKeys.join(',') || record.schemaVersion !== 1) throw new CompanyPrivateOperationReceiptStoreError('Operation execution claim is invalid')
  return record as unknown as CompanyPrivateOperationExecutionClaimV1
}

export class CompanyPrivateOperationReceiptStore {
  private readonly directory: string
  private readonly options: CompanyPrivateOperationReceiptStoreOptions

  constructor(
    stateDir: string,
    options: CompanyPrivateOperationReceiptStoreOptions = {},
  ) {
    if (
      !isAbsolute(stateDir) ||
      stateDir.length > 1_024 ||
      [...stateDir].some((character) => {
        const code = character.charCodeAt(0)
        return code <= 31 || code === 127
      }) ||
      resolve(stateDir) !== stateDir ||
      !existsSync(stateDir)
    ) {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt state directory must be an existing physical path',
      )
    }
    assertTrustedPathComponents(stateDir)
    if (realpathSync.native(stateDir) !== stateDir) {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt state directory must not traverse symbolic links',
      )
    }
    assertPrivateDirectory(stateDir)
    const companyDirectory = join(stateDir, 'company-board')
    ensurePrivateDirectory(companyDirectory)
    this.directory = join(stateDir, RECEIPT_DIRECTORY)
    ensurePrivateDirectory(this.directory)
    this.options = options
  }

  read(operationId: string): CompanySandboxExecutionReceiptV1 | null {
    validateOperationId(operationId)
    assertPrivateDirectory(this.directory)
    const path = join(this.directory, `${operationId}.json`)
    if (!existsSync(path)) return null
    const stat = lstatSync(path)
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.size < 2 ||
      stat.size > MAX_RECEIPT_BYTES ||
      (stat.mode & 0o077) !== 0 ||
      (typeof process.getuid === 'function' && stat.uid !== process.getuid())
    ) {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt file integrity is invalid',
      )
    }
    assertSafeMacAcl(path)
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
    } catch {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt file is malformed',
      )
    }
    return validateCompanySandboxExecutionReceipt(raw, operationId)
  }

  readBound(
    request: Readonly<CompanyDispatchExecutionRequestV1>,
    permit: Readonly<CompanyDispatchOperationPermitV1>,
  ): CompanySandboxExecutionReceiptV1 | null {
    const incoming = executionClaim(request, permit)
    const completed = this.read(incoming.operationId)
    if (completed === null) return null
    const claimDirectory = join(
      this.directory,
      `${incoming.operationId}.executing`,
    )
    assertPrivateDirectory(claimDirectory)
    if (existsSync(join(claimDirectory, 'reconciliation.json'))) {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt requires reconciliation before replay',
      )
    }
    const persisted = readClaimFile(claimDirectory)
    if (!sameClaim(persisted, incoming)) {
      throw new CompanyPrivateOperationReceiptConflictError(
        'Operation terminal replay claim binding conflicts',
      )
    }
    return completed
  }

  claim(
    request: Readonly<CompanyDispatchExecutionRequestV1>,
    permit: Readonly<CompanyDispatchOperationPermitV1>,
  ): CompanyPrivateOperationClaimResult {
    const claim = executionClaim(request, permit)
    assertPrivateDirectory(this.directory)
    const claimDirectory = join(this.directory, `${claim.operationId}.executing`)
    if (existsSync(claimDirectory)) {
      assertPrivateDirectory(claimDirectory)
      const persisted = readClaimFile(claimDirectory)
      if (!sameClaim(persisted, claim)) throw new CompanyPrivateOperationReceiptConflictError('Operation execution claim conflicts with incoming request or permit')
    }
    if (existsSync(join(claimDirectory, 'reconciliation.json'))) return { status: 'reconciliation-required' }
    const completed = this.read(claim.operationId)
    if (completed !== null) return { status: 'completed', receipt: completed }
    try {
      mkdirSync(claimDirectory, { mode: 0o700 })
      assertPrivateDirectory(claimDirectory)
      fsyncDirectory(this.directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        assertPrivateDirectory(claimDirectory)
        const persisted = readClaimFile(claimDirectory)
        if (!sameClaim(persisted, claim)) throw new CompanyPrivateOperationReceiptConflictError('Operation execution claim conflicts with incoming request or permit')
        const raced = this.read(claim.operationId)
        if (raced !== null) return { status: 'completed', receipt: raced }
        const reconciliationPath = join(claimDirectory, 'reconciliation.json')
        if (!existsSync(reconciliationPath)) persistBoundedJson(reconciliationPath, { schemaVersion: 1, operationId: claim.operationId, outcome: 'uncertain', disposition: 'operator-reconciliation-required', observedAt: new Date().toISOString() })
        return { status: 'reconciliation-required' }
      }
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation execution claim could not be created',
      )
    }

    const claimBytes = Buffer.from(`${JSON.stringify(claim)}\n`, 'utf8')
    if (claimBytes.byteLength > MAX_CLAIM_BYTES) {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation execution claim exceeds bounded size',
      )
    }
    const temporaryPath = join(claimDirectory, `.${randomUUID()}.tmp`)
    const finalPath = join(claimDirectory, 'claim.json')
    let descriptor = -1
    try {
      descriptor = openSync(temporaryPath, 'wx', 0o600)
      writeFileSync(descriptor, claimBytes)
      fsyncSync(descriptor)
      chmodSync(temporaryPath, 0o600)
    } catch {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation execution claim could not be persisted',
      )
    } finally {
      if (descriptor >= 0) closeSync(descriptor)
    }
    renameSync(temporaryPath, finalPath)
    persistBoundedJson(join(claimDirectory, 'lifecycle.json'), { schemaVersion: 1, operationId: claim.operationId, state: 'started', claimId: claim.claimId, claimEpoch: claim.claimEpoch })
    fsyncDirectory(claimDirectory)
    fsyncDirectory(this.directory)
    return { status: 'acquired', claim }
  }

  persistClaimed(input: unknown, request: Readonly<CompanyDispatchExecutionRequestV1>, permit: Readonly<CompanyDispatchOperationPermitV1>): CompanySandboxExecutionReceiptV1 {
    const operationId =
      typeof input === 'object' && input !== null && !Array.isArray(input)
        ? (input as { operationId?: unknown }).operationId
        : null
    const receipt = validateCompanySandboxExecutionReceipt(
      input,
      typeof operationId === 'string' ? operationId : '',
    )
    validateOperationId(receipt.operationId)
    assertPrivateDirectory(this.directory)
    const claimDirectory = join(
      this.directory,
      `${receipt.operationId}.executing`,
    )
    assertPrivateDirectory(claimDirectory)
    const incomingClaim = executionClaim(request, permit)
    const persistedClaim = readClaimFile(claimDirectory)
    if (receipt.operationId !== incomingClaim.operationId || !sameClaim(persistedClaim, incomingClaim)) throw new CompanyPrivateOperationReceiptConflictError('Operation terminal receipt claim binding conflicts')
    const existing = this.read(receipt.operationId)
    if (existing !== null) {
      if (!sameReceipt(existing, receipt)) {
        throw new CompanyPrivateOperationReceiptConflictError(
          'Operation receipt conflicts with persisted outcome',
        )
      }
      persistBoundedJson(join(claimDirectory, 'lifecycle.json'), { schemaVersion: 1, operationId: receipt.operationId, state: 'finished', outcome: receipt.outcome, resultCode: receipt.resultCode })
      clearReconciliation(claimDirectory)
      return existing
    }

    const path = join(this.directory, `${receipt.operationId}.json`)
    const temporaryPath = join(
      this.directory,
      `.${receipt.operationId}.${randomUUID()}.tmp`,
    )
    const bytes = Buffer.from(`${JSON.stringify(receipt)}\n`, 'utf8')
    if (bytes.byteLength > MAX_RECEIPT_BYTES) {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt exceeds bounded size',
      )
    }
    let descriptor = -1
    try {
      descriptor = openSync(temporaryPath, 'wx', 0o600)
      writeFileSync(descriptor, bytes)
      fsyncSync(descriptor)
      chmodSync(temporaryPath, 0o600)
      this.options.faultAfterReceiptTempFsync?.()
    } catch {
      throw new CompanyPrivateOperationReceiptStoreError(
        'Operation receipt could not be durably staged',
      )
    } finally {
      if (descriptor >= 0) closeSync(descriptor)
    }
    if (existsSync(path)) {
      const raced = this.read(receipt.operationId)
      unlinkSync(temporaryPath)
      if (raced !== null && sameReceipt(raced, receipt)) {
        persistBoundedJson(join(claimDirectory, 'lifecycle.json'), { schemaVersion: 1, operationId: receipt.operationId, state: 'finished', outcome: receipt.outcome, resultCode: receipt.resultCode })
        clearReconciliation(claimDirectory)
        return raced
      }
      throw new CompanyPrivateOperationReceiptConflictError(
        'Operation receipt conflicts with concurrent persistence',
      )
    }
    renameSync(temporaryPath, path)
    fsyncDirectory(this.directory)
    try {
      this.options.faultBeforeFinishPersistence?.()
      persistBoundedJson(join(claimDirectory, 'lifecycle.json'), { schemaVersion: 1, operationId: receipt.operationId, state: 'finished', outcome: receipt.outcome, resultCode: receipt.resultCode })
      clearReconciliation(claimDirectory)
    } catch {
      try { persistBoundedJson(join(claimDirectory, 'reconciliation.json'), { schemaVersion: 1, operationId: receipt.operationId, outcome: 'uncertain', disposition: 'operator-reconciliation-required', observedAt: new Date().toISOString() }) } catch {}
      throw new CompanyPrivateOperationReceiptStoreError('Operation finish persistence failed; operator reconciliation is required')
    }
    return this.read(receipt.operationId) as CompanySandboxExecutionReceiptV1
  }
}
