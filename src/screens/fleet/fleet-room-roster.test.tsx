import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FleetRoomRoster, buildFleetRoomRosters } from './fleet-room-roster'
import type {
  CompanyBoardState,
  CompanyTeam,
  CompanyWorker,
} from '@/lib/company-board-types'

const team = (overrides: Partial<CompanyTeam> = {}): CompanyTeam => ({
  id: 'mini',
  label: 'Mini Team',
  roomLabel: 'Mission Control',
  pmWorkerId: 'mini',
  homeNodeId: 'mini',
  responsibilities: ['page ops'],
  ...overrides,
})

const worker = (
  id: string,
  overrides: Partial<CompanyWorker> = {},
): CompanyWorker => ({
  id,
  label: id,
  teamId: 'mini',
  role: id === 'mini' ? 'senior-pm' : 'developer',
  expertise: [],
  capabilities: [],
  runtime: 'hermes',
  model: 'test-model',
  provider: 'test-provider',
  homeNodeId: 'mini',
  executionNodeId: 'mini',
  managerWorkerId: id === 'mini' ? null : 'mini',
  status: 'ready',
  currentTaskId: null,
  lastSeen: null,
  onboardingCertifiedAt: null,
  ...overrides,
})

const board = (
  teams: Array<CompanyTeam>,
  workers: Array<CompanyWorker>,
): Pick<CompanyBoardState, 'teams' | 'workers'> => ({ teams, workers })

describe('Fleet registry room roster', () => {
  it('derives one PM desk and a dynamic worker desk count per team', () => {
    const rooms = buildFleetRoomRosters(
      board(
        [
          team(),
          team({
            id: 'ice',
            label: 'Ice Team',
            roomLabel: 'Windows Lab',
            pmWorkerId: 'ice-pm',
            homeNodeId: 'ice',
          }),
        ],
        [
          worker('mini'),
          worker('builder-mini'),
          worker('reviewer-mini', { role: 'reviewer' }),
          worker('ice-pm', {
            teamId: 'ice',
            role: 'pm',
            homeNodeId: 'ice',
            executionNodeId: 'ice',
          }),
          worker('ice-qa', {
            teamId: 'ice',
            role: 'qa',
            homeNodeId: 'ice',
            executionNodeId: 'ice',
            managerWorkerId: 'ice-pm',
          }),
        ],
      ),
    )

    expect(rooms.map((room) => room.team.id)).toEqual(['ice', 'mini'])
    expect(rooms[0].pmDesk?.id).toBe('ice-pm')
    expect(rooms[0].workerDesks.map(({ id }) => id)).toEqual(['ice-qa'])
    expect(rooms[1].pmDesk?.id).toBe('mini')
    expect(rooms[1].workerDesks.map(({ id }) => id)).toEqual([
      'builder-mini',
      'reviewer-mini',
    ])
  })

  it('fails visibly when the declared PM is missing or has a non-PM role', () => {
    const missing = buildFleetRoomRosters(board([team()], [worker('builder-mini')]))
    expect(missing[0].pmDesk).toBeNull()
    expect(missing[0].warning).toContain('is not present')

    const wrongRole = buildFleetRoomRosters(
      board([team()], [worker('mini', { role: 'developer' })]),
    )
    expect(wrongRole[0].pmDesk).toBeNull()
    expect(wrongRole[0].workerDesks.map(({ id }) => id)).toEqual(['mini'])
    expect(wrongRole[0].warning).toContain('non-PM role developer')
  })

  it('suppresses stale registry identities instead of presenting cached desks', () => {
    const html = renderToStaticMarkup(
      createElement(FleetRoomRoster, {
        board: board([team()], [worker('mini'), worker('builder-mini')]),
        boardLive: false,
      }),
    )

    expect(html).toContain('desk map suppressed')
    expect(html).toContain('Cached workers are not presented')
    expect(html).not.toContain('builder-mini')
  })

  it('renders PM and worker desks from the live registry', () => {
    const html = renderToStaticMarkup(
      createElement(FleetRoomRoster, {
        board: board([team()], [worker('mini'), worker('builder-mini')]),
        boardLive: true,
      }),
    )

    expect(html).toContain('1 rooms · 2 assigned desks')
    expect(html).toContain('PM desk')
    expect(html).toContain('Worker desk · builder-mini')
  })
})
