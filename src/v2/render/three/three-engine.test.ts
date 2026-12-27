import { readFile } from 'node:fs/promises'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankMapProject, createBlankWorld, createNaturalSurface, ExtensionRegistry, filterSceneForAudience, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { createEmptyHeightfield, createTerrainProvider, encodeHeightfieldRle, prepareSpatialScene } from '@sceneweave/terrain'
import * as terrainModule from '@sceneweave/terrain'
import type {
  AtmosphereLightingPreset, EmbeddedAssetV2, MaterialTriple, OpeningV2, PathV2, PointMm, PropV2, WallV2, WorldDocumentV2, WorldViewV2,
} from '@sceneweave/core'
import {
  bakePropTopDownDataUrl, buildArchitecture, buildPropNode, buildTerrain, clearBuiltinHeroModelCache, normalizeLoadedGlbScene, prewarmViewportRenderer,
  ResourceTracker, SceneweaveThreeEngine,
} from '@sceneweave/render-three'
import type { ThreeLayerContextV2, ThreeThemePack } from '@sceneweave/render-three'
import { NaturalGrassRendering } from './natural-grass.js'
import { finishBuild } from './build-steps.js'
import { warmViewport } from './viewport-warmup.js'
import { openingOverview } from './opening-overview.js'
import { prepareArchitectureDetail } from './architecture-details.js'
import { clonePackAssetScene, setInstalledAssetPacksForTesting } from './prop-adapter.js'
import { prepareSculptGrid } from './terrain.js'
import { FluidMeshCache } from './fluid-mesh-cache.js'
import { createNaturalDetailTexture, startGroundRaster } from './natural-textures.js'
import { ROCK_PBR_DEFAULTS } from './rock-pbr.js'
import { windowGlazing } from './building-detail-meshes.js'
import { edgeEcologyUniforms } from './edge-ecology-frame.js'
import * as edgeFoliage from './edge-foliage.js'
import { SunShadowCadence } from './sun-shadow-focus.js'
import { A4_LOOK_CALIBRATIONS, skyVisibilityUniforms } from './a4-contract.js'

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

function fluidDepthAt(mesh: THREE.Mesh, x: number, z: number): number | undefined {
  const hit = rayHits([mesh], [x, 5, z], [0, -1, 0])[0]
  if (!hit?.face || !hit.barycoord) return
  const data = mesh.geometry.getAttribute('fluidControl')
  const { a, b, c } = hit.face
  const weight = hit.barycoord
  return data.getX(a) * weight.x + data.getX(b) * weight.y + data.getX(c) * weight.z
}

function pointsMm(pairs: [number, number][]): PointMm[] {
  return pairs.map(([x, y]) => ({ x, y }))
}

function radialRing(count: number, cx: number, cy: number, rx: number, ry: number, lobes = 0): PointMm[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count, scale = 1 + lobes * Math.cos(3 * angle)
    return { x: Math.round(cx + rx * scale * Math.cos(angle)), y: Math.round(cy + ry * scale * Math.sin(angle)) }
  })
}

function freehandRoom(count: number): PointMm[] {
  const [a, b, ...rest] = radialRing(count - 2, 5500, 5600, 3500, 2500, 0.12)
  // A one-millimetre pen movement followed by a nearly collinear run.
  return [a, { x: a.x, y: a.y + 1 }, { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }, b, ...rest]
}

function expectMeshBuffers(root: THREE.Object3D): number {
  root.updateWorldMatrix(true, true)
  let triangles = 0
  for (const mesh of meshes(root, () => true)) {
    const geometry: THREE.BufferGeometry = mesh.geometry
    const { position, normal, uv } = geometry.attributes
    expect(mesh.matrixWorld.elements.every(Number.isFinite), mesh.name).toBe(true)
    expect([position.itemSize, normal.itemSize, uv.itemSize], mesh.name).toEqual([3, 3, 2])
    expect([normal.count, uv.count], mesh.name).toEqual([position.count, position.count])
    expect(Object.values(geometry.attributes).every(a => a.array.every(Number.isFinite)), mesh.name).toBe(true)
    const count = geometry.index?.count ?? position.count
    expect(count, mesh.name).toBeGreaterThanOrEqual(3)
    expect(count % 3, mesh.name).toBe(0)
    if (geometry.index) expect(geometry.index.array.every(i => i >= 0 && i < position.count), mesh.name).toBe(true)
    triangles += count / 3
  }
  return triangles
}

function projectedArea(mesh: THREE.Mesh): number {
  const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index!
  let area = 0
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
    // Top faces in X/Z wind clockwise. An inverted or zero-area triangle fails the coverage check.
    const twiceArea = (p.getZ(b) - p.getZ(a)) * (p.getX(c) - p.getX(a)) - (p.getX(b) - p.getX(a)) * (p.getZ(c) - p.getZ(a))
    if (twiceArea <= 0) throw new Error(`Invalid top triangle in ${mesh.name}`)
    area += twiceArea / 2
  }
  return area
}

