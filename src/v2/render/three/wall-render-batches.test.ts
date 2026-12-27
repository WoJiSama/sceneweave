import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { hideNamedChildren, mountEmbeddedOpeningGlb, waitForArchitectureDetails } from './arch-assets.js'
import { createBlankWorld, filterWorldForAudience, type OpeningV2, type WallV2 } from '@sceneweave/core'
import { buildArchitecture, type ThreeThemePack } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'
import { WallRenderBatches } from './wall-render-batches.js'
import { copyWallVertices } from './wall-region-batches.js'

const trackers: ResourceTracker[] = []
const mounted: WallRenderBatches[] = []

afterEach(() => {
  for (const batches of mounted.splice(0)) batches.dispose()
  for (const tracker of trackers.splice(0)) tracker.disposeAll()
})

it('matches Three position and normal transforms within a packed wall range, including zero normals', () => {
  const source = new THREE.BufferGeometry(), target = new THREE.BufferGeometry()
  source.setAttribute('position', new THREE.Float32BufferAttribute([2, -3, 1, 0, 0, 0, -1, 4, 0.3], 3))
  source.setAttribute('normal', new THREE.Float32BufferAttribute([1, -2, 3, 0, 0, 0, -0.6, 0.8, 0], 3))
  const matrix = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.42, 0.6, -1.2))
    .scale(new THREE.Vector3(2.1, 0.35, 1)).setPosition(4, 7, -0.16)
  const reference = source.clone().applyMatrix4(matrix)
  for (const name of ['position', 'normal']) target.setAttribute(name, new THREE.BufferAttribute(new Float32Array(15).fill(-10), 3))
  expect(copyWallVertices(source, matrix, target, 1)).toBe(4)
  for (const name of ['position', 'normal']) {
    expect([...target.getAttribute(name).array]).toEqual([-10, -10, -10, ...reference.getAttribute(name).array, -10, -10, -10])
  }
  source.dispose()
  reference.dispose()
  target.dispose()
})

function fixture(count: number, openings = true) {
  const root = new THREE.Group()
  const scene = new THREE.Scene().add(root)
  const tracker = new ResourceTracker()
  trackers.push(tracker)
  const stone = new THREE.MeshStandardMaterial({ color: '#dcc998' })
  const timber = new THREE.MeshStandardMaterial({ color: '#94582f' })
  const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.6 })
  const walls = Array.from({ length: count }, (_, index) => {
    const group = new THREE.Group()
    group.name = 'wall'
    group.position.set(1_000_000 + index * 1.5, 0.4, -1_000_000 + index % 8 * 5)
    group.rotation.y = index * Math.PI / 4
    root.add(group)
    const slab = new THREE.Mesh(new THREE.BoxGeometry(5, 3, 0.25), stone)
    slab.position.set(2.5, 1.5, 0)
    slab.castShadow = slab.receiveShadow = true
    group.add(slab)
    let pane: THREE.Mesh | undefined
    if (openings) {
      const frame = new THREE.Group()
      frame.position.set(1, 1, 0)
      group.add(frame)
      for (const x of [0.5, 1.5]) {
        const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.8, 0.24), timber)
        jamb.position.x = x
        jamb.castShadow = jamb.receiveShadow = true
        frame.add(jamb)
      }
      pane = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.8, 0.02), glass)
      pane.position.x = 1
      frame.add(pane)
    }
    return { group, slab, pane }
  })
  if (!openings) glass.dispose()
  const mount = () => {
    tracker.trackObject(root)
    const batches = new WallRenderBatches(root, tracker)
    mounted.push(batches)
    scene.add(batches.group)
    scene.updateMatrixWorld()
    return batches
  }
  return { root, scene, tracker, walls, mount }
}

it('rechecks shared finishes and attribute references on each draw without a version bump', () => {
  const { walls, mount } = fixture(3)
  const batches = mount()
  const material = walls[0].slab.material
  const current = () => {
    let masks: number[] = []
    batches.render(() => { masks = walls.map(({ slab }) => slab.layers.mask) })
    expect(walls.map(({ slab }) => slab.layers.mask)).toEqual([1, 1, 1])
    return masks
  }
  expect(current()).toEqual([0, 0, 0])
  material.transparent = true
  expect(current()).toEqual([1, 1, 1])
  material.transparent = false
  walls[1].slab.geometry.setAttribute('normal', walls[1].slab.geometry.attributes.normal.clone())
  expect(current()).toEqual([0, 1, 0])
})

