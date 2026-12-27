import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from '../audience.js'
import { createBlankWorld } from '../starter-scenes.js'
import type { PointMm, RoomV2, TerrainAreaV2, WallV2, WorldViewV2 } from '../world.js'
import { resolveRelationsConfig } from './types.js'
import { pointInWaterPolygon, getFluidSurfaceElevationMm } from './water-types.js'
import { indexWaterBounds, resolveWaterRelations, waterBounds } from './water.js'
import { resolveWaterfronts } from './waterfront.js'

const rectangle = (x: number, y: number, right: number, bottom: number): PointMm[] =>
  [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]
const config = resolveRelationsConfig({ enabled: true })
const pond = (id: string, polygonMm: PointMm[], surfaceElevationMm = 0): TerrainAreaV2 => ({
  id, floorId: 'ground', kind: 'water', visibility: 'public', priority: 1, elevationMm: surfaceElevationMm - 900,
  material: 'water-stream', polygonMm, fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm },
})

function courtyardView() {
  const doc = createBlankWorld({ widthMm: 18000, heightMm: 18000 })
  doc.terrainAreas.push(
    pond('north', rectangle(2000, 2000, 10000, 4000)),
    pond('south', rectangle(2000, 8000, 10000, 10000)),
    pond('left', rectangle(2000, 3900, 4000, 8100)),
    pond('right', rectangle(8000, 3900, 10000, 8100)),
    pond('corner', rectangle(10000, 10000, 13000, 12500)),
    pond('covered', rectangle(5000, 2400, 5500, 3150)),
  )
  return { doc, view: filterWorldForAudience(doc, 'gm') }
}

it('queries exact point bounds across negative cells, shared boundaries and broad sheets', () => {
  const sheet = waterBounds(rectangle(-80000, -80000, 80000, 80000))
  const entries = [{ id: 'sheet', bounds: sheet },
    { id: 'left', bounds: waterBounds(rectangle(-8500, -600, -8000, 100)) },
    { id: 'right', bounds: waterBounds(rectangle(-8000, -100, -7400, 600)) },
    ...Array.from({ length: 5 }, (_, i) => ({ id: String(i), bounds: waterBounds(rectangle(-7700, i, -7500, i + 1)) }))]
  const index = indexWaterBounds(entries)
  const ids = (x: number, y: number, lookup = index) => {
    const found: string[] = []
    lookup.atPoint({ x, y }, entry => found.push(entry.id))
    return found
  }
  expect(ids(-8000, 0)).toEqual(['left', 'right', 'sheet'])
  expect(ids(-7600, 2)).toEqual(['right', '1', '2', 'sheet'])
  expect(ids(-7900, 100)).toEqual(['right', 'sheet'])
  expect(ids(80000, 80000)).toEqual(['sheet'])
  expect(ids(80001, 80000)).toEqual([])
  expect(ids(-8000.001, 0)).toEqual(['left', 'sheet'])
  expect(ids(-8000.001, 0, indexWaterBounds(entries.slice(0, 3)))).toEqual(['sheet', 'left'])
  expect(index(waterBounds(rectangle(-8200, -120, -7800, 120)))).toEqual(entries.slice(0, 3))
  expect(index(sheet)).toEqual(entries)
})

