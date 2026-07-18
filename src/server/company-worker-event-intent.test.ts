import { createHmac } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CompanyWorkerIntentConflictError,
  CompanyWorkerIntentSpool,
  InvalidCompanyWorkerIntentError,
  createCompanyWorkerIntentKey,
  readCompanyWorkerIntentKey,
  signCompanyWorkerIntent,
  validateCompanyWorkerIntent,
} from './company-worker-event-intent'
import { canonicalJson } from './company-event-spool'
import type {
  CompanyWorkerIntent,
  UnsignedCompanyWorkerIntentV1,
  UnsignedCompanyWorkerIntentV2,
} from './company-worker-event-intent'

const TEST_KEY = Buffer.alloc(32, 7)
const MINI_KEY = Buffer.alloc(32, 9)
const BUILDER_KEY = Buffer.alloc(32, 11)
const MAC_KEY = Buffer.alloc(32, 13)

function transitionIntent(
  overrides: Partial<
    Extract<UnsignedCompanyWorkerIntentV1, { eventType: 'task.transitioned' }>
  > = {},
): Extract<UnsignedCompanyWorkerIntentV1, { eventType: 'task.transitioned' }> {
  return {
    schemaVersion: 1,
    intentId: 'intent-reviewer-001',
    companyId: 'minisoft-ai',
    workerId: 'builder-mini',
    actorId: 'builder-mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: 'cert-reviewer-001',
    runId: 'run-reviewer-001',
    occurredAt: '2026-07-12T02:17:00.000Z',
    eventType: 'task.transitioned',
    payload: {
      from: 'working',
      to: 'review_requested',
      revision: 0,
      reason: null,
    },
    ...overrides,
  }
}

function claimedMacIntent(
  overrides: Partial<
    Extract<UnsignedCompanyWorkerIntentV2, { eventType: 'task.transitioned' }>
  > = {},
): Extract<UnsignedCompanyWorkerIntentV2, { eventType: 'task.transitioned' }> {
  return {
    schemaVersion: 2,
    intentId: 'intent-mac-claimed-001',
    companyId: 'minisoft-ai',
    workerId: 'mac-pm',
    actorId: 'mac-pm',
    teamId: 'mac-studio',
    nodeId: 'mac-studio',
    taskId: 'TASK-001',
    runId: 'run-001',
    occurredAt: '2026-07-18T08:00:10.000Z',
    dispatch: { claimId: 'dispatch-claim-001', claimEpoch: 1 },
    eventType: 'task.transitioned',
    payload: {
      from: 'working',
      to: 'review_requested',
      revision: 0,
      reason: null,
    },
    ...overrides,
  }
}

