import type { FleetNodeId } from '@/lib/fleet-types'

export const RESERVE_CHARACTER_IDS = {
  mini: [
    'mini:atlas',
    'mini:mira',
    'mini:nox',
    'mini:piko',
    'mini:rowan',
    'mini:sol',
    'mini:kira',
    'mini:taro',
    'mini:luna',
    'mini:mei',
    'mini:theo',
    'mini:sora',
  ],
  'mac-studio': [
    'mac-studio:ada',
    'mac-studio:bram',
    'mac-studio:cleo',
    'mac-studio:dax',
    'mac-studio:emi',
    'mac-studio:finn',
    'mac-studio:gia',
    'mac-studio:hiro',
    'mac-studio:inez',
    'mac-studio:jules',
    'mac-studio:kai',
    'mac-studio:mara',
  ],
  ice: [
    'ice:nova',
    'ice:orion',
    'ice:petra',
    'ice:quin',
    'ice:rhea',
    'ice:vex',
    'ice:yuki',
    'ice:zane',
    'ice:aria',
    'ice:boris',
    'ice:ciel',
    'ice:dima',
  ],
} as const satisfies Record<FleetNodeId, ReadonlyArray<string>>

export type ReserveCharacterId =
  (typeof RESERVE_CHARACTER_IDS)[FleetNodeId][number]
export type ReserveAssignment = ReserveCharacterId | 'art-pending'

type FutureWorker = {
  id: string
  nodeId: FleetNodeId
}

function stableHash(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function assignReserveCharacters(
  workers: ReadonlyArray<FutureWorker>,
  previous: Readonly<Partial<Record<string, ReserveAssignment>>> = {},
): Record<string, ReserveAssignment> {
  const valid = new Set<string>(Object.values(RESERVE_CHARACTER_IDS).flat())
  const used = new Set<ReserveCharacterId>()
  const assignments: Partial<Record<string, ReserveAssignment>> = {}

  for (const worker of workers) {
    const assignment = previous[worker.id]
    if (
      assignment !== undefined &&
      assignment !== 'art-pending' &&
      valid.has(assignment) &&
      assignment.startsWith(`${worker.nodeId}:`) &&
      !used.has(assignment)
    ) {
      assignments[worker.id] = assignment
      used.add(assignment)
    }
  }

  for (const worker of [...workers].sort((left, right) =>
    left.id.localeCompare(right.id),
  )) {
    if (assignments[worker.id] !== undefined) continue
    const pool = RESERVE_CHARACTER_IDS[worker.nodeId]
    const start = stableHash(worker.id) % pool.length
    let selected: ReserveCharacterId | null = null
    for (let offset = 0; offset < pool.length; offset += 1) {
      const candidate = pool[(start + offset) % pool.length]
      if (!used.has(candidate)) {
        selected = candidate
        break
      }
    }
    assignments[worker.id] = selected ?? 'art-pending'
    if (selected) used.add(selected)
  }

  return assignments as Record<string, ReserveAssignment>
}

export function reserveTextureKey(
  characterId: ReserveCharacterId,
  pose: 'idle' | 'right',
): string {
  return `reserve-${characterId.replace(':', '-')}-${pose}`
}

export function reservePosePath(
  characterId: ReserveCharacterId,
  pose: 'idle' | 'front' | 'back' | 'left' | 'right' | 'computer',
): string {
  const [team, id] = characterId.split(':')
  return `/assets/fleet/reserve/${team}/${id}/${pose}.png`
}
