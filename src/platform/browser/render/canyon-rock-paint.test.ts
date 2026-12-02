import { expect, it } from 'vitest'
import type { PointMm } from '../../../shared/model/scene.js'
import { naturalEdgeStyle, type NaturalEdgeStyle } from '../../../shared/visual/natural-edge-finish.js'
import { paintCanyonWall } from './canyon-rock-paint.js'
import { canyonWallSection, canyonWetRockTone } from './canyon-wall-section.js'
import type { TerrainBandCell } from './terrain-edge-bands.js'

const top: TerrainBandCell['top'] = [{ x: 1250, y: 3600 }, { x: 9050, y: 4190 }]
const foot: TerrainBandCell['foot'] = top.map(({ x, y }) => ({ x: x - 100, y: y + 1200 })) as TerrainBandCell['foot']
const rise = 1800

function paintedWall(style: NaturalEdgeStyle, levelsAt?: (p: PointMm) => readonly [number, number],
  wetFoot?: true, upperSurface = false) {
  const cell: TerrainBandCell = { top, foot, bevels: [], edge: { id: 'canyon-wall-segment', sourceAreaId: 'high', neighborAreaId: 'lower',
    start: top[0], end: top[1], kind: 'cliff', elevationMm: 2500, neighborElevationMm: 2500 - rise, naturalFinish: style,
    shoreline: false, style: { color: '#594735', bandWidthMm: style.widthMm, strokeWidthMm: 20 }, surfaceStyle: null, wetFoot } }
  const fills: { points: PointMm[]; colors: string[] }[] = []
  let outline: PointMm[] = []
  const context = {
    fillStyle: '' as string | { addColorStop: (position: number, color: string) => void; colors: string[] },
    beginPath() { outline = [] },
    moveTo(x: number, y: number) { outline.push({ x, y }) },
    lineTo(x: number, y: number) { outline.push({ x, y }) },
    closePath() {},
    createLinearGradient() {
      const colors: string[] = []
      return { colors, addColorStop(_position: number, color: string) { colors.push(color) } }
    },
    fill() {
      const colors = typeof this.fillStyle === 'string' ? [this.fillStyle] : this.fillStyle.colors
      fills.push({ points: outline, colors })
    },
  }
  paintCanyonWall(context as unknown as CanvasRenderingContext2D, cell, undefined, upperSurface, undefined, undefined, levelsAt)
  return { fills, cliffElevations: [cell.edge.elevationMm, cell.edge.neighborElevationMm] }
}

it('uses local wall colors and allows bare rock at the same actual drop', () => {
  const style = { ...naturalEdgeStyle('weathered-ledge'), color: '#373131', accentColor: '#D2B18A', grass: 1 }
  const original = paintedWall(style), bare = paintedWall({ ...style, grass: 0 })
  const bareOutlines = new Set(bare.fills.map(fill => JSON.stringify(fill.points)))
  expect(bare.fills.length).toBeGreaterThan(0)
  expect(original.fills.length).toBeGreaterThan(bare.fills.length)
  const recolored = paintedWall({ ...style, color: '#313C40', accentColor: '#A0BBAF' })
  expect(recolored.fills.map(row => row.colors)).not.toEqual(original.fills.map(row => row.colors))
  expect(recolored.fills.map(row => row.points)).toEqual(original.fills.map(row => row.points))
  expect(original.fills.filter(fill => bareOutlines.has(JSON.stringify(fill.points)))).toEqual(bare.fills)
  expect(bare.cliffElevations).toEqual([2500, 700])
  const eroded = canyonWallSection(style, top[0], rise)
  const fresh = canyonWallSection({ ...style, weathering: 0 }, top[0], rise)
  expect(eroded.reach).toBeGreaterThan(fresh.reach)
  expect([eroded.rows.at(-1)!.fall * rise, fresh.rows.at(-1)!.fall * rise]).toEqual([rise, rise])
})

it('fills a continuous exposed bed across its full length and lets individual shelves pinch out', () => {
  const style = { ...naturalEdgeStyle('weathered-ledge'), grass: 0 }
  const { fills } = paintedWall(style)
  for (const { points, colors } of fills) {
    const width = Math.max(...points.map(p => p.x)) - Math.min(...points.map(p => p.x))
    expect(width).toBeGreaterThan((top[1].x - top[0].x) * .96)
    expect(colors.length).toBeGreaterThan(4)
  }
  const beds = Array.from({ length: 19 }, (_, y) => Array.from({ length: 29 }, (_, x) =>
    canyonWallSection(style, { x: x * style.grainMm, y: y * style.grainMm }, 3900, 5100))).flat()
  for (const level of [0, 2, 4]) {
    expect(Math.min(...beds.map(b => b.surfaces[level]))).toBe(0)
    expect(Math.max(...beds.map(b => b.surfaces[level]))).toBeGreaterThan(.6)
  }
})

