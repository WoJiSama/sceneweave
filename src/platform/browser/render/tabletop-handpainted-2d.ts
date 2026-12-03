import polygonClipping from 'polygon-clipping'
import type { BoundsMm, MaterialRef, PointMm, Prop } from '../../../shared/model/scene.js'
import type { ProjectedPath, ProjectedSurface, Projection } from '../../../shared/projection/types.js'
import type { WallGeometry } from '../../../shared/geometry/wall-paint-geometry.js'
import { distanceToSegment } from '../../../shared/geometry/geometry.js'
import { propPaintPolygon } from '../../../shared/appearance/presentation.js'
import { planProjectedShorelines } from '../../../shared/projection/shorelines.js'
import { checkCancelled } from '../../../shared/ports/resources.js'
import { isTrailMaterial } from '../../../shared/geometry/trail-appearance.js'
import { setCanvasBlur } from './canvas-filter.js'
import { drawDirectionalSpriteShadow, drawVisualAtmosphere } from './visual-renderer'
import { variableOffsetPolyline } from './visual-geometry'
import { pointsBounds } from './geometry'

export const TABLETOP_PAINT_PADDING_MM = 1600
export type TabletopMaterials = Readonly<Record<string, Pick<MaterialRef, 'name' | 'tags'>>>

const southeast = Math.SQRT1_2
const mix = (a: PointMm, b: PointMm, t: number): PointMm => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
const ringArea = (points: PointMm[]) => points.reduce((area, p, i) => {
  const next = points[(i + 1) % points.length]
  return area + p.x * next.y - p.y * next.x
}, 0)

function trace(points: PointMm[], closed = true, path = new Path2D()): Path2D {
  points.forEach(({ x, y }, i) => i ? path.lineTo(x, y) : path.moveTo(x, y))
  if (closed && points.length) path.closePath()
  return path
}

function surfaceOutline(surface: ProjectedSurface): Path2D {
  const path = new Path2D()
  for (const { outerMm, holesMm } of surface.regionsMm ?? [{ outerMm: surface.points, holesMm: [] }]) {
    for (const ring of [outerMm, ...holesMm]) trace(ring, true, path)
  }
  return path
}

function blurredFill(ctx: CanvasRenderingContext2D, path: Path2D, color: string, blurPx: number, offsetMm = 0): void {
  ctx.save()
  ctx.translate(offsetMm * southeast, offsetMm * southeast)
  ctx.fillStyle = color
  setCanvasBlur(ctx, blurPx, color)
  ctx.fill(path)
  ctx.restore()
}

function tabletopWater(area: ProjectedSurface, materials?: TabletopMaterials): boolean {
  if (area.waterSurface) return true
  const id = area.style?.base.materialRef.id ?? '', definition = materials?.[id]
  const taggedWater = definition?.tags.some(tag => /^(water|river|creek|lake|ocean|河水|溪水|海水|水面|浅水)$/i.test(tag))
  return !!taggedWater || /(?:^|[.\s_-])(?:water|ocean)(?:$|[.\s_-])|(?:^|[.\s_-])(?:river|creek|lake)$/i.test(id)
}

function paintBank(ctx: CanvasRenderingContext2D, points: PointMm[], closed: boolean, inward: number, width: number, scale: number, castShadow: boolean): void {
  const bank = trace(points, closed)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = 'rgba(116, 199, 212, .56)'
  ctx.lineWidth = width * 1.8
  setCanvasBlur(ctx, width * .30 * scale, ctx.strokeStyle)
  ctx.stroke(bank)

  if (castShadow) {
    ctx.save()
    ctx.translate(135 * southeast, 135 * southeast)
    ctx.strokeStyle = 'rgba(35, 55, 61, .35)'
    ctx.lineWidth = 220
    setCanvasBlur(ctx, 68 * scale, ctx.strokeStyle)
    ctx.stroke(bank)
    ctx.restore()
  }
  setCanvasBlur(ctx, 0)
  ctx.strokeStyle = 'rgba(49, 76, 66, .83)'
  ctx.lineWidth = Math.max(68, width * .14)
  ctx.stroke(bank)

  for (const [inset, opacity, pitch] of [[.20, .69, 1], [.52, .32, 1.3]]) {
    const offsets = points.map(({ x, y }) => inward * width * inset * (1 + .22 * Math.sin(x / 760 + y / 530)))
    const unit = Math.min(220, width * .31) * pitch
    ctx.strokeStyle = '#EEF9FA'
    ctx.globalAlpha = opacity
    ctx.lineWidth = Math.max(20, width * .052 / pitch)
    ctx.setLineDash([1.8 * unit, .9 * unit, .55 * unit, 1.7 * unit, 2.9 * unit, 1.35 * unit])
    ctx.lineDashOffset = 1.1 * unit * pitch
    ctx.stroke(trace(variableOffsetPolyline(points, offsets, closed, 1.5), closed))
  }
}

