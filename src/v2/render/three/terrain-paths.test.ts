import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience, parseWorldBlueprint, type PathV2, type PointMm, type PropV2, type WorldViewV2 } from '@sceneweave/core'
import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { compileColliders, compileSpatialQuery, createEmptyHeightfield, encodeHeightfieldRle, geologyForView } from '@sceneweave/terrain'
import { applyBridgeRailPose } from './bridge-railings.js'
import { resolvePickHits3D, SceneweaveThreeEngine } from './engine.js'
import { pickPropPlacement3D } from './placement.js'
import { buildPropNode } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain, type TerrainMeshCache } from './terrain.js'
import { FluidMeshCache } from './fluid-mesh-cache.js'
import { surfaceVisuals } from './surface-visuals.js'
import type { ThreeThemePack } from './architecture.js'

vi.mock('three', async load => ({ ...await load<typeof THREE>(), WebGLRenderer: vi.fn() }))

const surface = { color: '#9a8d70', roughness: 0.85, metalness: 0, repeatMeters: [2, 3] as [number, number] }
const pack = { id: 'fixture', getSurfaceMaterial: () => surface, buildProp: () => null } as unknown as ThreeThemePack

const points = (pairs: [number, number][]): PointMm[] => pairs.map(([x, y]) => ({ x, y }))

function path(id: string, centerlineMm: PointMm[], overrides: Partial<PathV2> = {}): PathV2 {
  return { id, centerlineMm, floorId: 'floor', widthMm: 1400, elevationMm: 0,
    kind: 'road', material: 'path-gravel', visibility: 'public', ...overrides }
}

function fixtureView(paths: PathV2[], props: PropV2[] = []): WorldViewV2 {
  const boundsMm = { x: 0, y: 0, width: 12000, height: 12000 }
  return {
    sourceId: 'paths', name: 'Paths', packId: pack.id, audience: 'gm',
    boundsMm, floor: { id: 'floor', name: 'Floor', index: 0, elevationMm: 0, boundsMm },
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 55 },
    buildings: [], rooms: [], walls: [], terrainAreas: [], paths, props, lights: [], privacyMasks: [], notes: [], assets: {},
  }
}

function slope(view: WorldViewV2): WorldViewV2 {
  const field = createEmptyHeightfield(view.boundsMm)
  field.rleMm = encodeHeightfieldRle(Array.from({ length: field.cols * field.rows }, (_, i) => 23 * (i % field.cols) + 30 * Math.floor(i / field.cols)))
  return { ...view, floor: { ...view.floor, heightfield: field } }
}

function meshesNamed(group: THREE.Object3D, ...names: string[]): THREE.Mesh[] {
  const result: THREE.Mesh[] = []
  group.traverse(node => { if (node instanceof THREE.Mesh && names.includes(node.name)) result.push(node) })
  return result
}

function heightAt(meshes: THREE.Object3D[], x: number, z: number): number | undefined {
  return new THREE.Raycaster(new THREE.Vector3(x, 20, z), new THREE.Vector3(0, -1, 0)).intersectObjects(meshes, false)[0]?.point.y
}

function undersideAt(meshes: THREE.Object3D[], x: number, z: number): number | undefined {
  return new THREE.Raycaster(new THREE.Vector3(x, -1, z), new THREE.Vector3(0, 1, 0)).intersectObjects(meshes, false)[0]?.point.y
}

function slopePaths(paths: PathV2[], bed: (col: number, row: number) => number) {
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
  doc.terrainAreas = []
  const host = doc.floors[0]
  const field = createEmptyHeightfield(host.boundsMm)
  field.rleMm = encodeHeightfieldRle(Array.from({ length: field.cols * field.rows }, (_, i) => bed(i % field.cols, Math.floor(i / field.cols))))
  host.heightfield = field
  const landing = { ...host, id: 'landing', index: 1, elevationMm: 11400, terrainDomain: 'none' as const, heightfield: undefined }
  doc.floors.push(landing)
  doc.paths = paths.map(p => ({ ...p, floorId: landing.id }))
  return { doc, host, landing }
}

