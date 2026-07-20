import { createHmac, timingSafeEqual } from 'node:crypto'

import { canonicalJson } from './company-event-spool'
import {
  AUDITED_ADAPTER_ID,
  AUDITED_CAPABILITY_REGISTRY_DIGEST,
  AUDITED_CAPABILITY_REGISTRY_VERSION,
} from './company-private-operation-production-executor'
import type { JsonValue } from '../lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/
const MAX_OPERATIONS_PER_WINDOW = 100
const MAX_WALL_TIME_MS = 300_000

export const COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS = 'company-safe-readonly-task-v1' as const
export const COMPANY_PRODUCTION_SCHEDULER_LEADER = 'mini-stage4-scheduler' as const

export class CompanyProductionSchedulerActivationError extends Error {}

export type CompanyProductionSchedulerActivationV1 = {
  schemaVersion: 1
  activationId: string
  enabled: boolean
  capabilityId: typeof AUDITED_ADAPTER_ID
  capabilityRegistryVersion: typeof AUDITED_CAPABILITY_REGISTRY_VERSION
  capabilityRegistryDigest: string
  allowedTaskClasses: [typeof COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS]
  approvedBy: 'mini'
  approvedAt: string
  expiresAt: string
  maintenanceWindowStart: string
  maintenanceWindowEnd: string
  maxConcurrency: 1
  maxOperations: number
  maxWallTimeMs: number
  emergencyStopGeneration: number
  leaderId: typeof COMPANY_PRODUCTION_SCHEDULER_LEADER
  signature: string
}

export type CompanyProductionSchedulerRuntimeV1 = {
  schemaVersion: 1
  schedulerEnabled: boolean
  productionExecutionEnabled: boolean
  automaticFailoverEnabled: false
  killSwitchEnabled: boolean
  storageHealthy: boolean
  emergencyStopGeneration: number
  runningOperations: number
  completedOperations: number
  leader: {
    schemaVersion: 1
    leaderId: typeof COMPANY_PRODUCTION_SCHEDULER_LEADER
    epoch: number
    acquiredAt: string
    expiresAt: string
  } | null
}

export type CompanyProductionSchedulerCandidateV1 = {
  schemaVersion: 1
  taskClass: typeof COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS
  capabilityId: typeof AUDITED_ADAPTER_ID
  capabilityRegistryVersion: typeof AUDITED_CAPABILITY_REGISTRY_VERSION
  capabilityRegistryDigest: string
  estimatedWallTimeMs: number
}

export type CompanyProductionSchedulerPolicyAssessmentV1 =
  | {
      schemaVersion: 1
      eligible: false
      reason: string
      schedulerActionAllowed: false
      automaticFailoverAllowed: false
    }
  | {
      schemaVersion: 1
      eligible: true
      activationId: string
      leaderEpoch: number
      capabilityId: typeof AUDITED_ADAPTER_ID
      taskClass: typeof COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS
      schedulerActionAllowed: false
      automaticFailoverAllowed: false
    }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exact(value: Record<string, unknown>, keys: ReadonlyArray<string>): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function canonicalTime(value: unknown, name: string): number {
  if (typeof value !== 'string') throw new CompanyProductionSchedulerActivationError(`${name} must be a canonical timestamp`)
  const milliseconds = Date.parse(value)
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) {
    throw new CompanyProductionSchedulerActivationError(`${name} must be a canonical timestamp`)
  }
  return milliseconds
}

function positiveSafeInteger(value: unknown, name: string, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > maximum) {
    throw new CompanyProductionSchedulerActivationError(`${name} is invalid`)
  }
  return value as number
}

function activationPayload(activation: Omit<CompanyProductionSchedulerActivationV1, 'signature'>): JsonValue {
  return activation as unknown as JsonValue
}

export function createCompanyProductionSchedulerActivationSignature(
  activation: Omit<CompanyProductionSchedulerActivationV1, 'signature'>,
  authorityKey: Buffer,
): string {
  if (authorityKey.length < 32) throw new CompanyProductionSchedulerActivationError('Scheduler activation authority key is too short')
  return createHmac('sha256', authorityKey).update(canonicalJson(activationPayload(activation))).digest('hex')
}