type ClipWater = (ctx: CanvasRenderingContext2D, id: string, bounds: BoundsMm) => boolean

export function drawTabletopBanks(ctx: CanvasRenderingContext2D, projection: Projection, frameBounds: BoundsMm, scale: number,
  spatial: boolean, clipWater: ClipWater, materials?: TabletopMaterials, signal?: AbortSignal): void {
  const water = projection.terrain.filter(area => tabletopWater(area, materials))
  const waterIds = new Set(water.map(area => area.id))
  const shorelines = planProjectedShorelines(projection).filter(shore => shore.wetAreaId !== null && waterIds.has(shore.wetAreaId) && !waterIds.has(shore.dryAreaId ?? ''))
  const painted = new Set<string>()
  const paint = (id: string, points: PointMm[], closed: boolean, inward: number, width: number) => {
    if (points.length < 2) return
    checkCancelled(signal)
    const { x, y, width: w, height: h } = pointsBounds(points), pad = width * 2
    ctx.save()
    if (clipWater(ctx, id, { x: x - pad, y: y - pad, width: w + 2 * pad, height: h + 2 * pad })) {
      paintBank(ctx, points, closed, inward, width, scale, !spatial)
    }
    ctx.restore()
  }
  for (const { wetAreaId, points, closed, waterInward, style } of shorelines) {
    painted.add(wetAreaId!)
    paint(wetAreaId!, points, closed, waterInward ? 1 : -1, Math.max(280, Math.min(1100, style.bandWidthMm)))
  }
  const onFrameEdge = (a: PointMm, b: PointMm) =>
    (a.x === b.x && (a.x === frameBounds.x || a.x === frameBounds.x + frameBounds.width)) ||
    (a.y === b.y && (a.y === frameBounds.y || a.y === frameBounds.y + frameBounds.height))
  for (const area of water) {
    if (painted.has(area.id)) continue
    for (const { outerMm, holesMm } of area.regionsMm ?? [{ outerMm: area.points, holesMm: [] }]) {
      for (const ring of [outerMm, ...holesMm]) {
        const inward = (ringArea(ring) > 0 ? 1 : -1) * (ring === outerMm ? 1 : -1)
        const cut = ring.findIndex((a, i) => onFrameEdge(a, ring[(i + 1) % ring.length]))
        if (cut < 0) { paint(area.id, ring, true, inward, 560); continue }
        let run: PointMm[] = []
        for (let i = 1; i <= ring.length; i++) {
          const a = ring[(cut + i) % ring.length], b = ring[(cut + i + 1) % ring.length]
          run.push(a)
          if (onFrameEdge(a, b)) { paint(area.id, run, false, inward, 560); run = [] }
        }
      }
    }
  }
  if (spatial || !water.length) return
  for (const { bridge } of projection.paths) {
    if (bridge?.finish !== 'timber') continue
    checkCancelled(signal)
    const outline = trace(bridge.outline), b = pointsBounds(bridge.outline), pad = 600
    for (const area of water) {
      ctx.save()
      if (clipWater(ctx, area.id, { x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad })) {
        blurredFill(ctx, outline, 'rgba(31, 45, 54, .36)', 96 * scale, 380)
        blurredFill(ctx, outline, 'rgba(31, 45, 54, .28)', 34 * scale, 265)
      }
      ctx.restore()
    }
  }
}

function seedFor(id: string): number {
  let seed = 2166136261
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619)
  return seed
}

function noise(seed: number): number {
  seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d)
  seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b)
  return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296
}