describe('short masonry footings', () => {
  it('joins the rock bed under every tread on a terrain-free floor, in the mesh and both collision paths', () => {
    const bed = (col: number, row: number) => 1100 + 200 * col + 40 * (row - 6)
    const { doc, landing } = slopePaths([path('slope-flight', points([[2000, 6000], [4000, 6000]]), {
      kind: 'stairs', material: 'stone-floor', fromElevationMm: 1830, toElevationMm: 2130, stepCount: 4, railing: false,
    })], bed)
    const scene = filterSceneForAudience(doc, 'gm')
    const query = compileSpatialQuery(scene), view = scene.floors.find(v => v.floor.id === landing.id)!
    const tracker = new ResourceTracker()
    try {
      expect(geologyForView(view).groundAt(view.floor.id, { x: 2200, y: 6000 })).toBe(11400)
      const { group } = buildTerrain(view, pack, tracker)
      group.updateMatrixWorld(true)
      const treads = meshesNamed(group, 'stair-tread'), boxes = compileColliders(view)
      expect(treads).toHaveLength(4)
      for (let i = 0; i < treads.length; i++) {
        for (const x of [2.002, 2.25, 2.498].map(x => x + i * .5)) for (const z of [5.301, 6, 6.699]) {
          const topMm = 1830 + i * 100, bottomMm = bed(x, z)
          expect(heightAt(treads, x, z)).toBeCloseTo(topMm / 1000, 5)
          expect(undersideAt(treads, x, z)).toBeCloseTo(bottomMm / 1000, 4)
          const solids = query.solidIntervalsAt({ x: x * 1000, y: z * 1000 }, { floorId: view.floor.id })
          expect(solids.find(s => s.entityId === 'slope-flight')?.bottomElevationMm).toBeCloseTo(bottomMm, 5)
          expect(boxes.some(box => box.minX <= x && box.maxX >= x && box.minZ <= z && box.maxZ >= z &&
            box.minY <= (bottomMm + .01) / 1000 && box.maxY === topMm / 1000)).toBe(true)
        }
      }
      const skirt = new THREE.Raycaster(new THREE.Vector3(2.22, 1.66, 5), new THREE.Vector3(0, 0, 1))
      expect(skirt.intersectObjects(treads)[0].point.z).toBeCloseTo(5.3, 5)
      const riser = new THREE.Raycaster(new THREE.Vector3(2.2, 1.88, 6.1), new THREE.Vector3(1, 0, 0))
      expect(riser.intersectObjects(treads)[0].point.x).toBeCloseTo(2.5, 5)
    } finally { tracker.disposeAll() }
  })

  it.each([0, 600, 601])('respects a %imm gap below a stone landing and preserves the nearby water span', gap => {
    const top = 1100 + gap
    const { doc, landing } = slopePaths([
      path('landing', points([[2000, 4000], [4000, 4000]]), { kind: 'ramp', material: 'stone-floor', fromElevationMm: top, toElevationMm: top, railing: false }),
      path('water-span', points([[2000, 8000], [4000, 8000]]), { kind: 'bridge', material: 'stone-floor', elevationMm: 1450, railing: false }),
    ], () => 1000)
    doc.terrainAreas.push({ id: 'water', floorId: landing.id, kind: 'water', material: 'water-stream', visibility: 'public',
      elevationMm: 1070, priority: 1, polygonMm: points([[2500, 6900], [3500, 6900], [3500, 9100], [2500, 9100]]) })
    const scene = filterSceneForAudience(doc, 'gm')
    const query = compileSpatialQuery(scene), view = scene.floors.find(v => v.floor.id === landing.id)!
    const bottom = gap <= 600 ? 1000 : top - 100
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, pack, tracker)
      group.updateMatrixWorld(true)
      expect(undersideAt(meshesNamed(group, 'ramp-wedge'), 3.1, 4)).toBeCloseTo(bottom / 1000, 5)
      expect(query.ceilingAbove({ x: 3100, y: 4000, elevationMm: 1001 }, { floorId: landing.id })?.pointMm.elevationMm)
        .toBe(gap <= 600 ? undefined : bottom)
      const boxes = compileColliders(view)
      expect(boxes.filter(b => b.tag === 'ramp').every(b => b.minY === bottom / 1000)).toBe(true)
      const bridge = query.solidIntervalsAt({ x: 3000, y: 8100 }).find(s => s.entityId === 'water-span')!
      expect(bridge.topElevationMm - bridge.bottomElevationMm).toBeCloseTo(100, 5)
      expect(boxes.filter(b => b.tag === 'bridge').every(b => Math.abs(b.maxY - b.minY - .1) < 1e-6)).toBe(true)
    } finally { tracker.disposeAll() }
  })

  it('supports the rock side of a landing while leaving the exposed side and a cave crossing thin', () => {
    const { doc, host, landing } = slopePaths([
      path('rock-edge', points([[2000, 6000], [4000, 6000]]), { kind: 'ramp', material: 'stone-floor', fromElevationMm: 1450, toElevationMm: 1450, railing: false }),
      path('cave-crossing', points([[2000, 9000], [4000, 9000]]), { kind: 'ramp', material: 'stone-floor', fromElevationMm: 1450, toElevationMm: 1450, railing: false }),
    ], (_col, row) => row < 6 ? 0 : 1000)
    doc.excavations = [{ id: 'open-cut', floorId: landing.id, terrainFloorId: host.id, visibility: 'public', bottomElevationMm: 800,
      clearHeightMm: 2400, ceiling: { kind: 'flat' }, polygonMm: points([[1000, 8000], [5000, 8000], [5000, 10000], [1000, 10000]]) }]
    const scene = filterSceneForAudience(doc, 'gm')
    const query = compileSpatialQuery(scene), view = scene.floors.find(v => v.floor.id === landing.id)!
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, pack, tracker)
      group.updateMatrixWorld(true)
      const ramps = meshesNamed(group, 'ramp-wedge'), boxes = compileColliders(view)
      for (const [id, z, bottom] of [['rock-edge', 6.35, 1000], ['rock-edge', 5.65, 1350], ['cave-crossing', 9, 1350]] as const) {
        expect(undersideAt(ramps, 2.75, z)).toBeCloseTo(bottom / 1000, 5)
        const parts = query.solidIntervalsAt({ x: 2750, y: z * 1000 }).filter(s => s.entityId === id)
        expect(parts.length).toBeGreaterThan(0)
        expect(parts.every(s => s.bottomElevationMm === bottom)).toBe(true)
        const matching = boxes.filter(box => box.id.startsWith(`ramp:${id}:`) && box.minX <= 2.75 && box.maxX >= 2.75 && box.minZ <= z && box.maxZ >= z)
        expect(matching.map(box => box.minY)).toEqual([bottom / 1000])
      }
    } finally { tracker.disposeAll() }
  })

  it('seats a nonplanar footing over a dip using the same underside triangles as the spatial query', () => {
    const { doc, host, landing } = slopePaths([path('uneven-bed', points([[2200, 6000], [2600, 6000]]), {
      kind: 'ramp', material: 'stone-floor', fromElevationMm: 1550, toElevationMm: 1550, widthMm: 1600, railing: false,
    })], (col, row) => 1100 + (col >= 3 && row >= 7 ? 200 : 0))
    const scene = filterSceneForAudience(doc, 'gm')
    const query = compileSpatialQuery(scene), view = scene.floors.find(v => v.floor.id === landing.id)!
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, pack, tracker)
      group.updateMatrixWorld(true)
      const ramps = meshesNamed(group, 'ramp-wedge')
      for (const [x, z] of [[2.4, 6.4], [2.25, 6.55], [2.53, 6.31]]) {
        const p = { x: x * 1000, y: z * 1000 }
        const rock = query.terrainSurfaceAt(host.id, p)!.pointMm.elevationMm
        const bottom = query.solidIntervalsAt(p).find(s => s.entityId === 'uneven-bed')!.bottomElevationMm
        expect(undersideAt(ramps, x, z)).toBeCloseTo(bottom / 1000, 5)
        expect(bottom).toBeLessThanOrEqual(rock + .01)
      }
    } finally { tracker.disposeAll() }
  })

  it('does not derive a player footing from a GM-only host floor', () => {
    const { doc, host, landing } = slopePaths([path('public-deck', points([[2000, 4000], [4000, 4000]]), {
      kind: 'ramp', material: 'stone-floor', fromElevationMm: 1300, toElevationMm: 1300, railing: false,
    })], () => 1000)
    host.visibility = 'gm'
    for (const [audience, bottom] of [['gm', 1000], ['player', 1200]] as const) {
      const scene = filterSceneForAudience(doc, audience)
      const query = compileSpatialQuery(scene), view = scene.floors.find(v => v.floor.id === landing.id)!
      const parts = query.solidIntervalsAt({ x: 2750, y: 3900 }).filter(s => s.entityId === 'public-deck')
      expect(parts.map(p => p.bottomElevationMm)).toEqual([bottom])
      expect(compileColliders(view).every(box => box.minY === bottom / 1000)).toBe(true)
    }
  })
})