function visibleInstances(batches: WallRenderBatches): THREE.InstancedMesh[] {
  return batches.group.children.filter(child => child.visible && child instanceof THREE.InstancedMesh) as THREE.InstancedMesh[]
}

function variedLayoutFixture() {
  const doc = createBlankWorld({ theme: 'indoor', widthMm: 110_000, heightMm: 40_000 })
  const view = filterWorldForAudience(doc, 'gm')
  const walls: WallV2[] = Array.from({ length: 16 }, (_, i) => {
    const id = `facade-${i}`
    const x = i < 8 ? 0 : 96_000
    const z = i % 8 * 5_000
    const opening = (kind: OpeningV2['kind'], centerOffsetMm: number, widthMm: number, sillMm: number, heightMm: number): OpeningV2 => ({
      id: `${id}-${kind}`, wallId: id, kind, centerOffsetMm, widthMm, sillMm, heightMm,
      state: kind === 'door' && i % 2 ? 'open' : 'closed', locked: false, secret: false, revealed: false,
    })
    return {
      id, floorId: view.floor.id, startMm: { x, y: z }, endMm: { x: x + 6400 + i * 130, y: z + i % 2 * 400 },
      thicknessMm: 240, heightMm: 2800, elevationMm: 500, style: 'plaster-timber', roomIds: [],
      blocksSight: true, blocksMovement: true,
      openings: [opening('door', 1000 + i * 80, 950, 0, 2100), opening('window', 4900 - i * 90, 1050, 920, 1150)],
    }
  })
  const surface = { color: '#958066', roughness: 0.86, metalness: 0, repeatMeters: [1.75, 2.3] as [number, number] }
  const pack: ThreeThemePack = {
    id: 'fixture', name: 'Fixture', description: 'Headless wall material fixture',
    getAtmosphere: () => ({
      lighting: {
        skyTop: '#636e8b', skyHorizon: '#aeb7be', skyBottom: '#3e4149', fogColor: '#929aa3', fogNearM: 20, fogFarM: 65,
        sunColor: '#ffdbad', sunIntensity: 2, sunPosition: [5, 7, 3],
        hemiSkyColor: '#babdd7', hemiGroundColor: '#6f5b4f', hemiIntensity: 1.1,
        ambientColor: '#ccc4bc', ambientIntensity: 0.2, exposure: 1,
        windowEmissiveColor: '#ffaf64', windowEmissiveIntensity: 0.68, pointLightMultiplier: 1,
      },
      weather: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#eeeeff' },
    }),
    getSurfaceMaterial: () => surface,
    getRoofMaterial: () => surface,
    getWallMaterials: () => ({ exterior: surface, interior: surface, cap: surface, trimColor: '#725740' }),
    buildProp: () => null,
    disposeTextures() {},
  }
  const tracker = new ResourceTracker()
  trackers.push(tracker)
  const { group } = buildArchitecture({ ...view, walls }, pack, tracker)
  group.position.set(960_000, 0, -960_000)
  const scene = new THREE.Scene().add(group)
  const batches = new WallRenderBatches(group, tracker)
  mounted.push(batches)
  scene.add(batches.group)
  scene.updateMatrixWorld()
  return { batches, group, scene, tracker }
}

type DrawMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material[]>

function visibleRegions(batches: WallRenderBatches): DrawMesh[] {
  return batches.group.children.filter(child => child.visible && child.name === 'render-wall-region') as DrawMesh[]
}

it('never exposes incomplete wall batches or hides original sources between build steps', () => {
  const { walls, mount } = fixture(48)
  const batches = mount()
  const initial = batches.group.children.slice()
  const viewport = { camera: new THREE.PerspectiveCamera(), viewportHeight: 720 }
  const pending = batches.prepareFast(viewport)
  expect(pending.next().done).toBe(false)
  batches.invalidateFast()
  for (const _step of pending) expect(batches.group.children).toEqual(initial)
  expect(batches.group.children).toEqual(initial)
  for (const _step of batches.prepareFast(viewport)) {
    expect(walls.every(({ slab }) => slab.layers.mask === 1)).toBe(true)
    expect(batches.group.children.every(node => !node.visible)).toBe(true)
  }
  batches.render(() => {
    expect(walls.every(({ slab }) => slab.layers.mask === 0)).toBe(true)
    expect(visibleInstances(batches).length).toBeGreaterThan(0)
  }, true, true, viewport)
  expect(walls.every(({ slab }) => slab.layers.mask === 1)).toBe(true)
})