it('exposes a bed at the same rock elevation as its crest rises and lets both visible shelves disappear on a low foot', () => {
  const style = naturalEdgeStyle('weathered-ledge'), high = 4900, ground = 1100
  const points = Array.from({ length: 37 }, (_, i) => ({ x: i * 590, y: i * 385 }))
  const floors = (p: PointMm, crest: number) => {
    const section = canyonWallSection(style, p, crest - ground, crest)
    return [2, 4].filter(i => section.surfaces[i] > .35).map(i => crest - (crest - ground) * section.rows[i].fall)
  }
  const repeated = points.flatMap(p => {
    const earlier = floors(p, high), later = floors(p, high + 150)
    return earlier.filter(height => later.some(other => Math.abs(other - height) < .01))
  })
  expect(repeated.length).toBeGreaterThan(7)
  for (const p of points) {
    const section = canyonWallSection(style, p, 24, high)
    expect(Math.max(section.surfaces[2], section.surfaces[4])).toBeLessThan(.02)
    expect(section.rows.at(-1)!.fall).toBe(1)
    for (const [i, row] of section.rows.entries()) if (i) {
      expect(row.fall).toBeGreaterThanOrEqual(section.rows[i - 1].fall)
      expect(row.reach).toBeGreaterThanOrEqual(section.rows[i - 1].reach)
    }
  }
})

it('tapers a painted rock foot to the measured bed', () => {
  const style = naturalEdgeStyle('weathered-ledge')
  const flat = paintedWall(style, p => [1000, 1000 - (p.x - top[0].x) * .24])
  expect(flat.fills[0].points.at(-1)).toEqual(top[0])
  const last = flat.fills[0].points.length / 2
  expect(Math.hypot(flat.fills[0].points[last].x - top[1].x, flat.fills[0].points[last].y - top[1].y)).toBeGreaterThan(250)
})

it('tapers a nearly level rock join to its actual height difference', () => {
  const style = naturalEdgeStyle('weathered-ledge')
  expect(canyonWallSection(style, top[0], 0).reach).toBe(0)
  expect(canyonWallSection(style, top[0], 4).reach).toBeLessThan(6)
  expect(canyonWallSection(style, top[0], 850).reach).toBeGreaterThan(300)
})

it('breaks the wet crest highlight in place while retaining the rock outline', () => {
  const style = { ...naturalEdgeStyle('weathered-ledge'), grass: 0 }
  const dry = paintedWall(style), wet = paintedWall(style, undefined, true)
  expect(wet.fills[0].points).toEqual(dry.fills[0].points)
  expect(wet.cliffElevations).toEqual(dry.cliffElevations)
  expect(wet.fills[0].colors).not.toEqual(dry.fills[0].colors)

  const noseWidth = (fill: typeof wet.fills[number]) => {
    const half = fill.points.length / 2
    return fill.points.slice(0, half).map((point, i) => {
      const other = fill.points[fill.points.length - 1 - i]
      return Math.hypot(point.x - other.x, point.y - other.y)
    })
  }
  const dryCrest = paintedWall(style, undefined, undefined, true).fills[1]
  const wetCrest = paintedWall(style, undefined, true, true).fills[1]
  expect(Math.min(...noseWidth(dryCrest))).toBeGreaterThan(0)
  expect(noseWidth(wetCrest).filter(width => width === 0).length).toBeGreaterThan(4)
  expect(Math.max(...noseWidth(wetCrest))).toBeGreaterThan(20)
})

it('uses the shared wet rock tone on exposed shelves and darkens the submerged end', () => {
  const style = naturalEdgeStyle('weathered-ledge')
  const sections = Array.from({ length: 56 }, (_, i) => {
    const p = { x: i * 255, y: 4190 }
    const section = canyonWallSection(style, p, 1800, 2500, true)
    const dry = canyonWallSection(style, p, 1800, 2500)
    expect(section.rows).toEqual(dry.rows)
    expect(canyonWetRockTone(dry.wetRock, 0, .75)).toBe(.75)
    return section.wetRock!
  })
  const cap = sections.map(rock => canyonWetRockTone(rock, 0, .75))
  const foot = sections.map(rock => canyonWetRockTone(rock, 5, .75))
  expect(Math.min(...cap)).toBeLessThan(.6)
  expect(Math.max(...cap)).toBeGreaterThan(.7)
  expect(Math.max(...foot)).toBeLessThan(Math.max(...cap))
  expect(sections.every(rock => rock.ledgeExposure[5] === 0)).toBe(true)
})
