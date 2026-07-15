import { describe, expect, it } from 'vitest'
import {
  FLEET_ROOM_SAFE_CAPACITY,
  FLEET_ROOM_SAFE_SLOTS,
  SCENE_GROUND_OFFSET_Y,
  SCENE_WORKER_NAME_OFFSET_Y,
  SCENE_WORKER_SELECTION_RING_SIZE,
  SCENE_WORKER_SHADOW_SIZE,
  SCENE_WORKER_VISUAL_HEIGHT,
  sceneWorkerDepth,
  sceneWorkerScale,
} from './fleet-visual-geometry'

describe('fleet visual geometry', () => {
  it('bounds canonical frames and wide reserve art to a 48px scene footprint', () => {
    expect(sceneWorkerScale(64, 64)).toBe(48 / 64)
    expect(sceneWorkerScale(196, 196) * 196).toBe(SCENE_WORKER_VISUAL_HEIGHT)
    const wideReserve = { width: 235, height: 177 }
    const scale = sceneWorkerScale(wideReserve.width, wideReserve.height)
    expect(wideReserve.width * scale).toBe(SCENE_WORKER_VISUAL_HEIGHT)
    expect(wideReserve.height * scale).toBeLessThanOrEqual(
      SCENE_WORKER_VISUAL_HEIGHT,
    )
    expect(SCENE_WORKER_VISUAL_HEIGHT).toBe(48)
  })

  it('keeps scene affordances within the calibrated footprint', () => {
    expect(SCENE_GROUND_OFFSET_Y).toBe(0)
    expect(SCENE_WORKER_SHADOW_SIZE).toEqual({ width: 30, height: 7 })
    expect(SCENE_WORKER_SELECTION_RING_SIZE).toEqual({ width: 38, height: 10 })
    expect(SCENE_WORKER_NAME_OFFSET_Y).toBeLessThan(-SCENE_WORKER_VISUAL_HEIGHT)
    expect(sceneWorkerDepth(242)).toBeGreaterThan(sceneWorkerDepth(188))
  })

  it('keeps every authored foot slot inside its room floor and outside the Mac table', () => {
    for (const slot of FLEET_ROOM_SAFE_SLOTS.mini) {
      expect(slot.x).toBeGreaterThanOrEqual(350)
      expect(slot.x).toBeLessThanOrEqual(450)
      expect(slot.y).toBeGreaterThanOrEqual(191)
      expect(slot.y).toBeLessThanOrEqual(270)
    }
    for (const slot of FLEET_ROOM_SAFE_SLOTS.ice) {
      expect(slot.x).toBeGreaterThanOrEqual(775)
      expect(slot.x).toBeLessThanOrEqual(927)
      expect(slot.y).toBeGreaterThanOrEqual(245)
      expect(slot.y).toBeLessThanOrEqual(299)
    }
    for (const slot of FLEET_ROOM_SAFE_SLOTS['mac-studio']) {
      expect(slot.x).toBeGreaterThanOrEqual(450)
      expect(slot.x).toBeLessThanOrEqual(790)
      expect(slot.y).toBeGreaterThanOrEqual(570)
      expect(slot.y).toBeLessThanOrEqual(625)
      expect(slot.x >= 570 && slot.x <= 670 && slot.y >= 545 && slot.y <= 610).toBe(
        false,
      )
    }
  })

  it('keeps every room slot 48px footprint non-overlapping', () => {
    for (const slots of Object.values(FLEET_ROOM_SAFE_SLOTS)) {
      for (let left = 0; left < slots.length; left += 1) {
        for (let right = left + 1; right < slots.length; right += 1) {
          const a = slots[left]
          const b = slots[right]
          expect(
            Math.abs(a.x - b.x) >= SCENE_WORKER_VISUAL_HEIGHT ||
              Math.abs(a.y - b.y) >= SCENE_WORKER_VISUAL_HEIGHT,
          ).toBe(true)
        }
      }
    }
  })

  it('declares capacities that match unique authored slots', () => {
    for (const nodeId of ['mini', 'mac-studio', 'ice'] as const) {
      const slots = FLEET_ROOM_SAFE_SLOTS[nodeId]
      expect(FLEET_ROOM_SAFE_CAPACITY[nodeId]).toBe(slots.length)
      expect(new Set(slots.map(({ x, y }) => `${x},${y}`)).size).toBe(slots.length)
    }
  })
})
