import {
  InvalidTaskTransitionError,
  assertCompanyTaskStatusTransition,
} from '../lib/company-board-state'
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

function updateStatus(
  task: CompanyTask,
  expected: CompanyTaskStatus,
  next: CompanyTaskStatus,
  event: CompanyEventEnvelopeV1,
  reason: string | null = null,
): CompanyTask {
  if (task.status !== expected) {
    throw new InvalidCompanyTaskProjectionError(
      `Task ${task.id} expected ${expected} before ${event.eventType}; found ${task.status}`,
    )
  }
  return {
    ...task,
    status: next,
    reviewReason: reason,
    updatedAt: event.occurredAt,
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
        const expected = event.payload.stage === 'pm' ? 'review_requested' : 'mini_review'
        tasks.set(task.id, updateStatus(task, expected, next, event))
        break
      }
      case 'review.rejected': {
        const task = requireTask(tasks, event)
        const expected = event.payload.stage === 'pm' ? 'pm_review' : 'mini_review'
        const updated = updateStatus(
          task,
          expected,
          'rework',
          event,
          event.payload.reason,
        )
        tasks.set(task.id, { ...updated, revision: event.payload.revision })
        break
      }
      case 'review.approved': {
        const task = requireTask(tasks, event)
        const expected = event.payload.stage === 'pm' ? 'pm_review' : 'mini_review'
        const next = event.payload.stage === 'pm' ? 'mini_review' : 'approved'
        const updated = updateStatus(task, expected, next, event)
        tasks.set(task.id, { ...updated, revision: event.payload.revision })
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
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  )
}
