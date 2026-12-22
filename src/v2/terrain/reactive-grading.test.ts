import { describe, expect, it } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, filterWorldForAudience, measureFluidCenterlineMm, WorldStore,
  type PathV2, type PointMm, type TerrainHeightfieldV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { createEmptyHeightfield, decodeHeightfieldRle, encodeHeightfieldRle, sampleHeightfieldMm } from './heightfield.js'
import { computeSlopedFoundationsMm, gradeWorldTerrainReactiveMm } from './reactive-grading.js'
import { gradeTerrain } from './earthworks.js'
import { samplePathCrossSectionSupportMm, solveDpStairFlightMm, solvePathSlopeStairsMm } from './slope-stairs.js'

const pt = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, right: number, bottom: number): PointMm[] => [
  pt(x, y), pt(right, y), pt(right, bottom), pt(x, bottom),
]
const visible = (doc: WorldDocumentV2) => filterWorldForAudience(doc, 'player')

function withRelief(doc: WorldDocumentV2, fn: (x: number, y: number) => number, step = 1000): WorldDocumentV2 {
  const floor = doc.floors[0]
  const grid = createEmptyHeightfield(floor.boundsMm, step)
  const samples = Array.from({ length: grid.rows * grid.cols }, (_, i) => {
    const x = grid.originMm.x + (i % grid.cols) * step
    const y = grid.originMm.y + Math.floor(i / grid.cols) * step
    return Math.round(fn(x, y))
  })
  floor.heightfield = { ...grid, rleMm: encodeHeightfieldRle(samples) }
  return doc
}

function sampleAt(hf: TerrainHeightfieldV2, x: number, y: number): number {
  return sampleHeightfieldMm(hf, x, y)
}

function makeRoad(id: string, centerlineMm: PointMm[], widthMm = 2000): PathV2 {
  return {
    id,
    floorId: 'ground',
    kind: 'road',
    visibility: 'public',
    material: 'path-cobble',
    centerlineMm,
    widthMm,
    elevationMm: 0,
  }
}

function sampleRoadCrossSectionAtDistance(
  hf: TerrainHeightfieldV2,
  decoded: Int32Array,
  floorElevationMm: number,
  road: PathV2,
  distanceMm: number,
): number {
  const segments = measureFluidCenterlineMm(road.centerlineMm)
  for (const seg of segments) {
    if (distanceMm <= seg.distanceMm + seg.lengthMm + 1e-6) {
      const local = Math.max(0, Math.min(seg.lengthMm, distanceMm - seg.distanceMm))
      const centerMm = {
        x: seg.startMm.x + seg.flow.x * local,
        y: seg.startMm.y + seg.flow.y * local,
      }
      const across = { x: -seg.flow.y, y: seg.flow.x }
      return samplePathCrossSectionSupportMm(hf, decoded, floorElevationMm, centerMm, across, road.widthMm)
    }
  }
  const last = segments.at(-1)!
  return samplePathCrossSectionSupportMm(
    hf,
    decoded,
    floorElevationMm,
    last.endMm,
    { x: -last.flow.y, y: last.flow.x },
    road.widthMm,
  )
}

