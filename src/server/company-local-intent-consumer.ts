import { DEFAULT_COMPANY_WORKERS } from '../lib/company-board-state'
import { getCompanyBoardPaths } from './company-board-paths'
import {
  readCompanyTasks,
  writeCompanyTasks,
} from './company-board-store'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'

import {
  CompanyWorkerIntentSpool,
  getCompanyWorkerIntentKeyPath,
  readCompanyWorkerIntentKey,
} from './company-worker-event-intent'

export type LocalIntentDrainResult = {
  ingested: number
  pending: number
  tasks: number
}

export class CompanyLocalIntentConsumer {
  private readonly paths
  private readonly intents: CompanyWorkerIntentSpool
  private readonly host: CompanyHostControlStore
  private readonly writer: CompanyEventWriter

  constructor(
    private readonly workspaceStateDir: string,
    hostEpoch: number,
  ) {
    this.paths = getCompanyBoardPaths(workspaceStateDir)
    const keys = new Map<string, Buffer>()
    this.intents = new CompanyWorkerIntentSpool(
      this.paths.workerIntentSpool,
      (workerId) => {
        if (!DEFAULT_COMPANY_WORKERS.some((worker) => worker.id === workerId)) {
          return undefined
        }
        const cached = keys.get(workerId)
        if (cached) return cached
        const key = readCompanyWorkerIntentKey(
          getCompanyWorkerIntentKeyPath(this.paths.workerIntentKeys, workerId),
        )
        keys.set(workerId, key)
        return key
      },
    )
    this.host = new CompanyHostControlStore(this.paths.hostControl)
    this.writer = new CompanyEventWriter(
      workspaceStateDir,
      this.host,
      'mini',
      hostEpoch,
    )
  }

  drain(nowMs = Date.now()): LocalIntentDrainResult {
    const events = this.writer.ingestPendingWorkerIntents(
      this.intents,
      (_events, tasks) => {
        writeCompanyTasks(this.workspaceStateDir, tasks)
      },
      nowMs,
    )
    return {
      ingested: events.length,
      pending: this.intents.pending().length,
      tasks: readCompanyTasks(this.workspaceStateDir).length,
    }
  }
}
