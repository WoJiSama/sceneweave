import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, freezeSnapshot, WorldStore, type WorldDocumentV2 } from '@sceneweave/core'
import { compileGeology, compileSpatialQuery, createFluidField, editorSupportScene, prepareSpatialScene, prepareSpatialSceneSteps,
  encodeHeightfieldRle, geologyForView, geologyMeshKey, offerPublicTerrain, planPatchOutlines, prepareLightQuerySteps, supportDiagnosticSteps } from './index.js'
import * as rockMass from './rock-mass.js'
import { finishTerrain } from './steps.js'
import { pendingGround, pendingViews } from './terrain-projection.js'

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

describe('opening plan geometry', () => {
  it('hands a partially inspected shell to an exact pick with the same support, spills and outlines', () => {
    const source = example('F')
    source.terrainAreas.find(area => area.id === 'rock')!.groundSupport = {
      mode: 'floating', depthMm: 10500, seed: 16, shell: 'contour',
    }
    const doc = new WorldStore(source).getSnapshot()
    const input = editorSupportScene(doc)
    const scene = finishTerrain(prepareSpatialSceneSteps(input, true))
    const view = scene.floors[1]
    const outlines = planPatchOutlines(view)
    const water = createFluidField(view)
    expect(water.profile(water.areas[0])?.hasReliableFlow).toBe(true)
    expect(pendingViews.has(view)).toBe(true)
    expect(prepareSpatialScene(input)).toBe(scene)
    const inspection = supportDiagnosticSteps(input)
    expect(inspection.next().done).toBe(false)
    expect(pendingGround.has(scene)).toBe(true)
    const query = compileSpatialQuery(scene)
    expect(pendingGround.has(input)).toBe(false)
    expect(pendingViews.has(view)).toBe(false)
    expect(compileGeology(input)).toBe(geologyForView(view))
    expect(geologyForView(view)).toBe(geologyForView(input.floors[1]))
    const reference = project(doc)
    const exact = compileSpatialQuery(reference)
    const start = p(4700, 5000, 16000), end = p(4700, 5000, -1000)
    expect(query.traceSegment(start, end, 'pick')).toEqual(exact.traceSegment(start, end, 'pick'))
    expect(query.terrainIntervalsAt('air', start, 'host')).toEqual(exact.terrainIntervalsAt('air', start, 'host'))
    expect(outlines).toEqual(geologyForView(view).patchOutlines('air'))
    expect(view.spills).toEqual(reference.floors[1].spills)
    expect(view.spills?.length).toBeGreaterThan(0)
    expect(Object.isFrozen(view.spills?.[0])).toBe(true)
    expect(finishTerrain(inspection)).toEqual([])
  })

  it('derives the GM landing once on first read without exposing a private river to the player', () => {
    const source = example('FM')
    source.terrainAreas.find(area => area.id === 'river')!.visibility = 'gm'
    const doc = new WorldStore(source).getSnapshot()
    const scene = finishTerrain(prepareSpatialSceneSteps(editorSupportScene(doc), true))
    const player = finishTerrain(prepareSpatialSceneSteps(filterSceneForAudience(doc, 'player'), true))
    expect(pendingGround.has(player)).toBe(false)
    expect(pendingGround.has(scene)).toBe(true)
    const falls = scene.floors[1].spills
    expect(falls?.[0].landingKind).toBe('ocean')
    expect(scene.floors[1].spills).toBe(falls)
    expect(pendingGround.has(scene)).toBe(false)
    expect(player.floors[1].spills).toBeUndefined()
    expect(JSON.stringify(player)).not.toContain('river')
  })
})

