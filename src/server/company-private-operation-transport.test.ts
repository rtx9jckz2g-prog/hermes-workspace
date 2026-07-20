import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  completeSandboxCompanyDispatchOperation,
  runSandboxCompanyDispatchOperation,
} from './company-dispatch-operation-adapter'
import {
  COMPANY_PRIVATE_OPERATION_ROUTE,
  CompanyPrivateOperationTransportError,
  CompanyPrivateOperationTransportUncertainError,
  createCompanyPrivateOperationHttpServer,
  createCompanyPrivateOperationTransportExecutor,
  handleCompanyPrivateOperationExecution,
  runPrivateCompanyDispatchOperation,
  signCompanyPrivateOperationAuthorization,
} from './company-private-operation-transport'
import { CompanyPrivateOperationReceiptStore } from './company-private-operation-receipt-store'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import { getCompanyBoardPaths } from './company-board-paths'
import { readAllCompanyEvents } from './company-board-store'
import { canonicalJson } from './company-event-spool'
import type { AddressInfo } from 'node:net'
import type {
  CompanyDispatchExecutionRequestV1,
  CompanyDispatchOperationPermitV1,
  CompanySandboxExecutionReceiptV1,
} from './company-dispatch-operation-adapter'
import type { CompanyPrivateOperationHandlerOptions } from './company-private-operation-transport'

const NOW = Date.parse('2026-07-18T13:00:00.000Z')
const PERMIT_KEY = Buffer.alloc(32, 71)
const { privateKey: TRANSPORT_PRIVATE_KEY, publicKey: TRANSPORT_PUBLIC_KEY } =
  generateKeyPairSync('ed25519')
const TRANSPORT_SIGNING_KEY_ID = 'mini-operation-signing-v1'
const TRANSPORT_CREDENTIAL = Buffer.alloc(32, 72).toString('base64')
const WORK_SPEC_DIGEST = 'a'.repeat(64)
const OUTPUT_DIGEST = 'b'.repeat(64)
const ENDPOINT = `http://127.0.0.1:3192${COMPANY_PRIVATE_OPERATION_ROUTE}`

function privateStateRoot(prefix: string): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'company-private-operation-'))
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
      taskId: 'TASK-TRANSPORT-001',
      runId: null,
      occurredAt: new Date(NOW).toISOString(),
      payload: {
        level: 'worker',
        parentTaskId: null,
        source: 'dashboard',
        title: 'Private operation transport task',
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
      taskId: 'TASK-TRANSPORT-001',
      runId: null,
      occurredAt: new Date(NOW).toISOString(),
      payload: { workerId: 'mac-pm', executionNodeId: 'mac-studio' },
    },
    NOW,
  )
  writer.append(
    {
      eventType: 'task.dispatch_claimed',
      actorId: 'mini',
      teamId: 'mini',
      nodeId: 'mini',
      taskId: 'TASK-TRANSPORT-001',
      runId: 'run-transport-001',
      occurredAt: new Date(NOW).toISOString(),
      payload: {
        requestId: 'request-transport-claim-001',
        claimId: 'claim-transport-001',
        claimEpoch: 1,
        workerId: 'mac-pm',
        nodeId: 'mac-studio',
        runId: 'run-transport-001',
        expiresAt: new Date(NOW + 30_000).toISOString(),
      },
    },
    NOW,
  )
  return { root, writer }
}

function executionRequest(): CompanyDispatchExecutionRequestV1 {
  return {
    schemaVersion: 1,
    operationId: 'operation-transport-001',
    taskId: 'TASK-TRANSPORT-001',
    action: 'company-task-run',
    workSpecDigest: WORK_SPEC_DIGEST,
  }
}

function receipt(operationId = 'operation-transport-001'): CompanySandboxExecutionReceiptV1 {
  return {
    schemaVersion: 1,
    operationId,
    idempotencyKey: operationId,
    outcome: 'succeeded',
    resultCode: 'completed',
    outputDigest: OUTPUT_DIGEST,
  }
}

