import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type OpeningV2, type WallV2 } from '@sceneweave/core'
import { compileColliders } from './colliders.js'
import { lightReach } from './light-reach.js'

function makeWall(openings: OpeningV2[]): WallV2 {
  return {
    id: 'w',
    floorId: 'ground',
    startMm: { x: 2000, y: -3000 },
    endMm: { x: 2000, y: 3000 },
    thicknessMm: 200,
    heightMm: 2700,
    elevationMm: 0,
    style: 'tavern-masonry',
    roomIds: [],
    blocksSight: true,
    blocksMovement: true,
    openings,
  }
}

describe('opening style sight and movement rules', () => {
  it('lets light pass through archway, iron-bars, and unshuttered windows, but blocks shuttered closed windows', () => {
    const base: OpeningV2 = {
      id: 'o', wallId: 'w', kind: 'door', centerOffsetMm: 3000, widthMm: 1200,
      sillMm: 0, heightMm: 2200, state: 'closed', locked: false, secret: false, revealed: false,
    }
    const ray = (opening: OpeningV2) => lightReach({ walls: [makeWall([opening])] })({ x: 0, y: 0 }, 4000, 64)[0]

    expect(ray(base)).toBeLessThan(2500)
    expect(ray({ ...base, style: 'archway' })).toBe(4000)
    expect(ray({ ...base, style: 'iron-bars' })).toBe(4000)
    expect(ray({ ...base, style: 'glass' })).toBe(4000)
    expect(ray({ ...base, kind: 'window', style: 'mullion' })).toBe(4000)
    expect(ray({ ...base, kind: 'window', style: 'shuttered', state: 'closed' })).toBeLessThan(2500)
    expect(ray({ ...base, kind: 'window', style: 'shuttered', state: 'open' })).toBe(4000)
    expect(ray({ ...base, state: 'closed', blocksSight: false })).toBe(4000)
  })

  it('respects archway passability and blocksMovement overrides in colliders', () => {
    const doc = createBlankWorld({ theme: 'indoor' })
    doc.walls.push(makeWall([
      {
        id: 'arch', wallId: 'w', kind: 'door', style: 'archway', centerOffsetMm: 1500, widthMm: 1000,
        sillMm: 0, heightMm: 2200, state: 'closed', locked: false, secret: false, revealed: false,
      },
      {
        id: 'bars', wallId: 'w', kind: 'door', style: 'iron-bars', centerOffsetMm: 3500, widthMm: 1000,
        sillMm: 0, heightMm: 2200, state: 'closed', locked: false, secret: false, revealed: false,
      },
      {
        id: 'vault-window', wallId: 'w', kind: 'window', centerOffsetMm: 5000, widthMm: 1000,
        sillMm: 900, heightMm: 1000, state: 'open', locked: false, secret: false, revealed: false, blocksMovement: false,
      },
    ]))
    const boxes = compileColliders(filterWorldForAudience(doc, 'player'))
    const hitsAtZ = (z: number) => boxes.filter(b => b.minX <= 2 && b.maxX >= 2 && b.minZ <= z && b.maxZ >= z)
    // Archway center at y=-1500 -> z=-1.5 is passable even when state is closed
    expect(hitsAtZ(-1.5)).toEqual([])
    // Iron bars center at y=500 -> z=0.5 blocks movement
    expect(hitsAtZ(0.5)[0]?.tag).toBe('door')
    // Window with blocksMovement: false at y=2000 -> z=2.0 is passable
    expect(hitsAtZ(2)).toEqual([])
  })
})
