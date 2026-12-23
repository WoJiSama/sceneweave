import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type SolidIntervalV2, type WorldViewV2 } from '@sceneweave/core'
import { planEdgeEcology } from '@sceneweave/terrain'
import { connectedLip, hangingRoots, planHangingRoots } from './hanging-roots.js'
import { ResourceTracker } from './resource-tracker.js'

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
  return (group.getObjectByName('edge-ecology')?.children ?? []) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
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

  it('projects the accepted cascades without changing their roots or filling the bare arc', () => {
    const view = filterWorldForAudience(island(), 'gm')
    const clusters = planHangingRoots(view)
    const { cascades } = planEdgeEcology({ view })
    expect(clusters.length).toBeGreaterThan(0)
    expect(clusters).toHaveLength(cascades.length)
    const perimeter = 82000
    expect(clusters.reduce((sum, c) => sum + c.widthMm, 0)).toBeLessThanOrEqual(perimeter * .30)
    for (const [i, c] of clusters.entries()) {
      expect(c.perimeterMm).toBe(perimeter)
      expect(c.widthMm).toBe(cascades[i].widthMm)
      expect(c.anchors.length).toBeGreaterThanOrEqual(2)
      expect(c.anchors.map(({ x, y }) => [x, y])).toEqual(cascades[i].branches.map(({ stations }) =>
        [stations[0].positionMm.x, stations[0].positionMm.y]))
      for (const other of clusters.slice(i + 1)) {
        const d = Math.abs(c.arcMm - other.arcMm)
        expect(Math.min(d, perimeter - d)).toBeGreaterThanOrEqual((c.widthMm + other.widthMm) / 2)
      }
    }
    expect(planHangingRoots({ ...view, environment: { ...view.environment, timeOfDay: 'night' } })).toEqual(clusters)
  })

  it('ignores water far below the rim, responds to a neighbouring live shore and leaves the spill clear', () => {
    const view = filterWorldForAudience(island(), 'gm')
    const dry = planHangingRoots(view)
    const water = (level: number): WorldViewV2 => ({ ...view, terrainAreas: [...view.terrainAreas, {
      id: 'pool', floorId: view.floor.id, kind: 'water', priority: 2, material: 'water-stream', visibility: 'public',
      polygonMm: rect(24500,7000,4000,4000), elevationMm: level - 200,
      fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm: level },
    }] })
    expect(planHangingRoots(water(0))).toEqual(dry)
    const wet = water(16000)
    const moisture = (v: WorldViewV2) => Math.max(...planEdgeEcology({ view: v }).pockets.map(p => p.moisture))
    expect(moisture(wet)).toBeGreaterThan(moisture(view))
    wet.spills = [{ sourceAreaId: 'pool', sourceFloorId: wet.floor.id, edgeMm: [p(24000,6000),p(24000,12000)],
      sourceElevationMm: 16000, landingElevationMm: 0, landingKind: 'ocean', landingOffsetMm: p(2000,0) }]
    const blocked = planEdgeEcology({ view: wet })
    expect(blocked.pockets.length).toBeGreaterThan(0)
    for (const { boundsMm: b } of [...blocked.pockets, ...blocked.cascades]) {
      expect(b.maxX < 24000 || b.minX > 26000 || b.maxY < 6000 || b.minY > 12000).toBe(true)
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
        expect(bounds.max.x).toBeLessThan(31)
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
})
