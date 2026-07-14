import { join } from 'node:path'
import { getStateDir } from './workspace-state-dir'

export type CompanyBoardPaths = {
  root: string
  eventSpool: string
  workerIntentSpool: string
  workerIntentKeys: string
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
    workerIntentKeys: join(root, 'worker-intent-keys'),
    eventHistory: join(root, 'events.jsonl'),
    sequenceState: join(root, 'event-sequence.json'),
    hostControl: join(root, 'host-control.json'),
    taskStore: join(root, 'tasks.json'),
  }
}
