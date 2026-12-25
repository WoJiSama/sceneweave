import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { SceneAirEffects } from './air-effects.js'
import { finishBuild } from './build-steps.js'
import { BuildingPartLod } from './building-lod.js'
import { CanopyDetails } from './canopy-details.js'
import { opticalUniforms } from './medium-optics.js'
import { MediumTransparency } from './medium-transparent.js'
import { applyPackLayers, packBinding } from './pack-layers.js'
import { ResourceTracker } from './resource-tracker.js'
import { registerRockCustomTexture } from './rock-pbr.js'
import { buildExtendedRoofProfile } from './roof-miter.js'
import { prepareRoofTilePrograms, RoofTileLod } from './roof-tiles.js'
import { TreeShadowDepth } from './tree-shadow.js'
import { warmViewport } from './viewport-warmup.js'

it('links the ecology depth variant and warms its shared atlas before drawing', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const atlas = new THREE.DataTexture(new Uint8Array(512 * 512 * 4), 512, 512)
  atlas.needsUpdate = true
  const surface = new THREE.MeshStandardMaterial({ map: atlas, alphaTest: .43, side: THREE.DoubleSide })
  const leaf = new THREE.Mesh(new THREE.PlaneGeometry(), surface)
  leaf.frustumCulled = false
  leaf.castShadow = true
  const depth = leaf.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  depth.userData.ecologyShadowDepth = true
  depth.customProgramCacheKey = () => 'test-ecology-shadow'
  depth.onBeforeCompile = vi.fn()
  scene.add(sun, leaf)
  const compiled: THREE.MeshDepthMaterial[] = []
  const upload = vi.fn<(map: THREE.Texture) => void>()
  const render = vi.fn(() => {
    expect(upload).toHaveBeenCalledOnce()
    expect(upload.mock.calls[0][0]).toBe(atlas)
  })
  const renderer = {
    shadowMap: { enabled: true, autoUpdate: true }, extensions: { has: () => false },
    getViewport: (v: THREE.Vector4) => v, setViewport() {}, getRenderTarget: () => null, setRenderTarget() {},
    getContext: () => ({ flush() {}, fenceSync: () => null }), initTexture: upload, render,
    compile(stage: THREE.Scene) {
      for (const node of stage.children) {
        if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshDepthMaterial) compiled.push(node.material)
      }
    },
  } as unknown as THREE.WebGLRenderer
  try {
    finishBuild(warmViewport(renderer, scene, camera, false, { programsOnly: true }))
    expect(render).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(compiled).toHaveLength(1)
    expect(compiled[0].map).toBe(atlas)
    expect(compiled[0]).toMatchObject({ alphaTest: .43, side: THREE.DoubleSide, depthPacking: THREE.RGBADepthPacking })
    expect(compiled[0].onBeforeCompile).toBe(depth.onBeforeCompile)
    expect(compiled[0].customProgramCacheKey()).toBe(depth.customProgramCacheKey())
    finishBuild(warmViewport(renderer, scene, camera, false))
    expect(render).toHaveBeenCalled()
    expect(depth.map).toBeNull()
  } finally {
    atlas.dispose()
    leaf.geometry.dispose()
    surface.dispose()
    depth.dispose()
    sun.dispose()
  }
})

it('uploads registered uniform-only rock maps and a floor contact array before the hidden draw', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const active = new ResourceTracker(), sibling = new ResourceTracker()
  const normal = active.trackTexture(new THREE.DataTexture(new Uint8Array(1024 ** 2 * 2), 1024, 1024, THREE.RGFormat))
  const contact = sibling.trackTexture(new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4 * 3), 4, 4, 3))
  normal.needsUpdate = contact.needsUpdate = true
  registerRockCustomTexture(active, normal)
  registerRockCustomTexture(sibling, normal)
  registerRockCustomTexture(sibling, contact)
  const material = new THREE.MeshStandardMaterial()
  material.onBeforeCompile = shader => {
    shader.uniforms.swRockNormalXY = { value: normal }
    shader.uniforms.swRockContact = { value: contact }
  }
  const mesh = active.trackObject(new THREE.Mesh(new THREE.PlaneGeometry(), material))
  mesh.frustumCulled = false
  scene.add(mesh)
  const initTexture = vi.fn()
  const render = vi.fn(() => expect(initTexture.mock.calls.map(([texture]) => texture)).toEqual([normal, contact]))
  const renderer = {
    shadowMap: { enabled: false, autoUpdate: true },
    extensions: { has: () => false }, getViewport: (v: THREE.Vector4) => v, setViewport() {},
    getRenderTarget: () => null, setRenderTarget() {},
    getContext: () => ({ flush() {}, fenceSync: () => null }),
    initTexture, render, compile() {},
  } as unknown as THREE.WebGLRenderer
  try {
    finishBuild(warmViewport(renderer, scene, camera, false, { rockTrackers: [active, sibling] }))
    expect(render).toHaveBeenCalled()
    expect(initTexture).toHaveBeenCalledTimes(2)
  } finally {
    active.disposeAll()
    sibling.disposeAll()
  }
})

