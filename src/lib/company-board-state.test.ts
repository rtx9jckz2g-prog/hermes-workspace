import { describe, expect, it } from 'vitest'
import {
  COMPANY_TEAMS,
  DEFAULT_COMPANY_WORKERS,
  InvalidTaskTransitionError,
  assertCompanyTaskStatusTransition,
  transitionCompanyTask,
} from './company-board-state'
import type { CompanyReviewActor, CompanyTask } from './company-board-types'

const now = '2026-07-11T01:00:00.000Z'
const macPm: CompanyReviewActor = {
  workerId: 'mac-pm',
  role: 'pm',
  teamId: 'mac-studio',
}
const mini: CompanyReviewActor = {
  workerId: 'mini',
  role: 'senior-pm',
  teamId: 'mini',
}

function task(status: CompanyTask['status']): CompanyTask {
  return {
    id: 'worker-1',
    rootTaskId: 'company-1',
    parentTaskId: 'team-1',
    level: 'worker',
    source: 'dashboard',
    title: 'Build the company event reducer',
    description: 'Bounded worker task',
    teamId: 'mac-studio',
    assignedWorkerId: 'codex-mac',
    createdBy: 'mac-pm',
    originNodeId: 'mini',
    homeNodeId: 'mac-studio',
    executionNodeId: 'mac-studio',
    runtime: 'Codex CLI',
    model: 'gpt-5.6-sol',
    provider: 'openai-codex',
    acceptanceCriteria: ['Tests pass', 'No secrets'],
    status,
    revision: 0,
    reviewReason: null,
    createdAt: now,
    updatedAt: now,
  }
}

describe('company registry', () => {
  it('has one PM and stable room ownership for all three teams', () => {
    expect(COMPANY_TEAMS.map((team) => team.id)).toEqual([
      'mini',
      'mac-studio',
      'ice',
    ])
    for (const team of COMPANY_TEAMS) {
      const pm = DEFAULT_COMPANY_WORKERS.find(
        (worker) => worker.id === team.pmWorkerId,
      )
      expect(pm?.teamId).toBe(team.id)
      expect(['pm', 'senior-pm']).toContain(pm?.role)
    }
  })

  it('records Ice page operations as a recurring team responsibility', () => {
    const ice = COMPANY_TEAMS.find((team) => team.id === 'ice')
    const pageOps = DEFAULT_COMPANY_WORKERS.find(
      (worker) => worker.id === 'ice-page-ops',
    )
    expect(ice?.responsibilities).toContain('AI Creator page operations')
    expect(pageOps?.managerWorkerId).toBe('ice')
  })
})

describe('company review state machine', () => {
  it('supports developer to PM to Mini approval flow', () => {
    const requested = transitionCompanyTask(task('working'), {
      to: 'review_requested',
      actor: {
        workerId: 'codex-mac',
        role: 'developer',
        teamId: 'mac-studio',
      },
      at: now,
    })
    const pmReview = transitionCompanyTask(requested, {
      to: 'pm_review',
      actor: macPm,
      at: now,
    })
    const miniReview = transitionCompanyTask(pmReview, {
      to: 'mini_review',
      actor: macPm,
      at: now,
    })
    const approved = transitionCompanyTask(miniReview, {
      to: 'approved',
      actor: mini,
      at: now,
    })
    expect(approved.status).toBe('approved')
  })

  it('requires a reason and increments revision on PM rework', () => {
    expect(() =>
      transitionCompanyTask(task('pm_review'), {
        to: 'rework',
        actor: macPm,
        at: now,
      }),
    ).toThrow('requires a review reason')

    const revised = transitionCompanyTask(task('pm_review'), {
      to: 'rework',
      actor: macPm,
      at: now,
      reason: 'Acceptance test is missing',
    })
    expect(revised.revision).toBe(1)
    expect(revised.reviewReason).toBe('Acceptance test is missing')
  })

  it('rejects cross-team PM review and non-Senior Mini approval', () => {
    expect(() =>
      transitionCompanyTask(task('pm_review'), {
        to: 'mini_review',
        actor: { ...macPm, teamId: 'ice' },
        at: now,
      }),
    ).toThrow(InvalidTaskTransitionError)

    expect(() =>
      transitionCompanyTask(task('mini_review'), {
        to: 'approved',
        actor: macPm,
        at: now,
      }),
    ).toThrow('Only the Senior PM')
  })

  it('rejects invalid skips such as working directly to done', () => {
    expect(() =>
      transitionCompanyTask(task('working'), {
        to: 'done',
        actor: mini,
        at: now,
      }),
    ).toThrow('working -> done')
  })

  it('rejects unknown transition status values before graph lookup', () => {
    expect(() =>
      assertCompanyTaskStatusTransition('unknown' as never, 'working'),
    ).toThrow('Invalid task transition status')
  })

  it('requires PM authority to enter and decide PM review', () => {
    expect(() =>
      transitionCompanyTask(task('review_requested'), {
        to: 'pm_review',
        actor: {
          workerId: 'codex-mac',
          role: 'developer',
          teamId: 'mac-studio',
        },
        at: now,
      }),
    ).toThrow('PM review requires a PM actor')

    expect(() =>
      transitionCompanyTask(task('pm_review'), {
        to: 'mini_review',
        actor: mini,
        at: now,
      }),
    ).toThrow('Only the owning team PM')
  })
})
