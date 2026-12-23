import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, WorldStore, type WorldDocumentV2 } from '@sceneweave/core'
import { compileSpatialQuery, prepareSpatialScene, encodeHeightfieldRle, geologyForView } from './index.js'
import * as rockMass from './rock-mass.js'

const p = (x: number, y: number, elevationMm: number) => ({ x, y, elevationMm })
const rect = (x: number, y: number, x1: number, y1: number) => [{ x, y }, { x: x1, y }, { x: x1, y: y1 }, { x, y: y1 }]

function example(keys: string) {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
  doc.environment.weather = 'snow'
  const mine = keys.includes('G'), floating = keys.includes('F'), water = keys.includes('M'), sealed = keys.includes('E')
  const host = floating ? 'air' : 'ground'
  if (floating) {
    doc.floors.push({ ...doc.floors[0], id: 'air', name: 'high', elevationMm: 14000, index: 1, terrainDomain: 'patches' })
    doc.terrainAreas.push({ floorId: 'air', priority: 0, id: 'rock', kind: 'ground', material: 'ground-rock', elevationMm: 14000,
      polygonMm: rect(2000, 1000, 14000, 11000), visibility: 'public', groundSupport: { mode: 'flat', depthMm: 10500 } })
    doc.terrainAreas.push({ floorId: 'air', priority: 2, id: 'river', kind: 'water', material: 'water-stream',
      polygonMm: rect(6000, 9000, 9000, 11500), elevationMm: 14000, visibility: 'public',
      fluid: { mode: 'river', liquid: 'water', bank: 'open', surfaceElevationMm: 14000,
        centerlineMm: [{ x: 7500, y: 9000 }, { x: 7500, y: 11500 }] } })
  } else if (mine) {
    doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 17, rows: 13,
      rleMm: encodeHeightfieldRle(new Array(17 * 13).fill(8000)) }
  }
  const base = floating ? mine ? 6000 : 14000 : 0
  if (mine) doc.excavations = [{ id: 'shaft', floorId: host, terrainFloorId: host, visibility: 'public',
    bottomElevationMm: base, clearHeightMm: 5000, polygonMm: rect(1000, 2000, 15500, 8200) }]
  if (water) doc.environment.globalWaterLevelMm = (mine ? base : 0) + 2200
  if (sealed) doc.enclosures = [{ id: 'glass', floorId: host, baseElevationMm: base, rotationDeg: 0,
    centerMm: { x: 8000, y: 5000 }, shape: { kind: 'glass-pavilion', widthMm: 5000, depthMm: 4000, heightMm: 4200 },
    frame: 'minimal', sealMedium: true, visibility: 'public' }]
  return { ...doc }
}

const project = (doc: WorldDocumentV2, player = false) => prepareSpatialScene(filterSceneForAudience(doc, player ? 'player' : 'gm'))
const capsule = { radiusMm: 260, heightMm: 1700 }