describe('CompanyWorkerIntentSpool', () => {
  it('rejects authority-only operation events before worker intent signing', () => {
    const forged = {
      ...claimedMacIntent(),
      eventType: 'task.operation_reserved',
      payload: {
        operationId: 'forged-operation-001',
        requestDigest: 'a'.repeat(64),
        action: 'company-task-run',
        claimId: 'dispatch-claim-001',
        claimEpoch: 1,
        workerId: 'mac-pm',
        nodeId: 'mac-studio',
        runId: 'run-001',
        permitExpiresAt: '2026-07-18T08:00:11.000Z',
      },
    } as unknown as UnsignedCompanyWorkerIntentV2
    expect(() => signCompanyWorkerIntent(forged, MAC_KEY)).toThrow(
      'Worker event type is not allowed for local intents',
    )
  })

  it('creates and reads a private per-installation HMAC key', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-key-'))
    const path = join(root, 'local-intent.key')

    const created = createCompanyWorkerIntentKey(path)

    expect(created).toHaveLength(32)
    expect(readCompanyWorkerIntentKey(path)).toEqual(created)
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('rejects symlinked keys and spool directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-symlink-'))
    const realKey = join(root, 'real.key')
    createCompanyWorkerIntentKey(realKey)
    const linkedKey = join(root, 'linked.key')
    symlinkSync(realKey, linkedKey)
    expect(() => readCompanyWorkerIntentKey(linkedKey)).toThrow(
      'regular file, not a symlink',
    )

    const realSpool = join(root, 'real-spool')
    mkdirSync(realSpool, { mode: 0o700 })
    const linkedSpool = join(root, 'linked-spool')
    symlinkSync(realSpool, linkedSpool)
    expect(() => new CompanyWorkerIntentSpool(linkedSpool, () => TEST_KEY)).toThrow(
      'private directory, not a symlink',
    )
    expect(readdirSync(realSpool)).toEqual([])
  })

  it('rejects a spool directory accessible by group or others', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-permissions-'))
    const spoolRoot = join(root, 'spool')
    mkdirSync(spoolRoot, { mode: 0o700 })
    chmodSync(spoolRoot, 0o755)
    expect(() => new CompanyWorkerIntentSpool(spoolRoot, () => TEST_KEY)).toThrow(
      'must not be accessible by group or others',
    )
  })

  it('authenticates intents with keyed HMAC-SHA256 and no unkeyed fallback', () => {
    const unsigned = transitionIntent()
    const signed = signCompanyWorkerIntent(unsigned, TEST_KEY)
    const expected = createHmac('sha256', TEST_KEY)
      .update(canonicalJson(unsigned as never))
      .digest('hex')

    expect(signed.checksum).toBe(expected)
    expect(validateCompanyWorkerIntent(signed, TEST_KEY)).toEqual(signed)
    expect(() => validateCompanyWorkerIntent(signed)).toThrow(
      InvalidCompanyWorkerIntentError,
    )
    expect(() =>
      validateCompanyWorkerIntent(signed, Buffer.alloc(32, 8)),
    ).toThrow(InvalidCompanyWorkerIntentError)
  })

  it('authenticates V2 task intents with an exact claim fence and persists them generically', () => {
    const unsigned = claimedMacIntent()
    const signed = signCompanyWorkerIntent(unsigned, MAC_KEY)
    expect(signed.schemaVersion).toBe(2)
    expect(signed.dispatch).toEqual({
      claimId: 'dispatch-claim-001',
      claimEpoch: 1,
    })
    expect(validateCompanyWorkerIntent(signed, MAC_KEY)).toEqual(signed)

    const spool = new CompanyWorkerIntentSpool<CompanyWorkerIntent>(
      mkdtempSync(join(tmpdir(), 'company-worker-v2-')),
      () => MAC_KEY,
    )
    expect(spool.enqueue(signed)).toEqual(signed)
    expect(spool.pending()).toEqual([signed])

    expect(() =>
      validateCompanyWorkerIntent(
        {
          ...signed,
          dispatch: { ...signed.dispatch, claimEpoch: 2 },
        },
        MAC_KEY,
      ),
    ).toThrow('checksum mismatch')
  })

  it('requires exact V2 dispatch binding and keeps heartbeat claim-free', () => {
    const { dispatch: _dispatch, ...missingDispatch } = claimedMacIntent()
    expect(() =>
      signCompanyWorkerIntent(
        missingDispatch as unknown as UnsignedCompanyWorkerIntentV2,
        MAC_KEY,
      ),
    ).toThrow('missing or non-allowlisted fields')
    expect(() =>
      signCompanyWorkerIntent(
        {
          ...claimedMacIntent(),
          dispatch: { claimId: 'dispatch-claim-001', claimEpoch: 0 },
        } as UnsignedCompanyWorkerIntentV2,
        MAC_KEY,
      ),
    ).toThrow('positive safe integer')
    expect(() =>
      signCompanyWorkerIntent(
        {
          ...claimedMacIntent(),
          dispatch: {
            claimId: 'dispatch-claim-001',
            claimEpoch: 1,
            extra: true,
          },
        } as unknown as UnsignedCompanyWorkerIntentV2,
        MAC_KEY,
      ),
    ).toThrow('non-allowlisted fields')

    const heartbeat = {
      schemaVersion: 2,
      intentId: 'mac-pm-heartbeat-v2',
      companyId: 'minisoft-ai',
      workerId: 'mac-pm',
      actorId: 'mac-pm',
      teamId: 'mac-studio',
      nodeId: 'mac-studio',
      taskId: null,
      runId: null,
      occurredAt: '2026-07-18T08:00:10.000Z',
      dispatch: null,
      eventType: 'worker.heartbeat',
      payload: {
        workerId: 'mac-pm',
        status: 'working',
        lastSeen: '2026-07-18T08:00:10.000Z',
      },
    } satisfies UnsignedCompanyWorkerIntentV2
    expect(validateCompanyWorkerIntent(
      signCompanyWorkerIntent(heartbeat, MAC_KEY),
      MAC_KEY,
    ).schemaVersion).toBe(2)
    expect(() =>
      signCompanyWorkerIntent(
        {
          ...heartbeat,
          dispatch: { claimId: 'dispatch-claim-001', claimEpoch: 1 },
        } as unknown as UnsignedCompanyWorkerIntentV2,
        MAC_KEY,
      ),
    ).toThrow('must not carry a dispatch fence')
  })

  it('accepts the owner-approved Mac PM only on its exact team and execution node', () => {
    const unsigned = {
      ...transitionIntent(),
      intentId: 'mac-pm-heartbeat-001',
      workerId: 'mac-pm',
      actorId: 'mac-pm',
      teamId: 'mac-studio',
      nodeId: 'mac-studio',
      taskId: null,
      eventType: 'worker.heartbeat',
      payload: {
        workerId: 'mac-pm',
        status: 'working',
        lastSeen: '2026-07-18T07:00:00.000Z',
      },
    } as UnsignedCompanyWorkerIntentV1
    const signed = signCompanyWorkerIntent(unsigned, MAC_KEY)

    expect(validateCompanyWorkerIntent(signed, MAC_KEY)).toEqual(signed)
    expect(() =>
      signCompanyWorkerIntent(
        { ...unsigned, teamId: 'mini' } as UnsignedCompanyWorkerIntentV1,
        MAC_KEY,
      ),
    ).toThrow('mismatched with team/execution node')
    expect(() =>
      signCompanyWorkerIntent(
        { ...unsigned, nodeId: 'mini' } as UnsignedCompanyWorkerIntentV1,
        MAC_KEY,
      ),
    ).toThrow('mismatched with team/execution node')
  })

  it('binds spool authentication to the claimed worker identity', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-keyring-'))
    const keyForWorker = (workerId: string) =>
      workerId === 'mini'
        ? MINI_KEY
        : workerId === 'builder-mini'
          ? BUILDER_KEY
          : undefined
    const spool = new CompanyWorkerIntentSpool(root, keyForWorker)
    const impersonated = signCompanyWorkerIntent(
      {
        ...transitionIntent(),
        intentId: 'builder-impersonates-mini',
        workerId: 'mini',
        actorId: 'mini',
        eventType: 'task.created',
        payload: {
          level: 'worker',
          parentTaskId: null,
          source: 'recurring',
          title: 'Unauthorized Mini task',
        },
      } as UnsignedCompanyWorkerIntentV1,
      BUILDER_KEY,
    )

    expect(() => spool.enqueue(impersonated)).toThrow('checksum mismatch')
  })

  it('rejects dispatch-authority events from worker intent producers', () => {
    expect(() =>
      signCompanyWorkerIntent(
        {
          ...transitionIntent(),
          eventType: 'task.dispatch_claimed',
          payload: {
            requestId: 'dispatch-request-forged',
            claimId: 'dispatch-claim-forged',
            claimEpoch: 1,
            workerId: 'builder-mini',
            nodeId: 'mini',
            runId: 'run-reviewer-001',
            expiresAt: '2026-07-12T02:17:30.000Z',
          },
        } as unknown as UnsignedCompanyWorkerIntentV1,
        TEST_KEY,
      ),
    ).toThrow('Worker event type is not allowed')
  })

  it('rejects task.created without a taskId before signing', () => {
    expect(() =>
      signCompanyWorkerIntent(
        {
          ...transitionIntent(),
          eventType: 'task.created',
          taskId: null,
          payload: {
            level: 'worker',
            parentTaskId: null,
            source: 'recurring',
            title: 'Poison task',
          },
        } as UnsignedCompanyWorkerIntentV1,
        TEST_KEY,
      ),
    ).toThrow('task.created requires taskId')
  })

  it('binds heartbeat payload identity to the authenticated worker actor', () => {
    expect(() =>
      signCompanyWorkerIntent(
        {
          ...transitionIntent(),
          eventType: 'worker.heartbeat',
          taskId: null,
          payload: {
            workerId: 'reviewer-mini',
            status: 'working',
            lastSeen: '2026-07-12T02:17:00.000Z',
          },
        } as UnsignedCompanyWorkerIntentV1,
        TEST_KEY,
      ),
    ).toThrow('Heartbeat workerId must match actor')
  })

  it('denies Mini final approval to builder-mini', () => {
    expect(() =>
      signCompanyWorkerIntent(
        {
          ...transitionIntent({
            workerId: 'builder-mini',
            actorId: 'builder-mini',
          }),
          eventType: 'review.approved',
          payload: { stage: 'mini', revision: 1 },
        } as UnsignedCompanyWorkerIntentV1,
        TEST_KEY,
      ),
    ).toThrow('not authorized')
  })

  it('allows reviewer evidence handoff but not reviewer task transitions', () => {
    expect(
      signCompanyWorkerIntent(
        {
          ...transitionIntent(),
          intentId: 'reviewer-evidence-001',
          workerId: 'reviewer-mini',
          actorId: 'reviewer-mini',
          eventType: 'handoff.created',
          payload: {
            fromNodeId: 'mini',
            toNodeId: 'mini',
            artifactRefs: ['receipt:review-r1'],
          },
        } as UnsignedCompanyWorkerIntentV1,
        TEST_KEY,
      ),
    ).toMatchObject({
      actorId: 'reviewer-mini',
      eventType: 'handoff.created',
    })

    expect(() =>
      signCompanyWorkerIntent(
        transitionIntent({
          intentId: 'reviewer-transition-001',
          workerId: 'reviewer-mini',
          actorId: 'reviewer-mini',
        }),
        TEST_KEY,
      ),
    ).toThrow('not authorized')
  })

  it('rejects unknown, forbidden, and review-bypass task transitions before signing', () => {
    expect(() =>
      signCompanyWorkerIntent(
        transitionIntent({
          payload: {
            from: 'queued',
            to: 'not-a-status',
            revision: 0,
            reason: null,
          } as never,
        }),
        TEST_KEY,
      ),
    ).toThrow('payload.to')

    expect(() =>
      signCompanyWorkerIntent(
        transitionIntent({
          payload: {
            from: 'queued',
            to: 'approved',
            revision: 0,
            reason: null,
          },
        }),
        TEST_KEY,
      ),
    ).toThrow('Invalid task transition')

    expect(() =>
      signCompanyWorkerIntent(
        transitionIntent({
          payload: {
            from: 'pm_review',
            to: 'rework',
            revision: 1,
            reason: 'Attempt to bypass the owning PM review event',
          },
        }),
        TEST_KEY,
      ),
    ).toThrow(/review workflow/i)
  })

  it('does not fabricate worker activity when no intent was emitted', () => {
    const spool = new CompanyWorkerIntentSpool(
      mkdtempSync(join(tmpdir(), 'company-worker-intent-empty-')),
      () => TEST_KEY,
    )
    expect(spool.pending()).toEqual([])
  })

  it('durably spools a certified worker intent with private permissions', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-intent-'))
    const spool = new CompanyWorkerIntentSpool(root, () => TEST_KEY)
    const intent = signCompanyWorkerIntent(transitionIntent(), TEST_KEY)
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
        TEST_KEY,
      ),
    ).toThrow(InvalidCompanyWorkerIntentError)

    expect(() =>
      signCompanyWorkerIntent(
        transitionIntent({
          payload: {
            from: 'working',
            to: 'review_requested',
            revision: 0,
            reason: null,
            rawPrompt: 'must never enter durable state',
          } as never,
        }),
        TEST_KEY,
      ),
    ).toThrow(InvalidCompanyWorkerIntentError)
  })

  it('rejects checksum tampering and conflicting reuse of an intent ID', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-intent-conflict-'))
    const spool = new CompanyWorkerIntentSpool(root, () => TEST_KEY)
    const first = signCompanyWorkerIntent(transitionIntent(), TEST_KEY)
    spool.enqueue(first)

    const tampered = {
      ...first,
      payload: { ...first.payload, reason: 'different after signing' },
    }
    expect(() => validateCompanyWorkerIntent(tampered, TEST_KEY)).toThrow(
      InvalidCompanyWorkerIntentError,
    )

    const conflict = signCompanyWorkerIntent(
      transitionIntent({
        payload: {
          from: 'working',
          to: 'blocked',
          revision: 0,
          reason: 'different valid content',
        },
      }),
      TEST_KEY,
    )
    expect(() => spool.enqueue(conflict)).toThrow(
      CompanyWorkerIntentConflictError,
    )
  })

  it('acknowledges an intent idempotently', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-worker-intent-ack-'))
    const spool = new CompanyWorkerIntentSpool(root, () => TEST_KEY)
    const intent = signCompanyWorkerIntent(transitionIntent(), TEST_KEY)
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
