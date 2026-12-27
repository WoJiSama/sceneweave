import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { SceneAirEffects } from './air-effects.js'
import { finishBuild } from './build-steps.js'
import { BuildingPartLod } from './building-lod.js'
import { CanopyDetails } from './canopy-details.js'
import { opticalUniforms } from './medium-optics.js'
import { MediumTransparency } from './medium-transparent.js'
import { applyPackLayers, packBinding, waitingForPackLayers } from './pack-layers.js'
import { ResourceTracker } from './resource-tracker.js'
import { registerRockCustomTexture } from './rock-pbr.js'
import { buildExtendedRoofProfile } from './roof-miter.js'
import { prepareRoofTilePrograms, RoofTileLod } from './roof-tiles.js'
import { TreeShadowDepth } from './tree-shadow.js'
import { warmViewport } from './viewport-warmup.js'

it('preserves the live screen, including its scissor and backdrop, on every hidden draw and error', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const color = scene.background = new THREE.Color('#524433')
  const line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial())
  const points = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 32 }))
  line.frustumCulled = points.frustumCulled = false
  scene.add(line, points)
  const viewport = new THREE.Vector4(2, 3, 640, 480), clip = new THREE.Vector4(5, 6, 40, 50)
  let scissorTest = false, draws = 0
  const set = (target: THREE.Vector4) => (x: number | THREE.Vector4, y = 0, z = 0, w = 0) =>
    typeof x === 'number' ? target.set(x, y, z, w) : target.copy(x)
  const renderer = {
    autoClear: true, shadowMap: { enabled: false, autoUpdate: true }, extensions: { has: () => false },
    getViewport: (v: THREE.Vector4) => v.copy(viewport), setViewport: set(viewport),
    getScissor: (v: THREE.Vector4) => v.copy(clip), setScissor: set(clip),
    getScissorTest: () => scissorTest, setScissorTest: (enabled: boolean) => { scissorTest = enabled },
    getRenderTarget: () => null,
    render() {
      expect(scene.background).toBeNull()
      expect(renderer.autoClear).toBe(false)
      expect(viewport.toArray()).toEqual([0, 0, 0, 0])
      expect(scissorTest).toBe(true)
      expect(clip.toArray()).toEqual([0, 0, 0, 0])
      if (++draws === 2) throw new Error('lost context')
    },
  }
  try {
    const steps = warmViewport(renderer as unknown as THREE.WebGLRenderer, scene, camera, false)
    expect(steps.next().done).toBe(false)
    expect(viewport.toArray()).toEqual([2, 3, 640, 480])
    expect(clip.toArray()).toEqual([5, 6, 40, 50])
    expect(scissorTest).toBe(false)
    expect(renderer.autoClear).toBe(true)
    expect(scene.background).toBe(color)
    viewport.set(0, 0, 1024, 768)
    clip.set(0, 0, 90, 70)
    scissorTest = true
    expect(() => steps.next()).toThrow('lost context')
    expect(viewport.toArray()).toEqual([0, 0, 1024, 768])
    expect(clip.toArray()).toEqual([0, 0, 90, 70])
    expect(scissorTest).toBe(true)
    expect(renderer.autoClear).toBe(true)
    expect(scene.background).toBe(color)
    expect(scene.children).toEqual([line, points])
  } finally {
    line.material.dispose()
    points.material.dispose()
    line.geometry.dispose()
    points.geometry.dispose()
  }
})

it('links the early mirror without stale shadows and restores live lights even if compilation fails', () => {
  const owner = new ResourceTracker()
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const mesh = owner.trackObject(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()))
  mesh.frustumCulled = false
  scene.add(sun, mesh)
  const children = scene.children
  let target: THREE.WebGLRenderTarget | null = null
  const compile = vi.fn(() => {
    expect(sun.castShadow).toBe(false)
    expect(target).not.toBeNull()
    throw new Error('interrupted')
  })
  const renderer = {
    shadowMap: { enabled: true }, extensions: { has: () => true },
    info: { programs: [] }, properties: {}, compile,
    getRenderTarget: () => target, setRenderTarget: (next: typeof target) => { target = next },
  } as unknown as THREE.WebGLRenderer
  try {
    expect(() => finishBuild(warmViewport(renderer, scene, camera, false, { reflection: true, owner }))).toThrow('interrupted')
    expect(compile).toHaveBeenCalledOnce()
    expect(sun.castShadow).toBe(true)
    expect(scene.children).toBe(children)
    expect(target).toBeNull()
  } finally { owner.disposeAll() }
})

