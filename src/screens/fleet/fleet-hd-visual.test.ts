import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import provenance from '../../../public/assets/fleet/hd/ASSET-PROVENANCE.json'

const root = process.cwd()
const digest = (path: string) =>
  createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex')

describe('HD AI Office visual contract', () => {
  it('ships a small, deterministic flattened runtime background', () => {
    const runtime = provenance.runtime
    expect(runtime.width).toBe(1240)
    expect(runtime.height).toBe(720)
    expect(runtime.fileBytes).toBeLessThan(200_000)
    expect(statSync(resolve(root, runtime.path)).size).toBe(runtime.fileBytes)
    expect(digest(runtime.path)).toBe(runtime.sha256)
    expect(digest(provenance.source.path)).toBe(provenance.source.sha256)
  })

  it('keeps generated art free of baked operational claims', () => {
    expect(provenance.policy.bakedDynamicText).toBe(false)
    expect(provenance.policy.bakedOperationalState).toBe(false)
    expect(provenance.policy.runtimeNetworkFetch).toBe(false)
  })

  it('uses smooth antialiased rendering instead of coarse pixel scaling', () => {
    const source = readFileSync(
      resolve(root, 'src/screens/fleet/fleet-game.tsx'),
      'utf8',
    )
    expect(source).toContain("'/assets/fleet/hd/ai-office-hd-bg.webp'")
    expect(source).toContain('pixelArt: false')
    expect(source).toContain('antialias: true')
    expect(source).toContain("'image-rendering', 'auto'")
    expect(source).not.toContain('pixelArt: true')
  })

  it('uses room-focused native-scale mobile panning without duplicate room banners', () => {
    const source = readFileSync(
      resolve(root, 'src/screens/fleet/fleet-game.tsx'),
      'utf8',
    )
    expect(source).toContain("compactViewport ? `${GAME_WIDTH}px` : '100%'")
    expect(source).toContain('roomCenterX[selectedNodeId] * worldScale')
    expect(source).toContain('roomCenterY[selectedNodeId] * worldScale')
    expect(source).toContain('h-[380px]')
    expect(source).toContain('if (!compactViewport)')
  })
})
