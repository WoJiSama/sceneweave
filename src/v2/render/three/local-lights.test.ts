import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore, type LightV2, type WallV2 } from '@sceneweave/core'
import { windowLights } from '@sceneweave/terrain'
import { describe, expect, it, vi } from 'vitest'
import { LampShadows, plainLampShader } from './lamp-shadows.js'
import { LocalLights, type LocalLightSource } from './local-lights.js'
import { ResourceTracker } from './resource-tracker.js'
import { attachSurfaceDetail } from './surface-detail.js'

function cameraAt(z: number) {
  const camera = new THREE.PerspectiveCamera(62, 1.5, .1, 200)
  camera.position.set(0, 1, z)
  camera.lookAt(0, 1, 0)
  return camera
}

function source(id: string, x: number, z: number, intensity = 2): LocalLightSource {
  return { id, position: new THREE.Vector3(x, 1, z), color: new THREE.Color('#fcc88a'), intensity, distance: 12, decay: 2 }
}

function compile(material: THREE.Material) {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader, numPointLights: 1, numPointLightShadows: 1 }
  material.onBeforeCompile(shader as Parameters<THREE.Material['onBeforeCompile']>[0], {} as THREE.WebGLRenderer)
  return shader as typeof shader & { uniforms: Record<string, THREE.IUniform> }
}

