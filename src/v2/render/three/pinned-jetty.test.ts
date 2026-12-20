import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, WorldStore } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { compileColliders, createTerrainProvider } from '@sceneweave/terrain'
import { describe, expect, it } from 'vitest'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

function fixture(crosses = false) {
  const doc = createBlankWorld({ theme: 'indoor', widthMm: 20_000, heightMm: 16_000 })
  const floorId = doc.floors[0].id
  const store = new WorldStore(doc)
  const roadId = store.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 1000, y: 4000 }, { x: crosses ? 12_000 : 7100, y: 4000 }],
    elevationMm: 0, widthMm: 1100, material: 'path-gravel', visibility: 'public' })!
  store.addTerrainArea({ id: 'water', floorId, kind: 'water', material: 'water-stream', polygonMm: [
    { x: 4500, y: 2600 }, { x: 9500, y: 2600 }, { x: 9500, y: 7200 }, { x: 4500, y: 7200 },
  ], visibility: 'public', priority: 1, elevationMm: -1200, fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm: -300 } })
  store.setWorldRelations({ enabled: true })
  const view = filterWorldForAudience(store.getSnapshot(), 'gm')
  const record = view.derivedRelations!.records.find(record => record.kind === (crosses ? 'path-water-bridge' : 'path-water-jetty'))!
  return { store, roadId, floorId, view, record }
}

const stations = [4.5, 5, 5.5, 6, 6.5, 7]
function heights(view: ReturnType<typeof filterWorldForAudience>) {
  const terrain = createTerrainProvider(view)
  return stations.map(x => Math.round(terrain.getHeightAt(x, 4) * 1000))
}

function meshHeight(view: ReturnType<typeof filterWorldForAudience>, pathId: string, jetty = true, x = 6) {
  const tracker = new ResourceTracker(), pack = createFantasyMedievalPack()
  try {
    const { group } = buildTerrain(view, pack, tracker, 'pure-3d', false, createTerrainProvider(view), 'balanced')
    group.updateMatrixWorld(true)
    const bridge = group.getObjectsByProperty('name', 'timber-bridge').find(node => node.userData.pathId === pathId)
    expect(Boolean(bridge?.userData.isJetty)).toBe(jetty)
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 6, 4), new THREE.Vector3(0, -1, 0))
    return ray.intersectObject(bridge!)[0].point.y
  } finally { tracker.disposeAll(); pack.disposeTextures() }
}