describe('effective water topology', () => {
  it('keeps an island hole and clips overlapping source fragments without welding corner-only contacts', () => {
    const { view } = courtyardView()
    const snapshot = JSON.stringify(view.terrainAreas)
    const result = resolveWaterRelations(view, config)
    expect(result.waterRegions).toHaveLength(2)
    const ring = result.waterRegions.find(item => item.sourceIds.includes('north'))!
    expect(ring.sourceIds).toEqual(['covered', 'left', 'north', 'right', 'south'])
    expect(ring.polygons).toHaveLength(1)
    const [shape] = ring.polygons
    expect(shape.holesMm).toHaveLength(1)
    expect(pointInWaterPolygon({ x: 6000, y: 6000 }, shape)).toBe(false)
    expect(pointInWaterPolygon({ x: 3000, y: 7900 }, shape)).toBe(true)
    const fragmentsAt = (p: PointMm) => ring.fragments.filter(fragment => fragment.polygons.some(polygon => pointInWaterPolygon(p, polygon)))
    expect(fragmentsAt({ x: 2900, y: 3950 })).toHaveLength(1)
    expect(fragmentsAt({ x: 5200, y: 2800 })).toHaveLength(1)
    expect(ring.shores.some(edge => edge.startMm.x === 4000 && edge.endMm.x === 4000)).toBe(true)
    expect(ring.shores.some(edge => edge.startMm.y === 3900 && edge.endMm.y === 3900)).toBe(false)
    expect(result.records.map(record => record.kind)).toEqual(['water-merge'])
    expect(resolveWaterRelations({ ...view, terrainAreas: [...view.terrainAreas].reverse() }, config)).toEqual(result)
    expect(JSON.stringify(view.terrainAreas)).toBe(snapshot)
  })

  it('preserves shape caches when non-water state changes and invalidates adjacent pieces after a source edit', () => {
    const { view } = courtyardView()
    const first = resolveWaterRelations(view, config)
    const unrelated = resolveWaterRelations({ ...view, name: 'New title' }, config)
    expect(unrelated).toBe(first)
    const modified = { ...view, terrainAreas: view.terrainAreas.map(area => area.id === 'left' ? {
      ...area, polygonMm: rectangle(2000, 4400, 4000, 7800),
    } : area) }
    const next = resolveWaterRelations(modified, config)
    expect(next.waterRegions.length).toBeGreaterThan(first.waterRegions.length)
    const corner = (value: typeof first) => value.waterRegions.find(region => region.sourceIds[0] === 'corner')?.fragments[0].polygons[0]
    expect(corner(next)).toBe(corner(first))
  })

  it('derives only exposed descending interfaces and clips foam to the lower basin', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
    doc.terrainAreas.push(pond('low', rectangle(6000, 3000, 12500, 9000), -420), {
      ...pond('high', rectangle(2400, 4100, 9000, 8100), 780), priority: 3, packId: 'ocean-archipelago',
    }, { ...pond('coolant', rectangle(9000, 4100, 10000, 4600), 1200),
      fluid: { liquid: 'coolant', mode: 'still', bank: 'rock', surfaceElevationMm: 1200 } },
    pond('point', rectangle(9000, 8100, 10000, 9600), 1900))
    const view = filterWorldForAudience(doc, 'gm')
    const result = resolveWaterRelations(view, config)
    const east = result.falls.find(fall => fall.highSourceId === 'high' && fall.lowSourceId === 'low' && fall.downstreamUnit.x === 1)!
    expect(east.topElevationMm).toBe(780)
    expect(east.bottomElevationMm).toBe(-420)
    expect(east.pointsMm.every(point => point.x === 9000 && point.y >= 4600)).toBe(true)
    expect(east.packId).toBe('ocean-archipelago')
    expect(east.foamPolygons.some(polygon => pointInWaterPolygon({ x: 9100, y: 6500 }, polygon))).toBe(true)
    expect(east.foamPolygons.some(polygon => pointInWaterPolygon({ x: 8900, y: 6500 }, polygon))).toBe(false)
    expect(result.falls.some(edge => edge.highSourceId === 'coolant' || edge.lowSourceId === 'coolant')).toBe(false)
    expect(result.falls.some(edge => edge.highSourceId === 'point' && edge.lowSourceId === 'high')).toBe(false)
  })

  it.each([5123, 5126])('shares rounded split vertices on sloped overlap and the falling face at x=%i', x => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    const a = { ...pond('a', [{ x: 1000, y: 1000 }, { x: 5000, y: 1000 }, { x, y: 7000 }, { x: 1000, y: 7000 }]), priority: 2 }
    const b = pond('b', rectangle(3500, 2000, 8000, 6000))
    doc.terrainAreas.push(a, b)
    const atLevel = resolveWaterRelations(filterWorldForAudience(doc, 'gm'), config)
    expect(atLevel.waterRegions).toHaveLength(1)
    expect(atLevel.falls).toHaveLength(0)
    const [one] = atLevel.waterRegions
    expect(one.polygons).toHaveLength(1)
    const [first, second] = one.fragments
    const joinA = { x: Math.round(5000 + (x - 5000) / 6), y: 2000 }
    const joinB = { x: Math.round(5000 + (x - 5000) * 5 / 6), y: 6000 }
    expect(first.polygons[0].outerMm).toEqual(expect.arrayContaining([joinA, joinB]))
    expect(second.polygons[0].outerMm).toEqual(expect.arrayContaining([joinA, joinB]))
    expect(one.shores).not.toContainEqual(expect.objectContaining({ startMm: joinA, endMm: joinB }))
    b.fluid!.surfaceElevationMm = -800
    const descending = resolveWaterRelations(filterWorldForAudience(doc, 'gm'), config)
    expect(descending.falls).toHaveLength(1)
    expect(descending.falls[0].pointsMm).toEqual([joinA, joinB])
  })

  it('joins a sloped edge even when both contact vertices lie in the middle of the longer edge', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    doc.terrainAreas.push(pond('tall', [{ x: 1000, y: 1000 }, { x: 5000, y: 1000 }, { x: 6000, y: 7000 }, { x: 1000, y: 7000 }]),
      pond('small', [{ x: 5300, y: 2800 }, { x: 8000, y: 2800 }, { x: 8000, y: 5200 }, { x: 5700, y: 5200 }]))
    const { waterRegions } = resolveWaterRelations(filterWorldForAudience(doc, 'gm'), config)
    expect(waterRegions).toHaveLength(1)
    const tall = waterRegions[0].fragments.find(fragment => fragment.sourceId === 'tall')!
    expect(tall.polygons[0].outerMm).toEqual(expect.arrayContaining([{ x: 5300, y: 2800 }, { x: 5700, y: 5200 }]))
  })

  it('discards mask-created shore and waterfall edges and keeps hidden levels out of a player result', () => {
    const doc = createBlankWorld({ widthMm: 14000, heightMm: 12000 })
    doc.terrainAreas.push(pond('high', rectangle(2000, 2000, 7000, 8000), 960), pond('low', rectangle(7000, 2000, 12000, 8000), -280),
      { ...pond('secret', rectangle(8000, 3000, 9500, 4500), 2790), visibility: 'gm', priority: 3 })
    doc.privacyMasks.push({ id: 'mask', floorId: 'ground', preservePublicRooms: false, polygonMm: rectangle(6700, 3500, 7500, 6300) })
    const view = filterWorldForAudience(doc, 'player')
    const result = resolveWaterRelations(view, config)
    expect(result.falls).toHaveLength(2)
    for (const fall of result.falls) expect(fall.pointsMm.every(point => point.y <= 3500) || fall.pointsMm.every(point => point.y >= 6300)).toBe(true)
    expect(result.waterRegions.some(region => region.shores.some(({ startMm, endMm }) => startMm.x === 6700 && endMm.x === 6700))).toBe(false)
    expect(JSON.stringify(result)).not.toContain('secret')
    doc.terrainAreas.at(-1)!.fluid!.surfaceElevationMm = 200
    expect(resolveWaterRelations(filterWorldForAudience(doc, 'player'), config)).toEqual(result)
  })

  it.each([false, true])('never generates an across-mask bridge when the water merge option is %s', autoWaterMerge => {
    const doc = createBlankWorld({ widthMm: 20000, heightMm: 16000 })
    doc.relations = { enabled: true, autoWaterMerge }
    doc.paths.push({ id: 'road', floorId: 'ground', kind: 'road', material: 'path-gravel', widthMm: 1600,
      visibility: 'public', elevationMm: 0, centerlineMm: [{ x: 1000, y: 4000 }, { x: 14000, y: 4000 }] })
    doc.privacyMasks.push({ id: 'cloak', floorId: 'ground', preservePublicRooms: false, polygonMm: rectangle(4100, 2500, 10000, 6000) })
    const observe = (x: number) => {
      const variant = { ...doc, terrainAreas: [pond('w', [
        { x, y: 3300 }, { x: 9500, y: 3300 }, { x: 9500, y: 7400 }, { x: 5500, y: 7400 }, { x: 5500, y: 5000 }, { x, y: 5000 },
      ], -300)] }
      return filterWorldForAudience(variant, 'player').paths.filter(path => path.kind === 'bridge')
    }
    expect(observe(4200)).toEqual([])
    expect(observe(5000)).toEqual([])
  })

  it('uses exact explicit and implicit water levels and honors local opt-out and global disable', () => {
    const { view } = courtyardView()
    const water = view.terrainAreas.find(area => area.id === 'north')!
    expect(getFluidSurfaceElevationMm(view, water)).toBe(0)
    const implicit = { ...water, fluid: undefined, elevationMm: -900 }
    expect(getFluidSurfaceElevationMm(view, implicit)).toBe(-740)
    expect(getFluidSurfaceElevationMm({ floor: { ...view.floor, implicitWaterLevel: 'bed' } }, implicit)).toBe(-900)
    expect(resolveWaterRelations(view, { ...config, autoWaterMerge: false })).toEqual({ waterRegions: [], falls: [], records: [] })
    const detached = { ...view, terrainAreas: view.terrainAreas.map(area => area === water ? { ...water, autoWaterMerge: false } : area) }
    const outputs = resolveWaterRelations(detached, config)
    expect(outputs.waterRegions.find(region => region.sourceIds.includes('north'))?.sourceIds).toEqual(['north'])
  })
})

