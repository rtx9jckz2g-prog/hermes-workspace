import type {
  CompanyTaskStatus,
  CompanyWorkerStatus,
} from '@/lib/company-board-types'
import type { FleetAgentActivity } from '@/lib/fleet-types'

export type FleetMotionPolicy = {
  animateWalking: boolean
  tweenPosition: boolean
}

export type FleetAgentVisualPolicy = {
  pose: 'idle' | 'walk' | 'computer'
  animateSprite: boolean
  alpha: number
  stateLabel: string | null
}

const REVIEW_STATES = new Set<CompanyTaskStatus>([
  'review_requested',
  'pm_review',
  'mini_review',
])

export function fleetActivityForCompanyState(
  workerStatus: CompanyWorkerStatus,
  taskStatus: CompanyTaskStatus | null,
): FleetAgentActivity {
  const operational = workerStatus === 'working' || workerStatus === 'reviewing'
  if (operational && taskStatus === 'rework') return 'reworking'
  if (operational && taskStatus && REVIEW_STATES.has(taskStatus)) return 'reviewing'
  if (workerStatus === 'ready') return 'idle'
  if (workerStatus === 'needs_onboarding') return 'unknown'
  return workerStatus
}

export function fleetAgentVisualPolicy(
  activity: FleetAgentActivity,
  reducedMotion: boolean,
): FleetAgentVisualPolicy {
  if (activity === 'walking') {
    return {
      pose: 'walk',
      animateSprite: !reducedMotion,
      alpha: 1,
      stateLabel: 'MOVING',
    }
  }
  if (activity === 'working' || activity === 'reworking') {
    return {
      pose: 'computer',
      animateSprite: !reducedMotion,
      alpha: 1,
      stateLabel: activity === 'reworking' ? 'REWORK' : 'WORK',
    }
  }
  if (activity === 'reviewing') {
    return {
      pose: 'idle',
      animateSprite: false,
      alpha: 1,
      stateLabel: 'REVIEW',
    }
  }
  if (activity === 'blocked') {
    return {
      pose: 'idle',
      animateSprite: false,
      alpha: 0.45,
      stateLabel: 'BLOCKED',
    }
  }
  if (activity === 'resting') {
    return {
      pose: 'idle',
      animateSprite: false,
      alpha: 0.82,
      stateLabel: 'REST',
    }
  }
  return {
    pose: 'idle',
    animateSprite: false,
    alpha: activity === 'offline' ? 0.68 : 1,
    stateLabel: null,
  }
}

export function fleetMotionPolicy(reducedMotion: boolean): FleetMotionPolicy {
  return {
    animateWalking: !reducedMotion,
    tweenPosition: !reducedMotion,
  }
}
