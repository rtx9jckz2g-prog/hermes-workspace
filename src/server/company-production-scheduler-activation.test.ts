import { describe, expect, it } from 'vitest'

import {
  AUDITED_ADAPTER_ID,
  AUDITED_CAPABILITY_REGISTRY_DIGEST,
  AUDITED_CAPABILITY_REGISTRY_VERSION,
} from './company-private-operation-production-executor'
import {
  COMPANY_PRODUCTION_SCHEDULER_LEADER,
  COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS,
  assessCompanyProductionSchedulerPolicy,
  createCompanyProductionSchedulerActivationSignature,
  validateCompanyProductionSchedulerActivation,
} from './company-production-scheduler-activation'
import type {
  CompanyProductionSchedulerActivationV1,
  CompanyProductionSchedulerCandidateV1,
  CompanyProductionSchedulerRuntimeV1,
} from './company-production-scheduler-activation'

const KEY = Buffer.alloc(32, 7)

function unsignedActivation(): Omit<CompanyProductionSchedulerActivationV1, 'signature'> {
  return {
    schemaVersion: 1,
    activationId: 'activation-20260720-1',
    enabled: true,
    capabilityId: AUDITED_ADAPTER_ID,
    capabilityRegistryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION,
    capabilityRegistryDigest: AUDITED_CAPABILITY_REGISTRY_DIGEST,
    allowedTaskClasses: [COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS],
    approvedBy: 'mini',
    approvedAt: '2026-07-20T00:00:00.000Z',
    expiresAt: '2026-07-20T01:00:00.000Z',
    maintenanceWindowStart: '2026-07-20T00:05:00.000Z',
    maintenanceWindowEnd: '2026-07-20T01:00:00.000Z',
    maxConcurrency: 1,
    maxOperations: 4,
    maxWallTimeMs: 60_000,
    emergencyStopGeneration: 3,
    leaderId: COMPANY_PRODUCTION_SCHEDULER_LEADER,
  }
}

function activation(overrides: Partial<Omit<CompanyProductionSchedulerActivationV1, 'signature'>> = {}, key = KEY): CompanyProductionSchedulerActivationV1 {
  const value = { ...unsignedActivation(), ...overrides }
  return { ...value, signature: createCompanyProductionSchedulerActivationSignature(value, key) }
}

function runtime(overrides: Partial<CompanyProductionSchedulerRuntimeV1> = {}): CompanyProductionSchedulerRuntimeV1 {
  return {
    schemaVersion: 1,
    schedulerEnabled: true,
    productionExecutionEnabled: true,
    automaticFailoverEnabled: false,
    killSwitchEnabled: true,
    storageHealthy: true,
    emergencyStopGeneration: 3,
    runningOperations: 0,
    completedOperations: 0,
    leader: {
      schemaVersion: 1,
      leaderId: COMPANY_PRODUCTION_SCHEDULER_LEADER,
      epoch: 9,
      acquiredAt: '2026-07-20T00:04:00.000Z',
      expiresAt: '2026-07-20T00:30:00.000Z',
    },
    ...overrides,
  }
}

function candidate(overrides: Partial<CompanyProductionSchedulerCandidateV1> = {}): CompanyProductionSchedulerCandidateV1 {
  return {
    schemaVersion: 1,
    taskClass: COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS,
    capabilityId: AUDITED_ADAPTER_ID,
    capabilityRegistryVersion: AUDITED_CAPABILITY_REGISTRY_VERSION,
    capabilityRegistryDigest: AUDITED_CAPABILITY_REGISTRY_DIGEST,
    estimatedWallTimeMs: 30_000,
    ...overrides,
  }
}

function evaluate(values: {
  activation?: unknown
  runtime?: CompanyProductionSchedulerRuntimeV1
  candidate?: CompanyProductionSchedulerCandidateV1
  now?: string
  key?: Buffer
} = {}) {
  return assessCompanyProductionSchedulerPolicy({
    activation: values.activation ?? activation(),
    authorityKey: values.key ?? KEY,
    runtime: values.runtime ?? runtime(),
    candidate: values.candidate ?? candidate(),
    now: values.now ?? '2026-07-20T00:10:00.000Z',
  })
}

