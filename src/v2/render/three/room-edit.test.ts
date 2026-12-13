import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, distancePointToSegmentMm, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import type { PointMm, WorldDocumentV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { hitTestWorldView2D } from '@sceneweave/render-canvas2d'
import { createEmptyHeightfield, encodeHeightfieldRle } from '@sceneweave/terrain'
import { buildArchitecture, buildPropNode, ResourceTracker } from './index.js'

function rectangle(left: number, top: number, right: number, bottom: number): PointMm[] {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

function meshes(root: THREE.Object3D, filter: (mesh: THREE.Mesh) => boolean): THREE.Mesh[] {
  const result: THREE.Mesh[] = []
  root.traverse(node => { if (node instanceof THREE.Mesh && filter(node)) result.push(node) })
  return result
}

describe('shared room edit across the map and sandbox', () => {
  it('regenerates wall apertures, roof and exposed foundations from the atomic edit and preserves grouped furniture', () => {
    const doc = createBlankWorld({ theme: 'indoor', widthMm: 14000, heightMm: 11000 })
    const floor = doc.floors[0]
    const heightfield = createEmptyHeightfield(floor.boundsMm)
    floor.heightfield = { ...heightfield, rleMm: encodeHeightfieldRle(Array<number>(heightfield.rows * heightfield.cols).fill(-850)) }
    const store = new WorldStore(doc)
    const westPolygon = rectangle(1000, 1000, 5000, 9000)
    const west = store.addRoom({ floorId: floor.id, polygonMm: westPolygon })!
    const east = store.addRoom({ floorId: floor.id, polygonMm: rectangle(5000, 1000, 9000, 9000) })!
    expect(store.updateBuildingRoof(east.buildingId, { style: 'hip', overhangMm: 0, hasChimney: false })).toBe(true)
    const partition = store.getSnapshot().walls.find(wall => wall.roomIds.length === 2)!

    const doorAt = { x: 5000, y: 4200 }, windowAt = { x: 5000, y: 6100 }
    const projection = (point: PointMm) => distancePointToSegmentMm(point, partition.startMm, partition.endMm).offsetMm
    const door = store.addOpening(partition.id, { kind: 'door', centerOffsetMm: projection(doorAt), widthMm: 900, state: 'open' })!
    const window = store.addOpening(partition.id, { kind: 'window', centerOffsetMm: projection(windowAt), widthMm: 1000, sillMm: 900 })!
    const furniture = [{ x: 6800, y: 5200 }, { x: 8200, y: 6200 }].map((positionMm, i) => ({
      kind: 'prop' as const,
      id: store.addProp({ floorId: floor.id, roomId: east.roomId, name: i === 0 ? 'Table' : 'Chair', category: 'generic',
        positionMm, sizeMm: { width: 650, depth: 600, height: 720 }, elevationMm: 0, rotationDeg: 0, layer: 'object', visibility: 'public' })!,
    }))
    const beforeMove = store.getSnapshot()
    expect(store.batchMoveEntities(floor.id, furniture, { x: 300, y: -250 })).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(beforeMove)
    expect(store.redo()).toBe(true)
    const before = store.getSnapshot()
    const pack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    function render(snapshot: WorldDocumentV2) {
      const view = filterWorldForAudience(snapshot, 'gm', floor.id)
      const { group } = buildArchitecture(view, pack, tracker)
      group.updateMatrixWorld(true)
      return { view, group }
    }
    function roofAt(root: THREE.Object3D, x: number, z: number) {
      const surfaces = meshes(root, mesh => mesh.name === 'pitched-roof-deck')
      return new THREE.Raycaster(new THREE.Vector3(x, 12, z), new THREE.Vector3(0, -1, 0)).intersectObjects(surfaces, false)
    }
    const skirts = (root: THREE.Object3D) => meshes(root, mesh => mesh.name === 'wall-foundation-skirt')
    try {
      const first = render(before)
      expect(roofAt(first.group, 8, 1.5).length).toBeGreaterThan(0)
      expect(roofAt(first.group, 10, 5)).toHaveLength(0)
      expect(skirts(first.group).some(mesh => mesh.userData.wallId === partition.id)).toBe(false)

      const editedPolygon = rectangle(5000, 2500, 10500, 7500)
      expect(store.reshapeRoom(east.roomId, editedPolygon)).toBe(true)
      const after = store.getSnapshot()
      const second = render(after)
      expect(after.rooms.find(room => room.id === west.roomId)?.polygonMm).toEqual(westPolygon)
      expect(after.buildings).toMatchObject([{ id: east.buildingId, roof: { style: 'hip', overhangMm: 0 } }])
      const seam = second.view.walls.filter(wall => wall.startMm.x === 5000 && wall.endMm.x === 5000)
      const [shared] = seam.filter(wall => wall.roomIds.length === 2)
      expect(seam).toHaveLength(3)
      expect(shared.openings.map(opening => opening.id)).toEqual([door, window])
      const solids = meshes(second.group, mesh => mesh.userData.wallId === shared.id && Boolean(mesh.userData.wallPart))
      const wallAt = (height: number, z: number) => new THREE.Raycaster(new THREE.Vector3(4.5, height, z), new THREE.Vector3(1, 0, 0))
        .intersectObjects(solids, false)
      expect(second.group.getObjectByName('door-frame')?.userData.openingId).toBe(door)
      expect(second.group.getObjectByName('window-frame')?.userData.openingId).toBe(window)
      expect(wallAt(1.4, doorAt.y / 1000)).toHaveLength(0)
      expect(wallAt(1.4, windowAt.y / 1000)).toHaveLength(0)
      expect(wallAt(0.4, windowAt.y / 1000)[0]?.object.name).toBe('wall-sill')
      expect(skirts(second.group).some(mesh => mesh.userData.wallId === shared.id)).toBe(false)
      for (const flank of seam.filter(wall => wall.roomIds.length === 1)) {
        const skirt = skirts(second.group).find(mesh => mesh.userData.wallId === flank.id)!
        const bounds = new THREE.Box3().setFromObject(skirt)
        expect(bounds.max.y).toBeCloseTo(0)
        expect(bounds.min.y).toBeLessThan(-0.5)
      }
      expect(roofAt(second.group, 8, 1.5)).toHaveLength(0)
      expect(roofAt(second.group, 10, 5).length).toBeGreaterThan(0)
      expect(after.props).toEqual(before.props)
      expect(after.props.map(prop => prop.positionMm)).toEqual([{ x: 7100, y: 4950 }, { x: 8500, y: 5950 }])
      for (const [i, prop] of second.view.props.entries()) {
        expect(hitTestWorldView2D(second.view, prop.positionMm)).toEqual(furniture[i])
        const node = buildPropNode(prop, second.view, pack, tracker, 'balanced', () => {})
        expect(node.position.toArray()).toEqual([prop.positionMm.x / 1000, 0, prop.positionMm.y / 1000])
      }

      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toEqual(before)
      const undone = render(store.getSnapshot())
      expect(roofAt(undone.group, 8, 1.5).length).toBeGreaterThan(0)
      expect(roofAt(undone.group, 10, 5)).toHaveLength(0)
      expect(skirts(undone.group).some(mesh => mesh.userData.wallId === partition.id)).toBe(false)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures()
    }
  })
})
