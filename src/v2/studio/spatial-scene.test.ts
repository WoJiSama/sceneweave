import { describe, expect, it } from 'vitest'
import { createBlankWorld, WorldStore } from '@sceneweave/core'
import { compileSpatialQuery, geologyForView, migrateFloatingShells, spatialSceneWithEnvironment } from '@sceneweave/terrain'
import { makeWorkspaceSession } from './open-project.js'
import { escarpmentPlacementSupport, openingView, prepareOpeningScene, previousFloatingGeometry, projectForExport, projectWorkspace, workspaceProjection } from './spatial-scene.js'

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
  it('prepares the same geometry for local, new and preview maps with independent edits and save state', async () => {
    const { store, upper } = workshop()
    const doc = store.getSnapshot()
    for (const [saved, preview] of [[true, false], [false, false], [false, true]]) {
      const session = await makeWorkspaceSession(doc, saved, 'folder', undefined, preview)
      const snapshot = session.store.getSnapshot()
      expect(session.preview).toBe(preview ? snapshot : null)
      expect(session.saved).toBe(saved ? snapshot : null)
      expect(session.containerId).toBe('folder')
      const first = projectWorkspace(snapshot, 'gm', upper, 'world')
      expect(first.scene).toBe(projectWorkspace(snapshot, 'gm', upper, 'single').scene)
      expect(first.view.rooms[0].elevationMm).toBe(30000)
      expect(session.store.addFloor({ name: 'Extra' })).toBeTruthy()
      expect(session.store.undo()).toBe(true)
      expect(session.store.getSnapshot()).toBe(snapshot)
      expect(store.getSnapshot()).toBe(doc)
    }
  })

  it('keeps prepared opening geometry tied to one immutable unfiltered host snapshot', async () => {
    const { store, upper, secret } = workshop()
    const doc = store.getSnapshot()
    await prepareOpeningScene(doc)
    const initial = workspaceProjection(doc, 'gm', 'world')(upper)
    expect(initial.scene).toBeDefined()
    expect(initial.scene).toBe(workspaceProjection(doc, 'gm', 'single')(secret).scene)
    expect(initial.view.rooms[0].elevationMm).toBe(30000)
    expect(workspaceProjection(doc, 'gm', 'world', ['rooms'])(upper).view.rooms).toEqual([])
    const player = workspaceProjection(doc, 'player', 'world')(upper)
    expect(player.scene).not.toBe(initial.scene)
    expect(JSON.stringify(player.scene)).not.toContain('Private layer')
    store.undo()
    expect(workspaceProjection(store.getSnapshot(), 'gm', 'world')(upper).view.rooms).toEqual([])
  })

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

  it('reopens a selected support and strips a private cliff from every workspace and export view', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 26000, heightMm: 26000 }))
    const positionMm = { x: 12000, y: 13000 }
    const cliff = store.addEscarpment({
      floorId: 'ground', highSide: 'left', visibility: 'gm',
      guideMm: [{ x: 3000, y: 10000 }, { x: 23000, y: 10000 }],
      stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 8000, overhangMm: 5000 }],
    })!
    expect(cliff).toBeTruthy()
    expect(store.addProp({ floorId: 'ground', visibility: 'public', name: 'Private shelf', spaceId: cliff,
      positionMm, elevationMm: 0, supportElevationMm: 8000, category: 'generic', layer: 'object',
      rotationDeg: 0, sizeMm: { width: 500, depth: 500, height: 500 } })).toBeTruthy()
    expect(store.addRoom({ floorId: 'ground', supportElevationMm: 0, spaceId: null, polygonMm: [
      { x: 9500, y: 12300 }, { x: 11500, y: 12300 }, { x: 11500, y: 14600 }, { x: 9500, y: 14600 },
    ] })).toBeTruthy()
    const doc = JSON.parse(JSON.stringify(store.getSnapshot()))
    for (const mode of ['world', 'single', 'xray'] as const) {
      const gm = projectWorkspace(doc, 'gm', 'ground', mode)
      const geology = geologyForView(gm.view)
      expect(geology.groundAt('ground', positionMm, undefined, 0)).toBe(0)
      expect(geology.groundAt('ground', positionMm, undefined, 8000)).toBeCloseTo(8000, 2)
      expect(gm.plan.props[0].supportElevationMm).toBe(8000)
      expect(gm.view.rooms[0].supportElevationMm).toBe(0)
      const player = projectWorkspace(doc, 'player', 'ground', mode)
      expect(player.plan.escarpments).toBeUndefined()
      expect(player.view.props).toHaveLength(0)
      expect(geologyForView(player.view).terrainIntervalsAt('ground', positionMm, 'host')).toHaveLength(1)
      expect(geologyForView(player.view).groundAt('ground', positionMm, undefined, 8000)).toBe(0)
    }
    expect(projectForExport(doc, 'player', 'ground', true).scene!.escarpments).toEqual([])
  })

  it('closes a square terrace and joins an open corner across independent tile boundaries', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 42000, heightMm: 40000 }))
    const station = { distanceMm: 0, bottomElevationMm: 0, topElevationMm: 5500 }
    const base = { floorId: 'ground', visibility: 'public' as const, highSide: 'right' as const, stations: [station] }
    const id = store.addEscarpment({ ...base, closed: true, guideMm: [
      { x: 5500, y: 4500 }, { x: 24500, y: 4500 }, { x: 24500, y: 23500 }, { x: 5500, y: 23500 },
    ] })!
    expect(id).toBeTruthy()
    const bend = store.addEscarpment({ ...base, guideMm: [
      { x: 32000, y: 8000 }, { x: 34000, y: 19000 }, { x: 39000, y: 27000 },
    ] })!
    expect(bend).toBeTruthy()
    const { view, scene } = projectWorkspace(store.getSnapshot(), 'gm', 'ground', 'world')
    const geo = geologyForView(view)
    const q = compileSpatialQuery(scene!)
    expect(geo.terrainSurfaceAt('ground', { x: 13500, y: 13500 })?.pointMm.elevationMm).toBe(5500)
    expect(geo.terrainSurfaceAt('ground', { x: 13500, y: 1200 })?.pointMm.elevationMm).toBe(0)
    const facets = Array.from(geo.tiles('ground')).flatMap(tile => tile.facets)
    expect(facets.some(facet => facet.entityId === id)).toBe(true)
    expect(facets.some(facet => facet.entityId === bend)).toBe(true)
    expect(q.traceSegment({ x: 38000, y: 18700, elevationMm: 2000 }, { x: 30000, y: 20100, elevationMm: 2000 }, 'movement')?.entityId).toBe(bend)
  })

  it('finds a private crest even on a nameless ground batch and keeps hosted foundations private', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 26000, heightMm: 24000 }))
    const host = 'ground'
    const id = store.addEscarpment({
      floorId: host, highSide: 'left', visibility: 'gm',
      guideMm: [{ x: 4000, y: 11000 }, { x: 22000, y: 11000 }],
      stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 8000, overhangMm: 5000 }],
    })!
    const upper = store.addFloor({ name: 'Crest', elevationMm: 8000, surfaceHostFloorId: host })!
    const cursor = { x: 13000, y: 13500, elevationMm: 8000 }
    const before = projectWorkspace(store.getSnapshot(), 'gm', upper, 'single')
    const support = escarpmentPlacementSupport(before.view, before.scene, cursor)
    expect(support).toEqual({ supportElevationMm: 8000, spaceId: id })
    expect(escarpmentPlacementSupport(before.view, before.scene, { ...cursor, y: 20000, elevationMm: 0 }))
      .toEqual({ supportElevationMm: 0, spaceId: undefined })
    const room = store.addRoom({ floorId: upper, ...support, polygonMm: [
      { x: 12000, y: 13000 }, { x: 14200, y: 13000 }, { x: 14200, y: 15200 }, { x: 12000, y: 15200 },
    ] })!
    expect(room).toBeTruthy()
    const doc = JSON.parse(JSON.stringify(store.getSnapshot()))
    for (const mode of ['world', 'single', 'xray'] as const) {
      const gm = projectWorkspace(doc, 'gm', upper, mode)
      expect(gm.view.rooms[0]).toMatchObject({ id: room.roomId, elevationMm: 8000, spaceId: id })
      expect(gm.view.walls.every(wall => wall.spaceId === id)).toBe(true)
      const player = projectWorkspace(doc, 'player', upper, mode)
      expect(player.view.rooms).toEqual([])
      expect(player.view.walls).toEqual([])
      expect(player.view.buildings).toEqual([])
      expect(escarpmentPlacementSupport(player.view, player.scene, cursor)).toBeUndefined()
    }
    expect(projectForExport(doc, 'player', upper, true).view.rooms).toEqual([])
  })

  it('reopens a migrated island with its legacy shell available as one undo', () => {
    const blank = createBlankWorld({ widthMm: 24000, heightMm: 24000 })
    expect(migrateFloatingShells(blank)).toBe(blank)
    expect(previousFloatingGeometry(blank, blank)).toBeUndefined()
    const source = new WorldStore(blank)
    const floorId = source.addFloor({ name: 'High island', elevationMm: 20000 })!
    const island = source.addTerrainArea({
      floorId, material: 'ground-grass', kind: 'ground', visibility: 'public', elevationMm: 20000, priority: 0,
      groundSupport: { mode: 'floating', depthMm: 6000 },
      polygonMm: [{ x: 4000, y: 4000 }, { x: 20000, y: 4000 }, { x: 20000, y: 20000 }, { x: 4000, y: 20000 }],
    })!
    expect(island).toBeTruthy()
    const before = source.getSnapshot()
    const after = migrateFloatingShells(before)
    const open = new WorldStore(after, { restoredGeometry: previousFloatingGeometry(before, after) })
    const ground = () => open.getSnapshot().terrainAreas.find(area => area.id === island)?.groundSupport
    expect(ground()).toMatchObject({ shell: 'contour' })
    expect(open.getSnapshot().relations).toEqual({ enabled: false, spatialVersion: 2 })
    expect(open.undo()).toBe(true)
    expect(ground()).toMatchObject({ shell: 'legacy' })
    expect(migrateFloatingShells(open.getSnapshot())).toBe(open.getSnapshot())
    expect(open.redo()).toBe(true)
    expect(ground()).toMatchObject({ shell: 'contour' })
  })
})
