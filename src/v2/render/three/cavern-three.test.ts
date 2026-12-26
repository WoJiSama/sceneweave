import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld,
  filterWorldForAudience,
  type PointMm,
  type RoomV2,
  type WallV2,
} from '@sceneweave/core'
import { buildUvttDocument } from '../../exporters/uvtt-exporter.js'
import { createCthulhuInvestigationPack } from '../../packs/cthulhu-investigation/index.js'
import { createCyberpunkIndustrialPack } from '../../packs/cyberpunk-industrial/index.js'
import { createFairytaleRiversidePack } from '../../packs/fairytale-riverside/index.js'
import { createFantasyMedievalPack } from '../../packs/fantasy-medieval/index.js'
import { createModernUrbanPack } from '../../packs/modern-urban/index.js'
import { createOceanArchipelagoPack } from '../../packs/ocean-archipelago/index.js'
import { buildArchitecture } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'

const ALL_PACKS = [
  createFantasyMedievalPack,
  createFairytaleRiversidePack,
  createModernUrbanPack,
  createCthulhuInvestigationPack,
  createCyberpunkIndustrialPack,
  createOceanArchipelagoPack,
] as const

function rect(x1: number, y1: number, x2: number, y2: number): PointMm[] {
  return [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ]
}

function triangleAreaXZ(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position')
  const index = geometry.getIndex()
  const count = index ? index.count : pos.count
  let area = 0
  for (let i = 0; i < count; i += 3) {
    const a = index ? index.getX(i) : i
    const b = index ? index.getX(i + 1) : i + 1
    const c = index ? index.getX(i + 2) : i + 2
    const ax = pos.getX(a), az = pos.getZ(a)
    const bx = pos.getX(b), bz = pos.getZ(b)
    const cx = pos.getX(c), cz = pos.getZ(c)
    area += Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) * 0.5
  }
  return area
}

function pointInAnyFloorTriangle(geometry: THREE.BufferGeometry, px: number, pz: number): boolean {
  const pos = geometry.getAttribute('position')
  const index = geometry.getIndex()
  const count = index ? index.count : pos.count
  for (let i = 0; i < count; i += 3) {
    const a = index ? index.getX(i) : i
    const b = index ? index.getX(i + 1) : i + 1
    const c = index ? index.getX(i + 2) : i + 2
    const ax = pos.getX(a), az = pos.getZ(a)
    const bx = pos.getX(b), bz = pos.getZ(b)
    const cx = pos.getX(c), cz = pos.getZ(c)
    const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz)
    const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz)
    const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az)
    const hasNeg = d1 < -1e-6 || d2 < -1e-6 || d3 < -1e-6
    const hasPos = d1 > 1e-6 || d2 > 1e-6 || d3 > 1e-6
    if (!(hasNeg && hasPos)) return true
  }
  return false
}

