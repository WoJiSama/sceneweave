import { isLayerHidden, measurePathDeckMm, pointInResolvedMask, transformPropSightlinesToWorldMm } from '@sceneweave/core'
import type {
  ArtStyle2D, BoundsMm, EmbeddedAssetV2, Id, MaterialCategory, OpeningV2, PathSectionMm, PathV2, PointMm,
  PropCategory, PropGlowV2, PropV2, ResolvedMaskPolygonV2, TerrainAreaV2, TerrainHeightfieldV2, WallV2, WorldViewV2,
} from '@sceneweave/core'
import { decodeHeightfieldRle, hasNonZeroHeightfield, sampleHeightfieldNormal, type TerrainBrushMode } from '@sceneweave/terrain'
import type { HitResult2D } from './editor2d.js'

export interface Viewport2D {
  centerMm: PointMm
  zoomPxPerM: number
  widthPx: number
  heightPx: number
}

export function worldMmToScreen(ptMm: PointMm, viewport: Viewport2D) {
  const pxPerMm = viewport.zoomPxPerM / 1000
  return {
    x: viewport.widthPx / 2 + (ptMm.x - viewport.centerMm.x) * pxPerMm,
    y: viewport.heightPx / 2 + (ptMm.y - viewport.centerMm.y) * pxPerMm,
  }
}

export interface CanvasOverlayDrawContextV2 {
  readonly ctx: CanvasRenderingContext2D
  readonly view: WorldViewV2
  /** Canvas-local CSS pixels, with the backing-store scale already applied to ctx. */
  worldToScreen(pointMm: PointMm): { x: number; y: number }
  readonly zoomPxPerM: number
}

export type CanvasOverlayDrawerV2 = (context: CanvasOverlayDrawContextV2) => void

type PropAppearance2D = Pick<PropV2, 'category' | 'rotationDeg' | 'sizeMm' | 'positionMm' | 'scale' | 'textureAssetId' | 'tint'>

export type PreviewOverlay2D = (
  | { kind: 'rect'; startMm: PointMm; endMm: PointMm }
  | { kind: 'line'; startMm: PointMm; endMm: PointMm; widthMm?: number }
  | { kind: 'polygon' | 'polyline'; pointsMm: PointMm[]; widthMm?: number }
  | { kind: 'wallSnap'; pointMm: PointMm; angleRad: number; widthMm: number; opening: OpeningV2['kind'] }
  | { kind: 'prop'; prop: PropAppearance2D }
  | { kind: 'light'; pointMm: PointMm; radiusMm: number }
  | { kind: 'note'; pointMm: PointMm }
  | { kind: 'sightline'; startMm: PointMm; endMm: PointMm }
  | { kind: 'terrainBrush'; pointMm: PointMm; radiusMm: number; mode: TerrainBrushMode }
) & { showSightlines?: boolean }

export interface Render2DOptions {
  overlayDrawers?: readonly CanvasOverlayDrawerV2[]
  showGrid?: boolean
  showSightlines?: boolean
  gridSizeMm?: number
  selectedId?: Id | null
  selectedItem?: HitResult2D | null
  selectedItems?: readonly HitResult2D[]
  marqueeMm?: BoundsMm
  hoveredId?: Id | null
  clearanceWarnings?: { positionMm: PointMm; measuredMm: number; requiredMm: number; reason: string }[]
  showClearanceHints?: boolean
  previewOverlay?: PreviewOverlay2D | null
  bakedPropThumbnails?: ReadonlyMap<Id, HTMLImageElement | HTMLCanvasElement>
  transparentBackground?: boolean
}

export interface TextureCache2D {
  get(asset: EmbeddedAssetV2 | undefined): HTMLImageElement | undefined
  preload(assets: Iterable<EmbeddedAssetV2 | undefined>): Promise<void>
}

export function createTextureCache2D(onImageLoaded?: () => void): TextureCache2D {
  type Entry = { url: string; image?: HTMLImageElement; ready: Promise<void> }
  const images = new WeakMap<EmbeddedAssetV2, Entry>()

  function load(asset: EmbeddedAssetV2 | undefined): Entry | undefined {
    const url = asset?.dataUrl
    if (typeof Image === 'undefined' || !asset || asset.mimeType === 'model/gltf-binary' || !url
      || !(url.startsWith(`data:${asset.mimeType};base64,`) || url.startsWith('blob:'))) return
    const cached = images.get(asset)
    if (cached?.url === url) return cached

    const image = new Image()
    const entry: Entry = {
      url,
      ready: new Promise(resolve => {
        const settle = () => {
          image.onload = null
          image.onerror = null
          resolve()
        }
        image.onerror = settle
        image.onload = async () => {
          try {
            await image.decode?.()
            if (image.naturalWidth && image.naturalHeight) entry.image = image
          } catch {
            // A failed decode leaves the procedural surface or symbol in place.
          } finally {
            settle()
          }
          if (entry.image) onImageLoaded?.()
        }
      }),
    }
    images.set(asset, entry)
    image.src = url
    return entry
  }

  return {
    get: asset => load(asset)?.image,
    async preload(assets) {
      await Promise.all(Array.from(assets, asset => load(asset)?.ready))
    },
  }
}

const defaultTextureCache = createTextureCache2D()
const DEG = Math.PI / 180
const TAU = 2 * Math.PI
const SELECTION = '#ffd17a'

const palettes = {
  original: { table: '#232825', board: '#5b5943', frame: '#9b805a', ink: '#352b22', softInk: '#665441',
    paper: '#f0dfaf', wood: '#a37347', lightWood: '#c79a62', stone: '#8b8a7b', leaf: '#526c45',
    cloth: '#a55d48', metal: '#535857', water: '#78b1b6', foam: '#d4ece0', glass: '#99d6df', fire: '#f8af53' },
  handDrawn: { table: '#e2d5b9', board: '#e9dec0', frame: '#8f775b', ink: '#44362a', softInk: '#806b54',
    paper: '#f4e7cd', wood: '#ab8964', lightWood: '#c6a77c', stone: '#9b9786', leaf: '#79866a',
    cloth: '#a47c6a', metal: '#777773', water: '#9dbbb6', foam: '#e7ecdb', glass: '#b1ccd0', fire: '#e8a75f' },
  tea: { table: '#e7d8be', board: '#e7d8be', frame: '#a08562', ink: '#513c2a', softInk: '#8a6d4d',
    paper: '#f5e6c7', wood: '#ab8a61', lightWood: '#cfb58b', stone: '#a39a83', leaf: '#8c8b63',
    cloth: '#ac826c', metal: '#847a67', water: '#a6b6a1', foam: '#eae4c9', glass: '#c1c9ae', fire: '#dbaa62' },
  lineArt: { table: '#f7f4ec', board: '#f7f4ec', frame: '#8b8579', ink: '#302e2a', softInk: '#6e685e',
    paper: '#fffdf7', wood: '#eee8dc', lightWood: '#f8f4e9', stone: '#e2ded4', leaf: '#ebe8df',
    cloth: '#d9d4ca', metal: '#c8c4b9', water: '#e7eceb', foam: '#faf9f2', glass: '#e6edec', fire: '#f4efe4' },
}

type Palette = (typeof palettes)[ArtStyle2D]
type Context = CanvasRenderingContext2D

function trace(ctx: Context, points: readonly PointMm[], close = false): void {
  if (!points.length) return
  ctx.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  if (close) ctx.closePath()
}

function line(ctx: Context, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.stroke()
}

function circle(ctx: Context, x: number, y: number, radius: number): void {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, TAU)
}

function organicOutline(ctx: Context, points: readonly PointMm[], offset: number): void {
  if (!points.length) return
  ctx.beginPath()
  ctx.moveTo(points[0].x + offset, points[0].y - offset)
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    const sway = (i % 2 ? -1 : 1) * offset * 1.6
    ctx.quadraticCurveTo((a.x + b.x) / 2 + sway, (a.y + b.y) / 2 - sway, b.x + offset, b.y - offset)
  }
  ctx.closePath()
  ctx.stroke()
}

const materialColors: Record<MaterialCategory, readonly [string, string, string]> = {
  'wood-floor': ['#9e744e', '#66462f', '#c59762'],
  'stone-floor': ['#8b8372', '#55504a', '#b1a691'],
  'basalt-floor': ['#66696a', '#424447', '#858686'],
  'dirt-floor': ['#997654', '#6d533c', '#b7996a'],
  'ground-grass': ['#667a48', '#4b623c', '#91a45b'],
  'ground-moss': ['#687549', '#465739', '#8d9654'],
  'ground-loam': ['#896b4c', '#644e39', '#ab8a61'],
  'ground-gravel': ['#92826c', '#685f53', '#baa88d'],
  'ground-rock': ['#807d74', '#5d5b54', '#a4a194'],
  'water-stream': ['#558f96', '#335e6a', '#9dc4bb'],
  'path-gravel': ['#a28a6b', '#77634f', '#c2ab87'],
  'path-cobble': ['#8d8273', '#61584d', '#beb099'],
  'bridge-timber': ['#a27d50', '#624831', '#cf9e63'],
}

function mixHex(hex: string, wash: string, weight: number): string {
  const a = Number.parseInt(hex.slice(1), 16)
  const b = Number.parseInt(wash.slice(1), 16)
  const channel = (shift: number) => Math.round(((a >> shift) & 255) * (1 - weight) + ((b >> shift) & 255) * weight)
  return `rgb(${channel(16)}, ${channel(8)}, ${channel(0)})`
}

function surfaceTones(material: MaterialCategory, style: ArtStyle2D): readonly string[] {
  const colors = materialColors[material]
  switch (style) {
    case 'original': return colors
    case 'handDrawn': return colors.map(color => mixHex(color, '#e9dec0', 0.32))
    case 'tea': return colors.map(color => mixHex(color, '#d6bd94', 0.55))
    case 'lineArt': return [mixHex(colors[0], '#f7f4ec', 0.91), '#a29a8d', '#fcfaf3']
  }
}

const TILE_PX = 128
const TILE_MM = 2000
const tiles = new Map<string, HTMLCanvasElement>()
const patterns = new WeakMap<Context, WeakMap<HTMLImageElement | HTMLCanvasElement, CanvasPattern>>()

function pattern(ctx: Context, source: HTMLImageElement | HTMLCanvasElement, sourceSize: number): CanvasPattern | null {
  let cache = patterns.get(ctx)
  if (!cache) {
    cache = new WeakMap()
    patterns.set(ctx, cache)
  }
  const existing = cache.get(source)
  if (existing) return existing
  const tiled = ctx.createPattern(source, 'repeat')
  if (tiled) {
    const scale = TILE_MM / sourceSize
    tiled.setTransform({ a: scale, d: scale })
    cache.set(source, tiled)
  }
  return tiled
}

function paintWoodTile(ctx: Context, shade: string, light: string): void {
  for (let row = 0; row < 4; row++) {
    const y = row * 32
    ctx.globalAlpha = 0.26 + (row % 2) * 0.1
    ctx.fillStyle = light
    ctx.fillRect(0, y + 2, TILE_PX, 29)
    ctx.globalAlpha = 0.75
    ctx.strokeStyle = shade
    line(ctx, 0, y + 0.5, TILE_PX, y + 0.5)
    const seam = (row * 47 + 16) % TILE_PX
    line(ctx, seam, y, seam, y + 32)
    ctx.globalAlpha = 0.28
    for (let grain = 0; grain < 5; grain++) {
      const x = (grain * 23 + row * 11) % TILE_PX
      const height = y + 5 + grain * 5
      const length = 23 + grain * 9
      for (const origin of [x, x - TILE_PX]) {
        ctx.beginPath()
        ctx.moveTo(origin, height)
        ctx.quadraticCurveTo(origin + length / 2, height + (grain % 2 ? 4 : -3), origin + length, height)
        ctx.stroke()
      }
    }
  }
}

