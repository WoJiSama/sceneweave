import { describe, expect, it } from 'vitest'
import { createBlankWorld } from '../starter-scenes.js'
import { WorldStore } from '../commands.js'
import { parseWorldBlueprint, worldRelationsConfigSchema } from '../validate.js'
import { filterWorldForAudience } from '../audience.js'
import { createGroundSamplerMm } from '../relations/ground.js'
import { excavationTopMm, footprintInside } from './ownership.js'
import type { TerrainExcavationV2 } from './types.js'

const square = (lo: number, hi: number) => [
  { x: lo, y: lo }, { x: hi, y: lo }, { x: hi, y: hi }, { x: lo, y: hi },
]
const cut: TerrainExcavationV2 = {
  id: 'cut', floorId: 'ground', terrainFloorId: 'ground', visibility: 'gm',
  bottomElevationMm: -6000, clearHeightMm: 4400, polygonMm: square(2000, 12000),
}
const glass = {
  floorId: 'ground', centerMm: { x: 6000, y: 4000 }, baseElevationMm: 0, rotationDeg: 0, visibility: 'public',
  frame: 'radial', shape: { kind: 'dome', radiusMm: 2000, heightMm: 3000 }, sealMedium: true,
} as const

describe('editable world space', () => {
  it('keeps the old reader path free of new defaults and fails closed on the first spatial save', () => {
    const doc = createBlankWorld()
    const store = new WorldStore(doc)
    expect(store.getSnapshot()).toEqual(doc)
    expect(store.setEnvironment({ globalWaterLevelMm: 0 })).toBe(true)
    const saved = store.getSnapshot()
    expect(saved.relations).toEqual({ enabled: false, spatialVersion: 1 })
    expect(worldRelationsConfigSchema.omit({ spatialVersion: true }).safeParse(saved.relations).success).toBe(false)
    store.setWorldRelations({ enabled: true, autoBridge: false })
    expect(store.getSnapshot().relations).toMatchObject({ enabled: true, autoBridge: false, spatialVersion: 1 })
    store.setWorldRelations(null)
    expect(store.getSnapshot().relations).toEqual(saved.relations)
    expect(() => parseWorldBlueprint({ ...doc, relations: { enabled: true, spatialVersion: 3 } })).toThrow()
    expect(() => parseWorldBlueprint({ ...doc, environment: { ...doc.environment, globalWaterLevelMm: 1.1 } })).toThrow()
  })

  it('shares immutable terrain while editing glass and still validates all floor references', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.setFloorHeightfield('ground', {
      originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 3, rows: 3, rleMm: [9, 0],
    })).toBe(true)
    const before = store.getSnapshot()
    const id = store.addEnclosure(glass)!
    expect(id).toBeTruthy()
    expect(store.updateEnclosure(id, { centerMm: { x: 5200, y: 4500 } })).toBe(true)
    expect(store.getSnapshot().floors).toBe(before.floors)
    expect(store.updateEnclosure(id, { floorId: 'missing' })).toBe(false)
    expect(store.getSnapshot().floors).toBe(before.floors)
    expect(store.setFloorHeightfield('ground', { ...before.floors[0].heightfield!, rleMm: [1, 0] })).toBe(false)
  })

  it('rejects a cut that would displace an occupant, including in an edit preview', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.addExcavation(cut)).toBe(cut.id)
    const room = store.addRoom({ floorId: 'ground', polygonMm: square(3000, 8000) })!
    expect(store.getSnapshot().rooms[0]).toMatchObject({ spaceId: 'cut', elevationMm: -6000 })
    expect(store.getSnapshot().walls.every(w => w.spaceId === 'cut')).toBe(true)
    const before = store.getSnapshot()
    const sample = createGroundSamplerMm(filterWorldForAudience(before, 'gm'))
    expect(sample({ x: 4500, y: 4000 })).toBe(0)
    const preview = store.previewCommand(draft => draft.updateExcavation('cut', { polygonMm: square(4000, 12500) }))
    expect(preview).toHaveProperty('error')
    expect(store.deleteExcavation(cut.id)).toBe(false)
    expect(store.moveRoom(room.roomId, { x: 9000, y: 0 })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.setEntitySpace('rooms', room.roomId, null)).toBe(true)
    expect(store.getSnapshot().rooms[0].visibility).toBe('gm')
    expect(store.deleteExcavation(cut.id)).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').rooms).toHaveLength(0)
    store.undo()
    store.undo()
    expect(store.getSnapshot()).toBe(before)
    store.redo()
    expect(store.getSnapshot().rooms[0].spaceId).toBeUndefined()
  })

  it('allows independent footprints at the same XY on an upper surface and underground', () => {
    const store = new WorldStore(createBlankWorld())
    store.setWorldRelations({ enabled: true })
    store.addExcavation(cut)
    for (const elevationMm of [-6000, 0]) {
      expect(store.addRoom({ floorId: 'ground', polygonMm: square(3000, 8000), elevationMm })).toBeTruthy()
    }
    expect(store.getSnapshot().walls).toHaveLength(8)
    expect(filterWorldForAudience(store.getSnapshot(), 'gm').rooms).toHaveLength(2)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').rooms).toHaveLength(1)
    expect(footprintInside(square(1000, 9000), [
      { x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 5100, y: 10000 },
      { x: 5100, y: 4000 }, { x: 5000, y: 4000 }, { x: 5000, y: 10000 }, { x: 0, y: 10000 },
    ])).toBe(false)
  })

  it('keeps a floor paint inside a private cave off the public heightfield and supports explicit stacked room sites', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.addExcavation(cut)).toBe(cut.id)
    const polygonMm = square(3000, 8000)
    const paint = store.addTerrainArea({ floorId: 'ground', elevationMm: 0, polygonMm,
      visibility: 'public', material: 'ground-moss', kind: 'ground', priority: 2 })
    expect(paint).toBeTruthy()
    expect(store.getSnapshot().terrainAreas.find(area => area.id === paint)).toMatchObject({ spaceId: cut.id, elevationMm: -6000 })
    expect(store.addExcavation({ ...cut, id: 'deeper', bottomElevationMm: -13000, clearHeightMm: 6500 })).toBe('deeper')
    expect(store.addRoom({ floorId: 'ground', polygonMm })).toBeNull()
    expect(store.addRoom({ floorId: 'ground', polygonMm, spaceId: null })).toBeTruthy()
    expect(store.addRoundTower({ floorId: 'ground', centerMm: { x: 6000, y: 6000 }, radiusMm: 1800, spaceId: 'deeper' })).toBeTruthy()
    expect(store.getSnapshot().rooms.at(-1)).toMatchObject({ spaceId: 'deeper', elevationMm: -13000 })
    const player = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(player.terrainAreas.map(area => area.id)).toEqual(createBlankWorld().terrainAreas.map(area => area.id))
    expect(player.rooms.map(r => r.elevationMm)).toEqual([0])
  })

  it('uses the same linear arch pieces while natural remains flat', () => {
    const arch = { ...cut, ceiling: { kind: 'arch', axisDeg: 0, riseMm: 2000 } } as const
    const top = (y: number) => excavationTopMm(arch, { x: 4000, y })
    expect(top(7000)).toEqual(400)
    expect(top(2312.5)).toBeCloseTo((top(2000) + top(2625)) / 2)
    expect(excavationTopMm({ ...cut, ceiling: { kind: 'natural' } }, { x: 30, y: 44 })).toEqual(-1600)
  })

  it('chooses patches for new upper terrain, supports explicit surface hosts and rejects cycles', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = store.addFloor({ name: 'air', elevationMm: 25000 })!
    expect(store.getSnapshot().floors[1].terrainDomain).toBe('patches')
    const id = store.addTerrainArea({ floorId, elevationMm: 25000, polygonMm: square(0, 8500),
      visibility: 'gm', material: 'ground-rock', kind: 'ground', priority: 0 })!
    expect(store.getSnapshot().terrainAreas.at(-1)?.groundSupport).toEqual({ mode: 'auto', shell: 'contour' })
    for (const paving of [{ material: 'wood-floor' }, { material: 'ground-loam', townSurface: true }] as const) {
      expect(store.addTerrainArea({ floorId, elevationMm: 25000, polygonMm: square(8900, 11000),
        visibility: 'public', kind: 'ground', priority: 1, ...paving })).toBeTruthy()
      expect(store.getSnapshot().terrainAreas.at(-1)?.groundSupport).toBeUndefined()
    }
    expect(store.setEntitySpace('terrainAreas', id, id)).toBe(false)
    const upper = store.addFloor({ name: 'terrace', terrainDomain: 'none', surfaceHostFloorId: 'ground' })!
    expect(store.setFloorSpatial('ground', { visibility: 'gm' })).toBe(false)
    expect(store.deleteFloor('ground')).toBe(false)
    expect(store.setFloorSpatial(upper, { surfaceHostFloorId: undefined })).toBe(true)
    expect(store.setFloorSpatial('ground', { visibility: 'gm' })).toBe(true)
  })

  it('chooses the surface or a stacked cave atomically and never grades a tunnel into the host', () => {
    const store = new WorldStore(createBlankWorld())
    store.addExcavation(cut)
    store.addExcavation({ ...cut, id: 'deeper', bottomElevationMm: -12000 })
    const ring = square(3000, 8000), pointsMm = ring.slice(0, 3)
    const wall = { floorId: 'ground', pointsMm }
    expect(store.addWallChain(wall)).toEqual([])
    expect(store.addWallChain(wall, 'deeper')).toHaveLength(2)
    expect(store.getSnapshot().walls.every(w => w.spaceId === 'deeper' && w.elevationMm === -12000)).toBe(true)
    expect(store.addWallChain(wall, null)).toHaveLength(2)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').walls).toHaveLength(2)
    const road = { floorId: 'ground', centerlineMm: pointsMm, material: 'stone-floor', visibility: 'public',
      elevationMm: 0, kind: 'road', widthMm: 1200 } as const
    const relief = { originMm: { x: 0, y: 0 }, cols: 3, rows: 3, cellSizeMm: 500, rleMm: [9, 1500] }
    expect(store.addGradedRoad(road, relief, 'deeper')).toBeTruthy()
    expect(store.getSnapshot().floors[0].heightfield).toBeUndefined()
    expect(store.getSnapshot().paths[0]).toMatchObject({ spaceId: 'deeper', elevationMm: -12000 })
    expect(store.addGradedRoad(road, relief, null)).toBeTruthy()
    expect(store.getSnapshot().floors[0].heightfield).toEqual(relief)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').paths).toHaveLength(1)
    const before = store.getSnapshot()
    expect(store.addPath({ ...road, kind: 'stairs', toElevationMm: -2000 }, 'deeper')).toBeNull()
    expect(store.addPath(road, 'missing')).toBeNull()
    expect(store.getSnapshot()).toBe(before)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().floors[0].heightfield).toBeUndefined()
  })

  it('requires a separate publish action when changing private ownership, including through object patches', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.addExcavation(cut)).toBe(cut.id)
    const frame = store.addEnclosure({ ...glass, spaceId: cut.id })!
    const paint = store.addTerrainArea({ floorId: 'ground', elevationMm: 0, polygonMm: square(3000, 8000),
      visibility: 'public', material: 'ground-moss', kind: 'ground', priority: 1 })!
    const before = store.getSnapshot()
    expect(store.updateEnclosure(frame, { spaceId: undefined, visibility: 'public' })).toBe(false)
    expect(store.updateTerrainArea(paint, { spaceId: undefined, visibility: 'public' })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    for (const [key, id] of [['enclosures', frame], ['terrainAreas', paint]] as const) {
      expect(store.setEntitySpace(key, id, null)).toBe(true)
      const member = store.getSnapshot()[key]!.find(item => item.id === id)
      expect(member?.visibility).toBe('gm')
      expect(member?.spaceId).toBeUndefined()
      expect(filterWorldForAudience(store.getSnapshot(), 'player')[key]?.some(item => item.id === id)).not.toBe(true)
    }
    expect(store.updateEnclosure(frame, { visibility: 'public' })).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').enclosures?.map(item => item.id)).toEqual([frame])
  })

  it('bounds vertical complexity and sealed glass separately from ordinary glazing', () => {
    const store = new WorldStore(createBlankWorld())
    for (let i = 0; i < 8; i++) {
      expect(store.addEnclosure(glass)).toBeTruthy()
      expect(store.addExcavation({ ...cut, id: 'cut' + i, bottomElevationMm: i * 5000 })).toBeTruthy()
    }
    expect(store.addExcavation(cut)).toBeNull()
    expect(store.addEnclosure(glass)).toBeNull()
    expect(store.addEnclosure({ ...glass, sealMedium: false })).toBeTruthy()
    expect(store.addExcavation({ ...cut, polygonMm: square(14000, 19000) })).toBeTruthy()
    expect(store.addPrivacyMask({ floorId: 'ground', polygonMm: square(0, 2000), bottomElevationMm: -1 })).toBeNull()
    expect(store.addPrivacyMask({ floorId: 'ground', polygonMm: square(0, 2000), bottomElevationMm: 100, topElevationMm: 50 })).toBeNull()
  })
})
