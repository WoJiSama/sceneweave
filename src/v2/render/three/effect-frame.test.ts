import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, resolveVisuals } from '@sceneweave/core'
import { effectPermissions, InteractiveQuality } from './effect-frame.js'
import { StaticFrameCache, type StaticFramePlan } from './static-frame.js'
import { SceneVisualPass } from './volumetric-fog.js'

function harness() {
  const camera = new THREE.PerspectiveCamera(45, 2, .04, 100)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#88776a')
  const geometry = new THREE.PlaneGeometry(1, 1)
  const map = new THREE.Texture()
  const fixed = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map }))
  const water = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial())
  const flag = new THREE.Group()
  flag.userData.windPennant = true
  const live = new THREE.Group()
  const root = new THREE.Group().add(fixed, water, flag)
  const hidden = new THREE.Mesh(geometry)
  hidden.visible = false
  scene.add(root, live, hidden, new THREE.DirectionalLight())
  let target: THREE.WebGLRenderTarget | null = null
  const draws: string[] = []
  const mock = {
    extensions: { has: () => true },
    getContext: () => ({ getInternalformatParameter: () => Int32Array.of(4) }),
    domElement: { width: 1001, height: 500 },
    autoClear: true, shadowMap: { autoUpdate: true, enabled: false },
    getRenderTarget: () => target,
    setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => { target = rt },
    info: { render: { calls: 1, triangles: 1 } },
    render: (world: THREE.Scene) => {
      if (world === scene) {
        draws.push([fixed, water, flag, live, hidden].map(child => Number(child.visible)).join(''))
      } else {
        const material = (world.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
        draws.push(material.name)
      }
    },
  }
  const renderer = mock as unknown as THREE.WebGLRenderer
  const plan: StaticFramePlan = {
    key: 'gm/floor/1', scene, fixed: [root], moving: [water], drawMoving: () => renderer.render(scene, camera),
  }
  return { renderer, scene, camera, plan, fixed, water, live, flag, hidden, geometry, map, draws }
}

describe('per-frame effect permissions', () => {
  it('keeps local effects on an unmasked floor and disallows sampling across player masks or while moving', () => {
    expect(effectPermissions('player', false, false, false, false)).toEqual({ allowNeighbourSamples: true, allowReflection: true })
    expect(effectPermissions('gm', false, true, false, false)).toEqual({ allowNeighbourSamples: true, allowReflection: false })
    const scenarios: Parameters<typeof effectPermissions>[] = [
      ['player', true, false, false, false], ['player', true, true, false, false],
      ['gm', false, false, true, false], ['gm', false, false, false, true],
    ]
    for (const args of scenarios) {
      expect(effectPermissions(...args)).toEqual({ allowNeighbourSamples: false, allowReflection: false })
    }
  })

  it('never raises DPR during fast gestures and recovers on cancellation and after a lost pointer', () => {
    const quality = new InteractiveQuality()
    expect(quality.fast(0)).toBe(false)
    expect(quality.ratio('high', 3, false)).toBe(2)
    expect(quality.ratio('balanced', 2, false)).toBe(1)
    expect(quality.ratio('balanced', .5, true)).toBeLessThan(.5)
    quality.motion(3)
    quality.motion(3.1)
    expect(quality.fast(3.16)).toBe(true)
    expect(quality.fast(3.25)).toBe(false)
    quality.motion(4)
    quality.finish()
    expect(quality.fast(4)).toBe(false)
  })
})

