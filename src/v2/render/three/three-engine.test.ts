import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionRegistry, filterWorldForAudience } from '@sceneweave/core'
import { createEmptyHeightfield, createTerrainProvider, encodeHeightfieldRle } from '@sceneweave/terrain'
import type {
  AtmosphereLightingPreset, EmbeddedAssetV2, MaterialTriple, OpeningV2, PathV2, PointMm, PropV2, WallV2, WorldDocumentV2, WorldViewV2,
} from '@sceneweave/core'
import {
  bakePropTopDownDataUrl, buildArchitecture, buildPropNode, buildTerrain, normalizeLoadedGlbScene, ResourceTracker, SceneweaveThreeEngine,
} from '@sceneweave/render-three'
import type { ThreeLayerContextV2, ThreeThemePack } from '@sceneweave/render-three'

vi.mock('three', async importOriginal => ({ ...await importOriginal<typeof THREE>(), WebGLRenderer: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const lighting: AtmosphereLightingPreset = {
  skyTop: '#636e8b', skyHorizon: '#aeb7be', skyBottom: '#3e4149', fogColor: '#929aa3', fogNearM: 20, fogFarM: 65,
  sunColor: '#ffdbad', sunIntensity: 2, sunPosition: [5, 7, 3],
  hemiSkyColor: '#babdd7', hemiGroundColor: '#6f5b4f', hemiIntensity: 1.1,
  ambientColor: '#ccc4bc', ambientIntensity: 0.2, exposure: 1,
  windowEmissiveColor: '#ffaf64', windowEmissiveIntensity: 0.68, pointLightMultiplier: 1,
}

function mockPack(overrides: Partial<ThreeThemePack> = {}): ThreeThemePack {
  const surface: MaterialTriple<THREE.Texture> = { color: '#958066', roughness: 0.86, metalness: 0, repeatMeters: [2, 4] }
  return {
    id: 'fixture', name: 'Fixture', description: 'Headless material and atmosphere fixture',
    getAtmosphere: () => ({ lighting, weather: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#eeeeff' } }),
    getSurfaceMaterial: () => surface,
    getRoofMaterial: () => surface,
    getWallMaterials: () => ({ exterior: surface, interior: surface, cap: surface, trimColor: '#725740' }),
    buildProp: () => null,
    disposeTextures() {},
    ...overrides,
  }
}

function rect(left: number, top: number, right: number, bottom: number): PointMm[] {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

function fixtureView(overrides: Partial<WorldViewV2> = {}): WorldViewV2 {
  const boundsMm = { x: 0, y: 0, width: 12000, height: 12000 }
  return {
    sourceId: 'fixture', name: 'Fixture', packId: 'fixture', audience: 'gm',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 45, sunElevationDeg: 50 },
    floor: { id: 'floor', name: 'Floor', index: 0, elevationMm: 0, boundsMm },
    boundsMm, buildings: [], rooms: [], walls: [], terrainAreas: [], paths: [], props: [], lights: [], privacyMasks: [], notes: [], assets: {},
    ...overrides,
  }
}

const windowOpening: OpeningV2 = {
  id: 'front-window', wallId: 'front', kind: 'window', centerOffsetMm: 4100, widthMm: 1200, sillMm: 860, heightMm: 1110,
  state: 'closed', locked: false, secret: false, revealed: false,
}
const doorOpening: OpeningV2 = {
  id: 'front-door', wallId: 'front', kind: 'door', centerOffsetMm: 1500, widthMm: 1000, sillMm: 0, heightMm: 2100,
  state: 'open', locked: false, secret: true, revealed: true,
}
const frontWall: WallV2 = {
  id: 'front', floorId: 'floor', buildingId: 'building', startMm: { x: 1000, y: 2000 }, endMm: { x: 7000, y: 2000 },
  thicknessMm: 240, heightMm: 2800, elevationMm: 500, style: 'plaster-timber', roomIds: ['room'],
  blocksSight: true, blocksMovement: true, openings: [windowOpening, doorOpening],
}
const room: WorldViewV2['rooms'][number] = {
  id: 'room', floorId: 'floor', buildingId: 'building', name: 'Room', purpose: 'Hall', polygonMm: rect(1000, 2000, 7000, 6000),
  elevationMm: 500, floorMaterial: 'wood-floor', visibility: 'public',
}
const building: WorldViewV2['buildings'][number] = {
  id: 'building', floorId: 'floor', name: 'Building', roomIds: ['room'], wallStyle: 'plaster-timber', visibility: 'public',
  roof: { style: 'gable', material: 'terracotta', overhangMm: 250, pitchDeg: 35, ridgeAxis: 'auto', hasChimney: true },
}

function sculptedView(sampleMm: (column: number, row: number) => number, overrides: Partial<WorldViewV2> = {}): WorldViewV2 {
  const view = fixtureView(overrides)
  const field = createEmptyHeightfield(view.boundsMm)
  const rleMm = encodeHeightfieldRle(Array.from({ length: field.cols * field.rows }, (_, i) => sampleMm(i % field.cols, Math.floor(i / field.cols))))
  return { ...view, floor: { ...view.floor, boundsMm: view.boundsMm, heightfield: { ...field, rleMm } } }
}

function meshNamed(group: THREE.Object3D, name: string) {
  const mesh = group.getObjectByName(name)
  if (!(mesh instanceof THREE.Mesh)) throw new Error(`Missing mesh ${name}`)
  return mesh as THREE.Mesh<THREE.BufferGeometry, THREE.Material>
}

function meshes(group: THREE.Object3D, matches: (mesh: THREE.Mesh) => boolean): THREE.Mesh[] {
  const result: THREE.Mesh[] = []
  group.traverse(node => { if (node instanceof THREE.Mesh && matches(node)) result.push(node) })
  return result
}

function rayHits(objects: THREE.Object3D[], at: [number, number, number], toward: [number, number, number]) {
  return new THREE.Raycaster(new THREE.Vector3(...at), new THREE.Vector3(...toward)).intersectObjects(objects, false)
}

describe('ResourceTracker', () => {
  it('releases detached model resources while retaining those still shared by live objects', () => {
    const tracker = new ResourceTracker()
    const sharedGeometry = new THREE.BoxGeometry()
    const sharedMaterial = new THREE.MeshStandardMaterial()
    const replacedGeometry = new THREE.SphereGeometry()
    const replacedMaterial = new THREE.MeshStandardMaterial()
    const stale = tracker.trackObject(new THREE.Group().add(
      new THREE.Mesh(sharedGeometry, replacedMaterial), new THREE.Mesh(replacedGeometry, sharedMaterial),
    ))
    const retained = tracker.trackObject(new THREE.Mesh(sharedGeometry, sharedMaterial))
    retained.visible = false
    const root = new THREE.Group().add(new THREE.Group().add(retained))
    const [keptGeometry, keptMaterial, retiredGeometry, retiredMaterial] = [sharedGeometry, sharedMaterial, replacedGeometry, replacedMaterial]
      .map(resource => vi.spyOn(resource, 'dispose'))
    tracker.disposeDetached([stale], root)
    expect(retiredGeometry).toHaveBeenCalledOnce()
    expect(retiredMaterial).toHaveBeenCalledOnce()
    expect(keptGeometry).not.toHaveBeenCalled()
    expect(keptMaterial).not.toHaveBeenCalled()
    tracker.disposeAll()
    expect(retiredGeometry).toHaveBeenCalledOnce()
    expect(retiredMaterial).toHaveBeenCalledOnce()
    expect(keptGeometry).toHaveBeenCalledOnce()
    expect(keptMaterial).toHaveBeenCalledOnce()
  })

  it('disposes unique scene resources and preserves pack textures on repeated teardown', () => {
    const tracker = new ResourceTracker()
    expect(tracker.isDisposed()).toBe(false)
    const geometry = new THREE.BoxGeometry()
    const owned = new THREE.Texture()
    const cached = new THREE.Texture()
    const material = new THREE.MeshStandardMaterial({ map: owned, bumpMap: cached })
    const shader = new THREE.ShaderMaterial({ uniforms: { map: { value: owned } } })
    const group = new THREE.Group().add(new THREE.Mesh(geometry, [material, shader]), new THREE.Mesh(geometry, material))
    tracker.trackSharedTexture(cached)
    tracker.trackObject(group)
    tracker.trackObject(group)
    tracker.trackTexture(owned)
    expect(tracker.getStats()).toEqual({ geometries: 1, materials: 2, textures: 1 })

    const dispose = [geometry, material, shader, owned, cached].map(resource => {
      const callback = vi.fn()
      resource.addEventListener('dispose', callback)
      return callback
    })
    tracker.disposeAll()
    expect(tracker.isDisposed()).toBe(true)
    tracker.disposeAll()
    for (const listener of dispose.slice(0, 4)) expect(listener).toHaveBeenCalledTimes(1)
    expect(dispose[4]).not.toHaveBeenCalled()
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })
})

describe('buildArchitecture', () => {
  it('cuts real wall openings, fits a pitched gable and cuts only camera-facing exterior walls', () => {
    const back: WallV2 = { ...frontWall, id: 'back', startMm: { x: 7000, y: 6000 }, endMm: { x: 1000, y: 6000 }, openings: [] }
    const inside: WallV2 = { ...frontWall, id: 'inside', startMm: { x: 4000, y: 2000 }, endMm: { x: 4000, y: 6000 }, roomIds: ['room', 'second'], openings: [] }
    const tracker = new ResourceTracker()
    const architecture = buildArchitecture(fixtureView({ rooms: [room], buildings: [building], walls: [frontWall, back, inside] }), mockPack(), tracker)
    const { group } = architecture
    const [frontNode, backNode, insideNode] = [frontWall, back, inside].map(wall => group.children.find(child => child.userData.wallId === wall.id)!)
    const side = [3, 5, -8] as const
    const camera = new THREE.Vector3(...side)
    architecture.applyRoofMode('exterior', camera)
    group.updateMatrixWorld(true)
    const solids = meshes(frontNode, mesh => Boolean(mesh.userData.wallPart))
    const hit = (x: number, y: number, parts = solids) => rayHits(parts, [x, y, -8], [0, 0, 1])[0]?.object
    expect(hit(2.65, 1.6)).toBeUndefined()
    expect(hit(5.1, 1.8)).toBeUndefined()
    expect(hit(5.1, 0.8)?.name).toBe('wall-sill')
    expect(hit(5.1, 2.8)?.name).toBe('wall-lintel')
    expect(hit(1.35, 1.8)?.name).toBe('wall-solid')
    expect(hit(2.65, 1.6, meshes(frontNode, () => true))).toBeUndefined()
    const frame = frontNode.getObjectByName('window-frame')!
    expect(frame.getObjectByName('left-jamb')).toBeDefined()
    expect(frame.getObjectByName('right-jamb')).toBeDefined()
    expect(frame.getObjectByName('header-trim')).toBeDefined()
    expect(frame.getObjectByName('window-sill-ledge')).toBeDefined()
    const pane = meshNamed(frame, 'window-pane').material as THREE.MeshStandardMaterial
    expect(pane.emissiveIntensity).toBeCloseTo(lighting.windowEmissiveIntensity)
    architecture.setWindowLighting('#ff7700', 1.9)
    expect(pane.emissiveIntensity).toBe(1.9)
    expect(pane.emissive.getHexString()).toBe('ff7700')
    const leaf = frontNode.getObjectByName('door-leaf')!
    expect(Math.abs(leaf.rotation.y)).toBeCloseTo(72 * Math.PI / 180)
    expect(leaf.getObjectByName('iron-ring-handle')).toBeDefined()
    expect(frontNode.getObjectByName('gm-secret-door-marker')).toBeDefined()
    expect(frontNode.userData.exteriorWallNormal[0]).toBeCloseTo(0)
    expect(frontNode.userData.exteriorWallNormal[1]).toBeCloseTo(-1)
    expect(solids.every(mesh => mesh.userData.wallId === 'front')).toBe(true)

    const floor = meshNamed(group, 'room-floor').geometry
    const position = floor.getAttribute('position')
    const uv = floor.getAttribute('uv')
    for (let i = 0; i < position.count; i++) {
      expect(position.getY(i)).toBeCloseTo(0.508)
      expect(uv.getX(i)).toBeCloseTo(position.getX(i) / 2)
      expect(uv.getY(i)).toBeCloseTo(position.getZ(i) / 4)
    }
    const roof = group.children.find(child => child.userData.roofGroup)!
    expect(roof.visible).toBe(true)
    const decks = meshes(roof, mesh => mesh.name === 'pitched-roof-deck')
    expect(decks).toHaveLength(2)
    const ridgeHit = rayHits(decks, [4, 10, 3.95], [0, -1, 0])[0]
    const eaveHit = rayHits(decks, [4, 10, 1.85], [0, -1, 0])[0]
    expect(ridgeHit.point.y - eaveHit.point.y).toBeGreaterThan(1.3)
    expect(roof.getObjectByName('roof-eave-fascia')).toBeDefined()
    expect(roof.getObjectByName('roof-underside')).toBeDefined()
    expect(roof.getObjectByName('roof-ridge-cap')).toBeDefined()
    expect(roof.getObjectByName('timber-plaster-gable')).toBeDefined()
    expect(roof.getObjectByName('chimney-flue')).toBeDefined()

    architecture.applyRoofMode('cutaway', camera, 0.5)
    expect(frontNode.scale.y).toBeGreaterThan(0.38 / 2.8)
    architecture.applyRoofMode('cutaway', camera)
    expect(roof.visible).toBe(false)
    expect(frontNode.scale.y * 2.8).toBeCloseTo(0.38)
    expect(backNode.scale.y).toBe(1)
    expect(insideNode.scale.y).toBe(1)
    architecture.applyRoofMode('cutaway', new THREE.Vector3(side[0], side[1], 14))
    expect(frontNode.scale.y).toBe(1)
    expect(backNode.scale.y * 2.8).toBeCloseTo(0.38)
    architecture.applyRoofMode('floor', camera)
    expect([frontNode, backNode, insideNode].map(wall => wall.scale.y)).toEqual([0.65, 0.65, 0.65])
    architecture.applyRoofMode('exterior', camera)
    expect(roof.visible).toBe(true)
    expect([frontNode, backNode, insideNode].map(wall => wall.scale.y)).toEqual([1, 1, 1])
    tracker.disposeAll()
  })

  it.each(['gable', 'hip', 'flat'] as const)('uses the L-shaped room union for a %s roof', style => {
    const second = { ...room, id: 'second', polygonMm: rect(1000, 4000, 3000, 8000) }
    const foot = { ...room, polygonMm: rect(1000, 1000, 8000, 4000) }
    const L = { ...building, roomIds: [room.id, second.id], roof: { ...building.roof, style, hasChimney: false } }
    const tracker = new ResourceTracker()
    const { group } = buildArchitecture(fixtureView({ rooms: [foot, second], buildings: [L] }), mockPack(), tracker)
    group.updateMatrixWorld(true)
    const roof = group.getObjectByName('roof')!
    const decks = meshes(roof, mesh => mesh.name === 'pitched-roof-deck' || mesh.name === 'flat-roof-deck')
    expect(rayHits(decks, [6, 10, 2.6], [0, -1, 0]).length).toBeGreaterThan(0)
    expect(rayHits(decks, [2, 10, 6], [0, -1, 0]).length).toBeGreaterThan(0)
    expect(rayHits(decks, [6, 10, 6], [0, -1, 0])).toEqual([])
    if (style === 'flat') expect(roof.getObjectByName('parapet-merlon')).toBeDefined()
    tracker.disposeAll()
  })

  it('seals player masks from the sides and base, keeps public holes open and omits secret markers', () => {
    const view = fixtureView({
      audience: 'player', rooms: [room], walls: [{ ...frontWall, openings: [doorOpening] }],
      privacyMasks: [{ id: 'mask', floorId: 'floor', outerMm: rect(3000, 4000, 9000, 10000), holesMm: [rect(4500, 5500, 7500, 8500)] }],
    })
    const tracker = new ResourceTracker()
    const { group } = buildArchitecture(view, mockPack(), tracker)
    group.updateMatrixWorld(true)
    const mask = group.getObjectByName('player-privacy-mask')!
    const solids = meshes(mask, () => true)
    expect(solids.length).toBeGreaterThan(4)
    for (const mesh of solids) {
      expect(mesh.material).toBeInstanceOf(THREE.MeshBasicMaterial)
      expect((mesh.material as THREE.Material).transparent).toBe(false)
      expect((mesh.material as THREE.Material).opacity).toBe(1)
      expect(mesh.castShadow || mesh.receiveShadow).toBe(false)
    }
    expect(rayHits(solids, [3.6, 10, 6], [0, -1, 0])[0].point.y).toBeCloseTo(2.65)
    expect(rayHits(solids, [3.6, -1, 6], [0, 1, 0])[0].point.y).toBeCloseTo(0)
    expect(rayHits(solids, [6, 10, 7], [0, -1, 0])).toEqual([])
    for (const [at, toward] of [
      [[1, 1.3, 6], [1, 0, 0]], [[11, 1.3, 6], [-1, 0, 0]], [[6, 1.3, 2], [0, 0, 1]], [[6, 1.3, 12], [0, 0, -1]],
    ] satisfies [[number, number, number], [number, number, number]][]) {
      expect(rayHits(solids, at, toward).length).toBeGreaterThan(0)
    }
    expect(group.getObjectByName('door-leaf')).toBeDefined()
    expect(group.getObjectByName('gm-secret-door-marker')).toBeUndefined()
    expect(meshes(group, mesh => Boolean(mesh.userData.secretDoorMarker))).toEqual([])

    const gm = buildArchitecture({ ...view, audience: 'gm' }, mockPack(), tracker).group
    expect(gm.getObjectByName('player-privacy-mask')).toBeUndefined()
    const overlay = gm.getObjectByName('gm-privacy-overlay')!
    expect(meshNamed(overlay, 'privacy-mask-top').material.opacity).toBe(0.22)
    expect(overlay.children.some(child => child instanceof THREE.Line && child.material instanceof THREE.LineDashedMaterial)).toBe(true)
    tracker.disposeAll()
  })
})

describe('buildTerrain', () => {
  it('cuts ground out above a recessed stream and builds textured trails and a supported arched bridge', () => {
    const sharedWater = new THREE.Texture()
    const waterDisposed = vi.fn()
    sharedWater.addEventListener('dispose', waterDisposed)
    const defaultPack = mockPack()
    const pack = mockPack({ getSurfaceMaterial(three, material) {
      const triple = defaultPack.getSurfaceMaterial(three, material)
      return material === 'water-stream' ? { ...triple, map: sharedWater } : triple
    } })
    const view = fixtureView({
      terrainAreas: [
        { id: 'grass', floorId: 'floor', kind: 'ground', polygonMm: rect(0, 0, 12000, 12000), elevationMm: 0, priority: 1, material: 'ground-grass', visibility: 'public' },
        { id: 'creek', floorId: 'floor', kind: 'water', polygonMm: rect(4000, 1000, 8000, 11000), elevationMm: -470, priority: 2, material: 'water-stream', visibility: 'public' },
      ],
      paths: [
        { id: 'road', floorId: 'floor', kind: 'road', centerlineMm: [{ x: 1000, y: 1700 }, { x: 2000, y: 3100 }, { x: 1000, y: 5000 }], widthMm: 900, elevationMm: 0, material: 'path-gravel', visibility: 'public' },
        { id: 'bridge', floorId: 'floor', kind: 'bridge', centerlineMm: [{ x: 1000, y: 5000 }, { x: 11000, y: 5000 }], widthMm: 1300, elevationMm: 0, material: 'bridge-timber', visibility: 'public' },
      ],
    })
    const tracker = new ResourceTracker()
    const { group, animate } = buildTerrain(view, pack, tracker)
    group.updateMatrixWorld(true)
    const ground = meshes(group, mesh => mesh.name === 'terrain-ground')
    expect(rayHits(ground, [2, 4, 3.5], [0, -1, 0])[0].point.y).toBeCloseTo(0.002)
    expect(rayHits(ground, [6, 4, 7], [0, -1, 0])).toEqual([])
    expect(group.getObjectByName('ground-skirt')).toBeDefined()
    const creek = group.getObjectByName('recessed-water')!
    const bed = meshNamed(creek, 'riverbed-floor')
    const water = meshNamed(creek, 'water-surface')
    expect(rayHits([bed], [6, 4, 7], [0, -1, 0])[0].point.y).toBeCloseTo(-0.65)
    expect(rayHits([water], [6, 4, 7], [0, -1, 0])[0].point.y).toBeCloseTo(-0.31)
    expect(water.material.transparent).toBe(true)
    expect(meshNamed(creek, 'sloped-riverbank').geometry.getAttribute('position').count).toBeGreaterThanOrEqual(16)
    const flowing = (water.material as THREE.MeshStandardMaterial).map!
    expect(flowing).not.toBe(sharedWater)
    animate(15)
    expect(flowing.offset.x).toBeGreaterThan(0)
    expect(sharedWater.offset.toArray()).toEqual([0, 0])
    const road = meshNamed(group, 'road-ribbon')
    expect(road.geometry.getAttribute('position').count).toBeGreaterThan(8)
    expect(rayHits([road], [1.001, 4, 1.702], [0, -1, 0])[0].point.y).toBeCloseTo(0.018)
    const bridge = group.getObjectByName('timber-bridge')!
    const planks = meshes(bridge, mesh => mesh.name === 'bridge-deck-plank')
    const piers = meshes(bridge, mesh => mesh.name === 'bridge-pier')
    expect(planks.length).toBeGreaterThan(8)
    expect(planks[Math.floor(planks.length / 2)].position.y).toBeGreaterThan(planks[0].position.y)
    expect(piers).toHaveLength(4)
    expect(new THREE.Box3().setFromObject(piers[0]).min.y).toBeCloseTo(-0.8)
    expect(meshes(bridge, mesh => mesh.name === 'bridge-end-ramp')).toHaveLength(2)
    expect(meshes(bridge, mesh => mesh.name === 'bridge-oak-stringer').length).toBeGreaterThan(2)
    const plinth = new THREE.Box3().setFromObject(group.getObjectByName('diorama-plinth')!)
    expect(plinth.getSize(new THREE.Vector3()).toArray()).toEqual([12, expect.closeTo(0.65), 12])
    tracker.disposeAll()
    expect(waterDisposed).not.toHaveBeenCalled()
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('fits the plateau and its slope to the layer beneath and keeps the shallow rim inside the waterline', () => {
    const land = { floorId: 'floor', kind: 'ground', material: 'ground-rock', visibility: 'public' } as const
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ terrainAreas: [
      { ...land, id: 'base', elevationMm: 0, priority: 0, polygonMm: rect(0, 0, 12000, 12000) },
      { ...land, id: 'hill', elevationMm: 400, priority: 1, polygonMm: rect(1000, 1000, 8500, 8500) },
      { ...land, id: 'crown', elevationMm: 1200, priority: 2, polygonMm: rect(3000, 3000, 6000, 6000).reverse() },
      { ...land, id: 'lake', kind: 'water', material: 'water-stream', elevationMm: -470, priority: 3, polygonMm: rect(7500, 2000, 11000, 7000) },
    ], paths: [{ id: 'terrace-trail', floorId: 'floor', kind: 'road', elevationMm: 0, widthMm: 180,
      centerlineMm: [{ x: 2600, y: 4000 }, { x: 3900, y: 4000 }], material: 'path-gravel', visibility: 'public' }] }), mockPack(), tracker)
    group.updateMatrixWorld(true)
    const skirts = meshes(group, mesh => mesh.name === 'sloped-ground-skirt')
    expect(skirts).toHaveLength(2)
    const crown = skirts.find(mesh => mesh.userData.terrainId === 'crown')!
    const bounds = new THREE.Box3().setFromObject(crown)
    expect(bounds.min.y).toBeCloseTo(0.402)
    expect(bounds.max.y).toBeCloseTo(1.204)
    const shoulder = rayHits([crown], [3.13, 4, 4], [0, -1, 0])[0]
    expect(shoulder.point.y).toBeGreaterThan(bounds.min.y)
    expect(shoulder.point.y).toBeLessThan(bounds.max.y)
    const trail = rayHits([meshNamed(group, 'road-ribbon')], [3.13, 4, 4], [0, -1, 0])[0]
    expect(trail.point.y - shoulder.point.y).toBeCloseTo(0.016, 4)
    const top = meshes(group, mesh => mesh.name === 'terrain-ground' && mesh.userData.terrainId === 'crown')
    expect(rayHits(top, [3.13, 4, 4], [0, -1, 0])).toHaveLength(0)
    expect(rayHits(top, [4, 4, 4], [0, -1, 0])[0].point.y).toBeCloseTo(1.204)
    const water = new THREE.Box3().setFromObject(meshNamed(group, 'water-surface'))
    const rim = meshNamed(group, 'shallow-water-rim')
    expect(rim.material).toMatchObject({ transparent: true, depthWrite: false })
    const shoreTint = rim.geometry.getAttribute('color')
    expect([shoreTint.getW(0), shoreTint.getW(1)]).toEqual([1, 0])
    expect(rayHits([rim], [water.max.x - 0.10, 4, 4.5], [0, -1, 0])).toHaveLength(1)
    expect(rayHits([rim], [9, 4, 4.5], [0, -1, 0])).toHaveLength(0)
    expect(rayHits([rim, ...skirts], [water.max.x - 0.9, 4, 4.5], [0, -1, 0])).toHaveLength(0)
    tracker.disposeAll()
  })

  it('builds one grounded solid per tread across bends and a closed, descending ramp wedge', () => {
    const stairs: PathV2 = { id: 'flight', floorId: 'floor', kind: 'stairs', elevationMm: 0, fromElevationMm: 200, toElevationMm: 1400,
      widthMm: 800, stepCount: 4, material: 'stone-floor', visibility: 'public',
      centerlineMm: [{ x: 0, y: 0 }, { x: 2500, y: 0 }, { x: 2500, y: 0 }, { x: 2500, y: 1500 }] }
    const ramp: PathV2 = { ...stairs, kind: 'ramp', id: 'ramp', fromElevationMm: 1600, toElevationMm: 400, railing: false,
      centerlineMm: stairs.centerlineMm.map(p => ({ ...p, y: p.y + 4000 })) }
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ paths: [stairs, ramp] }), mockPack(), tracker)
    group.updateMatrixWorld(true)
    const flight = group.getObjectByName('stairs')!
    const treads = meshes(flight, mesh => mesh.name === 'stair-tread')
    expect(treads).toHaveLength(4)
    for (const [i, tread] of treads.entries()) {
      const bounds = new THREE.Box3().setFromObject(tread)
      expect(bounds.min.y).toBeCloseTo(0)
      expect(bounds.max.y).toBeCloseTo(0.2 + i * 0.4)
    }
    expect(rayHits(treads, [2.5, 4, 0.24], [0, -1, 0])[0].point.y).toBeCloseTo(1.0)
    expect(rayHits(treads, [2.5, 0.05, 3], [0, 0, -1])[0].point.z).toBeCloseTo(1.5)
    expect(meshes(flight, mesh => mesh.name === 'path-rail-post').length).toBeGreaterThan(4)
    expect(meshes(flight, mesh => mesh.name === 'path-handrail').some(mesh => Math.abs(mesh.quaternion.z) > 0.01)).toBe(true)
    const wedge = meshNamed(group, 'ramp-wedge')
    expect(rayHits([wedge], [1, 4, 4], [0, -1, 0])[0].point.y).toBeCloseTo(1.3, 5)
    expect(rayHits([wedge], [2.5, 4, 5.4], [0, -1, 0])[0].point.y).toBeCloseTo(0.43, 5)
    expect(rayHits([wedge], [1, -1, 4], [0, 1, 0])[0].point.y).toBeCloseTo(0)
    expect(rayHits([wedge], [1, 0.05, 3], [0, 0, 1])[0].point.z).toBeCloseTo(3.6)
    expect(wedge.parent?.getObjectByName('path-rail-post')).toBeUndefined()
    tracker.disposeAll()
  })

  it('resolves omitted heights and counts and skips paths with no run', () => {
    const stairs: PathV2 = { id: 'default', floorId: 'floor', kind: 'stairs', widthMm: 900, elevationMm: -400,
      centerlineMm: [{ x: 0, y: 0 }, { x: 2000, y: 0 }], railing: false, material: 'wood-floor', visibility: 'public' }
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ paths: [stairs, { ...stairs, id: 'empty', centerlineMm: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }] }), mockPack(), tracker)
    const steps = meshes(group, mesh => mesh.name === 'stair-tread')
    expect(steps).toHaveLength(7)
    const first = new THREE.Box3().setFromObject(steps[0])
    expect(first.max.y).toBeCloseTo(-0.4)
    expect(first.min.y).toBeLessThan(first.max.y)
    expect(new THREE.Box3().setFromObject(steps[6]).max.y).toBeCloseTo(0.8)
    expect(group.getObjectByName('path-handrail')).toBeUndefined()
    tracker.disposeAll()
  })

  it('meets both landings on a descending flight and adds bridge rails only when requested', () => {
    const path: PathV2 = { id: 'down', floorId: 'floor', kind: 'stairs', elevationMm: 0, widthMm: 1100,
      fromElevationMm: 1850, toElevationMm: 250, stepCount: 5, material: 'wood-floor', visibility: 'public',
      centerlineMm: [{ x: 1000, y: 1000 }, { x: 3600, y: 1000 }] }
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ paths: [path, { ...path, id: 'legacy', kind: 'bridge' },
      { ...path, id: 'railed', kind: 'bridge', railing: true }] }), mockPack(), tracker)
    const treads = meshes(group, mesh => mesh.name === 'stair-tread')
    expect(new THREE.Box3().setFromObject(treads[0]).max.y).toBeCloseTo(1.85)
    expect(new THREE.Box3().setFromObject(treads[4]).max.y).toBeCloseTo(0.25)
    for (const bridge of group.children.filter(node => node.name === 'timber-bridge')) {
      expect(Boolean(bridge.getObjectByName('path-handrail'))).toBe(bridge.userData.pathId === 'railed')
    }
    tracker.disposeAll()
  })

  it('adds a 0.6 m display margin around interior scenes', () => {
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ rooms: [room] }), mockPack(), tracker)
    const plinth = new THREE.Box3().setFromObject(group.getObjectByName('diorama-plinth')!)
    expect(plinth.getSize(new THREE.Vector3()).toArray()).toEqual([expect.closeTo(13.2), expect.closeTo(0.65), expect.closeTo(13.2)])
    expect(plinth.max.y).toBeLessThan(0)
    tracker.disposeAll()
  })
})

