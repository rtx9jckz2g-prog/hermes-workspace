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
  it('publishes a role sheet for every canonical team and role', () => {
    expect(COMPANY_WORKER_TEXTURES).toHaveLength(21)
    expect(COMPANY_WORKER_TEXTURES).toContain('mini-senior-pm-lpc')
    expect(COMPANY_WORKER_TEXTURES).toContain('ice-ops-lpc')
  })

  it('routes canonical worker roles to team-specific art', () => {
    const roles = [
      'senior-pm',
      'pm',
      'developer',
      'reviewer',
      'qa',
      'researcher',
      'ops',
    ] as const
    for (const role of roles) {
      expect(companyWorkerTexture(worker({ id: `${role}-mac`, role }))).toBe(
        `mac-studio-${role}-lpc`,
      )
    }
  })

  it('keeps only the Mini PM identity as the dedicated mascot and falls back safely', () => {
    expect(companyWorkerTexture(worker({ id: 'mini', label: 'Mini', role: 'senior-pm', nodeId: 'mini' }))).toBe('mini-robot')
    expect(companyWorkerTexture(worker({ id: 'builder-mini', label: 'Codex Builder', role: 'developer', nodeId: 'mini' }))).toBe('mini-developer-lpc')
    expect(companyWorkerTexture(worker({ id: 'reviewer-mini', label: 'Independent Reviewer', role: 'reviewer', nodeId: 'mini' }))).toBe('mini-reviewer-lpc')
    expect(fallbackWorkerTexture('ice-qa-lpc')).toBe('lpc-male')
    expect(fallbackWorkerTexture('lpc-sara')).toBe('lpc-sara')
  })
})
