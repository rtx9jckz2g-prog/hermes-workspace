import { getCompanyBoardPaths } from './company-board-paths'
import {
  readAllCompanyEvents,
  readCompanyTasks,
  writeCompanyTasks,
} from './company-board-store'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import { projectCompanyTasks } from './company-task-projector'
import { CompanyWorkerIntentSpool } from './company-worker-event-intent'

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
    this.intents = new CompanyWorkerIntentSpool(this.paths.workerIntentSpool)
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
      () => {
        const tasks = projectCompanyTasks(
          readAllCompanyEvents(this.workspaceStateDir),
        )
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