function paintStoneTile(ctx: Context, material: MaterialCategory, mortar: string, shade: string, light: string): void {
  const size = material === 'path-cobble' ? 16 : 32
  ctx.fillStyle = mortar
  ctx.fillRect(0, 0, TILE_PX, TILE_PX)
  for (let row = 0; row < TILE_PX / size; row++) {
    for (let col = -1; col < TILE_PX / size; col++) {
      const x = col * size + (row % 2) * (size / 2)
      const y = row * size
      const tileColumn = (col + TILE_PX / size) % (TILE_PX / size)
      ctx.fillStyle = light
      ctx.globalAlpha = 0.46 + ((row * 7 + tileColumn * 3) % 6) * 0.08
      ctx.beginPath()
      ctx.roundRect(x + 0.65, y + 0.65, size - 1.3, size - 1.3, size * 0.14)
      ctx.fill()
      ctx.strokeStyle = shade
      ctx.globalAlpha = 0.22
      line(ctx, x + 3, y + size - 3, x + size - 3, y + size - 3)
    }
  }
}

function paintWaterTile(ctx: Context, shade: string, light: string): void {
  for (let row = 0; row < 5; row++) {
    const y = 6 + row * 24
    for (let col = -1; col < 3; col++) {
      const x = col * (TILE_PX / 3) + (row % 2) * 24
      ctx.globalAlpha = 0.45
      ctx.strokeStyle = light
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.bezierCurveTo(x + 9, y - 5, x + 16, y + 5, x + 28, y)
      ctx.stroke()
      ctx.globalAlpha = 0.26
      ctx.strokeStyle = shade
      line(ctx, x + 5, y + 4, x + 19, y + 4)
    }
  }
}

function paintGroundTile(ctx: Context, material: MaterialCategory, style: ArtStyle2D, shade: string, light: string): void {
  const moss = material === 'ground-moss'
  const grass = material === 'ground-grass'
  const rock = material === 'ground-rock'
  const stony = material === 'ground-gravel' || material === 'path-gravel' || rock
  let seed = 19339
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const count = style === 'lineArt' ? 65 : 260
  for (let i = 0; i < count; i++) {
    let x = 3 + random() * (TILE_PX - 6)
    let y = 3 + random() * (TILE_PX - 6)
    const size = 0.5 + random() * 2.3
    ctx.globalAlpha = 0.17 + random() * 0.46
    const color = i % 3 ? shade : light
    if (moss && i % 4 !== 0) {
      // Concentrate soft flecks into irregular patches between the scattered marks.
      x = 16 + (Math.floor(i / 13) * 31) % 96 + (x % 22) - 11
      y = 16 + (Math.floor(i / 13) * 53) % 96 + (y % 20) - 10
    }
    if (rock && i % 8 === 0) {
      const span = Math.min(size * 4, TILE_PX - x - 1)
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(x - size, y)
      ctx.lineTo(x + span * 0.38, y - size)
      ctx.lineTo(x + span, y + size * 0.5)
      ctx.stroke()
    } else if (grass && i % 4 === 0) {
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(x - size, y - size)
      ctx.lineTo(x, y + 1)
      ctx.lineTo(x + size * 0.5, y - (size + 0.6))
      ctx.stroke()
    } else {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.ellipse(x, y, size, stony ? size * 0.62 : size * 0.38, i % 2 ? 0.3 : -0.4, 0, TAU)
      ctx.fill()
    }
  }
}

function materialTile(material: MaterialCategory | 'wall-hatch', style: ArtStyle2D): HTMLCanvasElement | undefined {
  const key = `${style}:${material}`
  const cached = tiles.get(key)
  if (cached) return cached
  if (typeof document === 'undefined') return
  const tile = document.createElement('canvas')
  tile.width = TILE_PX
  tile.height = TILE_PX
  const ctx = tile.getContext('2d')
  if (!ctx) return
  if (material === 'wall-hatch') {
    ctx.fillStyle = palettes.lineArt.stone
    ctx.fillRect(0, 0, TILE_PX, TILE_PX)
    ctx.strokeStyle = '#a8a096'
    for (let x = -TILE_PX; x <= TILE_PX; x += 8) line(ctx, x, TILE_PX, x + TILE_PX, 0)
  } else {
    const [base, shade, light] = surfaceTones(material, style)
    ctx.fillStyle = base
    ctx.fillRect(0, 0, TILE_PX, TILE_PX)
    if (material === 'wood-floor' || material === 'bridge-timber') paintWoodTile(ctx, shade, light)
    else if (material === 'stone-floor' || material === 'basalt-floor' || material === 'path-cobble') paintStoneTile(ctx, material, style === 'lineArt' ? base : shade, shade, light)
    else if (material === 'water-stream') paintWaterTile(ctx, shade, light)
    else paintGroundTile(ctx, material, style, shade, light)
  }
  tiles.set(key, tile)
  return tile
}

function materialPaint(ctx: Context, material: MaterialCategory, style: ArtStyle2D): string | CanvasPattern {
  const tile = materialTile(material, style)
  return (tile && pattern(ctx, tile, TILE_PX)) || surfaceTones(material, style)[0]
}

function fillSurface(ctx: Context, material: MaterialCategory, style: ArtStyle2D, image?: HTMLImageElement): void {
  const texture = image && pattern(ctx, image, Math.max(image.naturalWidth, image.naturalHeight))
  ctx.fillStyle = materialPaint(ctx, material, style)
  if (texture && style === 'original') ctx.fillStyle = texture
  ctx.fill()
  if (texture && style !== 'original') {
    ctx.save()
    ctx.globalAlpha *= style === 'tea' ? 0.24 : 0.52
    ctx.fillStyle = texture
    ctx.fill()
    ctx.restore()
  }
}

function shorelineRipples(ctx: Context, points: PointMm[], inset: number, amplitude: number): void {
  const area = points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length]
    return sum + p.x * q.y - q.x * p.y
  }, 0)
  const sign = Math.sign(area)
  ctx.beginPath()
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const trim = Math.min(inset * 1.6, length * 0.18)
    if (length < inset * 2) continue
    const ux = (b.x - a.x) / length
    const uy = (b.y - a.y) / length
    const x = a.x - sign * uy * inset
    const y = a.y + sign * ux * inset
    const waves = Math.min(64, Math.ceil((length - 2 * trim) / 520))
    const stride = (length - 2 * trim) / waves
    ctx.moveTo(x + ux * trim, y + uy * trim)
    for (let j = 0; j < waves; j++) {
      const mid = trim + (j + 0.5) * stride
      const end = trim + (j + 1) * stride
      const sway = (j % 2 ? -1 : 1) * amplitude
      ctx.quadraticCurveTo(x + ux * mid - uy * sway, y + uy * mid + ux * sway, x + ux * end, y + uy * end)
    }
  }
  ctx.stroke()
}

function drawTerrain(ctx: Context, area: TerrainAreaV2, style: ArtStyle2D, pixel: number, image?: HTMLImageElement): void {
  const palette = palettes[style]
  const ink = style === 'lineArt'
  ctx.save()
  if (area.kind === 'ground' && area.priority > 0 && !ink) {
    const tones = surfaceTones(area.material, style)
    const feather = Math.max(115, Math.min(260, 4.5 * pixel))
    ctx.strokeStyle = tones[0]
    for (const [width, alpha] of [[2.3, 0.12], [1.5, 0.24], [0.7, 0.46]]) {
      ctx.lineWidth = width * feather
      ctx.globalAlpha = alpha
      organicOutline(ctx, area.polygonMm, feather * width * 0.075)
    }
  }
  ctx.beginPath()
  trace(ctx, area.polygonMm, true)
  ctx.globalAlpha = area.kind === 'water' ? 0.86 : 1
  fillSurface(ctx, area.kind === 'water' ? 'water-stream' : area.material, style, image)
  if (area.kind === 'water') {
    ctx.clip()
    const band = Math.max(180, Math.min(360, 5 * pixel))
    ctx.strokeStyle = ink ? palette.water : palette.foam
    for (const [width, alpha] of [[2, 0.20], [1, 0.32]]) {
      ctx.lineWidth = band * width
      ctx.globalAlpha = alpha
      ctx.stroke()
    }
    ctx.strokeStyle = ink ? palette.ink : palette.foam
    ctx.lineWidth = 1.4 * pixel
    ctx.globalAlpha = 0.8
    ctx.stroke()
    ctx.lineCap = 'round'
    ctx.lineWidth = pixel * 0.8
    ctx.globalAlpha = ink ? 0.46 : 0.67
    shorelineRipples(ctx, area.polygonMm, band * 0.43, band * 0.09)
    ctx.globalAlpha *= 0.65
    shorelineRipples(ctx, area.polygonMm, band * 0.95, band * 0.14)
  } else if (ink || area.priority <= 0) {
    ctx.strokeStyle = palette.softInk
    ctx.globalAlpha = ink ? 0.73 : 0.48
    ctx.lineWidth = (ink ? 0.95 : 1.25) * pixel
    ctx.stroke()
    if (style === 'handDrawn') {
      ctx.globalAlpha = 0.29
      ctx.lineWidth = 0.8 * pixel
      organicOutline(ctx, area.polygonMm, 1.8 * pixel)
    }
  }
  ctx.restore()
}

const CONTOUR_STEP_MM = 500
const INDEX_CONTOUR_STEP_MM = 2000
const CONTOUR_STROKE_BATCH_SIZE = 4096

type ContourSegmentMm = { elevationMm: number; major: boolean; a: PointMm; b: PointMm }
type HeightfieldCells = { firstCol: number; endCol: number; firstRow: number; endRow: number }

// Corners start at the upper left and run clockwise. Shared edges always interpolate in the same direction.
const contourCorners = [[0, 0], [1, 0], [1, 1], [0, 1]] as const
const contourEdges = [[0, 1], [1, 2], [3, 2], [0, 3]] as const
const contourCases = [
  [], [0, 3], [0, 1], [1, 3], [1, 2], [], [0, 2], [2, 3],
  [2, 3], [0, 2], [], [1, 2], [1, 3], [0, 1], [0, 3], [],
] as const
const saddleAroundRightAndLeft = [0, 1, 2, 3] as const
const saddleAroundTopLeftAndBottomRight = [0, 3, 1, 2] as const

function contourCrossing(edge: 0 | 1 | 2 | 3, corners: readonly number[], elevationMm: number,
  x: number, y: number, size: number): PointMm {
  const [from, to] = contourEdges[edge]
  const [x0, y0] = contourCorners[from]
  const [x1, y1] = contourCorners[to]
  const t = (elevationMm - corners[from]) / (corners[to] - corners[from])
  return { x: x + Math.round((x0 + (x1 - x0) * t) * size), y: y + Math.round((y0 + (y1 - y0) * t) * size) }
}

function* marchContours(hf: TerrainHeightfieldV2, samples: Int32Array, stepMm: number,
  { firstCol, endCol, firstRow, endRow }: HeightfieldCells, skipMajor = false): Generator<ContourSegmentMm> {
  const { originMm, cellSizeMm: size, cols } = hf
  for (let row = firstRow; row < endRow; row++) {
    for (let col = firstCol; col < endCol; col++) {
      const i = row * cols + col
      const nw = samples[i], ne = samples[i + 1], se = samples[i + cols + 1], sw = samples[i + cols]
      const first = (Math.floor(Math.min(nw, ne, se, sw) / stepMm) + 1) * stepMm
      const last = Math.max(nw, ne, se, sw)
      if (first > last) continue
      const corners = [nw, ne, se, sw]
      const x = originMm.x + col * size, y = originMm.y + row * size
      for (let elevationMm = first; elevationMm <= last; elevationMm += stepMm) {
        const major = elevationMm % INDEX_CONTOUR_STEP_MM === 0
        if (major && skipMajor) continue
        const mask = Number(nw >= elevationMm) + 2 * Number(ne >= elevationMm)
          + 4 * Number(se >= elevationMm) + 8 * Number(sw >= elevationMm)
        let edges: readonly (0 | 1 | 2 | 3)[] = contourCases[mask]
        if (mask === 5 || mask === 10) {
          // The bilinear saddle decides which opposite corners lie on the same side of the contour.
          const determinant = (nw - elevationMm) * (se - elevationMm) - (ne - elevationMm) * (sw - elevationMm)
          edges = determinant >= 0 ? saddleAroundRightAndLeft : saddleAroundTopLeftAndBottomRight
        }
        for (let j = 0; j < edges.length; j += 2) {
          const a = contourCrossing(edges[j], corners, elevationMm, x, y, size)
          const b = contourCrossing(edges[j + 1], corners, elevationMm, x, y, size)
          if (a.x !== b.x || a.y !== b.y) yield { elevationMm, major, a, b }
        }
      }
    }
  }
}

