import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterWorldForAudience, pointInPolygonMm, type EnclosureV2, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { localEnvironment, paintTileCells } from '@sceneweave/terrain'
import { drawEnclosures2D, drawSpatialGround } from './spatial-paint.js'
import { paintEnvironment, planEnvironment } from './environment-paint.js'

const rect = (x: number, y: number, w: number, h: number) =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]

function plan() {
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
  const floor = doc.floors[0]
  floor.boundsMm = { x: 0, y: 0, width: 12000, height: 10000 }
  doc.terrainAreas = []
  doc.environment.globalWaterLevelMm = 2000
  doc.environment.underwater = { shallowColor: '#08abcd' }
  return filterWorldForAudience(doc, 'gm')
}

function dome(id: string, x: number, sealMedium = true): EnclosureV2 {
  return { id, floorId: 'ground', visibility: 'public', frame: 'minimal', sealMedium,
    centerMm: { x, y: 5000 }, baseElevationMm: 0, rotationDeg: 0, shape: { kind: 'dome', radiusMm: 1500, heightMm: 3000 } }
}

/** Sample the actual path operations at a point. This catches inverted
 * even/odd clips at overlapping sealed interiors without a browser rasterizer. */
function sample(view: WorldViewV2, x: number, y: number, color = true) {
  let state = { clipped: false, tx: 0, ty: 0, angle: 0, dash: [] as number[] }
  const stack: typeof state[] = []
  const strokes: { color: string; dash: number[] }[] = []
  let paths: PointMm[][] = []
  const fills: string[] = []
  const inside = () => paths.filter(ring => pointInPolygonMm({ x, y }, ring)).length % 2 === 1
  const add = (u: number, v: number) => paths.at(-1)!.push({
    x: state.tx + Math.cos(state.angle) * u - Math.sin(state.angle) * v,
    y: state.ty + Math.sin(state.angle) * u + Math.cos(state.angle) * v,
  })
  const painter = {
    fillStyle: '', strokeStyle: '',
    save() { stack.push({ ...state }) }, restore() { state = stack.pop()! },
    translate(u: number, v: number) { state.tx += u; state.ty += v }, rotate(t: number) { state.angle = t },
    beginPath() { paths = [] }, closePath() {},
    rect(u: number, v: number, w: number, h: number) { paths.push([]); for (const p of rect(u, v, w, h)) add(p.x, p.y) },
    moveTo(u: number, v: number) { paths.push([]); add(u, v) }, lineTo: add,
    arc(u: number, v: number, r: number) {
      for (let i = 1; i <= 64; i++) add(u + r * Math.cos(i * Math.PI / 32), v + r * Math.sin(i * Math.PI / 32))
    },
    clip(rule: string) { expect(rule).toBe('evenodd'); state.clipped ||= !inside() },
    fill() { if (!state.clipped && inside()) fills.push(this.fillStyle) },
    fillRect() { if (!state.clipped) fills.push(this.fillStyle) },
    stroke() { strokes.push({ color: this.strokeStyle, dash: state.dash }) }, setLineDash(dash: number[]) { state.dash = dash },
  }
  const ctx = painter as unknown as CanvasRenderingContext2D
  drawSpatialGround(ctx, view, view.boundsMm, 10, color)
  drawEnclosures2D(ctx, view, 10, !color, new Set())
  expect(stack).toEqual([])
  return { strokes, wet: fills.includes('#08abcd') }
}

