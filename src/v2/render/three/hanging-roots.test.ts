import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type SolidIntervalV2, type WorldViewV2 } from '@sceneweave/core'
import { connectedLip, hangingRoots, planHangingRoots } from './hanging-roots.js'
import { ResourceTracker } from './resource-tracker.js'
import { setSurfaceDetailFrame } from './surface-detail.js'

const p = (x: number, y: number) => ({ x, y })
const rect = (x: number, y: number, w: number, h: number) => [p(x,y), p(x+w,y), p(x+w,y+h), p(x,y+h)]
function island(rootDensity = 1) {
  const doc = createBlankWorld({ widthMm: 52000, heightMm: 24000 })
  const floor = doc.floors[0]
  floor.terrainDomain = 'patches'
  floor.elevationMm = 16000
  doc.relations = { enabled: false, spatialVersion: 2 }
  doc.terrainAreas = [{ ...doc.terrainAreas[0], polygonMm: rect(2000,2000,22000,19000),
    elevationMm: floor.elevationMm, groundSupport: { mode: 'floating', rootDensity, seed: 19 } }]
  return doc
}

function mount(view: WorldViewV2, tracker: ResourceTracker) {
  const group = new THREE.Group()
  hangingRoots(view, 'high', tracker, group)
  return group.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
}

