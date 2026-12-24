import { expect, it, vi } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, parseWorldBlueprint, WorldStore, type TerrainAreaV2, type WorldPointMm,
} from '@sceneweave/core'
import * as geologyModule from './geology.js'
import { compileGeology } from './geology.js'
import { rockVertexIndex } from './excavation-weld.js'
import { migrateFloatingShells } from './floating-shell-migration.js'
import { compileSpatialQuery } from './spatial-query.js'
import { encodeHeightfieldRle } from './heightfield.js'

const rectangle = (left: number, top: number, right: number, bottom: number) =>
  [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]

function paintedSculptedFloor() {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
  const heightfield = { originMm: { x: 0, y: 0 }, cols: 17, rows: 17, cellSizeMm: 1000,
    rleMm: encodeHeightfieldRle(Array.from({ length: 289 }, (_, i) => {
      const x = i % 17, y = Math.trunc(i / 17)
      return x >= 3 && x <= 13 && y >= 3 && y <= 13 ? 750 : 0
    })) }
  const floor = { ...doc.floors[0], id: 'sky', index: 1, name: 'Sky', terrainDomain: 'patches' as const,
    elevationMm: 22000, heightfield }
  const empty = { ...floor, id: 'empty-above', index: 2, name: 'Empty upper floor', elevationMm: 34000,
    heightfield: { ...heightfield, rleMm: [289, 0] } }
  const paint: TerrainAreaV2 = { id: 'contour-paint', floorId: floor.id, elevationMm: 22000,
    kind: 'ground', material: 'ground-rock', polygonMm: rectangle(3000, 3000, 13000, 13000),
    visibility: 'public', priority: 1, groundSupport: { mode: 'auto', shell: 'contour', depthMm: 6500 } }
  doc.floors.push(floor, empty)
  doc.terrainAreas.push(paint)
  return { doc, floor, empty, paint }
}

it('skips geology on explicit contour ground with sculpt data and on an empty upper floor', () => {
  const { doc, empty } = paintedSculptedFloor()
  const compile = vi.spyOn(geologyModule, 'compileGeology')
  try {
    expect(migrateFloatingShells(doc)).toBe(doc)
    expect(migrateFloatingShells({ ...doc, floors: [doc.floors[0], empty], terrainAreas: [doc.terrainAreas[0]] }).floors[1]).toBe(empty)
    expect(compile).not.toHaveBeenCalled()
  } finally { compile.mockRestore() }
})

it('keeps the sculpted fallback eligible when an explicit ground layer is hidden in the GM view', () => {
  const { doc, floor, empty, paint } = paintedSculptedFloor()
  doc.layers = [{ id: 'hidden-paint', name: 'Hidden paint', visible: false, locked: false, order: 0 }]
  paint.layerId = 'hidden-paint'
  expect(compileGeology(filterSceneForAudience(doc, 'gm')).sculptedShell(floor.id)).toBe('contour')
  expect(compileGeology(filterSceneForAudience(doc, 'player')).sculptedShell(floor.id)).toBeUndefined()
  const migrated = migrateFloatingShells(doc)
  expect(migrated.floors[1].floatingShell).toBe('contour')
  expect(migrated.floors[2]).toBe(empty)
  expect(migrated.terrainAreas.find(area => area.id === paint.id)).toBe(paint)
  expect(migrateFloatingShells(migrated)).toBe(migrated)
})

it('treats paint inside a private cut as an interior finish and retains legacy clearance', () => {
  const { doc, floor, empty, paint } = paintedSculptedFloor()
  const cut = { id: 'gm-mine', floorId: floor.id, terrainFloorId: floor.id, polygonMm: rectangle(6000, 6000, 10000, 10000),
    bottomElevationMm: 19000, clearHeightMm: 2200, visibility: 'gm' as const }
  doc.excavations = [cut]
  paint.spaceId = cut.id
  const player = filterSceneForAudience(doc, 'player')
  expect(player.excavations).toEqual([])
  expect(compileGeology(player).sculptedShell(floor.id)).toBe('contour')
  const migrated = migrateFloatingShells(doc)
  expect(migrated.floors[1].floatingShell).toBe('legacy')
  expect(migrated.floors[2]).toBe(empty)
  expect(migrated.terrainAreas.find(area => area.id === paint.id)).toBe(paint)
  expect(migrateFloatingShells(migrated)).toBe(migrated)
})

