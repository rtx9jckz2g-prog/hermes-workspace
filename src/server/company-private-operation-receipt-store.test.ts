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
    expect(store.claim(request(), permit()).status).toBe('reconciliation-required')
    expect(store.persistClaimed(receipt(), request(), permit())).toEqual(receipt())
    expect(store.persistClaimed(receipt(), request(), permit())).toEqual(receipt())
    expect(store.read(OPERATION_ID)).toEqual(receipt())
    expect(store.readBound(request(), permit())).toEqual(receipt())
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
    expect(serializedClaim).toContain('"permitSignature"')
    expect(serializedClaim).toContain('"permitIssuedAt"')
    expect(serializedClaim).toContain('"requestAction"')
    expect(serializedClaim).toContain('"workSpecDigest"')
    const serialized = readFileSync(path, 'utf8')
    expect(serialized).not.toContain('authorization')
    expect(serialized).not.toContain('signature')
    expect(serialized).not.toContain('workSpecDigest')
  })

  it('rejects a conflicting terminal receipt', () => {
    const root = privateStateRoot('operation-receipt-conflict-')
    const store = new CompanyPrivateOperationReceiptStore(root)
    expect(store.claim(request(), permit()).status).toBe('acquired')
    store.persistClaimed(receipt(), request(), permit())
    expect(() => store.persistClaimed(receipt('failed'), request(), permit())).toThrow(
      CompanyPrivateOperationReceiptConflictError,
    )
  })

  it('conflicts on every changed immutable request and permit field during terminal replay', () => {
    const cases: Array<[string, () => [CompanyDispatchExecutionRequestV1, CompanyDispatchOperationPermitV1]]> = [
      ['request action', () => [{ ...request(), action: 'forged' as 'company-task-run' }, permit()]],
      ['workSpecDigest', () => [{ ...request(), workSpecDigest: 'e'.repeat(64) }, { ...permit(), workSpecDigest: 'e'.repeat(64) }]],
      ['requestDigest', () => [request(), { ...permit(), requestDigest: 'e'.repeat(64) }]],
      ['taskId', () => [{ ...request(), taskId: 'TASK-OTHER' }, { ...permit(), taskId: 'TASK-OTHER' }]],
      ['runId', () => [request(), { ...permit(), runId: 'run-other' }]],
      ['workerId', () => [request(), { ...permit(), workerId: 'other-worker' }]],
      ['nodeId', () => [request(), { ...permit(), nodeId: 'mini' }]],
      ['claimId', () => [request(), { ...permit(), claimId: 'claim-other' }]],
      ['claimEpoch', () => [request(), { ...permit(), claimEpoch: 2 }]],
      ['issuedAt', () => [request(), { ...permit(), issuedAt: '2026-07-18T13:00:01.000Z' }]],
      ['expiresAt', () => [request(), { ...permit(), expiresAt: '2026-07-18T13:00:06.000Z' }]],
      ['signature', () => [request(), { ...permit(), signature: 'e'.repeat(64) }]],
    ]
    for (const [name, changed] of cases) {
      const root = privateStateRoot(`operation-receipt-replay-${name.replace(/[^a-z]/gi, '-')}-`)
      const store = new CompanyPrivateOperationReceiptStore(root)
      store.claim(request(), permit()); store.persistClaimed(receipt(), request(), permit())
      const [changedRequest, changedPermit] = changed()
      expect(() => store.claim(changedRequest, changedPermit), name).toThrow()
      expect(() => store.readBound(changedRequest, changedPermit), name).toThrow()
    }
  }, 20_000)

  it('leaves no partial final receipt and keeps execution fail-closed after a staging crash', () => {
    const root = privateStateRoot('operation-receipt-crash-')
    const crashing = new CompanyPrivateOperationReceiptStore(root, {
      faultAfterReceiptTempFsync: () => {
        throw new Error('simulated crash after temp fsync')
      },
    })
    expect(crashing.claim(request(), permit()).status).toBe('acquired')
    expect(() => crashing.persistClaimed(receipt(), request(), permit())).toThrow(
      CompanyPrivateOperationReceiptStoreError,
    )
    expect(crashing.read(OPERATION_ID)).toBeNull()

    const restarted = new CompanyPrivateOperationReceiptStore(root)
    expect(restarted.claim(request(), permit()).status).toBe('reconciliation-required')
    expect(restarted.read(OPERATION_ID)).toBeNull()
  })

  it('rejects finish persistence faults and reserves the operation for reconciliation', () => {
    const root = privateStateRoot('operation-receipt-finish-fault-')
    const store = new CompanyPrivateOperationReceiptStore(root, {
      faultBeforeFinishPersistence: () => { throw new Error('simulated finish fault') },
    })
    expect(store.claim(request(), permit()).status).toBe('acquired')
    expect(() => store.persistClaimed(receipt(), request(), permit())).toThrow('reconciliation')
    const restarted = new CompanyPrivateOperationReceiptStore(root)
    expect(restarted.claim(request(), permit()).status).toBe('reconciliation-required')
    expect(readFileSync(join(root, `company-board/private-operation-receipts/${OPERATION_ID}.executing/reconciliation.json`), 'utf8')).toContain('operator-reconciliation-required')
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
    store.persistClaimed(receipt(), request(), permit())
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

  it('allows only the standard macOS deny-delete ACL on an ancestor directory', () => {
    if (process.platform !== 'darwin') return
    const ancestor = privateStateRoot('operation-receipt-standard-ancestor-acl-')
    execFileSync('/bin/chmod', ['+a', 'group:everyone deny delete', ancestor])
    const state = join(ancestor, 'state')
    mkdirSync(state, { mode: 0o700 })
    expect(() => new CompanyPrivateOperationReceiptStore(state)).not.toThrow()
  })

  it('rejects public permissions and symlink receipt files', () => {
    const publicRoot = privateStateRoot('operation-receipt-public-')
    const publicStore = new CompanyPrivateOperationReceiptStore(publicRoot)
    publicStore.claim(request(), permit())
    publicStore.persistClaimed(receipt(), request(), permit())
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
