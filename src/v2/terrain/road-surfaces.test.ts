import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, type PathV2 } from '@sceneweave/core'
import { compileColliders } from './colliders.js'
import { createTerrainProvider } from './provider.js'

function wilderness() {
  const file = new URL('../../../public/assets/home-scenes/projects/wilderness.sceneweave2.zip', import.meta.url)
  return parseWorldBlueprint(strFromU8(unzipSync(readFileSync(file))['world.json']))
}

const approachPoints: [number, number][] = [
  [30.87, 20.75], [30.998, 20.17], [38.65, 20.75], [38.502, 21.33], [19.674, 17.6], [19.074, 17.501],
]

describe('terrain road ends', () => {
  it('classifies the width of the wilderness bridge and door approaches without changing ground or bridge physics', () => {
    const view = filterWorldForAudience(wilderness(), 'player')
    const terrain = createTerrainProvider(view)
    const centered = createTerrainProvider(view, { centered: true })
    const withoutRoads = { ...view, paths: view.paths.filter(path => path.kind !== 'road') }
    const original = createTerrainProvider(withoutRoads)
    const { x, y, width, height } = view.boundsMm
    const offsetX = (x + width / 2) / 1000, offsetZ = (y + height / 2) / 1000
    for (const [x, z] of approachPoints) {
      expect(terrain.getSurfaceType(x, z), `${x}, ${z}`).toBe('road')
      expect(centered.getSurfaceType(x - offsetX, z - offsetZ)).toBe('road')
      expect(terrain.getGroundHeightAt(x, z)).toBe(original.getGroundHeightAt(x, z))
      expect(terrain.getHeightAt(x, z)).toBe(original.getHeightAt(x, z))
      expect(terrain.isInsidePlayable(x, z)).toBe(original.isInsidePlayable(x, z))
    }
    for (const x of [31.004, 34.8, 38.496]) {
      expect(terrain.getSurfaceType(x, 20.75)).toBe('bridge')
      expect(terrain.isInsidePlayable(x, 20.75)).toBe(true)
    }
    expect(terrain.getSurfaceType(34.8, 22.1)).toBe('water')
    expect(terrain.isInsidePlayable(34.8, 22.1)).toBe(false)
    expect(compileColliders(view)).toEqual(compileColliders(withoutRoads))
  })

  it('keeps ordinary road caps without connecting to hidden bridges or unrevealed doors', () => {
    const doc = wilderness()
    for (const path of doc.paths) if (path.kind === 'bridge') path.visibility = 'gm'
    for (const wall of doc.walls) for (const opening of wall.openings) {
      opening.secret = true
      opening.revealed = false
    }
    const gm = createTerrainProvider(filterWorldForAudience(doc, 'gm'))
    const player = createTerrainProvider(filterWorldForAudience(doc, 'player'))
    for (const [x, z] of approachPoints.filter((_, i) => i % 2)) {
      expect(gm.getSurfaceType(x, z)).toBe('road')
      expect(player.getSurfaceType(x, z)).toBe('ground')
    }
    expect(player.getSurfaceType(30.87, 20.75)).toBe('road')
    expect(player.getSurfaceType(19.674, 17.6)).toBe('road')
  })

  it('retains round, repeated endpoints and leaves water beneath the expanded projection impassable', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    const floorId = doc.floors[0].id
    doc.terrainAreas.push({ id: 'pool', floorId, kind: 'water', visibility: 'public', material: 'water-stream', priority: 1, elevationMm: -700,
      polygonMm: [{ x: 2000, y: 4000 }, { x: 2800, y: 4000 }, { x: 2800, y: 6000 }, { x: 2000, y: 6000 }] })
    doc.paths.push({ id: 'road', floorId, kind: 'road', elevationMm: 0, widthMm: 1400, material: 'path-gravel', visibility: 'public',
      centerlineMm: [{ x: 3000, y: 5000 }, { x: 3000, y: 5000 }, { x: 6000, y: 5000 }, { x: 6000, y: 5000 }] })
    const terrain = createTerrainProvider(filterWorldForAudience(doc, 'player'))
    expect(terrain.getSurfaceType(2.36, 5.14)).toBe('road')
    expect(terrain.getHeightAt(2.36, 5.14)).toBe(-0.7)
    expect(terrain.isInsidePlayable(2.36, 5.14)).toBe(false)
    expect(terrain.getSurfaceType(2.29, 5.35)).toBe('water')
    expect(terrain.getSurfaceType(6.65, 5.34)).toBe('road')
    expect(terrain.getSurfaceType(6.72, 5.35)).toBe('ground')
  })

  it.each([
    { x: 5100, y: 6000, elevationMm: 0 },
    { x: 5297, y: 7000, elevationMm: 0 },
    { x: 5297, y: 6000, elevationMm: 300 },
  ])('keeps a gap before the bridge outside the distance, alignment or elevation limits (%j)', end => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    const common = { floorId: doc.floors[0].id, material: 'path-gravel', visibility: 'public' } as const
    const bridge: PathV2 = { ...common, id: 'bridge', kind: 'bridge', elevationMm: 0, widthMm: 1650,
      centerlineMm: [{ x: 6000, y: 6000 }, { x: 9000, y: 6000 }] }
    const road: PathV2 = { ...common, id: 'road', kind: 'road', elevationMm: end.elevationMm, widthMm: 1400,
      centerlineMm: [{ x: 1500, y: end.y }, { x: end.x, y: end.y }] }
    doc.paths.push(road, bridge)
    const terrain = createTerrainProvider(filterWorldForAudience(doc, 'player'))
    expect(terrain.getSurfaceType(5.998, 5.42)).toBe('ground')
  })
})