it('fits the final lifted shell at a deep channel between contour vertices without changing its cached plan', () => {
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
  const floor = doc.floors[0]
  floor.terrainDomain = 'patches'
  floor.elevationMm = 22000
  doc.terrainAreas = [{ id: 'island', floorId: floor.id, elevationMm: 22000, visibility: 'public', kind: 'ground',
    material: 'ground-rock', priority: 1, polygonMm: rectangle(2000, 2000, 30000, 22000),
    groundSupport: { mode: 'floating', depthMm: 8000, shell: 'contour', seed: 23 } }]
  const sample = () => compileGeology(filterSceneForAudience(doc, 'gm')).terrainIntervalsAt(floor.id, { x: 12000, y: 2500 }, 'host')[0]
  const flat = sample()
  expect(flat.bottomElevationMm).toBeGreaterThan(19000)
  const cols = 65, rows = 49
  floor.heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols, rows,
    rleMm: encodeHeightfieldRle(Array.from({ length: cols * rows }, (_, i) => i === 5 * cols + 24 ? -4400 : 0)) }
  const channel = sample()
  expect(channel.topElevationMm).toBe(17600)
  expect(channel.bottomElevationMm).toBeLessThanOrEqual(17580.000001)
  delete floor.heightfield
  expect(sample()).toEqual(flat)
})

it('G10 intersects a contour shell and a through-bottom mine at the same points in mesh, section and queries', () => {
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 28000 })
  const floorId = 'sky'
  doc.floors.push({
    ...doc.floors[0], id: floorId, index: 1, name: 'Floating rock', terrainDomain: 'patches', elevationMm: 22000,
  })
  const body: TerrainAreaV2 = {
    id: 'rock', floorId, elevationMm: 22000, kind: 'ground', material: 'ground-rock',
    priority: 1, visibility: 'public', polygonMm: [{ x: 4500, y: 7800 }, { x: 10400, y: 3100 },
      { x: 21100, y: 4200 }, { x: 28400, y: 13500 }, { x: 24200, y: 21700 }, { x: 7200, y: 23000 }],
    groundSupport: { mode: 'floating', shell: 'contour', depthMm: 8500, seed: 119 },
  }
  doc.terrainAreas.push(body)
  const center = { x: 15850, y: 12913 }
  const top = { ...center, elevationMm: 30000 }
  const below = { ...center, elevationMm: 10000 }
  const source = filterSceneForAudience(doc, 'gm')
  const host = compileGeology(source)
  const initial = host.terrainIntervalsAt(floorId, center, 'host')[0]
  expect(initial.bottom).toBe('floating-rock')
  expect(initial.bottomElevationMm).toBeGreaterThanOrEqual(13500)
  expect(initial.bottomElevationMm).toBeLessThan(17500)
  expect(host.traceSegment(below, top)?.pointMm.elevationMm).toBeCloseTo(initial.bottomElevationMm, 5)

  doc.excavations = [{
    id: 'mine', floorId, terrainFloorId: floorId, visibility: 'public',
    bottomElevationMm: 11500, clearHeightMm: 7700,
    polygonMm: rectangle(13251, 10613, 18643, 16123), ceiling: { kind: 'flat' },
  }]
  const scene = filterSceneForAudience(doc, 'gm')
  const geology = compileGeology(scene)
  const query = compileSpatialQuery(scene, { activeFloorId: floorId, composition: 'single' })
  expect(geology.terrainIntervalsAt(floorId, center, 'host')).toEqual([initial])
  expect(geology.terrainIntervalsAt(floorId, center, 'excavated')).toMatchObject([
    { bottomElevationMm: 19200, topElevationMm: 22000, bottom: 'excavation-ceiling', bottomEntityId: 'mine' },
  ])
  expect(query.traceSegment(below, top, 'movement')?.pointMm.elevationMm).toBeCloseTo(19200, 5)
  expect(query.ceilingAbove(below)?.pointMm.elevationMm).toBeCloseTo(19200, 5)
  expect(query.mediumAt({ ...center, elevationMm: 18500 })).toBe('air')
  expect(query.mediumAt({ ...center, elevationMm: 20100 })).toBe('solid')
  const walls = geology.section(floorId, 18500)
  expect(walls.some(([a, b]) => a.x === 13251 && b.x === 13251 &&
    Math.min(a.y, b.y) <= 13000 && Math.max(a.y, b.y) >= 13000)).toBe(true)
  expectClosedMesh(geology.tiles(floorId))
})