export function validateCompanyProductionSchedulerActivation(
  input: unknown,
  authorityKey: Buffer,
): CompanyProductionSchedulerActivationV1 {
  if (!record(input) || !exact(input, [
    'schemaVersion', 'activationId', 'enabled', 'capabilityId', 'capabilityRegistryVersion',
    'capabilityRegistryDigest', 'allowedTaskClasses', 'approvedBy', 'approvedAt', 'expiresAt',
    'maintenanceWindowStart', 'maintenanceWindowEnd', 'maxConcurrency', 'maxOperations',
    'maxWallTimeMs', 'emergencyStopGeneration', 'leaderId', 'signature',
  ])) throw new CompanyProductionSchedulerActivationError('Scheduler activation schema is invalid')

  if (
    input.schemaVersion !== 1 ||
    typeof input.activationId !== 'string' || !IDENTIFIER.test(input.activationId) ||
    typeof input.enabled !== 'boolean' ||
    input.capabilityId !== AUDITED_ADAPTER_ID ||
    input.capabilityRegistryVersion !== AUDITED_CAPABILITY_REGISTRY_VERSION ||
    input.capabilityRegistryDigest !== AUDITED_CAPABILITY_REGISTRY_DIGEST ||
    !Array.isArray(input.allowedTaskClasses) || input.allowedTaskClasses.length !== 1 ||
    input.allowedTaskClasses[0] !== COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS ||
    input.approvedBy !== 'mini' || input.maxConcurrency !== 1 ||
    input.leaderId !== COMPANY_PRODUCTION_SCHEDULER_LEADER ||
    typeof input.signature !== 'string' || !SHA256.test(input.signature)
  ) throw new CompanyProductionSchedulerActivationError('Scheduler activation binding is invalid')

  const approvedAt = canonicalTime(input.approvedAt, 'approvedAt')
  const expiresAt = canonicalTime(input.expiresAt, 'expiresAt')
  const windowStart = canonicalTime(input.maintenanceWindowStart, 'maintenanceWindowStart')
  const windowEnd = canonicalTime(input.maintenanceWindowEnd, 'maintenanceWindowEnd')
  if (approvedAt > windowStart || windowStart >= windowEnd || expiresAt !== windowEnd) {
    throw new CompanyProductionSchedulerActivationError('Scheduler activation window is invalid')
  }
  positiveSafeInteger(input.maxOperations, 'maxOperations', MAX_OPERATIONS_PER_WINDOW)
  positiveSafeInteger(input.maxWallTimeMs, 'maxWallTimeMs', MAX_WALL_TIME_MS)
  positiveSafeInteger(input.emergencyStopGeneration, 'emergencyStopGeneration')

  if (authorityKey.length < 32) throw new CompanyProductionSchedulerActivationError('Scheduler activation authority key is too short')
  const { signature, ...payload } = input as unknown as CompanyProductionSchedulerActivationV1
  const expected = createCompanyProductionSchedulerActivationSignature(payload, authorityKey)
  if (!timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'))) {
    throw new CompanyProductionSchedulerActivationError('Scheduler activation signature is invalid')
  }
  return input as unknown as CompanyProductionSchedulerActivationV1
}

function deny(reason: string): CompanyProductionSchedulerPolicyAssessmentV1 {
  return { schemaVersion: 1, eligible: false, reason, schedulerActionAllowed: false, automaticFailoverAllowed: false }
}

