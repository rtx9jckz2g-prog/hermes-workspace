import { createHash } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { canonicalJson } from '../src/server/company-event-spool'
import { createCompanyPrivateProductionExecutor, readCompanyPrivateProductionExecutorConfig } from '../src/server/company-private-operation-production-executor'
import { reconcileCompanyPrivateOperation } from '../src/server/company-private-operation-reconciliation'
import { CompanyPrivateOperationReceiptStore } from '../src/server/company-private-operation-receipt-store'
import { createCompanyPrivateOperationHttpServer } from '../src/server/company-private-operation-transport'
import { readBearer, readCompanyPrivateOperationPilotConfig, readPrivateRegularFile, readPublicKey, requireEnabled } from './company_private_operation_pilot_server'
import type { JsonValue } from '../src/lib/company-board-types'

type ProductionServerConfigV1 = { schemaVersion: 1; pilotConfigPath: string; executorConfigPath: string; workerId: string; runId: string }
export class CompanyPrivateOperationProductionServerError extends Error {}

function readConfig(path: string): ProductionServerConfigV1 {
  const text = readPrivateRegularFile(path, 16 * 1024)
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new CompanyPrivateOperationProductionServerError('Production server configuration is malformed') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CompanyPrivateOperationProductionServerError('Production server configuration is invalid')
  const input = value as Record<string, unknown>
  if (Object.keys(input).sort().join(',') !== 'executorConfigPath,pilotConfigPath,runId,schemaVersion,workerId' || input.schemaVersion !== 1 || typeof input.pilotConfigPath !== 'string' || typeof input.executorConfigPath !== 'string' || typeof input.workerId !== 'string' || typeof input.runId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.workerId) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.runId)) throw new CompanyPrivateOperationProductionServerError('Production server configuration is invalid')
  if (canonicalJson(value as JsonValue) !== text) throw new CompanyPrivateOperationProductionServerError('Production server configuration is not canonical')
  return structuredClone(value) as ProductionServerConfigV1
}

function readiness(stateDir: string, config: ProductionServerConfigV1, state: 'ready' | 'stopped' | 'blocked', boundAddress: string | null, boundPort: number | null): void {
  const target = join(stateDir, 'production-canary-readiness.json'); const temporary = `${target}.${process.pid}.tmp`
  const body = `${canonicalJson({ schemaVersion: 1, service: 'company-private-operation-production-canary', state, productionExecutionEnabled: state === 'ready', automaticFailoverEnabled: false, schedulerEnabled: false, configFingerprint: createHash('sha256').update(canonicalJson(config as unknown as JsonValue)).digest('hex'), executorConfigFingerprint: createHash('sha256').update(readPrivateRegularFile(config.executorConfigPath, 64 * 1024)).digest('hex'), workerId: config.workerId, nodeId: 'mac-studio', runId: config.runId, boundAddress, boundPort, observedAt: new Date().toISOString() })}\n`
  const descriptor = openSync(temporary, 'wx', 0o600)
  try { writeFileSync(descriptor, body); fsyncSync(descriptor) } finally { closeSync(descriptor) }
  renameSync(temporary, target); const directory = openSync(stateDir, 'r'); try { fsyncSync(directory) } finally { closeSync(directory) }
}

