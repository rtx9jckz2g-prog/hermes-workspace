import { mkdtempSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import {
  CompanyWorkerIntentSpool,
  createCompanyWorkerIntentKey,
  getCompanyWorkerIntentKeyPath,
  readCompanyWorkerIntentKey,
  signCompanyWorkerIntent,
} from '../src/server/company-worker-event-intent'
import { createCompanyCentralAuthorityServer } from './company_central_authority_server'
import type { UnsignedCompanyWorkerIntentV1 } from '../src/server/company-worker-event-intent'

const CREDENTIAL = 'central-authority-server-test-key'
const services: Array<ReturnType<typeof createCompanyCentralAuthorityServer>> = []

afterEach(async () => {
  await Promise.all(services.splice(0).map(async (service) => {
    if (service.server.listening) await service.close()
  }))
})

function fixture() {
  const stateDir = mkdtempSync(join(tmpdir(), 'central-authority-server-'))
  const paths = getCompanyBoardPaths(stateDir)
  const keyPath = getCompanyWorkerIntentKeyPath(paths.workerIntentKeys, 'mac-pm')
  createCompanyWorkerIntentKey(keyPath)
  const key = readCompanyWorkerIntentKey(keyPath)
  return { stateDir, paths, key }
}

function signedIntent(key: Buffer) {
  return signCompanyWorkerIntent({
    schemaVersion: 1,
    intentId: 'network-mac-pm-heartbeat-001',
    companyId: 'minisoft-ai',
    workerId: 'mac-pm',
    actorId: 'mac-pm',
    teamId: 'mac-studio',
    nodeId: 'mac-studio',
    taskId: null,
    runId: 'network-central-intake-001',
    occurredAt: '2026-07-18T07:30:00.000Z',
    eventType: 'worker.heartbeat',
    payload: {
      workerId: 'mac-pm',
      status: 'working',
      lastSeen: '2026-07-18T07:30:00.000Z',
    },
  } as UnsignedCompanyWorkerIntentV1, key)
}

async function running(stateDir: string) {
  const service = createCompanyCentralAuthorityServer({
    stateDir,
    credential: CREDENTIAL,
    witnessCredential: 'distinct-witness-test-key',
    replicaCredential: 'distinct-replica-test-key',
    host: '127.0.0.1',
    port: 0,
  })
  services.push(service)
  const address = await service.listen()
  return {
    service,
    baseUrl: `http://127.0.0.1:${address.port}`,
  }
}

async function slowChunkedGet(baseUrl: string, path: string): Promise<number> {
  const url = new URL(baseUrl)
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: url.hostname,
      port: Number(url.port),
      path,
      method: 'GET',
      headers: { 'transfer-encoding': 'chunked' },
    })
    const timeout = setTimeout(() => {
      request.destroy()
      reject(new Error('server waited for a forbidden GET body'))
    }, 1_000)
    request.once('response', (response) => {
      clearTimeout(timeout)
      response.resume()
      resolve(response.statusCode ?? 0)
      request.destroy()
    })
    request.once('error', reject)
    request.flushHeaders()
  })
}

describe('company central authority private server', () => {
  it('rejects public/private-LAN binds and credential reuse', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'central-authority-config-'))
    expect(() => createCompanyCentralAuthorityServer({
      stateDir,
      credential: CREDENTIAL,
      host: '0.0.0.0',
    })).toThrow('loopback or a Tailscale CGNAT')
    expect(() => createCompanyCentralAuthorityServer({
      stateDir,
      credential: CREDENTIAL,
      witnessCredential: CREDENTIAL,
    })).toThrow('missing, invalid, or reused')
    expect(() => createCompanyCentralAuthorityServer({
      stateDir,
      credential: CREDENTIAL,
      replicaCredential: CREDENTIAL,
    })).toThrow('missing, invalid, or reused')
  })

  it('reports read-only rollout flags without exposing credentials', async () => {
    const { stateDir } = fixture()
    const { baseUrl } = await running(stateDir)
    const response = await fetch(`${baseUrl}/health`)
    const body = await response.json() as Record<string, unknown>
    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      centralCommitHostId: 'mini',
      writeEnabled: false,
      automaticFailoverEnabled: false,
      remoteDispatchEnabled: false,
    })
    expect(JSON.stringify(body)).not.toContain(CREDENTIAL)
  })

  it('rejects a slow chunked GET body globally without waiting for EOF', async () => {
    const { stateDir } = fixture()
    const { baseUrl } = await running(stateDir)
    expect(await slowChunkedGet(baseUrl, '/health')).toBe(400)
    expect(await slowChunkedGet(baseUrl, '/unknown')).toBe(400)
  })

  it('accepts an authenticated Mac intent over the private endpoint', async () => {
    const { stateDir, paths, key } = fixture()
    const { baseUrl } = await running(stateDir)
    const response = await fetch(
      `${baseUrl}/api/company-board-authority/v1/intents`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CREDENTIAL}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          schemaVersion: 1,
          kind: 'company-central-intent-batch',
          requestId: 'network-central-request-001',
          clientHostId: 'mac-studio',
          intents: [signedIntent(key)],
        }),
      },
    )
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({
      requestId: 'network-central-request-001',
      accepted: 1,
      committed: false,
      writeEnabled: false,
    })
    const spool = new CompanyWorkerIntentSpool(paths.workerIntentSpool, () => key)
    expect(spool.pending()).toHaveLength(1)
  })

  it('rejects wrong authentication without creating pending work', async () => {
    const { stateDir, paths, key } = fixture()
    const { baseUrl } = await running(stateDir)
    const response = await fetch(
      `${baseUrl}/api/company-board-authority/v1/intents`,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer wrong-central-authority-key',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          schemaVersion: 1,
          kind: 'company-central-intent-batch',
          requestId: 'network-central-request-unauthorized',
          clientHostId: 'mac-studio',
          intents: [signedIntent(key)],
        }),
      },
    )
    expect(response.status).toBe(401)
    const spool = new CompanyWorkerIntentSpool(paths.workerIntentSpool, () => key)
    expect(spool.pending()).toEqual([])
  })

  it('rejects an oversized request before persistence', async () => {
    const { stateDir, paths, key } = fixture()
    const { baseUrl } = await running(stateDir)
    const response = await fetch(
      `${baseUrl}/api/company-board-authority/v1/intents`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CREDENTIAL}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ padding: 'x'.repeat(256 * 1024) }),
      },
    )
    expect(response.status).toBe(413)
    const spool = new CompanyWorkerIntentSpool(paths.workerIntentSpool, () => key)
    expect(spool.pending()).toEqual([])
  })
})