function makeCavernWorld(holeWinding: 'ccw' | 'cw' = 'ccw') {
  const doc = createBlankWorld({ name: 'Cavern Test', widthMm: 16_000, heightMm: 12_000 })
  const floorId = doc.floors[0].id
  const outer = rect(0, 0, 8000, 6000) // 48 m²
  const rawHole = rect(3000, 2000, 5000, 4000) // 4 m²
  const hole = holeWinding === 'cw' ? rawHole.toReversed() : rawHole
  const room: RoomV2 = {
    id: 'cavern-1',
    floorId,
    buildingId: 'bld-cavern',
    name: 'Main Cavern',
    purpose: 'cavern',
    carveKind: 'cavern',
    polygonMm: outer,
    holesMm: [hole],
    elevationMm: 0,
    floorMaterial: 'stone-floor',
    visibility: 'public',
  }
  const walls: WallV2[] = [
    {
      id: 'w-south',
      floorId,
      buildingId: 'bld-cavern',
      roomIds: ['cavern-1'],
      startMm: { x: 0, y: 6000 },
      endMm: { x: 8000, y: 6000 },
      elevationMm: 0,
      heightMm: 2800,
      thicknessMm: 350,
      style: 'cavern-rock',
      blocksSight: true,
      blocksMovement: true,
      openings: [
        {
          id: 'mouth-1',
          wallId: 'w-south',
          kind: 'door',
          style: 'cavern-mouth',
          centerOffsetMm: 4000,
          widthMm: 2000,
          heightMm: 2300,
          sillMm: 0,
          state: 'closed',
          locked: false,
          secret: false,
          revealed: true,
        },
      ],
    },
    // Pillar hole walls (blocks LOS)
    ...[0, 1, 2, 3].map(i => ({
      id: `w-pillar-${i}`,
      floorId,
      buildingId: 'bld-cavern',
      roomIds: ['cavern-1'],
      startMm: hole[i],
      endMm: hole[(i + 1) % 4],
      elevationMm: 0,
      heightMm: 2800,
      thicknessMm: 300,
      style: 'cavern-rock' as const,
      blocksSight: true,
      blocksMovement: true,
      openings: [],
    })),
  ]
  return {
    ...doc,
    rooms: [room],
    buildings: [
      {
        id: 'bld-cavern',
        floorId,
        name: 'Cavern Mass',
        roomIds: ['cavern-1'],
        wallStyle: 'cavern-rock' as const,
        roof: { style: 'gable' as const, material: 'slate' as const, ridgeAxis: 'x' as const, pitchDeg: 35, overhangMm: 400, hasChimney: false },
        visibility: 'public' as const,
      },
    ],
    walls,
  }
}

