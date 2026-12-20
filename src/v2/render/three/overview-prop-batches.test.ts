import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience } from '@sceneweave/core'
import type { PropV2 } from '@sceneweave/core'
import { describe, expect, it, vi } from 'vitest'
import type { ThreeThemePack } from './architecture.js'
import { LampShadows } from './lamp-shadows.js'
import { LocalLights } from './local-lights.js'
import { OverviewPropBatches } from './overview-prop-batches.js'
import { makePackResolver } from './pack-context.js'
import type { PackResolver } from './pack-context.js'
import type { PropNode3D } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { attachSurfaceDetail } from './surface-detail.js'

function fixture(count = 3, resolvePack?: PackResolver, omitModels = false) {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  root.position.set(960_000, 2, -960_000)
  const terrain = new THREE.Group()
  root.add(terrain)
  scene.add(root)
  const definitions: PropV2[] = Array.from({ length: count }, (_, i) => ({
    id: `tree-${i}`, floorId: 'floor', name: 'Tree', category: i % 3 === 2 ? 'broadleaf-tree' : 'pine-tree',
    positionMm: { x: (i % 20) * 3000, y: 0 }, elevationMm: 0, sizeMm: { width: 3500, height: 5600, depth: 3200 },
    scale: 1.2, rotationDeg: i % 4 * 45, layer: 'canopy', visibility: 'public', modelSeed: 0,
  }))
  const tracker = new ResourceTracker()
  const originalGeometry = tracker.trackGeometry(new THREE.BoxGeometry(3.5, 5.6, 3.2))
  const originalMaterial = tracker.trackMaterial(new THREE.MeshStandardMaterial())
  const nodes = definitions.map((definition): PropNode3D => {
    const node: PropNode3D = Object.assign(new THREE.Group(), {
      userData: {
        entity: { kind: 'prop' as const, id: definition.id, name: definition.name, category: definition.category, tier: 'A' as const },
        footprintM: [4.2, 3.84] as [number, number],
        animators: [] as (() => void)[],
      },
    })
    node.position.set(definition.positionMm.x / 1000, 0, 0)
    node.scale.setScalar(1.2)
    node.rotation.y = -THREE.MathUtils.degToRad(definition.rotationDeg)
    const mesh = new THREE.Mesh(originalGeometry, originalMaterial)
    mesh.castShadow = mesh.receiveShadow = true
    node.add(mesh)
    root.add(node)
    return node
  })
  const props = new Map(nodes.map(node => [node.userData.entity.id, node]))
  const templates: THREE.Mesh[] = []
  type Models = NonNullable<ThreeThemePack['overviewModels']>
  const build = vi.fn<Models['build']>(() => {
    const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3).fill(1), 3))
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true }))
    templates.push(mesh)
    return mesh
  })
  const models: Models = { key: definition => definition.category, build }
  const excluded = new Set<THREE.Object3D>()
  const overview = new OverviewPropBatches(root, definitions, props, omitModels ? undefined : models, excluded, resolvePack)
  scene.add(overview.group)
  const camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 3000)
  const cameraAt = (distance: number) => {
    camera.position.set(root.position.x + 3, root.position.y + 2, root.position.z + distance)
    camera.lookAt(root.position.x + 3, root.position.y + 2, root.position.z)
  }
  return { scene, root, terrain, definitions, nodes, props, templates, build, excluded, originalGeometry, tracker, overview, camera, cameraAt }
}

