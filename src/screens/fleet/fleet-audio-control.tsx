import { useEffect, useRef, useState } from 'react'
import {
  FleetAudioCueSelector,
  readFleetAudioMuted,
  writeFleetAudioMuted,
} from './fleet-audio-policy'
import {
  armFleetAudio,
  playFleetAudioCue,
  silenceFleetAudio,
} from './fleet-audio-runtime'
import type {
  FleetAudioCue,
  FleetAudioStorage,
  FleetAudioTaskEvidence,
} from './fleet-audio-policy'

type Props = {
  tasks: ReadonlyArray<FleetAudioTaskEvidence>
  boardLive: boolean
  storage?: FleetAudioStorage | null
  now?: () => number
  arm?: () => Promise<boolean>
  play?: (cue: FleetAudioCue) => boolean
  silence?: () => void
}

export class FleetAudioArmGate {
  private generation = 0

  begin(): number {
    this.generation += 1
    return this.generation
  }

  invalidate(): void {
    this.generation += 1
  }

  isCurrent(generation: number): boolean {
    return generation === this.generation
  }
}

function browserFleetAudioStorage(): FleetAudioStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function FleetAudioControl({
  tasks,
  boardLive,
  storage = browserFleetAudioStorage(),
  now = Date.now,
  arm = armFleetAudio,
  play = playFleetAudioCue,
  silence = silenceFleetAudio,
}: Props) {
  const [muted, setMuted] = useState(() => readFleetAudioMuted(storage))
  const [armed, setArmed] = useState(false)
  const [arming, setArming] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const previousTasks = useRef<ReadonlyArray<FleetAudioTaskEvidence> | null>(null)
  const selector = useRef(new FleetAudioCueSelector())
  const armGate = useRef(new FleetAudioArmGate())
  const boardLiveRef = useRef(boardLive)
  boardLiveRef.current = boardLive

  useEffect(() => {
    if (!boardLive) {
      armGate.current.invalidate()
      setArmed(false)
      setArming(false)
      silence()
      setAnnouncement('')
      previousTasks.current = null
      return
    }
    const previous = previousTasks.current
    previousTasks.current = tasks
    if (!previous) return
    const cue = selector.current.select(previous, tasks, now())
    if (!cue || muted || !armed) return
    if (play(cue)) setAnnouncement(`${cue.label}. ${cue.visualEquivalent}`)
  }, [armed, boardLive, muted, now, play, silence, tasks])

  const toggle = async () => {
    if (!muted) {
      armGate.current.invalidate()
      silence()
      setMuted(true)
      setArmed(false)
      setArming(false)
      setAnnouncement('')
      writeFleetAudioMuted(storage, true)
      return
    }

    setMuted(false)
    setArming(true)
    setAnnouncement('')
    writeFleetAudioMuted(storage, false)
    const generation = armGate.current.begin()
    const ready = await arm()
    if (!armGate.current.isCurrent(generation)) return
    if (!boardLiveRef.current) {
      if (ready) silence()
      setArmed(false)
      setArming(false)
      return
    }
    setArming(false)
    setArmed(ready)
  }

  const label = muted
    ? 'Enable fleet sound'
    : armed || arming
      ? 'Mute fleet sound'
      : 'Arm fleet sound'
  const status = !boardLive
    ? 'Board source is not live; audio suppressed'
    : muted
      ? 'Muted by default'
      : armed
        ? 'Sound armed for new events'
        : arming
          ? 'Arming sound; press again to mute'
        : 'Sound preference on; user gesture required'

  return (
    <div className="mb-2 flex min-h-11 items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#192b36] px-3 py-2 text-xs">
      <div>
        <p className="font-semibold text-slate-100">EVENT AUDIO</p>
        <p className="text-slate-400">{status}</p>
      </div>
      <button
        type="button"
        aria-label={boardLive ? label : 'Fleet sound unavailable'}
        aria-pressed={!muted && armed}
        onClick={() => void toggle()}
        disabled={!boardLive}
        className="min-h-11 rounded-lg border border-cyan-300/30 bg-cyan-300/10 px-3 py-2 font-semibold text-cyan-100 outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {boardLive ? label : 'Sound unavailable'}
      </button>
      {announcement ? (
        <p role="status" className="min-w-0 flex-1 text-right text-slate-300">
          Recent authoritative update: {announcement}
        </p>
      ) : null}
    </div>
  )
}
