import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, defaultPlanViewSliceConfig, filterSceneForAudience, resolvePlanViewSlice, WorldStore,
  type WorldViewV2 } from '@sceneweave/core'
import { finishBuild } from './build-steps.js'
import { floorRenderRoots, mountFloor, disposeFloor } from './floor-mount.js'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { configureOptics, opticalUniforms } from './medium-optics.js'
import { configureSky, skyUniforms } from './medium-sky.js'
import { planSectionGeometry, planSliceForView, PlanSliceResources } from './plan-view-slice.js'

describe('orthographic slice', () => {
  it('caps rock with upward opaque triangles and leaves holes open', () => {
    const ring = (a: number, b: number) => [{ x: a, y: a }, { x: b, y: a }, { x: b, y: b }, { x: a, y: b }, { x: a, y: a }]
    const geometry = planSectionGeometry([[ring(0, 10_000), ring(4_000, 6_000)]], -1500)!
    const material = new THREE.MeshStandardMaterial()
    const cap = new THREE.Mesh(geometry, material)
    const ray = new THREE.Raycaster(new THREE.Vector3(2, 3, 2), new THREE.Vector3(0, -1, 0))
    try {
      const hit = ray.intersectObject(cap)[0]
      expect(hit.point.y).toBe(-1.5)
      expect(hit.face?.normal.y).toBeCloseTo(1)
      ray.ray.origin.set(5, 3, 5)
      expect(ray.intersectObject(cap)).toEqual([])
    } finally {
      geometry.dispose()
      material.dispose()
    }
  })

  it('scopes floor roots, proxies, lamps and shared volumes together and restores them after a failed draw', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 12_000, heightMm: 12_000 }))
    const upperId = store.addFloor({ name: 'upper', elevationMm: 20_000, terrainDomain: 'none' })!
    const scene = filterSceneForAudience(store.getSnapshot(), 'player')
    const pack = createFantasyMedievalPack()
    const load = (view: WorldViewV2) => finishBuild(mountFloor(view, pack, 'balanced', 'blend-2d', [], {}))
    const lower = load(scene.floors[0]), upper = load(scene.floors[1])
    const display = new THREE.Scene(), resources = new PlanSliceResources()
    const privacy = (floorId: string) => {
      const volume = new THREE.Group()
      volume.userData.privacyMask = true
      volume.userData.planFloorId = floorId
      upper.group.add(volume)
      return volume
    }
    const lowerMask = privacy(lower.view.floor.id), upperMask = privacy(upperId)
    const roof = vi.spyOn(lower.surfaces.architecture, 'applyRoofMode')
    const originalOrder = upper.group.children.slice()
    const roots = floorRenderRoots(upper)
    display.add(...floorRenderRoots(lower), ...roots)
    const renderer = { localClippingEnabled: false } as THREE.WebGLRenderer
    try {
      const slice = resolvePlanViewSlice(scene, upperId, { ...defaultPlanViewSliceConfig(), elevationMm: 3000 })
      const frame = resources.frame(slice, upper, [lower])
      expect(planSliceForView(slice, { ...upper.view, audience: 'gm' })).toBeUndefined()
      expect(frame.bounds.max.y).toBeLessThan(20)
      expect(frame.ownsVisibleLight(upper.group)).toBe(false)
      expect(frame.ownsVisibleLight(lower.group)).toBe(true)
      expect(() => frame.render(display, renderer, new THREE.Color(), [], () => {
        expect(roof).toHaveBeenLastCalledWith('cutaway', expect.any(THREE.Vector3), 1)
        const visible: THREE.Object3D[] = []
        display.traverseVisible(node => visible.push(node))
        expect(roots.every(root => !root.visible)).toBe(true)
        expect(visible).toContain(lowerMask)
        expect(visible).not.toContain(upperMask)
        throw new Error('interrupted draw')
      }, 'cutaway', new THREE.Vector3(5, 8, 5))).toThrow('interrupted draw')
      expect(roof).toHaveBeenLastCalledWith('exterior', expect.any(THREE.Vector3), 1)
      expect(roots.every(root => root.visible)).toBe(true)
      expect(upper.group.children).toEqual(originalOrder)
      expect(renderer.localClippingEnabled).toBe(false)

      const overview = resolvePlanViewSlice(scene, upperId)
      const whole = resources.frame(overview, upper, [lower])
      expect(whole.fadedLayers.map(layer => layer.floorId)).toEqual([lower.view.floor.id])
      whole.render(display, renderer, new THREE.Color(), [], () => {
        expect(whole.bounds.max.y).toBeGreaterThanOrEqual(20)
        whole.drawLayer(display, lower.view.floor.id, () => {
          const visible: THREE.Object3D[] = []
          display.traverseVisible(node => visible.push(node))
          expect(visible).toContain(lower.group)
          expect(visible).toContain(lowerMask)
          expect(visible).not.toContain(upper.group)
          expect(visible).not.toContain(upperMask)
        })
      })
    } finally {
      resources.dispose()
      disposeFloor(upper)
      disposeFloor(lower)
      pack.disposeTextures()
    }
  })

  it('keeps underwater transport while removing the ocean boundary and filtering low clouds', () => {
    const environment = { ...createBlankWorld().environment, globalWaterLevelMm: 34_000,
      sky: { lowClouds: [{ baseElevationMm: 25_000, thicknessMm: 6000, opacity: .7 }] } }
    const optical = opticalUniforms(), sky = skyUniforms()
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .05, 30), sun = new THREE.DirectionalLight()
    const color = new THREE.Color()
    configureOptics(optical, environment, [], camera, 32, 32, sun, 0, color, null, false)
    expect(optical.swWaterlineVisible.value).toBe(false)
    expect(optical.swOcean.value.toArray().slice(0, 2)).toEqual([1, 34])
    configureSky(sky, environment, 1, [])
    expect(sky.swCloudStrength.value.x).toBe(0)
    configureSky(sky, environment)
    expect(sky.swCloudLayers.value[0].toArray().slice(0, 2)).toEqual([25, 6])
    expect(sky.swCloudStrength.value.x).toBe(.7)
    configureOptics(optical, environment, [], camera, 32, 32, sun, 0, color, null)
    expect(optical.swWaterlineVisible.value).toBe(true)
  })
})
