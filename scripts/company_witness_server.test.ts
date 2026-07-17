import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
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
})