function expectClosedMesh(tiles: ReturnType<ReturnType<typeof compileGeology>['tiles']>) {
  const edges = new Map<string, { count: number; orientation: number }>()
  const key: (point: WorldPointMm) => number = rockVertexIndex()
  for (const tile of tiles) for (const { a, b, c } of tile.facets) {
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const u = key(from), v = key(to)
      const edge = Math.min(u, v) + '|' + Math.max(u, v)
      const used = edges.get(edge) ?? { count: 0, orientation: 0 }
      used.count++
      used.orientation += Math.sign(v - u)
      edges.set(edge, used)
    }
  }
  expect([...edges].filter(([, edge]) => edge.count !== 2 || edge.orientation !== 0).slice(0, 8)).toEqual([])
}

it('freezes safe legacy island shape for later cave edits and retains clearance risks', () => {
  const doc = createBlankWorld({ widthMm: 50000, heightMm: 30000 })
  const floorId = 'upper'
  doc.floors.push({ ...doc.floors[0], id: floorId, index: 1, name: 'Islands', elevationMm: 22000, terrainDomain: 'patches' })
  const area = (id: string, polygonMm: TerrainAreaV2['polygonMm']): TerrainAreaV2 => ({
    id, floorId, elevationMm: 22000, kind: 'ground', material: 'ground-rock', visibility: 'public',
    polygonMm, priority: 1, groundSupport: { mode: 'auto', depthMm: 8000 },
  })
  doc.terrainAreas.push(
    area('open', rectangle(2000, 2500, 13000, 15000)),
    area('open-paint', rectangle(9000, 3500, 18000, 16000)),
    area('keep', rectangle(26000, 5000, 44000, 22000)),
  )
  doc.excavations = [{
    id: 'existing-mine', floorId, terrainFloorId: floorId, polygonMm: rectangle(30000, 8500, 38000, 13800),
    bottomElevationMm: 17000, clearHeightMm: 2500, visibility: 'public',
  }]
  const migrated = migrateFloatingShells(doc)
  expect(migrated.relations?.spatialVersion).toBe(2)
  expect(migrated.relations?.enabled).toBe(doc.relations?.enabled ?? false)
  expect(migrated.terrainAreas.filter(a => a.floorId === floorId).map(a =>
    a.groundSupport && 'shell' in a.groundSupport && a.groundSupport.shell)).toEqual(['contour', 'contour', 'legacy'])
  expect(migrateFloatingShells(migrated)).toBe(migrated)
  const p = { x: 7200, y: 9100 }
  const geology = (source: typeof doc) => compileGeology(filterSceneForAudience(source, 'player'))
  const before = geology(migrated).terrainIntervalsAt(floorId, p, 'host')
  const changed = { ...migrated, excavations: [...migrated.excavations!, {
    id: 'new-mine', floorId, terrainFloorId: floorId, polygonMm: rectangle(4300, 7000, 8400, 12500),
    bottomElevationMm: 17500, clearHeightMm: 1900, visibility: 'public' as const,
  }] }
  expect(geology(changed).terrainIntervalsAt(floorId, p, 'host')).toEqual(before)
})

