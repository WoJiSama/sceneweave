import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, pointInPolygonMm, WorldStore, type PathV2 } from '@sceneweave/core'
import { createProjectStorage, exportProjectArchiveV2, importProjectArchiveV2 } from '@sceneweave/storage'
import { beginTerrainStroke, createTerrainProvider, floodLowlands, gradeRoad, gradeTerrain, reliefBounds } from '@sceneweave/terrain'
import { buildEchoisBlueprint } from './echois-exporter.js'
import { buildScene3DBundle } from './scene3d-exporter.js'

afterEach(() => vi.unstubAllGlobals())

const rect = (x: number, y: number, right: number, bottom: number) =>
  [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]

it('keeps sculpted heights, a graded road and an excavated lake editable after ZIP and IndexedDB round trips', async () => {
  const store = new WorldStore(createBlankWorld())
  const floorId = store.addFloor({ name: 'Reservoir', elevationMm: 4500 })!
  const player = () => filterWorldForAudience(store.getSnapshot(), 'player', floorId)
  const peak = { x: 16000, y: 4000 }
  const plateau = beginTerrainStroke(player().floor, peak, { mode: 'plateau', radiusMm: 2500, strengthMm: 2400 })
  expect(store.setFloorHeightfield(floorId, plateau.draft)).toBe(true)
  const road: Omit<PathV2, 'id'> = { floorId, kind: 'road', widthMm: 2000, elevationMm: 4500,
    visibility: 'public', material: 'path-cobble', centerlineMm: [{ x: 4000, y: 4000 }, peak] }
  const { heightfield } = gradeRoad(player(), road, { shoulderMm: 1000 })
  expect(store.addGradedRoad(road, heightfield!)).toBeTruthy()
  const basin = beginTerrainStroke(player().floor, { x: 6000, y: 12000 }, { mode: 'basin', radiusMm: 3000, strengthMm: 1200 })
  expect(store.setFloorHeightfield(floorId, basin.advance({ x: 12000, y: 12000 }, true))).toBe(true)
  const ponds = floodLowlands(player(), -300, 700, 600)
  expect(ponds).toHaveLength(1)
  expect(store.addWaterAreas(ponds)).toBe(true)
  const pond = player().terrainAreas[0]
  expect(store.setTerrainFluid(pond.id, { ...pond.fluid!, depthMm: 1500 })).toBe(true)
  const bed = gradeTerrain(player(), { kind: 'water', id: pond.id, shoulderMm: 900 })
  expect(bed.cutM3).toBeGreaterThan(0)
  expect(store.excavateWaterBed(pond.id, 4200, 1500, bed.heightfield)).toBe(true)

  const doc = store.getSnapshot()
  const unpacked = importProjectArchiveV2(exportProjectArchiveV2(doc))
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  await createProjectStorage().saveProject(unpacked)
  const loaded = (await createProjectStorage().loadProject(doc.id))!
  expect(loaded).toEqual(doc)
  expect(loaded.floors[0].heightfield).toBeUndefined()
  const view = filterWorldForAudience(loaded, 'player', floorId)
  const terrain = createTerrainProvider(view)
  expect(terrain.getHeightAt(10, 4)).toBeCloseTo(5.7)
  expect(terrain.getHeightAt(10, 12)).toBeCloseTo(2.7)
  expect(buildScene3DBundle(view).terrainAreas).toMatchObject([{ id: pond.id,
    fluid: { depth: 1.5, surfaceElevation: 4.2, bankWidth: 0.6 } }])
  expect(buildEchoisBlueprint(view).blueprint.terrain).toMatchObject({ minElevationMm: 2700, maxElevationMm: 6900 })
  const reopened = new WorldStore(loaded)
  const raise = beginTerrainStroke(view.floor, { x: 3000, y: 8000 }, { mode: 'raise', radiusMm: 2000, strengthMm: 300 })
  expect(reopened.setFloorHeightfield(floorId, raise.draft)).toBe(true)
  expect(reopened.undo()).toBe(true)
  expect(reopened.getSnapshot()).toEqual(doc)
})