describe('floating rim vegetation', () => {
  it('allocates nothing for zero density, non-floating floors or a completely obstructed rim', () => {
    const tracker = new ResourceTracker()
    const lease = vi.spyOn(tracker, 'trackSharedTexture')
    const obstructed = filterWorldForAudience(island(), 'player')
    obstructed.privacyMasks.push({ id: 'mask', floorId: obstructed.floor.id, outerMm: rect(0,0,52000,24000), holesMm: [] })
    for (const view of [filterWorldForAudience(island(0), 'gm'), filterWorldForAudience(createBlankWorld(), 'gm'), obstructed]) {
      expect(mount(view, tracker)).toEqual([])
      expect(tracker.getStats()).toEqual({ materials: 0, textures: 0, geometries: 0 })
    }
    expect(lease).not.toHaveBeenCalled()
    tracker.disposeAll()
  })

  it('reserves at least 60% of the arc and keeps grouped shoots separated across the wrap', () => {
    const view = filterWorldForAudience(island(), 'gm')
    const clusters = planHangingRoots(view)
    expect(clusters.length).toBeGreaterThan(4)
    const perimeter = 82000
    expect(clusters.reduce((sum, c) => sum + c.widthMm + 850, 0)).toBeLessThanOrEqual(perimeter * .4)
    for (const [i, c] of clusters.entries()) {
      expect(c.perimeterMm).toBe(perimeter)
      expect(c.anchors.length).toBeGreaterThanOrEqual(3)
      expect(c.anchors.length).toBeLessThanOrEqual(5)
      expect(c.widthMm).toBeGreaterThanOrEqual(500)
      expect(c.widthMm).toBeLessThanOrEqual(1800)
      expect(c.spacingMm).toBeGreaterThanOrEqual(4000)
      expect(c.spacingMm).toBeLessThanOrEqual(9000)
      for (const other of clusters.slice(i + 1)) {
        const d = Math.abs(c.arcMm - other.arcMm)
        expect(Math.min(d, perimeter - d)).toBeGreaterThanOrEqual(Math.max(c.spacingMm, other.spacingMm))
      }
    }
    expect(planHangingRoots({ ...view, environment: { ...view.environment, timeOfDay: 'night' } })).toEqual(clusters)
  })

  it('ignores water far below the rim, prefers a neighbouring live shore and leaves the spill clear', () => {
    const view = filterWorldForAudience(island(), 'gm')
    const dry = planHangingRoots(view)
    const water = (level: number): WorldViewV2 => ({ ...view, terrainAreas: [...view.terrainAreas, {
      id: 'pool', floorId: view.floor.id, kind: 'water', priority: 2, material: 'water-stream', visibility: 'public',
      polygonMm: rect(24500,7000,4000,4000), elevationMm: level - 200,
      fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm: level },
    }] })
    expect(planHangingRoots(water(0))).toEqual(dry)
    const wet = water(16000)
    const nearby = planHangingRoots(wet)
    expect(nearby[0].anchors[0].x).toBe(24000)
    expect(nearby).not.toEqual(dry)
    wet.spills = [{ sourceAreaId: 'pool', sourceFloorId: wet.floor.id, edgeMm: [p(24000,6000),p(24000,12000)],
      sourceElevationMm: 16000, landingElevationMm: 0, landingKind: 'ocean', landingOffsetMm: p(2000,0) }]
    const blocked = planHangingRoots(wet)
    expect(blocked.length).toBeGreaterThan(0)
    for (const { anchors } of blocked) for (const a of anchors) {
      if (a.x === 24000) expect(a.y < 4500 || a.y > 13500).toBe(true)
    }
  })

  it('follows the owning patch through an excavated column instead of taking the first slab', () => {
    const lower: SolidIntervalV2 = { floorId: 'f', entityId: 'low', bottomEntityId: 'low', top: 'ground', bottom: 'floating-rock',
      topElevationMm: 5000, bottomElevationMm: 1000 }
    const host: SolidIntervalV2 = { ...lower, entityId: 'summit', bottomEntityId: 'island', topElevationMm: 16000, bottomElevationMm: 10000 }
    const floor: SolidIntervalV2 = { ...host, top: 'excavation-floor', entityId: 'cave', topElevationMm: 11500 }
    const roof: SolidIntervalV2 = { ...host, bottom: 'excavation-ceiling', bottomEntityId: 'cave', bottomElevationMm: 15000 }
    expect(connectedLip([lower,host], [lower,floor,roof], 'island')).toBe(roof)
    expect(connectedLip([lower,host], [lower,floor], 'island')).toBeUndefined()
    expect(connectedLip([lower,host], [lower,host], 'missing')).toBeUndefined()
  })

  it('shares only atlas pixels between audiences and excludes the full leaf envelope of a masked ledge', () => {
    const doc = island()
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'private', visibility: 'gm', polygonMm: rect(31000,2000,18000,18000) })
    doc.privacyMasks.push({ floorId: doc.floors[0].id, id: 'cover', polygonMm: rect(0,0,12500,24000), preservePublicRooms: false })
    const gm = new ResourceTracker(), player = new ResourceTracker()
    try {
      const before = mount(filterWorldForAudience(doc, 'gm'), gm)
      const after = mount(filterWorldForAudience(doc, 'player'), player)
      expect(before).toHaveLength(2)
      expect(after).toHaveLength(2)
      expect(before[1].material.map).toBe(after[1].material.map)
      for (let i = 0; i < 2; i++) {
        expect(before[i].geometry).not.toBe(after[i].geometry)
        expect(new THREE.Box3().setFromObject(before[i]).max.x).toBeGreaterThan(31)
        const bounds = new THREE.Box3().setFromObject(after[i])
        expect(bounds.min.x).toBeGreaterThan(12.5)
        expect(bounds.max.x).toBeLessThan(26)
      }
      const dispose = vi.spyOn(after[1].material.map!, 'dispose')
      gm.disposeAll()
      expect(dispose).not.toHaveBeenCalled()
      player.disposeAll()
      expect(dispose).toHaveBeenCalledTimes(1)
    } finally {
      gm.disposeAll()
      player.disposeAll()
    }
  })

  it('draws two static batches with nested index prefixes through L0–L4, balanced and fast frames', () => {
    const tracker = new ResourceTracker()
    try {
      const meshes = mount(filterWorldForAudience(island(), 'gm'), tracker)
      expect(meshes).toHaveLength(2)
      const [stem, leaves] = meshes
      expect(stem.name).toBe('hanging-roots')
      expect(stem.material.map).toBeNull()
      const atlas = leaves.material.map as THREE.DataTexture
      expect(atlas.image).toMatchObject({ width: 256, height: 256 })
      expect(atlas.minFilter).toBe(THREE.LinearMipmapLinearFilter)
      expect(atlas.mipmaps.map(m => m.width)).toEqual([256,128,64,32,16,8,4,2,1])
      const coverage = atlas.mipmaps.slice(0, 6).map(mip => {
        const bytes = (mip as { data: Uint8Array }).data
        let passed = 0
        for (let i = 3; i < bytes.length; i += 4) if (bytes[i] / 255 >= .44) passed++
        return passed * 4 / bytes.length
      })
      expect(coverage.every(value => Math.abs(value - coverage[0]) < .035)).toBe(true)
      expect(atlas.colorSpace).toBe(THREE.SRGBColorSpace)
      const data = atlas.image.data!
      const variants = new Set<string>()
      for (let tile = 0; tile < 4; tile++) {
        let silhouette = ''
        for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
          const i = ((y + (tile >> 1) * 128) * 256 + x + (tile % 2) * 128) * 4
          if (data[i + 3] > 110) silhouette += x + '/' + y + ' '
          if (x < 8 || y < 8 || x >= 120 || y >= 120) expect(data[i + 3]).toBe(0)
          if (data[i + 3] === 0 && data[i + 7] > 110) expect(data[i + 1]).toBeGreaterThan(0)
        }
        expect(silhouette.length).toBeGreaterThan(1000)
        variants.add(silhouette)
      }
      expect(variants.size).toBe(4)
      for (const mesh of meshes) {
        const { geometry, material } = mesh
        expect(mesh.castShadow).toBe(false)
        expect(material).toMatchObject({ transparent: false, alphaTest: .44, depthWrite: true, side: THREE.DoubleSide, flatShading: false })
        expect(material.roughness).toBeGreaterThanOrEqual(.85)
        expect(material.roughness).toBeLessThanOrEqual(.92)
        const index = geometry.index!, initial = index.array.slice()
        const normals = geometry.getAttribute('normal')
        const n = new THREE.Vector3()
        for (let i = 0; i < normals.count; i++) expect(n.fromBufferAttribute(normals, i).length()).toBeCloseTo(1,5)
        expect(geometry.getAttribute('color').array.every(c => c >= 0 && c <= 1)).toBe(true)
        const draw = (detailScale: number, fast = false, quality: 'high' | 'balanced' = 'high') => {
          setSurfaceDetailFrame(tracker, { quality, fast, detailScale, purpose: 'viewport' })
          mesh.onBeforeRender({} as THREE.WebGLRenderer, new THREE.Scene(), new THREE.Camera(), geometry, material, new THREE.Group())
          expect(geometry.drawRange.start).toBe(0)
          return geometry.drawRange.count
        }
        const counts = [1,.85,.7,.55,.4].map(x => draw(x))
        expect(counts[0]).toBe(index.count)
        expect(counts.every((n, i) => !i || n < counts[i-1])).toBe(true)
        expect(draw(1, false, 'balanced')).toBe(counts[3])
        expect(draw(1, true)).toBe(counts[4])
        expect(draw(1)).toBe(index.count)
        expect(geometry.index).toBe(index)
        expect(index.array).toEqual(initial)
      }
    } finally { tracker.disposeAll() }
  })
})
