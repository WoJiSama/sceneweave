import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, type PropV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { compileColliders } from '@sceneweave/terrain'
import { describe, expect, it, vi } from 'vitest'
import { buildPropNode } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'

const doc = createBlankWorld({ theme: 'outdoor', widthMm: 10000, heightMm: 10000 })
const floorId = doc.floors[0].id
const pack = createFantasyMedievalPack()
const make = (id: string, x: number, y: number, rotationDeg = 0, extra: Partial<PropV2> = {}): PropV2 => ({
  id, floorId, name: id, positionMm: { x, y }, elevationMm: 0, rotationDeg, category: 'generic', layer: 'object',
  visibility: 'public', moduleKind: 'counter', sizeMm: { width: 1600, depth: 550, height: 1050 }, ...extra,
})

describe('relation model rendering', () => {
  it('removes connected end panels and produces one correctly wound, raycastable corner', () => {
    const view = filterWorldForAudience({ ...doc, relations: { enabled: true },
      props: [make('a', 2600, 3500), make('b', 3400, 4300, 90)] }, 'gm')
    const tracker = new ResourceTracker()
    try {
      const models = view.props.map(prop => buildPropNode(prop, view, pack, tracker, 'high'))
      const corner = models.flatMap(model => model.getObjectsByProperty('name', 'module-corner'))
      expect(corner).toHaveLength(1)
      expect(models.flatMap(model => model.getObjectsByProperty('name', 'module-end-panel'))).toHaveLength(2)
      const mesh = corner[0] as THREE.Mesh<THREE.BufferGeometry>
      const scene = new THREE.Group().add(...models)
      scene.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(3.52, 3, 3.39), new THREE.Vector3(0, -1, 0))
      expect(ray.intersectObject(scene).some(intersection => intersection.object === mesh)).toBe(true)
      expect(mesh.geometry.attributes.normal.array.some(normal => normal > .99)).toBe(true)
      expect(mesh.geometry.attributes.uv.count).toBe(mesh.geometry.attributes.position.count)
      expect(mesh.userData.relationKey).toContain('prop-joint')
      expect(mesh.geometry.index?.count).toBe(24)
      const collision = compileColliders(view).filter(box => box.tag === 'prop')
      expect(collision).toHaveLength(3)
      expect(collision.some(box => box.id === 'prop:a:splice-1' && box.minX < 3.4 && box.maxX > 3.4)).toBe(true)
      expect(doc.props).toHaveLength(0)
    } finally { tracker.disposeAll() }
  })

  it('keeps standalone geometry for older worlds and all user models', () => {
    const source = make('old', 3000, 4000, 0, { category: 'counter-kitchen', moduleKind: undefined })
    const view = filterWorldForAudience({ ...doc, props: [source] }, 'gm')
    const tracker = new ResourceTracker()
    try {
      const object = buildPropNode(view.props[0], view, pack, tracker, 'balanced')
      expect(object.getObjectByName('prop-module-counter')).toBeUndefined()
      const explicit = { ...view.props[0], moduleKind: 'counter' as const, textureAssetId: 'external-drawing' }
      expect(buildPropNode(explicit, view, pack, tracker, 'balanced').getObjectByName('prop-module-counter')).toBeUndefined()
    } finally { tracker.disposeAll() }
  })

  it.each(['detailed', 'plain'] as const)('releases replaced %s module materials after 80 tint edits', mode => {
    const view = filterWorldForAudience({ ...doc, relations: { enabled: true }, props: [
      make('counter', 2600, 3500, 0, { tint: '#ac1100' }), make('neighbor', 4200, 3500),
    ] }, 'gm')
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const themed = mode === 'detailed' ? pack : { ...pack, renderRecipe: undefined }
    const build = (prop: (typeof view.props)[number]) => buildPropNode(prop, view, themed, tracker, 'high')
    const surface = (node: THREE.Object3D) => (node.getObjectByName('module-surface') as THREE.Mesh).material as THREE.MeshStandardMaterial
    try {
      const [source, neighbor] = view.props
      let counter = build(source)
      root.add(counter, build(neighbor))
      const firstMaterial = surface(counter)
      const disposed = vi.fn()
      firstMaterial.addEventListener('dispose', disposed)
      const baseline = tracker.getStats()

      const recolor = (tint: string) => {
        const former = counter
        counter = build({ ...source, tint })
        root.add(counter)
        root.remove(former)
        tracker.disposeDetached([former], root)
        expect(surface(counter).color.getHexString()).toBe(tint.slice(1))
        expect(tracker.getStats()).toEqual(baseline)
      }
      for (let i = 0; i < 80; i++) recolor(`#ae55${(i + 10).toString(16).padStart(2, '0')}`)
      recolor('#ac1100')

      expect(disposed).toHaveBeenCalledOnce()
      expect(surface(counter)).not.toBe(firstMaterial)
    } finally { tracker.disposeAll() }
  })

  it('emits one light at the mounted fixture and preserves the pinned pose', () => {
    const source = make('light', 6300, 5200, 20, { moduleKind: 'lamp', glow: { intensity: 3.5, radiusMm: 6000, color: '#ff9955', flicker: .3 } })
    const wall = { id: 'wall', floorId, startMm: { x: 2000, y: 5000 }, endMm: { x: 8400, y: 5000 }, elevationMm: 0,
      thicknessMm: 190, heightMm: 2500, style: 'tavern-masonry' as const, roomIds: [], blocksMovement: true, blocksSight: true, openings: [] }
    const view = filterWorldForAudience({ ...doc, props: [source], walls: [wall], relations: { enabled: true } }, 'gm')
    const effective = view.props[0], tracker = new ResourceTracker(), addLight = vi.fn()
    try {
      const group = buildPropNode(effective, view, pack, tracker, 'high', addLight)
      expect(group.getObjectByName('lamp-wall-plate')).toBeDefined()
      expect(addLight).toHaveBeenCalledTimes(1)
      const [, emitted] = addLight.mock.calls[0]
      const actual = group.localToWorld(new THREE.Vector3(emitted.x, emitted.y, emitted.z))
      const expected = effective.mount?.lightPositionMm
      expect(expected).toBeDefined()
      expect(actual.toArray()).toEqual([expected!.x / 1000, expected!.elevationMm / 1000, expected!.y / 1000].map(value => expect.closeTo(value, 6)))
      expect(emitted).toMatchObject({ intensity: 3.5, color: '#ff9955', flicker: .3, distance: 6 })
      const collision = compileColliders(view).find(box => box.id === 'prop:light')
      expect(collision?.minY).toBeCloseTo(effective.elevationMm / 1000, 5)
      const pinned = { ...effective, mount: undefined, pinnedMount: 'wall' as const, autoMount: false }
      const frozen = buildPropNode(pinned, view, pack, tracker, 'high', addLight)
      expect(frozen.position.toArray()).toEqual(group.position.toArray())
      expect(frozen.getObjectByName('lamp-wall-plate')).toBeDefined()
      expect(addLight).toHaveBeenCalledTimes(2)
      const dark = buildPropNode({ ...effective, glow: null }, view, pack, tracker, 'high', addLight)
      expect(dark.getObjectByName('module-lamp-core')).toBeDefined()
      expect(addLight).toHaveBeenCalledTimes(2)
    } finally { tracker.disposeAll() }
  })
})