/** Extracts floor-relative contours with shared endpoints rounded to whole millimetres. */
export function extractContourSegmentsMm(hf: TerrainHeightfieldV2, stepMm = CONTOUR_STEP_MM): ContourSegmentMm[] {
  if (!Number.isSafeInteger(stepMm) || stepMm <= 0) throw new RangeError('Contour spacing must be positive whole millimetres')
  if (!hasNonZeroHeightfield(hf)) return []
  return [...marchContours(hf, decodeHeightfieldRle(hf), stepMm, { firstCol: 0, endCol: hf.cols - 1, firstRow: 0, endRow: hf.rows - 1 })]
}

function drawHeightfield(ctx: Context, hf: TerrainHeightfieldV2 | undefined, style: ArtStyle2D, visible: BoundsMm, pixel: number): void {
  if (!hf || !hasNonZeroHeightfield(hf)) return
  const { originMm, cellSizeMm: size, cols, rows } = hf
  const cells = {
    firstCol: Math.max(0, Math.floor((visible.x - originMm.x - pixel) / size)),
    endCol: Math.min(cols - 1, Math.ceil((visible.x + visible.width - originMm.x + pixel) / size)),
    firstRow: Math.max(0, Math.floor((visible.y - originMm.y - pixel) / size)),
    endRow: Math.min(rows - 1, Math.ceil((visible.y + visible.height - originMm.y + pixel) / size)),
  }
  if (cells.firstCol >= cells.endCol || cells.firstRow >= cells.endRow) return
  const samples = decodeHeightfieldRle(hf)
  const palette = palettes[style]
  ctx.save()
  for (let row = cells.firstRow; row < cells.endRow; row++) {
    for (let col = cells.firstCol; col < cells.endCol; col++) {
      const x = originMm.x + col * size, y = originMm.y + row * size
      const normal = sampleHeightfieldNormal(hf, x + size / 2, y + size / 2, samples)
      // Light from the upper left, with the illumination of level ground subtracted.
      const light = (normal.y - normal.x - normal.z - 1) / Math.sqrt(3)
      if (Math.abs(light) < 0.02) continue
      ctx.fillStyle = light < 0 ? palette.ink : palette.paper
      ctx.globalAlpha = Math.min(0.15, 0.18 * Math.abs(light))
      ctx.fillRect(x, y, size, size)
    }
  }
  ctx.lineCap = 'round'
  for (const major of [false, true]) {
    ctx.strokeStyle = major || style === 'original' ? palette.ink : palette.softInk
    ctx.lineWidth = (major ? 1.5 : 0.9) * pixel
    ctx.globalAlpha = (major ? 0.66 : 0.46) + (style === 'lineArt' ? 0.14 : 0)
    ctx.beginPath()
    let count = 0
    for (const { a, b } of marchContours(hf, samples, major ? INDEX_CONTOUR_STEP_MM : CONTOUR_STEP_MM, cells, !major)) {
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      if (++count === CONTOUR_STROKE_BATCH_SIZE) {
        ctx.stroke()
        ctx.beginPath()
        count = 0
      }
    }
    if (count) ctx.stroke()
  }
  ctx.restore()
}

function drawRoad(ctx: Context, path: PathV2, style: ArtStyle2D, pixel: number): void {
  const palette = palettes[style]
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  trace(ctx, path.centerlineMm)
  ctx.globalAlpha = 0.23
  ctx.strokeStyle = palette.softInk
  ctx.lineWidth = path.widthMm + 5 * pixel
  ctx.stroke()
  ctx.globalAlpha = 0.66
  ctx.lineWidth = path.widthMm + 1.5 * pixel
  ctx.stroke()
  ctx.globalAlpha = 1
  ctx.strokeStyle = materialPaint(ctx, path.material, style)
  ctx.lineWidth = path.widthMm
  ctx.stroke()
  ctx.restore()
}

function drawBridge(ctx: Context, path: PathV2, style: ArtStyle2D, pixel: number, visible: BoundsMm): void {
  const palette = palettes[style]
  const width = path.widthMm
  const border = Math.min(width * 0.15, Math.max(65, 1.8 * pixel))
  const deck = width - 2 * border
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.save()
  ctx.translate(pixel * 2, pixel * 4)
  ctx.beginPath()
  trace(ctx, path.centerlineMm)
  ctx.strokeStyle = 'rgba(27, 29, 28, 0.28)'
  ctx.lineWidth = width + 5 * pixel
  ctx.stroke()
  ctx.restore()

  ctx.beginPath()
  trace(ctx, path.centerlineMm)
  ctx.strokeStyle = palette.ink
  ctx.lineWidth = width
  ctx.stroke()
  ctx.strokeStyle = palette.lightWood
  ctx.lineWidth = width - border
  ctx.stroke()
  ctx.strokeStyle = palette.wood
  ctx.lineWidth = deck
  ctx.stroke()

  const plankWidth = Math.max(180, 3.2 * pixel)
  const padding = width / 2
  ctx.lineWidth = Math.min(plankWidth * 0.07, pixel)
  for (let i = 1; i < path.centerlineMm.length; i++) {
    const a = path.centerlineMm[i - 1]
    const b = path.centerlineMm[i]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) continue
    const ux = (b.x - a.x) / length
    const uy = (b.y - a.y) / length
    // Limit plank details to the visible portion even for a very long bridge.
    const along = (x: number, y: number) => (x - a.x) * ux + (y - a.y) * uy
    const offsets = [along(visible.x, visible.y), along(visible.x + visible.width, visible.y),
      along(visible.x, visible.y + visible.height), along(visible.x + visible.width, visible.y + visible.height)]
    const first = Math.max(1, Math.ceil((Math.min(...offsets) - padding) / plankWidth))
    const last = Math.min(Math.floor((length - plankWidth * 0.35) / plankWidth), Math.floor((Math.max(...offsets) + padding) / plankWidth))
    for (let plank = first; plank <= last; plank++) {
      const x = a.x + ux * plank * plankWidth
      const y = a.y + uy * plank * plankWidth
      const acrossX = -uy * deck / 2
      const acrossY = ux * deck / 2
      ctx.strokeStyle = palette.softInk
      line(ctx, x - acrossX, y - acrossY, x + acrossX, y + acrossY)
      ctx.strokeStyle = palette.lightWood
      const bevel = Math.min(pixel, plankWidth * 0.14)
      line(ctx, x - acrossX + ux * bevel, y - acrossY + uy * bevel, x + acrossX + ux * bevel, y + acrossY + uy * bevel)
    }
  }
  if (path.railing) {
    const deck = measurePathDeckMm(path)
    if (deck) drawDeckRails(ctx, deck.corners, palette, pixel, width)
  }
  ctx.restore()
}

function deckOutline(ctx: Context, sections: PathSectionMm[]): void {
  ctx.beginPath()
  trace(ctx, [...sections.map(section => section.left), ...sections.map(section => section.right).reverse()], true)
}

function drawDeckRails(ctx: Context, corners: PathSectionMm[], palette: Palette, pixel: number, width: number): void {
  for (const side of ['left', 'right'] as const) {
    ctx.beginPath()
    trace(ctx, corners.map(section => ({ x: section.center.x + (section[side].x - section.center.x) * 0.87,
      y: section.center.y + (section[side].y - section.center.y) * 0.87 })))
    ctx.globalAlpha = 0.8
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.min(width * 0.09, Math.max(46, 1.7 * pixel))
    ctx.stroke()
    ctx.strokeStyle = palette.lightWood
    ctx.lineWidth *= 0.44
    ctx.stroke()
  }
}

function drawInclinedPath(ctx: Context, path: PathV2, style: ArtStyle2D, pixel: number): void {
  const deck = measurePathDeckMm(path)
  if (!deck) return
  const { corners, fromElevationMm, toElevationMm } = deck
  const palette = palettes[style]
  ctx.save()
  deckOutline(ctx, corners)
  fillSurface(ctx, path.material, style)
  ctx.strokeStyle = palette.ink
  ctx.globalAlpha = 0.76
  ctx.lineWidth = Math.min(path.widthMm * 0.07, 1.3 * pixel)
  ctx.stroke()
  if (path.kind === 'stairs') {
    const count = path.stepCount ?? Math.min(64, Math.max(2, Math.round(deck.lengthMm / 290)))
    for (const [i, span] of deck.split(count).entries()) {
      if (i % 2) {
        deckOutline(ctx, span)
        ctx.fillStyle = palette.paper
        ctx.globalAlpha = 0.20
        ctx.fill()
      }
      if (i > 0) {
        const { left, right } = span[0]
        ctx.globalAlpha = 0.83
        line(ctx, left.x, left.y, right.x, right.y)
      }
    }
  } else if (fromElevationMm !== toElevationMm) {
    const shade = (section: PathSectionMm) => {
      const t = section.distanceMm / deck.lengthMm
      return mixHex(palette.ink, palette.paper, toElevationMm < fromElevationMm ? 1 - t : t)
    }
    ctx.globalAlpha = style === 'lineArt' ? 0.14 : 0.26
    for (let i = 1; i < corners.length; i++) {
      const a = corners[i - 1]
      const b = corners[i]
      const gradient = ctx.createLinearGradient(a.center.x, a.center.y, b.center.x, b.center.y)
      gradient.addColorStop(0, shade(a))
      gradient.addColorStop(1, shade(b))
      deckOutline(ctx, [a, b])
      ctx.fillStyle = gradient
      ctx.fill()
    }
  }
  if (path.railing !== false) drawDeckRails(ctx, corners, palette, pixel, path.widthMm)
  if (fromElevationMm !== toElevationMm) {
    let longest = 1
    for (let i = 2; i < corners.length; i++) {
      if (corners[i].distanceMm - corners[i - 1].distanceMm > corners[longest].distanceMm - corners[longest - 1].distanceMm) longest = i
    }
    const a = corners[longest - 1]
    const b = corners[longest]
    const size = Math.min(path.widthMm * 0.32, (b.distanceMm - a.distanceMm) * 0.27)
    ctx.translate((a.center.x + b.center.x) / 2, (a.center.y + b.center.y) / 2)
    ctx.rotate(Math.atan2(b.center.y - a.center.y, b.center.x - a.center.x) + (toElevationMm < fromElevationMm ? Math.PI : 0))
    ctx.beginPath()
    if (path.kind === 'stairs') {
      ctx.moveTo(-size, 0)
      ctx.lineTo(size, 0)
    }
    ctx.moveTo(size * 0.12, -size * 0.52)
    ctx.lineTo(size, 0)
    ctx.lineTo(size * 0.12, size * 0.52)
    ctx.lineCap = 'round'
    ctx.globalAlpha = 0.72
    ctx.strokeStyle = palette.paper
    ctx.lineWidth = Math.min(size * 0.28, 3.6 * pixel)
    ctx.stroke()
    ctx.strokeStyle = palette.ink
    ctx.lineWidth *= 0.48
    ctx.stroke()
  }
  ctx.restore()
}

