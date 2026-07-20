import {
  createHash,
  sign as signBytes,
  timingSafeEqual,
  verify as verifyBytes,
} from 'node:crypto'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { Buffer } from 'node:buffer'

import {
  CompanyDispatchOperationPermitExpiredError,
  completeSandboxCompanyDispatchOperation,
  recoverReservedCompanyDispatchOperationPermit,
  runSandboxCompanyDispatchOperation,
  validateCompanyDispatchExecutionRequest,
  validateCompanySandboxExecutionReceipt,
} from './company-dispatch-operation-adapter'
import {
  MAX_COMPANY_OPERATION_PERMIT_TTL_MS,
  MIN_COMPANY_OPERATION_PERMIT_TTL_MS,
} from './company-dispatch-operation-projector'
import { canonicalJson } from './company-event-spool'
import type { CompanyPrivateOperationReceiptStore } from './company-private-operation-receipt-store'
import type { CompanyEventWriter } from './company-event-writer'
import type {
  CompanyDispatchExecutionIdentityV1,
  CompanyDispatchExecutionRequestV1,
  CompanyDispatchOperationPermitV1,
  CompanySandboxExecutionReceiptV1,
} from './company-dispatch-operation-adapter'
import type { KeyObject } from 'node:crypto'
import type { Server } from 'node:http'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/
const ED25519_SIGNATURE = /^[a-f0-9]{128}$/
const MAX_JAVASCRIPT_DATE_MS = 8_640_000_000_000_000
const ROUTE = '/internal/company/operations/v1/execute'
const MAX_REQUEST_BYTES = 64 * 1024
const MAX_RESPONSE_BYTES = 32 * 1024
const MIN_CREDENTIAL_BYTES = 32
const MAX_CREDENTIAL_BYTES = 256
const MIN_TIMEOUT_MS = 100
const MAX_TIMEOUT_MS = 5_000

const REQUEST_KEYS = [
  'authorization',
  'executionRequest',
  'kind',
  'permit',
  'requestId',
  'schemaVersion',
]
const RESPONSE_KEYS = [
  'kind',
  'operationId',
  'receipt',
  'requestId',
  'schemaVersion',
]

export type CompanyPrivateOperationAuthorizationV1 = {
  schemaVersion: 1
  algorithm: 'ed25519'
  keyId: string
  signature: string
}

export type CompanyPrivateOperationTransportRequestV1 = {
  schemaVersion: 1
  kind: 'company-private-operation-execute-request'
  requestId: string
  executionRequest: CompanyDispatchExecutionRequestV1
  permit: CompanyDispatchOperationPermitV1
  authorization: CompanyPrivateOperationAuthorizationV1
}

export type CompanyPrivateOperationTransportResponseV1 = {
  schemaVersion: 1
  kind: 'company-private-operation-execute-response'
  requestId: string
  operationId: string
  receipt: CompanySandboxExecutionReceiptV1
}

export type CompanyPrivateOperationTransportErrorCode =
  | 'unauthorized'
  | 'peer-rejected'
  | 'method-not-allowed'
  | 'content-type-invalid'
  | 'body-too-large'
  | 'request-invalid'
  | 'request-id-mismatch'
  | 'permit-rejected'
  | 'executor-uncertain'
  | 'configuration-invalid'

export type CompanyPrivateOperationTransportContext = {
  remoteAddress: string | null
}

export type CompanyPrivateOperationHandlerOptions = {
  credentialProvider: () => string
  verificationKeyProvider: () => KeyObject
  expectedSigningKeyId: string
  transportSecurity: 'loopback-test' | 'tailscale-wireguard'
  expectedClientAddress: string
  expectedClientNodeId: 'mini'
  localExecutionIdentity: CompanyDispatchExecutionIdentityV1
  nowMs: () => number
  receiptStore: CompanyPrivateOperationReceiptStore
  recoverTerminalReceipt?: (
    request: Readonly<CompanyDispatchExecutionRequestV1>,
    permit: Readonly<CompanyDispatchOperationPermitV1>,
  ) => void | Promise<void>
  executor: (
    request: Readonly<CompanyDispatchExecutionRequestV1>,
    permit: Readonly<CompanyDispatchOperationPermitV1>,
  ) => CompanySandboxExecutionReceiptV1 | Promise<CompanySandboxExecutionReceiptV1>
}