export function assessCompanyProductionSchedulerPolicy(input: {
  activation: unknown
  authorityKey: Buffer
  runtime: unknown
  candidate: unknown
  now: string
}): CompanyProductionSchedulerPolicyAssessmentV1 {
  let activation: CompanyProductionSchedulerActivationV1
  try { activation = validateCompanyProductionSchedulerActivation(input.activation, input.authorityKey) }
  catch { return deny('activation-invalid') }

  let now: number
  try { now = canonicalTime(input.now, 'now') }
  catch { return deny('clock-invalid') }

  const start = Date.parse(activation.maintenanceWindowStart)
  const end = Date.parse(activation.maintenanceWindowEnd)
  if (!activation.enabled) return deny('activation-disabled')
  if (now < start || now >= end) return deny('outside-maintenance-window')

  if (!record(input.runtime) || !exact(input.runtime, [
    'schemaVersion', 'schedulerEnabled', 'productionExecutionEnabled', 'automaticFailoverEnabled',
    'killSwitchEnabled', 'storageHealthy', 'emergencyStopGeneration', 'runningOperations',
    'completedOperations', 'leader',
  ])) return deny('runtime-disabled-or-unsafe')
  const runtime = input.runtime
  if (
    runtime.schemaVersion !== 1 ||
    runtime.automaticFailoverEnabled !== false ||
    runtime.schedulerEnabled !== true || runtime.productionExecutionEnabled !== true ||
    runtime.killSwitchEnabled !== true || runtime.storageHealthy !== true
  ) return deny('runtime-disabled-or-unsafe')
  if (runtime.emergencyStopGeneration !== activation.emergencyStopGeneration) return deny('emergency-stop-generation-mismatch')
  if (!Number.isSafeInteger(runtime.runningOperations)) return deny('concurrency-exhausted')
  const runningOperations = runtime.runningOperations as number
  if (runningOperations < 0 || runningOperations >= activation.maxConcurrency) return deny('concurrency-exhausted')
  if (!Number.isSafeInteger(runtime.completedOperations)) return deny('operation-budget-exhausted')
  const completedOperations = runtime.completedOperations as number
  if (completedOperations < 0 || completedOperations >= activation.maxOperations) return deny('operation-budget-exhausted')

  const leader = runtime.leader
  if (!record(leader) || !exact(leader, ['schemaVersion', 'leaderId', 'epoch', 'acquiredAt', 'expiresAt']) || leader.schemaVersion !== 1 || leader.leaderId !== activation.leaderId || !Number.isSafeInteger(leader.epoch) || (leader.epoch as number) < 1) return deny('leader-invalid')
  let acquiredAt: number; let leaderExpiresAt: number
  try {
    acquiredAt = canonicalTime(leader.acquiredAt, 'leader.acquiredAt')
    leaderExpiresAt = canonicalTime(leader.expiresAt, 'leader.expiresAt')
  } catch { return deny('leader-invalid') }
  if (acquiredAt > now || now >= leaderExpiresAt || leaderExpiresAt > end) return deny('leader-expired-or-unbounded')

  if (!record(input.candidate) || !exact(input.candidate, [
    'schemaVersion', 'taskClass', 'capabilityId', 'capabilityRegistryVersion',
    'capabilityRegistryDigest', 'estimatedWallTimeMs',
  ])) return deny('candidate-invalid-or-unbounded')
  const candidate = input.candidate
  if (
    candidate.schemaVersion !== 1 ||
    candidate.taskClass !== COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS ||
    candidate.capabilityId !== activation.capabilityId ||
    candidate.capabilityRegistryVersion !== activation.capabilityRegistryVersion ||
    candidate.capabilityRegistryDigest !== activation.capabilityRegistryDigest ||
    !Number.isSafeInteger(candidate.estimatedWallTimeMs)
  ) return deny('candidate-invalid-or-unbounded')
  const estimatedWallTimeMs = candidate.estimatedWallTimeMs as number
  if (
    estimatedWallTimeMs < 1 ||
    estimatedWallTimeMs > activation.maxWallTimeMs ||
    now + estimatedWallTimeMs > end ||
    now + estimatedWallTimeMs > leaderExpiresAt
  ) return deny('candidate-invalid-or-unbounded')

  return {
    schemaVersion: 1,
    eligible: true,
    activationId: activation.activationId,
    leaderEpoch: leader.epoch as number,
    capabilityId: activation.capabilityId,
    taskClass: candidate.taskClass,
    schedulerActionAllowed: false,
    automaticFailoverAllowed: false,
  }
}