it.each([true, false])('keeps the PCF mirror light count and links a separate variant only for screen output (linear=%s)', linear => {
  const owner = new ResourceTracker()
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const mesh = owner.trackObject(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()))
  mesh.frustumCulled = false
  scene.add(sun, mesh)
  let target: THREE.WebGLRenderTarget | null = null
  const calls: boolean[] = []
  const renderer = {
    shadowMap: { enabled: true, type: THREE.PCFShadowMap }, extensions: { has: () => true },
    info: { programs: [] }, properties: {},
    getRenderTarget: () => target, setRenderTarget: (next: typeof target) => { target = next },
    compile() {
      expect(sun.castShadow).toBe(true)
      calls.push(!!target)
      return new Set()
    },
  } as unknown as THREE.WebGLRenderer
  try {
    finishBuild(warmViewport(renderer, scene, camera, linear, { reflection: true, owner, programsOnly: true }))
    expect(calls).toEqual(linear ? [true] : [true, false])
    expect(target).toBeNull()
    expect(scene.children).toEqual([sun, mesh])
  } finally { owner.disposeAll(); sun.dispose() }
})

it('queues plain foreground variants before a single fence, without moving their first-use work to the draw', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const owner = new ResourceTracker()
  const geometry = new THREE.PlaneGeometry()
  const meshes = Array.from({ length: 14 }, (_, i) => {
    const m = new THREE.MeshBasicMaterial()
    m.customProgramCacheKey = () => 'test/' + i
    const mesh = owner.trackObject(new THREE.Mesh(geometry, m))
    mesh.frustumCulled = false
    return mesh
  })
  scene.add(...meshes)
  const seen = new Set<THREE.Material>()
  const programs = new Map<THREE.Material, object>()
  const gl = {
    TIMEOUT_EXPIRED: 1, CONDITION_SATISFIED: 2,
    clientWaitSync: vi.fn().mockReturnValueOnce(1).mockReturnValue(2),
    flush: vi.fn(), fenceSync: vi.fn(() => ({})), deleteSync: vi.fn(),
  }
  const batches: number[] = []
  const render = vi.fn(() => expect(seen.size).toBe(meshes.length))
  const renderer = {
    shadowMap: { enabled: false, autoUpdate: true }, extensions: { has: () => false },
    getViewport: (v: THREE.Vector4) => v, setViewport() {}, getRenderTarget: () => null,
    info: { programs: [] }, getContext: () => gl,
    properties: { get: (m: THREE.Material) => ({ programs: new Map([['color', programs.get(m)]]) }) },
    compile(stage: THREE.Scene) {
      batches.push(stage.children.length)
      const materials = new Set<THREE.Material>()
      for (const mesh of stage.children) {
        const m = (mesh as THREE.Mesh<THREE.BufferGeometry, THREE.Material>).material
        programs.set(m, { program: {}, usedTimes: 1, getUniforms: () => { seen.add(m) } })
        materials.add(m)
      }
      return materials
    },
    render,
  } as unknown as THREE.WebGLRenderer
  const steps = warmViewport(renderer, scene, camera, false, { owner })
  try {
    let next = steps.next()
    while (!next.done && batches.length < 3) {
      // Check the time budget after each link batch, without a forced vsync.
      expect(next.value).toBeUndefined()
      next = steps.next()
    }
    expect(batches).toEqual([6, 6, 2])
    expect(gl.fenceSync).not.toHaveBeenCalled()
    expect(steps.next().value).toBe('frame')
    expect(gl.fenceSync).toHaveBeenCalledOnce()
    expect(seen.size).toBe(0)
    expect(render).not.toHaveBeenCalled()
    while (!next.done) next = steps.next()
    expect(render).toHaveBeenCalledTimes(14)
    expect(gl.deleteSync).toHaveBeenCalledOnce()
  } finally {
    steps.return()
    owner.disposeAll()
  }
})