describe('ResourceTracker', () => {
  it('releases a deleted instance and skeleton without dropping a texture still used in another material', () => {
    const tracker = new ResourceTracker()
    const shared = new THREE.Texture(), owned = new THREE.Texture(), pack = new THREE.Texture()
    tracker.trackSharedTexture(pack)
    const instance = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({
      map: shared, normalMap: owned, emissiveMap: pack,
    }), 1)
    const actor = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    actor.bind(new THREE.Skeleton([new THREE.Bone()]))
    const kept = tracker.trackObject(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.ShaderMaterial({
      uniforms: { shared: { value: [shared] } },
    })))
    const stale = tracker.trackObject(new THREE.Group().add(instance, actor))
    const root = new THREE.Group().add(kept)
    const dispose = [shared, owned, pack, instance, actor.skeleton].map(asset => vi.spyOn(asset, 'dispose'))
    tracker.disposeDetached([stale], root)
    expect(dispose.map(mock => mock.mock.calls.length)).toEqual([0, 1, 0, 1, 1])
    expect(tracker.getStats().textures).toBe(1)
    root.remove(kept)
    tracker.disposeDetached([kept], root)
    expect(tracker.getStats().textures).toBe(0)
    tracker.disposeAll()
    expect(dispose.map(mock => mock.mock.calls.length)).toEqual([1, 1, 0, 1, 1])
  })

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

  it('caps the spare terrain by its own index, vertex, instance and map buffers', () => {
    const tracker = new ResourceTracker()
    const geo = new THREE.BufferGeometry()
    geo.setIndex([0, 1, 2])
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3))
    const map = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const mesh = tracker.trackObject(new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ map }), 1))
    mesh.setColorAt(0, new THREE.Color())
    const budget = 6 + 36 + 4 + 64 + 12
    expect(tracker.fitsBufferBudget(budget)).toBe(true)
    expect(tracker.fitsBufferBudget(budget - 1)).toBe(false)
    tracker.trackTexture(new THREE.Texture())
    expect(tracker.fitsBufferBudget(1024)).toBe(false)
    tracker.disposeAll()
    expect(tracker.fitsBufferBudget(1024)).toBe(false)
  })

  it('counts texture clones with different UVs once but reserves separate storage for each sampler and source', () => {
    const a = new ResourceTracker(), b = new ResourceTracker()
    const texture = a.trackTexture(new THREE.DataTexture(new Uint8Array(16), 2, 2))
    b.trackTexture(texture.clone()).repeat.set(3, 2)
    b.trackTexture(texture.clone()).wrapS = THREE.RepeatWrapping
    b.trackTexture(texture.clone()).flipY = true
    b.trackTexture(new THREE.DataTexture(texture.image.data, 2, 2))
    const sources = new Map<THREE.Texture['source'], Set<string>>()
    const remaining = a.remainingBufferBudget(64, true, sources)
    expect(remaining).toBe(48)
    expect(b.remainingBufferBudget(remaining, true, sources)).toBe(0)
    a.disposeAll()
    b.disposeAll()
  })

  it('accounts for a shared buffer allowance and pending model work across floors', async () => {
    const a = new ResourceTracker(), b = new ResourceTracker()
    a.trackTexture(new THREE.DataTexture(new Uint8Array(16), 2, 2))
    b.trackTexture(new THREE.DataTexture(new Uint8Array(8), 1, 2))
    expect(b.remainingBufferBudget(a.remainingBufferBudget(23, true), true)).toBeLessThan(0)
    expect(b.remainingBufferBudget(a.remainingBufferBudget(24, true), true)).toBe(0)
    let done!: () => void
    const wait = new Promise<void>(resolve => { done = resolve })
    a.trackModel(wait)
    a.trackModel(Promise.reject(new Error('missing')))
    await Promise.resolve()
    expect(a.installingModels).toBe(true)
    done()
    await wait
    expect(a.installingModels).toBe(false)
    a.disposeAll()
    b.disposeAll()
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

describe('ground raster preparation', () => {
  it.each(['ready', 'failed'])('matches a fresh export when the background sampler reports %s', async result => {
    const view = filterWorldForAudience(createBlankMapProject({ widthMm: 19000, heightMm: 11000 }), 'player')
    const tracker = new ResourceTracker()
    const terminate = vi.fn()
    let respond: () => void
    const post = vi.fn()
    const scope = { postMessage: vi.fn(), onmessage: (_event: { data: unknown }) => {} }
    vi.stubGlobal('self', scope)
    if (result === 'ready') await import('./natural-ground.worker.js')
    vi.stubGlobal('Worker', class {
      onmessage?: (event: { data: unknown }) => void
      onerror?: (event: { preventDefault: () => void }) => void
      terminate = terminate
      postMessage(data: unknown) {
        post(data)
        respond = () => {
          if (result === 'ready') {
            scope.postMessage.mockImplementationOnce(bytes => this.onmessage!({ data: bytes }))
            scope.onmessage({ data: structuredClone(data) })
          } else this.onerror!({ preventDefault() {} })
        }
      }
    })
    const task = startGroundRaster(view)
    if (!task) throw new Error('Expected a ground raster job')
    try {
      expect(post).toHaveBeenCalledWith(expect.objectContaining({
        view: expect.objectContaining({ assets: {}, notes: [], lights: [], audience: 'player' }),
      }))
      const ground = buildTerrain(view, mockPack(), tracker, 'blend-2d', true, undefined, 'balanced', undefined, task.pixels)
      const work = task.complete()
      expect(work.next().value).toBe('frame')
      // An export while the worker is still busy must see complete detail.
      const reference = buildTerrain(view, mockPack(), tracker).naturalPixels!
      const detail = tracker.trackTexture(createNaturalDetailTexture()).image.data
      if (!detail) throw new Error('Missing detail pixels during the background bake')
      expect(detail.some(value => value !== 0)).toBe(true)
      if (task.pixels.detail) expect(task.pixels.detail.some(Boolean)).toBe(false)
      respond!()
      finishBuild(work)
      if (task.pixels.detail) expect(task.pixels.detail.every((v, i) => v === detail[i])).toBe(true)
      for (const name of ['colors', 'biomes', 'controls'] as const) {
        expect(ground.naturalPixels![name]).toBe(task.pixels[name])
        expect(ground.naturalPixels![name].every((v, i) => v === reference[name][i])).toBe(true)
      }
    } finally {
      task.dispose()
      tracker.disposeAll()
    }
    expect(terminate).toHaveBeenCalledOnce()
  })
})

describe('buildArchitecture', () => {
  it('shares repeated trim and wall shapes within one build without coupling door poses or mitres', () => {
    const row = (id: string, y: number): WallV2 => ({ ...frontWall, id, roomIds: ['left', 'right'],
      startMm: { x: 1000, y }, endMm: { x: 7000, y },
      openings: [{ ...doorOpening, id: id + '-door', wallId: id, secret: false, state: id === 'b' ? 'closed' : 'open' }] })
    const walls = [row('a', 2000), row('b', 4000), row('c', 6000)]
    walls.push({ ...walls[2], id: 'turn', openings: [], startMm: { x: 1000, y: 6000 }, endMm: { x: 1000, y: 9000 } })
    const tracker = new ResourceTracker()
    const { group } = buildArchitecture(fixtureView({ walls }), mockPack(), tracker)
    const [a, b, c] = group.children
    for (const name of ['left-jamb', 'iron-ring-handle', 'wood-door', 'wall-solid']) {
      const first = meshNamed(a, name), second = meshNamed(b, name)
      expect(first).not.toBe(second)
      expect(first.geometry).toBe(second.geometry)
    }
    expect(a.getObjectByName('door-leaf')!.rotation.y).not.toBe(0)
    expect(b.getObjectByName('door-leaf')!.rotation.y).toBe(0)
    expect(meshNamed(a, 'wall-solid').geometry).not.toBe(meshNamed(c, 'wall-solid').geometry)
    const release = vi.spyOn(meshNamed(a, 'iron-ring-handle').geometry, 'dispose')
    tracker.disposeAll()
    expect(release).toHaveBeenCalledOnce()
  })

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

  describe.each([
    { name: 'L', outline: pointsMm([[1000, 1000], [8800, 1000], [8800, 3200], [3200, 3200], [3200, 8600], [1000, 8600]]),
      inside: [[2.1, 6.1], [6.2, 2.1]], outside: [6.2, 6.4] },
    { name: 'T', outline: pointsMm([[1000, 1000], [9000, 1000], [9000, 3100], [6000, 3100], [6000, 8500], [4000, 8500], [4000, 3100], [1000, 3100]]).reverse(),
      inside: [[5.1, 6.1], [2.2, 2.2]], outside: [2.2, 6.1] },
    { name: 'U', outline: pointsMm([[1000, 1000], [9000, 1000], [9000, 8800], [6800, 8800], [6400, 3200], [3300, 3200], [3000, 8800], [1000, 8800]]),
      inside: [[2.2, 6.4], [7.8, 6.5]], outside: [4.9, 6.6] },
    { name: 'acute V-notch', outline: pointsMm([[1000, 1000], [9000, 1000], [9000, 9000], [6700, 9000], [5000, 3000], [3300, 9000], [1000, 9000]]),
      inside: [[2.2, 7.3], [8.1, 7.3]], outside: [5, 7.5] },
    ...[8, 16, 24, 48].map(n => ({ name: `${n}-vertex`, outline: n === 8 ? radialRing(n, 5500, 5600, 3500, 2500) : freehandRoom(n).reverse(),
      inside: [[5.4, 5.5], [6.5, 5.7]], outside: [1, 1] })),
  ])('$name polygon room', ({ outline, inside, outside }) => {
    it.each(['gable', 'hip', 'flat'] as const)('covers the floor and eaves with a bounded %s roof', style => {
      const tracker = new ResourceTracker()
      try {
        const { group } = buildArchitecture(fixtureView({ rooms: [{ ...room, polygonMm: [...outline, outline[0]] }],
          buildings: [{ ...building, roof: { ...building.roof, style, hasChimney: false } }] }), mockPack(), tracker)
        group.updateMatrixWorld(true)
        const floor = meshNamed(group, 'room-floor'), roof = group.getObjectByName('roof')!
        const decks = meshes(roof, m => m.name.endsWith('roof-deck'))
        const area = Math.abs(outline.reduce((sum, a, i) => {
          const b = outline[(i + 1) % outline.length]
          return sum + a.x * b.y - b.x * a.y
        }, 0)) / 2e6
        expectMeshBuffers(floor)
        expect(projectedArea(floor)).toBeCloseTo(area, 4)
        expect(decks.reduce((sum, deck) => sum + projectedArea(deck), 0)).toBeGreaterThan(area)
        for (const [x, z] of inside) expect(rayHits(decks, [x, 12, z], [0, -1, 0]).length).toBeGreaterThan(0)
        expect(rayHits([floor, ...decks], [outside[0], 12, outside[1]], [0, -1, 0])).toHaveLength(0)
        const floorBox = new THREE.Box3().setFromObject(floor), roofBox = new THREE.Box3().setFromObject(roof, true)
        const margin = 2 * building.roof.overhangMm / 1000 + 0.15 // Includes parapet coping.
        for (const axis of ['x', 'z'] as const) {
          expect(roofBox.min[axis]).toBeGreaterThanOrEqual(floorBox.min[axis] - margin)
          expect(roofBox.max[axis]).toBeLessThanOrEqual(floorBox.max[axis] + margin)
        }
        expect(expectMeshBuffers(roof)).toBeLessThan(60 * outline.length + 512)
        if (style === 'flat') expect(meshes(roof, m => m.name.startsWith('parapet-'))).toHaveLength(3)
      } finally { tracker.disposeAll() }
    })
  })

  it.each([
    { name: 'across the front', facade: { seed: 8, weathering: 0.4 }, axis: 'x', turn: false, direction: [1, 0, 1] },
    { name: 'down the depth', facade: { seed: 8, weathering: 0.4 }, axis: 'y', turn: false, direction: [-1, 0, 1] },
    { name: 'across the rotated front', facade: { seed: 8, weathering: 0.4 }, axis: 'y', turn: true, direction: [-1, 0, 1] },
    { name: 'on the legacy world axis', facade: undefined, axis: 'x', turn: false, direction: [1, 0, 0] },
  ] as const)('aligns a diagonal roof ridge $name', ({ facade, axis, turn, direction }) => {
    const outline = pointsMm([[6500, 4000], [10_500, 8000], [7700, 10_800], [3700, 6800]])
    const polygonMm = turn ? outline.map(({ x, y }) => ({ x: 14_000 - y, y: x })) : outline
    const tracker = new ResourceTracker()
    try {
      const { group } = buildArchitecture(fixtureView({ rooms: [{ ...room, polygonMm }],
        buildings: [{ ...building, facade, roof: { ...building.roof, ridgeAxis: axis, hasChimney: false } }] }), mockPack(), tracker)
      const ridge = meshNamed(group, 'roof-ridge-cap')
      const bearing = new THREE.Vector3(1, 0, 0).applyQuaternion(ridge.quaternion)
      expect(Math.abs(bearing.dot(new THREE.Vector3(...direction).normalize()))).toBeCloseTo(1, 8)
      expectMeshBuffers(group)
    } finally { tracker.disposeAll() }
  })

  it.each([30, 8])('limits the overhang at a %i-degree tip to two overhang widths', angle => {
    const halfBase = Math.round(8000 * Math.tan(THREE.MathUtils.degToRad(angle / 2)))
    const outline = pointsMm([[10000, 6000], [2000, 6000 + halfBase], [2000, 6000 - halfBase]])
    const tracker = new ResourceTracker()
    try {
      const { group } = buildArchitecture(fixtureView({ rooms: [{ ...room, polygonMm: outline }], buildings: [{ ...building,
        roof: { ...building.roof, style: 'hip', overhangMm: 500, hasChimney: false } }] }), mockPack(), tracker)
      const decks = meshes(group, m => m.name === 'pitched-roof-deck')
      const tip = Math.max(...decks.map(mesh => new THREE.Box3().setFromObject(mesh).max.x))
      expect(tip).toBeCloseTo(11, 5)
      expect(rayHits(decks, [10.3, 12, 6.01], [0, -1, 0]).length).toBeGreaterThan(0)
      expectMeshBuffers(group)
    } finally { tracker.disposeAll() }
  })

  it('retains both courtyard lobes when the eaves meet across a narrow neck', () => {
    const rooms = [rect(0, 0, 12000, 2000), rect(0, 6000, 12000, 8000), rect(0, 2000, 2000, 6000),
      rect(10000, 2000, 12000, 6000), rect(5000, 2000, 7000, 3900), rect(5000, 4100, 7000, 6000)].map((polygonMm, i) => ({ ...room, id: `wing-${i}`, polygonMm }))
    const tracker = new ResourceTracker()
    try {
      const { group } = buildArchitecture(fixtureView({ rooms, buildings: [building] }), mockPack(), tracker)
      const decks = meshes(group, m => m.name === 'pitched-roof-deck')
      expect(rayHits(decks, [6.1, 12, 4], [0, -1, 0]).length).toBeGreaterThan(0)
      for (const x of [3.2, 8.6]) expect(rayHits(decks, [x, 12, 4], [0, -1, 0])).toHaveLength(0)
      expectMeshBuffers(group)
    } finally { tracker.disposeAll() }
  })

  it('skips collapsed and sub-square-millimetre outlines and vanishing wall segments on a slope', () => {
    const outlines = [pointsMm([[3000, 3000], [3000, 3000], [3000, 3000]]), pointsMm([[1000, 1000], [3000, 3000], [4000, 4000]]),
      pointsMm([[2000, 2000], [2001, 2000], [2000, 2001]])]
    const view = sculptedView((x, z) => 12 * x - 45 * z, {
      rooms: outlines.map((polygonMm, i) => ({ ...room, id: `collapsed-${i}`, polygonMm })), buildings: [building],
      walls: [0, 1].map(length => ({ ...frontWall, id: `short-${length}`, endMm: { ...frontWall.startMm, x: frontWall.startMm.x + length } })),
      terrainAreas: outlines.map((polygonMm, i) => ({ id: `sliver-${i}`, kind: i ? 'water' : 'ground', material: i ? 'water-stream' : 'ground-rock',
        floorId: 'floor', elevationMm: 0, priority: 1, visibility: 'public', polygonMm })),
    })
    const tracker = new ResourceTracker()
    try {
      const architecture = buildArchitecture(view, mockPack(), tracker).group
      expect(meshes(architecture, () => true)).toHaveLength(0)
      const terrain = buildTerrain(view, mockPack(), tracker).group
      expect(terrain.getObjectByName('recessed-water')).toBeUndefined()
      expect(meshes(terrain, m => Boolean(m.userData.terrainId))).toHaveLength(0)
      expectMeshBuffers(terrain)
    } finally { tracker.disposeAll() }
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
  it('mounts a mapped natural surface on an empty floor and fully restores the disabled floor', () => {
    const view = fixtureView(), pack = mockPack(), tracker = new ResourceTracker()
    const natural = createNaturalSurface()
    const check = (enabled: boolean, biome: 'meadow' | 'sand') => buildTerrain({ ...view,
      floor: { ...view.floor, nature: { ...natural, enabled, biome } } }, pack, tracker)
    try {
      const meadow = check(true, 'meadow'), sand = check(true, 'sand')
      const a = meshNamed(meadow.group, 'terrain-ground'), b = meshNamed(sand.group, 'terrain-ground')
      expect(a.userData.naturalSurface).toBe(true)
      const meadowMap = (a.material as THREE.MeshStandardMaterial).map as THREE.DataTexture
      const sandMap = (b.material as THREE.MeshStandardMaterial).map as THREE.DataTexture
      expect(meadowMap.colorSpace).toBe(THREE.SRGBColorSpace)
      expect(meadowMap.image.data!.slice(0, 12)).not.toEqual(sandMap.image.data!.slice(0, 12))
      expect(meadow.group.getObjectByName('natural-grass')).toBeUndefined()
      const off = check(false, 'meadow')
      expect(off.group.getObjectByName('terrain-ground')).toBeUndefined()
      expect(off.grass).toBeUndefined()
    } finally {
      tracker.disposeAll()
    }
  })

  it('anchors instanced grass on the drawn relief and excludes road, water, rooms, and the player cover', () => {
    const view = sculptedView((x, z) => 105 * x + 72 * z, { audience: 'player', rooms: [room],
      terrainAreas: [{ id: 'creek', floorId: 'floor', kind: 'water', polygonMm: rect(10200, 1000, 11600, 11000),
        elevationMm: -200, priority: 2, material: 'water-stream', visibility: 'public' }],
      paths: [{ id: 'walk', floorId: 'floor', kind: 'road', widthMm: 1000, elevationMm: 0, material: 'path-gravel', visibility: 'public',
        centerlineMm: [{ x: 1000, y: 7300 }, { x: 9300, y: 7300 }] }],
      privacyMasks: [{ id: 'masked', floorId: 'floor', outerMm: rect(1000, 8300, 5000, 11300), holesMm: [] }] })
    const nature = createNaturalSurface()
    nature.grass.density = 1
    view.floor.nature = nature
    const tracker = new ResourceTracker()
    try {
      const terrain = buildTerrain(view, mockPack(), tracker), grass = terrain.grass!
      const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 120)
      camera.position.set(6, 8, 12); camera.lookAt(6, 0, 5)
      for (let i = 0; i < 8; i++) grass.update(camera, i / 60)
      expect(grass.stats().tufts).toBeGreaterThan(50)
      const ground = meshes(terrain.group, mesh => mesh.name === 'terrain-ground')
      for (const chunk of meshes(grass.group, () => true).slice(0, 4)) {
        expect(chunk.geometry).toBeInstanceOf(THREE.InstancedBufferGeometry)
        expect(chunk.castShadow).toBe(false)
        const anchors = chunk.geometry.getAttribute('grassAnchor')
        for (let i = 0; i < anchors.count; i++) {
          const x = anchors.getX(i), z = anchors.getZ(i)
          expect(x > 1.05 && x < 6.95 && z > 2.05 && z < 5.95).toBe(false)
          expect(x > 1.05 && x < 9.25 && Math.abs(z - 7.3) < 0.45).toBe(false)
          expect(x > 10.22 && x < 11.58 && z > 1.05 && z < 10.95).toBe(false)
          expect(x >= 1 && x <= 5 && z >= 8.3 && z <= 11.3).toBe(false)
        }
        const x = anchors.getX(0), z = anchors.getZ(0)
        expect(anchors.getY(0)).toBeCloseTo(rayHits(ground, [x, 9, z], [0, -1, 0])[0].point.y - 0.01, 4)
        expect(rayHits([chunk], [x, 9, z], [0, -1, 0])).toHaveLength(0)
      }
    } finally {
      tracker.disposeAll()
    }
  })

  it('keeps grass fixed on a cloned grid without decoding it and restores anchors after a real sculpt', () => {
    const view = sculptedView(() => 100)
    view.floor.nature = createNaturalSurface()
    const tracker = new ResourceTracker()
    try {
      const grass = buildTerrain(view, mockPack(), tracker).grass!
      const camera = new THREE.PerspectiveCamera(70, 1, .05, 120)
      camera.position.set(6, 8, 12)
      camera.lookAt(6, 0, 5)
      for (let i = 0; i < 8; i++) grass.update(camera, i / 60)
      const anchors = meshes(grass.group, mesh => mesh.visible)[0].geometry.getAttribute('grassAnchor')
      const before = anchors.getY(0)
      const decode = vi.spyOn(terrainModule, 'decodeHeightfieldRle')
      const copy = structuredClone(view.floor.heightfield)
      grass.followRelief(copy)
      grass.followRelief(copy)
      expect(decode).not.toHaveBeenCalled()
      grass.followRelief(sculptedView(() => 600).floor.heightfield)
      expect(anchors.getY(0)).toBeCloseTo(before + .5)
      decode.mockClear()
      grass.followRelief(copy)
      expect(anchors.getY(0)).toEqual(before)
      expect(decode).not.toHaveBeenCalled()
    } finally {
      tracker.disposeAll()
    }
  })

  it('keeps changed grass cells on each side of room undo without losing visible cells under a stationary camera', () => {
    const base = sculptedView(() => 100)
    base.floor.nature = createNaturalSurface()
    const tracker = new ResourceTracker(), other = new ResourceTracker()
    const camera = new THREE.PerspectiveCamera(85, 1, .05, 120)
    camera.position.set(6, 10, 11)
    camera.lookAt(6, 0, 5)
    const draw = (grass: NaturalGrassRendering) => {
      for (let i = 0; i < 12; i++) grass.update(camera, i / 60)
      expect(grass.refining).toBe(false)
      const visible = meshes(grass.group, m => m.visible)
      expect(visible.length).toBe(grass.stats().chunks)
      return visible.map(mesh => mesh.geometry.uuid).sort()
    }
    try {
      const original = buildTerrain(base, mockPack(), tracker).grass!
      const edited = buildTerrain({ ...base, rooms: [room] }, mockPack(), other).grass!
      const before = draw(original)
      edited.inherit(original, true)
      const after = draw(edited)
      expect(after).not.toEqual(before)
      expect(after.some(id => before.includes(id))).toBe(true)
      for (let i = 0; i < 2; i++) {
        original.inherit(edited, true)
        expect(draw(original)).toEqual(before)
        edited.inherit(original, true)
        expect(draw(edited)).toEqual(after)
      }
      tracker.disposeAll()
      expect(draw(edited)).toEqual(after)
    } finally { tracker.disposeAll(); other.disposeAll() }
  })

  it('settles the chunk budget after surveying a grassless view on a large floor', () => {
    const view = fixtureView(), tracker = new ResourceTracker(), nature = createNaturalSurface('sand')
    const field = { sample: vi.fn(() => ({ grass: 0, wear: 0, wetness: 0, road: 0, water: 0, indoor: 0, rainExposure: 1, locked: 0,
      biomes: { meadow: 0, sand: 1, snow: 0, mud: 0, rock: 0 }, color: '#a3956c' })) }
    const camera = new THREE.PerspectiveCamera(171, 1, 0.05, 120)
    camera.position.set(58, 4, 59); camera.lookAt(58, 0, 59.01)
    try {
      const grass = new NaturalGrassRendering(view, nature, field, { minX: 0, minZ: 0, maxX: 120, maxZ: 120 }, [0, 1], () => 0, 'high', tracker)
      for (let i = 0; i < 50; i++) grass.update(camera, i / 60)
      const samples = field.sample.mock.calls.length
      expect(samples).toBeGreaterThan(64 * 27 * 27)
      for (let i = 50; i < 65; i++) grass.update(camera, i / 60)
      expect(field.sample.mock.calls).toHaveLength(samples)
      expect(grass.stats()).toEqual({ chunks: 0, tufts: 0, cachedChunks: 0 })
    } finally {
      tracker.disposeAll()
    }
  })

  it('cuts ground out above a recessed stream and builds textured trails and a supported arched bridge', () => {
    const sharedBed = new THREE.Texture()
    const bedTextureDisposed = vi.fn()
    sharedBed.addEventListener('dispose', bedTextureDisposed)
    const defaultPack = mockPack()
    const pack = mockPack({ getSurfaceMaterial(three, material) {
      const triple = defaultPack.getSurfaceMaterial(three, material)
      return material === 'ground-gravel' ? { ...triple, map: sharedBed } : triple
    } })
    const view = fixtureView({
      terrainAreas: [
        { id: 'grass', floorId: 'floor', kind: 'ground', polygonMm: rect(0, 0, 12000, 12000), elevationMm: 0, priority: 1, material: 'ground-grass', visibility: 'public' },
        { id: 'creek', floorId: 'floor', kind: 'water', polygonMm: rect(4000, 1000, 8000, 11000), elevationMm: -470, priority: 2, material: 'water-stream', visibility: 'public',
          fluid: { liquid: 'water', mode: 'river', bank: 'soil', depthMm: 340, centerlineMm: pointsMm([[6000, 1000], [6000, 11000]]) } },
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
    expect((bed.material as THREE.MeshStandardMaterial).map).toBe(sharedBed)
    expect(fluidDepthAt(water, 6, 7)).toBeCloseTo(0.34)
    const shader = { ...THREE.ShaderLib.standard, uniforms: { ...THREE.ShaderLib.standard.uniforms } } as Parameters<THREE.Material['onBeforeCompile']>[0]
    water.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    const track = shader.uniforms.fluidPhases.value as THREE.Vector4[]
    expect(shader.vertexShader).toContain('vFluidPath = uv')
    animate(15.7)
    expect(track[2].x).not.toBe(0)
    expect(track[5].x).toBe(0)
    animate(3600)
    expect(track.every(phase => phase.toArray().every(value => Math.abs(value) < 1))).toBe(true)
    const noise = shader.uniforms.fluidNoise.value as THREE.Texture
    const noiseDisposed = vi.fn()
    noise.addEventListener('dispose', noiseDisposed)
    expect(sharedBed.offset.toArray()).toEqual([0, 0])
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
    expect(bedTextureDisposed).not.toHaveBeenCalled()
    expect(noiseDisposed).toHaveBeenCalledOnce()
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('reduces only fine gravel and complete blades at a distance and restores the original batches', () => {
    const tracker = new ResourceTracker()
    const view = fixtureView({ terrainAreas: [
      { id: 'lake', floorId: 'floor', kind: 'water', material: 'water-stream', visibility: 'public', priority: 1,
        elevationMm: -470, polygonMm: rect(2000, 2000, 10000, 9000),
        fluid: { liquid: 'water', mode: 'still', bank: 'soil', decorationDensity: 1 } },
    ] })
    const terrain = buildTerrain(view, mockPack(), tracker, 'blend-2d', true, undefined, 'high')
    const pebbles = terrain.group.getObjectByName('riverbed-pebbles') as THREE.InstancedMesh
    const stones = terrain.group.getObjectByName('bank-stones') as THREE.InstancedMesh
    const reeds = meshNamed(terrain.group, 'bank-reeds').geometry
    const full = pebbles.count, large = stones.count
    terrain.setFluidDetail(0)
    expect(pebbles.count).toBeLessThan(full)
    expect(pebbles.count).toBeGreaterThan(0)
    expect(stones.count).toBe(large)
    expect(reeds.drawRange.count % 9).toBe(0)
    expect(reeds.drawRange.count).toBeLessThan(reeds.getAttribute('position').count)
    terrain.setFluidDetail(1)
    expect(pebbles.count).toBe(full)
    expect(reeds.drawRange.count).toBe(Infinity)
    tracker.disposeAll()
  })

  it('fits the plateau and its slope to the layer beneath and confines the shallows to the waterline', () => {
    const land = { floorId: 'floor', kind: 'ground', material: 'ground-rock', visibility: 'public' } as const
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ terrainAreas: [
      { ...land, id: 'base', elevationMm: 0, priority: 0, polygonMm: rect(0, 0, 12000, 12000) },
      { ...land, id: 'hill', elevationMm: 400, priority: 1, polygonMm: rect(1000, 1000, 8500, 8500) },
      { ...land, id: 'crown', elevationMm: 1200, priority: 2, polygonMm: rect(3000, 3000, 6000, 6000).reverse() },
      { ...land, id: 'lake', kind: 'water', material: 'water-stream', elevationMm: -470, priority: 3, polygonMm: rect(7500, 2000, 11000, 7000),
        fluid: { liquid: 'water', mode: 'still', bank: 'soil', decorationDensity: 0 } },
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
    const water = meshNamed(group, 'water-surface'), boundsWater = new THREE.Box3().setFromObject(water)
    expect(water.material).toMatchObject({ transparent: true, depthWrite: false, vertexColors: true })
    expect(fluidDepthAt(water, boundsWater.max.x - 0.10, 4.5)).toBeLessThan(0.16)
    expect(fluidDepthAt(water, 9, 4.5)).toBeGreaterThan(0.30)
    expect(fluidDepthAt(water, boundsWater.max.x + 0.001, 4.5)).toBeUndefined()
    expect(rayHits(skirts, [boundsWater.max.x - 0.9, 4, 4.5], [0, -1, 0])).toHaveLength(0)
    tracker.disposeAll()
  })

  it('closes oblique retaining walls below their bed and uses one facing when the river bisects flat ground', () => {
    const terrainAreas: WorldViewV2['terrainAreas'] = [
      { id: 'ground', floorId: 'floor', kind: 'ground', material: 'ground-gravel', visibility: 'public',
        elevationMm: 0, priority: 0, polygonMm: rect(0, 0, 12000, 12000) },
      { id: 'channel', floorId: 'floor', kind: 'water', material: 'water-stream', visibility: 'public',
        elevationMm: -300, priority: 2, polygonMm: pointsMm([[2500, 0], [4900, 0], [8700, 12000], [5100, 12000]]),
        fluid: { liquid: 'water', mode: 'river', bank: 'masonry', surfaceElevationMm: -300, depthMm: 580,
          centerlineMm: pointsMm([[3700, 0], [6900, 12000]]) } },
    ]
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(fixtureView({ terrainAreas }), mockPack(), tracker)
      group.updateMatrixWorld(true)
      const retaining = meshNamed(group, 'fluid-retaining-wall')
      const points = retaining.geometry.getAttribute('position')
      expect(points.count).toBeGreaterThan(60)
      for (let i = 0; i < points.count; i += 6) {
        expect(points.getY(i)).toBeLessThanOrEqual(-0.88)
        expect(points.getY(i + 5)).toBeGreaterThan(-0.05)
      }
      const z = 6.17, x = 4.9 + 3.8 * z / 12
      const rayOrigin: [number, number, number] = [x - 0.25, -0.48, z]
      expect(rayHits([retaining], rayOrigin, [1, 0, 0])[0].point.x).toBeCloseTo(x, 5)
      const skirts = meshes(group, mesh => mesh.name === 'ground-skirt')
      expect(rayHits(skirts, rayOrigin, [1, 0, 0]).every(hit => hit.point.x > x + 0.1)).toBe(true)
      expect(rayHits([retaining], [3.7, -0.48, -0.2], [0, 0, 1])[0]?.point.z ?? Infinity).toBeGreaterThan(0.5)
    } finally { tracker.disposeAll() }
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

  it('keeps the interior display margin and deck offset with a slimmer plinth', () => {
    const tracker = new ResourceTracker()
    const { group } = buildTerrain(fixtureView({ rooms: [room] }), mockPack(), tracker)
    const board = group.getObjectByName('diorama-plinth')!
    const plinth = new THREE.Box3().setFromObject(board)
    expect(plinth.getSize(new THREE.Vector3()).toArray()).toEqual([expect.closeTo(13.2), expect.closeTo(0.40), expect.closeTo(13.2)])
    expect(plinth.max.y).toBeCloseTo(-0.004, 6)
    expect(new THREE.Box3().setFromObject(meshNamed(board, 'plinth-body')).getSize(new THREE.Vector3()).y).toBeCloseTo(0.30)
    expect((meshNamed(board, 'plinth-upper-edge').material as THREE.MeshStandardMaterial).color.getHexString()).toBe('8f806e')
    expect((meshNamed(board, 'plinth-walnut-trim').material as THREE.MeshStandardMaterial).color.getHexString()).toBe('6a5646')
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
  const browser = Object.assign(new EventTarget(), { devicePixelRatio: 3, requestAnimationFrame: (callback: FrameRequestCallback) => { frame = callback; return 1 },
    cancelAnimationFrame: vi.fn(), setTimeout, clearTimeout })
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const canvas = Object.assign(new EventTarget(), { ownerDocument, style: { touchAction: '' }, clientWidth: 800, clientHeight: 600, width: 800, height: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), remove: vi.fn(),
    toDataURL: vi.fn(() => 'data:image/png;base64,'),
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  let pixelRatio = 1
  let renderTarget: THREE.WebGLRenderTarget | null = null
  const renderer = {
    capabilities: { maxTextureSize: 4096, getMaxAnisotropy: () => 1 },
    setDrawingBufferSize: vi.fn((width: number, height: number, ratio: number) => {
      pixelRatio = ratio
      canvas.width = width * ratio
      canvas.height = height * ratio
    }),
    domElement: canvas, shadowMap: {}, renderLists: { dispose: vi.fn() },
    toneMapping: THREE.NoToneMapping, toneMappingExposure: 1, outputColorSpace: THREE.SRGBColorSpace,
    info: { render: { frame: 0, triangles: 0, calls: 0 }, memory: { geometries: 0, textures: 0 } },
    getPixelRatio: () => pixelRatio, setPixelRatio: (ratio: number) => { pixelRatio = ratio }, setSize: vi.fn(),
    extensions: { has: vi.fn((_extension: string) => false) },
    getContext: () => ({ getInternalformatParameter: () => Int32Array.of(4), fenceSync: () => null, flush: vi.fn() }),
    initTexture: vi.fn(),
    compile: vi.fn((scene: THREE.Scene) => scene.children.filter(o => !(o instanceof THREE.Light)).length),
    getViewport: (v: THREE.Vector4) => v.set(0, 0, 800, 600), setViewport: vi.fn(), clear: vi.fn(),
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    getRenderTarget: () => renderTarget, setRenderTarget: vi.fn((target: THREE.WebGLRenderTarget | null) => { renderTarget = target }),
    render: vi.fn((scene: THREE.Scene, camera: THREE.Camera) => { scene.updateMatrixWorld(); camera.updateMatrixWorld() }),
    dispose: vi.fn(), forceContextLoss: vi.fn(),
  }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  return { engine: new SceneweaveThreeEngine(container, options), renderer, container, canvas, frame: (time: number) => frame(time) }
}

it('expires an unused renderer after an interrupted open and reuses a live one only once', () => {
  const { engine, renderer, container } = createTestEngine({ interactive: true })
  engine.dispose()
  vi.stubGlobal('document', container.ownerDocument)
  vi.useFakeTimers()
  const factory = vi.mocked(THREE.WebGLRenderer)
  factory.mockClear()
  renderer.dispose.mockClear()
  renderer.forceContextLoss.mockClear()
  Object.assign(renderer, { getContext: () => ({ isContextLost: () => false }) })
  try {
    prewarmViewportRenderer()
    prewarmViewportRenderer()
    expect(factory).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(5000)
    expect(renderer.dispose).toHaveBeenCalledOnce()
    expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
    prewarmViewportRenderer()
    const active = new SceneweaveThreeEngine(container, { interactive: true })
    try {
      vi.advanceTimersByTime(5000)
      expect(factory).toHaveBeenCalledTimes(2)
      expect(renderer.dispose).toHaveBeenCalledOnce()
      expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
    } finally { active.dispose() }
  } finally {
    vi.advanceTimersByTime(5000)
    vi.useRealTimers()
  }
})

it('renders the same filtered scene through both projections and captures at exact pixel size', () => {
  const { engine, renderer, canvas } = createTestEngine({ interactive: true })
  const perspective = engine.getViewportCamera()
  const before = perspective.position.clone()
  try {
    engine.setProjectionMode('ortho-topdown')
    engine.syncOrthoViewport({ centerMm: { x: 850, y: 1700 }, zoomPxPerM: 40, widthPx: 513, heightPx: 307 })
    expect(engine.capturePng({ widthPx: 513, heightPx: 307 })).toMatch(/^data:image\/png/)
    const orthoRender = renderer.render.mock.lastCall!
    expect(orthoRender[1]).toBeInstanceOf(THREE.OrthographicCamera)
    const center = new THREE.Vector3(.85, 0, 1.7).project(orthoRender[1])
    expect(Math.hypot(center.x, center.y)).toBeLessThan(1e-10)
    expect([canvas.width, canvas.height, renderer.getPixelRatio()]).toEqual([513, 307, 1])
    engine.setProjectionMode('perspective')
    engine.capturePng()
    expect(renderer.render.mock.lastCall).toEqual([orthoRender[0], perspective])
    expect(perspective.position).toEqual(before)
  } finally { engine.dispose() }
})

it('keeps unsupported entity outlines in interactive GM frames only', () => {
  const { engine, renderer, frame } = createTestEngine({ interactive: true })
  const pack = mockPack()
  engine.loadView(fixtureView({ props: [{ ...testProp, visibility: 'gm' }] }), pack)
  try {
    engine.setEditorGuides(false)
    engine.setSupportWarnings([testProp.id])
    engine.setProjectionMode('ortho-topdown')
    frame(16.7)
    const scene = renderer.render.mock.lastCall![0]
    const warnings = scene.getObjectByName('gm-support-warnings')!
    expect(warnings.visible).toBe(true)
    expect(warnings.children.filter(child => child.visible)).toHaveLength(1)
    renderer.render.mockImplementationOnce(() => { expect(warnings.visible).toBe(false) })
    engine.capturePng()
    frame(33.4)
    expect(warnings.visible).toBe(true)
    engine.loadView(fixtureView({ audience: 'player', privacyMasks: [{
      id: 'hidden', floorId: 'floor', outerMm: rect(1000, 1000, 4000, 4000), holesMm: [],
    }] }), pack)
    frame(50.1)
    const cover = scene.getObjectByName('privacy-mask-top') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
    expect(cover.material).toMatchObject({ opacity: 1, transparent: false, depthWrite: true })
    expect(warnings.visible).toBe(false)
  } finally { engine.dispose() }
})

it('uses one linear-alpha glazing texture while retaining the live night-light controls', () => {
  const tracker = new ResourceTracker()
  const base = new THREE.MeshStandardMaterial({ emissive: '#ffbb88', emissiveIntensity: .4 })
  try {
    const material = windowGlazing(tracker, base, 'hearth')
    const map = material.map as THREE.DataTexture
    const original = map.userData.glazingEmissiveSrgb as Uint8Array
    const pixels = map.image.data!
    expect(material.emissiveMap).toBe(map)
    expect(tracker.getStats().textures).toBe(1)
    expect(map.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(pixels[0]).toBeGreaterThan(0)
    for (const i of [0, 350, 2067, 4095]) {
      const linear = new THREE.Color().setScalar(original[i] / 255).convertSRGBToLinear().r
      expect(pixels[i * 4 + 3]).toBe(Math.round(linear * 255))
    }
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    expect(shader.fragmentShader).toContain('sampledDiffuseColor.a = 1.0')
    expect(shader.fragmentShader).toContain('totalEmissiveRadiance *= swWindowEmission')
    expect(shader.fragmentShader).not.toContain('#include <emissivemap_fragment>')
    base.emissiveIntensity = 1.2
    expect(material.emissiveIntensity).toBe(1.2)
  } finally {
    base.dispose()
    tracker.disposeAll()
  }
})

it('keeps the grass footprint shader stable and allocates its texture only on a valid stamp', () => {
  const tracker = new ResourceTracker(), view = fixtureView()
  const nature = createNaturalSurface()
  view.floor.nature = nature
  const grass = new NaturalGrassRendering(view, nature, terrainModule.createNaturalField(view),
    { minX: 0, minZ: 0, maxX: 12, maxZ: 12 }, [0, 1], () => 0, 'high', tracker)
  try {
    const material = grass.material
    const version = material.version, key = material.customProgramCacheKey()
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    expect(shader.uniforms.grassFootprints.value).toBeNull()
    expect(shader.uniforms.grassBend.value.x).toBe(0)
    expect(shader.vertexShader).toContain('if (grassBend.x > 0.0)')
    grass.stamp(4, 3, 4, 1)
    expect(tracker.getStats().textures).toBe(0)
    grass.stamp(4, 0, 4, 2, .3)
    expect(tracker.getStats().textures).toBe(1)
    expect(shader.uniforms.grassFootprints.value).toBeInstanceOf(THREE.DataTexture)
    expect(grass.pressureAt(4, 4, 2)).toBeGreaterThan(0)
    grass.stamp(4.3, 0, 4.2, 3, .3)
    expect(tracker.getStats().textures).toBe(1)
    expect(material.version).toBe(version)
    expect(material.customProgramCacheKey()).toBe(key)
  } finally { tracker.disposeAll() }
})

it('reuses shader-driven ecology shadows until motion reaches half a texel at the bounded cadence', () => {
  const cadence = new SunShadowCadence(), sun = new THREE.DirectionalLight()
  const wind = { windStrength: .7, windDirX: 1, windDirZ: 0, maxSwayMm: 100 }
  const scene = new THREE.Scene().add(sun), camera = new THREE.Camera()
  const frame = { scene, camera, revision: 1, dynamic: true, ecologyWind: wind }
  sun.castShadow = true
  sun.shadow.mapSize.set(100, 100)
  const step = (seconds: number, revision = 1) => {
    let redrawn = false
    cadence.render(sun, seconds, 1, revision, () => {
      redrawn = sun.shadow.autoUpdate
      sun.shadow.map ??= new THREE.WebGLRenderTarget(100, 100)
    }, frame)
    return redrawn
  }
  try {
    expect(step(0)).toBe(true)
    expect(step(.017)).toBe(false)
    expect(step(.18)).toBe(false)
    expect(step(.32)).toBe(true)
    expect(step(.337)).toBe(false)
    wind.windStrength = 0
    expect(step(.34, 2)).toBe(true)
    expect(step(10, 2)).toBe(false)
    expect(step(30, 2)).toBe(false)
  } finally { sun.shadow.dispose() }
})

describe('SceneweaveThreeEngine theme packs and weathering', () => {
  function themedPack(id: string, color: string) {
    const surface: MaterialTriple<THREE.Texture> = { color, roughness: 0.8, metalness: 0, repeatMeters: [2, 2] }
    return mockPack({
      id,
      getSurfaceMaterial: vi.fn(() => surface),
      getRoofMaterial: vi.fn(() => surface),
      getWallMaterials: vi.fn(() => ({ exterior: surface, interior: surface, cap: surface, trimColor: color })),
      buildProp: vi.fn(() => {
        const object = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.2, 0.65), new THREE.MeshStandardMaterial({ color }))
        object.name = id + '-prop'
        return { object, castShadow: true, receiveShadow: true }
      }),
    })
  }

  function propById(root: THREE.Object3D, id: string): THREE.Object3D {
    let found: THREE.Object3D | undefined
    root.traverse(node => { if (!found && node.userData?.entity?.kind === 'prop' && node.userData.entity.id === id) found = node })
    return found!
  }

  function mixedFixture() {
    const fantasy = themedPack('fantasy', '#958066')
    const cyberpunk = themedPack('cyberpunk', '#23ddee')
    const packs = new Map([[fantasy.id, fantasy], [cyberpunk.id, cyberpunk]])
    const view = fixtureView({
      packId: fantasy.id, props: [{ ...testProp, glow: undefined }], rooms: [room], walls: [frontWall], buildings: [building],
      terrainAreas: [{ id: 'grass', floorId: 'floor', kind: 'ground', polygonMm: rect(8000, 1000, 11000, 4000),
        elevationMm: 0, priority: 1, material: 'ground-grass', visibility: 'public' }],
      paths: [{ id: 'road', floorId: 'floor', kind: 'road', centerlineMm: pointsMm([[8000, 6000], [10000, 9000]]),
        widthMm: 900, elevationMm: 0, material: 'path-gravel', visibility: 'public' }],
    })
    return { fantasy, cyberpunk, packs, view }
  }

  it('resolves fantasy and cyberpunk props, surfaces and neighboring floors across render settings', async () => {
    const { engine, renderer } = createTestEngine()
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { fantasy, cyberpunk, packs, view } = mixedFixture()
    const mixed: WorldViewV2 = { ...view,
      props: [...view.props, { ...view.props[0], id: 'cyber-prop', packId: cyberpunk.id }],
      rooms: view.rooms.map(entity => ({ ...entity, packId: cyberpunk.id })),
      walls: view.walls.map(entity => ({ ...entity, packId: cyberpunk.id })),
      buildings: view.buildings.map(entity => ({ ...entity, packId: cyberpunk.id })),
      terrainAreas: view.terrainAreas.map(entity => ({ ...entity, packId: cyberpunk.id })),
      paths: view.paths.map(entity => ({ ...entity, packId: cyberpunk.id })),
    }
    const expectMixed = () => {
      const root = engine.getExportSceneRoot()!
      expect(propById(root, testProp.id).getObjectByName('fantasy-prop')).toBeDefined()
      expect(propById(root, 'cyber-prop').getObjectByName('cyberpunk-prop')).toBeDefined()
      expect((meshNamed(root, 'room-floor').material as THREE.MeshStandardMaterial).color.getHexString()).toBe('23ddee')
      expect(cyberpunk.getSurfaceMaterial).toHaveBeenCalledWith(expect.anything(), 'ground-grass')
      expect(cyberpunk.getSurfaceMaterial).toHaveBeenCalledWith(expect.anything(), 'path-gravel')
      expect(cyberpunk.getWallMaterials).toHaveBeenCalled()
      expect(cyberpunk.getRoofMaterial).toHaveBeenCalled()
    }
    try {
      engine.loadView(mixed, fantasy, { packs, visualRevision: 2 })
      expectMixed()
      engine.setQuality('high')
      engine.setSurfaceTextureMode('pure-3d')
      expectMixed()
      await engine.prepareSettings('balanced', 'blend-2d', new AbortController().signal)
      expectMixed()
      const lower = fixtureView({ packId: fantasy.id, floor: { ...view.floor, id: 'lower', index: -1, elevationMm: -3000 },
        rooms: [{ ...room, floorId: 'lower', packId: cyberpunk.id }],
        props: [{ ...view.props[0], floorId: 'lower', packId: cyberpunk.id }] })
      engine.setMultiFloorContext([{ view: lower, relative: 'below' }])
      const context = renderer.render.mock.lastCall![0].getObjectByName('stacked-floor-below')!
      expect(context.getObjectByName('cyberpunk-prop')).toBeDefined()
      expect((meshNamed(context, 'room-floor').material as THREE.MeshStandardMaterial).color.getHexString()).not.toBe('958066')
    } finally { engine.dispose() }
  })

  it.each(['loadView', 'setEnvironment'] as const)('rebuilds all weathered visuals through %s and preserves the camera', method => {
    const { engine, renderer } = createTestEngine({ interactive: true })
    const { fantasy, packs, view } = mixedFixture()
    try {
      engine.loadView(view, fantasy, { packs, visualRevision: 3 })
      const root = engine.getExportSceneRoot()!
      const floor = meshNamed(root, 'room-floor')
      const freed = vi.spyOn(floor.geometry, 'dispose')
      const camera = renderer.render.mock.lastCall![1]
      camera.position.set(4.25, 7.5, 13.75)
      const position = camera.position.clone()
      const environment = { ...view.environment, weathering: 'ruined' as const }
      if (method === 'loadView') engine.loadView({ ...view, environment }, fantasy, { packs, visualRevision: 3 })
      else engine.setEnvironment(environment)
      const next = engine.getExportSceneRoot()!
      expect(next).not.toBe(root)
      expect(meshNamed(next, 'room-floor')).not.toBe(floor)
      expect(next.getObjectByName('prop')).not.toBe(root.getObjectByName('prop'))
      expect(freed).toHaveBeenCalledOnce()
      expect(camera.position.distanceTo(position)).toBeLessThan(0.00001)
      expect(fantasy.buildProp).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ weatheringLevel: 'ruined' }))
      engine.loadView({ ...view, environment }, fantasy, { packs: new Map(packs), visualRevision: 3 })
      expect(engine.getExportSceneRoot()).toBe(next)
    } finally { engine.dispose() }
  })

  it('keeps geometry when an equivalent Map is recreated with a different entry order', () => {
    const { engine } = createTestEngine()
    const { fantasy, packs, view } = mixedFixture()
    try {
      engine.loadView(view, fantasy, { packs, visualRevision: 5 })
      const root = engine.getExportSceneRoot()
      const options = { packs: new Map([...packs].reverse()), visualRevision: 5 }
      engine.loadView(view, fantasy, options)
      engine.loadView({ ...view, name: 'Renamed' }, fantasy, options)
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(fantasy.buildProp).toHaveBeenCalledOnce()
    } finally { engine.dispose() }
  })

  it.each(['pack instance', 'visual revision'] as const)('rebuilds an unchanged view after a changed %s', change => {
    const { engine } = createTestEngine()
    const { fantasy, packs, view } = mixedFixture()
    try {
      engine.loadView(view, fantasy, { packs, visualRevision: 1 })
      const root = engine.getExportSceneRoot()
      if (change === 'pack instance') packs.set('cyberpunk', themedPack('cyberpunk', '#ff4488'))
      engine.loadView(view, fantasy, { packs, visualRevision: change === 'visual revision' ? 2 : 1 })
      expect(engine.getExportSceneRoot()).not.toBe(root)
    } finally { engine.dispose() }
  })

  it.each(['props', 'rooms', 'walls', 'buildings', 'terrainAreas', 'paths'] as const)('rebuilds after one visible %s entity changes its packId', kind => {
    const { engine } = createTestEngine({ interactive: true })
    const { fantasy, cyberpunk, packs, view } = mixedFixture()
    try {
      engine.loadView(view, fantasy, { packs })
      const root = engine.getExportSceneRoot()
      const next = { ...view, [kind]: view[kind].map(entity => ({ ...entity, packId: cyberpunk.id })) }
      engine.loadView(next, fantasy, { packs })
      expect(engine.getExportSceneRoot()).not.toBe(root)
      if (kind === 'props') expect(engine.getExportSceneRoot()!.getObjectByName('cyberpunk-prop')).toBeDefined()
    } finally { engine.dispose() }
  })

  it('keeps mixed props on the incremental path for additions, moves and heightfield edits', () => {
    const { engine, frame } = createTestEngine({ interactive: true })
    const { fantasy, cyberpunk, packs } = mixedFixture()
    const view = fixtureView({ packId: fantasy.id, props: [{ ...testProp, glow: undefined }] })
    try {
      engine.loadView(view, fantasy, { packs, visualRevision: 4 })
      const root = engine.getExportSceneRoot()!
      const original = propById(root, testProp.id)
      const added = { ...view.props[0], id: 'second', packId: cyberpunk.id }
      const two = { ...view, props: [...view.props, added] }
      engine.loadView(two, fantasy, { packs, visualRevision: 4 })
      const cyber = propById(root, 'second')
      expect(cyber.getObjectByName('cyberpunk-prop')).toBeDefined()
      const moved = { ...two, props: [two.props[0], { ...added, positionMm: { x: 5400, y: 3600 } }] }
      engine.loadView(moved, fantasy, { packs: new Map(packs), visualRevision: 4 })
      engine.loadView(sculptedView(() => 400, moved), fantasy, { packs, visualRevision: 4 })
      for (let i = 0; i < 128 && engine.getRenderMetrics().refining; i++) frame(i * 16)
      expect(engine.getRenderMetrics().refining).toBeUndefined()
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(propById(root, testProp.id)).toBe(original)
      expect(propById(root, 'second')).toBe(cyber)
      expect(cyber.position.x).toBe(5.4)
    } finally { engine.dispose() }
  })

  it('keeps editing state across profiles, freezes simulation, and lets interaction expire in draft', () => {
    const document = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    const floorId = document.floors[0].id
    document.floors[0].nature = createNaturalSurface()
    const store = new WorldStore(document)
    const propId = store.addProp({ ...testProp, floorId, visibility: 'public', glow: undefined })!
    const water = store.addTerrainArea({ floorId, visibility: 'public', kind: 'water', material: 'water-stream',
      polygonMm: rect(7000, 8100, 11000, 11000), elevationMm: -350, priority: 2 })
    expect(water).toBeTruthy()
    const saved = JSON.stringify(store.getSnapshot())
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const selected = vi.fn()
    const { engine, frame, renderer } = createTestEngine({ interactive: true, renderProfile: { preset: 'draft' }, onSelect: selected })
    try {
      engine.loadView(view, mockPack())
      engine.selectEntity(propId)
      frame(1)
      const root = engine.getViewportRoot()!
      const node = propById(root, propId)
      const pose = engine.getCapturePose()
      const initial = engine.getRenderMetrics()
      expect(initial.effects).toMatchObject({ directForward: true, shadowBytes: 0, targetBytes: 0, rockPbrGpuBytes: 0 })
      expect(initial.grass).toBeUndefined()
      expect(initial.fluid?.elapsed).toBe(0)
      expect(selected).toHaveBeenLastCalledWith(expect.objectContaining({ id: propId }))
      selected.mockClear()
      engine.setEditingMotion(true)
      frame(17)
      expect(engine.getRenderMetrics().effects?.fast).toBe(true)
      for (let i = 2; i <= 13; i++) frame(i * 16 + 1)
      expect(engine.getRenderMetrics().effects?.fast).toBe(false)
      expect(engine.getRenderMetrics().fluid?.elapsed).toBe(0)
      for (const preset of ['balanced', 'clay', 'high', 'draft'] as const) {
        engine.setRenderProfile({ preset })
        expect(engine.getViewportRoot()).toBe(root)
        expect(propById(root, propId)).toBe(node)
        expect(engine.getCapturePose()).toEqual(pose)
        expect(engine.getRenderMetrics().effects?.performance?.installations).toBe(initial.effects?.performance?.installations)
      }
      engine.setRenderProfile({ preset: 'draft', overrides: { motion: 'full', detail: { resolutionCap: .75 } } })
      frame(255)
      expect(engine.getRenderMetrics().fluid!.elapsed).toBeGreaterThan(0)
      const before = engine.getRenderProfile()
      engine.setClayInspectionMode(true)
      engine.setRenderProfile({ preset: 'clay', overrides: { shadows: 'off' } })
      expect(renderer.shadowMap).toMatchObject({ enabled: false })
      engine.setClayInspectionMode(false)
      expect(engine.getRenderProfile()).toEqual(before)
      expect(selected).not.toHaveBeenCalled()
      engine.selectEntity(propId)
      expect(selected).not.toHaveBeenCalled()
      expect(JSON.stringify(store.getSnapshot())).toBe(saved)
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot().terrainAreas.some(a => a.id === water)).toBe(false)
      expect(store.getSnapshot().props.some(p => p.id === propId)).toBe(true)
    } finally { engine.dispose() }
  })

  it('uses lower resolution only for the duration of the drag and always captures a full-size frame', () => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true, quality: 'high' })
    try {
      engine.loadView(fixtureView(), mockPack())
      expect(renderer.getPixelRatio()).toBe(2)
      engine.setEditingMotion(true)
      frame(10)
      expect(renderer.getPixelRatio()).toBeLessThan(1)
      expect(engine.getRenderMetrics().effects?.fast).toBe(true)
      engine.capturePng()
      expect(renderer.getPixelRatio()).toBe(2)
      expect(engine.getRenderMetrics().effects?.fast).toBe(false)
      engine.setEditingMotion(false)
      frame(26)
      expect(renderer.getPixelRatio()).toBe(2)
      engine.setEditingMotion(true)
      for (let i = 0; i < 12; i++) frame(43 + i * 17)
      expect(engine.getRenderMetrics().effects?.fast).toBe(false)
      expect(engine.getQuality()).toBe('high')
    } finally { engine.dispose() }
  })

  it('enables the local light path only when an effective visible pack calls for it, including a secondary theme', () => {
    const { engine, frame } = createTestEngine({ interactive: true, quality: 'high' })
    const main = mockPack()
    const extra = mockPack({ id: 'accent', renderRecipe: { light: { warmTint: '#ffd28e', halo: .6 } } })
    const packs = new Map([[main.id, main], [extra.id, extra]])
    const empty = fixtureView()
    try {
      engine.loadView(empty, main, { packs })
      const native = () => engine.getViewportRoot()!.parent!.getObjectsByProperty('isPointLight', true)
      expect(native()).toHaveLength(24)
      engine.loadView({ ...empty, props: [{ ...testProp, packId: extra.id, positionMm: { x: 4300, y: 5000 } }] }, main, { packs })
      frame(16)
      expect(native()).toHaveLength(0)
      expect(engine.getStats().activeLights).toBe(1)
      engine.loadView(empty, main, { packs })
      frame(32)
      expect(native()).toHaveLength(24)
      expect(engine.getStats().activeLights).toBe(0)
    } finally { engine.dispose() }
  })

  it.each([true, false])('checks an offset bulb against player cover after the prop transform, with local lights %s', local => {
    const { engine } = createTestEngine({ quality: 'high', interactive: true })
    const pack = mockPack({
      renderRecipe: local ? { light: { warmTint: '#ffd28e', halo: .6 } } : undefined,
      buildProp: () => ({ object: new THREE.Group(),
        lights: [{ x: 1, y: .4, z: 0, color: '#ff6633', intensity: 2, distance: 6 }] }),
    })
    const view = fixtureView({ audience: 'player', props: [
      { ...testProp, positionMm: { x: 5000, y: 4600 }, rotationDeg: 0, glow: undefined },
    ] })
    try {
      engine.loadView(view, pack)
      expect(engine.getStats().activeLights).toBe(1)
      const scene = engine.getViewportRoot()!.parent!
      expect(scene.getObjectsByProperty('isPointLight', true)).toHaveLength(local ? 0 : 24)
      const mask = { id: 'cover', floorId: 'floor', outerMm: rect(5800, 4200, 6300, 5200), holesMm: [] }
      engine.loadView({ ...view, privacyMasks: [mask] }, pack)
      expect(engine.getStats().activeLights).toBe(0)
      expect(engine.getRenderMetrics().effects?.activeLocalLights).toBe(0)
      engine.loadView(view, pack)
      expect(engine.getStats().activeLights).toBe(1)
    } finally { engine.dispose() }
  })

  it('keeps the same mounted prop tree when an editable terrain stamp is created or undone', () => {
    const { engine, frame } = createTestEngine({ interactive: true })
    const pack = mockPack()
    const view = fixtureView({ props: [testProp] })
    const raised = sculptedView((x, z) => x === 6 && z === 6 ? 400 : 0, view)
    raised.floor.terrainLandforms = [{ id: 'mound', kind: 'hill', heightMm: 400, radiusMm: 1000,
      contribution: raised.floor.heightfield!, centerMm: { x: 3000, y: 3000 }, hardness: .6, falloff: 'smooth' }]
    try {
      engine.loadView(view, pack)
      const initial = engine.getViewportRoot()!
      const prop = propById(initial, testProp.id)
      for (const state of [raised, view]) {
        engine.loadView(state, pack)
        for (let i = 0; i < 128 && engine.getRenderMetrics().refining; i++) frame(i * 16)
        expect(engine.getViewportRoot()).toBe(initial)
        expect(propById(initial, testProp.id)).toBe(prop)
      }
    } finally { engine.dispose() }
  })

  it('discards an older prepared viewport and releases its meshes while preserving shared pack textures', async () => {
    const { engine } = createTestEngine()
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const texture = new THREE.Texture()
    const freedTexture = vi.spyOn(texture, 'dispose')
    const built: { object: THREE.Mesh; disposed: ReturnType<typeof vi.fn> }[] = []
    const pack = mockPack({ buildProp: () => {
      const object = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: texture }))
      const disposed = vi.fn()
      object.geometry.addEventListener('dispose', disposed)
      built.push({ object, disposed })
      return { object, castShadow: true, receiveShadow: true }
    } })
    const view = fixtureView({ props: [{ ...testProp, glow: undefined }] })
    try {
      engine.loadView(view, pack)
      const pending = engine.prepareViewport({ ...view, environment: { ...view.environment, weathering: 'clean' } }, pack, 'overview',
        undefined, undefined, { visualRevision: 1 })
      engine.loadView({ ...view, environment: { ...view.environment, weathering: 'ruined' } }, pack, { visualRevision: 2 })
      const live = engine.getExportSceneRoot()
      await pending
      expect(engine.getExportSceneRoot()).toBe(live)
      for (const entry of built) expect(entry.disposed).toHaveBeenCalledTimes(live!.getObjectById(entry.object.id) ? 0 : 1)
      expect(freedTexture).not.toHaveBeenCalled()
    } finally { engine.dispose() }
    expect(freedTexture).not.toHaveBeenCalled()
    texture.dispose()
  })
})

describe('spatial viewport transactions', () => {
  const pocket = { x: 5000, y: 5000, elevationMm: -3000 }
  const outside = { ...pocket, elevationMm: 1000 }
  function fixture() {
    const store = new WorldStore(createBlankWorld({ widthMm: 18000, heightMm: 14000 }))
    const shell = store.addEnclosure({ floorId: 'ground', visibility: 'gm', frame: 'minimal', sealMedium: true,
      shape: { kind: 'dome', radiusMm: 1900, heightMm: 3000 }, baseElevationMm: 0,
      rotationDeg: 0, centerMm: { x: 5000, y: 5000 } })!
    const pack = mockPack()
    const { engine, frame } = createTestEngine({ interactive: true, automaticQuality: true })
    function load(audience: 'gm' | 'player' = 'gm') {
      const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), audience))
      engine.loadView(scene.floors[0], pack, { spatial: { scene, composition: 'world' } }, 'edit')
    }
    const dig = () => store.addExcavation({ visibility: 'gm', floorId: 'ground', terrainFloorId: 'ground',
      bottomElevationMm: -6000, clearHeightMm: 4200, polygonMm: rect(3000, 3000, 7000, 7000) })!
    load()
    return { engine, frame, load, store, shell, dig }
  }

  it('updates resident ecology wind uniforms and rebuilds sibling projections deterministically through undo and redo', () => {
    const document = createBlankWorld({ widthMm: 63000, heightMm: 30000 })
    const lower = document.floors[0]
    lower.terrainDomain = 'patches'
    lower.elevationMm = 22000
    const upper = { ...lower, id: 'upper-island', name: 'Upper', index: 1, elevationMm: 27400 }
    document.floors.push(upper)
    document.relations = { enabled: false, spatialVersion: 2 }
    document.terrainAreas = [lower, upper].map((floor, i) => ({ ...document.terrainAreas[0], id: `island-${i}`,
      floorId: floor.id, polygonMm: rect(5000 + i * 30000, 5000, 23000 + i * 30000, 23000),
      elevationMm: floor.elevationMm, groundSupport: { mode: 'floating', seed: 19, rootDensity: .74 } }))
    const store = new WorldStore(document), pack = mockPack()
    const { engine, frame } = createTestEngine({ interactive: true, quality: 'high' })
    const mount = vi.spyOn(edgeFoliage, 'mountEdgeEcologySteps')
    let now = 0
    const load = () => {
      const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
      mount.mockClear()
      engine.loadView(scene.floors[0], pack, { spatial: { scene, composition: 'world' } }, 'edit')
      engine.getExportSceneRoot()
      // getExportSceneRoot flushes the projection, but the published resource
      // count still belongs to the last rendered frame until the next draw.
      for (let i = 0; i < 120; i++) {
        frame(now += 16)
        if (!engine.getRenderMetrics().effects?.pendingResources) break
      }
      expect(mount).toHaveBeenCalledTimes(2)
      return mount.mock.calls.map(([, plan]) => plan.runoffs)
    }
    try {
      const baseline = load()
      expect(baseline.every(runoffs => runoffs.length > 0)).toBe(true)
      const uniforms = mount.mock.calls.map(([, , , tracker, , options]) =>
        edgeEcologyUniforms(options?.frameTracker ?? tracker).swEcologyWind.value)
      const meshes = engine.getViewportRoot()!.parent!.getObjectsByProperty('name', 'edge-ecology').map(g => g.children[0] as THREE.Mesh)
      expect(meshes).toHaveLength(2)
      const windAttributes = meshes.map(mesh => mesh.geometry.getAttribute('aEcoWind')) as THREE.BufferAttribute[]
      const versions = windAttributes.map(attribute => attribute.version)
      frame(now += 16)
      frame(now += 116)
      expect(uniforms[0]).not.toBe(uniforms[1])
      expect(uniforms[0].toArray()).toEqual(uniforms[1].toArray())
      expect(uniforms[0].x).toBeGreaterThan(0)
      expect(uniforms[0].w).toBeGreaterThan(0)
      expect(windAttributes.map(attribute => attribute.version)).toEqual(versions)

      const before = engine.getViewportRoot()
      const contact = baseline[1][0]
      expect(store.addProp({ ...testProp, floorId: upper.id, positionMm: contact.centerMm,
        elevationMm: upper.elevationMm, visibility: 'public', glow: undefined })).toBeTruthy()
      const edited = load()
      expect(engine.getViewportRoot()).not.toBe(before)
      expect(store.undo()).toBe(true)
      expect(load()).toEqual(baseline)
      expect(store.redo()).toBe(true)
      expect(load()).toEqual(edited)
    } finally { engine.dispose() }
  })

  it.each(['road', 'building', 'wall', 'excavation', 'prop'] as const)('replaces sampled rocks and their query together after a %s edit', kind => {
    const doc = createBlankWorld({ widthMm: 64000, heightMm: 32000 })
    const floorId = doc.floors[0].id
    doc.floors[0].heightfield = sculptedView((_, row) => Math.min(8000, Math.max(0, (19 - row) * 1000)),
      { boundsMm: doc.floors[0].boundsMm }).floor.heightfield
    const store = new WorldStore(doc)
    const blocker = kind === 'prop' ? store.addProp({ ...testProp, floorId, category: 'crate', volumeKind: 'box', glow: undefined,
      rotationDeg: 0, positionMm: { x: 5000, y: 29000 }, elevationMm: 0, sizeMm: { width: 12000, depth: 8000, height: 8000 } }) : null
    const pack = mockPack()
    const { engine } = createTestEngine({ interactive: true })
    function load() {
      const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
      engine.loadView(scene.floors[0], pack, { spatial: { scene, composition: 'single' } }, 'edit')
      return scene
    }
    function rocks() {
      return engine.getViewportRoot()!.getObjectByName('rock-masses')!
    }
    function positions() {
      return rocks().children.flatMap(batch => Array.from((batch as THREE.InstancedMesh).instanceMatrix.array))
    }
    try {
      const scene = load()
      const original = rocks(), query = engine.getSpatialQuery()!, initial = positions()
      const [rock] = terrainModule.compileRockMassPlan(scene.floors[0], scene).instances
        .filter(rock => rock.hostKind === 'heightfield' && rock.role === 'structural' &&
          rock.positionMm.x > 8000 && rock.positionMm.x < 56000)
        .sort((a, b) => b.proxyMm.maxElevationMm - a.proxyMm.maxElevationMm)
      const { minX, maxX, minY, maxY, maxElevationMm } = rock.proxyMm
      const probe = { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2), elevationMm: maxElevationMm - 100 }
      const hitsRock = () => engine.getSpatialQuery()!.solidIntervalsAt(probe).some(span => span.entityId === rock.id)
      expect(hitsRock()).toBe(true)
      const { x, y } = probe, elevationMm = rock.positionMm.elevationMm - 1000
      const startMm = { x: x - 6000, y }, endMm = { x: x + 6000, y }
      const polygonMm = rect(startMm.x, y - 4000, endMm.x, y + 4000)
      const edit = {
        prop: () => store.updateProp(blocker!, { positionMm: { x, y } }),
        road: () => store.addPath({ floorId, kind: 'road', centerlineMm: [startMm, endMm],
          widthMm: 8000, elevationMm, material: 'path-cobble', visibility: 'public' }),
        building: () => store.addRoom({ floorId, polygonMm, elevationMm, visibility: 'public' }),
        wall: () => store.addWall({ floorId, startMm, endMm, heightMm: 5000 }),
        excavation: () => store.addExcavation({ floorId, terrainFloorId: floorId, polygonMm, bottomElevationMm: elevationMm - 3000,
          clearHeightMm: 6500, visibility: 'public' }),
      }
      expect(edit[kind]()).toBeTruthy()
      load()
      expect(rocks()).toBe(original)
      expect(engine.getSpatialQuery()).toBe(query)
      engine.capturePng()
      expect(rocks()).not.toBe(original)
      expect(positions()).not.toEqual(initial)
      expect(hitsRock()).toBe(false)

      expect(store.undo()).toBe(true)
      load()
      engine.capturePng()
      expect(positions()).toEqual(initial)
      expect(hitsRock()).toBe(true)
    } finally { engine.dispose() }
  })

  it('keeps the old query until the last edit is published and reuses untouched terrain for a seal', () => {
    const { engine, load, store, frame, shell } = fixture()
    try {
      const original = engine.getSpatialQuery()!
      const terrain = engine.getExportSceneRoot()!.getObjectByName('terrain')
      expect(terrain).toBeDefined()
      expect(original.mediumAt(outside)).toBe('sealed-air')
      expect(store.updateEnclosure(shell, { centerMm: { x: 9000, y: 5000 } })).toBe(true)
      load()
      expect(engine.getSpatialQuery()).toBe(original)
      expect(store.undo()).toBe(true)
      load()
      frame(17)
      expect(engine.getSpatialQuery()!.mediumAt(outside)).toBe('sealed-air')
      expect(store.redo()).toBe(true)
      load()
      frame(34)
      expect(engine.getSpatialQuery()!.mediumAt(outside)).toBe('sealed-air')
      frame(51)
      expect(engine.getSpatialQuery()!.mediumAt(outside)).toBe('air')
      expect(engine.getExportSceneRoot()!.getObjectByName('terrain')).toBe(terrain)
      expect(original.mediumAt(outside)).toBe('sealed-air')
      engine.setEnvironment({ ...store.getSnapshot().environment, globalWaterLevelMm: 2100 })
      expect(engine.getSpatialQuery()!.mediumAt(outside)).toBe('water')
    } finally { engine.dispose() }
  })

  it('stages plan edits across a warm resume and never carries a pending GM cut into the player view', () => {
    const { engine, load, store, frame, dig } = fixture()
    try {
      const before = engine.getSpatialQuery()!
      const oldFrame = engine.getRenderMetrics().frame
      engine.setPaused(true)
      const cut = dig()
      load()
      expect(engine.getSpatialQuery()).toBe(before)
      expect(engine.getRenderMetrics()).toMatchObject({ frame: oldFrame, refining: true })
      engine.setPaused(false)
      for (let i = 1; i <= 80 && engine.getRenderMetrics().refining; i++) frame(i * 17)
      expect(engine.getSpatialQuery()?.mediumAt(pocket)).toBe('air')
      expect(engine.getRenderMetrics().frame).toBeGreaterThan(oldFrame)
      engine.setPaused(true)
      expect(store.updateExcavation(cut, { clearHeightMm: 2200 })).toBe(true)
      load()
      expect(engine.getRenderMetrics().refining).toBe(true)
      load('player')
      expect(engine.getSpatialQuery()?.audience).toBe('player')
      expect(engine.getSpatialQuery()?.mediumAt(pocket)).toBe('solid')
      engine.setPaused(false)
      for (let i = 81; i <= 100; i++) frame(i * 17)
      expect(engine.getSpatialQuery()?.mediumAt(outside)).toBe('air')
    } finally { engine.dispose() }
  })

  it('flushes the newest excavation for capture and cancels work immediately on audience change', () => {
    const { engine, load, store, frame, dig } = fixture()
    try {
      const cut = dig()
      expect(cut).toBeTruthy()
      load()
      expect(engine.getRenderMetrics().refining).toBe(true)
      expect(engine.getSpatialQuery()!.mediumAt(pocket)).toBe('solid')
      engine.capturePng()
      expect(engine.getSpatialQuery()!.mediumAt(pocket)).toBe('air')
      expect(store.updateExcavation(cut, { bottomElevationMm: -5200 })).toBe(true)
      load()
      frame(16)
      load('player')
      expect(engine.getSpatialQuery()?.audience).toBe('player')
      for (let i = 2; i < 30; i++) frame(i * 17)
      expect(engine.getSpatialQuery()!.mediumAt(pocket)).toBe('solid')
      expect(engine.getSpatialQuery()!.mediumAt(outside)).toBe('air')
      expect(engine.getExportSceneRoot()!.getObjectByName('enclosures')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('activates resident world floors, transfers one mask and never reuses an earlier audience', () => {
    const { engine } = createTestEngine({ interactive: true })
    const store = new WorldStore(createBlankWorld())
    const pack = mockPack()
    const upper = store.addFloor({ name: 'Upper', elevationMm: 6000 })!
    store.addPrivacyMask({ floorId: upper, polygonMm: [{ x: 500, y: 500 }, { x: 2200, y: 500 },
      { x: 2200, y: 2000 }, { x: 500, y: 2000 }], bottomElevationMm: 6000, topElevationMm: 8600 })
    const project = (audience: 'player' | 'gm') => prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), audience))
    let scene = project('gm')
    const load = (i: number) => engine.loadView(scene.floors[i], pack, { spatial: { scene, composition: 'world' } }, 'edit')
    try {
      load(0)
      const base = engine.getViewportRoot()!
      const query = engine.getSpatialQuery()
      const mask = base.getObjectByName('gm-privacy-overlay')!
      expect(mask.visible).toBe(true)
      engine.setEditorGuides(false)
      for (const i of [1, 0, 1, 0]) {
        load(i)
        const root = engine.getViewportRoot()!
        expect(root === base).toBe(i === 0)
        expect(root.getObjectsByProperty('name', mask.name)).toHaveLength(1)
        expect(mask.parent).toBe(root)
        expect(mask.visible).toBe(false)
        expect(engine.getSpatialQuery()).toBe(query)
      }
      expect(engine.getRenderMetrics().effects!.performance).toMatchObject({ installations: 1, floorActivations: 4 })
      engine.setEditorGuides(true)
      engine.capturePng()
      expect(mask.visible).toBe(true)
      scene = project('player')
      load(1)
      expect(engine.getSpatialQuery()).not.toBe(query)
      expect(engine.getViewportRoot()!.getObjectByName(mask.name)).toBeUndefined()
      engine.setEditorGuides(false)
      load(0)
      expect(engine.getViewportRoot()!.getObjectByName('player-privacy-mask')?.visible).toBe(true)
      expect(engine.getRenderMetrics().effects!.performance).toMatchObject({ installations: 2, floorActivations: 5 })
    } finally { engine.dispose() }
  })

  it.each(['single', 'xray', 'world'] as const)('changes lighting in %s without remounting floors, resources or the spatial query', composition => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true, quality: 'high' })
    renderer.extensions.has.mockImplementation(name => name === 'EXT_color_buffer_float')
    const store = new WorldStore(createBlankWorld())
    store.addFloor({ name: 'Upper', elevationMm: 4900 })
    store.setEnvironment({ mood: 'bright', timeOfDay: 'noon', sky: {}, weather: 'clear' })
    const pack = mockPack({ renderRecipe: { grade: { coolAmbient: '#abcbde', warmSun: '#ffecac', ambientOcclusion: .42 } } })
    const project = () => prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
    const load = (scene: ReturnType<typeof project>) => engine.loadView(scene.floors[0], pack, { spatial: { scene, composition } }, 'edit')
    const stack = (scene: ReturnType<typeof project>) => {
      if (composition === 'xray') engine.setMultiFloorContext([{ view: scene.floors[1], relative: 'above' }])
    }
    try {
      const initial = project()
      load(initial)
      stack(initial)
      for (let i = 1; i <= 12; ++i) frame(16 * i)
      const root = engine.getViewportRoot()!
      const scene = root.parent!
      const query = engine.getSpatialQuery()
      const sun = scene.getObjectByProperty('type', 'DirectionalLight') as THREE.DirectionalLight
      const hemisphere = scene.getObjectByProperty('type', 'HemisphereLight') as THREE.HemisphereLight
      const shadow = sun.shadow
      const trackers = engine['rockResourceTrackers']()
      expect(trackers.length).toBeGreaterThan(composition === 'single' ? 2 : 3)
      const resources = () => {
        const ids: string[] = []
        scene.traverse(o => {
          if (o instanceof THREE.Mesh) ids.push(o.geometry.uuid, ...[o.material].flat().map(m => m.uuid + '/' + m.customProgramCacheKey()))
        })
        return ids.sort()
      }
      const before = resources()
      expect(before.length).toBeGreaterThan(0)
      const programs = renderer.compile.mock.calls.length
      let now = 192
      for (const lookStyle of ['monumental', 'miniature', 'monumental', undefined] as const) {
        store.setEnvironment({ lookStyle })
        const next = project()
        if (lookStyle === 'monumental') {
          engine.setEnvironment(next.environment)
          engine.syncLayerView(next.floors[0])
        } else load(next)
        stack(next)
        frame(now += 16)
        const cal = A4_LOOK_CALIBRATIONS[lookStyle ?? 'miniature']
        expect(engine.getViewportRoot()).toBe(root)
        expect(engine.getSpatialQuery()).toBe(query)
        expect(sun.shadow).toBe(shadow)
        expect(sun.intensity).toBeCloseTo(cal.lighting.bright.key)
        expect(hemisphere.intensity).toBeCloseTo(cal.lighting.bright.hemi)
        expect(renderer.toneMappingExposure).toBeCloseTo(cal.lighting.bright.exposure)
        expect(engine.getRenderMetrics().effects!.performance!.installations).toBe(1)
        expect(engine['rockResourceTrackers']().every((tracker, i) => tracker === trackers[i])).toBe(true)
        for (const tracker of trackers) expect(skyVisibilityUniforms(tracker).swSkyVisStrength.value).toBe(cal.skyStrength)
        expect(resources()).toEqual(before)
        expect(renderer.compile.mock.calls).toHaveLength(programs)
      }
    } finally { engine.dispose() }
  })

  it('clears portal and AO data before a new audience receives its floor, even across an intervening animation frame', () => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true, quality: 'high' })
    renderer.extensions.has.mockImplementation(name => name === 'EXT_color_buffer_float')
    const doc = createBlankWorld()
    doc.environment.sky = {}
    doc.lights.push({ id: 'lamp', floorId: doc.floors[0].id, positionMm: { x: 5000, y: 5000 },
      elevationMm: 2000, radiusMm: 5000, intensity: 8, color: '#ffbb55', visibility: 'public' })
    const pack = mockPack({ renderRecipe: { grade: { coolAmbient: '#abcbde', warmSun: '#ffecac', ambientOcclusion: .42 } } })
    const gm = filterWorldForAudience(doc, 'gm')
    const player = filterWorldForAudience({ ...doc, lights: [] }, 'player')
    try {
      engine.loadView(gm, pack)
      frame(16)
      const pass = engine['visualPass']!
      const data = pass['uniforms'].swPortalData.value
      expect(engine.getRenderMetrics().effects).toMatchObject({ portalCount: 1, aoSamples: 18 })
      expect(data.some(x => x !== 0)).toBe(true)
      renderer.render.mockClear()
      renderer.clear.mockClear()
      engine.syncLayerView(player)
      expect(renderer.clear).toHaveBeenCalledOnce()
      expect(engine.getRenderMetrics().effects).toMatchObject({ portalCount: 0, aoSamples: 0, a4Bytes: 0 })
      expect(data.every(x => x === 0)).toBe(true)
      expect(pass.ao.bytes).toBe(0)
      frame(32)
      expect(renderer.render).not.toHaveBeenCalled()
      engine.loadView(player, pack)
      frame(48)
      expect(engine.getRenderMetrics().effects?.portalCount).toBe(0)
      engine.loadView(gm, pack)
      frame(64)
      expect(engine.getRenderMetrics().effects).toMatchObject({ portalCount: 1, aoSamples: 18 })
    } finally { engine.dispose() }
  })

  it('switches x-ray without replacing the active layer, unlike the complete opaque composition', () => {
    const { engine } = createTestEngine({ interactive: true })
    const store = new WorldStore(createBlankWorld())
    const pack = mockPack()
    store.addFloor({ name: 'Another', elevationMm: 6000 })
    const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
    const load = (composition: 'single' | 'xray' | 'world') => engine.loadView(scene.floors[0], pack, { spatial: { scene, composition } }, 'edit')
    try {
      load('single')
      const initial = engine.getViewportRoot()
      const query = engine.getSpatialQuery()
      for (const mode of ['xray', 'single'] as const) {
        load(mode)
        engine.setMultiFloorContext(mode === 'single' ? [] : [{ view: scene.floors[1], relative: 'above' }])
        expect(engine.getViewportRoot()).toBe(initial)
        expect(engine.getSpatialQuery()).toBe(query)
        expect(engine.getRenderMetrics().effects!.composition).toBe(mode)
      }
      load('world')
      expect(engine.getSpatialQuery()).not.toBe(query)
      expect(engine.getRenderMetrics().worldFloors).toBe(2)
    } finally { engine.dispose() }
  })

  it('never changes the authored projection under sustained pressure and restores manual detail', () => {
    const { engine, frame } = fixture()
    try {
      const original = engine.getSpatialQuery()
      for (let i = 1; i < 102; i++) frame(i * 34)
      const stats = () => engine.getRenderMetrics().effects!.performance!
      expect(stats().level).toBeGreaterThan(0)
      engine.setAutomaticQuality(false)
      expect(stats()).toMatchObject({ automatic: false, level: 0, detailScale: 1 })
      expect(engine.getSpatialQuery()).toBe(original)
    } finally { engine.dispose() }
  })

  it('restores the original fog and framebuffer on every medium warm-up yield, including cancellation', () => {
    const { engine, renderer } = createTestEngine({ interactive: true })
    const scene = new THREE.Scene()
    const fog = scene.fog = new THREE.Fog('#abcdef', 1, 20)
    const sample = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    scene.add(sample)
    const calls: THREE.Scene['fog'][] = []
    renderer.render.mockImplementation(s => { calls.push(s.fog) })
    try {
      for (const stop of [true, false]) {
        const warm = warmViewport(renderer as unknown as THREE.WebGLRenderer, scene, new THREE.PerspectiveCamera(), true, { spatial: true })
        while (!warm.next().done) {
          expect(renderer.getRenderTarget()).toBeNull()
          expect(scene.fog).toBe(fog)
          if (stop) { warm.return(); break }
        }
        expect(scene.fog).toBe(fog)
      }
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every(v => v === null)).toBe(true)
    } finally { sample.geometry.dispose(); sample.material.dispose(); engine.dispose() }
  })
})