describe('DP curved slope stairs', () => {
  it('returns empty stair flights and foundations on flat terrain', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    doc.paths.push(makeRoad('flat-road', [pt(2000, 4000), pt(12000, 4000)], 2000))
    const { doc: withRoom } = addRoomWithSharedWalls(doc, {
      floorId: 'ground',
      elevationMm: 0,
      polygonMm: rect(4000, 8000, 8000, 12000),
    })

    const view = visible(withRoom)
    expect(solvePathSlopeStairsMm(view)).toEqual([])
    expect(computeSlopedFoundationsMm(view)).toEqual([])
  })

  it('catches diagonal ridges inside a heightfield cell during cross-section support sampling', () => {
    // 1x1 cell [0..1000] x [0..1000] with ridge along diagonal (1,0)-(0,1): a=0, b=1000, c=1000, d=0
    const grid = createEmptyHeightfield({ x: 0, y: 0, width: 1000, height: 1000 }, 1000)
    const samples = new Int32Array([0, 1000, 1000, 0])
    const support = samplePathCrossSectionSupportMm(
      grid,
      samples,
      200,
      pt(500, 500),
      { x: 1, y: 1 },
      1000,
    )
    // Midpoint (500, 500) lies on the diagonal ridge peak (1000 mm + 200 mm floor datum)
    expect(support).toBe(1200)
  })

  it('generates bounded, monotonic DP stair flights with full cross-section ridge clearance on a curved hillside road', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    // Hillside sloping upward with +X, plus a sharp diagonal ridge hump across the middle
    withRelief(doc, (x, y) => {
      const slope = Math.max(0, (x - 2000) * 0.45)
      const ridge = Math.abs(x - 6500) < 120 && Math.abs(y - 6000) < 2500 ? 120 : 0
      return slope + ridge
    }, 1000)

    const curvedRoad = makeRoad('hill-trail', [
      pt(2000, 4000),
      pt(5000, 4500),
      pt(7000, 6500),
      pt(9500, 8000),
    ], 1800)
    doc.paths.push(curvedRoad)

    const view = visible(doc)
    const flights = solvePathSlopeStairsMm(view)
    expect(flights.length).toBeGreaterThanOrEqual(1)

    const decoded = decodeHeightfieldRle(view.floor.heightfield!)
    for (const flight of flights) {
      expect(flight.pathId).toBe('hill-trail')
      expect(flight.steps.length).toBeGreaterThan(2)
      expect(flight.maxRiseMm).toBeLessThanOrEqual(220)

      let prevTop = -Infinity
      for (const step of flight.steps) {
        expect(step.topElevationMm).toBeGreaterThanOrEqual(prevTop)
        expect(step.riseMm).toBeGreaterThanOrEqual(0)
        expect(step.riseMm).toBeLessThanOrEqual(220)
        prevTop = step.topElevationMm

        // Verify terrain cross-section never pierces the step top
        const sMin = Math.min(step.startDistanceMm, step.endDistanceMm)
        const sMax = Math.max(step.startDistanceMm, step.endDistanceMm)
        for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
          const dist = sMin + (sMax - sMin) * frac
          const support = sampleRoadCrossSectionAtDistance(view.floor.heightfield!, decoded, view.floor.elevationMm, curvedRoad, dist)
          expect(step.topElevationMm).toBeGreaterThanOrEqual(support - 1e-6)
        }
      }
    }
  })

  it('produces symmetric stair flights with matching step counts and elevations when a road centerline is reversed', () => {
    const docA = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    withRelief(docA, (x, y) => Math.max(0, (x - 2000) * 0.4 + (y - 3000) * 0.15), 1000)
    const centerline = [pt(2000, 3000), pt(5000, 5000), pt(8000, 6000), pt(11000, 8000)]
    docA.paths.push(makeRoad('winding', centerline, 2000))

    const docB = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    withRelief(docB, (x, y) => Math.max(0, (x - 2000) * 0.4 + (y - 3000) * 0.15), 1000)
    docB.paths.push(makeRoad('winding', centerline.toReversed(), 2000))

    const flightsA = solvePathSlopeStairsMm(visible(docA))
    const flightsB = solvePathSlopeStairsMm(visible(docB))

    expect(flightsA.length).toBeGreaterThanOrEqual(1)
    expect(flightsB.length).toBe(flightsA.length)

    const segments = measureFluidCenterlineMm(centerline)
    const last = segments.at(-1)!
    const totalLength = last.distanceMm + last.lengthMm

    const a = flightsA[0]
    const b = flightsB[flightsB.length - 1]
    expect(flightsB.length).toBe(flightsA.length)
    for (let f = 0; f < flightsA.length; f++) {
      const fa = flightsA[f]
      const fb = flightsB[flightsB.length - 1 - f]
      expect(fb.direction).toBe(-fa.direction)
      expect(fb.steps.length).toBe(fa.steps.length)
      expect(fb.maxRiseMm).toBe(fa.maxRiseMm)
      for (let i = 0; i < fa.steps.length; i++) {
        expect(fb.steps[i].topElevationMm).toBe(fa.steps[i].topElevationMm)
        expect(fb.steps[i].riseMm).toBe(fa.steps[i].riseMm)
        expect(fb.steps[i].startDistanceMm).toBeCloseTo(totalLength - fa.steps[i].endDistanceMm, 6)
        expect(fb.steps[i].endDistanceMm).toBeCloseTo(totalLength - fa.steps[i].startDistanceMm, 6)
      }
    }
    expect(b.steps.length).toBe(a.steps.length)
  })

  it('solves standalone DP profiles symmetrically for uphill and downhill directions', () => {
    const profile = Array.from({ length: 61 }, (_, i) => i * 25) // 0..1500 mm over 3000 mm (grade 0.5)
    const reversed = profile.toReversed()
    const up = solveDpStairFlightMm(profile, 0, 60, 50, 1)
    const down = solveDpStairFlightMm(reversed, 0, 60, 50, -1)

    expect(up.length).toBe(10)
    expect(down.length).toBe(up.length)
    for (let i = 0; i < up.length; i++) {
      expect(down[i].topElevationMm).toBe(up[i].topElevationMm)
      expect(down[i].riseMm).toBe(up[i].riseMm)
      expect(up[i].riseMm).toBeLessThanOrEqual(185)
    }
  })
})

