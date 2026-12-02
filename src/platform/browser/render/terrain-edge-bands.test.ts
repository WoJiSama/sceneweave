import { describe, expect, it } from 'vitest'
import { pointInPolygon } from '../../../shared/geometry/geometry.js'
import type { PointMm } from '../../../shared/model/scene.js'
import type { ProjectedSurface, ProjectedTerrainEdge } from '../../../shared/projection/types.js'
import { naturalEdgeStyle } from '../../../shared/visual/natural-edge-finish.js'
import { cliffBandWidth, exposedCanyonWalls, isCanyonRockContact, terrainBandCells, terrainEdgeRuns } from './terrain-edge-bands.js'

const p = (x: number, y: number) => ({ x, y })
const edges = (points: PointMm[]): ProjectedTerrainEdge[] => points.map((start, i) => ({
  id: 'edge-' + i, start, end: points[(i + 1) % points.length], sourceAreaId: 'top', neighborAreaId: null,
  elevationMm: 1000, neighborElevationMm: 0, kind: 'cliff', shoreline: false,
  style: { strokeWidthMm: 80, bandWidthMm: 200, color: '#253138' }, customFinish: true, surfaceStyle: null,
}))
const face = ({ top: [a, b], foot: [c, d] }: ReturnType<typeof terrainBandCells>[number]) => [a, b, d, c]

