import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore, type RoofStyle, type WorldDocumentV2 } from '@sceneweave/core'
import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { describe, expect, it, vi } from 'vitest'
import { buildArchitecture } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'

function fixture(textured = true) {
  const source = createBlankWorld({ theme: 'indoor', widthMm: 30_000, heightMm: 30_000 })
  const store = new WorldStore(source)
  const addRoom = (vertices: [number, number][]) => store.addRoom({
    floorId: source.floors[0].id, polygonMm: vertices.map(([x, y]) => ({ x: x * 1000, y: y * 1000 })),
  })!
  const pack = createFantasyMedievalPack()
  const solid = { color: '#948574', roughness: 0.85, metalness: 0 }
  const renderer = textured ? pack : { ...pack, getRoofMaterial: () => solid, getSurfaceMaterial: () => solid,
    getWallMaterials: () => ({ exterior: solid, interior: solid, cap: solid, trimColor: '#413a33' }), getTownMaterials: undefined }
  const tracker = new ResourceTracker()
  return { store, addRoom, floorId: source.floors[0].id,
    render: (audience: 'gm' | 'player' = 'gm', doc: WorldDocumentV2 = store.getSnapshot(), floorId?: string) =>
      buildArchitecture(filterWorldForAudience(doc, audience, floorId), renderer, tracker),
    cleanup() { tracker.disposeAll(); pack.disposeTextures() },
  }
}

function roofDecks(root: THREE.Object3D) {
  const decks: THREE.Mesh[] = []
  root.traverse(node => {
    if (node instanceof THREE.Mesh && (node.name.endsWith('roof-deck') || node.name === 'tower-spire-roof')) decks.push(node)
  })
  return decks
}

function rayDecks(root: THREE.Object3D, x: number, z: number) {
  root.updateMatrixWorld(true)
  return new THREE.Raycaster(new THREE.Vector3(x, 60, z), new THREE.Vector3(0, -1, 0)).intersectObjects(roofDecks(root))
}

