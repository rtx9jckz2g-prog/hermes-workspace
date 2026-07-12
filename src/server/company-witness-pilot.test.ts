import { describe, expect, it } from 'vitest'
import {
  handleWitnessLeaseSimulation,
  witnessStatus,
} from './company-witness-pilot'
import type { BoardHostControlState } from '../lib/company-host-lease'

const KEY = 'fixture-witness-key-not-real'
const NOW = Date.parse('2026-07-13T00:00:10.000Z')

function state(overrides: Partial<BoardHostControlState> = {}): BoardHostControlState {
  return {
    schemaVersion: 1,
    lastEpoch: 3,
    lease: {
      schemaVersion: 1,
      holderId: 'mac-studio',
      epoch: 3,
      issuedAt: '2026-07-13T00:00:00.000Z',
      lastRenewedAt: '2026-07-13T00:00:05.000Z',
      expiresAt: '2026-07-13T00:00:30.000Z',
    },
    ...overrides,
  }
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    action: 'evaluate-lease',
    hostId: 'mac-studio',
    expectedEpoch: 3,
    requestedTtlMs: 30_000,
    requestId: 'fixture-request-1',
    ...overrides,
  }
}

function request(
  payload: unknown = body(),
  overrides: {
    key?: string | null
    host?: string
    contentType?: string
    method?: string
    raw?: string
    contentLength?: string
  } = {},
) {
  const raw = overrides.raw ?? JSON.stringify(payload)
  const headers = new Headers({
    'content-type': overrides.contentType ?? 'application/json',
    'x-company-host-id': overrides.host ?? 'mac-studio',
  })
  if (overrides.key !== null) {
    headers.set('authorization', `Bearer ${overrides.key ?? KEY}`)
  }
  if (overrides.contentLength) headers.set('content-length', overrides.contentLength)
  return new Request('http://localhost/api/company-board-witness', {
    method: overrides.method ?? 'POST',
    headers,
    body: overrides.method === 'GET' ? undefined : raw,
  })
}

async function result(req: Request, control = state(), credential = KEY) {
  const response = await handleWitnessLeaseSimulation(req, control, {
    credential,
    now: NOW,
  })
  return { response, json: await response.json() }
}

describe('authenticated Mini witness pilot', () => {
  it('exposes read-safe status without secrets or write readiness', () => {
    expect(witnessStatus(state(), NOW)).toEqual({
      schemaVersion: 1,
      pilot: 'mini-witness',
      sourceOnly: true,
      writeEnabled: false,
      remoteDispatchEnabled: false,
      automaticFailoverEnabled: false,
      allowedHosts: ['mac-studio', 'mini'],
      lease: {
        holderId: 'mac-studio',
        epoch: 3,
        expiresAt: '2026-07-13T00:00:30.000Z',
      },
      lastEpoch: 3,
    })
  })

  it('rejects unauthenticated and invalid credentials', async () => {
    expect((await result(request(body(), { key: null }))).response.status).toBe(401)
    expect((await result(request(body(), { key: 'wrong' }))).response.status).toBe(401)
  })

  it('fails closed when machine credential config is missing', async () => {
    const { response, json } = await result(request(), state(), '')
    expect(response.status).toBe(503)
    expect(json.writeEnabled).toBe(false)
  })

  it('separates host identity from credential and rejects Ice', async () => {
    expect((await result(request(body(), { host: 'ice' }))).response.status).toBe(403)
    const mismatch = await result(request(body({ hostId: 'mini' })))
    expect(mismatch.response.status).toBe(403)
    expect(mismatch.json.error).toBe('Host identity mismatch')
  })

  it('rejects malformed, non-allowlisted, non-JSON and oversized payloads', async () => {
    expect((await result(request(null, { raw: '{' }))).response.status).toBe(400)
    expect((await result(request(body({ prompt: 'forbidden' })))).response.status).toBe(400)
    expect((await result(request(body(), { contentType: 'text/plain' }))).response.status).toBe(415)
    expect((await result(request(body(), { contentLength: '1025' }))).response.status).toBe(413)
    expect((await result(request(body(), { raw: 'x'.repeat(1025) }))).response.status).toBe(413)
  })

  it('accepts only POST for simulation', async () => {
    expect((await result(request(body(), { method: 'GET' }))).response.status).toBe(405)
  })

  it('simulates valid holder decision without mutation or sequence issue', async () => {
    const control = state()
    const before = structuredClone(control)
    const { response, json } = await result(request(), control)
    expect(response.status).toBe(200)
    expect(json).toMatchObject({
      eligible: true,
      reason: 'eligible-for-production-gate-review',
      simulated: true,
      writeEnabled: false,
      sequenceIssued: false,
    })
    expect(control).toEqual(before)
  })

  it('rejects stale epoch, wrong holder and expired lease decisions', async () => {
    expect((await result(request(body({ expectedEpoch: 2 })))).json.reason).toBe('stale-epoch')
    const mini = request(body({ hostId: 'mini' }), { host: 'mini' })
    expect((await result(mini)).json.reason).toBe('wrong-holder')
    const expired = state({
      lease: { ...state().lease!, expiresAt: '2026-07-13T00:00:09.000Z' },
    })
    expect((await result(request(), expired)).json.reason).toBe('lease-expired')
  })

  it('handles duplicate/replay deterministically and never allocates sequence', async () => {
    const first = await result(request())
    const replay = await result(request())
    expect(replay.json).toEqual(first.json)
    expect(replay.json.sequenceIssued).toBe(false)
  })

  it('keeps all mutation authority write-disabled', async () => {
    const { json } = await result(request())
    expect(json.writeEnabled).toBe(false)
    expect(json).not.toHaveProperty('sequence')
    expect(json).not.toHaveProperty('token')
    expect(json).not.toHaveProperty('credential')
  })
})
