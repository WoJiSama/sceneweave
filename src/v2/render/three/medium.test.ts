import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, MAX_SEALED_ENCLOSURES, resolveVisuals, type EnclosureV2,
} from '@sceneweave/core'
import { enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'
import { configureOptics, opticalUniforms } from './medium-optics.js'
import { mediumSky } from './medium-sky.js'
import { requiresMediumPass, SceneVisualPass } from './volumetric-fog.js'

const hall: EnclosureV2 = {
  id: 'hall', floorId: 'ground', visibility: 'public', sealMedium: true, rotationDeg: 90,
  baseElevationMm: -1200, centerMm: { x: 6000, y: 4200 }, frame: 'minimal',
  shape: { kind: 'glass-pavilion', widthMm: 6000, depthMm: 4000, heightMm: 3000 },
}

function harness(hdr = true) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 2, .04, 1000)
  const fog = scene.fog = new THREE.Fog('#88776a', 12, 52)
  const background = scene.background = new THREE.Color('#88776a')
  const stone = new THREE.MeshStandardMaterial(), pane = new THREE.MeshStandardMaterial({ transparent: true })
  const previous = pane.onBeforeCompile
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), [stone, pane])
  scene.add(surface)
  const draws: string[] = []
  const buffers: (THREE.WebGLRenderTarget | null)[] = []
  let target: THREE.WebGLRenderTarget | null = null
  const draw = vi.fn((s: THREE.Scene) => {
    buffers.push(target)
    if (s === scene) draws.push(stone.visible ? pane.visible ? 'legacy' : 'opaque' : 'transparent')
    else {
      const { material } = s.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
      if (material.name === 'spatial-optical-transport') {
        // ANGLE/D3D11 emulates dynamic vec4 component access in a loop.
        expect(material.fragmentShader).not.toMatch(/swCloudStrength\s*\[/)
        expect(material.depthFunc).toBe(THREE.AlwaysDepth)
        expect(material.depthWrite).toBe(true)
        expect(material.toneMapped).toBe(false)
        expect(material.uniforms.sceneDepth.value).toBeInstanceOf(THREE.DepthTexture)
        expect(material.uniforms.swCount.value).toBe(frame.enclosures?.filter(item => item.sealMedium).length ?? 0)
      }
      draws.push(material.name)
    }
  })
  const renderer = {
    extensions: { has: () => hdr },
    getContext: () => ({ getInternalformatParameter: () => Int32Array.of(4) }),
    domElement: { width: 800, height: 400 }, autoClear: true,
    shadowMap: { autoUpdate: true, needsUpdate: true, enabled: false },
    getRenderTarget: () => target,
    setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => { target = rt },
    info: { render: { calls: 1, triangles: 1 } }, render: draw,
  } as unknown as THREE.WebGLRenderer
  const pass = new SceneVisualPass(renderer)
  const env = createBlankWorld().environment
  const bind = vi.fn()
  const frame: Parameters<SceneVisualPass['render']>[2] = {
    quality: 'high', bounds: new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(15, 6, 10)), datum: 0,
    color: fog.color, density: 1, elapsed: 2, focusDistance: 5, sun: new THREE.DirectionalLight(),
    settings: resolveVisuals(env), allowNeighbourSamples: true, bindOpaqueCapture: bind,
    stationary: { key: 'stationary', scene, fixed: [surface], moving: [], drawMoving: () => {} },
    worldScene: scene, environment: { ...env, globalWaterLevelMm: 0 }, enclosures: [hall],
  }
  const render = () => pass.render(renderer, camera, frame, () => renderer.render(scene, camera))
  return { pass, renderer, scene, pane, previous, stone, fog, background, frame, draw, draws, buffers, bind, render }
}