describe('pinned bridge geometry and source provenance', () => {
  it('preserves the flat jetty and its colliders after pinning, opening a save and disabling relations', () => {
    const { store, roadId, view, record } = fixture()
    const originalHeights = heights(view)
    expect(originalHeights).toEqual([16, 16, 16, 16, 16, 16])
    const originalMesh = meshHeight(view, record.entityId)
    const bridgeId = store.pinDerivedRelation(record, view)!
    expect(bridgeId).toBeTruthy()
    const pinned = store.getSnapshot().paths.find(path => path.id === bridgeId)!
    expect(pinned).toMatchObject({ bridgeProfile: 'jetty', kind: 'bridge', pinnedSource: { kind: 'path', id: roadId, key: record.key } })
    const reopened = new WorldStore(parseWorldBlueprint(JSON.parse(JSON.stringify(store.getSnapshot()))))
    const read = () => filterWorldForAudience(reopened.getSnapshot(), 'gm')
    const player = filterWorldForAudience(reopened.getSnapshot(), 'player')
    expect(player.paths.find(path => path.id === bridgeId)).toMatchObject({ bridgeProfile: 'jetty' })
    expect(player.paths.find(path => path.id === bridgeId)?.pinnedSource).toBeUndefined()
    expect(meshHeight(read(), bridgeId)).toBeCloseTo(originalMesh, 6)
    expect(heights(read())).toEqual(originalHeights)

    expect(reopened.setWorldRelations({ enabled: false })).toBe(true)
    expect(read().derivedRelations).toBeUndefined()
    expect(heights(read())).toEqual(originalHeights)
    expect(meshHeight(read(), bridgeId)).toBeCloseTo(originalMesh, 6)
    const boxes = compileColliders(read()).filter(item => item.tag === 'bridge' && item.id.startsWith(`bridge:${bridgeId}:`))
    expect(boxes.length).toBeGreaterThan(1)
    expect(boxes.every(box => Math.abs(box.maxY - .016) < 1e-8)).toBe(true)
    expect(reopened.setWorldRelations({ enabled: true })).toBe(true)
    expect(reopened.unpinDerivedRelation(record.intentOwner, record.key)).toBe(true)
    expect(reopened.getSnapshot().paths.some(path => path.id === bridgeId)).toBe(false)
    expect(read().derivedRelations?.records.find(candidate => candidate.key === record.key)?.entityId).toBe(record.entityId)
    expect(heights(read())).toEqual(originalHeights)
    expect(reopened.undo()).toBe(true)
    expect(reopened.getSnapshot().paths.some(path => path.id === bridgeId)).toBe(true)
    expect(reopened.redo()).toBe(true)
    expect(reopened.getSnapshot().paths.some(path => path.id === bridgeId)).toBe(false)
  })

  it('records an arch profile and removes only the identified same-floor fixed copy', () => {
    const { store, view, record } = fixture(true)
    const id = store.pinDerivedRelation(record, view)!
    const doc = store.getSnapshot(), bridge = doc.paths.find(path => path.id === id)!
    expect(bridge.bridgeProfile).toBe('arch')
    const upper = store.addFloor({ name: 'Upper', elevationMm: 4000 })!
    const next = store.getSnapshot()
    const differentFloor = { ...bridge, id: 'other-floor-bridge', floorId: upper }
    const manual = { ...bridge, id: 'manual-bridge', pinnedSource: undefined }
    const withCopies = new WorldStore({ ...next, paths: [...next.paths, manual, differentFloor] })
    expect(withCopies.unpinDerivedRelation(record.intentOwner, record.key)).toBe(true)
    expect(withCopies.getSnapshot().paths.map(path => path.id)).toEqual([record.intentOwner.id, manual.id, differentFloor.id])
  })

  it('keeps linked paths and pins intact when the fixed copy belongs to a locked layer', () => {
    const { store, roadId, record } = fixture()
    const layerId = store.addLayer('Bridge lock')!
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const id = store.pinDerivedRelation(record, view, { layerId })!
    expect(id).toBeTruthy()
    expect(store.updateLayer(layerId, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    expect(store.unpinDerivedRelation({ kind: 'path', id: roadId }, record.key)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
  })

  it.each([false, true])('keeps raised arches aligned when water merge is %s', autoWaterMerge => {
    const { store, floorId } = fixture()
    const original = store.getSnapshot()
    for (const includeWater of [false, true]) {
      const doc = parseWorldBlueprint({ ...original, relations: { enabled: true, autoWaterMerge }, paths: [{ ...original.paths[0], id: 'raised-bridge', kind: 'bridge',
        centerlineMm: [{ x: 5000, y: 4000 }, { x: 12_000, y: 4000 }], railing: true }], terrainAreas: [
        { id: 'raised-ground', floorId, kind: 'ground', material: 'wood-floor', priority: 2, elevationMm: 1000, visibility: 'public',
          polygonMm: [{ x: 1000, y: 1000 }, { x: 6250, y: 1000 }, { x: 6250, y: 6800 }, { x: 1000, y: 6800 }] },
        ...original.terrainAreas.filter(area => area.kind === 'ground'),
        ...(includeWater ? original.terrainAreas.filter(area => area.kind === 'water').map(area => ({ ...area,
          polygonMm: [{ x: 6500, y: 1900 }, { x: 10_000, y: 1900 }, { x: 10_000, y: 8000 }, { x: 6500, y: 8000 }],
        })) : []),
      ] })
      const view = filterWorldForAudience(doc, 'gm')
      const provider = createTerrainProvider(view)
      expect(provider.getHeightAt(8.5, 4)).toBeCloseTo(1.02, 6)
      expect(meshHeight(view, 'raised-bridge', false, 8.5)).toBeCloseTo(1.02, 2)
    }
  })

  it('keeps a legacy manual bridge at the same mesh height when a separate group stays fixed', () => {
    const { store: template, floorId } = fixture()
    const base = template.getSnapshot()
    const bridge = { ...base.paths[0], id: 'manual-bridge', kind: 'bridge' as const,
      centerlineMm: [{ x: 4800, y: 4000 }, { x: 12000, y: 4000 }] }
    const store = new WorldStore({ ...base, relations: { enabled: false }, paths: [bridge], terrainAreas: [...base.terrainAreas, {
      id: 'raised-bank', floorId, kind: 'ground', material: 'wood-floor', priority: 3, elevationMm: 1000, visibility: 'public',
      polygonMm: [{ x: 4500, y: 3000 }, { x: 4800, y: 3000 }, { x: 4800, y: 5100 }, { x: 4500, y: 5100 }],
    }] })
    for (const [i, x] of [3000, 4650, 6300].entries()) {
      expect(store.addProp({ id: `counter-${i}`, floorId, name: 'Counter', category: 'generic', moduleKind: 'counter',
        layer: 'object', visibility: 'public', positionMm: { x, y: 12000 }, elevationMm: 0, rotationDeg: 0,
        sizeMm: { width: 1600, height: 1100, depth: 520 } })).toBe(`counter-${i}`)
    }
    const read = () => filterWorldForAudience(store.getSnapshot(), 'gm')
    const controlHeight = meshHeight(read(), bridge.id, false, 8.5)
    expect(store.setWorldRelations({ enabled: true })).toBe(true)
    expect(Math.abs(meshHeight(read(), bridge.id, false, 8.5) - controlHeight)).toBeGreaterThan(.05)
    expect(store.bakeRelationGroup({ kind: 'prop', id: 'counter-1' })).toBe(true)
    expect(store.setWorldRelations({ enabled: false })).toBe(true)
    const fixed = read()
    expect(fixed.derivedRelations?.records.map(record => record.kind)).toEqual(['prop-joint', 'prop-joint'])
    expect(meshHeight(fixed, bridge.id, false, 8.5)).toBeCloseTo(controlHeight, 6)
  })
})
