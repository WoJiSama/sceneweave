import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, RENDER_PRESETS, type RenderFeatures } from '@sceneweave/core'
import { A4_INDIRECT_CAPTURE_UNIFORM } from './a4-contract.js'
import { surfaceMaterial, type ThreeThemePack } from './architecture.js'
import { SceneweaveThreeEngine } from './engine.js'
import { primeFloorPrograms } from './floor-mount.js'
import { LampShadows } from './lamp-shadows.js'
import { packBinding, packProgramSample, stagePackLayers } from './pack-layers.js'
import { QualityGovernor } from './quality-governor.js'
import { RenderPipeline } from './render-pipeline.js'
import { ResourceTracker } from './resource-tracker.js'
import { queueRoomMaps, roomProgramSamples } from './room-warmup.js'
import { attachSurfaceDetail, isInstancedSurfaceDetailMaterial, setSurfaceDetailWater } from './surface-detail.js'
import { SceneVisualPass } from './volumetric-fog.js'

function shaderFor(material: THREE.Material) {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
  return shader
}

function editorWarmupEngine(requested: RenderFeatures) {
  const engine = Object.create(SceneweaveThreeEngine.prototype) as SceneweaveThreeEngine
  Object.assign(engine, {
    requested, governor: new QualityGovernor(), pipeline: new RenderPipeline(),
  })
  return engine
}

it('links a detached array variant without resolving real bindings or sharing placeholder uniforms', () => {
  const floor = new ResourceTracker(), owner = new ResourceTracker()
  const renderer = Object.assign(Object.create(THREE.WebGLRenderer.prototype) as THREE.WebGLRenderer, {
    properties: { has: () => false },
  })
  const view = filterWorldForAudience(createBlankWorld(), 'gm')
  const make = () => {
    const map = new THREE.DataTexture(new Uint8Array(16), 2, 2)
    map.userData.staticSurface = true
    map.wrapS = map.wrapT = THREE.RepeatWrapping
    map.minFilter = THREE.LinearMipmapLinearFilter
    map.magFilter = THREE.LinearFilter
    map.generateMipmaps = true
    map.needsUpdate = true
    return map
  }
  const first = make(), second = make(), release = vi.spyOn(first, 'dispose')
  const material = new THREE.MeshStandardMaterial({ normalMap: first, roughnessMap: second })
  const mesh = floor.trackObject(new THREE.InstancedMesh(new THREE.PlaneGeometry(), material, 2))
  mesh.setColorAt(0, new THREE.Color())
  new LampShadows(view, floor).attach(mesh)
  const key = material.customProgramCacheKey(), original = shaderFor(material)
  try {
    second.anisotropy++
    expect(packProgramSample(renderer, mesh, owner)).toBeUndefined()
    second.anisotropy--
    const sample = packProgramSample(renderer, mesh, owner)!
    expect(sample).toBeInstanceOf(THREE.InstancedMesh)
    expect((sample as THREE.InstancedMesh).instanceColor).toBeTruthy()
    const preview = shaderFor(sample.material)
    expect(preview.uniforms).not.toHaveProperty('swAtlas_normalMap')
    expect(preview.fragmentShader).toContain('#define SW_ARRAY_roughnessMap')
    expect(material.customProgramCacheKey()).toBe(key)
    expect(shaderFor(material).fragmentShader).toBe(original.fragmentShader)
    stagePackLayers(renderer, new Set([material]), new Set([first, second]))
    const final = shaderFor(material)
    expect(final.fragmentShader).toBe(preview.fragmentShader)
    expect(final.vertexShader).toBe(preview.vertexShader)
    expect(final.uniforms.swAtlas_normalMap.value).toBeInstanceOf(THREE.DataArrayTexture)
    expect(material.customProgramCacheKey()).toBe(sample.material.customProgramCacheKey())
    expect(packProgramSample(renderer, mesh, owner)).toBeUndefined()
    owner.disposeAll()
    expect(release).not.toHaveBeenCalled()
  } finally { owner.disposeAll(); floor.disposeAll() }
})