describe('local direct lights', () => {
  it('changes the live light budget without replacing the shader buffers or leaving stale rows', () => {
    const lights = new LocalLights(32), camera = cameraAt(15)
    const lamps = Array.from({ length: 32 }, (_, i) => source(String(i), .03 * i, 1))
    const positions = lights.uniforms.swLocalPositionRange.value
    for (const cap of [32, 16, 32] as const) {
      lights.setCapacity(cap)
      lights.update(camera, lamps)
      expect(lights.count).toBe(cap)
      expect(lights.uniforms.swLocalPositionRange.value).toBe(positions)
      expect(positions.subarray(cap * 4).every(value => value === 0)).toBe(true)
    }
  })

  it('invalidates stationary lighting only when an active shader row changes', () => {
    const camera = cameraAt(15), lights = new LocalLights(32)
    const lamps = Array.from({ length: 32 }, (_, i) => source(String(i), .03 * i, 1, 2.1))
    const dim = source('dim', 0, 1, .01)
    lights.update(camera, [...lamps, dim])
    const first = lights.version
    lights.update(camera, [...lamps.toReversed(), { ...dim, intensity: .02 }])
    expect(lights.version).toBe(first)
    lamps[0].intensity += .1
    lights.update(camera, lamps)
    expect(lights.version).toBe(first + 1)
    lamps[0].position.x += .1
    lights.update(camera, lamps)
    expect(lights.version).toBe(first + 2)
    lights.update(camera, [])
    lights.update(camera, [])
    expect(lights.version).toBe(first + 3)
  })

  it('distinguishes two crossing windows at one position and fills all rows even with repeated source labels', () => {
    const map = createBlankWorld({ theme: 'outdoor' })
    const floorId = map.floors[0].id
    const store = new WorldStore(map)
    const horizontal = store.addWall({ floorId, startMm: { x: 0, y: 2000 }, endMm: { x: 4000, y: 2000 } })!
    const vertical = store.addWall({ floorId, startMm: { x: 2000, y: 0 }, endMm: { x: 2000, y: 4000 } })!
    for (const wall of [horizontal, vertical]) {
      expect(store.addOpening(wall, { kind: 'window', centerOffsetMm: 2000, widthMm: 900 })).toBeTruthy()
    }
    const windows = windowLights(filterWorldForAudience(store.getSnapshot(), 'player'))
    expect(windows).toHaveLength(2)
    expect(windows[0].positionMm).toEqual(windows[1].positionMm)
    expect(windows[0].openingId).not.toBe(windows[1].openingId)
    const camera = cameraAt(10), lights = new LocalLights(32)
    for (const repeated of [false, true]) {
      const inputs = windows.map(w => source(repeated ? 'shared' : w.openingId, 2, 2))
      for (let frame = 0; frame < 4; frame++) {
        lights.update(camera, inputs)
        expect(lights.count).toBe(2)
        expect([...lights.uniforms.swLocalPositionRange.value.subarray(0, 8)]).toEqual([2, 1, 2, 12, 2, 1, 2, 12])
      }
    }
  })
  it('packs fixed linear buffers across 0, 1, 24, 25, 32 and 40 sources and clears retired slots', () => {
    const camera = cameraAt(15), lights = new LocalLights(32), balanced = new LocalLights(16)
    const { swLocalPositionRange, swLocalColorDecay } = lights.uniforms
    const positions = swLocalPositionRange.value, colors = swLocalColorDecay.value
    const all = Array.from({ length: 40 }, (_, i) => source(`${i}`, .03 * i, 1, 2))
    for (const count of [0, 1, 24, 25, 32, 40]) {
      lights.update(camera, all.slice(0, count))
      balanced.update(camera, all.slice(0, count))
      expect(lights.count).toBe(Math.min(count, 32))
      expect(balanced.count).toBe(Math.min(count, 16))
      expect(swLocalPositionRange.value).toBe(positions)
      expect(swLocalColorDecay.value).toBe(colors)
    }
    expect(positions).toHaveLength(32 * 4)
    expect(colors).toHaveLength(32 * 4)
    expect([...colors.subarray(0, 4)]).toEqual([all[0].color.r * 2, all[0].color.g * 2, all[0].color.b * 2, 2].map(Math.fround))
    lights.update(camera, [{ ...all[0], intensity: 0 }, all[1]])
    expect(lights.count).toBe(1)
    expect(positions.subarray(4).every(value => value === 0)).toBe(true)
    expect(colors.subarray(4).every(value => value === 0)).toBe(true)
    lights.update(camera, [])
    expect(lights.count).toBe(0)
    expect(positions.every(value => value === 0)).toBe(true)
  })

  it('reranks when the camera turns in place and stabilizes near-equal sources and rows', () => {
    const lights = new LocalLights(16), camera = cameraAt(0)
    const a = source('a', 0, -16), b = source('b', 0, 16)
    const rows = { updatePosition: vi.fn() }
    const near = Array.from({ length: 16 }, (_, i) => ({ ...a, id: `fill-${String(i).padStart(2, '0')}` }))
    camera.lookAt(0, 1, -5)
    lights.update(camera, [...near.toReversed(), a, b], rows)
    expect(lights.count).toBe(16)
    expect(lights.uniforms.swLocalPositionRange.value[2]).toBe(-16)
    expect(rows.updatePosition).toHaveBeenNthCalledWith(1, 0, a.position, 12)
    lights.update(camera, [{ ...near[15], intensity: 2.1 }, ...near.slice(0, -1), a, b], rows)
    expect(rows.updatePosition).toHaveBeenNthCalledWith(17, 0, a.position, 12)
    expect(lights.uniforms.swLocalColorDecay.value[15 * 4]).toBe(Math.fround(a.color.r * 2))
    camera.lookAt(0, 1, 5)
    lights.update(camera, [...near, a, b], rows)
    expect(lights.count).toBe(1)
    expect(lights.uniforms.swLocalPositionRange.value[2]).toBe(16)
  })

  it('keeps atlas rows 25 and 32 aligned with their world anchors when walls and lights change', () => {
    const doc = createBlankWorld({ theme: 'outdoor' })
    const view = filterWorldForAudience(doc, 'gm')
    const wall: WallV2 = { id: 'blocker', floorId: view.floor.id, startMm: { x: 2000, y: -3000 },
      endMm: { x: 2000, y: 3000 }, thicknessMm: 200, heightMm: 2700, elevationMm: 0,
      style: 'tavern-masonry', roomIds: [], blocksSight: true, blocksMovement: true, openings: [] }
    const tracker = new ResourceTracker(), lights = new LocalLights(32), camera = cameraAt(12)
    const shadows = new LampShadows({ ...view, walls: [wall] }, tracker, 0, lights)
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    shadows.attachMaterial(material)
    const texture = compile(material).uniforms.lampDepth.value as THREE.DataTexture
    const data = texture.image.data
    const all = Array.from({ length: 32 }, (_, i) => source(String(i), -i * .1, 0))
    try {
      if (!(data instanceof Float32Array)) throw new Error('Missing radial depth atlas data')
      expect(texture.image).toMatchObject({ width: 256, height: 32 })
      lights.update(camera, all, shadows)
      for (const slot of [24, 31]) {
        const x = lights.uniforms.swLocalPositionRange.value[slot * 4]
        expect(data[slot * 256]).toBeCloseTo(2 - x, 5)
      }
      const version = texture.version
      lights.update(camera, all.toReversed(), shadows)
      expect(texture.version).toBe(version)
      shadows.setWalls(view)
      lights.update(camera, all, shadows)
      expect([data[24 * 256], data[31 * 256]]).toEqual([12, 12])
    } finally { tracker.disposeAll() }
  })

  it('consumes the filtered floor lights and respects another hook, batching and native shadow calls', () => {
    const doc = createBlankWorld({ theme: 'outdoor' })
    const light: LightV2 = { id: 'public', floorId: doc.floors[0].id, positionMm: { x: 2000, y: 4000 },
      elevationMm: 1500, color: '#eeffee', intensity: 2.3, radiusMm: 4500, visibility: 'public' }
    const player = filterWorldForAudience({ ...doc, lights: [light, { ...light, id: 'secret', visibility: 'gm' },
      { ...light, id: 'lower-floor', floorId: 'basement' }] }, 'player')
    const candidates = player.lights.map(light => source(light.id, light.positionMm.x / 1000, light.positionMm.y / 1000))
    expect(candidates.map(light => light.id)).toEqual(['public'])
    const tracker = new ResourceTracker(), locals = new LocalLights(32)
    const shadows = new LampShadows(player, tracker, 0, locals)
    const base = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    let feature = false
    const plugin = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    plugin.customProgramCacheKey = () => `plugin-${feature}`
    plugin.onBeforeCompile = shader => { shader.uniforms.pluginFeature = { value: feature } }
    const detailed = attachSurfaceDetail(base, tracker, { kind: 'stone', elevationMm: 0,
      recipe: { relief: .7, staining: .6, moss: .5, importedWeight: .18 } })
    const detailKey = detailed.customProgramCacheKey()
    try {
      shadows.attachMaterial(base)
      shadows.attachMaterial(detailed)
      shadows.attachMaterial(plugin)
      expect(plugin.customProgramCacheKey()).toBe('plugin-false-local-lamps')
      feature = true
      expect(plugin.customProgramCacheKey()).toBe('plugin-true-local-lamps')
      expect(compile(plugin).uniforms.pluginFeature.value).toBe(true)
      expect(plainLampShader(base)).toBe(true)
      expect(plainLampShader(detailed)).toBe(false)
      expect(detailed.customProgramCacheKey()).toBe(detailKey + '-local-lamps')
      const program = compile(detailed)
      expect(program.uniforms.swDetailRecipe).toBeDefined()
      expect(program.uniforms.swLocalLightCount).toBe(locals.uniforms.swLocalLightCount)
      expect(program.fragmentShader).toContain('getPointShadow( pointShadowMap[ i ]')
      expect(program.fragmentShader).toContain('swLocalPositionRange[32]')
      expect(program.fragmentShader).toContain('viewMatrix[3].xyz')
      locals.update(cameraAt(12), candidates, shadows)
      expect(program.uniforms.swLocalLightCount.value).toBe(1)
      expect(detailed.customProgramCacheKey()).toBe(detailKey + '-local-lamps')
    } finally { tracker.disposeAll() }
  })
})
