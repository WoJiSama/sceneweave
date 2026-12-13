import { describe, expect, it } from 'vitest'
import {
  buildFluidFootprintMm, createBlankWorld, filterWorldForAudience, isFluidGuideInsideMm, MAX_FLUID_BANK_OVERRIDES,
  parseWorldBlueprint, pointInPolygonMm, projectFluidCenterlineMm, resolveFluidSettings, sampleFluidWidthMm,
  serializeWorldBlueprint, strokeFluidFootprintMm, WorldStore, type FluidBankOverrideV2, type FluidSettingsV2, type TerrainAreaV2,
} from './index.js'

const point = (x: number, y: number) => ({ x, y })
const rect = (x: number, y: number, width: number, height: number) => [point(x, y), point(x + width, y), point(x + width, y + height), point(x, y + height)]
const floorId = 'ground'
const bank: FluidBankOverrideV2 = {
  start: { pointMm: point(3000, 1700), outwardMm: point(0, -1000), guideDistanceMm: 1000, guideSide: -1 },
  end: { pointMm: point(3900, 1700), outwardMm: point(0, -1000), guideDistanceMm: 1900, guideSide: -1 },
  lengthMm: 900, patch: { bank: 'rock', hard: true, decorative: false, wetness: 0.25 },
}

function river(): TerrainAreaV2 {
  const raw = [point(2000, 2200), point(4200, 2200), point(5200, 3100), point(7800, 3100)]
  const stroke = strokeFluidFootprintMm(raw, 1000)
  if ('reason' in stroke) throw new Error(`Unexpected stroke error ${stroke.reason}`)
  return { id: 'river', floorId, kind: 'water', material: 'water-stream', elevationMm: -300, priority: 1, visibility: 'public',
    polygonMm: stroke.polygonMm, fluid: { liquid: 'water', mode: 'river', bank: 'auto', footprint: 'stroke', centerlineMm: stroke.centerlineMm,
      widthMm: 1000, surfaceElevationMm: -140, seed: 3, styleVersion: 1, bankOverrides: [bank] } }
}