function drawGrid(ctx: Context, visible: BoundsMm, stepMm: number, pixel: number, style: ArtStyle2D): void {
  if (stepMm <= 0 || !Number.isFinite(stepMm)) return
  const step = stepMm * Math.max(1, Math.ceil(5 * pixel / stepMm))
  ctx.save()
  ctx.strokeStyle = style === 'original' ? '#171c1b' : palettes[style].ink
  ctx.lineWidth = 0.75 * pixel
  for (const major of [false, true]) {
    ctx.globalAlpha = major ? 0.24 : 0.14
    ctx.beginPath()
    for (let x = Math.ceil(visible.x / step); x <= Math.floor((visible.x + visible.width) / step); x++) {
      if ((x % 5 === 0) !== major) continue
      ctx.moveTo(x * step, visible.y)
      ctx.lineTo(x * step, visible.y + visible.height)
    }
    for (let y = Math.ceil(visible.y / step); y <= Math.floor((visible.y + visible.height) / step); y++) {
      if ((y % 5 === 0) !== major) continue
      ctx.moveTo(visible.x, y * step)
      ctx.lineTo(visible.x + visible.width, y * step)
    }
    ctx.stroke()
  }
  ctx.restore()
}

function drawPropSymbol(ctx: Context, prop: PropAppearance2D, style: ArtStyle2D): void {
  const c = palettes[style]
  const dye = style === 'original' ? (prop.tint ?? c.cloth) : c.cloth
  const ember = style === 'lineArt' ? c.softInk : c.fire
  const shape = (outline: () => void, color: string, width = 1.8) => {
    ctx.beginPath()
    outline()
    ctx.fillStyle = color
    ctx.fill()
    ctx.strokeStyle = c.ink
    ctx.lineWidth = width
    ctx.stroke()
    if (style === 'handDrawn') {
      ctx.save()
      ctx.translate(0.8, -0.7)
      ctx.rotate(0.016)
      ctx.globalAlpha *= 0.34
      ctx.lineWidth = 0.9
      ctx.beginPath()
      outline()
      ctx.stroke()
      ctx.restore()
    }
  }
  const rect = (x: number, y: number, w: number, h: number, fill: string, radius = 3) =>
    shape(() => ctx.roundRect(x, y, w, h, radius), fill)
  const oval = (x: number, y: number, rx: number, ry: number, fill: string, angle = 0) =>
    shape(() => ctx.ellipse(x, y, rx, ry, angle, 0, TAU), fill)
  const polygon = (points: ReadonlyArray<readonly [number, number]>, fill: string) => shape(() => {
    ctx.moveTo(...points[0])
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i])
    ctx.closePath()
  }, fill)
  const mark = (x0: number, y0: number, x1: number, y1: number, color = c.softInk, width = 1.6) => {
    ctx.strokeStyle = color
    ctx.lineWidth = width
    line(ctx, x0, y0, x1, y1)
  }
  const dot = (x: number, y: number, radius: number, color: string) => {
    circle(ctx, x, y, radius)
    ctx.fillStyle = color
    ctx.fill()
  }
  const woodSlats = (x: number, y: number, w: number, h: number) => {
    rect(x, y, w, h, c.wood, 6)
    for (const row of [0.27, 0.61, 0.83]) {
      mark(x + 4, y + h * row, x + w - 4, y + h * row)
      mark(x + 10, y + h * row + 3, x + w * 0.62, y + h * row + 2, c.lightWood)
    }
    for (const dx of [7, w - 7]) {
      dot(x + dx, y + 7, 2, c.ink)
      dot(x + dx, y + h - 7, 2, c.ink)
    }
  }
  const stoneChip = (x: number, y: number, w: number, h: number) => {
    polygon([[x, y + h * 0.32], [x + w * 0.28, y], [x + w * 0.81, y + h * 0.07], [x + w, y + h * 0.48],
      [x + w * 0.72, y + h], [x + w * 0.13, y + h * 0.85]], c.stone)
    mark(x + w * 0.28, y + h * 0.12, x + w * 0.48, y + h * 0.47, c.paper)
    mark(x + w * 0.48, y + h * 0.47, x + w * 0.88, y + h * 0.49)
  }
  const flames = (size: number) => {
    polygon([[-size, 7], [-size * 0.72, -8], [-2, -2], [size * 0.16, -size],
      [size * 0.58, -size * 0.62], [size, 4], [size * 0.59, size * 0.63], [-size * 0.66, size * 0.57]], ember)
    dot(0, 6, size * 0.27, c.paper)
  }

  switch (prop.category) {
    case 'trestle-table':
    case 'watch-table':
    case 'counter-kitchen':
      rect(-45, -45, 13, 90, c.lightWood)
      rect(32, -45, 13, 90, c.lightWood)
      woodSlats(-47, -39, 94, 78)
      if (prop.category === 'watch-table') {
        rect(-12, -23, 29, 35, c.paper)
        for (let y = -15; y < 9; y += 6) mark(-7, y, 12, y)
        oval(27, 16, 5, 5, c.ink)
      } else if (prop.category === 'counter-kitchen') {
        rect(-25, -27, 34, 36, c.lightWood, 6)
        oval(25, 15, 10, 12, c.stone)
      }
      break
    case 'wooden-bench':
    case 'stone-bench':
      rect(-42, -45, 14, 90, c.stone)
      rect(28, -45, 14, 90, c.stone)
      if (prop.category === 'wooden-bench') woodSlats(-48, -35, 96, 70)
      else {
        rect(-48, -36, 96, 72, c.stone, 7)
        mark(-42, -23, 37, -24, c.paper)
        mark(14, 20, 30, 33)
      }
      break
    case 'stool':
      for (const [x, y] of [[-31, -28], [31, -28], [0, 37]]) oval(x, y, 11, 11, c.wood)
      oval(0, 0, 37, 34, c.lightWood)
      mark(-24, -5, 24, -4)
      mark(-18, 9, 23, 10)
      break
    case 'bed':
    case 'bedroll':
      if (prop.category === 'bed') {
        rect(-46, -48, 92, 96, c.wood, 5)
        rect(-41, -43, 82, 86, c.paper, 8)
        rect(-30, -39, 60, 23, c.lightWood, 6)
      }
      rect(-40, prop.category === 'bed' ? -13 : -42, 80, prop.category === 'bed' ? 53 : 84, dye, 9)
      rect(-39, -14, 78, 10, c.paper)
      for (const x of [-26, 0, 26]) mark(x, 1, x - 3, 35)
      if (prop.category === 'bedroll') rect(-40, -40, 80, 17, c.lightWood, 8)
      break
    case 'barrel':
    case 'open-cask':
      oval(0, 0, 46, 45, c.metal)
      oval(0, 0, 37, 36, prop.category === 'barrel' ? c.wood : c.ink)
      if (prop.category === 'barrel') {
        mark(-16, -29, -14, 28)
        mark(5, -32, 6, 33)
        mark(21, -24, 22, 24)
        dot(2, -2, 5, c.ink)
      } else oval(0, 6, 25, 20, c.lightWood)
      break
    case 'crate':
      woodSlats(-46, -44, 92, 88)
      polygon([[-42, -35], [-34, -42], [42, 34], [33, 42]], c.lightWood)
      polygon([[34, -42], [42, -34], [-34, 42], [-42, 34]], c.lightWood)
      break
    case 'grain-sack':
    case 'rucksack':
      rect(-36, -36, 72, 79, prop.category === 'rucksack' ? dye : c.lightWood, 16)
      if (prop.category === 'grain-sack') {
        polygon([[-22, -46], [15, -44], [26, -29], [2, -15], [-24, -29]], c.paper)
        mark(-17, -29, 19, -25, c.ink, 4)
      } else {
        rect(-37, -38, 74, 30, c.wood, 10)
        rect(-19, -14, 9, 45, c.lightWood)
        rect(10, -14, 9, 45, c.lightWood)
        rect(-22, 11, 44, 21, c.wood, 4)
      }
      break
    case 'cauldron':
    case 'ceremony-basin':
    case 'burial-urn':
      if (prop.category === 'cauldron') {
        oval(-41, 0, 7, 13, c.metal)
        oval(41, 0, 7, 13, c.metal)
      }
      oval(0, 0, 39, 43, prop.category === 'cauldron' ? c.metal : c.stone)
      oval(0, 0, 29, 32, prop.category === 'burial-urn' ? c.lightWood : c.ink)
      if (prop.category === 'ceremony-basin') oval(0, 6, 25, 22, c.water)
      if (prop.category === 'burial-urn') oval(0, 0, 10, 10, c.stone)
      break
    case 'lantern':
      oval(0, 0, 40, 39, c.metal)
      polygon([[0, -34], [33, -16], [33, 18], [0, 35], [-33, 18], [-33, -16]], ember)
      mark(-32, -15, 31, 18, c.ink, 3.5)
      mark(-31, 18, 31, -16, c.ink, 3.5)
      oval(0, 0, 11, 11, c.paper)
      break
    case 'tableware':
      oval(-6, 0, 26, 35, c.stone)
      oval(-6, 0, 20, 27, c.paper)
      oval(30, -18, 9, 12, c.lightWood)
      mark(33, 4, 33, 32, c.metal, 4)
      mark(-41, -23, -41, 28, c.metal, 3)
      break
    case 'market-stall':
      woodSlats(-47, -44, 94, 88)
      rect(-43, -42, 86, 58, dye, 4)
      for (const x of [-31, -4, 23]) rect(x, -42, 10, 57, c.paper, 1)
      for (const x of [-26, 0, 26]) oval(x, 29, 9, 7, c.lightWood)
      break
    case 'anvil':
      rect(-31, -34, 62, 68, c.wood, 7)
      polygon([[-48, -4], [-23, -15], [-23, -27], [17, -27], [20, -14], [47, -14], [47, 13], [15, 13],
        [14, 25], [-26, 25], [-27, 8]], c.metal)
      mark(-19, -18, 13, -18, c.paper)
      break
    case 'stove-masonry':
    case 'forge':
      rect(-47, -44, 94, 88, c.stone, 7)
      for (const x of [-26, 0, 26]) {
        mark(x, -43, x, -26)
        mark(x, 27, x, 43)
      }
      rect(-37, -25, 74, 50, c.ink, 4)
      flames(prop.category === 'forge' ? 23 : 19)
      break
    case 'tool-rack':
      rect(-47, -31, 94, 62, c.wood, 4)
      for (const x of [-28, -3, 22]) {
        mark(x, -21, x, 26, c.ink, 4)
        rect(x - 8, -24, 17, 13, c.metal)
      }
      break
    case 'pine-tree': {
      const needles = (radius: number, centerY: number) => Array.from({ length: 24 }, (_, i) => {
        const angle = i * TAU / 24
        const r = radius * (i % 2 ? 0.72 : 1)
        return [Math.sin(angle) * r, centerY + Math.cos(angle) * r] as const
      })
      polygon(needles(48, 1), c.leaf)
      polygon(needles(33, -3), style === 'original' ? '#728859' : c.leaf)
      polygon(needles(19, -7), style === 'original' ? '#8c9a65' : c.paper)
      dot(0, -6, 4, c.ink)
      break
    }
    case 'broadleaf-tree':
    case 'willow-tree':
    case 'shrub': {
      const isWillow = prop.category === 'willow-tree'
      const isShrub = prop.category === 'shrub'
      oval(0, 0, 41, 42, c.leaf)
      const light = style === 'original' ? '#829759' : c.leaf
      for (const [x, y, r] of [[-23, 12, 22], [24, 11, 20], [-18, -17, 24], [19, -18, 23], [0, 21, 24], [1, -3, 26]]) {
        oval(x, y, r * (isWillow ? 0.84 : 1), r, y <= 0 ? light : c.leaf, x * 0.02)
        if (!isShrub) mark(x - 6, y - 4, x + 3, y - 6, c.paper)
        if (isWillow) mark(x + 4, y + 2, x + 4, y + 14)
      }
      break
    }
    case 'dead-tree':
      oval(0, 0, 15, 17, c.wood)
      for (const [x, y] of [[-37, -30], [33, -29], [-34, 25], [30, 27]]) {
        mark(0, 0, x, y, c.wood, 5)
        mark(x * 0.56, y * 0.56, x * 0.63 + 10, y, c.ink, 2)
      }
      dot(0, 0, 7, c.ink)
      break
    case 'fern':
      for (let spoke = 0; spoke < 6; spoke++) {
        ctx.save()
        ctx.rotate(spoke * TAU / 6)
        mark(0, 0, 0, -42, c.leaf, 3.5)
        for (const y of [-13, -24, -34]) {
          oval(-6, y, 7, 3, c.leaf, 0.5)
          oval(6, y, 7, 3, c.leaf, -0.5)
        }
        ctx.restore()
      }
      break
    case 'grass-tuft':
      for (const [x, y] of [[-38, -16], [-21, -34], [-6, -43], [10, -29], [26, -31], [40, -15]]) {
        polygon([[0, 35], [x * 0.7, 5], [x, y], [x * 0.32, y * 0.41]], c.leaf)
      }
      break
    case 'flower-patch':
      for (const [x, y] of [[-26, -20], [17, -25], [0, 0], [27, 20], [-22, 27]]) {
        oval(x, y + 9, 14, 9, c.leaf, -0.5)
        for (let i = 0; i < 5; i++) dot(x + Math.cos(i * TAU / 5) * 8, y + Math.sin(i * TAU / 5) * 8, 6, dye)
        dot(x, y, 5, c.paper)
      }
      break
    case 'boulder':
      stoneChip(-47, -44, 94, 88)
      break
    case 'rubble-pile':
      stoneChip(-41, -34, 45, 51)
      stoneChip(-4, -42, 48, 46)
      stoneChip(5, 6, 43, 31)
      stoneChip(-30, 13, 42, 34)
      break
    case 'fallen-log':
      rect(-43, -30, 82, 60, c.wood, 9)
      mark(-41, -15, 35, -21, c.ink, 3)
      mark(-38, 3, 32, -1, c.lightWood, 3)
      mark(-41, 20, 34, 15, c.ink, 2.5)
      oval(35, 1, 13, 29, c.lightWood)
      oval(36, 1, 7, 17, c.wood)
      break
    case 'tent':
      polygon([[-43, -39], [41, -39], [45, 33], [-45, 33]], dye)
      polygon([[0, -40], [41, -39], [45, 33], [0, 33]], c.lightWood)
      polygon([[-14, 32], [0, 9], [15, 32]], c.ink)
      for (const [x, y] of [[-43, -39], [41, -39], [45, 33], [-45, 33]]) {
        mark(x, y, Math.sign(x) * 49, Math.sign(y) * 49, c.softInk, 2.5)
      }
      break
    case 'campfire':
    case 'brazier':
      if (prop.category === 'campfire') {
        oval(0, 0, 43, 42, c.ink)
        for (let i = 0; i < 10; i++) oval(Math.sin(i * TAU / 10) * 38, Math.cos(i * TAU / 10) * 37, 8, 8, c.stone)
        mark(-23, -17, 21, 22, c.wood, 7)
        mark(25, -15, -23, 20, c.wood, 7)
      } else {
        oval(0, 0, 44, 43, c.metal)
        oval(0, 0, 34, 34, c.ink)
      }
      flames(22)
      for (const [x, y] of [[-23, -12], [21, -19], [18, 21]]) dot(x, y, 3, ember)
      break
    case 'trail-sign':
      rect(-7, -44, 14, 88, c.wood)
      polygon([[-44, -28], [26, -28], [46, -10], [26, 7], [-44, 7]], c.lightWood)
      mark(-32, -11, 23, -11)
      break
    case 'map-roll':
      rect(-43, -29, 86, 58, c.paper, 7)
      oval(39, 0, 8, 28, c.lightWood)
      oval(-37, 0, 8, 28, c.wood)
      mark(-20, -9, 16, -11)
      mark(-15, 10, 25, 8)
      break
    case 'bridge-rail':
      rect(-49, -13, 98, 26, c.wood, 1)
      mark(-48, -4, 48, -4, c.lightWood, 4)
      for (const x of [-38, 0, 38]) rect(x - 6, -28, 12, 56, c.lightWood, 2)
      break
    case 'sarcophagus':
    case 'grave-slab':
      rect(-45, -47, 90, 94, c.stone, 8)
      polygon([[-24, -42], [24, -42], [37, -21], [31, 24], [23, 41], [-23, 41], [-32, 24], [-37, -21]], c.lightWood)
      if (prop.category === 'sarcophagus') {
        oval(0, -20, 10, 10, c.stone)
        polygon([[-16, -7], [16, -7], [12, 29], [-12, 29]], c.stone)
        mark(-11, 5, 9, 15)
        mark(11, 5, -9, 15)
      } else {
        mark(-14, -15, 14, -15)
        mark(0, -25, 0, 20)
      }
      break
    case 'broken-statue':
      rect(-43, -42, 86, 84, c.stone, 9)
      rect(-33, -34, 66, 66, c.lightWood, 10)
      polygon([[-20, 24], [-25, 3], [-18, -17], [2, -21], [11, -10], [23, -14], [22, 23]], c.stone)
      oval(19, -24, 11, 10, c.stone)
      mark(-5, -18, 3, -4)
      mark(3, -4, -7, 4)
      break
    case 'stone-altar':
      rect(-46, -43, 92, 86, c.stone, 6)
      rect(-39, -34, 78, 67, c.lightWood, 4)
      polygon([[0, -22], [21, 0], [0, 22], [-21, 0]], c.stone)
      oval(0, 0, 9, 9, c.ink)
      break
    case 'candle-cluster':
      for (const [x, y, r] of [[-22, -17, 15], [18, -15, 12], [3, 23, 17]]) {
        oval(x, y, r, r, c.paper)
        dot(x, y, r * 0.43, ember)
        dot(x, y, r * 0.16, c.ink)
      }
      break
    case 'column-base':
      rect(-44, -45, 88, 90, c.stone, 5)
      oval(0, 0, 37, 37, c.lightWood)
      oval(0, 0, 26, 26, c.stone)
      mark(-15, 2, 2, 8)
      mark(2, 8, 10, 21)
      break
    case 'fallen-column':
      polygon([[-45, -34], [30, -34], [46, -16], [36, -3], [46, 10], [30, 34], [-45, 34]], c.stone)
      for (const y of [-20, 0, 20]) mark(-37, y, 30, y, c.paper, 2.5)
      oval(-40, 0, 9, 34, c.lightWood)
      break
    case 'iron-cage':
      rect(-44, -44, 88, 88, c.stone, 4)
      for (const x of [-43, -22, 0, 22, 43]) mark(x, -44, x, 44, c.metal, 4)
      for (const y of [-44, 0, 44]) mark(-44, y, 44, y, c.metal, 3.5)
      break
    case 'chain-ring':
      for (const [x, y, angle] of [[-25, 20, -0.7], [0, 0, -0.7], [25, -20, -0.7]]) {
        ctx.strokeStyle = c.metal
        ctx.lineWidth = 6
        ctx.beginPath()
        ctx.ellipse(x, y, 20, 10, angle, 0, TAU)
        ctx.stroke()
      }
      break
    case 'generic':
      rect(-42, -41, 84, 82, c.wood, 8)
      rect(-33, -33, 66, 66, c.lightWood, 6)
      break
  }
}