describe('overview prop batches', () => {
  it.each(['surface', 'lamp first', 'surface first', 'custom source', 'replaced hook', 'custom render callback'])(
    'selects overview sources with %s', variant => {
      const { root, terrain, nodes, overview, camera, cameraAt, tracker } = fixture()
      const view = filterWorldForAudience(createBlankWorld(), 'gm')
      const lamps = new LampShadows(view, tracker, 0, new LocalLights(16))
      const source = (nodes[0].children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material
      if (variant === 'custom source') source.onBeforeCompile = shader => { shader.uniforms.custom = { value: 1 } }
      if (variant === 'custom render callback') source.onBeforeRender = vi.fn()
      if (variant === 'lamp first') lamps.attachMaterial(source)
      const detailed = attachSurfaceDetail(source, tracker, {
        kind: 'wood', elevationMm: 0, localGrain: 'y', recipe: { relief: .5, moss: .4, staining: .2, importedWeight: .2 },
      })
      for (const node of nodes) (node.children[0] as THREE.Mesh).material = detailed
      if (variant === 'surface first' || variant === 'custom source' || variant === 'replaced hook') lamps.attach(root)
      if (variant === 'replaced hook') {
        const builtin = detailed.onBeforeCompile
        detailed.onBeforeCompile = (program, renderer) => builtin.call(detailed, program, renderer)
      }
      try {
        cameraAt(1500)
        const draw = vi.fn(() => {
          expect(root.children).toEqual([terrain])
          expect(overview.group.children).toHaveLength(2)
        })
        const builtIn = ['surface', 'lamp first', 'surface first'].includes(variant)
        expect(overview.renderIfDistant(camera, 1600, draw)).toBe(builtIn)
        expect(draw).toHaveBeenCalledTimes(builtIn ? 1 : 0)
        expect(root.children).toEqual([terrain, ...nodes])
      } finally {
        overview.dispose()
        tracker.disposeAll()
      }
    },
  )

  it.each([false, true])('isolates matching overview keys by effective pack with omitted primary models %s', omitModels => {
    type Models = NonNullable<ThreeThemePack['overviewModels']>
    const makeModels = (color: string): Models => ({
      key: () => 'shared-key',
      build: vi.fn<Models['build']>((_three, key) => {
        expect(key).toBe('shared-key')
        const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(
          new Float32Array(geometry.getAttribute('position').count * 3).fill(1), 3))
        return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, vertexColors: true }))
      }),
    })
    const mainModels = makeModels('#337744'), foreignModels = makeModels('#775533')
    const main = { id: 'main-pack', overviewModels: mainModels } as ThreeThemePack
    const foreign = { id: 'foreign-pack', overviewModels: foreignModels } as ThreeThemePack
    const resolvePack = makePackResolver(main, new Map([[foreign.id, foreign]]))
    const { root, terrain, definitions, nodes, overview, build, camera, cameraAt, tracker } = fixture(3, resolvePack, omitModels)
    definitions[1].packId = foreign.id
    definitions[2].packId = 'missing-pack'
    const original = root.children
    try {
      cameraAt(1500)
      expect(overview.renderIfDistant(camera, 1600, () => {
        expect(root.children).toEqual([terrain])
        const batches = overview.group.children as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
        expect(batches.map(batch => batch.count)).toEqual([2, 1])
        expect(batches.map(batch => batch.material.color.getHexString())).toEqual(['337744', '775533'])
        expect(batches[0].geometry).not.toBe(batches[1].geometry)
        const pose = new THREE.Matrix4()
        batches[1].getMatrixAt(0, pose)
        const location = new THREE.Vector3().setFromMatrixPosition(pose).applyMatrix4(batches[1].matrixWorld)
        expect(location.distanceTo(nodes[1].getWorldPosition(new THREE.Vector3()))).toBeLessThan(0.000001)
      })).toBe(true)
      expect(root.children).toBe(original)
      expect(mainModels.build).toHaveBeenCalledExactlyOnceWith(THREE, 'shared-key')
      expect(foreignModels.build).toHaveBeenCalledExactlyOnceWith(THREE, 'shared-key')
      expect(build).not.toHaveBeenCalled()
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(true)
      expect(mainModels.build).toHaveBeenCalledTimes(1)
      expect(foreignModels.build).toHaveBeenCalledTimes(1)
    } finally {
      overview.dispose()
      tracker.disposeAll()
    }
  })

  it('builds a compact draw list on demand with fitted transforms and projected hysteresis', () => {
    const { root, terrain, definitions, nodes, build, overview, camera, cameraAt, tracker } = fixture()
    const original = root.children
    const draw = vi.fn()
    try {
      cameraAt(500)
      expect(overview.renderIfDistant(camera, 1600, draw)).toBe(false)
      expect(draw).not.toHaveBeenCalled()
      expect(build).not.toHaveBeenCalled()
      cameraAt(755)
      expect(overview.renderIfDistant(camera, 1600, draw)).toBe(false)
      cameraAt(1300)
      expect(overview.renderIfDistant(camera, 1600, () => {
        expect(root.children).toEqual([terrain])
        expect(nodes.every(node => node.parent === root && node.visible && node.layers.mask === 1)).toBe(true)
        expect(overview.group.visible).toBe(true)
        const batches = overview.group.children as THREE.InstancedMesh[]
        expect(batches.map(batch => batch.count)).toEqual([2, 1])
        const [batch] = batches
        expect(batch.castShadow && batch.receiveShadow).toBe(true)
        const instance = new THREE.Matrix4()
        batch.getMatrixAt(1, instance)
        const point = new THREE.Vector3(0.4, 0.7, -0.2)
        const expected = point.clone().multiply(new THREE.Vector3(
          definitions[1].sizeMm.width / 1000, definitions[1].sizeMm.height / 1000, definitions[1].sizeMm.depth / 1000,
        )).applyMatrix4(nodes[1].matrixWorld)
        expect(point.applyMatrix4(instance).applyMatrix4(batch.matrixWorld).distanceTo(expected)).toBeLessThan(0.000001)
        expect(new THREE.Raycaster().intersectObject(overview.group)).toEqual([])
      })).toBe(true)
      expect(root.children).toBe(original)
      expect(overview.group.visible).toBe(false)
      expect(root.getObjectByName('overview-prop-batches')).toBeUndefined()
      expect(build.mock.calls.map(([, key]) => key)).toEqual(['pine-tree', 'broadleaf-tree'])
      const batches = [...overview.group.children]
      cameraAt(755)
      expect(overview.renderIfDistant(camera, 1600, draw)).toBe(true)
      cameraAt(500)
      expect(overview.renderIfDistant(camera, 1600, draw)).toBe(false)
      expect(overview.renderIfDistant(camera, 800, draw)).toBe(true)
      expect(overview.group.children).toEqual(batches)
      expect(build).toHaveBeenCalledTimes(2)
    } finally {
      overview.dispose()
      tracker.disposeAll()
    }
  })

  it('preserves the distant forest across a manual stamp and undo, retaining the real mesh only while placed', () => {
    const { root, terrain, definitions, nodes, props, build, overview, camera, cameraAt, tracker } = fixture(30)
    cameraAt(1600)
    try {
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(true)
      const table = { ...definitions[0], id: 'table', modelSeed: undefined }
      const node = nodes[0].clone()
      props.set(table.id, node)
      root.add(node)
      expect(overview.keepAfterStamp([...definitions, { ...table, modelSeed: 1 }])).toBe(false)
      expect(overview.keepAfterStamp([...definitions, table])).toBe(true)
      expect(overview.renderIfDistant(camera, 1600, () => expect(root.children).toEqual([terrain, node]))).toBe(true)
      props.delete(table.id)
      node.removeFromParent()
      expect(overview.keepAfterStamp(definitions)).toBe(true)
      expect(overview.renderIfDistant(camera, 1600, () => expect(root.children).toEqual([terrain]))).toBe(true)
      expect(build).toHaveBeenCalledTimes(2)
      expect(overview.keepAfterStamp(definitions.toReversed())).toBe(false)
    } finally {
      overview.dispose()
      tracker.disposeAll()
    }
  })

  it('refits moved trees after commit and undo without retaining stale instance transforms', () => {
    const { root, definitions, nodes, overview, camera, cameraAt, tracker } = fixture()
    cameraAt(1300)
    const check = () => {
      expect(overview.renderIfDistant(camera, 1600, () => {
        const batch = overview.group.children[0] as THREE.InstancedMesh
        const pose = new THREE.Matrix4()
        batch.getMatrixAt(1, pose)
        const point = new THREE.Vector3().setFromMatrixPosition(pose).applyMatrix4(batch.matrixWorld)
        expect(point.x - root.position.x).toBeCloseTo(nodes[1].position.x, 5)
      })).toBe(true)
    }
    try {
      check()
      const initial = nodes[1].position.x
      nodes[1].position.x += 4
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(false)
      overview.refit(definitions.map((p, i) => i === 1 ? { ...p, positionMm: { x: nodes[1].position.x * 1000, y: 0 } } : p))
      check()
      nodes[1].position.x = initial
      overview.refit(definitions)
      check()
    } finally {
      overview.dispose()
      tracker.disposeAll()
    }
  })

  it('keeps a few unapproved, luminous or custom props and handles a late static model swap', () => {
    const { root, definitions, nodes, excluded, originalGeometry, overview, build, camera, cameraAt, tracker } = fixture(30)
    const original = root.children
    try {
      definitions[4].tint = '#33aa22'
      definitions[5].modelAssetId = 'custom-model'
      excluded.add(nodes[6])
      cameraAt(1600)
      const visible = () => expect(root.children).toEqual([original[0], ...nodes.slice(4, 7)])
      expect(overview.renderIfDistant(camera, 1600, visible)).toBe(true)
      const replacements = [...overview.group.children]
      const replacement = nodes[2].children[0].clone()
      nodes[2].clear().add(replacement)
      expect(overview.renderIfDistant(camera, 1600, visible)).toBe(true)
      expect(overview.group.children).toEqual(replacements)
      expect(build).toHaveBeenCalledTimes(2)

      const light = new THREE.PointLight('#ffddbb', 1)
      nodes[3].add(light)
      // Four unmatched props exceed the allowance in this 30-item view.
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(false)
      expect(root.children).toBe(original)
      light.removeFromParent()
      light.dispose()
      expect(overview.renderIfDistant(camera, 1600, visible)).toBe(true)
      const sourceDispose = vi.spyOn(originalGeometry, 'dispose')
      overview.invalidate()
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(false)
      expect(overview.group.children).toEqual([])
      expect(sourceDispose).not.toHaveBeenCalled()
    } finally {
      overview.dispose()
      tracker.disposeAll()
    }
  })

  it('restores the original draw list after a draw error and leaves animated and moved props to the original render', () => {
    const { root, nodes, templates, overview, camera, cameraAt, tracker } = fixture()
    const original = root.children
    try {
      cameraAt(1500)
      expect(() => overview.renderIfDistant(camera, 1600, () => { throw new Error('overview draw error') })).toThrow('overview draw error')
      expect(root.children).toBe(original)
      expect(overview.group.visible).toBe(false)
      expect(nodes.every(node => node.parent === root)).toBe(true)
      nodes[1].userData.animators.push(() => {})
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(false)
      nodes[1].userData.animators.pop()
      nodes[1].position.x += 1
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(false)
      const resource = vi.spyOn(templates[0].geometry, 'dispose')
      const batch = overview.group.children[0] as THREE.InstancedMesh
      const instance = vi.spyOn(batch, 'dispose')
      overview.dispose()
      expect(resource).toHaveBeenCalledOnce()
      expect(instance).toHaveBeenCalledOnce()
      expect(overview.group.parent).toBeNull()
    } finally {
      overview.dispose()
      tracker.disposeAll()
    }
  })

  it('disposes an incomplete template build and keeps the original sources for future draws', () => {
    const { root, build, overview, camera, cameraAt, tracker } = fixture()
    const original = root.children
    const template = build.getMockImplementation()!(THREE, 'pine-tree') as THREE.Mesh
    const release = vi.spyOn(template.geometry, 'dispose')
    build.mockReturnValueOnce(template).mockReturnValueOnce(null)
    try {
      cameraAt(1500)
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(false)
      expect(root.children).toBe(original)
      expect(overview.group.children).toEqual([])
      expect(release).toHaveBeenCalledOnce()
      expect(overview.renderIfDistant(camera, 1600, vi.fn())).toBe(false)
      expect(build).toHaveBeenCalledTimes(2)
    } finally {
      overview.dispose()
      tracker.disposeAll()
    }
  })
})
