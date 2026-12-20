import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, layoutBuildingDetails, moveBuildingDetail, WorldStore,
  type BuildingProfileV2, type WorldDocumentV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { describe, expect, it } from 'vitest'
import { buildArchitecture } from './architecture.js'
import { resolvePickHits3D } from './engine.js'
import { ResourceTracker } from './resource-tracker.js'
import { WallRenderBatches } from './wall-render-batches.js'

function fixture() {
  const world = createBlankWorld({ theme: 'indoor', widthMm: 30_000, heightMm: 30_000 })
  const store = new WorldStore(world)
  const pack = createFantasyMedievalPack()
  const tracker = new ResourceTracker()
  const created = store.addRoom({
    floorId: world.floors[0].id,
    polygonMm: [{ x: 2000, y: 3000 }, { x: 12_000, y: 3000 }, { x: 12_000, y: 9000 }, { x: 2000, y: 9000 }],
  })!
  const front = store.getSnapshot().walls.find(wall => wall.roomIds.includes(created.roomId)
    && wall.startMm.y === 3000 && wall.endMm.y === 3000)!
  const window = store.addOpening(front.id, { kind: 'window', widthMm: 1050, centerOffsetMm: 2400, sillMm: 850 })!
  const door = store.addOpening(front.id, { kind: 'door', widthMm: 920, centerOffsetMm: 5000 })!
  store.updateBuildingRoof(created.buildingId, { style: 'gable', ridgeAxis: 'x', pitchDeg: 40, hasChimney: true })
  const worldWithProfile = (profile: BuildingProfileV2): WorldDocumentV2 => {
    const snapshot = store.getSnapshot()
    return { ...snapshot, buildings: snapshot.buildings.map(building => building.id === created.buildingId ? { ...building, profile } : building) }
  }
  const mount = (doc = store.getSnapshot(), audience: 'gm' | 'player' = 'gm') => {
    const view = filterWorldForAudience(doc, audience)
    const architecture = buildArchitecture(view, pack, tracker)
    architecture.group.updateMatrixWorld(true)
    return { view, ...architecture }
  }
  return { store, created, front, window, door, worldWithProfile, mount, tracker,
    dispose() { tracker.disposeAll(); pack.disposeTextures() } }
}

function faceNode(root: THREE.Object3D, index: number) {
  return root.getObjectsByProperty('name', 'building-facade').find(node => node.userData.edgeIndex === index)
}

function parts(root: THREE.Object3D, kind: string) {
  return root.getObjectsByProperty('name', 'building-attachment-' + kind)
}

function mesh(root: THREE.Object3D, name: string) {
  const object = root.getObjectByName(name)
  expect(object).toBeInstanceOf(THREE.Mesh)
  return object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
}

