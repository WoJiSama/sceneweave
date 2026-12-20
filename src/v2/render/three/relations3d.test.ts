import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import type { DerivedRelationsViewV2, PathV2, PointMm, RoomV2, TerrainAreaV2, WallV2, WorldViewV2 } from '@sceneweave/core'
import { buildArchitecture, type ThreeThemePack } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

const surface = { color: '#9a8d70', roughness: 0.85, metalness: 0, repeatMeters: [2, 3] as [number, number] }
const wallMat = {
  exterior: { color: '#8a8275', roughness: 0.88, metalness: 0, repeatMeters: [2, 2] as [number, number] },
  interior: { color: '#b5aa98', roughness: 0.9, metalness: 0, repeatMeters: [2, 2] as [number, number] },
  cap: { color: '#6b655c', roughness: 0.92, metalness: 0, repeatMeters: [1, 1] as [number, number] },
  trimColor: '#5c4028',
}
const pack = {
  id: 'fixture',
  getSurfaceMaterial: () => surface,
  getWallMaterials: () => wallMat,
  getRoofMaterial: () => surface,
  getAtmosphere: () => ({ lighting: { windowEmissiveColor: '#ffcc88', windowEmissiveIntensity: 0.3 } }),
  buildProp: () => null,
} as unknown as ThreeThemePack

const pts = (pairs: [number, number][]): PointMm[] => pairs.map(([x, y]) => ({ x, y }))

function meshesNamed(root: THREE.Object3D, name: string): THREE.Mesh[] {
  const result: THREE.Mesh[] = []
  root.traverse(node => { if (node instanceof THREE.Mesh && node.name === name) result.push(node) })
  return result
}

function baseView(derivedRelations?: DerivedRelationsViewV2): WorldViewV2 {
  const boundsMm = { x: 0, y: 0, width: 14000, height: 12000 }
  const room: RoomV2 = {
    id: 'house', floorId: 'floor', name: 'House', purpose: 'hall',
    polygonMm: pts([[1000, 1000], [5000, 1000], [5000, 4000], [1000, 4000]]),
    elevationMm: 600, floorMaterial: 'wood-floor', visibility: 'public',
  }
  const fenceWall: WallV2 = {
    id: 'fence-1', floorId: 'floor', startMm: { x: 1000, y: 6000 }, endMm: { x: 4600, y: 6000 },
    thicknessMm: 200, heightMm: 1000, elevationMm: 0, style: 'timber-cabin', roomIds: [],
    blocksSight: false, blocksMovement: true, openings: [],
  }
  const fenceWithOpening: WallV2 = {
    id: 'fence-open', floorId: 'floor', startMm: { x: 1000, y: 7500 }, endMm: { x: 4600, y: 7500 },
    thicknessMm: 200, heightMm: 1000, elevationMm: 0, style: 'timber-cabin', roomIds: [],
    blocksSight: false, blocksMovement: true,
    openings: [{
      id: 'gate', wallId: 'fence-open', kind: 'door', style: 'archway', centerOffsetMm: 1800, widthMm: 1000,
      sillMm: 0, heightMm: 1000, state: 'open', locked: false, secret: false, revealed: true,
    }],
  }
  const water: TerrainAreaV2 = {
    id: 'lake', floorId: 'floor', kind: 'water',
    polygonMm: pts([[7500, 1000], [13500, 1000], [13500, 11000], [7500, 11000]]),
    elevationMm: -200, material: 'water-stream', priority: 1, visibility: 'public',
  }
  const jetty: PathV2 = {
    id: 'jetty-1', floorId: 'floor', kind: 'bridge',
    centerlineMm: pts([[6800, 4000], [11000, 4000]]),
    widthMm: 1500, elevationMm: 150, material: 'bridge-timber', railing: false, visibility: 'public',
  }
  const archBridge: PathV2 = {
    id: 'bridge-1', floorId: 'floor', kind: 'bridge',
    centerlineMm: pts([[6800, 8000], [12000, 8000]]),
    widthMm: 1500, elevationMm: 150, material: 'bridge-timber', railing: false, visibility: 'public',
  }
  return {
    sourceId: 'rel3d', name: 'Relations 3D', packId: pack.id, audience: 'gm', boundsMm,
    floor: { id: 'floor', name: 'Floor', index: 0, elevationMm: 0, boundsMm },
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 55 },
    buildings: [], rooms: [room], walls: [fenceWall, fenceWithOpening], terrainAreas: [water],
    paths: [jetty, archBridge], props: [], lights: [], privacyMasks: [], notes: [], assets: {},
    ...(derivedRelations ? { derivedRelations } : {}),
  }
}