function testEngine(): SceneweaveThreeEngine {
  const browser = Object.assign(new EventTarget(), { devicePixelRatio: 1, requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn() })
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const canvas = Object.assign(new EventTarget(), { ownerDocument, style: {}, clientWidth: 800, clientHeight: 600, remove: vi.fn() })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  const renderer = { domElement: canvas, shadowMap: {}, renderLists: { dispose: vi.fn() }, getPixelRatio: () => 1,
    setSize: vi.fn(), render: vi.fn(), dispose: vi.fn(), forceContextLoss: vi.fn() }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  return new SceneweaveThreeEngine(container, { quality: 'high' })
}

it('batches only like parts of each spatial viewport path, preserving detail, contact and separate picks', () => {
  const bridge = path('main', points([[1000, 2400], [11000, 2400]]), { kind: 'bridge', material: 'bridge-timber', railing: true })
  const v = fixtureView([bridge, { ...bridge, id: 'other', centerlineMm: points([[1000, 5000], [11000, 5000]]) },
    path('flight', points([[1000, 8400], [8000, 8400]]), { kind: 'stairs', material: 'stone-floor',
      fromElevationMm: 1000, toElevationMm: 4200, stepCount: 20 })])
  v.relations = { enabled: false, spatialVersion: 1 }
  const tracker = new ResourceTracker(), theme = createFantasyMedievalPack()
  try {
    function build(view: WorldViewV2, staticExport: boolean) {
      const scene = buildTerrain(view, theme, tracker, 'blend-2d', true, undefined, 'balanced',
        undefined, undefined, undefined, true, { staticExport })
      surfaceVisuals(scene, undefined, view, tracker, undefined, { pack: theme })
      scene.group.updateMatrixWorld(true)
      return scene.group
    }
    const original = build(v, true), viewport = build(v, false), legacy = build({ ...v, relations: undefined }, false)
    const names = ['bridge-deck-plank', 'bridge-oak-stringer', 'bridge-rail-midrail', 'bridge-rail-post-cap',
      'path-rail-post', 'path-handrail', 'stair-tread']
    const parts = (group: THREE.Group) => meshesNamed(group, ...names)
    expect(parts(legacy)).toHaveLength(parts(original).length)
    expect(parts(viewport).length).toBeLessThan(parts(original).length / 5)
    expect(meshesNamed(original, 'stair-tread')).toHaveLength(20)
    expect(meshesNamed(viewport, 'stair-tread')).toHaveLength(1)
    function shaderFor(material: THREE.Material) {
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      return shader
    }
    // Compare each indexed triangle, including wood coordinates before its transform.
    const triangles = (group: THREE.Group) => parts(group).flatMap(mesh => {
      const m = mesh.material as THREE.MeshStandardMaterial
      const attributes = mesh.geometry.attributes
      const transformed = mesh.matrixWorld.equals(new THREE.Matrix4()) ? mesh.geometry : mesh.geometry.clone().applyMatrix4(mesh.matrixWorld)
      const { position, normal, uv } = transformed.attributes
      const axis = shaderFor(m).uniforms.swDetailPlacement.value.z
      const grain = axis ? attributes.swOriginalPosition ?? attributes.position : position
      const key = [mesh.parent!.userData.pathId, mesh.name, mesh.castShadow, mesh.receiveShadow,
        ...m.color.toArray(), m.roughness, m.metalness, axis].join('/')
      const vertices = Array.from({ length: position.count }, (_, i) => [position.getX(i), position.getY(i), position.getZ(i),
        normal.getX(i), normal.getY(i), normal.getZ(i), uv.getX(i), uv.getY(i), grain.getX(i), grain.getY(i), grain.getZ(i)].join(','))
      const idx = transformed.index!
      return Array.from({ length: idx.count / 3 }, (_, i) =>
        [key, vertices[idx.getX(i * 3)], vertices[idx.getX(i * 3 + 1)], vertices[idx.getX(i * 3 + 2)]].join('|'))
    }).sort()
    expect(triangles(viewport)).toEqual(triangles(original))
    const plank = meshesNamed(viewport, 'bridge-deck-plank')[0]
    const material = plank.material as THREE.MeshStandardMaterial
    expect(material.defines).toHaveProperty('SW_BATCH_LOCAL_GRAIN')
    const shader = shaderFor(material)
    expect(shader.uniforms).toHaveProperty('swDetailPlacement')
    expect(shader.uniforms).toHaveProperty('rainAtlas')
    for (const [id, z] of [['main', 2.4], ['other', 5], ['flight', 8.4]] as const) {
      const ray = new THREE.Raycaster(new THREE.Vector3(6.064, 10, z), new THREE.Vector3(0, -1, 0))
      expect(resolvePickHits3D(ray.intersectObject(viewport), { audience: 'gm', root: viewport })).toEqual({ kind: 'path', id })
      const hit = pickPropPlacement3D(ray, viewport, v, undefined)
      expect(hit?.kind).toBe('ground')
      expect(hit).toEqual(pickPropPlacement3D(ray, original, v, undefined))
    }
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    doc.relations = v.relations
    doc.paths = v.paths.map(p => ({ ...p, floorId: doc.floors[0].id, visibility: p.id === 'other' ? 'gm' : 'public' }))
    const player = build(filterWorldForAudience(doc, 'player'), false)
    expect(new Set(parts(player).map(m => m.parent!.userData.pathId))).toEqual(new Set(['main', 'flight']))
  } finally { tracker.disposeAll(); theme.disposeTextures?.() }
})