it('keeps the street proxy after a pending door model hides its fallback geometry', async () => {
  const { walls, tracker, mount, scene } = fixture(24)
  walls.forEach(({ slab }, i) => slab.geometry.scale(1 + i / 50, 1, 1))
  const frame = walls[0].pane!.parent!
  frame.children[0].name = 'wood-door'
  const sceneModel = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()))
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue({ scene: sceneModel } as GLTF)
  try {
    mountEmbeddedOpeningGlb(frame, { id: 'wood', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,Z2xURg==' },
      'embedded-door-model', tracker, () => hideNamedChildren(frame, new Set(['wood-door'])))
    const batches = mount()
    const draw = () => batches.render(() => {
      expect(walls.every(({ slab }) => slab.layers.mask === 0)).toBe(true)
      expect(visibleRegions(batches).length + visibleInstances(batches).length).toBeGreaterThan(0)
    }, true, true)
    draw()
    await waitForArchitectureDetails(frame)
    scene.updateMatrixWorld()
    expect(frame.children[0].visible).toBe(false)
    expect(frame.getObjectByName('embedded-door-model')).toBe(sceneModel)
    draw()
  } finally { load.mockRestore() }
})

function wallDraws(scene: THREE.Scene) {
  let count = 0
  const indices = new Map<THREE.Material, number>()
  scene.traverseVisible(node => {
    if (!(node instanceof THREE.Mesh) || node.layers.mask !== 1) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    const sections = Array.isArray(node.material) ? node.geometry.groups : [{ count: node.geometry.index!.count, materialIndex: 0 }]
    for (const { count: length, materialIndex = 0 } of sections) {
      const material = materials[materialIndex]
      if (!material.visible) continue
      count++
      indices.set(material, (indices.get(material) ?? 0) + length)
    }
  })
  return { count, indices }
}

function expectMemberGeometry(region: DrawMesh, single: DrawMesh, offset: number) {
  const regionPosition = region.geometry.getAttribute('position')
  const regionNormal = region.geometry.getAttribute('normal')
  const regionUv = region.geometry.getAttribute('uv')
  const memberPosition = single.geometry.getAttribute('position')
  const memberNormal = single.geometry.getAttribute('normal')
  const memberUv = single.geometry.getAttribute('uv')
  const actual = new THREE.Vector3(), expected = new THREE.Vector3()
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(single.matrixWorld)
  let positionError = 0, normalError = 0
  for (let vertex = 0; vertex < memberPosition.count; vertex++) {
    const i = offset + vertex
    actual.fromBufferAttribute(regionPosition, i).applyMatrix4(region.matrixWorld)
    expected.fromBufferAttribute(memberPosition, vertex).applyMatrix4(single.matrixWorld)
    positionError = Math.max(positionError, actual.distanceTo(expected))
    actual.fromBufferAttribute(regionNormal, i)
    expected.fromBufferAttribute(memberNormal, vertex).applyNormalMatrix(normalMatrix)
    normalError = Math.max(normalError, actual.distanceTo(expected))
    expect([regionUv.getX(i), regionUv.getY(i)]).toEqual([memberUv.getX(vertex), memberUv.getY(vertex)])
  }
  expect(positionError).toBeLessThan(0.000003)
  expect(normalError).toBeLessThan(0.000001)
}

