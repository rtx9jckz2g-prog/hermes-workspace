import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchFleetSources } from './fleet-screen'

const base = {
  generatedAt: '2026-07-12T00:00:00.000Z',
  snapshotDirectory: '/safe',
  nodes: [],
  tasks: [],
  lineage: [],
}
const board = {
  schemaVersion: 1,
  companyId: 'minisoft-ai',
  generatedAt: '2026-07-12T00:00:00.000Z',
  writeEnabled: false,
  teams: [],
  workers: [],
  tasks: [],
  events: [],
  host: {
    mode: 'read_only',
    activeHost: null,
    leaseEpoch: null,
    leaseExpiresAt: null,
    failoverReady: false,
    pendingSync: 0,
  },
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('fetchFleetSources', () => {
  it('does not block Fleet and Board truth when an optional source hangs', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/fleet-state')
          return Promise.resolve(new Response(JSON.stringify(base)))
        if (url === '/api/company-board-state')
          return Promise.resolve(new Response(JSON.stringify(board)))
        if (url.includes('claude-tasks')) {
          return new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('aborted')),
            ),
          )
        }
        return Promise.resolve(new Response('{}'))
      }),
    )

    const result = fetchFleetSources()
    await vi.advanceTimersByTimeAsync(3_001)
    await expect(result).resolves.toMatchObject({ base, board, tasks: {} })
  })
})
