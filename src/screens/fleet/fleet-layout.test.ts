import { describe, expect, it } from 'vitest'
import { layoutFleetWorkers } from './fleet-layout'
import type { FleetNodeId } from '@/lib/fleet-types'

const workers = (nodeId: FleetNodeId, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${nodeId}-${String(index).padStart(2, '0')}`,
    nodeId,
  }))

describe('fleet worker layout', () => {
  it('places the current roster plus reserve overflow without overlap', () => {
    const roster = [
      ...workers('mini', 18),
      ...workers('mac-studio', 18),
      ...workers('ice', 18),
    ]
    const layout = layoutFleetWorkers(roster)
    expect(Object.keys(layout)).toHaveLength(roster.length)

    const positions = Object.values(layout)
    for (let left = 0; left < positions.length; left += 1) {
      for (let right = left + 1; right < positions.length; right += 1) {
        const a = positions[left]
        const b = positions[right]
        expect(Math.abs(a.x - b.x) >= 56 || Math.abs(a.y - b.y) >= 60).toBe(
          true,
        )
      }
    }
  })

  it('is deterministic when registry order changes', () => {
    const roster = [...workers('mini', 10), ...workers('ice', 10)]
    expect(layoutFleetWorkers([...roster].reverse())).toEqual(
      layoutFleetWorkers(roster),
    )
  })
})
