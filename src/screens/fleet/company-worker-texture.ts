import type { FleetAgent } from '@/lib/fleet-types'

export const WORKER_TEXTURE_BY_ID = {
  mini: 'worker-mini-lpc',
  'builder-mini': 'worker-builder-mini-lpc',
  'reviewer-mini': 'worker-reviewer-mini-lpc',
  'qa-mini': 'worker-qa-mini-lpc',
  'researcher-mini': 'worker-researcher-mini-lpc',
  'km-mini': 'worker-km-mini-lpc',
  'mac-pm': 'worker-mac-pm-lpc',
  'codex-mac': 'worker-codex-mac-lpc',
  'ollama-mac': 'worker-ollama-mac-lpc',
  ice: 'worker-ice-lpc',
  'ice-page-ops': 'worker-ice-page-ops-lpc',
  'codex-ice': 'worker-codex-ice-lpc',
} as const

export type CanonicalWorkerId = keyof typeof WORKER_TEXTURE_BY_ID
export type WorkerTexture = (typeof WORKER_TEXTURE_BY_ID)[CanonicalWorkerId]
export type CompanyWorkerTexture =
  | WorkerTexture
  | 'lpc-male'
  | 'lpc-sara'

export const COMPANY_WORKER_TEXTURES = Object.values(WORKER_TEXTURE_BY_ID)

export function isCanonicalWorkerId(id: string): id is CanonicalWorkerId {
  return id in WORKER_TEXTURE_BY_ID
}

export function companyWorkerTexture(agent: FleetAgent): CompanyWorkerTexture {
  if (isCanonicalWorkerId(agent.id)) return WORKER_TEXTURE_BY_ID[agent.id]
  const identity = `${agent.id} ${agent.label}`.toLowerCase()
  if (identity.includes('ice') || identity.includes('coordinator')) return 'lpc-sara'
  return 'lpc-male'
}

export function fallbackWorkerTexture(texture: CompanyWorkerTexture):
  | 'lpc-male'
  | 'lpc-sara' {
  return texture === 'lpc-sara' ? 'lpc-sara' : 'lpc-male'
}