function house(): { room: RoomV2; wall: WallV2 } {
  const room: RoomV2 = { id: 'house', floorId: 'ground', name: 'Boathouse', purpose: 'house', polygonMm: rectangle(3700, 3000, 7000, 6700),
    elevationMm: 1000, floorMaterial: 'wood-floor', visibility: 'public', packId: 'modern-urban' }
  const wall: WallV2 = { id: 'door-wall', floorId: 'ground', startMm: { x: 7000, y: 3000 }, endMm: { x: 7000, y: 6700 },
    roomIds: [room.id], style: 'timber-cabin', thicknessMm: 180, elevationMm: 1000, heightMm: 2600, blocksSight: true, blocksMovement: true,
    openings: [{ id: 'door', wallId: 'door-wall', kind: 'door', state: 'open', locked: false, secret: false, revealed: true,
      centerOffsetMm: 1800, heightMm: 2100, widthMm: 1000, sillMm: 0 }],
  }
  return { room, wall }
}

export function waterfrontFixture() {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
  const { room, wall } = house()
  doc.rooms.push(room)
  doc.walls.push(wall)
  doc.terrainAreas.push(pond('harbour', rectangle(4800, 1800, 13200, 8800), 200))
  const filtered = filterWorldForAudience(doc, 'gm')
  const water = resolveWaterRelations(filtered, config)
  const view: WorldViewV2 = { ...filtered, derivedRelations: {
    records: water.records, byEntityId: {}, foundations: [], junctions: [], fenceWallIds: [], waterRegions: water.waterRegions, falls: water.falls,
  } }
  const { waterfronts } = resolveWaterfronts(view, config)
  return { doc, view, room, wall, waterfronts }
}