function paintedSurfaceView(dataUrl?: string): WorldViewV2 {
  return fixtureView({
    rooms: [{ ...room, floorTextureAssetId: 'paint' }],
    terrainAreas: [{ id: 'ground', floorId: 'floor', kind: 'ground', polygonMm: rect(0, 0, 12000, 12000),
      elevationMm: 0, priority: 0, material: 'ground-grass', textureAssetId: 'paint', visibility: 'public' }],
    assets: { paint: { id: 'paint', mimeType: 'image/png', dataUrl } },
  })
}

const pngUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII='

describe.each([
  { meshName: 'room-floor', build: buildArchitecture, bumpFactor: 0.55, tile: [2, 4] },
  { meshName: 'terrain-ground', build: buildTerrain, bumpFactor: 0.5, tile: [3, 3] },
])('$meshName surface texture modes', ({ meshName, build, bumpFactor, tile }) => {
  it('blends embedded color with pack relief and falls back if the image fails to decode', () => {
    vi.stubGlobal('document', {})
    const painted = new THREE.Texture<HTMLImageElement>()
    const load = vi.spyOn(THREE.TextureLoader.prototype, 'load').mockReturnValue(painted)
    const paintedDisposed = vi.spyOn(painted, 'dispose')
    const triple: MaterialTriple<THREE.Texture> = {
      color: '#665544', roughness: 0.78, metalness: 0, bumpScale: 0.08, repeatMeters: [2, 4],
      map: new THREE.Texture(), bumpMap: new THREE.Texture(), roughnessMap: new THREE.Texture(),
    }
    const pack = mockPack({ getSurfaceMaterial: () => triple })
    const view = paintedSurfaceView(pngUrl)
    const tracker = new ResourceTracker()
    const blended = meshNamed(build(view, pack, tracker).group, meshName)
    const material = blended.material as THREE.MeshStandardMaterial
    expect(material.userData.surfaceSource).toBe('blend-2d')
    expect(material.map).toBe(painted)
    expect(material.color.getHexString()).toBe('ffffff')
    expect(material.bumpMap).toBe(triple.bumpMap)
    expect(material.bumpScale).toBeCloseTo(0.08 * bumpFactor)
    expect(material.roughnessMap).toBe(triple.roughnessMap)
    expect(material.roughness).toBe(triple.roughness)
    expect(blended.receiveShadow).toBe(true)
    expect([painted.wrapS, painted.wrapT, painted.colorSpace, painted.anisotropy, painted.flipY]).toEqual([
      THREE.RepeatWrapping, THREE.RepeatWrapping, THREE.SRGBColorSpace, 4, false,
    ])
    const positions = blended.geometry.getAttribute('position')
    const uv = blended.geometry.getAttribute('uv')
    for (let i = 0; i < uv.count; i++) {
      expect(uv.getX(i) * painted.repeat.x).toBeCloseTo(positions.getX(i) / tile[0])
      expect(uv.getY(i) * painted.repeat.y).toBeCloseTo(positions.getZ(i) / tile[1])
    }

    const pure = meshNamed(build(view, pack, tracker, 'pure-3d').group, meshName).material as THREE.MeshStandardMaterial
    expect(pure.userData.surfaceSource).toBe('pure-3d')
    expect(pure.map).toBe(triple.map)
    expect(pure.color.getHexString()).toBe('665544')
    expect(pure.bumpScale).toBe(triple.bumpScale)
    expect(load).toHaveBeenCalledTimes(1)
    expect(tracker.getStats().textures).toBe(1)

    load.mock.calls[0][3]?.(new Error('Image decode failed'))
    expect(material.userData.surfaceSource).toBe('pure-3d')
    expect(material.map).toBe(triple.map)
    expect(material.color.getHexString()).toBe('665544')
    expect(material.bumpScale).toBe(triple.bumpScale)
    expect(tracker.getStats().textures).toBe(0)
    tracker.disposeAll()
    expect(paintedDisposed).toHaveBeenCalledTimes(1)
  })

  it('uses the procedural source in Node and with missing or malformed embedded URLs', () => {
    const load = vi.spyOn(THREE.TextureLoader.prototype, 'load')
    const tracker = new ResourceTracker()
    const pack = mockPack()
    const materialFor = (url?: string) => meshNamed(build(paintedSurfaceView(url), pack, tracker, 'blend-2d').group, meshName).material
    expect(materialFor(pngUrl).userData.surfaceSource).toBe('pure-3d')
    vi.stubGlobal('document', {})
    for (const url of [undefined, 'blob:', 'data:image/png;base64,A===', 'https://example.test/texture.png']) {
      expect(materialFor(url).userData.surfaceSource).toBe('pure-3d')
    }
    expect(load).not.toHaveBeenCalled()
    tracker.disposeAll()
  })
})