describe('plan sections and environmental exposure', () => {
  it('keeps intersecting sealed glass dry, water in decorative glass and a distinct printable outline', () => {
    const view = plan()
    view.enclosures = [dome('a', 3000), { ...dome('b', 4500), rotationDeg: 90,
      shape: { kind: 'vault', widthMm: 2400, lengthMm: 4200, heightMm: 2200 } }, dome('c', 9100, false)]
    expect(sample(view, 3700, 4950).wet).toBe(false)
    expect(sample(view, 5900, 5350).wet).toBe(false)
    expect(sample(view, 9200, 4950).wet).toBe(true)
    const print = sample(view, 9200, 4950, false)
    expect(print.wet).toBe(false)
    expect(print.strokes.filter(s => s.dash.length)).toEqual([{ color: '#232527', dash: [60, 30] }])
  })

  it('uses the real coastline at sea level even when the datum is dry', () => {
    const view = plan()
    view.environment.globalWaterLevelMm = 0
    view.floor.heightfield = { originMm: { x: 0, y: 0 }, cols: 13, rows: 11, cellSizeMm: 1000,
      rleMm: Array.from({ length: 11 }, () => [6, -1500, 7, 1500]).flat() }
    expect(sample(view, 4100, 2400).wet).toBe(true)
    expect(sample(view, 7800, 2400).wet).toBe(false)
  })

  it('shows water in a low tunnel and honours a seal at its floor even below the editing datum', () => {
    const view = plan()
    view.environment.globalWaterLevelMm = -2000
    view.excavations = [{ id: 'cut', floorId: view.floor.id, terrainFloorId: view.floor.id,
      polygonMm: rect(1500, 2200, 8300, 4700), bottomElevationMm: -5000, clearHeightMm: 2000, visibility: 'public' }]
    view.enclosures = [{ ...dome('seal', 3500), baseElevationMm: -5000 }]
    expect(sample(view, 3100, 4950).wet).toBe(false)
    expect(sample(view, 7100, 4950).wet).toBe(true)
    expect(sample(view, 10400, 4950).wet).toBe(false)
  })

  it('does not tint an island above the sea or show another layer’s editing references to players', () => {
    const view = plan()
    view.floor.terrainDomain = 'patches'
    view.floor.elevationMm = 18000
    const polygonMm = rect(3000, 2500, 5200, 5000)
    view.terrainAreas.push({ id: 'land', floorId: view.floor.id, polygonMm, priority: 0, kind: 'ground',
      material: 'ground-grass', groundSupport: { mode: 'floating', depthMm: 5000 }, visibility: 'public', elevationMm: 18000 })
    view.spatialReferences = [{ floorId: 'other', polygonMm }]
    const island = sample(view, 4500, 6100)
    expect(island.wet).toBe(false)
    expect(sample(view, 2500, 6100).wet).toBe(false)
    expect(island.strokes[0].dash).toEqual([50, 40])
    expect(sample({ ...view, audience: 'player' }, 4500, 6100).strokes).toEqual([])
  })

  it('keeps outdoor fog and wind out of a land greenhouse without erasing local light or editing its brush data', () => {
    const view = plan()
    delete view.environment.globalWaterLevelMm
    view.enclosures = [dome('house', 4000), dome('decorative', 8500, false)]
    const dry = planEnvironment(view, undefined)!
    expect(dry.shelter(4000, 5000)).toBe(1)
    expect(dry.shelter(8500, 5000)).toBe(0)
    view.floor.environmentPaint = [{ visibility: 'public', channel: 'fog', radiusMm: 3000, strength: 1,
      pointsMm: [{ x: 4000, y: 5000 }], erase: false, softness: 0 }]
    const local = planEnvironment(view, localEnvironment(view))!
    const before = local.pixels.slice()
    const side = paintTileCells + 2
    const tiles: Uint8ClampedArray[] = []
    const brush = { createImageData: () => ({ data: new Uint8ClampedArray(side * side * 4) }),
      putImageData: (img: ImageData) => tiles.push(img.data.slice()) }
    const ctx = { canvas: { ownerDocument: { createElement: () => ({ getContext: () => brush }) } }, drawImage() {} }
    const paint = () => paintEnvironment(ctx as unknown as CanvasRenderingContext2D, local, false, 100)
    paint()
    const k = [...local.tiles.values()].findIndex(t => t.col === 1 && t.row === 2)
    const p = (15 * side + 31) * 4
    expect(local.pixels[k * side * side * 4 + p]).toBeGreaterThan(0)
    expect(tiles[k][p + 3]).toBe(0)
    expect(tiles.some(tile => tile.some(value => value > 0))).toBe(true)
    expect(local.pixels).toEqual(before)
    local.pixels[k * side * side * 4 + p + 2] = 255
    tiles.length = 0
    paint()
    expect(tiles[k][p + 3]).toBeGreaterThan(0)
  })
})
