import { expect, it, vi } from 'vitest'
import type { PointMm } from '../../../shared/model/scene.js'
import { WATER_PRESETS } from '../../../shared/ocean/contracts.js'
import type { ProjectedConnection, ProjectedSurface, ProjectedTerrainEdge, Projection } from '../../../shared/projection/types.js'
import { naturalEdgeStyle } from '../../../shared/visual/natural-edge-finish.js'
import { naturalEdgeSection } from '../../../shared/visual/natural-edge-profile.js'
import * as whitewater from './mountain-stream-detail.js'
import { ObliqueMesh } from './oblique-mesh.js'
import { addWorldSurfaces } from './oblique-surfaces.js'
import { projectGround } from './projected-ground.js'
import { detailWaterfallSection, usesSharedWaterfallSection } from './waterfall-section.js'

const p = (x: number, y: number) => ({ x, y })
const pool: ProjectedSurface = { id: 'pool', style: null, priority: 0, elevationMm: -440,
  points: [p(0, 0), p(1000, 0), p(1000, 3000), p(0, 3000)], waterSurface: { ...WATER_PRESETS.rough, flow: 'mountain-stream-v2' } }
const upper: ProjectedSurface = { ...pool, id: 'upper', elevationMm: 780, waterSurface: WATER_PRESETS.rough,
  points: [p(0, -2000), p(1000, -2000), p(1000, 0), p(0, 0)] }
const edge: ProjectedTerrainEdge = { id: 'lip', sourceAreaId: pool.id, neighborAreaId: upper.id, start: p(0, 0), end: p(1000, 0),
  elevationMm: pool.elevationMm, neighborElevationMm: upper.elevationMm, kind: 'cliff', shoreline: false, surfaceStyle: null,
  style: { color: '#8DABAF', bandWidthMm: 650, strokeWidthMm: 20 }, naturalFinish: naturalEdgeStyle('waterfall') }
const reverse = { ...edge, sourceAreaId: upper.id, neighborAreaId: pool.id, start: edge.end, end: edge.start,
  elevationMm: upper.elevationMm, neighborElevationMm: pool.elevationMm }
const expectPoint = (actual: PointMm, expected: PointMm) => expect(Math.hypot(actual.x - expected.x, actual.y - expected.y)).toBeLessThan(1e-8)

it('shares only a real flat drop into detailed water, independent of the projected owner', () => {
  expect(usesSharedWaterfallSection(edge, pool, upper)).toBe(true)
  expect(usesSharedWaterfallSection(reverse, upper, pool)).toBe(true)
  expect(usesSharedWaterfallSection(edge, { ...pool, waterSurface: WATER_PRESETS.rough }, upper)).toBe(false)
  const relief = { version: 1 as const, columns: 2, rows: 2, offsetsMm: [0, -2000, -2000, 0] }
  for (const side of [undefined, { ...upper, waterSurface: undefined }, { ...upper, relief }, { ...upper, regionsMm: [] },
    { ...upper, bridgeSupport: true as const }, { ...upper, elevationMm: pool.elevationMm - 100 }]) {
    expect(usesSharedWaterfallSection(edge, pool, side)).toBe(false)
    expect(usesSharedWaterfallSection(reverse, side, pool)).toBe(false)
  }
  for (const invalid of [{ ...edge, elevationMm: edge.neighborElevationMm }, { ...edge, neighborAreaId: null }, { ...edge, end: edge.start }]) {
    expect(detailWaterfallSection(invalid)).toBeUndefined()
  }
})

it.each([270, 1220])('retains the original oblique rows and interpolated foot of a %d mm fall', drop => {
  const first = { ...edge, neighborElevationMm: pool.elevationMm + drop }, second = { ...reverse, elevationMm: first.neighborElevationMm }
  const section = detailWaterfallSection(first)!, flipped = detailWaterfallSection(second)!
  expect(section.seed).toBe(flipped.seed)
  expect(section.normal).toEqual(p(-0, 1))
  const cuts = Math.ceil(1000 / 112), feet: PointMm[] = []
  for (let i = 0; i <= cuts; i++) {
    const u = i / cuts, site = p(1000 * u, 0), profile = naturalEdgeSection(edge.naturalFinish!, site, drop, true)
    const width = Math.min(profile.reach * .46, 550), rows = section.rowsAt(u)
    profile.rows.forEach((row, j) => {
      const at = p(site.x, width * row.reach / Math.max(1, profile.reach))
      expect(rows[j].fall).toBeCloseTo(row.fall, 12)
      expectPoint(rows[j].point, at)
      expectPoint(section.point(u, row.fall), at)
      expectPoint(flipped.point(u, row.fall), at)
    })
    feet.push(rows.at(-1)!.point)
  }
  for (let i = 0; i <= 128; i++) {
    const u = i / 128, index = Math.min(cuts - 1, Math.floor(u * cuts)), t = u * cuts - index
    const expected = p(u * 1000, feet[index].y + (feet[index + 1].y - feet[index].y) * t)
    expectPoint(section.toe(u), expected)
    expectPoint(flipped.toe(u), expected)
  }
})

