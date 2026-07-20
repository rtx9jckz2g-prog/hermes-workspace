import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canonicalJson } from './company-event-spool'
import {
  archiveCompanyProductionSchedulerCandidate,
  createCompanyProductionSchedulerCandidateFileDigest,
  isCompanyProductionSchedulerCandidateSlotEmpty,
  recoverCompanyProductionSchedulerCandidateTransition,
  registerCompanyProductionSchedulerCandidate,
} from './company-production-scheduler-candidate-archive'
import type { JsonValue } from '../lib/company-board-types'

const COMPLETED_AT = '2026-07-20T10:00:00.000Z'
const ARCHIVED_AT = '2026-07-20T10:00:01.000Z'

function fixture(operationId = 'operation-archive-1') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'company-scheduler-archive-')))
  const candidatePath = join(root, 'candidate.json')
  const archivePath = join(root, 'candidate-archive.json')
  const candidate = { schemaVersion: 1, operationId }
  const candidateBytes = Buffer.from(`${canonicalJson(candidate as unknown as JsonValue)}\n`)
  writeFileSync(candidatePath, candidateBytes, { mode: 0o600 })
  const candidateFileDigest = createCompanyProductionSchedulerCandidateFileDigest(candidateBytes)
  const record = {
    schemaVersion: 1 as const,
    activationId: 'activation-archive-1',
    operationId,
    candidateDigest: 'a'.repeat(64),
    candidateFileDigest,
    receiptDigest: 'b'.repeat(64),
    completedAt: COMPLETED_AT,
    archivedAt: ARCHIVED_AT,
  }
  return { root, candidatePath, archivePath, record, candidateBytes, candidateFileDigest }
}

function register(value: ReturnType<typeof fixture>) {
  return registerCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, operationId: value.record.operationId, candidateFileDigest: value.candidateFileDigest, now: COMPLETED_AT })
}