export type CompanyPrivateOperationClientOptions = {
  endpoint: string
  credentialProvider: () => string
  signingKeyProvider: () => KeyObject
  signingKeyId: string
  transportSecurity: 'loopback-test' | 'tailscale-wireguard'
  timeoutMs: number
  fetchImpl?: typeof fetch
}

export type CompanyAsyncOperationExecutor = (
  request: Readonly<CompanyDispatchExecutionRequestV1>,
  permit: Readonly<CompanyDispatchOperationPermitV1>,
) => Promise<CompanySandboxExecutionReceiptV1>

export type CompanyPrivateOperationRunResultV1 = {
  schemaVersion: 1
  kind: 'company-private-operation-run'
  operationId: string
  status: 'completed' | 'already-completed'
  outcome: 'succeeded' | 'failed'
  receiptDigest: string
  transportRequestMade: boolean
  remoteReceiptAccepted: boolean
  networkUsed: boolean
}

export class CompanyPrivateOperationTransportError extends Error {}
export class CompanyPrivateOperationTransportUncertainError extends CompanyPrivateOperationTransportError {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: ReadonlyArray<string>,
): boolean {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  return (
    actual.length === wanted.length &&
    actual.every((key, index) => key === wanted[index])
  )
}

function validCredential(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const bytes = Buffer.byteLength(value)
  return bytes >= MIN_CREDENTIAL_BYTES && bytes <= MAX_CREDENTIAL_BYTES
}

function authenticate(authorization: string | null, expected: string): boolean {
  if (!validCredential(expected) || authorization === null) return false
  const prefix = 'Bearer '
  if (!authorization.startsWith(prefix)) return false
  const supplied = Buffer.from(authorization.slice(prefix.length), 'utf8')
  const wanted = Buffer.from(expected, 'utf8')
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted)
}

function normalizeAddress(value: string): string {
  const trimmed = value.trim().toLowerCase()
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed
}

function parseIpv4(value: string): Array<number> | null {
  const parts = value.split('.')
  if (parts.length !== 4) return null
  const octets = parts.map((part) => Number(part))
  if (
    octets.some(
      (octet, index) =>
        !Number.isInteger(octet) ||
        octet < 0 ||
        octet > 255 ||
        String(octet) !== parts[index],
    )
  ) {
    return null
  }
  return octets
}

function isLoopbackAddress(value: string): boolean {
  const normalized = normalizeAddress(value)
  if (normalized === '::1') return true
  const octets = parseIpv4(normalized)
  return octets?.[0] === 127
}

function isTailscaleAddress(value: string): boolean {
  const octets = parseIpv4(normalizeAddress(value))
  return Boolean(
    octets && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127,
  )
}

function validEndpoint(
  endpoint: string,
  security: 'loopback-test' | 'tailscale-wireguard',
): URL | null {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return null
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const port = Number(url.port)
  if (
    url.protocol !== 'http:' ||
    url.pathname !== ROUTE ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    (security === 'loopback-test'
      ? !isLoopbackAddress(hostname)
      : !isTailscaleAddress(hostname))
  ) {
    return null
  }
  return url
}

async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  contentLength: string | null,
  limit: number,
): Promise<Uint8Array | null> {
  if (contentLength !== null) {
    const declared = Number(contentLength)
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > limit) {
      return null
    }
  }
  if (body === null) return new Uint8Array()
  const reader = body.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      total += chunk.value.byteLength
      if (total > limit) {
        await reader.cancel('body-too-large')
        return null
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function errorResponse(
  code: CompanyPrivateOperationTransportErrorCode,
  status: number,
  requestId: string | null,
): Response {
  return Response.json(
    {
      schemaVersion: 1,
      kind: 'company-private-operation-error',
      requestId,
      code,
      executionCommitted: false,
      authoritativeCompletionCommitted: false,
    },
    {
      status,
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
        ...(requestId ? { 'x-company-request-id': requestId } : {}),
      },
    },
  )
}

