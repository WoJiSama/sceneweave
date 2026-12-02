import { describe, expect, it } from 'vitest'
import { appendCanyonDetailArt } from '../../platform/browser/content/canyon-detail-palette.js'
import { createShoreBlankDocument } from '../../platform/browser/content/shore-blank.js'
import { appendWholePlantDefinitions } from '../../platform/browser/content/whole-plant-catalog.js'
import { taskBudgetProfile } from '../budget/task-budget.js'
import { connectionFootprint, corridor, distanceToSegment, pathPolygon, pointInPolygon, polygonDistance, polygonInside, propFootprint, supportedPolygon, terrainPoints, transformBounds } from '../geometry/geometry.js'
import { createSupportQuery } from '../geometry/support-sample.js'
import { reliefBounds, sampleTerrainRelief } from '../geometry/terrain-relief.js'
import { checkTerrainRoute } from '../geometry/terrain-travel.js'
import type { PointMm, SceneDocument } from '../model/scene.js'
import { visualBase } from '../visual/base.js'
import { sampleVisualBoundary, signedVisualArea } from '../visual/geometry.js'
import { composeTerrainDocument } from './compose.js'
import { getLegacyGeneration } from './composition-contracts.js'
import { generateTerrainDocumentV14, terrainGenerationInputV14Schema, type TerrainGenerationInputV14 } from './generate.js'
import { inlandLandform } from './inland-landform.js'
import { checkInlandCrossing } from './inland-terrain.js'
import { riverGuideFromCorners } from './terrain-guide.js'
import { CANYON_MATERIAL_IDS, compactCanyonId } from '../visual/canyon-detail-art.js'

const floor = 'visual-floor'

function fixture(kind: TerrainGenerationInputV14['kind'] = 'river', options: Partial<TerrainGenerationInputV14> = {}, canyonArt: boolean | 'compact' = false) {
  const input: TerrainGenerationInputV14 = { kind, sceneId: 'inland-test', algorithmVersion: 14, seed: 'terrain-v1-0',
    widthMm: 24000, heightMm: 24000, quality: 'standard', budgetProfileId: 'standard', ...options }
  let base = createShoreBlankDocument('island', { sceneId: input.sceneId, title: '内陆地形', widthMm: input.widthMm,
    heightMm: input.heightMm, now: '2026-11-28T00:00:00.000Z', preset: 'narrative' }, false, false, 'naturalStone')
  if (canyonArt) {
    base = appendWholePlantDefinitions(base, new Set(['fern-full-crown']))
    appendCanyonDetailArt(base, canyonArt === 'compact')
    delete base.floors[floor].environment
  }
  return { base, input, result: generateTerrainDocumentV14(base, input) }
}

function crossSection(rings: PointMm[][], y: number) {
  const xs = rings.flatMap(ring => ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length]
    return (a.y <= y && y < b.y || b.y <= y && y < a.y) ? [a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)] : []
  }))
  expect(xs).toHaveLength(2)
  return { center: (xs[0] + xs[1]) / 2, width: Math.abs(xs[1] - xs[0]) }
}

/** Measure the actual saved water polygons across the valley at a downstream station. */
function waterSection(document: SceneDocument, y: number) {
  return crossSection(Object.values(document.terrainAreas).filter(area => area.waterSurface).map(terrainPoints), y)
}

