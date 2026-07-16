import type { CompanyTask, CompanyTaskStatus } from '@/lib/company-board-types'
import type { FleetTaskStatus } from '@/lib/fleet-types'

export type FleetAudioTaskEvidence = {
  id: string
  title: string
  status: FleetTaskStatus
  updatedAt: string | null
}

export type FleetAudioCueKind =
  | 'failure'
  | 'blocked'
  | 'review'
  | 'completion'
  | 'work-started'

export type FleetAudioCue = {
  id: string
  kind: FleetAudioCueKind
  priority: number
  label: string
  visualEquivalent: string
  frequencies: readonly [number, number]
  durationMs: number
}

const CUE_POLICY: Partial<
  Record<
    FleetTaskStatus,
    Omit<FleetAudioCue, 'id' | 'visualEquivalent'>
  >
> = {
  failed: {
    kind: 'failure',
    priority: 5,
    label: 'Task failed',
    frequencies: [220, 165],
    durationMs: 260,
  },
  blocked: {
    kind: 'blocked',
    priority: 4,
    label: 'Task blocked',
    frequencies: [330, 247],
    durationMs: 220,
  },
  review: {
    kind: 'review',
    priority: 3,
    label: 'Review requested',
    frequencies: [523, 659],
    durationMs: 180,
  },
  approved: {
    kind: 'completion',
    priority: 2,
    label: 'Task approved',
    frequencies: [659, 784],
    durationMs: 200,
  },
  done: {
    kind: 'completion',
    priority: 2,
    label: 'Task completed',
    frequencies: [659, 784],
    durationMs: 200,
  },
  in_progress: {
    kind: 'work-started',
    priority: 1,
    label: 'Work started',
    frequencies: [440, 523],
    durationMs: 140,
  },
}

export const FLEET_AUDIO_STORAGE_KEY = 'hermes-fleet-audio-muted.v1'
export const FLEET_AUDIO_COOLDOWN_MS = 5_000

export type FleetAudioStorage = Pick<Storage, 'getItem' | 'setItem'>

export function readFleetAudioMuted(
  storage: FleetAudioStorage | null | undefined,
): boolean {
  if (!storage) return true
  try {
    return storage.getItem(FLEET_AUDIO_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

export function writeFleetAudioMuted(
  storage: FleetAudioStorage | null | undefined,
  muted: boolean,
): void {
  if (!storage) return
  try {
    storage.setItem(FLEET_AUDIO_STORAGE_KEY, String(muted))
  } catch {
    // Storage can be unavailable in private/locked-down browser contexts.
  }
}

function cueForTask(task: FleetAudioTaskEvidence): FleetAudioCue | null {
  const policy = CUE_POLICY[task.status]
  if (!policy || !task.updatedAt) return null
  return {
    ...policy,
    id: `${task.id}:${task.status}:${task.updatedAt}`,
    visualEquivalent: `${task.title}: ${task.status}`,
  }
}

function compareUnicodeCodePoints(left: string, right: string): number {
  const leftPoints = Array.from(left, (character) => character.codePointAt(0) ?? 0)
  const rightPoints = Array.from(right, (character) => character.codePointAt(0) ?? 0)
  const length = Math.min(leftPoints.length, rightPoints.length)
  for (let index = 0; index < length; index += 1) {
    const difference = leftPoints[index] - rightPoints[index]
    if (difference !== 0) return difference
  }
  return leftPoints.length - rightPoints.length
}

export class FleetAudioCueSelector {
  private lastPlayedAt = Number.NEGATIVE_INFINITY

  select(
    previous: ReadonlyArray<FleetAudioTaskEvidence>,
    current: ReadonlyArray<FleetAudioTaskEvidence>,
    now: number,
  ): FleetAudioCue | null {
    if (now - this.lastPlayedAt < FLEET_AUDIO_COOLDOWN_MS) return null
    const previousById = new Map(previous.map((task) => [task.id, task]))
    const candidates = current
      .filter((task) => {
        const prior = previousById.get(task.id)
        return (
          task.updatedAt !== null && (!prior || prior.status !== task.status)
        )
      })
      .map(cueForTask)
      .filter((cue): cue is FleetAudioCue => cue !== null)
      .sort(
        (left, right) =>
          right.priority - left.priority || compareUnicodeCodePoints(left.id, right.id),
      )

    const selected = candidates.at(0) ?? null
    if (selected) this.lastPlayedAt = now
    return selected
  }
}

function fleetStatus(status: CompanyTaskStatus): FleetTaskStatus {
  if (
    status === 'approved' ||
    status === 'done' ||
    status === 'failed' ||
    status === 'cancelled'
  )
    return status
  if (status === 'blocked') return 'blocked'
  if (
    status === 'review_requested' ||
    status === 'pm_review' ||
    status === 'mini_review'
  )
    return 'review'
  if (status === 'queued') return 'backlog'
  if (status === 'claimed' || status === 'planning') return 'todo'
  return 'in_progress'
}

export function authoritativeFleetAudioTasks(
  tasks: ReadonlyArray<CompanyTask>,
): Array<FleetAudioTaskEvidence> {
  return tasks.map((task) => ({
    id: task.id,
    title: task.title,
    status: fleetStatus(task.status),
    updatedAt: task.updatedAt,
  }))
}
