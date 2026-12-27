import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, RENDER_PRESETS, type TerrainAreaV2 } from '@sceneweave/core'
import type { ThreeThemePack } from './architecture.js'
import { fluidMirror } from './fluid-material.js'
import { mirrorWaterCamera, ReflectionPass } from './reflection.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

function pool(id: string, x: number, width: number, depth: number, elevation: number): TerrainAreaV2 {
  return {
    id, floorId: 'ground', visibility: 'public', priority: 1, kind: 'water', elevationMm: elevation - 800, material: 'water-stream',
    polygonMm: [{ x, y: 2000 }, { x: x + width, y: 2000 }, { x: x + width, y: 2000 + depth }, { x, y: 2000 + depth }],
    fluid: { mode: 'still', liquid: 'water', bank: 'rock', surfaceElevationMm: elevation },
  }
}

function fixture() {
  const stone = { color: '#726d60', roughness: .85, metalness: 0 }
  const pack: ThreeThemePack = {
    id: 'reflection-test', name: 'Reflection test', description: 'Flat test materials',
    renderRecipe: { water: { reflection: .62, ripple: .46 } },
    getSurfaceMaterial: () => stone,
    getRoofMaterial: () => stone,
    getWallMaterials: () => ({ exterior: stone, interior: stone, cap: stone, trimColor: stone.color }),
    getAtmosphere: () => { throw new Error('Reflection fixtures use the scene sky') },
    buildProp: () => null,
    disposeTextures: () => {},
  }
  const tracker = new ResourceTracker(), reflection = new ReflectionPass()
  const doc = createBlankWorld({ widthMm: 18000, heightMm: 10000 })
  doc.terrainAreas = [pool('small', 1000, 3000, 2600, -1200), pool('large', 5500, 9000, 6500, 340)]
  const terrain = buildTerrain(filterWorldForAudience(doc, 'gm'), pack, tracker, 'blend-2d', false)
  terrain.setFluidFeatures?.(RENDER_PRESETS.high)
  const [small, large] = terrain.fluidSurfaces
  const scene = new THREE.Scene()
  scene.add(terrain.group)
  const camera = new THREE.PerspectiveCamera(50, 1.5, .1, 120)
  camera.position.set(7.5, 6, 12)
  camera.lookAt(7.5, 0, 4.5)
  const shadowMap = { autoUpdate: true, needsUpdate: true }
  const renderer = {
    domElement: { width: 900, height: 600 }, shadowMap, sortObjects: false,
    autoClear: false, clippingPlanes: [new THREE.Plane()], localClippingEnabled: true, xr: { enabled: true },
    info: { render: { calls: 21, triangles: 750 } },
    target: null as THREE.WebGLRenderTarget | null,
    getRenderTarget() { return this.target },
    getActiveCubeFace: () => 2, getActiveMipmapLevel: () => 1,
    setRenderTarget: vi.fn(function (this: { target: THREE.WebGLRenderTarget | null }, target: THREE.WebGLRenderTarget | null) {
      this.target = target
    }),
    render: vi.fn<(_scene: THREE.Scene, camera: THREE.PerspectiveCamera) => void>(),
  }
  const run = (draw: () => void, enabled = true, reuse = false, generation = 0, helpers: THREE.Object3D[] = [], next = terrain) =>
    reflection.render(renderer as unknown as THREE.WebGLRenderer, scene, camera, next, enabled, helpers, draw, reuse, generation)
  const dispose = () => { reflection.release(); tracker.disposeAll() }
  return { pack, tracker, doc, terrain, scene, camera, renderer, reflection, small, large, run, dispose }
}

