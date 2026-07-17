import { describe, expect, it } from 'vitest'
import {
  createCompanyWitnessFailoverReceipt,
  isTrustedCompanyWitnessFailoverReceipt,
  validateExactCompanyHostControlState,
  verifyCompanyWitnessFailoverReceipt,
} from './company-witness-failover-receipt'

const KEY = 'host007-witness-test-key'
const NOW = 101_000

function control() {
  return {
    schemaVersion: 1 as const,
    lastEpoch: 7,
    lease: {
      schemaVersion: 1 as const,
      holderId: 'mac-studio' as const,
      epoch: 7,
      issuedAt: new Date(10_000).toISOString(),
      lastRenewedAt: new Date(80_000).toISOString(),
      expiresAt: new Date(100_000).toISOString(),
    },
  }
}

function receipt() {
  return createCompanyWitnessFailoverReceipt({
    requestId: 'host007-receipt',
    candidateHostId: 'mini',
    expectedEpoch: 7,
    observedAt: new Date(NOW).toISOString(),
    control: control(),
    credential: KEY,
  })
}

describe('trusted Company witness failover receipt', () => {
  it('authenticates one exact HMAC-bound receipt into an opaque runtime object', () => {
    const signed = receipt()
    const trusted = verifyCompanyWitnessFailoverReceipt(signed, KEY)
    expect(trusted).toMatchObject({
      kind: 'company-witness-failover-receipt',
      requestId: 'host007-receipt',
      expectedEpoch: 7,
      authenticated: true,
      sourceOnly: true,
      simulated: true,
      writeEnabled: false,
      sequenceIssued: false,
      automaticFailoverEnabled: false,
      remoteDispatchEnabled: false,
      signature: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(isTrustedCompanyWitnessFailoverReceipt(trusted)).toBe(true)
    expect(receipt().signature).toBe(signed.signature)
    const reordered = Object.fromEntries(Object.entries(signed).reverse())
    expect(verifyCompanyWitnessFailoverReceipt(reordered, KEY)).not.toBeNull()
    expect(Object.isFrozen(trusted)).toBe(true)
    expect(Object.isFrozen(trusted?.control)).toBe(true)
    expect(Object.isFrozen(trusted?.control.lease)).toBe(true)
  })

  it('does not trust caller-crafted or cloned receipts', () => {
    const signed = receipt()
    expect(isTrustedCompanyWitnessFailoverReceipt(signed)).toBe(false)
    const trusted = verifyCompanyWitnessFailoverReceipt(signed, KEY)
    expect(trusted).not.toBeNull()
    expect(isTrustedCompanyWitnessFailoverReceipt(structuredClone(trusted))).toBe(
      false,
    )
  })

  it.each([
    ['wrong credential', (value: any) => value, 'different-witness-key'],
    ['tampered request', (value: any) => ({ ...value, requestId: 'tampered' }), KEY],
    ['tampered control', (value: any) => ({
      ...value,
      control: { ...value.control, lastEpoch: 8 },
    }), KEY],
    ['tampered signature', (value: any) => ({ ...value, signature: '0'.repeat(64) }), KEY],
    ['unknown key', (value: any) => ({ ...value, extra: true }), KEY],
  ])('rejects %s', (_name, mutate, credential) => {
    expect(verifyCompanyWitnessFailoverReceipt(mutate(receipt()), credential)).toBeNull()
  })

  it('rejects unsafe capability claims even with a recomputed producer input boundary', () => {
    const signed = receipt() as unknown as Record<string, unknown>
    for (const [field, value] of [
      ['authenticated', false],
      ['sourceOnly', false],
      ['simulated', false],
      ['writeEnabled', true],
      ['sequenceIssued', true],
      ['automaticFailoverEnabled', true],
      ['remoteDispatchEnabled', true],
    ] as const) {
      expect(
        verifyCompanyWitnessFailoverReceipt({ ...signed, [field]: value }, KEY),
      ).toBeNull()
    }
  })

  it('strictly rejects unknown control fields and invalid timestamp ordering', () => {
    expect(() =>
      validateExactCompanyHostControlState({ ...control(), extra: true }),
    ).toThrow(/exact.*keys/)
    expect(() =>
      validateExactCompanyHostControlState({
        ...control(),
        lease: { ...control().lease, extra: true },
      }),
    ).toThrow(/exact.*keys/)
    expect(() =>
      validateExactCompanyHostControlState({
        ...control(),
        lease: {
          ...control().lease,
          lastRenewedAt: new Date(100_000).toISOString(),
        },
      }),
    ).toThrow(/timestamps/)
  })

  it('rejects weak credentials, noncanonical timestamps and epoch mismatch', () => {
    expect(() =>
      createCompanyWitnessFailoverReceipt({
        requestId: 'host007-receipt',
        candidateHostId: 'mini',
        expectedEpoch: 7,
        observedAt: new Date(NOW).toISOString(),
        control: control(),
        credential: 'short',
      }),
    ).toThrow(/credential/)
    expect(() =>
      createCompanyWitnessFailoverReceipt({
        requestId: 'host007-receipt',
        candidateHostId: 'mini',
        expectedEpoch: 7,
        observedAt: '1970-01-01T00:01:41Z',
        control: control(),
        credential: KEY,
      }),
    ).toThrow(/receipt input/)
    expect(() =>
      createCompanyWitnessFailoverReceipt({
        requestId: 'host007-receipt',
        candidateHostId: 'mini',
        expectedEpoch: 6,
        observedAt: new Date(NOW).toISOString(),
        control: control(),
        credential: KEY,
      }),
    ).toThrow(/receipt input/)
  })
})