it('uploads maps while programs link and retains only depth proxies until a cancelled link finishes', async () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const fog = scene.fog = new THREE.Fog(0, 10, 50)
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const map = new THREE.DataTexture()
  map.needsUpdate = true
  const m = new THREE.MeshStandardMaterial({ map, normalMap: map, metalnessMap: map, roughnessMap: map, alphaTest: .25 })
  const tree = new THREE.InstancedMesh(new THREE.PlaneGeometry(), m, 1)
  const depth = tree.customDepthMaterial = new TreeShadowDepth()
  tree.castShadow = true
  scene.add(sun, tree)
  const snapshot: THREE.Object3D[] = []
  let target: THREE.WebGLRenderTarget | null = null
  let done!: (scene: THREE.Scene) => void
  const pending = new Promise<THREE.Scene>(resolve => { done = resolve })
  const renderer = {
    shadowMap: { enabled: true, autoUpdate: true },
    extensions: { has: () => true }, getViewport: (v: THREE.Vector4) => v,
    getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t },
    initTexture: vi.fn(), render: vi.fn(),
    compileAsync: (s: THREE.Scene) => {
      expect(s.fog).toBeNull()
      snapshot.push(...s.children)
      return pending
    },
  }
  const steps = warmViewport(renderer as unknown as THREE.WebGLRenderer, scene, camera, true, { spatial: true })
  try {
    expect(steps.next().done).toBe(false)
    expect(renderer.initTexture).toHaveBeenCalledExactlyOnceWith(map)
    expect(renderer.render).not.toHaveBeenCalled()
    const proxy = snapshot.find(n => n instanceof THREE.InstancedMesh && n.material instanceof THREE.MeshDepthMaterial) as THREE.Mesh
    const linked = proxy.material as THREE.MeshDepthMaterial
    expect(linked).not.toBe(depth)
    expect(linked.side).toBe(THREE.BackSide)
    expect(linked.alphaTest).toBe(.25)
    expect(linked.map).toBe(map)
    expect(linked.customProgramCacheKey()).toBe(depth.customProgramCacheKey())
    expect(depth.map).toBeNull()
    expect(snapshot.some(n => n instanceof THREE.Mesh && n !== tree && n.material === m)).toBe(true)
    const disposed = vi.fn()
    linked.addEventListener('dispose', disposed)
    steps.return()
    expect(disposed).not.toHaveBeenCalled()
    expect(scene.children).toEqual([sun, tree])
    expect(scene.fog).toBe(fog)
    expect(target).toBeNull()
    done(scene)
    await pending
    expect(disposed).toHaveBeenCalledOnce()
  } finally {
    done(scene)
    steps.return()
    tree.dispose()
    tree.geometry.dispose()
    depth.dispose()
    m.dispose()
    map.dispose()
  }
})