describe('planar water reflection', () => {
  it.each([THREE.PCFShadowMap, THREE.BasicShadowMap, THREE.VSMShadowMap])(
    'isolates stale shadow maps in every light and restores the full light state after a failed capture (%i)', type => {
      const f = fixture()
      Object.assign(f.renderer.shadowMap, { type })
      const lights = [new THREE.DirectionalLight(), new THREE.SpotLight(), new THREE.PointLight()]
      const targets = [new THREE.WebGLRenderTarget(2, 2), new THREE.WebGLRenderTarget(4, 4), new THREE.WebGLCubeRenderTarget(4)]
      const restore = () => {
        for (const [i, light] of lights.entries()) {
          expect(light.castShadow).toBe(true)
          expect(light.shadow.map).toBe(targets[i])
          expect(light.shadow.intensity).toBe((i + 1) / 4)
        }
      }
      try {
        for (const [i, light] of lights.entries()) {
          light.castShadow = true
          light.shadow.map = targets[i]
          light.shadow.intensity = (i + 1) / 4
          f.scene.add(light)
        }
        const check = () => {
          for (const light of lights) {
            expect(light.castShadow).toBe(type === THREE.PCFShadowMap)
            if (type === THREE.PCFShadowMap) {
              expect(light.shadow.map).toBeNull()
              expect(light.shadow.intensity).toBe(0)
            }
          }
          expect(f.renderer.shadowMap.autoUpdate || f.renderer.shadowMap.needsUpdate).toBe(false)
        }
        f.renderer.render.mockImplementationOnce(() => { check(); throw Error('context lost') })
        expect(() => f.run(restore)).toThrow('context lost')
        restore()
        f.renderer.render.mockImplementation(check)
        f.run(restore, true, false, 2)
        restore()
        expect(f.renderer.render).toHaveBeenCalledTimes(2)
        expect(f.renderer.shadowMap).toMatchObject({ autoUpdate: true, needsUpdate: true })
      } finally {
        for (const light of lights) light.dispose()
        f.dispose()
      }
    })

  it('reuses only the clipped outline while animated reflections keep rendering at the same eye', () => {
    const f = fixture()
    try {
      f.small.visible = false
      const shore = f.large.userData.fluidOutline
      let reads = 0
      f.large.userData.fluidOutline = new Proxy(shore, {
        get(target, key, receiver) {
          if (key === '0') reads++
          return Reflect.get(target, key, receiver)
        },
      })
      const sample = () => f.run(() => expect(fluidMirror(f.large.material)!.weight.value).toBeGreaterThan(0))
      for (let i = 0; i < 30; i++) sample()
      expect(reads).toBe(1)
      expect(f.renderer.render).toHaveBeenCalledTimes(30)
      f.camera.position.x += .001
      sample()
      f.large.position.z += .001
      sample()
      f.camera.zoom = 1.2
      f.camera.updateProjectionMatrix()
      sample()
      expect(reads).toBe(4)
      f.large.userData.fluidOutline = [[shore[0][0], shore[0][0]]]
      f.run(() => expect(fluidMirror(f.large.material)!.weight.value).toBe(0))
    } finally { f.dispose() }
  })

  it('reuses a mirror independently of the static background and never publishes its own shadow map', () => {
    const f = fixture()
    const state = { stable: true, revision: 1, elapsed: 0, dynamic: true, detail: 1, shadowDrawn: false }
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    f.scene.add(sun)
    const sample = (time: number) => {
      state.elapsed = time
      f.reflection.render(f.renderer as unknown as THREE.WebGLRenderer, f.scene, f.camera, f.terrain, true, [],
        () => expect(fluidMirror(f.large.material)!.weight.value).toBeGreaterThan(0), false, 4, [], state)
      return f.reflection.captures
    }
    try {
      // The spatial main pass has already provided a valid shared depth.
      f.renderer.shadowMap.autoUpdate = f.renderer.shadowMap.needsUpdate = false
      f.renderer.render.mockImplementation(() => {
        expect(f.renderer.shadowMap).toEqual({ autoUpdate: false, needsUpdate: false })
        expect(sun.castShadow).toBe(true)
      })
      expect(sample(0)).toBe(1)
      expect(sample(.012)).toBe(0)
      state.shadowDrawn = true
      expect(sample(.082)).toBe(0)
      expect(sample(.099)).toBe(1)
      state.dynamic = false
      expect(sample(12)).toBe(0)
      state.revision++
      expect(sample(12.001)).toBe(1)
      f.camera.position.x += .3
      expect(sample(12.002)).toBe(1)
      state.stable = false
      expect(sample(12.003)).toBe(1)
      state.stable = true
      expect(sample(12.004)).toBe(1)
    } finally { f.dispose() }
  })

  it('crops the reflection frustum to the visible shoreline without shifting the projected image', () => {
    const f = fixture()
    const state = { stable: true, revision: 1, elapsed: 0, dynamic: false, detail: 1 }
    try {
      f.large.visible = false
      const original = new THREE.PerspectiveCamera()
      expect(mirrorWaterCamera(f.camera, original, -1.2)).toBe(true)
      const mirror = fluidMirror(f.small.material)!
      const draw = () => {
        const { x, y, z: width, w: height } = mirror.viewport.value
        expect(width * height).toBeLessThan(.55)
        expect(f.reflection.targetBytes).toBeCloseTo(450 * width * 300 * height * 8)
        const point = new THREE.Vector3(3, -1.2, 3.4)
        const cropped = point.clone().applyMatrix4(mirror.projection.value)
        const full = point.clone().project(original)
        expect(Math.max(Math.abs(cropped.x), Math.abs(cropped.y))).toBeLessThan(1)
        expect((cropped.x + 1) * width + x * 2).toBeCloseTo(full.x + 1, 7)
        expect((cropped.y + 1) * height + y * 2).toBeCloseTo(full.y + 1, 7)
        expect(cropped.z).toBeCloseTo(full.z, 7)
      }
      for (const expected of [1, 0]) {
        f.reflection.render(f.renderer as unknown as THREE.WebGLRenderer, f.scene, f.camera, f.terrain, true,
          [], draw, false, 1, [], state)
        expect(f.reflection.captures).toBe(expected)
      }
    } finally { f.dispose() }
  })

  it('measures water through clipped shorelines and holes, and frees the mirror at the lowest budget', () => {
    const f = fixture()
    const state = { stable: true, revision: 1, elapsed: 0, dynamic: false, detail: 1 }
    const sample = () => f.reflection.render(f.renderer as unknown as THREE.WebGLRenderer, f.scene, f.camera, f.terrain,
      true, [], () => {}, false, 4, [], state)
    try {
      f.small.visible = false
      const shore = f.large.userData.fluidOutline
      expect(shore).toHaveLength(1)
      f.large.userData.fluidOutline = [[shore[0][0], shore[0][0]]]
      sample()
      expect(f.reflection.captures).toBe(0)
      f.large.userData.fluidOutline = [[[[6, 2], [6.001, 2], [13, 7], [12.999, 7]]]]
      sample()
      expect(f.reflection.captures).toBe(0)
      f.large.userData.fluidOutline = shore
      sample()
      expect(f.reflection.captures).toBe(1)
      state.detail = .4
      sample()
      expect(f.reflection.captures).toBe(0)
      expect(f.reflection.targetBytes).toBe(0)
    } finally { f.dispose() }
  })

  it('shares the dominant water plane between storeys without bypassing privacy', () => {
    const f = fixture()
    try {
      const dryDoc = createBlankWorld({ widthMm: 18000, heightMm: 10000 })
      const dry = buildTerrain(filterWorldForAudience(dryDoc, 'gm'), f.pack, f.tracker, 'blend-2d', false)
      dry.setFluidFeatures?.(RENDER_PRESETS.high)
      expect(dry.fluidSurfaces).toHaveLength(0)
      expect(dry.allowFluidReflection).toBe(true)
      const sibling = { ...f.terrain }
      const mirror = fluidMirror(f.large.material)!
      const sample = (visible: boolean) => f.reflection.render(f.renderer as unknown as THREE.WebGLRenderer, f.scene,
        f.camera, dry, true, [], () => expect(mirror.weight.value > 0).toBe(visible), false, 0, [sibling])
      sample(true)
      expect(f.reflection.captures).toBe(1)
      sibling.allowFluidReflection = false
      sample(false)
      expect(f.reflection.captures).toBe(0)
      expect(f.reflection.targetBytes).toBe(0)
    } finally { f.dispose() }
  })

  it('mirrors the world camera pose and clips samples below the water plane at an oblique angle', () => {
    const source = new THREE.PerspectiveCamera(54, 1.5, .12, 100)
    const parent = new THREE.Group()
    parent.position.y = 1
    parent.add(source)
    source.position.set(1, 4, 7)
    source.lookAt(0, 1, 0)
    const matrix = source.projectionMatrix.clone()
    const mirror = new THREE.PerspectiveCamera()
    expect(mirrorWaterCamera(source, mirror, 1.4)).toBe(true)
    expect(mirror.position.toArray()).toEqual([1, -2.2, 7])
    expect(mirror.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(-source.getWorldDirection(new THREE.Vector3()).y)
    expect(new THREE.Vector3(0, 2, 0).project(mirror).z).toBeGreaterThan(-1)
    expect(new THREE.Vector3(0, 1, 0).project(mirror).z).toBeLessThan(-1)
    expect(source.projectionMatrix).toEqual(matrix)
  })

  it('keeps shoreline silhouettes while clipping coplanar terrain at grazing angles', () => {
    const source = new THREE.PerspectiveCamera(54, 1.5, .05, 120)
    const mirror = new THREE.PerspectiveCamera()
    for (const height of [.15, 2]) {
      source.position.set(0, height, 10)
      source.lookAt(0, 0, 0)
      expect(mirrorWaterCamera(source, mirror, 0)).toBe(true)
      const shore = new THREE.Vector3(1, .25, -3).project(mirror)
      expect(shore.z).toBeGreaterThan(-1)
      expect(shore.z).toBeLessThan(1)
      expect(new THREE.Vector3(1, 0, -3).project(mirror).z).toBeLessThan(-1)
      const screen = new THREE.Vector3(1, 0, -3).project(source)
      const reflectedScreen = new THREE.Vector3(1, 0, -3).project(mirror)
      expect(reflectedScreen.x).toBeCloseTo(-screen.x)
      expect(reflectedScreen.y).toBeCloseTo(screen.y)
    }
  })

  it('captures the dominant visible water level and reuses a validated snapshot for each sampled height', () => {
    const f = fixture()
    const smallMirror = fluidMirror(f.small.material)!, largeMirror = fluidMirror(f.large.material)!
    try {
      f.renderer.render.mockImplementation((_scene, camera) => {
        expect(camera).not.toBe(f.camera)
        expect(f.small.visible || f.large.visible).toBe(false)
        expect(f.renderer.target).toMatchObject({ width: 450, height: 300 })
      })
      f.run(() => {
        expect(smallMirror.weight.value).toBe(0)
        expect(largeMirror.weight.value).toBeGreaterThan(0)
      })
      expect(f.renderer.render.mock.calls[0][1].position.y).toBeCloseTo(-5.32)
      expect(f.reflection.captures).toBe(1)
      expect(f.reflection.calls).toBe(21)
      expect(f.reflection.targetBytes).toBe(450 * 300 * 8)
      expect(largeMirror.texture.value).toBeNull()

      f.large.visible = false
      f.run(() => expect(smallMirror.weight.value).toBeGreaterThan(0))
      expect(f.renderer.render.mock.calls[1][1].position.y).toBeCloseTo(-8.4)
      f.large.visible = true
      f.run(() => {
        expect(smallMirror.texture.value).not.toBe(largeMirror.texture.value)
        expect(smallMirror.weight.value).toBeGreaterThan(0)
        expect(largeMirror.weight.value).toBeGreaterThan(0)
      }, true, true)
      expect(f.renderer.render).toHaveBeenCalledTimes(2)
      f.run(() => expect(smallMirror.weight.value).toBe(0), true, true, 1)
      expect(f.renderer.render).toHaveBeenCalledTimes(3)
      f.renderer.domElement.width = 902
      f.renderer.render.mockImplementationOnce(() => { expect(f.renderer.target?.width).toBe(451) })
      f.run(() => expect(smallMirror.weight.value).toBe(0), true, true, 1)
      expect(f.renderer.render).toHaveBeenCalledTimes(4)
    } finally { f.dispose() }
  })

  it('drops snapshots for masked, diagnostic or fast frames and skips distant, hidden and submerged surfaces', () => {
    const f = fixture()
    try {
      const active = fluidMirror(f.large.material)!
      const draw = () => expect(active.texture.value).toBeNull()
      f.run(() => expect(active.texture.value).toBeTruthy())
      const captured = f.renderer.setRenderTarget.mock.calls[0][0]!
      const dispose = vi.spyOn(captured, 'dispose')
      f.run(draw, false, true)
      expect(dispose).toHaveBeenCalledOnce()
      expect(f.reflection.targetBytes).toBe(0)
      f.terrain.setFluidDebug('normal')
      f.run(draw)
      f.terrain.setFluidDebug('surface')
      f.doc.privacyMasks.push({ id: 'hidden', floorId: 'ground', preservePublicRooms: false, polygonMm: f.doc.terrainAreas[0].polygonMm })
      const masked = buildTerrain(filterWorldForAudience(f.doc, 'player'), f.pack, f.tracker, 'blend-2d', false)
      masked.setFluidFeatures?.(RENDER_PRESETS.high)
      expect(masked.allowFluidReflection).toBe(false)
      f.run(draw, true, true, 0, [], masked)
      f.terrain.group.visible = false
      f.run(draw)
      f.terrain.group.visible = true
      f.camera.position.set(6.4, 0, 5)
      f.camera.lookAt(2.5, -1.2, 3.1)
      f.run(draw)
      f.camera.position.set(7.5, -3, 12)
      f.camera.lookAt(7.5, 0, 4.5)
      f.run(draw)
      f.camera.position.set(7.5, 10, 90)
      f.camera.lookAt(7.5, 0, 4.5)
      f.run(draw)
      expect(f.renderer.render).toHaveBeenCalledTimes(1)
    } finally { f.dispose() }
  })

  it('restores target and state after a capture throws and excludes tools and particles inside the mirror draw', () => {
    const f = fixture()
    const points = new THREE.Points()
    const tool = new THREE.Group()
    const hidden = new THREE.Group()
    const skyParent = new THREE.Group(), sky = new THREE.Object3D()
    skyParent.position.set(2, 1, -3)
    sky.name = 'sky-dome'
    sky.position.set(5.5, 5, 15)
    skyParent.add(sky)
    const skyPosition = sky.getWorldPosition(new THREE.Vector3())
    hidden.visible = false
    f.scene.add(points, tool, hidden, skyParent)
    const output = new THREE.WebGLRenderTarget(720, 400)
    const { clippingPlanes } = f.renderer
    f.renderer.target = output
    try {
      const draw = vi.fn(() => expect(sky.getWorldPosition(new THREE.Vector3())).toEqual(skyPosition))
      f.renderer.render.mockImplementationOnce((_scene, camera) => {
        expect(points.visible || tool.visible || hidden.visible).toBe(false)
        expect(new THREE.Vector3().setFromMatrixPosition(sky.matrixWorld)).toEqual(camera.position)
        expect(f.renderer.shadowMap).toEqual({ autoUpdate: false, needsUpdate: false })
        expect(f.renderer.xr.enabled).toBe(false)
        f.reflection.render(f.renderer as unknown as THREE.WebGLRenderer, f.scene, f.camera, f.terrain, true, [], draw)
        throw new Error('render failed')
      })
      expect(() => f.run(draw, true, false, 0, [tool, hidden])).toThrow('render failed')
      expect(draw).not.toHaveBeenCalled()
      expect(f.renderer.target).toBe(output)
      expect(f.renderer.setRenderTarget).toHaveBeenLastCalledWith(output, 2, 1)
      expect(f.renderer.xr.enabled).toBe(true)
      expect(f.renderer.autoClear).toBe(false)
      expect(f.renderer.sortObjects).toBe(false)
      expect(f.renderer.clippingPlanes).toBe(clippingPlanes)
      expect(f.renderer.shadowMap).toEqual({ autoUpdate: true, needsUpdate: true })
      expect(points.visible && tool.visible && f.large.visible).toBe(true)
      expect(hidden.visible).toBe(false)
      expect(new THREE.Vector3().setFromMatrixPosition(sky.matrixWorld)).toEqual(skyPosition)
      f.run(draw, true, true)
      expect(draw).toHaveBeenCalledOnce()
      expect(f.reflection.captures).toBe(1)
    } finally { output.dispose(); points.geometry.dispose(); (points.material as THREE.Material).dispose(); f.dispose() }
  })
})