it('clips exposed spans at the bridge and the original mesh stations on both sides', () => {
  const section = detailWaterfallSection(edge)!
  for (const [from, to, middle] of [[0, .37, [1 / 9, 2 / 9, 3 / 9]], [.62, 1, [6 / 9, 7 / 9, 8 / 9]]] as const) {
    for (const [a, b, expected] of [[from, to, [from, ...middle, to]], [to, from, [to, ...middle.toReversed(), from]]] as const) {
      const stations = section.spanCuts(section.lip(a), section.lip(b)).map(t => a + (b - a) * t)
      expect(stations).toHaveLength(expected.length)
      stations.forEach((u, i) => expect(u).toBeCloseTo(expected[i], 12))
    }
    for (const u of [from, to]) {
      for (const row of section.rowsAt(u)) expectPoint(row.point, section.point(u, row.fall))
    }
  }
})

it('meshes each exposed bridge span with the same UV, face and foot as the full map lip', () => {
  const paint = vi.spyOn(whitewater, 'drawWhitewaterFace').mockImplementation(() => {})
  const noop = () => {}, gradient = { addColorStop: noop }
  const canvas = (width: number, height: number) => ({ width, height, getContext: () => ({
    scale: noop, fillRect: noop, createLinearGradient: () => gradient,
  }) }) as unknown as HTMLCanvasElement
  try {
    const section = detailWaterfallSection(edge)!
    for (const carrier of [edge, reverse]) {
      const projection = { audience: 'gm', terrain: [pool, upper], edges: [carrier], rooms: [], materials: {}, paths: [], connections: [],
        bounds: { x: 0, y: -2000, width: 1000, height: 5000 },
        bridgeEntrances: [{ bridgeId: 'bridge', end: 'start', platform: { id: upper.id, contactMm: p(500, 0), shoulderCut: [],
          edgeOpening: [{ outerMm: [p(370, -100), p(620, -100), p(620, 100), p(370, 100)], holesMm: [] }] } }],
      } as unknown as Projection
      const mesh = new ObliqueMesh(), quads = vi.spyOn(mesh, 'quad')
      addWorldSurfaces({ mesh, projection, ground: projectGround(projection), zOffset: 0, blankGround: false, images: new Map(),
        earthenSteps: new Map(), texture: canvas(1, 1), temporaryCanvas: canvas })
      expect(paint.mock.lastCall?.[4]).toEqual({ seed: section.seed })
      const stations = new Set<number>()
      for (const [, vertices, uv] of quads.mock.calls) {
        const span = uv!.map(([u]) => u)
        expect(Math.max(...span) <= .370001 || Math.min(...span) >= .619999).toBe(true)
        vertices.forEach(([x, y, z], j) => {
          const [u, fall] = uv![j]
          expectPoint(p(x, y), section.point(u, fall))
          expect(z).toBeCloseTo(upper.elevationMm - section.dropMm * fall + 2, 8)
          stations.add(Math.round(u * 1e6))
        })
      }
      expect([...stations].sort((a, b) => a - b)).toEqual([0, 1 / 9, 2 / 9, 3 / 9, .37, .62, 6 / 9, 7 / 9, 8 / 9, 1].map(u => Math.round(u * 1e6)))
    }
  } finally { paint.mockRestore() }
})

it('reduces the physical face to the lip where its landing has no horizontal clearance', () => {
  const crossing: ProjectedConnection = { id: 'opening', kind: 'ramp', start: p(0, 0), end: p(1000, 0), widthMm: 200,
    fromElevationMm: pool.elevationMm, toElevationMm: upper.elevationMm, surfaceIds: [pool.id, upper.id], blocksMovement: false, style: null }
  const vertical = detailWaterfallSection(edge, [crossing])!
  expect(vertical.hasReach).toBe(false)
  for (const u of [0, .23, .5, .83, 1]) {
    expectPoint(vertical.lip(u), vertical.toe(u))
    expect(vertical.reachAt(u)).toBe(0)
  }
  const middle = detailWaterfallSection(edge, [0, 1000].map(x => ({ ...crossing, start: p(x, -200), end: p(x, 200) })))!
  expect([middle.reachAt(0), middle.reachAt(1)]).toEqual([0, 0])
  expect(middle.hasReach).toBe(true)
  expect(middle.reachAt(.5)).toBeGreaterThan(0)
})
