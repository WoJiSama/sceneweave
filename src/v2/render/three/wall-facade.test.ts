import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore, type PointMm, type WallStyleKind } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { describe, expect, it, vi } from 'vitest'
import { buildArchitecture } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'
import { addWallFacadeDetails, prepareWallFacades, type WallFacade } from './wall-facade.js'
import { WallRenderBatches } from './wall-render-batches.js'

function rectangle(x: number, z: number): PointMm[] {
  return [{ x, y: z }, { x: x + 7000, y: z }, { x: x + 7000, y: z + 6000 }, { x, y: z + 6000 }]
}

function streetFixture(style: WallStyleKind) {
  const world = createBlankWorld({ theme: 'indoor', widthMm: 30_000, heightMm: 18_000 })
  const store = new WorldStore(world)
  const floorId = world.floors[0].id
  const house = (x: number, z: number, visibility: 'public' | 'gm' = 'public') => store.addRoom({
    floorId, polygonMm: rectangle(x, z), purpose: 'street-building', wallStyle: style, visibility,
  })!.buildingId
  const first = house(1000, 1000)
  const second = house(11_000, 1000)
  const existing = house(21_000, 1000)
  const hidden = house(1000, 10_000, 'gm')
  const wall = store.getSnapshot().walls.find(wall => wall.buildingId === first && wall.startMm.y === 1000 && wall.endMm.y === 1000)!
  expect(store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 1600, widthMm: 1050 })).toBeTruthy()
  expect(store.addOpening(wall.id, { kind: 'window', centerOffsetMm: 4900, widthMm: 1050, sillMm: 900 })).toBeTruthy()
  const snapshot = store.getSnapshot()
  const doc = {
    ...snapshot,
    buildings: snapshot.buildings.map((building, index) => building.id === existing ? building
      : { ...building, facade: { seed: 117 + index * 31, weathering: 1 } }),
  }
  return { doc, first, second, existing, hidden }
}

function facadeMeshes(group: THREE.Group, name: 'corner' | 'stain' | 'moss'): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] {
  return group.getObjectsByProperty('name', `wall-facade-${name}`) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
}

