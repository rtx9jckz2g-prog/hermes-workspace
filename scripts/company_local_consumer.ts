#!/usr/bin/env -S pnpm tsx
import { isLeaseActive } from '../src/lib/company-host-lease'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import { CompanyLocalIntentConsumer } from '../src/server/company-local-intent-consumer'
import { getStateDir } from '../src/server/workspace-state-dir'

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv.at(index + 1) : undefined
}

const stateDir = option('state-dir')?.trim() || getStateDir()
const ttlMs = Number(option('ttl-ms') || '120000')
if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000 || ttlMs > 600_000) {
  throw new Error('--ttl-ms must be an integer from 60000 to 600000')
}
const nowMs = Date.now()
const paths = getCompanyBoardPaths(stateDir)
const host = new CompanyHostControlStore(paths.hostControl)
const current = host.read()
let control
if (isLeaseActive(current.lease, nowMs)) {
  if (current.lease.holderId !== 'mini') {
    throw new Error('Active lease belongs to another host; Mini refuses takeover')
  }
  control = host.renew('mini', current.lease.epoch, nowMs, ttlMs)
} else {
  control = host.claim('mini', nowMs, ttlMs)
}
const lease = control.lease
if (!lease || lease.holderId !== 'mini') {
  throw new Error('Mini lease acquisition failed closed')
}
const result = new CompanyLocalIntentConsumer(stateDir, lease.epoch).drain(nowMs)
process.stdout.write(
  `${JSON.stringify({
    mode: 'mini-local-telemetry',
    leaseEpoch: lease.epoch,
    leaseExpiresAt: lease.expiresAt,
    ...result,
  })}\n`,
)