it.each([true, false])('overlaps the first fence with projection and drains buffer uploads with the hidden draws (parallel=%s)', parallel => {
  const owner = new ResourceTracker()
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const mesh = owner.trackObject(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial()))
  scene.add(mesh)
  const order: string[] = []
  const gl = {
    TIMEOUT_EXPIRED: 1, CONDITION_SATISFIED: 2,
    clientWaitSync: vi.fn(() => 2), flush: vi.fn(), deleteSync: vi.fn(),
    fenceSync() { order.push('fence'); return {} },
  }
  const program = { usedTimes: 1, program: {}, isReady: () => true, getUniforms: () => order.push('uniforms') }
  const renderer = Object.assign(Object.create(THREE.WebGLRenderer.prototype) as THREE.WebGLRenderer, {
    shadowMap: { enabled: false, autoUpdate: true }, extensions: { has: () => parallel },
    getRenderTarget: () => null, setRenderTarget: vi.fn(),
    info: { programs: [program] }, getContext: () => gl,
    properties: { get: () => ({ programs: new Map([['color', program]]) }) },
    compile: () => { order.push('compile'); return new Set([mesh.material]) },
    render: () => order.push(mesh.material.visible ? 'draw' : 'buffer'),
  })
  function* projection() {
    order.push('projection')
    yield
    expect(gl.clientWaitSync).not.toHaveBeenCalled()
  }
  const steps = warmViewport(renderer, scene, camera, true, { spatial: true, owner, duringLink: projection() })
  try {
    for (let next = steps.next(); !next.done; next = steps.next()) expect(next.value).toBeUndefined()
    expect(order).toEqual(['compile', 'fence', 'projection', 'uniforms', 'buffer', 'draw', 'fence'])
    expect(gl.deleteSync).toHaveBeenCalledTimes(2)
    expect(mesh.material.visible).toBe(true)
    expect(scene.children).toEqual([mesh])
  } finally {
    steps.return()
    owner.disposeAll()
  }
})

it.each([true, false])('waits for new room shaders but skips frame waits for resident ones (parallel=%s)', parallel => {
  const owner = new ResourceTracker()
  const pending = new THREE.Group(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const meshes = Array.from({ length: 12 }, (_, i) => {
    const mesh = owner.trackObject(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial()))
    mesh.material.customProgramCacheKey = () => String(i)
    return mesh
  })
  pending.add(...meshes)
  const programs = meshes.map(() => ({ usedTimes: 1, program: {}, isReady: () => true, getUniforms: vi.fn() }))
  const renderer = {
    shadowMap: { enabled: false }, extensions: { has: () => parallel },
    getRenderTarget: () => null, setRenderTarget: vi.fn(),
    info: { programs }, getContext: () => ({ flush: vi.fn() }),
    properties: { get: (m: THREE.Material) => ({ programs: new Map([['base', programs[meshes.findIndex(x => x.material === m)]]]) }) },
    compile: () => new Set(scene.children.map(m => (m as THREE.Mesh).material)),
  } as unknown as THREE.WebGLRenderer
  const frames = () => [...warmViewport(renderer, scene, camera, true, { pending, linkPending: true, programsOnly: true })]
    .filter(step => step === 'frame').length
  try {
    expect(frames()).toBeGreaterThan(0)
    expect(frames()).toBe(0)
    expect(programs.every(p => p.getUniforms.mock.calls.length === 1)).toBe(true)
    expect(scene.children).toEqual([])
  } finally { owner.disposeAll() }
})