function successResponse(
  response: CompanyPrivateOperationTransportResponseV1,
): Response {
  return Response.json(response, {
    status: 200,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json',
      'x-company-request-id': response.requestId,
      'x-content-type-options': 'nosniff',
    },
  })
}

function transportAuthorizationPayload(
  envelope: Omit<CompanyPrivateOperationTransportRequestV1, 'authorization'>,
): string {
  return canonicalJson(envelope as never)
}

export function signCompanyPrivateOperationAuthorization(
  envelope: Omit<CompanyPrivateOperationTransportRequestV1, 'authorization'>,
  keyId: string,
  privateKey: KeyObject,
): CompanyPrivateOperationAuthorizationV1 {
  if (
    !IDENTIFIER.test(keyId) ||
    privateKey.type !== 'private' ||
    privateKey.asymmetricKeyType !== 'ed25519'
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation signing configuration is invalid',
    )
  }
  return {
    schemaVersion: 1,
    algorithm: 'ed25519',
    keyId,
    signature: signBytes(
      null,
      Buffer.from(transportAuthorizationPayload(envelope), 'utf8'),
      privateKey,
    ).toString('hex'),
  }
}

function verifyTransportAuthorization(
  envelope: CompanyPrivateOperationTransportRequestV1,
  expectedKeyId: string,
  publicKey: KeyObject,
): void {
  const authorization = envelope.authorization
  if (
    !IDENTIFIER.test(expectedKeyId) ||
    publicKey.type !== 'public' ||
    publicKey.asymmetricKeyType !== 'ed25519' ||
    authorization.keyId !== expectedKeyId ||
    !ED25519_SIGNATURE.test(authorization.signature)
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation authorization is invalid',
    )
  }
  const { authorization: _authorization, ...unsigned } = envelope
  if (
    !verifyBytes(
      null,
      Buffer.from(transportAuthorizationPayload(unsigned), 'utf8'),
      publicKey,
      Buffer.from(authorization.signature, 'hex'),
    )
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation authorization is invalid',
    )
  }
}

function validateTransportPermitBinding(
  input: unknown,
  expectedRequest: CompanyDispatchExecutionRequestV1,
  expectedIdentity: CompanyDispatchExecutionIdentityV1,
  nowMs: number,
): CompanyDispatchOperationPermitV1 {
  if (
    !isRecord(input) ||
    !hasExactKeys(input, [
      'schemaVersion', 'kind', 'operationId', 'taskId', 'action',
      'workSpecDigest', 'requestDigest', 'claimId', 'claimEpoch',
      'workerId', 'nodeId', 'runId', 'issuedAt', 'expiresAt', 'signature',
    ]) ||
    input.schemaVersion !== 1 ||
    input.kind !== 'company-dispatch-operation-permit' ||
    input.action !== 'company-task-run' ||
    (input.nodeId !== 'mac-studio' && input.nodeId !== 'mini') ||
    !Number.isSafeInteger(input.claimEpoch) ||
    (input.claimEpoch as number) < 1 ||
    typeof input.signature !== 'string' ||
    !SHA256.test(input.signature) ||
    typeof input.issuedAt !== 'string' ||
    typeof input.expiresAt !== 'string'
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation permit schema is invalid',
    )
  }
  for (const value of [
    input.operationId,
    input.taskId,
    input.claimId,
    input.workerId,
    input.runId,
  ]) {
    if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
      throw new CompanyPrivateOperationTransportError(
        'Private operation permit identity is invalid',
      )
    }
  }
  if (
    typeof input.workSpecDigest !== 'string' ||
    !SHA256.test(input.workSpecDigest) ||
    typeof input.requestDigest !== 'string' ||
    !SHA256.test(input.requestDigest)
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation permit digest is invalid',
    )
  }
  const permit = structuredClone(input) as CompanyDispatchOperationPermitV1
  const issuedAtMs = Date.parse(permit.issuedAt)
  const expiresAtMs = Date.parse(permit.expiresAt)
  const expectedDigest = createHash('sha256')
    .update(canonicalJson(expectedRequest as never))
    .digest('hex')
  if (
    !Number.isFinite(issuedAtMs) ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs - issuedAtMs < MIN_COMPANY_OPERATION_PERMIT_TTL_MS ||
    expiresAtMs - issuedAtMs > MAX_COMPANY_OPERATION_PERMIT_TTL_MS ||
    new Date(issuedAtMs).toISOString() !== permit.issuedAt ||
    new Date(expiresAtMs).toISOString() !== permit.expiresAt ||
    permit.operationId !== expectedRequest.operationId ||
    permit.taskId !== expectedRequest.taskId ||
    permit.workSpecDigest !== expectedRequest.workSpecDigest ||
    permit.requestDigest !== expectedDigest ||
    permit.workerId !== expectedIdentity.workerId ||
    permit.nodeId !== expectedIdentity.nodeId ||
    permit.runId !== expectedIdentity.runId
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation permit binding is invalid',
    )
  }
  if (
    !Number.isSafeInteger(nowMs) ||
    nowMs < 0 ||
    nowMs > MAX_JAVASCRIPT_DATE_MS ||
    nowMs < issuedAtMs
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation permit time is invalid',
    )
  }
  if (nowMs >= expiresAtMs) {
    throw new CompanyDispatchOperationPermitExpiredError(
      'Private operation permit is expired',
    )
  }
  return permit
}

