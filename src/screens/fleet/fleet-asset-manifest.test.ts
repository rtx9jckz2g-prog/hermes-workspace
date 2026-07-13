import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const publicFleet = join(process.cwd(), 'public/assets/fleet')

function filesBelow(directory: string): Array<string> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? filesBelow(path) : [path]
  })
}

describe('fleet runtime asset footprint', () => {
  it('keeps source masters and visual QA artifacts outside Vite public assets', () => {
    const relative = filesBelow(publicFleet).map((path) =>
      path.slice(publicFleet.length + 1),
    )
    expect(relative.some((path) => path.includes('/source/'))).toBe(false)
    expect(
      relative.some((path) => /(?:contact-sheet|qa\.(?:png|gif)$)/.test(path)),
    ).toBe(false)
  })

  it('ships only reserve poses used by the Phaser runtime', () => {
    const reservePngs = filesBelow(join(publicFleet, 'reserve')).filter(
      (path) => path.endsWith('.png'),
    )
    expect(reservePngs).toHaveLength(72)
    expect(
      reservePngs.every((path) => /\/(?:idle|right)\.png$/.test(path)),
    ).toBe(true)
  })
})