describe('3D road ends', () => {
  it('rechecks drawn support planes before reusing road and verge cuts on a sculpted map', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    const floor = doc.floors[0]
    doc.paths = [path('r', points([[1400, 3600], [7280, 5580], [9880, 5190]]), { floorId: floor.id })]
    const field = floor.heightfield = createEmptyHeightfield(floor.boundsMm)
    const write = (rise: number, corner = 300) => {
      field.rleMm = encodeHeightfieldRle(Array.from({ length: field.cols * field.rows }, (_, i) =>
        i === 0 ? corner : 23 * (i % field.cols) + 30 * Math.floor(i / field.cols) + rise))
    }
    write(0, 0)
    let audience: WorldViewV2['audience'] = 'gm'
    const cache: TerrainMeshCache = { fluid: new FluidMeshCache() }
    function build(meshes?: TerrainMeshCache) {
      const tracker = new ResourceTracker()
      try {
        const { group } = buildTerrain(filterWorldForAudience(doc, audience), pack, tracker, 'blend-2d', true, undefined, 'balanced', meshes)
        return meshesNamed(group, 'road-ribbon', 'road-soft-edges').map(({ geometry }) =>
          [geometry.attributes.position, geometry.attributes.normal, geometry.attributes.uv, geometry.index!].map(a => a.array))
      } finally { tracker.disposeAll() }
    }
    const check = () => {
      const data = build(cache)
      expect(data).toEqual(build())
      return data
    }
    const first = check()
    expect(cache.roads?.ribbons.size).toBe(2)
    const stored = Array.from(cache.roads!.ribbons.values())
    for (const road of first) for (const values of road) values[0] = 777
    write(0)
    const far = check()
    for (const [i, item] of [...cache.roads!.ribbons.values()].entries()) expect(item).toBe(stored[i])
    write(300)
    const raised = check()
    expect(raised[0][0]).not.toEqual(far[0][0])
    for (const item of cache.roads!.ribbons.values()) expect(stored.includes(item)).toBe(false)
    doc.paths[0].widthMm += 210
    check()
    audience = 'player'
    const before = [...cache.roads!.ribbons.values()]
    check()
    for (const item of cache.roads!.ribbons.values()) expect(before.includes(item)).toBe(false)
    doc.paths[0].centerlineMm[0].x = -700
    check()
    expect(cache.roads?.ribbons.size).toBe(0)
  })

  it.each([false, true])('keeps a round material cap above the drawn ground (heightfield %s)', heightfield => {
    const blank = fixtureView([path('road', points([[4200, 5200], [2200, 5200]]))])
    const tracker = new ResourceTracker()
    try {
      const view = heightfield ? slope(blank) : blank
      const { group } = buildTerrain(view, pack, tracker)
      group.updateMatrixWorld(true)
      const road = meshesNamed(group, 'road-ribbon'), edge = meshesNamed(group, 'road-soft-edges')
      const cap = [1.56, 5.34] as const
      const groundY = heightfield ? heightAt(meshesNamed(group, 'terrain-ground'), ...cap)! : 0
      expect(heightAt(road, ...cap)).toBeCloseTo(groundY + 0.016, 5)
      expect(heightAt(road, 1.55, 5.54)).toBeUndefined()
      expect(heightAt(edge, 1.55, 5.54)).toBeDefined()
      expect(heightAt(edge, 1.49, 5.55)).toBeUndefined()
      expect(heightAt(road, 4.88, 5.2)).toBeDefined()
      expect(road[0].geometry.getAttribute('uv').array.every(Number.isFinite)).toBe(true)
      expect(road[0].castShadow || edge[0].castShadow).toBe(false)
    } finally { tracker.disposeAll() }
  })

  it.each([false, true])('connects the width of a curved bridge approach (heightfield %s)', heightfield => {
    const bridge = path('bridge', points([[5000, 6000], [6500, 6000], [8200, 6550]]), { kind: 'bridge', widthMm: 1650 })
    const entrance = path('road', points([[1500, 5300], [3350, 6000], [4297, 6000]]))
    const nearby = path('offset', points([[3400, 7000], [4297, 7000]]))
    const tracker = new ResourceTracker()
    try {
      const blank = fixtureView([entrance, bridge, nearby])
      const view = heightfield ? slope(blank) : blank
      const { group } = buildTerrain(view, pack, tracker)
      group.updateMatrixWorld(true)
      const road = meshesNamed(group, 'road-ribbon').filter(mesh => mesh.userData.pathId === 'road')
      const deck = meshesNamed(group, 'bridge-end-ramp')
      for (const cross of [-0.58, -0.3, 0, 0.3, 0.58]) {
        const z = 6 + cross
        expect(heightAt(road, 4.998, z)).toBeDefined()
        expect(heightAt(deck, 5.002, z)).toBeCloseTo(heightAt(road, 4.998, z)!, 2)
      }
      expect(heightAt(meshesNamed(group, 'road-soft-edges').filter(mesh => mesh.userData.pathId === 'offset'), 4.995, 6.68)).toBeUndefined()
    } finally { tracker.disposeAll() }
  })

  it.each([false, true])('keeps the same town paving phase through a crossing (heightfield %s)', heightfield => {
    const paved = { material: 'path-cobble', townSurface: true } as const
    const north = path('north', points([[5000, 1600], [5000, 10_400]]), paved)
    const west = path('west', points([[1600, 6000], [10_400, 6000]]), paved)
    const legacy = path('legacy', points([[1600, 9000], [10_400, 9000]]), { material: 'path-cobble' })
    const town = { ...surface, repeatMeters: [2.5, 1.5] as [number, number] }
    const tracker = new ResourceTracker()
    try {
      const blank = fixtureView([north, west, legacy])
      const view = heightfield ? slope(blank) : blank
      const { group } = buildTerrain(view, { ...pack, getTownGroundMaterial: () => town }, tracker)
      const roads = meshesNamed(group, 'road-ribbon')
      group.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(5.21, 4, 6.12), new THREE.Vector3(0, -1, 0))
      const hits = ray.intersectObjects(roads)
      if (heightfield) expect(new Set(hits.map(hit => hit.object.userData.pathId))).toEqual(new Set(['north', 'west']))
      else expect(hits.map(hit => hit.object.userData.pathId)).toEqual(['north'])
      for (const hit of hits) {
        expect(hit.uv?.x).toBeCloseTo(5.21 / town.repeatMeters[0], 5)
        expect(hit.uv?.y).toBeCloseTo(6.12 / town.repeatMeters[1], 5)
      }
      ray.ray.origin.x = 6.17
      const adjacent = ray.intersectObjects(roads)
      expect(adjacent.map(hit => hit.object.userData.pathId)).toEqual(['west'])
      expect(adjacent[0].uv?.x).toBeCloseTo(6.17 / town.repeatMeters[0], 5)
      expect(adjacent[0].uv?.y).toBeCloseTo(6.12 / town.repeatMeters[1], 5)
      ray.ray.origin.z = 9.12
      const viewWithLegacy = ray.intersectObjects(roads)
      expect(viewWithLegacy.find(hit => hit.object.userData.pathId === 'legacy')?.uv?.y).toBeLessThan(1)
    } finally { tracker.disposeAll() }
  })

  it('cuts one continuous street out of flat ground while retaining door and footway picks', () => {
    const paved = { material: 'path-cobble', townSurface: true } as const
    const street = path('street', points([[1200, 5000], [10800, 5000]]), { ...paved, widthMm: 2600 })
    const entry = path('door', points([[5000, 2500], [5000, 3700]]), { ...paved, widthMm: 920 })
    const view = fixtureView([entry, street])
    const ground = { floorId: 'floor', elevationMm: 0, kind: 'ground', visibility: 'public', townSurface: true } as const
    view.terrainAreas = [
      { ...ground, id: 'grass', priority: 0, material: 'ground-grass', polygonMm: points([[0, 0], [12000, 0], [12000, 12000], [0, 12000]]) },
      { ...ground, id: 'walk', priority: 2, material: 'path-cobble', polygonMm: points([[1800, 2200], [9800, 2200], [9800, 5000], [1800, 5000]]) },
    ]
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(view, { ...pack, getTownGroundMaterial: () => surface }, tracker)
      const decks = meshesNamed(group, 'road-ribbon', 'road-soft-edges', 'terrain-ground')
      group.updateMatrixWorld(true)
      for (const [x, z, owner] of [[5.1, 3.1, 'door'], [5.1, 3.75, 'street'], [6.2, 3.1, 'walk'], [6.2, 7.1, 'grass']] as const) {
        const ray = new THREE.Raycaster(new THREE.Vector3(x, 4, z), new THREE.Vector3(0, -1, 0))
        const hits = ray.intersectObjects(decks)
        expect(hits.map(hit => hit.object.userData.pickTarget.id)).toEqual([owner])
        expect(hits[0].uv?.x).toBeCloseTo(x / 2, 5)
        expect(hits[0].uv?.y).toBeCloseTo(z / 3, 5)
      }
    } finally { tracker.disposeAll() }
  })
})

