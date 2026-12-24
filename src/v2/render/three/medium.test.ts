import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, filterWorldForAudience, MAX_SEALED_ENCLOSURES, parseWorldBlueprint,
  resolveVisuals, type EnclosureV2,
} from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { createFairytaleRiversidePack } from '@sceneweave/pack-fairytale-riverside'
import { createModernUrbanPack } from '@sceneweave/pack-modern-urban'
import { enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'
import { configureOptics, mediumOptics, opticalUniforms } from './medium-optics.js'
import { A4_LOOK_CALIBRATIONS } from './a4-contract.js'
import { resolveLighting } from './lighting-look.js'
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
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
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

function outdoorHarness() {
  const h = harness()
  const { frame, renderer, pass } = h
  renderer.shadowMap.enabled = true
  renderer.shadowMap.needsUpdate = false
  const depthTexture = new THREE.DepthTexture(64, 64)
  depthTexture.compareFunction = THREE.LessEqualCompare
  frame.sun.castShadow = true
  const target = frame.sun.shadow.map = new THREE.WebGLRenderTarget(64, 64, { depthTexture })
  frame.environment = { ...createBlankWorld().environment, sky: {}, timeOfDay: 'dusk', mood: 'warm' }
  frame.enclosures = []
  return { ...h, optics: pass['optical'], uniforms: pass['uniforms'], depthTexture,
    dispose() { target.dispose(); pass.dispose() } }
}

describe('calibrated outdoor transport', () => {
  it.each([
    ['canyon-city', createFantasyMedievalPack, [52.5, 197, .88], 113.19, [.11, .08], [.055, .05]],
    ['cliff-fortress', createFantasyMedievalPack, [43, 161, .88], 92.56, [.03, .05], [.015, .035]],
    ['sky-island', createFairytaleRiversidePack, [52, 234, .90], 128.44, [.18, .15], [.34, .30]],
    ['atlantis', createModernUrbanPack, [82, 215, .90], 137.86, [.18, .15], [.34, .30]],
  ] as const)('binds the published %s sky, horizon and shaft energy in both looks', (name, theme, horizon, pivot, mini, mono) => {
    const url = new URL('../../../../public/assets/home-scenes/projects/' + name + '.sceneweave2.zip', import.meta.url)
    const doc = parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
    const view = filterWorldForAudience(doc, 'player', doc.cameraViewpoints![0].floorId)
    const { frame, pass, render, dispose, optics: o, uniforms: u } = outdoorHarness()
    const y = (c: THREE.Color) => .2126 * c.r + .7152 * c.g + .0722 * c.b
    const material = pass['displayMaterial'], transport = pass['mediumMaterial']
    const versions = [material.version, transport.version]
    const lift = u.swShadowLift.value
    try {
      frame.environment = view.environment
      for (const look of ['miniature', 'monumental'] as const) {
        const { atmosphere: a, settings } = resolveLighting(view, theme(), view.environment, true, look)
        const small = look === 'miniature'
        frame.look = look
        frame.lookGrade = a.lookGrade
        frame.settings = settings
        frame.sun.position.copy(a.direction)
        frame.sun.color.copy(a.sunColor)
        frame.sun.intensity = a.sunIntensity
        frame.skyFill = a.hemiSky
        frame.waterLight = a.waterLight
        const original = frame.skyFill.clone()
        render()
        expect(frame.skyFill).toEqual(original)
        expect(o.swSkyFill.value).not.toBe(frame.skyFill)
        expect(o.swAerial.value.toArray().slice(2)).toEqual(small ? mini : mono)
        expect(o.swHorizon.value.toArray()).toEqual(horizon)
        expect(THREE.MathUtils.lerp(o.swHorizon.value.x, o.swHorizon.value.y, .42)).toBeCloseTo(pivot, 6)
        expect(material.uniforms.swShadowLift).toBe(u.swShadowLift)
        expect(u.swShadowLift.value).toBe(lift)
        if (small) versions[1] = transport.version // Initial staging selects the ocean and seal variants.
        expect([material.version, transport.version]).toEqual(versions)
        const scatter = u.sunScatter.value.r / a.sunColor.r
        if (name === 'canyon-city' || name === 'cliff-fortress') {
          expect(Math.abs(y(o.swSkyFill.value) - y(o.swAir.value))).toBeLessThan(1e-6)
          expect(o.swSkyFill.value.r / o.swSkyFill.value.b).toBeCloseTo(original.r / original.b, 8)
          if (name === 'canyon-city') {
            expect(o.swSkyFill.value.b).toBeCloseTo(small ? 1.072645 : 1.191889, 5)
            expect(scatter).toBeCloseTo(small ? .006345 : .015667, 6)
            expect(lift.toArray()).toEqual(small ? [.003, .0038, 0] : [.0045, .0075, 0])
          } else {
            expect(scatter).toBe(0)
            expect(lift.toArray()).toEqual(small ? [.003, 0, 0] : [.0055, 0, 0])
            expect(o.swForward.value.toArray()).toEqual(pass['sky'].swMoon.value.toArray().slice(0, 3))
            expect(o.swBeamColor.value).toEqual(pass['sky'].swMoonColor.value.clone().multiplyScalar(.28))
          }
        } else {
          expect(o.swSkyFill.value).toEqual(original)
          expect(scatter).toBeCloseTo(.00074 * (small ? 7 : 16) * a.sunIntensity, 10)
          expect(lift.toArray()).toEqual([small ? .003 : .0045, 0, 0])
          if (name === 'atlantis') {
            expect(o.swLight.value).toEqual(a.waterLight)
            expect(o.swSea.value.toArray()).toEqual([1000 / 132000, 1000 / 29600, 1, .85])
          }
        }
      }
    } finally { dispose() }
  })

  it('interpolates both axes continuously and resets shadow and fill state for interiors, disabled grading and legacy views', () => {
    const { frame, render, dispose, optics: o, uniforms: u } = outdoorHarness()
    const env = frame.environment!
    frame.look = 'monumental'
    frame.lookGrade = new THREE.Vector3(0, .985, 1.1)
    frame.skyFill = new THREE.Color().setScalar(.9)
    frame.color = new THREE.Color().setScalar(.45)
    frame.sun.position.set(.8, .6, 0)
    frame.sun.intensity = 4
    frame.settings.air.shafts = 16
    try {
      render()
      expect(o.swSkyFill.value.r).toBeCloseTo(.675, 8)
      expect(o.swAerial.value.z).toBeCloseTo(.1875, 8)
      expect(o.swAerial.value.w).toBeCloseTo(.17125, 8)
      expect(u.sunScatter.value.r).toBeCloseTo(.00074 * 16 * (4 + 4 / 3) / 2, 8)
      const lift = u.swShadowLift.value
      expect(lift.x).toBeCloseTo(.0045 * .75 + .0055 * .25, 8)
      expect(lift.y).toBeCloseTo(.0075 * .25, 8)
      expect(lift.z).toBeCloseTo(0, 8)
      frame.interior = true
      render()
      expect(lift.toArray()).toEqual([.0045, 0, 0])
      expect(u.swLookGrade.value.toArray()).toEqual([0, .985, 1])
      expect(frame.lookGrade.z).toBe(1.1)
      frame.interior = false
      env.visuals3D = { color: { enabled: false } }
      render()
      expect(lift.toArray()).toEqual([0, 0, 0])
      expect(u.swLookGrade.value.toArray()).toEqual([0, 1, 1])
      env.visuals3D = {}
      env.mood = 'bright'
      frame.skyFill.setScalar(0)
      frame.sun.position.set(1, .2, 0)
      render()
      expect(o.swSkyFill.value).toEqual(frame.color)
      expect(lift.y).toBe(0)
      frame.look = undefined
      render()
      expect(o.swAerial.value.toArray().slice(2)).toEqual([.18, .15])
      expect(o.swSkyFill.value).toEqual(frame.skyFill)
      expect(u.sunScatter.value.r).toBeCloseTo(.00074 * 16 * 4, 8)
      expect(lift.toArray()).toEqual([0, 0, 0])
    } finally { dispose() }
  })

  it('preserves authored shaft controls and requires a visible sun and a current comparison shadow', () => {
    const { frame, render, dispose, uniforms: u, depthTexture } = outdoorHarness()
    const env = frame.environment!
    frame.look = 'monumental'
    frame.sun.position.set(1, .2, 0)
    frame.sun.intensity = 4
    frame.sun.shadow.intensity = .75
    frame.settings.air.shafts = 16
    const scatter = () => { render(); return u.sunScatter.value.r }
    try {
      env.visuals3D = { air: { shafts: 16 } }
      expect(scatter()).toBeCloseTo(.00074 * 16 * 4 * .75, 8)
      env.visuals3D.air = { shafts: 0 }
      expect(scatter()).toBe(0)
      env.visuals3D.air = { enabled: false }
      expect(scatter()).toBe(0)
      env.visuals3D.air = {}
      env.sky = { sunVisible: false }
      expect(scatter()).toBe(0)
      env.sky = {}
      frame.sun.visible = false
      expect(scatter()).toBe(0)
      frame.sun.visible = true
      expect(scatter()).toBeCloseTo(.00074 * 16 * (4 / 3) * .75, 8)
      depthTexture.compareFunction = null
      expect(scatter()).toBe(0)
      depthTexture.compareFunction = THREE.GreaterEqualCompare
      frame.sun.shadow.matrix.elements[0] = NaN
      expect(scatter()).toBe(0)
      expect(u.sunDepth.value).toBeNull()
    } finally { dispose() }
  })
})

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
      expect(visits).toEqual(['spatial-display', 'spatial-optical-transport', 'ocean-bubbles', 'dual-scale-ao', 'warm-highlight-reduction'])
      expect(renderer.getRenderTarget()).toBeNull()
      expect(scene.fog).toBe(fog)
      expect(sun.parent).toBe(scene)
      visits.length = 0
      pass.stageMedium(scene, createBlankWorld().environment)
      await pass.prepareMedium(renderer, scene)
      expect(visits).not.toContain('ocean-bubbles')
    } finally { pass.dispose() }
  })

  it('submits all real target formats synchronously on drivers without parallel compilation', async () => {
    const { pass, renderer, scene, frame } = harness()
    const flush = vi.fn()
    const jobs: string[] = []
    const previous = new THREE.WebGLRenderTarget(3, 3)
    renderer.setRenderTarget(previous)
    renderer.extensions.has = name => name === 'EXT_color_buffer_float'
    const gl = renderer.getContext()
    gl.flush = flush
    renderer.getContext = () => gl
    renderer.compile = probe => {
      const material = (probe.children[0] as THREE.Mesh).material as THREE.Material
      jobs.push(material.name + '/' + (renderer.getRenderTarget()?.texture.internalFormat ?? 'screen'))
      return new Set([material])
    }
    try {
      pass.stageMedium(scene, frame.environment)
      const ready = pass.prepareMedium(renderer, scene)
      expect(jobs).toEqual(['spatial-display/screen', 'spatial-optical-transport/RGBA16F', 'ocean-bubbles/RGBA16F',
        'dual-scale-ao/RGBA8', 'warm-highlight-reduction/RGBA16F'])
      expect(renderer.getRenderTarget()).toBe(previous)
      await ready
      jobs.length = 0
      await pass.prepare(renderer)
      expect(jobs).toEqual(['scene-visuals/screen', 'bake-static-occlusion-and-focus/RGBA16F',
        'dual-scale-ao/RGBA8', 'warm-highlight-reduction/RGBA16F'])
      expect(renderer.getRenderTarget()).toBe(previous)
      expect(flush).toHaveBeenCalledTimes(2)
    } finally { pass.dispose(); previous.dispose() }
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

  it('captures signed indirect energy only for the opaque draw and reduces bloom from the completed HDR overlay', () => {
    const { renderer, pass, frame, scene, stone, draw, draws, buffers, render } = harness()
    frame.look = 'monumental'
    frame.light = { warmTint: '#ffc077', halo: .55 }
    frame.windowGlow = .7
    frame.grade = { coolAmbient: '#aaccff', warmSun: '#ffddaa', ambientOcclusion: .42 }
    const stages: number[] = []
    const original = draw.getMockImplementation()!
    draw.mockImplementation(world => {
      original(world)
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof stone.onBeforeCompile>[0]
      stone.onBeforeCompile(shader, renderer)
      stages.push(shader.uniforms.swIndirectCapture.value)
    })
    const material = (i: number) => (draw.mock.calls[i][0].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
    try {
      render()
      expect(draws).toEqual(['opaque', 'dual-scale-ao', 'spatial-optical-transport', 'transparent', 'warm-highlight-reduction', 'spatial-display'])
      expect(stages).toEqual([1, 0, 0, 0, 0, 0])
      expect(draw.mock.calls[3][0]).toBe(scene)
      expect(buffers[1]?.texture.internalFormat).toBe('RGBA8')
      expect(buffers[2]).toBe(buffers[3])
      expect(material(2).uniforms.swObscurance.value).toBe(buffers[1]!.texture)
      expect(material(2).uniforms.swAoWeights.value.toArray()).toEqual([.43, .34, .58])
      expect(material(2).fragmentShader).toContain('max(color.a, path.coverage)')
      expect(material(2).fragmentShader).toContain('.32 * exp(-1.08 * d*d)')
      expect(material(4).uniforms.lit.value).toBe(buffers[3]!.texture)
      expect(material(4).uniforms.spatial.value).toBe(true)
      expect(material(4).fragmentShader).toContain('smoothstep(.025, .18, radiance.r - radiance.b)')
      expect(material(4).fragmentShader).toContain('clamp(pixel.a, 0.0, 1.0)')
      expect(material(5).uniforms.warmHighlights.value).toBe(buffers[4]!.texture)
      const display = material(5).fragmentShader
      const order = ['+= warmScatter()', '#include <tonemapping_fragment>', '= gradeColor(', '#include <colorspace_fragment>']
        .map(text => display.indexOf(text))
      expect(order[0]).toBeGreaterThan(0)
      expect(order.every((offset, i) => !i || offset > order[i - 1])).toBe(true)
      expect(pass.targetBytes).toBe(800 * 400 * 24 + 400 * 200 * 4 + Math.ceil(200 * 100 * 8 * 4 / 3))
      for (const fast of [false, true]) {
        frame.fast = fast
        frame.allowNeighbourSamples = fast
        frame.settings.focus.blur = 70
        frame.settings.color.glow = 40
        frame.portals = { swPortalCount: 1, swPortalData: new Float32Array(96), swPortalGain: .29, swPortalGrazing: .06 }
        render()
        expect(draws.slice(-4)).toEqual(['opaque', 'spatial-optical-transport', 'transparent', 'spatial-display'])
        expect(stages.slice(-4)).toEqual([0, 0, 0, 0])
        const u = material(2).uniforms
        expect([pass.aoSamples, u.lens.value.z, u.glow.value, u.warmBloom.value, u.swReflectScene.value]).toEqual([0, 0, 0, 0, false])
        expect([u.swPortalCount.value, u.swPortalSteps.value]).toEqual([1, 4])
        expect(u.swObscurance.value).toBeNull()
        expect(u.warmHighlights.value).toBeNull()
      }
    } finally { pass.dispose() }
  })

  it.each([THREE.AdditiveBlending, THREE.CustomBlending])('resolves before blend mode %i even without the transparent flag', blending => {
    const { pass, pane, frame, draws, render } = harness()
    frame.grade = { coolAmbient: '#aaccff', warmSun: '#ffddaa', ambientOcclusion: .42 }
    pane.transparent = false
    pane.blending = blending
    try {
      render()
      expect(draws).toEqual(['opaque', 'dual-scale-ao', 'spatial-optical-transport', 'transparent', 'spatial-display'])
      expect(pane.transparent).toBe(false)
      expect(pane.visible).toBe(true)
      expect(pane.depthWrite).toBe(true)
    } finally { pass.dispose() }
  })

  it('never runs signed AO or HDR reduction on RGBA8, even when the pack requests both', () => {
    const { pass, frame, stone, draws, render } = harness(false)
    const before = stone.onBeforeCompile
    frame.grade = { coolAmbient: '#aaccff', warmSun: '#ffddaa', ambientOcclusion: .42 }
    frame.light = { warmTint: '#ffc077', halo: .55 }
    frame.windowGlow = 1
    try {
      render()
      expect(draws).toEqual(['opaque', 'spatial-optical-transport', 'transparent', 'spatial-display'])
      expect(stone.onBeforeCompile).toBe(before)
      expect(pass.aoSamples).toBe(0)
      expect(pass.targetBytes).toBe(800 * 400 * 16)
    } finally { pass.dispose() }
  })

  it('binds world heights once, honors the authored aerial ranges and requires a current comparison shadow', () => {
    const { pass, frame, renderer, draw, render } = harness()
    frame.environment!.sky = { horizonMist: { nearMm: 43000, farMm: 161000, color: '#8899aa', opacity: .88 } }
    frame.settings.air.shafts = 16
    frame.bounds.set(new THREE.Vector3(-40, 8, -30), new THREE.Vector3(40, 58, 30))
    frame.focusDistance = 50
    frame.datum = 12
    frame.waterLight = new THREE.Color(.2, .4, .6)
    const sun = frame.sun
    renderer.shadowMap.enabled = true
    renderer.shadowMap.needsUpdate = false
    sun.castShadow = true
    const depthTexture = new THREE.DepthTexture(64, 64)
    sun.shadow.map = new THREE.WebGLRenderTarget(64, 64, { depthTexture })
    try {
      render()
      const u = (draw.mock.calls[1][0].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms
      expect(u.sunScatter.value.r).toBe(0)
      depthTexture.compareFunction = THREE.LessEqualCompare
      for (const style of ['monumental', 'miniature'] as const) {
        frame.look = style
        frame.quality = style === 'monumental' ? 'high' : 'balanced'
        render()
        const { midWeight, verticalVariation } = A4_LOOK_CALIBRATIONS[style].aerial
        expect(u.swAerial.value.toArray()).toEqual([8, 50, midWeight, verticalVariation])
        expect(u.swHorizon.value.toArray()).toEqual([43, 161, .88])
        expect(u.swLight.value).toEqual(frame.waterLight)
        expect(u.shaftBounds.value.toArray()).toEqual([-6, 52, .65 * Math.hypot(80, 50, 60) + 10])
        expect(u.shaftSteps.value).toBe(frame.quality === 'high' ? 12 : 7)
        expect(u.sunDepth.value).toBe(depthTexture)
        expect(u.sunScatter.value.r).toBeGreaterThan(0)
      }
      sun.shadow.needsUpdate = true
      render()
      expect(u.sunScatter.value.r).toBe(0)
      expect(u.sunDepth.value).toBeNull()
      sun.shadow.needsUpdate = false
      renderer.shadowMap.needsUpdate = true
      render()
      expect(u.sunDepth.value).toBeNull()
      expect(u.sunScatter.value.r).toBe(0)
      expect(mediumOptics).toContain('swRampIntegral(high) - swRampIntegral(low)')
      expect(mediumOptics).toContain('mix(swHorizon.x, swHorizon.y, .42)')
      expect(mediumOptics).toContain('(to - from) / max(1.0 - from.x - from.y, .00001)')
      expect(mediumOptics).toContain('pow(max(dot(ray, swForward), 0.0), 8.0)')
    } finally { sun.shadow.map.dispose(); pass.dispose() }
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
