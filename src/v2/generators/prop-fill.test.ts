import { describe, expect, it } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, distancePointToSegmentMm, filterWorldForAudience, pointInPolygonMm,
  transformPropSightlinesToWorldMm, WorldStore, type PathV2, type PointMm, type PropV2,
} from '@sceneweave/core'
import { FILL_VARIANT_SEEDS, MAX_FILL_PROPS, planPropFill, type FillItem, type FillOptions } from './prop-fill.js'
import { propFootprint } from './prop-fill-clearance.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

const crate: FillItem = { category: 'crate', name: '货箱', sizeMm: { width: 620, depth: 460, height: 590 }, layer: 'object' }
const lantern: FillItem = { category: 'lantern', name: '提灯', sizeMm: { width: 310, depth: 290, height: 440 }, layer: 'object' }
const base: FillOptions = {
  items: [crate, lantern], count: 40, seed: 516, spacingMm: 280, minScale: 0.8, maxScale: 1.2,
  pattern: 'natural', rotation: 'random',
}
const warehouse: Pick<FillOptions, 'items' | 'pattern' | 'rotation' | 'spacingMm' | 'minScale' | 'maxScale'> = {
  items: [
    { ...crate, sizeMm: { width: 850, depth: 650, height: 620 }, weight: 6 },
    { ...crate, category: 'barrel', name: '木桶', sizeMm: { width: 650, depth: 650, height: 900 }, weight: 4 },
    { ...crate, category: 'grain-sack', name: '麻袋', sizeMm: { width: 630, depth: 450, height: 470 }, weight: 3 },
    { ...crate, category: 'open-cask', name: '敞口桶', sizeMm: { width: 680, depth: 680, height: 720 }, weight: 1 },
  ],
  pattern: 'grid', rotation: 'aligned', spacingMm: 1050, minScale: 0.9, maxScale: 1.08,
}

function rectangle(x0: number, y0: number, x1: number, y1: number): PointMm[] {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
}

function blank(width = 25_000, height = 25_000) {
  const doc = createBlankWorld({ theme: 'outdoor' })
  doc.floors[0].boundsMm = { x: 0, y: 0, width, height }
  doc.terrainAreas[0].polygonMm = rectangle(0, 0, width, height)
  return doc
}

function footprint(prop: Omit<PropV2, 'id'>) {
  return propFootprint(prop.positionMm, prop.sizeMm.width * (prop.scale ?? 1), prop.sizeMm.depth * (prop.scale ?? 1), prop.rotationDeg)
}

