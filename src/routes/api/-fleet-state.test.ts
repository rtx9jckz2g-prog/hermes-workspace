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
        snapshot({ metrics: { cpuPercent: 101, memoryPercent: 2, diskPercent: 3 } }),
        'mac-studio',
      ),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(snapshot({ prompt: 'must-not-pass' }), 'mac-studio'),
    ).toBe(false)
    expect(
      isFleetNodeSnapshot(
        snapshot({ agents: [{ id: 'worker', label: 'Worker', role: { secret: true } }] }),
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
    const schedulers = [{
      kind: 'openclaw-cron',
      label: 'OpenClaw Cron',
      status: 'ok',
      collectedAt: '2026-07-11T00:00:00Z',
      jobs: [{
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
      }],
    }]
    expect(isFleetNodeSnapshot(snapshot({ schedulers }), 'mac-studio')).toBe(true)
    expect(isFleetNodeSnapshot(snapshot({
      schedulers: [{
        ...schedulers[0],
        jobs: [{ ...schedulers[0].jobs[0], teamId: 'ice' }],
      }],
    }), 'mac-studio')).toBe(false)
    expect(isFleetNodeSnapshot(snapshot({
      schedulers: [{
        ...schedulers[0],
        jobs: [{ ...schedulers[0].jobs[0], prompt: 'must-not-pass' }],
      }],
    }), 'mac-studio')).toBe(false)
  })

  it('accepts reported node usage and rejects malformed or secret-bearing usage', () => {
    const usage = {
      status: 'ok',
      collectedAt: '2026-07-11T00:00:00Z',
      windowDays: 30,
      provenance: 'reported',
      sessions: 2,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheWriteTokens: 4,
      reasoningTokens: 5,
      apiCalls: 6,
      models: [{
        model: 'gpt-test',
        provider: 'codex',
        sessions: 2,
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 300,
        cacheWriteTokens: 4,
        reasoningTokens: 5,
        apiCalls: 6,
      }],
    }
    expect(isFleetNodeSnapshot(snapshot({ usage }), 'mac-studio')).toBe(true)
    expect(isFleetNodeSnapshot(snapshot({
      usage: { ...usage, prompt: 'must-not-pass' },
    }), 'mac-studio')).toBe(false)
    expect(isFleetNodeSnapshot(snapshot({
      usage: { ...usage, inputTokens: -1 },
    }), 'mac-studio')).toBe(false)
    expect(isFleetNodeSnapshot(snapshot({
      usage: {
        ...usage,
        models: [{ ...usage.models[0], model: 'sk-secret-token-123456789' }],
      },
    }), 'mac-studio')).toBe(false)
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
