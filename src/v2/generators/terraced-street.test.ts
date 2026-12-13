import { describe, expect, it } from 'vitest'
import { createBlankWorld, distancePointToSegmentMm, filterWorldForAudience, parseWorldBlueprint, WorldStore, type PathV2, type PointMm } from '@sceneweave/core'
import { generateProceduralWorld } from './index.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'
import { planStreet, type StreetLot, type StreetOptions } from './street-planner.js'

const options: StreetOptions = { seed: 716, side: 'both', layout: 'terraced', setbackMm: 700 }

function fixture(centerlineMm: PointMm[], packId = 'fantasy-medieval') {
  const doc = createBlankWorld({ theme: 'outdoor' })
  doc.packId = packId
  const path: PathV2 = { id: 'painted-road', floorId: doc.floors[0].id, centerlineMm, kind: 'road', material: 'path-cobble',
    visibility: 'public', elevationMm: 0, widthMm: 2700 }
  doc.paths.push(path)
  return { doc, path }
}

const line = [{ x: 0, y: 0 }, { x: 77_000, y: 0 }]

function edge(a: PointMm, b: PointMm) {
  return [`${a.x},${a.y}`, `${b.x},${b.y}`].sort().join('/')
}

function sides(lots: StreetLot[]) {
  const walls = new Map<string, { lot: StreetLot; index: number }[]>()
  for (const lot of lots) for (const index of [1, 3]) {
    const points = lot.room.polygonMm
    const key = edge(points[index], points[(index + 1) % 4])
    walls.set(key, [...(walls.get(key) ?? []), { lot, index }])
  }
  return walls
}

function expectDistinctNeighbors(lots: StreetLot[], packId: string) {
  function appearance(lot: StreetLot) {
    const { roof, room, frontage } = lot
    const style = room.wallStyle
    const wall = packId === 'cyberpunk-industrial' && (style === 'plaster-timber' || style === 'timber-cabin') ? 'steel' : style
    const roofColor = roof.style === 'flat' ? undefined : packId === 'fantasy-medieval' ? frontage?.roofTone : roof.material
    return [frontage?.storeys, wall, roof.style, roofColor]
  }
  for (const neighbors of sides(lots).values()) {
    if (neighbors.length !== 2) continue
    const [a, b] = neighbors.map(({ lot }) => lot)
    expect(a.room.name).not.toEqual(b.room.name)
    expect(appearance(a)).not.toEqual(appearance(b))
    if (a.frontage?.terrace && b.frontage?.terrace) expect(a.frontage.terrace).not.toEqual(b.frontage.terrace)
  }
}