export const propLayerOrder2D: Readonly<Record<PropV2['layer'], number>> = { ground: 0, object: 1, canopy: 2 }

function propFootprint(prop: PropAppearance2D): { width: number; depth: number } {
  const scale = prop.scale ?? 1
  return { width: prop.sizeMm.width * scale, depth: prop.sizeMm.depth * scale }
}

function drawPropShadow(ctx: Context, prop: PropV2, view: WorldViewV2): void {
  const { width, depth } = propFootprint(prop)
  const angle = view.environment.sunAzimuthDeg * DEG
  const sunHeight = Math.max(0.22, Math.sin(view.environment.sunElevationDeg * DEG))
  const offset = Math.min(850, (70 + Math.max(0, prop.elevationMm) * 0.20 + prop.sizeMm.height * 0.14) / sunHeight)
  ctx.save()
  ctx.translate(prop.positionMm.x - Math.sin(angle) * offset, prop.positionMm.y + Math.cos(angle) * offset)
  ctx.rotate(prop.rotationDeg * DEG)
  ctx.scale(width * 0.69, depth * 0.69)
  const shadow = ctx.createRadialGradient(0, 0, 0.27, 0, 0, 1)
  shadow.addColorStop(0, prop.isDecoration ? 'rgba(26, 22, 20, 0.23)' : 'rgba(27, 24, 20, 0.43)')
  shadow.addColorStop(0.65, 'rgba(27, 24, 20, 0.23)')
  shadow.addColorStop(1, 'rgba(27, 24, 20, 0)')
  ctx.fillStyle = shadow
  ctx.fillRect(-1, -1, 2, 2)
  ctx.restore()
}

function drawableThumbnail(image: HTMLImageElement | HTMLCanvasElement | undefined): image is HTMLImageElement | HTMLCanvasElement {
  if (!image) return false
  return 'naturalWidth' in image ? image.complete && image.naturalWidth > 0 : image.width > 0 && image.height > 0
}

function paintProp(ctx: Context, prop: PropAppearance2D, style: ArtStyle2D, width: number, depth: number,
  image?: HTMLImageElement | HTMLCanvasElement): void {
  if (drawableThumbnail(image)) {
    ctx.save()
    if (style === 'lineArt') ctx.filter = 'grayscale(1) contrast(1.2)'
    ctx.drawImage(image, -width / 2, -depth / 2, width, depth)
    ctx.restore()
  } else {
    ctx.save()
    ctx.scale(width / 100, depth / 100)
    drawPropSymbol(ctx, prop, style)
    ctx.restore()
  }
}

function drawProp(ctx: Context, prop: PropV2, view: WorldViewV2, opts: Render2DOptions, selected: boolean, pixel: number,
  image?: HTMLImageElement): void {
  const style = view.environment.artStyle2D
  const { width, depth } = propFootprint(prop)
  if (style !== 'lineArt') drawPropShadow(ctx, prop, view)
  ctx.save()
  ctx.translate(prop.positionMm.x, prop.positionMm.y)
  ctx.rotate(prop.rotationDeg * DEG)
  paintProp(ctx, prop, style, width, depth, image ?? opts.bakedPropThumbnails?.get(prop.id))
  if (selected || prop.id === opts.hoveredId) {
    const gap = pixel * 3
    const top = -depth / 2 - gap
    ctx.strokeStyle = selected ? SELECTION : '#f6e9cf'
    ctx.lineWidth = (selected ? 2 : 1.25) * pixel
    ctx.beginPath()
    ctx.roundRect(-width / 2 - gap, top, width + gap * 2, depth + gap * 2, pixel * 3)
    ctx.stroke()
    if (prop.id === opts.selectedId || prop.id === opts.selectedItem?.id) {
      line(ctx, 0, top, 0, top - 9 * pixel)
      circle(ctx, 0, top - 10 * pixel, 3.3 * pixel)
      ctx.fillStyle = SELECTION
      ctx.fill()
      ctx.lineWidth = pixel
      ctx.strokeStyle = '#412e1c'
      ctx.stroke()
    }
  }
  ctx.restore()
}

interface WallSpan {
  wall: WallV2
  angle: number
  bands: [number, number][]
  openings: OpeningV2[]
}

function wallSpan(wall: WallV2): WallSpan | null {
  const dx = wall.endMm.x - wall.startMm.x
  const dy = wall.endMm.y - wall.startMm.y
  const length = Math.hypot(dx, dy)
  if (!length) return null
  const openings = [...wall.openings].sort((a, b) => (a.centerOffsetMm - a.widthMm / 2) - (b.centerOffsetMm - b.widthMm / 2))
  let end = 0
  const bands: WallSpan['bands'] = []
  for (const opening of openings) {
    const start = Math.max(0, opening.centerOffsetMm - opening.widthMm / 2)
    if (start > end) bands.push([end, Math.min(start, length)])
    end = Math.max(end, opening.centerOffsetMm + opening.widthMm / 2)
  }
  if (end < length) bands.push([end, length])
  return { wall, angle: Math.atan2(dy, dx), bands, openings }
}

