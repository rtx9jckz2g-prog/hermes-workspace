export type FleetMotionPolicy = {
  animateWalking: boolean
  tweenPosition: boolean
}

export function fleetMotionPolicy(reducedMotion: boolean): FleetMotionPolicy {
  return {
    animateWalking: !reducedMotion,
    tweenPosition: !reducedMotion,
  }
}
