import { createHmac, timingSafeEqual } from 'node:crypto'
import type { BoardHostControlState } from '../lib/company-host-lease'

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256 = /^[a-f0-9]{64}$/
const RECEIPT_KEYS = [
  'authenticated',
  'automaticFailoverEnabled',
  'candidateHostId',
  'control',
  'expectedEpoch',
  'kind',
  'observedAt',
  'remoteDispatchEnabled',
  'requestId',
  'schemaVersion',
  'sequenceIssued',
  'signature',
  'simulated',
  'sourceOnly',
  'writeEnabled',
]
const CONTROL_KEYS = ['lastEpoch', 'lease', 'schemaVersion']
const LEASE_KEYS = [
  'epoch',
  'expiresAt',
  'holderId',
  'issuedAt',
  'lastRenewedAt',
  'schemaVersion',
]
const trustedReceipts = new WeakSet<object>()
declare const TRUSTED_WITNESS_RECEIPT: unique symbol

export type CompanyWitnessFailoverReceipt = {
  schemaVersion: 1
  kind: 'company-witness-failover-receipt'
  requestId: string
  candidateHostId: 'mini'
  expectedEpoch: number
  observedAt: string
  authenticated: true
  sourceOnly: true
  simulated: true
  writeEnabled: false
  sequenceIssued: false
  automaticFailoverEnabled: false
  remoteDispatchEnabled: false
  control: BoardHostControlState
  signature: string
}

export type TrustedCompanyWitnessFailoverReceipt =
  CompanyWitnessFailoverReceipt & {
    readonly [TRUSTED_WITNESS_RECEIPT]: true
  }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: ReadonlyArray<string>,
): boolean {
  const actual = Object.keys(value).sort()
  const keys = [...expected].sort()
  return (
    actual.length === keys.length &&
    actual.every((key, index) => key === keys[index])
  )
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value
}

function validCredential(value: string): boolean {
  const bytes = Buffer.byteLength(value)
  return bytes >= 16 && bytes <= 256
}

export function validateExactCompanyHostControlState(
  input: unknown,
): BoardHostControlState {
  if (
    !isRecord(input) ||
    !hasExactKeys(input, CONTROL_KEYS) ||
    input.schemaVersion !== 1 ||
    !Number.isSafeInteger(input.lastEpoch) ||
    (input.lastEpoch as number) < 0
  ) {
    throw new Error('Host control state must have exact valid keys')
  }
  if (input.lease === null) {
    return {
      schemaVersion: 1,
      lastEpoch: input.lastEpoch as number,
      lease: null,
    }
  }
  if (!isRecord(input.lease) || !hasExactKeys(input.lease, LEASE_KEYS)) {
    throw new Error('Host lease must have exact keys')
  }
  const lease = input.lease
  if (
    lease.schemaVersion !== 1 ||
    (lease.holderId !== 'mini' && lease.holderId !== 'mac-studio') ||
    !Number.isSafeInteger(lease.epoch) ||
    (lease.epoch as number) < 1 ||
    lease.epoch !== input.lastEpoch ||
    !isCanonicalTimestamp(lease.issuedAt) ||
    !isCanonicalTimestamp(lease.lastRenewedAt) ||
    !isCanonicalTimestamp(lease.expiresAt) ||
    Date.parse(lease.issuedAt) > Date.parse(lease.lastRenewedAt) ||
    Date.parse(lease.lastRenewedAt) >= Date.parse(lease.expiresAt)
  ) {
    throw new Error('Host lease timestamps or authority are invalid')
  }
  return {
    schemaVersion: 1,
    lastEpoch: input.lastEpoch as number,
    lease: {
      schemaVersion: 1,
      holderId: lease.holderId,
      epoch: lease.epoch as number,
      issuedAt: lease.issuedAt,
      lastRenewedAt: lease.lastRenewedAt,
      expiresAt: lease.expiresAt,
    },
  }
}

