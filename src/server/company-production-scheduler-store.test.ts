import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canonicalJson } from './company-event-spool'
import { CompanyHostControlStore } from './company-host-control-store'
import {
  AUDITED_ADAPTER_ID,
  AUDITED_CAPABILITY_REGISTRY_DIGEST,
  AUDITED_CAPABILITY_REGISTRY_VERSION,
} from './company-private-operation-production-executor'
import {
  COMPANY_PRODUCTION_SCHEDULER_LEADER,
  COMPANY_PRODUCTION_SCHEDULER_TASK_CLASS,
  createCompanyProductionSchedulerActivationSignature,
} from './company-production-scheduler-activation'
import * as SchedulerStore from './company-production-scheduler-store'
import type {
  CompanyProductionSchedulerActivationV1,
  CompanyProductionSchedulerCandidateV1,
} from './company-production-scheduler-activation'

import type { JsonValue } from '../lib/company-board-types'

const KEY = Buffer.alloc(32, 11)
const NOW = Date.parse('2026-07-20T00:10:00.000Z')

function activation(maxOperations = 2): CompanyProductionSchedulerActivationV1 {
  const value: Omit<CompanyProductionSchedulerActivationV1, 'signature'> = {
    schemaVersion: 1,
    activationId: 'activation-store-1',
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
    maxOperations,
    maxWallTimeMs: 60_000,
    emergencyStopGeneration: 3,
    leaderId: COMPANY_PRODUCTION_SCHEDULER_LEADER,
  }
  return { ...value, signature: createCompanyProductionSchedulerActivationSignature(value, KEY) }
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

function fixture(options: ConstructorParameters<typeof SchedulerStore.CompanyProductionSchedulerReservationStore>[4] = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'scheduler-store-')))
  chmodSync(root, 0o700)
  const killSwitchPath = join(root, 'kill-switch')
  writeFileSync(killSwitchPath, 'enabled\n', { mode: 0o600 })
  const unsignedControl: Omit<SchedulerStore.CompanyProductionSchedulerControlV1, 'signature'> = {
    schemaVersion: 1,
    activationId: 'activation-store-1',
    schedulerEnabled: true,
    productionExecutionEnabled: true,
    automaticFailoverEnabled: false,
    emergencyStopGeneration: 3,
    killSwitchPath,
  }
  const control = { ...unsignedControl, signature: SchedulerStore.createCompanyProductionSchedulerControlSignature(unsignedControl, KEY) }
  const controlPath = join(root, 'scheduler-control.json')
  writeFileSync(controlPath, `${canonicalJson(control as unknown as JsonValue)}\n`, { mode: 0o600 })
  const host = new CompanyHostControlStore(join(root, 'host.json'))
  const lease = host.claim('mini', NOW - 60_000, 5 * 60_000).lease!
  const store = new SchedulerStore.CompanyProductionSchedulerReservationStore(join(root, 'scheduler.json'), controlPath, host, KEY, options)
  const reserve = (operationId: string, values: Partial<Parameters<typeof store.reserve>[0]> = {}) => store.reserve({
    activation: activation(),
    candidate: candidate(),
    expectedHostEpoch: lease.epoch,
    operationId,
    now: '2026-07-20T00:10:00.000Z',
    ...values,
  })
  return { root, host, lease, store, reserve, controlPath, killSwitchPath }
}

