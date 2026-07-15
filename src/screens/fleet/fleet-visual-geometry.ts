import type { FleetNodeId } from '@/lib/fleet-types'

export type FleetWorkerPosition = { x: number; y: number }

/** Match the composed office's baked characters without dominating the props. */
export const SCENE_WORKER_VISUAL_HEIGHT = 42
export const SCENE_GROUND_OFFSET_Y = 0
export const SCENE_WORKER_SHADOW_SIZE = { width: 26, height: 6 } as const
export const SCENE_WORKER_SELECTION_RING_SIZE = { width: 34, height: 9 } as const
export const SCENE_WORKER_NAME_OFFSET_Y = -52

/**
 * Normalize each texture by its longest source edge so its rendered footprint
 * is at most 42×42. Inspector previews intentionally use their own size.
 */
export function sceneWorkerScale(sourceWidth: number, sourceHeight: number): number {
  return SCENE_WORKER_VISUAL_HEIGHT / Math.max(sourceWidth, sourceHeight)
}

/** Lower foot points render in front of higher ones in the flat background. */
export function sceneWorkerDepth(footY: number): number {
  return footY
}

/**
 * Foot anchors only. These points were sampled from unobstructed floor/rug areas
 * in the 1240×720 baked office; they deliberately avoid desks, walls, baked people,
 * and the Mac Studio center table. The finite slots represent each room's readable
 * capacity, not an invitation to overlap later workers onto the same floor point.
 */
export const FLEET_ROOM_SAFE_SLOTS: Record<
  FleetNodeId,
  ReadonlyArray<FleetWorkerPosition>
> = {
  mini: [
    { x: 350, y: 191 },
    { x: 400, y: 191 },
    { x: 450, y: 191 },
    { x: 350, y: 270 },
    { x: 400, y: 270 },
    { x: 450, y: 270 },
  ],
  ice: [
    { x: 775, y: 245 },
    { x: 835, y: 245 },
    { x: 895, y: 245 },
    // The requested 805,285 foot point overlaps 775,245 at 42×42; offset by
    // 2px horizontally and 4px vertically to preserve a 2px rendered gap.
    { x: 807, y: 289 },
    { x: 867, y: 289 },
    { x: 927, y: 289 },
  ],
  'mac-studio': [
    { x: 450, y: 625 },
    { x: 510, y: 625 },
    { x: 730, y: 625 },
    { x: 790, y: 625 },
    { x: 470, y: 580 },
    { x: 770, y: 580 },
  ],
}

export const FLEET_ROOM_SAFE_CAPACITY: Record<FleetNodeId, number> = {
  mini: FLEET_ROOM_SAFE_SLOTS.mini.length,
  'mac-studio': FLEET_ROOM_SAFE_SLOTS['mac-studio'].length,
  ice: FLEET_ROOM_SAFE_SLOTS.ice.length,
}