function sign(
  receipt: Omit<CompanyWitnessFailoverReceipt, 'signature'>,
  credential: string,
): string {
  return createHmac('sha256', credential)
    .update(JSON.stringify(receipt))
    .digest('hex')
}

function validateUnsignedReceipt(
  input: Record<string, unknown>,
): Omit<CompanyWitnessFailoverReceipt, 'signature'> | null {
  let control: BoardHostControlState
  try {
    control = validateExactCompanyHostControlState(input.control)
  } catch {
    return null
  }
  if (
    input.schemaVersion !== 1 ||
    input.kind !== 'company-witness-failover-receipt' ||
    typeof input.requestId !== 'string' ||
    !IDENTIFIER.test(input.requestId) ||
    input.candidateHostId !== 'mini' ||
    !Number.isSafeInteger(input.expectedEpoch) ||
    (input.expectedEpoch as number) < 1 ||
    input.expectedEpoch !== control.lastEpoch ||
    !isCanonicalTimestamp(input.observedAt) ||
    input.authenticated !== true ||
    input.sourceOnly !== true ||
    input.simulated !== true ||
    input.writeEnabled !== false ||
    input.sequenceIssued !== false ||
    input.automaticFailoverEnabled !== false ||
    input.remoteDispatchEnabled !== false
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    kind: 'company-witness-failover-receipt',
    requestId: input.requestId,
    candidateHostId: 'mini',
    expectedEpoch: input.expectedEpoch,
    observedAt: input.observedAt,
    authenticated: true,
    sourceOnly: true,
    simulated: true,
    writeEnabled: false,
    sequenceIssued: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
    control,
  }
}

export function createCompanyWitnessFailoverReceipt(input: {
  requestId: string
  candidateHostId: 'mini'
  expectedEpoch: number
  observedAt: string
  control: unknown
  credential: string
}): CompanyWitnessFailoverReceipt {
  if (!validCredential(input.credential)) {
    throw new Error('Witness receipt credential is unavailable or invalid')
  }
  const unsignedInput: Record<string, unknown> = {
    schemaVersion: 1,
    kind: 'company-witness-failover-receipt',
    requestId: input.requestId,
    candidateHostId: input.candidateHostId,
    expectedEpoch: input.expectedEpoch,
    observedAt: input.observedAt,
    authenticated: true,
    sourceOnly: true,
    simulated: true,
    writeEnabled: false,
    sequenceIssued: false,
    automaticFailoverEnabled: false,
    remoteDispatchEnabled: false,
    control: input.control,
  }
  const unsigned = validateUnsignedReceipt(unsignedInput)
  if (!unsigned) throw new Error('Invalid witness failover receipt input')
  return { ...unsigned, signature: sign(unsigned, input.credential) }
}

export function verifyCompanyWitnessFailoverReceipt(
  input: unknown,
  credential: string,
): TrustedCompanyWitnessFailoverReceipt | null {
  if (
    !validCredential(credential) ||
    !isRecord(input) ||
    !hasExactKeys(input, RECEIPT_KEYS) ||
    typeof input.signature !== 'string' ||
    !SHA256.test(input.signature)
  ) {
    return null
  }
  const unsigned = validateUnsignedReceipt(input)
  if (!unsigned) return null
  const expected = Buffer.from(sign(unsigned, credential), 'hex')
  const actual = Buffer.from(input.signature, 'hex')
  if (!timingSafeEqual(actual, expected)) return null
  const verified = structuredClone(unsigned)
  if (verified.control.lease) Object.freeze(verified.control.lease)
  Object.freeze(verified.control)
  const receipt = Object.freeze({
    ...verified,
    signature: input.signature,
  }) as TrustedCompanyWitnessFailoverReceipt
  trustedReceipts.add(receipt)
  return receipt
}

export function isTrustedCompanyWitnessFailoverReceipt(
  input: unknown,
): input is TrustedCompanyWitnessFailoverReceipt {
  return isRecord(input) && trustedReceipts.has(input)
}
