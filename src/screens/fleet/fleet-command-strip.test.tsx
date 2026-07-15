// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FleetCommandStrip } from './fleet-command-strip'

const nodes = [
  {
    id: 'mini',
    shortLabel: 'MINI',
    label: 'Mini',
    presence: 'online',
    agents: [
      {
        id: 'mini',
        label: 'Mini PM',
        role: 'PM',
        activity: 'idle',
        runtime: 'Hermes',
        model: 'gpt',
        provider: 'local',
        currentTaskId: null,
        lastSeen: null,
        capabilities: [],
        nodeId: 'mini',
      },
      {
        id: 'builder',
        label: 'Builder',
        role: 'developer',
        activity: 'working',
        runtime: 'Codex',
        model: 'gpt',
        provider: 'codex',
        currentTaskId: '1',
        lastSeen: null,
        capabilities: [],
        nodeId: 'mini',
      },
    ],
  },
  {
    id: 'mac-studio',
    shortLabel: 'MAC',
    label: 'Mac Studio',
    presence: 'stale',
    agents: [],
  },
  {
    id: 'ice',
    shortLabel: 'ICE',
    label: 'Ice',
    presence: 'offline',
    agents: [],
  },
]

afterEach(cleanup)

describe('FleetCommandStrip', () => {
  it('provides truthful semantic room tabs and 44px controls', () => {
    render(
      <FleetCommandStrip
        nodes={nodes as never}
        selectedNodeId="mini"
        selectedAgentId="mini"
        onSelectNode={vi.fn()}
        onSelectAgent={vi.fn()}
        campusMode={false}
        onCampusModeChange={vi.fn()}
        onFullscreen={vi.fn()}
      />,
    )
    expect(
      screen.getByRole('region', { name: 'Fleet command controls' }),
    ).toBeTruthy()
    expect(screen.getByRole('tablist', { name: 'Office rooms' })).toBeTruthy()
    const roster = screen.getByRole('list', { name: 'Worker roster' })
    expect(within(roster).getAllByRole('listitem')).toHaveLength(2)
    expect(roster.className).toContain('grid-cols-1')
    expect(roster.className).toContain('lg:grid-cols-3')
    expect(roster.className).not.toContain('overflow-x-auto')
    const selectedRoom = screen.getByRole('tab', { name: /Mini.*online/i })
    const roomPanel = screen.getByRole('tabpanel')
    expect(selectedRoom.getAttribute('aria-controls')).toBe(roomPanel.id)
    expect(roomPanel.getAttribute('aria-labelledby')).toBe(selectedRoom.id)
    expect(selectedRoom.getAttribute('aria-selected')).toBe('true')
    expect(
      screen.getByRole('button', { name: /Explore Campus/i }).className,
    ).toContain('min-h-11')
    expect(
      screen.getByRole('button', { name: /Fleet fullscreen/i }).className,
    ).toContain('min-h-11')
    expect(
      screen.getByRole('button', { name: /Builder.*working.*task 1/i }),
    ).toBeTruthy()
    expect(selectedRoom.textContent).toContain('online ·')
    expect(selectedRoom.querySelector('span')?.className).toContain('hidden')
    expect(selectedRoom.querySelector('span')?.className).toContain('sm:inline')
    expect(screen.getByRole('tablist', { name: 'Office rooms' }).className).toContain(
      'grid-cols-3',
    )
    expect(
      screen.getByRole('button', { name: /Explore Campus/i }).parentElement
        ?.className,
    ).toContain('grid-cols-2')
  }, 30_000)

  it('supports Arrow, Home, End, Enter and Space roster navigation', () => {
    const select = vi.fn()
    render(
      <FleetCommandStrip
        nodes={nodes as never}
        selectedNodeId="mini"
        selectedAgentId="mini"
        onSelectNode={vi.fn()}
        onSelectAgent={select}
        campusMode={false}
        onCampusModeChange={vi.fn()}
        onFullscreen={vi.fn()}
      />,
    )
    const first = screen.getByRole('button', { name: /Mini PM/i })
    first.focus()
    fireEvent.keyDown(first, { key: 'End' })
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(
      /Builder/i,
    )
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(
      /Mini PM/i,
    )
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(select).toHaveBeenLastCalledWith('builder')
    fireEvent.keyDown(document.activeElement!, { key: ' ' })
    expect(select).toHaveBeenCalledTimes(2)
  })

  it('passes the fullscreen trigger so focus can be restored on exit', () => {
    const fullscreen = vi.fn()
    render(
      <FleetCommandStrip
        nodes={nodes as never}
        selectedNodeId="mini"
        selectedAgentId="mini"
        onSelectNode={vi.fn()}
        onSelectAgent={vi.fn()}
        campusMode={false}
        onCampusModeChange={vi.fn()}
        onFullscreen={fullscreen}
      />,
    )
    const trigger = screen.getByRole('button', { name: /Fleet fullscreen/i })
    fireEvent.click(trigger)
    expect(fullscreen).toHaveBeenCalledWith(trigger)
  })
})