function validateEnvelope(
  input: unknown,
): CompanyPrivateOperationTransportRequestV1 {
  if (
    !isRecord(input) ||
    !hasExactKeys(input, REQUEST_KEYS) ||
    input.schemaVersion !== 1 ||
    input.kind !== 'company-private-operation-execute-request' ||
    typeof input.requestId !== 'string' ||
    !IDENTIFIER.test(input.requestId)
  ) {
    throw new CompanyPrivateOperationTransportError('Request envelope is invalid')
  }
  const executionRequest = validateCompanyDispatchExecutionRequest(
    input.executionRequest,
  )
  if (
    input.requestId !== executionRequest.operationId ||
    !isRecord(input.permit) ||
    !isRecord(input.authorization) ||
    !hasExactKeys(input.authorization, [
      'schemaVersion',
      'algorithm',
      'keyId',
      'signature',
    ]) ||
    input.authorization.schemaVersion !== 1 ||
    input.authorization.algorithm !== 'ed25519' ||
    typeof input.authorization.keyId !== 'string' ||
    typeof input.authorization.signature !== 'string'
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Request ID does not bind the operation',
    )
  }
  return {
    schemaVersion: 1,
    kind: 'company-private-operation-execute-request',
    requestId: input.requestId,
    executionRequest,
    permit: structuredClone(input.permit) as CompanyDispatchOperationPermitV1,
    authorization: structuredClone(
      input.authorization,
    ) as CompanyPrivateOperationAuthorizationV1,
  }
}

