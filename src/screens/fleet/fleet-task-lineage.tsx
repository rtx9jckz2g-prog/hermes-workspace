import type { CompanyBoardState, CompanyEventEnvelopeV1 } from '@/lib/company-board-types'

type Props = { board: CompanyBoardState; boardLive: boolean }

function reviewEvidence(board: CompanyBoardState, taskId: string): string {
  const reviews = board.recentEvents.filter(
    (event): event is Extract<CompanyEventEnvelopeV1, { eventType: 'review.requested' | 'review.rejected' | 'review.approved' }> =>
      event.taskId === taskId && event.eventType.startsWith('review.'),
  )
  if (reviews.length === 0) return 'Reviewer not reported'
  const reviewer = reviews[reviews.length - 1]
  return `${reviewer.eventType.replace('review.', '')} by ${reviewer.actorId} · revision ${reviewer.payload.revision}`
}

export function FleetTaskLineage({ board, boardLive }: Props) {
  const lineageTasks = board.tasks.filter(
    (task) =>
      task.originNodeId !== task.executionNodeId ||
      task.homeNodeId !== task.executionNodeId,
  )
  return (
    <section aria-labelledby="fleet-task-lineage-title" className="mt-2 rounded-xl border border-white/10 bg-[#192b36] p-3 text-xs">
      <h2 id="fleet-task-lineage-title" className="font-semibold text-[#f8ebc9]">Fleet task lineage</h2>
      {!boardLive ? (
        <p className="mt-2 text-amber-100">Canonical Board tasks are unavailable or stale. Lineage is hidden.</p>
      ) : lineageTasks.length === 0 ? (
        <p className="mt-2 text-slate-300">No cross-team or cross-host canonical Board tasks reported.</p>
      ) : (
        <ul className="mt-2 grid gap-2 lg:grid-cols-2">
          {lineageTasks.map((task) => {
            return (
              <li key={task.id} className="min-w-0 rounded-lg border border-white/10 bg-[#132634] p-3">
                <h3 className="break-words font-semibold text-white">{task.id} · {task.title}</h3>
                <dl className="mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-1">
                  <dt className="text-slate-400">Nodes</dt><dd className="break-words">origin {task.originNodeId} · home {task.homeNodeId} · execution {task.executionNodeId}</dd>
                  <dt className="text-slate-400">Assignee</dt><dd>{task.assignedWorkerId ?? 'Unassigned'}</dd>
                  <dt className="text-slate-400">Task runtime</dt><dd className="break-words">{task.runtime ?? 'Not reported'} · {task.model ?? 'model not reported'} · {task.provider ?? 'provider not reported'}</dd>
                  <dt className="text-slate-400">State</dt><dd>{task.status} · revision {task.revision}</dd>
                  <dt className="text-slate-400">Review</dt><dd>{reviewEvidence(board, task.id)}</dd>
                </dl>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
