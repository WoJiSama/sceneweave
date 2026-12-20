import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from '../audience.js'
import { createBlankWorld } from '../starter-scenes.js'
import type { PointMm, RoomV2, TerrainAreaV2, WallV2, WorldViewV2 } from '../world.js'
import { resolveRelationsConfig } from './types.js'
import { resolveWaterRelations } from './water.js'
import { pointInWaterPolygon } from './water-types.js'
import { resolveWaterfronts } from './waterfront.js'

const rect = (x: number, y: number, right: number, bottom: number): PointMm[] =>
  [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]
const fixedOnly = resolveRelationsConfig({ enabled: true, autoWaterMerge: false, autoWaterfront: false })
const automatic = resolveRelationsConfig({ enabled: true })

function water(id: string, polygonMm: PointMm[], group?: string, level = 0): TerrainAreaV2 {
  return { id, kind: 'water', floorId: 'ground', visibility: 'public', priority: 1, material: 'water-stream',
    elevationMm: level - 800, polygonMm, ...(group && { bakedWaterGroup: group }),
    fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm: level } }
}

function makeView(areas: TerrainAreaV2[], audience: WorldViewV2['audience'] = 'gm') {
  const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
  doc.terrainAreas.push(...areas)
  return filterWorldForAudience(doc, audience)
}

const mergedSources = (result: ReturnType<typeof resolveWaterRelations>) =>
  result.records.filter(record => record.kind === 'water-merge').map(record => record.sourceIds)

