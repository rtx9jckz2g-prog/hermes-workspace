import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from './company-board-paths'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import {
  CompanyRoleRunReceiptAdapter,
  InvalidCompanyRoleRunReceiptError,
  validateCompanyRoleRunReceipt,
  validateCompanyRoleRunSequence,
  validateCompanyRoleWrapperProvenance,
} from './company-role-run-receipt'
import type {
  CompanyRoleRunReceipt,
  CompanyRoleRunStep,
} from './company-role-run-receipt'

const TASK_ID = 'MINI-TEAM-004-REAL-001'
const RUN_ID = 'mini-real-roles-001'

function receipt(
  receiptId: string,
  workerId: string,
  step: CompanyRoleRunStep,
  revision: number,
  artifactRefs: Array<string> = [],
  reason: string | null = null,
): CompanyRoleRunReceipt {
  const receiptOrder = Number.parseInt(receiptId.slice(0, 2), 10)
  const occurredAt = Number.isNaN(receiptOrder)
    ? '2026-07-16T02:00:00.000Z'
    : new Date(
        Date.parse('2026-07-16T02:00:00.000Z') + receiptOrder * 1_000,
      ).toISOString()
  return {
    schemaVersion: 1,
    receiptId,
    workerId,
    taskId: TASK_ID,
    runId: RUN_ID,
    step,
    revision,
    outcome: 'succeeded',
    occurredAt,
    artifactRefs,
    reason,
  }
}

function fiveRoleReceipts(): Array<CompanyRoleRunReceipt> {
  return [
    receipt('00-mini-create', 'mini', 'mini-create', 0),
    receipt('01-builder-start', 'builder-mini', 'builder-start', 0),
    receipt('02-builder-submit', 'builder-mini', 'builder-submit', 0, ['commit:builder-r0']),
    receipt('03-reviewer-rework', 'reviewer-mini', 'reviewer-rework', 1, ['receipt:review-r0'], 'Require explicit replay evidence'),
    receipt('04-mini-pm-rework', 'mini', 'mini-pm-rework', 1, [], 'Require explicit replay evidence'),
    receipt('05-research', 'researcher-mini', 'researcher-evidence', 1, ['research:primary-source']),
    receipt('06-builder-resubmit', 'builder-mini', 'builder-resubmit', 1, ['commit:builder-r1']),
    receipt('07-reviewer-approve', 'reviewer-mini', 'reviewer-approve', 1, ['receipt:review-r1']),
    receipt('08-mini-pm-approve', 'mini', 'mini-pm-approve', 1),
    receipt('09-qa', 'qa-mini', 'qa-evidence', 1, ['test:focused-pass']),
    receipt('10-km', 'km-mini', 'km-lineage', 1, ['kanban:MINI-TEAM-004']),
    receipt('11-mini-final', 'mini', 'mini-final-approve', 1, ['receipt:mini-final']),
  ]
}

function wrapperProvenance(receipts: Array<CompanyRoleRunReceipt>) {
  const bindings = [
    ['builder-submit', 'builder-mini', 'builder:task'],
    ['reviewer-rework', 'reviewer-mini', 'reviewer:gate'],
    ['researcher-evidence', 'researcher-mini', 'researcher:quick'],
    ['builder-resubmit', 'builder-mini', 'builder:task'],
    ['reviewer-approve', 'reviewer-mini', 'reviewer:gate'],
    ['qa-evidence', 'qa-mini', 'qa:smoke'],
    ['km-lineage', 'km-mini', 'km:health'],
  ] as const
  return {
    schemaVersion: 1,
    taskId: TASK_ID,
    runId: RUN_ID,
    executions: bindings.map(([step, workerId, wrapperId]) => {
      const boundReceipt = receipts.find((entry) => entry.step === step)
      if (!boundReceipt) throw new Error(`missing test receipt ${step}`)
      return {
        step,
        workerId,
        wrapperId,
        runtime: workerId === 'builder-mini' ? 'Codex CLI' : 'Hermes',
        model:
          workerId === 'builder-mini'
            ? 'gpt-5.5'
            : workerId === 'km-mini'
              ? 'gpt-5.6-luna'
              : 'gpt-5.6-terra',
        provider: 'openai-codex',
        nodeId: 'mini',
        exitCode: 0,
        outputBytes: 128,
        completedAt: boundReceipt.occurredAt,
        artifactRef: boundReceipt.artifactRefs[0],
      }
    }),
  }
}

