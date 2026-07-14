import { describe, expect, it } from 'vitest'
import { signCompanyEvent } from './company-event-spool'
import {
  InvalidCompanyTaskProjectionError,
  projectCompanyTasks,
} from './company-task-projector'
import type {
  CompanyEventEnvelopeV1,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'

function event(
  sequence: number,
  draft: Pick<
    UnsignedCompanyEventV1,
    'eventType' | 'taskId' | 'payload'
  >,
): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    eventId: `mac-studio:1:${sequence}`,
    companyId: 'minisoft-ai',
    sequence,
    hostEpoch: 1,
    actorId: sequence === 1 ? 'mini' : 'builder-mini',
    teamId: 'mini',
    nodeId: 'mini',
    taskId: draft.taskId,
    runId: 'run-1',
    occurredAt: `2026-07-14T00:00:0${sequence}.000Z`,
    eventType: draft.eventType,
    payload: draft.payload,
  } as UnsignedCompanyEventV1)
}

const created = event(1, {
  eventType: 'task.created',
  taskId: 'task-1',
  payload: {
    level: 'worker',
    parentTaskId: null,
    source: 'recurring',
    title: 'Projection safety',
  },
})

describe('projectCompanyTasks transition safety', () => {
  it('rejects a transition that bypasses the review workflow', () => {
    const bypass = event(2, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: {
        from: 'queued',
        to: 'approved',
        revision: 0,
        reason: null,
      },
    })

    expect(() => projectCompanyTasks([created, bypass])).toThrow(
      InvalidCompanyTaskProjectionError,
    )
    expect(() => projectCompanyTasks([created, bypass])).toThrow(
      'Invalid task transition: queued -> approved',
    )
  })

  it('accepts the canonical developer start transition', () => {
    const claimed = event(2, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: {
        from: 'queued',
        to: 'claimed',
        revision: 0,
        reason: null,
      },
    })

    expect(projectCompanyTasks([created, claimed])).toMatchObject([
      { id: 'task-1', status: 'claimed' },
    ])
  })

  it('rejects missing and unknown task references', () => {
    const missingTaskId = event(1, {
      eventType: 'task.assigned',
      taskId: null,
      payload: { workerId: 'builder-mini', executionNodeId: 'mini' },
    })
    const unknownTask = event(1, {
      eventType: 'task.assigned',
      taskId: 'missing-task',
      payload: { workerId: 'builder-mini', executionNodeId: 'mini' },
    })

    expect(() => projectCompanyTasks([missingTaskId])).toThrow(
      'task.assigned requires taskId',
    )
    expect(() => projectCompanyTasks([unknownTask])).toThrow(
      'Task missing-task does not exist',
    )
  })

  it('rejects non-increasing sequences and duplicate task creation', () => {
    const duplicate = event(2, {
      eventType: 'task.created',
      taskId: 'task-1',
      payload: {
        level: 'worker',
        parentTaskId: null,
        source: 'recurring',
        title: 'Duplicate projection',
      },
    })

    expect(() => projectCompanyTasks([created, created])).toThrow(
      'Event sequence must be strictly increasing',
    )
    expect(() => projectCompanyTasks([created, duplicate])).toThrow(
      'Task task-1 was created more than once',
    )
  })

  it('rejects a transition whose claimed source status is stale', () => {
    const stale = event(2, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: {
        from: 'claimed',
        to: 'planning',
        revision: 0,
        reason: null,
      },
    })

    expect(() => projectCompanyTasks([created, stale])).toThrow(
      'transition expected claimed; found queued',
    )
  })
})
