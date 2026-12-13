import { describe, expect, it } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, distancePointToSegmentMm, pointInPolygonMm, wallLengthMm,
  type PathV2, type PointMm,
} from '@sceneweave/core'
import { planStreet, type StreetLot, type StreetOptions } from './street-planner.js'

const options: StreetOptions = { seed: 42, side: 'both', setbackMm: 1000 }

function line(lengthMm: number): PointMm[] {
  return [{ x: 0, y: 0 }, { x: lengthMm, y: 0 }]
}

function rectangle(x0: number, y0: number, x1: number, y1: number) {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
}

function scene(centerlineMm = line(86_400), packId = 'fantasy-medieval') {
  const doc = createBlankWorld({ theme: 'outdoor' })
  const road: PathV2 = {
    id: 'high-street', floorId: doc.floors[0].id, kind: 'road', material: 'path-cobble',
    centerlineMm, widthMm: 2400, elevationMm: 0, visibility: 'public',
  }
  doc.paths = [road]
  doc.packId = packId
  return { doc, road }
}

function plan({ doc, road }: ReturnType<typeof scene>, overrides?: Partial<StreetOptions>) {
  return planStreet(doc, road.id, { ...options, ...overrides })
}

function facade(lot: StreetLot) {
  return wallLengthMm({ startMm: lot.room.polygonMm[0], endMm: lot.room.polygonMm[1] })
}

function silhouette(lot: StreetLot) {
  return [Math.round(facade(lot) / 10), lot.room.wallHeightMm, lot.roof.style, lot.roof.ridgeAxis].join('/')
}

function center(lot: StreetLot) {
  return lot.room.polygonMm.reduce(({ x, y }, p) => ({ x: x + p.x / 4, y: y + p.y / 4 }), { x: 0, y: 0 })
}