export function drawTabletopTrailFringe(ctx: CanvasRenderingContext2D, projection: Projection, path: ProjectedPath,
  segments: [PointMm, PointMm][], caps: [PointMm, PointMm][], materials?: TabletopMaterials): void {
  if (path.bridge) return
  const id = path.style?.base.materialRef.id, material = id ? projection.materials[id] : undefined
  const definition = id ? materials?.[id] : undefined
  const words = [id, definition?.name, ...definition?.tags ?? []].join(' ')
  const brush = material && projection.materialBrushes?.[material.textureAssetId]
  const earthen = /\b(?:dirt|gravel|soil|loam|earth|trail|sand)\b|腐土|泥土|圆砾|砂土|碎砾/i.test(words)
  if (!earthen && !isTrailMaterial(id) && brush !== 'earth' && material?.bankMaterial !== 'scree'
    && path.stairs?.config.material !== 'earth' && (material || !path.groundBlendMm)) return

  const margins = segments.filter(([a, b]) => !caps.some(([c, d]) => distanceToSegment(a, c, d) < 1 && distanceToSegment(b, c, d) < 1))
  const seed = seedFor(path.id), direction = ringArea(path.points) > 0 ? 1 : -1
  const perimeter = margins.reduce((length, [a, b]) => length + Math.hypot(b.x - a.x, b.y - a.y), 0)
  const pitch = Math.max(245, perimeter / 1800)
  const pebbles = new Path2D(), glints = new Path2D(), grass = new Path2D()
  let index = 0, next = pitch * noise(seed)
  for (const [a, b] of margins) {
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
    if (!length) continue
    const nx = -dy / length * direction, ny = dx / length * direction
    for (; next < length; next += pitch * (.63 + noise(seed + index * 31) * .72)) {
      const value = seed + ++index * 131, p = mix(a, b, next / length)
      const size = 22 + noise(value + 1) * 36
      const inset = (noise(value + 2) - .15) * 135
      const x = p.x + nx * inset, y = p.y + ny * inset
      const angle = noise(value + 3) * Math.PI
      pebbles.moveTo(x + Math.cos(angle) * size, y + Math.sin(angle) * size)
      pebbles.ellipse(x, y, size, size * .68, angle, 0, 2 * Math.PI)
      glints.moveTo(x - size * .54, y - size * .12)
      glints.lineTo(x + size * .13, y - size * .48)
      if (noise(value + 4) > .71) {
        const gx = p.x - nx * 81, gy = p.y - ny * 81
        for (const lean of [-1, 0, 1]) {
          const reach = 67 + noise(value + lean * 9) * 99
          grass.moveTo(gx, gy)
          grass.quadraticCurveTo(gx - nx * reach * .55, gy - ny * reach * .55,
            gx - nx * reach + ny * lean * 46, gy - ny * reach - nx * lean * 46)
        }
      }
    }
    next -= length
  }
  ctx.save()
  ctx.fillStyle = 'rgba(76, 59, 37, .42)'; ctx.fill(pebbles)
  ctx.lineCap = 'round'; ctx.lineWidth = 21
  ctx.strokeStyle = 'rgba(226, 207, 159, .57)'; ctx.stroke(glints)
  ctx.strokeStyle = 'rgba(55, 87, 58, .65)'; ctx.stroke(grass)
  ctx.restore()
}

export function drawTabletopBridgeTrim(ctx: CanvasRenderingContext2D, bridge: NonNullable<ProjectedPath['bridge']>, outline?: Path2D): void {
  if (bridge.finish !== 'timber') return
  const deck = trace(bridge.outline)
  ctx.save()
  ctx.clip(deck)
  ctx.lineJoin = 'round'
  ctx.strokeStyle = 'rgba(70, 40, 24, .73)'; ctx.lineWidth = 160; ctx.stroke(outline ?? deck)
  ctx.translate(67 * southeast, 67 * southeast)
  ctx.strokeStyle = 'rgba(235, 182, 115, .47)'; ctx.lineWidth = 44; ctx.stroke(outline ?? deck)
  ctx.restore()
}

export function drawTabletopFloorContact(ctx: CanvasRenderingContext2D, rooms: ProjectedSurface[], scale: number): void {
  for (const room of rooms) {
    const outline = surfaceOutline(room)
    ctx.save()
    ctx.clip(outline, 'evenodd')
    ctx.strokeStyle = 'rgba(48, 52, 60, .27)'
    ctx.lineWidth = 270
    setCanvasBlur(ctx, 88 * scale, ctx.strokeStyle)
    ctx.stroke(outline)
    ctx.restore()
  }
}

