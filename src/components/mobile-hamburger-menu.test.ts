import { describe, expect, it } from 'vitest'
import { MOBILE_HAMBURGER_NAV_ITEMS } from './mobile-hamburger-menu'

describe('mobile AI Fleet navigation', () => {
  it('exposes Fleet in the drawer without treating it as a bottom-tab alias', () => {
    const fleet = MOBILE_HAMBURGER_NAV_ITEMS.find((item) => item.id === 'fleet')
    expect(fleet).toMatchObject({ label: 'AI Fleet', to: '/fleet' })
    expect(fleet?.match('/fleet')).toBe(true)
    expect(fleet?.match('/fleet/agent/mini')).toBe(true)
    expect(fleet?.match('/swarm')).toBe(false)
  })
})
