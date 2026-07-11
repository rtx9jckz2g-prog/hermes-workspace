import { isLeaseActive } from './company-host-lease'
import type { BoardHostControlState, BoardHostId } from './company-host-lease'

export type CompanyBoardHostEndpoint = {
  hostId: BoardHostId
  baseUrl: string
}

export type CompanyBoardHostHealth = {
  hostId: BoardHostId
  reachable: boolean
  checkedAt: string
}

export type CompanyBoardWriteTarget = {
  hostId: BoardHostId
  baseUrl: string
  leaseEpoch: number
  leaseExpiresAt: string
}

export type CompanyBoardRouteResolution = {
  schemaVersion: 1
  resolvedAt: string
  readCandidates: Array<CompanyBoardHostEndpoint>
  writeTarget: CompanyBoardWriteTarget | null
  reason:
    | 'lease-holder-ready'
    | 'lease-holder-unreachable'
    | 'lease-holder-endpoint-missing'
    | 'no-active-lease'
}

function validUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.username === '' &&
      url.password === '' &&
      url.pathname === '/' &&
      url.search === '' &&
      url.hash === ''
    )
  } catch {
    return false
  }
}

export class InvalidCompanyBoardResolverInputError extends Error {}

export function resolveCompanyBoardRoute(
  control: BoardHostControlState,
  endpoints: Array<CompanyBoardHostEndpoint>,
  health: Array<CompanyBoardHostHealth>,
  nowMs = Date.now(),
): CompanyBoardRouteResolution {
  const endpointMap = new Map<BoardHostId, CompanyBoardHostEndpoint>()
  for (const endpoint of endpoints) {
    if (!validUrl(endpoint.baseUrl) || endpointMap.has(endpoint.hostId)) {
      throw new InvalidCompanyBoardResolverInputError(
        'Company Board endpoints must be unique credential-free HTTP(S) base URLs',
      )
    }
    endpointMap.set(endpoint.hostId, endpoint)
  }

  const healthMap = new Map<BoardHostId, CompanyBoardHostHealth>()
  for (const observation of health) {
    if (
      !Number.isFinite(Date.parse(observation.checkedAt)) ||
      healthMap.has(observation.hostId)
    ) {
      throw new InvalidCompanyBoardResolverInputError(
        'Company Board health observations are invalid or duplicated',
      )
    }
    healthMap.set(observation.hostId, observation)
  }

  const lease = isLeaseActive(control.lease, nowMs) ? control.lease : null
  const preferredReadOrder: Array<BoardHostId> = lease
    ? [lease.holderId, lease.holderId === 'mac-studio' ? 'mini' : 'mac-studio']
    : ['mac-studio', 'mini']
  const readCandidates = preferredReadOrder.flatMap((hostId) => {
    const endpoint = endpointMap.get(hostId)
    return endpoint && healthMap.get(hostId)?.reachable ? [endpoint] : []
  })

  let reason: CompanyBoardRouteResolution['reason'] = 'no-active-lease'
  let writeTarget: CompanyBoardWriteTarget | null = null
  if (lease) {
    const endpoint = endpointMap.get(lease.holderId)
    if (!endpoint) {
      reason = 'lease-holder-endpoint-missing'
    } else if (!healthMap.get(lease.holderId)?.reachable) {
      reason = 'lease-holder-unreachable'
    } else {
      reason = 'lease-holder-ready'
      writeTarget = {
        hostId: lease.holderId,
        baseUrl: endpoint.baseUrl,
        leaseEpoch: lease.epoch,
        leaseExpiresAt: lease.expiresAt,
      }
    }
  }

  return {
    schemaVersion: 1,
    resolvedAt: new Date(nowMs).toISOString(),
    readCandidates,
    writeTarget,
    reason,
  }
}
