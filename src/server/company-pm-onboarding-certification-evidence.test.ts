import { describe, expect, it } from 'vitest'
import {
  loadBundledPmOnboardingCertifications,
  verifyBundledPmOnboardingCertifications,
} from './company-pm-onboarding-certification-evidence'

const OWNER_APPROVED_SET_SHA256 =
  'd7fc0a2d539d92c67a27d2ab1631b6ecf505e3828cfdb1aea429cf8b07412b9f'
const OWNER_APPROVAL_REF = 'remote-ack:mini-owner-telegram-20260715'

describe('bundled PM-002 onboarding evidence', () => {
  it('loads the owner-approved exact certification set', () => {
    expect([...loadBundledPmOnboardingCertifications().entries()]).toEqual([
      ['mini', '2026-07-15T11:14:20.000Z'],
      ['mac-pm', '2026-07-15T11:14:20.000Z'],
      ['ice', '2026-07-15T11:14:20.000Z'],
    ])
  })

  it('verifies the owner-pinned set, observation registry, identities, and three receipts', () => {
    const certifications = verifyBundledPmOnboardingCertifications(
      OWNER_APPROVED_SET_SHA256,
      OWNER_APPROVAL_REF,
    )

    expect([...certifications.entries()]).toEqual([
      ['mini', '2026-07-15T11:14:20.000Z'],
      ['mac-pm', '2026-07-15T11:14:20.000Z'],
      ['ice', '2026-07-15T11:14:20.000Z'],
    ])
  })

  it('rejects an unapproved or altered certification-set digest', () => {
    expect(() =>
      verifyBundledPmOnboardingCertifications(
        '0'.repeat(64),
        OWNER_APPROVAL_REF,
      ),
    ).toThrow('does not match owner trust anchor')
  })

  it('rejects a non-owner observation even when it is a real evidence handle', () => {
    expect(() =>
      verifyBundledPmOnboardingCertifications(
        OWNER_APPROVED_SET_SHA256,
        'remote-ack:mac-pm-hermes-20260715',
      ),
    ).toThrow('owner approval reference does not match trust anchor')
  })

  it('rejects an invented owner approval handle', () => {
    expect(() =>
      verifyBundledPmOnboardingCertifications(
        OWNER_APPROVED_SET_SHA256,
        'remote-ack:mini-owner-telegram-invented',
      ),
    ).toThrow('owner approval reference does not match trust anchor')
  })
})