describe('interactive viewport edits', () => {
  it('keeps the stationary street behind a docked inspector and uses visible dimensions for picking and PNGs', () => {
    const { engine, renderer, frame, container } = createTestEngine({ interactive: true, quality: 'high' })
    renderer.extensions.has.mockImplementation(name => name === 'EXT_color_buffer_float')
    const pack = mockPack({ renderRecipe: { light: { warmTint: '#ffe0ab', halo: .6 } } })
    let now = 0
    const resize = (clientWidth: number) => {
      Object.assign(container, { clientWidth })
      engine.resize()
      expect(engine.getViewportCamera().aspect).toBe(clientWidth / 600)
    }
    try {
      engine.loadView(fixtureView(), pack)
      engine.setRoofMode('exterior')
      for (let i = 0; i < 20; i++) frame(now += 16)
      const first = engine.getRenderMetrics().effects!
      expect(first.staticReuseCount).toBeGreaterThan(0)
      renderer.setSize.mockClear()
      for (const width of [600, 800, 600]) {
        resize(width)
        frame(now += 16)
        expect(engine.getViewportCamera().aspect).toBe(width / 600)
      }
      expect(renderer.setSize).not.toHaveBeenCalled()
      expect(engine.getRenderMetrics().effects).toMatchObject({ staticCaptureCount: first.staticCaptureCount,
        staticReuseCount: first.staticReuseCount + 3 })
      engine.capturePng()
      expect(renderer.setSize).toHaveBeenCalledWith(600, 600, false)
      renderer.setSize.mockClear()
      resize(360)
      expect(renderer.setSize).not.toHaveBeenCalled()
      frame(now += 16)
      expect(renderer.setSize).toHaveBeenCalledWith(360, 600, false)
    } finally { engine.dispose() }
  })

  it('retains distant lamp illumination while live close-ups and captures still flicker', () => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true, quality: 'high' })
    renderer.extensions.has.mockImplementation(name => name === 'EXT_color_buffer_float')
    const pack = mockPack({ renderRecipe: { light: { warmTint: '#ffe0ab', halo: .6 } } })
    const lamp = { ...testProp, positionMm: { x: 6000, y: 6000 }, glow: { ...testProp.glow!, radiusMm: 500 } }
    try {
      engine.loadView(fixtureView({ props: [lamp] }), pack)
      engine.setRoofMode('exterior')
      const camera = engine.getViewportCamera()
      camera.position.set(6, 12, 20)
      const lights = engine['mounted']!.localLights!
      let now = 0
      for (let i = 0; i < 24; i++) frame(now += 16)
      expect(lights.count).toBe(1)
      expect(engine.getRenderMetrics().effects!.staticReuseCount).toBeGreaterThan(0)
      const far = lights.version
      frame(now += 16)
      expect(lights.version).toBe(far)
      engine.capturePng()
      expect(lights.version).toBeGreaterThan(far)
      camera.position.set(6, 3, 9)
      frame(now += 16)
      const near = lights.version
      frame(now += 16)
      expect(lights.version).toBeGreaterThan(near)
    } finally { engine.dispose() }
  })

  it('drops cached lighting between audiences and disallows screen sampling through a masked upper floor', () => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true, quality: 'high' })
    renderer.extensions.has.mockImplementation(name => name === 'EXT_color_buffer_float')
    const pack = mockPack({ renderRecipe: { light: { warmTint: '#ffe0ab', halo: .6 } } })
    const gm = fixtureView({ props: [{ ...testProp, glow: { ...testProp.glow!, flicker: 0 }, visibility: 'gm' }] })
    const player = fixtureView({ audience: 'player' })
    let now = 0
    const advance = () => {
      for (let i = 0; i < 24; i++) frame(now += 1000 / 60)
      return engine.getRenderMetrics().effects!
    }
    const upper = (view: WorldViewV2) => ({ ...view, floor: { ...view.floor, id: 'upper', index: 1, elevationMm: 3100 },
      privacyMasks: [{ id: 'mask', floorId: 'upper', outerMm: rect(1000, 1000, 2400, 2400), holesMm: [] }] })
    try {
      engine.loadView(gm, pack)
      engine.setRoofMode('exterior')
      const first = advance()
      expect(first.staticReuseCount).toBeGreaterThan(0)
      expect(first.activeLocalLights).toBe(1)
      const cache = engine['visualPass']!.cache
      const released = vi.spyOn(cache['background']!, 'dispose')
      engine.loadView(player, pack)
      expect(released).toHaveBeenCalledOnce()
      expect(cache.bytes).toBe(0)
      expect(advance().activeLocalLights).toBe(0)
      expect(cache.bytes).toBeGreaterThan(0)
      engine.setMultiFloorContext([{ view: upper(gm), relative: 'above' }])
      expect(engine.getRenderMetrics().stackedFloors).toBeUndefined()
      engine.setMultiFloorContext([{ view: upper(player), relative: 'above' }])
      const previous = cache.reuses
      expect(advance()).toMatchObject({ aoSamples: 0, reflectionDraws: 0, staticReuseCount: previous })
      engine.setMultiFloorContext([])
      expect(advance().staticReuseCount).toBeGreaterThan(previous)
      engine.clearViewport()
      expect(cache.bytes).toBe(0)
    } finally { engine.dispose() }
  })

  it('presents base rock immediately, waits for uploads before capture and cancels an obsolete audience', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const png = await readFile(new URL('../../../../public/assets/materials/rock/sandstone-controls.png', import.meta.url))
    const fetch = vi.fn(async (url: string, _options: RequestInit) => {
      if (!url.includes('/materials/rock/')) throw new Error('Unexpected asset request ' + url)
      if (url.endsWith('manifest.json')) return Response.json({ version: 1, materials: ROCK_PBR_DEFAULTS })
      if (url.endsWith('.png')) return new Response(new Uint8Array(png))
      return new Response(url)
    })
    vi.stubGlobal('fetch', fetch)
    const pixels = new Uint8ClampedArray(1024 ** 2 * 4)
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(public width: number, public height: number) {}
      getContext() { return { drawImage() {}, getImageData: () => ({ data: pixels }) } }
    })
    const lateBitmap = { width: 1024, height: 1024, close: vi.fn() }
    const liveBitmap = { width: 1024, height: 1024, close: vi.fn() }
    let late!: () => void, complete!: () => void, albedos = 0
    const obsolete = new Promise(resolve => { late = () => resolve(lateBitmap) })
    const live = new Promise(resolve => { complete = () => resolve(liveBitmap) })
    vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => (await blob.text()).endsWith('-albedo.webp')
      ? (++albedos === 1 ? obsolete : live)
      : { width: 1024, height: 1024, close() {} }))

    const { engine, renderer, canvas } = createTestEngine({ interactive: true })
    const pack = mockPack()
    const boundsMm = { x: 0, y: 0, width: 64000, height: 32000 }
    const steep = sculptedView((_, row) => Math.min(8000, Math.max(0, (19 - row) * 1000)), { boundsMm })
    const flat = fixtureView()
    const pbr = () => renderer.initTexture.mock.calls.map(([texture]) => texture as THREE.Texture)
      .filter(texture => /-albedo\.webp$|-normal\.webp$|-controls\.png$/.test(texture.name))
    try {
      await engine.prepareViewport(flat, pack, 'overview')
      expect(fetch).not.toHaveBeenCalled()
      const initialFrame = engine.getRenderMetrics().frame
      const gm = engine.prepareViewport(steep, pack, 'overview')
      await vi.waitFor(() => expect(albedos).toBe(1))
      expect(engine.getRenderMetrics().frame).toBeGreaterThan(initialFrame)
      expect(engine.getRenderMetrics().effects?.pendingResources).toBeGreaterThan(0)
      expect(pbr()).toEqual([])

      await engine.prepareViewport({ ...flat, audience: 'player' }, pack, 'overview')
      await gm
      expect(renderer.clear).toHaveBeenCalled()
      expect(engine.getViewportRoot()?.getObjectByName('rock-masses')).toBeUndefined()
      expect(pbr()).toEqual([])
      expect(fetch.mock.calls.filter(([url]) => url.endsWith('manifest.json'))).toHaveLength(1)

      const nextGm = engine.prepareViewport(steep, pack, 'overview')
      await vi.waitFor(() => expect(albedos).toBe(2))
      const ready = vi.fn()
      const capture = engine.awaitReadyForCapture().then(ready)
      expect(ready).not.toHaveBeenCalled()
      late()
      await vi.waitFor(() => expect(lateBitmap.close).toHaveBeenCalledOnce())
      expect(ready).not.toHaveBeenCalled()
      expect(pbr()).toEqual([])
      complete()
      await Promise.all([nextGm, capture])
      expect(ready).toHaveBeenCalledOnce()
      expect(engine.getViewportRoot()?.getObjectByName('rock-masses')).toBeDefined()
      const uploads = pbr()
      expect(uploads.map(map => map.name).sort()).toEqual(['sandstone-albedo.webp', 'sandstone-controls.png', 'sandstone-normal.webp'])
      expect(uploads.find(map => map.name.endsWith('-albedo.webp'))?.image).toBe(liveBitmap)
      expect(engine.getRenderMetrics().rockPbrGpuBytes).toBeGreaterThanOrEqual(9_786_706)
      expect(engine.capturePng()).toBe('data:image/png;base64,')

      await engine.prepareSettings('high', 'blend-2d', new AbortController().signal)
      expect(pbr()).toEqual(uploads)
      const lost = new Event('webglcontextlost', { cancelable: true })
      canvas.dispatchEvent(lost)
      expect(lost.defaultPrevented).toBe(true)
      const restored = engine.awaitReadyForCapture()
      canvas.dispatchEvent(new Event('webglcontextrestored'))
      await restored
      expect(pbr()).toHaveLength(6)
      expect(pbr().slice(3)).toEqual(expect.arrayContaining(uploads))
      expect(engine.capturePng()).toBe('data:image/png;base64,')
    } finally {
      late()
      complete()
      engine.dispose()
    }
    expect(liveBitmap.close).toHaveBeenCalledOnce()
    expect(engine.getRenderMetrics().rockPbrGpuBytes).toBe(0)
  }, 15_000)

  it('confirms a prepared opening camera without drawing the same frame twice, then redraws a changed shot', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer } = createTestEngine({ interactive: true })
    // WebGLShadowMap clears this flag after drawing the requested shadow.
    renderer.render.mockImplementation((scene, camera) => {
      scene.updateMatrixWorld()
      camera.updateMatrixWorld()
      for (const light of scene.children) if (light instanceof THREE.DirectionalLight) light.shadow.needsUpdate = false
    })
    const store = new WorldStore(createBlankWorld())
    store.addCameraViewpoint({ name: 'Survey', floorId: 'ground', composition: 'world',
      roofMode: 'exterior', verticalFovDeg: 50, visibility: 'public',
      positionMm: { x: 4000, y: 8000, elevationMm: 9000 }, targetMm: { x: 5000, y: 3000, elevationMm: 0 } })
    const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
    const pose = scene.cameraViewpoints[0]
    try {
      await engine.prepareViewport(scene.floors[0], mockPack(), 'overview', undefined, undefined,
        { spatial: { scene, composition: 'world', openingPose: pose } })
      const first = engine.getRenderMetrics().frame
      expect(first).toBeGreaterThan(0)
      expect(engine.applyViewpoint(pose)).toBe(true)
      expect(engine.getRenderMetrics().frame).toBe(first)
      expect(engine.applyViewpoint({ ...pose, verticalFovDeg: 40 })).toBe(true)
      expect(engine.getRenderMetrics().frame).toBeGreaterThan(first)
    } finally { engine.dispose() }
  })

  it('navigates on an isolated opening mesh and preserves the orbit when the full scene takes over', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer, frame } = createTestEngine({ interactive: true })
    const view = fixtureView({ props: [testProp], walls: [frontWall], rooms: [room], buildings: [building] })
    const pack = mockPack()
    const onOverview = vi.fn((_navigation: { readonly moved: boolean }) => {})
    try {
      const job = engine.prepareViewport(view, pack, 'overview', undefined, undefined, { onOverview })
      expect(onOverview).toHaveBeenCalledOnce()
      const [navigation] = onOverview.mock.calls[0]
      const early = renderer.render.mock.lastCall![0]
      const geometry = (early.children[0] as THREE.Mesh).geometry
      const release = vi.spyOn(geometry, 'dispose')
      expect(geometry.boundingBox!.isEmpty()).toBe(false)
      expect(engine.getViewportRoot()).toBeNull()
      expect(engine.getRenderMetrics().frame).toBe(0)
      expect(engine.capturePng.bind(engine)).toThrow(/still preparing/)
      const before = engine.getRenderMetrics().azimuth!
      engine.orbitHorizontal(.9)
      frame(16)
      const after = engine.getRenderMetrics().azimuth!
      expect(navigation.moved).toBe(true)
      expect(Math.abs(after - before)).toBeGreaterThan(.02)
      await engine.awaitReadyForCapture()
      await job
      expect(release).toHaveBeenCalledOnce()
      expect(renderer.render.mock.lastCall![0]).not.toBe(early)
      const root = engine.getViewportRoot()
      expect(root).not.toBeNull()
      engine.loadView(view, pack, {}, 'edit')
      expect(engine.getViewportRoot()).toBe(root)
      expect(engine.getRenderMetrics().azimuth).toBeCloseTo(after, 4)
      expect(engine.getRenderMetrics().effects?.performance?.installations).toBe(1)
      expect(engine.capturePng()).toMatch(/^data:image/)
    } finally { engine.dispose() }
  })

  it('sweeps a moved opening camera from the saved eye before showing the exact terrain', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine } = createTestEngine({ interactive: true })
    const store = new WorldStore(createBlankWorld({ widthMm: 18000, heightMm: 18000 }))
    store.addCameraViewpoint({ name: 'Survey', floorId: 'ground', composition: 'world',
      roofMode: 'exterior', verticalFovDeg: 50, visibility: 'public',
      positionMm: { x: 4000, y: 8000, elevationMm: 5000 }, targetMm: { x: 5000, y: 3000, elevationMm: 0 } })
    const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
    const pose = scene.cameraViewpoints[0]
    try {
      await engine.prepareViewport(scene.floors[0], mockPack(), 'overview', undefined, undefined, {
        spatial: { scene, composition: 'world', openingPose: pose },
        onOverview() {
          engine.moveCamera(0, 0, -2)
          expect(engine.captureViewpoint().positionMm.elevationMm).toBeLessThan(0)
        },
      })
      const eye = engine.captureViewpoint().positionMm
      expect(eye.elevationMm).toBeGreaterThanOrEqual(100)
      expect(eye.elevationMm).toBeLessThan(pose.positionMm.elevationMm)
    } finally { engine.dispose() }
  })

  it('shows only the navigation mesh before support resolution and refuses a cross-project handoff', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer } = createTestEngine({ interactive: true })
    const scene = filterSceneForAudience(createBlankWorld(), 'gm')
    const view = scene.floors[0]
    const onOverview = vi.fn()
    try {
      await expect(engine.prepareViewport(view, mockPack(), 'overview', undefined, undefined, {
        spatial: { scene, composition: 'world' }, onOverview,
        async resolveOpening() {
          expect(onOverview).toHaveBeenCalledOnce()
          expect(engine.getViewportRoot()).toBeNull()
          return { view: { ...view, sourceId: 'other' }, scene }
        },
      })).rejects.toThrow(/不能跨受众/)
      expect(renderer.clear).toHaveBeenCalledOnce()
      expect(engine.getViewportRoot()).toBeNull()
    } finally { engine.dispose() }
  })

  it('clears an interrupted opening frame synchronously and never replays it over a masked player view', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer, frame } = createTestEngine({ interactive: true })
    const pack = mockPack()
    const onOverview = vi.fn()
    const gm = fixtureView({ props: [testProp] })
    const player = fixtureView({ audience: 'player', privacyMasks: [{
      id: 'hidden', floorId: 'floor', outerMm: rect(1000, 1000, 4000, 4000), holesMm: [],
    }] })
    try {
      const first = engine.prepareViewport(gm, pack, 'overview', undefined, undefined, { onOverview })
      const mesh = renderer.render.mock.lastCall![0].children[0] as THREE.Mesh
      const release = vi.spyOn(mesh.geometry, 'dispose')
      engine.orbitHorizontal(1)
      const second = engine.prepareViewport(player, pack, 'overview', undefined, undefined, { onOverview })
      expect(renderer.clear).toHaveBeenCalledOnce()
      frame(16)
      expect(renderer.render).toHaveBeenCalledOnce()
      await Promise.all([first, second])
      expect(onOverview).toHaveBeenCalledOnce()
      expect(release).toHaveBeenCalledOnce()
      expect(engine.getRenderMetrics().propCount).toBe(0)
      expect(openingOverview([gm, player])).toBeUndefined()
      expect(openingOverview([gm, { ...gm, sourceId: 'other' }])).toBeUndefined()
      expect(openingOverview([player])).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('aborts a navigation frame before a replacement request can publish', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer } = createTestEngine({ interactive: true })
    const controller = new AbortController()
    try {
      const job = engine.prepareViewport(fixtureView(), mockPack(), 'overview', controller.signal, undefined, { onOverview: vi.fn() })
      controller.abort()
      expect(renderer.clear).toHaveBeenCalledOnce()
      await job
      expect(engine.getViewportRoot()).toBeNull()
      expect(engine.getRenderMetrics().frame).toBe(0)
    } finally { engine.dispose() }
  })

  it('cancels an in-flight GM build on clear even without a caller signal', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer } = createTestEngine({ interactive: true })
    try {
      const pending = engine.prepareViewport(fixtureView({ props: [testProp] }), mockPack(), 'overview')
      engine.clearViewport()
      await pending
      expect(engine.getViewportRoot()).toBeNull()
      expect(renderer.render).not.toHaveBeenCalled()
      expect(renderer.compile).not.toHaveBeenCalled()
      await engine.prepareViewport(fixtureView({ audience: 'player', props: [] }), mockPack(), 'overview')
      expect(engine.getViewportRoot()).not.toBeNull()
      expect(engine.getStats().activeLights).toBe(0)
    } finally { engine.dispose() }
  })

  it('restores only a matching filtered floor and detaches every audience before the next draw', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer } = createTestEngine({ interactive: true })
    const pack = mockPack(), gm = fixtureView({ props: [{ ...testProp, visibility: 'gm' }] })
    const player = fixtureView({ audience: 'player' })
    const upper = fixtureView({ floor: { ...gm.floor, id: 'upper', index: 1, elevationMm: 4000 } })
    try {
      engine.loadView(gm, pack)
      const original = engine.getViewportRoot()!, scene = original.parent!
      const hidden = original.getObjectByName('prop')!
      engine.clearViewport(player)
      expect(renderer.clear).toHaveBeenCalled()
      expect(engine.getViewportRoot()).toBeNull()
      expect(engine.getExportSceneRoot()).toBeNull()
      expect(scene.getObjectById(hidden.id)).toBeUndefined()
      await engine.prepareViewport(player, pack, 'overview')
      expect(engine.getRenderMetrics().propCount).toBe(0)
      expect(scene.getObjectById(hidden.id)).toBeUndefined()
      expect(engine.getStats().activeLights).toBe(0)
      engine.clearViewport(gm)
      await engine.prepareViewport(structuredClone(gm), pack, 'overview')
      expect(engine.getViewportRoot()).toBe(original)
      expect(engine.getRenderMetrics().propCount).toBe(1)
      engine.clearViewport(upper)
      await engine.prepareViewport(upper, pack, 'overview')
      expect(engine.getViewportRoot()).not.toBe(original)
      const edited = { ...gm, props: [] }
      engine.clearViewport(edited)
      await engine.prepareViewport(edited, pack, 'overview')
      expect(engine.getViewportRoot()).not.toBe(original)
      expect(engine.getRenderMetrics().propCount).toBe(0)
      expect(scene.getObjectById(hidden.id)).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('invalidates mutable projections changed before detach or while parked, including shallow frozen collections', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine } = createTestEngine({ interactive: true })
    const pack = mockPack()
    const gm = fixtureView({ props: [{ ...testProp, positionMm: { x: 2100, y: 1000 } }] })
    Object.freeze(gm.props)
    const player = fixtureView({ audience: 'player' })
    const open = async (view: WorldViewV2) => {
      engine.clearViewport(view)
      await engine.prepareViewport(view, pack, 'overview')
      return engine.getViewportRoot()!
    }
    try {
      engine.loadView(gm, pack)
      const original = engine.getViewportRoot()!
      gm.props[0].positionMm.x = 3700
      await open(player)
      const moved = await open(gm)
      expect(moved).not.toBe(original)
      expect(moved.getObjectByName('prop')!.position.x).toBeCloseTo(3.7)
      const originalData = structuredClone(gm)
      await open(player)
      gm.props[0].positionMm.x = 5100
      const restored = await open(originalData)
      expect(restored).not.toBe(moved)
      expect(restored.getObjectByName('prop')!.position.x).toBeCloseTo(3.7)
    } finally { engine.dispose() }
  })

  it('parks whole worlds separately, restores the public camera and rejects any changed sibling or privacy mask', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine } = createTestEngine({ interactive: true })
    const pack = mockPack(), store = new WorldStore(createBlankWorld())
    const upper = store.addFloor({ name: 'Upper', elevationMm: 5000 })!
    store.addCameraViewpoint({ name: 'Survey', floorId: 'ground', composition: 'world',
      roofMode: 'exterior', verticalFovDeg: 49, visibility: 'public',
      positionMm: { x: 4000, y: 8000, elevationMm: 9000 }, targetMm: { x: 5000, y: 3000, elevationMm: 0 } })
    store.addPrivacyMask({ floorId: upper, polygonMm: rect(500, 500, 2300, 2600), bottomElevationMm: 5000, topElevationMm: 7000 })
    const doc = structuredClone(store.getSnapshot())
    doc.props.push({ ...testProp, positionMm: { x: 7200, y: 7300 }, floorId: upper, visibility: 'gm' })
    const project = (audience: 'player' | 'gm') => prepareSpatialScene(filterSceneForAudience(doc, audience))
    const gm = project('gm'), player = project('player')
    const open = (scene: typeof gm) => engine.prepareViewport(scene.floors[0], pack, 'overview', undefined, undefined, {
      spatial: { scene, composition: 'world', openingPose: scene.cameraViewpoints[0] },
    })
    try {
      await open(gm)
      const gmRoot = engine.getViewportRoot()!, scene = gmRoot.parent!, gmQuery = engine.getSpatialQuery()
      const gmWorld = scene.getObjectByName('world-floors')!
      const hidden = gmWorld.getObjectByName('prop')!
      expect(hidden).toBeDefined()
      expect(engine.getRenderMetrics().propCount).toBe(1)
      engine.clearViewport(player.floors[0])
      expect(gmWorld.parent).toBeNull()
      expect(engine.getSpatialQuery()).toBeUndefined()
      expect(engine.getExportSceneRoot()).toBeNull()
      await open(player)
      const playerRoot = engine.getViewportRoot()!, playerWorld = scene.getObjectByName('world-floors')!
      const playerQuery = engine.getSpatialQuery()
      expect(playerQuery).not.toBe(gmQuery)
      const mask = playerRoot.getObjectByName('player-privacy-mask')!
      const release = vi.spyOn(meshes(mask, () => true)[0].geometry, 'dispose')
      for (let i = 0; i < 2; i++) {
        // The studio remounts read-only extension overlays on the live
        // projection and unregisters them before leaving the audience.
        const remove = engine.registerLayer(() => ({ preservesStaticMeshes: true, sync() {}, dispose() {} }))
        remove()
        expect(engine.getRenderMetrics().propCount).toBe(0)
        expect(scene.getObjectById(hidden.id)).toBeUndefined()
        expect(engine.getExportSceneRoot()?.getObjectByName('gm-privacy-overlay')).toBeUndefined()
        expect(mask.visible).toBe(true)
        engine.clearViewport(gm.floors[0])
        expect(playerWorld.parent).toBeNull()
        await open(gm)
        expect(engine.getViewportRoot()).toBe(gmRoot)
        expect(engine.getSpatialQuery()).toBe(gmQuery)
        expect(scene.getObjectById(hidden.id)).toBe(hidden)
        engine.clearViewport(player.floors[0])
        await open(player)
        expect(engine.getViewportRoot()).toBe(playerRoot)
        expect(engine.getSpatialQuery()).toBe(playerQuery)
        expect(scene.getObjectByName('world-floors')).toBe(playerWorld)
        expect(engine.captureViewpoint().verticalFovDeg).toBe(49)
      }
      engine.clearViewport(gm.floors[0])
      doc.props[0].positionMm.x += 100
      await open(project('gm'))
      expect(engine.getViewportRoot()).not.toBe(gmRoot)
      doc.privacyMasks[0].polygonMm[0].x += 250
      const changed = project('player')
      engine.clearViewport(changed.floors[0])
      await open(changed)
      expect(engine.getViewportRoot()).not.toBe(playerRoot)
      expect(scene.getObjectById(hidden.id)).toBeUndefined()
      engine.dispose()
      expect(release).toHaveBeenCalledOnce()
    } finally { engine.dispose() }
  })

  it('rebinds spatial queries when returning to unchanged geometry after adding an independent storey', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine } = createTestEngine({ interactive: true })
    const pack = mockPack()
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    const initial = filterWorldForAudience(doc, 'gm')
    doc.floors.push({ ...doc.floors[0], id: 'upper', index: 1, elevationMm: 3200, terrainDomain: 'none' })
    doc.relations = { enabled: false, spatialVersion: 2 }
    const scene = prepareSpatialScene(filterSceneForAudience(doc, 'gm'))
    const [ground, upper] = scene.floors
    try {
      engine.loadView(initial, pack)
      const root = engine.getViewportRoot()!
      expect(engine.getSpatialQuery()).toBeUndefined()
      engine.clearViewport(upper)
      await engine.prepareViewport(upper, pack, 'overview', undefined, undefined, { spatial: { scene, composition: 'single' } })
      const upperQuery = engine.getSpatialQuery()
      engine.clearViewport(ground)
      await engine.prepareViewport(ground, pack, 'overview', undefined, undefined, { spatial: { scene, composition: 'xray' } })
      expect(engine.getViewportRoot()).toBe(root)
      expect(engine.getSpatialQuery()).toBeDefined()
      expect(engine.getSpatialQuery()).not.toBe(upperQuery)
      engine.clearViewport(upper)
      engine.clearViewport()
      await engine.prepareViewport(ground, pack, 'overview', undefined, undefined, { spatial: { scene, composition: 'xray' } })
      expect(engine.getViewportRoot()).not.toBe(root)
    } finally { engine.dispose() }
  })

  it('restores the same active floor and its stack after toggling x-ray before leaving', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine } = createTestEngine({ interactive: true })
    const store = new WorldStore(createBlankWorld())
    store.addFloor({ name: 'Upper', elevationMm: 4000 })
    const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
    const [ground, upper] = scene.floors
    const pack = mockPack()
    const spatial = { scene, composition: 'xray' as const }
    const below = [{ view: ground, relative: 'below' as const }]
    try {
      engine.loadView(upper, pack, { spatial: { scene, composition: 'single' } })
      const root = engine.getViewportRoot()!
      engine.loadView(upper, pack, { spatial }, 'edit')
      engine.setMultiFloorContext(below)
      engine.capturePng()
      const stack = root.parent!.getObjectByName('multi-floor-context')
      expect(stack).toBeDefined()
      engine.clearViewport(ground)
      await engine.prepareViewport(ground, pack, 'overview', undefined, undefined, { spatial })
      expect(engine.getViewportRoot()).not.toBe(root)
      engine.clearViewport(upper)
      await engine.prepareViewport(upper, pack, 'overview', undefined, undefined, { spatial })
      engine.setMultiFloorContext(below)
      expect(engine.getViewportRoot()).toBe(root)
      expect(root.parent!.getObjectByName('multi-floor-context')).toBe(stack)
    } finally { engine.dispose() }
  })

  it.each([false, true])('clears the previous audience’s lamp pool and frame counts (local %s)', local => {
    const { engine } = createTestEngine({ interactive: true })
    const pack = mockPack(local ? { renderRecipe: { light: { warmTint: '#ffb245', halo: .4 } } } : {})
    try {
      engine.loadView(fixtureView({ props: [testProp] }), pack)
      const scene = engine.getViewportRoot()!.parent!
      expect(engine.getStats().activeLights).toBe(1)
      engine.clearViewport()
      expect(scene.getObjectsByProperty('isPointLight', true)).toHaveLength(0)
      expect(engine.getStats().activeLights).toBe(0)
      expect(engine.getRenderMetrics()).toMatchObject({ drawCalls: 0, triangles: 0, propCount: 0 })
    } finally { engine.dispose() }
  })

  it('prepares both first and repeated detailed stamps on an empty GM floor only', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    for (const audience of ['gm', 'player'] as const) {
      const { engine, renderer } = createTestEngine({ interactive: true })
      try {
        await engine.prepareViewport(fixtureView({ audience, props: [], walls: [] }), mockPack(), 'overview')
        const samples = renderer.compile.mock.calls.flatMap(([group]) => group.children)
        const detailed = samples.filter(node =>
          node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial &&
          node.material.vertexColors && node.geometry.attributes.color?.itemSize === 4 &&
          node.material.map && node.material.metalnessMap && node.material.normalMap && node.material.roughnessMap)
        expect(detailed.map(node => node instanceof THREE.InstancedMesh)).toEqual(audience === 'gm' ? [false, true] : [])
        const fallback = samples.some(node => node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial &&
          node.material.vertexColors && node.material.map && node.material.bumpMap && node.material.roughnessMap)
        expect(fallback).toBe(audience === 'gm')
      } finally { engine.dispose() }
    }
  })

  it('warms both bump and normal mapped wall instances before adding another room', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const { engine, renderer } = createTestEngine({ interactive: true })
    try {
      await engine.prepareViewport(fixtureView({ walls: [frontWall], rooms: [room], buildings: [building] }), mockPack(), 'overview')
      const finishes = renderer.compile.mock.calls.flatMap(([group]) => group.children).flatMap(node =>
        node instanceof THREE.InstancedMesh && node.material instanceof THREE.MeshStandardMaterial &&
        !node.material.vertexColors && node.material.map && node.material.roughnessMap
          ? [[!!node.material.bumpMap, !!node.material.normalMap]] : [])
      expect(finishes).toEqual(expect.arrayContaining([[true, false], [false, true]]))
    } finally { engine.dispose() }
  })

  it('stages distinct ready maps even when their scene meshes share geometry and a shader variant', () => {
    const { engine, renderer } = createTestEngine({ interactive: true })
    const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene()
    const geo = new THREE.BoxGeometry()
    const maps = [new THREE.DataTexture(), new THREE.DataTexture()]
    for (const texture of maps) texture.needsUpdate = true
    const tracker = new ResourceTracker()
    for (const map of [...maps, maps[0], new THREE.Texture()]) {
      const sample = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map, bumpMap: maps[0] }))
      sample.frustumCulled = false
      scene.add(tracker.trackObject(sample))
    }
    const { initTexture } = renderer
    const gl = renderer as unknown as THREE.WebGLRenderer
    try {
      const warm = warmViewport(gl, scene, camera, false)
      expect(warm.next().done).toBe(false)
      expect(initTexture).toHaveBeenCalledExactlyOnceWith(maps[0])
      expect(renderer.render).not.toHaveBeenCalled()
      finishBuild(warm)
      expect(initTexture.mock.calls.map(([texture]) => texture)).toEqual(maps)
    } finally { tracker.disposeAll(); engine.dispose() }
  })

  it('warms only changed ground in a linear viewport unless the first refraction pass needs the scene', () => {
    const { engine, renderer } = createTestEngine({ interactive: true })
    const camera = new THREE.PerspectiveCamera()
    const scene = new THREE.Scene()
    const material = new THREE.MeshStandardMaterial()
    const key = vi.spyOn(material, 'customProgramCacheKey')
    const existing = new THREE.Mesh(new THREE.BoxGeometry(), material)
    existing.frustumCulled = false
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial())
    ground.frustumCulled = false
    const pending = new THREE.Group().add(ground)
    const light = new THREE.AmbientLight()
    scene.add(light, existing)
    const gl = renderer as unknown as THREE.WebGLRenderer
    try {
      finishBuild(warmViewport(gl, scene, camera, true, { pending }))
      expect(key).not.toHaveBeenCalled()
      expect(renderer.compile.mock.results.map(r => r.value)).toEqual([1])
      finishBuild(warmViewport(gl, scene, camera, true, { pending, refraction: true }))
      expect(key).toHaveBeenCalledOnce()
      expect(renderer.compile.mock.results.map(r => r.value)).toEqual([1, 2])
      expect(scene.children).toEqual([light, existing])
    } finally { engine.dispose() }
  })

  function interactiveEngine() {
    const { engine, renderer, frame } = createTestEngine({ interactive: true })
    let time = 0
    function settle() {
      for (let i = 0; i < 128 && engine.getRenderMetrics().refining; i++) frame(time += 16)
      expect(engine.getRenderMetrics().refining).toBeUndefined()
    }
    return { engine, renderer, settle, tick: () => frame(time += 16) }
  }

  it('continues CPU slices between frames only for the current edit and discards stale tasks on pause or replacement', () => {
    const { engine, renderer, tick, settle } = interactiveEngine()
    // A software renderer can now finish a flat addition synchronously.
    Object.assign(renderer, { compileAsync: vi.fn(async () => new Set()) })
    const tasks: (() => void)[] = []
    const postTask = vi.fn(async (task: () => void) => { tasks.push(task) })
    Object.assign(renderer.domElement.ownerDocument.defaultView, { scheduler: { postTask } })
    const pack = mockPack()
    const view = fixtureView()
    const house = { ...view, rooms: [room], walls: [frontWall], buildings: [building] }
    let now = 0
    const clock = vi.spyOn(performance, 'now')
    try {
      engine.loadView(view, pack)
      engine.loadView(house, pack, undefined, 'edit')
      clock.mockImplementation(() => now += 16)
      expect(tasks).toHaveLength(0)
      renderer.render.mockClear()
      tick()
      expect(engine.getViewportRoot()!.parent!.getObjectByName('pending-footprints')).toBeDefined()
      expect(renderer.render.mock.invocationCallOrder.at(-1)!).toBeLessThan(postTask.mock.invocationCallOrder[0])
      expect(tasks).toHaveLength(1)
      expect(postTask).toHaveBeenCalledWith(expect.any(Function), { priority: 'background' })
      tick()
      tick()
      expect(tasks).toHaveLength(1)
      tasks.shift()!()
      expect(tasks).toHaveLength(1)
      engine.setPaused(true)
      engine.setPaused(false)
      tasks.shift()!()
      expect(tasks).toHaveLength(0)
      for (let i = 0; !tasks.length && i < 8; i++) tick()
      expect(tasks).toHaveLength(1)
      engine.loadView(view, pack)
      tasks.shift()!()
      expect(tasks).toHaveLength(0)
      clock.mockRestore()
      settle()
      expect(engine.getViewportRoot()!.getObjectByName('room-floor')).toBeUndefined()
    } finally {
      clock.mockRestore()
      engine.dispose()
    }
  })

  it('retains the street and flat ground for an isolated room and removes just that addition on undo', () => {
    const { engine, renderer, settle } = interactiveEngine()
    Object.assign(renderer, { compileAsync: vi.fn(async () => new Set()) })
    const pack = mockPack()
    const initial = fixtureView({ buildings: [building], rooms: [room], walls: [frontWall] })
    const extra = { ...room, id: 'extra', buildingId: 'new', polygonMm: rect(8500, 2000, 11000, 6000) }
    const house = { ...initial, buildings: [building, { ...building, id: 'new', roomIds: [extra.id] }],
      rooms: [room, extra], walls: [frontWall, { ...frontWall, id: 'new-wall', buildingId: 'new', roomIds: [extra.id],
        startMm: extra.polygonMm[0], endMm: extra.polygonMm[1], openings: [] }] }
    try {
      engine.loadView(initial, pack)
      const root = engine.getViewportRoot()!, street = root.getObjectByName('architecture')!
      const ground = root.getObjectByName('terrain')!
      engine.loadView(house, pack, undefined, 'edit')
      settle()
      expect(engine.getExportSceneRoot()!.getObjectsByProperty('name', 'room-floor')).toHaveLength(2)
      expect(root.getObjectById(street.id)).toBe(street)
      expect(root.getObjectByName('terrain')).toBe(ground)
      engine.loadView(structuredClone(initial), pack, undefined, 'edit')
      settle()
      expect(root.getObjectByName('architecture')).toBe(street)
      expect(root.getObjectsByProperty('name', 'room-floor')).toHaveLength(1)
      const joined = { ...house, rooms: [room, { ...extra, polygonMm: rect(7000, 2000, 11000, 6000) }] }
      engine.loadView(joined, pack, undefined, 'edit')
      settle()
      expect(root.getObjectById(street.id)).toBeUndefined()
      expect(root.getObjectsByProperty('name', 'room-floor')).toHaveLength(2)
    } finally { engine.dispose() }
  })

  it.each(['near', 'far', 'sculpted'] as const)('preserves the right terrain and wall resources on %s bank room edits', mode => {
    const { engine, renderer, settle, tick } = interactiveEngine()
    Object.assign(renderer, { compileAsync: vi.fn(async () => new Set()) })
    const pack = mockPack()
    const boundsMm = { x: 0, y: 0, width: 30000, height: 12000 }
    const water = mode === 'near' ? rect(5500, 2600, 9000, 4100) : rect(23000, 1000, 28000, 4100)
    const fence = { ...frontWall, id: 'fence', roomIds: [], openings: [], buildingId: undefined,
      startMm: { x: 1000, y: 1000 }, endMm: { x: 1000, y: 2000 } }
    const base = fixtureView({ boundsMm, floor: { ...fixtureView().floor, boundsMm }, walls: [fence], terrainAreas: [
      { id: 'ground', floorId: 'floor', kind: 'ground', material: 'ground-grass', elevationMm: 0,
        priority: 0, visibility: 'public', polygonMm: rect(0, 0, 30000, 12000) },
      { id: 'pool', floorId: 'floor', kind: 'water', material: 'water-stream', elevationMm: 0,
        priority: 1, visibility: 'public', polygonMm: water },
    ] })
    const view = mode === 'sculpted' ? sculptedView(() => -400, base) : base
    // The new wall meets an existing fence and needs a complete joint solve.
    const house = { ...view, rooms: [room], walls: [fence, frontWall], buildings: [building] }
    try {
      engine.loadView(view, pack)
      const root = engine.getViewportRoot()!
      const ground = root.getObjectByName('terrain')!, street = root.getObjectByName('architecture')!
      const pond = meshNamed(root, 'water-surface'), releasePond = vi.spyOn(pond.geometry, 'dispose')
      const positions = meshNamed(root, 'terrain-ground').geometry.getAttribute('position')
      const values = positions.array.slice()
      engine.loadView(house, pack, undefined, 'edit')
      tick()
      expect(positions.array).toEqual(values)
      engine.loadView(structuredClone(view), pack, undefined, 'edit')
      expect(engine.isBuildingPending()).toBe(false)
      expect(root.getObjectByName('architecture')).toBe(street)
      expect(root.getObjectByName('terrain')).toBe(ground)
      engine.loadView(house, pack, undefined, 'edit')
      settle()
      const built = root.getObjectByName('architecture')!
      const post = root.getObjectByName('terrain')!
      const releaseFloor = vi.spyOn(meshNamed(built, 'room-floor').geometry, 'dispose')
      expect(built).not.toBe(street)
      expect(post === ground).toBe(mode === 'far')
      if (mode === 'near') {
        const outside = meshNamed(post, 'water-surface').geometry.getAttribute('fluidOutdoor')
        expect(Array.from(outside.array)).toContain(0)
      }
      engine.loadView(structuredClone(view), pack, undefined, 'edit')
      expect(engine.isBuildingPending()).toBe(false)
      expect(engine.getExportSceneRoot()!.getObjectByName('room-floor')).toBeUndefined()
      expect(root.getObjectByName('architecture')).toBe(street)
      expect(meshNamed(root, 'water-surface')).toBe(pond)
      expect(positions.array).toEqual(values)
      engine.loadView(structuredClone(house), pack, undefined, 'edit')
      expect(engine.isBuildingPending()).toBe(false)
      expect(root.getObjectByName('architecture')).toBe(built)
      expect(root.getObjectByName('terrain')).toBe(post)
      expect(releasePond).not.toHaveBeenCalled()
      engine.setPaused(true)
      expect(releasePond).toHaveBeenCalledTimes(mode === 'far' ? 0 : 1)
      expect(releaseFloor).not.toHaveBeenCalled()
      engine.dispose()
      expect(releaseFloor).toHaveBeenCalledOnce()
      expect(releasePond).toHaveBeenCalledOnce()
    } finally { engine.dispose() }
  })

  it('presents the new room outline while linking, cancels it on undo and keeps it out of picks and exports', () => {
    const { engine, renderer, tick, settle } = interactiveEngine()
    Object.assign(renderer, { compileAsync: vi.fn(async () => new Set()) })
    const pack = mockPack()
    const view = fixtureView()
    const house = { ...view, rooms: [room], walls: [frontWall], buildings: [building] }
    try {
      engine.loadView(view, pack)
      const root = engine.getViewportRoot()!
      const scene = root.parent!
      engine.loadView(house, pack, undefined, 'edit')
      const preview = scene.getObjectByName('pending-footprints')!
      expect(preview.children.some(child => child instanceof THREE.Mesh)).toBe(true)
      expect(preview.children.some(child => child instanceof THREE.LineSegments)).toBe(true)
      expect(root.getObjectByName('pending-footprints')).toBeUndefined()
      const frame = engine.getRenderMetrics().frame
      tick()
      expect(engine.getRenderMetrics().frame).toBeGreaterThan(frame)
      expect(engine.isBuildingPending()).toBe(true)
      expect(engine.pickPlacement(400, 300)).toBeNull()
      expect(engine.getExportSceneRoot()).toBeNull()
      engine.loadView(view, pack)
      expect(preview.parent).toBeNull()
      settle()
      expect(root.getObjectByName('room-floor')).toBeUndefined()
      engine.loadView(house, pack, undefined, 'edit')
      settle()
      expect(scene.getObjectByName('pending-footprints')).toBeUndefined()
      expect(renderer.compile).toHaveBeenCalled()
      expect(engine.getExportSceneRoot()!.getObjectByName('room-floor')).toBeDefined()
      engine.loadView(view, pack)
      engine.loadView(house, pack, undefined, 'edit')
      engine.loadView({ ...view, audience: 'player' }, pack)
      settle()
      expect(scene.getObjectByName('pending-footprints')).toBeUndefined()
      expect(engine.getViewportRoot()!.getObjectByName('room-floor')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('keeps the last street visible during edits, cancels stale roofs and exports the latest house', () => {
    const { engine, tick, settle } = interactiveEngine()
    const pack = mockPack()
    const walls = Array.from({ length: 128 }, (_, i) => ({
      ...frontWall, id: 'extra-' + i, roomIds: [], openings: [],
      startMm: { x: 8000, y: i * 90 }, endMm: { x: 8500, y: i * 90 },
    }))
    const view = fixtureView({ rooms: [room], buildings: [building], walls: [frontWall, ...walls] })
    const tall = { ...view, buildings: [{ ...building, profile: { storeys: 3 as const } }] }
    try {
      engine.loadView(view, pack)
      const root = engine.getViewportRoot()!
      const guide = engine.getBuildingGuides(tall, [room.id])!
      expect(guide.levels).toHaveLength(4)
      expect(guide.roofs.length).toBeGreaterThan(0)
      expect(engine.getBuildingGuides(tall, ['other'])!.levels).toHaveLength(0)
      engine.loadView(tall, pack)
      tick()
      expect(engine.isBuildingPending()).toBe(true)
      expect(root.getObjectByName('town-upper-wall')).toBeUndefined()
      engine.loadView(view, pack)
      settle()
      expect(root.getObjectByName('town-upper-wall')).toBeUndefined()
      const facade = { ...building, profile: { facadeStyle: 'shuttered' as const } }
      engine.loadView({ ...view, buildings: [facade] }, pack)
      expect(engine.isBuildingPending()).toBe(false)
      engine.loadView(tall, pack)
      expect(engine.isBuildingPending()).toBe(true)
      expect(engine.getExportSceneRoot()!.getObjectByName('town-upper-wall')).toBeDefined()
      expect(engine.isBuildingPending()).toBe(false)
      engine.loadView(view, pack)
      settle()
      expect(root.getObjectByName('town-upper-wall')).toBeUndefined()
      engine.loadView(tall, pack)
      engine.loadView({ ...view, audience: 'player' }, pack)
      settle()
      expect(engine.getBuildingGuides(tall, [room.id])).toBeUndefined()
      expect(engine.getViewportRoot()!.getObjectByName('town-upper-wall')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('cancels an unfinished fill on undo, applies newer moves, prioritizes selection and exports every part', () => {
    const { engine, tick, settle } = interactiveEngine()
    const pack = mockPack()
    const empty = fixtureView()
    const props = Array.from({ length: 512 }, (_, i) => ({
      ...testProp, id: 'seed-' + i, positionMm: { x: (i % 32) * 290, y: 400 * Math.floor(i / 32) },
      category: 'crate' as const, volumeKind: 'box' as const, glow: undefined,
    }))
    const fill = { ...empty, props }
    try {
      engine.loadView(empty, pack)
      const root = engine.getViewportRoot()!
      engine.loadView(fill, pack)
      expect(engine.getRenderMetrics().refining).toBe(true)
      const partial = engine.getRenderMetrics().propCount
      expect(partial).toBeGreaterThan(0)
      expect(partial).toBeLessThan(props.length)
      tick()
      expect(engine.getRenderMetrics().propCount).toBeGreaterThan(partial)
      engine.loadView(empty, pack)
      settle()
      expect(root.getObjectByName('prop')).toBeUndefined()
      engine.loadView(fill, pack)
      const last = { ...props.at(-1)!, positionMm: { x: 7999, y: 5200 } }
      engine.loadView({ ...fill, props: props.with(-1, last) }, pack)
      engine.selectEntity(last.id)
      const find = () => root.children.find(child => child.userData.entity?.id === last.id)
      expect(find()?.position.x).toBeCloseTo(7.999)
      expect(engine.getRenderMetrics().refining).toBe(true)
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(root.children.filter(child => child.name === 'prop')).toHaveLength(props.length)
      expect(engine.getRenderMetrics().propCount).toBe(props.length)
      engine.loadView(empty, pack)
      engine.loadView(fill, pack)
      engine.loadView({ ...empty, audience: 'player' }, pack)
      settle()
      expect(engine.getViewportRoot()!.getObjectByName('prop')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('keeps the floor and other models through place, transform, lamp edits, undo and delete', () => {
    const { engine, renderer, tick } = interactiveEngine()
    const pack = mockPack()
    const view = fixtureView({ rooms: [room], props: [testProp] })
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      const model = root.getObjectByName('prop')!, floor = meshNamed(root, 'room-floor')
      const scene = renderer.render.mock.calls.at(-1)![0]
      const pool = scene.getObjectsByProperty('isPointLight', true)
      const lamp = { ...testProp, id: 'second', positionMm: { x: 5400, y: 3600 } }
      const two = { ...view, props: [testProp, lamp] }
      engine.selectEntity(testProp.id)
      engine.loadView(two, pack)
      tick()
      expect(engine.getStats().activeLights).toBe(2)
      const added = root.children.find(c => c.userData.entity?.id === 'second')!
      expect(added.position.x).toBe(5.4)
      engine.loadView({ ...two, props: [testProp, { ...lamp, rotationDeg: 45, elevationMm: 1950 }] }, pack)
      tick()
      expect(added.rotation.y).toBeCloseTo(-Math.PI / 4)
      expect(added.position.y).toBe(1.95)
      engine.loadView(two, pack)
      expect(added.position.y).toBe(0.73)
      engine.loadView(view, pack)
      tick()
      expect(added.parent).toBeNull()
      expect(engine.getStats().activeLights).toBe(1)
      expect(scene.getObjectsByProperty('isPointLight', true).every((light, i) => pool[i] === light)).toBe(true)
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(root.getObjectByName('prop')).toBe(model)
      expect(meshNamed(root, 'room-floor')).toBe(floor)
      expect(renderer.setSize).toHaveBeenCalledTimes(1)
    } finally { engine.dispose() }
  })

  it('repaints only prop contacts on dry land and matches a fresh terrain after interrupted moves and undo', () => {
    const { engine, settle, tick } = interactiveEngine()
    const pack = mockPack()
    const base = fixtureView()
    base.floor.nature = createNaturalSurface()
    const stamp = (x: number) => ({ ...base, props: [{ ...testProp, positionMm: { x, y: 4500 }, elevationMm: 0 }] })
    const albedo = (root: THREE.Object3D) => (meshNamed(root, 'terrain-ground').material as THREE.MeshStandardMaterial).map as THREE.DataTexture
    try {
      engine.loadView(base, pack)
      settle()
      const root = engine.getViewportRoot()!, terrain = root.getObjectByName('terrain')!
      const map = albedo(root), original = map.image.data!.slice()
      const grass = root.parent!.getObjectByName('natural-grass')!
      engine.loadView(stamp(2700), pack)
      settle()
      expect(map.image.data).not.toEqual(original)
      engine.loadView(stamp(5400), pack)
      tick()
      const last = stamp(8100)
      engine.loadView(last, pack)
      settle()
      const tracker = new ResourceTracker()
      try {
        const fresh = buildTerrain(last, pack, tracker)
        expect(map.image.data).toEqual(albedo(fresh.group).image.data)
      } finally { tracker.disposeAll() }
      engine.loadView(base, pack)
      settle()
      expect(root.getObjectByName('terrain')).toBe(terrain)
      expect(root.parent!.getObjectByName('natural-grass')).toBe(grass)
      expect(albedo(root)).toBe(map)
      expect(map.image.data).toEqual(original)
    } finally { engine.dispose() }
  })

  it('applies a combined plan edit and a new stage without remounting unrelated models', () => {
    const { engine, renderer, settle, tick } = interactiveEngine()
    const pack = mockPack()
    const view = fixtureView({ props: [testProp] })
    const next = sculptedView(() => 300, {
      name: 'Changing scenery',
      environment: { ...view.environment, stageMode: 'landscape', weather: 'rain' },
      props: [testProp, { ...testProp, id: 'new' }],
      assets: { model: glbAsset },
    })
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!, original = root.getObjectByName('prop')
      engine.loadView(next, pack)
      tick()
      expect(engine.getRenderMetrics().propCount).toBe(2)
      engine.loadView(view, pack)
      settle()
      expect(engine.getRenderMetrics().propCount).toBe(1)
      expect(root.getObjectByName('diorama-plinth')).toBeDefined()
      engine.loadView(next, pack)
      settle()
      expect(renderer.compile).toHaveBeenCalled()
      expect(renderer.compile.mock.results.every(batch => batch.value <= 3)).toBe(true)
      expect(renderer.getRenderTarget()).toBeNull()
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(root.getObjectByName('prop')).toBe(original)
      expect(root.getObjectByName('diorama-plinth')).toBeUndefined()
      expect(root.getObjectByName('distant-landscape')).toBeDefined()
    } finally { engine.dispose() }
  })

  it('mounts a late model only on the live stamp after immediate undo and redo', async () => {
    const { engine, tick } = interactiveEngine()
    const pack = mockPack()
    const view = fixtureView({ assets: { model: glbAsset } })
    const stamped = { ...view, props: [{ ...testProp, modelAssetId: 'model' }] }
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    mesh.name = 'late-model'
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(() => glbFixture(new THREE.Group().add(mesh)))
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      engine.loadView(stamped, pack)
      const first = root.getObjectByName('prop')!
      engine.loadView(view, pack)
      tick()
      engine.loadView(stamped, pack)
      await vi.waitFor(() => expect(root.getObjectByName('late-model')).toBeDefined())
      expect(first.parent).toBeNull()
      expect(first.getObjectByName('late-model')).toBeUndefined()
      expect(root.getObjectByName('glb-loading-placeholder')).toBeUndefined()
      expect(load).toHaveBeenCalledOnce()
    } finally { engine.dispose() }
  })

  it('presents a paused edit footprint on resume before rebuilding, without re-rendering idle resumes', () => {
    const { engine, settle } = interactiveEngine()
    const view = fixtureView({ props: [testProp] }), pack = mockPack()
    const boundsMm = { ...view.boundsMm, width: view.boundsMm.width + 4000 }
    try {
      engine.loadView(view, pack)
      engine.setPaused(true)
      const before = engine.getRenderMetrics().frame
      engine.loadView({ ...view, floor: { ...view.floor, boundsMm }, boundsMm }, pack, undefined, 'edit')
      expect(engine.getRenderMetrics().frame).toBe(before)
      engine.setPaused(false)
      expect(engine.getRenderMetrics()).toMatchObject({ frame: before + 1, refining: true })
      expect(engine.getViewportRoot()!.parent!.getObjectByName('pending-footprints')).toBeDefined()
      settle()
      const ready = engine.getRenderMetrics().frame
      engine.setPaused(true)
      engine.setPaused(false)
      expect(engine.getRenderMetrics().frame).toBe(ready)
    } finally { engine.dispose() }
  })

  it('presents only one styled preview on the first animation frame when returning from plan edits', () => {
    const { engine, tick, settle } = interactiveEngine()
    const view = fixtureView({ props: [testProp] }), pack = mockPack()
    const boundsMm = { ...view.boundsMm, width: view.boundsMm.width + 4000 }
    try {
      engine.loadView(view, pack)
      engine.setPaused(true)
      const before = engine.getRenderMetrics().frame
      engine.loadView({ ...view, floor: { ...view.floor, boundsMm }, boundsMm }, pack, undefined, 'edit')
      engine.setPaused(false, 'next-frame')
      expect(engine.getRenderMetrics().frame).toBe(before)
      const update = vi.fn()
      engine.registerLayer(() => ({ sync() {}, update, dispose() {} }))
      tick()
      expect(update).toHaveBeenCalledOnce()
      expect(engine.getRenderMetrics()).toMatchObject({ frame: before + 1, refining: true })
      expect(engine.getViewportRoot()!.parent!.getObjectByName('pending-footprints')).toBeDefined()
      settle()
      expect(engine.getViewportRoot()!.parent!.getObjectByName('pending-footprints')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('expands the floor and undoes it without rebuilding props or replacing the viewport', () => {
    const { engine, settle } = interactiveEngine()
    const view = fixtureView({ props: [testProp] })
    const pack = mockPack()
    const boundsMm = { ...view.boundsMm, x: -2500, width: view.boundsMm.width + 2500 }
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      const model = root.getObjectByName('prop')!
      const original = model.position.clone()
      const deck = () => new THREE.Box3().setFromObject(root.getObjectByName('diorama-plinth')!)
      const originalFloor = root.getObjectByName('terrain')
      const edge = deck().min.x
      engine.loadView({ ...view, floor: { ...view.floor, boundsMm }, boundsMm }, pack)
      expect(root.parent!.getObjectByName('pending-footprints')).toBeDefined()
      settle()
      expect(deck().min.x).toBeCloseTo(edge - 2.5)
      const expanded = root.getObjectByName('terrain')
      expect(expanded).not.toBe(originalFloor)
      expect(root.getObjectByName('prop')).toBe(model)
      engine.loadView(view, pack)
      settle()
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(root.getObjectByName('prop')).toBe(model)
      expect(model.position).toEqual(original)
      expect(deck().min.x).toBeCloseTo(edge)
      expect(root.getObjectByName('terrain')).toBe(originalFloor)
      engine.loadView({ ...view, floor: { ...view.floor, boundsMm }, boundsMm }, pack)
      settle()
      expect(root.getObjectByName('terrain')).toBe(expanded)
    } finally { engine.dispose() }
  })

  it('cancels staging other floors, flushes a capture and never installs a stale GM floor', () => {
    const { engine, settle } = interactiveEngine()
    const pack = mockPack()
    const view = fixtureView()
    const lower = { ...view, floor: { ...view.floor, id: 'lower', elevationMm: -3000 },
      props: [{ ...testProp, floorId: 'lower' }] }
    const below = [{ view: lower, relative: 'below' as const }]
    try {
      engine.loadView(view, pack)
      const scene = engine.getExportSceneRoot()!.parent!
      const context = () => scene.getObjectByName('multi-floor-context')
      engine.setMultiFloorContext(below)
      expect(context()).toBeUndefined()
      expect(engine.getRenderMetrics().refining).toBe(true)
      engine.setMultiFloorContext([])
      settle()
      expect(context()).toBeUndefined()
      engine.setMultiFloorContext(below)
      engine.capturePng()
      const previous = context()!
      expect(previous.getObjectByName('prop')).toBeDefined()
      engine.setMultiFloorContext([])
      expect(previous.parent).toBeNull()
      engine.setMultiFloorContext(structuredClone(below))
      expect(context()).toBe(previous)
      engine.setMultiFloorContext([])
      engine.setMultiFloorContext([{ view: { ...lower, props: [] }, relative: 'below' }])
      settle()
      expect(context()).not.toBe(previous)
      expect(context()!.getObjectByName('prop')).toBeUndefined()
      engine.setMultiFloorContext(below)
      engine.clearViewport()
      engine.loadView({ ...view, audience: 'player' }, pack)
      engine.setPaused(false)
      settle()
      expect(context()).toBeUndefined()
      expect(scene.getObjectByName('prop')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('keeps the camera when the user orbits while another floor is being prepared', () => {
    const { engine, renderer, settle } = interactiveEngine()
    const view = fixtureView()
    const upper = { ...view, floor: { ...view.floor, id: 'upper', elevationMm: 3200 },
      props: [{ ...testProp, floorId: 'upper' }] }
    try {
      engine.loadView(view, mockPack())
      const camera = renderer.render.mock.lastCall![1]
      engine.setMultiFloorContext([{ view: upper, relative: 'above' }])
      const x = camera.position.x
      camera.position.x = camera.position.z
      camera.position.z = x
      const pose = camera.position.clone()
      settle()
      expect(engine.getRenderMetrics().stackedFloors).toBe(1)
      expect(camera.position.distanceTo(pose)).toBeLessThan(0.00001)
      engine.setMultiFloorContext([])
      expect(camera.position.distanceTo(pose)).toBeLessThan(0.00001)
    } finally { engine.dispose() }
  })

  it('keeps an animated prop out of static batches and resyncs its editable transform', () => {
    const { engine, renderer, tick } = interactiveEngine()
    const pack = mockPack({ buildProp: () => ({ object: new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()) }) })
    const props = Array.from({ length: 8 }, (_, i) => ({
      ...testProp, category: 'crate' as const, id: 'crate-' + i, glow: undefined, volumeKind: undefined,
    }))
    const view = fixtureView({ props })
    try {
      engine.loadView(view, pack)
      const root = engine.getViewportRoot()!
      const originals = root.children.filter(o => o.userData.entity?.kind === 'prop')
      const actor = originals[0]
      const beforePoseEdit = vi.fn()
      const unregister = engine.registerLayer(() => ({
        incrementalEdits: { unbatchedProps: [actor], beforePoseEdit },
        sync() {}, dispose() {},
      }))
      const moved = { ...props[0], positionMm: { x: 750, y: 5000 } }
      engine.loadView({ ...view, props: [moved, ...props.slice(1)] }, pack)
      expect(beforePoseEdit).toHaveBeenCalledOnce()
      expect(actor.position.x).toBe(0.75)
      expect(engine.getViewportRoot()).toBe(root)
      expect(engine.getRenderMetrics().unbatchedProps).toBe(1)
      renderer.render.mockImplementationOnce(() => {
        expect(root.children).toContain(actor)
        expect(root.children).not.toContain(originals[1])
      })
      tick()
      unregister()
      expect(engine.getRenderMetrics().unbatchedProps).toBeUndefined()
      renderer.render.mockImplementationOnce(() => expect(root.children).not.toContain(actor))
      tick()
      expect(actor.parent).toBe(root)
    } finally { engine.dispose() }
  })

  it('keeps neighboring floors and the hidden plinth while editing the active terrain and props', () => {
    const { engine, settle } = interactiveEngine()
    const pack = mockPack()
    const view = fixtureView()
    const lower = { ...view, floor: { ...view.floor, id: 'lower', elevationMm: -3000 } }
    const siblings = () => [{ view: { ...lower }, relative: 'below' as const }]
    try {
      engine.loadView(view, pack)
      engine.setMultiFloorContext(siblings())
      const root = engine.getExportSceneRoot()!, scene = root.parent!
      const neighbors = scene.getObjectByName('multi-floor-context')!
      const plinth = () => root.getObjectByName('diorama-plinth')!
      const first = plinth()
      expect(neighbors).toBeDefined()
      expect(first.layers.isEnabled(0)).toBe(false)
      engine.loadView({ ...view, props: [testProp] }, pack)
      engine.setMultiFloorContext(siblings())
      engine.loadView(sculptedView(() => 50, { props: [testProp] }), pack)
      engine.setMultiFloorContext(siblings())
      settle()
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(scene.getObjectByName('multi-floor-context')).toBe(neighbors)
      expect(plinth()).not.toBe(first)
      expect(plinth().layers.isEnabled(0)).toBe(false)
      engine.setMultiFloorContext([])
      expect(plinth().layers.isEnabled(0)).toBe(true)
    } finally { engine.dispose() }
  })

  it('keeps one colour shader across the first shoreline stroke and undo without tinting flat paint', () => {
    const { engine, settle } = interactiveEngine(), pack = mockPack()
    const flat = fixtureView({ terrainAreas: [
      { id: 'meadow', floorId: 'floor', kind: 'ground', material: 'ground-grass', elevationMm: 0,
        priority: 0, visibility: 'public', polygonMm: rect(0, 0, 12000, 12000) },
      { id: 'pool', floorId: 'floor', kind: 'water', material: 'water-stream', elevationMm: -80,
        priority: 1, visibility: 'public', polygonMm: rect(1000, 1000, 4000, 4000) },
    ] })
    const raised = sculptedView((x, z) => x === 6 && z === 6 ? 800 : 0, flat)
    try {
      for (const view of [flat, raised, flat]) {
        engine.loadView(view, pack)
        settle()
        const ground = meshNamed(engine.getViewportRoot()!, 'terrain-ground')
        const color = ground.geometry.getAttribute('color')
        expect(ground.material.vertexColors).toBe(true)
        expect(color.itemSize).toBe(3)
        expect(color.count).toBe(ground.geometry.getAttribute('position').count)
        if (view === flat) {
          expect(color.normalized).toBe(true)
          expect(color.array.every(c => c === 255)).toBe(true)
        } else expect(color.getX(0)).not.toBe(1)
      }
      engine.loadView({ ...flat, audience: 'player' }, pack)
      expect(meshNamed(engine.getViewportRoot()!, 'terrain-ground').geometry.hasAttribute('color')).toBe(false)
    } finally { engine.dispose() }
  })

  it.each(['edit', 'change water', 'player', 'pause', 'expiry', 'close'])('swaps one exact shoreline undo and redo, releasing the spare on %s', action => {
    const { engine, settle, tick } = interactiveEngine(), pack = mockPack()
    const flat = fixtureView({ terrainAreas: [
      { id: 'land', floorId: 'floor', kind: 'ground', material: 'ground-grass', elevationMm: 0,
        priority: 0, visibility: 'public', polygonMm: rect(0, 0, 12000, 12000) },
      { id: 'pool', floorId: 'floor', kind: 'water', material: 'water-stream', elevationMm: 0,
        priority: 1, visibility: 'public', polygonMm: rect(1000, 1000, 4000, 4000) },
    ], props: [{ ...testProp, positionMm: { x: 6000, y: 6000 }, elevationMm: 0 }] })
    const raised = sculptedView((x, z) => x === 6 && z === 6 ? 800 : 0, { ...flat, floor: { ...flat.floor, implicitWaterLevel: 'inset' } })
    try {
      engine.loadView(flat, pack)
      const root = engine.getViewportRoot()!, prop = root.getObjectByName('prop')!
      const water = () => meshNamed(root, 'water-surface')
      const pond = water(), released = vi.spyOn(pond.geometry, 'dispose')
      engine.loadView(raised, pack)
      settle()
      const sculpted = water(), disposed = vi.spyOn(sculpted.geometry, 'dispose')
      expect(sculpted).not.toBe(pond)
      expect(prop.position.y).toBeCloseTo(0.8)
      expect(pond.parent!.parent!.parent).toBeNull()
      for (let i = 0; i < 2; i++) {
        engine.loadView(structuredClone(flat), pack)
        expect(engine.getRenderMetrics().refining).toBeUndefined()
        expect(water()).toBe(pond)
        expect(prop.position.y).toBe(0)
        engine.loadView(structuredClone(raised), pack)
        expect(engine.getRenderMetrics().refining).toBeUndefined()
        expect(water()).toBe(sculpted)
        expect(prop.position.y).toBeCloseTo(0.8)
        expect(released).not.toHaveBeenCalled()
      }
      if (action === 'edit') engine.loadView({ ...raised, props: [] }, pack)
      if (action === 'change water') engine.loadView({ ...flat, floor: { ...flat.floor, implicitWaterLevel: 'bed' } }, pack)
      if (action === 'player') engine.loadView({ ...flat, audience: 'player' }, pack)
      if (action === 'pause') engine.setPaused(true)
      if (action === 'expiry') {
        const clock = vi.spyOn(performance, 'now').mockReturnValue(-15_000)
        try {
          engine.loadView(flat, pack)
          engine.loadView(raised, pack)
        } finally { clock.mockRestore() }
        tick()
      }
      if (action === 'close') engine.dispose()
      expect(released).toHaveBeenCalledOnce()
      if (action === 'change water' || action === 'player') {
        settle()
        expect(meshNamed(engine.getViewportRoot()!, 'water-surface')).not.toBe(pond)
      }
      engine.dispose()
      expect(disposed).toHaveBeenCalledOnce()
      expect(released).toHaveBeenCalledOnce()
    } finally { engine.dispose() }
  })

  it('swaps the query, shoreline and grounded prop together on the first spatial stroke, undo and redo', () => {
    const { engine, settle } = interactiveEngine(), pack = mockPack()
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    doc.terrainAreas.push({ id: 'pond', floorId: 'ground', kind: 'water', material: 'water-stream',
      elevationMm: 0, priority: 1, visibility: 'public', polygonMm: rect(7000, 7000, 10000, 10000) })
    doc.props.push({ ...testProp, floorId: 'ground', positionMm: { x: 3000, y: 3000 }, elevationMm: 0 })
    const flat = filterWorldForAudience(doc, 'gm')
    doc.relations = { enabled: false, spatialVersion: 2 }
    doc.floors[0].heightfield = sculptedView((x, z) => x === 3 && z === 3 ? 450 : 0).floor.heightfield
    doc.props[0] = { ...doc.props[0], elevationMm: 450, supportElevationMm: 450 }
    const scene = prepareSpatialScene(filterSceneForAudience(doc, 'gm'))
    const sculpt = () => engine.loadView(scene.floors[0], pack, { spatial: { scene, composition: 'single' } }, 'edit')
    try {
      engine.loadView(flat, pack)
      const root = engine.getViewportRoot()!, prop = root.getObjectByName('prop')!
      const pond = meshNamed(root, 'water-surface')
      sculpt()
      expect(engine.getSpatialQuery()).toBeUndefined()
      settle()
      const raised = meshNamed(root, 'water-surface')
      expect(raised).not.toBe(pond)
      expect(engine.getViewportRoot()).toBe(root)
      expect(engine.getSpatialQuery()).toBeDefined()
      expect(prop.position.y).toBeCloseTo(.45)
      engine.loadView(structuredClone(flat), pack, undefined, 'edit')
      settle()
      expect(engine.getSpatialQuery()).toBeUndefined()
      expect(meshNamed(root, 'water-surface')).toBe(pond)
      expect(prop.position.y).toBeCloseTo(0)
      sculpt()
      settle()
      expect(meshNamed(root, 'water-surface')).toBe(raised)
      expect(root.getObjectByName('prop')).toBe(prop)
      expect(prop.position.y).toBeCloseTo(.45)
    } finally { engine.dispose() }
  })

  it('finishes an interior stroke in place and matches fresh ground, including the tinted one-ring and water', () => {
    const { engine, settle } = interactiveEngine(), pack = mockPack()
    const tracker = new ResourceTracker()
    const pond: WorldViewV2['terrainAreas'][number] = { id: 'pond', kind: 'water', floorId: 'floor', material: 'water-stream',
      visibility: 'public', priority: 1, elevationMm: -80, polygonMm: rect(1000, 1000, 4000, 4000) }
    const prop = { ...testProp, positionMm: { x: 16000, y: 9000 }, elevationMm: 0 }
    const edit = (height: number, x = 16, z = 9) => sculptedView((a, b) => a === x && b === z ? height : 80, {
      boundsMm: { x: 0, y: 0, width: 20000, height: 14000 }, terrainAreas: [pond], props: [prop],
    })
    const before = edit(110), after = edit(980)
    try {
      engine.loadView(before, pack)
      const root = engine.getViewportRoot()!, ground = meshNamed(root, 'terrain-ground'), water = meshNamed(root, 'water-surface')
      const fresh = buildTerrain(after, pack, tracker)
      engine.loadView(after, pack)
      expect(engine.getRenderMetrics().refining).toBeUndefined()
      expect(meshNamed(root, 'terrain-ground')).toBe(ground)
      expect(meshNamed(root, 'water-surface')).toBe(water)
      expect(root.getObjectByName('prop')!.position.y).toBeCloseTo(0.98)
      for (const mesh of [ground, water]) {
        const reference = meshNamed(fresh.group, mesh.name).geometry
        for (const key of ['position', 'normal', 'uv', 'color']) {
          expect(mesh.geometry.getAttribute(key).array).toEqual(reference.getAttribute(key).array)
        }
      }
      engine.loadView(before, pack)
      expect(meshNamed(root, 'terrain-ground')).toBe(ground)
      expect(rayHits([ground], [16, 5, 9], [0, -1, 0])[0].point.y).toBeCloseTo(0.11)
      // A stroke on the bank needs a fresh bed, including after undo.
      engine.loadView(edit(900, 4, 3), pack)
      expect(engine.getRenderMetrics().refining).toBe(true)
      settle()
      expect(meshNamed(root, 'water-surface')).not.toBe(water)
      engine.loadView(before, pack)
      settle()
      expect(meshNamed(root, 'water-surface').geometry.getAttribute('fluidControl').array)
        .toEqual(water.geometry.getAttribute('fluidControl').array)
    } finally { tracker.disposeAll(); engine.dispose() }
  })

  it('uses the latest dry edit for the rain and drying atlas, exactly like a full rebuild', () => {
    const { engine } = interactiveEngine(), reference = interactiveEngine(), pack = mockPack()
    const before = sculptedView(() => 120)
    const after = sculptedView((x, z) => x === 6 && z === 6 ? 2000 : 120)
    const pixels = (e: SceneweaveThreeEngine) => {
      const ground = meshNamed(e.getViewportRoot()!, 'terrain-ground')
      const shader = { ...THREE.ShaderLib.standard, uniforms: { ...THREE.ShaderLib.standard.uniforms } } as Parameters<THREE.Material['onBeforeCompile']>[0]
      ;(ground.material as THREE.Material).onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      return (shader.uniforms.rainAtlas.value as THREE.DataTexture).image.data!.slice()
    }
    try {
      engine.loadView(before, pack)
      engine.loadView(after, pack)
      expect(engine.getRenderMetrics().refining).toBeUndefined()
      reference.engine.loadView(after, pack)
      for (const weather of ['rain', 'clear'] as const) {
        const env = { ...after.environment, weather, visuals3D: { surface: { drying: 45 } } }
        engine.setEnvironment(env)
        reference.engine.setEnvironment(env)
        expect(pixels(engine)).toEqual(pixels(reference.engine))
      }
    } finally { engine.dispose(); reference.engine.dispose() }
  })

  it('reuses only matching brush cuts, preserving room interiors, water and changed footprints', () => {
    const pack = mockPack()
    const tracker = new ResourceTracker(), cache = { editable: true, fluid: new FluidMeshCache(), ground: undefined }
    const rooms = [room, { ...room, id: 'next', polygonMm: rect(7200, 2100, 9400, 5000) },
      { ...room, id: 'partial', polygonMm: rect(8400, 3300, 10000, 6300) }]
    const pond: WorldViewV2['terrainAreas'][number] = { id: 'pond', kind: 'water', floorId: 'floor', material: 'water-stream',
      visibility: 'public', priority: 1, elevationMm: -80, polygonMm: rect(5000, 8400, 9500, 9400) }
    const flat = fixtureView({ rooms, terrainAreas: [pond] })
    const raised = sculptedView((x, y) => x * 20 + y * 10, flat)
    try {
      finishBuild(prepareSculptGrid(flat, cache, () => pack))
      const plan = cache.ground
      expect(plan).toBeDefined()
      for (const view of [raised, { ...raised, rooms: [room] }]) {
        const warm = buildTerrain(view, pack, tracker, 'blend-2d', true, undefined, 'balanced', cache)
        expect(cache.ground === plan).toBe(view === raised)
        const fresh = buildTerrain(view, pack, tracker)
        const mesh = meshNamed(warm.group, 'terrain-ground'), expected = meshNamed(fresh.group, 'terrain-ground')
        expect(mesh.geometry.index!.array).toEqual(expected.geometry.index!.array)
        for (const key of ['position', 'normal', 'uv', 'color']) {
          expect(mesh.geometry.getAttribute(key).array).toEqual(expected.geometry.getAttribute(key).array)
        }
      }
    } finally { tracker.disposeAll() }
  })

  it('shares detail programs within a view, keeping the prototype and other light pools independent', async () => {
    const { engine, renderer } = interactiveEngine()
    const source = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))
    const prototype = new THREE.Group().add(source)
    const tracker = new ResourceTracker(), other = new ResourceTracker()
    const clone = (owner: ResourceTracker) => owner.trackObject(clonePackAssetScene(prototype, owner))
    const material = (node: THREE.Group) => (node.children[0] as THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>).material
    const first = clone(tracker), second = clone(tracker), separate = clone(other)
    const compile = vi.fn(async () => {})
    renderer.extensions.has.mockImplementation(name => name === 'KHR_parallel_shader_compile')
    Object.assign(renderer, { compileAsync: compile })
    try {
      const pack = mockPack()
      engine.loadView(fixtureView(), pack)
      engine.loadView(fixtureView({ rooms: [room], buildings: [building], walls: [frontWall] }), pack)
      const wall = engine.getViewportRoot()!.getObjectByName('wall')!
      await Promise.all([prepareArchitectureDetail(wall, first), prepareArchitectureDetail(wall, second)])
      expect(compile).toHaveBeenCalledTimes(1)
      expect(renderer.getRenderTarget()).toBeNull()
      expect(material(first).customProgramCacheKey()).toContain('-lamp-pool')
      expect(material(second)).toBe(material(first))
      expect(source.material.customProgramCacheKey()).not.toContain('-lamp')
      expect(material(separate).customProgramCacheKey()).not.toContain('-lamp')
      expect(material(first).map).not.toBe(source.material.map)
      const dispose = vi.spyOn(material(first), 'dispose')
      const shared = vi.spyOn(source.material, 'dispose')
      tracker.disposeAll()
      expect(dispose).toHaveBeenCalledTimes(1)
      expect(shared).not.toHaveBeenCalled()
    } finally { engine.dispose(); tracker.disposeAll(); other.disposeAll(); source.material.map?.dispose(); source.material.dispose(); source.geometry.dispose() }
  })

  it.each(['cancel', 'place', 'player', 'dispose'])('releases a staged house exactly once on %s', async action => {
    const { engine, renderer, tick } = interactiveEngine()
    const pack = mockPack({ getTownFrontageStyle: () => ({ windowStyle: 'medieval-mullion' }) })
    const frontage = { storeys: 1, roofTone: 'clay', facadeSeed: 3 } as const
    const stamp = { room: { ...room, wallStyle: frontWall.style }, roof: building.roof, frontage,
      openings: [{ ...windowOpening, edgeIndex: 0 }] }
    const map = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)
    map.needsUpdate = true
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map }))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(() => glbFixture(new THREE.Group().add(mesh)))
    const compile = vi.fn(async (group: THREE.Group) => group)
    const initTexture = vi.fn()
    renderer.extensions.has.mockImplementation(name => name === 'KHR_parallel_shader_compile')
    Object.assign(renderer, { compileAsync: compile, initTexture })
    const shared = vi.spyOn(map, 'dispose')
    const enabled = THREE.Cache.enabled
    const empty = fixtureView()
    try {
      engine.loadView(empty, pack)
      engine.setPaused(true)
      vi.stubGlobal('document', {})
      const fetch = vi.fn(async () => Response.json({
        format: 'sceneweave-pack-assets', schemaVersion: 1, packId: 'fixture', version: '1',
        license: 'MIT', attribution: 'Fixture', models: [], architecture: { 'window-wide': ['pane.glb'] },
      }))
      vi.stubGlobal('fetch', fetch)
      setInstalledAssetPacksForTesting([])
      const offline = engine.prepareBuildingMaterials([stamp])
      tick()
      offline?.()
      expect(fetch).not.toHaveBeenCalled()
      setInstalledAssetPacksForTesting(['fixture'])
      const stale = engine.prepareBuildingMaterials([stamp])
      tick()
      const stop = engine.prepareBuildingMaterials([stamp, stamp])
      stale?.()
      tick()
      await vi.waitFor(() => expect(compile).toHaveBeenCalledOnce())
      tick()
      const staged = compile.mock.calls[0][0].children[0] as typeof mesh
      expect(staged.material.map).not.toBe(map)
      expect(initTexture).toHaveBeenCalledExactlyOnceWith(staged.material.map)
      expect(engine.getViewportRoot()!.getObjectByName('arch-window-wide')).toBeUndefined()
      const disposed = [staged.material, staged.geometry, staged.material.map!].map(value => vi.spyOn(value, 'dispose'))
      if (action === 'place') {
        const house = { ...room, frontage: { ...frontage, roof: stamp.roof, wallStyle: frontWall.style } }
        engine.loadView(fixtureView({ rooms: [house], buildings: [building], walls: [frontWall] }), pack)
        stop?.()
        await vi.waitFor(() => expect(engine.getViewportRoot()!.getObjectByName('arch-window-wide')).toBeDefined())
        const pane = engine.getViewportRoot()!.getObjectByName('arch-window-wide')!.children[0] as typeof mesh
        expect(pane.material).toBe(staged.material)
        expect(pane.geometry).toBe(staged.geometry)
        for (const spy of disposed) expect(spy).not.toHaveBeenCalled()
        engine.loadView(empty, pack)
        engine.setPaused(false)
        tick()
        expect(engine.getViewportRoot()!.getObjectByName('arch-window-wide')).toBeUndefined()
      } else if (action === 'player') {
        engine.loadView(fixtureView({ audience: 'player' }), pack)
        expect(engine.prepareBuildingMaterials([stamp])).toBeUndefined()
      } else if (action === 'dispose') engine.dispose()
      else stop?.()
      expect(load).toHaveBeenCalledOnce()
      for (const spy of disposed) expect(spy).toHaveBeenCalledOnce()
      stop?.()
      engine.dispose()
      for (const spy of disposed) expect(spy).toHaveBeenCalledOnce()
      expect(shared).not.toHaveBeenCalled()
    } finally {
      engine.dispose()
      clearBuiltinHeroModelCache()
      THREE.Cache.enabled = enabled
      mesh.geometry.dispose()
      map.dispose()
      mesh.material.dispose()
    }
  })

  it('warms seeded fill materials once, without mounting drafts or touching shared GLB resources', async () => {
    const { engine, renderer } = interactiveEngine()
    const pack = mockPack({ canUseCachedModel: () => true, renderRecipe: {
      surface: { stone: { relief: .45, staining: .25, moss: .35, importedWeight: .5 } },
    } })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: .5 }))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(() => glbFixture(new THREE.Group().add(mesh)))
    const compile = vi.fn(async (group: THREE.Group) => group)
    renderer.extensions.has.mockImplementation(name => name === 'KHR_parallel_shader_compile')
    Object.assign(renderer, { compileAsync: compile })
    const fetch = vi.fn(async () => Response.json({
      format: 'sceneweave-hero-models', schemaVersion: 1, license: 'MIT', attribution: 'Fixture',
      models: [{ id: 'fixture', category: testProp.category, license: 'MIT', file: 'fixture.glb', defaultSizeMm: testProp.sizeMm }],
    }))
    const draft = { ...testProp, modelSeed: 3 }
    const shared = vi.spyOn(mesh.material.map!, 'dispose')
    try {
      engine.loadView(fixtureView(), pack)
      vi.stubGlobal('document', {})
      vi.stubGlobal('fetch', fetch)
      expect(engine.preparePropFill([testProp])).toBeUndefined()
      engine.preparePropFill([{ ...draft, modelAssetId: 'custom' }])
      expect(fetch).not.toHaveBeenCalled()
      engine.preparePropFill([draft])?.()
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
      expect(compile).not.toHaveBeenCalled()
      engine.preparePropFill([draft, draft])
      engine.preparePropFill([draft])
      await vi.waitFor(() => expect(compile).toHaveBeenCalledTimes(2))
      const [single, batch] = compile.mock.calls[0][0].children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]
      expect(batch).toBeInstanceOf(THREE.InstancedMesh)
      expect(batch.material).not.toBe(single.material)
      expect(single.material.customProgramCacheKey()).toContain('-lamp-pool')
      expect(batch.material.customProgramCacheKey()).toContain('/sw-surface/')
      const [depth, depthBatch] = compile.mock.calls[1][0].children as THREE.Mesh[]
      expect(depth.material).toBeInstanceOf(THREE.MeshDepthMaterial)
      expect(depthBatch).toBeInstanceOf(THREE.InstancedMesh)
      expect(depthBatch.material).toMatchObject({ alphaTest: .5 })
      expect(mesh.material.customProgramCacheKey()).not.toContain('-lamp')
      expect(engine.getRenderMetrics().propCount).toBe(0)
      const released = vi.spyOn(batch.material, 'dispose')
      engine.loadView(fixtureView({ audience: 'player' }), pack)
      expect(engine.preparePropFill([draft])).toBeUndefined()
      engine.dispose()
      expect(released).toHaveBeenCalledOnce()
      expect(shared).not.toHaveBeenCalled()
    } finally {
      engine.dispose()
      clearBuiltinHeroModelCache()
      mesh.geometry.dispose()
      mesh.material.map!.dispose()
      mesh.material.dispose()
    }
  })

  it('lifts only a live placement and keeps the final wall pose in captures and on undo', () => {
    const { engine, tick, renderer } = interactiveEngine(), pack = mockPack()
    const house = fixtureView({ rooms: [room], buildings: [building], walls: [frontWall] })
    try {
      engine.loadView(house, pack)
      const wall = engine.getViewportRoot()!.getObjectByName('wall')!
      engine.setPlacementMotion(() => new Map([[frontWall.id, { baseMm: frontWall.elevationMm, heightScale: 0.5 }]]))
      renderer.render.mockImplementationOnce(() => expect(wall.scale.y).toBe(0.5))
      tick()
      expect(wall.scale.y).toBe(1)
      renderer.render.mockImplementationOnce(() => expect(wall.scale.y).toBe(1))
      engine.capturePng()
      engine.setPlacementMotion()
      engine.loadView(fixtureView(), pack)
      tick()
      expect(engine.getViewportRoot()!.getObjectByName('wall')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('keeps distant walls, rebuilds exposed foundations, and cancels an interrupted cut on undo', () => {
    const { engine, settle, tick } = interactiveEngine(), pack = mockPack()
    const house = { rooms: [{ ...room, elevationMm: 0 }], buildings: [building], walls: [{ ...frontWall, elevationMm: 0 }] }
    const flat = fixtureView(house)
    const hill = sculptedView((x, z) => x === 9 && z === 9 ? 650 : 0, house)
    const cut = sculptedView((x, z) => x === 4 && z === 1 ? -700 : 0, house)
    try {
      engine.loadView(flat, pack)
      const root = engine.getViewportRoot()!, wall = root.getObjectByName('wall')!
      engine.loadView(hill, pack)
      settle()
      expect(root.getObjectByName('wall')).toBe(wall)
      engine.loadView(cut, pack)
      tick()
      engine.loadView(hill, pack)
      settle()
      expect(root.getObjectByName('wall-foundation-skirt')).toBeUndefined()
      engine.loadView(cut, pack)
      settle()
      const skirt = meshNamed(root, 'wall-foundation-skirt')
      expect(skirt.userData.wallId).toBe(frontWall.id)
      engine.loadView(flat, pack)
      settle()
      expect(root.getObjectByName('wall-foundation-skirt')).toBeUndefined()
    } finally { engine.dispose() }
  })

  it('rebuilds rock batches as interior sculpting creates, moves and removes a steep host', () => {
    const { engine, settle } = interactiveEngine()
    const pack = mockPack()
    const boundsMm = { x: 0, y: 0, width: 64000, height: 32000 }
    const sculpt = (height: number) => sculptedView((x, y) =>
      200 + Math.max(0, Math.min(height, 1000 * Math.min(x - 5, 59 - x, y - 5, 27 - y))), { boundsMm })
    const flat = sculpt(0), steep = sculpt(8000), edited = sculpt(6000)
    const compile = vi.spyOn(terrainModule, 'compileRockMassPlan')
    try {
      engine.loadView(flat, pack)
      expect(compile).not.toHaveBeenCalled()
      const root = engine.getViewportRoot()!
      const rocks = () => root.getObjectByName('rock-masses')
      expect(rocks()).toBeUndefined()
      engine.loadView(steep, pack)
      settle()
      const first = rocks()
      expect(first).toBeDefined()
      const positions = (rockGroup: THREE.Object3D) => rockGroup.children.flatMap(batch =>
        Array.from((batch as THREE.InstancedMesh).instanceMatrix.array))
      const initial = positions(first!)

      engine.loadView(edited, pack)
      settle()
      expect(rocks()).toBeDefined()
      expect(rocks()).not.toBe(first)
      expect(positions(rocks()!)).not.toEqual(initial)

      compile.mockClear()
      engine.loadView(flat, pack)
      settle()
      expect(engine.getViewportRoot()).toBe(root)
      expect(rocks()).toBeUndefined()
      expect(compile).not.toHaveBeenCalled()
    } finally { engine.dispose() }
  })

  it('makes relief pickable before refinement and keeps the last stroke when builds are interrupted', () => {
    const { engine, settle } = interactiveEngine()
    const pack = mockPack()
    const prop = { ...testProp, positionMm: { x: 6000, y: 6000 }, elevationMm: 0 }
    const floor = { ...fixtureView().floor, nature: createNaturalSurface() }
    const edit = (height: number) => sculptedView((x, z) => x === 6 && z === 6 ? height : 10, { floor, props: [prop] })
    const a = edit(100), b = edit(600), c = edit(1200)
    try {
      engine.loadView(a, pack)
      const root = engine.getExportSceneRoot()!, model = root.getObjectByName('prop')!
      const ground = () => meshNamed(root, 'terrain-ground')
      const first = ground()
      engine.loadView(b, pack)
      expect(engine.getRenderMetrics().refining).toBe(true)
      expect(ground()).toBe(first)
      const check = (view: WorldViewV2) => {
        const y = createTerrainProvider(view).getGroundHeightAt(6, 6)
        expect(model.position.y).toBeCloseTo(y)
        expect(rayHits([ground()], [6, 5, 6], [0, -1, 0])[0].point.y).toBeCloseTo(y)
        const geometry = ground().geometry
        const full = geometry.clone()
        full.computeVertexNormals()
        expect(geometry.getAttribute('normal').array).toEqual(full.getAttribute('normal').array)
        full.dispose()
      }
      check(b)
      engine.loadView(c, pack)
      engine.loadView(b, pack)
      settle()
      check(b)
      expect(ground()).not.toBe(first)
      engine.loadView(c, pack)
      settle()
      check(c)
      engine.loadView(a, pack)
      settle()
      check(a)
      expect(root.getObjectByName('prop')).toBe(model)
      expect(root.getObjectsByProperty('name', 'terrain-ground')).toHaveLength(1)
    } finally { engine.dispose() }
  })

  it('draws a raised draft in the next frame without changing the pick or capture geometry', () => {
    const { engine, renderer, tick } = interactiveEngine()
    const view = sculptedView(() => 200), draft = sculptedView(() => 700).floor.heightfield
    try {
      engine.loadView(view, mockPack())
      const ground = meshNamed(engine.getExportSceneRoot()!, 'terrain-ground')
      const committed = ground.geometry
      const height = () => ground.geometry.getAttribute('position').getY(0)
      const original = height()
      engine.setTerrainPreview({ analysis: 'off', brush: { mode: 'raise', radiusMm: 600, strengthMm: 500 },
        pointMm: { x: 3000, y: 3000 }, draft })
      renderer.render.mockImplementationOnce(() => {
        expect(ground.geometry).not.toBe(committed)
        expect(height()).toBeCloseTo(original + 0.5)
      })
      tick()
      expect(ground.geometry).toBe(committed)
      expect(height()).toBe(original)
      renderer.render.mockImplementationOnce(() => { expect(ground.geometry).toBe(committed) })
      engine.capturePng()
      engine.setTerrainPreview(null)
      tick()
      expect(height()).toBe(original)
    } finally { engine.dispose() }
  })

  it.each([false, true])('refreshes slope bands on the refitted mesh with deferred ground cover %s', deferred => {
    const { engine, renderer, tick } = interactiveEngine()
    const pack = mockPack()
    const floor = { ...fixtureView().floor, nature: deferred ? createNaturalSurface() : undefined }
    const a = sculptedView(() => 200, { floor })
    const b = sculptedView((x, z) => x === 6 && z === 6 ? 1400 : 200, { floor })
    const brush = { mode: 'raise' as const, radiusMm: 1200, strengthMm: 500 }
    try {
      engine.loadView(a, pack)
      const root = engine.getExportSceneRoot()!
      const ground = meshNamed(root, 'terrain-ground')
      const committed = ground.geometry
      engine.setTerrainPreview({ analysis: 'slope', brush, draft: b.floor.heightfield })
      const preview = root.parent!.getObjectByName('terrain-preview')!
      const layer = meshes(preview, m => m.material instanceof THREE.ShaderMaterial)[0]
      const bands = () => (layer.material as THREE.ShaderMaterial).uniforms.bands.value as THREE.DataTexture
      const first = bands()
      renderer.render.mockImplementationOnce(() => {
        expect(layer.geometry).toBe(ground.geometry)
        expect(layer.geometry).not.toBe(committed)
      })
      tick()
      expect(layer.geometry).toBe(committed)
      engine.setTerrainPreview({ analysis: 'slope', brush })
      expect(bands()).toBe(first)
      engine.loadView(b, pack)
      expect(engine.getRenderMetrics().refining).toBe(deferred ? true : undefined)
      expect(layer.geometry).toBe(committed)
      expect(bands()).not.toBe(first)
      expect(bands().image.data!.some((byte, index) => byte !== first.image.data![index])).toBe(true)
    } finally { engine.dispose() }
  })

  it('drapes the blank floor, blades and plinth over the first cut, then restores them on cancel and capture', () => {
    const { engine, renderer, tick, settle } = interactiveEngine()
    const doc = createBlankMapProject({ widthMm: 12000, heightMm: 12000 })
    doc.environment.stageMode = 'plinth'
    const view = filterWorldForAudience(doc, 'gm')
    const draft = sculptedView(() => -400).floor.heightfield
    try {
      engine.loadView(view, mockPack())
      settle()
      const root = engine.getExportSceneRoot()!
      const ground = meshNamed(root, 'terrain-ground')
      const deck = root.getObjectByName('diorama-plinth')!
      const skirt = meshNamed(root, 'ground-skirt')
      const grass = meshes(root.parent!, mesh => mesh.visible && mesh.name === 'natural-grass-chunk')[0]
      const anchor = grass.geometry.getAttribute('grassAnchor')
      const original = anchor.getY(0)
      const level = () => ground.geometry.getAttribute('position').getY(0)
      engine.setTerrainPreview({ analysis: 'off', brush: { mode: 'lower', radiusMm: 1500, strengthMm: 400 },
        pointMm: { x: 3000, y: 3000 }, draft })
      const check = () => {
        expect(level()).toBeCloseTo(-0.4)
        expect(deck.position.y).toBeCloseTo(-0.4)
        expect(skirt.geometry.getAttribute('position').getY(0)).toBeCloseTo(-0.404)
        expect(anchor.getY(0)).toBeCloseTo(original - 0.4)
      }
      renderer.render.mockImplementationOnce(check)
      tick()
      expect(deck.position.y).toBe(0)
      expect(level()).toBe(0)
      renderer.render.mockImplementationOnce(check)
      tick()
      renderer.render.mockImplementationOnce(() => { expect(anchor.getY(0)).toBe(original) })
      engine.capturePng()
      tick()
      engine.setTerrainPreview(null)
      tick()
      expect(anchor.getY(0)).toBe(original)
      expect(level()).toBe(0)
    } finally { engine.dispose() }
  })

  it('shows the first displacement over a flat plinth until the last consecutive edit settles', () => {
    const { engine, settle } = interactiveEngine()
    const pack = mockPack()
    try {
      engine.loadView(fixtureView(), pack)
      const root = engine.getExportSceneRoot()!
      const pending = () => root.parent!.getObjectByName('pending-footprints')
      engine.loadView(sculptedView(() => 200), pack)
      const first = pending()!
      expect(first.children).toHaveLength(1)
      engine.loadView(sculptedView(() => 650), pack)
      expect(first.parent).toBeNull()
      expect(pending()).toBeDefined()
      settle()
      expect(pending()).toBeUndefined()
      expect(meshNamed(root, 'terrain-ground').geometry.getAttribute('position').getY(0)).toBeCloseTo(0.65)
    } finally { engine.dispose() }
  })

  it('ignores aborted requests and applies a pure quality switch without disposing the live world', async () => {
    const { engine, renderer, settle } = interactiveEngine()
    const pack = mockPack()
    const view = fixtureView({ props: [testProp] })
    try {
      engine.loadView(view, pack)
      const first = engine.getExportSceneRoot()!
      const release = vi.spyOn(meshNamed(first, 'lamp-base').geometry, 'dispose')
      const installs = engine.getRenderMetrics().effects!.performance!.installations
      const stop = new AbortController()
      stop.abort()
      await engine.prepareSettings('high', 'blend-2d', stop.signal)
      expect(engine.getQuality()).toBe('balanced')
      await engine.prepareSettings('high', 'blend-2d', new AbortController().signal)
      expect(engine.getExportSceneRoot()).toBe(first)
      expect(engine.getRenderMetrics()).toMatchObject({ propCount: 1, quality: 'high',
        effects: { performance: { installations: installs } } })
      expect(renderer.getRenderTarget()).toBeNull()
      settle()
      expect(release).not.toHaveBeenCalled()
    } finally { engine.dispose() }
  })

  it('displays new architecture immediately, removes superseded water previews and flushes a capture', () => {
    const { engine, renderer, settle } = interactiveEngine()
    const pack = mockPack()
    const view = fixtureView()
    const house = { ...view, rooms: [room], walls: [frontWall], buildings: [building] }
    const pond = fixtureView({ ...house, terrainAreas: [{ id: 'pond', kind: 'water', floorId: 'floor', visibility: 'public',
      polygonMm: rect(7000, 8000, 10000, 10000), elevationMm: 0, material: 'water-stream', priority: 2 }] })
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!, scene = renderer.render.mock.calls.at(-1)![0]
      engine.loadView(house, pack)
      const floor = meshNamed(root, 'room-floor')
      engine.loadView(pond, pack)
      expect(scene.getObjectByName('pending-footprints')).toBeDefined()
      expect(root.getObjectByName('pending-footprints')).toBeUndefined()
      engine.loadView(house, pack)
      settle()
      expect(scene.getObjectByName('pending-footprints')).toBeUndefined()
      expect(root.getObjectByName('water-surface')).toBeUndefined()
      expect(meshNamed(root, 'room-floor')).toBe(floor)
      engine.loadView(pond, pack)
      engine.capturePng()
      expect(engine.getRenderMetrics().refining).toBeUndefined()
      expect(root.getObjectByName('water-surface')).toBeDefined()
      expect(scene.getObjectByName('pending-footprints')).toBeUndefined()
      engine.loadView(view, pack)
      expect(root.getObjectByName('room-floor')).toBeUndefined()
      engine.clearViewport()
      expect(renderer.clear).toHaveBeenCalled()
      expect(root.parent).toBeNull()
      expect(engine.getExportSceneRoot()).toBeNull()
      expect(engine.getRenderMetrics().propCount).toBe(0)
      expect(engine.pickPlacement(400, 300)).toBeNull()
      expect(engine.getRenderMetrics().refining).toBeUndefined()
      engine.loadView({ ...view, audience: 'player' }, pack)
      expect(engine.getExportSceneRoot()?.getObjectByName('water-surface')).toBeUndefined()
    } finally { engine.dispose() }
  })
})

describe('Three view prop placement', () => {
  function clientAt(camera: THREE.Camera, at: THREE.Vector3, eye: THREE.Vector3): [number, number] {
    camera.position.copy(eye)
    camera.lookAt(at)
    camera.updateMatrixWorld()
    const ndc = at.clone().project(camera)
    return [(ndc.x + 1) * 400, (1 - ndc.y) * 300]
  }

  it.each([false, true])('keeps sculpt strokes on visible ground during a staged relief edit (already spatial %s)', spatial => {
    const { engine, renderer } = createTestEngine({ interactive: true })
    const pack = mockPack()
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    if (spatial) doc.relations = { enabled: false, spatialVersion: 2 }
    doc.terrainAreas.push({ id: 'pond', floorId: 'ground', kind: 'water', material: 'water-stream',
      elevationMm: 0, priority: 1, visibility: 'public', polygonMm: rect(7000, 7000, 10000, 10000) })
    const options = { mode: 'ground', sculpt: true } as const
    const load = () => {
      const scene = prepareSpatialScene(filterSceneForAudience(doc, 'gm'))
      engine.loadView(scene.floors[0], pack, { spatial: { scene, composition: 'single' } }, 'edit')
    }
    try {
      if (spatial) load()
      else engine.loadView(filterWorldForAudience(doc, 'gm'), pack)
      const root = engine.getViewportRoot()
      const camera = renderer.render.mock.calls.at(-1)![1]
      const dry = clientAt(camera, new THREE.Vector3(3, 0, 3), new THREE.Vector3(3, 5, 4))
      const points = Array.from({ length: 6 }, (_, i) => engine.pickPlacement(dry[0] + i * 6, dry[1] + i, options))
      expect(points[0]).toMatchObject({ positionMm: { x: 3000, y: 3000 } })
      expect(points.every(Boolean)).toBe(true)
      doc.relations = { enabled: false, spatialVersion: 2 }
      doc.floors[0].implicitWaterLevel = 'inset'
      for (let i = 1; i < points.length; i++) {
        doc.floors[0].heightfield = sculptedView((x, z) => x === 6 && z === 6 ? i * 400 : 0).floor.heightfield
        load()
        expect(engine.getRenderMetrics().refining).toBe(true)
        expect(engine.pickPlacement(dry[0] + i * 6, dry[1] + i, options)).toEqual(points[i])
        expect(engine.pickPlacement(...dry, { mode: 'ground' })).toBeNull()
        expect(engine.pickPlacement(...dry, { ...options, previewVoid: true })).toBeNull()
        expect(engine.tracePointer(...dry)).toBeUndefined()
        expect(engine.getViewportRoot()).toBe(root)
      }
      const wet = clientAt(camera, new THREE.Vector3(8, 0, 8), new THREE.Vector3(8, 5, 9))
      expect(engine.pickPlacement(...wet, options)).toBeNull()
      const point = clientAt(camera, new THREE.Vector3(3, 0, 3), new THREE.Vector3(3, 5, 4))
      doc.terrainAreas[1] = { ...doc.terrainAreas[1], polygonMm: rect(2000, 2000, 4000, 4000) }
      load()
      expect(engine.pickPlacement(...point, options)).toBeNull()
      const player = prepareSpatialScene(filterSceneForAudience(doc, 'player'))
      engine.loadView(player.floors[0], pack, { spatial: { scene: player, composition: 'single' } }, 'edit')
      expect(engine.pickPlacement(...point, options)).toBeNull()
    } finally { engine.dispose() }
  })

  it('picks a tabletop, its room floor and each accessible side of a wall with independent selection', () => {
    const onSelect = vi.fn()
    const { engine, renderer, canvas } = createTestEngine({ onSelect })
    const desk: PropV2 = { ...testProp, id: 'desk', name: 'Desk', category: 'generic', glow: undefined,
      roomId: room.id, volumeKind: 'table', positionMm: { x: 3200, y: 3900 }, elevationMm: room.elevationMm,
      sizeMm: { width: 1400, depth: 900, height: 800 }, rotationDeg: 0 }
    const view = fixtureView({ rooms: [room], walls: [{ ...frontWall, openings: [] }], props: [desk] })
    const pack = mockPack()
    try {
      engine.loadView(view, pack)
      const camera = renderer.render.mock.calls.at(-1)![1]
      const deskNode = engine.getExportSceneRoot()!.getObjectByName('prop')!
      const top = new THREE.Box3().setFromObject(deskNode).max.y
      const aim = new THREE.Vector3(3.2, top, 3.9)
      const screen = clientAt(camera, aim, new THREE.Vector3(3.3, 5, 4.1))
      expect(engine.pickPlacement(...screen)).toMatchObject({ kind: 'surface', targetId: desk.id, roomId: room.id,
        positionMm: desk.positionMm, elevationMm: Math.round(top * 1000) })
      expect(engine.pickPlacement(...screen, { mode: 'ground' })).toMatchObject({ kind: 'ground', targetId: room.id, elevationMm: room.elevationMm })
      expect(engine.pickPlacement(...screen, { mode: 'surface', rotationDeg: -90 })).toMatchObject({ kind: 'surface', rotationDeg: 270 })
      expect(engine.pickPlacement(...screen, { ignorePropId: desk.id })).toMatchObject({ kind: 'ground', targetId: room.id })

      const tap = () => {
        for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(Object.assign(new Event(type), {
          pointerId: 1, isPrimary: true, button: 0, pointerType: 'mouse', clientX: screen[0], clientY: screen[1],
        }))
      }
      const raycast = vi.spyOn(THREE.Raycaster.prototype, 'intersectObject')
      engine.setSelectionEnabled(false)
      tap()
      expect(raycast).not.toHaveBeenCalled()
      expect(onSelect).not.toHaveBeenCalled()
      engine.setSelectionEnabled(true)
      tap()
      expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: desk.id }))

      const outside = clientAt(camera, new THREE.Vector3(4, 1.3, 1.88), new THREE.Vector3(4, 1.3, 0.75))
      expect(engine.pickPlacement(...outside, { mode: 'wall', sizeMm: { depth: 400 } })).toMatchObject({
        kind: 'wall', positionMm: { x: 4000, y: 1680 }, rotationDeg: 180, elevationMm: 1300, targetId: frontWall.id,
      })
      const inside = clientAt(camera, new THREE.Vector3(4, 1.3, 2.12), new THREE.Vector3(4, 1.3, 3.1))
      expect(engine.pickPlacement(...inside, { mode: 'wall', sizeMm: { depth: 400 } })).toMatchObject({
        kind: 'wall', positionMm: { x: 4000, y: 2320 }, rotationDeg: 0, elevationMm: 1300, roomId: room.id, targetId: frontWall.id,
      })
      expect(engine.pickPlacement(...inside, { mode: 'wall', sizeMm: { width: 900, depth: 400 }, scale: 1.5, rotationDeg: 90 })).toMatchObject({
        kind: 'wall', positionMm: { x: 4000, y: 2795 }, rotationDeg: 90, elevationMm: 1300, roomId: room.id, targetId: frontWall.id,
      })
      engine.loadView({ ...view, audience: 'player' }, pack)
      expect(engine.pickPlacement(...inside)).toBeNull()
    } finally {
      engine.dispose()
    }
  })

  it('fits the brush core to the draft terrain and shows a grade line only for an active slope', () => {
    const { engine } = createTestEngine()
    const view = sculptedView(() => 0)
    const brush = { mode: 'slope' as const, radiusMm: 2000, strengthMm: 400, hardness: 0.5 }
    const preview = { analysis: 'off' as const, brush, pointMm: { x: 3000, y: 3000 } }
    try {
      engine.loadView(view, mockPack())
      engine.setTerrainPreview(preview)
      const group = engine.getExportSceneRoot()!.parent!.getObjectByName('terrain-preview')!
      const core = group.getObjectByName('brush-core') as THREE.LineLoop
      const axis = group.getObjectByName('slope-axis') as THREE.Line
      expect(core.visible).toBe(true)
      expect(axis.visible).toBe(false)
      expect(core.geometry.getAttribute('position').getX(0)).toBeCloseTo(4)
      const startMm = { x: 1000, y: 3000 }
      engine.setTerrainPreview({ ...preview, startMm, draft: sculptedView(col => col * 500).floor.heightfield })
      expect(axis.visible).toBe(true)
      const path = axis.geometry.getAttribute('position')
      expect(path.getX(0)).toBeCloseTo(1)
      expect(path.getX(path.count - 1)).toBeCloseTo(3)
      expect(path.getY(path.count - 1) - path.getY(0)).toBeCloseTo(1)
      expect(core.geometry.getAttribute('position').getY(0) - path.getY(path.count - 1)).toBeCloseTo(0.5)
      for (const hardness of [0, 1]) {
        engine.setTerrainPreview({ ...preview, brush: { ...brush, hardness } })
        expect(core.visible).toBe(false)
        expect(axis.visible).toBe(false)
      }
    } finally { engine.dispose() }
  })

  it('uploads only changed relief and its interpolation border on a large terrain stroke', () => {
    const { engine } = createTestEngine({ quality: 'high', surfaceTextureMode: 'blend-2d' })
    const boundsMm = { x: -20000, y: -5000, width: 60000, height: 54000 }
    const view = sculptedView(() => 300, { boundsMm })
    const draft = (col: number, row: number) =>
      sculptedView((x, y) => x === col && y === row ? 1500 : 300, { boundsMm }).floor.heightfield!
    const show = (x: number, y: number) => engine.setTerrainPreview({ analysis: 'off', draft: draft(x, y),
      brush: { mode: 'raise', radiusMm: 900, strengthMm: 1200 } })
    try {
      engine.loadView(view, mockPack())
      show(23, 12)
      const overlay = engine.getExportSceneRoot()!.parent!.getObjectByName('terrain-preview')!
      const { geometry } = meshes(overlay, m => m.material instanceof THREE.MeshBasicMaterial)[0]
      expect(geometry.drawRange.count).toBe(24)
      const position = geometry.getAttribute('position')
      expect(position.count).toBe(9)
      expect([position.getX(4), position.getZ(4)]).toEqual([3, 7])
      expect(position.getY(4)).toBeCloseTo(1.528)
      expect(geometry.getAttribute('color').getW(4)).toBeGreaterThan(0)
      expect(geometry.getAttribute('color').getW(0)).toBe(0)
      show(-1, -1)
      expect(geometry.drawRange.count).toBe(0)
      show(1, 1)
      expect(geometry.drawRange.count).toBe(24)
      show(0, 0)
      expect(geometry.drawRange.count).toBe(6)
      expect([position.getX(0), position.getZ(0)]).toEqual([-20, -5])
      expect(geometry.getAttribute('color').getW(0)).toBeGreaterThan(0)
    } finally { engine.dispose() }
  })

  it('keeps terrain diagnostics on the current ground across rebuilds, out of captures and away from players', () => {
    const { engine, renderer } = createTestEngine({ quality: 'high', surfaceTextureMode: 'blend-2d' })
    const pack = mockPack()
    const view = sculptedView((x, y) => 150 * x - 320 * y)
    const preview = { analysis: 'slope' as const, pointMm: { x: 3000, y: 3000 },
      brush: { mode: 'ridge' as const, radiusMm: 1800, strengthMm: 400 } }
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      const scene = root.parent!
      expect(scene.getObjectByName('terrain-preview')).toBeUndefined()
      engine.setTerrainPreview(preview)
      const overlay = scene.getObjectByName('terrain-preview')!
      const layers = () => meshes(overlay, m => m.material instanceof THREE.ShaderMaterial)
      const map = () => (layers()[0].material as THREE.ShaderMaterial).uniforms.bands.value as THREE.DataTexture
      expect(layers()[0].geometry).toBe(meshNamed(root, 'terrain-ground').geometry)
      expect(root.getObjectByName('terrain-preview')).toBeUndefined()
      const first = map(), release = vi.spyOn(first, 'dispose')
      const draft = sculptedView(() => 1250).floor.heightfield
      engine.setTerrainPreview({ ...preview, draft })
      expect(map()).toBe(first)
      const delta = meshes(overlay, m => m.material instanceof THREE.MeshBasicMaterial)[0]
      expect(delta.visible).toBe(true)
      expect(delta.geometry.getAttribute('color').getW(0)).toBeGreaterThan(0)
      // Cancel a stroke, then start a slope without moving. Its draft is the original grid.
      engine.setTerrainPreview(preview)
      engine.setTerrainPreview({ ...preview, draft: view.floor.heightfield })
      expect(delta.visible).toBe(false)
      engine.setTerrainPreview({ ...preview, draft })
      expect(delta.visible).toBe(true)
      renderer.render.mockImplementationOnce(() => { expect(overlay.visible).toBe(false) })
      expect(engine.capturePng()).toBe('data:image/png;base64,')
      expect(overlay.visible).toBe(true)
      engine.setQuality('balanced')
      expect(release).not.toHaveBeenCalled()
      expect(delta.visible).toBe(true)
      expect(map()).toBe(first)
      expect(layers()[0].geometry).toBe(meshNamed(engine.getExportSceneRoot()!, 'terrain-ground').geometry)
      engine.setSurfaceTextureMode('pure-3d')
      const ground = meshNamed(engine.getExportSceneRoot()!, 'terrain-ground')
      expect(layers()[0].geometry).toBe(ground.geometry)
      const retained = vi.spyOn(ground.geometry, 'dispose'), releaseBands = vi.spyOn(map(), 'dispose')
      engine.syncLayerView({ ...view, audience: 'player' })
      engine.setTerrainPreview(preview)
      expect(overlay.visible).toBe(false)
      expect(layers()).toHaveLength(0)
      expect(retained).not.toHaveBeenCalled()
      expect(releaseBands).toHaveBeenCalledTimes(1)
      engine.loadView({ ...view, audience: 'player' }, pack)
      expect(overlay.visible).toBe(false)
      expect(retained).toHaveBeenCalledTimes(1)
    } finally { engine.dispose() }
  })

  it('reuses the placement overlay, excludes it from exports and clears it across audiences', () => {
    const { engine, renderer } = createTestEngine()
    const view = fixtureView({ rooms: [room] })
    const pack = mockPack()
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      const scene = root.parent!
      const camera = renderer.render.mock.calls.at(-1)![1]
      const screen = clientAt(camera, new THREE.Vector3(4, 0.508, 4), new THREE.Vector3(4.2, 6, 4.2))
      const placement = engine.pickPlacement(...screen, { mode: 'ground', rotationDeg: 90 })!
      const preview = { kind: 'prop' as const, placement, sizeMm: { width: 800, depth: 400, height: 600 }, scale: 1.5,
        footprintMm: { width: 1500, depth: 3000 } }
      expect(scene.getObjectByName('placement-preview')).toBeUndefined()
      engine.setPlacementPreview(preview)
      const overlay = scene.getObjectByName('placement-preview')!
      const box = overlay.getObjectByName('placement-volume')!
      const geometry = (box.children[0] as THREE.Mesh).geometry
      const release = vi.spyOn(geometry, 'dispose')
      expect(overlay.position.toArray()).toEqual([4, 0.5, 4])
      expect(overlay.rotation.y).toBeCloseTo(-Math.PI / 2)
      expect(box.scale.x).toBeCloseTo(1.2)
      expect(box.scale.y).toBeCloseTo(0.9)
      expect(overlay.getObjectByName('placement-footprint')!.scale.toArray()).toEqual([1.5, 1, 3])

      engine.setPlacementPreview(null)
      expect(overlay.visible).toBe(false)
      engine.setPlacementPreview(preview)
      expect(scene.getObjectByName('placement-preview')).toBe(overlay)
      expect((box.children[0] as THREE.Mesh).geometry).toBe(geometry)
      expect(root.getObjectByName('placement-preview')).toBeUndefined()
      renderer.render.mockImplementationOnce(() => { expect(overlay.visible).toBe(false) })
      expect(engine.capturePng()).toBe('data:image/png;base64,')
      expect(overlay.visible).toBe(true)

      engine.setPlacementPreview({ ...preview, invalid: true })
      const outline = box.children[1] as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
      expect(outline.material.color.getHexString()).toBe('ff4646')

      engine.syncLayerView({ ...view, audience: 'player' })
      expect(overlay.visible).toBe(false)
      engine.setPlacementPreview(preview)
      expect(overlay.visible).toBe(false)
      expect(engine.pickPlacement(...screen)).toBeNull()
      engine.loadView(view, pack)
      expect(root.parent).toBeNull()
      expect(overlay.visible).toBe(false)
      engine.dispose()
      expect(overlay.parent).toBeNull()
      expect(release).toHaveBeenCalledTimes(1)
    } finally {
      engine.dispose()
    }
  })

  it('rotates every piece of a furniture set around its anchor and preserves each piece heading', () => {
    const { engine } = createTestEngine()
    try {
      engine.loadView(fixtureView(), mockPack())
      const sizeMm = { width: 2000, height: 900, depth: 600 }
      const stool = { width: 400, height: 500, depth: 400 }
      const placement = { kind: 'ground' as const, positionMm: { x: 4500, y: 5000 }, elevationMm: 0, worldElevationMm: 0, rotationDeg: 90 }
      engine.setPlacementPreview({ kind: 'prop', placement, sizeMm, parts: [
        { sizeMm, offsetMm: { x: 0, y: 0 }, rotationDeg: 90 },
        { sizeMm: stool, offsetMm: { x: -650, y: 750 }, rotationDeg: 15 },
        { sizeMm: stool, offsetMm: { x: 0, y: 750 }, rotationDeg: 0 },
        { sizeMm: stool, offsetMm: { x: 650, y: 750 }, rotationDeg: 0 },
      ] })
      const overlay = engine.getExportSceneRoot()!.parent!.getObjectByName('placement-preview')!
      const boxes = overlay.getObjectsByProperty('name', 'placement-volume')
      expect(boxes).toHaveLength(4)
      const firstStool = boxes[1].getWorldPosition(new THREE.Vector3())
      expect(firstStool.x).toBeCloseTo(3.75)
      expect(firstStool.z).toBeCloseTo(4.35)
      expect(boxes[0].rotation.y).toBeCloseTo(-Math.PI / 2)
      expect(boxes[1].rotation.y).toBeCloseTo(-Math.PI / 12)
      expect((boxes[0].children[0] as THREE.Mesh).geometry).toBe((boxes[1].children[0] as THREE.Mesh).geometry)
      engine.setPlacementPreview({ kind: 'prop', placement, sizeMm })
      expect(boxes.filter(box => box.visible)).toEqual([boxes[0]])
      expect(boxes[0].rotation.y).toBeCloseTo(0)
    } finally {
      engine.dispose()
    }
  })

  it('picks the exposed room floor in cutaway mode and previews a corner or a rectangle', () => {
    const { engine, renderer } = createTestEngine()
    try {
      engine.loadView(fixtureView({ rooms: [room], buildings: [building], walls: [frontWall] }), mockPack())
      const camera = renderer.render.mock.calls.at(-1)![1]
      const screen = clientAt(camera, new THREE.Vector3(4, 0.508, 4), new THREE.Vector3(4.2, 8, 4.2))
      const options = { mode: 'ground' as const }
      expect(engine.pickPlacement(...screen, options)).toBeNull()
      engine.setRoofMode('cutaway')
      const placement = engine.pickPlacement(...screen, options)!
      expect(placement).toMatchObject({ kind: 'ground', targetId: room.id, worldElevationMm: 500 })
      const preview = { kind: 'rectangle' as const, tool: 'room' as const, worldElevationMm: placement.worldElevationMm,
        startMm: placement.positionMm, endMm: placement.positionMm }
      engine.setPlacementPreview(preview)
      const overlay = engine.getExportSceneRoot()!.parent!.getObjectByName('placement-preview')!
      const footprint = overlay.getObjectByName('placement-footprint')!
      expect(footprint.scale.toArray()).toEqual([0.16, 1, 0.16])
      engine.setPlacementPreview({ ...preview, endMm: { x: 6000, y: 3000 } })
      expect(overlay.position.toArray()).toEqual([5, 0.5, 3.5])
      expect(footprint.scale.toArray()).toEqual([2, 1, 1])
      expect(overlay.getObjectByName('placement-heading')!.visible).toBe(false)
      engine.setRoofMode('exterior')
      expect(overlay.visible).toBe(false)
    } finally {
      engine.dispose()
    }
  })

  it('converts ground and prop contact heights to the stored floor datum over sculpted terrain', () => {
    const { engine, renderer } = createTestEngine()
    const floor = { ...fixtureView().floor, elevationMm: 2600 }
    const box: PropV2 = { ...testProp, id: 'box', category: 'generic', volumeKind: 'box', glow: undefined,
      positionMm: { x: 3800, y: 3100 }, elevationMm: 2600, sizeMm: { width: 800, depth: 800, height: 600 }, rotationDeg: 0 }
    const view = sculptedView(() => 400, { floor, props: [box] })
    try {
      engine.loadView(view, mockPack())
      const camera = renderer.render.mock.calls.at(-1)![1]
      const ground = clientAt(camera, new THREE.Vector3(2.5, 3, 2.5), new THREE.Vector3(2.6, 6, 2.6))
      expect(engine.pickPlacement(...ground, { mode: 'ground' })).toMatchObject({ kind: 'ground',
        positionMm: { x: 2500, y: 2500 }, elevationMm: 2600, worldElevationMm: 3000 })
      const propNode = engine.getExportSceneRoot()!.getObjectByName('prop')!
      const top = new THREE.Box3().setFromObject(propNode).max.y
      const surface = clientAt(camera, new THREE.Vector3(3.8, top, 3.1), new THREE.Vector3(4, 6, 3.1))
      expect(engine.pickPlacement(...surface, { mode: 'surface' })).toMatchObject({ kind: 'surface', targetId: box.id,
        positionMm: box.positionMm, elevationMm: Math.round((top - 0.4) * 1000), worldElevationMm: Math.round(top * 1000) })
    } finally {
      engine.dispose()
    }
  })
})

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
    const land = createTerrainProvider({ ...view, terrainAreas: view.terrainAreas.filter(area => area.kind === 'ground') })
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
      heightError = Math.max(heightError, Math.abs(position.getY(i) - land.getGroundHeightAt(x, z)))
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

  it('keeps both land and sloping banks at the dry height along a diagonal river cut', () => {
    const channel = { id: 'channel', floorId: 'floor', kind: 'water', material: 'water-stream', visibility: 'public',
      elevationMm: -470, priority: 2, polygonMm: pointsMm([[2713, 0], [4907, 0], [8561, 12000], [5603, 12000]]),
      fluid: { liquid: 'water', mode: 'river', bank: 'soil', surfaceElevationMm: -470, depthMm: 580,
        centerlineMm: pointsMm([[3810, 0], [7082, 12000]]) } } as const
    const view = sculptedView(() => 320, { terrainAreas: [channel] })
    view.floor.nature = createNaturalSurface()
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, mockPack(), tracker)
      const ground = meshNamed(group, 'terrain-ground').geometry.getAttribute('position')
      const bank = meshNamed(group, 'sloped-riverbank').geometry.getAttribute('position')
      const onShore = (x: number, z: number) => z > 0.15 && z < 11.85 &&
        (Math.abs(x - (2.713 + 2.89 * z / 12)) < 0.00001 || Math.abs(x - (4.907 + 3.654 * z / 12)) < 0.00001)
      for (const [positions, tolerance] of [[ground, 0.00001], [bank, 0.004]] as const) {
        let boundaryCount = 0
        for (let i = 0; i < positions.count; i++) {
          if (!onShore(positions.getX(i), positions.getZ(i))) continue
          expect(Math.abs(positions.getY(i) - 0.32)).toBeLessThan(tolerance)
          boundaryCount++
        }
        expect(boundaryCount).toBeGreaterThan(25)
      }
      const water = meshNamed(group, 'water-surface')
      expect(rayHits([water], [5.4, 3, 6], [0, -1, 0])[0].point.y).toBeCloseTo(-0.47, 6)
      expect(fluidDepthAt(water, 5.4, 6)).toBeGreaterThan(0.42)
      const provider = createTerrainProvider(view)
      expect(provider.getGroundHeightAt(5.4, 6)).toBe(-0.47)
      expect(provider.getSurfaceType(5.4, 6)).toBe('water')
      const skirt = meshNamed(group, 'ground-skirt').geometry.getAttribute('position')
      const dryEnds = new Set([Math.fround(2.713), Math.fround(4.907), Math.fround(5.603), Math.fround(8.561)])
      for (let i = 1; i < skirt.count; i += 2) {
        if (dryEnds.has(skirt.getX(i))) expect(skirt.getY(i)).toBeCloseTo(0.32, 5)
      }
    } finally {
      tracker.disposeAll()
    }
  })

  it('keeps a retaining face between water levels at the liquid interface height', () => {
    const ground = { floorId: 'floor', kind: 'water', material: 'water-stream', visibility: 'public' } as const
    const view = sculptedView(() => 320, { terrainAreas: [
      { ...ground, id: 'lower', elevationMm: -550, priority: 0, polygonMm: rect(0, 0, 12000, 12000) },
      { ...ground, id: 'upper', elevationMm: -300, priority: 1, polygonMm: rect(4000, 4000, 8000, 8000),
        fluid: { mode: 'still', liquid: 'coolant', bank: 'masonry', depthMm: 580 } },
    ] })
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, mockPack(), tracker)
      const body = group.children.find(node => node.userData.terrainId === 'upper')!
      const wall = meshNamed(body, 'fluid-retaining-wall')
      expect(new THREE.Box3().setFromObject(wall).max.y).toBeCloseTo(-0.268, 6)
    } finally {
      tracker.disposeAll()
    }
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

  it.each(['natural', 'sea', 'countryside'])('builds only the distant palettes used by a %s landscape', source => {
    const view = fixtureView({ packId: source === 'sea' ? 'ocean-archipelago' : 'fixture',
      environment: { ...fixtureView().environment, stageMode: 'landscape' }, terrainAreas: [], rooms: [], walls: [], paths: [], props: [] })
    if (source === 'natural') view.floor.nature = createNaturalSurface()
    const pack = mockPack()
    const material = vi.spyOn(pack, 'getSurfaceMaterial')
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, pack, tracker)
      expect(group.getObjectByName('distant-landscape')).toBeDefined()
      const categories = material.mock.calls.map(([, category]) => category)
      for (const category of ['ground-rock', 'ground-loam'] as const) expect(categories.includes(category)).toBe(source === 'countryside')
    } finally { tracker.disposeAll() }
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

  it('joins diagonal chain walls and their stone skirts while leaving the door and window apertures clear', () => {
    const [a, corner, b] = pointsMm([[2000, 3000], [6000, 7000], [10000, 3000]])
    const walls = [{ ...frontWall, id: 'door-leg', startMm: a, endMm: corner, roomIds: [],
      openings: [{ ...doorOpening, wallId: 'door-leg', centerOffsetMm: 2100, secret: false }] },
    { ...frontWall, id: 'window-leg', startMm: corner, endMm: b, roomIds: [],
      openings: [{ ...windowOpening, wallId: 'window-leg', centerOffsetMm: 3100 }] }]
    const view = sculptedView((x, z) => -1400 + 45 * x + 60 * z, { walls })
    const tracker = new ResourceTracker(), provider = createTerrainProvider(view)
    try {
      const { group } = buildArchitecture(view, mockPack(), tracker)
      group.updateMatrixWorld(true)
      expectMeshBuffers(group)
      const solids = meshes(group, m => Boolean(m.userData.wallPart))
      expect(solids.every(m => m.geometry.groups.length === 3)).toBe(true)
      const skirts = meshes(group, m => m.name === 'wall-foundation-skirt')
      expect(skirts).toHaveLength(2)
      for (const wall of walls) {
        const opening = wall.openings[0], dx = (wall.endMm.x - wall.startMm.x) / 1000, dz = (wall.endMm.y - wall.startMm.y) / 1000
        const length = Math.hypot(dx, dz), nx = -dz / length, nz = dx / length, base = wall.elevationMm / 1000
        const t = opening.centerOffsetMm / 1000 / length, x = wall.startMm.x / 1000 + dx * t, z = wall.startMm.y / 1000 + dz * t
        const across = (y: number, parts: THREE.Object3D[]) => rayHits(parts, [x + nx, y, z + nz], [-nx, 0, -nz])
        expect(across(base + 1.3, solids)).toHaveLength(0)
        expect(across(base + 2.5, solids)[0].object.name).toBe('wall-lintel')
        if (opening.kind === 'window') {
          expect(across(base + 0.4, solids)[0].object.name).toBe('wall-sill')
          expect(across(base + 1.3, [meshNamed(group, 'window-pane')]).length).toBeGreaterThan(0)
        } else expect(across(base + 1.3, [meshNamed(group, 'wood-door')])).toHaveLength(0)
        const skirt = skirts.find(m => m.userData.wallId === wall.id)!, p = skirt.geometry.getAttribute('position')
        for (let i = 0; i < p.count; i += 2) {
          expect(p.getY(i)).toBeLessThan(provider.getGroundHeightAt(p.getX(i), p.getZ(i)) - 0.039)
          expect(p.getY(i + 1)).toBeCloseTo(base, 6)
        }
      }
      // The outer tip of the joint sits beyond both square segment ends.
      for (const x of [5.99, 6.01]) expect(rayHits(solids, [x, 5, 7.13], [0, -1, 0])[0].point.y).toBeCloseTo(3.3)
      expect(rayHits(skirts, [6.01, -0.1, 8], [0, 0, -1])[0].point.z).toBeGreaterThan(7.13)
    } finally { tracker.disposeAll() }
  })

  it('moves the cutout with a reshaped shared diagonal wall and preserves the old station as solid', () => {
    const a = { x: 2000, y: 2000 }, b = { x: 8000, y: 8000 }
    const diagonal = (offset: number) => ({ ...frontWall, startMm: a, endMm: b, roomIds: ['room', 'neighbor'],
      openings: [{ ...windowOpening, centerOffsetMm: offset }] })
    const view = fixtureView({ rooms: [{ ...room, polygonMm: [a, { x: 8000, y: 2000 }, b] },
      { ...room, id: 'neighbor', polygonMm: [a, b, { x: 2000, y: 8000 }] }], walls: [diagonal(2000)] })
    const { engine } = createTestEngine(), pack = mockPack()
    try {
      const hit = (t: number, dx: number, dz: number) => {
        const root = engine.getExportSceneRoot()!, wall = root.getObjectByName('wall')!
        root.updateMatrixWorld(true)
        const length = Math.hypot(dx, dz), nx = -dz / length, nz = dx / length
        const solids = meshes(wall, m => Boolean(m.userData.wallPart))
        return rayHits(solids, [2 + dx / length * t + nx, 1.9, 2 + dz / length * t + nz], [-nx, 0, -nz])
      }
      engine.loadView(view, pack)
      expect(hit(2, 6, 6)).toHaveLength(0)
      const endMm = { x: 9000, y: 6500 }
      engine.loadView({ ...view, rooms: view.rooms.map(r => ({ ...r, polygonMm: r.polygonMm.map(p => p === b ? endMm : p) })),
        walls: [{ ...diagonal(4100), endMm }] }, pack)
      expect(hit(4.1, 7, 4.5)).toHaveLength(0)
      expect(hit(2, 7, 4.5)[0].object.name).toBe('wall-solid')
      expect(engine.getExportSceneRoot()!.getObjectByName('window-frame')!.userData.openingId).toBe(windowOpening.id)
    } finally { engine.dispose() }
  })

  it('drapes a freehand road, lake, meandering river and sixty scattered trees on the same sculpted terrain', () => {
    const centerlineMm = Array.from({ length: 20 }, (_, i) => ({ x: 700 + 850 * i, y: Math.round(2900 + 950 * Math.sin(i * 0.42)) }))
    const shore = (offset: number) => centerlineMm.map(({ x, y }) => ({ x, y: y + offset }))
    const road: PathV2 = { id: 'curved-road', floorId: 'floor', kind: 'road', material: 'path-gravel',
      elevationMm: 0, widthMm: 750, centerlineMm: shore(2800), visibility: 'public' }
    const lake = radialRing(32, 11500, 10700, 3100, 2400, 0.34).reverse()
    const ground = { floorId: 'floor', kind: 'ground', material: 'ground-grass', elevationMm: 0, priority: 0, visibility: 'public' } as const
    const water = { ...ground, kind: 'water', material: 'water-stream', elevationMm: -450, priority: 3 } as const
    const props: PropV2[] = Array.from({ length: 60 }, (_, i) => ({ ...testProp, id: `tree-${i}`, category: 'pine-tree', volumeKind: 'tree',
      glow: null, elevationMm: 0, rotationDeg: (i * 137) % 360, scale: 0.75 + (i % 6) / 10,
      positionMm: { x: 600 + (i % 10) * 570 + (i * 139) % 201, y: 8200 + Math.floor(i / 10) * 1150 + (i * 193) % 421 } }))
    const view = sculptedView((x, z) => Math.round(55 * x + 35 * z + 490 * Math.sin(x * 0.64) * Math.cos(z * 0.5)), {
      boundsMm: { x: 0, y: 0, width: 18000, height: 16000 }, props,
      terrainAreas: [{ ...ground, id: 'meadow', polygonMm: rect(0, 0, 18000, 16000) },
        { ...ground, id: 'moss', material: 'ground-moss', priority: 2, polygonMm: radialRing(64, 9100, 7500, 5900, 5400, 0.12) },
        { ...water, id: 'lake', polygonMm: lake }, { ...water, id: 'river', polygonMm: [...shore(-800), ...shore(800).reverse()] }], paths: [road],
    })
    const provider = createTerrainProvider(view), { engine } = createTestEngine({ quality: 'balanced' })
    try {
      engine.loadView(view, mockPack())
      const root = engine.getExportSceneRoot()!, terrain = root.getObjectByName('terrain')!
      terrain.updateMatrixWorld(true)
      const terrainTriangles = expectMeshBuffers(terrain)
      expect(terrainTriangles).toBeLessThan(24000)
      const land = meshes(terrain, m => m.name === 'terrain-ground')
      const top = (targets: THREE.Object3D[], x: number, z: number) => rayHits(targets, [x, 8, z], [0, -1, 0])
      expect(new Set(top(land, 7.4, 7.5).map(hit => hit.object.userData.terrainId))).toEqual(new Set(['moss']))
      expect(top(land, 0.3, 0.4)[0].object.userData.terrainId).toBe('meadow')
      const waters = terrain.children.filter(node => node.name === 'recessed-water')
      expect(waters.map(node => node.userData.terrainId)).toEqual(['lake', 'river'])
      for (const body of waters) {
        const surface = meshNamed(body, 'water-surface')
        expect(projectedArea(surface)).toBeGreaterThan(5)
        expect(surface.geometry.index!.count / 3).toBeLessThan(5200)
        const middle = centerlineMm[10]
        const [x, z] = body.userData.terrainId === 'lake' ? [11.5, 10.7] : [middle.x / 1000, middle.y / 1000]
        expect(top(land, x, z)).toHaveLength(0)
        expect(top([surface], x, z)[0].point.y).toBeCloseTo(-0.45, 6)
        expect(fluidDepthAt(surface, x, z), body.userData.terrainId).toBeGreaterThan(0.22)
        expect(top([meshNamed(body, 'riverbed-floor')], x, z)[0].point.y).toBeLessThan(-0.45)
      }
      // This notch is inside the lake's convex hull and should still be dry.
      expect(top([meshNamed(waters[0], 'water-surface')], 9.1, 10.7)).toHaveLength(0)
      expect(top(land, 9.1, 10.7).length).toBeGreaterThan(0)
      const ribbon = meshNamed(terrain, 'road-ribbon')
      expect(projectedArea(ribbon)).toBeGreaterThan(road.widthMm / 1000 * 16)
      for (const i of [2, 6, 10, 15, 18]) {
        const { x, y } = road.centerlineMm[i], roadY = top([ribbon], x / 1000, y / 1000)[0].point.y
        expect(roadY - top(land, x / 1000, y / 1000)[0].point.y).toBeCloseTo(0.016, 5)
      }
      const trees = root.children.filter(n => n.name === 'prop')
      expect(trees.map(n => n.userData.entity.id)).toEqual(props.map(p => p.id))
      for (const [i, node] of trees.entries()) {
        const { x, y } = props[i].positionMm, groundY = provider.getGroundHeightAt(x / 1000, y / 1000)
        expect(node.position.toArray()).toEqual([x / 1000, groundY, y / 1000])
        expect(new THREE.Box3().setFromObject(meshNamed(node, 'tree-trunk'), true).min.y).toBeCloseTo(groundY, 5)
        expect(expectMeshBuffers(node)).toBeLessThan(200)
      }
    } finally { engine.dispose() }
    expect(engine.getStats().tracked).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it.each([
    { count: 20, radius: 3000, lobes: 0.34, phase: 0 }, { count: 64, radius: 3000, lobes: 0.34, phase: 0 },
    { count: 50, radius: 3090, lobes: 0.2, phase: 30 },
  ])('keeps the bed and shallows inside a $count-point lake with a one-millimetre pen stroke', ({ count, radius, lobes, phase }) => {
    const [a, b, ...rest] = radialRing(count - 2, 5800, 6200, radius, 2350, lobes)
    const polygonMm = [a, { x: a.x, y: a.y + 1 }, { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }, b, ...rest]
    const view = sculptedView((x, z) => Math.round(810 * Math.sin(0.34 * x + phase) * Math.cos(0.55 * z)), { terrainAreas: [{
      id: 'lake', floorId: 'floor', kind: 'water', material: 'water-stream', elevationMm: -300, priority: 1, visibility: 'public', polygonMm,
    }] })
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, mockPack(), tracker)
      const surface = meshNamed(group, 'water-surface'), bed = meshNamed(group, 'riverbed-floor')
      const slope = meshNamed(group, 'sloped-riverbank')
      const area = projectedArea(surface), shallows = projectedArea(slope)
      expect(shallows).toBeGreaterThan(2)
      expect(shallows).toBeLessThan(area * 0.8)
      expect(projectedArea(bed) + shallows).toBeCloseTo(area, 5)
      expect(expectMeshBuffers(surface)).toBeLessThan(4500)
      for (const mesh of [bed, slope]) {
        const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index!
        for (let i = 0; i < index.count; i += 99) {
          const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
          const x = (p.getX(a) + p.getX(b) + p.getX(c)) / 3, z = (p.getZ(a) + p.getZ(b) + p.getZ(c)) / 3
          expect(fluidDepthAt(surface, x, z)).toBeCloseTo(Math.max(0, -0.30 - (p.getY(a) + p.getY(b) + p.getY(c)) / 3), 1)
        }
      }
    } finally { tracker.disposeAll() }
  })

  it('keeps a wide road finite through a tight switchback and a repeated endpoint', () => {
    const road: PathV2 = { id: 'switchback', floorId: 'floor', kind: 'road', material: 'path-gravel', widthMm: 1800,
      elevationMm: 0, visibility: 'public', centerlineMm: pointsMm([[1500, 2500], [7000, 2500], [7001, 2501], [1800, 2850], [1800, 2850]]) }
    const tracker = new ResourceTracker()
    try {
      const terrain = buildTerrain(sculptedView((x, z) => 60 * x + 17 * z, { paths: [road] }), mockPack(), tracker).group
      const ribbon = meshNamed(terrain, 'road-ribbon'), bounds = new THREE.Box3().setFromObject(ribbon)
      expect(projectedArea(ribbon)).toBeGreaterThan(10)
      expect(expectMeshBuffers(ribbon)).toBeLessThan(6000)
      expect(bounds.min.x).toBeGreaterThan(0.5)
      expect(bounds.max.x).toBeLessThan(8)
      const uv = ribbon.geometry.getAttribute('uv')
      expect(uv.array.every(v => Math.abs(v) < 12)).toBe(true)
    } finally { tracker.disposeAll() }
  })

  it.each(['bridge', 'stairs', 'ramp'] as const)('follows a twenty-station curved %s through short and repeated segments', kind => {
    const points = Array.from({ length: 20 }, (_, i) => ({ x: 1000 + 470 * i, y: Math.round(4000 + 1050 * Math.sin(i / 3)) }))
    const path: PathV2 = { id: 'trail', floorId: 'floor', kind, material: 'wood-floor', visibility: 'public', widthMm: 750,
      elevationMm: 400, fromElevationMm: 400, toElevationMm: 1600, stepCount: 8, railing: true,
      centerlineMm: [points[0], { ...points[0], x: points[0].x + 1 }, ...points.slice(1, 10), ...points.slice(9)] }
    const tracker = new ResourceTracker()
    try {
      const terrain = buildTerrain(sculptedView((x, z) => 13 * x + 17 * z, { paths: [path] }), mockPack(), tracker).group
      const deck = terrain.getObjectByName(kind === 'bridge' ? 'timber-bridge' : kind)!
      deck.updateMatrixWorld(true)
      expect(expectMeshBuffers(deck)).toBeLessThan(4500)
      const tops = meshes(deck, m => ['bridge-deck-plank', 'stair-tread', 'ramp-wedge'].includes(m.name))
      expect(tops.length).toBeGreaterThanOrEqual(kind === 'stairs' ? 8 : 1)
      const { x, y } = points[9]
      expect(rayHits(tops, [x / 1000, 5, y / 1000], [0, -1, 0]).length).toBeGreaterThan(0)
      const bounds = new THREE.Box3().setFromObject(deck, true)
      expect(bounds.min.x).toBeGreaterThan(0.4)
      expect(bounds.max.x).toBeLessThan(10.6)
    } finally { tracker.disposeAll() }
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
      expect(engine.getExportSceneRoot()).toBe(root)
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
  it('uses Neutral tone mapping for direct and composited frames and vignettes only the viewport', () => {
    const { engine, renderer, frame } = createTestEngine()
    const view = fixtureView()
    try {
      engine.loadView(view, mockPack())
      const scene = engine.getExportSceneRoot()!.parent!
      expect(renderer.toneMapping).toBe(THREE.NeutralToneMapping)
      expect(renderer.outputColorSpace).toBe(THREE.SRGBColorSpace)
      expect(renderer.render.mock.lastCall![0]).toBe(scene)
      expect(renderer.setRenderTarget).not.toHaveBeenCalled()

      renderer.extensions.has.mockReturnValue(true)
      engine.setRenderProfile({ preset: 'balanced', overrides: { postFx: { colorGrading: true } } })
      engine.setEnvironment({ ...view.environment, visuals3D: { color: { warmth: 5 } } })
      renderer.render.mockClear()
      frame(16)
      const [[world], [composite]] = renderer.render.mock.calls
      expect(world).toBe(scene)
      expect(renderer.getRenderTarget()).toBeNull()
      expect(renderer.toneMapping).toBe(THREE.NeutralToneMapping)
      const material = (composite.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
      expect(material.toneMapped).toBe(true)
      expect(material.fragmentShader).toContain('#include <tonemapping_fragment>')
      expect(material.uniforms.vignette.value).toBe(true)
      engine.capturePng()
      expect(material.uniforms.vignette.value).toBe(false)
    } finally { engine.dispose() }
  })

  it('keeps settled lamp energy and the stationary bake stable across unequal frame intervals', () => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true, quality: 'high' })
    renderer.extensions.has.mockImplementation(name => name === 'EXT_color_buffer_float')
    const pack = mockPack({ renderRecipe: { grade: { coolAmbient: '#abcbde', warmSun: '#ffecac', ambientOcclusion: .42 } } })
    const preset = pack.getAtmosphere('dusk', 'clear')
    pack.getAtmosphere = () => ({ ...preset, lighting: { ...preset.lighting, pointLightMultiplier: 1.55 } })
    const view = fixtureView()
    view.environment = { ...view.environment, timeOfDay: 'dusk', mood: 'warm' }
    try {
      engine.loadView(view, pack)
      let now = 0
      for (let i = 0; i < 20; i++) frame(now += 17)
      const before = engine.getRenderMetrics().effects!
      expect(before.staticReuseCount).toBeGreaterThan(0)
      for (const gap of [16, 17, 19, 33, 16, 100, 16, 17]) {
        frame(now += gap)
        expect(engine['pointMultiplier']).toBe(1.55 * 1.15)
        expect(engine.getRenderMetrics().effects?.aoSamples).toBe(0)
      }
      expect(engine.getRenderMetrics().effects?.staticCaptureCount).toBe(before.staticCaptureCount)
    } finally { engine.dispose() }
  })

  it('eases Medieval daylight into cool grim mist and boosts warm lanterns and windows', () => {
    const { engine, renderer, frame } = createTestEngine()
    const view = fixtureView({ packId: 'fantasy-medieval', walls: [frontWall], rooms: [room], buildings: [building],
      lights: [{ id: 'lantern', floorId: 'floor', positionMm: { x: 3000, y: 3000 }, elevationMm: 1400,
        color: '#ffae59', intensity: 2500, radiusMm: 4500, visibility: 'public' }],
      environment: { ...fixtureView().environment, mood: 'bright', weathering: 'lived-in' },
    })
    // Use one daylight preset for both moods to exercise only the renderer's mood shaping.
    const pack = mockPack({ id: view.packId })
    try {
      engine.loadView(view, pack)
      engine.setCameraPreset('street')
      frame(16)
      const root = engine.getExportSceneRoot()!
      const scene = root.parent as THREE.Scene
      const sun = scene.getObjectByProperty('type', 'DirectionalLight') as THREE.DirectionalLight
      const hemi = scene.getObjectByProperty('type', 'HemisphereLight') as THREE.HemisphereLight
      const fog = scene.fog as THREE.Fog
      const window = meshNamed(root, 'window-pane').material as THREE.MeshStandardMaterial
      const lantern = (scene.getObjectsByProperty('type', 'PointLight') as THREE.PointLight[])
        .find(light => light.color.getHexString() === 'ffae59')!
      const brightLantern = lantern.intensity
      expect(brightLantern).toBeGreaterThan(0)
      expect(sun.shadow.radius).toBe(2.6)
      expect(hemi.intensity).toBeCloseTo(lighting.hemiIntensity * 1.06)
      expect(renderer.toneMappingExposure).toBeCloseTo(lighting.exposure * 1.03)
      expect(fog.near).toBeCloseTo(lighting.fogNearM * 1.12)
      expect(fog.far).toBeCloseTo(lighting.fogFarM * 1.18)
      expect(fog.color.getHexString()).toBe(lighting.fogColor.slice(1))
      expect(window.emissiveIntensity).toBeCloseTo(lighting.windowEmissiveIntensity)

      engine.setEnvironment({ ...view.environment, mood: 'grim' })
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(sun.intensity).toBeCloseTo(lighting.sunIntensity)
      frame(116)
      expect(sun.intensity).toBeLessThan(lighting.sunIntensity)
      expect(sun.intensity).toBeGreaterThan(lighting.sunIntensity * 0.68)
      for (let i = 2; i <= 40; i++) frame(16 + i * 100)
      expect(sun.intensity).toBeCloseTo(lighting.sunIntensity * 0.68)
      expect(fog.near).toBeCloseTo(lighting.fogNearM * 0.78)
      expect(fog.far).toBeCloseTo(lighting.fogFarM * 0.80)
      expect(fog.color.getHex()).toBe(new THREE.Color(lighting.fogColor).lerp(new THREE.Color('#798a9f'), 0.42).getHex())
      expect(hemi.groundColor.getHex()).toBe(new THREE.Color(lighting.hemiGroundColor).lerp(new THREE.Color('#596272'), 0.32).getHex())
      expect(lantern.intensity).toBeCloseTo(brightLantern * 1.50)
      expect(window.emissiveIntensity).toBeCloseTo(lighting.windowEmissiveIntensity * 1.48)
    } finally { engine.dispose() }
  })

  it('maintains a press trail across a prop drag, recovers it, and clears it for the next audience', () => {
    const { engine, frame } = createTestEngine(), pack = mockPack()
    const prop: PropV2 = { ...testProp, elevationMm: 0, positionMm: { x: 3000, y: 3000 }, visibility: 'gm' }
    const view = fixtureView({ props: [prop] })
    view.floor.nature = createNaturalSurface()
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      expect(root.getObjectByName('natural-grass')).toBeUndefined()
      expect(root.parent?.getObjectByName('natural-grass')).toBeDefined()
      const dragged = root.getObjectByName('prop')!
      dragged.position.x = 6
      engine.nudgePropTransform(prop.id, {})
      frame(16)
      expect(engine.getNaturalGrassPressure(4.5, 3)).toBeGreaterThan(0.45)
      const committed = { ...view, props: [{ ...prop, positionMm: { x: 6000, y: 3000 } }] }
      engine.loadView(committed, pack)
      expect(engine.getNaturalGrassPressure(4.5, 3)).toBeGreaterThan(0.45)
      for (let i = 1; i <= 20; i++) frame(16 + i * 100)
      expect(engine.getNaturalGrassPressure(4.5, 3)).toBe(0)
      engine.getExportSceneRoot()!.getObjectByName('prop')!.position.z = 5
      frame(2116)
      expect(engine.getNaturalGrassPressure(6, 4)).toBeGreaterThan(0.45)
      engine.loadView({ ...committed, audience: 'player', props: [] }, pack)
      expect(engine.getNaturalGrassPressure(6, 4)).toBe(0)
      expect(root.parent).toBeNull()

      const publicProp = { ...committed.props[0], visibility: 'public' as const }
      const player = { ...committed, audience: 'player' as const, props: [publicProp] }
      engine.loadView(player, pack)
      engine.getExportSceneRoot()!.getObjectByName('prop')!.position.x = 8
      frame(2216)
      expect(engine.getNaturalGrassPressure(7, 3)).toBeGreaterThan(0.45)
      const covered = { ...player, privacyMasks: [{ id: 'cover', floorId: 'floor', outerMm: rect(1000, 8000, 3000, 10000), holesMm: [] }] }
      engine.loadView(covered, pack)
      expect(engine.getNaturalGrassPressure(7, 3)).toBe(0)
      engine.getExportSceneRoot()!.getObjectByName('prop')!.position.x = 8
      frame(2316)
      expect(engine.getNaturalGrassPressure(7, 3)).toBeGreaterThan(0.45)
      engine.loadView({ ...covered, props: [{ ...publicProp, id: 'replacement', positionMm: { x: 10000, y: 2000 } }] }, pack)
      expect(engine.getNaturalGrassPressure(7, 3)).toBe(0)
      engine.nudgePropTransform('replacement', { elevationMm: 250 })
      frame(2416)
      expect(engine.getNaturalGrassPressure(10, 2)).toBe(0)
    } finally {
      engine.dispose()
    }
  })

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
      expect(freeGeometry).not.toHaveBeenCalled()
      expect(simpler).toBe(detail)
      expect(simpler.castShadow).toBe(true)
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

  it('composites ground mist from a single filtered depth capture and releases it on weather changes', () => {
    const { engine, frame, renderer } = createTestEngine()
    renderer.extensions.has.mockReturnValue(true)
    const view = fixtureView({ audience: 'player', floor: { ...fixtureView().floor, elevationMm: 6000 } })
    const fogWeather = { ...view.environment, weather: 'fog' as const }
    const pack = mockPack({ getAtmosphere: (time, weather) => ({ lighting: { ...lighting,
      fogColor: time === 'night' ? '#293d55' : lighting.fogColor }, weather: { fogDensityMultiplier: weather === 'fog' ? 3 : 1,
      sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#ffffff' } }) })
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      expect(renderer.setRenderTarget).not.toHaveBeenCalled()
      expect(engine.getRenderMetrics()).not.toHaveProperty('volumetricFog')

      engine.setRenderProfile({ preset: 'balanced', overrides: { postFx: { volumetrics: true } } })
      engine.setEnvironment(fogWeather)
      renderer.render.mockClear()
      renderer.render.mockImplementationOnce((scene, camera) => {
        scene.updateMatrixWorld()
        camera.updateMatrixWorld()
        Object.assign(renderer.info.render, { calls: 15, triangles: 42 })
      }).mockImplementationOnce(() => { Object.assign(renderer.info.render, { calls: 1, triangles: 1 }) })
      frame(16)
      expect(renderer.render).toHaveBeenCalledTimes(2)
      const [[scene, worldCamera], [composite]] = renderer.render.mock.calls
      expect(scene).toBe(root.parent)
      expect(composite).not.toBe(scene)
      expect(renderer.getRenderTarget()).toBeNull()
      const target = renderer.setRenderTarget.mock.calls[0][0]!
      const freeCapture = vi.spyOn(target, 'dispose')
      const material = (composite.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
      const uniforms = material.uniforms
      expect(uniforms.sceneDepth.value).toBe(target.depthTexture)
      expect(uniforms.eyePosition.value.y).toBeCloseTo(worldCamera.position.y - 6)
      expect(uniforms.maxSteps.value).toBe(8)
      expect(engine.getRenderMetrics()).toMatchObject({ volumetricFog: true, drawCalls: 16, triangles: 43 })
      expect(engine.getExportSceneRoot()).toBe(root)

      const drift = uniforms.drift.value.clone()
      const dayColor = uniforms.scatter.value.clone()
      engine.setEnvironment({ ...fogWeather, timeOfDay: 'night' })
      frame(48)
      expect(uniforms.drift.value.equals(drift)).toBe(false)
      expect(uniforms.scatter.value.r).toBeLessThan(dayColor.r)
      expect(engine.capturePng()).toMatch(/^data:image\/png/)
      expect(renderer.render.mock.lastCall![0]).toBe(composite)
      expect(freeCapture).not.toHaveBeenCalled()

      renderer.render.mockImplementationOnce(() => { throw new Error('scene draw failed') })
      expect(() => frame(52)).toThrow('scene draw failed')
      expect(renderer.getRenderTarget()).toBeNull()

      engine.setQuality('high')
      expect(uniforms.maxSteps.value).toBe(13)
      engine.setRenderProfile({ preset: 'balanced' })
      engine.setEnvironment({ ...view.environment, weather: 'rain' })
      expect(freeCapture).toHaveBeenCalledOnce()
      expect(engine.getRenderMetrics()).not.toHaveProperty('volumetricFog')
      renderer.render.mockClear()
      frame(64)
      expect(renderer.render).toHaveBeenCalledTimes(1)
    } finally { engine.dispose() }
  })

  it('shares one depth capture across clear-weather effects, restores previews and keeps exports free of wind transforms', () => {
    const { engine, frame, renderer } = createTestEngine({ quality: 'high' })
    renderer.extensions.has.mockReturnValue(true)
    const view = fixtureView({ props: [{ ...testProp, volumeKind: 'tree', glow: undefined, positionMm: { x: 5200, y: 4800 } }] })
    const settings = { focus: { blur: 55 }, color: { saturation: 116 }, wind: { motes: 52, sway: 75 },
      light: { shadow: 65, sun: 180 }, air: { mist: 0, shafts: 65 } }
    try {
      engine.loadView(view, mockPack())
      engine.setCameraPreset('street')
      const root = engine.getExportSceneRoot()!
      const scene = root.parent as THREE.Scene
      const sun = scene.getObjectByProperty('type', 'DirectionalLight') as THREE.DirectionalLight
      const tree = root.getObjectByName('prop')!
      const authored = tree.quaternion.clone()
      engine.setEnvironment({ ...view.environment, visuals3D: settings })
      renderer.render.mockClear()
      renderer.render.mockImplementationOnce(() => { expect(tree.quaternion.equals(authored)).toBe(false) })
      frame(16)
      expect(renderer.render).toHaveBeenCalledTimes(2)
      expect(tree.quaternion.equals(authored)).toBe(true)
      expect(root.getObjectByName('sun-motes')).toBeUndefined()
      expect(scene.getObjectByName('sun-motes')).toBeDefined()
      expect(sun.shadow.intensity).toBeCloseTo(0.65)
      expect(sun.intensity).toBeCloseTo(lighting.sunIntensity * 1.8)
      const composite = renderer.render.mock.lastCall![0]
      const material = (composite.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
      const uniforms = material.uniforms
      expect(uniforms.lens.value.z).toBeGreaterThan(0)
      expect(uniforms.grade.value.y).toBeCloseTo(1.16)
      expect(uniforms.extinction.value).toBe(0)
      expect(engine.getRenderMetrics()).not.toHaveProperty('volumetricFog')
      engine.previewVisuals({ ...settings, air: { mist: 45 }, color: { enabled: false, saturation: 116 } })
      frame(32)
      expect(renderer.render.mock.lastCall![0]).toBe(composite)
      expect(uniforms.extinction.value).toBeGreaterThan(0)
      expect(uniforms.grade.value.y).toBe(1)
      engine.previewVisuals(null)
      engine.capturePng()
      expect(uniforms.grade.value.y).toBeCloseTo(1.16)
      expect(uniforms.extinction.value).toBe(0)
      expect(engine.getExportSceneRoot()).toBe(root)
      expect(tree.quaternion.equals(authored)).toBe(true)
      engine.setEnvironment(view.environment)
      expect(sun.shadow.intensity).toBe(1)
      expect(scene.getObjectByName('sun-motes')).toBeUndefined()
      expect(sun.intensity).toBeCloseTo(lighting.sunIntensity)
    } finally { engine.dispose() }
  })

  it('updates rain on the existing terrain and exposes independent grass and water clocks to the plan', () => {
    const { engine, frame } = createTestEngine()
    const view = fixtureView()
    try {
      engine.loadView({ ...view, floor: { ...view.floor, nature: createNaturalSurface() } }, mockPack())
      const ground = meshNamed(engine.getExportSceneRoot()!, 'terrain-ground')
      const material = ground.material as THREE.MeshStandardMaterial
      const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '', fragmentShader: '#include <map_fragment>' }
      material.onBeforeCompile(shader as Parameters<typeof material.onBeforeCompile>[0], {} as THREE.WebGLRenderer)
      const response = shader.uniforms.surfaceResponse.value as THREE.Vector3
      expect(response.z).toBe(0)
      engine.setEnvironment({ ...view.environment, weather: 'rain' })
      expect(response.z).toBeGreaterThan(0)
      frame(16)
      const before = engine.getEnvironmentTime()
      engine.setFluidPreview({ paused: true, channel: 'surface' })
      frame(48)
      expect(engine.getEnvironmentTime().water).toBe(before.water)
      expect(engine.getEnvironmentTime().grass).toBeGreaterThan(before.grass)
      engine.setEnvironment({ ...view.environment, weather: 'clear' })
      expect(response.z).toBe(0)
      expect(meshNamed(engine.getExportSceneRoot()!, 'terrain-ground')).toBe(ground)
    } finally { engine.dispose() }
  })

  it('bases material overrides on authored values and reapplies them across surface rebuilds', () => {
    const { engine } = createTestEngine()
    const view = fixtureView({ rooms: [room], walls: [frontWall], buildings: [building] })
    try {
      engine.loadView(view, mockPack())
      const root = engine.getExportSceneRoot()!
      const surface = () => meshes(root, m => m.material instanceof THREE.MeshStandardMaterial && !m.material.transparent)[0]
        .material as THREE.MeshStandardMaterial
      const roughness = surface().roughness, color = surface().color.clone()
      const env = { ...view.environment, visuals3D: { surface: { wet: 50, roughness: 80 } } }
      engine.setEnvironment(env)
      expect(surface().roughness).toBeCloseTo(roughness * 0.56)
      const wet = surface().color.clone()
      engine.setEnvironment({ ...env, weather: 'rain' })
      expect(surface().color.equals(wet)).toBe(true)
      engine.setSurfaceTextureMode('pure-3d')
      expect(surface().roughness).toBeCloseTo(roughness * 0.56)
      engine.setEnvironment(view.environment)
      expect(surface().roughness).toBe(roughness)
      expect(surface().color.equals(color)).toBe(true)
    } finally { engine.dispose() }
  })

  it('puts trees back into the same merged draw after wind is reset', () => {
    const { engine, frame } = createTestEngine()
    const props = Array.from({ length: 6 }, (_, i) => ({
      ...testProp, id: 'tree-' + i, volumeKind: 'tree' as const, glow: undefined, positionMm: { x: 1400 * i, y: 3200 },
    }))
    const view = fixtureView({ props })
    const pack = mockPack({ buildProp: (_three, prop) => {
      const geometry = new THREE.BoxGeometry(1, 1 + Number(prop.id.at(-1)) / 10, 1)
      const colors = new Float32Array(geometry.getAttribute('position').count * 3).fill(0.42)
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      return { object: new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true })) }
    } })
    try {
      engine.loadView(view, pack)
      engine.setCameraPreset('street')
      const group = engine.getExportSceneRoot()!.parent!.getObjectByName('static-prop-batches')!
      const positions = () => Array.from((group.children[0] as THREE.Mesh).geometry.getAttribute('position').array)
      const before = positions()
      engine.previewVisuals({ wind: { sway: 100 } })
      frame(16)
      frame(32)
      expect(group.children).toHaveLength(0)
      engine.previewVisuals(null)
      frame(48)
      expect(group.children).toHaveLength(1)
      expect(positions()).toEqual(before)
    } finally { engine.dispose() }
  })

  it('does not sample across player masks or accept GM preview changes on a player view', () => {
    const { engine, renderer, frame } = createTestEngine({ quality: 'high' })
    renderer.extensions.has.mockReturnValue(true)
    const view = fixtureView({ audience: 'player',
      privacyMasks: [{ id: 'mask', floorId: 'floor', outerMm: rect(1000, 1000, 3000, 3000), holesMm: [] }] })
    view.environment.visuals3D = { focus: { blur: 100 }, color: { glow: 100, saturation: 43 } }
    try {
      engine.loadView(view, mockPack())
      engine.previewVisuals(undefined)
      frame(16)
      const composite = renderer.render.mock.lastCall![0]
      const { uniforms } = (composite.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
      expect(uniforms.lens.value.z).toBe(0)
      expect(uniforms.glow.value).toBe(0)
      expect(uniforms.grade.value.y).toBeCloseTo(0.43)
    } finally { engine.dispose() }
  })

  it('falls back to the theme distance fog where half-float captures are unavailable', () => {
    const { engine, frame, renderer } = createTestEngine()
    const view = fixtureView({ environment: { ...fixtureView().environment, weather: 'fog' } })
    const pack = mockPack({ getAtmosphere: () => ({ lighting, weather: { fogDensityMultiplier: 3, sunMultiplier: 1,
      particleKind: 'none', particleCount: 0, particleColor: '#ffffff' } }) })
    try {
      engine.loadView(view, pack)
      engine.setCameraPreset('street')
      frame(16)
      const scene = engine.getExportSceneRoot()!.parent as THREE.Scene
      expect((scene.fog as THREE.Fog).far).toBeCloseTo(lighting.fogFarM * 1.18 / 3)
      expect(renderer.setRenderTarget).not.toHaveBeenCalled()
      expect(engine.getRenderMetrics()).not.toHaveProperty('volumetricFog')
    } finally { engine.dispose() }
  })

  it('reads finite frame and memory counters from renderer.info on each request', () => {
    const { engine, renderer } = createTestEngine({ quality: 'high' })
    try {
      expect(engine.getRenderMetrics()).toEqual({ frame: 0, propCount: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0,
        rockPbrGpuBytes: 0, quality: 'high' })
      Object.assign(renderer.info.render, { frame: 9, calls: 31, triangles: 2051 })
      Object.assign(renderer.info.memory, { geometries: 11, textures: 7 })
      const { quality, grass, fluid, volumetricFog, refining, effects, ...metrics } = engine.getRenderMetrics()
      expect(effects).toBeUndefined()
      expect(quality).toBe('high')
      expect(grass).toBeUndefined()
      expect(fluid).toBeUndefined()
      expect(volumetricFog).toBeUndefined()
      expect(refining).toBeUndefined()
      expect(metrics).toEqual({ frame: 9, propCount: 0, drawCalls: 31, triangles: 2051, geometries: 11, textures: 7, rockPbrGpuBytes: 0 })
      expect(Object.values(metrics).every(value => Number.isFinite(value) && value >= 0)).toBe(true)
    } finally {
      engine.dispose()
    }
    expect(engine.getRenderMetrics()).toEqual({ frame: 0, propCount: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0,
      rockPbrGpuBytes: 0, quality: 'high' })
  })

  it('applies the same wall occlusion to a replacement mesh arriving after the first frame', () => {
    const { engine, renderer } = createTestEngine()
    const material = new THREE.MeshStandardMaterial()
    const lateMesh = new THREE.Mesh(new THREE.BoxGeometry(), material)
    try {
      engine.loadView(fixtureView({ props: [testProp], walls: [frontWall] }), mockPack())
      const prop = engine.getExportSceneRoot()!.getObjectByName('prop')!
      prop.add(new THREE.Group().add(lateMesh))
      const program = { fragmentShader: '#include <lights_fragment_begin>', uniforms: {} }
      material.onBeforeCompile(program as Parameters<typeof material.onBeforeCompile>[0], renderer as unknown as THREE.WebGLRenderer)
      expect(program.fragmentShader).toContain('textureLod(lampDepth')
      expect(program.uniforms).toMatchObject({ lampDepth: { value: expect.any(THREE.DataTexture) } })
    } finally {
      engine.dispose()
      material.dispose()
      lateMesh.geometry.dispose()
    }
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

describe('SceneweaveThreeEngine wall render batches', () => {
  it('skips every ecology descendant and caster in clay and restores their original visibility', () => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true })
    const root = new THREE.Group()
    const geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial()
    const groups = [new THREE.Group(), new THREE.Group(), new THREE.Group(), new THREE.Group()]
    groups[0].name = 'edge-ecology'
    groups[1].userData.edgeEcology = true
    groups[2].name = 'hanging-roots'
    groups[3].name = 'hanging-root-leaves'
    const parts = groups.map(group => {
      const part = new THREE.Mesh(geometry, material)
      part.castShadow = true
      root.add(group.add(new THREE.Group().add(part)))
      return part
    })
    const hidden = new THREE.Mesh(geometry, material)
    hidden.visible = false
    groups[0].add(hidden)
    engine.registerLayer(({ scene }) => {
      scene.add(root)
      return { preservesStaticMeshes: true, sync() {}, dispose() { root.removeFromParent() } }
    })
    try {
      engine.loadView(fixtureView(), mockPack())
      const visibleCasters = () => {
        const casters: THREE.Object3D[] = []
        root.traverseVisible(node => { if (node.castShadow) casters.push(node) })
        return casters
      }
      renderer.render.mockImplementationOnce(() => expect(visibleCasters()).toEqual([]))
      engine.setClayInspectionMode(true)
      expect(visibleCasters()).toEqual(parts)
      renderer.render.mockImplementationOnce(() => expect(visibleCasters()).toEqual([]))
      frame(16)
      engine.setClayInspectionMode(false)
      expect(visibleCasters()).toEqual(parts)
      expect(hidden.visible).toBe(false)
    } finally {
      engine.dispose()
      material.dispose()
      geometry.dispose()
    }
  })

  it('compacts opaque clay draws while keeping the original heightfield instance batches', () => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true })
    renderer.extensions.has.mockImplementation(extension => extension === 'WEBGL_multi_draw')
    const geometry = new THREE.BoxGeometry(.4, .8, .4)
    const material = new THREE.MeshStandardMaterial({ shadowSide: THREE.FrontSide })
    const sources = Array.from({ length: 36 }, (_, i) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.castShadow = mesh.receiveShadow = true
      mesh.position.set(i + 1, .4, 4)
      return mesh
    })
    const group = new THREE.Group().add(...sources)
    engine.registerLayer(({ scene }) => {
      scene.add(group)
      return { preservesStaticMeshes: true, sync() {}, dispose() { group.removeFromParent() } }
    })
    const boundsMm = { x: 0, y: 0, width: 64000, height: 32000 }
    const view = sculptedView((_, row) => Math.min(8000, Math.max(0, (19 - row) * 1000)), { boundsMm })
    try {
      engine.loadView(view, mockPack())
      const rocks = engine.getViewportRoot()!.getObjectByName('rock-masses')!.children
      expect(rocks.length).toBeGreaterThan(0)
      expect(rocks.length).toBeLessThanOrEqual(16)
      let batch!: THREE.BatchedMesh
      renderer.render.mockImplementationOnce(scene => {
        expect(scene.overrideMaterial).toBeInstanceOf(THREE.MeshStandardMaterial)
        expect(sources.every(mesh => !mesh.visible)).toBe(true)
        const compact = scene.getObjectsByProperty('name', 'clay-opaque-batch')
        expect(compact).toHaveLength(1)
        batch = compact[0] as THREE.BatchedMesh
        expect(batch).toMatchObject({ instanceCount: sources.length, castShadow: true, receiveShadow: true })
        expect(rocks.every(mesh => mesh instanceof THREE.InstancedMesh && mesh.visible && mesh.castShadow)).toBe(true)
      })
      engine.setClayInspectionMode(true)
      expect(sources.every(mesh => mesh.visible)).toBe(true)
      expect(batch.parent).toBeNull()

      sources[0].position.x = 7
      renderer.render.mockImplementationOnce(scene => {
        expect(scene.getObjectByName(batch.name)).toBe(batch)
        expect(new THREE.Vector3().setFromMatrixPosition(batch.getMatrixAt(0, new THREE.Matrix4())).x).toBe(7)
      })
      frame(16)
      const dispose = vi.spyOn(batch, 'dispose')
      engine.setClayInspectionMode(false)
      expect(dispose).toHaveBeenCalledOnce()
      expect(sources.every(mesh => mesh.visible)).toBe(true)
    } finally {
      engine.dispose()
      geometry.dispose()
      material.dispose()
    }
  })

  it.each([false, true])('keeps opaque clay props and walls batched with vegetation present: %s', withVegetation => {
    const { engine, renderer, frame } = createTestEngine({ interactive: true })
    const geometry = new THREE.BoxGeometry(.5, 1, .5), material = new THREE.MeshStandardMaterial()
    const pack = mockPack({ buildProp: () => ({ object: new THREE.Mesh(geometry, material), castShadow: true, receiveShadow: true }) })
    const props: PropV2[] = Array.from({ length: 48 }, (_, i) => ({ ...testProp, id: 'post-' + i, glow: undefined,
      positionMm: { x: 1000 + i % 12 * 700, y: 500 + Math.floor(i / 12) * 1500 } }))
    if (withVegetation) props.push({ ...props[0], id: 'flower', category: 'flower-patch' })
    const walls = Array.from({ length: 9 }, (_, i): WallV2 => ({
      ...frontWall, id: 'clay-wall-' + i, buildingId: undefined, roomIds: [],
      startMm: { x: 300, y: i * 1200 }, endMm: { x: 6000 + 150 * i, y: i * 1200 }, openings: [],
    }))
    try {
      engine.loadView(fixtureView({ props, walls }), pack)
      frame(16)
      const root = engine.getExportSceneRoot()!, scene = root.parent!
      const original = meshes(root, mesh => mesh.geometry === geometry)
      const litBatch = scene.getObjectByName('static-prop-batches')!.children[0] as THREE.InstancedMesh
      const wallRegion = meshNamed(scene, 'render-wall-region')
      const wallMaterial = wallRegion.material
      const solid = meshNamed(root, 'wall-solid')
      expect(original).toHaveLength(props.length)
      expect(litBatch.count).toBe(props.length)
      expect(Array.isArray(wallMaterial) && wallRegion.geometry.groups.length > 1).toBe(true)

      let clayBatch!: THREE.InstancedMesh
      renderer.render.mockImplementationOnce((active, camera) => {
        const posts = meshes(active, mesh => mesh.geometry === geometry && mesh.layers.test(camera.layers))
          .filter(mesh => {
            for (let node: THREE.Object3D | null = mesh; node; node = node.parent) if (!node.visible) return false
            return true
          })
        expect(posts).toHaveLength(1)
        expect(posts[0]).toMatchObject({ isInstancedMesh: true, count: 48, castShadow: true, receiveShadow: true })
        clayBatch = posts[0] as THREE.InstancedMesh
        if (!withVegetation) expect(clayBatch).toBe(litBatch)
        expect(solid.layers.test(camera.layers)).toBe(false)
        expect(wallRegion).toMatchObject({ visible: true, castShadow: true, material: active.overrideMaterial })
      })
      engine.setClayInspectionMode(true)
      expect(wallRegion.visible).toBe(false)
      expect(wallRegion.material).toBe(wallMaterial)
      expect(original.every(mesh => mesh.layers.mask === 1)).toBe(true)
      expect(meshes(root, mesh => mesh.geometry === geometry)).toEqual(original)
      expect(scene.getObjectsByProperty('name', 'static-prop-batches')).toHaveLength(1)

      const dispose = vi.spyOn(clayBatch, 'dispose')
      renderer.render.mockImplementationOnce(() => {
        expect(solid.layers.mask).toBe(0)
        throw new Error('clay draw failed')
      })
      expect(() => engine.capturePng()).toThrow('clay draw failed')
      expect(solid.layers.mask).toBe(1)
      expect(wallRegion.visible).toBe(false)
      expect(wallRegion.material).toBe(wallMaterial)

      renderer.render.mockImplementationOnce(active => {
        expect(active.overrideMaterial).toBeNull()
        expect(litBatch.parent?.visible).toBe(true)
        expect(litBatch.count).toBe(props.length)
        expect(wallRegion.material).toBe(wallMaterial)
      })
      engine.setClayInspectionMode(false)
      expect(dispose).toHaveBeenCalledTimes(withVegetation ? 1 : 0)
    } finally { engine.dispose() }
  })

  it('batches unfurnished streets across layouts only while layers preserve static meshes', () => {
    const { engine, frame, renderer } = createTestEngine()
    const walls = Array.from({ length: 9 }, (_, i): WallV2 => ({
      ...frontWall, id: 'shop-' + i, buildingId: undefined, roomIds: [],
      startMm: { x: 300, y: i * 1200 }, endMm: { x: 6000 + 150 * i, y: i * 1200 },
      openings: [{ ...windowOpening, id: 'window-' + i, wallId: 'shop-' + i }],
    }))
    try {
      engine.loadView(fixtureView({ walls }), mockPack())
      const root = engine.getExportSceneRoot()!
      const region = () => root.parent!.getObjectByName('render-wall-region')
      const checkFrame = (time: number, expected: boolean) => {
        renderer.render.mockImplementationOnce(() => {
          expect(region()?.visible ?? false).toBe(expected)
          expect(root.getObjectByName('render-wall-region')).toBeUndefined()
          expect(meshNamed(root, 'window-pane').layers.mask).toBe(1)
        })
        frame(time)
        expect(region()?.visible ?? false).toBe(false)
        expect(meshNamed(root, 'window-mullion').layers.mask).toBe(1)
      }
      checkFrame(16, true)
      const unregister = engine.registerLayer(() => ({ sync() {}, dispose() {} }))
      checkFrame(32, false)
      unregister()
      checkFrame(48, true)
      renderer.render.mockImplementationOnce(() => {
        expect(region()?.visible).toBe(false)
        expect(meshNamed(root, 'window-mullion').layers.mask).toBe(1)
      })
      engine.capturePng()
    } finally { engine.dispose() }
  })

  it('reduces opaque passes and preserves mitered wall geometry, openings, cutaway and picking', () => {
    const { engine, frame, renderer } = createTestEngine()
    const turn: WallV2 = { ...frontWall, id: 'angled-return', startMm: frontWall.endMm,
      endMm: { x: 9700, y: 5000 }, openings: [] }
    const view = fixtureView({ rooms: [room], buildings: [building], walls: [frontWall, turn] })
    const pack = mockPack()
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!
      const wall = root.getObjectByName('wall')!
      const batchGroup = root.parent!.getObjectByName('wall-render-batches')!
      expect(batchGroup.children).toHaveLength(1)
      expect(root.getObjectByName('wall-render-batches')).toBeUndefined()
      const proxy = batchGroup.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.Material[]>
      const pane = meshNamed(wall, 'window-pane')
      const marker = meshNamed(wall, 'gm-secret-door-marker')
      const opaque = meshes(wall, mesh => mesh !== pane && mesh !== marker)
      const draws = opaque.reduce((sum, mesh) => sum + (Array.isArray(mesh.material) ? mesh.geometry.groups.length : 1), 0)
      const indices = opaque.reduce((sum, mesh) => sum + mesh.geometry.index!.count, 0)
      expect(proxy.geometry.groups.length).toBeLessThan(draws)
      expect(proxy.geometry.index!.count).toBe(indices)
      expect(proxy.material).not.toContain(pane.material)
      expect(proxy.material).not.toContain(marker.material)
      expect(proxy.castShadow).toBe(true)
      expect(proxy.receiveShadow).toBe(true)

      const originalsByMaterial = new Map<THREE.Material, number>()
      const proxyPositions = proxy.geometry.getAttribute('position'), proxyUvs = proxy.geometry.getAttribute('uv')
      let offset = 0
      for (const mesh of opaque) {
        const material = mesh.material
        const sections = Array.isArray(material) ? mesh.geometry.groups : [{ count: mesh.geometry.index!.count, materialIndex: 0 }]
        for (const { count, materialIndex = 0 } of sections) {
          const key = Array.isArray(material) ? material[materialIndex] : material
          originalsByMaterial.set(key, (originalsByMaterial.get(key) ?? 0) + count)
        }
        const positions = mesh.geometry.getAttribute('position')
        const uv = mesh.geometry.getAttribute('uv')
        for (let i = 0; i < positions.count; i++) {
          const originalPosition = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld)
          const renderedPosition = new THREE.Vector3().fromBufferAttribute(proxyPositions, offset + i).applyMatrix4(proxy.matrixWorld)
          expect(renderedPosition.distanceTo(originalPosition)).toBeLessThan(0.000001)
          expect([proxyUvs.getX(offset + i), proxyUvs.getY(offset + i)]).toEqual([uv.getX(i), uv.getY(i)])
        }
        offset += positions.count
      }
      expect(new Map(proxy.geometry.groups.map(({ count, materialIndex = 0 }) => [proxy.material[materialIndex], count])))
        .toEqual(originalsByMaterial)

      const camera = renderer.render.mock.calls.at(-1)![1]
      camera.position.set(4, 1.3, 3.1)
      camera.lookAt(new THREE.Vector3(4, 1.3, 2.12))
      expect(engine.pickPlacement(400, 300, { mode: 'wall' })).toMatchObject({ targetId: frontWall.id })
      const ray = new THREE.Raycaster(camera.position, new THREE.Vector3(0, 0, -1))
      expect(ray.intersectObject(batchGroup)).toEqual([])
      const expectLayers = () => {
        expect(proxy.visible).toBe(true)
        expect(opaque.every(node => node.layers.mask === 0)).toBe(true)
        expect(pane.layers.mask).toBe(1)
        expect(marker.layers.mask).toBe(1)
        expect(proxy.matrixWorld.equals(wall.matrixWorld)).toBe(true)
      }
      camera.position.set(4, 3, -3)
      engine.setRoofMode('cutaway')
      renderer.render.mockImplementationOnce(expectLayers)
      frame(100)
      expect(wall.scale.y).toBeLessThan(1)
      engine.setRoofMode('floor')
      renderer.render.mockImplementationOnce(expectLayers)
      frame(200)
      engine.setRoofMode('exterior')
      renderer.render.mockImplementationOnce(expectLayers)
      frame(300)
      expect(wall.scale.y).toBe(1)
      expect(opaque.every(node => node.layers.mask === 1)).toBe(true)
    } finally { engine.dispose() }
  })

  it('falls back after render edits, restores original masks, and retires batches on surface or view changes', () => {
    const { engine, frame, renderer } = createTestEngine()
    const view = fixtureView({ walls: [frontWall], rooms: [room] })
    const pack = mockPack()
    try {
      engine.loadView(view, pack)
      const root = engine.getExportSceneRoot()!, scene = root.parent!
      const solid = meshNamed(root, 'wall-solid')
      const opaqueMaterial = Array.isArray(solid.material) ? solid.material[0] : solid.material
      const group = scene.getObjectByName('wall-render-batches')!
      const batch = group.children[0] as THREE.Mesh
      const dispose = vi.spyOn(batch.geometry, 'dispose')
      renderer.render.mockImplementationOnce(() => {
        expect(solid.layers.mask).toBe(0)
        throw new Error('wall draw failed')
      })
      expect(() => frame(8)).toThrow('wall draw failed')
      expect(solid.layers.mask).toBe(1)
      renderer.render.mockImplementationOnce(() => {
        expect(solid.layers.mask).toBe(1)
        expect(batch.visible).toBe(false)
      })
      expect(engine.capturePng()).toBe('data:image/png;base64,')

      const defaultShader = opaqueMaterial.onBeforeCompile
      opaqueMaterial.onBeforeCompile = () => {}
      renderer.render.mockImplementationOnce(() => { expect(solid.layers.mask).toBe(1) })
      frame(16)
      expect(batch.visible).toBe(false)
      opaqueMaterial.onBeforeCompile = defaultShader
      const position = solid.geometry.getAttribute('position')
      position.needsUpdate = true
      renderer.render.mockImplementationOnce(() => { expect(solid.layers.mask).toBe(1) })
      frame(32)
      expect(batch.visible).toBe(false)

      engine.setSurfaceTextureMode('pure-3d')
      expect(group.parent).toBeNull()
      expect(dispose).toHaveBeenCalledOnce()
      const updated = scene.getObjectByName('wall-render-batches')!
      const replacement = updated.children[0] as THREE.Mesh
      const release = vi.spyOn(replacement.geometry, 'dispose')
      const newSolid = meshNamed(root, 'wall-solid')
      const material = newSolid.material
      const variant = new THREE.MeshStandardMaterial({ color: 'red' })
      const unregister = engine.registerLayer(() => ({
        sync() { newSolid.material = variant },
        dispose() { newSolid.material = material; variant.dispose() },
      }))
      renderer.render.mockImplementationOnce(() => {
        expect(newSolid.layers.mask).toBe(1)
        expect(replacement.visible).toBe(false)
      })
      frame(48)
      unregister()
      renderer.render.mockImplementationOnce(() => {
        expect(newSolid.layers.mask).toBe(0)
        expect(replacement.visible).toBe(true)
      })
      frame(64)

      engine.loadView({ ...view, audience: 'player' }, pack)
      expect(updated.parent).toBeNull()
      expect(release).toHaveBeenCalledOnce()
      const player = scene.getObjectByName('wall-render-batches')!
      const playerRelease = vi.spyOn((player.children[0] as THREE.Mesh).geometry, 'dispose')
      expect(engine.getExportSceneRoot()!.getObjectByName('wall-render-batches')).toBeUndefined()
      engine.dispose()
      expect(player.parent).toBeNull()
      expect(playerRelease).toHaveBeenCalledOnce()
    } finally { engine.dispose() }
  })
})

