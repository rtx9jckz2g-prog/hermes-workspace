import { createPrivateKey } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyEventWriter } from '../src/server/company-event-writer'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import { canonicalJson } from '../src/server/company-event-spool'
import { projectCompanyDispatchState } from '../src/server/company-dispatch-projector'
import { MAX_COMPANY_OPERATION_PERMIT_TTL_MS, projectCompanyDispatchOperationState } from '../src/server/company-dispatch-operation-projector'
import { projectCompanyTasks } from '../src/server/company-task-projector'
import { COMPANY_PRIVATE_OPERATION_ROUTE, createCompanyPrivateOperationTransportExecutor, runPrivateCompanyDispatchOperation } from '../src/server/company-private-operation-transport'
import { readPrivateRegularFile } from './company_private_operation_pilot_server'
import type { CompanyAsyncOperationExecutor } from '../src/server/company-private-operation-transport'
import type { JsonValue } from '../src/lib/company-board-types'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/
const CONFIG_KEYS = ['bearerCredentialPath', 'claimEpoch', 'claimId', 'endpoint', 'hostEpoch', 'operationId', 'permitKeyPath', 'permitTtlMs', 'schemaVersion', 'signingKeyId', 'signingKeyPath', 'taskId', 'timeoutMs', 'workSpecDigest', 'workspaceStateDir'] as const

export type CompanyPrivateOperationManualDispatchConfigV1 = { schemaVersion: 1; workspaceStateDir: string; hostEpoch: number; operationId: string; taskId: string; claimId: string; claimEpoch: number; workSpecDigest: string; permitKeyPath: string; endpoint: string; bearerCredentialPath: string; signingKeyPath: string; signingKeyId: string; timeoutMs: number; permitTtlMs: number }
export type CompanyPrivateOperationManualDispatchDependencies = {
  now?: () => number
  readConfig?: (path: string) => CompanyPrivateOperationManualDispatchConfigV1
  createTransportExecutor?: (config: CompanyPrivateOperationManualDispatchConfigV1) => CompanyAsyncOperationExecutor
}

function tailscaleEndpoint(value: string): boolean {
  try {
    const url = new URL(value); const parts = url.hostname.split('.'); const octets = parts.map(Number)
    return url.protocol === 'http:' && url.pathname === COMPANY_PRIVATE_OPERATION_ROUTE && url.username === '' && url.password === '' && url.search === '' && url.hash === '' && Number.isSafeInteger(Number(url.port)) && Number(url.port) >= 1 && Number(url.port) <= 65_535 && parts.length === 4 && octets.every((part, index) => Number.isInteger(part) && part >= 0 && part <= 255 && String(part) === parts[index]) && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
  } catch { return false }
}

export function parseCompanyPrivateOperationManualDispatchConfig(
  text: string,
  options: { schedulerHostEpochSentinel?: boolean } = {},
): CompanyPrivateOperationManualDispatchConfigV1 {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('Manual dispatch configuration is malformed') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Manual dispatch configuration is invalid')
  const value = parsed as Record<string, unknown>; const keys = Object.keys(value).sort(); const expected = [...CONFIG_KEYS].sort()
  const validHostEpoch = options.schedulerHostEpochSentinel ? value.hostEpoch === 0 : Number.isSafeInteger(value.hostEpoch) && (value.hostEpoch as number) >= 1
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index]) || canonicalJson(parsed as JsonValue) !== text || value.schemaVersion !== 1 || typeof value.workspaceStateDir !== 'string' || !isAbsolute(value.workspaceStateDir) || resolve(value.workspaceStateDir) !== value.workspaceStateDir || realpathSync.native(value.workspaceStateDir) !== value.workspaceStateDir || !validHostEpoch || typeof value.operationId !== 'string' || !IDENTIFIER.test(value.operationId) || typeof value.taskId !== 'string' || !IDENTIFIER.test(value.taskId) || typeof value.claimId !== 'string' || !IDENTIFIER.test(value.claimId) || !Number.isSafeInteger(value.claimEpoch) || (value.claimEpoch as number) < 1 || typeof value.workSpecDigest !== 'string' || !SHA256.test(value.workSpecDigest) || typeof value.permitKeyPath !== 'string' || typeof value.endpoint !== 'string' || !tailscaleEndpoint(value.endpoint) || typeof value.bearerCredentialPath !== 'string' || typeof value.signingKeyPath !== 'string' || typeof value.signingKeyId !== 'string' || !IDENTIFIER.test(value.signingKeyId) || !Number.isSafeInteger(value.timeoutMs) || (value.timeoutMs as number) < 100 || (value.timeoutMs as number) > 300_000 || !Number.isSafeInteger(value.permitTtlMs) || (value.permitTtlMs as number) < 100 || (value.permitTtlMs as number) > MAX_COMPANY_OPERATION_PERMIT_TTL_MS) throw new Error('Manual dispatch configuration is invalid')
  return structuredClone(value) as CompanyPrivateOperationManualDispatchConfigV1
}

export function readCompanyPrivateOperationManualDispatchConfig(path: string): CompanyPrivateOperationManualDispatchConfigV1 {
  const value = parseCompanyPrivateOperationManualDispatchConfig(readPrivateRegularFile(path, 16 * 1024))
  readPrivateRegularFile(value.permitKeyPath, 64); readPrivateRegularFile(value.bearerCredentialPath, 4 * 1024); readPrivateRegularFile(value.signingKeyPath, 4 * 1024)
  return value
}