describe('heightfield rock collision', () => {
  it.each(['continuous', undefined] as const)('adds exposed slope proxies on %s terrain', terrainDomain => {
    const doc = createBlankWorld({ widthMm: 64000, heightMm: 32000 })
    const floor = doc.floors[0]
    const cols = 65, rows = 33, cellSizeMm = 1000
    const heightfield = { originMm: { x: 0, y: 0 }, cols, rows, cellSizeMm,
      rleMm: encodeHeightfieldRle(Array.from({ length: cols * rows }, (_, i) =>
        Math.min(8000, Math.max(0, 19000 - Math.floor(i / cols) * cellSizeMm)))) }
    doc.floors[0] = { ...floor, terrainDomain, heightfield }
    const scene = project(doc, true), view = scene.floors[0]
    const query = compileSpatialQuery(scene)
    const [rock] = rockMass.compileRockMassPlan(view, scene).instances
      .filter(instance => instance.hostKind === 'heightfield' && instance.role === 'structural')
      .sort((a, b) => b.proxyMm.maxElevationMm - a.proxyMm.maxElevationMm)
    expect(rock).toBeDefined()
    const box = rock.proxyMm
    const x = Math.round((box.minX + box.maxX) / 2), y = Math.round((box.minY + box.maxY) / 2)
    const inside = p(x, y, box.maxElevationMm - 100), above = p(x, y, box.maxElevationMm + 1000)
    const hit = { kind: 'rock', floorId: floor.id, entityId: rock.id }
    expect(query.terrainSurfaceAt(floor.id, inside)?.pointMm.elevationMm).toBeLessThan(inside.elevationMm)
    expect(query.traceSegment(above, inside, 'movement')).toMatchObject(hit)
    expect(query.mediumAt(above)).toBe('air')
    expect(query.mediumAt(inside)).toBe('solid')
    expect(query.solidIntervalsAt(inside)).toContainEqual(expect.objectContaining({
      entityId: rock.id, top: 'rock', bottom: 'rock', topElevationMm: box.maxElevationMm, bottomElevationMm: box.minElevationMm,
    }))
    expect(query.sweepCapsule(above, inside, capsule)).toMatchObject(hit)
  })

  it('answers on flat ground without compiling a rock plan', () => {
    const q = compileSpatialQuery(project(createBlankWorld()))
    const compile = vi.spyOn(rockMass, 'compileRockMassPlan')
    try {
      const a = p(3000, 4000, 1000), b = p(6000, 4000, 1000)
      expect(q.traceSegment(a, b, 'movement')).toBeUndefined()
      expect(q.mediumAt(a)).toBe('air')
      expect(q.solidIntervalsAt(a)).toEqual([expect.objectContaining({ top: 'ground', topElevationMm: 0 })])
      expect(q.sweepCapsule(a, b, capsule)).toBeUndefined()
      expect(compile).not.toHaveBeenCalled()
    } finally {
      compile.mockRestore()
    }
  })
})

