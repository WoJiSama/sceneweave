import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { describe, expect, it, vi } from 'vitest'
import { buildArchitecture } from './architecture.js'
import type { EffectFrame } from './effect-frame.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildExtendedRoofProfile, roofHidesPoint, type PlanPolygon } from './roof-miter.js'
import { makeRoofTileGeometry, RoofTileLod } from './roof-tiles.js'

const frame: EffectFrame = { quality: 'high', fast: false, purpose: 'viewport', generation: 1, elapsed: 2,
  widthPx: 900, heightPx: 700, allowReflection: false, allowNeighbourSamples: true }
const recipe = { widthMm: 310, courseMm: 280, archMm: 42, tintSpread: .16, profile: 'clay' } as const
const rectangle = (x: number, z: number, width: number, length: number): PlanPolygon =>
  [[[x, z], [x + width, z], [x + width, z + length], [x, z + length]]]

function camera(x: number, y: number, z: number, look: THREE.Vector3) {
  const camera = new THREE.PerspectiveCamera(45, 1.4, .1, 1000)
  camera.position.set(x, y, z)
  camera.lookAt(look)
  return camera
}

function createLod() {
  const tracker = new ResourceTracker()
  const root = new THREE.Group()
  const lod = new RoofTileLod(root, tracker)
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#845145' }))
  const add = (envelope: ReturnType<typeof buildExtendedRoofProfile>['envelope'], neighbours: typeof envelope[] = []) => {
    const group = new THREE.Group()
    group.userData.buildingId = envelope.id
    root.add(group)
    lod.add({ root: group, envelope, neighbours, recipe, packId: 'fixture', material, trim: material })
    return group
  }
  return { root, lod, add, tracker }
}

const gable = (id: string, footprint = rectangle(0, 0, 8, 6), ridgeAxis: 'x' | 'y' = 'x') =>
  buildExtendedRoofProfile(footprint, { style: 'gable', pitchDeg: 40, ridgeAxis, id }, 3).envelope

function instances(root: THREE.Object3D) {
  const result: THREE.InstancedMesh[] = []
  root.traverse(node => { if (node instanceof THREE.InstancedMesh) result.push(node) })
  return result
}

function cutTiles(root: THREE.Object3D) {
  return root.getObjectsByProperty('name', 'roof-tiles-cut') as THREE.Mesh[]
}

describe('profiled roof tile geometry', () => {
  it('forms a shell with a wider curved surface, back faces and repeatable UVs', () => {
    const high = makeRoofTileGeometry('clay', true)
    const medium = makeRoofTileGeometry('clay', false)
    const p = high.getAttribute('position'), n = high.getAttribute('normal'), uv = high.getAttribute('uv')
    expect(p.getY(2)).toBeGreaterThan(p.getY(0) + .8)
    expect(n.getY(2)).toBeGreaterThan(.8)
    const back = p.count / 2
    expect(n.getY(back + 2)).toBeLessThan(-.78)
    expect(uv.count).toBe(p.count)
    expect(high.index!.count).toBeGreaterThan(medium.index!.count * 2)
    high.dispose()
    medium.dispose()
  })

  it('wakes roof courses incrementally and changes screen detail without rebuilding already-present tiles', () => {
    const { root, lod, add, tracker } = createLod()
    try {
      const roof = add(gable('house', rectangle(0, 0, 13, 10)))
      const away = add(gable('distant', rectangle(330, 0, 15, 12)))
      expect(instances(root)).toEqual([])
      const look = new THREE.Vector3(6, 5, 5)
      const close = camera(9, 12, 13, look)
      const first = lod.update(close, frame)
      expect(first).toMatchObject({ pending: true, nearBuildings: 1 })
      const high = lod.update(close, { ...frame, purpose: 'capture' })
      expect(high.tileInstances).toBeGreaterThan(900)
      expect(high.clippedTiles).toBeGreaterThan(40)
      expect(cutTiles(roof).every(mesh => mesh.geometry.hasAttribute('uv') && mesh.geometry.hasAttribute('normal'))).toBe(true)
      expect(instances(away)).toEqual([])
      const mesh = instances(roof)[0]
      expect(mesh.name).toBe('roof-tile-instances')
      expect(mesh.parent!.userData.packId).toBe('fixture')
      const matrix = new THREE.Matrix4()
      mesh.getMatrixAt(0, matrix)
      const normal = new THREE.Vector3(0, 1, 0).transformDirection(matrix)
      expect(normal.y).toBeCloseTo(Math.cos(40 * Math.PI / 180), 3)
      const highGeometry = mesh.geometry
      const steady = lod.update(close, frame)
      expect(lod.update(close, frame).revision).toBe(steady.revision)
      const medium = camera(18, 23, 29, look)
      expect(lod.update(medium, frame).nearBuildings).toBe(0)
      expect(mesh.geometry.index!.count).toBeLessThan(highGeometry.index!.count)
      expect(mesh.castShadow).toBe(false)
      expect(cutTiles(roof).every(mesh => !mesh.visible)).toBe(true)
      expect(lod.update(close, { ...frame, fast: true }).tileInstances).toBe(0)
      expect(mesh.parent!.parent!.visible).toBe(false)
      expect(lod.update(close, frame).tileInstances).toBe(high.tileInstances)
      expect(mesh.geometry).toBe(highGeometry)
      expect(roof.getObjectByName('roof-ridge-tiles')).toBeInstanceOf(THREE.Mesh)
      expect(roof.getObjectByName('roof-eave-brackets')).toBeInstanceOf(THREE.Mesh)
    } finally { tracker.disposeAll() }
  })

  it('clips staggered courses at courthouse holes and intersecting hip and gable slopes', () => {
    const { lod, add, tracker } = createLod()
    try {
      const courtyard = gable('a')
      courtyard.holes = [rectangle(1, 1, 2.3, 1.6)[0]]
      const wing = buildExtendedRoofProfile(rectangle(4, 3, 6, 9), { style: 'hip', pitchDeg: 45, ridgeAxis: 'y', id: 'b' }, 3).envelope
      const roof = add(courtyard, [wing])
      add(wing, [courtyard])
      const view = camera(10, 15, 17, new THREE.Vector3(5, 5, 5))
      const metrics = lod.update(view, { ...frame, purpose: 'export' })
      expect(metrics.clippedTiles).toBeGreaterThan(30)
      expect(metrics.tileInstances).toBeGreaterThan(700)
      const box = new THREE.Box3(new THREE.Vector3(1.004, -10, 1.004), new THREE.Vector3(3.296, 20, 2.596))
      const point = new THREE.Vector3()
      for (const cut of cutTiles(roof)) {
        const locations = cut.geometry.getAttribute('position')
        for (let i = 0; i < locations.count; i++) {
          point.fromBufferAttribute(locations, i)
          expect(box.containsPoint(point)).toBe(false)
          expect(roofHidesPoint(wing, point.x, point.y + .001, point.z)).toBe(false)
        }
      }
      const matrix = new THREE.Matrix4()
      for (const chunk of instances(roof)) for (let i = 0; i < chunk.count; i++) {
        chunk.getMatrixAt(i, matrix)
        expect(box.containsPoint(point.setFromMatrixPosition(matrix))).toBe(false)
      }
    } finally { tracker.disposeAll() }
  })

  it('exports the same stable course transforms and colours alongside the clipped static meshes', async () => {
    vi.stubGlobal('FileReader', class {
      result: ArrayBuffer | null = null
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(buffer => { this.result = buffer; this.onloadend?.() })
      }
    })
    const next = () => {
      const fixture = createLod()
      fixture.add(gable('repeat'))
      fixture.lod.update(camera(6, 12, 8, new THREE.Vector3(4, 4, 3)), { ...frame, purpose: 'export' })
      return fixture
    }
    const a = next(), b = next()
    try {
      expect(instances(a.root)[0].instanceMatrix.array).toEqual(instances(b.root)[0].instanceMatrix.array)
      expect(instances(a.root)[0].instanceColor?.array).toEqual(instances(b.root)[0].instanceColor?.array)
      const glb = await exportThreeGroupToGlb(a.root)
      const chunkLength = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true)
      const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + chunkLength)))
      expect(json.extensionsUsed).toContain('EXT_mesh_gpu_instancing')
      expect(json.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'roof-tile-instances', extensions: {
          EXT_mesh_gpu_instancing: { attributes: expect.objectContaining({ _COLOR_0: expect.any(Number) }) },
        } }),
        expect.objectContaining({ name: 'roof-tiles-cut', mesh: expect.any(Number) }),
      ]))
    } finally {
      vi.unstubAllGlobals()
      a.tracker.disposeAll()
      b.tracker.disposeAll()
    }
  })
})

