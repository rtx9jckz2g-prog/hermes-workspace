import {
  assignReserveCharacters,
  reservePosePath,
  reserveTextureKey,
} from './reserve-character-pool'
import {
  companyWorkerTexture,
  isCanonicalWorkerId,
} from './company-worker-texture'
import type {
  ReserveAssignment,
  ReserveCharacterId,
} from './reserve-character-pool'
import type { CompanyWorkerTexture } from './company-worker-texture'
import type { FleetAgent } from '@/lib/fleet-types'

export type ReserveAsset = {
  characterId: ReserveCharacterId
  pose: 'idle' | 'right'
  key: string
  path: string
}

export type FleetAssetPlan = {
  assignments: Record<string, ReserveAssignment>
  canonicalTextures: Array<CompanyWorkerTexture>
  reserveAssets: Array<ReserveAsset>
}

export type FleetTextureChoice = {
  texture: string
  reserveCharacterId?: ReserveCharacterId
}

export function selectFleetTexture(
  agent: FleetAgent,
  assignments: Readonly<Partial<Record<string, ReserveAssignment>>>,
  pose: 'idle' | 'right',
  textureExists: (key: string) => boolean,
): FleetTextureChoice {
  if (isCanonicalWorkerId(agent.id)) {
    const requested = companyWorkerTexture(agent)
    return { texture: textureExists(requested) ? requested : 'lpc-male' }
  }
  const assignment = assignments[agent.id]
  if (!assignment || assignment === 'art-pending') {
    return { texture: 'art-pending' }
  }
  const texture = reserveTextureKey(assignment, pose)
  return textureExists(texture)
    ? { texture, reserveCharacterId: assignment }
    : { texture: 'art-pending' }
}

export function planFleetAssets(
  agents: ReadonlyArray<FleetAgent>,
  previous: Readonly<Partial<Record<string, ReserveAssignment>>> = {},
  alreadyLoaded: ReadonlySet<string> = new Set(),
): FleetAssetPlan {
  const canonicalTextures = Array.from(
    new Set(
      agents
        .filter((agent) => isCanonicalWorkerId(agent.id))
        .map((agent) => companyWorkerTexture(agent)),
    ),
  ).sort()
  const futureWorkers = agents
    .filter((agent) => !isCanonicalWorkerId(agent.id))
    .map(({ id, nodeId }) => ({ id, nodeId }))
  const assignments = assignReserveCharacters(futureWorkers, previous)
  const assignedCharacters = Array.from(
    new Set(
      Object.values(assignments).filter(
        (assignment): assignment is ReserveCharacterId =>
          assignment !== 'art-pending',
      ),
    ),
  ).sort()
  const reserveAssets = assignedCharacters.flatMap((characterId) =>
    (['idle', 'right'] as const)
      .map((pose) => ({
        characterId,
        pose,
        key: reserveTextureKey(characterId, pose),
        path: reservePosePath(characterId, pose),
      }))
      .filter((asset) => !alreadyLoaded.has(asset.key)),
  )

  return { assignments, canonicalTextures, reserveAssets }
}