function drawOpening(ctx: Context, opening: OpeningV2, thickness: number, angle: number, view: WorldViewV2, pixel: number): void {
  const c = palettes[view.environment.artStyle2D]
  const width = opening.widthMm
  const lo = opening.centerOffsetMm - width / 2
  const hi = lo + width
  const jamb = Math.min(width / 6, Math.max(30, 1.65 * pixel))
  ctx.save()
  ctx.lineWidth = pixel
  ctx.strokeStyle = c.ink
  ctx.fillStyle = opening.kind === 'window' ? c.stone : c.wood
  for (const x of [lo, hi - jamb]) {
    ctx.fillRect(x, -thickness / 2, jamb, thickness)
    ctx.strokeRect(x, -thickness / 2, jamb, thickness)
  }
  if (opening.kind === 'window') {
    const gap = width - jamb * 2
    const sill = thickness * 0.7
    ctx.fillStyle = c.paper
    ctx.fillRect(lo + jamb, -sill / 2, gap, sill)
    ctx.strokeRect(lo + jamb, -sill / 2, gap, sill)
    const { timeOfDay, artStyle2D } = view.environment
    const warm = timeOfDay === 'dusk' || timeOfDay === 'night'
    ctx.strokeStyle = warm && artStyle2D !== 'lineArt' ? '#e8bb75' : c.glass
    ctx.lineWidth = Math.min(sill * 0.2, 1.8 * pixel)
    for (const y of [-sill / 4, sill / 4]) line(ctx, lo + jamb, y, hi - jamb, y)
    ctx.strokeStyle = c.softInk
    ctx.lineWidth = 0.85 * pixel
    line(ctx, opening.centerOffsetMm, -sill / 2, opening.centerOffsetMm, sill / 2)
  } else {
    const swing = opening.state === 'open' ? 72 * DEG : 0
    const length = width - jamb
    const leafThickness = Math.min(thickness * 0.68, Math.max(32, 3.2 * pixel))
    if (swing) {
      ctx.strokeStyle = c.softInk
      ctx.lineWidth = 0.9 * pixel
      ctx.globalAlpha = 0.72
      ctx.beginPath()
      ctx.arc(lo + jamb / 2, 0, length, 0, swing)
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    ctx.save()
    ctx.translate(lo + jamb / 2, 0)
    ctx.rotate(swing)
    ctx.fillStyle = c.lightWood
    ctx.strokeStyle = c.ink
    ctx.lineWidth = 1.1 * pixel
    ctx.fillRect(0, -leafThickness / 2, length, leafThickness)
    ctx.strokeRect(0, -leafThickness / 2, length, leafThickness)
    ctx.fillStyle = c.ink
    circle(ctx, length - Math.min(length / 4, 60), 0, Math.min(leafThickness / 4, 1.45 * pixel))
    ctx.fill()
    ctx.restore()
  }
  if (opening.secret && view.audience === 'gm') {
    ctx.strokeStyle = '#eeb460'
    ctx.lineWidth = 1.9 * pixel
    ctx.setLineDash([4 * pixel, 3 * pixel])
    ctx.strokeRect(lo, -thickness / 2 - 2 * pixel, width, thickness + 4 * pixel)
    ctx.setLineDash([])
    ctx.translate(opening.centerOffsetMm, -thickness / 2 - 12 * pixel)
    ctx.rotate(-angle)
    tag(ctx, { x: 0, y: 0 }, 'S', pixel, '#eeb460', '#432b1c')
  }
  ctx.restore()
}

function drawWalls(ctx: Context, spans: WallSpan[], view: WorldViewV2, pixel: number): void {
  const style = view.environment.artStyle2D
  const c = palettes[style]
  if (style !== 'lineArt') {
    ctx.save()
    ctx.fillStyle = 'rgba(28, 24, 22, 0.26)'
    ctx.translate(pixel * 2, pixel * 3)
    for (const { wall, angle, bands } of spans) {
      ctx.save()
      ctx.translate(wall.startMm.x, wall.startMm.y)
      ctx.rotate(angle)
      for (const [lo, hi] of bands) ctx.fillRect(lo, -wall.thicknessMm / 2, hi - lo, wall.thicknessMm)
      ctx.restore()
    }
    ctx.restore()
  }
  const hatch = style === 'lineArt' ? materialTile('wall-hatch', style) : undefined
  for (const { wall, angle, bands, openings } of spans) {
    const half = wall.thicknessMm / 2
    const wood = wall.style === 'timber-cabin' || wall.style === 'plaster-timber'
    const paint = hatch ? (pattern(ctx, hatch, TILE_PX) ?? c.stone)
      : materialPaint(ctx, wood ? 'wood-floor' : wall.style === 'ruins-stone' ? 'basalt-floor' : 'stone-floor', style)
    ctx.save()
    ctx.translate(wall.startMm.x, wall.startMm.y)
    ctx.rotate(angle)
    for (const [lo, hi] of bands) {
      ctx.fillStyle = paint
      ctx.fillRect(lo, -half, hi - lo, half * 2)
      ctx.strokeStyle = c.ink
      ctx.lineWidth = 1.35 * pixel
      ctx.strokeRect(lo, -half, hi - lo, half * 2)
      if (wall.thicknessMm > 3 * pixel) {
        ctx.strokeStyle = c.paper
        ctx.globalAlpha = 0.48
        ctx.lineWidth = 0.85 * pixel
        line(ctx, lo + pixel, -half + 1.3 * pixel, hi - pixel, -half + 1.3 * pixel)
        ctx.globalAlpha = 1
      }
      if (style === 'handDrawn') {
        ctx.strokeStyle = c.softInk
        ctx.globalAlpha = 0.42
        ctx.lineWidth = 0.8 * pixel
        organicOutline(ctx, [{ x: lo, y: -half }, { x: hi, y: -half }, { x: hi, y: half }, { x: lo, y: half }], pixel * 1.3)
        ctx.globalAlpha = 1
      }
    }
    for (const opening of openings) drawOpening(ctx, opening, wall.thicknessMm, angle, view, pixel)
    ctx.restore()
  }
}

const defaultGlows: Partial<Record<PropCategory, PropGlowV2>> = {
  lantern: { color: '#f9be72', radiusMm: 1850, intensity: 0.7 },
  campfire: { color: '#ff9949', radiusMm: 2600, intensity: 1.1 },
  'candle-cluster': { color: '#ffd58b', radiusMm: 1050, intensity: 0.52 },
  brazier: { color: '#ffad59', radiusMm: 1800, intensity: 0.85 },
}

function drawLight(ctx: Context, center: PointMm, glow: PropGlowV2, strength: number): void {
  const radius = glow.radiusMm
  if (!(radius > 0 && glow.intensity > 0)) return
  const gradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius)
  try {
    gradient.addColorStop(0, glow.color)
    gradient.addColorStop(0.42, glow.color)
  } catch {
    gradient.addColorStop(0, '#ffb363')
    gradient.addColorStop(0.42, '#ffb363')
  }
  gradient.addColorStop(1, 'transparent')
  ctx.globalAlpha = Math.min(0.42, (1 - Math.exp(-glow.intensity * 0.45)) * strength * 0.65)
  ctx.fillStyle = gradient
  ctx.fillRect(center.x - radius, center.y - radius, radius * 2, radius * 2)
}

function drawAtmosphere(ctx: Context, view: WorldViewV2, props: PropV2[], visible: BoundsMm, transparent: boolean): void {
  const { timeOfDay, artStyle2D } = view.environment
  if (artStyle2D === 'lineArt') {
    ctx.save()
    ctx.strokeStyle = palettes.lineArt.softInk
    ctx.lineWidth = 25
    for (const light of view.lights) {
      if (maskedForPlayer(view, light.positionMm) || !nearBounds(light.positionMm, visible, 95)) continue
      circle(ctx, light.positionMm.x, light.positionMm.y, 85)
      ctx.stroke()
    }
    ctx.restore()
    return
  }
  ctx.save()
  if (transparent) ctx.globalCompositeOperation = 'source-atop'
  if (timeOfDay !== 'noon') {
    ctx.fillStyle = { dusk: 'rgba(91, 67, 99, 0.20)', dawn: 'rgba(195, 131, 89, 0.13)', night: 'rgba(30, 48, 89, 0.45)' }[timeOfDay]
    ctx.fillRect(visible.x, visible.y, visible.width, visible.height)
  }
  if (artStyle2D === 'handDrawn' || artStyle2D === 'tea') {
    const { x, y, width, height } = view.boundsMm
    ctx.save()
    ctx.translate(x + width / 2, y + height / 2)
    ctx.scale(width / 2, height / 2)
    const vignette = ctx.createRadialGradient(0, 0, 0.4, 0, 0, 1.4)
    vignette.addColorStop(0, 'rgba(111, 70, 35, 0)')
    vignette.addColorStop(0.68, 'rgba(111, 70, 35, 0.035)')
    vignette.addColorStop(1, artStyle2D === 'tea' ? 'rgba(125, 78, 32, 0.23)' : 'rgba(111, 70, 35, 0.16)')
    ctx.fillStyle = vignette
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  const strength = { dawn: 0.48, noon: 0.28, dusk: 0.68, night: 0.85 }[timeOfDay]
  if (!transparent) ctx.globalCompositeOperation = artStyle2D === 'original' ? 'screen' : 'source-over'
  for (const light of view.lights) {
    if (!maskedForPlayer(view, light.positionMm) && nearBounds(light.positionMm, visible, light.radiusMm)) {
      drawLight(ctx, light.positionMm, light, strength)
    }
  }
  for (const prop of props) {
    const glow = prop.glow === undefined ? defaultGlows[prop.category] : prop.glow
    if (glow && nearBounds(prop.positionMm, visible, glow.radiusMm)) drawLight(ctx, prop.positionMm, glow, strength)
  }
  ctx.restore()
}

function traceMask(ctx: Context, mask: ResolvedMaskPolygonV2): void {
  trace(ctx, mask.outerMm, true)
  for (const hole of mask.holesMm) trace(ctx, hole, true)
}

export { pointInResolvedMask as pointInPrivacyMask2D }

export function maskedForPlayer(view: WorldViewV2, point: PointMm): boolean {
  return view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, point))
}