it.each(['small', 'nested', 'instances', 'attributes', 'late program', 'new image'])(
  'submits every hidden room draw, preserving upload backpressure for %s', mode => {
    const owner = new ResourceTracker(), pending = new THREE.Group()
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const map = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    map.needsUpdate = true
    const material = new THREE.MeshBasicMaterial({ map })
    const pair = [0, 1].map(() => {
      const geometry = new THREE.PlaneGeometry()
      if (mode === 'attributes') geometry.setAttribute('extra', new THREE.BufferAttribute(new Float32Array(262144), 1))
      const node = mode === 'instances' ? new THREE.InstancedMesh(geometry, material, 9000) : new THREE.Mesh(geometry, material)
      node.frustumCulled = false
      if (mode === 'nested') node.add(new THREE.Group())
      return node
    })
    owner.trackObject(pending.add(...pair))
    const program = { usedTimes: 1, program: {}, getUniforms: vi.fn() }
    const programs = [program]
    const gl = {
      TIMEOUT_EXPIRED: 1, CONDITION_SATISFIED: 2, clientWaitSync: () => 2,
      fenceSync: vi.fn(() => ({})), flush: vi.fn(), deleteSync: vi.fn(),
    }
    const drawn: THREE.Object3D[] = []
    const renderer = {
      shadowMap: { enabled: false, autoUpdate: true }, extensions: { has: () => false },
      getRenderTarget: () => null, setRenderTarget() {}, initTexture: vi.fn(),
      info: { programs }, getContext: () => gl,
      properties: { has: () => false, get: () => ({ programs: new Map([['base', program]]) }) },
      compile: () => new Set([material]),
      render(stage: THREE.Scene) {
        expect(program.getUniforms).toHaveBeenCalledOnce()
        drawn.push(...stage.children)
        if (mode === 'late program') programs.push({ ...program })
      },
    } as unknown as THREE.WebGLRenderer
    try {
      const run = () => finishBuild(warmViewport(renderer, scene, camera, true, { pending, linkPending: true, upload: true }))
      run()
      expect(drawn).toEqual(pair)
      expect(gl.fenceSync).toHaveBeenCalledTimes(mode === 'small' || mode === 'new image' ? 1 : 2)
      if (mode === 'small' || mode === 'new image') {
        if (mode === 'small') material.map = null
        gl.fenceSync.mockClear()
        drawn.length = 0
        run()
        expect(drawn).toEqual(pair)
        expect(gl.fenceSync).toHaveBeenCalledTimes(mode === 'small' ? 0 : 1)
      }
      expect(scene.children).toEqual([])
      expect(pending.children).toEqual(pair)
    } finally { owner.disposeAll() }
  })

it('fences room programs in bounded batches without an extra frame per compile call', () => {
  const owner = new ResourceTracker()
  const pending = new THREE.Group(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const programs = new Map<THREE.Material, { program: object; usedTimes: number; getUniforms: () => void }>()
  const seen: number[] = []
  const gl = {
    TIMEOUT_EXPIRED: 1, CONDITION_SATISFIED: 2, flush: vi.fn(), deleteSync: vi.fn(),
    clientWaitSync: vi.fn().mockReturnValueOnce(1).mockReturnValue(2), fenceSync: vi.fn(() => ({})),
  }
  for (let i = 0; i < 12; ++i) {
    const mesh = owner.trackObject(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial()))
    mesh.material.customProgramCacheKey = () => String(i)
    pending.add(mesh)
    programs.set(mesh.material, { program: {}, usedTimes: 1, getUniforms: () => seen.push(i) })
  }
  const compile = vi.fn(() => new Set(scene.children.map(node => (node as THREE.Mesh).material)))
  const renderer = {
    shadowMap: { enabled: false }, extensions: { has: () => false },
    getRenderTarget: () => null, setRenderTarget: vi.fn(),
    info: { programs: [...programs.values()] }, getContext: () => gl,
    properties: { get: (m: THREE.Material) => ({ programs: new Map([['base', programs.get(m)]]) }) }, compile,
  } as unknown as THREE.WebGLRenderer
  const steps = warmViewport(renderer, scene, camera, true, { pending, linkPending: true, programsOnly: true })
  try {
    let frames = 0
    for (const step of steps) if (step === 'frame') {
      expect(compile).toHaveBeenCalledTimes(3)
      expect(seen).toHaveLength(0)
      frames++
    }
    expect(frames).toBe(1)
    expect(seen).toHaveLength(12)
    expect(gl.fenceSync).toHaveBeenCalledTimes(2)
    expect(gl.deleteSync).toHaveBeenCalledTimes(2)
    expect(scene.children).toHaveLength(0)
  } finally { steps.return(); owner.disposeAll() }
})