export async function handleCompanyPrivateOperationExecution(
  request: Request,
  options: CompanyPrivateOperationHandlerOptions,
  context: CompanyPrivateOperationTransportContext,
): Promise<Response> {
  let credential: string
  try {
    credential = options.credentialProvider()
  } catch {
    return errorResponse('configuration-invalid', 503, null)
  }
  if (!authenticate(request.headers.get('authorization'), credential)) {
    return errorResponse('unauthorized', 401, null)
  }
  const expectedAddress = normalizeAddress(options.expectedClientAddress)
  const remoteAddress = context.remoteAddress
    ? normalizeAddress(context.remoteAddress)
    : null
  if (
    !(options.transportSecurity === 'loopback-test'
      ? isLoopbackAddress(expectedAddress)
      : isTailscaleAddress(expectedAddress)) ||
    remoteAddress !== expectedAddress ||
    request.headers.get('x-company-client-node') !==
      options.expectedClientNodeId
  ) {
    return errorResponse('peer-rejected', 403, null)
  }
  if (request.method !== 'POST') {
    return errorResponse('method-not-allowed', 405, null)
  }
  if (new URL(request.url).pathname !== ROUTE) {
    return errorResponse('request-invalid', 404, null)
  }
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim()
  if (contentType !== 'application/json') {
    return errorResponse('content-type-invalid', 415, null)
  }
  const bytes = await readBoundedBody(
    request.body,
    request.headers.get('content-length'),
    MAX_REQUEST_BYTES,
  )
  if (bytes === null) return errorResponse('body-too-large', 413, null)
  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown
  } catch {
    return errorResponse('request-invalid', 400, null)
  }
  let envelope: CompanyPrivateOperationTransportRequestV1
  try {
    envelope = validateEnvelope(raw)
  } catch {
    return errorResponse('request-invalid', 400, null)
  }
  if (
    request.headers.get('x-company-request-id') !== envelope.requestId
  ) {
    return errorResponse('request-id-mismatch', 409, envelope.requestId)
  }
  let verificationKey: KeyObject
  try {
    verificationKey = options.verificationKeyProvider()
    verifyTransportAuthorization(
      envelope,
      options.expectedSigningKeyId,
      verificationKey,
    )
  } catch {
    return errorResponse('permit-rejected', 409, envelope.requestId)
  }
  let permit: CompanyDispatchOperationPermitV1
  const verificationNowMs = options.nowMs()
  try {
    permit = validateTransportPermitBinding(
      envelope.permit,
      envelope.executionRequest,
      options.localExecutionIdentity,
      verificationNowMs,
    )
  } catch (error) {
    if (!(error instanceof CompanyDispatchOperationPermitExpiredError)) {
      return errorResponse('permit-rejected', 409, envelope.requestId)
    }
    try {
      permit = validateTransportPermitBinding(
        envelope.permit,
        envelope.executionRequest,
        options.localExecutionIdentity,
        Date.parse(envelope.permit.issuedAt),
      )
      let settled = options.receiptStore.readBound(
        envelope.executionRequest,
        permit,
      )
      if (settled === null && options.recoverTerminalReceipt) {
        await options.recoverTerminalReceipt(
          structuredClone(envelope.executionRequest),
          structuredClone(permit),
        )
        settled = options.receiptStore.readBound(
          envelope.executionRequest,
          permit,
        )
      }
      if (settled === null) {
        return errorResponse('permit-rejected', 409, envelope.requestId)
      }
      const receipt = validateCompanySandboxExecutionReceipt(
        settled,
        envelope.requestId,
      )
      return successResponse({
        schemaVersion: 1,
        kind: 'company-private-operation-execute-response',
        requestId: envelope.requestId,
        operationId: envelope.requestId,
        receipt,
      })
    } catch {
      return errorResponse('permit-rejected', 409, envelope.requestId)
    }
  }
  let executionClaim
  try {
    executionClaim = options.receiptStore.claim(
      envelope.executionRequest,
      permit,
    )
  } catch {
    return errorResponse('executor-uncertain', 503, envelope.requestId)
  }
  if (executionClaim.status === 'reconciliation-required') {
    return errorResponse('executor-uncertain', 503, envelope.requestId)
  }
  if (executionClaim.status === 'completed') {
    return successResponse({
      schemaVersion: 1,
      kind: 'company-private-operation-execute-response',
      requestId: envelope.requestId,
      operationId: envelope.requestId,
      receipt: executionClaim.receipt,
    })
  }
  try {
    permit = validateTransportPermitBinding(
      envelope.permit,
      envelope.executionRequest,
      options.localExecutionIdentity,
      options.nowMs(),
    )
  } catch {
    return errorResponse('permit-rejected', 409, envelope.requestId)
  }
  let receipt: CompanySandboxExecutionReceiptV1
  try {
    const executed = validateCompanySandboxExecutionReceipt(
      await options.executor(envelope.executionRequest, permit),
      envelope.executionRequest.operationId,
    )
    receipt = options.receiptStore.persistClaimed(executed, envelope.executionRequest, permit)
  } catch {
    return errorResponse('executor-uncertain', 503, envelope.requestId)
  }
  return successResponse({
    schemaVersion: 1,
    kind: 'company-private-operation-execute-response',
    requestId: envelope.requestId,
    operationId: envelope.executionRequest.operationId,
    receipt,
  })
}

