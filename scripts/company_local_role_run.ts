import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { getCompanyBoardPaths } from '../src/server/company-board-paths'
import { CompanyEventWriter } from '../src/server/company-event-writer'
import { CompanyHostControlStore } from '../src/server/company-host-control-store'
import {
  CompanyRoleRunReceiptAdapter,
  validateCompanyRoleRunSequence,
  validateCompanyRoleWrapperProvenance,
} from '../src/server/company-role-run-receipt'

function usage(): never {
  throw new Error('Usage: company_local_role_run --state-dir <temp-dir> --receipts-dir <dir> --provenance <json> --output <temp-json>')
}

function parseArgs(argv: Array<string>): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    const value = argv[index + 1]
    if (!key.startsWith('--') || !value) usage()
    parsed[key.slice(2)] = value
  }
  if (Object.keys(parsed).sort().join(',') !== 'output,provenance,receipts-dir,state-dir') usage()
  return parsed
}

function assertUnderTemp(path: string, field: string): string {
  const absolute = resolve(path)
  if (!isAbsolute(absolute)) throw new Error(`${field} must be absolute`)
  const allowedRoots = [resolve(tmpdir()), resolve('/tmp'), resolve('/private/tmp')]
  const isAllowed = allowedRoots.some((root) => {
    const fromRoot = relative(root, absolute)
    return fromRoot === '' || (!fromRoot.startsWith('..') && !isAbsolute(fromRoot))
  })
  if (!isAllowed) {
    throw new Error(`${field} must be under an OS temporary directory`)
  }
  return absolute
}

function assertAbsolute(path: string, field: string): string {
  const absolute = resolve(path)
  if (!isAbsolute(absolute)) throw new Error(`${field} must be absolute`)
  return absolute
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
}

function sha256(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex')
}

const args = parseArgs(process.argv.slice(2))
const stateDir = assertUnderTemp(args['state-dir'], 'state-dir')
const receiptsDir = assertAbsolute(args['receipts-dir'], 'receipts-dir')
const provenancePath = assertAbsolute(args.provenance, 'provenance')
const output = assertUnderTemp(args.output, 'output')
const receiptFiles = readdirSync(receiptsDir).filter((name) => name.endsWith('.json')).sort()
if (receiptFiles.length !== 12) throw new Error('exactly 12 ordered role receipt files are required')

const parsedReceipts = receiptFiles.map((name) => {
  const bytes = readFileSync(resolve(receiptsDir, name))
  if (bytes.length > 8 * 1024) throw new Error(`${name} exceeds receipt size limit`)
  return { name, parsed: JSON.parse(bytes.toString('utf8')) as unknown }
})
const validatedReceipts = validateCompanyRoleRunSequence(
  parsedReceipts.map(({ parsed }) => parsed),
)
const receipts = parsedReceipts.map(({ name }, index) => ({
  name,
  receipt: validatedReceipts[index],
}))
const provenanceBytes = readFileSync(provenancePath)
if (provenanceBytes.length > 32 * 1024) throw new Error('wrapper provenance exceeds size limit')
const provenance = validateCompanyRoleWrapperProvenance(
  JSON.parse(provenanceBytes.toString('utf8')) as unknown,
  validatedReceipts,
)

const paths = getCompanyBoardPaths(stateDir)
const hostStore = new CompanyHostControlStore(paths.hostControl)
const now = Date.now()
hostStore.claim('mac-studio', now, 30_000)
const adapter = new CompanyRoleRunReceiptAdapter(stateDir)
adapter.emitSequence(receipts.map(({ receipt }) => receipt), provenance)
const writer = new CompanyEventWriter(stateDir, hostStore, 'mac-studio', 1)
const events = adapter.ingest(writer, now + 1_000)
if (events.length !== 20) throw new Error('real role run must produce exactly 20 authoritative events')
const actors = new Set(events.map((event) => event.actorId))
for (const required of ['mini', 'builder-mini', 'reviewer-mini', 'researcher-mini', 'qa-mini', 'km-mini']) {
  if (!actors.has(required)) throw new Error(`missing authoritative actor ${required}`)
}
const finalEvent = events.at(-1)
if (finalEvent?.actorId !== 'mini' || finalEvent.eventType !== 'review.approved' || finalEvent.payload.stage !== 'mini') {
  throw new Error('real role run lacks Mini final approval')
}
const historyBeforeReplay = readFileSync(paths.eventHistory, 'utf8').trim().split('\n').length
adapter.emitSequence(receipts.map(({ receipt }) => receipt), provenance)
const replayEvents = adapter.ingest(writer, now + 2_000)
const replay = replayEvents.find((event) => event.actorId === 'researcher-mini')
const historyAfterReplay = readFileSync(paths.eventHistory, 'utf8').trim().split('\n').length
if (replayEvents.length !== 20 || !replay || historyBeforeReplay !== historyAfterReplay) {
  throw new Error('idempotent replay proof failed')
}

const evidence = {
  schema: 'mini-real-role-run-evidence.v1',
  fixture: false,
  boardWriteEnabled: false,
  remoteDispatch: false,
  taskId: receipts[0].receipt.taskId,
  runId: receipts[0].receipt.runId,
  wrapperProvenance: {
    executionCount: provenance.executions.length,
    sha256: sha256(provenance),
  },
  receiptCount: receipts.length,
  eventCount: events.length,
  actors: [...actors].sort(),
  finalEvent: {
    eventId: finalEvent.eventId,
    actorId: finalEvent.actorId,
    eventType: finalEvent.eventType,
    stage: finalEvent.payload.stage,
  },
  replay: {
    eventId: replay.eventId,
    sequence: replay.sequence,
    historyLengthBefore: historyBeforeReplay,
    historyLengthAfter: historyAfterReplay,
  },
  receipts: receipts.map(({ name, receipt }) => ({
    name,
    receiptId: receipt.receiptId,
    workerId: receipt.workerId,
    step: receipt.step,
    artifactRefs: receipt.artifactRefs,
    receiptSha256: sha256(receipt),
  })),
}
mkdirSync(dirname(output), { recursive: true })
writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
process.stdout.write(`${JSON.stringify({ status: 'passed', output, evidenceSha256: sha256(evidence) })}\n`)
