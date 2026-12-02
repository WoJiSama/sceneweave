import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WATER_PRESETS, type WaterSurface } from '../../../shared/ocean/contracts.js'
import type { ProjectedConnection, ProjectedSurface, ProjectedTerrainEdge, Projection } from '../../../shared/projection/types.js'
import { naturalEdgeStyle } from '../../../shared/visual/natural-edge-finish.js'
import { drawCanyonRunoff, drawWhitewaterApproach, drawWhitewaterFace, drawWhitewaterSill, drawWhitewaterStream } from './mountain-stream-detail.js'
import { drawOceanWaves, drawWaterfallSills, levelWaterBodies } from './ocean-renderer.js'
import type { TerrainBandCell } from './terrain-edge-bands.js'
import { detailWaterfallSection } from './waterfall-section.js'

const p = (x: number, y: number) => ({ x, y })
const water: WaterSurface = { ...WATER_PRESETS.rough, flow: 'mountain-stream-v2', highlightColor: '#EDF4F1',
  waveDirectionDeg: 90, waveSpacingMm: 670 }
const stream: ProjectedSurface = { id: 'pool', elevationMm: 0, priority: 1, style: null, waterSurface: water,
  points: [p(0, 0), p(1500, 0), p(1500, 7000), p(0, 7000)] }
const lip: ProjectedTerrainEdge = { id: 'fall', sourceAreaId: 'reach', neighborAreaId: 'pool', elevationMm: 1200,
  neighborElevationMm: 0, kind: 'cliff', start: p(0, 0), end: p(1500, 0), shoreline: false,
  style: { strokeWidthMm: 20, bandWidthMm: 650, color: '#8DABAF' }, surfaceStyle: null }
const face: TerrainBandCell = { edge: lip, top: [lip.start, lip.end], foot: [p(0, 650), p(1500, 650)], bevels: [] }
const upstream: ProjectedSurface = { ...stream, id: 'reach', elevationMm: 1200,
  points: [p(0, -3000), p(1500, -3000), lip.end, lip.start] }
const sharedFall: ProjectedTerrainEdge = { ...lip, sourceAreaId: stream.id, neighborAreaId: upstream.id,
  elevationMm: stream.elevationMm, neighborElevationMm: upstream.elevationMm,
  naturalFinish: { ...naturalEdgeStyle('waterfall'), widthMm: 1190, weathering: .9 } }

class ClipPath {
  rings = 0
  moveTo() {}
  lineTo() {}
  closePath() { this.rings++ }
  rect() { this.rings++ }
  addPath(path: ClipPath) { this.rings += path.rings }
}

beforeEach(() => vi.stubGlobal('Path2D', ClipPath))
afterEach(() => vi.unstubAllGlobals())

function paintMarks(draw: (context: CanvasRenderingContext2D) => void) {
  const marks: { color: string; opacity: number; points: ReturnType<typeof p>[] }[] = [], noop = () => undefined
  let points: ReturnType<typeof p>[] = []
  const context = {
    fillStyle: '', strokeStyle: '', globalAlpha: 1, closePath: noop,
    beginPath() { points = [] },
    moveTo(x: number, y: number) { points.push(p(x, y)) },
    lineTo(x: number, y: number) { points.push(p(x, y)) },
    quadraticCurveTo(x: number, y: number, endX: number, endY: number) { points.push(p(x, y), p(endX, endY)) },
    save: noop, restore: noop, clip: noop, transform: noop, fillRect: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1 }),
    createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), ellipse: noop,
    fill() { marks.push({ color: this.fillStyle, opacity: this.globalAlpha, points }) },
    stroke() { marks.push({ color: this.strokeStyle, opacity: this.globalAlpha, points }) },
  }
  draw(context as unknown as CanvasRenderingContext2D)
  return marks
}
const paintColors = (draw: Parameters<typeof paintMarks>[0]) => paintMarks(draw).map(mark => mark.color)

function waterProjection(terrain: ProjectedSurface[], extras?: Partial<Projection>) {
  return { terrain, rooms: [], edges: [], connections: [], bounds: { x: -2000, y: -4000, width: 14000, height: 15000 },
    ...extras } as Projection
}