describe('editable prop fill planning', () => {
  it.each(['natural', 'clusters', 'grid'] as const)('replays %s, obeys size-aware separation, and leaves no untrusted prototype metadata', pattern => {
    const doc = blank()
    doc.assets['label'] = { id: 'label', mimeType: 'image/png' }
    doc.assets['side'] = { id: 'side', mimeType: 'image/png' }
    doc.assets['crate-model'] = { id: 'crate-model', mimeType: 'model/gltf-binary' }
    const source = { kind: 'ground', id: doc.terrainAreas[0].id } as const
    const supplied = {
      ...crate, modelAssetId: 'crate-model', textureAssetId: 'label', sideTextureAssetId: 'side', tint: '#9ab8bb', modelSeed: 17,
      fluidContact: 'wood', volumeKind: 'box', isDecoration: false, glow: { color: '#ffe083', intensity: 1.4, radiusMm: 1000 },
      sightlineSegmentsMm: [[{ x: -140, y: 0 }, { x: 140, y: 0 }]], scale: 1.3, rotationDeg: 20, weight: 2,
      id: 'untrusted', roomId: 'hidden', visibility: 'gm', extras: { private: true }, token: { footprint: { mode: 'cells' } },
    } as const
    const item: FillItem = { ...supplied, sightlineSegmentsMm: [[{ x: -140, y: 0 }, { x: 140, y: 0 }]] }
    const opts = { ...base, pattern, items: [item, { ...lantern, weight: 0 }], rotation: 'aligned' as const }
    const saved = structuredClone(doc)
    const lots = planPropFill(doc, source, opts)
    expect(lots).toHaveLength(base.count)
    expect(lots).toEqual(planPropFill(doc, source, opts))
    expect(lots).not.toEqual(planPropFill(doc, source, { ...opts, seed: 712 }))
    expect(doc).toEqual(saved)
    expect(lots[0]).toMatchObject({
      name: crate.name, modelAssetId: 'crate-model', textureAssetId: 'label', sideTextureAssetId: 'side', tint: '#9ab8bb',
      modelSeed: 17, rotationDeg: 20, visibility: doc.terrainAreas[0].visibility, fluidContact: 'wood', glow: supplied.glow,
      volumeKind: 'box', isDecoration: false, sightlineSegmentsMm: supplied.sightlineSegmentsMm,
    })
    expect(lots[0].roomId).toBeUndefined()
    for (const key of ['id', 'token', 'extras', 'weight']) expect(lots[0]).not.toHaveProperty(key)
    const shapes = lots.map(footprint)
    for (const [i, prop] of lots.entries()) {
      expect(prop.scale).toBeGreaterThanOrEqual(1.3 * base.minScale)
      expect(prop.scale).toBeLessThanOrEqual(1.3 * base.maxScale)
      expect(Number.isSafeInteger(prop.positionMm.x) && Number.isSafeInteger(prop.positionMm.y)).toBe(true)
      expect(shapes[i].points.every(point => pointInPolygonMm(point, doc.terrainAreas[0].polygonMm))).toBe(true)
      for (let j = 0; j < i; j++) expect(streetFootprintsOverlap(shapes[i], shapes[j], opts.spacingMm)).toBe(false)
    }
    const store = new WorldStore(doc)
    expect(store.addPropsBatch(lots, { requireAll: true })).toHaveLength(lots.length)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(doc)
  })

  it('mixes weighted styles with fewer consecutive repeats', () => {
    const doc = blank(130_000, 100_000)
    const source = { kind: 'ground', id: doc.terrainAreas[0].id } as const
    const items = [{ ...crate, weight: 7 }, { ...lantern, weight: 3 }, {
      ...crate, name: '水桶', category: 'barrel' as const, weight: 1,
    }]
    const lots = planPropFill(doc, source, { ...base, items, count: 320 })
    expect(lots).toHaveLength(320)
    const n = (category: FillItem['category']) => lots.filter(prop => prop.category === category).length
    expect(n('crate')).toBeGreaterThan(n('lantern'))
    expect(n('crate')).toBeGreaterThan(n('barrel'))
    const repeats = lots.filter((prop, index) => prop.category === lots[index - 1]?.category).length
    expect(repeats).toBeLessThan(120)
  })

  it('keeps a rare accent rare even when it is the only alternative to the majority item', () => {
    const doc = blank(250_000, 300_000)
    const items = [{ ...crate, weight: 99 }, { ...lantern, weight: 1 }]
    const props = planPropFill(doc, { kind: 'ground', id: doc.terrainAreas[0].id }, { ...base, items, count: 500 })
    const accents = props.filter(p => p.category === lantern.category).length
    expect(accents).toBeGreaterThan(0)
    expect(accents).toBeLessThan(20)
  })

  it('gives even one procedural sample adjacent variants from a finite seed pool and honors explicit model seeds', () => {
    const doc = blank()
    const source = { kind: 'ground', id: doc.terrainAreas[0].id } as const
    const options = { ...base, pattern: 'grid' as const, items: [crate], count: 90 }
    const lots = planPropFill(doc, source, options)
    expect(lots).toHaveLength(options.count)
    expect(new Set(lots.map(lot => lot.modelSeed))).toEqual(new Set(FILL_VARIANT_SEEDS))
    expect(lots.every((lot, i) => lot.modelSeed !== lots[i + 1]?.modelSeed)).toBe(true)
    const individual = planPropFill(doc, source, { ...options, items: [{ ...crate, modelSeed: 0 }] })
    expect(individual).toHaveLength(options.count)
    expect(individual.every(lot => lot.modelSeed === 0)).toBe(true)
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 30])('fills all %i storage slots in a 16 by 12 meter room', count => {
    const doc = blank(46_000, 34_000)
    const floorId = doc.floors[0].id
    const { doc: room, roomId } = addRoomWithSharedWalls(doc, { floorId, polygonMm: rectangle(2000, 2000, 18_000, 14_000) })
    room.props.push({
      ...crate, id: 'sample-box', floorId, visibility: 'public', roomId, rotationDeg: 0, elevationMm: 0,
      positionMm: { x: 7000, y: 8000 }, sizeMm: { width: 720, depth: 630, height: 690 },
    })
    const source = { kind: 'room', id: roomId } as const
    const options = { ...warehouse, count, seed: 19 }
    const lots = planPropFill(room, source, options)
    expect(lots).toHaveLength(count)
    expect(lots).toEqual(planPropFill(room, source, options))
    if (count === 1) expect(lots[0].positionMm).toEqual({ x: 10_000, y: 8000 })
    if (count === 8) {
      const columns = new Set(lots.map(lot => lot.positionMm.x)).size
      const rows = new Set(lots.map(lot => lot.positionMm.y)).size
      expect(columns).toBeGreaterThan(1)
      expect(rows).toBeGreaterThan(1)
      expect(columns * rows).toBeLessThanOrEqual(12)
    }
    const occupied = lots.map(footprint)
    for (let i = 1; i < occupied.length; i++) for (let j = 0; j < i; j++) {
      expect(streetFootprintsOverlap(occupied[i], occupied[j], options.spacingMm)).toBe(false)
    }
  })

  it('uses a single centered row in a narrow aisle and leaves spare cells around an obstruction', () => {
    const doc = blank(20_000, 6000)
    const floorId = doc.floors[0].id
    const { doc: room, roomId } = addRoomWithSharedWalls(doc, { floorId, polygonMm: rectangle(1000, 1000, 19_000, 2400) })
    room.props.push({
      ...crate, id: 'sample-box', floorId, visibility: 'public', roomId, rotationDeg: 0, elevationMm: 0,
      positionMm: { x: 10_000, y: 1700 },
    })
    const lots = planPropFill(room, { kind: 'room', id: roomId }, { ...warehouse, count: 8, seed: 19 })
    expect(lots).toHaveLength(8)
    expect(lots.every(lot => lot.positionMm.y === 1700)).toBe(true)
    expect(lots.every(lot => !streetFootprintsOverlap(footprint(lot), footprint(room.props[0])))).toBe(true)
  })

  it('fills a concave room without using wall thickness, door swings, or other rooms as free space', () => {
    const doc = blank(23_000, 16_000)
    const floorId = doc.floors[0].id
    doc.layers = [{ id: 'interior', name: '内室物件', order: 0, visible: true, locked: false }]
    const ring = [{ x: 2000, y: 2000 }, { x: 14_000, y: 2000 }, { x: 14_000, y: 6500 },
      { x: 8100, y: 6500 }, { x: 8100, y: 13_000 }, { x: 2000, y: 13_000 }]
    const { doc: withRoom, roomId } = addRoomWithSharedWalls(doc, {
      floorId, layerId: 'interior', polygonMm: ring, elevationMm: 220, visibility: 'gm',
    })
    const store = new WorldStore(withRoom)
    const wall = withRoom.walls.find(wall => wall.startMm.y === 2000 && wall.endMm.y === 2000)!
    expect(store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 5000, widthMm: 1200, sillMm: 0, heightMm: 2100 })).toBeTruthy()
    const snapshot = store.getSnapshot()
    const lots = planPropFill(snapshot, { kind: 'room', id: roomId }, { ...base, rotation: 'jitter', count: 32 })
    expect(lots).toHaveLength(32)
    const door = streetFootprint([{ x: 6400, y: 2000 }, { x: 7600, y: 2000 }])
    for (const lot of lots) {
      expect(lot).toMatchObject({ floorId, layerId: 'interior', visibility: 'gm', roomId, elevationMm: 220 })
      const shape = footprint(lot)
      expect(shape.points.every(point => pointInPolygonMm(point, ring))).toBe(true)
      expect(streetFootprintsOverlap(shape, door, 700)).toBe(false)
    }
    expect(store.addPropsBatch(lots, { requireAll: true })).toHaveLength(lots.length)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').props).toEqual([])
    expect(planPropFill({ ...snapshot, layers: [{ ...snapshot.layers![0], locked: true }] }, { kind: 'room', id: roomId }, base)).toEqual([])
  })

  it('keeps the entire rotated object clear of a public mask, pond, road, neighboring room and occupied footprint', () => {
    let doc = blank()
    const floorId = doc.floors[0].id
    const room = rectangle(2000, 15_000, 8000, 22_000)
    doc = addRoomWithSharedWalls(doc, { floorId, polygonMm: room }).doc
    const water = rectangle(14_000, 12_000, 22_000, 21_000)
    const mask = rectangle(10_000, 2000, 18_000, 9000)
    doc.terrainAreas.push({ id: 'pond', floorId, polygonMm: water, elevationMm: -200, priority: 2, kind: 'water',
      material: 'water-stream', visibility: 'public' })
    doc.privacyMasks.push({ id: 'mask', floorId, polygonMm: mask, preservePublicRooms: false })
    doc.props.push({
      ...crate, id: 'large-barrier', floorId, visibility: 'public', rotationDeg: 35, scale: 3,
      positionMm: { x: 4500, y: 9000 }, elevationMm: 0,
      sightlineSegmentsMm: [[{ x: -500, y: 0 }, { x: 2200, y: 0 }]],
    })
    const [a, b] = [{ x: 0, y: 12_000 }, { x: 25_000, y: 12_000 }]
    doc.paths.push({ id: 'track', floorId, kind: 'road', centerlineMm: [a, b], widthMm: 1800,
      material: 'path-gravel', elevationMm: 0, visibility: 'public' })
    const lots = planPropFill(doc, { kind: 'ground', id: doc.terrainAreas[0].id }, { ...base, count: 100 })
    expect(lots).toHaveLength(100)
    const obstacles = [room, water, mask, [a, b], ...transformPropSightlinesToWorldMm(doc.props[0])].map(streetFootprint)
    for (const lot of lots) {
      const shape = footprint(lot)
      expect(streetFootprintsOverlap(shape, footprint(doc.props[0]))).toBe(false)
      for (const [i, obstacle] of obstacles.entries()) expect(streetFootprintsOverlap(shape, obstacle, i === 3 ? 900 : 0)).toBe(false)
    }
  })

  it('keeps planar public props at the visible elevation and finds tightly fitting rotated room props', () => {
    const doc = blank(18_000, 18_000)
    const floorId = doc.floors[0].id
    const overlay = rectangle(4500, 4500, 13_000, 13_000)
    doc.terrainAreas[0].elevationMm = 350
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'secret-terrace', visibility: 'gm', polygonMm: overlay, elevationMm: 980, priority: 5 })
    const result = planPropFill(doc, { kind: 'ground', id: doc.terrainAreas[0].id }, { ...base, count: 25 })
    expect(result).toHaveLength(25)
    expect(result.every(lot => lot.elevationMm === 350 && !pointInPolygonMm(lot.positionMm, overlay))).toBe(true)
    const hidden = planPropFill(doc, { kind: 'ground', id: 'secret-terrace' }, { ...base, count: 6 })
    expect(hidden).toHaveLength(6)
    expect(hidden.every(lot => lot.elevationMm === 980 && lot.visibility === 'gm')).toBe(true)

    const shape = [{ x: 2000, y: 1800 }, { x: 7000, y: 6800 }, { x: 6320, y: 7480 }, { x: 1320, y: 2480 }]
    const { doc: furnished, roomId } = addRoomWithSharedWalls(doc, { floorId, polygonMm: shape })
    const chairs = planPropFill(furnished, { kind: 'room', id: roomId }, {
      ...base, items: [{ ...crate, sizeMm: { width: 1350, depth: 510, height: 620 } }],
      count: 4, rotation: 'aligned', pattern: 'grid', minScale: 1, maxScale: 1, spacingMm: 240,
    })
    expect(chairs).toHaveLength(4)
    expect(chairs.every(lot => lot.rotationDeg === 45 && footprint(lot).points.every(p => pointInPolygonMm(p, shape)))).toBe(true)
  })

  it('aligns editable props to local bearings on both sides of a bent road and avoids junctions', () => {
    const doc = blank(52_000, 36_000), floorId = doc.floors[0].id
    const path: PathV2 = {
      id: 'bent-road', floorId, kind: 'road', widthMm: 2300, elevationMm: 0, material: 'path-cobble', visibility: 'public',
      centerlineMm: [{ x: 4000, y: 7000 }, { x: 24_000, y: 7000 }, { x: 48_000, y: 30_000 }],
    }
    const junction = [{ x: 13_000, y: 0 }, { x: 14_000, y: 17_000 }]
    doc.paths = [path, { ...path, id: 'junction', widthMm: 1800, centerlineMm: junction }]
    const props = planPropFill(doc, { kind: 'road', id: path.id }, {
      ...base, pattern: 'road', rotation: 'aligned', side: 'both', count: 38, setbackMm: 600,
    })
    expect(props).toHaveLength(38)
    const normalSigns = new Set<number>()
    const headings = new Set<number>()
    for (const prop of props) {
      const heading = prop.rotationDeg
      headings.add(Math.round(heading))
      const [a, b] = heading === 0 ? path.centerlineMm : path.centerlineMm.slice(1)
      const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
      const { x, y } = prop.positionMm
      normalSigns.add(Math.sign(dx * (y - a.y) - dy * (x - a.x)))
      expect(Math.abs(Math.atan2(dy, dx) * 180 / Math.PI - heading)).toBeLessThan(1)
      const shape = footprint(prop)
      expect(streetFootprintsOverlap(shape, streetFootprint(junction), 900)).toBe(false)
      expect(streetFootprintsOverlap(shape, streetFootprint([a, b]), path.widthMm / 2 + 600)).toBe(false)
      expect(distancePointToSegmentMm(prop.positionMm, a, b).distMm).toBeLessThan(path.widthMm / 2 + 1600)
    }
    expect(normalSigns).toEqual(new Set([-1, 1]))
    expect(headings.size).toBeGreaterThan(1)

    const north = planPropFill(doc, { kind: 'road', id: path.id }, {
      ...base, pattern: 'road', rotation: 'aligned', side: 'left', count: 10, setbackMm: 600,
    })
    expect(north).toHaveLength(10)
    expect(north.filter(p => p.rotationDeg === 0).every(p => p.positionMm.y < 7000)).toBe(true)
  })

  it('stops at available area and the requested hard limit', () => {
    const tiny = blank(190, 160)
    expect(planPropFill(tiny, { kind: 'ground', id: tiny.terrainAreas[0].id }, base)).toEqual([])
    expect(planPropFill(tiny, { kind: 'room', id: 'deleted' }, base)).toEqual([])
    expect(planPropFill(tiny, { kind: 'ground', id: tiny.terrainAreas[0].id }, { ...base, maxScale: NaN })).toEqual([])
    const wide = blank(350_000, 310_000)
    const lots = planPropFill(wide, { kind: 'ground', id: wide.terrainAreas[0].id }, { ...base, count: 50_000, pattern: 'grid' })
    expect(lots).toHaveLength(MAX_FILL_PROPS)
  }, 12_000)

  it('spreads a small number of roadside items over the full street and retries obstructed positions', () => {
    const doc = blank(120_000, 15_000)
    const floorId = doc.floors[0].id
    doc.paths.push({ id: 'lane', floorId, kind: 'road', material: 'path-gravel', widthMm: 3000,
      visibility: 'public', elevationMm: 0, centerlineMm: [{ x: 0, y: 7500 }, { x: 120_000, y: 7500 }] })
    const source = { kind: 'road', id: 'lane' } as const
    const options = { ...base, pattern: 'road', items: [lantern], side: 'left', count: 4 } as const
    const lamps = planPropFill(doc, source, options)
    expect(lamps).toHaveLength(4)
    for (const [i, lamp] of lamps.entries()) expect(Math.abs(lamp.positionMm.x - (i * 30_000 + 15_000))).toBeLessThan(1200)
    doc.props = [{ ...lamps[0], id: 'reserved' }]
    expect(planPropFill(doc, source, options)).toHaveLength(4)
  })

  it('supports a short painted road for small props', () => {
    const doc = blank()
    const path: PathV2 = { id: 'short-lane', floorId: doc.floors[0].id, kind: 'road', widthMm: 550, elevationMm: 0,
      visibility: 'public', material: 'path-gravel', centerlineMm: [{ x: 9000, y: 5000 }, { x: 9070, y: 5000 }] }
    doc.paths.push(path)
    const result = planPropFill(doc, { kind: 'road', id: path.id }, {
      ...base, items: [lantern], pattern: 'road', rotation: 'aligned', count: 2, spacingMm: 0,
    })
    expect(result).toHaveLength(2)
    expect(result[0].positionMm.y).toBeLessThan(5000)
    expect(result[1].positionMm.y).toBeGreaterThan(5000)
  })
})
