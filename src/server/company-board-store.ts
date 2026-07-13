import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { getCompanyBoardPaths } from './company-board-paths'
import { validateCompanyEvent } from './company-event-spool'
import type {
  CompanyEventEnvelopeV1,
  CompanyTask,
  CompanyTaskLevel,
  CompanyTaskStatus,
} from '../lib/company-board-types'

const TASK_LEVELS = new Set<CompanyTaskLevel>(['company', 'team', 'worker'])
const TASK_STATUSES = new Set<CompanyTaskStatus>([
  'queued',
  'claimed',
  'planning',
  'working',
  'blocked',
  'review_requested',
  'pm_review',
  'rework',
  'mini_review',
  'approved',
  'done',
  'failed',
  'cancelled',
])
const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/

export class InvalidCompanyBoardStoreError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateTask(input: unknown): CompanyTask {
  if (!isRecord(input))
    throw new InvalidCompanyBoardStoreError('Company task must be an object')
  const requiredIds = [
    input.id,
    input.rootTaskId,
    input.createdBy,
    input.originNodeId,
    input.homeNodeId,
    input.executionNodeId,
  ]
  if (
    requiredIds.some(
      (value) => typeof value !== 'string' || !IDENTIFIER.test(value),
    ) ||
    (input.parentTaskId !== null &&
      (typeof input.parentTaskId !== 'string' ||
        !IDENTIFIER.test(input.parentTaskId))) ||
    !TASK_LEVELS.has(input.level as CompanyTaskLevel) ||
    !TASK_STATUSES.has(input.status as CompanyTaskStatus) ||
    typeof input.title !== 'string' ||
    input.title.length < 1 ||
    input.title.length > 160 ||
    typeof input.description !== 'string' ||
    input.description.length > 4_000 ||
    !Array.isArray(input.acceptanceCriteria) ||
    input.acceptanceCriteria.length > 50 ||
    !Number.isSafeInteger(input.revision) ||
    (input.revision as number) < 0 ||
    typeof input.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(input.createdAt)) ||
    typeof input.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(input.updatedAt))
  ) {
    throw new InvalidCompanyBoardStoreError('Invalid Company task snapshot')
  }
  return input as CompanyTask
}

export function readCompanyTasks(
  workspaceStateDir: string,
): Array<CompanyTask> {
  const path = getCompanyBoardPaths(workspaceStateDir).taskStore
  if (!existsSync(path)) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new InvalidCompanyBoardStoreError(
      `Unable to read Company task store: ${String(error)}`,
    )
  }
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== 1 ||
    !Array.isArray(parsed.tasks)
  ) {
    throw new InvalidCompanyBoardStoreError('Invalid Company task store header')
  }
  const tasks = parsed.tasks.map(validateTask)
  if (new Set(tasks.map((task) => task.id)).size !== tasks.length) {
    throw new InvalidCompanyBoardStoreError('Duplicate Company task IDs')
  }
  return tasks
}

export function writeCompanyTasks(
  workspaceStateDir: string,
  input: Array<CompanyTask>,
): void {
  const tasks = input.map(validateTask)
  if (new Set(tasks.map((task) => task.id)).size !== tasks.length) {
    throw new InvalidCompanyBoardStoreError('Duplicate Company task IDs')
  }
  const paths = getCompanyBoardPaths(workspaceStateDir)
  const lockPath = `${paths.taskStore}.lock`
  mkdirSync(paths.root, { recursive: true, mode: 0o700 })
  try {
    mkdirSync(lockPath, { mode: 0o700 })
  } catch {
    throw new InvalidCompanyBoardStoreError('Company task store is busy')
  }
  const temporary = `${paths.taskStore}.${randomUUID()}.tmp`
  try {
    writeFileSync(
      temporary,
      `${JSON.stringify({ schemaVersion: 1, tasks }, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx', mode: 0o600 },
    )
    chmodSync(temporary, 0o600)
    renameSync(temporary, paths.taskStore)
    chmodSync(paths.taskStore, 0o600)
  } finally {
    rmSync(temporary, { force: true })
    rmSync(lockPath, { recursive: true, force: true })
  }
}

export function readAllCompanyEvents(
  workspaceStateDir: string,
): Array<CompanyEventEnvelopeV1> {
  const path = getCompanyBoardPaths(workspaceStateDir).eventHistory
  if (!existsSync(path)) return []
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
  const events = lines.map((line, index) => {
    try {
      return validateCompanyEvent(JSON.parse(line))
    } catch (error) {
      throw new InvalidCompanyBoardStoreError(
        `Invalid Company event history line ${index + 1}: ${String(error)}`,
      )
    }
  })
  for (let index = 1; index < events.length; index += 1) {
    if (events[index].sequence <= events[index - 1].sequence) {
      throw new InvalidCompanyBoardStoreError(
        'Company event history sequence is not strictly increasing',
      )
    }
  }
  return events
}

export function readCompanyEvents(
  workspaceStateDir: string,
  limit = 100,
): Array<CompanyEventEnvelopeV1> {
  return readAllCompanyEvents(workspaceStateDir).slice(
    -Math.max(1, Math.min(500, limit)),
  )
}
