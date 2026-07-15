import { describe, expect, it } from 'vitest'
import { layoutFleetWorkers } from './fleet-layout'
import {
  FLEET_ROOM_SAFE_CAPACITY,
  FLEET_ROOM_SAFE_SLOTS,
} from './fleet-visual-geometry'
import type { FleetNodeId } from '@/lib/fleet-types'

const workers = (nodeId: FleetNodeId, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${nodeId}-${String(index).padStart(2, '0')}`,
    nodeId,
  }))

describe('fleet worker layout', () => {
  it('places every worker in the authored safe-slot capacity uniquely', () => {
    const roster = (['mini', 'mac-studio', 'ice'] as const).flatMap((nodeId) =>
      workers(nodeId, FLEET_ROOM_SAFE_CAPACITY[nodeId]),
    )
    const layout = layoutFleetWorkers(roster)
    expect(Object.keys(layout)).toHaveLength(roster.length)

    for (const nodeId of ['mini', 'mac-studio', 'ice'] as const) {
      const positions = workers(nodeId, FLEET_ROOM_SAFE_CAPACITY[nodeId])
        .map((worker) => layout[worker.id])
        .filter(
          (position): position is NonNullable<typeof position> =>
            Boolean(position),
        )
      expect(positions).toHaveLength(FLEET_ROOM_SAFE_CAPACITY[nodeId])
      expect(new Set(positions.map(({ x, y }) => `${x},${y}`)).size).toBe(
        positions.length,
      )
      expect(positions).toEqual(FLEET_ROOM_SAFE_SLOTS[nodeId])
    }
  })

  it('is deterministic when registry order changes', () => {
    const roster = [
      ...workers('mini', FLEET_ROOM_SAFE_CAPACITY.mini),
      ...workers('ice', FLEET_ROOM_SAFE_CAPACITY.ice),
    ]
    expect(layoutFleetWorkers([...roster].reverse())).toEqual(
      layoutFleetWorkers(roster),
    )
  })

  it('omits room overflow instead of duplicating an occupied scene slot', () => {
    for (const nodeId of ['mini', 'mac-studio', 'ice'] as const) {
      const roster = workers(nodeId, FLEET_ROOM_SAFE_CAPACITY[nodeId] + 2)
      const layout = layoutFleetWorkers(roster)
      const visible = roster
        .map((worker) => layout[worker.id])
        .filter((position): position is NonNullable<typeof position> => Boolean(position))

      expect(Object.keys(layout)).toHaveLength(FLEET_ROOM_SAFE_CAPACITY[nodeId])
      expect(visible).toEqual(FLEET_ROOM_SAFE_SLOTS[nodeId])
      expect(layout[roster.at(-1)!.id]).toBeUndefined()
      expect(new Set(visible.map(({ x, y }) => `${x},${y}`)).size).toBe(
        visible.length,
      )
    }
  })
})