describe('fixed water groups', () => {
  it('keeps fixed members active and separates neighbouring sources when global or per-source automatic joining is disabled', () => {
    const fixed = { ...water('fixed-a', rect(1500, 2500, 5500, 6500), 'opaque-water-group'), autoWaterMerge: false }
    const view = makeView([
      fixed, water('fixed-b', rect(5500, 2500, 10000, 6500), fixed.bakedWaterGroup),
      water('loose-a', rect(10000, 2500, 14500, 6500)), water('loose-b', rect(14500, 2500, 20000, 6500)),
    ])
    const off = resolveWaterRelations(view, fixedOnly)
    expect(off.waterRegions).toHaveLength(3)
    expect(mergedSources(off)).toEqual([['fixed-a', 'fixed-b']])
    const on = resolveWaterRelations(view, automatic)
    expect(on.waterRegions).toHaveLength(2)
    expect(mergedSources(on)).toEqual([['fixed-a', 'fixed-b'], ['loose-a', 'loose-b']])
    expect(JSON.stringify(off)).not.toContain(fixed.bakedWaterGroup)
    expect(JSON.stringify(on)).not.toContain(fixed.bakedWaterGroup)
    expect(resolveWaterRelations(view, fixedOnly)).toEqual(off)
  })

  it('derives a fixed waterfall only between compatible in-floor members of the same group', () => {
    const view = makeView([
      water('high', rect(2000, 2000, 7500, 10000), 'private-group-key', 835),
      water('low', rect(7500, 2000, 12500, 5500), 'private-group-key', -450),
      water('unfixed', rect(7500, 5500, 12500, 7100), undefined, -510),
      water('another-group', rect(7500, 7100, 12500, 8500), 'independent-group', -520),
      { ...water('coolant', rect(7500, 8500, 12500, 10000), 'private-group-key', -600), fluid: { liquid: 'coolant', mode: 'still', bank: 'rock', surfaceElevationMm: -600 } },
      { ...water('upstairs', rect(1000, 2000, 2000, 6000), 'private-group-key', -150), floorId: 'upper' },
    ])
    for (const config of [fixedOnly, automatic]) {
      const { falls, records } = resolveWaterRelations(view, config)
      expect(falls).toHaveLength(1)
      expect(falls[0]).toMatchObject({ highSourceId: 'high', lowSourceId: 'low', topElevationMm: 835, bottomElevationMm: -450 })
      expect(falls[0].pointsMm).toEqual([{ x: 7500, y: 2000 }, { x: 7500, y: 5500 }])
      expect(records).toHaveLength(1)
    }
  })

  it('lets an overlapping new source own its higher-priority patch without attaching to the fixed group', () => {
    const a = water('fixed-a', rect(2500, 2500, 8200, 10500), 'harbour-fixed')
    const b = water('fixed-b', rect(7800, 2500, 15500, 10500), 'harbour-fixed')
    const overlay = { ...water('overlay', rect(5600, 4200, 12000, 8100)), priority: 4 }
    const result = resolveWaterRelations(makeView([a, b, overlay]), automatic)
    expect(mergedSources(result)).toEqual([['fixed-a', 'fixed-b']])
    const group = result.waterRegions.find(region => region.sourceIds.includes(a.id))!
    expect(group.polygons).toHaveLength(1)
    expect(group.polygons[0].holesMm).toHaveLength(1)
    const covered = { x: 8100, y: 6800 }
    expect(pointInWaterPolygon(covered, group.polygons[0])).toBe(false)
    expect(result.waterRegions.filter(region => region.polygons.some(polygon => pointInWaterPolygon(covered, polygon)))
      .map(region => region.sourceIds)).toEqual([['overlay']])
    expect(result.falls).toEqual([])
  })

  it('invalidates cached joins when only a source group changes and keeps GM members out of the public result', () => {
    const a = water('a', rect(2000, 2000, 6000, 9500), 'frozen-group-key')
    const b = water('b', rect(6000, 2000, 10000, 9500), 'frozen-group-key')
    const secret = { ...water('private-source', rect(10000, 2000, 15000, 9500), 'frozen-group-key'), visibility: 'gm' as const }
    const gm = makeView([a, b, secret])
    expect(mergedSources(resolveWaterRelations(gm, fixedOnly))).toEqual([['a', 'b', 'private-source']])
    const reclassified = { ...gm, terrainAreas: gm.terrainAreas.map(item => item.id === b.id ? { ...item, bakedWaterGroup: 'changed-group' } : item) }
    expect(mergedSources(resolveWaterRelations(reclassified, fixedOnly))).toEqual([])
    expect(mergedSources(resolveWaterRelations(gm, fixedOnly))).toEqual([['a', 'b', 'private-source']])
    const player = makeView([a, b, secret], 'player')
    expect(player.derivedRelations!.records.filter(record => record.kind === 'water-merge').map(record => record.sourceIds)).toEqual([['a', 'b']])
    expect(JSON.stringify(player)).not.toMatch(/private-source|frozen-group-key/)
  })
})

function house(id: string, y: number, group?: string): { room: RoomV2; wall: WallV2 } {
  const room: RoomV2 = { id, floorId: 'ground', name: id, purpose: 'house', visibility: 'public', floorMaterial: 'wood-floor',
    elevationMm: 950, polygonMm: rect(4000, y, 7000, y + 3000), autoWaterfront: group ? false : undefined,
    ...(group && { bakedWaterGroup: group }) }
  const wall: WallV2 = { id: `${id}-wall`, floorId: 'ground', roomIds: [id], startMm: { x: 7000, y }, endMm: { x: 7000, y: y + 3000 },
    elevationMm: 950, heightMm: 2600, thicknessMm: 180, style: 'timber-cabin', blocksMovement: true, blocksSight: true,
    openings: [{ id: `${id}-door`, wallId: `${id}-wall`, kind: 'door', centerOffsetMm: 1200, heightMm: 2100, widthMm: 1100,
      sillMm: 0, state: 'open', locked: false, secret: false, revealed: true }] }
  return { room, wall }
}

