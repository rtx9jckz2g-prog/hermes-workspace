import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CompanyWorkerIntentConflictError,
  CompanyWorkerIntentSpool,
  InvalidCompanyWorkerIntentError,
  signCompanyWorkerIntent,
  validateCompanyWorkerIntent,
} from './company-worker-event-intent'
import type { UnsignedCompanyWorkerIntentV1 } from './company-worker-event-intent'

function transitionIntent(
  overrides: Partial<
    Extract<UnsignedCompanyWorkerIntentV1, { eventType: 'task.transitioned' }>
  > = {},
): Extract<UnsignedCompanyWorkerIntentV1, { eventType: 'task.transitioned' }> {
  return {
    schemaVersion: 1,
    intentId: 'intent-reviewer-001',
    companyId: 'minisoft-ai',
    workerId: 'reviewer-mini',
    actorId: 'reviewer-mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: 'cert-reviewer-001',
    runId: 'run-reviewer-001',
    occurredAt: '2026-07-12T02:17:00.000Z',
    eventType: 'task.transitioned',
    payload: {
      from: 'pm_review',
      to: 'rework',
      revision: 1,
      reason: 'Authority commit was not serialized with lease mutation',
    },
    ...overrides,
  }
}

describe('CompanyWorkerIntentSpool', () => {
  it('does not fabricate worker activity when no intent was emitted', () => {
    const spool = new CompanyWorkerIntentSpool(
      mkdtempSync(join(tmpdir(), 'company-worker-intent-empty-')),
    )
    expect(spool.pending()).toEqual([])
  })

  it('durably spools a certified worker intent with private permissions', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-intent-'))
    const spool = new CompanyWorkerIntentSpool(root)
    const intent = signCompanyWorkerIntent(transitionIntent())
    expect(spool.enqueue(intent)).toEqual(intent)
    expect(spool.pending()).toEqual([intent])
    expect(
      statSync(join(root, 'pending', `${intent.intentId}.json`)).mode & 0o777,
    ).toBe(0o600)
  })

  it('rejects unknown or uncertified workers and non-allowlisted payloads', () => {
    expect(() =>
      signCompanyWorkerIntent(
        transitionIntent({
          workerId: 'not-registered',
          actorId: 'not-registered',
        }),
      ),
    ).toThrow(InvalidCompanyWorkerIntentError)

    expect(() =>
      signCompanyWorkerIntent(
        transitionIntent({
          payload: {
            from: 'pm_review',
            to: 'rework',
            revision: 1,
            reason: 'rework',
            rawPrompt: 'must never enter durable state',
          } as never,
        }),
      ),
    ).toThrow(InvalidCompanyWorkerIntentError)
  })

  it('rejects checksum tampering and conflicting reuse of an intent ID', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-intent-conflict-'))
    const spool = new CompanyWorkerIntentSpool(root)
    const first = signCompanyWorkerIntent(transitionIntent())
    spool.enqueue(first)

    const tampered = {
      ...first,
      payload: { ...first.payload, reason: 'different after signing' },
    }
    expect(() => validateCompanyWorkerIntent(tampered)).toThrow(
      InvalidCompanyWorkerIntentError,
    )

    const conflict = signCompanyWorkerIntent(
      transitionIntent({
        payload: {
          from: 'pm_review',
          to: 'rework',
          revision: 1,
          reason: 'different valid content',
        },
      }),
    )
    expect(() => spool.enqueue(conflict)).toThrow(
      CompanyWorkerIntentConflictError,
    )
  })

  it('acknowledges an intent idempotently', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-intent-ack-'))
    const spool = new CompanyWorkerIntentSpool(root)
    const intent = signCompanyWorkerIntent(transitionIntent())
    spool.enqueue(intent)
    spool.acknowledge(intent.intentId)
    spool.acknowledge(intent.intentId)
    expect(spool.pending()).toEqual([])
    expect(
      statSync(join(root, 'acknowledged', `${intent.intentId}.json`)).mode &
        0o777,
    ).toBe(0o600)
  })
})
