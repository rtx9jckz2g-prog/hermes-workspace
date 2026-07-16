import type { FleetAudioCue } from './fleet-audio-policy'

let audioContext: AudioContext | null = null
const activeOscillators = new Set<OscillatorNode>()

export async function armFleetAudio(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof window.AudioContext === 'undefined')
    return false
  try {
    audioContext ??= new window.AudioContext()
    if (audioContext.state === 'suspended') await audioContext.resume()
    return audioContext.state === 'running'
  } catch {
    return false
  }
}

export function playFleetAudioCue(cue: FleetAudioCue): boolean {
  if (!audioContext || audioContext.state !== 'running') return false
  let oscillator: OscillatorNode | null = null
  try {
    const now = audioContext.currentTime
    const duration = cue.durationMs / 1_000
    const createdOscillator = audioContext.createOscillator()
    oscillator = createdOscillator
    const gain = audioContext.createGain()
    createdOscillator.type = 'sine'
    createdOscillator.frequency.setValueAtTime(cue.frequencies[0], now)
    createdOscillator.frequency.setValueAtTime(cue.frequencies[1], now + duration / 2)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.04, now + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration)
    createdOscillator.connect(gain)
    gain.connect(audioContext.destination)
    activeOscillators.add(createdOscillator)
    createdOscillator.addEventListener(
      'ended',
      () => activeOscillators.delete(createdOscillator),
      { once: true },
    )
    createdOscillator.start(now)
    createdOscillator.stop(now + duration)
    return true
  } catch {
    if (oscillator) {
      activeOscillators.delete(oscillator)
      try {
        oscillator.stop()
      } catch {
        // Cleanup is best-effort after a failed setup.
      }
    }
    return false
  }
}

export function silenceFleetAudio(): void {
  for (const oscillator of activeOscillators) {
    try {
      oscillator.stop()
    } catch {
      // Already-stopped oscillators are harmless.
    }
  }
  activeOscillators.clear()
}