describe('authored fluids', () => {
  it('hides a fully masked bed and its texture, retaining the entire outline across a partial cover', () => {
    const doc = createBlankWorld()
    const area = { ...river(), textureAssetId: 'covered' }
    doc.assets.covered = { id: 'covered', mimeType: 'image/png' }
    doc.terrainAreas.push(area)
    doc.privacyMasks.push({ id: 'cover', floorId, polygonMm: rect(900, 900, 8000, 3500), preservePublicRooms: false })
    const player = filterWorldForAudience(doc, 'player')
    expect(player.terrainAreas.some(a => a.id === area.id)).toBe(false)
    expect(player.assets.covered).toBeUndefined()
    expect(filterWorldForAudience(doc, 'gm').terrainAreas).toContain(area)
    doc.privacyMasks[0].polygonMm = rect(900, 900, 5500, 3500)
    const partial = filterWorldForAudience(doc, 'player')
    expect(partial.terrainAreas.find(a => a.id === area.id)).toEqual(area)
    expect(partial.assets.covered).toEqual(doc.assets.covered)
  })

  it('preserves the world blueprint through a round trip and supplies settings for unconfigured water', () => {
    const doc = createBlankWorld({ theme: 'indoor' })
    const area = river()
    doc.terrainAreas.push(area)
    expect(parseWorldBlueprint(serializeWorldBlueprint(doc))).toEqual(parseWorldBlueprint(doc))
    expect(resolveFluidSettings({ id: 'unconfigured' })).toMatchObject({ liquid: 'water', mode: 'still', bank: 'auto', depthMm: 520, speedMmPerSec: 0 })
    const coolant = resolveFluidSettings({ id: area.id, fluid: { ...area.fluid!, liquid: 'coolant', mode: 'canal' } })
    expect(coolant).toMatchObject({ liquid: 'coolant', mode: 'canal', depthMm: 620, speedMmPerSec: 260, seed: 3, opacity: 0.86 })
    expect(coolant.centerlineMm).toBe(area.fluid!.centerlineMm)
  })

  it('samples authored distance and width without changing the base guide', () => {
    const result = strokeFluidFootprintMm([point(-3500, -1200), point(-2900, -1200), point(3500, -1200)], 800)
    expect(result).toMatchObject({ centerlineMm: [point(-3500, -1200), point(3500, -1200)] })
    if ('reason' in result) throw new Error(result.reason)
    const fluid: FluidSettingsV2 = { liquid: 'water', mode: 'river', bank: 'auto', footprint: 'stroke', widthMm: 800,
      centerlineMm: result.centerlineMm, widthPoints: [{ distanceMm: 3500, widthMm: 1800 }] }
    expect(projectFluidCenterlineMm(fluid.centerlineMm!, point(0, -800))).toMatchObject({ distanceMm: 3500, offsetMm: 400 })
    expect(sampleFluidWidthMm(fluid, 1750)).toBe(1300)
    expect(sampleFluidWidthMm(fluid, 7000)).toBe(800)
    const resized = buildFluidFootprintMm(fluid)
    if ('reason' in resized) throw new Error(resized.reason)
    expect(pointInPolygonMm(point(0, -460), result.polygonMm)).toBe(false)
    expect(pointInPolygonMm(point(0, -460), resized.polygonMm)).toBe(true)
    expect(resized.polygonMm.every(({ x, y }) => Number.isInteger(x) && Number.isInteger(y))).toBe(true)
    expect(strokeFluidFootprintMm([point(10, 10), point(14, 10)], 800)).toMatchObject({ centerlineMm: [] })
  })

  it('handles concave guide containment and intersections, including boundary touches', () => {
    const concave = [point(0, 0), point(4000, 0), point(4000, 4000), point(3000, 4000), point(3000, 1000),
      point(1000, 1000), point(1000, 4000), point(0, 4000)]
    expect(isFluidGuideInsideMm([point(500, 3500), point(3500, 3500)], concave)).toBe(false)
    expect(isFluidGuideInsideMm([point(500, 3500), point(500, 500), point(3500, 500), point(3500, 3500)], concave)).toBe(true)
    expect(isFluidGuideInsideMm([point(1000, 2000), point(1000, 1000), point(3000, 1000), point(3500, 2200)], concave)).toBe(true)
    expect(isFluidGuideInsideMm([point(0, 0), point(800, 800), point(0, 800), point(800, 0)], concave)).toBe(false)
  })

  it('commits width changes with their outline in one step, honours locked layers and retains local anchors on movement', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }), { expandFloorBounds: true })
    const layerId = store.addLayer('Rivers')!
    const area = river()
    const id = store.addTerrainArea({ ...area, layerId })!
    expect(id).toBe('river')
    const before = store.getSnapshot()
    expect(store.setTerrainFluid(id, { ...area.fluid!, widthMm: 1800, widthPoints: [{ distanceMm: 1200, widthMm: 2500 }] })).toBe(true)
    const widened = store.getSnapshot().terrainAreas.find(entry => entry.id === id)!
    expect(widened.polygonMm).not.toEqual(area.polygonMm)
    expect(widened.fluid?.bankOverrides).toEqual([bank])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.moveTerrainArea(id, point(-1500, 600))).toBe(true)
    const moved = store.getSnapshot().terrainAreas.find(entry => entry.id === id)!
    expect(moved.fluid?.centerlineMm?.[0]).toEqual(point(500, 2800))
    expect(moved.fluid?.bankOverrides?.[0].start).toEqual({ ...bank.start, pointMm: point(1500, 2300) })
    expect(store.updateLayer(layerId, { locked: true })).toBe(true)
    expect(store.setTerrainFluid(id, { ...moved.fluid!, reversed: true })).toBe(false)
    expect(store.moveTerrainArea(id, point(50, 0))).toBe(false)
  })

  it('keeps an ordinary polygon fixed when a guide, a different liquid and a different width are applied', () => {
    const original = { ...river(), polygonMm: rect(1000, 1000, 7000, 4000), fluid: undefined }
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    const id = store.addTerrainArea(original)!
    expect(store.setTerrainFluid(id, { liquid: 'lava', mode: 'river', bank: 'rock', widthMm: 2500,
      centerlineMm: [point(1400, 1200), point(6000, 4600)] })).toBe(true)
    const edited = store.getSnapshot().terrainAreas.find(area => area.id === id)!
    expect(edited.polygonMm).toEqual(original.polygonMm)
    expect(store.setTerrainFluid(id, { ...edited.fluid!, centerlineMm: [point(0, 0), point(2000, 2000)] })).toBe(false)
  })

  it('copies and moves a standalone liquid area between floors with matching relative water levels', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }), { expandFloorBounds: true })
    const area = river()
    store.addTerrainArea(area)
    const upper = store.addFloor({ name: 'Upper', elevationMm: 4100 })!
    const id = store.duplicateTerrainArea(area.id, { floorId: upper, offsetMm: point(300, 600) })!
    expect(id).not.toBe(area.id)
    const copy = store.getSnapshot().terrainAreas.find(entry => entry.id === id)
    expect(copy).toMatchObject({ floorId: upper, elevationMm: 3800, fluid: { surfaceElevationMm: 3960, centerlineMm: [point(2300, 2800),
      point(4500, 2800), point(5500, 3700), point(8100, 3700)], bankOverrides: [{ start: { pointMm: point(3300, 2300), outwardMm: point(0, -1000) } }] } })
    expect(store.moveTerrainAreaToFloor(id, floorId)).toBe(true)
    expect(store.getSnapshot().terrainAreas.find(entry => entry.id === id)).toMatchObject({ floorId, elevationMm: -300, fluid: { surfaceElevationMm: -140 } })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().terrainAreas.find(entry => entry.id === id)).toEqual(copy)
  })

  it('rejects invalid geometry, invalid physical ranges and oversized override data before committing', () => {
    const area = river()
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    expect(store.addTerrainArea(area)).toBe('river')
    const snapshot = store.getSnapshot()
    expect(store.addTerrainArea({ ...area, id: 'outside', fluid: { ...area.fluid!, centerlineMm: [point(0, 0), point(2000, 2000)] } })).toBeNull()
    for (const patch of [
      { depthMm: -1 }, { opacity: 1.01 }, { speedMmPerSec: 10_001 }, { widthMm: 249 }, { surfaceElevationMm: 200_000 },
      { widthPoints: [{ distanceMm: 10_000_000, widthMm: 600 }] }, { widthPoints: [{ distanceMm: 10, widthMm: 600 }, { distanceMm: 10, widthMm: 700 }] },
      { bankOverrides: Array.from({ length: MAX_FLUID_BANK_OVERRIDES + 1 }, () => bank) },
      { bankOverrides: [{ ...bank, start: { ...bank.start, outwardMm: point(0, 0) } }] },
    ]) expect(store.setTerrainFluid(area.id, { ...area.fluid!, ...patch })).toBe(false)
    expect(store.updateTerrainArea(area.id, { polygonMm: [point(0, 0), point(1000, 1000), point(0, 1000), point(1000, 0)] })).toBe(false)
    expect(store.getSnapshot()).toBe(snapshot)
  })

  it('rotates overrides and guides when placing and copying an assembly onto another floor', () => {
    const source = createBlankWorld({ theme: 'indoor', widthMm: 12000, heightMm: 10000 })
    source.id = 'fluid-source'
    const area = river()
    source.terrainAreas.push(area)
    const host = new WorldStore(createBlankWorld({ theme: 'indoor', widthMm: 45_000, heightMm: 30_000 }))
    const upper = host.addFloor({ name: 'Upper', elevationMm: 4500 })!
    const to = point(15000, 10000)
    const assembly = host.placeAssembly(source, { sourceFloorId: floorId, floorId: upper, anchorMm: to, quarterTurns: 1 })
    const placed = host.getSnapshot().terrainAreas.find(entry => entry.kind === 'water')!
    const from = assembly.source?.anchorMm
    if (!from) throw new Error('Assembly source anchor is missing')
    const transformed = (value: ReturnType<typeof point>) => point(to.x - (value.y - from.y), to.y + (value.x - from.x))
    expect(placed.fluid?.centerlineMm?.[0]).toEqual(transformed(area.fluid!.centerlineMm![0]))
    expect(placed.fluid?.bankOverrides?.[0].start).toEqual({ ...bank.start, pointMm: transformed(bank.start.pointMm), outwardMm: point(1000, 0) })
    expect(placed).toMatchObject({ floorId: upper, elevationMm: 4200, fluid: { surfaceElevationMm: 4360 } })
    const copy = host.duplicateAssembly(assembly.id, { floorId, anchorMm: point(30000, 10000), quarterTurns: 1 })
    expect(copy.id).not.toBe(assembly.id)
    const player = filterWorldForAudience(host.getSnapshot(), 'player', floorId)
    expect(player.terrainAreas.filter(entry => entry.kind === 'water')).toMatchObject([{ floorId, elevationMm: -300, fluid: { surfaceElevationMm: -140 } }])
  })
})
