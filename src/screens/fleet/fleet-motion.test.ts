import { describe, expect, it } from 'vitest'
import { fleetMotionPolicy } from './fleet-motion'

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
})