describe('solid, floating, external medium and enclosure composition', () => {
  for (const keys of ['GF', 'GM', 'GE', 'FM', 'FE', 'ME', 'GFM', 'GFE', 'GME', 'FME', 'GFME']) {
    it('shares one set of physical rules for ' + keys, () => {
      const store = new WorldStore(example(keys))
      const scene = project(store.getSnapshot(), true)
      const q = compileSpatialQuery(scene)
      const base = keys.includes('F') ? keys.includes('G') ? 6000 : 14000 : 0
      const host = keys.includes('F') ? 'air' : 'ground'
      const side = p(4000, 5000, base + 1100), middle = p(8000, 5000, base + 1100)
      if (keys.includes('G')) {
        const before = q.terrainIntervalsAt(host, middle, 'host')
        expect(before[0].topElevationMm).toBeGreaterThan(base + 5000)
        expect(Number.isFinite(before[0].bottomElevationMm)).toBe(keys.includes('F'))
        expect(q.supportBelow(middle)?.pointMm.elevationMm).toBeCloseTo(base)
        expect(q.ceilingAbove(side)?.pointMm.elevationMm).toBeCloseTo(base + 5000)
        expect(q.mediumAt(p(4000, 5000, base + 5150))).toBe('solid')
        expect(q.mediumAt(p(4000, 5000, base + 2300))).toBe('air')
      }
      if (keys.includes('F')) {
        expect(q.mediumAt(p(4100, 5000, 2000))).toBe(keys.includes('M') ? 'water' : 'air')
        expect(q.terrainSurfaceAt(host, side)?.pointMm.elevationMm).toBeCloseTo(14000)
        expect(scene.floors[1].spills?.length).toBeGreaterThan(0)
        expect(scene.floors[1].spills?.[0].landingKind).toBe(keys.includes('M') ? 'ocean' : 'ground')
      }
      const outside = keys.includes('M') && base < 14000 ? 'water' : 'air'
      expect(q.mediumAt(side)).toBe(outside)
      expect(q.mediumAt(middle)).toBe(keys.includes('E') ? 'sealed-air' : outside)
      if (keys.includes('E')) {
        expect(q.exposureAt(middle)).toEqual({ sealed: true, wind: 0, outdoorFog: 0, precipitation: 0 })
        expect(q.exposureAt(p(8000, 5000, 20000)).precipitation).toBe(1)
        expect(q.traceSegment(side, middle, 'pick')?.kind).toBe('glass')
        expect(q.traceSegment(side, middle, 'light')).toBeUndefined()
        const parts = q.mediumIntervals(side, middle)
        expect(parts.map(s => s.medium)).toEqual([outside, 'sealed-air'])
        expect(parts[0].lengthMm).toBeCloseTo(1500)
        expect(parts[1].lengthMm).toBeCloseTo(2500)
      }
      if (keys.includes('G') && keys.includes('M')) {
        expect(q.traceSegment(side, p(4000, 5000, base + 3200), 'pick')?.kind).toBe('ocean')
        expect(q.mediumIntervals(side, p(4000, 5000, base + 9000)).map(s => Math.round(s.lengthMm))).toEqual([1100, 2800])
      }
    })
  }

  it('attributes the two faces of a rock slab to different storeys', () => {
    const doc = example('G')
    const first = doc.excavations![0]
    doc.excavations = [{ ...first, clearHeightMm: 2500 }, { ...first, id: 'above', bottomElevationMm: 4000, clearHeightMm: 2300 }]
    const query = compileSpatialQuery(project(doc))
    const below = p(5500, 5100, 1000), above = p(5500, 5100, 5000)
    expect(query.ceilingAbove(below)).toMatchObject({ entityId: 'shaft', spaceId: 'shaft', pointMm: { elevationMm: 2500 } })
    expect(query.supportBelow(above)).toMatchObject({ entityId: 'above', spaceId: 'above', pointMm: { elevationMm: 4000 } })
    expect(query.terrainIntervalsAt('ground', above, 'excavated')[1])
      .toMatchObject({ bottomEntityId: 'shaft', entityId: 'above', bottomElevationMm: 2500, topElevationMm: 4000 })
  })

  it('retains immutable rock across a seal edit while reclassifying glass and isolating the audience', () => {
    const store = new WorldStore(example('GME'))
    const first = project(store.getSnapshot())
    const rock = geologyForView(first.floors[0])
    const at = p(8000, 5000, 1100)
    expect(compileSpatialQuery(first).mediumAt(at)).toBe('sealed-air')
    expect(store.updateEnclosure('glass', { centerMm: { x: 3500, y: 5000 } })).toBe(true)
    const next = project(store.getSnapshot())
    expect(geologyForView(next.floors[0])).toBe(rock)
    expect(compileSpatialQuery(next).mediumAt(at)).toBe('water')
    expect(compileSpatialQuery(first).mediumAt(at)).toBe('sealed-air')
    expect(geologyForView(project(store.getSnapshot(), true).floors[0])).not.toBe(rock)
    expect(store.updateExcavation('shaft', { clearHeightMm: 3800 })).toBe(true)
    const changed = project(store.getSnapshot())
    expect(geologyForView(changed.floors[0])).not.toBe(rock)
    expect(compileSpatialQuery(changed).ceilingAbove(at)?.pointMm.elevationMm).toBe(3800)
  })

  it('retests a fall against moved glass while keeping its source and prior landing independent', () => {
    const doc = example('FM')
    doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 17, rows: 13, rleMm: [221, 0] }
    const store = new WorldStore(doc)
    const initial = project(store.getSnapshot())
    const original = initial.floors[1].spills![0]
    expect(original.landingKind).toBe('ocean')
    const id = store.addEnclosure({ floorId: 'ground', visibility: 'gm', baseElevationMm: 0,
      rotationDeg: 0, shape: { kind: 'glass-pavilion', heightMm: 4000, widthMm: 4000, depthMm: 1600 },
      centerMm: { x: 7500, y: 11000 }, frame: 'minimal', sealMedium: true })!
    const shielded = project(store.getSnapshot())
    expect(geologyForView(shielded.floors[0])).toBe(geologyForView(initial.floors[0]))
    const hit = shielded.floors[1].spills![0]
    expect(hit.landingElevationMm).toBe(4000)
    expect(hit.edgeMm).toEqual(original.edgeMm)
    expect(hit.edgeMm[0]).not.toBe(original.edgeMm[0])
    expect(project(store.getSnapshot(), true).floors[1].spills![0].landingKind).toBe('ocean')
    expect(store.updateEnclosure(id, { centerMm: { x: 7500, y: 6500 } })).toBe(true)
    expect(project(store.getSnapshot()).floors[1].spills![0]).toEqual(original)
  })

  it('intercepts a fast river downstream of its lip and keeps GM-only glass out of the player trajectory', () => {
    const doc = example('FM')
    const rock = doc.terrainAreas.find(a => a.id === 'rock')!, river = doc.terrainAreas.find(a => a.id === 'river')!
    rock.polygonMm = rect(2000, 1000, 14000, 9000)
    river.polygonMm = rect(6000, 6000, 9000, 9400)
    river.fluid = { ...river.fluid!, speedMmPerSec: 1460, centerlineMm: [{ x: 7500, y: 6300 }, { x: 7500, y: 9400 }] }
    const outlet = () => project(doc).floors[1].spills![0]
    const open = outlet()
    expect(open.landingKind).toBe('ocean')
    expect(open.landingOffsetMm!.x).toBe(0)
    expect(open.landingOffsetMm!.y).toBeGreaterThan(1200)
    const reach = open.landingOffsetMm!.y * Math.sqrt(10000 / 11800)
    doc.enclosures = [{ id: 'shade', floorId: 'ground', baseElevationMm: 0, rotationDeg: 0, visibility: 'gm',
      centerMm: { x: 7500, y: 9000 + Math.round(reach) }, frame: 'minimal', sealMedium: true,
      shape: { kind: 'glass-pavilion', widthMm: 3000, depthMm: 1000, heightMm: 4000 } }]
    const roof = outlet()
    expect(roof.landingKind).toBe('deck')
    expect(roof.landingElevationMm).toBe(4000)
    expect(Math.abs(roof.landingOffsetMm!.y - reach)).toBeLessThan(10)
    expect(project(doc, true).floors[1].spills![0]).toEqual(open)
  })

  it('traces through open doors, blocks thin lintels, and never crosses the player mask', () => {
    const store = new WorldStore(createBlankWorld())
    const wall = store.addWall({ floorId: 'ground', startMm: { x: 4000, y: 0 }, endMm: { x: 4000, y: 10000 }, thicknessMm: 50 })!
    expect(store.addOpening(wall, { kind: 'door', state: 'open', centerOffsetMm: 5000, widthMm: 1600, heightMm: 2000, sillMm: 0 })).toBeTruthy()
    store.addPrivacyMask({ floorId: 'ground', polygonMm: rect(5800, 1000, 6500, 8000), bottomElevationMm: 200, topElevationMm: 24000 })
    const query = compileSpatialQuery(project(store.getSnapshot(), true))
    expect(query.intersectsCapsule(p(3900, 5000, 0), capsule)).toBe(false)
    expect(query.intersectsCapsule(p(3800, 3000, 0), capsule)).toBe(true)
    expect(query.sweepCapsule(p(500, 5000, 0), p(5200, 5000, 0), capsule)).toBeUndefined()
    const lintel = query.sweepCapsule(p(500, 5000, 0), p(5200, 5000, 0), { ...capsule, heightMm: 2100 })
    expect(lintel?.entityId).toBe(wall)
    const hit = query.sweepCapsule(p(500, 2000, 0), p(9000, 2000, 0), capsule)
    expect(hit?.pointMm.x).toBeCloseTo(4000 - 25 - capsule.radiusMm)
    expect(query.traceSegment(p(500, 2000, 21000), p(9000, 2000, 21000), 'sight')?.kind).toBe('privacy-mask')
    expect(query.traceSegment(p(500, 2000, 25000), p(9000, 2000, 25000), 'sight')).toBeUndefined()
  })

  it('keeps the same high plateau while editing a single no-terrain layer', () => {
    const doc = example('GM')
    doc.floors.push({ id: 'upper', index: 1, name: 'upper', boundsMm: doc.floors[0].boundsMm,
      terrainDomain: 'none', elevationMm: 7000, surfaceHostFloorId: 'ground' })
    const scene = project(doc)
    const q = compileSpatialQuery(scene, { activeFloorId: 'upper', composition: 'single' })
    expect(q.supportBelow(p(5000, 5000, 7000), { maxRiseMm: 2000 })?.pointMm.elevationMm).toBe(8000)
    expect(q.supportBelow(p(5000, 5000, 1200))?.pointMm.elevationMm).toBe(0)
    expect(q.sweepCapsule(p(4000, 3000, 0), p(4000, 0, 0), capsule)?.pointMm.y).toBeCloseTo(2260)
    expect(q.sweepCapsule(p(4000, 3000, 0), p(4000, 3000, 5000), capsule)?.pointMm.elevationMm).toBeCloseTo(3300)
  })
})
