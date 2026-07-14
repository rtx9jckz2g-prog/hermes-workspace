export type ProviderStatus =
  | 'ok'
  | 'missing_credentials'
  | 'auth_expired'
  | 'error'

export type UsageLine = {
  type: 'progress' | 'text' | 'badge'
  label: string
  used?: number
  limit?: number
  format?: 'percent' | 'dollars' | 'tokens'
  value?: string
  color?: string
  resetsAt?: string
}

export type ProviderUsageResult = {
  provider: string
  displayName: string
  status: ProviderStatus
  message?: string
  plan?: string
  lines: Array<UsageLine>
  updatedAt: number
}

export type ProviderUsageResponse = {
  ok: boolean
  updatedAt: number
  providers: Array<ProviderUsageResult>
  error?: string
}
