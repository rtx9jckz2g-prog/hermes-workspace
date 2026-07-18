import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  CompanyDispatchOperationConflictError,
  CompanyDispatchOperationPermitExpiredError,
  CompanyDispatchOperationPermitNotYetValidError,
  completeSandboxCompanyDispatchOperation,
  runSandboxCompanyDispatchOperation,
  verifyCompanyDispatchOperationPermit,
} from './company-dispatch-operation-adapter'
import { projectCompanyDispatchOperationState } from './company-dispatch-operation-projector'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import { getCompanyBoardPaths } from './company-board-paths'
import { readAllCompanyEvents } from './company-board-store'
import type { CompanyDispatchOperationPermitV1 } from './company-dispatch-operation-adapter'
import type { CompanyEventDraft } from './company-event-writer'

const NOW = Date.parse('2026-07-18T11:00:00.000Z')
const PERMIT_KEY = Buffer.alloc(32, 73)
const WORK_SPEC_A = 'a'.repeat(64)
const WORK_SPEC_B = 'b'.repeat(64)
const OUTPUT_DIGEST = 'c'.repeat(64)
const MAC_EXECUTION_IDENTITY = {
  workerId: 'mac-pm',
  nodeId: 'mac-studio' as const,
  runId: 'run-operation-001',
}

function fixture(withClaim = true) {
  const root = mkdtempSync(join(tmpdir(), 'company-operation-adapter-'))
  const paths = getCompanyBoardPaths(root)
  const hostStore = new CompanyHostControlStore(paths.hostControl)
  hostStore.claim('mini', NOW, 60_000)
  const writer = new CompanyEventWriter(root, hostStore, 'mini', 1)
  writer.append(
    {
      eventType: 'task.created',
      actorId: 'mini',
      teamId: 'mac-studio',
      nodeId: 'mini',
      taskId: 'TASK-OP-001',
      runId: null,
      occurredAt: new Date(NOW).toISOString(),
      payload: {
        level: 'worker',
        parentTaskId: null,
        source: 'dashboard',
        title: 'Bounded operation adapter task',
      },
    },
    NOW,
  )
  writer.append(
    {
      eventType: 'task.assigned',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: 'TASK-OP-001',
      runId: null,
      occurredAt: new Date(NOW).toISOString(),
      payload: { workerId: 'mac-pm', executionNodeId: 'mac-studio' },
    },
    NOW,
  )
  if (withClaim) {
    writer.append(
      {
        eventType: 'task.dispatch_claimed',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'TASK-OP-001',
        runId: 'run-operation-001',
        occurredAt: new Date(NOW).toISOString(),
        payload: {
          requestId: 'request-operation-claim-001',
          claimId: 'claim-operation-001',
          claimEpoch: 1,
          workerId: 'mac-pm',
          nodeId: 'mac-studio',
          runId: 'run-operation-001',
          expiresAt: new Date(NOW + 30_000).toISOString(),
        },
      },
      NOW,
    )
  }
  return { root, writer }
}

function request(workSpecDigest = WORK_SPEC_A) {
  return {
    schemaVersion: 1 as const,
    operationId: 'operation-001',
    taskId: 'TASK-OP-001',
    action: 'company-task-run' as const,
    workSpecDigest,
  }
}

function successfulReceipt(operationId = 'operation-001') {
  return {
    schemaVersion: 1 as const,
    operationId,
    idempotencyKey: operationId,
    outcome: 'succeeded' as const,
    resultCode: 'completed' as const,
    outputDigest: OUTPUT_DIGEST,
  }
}

