import { describe, expect, it } from 'vitest'
import { planFleetAssets, selectFleetTexture } from './fleet-assets'
import type { FleetAgent } from '@/lib/fleet-types'

const agent = (id: string, nodeId: FleetAgent['nodeId']): FleetAgent => ({
  id,
  nodeId,
  label: id,
  role: 'worker',
  runtime: 'test',
  model: 'test',
  provider: 'test',
  activity: 'idle',
  currentTaskId: null,
  capabilities: [],
  lastSeen: null,
})

describe('fleet asset planning', () => {
  it('preloads present canonical workers and only assigned reserve poses', () => {
    const plan = planFleetAssets([
      agent('mini', 'mini'),
      agent('future-a', 'ice'),
    ])

    expect(plan.canonicalTextures).toEqual(['worker-mini-lpc'])
    expect(plan.reserveAssets).toHaveLength(2)
    expect(plan.reserveAssets.map((asset) => asset.pose)).toEqual([
      'idle',
      'right',
    ])
    expect(
      plan.reserveAssets.every(
        (asset) => asset.characterId === plan.assignments['future-a'],
      ),
    ).toBe(true)
    expect(plan.reserveAssets).not.toHaveLength(72)
  })

  it('returns only newly required textures when the registry grows', () => {
    const initial = planFleetAssets([agent('future-a', 'ice')])
    const grown = planFleetAssets(
      [agent('future-a', 'ice'), agent('future-b', 'ice')],
      initial.assignments,
      new Set(initial.reserveAssets.map((asset) => asset.key)),
    )

    expect(grown.reserveAssets).toHaveLength(2)
    expect(
      new Set(grown.reserveAssets.map((asset) => asset.characterId)),
    ).toEqual(new Set([grown.assignments['future-b']]))
  })

  it('exposes canonical textures added after the initial registry snapshot', () => {
    const initial = planFleetAssets([agent('future-a', 'ice')])
    const grown = planFleetAssets([
      agent('future-a', 'ice'),
      agent('mini', 'mini'),
    ])

    expect(initial.canonicalTextures).toEqual([])
    expect(grown.canonicalTextures).toEqual(['worker-mini-lpc'])
  })

  it('falls back safely when an assigned reserve texture failed to load', () => {
    const future = agent('future-a', 'ice')
    const plan = planFleetAssets([future])
    const assigned = plan.assignments[future.id]
    expect(assigned).not.toBe('art-pending')

    expect(
      selectFleetTexture(future, plan.assignments, 'idle', () => false),
    ).toEqual({ texture: 'art-pending' })
  })
})