describe('inland terrain generation', () => {
  it('saves two real falls, a plunge pool, continuous ground and a usable elevated crossing', () => {
    const { result: { document, activity }, input } = fixture()
    const head = document.terrainAreas['terrain-river-head'], upper = document.terrainAreas['terrain-river-upper']
    const lower = document.terrainAreas['terrain-river-lower'], bluff = document.terrainAreas['terrain-high']
    expect([head, upper, lower].every(area => area.waterSurface?.flow === 'mountain-stream' && area.blocksMovement)).toBe(true)
    expect(head.groundElevationMm - upper.groundElevationMm).toBe(270)
    expect(upper.groundElevationMm - lower.groundElevationMm).toBe(1220)
    for (const area of [head, upper]) {
      expect(Object.values(area.edgeFinish!.local).filter(style => style.form === 'waterfall')).toHaveLength(1)
    }
    const lip = Math.min(...terrainPoints(lower).map(p => p.y))
    expect(waterSection(document, lip + input.heightMm * .095).width).toBeGreaterThan(1.7 * waterSection(document, lip).width)
    const ground = createSupportQuery(document, floor)
    for (let y = 300; y < input.heightMm; y += 1200) for (let x = 300; x < input.widthMm; x += 1200) {
      expect(ground.sample({ x, y })?.rootSupportRef.kind).toBe('terrainArea')
    }
    expect(bluff.relief!.offsetsMm.length).toBe(bluff.relief!.rows * bluff.relief!.columns)
    expect(Math.max(...bluff.relief!.offsetsMm) - Math.min(...bluff.relief!.offsetsMm)).toBeGreaterThan(500)
    const stoneFaces = Object.values(document.terrainAreas).flatMap(area => area.edgeFinish ?
      [...(area.edgeFinish.base ? [area.edgeFinish.base] : []), ...Object.values(area.edgeFinish.local)] : [])
    expect(stoneFaces.every(style => !style.rubble)).toBe(true)
    const streamRocks = Object.values(document.terrainAreas).filter(area => area.id.startsWith('terrain-stream-rock-'))
    expect(streamRocks.length).toBeGreaterThanOrEqual(2)
    expect(streamRocks.every(area => area.reliefFinish === 'weathered-v3' && area.boundaryMm.length > 12
      && Math.max(...area.relief!.offsetsMm) - Math.min(...area.relief!.offsetsMm) > 140)).toBe(true)
    expect(document.terrainAreas['terrain-summit-crag']?.blocksMovement).toBe(true)
    expect(supportedPolygon(document, activity.boundaryMm, activity.supportRef, floor)).toBe(true)
    const crossing = checkInlandCrossing(document), bridge = document.paths['terrain-bridge']
    expect(bridge.assembly!.bridge).toMatchObject({ finish: 'timber', deckAppearance: 'rough-boards-v1',
      roadLinks: { start: { pathId: 'terrain-west-trail', end: 'end' }, end: { pathId: 'terrain-east-trail', end: 'start' } } })
    expect(document.terrainAreas[crossing.deckId].groundElevationMm).toBe(bridge.assembly!.bridge!.elevationMm)
    expect(crossing.widthMm).toBeGreaterThanOrEqual(1000)
    const bridgeStart = bridge.centerlineMm[0]
    expect(bridgeStart.y).toBeLessThan(input.heightMm * .4)
    expect(bridgeStart.x).toBeLessThan(input.widthMm * .45)
    const broken = structuredClone(document)
    broken.paths['terrain-west-trail'].centerlineMm.at(-1)!.y += 1400
    expect(() => checkInlandCrossing(broken)).toThrow()
  })

  it('binds a locally editable river bend to the same millimetre samples in both banks', () => {
    const { result: { document } } = fixture()
    const bend = visualBase(document)!.boundaries['terrain-river-bend-curve']
    if (bend.binding.kind !== 'terrain') throw Error('Expected terrain-bound river bend')
    expect(bend.binding.sides.map(side => side.areaId).sort()).toEqual(['terrain-low', 'terrain-river-lower'])
    expect(new Set(bend.binding.sides.map(side => side.reverse)).size).toBe(2)
    const samples = sampleVisualBoundary(bend).points
    for (const side of bend.binding.sides) {
      const ring = document.terrainAreas[side.areaId].boundaryMm, from = ring.findIndex(point => point.id === side.startPointId)
      const chain = samples.map((_, i) => ring[(from + i) % ring.length])
      expect(chain.at(-1)!.id).toBe(side.endPointId)
      expect(chain.map(row => row.positionMm)).toEqual(side.reverse ? samples.slice().reverse() : samples)
    }
  })

  it('turns a straight rectangular river sketch into a saved meander with a throat and pool', () => {
    const river = riverGuideFromCorners({ x: 6900, y: 1300 }, { x: 9100, y: 22700 })
    const { result, base, input } = fixture('river', { guide: { river } })
    const sections = [4700, 6900, 9100, 11300, 13500, 15700, 17900, 20100].map(y => waterSection(result.document, y))
    const excursions = sections.map(section => Math.abs(section.center - river.centerlineMm[0].x))
    expect(Math.max(...excursions)).toBeGreaterThan(550)
    expect(Math.max(...excursions)).toBeLessThan(river.widthMm! * 1.4)
    expect(Math.max(...sections.map(row => row.width))).toBeGreaterThan(1.8 * Math.min(...sections.map(row => row.width)))
    const composed = composeTerrainDocument(base, result, 'river-guide-birth', taskBudgetProfile(input.budgetProfileId))
    expect(getLegacyGeneration(composed.document)?.recipes['terrain-recipe']).toMatchObject({ parameters: { guide: { river } } })
    expect(checkInlandCrossing(composed.document).widthMm).toBeGreaterThanOrEqual(1000)
  })

  it.each([
    ['horizontal upstream', [{ x: 22000, y: 12500 }, { x: 2200, y: 12500 }], 2250],
    ['wide', [{ x: 12000, y: 1000 }, { x: 12000, y: 23500 }], 12000],
    ['elbow', [{ x: 5500, y: 800 }, { x: 5500, y: 8400 }, { x: 9000, y: 8400 }, { x: 9200, y: 21800 }], 1850],
  ] as [string, PointMm[], number][])('retains supported trail width through a %s sketch', (seed, centerlineMm, widthMm) => {
    const { result: { document } } = fixture('river', { seed, guide: { river: { centerlineMm, widthMm } } })
    const { widthMm: clearWidth } = checkInlandCrossing(document)
    expect(clearWidth).toBeGreaterThanOrEqual(1000)
    const source = terrainPoints(document.terrainAreas['terrain-river-head'])
    if (centerlineMm[0].x > centerlineMm.at(-1)!.x) expect(Math.max(...source.map(point => point.x))).toBe(24000)
  })

  it('explains when a river sketch leaves too little dry ground to connect a bridge', () => {
    const river = { centerlineMm: [{ x: 1400, y: 1600 }, { x: 1400, y: 21800 }], widthMm: 1800 }
    expect(() => fixture('river', { guide: { river } })).toThrow('两岸分别留出至少3米')
  })

  it('keeps the explicitly chosen rubble density on the bank and its local cliff segments', () => {
    const { result: { document } } = fixture('river', { edgeFinish: 'layered-bank' })
    const bluff = document.terrainAreas['terrain-east-bluff'].edgeFinish!
    expect(bluff.base?.rubble).toBe(.58)
    expect(Object.values(bluff.local).every(style => style.rubble === .58)).toBe(true)
  })

  it.each([[18000, 'small', 'terrain-v1-1'], [18000, 'small', 'terrain-v1-2'],
    [18000, 'small', 'terrain-v1-3'], [18000, 'small', 'terrain-v1-4'],
    [24000, 'standard', 'terrain-v1-4'], [24000, 'standard', 'custom-seed']] as const)(
    'fits the full canyon route between simple bank polygons at %d mm, %s, %s', (heightMm, budgetProfileId, seed) => {
      const { result: { document } } = fixture('river', { heightMm, budgetProfileId, seed, finish: 'canyon-detail-v1' })
      expect(checkInlandCrossing(document).widthMm).toBe(1010)
      const path = document.paths['terrain-summit-trail']
      expect(checkTerrainRoute(document, { floorId: floor, pointsMm: path.centerlineMm, widthMm: path.widthMm }))
        .toMatchObject({ ok: true, connectionIds: expect.arrayContaining(['terrain-east-bluff-steps', 'terrain-summit-steps']) })
    })

  it.each([[24000, 18000, 'small', 'terrain-v1-0'], [24000, 18000, 'standard', 'terrain-v1-0'], [24000, 24000, 'standard', 'terrain-v1-0'],
    [120000, 90000, 'small', 'terrain-v1-0'], [32400, 18000, 'small', 'terrain-v1-1']] as const)('sculpts the selected canyon finish on a real supported %d by %d map', (widthMm, heightMm, budgetProfileId, seed) => {
    const { result: { document, activity, skeleton }, input } = fixture('river', { widthMm, heightMm, budgetProfileId, seed, finish: 'canyon-detail-v1' })
    const form = inlandLandform(input, skeleton.variant)
    const bluff = document.terrainAreas['terrain-west-bluff'], bench = document.terrainAreas['terrain-west-trail-bench']
    expect(bluff.groundElevationMm - bench.groundElevationMm).toBeGreaterThan(2400)
    expect(bluff.reliefFinish).toBe('canyon-strata-v1')
    const upstream = document.terrainAreas['terrain-river-upper'], pool = document.terrainAreas['terrain-river-lower']
    expect(upstream.waterSurface?.flow).toBe('mountain-stream-v2')
    const lip = upstream.boundaryMm.findIndex(v => upstream.edgeFinish?.local[v.segmentId]?.form === 'waterfall')
    const start = upstream.boundaryMm[lip].positionMm, end = upstream.boundaryMm[(lip + 1) % upstream.boundaryMm.length].positionMm
    const tail = document.terrainAreas['terrain-river-outflow']
    expect(tail.groundElevationMm).toBe(pool.groundElevationMm)
    expect(tail.waterSurface?.color).toBe(pool.waterSurface?.color)
    expect(upstream.groundElevationMm - pool.groundElevationMm).toBe(Math.round(780 * form.verticalScale) - Math.round(-440 * form.verticalScale))
    const poolRing = terrainPoints(pool), matching = poolRing.findIndex(p => p.x === end.x && p.y === end.y)
    expect(matching).toBeGreaterThanOrEqual(0)
    expect(poolRing[(matching + 1) % poolRing.length]).toEqual(start)
    expect(Math.abs(start.x - end.x)).toBeGreaterThan(0)
    expect(Math.abs(start.y - end.y)).toBeGreaterThan(0)
    const key = (p: PointMm) => p.x + '/' + p.y
    const tailRing = terrainPoints(tail), outlet = poolRing.flatMap((a, i) => {
      const b = poolRing[(i + 1) % poolRing.length], j = tailRing.findIndex(p => key(p) === key(b))
      return j >= 0 && key(tailRing[(j + 1) % tailRing.length]) === key(a) ? [Math.hypot(b.x - a.x, b.y - a.y)] : []
    })
    expect(outlet).toHaveLength(1)
    const upstreamPoints = new Set(terrainPoints(upstream).map(key)), poolPoints = new Set(poolRing.map(key))
    if (seed === 'terrain-v1-0') {
      const reach = form.mouth!, station = (f: number) => reach.fall + f * (reach.outlet - reach.fall)
      const wet = (f: number) => waterSection(document, Math.round(station(f) * heightMm))
      const first = wet(.52), pocket = wet(.65), second = wet(.76)
      expect(first.center - form.axis(station(.52)) * widthMm).toBeGreaterThan(520 * form.scale)
      expect(form.axis(station(.76)) * widthMm - second.center).toBeGreaterThan(250 * form.scale)
      expect(pocket.width).toBeGreaterThan(1.7 * Math.max(first.width, second.width, outlet[0]))
      expect(Math.min(first.width, second.width)).toBeGreaterThan(400 * form.scale)
      expect(Math.max(...Array.from({ length: 16 }, (_, i) => wet(.16 + i * .052).width)))
        .toBeLessThan(2.4 * Math.hypot(end.x - start.x, end.y - start.y))
      const supports = createSupportQuery(document, floor)
      for (const [side, host, fraction] of [['west', 'terrain-low', .52], ['east', 'terrain-east-bank', .76]] as const) {
        const rock = document.terrainAreas['terrain-' + side + '-tailwater-rock'], points = terrainPoints(rock)
        expect(rock.blocksMovement && !!rock.relief).toBe(true)
        expect(polygonInside(points, terrainPoints(document.terrainAreas[host]))).toBe(true)
        const shared = points.filter(p => poolPoints.has(key(p)))
        expect(shared.length).toBeGreaterThan(3)
        const y = Math.round(station(fraction) * heightMm), section = crossSection([points], y)
        expect(section.width).toBeGreaterThan(1000 * form.scale)
        const crown = supports.sample({ x: Math.round(section.center), y })!
        expect(crown.rootSupportRef).toEqual({ kind: 'terrainArea', id: rock.id })
        expect(crown.zMm - pool.groundElevationMm).toBeGreaterThan(430 * form.verticalScale)
      }
    }
    const mouths = new Set<string>()
    for (const [side, ownerId] of [['west', 'terrain-low'], ['east', 'terrain-east-bank']]) {
      const plate = document.terrainAreas['terrain-' + side + '-fall-buttress'], owner = document.terrainAreas[ownerId]
      const rim = terrainPoints(plate), box = reliefBounds(rim), slope = reliefBounds(terrainPoints(owner))
      const heightAt = (p: PointMm) => plate.groundElevationMm + sampleTerrainRelief(plate.relief!, box, p).offsetMm
      const rootHeight = (p: PointMm) => owner.groundElevationMm + sampleTerrainRelief(owner.relief!, slope, p).offsetMm
      const nose = rim.find(p => key(p) === key(start) || key(p) === key(end))!
      mouths.add(key(nose))
      expect(rim.filter(p => poolPoints.has(key(p))).length).toBeGreaterThan(2)
      expect(rim.filter(p => upstreamPoints.has(key(p))).length).toBeGreaterThan(2)
      expect(heightAt(nose) - pool.groundElevationMm).toBeGreaterThan(850)
      // The same slab tapers into the hillside upstream and exposes a real rock face downstream.
      const dryEdge = rim.filter(p => !poolPoints.has(key(p)) && !upstreamPoints.has(key(p)))
      const heightAboveSlope = dryEdge.map(p => heightAt(p) - rootHeight(p))
      expect(Math.min(...heightAboveSlope.map(Math.abs))).toBeLessThan(240)
      expect(Math.max(...heightAboveSlope)).toBeGreaterThan(360)
      const bed = form.mouth!.plates[side === 'west' ? 0 : 1]
      const cutoff = bed.start + .21 * (bed.end - bed.start)
      const inWater = (p: PointMm) => upstreamPoints.has(key(p)) || poolPoints.has(key(p))
      let joinedLengthMm = 0
      for (let i = 0; i < rim.length; i++) {
        const a = rim[i], b = rim[(i + 1) % rim.length]
        if (Math.max(form.local(a).t, form.local(b).t) > cutoff || inWater(a) && inWater(b)) continue
        joinedLengthMm += Math.hypot(b.x - a.x, b.y - a.y)
        for (const f of [.1, .5, .9]) {
          const p = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
          const rock = sampleTerrainRelief(plate.relief!, box, p), bank = sampleTerrainRelief(owner.relief!, slope, p)
          expect(Math.abs(plate.groundElevationMm + rock.offsetMm - owner.groundElevationMm - bank.offsetMm)).toBeLessThan(2)
          const n = rock.normal, m = bank.normal
          expect(n.x * m.x + n.y * m.y + n.z * m.z).toBeGreaterThan(Math.cos(Math.PI / 180))
        }
      }
      expect(joinedLengthMm).toBeGreaterThan((side === 'west' ? 1700 : 2700) * form.scale)
    }
    expect(mouths).toEqual(new Set([key(start), key(end)]))
    if (widthMm === 24000 && budgetProfileId === 'standard' && seed === 'terrain-v1-0') {
      for (const role of ['west-fall-buttress', 'east-fall-buttress', 'west-tailwater-rock', 'east-tailwater-rock']) {
        const rock = new Set(terrainPoints(document.terrainAreas['terrain-' + role]).map(key))
        const wetTurns = poolRing.flatMap((b, i) => {
          const a = poolRing[(i + poolRing.length - 1) % poolRing.length], c = poolRing[(i + 1) % poolRing.length]
          if (![a, b, c].every(point => rock.has(key(point)))) return []
          const ax = b.x - a.x, ay = b.y - a.y, bx = c.x - b.x, by = c.y - b.y
          return [Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by))]
        })
        expect(wetTurns.length).toBeGreaterThan(2)
        expect(Math.max(...wetTurns)).toBeLessThan(80 * Math.PI / 180)
      }
    }
    expect(document.paths['terrain-bridge'].assembly?.bridge?.deckAppearance).toBe('rough-boards-v2')
    expect(checkInlandCrossing(document).widthMm).toBeGreaterThanOrEqual(1000)
    const summit = document.paths['terrain-summit-trail'], ground = createSupportQuery(document, floor)
    if (skeleton.variant === 0) {
      // The western cap comes forward between two sheltered recesses. The
      // broad eastern crown has a shallow top above the actual lower shelf.
      const crown = terrainPoints(document.terrainAreas['terrain-west-crown-0'])
      const acrossAt = (t: number) => {
        const y = t * heightMm
        return Math.max(...crown.flatMap((a, i) => {
          const b = crown[(i + 1) % crown.length]
          return (a.y <= y && y < b.y || b.y <= y && y < a.y) ? [a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)] : []
        }))
      }
      expect(acrossAt(.28) - Math.max(acrossAt(.2), acrossAt(.37))).toBeGreaterThan(800 * form.scale)
      const top = [.39, .47].map(v => form.bankPoint(1, v, form.rims(1, v).upper * .25))
      const heights = top.map(p => ground.sample(p)!.zMm)
      const foot = form.bankPoint(1, .47, form.rims(1, .47).upper * .91)
      expect(Math.hypot(top[1].x - top[0].x, top[1].y - top[0].y)).toBeGreaterThan(1300 * form.scale)
      expect(Math.abs(heights[0] - heights[1])).toBeLessThan(160 * form.verticalScale)
      expect(Math.min(...heights) - ground.sample(foot)!.zMm).toBeGreaterThan(1000 * form.verticalScale)
    }
    const route = checkTerrainRoute(document, { floorId: floor, pointsMm: summit.centerlineMm, widthMm: summit.widthMm })
    expect(route.ok).toBe(true)
    expect(new Set(route.connectionIds)).toEqual(new Set(['terrain-east-bluff-steps','terrain-summit-steps']))
    expect(pointInPolygon(summit.centerlineMm.at(-1)!, activity.boundaryMm)).toBe(true)
    for (const id of ['terrain-east-bluff-steps', 'terrain-summit-steps']) {
      const flight = document.terrainConnections[id]
      expect(flight.kind).toBe('stairs')
      expect(checkTerrainRoute(document, { floorId: floor, pointsMm: [flight.from.positionMm, flight.to.positionMm],
        widthMm: flight.widthMm })).toMatchObject({ ok: true, connectionIds: expect.arrayContaining([id]) })
      for (const end of [flight.from, flight.to]) {
        expect(ground.rootAt(end.positionMm)).toEqual(end.surfaceRef)
        expect(ground.flatOn(end.positionMm, end.surfaceRef)).toBe(true)
      }
    }
    expect(terrainGenerationInputV14Schema.safeParse({ ...input, kind: 'forest' }).success).toBe(false)
  })

  it('moves the grove with its drawn footprint and grows an irregular outer canopy', () => {
    function treesAt(x: number) {
      const boundaryMm = [{ x, y: 1600 }, { x: x + 8900, y: 1600 }, { x: x + 8900, y: 20900 }, { x, y: 20900 }]
      const { result: { document } } = fixture('forest', { guide: { woodland: { boundaryMm } } })
      const trees = Object.values(document.props).filter(prop => prop.id.startsWith('terrain-tree-'))
      expect(trees.length).toBeGreaterThan(6)
      expect(trees.filter(tree => pointInPolygon(tree.positionMm, boundaryMm)).length).toBeGreaterThan(trees.length * .7)
      expect(trees.some(tree => transformBounds(tree.visualBoundsMm, tree.positionMm, tree.rotationDeg).some(p => !pointInPolygon(p, boundaryMm)))).toBe(true)
      for (const tree of trees) expect(supportedPolygon(document, propFootprint(tree), tree.supportRef, floor)).toBe(true)
      return trees.reduce((sum, tree) => sum + tree.positionMm.x, 0) / trees.length
    }
    expect(treesAt(13500) - treesAt(1300)).toBeGreaterThan(9000)
  })

  it.each([
    ['river', 'terrain-v1-1', 32400, 18000, 'small'], ['mixed', 'terrain-v1-3', 120000, 90000, 'expanded'],
    ['forest', 'terrain-v1-2', 24000, 18000, 'small'], ['lake', 'terrain-v1-3', 24000, 24000, 'standard'],
    ['hill', 'terrain-v1-4', 24000, 18000, 'small'],
  ] as const)('composes the editable %s recipe at its registered budget', (kind, seed, widthMm, heightMm, budgetProfileId) => {
    const { base, result } = fixture(kind, { seed, widthMm, heightMm, budgetProfileId })
    const profile = taskBudgetProfile(budgetProfileId), { document, usage } = composeTerrainDocument(base, result, 'inland-birth', profile)
    expect(usage!.intersectionPairs).toBeLessThanOrEqual(profile.limits.intersectionPairs)
    expect(usage!.gridNodes).toBeLessThanOrEqual(profile.limits.gridNodes)
    expect(Object.values(document.terrainAreas).some(area => area.relief && area.surfaceStyle)).toBe(true)
    expect(Object.values(document.props).every(prop => !!document.propDefinitions[prop.definitionRef!.id])).toBe(true)
    expect(Object.keys(document.props).length).toBeGreaterThan(10)
    expect(getLegacyGeneration(document)!.recipes['terrain-recipe']).toMatchObject({ algorithmVersion: 14, seed })
    if (kind === 'river' || kind === 'mixed') expect(checkInlandCrossing(document).widthMm).toBeGreaterThanOrEqual(1000)
    if (kind === 'lake') expect(document.terrainAreas['terrain-lake']).toMatchObject({ blocksMovement: true, waterSurface: { waveStrength: .35 } })
  })
})