describe('normalizeLoadedGlbScene', () => {
  it('fits a transformed hierarchy uniformly, centers its footprint and grounds it', () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(8, 10, 6), new THREE.MeshStandardMaterial())
    mesh.position.set(5, 8, 13)
    const root = new THREE.Group().add(mesh)
    root.position.set(-20, 7, 12)
    root.scale.setScalar(1.8)
    const normalized = normalizeLoadedGlbScene(root, { width: 4000, height: 2000, depth: 4500 })
    const bounds = new THREE.Box3().setFromObject(normalized)
    const center = bounds.getCenter(new THREE.Vector3())
    expect(root.parent).toBe(normalized)
    expect(root.scale.toArray()).toEqual([expect.closeTo(0.2), expect.closeTo(0.2), expect.closeTo(0.2)])
    expect(bounds.getSize(new THREE.Vector3()).toArray()).toEqual([expect.closeTo(1.6), expect.closeTo(2), expect.closeTo(1.2)])
    expect(center.x).toBeCloseTo(0)
    expect(center.z).toBeCloseTo(0)
    expect(bounds.min.y).toBeCloseTo(0)
    expect(mesh.castShadow).toBe(true)
    expect(mesh.receiveShadow).toBe(true)
    mesh.geometry.dispose()
    mesh.material.dispose()
  })

  it('uses the footprint to fit a model with no height', () => {
    const geometry = new THREE.PlaneGeometry(4, 2).rotateX(-Math.PI / 2)
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    mesh.position.set(-3, 9, 4)
    const normalized = normalizeLoadedGlbScene(mesh, { width: 1200, height: 0, depth: 400 })
    const bounds = new THREE.Box3().setFromObject(normalized)
    expect(bounds.getSize(new THREE.Vector3()).toArray()).toEqual([expect.closeTo(0.8), expect.closeTo(0), expect.closeTo(0.4)])
    expect(bounds.min.y).toBeCloseTo(0)
    geometry.dispose()
    mesh.material.dispose()
  })
})

