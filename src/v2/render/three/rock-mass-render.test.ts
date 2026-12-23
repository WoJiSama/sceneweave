import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience, type WorldViewV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { compileRockMassPlan, type RockMassInstanceV3 } from '@sceneweave/terrain'
import { resolvePickHits3D, SceneweaveThreeEngine } from './engine.js'
import * as archetypes from './rock-archetypes.js'
import { mountRockMasses } from './rock-mass-render.js'
import { makePackResolver } from './pack-context.js'
import * as rockSurface from './rock-surface.js'
import { ResourceTracker } from './resource-tracker.js'
import { SceneVisualPass } from './volumetric-fog.js'

vi.mock('three', async importOriginal => ({ ...await importOriginal<typeof THREE>(), WebGLRenderer: vi.fn() }))
vi.mock('@sceneweave/terrain', async importOriginal => {
  const terrain = await importOriginal<typeof import('@sceneweave/terrain')>()
  return { ...terrain, compileRockMassPlan: vi.fn(terrain.compileRockMassPlan) }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(compileRockMassPlan).mockReset()
  vi.unstubAllGlobals()
})

function instance(view: WorldViewV2, overrides: Partial<RockMassInstanceV3> = {}): RockMassInstanceV3 {
  return {
    id: 'rock-a', floorId: view.floor.id, hostKind: 'escarpment', hostId: 'cliff-a', archetype: 'sedimentary-pillar',
    lithology: 'basalt', role: 'structural', positionMm: { x: 4200, y: 5600, elevationMm: 2700 },
    rotationRad: [.15, .42, -.21], scaleM: [2, .8, 3], shade: .82, seed: 7, tileKey: '0:0',
    proxyMm: { minX: 0, minY: 0, maxX: 8000, maxY: 8000, minElevationMm: 0, maxElevationMm: 6000 },
    ...overrides,
  }
}

function usePlan(view: WorldViewV2, instances: RockMassInstanceV3[]) {
  vi.mocked(compileRockMassPlan).mockReturnValue({ floorId: view.floor.id, audience: view.audience, instances, protections: [], rejectedCount: 0 })
}

function slopeWorld() {
  const world = createBlankWorld({ widthMm: 24000, heightMm: 18000 })
  const rows = 19, cols = 25
  world.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cols, rows, cellSizeMm: 1000,
    rleMm: [cols * 9, 8000, cols * 10, 0] }
  return world
}

function buildTestEngine() {
  let animate: FrameRequestCallback
  const browser = { devicePixelRatio: 1, requestAnimationFrame: (fn: FrameRequestCallback) => { animate = fn; return 1 },
    cancelAnimationFrame: vi.fn() }
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const domElement = Object.assign(new EventTarget(), { ownerDocument,
    style: { filter: '', touchAction: '' }, width: 800, height: 600, remove: vi.fn(),
    toDataURL: vi.fn(() => 'data:image/png;base64,') })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  const renderer = {
    domElement, extensions: { has: () => true }, renderLists: { dispose: vi.fn() },
    shadowMap: { enabled: false, type: THREE.BasicShadowMap, autoUpdate: false, needsUpdate: false },
    toneMappingExposure: 1, setSize: vi.fn(), getPixelRatio: () => 1, setPixelRatio: vi.fn(), getRenderTarget: () => null,
    getContext: () => ({ getInternalformatParameter: () => Int32Array.of(4) }),
    render: vi.fn((_scene: THREE.Scene, _camera: THREE.Camera) => {}), dispose: vi.fn(), forceContextLoss: vi.fn(),
  }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  const composite = vi.spyOn(SceneVisualPass.prototype, 'render').mockImplementation((_renderer, _camera, _frame, draw) => draw())
  return { engine: new SceneweaveThreeEngine(container, { interactive: true }), renderer, composite, frame: () => animate(0) }
}