describe('company production scheduler authoritative reservation store', () => {
  it('reserves one actionable slot only under the authoritative Mini host lease', () => {
    const value = fixture()
    const first = value.reserve('operation-1')
    expect(first).toMatchObject({ allowed: true, replay: false, leaderEpoch: value.lease.epoch, schedulerActionAllowed: true, automaticFailoverAllowed: false })
    expect(value.reserve('operation-2')).toMatchObject({ allowed: false, reason: 'concurrency-exhausted', schedulerActionAllowed: false })
    const restarted = new SchedulerStore.CompanyProductionSchedulerReservationStore(join(value.root, 'scheduler.json'), value.controlPath, value.host, KEY)
    expect(restarted.reserve({ activation: activation(), candidate: candidate(), expectedHostEpoch: value.lease.epoch, operationId: 'operation-after-restart', now: '2026-07-20T00:10:01.000Z' })).toMatchObject({ allowed: false, reason: 'concurrency-exhausted' })
    expect(value.store.read().reservations).toHaveLength(1)
  })

  it('makes exact replay idempotent and rejects changed content for the same operation', () => {
    const value = fixture()
    const first = value.reserve('operation-1')
    const replay = value.reserve('operation-1')
    expect(replay).toMatchObject({ allowed: true, replay: true, schedulerActionAllowed: false, reservationDigest: first.allowed ? first.reservationDigest : '' })
    expect(value.reserve('operation-1', { candidate: candidate({ estimatedWallTimeMs: 31_000 }) })).toMatchObject({ allowed: false, reason: 'reservation-conflict' })
    expect(value.store.read().reservations).toHaveLength(1)
  })

  it('atomically frees concurrency on completion but never refunds the operation budget', () => {
    const value = fixture()
    expect(value.reserve('operation-1')).toMatchObject({ allowed: true })
    value.store.complete({ operationId: 'operation-1', expectedHostEpoch: value.lease.epoch, emergencyStopGeneration: 3, receiptDigest: 'd'.repeat(64), now: '2026-07-20T00:10:30.000Z' })
    expect(value.reserve('operation-2', { now: '2026-07-20T00:10:31.000Z' })).toMatchObject({ allowed: true })
    value.store.complete({ operationId: 'operation-2', expectedHostEpoch: value.lease.epoch, emergencyStopGeneration: 3, receiptDigest: 'd'.repeat(64), now: '2026-07-20T00:11:00.000Z' })
    expect(value.reserve('operation-3', { now: '2026-07-20T00:11:01.000Z' })).toMatchObject({ allowed: false, reason: 'operation-budget-exhausted' })
    expect(value.store.read().reservations).toHaveLength(2)
  })

  it('refuses completion after the physical kill switch is disabled', () => {
    const value = fixture()
    expect(value.reserve('operation-completion-kill')).toMatchObject({ allowed: true })
    writeFileSync(value.killSwitchPath, 'disabled\n', { mode: 0o600 })
    expect(() => value.store.complete({ operationId: 'operation-completion-kill', expectedHostEpoch: value.lease.epoch, emergencyStopGeneration: 3, receiptDigest: 'd'.repeat(64), now: '2026-07-20T00:10:01.000Z' })).toThrow('Scheduler completion authority is unavailable')
    expect(value.store.read().reservations).toMatchObject([{ operationId: 'operation-completion-kill', status: 'reserved' }])
  })

  it('revalidates physical kill authority inside the archive critical section', () => {
    const value = fixture()
    expect(value.reserve('operation-archive-kill')).toMatchObject({ allowed: true })
    value.store.complete({ operationId: 'operation-archive-kill', expectedHostEpoch: value.lease.epoch, emergencyStopGeneration: 3, receiptDigest: 'd'.repeat(64), now: '2026-07-20T00:10:01.000Z' })
    let archiveMutationRan = false
    expect(() => value.store.withArchiveAuthority({ activation: activation(), candidate: candidate(), expectedHostEpoch: value.lease.epoch, operationId: 'operation-archive-kill', receiptDigest: 'd'.repeat(64), now: '2026-07-20T00:10:02.000Z' }, (revalidate) => {
      writeFileSync(value.killSwitchPath, 'disabled\n', { mode: 0o600 })
      revalidate()
      archiveMutationRan = true
    })).toThrow('Scheduler archive authority is unavailable')
    expect(archiveMutationRan).toBe(false)
  })

  it('refuses completion after authoritative emergency-stop generation advances', () => {
    const value = fixture()
    expect(value.reserve('operation-completion-generation')).toMatchObject({ allowed: true })
    const unsignedControl: Omit<SchedulerStore.CompanyProductionSchedulerControlV1, 'signature'> = {
      schemaVersion: 1,
      activationId: 'activation-store-1',
      schedulerEnabled: true,
      productionExecutionEnabled: true,
      automaticFailoverEnabled: false,
      emergencyStopGeneration: 4,
      killSwitchPath: value.killSwitchPath,
    }
    const control = { ...unsignedControl, signature: SchedulerStore.createCompanyProductionSchedulerControlSignature(unsignedControl, KEY) }
    writeFileSync(value.controlPath, `${canonicalJson(control as unknown as JsonValue)}\n`, { mode: 0o600 })
    expect(() => value.store.complete({ operationId: 'operation-completion-generation', expectedHostEpoch: value.lease.epoch, emergencyStopGeneration: 3, receiptDigest: 'd'.repeat(64), now: '2026-07-20T00:10:01.000Z' })).toThrow('Scheduler completion authority is unavailable')
    expect(value.store.read().reservations).toMatchObject([{ operationId: 'operation-completion-generation', status: 'reserved' }])
  })

  it('rejects fabricated, stale, foreign, or expired leader epochs without state mutation', () => {
    const value = fixture()
    expect(value.reserve('operation-1', { expectedHostEpoch: value.lease.epoch + 1 })).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable' })
    value.host.release('mini', value.lease.epoch)
    value.host.claim('mac-studio', NOW, 60_000)
    expect(value.reserve('operation-1')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable' })
    expect(value.store.read().reservations).toHaveLength(0)
  })

  it('fails closed when the durable scheduler lock is already held', () => {
    const value = fixture()
    const lock = `${join(value.root, 'scheduler.json')}.lock`
    mkdirSync(lock, { mode: 0o700 })
    expect(value.reserve('operation-1')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable' })
    expect(value.store.read().reservations).toHaveLength(0)
  })

  it('reads the real private kill switch and signed control record instead of caller safety flags', () => {
    const value = fixture()
    writeFileSync(value.killSwitchPath, 'disabled\n', { mode: 0o600 })
    expect(value.reserve('operation-1')).toMatchObject({ allowed: false, reason: 'runtime-disabled-or-unsafe', schedulerActionAllowed: false })
    expect(value.store.read().reservations).toHaveLength(0)

    const control = JSON.parse(readFileSync(value.controlPath, 'utf8')) as SchedulerStore.CompanyProductionSchedulerControlV1
    writeFileSync(value.controlPath, `${canonicalJson({ ...control, schedulerEnabled: false } as unknown as JsonValue)}\n`, { mode: 0o600 })
    expect(value.reserve('operation-2')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable', schedulerActionAllowed: false })
  })

  it('returns no actionable authorization when durable lock cleanup fails', () => {
    const value = fixture({ faultBeforeLockCleanup: (lockPath) => writeFileSync(join(lockPath, 'blocker'), 'blocked\n', { mode: 0o600 }) })
    expect(value.reserve('operation-1')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable', schedulerActionAllowed: false })
    expect(value.store.read().reservations).toHaveLength(1)
    expect(value.reserve('operation-2')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable', schedulerActionAllowed: false })
  })

  it('rejects a kill-switch pathname replacement after descriptor open', () => {
    const options: SchedulerStore.CompanyProductionSchedulerStoreOptions = {}
    const value = fixture(options)
    let swapped = false
    options.faultAfterPrivateFileOpen = (path) => {
      if (path !== value.killSwitchPath || swapped) return
      swapped = true
      renameSync(path, `${path}.retained`)
      writeFileSync(path, 'enabled\n', { mode: 0o600 })
    }
    expect(value.reserve('operation-race')).toMatchObject({ allowed: false, reason: 'kill-switch-unavailable', schedulerActionAllowed: false })
    expect(value.store.read().reservations).toHaveLength(0)
  })

  it('rejects a signed kill-switch path outside the scheduler trusted root', () => {
    const value = fixture()
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'scheduler-outside-')))
    chmodSync(outside, 0o700)
    const outsideKillSwitch = join(outside, 'kill-switch')
    writeFileSync(outsideKillSwitch, 'enabled\n', { mode: 0o600 })
    const unsignedControl: Omit<SchedulerStore.CompanyProductionSchedulerControlV1, 'signature'> = {
      schemaVersion: 1,
      activationId: 'activation-store-1',
      schedulerEnabled: true,
      productionExecutionEnabled: true,
      automaticFailoverEnabled: false,
      emergencyStopGeneration: 3,
      killSwitchPath: outsideKillSwitch,
    }
    const control = { ...unsignedControl, signature: SchedulerStore.createCompanyProductionSchedulerControlSignature(unsignedControl, KEY) }
    writeFileSync(value.controlPath, `${canonicalJson(control as unknown as JsonValue)}\n`, { mode: 0o600 })
    expect(value.reserve('operation-outside')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable', schedulerActionAllowed: false })
  })

  it('rejects a signed nested kill-switch path inside the scheduler trusted root', () => {
    const value = fixture()
    const nested = join(value.root, 'nested')
    mkdirSync(nested, { mode: 0o700 })
    const nestedKillSwitch = join(nested, 'kill-switch')
    writeFileSync(nestedKillSwitch, 'enabled\n', { mode: 0o600 })
    const unsignedControl: Omit<SchedulerStore.CompanyProductionSchedulerControlV1, 'signature'> = {
      schemaVersion: 1,
      activationId: 'activation-store-1',
      schedulerEnabled: true,
      productionExecutionEnabled: true,
      automaticFailoverEnabled: false,
      emergencyStopGeneration: 3,
      killSwitchPath: nestedKillSwitch,
    }
    const control = { ...unsignedControl, signature: SchedulerStore.createCompanyProductionSchedulerControlSignature(unsignedControl, KEY) }
    writeFileSync(value.controlPath, `${canonicalJson(control as unknown as JsonValue)}\n`, { mode: 0o600 })
    expect(value.reserve('operation-nested')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable', schedulerActionAllowed: false })
  })

  it.runIf(process.platform === 'darwin')('rejects a non-inheriting mutation ACL on the trusted root at reservation time', () => {
    const value = fixture()
    execFileSync('/bin/chmod', ['+a', 'group:everyone allow add_file,delete,add_subdirectory', value.root])
    try {
      expect(value.reserve('operation-acl')).toMatchObject({ allowed: false, reason: 'authoritative-reservation-unavailable', schedulerActionAllowed: false })
    } finally {
      execFileSync('/bin/chmod', ['-a#', '0', value.root])
    }
  })
})