describe('street building planning', () => {
  it.each([12_000, 15_000])('fits two houses on each side of a %i mm street while inheriting the road metadata', length => {
    const fixture = scene(line(length))
    const { doc, road } = fixture
    doc.layers = [{ id: 'backstage', name: '后场', locked: false, visible: true, order: 0 }]
    road.layerId = 'backstage'
    road.visibility = 'gm'
    const before = structuredClone(doc)
    const lots = plan(fixture, { setbackMm: 0 })
    expect(lots).toHaveLength(4)
    expect(doc).toEqual(before)
    for (const lot of lots) {
      expect(lot.room).toMatchObject({ floorId: road.floorId, layerId: 'backstage', visibility: 'gm' })
      const [a, b, c] = lot.room.polygonMm
      const sign = lot.key.includes(':left:') ? -1 : 1
      expect(sign * a.y - lot.roof.overhangMm).toBeGreaterThan(road.widthMm / 2)
      expect(a.y).toEqual(b.y)
      expect(sign * c.y).toBeGreaterThan(sign * a.y)
    }
    const left = plan(fixture, { side: 'left' })
    const right = plan(fixture, { side: 'right' })
    expect(left).toHaveLength(2)
    expect(right).toHaveLength(2)
    expect(left.every(lot => center(lot).y < 0)).toBe(true)
    expect(right.every(lot => center(lot).y > 0)).toBe(true)
    road.centerlineMm.reverse()
    expect(plan(fixture, { side: 'left' }).every(lot => center(lot).y > 0)).toBe(true)
  })

  it('uses reproducible street-level seeds and independently rerolls or pins individual lots', () => {
    const fixture = scene()
    const original = plan(fixture)
    expect(original).toEqual(plan(fixture))
    const target = original[5]
    const rerolled = plan(fixture, { variants: { [target.key]: 1 } })
    expect(rerolled.map(lot => lot.key)).toEqual(original.map(lot => lot.key))
    expect(silhouette(rerolled[5])).not.toEqual(silhouette(target))
    expect(rerolled.filter(lot => lot.key !== target.key)).toEqual(original.filter(lot => lot.key !== target.key))
    const pinned = plan(fixture, { seed: 108, pinned: [target, original[6]] })
    expect(pinned[5]).toEqual(target)
    expect(pinned[6]).toEqual(original[6])
    expect(pinned.map(lot => lot.key)).toEqual(original.map(lot => lot.key))
    expect(pinned[0]).not.toEqual(original[0])

    fixture.doc.terrainAreas.push({
      id: 'new-pond', floorId: fixture.road.floorId, kind: 'water', visibility: 'public', material: 'water-stream',
      polygonMm: target.room.polygonMm, priority: 10, elevationMm: 0,
    })
    expect(plan(fixture, { seed: 108, pinned: [target] })).not.toContainEqual(target)
  })

  it('leaves street and neighbor clearance around a flat roof with parapet coping', () => {
    const fixture = scene(line(43_200), 'modern-urban')
    const lots = plan(fixture, { setbackMm: 0, side: 'left' })
    expect(lots).toHaveLength(6)
    let previousRight = -Infinity
    for (const lot of lots) {
      const [a, b] = lot.room.polygonMm
      const edgeMm = lot.roof.overhangMm + 140
      expect(lot.roof.style).toBe('flat')
      expect(-a.y - edgeMm).toBeGreaterThan(fixture.road.widthMm / 2)
      expect(a.x - edgeMm - previousRight).toBeGreaterThan(300)
      previousRight = b.x + edgeMm
    }
  })

  it('fits along a diagonal and around bends with a valid opening layout on each facade', () => {
    const fixture = scene([{ x: -16_000, y: -16_000 }, { x: 0, y: 0 }, { x: 21_000, y: 0 },
      { x: 21_000, y: 25_000 }, { x: 42_000, y: 42_000 }, { x: 42_000, y: 55_000 }])
    const { road } = fixture
    const lots = plan(fixture)
    expect(lots.length).toBeGreaterThanOrEqual(18)
    expect(lots.some(({ room }) => {
      const [a, b] = room.polygonMm
      return a.x !== b.x && a.y !== b.y
    })).toBe(true)

    let doc = fixture.doc
    for (const lot of lots) {
      const { room, openings } = lot
      for (const point of room.polygonMm) {
        expect([point.x, point.y].every(Number.isSafeInteger)).toBe(true)
        const roadDistance = Math.min(...road.centerlineMm.slice(1).map((end, i) =>
          distancePointToSegmentMm(point, road.centerlineMm[i], end).distMm))
        expect(roadDistance).toBeGreaterThan(road.widthMm / 2 + lot.roof.overhangMm)
      }
      expect(openings.filter(opening => opening.kind === 'door')).toMatchObject([{ edgeIndex: 0, sillMm: 0 }])
      expect(openings.some(opening => opening.kind === 'window' && opening.edgeIndex === 0)).toBe(true)
      for (let index = 0; index < room.polygonMm.length; index++) {
        const edge = { startMm: room.polygonMm[index], endMm: room.polygonMm[(index + 1) % room.polygonMm.length] }
        const spans = openings.filter(opening => opening.edgeIndex === index).map(opening => {
          expect(opening.sillMm + opening.heightMm).toBeLessThan(room.wallHeightMm!)
          expect([opening.centerOffsetMm, opening.widthMm, opening.sillMm, opening.heightMm].every(Number.isSafeInteger)).toBe(true)
          return [opening.centerOffsetMm - opening.widthMm / 2, opening.centerOffsetMm + opening.widthMm / 2]
        }).sort(([a], [b]) => a - b)
        let previousEnd = 150
        for (const [start, end] of spans) {
          expect(start).toBeGreaterThan(previousEnd)
          expect(end).toBeLessThan(wallLengthMm(edge) - 150)
          previousEnd = end
        }
      }
      const added = addRoomWithSharedWalls(doc, room)
      expect(added.doc.rooms.at(-1)?.polygonMm).toEqual(room.polygonMm)
      expect(added.doc.walls.filter(wall => wall.roomIds.includes(added.roomId))).toHaveLength(4)
      doc = added.doc
    }
  })

  it('avoids water, buildings, paths, walls, props and privacy masks along the same road', () => {
    const fixture = scene(line(72_000))
    const floorId = fixture.road.floorId
    const zone = (station: number) => {
      const x = (station + 0.5) * 7200
      return rectangle(x - 3100, -13_000, x + 3100, -1600)
    }
    fixture.doc = addRoomWithSharedWalls(fixture.doc, { floorId, polygonMm: zone(1) }).doc
    const { doc } = fixture
    doc.terrainAreas.push({ id: 'pond', floorId, kind: 'water', visibility: 'public', material: 'water-stream',
      polygonMm: zone(0), priority: 10, elevationMm: 0 })
    doc.walls.push({ id: 'fence', floorId, startMm: { x: 14_800, y: -1750 }, endMm: { x: 21_200, y: -1750 },
      thicknessMm: 130, elevationMm: 0, heightMm: 2100, style: 'timber-cabin', roomIds: [], blocksMovement: true,
      blocksSight: false, openings: [] })
    doc.paths.push({ ...fixture.road, id: 'cross-road', widthMm: 1800, centerlineMm: [{ x: 25_200, y: -13_000 }, { x: 25_200, y: 0 }] })
    doc.props.push({ id: 'tree', floorId, category: 'broadleaf-tree', name: '老树', positionMm: { x: 32_400, y: -4500 },
      rotationDeg: 37, scale: 1.8, sizeMm: { width: 2200, depth: 2600, height: 5400 }, elevationMm: 0, layer: 'canopy', visibility: 'public' })
    doc.privacyMasks.push({ id: 'private-courtyard', floorId, polygonMm: zone(5), preservePublicRooms: true })

    const lots = plan(fixture)
    expect(lots.filter(lot => lot.key.includes(':left:')).map(lot => lot.key)).toEqual(
      [6, 7, 8, 9].map(index => `${fixture.road.id}:left:${index}`),
    )
    expect(lots.filter(lot => lot.key.includes(':right:'))).toHaveLength(10)
  })

  it('checks only the road floor and bounds planning on unusable or very long inputs', () => {
    const fixture = scene(line(1_080_000))
    const extraFloor = { ...fixture.doc.floors[0], id: 'underneath' }
    fixture.doc.floors.push(extraFloor)
    fixture.doc.privacyMasks.push({ id: 'lower-vault', floorId: extraFloor.id,
      polygonMm: rectangle(-1000, -25_000, 1_081_000, 25_000), preservePublicRooms: false })
    const lots = plan(fixture)
    expect(lots).toHaveLength(64)
    expect(lots.every(lot => lot.room.floorId === fixture.road.floorId)).toBe(true)
    expect(planStreet(fixture.doc, 'missing', options)).toEqual([])
    expect(plan(fixture, { setbackMm: -1 })).toEqual([])
    expect(plan(fixture, { seed: Infinity })).toEqual([])
    expect(plan(scene(line(2000)))).toEqual([])
    fixture.road.centerlineMm = [{ x: 0, y: 0 }, { x: 0, y: 0 }]
    expect(plan(fixture)).toEqual([])
    fixture.road.centerlineMm = line(40_000)
    fixture.road.kind = 'bridge'
    expect(plan(fixture)).toEqual([])
  })

  it.each([
    ['fantasy-medieval', 'wood-floor', ['gable', 'hip'], ['terracotta', 'slate', 'wood-shingle']],
    ['cthulhu-investigation', 'wood-floor', ['gable', 'hip'], ['slate', 'stone']],
    ['modern-urban', 'basalt-floor', ['flat'], ['stone', 'slate']],
    ['cyberpunk-industrial', 'basalt-floor', ['flat'], ['stone', 'slate']],
    ['ocean-archipelago', 'wood-floor', ['gable', 'hip'], ['wood-shingle', 'terracotta']],
  ] as const)('scans 200 seeds for visible variety and neighboring silhouettes in %s', (packId, floor, roofs, materials) => {
    const fixture = scene(line(86_400), packId)
    const streets = new Set<string>()
    const roofStyles = new Set<string>(), roofMaterials = new Set<string>(), wallStyles = new Set<string>()
    const frontSetbacks = new Set<number>(), widths = new Set<number>(), heights = new Set<number>()
    let minimumSilhouettes = Infinity
    let neighborRepeats = 0
    for (let seed = 0; seed < 200; seed++) {
      const lots = plan(fixture, { seed })
      expect(lots).toHaveLength(24)
      const shapes = lots.map(silhouette)
      const left = shapes.filter((_, index) => index % 2 === 0), right = shapes.filter((_, index) => index % 2 === 1)
      minimumSilhouettes = Math.min(minimumSilhouettes, new Set(shapes).size)
      neighborRepeats += left.filter((shape, i) => shape === left[i - 1] || shape === right[i] || shape === right[i - 1]).length
      neighborRepeats += right.filter((shape, i) => shape === right[i - 1] || shape === left[i - 1]).length
      streets.add(shapes.join(','))
      for (const lot of lots) {
        expect(lot.room.floorMaterial).toBe(floor)
        roofStyles.add(lot.roof.style)
        roofMaterials.add(lot.roof.material)
        wallStyles.add(lot.room.wallStyle!)
        frontSetbacks.add(Math.abs(lot.room.polygonMm[0].y))
        widths.add(facade(lot))
        heights.add(lot.room.wallHeightMm!)
        if (lot.roof.chimneyPositionMm) expect(pointInPolygonMm(lot.roof.chimneyPositionMm, lot.room.polygonMm)).toBe(true)
      }
    }
    expect(streets.size).toBe(200)
    expect(neighborRepeats).toBe(0)
    expect(minimumSilhouettes).toBeGreaterThanOrEqual(10)
    expect([...roofStyles].sort()).toEqual([...roofs].sort())
    expect([...roofMaterials].sort()).toEqual([...materials].sort())
    expect(wallStyles.size).toBeGreaterThanOrEqual(2)
    expect(frontSetbacks.size).toBe(5)
    expect(widths.size).toBe(5)
    expect(heights.size).toBe(4)
  })
})