describe('CompanyRoleRunReceiptAdapter', () => {
  it('emits and ingests a real-receipt-shaped five-role sequence with idempotent replay', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-role-run-'))
    const paths = getCompanyBoardPaths(root)
    const hostStore = new CompanyHostControlStore(paths.hostControl)
    hostStore.claim('mac-studio', 1_000, 5_000)
    const adapter = new CompanyRoleRunReceiptAdapter(root)
    const receipts = fiveRoleReceipts()

    adapter.emitSequence(receipts, wrapperProvenance(receipts))
    expect(adapter.pending()).toHaveLength(20)
    expect(new Set(adapter.pending().map((intent) => intent.actorId))).toEqual(
      new Set(['mini', 'builder-mini', 'reviewer-mini', 'researcher-mini', 'qa-mini', 'km-mini']),
    )

    const writer = new CompanyEventWriter(root, hostStore, 'mac-studio', 1)
    const events = adapter.ingest(writer, 1_100)
    expect(events).toHaveLength(20)
    expect(events.at(-1)).toMatchObject({
      actorId: 'mini',
      eventType: 'review.approved',
      payload: { stage: 'mini', revision: 1 },
    })
    expect(adapter.pending()).toEqual([])
    expect(readFileSync(paths.eventHistory, 'utf8').trim().split('\n')).toHaveLength(20)

    adapter.emitSequence(receipts, wrapperProvenance(receipts))
    expect(adapter.ingest(writer, 1_300)).toHaveLength(20)
    expect(readFileSync(paths.eventHistory, 'utf8').trim().split('\n')).toHaveLength(20)
  }, 10_000)

  it('creates only private signing keys for receipt workers', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-role-keys-'))
    const paths = getCompanyBoardPaths(root)
    const adapter = new CompanyRoleRunReceiptAdapter(root)
    const receipts = fiveRoleReceipts()
    adapter.emitSequence(receipts, wrapperProvenance(receipts))

    expect(statSync(join(paths.workerIntentKeys, 'builder-mini.key')).mode & 0o777).toBe(0o600)
  })

  it('rejects wrong role-step binding, unknown fields and raw artifact paths', () => {
    const wrongWorker = receipt('x', 'qa-mini', 'reviewer-approve', 1)
    expect(() => validateCompanyRoleRunReceipt(wrongWorker)).toThrow(/not authorized for step/)

    expect(() => validateCompanyRoleRunReceipt({ ...receipt('x', 'qa-mini', 'qa-evidence', 1, ['test:pass']), rawOutput: 'never persist' })).toThrow(/non-allowlisted fields/)

    const rawPath = receipt('x', 'qa-mini', 'qa-evidence', 1, ['/tmp/full-output.txt'])
    expect(() => validateCompanyRoleRunReceipt(rawPath)).toThrow(/bounded safe handles/)
  })

  it('rejects secret-like reasons and successful evidence steps without refs', () => {
    const secret = receipt('x', 'reviewer-mini', 'reviewer-rework', 1, ['receipt:review-secret'], 'token=must-not-persist')
    expect(() => validateCompanyRoleRunReceipt(secret)).toThrow(/secret-safe/)

    const missing = receipt('x', 'researcher-mini', 'researcher-evidence', 1)
    expect(() => validateCompanyRoleRunReceipt(missing)).toThrow(/requires an artifact/)
  })

  it('turns failed or timeout receipts into blocked heartbeat only, never approval', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-role-failed-'))
    const adapter = new CompanyRoleRunReceiptAdapter(root)
    const failed = {
      ...receipt('failed-review', 'reviewer-mini', 'reviewer-approve', 1),
      outcome: 'timeout' as const,
      reason: 'Bounded wrapper timed out',
    }
    const emitted = adapter.emit(failed)

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({
      actorId: 'reviewer-mini',
      eventType: 'worker.heartbeat',
      payload: { status: 'blocked' },
    })
  })

  it('rejects a successful receipt outside the complete sequence boundary', () => {
    const adapter = new CompanyRoleRunReceiptAdapter(
      mkdtempSync(join(tmpdir(), 'company-role-partial-')),
    )
    expect(() => adapter.emit(fiveRoleReceipts().at(-1))).toThrow(
      /complete role-run sequence/,
    )
    expect(adapter.pending()).toEqual([])
  })

  it('requires bound wrapper provenance and atomically rejects duplicate intent IDs', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-role-atomic-'))
    const adapter = new CompanyRoleRunReceiptAdapter(root)
    const receipts = fiveRoleReceipts()

    expect(() => adapter.emitSequence(receipts, undefined)).toThrow(
      /wrapper provenance must be an object/,
    )
    expect(adapter.pending()).toEqual([])

    const forgedProvenance = wrapperProvenance(receipts)
    forgedProvenance.executions[0] = {
      ...forgedProvenance.executions[0],
      artifactRef: 'artifact:forged',
    }
    expect(() => adapter.emitSequence(receipts, forgedProvenance)).toThrow(
      /does not match receipt evidence/,
    )
    expect(adapter.pending()).toEqual([])

    const duplicateIds = fiveRoleReceipts()
    duplicateIds[1] = {
      ...duplicateIds[1],
      receiptId: duplicateIds[0].receiptId,
    }
    expect(() =>
      adapter.emitSequence(duplicateIds, wrapperProvenance(duplicateIds)),
    ).toThrow(/duplicate intent IDs/)
    expect(adapter.pending()).toEqual([])
  })

  it('rejects unknown, uncertified or malformed receipt identities', () => {
    const unknown = receipt('x', 'ghost-mini', 'qa-evidence', 1, ['test:pass'])
    expect(() => validateCompanyRoleRunReceipt(unknown)).toThrow(InvalidCompanyRoleRunReceiptError)

    const malformed = receipt('not allowed', 'qa-mini', 'qa-evidence', 1, ['test:pass'])
    expect(() => validateCompanyRoleRunReceipt(malformed)).toThrow(/receiptId is invalid/)
  })

  it('requires the exact coherent revision chain before certifying a role run', () => {
    expect(validateCompanyRoleRunSequence(fiveRoleReceipts())).toHaveLength(12)

    const wrongRevision = fiveRoleReceipts()
    wrongRevision[6] = { ...wrongRevision[6], revision: 2 }
    expect(() => validateCompanyRoleRunSequence(wrongRevision)).toThrow(/revision chain is incoherent/)

    const missingReviewerApproval = fiveRoleReceipts().filter(
      (entry) => entry.step !== 'reviewer-approve',
    )
    expect(() => validateCompanyRoleRunSequence(missingReviewerApproval)).toThrow(
      /exactly 12 ordered role receipts/,
    )

    const reordered = fiveRoleReceipts()
    ;[reordered[7], reordered[8]] = [reordered[8], reordered[7]]
    expect(() => validateCompanyRoleRunSequence(reordered)).toThrow(
      /sequence does not match/,
    )

    const backdatedApproval = fiveRoleReceipts()
    backdatedApproval[8] = {
      ...backdatedApproval[8],
      occurredAt: backdatedApproval[7].occurredAt,
    }
    expect(() => validateCompanyRoleRunSequence(backdatedApproval)).toThrow(
      /timestamps must be strictly increasing/,
    )

    const incompleteApproval = fiveRoleReceipts()
    incompleteApproval[7] = {
      ...incompleteApproval[7],
      outcome: 'timeout',
      reason: 'Bounded reviewer timed out',
    }
    expect(() => validateCompanyRoleRunSequence(incompleteApproval)).toThrow(
      /cannot certify failed or timeout receipts/,
    )
  })

  it('binds secret-safe wrapper provenance to exact receipt evidence', () => {
    const receipts = fiveRoleReceipts()
    const provenance = wrapperProvenance(receipts)
    expect(validateCompanyRoleWrapperProvenance(provenance, receipts)).toEqual(
      provenance,
    )

    const wrongArtifact = structuredClone(provenance)
    wrongArtifact.executions[0].artifactRef = 'artifact:other-output'
    expect(() =>
      validateCompanyRoleWrapperProvenance(wrongArtifact, receipts),
    ).toThrow(/does not match receipt evidence/)

    expect(() =>
      validateCompanyRoleWrapperProvenance(
        { ...provenance, rawOutput: 'must not persist' },
        receipts,
      ),
    ).toThrow(/non-allowlisted fields/)
  })
})