describe('waterfront grounding', () => {
  it('adds supports beneath the lowest occupied floor and provides a door-aligned walkable platform', () => {
    const { view, room, waterfronts } = waterfrontFixture()
    expect(waterfronts).toHaveLength(1)
    const [dock] = waterfronts
    expect(dock.packId).toBe(room.packId)
    expect(dock.elevationMm).toBe(room.elevationMm)
    expect(dock.platforms.some(platform => pointInWaterPolygon({ x: 8050, y: 4800 }, platform))).toBe(true)
    expect(dock.supports.length).toBeGreaterThan(4)
    expect(dock.supports.every(support => support.waterSourceId === 'harbour' && support.positionMm.x > 4800)).toBe(true)
    expect(dock.entrances).toEqual([{ startMm: { x: 7000, y: 4300 }, endMm: { x: 7000, y: 5300 } }])
    expect(dock.rails.some(rail => rail.startMm.x === 7000 && rail.endMm.x === 7000)).toBe(false)
    const upper = { ...room, id: 'upper', elevationMm: 4600, buildingId: 'boathouse' }
    expect(resolveWaterfronts({ ...view, rooms: [{ ...room, buildingId: 'boathouse' }, upper] }, config).waterfronts
      .map(item => item.roomId)).toEqual(['house'])
  })

  it('removes the platform when the entrance is hidden, any overlap loses to paths, and disable restores the room', () => {
    const { view, wall, room } = waterfrontFixture()
    const secret = { ...wall, openings: wall.openings.map(door => ({ ...door, secret: true, revealed: false })) }
    const hidden = resolveWaterfronts({ ...view, walls: [secret] }, config).waterfronts[0]
    expect(hidden.platforms).toEqual([])
    expect(hidden.supports.length).toBeGreaterThan(0)
    const path = { id: 'deck', floorId: 'ground', kind: 'bridge' as const, centerlineMm: [{ x: 7000, y: 4800 }, { x: 9200, y: 4800 }],
      widthMm: 2400, elevationMm: room.elevationMm, visibility: 'public' as const, material: 'bridge-timber' as const }
    expect(resolveWaterfronts({ ...view, paths: [path] }, config).waterfronts[0].platforms).toEqual([])
    expect(resolveWaterfronts({ ...view, rooms: [{ ...room, autoWaterfront: false }] }, config).waterfronts).toEqual([])
  })
})
