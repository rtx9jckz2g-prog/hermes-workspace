import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import {
  COMPANY_REPLICA_MAX_RESPONSE_BYTES,
  CompanyReplicaTransportBusyError,
  captureCompanyReplicaTransportSnapshot,
} from '../src/server/company-event-replica-transport'
import {
  authenticateWitnessCredential,
  handleWitnessLeaseSimulation,
} from '../src/server/company-witness-pilot'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

const MAX_TRANSPORT_BODY_BYTES = 2_048

export type CompanyWitnessServerOptions = {
  stateDir: string
  credential: string
  replicaCredential?: string
  replicaSourceHostId?: 'mini' | 'mac-studio'
  host?: string
  port?: number
}

export function isPrivateWitnessHost(host: string): boolean {
  if (host === '127.0.0.1' || host === '::1' || host === 'localhost') return true
  const octets = host.split('.').map(Number)
  if (
    octets.length !== 4 ||
    octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false
  }
  const value =
    ((octets[0] << 24) >>> 0) +
    (octets[1] << 16) +
    (octets[2] << 8) +
    octets[3]
  const start = (100 << 24) + (64 << 16)
  const end = (100 << 24) + (127 << 16) + (255 << 8) + 255
  return value >= start && value <= end
}

async function readBody(request: IncomingMessage) {
  const chunks: Array<Buffer> = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.byteLength
    if (bytes > MAX_TRANSPORT_BODY_BYTES) {
      throw new Error('transport-body-too-large')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

async function sendWebResponse(
  response: Response,
  outgoing: ServerResponse,
) {
  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }
  response.headers.forEach((value, key) => {
    headers[key] = value
  })
  outgoing.writeHead(response.status, headers)
  outgoing.end(Buffer.from(await response.arrayBuffer()))
}

async function rejectRequestBodyAndClose(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  incoming.pause()
  outgoing.shouldKeepAlive = false
  outgoing.writeHead(400, {
    'cache-control': 'no-store',
    connection: 'close',
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  })
  await new Promise<void>((resolve) => {
    outgoing.end(
      JSON.stringify({ error: 'Request body not allowed', writeEnabled: false }),
      resolve,
    )
  })
  incoming.destroy()
}

const REPLICA_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function singleHeader(
  value: string | Array<string> | undefined,
): string | null {
  if (Array.isArray(value)) return value.length === 1 ? value[0] : null
  return value ?? null
}

function hasForbiddenGetBody(request: IncomingMessage): boolean {
  const contentLengthHeader = singleHeader(request.headers['content-length'])
  const contentLength = Number(contentLengthHeader ?? '0')
  return (
    !Number.isFinite(contentLength) ||
    contentLength < 0 ||
    contentLength !== 0 ||
    singleHeader(request.headers['transfer-encoding']) !== null
  )
}

async function handleReplicaSnapshotRequest(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  url: URL,
  options: CompanyWitnessServerOptions,
  store: CompanyHostControlStore,
): Promise<void> {
  if (!options.replicaCredential || !options.replicaSourceHostId) {
    return sendWebResponse(
      Response.json({ error: 'Not found', writeEnabled: false }, { status: 404 }),
      outgoing,
    )
  }
  if (incoming.method !== 'GET' || url.search !== '') {
    return sendWebResponse(
      Response.json(
        { error: 'Method or query not allowed', writeEnabled: false },
        { status: 405 },
      ),
      outgoing,
    )
  }
  if (
    !authenticateWitnessCredential(
      singleHeader(incoming.headers.authorization),
      options.replicaCredential,
    )
  ) {
    return sendWebResponse(
      Response.json({ error: 'Unauthorized', writeEnabled: false }, { status: 401 }),
      outgoing,
    )
  }
  const client = singleHeader(incoming.headers['x-company-replica-client'])
  const requestId = singleHeader(
    incoming.headers['x-company-replica-request-id'],
  )
  const expectedClient =
    options.replicaSourceHostId === 'mini' ? 'mac-studio' : 'mini'
  if (client !== expectedClient || !requestId || !REPLICA_REQUEST_ID.test(requestId)) {
    return sendWebResponse(
      Response.json({ error: 'Replica client rejected', writeEnabled: false }, { status: 403 }),
      outgoing,
    )
  }
  try {
    const lease = store.read().lease
    if (!lease || lease.holderId !== options.replicaSourceHostId) {
      return sendWebResponse(
        Response.json(
          { error: 'Authoritative source lease unavailable', writeEnabled: false },
          { status: 409 },
        ),
        outgoing,
      )
    }
    const snapshot = captureCompanyReplicaTransportSnapshot(
      options.stateDir,
      store,
      options.replicaSourceHostId,
      lease.epoch,
      Date.now(),
    )
    const serialized = JSON.stringify({
      schemaVersion: 1,
      kind: 'company-event-replica-response',
      requestId,
      snapshot,
    })
    if (Buffer.byteLength(serialized) > COMPANY_REPLICA_MAX_RESPONSE_BYTES) {
      return sendWebResponse(
        Response.json({ error: 'Snapshot too large', writeEnabled: false }, { status: 413 }),
        outgoing,
      )
    }
    return sendWebResponse(
      new Response(serialized, {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'x-company-replica-request-id': requestId,
        },
      }),
      outgoing,
    )
  } catch (error) {
    const status = error instanceof CompanyReplicaTransportBusyError ? 423 : 503
    return sendWebResponse(
      Response.json(
        { error: 'Replica snapshot unavailable', writeEnabled: false },
        { status },
      ),
      outgoing,
    )
  }
}