describe('subterranean dungeon-stone and cavern-rock theme packs', () => {
  it('constructs valid dungeon-stone and cavern-rock materials across all 6 packs', () => {
    for (const createPack of ALL_PACKS) {
      const pack = createPack()
      try {
        for (const style of ['dungeon-stone', 'cavern-rock'] as const) {
          const mats = pack.getWallMaterials(THREE, style)
          expect(mats.exterior.roughness, `${pack.id} ${style} exterior roughness`).toBeGreaterThanOrEqual(0.88)
          expect(mats.interior.roughness, `${pack.id} ${style} interior roughness`).toBeGreaterThanOrEqual(0.88)
          expect(mats.cap.roughness, `${pack.id} ${style} cap roughness`).toBeGreaterThanOrEqual(0.88)
          expect(mats.trimColor, `${pack.id} ${style} trimColor`).toMatch(/^#[\da-f]{6}$/i)
        }
        expect(pack.getFacadeStyle?.('cavern-rock')?.corner, `${pack.id} cavern-rock should have no corner quoins`).toBeUndefined()
        expect(pack.getFacadeStyle?.('dungeon-stone')?.corner?.kind, `${pack.id} dungeon-stone should have stone quoins`).toBe('quoins')
      } finally {
        pack.disposeTextures()
      }
    }
  })

  it('builds rich procedural subterranean textures for fairytale-riverside and disposes cleanly', () => {
    const pack = createFairytaleRiversidePack()
    const dungeon = pack.getWallMaterials(THREE, 'dungeon-stone')
    const cavern = pack.getWallMaterials(THREE, 'cavern-rock')
    expect(dungeon.exterior.map).toBeInstanceOf(THREE.DataTexture)
    expect(dungeon.exterior.bumpMap).toBeInstanceOf(THREE.DataTexture)
    expect(dungeon.exterior.roughnessMap).toBeInstanceOf(THREE.DataTexture)
    expect(cavern.exterior.map).toBeInstanceOf(THREE.DataTexture)
    expect(cavern.exterior.bumpMap).toBeInstanceOf(THREE.DataTexture)
    expect(cavern.exterior.roughnessMap).toBeInstanceOf(THREE.DataTexture)
    expect(() => pack.disposeTextures()).not.toThrow()
  })
})

describe('3D cavern holesMm cutout, cavern-mouth archway, and cutaway roofs', () => {
  it.each(['ccw', 'cw'] as const)('cuts room.holesMm pillar area out of floor geometry (%s winding)', winding => {
    const doc = makeCavernWorld(winding)
    const view = filterWorldForAudience(doc, 'gm')
    const pack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    const scene = buildArchitecture(view, pack, tracker)
    try {
      const floorMesh = scene.group.getObjectByName('room-floor') as THREE.Mesh | undefined
      expect(floorMesh).toBeDefined()
      const area = triangleAreaXZ(floorMesh!.geometry)
      // 8m x 6m (48) minus 2m x 2m pillar hole (4) = 44 m²
      expect(area).toBeCloseTo(44, 2)
      // Center of pillar (4, 3) must NOT lie inside any floor triangle
      expect(pointInAnyFloorTriangle(floorMesh!.geometry, 4, 3)).toBe(false)
      // Open cavern floor point (1.5, 1.5) MUST lie inside a floor triangle
      expect(pointInAnyFloorTriangle(floorMesh!.geometry, 1.5, 1.5)).toBe(true)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures()
    }
  })

  it('renders cavern-mouth as an open rugged stone archway with no door leaf or wood frame', () => {
    const doc = makeCavernWorld()
    const view = filterWorldForAudience(doc, 'gm')
    const pack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    const scene = buildArchitecture(view, pack, tracker)
    try {
      const names: string[] = []
      scene.group.traverse(node => {
        if (node.name) names.push(node.name)
      })
      expect(names.filter(n => n === 'cavern-mouth-jamb').length).toBeGreaterThanOrEqual(6)
      expect(names.filter(n => n === 'cavern-mouth-lintel').length).toBeGreaterThanOrEqual(5)
      expect(names).toContain('archway-hitbox')
      expect(names).not.toContain('door-leaf')
      expect(names).not.toContain('door-leaf-left')
      expect(names).not.toContain('left-jamb')
      expect(names).not.toContain('right-jamb')
      expect(names).not.toContain('header-trim')
    } finally {
      tracker.disposeAll()
      pack.disposeTextures()
    }
  })

  it('skips pitched house roofs for buildings where every room is cavern or dungeon', () => {
    const doc = makeCavernWorld()
    const view = filterWorldForAudience(doc, 'gm')
    const pack = createFantasyMedievalPack()
    const tracker = new ResourceTracker()
    const scene = buildArchitecture(view, pack, tracker)
    try {
      expect(scene.group.getObjectByName('pitched-roof-deck')).toBeUndefined()
      expect(scene.group.getObjectByName('flat-roof-deck')).toBeUndefined()
      expect(scene.group.getObjectByName('roof-eave-fascia')).toBeUndefined()
    } finally {
      tracker.disposeAll()
      pack.disposeTextures()
    }
  })
})

describe('UVTT export for cavern-mouth and pillar holesMm walls', () => {
  it('exports cavern-mouth as a non-blocking portal and keeps pillar walls in line_of_sight', () => {
    const doc = makeCavernWorld()
    const view = filterWorldForAudience(doc, 'gm')
    const uvtt = buildUvttDocument(view, { gridSizeMm: 1000 })

    // Cavern mouth must emit an open (non-blocking) portal even if state is 'closed'
    expect(uvtt.portals).toHaveLength(1)
    expect(uvtt.portals[0].closed).toBe(false)

    // South wall (0..8m) split around 2m mouth (3..5m) gives 2 LOS segments,
    // plus 4 pillar hole walls = 6 LOS segments total.
    expect(uvtt.line_of_sight).toHaveLength(6)
    const hasPillarSegment = uvtt.line_of_sight.some(([a, b]) =>
      (a.x === 3 && a.y === 2 && b.x === 5 && b.y === 2) ||
      (a.x === 5 && a.y === 2 && b.x === 3 && b.y === 2),
    )
    expect(hasPillarSegment).toBe(true)
    const blocksMouth = uvtt.line_of_sight.some(([a, b]) =>
      a.y === 6 && b.y === 6 && Math.min(a.x, b.x) < 4 && Math.max(a.x, b.x) > 4,
    )
    expect(blocksMouth).toBe(false)
  })
})