describe('linear colour and depth cache', () => {
  it('captures newly exposed pixels immediately when a stationary pane grows', () => {
    const { geometry, renderer, camera, plan } = harness()
    const cache = new StaticFrameCache(geometry)
    const pane = { ...plan, rebakeOnWidthChange: true }
    try {
      for (let i = 0; i < 6; i++) expect(cache.step(pane, 20, 10)).toBe('live')
      for (const width of [20, 28]) {
        expect(cache.step(pane, width, 10)).toBe('bake')
        expect(cache.ready).toBe(false)
        cache.drawStatic(pane, renderer, camera)
        cache.bake(renderer, width, 10, () => {})
        expect(cache.step(pane, width, 10)).toBe('reuse')
      }
      expect(cache.captures).toBe(2)
      expect(cache.step(pane, 30, 15)).toBe('live')
    } finally { cache.dispose() }
  })

  it('bakes the fixed tree once and composites only live layers until a map, dimension, texture or audience changes', () => {
    const { geometry, renderer, scene, camera, plan, draws, map, hidden } = harness()
    const cache = new StaticFrameCache(geometry)
    const output = new THREE.WebGLRenderTarget(20, 10)
    const begin = () => {
      for (let i = 0; i < 6; i++) expect(cache.step(plan, 20, 10)).toBe('live')
      expect(cache.step(plan, 20, 10)).toBe('bake')
      cache.drawStatic(plan, renderer, camera)
      cache.bake(renderer, 20, 10, () => expect(renderer.getRenderTarget()?.depthTexture).toBeTruthy())
      cache.composite(plan, renderer, output, false)
    }
    const background = scene.background
    begin()
    expect(draws).toEqual(['10000', 'restore-static-depth', '01110'])
    expect(cache.bytes).toBe(20 * 10 * 12)
    for (let i = 0; i < 120; i++) {
      expect(cache.step(plan, 20, 10)).toBe('reuse')
      cache.composite(plan, renderer, output, true)
    }
    expect([cache.captures, cache.reuses]).toEqual([1, 120])
    expect(scene.background).toBe(background)
    expect(renderer.getRenderTarget()).toBeNull()
    expect(hidden.visible).toBe(false)
    map.needsUpdate = true
    expect(cache.step(plan, 20, 10)).toBe('live')
    begin()
    expect(cache.step({ ...plan, key: 'player/floor/1' }, 20, 10)).toBe('live')
    begin()
    expect(cache.step(plan, 21, 10)).toBe('live')
    begin()
    expect(cache.step(undefined, 20, 10)).toBe('live')
    cache.dispose()
    expect(cache.bytes).toBe(0)
  })

  it('restores background, target, automatic clears, visibility and shadow state when a moving pass throws', () => {
    const { geometry, renderer, scene, camera, plan, fixed, water, live, flag, hidden } = harness()
    const cache = new StaticFrameCache(geometry)
    const output = new THREE.WebGLRenderTarget(20, 10)
    const background = scene.background
    cache.drawStatic(plan, renderer, camera)
    cache.bake(renderer, 20, 10, () => {})
    expect(() => cache.composite({ ...plan, drawMoving: () => { throw new Error('moving pass') } }, renderer, output, true))
      .toThrow('moving pass')
    expect(scene.background).toBe(background)
    expect(renderer.autoClear).toBe(true)
    expect(renderer.shadowMap.autoUpdate).toBe(true)
    expect(renderer.getRenderTarget()).toBeNull()
    expect([fixed, water, flag, live, hidden].map(node => node.visible)).toEqual([true, true, true, true, false])
    expect(cache.step(plan, 20, 10)).toBe('live')
    cache.dispose()
  })

  it('reduces warm highlights before output, applies focus and occlusion only once and releases all auxiliary targets', () => {
    const { renderer, camera, plan, draws } = harness()
    const pass = new SceneVisualPass(renderer)
    const frame: Parameters<SceneVisualPass['render']>[2] = {
      quality: 'high', bounds: new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(15, 6, 10)), datum: 0,
      color: new THREE.Color(0xffffff), density: 1, elapsed: 2, focusDistance: 5, sun: new THREE.DirectionalLight(),
      settings: resolveVisuals({ weather: 'clear', visuals3D: { focus: { blur: 23 } } }),
      allowNeighbourSamples: true, stationary: plan, windowGlow: .8, light: { warmTint: '#ffaa77', halo: .5 },
      grade: { coolAmbient: '#abb6dc', warmSun: '#ffe3c3', ambientOcclusion: .7 },
    }
    const draw = vi.fn(() => renderer.render(plan.scene, camera))
    const reflect = vi.fn((paint: () => void, _reuse: boolean) => paint())
    for (const [budgetScale, taps] of [[1, 18], [.85, 16], [.7, 12], [.55, 6], [.4, 0]]) {
      pass.render(renderer, camera, { ...frame, stationary: undefined, budgetScale }, draw)
      expect(pass.aoSamples).toBe(taps)
    }
    draw.mockClear()
    for (let i = 0; i < 7; i++) pass.render(renderer, camera, { ...frame, reflect }, draw)
    expect(draw).toHaveBeenCalledTimes(6)
    expect(pass.aoSamples).toBe(18)
    expect(draws.slice(-7)).toEqual(['10000', 'dual-scale-ao', 'bake-static-occlusion-and-focus', 'restore-static-depth', '01110',
      'warm-highlight-reduction', 'scene-visuals'])
    const bytes = pass.targetBytes
    pass.render(renderer, camera, { ...frame, reflect }, draw)
    expect(reflect.mock.lastCall?.[1]).toBe(true)
    expect(pass.aoSamples).toBe(0)
    expect(pass.cache.captures).toBe(1)
    expect(pass.cache.reuses).toBe(1)
    // Even with the host's stationary key unchanged, style and interior
    // weights invalidate the baked lighting. Each bake pays for AO once.
    for (const interior of [false, true]) {
      const start = draws.length
      const next = { ...frame, look: 'monumental' as const, interior }
      pass.render(renderer, camera, next, draw)
      expect(pass.aoSamples).toBe(18)
      for (let i = 0; i < 6; i++) pass.render(renderer, camera, next, draw)
      expect(draws.slice(start).filter(name => name === 'dual-scale-ao')).toHaveLength(7)
      const at = draws.length
      pass.render(renderer, camera, next, draw)
      expect(pass.aoSamples).toBe(0)
      expect(draws.slice(at)).toEqual(['restore-static-depth', '01110', 'warm-highlight-reduction', 'scene-visuals'])
    }
    expect(pass.cache.captures).toBe(3)
    expect(pass.cache.reuses).toBe(3)
    pass.render(renderer, camera, { ...frame, stationary: undefined, quality: 'balanced' }, draw)
    expect(pass.aoSamples).toBe(8)
    pass.render(renderer, camera, { ...frame, stationary: undefined, allowNeighbourSamples: false }, draw)
    expect(pass.aoSamples).toBe(0)
    expect(draws.slice(-2)).toEqual(['11110', 'scene-visuals'])
    expect(renderer.getRenderTarget()).toBeNull()
    pass.resetHistory()
    expect(pass.targetBytes).toBeLessThan(bytes)
    pass.dispose()
    expect(pass.targetBytes).toBe(0)
  })

  it('resolves live standard coverage before blending and borrows the cache pair without marking it reusable', () => {
    const { renderer, camera, scene, water } = harness()
    const pass = new SceneVisualPass(renderer)
    water.material.transparent = true
    const order: string[] = []
    const draw = renderer.render
    renderer.render = (s, c) => {
      if (s === scene) order.push(water.material.visible ? 'transparent' : 'opaque')
      else order.push(((s.children[0] as THREE.Mesh).material as THREE.ShaderMaterial).name)
      draw(s, c)
    }
    const frame: Parameters<SceneVisualPass['render']>[2] = {
      quality: 'high', bounds: new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(15, 6, 10)), datum: 0,
      color: new THREE.Color(0xffffff), density: 1, elapsed: 2, focusDistance: 5, sun: new THREE.DirectionalLight(),
      settings: resolveVisuals({ weather: 'clear' }), worldScene: scene, allowNeighbourSamples: true,
      grade: { coolAmbient: '#abb6dc', warmSun: '#ffe3c3', ambientOcclusion: .42 },
    }
    try {
      pass.render(renderer, camera, frame, () => renderer.render(scene, camera))
      expect(order).toEqual(['opaque', 'dual-scale-ao', 'bake-static-occlusion-and-focus', 'transparent', 'scene-visuals'])
      expect(pass.cache.ready).toBe(false)
      expect(pass.cache.captures).toBe(0)
      expect(pass.cache.bytes).toBe(1001 * 500 * 12)
      expect(pass.aoSamples).toBe(18)
      expect(water.material.visible).toBe(true)
      expect(renderer.getRenderTarget()).toBeNull()
    } finally { pass.dispose() }
  })

  it('captures a spatial mirror only after the complete primary depth, then applies transparent transport and display once', () => {
    const { renderer, camera, scene, water, draws } = harness()
    const pass = new SceneVisualPass(renderer)
    try {
      water.material.transparent = true
      const env = { ...createBlankWorld().environment, globalWaterLevelMm: 0 }
      pass.render(renderer, camera, {
        quality: 'high', bounds: new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(15, 6, 10)), datum: 0,
        color: new THREE.Color(0xffffff), density: 1, elapsed: 2, focusDistance: 5, sun: new THREE.DirectionalLight(),
        settings: resolveVisuals(env), worldScene: scene, environment: env, allowNeighbourSamples: true,
        reflect: paint => {
          expect(renderer.shadowMap.autoUpdate).toBe(false)
          expect(water.material.visible).toBe(true)
          draws.push('mirror')
          paint()
        },
      }, () => {
        expect(water.material.visible).toBe(false)
        expect(renderer.shadowMap.autoUpdate).toBe(true)
        draws.push('opaque')
      })
      expect(draws).toEqual(['opaque', 'spatial-optical-transport', 'mirror', '11110', 'spatial-display'])
      expect(pass.opaqueCalls).toBe(1)
      expect(pass.transparentCalls).toBe(1)
      expect(pass.sceneCalls).toBe(3)
      expect(renderer.shadowMap.autoUpdate).toBe(true)
    } finally { pass.dispose() }
  })
})