function railsFor(bridge: PathV2, side: -1 | 1, centers: number[]): PropV2[] {
  return centers.map(x => ({ id: `${side}/${x}`, floorId: bridge.floorId, name: 'Rail', category: 'bridge-rail',
    volumeKind: 'rail', layer: 'object', elevationMm: bridge.elevationMm, visibility: 'public', rotationDeg: 0,
    sizeMm: { width: 1596, height: 1050, depth: 220 }, positionMm: { x, y: bridge.centerlineMm[0].y + side * 1065 } }))
}

describe('pack bridge styling', () => {
  const bridge = path('styled-bridge', points([[2500, 6000], [9500, 6000]]), { kind: 'bridge', widthMm: 1650, railing: true })

  it('anchors metal arch uprights on the posts of a curved solid bridge and respects authored railings', () => {
    const tracker = new ResourceTracker()
    try {
      const style = { railingStyle: 'metal', railingColor: '#a94f44', archRiseMm: 1250, deckStyle: 'solid' } as const
      const styledPack = { ...pack, getBridgeStyle: () => style }
      const curved = { ...bridge, material: 'stone-floor' as const, centerlineMm: points([[2500, 6000], [5500, 5400], [9500, 6000]]) }
      const { group } = buildTerrain(slope(fixtureView([curved])), styledPack, tracker)
      expect(meshesNamed(group, 'bridge-solid-deck')).toHaveLength(1)
      expect(meshesNamed(group, 'bridge-deck-plank')).toHaveLength(0)
      const arches = meshesNamed(group, 'bridge-railing-arch')
      expect(arches.length).toBeGreaterThan(0)
      expect((arches[0].material as THREE.MeshStandardMaterial).color.getHexString()).toBe('a94f44')
      const posts = meshesNamed(group, 'path-rail-post')
      const uprights = meshesNamed(group, 'bridge-arch-upright')
      expect(uprights.length).toBeGreaterThan(0)
      for (const bar of uprights) {
        const base = bar.position.clone()
        base.y -= (bar.geometry as THREE.BoxGeometry).parameters.width / 2
        expect(posts.some(post => {
          const tip = post.position.clone()
          tip.y += (post.geometry as THREE.BoxGeometry).parameters.height / 2
          return tip.distanceTo(base) < 1e-6
        })).toBe(true)
      }
      const off = buildTerrain(fixtureView([{ ...curved, railing: false }]), styledPack, tracker)
      expect(meshesNamed(off.group, 'bridge-railing-arch', 'bridge-arch-upright')).toHaveLength(0)
    } finally { tracker.disposeAll() }
  })

  it('resolves explicit bridge packs and builds lower abutments with an untextured warm stone color', () => {
    const tracker = new ResourceTracker()
    try {
      const darkStone = tracker.trackTexture(new THREE.DataTexture(new Uint8Array([24, 22, 20, 255]), 1, 1))
      const bump = tracker.trackTexture(new THREE.Texture())
      const mainStyle = vi.fn(() => ({ stoneAbutments: false }))
      const targetStyle = vi.fn(() => ({ stoneAbutments: true, abutmentColor: '#a69e90', plankToneSpread: 0, railingStyle: 'heavy-timber' as const }))
      const targetSurface = vi.fn((_three: typeof THREE, kind: string) => kind === 'stone-floor'
        ? { ...surface, color: '#25231f', map: darkStone, bumpMap: bump }
        : { ...surface, color: '#b69771' })
      const mainPack = { ...pack, getBridgeStyle: mainStyle }
      const targetPack = { ...pack, id: 'target-fixture', getSurfaceMaterial: targetSurface, getBridgeStyle: targetStyle }
      const explicit = { ...bridge, id: 'target-bridge', packId: targetPack.id,
        centerlineMm: points([[2500, 3000], [9500, 3000]]) }
      const resolvePack = vi.fn((packId?: string) => packId === targetPack.id ? targetPack : mainPack)
      const { group } = buildTerrain(fixtureView([bridge, explicit]), mainPack, tracker, 'pure-3d', true,
        undefined, 'balanced', undefined, undefined, resolvePack)
      expect(resolvePack).toHaveBeenCalledWith(targetPack.id)
      expect(mainStyle).toHaveBeenCalledTimes(1)
      expect(targetStyle).toHaveBeenCalledTimes(1)
      expect(targetSurface).toHaveBeenCalledWith(THREE, 'stone-floor')
      const mainBridge = group.children.find(node => node.userData.pathId === bridge.id)!
      const targetBridge = group.children.find(node => node.userData.pathId === explicit.id)!
      expect(meshesNamed(mainBridge, 'bridge-stone-abutment', 'bridge-rail-post-cap')).toHaveLength(0)
      const abutments = meshesNamed(targetBridge, 'bridge-stone-abutment')
      expect(abutments).toHaveLength(4)
      expect(meshesNamed(targetBridge, 'bridge-rail-post-cap').length).toBeGreaterThan(4)
      const length = 7, approachLength = 0.9, bottom = -0.88
      const rampTop = 0.016 + Math.sin(Math.PI * approachLength / length) * (length * 0.072)
      for (const abutment of abutments) {
        const height = (abutment.geometry as THREE.BoxGeometry).parameters.height
        expect(height).toBeCloseTo(rampTop + 0.06 - bottom, 8)
        expect(abutment.position.y - height / 2).toBeCloseTo(bottom, 8)
        const material = abutment.material as THREE.MeshStandardMaterial
        expect(material.color.getHexString()).toBe('a69e90')
        expect(material.map).toBeNull()
        expect(material.bumpMap).toBe(bump)
        expect(material.roughness).toBe(0.94)
      }
      for (const plank of meshesNamed(targetBridge, 'bridge-deck-plank')) {
        expect((plank.material as THREE.MeshStandardMaterial).color.getHexString()).toBe('b69771')
      }
    } finally { tracker.disposeAll() }
  })

  it.each([undefined, 0, 0.48])('uses deterministic plank tones with spread %s', plankToneSpread => {
    const tracker = new ResourceTracker()
    try {
      const styledPack = { ...pack, getBridgeStyle: () => ({ plankToneSpread }) }
      const { group } = buildTerrain(fixtureView([bridge]), styledPack, tracker)
      const planks = meshesNamed(group, 'bridge-deck-plank')
      const base = new THREE.Color(surface.color)
      const tones = plankToneSpread === undefined ? [1, 0.89, 0.79]
        : Array.from({ length: 4 }, (_, i) => THREE.MathUtils.lerp(1 - plankToneSpread * 0.5, 1 + plankToneSpread * 0.25, i / 3))
      for (const [i, plank] of planks.entries()) {
        const index = plankToneSpread === undefined ? i % 3 : Math.floor(((i * 2654435761) >>> 0) / 4294967296 * 4)
        expect((plank.material as THREE.MeshStandardMaterial).color.toArray()).toEqual(base.clone().multiplyScalar(tones[index]).toArray())
      }
      expect(new Set(planks.map(plank => plank.material)).size).toBe(tones.length)
      expect(meshesNamed(group, 'bridge-stone-abutment', 'bridge-rail-post-cap', 'bridge-rail-midrail')).toHaveLength(0)
    } finally { tracker.disposeAll() }
  })

  it.each(['heavy-timber', 'standard', 'metal'] as const)('builds the requested %s railing without changing the deck', railingStyle => {
    const tracker = new ResourceTracker()
    try {
      const view = slope(fixtureView([bridge]))
      const original = buildTerrain(view, pack, tracker).group
      const styledPack = { ...pack, getBridgeStyle: () => ({ railingStyle }) }
      const { group } = buildTerrain(view, styledPack, tracker)
      const posts = meshesNamed(group, 'path-rail-post')
      const handrails = meshesNamed(group, 'path-handrail')
      expect(posts.length).toBeGreaterThan(4)
      const heavy = railingStyle === 'heavy-timber'
      for (const post of posts) {
        expect((post.geometry as THREE.BoxGeometry).parameters.width).toBeCloseTo(0.07 * (heavy ? 1.65 : 1), 8)
      }
      expect(meshesNamed(group, 'bridge-rail-post-cap')).toHaveLength(heavy ? posts.length : 0)
      expect(meshesNamed(group, 'bridge-rail-midrail')).toHaveLength(heavy ? handrails.length : 0)
      for (const name of ['bridge-deck-plank', 'bridge-end-ramp']) {
        expect(meshesNamed(group, name).map(mesh => mesh.position.toArray())).toEqual(meshesNamed(original, name).map(mesh => mesh.position.toArray()))
      }
      const unrailed = buildTerrain({ ...view, paths: [{ ...bridge, railing: false }] }, styledPack, tracker)
      expect(meshesNamed(unrailed.group, 'path-rail-post', 'path-handrail', 'bridge-rail-post-cap', 'bridge-rail-midrail')).toHaveLength(0)
    } finally { tracker.disposeAll() }
  })

  it.each([650, 1650, 4200].flatMap(widthMm => [false, true].flatMap(curved => [false, true].map(heightfield => ({ widthMm, curved, heightfield })))))(
    'grounds four stone abutments and keeps the approach unchanged (%j)', ({ widthMm, curved, heightfield }) => {
      const bridge = path('stone-bridge', points(curved ? [[3000, 6000], [6000, 6000], [9000, 7000]] : [[3000, 6000], [9000, 6000]]),
        { kind: 'bridge', widthMm, railing: true })
      const entrance = path('entrance', points([[1500, 6000], [3000, 6000]]))
      const end = bridge.centerlineMm.at(-1)!
      const exit = path('exit', [end, { x: 10_500, y: end.y + (curved ? 500 : 0) }])
      const tracker = new ResourceTracker()
      try {
        const blank = fixtureView([entrance, bridge, exit])
        const view = heightfield ? slope(blank) : blank
        const original = buildTerrain(view, pack, tracker).group
        const styledPack = { ...pack, getBridgeStyle: () => ({ stoneAbutments: true, abutmentColor: '#656258' }) }
        const { group } = buildTerrain(view, styledPack, tracker)
        group.updateMatrixWorld(true)
        const abutments = meshesNamed(group, 'bridge-stone-abutment')
        expect(abutments).toHaveLength(4)
        expect(meshesNamed(group, 'bridge-stone-cap')).toHaveLength(4)
        expect(meshesNamed(group, 'bridge-stone-block').length).toBeGreaterThan(8)
        for (const abutment of abutments) {
          const groundY = heightfield ? heightAt(meshesNamed(group, 'terrain-ground'), abutment.position.x, abutment.position.z)! : 0
          expect(Number.isFinite(groundY)).toBe(true)
          const bounds = new THREE.Box3().setFromObject(abutment)
          expect(bounds.min.y).toBeLessThanOrEqual(Math.min(groundY, -0.8) - 0.079)
          expect(bounds.max.y).toBeGreaterThan(groundY)
          expect([...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)).toBe(true)
          const material = abutment.material as THREE.MeshStandardMaterial
          expect(material.roughness).toBe(0.94)
          expect(material.color.getHexString()).toBe('656258')
        }
        for (const name of ['road-ribbon', 'bridge-end-ramp', 'bridge-deck-plank']) {
          const before = meshesNamed(original, name), after = meshesNamed(group, name)
          expect(after.map(mesh => mesh.geometry.getAttribute('position').array)).toEqual(before.map(mesh => mesh.geometry.getAttribute('position').array))
          expect(after.map(mesh => mesh.position.toArray())).toEqual(before.map(mesh => mesh.position.toArray()))
        }
        expect(meshesNamed(original, 'bridge-stone-abutment')).toHaveLength(0)
      } finally { tracker.disposeAll() }
    },
  )

  it('extends the abutments beneath low terrain and uses the pack stone material by default', () => {
    const blank = fixtureView([bridge])
    const field = createEmptyHeightfield(blank.boundsMm)
    field.rleMm = encodeHeightfieldRle(Array.from({ length: field.cols * field.rows }, (_, i) => -1600 - 20 * (i % field.cols)))
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain({ ...blank, floor: { ...blank.floor, heightfield: field } },
        { ...pack, getBridgeStyle: () => ({ stoneAbutments: true }) }, tracker)
      group.updateMatrixWorld(true)
      for (const abutment of meshesNamed(group, 'bridge-stone-abutment')) {
        const groundY = heightAt(meshesNamed(group, 'terrain-ground'), abutment.position.x, abutment.position.z)!
        expect(groundY).toBeLessThan(-0.8)
        expect(new THREE.Box3().setFromObject(abutment).min.y).toBeLessThanOrEqual(groundY - 0.079)
        expect((abutment.material as THREE.MeshStandardMaterial).color.getHexString()).toBe(surface.color.slice(1))
      }
    } finally { tracker.disposeAll() }
  })
})