function reservePermit(writer: CompanyEventWriter, permitTtlMs = 5_000) {
  let permit: CompanyDispatchOperationPermitV1 | null = null
  expect(() =>
    runSandboxCompanyDispatchOperation({
      writer,
      request: executionRequest(),
      permitKey: PERMIT_KEY,
      permitTtlMs,
      nowMs: NOW + 1_000,
      executor: (_request, captured) => {
        permit = structuredClone(captured)
        throw new Error('capture permit before transport')
      },
    }),
  ).toThrow('capture permit before transport')
  return permit as unknown as CompanyDispatchOperationPermitV1
}

function signedEnvelope(
  permit: CompanyDispatchOperationPermitV1,
  privateKey = TRANSPORT_PRIVATE_KEY,
  keyId = TRANSPORT_SIGNING_KEY_ID,
  request = executionRequest(),
) {
  const unsigned = {
    schemaVersion: 1 as const,
    kind: 'company-private-operation-execute-request' as const,
    requestId: request.operationId,
    executionRequest: request,
    permit,
  }
  return {
    ...unsigned,
    authorization: signCompanyPrivateOperationAuthorization(
      unsigned,
      keyId,
      privateKey,
    ),
  }
}

function handlerOptions(
  executor: CompanyPrivateOperationHandlerOptions['executor'],
  overrides: Partial<CompanyPrivateOperationHandlerOptions> = {},
): CompanyPrivateOperationHandlerOptions {
  const receiptStore =
    overrides.receiptStore ??
    new CompanyPrivateOperationReceiptStore(
      privateStateRoot('operation-handler-store-'),
    )
  return {
    credentialProvider: () => TRANSPORT_CREDENTIAL,
    verificationKeyProvider: () => TRANSPORT_PUBLIC_KEY,
    expectedSigningKeyId: TRANSPORT_SIGNING_KEY_ID,
    transportSecurity: 'loopback-test',
    expectedClientAddress: '127.0.0.1',
    expectedClientNodeId: 'mini',
    localExecutionIdentity: {
      workerId: 'mac-pm',
      nodeId: 'mac-studio',
      runId: 'run-transport-001',
    },
    nowMs: () => NOW + 1_000,
    receiptStore,
    executor,
    ...overrides,
  } as CompanyPrivateOperationHandlerOptions
}

function loopbackFetch(
  options: CompanyPrivateOperationHandlerOptions,
  remoteAddress = '127.0.0.1',
): typeof fetch {
  return async (input, init) =>
    handleCompanyPrivateOperationExecution(
      new Request(input, init),
      options,
      { remoteAddress },
    )
}

