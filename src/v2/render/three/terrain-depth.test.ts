import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type TerrainAreaV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

type Surface = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

it('biases the wide-map plinth lip behind the ground at its original elevation', () => {
  const doc = createBlankWorld({ widthMm: 650_000, heightMm: 650_000 })
  const pack = createFantasyMedievalPack()
  const tracker = new ResourceTracker()
  try {
    const { group } = buildTerrain(filterWorldForAudience(doc, 'gm'), pack, tracker, 'blend-2d')
    const lip = group.getObjectByName('plinth-upper-edge') as Surface
    const ground = group.getObjectByName('terrain-ground') as Surface
    expect(lip.material).toMatchObject({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 })
    expect(ground.material.polygonOffset).toBe(false)
    for (const name of ['plinth-body', 'plinth-walnut-trim']) {
      expect((group.getObjectByName(name) as Surface).material.polygonOffset).toBe(false)
    }
    expect(new THREE.Box3().setFromObject(lip).max.y).toBeCloseTo(-0.004, 6)
    expect(new THREE.Box3().setFromObject(ground).max.y).toBe(0)
  } finally {
    tracker.disposeAll()
    pack.disposeTextures?.()
  }
})

it('looks up town materials for marked paths and ground, with the original lookup as fallback', () => {
  const doc = createBlankWorld({ widthMm: 12_000, heightMm: 12_000 })
  const [base] = doc.terrainAreas
  doc.terrainAreas.push(
    { ...base, id: 'town-yard', material: 'ground-gravel', elevationMm: 60, priority: 1, townSurface: true },
    { ...base, id: 'unknown-town-material', material: 'ground-rock', elevationMm: 130, priority: 2, townSurface: true },
  )
  const road = { floorId: base.floorId, kind: 'road', widthMm: 900, elevationMm: 160, visibility: 'public' } as const
  doc.paths.push(
    { ...road, id: 'town-road', centerlineMm: [{ x: 2000, y: 3000 }, { x: 9000, y: 3000 }], material: 'path-cobble', townSurface: true },
    { ...road, id: 'older-road', centerlineMm: [{ x: 2000, y: 7000 }, { x: 9000, y: 7000 }], material: 'path-cobble' },
  )
  const pack = createFantasyMedievalPack()
  const town = vi.spyOn(pack, 'getTownGroundMaterial')
  const ordinary = vi.spyOn(pack, 'getSurfaceMaterial')
  const tracker = new ResourceTracker()
  try {
    const { group } = buildTerrain(filterWorldForAudience(doc, 'gm'), pack, tracker)
    expect(town.mock.calls.map(([, category]) => category)).toEqual(['ground-gravel', 'ground-rock', 'path-cobble'])
    expect(ordinary.mock.calls.map(([, category]) => category)).toEqual(expect.arrayContaining(['ground-grass', 'ground-rock', 'path-cobble']))
    expect(ordinary.mock.calls.some(([, category]) => category === 'ground-gravel')).toBe(false)
    const ribbon = (id: string) => group.children.find(node => node.name === 'road-ribbon' && node.userData.pathId === id) as Surface
    expect(ribbon('town-road').material.map?.name).toBe('fantasy-medieval/town/paving/color')
    expect(ribbon('older-road').material.map).toBeNull()
  } finally {
    tracker.disposeAll()
    pack.disposeTextures?.()
  }
})

it('leaves one visible ground face where same-height town paint overlaps', () => {
  const doc = createBlankWorld({ widthMm: 16_000, heightMm: 12_000 })
  const [base] = doc.terrainAreas
  const square = (x: number, y: number, side: number) =>
    [{ x, y }, { x: x + side, y }, { x: x + side, y: y + side }, { x, y: y + side }]
  const yard: TerrainAreaV2 = { ...base, id: 'yard', material: 'ground-gravel', townSurface: true,
    polygonMm: square(2000, 2000, 8000), priority: 1 }
  doc.terrainAreas.push(yard, { ...yard, id: 'lawn', material: 'ground-grass', polygonMm: square(4000, 4000, 4000), priority: 2 },
    { ...yard, id: 'legacy-patch', material: 'ground-rock', townSurface: false, polygonMm: square(12_000, 2500, 2000), priority: 1 })
  const pack = createFantasyMedievalPack()
  const tracker = new ResourceTracker()
  try {
    const { group } = buildTerrain(filterWorldForAudience(doc, 'gm'), pack, tracker)
    group.updateMatrixWorld(true)
    const ground = group.children.filter(node => node.name === 'terrain-ground')
    function visibleAt(x: number, z: number, ids: string[], elevation: number) {
      const hits = new THREE.Raycaster(new THREE.Vector3(x, 4, z), new THREE.Vector3(0, -1, 0)).intersectObjects(ground)
      expect(new Set(hits.map(hit => hit.object.userData.terrainId))).toEqual(new Set(ids))
      expect(hits[0].point.y).toBeCloseTo(elevation, 5)
    }
    visibleAt(1.3, 1.1, [base.id], 0)
    visibleAt(3.3, 3.1, ['yard'], 0.002)
    visibleAt(6.3, 6.1, ['lawn'], 0.004)
    visibleAt(12.3, 3.1, [base.id, 'legacy-patch'], 0.002)
  } finally {
    tracker.disposeAll()
    pack.disposeTextures?.()
  }
})