describe('building roofs through the architecture entry point', () => {
  it.each<RoofStyle>(['gable', 'hip', 'gambrel', 'saltbox', 'spire', 'battlement', 'flat', 'terrace', 'none'])(
    'renders the %s silhouette on an irregular rotated footprint', style => {
      const { store, addRoom, render, cleanup } = fixture()
      try {
        const rotate = ([x, z]: [number, number]): [number, number] => [(x - z) * 0.7 + 12, (x + z) * 0.7 + 3]
        const outline: [number, number][] = [[0, 0], [10, 0], [10, 3], [5, 3], [5, 8], [0, 8]]
        const { buildingId } = addRoom(outline.map(rotate))
        expect(store.updateBuildingProfile(buildingId, { storeyHeightMm: 3500, storeys: 2, saltboxSide: -1 })).toBe(true)
        expect(store.updateBuildingRoof(buildingId, { style, ridgeAxis: 'x', overhangMm: 200, pitchDeg: 44 })).toBe(true)
        const { group, roofShelter, applyRoofMode } = render()
        const roofs = roofDecks(group)
        const [x, z] = rotate([2, 2])
        if (style === 'none') {
          expect(roofs).toHaveLength(0)
          expect(roofShelter).toBeUndefined()
          expect(group.getObjectByName('town-upper-wall')).toBeDefined()
        } else {
          expect(roofs.length).toBeGreaterThan(0)
          expect(rayDecks(group, x, z)[0]?.point.y).toBeGreaterThan(7)
          expect(rayDecks(group, ...rotate([8, 6]))).toHaveLength(0)
          expect(roofShelter).toBeDefined()
        }
        if (style === 'battlement') expect(group.getObjectByName('parapet-merlon')).toBeInstanceOf(THREE.Mesh)
        applyRoofMode('cutaway', new THREE.Vector3(15, 8, 12))
        expect(group.children.filter(child => child.userData.roofGroup).every(child => !child.visible)).toBe(true)
      } finally { cleanup() }
    },
  )

  it('cuts intersecting gable wings to one exterior deck, adds a valley and rebuilds after a wing is hidden', () => {
    const { store, addRoom, render, cleanup } = fixture()
    try {
      const main = addRoom([[2, 2], [14, 2], [14, 8], [2, 8]])
      const wing = addRoom([[6, 5], [12, 5], [12, 15], [6, 15]])
      expect(main.buildingId).not.toBe(wing.buildingId)
      const gable = { style: 'gable' as const, pitchDeg: 38, overhangMm: 260 }
      expect(store.updateBuildingRoof(main.buildingId, { ...gable, ridgeAxis: 'x' })).toBe(true)
      expect(store.updateBuildingRoof(wing.buildingId, { ...gable, ridgeAxis: 'y' })).toBe(true)
      const gm = render()
      expect(rayDecks(gm.group, 8.5, 6.4)).toHaveLength(1)
      expect(rayDecks(gm.group, 8.5, 12.4)).toHaveLength(1)
      expect(gm.group.getObjectByName('roof-valley-flashing')).toBeInstanceOf(THREE.Mesh)
      const doc = store.getSnapshot()
      const player = render('player', { ...doc, rooms: doc.rooms.map(room => room.id === wing.roomId
        ? { ...room, visibility: 'gm' } : room) })
      expect(player.group.getObjectByName('roof-valley-flashing')).toBeUndefined()
      expect(rayDecks(player.group, 8.5, 6.4)).toHaveLength(1)
      expect(rayDecks(player.group, 8.5, 12.4)).toHaveLength(0)
    } finally { cleanup() }
  })

  it.each(['x', 'y'] as const)('reflects both the outline and the offset ridge on the %s roof axis', ridgeAxis => {
    const { store, addRoom, render, cleanup } = fixture()
    try {
      const { roomId, buildingId } = addRoom([[4, 3], [14, 3], [14, 9], [4, 9]])
      expect(store.updateBuildingRoof(buildingId, { style: 'saltbox', ridgeAxis, overhangMm: 150 })).toBe(true)
      expect(store.updateBuildingProfile(buildingId, { saltboxSide: 1 })).toBe(true)
      const positions: [number, number][] = [[5.2, 4.2], [12.7, 7.1], [9, 6]]
      const before = render().group
      expect(store.flipRooms([roomId], 'x')).toBe(true)
      const after = render().group
      for (const [x, z] of positions) {
        const initial = rayDecks(before, x, z)[0].point.y
        const mirrored = rayDecks(after, 18 - x, z)[0].point.y
        expect(mirrored).toBeCloseTo(initial, 5)
      }
    } finally { cleanup() }
  })

  it('integrates the tower spire, exposed masonry and roof collar while resolving the flag override', () => {
    const { store, addRoom, render, cleanup, floorId } = fixture()
    try {
      const wing = addRoom([[7, 5], [16, 5], [16, 11], [7, 11]])
      const tower = store.addRoundTower({ floorId, centerMm: { x: 8000, y: 8000 }, radiusMm: 2200, segments: 20 })!
      expect(store.updateBuildingRoof(wing.buildingId, { style: 'gable', ridgeAxis: 'x' })).toBe(true)
      expect(store.updateBuildingRoof(tower.buildingId, { style: 'spire', overhangMm: 260 })).toBe(true)
      expect(store.updateBuildingProfile(tower.buildingId, {
        storeys: 3, storeyHeightMm: 3100, attachments: { towerPennant: true },
        attachmentOverrides: [{ id: 'auto:pennant', kind: 'pennant', positionMm: { x: 8100, y: 7900 }, offsetMm: 250, color: '#336699' }],
      })).toBe(true)
      const { group, applyRoofMode } = render()
      const node = group.getObjectByName('round-tower')!
      expect(node.userData.roomId).toBe(tower.roomId)
      expect(node.getObjectByName('tower-radial-stone')).toBeInstanceOf(THREE.Mesh)
      expect(node.getObjectByName('tower-roof-collar')).toBeInstanceOf(THREE.Mesh)
      const flag = node.getObjectByName('tower-pennant') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      expect(flag.position.x).toBeCloseTo(8.1)
      expect(flag.position.z).toBeCloseTo(7.9)
      expect(flag.material.color.getHexString()).toBe('336699')
      expect(rayDecks(group, 9, 8.1)).toHaveLength(1)
      expect(rayDecks(group, 12, 8.1)).toHaveLength(1)
      applyRoofMode('floor', new THREE.Vector3())
      expect(node.visible).toBe(false)
      expect(group.children.some(child => child.name === 'wall' && child.visible)).toBe(true)
      expect(store.updateBuildingRoof(tower.buildingId, { style: 'gambrel', pitchDeg: 42 })).toBe(true)
      const folded = render().group.getObjectByName('round-tower')!
      expect(roofDecks(folded)).toHaveLength(4)
      expect(folded.getObjectByName('tower-spire-roof')).toBeUndefined()
      expect(rayDecks(folded, 8, 8.1)).toHaveLength(1)
    } finally { cleanup() }
  })

  it('keeps the roof on the highest section when converting a middle storey to an editable floor', () => {
    const { store, addRoom, render, cleanup } = fixture()
    try {
      const { roomId, buildingId } = addRoom([[4, 4], [14, 4], [14, 10], [4, 10]])
      expect(store.updateBuildingProfile(buildingId, { storeys: 4, storeyHeightMm: 3200 })).toBe(true)
      expect(store.updateBuildingRoof(buildingId, { style: 'gable', ridgeAxis: 'x' })).toBe(true)
      const roofY = rayDecks(render().group, 8, 7.1)[0].point.y
      const upper = store.promoteStoreyToInteriorFloor(roomId, 2)!
      expect(upper).toBeTruthy()
      const doc = store.getSnapshot()
      expect(roofDecks(render('gm', doc).group)).toHaveLength(0)
      const { group } = render('gm', doc, upper.floorId)
      const upperY = rayDecks(group, 8, 7.1)[0].point.y
      expect(upperY).toBeCloseTo(roofY, 5)
    } finally { cleanup() }
  })

  it('exports joined roof geometry to GLB from the filtered player scene', async () => {
    const { store, addRoom, render, cleanup, floorId } = fixture(false)
    vi.stubGlobal('FileReader', class {
      result: ArrayBuffer | null = null
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(buffer => {
          this.result = buffer
          this.onloadend?.()
        })
      }
    })
    try {
      const main = addRoom([[2, 2], [14, 2], [14, 8], [2, 8]])
      const wing = addRoom([[6, 5], [12, 5], [12, 15], [6, 15]])
      const tower = store.addRoundTower({ floorId, centerMm: { x: 21_000, y: 8000 }, radiusMm: 1500 })!
      expect(store.updateBuildingRoof(main.buildingId, { style: 'gable', ridgeAxis: 'x' })).toBe(true)
      expect(store.updateBuildingRoof(wing.buildingId, { style: 'gable', ridgeAxis: 'y' })).toBe(true)
      const wall = store.getSnapshot().walls.find(item => item.startMm.x === 2000 && item.startMm.y === 2000 && item.endMm.y === 2000)!
      const door = store.addOpening(wall.id, { kind: 'door', widthMm: 850, centerOffsetMm: 1000 })!
      expect(store.updateBuildingProfile(main.buildingId, { attachments: { doorLantern: true } })).toBe(true)
      expect(store.addPrivacyMask({ floorId, preservePublicRooms: false, polygonMm: [
        { x: 2500, y: 1800 }, { x: 3450, y: 1800 }, { x: 3450, y: 2200 }, { x: 2500, y: 2200 },
      ] })).toBeTruthy()
      expect(render('gm').group.getObjectByName('building-attachment-door-lantern')).toBeDefined()
      const scene = store.getSnapshot()
      const doc: WorldDocumentV2 = { ...scene, rooms: scene.rooms.map(room =>
        room.id === tower.roomId ? { ...room, visibility: 'gm' } : room) }
      const { group } = render('player', doc)
      const glb = await exportThreeGroupToGlb(group)
      const header = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
      expect(header.getUint32(0, true)).toBe(0x46546c67)
      const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + header.getUint32(12, true))))
      expect(json.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'roof-valley-flashing', mesh: expect.any(Number) }),
        expect.objectContaining({ name: 'pitched-roof-deck', mesh: expect.any(Number) }),
      ]))
      expect(json.nodes.some((node: { name?: string }) => node.name?.includes('tower'))).toBe(false)
      expect(group.getObjectByName('building-attachment-door-lantern')).toBeUndefined()
      expect(JSON.stringify(json)).not.toContain(door)
      expect(JSON.stringify(json)).not.toContain('door-lantern')
    } finally {
      vi.unstubAllGlobals()
      cleanup()
    }
  })
})