describe('reactive terrain grading and sloped foundations', () => {
  it('keeps surface earthworks independent of public rooms, roads and water in a lower gallery', () => {
    const store = new WorldStore(withRelief(createBlankWorld({ widthMm: 16000, heightMm: 16000 }), x => 9000 + x / 5))
    const floorId = 'ground', polygonMm = rect(4000, 4000, 8000, 8000)
    const summit = store.addRoom({ floorId, elevationMm: 11000, polygonMm, spaceId: null })!.roomId
    const original = gradeWorldTerrainReactiveMm(visible(store.getSnapshot()))
    const spaceId = store.addExcavation({ floorId, terrainFloorId: floorId, visibility: 'public',
      polygonMm: rect(1000, 1000, 14000, 14000), bottomElevationMm: 0, clearHeightMm: 5000 })!
    const room = store.addRoom({ floorId, polygonMm, spaceId })!.roomId
    const road = store.addPath({ ...makeRoad('tunnel', [pt(3000, 9000), pt(12000, 9000)]), spaceId })!
    const water = store.addTerrainArea({ floorId, kind: 'water', visibility: 'public', material: 'water-stream',
      polygonMm: rect(4000, 10000, 8000, 12000), spaceId, elevationMm: 0, priority: 2 })!
    const before = store.getSnapshot(), view = visible(before)
    expect([summit, spaceId, room, road, water].every(Boolean)).toBe(true)
    expect(gradeWorldTerrainReactiveMm(view)).toEqual(original)
    expect(gradeTerrain(view, { kind: 'room', id: summit, shoulderMm: 500 }).heightfield).toBeDefined()
    for (const [kind, id] of [['room', room], ['road', road], ['water', water]] as const) {
      expect(() => gradeTerrain(view, { kind, id, shoulderMm: 500 })).toThrow('洞内')
    }
    expect(store.excavateWaterBed(water, 1500, 1500, original.heightfield)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
  })

  it('cannot bake grades or plinths into a layer without its own terrain', () => {
    const doc = createBlankWorld()
    doc.floors[0].terrainDomain = 'none'
    const street = makeRoad('street', [pt(1000, 3000), pt(4000, 3000)])
    const view = visible({ ...doc, paths: [street] })
    expect(() => gradeTerrain(view, { kind: 'road', id: street.id, shoulderMm: 0 })).toThrow('高度场')
    expect(() => gradeWorldTerrainReactiveMm(view)).toThrow('高度场')
    expect(computeSlopedFoundationsMm(view)).toEqual([])
  })

  it('merges adjacent rooms into one Union-Find plinth cluster while keeping distant rooms independent', () => {
    let doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    withRelief(doc, x => x * 0.25, 1000)

    const r1 = addRoomWithSharedWalls(doc, { floorId: 'ground', elevationMm: 0, polygonMm: rect(2000, 4000, 5000, 8000) })
    doc = r1.doc
    // Nearby room within clusterGapMm = 1200 (gap = 600 mm)
    const r2 = addRoomWithSharedWalls(doc, { floorId: 'ground', elevationMm: 0, polygonMm: rect(5600, 4000, 8600, 8000) })
    doc = r2.doc
    // Distant room far uphill (gap > 8000 mm)
    const r3 = addRoomWithSharedWalls(doc, { floorId: 'ground', elevationMm: 0, polygonMm: rect(17000, 4000, 21000, 8000) })
    doc = r3.doc

    const result = gradeWorldTerrainReactiveMm(visible(doc), { clusterGapMm: 1200 })

    expect(result.clusters).toHaveLength(2)
    expect(result.roomElevationsMm[r1.roomId]).toBe(result.roomElevationsMm[r2.roomId])
    expect(result.roomElevationsMm[r3.roomId]).toBeGreaterThan(result.roomElevationsMm[r1.roomId] + 2000)

    const mergedCluster = result.clusters.find(c => c.roomIds.includes(r1.roomId))!
    expect(mergedCluster.roomIds).toEqual([r1.roomId, r2.roomId].toSorted())
  })

  it('excludes hidden gm rooms from plinth clustering and terrain grading', () => {
    let base = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    withRelief(base, x => x * 0.3, 1000)
    const pub = addRoomWithSharedWalls(base, { floorId: 'ground', elevationMm: 0, polygonMm: rect(2000, 4000, 5000, 8000) })
    base = pub.doc

    let withSecret = addRoomWithSharedWalls(base, {
      floorId: 'ground',
      elevationMm: 0,
      polygonMm: rect(5400, 4000, 9000, 8000),
      visibility: 'gm',
    }).doc

    const cleanResult = gradeWorldTerrainReactiveMm(visible(base))
    const secretResult = gradeWorldTerrainReactiveMm(visible(withSecret))
    expect(secretResult).toEqual(cleanResult)
  })

  it('reconciles facing pad grades across a walled archway and respects maxRoadGrade along the road', () => {
    let doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
    // Steep cliff stepping from 0 mm to 6000 mm across x = 6000
    withRelief(doc, x => (x < 6000 ? 0 : 6000), 1000)

    const low = addRoomWithSharedWalls(doc, { floorId: 'ground', elevationMm: 0, polygonMm: rect(1000, 4000, 4000, 8000) })
    doc = low.doc
    const high = addRoomWithSharedWalls(doc, { floorId: 'ground', elevationMm: 0, polygonMm: rect(8000, 4000, 11000, 8000) })
    doc = high.doc

    // Freestanding wall at x = 6000 with an archway opening separating the two rooms
    doc.walls.push({
      id: 'gate-wall',
      floorId: 'ground',
      startMm: pt(6000, 2000),
      endMm: pt(6000, 10000),
      thicknessMm: 400,
      heightMm: 3500,
      elevationMm: 0,
      style: 'tavern-masonry',
      roomIds: [],
      blocksSight: true,
      blocksMovement: true,
      openings: [{
        id: 'arch-1',
        wallId: 'gate-wall',
        kind: 'door',
        style: 'archway',
        centerOffsetMm: 4000,
        widthMm: 1800,
        sillMm: 0,
        heightMm: 2600,
        state: 'open',
        locked: false,
        secret: false,
        revealed: true,
      }],
    })

    const road = makeRoad('gate-road', [pt(3000, 6000), pt(9000, 6000)], 1600)
    doc.paths.push(road)

    const maxRoadGrade = 0.72
    const result = gradeWorldTerrainReactiveMm(visible(doc), { clusterGapMm: 1200, maxRoadGrade, relaxPasses: 24 })

    const lowElev = result.roomElevationsMm[low.roomId]
    const highElev = result.roomElevationsMm[high.roomId]
    const runBetweenPads = 4000 // x=4000 to x=8000
    // Cliff must be reconciled to <= run * maxRoadGrade
    expect(Math.abs(highElev - lowElev)).toBeLessThanOrEqual(runBetweenPads * maxRoadGrade + 2)

    // Sample longitudinal grade along the road between pads
    const stepMm = 1000
    for (let x = 4000; x < 8000; x += stepMm) {
      const h0 = sampleAt(result.heightfield, x, 6000)
      const h1 = sampleAt(result.heightfield, x + stepMm, 6000)
      expect(Math.abs(h1 - h0) / stepMm).toBeLessThanOrEqual(maxRoadGrade + 0.05)
    }
  })

  it('keeps water area elevations strictly locked while surrounding room pads grade smoothly', () => {
    let doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
    withRelief(doc, (x, y) => (x >= 3000 && x <= 7000 && y >= 3000 && y <= 7000 ? -1200 : 1800), 1000)

    doc.terrainAreas.push({
      ...doc.terrainAreas[0],
      id: 'pond',
      kind: 'water',
      priority: 10,
      elevationMm: -1200,
      polygonMm: rect(3000, 3000, 7000, 7000),
      fluid: { mode: 'still', bank: 'auto', liquid: 'water', surfaceElevationMm: -200, depthMm: 1000 },
    })

    const adjacent = addRoomWithSharedWalls(doc, {
      floorId: 'ground',
      elevationMm: 0,
      polygonMm: rect(8000, 3000, 12000, 7000),
    })
    doc = adjacent.doc

    const result = gradeWorldTerrainReactiveMm(visible(doc), { padApronMm: 2500 })

    // Every water vertex remains locked at -1200 mm
    for (let y = 3000; y <= 7000; y += 1000) {
      for (let x = 3000; x <= 7000; x += 1000) {
        expect(sampleAt(result.heightfield, x, y)).toBe(-1200)
      }
    }
    // Adjacent room pad settles cleanly at its surrounding terrain elevation
    expect(sampleAt(result.heightfield, 10000, 5000)).toBe(result.roomElevationsMm[adjacent.roomId])
    expect(result.roomElevationsMm[adjacent.roomId]).toBeGreaterThan(1000)
  })

  it('emits stepped masonry foundation segments only along exposed downhill edges of a sloped room', () => {
    let doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    // Terrain slopes from +1000 mm at x=2000 down to -1000 mm at x=8000 (room center x=5000 is at 0 mm)
    withRelief(doc, x => Math.round((5000 - x) / 3), 1000)

    const { doc: withRoom, roomId } = addRoomWithSharedWalls(doc, {
      floorId: 'ground',
      elevationMm: 0,
      polygonMm: rect(2000, 3000, 8000, 7000),
    })

    const plans = computeSlopedFoundationsMm(visible(withRoom), { [roomId]: 0 }, {
      minFoundationDropMm: 40,
      foundationStepMm: 600,
    })

    expect(plans).toHaveLength(1)
    const plan = plans[0]
    expect(plan.roomId).toBe(roomId)
    expect(plan.maxDropMm).toBeGreaterThan(900)
    expect(plan.segments.length).toBeGreaterThan(0)

    for (const seg of plan.segments) {
      const segLen = Math.hypot(seg.endMm.x - seg.startMm.x, seg.endMm.y - seg.startMm.y)
      expect(segLen).toBeLessThanOrEqual(601)
      expect(seg.topElevationMm).toBe(0)
      expect(seg.topElevationMm - seg.bottomElevationMm).toBeGreaterThanOrEqual(40)
      // All exposed segments must lie on the downhill side (x >= 4900, never along the buried uphill x=2000 edge)
      expect(Math.max(seg.startMm.x, seg.endMm.x)).toBeGreaterThan(4900)
    }
    expect(plan.segments.some(seg => seg.startMm.x === 2000 && seg.endMm.x === 2000)).toBe(false)
    expect(plan.segments.some(seg => seg.startMm.x === 8000 && seg.endMm.x === 8000)).toBe(true)
  })
})
