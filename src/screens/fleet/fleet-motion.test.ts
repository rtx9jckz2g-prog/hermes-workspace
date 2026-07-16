import { describe, expect, it } from 'vitest'
import {
  fleetActivityForCompanyState,
  fleetAgentVisualPolicy,
  fleetMotionPolicy,
} from './fleet-motion'

describe('fleet motion policy', () => {
  it('allows walking animation and position tweens by default', () => {
    expect(fleetMotionPolicy(false)).toEqual({
      animateWalking: true,
      tweenPosition: true,
    })
  })

  it('disables both walking animation and position tweens for reduced motion', () => {
    expect(fleetMotionPolicy(true)).toEqual({
      animateWalking: false,
      tweenPosition: false,
    })
  })

  it('derives review and rework from the assigned Company task state', () => {
    expect(fleetActivityForCompanyState('working', 'review_requested')).toBe(
      'reviewing',
    )
    expect(fleetActivityForCompanyState('working', 'pm_review')).toBe(
      'reviewing',
    )
    expect(fleetActivityForCompanyState('working', 'mini_review')).toBe(
      'reviewing',
    )
    expect(fleetActivityForCompanyState('working', 'rework')).toBe('reworking')
  })

  it('maps worker heartbeat states without inventing activity', () => {
    expect(fleetActivityForCompanyState('ready', null)).toBe('idle')
    expect(fleetActivityForCompanyState('resting', null)).toBe('resting')
    expect(fleetActivityForCompanyState('blocked', null)).toBe('blocked')
    expect(fleetActivityForCompanyState('needs_onboarding', null)).toBe(
      'unknown',
    )
    expect(fleetActivityForCompanyState('offline', 'rework')).toBe('offline')
    expect(fleetActivityForCompanyState('resting', 'pm_review')).toBe('resting')
    expect(fleetActivityForCompanyState('ready', 'review_requested')).toBe('idle')
  })

  it('uses truthful state labels and animates only work or movement evidence', () => {
    expect(fleetAgentVisualPolicy('working', false)).toEqual({
      pose: 'computer',
      animateSprite: true,
      alpha: 1,
      stateLabel: 'WORK',
    })
    expect(fleetAgentVisualPolicy('reworking', false)).toMatchObject({
      pose: 'computer',
      animateSprite: true,
      stateLabel: 'REWORK',
    })
    expect(fleetAgentVisualPolicy('reviewing', false)).toMatchObject({
      pose: 'idle',
      animateSprite: false,
      stateLabel: 'REVIEW',
    })
    expect(fleetAgentVisualPolicy('resting', false)).toMatchObject({
      pose: 'idle',
      animateSprite: false,
      stateLabel: 'REST',
    })
    expect(fleetAgentVisualPolicy('blocked', false)).toMatchObject({
      pose: 'idle',
      animateSprite: false,
      alpha: 0.45,
      stateLabel: 'BLOCKED',
    })
    expect(fleetAgentVisualPolicy('idle', false).stateLabel).toBeNull()
    expect(fleetAgentVisualPolicy('unknown', false).stateLabel).toBeNull()
  })

  it('freezes sprite animation while retaining state truth for reduced motion', () => {
    expect(fleetAgentVisualPolicy('working', true)).toMatchObject({
      pose: 'computer',
      animateSprite: false,
      stateLabel: 'WORK',
    })
    expect(fleetAgentVisualPolicy('reworking', true)).toMatchObject({
      pose: 'computer',
      animateSprite: false,
      stateLabel: 'REWORK',
    })
    expect(fleetAgentVisualPolicy('walking', true)).toMatchObject({
      pose: 'walk',
      animateSprite: false,
      stateLabel: 'MOVING',
    })
  })
})