function validateSuccessResponse(
  input: unknown,
  requestId: string,
): CompanyPrivateOperationTransportResponseV1 {
  if (
    !isRecord(input) ||
    !hasExactKeys(input, RESPONSE_KEYS) ||
    input.schemaVersion !== 1 ||
    input.kind !== 'company-private-operation-execute-response' ||
    input.requestId !== requestId ||
    input.operationId !== requestId
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation response binding is invalid',
    )
  }
  return {
    schemaVersion: 1,
    kind: 'company-private-operation-execute-response',
    requestId,
    operationId: requestId,
    receipt: validateCompanySandboxExecutionReceipt(input.receipt, requestId),
  }
}

export function createCompanyPrivateOperationTransportExecutor(
  options: CompanyPrivateOperationClientOptions,
): CompanyAsyncOperationExecutor {
  const endpoint = validEndpoint(options.endpoint, options.transportSecurity)
  if (
    endpoint === null ||
    !Number.isSafeInteger(options.timeoutMs) ||
    options.timeoutMs < MIN_TIMEOUT_MS ||
    options.timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation transport configuration is invalid',
    )
  }
  const fetchImpl = options.fetchImpl ?? fetch
  return async (requestInput, permitInput) => {
    const executionRequest = validateCompanyDispatchExecutionRequest(requestInput)
    const requestId = executionRequest.operationId
    let credential: string
    try {
      credential = options.credentialProvider()
    } catch {
      throw new CompanyPrivateOperationTransportError(
        'Private operation credential is unavailable',
      )
    }
    if (!validCredential(credential)) {
      throw new CompanyPrivateOperationTransportError(
        'Private operation credential is invalid',
      )
    }
    const unsignedEnvelope: Omit<
      CompanyPrivateOperationTransportRequestV1,
      'authorization'
    > = {
      schemaVersion: 1,
      kind: 'company-private-operation-execute-request',
      requestId,
      executionRequest,
      permit: structuredClone(permitInput),
    }
    let envelope: CompanyPrivateOperationTransportRequestV1
    try {
      envelope = {
        ...unsignedEnvelope,
        authorization: signCompanyPrivateOperationAuthorization(
          unsignedEnvelope,
          options.signingKeyId,
          options.signingKeyProvider(),
        ),
      }
    } catch {
      throw new CompanyPrivateOperationTransportError(
        'Private operation signing key is unavailable',
      )
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs)
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${credential}`,
          'cache-control': 'no-store',
          'content-type': 'application/json',
          'x-company-client-node': 'mini',
          'x-company-request-id': requestId,
        },
        body: JSON.stringify(envelope),
      })
      const bytes = await readBoundedBody(
        response.body,
        response.headers.get('content-length'),
        MAX_RESPONSE_BYTES,
      )
      if (
        bytes === null ||
        response.status !== 200 ||
        response.headers.get('x-company-request-id') !== requestId ||
        response.headers.get('cache-control') !== 'no-store' ||
        response.headers.get('content-type')?.split(';', 1)[0]?.trim() !==
          'application/json'
      ) {
        throw new CompanyPrivateOperationTransportUncertainError(
          'Private operation response is not authoritative',
        )
      }
      let raw: unknown
      try {
        raw = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown
      } catch {
        throw new CompanyPrivateOperationTransportUncertainError(
          'Private operation response is malformed',
        )
      }
      return validateSuccessResponse(raw, requestId).receipt
    } catch {
      throw new CompanyPrivateOperationTransportUncertainError(
        'Private operation outcome is uncertain',
      )
    } finally {
      clearTimeout(timeout)
    }
  }
}

export function createCompanyPrivateOperationHttpServer(
  options: CompanyPrivateOperationHandlerOptions,
): Server {
  return createServer((incoming, outgoing) => {
    void (async () => {
      try {
        const target =
          typeof incoming.url === 'string' && incoming.url.startsWith('/')
            ? incoming.url
            : '/invalid'
        const headers = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) headers.append(name, item)
          } else if (value !== undefined) {
            headers.set(name, value)
          }
        }
        const method = incoming.method ?? 'GET'
        const init: RequestInit & { duplex?: 'half' } = { method, headers }
        if (method !== 'GET' && method !== 'HEAD') {
          init.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>
          init.duplex = 'half'
        }
        const response = await handleCompanyPrivateOperationExecution(
          new Request(`http://127.0.0.1${target}`, init),
          options,
          { remoteAddress: incoming.socket.remoteAddress ?? null },
        )
        outgoing.statusCode = response.status
        response.headers.forEach((value, name) => outgoing.setHeader(name, value))
        outgoing.end(Buffer.from(await response.arrayBuffer()))
      } catch {
        outgoing.statusCode = 500
        outgoing.setHeader('cache-control', 'no-store')
        outgoing.setHeader('content-type', 'application/json')
        outgoing.setHeader('x-content-type-options', 'nosniff')
        outgoing.end(
          JSON.stringify({
            schemaVersion: 1,
            kind: 'company-private-operation-error',
            requestId: null,
            code: 'configuration-invalid',
            executionCommitted: false,
            authoritativeCompletionCommitted: false,
          }),
        )
      }
    })()
  })
}