describe('large 3D maps', () => {
  it('keeps all 257 authored stations without splitting rounded millimetre cells again', () => {
    const boundsMm = { x: -412375, y: -213275, width: 650000, height: 650000 }
    const hf = createEmptyHeightfield(boundsMm, 2540)
    const heightfield = { ...hf, rleMm: [hf.rows * hf.cols, 300] }
    const view = fixtureView({ boundsMm, floor: { ...fixtureView().floor, boundsMm, heightfield } })
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, mockPack(), tracker)
      const g = meshNamed(group, 'terrain-ground').geometry
      const positions = g.getAttribute('position')
      expect(positions.count).toBe(257 * 257)
      expect(g.index!.array).toBeInstanceOf(Uint32Array)
      expect(g.index!.count).toBe(6 * 256 * 256)
      for (let i = 0; i <= 256; i++) {
        const delta = Math.min(i * 2540, boundsMm.width)
        expect(positions.getX(i)).toBe(Math.fround((boundsMm.x + delta) / 1000))
        expect(positions.getZ(i * 257)).toBe(Math.fround((boundsMm.y + delta) / 1000))
      }
    } finally { tracker.disposeAll() }
  })

  const boundsMm = { x: 0, y: 0, width: 190_000, height: 84_000 }
  const props = Array.from({ length: 144 }, (_, i) => ({
    ...testProp, id: 'box-' + i, positionMm: { x: (1 + i % 12) * 1000, y: (1 + Math.floor(i / 12)) * 1000 },
    glow: undefined, rotationDeg: 0, elevationMm: 0,
  }))

  it('skips preloading on small views and falls back when a large map has a stalled model server', async () => {
    vi.useFakeTimers()
    const { engine } = createTestEngine()
    const pack = mockPack({ canUseCachedModel: () => true })
    const fetch = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('document', {})
    vi.stubGlobal('fetch', fetch)
    try {
      await engine.prepareViewModels(fixtureView({ props: [props[0]] }), pack)
      expect(fetch).not.toHaveBeenCalled()
      const view = fixtureView({ props, boundsMm })
      const ready = engine.prepareViewModels(view, pack)
      await vi.advanceTimersByTimeAsync(800)
      await ready
      expect(fetch).toHaveBeenCalledOnce()
      expect(engine.getRenderMetrics().propCount).toBe(0)
      engine.loadView(view, pack)
      expect(engine.getRenderMetrics().propCount).toBe(props.length)
    } finally {
      engine.dispose()
      clearBuiltinHeroModelCache()
      vi.useRealTimers()
    }
  })

  it('keeps distant ground visible and restores the authored fog and depth range close up', () => {
    const { engine, renderer, frame } = createTestEngine()
    try {
      engine.loadView(fixtureView({ boundsMm }), mockPack())
      const [scene, camera] = renderer.render.mock.calls.at(-1)!
      if (!(camera instanceof THREE.PerspectiveCamera)) throw new Error('Expected the orbit camera')
      const distance = camera.position.distanceTo(new THREE.Vector3(95, 0, 42))
      const fog = scene.fog as THREE.Fog
      expect(distance).toBeGreaterThan(lighting.fogFarM)
      expect(fog.far).toBeGreaterThan(distance + 105)
      expect(camera.near).toBeGreaterThan(1)
      expect(camera.near).toBeLessThan(camera.position.y)
      engine.setCameraPreset('street')
      frame(16)
      expect(camera.near).toBeCloseTo(0.05)
      expect(fog.near).toBeCloseTo(lighting.fogNearM * 1.12)
      expect(fog.far).toBeCloseTo(lighting.fogFarM * 1.18)
    } finally { engine.dispose() }
  })

  it.each(['balanced', 'high'] as const)('reuses a compact %s draw list, follows edits and restores originals on capture, errors and layer changes', quality => {
    const { engine, renderer, frame } = createTestEngine({ quality })
    const geometry = new THREE.BoxGeometry(0.65, 1, 0.65)
    const material = new THREE.MeshStandardMaterial()
    const pack = mockPack({ buildProp: () => ({ object: new THREE.Mesh(geometry, material) }) })
    try {
      engine.loadView(fixtureView({ props, boundsMm }), pack)
      const root = engine.getExportSceneRoot()!
      const originals = root.children
      const scene = root.parent!
      const batches = scene.getObjectByName('static-prop-batches')!
      const batch = batches.children[0] as THREE.InstancedMesh
      expect(batch.count).toBe(props.length)
      const first = root.getObjectByName('prop')!
      const matrix = new THREE.Matrix4()
      const update = vi.spyOn(first, 'updateMatrixWorld')
      renderer.render.mockImplementationOnce(() => {
        expect(root.getObjectByName('prop')).toBeUndefined()
        throw new Error('interrupted')
      })
      expect(() => frame(15)).toThrow('interrupted')
      expect(root.children).toBe(originals)
      expect(update).not.toHaveBeenCalled()
      first.position.x = 21
      engine.nudgePropTransform(props[0].id, { rotationDeg: 45, elevationMm: 200 })
      frame(31)
      expect(batches.children[0]).toBe(batch)
      batch.getMatrixAt(0, matrix)
      expect(matrix.elements).toEqual(first.children[0].matrixWorld.elements.map(Math.fround))
      expect(matrix.elements[12]).toBe(21)
      expect(matrix.elements[13]).toBeCloseTo(0.2)
      renderer.render.mockImplementationOnce(() => {
        expect(root.children).toBe(originals)
        expect(root.getObjectsByProperty('name', 'prop')).toHaveLength(props.length)
        expect(batches.visible).toBe(false)
      })
      engine.capturePng()
      expect(batches.visible).toBe(true)
      const retired = vi.spyOn(batch, 'dispose')
      const unregister = engine.registerLayer(() => ({
        sync() {}, update() { first.children[0].position.y++ }, dispose() {},
      }))
      frame(47)
      expect(retired).toHaveBeenCalledTimes(1)
      frame(63)
      const dynamic = batches.children[0] as THREE.InstancedMesh
      dynamic.getMatrixAt(0, matrix)
      expect(matrix.elements[13]).toBeCloseTo(2.2)
      unregister()
      frame(79)
      const recompiled = batches.children[0] as THREE.InstancedMesh
      expect(recompiled.count).toBe(props.length)
      first.clear().add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ transparent: true })))
      frame(95)
      expect((batches.children[0] as THREE.InstancedMesh).count).toBe(props.length - 1)
      expect(first.children[0].layers.mask).toBe(1)
      engine.loadView(fixtureView({ audience: 'player' }), mockPack())
      expect(batches.parent).toBeNull()
      expect(engine.getExportSceneRoot()!.parent!.getObjectByName('static-prop-batches')!.children).toHaveLength(0)
    } finally { engine.dispose() }
  })

  it('keeps animated, transparent and moved baked shapes out of the static draw list', () => {
    const { engine, frame, renderer } = createTestEngine()
    const shadow = new THREE.MeshBasicMaterial({ transparent: true, polygonOffset: true, depthWrite: false, vertexColors: true })
    const stamp = new THREE.PlaneGeometry(1, 1)
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.8 })
    const pack = mockPack({ buildProp: (_three, prop) => {
      const decal = new THREE.Mesh(stamp, shadow)
      decal.userData.groundDecal = true
      if (prop.id === props[0].id) {
        const flame = new THREE.Mesh(stamp, glass)
        flame.name = 'flame'
        return { object: new THREE.Group().add(decal, flame), animators: [() => { flame.position.y++ }] }
      }
      const geometry = new THREE.BoxGeometry()
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geometry.attributes.position.count * 3), 3))
      const rock = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true }))
      rock.name = 'stone'
      return { object: new THREE.Group().add(decal, rock) }
    } })
    try {
      engine.loadView(fixtureView({ props }), pack)
      const root = engine.getExportSceneRoot()!
      const proxies = root.parent!.getObjectByName('static-prop-batches')!
      const decal = proxies.children.find(child => child instanceof THREE.InstancedMesh) as THREE.InstancedMesh
      expect(decal.count).toBe(props.length)
      expect(decal.material).toBe(shadow)
      const baked = proxies.children.find(child => !(child instanceof THREE.InstancedMesh)) as THREE.Mesh
      const freed = vi.spyOn(baked.geometry, 'dispose')
      renderer.render.mockImplementationOnce(() => {
        expect(root.getObjectByName('stone')).toBeUndefined()
        expect(root.getObjectByName('flame')!.position.y).toBe(1)
      })
      frame(16)
      engine.nudgePropTransform(props[1].id, { elevationMm: 750 })
      renderer.render.mockImplementationOnce(() => {
        expect(root.getObjectsByProperty('name', 'stone')).toHaveLength(1)
        expect(root.getObjectByName('stone')!.matrixWorld.elements[13]).toBeCloseTo(0.75)
      })
      frame(32)
      expect(freed).toHaveBeenCalledOnce()
      expect(root.getObjectsByProperty('name', 'prop')).toHaveLength(props.length)
      expect(root.getObjectByName('flame')!.position.y).toBe(2)
    } finally { engine.dispose() }
  })
})