function authenticatedRequest(permit: CompanyDispatchOperationPermitV1): Request {
  return new Request(ENDPOINT, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${TRANSPORT_CREDENTIAL}`,
      'content-type': 'application/json',
      'x-company-client-node': 'mini',
      'x-company-request-id': executionRequest().operationId,
    },
    body: JSON.stringify(signedEnvelope(permit)),
  })
}

describe('private claim-bound operation transport', () => {
  it('reserves, executes remotely and settles one authenticated operation on Mini', async () => {
    const { root, writer } = fixture()
    let providerCalls = 0
    const options = handlerOptions((_request, verifiedPermit) => {
      providerCalls += 1
      return receipt(verifiedPermit.operationId)
    })
    const executor = createCompanyPrivateOperationTransportExecutor({
      endpoint: ENDPOINT,
      credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
      timeoutMs: 1_000,
      fetchImpl: loopbackFetch(options),
    })

    const first = await runPrivateCompanyDispatchOperation({
      writer,
      request: executionRequest(),
      permitKey: PERMIT_KEY,
      permitTtlMs: 5_000,
      nowMs: NOW + 1_000,
      transportExecutor: executor,
      completionNowMs: () => NOW + 2_000,
    })
    const replay = await runPrivateCompanyDispatchOperation({
      writer,
      request: executionRequest(),
      permitKey: PERMIT_KEY,
      permitTtlMs: 5_000,
      nowMs: NOW + 2_500,
      transportExecutor: executor,
    })
    expect(first).toMatchObject({
      status: 'completed',
      transportRequestMade: true,
      remoteReceiptAccepted: true,
      networkUsed: true,
    })
    expect(replay).toMatchObject({
      status: 'already-completed',
      transportRequestMade: false,
      remoteReceiptAccepted: false,
      networkUsed: false,
    })
    expect(providerCalls).toBe(1)
    expect(readAllCompanyEvents(root).slice(-2).map((event) => event.eventType)).toEqual([
      'task.operation_reserved',
      'task.operation_completed',
    ])
  })

  it('atomically fences concurrent duplicate requests before executor invocation', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    let calls = 0
    let releaseExecutor!: () => void
    let markStarted: (() => void) | null = null
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const blocked = new Promise<void>((resolve) => {
      releaseExecutor = resolve
    })
    const options = handlerOptions(async () => {
      calls += 1
      markStarted?.()
      await blocked
      return receipt()
    })

    const first = handleCompanyPrivateOperationExecution(
      authenticatedRequest(permit),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    await started
    const duplicate = await handleCompanyPrivateOperationExecution(
      authenticatedRequest(permit),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    expect(duplicate.status).toBe(503)
    expect(calls).toBe(1)
    releaseExecutor()
    expect((await first).status).toBe(200)
    expect(calls).toBe(1)
    expect(
      (
        await handleCompanyPrivateOperationExecution(
          authenticatedRequest(permit),
          options,
          { remoteAddress: '127.0.0.1' },
        )
      ).status,
    ).toBe(200)
    expect(calls).toBe(1)
  })

  it('replays a durable receipt after handler restart and permit expiry', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    const stateRoot = privateStateRoot('operation-handler-restart-')
    let calls = 0
    const firstOptions = handlerOptions(
      () => {
        calls += 1
        return receipt()
      },
      { receiptStore: new CompanyPrivateOperationReceiptStore(stateRoot) },
    )
    expect(
      (
        await handleCompanyPrivateOperationExecution(
          authenticatedRequest(permit),
          firstOptions,
          { remoteAddress: '127.0.0.1' },
        )
      ).status,
    ).toBe(200)

    const restartedOptions = handlerOptions(
      () => {
        calls += 1
        return receipt()
      },
      {
        receiptStore: new CompanyPrivateOperationReceiptStore(stateRoot),
        nowMs: () => NOW + 6_000,
      },
    )
    expect(
      (
        await handleCompanyPrivateOperationExecution(
          authenticatedRequest(permit),
          restartedOptions,
          { remoteAddress: '127.0.0.1' },
        )
      ).status,
    ).toBe(200)
    expect(calls).toBe(1)
  })

  it('rejects an expired terminal replay whose persisted claim binding differs', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    const stateRoot = privateStateRoot('operation-handler-bound-replay-')
    let calls = 0
    const active = handlerOptions(
      () => {
        calls += 1
        return receipt()
      },
      { receiptStore: new CompanyPrivateOperationReceiptStore(stateRoot) },
    )
    expect(
      (
        await handleCompanyPrivateOperationExecution(
          authenticatedRequest(permit),
          active,
          { remoteAddress: '127.0.0.1' },
        )
      ).status,
    ).toBe(200)

    const changedRequest = {
      ...executionRequest(),
      taskId: 'TASK-TRANSPORT-OTHER',
    }
    const changedPermit = {
      ...permit,
      taskId: changedRequest.taskId,
      requestDigest: createHash('sha256')
        .update(canonicalJson(changedRequest))
        .digest('hex'),
    }
    const changedEnvelope = signedEnvelope(
      changedPermit,
      TRANSPORT_PRIVATE_KEY,
      TRANSPORT_SIGNING_KEY_ID,
      changedRequest,
    )
    const expired = handlerOptions(
      () => {
        calls += 1
        return receipt()
      },
      {
        receiptStore: new CompanyPrivateOperationReceiptStore(stateRoot),
        nowMs: () => NOW + 6_000,
      },
    )
    const response = await handleCompanyPrivateOperationExecution(
      new Request(ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TRANSPORT_CREDENTIAL}`,
          'content-type': 'application/json',
          'x-company-client-node': 'mini',
          'x-company-request-id': changedRequest.operationId,
        },
        body: JSON.stringify(changedEnvelope),
      }),
      expired,
      { remoteAddress: '127.0.0.1' },
    )
    expect(response.status).toBe(409)
    expect(calls).toBe(1)
  })

  it('bridges the handler through an explicitly started loopback HTTP server', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    const server = createCompanyPrivateOperationHttpServer(
      handlerOptions(() => receipt()),
    )
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const address = server.address() as AddressInfo
      const executor = createCompanyPrivateOperationTransportExecutor({
        endpoint: `http://127.0.0.1:${address.port}${COMPANY_PRIVATE_OPERATION_ROUTE}`,
        credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
        timeoutMs: 1_000,
      })
      await expect(executor(executionRequest(), permit)).resolves.toEqual(receipt())
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it('reconciles a persisted Mac receipt after permit expiry without re-execution', async () => {
    const { root, writer } = fixture()
    const permit = reservePermit(writer)
    let currentNowMs = NOW + 1_000
    let providerCalls = 0
    const options = handlerOptions(
      () => {
        providerCalls += 1
        return receipt()
      },
      { nowMs: () => currentNowMs },
    )
    const executor = createCompanyPrivateOperationTransportExecutor({
      endpoint: ENDPOINT,
      credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
      timeoutMs: 1_000,
      fetchImpl: loopbackFetch(options),
    })
    const firstReceipt = await executor(executionRequest(), permit)
    currentNowMs = NOW + 7_000
    const reconciled = await executor(executionRequest(), permit)
    expect(reconciled).toEqual(firstReceipt)
    expect(providerCalls).toBe(1)

    const completion = completeSandboxCompanyDispatchOperation({
      writer,
      request: executionRequest(),
      receipt: reconciled,
      nowMs: currentNowMs,
    })
    expect(completion).toMatchObject({ outcome: 'succeeded', replayed: false })
    expect(readAllCompanyEvents(root).at(-1)?.eventType).toBe(
      'task.operation_completed',
    )
  })

  it('reconstructs a terminal Mac receipt after the result-to-receipt crash window without execution', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    const receiptStore = new CompanyPrivateOperationReceiptStore(privateStateRoot('operation-terminal-recovery-'))
    expect(receiptStore.claim(executionRequest(), permit).status).toBe('acquired')
    let recoveryCalls = 0
    let providerCalls = 0
    const options = handlerOptions(
      () => {
        providerCalls += 1
        return receipt()
      },
      {
        receiptStore,
        nowMs: () => NOW + 7_000,
        recoverTerminalReceipt: (request, recoveredPermit) => {
          recoveryCalls += 1
          receiptStore.persistClaimed(receipt(), request, recoveredPermit)
        },
      },
    )
    const response = await handleCompanyPrivateOperationExecution(
      authenticatedRequest(permit),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    expect(response.status).toBe(200)
    expect(recoveryCalls).toBe(1)
    expect(providerCalls).toBe(0)
    expect(receiptStore.readBound(executionRequest(), permit)).toEqual(receipt())
  })

  it('recovers a lost response after permit expiry from the durable Mac receipt', async () => {
    const { root, writer } = fixture()
    let currentNowMs = NOW + 1_000
    let providerCalls = 0
    const options = handlerOptions(
      () => {
        providerCalls += 1
        return receipt()
      },
      { nowMs: () => currentNowMs },
    )
    const executor = createCompanyPrivateOperationTransportExecutor({
      endpoint: ENDPOINT,
      credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
      timeoutMs: 1_000,
      fetchImpl: loopbackFetch(options),
    })
    await expect(
      runPrivateCompanyDispatchOperation({
        writer,
        request: executionRequest(),
        permitKey: PERMIT_KEY,
        permitTtlMs: 5_000,
        nowMs: currentNowMs,
        transportExecutor: executor,
        faultAfterTransport: () => {
          throw new Error('simulated lost response before Mini completion')
        },
      }),
    ).rejects.toThrow('simulated lost response before Mini completion')
    expect(readAllCompanyEvents(root).at(-1)?.eventType).toBe(
      'task.operation_reserved',
    )

    currentNowMs = NOW + 7_000
    const recovered = await runPrivateCompanyDispatchOperation({
      writer,
      request: executionRequest(),
      permitKey: PERMIT_KEY,
      permitTtlMs: 5_000,
      nowMs: currentNowMs,
      transportExecutor: executor,
    })
    expect(recovered).toMatchObject({
      status: 'completed',
      transportRequestMade: true,
      remoteReceiptAccepted: true,
      networkUsed: true,
    })
    expect(providerCalls).toBe(1)
    expect(readAllCompanyEvents(root).at(-1)?.eventType).toBe(
      'task.operation_completed',
    )
  })

  it('accepts the bounded production permit after a six-second durable handoff', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer, 15_000)
    let calls = 0
    const options = handlerOptions(() => {
      calls += 1
      return receipt()
    }, { nowMs: () => NOW + 7_000 })
    const response = await handleCompanyPrivateOperationExecution(
      new Request(ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: ['Bearer', TRANSPORT_CREDENTIAL].join(' '),
          'content-type': 'application/json',
          'x-company-client-node': 'mini',
          'x-company-request-id': executionRequest().operationId,
        },
        body: JSON.stringify(signedEnvelope(permit)),
      }),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    expect(response.status).toBe(200)
    expect(calls).toBe(1)
  })

  it('authenticates before reading or invoking the executor', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    let calls = 0
    const options = handlerOptions(() => {
      calls += 1
      return receipt()
    })
    const response = await handleCompanyPrivateOperationExecution(
      new Request(ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${Buffer.alloc(32, 90).toString('base64')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ permit }),
      }),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    expect(response.status).toBe(401)
    expect(calls).toBe(0)
  })

  it('rejects wrong peer, client node and request correlation before execution', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    let calls = 0
    const options = handlerOptions(() => {
      calls += 1
      return receipt()
    })
    const envelope = signedEnvelope(permit)
    const makeRequest = (headers: Record<string, string>) =>
      new Request(ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TRANSPORT_CREDENTIAL}`,
          'content-type': 'application/json',
          'x-company-client-node': 'mini',
          'x-company-request-id': executionRequest().operationId,
          ...headers,
        },
        body: JSON.stringify(envelope),
      })
    expect(
      (
        await handleCompanyPrivateOperationExecution(
          makeRequest({}),
          options,
          { remoteAddress: '127.0.0.2' },
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await handleCompanyPrivateOperationExecution(
          makeRequest({ 'x-company-client-node': 'mac-studio' }),
          options,
          { remoteAddress: '127.0.0.1' },
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await handleCompanyPrivateOperationExecution(
          makeRequest({ 'x-company-request-id': 'wrong-request-id' }),
          options,
          { remoteAddress: '127.0.0.1' },
        )
      ).status,
    ).toBe(409)
    expect(calls).toBe(0)
  })

  it('rejects Mac-forged or post-signature-tampered authorization', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    const { privateKey: untrustedPrivateKey } = generateKeyPairSync('ed25519')
    let calls = 0
    const options = handlerOptions(() => {
      calls += 1
      return receipt()
    })
    const send = (body: unknown) =>
      handleCompanyPrivateOperationExecution(
        new Request(ENDPOINT, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${TRANSPORT_CREDENTIAL}`,
            'content-type': 'application/json',
            'x-company-client-node': 'mini',
            'x-company-request-id': executionRequest().operationId,
          },
          body: JSON.stringify(body),
        }),
        options,
        { remoteAddress: '127.0.0.1' },
      )
    expect((await send(signedEnvelope(permit, untrustedPrivateKey))).status).toBe(409)
    const tampered = signedEnvelope(permit)
    tampered.permit = { ...tampered.permit, workerId: 'builder-mini' }
    expect((await send(tampered)).status).toBe(409)
    expect(calls).toBe(0)
  })

  it('rejects wrong-node, future and expired permits before execution', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    let calls = 0
    const base = handlerOptions(() => {
      calls += 1
      return receipt()
    })
    const requestWith = async (
      options: CompanyPrivateOperationHandlerOptions,
      candidate: CompanyDispatchOperationPermitV1,
    ) =>
      handleCompanyPrivateOperationExecution(
        new Request(ENDPOINT, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${TRANSPORT_CREDENTIAL}`,
            'content-type': 'application/json',
            'x-company-client-node': 'mini',
            'x-company-request-id': executionRequest().operationId,
          },
          body: JSON.stringify(signedEnvelope(candidate)),
        }),
        options,
        { remoteAddress: '127.0.0.1' },
      )
    expect(
      (await requestWith(
        handlerOptions(base.executor, {
          localExecutionIdentity: {
            workerId: 'builder-mini',
            nodeId: 'mini',
            runId: 'run-transport-001',
          },
        }),
        permit,
      )).status,
    ).toBe(409)
    expect(
      (await requestWith(handlerOptions(base.executor, { nowMs: () => NOW + 999 }), permit)).status,
    ).toBe(409)
    expect(
      (await requestWith(handlerOptions(base.executor, { nowMs: () => NOW + 6_000 }), permit)).status,
    ).toBe(409)
    expect(calls).toBe(0)
  })

  it('rechecks permit expiry immediately before executor invocation', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    let clockReads = 0
    let calls = 0
    const options = handlerOptions(
      () => {
        calls += 1
        return receipt()
      },
      {
        nowMs: () => {
          clockReads += 1
          return clockReads === 1 ? NOW + 1_000 : NOW + 6_000
        },
      },
    )
    const response = await handleCompanyPrivateOperationExecution(
      new Request(ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TRANSPORT_CREDENTIAL}`,
          'content-type': 'application/json',
          'x-company-client-node': 'mini',
          'x-company-request-id': executionRequest().operationId,
        },
        body: JSON.stringify(signedEnvelope(permit)),
      }),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    expect(response.status).toBe(409)
    expect(calls).toBe(0)
  })

  it('bounds declared and streamed request bodies before parsing', async () => {
    const options = handlerOptions(() => receipt())
    const headers = {
      authorization: `Bearer ${TRANSPORT_CREDENTIAL}`,
      'content-type': 'application/json',
      'x-company-client-node': 'mini',
    }
    const declared = await handleCompanyPrivateOperationExecution(
      new Request(ENDPOINT, {
        method: 'POST',
        headers: { ...headers, 'content-length': String(65 * 1024) },
        body: '{}',
      }),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    expect(declared.status).toBe(413)

    const streamed = await handleCompanyPrivateOperationExecution(
      new Request(ENDPOINT, {
        method: 'POST',
        headers,
        body: new Uint8Array(65 * 1024),
      }),
      options,
      { remoteAddress: '127.0.0.1' },
    )
    expect(streamed.status).toBe(413)
  })

  it('pins client endpoints to exact private HTTP targets', () => {
    const invalid = [
      `http://example.com:3192${COMPANY_PRIVATE_OPERATION_ROUTE}`,
      `http://localhost:3192${COMPANY_PRIVATE_OPERATION_ROUTE}`,
      `http://192.168.1.10:3192${COMPANY_PRIVATE_OPERATION_ROUTE}`,
      `https://127.0.0.1:3192${COMPANY_PRIVATE_OPERATION_ROUTE}`,
      `http://127.0.0.1:3192${COMPANY_PRIVATE_OPERATION_ROUTE}?next=1`,
      `http://user@127.0.0.1:3192${COMPANY_PRIVATE_OPERATION_ROUTE}`,
      'http://127.0.0.1:3192/wrong',
    ]
    for (const endpoint of invalid) {
      expect(() =>
        createCompanyPrivateOperationTransportExecutor({
          endpoint,
          credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
          timeoutMs: 1_000,
        }),
      ).toThrow(CompanyPrivateOperationTransportError)
    }
    expect(() =>
      createCompanyPrivateOperationTransportExecutor({
        endpoint: `http://100.64.1.2:3192${COMPANY_PRIVATE_OPERATION_ROUTE}`,
        credentialProvider: () => TRANSPORT_CREDENTIAL,
        signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
        signingKeyId: TRANSPORT_SIGNING_KEY_ID,
        transportSecurity: 'tailscale-wireguard',
        timeoutMs: 1_000,
      }),
    ).not.toThrow()
  })

  it('treats transport, response-binding and executor failures as uncertain', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    const networkFailure = createCompanyPrivateOperationTransportExecutor({
      endpoint: ENDPOINT,
      credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
      timeoutMs: 100,
      fetchImpl: () => Promise.reject(new Error('partition')),
    })
    await expect(networkFailure(executionRequest(), permit)).rejects.toBeInstanceOf(
      CompanyPrivateOperationTransportUncertainError,
    )

    const mismatched = createCompanyPrivateOperationTransportExecutor({
      endpoint: ENDPOINT,
      credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
      timeoutMs: 100,
      fetchImpl: () => Promise.resolve(Response.json(
        {
          schemaVersion: 1,
          kind: 'company-private-operation-execute-response',
          requestId: 'wrong',
          operationId: executionRequest().operationId,
          receipt: receipt(),
        },
        {
          headers: {
            'cache-control': 'no-store',
            'x-company-request-id': 'wrong',
          },
        },
      )),
    })
    await expect(mismatched(executionRequest(), permit)).rejects.toBeInstanceOf(
      CompanyPrivateOperationTransportUncertainError,
    )

    const uncertainServer = createCompanyPrivateOperationTransportExecutor({
      endpoint: ENDPOINT,
      credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
      timeoutMs: 100,
      fetchImpl: loopbackFetch(
        handlerOptions(() => {
          throw new Error('provider outcome unknown')
        }),
      ),
    })
    await expect(uncertainServer(executionRequest(), permit)).rejects.toBeInstanceOf(
      CompanyPrivateOperationTransportUncertainError,
    )
  })

  it('keeps transport source inactive until an external deployment layer listens', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/server/company-private-operation-transport.ts'),
      'utf8',
    )
    expect(source).not.toMatch(/\.listen\s*\(/)
    expect(source).not.toMatch(/child_process|spawn\s*\(|execFile\s*\(/)
    expect(source).not.toMatch(/setInterval\s*\(|LaunchAgent|launchctl/)
  })

  it('does not serialize transport or permit credentials into request or response bodies', async () => {
    const { writer } = fixture()
    const permit = reservePermit(writer)
    let serialized = ''
    const executor = createCompanyPrivateOperationTransportExecutor({
      endpoint: ENDPOINT,
      credentialProvider: () => TRANSPORT_CREDENTIAL,
      signingKeyProvider: () => TRANSPORT_PRIVATE_KEY,
      signingKeyId: TRANSPORT_SIGNING_KEY_ID,
      transportSecurity: 'loopback-test',
      timeoutMs: 1_000,
      fetchImpl: async (input, init) => {
        serialized = String(init?.body ?? '')
        return loopbackFetch(handlerOptions(() => receipt()))(input, init)
      },
    })
    await executor(executionRequest(), permit)
    expect(serialized).not.toContain(TRANSPORT_CREDENTIAL)
    expect(serialized).not.toContain(PERMIT_KEY.toString('hex'))
  })
})