describe('instanced rock masses', () => {
  it.each([false, true])('leaves resources untouched for an empty plan, with a possible host: %s', eligible => {
    const scene = filterSceneForAudience(eligible ? slopeWorld() : createBlankWorld(), 'player'), view = scene.floors[0]
    usePlan(view, [])
    const tracker = new ResourceTracker(), group = new THREE.Group()
    const build = vi.spyOn(archetypes, 'buildRockArchetypeGeometry')
    const packFor = vi.fn(), resolveMaterial = vi.fn()
    mountRockMasses(group, view, scene, packFor, tracker, 'balanced', 'pure-3d', resolveMaterial)
    if (eligible) expect(compileRockMassPlan).toHaveBeenCalledExactlyOnceWith(view, scene)
    else expect(compileRockMassPlan).not.toHaveBeenCalled()
    expect([build, packFor, resolveMaterial].map(mock => mock.mock.calls.length)).toEqual([0, 0, 0])
    expect(group.children).toHaveLength(0)
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
    tracker.disposeAll()
  })

  it('shares archetypes between batches, bounds the transformed instances and picks the closest structural host', () => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    view.terrainAreas = view.terrainAreas.map(area => ({ ...area, id: 'island' }))
    const rock = instance(view, { hostId: view.floor.id + '|cliff-a' })
    const island = instance(view, { id: 'rock-b', hostKind: 'floating-island', hostId: 'island',
      positionMm: { x: 38000, y: 8000, elevationMm: 3100 }, rotationRad: [0, 0, 0] })
    const detail = { ...island, id: 'rock-c', role: 'detail' as const, positionMm: { ...island.positionMm, elevationMm: 8200 } }
    const granite = { ...rock, id: 'rock-d', lithology: 'granite' as const, positionMm: { ...rock.positionMm, x: 20000 } }
    const painted = { ...rock, id: 'rock-e', hostId: 'painted-cliff', positionMm: { ...rock.positionMm, x: 28000 } }
    usePlan(view, [rock, island, detail, granite, painted])
    const box = new THREE.BoxGeometry()
    box.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(72).fill(.7), 3))
    const build = vi.spyOn(archetypes, 'buildRockArchetypeGeometry').mockReturnValue(box)
    const attach = vi.spyOn(rockSurface, 'attachRockSurface')
    const computeBoundingSphere = THREE.InstancedMesh.prototype.computeBoundingSphere
    const computeBounds = vi.spyOn(THREE.InstancedMesh.prototype, 'computeBoundingSphere').mockImplementation(function (this: THREE.InstancedMesh) {
      expect(this.instanceMatrix.version).toBe(1)
      expect(this.instanceColor?.version).toBe(1)
      computeBoundingSphere.call(this)
    })
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const paint = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const packFor = vi.fn()
    try {
      mountRockMasses(root, view, undefined, packFor, tracker, 'balanced', 'pure-3d', r => ({
        material: r.hostId === painted.hostId ? paint : material, repeat: [2, 2],
      }))
      const meshes = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      const [structures, debris] = meshes
      expect(meshes.map(m => m.count)).toEqual([3, 1, 1])
      expect(build).toHaveBeenCalledExactlyOnceWith('sedimentary-pillar', 'low')
      expect(attach.mock.calls.map(([finish]) => finish)).toEqual([material, paint])
      expect(computeBounds).toHaveBeenCalledTimes(meshes.length)
      expect(meshes.every(m => m.geometry === box && m.frustumCulled && m.receiveShadow)).toBe(true)
      expect([structures.material, meshes[2].material]).toEqual([material, paint])
      expect(material.vertexColors).toBe(true)
      expect([structures.castShadow, debris.castShadow]).toEqual([true, false])
      expect(structures.userData.rockMassHosts).toEqual([
        { kind: 'escarpment', id: 'cliff-a' }, { kind: 'terrain-area', id: 'island' }, { kind: 'escarpment', id: 'cliff-a' },
      ])
      expect(debris.userData.rockMassHosts).toBeUndefined()

      const matrix = new THREE.Matrix4()
      const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3()
      structures.getMatrixAt(0, matrix)
      matrix.decompose(position, rotation, scale)
      for (const [i, target] of [4.2, 2.7, 5.6].entries()) expect(position.getComponent(i)).toBeCloseTo(target)
      for (const [i, target] of [2, 3, .8].entries()) expect(scale.getComponent(i)).toBeCloseTo(target)
      expect(rotation.angleTo(new THREE.Quaternion().setFromEuler(new THREE.Euler(...rock.rotationRad, 'YXZ')))).toBeCloseTo(0)
      const color = new THREE.Color()
      structures.getColorAt(0, color)
      for (const channel of color.toArray()) expect(channel).toBeCloseTo(rock.shade)
      const first = box.boundingSphere!.clone().applyMatrix4(matrix)
      structures.getMatrixAt(1, matrix)
      const combined = first.union(box.boundingSphere!.clone().applyMatrix4(matrix))
      structures.getMatrixAt(2, matrix)
      combined.union(box.boundingSphere!.clone().applyMatrix4(matrix))
      expect(structures.boundingSphere).toEqual(combined)

      root.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(38, 20, 8), new THREE.Vector3(0, -1, 0))
      const hits = ray.intersectObject(root)
      expect(hits[0]).toMatchObject({ object: structures, instanceId: 1 })
      expect(ray.intersectObject(debris)).toEqual([])
      expect(resolvePickHits3D(hits, { audience: 'gm' })).toEqual({ kind: 'terrainArea', id: 'island' })
      ray.ray.origin.set(4.2, 20, 5.6)
      const cliffHits = ray.intersectObject(root)
      const ground = new THREE.Object3D()
      ground.userData.pickTarget = { kind: 'terrainArea', id: 'ground' }
      expect(resolvePickHits3D([...cliffHits, { object: ground, distance: 20, point: new THREE.Vector3() }], { audience: 'gm' }))
        .toEqual({ kind: 'escarpment', id: 'cliff-a' })
      const wall = new THREE.Object3D()
      wall.userData.pickTarget = { kind: 'wall', id: 'wall' }
      expect(resolvePickHits3D([...cliffHits, { object: wall, distance: 1, point: new THREE.Vector3() }], { audience: 'gm' }))
        .toEqual({ kind: 'wall', id: 'wall' })
      const meshDispose = vi.spyOn(structures, 'dispose'), geometryDispose = vi.spyOn(box, 'dispose')
      tracker.disposeAll()
      expect(meshDispose).toHaveBeenCalledOnce()
      expect(geometryDispose).toHaveBeenCalledOnce()
    } finally {
      tracker.disposeAll()
    }
  })

  it('uses local paint or floor rock for heightfields and only picks authored terrain areas', () => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    const paint = { ...view.terrainAreas[0], id: 'paint', priority: 1, material: 'stone-floor' as const, packId: 'paint-pack' }
    view.terrainAreas = [paint, { ...paint, id: 'other-paint' }]
    const placed = (x: number, hostId: string, lithology: RockMassInstanceV3['lithology']) => instance(view, {
      id: 'outcrop-' + x, hostKind: 'heightfield', hostId, lithology,
      positionMm: { x, y: 5000, elevationMm: 4000 }, rotationRad: [0, 0, 0],
    })
    usePlan(view, [placed(4000, view.floor.id + '|paint', 'basalt'), placed(9000, 'other-paint', 'granite'),
      placed(14000, view.floor.id, 'basalt')])
    const base = createFantasyMedievalPack()
    const baseSurface = vi.fn(() => ({ color: '#505057', roughness: .94, metalness: 0 }))
    const paintSurface = vi.fn(() => ({ color: '#a85b48', roughness: .82, metalness: 0 }))
    const packFor = makePackResolver({ ...base, getSurfaceMaterial: baseSurface }, new Map([
      ['paint-pack', { ...base, id: 'paint-pack', getSurfaceMaterial: paintSurface }],
    ]))
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const attach = vi.spyOn(rockSurface, 'attachRockSurface')
    try {
      mountRockMasses(root, view, undefined, packFor, tracker, 'balanced', 'pure-3d')
      const [painted, unpainted] = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
      expect([painted.count, unpainted.count]).toEqual([2, 1])
      expect(painted.material.color.getHexString()).toBe('a85b48')
      expect(unpainted.material.color.getHexString()).toBe('505057')
      expect(paintSurface).toHaveBeenCalledExactlyOnceWith(THREE, 'stone-floor')
      expect(baseSurface).toHaveBeenCalledExactlyOnceWith(THREE, 'ground-rock')
      expect(attach.mock.calls.map(([finish]) => finish)).toEqual([painted.material, unpainted.material])
      expect(painted.userData.rockMassHosts).toEqual([{ kind: 'terrain-area', id: 'paint' }, { kind: 'terrain-area', id: 'other-paint' }])

      root.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(4, 20, 5), new THREE.Vector3(0, -1, 0))
      const paintedHits = ray.intersectObject(root)
      expect(paintedHits[0]).toMatchObject({ object: painted, instanceId: 0 })
      expect(resolvePickHits3D(paintedHits, { audience: 'gm' })).toEqual({ kind: 'terrainArea', id: 'paint' })
      ray.ray.origin.x = 14
      const fallback = ray.intersectObject(root)
      expect(fallback[0]).toMatchObject({ object: unpainted, instanceId: 0 })
      expect(resolvePickHits3D(fallback, { audience: 'gm' })).toBeNull()
    } finally {
      tracker.disposeAll()
      base.disposeTextures?.()
    }
  })

  it.each(['balanced', 'high'] as const)('selects the %s archetype and debris shadow budgets', quality => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    const small = instance(view, { role: 'detail', archetype: 'talus-boulder', scaleM: [.7, .55, .4] })
    const large = { ...small, id: 'large', scaleM: [1.3, .9, .8] as const }
    const scree = { ...small, id: 'scree', archetype: 'talus-scree' as const }
    usePlan(view, [small, large, scree])
    const tracker = new ResourceTracker(), material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const root = new THREE.Group(), build = vi.spyOn(archetypes, 'buildRockArchetypeGeometry')
    try {
      mountRockMasses(root, view, undefined, vi.fn(), tracker, quality, 'blend-2d', () => ({ material, repeat: [1, 1] }))
      const meshes = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      expect(meshes.map(m => [m.count, m.castShadow])).toEqual(quality === 'high' ? [[2, true], [1, true]] : [[1, false], [1, true], [1, false]])
      expect(build.mock.calls).toEqual([['talus-boulder', quality === 'high' ? 'high' : 'low'], ['talus-scree', quality === 'high' ? 'high' : 'low']])
    } finally {
      tracker.disposeAll()
    }
  })

  it('keeps the largest rocks detailed while limiting triangle submissions for dense instances', () => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    const instances = Array.from({ length: 308 }, (_, i) => instance(view, {
      id: 'rock-' + i, archetype: 'fissured-block', positionMm: { x: i * 100, y: 5000, elevationMm: 4000 },
      scaleM: i === 307 ? [12, 6, 8] : [2, 1, 3],
    }))
    usePlan(view, instances)
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    try {
      mountRockMasses(root, view, undefined, vi.fn(), tracker, 'high', 'pure-3d', () => ({ material, repeat: [1, 1] }))
      const batches = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      expect(batches).toHaveLength(2)
      const [fine, coarse] = batches
      expect(fine.count + coarse.count).toBe(instances.length)
      expect(fine.geometry.index!.count).toBeGreaterThan(coarse.geometry.index!.count)
      const triangles = (fine.geometry.index!.count * fine.count + coarse.geometry.index!.count * coarse.count) / 3
      expect(triangles).toBeLessThanOrEqual(100_000)
      const matrix = new THREE.Matrix4()
      fine.getMatrixAt(0, matrix)
      expect(new THREE.Vector3().setFromMatrixScale(matrix).toArray()).toEqual([12, 8, 6].map(x => expect.closeTo(x)))
    } finally { tracker.disposeAll() }
  })

  it('uses Three’s instance-aware normal transform and projects positions through the instance matrix', () => {
    const view = filterWorldForAudience(createBlankWorld(), 'gm'), tracker = new ResourceTracker()
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    material.customProgramCacheKey = () => 'host-material'
    try {
      rockSurface.attachRockSurface(material, view, tracker, 'high', [1, 1])
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.vertexShader).toContain('#ifdef USE_INSTANCING\n  swWorldPos = instanceMatrix * swWorldPos;\n#endif')
      expect(shader.vertexShader).toContain('swRockPosition = (modelMatrix * swWorldPos).xyz;')
      expect(shader.vertexShader).toContain('#include <defaultnormal_vertex>')
      expect(THREE.ShaderChunk.defaultnormal_vertex).toContain('transformedNormal /= vec3( dot( im[ 0 ], im[ 0 ] )')
      expect(shader.fragmentShader).toContain('normalize(vNormal * mat3(viewMatrix))')
      expect(material.customProgramCacheKey()).toBe('host-material/rock')
    } finally {
      tracker.disposeAll()
    }
  })

  it('mounts real sculpted rocks beside the geology and shares the welded host finish', () => {
    const world = createBlankWorld({ widthMm: 14000, heightMm: 10000 })
    const floorId = world.floors[0].id
    world.escarpments = [{ id: 'cliff', floorId, highSide: 'left', visibility: 'public', seed: 19,
      guideMm: [{ x: 0, y: 4800 }, { x: 14000, y: 4800 }],
      stations: [0, 14000].map(distanceMm => ({ distanceMm, topElevationMm: 7500, bottomElevationMm: 0 })) }]
    const scene = filterSceneForAudience(world, 'gm'), pack = createFantasyMedievalPack()
    const { engine } = buildTestEngine()
    try {
      engine.loadView(scene.floors[0], pack, { spatial: { scene, composition: 'single' } })
      const terrain = engine.getViewportRoot()!.getObjectByName('terrain')!
      const cliff = terrain.children.find(node => node.userData.pickTarget?.id === 'cliff') as THREE.Mesh
      const rocks = terrain.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      expect(compileRockMassPlan).toHaveBeenCalledWith(expect.objectContaining({ audience: 'gm' }), scene)
      expect(rocks.length).toBeGreaterThan(0)
      expect(rocks.length).toBeLessThanOrEqual(16)
      expect(rocks.every(rock => rock.material === cliff.material && rock.geometry.hasAttribute('color'))).toBe(true)
      expect(rocks.flatMap(rock => rock.userData.rockMassHosts ?? [])).toContainEqual({ kind: 'escarpment', id: 'cliff' })
    } finally {
      engine.dispose()
      pack.disposeTextures?.()
    }
  })
})

