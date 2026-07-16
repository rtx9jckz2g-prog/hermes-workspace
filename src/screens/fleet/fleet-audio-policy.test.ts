import { describe, expect, it } from 'vitest'
import {
  FLEET_AUDIO_STORAGE_KEY,
  FleetAudioCueSelector,
  authoritativeFleetAudioTasks,
  readFleetAudioMuted,
  writeFleetAudioMuted,
} from './fleet-audio-policy'
import type { FleetTask, FleetTaskStatus } from '@/lib/fleet-types'
import type { CompanyTask } from '@/lib/company-board-types'

function task(
  id: string,
  status: FleetTaskStatus,
  updatedAt: string | null = '2026-07-16T05:00:00.000Z',
): FleetTask {
  return {
    id,
    title: `Task ${id}`,
    status,
    assignee: 'builder-mini',
    createdBy: 'mini',
    nodeId: 'mini',
    updatedAt,
  }
}

describe('FleetAudioCueSelector', () => {
  it('derives evidence only from explicit authoritative Company tasks', () => {
    const companyTask = {
      id: 'board-task',
      title: 'Board truth',
      status: 'mini_review',
      updatedAt: '2026-07-16T05:00:00.000Z',
    } as CompanyTask
    expect(authoritativeFleetAudioTasks([companyTask])).toEqual([
      {
        id: 'board-task',
        title: 'Board truth',
        status: 'review',
        updatedAt: '2026-07-16T05:00:00.000Z',
      },
    ])
  })

  it('emits nothing for an unchanged snapshot and prioritizes simultaneous failures', () => {
    const selector = new FleetAudioCueSelector()
    const previous = [task('a', 'in_progress'), task('b', 'in_progress')]
    expect(selector.select(previous, previous, 10_000)).toBeNull()

    const cue = selector.select(
      previous,
      [
        task('a', 'review', '2026-07-16T05:01:00.000Z'),
        task('b', 'failed', '2026-07-16T05:01:00.000Z'),
      ],
      11_000,
    )
    expect(cue).toMatchObject({
      kind: 'failure',
      label: 'Task failed',
      visualEquivalent: 'Task b: failed',
    })
  })

  it('deduplicates unchanged evidence and applies a global cooldown', () => {
    const selector = new FleetAudioCueSelector()
    const previous = [task('a', 'in_progress')]
    const first = [task('a', 'blocked', '2026-07-16T05:01:00.000Z')]
    expect(selector.select(previous, first, 10_000)?.kind).toBe('blocked')
    expect(selector.select(first, first, 11_000)).toBeNull()

    const second = [
      ...first,
      task('b', 'review', '2026-07-16T05:02:00.000Z'),
    ]
    expect(selector.select(first, second, 12_000)).toBeNull()
    expect(
      selector.select(
        first,
        [task('a', 'blocked'), task('b', 'blocked', '2026-07-16T05:03:00.000Z')],
        16_000,
      )?.kind,
    ).toBe('blocked')
  })

  it('does not cue metadata-only updates when authoritative status is unchanged', () => {
    const selector = new FleetAudioCueSelector()
    expect(
      selector.select(
        [task('a', 'review', '2026-07-16T05:01:00.000Z')],
        [task('a', 'review', '2026-07-16T05:02:00.000Z')],
        10_000,
      ),
    ).toBeNull()
  })

  it('uses locale-independent task ID ordering for equal-priority candidates', () => {
    const selector = new FleetAudioCueSelector()
    const selected = selector.select(
      [task('b', 'in_progress'), task('a', 'in_progress')],
      [
        task('b', 'failed', '2026-07-16T05:02:00.000Z'),
        task('a', 'failed', '2026-07-16T05:02:00.000Z'),
      ],
      10_000,
    )
    expect(selected?.id.startsWith('a:')).toBe(true)
  })

  it('orders supplementary and BMP task IDs by Unicode code point', () => {
    const selector = new FleetAudioCueSelector()
    const bmp = '\uE000'
    const supplementary = '😀'
    const selected = selector.select(
      [task(supplementary, 'in_progress'), task(bmp, 'in_progress')],
      [
        task(supplementary, 'failed', '2026-07-16T05:02:00.000Z'),
        task(bmp, 'failed', '2026-07-16T05:02:00.000Z'),
      ],
      10_000,
    )
    expect(selected?.id.startsWith(bmp)).toBe(true)
  })

  it('does not map backlog, todo, cancelled or timestamp-free states to sound', () => {
    const selector = new FleetAudioCueSelector()
    expect(
      selector.select(
        [],
        [task('a', 'todo'), task('b', 'cancelled'), task('c', 'backlog')],
        10_000,
      ),
    ).toBeNull()
    expect(selector.select([], [task('x', 'failed', null)], 20_000)).toBeNull()
  })
})

describe('fleet audio mute persistence', () => {
  it('fails closed to muted and persists explicit changes', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    }
    expect(readFleetAudioMuted(storage)).toBe(true)
    writeFleetAudioMuted(storage, false)
    expect(values.get(FLEET_AUDIO_STORAGE_KEY)).toBe('false')
    expect(readFleetAudioMuted(storage)).toBe(false)
    expect(
      readFleetAudioMuted({
        getItem: () => {
          throw new Error('blocked')
        },
        setItem: () => undefined,
      }),
    ).toBe(true)
  })
})
