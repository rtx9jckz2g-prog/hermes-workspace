import { validateCompanyEvent } from './company-event-spool'
import type { CompanyEventEnvelopeV1 } from '../lib/company-board-types'
import type { HostReplicaCheckpoint } from '../lib/company-host-failback'

export class CompanyEventReplicationError extends Error {}

export type CompanyEventReplicationPlan = {
  schemaVersion: 1
  authoritative: HostReplicaCheckpoint
  returning: HostReplicaCheckpoint
  pendingSyncCount: number
  missingEvents: Array<CompanyEventEnvelopeV1>
}

function validateHistory(
  label: 'Authoritative' | 'Returning',
  input: Array<CompanyEventEnvelopeV1>,
): Array<CompanyEventEnvelopeV1> {
  if (!Array.isArray(input)) {
    throw new CompanyEventReplicationError(`${label} event history must be an array`)
  }

  const seenEventIds = new Set<string>()
  let previousEpoch = 0
  return input.map((candidate, index) => {
    let event: CompanyEventEnvelopeV1
    try {
      event = validateCompanyEvent(candidate)
    } catch (error) {
      throw new CompanyEventReplicationError(
        `${label} event ${index + 1} is invalid: ${String(error)}`,
      )
    }

    const expectedSequence = index + 1
    if (event.sequence !== expectedSequence) {
      throw new CompanyEventReplicationError(
        `${label} event history must be contiguous from sequence 1`,
      )
    }
    if (event.hostEpoch < 1 || event.hostEpoch < previousEpoch) {
      throw new CompanyEventReplicationError(
        `${label} event history host epochs must be monotonic`,
      )
    }
    if (seenEventIds.has(event.eventId)) {
      throw new CompanyEventReplicationError(
        `${label} event history contains duplicate event IDs`,
      )
    }

    previousEpoch = event.hostEpoch
    seenEventIds.add(event.eventId)
    return event
  })
}

function checkpoint(
  hostId: HostReplicaCheckpoint['hostId'],
  history: Array<CompanyEventEnvelopeV1>,
  observedAt: string,
): HostReplicaCheckpoint {
  const last = history.at(-1)
  return {
    schemaVersion: 1,
    hostId,
    lastSequence: last?.sequence ?? 0,
    lastEventChecksum: last?.checksum ?? null,
    observedAt,
  }
}

export function planCompanyEventReplication(
  authoritativeInput: Array<CompanyEventEnvelopeV1>,
  returningInput: Array<CompanyEventEnvelopeV1>,
  observedAt: string,
): CompanyEventReplicationPlan {
  if (typeof observedAt !== 'string' || !Number.isFinite(Date.parse(observedAt))) {
    throw new CompanyEventReplicationError(
      'Replication observation timestamp is invalid',
    )
  }

  const authoritative = validateHistory('Authoritative', authoritativeInput)
  const returning = validateHistory('Returning', returningInput)
  if (returning.length > authoritative.length) {
    throw new CompanyEventReplicationError(
      'Returning event history is ahead of authoritative history',
    )
  }

  for (let index = 0; index < returning.length; index += 1) {
    const source = authoritative[index]
    const replica = returning[index]
    if (
      source.sequence !== replica.sequence ||
      source.eventId !== replica.eventId ||
      source.checksum !== replica.checksum
    ) {
      throw new CompanyEventReplicationError(
        `Returning event history diverges at sequence ${replica.sequence}`,
      )
    }
  }

  return {
    schemaVersion: 1,
    authoritative: checkpoint('mini', authoritative, observedAt),
    returning: checkpoint('mac-studio', returning, observedAt),
    pendingSyncCount: authoritative.length - returning.length,
    missingEvents: structuredClone(authoritative.slice(returning.length)),
  }
}
