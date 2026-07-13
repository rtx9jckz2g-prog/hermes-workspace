import type { CompanyWorkerRole } from '@/lib/company-board-types'
import type { FleetAgent, FleetNodeId } from '@/lib/fleet-types'

export type CompanyWorkerTexture =
  | 'mini-robot'
  | 'lpc-male'
  | 'lpc-sara'
  | `${FleetNodeId}-${CompanyWorkerRole}-lpc`

export const COMPANY_WORKER_TEXTURES: Array<
  `${FleetNodeId}-${CompanyWorkerRole}-lpc`
> = (['mini', 'mac-studio', 'ice'] as const).flatMap((team) =>
  (
    [
      'senior-pm',
      'pm',
      'developer',
      'reviewer',
      'qa',
      'researcher',
      'ops',
    ] as const
  ).map((role) => `${team}-${role}-lpc`),
)

const COMPANY_ROLES = new Set<CompanyWorkerRole>([
  'senior-pm',
  'pm',
  'developer',
  'reviewer',
  'qa',
  'researcher',
  'ops',
])

function isCompanyWorkerRole(role: string): role is CompanyWorkerRole {
  return COMPANY_ROLES.has(role as CompanyWorkerRole)
}

export function companyWorkerTexture(agent: FleetAgent): CompanyWorkerTexture {
  const id = `${agent.id} ${agent.label}`.toLowerCase()
  if (agent.id.toLowerCase() === 'mini') return 'mini-robot'
  if (isCompanyWorkerRole(agent.role)) {
    return `${agent.nodeId}-${agent.role}-lpc`
  }
  if (id.includes('ice') || id.includes('coordinator')) return 'lpc-sara'
  return 'lpc-male'
}

export function fallbackWorkerTexture(texture: CompanyWorkerTexture):
  | 'lpc-male'
  | 'lpc-sara'
  | 'mini-robot' {
  if (texture === 'mini-robot') return 'mini-robot'
  if (texture === 'lpc-sara') return 'lpc-sara'
  return 'lpc-male'
}