describe('company production scheduler candidate archive', () => {
  it('registers a slot generation, retires exact candidate bytes, and replays idempotently', () => {
    const value = fixture()
    expect(register(value)).toEqual({ slotGeneration: 1, replay: false })
    const archived = archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record })
    expect(archived).toMatchObject({ archived: true, replay: false })
    expect(readFileSync(archived.retiredCandidatePath)).toEqual(value.candidateBytes)
    expect(isCompanyProductionSchedulerCandidateSlotEmpty({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root })).toBe(true)
    expect(archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record })).toMatchObject({ archived: true, replay: true, retiredCandidatePath: archived.retiredCandidatePath })
  })

  it('verifies candidate bytes before terminal publication', () => {
    const value = fixture(); register(value)
    writeFileSync(value.candidatePath, `${canonicalJson({ schemaVersion: 1, operationId: 'operation-changed' } as unknown as JsonValue)}\n`, { mode: 0o600 })
    expect(() => archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record })).toThrow('changed before archival')
    const state = JSON.parse(readFileSync(value.archivePath, 'utf8'))
    expect(state).toMatchObject({ slotStatus: 'occupied', records: [] })
  })

  it('requires fresh archive authority immediately before candidate retirement', () => {
    const value = fixture(); register(value)
    expect(() => archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record }, { authorizeBeforeCandidateRetire: () => { throw new Error('kill transitioned') } })).toThrow('kill transitioned')
    expect(readFileSync(value.candidatePath)).toEqual(value.candidateBytes)
    expect(JSON.parse(readFileSync(value.archivePath, 'utf8'))).toMatchObject({ slotStatus: 'occupied', records: [] })
  })

  it('rejects a pathname swap after descriptor validation without retiring the replacement', () => {
    const value = fixture(); register(value)
    const retainedOriginal = join(value.root, 'retained-before-rename.json')
    const replacement = Buffer.from(`${canonicalJson({ schemaVersion: 1, operationId: 'replacement-before-rename' } as unknown as JsonValue)}\n`)
    expect(() => archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record }, { faultBeforeCandidateRetire: (candidatePath) => {
      renameSync(candidatePath, retainedOriginal)
      writeFileSync(candidatePath, replacement, { mode: 0o600 })
    } })).toThrow('identity changed before archival')
    expect(readFileSync(retainedOriginal)).toEqual(value.candidateBytes)
    expect(readFileSync(value.candidatePath)).toEqual(replacement)
    expect(existsSync(join(value.root, 'candidate-archive.json.g1.candidate'))).toBe(false)
    expect(JSON.parse(readFileSync(value.archivePath, 'utf8'))).toMatchObject({ slotStatus: 'occupied', records: [] })
  })

  it('fails closed on a path swap after atomic retirement and can restore the retained candidate', () => {
    const value = fixture(); register(value)
    const retained = join(value.root, 'retained-original.json')
    expect(() => archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record }, { faultAfterCandidateRetire: (retired) => {
      renameSync(retired, retained)
      writeFileSync(retired, `${canonicalJson({ schemaVersion: 1, operationId: 'replacement' } as unknown as JsonValue)}\n`, { mode: 0o600 })
    } })).toThrow('changed during archival')
    expect(JSON.parse(readFileSync(value.archivePath, 'utf8'))).toMatchObject({ slotStatus: 'occupied', records: [] })
    expect(readFileSync(retained)).toEqual(value.candidateBytes)
    const retired = join(value.root, 'candidate-archive.json.g1.candidate')
    unlinkSync(retired)
    renameSync(retained, retired)
    expect(recoverCompanyProductionSchedulerCandidateTransition({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, now: ARCHIVED_AT })).toBe(true)
    expect(readFileSync(value.candidatePath)).toEqual(value.candidateBytes)
  })

  it('revalidates authority again after retirement and before terminal publication', () => {
    const value = fixture(); register(value); let checks = 0
    expect(() => archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record }, { authorizeBeforeCandidateRetire: () => { checks += 1; if (checks === 2) throw new Error('kill transitioned after retire') } })).toThrow('kill transitioned after retire')
    expect(checks).toBe(2)
    expect(JSON.parse(readFileSync(value.archivePath, 'utf8'))).toMatchObject({ slotStatus: 'occupied', records: [] })
    expect(recoverCompanyProductionSchedulerCandidateTransition({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, now: ARCHIVED_AT })).toBe(true)
  })

  it('recovers a crash after retirement before archive publication', () => {
    const value = fixture(); register(value)
    expect(() => archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record }, { faultAfterCandidateRetire: () => { throw new Error('crash after retire') } })).toThrow('crash after retire')
    expect(recoverCompanyProductionSchedulerCandidateTransition({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, now: ARCHIVED_AT })).toBe(true)
    expect(archiveCompanyProductionSchedulerCandidate({ candidatePath: value.candidatePath, archivePath: value.archivePath, trustedRoot: value.root, record: value.record })).toMatchObject({ archived: true, replay: false })
  })

  it('does not let an old terminal archive mask deletion of a newly registered generation', () => {
    const first = fixture(); register(first)
    archiveCompanyProductionSchedulerCandidate({ candidatePath: first.candidatePath, archivePath: first.archivePath, trustedRoot: first.root, record: first.record })
    const secondBytes = Buffer.from(`${canonicalJson({ schemaVersion: 1, operationId: 'operation-archive-2' } as unknown as JsonValue)}\n`)
    writeFileSync(first.candidatePath, secondBytes, { mode: 0o600 })
    registerCompanyProductionSchedulerCandidate({ candidatePath: first.candidatePath, archivePath: first.archivePath, trustedRoot: first.root, operationId: 'operation-archive-2', candidateFileDigest: createCompanyProductionSchedulerCandidateFileDigest(secondBytes), now: '2026-07-20T10:00:02.000Z' })
    unlinkSync(first.candidatePath)
    expect(() => isCompanyProductionSchedulerCandidateSlotEmpty({ candidatePath: first.candidatePath, archivePath: first.archivePath, trustedRoot: first.root })).toThrow('occupied candidate slot is unexpectedly missing')
  })

  it('rejects symlinked archive state and broken-symlink candidate slots', () => {
    const value = fixture()
    const outside = join(value.root, 'outside.json')
    writeFileSync(outside, `${canonicalJson({ schemaVersion: 1, slotGeneration: 0, slotStatus: 'empty', current: null, records: [] } as unknown as JsonValue)}\n`, { mode: 0o600 })
    symlinkSync(outside, value.archivePath)
    expect(() => register(value)).toThrow()

    const broken = fixture()
    register(broken)
    unlinkSync(broken.candidatePath)
    symlinkSync(join(broken.root, 'missing-target'), broken.candidatePath)
    expect(isCompanyProductionSchedulerCandidateSlotEmpty({ candidatePath: broken.candidatePath, archivePath: broken.archivePath, trustedRoot: broken.root })).toBe(false)
  })
})
