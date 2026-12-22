import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'
import { createBlankWorld, WorldStore } from '@sceneweave/core'
import { exportProjectArchiveV2, importProjectArchiveV2 } from './project-archive.js'
import { createProjectStorage } from './project-db.js'

it('preserves independent world geometry and opening settings across ZIP and IndexedDB', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  try {
    const store = new WorldStore(createBlankWorld())
    store.setEnvironment({ globalWaterLevelMm: 0, underwater: { visibilityMm: 42000 },
      sky: { lowClouds: [{ baseElevationMm: 18000, thicknessMm: 10000, seed: 42 }] },
      landscape: { baseFloorId: 'ground', extentMm: 650000 } })
    const floorId = store.addFloor({ name: 'Upper land', elevationMm: 22000 })!
    store.addTerrainArea({ floorId, kind: 'ground', material: 'ground-loam', visibility: 'public', priority: 0, elevationMm: 22000,
      polygonMm: [{ x: 0, y: 0 }, { x: 15000, y: 0 }, { x: 0, y: 15000 }] })
    expect(store.addExcavation({ floorId, terrainFloorId: floorId, bottomElevationMm: 16000, clearHeightMm: 3200, visibility: 'public',
      polygonMm: [{ x: 1000, y: 1000 }, { x: 6000, y: 2000 }, { x: 2000, y: 4000 }] })).toBeTruthy()
    const viewpointId = store.addCameraViewpoint({ floorId, name: 'Look up', positionMm: { x: 2000, y: 3000, elevationMm: 1200 },
      targetMm: { x: 6000, y: 8000, elevationMm: 25000 }, verticalFovDeg: 60, composition: 'world', roofMode: 'exterior' })!
    expect(store.setOpening3D({ kind: 'viewpoint', viewpointId })).toBe(true)
    const doc = store.getSnapshot()
    expect(doc.cameraViewpoints?.[0].visibility).toBe('gm')
    expect(importProjectArchiveV2(exportProjectArchiveV2(doc))).toEqual(doc)
    const storage = createProjectStorage()
    await storage.saveProject(doc)
    expect(await storage.loadProject(doc.id)).toEqual(doc)
    expect(store.deleteCameraViewpoint(viewpointId)).toBe(true)
    expect(store.getSnapshot().opening3D).toBeUndefined()
    store.undo()
    expect(store.getSnapshot().opening3D).toEqual(doc.opening3D)
  } finally {
    vi.unstubAllGlobals()
  }
})
