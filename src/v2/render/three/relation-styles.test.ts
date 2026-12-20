import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { createCyberpunkIndustrialPack } from '@sceneweave/pack-cyberpunk-industrial'
import { createCthulhuInvestigationPack } from '@sceneweave/pack-cthulhu-investigation'
import { createModernUrbanPack } from '@sceneweave/pack-modern-urban'
import { createOceanArchipelagoPack } from '@sceneweave/pack-ocean-archipelago'
import { buildArchitecture, surfaceMaterial } from './architecture.js'
import { makePackResolver } from './pack-context.js'
import { buildRelationBridge } from './relation-bridge.js'
import { mountRelationGate } from './relation-gate.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

const factories = [createFantasyMedievalPack, createCyberpunkIndustrialPack, createCthulhuInvestigationPack,
  createModernUrbanPack, createOceanArchipelagoPack]
const bridgeShapes = ['bridge-deck-plank', 'bridge-grating-bars', 'bridge-masonry-arch', 'bridge-concrete-slab', 'bridge-bamboo-treads']
const gateParts = ['gate-voussoir', 'gate-hydraulic-rod', 'gate-iron-scroll', 'gate-steel-reveal', 'gate-carved-diamond']
const roofAttachments = ['roof-chimney-course', 'roof-exhaust-stack', 'roof-aged-stack', 'roof-hvac-housing', 'roof-coastal-vent-neck']
const terraceParts = ['town-terrace-post', 'town-terrace-pipe-rail', 'town-terrace-parapet', 'town-terrace-glass-panel', 'town-terrace-rope-rail']

function fixture() {
  const doc = createBlankWorld({ theme: 'outdoor', widthMm: 25_000, heightMm: 25_000 })
  const floorId = doc.floors[0].id
  const store = new WorldStore(doc)
  const a = store.addRoom({ floorId, elevationMm: 1200, purpose: 'district-exterior',
    polygonMm: [{ x: 2000, y: 3000 }, { x: 9000, y: 3000 }, { x: 9000, y: 8400 }, { x: 2000, y: 8400 }] })!
  const b = store.addRoom({ floorId, polygonMm: [{ x: 11000, y: 3000 }, { x: 18000, y: 3000 }, { x: 18000, y: 8900 }, { x: 11000, y: 8900 }] })!
  expect(store.updateRoomFrontage(b.roomId, { storeys: 2, terrace: 'open', wallStyle: 'tavern-masonry', roofTone: 'clay',
    roof: { style: 'flat', material: 'stone', overhangMm: 120, ridgeAxis: 'x', pitchDeg: 26 } })).toBe(true)
  expect(store.updateBuildingRoof(a.buildingId, { style: 'gable', pitchDeg: 40, ridgeAxis: 'x', hasChimney: true })).toBe(true)
  expect(store.updateBuildingProfile(a.buildingId, { facadeStyle: 'bay-balcony',
    attachments: { chimney: true, awning: true, doorLantern: true, balcony: true } })).toBe(true)
  expect(store.setWorldRelations({ enabled: true })).toBe(true)
  const front = store.getSnapshot().walls.find(w => w.roomIds.includes(a.roomId) && w.startMm.y === 3000 && w.endMm.y === 3000)!
  const opening = store.addOpening(front.id, { kind: 'door', widthMm: 1350, heightMm: 2050, centerOffsetMm: 3100, style: 'archway' })!
  expect(opening).toBeTruthy()
  return { store, a, b, opening, front }
}

