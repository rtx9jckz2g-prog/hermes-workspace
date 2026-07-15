import { FLEET_ROOM_SAFE_SLOTS } from './fleet-visual-geometry'
import type { FleetWorkerPosition } from './fleet-visual-geometry'
import type { FleetNodeId } from '@/lib/fleet-types'

type LayoutWorker = { id: string; nodeId: FleetNodeId }
export type { FleetWorkerPosition } from './fleet-visual-geometry'

/** Stable registry layout anchored to the composed office's open floor. */
export function layoutFleetWorkers(
  workers: ReadonlyArray<LayoutWorker>,
): Partial<Record<string, FleetWorkerPosition>> {
  const result: Partial<Record<string, FleetWorkerPosition>> = {}

  for (const nodeId of ['mini', 'mac-studio', 'ice'] as const) {
    const slots = FLEET_ROOM_SAFE_SLOTS[nodeId]
    const nodeWorkers = workers
      .filter((worker) => worker.nodeId === nodeId)
      .sort((left, right) => left.id.localeCompare(right.id))
    nodeWorkers.slice(0, slots.length).forEach((worker, index) => {
      // The accessible roster can truthfully contain more workers than this
      // decorative room can safely show. Omit overflow rather than modulo it
      // onto an occupied foot point or through baked furniture.
      result[worker.id] = slots[index]
    })
  }

  return result
}