describe('detailed canyon ecology', () => {
  it('fits turned stair flights onto a real dry shelf in a guided cross-valley', () => {
    const { result: { document } } = fixture('river', { widthMm: 30000, heightMm: 24000, seed: 'terrain-v1-1', finish: 'canyon-detail-v1',
      guide: { river: { widthMm: 1750, centerlineMm: [{ x: 29200, y: 9050 }, { x: 22300, y: 11300 },
        { x: 15200, y: 9300 }, { x: 7300, y: 13700 }, { x: 800, y: 11900 }] } } }, true)
    const summit = document.paths['terrain-summit-trail']
    expect(summit.centerlineMm).toHaveLength(3)
    const [a, b, c] = summit.centerlineMm
    const heading = (from: PointMm, to: PointMm) => Math.atan2(to.y - from.y, to.x - from.x)
    expect(Math.abs(heading(a, b) - heading(b, c))).toBeGreaterThan(12 * Math.PI / 180)
    expect(createSupportQuery(document, floor).sample(b)).toMatchObject({ walkable: true,
      rootSupportRef: { kind: 'terrainArea', id: 'terrain-east-bluff' } })
    expect(checkTerrainRoute(document, { floorId: floor, pointsMm: summit.centerlineMm, widthMm: summit.widthMm }))
      .toMatchObject({ ok: true, connectionIds: expect.arrayContaining(['terrain-east-bluff-steps', 'terrain-summit-steps']) })
    const [bridgeStart, bridgeEnd] = document.paths['terrain-bridge'].centerlineMm
    expect(bridgeStart.x).toBe(bridgeEnd.x)
    expect(document.terrainAreas['terrain-east-bank'].edgeFinish?.base?.grass).toBeLessThan(.5)
  })

  it('keeps room in the small-budget profile for the largest editable canyon', () => {
    const budget = taskBudgetProfile('small')
    const { base, result } = fixture('river', { widthMm: 120000, heightMm: 90000, budgetProfileId: 'small', finish: 'canyon-detail-v1' }, 'compact')
    const { document, usage } = composeTerrainDocument(base, result, 'inland-large-canyon', budget)
    expect(usage!.intersectionPairs).toBeLessThanOrEqual(budget.limits.intersectionPairs * .75)
    const trail = document.paths['terrain-summit-trail']
    expect(trail.surfaceStyle).toEqual(document.paths['terrain-east-trail'].surfaceStyle)
    expect(trail.surfaceStyle!.base.materialRef.id).toBe(compactCanyonId(CANYON_MATERIAL_IDS.trail))
    const texture = document.materials[trail.surfaceStyle!.base.materialRef.id].textureAssetId
    expect(document.assets[texture]).toMatchObject({ pixelWidth: 512, pixelHeight: 512 })
    expect(document.materials[CANYON_MATERIAL_IDS.trail]).toBeUndefined()
    expect(Object.values(document.terrainConnections).every(connection => connection.route?.renderProfile === 'naturalRockSteps10')).toBe(true)
    expect(checkTerrainRoute(document, { floorId: floor, pointsMm: trail.centerlineMm, widthMm: trail.widthMm }))
      .toMatchObject({ ok: true, connectionIds: expect.arrayContaining(['terrain-east-bluff-steps', 'terrain-summit-steps']) })
  })

  it.each([[18000, 'small'], [24000, 'standard']] as const)('grounds the cover and stones while keeping the complete %d mm map routes and water visible', (heightMm, budgetProfileId) => {
    const { base, result } = fixture('river', { heightMm, budgetProfileId, finish: 'canyon-detail-v1' }, true)
    const { document } = result, query = createSupportQuery(document, floor)
    const water = Object.values(document.terrainAreas).filter(area => area.waterSurface).map(terrainPoints)
    const clear = [result.activity.boundaryMm, ...Object.values(document.paths).map(pathPolygon),
      ...Object.values(document.terrainConnections).flatMap(row => [connectionFootprint(row), corridor(row.from.positionMm, row.to.positionMm, row.widthMm, true)])]
    const props = Object.values(document.props), trees = props.filter(prop => prop.id.startsWith('terrain-tree-'))
    expect(trees.length).toBeGreaterThan(1)
    expect(props.filter(prop => prop.id.startsWith('terrain-stone-')).length).toBeGreaterThan(3)
    for (const prop of props) {
      expect(query.sample(prop.positionMm)?.rootSupportRef).toEqual(prop.supportRef)
      expect(supportedPolygon(document, propFootprint(prop), prop.supportRef, floor)).toBe(true)
      const appearance = transformBounds(prop.visualBoundsMm, prop.positionMm, prop.rotationDeg)
      expect([...clear, ...water].every(ring => polygonDistance(appearance, ring) > 0)).toBe(true)
    }
    const upper = document.terrainAreas['terrain-river-upper']
    const edgeIndex = upper.boundaryMm.findIndex(point => upper.edgeFinish?.local[point.segmentId]?.form === 'waterfall')
    const a = upper.boundaryMm[edgeIndex].positionMm, b = upper.boundaryMm[(edgeIndex + 1) % upper.boundaryMm.length].positionMm
    for (const side of ['west', 'east']) {
      const rock = document.terrainAreas[`terrain-${side}-fall-buttress`]
      const mark = rock.surfaceStyle!.overlays.find(overlay => overlay.id.startsWith(rock.id + '-cover-'))
      expect(mark).toBeDefined()
      expect(mark!.boundaryMm.every(p => distanceToSegment(p, a, b) < 1800)).toBe(true)
      expect(trees.every(prop => polygonDistance(terrainPoints(rock), transformBounds(prop.visualBoundsMm, prop.positionMm, prop.rotationDeg)) > 0)).toBe(true)
      const cover = rock.surfaceStyle!.overlays.reduce((sum, overlay) => sum + Math.abs(signedVisualArea(overlay.boundaryMm)), 0)
      expect(cover).toBeLessThan(Math.abs(signedVisualArea(terrainPoints(rock))) * .30)
    }
    for (const area of Object.values(document.terrainAreas)) for (const patch of area.surfaceStyle?.overlays ?? []) {
      if (!patch.id.startsWith(area.id + '-cover-')) continue
      expect(supportedPolygon(document, patch.boundaryMm, { kind: 'terrainArea', id: area.id }, floor)).toBe(true)
      expect(clear.every(ring => polygonDistance(patch.boundaryMm, ring) >= patch.blendWidthMm)).toBe(true)
    }
    const budget = taskBudgetProfile(budgetProfileId), composed = composeTerrainDocument(base, result, 'inland-ecology-birth', budget)
    expect(composed.usage!.intersectionPairs).toBeLessThanOrEqual(budget.limits.intersectionPairs)
  })

  it('places wooded groups in the same traced grove when the river runs westward', () => {
    const boundaryMm = [{ x: 1200, y: 2350 }, { x: 11300, y: 2350 }, { x: 11300, y: 9500 }, { x: 1200, y: 9500 }]
    const { result: { document } } = fixture('river', { finish: 'canyon-detail-v1', guide: {
      river: { centerlineMm: [{ x: 22000, y: 12500 }, { x: 2200, y: 12500 }], widthMm: 2250 },
      woodland: { boundaryMm },
    } }, true)
    const trees = Object.values(document.props).filter(prop => prop.id.startsWith('terrain-tree-'))
    expect(trees.length).toBeGreaterThan(5)
    expect(trees.filter(prop => pointInPolygon(prop.positionMm, boundaryMm)).length).toBeGreaterThan(trees.length * .7)
    expect(trees.some(prop => prop.id.includes('-copse-'))).toBe(true)
    expect(checkInlandCrossing(document).widthMm).toBeGreaterThanOrEqual(1000)
  })
})
