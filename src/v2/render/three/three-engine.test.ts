import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AtmosphereLightingPreset, MaterialTriple } from '../../core/pack.js'
import type { EmbeddedAssetV2, OpeningV2, PointMm, PropV2, WallV2, WorldViewV2 } from '../../core/world.js'
import { buildArchitecture } from './architecture.js'
import type { ThreeThemePack } from './architecture.js'
import { bakePropTopDownDataUrl, buildPropNode, normalizeLoadedGlbScene } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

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

  it('adds a 0.6 m display margin around interior scenes', () => {
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ rooms: [room] }), mockPack(), tracker)
    const plinth = new THREE.Box3().setFromObject(group.getObjectByName('diorama-plinth')!)
    expect(plinth.getSize(new THREE.Vector3()).toArray()).toEqual([expect.closeTo(13.2), expect.closeTo(0.65), expect.closeTo(13.2)])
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
