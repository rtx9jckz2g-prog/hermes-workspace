import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { handleCompanyCentralIntentIntake } from '../src/server/company-central-intent-intake'
import { isPrivateWitnessHost } from './company_witness_server'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

const MAX_BODY_BYTES = 256 * 1024
const ROUTE = '/api/company-board-authority/v1/intents'

export type CompanyCentralAuthorityServerOptions = {
  stateDir: string
  credential: string
  witnessCredential?: string
  replicaCredential?: string
  host?: string
  port?: number
}

function hasForbiddenGetBody(request: IncomingMessage): boolean {
  if (request.method !== 'GET') return false
  const contentLength = request.headers['content-length']
  const transferEncoding = request.headers['transfer-encoding']
  if (transferEncoding !== undefined) return true
  if (contentLength === undefined) return false
  return !/^\d+$/.test(contentLength) || Number(contentLength) !== 0
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const declared = request.headers['content-length']
  if (declared !== undefined) {
    const length = Number(declared)
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY_BYTES) {
      throw new Error('body-too-large')
    }
  }
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.byteLength
    if (total > MAX_BODY_BYTES) throw new Error('body-too-large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

async function send(response: Response, outgoing: ServerResponse): Promise<void> {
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

function configured(options: CompanyCentralAuthorityServerOptions): boolean {
  const bytes = Buffer.byteLength(options.credential)
  return (
    bytes >= 16 &&
    bytes <= 256 &&
    options.credential !== options.witnessCredential &&
    options.credential !== options.replicaCredential
  )
}

export function createCompanyCentralAuthorityServer(
  options: CompanyCentralAuthorityServerOptions,
) {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 3192
  if (!isPrivateWitnessHost(host)) {
    throw new Error('Company authority must bind to loopback or a Tailscale CGNAT address')
  }
  if (!configured(options)) {
    throw new Error('Company authority credential is missing, invalid, or reused')
  }

  const server = createServer(async (incoming, outgoing) => {
    try {
      if (hasForbiddenGetBody(incoming)) {
        outgoing.shouldKeepAlive = false
        await send(
          Response.json({ error: 'GET request body is forbidden' }, { status: 400 }),
          outgoing,
        )
        incoming.destroy()
        return
      }
      const url = new URL(
        incoming.url ?? '/',
        `http://${incoming.headers.host ?? `${host}:${port}`}`,
      )
      if (url.pathname === '/health') {
        if (incoming.method !== 'GET') {
          return void send(Response.json({ error: 'Method not allowed' }, { status: 405 }), outgoing)
        }
        return void send(
          Response.json({
            service: 'company-central-authority',
            status: 'ok',
            centralCommitHostId: 'mini',
            writeEnabled: false,
            automaticFailoverEnabled: false,
            remoteDispatchEnabled: false,
          }),
          outgoing,
        )
      }
      if (url.pathname !== ROUTE) {
        return void send(Response.json({ error: 'Not found' }, { status: 404 }), outgoing)
      }
      const body = incoming.method === 'POST' ? await readBody(incoming) : undefined
      const headers = new Headers()
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) {
          headers.set(key, Array.isArray(value) ? value.join(', ') : value)
        }
      }
      const request = new Request(url, {
        method: incoming.method,
        headers,
        body: body?.toString('utf8'),
      })
      await send(
        await handleCompanyCentralIntentIntake(request, {
          stateDir: options.stateDir,
          credential: options.credential,
          allowedClientHostId: 'mac-studio',
        }),
        outgoing,
      )
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === 'body-too-large'
      outgoing.shouldKeepAlive = false
      await send(
        Response.json(
          {
            error: tooLarge ? 'Payload too large' : 'Authority request failed',
            writeEnabled: false,
            automaticFailoverEnabled: false,
            remoteDispatchEnabled: false,
          },
          { status: tooLarge ? 413 : 500 },
        ),
        outgoing,
      )
      if (tooLarge) incoming.destroy()
    }
  })
  server.requestTimeout = 5_000
  server.headersTimeout = 5_000
  server.keepAliveTimeout = 1_000

  return {
    server,
    listen: () => new Promise<AddressInfo>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve(server.address() as AddressInfo)
      })
    }),
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    }),
  }
}

async function main() {
  const stateDir = process.env.HERMES_WORKSPACE_STATE_DIR?.trim() ?? ''
  const credential = process.env.COMPANY_BOARD_AUTHORITY_KEY?.trim() ?? ''
  const witnessCredential = process.env.COMPANY_BOARD_WITNESS_KEY?.trim()
  const replicaCredential = process.env.COMPANY_BOARD_REPLICA_KEY?.trim()
  const host = process.env.COMPANY_BOARD_AUTHORITY_HOST?.trim() || '127.0.0.1'
  const port = Number(process.env.COMPANY_BOARD_AUTHORITY_PORT ?? '3192')
  if (!stateDir) throw new Error('HERMES_WORKSPACE_STATE_DIR is required')
  const service = createCompanyCentralAuthorityServer({
    stateDir,
    credential,
    witnessCredential,
    replicaCredential,
    host,
    port,
  })
  const address = await service.listen()
  console.log(JSON.stringify({
    service: 'company-central-authority',
    host: address.address,
    port: address.port,
    writeEnabled: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
  }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(String(error))
    process.exitCode = 1
  })
}
