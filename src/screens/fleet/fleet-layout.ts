import type { FleetNodeId } from '@/lib/fleet-types'

type LayoutWorker = { id: string; nodeId: FleetNodeId }
export type FleetWorkerPosition = { x: number; y: number }

const ZONES: Record<
  FleetNodeId,
  { x: number; y: number; columns: number; columnGap: number; rowGap: number }
> = {
  mini: { x: 255, y: 174, columns: 5, columnGap: 64, rowGap: 66 },
  'mac-studio': { x: 370, y: 500, columns: 8, columnGap: 64, rowGap: 66 },
  ice: { x: 735, y: 174, columns: 5, columnGap: 64, rowGap: 66 },
}

/** Stable registry layout sized for the canonical roster plus each reserve pool. */
export function layoutFleetWorkers(
  workers: ReadonlyArray<LayoutWorker>,
): Record<string, FleetWorkerPosition> {
  const result: Record<string, FleetWorkerPosition> = {}

  for (const nodeId of ['mini', 'mac-studio', 'ice'] as const) {
    const zone = ZONES[nodeId]
    const nodeWorkers = workers
      .filter((worker) => worker.nodeId === nodeId)
      .sort((left, right) => left.id.localeCompare(right.id))
    nodeWorkers.forEach((worker, index) => {
      result[worker.id] = {
        x: zone.x + (index % zone.columns) * zone.columnGap,
        y: zone.y + Math.floor(index / zone.columns) * zone.rowGap,
      }
    })
  }

  return result
}