export function tabletopWallFootprint(geometry: WallGeometry[]): Path2D {
  const path = new Path2D()
  for (const { polygons } of geometry) for (const ring of polygons) trace(ringArea(ring) < 0 ? [...ring].reverse() : ring, true, path)
  return path
}

export function drawTabletopWallShadow(ctx: CanvasRenderingContext2D, footprint: Path2D, scale: number): void {
  ctx.save()
  ctx.globalCompositeOperation = 'source-atop'
  blurredFill(ctx, footprint, 'rgba(27, 34, 43, .34)', 115 * scale, 420)
  blurredFill(ctx, footprint, 'rgba(27, 34, 43, .16)', 33 * scale, 330)
  blurredFill(ctx, footprint, 'rgba(27, 31, 38, .42)', 120 * scale)
  ctx.restore()
}

export function drawTabletopWallCap(ctx: CanvasRenderingContext2D, footprint: Path2D, geometry: WallGeometry[]): void {
  const outline = new Path2D(), lit = new Path2D(), dark = new Path2D()
  const walls = polygonClipping.union(geometry.flatMap(({ polygons }) =>
    polygons.map(points => [points.map(({ x, y }): [number, number] => [x, y])])))
  for (const polygon of walls) for (const ring of polygon) {
    trace(ring.slice(0, -1).map(([x, y]) => ({ x, y })), true, outline)
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i]
      const path = bx - ax > by - ay ? lit : dark
      path.moveTo(ax, ay); path.lineTo(bx, by)
    }
  }
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.strokeStyle = 'rgba(49, 42, 39, .72)'; ctx.lineWidth = 48; ctx.stroke(outline)
  ctx.clip(footprint)
  ctx.strokeStyle = 'rgba(49, 49, 55, .56)'; ctx.lineWidth = 102; ctx.stroke(dark)
  ctx.strokeStyle = 'rgba(255, 239, 211, .42)'; ctx.lineWidth = 94; ctx.stroke(lit)
  ctx.restore()
}

export function drawTabletopOpenDoorLeaf(ctx: CanvasRenderingContext2D, projection: Projection, radius: number, stroke: number): boolean {
  const { outputBackground, rooms, terrain, regional } = projection
  if (outputBackground?.mode !== 'solid' || !rooms.length || terrain.length || regional) return false
  const color = parseInt(outputBackground.color.slice(1), 16)
  const luma = (color >> 16) * .2126 + ((color >> 8) & 0xff) * .7152 + (color & 0xff) * .0722
  if (luma >= 90) return false

  ctx.fillStyle = '#C59056'
  ctx.strokeStyle = '#694324'
  ctx.fillRect(-stroke, -radius, stroke * 2, radius)
  ctx.strokeRect(-stroke, -radius, stroke * 2, radius)
  ctx.strokeStyle = 'rgba(218, 198, 162, 0.55)'
  ctx.lineWidth = Math.max(24, stroke * .77)
  ctx.setLineDash([55, 45])
  ctx.beginPath()
  ctx.arc(0, 0, radius, -Math.PI / 2, 0)
  ctx.stroke()
  return true
}

export function drawTabletopPropShadow(ctx: CanvasRenderingContext2D, projection: Projection, prop: Prop,
  paintAlpha: (target: CanvasRenderingContext2D) => void, readFrequently: boolean): void {
  const volume = projection.propVolumes?.[prop.id]
  const tree = volume?.kind === 'tree' || prop.renderLayer === 'canopy'
  const height = volume?.heightMm ?? (tree ? 3300 : 700)
  if (volume?.kind === 'flat' || height <= 0) return
  const shape = propPaintPolygon(prop, projection.propPresentations?.[prop.id])
  const offset = tree ? Math.min(900, 650 + height * .052) : Math.min(580, 140 + height * .088)
  drawDirectionalSpriteShadow(ctx, projection, shape, {
    color: tree ? '#273940' : '#2A3038', opacity: tree ? .36 : .31, directionDeg: 45, offsetMm: offset,
    blurMm: tree ? 138 : Math.min(120, 35 + height * .034),
  }, paintAlpha, readFrequently)
  drawDirectionalSpriteShadow(ctx, projection, shape, {
    color: '#192127', opacity: .32, directionDeg: 45, offsetMm: 22, blurMm: tree ? 77 : 53,
  }, paintAlpha, readFrequently)
}

