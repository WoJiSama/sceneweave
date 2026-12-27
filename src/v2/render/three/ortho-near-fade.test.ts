import * as THREE from 'three'
import { createBlankWorld, createNaturalSurface, defaultPlanViewSliceConfig, filterSceneForAudience, filterWorldForAudience,
  resolvePlanViewSlice, WorldStore } from '@sceneweave/core'
import { createNaturalField } from '@sceneweave/terrain'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AtmosphereLightingPreset, WorldViewV2 } from '@sceneweave/core'
import type { ThreeThemePack } from './architecture.js'
import { edgeEcologyUniforms } from './edge-ecology-frame.js'
import { vegetationMaterial } from './edge-vegetation-material.js'
import { SceneweaveThreeEngine } from './engine.js'
import { NaturalGrassRendering } from './natural-grass.js'
import { ResourceTracker } from './resource-tracker.js'

vi.mock('three', async importOriginal => ({ ...await importOriginal<typeof THREE>(), WebGLRenderer: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
})

const duskPreset: AtmosphereLightingPreset = {
  skyTop: '#566494', skyHorizon: '#f1b385', skyBottom: '#936c72', fogColor: '#caa9a8', fogNearM: 18, fogFarM: 92,
  sunColor: '#ffb978', sunIntensity: 1.85, sunPosition: [33, 15, -16],
  hemiSkyColor: '#bccbf2', hemiGroundColor: '#96746b', hemiIntensity: 1.0,
  ambientColor: '#e6c9d1', ambientIntensity: 0.08, exposure: 1.04,
  windowEmissiveColor: '#ffb75c', windowEmissiveIntensity: 1.45, pointLightMultiplier: 1.55,
}

const nightPreset: AtmosphereLightingPreset = {
  skyTop: '#1c294a', skyHorizon: '#4e6189', skyBottom: '#333a59', fogColor: '#485578', fogNearM: 16, fogFarM: 82,
  sunColor: '#b4ccff', sunIntensity: 0.72, sunPosition: [-23, 10, 21],
  hemiSkyColor: '#a6beff', hemiGroundColor: '#5c5875', hemiIntensity: 0.8,
  ambientColor: '#c3ccf0', ambientIntensity: 0.06, exposure: 1.12,
  windowEmissiveColor: '#ffba58', windowEmissiveIntensity: 1.95, pointLightMultiplier: 1.95,
}

function createPack(): ThreeThemePack {
  const surface = { color: '#958066', roughness: 0.86, metalness: 0 }
  return {
    id: 'fixture', name: 'Fixture', description: 'Ortho lighting fixture',
    getAtmosphere: timeOfDay => ({
      lighting: timeOfDay === 'night' ? nightPreset : duskPreset,
      weather: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#fff' },
    }),
    getSurfaceMaterial: () => surface,
    getRoofMaterial: () => surface,
    getWallMaterials: () => ({ exterior: surface, interior: surface, cap: surface, trimColor: '#725740' }),
    buildProp: () => null,
    disposeTextures() {},
  }
}

function createEngine() {
  const browser = Object.assign(new EventTarget(), {
    devicePixelRatio: 1,
    requestAnimationFrame: vi.fn(() => 1),
    cancelAnimationFrame: vi.fn(),
    setTimeout,
    clearTimeout,
  })
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument, style: { touchAction: '' }, clientWidth: 800, clientHeight: 600, width: 800, height: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), remove: vi.fn(),
    toDataURL: vi.fn(() => 'data:image/png;base64,'),
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
  })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  let pixelRatio = 1
  let renderTarget: THREE.WebGLRenderTarget | null = null
  const renderer = {
    capabilities: { maxTextureSize: 4096, getMaxAnisotropy: () => 1 },
    setDrawingBufferSize: vi.fn((w: number, h: number, r: number) => { pixelRatio = r; canvas.width = w * r; canvas.height = h * r }),
    domElement: canvas, shadowMap: {}, renderLists: { dispose: vi.fn() },
    toneMapping: THREE.NoToneMapping, toneMappingExposure: 1, outputColorSpace: THREE.SRGBColorSpace,
    info: { render: { frame: 0, triangles: 0, calls: 0 }, memory: { geometries: 0, textures: 0 } },
    getPixelRatio: () => pixelRatio, setPixelRatio: (r: number) => { pixelRatio = r }, setSize: vi.fn(),
    extensions: { has: vi.fn(() => false) },
    getContext: () => ({ getInternalformatParameter: () => Int32Array.of(4), fenceSync: () => null, flush: vi.fn() }),
    initTexture: vi.fn(),
    compile: vi.fn(() => 0),
    getViewport: (v: THREE.Vector4) => v.set(0, 0, 800, 600), setViewport: vi.fn(), clear: vi.fn(),
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    getRenderTarget: () => renderTarget, setRenderTarget: vi.fn((t: THREE.WebGLRenderTarget | null) => { renderTarget = t }),
    render: vi.fn((scene: THREE.Scene, camera: THREE.Camera) => { scene.updateMatrixWorld(); camera.updateMatrixWorld() }),
    dispose: vi.fn(), forceContextLoss: vi.fn(),
  }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  return { engine: new SceneweaveThreeEngine(container, { interactive: true }), renderer }
}

