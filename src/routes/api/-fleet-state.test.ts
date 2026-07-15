import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildFleetState, isFleetNodeSnapshot } from './fleet-state'

const directories: Array<string> = []

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: 'mac-studio',
    collectedAt: '2026-07-11T00:00:00Z',
    lastSeen: '2026-07-11T00:00:00Z',
    gatewayHealthy: true,
    metrics: { cpuPercent: 12, memoryPercent: 34, diskPercent: 56 },
    ...overrides,
  }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('fleet snapshot v1', () => {
  it('accepts a valid node-scoped snapshot', () => {
    expect(isFleetNodeSnapshot(snapshot(), 'mac-studio')).toBe(true)
  })

  it('rejects wrong versions, node ids, dates, and metrics', () => {
    expect(
      isFleetNodeSnapshot(snapshot({ schemaVersion: 2 }), 'mac-studio'),
    ).toBe(false)
    expect(isFleetNodeSnapshot(snapshot({ id: 'ice' }), 'mac-studio')).toBe(
      false,
    )
    expect(
      isFleetNodeSnapshot(snapshot({ lastSeen: 'not-a-date' }), 'mac-studio'),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          metrics: { cpuPercent: 101, memoryPercent: 2, diskPercent: 3 },
        }),
        'mac-studio',
      ),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(snapshot({ prompt: 'must-not-pass' }), 'mac-studio'),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          agents: [{ id: 'worker', label: 'Worker', role: { secret: true } }],
        }),
        'mac-studio',
      ),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({ lastSeen: '2999-01-01T00:00:00Z' }),
        'mac-studio',
      ),
    ).toBe(false)
  })

  it('accepts normalized scheduler jobs and rejects cross-team or malformed scheduler data', () => {
    const schedulers = [
      {
        kind: 'openclaw-cron',
        label: 'OpenClaw Cron',
        status: 'ok',
        collectedAt: '2026-07-11T00:00:00Z',
        error: null,
        jobs: [
          {
            id: 'market-watch',
            name: 'Market watch',
            teamId: 'mac-studio',
            scheduler: 'openclaw-cron',
            schedule: '*/15 * * * *',
            enabled: true,
            state: 'scheduled',
            lastRunAt: '2026-07-10T23:45:00Z',
            nextRunAt: '2026-07-11T00:15:00Z',
            lastStatus: 'ok',
          },
        ],
      },
    ]
    expect(isFleetNodeSnapshot(snapshot({ schedulers }), 'mac-studio')).toBe(
      true,
    )
    expect(
      isFleetNodeSnapshot(
        snapshot({
          schedulers: [
            {
              ...schedulers[0],
              jobs: [{ ...schedulers[0].jobs[0], teamId: 'ice' }],
            },
          ],
        }),
        'mac-studio',
      ),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          schedulers: [
            {
              ...schedulers[0],
              jobs: [{ ...schedulers[0].jobs[0], prompt: 'must-not-pass' }],
            },
          ],
        }),
        'mac-studio',
      ),
    ).toBe(false)
  })

  it('accepts only collector-owned telemetry errors and rejects secret-bearing values', () => {
    const scheduler = {
      kind: 'openclaw-cron',
      label: 'OpenClaw Cron',
      status: 'error',
      collectedAt: '2026-07-11T00:00:00Z',
      error: 'OpenClaw cron query failed',
      jobs: [],
    }
    const unavailableUsage = {
      status: 'error',
      collectedAt: '2026-07-11T00:00:00Z',
      error: 'Hermes usage ledger unavailable',
      windowDays: 30,
      provenance: 'unavailable',
      sessions: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      apiCalls: 0,
      models: [],
    }
    const schedulerErrors = [
      'Hermes cron document invalid',
      'Hermes cron jobs list invalid',
      'Hermes cron source unreadable',
      'OpenClaw executable unavailable',
      'OpenClaw cron query failed',
      'OpenClaw cron response invalid',
      'PowerShell unavailable',
      'Windows Task Scheduler query failed',
    ]
    const usageErrors = [
      'Hermes usage ledger unavailable',
      'Hermes usage collector unavailable',
      'Hermes usage ledger schema incomplete',
      'Hermes usage collector failed',
    ]
    const disallowedErrors = [
      'Scheduler unavailable',
      'Authorization: Bearer fake-t...5678',
      'api_key=fake-api-key-value-12345678',
      'credential=fake-credential-value-12345678',
      ['-----BEGIN', ' PRIVATE KEY-----'].join(' '),
      ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      'https://fixture-user:fixture-password@example.invalid/collector',
      ['Cookie:', ' session=fixture-session-value'].join(' '),
    ]

    for (const error of [undefined, null, ...schedulerErrors]) {
      expect(
        isFleetNodeSnapshot(
          snapshot({ schedulers: [{ ...scheduler, error }] }),
          'mac-studio',
        ),
      ).toBe(true)
    }
    for (const error of [undefined, null, ...usageErrors]) {
      expect(
        isFleetNodeSnapshot(
          snapshot({ usage: { ...unavailableUsage, error } }),
          'mac-studio',
        ),
      ).toBe(true)
    }
    for (const error of schedulerErrors) {
      expect(
        isFleetNodeSnapshot(
          snapshot({ usage: { ...unavailableUsage, error } }),
          'mac-studio',
        ),
      ).toBe(false)
    }
    for (const error of usageErrors) {
      expect(
        isFleetNodeSnapshot(
          snapshot({ schedulers: [{ ...scheduler, error }] }),
          'mac-studio',
        ),
      ).toBe(false)
    }
    for (const error of disallowedErrors) {
      expect(
        isFleetNodeSnapshot(
          snapshot({ schedulers: [{ ...scheduler, error }] }),
          'mac-studio',
        ),
      ).toBe(false)
      expect(
        isFleetNodeSnapshot(
          snapshot({ usage: { ...unavailableUsage, error } }),
          'mac-studio',
        ),
      ).toBe(false)
    }
  })

  it('accepts reported node usage and rejects malformed or secret-bearing usage', () => {
    const usage = {
      status: 'ok',
      collectedAt: '2026-07-11T00:00:00Z',
      error: null,
      windowDays: 30,
      provenance: 'reported',
      sessions: 2,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheWriteTokens: 4,
      reasoningTokens: 5,
      apiCalls: 6,
      models: [
        {
          model: 'gpt-test',
          provider: 'codex',
          sessions: 2,
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 300,
          cacheWriteTokens: 4,
          reasoningTokens: 5,
          apiCalls: 6,
        },
      ],
    }
    expect(isFleetNodeSnapshot(snapshot({ usage }), 'mac-studio')).toBe(true)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          usage: {
            ...usage,
            status: 'error',
            provenance: 'unavailable',
            error: 'Hermes usage ledger unavailable',
            sessions: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            apiCalls: 0,
            models: [],
          },
        }),
        'mac-studio',
      ),
    ).toBe(true)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          usage: { ...usage, error: { secret: true } },
        }),
        'mac-studio',
      ),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          usage: { ...usage, prompt: 'must-not-pass' },
        }),
        'mac-studio',
      ),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          usage: { ...usage, inputTokens: -1 },
        }),
        'mac-studio',
      ),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({
          usage: {
            ...usage,
            models: [
              { ...usage.models[0], model: 'credential-bearing-model-name' },
            ],
          },
        }),
        'mac-studio',
      ),
    ).toBe(false)
  })

  it('loads collector snapshots that carry scheduler and usage error evidence', () => {
    const directory = mkdtempSync(join(tmpdir(), 'fleet-state-'))
    directories.push(directory)
    writeFileSync(
      join(directory, 'mac-studio.json'),
      JSON.stringify(
        snapshot({
          schedulers: [
            {
              kind: 'hermes-cron',
              label: 'Hermes Cron',
              status: 'ok',
              collectedAt: '2026-07-11T00:00:00Z',
              error: null,
              jobs: [],
            },
          ],
          usage: {
            status: 'unavailable',
            collectedAt: '2026-07-11T00:00:00Z',
            error: 'Hermes usage ledger unavailable',
            windowDays: 30,
            provenance: 'unavailable',
            sessions: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            apiCalls: 0,
            models: [],
          },
        }),
      ),
    )

    const state = buildFleetState(directory, Date.parse('2026-07-11T00:00:30Z'))
    const mac = state.nodes.find((node) => node.id === 'mac-studio')!
    expect(mac).toMatchObject({
      source: 'snapshot',
      schedulers: [{ error: null }],
      usage: {
        status: 'unavailable',
        collectedAt: '2026-07-11T00:00:00Z',
        error: 'Hermes usage ledger unavailable',
      },
    })
  })

  it('loads valid files and ignores malformed files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'fleet-state-'))
    directories.push(directory)
    writeFileSync(
      join(directory, 'mac-studio.json'),
      JSON.stringify(snapshot()),
    )
    writeFileSync(join(directory, 'ice.json'), '{broken')

    const state = buildFleetState(directory, Date.parse('2026-07-11T00:00:30Z'))
    const mac = state.nodes.find((node) => node.id === 'mac-studio')
    const ice = state.nodes.find((node) => node.id === 'ice')

    expect(mac).toMatchObject({
      presence: 'online',
      source: 'snapshot',
      gatewayHealthy: true,
      metrics: { cpuPercent: 12, memoryPercent: 34, diskPercent: 56 },
    })
    expect(ice).toMatchObject({ presence: 'offline', source: 'manifest' })
  })
})
