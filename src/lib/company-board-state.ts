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
      'AI Creator page operations',
      'publishing approval',
    ],
  },
  {
    id: 'mac-studio',
    label: 'Mac Studio Team',
    roomLabel: 'Compute & Trading Floor',
    pmWorkerId: 'mac-pm',
    homeNodeId: 'mac-studio',
    responsibilities: [
      'compute-heavy execution',
      'stock trading and market analysis',
      'coding',
      'build and test',
      'local inference',
    ],
  },
  {
    id: 'ice',
    label: 'Ice Team',
    roomLabel: 'Windows Trading Ops',
    pmWorkerId: 'ice',
    homeNodeId: 'ice',
    responsibilities: [
      'stock trading and market monitoring',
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
    onboardingCertifiedAt: '2026-07-13T10:00:00.000Z',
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
  {
    id: 'builder-mini',
    label: 'Codex Builder',
    teamId: 'mini',
    role: 'developer',
    expertise: ['implementation', 'debugging', 'tests', 'integration'],
    capabilities: ['code', 'test', 'build', 'propose-patch'],
    runtime: 'Codex CLI',
    model: 'gpt-5.5',
    provider: 'openai-codex',
    homeNodeId: 'mini',
    executionNodeId: 'mini',
    managerWorkerId: 'mini',
    status: 'ready',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: '2026-07-12T02:17:00.000Z',
  },
  {
    id: 'reviewer-mini',
    label: 'Independent Reviewer',
    teamId: 'mini',
    role: 'reviewer',
    expertise: ['code review', 'security', 'regression', 'quality gates'],
    capabilities: ['review', 'request-rework', 'approve-team-review'],
    runtime: 'Hermes',
    model: 'gpt-5.6-terra',
    provider: 'openai-codex',
    homeNodeId: 'mini',
    executionNodeId: 'mini',
    managerWorkerId: 'mini',
    status: 'ready',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: '2026-07-12T02:17:00.000Z',
  },
  {
    id: 'qa-mini',
    label: 'QA',
    teamId: 'mini',
    role: 'qa',
    expertise: ['browser QA', 'API smoke', 'visual verification'],
    capabilities: ['verify', 'reproduce', 'capture-evidence'],
    runtime: 'Hermes',
    model: 'gpt-5.6-terra',
    provider: 'openai-codex',
    homeNodeId: 'mini',
    executionNodeId: 'mini',
    managerWorkerId: 'mini',
    status: 'ready',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: '2026-07-12T02:17:00.000Z',
  },
  {
    id: 'researcher-mini',
    label: 'Researcher',
    teamId: 'mini',
    role: 'researcher',
    expertise: ['source verification', 'architecture research', 'synthesis'],
    capabilities: ['research', 'compare-options', 'cite-evidence'],
    runtime: 'Hermes',
    model: 'gpt-5.6-terra',
    provider: 'openai-codex',
    homeNodeId: 'mini',
    executionNodeId: 'mini',
    managerWorkerId: 'mini',
    status: 'ready',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: '2026-07-12T02:17:00.000Z',
  },
  {
    id: 'km-mini',
    label: 'KM & Kanban Secretary',
    teamId: 'mini',
    role: 'ops',
    expertise: ['Kanban', 'Vault', 'task lineage', 'knowledge hygiene'],
    capabilities: ['curate', 'track-status', 'link-evidence'],
    runtime: 'Hermes',
    model: 'gpt-5.6-luna',
    provider: 'openai-codex',
    homeNodeId: 'mini',
    executionNodeId: 'mini',
    managerWorkerId: 'mini',
    status: 'ready',
    currentTaskId: null,
    lastSeen: null,
    onboardingCertifiedAt: '2026-07-12T02:17:00.000Z',
  },
]

export const ALLOWED_COMPANY_TASK_TRANSITIONS: Record<
  CompanyTaskStatus,
  ReadonlyArray<CompanyTaskStatus>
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

const COMPANY_TASK_STATUSES = new Set<CompanyTaskStatus>(
  Object.keys(ALLOWED_COMPANY_TASK_TRANSITIONS) as Array<CompanyTaskStatus>,
)

export function isCompanyTaskStatus(
  value: unknown,
): value is CompanyTaskStatus {
  return (
    typeof value === 'string' &&
    COMPANY_TASK_STATUSES.has(value as CompanyTaskStatus)
  )
}

export class InvalidTaskTransitionError extends Error {}

export function assertCompanyTaskStatusTransition(
  from: CompanyTaskStatus,
  to: CompanyTaskStatus,
  reason?: string | null,
): void {
  if (!isCompanyTaskStatus(from) || !isCompanyTaskStatus(to)) {
    throw new InvalidTaskTransitionError(
      `Invalid task transition status: ${String(from)} -> ${String(to)}`,
    )
  }
  if (!ALLOWED_COMPANY_TASK_TRANSITIONS[from].includes(to)) {
    throw new InvalidTaskTransitionError(
      `Invalid task transition: ${from} -> ${to}`,
    )
  }
  if (requiresReason(to) && !reason?.trim()) {
    throw new InvalidTaskTransitionError(
      `${to} transition requires a review reason`,
    )
  }
}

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
  const owningTeam = COMPANY_TEAMS.find((team) => team.id === task.teamId)
  const actorIsOwningPm =
    owningTeam?.pmWorkerId === actor.workerId &&
    actor.teamId === task.teamId &&
    ['pm', 'senior-pm'].includes(actor.role)
  if (target === 'pm_review' && !actorIsOwningPm) {
    throw new InvalidTaskTransitionError(
      'PM review requires the owning team PM actor',
    )
  }
  if (task.status === 'pm_review' && !actorIsOwningPm) {
    throw new InvalidTaskTransitionError(
      'Only the owning team PM may decide PM review',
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
  assertCompanyTaskStatusTransition(task.status, input.to, input.reason)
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