describe('terraced street frontages', () => {
  it.each([12_000, 15_000])('fits a row of at least two homes on each side of a %i mm road', width => {
    const { doc, path } = fixture([line[0], { x: width, y: 0 }])
    const lots = planStreet(doc, path.id, options)
    expect(lots.filter(lot => lot.room.polygonMm[0].y < 0).length).toBeGreaterThanOrEqual(2)
    expect(lots.filter(lot => lot.room.polygonMm[0].y > 0).length).toBeGreaterThanOrEqual(2)
    expect([...sides(lots).values()].filter(users => users.length === 2).length).toBeGreaterThanOrEqual(2)
  })

  it('builds exact party walls and separate doorways on diagonal and bent roads in one undo step', () => {
    const { doc, path } = fixture([{ x: -30_000, y: -18_000 }, { x: -8000, y: -5000 },
      { x: 10_000, y: 3000 }, { x: 22_000, y: 22_000 }, { x: 44_000, y: 33_000 }])
    path.visibility = 'gm'
    path.layerId = 'accounting-layer'
    doc.layers = [{ id: 'accounting-layer', name: '后街', order: 0, locked: false, visible: true }]
    const lots = planStreet(doc, path.id, options)
    const party = [...sides(lots)].filter(([, users]) => users.length === 2)
    expect(lots.length).toBeGreaterThanOrEqual(16)
    expect(party.length).toBeGreaterThanOrEqual(9)
    for (const lot of lots) {
      expect(lot.room).toMatchObject({ floorId: path.floorId, layerId: path.layerId, visibility: 'gm', wallThicknessMm: 200, wallHeightMm: 2950 })
      expect(lot.room.polygonMm.every(p => Number.isSafeInteger(p.x) && Number.isSafeInteger(p.y))).toBe(true)
      expect(lot.openings.filter(o => o.kind === 'door')).toMatchObject([{ edgeIndex: 0 }])
      expect(lot.openings.some(o => o.edgeIndex === 0 && o.kind === 'window')).toBe(true)
      expect(lot.roof).not.toHaveProperty('chimneyPositionMm')
    }
    for (const [, users] of party) {
      expect(users.map(({ index }) => index).sort()).toEqual([1, 3])
      for (const { lot, index } of users) expect(lot.openings.every(o => o.edgeIndex !== index)).toBe(true)
    }
    const store = new WorldStore(doc)
    expect(store.addBuildingsBatch(lots)).toHaveLength(lots.length)
    const result = parseWorldBlueprint(store.getSnapshot())
    expect(result.walls.filter(wall => wall.roomIds.length === 2).map(wall => edge(wall.startMm, wall.endMm)).sort())
      .toEqual(party.map(([key]) => key).sort())
    expect(result.rooms.map(({ frontage }) => frontage)).toEqual(lots.map(lot => ({ ...lot.frontage, roof: lot.roof, wallStyle: lot.room.wallStyle })))
    expect(result.walls.flatMap(wall => wall.openings).filter(o => o.kind === 'door')).toHaveLength(lots.length)
    expect(filterWorldForAudience(result, 'player').rooms).toHaveLength(0)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(doc)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toEqual(result)
  })

  it('leaves gaps for cross roads, water, existing footprints and private courtyards', () => {
    const { doc, path } = fixture(line)
    doc.paths.push({ ...path, id: 'junction', centerlineMm: [{ x: 39_200, y: -9000 }, { x: 39_200, y: 6300 }] })
    const water = [{ x: 5000, y: 2400 }, { x: 10_500, y: 2400 }, { x: 10_500, y: 12_000 }, { x: 5000, y: 12_000 }]
    const mask = [{ x: 18_000, y: -8000 }, { x: 23_000, y: -8000 }, { x: 23_000, y: -1300 }, { x: 18_000, y: -1300 }]
    doc.terrainAreas.push({ id: 'pond', floorId: path.floorId, polygonMm: water, elevationMm: -500,
      kind: 'water', priority: 4, material: 'water-stream', visibility: 'public' })
    doc.privacyMasks.push({ id: 'court', floorId: path.floorId, polygonMm: mask, preservePublicRooms: true })
    const store = new WorldStore(doc)
    const initial = planStreet(doc, path.id, options)
    expect(initial.length).toBeGreaterThan(14)
    expect(store.addBuildingsBatch(initial.slice(0, 1))).toHaveLength(1)
    const before = store.getSnapshot()
    const lots = planStreet(before, path.id, options)
    const reserved = [water, mask, before.rooms[0].polygonMm].map(streetFootprint)
    for (const lot of lots) {
      const points = lot.room.polygonMm
      expect(reserved.some(other => streetFootprintsOverlap(streetFootprint(points), other, 100))).toBe(false)
      for (const point of points) {
        expect(distancePointToSegmentMm(point, ...doc.paths[1].centerlineMm as [PointMm, PointMm]).distMm)
          .toBeGreaterThan(path.widthMm / 2)
      }
    }
    expect(store.addBuildingsBatch(lots)).toHaveLength(lots.length)
  })

  it('replays fixed row geometry and allows one house to reroll or stay pinned', () => {
    const { doc, path } = fixture(line)
    const original = planStreet(doc, path.id, options)
    const target = original[4]
    const variants = planStreet(doc, path.id, { ...options, variants: { [target.key]: 1 } })
    expect(variants[4]).not.toEqual(target)
    expect(variants[4].room.polygonMm).toEqual(target.room.polygonMm)
    expect(variants.filter((_, index) => index !== 4)).toEqual(original.filter((_, index) => index !== 4))
    const next = planStreet(doc, path.id, { ...options, seed: 100, pinned: [target] })
    expect(next[4]).toEqual(target)
    expect(next[0]).not.toEqual(original[0])
    expect(next.map(lot => lot.room.polygonMm)).toEqual(original.map(lot => lot.room.polygonMm))
    expectDistinctNeighbors(original, doc.packId)
    expectDistinctNeighbors(variants, doc.packId)
    expectDistinctNeighbors(next, doc.packId)

    const older = original.find(lot => lot.frontage?.terrace)!
    const { terrace: _, ...oldFrontage } = older.frontage!
    const savedBeforeTerraces = { ...older, frontage: oldFrontage }
    expect(planStreet(doc, path.id, { ...options, pinned: [savedBeforeTerraces] })).toContainEqual(savedBeforeTerraces)
  })

  it('supplies a coordinated mixture of storeys, roofs and colors across 200 recurring layouts', () => {
    const { doc, path } = fixture(line)
    const appearances = new Set<string>()
    const terraces = new Set<string>()
    let towerCount = 0
    let tallTowers = 0
    for (let seed = 0; seed < 200; seed++) {
      const lots = planStreet(doc, path.id, { ...options, seed })
      expectDistinctNeighbors(lots, doc.packId)
      const heights = new Set(lots.map(lot => lot.frontage?.storeys))
      expect([...heights]).toEqual(expect.arrayContaining([1, 2, 3]))
      const fraction = lots.filter(lot => lot.roof.style === 'flat').length / lots.length
      expect(fraction).toBeGreaterThanOrEqual(0.24)
      expect(fraction).toBeLessThanOrEqual(0.34)
      for (const { roof, frontage } of lots) {
        if (roof.style === 'flat') expect(frontage?.terrace).toBeDefined()
        else expect(frontage?.terrace).toBeUndefined()
        if (frontage?.terrace) terraces.add(frontage.terrace)
      }
      for (const lot of lots.filter(lot => lot.roof.style === 'hip')) {
        towerCount++
        if (lot.frontage?.storeys === 4) tallTowers++
        const [a, b, , d] = lot.room.polygonMm
        const width = Math.hypot(b.x - a.x, b.y - a.y), depth = Math.hypot(d.x - a.x, d.y - a.y)
        expect(Math.min(width, depth) / Math.max(width, depth)).toBeGreaterThanOrEqual(0.86)
        expect(lot.roof.pitchDeg).toBeGreaterThanOrEqual(58)
        expect(lot.roof.pitchDeg).toBeLessThanOrEqual(65)
      }
      appearances.add(JSON.stringify(lots.map(({ frontage, roof }) => [frontage, roof.style])))
    }
    expect(towerCount).toBeGreaterThan(300)
    expect(tallTowers).toBeGreaterThan(0)
    expect(tallTowers).toBeLessThan(towerCount / 3)
    expect(appearances.size).toBe(200)
    expect(terraces).toEqual(new Set(['open', 'garden', 'stairs', 'planters']))
  })

  it.each(['modern-urban', 'cyberpunk-industrial', 'cthulhu-investigation', 'ocean-archipelago'])(
    'keeps adjacent %s names and facades distinct with repeated rerolls', packId => {
      const { doc, path } = fixture(line, packId)
      for (let seed = 0; seed < 16; seed++) {
        const base = planStreet(doc, path.id, { ...options, seed })
        const variants = Object.fromEntries(base.map(({ key }, i) => [key, (seed + i) % 6]))
        const lots = planStreet(doc, path.id, { ...options, seed, variants })
        expectDistinctNeighbors(base, packId)
        expectDistinctNeighbors(lots, packId)
        expect(lots.every(lot => lot.frontage?.terrace === undefined)).toBe(true)
      }
    },
  )

  it('gives the adjoining east quay terraces a garden and stairs in the large riverside preset', () => {
    const doc = generateProceduralWorld({ archetype: 'street', size: 'large', seed: 718 })
    const quay = doc.paths.find(path => path.id === 'quay-front-east')!
    const [a, b] = quay.centerlineMm
    const adjoining = doc.walls.find(wall => wall.roomIds.length === 2
      && [wall.startMm, wall.endMm].some(point => distancePointToSegmentMm(point, a, b).distMm < quay.widthMm / 2 + 2000)
      && wall.roomIds.every(id => doc.rooms.find(room => room.id === id)?.frontage?.roof.style === 'flat'))
    expect(adjoining).toBeDefined()
    expect(adjoining?.roomIds.map(id => doc.rooms.find(room => room.id === id)?.frontage?.terrace).sort()).toEqual(['garden', 'stairs'])
  })

  it('offers modern rows on request with the pack palette and retains detached placement by default', () => {
    const { doc, path } = fixture(line, 'modern-urban')
    const row = planStreet(doc, path.id, options)
    expect(row.length).toBeGreaterThan(24)
    expect(row.every(lot => lot.frontage && lot.roof.style === 'flat' && lot.room.floorMaterial === 'basalt-floor')).toBe(true)
    const detached = planStreet(doc, path.id, { ...options, layout: 'detached' })
    expect(detached).toEqual(planStreet(doc, path.id, { ...options, layout: undefined }))
    expect(detached.every(lot => !lot.frontage)).toBe(true)
  })

  it('assigns the fantasy materials to explicitly detached previews', () => {
    const { doc, path } = fixture(line)
    const legacy = planStreet(doc, path.id, { ...options, layout: undefined })
    const lots = planStreet(doc, path.id, { ...options, layout: 'detached' })
    expect(lots.map(({ frontage: _, ...lot }) => lot)).toEqual(legacy)
    expect(lots.every(lot => lot.frontage?.storeys === 1)).toBe(true)
  })
})