const testProp: PropV2 = {
  id: 'prop', floorId: 'floor', name: 'Fixture lantern', category: 'lantern', positionMm: { x: 1250, y: -1750 },
  elevationMm: 730, rotationDeg: 90, sizeMm: { width: 800, height: 1200, depth: 650 }, layer: 'object', visibility: 'public',
  volumeKind: 'lamp', glow: { color: '#ffaa55', radiusMm: 4500, intensity: 2, flicker: 0.13 },
}

const glbAsset: EmbeddedAssetV2 = { id: 'model', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,Z2xURg==' }

function triangleGlb(): Buffer<ArrayBuffer> {
  const positions = Buffer.from(new Float32Array([2, 3, 4, 6, 3, 4, 2, 9, 10]).buffer)
  const metadata = JSON.stringify({
    asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'loaded-triangle' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: positions.length }], bufferViews: [{ buffer: 0, byteLength: positions.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [2, 3, 4], max: [6, 9, 10] }],
  })
  const json = Buffer.from(metadata.padEnd(Math.ceil(metadata.length / 4) * 4))
  const glb = Buffer.alloc(12 + 8 + json.length + 8 + positions.length)
  glb.write('glTF', 0)
  glb.writeUInt32LE(2, 4)
  glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(json.length, 12)
  glb.write('JSON', 16)
  json.copy(glb, 20)
  const binaryStart = 20 + json.length
  glb.writeUInt32LE(positions.length, binaryStart)
  glb.write('BIN\0', binaryStart + 4)
  positions.copy(glb, binaryStart + 8)
  return glb
}

async function glbFixture(scene: THREE.Group, scenes = [scene]) {
  const parsed = await new GLTFLoader().parseAsync('{"asset":{"version":"2.0"},"scenes":[{}]}', '')
  return { ...parsed, scene, scenes }
}