const sampleRelations: DerivedRelationsViewV2 = {
  records: [
    { key: 'fence:1', kind: 'wall-low-fence', entityId: 'fence-1', sourceIds: ['fence-1'], intentOwner: { kind: 'wall', id: 'fence-1' } },
    { key: 'jetty:1', kind: 'path-water-jetty', entityId: 'jetty-1', sourceIds: ['road-1', 'lake'], intentOwner: { kind: 'path', id: 'road-1' }, mode: 'jetty' },
  ],
  byEntityId: {
    'fence-1': { key: 'fence:1', kind: 'wall-low-fence', entityId: 'fence-1', sourceIds: ['fence-1'], intentOwner: { kind: 'wall', id: 'fence-1' } },
    'jetty-1': { key: 'jetty:1', kind: 'path-water-jetty', entityId: 'jetty-1', sourceIds: ['road-1', 'lake'], intentOwner: { kind: 'path', id: 'road-1' }, mode: 'jetty' },
  },
  fenceWallIds: ['fence-1', 'fence-open'],
  junctions: [
    {
      id: 'junc-1', floorId: 'floor',
      polygonMm: pts([[2000, 9000], [4000, 9000], [4000, 11000], [2000, 11000]]),
      elevationMm: 0, material: 'path-cobble', sourcePathIds: ['r1', 'r2'],
    },
  ],
  foundations: [
    {
      id: 'found-1', roomId: 'house', style: 'tavern-masonry',
      segments: [
        { startMm: { x: 1000, y: 1000 }, endMm: { x: 5000, y: 1000 }, topElevationMm: 600, bottomElevationMm: -200 },
        { startMm: { x: 5000, y: 1000 }, endMm: { x: 5000, y: 4000 }, topElevationMm: 600, bottomElevationMm: -100 },
      ],
    },
  ],
}

describe('3D architecture derived relations', () => {
  it('builds post-and-rail low fences with pickTarget and stepped room foundations', () => {
    const tracker = new ResourceTracker()
    const disposedGeos: ReturnType<typeof vi.spyOn>[] = []
    const disposedMats: ReturnType<typeof vi.spyOn>[] = []
    try {
      const view = baseView(sampleRelations)
      const { group, applyRoofMode } = buildArchitecture(view, pack, tracker)

      // Fence without openings becomes low-fence-fence-1 group.
      const fenceGroup = group.getObjectByName('low-fence-fence-1')
      expect(fenceGroup).toBeInstanceOf(THREE.Group)
      expect(fenceGroup!.userData.pickTarget).toEqual({ kind: 'wall', id: 'fence-1' })

      const posts = meshesNamed(fenceGroup!, 'fence-post')
      const caps = meshesNamed(fenceGroup!, 'fence-post-cap')
      const rails = meshesNamed(fenceGroup!, 'fence-rail')
      expect(posts).toHaveLength(4) // 3.6m / 1.2m = 3 spans -> 4 posts
      expect(caps).toHaveLength(4)
      expect(rails).toHaveLength(6) // 3 spans * 2 horizontal rails
      expect(posts.every(p => p.userData.pickTarget?.kind === 'wall' && p.userData.pickTarget?.id === 'fence-1')).toBe(true)
      expect(rails.every(r => r.userData.pickTarget?.kind === 'wall' && r.userData.pickTarget?.id === 'fence-1')).toBe(true)

      // Rail heights sit at 0.35 * height (0.35m) and 0.78 * height (0.78m).
      const railYs = [...new Set(rails.map(r => Number(r.position.y.toFixed(3))))].sort((a, b) => a - b)
      expect(railYs).toEqual([0.35, 0.78])

      // Fence should not squash during cutaway mode.
      applyRoofMode('cutaway', new THREE.Vector3(2.8, 5, 10), 1)
      expect(fenceGroup!.scale.y).toBe(1)

      // Wall with openings keeps standard masonry wall representation.
      expect(group.getObjectByName('low-fence-fence-open')).toBeUndefined()

      // Derived foundation group with stepped courses.
      const foundationGroup = group.getObjectByName('derived-foundation-house')
      expect(foundationGroup).toBeInstanceOf(THREE.Group)
      const courses = meshesNamed(foundationGroup!, 'foundation-course')
      expect(courses.length).toBeGreaterThanOrEqual(4)
      expect(courses.every(c => c.castShadow && c.receiveShadow)).toBe(true)

      // Verify clean resource disposal via ResourceTracker.
      group.traverse(node => {
        if (node instanceof THREE.Mesh) {
          disposedGeos.push(vi.spyOn(node.geometry, 'dispose'))
          const mats = Array.isArray(node.material) ? node.material : [node.material]
          for (const m of mats) disposedMats.push(vi.spyOn(m, 'dispose'))
        }
      })
    } finally {
      tracker.disposeAll()
    }
    expect(disposedGeos.every(spy => spy.mock.calls.length >= 1)).toBe(true)
    expect(disposedMats.every(spy => spy.mock.calls.length >= 1)).toBe(true)
  })

  it('keeps legacy architecture output when derivedRelations is omitted', () => {
    const tracker = new ResourceTracker()
    try {
      const { group } = buildArchitecture(baseView(), pack, tracker)
      expect(group.getObjectByName('low-fence-fence-1')).toBeUndefined()
      expect(group.getObjectByName('derived-foundation-house')).toBeUndefined()
    } finally {
      tracker.disposeAll()
    }
  })
})