export function createCompanyWitnessServer(options: CompanyWitnessServerOptions) {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 3188
  if (!isPrivateWitnessHost(host)) {
    throw new Error('Company witness must bind to loopback or a Tailscale CGNAT address')
  }
  if (!options.credential || Buffer.byteLength(options.credential) > 256) {
    throw new Error('Company witness credential is missing or invalid')
  }
  if (
    (options.replicaCredential || options.replicaSourceHostId) &&
    (!options.replicaCredential ||
      Buffer.byteLength(options.replicaCredential) > 256 ||
      options.replicaCredential === options.credential ||
      !options.replicaSourceHostId)
  ) {
    throw new Error('Company replica endpoint configuration is invalid')
  }
  const paths = getCompanyBoardPaths(options.stateDir)
  const store = new CompanyHostControlStore(paths.hostControl)

  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(
        incoming.url ?? '/',
        `http://${incoming.headers.host ?? `${host}:${port}`}`,
      )
      if (incoming.method === 'GET' && hasForbiddenGetBody(incoming)) {
        await rejectRequestBodyAndClose(incoming, outgoing)
        return
      }
      if (url.pathname === '/health' && incoming.method === 'GET') {
        return void sendWebResponse(
          Response.json({
            ok: true,
            service: 'company-mini-witness',
            privateBinding: true,
            writeEnabled: false,
          }),
          outgoing,
        )
      }
      if (
        url.pathname === '/api/company-board-replica/v1/snapshot'
      ) {
        return void (await handleReplicaSnapshotRequest(
          incoming,
          outgoing,
          url,
          options,
          store,
        ))
      }
      if (url.pathname !== '/api/company-board-witness') {
        return void sendWebResponse(
          Response.json({ error: 'Not found', writeEnabled: false }, { status: 404 }),
          outgoing,
        )
      }
      const authorization = Array.isArray(incoming.headers.authorization)
        ? incoming.headers.authorization.join(', ')
        : (incoming.headers.authorization ?? null)
      if (!authenticateWitnessCredential(authorization, options.credential)) {
        return void sendWebResponse(
          Response.json({ error: 'Unauthorized', writeEnabled: false }, { status: 401 }),
          outgoing,
        )
      }
      if (incoming.method !== 'POST') {
        return void sendWebResponse(
          Response.json(
            { error: 'Method not allowed', writeEnabled: false },
            { status: 405 },
          ),
          outgoing,
        )
      }
      const state = store.read()
      const body = await readBody(incoming)
      const headers = new Headers()
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) {
          headers.set(key, Array.isArray(value) ? value.join(', ') : value)
        }
      }
      const request = new Request(url, {
        method: incoming.method,
        headers,
        body,
      })
      return void sendWebResponse(
        await handleWitnessLeaseSimulation(request, state, {
          credential: options.credential,
        }),
        outgoing,
      )
    } catch (error) {
      const tooLarge =
        error instanceof Error && error.message === 'transport-body-too-large'
      return void sendWebResponse(
        Response.json(
          {
            error: tooLarge ? 'Payload too large' : 'Witness request failed',
            writeEnabled: false,
          },
          { status: tooLarge ? 413 : 500 },
        ),
        outgoing,
      )
    }
  })
  server.requestTimeout = 5_000
  server.headersTimeout = 5_000
  server.keepAliveTimeout = 1_000

  return {
    server,
    listen: () =>
      new Promise<AddressInfo>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          resolve(server.address() as AddressInfo)
        })
      }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

async function main() {
  const credential = process.env.COMPANY_BOARD_WITNESS_KEY?.trim() ?? ''
  const replicaCredential = process.env.COMPANY_BOARD_REPLICA_KEY?.trim()
  const replicaSourceHostId = process.env.COMPANY_BOARD_REPLICA_SOURCE_HOST?.trim()
  const stateDir = process.env.HERMES_WORKSPACE_STATE_DIR?.trim() ?? ''
  const host = process.env.COMPANY_BOARD_WITNESS_HOST?.trim() || '127.0.0.1'
  const port = Number(process.env.COMPANY_BOARD_WITNESS_PORT ?? '3188')
  if (!stateDir) throw new Error('HERMES_WORKSPACE_STATE_DIR is required')
  if (
    replicaSourceHostId !== undefined &&
    replicaSourceHostId !== 'mini' &&
    replicaSourceHostId !== 'mac-studio'
  ) {
    throw new Error('COMPANY_BOARD_REPLICA_SOURCE_HOST is invalid')
  }
  const service = createCompanyWitnessServer({
    stateDir,
    credential,
    replicaCredential,
    replicaSourceHostId,
    host,
    port,
  })
  const address = await service.listen()
  console.log(
    JSON.stringify({
      service: 'company-mini-witness',
      host: address.address,
      port: address.port,
      writeEnabled: false,
    }),
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(String(error))
    process.exitCode = 1
  })
}