function createTestEngine(options: ConstructorParameters<typeof SceneweaveThreeEngine>[1] = {}) {
  let frame: FrameRequestCallback
  const browser = { devicePixelRatio: 3, requestAnimationFrame: (callback: FrameRequestCallback) => { frame = callback; return 1 },
    cancelAnimationFrame: vi.fn() }
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const canvas = Object.assign(new EventTarget(), { ownerDocument, style: { touchAction: '' }, clientWidth: 800, clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), remove: vi.fn(),
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  let pixelRatio = 1
  const renderer = {
    domElement: canvas, shadowMap: {}, renderLists: { dispose: vi.fn() },
    info: { render: { triangles: 0, calls: 0 }, memory: { geometries: 0, textures: 0 } },
    getPixelRatio: () => pixelRatio, setPixelRatio: (ratio: number) => { pixelRatio = ratio }, setSize: vi.fn(),
    render: vi.fn((scene: THREE.Scene, camera: THREE.Camera) => { scene.updateMatrixWorld(); camera.updateMatrixWorld() }),
    dispose: vi.fn(), forceContextLoss: vi.fn(),
  }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  return { engine: new SceneweaveThreeEngine(container, options), renderer, canvas, frame: (time: number) => frame(time) }
}

describe('sculpted terrain and landscape stages', () => {
  it('welds smooth, textured ground around water and a rotated flat room, and closes the sampled perimeter down to the deck', () => {
    const view = sculptedView((x, z) => -1600 + 210 * x + 85 * z, {
      boundsMm: { x: -2000, y: 1000, width: 12000, height: 10000 },
      rooms: [{ ...room, elevationMm: 750, polygonMm: [{ x: 2100, y: 3100 }, { x: 4100, y: 3900 }, { x: 3300, y: 5900 }, { x: 1300, y: 5100 }] }],
      terrainAreas: [
        { id: 'meadow', floorId: 'floor', kind: 'ground', material: 'ground-grass', elevationMm: 0, priority: 3, visibility: 'public', polygonMm: rect(-2000, 1000, 10000, 11000) },
        { id: 'pond', floorId: 'floor', kind: 'water', material: 'water-stream', elevationMm: -400, priority: 1, visibility: 'public',
          polygonMm: [{ x: 5500, y: 6000 }, { x: 9250, y: 7000 }, { x: 7000, y: 9500 }] },
      ],
    })
    const provider = createTerrainProvider(view)
    const tracker = new ResourceTracker(), albedo = new THREE.Texture()
    const pack = mockPack({ getSurfaceMaterial: () => ({ color: '#ffffff', map: albedo, roughness: 0.8, metalness: 0, repeatMeters: [2, 4] }) })
    const { group } = buildTerrain(view, pack, tracker)
    const ground = meshNamed(group, 'terrain-ground')
    const { position, uv, normal, color } = ground.geometry.attributes
    expect(ground.userData.terrainId).toBe('meadow')
    expect(ground.material).toMatchObject({ vertexColors: true, map: albedo })
    expect(position.count).toBeGreaterThan(400)
    expect(ground.geometry.index!.count).toBeGreaterThan(position.count * 2)
    let heightError = 0, uvError = 0, normalError = 0
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), z = position.getZ(i)
      heightError = Math.max(heightError, Math.abs(position.getY(i) - provider.getGroundHeightAt(x, z)))
      uvError = Math.max(uvError, Math.abs(uv.getX(i) - x / 2), Math.abs(uv.getY(i) - z / 4))
      normalError = Math.max(normalError, Math.abs(1 - Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i))))
    }
    expect(heightError).toBeLessThan(0.00001)
    expect(uvError).toBeLessThan(0.00001)
    expect(normalError).toBeLessThan(0.00001)
    expect(new Set(color.array).size).toBeGreaterThan(10)
    for (const [x, z] of [[2.11, 3.12], [4.05, 3.94], [2.73, 4.64]]) {
      expect(rayHits([ground], [x, 5, z], [0, -1, 0])[0].point.y).toBeCloseTo(0.75, 5)
    }
    expect(rayHits([ground], [7.1, 5, 7.2], [0, -1, 0])).toHaveLength(0)
    expect(rayHits([meshNamed(group, 'water-surface')], [7.1, 5, 7.2], [0, -1, 0])[0].point.y).toBeCloseTo(-0.4)
    const deck = new THREE.Box3().setFromObject(meshNamed(group, 'plinth-upper-edge')).max.y
    const skirt = meshNamed(group, 'ground-skirt')
    const sides = skirt.geometry.getAttribute('position')
    for (let i = 0; i < sides.count; i += 2) {
      expect(sides.getY(i)).toBeCloseTo(deck, 6)
      expect(sides.getY(i + 1)).toBeCloseTo(provider.getGroundHeightAt(sides.getX(i + 1), sides.getZ(i + 1)), 6)
    }
    expect(deck).toBeCloseTo(-1.604, 5)
    const released = vi.fn(), shared = vi.fn()
    ground.geometry.addEventListener('dispose', released)
    skirt.geometry.addEventListener('dispose', released)
    albedo.addEventListener('dispose', shared)
    tracker.disposeAll()
    expect(released).toHaveBeenCalledTimes(2)
    expect(shared).not.toHaveBeenCalled()
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('closes the downhill side of an oblique shoreline at every clipped ground station', () => {
    const view = sculptedView(() => -1800, { terrainAreas: [{ id: 'pond', floorId: 'floor', kind: 'water', material: 'water-stream',
      elevationMm: 0, priority: 0, visibility: 'public', polygonMm: [{ x: 2000, y: 2000 }, { x: 9130, y: 4270 }, { x: 4000, y: 8500 }] }] })
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(view, mockPack(), tracker)
    const ground = meshNamed(group, 'terrain-ground').geometry.getAttribute('position')
    const face = meshNamed(group, 'riverbank-outer-face').geometry.getAttribute('position')
    const feet = new Set(Array.from({ length: face.count / 2 }, (_, i) => `${face.getX(2 * i)},${face.getY(2 * i)},${face.getZ(2 * i)}`))
    let downhill = 0
    for (let i = 0; i < ground.count; i++) {
      const x = ground.getX(i), y = ground.getY(i), z = ground.getZ(i)
      if (x < 2 || x > 9.13 || Math.abs((x - 2) * 2.27 - (z - 2) * 7.13) > 0.00001 || y >= -1) continue
      expect(feet.has(`${x},${y},${z}`)).toBe(true)
      downhill++
    }
    expect(downhill).toBeGreaterThan(2)
    tracker.disposeAll()
  })

  it('drapes both sides and the middle of a wide road across a hillside below the datum', () => {
    const view = sculptedView((x, z) => -1000 + x * 270 - z * 75, { paths: [{ id: 'road', floorId: 'floor', kind: 'road',
      centerlineMm: [{ x: 2000, y: 1000 }, { x: 2000, y: 6000 }, { x: 4000, y: 8000 }], widthMm: 2000, elevationMm: 0, material: 'path-gravel', visibility: 'public' }] })
    const provider = createTerrainProvider(view), tracker = new ResourceTracker()
    const { group } = buildTerrain(view, mockPack(), tracker)
    for (const [name, clearance] of [['road-ribbon', 0.016], ['road-soft-edges', 0.008]] as const) {
      const mesh = meshNamed(group, name), p = mesh.geometry.getAttribute('position')
      let error = 0
      for (let i = 0; i < p.count; i++) error = Math.max(error, Math.abs(p.getY(i) - provider.getGroundHeightAt(p.getX(i), p.getZ(i)) - clearance))
      expect(error).toBeLessThan(0.00001)
      for (const x of [1.1, 2, 2.9]) expect(rayHits([mesh], [x, 3, 2.25], [0, -1, 0])[0].point.y).toBeCloseTo(provider.getGroundHeightAt(x, 2.25) + clearance, 5)
    }
    tracker.disposeAll()
  })

  it('keeps curved road faces clear of compound slopes between road vertices and carries paths over the boundary', () => {
    const view = sculptedView((x, z) => 1800 * Math.sin(x * 0.7) * Math.cos(z * 0.72), { paths: [{ id: 'bend', floorId: 'floor', kind: 'road',
      centerlineMm: [{ x: 0, y: 3000 }, { x: 6200, y: 3700 }, { x: 10500, y: 9900 }], widthMm: 2600, elevationMm: 0, material: 'path-gravel', visibility: 'public' }] })
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(view, mockPack(), tracker)
    const base = meshNamed(group, 'terrain-ground'), road = meshNamed(group, 'road-ribbon')
    const p = road.geometry.getAttribute('position'), indices = road.geometry.index!
    let samples = 0, maxError = 0
    for (let i = 0; i < indices.count; i += 21) {
      const a = indices.getX(i), b = indices.getX(i + 1), c = indices.getX(i + 2)
      const x = (p.getX(a) + p.getX(b) + p.getX(c)) / 3, z = (p.getZ(a) + p.getZ(b) + p.getZ(c)) / 3
      const hit = rayHits([base], [x, 5, z], [0, -1, 0])[0]
      if (hit) {
        const roadY = (p.getY(a) + p.getY(b) + p.getY(c)) / 3
        maxError = Math.max(maxError, Math.abs(roadY - hit.point.y - 0.016))
        samples++
      }
    }
    expect(samples).toBeGreaterThan(100)
    expect(maxError).toBeLessThan(0.00001)
    expect(new THREE.Box3().setFromObject(road).min.x).toBeLessThan(0)
    tracker.disposeAll()
  })

  it('shares the entire playable edge with a deterministic 48 m ring and swaps stages without reframing the camera', () => {
    const landscape = { ...fixtureView().environment, stageMode: 'landscape' as const }
    const view = sculptedView((x, z) => 350 * ((x + z) % 3) - 200, { environment: landscape, props: [testProp],
      rooms: [{ ...room, polygonMm: [{ x: 0, y: 3250 }, { x: 850, y: 3700 }, { x: 0, y: 4150 }] }] })
    const provider = createTerrainProvider(view)
    const { engine, renderer } = createTestEngine()
    try {
      engine.loadView(view, mockPack())
      const root = engine.getExportSceneRoot()!, prop = root.getObjectByName('prop')
      const hills = meshNamed(root, 'distant-landscape')
      const ground = meshNamed(root, 'terrain-ground')
      expect(root.getObjectByName('diorama-plinth')).toBeUndefined()
      expect(hills).toMatchObject({ castShadow: false, receiveShadow: true })
      const bounds = new THREE.Box3().setFromObject(hills)
      expect([bounds.min.x, bounds.max.x, bounds.min.z, bounds.max.z]).toEqual([-48, 60, -48, 60])
      expect(bounds.max.y).toBeGreaterThan(4)
      expect(bounds.max.y).toBeLessThanOrEqual(5.5)
      expect(rayHits([hills], [6, 15, 6], [0, -1, 0])).toHaveLength(0)
      const edge = (mesh: THREE.Mesh) => {
        const p = mesh.geometry.getAttribute('position'), vertices = new Set<string>()
        for (let i = 0; i < p.count; i++) {
          const x = p.getX(i), z = p.getZ(i)
          if (x >= 0 && x <= 12 && z >= 0 && z <= 12 && (x === 0 || x === 12 || z === 0 || z === 12)) {
            expect(p.getY(i)).toBeCloseTo(provider.getGroundHeightAt(x, z), 6)
            vertices.add(`${x},${p.getY(i)},${z}`)
          }
        }
        return vertices
      }
      expect(edge(hills)).toEqual(edge(ground))
      const camera = renderer.render.mock.lastCall![1]
      expect(camera.position.distanceTo(new THREE.Vector3(6, 0, 6))).toBeLessThan(45)
      camera.position.set(4.25, 7.5, 13.75)
      const pose = camera.matrix.clone().compose(camera.position, camera.quaternion, camera.scale)
      const stats = engine.getStats().tracked, release = vi.fn()
      hills.geometry.addEventListener('dispose', release)
      hills.material.addEventListener('dispose', release)
      engine.setEnvironment({ ...landscape, stageMode: 'plinth' })
      expect(release).toHaveBeenCalledTimes(2)
      expect(root.getObjectByName('distant-landscape')).toBeUndefined()
      expect(root.getObjectByName('diorama-plinth')).toBeDefined()
      expect(root.getObjectByName('prop')).toBe(prop)
      expect(camera.matrix.equals(pose)).toBe(true)
      const plinth = meshNamed(root, 'plinth-body'), releaseDeck = vi.fn()
      plinth.geometry.addEventListener('dispose', releaseDeck)
      engine.setEnvironment({ ...landscape, stageMode: undefined })
      expect(root.getObjectByName('plinth-body')).toBe(plinth)
      engine.setEnvironment(landscape)
      expect(releaseDeck).toHaveBeenCalledOnce()
      expect(meshNamed(root, 'distant-landscape').geometry.getAttribute('position').array).toEqual(hills.geometry.getAttribute('position').array)
      expect(engine.getStats().tracked).toEqual(stats)
      expect(camera.matrix.equals(pose)).toBe(true)
    } finally { engine.dispose() }
    expect(engine.getStats().tracked).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it.each(['ocean pack', 'sandy ground', 'water base'])('uses a low sea apron for a %s and omits the stage on stacked context floors', source => {
    const view = fixtureView({ packId: source === 'ocean pack' ? 'ocean-archipelago' : 'fixture',
      environment: { ...fixtureView().environment, stageMode: 'landscape' }, terrainAreas: [{ id: 'base', floorId: 'floor',
        kind: source === 'water base' ? 'water' : 'ground', material: source === 'water base' ? 'water-stream' : 'ground-loam',
        elevationMm: 0, priority: 0, visibility: 'public', polygonMm: rect(0, 0, 12000, 12000) }] })
    const pack = mockPack({ getSurfaceMaterial: (_, category) => ({ color: category === 'ground-loam' && source === 'sandy ground' ? '#edd9aa' : '#657582', roughness: 0.8, metalness: 0 }) })
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(view, pack, tracker)
    const range = new THREE.Box3().setFromObject(meshNamed(group, 'distant-landscape'))
    expect(range.max.y - range.min.y).toBeLessThan(0.1)
    const context = buildTerrain(view, pack, tracker, 'pure-3d', false).group
    expect(context.getObjectByName('diorama-plinth')).toBeUndefined()
    expect(context.getObjectByName('distant-landscape')).toBeUndefined()
    tracker.disposeAll()
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it.each([0, 3500])('grounds outdoor props relative to the %i mm floor datum and preserves indoor and authored offsets', datum => {
    const view = sculptedView(() => 2000, { floor: { ...fixtureView().floor, elevationMm: datum }, rooms: [{ ...room, elevationMm: datum }], props: [
      { ...testProp, id: 'hill', positionMm: { x: 9500, y: 9500 }, elevationMm: datum },
      { ...testProp, id: 'offset', positionMm: { x: 9000, y: 9500 }, elevationMm: datum + 350 },
      { ...testProp, id: 'inside', roomId: room.id, positionMm: { x: 3000, y: 4000 }, elevationMm: datum },
    ] })
    const { engine } = createTestEngine()
    try {
      engine.loadView(view, mockPack())
      const props = engine.getExportSceneRoot()!.children.filter(node => node.name === 'prop')
      expect(props.map(node => node.position.y)).toEqual([datum / 1000 + 2, datum / 1000 + 2.35, datum / 1000])
    } finally { engine.dispose() }
    expect(engine.getStats().tracked).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('extends only exposed walls below the lowest hillside station, including dips between segment ends', () => {
    const view = sculptedView(x => -2000 + Math.min(2000, 700 * Math.abs(x - 4)), { rooms: [{ ...room, elevationMm: 0 }],
      walls: [{ ...frontWall, elevationMm: 0 }, { ...frontWall, id: 'partition', roomIds: ['room', 'adjacent'], elevationMm: 0 }] })
    const tracker = new ResourceTracker(), provider = createTerrainProvider(view)
    const { group, applyRoofMode } = buildArchitecture(view, mockPack(), tracker)
    const skirts = meshes(group, mesh => mesh.name === 'wall-foundation-skirt')
    expect(skirts.map(mesh => mesh.userData.wallId)).toEqual([frontWall.id])
    const skirt = skirts[0], bounds = new THREE.Box3().setFromObject(skirt)
    expect(bounds.max.y).toBe(0)
    expect(bounds.min.y).toBeCloseTo(provider.getGroundHeightAt(4, 1.38) - 0.04, 5)
    expect(rayHits([skirt], [4, -0.3, 0], [0, 0, 1])[0].point.z).toBeCloseTo(1.88)
    applyRoofMode('cutaway', new THREE.Vector3(4, 4, -4))
    expect(new THREE.Box3().setFromObject(skirt).equals(bounds)).toBe(true)
    tracker.disposeAll()
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('retains the flat ground topology and four-millimetre plinth inset for an all-zero heightfield', () => {
    const view = sculptedView(() => 0, { terrainAreas: [{ id: 'base', floorId: 'floor', kind: 'ground', material: 'ground-grass',
      elevationMm: 0, priority: 0, visibility: 'public', polygonMm: rect(0, 0, 12000, 12000) }] })
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(view, mockPack(), tracker)
    expect(meshNamed(group, 'terrain-ground').geometry.getAttribute('position').count).toBe(4)
    expect(group.getObjectByName('ground-skirt')).toBeUndefined()
    expect(new THREE.Box3().setFromObject(meshNamed(group, 'plinth-upper-edge')).max.y).toBeCloseTo(-0.004, 6)
    tracker.disposeAll()
  })
})

describe('SceneweaveThreeEngine extension layers', () => {
  it('mounts against the engine scene, syncs before rendering, ticks in seconds and releases each registration once', () => {
    const { engine, renderer, frame } = createTestEngine()
    const other = createTestEngine()
    const marker = new THREE.Group()
    const handle = { sync: vi.fn(), update: vi.fn(), dispose: vi.fn(() => marker.removeFromParent()) }
    const mount = vi.fn((context: ThreeLayerContextV2) => { context.scene.add(marker); return handle })
    const staticLayer = { sync: vi.fn(), dispose: vi.fn() }
    const otherMount = vi.fn((_context: ThreeLayerContextV2) => staticLayer)
    try {
      const unregister = engine.registerLayer(mount)
      const context = mount.mock.calls[0][0]
      expect(context.view).toBeNull()
      expect(context.renderer).toBe(renderer)
      expect(context.scene).toBeInstanceOf(context.three.Scene)
      expect(context.controls.object).toBe(context.camera)
      expect(handle.sync).not.toHaveBeenCalled()
      other.engine.registerLayer(otherMount)
      expect(otherMount.mock.calls[0][0].scene).not.toBe(context.scene)

      const base = fixtureView()
      const doc: WorldDocumentV2 = { format: 'sceneweave-world', schemaVersion: 2, id: 'extension-test', name: 'Map', packId: 'fixture',
        floors: [base.floor], environment: base.environment, rooms: [], walls: [], buildings: [], paths: [], terrainAreas: [],
        props: [{ ...testProp, visibility: 'gm' }], lights: [], notes: [], assets: {}, privacyMasks: [],
        extensions: { fog: { level: 2, hiddenRoom: 'vault' }, 'gm-route': [1, 2] } }
      const extensions = new ExtensionRegistry()
      extensions.register({ id: 'fog', version: 1, filterForAudience: () => ({ level: 2 }) })
      const gm = filterWorldForAudience(doc, 'gm', extensions), player = filterWorldForAudience(doc, 'player', extensions)
      const pack = mockPack()
      engine.loadView(gm, pack)
      engine.loadView(player, pack)
      expect(handle.sync.mock.calls).toEqual([[gm], [player]])
      expect(player.props).toEqual([])
      expect(renderer.render.mock.lastCall).toEqual([context.scene, context.camera])
      expect(marker.parent).toBe(context.scene)
      expect(handle.sync.mock.invocationCallOrder.at(-1)!).toBeLessThan(renderer.render.mock.invocationCallOrder.at(-1)!)
      expect(mount).toHaveBeenCalledOnce()
      expect(staticLayer.sync).not.toHaveBeenCalled()

      const late = { sync: vi.fn(), dispose: vi.fn() }
      const lateMount = vi.fn((_context: ThreeLayerContextV2) => late)
      const removeLate = engine.registerLayer(lateMount)
      expect(lateMount.mock.calls[0][0].view).toBe(player)
      expect(lateMount.mock.calls[0][0].view?.extensions).toEqual({ fog: { level: 2 } })
      expect(late.sync.mock.calls).toEqual([[player]])
      other.frame(10)
      expect(handle.update).not.toHaveBeenCalled()
      frame(100)
      frame(140)
      expect(handle.update.mock.calls).toEqual([[1 / 60, 1 / 60], [0.04, 1 / 60 + 0.04]])
      expect(handle.update.mock.invocationCallOrder.at(-1)!).toBeLessThan(renderer.render.mock.invocationCallOrder.at(-1)!)

      unregister()
      unregister()
      expect(marker.parent).toBeNull()
      engine.syncLayerView(gm)
      frame(160)
      expect(handle.sync).toHaveBeenCalledTimes(2)
      expect(handle.update).toHaveBeenCalledTimes(2)
      engine.dispose()
      removeLate()
      engine.dispose()
      frame(180)
      expect(handle.dispose).toHaveBeenCalledOnce()
      expect(late.dispose).toHaveBeenCalledOnce()
      expect(staticLayer.dispose).not.toHaveBeenCalled()
      expect(() => engine.registerLayer(mount)).toThrow(/disposed/)
      expect(mount).toHaveBeenCalledOnce()
    } finally {
      engine.dispose()
      other.engine.dispose()
    }
    expect(staticLayer.dispose).toHaveBeenCalledOnce()
  })

  it('keeps the latest lightweight view for new layers and resyncs it when scene geometry changes', () => {
    const { engine, renderer } = createTestEngine()
    const sync = vi.fn<(view: WorldViewV2) => void>()
    const mount = vi.fn((_context: ThreeLayerContextV2) => ({ sync, dispose: vi.fn() }))
    const original = fixtureView()
    try {
      engine.syncLayerView(original)
      engine.registerLayer(mount)
      expect(mount.mock.calls[0][0].view).toBe(original)
      expect(sync.mock.calls).toEqual([[original]])
      expect(engine.getExportSceneRoot()).toBeNull()
      engine.loadView(original, mockPack())
      const root = engine.getExportSceneRoot()!
      const extensionEdit = { ...original, extensions: { 'test-layer': { level: 2 } } }
      const weatherEdit = { ...extensionEdit, environment: { ...original.environment, weather: 'rain' as const } }
      renderer.render.mockClear()
      sync.mockClear()
      engine.syncLayerView(extensionEdit)
      engine.setEnvironment(weatherEdit.environment)
      engine.syncLayerView(weatherEdit)
      expect(sync.mock.calls).toEqual([[extensionEdit], [weatherEdit]])
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(renderer.render).not.toHaveBeenCalled()

      sync.mockClear()
      engine.setQuality('high')
      expect(engine.getExportSceneRoot()).not.toBe(root)
      engine.setSurfaceTextureMode('pure-3d')
      engine.setRoofMode('cutaway')
      expect(sync.mock.calls).toEqual([[weatherEdit], [weatherEdit], [weatherEdit]])
      expect(mount).toHaveBeenCalledOnce()
      const late = vi.fn((_context: ThreeLayerContextV2) => ({ sync: vi.fn(), dispose: vi.fn() }))
      engine.registerLayer(late)
      expect(late.mock.calls[0][0].view).toBe(weatherEdit)
      expect(late.mock.results[0].value!.sync.mock.calls[0][0]).toBe(weatherEdit)
    } finally {
      engine.dispose()
    }
  })

  it('honors removal during dispatch and rolls back a registration whose initial sync fails', () => {
    const { engine, renderer } = createTestEngine()
    const late = { sync: vi.fn(), dispose: vi.fn() }, removed = { sync: vi.fn(), dispose: vi.fn() }
    const switchLayer = { sync: vi.fn(), dispose: vi.fn() }
    const failed = { sync: vi.fn(() => { throw new Error('invalid layer view') }), dispose: vi.fn() }
    try {
      engine.registerLayer(() => switchLayer)
      const unregister = engine.registerLayer(() => removed)
      switchLayer.sync.mockImplementationOnce(() => { unregister(); engine.registerLayer(() => late) })
      const view = fixtureView()
      engine.syncLayerView(view)
      expect(removed.sync).not.toHaveBeenCalled()
      expect(removed.dispose).toHaveBeenCalledOnce()
      expect(late.sync.mock.calls).toEqual([[view]])
      expect(() => engine.registerLayer(() => failed)).toThrow('invalid layer view')
      engine.syncLayerView(view)
      expect(failed.sync).toHaveBeenCalledOnce()
    } finally {
      engine.dispose()
    }
    for (const layer of [failed, switchLayer, removed, late]) expect(layer.dispose).toHaveBeenCalledOnce()
    expect(renderer.dispose).toHaveBeenCalledOnce()
  })
})

describe('SceneweaveThreeEngine rendering budgets', () => {
  it('switches pixel ratio, shadow maps, prop detail and live weather in place', () => {
    const { engine, renderer, canvas } = createTestEngine({ quality: 'high' })
    const view = fixtureView({ props: [{ ...testProp, volumeKind: 'round', isDecoration: true }] })
    const pack = mockPack({ getAtmosphere: (_time, weather) => ({ lighting, weather: { fogDensityMultiplier: 1, sunMultiplier: 1,
      particleKind: weather === 'rain' ? 'rain' : 'none', particleCount: 80, particleColor: '#ffffff' } }) })
    try {
      engine.loadView(view, pack)
      engine.setEnvironment({ ...view.environment, weather: 'rain' })
      const root = engine.getExportSceneRoot()!
      const scene = root.parent!
      const sun = scene.getObjectByProperty('type', 'DirectionalLight') as THREE.DirectionalLight
      const rain = scene.getObjectByName('weather-rain') as THREE.LineSegments
      const detail = meshNamed(root, 'round-volume')
      const freeGeometry = vi.spyOn(detail.geometry, 'dispose')
      sun.shadow.map = new THREE.WebGLRenderTarget(2048, 2048)
      const freeHighMap = vi.spyOn(sun.shadow.map, 'dispose')
      expect(canvas.style.touchAction).toBe('none')
      expect(renderer.getPixelRatio()).toBe(2)
      expect(sun.shadow.mapSize.toArray()).toEqual([2048, 2048])
      expect(rain.geometry.drawRange.count).toBe(160)
      expect(detail.castShadow).toBe(true)

      engine.setQuality('balanced')
      const balanced = engine.getExportSceneRoot()!
      const simpler = meshNamed(balanced, 'round-volume')
      expect(engine.getQuality()).toBe('balanced')
      expect(engine.getRenderMetrics().quality).toBe('balanced')
      expect(renderer.getPixelRatio()).toBe(1)
      expect(sun.shadow.mapSize.toArray()).toEqual([1024, 1024])
      expect(sun.shadow.map).toBeNull()
      expect(freeHighMap).toHaveBeenCalledOnce()
      expect(freeGeometry).toHaveBeenCalledOnce()
      expect(simpler.geometry.getAttribute('position').count).toBeLessThan(detail.geometry.getAttribute('position').count)
      expect(simpler.castShadow).toBe(false)
      expect(rain.geometry.drawRange.count).toBe(80)
      sun.shadow.map = new THREE.WebGLRenderTarget(1024, 1024)
      const freeBalancedMap = vi.spyOn(sun.shadow.map, 'dispose')
      engine.setQuality('balanced')
      expect(engine.getExportSceneRoot()).toBe(balanced)
      expect(freeBalancedMap).not.toHaveBeenCalled()

      engine.setQuality('high')
      expect(engine.getQuality()).toBe('high')
      expect(engine.getRenderMetrics().quality).toBe('high')
      expect(renderer.getPixelRatio()).toBe(2)
      expect(sun.shadow.mapSize.toArray()).toEqual([2048, 2048])
      expect(freeBalancedMap).toHaveBeenCalledOnce()
      expect(meshNamed(engine.getExportSceneRoot()!, 'round-volume').castShadow).toBe(true)
      expect(rain.geometry.drawRange.count).toBe(160)
    } finally {
      engine.dispose()
    }
    expect(renderer.dispose).toHaveBeenCalledOnce()
    expect(engine.getStats().tracked).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('reads finite frame and memory counters from renderer.info on each request', () => {
    const { engine, renderer } = createTestEngine({ quality: 'high' })
    try {
      expect(engine.getRenderMetrics()).toEqual({ drawCalls: 0, triangles: 0, geometries: 0, textures: 0, quality: 'high' })
      Object.assign(renderer.info.render, { calls: 31, triangles: 2051 })
      Object.assign(renderer.info.memory, { geometries: 11, textures: 7 })
      const { quality, ...metrics } = engine.getRenderMetrics()
      expect(quality).toBe('high')
      expect(metrics).toEqual({ drawCalls: 31, triangles: 2051, geometries: 11, textures: 7 })
      expect(Object.values(metrics).every(value => Number.isFinite(value) && value >= 0)).toBe(true)
    } finally {
      engine.dispose()
    }
    expect(engine.getRenderMetrics()).toEqual({ drawCalls: 0, triangles: 0, geometries: 0, textures: 0, quality: 'high' })
  })

  it('reuses a camera-ranked pool for 500 emitting props and standalone lights and releases every resource', () => {
    const props = Array.from({ length: 500 }, (_, i) => ({ ...testProp, id: 'lamp-' + i, positionMm: { x: i * 1000, y: 0 } }))
    const view = fixtureView({ props, lights: [{ id: 'beacon', floorId: 'floor', positionMm: { x: 250000, y: 0 },
      elevationMm: 1300, color: '#00ff00', intensity: 100000, radiusMm: 4500, visibility: 'public' }] })
    const pack = mockPack({ buildProp: (_three, prop) => {
      if (prop.id === 'lamp-0') return { object: new THREE.Group(),
        lights: [{ x: 0, y: 1, z: 0, color: '#ff0000', intensity: 2, distance: 4.5 }] }
      if (prop.id !== 'lamp-1') return null
      const fixture = new THREE.Group()
      fixture.position.y = 0.2
      const bulb = new THREE.PointLight('#0000ff', 2, 4.5)
      bulb.position.y = 0.3
      const lens = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
      lens.name = 'lamp-lens'
      return { object: fixture.add(bulb.add(lens)) }
    } })
    const { engine, renderer, frame } = createTestEngine({ quality: 'balanced' })
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      const scene = root.parent!
      const allPointLights = () => scene.getObjectsByProperty('isPointLight', true) as THREE.PointLight[]
      const pool = allPointLights()
      expect(root.getObjectsByProperty('name', 'prop')).toHaveLength(500)
      expect(root.getObjectsByProperty('isPointLight', true)).toHaveLength(0)
      expect(pool).toHaveLength(12)
      expect(engine.getStats().activeLights).toBe(12)
      const camera = renderer.render.mock.calls.at(-1)![1]
      camera.position.set(0, 2, 1)
      frame(16)
      expect(pool.some(light => light.color.getHexString() === 'ff0000')).toBe(true)
      expect(pool.some(light => light.color.getHexString() === '00ff00')).toBe(true)
      expect(root.getObjectByName('lamp-lens')).toBeDefined()
      const nativeBulb = () => pool.find(light => light.color.getHexString() === '0000ff')!
      expect(nativeBulb().position.y).toBeCloseTo(1.23)
      engine.nudgePropTransform('lamp-1', { elevationMm: 200 })
      expect(nativeBulb().position.y).toBeCloseTo(1.43)
      camera.position.set(499, 2, 1)
      frame(32)
      expect(pool.some(light => light.position.x === 499)).toBe(true)
      expect(pool.some(light => light.color.getHexString() === 'ff0000')).toBe(false)
      expect(allPointLights().every((light, i) => light === pool[i])).toBe(true)

      engine.setQuality('high')
      expect(allPointLights()).toHaveLength(24)
      engine.setQuality('balanced')
      expect(allPointLights()).toHaveLength(12)
      expect(allPointLights().every((light, i) => light === pool[i])).toBe(true)
      expect(engine.getStats().tracked.geometries).toBeGreaterThan(0)
    } finally {
      engine.dispose()
    }
    expect(engine.getStats()).toMatchObject({ activeLights: 0, tracked: { geometries: 0, materials: 0, textures: 0 } })
    expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
  })
})

describe('SceneweaveThreeEngine static prop batches', () => {
  it('batches matching draw resources while preserving selection, live transforms and the export hierarchy', () => {
    const onSelect = vi.fn()
    const { engine, renderer, canvas, frame } = createTestEngine({ onSelect })
    const geometry = new THREE.BoxGeometry(0.6, 1, 0.6)
    const material = new THREE.MeshStandardMaterial({ color: '#ddaa77' })
    const alternate = material.clone()
    alternate.color.set('#0022ff')
    const props = ['left', 'right', 'variant', 'animated'].map((id, i) => ({
      ...testProp, id, positionMm: { x: 2000 + i * 2000, y: 3000 }, elevationMm: 0, rotationDeg: 0, glow: undefined,
    }))
    const pack = mockPack({ buildProp: (_three, prop) => {
      const object = new THREE.Mesh(geometry, prop.id === 'variant' ? alternate : material)
      object.name = 'shape'
      object.position.y = 0.5
      return { object, castShadow: true, receiveShadow: true, animators: prop.id === 'animated' ? [() => {}] : undefined }
    } })
    const masks: number[][] = []
    renderer.render.mockImplementation((scene, camera) => {
      camera.updateMatrixWorld()
      masks.push(scene.getObjectsByProperty('name', 'shape').map(node => node.layers.mask))
    })
    try {
      engine.loadView(fixtureView({ props }), pack)
      const root = engine.getExportSceneRoot()!
      const scene = root.parent!
      const group = scene.getObjectByName('static-prop-batches')!
      expect(group.children).toHaveLength(1)
      const mesh = group.children[0] as THREE.InstancedMesh
      expect(mesh).toMatchObject({ isInstancedMesh: true, count: 2, castShadow: true, receiveShadow: true })
      expect(mesh.geometry).toBe(geometry)
      expect(mesh.material).toBe(material)
      expect(masks.at(-1)).toEqual([0, 0, 1, 1])
      expect(root.getObjectsByProperty('isInstancedMesh', true)).toHaveLength(0)
      expect(root.getObjectsByProperty('name', 'shape').map(node => node.layers.mask)).toEqual([1, 1, 1, 1])

      const camera = renderer.render.mock.calls.at(-1)![1]
      const target = new THREE.Vector3(4, 0.5, 3).project(camera)
      for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, isPrimary: true,
        button: 0, pointerType: 'mouse', clientX: (target.x + 1) * 400, clientY: (1 - target.y) * 300 }))
      expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'right' }))
      const ring = scene.getObjectByName('selection-ring')!
      expect(ring.visible).toBe(true)

      const right = root.children.find(node => node.userData.entity?.id === 'right')!
      right.position.x = 5
      engine.nudgePropTransform('right', { rotationDeg: 45, elevationMm: 150 })
      frame(16)
      const actual = new THREE.Matrix4()
      mesh.getMatrixAt(1, actual)
      const source = meshNamed(right, 'shape')
      expect(actual.elements).toEqual(source.matrixWorld.elements.map(Math.fround))
      expect(ring.position.x).toBe(5)

      const stop = engine.registerLayer(() => ({
        sync() {},
        update() { source.position.y = 2 },
        dispose() { source.position.y = 0.5 },
      }))
      frame(32)
      mesh.getMatrixAt(1, actual)
      expect(actual.elements[13]).toBeCloseTo(2.15)
      stop()
      frame(48)
      mesh.getMatrixAt(1, actual)
      expect(actual.elements[13]).toBeCloseTo(0.65)

      const released = vi.fn()
      mesh.addEventListener('dispose', released)
      source.material = alternate
      frame(64)
      expect(released).toHaveBeenCalledOnce()
      expect(group.children).toHaveLength(1)
      expect((group.children[0] as THREE.InstancedMesh).material).toBe(alternate)
      expect(masks.at(-1)).toEqual([1, 0, 0, 1])
      const variantReleased = vi.fn()
      const variantBatch = group.children[0] as THREE.InstancedMesh
      variantBatch.addEventListener('dispose', variantReleased)
      renderer.render.mockImplementationOnce(() => { throw new Error('test render failure') })
      expect(() => engine.capturePng()).toThrow('test render failure')
      expect(root.getObjectsByProperty('name', 'shape').map(node => node.layers.mask)).toEqual([1, 1, 1, 1])
      engine.loadView(fixtureView({ audience: 'player', props: [props[0]] }), pack)
      expect(variantReleased).toHaveBeenCalledOnce()
      expect(group.parent).toBeNull()
      expect(scene.getObjectByName('static-prop-batches')!.children).toHaveLength(0)
      expect(engine.getExportSceneRoot()!.getObjectsByProperty('name', 'prop')).toHaveLength(1)
      expect(ring.visible).toBe(false)
    } finally {
      engine.dispose()
    }
  })

  it('preserves tangent-space normal maps and excludes mesh-local normal maps or custom shader programs', () => {
    const { engine, renderer, frame } = createTestEngine()
    const geometry = new THREE.BoxGeometry()
    const normalMap = new THREE.Texture()
    const tangent = new THREE.MeshStandardMaterial({ normalMap })
    const objectSpace = new THREE.MeshStandardMaterial({ normalMap, normalMapType: THREE.ObjectSpaceNormalMap })
    const custom = new THREE.MeshStandardMaterial()
    custom.customProgramCacheKey = () => 'custom'
    const withDefines = new THREE.MeshPhongMaterial()
    const materials = [tangent, objectSpace, custom, withDefines]
    const props = materials.flatMap((_material, index) => [0, 1].map(instance => ({
      ...testProp, id: `${index}/${instance}`, rotationDeg: instance * 90, positionMm: { x: index * 1000, y: instance * 2000 },
    })))
    const pack = mockPack({ buildProp: (_three, prop) => {
      const object = new THREE.Mesh(geometry, materials[Number(prop.id[0])])
      object.name = 'normal-map-test'
      return { object }
    } })
    const masks: number[][] = []
    renderer.render.mockImplementation(scene => {
      masks.push(scene.getObjectsByProperty('name', 'normal-map-test').map(node => node.layers.mask))
    })
    try {
      engine.loadView(fixtureView({ props }), pack)
      const group = engine.getExportSceneRoot()!.parent!.getObjectByName('static-prop-batches')!
      expect(group.children.map(node => (node as THREE.InstancedMesh).material)).toEqual([tangent, withDefines])
      expect(masks.at(-1)).toEqual([0, 0, 1, 1, 1, 1, 0, 0])
      withDefines.defines = { CUSTOM_NORMAL: 1 }
      frame(16)
      expect(group.children.map(node => (node as THREE.InstancedMesh).material)).toEqual([tangent])
      expect(masks.at(-1)).toEqual([0, 0, 1, 1, 1, 1, 1, 1])
      tangent.normalMapType = THREE.ObjectSpaceNormalMap
      frame(32)
      expect(group.children).toHaveLength(0)
      expect(masks.at(-1)).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    } finally {
      engine.dispose()
    }
  })

  it('combines unique vertex-colored shapes and lets a moving shape return to its own draw path', () => {
    const { engine, frame } = createTestEngine()
    const props = Array.from({ length: 5 }, (_, i) => ({
      ...testProp, id: 'sculpt-' + i, positionMm: { x: (1 + i * 2) * 1000, y: 3000 },
      rotationDeg: i * 15, scale: 1 + i * 0.1,
    }))
    const pack = mockPack({ buildProp: (_three, prop) => {
      const i = Number(prop.id.at(-1))
      const geometry = new THREE.BoxGeometry(i * 0.1 + 1, 1, 1)
      const colors = Array.from({ length: geometry.getAttribute('position').count }, () => [i * 0.1, 0.3, 0.4]).flat()
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93 })
      const object = new THREE.Mesh(geometry, material)
      object.name = 'sculpture'
      return { object }
    } })
    try {
      engine.loadView(fixtureView({ props }), pack)
      const root = engine.getExportSceneRoot()!
      const group = root.parent!.getObjectByName('static-prop-batches')!
      expect(group.children).toHaveLength(1)
      const merged = group.children[0] as THREE.Mesh
      const originals = root.getObjectsByProperty('name', 'sculpture') as THREE.Mesh[]
      expect(merged).not.toBeInstanceOf(THREE.InstancedMesh)
      expect(merged.geometry.index!.count).toBe(5 * 36)
      const positions = merged.geometry.getAttribute('position')
      const colors = merged.geometry.getAttribute('color')
      const vertex = new THREE.Vector3()
      let offset = 0
      for (const original of originals) {
        const position = original.geometry.getAttribute('position')
        const color = original.geometry.getAttribute('color')
        for (let i = 0; i < position.count; i++) {
          vertex.fromBufferAttribute(position, i).applyMatrix4(original.matrixWorld)
          expect(new THREE.Vector3().fromBufferAttribute(positions, offset + i).distanceTo(vertex)).toBeLessThan(0.00001)
          expect(colors.getX(offset + i)).toBe(color.getX(i))
        }
        offset += position.count
      }
      const released = vi.fn()
      merged.geometry.addEventListener('dispose', released)
      engine.nudgePropTransform('sculpt-2', { rotationDeg: 30 })
      frame(16)
      expect(released).toHaveBeenCalledOnce()
      const replacement = group.children[0] as THREE.Mesh
      expect(replacement.geometry.index!.count).toBe(4 * 36)
      engine.nudgePropTransform('sculpt-2', { rotationDeg: 30 })
      frame(32)
      expect(group.children[0]).toBe(replacement)
      expect(originals[2].layers.mask).toBe(1)

      // Layers can install compatible meshes first and add a custom shader later.
      const customShader = vi.fn()
      const material = originals[0].material as THREE.MeshStandardMaterial
      material.onBeforeCompile = customShader
      frame(48)
      expect(group.children).toHaveLength(0)
      expect(originals[0].layers.mask).toBe(1)
    } finally {
      engine.dispose()
    }
  })

  it('rebuilds when async model replacements arrive and excludes transparent drawables', () => {
    const { engine, frame } = createTestEngine()
    const props = ['left', 'right'].map((id, index) => ({
      ...testProp, id, positionMm: { x: (2 + index * 2) * 1000, y: 3000 },
    }))
    const pack = mockPack({ buildProp: () => ({
      object: new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()),
    }) })
    try {
      engine.loadView(fixtureView({ props }), pack)
      const root = engine.getExportSceneRoot()!
      const group = root.parent!.getObjectByName('static-prop-batches')!
      expect(group.children).toHaveLength(0)
      const geometry = new THREE.BoxGeometry()
      const body = new THREE.MeshStandardMaterial()
      const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 })
      for (const prop of root.getObjectsByProperty('name', 'prop')) {
        prop.clear()
        prop.add(new THREE.Group().add(new THREE.Mesh(geometry, body), new THREE.Mesh(geometry, glass)))
      }
      frame(16)
      expect(group.children).toHaveLength(1)
      const batch = group.children[0] as THREE.InstancedMesh
      expect(batch.material).toBe(body)
      const released = vi.fn()
      batch.addEventListener('dispose', released)
      engine.dispose()
      expect(released).toHaveBeenCalledOnce()
      geometry.dispose()
      body.dispose()
      glass.dispose()
    } finally {
      engine.dispose()
    }
  })
})