it('links and draws both optical point materials before the other 64-slot candidates', async () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const fog = scene.fog = new THREE.Fog(0, 10, 50)
  const air = new SceneAirEffects()
  scene.add(air.group)
  const samples = air.prepareWarmup(camera)
  const optics = new MediumTransparency(opticalUniforms())
  optics.configure(true, false)
  const geometry = new THREE.PlaneGeometry()
  const crowd = Array.from({ length: 70 }, (_, i) => {
    const material = new THREE.MeshBasicMaterial()
    material.customProgramCacheKey = () => `fixture/${i}`
    return new THREE.Mesh(geometry, material)
  })
  scene.add(...crowd)
  const hidden = new THREE.WebGLRenderTarget(1, 1)
  let target: THREE.WebGLRenderTarget | null = null
  const linked = new Set<THREE.Object3D>()
  const drawn: THREE.Object3D[] = []
  const renderer = {
    shadowMap: { enabled: false, autoUpdate: true }, extensions: { has: () => true }, getViewport: (v: THREE.Vector4) => v,
    getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t }, initTexture: vi.fn(),
    compileAsync: async (s: THREE.Scene) => {
      expect(s.fog).toBeNull()
      expect(target).toBe(hidden)
      for (const node of s.children) linked.add(node)
      return s
    },
    render: (s: THREE.Scene) => {
      expect(s.fog).toBeNull()
      expect(target).toBe(hidden)
      for (const node of s.children) {
        expect(linked.has(node)).toBe(true)
        drawn.push(node)
      }
    },
  } as unknown as THREE.WebGLRenderer
  const steps = warmViewport(renderer, scene, camera, true, {
    spatial: true, priority: [samples.group], target: hidden, stageOptics: root => optics.stage(root),
  })
  try {
    for (let step = steps.next(); !step.done; step = steps.next()) await Promise.resolve()
    expect(drawn).toHaveLength(64)
    expect(drawn.slice(0, 2)).toEqual(samples.group.children)
    expect(linked.size).toBe(72)
    for (const node of drawn.slice(0, 2)) {
      const points = node as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
      const shader = { fragmentShader: points.material.fragmentShader, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
      points.material.onBeforeCompile(shader, renderer)
      expect(shader.fragmentShader).toContain('#define SW_NO_SEALS 1')
      expect(shader.fragmentShader).not.toContain('#define SW_NO_OCEAN 1')
      expect(shader.fragmentShader).toContain('SW_FRAGMENT_TRANSPORT')
      expect(points.geometry.drawRange.count).toBe(1)
    }
    expect(scene.children).toEqual([air.group, ...crowd])
    expect(scene.fog).toBe(fog)
    expect(air.count).toBe(0)
    expect(target).toBeNull()
  } finally {
    steps.return()
    samples.dispose()
    optics.dispose()
    air.dispose()
    for (const item of crowd) item.material.dispose()
    geometry.dispose()
    hidden.dispose()
  }
})

it('collects both final shader keys when pack array assembly splits equivalent materials', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const owner = new THREE.DataTexture(), geometry = new THREE.PlaneGeometry()
  const textures = [THREE.ClampToEdgeWrapping, THREE.RepeatWrapping, THREE.RepeatWrapping].map(wrap => {
    const texture = new THREE.DataTexture(new Uint8Array(16), 2, 2)
    texture.userData.staticSurface = true
    texture.wrapS = texture.wrapT = wrap
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.generateMipmaps = true
    texture.needsUpdate = true
    return texture
  })
  const materials = textures.map(normalMap => {
    const material = new THREE.MeshStandardMaterial({ normalMap })
    const binding = packBinding(material, owner)!
    material.customProgramCacheKey = () => binding.slots.join('/')
    material.onBeforeCompile = shader => applyPackLayers(binding, material, shader)
    scene.add(new THREE.Mesh(geometry, material))
    return material
  })
  expect(materials.map(m => m.customProgramCacheKey())).toEqual(['', '', ''])
  let target: THREE.WebGLRenderTarget | null = null
  const compiled: string[] = [], drawn: string[] = []
  const collect = (s: THREE.Scene, output: string[]) => s.children.forEach(node => {
    const material = (node as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material
    const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
    material.onBeforeCompile(shader, renderer)
    output.push(shader.fragmentShader.includes('#define SW_ARRAY_normalMap') ? 'array' : 'ordinary')
  })
  const renderer = Object.assign(Object.create(THREE.WebGLRenderer.prototype) as THREE.WebGLRenderer, {
    shadowMap: { enabled: false, autoUpdate: true }, properties: { has: () => false },
    extensions: { has: () => false }, getViewport: (v: THREE.Vector4) => v,
    getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t },
    getContext: () => ({ flush: vi.fn() }), initTexture: vi.fn(),
    compile: (s: THREE.Scene) => collect(s, compiled), render: (s: THREE.Scene) => collect(s, drawn),
  })
  try {
    finishBuild(warmViewport(renderer, scene, camera, true, { spatial: true }))
    expect(compiled).toEqual(['ordinary', 'array'])
    expect(drawn).toEqual(compiled)
    expect(renderer.initTexture.mock.calls.map(([texture]) => texture)).toEqual([textures[0], expect.any(THREE.DataArrayTexture)])
  } finally {
    for (const material of materials) material.dispose()
    for (const texture of textures) texture.dispose()
    geometry.dispose()
    owner.dispose()
  }
})