describe('bridge rail compatibility', () => {
  const bridge = path('bridge', points([[2000, 6000], [9500, 6000]]), { kind: 'bridge', widthMm: 1650, railing: true })
  const centers = [3120, 4720, 6320, 7920]

  it.each(['standard', 'heavy-timber'] as const)('preserves authored independent rails and removes automatic %s rail overlap only for the matched span', railingStyle => {
    const row = railsFor(bridge, 1, centers)
    const isolated = railsFor(bridge, -1, [6320])[0]
    const raised = { ...railsFor(bridge, -1, [4720])[0], elevationMm: 130 }
    const tracker = new ResourceTracker()
    try {
      const view = slope(fixtureView([bridge], [...row, isolated, raised]))
      const { group, bridgeRailPoses } = buildTerrain(view, { ...pack, getBridgeStyle: () => ({ railingStyle }) }, tracker)
      group.updateMatrixWorld(true)
      expect([...bridgeRailPoses.keys()]).toEqual(row.map(prop => prop.id))
      expect(row[0].positionMm.y).toBe(7065)
      const posts = meshesNamed(group, 'path-rail-post')
      expect(posts.filter(post => post.position.z < 6).length).toBeGreaterThan(4)
      expect(posts.filter(post => post.position.z > 6 && post.position.x > 2.3 && post.position.x < 8.75)).toHaveLength(0)
      const ramps = meshesNamed(group, 'bridge-end-ramp')
      for (const post of posts.filter(post => post.position.x < 2.1 || post.position.x > 9.4)) {
        const bottom = new THREE.Box3().setFromObject(post).min.y
        expect(bottom - heightAt(ramps, post.position.x, post.position.z)!).toBeLessThan(0.002)
        expect(bottom - heightAt(ramps, post.position.x, post.position.z)!).toBeGreaterThan(-0.025)
      }
      const moved = { ...bridge, centerlineMm: points([[2000, 5300], [9500, 5300]]) }
      expect(buildTerrain({ ...view, paths: [moved] }, pack, tracker).bridgeRailPoses.size).toBe(0)
      expect(buildTerrain({ ...view, paths: [bridge, { ...bridge, id: 'other-bridge' }] }, pack, tracker).bridgeRailPoses.size).toBe(0)
    } finally { tracker.disposeAll() }
  })

  it.each([
    { category: 'generic' }, { modelAssetId: 'authored-rail-model' },
  ] satisfies Partial<PropV2>[])('leaves a coincident row of authored scenery unchanged (%j)', overrides => {
    const props = railsFor(bridge, 1, centers).map(prop => ({ ...prop, ...overrides }))
    const tracker = new ResourceTracker()
    try {
      const { group, bridgeRailPoses } = buildTerrain(fixtureView([bridge], props), pack, tracker)
      expect(bridgeRailPoses.size).toBe(0)
      const posts = meshesNamed(group, 'path-rail-post')
      expect(posts.filter(post => post.position.z > 6)).toHaveLength(posts.filter(post => post.position.z < 6).length)
    } finally { tracker.disposeAll() }
  })

  it('joins the wilderness sample roads across their width and keeps all eight original bridge rails on the arch', () => {
    const archive = unzipSync(readFileSync(new URL('../../../../public/assets/home-scenes/projects/wilderness.sceneweave2.zip', import.meta.url)))
    const original = parseWorldBlueprint(strFromU8(archive['world.json']))
    const world = {
      ...original,
      layers: [
        { id: 'bridge-layer', name: 'Bridge construction', order: 0, visible: true, locked: false },
        { id: 'rail-layer', name: 'Furnishings', order: 1, visible: true, locked: false },
      ],
      paths: original.paths.map(path => path.kind === 'bridge' ? { ...path, layerId: 'bridge-layer' } : path),
      props: original.props.map(prop => prop.category === 'bridge-rail' ? { ...prop, layerId: 'rail-layer' } : prop),
    }
    const samplePack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    try {
      const view = filterWorldForAudience(world, 'player')
      const { group, bridgeRailPoses } = buildTerrain(view, samplePack, tracker)
      const gm = filterWorldForAudience(world, 'gm')
      expect(gm.paths.find(path => path.kind === 'bridge')?.layerId).toBe('bridge-layer')
      expect(gm.props.find(prop => prop.category === 'bridge-rail')?.layerId).toBe('rail-layer')
      expect(view.layers).toBeUndefined()
      expect([...view.paths, ...view.props].every(entity => entity.layerId === undefined)).toBe(true)
      expect(buildTerrain(gm, samplePack, tracker).bridgeRailPoses).toEqual(bridgeRailPoses)
      group.updateMatrixWorld(true)
      const road = meshesNamed(group, 'road-ribbon')
      const deck = meshesNamed(group, 'bridge-end-ramp', 'bridge-deck-plank')
      for (const z of [20.17, 20.75, 21.33]) {
        expect(heightAt(road, 30.998, z)).toBeDefined()
        expect(heightAt(road, 38.502, z)).toBeDefined()
        expect(heightAt(deck, 31.002, z)).toBeDefined()
        expect(heightAt(deck, 38.498, z)).toBeDefined()
      }
      for (const x of [19.074, 19.674, 20.274]) {
        expect(heightAt(road, x, 17.501)).toBeDefined()
        expect(heightAt(road, x, 17.367)).toBeDefined()
      }
      expect(bridgeRailPoses.size).toBe(8)
      expect(meshesNamed(group, 'path-rail-post')).toHaveLength(0)
      for (const prop of view.props.filter(prop => prop.volumeKind === 'rail')) {
        const rail = buildPropNode(prop, view, samplePack, tracker, 'high')
        rail.updateMatrixWorld(true)
        const feet: THREE.Vector3[] = []
        rail.traverse(node => {
          if (!(node instanceof THREE.Mesh)) return
          const bounds = new THREE.Box3().setFromObject(node, true)
          if (bounds.max.y - bounds.min.y < 0.65) return
          const center = bounds.getCenter(new THREE.Vector3()).setY(bounds.min.y)
          feet.push(rail.worldToLocal(center))
        })
        expect(feet).toHaveLength(3)
        applyBridgeRailPose(rail, bridgeRailPoses.get(prop.id))
        rail.updateMatrixWorld(true)
        expect(rail.userData.entity.id).toBe(prop.id)
        expect(rail.position.y).toBeGreaterThan(0.20)
        for (const local of feet) {
          const foot = local.applyMatrix4(rail.matrixWorld)
          const deckY = heightAt(deck, foot.x, foot.z) ?? heightAt(deck, foot.x + 0.02, foot.z)!
          expect(foot.y - deckY).toBeLessThan(0.015)
          expect(foot.y - deckY).toBeGreaterThan(-0.065)
        }
      }

      const hiddenBridge = { ...world, paths: world.paths.map(path => path.kind === 'bridge' ? { ...path, visibility: 'gm' as const } : path) }
      const hiddenDoor = { ...hiddenBridge, walls: world.walls.map(wall => ({ ...wall,
        openings: wall.openings.map(opening => ({ ...opening, secret: true, revealed: false })) })) }
      const publicTerrain = buildTerrain(filterWorldForAudience(hiddenDoor, 'player'), samplePack, tracker)
      publicTerrain.group.updateMatrixWorld(true)
      expect(publicTerrain.bridgeRailPoses.size).toBe(0)
      const publicRoad = meshesNamed(publicTerrain.group, 'road-ribbon')
      expect(heightAt(publicRoad, 30.998, 20.17)).toBeUndefined()
      expect(heightAt(publicRoad, 19.074, 17.501)).toBeUndefined()
    } finally { tracker.disposeAll(); samplePack.disposeTextures() }
  })

  it('restores a cancelled drag and exports the same rail position after a material or quality change', async () => {
    const engine = testEngine()
    const enginePack = { ...createFantasyMedievalPack(), getSurfaceMaterial: () => surface, buildProp: () => null }
    const row = railsFor(bridge, 1, centers)
    const view = fixtureView([bridge], row)
    const rail = () => engine.getExportSceneRoot()!.children.find(node => node.userData.entity?.id === row[0].id)!
    vi.stubGlobal('FileReader', class {
      result: ArrayBuffer | null = null
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(result => {
          this.result = result
          this.onloadend?.()
        })
      }
    })
    try {
      engine.loadView(view, enginePack)
      const pose = rail().position.clone()
      expect(pose.y).toBeGreaterThan(0.20)
      rail().position.x += 0.15
      engine.nudgePropTransform(row[0].id, {})
      expect(rail().position.x).toBeCloseTo(pose.x + 0.15)
      rail().position.x = row[0].positionMm.x / 1000
      rail().position.z = row[0].positionMm.y / 1000
      engine.nudgePropTransform(row[0].id, {})
      expect(rail().position).toEqual(pose)
      engine.setSurfaceTextureMode('pure-3d')
      expect(rail().position).toEqual(pose)
      engine.setQuality('balanced')
      expect(rail().position).toEqual(pose)

      const glb = await exportThreeGroupToGlb(engine.getExportSceneRoot()!)
      const jsonLength = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true)
      const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)))
      const props = json.nodes.filter((node: { name?: string }) => node.name === 'prop')
      expect(props).toHaveLength(4)
      expect(props[0].matrix.slice(12, 15)).toEqual(pose.toArray())
      expect(Math.abs(props[0].matrix[1])).toBeGreaterThan(0.1)
    } finally { engine.dispose(); enginePack.disposeTextures(); vi.unstubAllGlobals() }
  })
})