describe('SceneweaveThreeEngine stacked floors', () => {
  it('mounts filtered floors at their datums, keeps masks opaque, picks only the active floor and releases replaced resources', async () => {
    const onSelect = vi.fn()
    const { engine, canvas, renderer } = createTestEngine({ onSelect })
    try {
      const template = fixtureView()
      const floors = [{ ...template.floor, id: 'lower', index: 1, elevationMm: 700 },
        { ...template.floor, id: 'middle', index: 2, elevationMm: 4200 },
        { ...template.floor, id: 'upper', index: 3, elevationMm: 4200 }]
      const doc: WorldDocumentV2 = { format: 'sceneweave-world', schemaVersion: 2, id: 'stack', packId: 'fixture', name: 'Stack',
        environment: template.environment, floors, terrainAreas: [], paths: [], lights: [], notes: [], assets: { model: glbAsset },
        buildings: floors.map(f => ({ ...building, id: f.id + '-building', floorId: f.id, roomIds: [f.id + '-room'] })),
        rooms: floors.map(f => ({ ...room, id: f.id + '-room', floorId: f.id, buildingId: f.id + '-building', elevationMm: f.elevationMm })),
        walls: [{ ...frontWall, floorId: 'upper', buildingId: 'upper-building', roomIds: ['upper-room'], elevationMm: 4200,
          openings: [{ ...doorOpening, revealed: false }] }],
        props: floors.map(f => ({ ...testProp, id: f.id + '-prop', floorId: f.id, positionMm: { x: 3000, y: 3000 },
          elevationMm: f.elevationMm, volumeKind: 'box', modelAssetId: f.id === 'upper' ? 'model' : undefined })),
        privacyMasks: [{ id: 'source-mask', floorId: 'upper', polygonMm: rect(9500, 9500, 10000, 10000), preservePublicRooms: false }] }
      doc.rooms.push({ ...room, id: 'secret-room', name: 'Secret vault', visibility: 'gm', floorId: 'upper', polygonMm: rect(8000, 8000, 9000, 9000) })
      doc.props.push({ ...testProp, floorId: 'upper', id: 'secret-prop', roomId: 'secret-room', positionMm: { x: 8500, y: 8500 } })
      const pack = mockPack()
      const lateMesh = () => {
        const node = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
        node.name = 'finished-model'
        return glbFixture(new THREE.Group().add(node))
      }
      vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(lateMesh)
      const view = (id: string, audience: 'gm' | 'player' = 'player') => filterWorldForAudience(doc, audience, id)
      engine.loadView(view('middle', 'gm'), pack)
      engine.setMultiFloorContext([{ view: view('upper', 'gm'), relative: 'above' }])
      const gmScene = engine.getExportSceneRoot()!.parent!
      expect(gmScene.getObjectByName('gm-secret-door-marker')).toBeDefined()
      engine.loadView(view('middle'), pack)
      const root = engine.getExportSceneRoot()!
      const scene = root.parent!
      expect(scene.getObjectByName('multi-floor-context')).toBeUndefined()
      const baseline = engine.getStats().tracked
      const stack = [{ view: view('lower'), relative: 'below' }, { view: view('upper'), relative: 'above' }] as const
      engine.setMultiFloorContext([{ view: view('upper', 'gm'), relative: 'above' }, ...stack, stack[0]])
      const context = scene.getObjectByName('multi-floor-context')!
      expect(context.children).toHaveLength(2)
      expect(root.getObjectByName(context.name)).toBeUndefined()
      const [below, above] = context.children
      expect([below.position.y, above.position.y]).toEqual([-3.5, 3])
      const lowerFloor = meshNamed(below, 'room-floor')
      const upperFloor = meshNamed(above, 'room-floor')
      expect(new THREE.Box3().setFromObject(lowerFloor).min.y).toBeCloseTo(0.708)
      expect(new THREE.Box3().setFromObject(upperFloor).min.y).toBeCloseTo(7.208)
      expect(lowerFloor.material).toMatchObject({ opacity: 0.92, depthWrite: true })
      expect(upperFloor.material).toMatchObject({ opacity: 0.28, transparent: true, depthWrite: false })
      expect(meshNamed(root, 'room-floor').material.opacity).toBe(1)
      expect(meshes(context, mesh => !!mesh.userData.roof || mesh.name.includes('roof') || mesh.userData.roomId === 'secret-room')).toHaveLength(0)
      expect(context.getObjectByName('gm-secret-door-marker')).toBeUndefined()
      expect(context.getObjectByName('door-leaf')).toBeUndefined()
      const props: string[] = []
      context.traverse(node => { if (node.userData.entity) props.push(node.userData.entity.id) })
      expect(props).toEqual(['lower-prop', 'upper-prop'])
      const mask = above.getObjectByName('player-privacy-mask')!
      for (const mesh of meshes(mask, () => true)) expect(mesh.material).toMatchObject({ transparent: false, depthWrite: true, opacity: 1 })
      await vi.waitFor(() => expect(meshNamed(above, 'finished-model').material).toMatchObject({ transparent: true, depthWrite: false, opacity: 0.28 }))
      expect(engine.getStats().tracked.geometries).toBeGreaterThan(baseline.geometries)
      engine.setRoofMode('floor')
      engine.setCameraPreset('tactical')
      const camera = renderer.render.mock.calls.at(-1)![1]
      camera.updateMatrixWorld()
      const target = new THREE.Vector3(3, 4.8, 3).project(camera)
      const ray = vi.spyOn(THREE.Raycaster.prototype, 'intersectObject')
      for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, isPrimary: true,
        button: 0, pointerType: 'mouse', clientX: (target.x + 1) * 400, clientY: (1 - target.y) * 300 }))
      expect(ray.mock.calls.at(-1)?.[0]).toBe(root)
      expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'middle-prop' }))
      const parked = above.getObjectByName('prop')!
      const position = parked.position.clone()
      engine.nudgePropTransform('upper-prop', { elevationMm: 1000 })
      expect(parked.position).toEqual(position)
      const geometryDisposed = vi.spyOn(lowerFloor.geometry, 'dispose')
      const ghostDisposed = vi.spyOn(meshNamed(above, 'finished-model').material, 'dispose')
      engine.setMultiFloorContext([])
      expect(context.parent).toBeNull()
      expect(geometryDisposed).toHaveBeenCalledOnce()
      expect(ghostDisposed).toHaveBeenCalledOnce()
      expect(engine.getStats().tracked).toEqual(baseline)
      expect(engine.getExportSceneRoot()).toBe(root)
      engine.setMultiFloorContext(stack)
      const replaced = scene.getObjectByName('multi-floor-context')!
      const replacedMaterial = vi.spyOn(meshNamed(replaced, 'room-floor').material, 'dispose')
      engine.setSurfaceTextureMode('pure-3d')
      expect(replaced.parent).toBeNull()
      expect(replacedMaterial).toHaveBeenCalledOnce()
      const last = scene.getObjectByName('multi-floor-context')!
      const disposed = vi.spyOn(meshNamed(last, 'room-floor').geometry, 'dispose')
      engine.dispose()
      expect(last.parent).toBeNull()
      expect(disposed).toHaveBeenCalledOnce()
      expect(engine.getExportSceneRoot()).toBeNull()
      expect(engine.getStats().tracked).toEqual({ geometries: 0, materials: 0, textures: 0 })
    } finally {
      engine.dispose()
    }
  })
})