it.each([true, false])('submits all replacement links and buffers before a single fence (parallel=%s)', parallel => {
  const owner = new ResourceTracker()
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const meshes = Array.from({ length: 14 }, (_, i) => {
    const mesh = owner.trackObject(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial()))
    mesh.material.customProgramCacheKey = () => String(i)
    return mesh
  })
  scene.add(...meshes)
  const order: string[] = []
  const gl = {
    TIMEOUT_EXPIRED: 1, CONDITION_SATISFIED: 2,
    clientWaitSync: () => 2, flush: vi.fn(), deleteSync: vi.fn(),
    fenceSync() { order.push('fence'); return {} },
  }
  const program = { usedTimes: 1, program: {}, isReady: () => true, getUniforms: () => order.push('uniforms') }
  const renderer = Object.assign(Object.create(THREE.WebGLRenderer.prototype) as THREE.WebGLRenderer, {
    shadowMap: { enabled: false, autoUpdate: true }, extensions: { has: () => parallel },
    getRenderTarget: () => null, setRenderTarget: vi.fn(),
    info: { programs: [program] }, getContext: () => gl,
    properties: { get: () => ({ programs: new Map([['color', program]]) }) },
    compile: () => { order.push('compile'); return new Set([meshes[0].material]) },
    render: () => order.push(meshes.some(m => m.material.visible) ? 'draw' : 'buffer'),
  })
  const steps = warmViewport(renderer, scene, camera, true, { spatial: true, owner, programsOnly: true,
    background: true, replacement: new THREE.Scene() })
  try {
    for (let next = steps.next(); !next.done; next = steps.next()) expect(next.value).toBeUndefined()
    expect(order).toEqual(['compile', 'compile', 'buffer', 'fence', 'uniforms'])
    expect(gl.deleteSync).toHaveBeenCalledOnce()
    expect(meshes.every(m => m.material.visible)).toBe(true)
    expect(scene.children).toEqual(meshes)
  } finally {
    steps.return()
    owner.disposeAll()
  }
})

it.each([[true, true], [true, false], [false, true], [false, false]])('links fogless depth (linear=%s, detached=%s)', (linear, detached) => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const fog = scene.fog = new THREE.Fog(0, 5, 30)
  const owner = new ResourceTracker(), sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const mesh = owner.trackObject(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()))
  mesh.castShadow = true
  const priority = detached ? [new THREE.Group().add(mesh)] : undefined
  scene.add(sun)
  if (!detached) scene.add(mesh)
  const original = [...scene.children]
  let target: THREE.WebGLRenderTarget | null = null
  let fail = true
  const compile = vi.fn((stage: THREE.Scene) => {
    expect(stage.children).toHaveLength(2)
    expect(stage.children[0]).toBe(sun)
    const sample = stage.children[1] as THREE.Mesh
    if (sample.material instanceof THREE.MeshDepthMaterial) {
      expect(stage.fog).toBeNull()
      expect(target).not.toBeNull()
      if (fail) throw Error('interrupted')
    } else {
      expect(sample).toBe(mesh)
      expect(stage.fog).toBe(fog)
      expect(!!target).toBe(linear)
    }
    return new Set()
  })
  const renderer = {
    shadowMap: { enabled: true, type: THREE.PCFShadowMap }, extensions: { has: () => true },
    info: { programs: [] }, properties: {}, compile,
    getRenderTarget: () => target, setRenderTarget: (next: typeof target) => { target = next },
  } as unknown as THREE.WebGLRenderer
  const link = () => warmViewport(renderer, scene, camera, linear, { owner, priority, programsOnly: true })
  try {
    expect(() => finishBuild(link())).toThrow('interrupted')
    expect(scene.fog).toBe(fog)
    expect(scene.children).toEqual(original)
    expect(target).toBeNull()
    fail = false
    for (const step of link()) {
      expect(step).toBeUndefined()
      expect(scene.fog).toBe(fog)
      expect(scene.children).toEqual(original)
      expect(target).toBeNull()
    }
    expect(compile).toHaveBeenCalledTimes(3)
  } finally { owner.disposeAll(); sun.dispose() }
})