it('does not bake private rooms, editor layer metadata or hidden water into a public grade or shoreline on auto-sized maps', () => {
  const legacy = createBlankWorld()
  legacy.floors[0].boundsMm = { x: 0, y: 0, width: 0, height: 0 }
  const edit = (includeSecrets: boolean) => {
    const store = new WorldStore(importProjectArchiveV2(exportProjectArchiveV2(legacy)))
    const floorId = legacy.floors[0].id
    const player = () => filterWorldForAudience(store.getSnapshot(), 'player')
    if (includeSecrets) {
      const layerId = store.addLayer('Private workshop')!
      expect(store.addRoom({ floorId, layerId, name: 'Secret loft', visibility: 'gm', elevationMm: 9400,
        polygonMm: rect(1000, 2000, 4000, 4000) })).toBeTruthy()
      expect(store.addTerrainArea({ floorId, layerId, id: 'private-pool', kind: 'water', visibility: 'gm',
        material: 'water-stream', priority: 8, elevationMm: -5000, polygonMm: rect(8000, 5000, 9000, 6000) })).toBeTruthy()
      expect(store.updateLayer(layerId, { visible: false })).toBe(true)
    }
    const view = player()
    const basin = beginTerrainStroke({ boundsMm: reliefBounds(view) }, { x: 8500, y: 5500 },
      { mode: 'basin', radiusMm: 3000, strengthMm: 1400 })
    expect(store.setFloorHeightfield(floorId, basin.draft)).toBe(true)
    const road: Omit<PathV2, 'id'> = { floorId, kind: 'road', widthMm: 1000, elevationMm: 0, visibility: 'public',
      material: 'path-cobble', centerlineMm: [{ x: 2000, y: 3000 }, { x: 14000, y: 3000 }] }
    const grade = gradeRoad(player(), road, { shoulderMm: 500, toMm: 600 })
    expect(store.addGradedRoad(road, grade.heightfield!)).toBeTruthy()
    expect(store.addWaterAreas(floodLowlands(player(), -200, 500, 200))).toBe(true)
    const loaded = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    const published = filterWorldForAudience(loaded, 'player')
    expect(published.terrainAreas.filter(area => area.kind === 'water')).toHaveLength(1)
    if (includeSecrets) {
      expect(loaded.layers).toMatchObject([{ name: 'Private workshop', visible: false }])
      expect(loaded.rooms[0].name).toBe('Secret loft')
      expect(loaded.terrainAreas.some(a => a.id === 'private-pool')).toBe(true)
    }
    return { view: published, scene: buildScene3DBundle(published), blueprint: buildEchoisBlueprint(published).json }
  }
  expect(edit(true)).toEqual(edit(false))
})

it('skips fully masked basins even on repeat fills, keeps existing water and does not trace partial mask edges', () => {
  const store = new WorldStore(createBlankWorld())
  const floorId = 'ground'
  const player = () => filterWorldForAudience(store.getSnapshot(), 'player')
  for (const x of [4000, 12000, 20000]) {
    const basin = beginTerrainStroke(player().floor, { x, y: 7000 }, { mode: 'basin', radiusMm: 2500, strengthMm: 1000 })
    expect(store.setFloorHeightfield(floorId, basin.draft)).toBe(true)
  }
  const fill = () => floodLowlands(player(), -100, 750, 300)
  const unmasked = fill()
  expect(unmasked).toHaveLength(3)
  const existing = { ...unmasked.find(a => pointInPolygonMm({ x: 4000, y: 7000 }, a.polygonMm))!, priority: 3 }
  expect(store.addTerrainArea({ ...existing, id: 'old-lake' })).toBe('old-lake')
  expect(store.addPrivacyMask({ floorId, polygonMm: rect(8000, 3000, 16000, 11000) })).toBeTruthy()
  expect(store.addPrivacyMask({ floorId, polygonMm: rect(20000, 3000, 24000, 11000) })).toBeTruthy()
  const additions = fill()
  expect(additions).toEqual(unmasked.filter(a => pointInPolygonMm({ x: 20000, y: 7000 }, a.polygonMm)))
  expect(store.addWaterAreas(additions)).toBe(true)
  expect(fill()).toEqual([])
  const loaded = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
  expect(loaded.terrainAreas.filter(a => a.kind === 'water')).toHaveLength(2)
  expect(loaded.terrainAreas).toContainEqual({ ...existing, id: 'old-lake' })
  expect(floodLowlands(filterWorldForAudience(loaded, 'player'), -100, 750, 300)).toEqual([])
})
