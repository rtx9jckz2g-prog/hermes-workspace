import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

import { CompanyPrivateOperationReceiptStore } from './company-private-operation-receipt-store'
import type { CompanyPrivateOperationExecutionClaimV1 } from './company-private-operation-receipt-store'
import type { CompanyDispatchExecutionRequestV1, CompanyDispatchOperationPermitV1, CompanySandboxExecutionReceiptV1 } from './company-dispatch-operation-adapter'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/
const BINDING_KEYS = ['requestAction','workSpecDigest','requestDigest','taskId','runId','workerId','nodeId','claimId','claimEpoch','permitIssuedAt','permitExpiresAt','permitSignature'] as const

export class CompanyPrivateOperationReconciliationError extends Error {}

function readPrivateJson(path: string): Record<string, unknown> {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.size < 2 || stat.size > 64 * 1024) throw new CompanyPrivateOperationReconciliationError('Reconciliation artifact integrity is invalid')
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value as Record<string, unknown>
  } catch { throw new CompanyPrivateOperationReconciliationError('Reconciliation artifact is malformed') }
}

function assertBinding(claim: CompanyPrivateOperationExecutionClaimV1, artifact: Record<string, unknown>): void {
  for (const key of BINDING_KEYS) if (artifact[key] !== claim[key]) throw new CompanyPrivateOperationReconciliationError(`Reconciliation binding mismatch: ${key}`)
  if (artifact.operationId !== claim.operationId || artifact.actionId !== 'hermes-safe-readonly-v1') throw new CompanyPrivateOperationReconciliationError('Reconciliation capability binding mismatch')
}

export function reconcileCompanyPrivateOperation(input: { stateDir: string; resultDirectory: string; journalDirectory: string; operationId: string; workSpecDigest: string }): CompanySandboxExecutionReceiptV1 {
  if (![input.stateDir, input.resultDirectory, input.journalDirectory].every((path) => isAbsolute(path) && resolve(path) === path) || !IDENTIFIER.test(input.operationId) || !SHA256.test(input.workSpecDigest)) throw new CompanyPrivateOperationReconciliationError('Reconciliation arguments are invalid')
  const claimPath = join(input.stateDir, 'company-board/private-operation-receipts', `${input.operationId}.executing`, 'claim.json')
  const claim = readPrivateJson(claimPath) as CompanyPrivateOperationExecutionClaimV1
  const result = readPrivateJson(join(input.resultDirectory, `${input.operationId}.${input.workSpecDigest}.json`))
  const journal = readPrivateJson(join(input.journalDirectory, `${input.operationId}.${input.workSpecDigest}.json`))
  assertBinding(claim, result); assertBinding(claim, journal)
  if (claim.workSpecDigest !== input.workSpecDigest || journal.state !== 'finished' || !['terminal', 'failed-deterministic'].includes(String(journal.reconciliation)) || result.disabled !== false || result.timedOut !== false && journal.reconciliation !== 'failed-deterministic' || (result.outcome !== 'succeeded' && result.outcome !== 'failed') || (result.resultCode !== 'completed' && result.resultCode !== 'worker-failed') || typeof result.outputDigest !== 'string' || !SHA256.test(result.outputDigest)) throw new CompanyPrivateOperationReconciliationError('Execution is not a fully bound deterministic terminal outcome; reconciliation remains required')
  if (journal.outputDigest !== result.outputDigest) throw new CompanyPrivateOperationReconciliationError('Terminal result and journal disagree')
  const request: CompanyDispatchExecutionRequestV1 = { schemaVersion: 1, operationId: claim.operationId, taskId: claim.taskId, action: claim.requestAction, workSpecDigest: claim.workSpecDigest }
  const permit: CompanyDispatchOperationPermitV1 = { schemaVersion: 1, kind: 'company-dispatch-operation-permit', operationId: claim.operationId, taskId: claim.taskId, action: claim.requestAction, workSpecDigest: claim.workSpecDigest, requestDigest: claim.requestDigest, claimId: claim.claimId, claimEpoch: claim.claimEpoch, workerId: claim.workerId, nodeId: claim.nodeId as 'mac-studio' | 'mini', runId: claim.runId, issuedAt: claim.permitIssuedAt, expiresAt: claim.permitExpiresAt, signature: claim.permitSignature }
  const receipt: CompanySandboxExecutionReceiptV1 = { schemaVersion: 1, operationId: claim.operationId, idempotencyKey: claim.operationId, outcome: result.outcome, resultCode: result.resultCode, outputDigest: result.outputDigest }
  return new CompanyPrivateOperationReceiptStore(input.stateDir).persistClaimed(receipt, request, permit)
}