describe('SceneweaveThreeEngine static prop batches', () => {
  it('uses opt-in silhouettes only in the distant interactive view, preserving detailed picking and captures', () => {
    const { engine, frame, renderer, canvas } = createTestEngine()
    Object.assign(canvas, { height: 720, width: 960 })
    const geometry = new THREE.BoxGeometry(.6, 1.2, .6)
    const material = new THREE.MeshStandardMaterial({ color: '#558366' })
    const simplified = new THREE.ConeGeometry(.5, 1, 4).translate(0, .5, 0)
    const colors = new Float32Array(simplified.getAttribute('position').count * 3).fill(.6)
    simplified.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const freed = vi.fn()
    simplified.addEventListener('dispose', freed)
    const build = vi.fn(() => new THREE.Mesh(simplified, new THREE.MeshStandardMaterial({ vertexColors: true })))
    const pack = mockPack({
      buildProp: (_, prop) => ({
        object: new THREE.Mesh(geometry, material), castShadow: true, receiveShadow: true,
        lights: prop.id === 'model-0' ? [{ x: 0, y: 1, z: 0, color: '#ffddbb', distance: 1, intensity: 1 }] : undefined,
      }),
      overviewModels: { key: () => 'one', build },
    })
    const boundsMm = { x: 0, y: 0, width: 650000, height: 650000 }
    const props = Array.from({ length: 256 }, (_, i): PropV2 => ({
      ...testProp, id: 'model-' + i, category: 'pine-tree', volumeKind: 'tree', layer: 'canopy',
      positionMm: { x: 280000 + (i % 16) * 5000, y: 280000 + Math.floor(i / 16) * 5000 },
      elevationMm: 0, modelSeed: 1, glow: undefined,
    }))
    const view = fixtureView({ boundsMm, floor: { ...fixtureView().floor, boundsMm }, props })
    let distant = 0, detailed = 0
    renderer.render.mockImplementation(scene => {
      distant = detailed = 0
      scene.traverseVisible(node => {
        if (!(node instanceof THREE.Mesh) || node.layers.mask !== 1) return
        const count = node instanceof THREE.InstancedMesh ? node.count : 1
        if (node.geometry === simplified) distant += count
        if (node.geometry === geometry) detailed += count
      })
    })
    try {
      engine.loadView(view, pack)
      frame(16)
      // A pack-supplied light keeps its original prop in the draw, even with no glow field.
      expect([distant, detailed]).toEqual([props.length - 1, 1])
      const root = engine.getExportSceneRoot()!
      expect(root.getObjectsByProperty('name', 'prop')).toHaveLength(props.length)
      engine.capturePng()
      expect([distant, detailed]).toEqual([0, props.length])
      engine.setCameraPreset('street')
      frame(32)
      expect([distant, detailed]).toEqual([0, props.length])
      const camera = renderer.render.mock.calls.at(-1)![1]
      camera.position.set(325, 850, 925)
      frame(36)
      expect([distant, detailed]).toEqual([props.length - 1, 1])
      const tree = root.getObjectsByProperty('name', 'prop')[1]
      const original = tree.position.clone()
      tree.position.x += 1
      engine.nudgePropTransform(props[1].id, {})
      frame(40)
      expect([distant, detailed]).toEqual([0, props.length])
      tree.position.copy(original)
      engine.nudgePropTransform(props[1].id, {})
      frame(44)
      expect([distant, detailed]).toEqual([props.length - 1, 1])
      engine.setCameraPreset('tactical')
      frame(48)
      expect([distant, detailed]).toEqual([props.length - 1, 1])
      const unregister = engine.registerLayer(() => ({ sync() {}, dispose() {} }))
      frame(64)
      expect([distant, detailed]).toEqual([0, props.length])
      unregister()
      frame(80)
      expect([distant, detailed]).toEqual([props.length - 1, 1])
      expect(build).toHaveBeenCalledTimes(1)
      engine.nudgePropTransform(props[1].id, { elevationMm: 220 })
      frame(96)
      expect([distant, detailed]).toEqual([0, props.length])
    } finally { engine.dispose() }
    expect(freed).toHaveBeenCalledTimes(1)
  })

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
  it.each(['gm', 'player'] as const)('fits imported token models and preserves workshop model anchors in the %s view', async audience => {
    vi.stubGlobal('ProgressEvent', Event)
    const rawModel = { ...glbAsset, dataUrl: `data:${glbAsset.mimeType};base64,${triangleGlb().toString('base64')}` }
    const doc = createBlankWorld()
    const floorId = doc.floors[0].id
    const footprint = { mode: 'cells', columns: 1, rows: 1 } as const
    const sizeMm = { width: 1000, height: 1500, depth: 1500 }
    const imported: PropV2 = {
      ...testProp, floorId, sizeMm, positionMm: { x: 0, y: 0 }, rotationDeg: 0, elevationMm: 0, glow: null,
      modelAssetId: rawModel.id, token: { footprint },
    }
    const workshop: PropV2 = {
      ...imported, id: 'workshop', textureAssetId: 'preview', token: { footprint, appearance: {
        poseId: 'standing', poses: [{ id: 'standing', name: 'Standing', modelAssetId: rawModel.id, textureAssetId: 'preview', sizeMm }],
      } },
    }
    doc.props = [imported, workshop]
    doc.assets = { [rawModel.id]: rawModel, preview: { id: 'preview', mimeType: 'image/png' } }
    const view = filterWorldForAudience(doc, audience)
    const tracker = new ResourceTracker()
    try {
      const pack = mockPack()
      const [staticNode, workshopNode] = view.props.map(prop => buildPropNode(prop, view, pack, tracker, 'balanced'))
      for (const node of [staticNode, workshopNode]) {
        await vi.waitFor(() => expect(node.getObjectByName('loaded-triangle')).toBeInstanceOf(THREE.Mesh))
      }
      const fitted = new THREE.Box3().setFromObject(staticNode)
      expect(fitted.min.toArray()).toEqual([-0.5, 0, -0.75])
      expect(fitted.max.toArray()).toEqual([0.5, 1.5, 0.75])
      const authored = new THREE.Box3().setFromObject(workshopNode)
      expect(authored.min.toArray()).toEqual([2, 3, 4])
      expect(authored.max.toArray()).toEqual([6, 9, 10])
    } finally {
      tracker.disposeAll()
    }
  })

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

describe('resident viewport settings', () => {
  it('retains architecture through quality changes and refreshes lamp, weather and shadow budgets', async () => {
    const { engine, renderer } = createTestEngine({ interactive: true })
    const pack = mockPack({ getAtmosphere: () => ({ lighting, weather: { fogDensityMultiplier: 1, sunMultiplier: 1,
      particleKind: 'rain', particleCount: 80, particleColor: '#ffffff' } }) })
    const view = fixtureView({ rooms: [room], walls: [frontWall], buildings: [building] })
    try {
      engine.loadView(view, pack)
      const root = engine.getViewportRoot()!, scene = root.parent!
      const wall = meshNamed(root, 'wall-solid')
      const rain = scene.getObjectByName('weather-rain') as THREE.LineSegments
      const sun = scene.getObjectByProperty('type', 'DirectionalLight') as THREE.DirectionalLight
      for (const quality of ['high', 'balanced'] as const) {
        const high = quality === 'high'
        if (high) await engine.prepareSettings(quality, 'pure-3d', new AbortController().signal)
        else engine.setQuality(quality)
        expect(engine.getViewportRoot()).toBe(root)
        expect(meshNamed(root, 'wall-solid')).toBe(wall)
        expect(engine.getRenderMetrics().effects!.performance!.installations).toBe(1)
        expect(renderer.getPixelRatio()).toBe(high ? 2 : 1)
        expect(scene.getObjectsByProperty('type', 'PointLight')).toHaveLength(high ? 24 : 12)
        expect(rain.geometry.drawRange.count).toBe(high ? 160 : 80)
        expect(sun.shadow.mapSize.x).toBe(high ? 2048 : 1024)
      }
    } finally { engine.dispose() }
  })

  it('keeps a resident world for a texture preference and avoids rescanning parked meshes on activation', async () => {
    const { engine } = createTestEngine({ interactive: true })
    const store = new WorldStore(createBlankWorld())
    const upper = store.addFloor({ name: 'Upper', elevationMm: 6000 })!
    store.addRoom({ floorId: upper, polygonMm: rect(3000, 3000, 6000, 6000) })
    const scene = prepareSpatialScene(filterSceneForAudience(store.getSnapshot(), 'gm'))
    const pack = mockPack()
    const load = (i: number) => engine.loadView(scene.floors[i], pack, { spatial: { scene, composition: 'world' } }, 'edit')
    try {
      load(1)
      const root = engine.getViewportRoot()!
      const floor = meshNamed(root, 'room-floor')
      const query = engine.getSpatialQuery()
      await engine.prepareSettings('balanced', 'pure-3d', new AbortController().signal)
      expect(engine.getViewportRoot()).toBe(root)
      const scan = vi.spyOn(THREE.Box3.prototype, 'expandByObject')
      load(0)
      expect(scan.mock.calls.some(([obj]) => obj === floor)).toBe(false)
      load(1)
      expect(engine.getSpatialQuery()).toBe(query)
      expect(meshNamed(engine.getViewportRoot()!, 'room-floor')).toBe(floor)
      expect(engine.getRenderMetrics().effects!.performance).toMatchObject({ installations: 1, floorActivations: 2 })
    } finally { engine.dispose() }
  })

  it('rebuilds when a sibling floor consumes the blend preference', async () => {
    const { engine } = createTestEngine({ interactive: true })
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => queueMicrotask(() => run(16)))
    const store = new WorldStore(createBlankWorld())
    const upper = store.addFloor({ name: 'Upper', elevationMm: 6000 })!
    store.addRoom({ floorId: upper, polygonMm: rect(3000, 3000, 6000, 6000) })
    const doc = store.getSnapshot()
    const scene = prepareSpatialScene(filterSceneForAudience({ ...doc,
      rooms: doc.rooms.map(room => ({ ...room, floorTextureAssetId: 'painted-floor' })) }, 'gm'))
    try {
      engine.loadView(scene.floors[0], mockPack(), { spatial: { scene, composition: 'world' } })
      await engine.prepareSettings('balanced', 'pure-3d', new AbortController().signal)
      expect(engine.getRenderMetrics().effects!.performance!.installations).toBe(2)
    } finally { engine.dispose() }
  })
})
