import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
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

export function createCompanyWitnessServer(options: CompanyWitnessServerOptions) {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 3188
  if (!isPrivateWitnessHost(host)) {
    throw new Error('Company witness must bind to loopback or a Tailscale CGNAT address')
  }
  if (!options.credential || Buffer.byteLength(options.credential) > 256) {
    throw new Error('Company witness credential is missing or invalid')
  }
  const paths = getCompanyBoardPaths(options.stateDir)
  const store = new CompanyHostControlStore(paths.hostControl)

  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(
        incoming.url ?? '/',
        `http://${incoming.headers.host ?? `${host}:${port}`}`,
      )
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
  const stateDir = process.env.HERMES_WORKSPACE_STATE_DIR?.trim() ?? ''
  const host = process.env.COMPANY_BOARD_WITNESS_HOST?.trim() || '127.0.0.1'
  const port = Number(process.env.COMPANY_BOARD_WITNESS_PORT ?? '3188')
  if (!stateDir) throw new Error('HERMES_WORKSPACE_STATE_DIR is required')
  const service = createCompanyWitnessServer({ stateDir, credential, host, port })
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