describe('continuous terrain edge bands', () => {
  it('uses both saved reliefs to keep the exposed part of a canyon contact', () => {
    const points = [p(0, 0), p(3000, 0), p(3000, 1000), p(0, 1000)]
    const [row] = edges(points)
    const edge = { ...row, elevationMm: 1000, neighborElevationMm: 0, neighborAreaId: 'bank', customFinish: undefined,
      naturalFinish: naturalEdgeStyle('weathered-ledge') }
    const bounds = { x: 0, y: 0, width: 3000, height: 1000 }
    const shape = (heights: number[]) => ({ bounds, grid: { version: 1 as const, rows: 2, columns: heights.length, offsetsMm: [...heights, ...heights] } })
    const source = shape([-970, -970, -970, -970, -970]), bank = shape([20, 20])
    const exposed = shape([20, 20, -210, 20, 20])
    const bankFace = shape([20, 20, 310, 20, 20])

    expect(exposedCanyonWalls(edge, source, bank)).toEqual([])
    const [inlet, outlet] = exposedCanyonWalls(edge, source, exposed)
    expect(inlet.end).toEqual(p(1500, 0))
    expect(outlet.start).toEqual(inlet.end)
    expect(inlet.start.x).toBeGreaterThan(750)
    expect(outlet.end.x).toBeLessThan(2250)
    expect(inlet.elevationMm - inlet.neighborElevationMm).toBeGreaterThan(50)
    expect(terrainEdgeRuns([inlet, outlet])[0].highAreaId).toBe('top')
    expect(terrainEdgeRuns(exposedCanyonWalls(edge, source, bankFace))[0].highAreaId).toBe('bank')

    const old = { id: 'bank', points, elevationMm: 0, priority: 0, style: null, relief: bank.grid } satisfies ProjectedSurface
    const canyon = { ...old, reliefFinish: 'canyon-strata-v1' as const }
    expect(isCanyonRockContact(edge, canyon, canyon)).toBe(true)
    expect(isCanyonRockContact(edge, canyon, old)).toBe(false)
    expect(isCanyonRockContact({ ...edge, shoreline: true }, canyon, canyon)).toBe(false)
    expect(isCanyonRockContact({ ...edge, customFinish: true }, canyon, canyon)).toBe(false)
    expect(isCanyonRockContact({ ...edge, naturalFinish: naturalEdgeStyle('waterfall') }, canyon, canyon)).toBe(false)
  })

  it('joins the closing corner and a canonical low-side carrier at the same high outline', () => {
    const points = [p(0, 0), p(1000, 0), p(1000, 1000), p(0, 1000)]
    const [a, b, c, d] = edges(points)
    const fromLow = { ...b, start: b.end, end: b.start, sourceAreaId: 'lower', neighborAreaId: 'top', elevationMm: 0, neighborElevationMm: 1000 }
    const [run] = terrainEdgeRuns([a, c, fromLow, d])
    expect(run).toMatchObject({ points, closed: true, highAreaId: 'top' })
    const cells = terrainBandCells(run, edge => cliffBandWidth(edge, null), 1)
    for (let i = 0; i < cells.length; i++) expect(cells[i].foot[1]).toEqual(cells[(i + 1) % cells.length].foot[0])
    expect(cells[0].foot).toEqual([p(-200, -200), p(1200, -200)])
  })

  it('bounds sharp corners and keeps coverage at short inside turns', () => {
    const points = [p(0, 0), p(1400, 0), p(1400, 1400), p(850, 1400), p(850, 600), p(820, 600), p(820, 1400), p(0, 1400)]
    const [run] = terrainEdgeRuns(edges(points))
    const cells = terrainBandCells(run, () => 200, 1)
    expect(cells.every(cell => cell.foot.every((foot, i) => Math.hypot(foot.x - cell.top[i].x, foot.y - cell.top[i].y) <= 320))).toBe(true)
    expect(cells.some(cell => pointInPolygon(p(835, 650), face(cell)))).toBe(true)
    const [pointed] = terrainEdgeRuns(edges([p(0, 0), p(2000, 100), p(0, 200)]))
    expect(terrainBandCells(pointed, () => 200, 1).flatMap(cell => cell.bevels).length).toBeGreaterThan(0)
  })

  it('joins a sculpted natural ridge across distinct sampled elevations', () => {
    const points = [p(0, 0), p(2200, 0), p(2200, 1800), p(0, 1800)]
    const naturalFinish = naturalEdgeStyle('weathered-ledge')
    const source = edges(points).map((edge, i) => ({ ...edge, elevationMm: edge.elevationMm + 120 * i, naturalFinish }))
    const runs = terrainEdgeRuns(source)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ points, closed: true })
    const cells = terrainBandCells(runs[0], () => 200, 1)
    cells.forEach((cell, i) => expect(cell.foot[1]).toEqual(cells[(i + 1) % cells.length].foot[0]))
  })

  it('shares rounded canyon feet through short return walls and across the level pool outlet', () => {
    const points = [p(1000, 0), p(0, 320), p(-30, 393), p(-150, 650)]
    const widths = [635, 620, 390]
    const bank = edges(points).slice(0, 3).map((edge, i) => ({ ...edge, neighborAreaId: i === 2 ? 'tail' : 'pool',
      wetFoot: true as const, naturalFinish: naturalEdgeStyle(i === 2 ? 'bare-stone' : 'weathered-ledge') }))
    const [run] = terrainEdgeRuns(bank)
    const cells = terrainBandCells(run, edge => widths[bank.findIndex(row => row.id === edge.id)], 1, true)
    expect(cells).toHaveLength(3)
    for (let i = 1; i < cells.length; i++) expect(cells[i - 1].foot[1]).toEqual(cells[i].foot[0])
    const start = cells[1].foot[0], end = cells[1].foot[1], dx = points[2].x - points[1].x, dy = points[2].y - points[1].y
    expect((end.x - start.x) * dx + (end.y - start.y) * dy).toBeGreaterThan(0)
    const planar = terrainBandCells(run, () => 635, 1)
    expect(planar[0].foot[1]).not.toEqual(planar[1].foot[0])
  })

  it('tapers the shared band into a lower end without creating a seam', () => {
    const source = edges([p(0, 0), p(1500, 0), p(3000, 0), p(3000, 1200), p(0, 1200)]).slice(0, 2)
      .map(edge => ({ ...edge, naturalFinish: naturalEdgeStyle('weathered-ledge') }))
    const [run] = terrainEdgeRuns(source)
    const [high, low] = terrainBandCells(run, (_, at) => 400 * (1 - at.x / 3000), 1)
    expect(high.foot).toEqual([p(0, -400), p(1500, -200)])
    expect(low.foot).toEqual([p(1500, -200), p(3000, 0)])
  })

  it('uses an edited width and leaves omitted boundary segments open', () => {
    const source = edges([p(0, 0), p(1400, 0), p(1600, 900), p(0, 1000)])
    source[0].style.bandWidthMm = 375
    const [run] = terrainEdgeRuns([source[0], source[2], source[3]])
    expect(run.closed).toBe(false)
    expect(run.edges.map(row => row.edge.id)).toEqual(['edge-2', 'edge-3', 'edge-0'])
    const strip = terrainBandCells(run, edge => cliffBandWidth(edge, null), 1)
    expect(strip.at(-1)?.foot[1]).toEqual(p(1400, -375))
    expect(cliffBandWidth({ ...source[0], customFinish: undefined }, null)).toBe(180)
  })
})