function drawMasks(ctx: Context, view: WorldViewV2, visible: BoundsMm, pixel: number): void {
  ctx.save()
  for (const mask of view.privacyMasks) {
    ctx.beginPath()
    traceMask(ctx, mask)
    ctx.fillStyle = view.audience === 'player' ? '#14161a' : 'rgba(175, 118, 224, 0.24)'
    ctx.fill('evenodd')
    if (view.audience === 'player') continue
    ctx.save()
    ctx.clip('evenodd')
    ctx.strokeStyle = 'rgba(215, 165, 99, 0.38)'
    ctx.lineWidth = pixel
    ctx.beginPath()
    const step = 10 * pixel
    const offset = Math.floor((visible.x + visible.y) / step) * step
    for (let x = offset - visible.y; x < visible.x + visible.width + visible.height; x += step) {
      ctx.moveTo(x, visible.y)
      ctx.lineTo(x - visible.height, visible.y + visible.height)
    }
    ctx.stroke()
    ctx.restore()
    ctx.beginPath()
    traceMask(ctx, mask)
    ctx.strokeStyle = '#b78bd1'
    ctx.lineWidth = 1.5 * pixel
    ctx.setLineDash([5 * pixel, 4 * pixel])
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.restore()
}

function tag(ctx: Context, position: PointMm, text: string, pixel: number, fill: string, ink: string): void {
  ctx.save()
  ctx.font = `600 ${11 * pixel}px system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const width = Math.min(ctx.measureText(text).width, 210 * pixel) + 14 * pixel
  ctx.beginPath()
  ctx.roundRect(position.x - width / 2, position.y - 9 * pixel, width, 18 * pixel, 8 * pixel)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = 0.8 * pixel
  ctx.stroke()
  ctx.fillStyle = ink
  ctx.fillText(text, position.x, position.y + pixel * 0.25, width - 10 * pixel)
  ctx.restore()
}

function pin(ctx: Context, position: PointMm, pixel: number, fill: string, ink: string): void {
  ctx.fillStyle = fill
  ctx.strokeStyle = ink
  ctx.lineWidth = pixel
  ctx.beginPath()
  ctx.moveTo(position.x, position.y + 5 * pixel)
  ctx.arc(position.x, position.y - pixel, 3.7 * pixel, Math.PI * 0.82, Math.PI * 2.18)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
}

function drawNotes(ctx: Context, view: WorldViewV2, selectedIds: ReadonlySet<Id>, visible: BoundsMm, pixel: number): void {
  if (!view.notes.length) return
  const c = palettes[view.environment.artStyle2D]
  ctx.save()
  if (view.audience === 'player') {
    // Intersect the visible complement of each mask so labels cannot draw over opaque coverage.
    for (const mask of view.privacyMasks) {
      ctx.beginPath()
      const { x, y, width, height } = view.boundsMm
      ctx.rect(x, y, width, height)
      traceMask(ctx, mask)
      ctx.clip('evenodd')
    }
  }
  for (const note of view.notes) {
    if (maskedForPlayer(view, note.positionMm) || !nearBounds(note.positionMm, visible, 120 * pixel)) continue
    const { x, y } = note.positionMm
    const selected = selectedIds.has(note.id)
    const fill = note.visibility === 'gm' || selected ? SELECTION : c.paper
    if (selected) {
      circle(ctx, x, y, 10 * pixel)
      ctx.strokeStyle = SELECTION
      ctx.lineWidth = 1.5 * pixel
      ctx.stroke()
    }
    const label = (note.title?.trim() || note.text.trim()).split(/\r?\n/, 1)[0].slice(0, 88)
    if (note.kind !== 'label') pin(ctx, note.positionMm, pixel, fill, c.ink)
    if (label) tag(ctx, { x, y: y - (note.kind === 'label' ? 0 : 15 * pixel) }, label, pixel, fill, c.ink)
  }
  ctx.restore()
}

function lengthLabel(length: number): string {
  return length < 1000 ? `${Math.round(length)} mm` : `${metres(length)} m`
}

function metres(length: number): string {
  return String(Number((length / 1000).toFixed(3)))
}

function drawWarnings(ctx: Context, warnings: NonNullable<Render2DOptions['clearanceWarnings']>, pixel: number): void {
  ctx.save()
  for (const { positionMm: { x, y }, measuredMm, requiredMm, reason } of warnings) {
    const radius = 17 * pixel
    const halo = ctx.createRadialGradient(x, y, 2 * pixel, x, y, radius)
    halo.addColorStop(0, 'rgba(255, 187, 88, 0.53)')
    halo.addColorStop(1, 'rgba(255, 187, 88, 0)')
    ctx.fillStyle = halo
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
    ctx.fillStyle = '#a35c29'
    circle(ctx, x, y, 2.6 * pixel)
    ctx.fill()
    const measurement = `${lengthLabel(measuredMm)} / ${lengthLabel(requiredMm)}`
    const detail = reason.trim().slice(0, 34)
    const label = detail ? `${measurement} · ${detail}` : measurement
    tag(ctx, { x, y: y + 21 * pixel }, label, pixel, '#f2cf94', '#573823')
  }
  ctx.restore()
}

function drawSightlines(ctx: Context, segments: [PointMm, PointMm][], pixel: number): void {
  if (!segments.length) return
  ctx.save()
  ctx.strokeStyle = '#ffbc42'
  ctx.fillStyle = '#ff66b5'
  ctx.lineWidth = 2 * pixel
  ctx.setLineDash([6 * pixel, 4 * pixel])
  for (const [a, b] of segments) {
    line(ctx, a.x, a.y, b.x, b.y)
    for (const point of [a, b]) {
      circle(ctx, point.x, point.y, 3 * pixel)
      ctx.fill()
    }
  }
  ctx.restore()
}

const terrainBrushColors: Record<TerrainBrushMode, string> = {
  raise: '#dd9735', lower: '#698ebd', smooth: '#77a981', flatten: '#9e7ac4',
}

function drawPreview(ctx: Context, preview: PreviewOverlay2D, style: ArtStyle2D, pixel: number, image?: HTMLImageElement): void {
  const ink = '#adf1e4'
  let label: { position: PointMm; text: string } | undefined
  ctx.save()
  ctx.strokeStyle = ink
  ctx.fillStyle = 'rgba(101, 214, 192, 0.22)'
  ctx.lineWidth = 2 * pixel
  ctx.setLineDash([6 * pixel, 4 * pixel])
  switch (preview.kind) {
    case 'sightline':
      drawSightlines(ctx, [[preview.startMm, preview.endMm]], pixel)
      break
    case 'rect': {
      const x = Math.min(preview.startMm.x, preview.endMm.x)
      const y = Math.min(preview.startMm.y, preview.endMm.y)
      const w = Math.abs(preview.startMm.x - preview.endMm.x)
      const h = Math.abs(preview.startMm.y - preview.endMm.y)
      ctx.fillRect(x, y, w, h)
      ctx.strokeRect(x, y, w, h)
      label = { position: { x: x + w / 2, y: y - 14 * pixel }, text: `${metres(w)} × ${metres(h)} m` }
      break
    }
    case 'line':
    case 'polyline':
    case 'polygon': {
      const points = preview.kind === 'line' ? [preview.startMm, preview.endMm] : preview.pointsMm
      if (!points.length) break
      ctx.beginPath()
      trace(ctx, points, preview.kind === 'polygon')
      if (preview.kind === 'polygon') ctx.fill()
      if (preview.widthMm && preview.kind !== 'polygon') {
        ctx.save()
        ctx.strokeStyle = ctx.fillStyle
        ctx.setLineDash([])
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.lineWidth = preview.widthMm
        ctx.stroke()
        ctx.restore()
      }
      ctx.stroke()
      for (const point of points) {
        circle(ctx, point.x, point.y, 2.6 * pixel)
        ctx.save()
        ctx.fillStyle = ink
        ctx.fill()
        ctx.restore()
      }
      let distance = 0
      for (let i = 1; i < points.length; i++) distance += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
      const end = points[points.length - 1]
      if (preview.kind === 'polygon' && points.length > 2) distance += Math.hypot(end.x - points[0].x, end.y - points[0].y)
      if (distance > 0) label = { position: { x: end.x, y: end.y - 14 * pixel }, text: lengthLabel(distance) }
      break
    }
    case 'wallSnap': {
      const half = preview.widthMm / 2
      ctx.save()
      ctx.translate(preview.pointMm.x, preview.pointMm.y)
      ctx.rotate(preview.angleRad)
      ctx.fillRect(-half, -5 * pixel, 2 * half, 10 * pixel)
      ctx.strokeRect(-half, -5 * pixel, 2 * half, 10 * pixel)
      if (preview.opening === 'door') {
        ctx.beginPath()
        ctx.arc(-half, 0, 2 * half, 0, 72 * DEG)
        ctx.stroke()
      } else {
        line(ctx, -half, -2 * pixel, half, -2 * pixel)
        line(ctx, -half, 2 * pixel, half, 2 * pixel)
      }
      ctx.restore()
      label = { position: { x: preview.pointMm.x, y: preview.pointMm.y - 18 * pixel }, text: lengthLabel(preview.widthMm) }
      break
    }
    case 'prop': {
      const { prop } = preview
      const { width, depth } = propFootprint(prop)
      ctx.translate(prop.positionMm.x, prop.positionMm.y)
      ctx.rotate(prop.rotationDeg * DEG)
      ctx.save()
      ctx.globalAlpha = 0.62
      ctx.setLineDash([])
      paintProp(ctx, prop, style, width, depth, image)
      ctx.restore()
      ctx.strokeRect(-width / 2, -depth / 2, width, depth)
      tag(ctx, { x: 0, y: -depth / 2 - 13 * pixel }, `${metres(width)} × ${metres(depth)} m · ${Math.round(prop.rotationDeg)}°`, pixel, '#183c39', ink)
      break
    }
    case 'light':
      circle(ctx, preview.pointMm.x, preview.pointMm.y, preview.radiusMm)
      ctx.fill()
      ctx.stroke()
      pin(ctx, preview.pointMm, pixel, '#f8c980', '#402d20')
      label = { position: { x: preview.pointMm.x, y: preview.pointMm.y - 15 * pixel }, text: lengthLabel(preview.radiusMm) }
      break
    case 'note':
      ctx.setLineDash([])
      pin(ctx, preview.pointMm, pixel, ink, '#183c39')
      break
    case 'terrainBrush':
      ctx.setLineDash([])
      ctx.fillStyle = ctx.strokeStyle = terrainBrushColors[preview.mode]
      ctx.lineWidth = 1.5 * pixel
      circle(ctx, preview.pointMm.x, preview.pointMm.y, preview.radiusMm)
      ctx.globalAlpha = 0.18
      ctx.fill()
      ctx.globalAlpha = 0.94
      ctx.stroke()
      break
  }
  ctx.setLineDash([])
  if (label) tag(ctx, label.position, label.text, pixel, '#183c39', ink)
  ctx.restore()
}

function nearBounds(point: PointMm, bounds: BoundsMm, margin: number): boolean {
  return point.x >= bounds.x - margin && point.x <= bounds.x + bounds.width + margin
    && point.y >= bounds.y - margin && point.y <= bounds.y + bounds.height + margin
}

function intersectsBounds(points: readonly PointMm[], bounds: BoundsMm, margin: number): boolean {
  let left = Infinity
  let right = -Infinity
  let top = Infinity
  let bottom = -Infinity
  for (const point of points) {
    left = Math.min(left, point.x)
    right = Math.max(right, point.x)
    top = Math.min(top, point.y)
    bottom = Math.max(bottom, point.y)
  }
  return left <= bounds.x + bounds.width + margin && right >= bounds.x - margin
    && top <= bounds.y + bounds.height + margin && bottom >= bounds.y - margin
}

function drawHighlights(ctx: Context, view: WorldViewV2, selectedIds: ReadonlySet<Id>, hoveredId: Id | null | undefined, pixel: number): void {
  const ids = new Set(selectedIds)
  if (hoveredId) ids.add(hoveredId)
  if (!ids.size) return
  for (const prop of view.props) ids.delete(prop.id)
  for (const note of view.notes) ids.delete(note.id)
  ctx.save()
  for (const light of view.lights) {
    if (!ids.delete(light.id) || maskedForPlayer(view, light.positionMm)) continue
    ctx.strokeStyle = selectedIds.has(light.id) ? SELECTION : '#f6e9cf'
    ctx.lineWidth = (selectedIds.has(light.id) ? 1.8 : 1.15) * pixel
    ctx.setLineDash([5 * pixel, 3 * pixel])
    circle(ctx, light.positionMm.x, light.positionMm.y, Math.max(7 * pixel, light.radiusMm))
    ctx.stroke()
  }
  ctx.restore()
  for (const id of ids) {
    const room = view.rooms.find(room => room.id === id)
    const area = view.terrainAreas.find(area => area.id === id)
    const polygon = room?.polygonMm ?? area?.polygonMm
    const path = view.paths.find(path => path.id === id)
    const wall = view.walls.find(wall => wall.id === id || wall.openings.some(opening => opening.id === id))
    const mask = view.audience === 'gm' ? view.privacyMasks.find(mask => mask.id === id) : undefined
    if (!polygon && !path && !wall && !mask) continue
    ctx.save()
    ctx.strokeStyle = selectedIds.has(id) ? SELECTION : '#f6e9cf'
    ctx.lineWidth = (selectedIds.has(id) ? 1.8 : 1.15) * pixel
    ctx.setLineDash([5 * pixel, 3 * pixel])
    ctx.beginPath()
    if (polygon) trace(ctx, polygon, true)
    else if (path) trace(ctx, path.centerlineMm)
    else if (wall) {
      const dx = wall.endMm.x - wall.startMm.x
      const dy = wall.endMm.y - wall.startMm.y
      ctx.translate(wall.startMm.x, wall.startMm.y)
      ctx.rotate(Math.atan2(dy, dx))
      const opening = wall.openings.find(opening => opening.id === id)
      const start = opening ? opening.centerOffsetMm - opening.widthMm / 2 : 0
      const width = opening?.widthMm ?? Math.hypot(dx, dy)
      ctx.rect(start, -wall.thicknessMm / 2, width, wall.thicknessMm)
    } else if (mask) traceMask(ctx, mask)
    ctx.stroke()
    ctx.restore()
  }
}

function visibleBoardRect(bounds: BoundsMm, viewport: Viewport2D, pixel: number): BoundsMm {
  const halfW = viewport.widthPx * pixel / 2
  const halfH = viewport.heightPx * pixel / 2
  const x = Math.max(bounds.x, viewport.centerMm.x - halfW)
  const y = Math.max(bounds.y, viewport.centerMm.y - halfH)
  return {
    x,
    y,
    width: Math.min(bounds.x + bounds.width, viewport.centerMm.x + halfW) - x,
    height: Math.min(bounds.y + bounds.height, viewport.centerMm.y + halfH) - y,
  }
}

function drawBackdrop(ctx: Context, viewport: Viewport2D, style: ArtStyle2D): void {
  let paint: string | CanvasGradient = palettes[style].table
  if (style === 'original') {
    const wash = ctx.createLinearGradient(0, 0, viewport.widthPx * 0.75, viewport.heightPx)
    wash.addColorStop(0, '#38382f')
    wash.addColorStop(0.55, paint)
    wash.addColorStop(1, '#1b2020')
    paint = wash
  }
  ctx.fillStyle = paint
  ctx.fillRect(0, 0, viewport.widthPx, viewport.heightPx)
}

/** The GM canvas and its hit tests share the same workspace visibility. */
export function visibleLayerView2D(view: WorldViewV2): WorldViewV2 {
  const layers = view.layers
  if (view.audience !== 'gm' || !layers?.some(layer => !layer.visible)) return view
  const visible = (entity: { layerId?: Id }) => !isLayerHidden(layers, entity.layerId)
  return { ...view, layers: layers.filter(layer => layer.visible), rooms: view.rooms.filter(visible), walls: view.walls.filter(visible),
    terrainAreas: view.terrainAreas.filter(visible), paths: view.paths.filter(visible), props: view.props.filter(visible),
    lights: view.lights.filter(visible), notes: view.notes.filter(visible) }
}

export function renderWorldView2D(ctx: CanvasRenderingContext2D, source: WorldViewV2, viewport: Viewport2D,
  options: Render2DOptions = {}, textureCache: TextureCache2D = defaultTextureCache): void {
  const { centerMm, zoomPxPerM, widthPx, heightPx } = viewport
  if (![zoomPxPerM, widthPx, heightPx].every(value => Number.isFinite(value) && value > 0)) return
  const pixel = 1000 / zoomPxPerM
  const drawers = options.overlayDrawers
  const cssToBitmap = drawers?.length ? ctx.getTransform() : undefined
  const view = visibleLayerView2D(source)
  const style = view.environment.artStyle2D
  const palette = palettes[style]
  const bounds = view.boundsMm
  const visible = visibleBoardRect(bounds, viewport, pixel)
  const transparent = options.transparentBackground === true
  const texture = (id: Id | undefined) => id !== undefined && style !== 'lineArt' ? textureCache.get(view.assets[id]) : undefined
  const selectedIds = new Set(options.selectedItems?.map(item => item.id))
  if (options.selectedId) selectedIds.add(options.selectedId)
  if (options.selectedItem) selectedIds.add(options.selectedItem.id)

  ctx.save()
  try {
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.setLineDash([])
    ctx.lineJoin = 'round'
    ctx.lineCap = 'butt'
    ctx.filter = 'none'
    ctx.shadowColor = 'transparent'
    ctx.shadowBlur = 0
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = 0
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.clearRect(0, 0, widthPx, heightPx)
    if (!transparent) drawBackdrop(ctx, viewport, style)
    ctx.translate(widthPx / 2, heightPx / 2)
    ctx.scale(1 / pixel, 1 / pixel)
    ctx.translate(-centerMm.x, -centerMm.y)
    if (!transparent) {
      ctx.fillStyle = palette.board
      ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height)
      ctx.strokeStyle = palette.frame
      ctx.lineWidth = 2.6 * pixel
      ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height)
    }
    if (visible.width <= 0 || visible.height <= 0) return
    ctx.beginPath()
    ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height)
    ctx.clip()

    const underlay = view.floor.underlay
    if (underlay) {
      const image = textureCache.get(view.assets[underlay.assetId])
      if (image) {
        const { x, y, width, height } = underlay.boundsMm
        ctx.save()
        ctx.globalAlpha = underlay.opacity
        ctx.drawImage(image, x, y, width, height)
        ctx.restore()
      }
    }
    const terrain = view.terrainAreas.filter(area => intersectsBounds(area.polygonMm, visible, Math.max(330, 2 * pixel)))
      .sort((a, b) => a.priority - b.priority)
    for (const area of terrain) drawTerrain(ctx, area, style, pixel, texture(area.textureAssetId))
    drawHeightfield(ctx, view.floor.heightfield, style, visible, pixel)
    const paths = view.paths.filter(path => intersectsBounds(path.centerlineMm, visible,
      (path.kind === 'stairs' || path.kind === 'ramp' ? path.widthMm : path.widthMm / 2) + 6 * pixel))
      .sort((a, b) => a.elevationMm - b.elevationMm)
    for (const path of paths) if (path.kind === 'road') drawRoad(ctx, path, style, pixel)
    for (const path of paths) if (path.kind === 'bridge') drawBridge(ctx, path, style, pixel, visible)

    const rooms = view.rooms.filter(room => intersectsBounds(room.polygonMm, visible, 5 * pixel))
      .sort((a, b) => a.elevationMm - b.elevationMm)
    for (const room of rooms) {
      ctx.save()
      ctx.beginPath()
      trace(ctx, room.polygonMm, true)
      ctx.strokeStyle = 'rgba(32, 24, 19, 0.24)'
      ctx.lineWidth = 7 * pixel
      ctx.stroke()
      fillSurface(ctx, room.floorMaterial, style, texture(room.floorTextureAssetId))
      ctx.strokeStyle = palette.softInk
      ctx.lineWidth = 1.2 * pixel
      ctx.stroke()
      ctx.restore()
    }
    for (const path of paths) if (path.kind === 'stairs' || path.kind === 'ramp') drawInclinedPath(ctx, path, style, pixel)
    if (options.showGrid ?? true) drawGrid(ctx, visible, options.gridSizeMm ?? 1000, pixel, style)

    const props = view.props.filter(prop => !maskedForPlayer(view, prop.positionMm))
      .sort((a, b) => propLayerOrder2D[a.layer] - propLayerOrder2D[b.layer] || a.elevationMm - b.elevationMm)
    for (const prop of props) {
      const { width, depth } = propFootprint(prop)
      if (nearBounds(prop.positionMm, visible, Math.hypot(width, depth) * 0.7 + 850 + 15 * pixel)) {
        drawProp(ctx, prop, view, options, selectedIds.has(prop.id), pixel, texture(prop.textureAssetId))
      }
    }
    const walls = view.walls.filter(wall => intersectsBounds([wall.startMm, wall.endMm], visible,
      wall.thicknessMm / 2 + wall.openings.reduce((width, opening) => Math.max(width, opening.widthMm), 0) + 22 * pixel))
      .map(wallSpan).filter(span => span !== null)
    drawWalls(ctx, walls, view, pixel)
    drawAtmosphere(ctx, view, props, visible, transparent)
    drawHighlights(ctx, view, selectedIds, options.hoveredId, pixel)
    if (drawers && cssToBitmap) {
      const frame = { ...viewport, centerMm: { ...centerMm } }
      const context: CanvasOverlayDrawContextV2 = { ctx, view, zoomPxPerM, worldToScreen: point => worldMmToScreen(point, frame) }
      for (const draw of drawers) {
        ctx.save()
        try {
          ctx.setTransform(cssToBitmap)
          ctx.beginPath()
          draw(context)
        } catch (error) {
          console.error('Canvas2D overlay draw failed', error)
        } finally {
          ctx.restore()
          // The current path is separate from the canvas drawing state.
          ctx.beginPath()
        }
      }
    }
    drawMasks(ctx, view, visible, pixel)
    drawNotes(ctx, view, selectedIds, visible, pixel)
    if (view.audience === 'gm') {
      const showSightlines = options.showSightlines || options.previewOverlay?.showSightlines || (selectedIds.size > 0 && props.some(prop => selectedIds.has(prop.id)))
      if (showSightlines) {
        for (const prop of props) if (prop.sightlineSegmentsMm?.length) drawSightlines(ctx, transformPropSightlinesToWorldMm(prop), pixel)
      }
      if (options.showClearanceHints && options.clearanceWarnings) drawWarnings(ctx, options.clearanceWarnings, pixel)
      const preview = options.previewOverlay
      if (preview) drawPreview(ctx, preview, style, pixel, preview.kind === 'prop' ? texture(preview.prop.textureAssetId) : undefined)
    }
    if (options.marqueeMm) {
      const { x, y, width, height } = options.marqueeMm
      ctx.save()
      ctx.fillStyle = 'rgba(93, 183, 203, 0.14)'
      ctx.strokeStyle = '#80d2de'
      ctx.lineWidth = pixel
      ctx.setLineDash([5 * pixel, 3 * pixel])
      ctx.fillRect(x, y, width, height)
      ctx.strokeRect(x, y, width, height)
      ctx.restore()
    }
  } finally {
    ctx.restore()
  }
}

export async function renderWorldView2DToCanvas(view: WorldViewV2,
  options: { longEdgePx?: number; showGrid?: boolean; transparentBackground?: boolean; pixelPerMeter?: number } = {},
): Promise<HTMLCanvasElement> {
  if (typeof document === 'undefined') throw new Error('Canvas2D export requires a browser document')
  const { x, y, width, height } = view.boundsMm
  const zoomPxPerM = options.pixelPerMeter ?? (options.longEdgePx ?? 2048) * 1000 / Math.max(width, height)
  if (![width, height, zoomPxPerM].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Canvas2D export requires positive bounds and resolution')
  }
  const widthPx = width * zoomPxPerM / 1000
  const heightPx = height * zoomPxPerM / 1000
  const canvas = document.createElement('canvas')
  const bitmapWidth = Math.max(1, Math.round(widthPx))
  const bitmapHeight = Math.max(1, Math.round(heightPx))
  canvas.width = bitmapWidth
  canvas.height = bitmapHeight
  const ctx = canvas.getContext('2d')
  if (!ctx || canvas.width !== bitmapWidth || canvas.height !== bitmapHeight) {
    throw new Error('Unable to allocate Canvas2D export at the requested resolution')
  }
  const textures = createTextureCache2D()
  const ids = new Set<Id | undefined>()
  if (view.floor.underlay) ids.add(view.floor.underlay.assetId)
  if (view.environment.artStyle2D !== 'lineArt') {
    for (const room of view.rooms) ids.add(room.floorTextureAssetId)
    for (const area of view.terrainAreas) ids.add(area.textureAssetId)
    for (const prop of view.props) if (!maskedForPlayer(view, prop.positionMm)) ids.add(prop.textureAssetId)
  }
  await textures.preload(Array.from(ids, id => id === undefined ? undefined : view.assets[id]))
  // Use the full integer bitmap when one axis ends between pixels at the requested scale.
  ctx.scale(bitmapWidth / widthPx, bitmapHeight / heightPx)
  // A saved GM image and its exported geometry use the same full audience view.
  const exportView = view.layers ? { ...view, layers: undefined } : view
  renderWorldView2D(ctx, exportView, { centerMm: { x: x + width / 2, y: y + height / 2 }, zoomPxPerM, widthPx, heightPx }, options, textures)
  return canvas
}