it('matches the selected wall and slab shaders without acquiring the pack maps or a second shoreline', () => {
  const tracker = new ResourceTracker()
  const recipe = { relief: .7, staining: .6, moss: .5, importedWeight: .18 }
  const pack = { renderRecipe: { surface: { wall: recipe, wood: recipe } } } as ThreeThemePack
  const map = new THREE.DataTexture(), release = vi.spyOn(map, 'dispose')
  const triple = { map, normalMap: map, roughnessMap: map, color: '#eeeeee', roughness: .6, metalness: 0 }
  const wall = { exterior: triple, interior: triple, cap: triple, trimColor: '#eeeeee' }
  try {
    const samples = roomProgramSamples(tracker, pack, wall, 'tavern-masonry', triple, 'wood-floor', true)
    const [walls, floor, trim] = samples.children as THREE.Mesh[]
    expect(walls).toBeInstanceOf(THREE.InstancedMesh)
    expect(floor).not.toBeInstanceOf(THREE.InstancedMesh)
    expect(floor.material).toMatchObject({ side: THREE.DoubleSide, map })
    expect(trim.material).toMatchObject({ defines: { SW_BATCH_LOCAL_GRAIN: '' } })
    const waterLayer = setSurfaceDetailWater(tracker, filterWorldForAudience(createBlankWorld(), 'gm'))
    const real = attachSurfaceDetail(surfaceMaterial(triple, tracker), tracker, { recipe, kind: 'wall', waterLayer, elevationMm: 0 })
    for (const sample of [...(walls.material as THREE.Material[]), floor.material as THREE.Material]) {
      expect(sample.customProgramCacheKey()).toBe(real.customProgramCacheKey())
      expect(shaderFor(sample)).toEqual({ ...shaderFor(real), uniforms: {} })
    }
  } finally {
    tracker.disposeAll()
    expect(release).not.toHaveBeenCalled()
    map.dispose()
  }
})

it('uploads room finishes once, respects the live texture budget and cancels unfinished maps', () => {
  const owner = new ResourceTracker()
  const [first, resident, second, late] = Array.from({ length: 4 }, () => new THREE.DataTexture(new Uint8Array(4), 1, 1))
  first.needsUpdate = resident.needsUpdate = second.needsUpdate = true
  const samples = owner.trackObject(new THREE.Mesh(new THREE.PlaneGeometry(), [
    new THREE.MeshStandardMaterial({ map: first, normalMap: resident }),
    new THREE.MeshStandardMaterial({ map: first, roughnessMap: second, bumpMap: late }),
  ]))
  const memory = { textures: 55 }
  const initTexture = vi.fn(() => memory.textures++)
  const renderer = { info: { memory }, properties: { has: (map: THREE.Texture) => map === resident }, initTexture } as unknown as THREE.WebGLRenderer
  const tasks: (() => void)[] = []
  const cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', () => 22)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  try {
    queueRoomMaps(renderer, new Set(samples.material), owner, task => tasks.push(task), () => !owner.isDisposed())
    expect(tasks).toHaveLength(2)
    expect(initTexture).not.toHaveBeenCalled()
    for (const task of tasks) task()
    expect(initTexture).toHaveBeenCalledExactlyOnceWith(first)
    owner.disposeAll()
    expect(cancel).toHaveBeenCalledExactlyOnceWith(22)
    memory.textures = 10
    for (const task of tasks) task()
    expect(initTexture).toHaveBeenCalledOnce()
  } finally { owner.disposeAll(); vi.unstubAllGlobals() }
})

it('prepares only an active GM floor and releases its previous palette on replacement', () => {
  const engine = editorWarmupEngine(RENDER_PRESETS.draft)
  const tracker = new ResourceTracker()
  const view = filterWorldForAudience(createBlankWorld(), 'gm')
  const floor = { color: '#ffffff', roughness: .8, metalness: 0 }
  const pack = {
    getWallMaterials: vi.fn(() => ({ exterior: floor, interior: floor, cap: floor, trimColor: '#334455' })),
    getSurfaceMaterial: vi.fn(() => floor),
  } as unknown as ThreeThemePack
  const mounted = { view, tracker, pack, roomPrograms: undefined as ResourceTracker | undefined }
  const compile = vi.fn(() => new Set())
  const renderer = { getContext: () => ({ flush() {} }), getRenderTarget: () => null, info: { memory: { textures: 0 } },
    setRenderTarget: vi.fn(), compileAsync() {}, compile }
  Object.assign(engine, { mounted, renderer, layerView: { ...view, audience: 'player' }, interactive: true,
    scene: new THREE.Scene(), supportsVisualPass: () => false, contextLife: new AbortController() })
  const submit = () => engine.prepareRoomMaterials(pack, 'tavern-masonry', 'wood-floor')
  try {
    submit()
    expect(pack.getWallMaterials).not.toHaveBeenCalled()
    Object.assign(engine, { layerView: view })
    submit()
    expect(compile).toHaveBeenCalledOnce()
    expect(renderer.setRenderTarget).not.toHaveBeenCalled()
    const first = mounted.roomPrograms!
    expect(first.isDisposed()).toBe(false)
    submit()
    expect(first.isDisposed()).toBe(true)
    expect(mounted.roomPrograms?.isDisposed()).toBe(false)
    tracker.disposeAll()
    expect(mounted.roomPrograms?.isDisposed()).toBe(true)
  } finally { tracker.disposeAll() }
})