describe('fixed waterfronts', () => {
  it.each([false, true])('resolves through the filtered document entry with the global relations switch set to %s', enabled => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    doc.relations = { enabled, autoWaterMerge: false, autoWaterfront: false }
    const houses = [house('fixed-room', 2500, 'estuary'), house('loose-room', 7000)]
    doc.rooms.push(...houses.map(item => item.room))
    doc.walls.push(...houses.map(item => item.wall))
    doc.terrainAreas.push(
      water('fixed-pool', rect(5000, 1500, 10000, 12000), 'estuary', 100),
      water('upper-pool', rect(10000, 1500, 13500, 6000), 'estuary', 100),
      water('lower-pool', rect(10000, 6000, 13500, 11900), 'estuary', -550),
      water('loose-a', rect(15000, 2000, 18500, 11000)),
      water('loose-b', rect(18500, 2000, 22000, 11000)),
    )
    const view = filterWorldForAudience(doc, 'player')
    const relations = view.derivedRelations!
    expect(relations.records.filter(record => record.kind === 'water-merge').map(record => record.sourceIds))
      .toEqual([['fixed-pool', 'upper-pool']])
    expect(relations.falls!.length).toBeGreaterThan(0)
    expect(relations.waterfronts!.map(pier => pier.roomId)).toEqual(['fixed-room'])
    expect(JSON.stringify(relations)).not.toContain('estuary')
  })

  it('only uses its own group when fixed, even when automatic waterfronts are off', () => {
    const bay = water('fixed-bay', rect(5200, 2000, 9700, 13200), 'docks-group')
    const foreign = { ...water('foreign-shoal', rect(7800, 2900, 12200, 4900), 'outside-group'), priority: 2 }
    const annex = water('empty-bay', rect(5000, 10800, 11200, 13200), 'outside-group')
    const doc = createBlankWorld({ widthMm: 18000, heightMm: 15000 })
    const houses = [house('pinned', 2300, 'docks-group'), house('ordinary', 6600), house('foreign-pinned', 10500, 'without-water')]
    doc.rooms.push(...houses.map(item => item.room))
    doc.walls.push(...houses.map(item => item.wall))
    doc.terrainAreas.push(bay, foreign, annex)
    const view = filterWorldForAudience(doc, 'gm')
    const off = resolveWaterfronts(view, fixedOnly)
    expect(off.waterfronts.map(pier => pier.roomId)).toEqual(['pinned'])
    const pier = off.waterfronts[0]
    expect(pier.platforms).toHaveLength(1)
    expect(pier.supports.length).toBeGreaterThan(2)
    expect(pier.sourceIds).toEqual(['fixed-bay'])
    expect(pier.supports.every(support => support.waterSourceId === 'fixed-bay')).toBe(true)
    expect(off.records[0].sourceIds).toEqual(['pinned', 'fixed-bay'])
    const on = resolveWaterfronts(view, automatic)
    expect(on.waterfronts.map(pier => pier.roomId)).toEqual(['ordinary', 'pinned'])
    expect(on.waterfronts.find(pier => pier.roomId === 'ordinary')?.sourceIds).toEqual(['fixed-bay'])
    expect(JSON.stringify(on)).not.toMatch(/docks-group|outside-group|without-water/)
  })

  it('does not substitute nearby public water for a hidden member of a fixed waterfront', () => {
    const doc = createBlankWorld({ widthMm: 18000, heightMm: 15000 })
    const basis = house('locked-pier', 2500, 'gm-basin-group')
    doc.rooms.push(basis.room)
    doc.walls.push(basis.wall)
    doc.terrainAreas.push(
      { ...water('private-bay', rect(5200, 2400, 10400, 6300), 'gm-basin-group'), visibility: 'gm', priority: 2 },
      water('public-neighbour', rect(5200, 1900, 11200, 7200)),
    )
    doc.relations = { enabled: true }
    const gm = resolveWaterfronts(filterWorldForAudience(doc, 'gm'), fixedOnly)
    expect(gm.waterfronts[0].sourceIds).toEqual(['private-bay'])
    const player = filterWorldForAudience(doc, 'player')
    expect(player.derivedRelations!.waterfronts ?? []).toEqual([])
    expect(player.derivedRelations!.records.some(record => record.kind === 'waterfront-pier')).toBe(false)
  })
})