it('links the visible depth variants of grouped instances and draws the caster once', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const tracker = new ResourceTracker(), sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const geometry = new THREE.BoxGeometry()
  const map = new THREE.DataTexture()
  const materials = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial({ map, alphaTest: .4 }),
    new THREE.MeshStandardMaterial({ visible: false, side: THREE.DoubleSide }),
    new THREE.MeshStandardMaterial({ side: THREE.BackSide })]
  geometry.groups.forEach((group, i) => { group.materialIndex = i % 3 })
  const wall = tracker.trackObject(new THREE.InstancedMesh(geometry, materials, 2))
  wall.setColorAt(0, new THREE.Color(1, 1, 1))
  wall.castShadow = true
  scene.add(sun, wall)
  const depths: THREE.MeshDepthMaterial[] = []
  let target: THREE.WebGLRenderTarget | null = null
  const render = vi.fn((s: THREE.Scene) => {
    expect(s.children).toEqual([sun, wall])
    expect(depths.map(m => m.map)).toEqual([null, map])
    expect(depths.map(m => m.alphaTest)).toEqual([0, .4])
  })
  const renderer = {
    shadowMap: { enabled: true, type: THREE.PCFShadowMap }, extensions: { has: () => false },
    getContext: () => ({ flush() {} }), getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t },
    compile(stage: THREE.Scene) {
      for (const sample of stage.children) {
        if (!(sample instanceof THREE.Mesh && sample.material instanceof THREE.MeshDepthMaterial)) continue
        expect(sample).toBeInstanceOf(THREE.InstancedMesh)
        expect((sample as THREE.InstancedMesh).instanceColor).not.toBeNull()
        depths.push(sample.material)
      }
    }, render,
  } as unknown as THREE.WebGLRenderer
  try {
    finishBuild(warmViewport(renderer, scene, camera, true, { spatial: true }))
    expect(render).toHaveBeenCalledOnce()
    expect(wall.material).toBe(materials)
    expect(scene.children).toEqual([sun, wall])
  } finally { tracker.disposeAll(); sun.dispose() }
})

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
    const array = renderer.initTexture.mock.calls[1][0] as THREE.DataArrayTexture
    const state = { __version: array.version, __webglTexture: {} }
    Object.assign(renderer, { properties: { has: (map: THREE.Texture) => map === array, get: () => state } })
    const pending = new THREE.Group()
    const preview = new THREE.MeshStandardMaterial({ normalMap: textures[1] })
    const binding = packBinding(preview, owner)!
    materials.push(preview)
    pending.add(new THREE.Mesh(geometry, preview))
    const submit = () => {
      renderer.initTexture.mockClear()
      finishBuild(warmViewport(renderer, scene, camera, true, { pending, upload: true }))
      return renderer.initTexture.mock.calls.map(([texture]) => texture)
    }
    expect(submit()).toEqual([])
    expect(binding.slots).toEqual(['normalMap'])
    array.needsUpdate = true
    expect(submit()).toEqual([array])
    state.__version = array.version
    const cutout = new THREE.MeshBasicMaterial({ alphaMap: textures[1], alphaTest: .5 })
    const curtain = new THREE.Mesh(geometry, cutout)
    pending.add(curtain)
    try { expect(submit()).toEqual([textures[1]]) }
    finally { pending.remove(curtain); cutout.dispose() }
    const other = new THREE.MeshStandardMaterial({ normalMap: textures[1] })
    const otherOwner = new THREE.DataTexture()
    try {
      packBinding(other, otherOwner)
      materials.push(other)
      pending.add(new THREE.Mesh(geometry, other))
      expect(submit()).toEqual([textures[1]])
      expect(waitingForPackLayers(other)).toBe(true)
    } finally { otherOwner.dispose() }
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
