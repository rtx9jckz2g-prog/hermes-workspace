import { describe, expect, it, vi } from 'vitest'
import { enterFleetFullscreen } from './fleet-fullscreen'

describe('Fleet fullscreen', () => {
  it('requests fullscreen and restores trigger focus after exit', async () => {
    const focus = vi.fn()
    const trigger = { focus } as never
    const requestFullscreen = vi.fn().mockResolvedValue(undefined)
    const listeners = new Map<string, () => void>()
    const documentLike = {
      fullscreenElement: {},
      addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
      removeEventListener: vi.fn(),
    }
    await enterFleetFullscreen({ requestFullscreen } as never, trigger, documentLike as never)
    expect(requestFullscreen).toHaveBeenCalledOnce()
    documentLike.fullscreenElement = null as never
    listeners.get('fullscreenchange')?.()
    expect(focus).toHaveBeenCalledOnce()
  })
})