describe('building attributes through the 3D architecture entry point', () => {
  it('adopts only the edited chimney on a diagonal row and keeps its neighbour on the legacy mesh', () => {
    const { store, mount, dispose } = fixture()
    try {
      const floorId = store.getSnapshot().floors[0].id
      const worldPoint = (u: number, v: number) => ({
        x: Math.round(17_000 + u * .5 - v * Math.sqrt(.75)),
        y: Math.round(10_000 + u * Math.sqrt(.75) + v * .5),
      })
      const unit = (u: number) => store.addRoom({ floorId, polygonMm: [
        worldPoint(u, 0), worldPoint(u + 7000, 0), worldPoint(u + 7000, 4700), worldPoint(u, 4700),
      ] })!
      const a = unit(0), b = unit(7000)
      expect(a.buildingId).toBe(b.buildingId)
      for (const [row, u] of [[a, 0], [b, 7000]] as const) {
        expect(store.updateRoomFrontage(row.roomId, { roof: { style: 'gable', material: 'slate',
          pitchDeg: 40, ridgeAxis: 'y', overhangMm: 220, hasChimney: true, chimneyPositionMm: worldPoint(u + 3800, 1650) },
        storeys: 2, roofTone: 'sage', wallStyle: 'tavern-masonry' })).toBe(true)
      }
      const currentRoof = (id: string) => store.getSnapshot().rooms.find(room => room.id === id)!.frontage!.roof
      const groupFor = (root: THREE.Object3D, id: string) =>
        root.children.find(node => node.userData.roofGroup && node.userData.roomId === id)!
      const read = () => {
        const { group, view } = mount()
        return { group, view, selected: groupFor(group, a.roomId), neighbour: groupFor(group, b.roomId) }
      }
      const initial = read()
      const initialNeighbour = initial.neighbour
      expect(initial.selected.getObjectByName('stone-chimney')).toBeDefined()
      expect(parts(initial.selected, 'chimney')).toEqual([])
      const legacyNeighbour = mesh(initialNeighbour, 'stone-chimney')
      const legacyDeck = mesh(initialNeighbour, 'pitched-roof-deck')

      expect(store.updateRoomFrontage(a.roomId, { roof: { ...currentRoof(a.roomId), hasChimney: false } })).toBe(true)
      expect(read().selected.getObjectByName('stone-chimney')).toBeUndefined()
      expect(store.updateRoomFrontage(a.roomId, { roof: { ...currentRoof(a.roomId), hasChimney: true } })).toBe(true)
      const enabled = read()
      const attachment = parts(enabled.selected, 'chimney')[0]
      expect(attachment.userData.pickTarget).toMatchObject({ id: 'auto:chimney', roomId: a.roomId })
      expect(enabled.selected.getObjectByName('stone-chimney')).toBeUndefined()
      expect(mesh(enabled.neighbour, 'stone-chimney').position).toEqual(legacyNeighbour.position)
      expect(mesh(enabled.neighbour, 'pitched-roof-deck').geometry.getAttribute('position').array)
        .toEqual(legacyDeck.geometry.getAttribute('position').array)
      expect(parts(enabled.neighbour, 'chimney')).toEqual([])

      const origin = new THREE.Vector3(attachment.position.x, attachment.position.y + 3, attachment.position.z)
      const hits = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0)).intersectObject(enabled.group, true)
      expect(resolvePickHits3D(hits, { audience: 'gm', root: enabled.group })).toMatchObject({
        id: a.roomId, kind: 'room', attachmentId: 'auto:chimney',
        grabPositionMm: currentRoof(a.roomId).chimneyPositionMm,
      })
      const room = enabled.view.rooms.find(room => room.id === a.roomId)!
      const building = enabled.view.buildings.find(building => building.id === a.buildingId)!
      const layout = layoutBuildingDetails(enabled.view, room, building)
      const chimney = layout.attachments.find(item => item.id === 'auto:chimney')!
      const destination = worldPoint(3000, 1900)
      const moved = moveBuildingDetail(room, layout, chimney, destination)!
      expect(store.upsertBuildingAttachmentOverride(building.id, { ...moved, style: 'industrial', color: '#114488' }, room.id)).toBe(true)
      const edited = parts(read().selected, 'chimney')[0]
      expect(edited.userData.pickTarget.positionMm).toEqual(destination)
      expect(mesh(edited, 'roof-chimney-metal-stack').material.color.getHexString()).toBe('114488')
      expect(store.upsertBuildingAttachmentOverride(building.id, { ...moved, deleted: true }, room.id)).toBe(true)
      expect(parts(read().selected, 'chimney')).toEqual([])
      expect(store.undo()).toBe(true)
      expect(parts(read().selected, 'chimney')[0].userData.pickTarget.positionMm).toEqual(destination)
    } finally { dispose() }
  })

  it('keeps authored doors and windows, applies per-face finishes and combines repetitive geometry', () => {
    const { mount, front, worldWithProfile, tracker, dispose } = fixture()
    let batches: WallRenderBatches | undefined
    try {
      const { group: legacy } = mount()
      expect(legacy.getObjectByName('stone-chimney')).toBeInstanceOf(THREE.Mesh)
      expect(legacy.getObjectByName('building-facade')).toBeUndefined()
      const doc = worldWithProfile({
        facadeStyle: 'shuttered', windowSpacingMm: 1850,
        faceOverrides: {
          0: { facadeStyle: 'shopfront', wallStyle: 'plaster-timber', tint: '#772e45', awning: true },
          1: { facadeStyle: 'arched-stone', windowSpacingMm: 2900 },
          2: { facadeStyle: 'half-timber', windowSpacingMm: 3000 },
          3: { facadeStyle: 'bay-balcony', balcony: true },
        },
      })
      const { group, view } = mount(doc)
      const building = view.buildings[0], room = view.rooms[0]
      const layout = layoutBuildingDetails(view, room, building)
      expect(layout.faces.map(face => face.style)).toEqual(['shopfront', 'arched-stone', 'half-timber', 'bay-balcony'])
      expect(layout.faces[1].baysMm.length).toBe(2)
      expect(layout.faces[2].baysMm.length).toBe(3)
      const wall = group.children.find(node => node.userData.wallId === front.id)!
      expect(wall.getObjectByName('door-frame')).toBeDefined()
      expect(wall.getObjectByName('window-frame')).toBeDefined()
      const wallBody = wall.getObjectByName('wall-solid') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial[]>
      expect(wallBody.material.some(material => material.color.getHexString() === '772e45')).toBe(true)

      const awning = parts(group, 'awning')[0]
      const cloth = mesh(awning, 'facade-awning-canvas')
      expect(cloth.material.color.getHexString()).toBe('772e45')
      expect(cloth.geometry.index!.count).toBeGreaterThan(36)
      expect(new THREE.Box3().setFromObject(awning).min.z).toBeLessThan(2)
      expect(mesh(faceNode(group, 1)!, 'facade-stone-arch-voussoir').geometry.index!.count).toBeGreaterThan(36)
      expect(mesh(faceNode(group, 2)!, 'facade-timber-brace').geometry.index!.count).toBeGreaterThan(36)
      expect(mesh(parts(group, 'balcony')[0], 'facade-balcony-deck').castShadow).toBe(true)
      expect(faceNode(group, 1)!.userData.pickTarget).toMatchObject({
        kind: 'buildingFace', id: room.id, edgeIndex: 1, buildingId: building.id,
      })
      const facade = faceNode(group, 1)!
      const glass = mesh(facade, 'facade-stone-arch-glass')
      const y = new THREE.Box3().setFromObject(glass).getCenter(new THREE.Vector3()).y
      const hits = new THREE.Raycaster(new THREE.Vector3(13.3, y, 4.5), new THREE.Vector3(-1, 0, 0), 0, 2)
        .intersectObject(group, true)
      expect(hits.some(hit => hit.object === glass)).toBe(true)
      expect(resolvePickHits3D(hits, { audience: 'gm', root: group })).toMatchObject({
        kind: 'room', id: room.id, edgeIndex: 1,
      })
      expect(group.getObjectsByProperty('name', 'stone-chimney')).toHaveLength(1)
      expect(parts(group, 'chimney')).toHaveLength(0)

      batches = new WallRenderBatches(group, tracker)
      new THREE.Scene().add(group, batches.group).updateMatrixWorld(true)
      batches.render(() => {
        expect(cloth.layers.mask).toBe(0)
        expect(batches!.group.children.some(node => node.visible && node.userData.renderProxy)).toBe(true)
      }, true, true)
      expect(cloth.layers.mask).toBe(1)
      const wider = mount(worldWithProfile({ facadeStyle: 'shuttered', windowSpacingMm: 2850 })).group
      const narrower = mount(worldWithProfile({ facadeStyle: 'shuttered', windowSpacingMm: 1340 })).group
      const wideSlats = mesh(faceNode(wider, 2)!, 'facade-shutter-louver')
      const narrowSlats = mesh(faceNode(narrower, 2)!, 'facade-shutter-louver')
      expect(narrowSlats.geometry.index!.count).toBeGreaterThan(wideSlats.geometry.index!.count)
      expect(narrowSlats.userData.wallDetailLod).toBe(true)
    } finally { batches?.dispose(); dispose() }
  })

  it('places authorable attachments on the rendered wall and sampled roof and respects deletion and cutaway', () => {
    const { mount, worldWithProfile, dispose } = fixture()
    try {
      const profile: BuildingProfileV2 = {
        storeys: 2, storeyHeightMm: 2850, facadeStyle: 'shuttered',
        attachments: { chimney: true, chimneyStyle: 'industrial', dormers: 'auto', flowerboxes: true,
          flowerTone: 'ivory', ivy: 'light', doorLantern: true },
        attachmentOverrides: [
          { id: 'auto:chimney', kind: 'chimney', positionMm: { x: 9300, y: 5200 }, color: '#645662', offsetMm: 290 },
          { id: 'red-box', kind: 'flowerbox', edgeIndex: 0, alongRatio: .7, color: '#ac1935', offsetMm: 400 },
        ],
      }
      const { view, group, applyRoofMode } = mount(worldWithProfile(profile))
      const chimney = parts(group, 'chimney')[0]
      expect(chimney.position.toArray()).toEqual([9.3, expect.any(Number), 5.2])
      expect(mesh(chimney, 'roof-chimney-metal-stack').material.color.getHexString()).toBe('645662')
      expect(group.getObjectsByProperty('name', 'stone-chimney')).toHaveLength(0)
      expect(parts(group, 'dormer').length).toBeGreaterThan(0)
      expect(mesh(parts(group, 'dormer')[0], 'roof-dormer-deck').geometry.index!.count).toBeGreaterThan(36)
      expect(mesh(parts(group, 'door-lantern')[0], 'facade-lantern-cage').geometry.index!.count).toBeGreaterThan(36)
      expect(parts(group, 'ivy').length).toBeGreaterThan(0)
      const custom = parts(group, 'flowerbox').find(node => node.userData.pickTarget.id === 'red-box')!
      expect(mesh(custom, 'facade-flowerbox-blossoms').material.color.getHexString()).toBe('ac1935')
      const building = view.buildings[0], room = view.rooms[0]
      const layout = layoutBuildingDetails(view, room, building)
      const placement = layout.attachments.find(piece => piece.id === 'red-box')!
      const base = mount(worldWithProfile({
        ...profile, attachmentOverrides: profile.attachmentOverrides!.map(item => item.id === 'red-box' ? { ...item, offsetMm: 0 } : item),
      }))
      const unshifted = parts(base.group, 'flowerbox').find(node => node.userData.pickTarget.id === 'red-box')!
      expect(custom.userData.pickTarget).toMatchObject({
        kind: 'buildingAttachment', id: 'red-box', roomId: room.id, buildingId: building.id,
        edgeIndex: placement.edgeIndex, positionMm: placement.positionMm,
        elevationMm: unshifted.userData.pickTarget.elevationMm + 400,
      })
      const origin = new THREE.Vector3(placement.positionMm.x / 1000, custom.userData.pickTarget.elevationMm / 1000, 1)
      const hits = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, 1), 0, 2.2).intersectObject(group, true)
      expect(hits.some(hit => hit.object.parent === custom)).toBe(true)
      expect(resolvePickHits3D(hits, { audience: 'gm', root: group })).toMatchObject({
        kind: 'room', id: room.id, attachmentId: 'red-box', edgeIndex: placement.edgeIndex,
        grabPositionMm: custom.userData.pickTarget.grabPositionMm, elevationMm: custom.userData.pickTarget.elevationMm,
      })
      const deleted = mount(worldWithProfile({
        ...profile, attachmentOverrides: [...profile.attachmentOverrides!.slice(1), { id: 'auto:chimney', kind: 'chimney', deleted: true }],
      }))
      expect(parts(deleted.group, 'chimney')).toHaveLength(0)
      expect(deleted.group.getObjectsByProperty('name', 'stone-chimney')).toHaveLength(0)
      applyRoofMode('cutaway', new THREE.Vector3(6, 5, 1))
      const facadeVisible = (node: THREE.Object3D | null): boolean => !node || (node.visible && facadeVisible(node.parent))
      expect(facadeVisible(custom)).toBe(false)
      expect(facadeVisible(chimney)).toBe(false)
      applyRoofMode('exterior', new THREE.Vector3(6, 5, 1))
      expect(facadeVisible(custom)).toBe(true)
      expect(facadeVisible(chimney)).toBe(true)
    } finally { dispose() }
  })

  it('discards attachments tied to unrevealed openings in the player view', () => {
    const { mount, worldWithProfile, window, door, dispose } = fixture()
    try {
      const doc = worldWithProfile({ attachments: { doorLantern: true, flowerboxes: true } })
      const privateOpenings = { ...doc, walls: doc.walls.map(wall => ({ ...wall, openings: wall.openings.map(opening =>
        [window, door].includes(opening.id) ? { ...opening, secret: true, revealed: false } : opening) })) }
      const gm = mount(privateOpenings)
      const player = mount(privateOpenings, 'player')
      expect(parts(gm.group, 'door-lantern')).toHaveLength(1)
      expect(parts(gm.group, 'flowerbox').some(node => node.userData.pickTarget.id.endsWith('window-' + window))).toBe(true)
      expect(parts(player.group, 'door-lantern')).toHaveLength(0)
      expect(parts(player.group, 'flowerbox').some(node => node.userData.pickTarget.id.includes(window))).toBe(false)
      expect(player.group.getObjectByName('door-frame')).toBeUndefined()
    } finally { dispose() }
  })
})
