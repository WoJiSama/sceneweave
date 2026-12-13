import { describe, expect, it } from 'vitest'
import { createBlankWorld, parseWorldBlueprint, pointInPolygonMm, wallLengthMm, WorldStore, type BuildingStamp } from '@sceneweave/core'
import { buildCatalogHouse, canPlaceCatalogHouse, HOUSE_CATALOG_SIZE } from './house-catalog.js'
import { createSeededRng } from './rng.js'

const radices = [5, 4, 4, 3, 3, 3, 3, 3, 3, 3, 2, 3, 8, 8, 4]
const place = { floorId: 'ground', originMm: { x: 0, y: 0 } }

function physicalSignature(stamp: BuildingStamp) {
  const [a, b, c] = stamp.room.polygonMm
  const { wallHeightMm, wallStyle } = stamp.room
  const { roof, openings } = stamp
  return JSON.stringify([b.x - a.x, c.y - b.y, wallHeightMm, wallStyle, roof, openings])
}

function indexForCombination(combination: number): number {
  // 265,402,987 is the inverse of 1,000,003 modulo the size of the catalog.
  return Number(BigInt(combination) * 265_402_987n % BigInt(HOUSE_CATALOG_SIZE))
}

describe('numbered medieval houses', () => {
  it('assigns 268,738,560 combinations whose individual choices have different physical signatures', () => {
    expect(HOUSE_CATALOG_SIZE).toBe(268_738_560)
    expect(1_000_003n * 265_402_987n % BigInt(HOUSE_CATALOG_SIZE)).toBe(1n)
    let stride = 1
    for (const radix of radices) {
      const choices = Array.from({ length: radix }, (_, digit) =>
        buildCatalogHouse(indexForCombination(stride * digit), place))
      expect(new Set(choices.map(physicalSignature)).size).toBe(radix)
      stride *= radix
    }
    expect(stride).toBe(HOUSE_CATALOG_SIZE)
  })

  it('samples different physical houses with safe, non-overlapping openings and an interior chimney position', () => {
    const rng = createSeededRng(12)
    const indices = new Set([0, 1, 199_999_999, 200_000_000, HOUSE_CATALOG_SIZE - 2, HOUSE_CATALOG_SIZE - 1])
    for (let i = 0; i < 1600; i++) indices.add(rng.int(0, HOUSE_CATALOG_SIZE - 1))
    // The narrowest building frontage with the widest, furthest-left door and largest front windows.
    indices.add(indexForCombination(2 * 58_320 + 174_960 + 2 * 349_920))
    const signatures = new Set<string>()
    for (const index of indices) {
      const stamp = buildCatalogHouse(index, place)
      signatures.add(physicalSignature(stamp))
      const { room: { polygonMm, wallHeightMm }, roof, openings } = stamp
      if (roof.chimneyPositionMm) expect(pointInPolygonMm(roof.chimneyPositionMm, polygonMm)).toBe(true)
      expect(openings.filter(opening => opening.kind === 'door')).toHaveLength(1)
      expect(openings[0].centerOffsetMm).toBeLessThan((polygonMm[1].x - polygonMm[0].x) / 2)
      for (let edgeIndex = 0; edgeIndex < 4; edgeIndex++) {
        const length = wallLengthMm({ startMm: polygonMm[edgeIndex], endMm: polygonMm[(edgeIndex + 1) % 4] })
        const wallOpenings = openings.filter(opening => opening.edgeIndex === edgeIndex).sort((a, b) => a.centerOffsetMm - b.centerOffsetMm)
        let end = 150
        for (const opening of wallOpenings) {
          expect(Object.values(opening).filter(value => typeof value === 'number').every(Number.isSafeInteger)).toBe(true)
          expect(opening.centerOffsetMm - opening.widthMm / 2).toBeGreaterThan(end)
          end = opening.centerOffsetMm + opening.widthMm / 2
          expect(end).toBeLessThan(length - 150)
          expect(opening.sillMm + opening.heightMm).toBeLessThan(wallHeightMm!)
        }
      }
    }
    expect(signatures.size).toBe(indices.size)
  })

  it('replays exactly, rejects invalid indices and rotates around the same center in each direction', () => {
    const index = 226_735_992
    const placement = { ...place, originMm: { x: 2890, y: -124 }, layerId: 'houses', visibility: 'gm' as const }
    const unrotated = buildCatalogHouse(index, placement)
    expect(unrotated).toEqual(buildCatalogHouse(index, placement))
    expect(unrotated.room).toMatchObject({ layerId: 'houses', visibility: 'gm', floorId: 'ground' })
    const turns = [0, 1, 2, 3] as const
    for (const quarterTurns of turns) {
      const rotated = buildCatalogHouse(index, { ...placement, quarterTurns })
      const { x, y } = placement.originMm
      const [a, b, c] = rotated.room.polygonMm
      expect({ x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }).toEqual(placement.originMm)
      expect([a.y < y && b.y === a.y, a.x > x && b.x === a.x, a.y > y && b.y === a.y, a.x < x && b.x === a.x][quarterTurns]).toBe(true)
      expect(rotated.openings).toEqual(unrotated.openings)
      expect(rotated.facade).toEqual(unrotated.facade)
    }
    expect(() => buildCatalogHouse(-1, place)).toThrow(RangeError)
    expect(() => buildCatalogHouse(HOUSE_CATALOG_SIZE, place)).toThrow(RangeError)
    expect(() => buildCatalogHouse(1.5, place)).toThrow(RangeError)
    expect(() => buildCatalogHouse(0, { ...place, originMm: { x: Number.MAX_SAFE_INTEGER, y: 0 } })).toThrow(RangeError)
  })

  it('lets the entrance meet a road and rejects blocked access, encroaching eaves, and private sites', () => {
    const doc = createBlankWorld({ theme: 'outdoor' })
    const floorId = doc.floors[0].id
    const stamp = buildCatalogHouse(0, { floorId, originMm: { x: 9000, y: 8000 } })
    doc.paths.push({ id: 'street', kind: 'road', floorId, centerlineMm: [{ x: 0, y: 5000 }, { x: 18_000, y: 5000 }],
      widthMm: 1000, elevationMm: 0, material: 'path-cobble', visibility: 'public' })
    expect(canPlaceCatalogHouse(doc, stamp)).toBe(true)
    doc.paths[0].widthMm = 1400
    expect(canPlaceCatalogHouse(doc, stamp)).toBe(false)
    doc.paths[0].widthMm = 1000
    doc.walls.push({ id: 'fence', floorId, startMm: { x: 7800, y: 5300 }, endMm: { x: 9500, y: 5300 },
      thicknessMm: 130, elevationMm: 0, heightMm: 2100, style: 'timber-cabin', roomIds: [], blocksMovement: true,
      blocksSight: false, openings: [] })
    expect(canPlaceCatalogHouse(doc, stamp)).toBe(false)
    doc.walls.pop()
    doc.privacyMasks.push({ id: 'private-courtyard', floorId, preservePublicRooms: true, polygonMm: [
      { x: 8300, y: 7200 }, { x: 9200, y: 7200 }, { x: 9200, y: 7900 }, { x: 8300, y: 7900 },
    ] })
    expect(canPlaceCatalogHouse(doc, stamp)).toBe(false)
  })

  it('places a catalog house as ordinary walls, door, windows and roof on the floor datum', () => {
    const doc = createBlankWorld({ theme: 'outdoor' })
    const floorId = doc.floors[0].id
    doc.floors[0].elevationMm = 3500
    const stamp = buildCatalogHouse(HOUSE_CATALOG_SIZE - 1, { floorId, originMm: { x: -9000, y: 8000 }, quarterTurns: 1 })
    expect(canPlaceCatalogHouse(doc, stamp)).toBe(true)
    const store = new WorldStore(doc)
    expect(store.addBuildingsBatch([stamp])).toHaveLength(1)
    const placed = parseWorldBlueprint(store.getSnapshot())
    expect(canPlaceCatalogHouse(placed, stamp)).toBe(false)
    expect(placed.rooms[0]).toMatchObject({ polygonMm: stamp.room.polygonMm, elevationMm: 3500 })
    expect(placed.buildings[0]).toMatchObject({ roof: stamp.roof, facade: stamp.facade })
    expect(placed.walls.flatMap(wall => wall.openings)).toHaveLength(stamp.openings.length)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().rooms).toEqual([])
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().rooms).toHaveLength(1)
  })
})
