import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, serializeWorldBlueprint, WorldStore,
  type EnvironmentStrokeV2, type WallV2 } from '@sceneweave/core'
import { daylightTime, lightReach, localEnvironment, naturalChanges } from './index.js'

const fog: EnvironmentStrokeV2 = { channel: 'fog', erase: false, radiusMm: 1800, strength: 0.7,
  softness: 0.6, visibility: 'public', pointsMm: [{ x: 3000, y: 3000 }] }

describe('map clock and painted environment', () => {
  it('is continuous at midnight and around the four lighting stops', () => {
    const e = createBlankWorld().environment
    for (const minute of [0, 360, 720, 1080, 1320]) {
      const left = daylightTime(e, (minute + 1439) % 1440), right = daylightTime(e, minute)
      expect(Math.abs(left.azimuth - right.azimuth)).toBeLessThan(0.7)
      expect(Math.abs(left.elevation - right.elevation)).toBeLessThan(0.4)
    }
    expect(daylightTime(e, -1).azimuth).toBe(e.sunAzimuthDeg)
  })
  it('uses the stronger brush, a smooth edge and per-channel erasure without enabling natural ground', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 6000, heightMm: 6000 }))
    const floor = store.getSnapshot().floors[0].id
    const shelter = { ...fog, strength: 1, channel: 'shelter' as const }
    const sample = () => localEnvironment(filterWorldForAudience(store.getSnapshot(), 'gm'))!
    expect(store.setEnvironmentPaint(floor, [shelter, fog, { ...shelter, strength: 0.25 }])).toBe(true)
    const field = sample()
    expect(field.shelter(3000, 3000)).toBe(1)
    expect(field.shelter(4300, 3000)).toBeGreaterThan(0)
    expect(field.shelter(4300, 3000)).toBeLessThan(1)
    expect(field.shelter(5500, 3000)).toBe(0)
    store.setEnvironmentPaint(floor, [shelter, fog, { ...shelter, radiusMm: 640, erase: true }])
    expect(sample().shelter(3000, 3000)).toBe(0)
    expect(sample().pixels.some((v,i) => i % 4 === 0 && v > 0)).toBe(true)
    store.undo()
    expect(sample().shelter(3000, 3000)).toBe(1)
    store.setVisualModule('wind', { enabled: false })
    expect(sample().shelter(3000, 3000)).toBe(0)
    expect(store.setEnvironmentPaint(floor, [{ ...fog, radiusMm: 3.4 }])).toBe(false)
    expect(store.setVisualModule('light', { minute: 1241 })).toBe(true)
    const saved = store.getSnapshot()
    expect(parseWorldBlueprint(serializeWorldBlueprint(saved))).toEqual(saved)
  })
  it('keeps isolated fine brush marks and smooth shelter edges across a large floor', () => {
    const doc = createBlankWorld({ widthMm: 650000, heightMm: 650000 })
    const before = filterWorldForAudience(doc, 'gm')
    const spot = { ...fog, channel: 'shelter' as const, strength: 1, radiusMm: 250, softness: 0.6 }
    doc.floors[0].environmentPaint = [spot, { ...spot, pointsMm: [{ x: 624000, y: 624000 }] }]
    const view = filterWorldForAudience(doc, 'gm')
    const local = localEnvironment(view)!
    expect(local.shelter(3000, 3000)).toBeCloseTo(1)
    expect(local.shelter(624000, 624000)).toBeCloseTo(1)
    expect(local.shelter(624350, 624000)).toBe(0)
    expect(local.shelter(100000, 100000)).toBe(0)
    const slope = Array.from({ length: 200 }, (_, i) => local.shelter(3100 + i, 3000))
    expect(slope[0]).toBeGreaterThan(0.88)
    expect(slope.at(-1)).toBeLessThan(0.04)
    for (let i = 1; i < slope.length; i++) expect(Math.abs(slope[i] - slope[i - 1])).toBeLessThan(0.015)
    expect(local.pixels.length).toBeLessThan(100000)
    expect(naturalChanges(before, view)).toEqual([])
  })

  it('keeps the local fog volume at the painted elevation and bounds raster work on dense terrain', () => {
    const view = filterWorldForAudience(createBlankWorld({ widthMm: 650000, heightMm: 650000 }), 'gm')
    view.floor.heightfield = { originMm: { x: 0, y: 0 }, rows: 3, cols: 3, cellSizeMm: 5000, rleMm: [9, 37250] }
    view.floor.environmentPaint = [fog]
    const patch = localEnvironment(view)!
    expect(patch.fog).toMatchObject({ low: 37250, high: 37250 })
    expect(patch.fog!.left).toBeLessThan(1310)
    expect(patch.fog!.right).toBeLessThan(5000)
    expect(patch.relief).toBe(37250)
    view.floor.environmentPaint = [{ ...fog, radiusMm: 100000, pointsMm: [{ x: 100, y: 100 }, { x: 649000, y: 649000 }] }]
    const broad = localEnvironment(view)!
    expect(broad.pixels.byteLength).toBeLessThan(2 * 1024 ** 2)
    expect(broad.fog!.right).toBeGreaterThan(640000)
  })

  it('releases the field after a full erase or bypass and ignores unpublished previews for players', () => {
    const doc = createBlankWorld()
    const view = filterWorldForAudience(doc, 'gm')
    view.floor.environmentPaint = [fog, { ...fog, erase: true, softness: 0, strength: 1, radiusMm: 2400 }]
    expect(localEnvironment(view)).toBeUndefined()
    view.floor.environmentPaint = [fog]
    view.environment.visuals3D = { air: { enabled: false } }
    expect(localEnvironment(view)).toBeUndefined()
    expect(localEnvironment(filterWorldForAudience(doc, 'player'), fog)).toBeUndefined()
  })

  it('filters private-only edits before deriving any influence and keeps unrelated module edits commutative', () => {
    const world = createBlankWorld(), id = world.floors[0].id
    const a = new WorldStore(world), b = new WorldStore(world)
    const paint = (store: WorldStore) => store.setEnvironmentPaint(id, [fog])
    const time = (store: WorldStore) => store.setVisualModule('light', { minute: 1187, lamps: 111 })
    const wind = (store: WorldStore) => store.setVisualModule('wind', { angle: 35 })
    paint(a)
    wind(a)
    time(a)
    time(b)
    wind(b)
    paint(b)
    expect(a.getSnapshot()).toEqual(b.getSnapshot())
    b.setEnvironmentPaint(id, [fog, { ...fog, channel: 'light', visibility: 'gm' }])
    const player = (store: WorldStore) => filterWorldForAudience(store.getSnapshot(), 'player')
    expect(player(b)).toEqual(player(a))
  })
  it('blocks the light behind a closed wall, and admits it through an open doorway', () => {
    const wall: WallV2 = { id: 'w', floorId: 'f', startMm: { x: 1000, y: -2000 }, endMm: { x: 1000, y: 2000 },
      roomIds: [], style: 'ruins-stone', elevationMm: 0, heightMm: 3000, thicknessMm: 200,
      blocksMovement: true, blocksSight: true, openings: [{ id: 'd', wallId: 'w', kind: 'door', centerOffsetMm: 2000,
        widthMm: 900, sillMm: 0, heightMm: 2100, state: 'closed', locked: false, secret: false, revealed: true }] }
    const east = () => lightReach({ walls: [wall] })({ x: 0, y: 0 }, 4000, 64)[0]
    expect(east()).toBe(1000)
    const reach = lightReach({ walls: [wall] })
    const first = reach({ x: 0, y: 0 }, 4000, 128)
    expect(reach({ x: 500, y: 0 }, 4000, 128)[0]).toBe(500)
    expect(reach({ x: 1500, y: 0 }, 4000, 64)[32]).toBe(500)
    expect(first[0]).toBe(1000)
    expect(reach({ x: 0, y: 0 }, 4000, 128)).toEqual(first)
    wall.openings[0].state = 'open'
    expect(east()).toBe(4000)
  })
})