describe('theme relation shapes', () => {
  it('generates five distinct, spatially batched bridges on the same sampled deck', () => {
    const tracker = new ResourceTracker()
    const timber = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#71583c' }))
    const deck = {
      length: 7.4, width: 2.2,
      widthAt: () => 2.2,
      pointAt: (distance: number, side = 0, drop = 0) =>
        new THREE.Vector3(14 - side, 1.1 + Math.sin(distance / 7.4 * Math.PI) * .30 - drop, 8 + distance),
    }
    try {
      for (const [index, factory] of factories.entries()) {
        const pack = factory()
        try {
          const style = pack.getRelationStyle!()
          expect(Object.keys(pack.renderRecipe!).sort()).toEqual(['air', 'canopy', 'grade', 'light', 'roof', 'surface', 'water'])
          const meshFor = () => buildRelationBridge({ style, deck, approachLength: .7, pierBottom: -.5, groundHeight: () => .1,
            railingSpans: [{ side: -1, start: .1, end: 2.7 }], timber, tracker })
          const first = meshFor(), second = meshFor()
          expect(first.children.length).toBeLessThan(24)
          const deckShape = first.getObjectByName(bridgeShapes[index]) as THREE.Mesh
          expect(deckShape).toBeInstanceOf(THREE.Mesh)
          const position = deckShape.geometry.getAttribute('position')
          expect(deckShape.geometry.hasAttribute('normal')).toBe(true)
          expect(deckShape.geometry.hasAttribute('uv')).toBe(true)
          expect(position.array).toEqual((second.getObjectByName(bridgeShapes[index]) as THREE.Mesh).geometry.getAttribute('position').array)
          expect(new THREE.Box3().setFromObject(deckShape).max.y).toBeCloseTo(1.4, 1)
          if (style.bridge === 'concrete' || style.bridge === 'masonry') {
            const normals = deckShape.geometry.getAttribute('normal')
            expect(Array.from({ length: normals.count }, (_, i) => normals.getY(i)).filter(y => y > .9).length).toBeGreaterThan(10)
          }
          const posts = first.getObjectByName('bridge-railing-post')!
          const occupied = new THREE.Box3().setFromObject(posts)
          expect(occupied.min.x).toBeGreaterThan(14)
          expect(occupied.max.z).toBeLessThan(10.80)
          const pier = first.getObjectByName('bridge-pier')!
          expect(new THREE.Box3().setFromObject(pier).min.y).toBeCloseTo(.1)
        } finally { pack.disposeTextures() }
      }
    } finally { tracker.disposeAll() }
  })

  it('keeps all five gates outside the playable aperture and returns visible themed light emitters', () => {
    const tracker = new ResourceTracker()
    try {
      for (const [index, factory] of factories.entries()) {
        const pack = factory()
        try {
          const group = new THREE.Group()
          group.rotation.y = .42
          group.position.set(12, 1.7, 5)
          const style = pack.getRelationStyle!()
          const sources = mountRelationGate(group, { style, tracker, width: 1.8, height: 2.15, thickness: .28,
            center: 2.7, sill: .1, wallLength: 5.4, wallHeight: 3.1, outward: 1 })
          const ornament = group.getObjectByName(gateParts[index])
          expect(ornament).toBeInstanceOf(THREE.Mesh)
          const local = new THREE.Raycaster(group.localToWorld(new THREE.Vector3(2.7, 1.2, 1)),
            new THREE.Vector3(0, 0, -1).transformDirection(group.matrixWorld), 0, 3)
          group.updateMatrixWorld(true)
          expect(local.intersectObject(group)).toEqual([])
          if (style.gate === 'airlock' || style.gate === 'portal') {
            expect(sources).toHaveLength(1)
            const light = group.getObjectByName('gate-indicator') as THREE.Mesh
            expect((light.material as THREE.MeshStandardMaterial).emissive.getHexString()).toBe(style.light.slice(1))
            expect(new THREE.Box3().setFromObject(light).distanceToPoint(sources[0])).toBeLessThan(.002)
          } else expect(sources).toEqual([])
        } finally { pack.disposeTextures() }
      }
    } finally { tracker.disposeAll() }
  })

  it('mounts themed roofs, terrace geometry and player-filtered gates through the normal scene builder', () => {
    const { store, a, b, front, opening } = fixture()
    const doc = store.getSnapshot()
    for (const [index, factory] of factories.entries()) {
      const pack = factory(), tracker = new ResourceTracker()
      try {
        const source = { ...doc, packId: pack.id }
        const gm = buildArchitecture(filterWorldForAudience(source, 'gm'), pack, tracker)
        const style = pack.getRelationStyle!()
        expect(gm.group.getObjectByName(`relation-gate-${style.gate}`)).toBeDefined()
        expect(gm.group.getObjectByName(roofAttachments[index])).toBeDefined()
        const camera = new THREE.PerspectiveCamera(45, 1.4, .05, 200)
        camera.position.set(14, 16, 16)
        camera.lookAt(6, 4, 5)
        expect(gm.updateDetails?.(camera, { quality: 'high', purpose: 'export', fast: false, generation: 1, elapsed: 0,
          widthPx: 880, heightPx: 620, allowReflection: false, allowNeighbourSamples: true }).tileInstances).toBeGreaterThan(125)
        const vent = gm.group.getObjectByName('chimney-vent')!
        expect(vent.userData).toMatchObject({ buildingId: a.buildingId, roomId: a.roomId, exportExclude: true })
        const roof = gm.group.children.find(node => node.userData.roomId === b.roomId && node.userData.roofGroup)!
        expect(roof.getObjectByName(terraceParts[index])).toBeInstanceOf(THREE.Mesh)
        const light = gm.exteriorLights?.find(item => item.id.startsWith(`${front.id}:gate:${opening}:`))
        if (style.gate === 'airlock' || style.gate === 'portal') expect(light).toMatchObject({ exteriorOnly: true, color: style.light })
        else expect(light).toBeUndefined()
        const privateDoor = { ...source, walls: source.walls.map(wall => ({ ...wall, openings: wall.openings.map(item =>
          item.id === opening ? { ...item, secret: true, revealed: false } : item) })) }
        const player = buildArchitecture(filterWorldForAudience(privateDoor, 'player'), pack, tracker)
        expect(player.group.getObjectByName(`relation-gate-${style.gate}`)).toBeUndefined()
        expect(player.exteriorLights?.some(item => item.id.includes(opening))).toBeFalsy()
        const disabled = buildArchitecture(filterWorldForAudience({ ...source, relations: { enabled: false } }, 'gm'), pack, tracker)
        expect(disabled.group.getObjectByName(`relation-gate-${style.gate}`)).toBeUndefined()
        expect(disabled.group.getObjectByName('archway-hitbox')).toBeDefined()
      } finally { tracker.disposeAll(); pack.disposeTextures() }
    }
  })

  it('uses an explicitly selected wall pack for the gate and its light in a mixed map', () => {
    const { store, front } = fixture()
    const defaultPack = createFantasyMedievalPack(), wallPack = createCyberpunkIndustrialPack(), tracker = new ResourceTracker()
    try {
      const map = store.getSnapshot()
      const source = { ...map, walls: map.walls.map(wall => wall.id === front.id ? { ...wall, packId: wallPack.id } : wall) }
      const resolvePack = makePackResolver(defaultPack, new Map([[defaultPack.id, defaultPack], [wallPack.id, wallPack]]))
      const gm = buildArchitecture(filterWorldForAudience(source, 'gm'), defaultPack, tracker, undefined, undefined, resolvePack)
      expect(gm.group.getObjectByName('relation-gate-airlock')).toBeDefined()
      expect(gm.group.getObjectByName('relation-gate-voussoir')).toBeUndefined()
      expect(gm.exteriorLights?.find(item => item.id.startsWith(`${front.id}:gate:`))?.color).toBe(wallPack.getRelationStyle!().light)
      expect(gm.group.getObjectByName('roof-chimney-course')).toBeDefined()
    } finally { tracker.disposeAll(); defaultPack.disposeTextures(); wallPack.disposeTextures() }
  })

  it('decorates both faces where a road cuts a freestanding wall and only the exterior of a room wall', () => {
    const { store, front } = fixture()
    const floorId = store.getSnapshot().floors[0].id
    const wallId = store.addWall({ floorId, startMm: { x: 3500, y: 16000 }, endMm: { x: 12000, y: 16000 }, heightMm: 2900 })!
    expect(store.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 7200, y: 14300 }, { x: 7200, y: 18300 }],
      widthMm: 1800, material: 'path-cobble', elevationMm: 0, visibility: 'public' })).toBeTruthy()
    const pack = createModernUrbanPack(), tracker = new ResourceTracker()
    try {
      const view = filterWorldForAudience({ ...store.getSnapshot(), packId: pack.id }, 'gm')
      expect(view.derivedRelations?.records.some(relation => relation.kind === 'path-wall-archway')).toBe(true)
      const architecture = buildArchitecture(view, pack, tracker)
      const gates = architecture.group.getObjectsByProperty('name', 'relation-gate-portal')
      expect(gates).toHaveLength(3)
      const center = new THREE.Vector3()
      const screen = gates.filter(gate => Math.abs(gate.getWorldPosition(center).z - 16) < .3)
      expect(screen).toHaveLength(2)
      expect(screen.map(gate => Math.sign(gate.getWorldPosition(center).z - 16)).sort()).toEqual([-1, 1])
      expect(architecture.exteriorLights?.filter(light => light.id.startsWith(`${wallId}:gate:`))).toHaveLength(2)
      expect(architecture.exteriorLights?.filter(light => light.id.startsWith(`${front.id}:gate:`))).toHaveLength(1)
      const doorway = new THREE.Raycaster(new THREE.Vector3(7.2, 1.15, 15), new THREE.Vector3(0, 0, 1), 0, 2)
      expect(doorway.intersectObjects(screen)).toEqual([])
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })

  it('serializes a mixed assembly of static gates and bridges with each theme geometry intact', async () => {
    vi.stubGlobal('FileReader', class {
      result: ArrayBuffer | null = null
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(bytes => { this.result = bytes; this.onloadend?.() })
      }
    })
    const tracker = new ResourceTracker()
    const root = new THREE.Group()
    const timber = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    try {
      const packs = factories.map(factory => factory())
      for (const [index, pack] of packs.entries()) {
        const style = pack.getRelationStyle!()
        const section = new THREE.Group()
        section.position.x = 12 * index
        root.add(section)
        section.add(buildRelationBridge({ style, tracker, timber, approachLength: .25, pierBottom: -1, groundHeight: () => -.8,
          deck: { length: 4, width: 2, widthAt: () => 2,
            pointAt: (distance, offset = 0, drop = 0) => new THREE.Vector3(-offset, .1 - drop, distance) } }))
        mountRelationGate(section, { style, tracker, width: 1.6, height: 2.1, thickness: .2, center: 1.6, sill: 0,
          wallLength: 4, wallHeight: 2.9, outward: 1 })
        pack.disposeTextures()
      }
      const bytes = await exportThreeGroupToGlb(root)
      const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true)
      const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)))
      for (const name of [...bridgeShapes, ...gateParts]) {
        const node = gltf.nodes.find((node: { name?: string }) => node.name === name)
        expect(node?.mesh).toEqual(expect.any(Number))
        for (const primitive of gltf.meshes[node.mesh].primitives) {
          expect(primitive.attributes).toMatchObject({ POSITION: expect.any(Number), NORMAL: expect.any(Number), TEXCOORD_0: expect.any(Number) })
          expect(primitive.material).toEqual(expect.any(Number))
        }
      }
      expect(gltf.extensionsUsed).not.toContain('KHR_lights_punctual')
    } finally { tracker.disposeAll(); vi.unstubAllGlobals() }
  })

  it('renders the path pack bridge through terrain while keeping its path identity and old fallback', () => {
    const blank = createBlankWorld({ theme: 'outdoor', widthMm: 16000, heightMm: 16000 })
    const store = new WorldStore(blank), floorId = blank.floors[0].id
    expect(store.setWorldRelations({ enabled: true })).toBe(true)
    const defaultPack = createFantasyMedievalPack(), bridgePack = createCyberpunkIndustrialPack(), tracker = new ResourceTracker()
    try {
      const pathId = store.addPath({ floorId, kind: 'bridge', centerlineMm: [{ x: 2300, y: 5500 }, { x: 9200, y: 6000 }],
        widthMm: 1800, elevationMm: 320, railing: true, material: 'bridge-timber', packId: bridgePack.id, visibility: 'public' })!
      expect(pathId).toBeTruthy()
      const snapshot = store.getSnapshot()
      const resolvePack = makePackResolver(defaultPack, new Map([[defaultPack.id, defaultPack], [bridgePack.id, bridgePack]]))
      const mount = (enabled: boolean) => buildTerrain(filterWorldForAudience({ ...snapshot, relations: { enabled } }, 'player'),
        defaultPack, tracker, undefined, true, undefined, 'high', undefined, undefined, resolvePack).group.getObjectByName('timber-bridge')!
      const themed = mount(true), legacy = mount(false)
      const getVisibleMeshes = (root: THREE.Object3D) => {
        const items: THREE.Mesh[] = []
        root.traverseVisible(node => { if (node instanceof THREE.Mesh) items.push(node) })
        return items
      }
      expect(themed.userData.pickTarget).toEqual({ kind: 'path', id: pathId })
      expect(themed.getObjectByName('bridge-grating-bars')).toBeInstanceOf(THREE.Mesh)
      expect(themed.getObjectsByProperty('name', 'bridge-end-ramp')).toHaveLength(2)
      expect(legacy.getObjectByName('bridge-structure-grating')).toBeUndefined()
      expect(legacy.getObjectByName('bridge-deck-plank')).toBeInstanceOf(THREE.Mesh)
      expect(getVisibleMeshes(themed).length).toBeLessThan(getVisibleMeshes(legacy).length / 3)
      const packedDeck = themed.getObjectByName('bridge-grating-bars')!
      const packedRamps = themed.getObjectsByProperty('name', 'bridge-end-ramp') as THREE.Mesh[]
      expect(packedRamps.every(ramp => ramp.material === (packedDeck as THREE.Mesh).material)).toBe(true)
      const legacyDeckTop = Math.max(...legacy.getObjectsByProperty('name', 'bridge-deck-plank')
        .map(plank => new THREE.Box3().setFromObject(plank).max.y))
      expect(new THREE.Box3().setFromObject(packedDeck).max.y).toBeCloseTo(legacyDeckTop, 2)
    } finally { tracker.disposeAll(); defaultPack.disposeTextures(); bridgePack.disposeTextures() }
  })

  it('reuses each theme PBR cache across scene trackers without sharing or disposing another pack’s textures', () => {
    vi.stubGlobal('document', { createElement: () => {
      const noop = () => {}
      const canvas = { width: 0, height: 0, getContext: () => context }
      const pixels = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
      const context = { canvas, createImageData: pixels, getImageData: (_x: number, _y: number, w: number, h: number) => pixels(w, h),
        putImageData: noop, clearRect: noop, fillRect: noop, beginPath: noop, closePath: noop, ellipse: noop,
        moveTo: noop, lineTo: noop, fill: noop, stroke: noop, save: noop, restore: noop, translate: noop, clip: noop,
        bezierCurveTo: noop, quadraticCurveTo: noop, rect: noop }
      return canvas
    } })
    const first = new ResourceTracker(), second = new ResourceTracker()
    const packs = factories.map(factory => factory())
    try {
      const channels = packs.map(pack => {
        const triple = pack.getRoofMaterial(THREE, 'terracotta')
        const firstMesh = surfaceMaterial(triple, first)
        const secondMesh = surfaceMaterial(pack.getRoofMaterial(THREE, 'terracotta'), second)
        expect(firstMesh.map).toBeInstanceOf(THREE.Texture)
        expect(secondMesh.map).toBe(firstMesh.map)
        expect(secondMesh.bumpMap).toBe(firstMesh.bumpMap)
        expect(secondMesh.roughnessMap).toBe(firstMesh.roughnessMap)
        expect(firstMesh.map!.colorSpace).toBe(THREE.SRGBColorSpace)
        expect(firstMesh.roughnessMap!.colorSpace).toBe(THREE.NoColorSpace)
        const disposed = vi.fn()
        firstMesh.map!.addEventListener('dispose', disposed)
        return { map: firstMesh.map, disposed }
      })
      expect(new Set(channels.map(value => value.map)).size).toBe(5)
      first.disposeAll()
      expect(channels.every(value => !value.disposed.mock.calls.length)).toBe(true)
      packs[1].disposeTextures()
      expect(channels[1].disposed).toHaveBeenCalledOnce()
      expect(channels.filter((_, i) => i !== 1).every(value => !value.disposed.mock.calls.length)).toBe(true)
      expect(packs[1].getRoofMaterial(THREE, 'terracotta').map).not.toBe(channels[1].map)
      second.disposeAll()
      expect(channels[1].disposed).toHaveBeenCalledOnce()
    } finally { first.disposeAll(); second.disposeAll(); packs.forEach(pack => pack.disposeTextures()); vi.unstubAllGlobals() }
  })
})
