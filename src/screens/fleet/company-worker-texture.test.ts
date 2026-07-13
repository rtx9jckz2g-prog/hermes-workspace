import { describe, expect, it } from 'vitest'
import {
  COMPANY_WORKER_TEXTURES,
  companyWorkerTexture,
  fallbackWorkerTexture,
} from './company-worker-texture'
import type { FleetAgent } from '@/lib/fleet-types'

function worker(overrides: Partial<FleetAgent>): FleetAgent {
  return {
    id: 'worker-1',
    label: 'Worker',
    role: 'developer',
    runtime: 'Hermes',
    model: 'test',
    provider: 'test',
    nodeId: 'mac-studio',
    activity: 'idle',
    currentTaskId: null,
    capabilities: [],
    lastSeen: null,
    ...overrides,
  }
}

describe('company worker textures', () => {
  it('publishes one unique action atlas for every canonical worker', () => {
    expect(COMPANY_WORKER_TEXTURES).toHaveLength(12)
    expect(new Set(COMPANY_WORKER_TEXTURES).size).toBe(12)
    expect(COMPANY_WORKER_TEXTURES).toContain('worker-mini-lpc')
    expect(COMPANY_WORKER_TEXTURES).toContain('worker-codex-ice-lpc')
  })

  it('routes stable worker IDs to distinct art rather than role duplicates', () => {
    expect(companyWorkerTexture(worker({ id: 'builder-mini' }))).toBe(
      'worker-builder-mini-lpc',
    )
    expect(companyWorkerTexture(worker({ id: 'codex-mac' }))).toBe(
      'worker-codex-mac-lpc',
    )
    expect(companyWorkerTexture(worker({ id: 'ollama-mac' }))).toBe(
      'worker-ollama-mac-lpc',
    )
    expect(companyWorkerTexture(worker({ id: 'codex-ice' }))).toBe(
      'worker-codex-ice-lpc',
    )
  })

  it('keeps Mini as the dedicated robot and falls back safely', () => {
    expect(companyWorkerTexture(worker({ id: 'mini' }))).toBe('worker-mini-lpc')
    expect(companyWorkerTexture(worker({ id: 'unknown-ice' }))).toBe('lpc-sara')
    expect(fallbackWorkerTexture('worker-qa-mini-lpc')).toBe('lpc-male')
    expect(fallbackWorkerTexture('lpc-sara')).toBe('lpc-sara')
  })
})
