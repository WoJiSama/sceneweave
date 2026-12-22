import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, WorldStore } from '@sceneweave/core'
import { compileSpatialQuery, prepareSpatialScene } from '@sceneweave/terrain'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { cancelBuild, finishBuild } from './build-steps.js'
import { EnvironmentAtlas } from './environment-atlas.js'
import { LampShadows } from './lamp-shadows.js'
import { ResourceTracker } from './resource-tracker.js'
import { WorldComposition } from './world-composition.js'

const p = (x: number, y: number) => ({ x, y })
const rect = (a: number, b: number, c: number, d: number) => [p(a, b), p(c, b), p(c, d), p(a, d)]

function fixture() {
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
  doc.environment.landscape = { baseFloorId: 'ground' }
  const store = new WorldStore(doc)
  const floorId = store.addFloor({ name: '悬空工坊', elevationMm: 22000, terrainDomain: 'patches' })!
  store.addRoom({ floorId, polygonMm: rect(3500, 3000, 8500, 7100), elevationMm: 22000, visibility: 'public' })
  store.addLight({ floorId, positionMm: p(4600, 4500), elevationMm: 24300, color: '#ffcf75', intensity: 2, radiusMm: 4700, visibility: 'public' })
  store.addPrivacyMask({ floorId, polygonMm: rect(2100, 6500, 3000, 7400), bottomElevationMm: 22000, topElevationMm: 24000 })
  store.addPropsBatch(Array.from({ length: 12 }, (_, i) => ({
    floorId, positionMm: p(1800 + i * 700, 1700), elevationMm: 22000, category: 'pine-tree' as const,
    layer: 'canopy' as const, name: 'pine', sizeMm: { width: 950, depth: 950, height: 2500 },
    rotationDeg: 0, visibility: 'public' as const,
  })))
  const source = store.getSnapshot()
  const published = { ...source, terrainAreas: [...source.terrainAreas, { ...source.terrainAreas[0],
    floorId, id: 'ledge', polygonMm: rect(1300, 1100, 11000, 8900), elevationMm: 22000,
    groundSupport: { mode: 'floating' as const, rootDensity: 0 } }] }
  return prepareSpatialScene(filterSceneForAudience(published, 'player'))
}

describe('fully opaque world composition', () => {
  it('keeps the absolute elevations, roofs, shadows and authoritative prop hierarchy through a batched draw', () => {
    const scene = fixture(), world = new WorldComposition(), pack = createFantasyMedievalPack()
    const shared = new ResourceTracker(), lamps = new LampShadows(scene.floors[0], shared)
    const atlas = new EnvironmentAtlas(), camera = new THREE.PerspectiveCamera(62, 1.4, .04, 1500)
    camera.position.set(5, 24, 14)
    camera.lookAt(5, 23, 4)
    const steps = world.build(scene.floors, pack, 'balanced', 'blend-2d', lamps)
    try {
      steps.next()
      expect(world.group.visible).toBe(false)
      finishBuild(steps)
      expect(world.group.visible).toBe(true)
      expect(world.group.getObjectByName('distant-landscape')).toBeTruthy()
      expect(world.bounds.max.x).toBeLessThan(20)
      expect(world.bounds.max.y).toBeGreaterThan(24)
      expect(world.group.getObjectByName('diorama-plinth')).toBeUndefined()
      expect(world.group.getObjectByName('player-privacy-mask')).toBeUndefined()
      expect(world.group.getObjectByName('gm-light-proxies')).toBeUndefined()
      expect(world.group.getObjectsByProperty('isLight', true)).toHaveLength(0)
      expect(world.terrains).toHaveLength(2)
      expect(world.architectures).toHaveLength(2)
      expect(world.surfaces).toHaveLength(2)
      expect(world.propCount).toBe(12)
      expect(world.lights.find(l => l.id.startsWith('light/'))?.offset.y).toBe(24.3)
      const top = world.group.children.filter(g => g.name === 'world-floor')[1]
      const fromBelow = new THREE.Raycaster(new THREE.Vector3(5, 20, 5), new THREE.Vector3(0, 1, 0))
      const ceiling = fromBelow.intersectObject(top.getObjectByName('room-floor')!)[0]
      expect(ceiling.point.y).toBeCloseTo(22.008)
      const roof = top.getObjectByName('roof')!
      expect(roof.visible).toBe(true)
      const rock = top.getObjectByName('floating-rock') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      expect(rock.material.opacity).toBe(1)
      expect(rock.material.transparent).toBe(false)
      expect(rock.castShadow).toBe(true)
      const before = top.children.slice()
      const proxies = world.group.children.filter(c => c.userData.exportExclude)
      expect(proxies.every(g => !g.visible)).toBe(true)
      world.update(camera, { quality: 'balanced', fast: false, purpose: 'viewport', generation: 1, allowNeighbourSamples: true,
        allowReflection: true, elapsed: 1, heightPx: 720, widthPx: 1000 }, new THREE.Vector2(1, 0), 60,
        atlas, compileSpatialQuery(scene), .016)
      const draw = vi.fn(() => expect(proxies.some(g => g.visible)).toBe(true))
      world.render(draw)
      expect(draw).toHaveBeenCalledOnce()
      expect(proxies.every(g => !g.visible)).toBe(true)
      expect(top.children).toEqual(before)
      expect(() => world.render(() => { throw new Error('cancel frame') })).toThrow('cancel frame')
      expect(top.children).toEqual(before)
      expect(proxies.every(g => !g.visible)).toBe(true)
    } finally {
      world.dispose()
      shared.disposeAll()
      atlas.dispose()
      pack.disposeTextures?.()
    }
    expect(world.tracker.isDisposed()).toBe(true)
    expect(world.group.children).toHaveLength(0)
  })

  it('cancels incomplete builds, fails closed on mixed audiences and retires a completed tracker only once', () => {
    const scene = fixture(), pack = createFantasyMedievalPack()
    try {
      const aborted = new WorldComposition()
      const steps = aborted.build(scene.floors, pack, 'high', 'blend-2d')
      steps.next()
      cancelBuild(steps)
      expect(aborted.tracker.isDisposed()).toBe(true)
      expect(aborted.group.visible).toBe(false)
      const mixed = new WorldComposition()
      expect(() => finishBuild(mixed.build([scene.floors[0], { ...scene.floors[1], audience: 'gm' }], pack, 'high', 'blend-2d')))
        .toThrow(/受众/)
      expect(mixed.tracker.isDisposed()).toBe(true)
      const complete = new WorldComposition()
      finishBuild(complete.build([scene.floors[1]], pack, 'balanced', 'blend-2d'))
      const retire = vi.fn((tracker: ResourceTracker) => tracker.disposeAll())
      complete.dispose(retire)
      complete.dispose(retire)
      const retired = retire.mock.calls.map(([tracker]) => tracker)
      expect(retired).toHaveLength(4)
      expect(new Set(retired).size).toBe(4)
      expect(retired.every(owner => owner.isDisposed())).toBe(true)
    } finally {
      pack.disposeTextures?.()
    }
  })
})
