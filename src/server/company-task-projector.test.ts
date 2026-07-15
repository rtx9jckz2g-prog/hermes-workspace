import { describe, expect, it } from 'vitest'
import { signCompanyEvent } from './company-event-spool'
import {
  InvalidCompanyTaskProjectionError,
  projectCompanyTasks,
} from './company-task-projector'
import type {
  CompanyEventEnvelopeV1,
  CompanyTaskStatus,
  UnsignedCompanyEventV1,
} from '../lib/company-board-types'

function event(
  sequence: number,
  draft: Pick<UnsignedCompanyEventV1, 'eventType' | 'taskId' | 'payload'>,
  actorId = sequence === 1 ? 'mini' : 'builder-mini',
): CompanyEventEnvelopeV1 {
  return signCompanyEvent({
    schemaVersion: 1,
    eventId: `mac-studio:1:${sequence}`,
    companyId: 'minisoft-ai',
    sequence,
    hostEpoch: 1,
    actorId,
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
  const reviewRequestedHistory = () => [
    created,
    event(2, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: { from: 'queued', to: 'claimed', revision: 0, reason: null },
    }),
    event(3, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: { from: 'claimed', to: 'planning', revision: 0, reason: null },
    }),
    event(4, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: { from: 'planning', to: 'working', revision: 0, reason: null },
    }),
    event(5, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: {
        from: 'working',
        to: 'review_requested',
        revision: 0,
        reason: null,
      },
    }),
  ]

  const pmReviewHistory = () => [
    ...reviewRequestedHistory(),
    event(
      6,
      {
        eventType: 'review.requested',
        taskId: 'task-1',
        payload: { stage: 'pm', revision: 0 },
      },
      'mini',
    ),
  ]

  const miniReviewHistory = () => [
    ...pmReviewHistory(),
    event(
      7,
      {
        eventType: 'review.approved',
        taskId: 'task-1',
        payload: { stage: 'pm', revision: 0 },
      },
      'mini',
    ),
  ]

  const approvedHistory = () => [
    ...miniReviewHistory(),
    event(
      8,
      {
        eventType: 'review.approved',
        taskId: 'task-1',
        payload: { stage: 'mini', revision: 0 },
      },
      'mini',
    ),
  ]

  it('rejects a developer actor requesting PM review', () => {
    const unauthorized = event(6, {
      eventType: 'review.requested',
      taskId: 'task-1',
      payload: { stage: 'pm', revision: 0 },
    })

    expect(() =>
      projectCompanyTasks([...reviewRequestedHistory(), unauthorized]),
    ).toThrow(/PM|authority|actor/i)
  })

  it('rejects a Mini review request that self-transitions mini_review', () => {
    const pmRequested = event(
      6,
      {
        eventType: 'review.requested',
        taskId: 'task-1',
        payload: { stage: 'pm', revision: 0 },
      },
      'mini',
    )
    const pmApproved = event(
      7,
      {
        eventType: 'review.approved',
        taskId: 'task-1',
        payload: { stage: 'pm', revision: 0 },
      },
      'mini',
    )
    const invalidMiniRequest = event(
      8,
      {
        eventType: 'review.requested',
        taskId: 'task-1',
        payload: { stage: 'mini', revision: 0 },
      },
      'mini',
    )

    expect(() =>
      projectCompanyTasks([
        ...reviewRequestedHistory(),
        pmRequested,
        pmApproved,
        invalidMiniRequest,
      ]),
    ).toThrow('Invalid task transition: mini_review -> mini_review')
  })

  const protectedTransitionEdges: Array<{
    history: () => Array<CompanyEventEnvelopeV1>
    from: CompanyTaskStatus
    to: CompanyTaskStatus
    reason: string | null
  }> = [
    {
      history: reviewRequestedHistory,
      from: 'review_requested',
      to: 'pm_review',
      reason: null,
    },
    {
      history: pmReviewHistory,
      from: 'pm_review',
      to: 'rework',
      reason: 'Needs revision',
    },
    {
      history: pmReviewHistory,
      from: 'pm_review',
      to: 'mini_review',
      reason: null,
    },
    {
      history: miniReviewHistory,
      from: 'mini_review',
      to: 'rework',
      reason: 'Needs final revision',
    },
    {
      history: miniReviewHistory,
      from: 'mini_review',
      to: 'approved',
      reason: null,
    },
  ]

  it.each(protectedTransitionEdges)(
    'rejects developer task.transitioned for $from -> $to',
    ({ history, from, to, reason }) => {
      const events = history()
      const bypass = event(
        events.length + 1,
        {
          eventType: 'task.transitioned',
          taskId: 'task-1',
          payload: { from, to, revision: 0, reason },
        },
        'builder-mini',
      )

      expect(() => projectCompanyTasks([...events, bypass])).toThrow(
        InvalidCompanyTaskProjectionError,
      )
      expect(() => projectCompanyTasks([...events, bypass])).toThrow(
        'Dedicated review events are required',
      )
    },
  )

  it('allows generic working -> review_requested and approved -> done transitions', () => {
    expect(projectCompanyTasks(reviewRequestedHistory())).toMatchObject([
      { id: 'task-1', status: 'review_requested' },
    ])

    const done = event(9, {
      eventType: 'task.transitioned',
      taskId: 'task-1',
      payload: { from: 'approved', to: 'done', revision: 0, reason: null },
    })

    expect(projectCompanyTasks([...approvedHistory(), done])).toMatchObject([
      { id: 'task-1', status: 'done' },
    ])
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