describe('tile LOD through filtered world architecture', () => {
  it('tiles a rotated radial tower and keeps packages without a roof recipe unchanged', () => {
    const pack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    try {
      const doc = createBlankWorld({ widthMm: 24_000, heightMm: 18_000, theme: 'indoor' })
      const store = new WorldStore(doc)
      const tower = store.addRoundTower({ floorId: doc.floors[0].id, radiusMm: 2200, centerMm: { x: 5000, y: 6000 } })!
      expect(store.updateBuildingProfile(tower.buildingId, { attachments: { towerPennant: false } })).toBe(true)
      expect(store.updateBuildingProfile(tower.buildingId, { attachments: { towerPennant: true } })).toBe(true)
      expect(store.rotateRooms([tower.roomId], 22)).toBe(true)
      const gm = filterWorldForAudience(store.getSnapshot(), 'gm')
      const architecture = buildArchitecture(gm, pack, tracker)
      const scope = camera(9, 13, 13, new THREE.Vector3(5, 8, 6))
      const metrics = architecture.updateDetails!(scope, { ...frame, purpose: 'export' })
      expect(metrics.tileInstances).toBeGreaterThan(150)
      const spiral = architecture.group.getObjectByName('tower-fish-scale-tiles') as THREE.InstancedMesh
      expect(spiral).toBeInstanceOf(THREE.InstancedMesh)
      const flag = architecture.group.getObjectByName('tower-pennant') as THREE.Mesh
      expect(flag.customDepthMaterial).toBeInstanceOf(THREE.MeshDepthMaterial)
      expect(flag.customDistanceMaterial).toBeInstanceOf(THREE.MeshDistanceMaterial)
      architecture.updateWind(3, new THREE.Vector2(1, .4), 100)
      const firstAngle = flag.rotation.y
      architecture.updateWind(6, new THREE.Vector2(1, .4), 100)
      expect(flag.rotation.y).not.toBe(firstAngle)
      architecture.applyRoofMode('floor', scope.position)
      expect(architecture.updateDetails!(scope, { ...frame, purpose: 'export' }).tileInstances).toBe(0)
      const legacy = buildArchitecture(gm, { ...pack, renderRecipe: undefined }, tracker)
      expect(legacy.updateDetails).toBeUndefined()
      expect(instances(legacy.group)).toEqual([])
      expect(legacy.group.getObjectByName('tower-spire-roof')).toBeInstanceOf(THREE.Mesh)
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })
})
