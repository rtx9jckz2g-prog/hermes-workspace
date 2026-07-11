import type {
  CompanyReviewActor,
  CompanyTask,
  CompanyTaskStatus,
  CompanyTeam,
  CompanyWorker,
} from './company-board-types'

export const COMPANY_TEAMS: Array<CompanyTeam> = [
  {
    id: 'mini',
    label: 'Mini Team',
    roomLabel: 'Head Office',
    pmWorkerId: 'mini',
    homeNodeId: 'mini',
    responsibilities: [
      'company orchestration',
      'final review',
      'AI Board',
      'publishing approval',
    ],
  },
  {
    id: 'mac-studio',
    label: 'Mac Studio Team',
    roomLabel: 'Compute & Build Lab',
    pmWorkerId: 'mac-pm',
    homeNodeId: 'mac-studio',
    responsibilities: [
      'compute-heavy execution',
      'coding',
      'build and test',
      'local inference',
    ],
  },
  {
    id: 'ice',
    label: 'Ice Team',
    roomLabel: 'Page & Windows Ops',
    pmWorkerId: 'ice',
    homeNodeId: 'ice',
    responsibilities: [
      'AI Creator page operations',
      'OpenClaw workflows',
      'Windows QA',
      'demo research',
    ],
  },
]

export const DEFAULT_COMPANY_WORKERS: Array<CompanyWorker> = [
  {
    id: 'mini',
    label: 'Mini',
    teamId: 'mini',
    role: 'senior-pm',
    expertise: ['orchestration', 'review', 'product', 'browser automation'],
    capabilities: ['decompose', 'delegate', 'review', 'approve', 'publish'],
    runtime: 'Hermes',
    model: 'gpt-5.6-sol',
    provider: 'openai-codex',
    homeNodeId: 'mini',
    executionNodeId: 'mini',
    managerWorkerId: null,
    status: 'ready',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: null,
  },
  {
    id: 'mac-pm',
    label: 'Mac PM',
    teamId: 'mac-studio',
    role: 'pm',
    expertise: ['orchestration', 'compute routing', 'build systems'],
    capabilities: ['decompose', 'delegate', 'review', 'request-installation'],
    runtime: 'Hermes',
    model: 'gpt-5.6-sol',
    provider: 'openai-codex',
    homeNodeId: 'mac-studio',
    executionNodeId: 'mac-studio',
    managerWorkerId: 'mini',
    status: 'needs_onboarding',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: null,
  },
  {
    id: 'codex-mac',
    label: 'Codex Mac',
    teamId: 'mac-studio',
    role: 'developer',
    expertise: ['coding', 'build', 'test'],
    capabilities: ['code', 'build', 'test'],
    runtime: 'Codex CLI',
    model: 'gpt-5.6-sol',
    provider: 'openai-codex',
    homeNodeId: 'mac-studio',
    executionNodeId: 'mac-studio',
    managerWorkerId: 'mac-pm',
    status: 'needs_onboarding',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: null,
  },
  {
    id: 'ice',
    label: 'Ice PM',
    teamId: 'ice',
    role: 'pm',
    expertise: ['page operations', 'OpenClaw', 'Windows coordination'],
    capabilities: ['decompose', 'delegate', 'review', 'request-installation'],
    runtime: 'OpenClaw',
    model: 'last-known',
    provider: 'remote',
    homeNodeId: 'ice',
    executionNodeId: 'ice',
    managerWorkerId: 'mini',
    status: 'needs_onboarding',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: null,
  },
  {
    id: 'ice-page-ops',
    label: 'Page Ops',
    teamId: 'ice',
    role: 'ops',
    expertise: ['AI Creator page', 'content operations', 'browser QA'],
    capabilities: ['research', 'draft', 'verify-page'],
    runtime: 'OpenClaw',
    model: 'last-known',
    provider: 'remote',
    homeNodeId: 'ice',
    executionNodeId: 'ice',
    managerWorkerId: 'ice',
    status: 'needs_onboarding',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: null,
  },
]

const ALLOWED_TRANSITIONS: Record<
  CompanyTaskStatus,
  Array<CompanyTaskStatus>
> = {
  queued: ['claimed', 'cancelled'],
  claimed: ['planning', 'queued', 'cancelled'],
  planning: ['working', 'blocked', 'cancelled'],
  working: ['review_requested', 'blocked', 'failed', 'cancelled'],
  blocked: ['working', 'rework', 'cancelled'],
  review_requested: ['pm_review'],
  pm_review: ['rework', 'mini_review'],
  rework: ['working', 'cancelled'],
  mini_review: ['rework', 'approved'],
  approved: ['done'],
  done: [],
  failed: ['queued', 'cancelled'],
  cancelled: [],
}

export class InvalidTaskTransitionError extends Error {}

export type TransitionTaskInput = {
  to: CompanyTaskStatus
  actor: CompanyReviewActor
  at: string
  reason?: string | null
}

function requiresReason(status: CompanyTaskStatus): boolean {
  return ['blocked', 'rework', 'failed', 'cancelled'].includes(status)
}

function assertReviewAuthority(
  task: CompanyTask,
  target: CompanyTaskStatus,
  actor: CompanyReviewActor,
): void {
  if (target === 'pm_review' && !['pm', 'senior-pm'].includes(actor.role)) {
    throw new InvalidTaskTransitionError('PM review requires a PM actor')
  }
  if (task.status === 'pm_review' && actor.role !== 'pm') {
    throw new InvalidTaskTransitionError(
      'Only the owning team PM may decide PM review',
    )
  }
  if (task.status === 'pm_review' && actor.teamId !== task.teamId) {
    throw new InvalidTaskTransitionError(
      'PM review actor must belong to the task team',
    )
  }
  if (task.status === 'mini_review' && actor.role !== 'senior-pm') {
    throw new InvalidTaskTransitionError(
      'Only the Senior PM may decide Mini review',
    )
  }
}

export function transitionCompanyTask(
  task: CompanyTask,
  input: TransitionTaskInput,
): CompanyTask {
  if (!ALLOWED_TRANSITIONS[task.status].includes(input.to)) {
    throw new InvalidTaskTransitionError(
      `Invalid task transition: ${task.status} -> ${input.to}`,
    )
  }
  if (requiresReason(input.to) && !input.reason?.trim()) {
    throw new InvalidTaskTransitionError(
      `${input.to} transition requires a review reason`,
    )
  }
  assertReviewAuthority(task, input.to, input.actor)

  return {
    ...task,
    status: input.to,
    revision: input.to === 'rework' ? task.revision + 1 : task.revision,
    reviewReason: input.reason?.trim() || null,
    updatedAt: input.at,
  }
}

export function isTerminalTaskStatus(status: CompanyTaskStatus): boolean {
  return status === 'done' || status === 'cancelled'
}