describe('heightfield rock collision', () => {
  it('publishes only detached facet coordinates for an exact frozen player projection', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
    doc.id = 'published-terrain'
    doc.relations = { enabled: false, spatialVersion: 2 }
    const snapshot = new WorldStore(doc).getSnapshot()
    const editor = prepareSpatialScene(editorSupportScene(snapshot))
    const publicInput = () => structuredClone(filterSceneForAudience(snapshot, 'player'))
    const player = freezeSnapshot(prepareSpatialScene(publicInput()))
    const origin = Array.from(compileGeology(editor).tiles(doc.floors[0].id))[0]
    const before = structuredClone(origin)
    expect(geologyMeshKey(origin)).toBeDefined()
    // A renderer that accidentally edits its own tile cannot change the
    // detached coordinates, bounds or ownership observed by the player.
    Object.assign(origin.facets[0].a, { elevationMm: -10000 })
    Object.assign(origin.facets[0], { entityId: 'private' })
    Object.assign(origin.boundsMm, { width: 1 })
    expect(offerPublicTerrain(editor, player)).toBe(true)
    expect(offerPublicTerrain(editor, player)).toBe(true)
    const result = Array.from(compileGeology(player).tiles(doc.floors[0].id))[0]
    expect(result).toEqual(before)
    expect(result.facets[0].a).not.toBe(origin.facets[0].a)
    expect(result.boundsMm).not.toBe(origin.boundsMm)
    expect(geologyMeshKey(result)).toBe(geologyMeshKey(origin))
    expect(offerPublicTerrain(player, editor)).toBe(false)
    expect(offerPublicTerrain(Object.freeze({ ...editor }), player)).toBe(false)
    const override = publicInput()
    override.floors[0].floor.elevationMm++
    expect(offerPublicTerrain(editor, freezeSnapshot(prepareSpatialScene(override)))).toBe(false)
    const hidden = publicInput()
    Object.assign(hidden.floors[0], { layers: [{ id: 'private', visible: false }] })
    expect(offerPublicTerrain(editor, freezeSnapshot(prepareSpatialScene(hidden)))).toBe(false)
  })

  it('copies only numeric collision boxes between identical frozen public inputs and solves every override independently', () => {
    const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
    doc.relations = { enabled: false, spatialVersion: 2 }
    doc.floors.push({ ...doc.floors[0], id: 'loft', index: 1, elevationMm: 20000, terrainDomain: 'none' })
    doc.escarpments = [{ id: 'ridge', floorId: 'ground', visibility: 'public', highSide: 'left', seed: 0,
      guideMm: [{ x: 0, y: 12000 }, { x: 32000, y: 12000 }],
      stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 15000, overhangMm: 800 }] }]
    const snapshot = new WorldStore(doc).getSnapshot()
    const gm = prepareSpatialScene(editorSupportScene(snapshot))
    const plan = rockMass.compileRockMassPlan(gm.floors[0], gm)
    const rock = plan.instances.find(r => r.role === 'structural')!
    const { minX, minY, maxX, maxY, maxElevationMm } = rock.proxyMm
    const center = p((minX + maxX) / 2, (minY + maxY) / 2, maxElevationMm - 1)
    // Neither a renderer holding the original plan nor an untrusted
    // wrapper can mutate the detached coordinates.
    Object.assign(rock.proxyMm, { maxElevationMm: -1000000 })
    const player = () => structuredClone(filterSceneForAudience(snapshot, 'player'))
    const solve = vi.spyOn(rockMass, 'compileRockMassPlanSteps')
    try {
      const published = freezeSnapshot(prepareSpatialScene(player()))
      const light = finishTerrain(prepareLightQuerySteps(published, undefined, gm))
      expect(light.audience).toBe('player')
      expect(light.solidIntervalsAt(center)).toContainEqual(expect.objectContaining({ entityId: rock.id,
        topElevationMm: maxElevationMm }))
      expect(solve).not.toHaveBeenCalled()
      for (const kind of ['order', 'mask', 'cliff', 'mutable', 'document', 'wrapper']) {
        const input = player()
        if (kind === 'order') Object.assign(input, { floors: input.floors.toReversed() })
        if (kind === 'mask') Object.assign(input, { privacyVolumes: [{ id: 'private', floorId: 'ground',
          outerMm: rect(200,200,4000,4000), holesMm: [rect(300,300,3500,3500)], bottomElevationMm: 50, topElevationMm: 900 }] })
        if (kind === 'cliff') input.floors[0].escarpments![0].stations[0].topElevationMm++
        if (kind === 'document') {
          Object.assign(input, { sourceId: 'other' })
          for (const view of input.floors) view.sourceId = 'other'
        }
        const source = prepareSpatialScene(input)
        solve.mockClear()
        const projected = kind === 'mutable' ? source : freezeSnapshot(source)
        const editor = kind === 'wrapper' ? Object.freeze({ ...gm }) : gm
        expect(offerPublicTerrain(editor, projected), kind).toBe(false)
        finishTerrain(prepareLightQuerySteps(projected, undefined, editor))
        expect(solve, kind).toHaveBeenCalled()
      }
    } finally { solve.mockRestore() }
  })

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
    const scene = project(store.getSnapshot(), true)
    const query = compileSpatialQuery(scene)
    const lights = finishTerrain(prepareLightQuerySteps(scene))
    for (const y of [2000, 4200, 5000]) for (const z of [0, 1000, 2050, 21000, 25000]) {
      for (const end of [5200, 9000]) for (const owner of [undefined, wall]) {
        const a = p(500, y, z), b = p(end, y, z)
        expect(lights.blocksLight(a, b, owner)).toBe(!!query.traceSegment(a, b, 'light',
          owner ? { excludeEntityId: owner } : undefined))
      }
    }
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