it('links hidden facade instances and their near-only shadow without switching LOD', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight(), facade = new THREE.Group()
  sun.castShadow = true
  scene.add(sun, facade)
  const leaf = new THREE.InstancedMesh(new THREE.OctahedronGeometry(), new THREE.MeshStandardMaterial(), 3)
  facade.add(leaf)
  new BuildingPartLod().add(leaf, undefined, true)
  leaf.visible = false
  const compiled: THREE.Material[] = []
  const renderer = {
    shadowMap: { enabled: true, type: THREE.PCFShadowMap }, extensions: { has: () => false },
    getViewport: (v: THREE.Vector4) => v, getRenderTarget: () => null, setRenderTarget() {},
    getContext: () => ({ flush() {} }),
    compile: (stage: THREE.Scene) => stage.traverse(node => {
      if (node instanceof THREE.InstancedMesh && !node.instanceColor) compiled.push(node.material)
    }),
  } as unknown as THREE.WebGLRenderer
  try {
    finishBuild(warmViewport(renderer, scene, camera, true, { spatial: true, residentSources: [facade], programsOnly: true }))
    expect(compiled).toContain(leaf.material)
    expect(compiled.find(m => m instanceof THREE.MeshDepthMaterial)?.side).toBe(THREE.BackSide)
    expect(leaf.visible).toBe(false)
    expect(leaf.castShadow).toBe(false)
    expect(leaf.parent).toBe(facade)
  } finally {
    leaf.dispose()
    leaf.geometry.dispose()
    leaf.material.dispose()
    sun.dispose()
  }
})

it('warms instanced and clipped roof shadow programs while leaving authored roofs unbuilt', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const shadowSize = sun.shadow.mapSize.clone()
  scene.add(sun)
  const canopy = new CanopyDetails(), tracker = new ResourceTracker()
  const architecture = new THREE.Group(), roof = new THREE.Group()
  architecture.add(roof)
  const lod = new RoofTileLod(architecture, tracker)
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
  const envelope = buildExtendedRoofProfile([[[0, 0], [9, 0], [9, 8], [0, 8]]],
    { id: 'roof', style: 'gable', pitchDeg: 36, ridgeAxis: 'x' }, 3).envelope
  lod.add({ root: roof, envelope, material, trim: material, packId: 'fixture', neighbours: [],
    recipe: { widthMm: 300, courseMm: 280, archMm: 42, tintSpread: .16 } })
  const tiles = prepareRoofTilePrograms(architecture)!
  const mesh = canopy.prepareWarmup()
  const depths: THREE.Mesh<THREE.BufferGeometry, THREE.MeshDepthMaterial>[] = []
  const casters = new Set<string>()
  let target: THREE.WebGLRenderTarget | null = null
  const renderer = {
    shadowMap: { enabled: true, autoUpdate: true, needsUpdate: true, type: THREE.PCFShadowMap },
    extensions: { has: () => false }, getViewport: (v: THREE.Vector4) => v,
    getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t },
    getContext: () => ({ flush() {} }),
    compile: (s: THREE.Scene) => s.traverse(node => {
      if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshDepthMaterial) depths.push(node)
    }),
    render: (s: THREE.Scene) => {
      expect(sun.shadow.mapSize).toEqual(shadowSize)
      for (const object of s.children) if (object instanceof THREE.Mesh && object.castShadow) casters.add(object.name)
    },
  } as unknown as THREE.WebGLRenderer
  try {
    finishBuild(warmViewport(renderer, scene, camera, true, { spatial: true, priority: [tiles.group, mesh] }))
    expect(roof.children).toHaveLength(0)
    expect(canopy.group.children).toHaveLength(0)
    expect(casters).toEqual(new Set(['roof-tile-instances', 'roof-tiles-cut', 'foliage-detail-warmup']))
    expect(depths.map(node => [node instanceof THREE.InstancedMesh, node.material.side, node.material.depthPacking])).toEqual([
      [true, THREE.BackSide, THREE.BasicDepthPacking], [false, THREE.BackSide, THREE.BasicDepthPacking],
      [true, THREE.DoubleSide, THREE.BasicDepthPacking],
    ])
    expect(renderer.shadowMap.needsUpdate).toBe(true)
    expect(scene.children).toEqual([sun])
  } finally {
    tiles.dispose()
    tracker.disposeAll()
    canopy.dispose()
  }
})