describe('clay inspection', () => {
  it('draws a neutral shadow pass and restores materials, transparency, visibility, lighting and postprocessing', () => {
    const { engine, renderer, composite, frame } = buildTestEngine()
    const pack = createFantasyMedievalPack(), view = filterWorldForAudience(createBlankWorld(), 'player')
    const tracker = new ResourceTracker(), layer = tracker.trackObject(new THREE.Group())
    const box = tracker.trackGeometry(new THREE.BoxGeometry())
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#828e70', vertexColors: true }))
    const glass = tracker.trackMaterial(new THREE.MeshPhysicalMaterial({ transmission: .5 }))
    const cutout = tracker.trackMaterial(new THREE.MeshStandardMaterial({ alphaTest: .5, alphaToCoverage: true }))
    const vineMaterial = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const hiddenMaterial = tracker.trackMaterial(new THREE.MeshBasicMaterial({ visible: false }))
    const cover = tracker.trackMaterial(new THREE.MeshBasicMaterial({ color: '#15181c' }))
    const rocks = new THREE.InstancedMesh(box, material, 1)
    rocks.setColorAt(0, new THREE.Color(.7, .8, .9))
    tracker.trackInstance(rocks)
    const roots = new THREE.Mesh(box, material), water = new THREE.Mesh(box, material)
    roots.name = 'hanging-roots'
    water.name = 'water-surface'
    const vegetation = ['natural-grass', 'nearby-canopy-leaves', 'contact-foliage-vine'].map(name => {
      const mesh = new THREE.InstancedMesh(box, material, 1)
      mesh.name = name
      mesh.castShadow = true
      tracker.trackInstance(mesh)
      return mesh
    })
    const card = new THREE.Mesh(box, cutout)
    card.castShadow = true
    const facadeVine = new THREE.Mesh(box, vineMaterial)
    facadeVine.name = 'facade-ivy-stem'
    const mask = new THREE.Group().add(new THREE.Mesh(box, cover))
    mask.userData.privacyMask = true
    const hidden = new THREE.Mesh(box, material)
    hidden.visible = false
    const panes = new THREE.Mesh(box, [material, glass, cutout, hiddenMaterial, vineMaterial, material])
    const paneMaterials = panes.material
    const lamp = new THREE.PointLight('#ffa800', 2)
    layer.add(rocks, roots, water, mask, hidden, panes, card, facadeVine, lamp, ...vegetation)
    let scene!: THREE.Scene
    engine.registerLayer(ctx => {
      scene = ctx.scene
      scene.add(layer)
      return { preservesStaticMeshes: true, sync() {}, dispose() { layer.removeFromParent() } }
    })
    try {
      engine.loadView(view, pack)
      engine.setArtStyle2D('tea')
      const normalFilter = renderer.domElement.style.filter
      const normalFog = scene.fog, normalLights = scene.children.filter(node => node instanceof THREE.Light)
      const normalSun = normalLights.find(light => light instanceof THREE.DirectionalLight) as THREE.DirectionalLight
      const normalShadowSize = normalSun.shadow.mapSize.clone()
      const normalEnvironment = tracker.trackTexture(new THREE.Texture())
      scene.environment = normalEnvironment
      renderer.shadowMap.enabled = false
      renderer.toneMappingExposure = .73
      frame()
      expect(scene.overrideMaterial).toBeNull()
      expect(composite).toHaveBeenCalled()
      expect(renderer.domElement.style.filter).toBe(normalFilter)
      const normalExposure = renderer.toneMappingExposure
      const color = rocks.instanceColor
      const normalShadow = { ...renderer.shadowMap }
      composite.mockClear()
      let clay!: THREE.MeshStandardMaterial
      renderer.render.mockImplementationOnce(active => {
        clay = active.overrideMaterial as THREE.MeshStandardMaterial
        expect(clay).toMatchObject({ roughness: .9, metalness: 0, vertexColors: false, map: null })
        expect(clay.color.getHexString()).toBe('b8b4ae')
        expect((active.background as THREE.Color).getHexString()).toBe('d8dde4')
        expect(active.fog).toBeNull()
        expect(active.environment).toBeNull()
        const lights: THREE.Light[] = []
        active.traverseVisible(node => { if (node instanceof THREE.Light) lights.push(node) })
        const [sun, fill] = lights as [THREE.DirectionalLight, THREE.HemisphereLight, THREE.AmbientLight]
        const direction = sun.getWorldPosition(new THREE.Vector3()).sub(sun.target.getWorldPosition(new THREE.Vector3())).normalize()
        expect(direction.z).toBeGreaterThan(.6)
        expect(direction.y).toBeGreaterThan(.3)
        expect(direction.y).toBeLessThan(.5)
        expect(fill.groundColor.getHexString()).toBe('c5c0b9')
        expect(fill.intensity).toBe(.9)
        expect(sun.shadow.mapSize.toArray()).toEqual([2048, 2048])
        expect(sun.castShadow).toBe(true)
        expect(renderer.shadowMap).toMatchObject({ enabled: true, type: THREE.PCFShadowMap, autoUpdate: true })
        expect(renderer.toneMappingExposure).toBe(1)
        expect([roots, water, hidden, glass, cutout, vineMaterial, hiddenMaterial, lamp, ...vegetation].every(node => !node.visible)).toBe(true)
        expect(panes.material).toBe(paneMaterials)
        expect(material.visible).toBe(true)
        expect([mask.visible, cover.visible, cover.allowOverride, cover.transparent]).toEqual([true, true, false, false])
        expect(rocks.material).toBe(material)
        expect(rocks.instanceColor).toBe(color)
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof clay.onBeforeCompile>[0]
        clay.onBeforeCompile(shader, renderer as unknown as THREE.WebGLRenderer)
        expect(shader.vertexShader).toContain('vColor = vec4(1.0);')
      })
      engine.setClayInspectionMode(true)
      expect(composite).not.toHaveBeenCalled()
      expect(renderer.domElement.style.filter).toBe('')
      const dispose = vi.spyOn(clay, 'dispose')
      expect(scene.overrideMaterial).toBeNull()
      expect(scene.fog).toBe(normalFog)
      expect(scene.environment).toBe(normalEnvironment)
      expect(scene.background).toBeNull()
      expect(scene.children.filter(node => node instanceof THREE.Light)).toEqual(normalLights)
      expect(normalSun.shadow.mapSize).toEqual(normalShadowSize)
      expect(renderer.shadowMap).toEqual(normalShadow)
      expect(renderer.toneMappingExposure).toBe(normalExposure)
      expect([roots, water, glass, cutout, vineMaterial, lamp, ...vegetation].every(node => node.visible)).toBe(true)
      expect([hidden.visible, hiddenMaterial.visible, cover.allowOverride]).toEqual([false, false, true])

      renderer.render.mockImplementationOnce(() => { throw new Error('draw failed') })
      expect(() => engine.capturePng()).toThrow('draw failed')
      expect(scene.overrideMaterial).toBeNull()
      expect(scene.environment).toBe(normalEnvironment)
      expect([glass.visible, cutout.visible, roots.visible, normalSun.visible, cover.allowOverride]).toEqual([true, true, true, true, true])
      engine.setArtStyle2D('lineArt')
      engine.setClayInspectionMode(false)
      expect(renderer.domElement.style.filter).toContain('grayscale')
      expect(dispose).toHaveBeenCalledOnce()
      expect(composite).toHaveBeenCalledOnce()
      expect(rocks.material).toBe(material)
      expect(rocks.instanceColor).toBe(color)
    } finally {
      engine.dispose()
      tracker.disposeAll()
      pack.disposeTextures?.()
    }
  })

  it.each([['?clay=1', true], ['?clay=0', false]])('reads %s during initialization', (search, enabled) => {
    vi.stubGlobal('window', { location: { search } })
    const { engine, renderer, frame } = buildTestEngine()
    try {
      renderer.render.mockImplementationOnce(scene => { expect(!!scene.overrideMaterial).toBe(enabled) })
      frame()
      expect(renderer.render).toHaveBeenCalledOnce()
    } finally {
      engine.dispose()
    }
  })
})