export function createCompanyPrivateOperationProductionService(configPath: string, testOverride?: { listenAddress: '127.0.0.1'; expectedClientAddress: '127.0.0.1'; listenPort: 0; expectedBoundAddress?: string; expectedBoundPort?: number }) {
  const config = readConfig(configPath); const pilot = readCompanyPrivateOperationPilotConfig(config.pilotConfigPath); const executorConfig = readCompanyPrivateProductionExecutorConfig(config.executorConfigPath)
  requireEnabled(pilot.killSwitchPath)
  if (!executorConfig.productionExecutionEnabled || executorConfig.killSwitchPath !== pilot.killSwitchPath) throw new CompanyPrivateOperationProductionServerError('Production executor readiness checks failed')
  const executor = createCompanyPrivateProductionExecutor(config.executorConfigPath); const receiptStore = new CompanyPrivateOperationReceiptStore(pilot.stateDir); const testMode = Boolean(testOverride)
  let stopped = false
  const markStopped = () => { stopped = true; try { readiness(pilot.stateDir, config, 'stopped', null, null) } catch { try { unlinkSync(join(pilot.stateDir, 'production-canary-readiness.json')) } catch {} } }
  const runtimeEnabled = () => { try { requireEnabled(pilot.killSwitchPath) } catch (error) { markStopped(); if (server.listening) server.close(); throw error } }
  const server = createCompanyPrivateOperationHttpServer({ credentialProvider: () => { runtimeEnabled(); return readBearer(pilot.bearerCredentialPath) }, verificationKeyProvider: () => readPublicKey(pilot.publicVerificationKeyPath), expectedSigningKeyId: pilot.expectedSigningKeyId, transportSecurity: testMode ? 'loopback-test' : 'tailscale-wireguard', expectedClientAddress: testOverride?.expectedClientAddress ?? pilot.expectedClientAddress, expectedClientNodeId: 'mini', localExecutionIdentity: { workerId: config.workerId, nodeId: 'mac-studio', runId: config.runId }, nowMs: Date.now, receiptStore, recoverTerminalReceipt: (request) => { runtimeEnabled(); reconcileCompanyPrivateOperation({ stateDir: pilot.stateDir, resultDirectory: executorConfig.resultDirectory, journalDirectory: executorConfig.journalDirectory, operationId: request.operationId, workSpecDigest: request.workSpecDigest }) }, executor: async (request, permit) => { runtimeEnabled(); return await executor(request, permit) } })
  server.requestTimeout = 305_000; server.headersTimeout = 5_000; server.keepAliveTimeout = 1_000; server.maxRequestsPerSocket = 1
  const host = testOverride?.listenAddress ?? pilot.listenAddress; const port = testOverride?.listenPort ?? pilot.listenPort
  return { server, config, pilot, listen: () => new Promise<void>((resolve, reject) => { const fail = (error: Error) => { markStopped(); reject(error) }; server.once('error', fail); server.listen(port, host, () => { server.off('error', fail); try { const currentConfig = readConfig(configPath); const currentPilot = readCompanyPrivateOperationPilotConfig(currentConfig.pilotConfigPath); const currentExecutor = readCompanyPrivateProductionExecutorConfig(currentConfig.executorConfigPath); requireEnabled(currentPilot.killSwitchPath); const address = server.address(); const expectedAddress = testOverride?.expectedBoundAddress ?? host; const expectedPort = testOverride?.expectedBoundPort ?? (testMode ? (typeof address === 'object' && address ? address.port : -1) : port); if (canonicalJson(currentConfig as unknown as JsonValue) !== canonicalJson(config as unknown as JsonValue) || currentPilot.killSwitchPath !== pilot.killSwitchPath || !currentExecutor.productionExecutionEnabled || currentExecutor.killSwitchPath !== currentPilot.killSwitchPath || address === null || typeof address === 'string' || address.family !== 'IPv4' || address.address !== expectedAddress || address.port !== expectedPort || stopped) throw new CompanyPrivateOperationProductionServerError('Production server readiness checks failed'); readiness(pilot.stateDir, config, 'ready', address.address, address.port); resolve() } catch (error) { markStopped(); server.close(); reject(error) } }) }), close: () => new Promise<void>((resolve, reject) => { const finish = (error?: Error) => { markStopped(); error ? reject(error) : resolve() }; if (!server.listening) { finish(); return } server.close((error) => finish(error ?? undefined)) }) }
}

async function main(): Promise<void> { const path = process.env.COMPANY_PRIVATE_OPERATION_PRODUCTION_CONFIG?.trim(); if (!path) throw new CompanyPrivateOperationProductionServerError('COMPANY_PRIVATE_OPERATION_PRODUCTION_CONFIG is required'); const service = createCompanyPrivateOperationProductionService(path); await service.listen(); process.stdout.write(`${JSON.stringify({ service: 'company-private-operation-production-canary', automaticFailoverEnabled: false, schedulerEnabled: false })}\n`); const close = () => void service.close().finally(() => process.exit(0)); process.once('SIGTERM', close); process.once('SIGINT', close) }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(error instanceof Error ? error.message : 'Production server failed'); process.exitCode = 1 })
