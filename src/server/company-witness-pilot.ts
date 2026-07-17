import { createHash, timingSafeEqual } from 'node:crypto'
import { isLeaseActive } from '../lib/company-host-lease'
import type {
  BoardHostControlState,
  BoardHostId,
} from '../lib/company-host-lease'

const MAX_BODY_BYTES = 1_024
const MAX_CREDENTIAL_BYTES = 256
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const EXACT_KEYS = [
  'action',
  'expectedEpoch',
  'hostId',
  'requestId',
  'requestedTtlMs',
  'schemaVersion',
] as const

export type WitnessPilotOptions = {
  credential?: string
  now?: number
}

type LeaseDecisionRequest = {
  schemaVersion: 1
  action: 'evaluate-lease'
  hostId: BoardHostId
  expectedEpoch: number
  requestedTtlMs: number
  requestId: string
}

function response(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
    },
  })
}

function configuredCredential(options: WitnessPilotOptions): string {
  return options.credential ?? process.env.COMPANY_BOARD_WITNESS_KEY?.trim() ?? ''
}

function constantTimeCredentialMatch(candidate: string, expected: string): boolean {
  if (
    candidate.length === 0 ||
    expected.length === 0 ||
    Buffer.byteLength(candidate) > MAX_CREDENTIAL_BYTES ||
    Buffer.byteLength(expected) > MAX_CREDENTIAL_BYTES
  ) {
    return false
  }
  const candidateDigest = createHash('sha256').update(candidate).digest()
  const expectedDigest = createHash('sha256').update(expected).digest()
  return timingSafeEqual(candidateDigest, expectedDigest)
}

export function authenticateWitnessCredential(
  authorization: string | null,
  expected: string,
): boolean {
  if (!authorization?.startsWith('Bearer ')) return false
  const candidate = authorization.slice('Bearer '.length)
  return constantTimeCredentialMatch(candidate, expected)
}

function parseContentLength(request: Request): number | null {
  const raw = request.headers.get('content-length')
  if (raw === null) return null
  if (!/^\d+$/.test(raw)) return Number.NaN
  return Number(raw)
}

function validateRequest(input: unknown): LeaseDecisionRequest | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const record = input as Record<string, unknown>
  const keys = Object.keys(record).sort()
  if (keys.length !== EXACT_KEYS.length || keys.some((key, i) => key !== EXACT_KEYS[i])) {
    return null
  }
  if (
    record.schemaVersion !== 1 ||
    record.action !== 'evaluate-lease' ||
    (record.hostId !== 'mini' && record.hostId !== 'mac-studio') ||
    !Number.isSafeInteger(record.expectedEpoch) ||
    (record.expectedEpoch as number) < 0 ||
    !Number.isSafeInteger(record.requestedTtlMs) ||
    (record.requestedTtlMs as number) < 5_000 ||
    (record.requestedTtlMs as number) > 300_000 ||
    typeof record.requestId !== 'string' ||
    !REQUEST_ID_PATTERN.test(record.requestId)
  ) {
    return null
  }
  return record as LeaseDecisionRequest
}

export function witnessStatus(state: BoardHostControlState, now = Date.now()) {
  const lease = isLeaseActive(state.lease, now) ? state.lease : null
  return {
    schemaVersion: 1,
    pilot: 'mini-witness',
    sourceOnly: true,
    writeEnabled: false,
    remoteDispatchEnabled: false,
    automaticFailoverEnabled: false,
    allowedHosts: ['mac-studio', 'mini'],
    lease: lease
      ? {
          holderId: lease.holderId,
          epoch: lease.epoch,
          expiresAt: lease.expiresAt,
        }
      : null,
    lastEpoch: state.lastEpoch,
  }
}

export async function handleWitnessLeaseSimulation(
  request: Request,
  state: BoardHostControlState,
  options: WitnessPilotOptions = {},
): Promise<Response> {
  if (request.method !== 'POST') {
    return response(405, { error: 'Method not allowed', writeEnabled: false })
  }
  const expectedCredential = configuredCredential(options)
  if (!expectedCredential) {
    return response(503, { error: 'Witness credential unavailable', writeEnabled: false })
  }
  if (
    !authenticateWitnessCredential(
      request.headers.get('authorization'),
      expectedCredential,
    )
  ) {
    return response(401, { error: 'Unauthorized', writeEnabled: false })
  }
  const headerHost = request.headers.get('x-company-host-id')
  if (headerHost === 'ice') {
    return response(403, { error: 'Host is not authorized for witness decisions', writeEnabled: false })
  }
  if (headerHost !== 'mini' && headerHost !== 'mac-studio') {
    return response(403, { error: 'Host is not authorized for witness decisions', writeEnabled: false })
  }
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') {
    return response(415, { error: 'Content-Type must be application/json', writeEnabled: false })
  }
  const contentLength = parseContentLength(request)
  if (Number.isNaN(contentLength) || (contentLength !== null && contentLength > MAX_BODY_BYTES)) {
    return response(413, { error: 'Payload too large', writeEnabled: false })
  }
  let raw: string
  try {
    raw = await request.text()
  } catch {
    return response(400, { error: 'Malformed request body', writeEnabled: false })
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
    return response(413, { error: 'Payload too large', writeEnabled: false })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return response(400, { error: 'Malformed JSON', writeEnabled: false })
  }
  const input = validateRequest(parsed)
  if (!input) {
    return response(400, { error: 'Invalid witness request', writeEnabled: false })
  }
  if (input.hostId !== headerHost) {
    return response(403, { error: 'Host identity mismatch', writeEnabled: false })
  }

  const now = options.now ?? Date.now()
  const activeLease = isLeaseActive(state.lease, now) ? state.lease : null
  let reason = 'eligible-for-production-gate-review'
  let eligible = true
  if (!activeLease) {
    eligible = false
    reason = state.lease ? 'lease-expired' : 'no-active-lease'
  } else if (input.expectedEpoch !== activeLease.epoch) {
    eligible = false
    reason = 'stale-epoch'
  } else if (input.hostId !== activeLease.holderId) {
    eligible = false
    reason = 'wrong-holder'
  }

  return response(200, {
    schemaVersion: 1,
    requestId: input.requestId,
    hostId: input.hostId,
    expectedEpoch: input.expectedEpoch,
    eligible,
    reason,
    simulated: true,
    writeEnabled: false,
    sequenceIssued: false,
  })
}