describe('buildPropNode', () => {
  it.each(['data URL', 'object URL'])('replaces and releases the placeholder after loading a real GLB from a %s', async source => {
    vi.stubGlobal('ProgressEvent', Event)
    const glb = triangleGlb()
    const dataUrl = source === 'object URL'
      ? URL.createObjectURL(new Blob([glb], { type: glbAsset.mimeType }))
      : `data:${glbAsset.mimeType};base64,${glb.toString('base64')}`
    const view = fixtureView({ assets: { model: { ...glbAsset, dataUrl } } })
    const tracker = new ResourceTracker()
    const buildProp = vi.fn(() => null)
    try {
      const node = buildPropNode({ ...testProp, modelAssetId: 'model' }, view, mockPack({ buildProp }), tracker, 'balanced')
      const placeholder = node.getObjectByName('glb-loading-placeholder')!
      const box = placeholder.children[0] as THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>
      const disposeBox = vi.spyOn(box.geometry, 'dispose')
      expect(node.userData.entity.tier).toBe('A')
      expect(new THREE.Box3().setFromObject(placeholder).getSize(new THREE.Vector3()).toArray()).toEqual([
        expect.closeTo(0.8), expect.closeTo(1.2), expect.closeTo(0.65),
      ])
      expect(buildProp).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(node.getObjectByName('loaded-triangle')).toBeInstanceOf(THREE.Mesh))
      expect(placeholder.parent).toBeNull()
      expect(new THREE.Box3().setFromObject(node).min.y).toBeCloseTo(testProp.elevationMm / 1000)
      expect(tracker.getStats()).toEqual({ geometries: 1, materials: 1, textures: 0 })
      tracker.disposeAll()
      expect(disposeBox).toHaveBeenCalledTimes(1)
    } finally {
      tracker.disposeAll()
      if (source === 'object URL') URL.revokeObjectURL(dataUrl)
    }
  })

  it.each([
    { volumeKind: 'box', tier: 'B', name: 'box-volume' },
    { volumeKind: 'flat', tier: 'C', name: 'ground-decal' },
  ] as const)('uses Tier $tier when a GLB fails to load', async ({ volumeKind, tier, name }) => {
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockRejectedValue(new Error('Cannot load GLB'))
    const tracker = new ResourceTracker()
    const view = fixtureView({ assets: { model: { ...glbAsset, dataUrl: 'blob:https://example.test/model' } } })
    const node = buildPropNode({ ...testProp, modelAssetId: 'model', volumeKind }, view, mockPack(), tracker, 'balanced')
    expect(node.userData.entity.tier).toBe('A')
    await vi.waitFor(() => expect(node.userData.entity.tier).toBe(tier))
    expect(node.getObjectByName('glb-loading-placeholder')).toBeUndefined()
    expect(node.getObjectByName(name)).toBeDefined()
    tracker.disposeAll()
  })

  it('disposes a late GLB and its shared image bitmap after the view is torn down', async () => {
    class LoadedBitmap { close = vi.fn() }
    vi.stubGlobal('ImageBitmap', LoadedBitmap)
    const bitmap = new LoadedBitmap()
    const texture = new THREE.Texture(bitmap)
    const geometry = new THREE.BoxGeometry()
    const material = new THREE.MeshStandardMaterial({ map: texture })
    const model = new THREE.Group().add(new THREE.Mesh(geometry, material))
    const otherScene = new THREE.Group().add(new THREE.Mesh(geometry, material))
    const gltf = await glbFixture(model, [model, otherScene])
    const dispose = [geometry, material, texture].map(resource => vi.spyOn(resource, 'dispose'))
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(gltf)
    const tracker = new ResourceTracker()
    const node = buildPropNode({ ...testProp, modelAssetId: 'model' }, fixtureView({ assets: { model: glbAsset } }), mockPack(), tracker, 'balanced')
    tracker.disposeAll()
    await vi.waitFor(() => expect(bitmap.close).toHaveBeenCalledTimes(1))
    for (const listener of dispose) expect(listener).toHaveBeenCalledTimes(1)
    expect(model.parent).toBeNull()
    expect(node.children.includes(model)).toBe(false)
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('mounts pack geometry with the exact transform and uses pack lights without duplicating legacy glow', () => {
    const random: number[] = []
    const buildProp: ThreeThemePack['buildProp'] = (_three, _prop, context) => {
      expect(context.quality).toBe('high')
      random.push(context.rand())
      return {
        object: new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
        lights: [{ x: 0, y: 0.52, z: 0, color: '#f8a537', intensity: 0.9, distance: 4.2 }],
      }
    }
    const pack = mockPack({ buildProp })
    const tracker = new ResourceTracker()
    const node = buildPropNode(testProp, fixtureView(), pack, tracker, 'high')
    buildPropNode(testProp, fixtureView(), pack, tracker, 'high')
    expect(random[0]).toBe(random[1])
    expect(node.userData.entity).toEqual({ kind: 'prop', id: 'prop', name: testProp.name, category: 'lantern', tier: 'A' })
    expect(node.position.toArray()).toEqual([1.25, 0.73, -1.75])
    expect(node.rotation.y).toBeCloseTo(-Math.PI / 2)
    const lights = node.children.filter(light => light instanceof THREE.PointLight)
    expect(lights).toHaveLength(1)
    expect(lights[0].position.y).toBeCloseTo(0.52)
    tracker.disposeAll()
  })

  it.each(['box', 'table', 'seat', 'round', 'rock', 'tree', 'tent', 'rail', 'lamp'] as const)('falls back to a %s volume and attaches legacy glow', volumeKind => {
    const tracker = new ResourceTracker()
    const node = buildPropNode({ ...testProp, volumeKind }, fixtureView(), mockPack(), tracker, 'balanced')
    expect(node.userData.entity.tier).toBe('B')
    const bounds = new THREE.Box3().setFromObject(node)
    expect(bounds.getSize(new THREE.Vector3()).y).toBeGreaterThan(0.9)
    const light = node.children.find(child => child instanceof THREE.PointLight)
    expect(light?.distance).toBe(4.5)
    expect(light?.userData.flicker).toBeCloseTo(0.13)
    tracker.disposeAll()
  })

  it('falls back to a standee or ground decal and returns null when the sprite baker has no WebGL', () => {
    const tracker = new ResourceTracker()
    const pack = mockPack()
    const view = fixtureView()
    const card = buildPropNode({ ...testProp, volumeKind: undefined }, view, pack, tracker, 'balanced')
    const flat = buildPropNode({ ...testProp, volumeKind: 'flat' }, view, pack, tracker, 'balanced')
    expect(card.userData.entity.tier).toBe('C')
    expect(card.getObjectByName('standee-card')).toBeDefined()
    expect(card.getObjectByName('standee-base')).toBeDefined()
    expect(flat.userData.entity.tier).toBe('C')
    expect(flat.getObjectByName('ground-decal')?.rotation.x).toBeCloseTo(-Math.PI / 2)
    expect(bakePropTopDownDataUrl(testProp, pack)).toBeNull()
    tracker.disposeAll()
  })
})