describe('claim-bound sandbox operation adapter', () => {
  it('durably reserves before execution and commits one bounded receipt', () => {
    const { root, writer } = fixture()
    let capturedPermit: CompanyDispatchOperationPermitV1 | null = null
    const result = runSandboxCompanyDispatchOperation({
      writer,
      request: request(),
      permitKey: PERMIT_KEY,
      nowMs: NOW + 1_000,
      executor: (executionRequest, permit) => {
        capturedPermit = structuredClone(permit)
        expect(executionRequest).toEqual(request())
        expect(readAllCompanyEvents(root).at(-1)?.eventType).toBe(
          'task.operation_reserved',
        )
        return successfulReceipt()
      },
    })

    expect(result).toMatchObject({
      status: 'completed',
      outcome: 'succeeded',
      executionInvoked: true,
      productionExecutionEnabled: false,
      networkUsed: false,
      processSpawned: false,
      serviceInstalled: false,
    })
    expect(capturedPermit).toMatchObject({
      operationId: 'operation-001',
      claimId: 'claim-operation-001',
      claimEpoch: 1,
      workerId: 'mac-pm',
      nodeId: 'mac-studio',
      runId: 'run-operation-001',
    })
    const events = readAllCompanyEvents(root)
    expect(events.slice(-2).map((event) => event.eventType)).toEqual([
      'task.operation_reserved',
      'task.operation_completed',
    ])
    expect(projectCompanyDispatchOperationState(events).operations).toMatchObject([
      {
        operationId: 'operation-001',
        status: 'completed',
        outcome: 'succeeded',
        receiptDigest: result.receiptDigest,
      },
    ])
  })

  it('returns an exact completed replay without invoking the executor', () => {
    const { root, writer } = fixture()
    let calls = 0
    const executor = () => {
      calls += 1
      return successfulReceipt()
    }
    const first = runSandboxCompanyDispatchOperation({
      writer,
      request: request(),
      permitKey: PERMIT_KEY,
      nowMs: NOW + 1_000,
      executor,
    })
    const beforeReplay = readAllCompanyEvents(root)
    const replay = runSandboxCompanyDispatchOperation({
      writer,
      request: request(),
      permitKey: PERMIT_KEY,
      nowMs: NOW + 2_000,
      executor,
    })
    expect(replay).toMatchObject({
      status: 'already-completed',
      outcome: first.outcome,
      receiptDigest: first.receiptDigest,
      executionInvoked: false,
    })
    expect(calls).toBe(1)
    expect(readAllCompanyEvents(root)).toEqual(beforeReplay)
  })

  it('recovers a crash after durable reservation and before executor start', () => {
    const { root, writer } = fixture()
    const crashRequest = { ...request(), operationId: 'operation-pre-start-crash' }
    expect(() =>
      runSandboxCompanyDispatchOperation({
        writer,
        request: crashRequest,
        permitKey: PERMIT_KEY,
        permitTtlMs: 5_000,
        nowMs: NOW + 1_000,
        executor: () => {
          throw new Error('must not execute before injected crash')
        },
        faultAfterReservation: () => {
          throw new Error('simulated pre-start crash')
        },
      }),
    ).toThrow('simulated pre-start crash')
    expect(
      readAllCompanyEvents(root).filter(
        (event) => event.eventType === 'task.operation_reserved',
      ),
    ).toHaveLength(1)
    const recovered = runSandboxCompanyDispatchOperation({
      writer,
      request: crashRequest,
      permitKey: PERMIT_KEY,
      permitTtlMs: 5_000,
      nowMs: NOW + 2_000,
      executor: (_executionRequest, permit) =>
        successfulReceipt(permit.operationId),
    })
    expect(recovered.status).toBe('completed')
    expect(
      readAllCompanyEvents(root).filter(
        (event) => event.eventType === 'task.operation_reserved',
      ),
    ).toHaveLength(1)
  })

  it('retries a post-execution crash with the same provider idempotency key', () => {
    const { root, writer } = fixture()
    const providerOperations = new Set<string>()
    let invocations = 0
    const executor = (_request: ReturnType<typeof request>, permit: CompanyDispatchOperationPermitV1) => {
      invocations += 1
      providerOperations.add(permit.operationId)
      return successfulReceipt(permit.operationId)
    }
    expect(() =>
      runSandboxCompanyDispatchOperation({
        writer,
        request: request(),
        permitKey: PERMIT_KEY,
        permitTtlMs: 5_000,
        nowMs: NOW + 1_000,
        executor,
        faultAfterExecution: () => {
          throw new Error('simulated crash after provider response')
        },
      }),
    ).toThrow('simulated crash')
    expect(readAllCompanyEvents(root).at(-1)?.eventType).toBe(
      'task.operation_reserved',
    )

    const recovered = runSandboxCompanyDispatchOperation({
      writer,
      request: request(),
      permitKey: PERMIT_KEY,
      permitTtlMs: 5_000,
      nowMs: NOW + 2_000,
      executor,
    })
    expect(recovered.status).toBe('completed')
    expect(invocations).toBe(2)
    expect(providerOperations.size).toBe(1)
  })

  it('settles an already-started operation after permit and claim expiry', () => {
    const { root, writer } = fixture()
    const lateRequest = { ...request(), operationId: 'operation-late-settlement' }
    expect(() =>
      runSandboxCompanyDispatchOperation({
        writer,
        request: lateRequest,
        permitKey: PERMIT_KEY,
        permitTtlMs: 1_000,
        nowMs: NOW + 1_000,
        executor: () => successfulReceipt('operation-late-settlement'),
        faultAfterExecution: () => {
          throw new Error('simulated crash after executor invocation')
        },
      }),
    ).toThrow('simulated crash after executor invocation')
    expect(readAllCompanyEvents(root).at(-1)?.eventType).toBe(
      'task.operation_reserved',
    )

    writer.append(
      {
        eventType: 'task.dispatch_released',
        actorId: 'mini',
        teamId: 'mini',
        nodeId: 'mini',
        taskId: 'TASK-OP-001',
        runId: 'run-operation-001',
        occurredAt: new Date(NOW + 2_000).toISOString(),
        payload: {
          claimId: 'claim-operation-001',
          claimEpoch: 1,
          reason: 'operator',
        },
      },
      NOW + 2_000,
    )
    const receipt = successfulReceipt('operation-late-settlement')
    const settled = completeSandboxCompanyDispatchOperation({
      writer,
      request: lateRequest,
      receipt,
      nowMs: NOW + 31_000,
    })
    expect(settled).toMatchObject({ outcome: 'succeeded', replayed: false })
    expect(readAllCompanyEvents(root).at(-1)).toMatchObject({
      eventType: 'task.operation_completed',
      occurredAt: new Date(NOW + 31_000).toISOString(),
      payload: { requestDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    })
    const completed = readAllCompanyEvents(root)
    expect(
      completeSandboxCompanyDispatchOperation({
        writer,
        request: lateRequest,
        receipt,
        nowMs: NOW + 32_000,
      }),
    ).toMatchObject({ replayed: true, receiptDigest: settled.receiptDigest })
    expect(readAllCompanyEvents(root)).toEqual(completed)
    expect(() =>
      completeSandboxCompanyDispatchOperation({
        writer,
        request: lateRequest,
        receipt,
        nowMs: 8_640_000_000_000_001,
      }),
    ).toThrow('Operation completion time is invalid')
    expect(readAllCompanyEvents(root)).toEqual(completed)
  })

  it('keeps executor exceptions uncertain and non-terminal', () => {
    const { root, writer } = fixture()
    const timeoutRequest = { ...request(), operationId: 'operation-timeout-001' }
    const permits: Array<CompanyDispatchOperationPermitV1> = []
    const runTimeout = (nowMs: number) =>
      runSandboxCompanyDispatchOperation({
        writer,
        request: timeoutRequest,
        permitKey: PERMIT_KEY,
        permitTtlMs: 5_000,
        nowMs,
        executor: (_executionRequest, permit) => {
          permits.push(structuredClone(permit))
          throw new Error('sandbox timeout with unknown provider outcome')
        },
      })
    expect(() => runTimeout(NOW + 1_000)).toThrow('sandbox timeout')
    const reserved = readAllCompanyEvents(root)
    expect(() => runTimeout(NOW + 2_000)).toThrow('sandbox timeout')
    expect(permits).toHaveLength(2)
    expect(permits[1]).toEqual(permits[0])
    expect(readAllCompanyEvents(root)).toEqual(reserved)
    expect(readAllCompanyEvents(root).at(-1)?.eventType).toBe(
      'task.operation_reserved',
    )
    expect(
      projectCompanyDispatchOperationState(readAllCompanyEvents(root)).operations.at(-1),
    ).toMatchObject({ status: 'reserved', outcome: null, receiptDigest: null })
  })

  it('rejects conflicts and missing or too-short claim authority before execution', () => {
    const { root, writer } = fixture()
    let calls = 0
    runSandboxCompanyDispatchOperation({
      writer,
      request: request(),
      permitKey: PERMIT_KEY,
      nowMs: NOW + 1_000,
      executor: () => {
        calls += 1
        return successfulReceipt()
      },
    })
    const committed = readAllCompanyEvents(root)
    expect(() =>
      runSandboxCompanyDispatchOperation({
        writer,
        request: request(WORK_SPEC_B),
        permitKey: PERMIT_KEY,
        nowMs: NOW + 2_000,
        executor: () => {
          calls += 1
          return successfulReceipt()
        },
      }),
    ).toThrow(CompanyDispatchOperationConflictError)
    expect(readAllCompanyEvents(root)).toEqual(committed)
    expect(calls).toBe(1)

    const withoutClaim = fixture(false)
    const before = readAllCompanyEvents(withoutClaim.root)
    expect(() =>
      runSandboxCompanyDispatchOperation({
        writer: withoutClaim.writer,
        request: request(),
        permitKey: PERMIT_KEY,
        nowMs: NOW + 1_000,
        executor: () => {
          throw new Error('must not execute')
        },
      }),
    ).toThrow(CompanyDispatchOperationPermitExpiredError)
    expect(readAllCompanyEvents(withoutClaim.root)).toEqual(before)

    expect(() =>
      runSandboxCompanyDispatchOperation({
        writer,
        request: { ...request(), operationId: 'operation-too-late' },
        permitKey: PERMIT_KEY,
        permitTtlMs: 5_000,
        nowMs: NOW + 28_000,
        executor: () => {
          throw new Error('must not execute')
        },
      }),
    ).toThrow('outlive dispatch claim')
  })

  it('blocks claim release while an uncompleted permit is still live', () => {
    const { root, writer } = fixture()
    expect(() =>
      runSandboxCompanyDispatchOperation({
        writer,
        request: request(),
        permitKey: PERMIT_KEY,
        permitTtlMs: 5_000,
        nowMs: NOW + 1_000,
        executor: () => successfulReceipt(),
        faultAfterExecution: () => {
          throw new Error('simulated completion gap')
        },
      }),
    ).toThrow('simulated completion gap')
    const reserved = readAllCompanyEvents(root)
    const release = (occurredAt: number): CompanyEventDraft => ({
      eventType: 'task.dispatch_released',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: 'TASK-OP-001',
      runId: 'run-operation-001',
      occurredAt: new Date(occurredAt).toISOString(),
      payload: {
        claimId: 'claim-operation-001',
        claimEpoch: 1,
        reason: 'operator',
      },
    })
    expect(() => writer.append(release(NOW + 2_000), NOW + 2_000)).toThrow(
      'Live operation permit diverges',
    )
    expect(readAllCompanyEvents(root)).toEqual(reserved)
    expect(writer.append(release(NOW + 6_000), NOW + 6_000)).toMatchObject({
      eventType: 'task.dispatch_released',
    })
  })

  it('rejects tampered and expired permits at the executor boundary', () => {
    const { writer } = fixture()
    let permit: CompanyDispatchOperationPermitV1 | null = null
    runSandboxCompanyDispatchOperation({
      writer,
      request: request(),
      permitKey: PERMIT_KEY,
      nowMs: NOW + 1_000,
      permitTtlMs: 1_000,
      executor: (_executionRequest, captured) => {
        permit = structuredClone(captured)
        return successfulReceipt()
      },
    })
    expect(() =>
      verifyCompanyDispatchOperationPermit(
        permit,
        PERMIT_KEY,
        request(),
        MAC_EXECUTION_IDENTITY,
        NOW + 999,
      ),
    ).toThrow(CompanyDispatchOperationPermitNotYetValidError)
    expect(() =>
      verifyCompanyDispatchOperationPermit(
        { ...permit, nodeId: 'mini' },
        PERMIT_KEY,
        request(),
        MAC_EXECUTION_IDENTITY,
        NOW + 1_000,
      ),
    ).toThrow('signature is invalid')
    expect(() =>
      verifyCompanyDispatchOperationPermit(
        permit,
        PERMIT_KEY,
        request(),
        { ...MAC_EXECUTION_IDENTITY, nodeId: 'mini' },
        NOW + 1_000,
      ),
    ).toThrow('does not bind the expected request')
    expect(() =>
      verifyCompanyDispatchOperationPermit(
        permit,
        PERMIT_KEY,
        request(),
        MAC_EXECUTION_IDENTITY,
        NOW + 2_000,
      ),
    ).toThrow(CompanyDispatchOperationPermitExpiredError)
  })

  it('keeps the adapter source inactive and side-effect free', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/server/company-dispatch-operation-adapter.ts'),
      'utf8',
    )
    for (const forbidden of [
      "node:child_process",
      "node:http",
      "node:https",
      'fetch(',
      '.listen(',
      'setInterval(',
      'setTimeout(',
    ]) {
      expect(source).not.toContain(forbidden)
    }
  })

  it('rejects operation authority events from a non-Mini actor before mutation', () => {
    const { root, writer } = fixture()
    const before = readAllCompanyEvents(root)
    expect(() =>
      writer.append(
        {
          eventType: 'task.operation_reserved',
          actorId: 'mac-pm',
          teamId: 'mac-studio',
          nodeId: 'mac-studio',
          taskId: 'TASK-OP-001',
          runId: 'run-operation-001',
          occurredAt: new Date(NOW + 1_000).toISOString(),
          payload: {
            operationId: 'forged-operation-001',
            requestDigest: WORK_SPEC_A,
            action: 'company-task-run',
            claimId: 'claim-operation-001',
            claimEpoch: 1,
            workerId: 'mac-pm',
            nodeId: 'mac-studio',
            runId: 'run-operation-001',
            permitExpiresAt: new Date(NOW + 2_000).toISOString(),
          },
        } as CompanyEventDraft,
        NOW + 1_000,
      ),
    ).toThrow('Mini authority')
    expect(readAllCompanyEvents(root)).toEqual(before)
  })
})
