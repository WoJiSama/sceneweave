import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type TerrainAreaV2 } from '@sceneweave/core'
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
