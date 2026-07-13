import { describe, expect, it } from 'vitest'
import { providerUsageWithTimeout } from './provider-usage'

describe('providerUsageWithTimeout', () => {
  it('returns fulfilled provider usage unchanged', async () => {
    const result = await providerUsageWithTimeout(Promise.resolve({
      provider: 'codex',
      displayName: 'Codex',
      status: 'ok' as const,
      lines: [],
      updatedAt: 1,
    }), 'codex', 'Codex', 20)
    expect(result).toMatchObject({ provider: 'codex', status: 'ok' })
  })

  it('fails one slow provider closed without blocking the aggregate', async () => {
    const result = await providerUsageWithTimeout(
      new Promise(() => {}),
      'claude',
      'Claude (OAuth)',
      5,
    )
    expect(result).toMatchObject({
      provider: 'claude',
      status: 'error',
      message: 'Usage request timed out',
      lines: [],
    })
  })
})