export async function runCompanyPrivateOperationManualDispatch(configPath: string, dependencies: CompanyPrivateOperationManualDispatchDependencies = {}) {
  const value = dependencies.readConfig?.(configPath) ?? readCompanyPrivateOperationManualDispatchConfig(configPath); const paths = getCompanyBoardPaths(value.workspaceStateDir); const hostStore = new CompanyHostControlStore(paths.hostControl); const now = dependencies.now?.() ?? Date.now(); hostStore.assertAuthority('mini', value.hostEpoch, now)
  const writer = new CompanyEventWriter(value.workspaceStateDir, hostStore, 'mini', value.hostEpoch); const history = writer.readAuthoritativeHistory(); const task = projectCompanyTasks(history).find((candidate) => candidate.id === value.taskId); const claim = [...projectCompanyDispatchState(history).claims].reverse().find((candidate) => candidate.taskId === value.taskId)
  if (!task || !claim || claim.status !== 'active' || claim.claimId !== value.claimId || claim.claimEpoch !== value.claimEpoch || claim.expiresAt <= new Date(now).toISOString() || task.assignedWorkerId !== claim.workerId || task.executionNodeId !== claim.nodeId) throw new Error('Manual dispatch authoritative task/claim binding is invalid')
  const permitKey = Buffer.from(readPrivateRegularFile(value.permitKeyPath, 64), 'base64'); if (permitKey.length !== 32) throw new Error('Manual dispatch permit key is invalid')
  const transportExecutor = dependencies.createTransportExecutor?.(value) ?? createCompanyPrivateOperationTransportExecutor({ endpoint: value.endpoint, credentialProvider: () => readPrivateRegularFile(value.bearerCredentialPath, 4 * 1024).trim(), signingKeyProvider: () => createPrivateKey(readPrivateRegularFile(value.signingKeyPath, 4 * 1024)), signingKeyId: value.signingKeyId, transportSecurity: 'tailscale-wireguard', timeoutMs: value.timeoutMs })
  return await runPrivateCompanyDispatchOperation({ writer, request: { schemaVersion: 1, operationId: value.operationId, taskId: value.taskId, action: 'company-task-run', workSpecDigest: value.workSpecDigest }, permitKey, nowMs: now, permitTtlMs: value.permitTtlMs, transportExecutor, completionNowMs: dependencies.now ?? Date.now })
}

export async function reconcileCompanyPrivateOperationManualDispatch(configPath: string, dependencies: CompanyPrivateOperationManualDispatchDependencies = {}) {
  const value = dependencies.readConfig?.(configPath) ?? readCompanyPrivateOperationManualDispatchConfig(configPath)
  const paths = getCompanyBoardPaths(value.workspaceStateDir)
  const hostStore = new CompanyHostControlStore(paths.hostControl)
  const now = dependencies.now?.() ?? Date.now()
  hostStore.assertAuthority('mini', value.hostEpoch, now)
  const writer = new CompanyEventWriter(value.workspaceStateDir, hostStore, 'mini', value.hostEpoch)
  const operation = projectCompanyDispatchOperationState(writer.readAuthoritativeHistory()).operations.find((candidate) => candidate.operationId === value.operationId)
  if (!operation || !['reserved', 'completed'].includes(operation.status) || operation.taskId !== value.taskId || operation.claimId !== value.claimId || operation.claimEpoch !== value.claimEpoch) throw new Error('Manual reconciliation authoritative operation binding is invalid')
  const permitKey = Buffer.from(readPrivateRegularFile(value.permitKeyPath, 64), 'base64')
  if (permitKey.length !== 32) throw new Error('Manual reconciliation permit key is invalid')
  const transportExecutor = dependencies.createTransportExecutor?.(value) ?? createCompanyPrivateOperationTransportExecutor({ endpoint: value.endpoint, credentialProvider: () => readPrivateRegularFile(value.bearerCredentialPath, 4 * 1024).trim(), signingKeyProvider: () => createPrivateKey(readPrivateRegularFile(value.signingKeyPath, 4 * 1024)), signingKeyId: value.signingKeyId, transportSecurity: 'tailscale-wireguard', timeoutMs: value.timeoutMs })
  return await runPrivateCompanyDispatchOperation({ writer, request: { schemaVersion: 1, operationId: value.operationId, taskId: value.taskId, action: 'company-task-run', workSpecDigest: value.workSpecDigest }, permitKey, nowMs: now, permitTtlMs: value.permitTtlMs, transportExecutor, completionNowMs: dependencies.now ?? Date.now })
}

async function main() { const path = process.env.COMPANY_PRIVATE_OPERATION_MANUAL_DISPATCH_CONFIG?.trim(); if (!path) throw new Error('COMPANY_PRIVATE_OPERATION_MANUAL_DISPATCH_CONFIG is required'); process.stdout.write(`${JSON.stringify(await runCompanyPrivateOperationManualDispatch(path))}\n`) }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(error instanceof Error ? error.message : 'Manual dispatch failed'); process.exitCode = 1 })