export function drawTabletopGlow(ctx: CanvasRenderingContext2D, projection: Projection, signal: AbortSignal | undefined,
  readFrequently: boolean, amount: number): void {
  const visual = projection.visual
  if (!visual || !amount) return
  const warm = ({ color, intensity }: { color: string; intensity: number }) =>
    intensity > 0 && parseInt(color.slice(1, 3), 16) > parseInt(color.slice(5, 7), 16) + 12
  const lights = visual.lights.filter(light => !light.shape && warm(light))
  const fixtureGlows = visual.fixtureGlows?.filter(light => !light.beam && warm(light)) ?? []
  if (!lights.length && !fixtureGlows.length) return
  const environment = { ...visual.environment, ambientOpacity: 0, exposure: 1, directionalLight: undefined }
  for (const [radius, color, strength] of [[1, '#E89136', .20], [.27, '#FFC866', .38]] as const) {
    const honey = <T extends { radiusMm: number }>(light: T) => ({ ...light, color, radiusMm: light.radiusMm * radius })
    drawVisualAtmosphere(ctx, { ...projection, visual: { ...visual, environment, fogs: [],
      lights: lights.map(honey), fixtureGlows: fixtureGlows.map(honey),
    } }, signal, readFrequently, amount * strength, false)
  }
}

export function gradeTabletopPaint(ctx: CanvasRenderingContext2D, projection: Projection, frame: BoundsMm,
  spatial: boolean, clip: BoundsMm | undefined, signal?: AbortSignal): void {
  const bounds = projection.bounds, indoor = !spatial && projection.rooms.length > 0 && !projection.terrain.length && !projection.regional
  const { width, height } = ctx.canvas, dx = bounds.width / width, dy = bounds.height / height
  const firstX = clip ? Math.max(0, Math.ceil((clip.x - bounds.x) / dx - .5)) : 0
  const firstY = clip ? Math.max(0, Math.ceil((clip.y - bounds.y) / dy - .5)) : 0
  const lastX = clip ? Math.min(width, Math.ceil((clip.x + clip.width - bounds.x) / dx - .5)) : width
  const lastY = clip ? Math.min(height, Math.ceil((clip.y + clip.height - bounds.y) / dy - .5)) : height
  if (lastX <= firstX || lastY <= firstY) return
  const columns = lastX - firstX, xNoise = new Int32Array(columns), xVignette = new Float32Array(columns)
  for (let x = 0; x < columns; x++) {
    const worldX = bounds.x + (firstX + x + .5) * dx
    xNoise[x] = Math.imul(Math.floor(worldX / 23), 73856093)
    xVignette[x] = ((worldX - frame.x) / frame.width * 2 - 1) ** 2
  }
  // Grade bands in place. Keep alpha and the world-space grain phase across atlas crops.
  for (let top = firstY; top < lastY; top += 64) {
    checkCancelled(signal)
    const tile = ctx.getImageData(firstX, top, columns, Math.min(64, lastY - top)), rgba = tile.data
    for (let y = 0; y < tile.height; y++) {
      const worldY = bounds.y + (top + y + .5) * dy
      const rowNoise = Math.imul(Math.floor(worldY / 23), 19349663)
      const yVignette = ((worldY - frame.y) / frame.height * 2 - 1) ** 2
      for (let x = 0; x < columns; x++) {
        const i = (y * columns + x) * 4
        if (!rgba[i + 3]) continue
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2]
        const luma = r * .2126 + g * .7152 + b * .0722, value = luma / 255
        const midtone = value * (1 - value)
        const contrast = (value - .5) * midtone * (indoor ? 105 : 88)
        const lift = indoor ? 12 * midtone : 0
        const gain = 1 + (indoor ? .12 : .08) * (1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 255)
        const grain = (noise(xNoise[x] ^ rowNoise) - .5) * 8.5
        const warm = value * (indoor ? 4.5 : 4), cool = (1 - value) * 4
        const edge = indoor ? Math.min(.13, Math.max(0, (xVignette[x] + yVignette - .28) * .13)) * (1 - value * .5) : 0
        const base = luma + contrast + lift + grain
        rgba[i] = (base + (r - luma) * gain + warm - cool) * (1 - edge) + 28 * edge
        rgba[i + 1] = (base + (g - luma) * gain + warm * .28) * (1 - edge) + 32 * edge
        rgba[i + 2] = (base + (b - luma) * gain - warm * .25 + cool * .85) * (1 - edge) + 38 * edge
      }
    }
    ctx.putImageData(tile, firstX, top)
  }
}