it('persists and reverses sculpt-only island reshaping on a multi-component, perforated floor', () => {
  const doc = createBlankWorld({ widthMm: 48000, heightMm: 30000 })
  const floorId = 'raised-rock'
  const cols = 49, rows = 31
  const rleMm = encodeHeightfieldRle(Array.from({ length: cols * rows }, (_, i) => {
    const x = i % cols, y = Math.trunc(i / cols)
    const west = x >= 4 && x <= 21 && y >= 5 && y <= 24
    const holes = x >= 7 && x <= 11 && y >= 9 && y <= 16 || x >= 14 && x <= 18 && y >= 12 && y <= 21
    const east = y >= 5 && y <= 24 && (x >= 25 && x <= 31 || x >= 37 && x <= 43)
    const neck = x >= 31 && x <= 37 && y === 14
    return west && !holes || east || neck ? 660 : 0
  }))
  const heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols, rows, rleMm }
  doc.floors.push({ ...doc.floors[0], id: floorId, index: 1, name: 'Sculpted islands',
    terrainDomain: 'patches', elevationMm: 22000, heightfield })
  const compiled = (world: typeof doc) => compileGeology(filterSceneForAudience(world, 'gm'))
  const safe = migrateFloatingShells(doc)
  expect(safe.floors[1].floatingShell).toBe('contour')
  expect(safe.relations?.spatialVersion).toBe(2)
  expect(parseWorldBlueprint(safe).floors[1].floatingShell).toBe('contour')
  const geology = compiled(safe)
  expect(geology.patchOutlines(floorId).map(rings => rings.length).sort()).toEqual([1, 3])
  for (const p of [{ x: 9000, y: 12000 }, { x: 16000, y: 17000 }, { x: 34000, y: 5500 }]) {
    expect(geology.terrainIntervalsAt(floorId, p, 'host')).toEqual([])
  }
  const neckHeight = geology.terrainIntervalsAt(floorId, { x: 34000, y: 14000 }, 'host')[0].bottomElevationMm
  expect(neckHeight).toBeGreaterThan(geology.terrainIntervalsAt(floorId, { x: 28000, y: 16000 }, 'host')[0].bottomElevationMm)
  expect(neckHeight).toBeGreaterThan(geology.terrainIntervalsAt(floorId, { x: 40000, y: 16000 }, 'host')[0].bottomElevationMm)
  expectClosedMesh(geology.tiles(floorId))

  const mine = {
    id: 'previous-mine', floorId, terrainFloorId: floorId, polygonMm: rectangle(27100, 9700, 30100, 14100),
    bottomElevationMm: 19000, clearHeightMm: 1500, visibility: 'public' as const,
  }
  const risky = migrateFloatingShells({ ...doc, excavations: [mine] })
  expect(risky.floors[1].floatingShell).toBe('legacy')
  expect(compiled({ ...safe, excavations: [mine] }).sculptedShell(floorId)).toBe('contour')
  const store = new WorldStore(risky)
  expect(store.setFloorSpatial(floorId, { floatingShell: 'contour' })).toBe(true)
  expect(store.getSnapshot().floors[1].floatingShell).toBe('contour')
  expect(store.undo() && store.getSnapshot().floors[1].floatingShell).toBe('legacy')
  expect(store.redo() && store.getSnapshot().floors[1].floatingShell).toBe('contour')

  const fresh = new WorldStore(createBlankWorld({ widthMm: 48000, heightMm: 30000 }))
  const freshId = fresh.addFloor({ name: 'New island', elevationMm: 22000 })!
  expect(fresh.setFloorHeightfield(freshId, heightfield)).toBe(true)
  expect(fresh.getSnapshot().floors[1].floatingShell).toBe('contour')
  expect(fresh.getSnapshot().relations?.spatialVersion).toBe(2)
})
