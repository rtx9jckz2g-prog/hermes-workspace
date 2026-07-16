import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { FleetAudioArmGate, FleetAudioControl } from './fleet-audio-control'
import { FLEET_AUDIO_STORAGE_KEY } from './fleet-audio-policy'
import type { FleetTask } from '@/lib/fleet-types'

const tasks: Array<FleetTask> = [
  {
    id: 'task-1',
    title: 'Safe task',
    status: 'in_progress',
    assignee: 'builder-mini',
    createdBy: 'mini',
    nodeId: 'mini',
    updatedAt: '2026-07-16T05:00:00.000Z',
  },
]

function storage(value: string | null) {
  return {
    getItem: (key: string) =>
      key === FLEET_AUDIO_STORAGE_KEY ? value : null,
    setItem: vi.fn(),
  }
}

describe('FleetAudioControl', () => {
  it('invalidates an in-flight arm when Board truth becomes unavailable', () => {
    const gate = new FleetAudioArmGate()
    const generation = gate.begin()
    gate.invalidate()
    expect(gate.isCurrent(generation)).toBe(false)
  })

  it('keeps a newer arm current when an older arm resolves late', () => {
    const gate = new FleetAudioArmGate()
    const older = gate.begin()
    const newer = gate.begin()
    expect(gate.isCurrent(older)).toBe(false)
    expect(gate.isCurrent(newer)).toBe(true)
  })

  it('renders muted by default with an explicit user-gesture control', () => {
    const html = renderToStaticMarkup(
      createElement(FleetAudioControl, {
        tasks,
        boardLive: true,
        storage: storage(null),
      }),
    )
    expect(html).toContain('Muted by default')
    expect(html).toContain('aria-label="Enable fleet sound"')
    expect(html).toContain('aria-pressed="false"')
  })

  it('does not claim persisted unmuted audio is armed in a new session', () => {
    const html = renderToStaticMarkup(
      createElement(FleetAudioControl, {
        tasks,
        boardLive: true,
        storage: storage('false'),
      }),
    )
    expect(html).toContain('Sound preference on; user gesture required')
    expect(html).toContain('aria-label="Arm fleet sound"')
    expect(html).not.toContain('Sound armed for new events')
  })

  it('disables audio truthfully when the Board source is not live', () => {
    const html = renderToStaticMarkup(
      createElement(FleetAudioControl, {
        tasks,
        boardLive: false,
        storage: storage('false'),
      }),
    )
    expect(html).toContain('Board source is not live; audio suppressed')
    expect(html).toContain('aria-label="Fleet sound unavailable"')
    expect(html).toContain('disabled=""')
  })
})
