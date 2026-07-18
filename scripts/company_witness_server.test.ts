import { mkdtempSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import { validateCompanyReplicaTransportSnapshot } from '../src/server/company-event-replica-transport'
import {
  createCompanyWitnessServer,
  isPrivateWitnessHost,
} from './company_witness_server'

const services: Array<ReturnType<typeof createCompanyWitnessServer>> = []

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()))
})

function requestBody(expectedEpoch: number) {
  return {
    schemaVersion: 1,
    action: 'evaluate-lease',
    hostId: 'mini',
    expectedEpoch,
    requestedTtlMs: 5_000,
    requestId: `witness-${expectedEpoch}`,
  }
}

async function slowChunkedGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; connection: string | undefined }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      url,
      { method: 'GET', headers },
      (response) => {
        response.resume()
        response.once('end', () => {
          request.destroy()
          resolve({
            status: response.statusCode ?? 0,
            connection: response.headers.connection,
          })
        })
      },
    )
    const timeout = setTimeout(() => {
      request.destroy()
      reject(new Error('slow chunked request was not closed'))
    }, 1_000)
    request.once('error', reject)
    request.once('close', () => clearTimeout(timeout))
    request.write('not-allowed')
  })
}

describe('private Company witness server', () => {
  it('allows only loopback and Tailscale CGNAT bindings', () => {
    expect(isPrivateWitnessHost('127.0.0.1')).toBe(true)
    expect(isPrivateWitnessHost('100.82.226.48')).toBe(true)
    expect(isPrivateWitnessHost('100.127.255.255')).toBe(true)
    expect(isPrivateWitnessHost('100.128.0.1')).toBe(false)
    expect(isPrivateWitnessHost('192.168.1.10')).toBe(false)
    expect(isPrivateWitnessHost('0.0.0.0')).toBe(false)
    expect(() =>
      createCompanyWitnessServer({
        stateDir: '/tmp/unused',
        credential: 'secret',
        host: '0.0.0.0',
      }),
    ).toThrow('loopback or a Tailscale CGNAT address')
    expect(() =>
      createCompanyWitnessServer({
        stateDir: '/tmp/unused',
        credential: 'shared-secret',
        replicaCredential: 'shared-secret',
        replicaSourceHostId: 'mini',
      }),
    ).toThrow('replica endpoint configuration is invalid')
  })

  it('serves health and authenticated read-only lease decisions', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'company-witness-server-'))
    const now = Date.now()
    new CompanyHostControlStore(
      getCompanyBoardPaths(stateDir).hostControl,
    ).claim('mini', now, 60_000)
    const credential = 'witness-test-credential'
    const service = createCompanyWitnessServer({
      stateDir,
      credential,
      host: '127.0.0.1',
      port: 0,
    })
    services.push(service)
    const address = await service.listen()
    const base = `http://127.0.0.1:${address.port}`

    const health = await fetch(`${base}/health`)
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({
      ok: true,
      privateBinding: true,
      writeEnabled: false,
    })
    expect(await slowChunkedGet(`${base}/health`)).toEqual({
      status: 400,
      connection: 'close',
    })
    expect(await slowChunkedGet(`${base}/unknown`)).toEqual({
      status: 400,
      connection: 'close',
    })

    const unauthorized = await fetch(`${base}/api/company-board-witness`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-company-host-id': 'mini',
      },
      body: JSON.stringify(requestBody(1)),
    })
    expect(unauthorized.status).toBe(401)

    const unauthenticatedStatus = await fetch(
      `${base}/api/company-board-witness`,
    )
    expect(unauthenticatedStatus.status).toBe(401)
    const authenticatedStatus = await fetch(
      `${base}/api/company-board-witness`,
      { headers: { authorization: `Bearer ${credential}` } },
    )
    expect(authenticatedStatus.status).toBe(405)

    const authorized = await fetch(`${base}/api/company-board-witness`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
        'x-company-host-id': 'mini',
      },
      body: JSON.stringify(requestBody(1)),
    })
    expect(authorized.status).toBe(200)
    expect(await authorized.json()).toMatchObject({
      eligible: true,
      reason: 'eligible-for-production-gate-review',
      simulated: true,
      writeEnabled: false,
      sequenceIssued: false,
    })
  })

  it('rejects stale epochs and Ice identity', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'company-witness-server-'))
    new CompanyHostControlStore(
      getCompanyBoardPaths(stateDir).hostControl,
    ).claim('mini', Date.now(), 60_000)
    const credential = 'witness-test-credential'
    const service = createCompanyWitnessServer({
      stateDir,
      credential,
      host: '127.0.0.1',
      port: 0,
    })
    services.push(service)
    const address = await service.listen()
    const url = `http://127.0.0.1:${address.port}/api/company-board-witness`

    const stale = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
        'x-company-host-id': 'mini',
      },
      body: JSON.stringify(requestBody(0)),
    })
    expect(await stale.json()).toMatchObject({
      eligible: false,
      reason: 'stale-epoch',
    })

    const ice = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
        'x-company-host-id': 'ice',
      },
      body: JSON.stringify(requestBody(1)),
    })
    expect(ice.status).toBe(403)
  })

  it('serves authenticated source snapshots only to the opposite host', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'company-replica-server-'))
    new CompanyHostControlStore(
      getCompanyBoardPaths(stateDir).hostControl,
    ).claim('mini', Date.now(), 60_000)
    const service = createCompanyWitnessServer({
      stateDir,
      credential: 'witness-test-credential',
      replicaCredential: 'replica-test-credential',
      replicaSourceHostId: 'mini',
      host: '127.0.0.1',
      port: 0,
    })
    services.push(service)
    const address = await service.listen()
    const url = `http://127.0.0.1:${address.port}/api/company-board-replica/v1/snapshot`

    const unauthorized = await fetch(url, {
      headers: {
        'x-company-replica-client': 'mac-studio',
        'x-company-replica-request-id': 'server-pull-1',
      },
    })
    expect(unauthorized.status).toBe(401)

    const wrongClient = await fetch(url, {
      headers: {
        authorization: 'Bearer replica-test-credential',
        'x-company-replica-client': 'mini',
        'x-company-replica-request-id': 'server-pull-2',
      },
    })
    expect(wrongClient.status).toBe(403)

    const chunkedResult = await slowChunkedGet(url, {
      authorization: 'Bearer replica-test-credential',
      'x-company-replica-client': 'mac-studio',
      'x-company-replica-request-id': 'server-pull-chunked',
    })
    expect(chunkedResult).toEqual({ status: 400, connection: 'close' })

    const response = await fetch(url, {
      headers: {
        authorization: 'Bearer replica-test-credential',
        'x-company-replica-client': 'mac-studio',
        'x-company-replica-request-id': 'server-pull-3',
      },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-company-replica-request-id')).toBe(
      'server-pull-3',
    )
    const body = (await response.json()) as {
      schemaVersion: number
      kind: string
      requestId: string
      snapshot: unknown
    }
    expect(body).toMatchObject({
      schemaVersion: 1,
      kind: 'company-event-replica-response',
      requestId: 'server-pull-3',
    })
    expect(validateCompanyReplicaTransportSnapshot(body.snapshot)).toMatchObject({
      sourceLease: { hostId: 'mini', epoch: 1 },
      events: [],
      sequenceState: { lastSequence: 0, sourceIntents: {} },
    })
  })
})