describe('street building facade geometry', () => {
  it('makes physical timber caps meet at both halves of a miter and follow the source wall', () => {
    const { doc, first, existing, hidden } = streetFixture('plaster-timber')
    const view = filterWorldForAudience(doc, 'player')
    const pack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    try {
      const architecture = buildArchitecture(view, pack, tracker)
      const { group } = architecture
      group.updateMatrixWorld(true)
      const corners = facadeMeshes(group, 'corner')
      expect(corners).toHaveLength(8)
      expect(new Set(corners.map(corner => corner.material)).size).toBe(1)
      expect(corners.every(mesh => mesh.castShadow && mesh.receiveShadow && mesh.userData.ignorePlacement)).toBe(true)
      const ids = new Set(corners.map(corner => corner.userData.wallId))
      expect(view.walls.filter(wall => ids.has(wall.id)).every(wall => wall.buildingId !== existing)).toBe(true)
      expect(view.walls.some(wall => wall.buildingId === hidden)).toBe(false)

      const endAtCorner = (point: PointMm) => point.x === 1000 && point.y === 1000
      const joint = view.walls.filter(wall => wall.buildingId === first && (endAtCorner(wall.startMm) || endAtCorner(wall.endMm)))
      const jointMeshes = corners.filter(corner => joint.some(wall => wall.id === corner.userData.wallId))
      expect(jointMeshes).toHaveLength(2)
      const relief = pack.getFacadeStyle!('plaster-timber')!.corner!.reliefMm
      const outside = 1 - (joint[0].thicknessMm / 2 + relief) / 1000
      const foot = new THREE.Vector3(outside, joint[0].elevationMm / 1000, outside)
      for (const mesh of jointMeshes) {
        const position = mesh.geometry.getAttribute('position')
        expect(Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i)
          .applyMatrix4(mesh.matrixWorld).distanceTo(foot)).some(distance => distance < 0.000001)).toBe(true)
      }
      architecture.applyRoofMode('floor', new THREE.Vector3())
      group.updateMatrixWorld(true)
      for (const mesh of jointMeshes) {
        expect(new THREE.Box3().setFromObject(mesh).max.y).toBeCloseTo((joint[0].elevationMm + joint[0].heightMm * 0.65) / 1000)
      }

      const dispose = vi.spyOn(jointMeshes[0].geometry, 'dispose')
      tracker.disposeAll()
      expect(dispose).toHaveBeenCalledOnce()
    } finally {
      tracker.disposeAll()
      pack.disposeTextures()
    }
  })

  it('keeps deterministic stone staining off openings and wall ends and reuses identical opaque wall shapes', () => {
    const { doc, first } = streetFixture('tavern-masonry')
    const pack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    let batches: WallRenderBatches | undefined
    try {
      const view = filterWorldForAudience(doc, 'gm')
      const { group } = buildArchitecture(view, pack, tracker)
      const repeated = buildArchitecture(view, pack, tracker).group
      const stains = facadeMeshes(group, 'stain')
      const moss = facadeMeshes(group, 'moss')
      const corners = facadeMeshes(group, 'corner')
      expect(stains.length).toBeGreaterThan(0)
      expect(moss.length).toBeGreaterThan(0)
      expect(corners).toHaveLength(12)
      expect(corners[0].geometry.getAttribute('position').count).toBeGreaterThan(6 * 24)
      expect(new Set(stains.map(mesh => mesh.material)).size).toBe(1)
      expect(new Set(moss.map(mesh => mesh.material)).size).toBe(1)
      const positions = (meshes: THREE.Mesh[]) => meshes.map(mesh => mesh.geometry.getAttribute('position').array)
      expect(positions(stains)).toEqual(positions(facadeMeshes(repeated, 'stain')))
      expect(positions(moss)).toEqual(positions(facadeMeshes(repeated, 'moss')))
      expect(stains.some(mesh => view.walls.some(wall => wall.id === mesh.userData.wallId && wall.buildingId === first && wall.openings.length === 2))).toBe(true)
      for (const mesh of [...stains, ...moss]) {
        expect(mesh.castShadow).toBe(false)
        expect(mesh.receiveShadow).toBe(true)
        expect(mesh.material.transparent).toBe(false)
        expect(mesh.userData.ignorePlacement).toBe(true)
        const wall = view.walls.find(wall => wall.id === mesh.userData.wallId)!
        const length = Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y) / 1000
        const position = mesh.geometry.getAttribute('position')
        expect(position.count).toBeLessThanOrEqual(30)
        for (let i = 0; i < position.count; i++) {
          const x = position.getX(i)
          expect(x).toBeGreaterThan(0.36)
          expect(x).toBeLessThan(length - 0.36)
          expect(position.getY(i)).toBeLessThan(0.35)
          for (const opening of wall.openings.filter(opening => opening.sillMm < 280)) {
            expect(Math.abs(x - opening.centerOffsetMm / 1000)).toBeGreaterThan(opening.widthMm / 2000 + 0.07)
          }
        }
      }

      const scene = new THREE.Scene().add(group)
      batches = new WallRenderBatches(group, tracker)
      scene.add(batches.group)
      scene.updateMatrixWorld(true)
      batches.render(() => {
        const shared = batches!.group.children.find(child => child.visible && child instanceof THREE.InstancedMesh) as THREE.InstancedMesh
        expect(shared.count).toBeGreaterThanOrEqual(2)
        expect(shared.material).toContain(corners[0].material)
      }, true, true)

      const dryView = { ...view, buildings: view.buildings.map(building => building.facade
        ? { ...building, facade: { ...building.facade, weathering: 0 } } : building) }
      const dry = buildArchitecture(dryView, pack, tracker).group
      expect(facadeMeshes(dry, 'corner')).toHaveLength(corners.length)
      expect(facadeMeshes(dry, 'stain')).toHaveLength(0)
      expect(facadeMeshes(dry, 'moss')).toHaveLength(0)
    } finally {
      batches?.dispose()
      tracker.disposeAll()
      pack.disposeTextures()
    }
  })

  it('keeps high-window base stains on the projecting plinth and keeps seeded patterns stable when moved or rotated', () => {
    const { doc, first } = streetFixture('tavern-masonry')
    const wall = doc.walls.find(item => item.buildingId === first && item.openings.length === 2)!
    const material = new THREE.MeshStandardMaterial()
    const facade: WallFacade = { seed: 44, weathering: 1, baseWeathering: { patchesPerMeter: 3, stain: material, moss: material } }
    const openings = [{ left: 2, right: 4, sill: 0.9, head: 2 }]
    const make = (source = wall, options: { seed?: number; multiplier?: number; facade?: WallFacade } = {}) => {
      const group = new THREE.Group()
      addWallFacadeDetails(group, { wall: source, length: 6, height: 3, thickness: 0.2, outward: 1,
        openings, corners: [], plinth: { height: 0.185, protrusion: 0.063 },
        seed: options.seed ?? 123, weatheringMultiplier: options.multiplier }, options.facade ?? facade)
      return group
    }
    try {
      const original = make()
      const translated = make({ ...wall, startMm: { x: 50_000, y: 25_000 }, endMm: { x: 50_000, y: 31_000 } })
      const stains = facadeMeshes(original, 'stain')
      expect(stains).toHaveLength(1)
      expect(stains[0].geometry.getAttribute('position').array).toEqual(facadeMeshes(translated, 'stain')[0].geometry.getAttribute('position').array)
      expect(stains[0].geometry.getAttribute('position').array).not.toEqual(facadeMeshes(make(wall, { seed: 124 }), 'stain')[0].geometry.getAttribute('position').array)
      const position = stains[0].geometry.getAttribute('position')
      expect(Array.from({ length: position.count }, (_, i) => position.getX(i)).some(x => x > 2 && x < 4)).toBe(true)
      for (let i = 0; i < position.count; i++) {
        const y = position.getY(i), z = position.getZ(i)
        expect(y).toBeLessThanOrEqual(0.280001)
        expect(z).toBeCloseTo(0.1 + (y <= 0.185001 && z > 0.15 ? 0.063 : 0) + 0.0022, 5)
      }
      const runoff = original.getObjectByName('wall-facade-runoff') as THREE.Mesh | undefined
      if (runoff) {
        const points = runoff.geometry.getAttribute('position')
        for (let i = 0; i < points.count; i++) {
          expect(points.getY(i)).toBeLessThan(0.9 - 0.08)
          expect(points.getZ(i)).toBeCloseTo(0.1022, 5)
        }
      }
      expect(facadeMeshes(make(wall, { facade: { ...facade, weathering: 0 } }), 'stain')).toHaveLength(0)
      expect(facadeMeshes(make(wall, { multiplier: 0 }), 'stain')).toHaveLength(0)
    } finally { material.dispose() }
  })

  it('resolves facade finishes from each wall style in a mixed building', () => {
    const { doc, first } = streetFixture('plaster-timber')
    const building = doc.buildings.find(item => item.id === first)!
    const source = doc.walls.find(item => item.buildingId === first)!
    const walls = [source, { ...source, id: `${source.id}-stone`, style: 'tavern-masonry' as const }]
    const tracker = new ResourceTracker()
    const pack = createFantasyMedievalPack()
    try {
      const facades = prepareWallFacades([building], pack, tracker, walls)
      expect(facades.get(walls[0].id)?.corner?.kind).toBe(pack.getFacadeStyle!('plaster-timber')!.corner!.kind)
      expect(facades.get(walls[1].id)?.corner?.kind).toBe(pack.getFacadeStyle!('tavern-masonry')!.corner!.kind)
      expect(facades.get(walls[0].id)?.corner?.kind).not.toBe(facades.get(walls[1].id)?.corner?.kind)
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })
})