function makeView(environment: Partial<WorldViewV2['environment']>): WorldViewV2 {
  const world = createBlankWorld({ theme: 'outdoor', widthMm: 16_000, heightMm: 16_000 })
  return { ...filterWorldForAudience(world, 'gm'), environment: { ...world.environment, ...environment } }
}

describe('near-camera vegetation fades and ortho top-down lighting balance', () => {
  it('uses slice visibility and the lower elevation envelope for PNG capture and restores the whole perspective world', () => {
    const { engine, renderer } = createEngine(), pack = createPack()
    const store = new WorldStore(createBlankWorld({ widthMm: 12_000, heightMm: 12_000 }))
    const upper = store.addFloor({ name: 'Upper', elevationMm: 200_000, terrainDomain: 'none' })!
    const scene = filterSceneForAudience(store.getSnapshot(), 'gm')
    const active = scene.floors[0]
    const slice = resolvePlanViewSlice(scene, active.floor.id, { ...defaultPlanViewSliceConfig(), elevationMm: 3000 })
    const frames: { upper: boolean; camera: THREE.Camera }[] = []
    renderer.render.mockImplementation((root, camera) => {
      const world = root.getObjectByName('world-floors')
      if (!world) return
      let visible = false
      world.traverseVisible(node => { if (node.userData.floorId === upper) visible = true })
      frames.push({ upper: visible, camera })
    })
    try {
      engine.setProjectionMode('ortho-topdown')
      engine.setPlanViewSlice(slice)
      engine.loadView(active, pack, { spatial: { scene, composition: 'world' } })
      engine.capturePng()
      expect(frames.at(-1)?.upper).toBe(false)
      expect(frames.at(-1)?.camera).toBeInstanceOf(THREE.OrthographicCamera)
      expect(frames.at(-1)?.camera.position.y).toBeLessThan(20)
      expect(engine.getPlanCaptureRoots()).toHaveLength(1)

      engine.setProjectionMode('perspective')
      engine.capturePng()
      expect(frames.at(-1)?.upper).toBe(true)
      expect(frames.at(-1)?.camera).toBeInstanceOf(THREE.PerspectiveCamera)
    } finally { engine.dispose() }
  })

  it('fades natural grass blades near the lens only in perspective projection', () => {
    const world = createBlankWorld({ theme: 'outdoor', widthMm: 12_000, heightMm: 12_000 })
    const view = filterWorldForAudience(world, 'gm')
    const settings = createNaturalSurface()
    const field = createNaturalField(view)
    const tracker = new ResourceTracker()
    try {
      const grass = new NaturalGrassRendering(view, settings, field,
        { minX: 0, minZ: 0, maxX: 12, maxZ: 12 }, [0, 1], () => 0, 'balanced', tracker)
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
      grass.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.vertexShader).toContain('smoothstep(0.55, 1.95, camDist)')
      expect(shader.vertexShader).toContain('projectionMatrix[3][3]')
      expect(shader.vertexShader).toContain('nearFade')
    } finally {
      tracker.disposeAll()
    }
  })

  it('adds perspective-only dither fade to translucent edge foliage cards without altering depth shadow shader', () => {
    const tracker = new ResourceTracker()
    try {
      const map = tracker.trackTexture(new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1))
      const uniforms = edgeEcologyUniforms(tracker)
      const { material, depth } = vegetationMaterial(tracker, map, uniforms, false)
      const lit = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
      const shadow = { ...THREE.ShaderLib.depth, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
      material.onBeforeCompile(lit, {} as THREE.WebGLRenderer)
      depth!.onBeforeCompile(shadow, {} as THREE.WebGLRenderer)
      expect(lit.vertexShader).toContain('vEcoCamDist = projectionMatrix[3][3] > 0.5 ? 999.0 : length(mvPosition.xyz);')
      expect(lit.fragmentShader).toContain('smoothstep(0.45, 1.4, vEcoCamDist)')
      expect(lit.fragmentShader).toContain('discard;')
      expect(shadow.fragmentShader).not.toContain('vEcoCamDist')
    } finally {
      tracker.disposeAll()
    }
  })

  it('lifts low dusk sun elevation and balances fill in ortho-topdown while preserving perspective and night mood', () => {
    const { engine, renderer } = createEngine()
    const pack = createPack()
    try {
      engine.loadView(makeView({ timeOfDay: 'dusk', sunElevationDeg: 14, sunAzimuthDeg: 35, mood: 'warm' }), pack)
      engine.capturePng()
      const scene = renderer.render.mock.lastCall![0] as THREE.Scene
      const sun = scene.getObjectByProperty('type', 'DirectionalLight') as THREE.DirectionalLight
      const hemi = scene.getObjectByProperty('type', 'HemisphereLight') as THREE.HemisphereLight
      const ambient = scene.getObjectByProperty('type', 'AmbientLight') as THREE.AmbientLight

      const perspDir = sun.position.clone().sub(sun.target.position).normalize()
      const perspHemi = hemi.intensity
      const perspAmbient = ambient.intensity
      const perspShadow = sun.shadow.intensity
      expect(THREE.MathUtils.radToDeg(Math.asin(perspDir.y))).toBeCloseTo(14, 1)

      // Switching to ortho-topdown lifts low dusk sun to ~45 deg and balances overhead fill.
      engine.setProjectionMode('ortho-topdown')
      const orthoDir = sun.position.clone().sub(sun.target.position).normalize()
      expect(THREE.MathUtils.radToDeg(Math.asin(orthoDir.y))).toBeCloseTo(45, 1)
      expect(Math.atan2(orthoDir.z, orthoDir.x)).toBeCloseTo(Math.atan2(perspDir.z, perspDir.x), 3)
      expect(hemi.intensity).toBeGreaterThanOrEqual(1.35)
      expect(ambient.intensity).toBeGreaterThanOrEqual(0.22)
      expect(sun.shadow.intensity).toBeLessThanOrEqual(0.72)

      // Returning to perspective restores exact authored dusk lighting.
      engine.setProjectionMode('perspective')
      const restoredDir = sun.position.clone().sub(sun.target.position).normalize()
      expect(THREE.MathUtils.radToDeg(Math.asin(restoredDir.y))).toBeCloseTo(14, 1)
      expect(hemi.intensity).toBeCloseTo(perspHemi, 5)
      expect(ambient.intensity).toBeCloseTo(perspAmbient, 5)
      expect(sun.shadow.intensity).toBeCloseTo(perspShadow, 5)

      // Night mood is preserved even in ortho-topdown.
      const nightView = { ...makeView({ timeOfDay: 'night', sunElevationDeg: 18, sunAzimuthDeg: 35, mood: 'night' }), sourceId: 'night-fixture' }
      engine.loadView(nightView, pack)
      engine.capturePng()
      const nightPerspDir = sun.position.clone().sub(sun.target.position).normalize()
      const nightPerspHemi = hemi.intensity
      const nightPerspAmbient = ambient.intensity
      expect(THREE.MathUtils.radToDeg(Math.asin(nightPerspDir.y))).toBeCloseTo(18, 1)
      engine.setProjectionMode('ortho-topdown')
      const nightOrthoDir = sun.position.clone().sub(sun.target.position).normalize()
      expect(nightOrthoDir.distanceTo(nightPerspDir)).toBeLessThan(1e-4)
      expect(hemi.intensity).toBeCloseTo(nightPerspHemi, 5)
      expect(ambient.intensity).toBeCloseTo(nightPerspAmbient, 5)
    } finally {
      engine.dispose()
    }
  })
})
