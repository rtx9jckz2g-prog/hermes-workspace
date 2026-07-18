import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  CompanyPrivateOperationReceiptConflictError,
  CompanyPrivateOperationReceiptStore,
  CompanyPrivateOperationReceiptStoreError,
} from './company-private-operation-receipt-store'
import type {
  CompanyDispatchExecutionRequestV1,
  CompanyDispatchOperationPermitV1,
  CompanySandboxExecutionReceiptV1,
} from './company-dispatch-operation-adapter'

const OPERATION_ID = 'operation-receipt-001'
const WORK_SPEC_DIGEST = 'a'.repeat(64)

function request(): CompanyDispatchExecutionRequestV1 {
  return {
    schemaVersion: 1,
    operationId: OPERATION_ID,
    taskId: 'TASK-RECEIPT-001',
    action: 'company-task-run',
    workSpecDigest: WORK_SPEC_DIGEST,
  }
}

function permit(): CompanyDispatchOperationPermitV1 {
  return {
    schemaVersion: 1,
    kind: 'company-dispatch-operation-permit',
    operationId: OPERATION_ID,
    taskId: 'TASK-RECEIPT-001',
    action: 'company-task-run',
    workSpecDigest: WORK_SPEC_DIGEST,
    requestDigest: 'b'.repeat(64),
    claimId: 'claim-receipt-001',
    claimEpoch: 1,
    workerId: 'mac-pm',
    nodeId: 'mac-studio',
    runId: 'run-receipt-001',
    issuedAt: '2026-07-18T13:00:00.000Z',
    expiresAt: '2026-07-18T13:00:05.000Z',
    signature: 'c'.repeat(64),
  }
}

function receipt(
  outcome: 'succeeded' | 'failed' = 'succeeded',
): CompanySandboxExecutionReceiptV1 {
  return {
    schemaVersion: 1,
    operationId: OPERATION_ID,
    idempotencyKey: OPERATION_ID,
    outcome,
    resultCode: outcome === 'succeeded' ? 'completed' : 'worker-failed',
    outputDigest: outcome === 'succeeded' ? 'd'.repeat(64) : null,
  }
}

function privateStateRoot(prefix: string): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
}