describe('3D terrain derived relations', () => {
  it('builds merged road junction slabs and level jetty decks with waterward bollards', () => {
    const tracker = new ResourceTracker()
    const disposedGeos: ReturnType<typeof vi.spyOn>[] = []
    try {
      const { group } = buildTerrain(baseView(sampleRelations), pack, tracker)

      const junction = group.getObjectByName('road-junction-junc-1')
      expect(junction).toBeInstanceOf(THREE.Mesh)
      expect(junction!.receiveShadow).toBe(true)
      expect(junction!.castShadow).toBe(false)

      const bridges: THREE.Group[] = []
      group.traverse(node => { if (node instanceof THREE.Group && node.name === 'timber-bridge') bridges.push(node) })
      const jetty = bridges.find(b => b.userData.pathId === 'jetty-1')!
      const arch = bridges.find(b => b.userData.pathId === 'bridge-1')!
      expect(jetty).toBeDefined()
      expect(arch).toBeDefined()
      expect(jetty.userData.pickTarget).toEqual({ kind: 'path', id: 'jetty-1' })

      // Jetty planks are level (no arch hump).
      const jettyPlanks = meshesNamed(jetty, 'bridge-deck-plank')
      expect(jettyPlanks.length).toBeGreaterThan(2)
      const jettyYs = jettyPlanks.map(p => p.position.y)
      expect(Math.max(...jettyYs) - Math.min(...jettyYs)).toBeLessThan(0.001)

      // Regular arch bridge still arches upward at mid-span.
      const archPlanks = meshesNamed(arch, 'bridge-deck-plank')
      const archYs = archPlanks.map(p => p.position.y)
      expect(Math.max(...archYs) - Math.min(...archYs)).toBeGreaterThan(0.15)

      // Jetty has mooring bollards at the waterward tip (x ~ 11m, not x ~ 6.8m).
      const bollards = meshesNamed(jetty, 'jetty-bollard')
      const caps = meshesNamed(jetty, 'jetty-bollard-cap')
      expect(bollards).toHaveLength(2)
      expect(caps).toHaveLength(2)
      expect(bollards.every(b => b.position.x > 10.5)).toBe(true)
      expect(bollards.every(b => b.userData.pickTarget?.kind === 'path' && b.userData.pickTarget?.id === 'jetty-1')).toBe(true)

      group.traverse(node => {
        if (node instanceof THREE.Mesh) disposedGeos.push(vi.spyOn(node.geometry, 'dispose'))
      })
    } finally {
      tracker.disposeAll()
    }
    expect(disposedGeos.every(spy => spy.mock.calls.length >= 1)).toBe(true)
  })

  it('keeps legacy terrain output when derivedRelations is omitted', () => {
    const tracker = new ResourceTracker()
    try {
      const { group } = buildTerrain(baseView(), pack, tracker)
      expect(group.getObjectByName('road-junction-junc-1')).toBeUndefined()
      expect(meshesNamed(group, 'jetty-bollard')).toHaveLength(0)
    } finally {
      tracker.disposeAll()
    }
  })
})