describe('company production scheduler activation gate', () => {
  it('admits only the pinned read-only capability inside a signed bounded window', () => {
    expect(evaluate()).toEqual({
      schemaVersion: 1,
      eligible: true,
      activationId: 'activation-20260720-1',
      leaderEpoch: 9,
      capabilityId: AUDITED_ADAPTER_ID,
      taskClass: COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS,
      schedulerActionAllowed: false,
      automaticFailoverAllowed: false,
    })
  })

  it('rejects unknown keys, changed bindings, forged signatures, and short keys', () => {
    const valid = activation()
    expect(() => validateCompanyProductionSchedulerActivation({ ...valid, command: 'run anything' }, KEY)).toThrow('schema')
    expect(evaluate({ activation: { ...valid, maxOperations: 5 } })).toMatchObject({ eligible: false, reason: 'activation-invalid' })
    expect(evaluate({ activation: activation({ capabilityRegistryDigest: '0'.repeat(64) }) })).toMatchObject({ eligible: false, reason: 'activation-invalid' })
    expect(evaluate({ activation: valid, key: Buffer.alloc(32, 8) })).toMatchObject({ eligible: false, reason: 'activation-invalid' })
    expect(() => createCompanyProductionSchedulerActivationSignature(unsignedActivation(), Buffer.alloc(31))).toThrow('too short')
  })

  it('requires exact canonical time bounds and expires at the maintenance boundary', () => {
    expect(evaluate({ now: '2026-07-20T00:04:59.999Z' })).toMatchObject({ eligible: false, reason: 'outside-maintenance-window' })
    expect(evaluate({ now: '2026-07-20T01:00:00.000Z' })).toMatchObject({ eligible: false, reason: 'outside-maintenance-window' })
    expect(evaluate({ now: '2026-07-20 00:10:00Z' })).toMatchObject({ eligible: false, reason: 'clock-invalid' })
    expect(evaluate({ activation: activation({ expiresAt: '2026-07-20T00:59:59.000Z' }) })).toMatchObject({ eligible: false, reason: 'activation-invalid' })
  })

  it('fails closed unless every runtime switch and health boundary is safe', () => {
    for (const changed of [
      { schedulerEnabled: false },
      { productionExecutionEnabled: false },
      { killSwitchEnabled: false },
      { storageHealthy: false },
    ]) expect(evaluate({ runtime: runtime(changed) })).toMatchObject({ eligible: false, reason: 'runtime-disabled-or-unsafe' })

    expect(evaluate({ runtime: runtime({ emergencyStopGeneration: 4 }) })).toMatchObject({ eligible: false, reason: 'emergency-stop-generation-mismatch' })
    expect(evaluate({ runtime: runtime({ runningOperations: 1 }) })).toMatchObject({ eligible: false, reason: 'concurrency-exhausted' })
    expect(evaluate({ runtime: runtime({ completedOperations: 4 }) })).toMatchObject({ eligible: false, reason: 'operation-budget-exhausted' })
  })

  it('requires one live bounded singleton leader', () => {
    expect(evaluate({ runtime: runtime({ leader: null }) })).toMatchObject({ eligible: false, reason: 'leader-invalid' })
    expect(evaluate({ runtime: runtime({ leader: { ...runtime().leader!, expiresAt: '2026-07-20T00:10:00.000Z' } }) })).toMatchObject({ eligible: false, reason: 'leader-expired-or-unbounded' })
    expect(evaluate({ runtime: runtime({ leader: { ...runtime().leader!, acquiredAt: '2026-07-20T00:11:00.000Z' } }) })).toMatchObject({ eligible: false, reason: 'leader-expired-or-unbounded' })
    expect(evaluate({ runtime: runtime({ leader: { ...runtime().leader!, expiresAt: '2026-07-20T01:00:01.000Z' } }) })).toMatchObject({ eligible: false, reason: 'leader-expired-or-unbounded' })
  })

  it('rejects candidate drift and work that can outlive the leader or maintenance window', () => {
    expect(evaluate({ candidate: candidate({ taskClass: 'forged' as typeof COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS }) })).toMatchObject({ eligible: false, reason: 'candidate-invalid-or-unbounded' })
    expect(evaluate({ candidate: candidate({ capabilityRegistryDigest: '0'.repeat(64) }) })).toMatchObject({ eligible: false, reason: 'candidate-invalid-or-unbounded' })
    expect(evaluate({ candidate: candidate({ estimatedWallTimeMs: 60_001 }) })).toMatchObject({ eligible: false, reason: 'candidate-invalid-or-unbounded' })
    expect(evaluate({ now: '2026-07-20T00:29:45.000Z', candidate: candidate({ estimatedWallTimeMs: 30_000 }) })).toMatchObject({ eligible: false, reason: 'candidate-invalid-or-unbounded' })
  })

  it('keeps automatic failover forbidden in every result', () => {
    expect(evaluate()).toMatchObject({ automaticFailoverAllowed: false })
    expect(evaluate({ activation: activation({ enabled: false }) })).toMatchObject({ eligible: false, schedulerActionAllowed: false, automaticFailoverAllowed: false })
  })
})
