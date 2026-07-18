import {
  DEFAULT_COMPANY_WORKERS,
  InvalidTaskTransitionError,
  assertCompanyTaskStatusTransition,
  transitionCompanyTask,
} from '../lib/company-board-state'
import {
  loadBundledPmOnboardingCertifications,
} from './company-pm-onboarding-certification-evidence'
import type {
  CompanyEventEnvelopeV1,
  CompanyTask,
  CompanyTaskStatus,
} from '../lib/company-board-types'

export class InvalidCompanyTaskProjectionError extends Error {}

function requireTask(
  tasks: Map<string, CompanyTask>,
  event: CompanyEventEnvelopeV1,
): CompanyTask {
  if (!event.taskId) {
    throw new InvalidCompanyTaskProjectionError(
      `${event.eventType} requires taskId`,
    )
  }
  const task = tasks.get(event.taskId)
  if (!task) {
    throw new InvalidCompanyTaskProjectionError(
      `Task ${event.taskId} does not exist before ${event.eventType}`,
    )
  }
  return task
}

function applyReviewTransition(
  task: CompanyTask,
  next: CompanyTaskStatus,
  event: Extract<
    CompanyEventEnvelopeV1,
    {
      eventType: 'review.requested' | 'review.rejected' | 'review.approved'
    }
  >,
  reason: string | null = null,
): CompanyTask {
  const worker = DEFAULT_COMPANY_WORKERS.find(
    (candidate) => candidate.id === event.actorId,
  )
  if (
    !worker ||
    worker.teamId !== event.teamId ||
    worker.executionNodeId !== event.nodeId
  ) {
    throw new InvalidCompanyTaskProjectionError(
      'Review actor identity, team, or execution node is not authorized',
    )
  }
  try {
    const updated = transitionCompanyTask(task, {
      to: next,
      actor: {
        workerId: worker.id,
        role: worker.role,
        teamId: worker.teamId,
      },
      at: event.occurredAt,
      reason,
    })
    if (updated.revision !== event.payload.revision) {
      throw new InvalidCompanyTaskProjectionError(
        `Task ${task.id} review revision expected ${updated.revision}; found ${event.payload.revision}`,
      )
    }
    return updated
  } catch (error) {
    if (error instanceof InvalidTaskTransitionError) {
      throw new InvalidCompanyTaskProjectionError(error.message)
    }
    throw error
  }
}

export function projectCompanyTasks(
  events: Array<CompanyEventEnvelopeV1>,
): Array<CompanyTask> {
  const tasks = new Map<string, CompanyTask>()
  let previousSequence = -1

  for (const event of events) {
    if (event.sequence <= previousSequence) {
      throw new InvalidCompanyTaskProjectionError(
        'Event sequence must be strictly increasing',
      )
    }
    previousSequence = event.sequence

    switch (event.eventType) {
      case 'task.created': {
        if (!event.taskId) {
          throw new InvalidCompanyTaskProjectionError(
            'task.created requires taskId',
          )
        }
        if (tasks.has(event.taskId)) {
          throw new InvalidCompanyTaskProjectionError(
            `Task ${event.taskId} was created more than once`,
          )
        }
        const payload = event.payload
        tasks.set(event.taskId, {
          id: event.taskId,
          rootTaskId: payload.parentTaskId ?? event.taskId,
          parentTaskId: payload.parentTaskId,
          level: payload.level,
          source: payload.source,
          title: payload.title,
          description: '',
          teamId: event.teamId,
          assignedWorkerId: null,
          createdBy: event.actorId,
          originNodeId: event.nodeId,
          homeNodeId: event.nodeId,
          executionNodeId: event.nodeId,
          runtime: null,
          model: null,
          provider: null,
          acceptanceCriteria: [],
          status: 'queued',
          revision: 0,
          reviewReason: null,
          createdAt: event.occurredAt,
          updatedAt: event.occurredAt,
        })
        break
      }
      case 'task.assigned': {
        const task = requireTask(tasks, event)
        tasks.set(task.id, {
          ...task,
          assignedWorkerId: event.payload.workerId,
          executionNodeId: event.payload.executionNodeId,
          updatedAt: event.occurredAt,
        })
        break
      }
      case 'task.transitioned': {
        const task = requireTask(tasks, event)
        if (
          event.payload.to === 'pm_review' ||
          event.payload.to === 'mini_review' ||
          event.payload.to === 'approved' ||
          event.payload.from === 'pm_review' ||
          event.payload.from === 'mini_review'
        ) {
          throw new InvalidCompanyTaskProjectionError(
            'Dedicated review events are required for review workflow transitions',
          )
        }
        if (task.status !== event.payload.from) {
          throw new InvalidCompanyTaskProjectionError(
            `Task ${task.id} transition expected ${event.payload.from}; found ${task.status}`,
          )
        }
        try {
          assertCompanyTaskStatusTransition(
            task.status,
            event.payload.to,
            event.payload.reason,
          )
        } catch (error) {
          if (error instanceof InvalidTaskTransitionError) {
            throw new InvalidCompanyTaskProjectionError(error.message)
          }
          throw error
        }
        tasks.set(task.id, {
          ...task,
          status: event.payload.to,
          revision: event.payload.revision,
          reviewReason: event.payload.reason,
          updatedAt: event.occurredAt,
        })
        break
      }
      case 'review.requested': {
        const task = requireTask(tasks, event)
        const next = event.payload.stage === 'pm' ? 'pm_review' : 'mini_review'
        tasks.set(task.id, applyReviewTransition(task, next, event))
        break
      }
      case 'review.rejected': {
        const task = requireTask(tasks, event)
        tasks.set(
          task.id,
          applyReviewTransition(task, 'rework', event, event.payload.reason),
        )
        break
      }
      case 'review.approved': {
        const task = requireTask(tasks, event)
        const next = event.payload.stage === 'pm' ? 'mini_review' : 'approved'
        tasks.set(task.id, applyReviewTransition(task, next, event))
        break
      }
      case 'task.dispatch_reassigned': {
        const task = requireTask(tasks, event)
        const worker = DEFAULT_COMPANY_WORKERS.find(
          (candidate) => candidate.id === event.payload.workerId,
        )
        const certifiedAt =
          loadBundledPmOnboardingCertifications().get(event.payload.workerId) ??
          worker?.onboardingCertifiedAt ??
          null
        if (
          event.actorId !== 'mini' ||
          event.teamId !== 'mini' ||
          event.nodeId !== 'mini' ||
          !worker ||
          worker.executionNodeId !== event.payload.nodeId ||
          certifiedAt === null ||
          ![
            'queued',
            'claimed',
            'planning',
            'working',
            'blocked',
            'rework',
          ].includes(task.status)
        ) {
          throw new InvalidCompanyTaskProjectionError(
            'Dispatch reassignment is not authorized for task or worker',
          )
        }
        tasks.set(task.id, {
          ...task,
          assignedWorkerId: worker.id,
          executionNodeId: event.payload.nodeId,
          updatedAt: event.occurredAt,
        })
        break
      }
      case 'handoff.created': {
        const task = requireTask(tasks, event)
        tasks.set(task.id, {
          ...task,
          executionNodeId: event.payload.toNodeId,
          updatedAt: event.occurredAt,
        })
        break
      }
      default:
        break
    }
  }

  return [...tasks.values()].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      left.id.localeCompare(right.id),
  )
}
