import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience, parseWorldBlueprint, type PathV2, type PointMm, type PropV2, type WorldViewV2 } from '@sceneweave/core'
import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { createEmptyHeightfield, encodeHeightfieldRle } from '@sceneweave/terrain'
import { applyBridgeRailPose } from './bridge-railings.js'
import { SceneweaveThreeEngine } from './engine.js'
import { buildPropNode } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'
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

function testEngine(): SceneweaveThreeEngine {
  const browser = { devicePixelRatio: 1, requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn() }
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const canvas = Object.assign(new EventTarget(), { ownerDocument, style: {}, clientWidth: 800, clientHeight: 600, remove: vi.fn() })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  const renderer = { domElement: canvas, shadowMap: {}, renderLists: { dispose: vi.fn() }, getPixelRatio: () => 1,
    setSize: vi.fn(), render: vi.fn(), dispose: vi.fn(), forceContextLoss: vi.fn() }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  return new SceneweaveThreeEngine(container, { quality: 'high' })
}

describe('3D road ends', () => {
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
      expect(new Set(hits.map(hit => hit.object.userData.pathId))).toEqual(new Set(['north', 'west']))
      for (const hit of hits) {
        expect(hit.uv?.x).toBeCloseTo(5.21 / town.repeatMeters[0], 5)
        expect(hit.uv?.y).toBeCloseTo(6.12 / town.repeatMeters[1], 5)
      }
      ray.ray.origin.z = 9.12
      const viewWithLegacy = ray.intersectObjects(roads)
      expect(viewWithLegacy.find(hit => hit.object.userData.pathId === 'legacy')?.uv?.y).toBeLessThan(1)
    } finally { tracker.disposeAll() }
  })
})

function railsFor(bridge: PathV2, side: -1 | 1, centers: number[]): PropV2[] {
  return centers.map(x => ({ id: `${side}/${x}`, floorId: bridge.floorId, name: 'Rail', category: 'bridge-rail',
    volumeKind: 'rail', layer: 'object', elevationMm: bridge.elevationMm, visibility: 'public', rotationDeg: 0,
    sizeMm: { width: 1596, height: 1050, depth: 220 }, positionMm: { x, y: bridge.centerlineMm[0].y + side * 1065 } }))
}

describe('bridge rail compatibility', () => {
  const bridge = path('bridge', points([[2000, 6000], [9500, 6000]]), { kind: 'bridge', widthMm: 1650, railing: true })
  const centers = [3120, 4720, 6320, 7920]

  it('preserves authored independent rails and removes automatic rail overlap only for the matched span', () => {
    const row = railsFor(bridge, 1, centers)
    const isolated = railsFor(bridge, -1, [6320])[0]
    const raised = { ...railsFor(bridge, -1, [4720])[0], elevationMm: 130 }
    const tracker = new ResourceTracker()
    try {
      const view = slope(fixtureView([bridge], [...row, isolated, raised]))
      const { group, bridgeRailPoses } = buildTerrain(view, pack, tracker)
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
