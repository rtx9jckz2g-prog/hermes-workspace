import { join } from 'node:path'
import { getStateDir } from './workspace-state-dir'

export type CompanyBoardPaths = {
  root: string
  eventSpool: string
  workerIntentSpool: string
  localIntentKey: string
  eventHistory: string
  sequenceState: string
  hostControl: string
  taskStore: string
}

export function getCompanyBoardPaths(
  workspaceStateDir = getStateDir(),
): CompanyBoardPaths {
  const root = join(workspaceStateDir, 'company-board')
  return {
    root,
    eventSpool: join(root, 'spool'),
    workerIntentSpool: join(root, 'worker-intents'),
    localIntentKey: join(root, 'local-intent.key'),
    eventHistory: join(root, 'events.jsonl'),
    sequenceState: join(root, 'event-sequence.json'),
    hostControl: join(root, 'host-control.json'),
    taskStore: join(root, 'tasks.json'),
  }
}
