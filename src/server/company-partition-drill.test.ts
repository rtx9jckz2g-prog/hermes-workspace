import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HostLeaseConflictError,
  HostWriteFencedError,
} from '../lib/company-host-lease'
import { getCompanyBoardPaths } from './company-board-paths'
import { CompanyEventWriter } from './company-event-writer'
import { CompanyHostControlStore } from './company-host-control-store'
import type { BoardHostId } from '../lib/company-host-lease'
import type { CompanyHostAuthority } from './company-event-writer'

class WitnessUnavailableError extends Error {}

class PartitionableWitness implements CompanyHostAuthority {
  connected = true

  constructor(private readonly store: CompanyHostControlStore) {}

  withAuthority<T>(
    hostId: BoardHostId,
    epoch: number,
    nowMs: number,
    operation: () => T,
  ): T {
    if (!this.connected) {
      throw new WitnessUnavailableError(
        'Authoritative Mini witness is unreachable; write denied',
      )
    }
    return this.store.withAuthority(hostId, epoch, nowMs, operation)
  }
}

function draft(actorId: string, nodeId: 'mac-studio' | 'mini', taskId: string) {
  return {
    eventType: 'task.created' as const,
    actorId,
    teamId: nodeId,
    nodeId,
    taskId,
    runId: 'run-partition-1',
    payload: {
      level: 'worker' as const,
      parentTaskId: null,
      source: 'recurring' as const,
      title: taskId,
    },
  }
}

describe('Mac primary to Mini failover partition drill', () => {
  it('never permits Mac and Mini writes in the same lease epoch', () => {
    const root = mkdtempSync(join(tmpdir(), 'company-partition-drill-'))
    const hostStore = new CompanyHostControlStore(
      getCompanyBoardPaths(root).hostControl,
    )
    hostStore.claim('mac-studio', 1_000, 5_000)

    const macWitness = new PartitionableWitness(hostStore)
    const miniWitness = new PartitionableWitness(hostStore)
    const macWriter = new CompanyEventWriter(root, macWitness, 'mac-studio', 1)
    expect(
      macWriter.append(draft('mac-pm', 'mac-studio', 'partition-mac'), 1_100),
    ).toMatchObject({ sequence: 1, hostEpoch: 1 })

    // Network partition: Mac cannot reach the authoritative Mini witness.
    macWitness.connected = false
    expect(() =>
      macWriter.append(
        draft('mac-pm', 'mac-studio', 'partition-denied'),
        2_000,
      ),
    ).toThrow(WitnessUnavailableError)

    // Mini cannot promote while Mac's epoch-1 lease is still active.
    expect(() => hostStore.claim('mini', 5_999, 5_000)).toThrow(
      HostLeaseConflictError,
    )

    // Only after expiry may Mini acquire epoch 2 and continue the sequence.
    hostStore.claim('mini', 6_001, 5_000)
    const miniWriter = new CompanyEventWriter(root, miniWitness, 'mini', 2)
    expect(
      miniWriter.append(draft('mini', 'mini', 'partition-mini'), 6_100),
    ).toMatchObject({
      sequence: 2,
      hostEpoch: 2,
      eventId: 'mini:2:2',
    })

    // Reconnected stale Mac is fenced by the authoritative epoch.
    macWitness.connected = true
    expect(() =>
      macWriter.append(draft('mac-pm', 'mac-studio', 'partition-stale'), 6_200),
    ).toThrow(HostWriteFencedError)
  })
})
