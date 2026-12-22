import { describe, expect, it } from 'vitest'
import { createBlankWorld, WorldStore } from '@sceneweave/core'
import { compileSpatialQuery, spatialSceneWithEnvironment } from '@sceneweave/terrain'
import { openingView, projectForExport, projectWorkspace, workspaceProjection } from './spatial-scene.js'

function workshop() {
  const store = new WorldStore(createBlankWorld({ widthMm: 12000, heightMm: 12000 }))
  const secret = store.addFloor({ name: 'Private layer', visibility: 'gm', elevationMm: 9000 })!
  const upper = store.addFloor({ name: 'Upper layer', elevationMm: 26000, surfaceHostFloorId: 'ground' })!
  expect(store.setFloorHeightfield('ground', {
    originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 25, rows: 25, rleMm: [625, 30000],
  })).toBe(true)
  expect(store.addRoom({ floorId: upper, polygonMm: [
    { x: 2000, y: 2000 }, { x: 6000, y: 2000 }, { x: 6000, y: 6000 }, { x: 2000, y: 6000 },
  ] })).toBeTruthy()
  return { store, secret, upper }
}

describe('workshop scene projection', () => {
  it('reuses a prepared world across floors only within its audience and layer projection', () => {
    const { store, secret, upper } = workshop()
    const doc = store.getSnapshot()
    const player = workspaceProjection(doc, 'player', 'world')
    const scene = player('ground').scene!
    expect(player(upper).scene).toBe(scene)
    expect(player(upper).view).toBe(scene.floors[1])
    expect(player(secret).scene).toBeUndefined()
    expect(workspaceProjection(doc, 'gm', 'world')(secret).scene).not.toBe(scene)
    expect(workspaceProjection(doc, 'player', 'world', [], true)(upper).scene).not.toBe(scene)
    expect(JSON.stringify(scene)).not.toContain('Private layer')
  })

  it('prioritises an explicit arrival and never opens a private saved shot for the player', () => {
    const { store, upper } = workshop()
    const viewpointId = store.addCameraViewpoint({ name: 'Survey', floorId: upper, composition: 'world',
      roofMode: 'exterior', verticalFovDeg: 50,
      positionMm: { x: 4000, y: 8000, elevationMm: 35000 }, targetMm: { x: 5000, y: 3000, elevationMm: 28000 } })!
    expect(store.setOpening3D({ kind: 'viewpoint', viewpointId })).toBe(true)
    const doc = store.getSnapshot()
    expect(openingView(doc)).toMatchObject({ floorId: upper, composition: 'world', pose: { id: viewpointId } })
    const fallback = { floorId: 'ground', composition: 'single', pose: undefined }
    expect(openingView(doc, 'ground')).toEqual(fallback)
    expect(openingView(doc, undefined, 'player')).toEqual(fallback)
    expect(store.updateCameraViewpoint(viewpointId, { visibility: 'public' })).toBe(true)
    expect(openingView(store.getSnapshot(), undefined, 'player')).toMatchObject({ floorId: upper,
      composition: 'world', pose: { id: viewpointId } })
  })

  it('derives the same support once for editing, publishing and subsequent sea level changes', () => {
    const { store, secret, upper } = workshop()
    const doc = store.getSnapshot()
    expect(doc.rooms[0].elevationMm).toBe(26000)
    for (const mode of ['world', 'single', 'xray'] as const) {
      const { plan, view, scene } = projectWorkspace(doc, 'player', upper, mode)
      expect(plan.rooms[0].elevationMm).toBe(30000)
      expect(view.rooms[0].elevationMm).toBe(30000)
      expect(scene!.floors.map(v => v.floor.id)).toEqual(['ground', upper])
      const query = compileSpatialQuery(scene!, { activeFloorId: upper, composition: mode })
      expect(query.supportBelow({ x: 7000, y: 7000, elevationMm: 32000 })?.pointMm.elevationMm).toBe(30000)
    }
    for (const whole of [true, false]) {
      const { scene, view } = projectForExport(doc, 'player', upper, whole)
      expect(scene!.floors).toContain(view)
      expect(view.floor.name).not.toContain('Upper')
      expect(view.rooms[0].elevationMm).toBe(30000)
      const next = spatialSceneWithEnvironment(scene!, { ...scene!.environment, globalWaterLevelMm: 34000 })
      expect(next.floors[1].rooms[0].elevationMm).toBe(30000)
      expect(JSON.stringify(next)).not.toContain('Private layer')
    }
    expect(() => projectForExport(doc, 'player', secret, false)).toThrow(/公开/)
    expect(projectForExport(doc, 'player', secret, true).view.floor.id).toBe('ground')
    expect(doc.rooms[0].elevationMm).toBe(26000)
  })

  it('keeps every private layer out of the empty player view and blocks all export choices', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.setFloorSpatial('ground', { visibility: 'gm' })).toBe(true)
    const doc = store.getSnapshot()
    const { floorId } = openingView(doc, undefined, 'player')
    expect(floorId).toBe('empty-player')
    expect(projectWorkspace(doc, 'player', floorId, 'world')).toMatchObject({
      view: { sourceId: 'empty-player', rooms: [] }, scene: undefined,
    })
    for (const whole of [true, false]) expect(() => projectForExport(doc, 'player', floorId, whole)).toThrow(/公开/)
  })
})
