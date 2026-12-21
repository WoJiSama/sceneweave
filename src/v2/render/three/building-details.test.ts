import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, layoutBuildingDetails, moveBuildingDetail, WorldStore,
  type BuildingProfileV2, type WorldDocumentV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { windowLights } from '@sceneweave/terrain'
import { describe, expect, it, vi } from 'vitest'
import { buildArchitecture } from './architecture.js'
import { buildDetailFinishes } from './building-detail-meshes.js'
import type { EffectFrame } from './effect-frame.js'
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
  it('shares reflective hearth glazing and retains live window emission while disposing owned textures', () => {
    const tracker = new ResourceTracker()
    const base = new THREE.MeshStandardMaterial({
      color: '#b7a382', transparent: true, opacity: .79, depthWrite: false, emissive: '#ffaf64', emissiveIntensity: .24,
    })
    try {
      const finishes = buildDetailFinishes(tracker, { glass: base })
      const { glass } = finishes
      const { map, emissiveMap } = glass
      expect(glass).toMatchObject({ transparent: false, depthWrite: true, opacity: 1, roughness: .16, metalness: .14 })
      expect(base).toMatchObject({ transparent: true, depthWrite: false, opacity: .79, map: null })
      expect(finishes.lanternGlass.map).toBeNull()
      expect(buildDetailFinishes(tracker, { glass: base }).glass).toBe(glass)
      expect(buildDetailFinishes(tracker, { glass: base.clone() }).glass.map).toBe(map)
      expect(map).toBeInstanceOf(THREE.DataTexture)
      expect(map?.colorSpace).toBe(THREE.SRGBColorSpace)
      expect(map?.image).toMatchObject({ width: 64, height: 64 })
      const pixels = (map as THREE.DataTexture).image.data as Uint8Array
      const blue = (x: number, y: number) => pixels[(y * 64 + x) * 4 + 2]
      expect(blue(32, 43)).toBeGreaterThan(blue(32, 12) + 65)
      expect(blue(46, 49)).toBeGreaterThan(blue(12, 49) + 20)
      expect(blue(32, 57)).toBeGreaterThan(blue(32, 63))
      base.emissive.set('#ffc86e')
      base.emissiveIntensity = 1.15
      expect(glass.emissive.getHex()).toBe(0xffc86e)
      expect(glass.emissiveIntensity).toBe(1.15)

      const disposed = [glass, map!, emissiveMap!].map(resource => vi.spyOn(resource, 'dispose'))
      tracker.disposeAll()
      for (const dispose of disposed) expect(dispose).toHaveBeenCalledTimes(1)
      expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
    } finally {
      tracker.disposeAll()
      base.dispose()
    }
  })

  it('uses beveled window trims in near LOD and plain boxes in medium LOD and export snapshots', () => {
    const { mount, worldWithProfile, dispose } = fixture()
    try {
      const { group, updateDetails } = mount(worldWithProfile({ facadeStyle: 'shuttered' }))
      const face = faceNode(group, 0)!
      const trims = ['facade-window-sill', 'facade-window-frame', 'facade-shutter-stile'].map(name => mesh(face, name))
      const beveled = trims.map(trim => trim.geometry)
      expect(trims.every(trim => trim.userData.buildingPartLod === true && !trim.userData.exportExclude)).toBe(true)
      const camera = new THREE.PerspectiveCamera(45, 1, .1, 1000)
      camera.position.set(7, 3, -20)
      camera.lookAt(7, 2, 3)
      const frame: EffectFrame = { quality: 'high', fast: false, purpose: 'viewport', generation: 1, elapsed: 0,
        widthPx: 900, heightPx: 900, allowReflection: false, allowNeighbourSamples: true }
      updateDetails!(camera, frame)
      const plain = trims.map(trim => trim.geometry)
      for (const [i, geometry] of plain.entries()) {
        expect(geometry.getAttribute('position').count).toBeLessThan(beveled[i].getAttribute('position').count)
      }
      updateDetails!(camera, { ...frame, purpose: 'export' })
      expect(trims.map(trim => trim.geometry)).toEqual(beveled)
      expect(trims.map(trim => trim.clone().geometry)).toEqual(plain)
    } finally { dispose() }
  })

  it('uses shared foliage models and beveled masonry at close range, with exact geometry restored for export', () => {
    const { mount, worldWithProfile, dispose } = fixture()
    try {
      const { group, updateDetails, applyRoofMode } = mount(worldWithProfile({
        facadeStyle: 'arched-stone', attachments: { chimney: true, ivy: 'lush', flowerboxes: true },
      }))
      const arch = mesh(faceNode(group, 0)!, 'facade-stone-arch-voussoir')
      const flowers = parts(group, 'flowerbox').flatMap(part => part.getObjectsByProperty('name', 'facade-flowerbox-blossoms')) as THREE.InstancedMesh[]
      expect(flowers.length).toBeGreaterThan(1)
      expect(flowers.every(mesh => mesh.isInstancedMesh && mesh.geometry === flowers[0].geometry)).toBe(true)
      const flower = flowers[0]
      const pot = mesh(parts(group, 'flowerbox')[0], 'facade-flowerbox-bottom')
      const stem = mesh(parts(group, 'ivy')[0], 'facade-ivy-stem')
      const vent = group.getObjectByName('chimney-vent')!
      expect(vent.userData).toMatchObject({ airSource: 'chimney', exportExclude: true })
      expect(vent.position.y).toBeGreaterThan(.8)
      const camera = new THREE.PerspectiveCamera(45, 1.4, .1, 350)
      const frame: EffectFrame = { quality: 'high', fast: false, purpose: 'viewport', generation: 1, elapsed: 0,
        heightPx: 700, widthPx: 980, allowNeighbourSamples: true, allowReflection: false }
      camera.position.set(7, 6, -4)
      camera.lookAt(7, 3, 6)
      updateDetails!(camera, frame)
      const detailed = arch.geometry
      const nearLeaves = flower.geometry
      expect(flower.castShadow).toBe(true)
      camera.position.set(7, 7, -19)
      camera.lookAt(7, 3, 6)
      updateDetails!(camera, frame)
      expect(flower.geometry.index!.count).toBeLessThan(nearLeaves.index!.count)
      expect(flower.castShadow).toBe(false)
      expect(arch.geometry.index!.count).toBeLessThan(detailed.index!.count)
      updateDetails!(camera, { ...frame, fast: true })
      expect(flower.visible).toBe(false)
      expect(pot.visible).toBe(true)
      expect(stem.visible).toBe(true)
      updateDetails!(camera, { ...frame, purpose: 'export' })
      expect(flower.geometry).toBe(nearLeaves)
      expect(arch.geometry).toBe(detailed)
      applyRoofMode('cutaway', camera.position)
      const roof = group.children.find(node => node.userData.roofGroup)!
      expect(roof.visible).toBe(false)
      expect(roof.getObjectByName('chimney-vent')).toBe(vent)
    } finally { dispose() }
  })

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

  it('places upper windows above an authored storefront and stops the rows at a shared wall', () => {
    const { store, created, front, door, window, mount, worldWithProfile, dispose } = fixture()
    try {
      expect(store.deleteOpening(front.id, door)).toBe(true)
      expect(store.deleteOpening(front.id, window)).toBe(true)
      const floorId = store.getSnapshot().floors[0].id
      expect(store.addRoom({ floorId, polygonMm: [
        { x: 9000, y: 1000 }, { x: 12_000, y: 1000 }, { x: 12_000, y: 3000 }, { x: 9000, y: 3000 },
      ] })).toBeTruthy()
      const exposedFront = store.getSnapshot().walls.find(wall => wall.roomIds.length === 1 && wall.roomIds[0] === created.roomId
        && wall.startMm.y === 3000 && wall.endMm.y === 3000)!
      const storefront = store.addOpening(exposedFront.id, { kind: 'window', widthMm: 6600, centerOffsetMm: 3500, sillMm: 450 })!
      expect(storefront).toBeTruthy()

      const { group, view, exteriorLights } = mount(worldWithProfile({
        storeys: 3, facadeStyle: 'half-timber', windowSpacingMm: 3200,
        faceOverrides: { 0: { windowSpacingMm: 2000, flowerboxes: true } },
      }))
      const room = view.rooms.find(room => room.id === created.roomId)!
      const building = view.buildings.find(building => building.id === created.buildingId)!
      const layout = layoutBuildingDetails(view, room, building)
      expect(layout.faces[0].spans).toEqual([{ wallId: exposedFront.id, fromMm: 0, toMm: 7000 }])
      expect(layout.faces[0].baysMm).toEqual([])
      expect(layout.attachments.filter(piece => piece.kind === 'flowerbox' && piece.edgeIndex === 0).map(piece => piece.id))
        .toEqual([`auto:flowerbox:0:window-${storefront}`])
      expect(group.children.find(node => node.userData.wallId === exposedFront.id)?.getObjectByName('window-frame')).toBeDefined()

      const prefix = `${room.id}:facade:0:`
      expect(exteriorLights!.filter(light => light.id.startsWith(prefix)).map(light => light.id.slice(prefix.length)))
        .toEqual(['1:1000', '1:3000', '1:5000', '2:1000', '2:3000', '2:5000'])
    } finally { dispose() }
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
      expect(gm.exteriorLights?.filter(light => light.type === 'lantern')).toHaveLength(1)
      expect(parts(gm.group, 'flowerbox').some(node => node.userData.pickTarget.id.endsWith('window-' + window))).toBe(true)
      expect(parts(player.group, 'door-lantern')).toHaveLength(0)
      expect(player.exteriorLights?.some(light => light.type === 'lantern')).toBeFalsy()
      expect(parts(player.group, 'flowerbox').some(node => node.userData.pickTarget.id.includes(window))).toBe(false)
      expect(player.group.getObjectByName('door-frame')).toBeUndefined()
    } finally { dispose() }
  })

  it('anchors the derived facade emitters to glass and excludes authored wall openings', () => {
    const { mount, store, worldWithProfile, dispose } = fixture()
    try {
      const floorId = store.getSnapshot().floors[0].id
      expect(store.setFloorHeightfield(floorId, { originMm: { x: 0, y: 0 }, cellSizeMm: 5000, cols: 7, rows: 7,
        rleMm: [7, -250, 42, -650] })).toBe(true)
      const doc = worldWithProfile({ facadeStyle: 'arched-stone', attachments: { doorLantern: true } })
      const architecture = mount(doc)
      const { group, view, exteriorLights } = architecture
      const lantern = exteriorLights!.find(light => light.type === 'lantern')!
      const lanternGlass = mesh(parts(group, 'door-lantern')[0], 'facade-lantern-glass')
      const bulb = new THREE.Box3().setFromObject(lanternGlass).getCenter(new THREE.Vector3())
      expect(lantern.position.distanceTo(bulb)).toBeLessThan(.0001)
      expect(lantern).toMatchObject({ exteriorOnly: false, radius: 3.2 })

      const windows = exteriorLights!.filter(light => light.type === 'window')
      expect(windows.length).toBeGreaterThan(2)
      expect(windowLights(view)).toHaveLength(1)
      const opening = windowLights(view)[0]
      const openingXZ = new THREE.Vector2(opening.positionMm.x, opening.positionMm.y).divideScalar(1000)
      expect(windows.every(({ position }) => new THREE.Vector2(position.x, position.z).distanceTo(openingXZ) > .5)).toBe(true)

      const target = windows.find(light => light.position.z < 3)!
      const { x, z } = target.position
      const mask = (u: number, v: number) => ({ x: Math.round(x * 1000 + u), y: Math.round(z * 1000 + v) })
      expect(store.addPrivacyMask({ floorId, preservePublicRooms: false,
        polygonMm: [mask(-22, -22), mask(22, -22), mask(22, 22), mask(-22, 22)] })).toBeTruthy()
      const maskedDoc = { ...doc, privacyMasks: store.getSnapshot().privacyMasks }
      expect(mount(maskedDoc, 'gm').exteriorLights?.some(light => light.id === target.id)).toBe(true)
      const player = mount(maskedDoc, 'player')
      expect(player.exteriorLights?.some(light => light.id === target.id)).toBe(false)
      expect(player.exteriorLights?.some(light => light.id === lantern.id)).toBe(true)
    } finally { dispose() }
  })

  it('collects deterministic town and tower windows at their elevated glass', () => {
    const { mount, store, dispose } = fixture()
    try {
      const floorId = store.getSnapshot().floors[0].id
      expect(store.setFloorHeightfield(floorId, { originMm: { x: 0, y: 0 }, cellSizeMm: 5000, cols: 7, rows: 7,
        rleMm: [21, 750, 28, 1450] })).toBe(true)
      const town = store.addRoom({ floorId, elevationMm: 1800, purpose: 'district-exterior', polygonMm: [
        { x: 14_000, y: 3000 }, { x: 22_000, y: 3000 }, { x: 22_000, y: 9000 }, { x: 14_000, y: 9000 },
      ] })!
      expect(store.updateRoomFrontage(town.roomId, { storeys: 2, roof: { style: 'gable', ridgeAxis: 'x', pitchDeg: 40,
        material: 'terracotta', overhangMm: 220 }, wallStyle: 'tavern-masonry', roofTone: 'clay' })).toBe(true)
      const tower = store.addRoundTower({ floorId, centerMm: { x: 18_000, y: 16_000 }, radiusMm: 2200,
        elevationMm: 1700, storeys: 3 })!
      const { group, exteriorLights, applyRoofMode } = mount()
      const sourcesFor = (id: string) => exteriorLights!.filter(light => light.id.startsWith(`${id}:`))
      const townSources = sourcesFor(town.roomId)
      const towerSources = sourcesFor(tower.roomId)
      expect(townSources.some(light => light.id.startsWith(`${town.roomId}:town:`))).toBe(true)
      expect(townSources.some(light => light.id.startsWith(`${town.roomId}:attic:`))).toBe(true)
      expect(towerSources.length).toBeGreaterThan(4)
      expect(townSources.every(light => light.exteriorOnly && light.type === 'window')).toBe(true)
      expect(towerSources.every(light => !light.exteriorOnly && light.type === 'window')).toBe(true)
      const townRoof = group.children.find(node => node.userData.roomId === town.roomId && node.userData.roofGroup)!
      const towerRoof = group.children.find(node => node.userData.roomId === tower.roomId && node.userData.roofGroup)!
      const check = (sources: typeof townSources, pane: THREE.Mesh) => {
        const bounds = new THREE.Box3().setFromObject(pane).expandByScalar(.0001)
        expect(sources.every(({ position }) => bounds.containsPoint(position) && position.y > 4.5)).toBe(true)
      }
      check(townSources.filter(light => light.id.includes(':town:')), mesh(townRoof, 'town-window-glass'))
      check(townSources.filter(light => light.id.includes(':attic:')), mesh(townRoof, 'town-attic-window'))
      check(towerSources, mesh(towerRoof, 'tower-window-glass'))
      expect(new Set(exteriorLights!.map(light => light.id)).size).toBe(exteriorLights!.length)
      expect(mount().exteriorLights).toEqual(exteriorLights)
      applyRoofMode('floor', new THREE.Vector3(16, 9, 4))
      expect(townRoof.visible).toBe(true)
      expect(towerRoof.visible).toBe(false)

      const snapshot = store.getSnapshot()
      const privateTower = { ...snapshot, rooms: snapshot.rooms.map(room => room.id === tower.roomId ? { ...room, visibility: 'gm' as const } : room) }
      const player = mount(privateTower, 'player')
      expect(player.exteriorLights?.some(light => light.id.startsWith(`${tower.roomId}:`))).toBe(false)
    } finally { dispose() }
  })
})
