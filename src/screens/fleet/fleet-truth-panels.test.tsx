import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FleetRouteStatus } from './fleet-route-status'
import { FleetTaskLineage } from './fleet-task-lineage'
import type { CompanyBoardState } from '@/lib/company-board-types'
import type { CompanyBoardRouteResolution } from '@/lib/company-board-resolver'

const board: CompanyBoardState = {
  schemaVersion: 1,
  generatedAt: '2026-07-19T00:00:00.000Z',
  writeEnabled: false,
  host: {
    activeHostId: 'mac-studio',
    preferredHostId: 'mac-studio',
    standbyHostId: 'mini',
    mode: 'primary',
    leaseEpoch: 7,
    leaseExpiresAt: '2026-07-19T00:01:00.000Z',
    failoverReady: false,
    pendingSyncEvents: null,
    note: 'observer',
  },
  teams: [],
  workers: [{
    id: 'builder-mini', label: 'Builder', teamId: 'mini', role: 'developer',
    expertise: [], capabilities: [], runtime: 'Codex CLI', model: 'gpt-5.4',
    provider: 'openai-codex', homeNodeId: 'mini', executionNodeId: 'mac-studio',
    managerWorkerId: 'mini', status: 'working', currentTaskId: 'GAME-003',
    lastSeen: null, onboardingCertifiedAt: '2026-07-18T00:00:00.000Z',
  }],
  tasks: [{
    id: 'GAME-003', rootTaskId: 'GAME-003', parentTaskId: null, level: 'worker',
    source: 'handoff', title: 'Cross-host lineage', description: '', teamId: 'mini',
    assignedWorkerId: 'builder-mini', createdBy: 'mini', originNodeId: 'mini',
    homeNodeId: 'mini', executionNodeId: 'mac-studio', runtime: null, model: null,
    provider: null, acceptanceCriteria: [], status: 'working', revision: 3,
    reviewReason: null, createdAt: '2026-07-19T00:00:00.000Z',
    updatedAt: '2026-07-19T00:00:00.000Z',
  }],
  recentEvents: [],
}

const route: CompanyBoardRouteResolution = {
  schemaVersion: 1,
  resolvedAt: board.generatedAt,
  reason: 'lease-holder-ready',
  readCandidates: [
    { hostId: 'mac-studio', baseUrl: 'https://mac.private/' },
    { hostId: 'mini', baseUrl: 'https://mini.private/' },
  ],
  writeTarget: {
    hostId: 'mac-studio', baseUrl: 'https://mac.private/', leaseEpoch: 7,
    leaseExpiresAt: '2026-07-19T00:01:00.000Z',
  },
}

describe('Fleet truth panels', () => {
  it('shows canonical cross-host lineage and explicitly reports an absent reviewer', () => {
    const html = renderToStaticMarkup(createElement(FleetTaskLineage, { board, boardLive: true }))
    expect(html).toContain('GAME-003 · Cross-host lineage')
    expect(html).toContain('origin mini · home mini · execution mac-studio')
    expect(html).toContain('Not reported · model not reported · provider not reported')
    expect(html).not.toContain('Codex CLI · gpt-5.4 · openai-codex')
    expect(html).toContain('working · revision 3')
    expect(html).toContain('Reviewer not reported')
  })

  it('separates Mac primary discovery from the read-only mutation gate and hides URLs', () => {
    const html = renderToStaticMarkup(createElement(FleetRouteStatus, { board, route, boardLive: true, routeLive: true }))
    expect(html).toContain('Board lease holder</dt><dd>Mac Studio')
    expect(html).toContain('Mac Studio, Mini')
    expect(html).toContain('Sync</dt><dd>Unknown')
    expect(html).toContain('Mutation gate: read only')
    expect(html).toContain('Discovery does not enable writes')
    expect(html).not.toContain('https://')
  })

  it('shows Mini failover without claiming automatic takeover', () => {
    const failover = { ...board, host: { ...board.host, activeHostId: 'mini' as const, mode: 'failover_primary' as const } }
    const html = renderToStaticMarkup(createElement(FleetRouteStatus, {
      board: failover,
      route: { ...route, readCandidates: [{ hostId: 'mini', baseUrl: 'https://mini.private/' }], writeTarget: { ...route.writeTarget!, hostId: 'mini' } },
      boardLive: true,
      routeLive: true,
    }))
    expect(html).toContain('Board lease holder</dt><dd>Mini')
    expect(html).not.toMatch(/automatic|takeover/i)
  })

  it('suppresses lineage, lease, route, and sync details when Board truth is stale', () => {
    const routeHtml = renderToStaticMarkup(createElement(FleetRouteStatus, { board, route, boardLive: false, routeLive: true }))
    const lineageHtml = renderToStaticMarkup(createElement(FleetTaskLineage, { board, boardLive: false }))
    expect(routeHtml).toContain('details are hidden')
    expect(routeHtml).not.toContain('Mac Studio, Mini')
    expect(routeHtml).not.toContain('Unknown')
    expect(lineageHtml).toContain('Lineage is hidden')
    expect(lineageHtml).not.toContain('GAME-003')
  })

  it('keeps the route panel useful when optional discovery fails', () => {
    const html = renderToStaticMarkup(createElement(FleetRouteStatus, { board, route: null, boardLive: true, routeLive: false }))
    expect(html).toContain('Route discovery unavailable or stale')
    expect(html).toContain('Mutation gate: read only')
  })

  it('hides stale route candidates and write targets while keeping fresh Board truth', () => {
    const html = renderToStaticMarkup(createElement(FleetRouteStatus, { board, route, boardLive: true, routeLive: false }))
    expect(html).toContain('Route discovery unavailable or stale')
    expect(html).toContain('Hidden while route discovery is stale or unavailable')
    expect(html).not.toContain('Mac Studio, Mini')
    expect(html).not.toContain('Discovery does not enable writes')
  })
})
