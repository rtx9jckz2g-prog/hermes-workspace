// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FleetAudioCue } from './fleet-audio-policy'

const cue: FleetAudioCue = {
  id: 'task-1:failed:2026-07-16T05:00:00.000Z',
  kind: 'failure',
  priority: 5,
  label: 'Task failed',
  visualEquivalent: 'Task one: failed',
  frequencies: [220, 165],
  durationMs: 260,
}

afterEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
})

describe('fleet audio runtime', () => {
  it('creates no AudioContext before an explicit arm and stops active output on mute', async () => {
    const stop = vi.fn()
    const oscillator = {
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      addEventListener: vi.fn(),
      start: vi.fn(),
      stop,
    }
    const gain = {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    }
    const context = {
      state: 'suspended',
      currentTime: 1,
      destination: {},
      resume: vi.fn(() => {
        context.state = 'running'
        return Promise.resolve()
      }),
      createOscillator: vi.fn(() => oscillator),
      createGain: vi.fn(() => gain),
    }
    const AudioContext = vi.fn(() => context)
    vi.stubGlobal('AudioContext', AudioContext)
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: AudioContext,
    })

    const runtime = await import('./fleet-audio-runtime')
    expect(AudioContext).not.toHaveBeenCalled()
    expect(runtime.playFleetAudioCue(cue)).toBe(false)
    expect(await runtime.armFleetAudio()).toBe(true)
    expect(AudioContext).toHaveBeenCalledTimes(1)
    expect(runtime.playFleetAudioCue(cue)).toBe(true)
    expect(oscillator.start).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
    runtime.silenceFleetAudio()
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it('cleans up an oscillator when setup fails after registration', async () => {
    const stop = vi.fn()
    const oscillator = {
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      addEventListener: vi.fn(),
      start: vi.fn(() => {
        throw new Error('start failed')
      }),
      stop,
    }
    const gain = {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    }
    const context = {
      state: 'running',
      currentTime: 1,
      destination: {},
      resume: vi.fn(() => Promise.resolve()),
      createOscillator: vi.fn(() => oscillator),
      createGain: vi.fn(() => gain),
    }
    const AudioContext = vi.fn(() => context)
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: AudioContext,
    })

    const runtime = await import('./fleet-audio-runtime')
    expect(await runtime.armFleetAudio()).toBe(true)
    expect(runtime.playFleetAudioCue(cue)).toBe(false)
    expect(stop).toHaveBeenCalledTimes(1)
    runtime.silenceFleetAudio()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