function paintFallImpact(receiver: ProjectedSurface, projection: Projection, edge: ProjectedTerrainEdge) {
  const streamMarks = paintMarks(ctx => drawOceanWaves(ctx, receiver, projection))
  return paintMarks(ctx => drawOceanWaves(ctx, receiver, projection, [edge])).slice(streamMarks.length)
}

it('uses the authored water highlight for stream streaks, the drop and its impact foam', () => {
  const red = { ...water, highlightColor: '#ff0000' }
  const projection = { terrain: [stream] } as Projection
  const passes = [
    (ctx: CanvasRenderingContext2D, settings: WaterSurface) => drawWhitewaterStream(ctx, stream, settings, projection),
    (ctx: CanvasRenderingContext2D, settings: WaterSurface) => drawWhitewaterApproach(ctx, settings, [lip], projection),
    (ctx: CanvasRenderingContext2D, settings: WaterSurface) => drawWhitewaterFace(ctx, face, settings),
    (ctx: CanvasRenderingContext2D, settings: WaterSurface) => {
      const receiver = { ...stream, waterSurface: settings }
      drawOceanWaves(ctx, receiver, waterProjection([receiver]), [lip])
    },
  ]
  for (const paint of passes) {
    const ordinary = paintColors(ctx => paint(ctx, water)), edited = paintColors(ctx => paint(ctx, red))
    expect(new Set(ordinary).size).toBeGreaterThan(2)
    expect(edited).toHaveLength(ordinary.length)
    expect(edited.filter(color => color !== '#263D50').every(color => /^#[a-f\d]{2}0000$/i.test(color))).toBe(true)
    expect(edited).not.toEqual(ordinary)
  }
  expect(paintColors(ctx => drawWhitewaterFace(ctx, face, water))).toEqual(paintColors(ctx => drawWhitewaterFace(ctx, face)))
})

it.each([[1200, 1190, 1700], [270, 520, 645]])('preserves the immediate foam of a %d mm fall with no upper water surface', (drop, widthMm, reach) => {
  const bearing = 37 * Math.PI / 180, dx = Math.cos(bearing), dy = Math.sin(bearing)
  const edge = { ...lip, start: p(3200, 5450), end: p(3200 + 1500 * dx, 5450 + 1500 * dy), elevationMm: drop,
    naturalFinish: { ...naturalEdgeStyle('waterfall'), widthMm } }
  const settings = { ...water, waveDirectionDeg: 127 }
  const normalDistance = ({ x, y }: ReturnType<typeof p>) => (y - edge.start.y) * dx - (x - edge.start.x) * dy
  const at = (u: number, distance: number) => p(edge.start.x + dx * u - dy * distance, edge.start.y + dy * u + dx * distance)
  const receiver = { ...stream, waterSurface: settings, points: [edge.start, edge.end, at(1500, 3800), at(0, 3800)] }
  const marks = paintFallImpact(receiver, waterProjection([receiver]), edge).filter(mark => mark.color !== '#263D50')
  const distances = marks.flatMap(mark => mark.points.map(normalDistance))
  expect(Math.max(...marks.map(mark => mark.opacity))).toBeGreaterThan(.25)
  expect(Math.min(...distances)).toBeGreaterThan(0)
  expect(Math.max(...distances)).toBeLessThan(reach)
})

it('starts both impact channels at the physical fall section regardless of the projected carrier', () => {
  const scene = waterProjection([upstream, stream], { edges: [sharedFall] })
  const marks = paintFallImpact(stream, scene, sharedFall)
  const tongues = marks.filter(mark => mark.color === '#9EC8CB' && mark.points.length === 26)
  expect(tongues).toHaveLength(2)
  const section = detailWaterfallSection(sharedFall, scene.connections)!
  const toeHeights = section.spanCuts(section.lip(0), section.lip(1)).map(u => section.toe(u).y)
  for (const { points } of tongues) {
    const contact = points[0].y + 29
    expect(contact).toBeGreaterThanOrEqual(Math.min(...toeHeights))
    expect(contact).toBeLessThanOrEqual(Math.max(...toeHeights))
    expect(Math.max(...points.map(point => point.y))).toBeGreaterThan(contact + 500)
  }
  const opposite = { ...sharedFall, sourceAreaId: upstream.id, neighborAreaId: stream.id, start: sharedFall.end,
    end: sharedFall.start, elevationMm: upstream.elevationMm, neighborElevationMm: stream.elevationMm }
  expect(paintFallImpact(stream, { ...scene, edges: [opposite] }, opposite)).toEqual(marks)

  const legacy = paintFallImpact(stream, waterProjection([stream]), sharedFall)
  expect(legacy.some(mark => mark.color === '#AECDCD')).toBe(true)
  expect(legacy.some(mark => mark.color === '#9EC8CB')).toBe(false)
  const dryUpstream = { ...upstream, waterSurface: undefined }
  expect(paintFallImpact(stream, waterProjection([dryUpstream, stream]), sharedFall)).toEqual(legacy)
  const alteredLower = { ...stream, elevationMm: -80 }
  expect(paintFallImpact(alteredLower, waterProjection([upstream, alteredLower]), sharedFall)).toEqual(legacy)
})

it('probes from a vertical foot just inside its actual wet bank and stops at covers', () => {
  const opening: ProjectedConnection = { id: 'face-clearance', kind: 'ramp', start: p(0, -200), end: p(1500, -200),
    widthMm: 600, fromElevationMm: 1200, toElevationMm: 0, blocksMovement: false, style: null,
    surfaceIds: [upstream.id, stream.id] }
  const section = detailWaterfallSection(sharedFall, [opening])!
  expect(section.reachAt(.5)).toBe(0)
  const impact = (receiver: ProjectedSurface, covers: ProjectedSurface[] = [], rooms: ProjectedSurface[] = []) =>
    paintFallImpact(receiver, waterProjection([upstream, receiver, ...covers], { connections: [opening], rooms }), sharedFall)
  const marks = impact(stream)
  const tongues = marks.filter(mark => mark.color === '#9EC8CB' && mark.points.length === 26)
  expect(tongues.map(mark => mark.points[0].y)).toEqual([-29, -29])
  expect(marks.some(mark => mark.points.some(point => point.y > 400))).toBe(true)

  const deck: ProjectedSurface = { ...stream, id: 'deck', waterSurface: undefined, bridgeSupport: true,
    points: [p(-20, -20), p(1520, -20), p(1520, 30), p(-20, 30)] }
  expect(impact(stream, [deck])).toEqual([])
  expect(impact(stream, [], [{ ...deck, bridgeSupport: undefined }])).toEqual([])
  const aperture = { ...stream, regionsMm: [{ outerMm: stream.points.map(({ x, y }) => p(x, y ? y : 2)), holesMm: [] }] }
  expect(impact(aperture)).toEqual([])

  const barrier = { ...deck, points: [p(-20, 140), p(1520, 140), p(1520, 145), p(-20, 145)] }
  const stopped = impact(stream, [barrier])
  expect(stopped.length).toBeGreaterThan(0)
  expect(Math.max(...stopped.flatMap(mark => mark.points.map(point => point.y)))).toBeLessThan(140)
})

it('omits the impact of a sloped fall when a visible cut removes its landing', () => {
  const hole = [p(2, 2), p(1498, 2), p(1498, 700), p(2, 700)]
  const receiver = { ...stream, regionsMm: [{ outerMm: stream.points, holesMm: [hole] }] }
  const scene = waterProjection([upstream, receiver])
  expect(paintFallImpact(receiver, scene, sharedFall)).toEqual([])
})

it.each([[1220, 1190, 430, 650], [270, 520, 110, 225]])('joins the two channels across a %d mm fall lip within the upper face', (drop, widthMm, minReach, maxReach) => {
  const edge = { ...lip, start: p(12488, 9992), end: p(11243, 10611), elevationMm: drop,
    naturalFinish: { ...naturalEdgeStyle('waterfall'), widthMm } }
  const dx = edge.end.x - edge.start.x, dy = edge.end.y - edge.start.y, length = Math.hypot(dx, dy)
  const normalDistance = ({ x, y }: ReturnType<typeof p>) => ((x - edge.start.x) * dy - (y - edge.start.y) * dx) / length
  const upper = { ...water, color: '#476C88', highlightColor: '#FF0000' }, lower = { ...water, color: '#425F72' }
  const marks = paintMarks(ctx => drawWhitewaterSill(ctx, edge, upper, lower)).slice(1)
  expect(marks.every(mark => /^#[a-f\d]{2}0000$/i.test(mark.color))).toBe(true)
  const crossingChannels = marks.filter(mark => mark.points.length === 26).map(mark => mark.points.map(normalDistance))
  expect(crossingChannels).toHaveLength(2)
  for (const channel of crossingChannels) {
    expect(Math.min(...channel)).toBeLessThan(-60)
    expect(Math.max(...channel)).toBeGreaterThan(minReach)
    expect(Math.max(...channel)).toBeLessThan(maxReach)
  }
  expect(Math.max(...marks.flatMap(mark => mark.points.map(normalDistance)))).toBeLessThan(maxReach)
})

it('paints gentler ordinary ripples in a wider downstream pool', () => {
  const wide = { ...stream, points: [p(0, 0), p(3600, 0), p(3600, 7000), p(0, 7000)] }
  function highlighted(area: ProjectedSurface) {
    return paintMarks(ctx => drawWhitewaterStream(ctx, area, water, { terrain: [area] } as Projection))
      .filter(mark => mark.color !== '#263D50').map(mark => mark.opacity)
  }
  const shoal = highlighted(stream), pond = highlighted(wide)
  expect(pond.length).toBeGreaterThan(0)
  expect(Math.max(...pond)).toBeLessThan(Math.max(...shoal))
  expect(pond.filter(opacity => opacity > .20).length).toBeLessThan(shoal.filter(opacity => opacity > .20).length)
})

it('deepens the visible pool below an exposed rock sill and shoals before the level outlet', () => {
  const edge = { ...lip, naturalFinish: { ...naturalEdgeStyle('waterfall'), color: '#25323B', weathering: .9 } }
  const pool = { ...stream, points: [p(0, 0), p(1500, 0), p(2900, 1500), p(2400, 2750), p(610, 3300), p(300, 3300), p(-1250, 2100)] }
  const gradient = vi.fn(), frames: number[][] = []
  const depth = (area: ProjectedSurface, falls: ProjectedTerrainEdge[]) => paintMarks(ctx => {
    Object.assign(ctx, { transform: (...matrix: number[]) => frames.push(matrix), fillRect: () => {},
      createRadialGradient: () => ({ addColorStop: gradient }) })
    drawWhitewaterStream(ctx, area, water, { terrain: [area], edges: falls } as Projection)
  })
  depth(pool, [edge])
  expect(frames).toHaveLength(1)
  const [, radius, , , , center] = frames[0]
  expect(center).toBeGreaterThan(850)
  expect(center + radius).toBeLessThan(3300)
  expect(gradient.mock.calls.at(-1)).toEqual([1, '#25323B00'])
  depth(pool, [])
  depth(pool, [{ ...edge, naturalFinish: naturalEdgeStyle('waterfall') }])
  depth({ ...pool, id: 'upstream' }, [edge])
  expect(frames).toHaveLength(1)
})

it('bends the post-fall current around both banks and continues through the shared outlet', () => {
  const pool: ProjectedSurface = { ...stream, points: [
    p(0, 0), p(1500, 0), p(2050, 1500), p(1850, 2250), p(1100, 2820), p(900, 3800),
    p(400, 3800), p(-230, 2850), p(310, 1950), p(530, 1540),
  ] }
  const outlet: ProjectedSurface = { ...stream, id: 'outlet', points: [
    p(400, 3800), p(900, 3800), p(990, 4750), p(1350, 5750), p(300, 5750), p(270, 4770),
  ] }
  const rise = { ...stream, id: 'reach', elevationMm: 1200, points: [p(0, -1700), p(1500, -1700), lip.end, lip.start] }
  const ledge: ProjectedSurface = { ...stream, id: 'ledge', elevationMm: 550, waterSurface: undefined, reliefFinish: 'canyon-strata-v1',
    points: [p(-650, 800), p(0, 750), p(530, 1540), p(310, 1950), p(-650, 2430)] }
  const stone: ProjectedSurface = { ...ledge, id: 'stone', priority: 2, elevationMm: 110,
    points: [p(800, 1790), p(1320, 1790), p(1320, 2170), p(800, 2170)] }
  const edge = { ...sharedFall, naturalFinish: { ...sharedFall.naturalFinish!, color: '#25323B' } }
  const stage = waterProjection([rise, pool, outlet, ledge, stone], { edges: [edge] })
  const paint = (area: ProjectedSurface, projection: Projection = stage, waterStyle = area.waterSurface!) =>
    paintMarks(ctx => drawCanyonRunoff(ctx, area, waterStyle, projection))
  const marks = paint(pool), tailMarks = paint(outlet)
  const strokes = [...marks, ...tailMarks].filter(mark => mark.color !== '#719EAE').flatMap(mark => mark.points)
  expect(marks.some(mark => mark.opacity > .40)).toBe(true)
  expect(strokes.every(point => point.y > 350)).toBe(true)
  expect(strokes.some(point => point.y > 1850 && point.y < 2090 && point.x < 800)).toBe(true)
  expect(strokes.some(point => point.y > 1850 && point.y < 2090 && point.x > 1320)).toBe(true)
  expect(marks.some(mark => mark.points.some(point => point.y >= 3800))).toBe(true)
  expect(tailMarks.some(mark => mark.points.some(point => point.y > 4150))).toBe(true)
  expect(paint(pool, { ...stage, terrain: [pool, outlet, ledge, stone] })).toEqual([])
  expect(paint(pool, { ...stage, terrain: [rise, pool, ledge, stone] })).toEqual([])
  expect(paint(pool, { ...stage, terrain: [rise, pool, outlet, { ...ledge, reliefFinish: undefined }] })).toEqual([])
  expect(paint(pool, { ...stage, edges: [{ ...edge, neighborElevationMm: 270 }] })).toEqual([])
  expect(paint(pool, stage, { ...water, flow: 'mountain-stream' })).toEqual([])
  expect(paint(rise)).toEqual([])
  const coveredFoot = { ...stone, points: [p(-20, 200), p(1580, 200), p(1580, 900), p(-20, 900)] }
  expect(paint(pool, { ...stage, terrain: [rise, pool, outlet, ledge, stone, coveredFoot] })).toEqual([])
  const adjacent = paint(pool, { ...stage, terrain: [rise, pool, outlet, ledge] })
  expect(adjacent).not.toEqual(marks)
})

const tail = { ...stream, id: 'tail', points: stream.points.map(p => ({ ...p, y: p.y + 7000 })) }

it('paints consecutive compatible reaches as one body with no interior raster edge', () => {
  const base = (terrain: ProjectedSurface[], filtered: string[] = []) => levelWaterBodies({
    terrain, visual: { filters: [{ sourceEntityIds: filtered }] },
  } as unknown as Projection)
  const bodies = base([stream, tail])
  expect(bodies.get('pool')?.points).toEqual([p(0, 0), p(1500, 0), p(1500, 14000), p(0, 14000)])
  expect(bodies.get('tail')).toBeNull()
  expect(base([stream, { ...tail, elevationMm: 70 }]).size).toBe(0)
  expect(base([stream, { ...tail, priority: 2 }]).size).toBe(0)
  expect(base([stream, { ...tail, waterSurface: { ...water, color: '#775533' } }]).size).toBe(0)
  expect(base([stream, { ...tail, waterSurface: { ...water, clarity: .1 } }]).size).toBe(0)
  expect(base([stream, { ...tail, regionsMm: [{ outerMm: tail.points, holesMm: [] }] }]).size).toBe(0)
  expect(base([stream, tail], ['tail']).size).toBe(0)
  expect(base([stream, { ...tail, id: 'dry', waterSurface: undefined }, tail]).size).toBe(0)
  expect(base([stream, { ...tail, points: tail.points.map(p => ({ ...p, x: p.x + 10 })) }]).size).toBe(0)
})

it('submits inverse masks only for overlapping simple covers on detailed water and preserves existing cut masks', () => {
  class ClipPath {
    moveTo() {}
    lineTo() {}
    closePath() {}
    rect() {}
    addPath() {}
  }
  vi.stubGlobal('Path2D', ClipPath)
  try {
    const clips = (cover: ProjectedSurface, { room = false, area = stream }: { room?: boolean; area?: ProjectedSurface } = {}) => {
      const clip = vi.fn()
      const projection = { terrain: room ? [area] : [area, cover], edges: [], rooms: room ? [cover] : [],
        bounds: { x: 0, y: 0, width: 1500, height: 14000 } } as unknown as Projection
      paintMarks(ctx => {
        Object.assign(ctx, { clip })
        drawOceanWaves(ctx, area, projection)
      })
      return clip.mock.calls.length
    }
    const land = { ...tail, waterSurface: undefined }
    const dryTriangle = { ...land, points: [p(1200, 7500), p(1750, 6900), p(2000, 7500)] }
    expect(clips(tail)).toBe(1)
    expect(clips({ ...tail, elevationMm: 780 })).toBe(1)
    expect(clips(land)).toBe(1)
    expect(clips({ ...land, points: [p(1500, 7000), p(1950, 7100), p(1950, 7500)] })).toBe(1)
    expect(clips(dryTriangle)).toBe(1)
    expect(clips(dryTriangle, { room: true })).toBe(1)
    expect(clips({ ...land, points: [p(1000, 6600), p(1650, 6700), p(1700, 7400)] })).toBe(2)
    expect(clips({ ...tail, points: stream.points })).toBe(2)
    expect(clips({ ...tail, regionsMm: [{ outerMm: tail.points, holesMm: [] }] })).toBe(2)
    expect(clips({ ...land, points: stream.points })).toBe(2)
    expect(clips({ ...land, points: stream.points }, { room: true })).toBe(2)
    const hole = [p(400, 2000), p(900, 2000), p(900, 3300), p(400, 3300)]
    expect(clips({ ...dryTriangle, regionsMm: [{ outerMm: stream.points, holesMm: [hole] }] })).toBe(2)
    expect(clips(land, { area: { ...stream, regionsMm: [{ outerMm: stream.points, holesMm: [hole] }] } })).toBe(2)
    expect(clips(land, { area: { ...stream, waterSurface: { ...water, flow: 'mountain-stream' } } })).toBe(2)
  } finally { vi.unstubAllGlobals() }
})

it('paints the sill within both visible water surfaces and omits it when one side is removed', () => {
  class ClipPath {
    rings = 0
    moveTo() {}
    lineTo() {}
    closePath() { this.rings++ }
    rect() { this.rings++ }
    addPath(path: ClipPath) { this.rings += path.rings }
  }
  vi.stubGlobal('Path2D', ClipPath)
  try {
    const upper = { ...stream, id: 'reach', elevationMm: 1200, points: [p(0, -3000), p(1500, -3000), lip.end, lip.start] }
    const edge = { ...lip, naturalFinish: naturalEdgeStyle('waterfall') }
    const source = { terrain: [stream, upper], edges: [edge], rooms: [], bounds: { x: 0, y: -3000, width: 1500, height: 10000 } } as unknown as Projection
    const clip = vi.fn(), fill = vi.fn(), noop = () => undefined
    const ctx = { save: noop, restore: noop, clip, fill, beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop,
      quadraticCurveTo: noop, stroke: noop, getTransform: () => ({ a: 1, b: 0, c: 0, d: 1 }),
      createLinearGradient: () => ({ addColorStop: noop }) } as unknown as CanvasRenderingContext2D
    drawWaterfallSills(ctx, source)
    expect(clip.mock.calls).toEqual([[expect.objectContaining({ rings: 2 }), 'evenodd']])
    expect(fill).toHaveBeenCalled()
    clip.mockClear()
    fill.mockClear()
    for (const area of [stream, upper]) {
      drawWaterfallSills(ctx, { ...source, terrain: [area] })
      expect(clip).not.toHaveBeenCalled()
      expect(fill).not.toHaveBeenCalled()
    }
  } finally { vi.unstubAllGlobals() }
})