describe('private operation receipt store', () => {
  it('atomically claims, persists one bounded receipt and replays it exactly', () => {
    const root = privateStateRoot('operation-receipt-store-')
    const store = new CompanyPrivateOperationReceiptStore(root)
    expect(store.claim(request(), permit()).status).toBe('acquired')
    expect(store.claim(request(), permit()).status).toBe('busy')
    expect(store.persistClaimed(receipt())).toEqual(receipt())
    expect(store.persistClaimed(receipt())).toEqual(receipt())
    expect(store.read(OPERATION_ID)).toEqual(receipt())
    expect(store.claim(request(), permit())).toEqual({
      status: 'completed',
      receipt: receipt(),
    })

    const path = join(
      root,
      `company-board/private-operation-receipts/${OPERATION_ID}.json`,
    )
    expect(lstatSync(path).mode & 0o777).toBe(0o600)
    const claimPath = join(
      root,
      `company-board/private-operation-receipts/${OPERATION_ID}.executing/claim.json`,
    )
    expect(lstatSync(claimPath).mode & 0o777).toBe(0o600)
    const serializedClaim = readFileSync(claimPath, 'utf8')
    expect(serializedClaim).toContain('"requestDigest"')
    expect(serializedClaim).toContain('"claimEpoch":1')
    expect(serializedClaim).not.toContain('signature')
    expect(serializedClaim).not.toContain('issuedAt')
    const serialized = readFileSync(path, 'utf8')
    expect(serialized).not.toContain('authorization')
    expect(serialized).not.toContain('signature')
    expect(serialized).not.toContain('workSpecDigest')
  })

  it('rejects a conflicting terminal receipt', () => {
    const root = privateStateRoot('operation-receipt-conflict-')
    const store = new CompanyPrivateOperationReceiptStore(root)
    expect(store.claim(request(), permit()).status).toBe('acquired')
    store.persistClaimed(receipt())
    expect(() => store.persistClaimed(receipt('failed'))).toThrow(
      CompanyPrivateOperationReceiptConflictError,
    )
  })

  it('leaves no partial final receipt and keeps execution fail-closed after a staging crash', () => {
    const root = privateStateRoot('operation-receipt-crash-')
    const crashing = new CompanyPrivateOperationReceiptStore(root, {
      faultAfterReceiptTempFsync: () => {
        throw new Error('simulated crash after temp fsync')
      },
    })
    expect(crashing.claim(request(), permit()).status).toBe('acquired')
    expect(() => crashing.persistClaimed(receipt())).toThrow(
      CompanyPrivateOperationReceiptStoreError,
    )
    expect(crashing.read(OPERATION_ID)).toBeNull()

    const restarted = new CompanyPrivateOperationReceiptStore(root)
    expect(restarted.claim(request(), permit()).status).toBe('busy')
    expect(restarted.read(OPERATION_ID)).toBeNull()
  })

  it('rejects macOS ACLs on the state root and terminal receipt', () => {
    if (process.platform !== 'darwin') return
    const aclEntry = 'group:everyone allow add_file,delete,add_subdirectory'
    const root = privateStateRoot('operation-receipt-acl-root-')
    execFileSync('/bin/chmod', ['+a', aclEntry, root])
    expect(lstatSync(root).mode & 0o777).toBe(0o700)
    expect(() => new CompanyPrivateOperationReceiptStore(root)).toThrow(
      CompanyPrivateOperationReceiptStoreError,
    )

    const receiptRoot = privateStateRoot('operation-receipt-acl-file-')
    const store = new CompanyPrivateOperationReceiptStore(receiptRoot)
    store.claim(request(), permit())
    store.persistClaimed(receipt())
    const receiptPath = join(
      receiptRoot,
      `company-board/private-operation-receipts/${OPERATION_ID}.json`,
    )
    execFileSync('/bin/chmod', ['+a', 'group:everyone allow read', receiptPath])
    expect(lstatSync(receiptPath).mode & 0o777).toBe(0o600)
    expect(() => store.read(OPERATION_ID)).toThrow(
      CompanyPrivateOperationReceiptStoreError,
    )
  })

  it('rejects public permissions and symlink receipt files', () => {
    const publicRoot = privateStateRoot('operation-receipt-public-')
    const publicStore = new CompanyPrivateOperationReceiptStore(publicRoot)
    publicStore.claim(request(), permit())
    publicStore.persistClaimed(receipt())
    const publicPath = join(
      publicRoot,
      `company-board/private-operation-receipts/${OPERATION_ID}.json`,
    )
    chmodSync(publicPath, 0o644)
    expect(() => publicStore.read(OPERATION_ID)).toThrow(
      CompanyPrivateOperationReceiptStoreError,
    )

    const symlinkRoot = privateStateRoot('operation-receipt-link-')
    const symlinkStore = new CompanyPrivateOperationReceiptStore(symlinkRoot)
    const link = join(
      symlinkRoot,
      `company-board/private-operation-receipts/${OPERATION_ID}.json`,
    )
    symlinkSync(publicPath, link)
    expect(() => symlinkStore.read(OPERATION_ID)).toThrow(
      CompanyPrivateOperationReceiptStoreError,
    )

    const targetRoot = privateStateRoot('operation-state-target-')
    const targetState = join(targetRoot, 'state')
    mkdirSync(targetState, { mode: 0o755 })
    const linkContainer = privateStateRoot('operation-state-link-')
    const intermediateLink = join(linkContainer, 'linked-parent')
    symlinkSync(targetRoot, intermediateLink)
    const linkedState = join(intermediateLink, 'state')
    expect(() => new CompanyPrivateOperationReceiptStore(linkedState)).toThrow(
      CompanyPrivateOperationReceiptStoreError,
    )
    expect(lstatSync(targetState).mode & 0o777).toBe(0o755)
    expect(existsSync(join(targetState, 'company-board'))).toBe(false)
  })
})
