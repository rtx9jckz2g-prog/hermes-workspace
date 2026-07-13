import { describe, expect, it } from 'vitest'
import {
  RESERVE_CHARACTER_IDS,
  assignReserveCharacters,
  reservePosePath,
} from './reserve-character-pool'
import type { FleetNodeId } from '@/lib/fleet-types'

function workers(team: FleetNodeId, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${team}-future-${String(index + 1).padStart(2, '0')}`,
    nodeId: team,
  }))
}

describe('reserve character pool', () => {
  it('contains 36 unique reserve identities split evenly by team', () => {
    const all = Object.values(RESERVE_CHARACTER_IDS).flat()
    expect(all).toHaveLength(36)
    expect(new Set(all).size).toBe(36)
    expect(RESERVE_CHARACTER_IDS.mini).toHaveLength(12)
    expect(RESERVE_CHARACTER_IDS['mac-studio']).toHaveLength(12)
    expect(RESERVE_CHARACTER_IDS.ice).toHaveLength(12)
  })

  it('assigns every available character once and never duplicates it', () => {
    const future = [
      ...workers('mini', 12),
      ...workers('mac-studio', 12),
      ...workers('ice', 12),
    ]
    const assigned = assignReserveCharacters(future)
    const values = Object.values(assigned)
    expect(values).toHaveLength(36)
    expect(values).not.toContain('art-pending')
    expect(new Set(values).size).toBe(36)
  })

  it('fails visibly instead of silently reusing art after a team pool is full', () => {
    const assigned = assignReserveCharacters(workers('mini', 13))
    expect(Object.values(assigned).filter((value) => value === 'art-pending')).toHaveLength(1)
    expect(new Set(Object.values(assigned).filter((value) => value !== 'art-pending')).size).toBe(12)
  })

  it('preserves existing worker assignments across registry reordering', () => {
    const initialWorkers = workers('ice', 4)
    const initial = assignReserveCharacters(initialWorkers)
    const reordered = assignReserveCharacters([...initialWorkers].reverse(), initial)
    expect(reordered).toEqual(initial)
  })

  it('builds stable public paths for lossless pose assets', () => {
    expect(reservePosePath('mac-studio:ada', 'idle')).toBe(
      '/assets/fleet/reserve/mac-studio/ada/idle.png',
    )
  })
})