describe('external medium, sealed glass and display composition', () => {
  it('retreats cloud samples at opaque depth and keeps the original sky ramp', () => {
    expect(mediumSky).toContain('bool sky = textureLod(sceneDepth, fogUV, 0.0).r >= 1.0;')
    expect(mediumSky).toContain('float weight = swLowCloudWeight(t, stop, sky);')
    expect(mediumSky).toContain('integrated += pocket * layer * weight;')
    const weight = mediumSky.match(/float swLowCloudWeight[^\{]+\{([^}]+)\}/)![1]
    expect(weight).toContain('if (sky) return smoothstep(.75, 6.0, t);')
    const solidRamp = /return smoothstep\(([.\d]+), ([.\d]+), t\) \* smoothstep\(([.\d]+), ([.\d]+), stop - t\);/.exec(weight)!
    const [nearFrom, nearTo, solidFrom, solidTo] = solidRamp.slice(1).map(Number)
    const { smoothstep } = THREE.MathUtils
    const solid = (t: number, stop: number) => smoothstep(t, nearFrom, nearTo) * smoothstep(stop - t, solidFrom, solidTo)
    expect(solid(20, 21.5)).toBe(0)
    expect(solid(20, 25)).toBeGreaterThan(0)
    expect(solid(20, 25)).toBeLessThan(1)
    expect(solid(20, 29)).toBe(1)
    expect(solid(2, 30)).toBeLessThan(smoothstep(2, .75, 6))
    // A far-plane termination that happens to be this close still weighs
    // the sky sample at its full original density.
    expect(smoothstep(20, .75, 6)).toBe(1)
  })

  it('prepares the same transport for glass, rain and the main image across topology edits', () => {
    const { renderer, pass, frame, scene, draw, render, pane } = harness()
    const sample = (noSeals: boolean, noOcean: boolean) => {
      render()
      const mesh = draw.mock.calls.at(-3)![0].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
      const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} } as Parameters<typeof pane.onBeforeCompile>[0]
      pane.onBeforeCompile(shader, renderer)
      expect(!!mesh.material.defines.SW_NO_SEALS).toBe(noSeals)
      expect(!!mesh.material.defines.SW_NO_OCEAN).toBe(noOcean)
      expect(shader.fragmentShader.includes('#define SW_NO_SEALS')).toBe(noSeals)
      expect(shader.fragmentShader.includes('#define SW_NO_OCEAN')).toBe(noOcean)
      expect(shader.fragmentShader.match(/void swSurface\(/g)).toHaveLength(1)
      return pane.customProgramCacheKey()
    }
    try {
      pass.stageMedium(scene, frame.environment, frame.enclosures)
      const initial = sample(false, false)
      const previousHook = pane.onBeforeCompile
      frame.environment = { ...frame.environment!, globalWaterLevelMm: 2500, sky: { stars: 1 } }
      frame.enclosures = [{ ...hall, rotationDeg: 100 }]
      expect(sample(false, false)).toBe(initial)
      expect(pane.onBeforeCompile).toBe(previousHook)
      frame.enclosures = [{ ...hall, sealMedium: false }]
      const ocean = sample(true, false)
      frame.environment = { ...frame.environment, globalWaterLevelMm: undefined }
      const sky = sample(true, true)
      frame.enclosures = [hall]
      const dry = sample(false, true)
      expect(new Set([initial, ocean, sky, dry]).size).toBe(4)
      frame.environment = { ...frame.environment, globalWaterLevelMm: 0 }
      expect(sample(false, false)).toBe(initial)
    } finally { pass.dispose() }
  })

  it('keeps the night water response while disabling screen reflections for restricted or cheaper views', () => {
    const { pass, frame, draw, render } = harness()
    const sample = () => {
      render()
      const mesh = draw.mock.calls.at(-3)![0].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
      expect(mesh.material.name).toBe('spatial-optical-transport')
      const { swReflectScene, swNight } = mesh.material.uniforms
      return [swReflectScene.value, swNight.value]
    }
    try {
      frame.environment = { ...frame.environment!, timeOfDay: 'night' }
      expect(sample()).toEqual([true, 1])
      frame.allowNeighbourSamples = false
      expect(sample()).toEqual([false, 1])
      frame.allowNeighbourSamples = true
      frame.fast = true
      expect(sample()).toEqual([false, 1])
      frame.fast = false
      frame.budgetScale = .5
      expect(sample()).toEqual([false, 1])
      frame.budgetScale = 1
      frame.environment = { ...frame.environment, timeOfDay: 'noon', mood: 'grim' }
      expect(sample()).toEqual([true, .8])
      frame.environment = { ...frame.environment, mood: 'bright', globalWaterLevelMm: undefined }
      expect(sample()).toEqual([false, 0])
    } finally { pass.dispose() }
  })

  it('keeps each refracted shaft anchored to the water plane across a camera move or a glass crossing', () => {
    const u = opticalUniforms(), camera = new THREE.PerspectiveCamera()
    const sun = new THREE.DirectionalLight(), water = { ...createBlankWorld().environment, globalWaterLevelMm: 34000 }
    const project = (items: EnclosureV2[]) => {
      camera.updateMatrixWorld()
      configureOptics(u, water, items, camera, 800, 600, sun, 0, new THREE.Color(), null)
      return u.swBeam.value.clone()
    }
    sun.position.set(3, 4, -5)
    camera.position.set(6, 0, 4.2)
    const beam = project([hall])
    const slope = Math.hypot(beam.x, beam.y)
    expect(slope / Math.hypot(1, slope)).toBeCloseTo(Math.sqrt(34 / 50) / 1.333)
    expect(beam.z).toBeCloseTo(6 + 34 * beam.x)
    expect(beam.w).toBeCloseTo(4.2 + 34 * beam.y)
    camera.position.addScaledVector(new THREE.Vector3(beam.x, 1, beam.y), 24)
    expect(beam.sub(project([])).length()).toBeLessThan(1e-10)
    sun.position.set(0, 10, 0)
    expect(project([]).toArray()).toEqual([0, 0, camera.position.x, camera.position.z])
  })

  it('warms ocean particles with the real shadow lights and linear, fog-free target', async () => {
    const { pass, renderer, scene, fog, frame } = harness()
    const sun = new THREE.DirectionalLight(), hidden = new THREE.PointLight()
    sun.castShadow = true
    hidden.visible = false
    scene.add(sun, hidden)
    const visits: string[] = []
    renderer.compileAsync = async probe => {
      const material = (probe.children[0] as THREE.Mesh).material as THREE.ShaderMaterial
      visits.push(material.name)
      if (material.name === 'ocean-bubbles') {
        expect(renderer.getRenderTarget()).not.toBeNull()
        expect((probe as THREE.Scene).fog).toBeNull()
        expect(probe.children).toContain(sun)
        expect(probe.children).not.toContain(hidden)
        expect(sun.parent).toBe(scene)
      }
      return probe
    }
    try {
      pass.stageMedium(scene, frame.environment)
      await pass.prepareMedium(renderer, scene)
      expect(visits).toEqual(['spatial-display', 'spatial-optical-transport', 'ocean-bubbles'])
      expect(renderer.getRenderTarget()).toBeNull()
      expect(scene.fog).toBe(fog)
      expect(sun.parent).toBe(scene)
      visits.length = 0
      pass.stageMedium(scene, createBlankWorld().environment)
      await pass.prepareMedium(renderer, scene)
      expect(visits).not.toContain('ocean-bubbles')
    } finally { pass.dispose() }
  })

  it('uses only audience-visible seals in both the pass decision and the field', () => {
    const world = createBlankWorld()
    const plain = { ...hall, id: 'plain', sealMedium: false }
    world.enclosures = [{ ...hall, visibility: 'gm' }, plain]
    const player = filterSceneForAudience(world, 'player')
    const gm = filterSceneForAudience(world, 'gm')
    expect(requiresMediumPass(player.environment, player.enclosures)).toBe(false)
    expect(requiresMediumPass(gm.environment, gm.enclosures)).toBe(true)
    expect(requiresMediumPass({ ...player.environment, globalWaterLevelMm: 0 })).toBe(true)
    expect(requiresMediumPass({ ...player.environment, sky: { stars: 1 } })).toBe(true)
    const field = enclosureUniforms()
    setEnclosureUniforms(field, gm.enclosures, 0)
    expect(field.swCount.value).toBe(1)
    expect(field.swCenter.value[0].toArray()).toEqual([6, -1.2, 4.2, 0])
    expect(field.swBasis.value[0].y).toBeCloseTo(1)
    expect(field.swOcean.value.toArray()).toEqual([1, 0])
    setEnclosureUniforms(field, player.enclosures)
    expect(field.swCount.value).toBe(0)
    expect(field.swOcean.value.x).toBe(0)
    for (const slot of [field.swCenter, field.swScale, field.swBasis, field.swTint]) {
      expect(slot.value[0].toArray()).toEqual([0, 0, 0, 0])
    }
    const limit = Array.from({ length: MAX_SEALED_ENCLOSURES }, (_, i) => ({ ...hall, id: 'seal-' + i }))
    expect(setEnclosureUniforms(field, [...limit, plain]).swCount.value).toBe(limit.length)
    expect(() => setEnclosureUniforms(field, [...limit, hall])).toThrow(RangeError)
  })

  it.each([true, false])('composes in ray order with single-sample depth and no cache, HDR=%s', hdr => {
    const { pass, frame, draws, buffers, bind, render } = harness(hdr)
    try {
      for (let i = 0; i < 10; i++) render()
      expect(draws.slice(-4)).toEqual(['opaque', 'spatial-optical-transport', 'transparent', 'spatial-display'])
      const [base, composition, overlay, screen] = buffers.slice(-4)
      expect(base).not.toBe(composition)
      expect(composition).toBe(overlay)
      expect(screen).toBeNull()
      expect([base?.samples, composition?.samples]).toEqual([0, 0])
      expect(base?.texture.type).toBe(hdr ? THREE.HalfFloatType : THREE.UnsignedByteType)
      expect(bind.mock.calls.at(-2)?.[0]).toBe(base)
      expect(bind.mock.calls.at(-1)).toEqual([])
      expect(pass.targetBytes).toBe(800 * 400 * (hdr ? 24 : 16))
      expect([pass.cache.reuses, pass.cache.captures]).toEqual([0, 0])
      const count = pass.bubbleCount
      frame.budgetScale = .5
      render()
      expect(pass.bubbleCount).toBeGreaterThan(0)
      expect(pass.bubbleCount).toBeLessThan(count)
      frame.environment = createBlankWorld().environment
      render()
      expect(pass.bubbleCount).toBe(0)
      expect(pass.mediumActive).toBe(true)
    } finally { pass.dispose() }
    expect(pass.targetBytes).toBe(0)
  })

  it('wraps an actual standard glass shader only once and restores the original hook for older maps', () => {
    const { pass, renderer, scene, pane, previous, frame, draws, buffers, render } = harness()
    try {
      pass.stageMedium(scene, frame.environment)
      const staged = pane.onBeforeCompile
      const shader = {
        fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {},
      } as Parameters<typeof pane.onBeforeCompile>[0]
      pane.onBeforeCompile(shader, renderer)
      expect(shader.fragmentShader).toContain('SwPath path = swTransport')
      expect(shader.uniforms.swProject.value).toBe(false)
      render()
      expect(pane.onBeforeCompile).toBe(staged)
      frame.environment = createBlankWorld().environment
      frame.enclosures = []
      render()
      expect(pass.mediumActive).toBe(false)
      expect(pane.onBeforeCompile).toBe(previous)
      expect(draws.slice(-2)).toEqual(['legacy', 'scene-visuals'])
      expect(buffers.at(-2)?.samples).toBe(4)
      pass.stageMedium(scene)
      render()
      expect(pane.onBeforeCompile).toBe(previous)
    } finally { pass.dispose() }
  })

  it('does not inject optical functions twice when batches copy hooks through a second shader decorator', () => {
    const oldView = harness(), newView = harness()
    const { pane, scene, renderer, pass } = newView
    oldView.pass.stageMedium(oldView.scene)
    const copied = oldView.pane.onBeforeCompile
    pane.customProgramCacheKey = oldView.pane.customProgramCacheKey
    pane.onBeforeCompile = (shader, renderer) => {
      copied.call(pane, shader, renderer)
      shader.uniforms.additionalLight = { value: 19 }
    }
    const compile = () => {
      const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} } as Parameters<typeof copied>[0]
      pane.onBeforeCompile(shader, renderer)
      return shader
    }
    try {
      pass.stageMedium(scene, newView.frame.environment)
      expect(pane.customProgramCacheKey()).toBe(oldView.pane.customProgramCacheKey())
      const shader = compile()
      expect(shader.fragmentShader.match(/struct SwPath/g)).toHaveLength(1)
      expect(shader.fragmentShader.match(/void swSurface\(/g)).toHaveLength(1)
      expect(shader.uniforms.additionalLight.value).toBe(19)
      expect(shader.uniforms.swOcean.value.x).toBe(1)
      oldView.pass.dispose()
      expect(compile().fragmentShader.match(/struct SwPath/g)).toHaveLength(1)
    } finally { pass.dispose() }
    expect(compile().fragmentShader).not.toContain('SwPath')
  })

  it('restores depth, fog, shadow updates, material visibility and the captured texture on failure', () => {
    const { pass, draw, render, scene, pane, stone, renderer, fog, background, bind } = harness()
    try {
      draw.mockImplementation(world => {
        if (world !== scene || stone.visible) return
        expect(pane.visible).toBe(true)
        expect(pane.depthWrite).toBe(false)
        expect(scene.fog).toBeNull()
        expect(renderer.autoClear).toBe(false)
        throw new Error('transparent failure')
      })
      expect(render).toThrow('transparent failure')
      expect(scene.fog).toBe(fog)
      expect(scene.background).toBe(background)
      expect(scene.children).toHaveLength(1)
      expect([pane.visible, pane.depthWrite, stone.visible]).toEqual([true, true, true])
      expect(renderer.getRenderTarget()).toBeNull()
      expect(renderer.autoClear).toBe(true)
      expect(renderer.shadowMap).toMatchObject({ autoUpdate: true, needsUpdate: true })
      expect(bind.mock.calls.at(-1)).toEqual([])
    } finally { pass.dispose() }
  })
})