it('borrows only visible finished leaf materials and drops unsent batches on cancellation', () => {
  const tracker = new ResourceTracker(), root = new THREE.Group(), geo = new THREE.BoxGeometry()
  const map = tracker.trackTexture(new THREE.DataTexture())
  map.userData.staticSurface = true
  const unfinished = new THREE.MeshStandardMaterial({ normalMap: map })
  packBinding(unfinished, tracker.trackTexture(new THREE.DataTexture()))
  const custom = new THREE.MeshStandardMaterial()
  custom.onBeforeCompile = vi.fn()
  const hidden = new THREE.Group().add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()))
  hidden.visible = false
  const ready = Array.from({ length: 6 }, () => new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial(), 1))
  ready[0].material = attachSurfaceDetail(tracker.trackMaterial(ready[0].material), tracker, {
    recipe: { relief: .7, staining: .6, moss: .5, importedWeight: .18 }, kind: 'wood', elevationMm: 0,
  })
  root.add(hidden, new THREE.Mesh(geo, custom), new THREE.Mesh(geo, unfinished),
    new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ transmission: .8 })),
    new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ blending: THREE.AdditiveBlending })),
    new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ transparent: true })), ...ready, new THREE.Mesh(geo, ready[0].material))
  tracker.trackObject(root)
  const batches: THREE.Object3D[][] = []
  const stages = primeFloorPrograms([root], batch => batches.push(batch.children))
  try {
    expect(stages.next().done).toBe(false)
    stages.return()
    expect(batches).toEqual([ready.slice(0, 4)])
    expect(ready.every(mesh => mesh.parent === root)).toBe(true)
    expect(custom.onBeforeCompile).not.toHaveBeenCalled()
    batches.length = 0
    for (const step of primeFloorPrograms([root], batch => batches.push(batch.children))) expect(step).toBeUndefined()
    expect(batches.flat()).toEqual(ready)
  } finally { stages.return(); tracker.disposeAll() }
})

it.each(['plain', 'air', 'ocean', 'interrupted'])('matches final material hooks and restores detail batching after %s staging', mode => {
  const scene = new THREE.Scene(), tracker = new ResourceTracker()
  const fog = scene.fog = new THREE.Fog('#ffffff', 1, 12)
  const medium = mode === 'plain' ? undefined : createBlankWorld().environment
  if (medium && mode === 'ocean') medium.globalWaterLevelMm = 300
  const upstream = tracker.trackMaterial(new THREE.MeshStandardMaterial())
  const detail = attachSurfaceDetail(upstream, tracker, {
    recipe: { relief: .7, staining: .6, moss: .5, importedWeight: .18 }, kind: 'wood', elevationMm: 0,
  })
  const hook = detail.onBeforeCompile
  const glass = new THREE.MeshStandardMaterial({ transparent: true })
  const samples = tracker.trackObject(new THREE.Group().add(
    new THREE.Mesh(new THREE.PlaneGeometry(), detail), new THREE.Mesh(new THREE.PlaneGeometry(), glass)))
  const warm = new THREE.WebGLRenderTarget(1, 1)
  const original = new THREE.WebGLRenderTarget(2, 2)
  let target: THREE.WebGLRenderTarget | null = original
  const compile = vi.fn(() => {
    expect(target).toBe(warm)
    expect(scene.fog).toBe(medium ? null : fog)
    const shader = { uniforms: {}, fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      vertexShader: THREE.ShaderLib.standard.vertexShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
    detail.onBeforeCompile(shader, renderer)
    expect(shader.uniforms).toHaveProperty(A4_INDIRECT_CAPTURE_UNIFORM)
    expect(glass.customProgramCacheKey().includes('/optical/')).toBe(!!medium)
    if (mode === 'interrupted') throw Error('cancelled')
    return new Set([detail, glass])
  })
  const renderer = {
    getContext: () => ({ flush() {}, getInternalformatParameter: () => null }), extensions: { has: () => true },
    getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t }, compile,
  } as unknown as THREE.WebGLRenderer
  const pass = new SceneVisualPass(renderer)
  const engine = editorWarmupEngine(RENDER_PRESETS.high)
  Object.assign(engine, { renderer, camera: new THREE.PerspectiveCamera(), supportsVisualPass: () => true, warmupTarget: () => warm })
  const submit = () => engine['queueEditorPrograms'](samples, false, medium, [], { scene, pass })
  try {
    if (mode === 'interrupted') expect(submit).toThrow('cancelled')
    else submit()
    expect(compile).toHaveBeenCalledOnce()
    expect(target).toBe(original)
    expect(scene.fog).toBe(fog)
    expect(detail.onBeforeCompile).toBe(hook)
    expect(isInstancedSurfaceDetailMaterial(detail)).toBe(true)
  } finally {
    pass.dispose()
    warm.dispose()
    original.dispose()
    tracker.disposeAll()
  }
})
