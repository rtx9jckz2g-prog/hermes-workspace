import { timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import { getCompanyBoardPaths } from './company-board-paths'
import {
  CompanyWorkerIntentConflictError,
  CompanyWorkerIntentSpool,
  CompanyWorkerIntentStorageError,
  InvalidCompanyWorkerIntentError,
  getCompanyWorkerIntentKeyPath,
  readCompanyWorkerIntentKey,
} from './company-worker-event-intent'
import type { CompanyWorkerIntent } from './company-worker-event-intent'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const MAX_BODY_BYTES = 256 * 1024
const MAX_BATCH_SIZE = 1
const REQUEST_KEYS = [
  'clientHostId',
  'intents',
  'kind',
  'requestId',
  'schemaVersion',
]

export type CompanyCentralIntentIntakeOptions = {
  stateDir: string
  credential: string
  allowedClientHostId: 'mac-studio'
}

export type CompanyCentralIntentIntakeResult = {
  schemaVersion: 1
  kind: 'company-central-intent-intake-result'
  requestId: string | null
  state: 'accepted' | 'rejected'
  code:
    | 'accepted'
    | 'unauthorized'
    | 'method-not-allowed'
    | 'content-type-invalid'
    | 'body-too-large'
    | 'request-invalid'
    | 'client-host-rejected'
    | 'intent-invalid'
    | 'intent-conflict'
    | 'storage-failure'
  accepted: number
  committed: false
  writeEnabled: false
  automaticFailoverEnabled: false
  remoteDispatchEnabled: false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, expected: ReadonlyArray<string>) {
  const actual = Object.keys(value).sort()
  const sorted = [...expected].sort()
  return actual.length === sorted.length &&
    actual.every((key, index) => key === sorted[index])
}

function validCredential(value: string): boolean {
  const bytes = Buffer.byteLength(value)
  return bytes >= 16 && bytes <= 256
}

function authenticate(authorization: string | null, expected: string): boolean {
  if (!validCredential(expected) || authorization === null) return false
  const prefix = 'Bearer '
  if (!authorization.startsWith(prefix)) return false
  const supplied = Buffer.from(authorization.slice(prefix.length), 'utf8')
  const wanted = Buffer.from(expected, 'utf8')
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted)
}

async function readBoundedBody(request: Request): Promise<Uint8Array | null> {
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader)
    if (
      !Number.isSafeInteger(contentLength) ||
      contentLength < 0 ||
      contentLength > MAX_BODY_BYTES
    ) {
      return null
    }
  }
  if (request.body === null) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0
  try {
    for (;;) {
      const current = await reader.read()
      if (current.done) break
      total += current.value.byteLength
      if (total > MAX_BODY_BYTES) {
        await reader.cancel('body-too-large')
        return null
      }
      chunks.push(current.value)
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

function result(
  state: CompanyCentralIntentIntakeResult['state'],
  code: CompanyCentralIntentIntakeResult['code'],
  requestId: string | null,
  accepted = 0,
): CompanyCentralIntentIntakeResult {
  return {
    schemaVersion: 1,
    kind: 'company-central-intent-intake-result',
    requestId,
    state,
    code,
    accepted,
    committed: false,
    writeEnabled: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
  }
}

function response(body: CompanyCentralIntentIntakeResult, status: number): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

export async function handleCompanyCentralIntentIntake(
  request: Request,
  options: CompanyCentralIntentIntakeOptions,
): Promise<Response> {
  if (!validCredential(options.credential)) {
    return response(result('rejected', 'storage-failure', null), 503)
  }
  if (!authenticate(request.headers.get('authorization'), options.credential)) {
    return response(result('rejected', 'unauthorized', null), 401)
  }
  if (request.method !== 'POST') {
    return response(result('rejected', 'method-not-allowed', null), 405)
  }
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim()
  if (contentType !== 'application/json') {
    return response(result('rejected', 'content-type-invalid', null), 415)
  }
  const bytes = await readBoundedBody(request)
  if (bytes === null) {
    return response(result('rejected', 'body-too-large', null), 413)
  }
  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown
  } catch {
    return response(result('rejected', 'request-invalid', null), 400)
  }
  if (!isRecord(raw) || !exactKeys(raw, REQUEST_KEYS)) {
    return response(result('rejected', 'request-invalid', null), 400)
  }
  const requestId = typeof raw.requestId === 'string' && IDENTIFIER.test(raw.requestId)
    ? raw.requestId
    : null
  if (
    raw.schemaVersion !== 1 ||
    raw.kind !== 'company-central-intent-batch' ||
    requestId === null ||
    raw.clientHostId !== options.allowedClientHostId ||
    !Array.isArray(raw.intents) ||
    raw.intents.length === 0 ||
    raw.intents.length > MAX_BATCH_SIZE
  ) {
    const code = raw.clientHostId !== options.allowedClientHostId
      ? 'client-host-rejected'
      : 'request-invalid'
    return response(result('rejected', code, requestId), 400)
  }
  if (
    raw.intents.some(
      (intent) => !isRecord(intent) || intent.nodeId !== options.allowedClientHostId,
    )
  ) {
    return response(result('rejected', 'client-host-rejected', requestId), 403)
  }
  if (
    raw.intents.some(
      (intent) =>
        isRecord(intent) &&
        intent.eventType !== 'worker.heartbeat' &&
        intent.schemaVersion !== 2,
    )
  ) {
    return response(result('rejected', 'intent-invalid', requestId), 422)
  }

  const paths = getCompanyBoardPaths(options.stateDir)
  try {
    const spool = new CompanyWorkerIntentSpool<CompanyWorkerIntent>(
      paths.workerIntentSpool,
      (workerId) => {
        if (!DEFAULT_COMPANY_WORKERS.some((worker) => worker.id === workerId)) {
          return undefined
        }
        return readCompanyWorkerIntentKey(
          getCompanyWorkerIntentKeyPath(paths.workerIntentKeys, workerId),
        )
      },
    )
    const accepted = spool.enqueueBatch(
      raw.intents as Array<CompanyWorkerIntent>,
    )
    return response(result('accepted', 'accepted', requestId, accepted.length), 202)
  } catch (error) {
    if (error instanceof CompanyWorkerIntentConflictError) {
      return response(result('rejected', 'intent-conflict', requestId), 409)
    }
    if (error instanceof CompanyWorkerIntentStorageError) {
      return response(result('rejected', 'storage-failure', requestId), 503)
    }
    if (error instanceof InvalidCompanyWorkerIntentError) {
      return response(result('rejected', 'intent-invalid', requestId), 422)
    }
    return response(result('rejected', 'storage-failure', requestId), 503)
  }
}