export async function runPrivateCompanyDispatchOperation(input: {
  writer: CompanyEventWriter
  request: unknown
  permitKey: Buffer
  nowMs: number
  permitTtlMs?: number
  transportExecutor: CompanyAsyncOperationExecutor
  faultAfterTransport?: () => void
  completionNowMs?: () => number
}): Promise<CompanyPrivateOperationRunResultV1> {
  const captureSignal = Object.freeze({ kind: 'private-operation-permit-captured' })
  let captured:
    | {
        request: CompanyDispatchExecutionRequestV1
        permit: CompanyDispatchOperationPermitV1
      }
    | undefined
  try {
    const replay = runSandboxCompanyDispatchOperation({
      writer: input.writer,
      request: input.request,
      permitKey: input.permitKey,
      nowMs: input.nowMs,
      permitTtlMs: input.permitTtlMs,
      executor: (request, permit) => {
        captured = {
          request: structuredClone(request),
          permit: structuredClone(permit),
        }
        throw captureSignal
      },
    })
    return {
      schemaVersion: 1,
      kind: 'company-private-operation-run',
      operationId: replay.operationId,
      status: 'already-completed',
      outcome: replay.outcome,
      receiptDigest: replay.receiptDigest,
      transportRequestMade: false,
      remoteReceiptAccepted: false,
      networkUsed: false,
    }
  } catch (error) {
    if (error === captureSignal) {
      // The synchronous Stage 1 adapter has durably reserved and verified the
      // permit; transport execution starts only after this exact handoff.
    } else if (error instanceof CompanyDispatchOperationPermitExpiredError) {
      captured = recoverReservedCompanyDispatchOperationPermit({
        writer: input.writer,
        request: input.request,
        permitKey: input.permitKey,
      })
    } else {
      throw error
    }
  }
  if (captured === undefined) {
    throw new CompanyPrivateOperationTransportError(
      'Private operation reservation did not yield a permit',
    )
  }
  const execution = captured as {
    request: CompanyDispatchExecutionRequestV1
    permit: CompanyDispatchOperationPermitV1
  }
  const receipt = await input.transportExecutor(
    structuredClone(execution.request),
    structuredClone(execution.permit),
  )
  input.faultAfterTransport?.()
  const completion = completeSandboxCompanyDispatchOperation({
    writer: input.writer,
    request: execution.request,
    receipt,
    nowMs: input.completionNowMs?.() ?? input.nowMs,
  })
  return {
    schemaVersion: 1,
    kind: 'company-private-operation-run',
    operationId: execution.request.operationId,
    status: 'completed',
    outcome: completion.outcome,
    receiptDigest: completion.receiptDigest,
    transportRequestMade: true,
    remoteReceiptAccepted: true,
    networkUsed: true,
  }
}

export const COMPANY_PRIVATE_OPERATION_ROUTE = ROUTE