describe('fast wall rendering', () => {
  it('shares wall-local geometry and updates only instance matrices as walls shorten', () => {
    const { scene, root, walls, mount } = fixture(120)
    const batches = mount()
    const first = batches.group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.Material[]>
    const before = [...root.children]
    batches.render(() => {
      expect(batches.group.children.filter(child => child.visible)).toHaveLength(walls.length)
    })

    let shared: THREE.InstancedMesh | undefined
    batches.render(() => {
      const visible = visibleInstances(batches)
      expect(visible).toHaveLength(1)
      shared = visible[0]
      expect(shared.count).toBe(walls.length)
      expect(shared.material).toBe(first.material)
      expect(shared.geometry).toBe(first.geometry)
      expect(shared.geometry.groups).toHaveLength(2)
      expect(shared.castShadow && shared.receiveShadow).toBe(true)
      expect(walls.every(({ slab, pane }) => slab.layers.mask === 0 && pane?.layers.mask === 1)).toBe(true)
      expect(new THREE.Raycaster().intersectObject(batches.group)).toEqual([])
    }, true, true)
    const instance = shared!
    const version = instance.instanceMatrix.version
    batches.render(() => expect(instance.instanceMatrix.version).toBe(version), true, true)
    walls[9].group.scale.y = 0.38 / 3
    scene.updateMatrixWorld()
    batches.render(() => {
      const local = new THREE.Matrix4()
      instance.getMatrixAt(9, local)
      const actual = new THREE.Vector3(2.5, 3, -0.1).applyMatrix4(local).applyMatrix4(instance.matrixWorld)
      const expected = new THREE.Vector3(2.5, 3, -0.1).applyMatrix4(walls[9].group.matrixWorld)
      expect(actual.distanceTo(expected)).toBeLessThan(0.000001)
      expect(instance.instanceMatrix.version).toBe(version + 1)
      expect(instance.geometry).toBe(first.geometry)
    }, true, true)

    expect(root.children).toEqual(before)
    expect(walls.every(({ slab }) => slab.layers.mask === 1)).toBe(true)
    expect(batches.group.children.every(child => !child.visible)).toBe(true)
  })

  it('instances plain walls by matching UVs, material and shadow settings', () => {
    const { walls, mount } = fixture(10, false)
    for (const { slab } of walls.slice(2, 4)) slab.geometry.getAttribute('uv').setX(0, 0.25)
    for (const { slab } of walls.slice(4, 6)) slab.castShadow = false
    walls[6].slab.material = new THREE.MeshStandardMaterial()
    walls[7].slab.geometry.getAttribute('uv').setX(0, 0.75)
    for (const { group } of walls.slice(8)) group.position.x += 100_000
    const batches = mount()
    batches.render(() => expect(batches.group.children).toHaveLength(0))
    batches.render(() => {
      const visible = visibleInstances(batches)
      expect(visible.map(mesh => [mesh.count, mesh.castShadow, mesh.geometry.getAttribute('uv').getX(0)]))
        .toEqual([[2, true, 0], [2, true, 0], [2, true, 0.25], [2, false, 0]])
      expect(walls.map(({ slab }) => slab.layers.mask)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 0, 0])
    }, true, true)
  })

  it('restores original draw state and retires instance geometry when a layer edits a wall', () => {
    const { tracker, walls, mount } = fixture(3, false)
    const batches = mount()
    const tracked = tracker.getStats().geometries
    expect(() => batches.render(() => {
      expect(visibleInstances(batches)).toHaveLength(1)
      expect(walls.every(({ slab }) => slab.layers.mask === 0)).toBe(true)
      throw new Error('draw failed')
    }, true, true)).toThrow('draw failed')

    const retired = batches.group.children[0] as THREE.InstancedMesh
    const dispose = vi.spyOn(retired, 'dispose')
    const release = vi.spyOn(retired.geometry, 'dispose')
    expect(walls.every(({ slab }) => slab.layers.mask === 1)).toBe(true)
    batches.render(() => {
      expect(retired.visible).toBe(false)
      expect(walls.every(({ slab }) => slab.layers.mask === 1)).toBe(true)
    }, false, true)
    batches.invalidateFast()
    walls[0].slab.geometry.getAttribute('uv').needsUpdate = true

    batches.render(() => {
      expect(visibleInstances(batches)[0].count).toBe(2)
      expect(walls.map(({ slab }) => slab.layers.mask)).toEqual([1, 0, 0])
    }, true, true)
    expect(retired.parent).toBeNull()
    expect(dispose).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    batches.dispose()
    expect(tracker.getStats().geometries).toBe(tracked)
  })

  it('submits different door and window layouts together by material across each region', () => {
    const { batches, group, scene } = variedLayoutFixture()
    expect(batches.hasFastCandidates).toBe(true)
    const unbatched = wallDraws(scene)
    let ordinary: ReturnType<typeof wallDraws> | undefined
    batches.render(() => { ordinary = wallDraws(scene) })
    expect(ordinary!.count).toBe(96)
    expect(ordinary!.indices).toEqual(unbatched.indices)
    const [first] = batches.group.children as DrawMesh[]
    const panes = group.getObjectsByProperty('name', 'window-pane')
    const walls = [...group.children]

    batches.render(() => {
      expect(visibleInstances(batches)).toHaveLength(0)
      const regions = visibleRegions(batches)
      expect(regions).toHaveLength(2)
      expect(regions.map(region => region.geometry.groups.length)).toEqual([5, 5])
      expect(regions.every(region => region.castShadow && region.receiveShadow && region.frustumCulled)).toBe(true)
      expect(wallDraws(scene)).toEqual({ count: 26, indices: ordinary!.indices })
      expectMemberGeometry(regions[0], first, 0)
      expect(panes).toHaveLength(16)
      expect(panes.every(pane => pane.layers.mask === 1)).toBe(true)
      expect(new THREE.Raycaster().intersectObject(batches.group)).toEqual([])
    }, true, true)
    expect(group.children).toEqual(walls)
    expect(wallDraws(scene)).toEqual(unbatched)
  })

  it('updates a shortened wall range and restores nearby original draws when a member changes', () => {
    const { batches, group, scene, tracker } = variedLayoutFixture()
    const ordinary = batches.group.children as DrawMesh[]
    const [wall, nearby] = group.children
    const baseGeometryCount = tracker.getStats().geometries
    let regions: DrawMesh[] = []
    batches.render(() => { regions = visibleRegions(batches) }, true, true)
    const [region, distant] = regions
    const { geometry } = region
    const position = geometry.getAttribute('position') as THREE.BufferAttribute
    const normal = geometry.getAttribute('normal') as THREE.BufferAttribute
    const distantPosition = distant.geometry.getAttribute('position') as THREE.BufferAttribute
    const positionVersion = position.version, distantVersion = distantPosition.version
    const vertexCount = ordinary[0].geometry.getAttribute('position').count
    wall.scale.y = 0.38 / 2.8
    wall.rotation.y = Math.PI / 36
    scene.updateMatrixWorld()
    batches.render(() => {
      expect(visibleRegions(batches)).toEqual(regions)
      expect(position.version).toBe(positionVersion + 1)
      expect(position.updateRanges).toEqual([{ start: 0, count: vertexCount * 3 }])
      expect(normal.updateRanges).toEqual(position.updateRanges)
      expect(distantPosition.version).toBe(distantVersion)
      ordinary[0].matrixWorld.copy(wall.matrixWorld)
      expectMemberGeometry(region, ordinary[0], 0)
      expect(geometry.boundingBox!.containsPoint(new THREE.Vector3().fromBufferAttribute(position, 0))).toBe(true)
    }, true, true)
    batches.render(() => expect(position.version).toBe(positionVersion + 1), true, true)

    const part = nearby.getObjectByName('left-jamb') as THREE.Mesh
    const sourceMaterial = part.material
    part.material = new THREE.MeshStandardMaterial({ color: '#123456' })
    tracker.trackMaterial(part.material)
    batches.render(() => {
      expect(visibleRegions(batches)).toEqual([distant])
      expect(ordinary[0].visible).toBe(true)
      expect(ordinary[1].visible).toBe(false)
      expect(part.layers.mask).toBe(1)
    }, true, true)
    part.material = sourceMaterial
    wall.visible = false
    batches.render(() => {
      expect(visibleRegions(batches)).toEqual([distant])
      expect(ordinary[0].visible).toBe(false)
      expect(ordinary[1].visible).toBe(true)
    }, true, true)
    wall.visible = true
    expect(() => batches.render(() => {
      expect(visibleRegions(batches)).toEqual(regions)
      expect(part.layers.mask).toBe(0)
      throw new Error('region draw failed')
    }, true, true)).toThrow('region draw failed')
    expect(part.layers.mask).toBe(1)

    const retired = vi.spyOn(geometry, 'dispose')
    batches.invalidateFast()
    batches.render(() => expect(visibleRegions(batches)).toHaveLength(2), true, true)
    expect(region.parent).toBeNull()
    expect(retired).toHaveBeenCalledOnce()
    expect(tracker.getStats().geometries).toBe(baseGeometryCount + 2)
    batches.render(() => expect(visibleRegions(batches)).toHaveLength(0))
    expect(tracker.getStats().geometries).toBe(baseGeometryCount)
  })
})
