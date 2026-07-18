import { Buffer } from 'node:buffer'
import { mkdtempSync, renameSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from './company-board-paths'
import { handleCompanyCentralIntentIntake } from './company-central-intent-intake'
import {
  CompanyWorkerIntentSpool,
  checksumCompanyWorkerIntent,
  createCompanyWorkerIntentKey,
  getCompanyWorkerIntentKeyPath,
  readCompanyWorkerIntentKey,
  signCompanyWorkerIntent,
} from './company-worker-event-intent'
import type {
  CompanyWorkerIntent,
  UnsignedCompanyWorkerIntentV1,
  UnsignedCompanyWorkerIntentV2,
} from './company-worker-event-intent'

const CREDENTIAL = 'central-intake-test-credential'

function fixture() {
  const stateDir = mkdtempSync(join(tmpdir(), 'central-intake-'))
  const paths = getCompanyBoardPaths(stateDir)
  const keyPath = getCompanyWorkerIntentKeyPath(paths.workerIntentKeys, 'mac-pm')
  createCompanyWorkerIntentKey(keyPath)
  const key = readCompanyWorkerIntentKey(keyPath)
  return { stateDir, paths, key, keyPath }
}

function intent(key: Buffer, overrides: Partial<UnsignedCompanyWorkerIntentV1> = {}) {
  return signCompanyWorkerIntent({
    schemaVersion: 1,
    intentId: 'mac-pm-heartbeat-001',
    companyId: 'minisoft-ai',
    workerId: 'mac-pm',
    actorId: 'mac-pm',
    teamId: 'mac-studio',
    nodeId: 'mac-studio',
    taskId: null,
    runId: 'central-intake-run-001',
    occurredAt: '2026-07-18T07:00:00.000Z',
    eventType: 'worker.heartbeat',
    payload: {
      workerId: 'mac-pm',
      status: 'working',
      lastSeen: '2026-07-18T07:00:00.000Z',
    },
    ...overrides,
  } as UnsignedCompanyWorkerIntentV1, key)
}

function claimedTaskIntent(key: Buffer) {
  return signCompanyWorkerIntent(
    {
      schemaVersion: 2,
      intentId: 'mac-pm-task-v2-001',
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
    } satisfies UnsignedCompanyWorkerIntentV2,
    key,
  )
}

function request(payload: unknown, credential = CREDENTIAL, method = 'POST') {
  return new Request('http://100.82.226.48/v1/company-central-intents', {
    method,
    headers: {
      authorization: `Bearer ${credential}`,
      'content-type': 'application/json',
    },
    body: method === 'POST' ? JSON.stringify(payload) : undefined,
  })
}

function body(intents: Array<unknown>) {
  return {
    schemaVersion: 1,
    kind: 'company-central-intent-batch',
    requestId: 'central-request-001',
    clientHostId: 'mac-studio',
    intents,
  }
}

async function parsed(response: Response) {
  return response.json() as Promise<Record<string, unknown>>
}

describe('Mini central authoritative intent intake', () => {
  it('authenticates and durably enqueues an owner-approved Mac PM intent', async () => {
    const { stateDir, paths, key } = fixture()
    const response = await handleCompanyCentralIntentIntake(
      request(body([intent(key)])),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )

    expect(response.status).toBe(202)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await parsed(response)).toEqual({
      schemaVersion: 1,
      kind: 'company-central-intent-intake-result',
      requestId: 'central-request-001',
      state: 'accepted',
      code: 'accepted',
      accepted: 1,
      committed: false,
      writeEnabled: false,
      automaticFailoverEnabled: false,
      remoteDispatchEnabled: false,
    })
    const spool = new CompanyWorkerIntentSpool(
      paths.workerIntentSpool,
      () => key,
    )
    expect(spool.pending()).toHaveLength(1)
  })

  it('durably accepts a claim-bound V2 Mac task intent without committing it', async () => {
    const { stateDir, paths, key } = fixture()
    const signed = claimedTaskIntent(key)
    const response = await handleCompanyCentralIntentIntake(
      request(body([signed])),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )
    expect(response.status).toBe(202)
    expect(await parsed(response)).toMatchObject({
      code: 'accepted',
      accepted: 1,
      committed: false,
      remoteDispatchEnabled: false,
    })
    const spool = new CompanyWorkerIntentSpool<CompanyWorkerIntent>(
      paths.workerIntentSpool,
      () => key,
    )
    expect(spool.pending()).toEqual([signed])
  })

  it('rejects an unbound V1 Mac task mutation without persisting it', async () => {
    const { stateDir, paths, key } = fixture()
    const unsigned = {
      schemaVersion: 1,
      intentId: 'mac-pm-task-v1-unbound',
      companyId: 'minisoft-ai',
      workerId: 'mac-pm',
      actorId: 'mac-pm',
      teamId: 'mac-studio',
      nodeId: 'mac-studio',
      taskId: 'TASK-001',
      runId: 'run-001',
      occurredAt: '2026-07-18T08:00:10.000Z',
      eventType: 'task.transitioned',
      payload: {
        from: 'working',
        to: 'review_requested',
        revision: 0,
        reason: null,
      },
    } satisfies UnsignedCompanyWorkerIntentV1
    const unbound = {
      ...unsigned,
      checksum: checksumCompanyWorkerIntent(unsigned, key),
    }
    const response = await handleCompanyCentralIntentIntake(
      request(body([unbound])),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )
    expect(response.status).toBe(422)
    expect(await parsed(response)).toMatchObject({
      code: 'intent-invalid',
      accepted: 0,
      committed: false,
    })
    const spool = new CompanyWorkerIntentSpool<CompanyWorkerIntent>(
      paths.workerIntentSpool,
      () => key,
    )
    expect(spool.pending()).toEqual([])
  })

  it('rejects multi-intent publication until atomic batch manifests exist', async () => {
    const { stateDir, paths, key } = fixture()
    const signed = intent(key)
    const response = await handleCompanyCentralIntentIntake(
      request(body([signed, { ...signed, intentId: 'mac-pm-heartbeat-002' }])),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )
    expect(response.status).toBe(400)
    expect(await parsed(response)).toMatchObject({
      code: 'request-invalid',
      accepted: 0,
    })
    const spool = new CompanyWorkerIntentSpool(paths.workerIntentSpool, () => key)
    expect(spool.pending()).toEqual([])
  })

  it('is idempotent for an exact retried signed intent', async () => {
    const { stateDir, paths, key } = fixture()
    const signed = intent(key)
    const options = {
      stateDir,
      credential: CREDENTIAL,
      allowedClientHostId: 'mac-studio' as const,
    }
    expect((await handleCompanyCentralIntentIntake(request(body([signed])), options)).status).toBe(202)
    expect((await handleCompanyCentralIntentIntake(request(body([signed])), options)).status).toBe(202)
    const spool = new CompanyWorkerIntentSpool(paths.workerIntentSpool, () => key)
    expect(spool.pending()).toHaveLength(1)
  })

  it('rejects missing authentication before disclosing request validity', async () => {
    const { stateDir, key } = fixture()
    const response = await handleCompanyCentralIntentIntake(
      new Request('http://100.82.226.48/v1/company-central-intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body([intent(key)])),
      }),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )
    expect(response.status).toBe(401)
    expect(await parsed(response)).toMatchObject({
      requestId: null,
      code: 'unauthorized',
      accepted: 0,
      committed: false,
    })
  })

  it('rejects another client host or an intent claiming another execution node', async () => {
    const { stateDir, key } = fixture()
    const wrongClient = body([intent(key)])
    wrongClient.clientHostId = 'mini'
    const options = {
      stateDir,
      credential: CREDENTIAL,
      allowedClientHostId: 'mac-studio' as const,
    }
    expect(
      await parsed(await handleCompanyCentralIntentIntake(request(wrongClient), options)),
    ).toMatchObject({ code: 'client-host-rejected', accepted: 0 })

    const forgedNode = {
      ...intent(key),
      nodeId: 'mini',
    }
    expect(
      await parsed(
        await handleCompanyCentralIntentIntake(
          request(body([forgedNode])),
          options,
        ),
      ),
    ).toMatchObject({ code: 'client-host-rejected', accepted: 0 })
  })

  it('rejects a valid-looking intent signed by the wrong worker key', async () => {
    const { stateDir, key } = fixture()
    const wrongKey = Buffer.alloc(32, 99)
    const response = await handleCompanyCentralIntentIntake(
      request(body([intent(wrongKey)])),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )
    expect(response.status).toBe(422)
    expect(await parsed(response)).toMatchObject({
      code: 'intent-invalid',
      accepted: 0,
      writeEnabled: false,
    })
    expect(key).not.toEqual(wrongKey)
  })

  it('classifies a symlinked key directory as a storage failure', async () => {
    const { stateDir, paths, key } = fixture()
    const realKeyDirectory = `${paths.workerIntentKeys}.real`
    renameSync(paths.workerIntentKeys, realKeyDirectory)
    symlinkSync(realKeyDirectory, paths.workerIntentKeys, 'dir')

    const response = await handleCompanyCentralIntentIntake(
      request(body([intent(key)])),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )
    expect(response.status).toBe(503)
    expect(await parsed(response)).toMatchObject({
      code: 'storage-failure',
      accepted: 0,
      committed: false,
    })
    const spool = new CompanyWorkerIntentSpool(
      paths.workerIntentSpool,
      () => key,
    )
    expect(spool.pending()).toEqual([])
  })

  it('classifies key-path integrity failures as storage failures', async () => {
    const { stateDir, key, keyPath } = fixture()
    const realKeyPath = `${keyPath}.real`
    renameSync(keyPath, realKeyPath)
    symlinkSync(realKeyPath, keyPath)
    const response = await handleCompanyCentralIntentIntake(
      request(body([intent(key)])),
      { stateDir, credential: CREDENTIAL, allowedClientHostId: 'mac-studio' },
    )
    expect(response.status).toBe(503)
    expect(await parsed(response)).toMatchObject({
      code: 'storage-failure',
      accepted: 0,
    })
  })

  it('returns conflict for the same intent ID with different valid content', async () => {
    const { stateDir, key } = fixture()
    const options = {
      stateDir,
      credential: CREDENTIAL,
      allowedClientHostId: 'mac-studio' as const,
    }
    expect((await handleCompanyCentralIntentIntake(
      request(body([intent(key)])),
      options,
    )).status).toBe(202)
    const changed = intent(key, {
      occurredAt: '2026-07-18T07:00:01.000Z',
      payload: {
        workerId: 'mac-pm',
        status: 'working',
        lastSeen: '2026-07-18T07:00:01.000Z',
      },
    } as Partial<UnsignedCompanyWorkerIntentV1>)
    const response = await handleCompanyCentralIntentIntake(
      request(body([changed])),
      options,
    )
    expect(response.status).toBe(409)
    expect(await parsed(response)).toMatchObject({
      code: 'intent-conflict',
      accepted: 0,
    })
  })

  it('rejects unknown request keys and oversized bodies', async () => {
    const { stateDir, key } = fixture()
    const options = {
      stateDir,
      credential: CREDENTIAL,
      allowedClientHostId: 'mac-studio' as const,
    }
    expect(
      await parsed(
        await handleCompanyCentralIntentIntake(
          request({ ...body([intent(key)]), extra: true }),
          options,
        ),
      ),
    ).toMatchObject({ code: 'request-invalid', accepted: 0 })

    const oversized = new Request(
      'http://100.82.226.48/v1/company-central-intents',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CREDENTIAL}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ padding: 'x'.repeat(256 * 1024) }),
      },
    )
    const response = await handleCompanyCentralIntentIntake(oversized, options)
    expect(response.status).toBe(413)
    expect(await parsed(response)).toMatchObject({ code: 'body-too-large' })

    let cancelled = false
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(256 * 1024 + 1))
      },
      cancel() {
        cancelled = true
      },
    })
    const streamedResponse = await handleCompanyCentralIntentIntake(
      new Request(
        'http://100.82.226.48/v1/company-central-intents',
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${CREDENTIAL}`,
            'content-type': 'application/json',
          },
          body: streamed,
          duplex: 'half',
        } as RequestInit & { duplex: 'half' },
      ),
      options,
    )
    expect(streamedResponse.status).toBe(413)
    expect(cancelled).toBe(true)
  })
})
