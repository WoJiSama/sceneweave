import { bridgeRailIds, CARTOGRAPHY_STYLES, cartographyHash, effectiveFluidBridgeProfile, getTacticalGrid, getTokenFootprintMm, hexCellCenterMm, hexCellCornersMm, isLayerHidden, isLayerLocked, isSolidPlanLayer, measurePathDeckMm, projectFluidCenterlineMm,
  pointInPolygonMm, pointInResolvedMask, pointInWaterPolygon, projectEditorView, propFixtureGlow, propGlowPoint, propRotationAxes, resolveCartographyStyleId, resolveEntityPackId, resolveMapStylePresetId, resolveVisuals, themePlanAppearance, transformPropSightlinesToWorldMm, withFloorHeightfield } from '@sceneweave/core'
import type {
  ArtStyle2D, BoundsMm, CartographyStyleId, DecalKind, DecalV2, DerivedJunctionV2, DetailMode2D, EmbeddedAssetV2, Id, MapLetteringStyle, MaterialCategory, NaturalSurfaceStrokeV2, OpeningV2, PathSectionMm, PathV2, PointMm,
  PropCategory, PropGlowV2, PropV2, ResolvedMaskPolygonV2, ResolvedPlanViewSlice, SurfaceAssetRefV2, SurfaceTones, TacticalGridV2, TerrainAreaV2, TerrainHeightfieldV2, WallV2, WorldViewV2,
} from '@sceneweave/core'
import { bindGeologyToView, geologyForView, groundWind, planLayerFootprints, planPatchOutlines, localEnvironment, daylightTime, lightReach, windowLights, decodeHeightfieldRle, hasNonZeroHeightfield, isWindTree, mapLight, projectRoadEndsMm, roadLandingsMm, sampleHeightfieldNormal, terrainAreaOrder, townPavingMm,
  usesNaturalSurfaceColor, inspectTerrain, terrainBandRaster, terrainColor, terrainRange, type TerrainAnalysis, type TerrainSculptConfig } from '@sceneweave/terrain'
import { paintEnvironment, planEnvironment } from './environment-paint.js'
import { drawMapLabels } from './map-labels.js'
import { drawEnclosures2D, drawSpatialGround, type SlicedGround2D } from './spatial-paint.js'
import { drawCavernExteriorRim2D, drawCavernMouthOpening2D, drawCavernWallSegment2D, drawSubterraneanBackdrop2D } from './cavern-paint.js'
import { drawStoryDecal2D, drawStoryDecals2D } from './story-decals-paint.js'
import { drawCurvedMapText2D, drawEncounterPin2D, drawStyledFreeLabel2D } from './curved-lettering.js'
import type { MapLabelMode } from '@sceneweave/core'
import { drawBuildingAttachments2D, drawBuildingFacade2D, drawBuildingRoofPattern2D, getBuildingDetails2D } from './building-appearance.js'
import { getIllustratedPropSprite, hasIllustratedPropSprite } from './cartography-sprites.js'
import { prepareStage2D, type Stage2D } from './stage-motion.js'
import { drawCartographyPaperOverlay, drawFieldRows2D, drawCartographyRoad2D, drawFeatheredWater2D, drawStructureShadows2D } from './cartography-surface.js'
import { daylightPainter } from './daylight.js'
import { spriteBatch } from './sprite-batch.js'
import { grassPainter, type GrassTuft } from './grass-paint.js'
import { drawChimneySmoke2D, type EnvironmentMotion2D } from './environment-motion.js'
import { drawOnionSkin2D, type OnionSkinConfig2D } from './onion-skin2d.js'
import { canvasFluidField, paintFluid, prepareWaterPainter } from './fluid-paint.js'
import { drawWaterRelations2D, traceWaterFragment } from './water-relations-paint.js'
import { drawNaturalGround2D, paintRainFilm } from './natural-paint.js'
import { planDisplaySections2D, prewarmPlanSamples } from './plan-ground.js'
import { basePlanBoard, clipOutsidePlanFootprints, matchingPlanSlice2D, paintPlanCues, paintPlanLowClouds, PlanSliceCache2D,
  tracePlanFootprints } from './plan-slice-paint.js'
import { drawModuleSymbol, hasModuleSymbol, type ModuleAppearance } from './prop-relations-paint.js'
import type { HitResult2D } from './editor2d.js'
import type { SnapGuide2D } from './snap2d.js'
import { boundsOfPlanPoints, MIN_INDEXED_ITEMS, overlapBounds, pointBounds, spatialQuery } from './spatial-index2d.js'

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

export type PropAppearance2D = ModuleAppearance & Pick<PropV2, 'packId' | 'sizeMm' | 'scale'>

export interface SelectionHandle2D {
  kind: 'vertex' | 'midpoint' | 'start' | 'end' | 'opening-edge' | 'rotation' | 'scale'
  /** Midpoints use the starting vertex of the edge. Scale corners run clockwise from local top-left. */
  index: number
  pointMm: PointMm
  /** Canvas-local CSS pixels at the viewport used to compute this handle. */
  screenPx: { x: number; y: number }
}

export type PreviewOverlay2D = (
  | { kind?: 'overlay' }
  | { kind: 'rect'; startMm: PointMm; endMm: PointMm; variant?: 'carve-add' | 'carve-erase' }
  | { kind: 'line'; startMm: PointMm; endMm: PointMm; widthMm?: number }
  | { kind: 'polygon' | 'polyline'; pointsMm: readonly PointMm[]; widthMm?: number; freehand?: boolean; variant?: 'carve-add' | 'carve-erase' }
  | { kind: 'pathDraft'; pointsMm: readonly PointMm[]; pendingSegmentMm?: readonly [PointMm, PointMm]; widthMm: number }
  | { kind: 'wallSnap'; pointMm: PointMm; angleRad: number; widthMm: number; opening: OpeningV2['kind'] }
  | { kind: 'prop'; prop: PropAppearance2D; group?: readonly PropAppearance2D[] }
  | { kind: 'propLine'; pointsMm: readonly PointMm[]; stamps: readonly PropAppearance2D[] }
  | { kind: 'light'; pointMm: PointMm; radiusMm: number }
  | { kind: 'note'; pointMm: PointMm }
  | { kind: 'sightline'; startMm: PointMm; endMm: PointMm }
  | ({ kind: 'terrainBrush'; pointMm: PointMm; startMm?: PointMm } & TerrainSculptConfig)
  | { kind: 'naturalBrush'; pointMm: PointMm; radiusMm: number; mode: NaturalSurfaceStrokeV2['kind']; pointsMm: readonly PointMm[] }
) & {
  /** The editable relief changes during a stroke. Repaint terrain materials and banks only on commit. */
  terrainDraft?: TerrainHeightfieldV2
  showSightlines?: boolean
  handles?: readonly SelectionHandle2D[]
  hud?: { pointMm: PointMm; text: string; hint?: string }
  guide?: SnapGuide2D
  forbiddenMm?: BoundsMm
  expansion?: { boundsMm: BoundsMm; pointMm: PointMm }
  sketch?: {
    pointsMm: readonly PointMm[]
    placedPointsMm?: readonly PointMm[]
    cursorMm?: PointMm
    closed?: boolean
    closeHover?: boolean
    invalid?: boolean
    freehand?: boolean
  }
  scatter?: {
    centerMm: PointMm
    radiusMm: number
    pointsMm: readonly PointMm[]
    stamps?: readonly PropAppearance2D[]
  }
  decalStamp?: {
    kind: DecalKind
    positionMm: PointMm
    widthMm: number
    depthMm: number
    rotationDeg: number
    opacity: number
    tint?: string
    seed: number
  }
  curvedLabelDraft?: {
    pointsMm: PointMm[]
    text: string
    labelStyle: MapLetteringStyle
    fontScale?: number
  }
}

/** Compute editable handles from the current GM view. The returned indices refer to the supplied geometry. */
export function computeSelectionHandles2D(view: WorldViewV2, selection: { kind: string; id: Id; wallId?: Id },
  viewport: Viewport2D): SelectionHandle2D[] {
  const handles: SelectionHandle2D[] = []
  if (view.audience !== 'gm' || !Number.isFinite(viewport.zoomPxPerM) || viewport.zoomPxPerM <= 0) return handles
  const { id, kind } = selection
  const editable = (entity: { layerId?: Id }) => !isLayerHidden(view.layers, entity.layerId) && !isLayerLocked(view, entity.layerId)
  function add(kind: SelectionHandle2D['kind'], index: number, x: number, y: number) {
    const pointMm = { x: Math.round(x) + 0, y: Math.round(y) + 0 }
    handles.push({ kind, index, pointMm, screenPx: worldMmToScreen(pointMm, viewport) })
  }
  let points: readonly PointMm[] | undefined
  switch (kind) {
    case 'room': {
      const room = view.rooms.find(room => room.id === id)
      if (room && !room.tower && editable(room)) points = room.polygonMm
      break
    }
    case 'terrainArea': {
      const area = view.terrainAreas.find(area => area.id === id)
      if (area && editable(area)) points = area.polygonMm
      break
    }
    case 'privacyMask':
      points = view.privacyMasks.find(mask => mask.id === id)?.outerMm
      break
    case 'path': {
      const path = view.paths.find(path => path.id === id)
      if (path && editable(path)) points = path.centerlineMm
      break
    }
    case 'wall':
    case 'opening': {
      const wall = kind === 'opening' && selection.wallId === undefined
        ? view.walls.find(wall => wall.openings.some(opening => opening.id === id))
        : view.walls.find(wall => wall.id === (kind === 'wall' ? id : selection.wallId))
      if (!wall || !editable(wall)) break
      const { startMm, endMm } = wall
      if (kind === 'wall') {
        add('start', 0, startMm.x, startMm.y)
        add('end', 1, endMm.x, endMm.y)
        break
      }
      const opening = wall.openings.find(opening => opening.id === id)
      const dx = endMm.x - startMm.x, dy = endMm.y - startMm.y
      const length = Math.hypot(dx, dy)
      if (!opening || !length) break
      for (const [index, side] of [-1, 1].entries()) {
        const t = (opening.centerOffsetMm + side * opening.widthMm / 2) / length
        add('opening-edge', index, startMm.x + dx * t, startMm.y + dy * t)
      }
      break
    }
    case 'prop': {
      const prop = view.props.find(prop => prop.id === id)
      if (!prop || !editable(prop)) break
      const { width, depth } = propFootprint(prop)
      const { cos, sin } = propRotationAxes(prop.rotationDeg)
      const center = prop.positionMm
      function localHandle(kind: 'scale' | 'rotation', index: number, x: number, y: number) {
        add(kind, index, center.x + x * cos - y * sin, center.y + x * sin + y * cos)
      }
      localHandle('scale', 0, -width / 2, -depth / 2)
      localHandle('scale', 1, width / 2, -depth / 2)
      localHandle('scale', 2, width / 2, depth / 2)
      localHandle('scale', 3, -width / 2, depth / 2)
      localHandle('rotation', 0, 0, -depth / 2 - 24 * 1000 / viewport.zoomPxPerM)
      break
    }
  }
  if (points) {
    for (const [i, p] of points.entries()) add('vertex', i, p.x, p.y)
    const edgeCount = kind === 'path' ? points.length - 1 : points.length
    for (let i = 0; i < edgeCount; i++) {
      const a = points[i], b = points[(i + 1) % points.length]
      add('midpoint', i, (a.x + b.x) / 2, (a.y + b.y) / 2)
    }
  }
  return handles
}

/** Pick the closest handle within nine canvas-local CSS pixels, preserving array order on ties. */
export function hitTestHandle2D(handles: readonly SelectionHandle2D[], screenPoint: { x: number; y: number }): SelectionHandle2D | null {
  let hit: SelectionHandle2D | null = null
  let bestDistance = 9
  for (const handle of handles) {
    const distance = Math.hypot(handle.screenPx.x - screenPoint.x, handle.screenPx.y - screenPoint.y)
    if (distance < bestDistance || (!hit && distance === bestDistance)) {
      hit = handle
      bestDistance = distance
    }
  }
  return hit
}

export type SurfaceTheme2D = 'light' | 'dark'

export interface Render2DOptions {
  planSlice?: ResolvedPlanViewSlice
  /** The original-style editor surface. Omit to use the legacy map palette. */
  surfaceTheme?: SurfaceTheme2D
  labelMode?: MapLabelMode
  /** Temporary host preview, excluded from player images and file exports. */
  hideFluidDecorations?: boolean
  /** Temporarily redraw the reference above floors in the host's 2D editor. */
  traceOverlay?: boolean
  /** Translucent cross-floor blueprint guide (editor-only, never passed to static exports). */
  onionSkin?: OnionSkinConfig2D | null
  tacticalContrast?: boolean
  /** Opt in to roof views of editable buildings. Scenery units already show their roofs. */
  showBuildingRoofs?: boolean
  entranceOpeningId?: Id
  showNaturalProtection?: boolean
  terrainAnalysis?: TerrainAnalysis
  overlayDrawers?: readonly CanvasOverlayDrawerV2[]
  showGrid?: boolean
  showGuides?: boolean
  showSightlines?: boolean
  grid?: TacticalGridV2
  /** Legacy size override. Prefer grid for an export-specific grid. */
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
  backdropMode?: 'vector' | 'transparent-overlay'
  /** 2D Canvas detail tier: 'illustrated' (default rich cartography) or 'sketch' (fast flat tactical mode). */
  detailMode?: DetailMode2D
  controlPreset?: 'standard' | 'classic'
  supportWarnings?: readonly Id[]
}

type PreviewReplacements<T> = ReadonlyMap<T, T>
type PositionedReplacements = {
  props: PreviewReplacements<PropV2>
  lights: PreviewReplacements<WorldViewV2['lights'][number]>
  notes: PreviewReplacements<WorldViewV2['notes'][number]>
  decals?: PreviewReplacements<DecalV2>
}

export interface TextureCache2D {
  get(asset: EmbeddedAssetV2 | undefined): HTMLImageElement | undefined
  getUrl?(url: string | undefined): HTMLImageElement | undefined
  preload(assets: Iterable<EmbeddedAssetV2 | undefined>): Promise<void>
}

function resolvePackSurfaceUrl(ref: Extract<SurfaceAssetRefV2, { source: 'pack' }>): string | undefined {
  if (!/^[a-z0-9._-]+$/i.test(ref.packId) || ref.packId.includes('..')) return undefined
  if (!/^[a-z0-9._-]+$/i.test(ref.surfaceKey) || ref.surfaceKey.includes('..')) return undefined
  const rawBase = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`
  return `${base}assets/packs/${ref.packId}/textures/surfaces/${ref.surfaceKey}-color.webp`
}

export function createTextureCache2D(onImageSettled?: () => void): TextureCache2D & { clear(): void; readonly pending: boolean } {
  type Entry = { url: string; image?: HTMLImageElement; ready: Promise<void>; cancel: () => void; asset: WeakRef<EmbeddedAssetV2> }
  type UrlEntry = { image?: HTMLImageElement; failed?: boolean; cancel: () => void }
  let dormant = new WeakMap<EmbeddedAssetV2, { url: string; image?: WeakRef<HTMLImageElement> }>()
  let images = new WeakMap<EmbeddedAssetV2, Entry>()
  const urlEntries = new Map<string, UrlEntry>()
  let loadingUrls = 0
  const retained = new Set<Entry>()
  const loading = new Set<Entry>()
  // Keep recently used editor images strongly reachable. Export uses a short-lived cache for the whole output.
  const retentionLimit = 192

  function loadUrl(url: string | undefined): HTMLImageElement | undefined {
    if (!url || typeof Image === 'undefined') return undefined
    const cached = urlEntries.get(url)
    if (cached) return cached.failed ? undefined : cached.image
    const image = new Image()
    let active = true
    loadingUrls++
    const entry: UrlEntry = {
      cancel() {
        if (!active) return
        active = false
        loadingUrls--
        image.onload = null
        image.onerror = null
        image.removeAttribute?.('src')
      },
    }
    const fail = () => {
      if (!active) return
      active = false
      loadingUrls--
      entry.failed = true
      image.onload = null
      image.onerror = null
      onImageSettled?.()
    }
    image.onerror = fail
    image.onload = async () => {
      if (!active) return
      try {
        await image.decode?.()
      } catch {
        fail()
        return
      }
      if (!active) return
      if (!image.naturalWidth || !image.naturalHeight) return fail()
      active = false
      loadingUrls--
      entry.image = image
      image.onload = null
      image.onerror = null
      onImageSettled?.()
    }
    urlEntries.set(url, entry)
    try {
      image.src = url
    } catch {
      fail()
    }
    return undefined
  }

  function load(asset: EmbeddedAssetV2 | undefined): Pick<Entry, 'image' | 'ready'> | undefined {
    const url = asset?.dataUrl
    if (typeof Image === 'undefined' || !asset || asset.mimeType === 'model/gltf-binary' || !url
      || !(url.startsWith(`data:${asset.mimeType};base64,`) || url.startsWith('blob:'))) return
    const cached = images.get(asset)
    if (cached?.url === url) {
      if (retained.delete(cached)) retained.add(cached)
      return cached
    }
    cached?.cancel()
    if (cached) retained.delete(cached)
    images.delete(asset)
    const previous = dormant.get(asset)
    if (previous?.url === url) {
      const image = previous.image?.deref()
      if (image || !previous.image) return { image, ready: Promise.resolve() }
    }
    const image = new Image()
    let resolve!: () => void
    let active = true
    const settle = () => {
      if (!active) return
      active = false
      loading.delete(entry)
      image.onload = null
      image.onerror = null
      resolve()
    }
    const fail = () => {
      if (!active) return
      dormant.set(asset, { url })
      images.delete(asset)
      settle()
      onImageSettled?.()
    }
    const entry: Entry = {
      url,
      asset: new WeakRef(asset),
      ready: new Promise<void>(done => { resolve = done }),
      cancel() {
        settle()
        image.removeAttribute?.('src')
      },
    }
    image.onerror = fail
    image.onload = async () => {
      try {
        await image.decode?.()
      } catch {
        fail()
        return
      }
      if (!active) return
      if (!image.naturalWidth || !image.naturalHeight) return fail()
      entry.image = image
      settle()
      if (onImageSettled) {
        retained.add(entry)
        trim()
        onImageSettled()
      }
    }
    images.set(asset, entry)
    loading.add(entry)
    image.src = url
    return entry
  }

  function trim() {
    if (retained.size <= retentionLimit) return
    for (const entry of retained) {
      retained.delete(entry)
      const asset = entry.asset.deref()
      if (asset && entry.image) {
        dormant.set(asset, { url: entry.url, image: new WeakRef(entry.image) })
        images.delete(asset)
      }
      if (retained.size <= retentionLimit) break
    }
  }

  return {
    get pending() { return loading.size > 0 || loadingUrls > 0 },
    get: asset => load(asset)?.image,
    getUrl: loadUrl,
    async preload(assets) {
      await Promise.all(Array.from(assets, asset => load(asset)?.ready))
    },
    clear() {
      for (const entry of loading) entry.cancel()
      for (const entry of urlEntries.values()) entry.cancel()
      urlEntries.clear()
      images = new WeakMap()
      retained.clear()
      dormant = new WeakMap()
    },
  }
}

const defaultTextureCaches = new WeakMap<CanvasRenderingContext2D, TextureCache2D>()
const DEG = Math.PI / 180
const TAU = 2 * Math.PI
const SELECTION = '#ffd17a'
const HOVER = '#f6e9cf'
const PAPER_GUIDE = '#24635c'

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

const originalSurfaces = {
  light: { table: '#e7e1d3', board: '#efe9d8', frame: '#b6a386', selection: '#9a411d', hover: PAPER_GUIDE, halo: 'rgba(255, 250, 237, 0.9)' },
  dark: { table: '#192221', board: '#4a4d40', frame: palettes.original.frame, selection: SELECTION, hover: HOVER, halo: 'rgba(25, 34, 33, 0.85)' },
}

type SurfaceAppearance2D = (typeof originalSurfaces)[SurfaceTheme2D]
type Palette = (typeof palettes)[ArtStyle2D]
type Context = CanvasRenderingContext2D
type Artwork = HTMLImageElement | HTMLCanvasElement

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

function strokeAccent(ctx: Context, color: string, width: number, pixel: number, halo?: string): void {
  if (halo) {
    ctx.strokeStyle = halo
    ctx.lineWidth = width + 2 * pixel
    ctx.stroke()
  }
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.stroke()
}

function outsetRoofPolygon(ring: readonly PointMm[], offsetMm: number): PointMm[] {
  if (ring.length < 3 || offsetMm <= 0) return [...ring]
  const area = ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length]
    return sum + (p.x * q.y - q.x * p.y)
  }, 0)
  if (Math.abs(area) < 1) return [...ring]
  const sign = area > 0 ? 1 : -1
  const n = ring.length
  const normals = ring.map((p, i) => {
    const q = ring[(i + 1) % n]
    const dx = q.x - p.x
    const dy = q.y - p.y
    const len = Math.hypot(dx, dy) || 1
    // Outward normal for CW (area > 0 in screen Y-down) is (dy/len, -dx/len)
    return { x: sign * (dy / len), y: sign * (-dx / len) }
  })
  return ring.map((p, i) => {
    const n0 = normals[(i + n - 1) % n]
    const n1 = normals[i]
    const bx = n0.x + n1.x
    const by = n0.y + n1.y
    const bLen = Math.hypot(bx, by)
    if (bLen < 1e-4) return { x: p.x + n1.x * offsetMm, y: p.y + n1.y * offsetMm }
    const ux = bx / bLen
    const uy = by / bLen
    const denom = Math.max(0.55, ux * n1.x + uy * n1.y)
    const dist = Math.min(offsetMm * 1.45, offsetMm / denom)
    return { x: p.x + ux * dist, y: p.y + uy * dist }
  })
}

/** Exterior-only units keep a roof in plan view. An opened unit shows its actual floor and furnishings. */
function drawExteriorRoof(ctx: Context, room: WorldViewV2['rooms'][number], palette: Palette, pixel: number, docPackId: string,
  layout?: ReturnType<typeof getBuildingDetails2D>, styleId?: CartographyStyleId, illustrated = false, roofRing?: PointMm[]) {
  const ring = roofRing ?? room.polygonMm
  const { frontage } = room
  const effectivePackId = layout?.packId ?? resolveEntityPackId(room.packId, docPackId)
  const tone = frontage?.roofTone ?? (layout?.roof.material === 'terracotta' ? 'clay'
    : layout?.roof.material === 'wood-shingle' || layout?.roof.material === 'thatch' ? 'ochre' : 'slate')
  ctx.fillStyle = palette === palettes.lineArt ? palette.metal
    : themePlanAppearance(effectivePackId).roof[tone]
  ctx.fill()
  const effectiveRoofStyle = illustrated && styleId && styleId !== 'line-art'
    ? (styleId === 'pen-parchment' ? 'pen-parchment' : resolveMapStylePresetId(effectivePackId, 'original'))
    : undefined
  if (effectiveRoofStyle) {
    ctx.save()
    ctx.fillStyle = CARTOGRAPHY_STYLES[effectiveRoofStyle].roof.tones[tone]
    ctx.globalAlpha = effectiveRoofStyle === 'pen-parchment' ? 0.92 : 0.85
    ctx.fill()
    ctx.restore()
  }
  if (layout) {
    const patternRoom = roofRing ? {
      ...room,
      polygonMm: roofRing,
      ...(room.tower ? { tower: { ...room.tower, radiusMm: room.tower.radiusMm + Math.min(240, layout.roof.overhangMm ?? 190) } } : {}),
    } : room
    drawBuildingRoofPattern2D(ctx, patternRoom, layout, palette, pixel, palette === palettes.lineArt, illustrated ? styleId : undefined)
    return
  }
  if (ring.length !== 4 || frontage?.roof.style === 'flat') return
  const roofRecipe = illustrated && styleId ? CARTOGRAPHY_STYLES[styleId].roof : undefined
  ctx.save()
  ctx.clip()
  const axis = frontage?.roof.ridgeAxis
  const rotate = axis && axis !== 'auto' && (axis === 'x') !== (Math.abs(ring[1].x - ring[0].x) >= Math.abs(ring[1].y - ring[0].y))
  const [a, b, c, d] = rotate ? [ring[1], ring[2], ring[3], ring[0]] : ring
  const at = (p: PointMm, q: PointMm, t: number) => ({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) })
  const left = at(a, d, .5), right = at(b, c, .5)
  ctx.beginPath()
  trace(ctx, [a, b, right, left], true)
  ctx.fillStyle = roofRecipe?.litSlopeTint ?? palette.paper
  ctx.globalAlpha = roofRecipe?.litSlopeAlpha ?? .21
  ctx.fill()
  ctx.strokeStyle = roofRecipe?.hatchColor ?? palette.ink
  ctx.lineWidth = pixel
  const rows = Math.min(36, Math.floor(Math.hypot(a.x - d.x, a.y - d.y) / Math.max(300, pixel * 4)))
  for (let i = 1; i < rows; i++) {
    const p = at(a, d, i / rows), q = at(b, c, i / rows)
    line(ctx, p.x, p.y, q.x, q.y)
  }
  ctx.strokeStyle = roofRecipe?.ridgeBeam ?? palette.ink
  ctx.globalAlpha = .74
  ctx.lineWidth = 2 * pixel
  line(ctx, left.x, left.y, right.x, right.y)
  ctx.restore()
  ctx.beginPath()
  trace(ctx, ring, true)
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

function hexToRgbChannels(hex: string | undefined, fallback: readonly [number, number, number]): readonly [number, number, number] {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return fallback
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

function cartographySurfaceTones(material: MaterialCategory, packId: string, style: ArtStyle2D, illustrated: boolean): SurfaceTones | undefined {
  if (illustrated || style === 'handDrawn' || style === 'tea') {
    const preset = resolveMapStylePresetId(packId, style)
    if (preset) {
      const override = CARTOGRAPHY_STYLES[preset].surfaces[material]
      if (override) return override
    }
  }
  return themePlanAppearance(packId).surfaces?.[material]
}

function surfaceTones(material: MaterialCategory, style: ArtStyle2D, tones?: SurfaceTones): readonly string[] {
  const colors = tones ?? materialColors[material]
  switch (style) {
    case 'original': return colors
    case 'handDrawn': return colors.map(color => mixHex(color, '#e9dec0', 0.32))
    case 'tea': return colors.map(color => mixHex(color, '#d6bd94', 0.55))
    case 'lineArt': return [mixHex(colors[0], '#f7f4ec', 0.91), '#a29a8d', '#fcfaf3']
  }
}

type SurfaceArtwork2D = { image: Artwork; tileSizeMm: number }

const TILE_PX = 128
const TILE_MM = 2000
const tiles = new Map<string, HTMLCanvasElement>()
const patterns = new WeakMap<Context, WeakMap<Artwork, Map<number, CanvasPattern>>>()

function artworkSize(source: Artwork): number {
  return Math.max(1, 'naturalWidth' in source
    ? Math.max(source.naturalWidth, source.naturalHeight)
    : Math.max(source.width, source.height))
}

function pattern(ctx: Context, source: Artwork, sourceSize: number, tileSizeMm = TILE_MM): CanvasPattern | null {
  let cache = patterns.get(ctx)
  if (!cache) {
    cache = new WeakMap()
    patterns.set(ctx, cache)
  }
  let bySize = cache.get(source)
  if (!bySize) {
    bySize = new Map()
    cache.set(source, bySize)
  }
  const existing = bySize.get(tileSizeMm)
  if (existing) return existing
  const tiled = ctx.createPattern(source, 'repeat')
  if (tiled) {
    const scale = tileSizeMm / Math.max(1, sourceSize)
    tiled.setTransform?.({ a: scale, d: scale })
    bySize.set(tileSizeMm, tiled)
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

function materialTile(material: MaterialCategory | 'wall-hatch', style: ArtStyle2D, tones?: SurfaceTones): HTMLCanvasElement | undefined {
  const key = `${style}:${material}:${tones?.join('/') ?? ''}`
  const cached = tiles.get(key)
  if (cached) return cached
  if (typeof document === 'undefined') return
  const tile = document.createElement('canvas')
  tile.width = TILE_PX
  tile.height = TILE_PX
  // Patterns are also read into CPU exports. Use the same rasterization for
  // their antialiased edges regardless of the active WebGL viewport.
  const ctx = tile.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  if (material === 'wall-hatch') {
    ctx.fillStyle = palettes.lineArt.stone
    ctx.fillRect(0, 0, TILE_PX, TILE_PX)
    ctx.strokeStyle = '#a8a096'
    for (let x = -TILE_PX; x <= TILE_PX; x += 8) line(ctx, x, TILE_PX, x + TILE_PX, 0)
  } else {
    const [base, shade, light] = surfaceTones(material, style, tones)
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

function materialPaint(ctx: Context, material: MaterialCategory, style: ArtStyle2D, tones?: SurfaceTones): string | CanvasPattern {
  const tile = materialTile(material, style, tones)
  return (tile && pattern(ctx, tile, TILE_PX)) || surfaceTones(material, style, tones)[0]
}

function surfacePaint(ctx: Context, material: MaterialCategory, style: ArtStyle2D, surface?: SurfaceArtwork2D, tones?: SurfaceTones): string | CanvasPattern {
  if (surface && style !== 'lineArt') {
    const tiled = pattern(ctx, surface.image, artworkSize(surface.image), surface.tileSizeMm)
    if (tiled) return tiled
  }
  return materialPaint(ctx, material, style, tones)
}

function fillSurface(ctx: Context, material: MaterialCategory, style: ArtStyle2D, image?: Artwork, tileSizeMm = TILE_MM, tones?: SurfaceTones,
  fillRule: CanvasFillRule = 'nonzero'): void {
  const texture = image && pattern(ctx, image, artworkSize(image), tileSizeMm)
  ctx.fillStyle = materialPaint(ctx, material, style, tones)
  if (texture && style === 'original') ctx.fillStyle = texture
  ctx.fill(fillRule)
  if (texture && style !== 'original') {
    ctx.save()
    ctx.globalAlpha *= style === 'tea' ? 0.24 : 0.52
    ctx.fillStyle = texture
    ctx.fill(fillRule)
    ctx.restore()
  }
}

function drawTerrain(ctx: Context, view: WorldViewV2, area: TerrainAreaV2, style: ArtStyle2D, pixel: number,
  hideDecorations: boolean, surface: SurfaceArtwork2D | undefined, tactical: boolean, props: readonly PropV2[], animated: boolean,
  styleId?: CartographyStyleId, illustrated = false, transparent = false): void {
  const palette = palettes[style]
  const effectivePackId = resolveEntityPackId(area.packId, view.packId)
  const ink = style === 'lineArt'
  ctx.save()
  if (area.kind === 'ground' && area.priority > 0 && !ink) {
    const tones = surfaceTones(area.material, style, cartographySurfaceTones(area.material, effectivePackId, style, illustrated))
    const feather = Math.max(115, Math.min(260, 4.5 * pixel))
    ctx.strokeStyle = tones[0]
    for (const [width, alpha] of [[2.3, 0.12], [1.5, 0.24], [0.7, 0.46]]) {
      ctx.lineWidth = width * feather
      ctx.globalAlpha = alpha
      organicOutline(ctx, area.polygonMm, feather * width * 0.075)
    }
  }
  const fluid = area.kind === 'water' ? canvasFluidField(view).profile(area) : undefined
  const hasWaterSeam = !!fluid?.boundaries.some(b => b.kind === 'seam')
  const isStillNaturalWater = !area.fluid || (area.fluid.mode === 'still' && (!area.fluid.liquid || area.fluid.liquid === 'water'))
  let featheredWater = false
  if (illustrated && styleId && !transparent && area.kind === 'water'
    && (!area.fluid?.liquid || area.fluid.liquid === 'water')
    && area.fluid?.bank !== 'open' && !hasWaterSeam) {
    ctx.save()
    featheredWater = drawFeatheredWater2D(ctx, area, styleId, pixel, hideDecorations)
    ctx.restore()
    if (featheredWater && (!fluid || isStillNaturalWater)) {
      ctx.restore()
      return
    }
  }
  ctx.beginPath()
  const fragment = traceWaterFragment(ctx, view, area)
  if (fragment === false) { ctx.restore(); return }
  if (fragment === undefined) trace(ctx, area.polygonMm, true)
  ctx.globalAlpha = 1
  if (tactical && area.kind === 'ground') {
    ctx.fillStyle = surfaceTones(area.material, 'lineArt')[0]
    ctx.fill()
  } else if (!featheredWater) {
    const material = fluid?.settings.bedMaterial ?? area.material
    fillSurface(ctx, material, style, surface?.image, surface?.tileSizeMm, cartographySurfaceTones(material, effectivePackId, style, illustrated))
  }
  if (fluid) {
    ctx.clip()
    paintFluid(ctx, view, fluid, style, pixel, hideDecorations, props, animated)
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
const contourCases = [
  [], [0, 3], [0, 1], [1, 3], [1, 2], [], [0, 2], [2, 3],
  [2, 3], [0, 2], [], [1, 2], [1, 3], [0, 1], [0, 3], [],
] as const
const saddleAroundRightAndLeft = [0, 1, 2, 3] as const
const saddleAroundTopLeftAndBottomRight = [0, 3, 1, 2] as const

function contourCrossing(edge: 0 | 1 | 2 | 3, nw: number, ne: number, se: number, sw: number,
  elevationMm: number, x: number, y: number, size: number): PointMm {
  switch (edge) {
    case 0: return { x: x + Math.round((elevationMm - nw) / (ne - nw) * size), y }
    case 1: return { x: x + size, y: y + Math.round((elevationMm - ne) / (se - ne) * size) }
    case 2: return { x: x + Math.round((elevationMm - sw) / (se - sw) * size), y: y + size }
    case 3: return { x, y: y + Math.round((elevationMm - nw) / (sw - nw) * size) }
  }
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
          const a = contourCrossing(edges[j], nw, ne, se, sw, elevationMm, x, y, size)
          const b = contourCrossing(edges[j + 1], nw, ne, se, sw, elevationMm, x, y, size)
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

// Cache only the latest overlay per editor, never the full undo history.
const terrainSheets = new WeakMap<Context, {
  hf: TerrainHeightfieldV2; mode: TerrainAnalysis; sheet: HTMLCanvasElement; samples: Int32Array
}>()

function terrainSheet(ctx: Context, hf: TerrainHeightfieldV2, mode: 'elevation' | 'slope') {
  if (!ctx.canvas?.ownerDocument) return
  const previous = terrainSheets.get(ctx)
  if (previous?.hf === hf && previous.mode === mode) return previous
  const sheet = previous?.sheet ?? ctx.canvas.ownerDocument.createElement('canvas')
  const painter = sheet.getContext('2d')
  if (!painter) return
  const samples = previous?.hf === hf ? previous.samples : decodeHeightfieldRle(hf)
  const { data, width, height } = terrainBandRaster(hf, mode, samples)
  if (sheet.width !== width) sheet.width = width
  if (sheet.height !== height) sheet.height = height
  painter.putImageData(new ImageData(new Uint8ClampedArray(data.buffer), width, height), 0, 0)
  const result = { hf, mode, sheet, samples }
  terrainSheets.set(ctx, result)
  return result
}

function* drawHeightfield(ctx: Context, hf: TerrainHeightfieldV2 | undefined, style: ArtStyle2D, visible: BoundsMm, pixel: number,
  analysis: TerrainAnalysis = 'contours'): Generator<void> {
  const band = analysis === 'slope' || analysis === 'elevation'
  if (!hf || !hasNonZeroHeightfield(hf)) {
    if (band) {
      ctx.save()
      ctx.fillStyle = terrainColor(analysis, 0, 0, 0, 0)
      ctx.globalAlpha = 0.68
      ctx.fillRect(visible.x, visible.y, visible.width, visible.height)
      ctx.restore()
    }
    return
  }
  const { originMm, cellSizeMm: size, cols, rows } = hf
  const cells = {
    firstCol: Math.max(0, Math.floor((visible.x - originMm.x - pixel) / size)),
    endCol: Math.min(cols - 1, Math.ceil((visible.x + visible.width - originMm.x + pixel) / size)),
    firstRow: Math.max(0, Math.floor((visible.y - originMm.y - pixel) / size)),
    endRow: Math.min(rows - 1, Math.ceil((visible.y + visible.height - originMm.y + pixel) / size)),
  }
  if (cells.firstCol >= cells.endCol || cells.firstRow >= cells.endRow) return
  const raster = band && terrainSheet(ctx, hf, analysis)
  const samples = raster ? raster.samples : decodeHeightfieldRle(hf)
  const palette = palettes[style]
  ctx.save()
  if (raster) {
    ctx.globalAlpha = 0.68
    ctx.drawImage(raster.sheet, originMm.x, originMm.y, (cols - 1) * size, (rows - 1) * size)
  }
  const range = !raster && band ? terrainRange(hf) : undefined
  for (let row = cells.firstRow; !raster && row < cells.endRow; row++) {
    if (row % 16 === 0) yield
    for (let col = cells.firstCol; col < cells.endCol; col++) {
      const x = originMm.x + col * size, y = originMm.y + row * size
      if (range) {
        const { heightMm, slope } = inspectTerrain(hf, { x: x + size / 2, y: y + size / 2 }, samples)
        ctx.fillStyle = terrainColor(analysis, range.min, range.max, heightMm, slope)
        ctx.globalAlpha = 0.68
        ctx.fillRect(x, y, size, size)
        continue
      }
      // The centre of this cell has a known bilinear weight of 1/2. Read
      // its four vertices directly instead of locating them again in mm.
      const i = row * cols + col
      const a = samples[i], b = samples[i + 1], c = samples[i + cols], d = samples[i + cols + 1]
      const dx = (b - a + d - c) / (2 * size), dz = (c - a + d - b) / (2 * size)
      if (!dx && !dz) continue
      const length = Math.hypot(dx, 1, dz)
      // Light from the upper left, with the illumination of level ground subtracted.
      const light = (1 / length + dx / length + dz / length - 1) / Math.sqrt(3)
      if (Math.abs(light) < 0.02) continue
      ctx.fillStyle = light < 0 ? palette.ink : palette.paper
      ctx.globalAlpha = Math.min(0.15, 0.18 * Math.abs(light))
      ctx.fillRect(x, y, size, size)
    }
  }
  ctx.lineCap = 'round'
  if (analysis === 'off') {
    ctx.restore()
    return
  }
  for (const major of [false, true]) {
    yield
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
        yield
        ctx.beginPath()
        count = 0
      }
    }
    if (count) ctx.stroke()
  }
  ctx.restore()
}

// Reuse the filtered landing projection so the verge reaches the same bridge or
// public threshold in either view. Fill road centres last to hide junction seams.
function drawNaturalRoads(ctx: Context, view: WorldViewV2, roads: PathV2[], style: ArtStyle2D,
  surfaceFor?: (ref: SurfaceAssetRefV2 | null | undefined, legacyAssetId?: Id) => SurfaceArtwork2D | undefined) {
  if (!roads.length) return
  const landings = roadLandingsMm(view)
  const strips = roads.map(path => {
    const ends = projectRoadEndsMm(path, landings)
    const joins = []
    for (const end of ends ?? []) if (end.join) {
      const a = end.centerMm, b = end.join.centerMm
      const r = path.widthMm / 2, s = Math.min(r, end.join.halfWidthMm)
      const u = end.across, v = end.join.across
      joins.push([{ x: a.x - u.x * r, y: a.y - u.y * r }, { x: b.x - v.x * s, y: b.y - v.y * s },
        { x: b.x + v.x * s, y: b.y + v.y * s }, { x: a.x + u.x * r, y: a.y + u.y * r }])
    }
    const tones = themePlanAppearance(resolveEntityPackId(path.packId, view.packId)).surfaces?.[path.material]
    return { path, joins, paint: surfacePaint(ctx, path.material, style, surfaceFor?.(path.surfaceAssetRef), tones),
      fade: Math.min(280, path.widthMm * 0.23) }
  })
  ctx.save()
  ctx.lineJoin = ctx.lineCap = 'round'
  for (const [spread, opacity] of [[0.95, 0.15], [0.45, 0.29], [0, 0.60], [-0.42, 1]]) {
    ctx.globalAlpha = opacity
    for (const { path, paint, joins, fade } of strips) {
      ctx.beginPath()
      trace(ctx, path.centerlineMm)
      ctx.lineWidth = path.widthMm + spread * fade
      ctx.strokeStyle = paint
      ctx.stroke()
      if (spread !== 0) continue
      ctx.fillStyle = paint
      for (const join of joins) {
        ctx.beginPath()
        trace(ctx, join, true)
        ctx.fill()
      }
    }
  }
  ctx.restore()
}

function drawTownPaving(ctx: Context, paving: NonNullable<ReturnType<typeof townPavingMm>>, style: ArtStyle2D,
  pixel: number, viewPackId: string) {
  ctx.save()
  ctx.lineJoin = 'round'
  for (const { source, polygons } of paving.surfaces) {
    const tones = themePlanAppearance(resolveEntityPackId(source.packId, viewPackId)).surfaces?.[source.material]
    ctx.beginPath()
    for (const polygon of polygons) for (const ring of polygon) {
      ctx.moveTo(ring[0][0], ring[0][1])
      for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1])
      ctx.closePath()
    }
    ctx.globalAlpha = style === 'lineArt' ? .82 : .48
    ctx.strokeStyle = palettes[style].softInk
    ctx.lineWidth = Math.max(45, 1.4 * pixel)
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.fillStyle = surfacePaint(ctx, source.material, style, undefined, tones)
    ctx.fill('evenodd')
  }
  ctx.restore()
}

function drawRoad(ctx: Context, path: PathV2, style: ArtStyle2D, pixel: number, viewPackId: string, surface?: SurfaceArtwork2D): void {
  const palette = palettes[style]
  const tones = themePlanAppearance(resolveEntityPackId(path.packId, viewPackId)).surfaces?.[path.material]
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
  ctx.strokeStyle = surfacePaint(ctx, path.material, style, surface, tones)
  ctx.lineWidth = path.widthMm
  ctx.stroke()
  ctx.restore()
}

function pointInPlanPolygon(point: PointMm, polygon: readonly PointMm[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j]
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) {
      inside = !inside
    }
  }
  return inside
}

function drawRoadJunctions(ctx: Context, junctions: readonly DerivedJunctionV2[], style: ArtStyle2D, visible: BoundsMm, viewPackId: string,
  surfaceFor?: (ref: SurfaceAssetRefV2 | null | undefined, legacyAssetId?: Id) => SurfaceArtwork2D | undefined): void {
  ctx.save()
  for (const junction of junctions) {
    if (junction.polygonMm.length < 3) continue
    const bounds = boundsOfPlanPoints(junction.polygonMm)
    if (!bounds || !overlapBounds(bounds, visible)) continue
    ctx.beginPath()
    trace(ctx, junction.polygonMm, true)
    const tones = themePlanAppearance(resolveEntityPackId(junction.packId, viewPackId)).surfaces?.[junction.material]
    ctx.fillStyle = surfacePaint(ctx, junction.material, style, surfaceFor?.(junction.surfaceAssetRef), tones)
    ctx.fill()
  }
  ctx.restore()
}

function drawBridge(ctx: Context, path: PathV2, style: ArtStyle2D, pixel: number, visible: BoundsMm, sun: ReturnType<typeof mapLight>,
  paths: readonly PathV2[], rails: readonly PropV2[], viewPackId: string, surface?: SurfaceArtwork2D, isJetty = false,
  inWater?: (point: PointMm) => boolean, styleId?: CartographyStyleId, illustrated = false): void {
  const effectivePackId = resolveEntityPackId(path.packId, viewPackId)
  const flagshipPreset = illustrated && styleId ? resolveMapStylePresetId(effectivePackId, style) : undefined
  const flagship = flagshipPreset ? CARTOGRAPHY_STYLES[flagshipPreset] : undefined
  const palette = flagship
    ? { ...palettes[style], ink: flagship.ink.primary, softInk: flagship.ink.soft, wood: flagship.prop.wood, lightWood: flagship.prop.lightWood, stone: flagship.prop.stone }
    : palettes[style]
  const recipe = themePlanAppearance(effectivePackId)
  const tones = cartographySurfaceTones(path.material, effectivePackId, style, illustrated)
  const timber = path.material === 'bridge-timber'
  const showPlanks = timber || isJetty
  const width = path.widthMm
  const border = Math.min(width * 0.15, Math.max(65, 1.8 * pixel))
  const deck = width - 2 * border
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.save()
  const travel = Math.min(isJetty ? 420 : 920, (isJetty ? 280 : 630) * sun.length)
  ctx.translate(sun.shadowX * travel, sun.shadowY * travel)
  ctx.globalAlpha = Math.min(1, sun.opacity) * (isJetty ? 0.68 : 1)
  const a = path.centerlineMm[0], b = path.centerlineMm.at(-1)!
  const ramp = Math.min(0.24, 1050 / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)))
  const shade = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
  const [sr, sg, sb] = hexToRgbChannels(illustrated && styleId ? CARTOGRAPHY_STYLES[styleId].shadow.color : undefined, [13, 36, 50])
  for (const stop of [0, ramp, 1 - ramp, 1]) shade.addColorStop(stop,
    stop === 0 || stop === 1 ? `rgba(${sr},${sg},${sb},0)` : `rgba(${sr},${sg},${sb},0.29)`)
  ctx.beginPath()
  trace(ctx, path.centerlineMm)
  ctx.strokeStyle = shade
  ctx.lineWidth = width + Math.max(80, 2 * pixel)
  ctx.stroke()
  ctx.restore()

  // Older plans place separate rail posts just outside the path. Connect
  // their feet to the deck while retaining the editable symbol positions.
  if (rails.length) {
    const attached = bridgeRailIds(paths, rails, path.id)
    for (const rail of rails) {
      if (!attached.has(rail.id)) continue
      const span = rail.sizeMm.width * (rail.scale ?? 1)
      const { cos, sin } = propRotationAxes(rail.rotationDeg)
      for (const u of [-0.38, 0, 0.38]) {
        const x = rail.positionMm.x + cos * span * u, y = rail.positionMm.y + sin * span * u
        const foot = projectFluidCenterlineMm(path.centerlineMm, { x, y })
        if (!foot || foot.separationMm <= width / 2) continue
        ctx.lineWidth = Math.min(span * 0.13, 165)
        ctx.strokeStyle = palette.ink
        line(ctx, x, y, foot.pointMm.x, foot.pointMm.y)
        ctx.lineWidth *= 0.66
        ctx.strokeStyle = timber ? palette.wood : palette.stone
        line(ctx, x, y, foot.pointMm.x, foot.pointMm.y)
      }
    }
  }
  ctx.beginPath()
  trace(ctx, path.centerlineMm)
  ctx.strokeStyle = palette.ink
  ctx.lineWidth = width
  ctx.stroke()
  ctx.strokeStyle = timber && !tones ? palette.lightWood : surfaceTones(path.material, style, tones)[2]
  ctx.lineWidth = width - border
  ctx.stroke()
  ctx.strokeStyle = surface && style !== 'lineArt'
    ? surfacePaint(ctx, path.material, style, surface, tones)
    : timber && !tones ? palette.wood : materialPaint(ctx, path.material, style, tones)
  ctx.lineWidth = deck
  ctx.stroke()

  const plankWidth = Math.max(180, 3.2 * pixel)
  const padding = width / 2
  ctx.lineWidth = Math.min(plankWidth * 0.07, pixel)
  for (let i = 1; showPlanks && i < path.centerlineMm.length; i++) {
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
  if (style !== 'lineArt' && width > 7 * pixel) {
    const sections = measurePathDeckMm(path)?.corners
    if (sections?.length) for (const { left, right } of [sections[0], sections[sections.length - 1]]) {
      ctx.lineWidth = Math.min(200, width * 0.14)
      ctx.strokeStyle = 'rgba(40,30,22,0.55)'
      line(ctx, left.x, left.y, right.x, right.y)
      ctx.lineWidth *= 0.4
      ctx.strokeStyle = timber ? palette.lightWood : palette.softInk
      line(ctx, left.x, left.y, right.x, right.y)
    }
  }
  if (path.railing) {
    const deck = measurePathDeckMm(path)
    if (deck) drawDeckRails(ctx, deck.corners, palette, pixel, width, style === 'lineArt' ? undefined : recipe.bridgeRails)
  }
  if (isJetty) {
    const sections = measurePathDeckMm(path)?.corners
    if (sections && sections.length >= 2) {
      const first = sections[0], last = sections[sections.length - 1]
      const firstWet = inWater?.(first.center), lastWet = inWater?.(last.center)
      const tipEnds = firstWet && lastWet ? [first, last]
        : firstWet ? [first]
          : [last]
      const bollardR = Math.min(width * 0.095, Math.max(58, 2.5 * pixel))
      for (const end of tipEnds) {
        for (const side of ['left', 'right'] as const) {
          const bx = end.center.x + (end[side].x - end.center.x) * 0.8
          const by = end.center.y + (end[side].y - end.center.y) * 0.8
          circle(ctx, bx, by, bollardR)
          ctx.fillStyle = style === 'lineArt' ? palette.paper : palette.wood
          ctx.fill()
          ctx.strokeStyle = palette.ink
          ctx.lineWidth = Math.max(pixel * 0.9, bollardR * 0.24)
          ctx.stroke()
          if (style !== 'lineArt') {
            circle(ctx, bx, by, bollardR * 0.42)
            ctx.fillStyle = palette.lightWood
            ctx.fill()
          }
        }
      }
    }
  }
  ctx.restore()
}

function deckOutline(ctx: Context, sections: PathSectionMm[]): void {
  ctx.beginPath()
  trace(ctx, [...sections.map(section => section.left), ...sections.map(section => section.right).reverse()], true)
}

function drawDeckRails(ctx: Context, corners: PathSectionMm[], palette: Palette, pixel: number, width: number, color = palette.lightWood): void {
  for (const side of ['left', 'right'] as const) {
    ctx.beginPath()
    trace(ctx, corners.map(section => ({ x: section.center.x + (section[side].x - section.center.x) * 0.87,
      y: section.center.y + (section[side].y - section.center.y) * 0.87 })))
    ctx.globalAlpha = 0.8
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.min(width * 0.09, Math.max(46, 1.7 * pixel))
    ctx.stroke()
    ctx.strokeStyle = color
    ctx.lineWidth *= color === palette.lightWood ? 0.44 : 0.72
    ctx.stroke()
  }
}

function drawInclinedPath(ctx: Context, path: PathV2, style: ArtStyle2D, pixel: number, surface?: SurfaceArtwork2D): void {
  const deck = measurePathDeckMm(path)
  if (!deck) return
  const { corners, fromElevationMm, toElevationMm } = deck
  const palette = palettes[style]
  ctx.save()
  deckOutline(ctx, corners)
  fillSurface(ctx, path.material, style, surface?.image, surface?.tileSizeMm)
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

function drawGrid(ctx: Context, visible: BoundsMm, grid: TacticalGridV2, pixel: number, style: ArtStyle2D, tactical: boolean, onPaper: boolean): void {
  const { kind, sizeMm, originMm } = grid
  if (kind === 'none' || !(sizeMm > 0) || !Number.isFinite(sizeMm + originMm.x + originMm.y)) return
  ctx.save()
  ctx.strokeStyle = tactical ? '#526778' : onPaper ? '#645746' : style === 'original' ? '#171c1b' : palettes[style].ink
  // Keep a grid readable when a high-resolution tactical image is scaled down to fit a screen.
  ctx.lineWidth = tactical ? Math.min(14 * pixel, Math.max(1.4 * pixel, sizeMm * 0.038))
    : Math.min(4.5 * pixel, Math.max(0.75 * pixel, sizeMm * 0.015))
  if (kind === 'hex') drawHexGrid(ctx, visible, grid, pixel, tactical ? 0.48 : 0.22)
  else drawSquareGrid(ctx, visible, originMm, sizeMm * Math.max(1, Math.ceil(5 * pixel / sizeMm)), tactical)
  ctx.restore()
}

function drawSquareGrid(ctx: Context, visible: BoundsMm, originMm: PointMm, step: number, tactical: boolean): void {
  const right = visible.x + visible.width, bottom = visible.y + visible.height
  const lastColumn = Math.floor((right - originMm.x) / step), lastRow = Math.floor((bottom - originMm.y) / step)
  const firstColumn = Math.ceil((visible.x - originMm.x) / step), firstRow = Math.ceil((visible.y - originMm.y) / step)
  if (![firstColumn, lastColumn, firstRow, lastRow].every(Number.isSafeInteger)) return
  for (const major of [false, true]) {
    ctx.globalAlpha = major ? (tactical ? 0.67 : 0.32) : (tactical ? 0.48 : 0.20)
    ctx.beginPath()
    for (let column = firstColumn; column <= lastColumn; column++) {
      if ((column % 5 === 0) !== major) continue
      const x = originMm.x + column * step
      ctx.moveTo(x, visible.y)
      ctx.lineTo(x, bottom)
    }
    for (let row = firstRow; row <= lastRow; row++) {
      if ((row % 5 === 0) !== major) continue
      const y = originMm.y + row * step
      ctx.moveTo(visible.x, y)
      ctx.lineTo(right, y)
    }
    ctx.stroke()
  }
}

function drawHexGrid(ctx: Context, visible: BoundsMm, grid: TacticalGridV2, pixel: number, alpha: number): void {
  const { sizeMm, originMm } = grid
  // Substituting larger hexagons would shift their edges. Hide them at scales where the cells are too small to read.
  if (sizeMm < 8 * pixel) return
  const radius = sizeMm / Math.sqrt(3), rowStep = sizeMm * Math.sqrt(3) / 2
  const left = (visible.x - originMm.x) / sizeMm - 0.5
  const right = (visible.x + visible.width - originMm.x) / sizeMm + 0.5
  const top = Math.ceil((visible.y - radius - originMm.y) / rowStep)
  const bottom = Math.floor((visible.y + visible.height + radius - originMm.y) / rowStep)
  if (![top, bottom, Math.ceil(left - bottom / 2), Math.floor(right - top / 2)].every(Number.isSafeInteger)) return
  ctx.globalAlpha = alpha
  ctx.beginPath()
  for (let row = top; row <= bottom; row++) {
    for (let column = Math.ceil(left - row / 2); column <= Math.floor(right - row / 2); column++) {
      const corners = hexCellCornersMm(hexCellCenterMm(grid, column, row), sizeMm)
      ctx.moveTo(corners[0].x, corners[0].y)
      // The adjacent cell contributes each of the three remaining edges.
      for (const { x, y } of corners.slice(1, 4)) ctx.lineTo(x, y)
    }
  }
  ctx.stroke()
}

function drawPropSymbol(ctx: Context, prop: PropAppearance2D, style: ArtStyle2D, packId: string): void {
  const theme = themePlanAppearance(packId)
  const c = style === 'original'
    ? { ...palettes.original, wood: theme.wood, lightWood: theme.lightWood, stone: theme.stone, metal: theme.metal }
    : palettes[style]
  const foliage = style === 'lineArt' ? undefined : theme.foliage?.[prop.category]
  const town = style === 'lineArt' ? { ...theme, wood: c.wood, lightWood: c.lightWood, stone: c.stone,
    metal: c.metal, water: c.water, cargo: c.paper, rope: c.ink, lamp: c.paper } : theme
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
    case 'street-lamp':
      mark(-25, 25, -25, -17, town.metal, 5)
      mark(-25, -17, 12, -17, town.metal, 5)
      oval(-25, 25, 7, 7, town.metal)
      if (town.neon) {
        rect(4, -25, 32, 12, town.metal, 2)
        mark(8, -19, 32, -19, town.lamp, 5)
      } else if (town.industrial) {
        rect(4, -28, 30, 20, town.lightWood, 7)
        mark(11, -18, 28, -18, town.lamp, 4)
      } else {
        polygon([[19, -34], [33, -26], [33, -10], [19, -2], [5, -10], [5, -26]], town.lamp)
        oval(19, -18, 5, 5, style === 'lineArt' ? c.paper : '#fff0ba')
      }
      break
    case 'stone-well':
      oval(0, 0, 41, 41, town.stone)
      oval(0, 0, 29, 29, town.water)
      for (let i = 0; i < 8; i++) {
        const angle = i * TAU / 8
        mark(Math.cos(angle) * 31, Math.sin(angle) * 31, Math.cos(angle) * 39, Math.sin(angle) * 39, town.metal, 2)
      }
      if (town.neon) {
        for (const x of [-18, -6, 6, 18]) {
          const half = Math.sqrt(27 ** 2 - x ** 2)
          mark(x, -half, x, half, town.lightWood, 3)
        }
      } else if (town.industrial) {
        oval(0, 0, 20, 20, town.lightWood)
        oval(0, 0, 17, 17, town.water)
        oval(0, 0, 9, 9, town.lightWood)
        oval(0, 0, 6, 6, town.water)
      } else if (town.canopy) {
        for (const y of [-24, 24]) {
          mark(-39, y, 0, y - 14, town.wood, 4)
          mark(0, y - 14, 39, y, town.wood, 4)
        }
        mark(0, -38, 0, 10, town.lightWood, 3)
      }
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
      polygon(needles(48, 1), foliage?.[0] ?? c.leaf)
      polygon(needles(33, -3), foliage?.[1] ?? (style === 'original' ? '#728859' : c.leaf))
      polygon(needles(19, -7), foliage?.[2] ?? (style === 'original' ? '#8c9a65' : c.paper))
      dot(0, -6, 4, c.ink)
      break
    }
    case 'broadleaf-tree':
    case 'willow-tree':
    case 'shrub': {
      const isWillow = prop.category === 'willow-tree'
      const isShrub = prop.category === 'shrub'
      const shade = foliage?.[0] ?? c.leaf
      const light = foliage?.[1] ?? (style === 'original' ? '#829759' : c.leaf)
      oval(0, 0, 41, 42, shade)
      for (const [x, y, r] of [[-23, 12, 22], [24, 11, 20], [-18, -17, 24], [19, -18, 23], [0, 21, 24], [1, -3, 26]]) {
        oval(x, y, r * (isWillow ? 0.84 : 1), r, y <= 0 ? light : shade, x * 0.02)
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
        const flower = prop.tint || !foliage ? dye : foliage[Math.abs(x) % foliage.length]
        for (let i = 0; i < 5; i++) dot(x + Math.cos(i * TAU / 5) * 8, y + Math.sin(i * TAU / 5) * 8, 6, flower)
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
    case 'fallen-log': {
      const appearance = theme.propShapes?.[prop.category]
      if (appearance?.kind === 'compact-car') {
        const original = style === 'original'
        const body = original ? prop.tint ?? appearance.body : c.cloth
        const glass = original ? appearance.glass : c.glass
        const tire = original ? appearance.tire : c.softInk
        const headlight = original ? appearance.headlight : c.paper
        const tailLight = original ? appearance.tailLight : c.softInk
        for (const y of [-49, 34]) {
          for (const x of [-46, 20]) rect(x, y, 26, 15, tire, 4)
        }
        for (const y of [-48, 37]) rect(21, y, 8, 11, body, 3)
        polygon([[-50, -31], [-45, -40], [35, -40], [46, -35], [50, -25],
          [50, 25], [46, 35], [35, 40], [-45, 40], [-50, 31]], body)
        polygon([[-33, -27], [-25, -35], [24, -35], [36, -28],
          [36, 28], [24, 35], [-25, 35], [-33, 27]], glass)
        polygon([[-22, -27], [21, -27], [24, -22], [24, 22], [21, 27], [-22, 27]], body)
        // The model's front bumper is on local +X.
        for (const y of [-29, 16]) {
          rect(42, y, 6, 13, headlight, 2)
          rect(-49, y, 5, 13, tailLight, 2)
        }
        break
      }
      rect(-43, -30, 82, 60, c.wood, 9)
      mark(-41, -15, 35, -21, c.ink, 3)
      mark(-38, 3, 32, -1, c.lightWood, 3)
      mark(-41, 20, 34, 15, c.ink, 2.5)
      oval(35, 1, 13, 29, c.lightWood)
      oval(36, 1, 7, 17, c.wood)
      break
    }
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
    case 'handcart':
      mark(-23, -18, -23, -47, town.wood, 4)
      mark(23, -18, 23, -47, town.wood, 4)
      rect(-34, -21, 68, 62, town.wood, 5)
      for (const y of [-6, 10, 26]) mark(-30, y, 30, y, town.lightWood, 2)
      for (const x of [-43, 39]) rect(x, -9, 4, 39, town.metal, 2)
      rect(-25, -12, 26, 27, town.lightWood, 5)
      rect(5, 6, 21, 24, style === 'lineArt' ? c.paper : '#e5d6ac', 3)
      mark(-21, 1, -2, 1, town.rope, 2)
      break
    case 'notice-board':
      for (const x of [-35, 35]) oval(x, 15, town.industrial ? 4 : 6, town.industrial ? 4 : 6, town.wood)
      rect(-44, -13, 88, 24, town.wood, 3)
      rect(-47, -21, 94, 9, town.lightWood, 2)
      if (town.neon) {
        mark(-41, -9, 41, -9, town.lamp, 3)
        mark(-41, 7, 41, 7, town.lamp, 2)
      } else {
        for (const x of [-27, -5, 17]) rect(x, -8, 13, 15, style === 'lineArt' ? c.paper : '#f1dfa4', 1)
        if (!town.industrial) mark(-44, -17, 44, -17, town.rope, 2)
      }
      break
    case 'wooden-fence':
      mark(-47, -3, 47, -3, town.wood, town.industrial ? 2 : 5)
      mark(-47, 4, 47, 4, town.lightWood, town.industrial ? 1.5 : 3)
      for (const x of [-43, -22, 0, 22, 43]) oval(x, 0, town.industrial ? 2.5 : 5.5,
        town.industrial ? 4 : 7, town.industrial ? town.metal : town.wood)
      break
    case 'hay-bale':
      rect(-42, -32, 84, 64, town.cargo, 12)
      if (town.neon) {
        mark(-31, -22, 30, 22, town.lightWood, 2)
        mark(-31, 22, 30, -22, town.lightWood, 2)
      } else {
        for (const y of [-23, -5, 13, 24]) mark(-31, y, 29, y - 3, town.lightWood, 1.3)
      }
      for (const y of [-14, 14]) mark(-41, y, 41, y, town.rope, 3.5)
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

function compareProps(a: PropV2, b: PropV2): number {
  return propLayerOrder2D[a.layer] - propLayerOrder2D[b.layer] || a.elevationMm - b.elevationMm
}

function propFootprint(prop: PropAppearance2D): { width: number; depth: number } {
  const scale = prop.scale ?? 1
  return { width: prop.sizeMm.width * scale, depth: prop.sizeMm.depth * scale }
}

const PROP_SHADOW_TRAVEL_MM = 850
const PROP_SHADOW_SCALE = 0.69

// Radius covers every rotation, including oversized artwork, shifted shadows and token bases.
export const queryProps = spatialQuery<WorldViewV2['props'][number]>((prop, gridSizeMm) => {
  const { width, depth } = propFootprint(prop)
  const token = prop.token && getTokenFootprintMm(prop.token, { sizeMm: gridSizeMm })
  let radius = Math.max(Math.hypot(width, depth) * 0.7 + (isWindTree(prop) ? 3500 : PROP_SHADOW_TRAVEL_MM),
    token ? Math.hypot(token.width, token.depth) / 2 : 0)
  if (prop.joint) for (const joint of Object.values(prop.joint.ends)) {
    for (const point of joint.polygonMm ?? []) radius = Math.max(radius, Math.hypot(point.x - prop.positionMm.x, point.y - prop.positionMm.y))
  }
  return pointBounds(prop.positionMm, radius)
})

export const queryTerrain = spatialQuery<TerrainAreaV2>(area => boundsOfPlanPoints(area.polygonMm))
export const queryRooms = spatialQuery<WorldViewV2['rooms'][number]>(room => boundsOfPlanPoints(room.polygonMm))
export const queryPaths = spatialQuery<PathV2>(path => boundsOfPlanPoints(path.centerlineMm,
  path.kind === 'road' || (path.kind === 'bridge' && !path.railing) ? path.widthMm / 2 : path.widthMm))
export const queryWalls = spatialQuery<WallV2>(wall => boundsOfPlanPoints([wall.startMm, wall.endMm],
  wall.thicknessMm / 2 + wall.openings.reduce((width, opening) => Math.max(width, opening.widthMm), 0)))
export const queryNotes = spatialQuery<WorldViewV2['notes'][number]>(note =>
  note.curvePointsMm?.length ? boundsOfPlanPoints([note.positionMm, ...note.curvePointsMm]) : pointBounds(note.positionMm))
export const queryDecals = spatialQuery<DecalV2>(decal => pointBounds(decal.positionMm, Math.hypot(decal.widthMm, decal.depthMm) / 2))
export const queryLights = spatialQuery<WorldViewV2['lights'][number]>(light => pointBounds(light.positionMm, light.radiusMm))
const queryMasks = spatialQuery<ResolvedMaskPolygonV2>(mask => boundsOfPlanPoints(mask.outerMm))
const propsByView = new WeakMap<readonly PropV2[], ReadonlySet<Id>>()
const sightlinesByProp = new WeakMap<PropV2, [PointMm, PointMm][]>()

function includesSelectedProp(props: readonly PropV2[], selectedIds: ReadonlySet<Id>): boolean {
  if (!selectedIds.size) return false
  let ids = propsByView.get(props)
  if (!ids || ids.size !== props.length) {
    ids = new Set(props.map(prop => prop.id))
    propsByView.set(props, ids)
  }
  for (const id of selectedIds) if (ids.has(id)) return true
  return false
}

function propSightlines(prop: PropV2): [PointMm, PointMm][] {
  let segments = sightlinesByProp.get(prop)
  if (!segments) {
    segments = transformPropSightlinesToWorldMm(prop)
    sightlinesByProp.set(prop, segments)
  }
  return segments
}

const querySightlines = spatialQuery<PropV2>(prop => prop.sightlineSegmentsMm?.length
  ? boundsOfPlanPoints(propSightlines(prop).flat()) : undefined)

const originalOrders = new WeakMap<readonly object[], ReadonlyMap<object, number>>()

function queryWithReplacements<T extends object>(query: (items: readonly T[], bounds: BoundsMm, padding: number, variant: number) => T[],
  items: readonly T[], visible: BoundsMm, padding: number, variant = 0, replacements?: PreviewReplacements<T>): T[] {
  const candidates = query(items, visible, padding, variant)
  if (!replacements?.size) return candidates
  const unchanged = candidates.filter(item => !replacements.has(item))
  const changed = query([...replacements.values()], visible, padding, variant)
  if (!changed.length) return unchanged
  let order = originalOrders.get(items)
  if (!order || order.size !== items.length) {
    order = new Map(items.map((item, i) => [item, i]))
    originalOrders.set(items, order)
  }
  const replacementOrder = new Map([...replacements].map(([old, next]) => [next, order.get(old)!]))
  const index = (item: T) => replacementOrder.get(item) ?? order.get(item)!
  return unchanged.concat(changed).sort((a, b) => index(a) - index(b))
}

// Both falloffs are defined in unit space. The placement transform is applied
// when filling, so a context needs only a small cached map per shadow tint.
const propShadows = new WeakMap<Context, Map<string, CanvasGradient>>()
function propShadow(ctx: Context, decoration: boolean, shadowColor?: string) {
  let gradients = propShadows.get(ctx)
  if (!gradients) propShadows.set(ctx, gradients = new Map())
  const [r, g, b] = hexToRgbChannels(shadowColor, [27, 24, 20])
  const key = `${decoration ? 1 : 0}:${r},${g},${b}`
  const existing = gradients.get(key)
  if (existing) return existing
  const shadow = ctx.createRadialGradient(0, 0, 0.27, 0, 0, 1)
  shadow.addColorStop(0, decoration ? `rgba(${r}, ${g}, ${b}, 0.23)` : `rgba(${r}, ${g}, ${b}, 0.43)`)
  shadow.addColorStop(0.65, `rgba(${r}, ${g}, ${b}, 0.23)`)
  shadow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)
  gradients.set(key, shadow)
  return shadow
}

function drawPropShadow(ctx: Context, prop: PropV2, view: WorldViewV2, sun: ReturnType<typeof mapLight>,
  transparent?: boolean, shadowColor?: string): void {
  const { width, depth } = propFootprint(prop)
  const height = prop.sizeMm.height * (prop.scale ?? 1)
  const raised = Math.max(0, prop.elevationMm - (prop.supportElevationMm ?? view.floor.elevationMm))
  const tree = isWindTree(prop)
  const offset = tree ? 0 : Math.min(PROP_SHADOW_TRAVEL_MM, (height * 0.24 + raised * 0.42) * sun.length)
  ctx.save()
  // A transparent crop can contain a prop with no ground underneath it.
  // Shade existing receivers without adding alpha to the empty pixels.
  if (transparent) ctx.globalCompositeOperation = 'source-atop'
  ctx.globalAlpha *= (0.30 + sun.opacity * 0.70) * (shadowColor ? 0.56 : 1)
  ctx.translate(prop.positionMm.x + sun.shadowX * offset, prop.positionMm.y + sun.shadowY * offset)
  ctx.rotate(prop.rotationDeg * DEG)
  const spread = tree ? 0.22 : shadowColor ? 0.53 : PROP_SHADOW_SCALE
  ctx.scale(width * spread, depth * spread)
  ctx.fillStyle = propShadow(ctx, !!prop.isDecoration, shadowColor)
  ctx.fillRect(-1, -1, 2, 2)
  ctx.restore()
}

function drawableThumbnail(image: HTMLImageElement | HTMLCanvasElement | undefined): image is HTMLImageElement | HTMLCanvasElement {
  if (!image) return false
  return 'naturalWidth' in image ? image.complete && image.naturalWidth > 0 : image.width > 0 && image.height > 0
}

// Keep an editor-sized mip for crowns drawn every frame. An export at a
// different scale can otherwise change the browser's cached image sampling.
const crownMips = new WeakMap<HTMLImageElement, Map<number, HTMLCanvasElement>>()
function crownImage(ctx: Context, image: HTMLImageElement, prop: PropV2, pixel: number) {
  const { width, depth } = propFootprint(prop)
  const density = ctx.canvas.ownerDocument?.defaultView?.devicePixelRatio ?? 1
  const size = Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(width, depth) * density / pixel)))
  if (size > 512 || size >= Math.max(image.naturalWidth, image.naturalHeight)) return image
  let levels = crownMips.get(image)
  if (!levels) crownMips.set(image, levels = new Map())
  let mip = levels.get(size)
  if (!mip) {
    mip = ctx.canvas.ownerDocument.createElement('canvas')
    const scale = size / Math.max(image.naturalWidth, image.naturalHeight)
    mip.width = Math.max(1, Math.round(image.naturalWidth * scale))
    mip.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const brush = mip.getContext('2d')!
    brush.imageSmoothingQuality = 'high'
    brush.drawImage(image, 0, 0, mip.width, mip.height)
    levels.set(size, mip)
  }
  return mip
}

// Drawing the same decoded asset at the editor's zoom and the export's scale can
// reuse a reduced image in Chromium. Read it at 1:1 once per export so the
// result is independent of zoom, split view and device pixel ratio.
function createExportTextures() {
  const copies = new Map<HTMLImageElement, HTMLCanvasElement>()
  let pixels = 0
  return (image: HTMLImageElement) => {
    const cached = copies.get(image)
    if (cached) return cached
    const size = image.naturalWidth * image.naturalHeight
    // Bound temporary storage to 16 MiB or one large source at a time.
    if (pixels + size > 4 * 1024 * 1024) {
      copies.clear()
      pixels = 0
    }
    const copy = document.createElement('canvas')
    copy.width = image.naturalWidth
    copy.height = image.naturalHeight
    const brush = copy.getContext('2d', { willReadFrequently: true })
    if (!brush) return image
    brush.imageSmoothingEnabled = false
    brush.drawImage(image, 0, 0)
    copies.set(image, copy)
    pixels += size
    return copy
  }
}

function paintProp(ctx: Context, prop: PropAppearance2D, style: ArtStyle2D, width: number, depth: number,
  image?: HTMLImageElement | HTMLCanvasElement, docPackId = 'fantasy-medieval'): void {
  if (hasModuleSymbol(prop)) {
    const c = palettes[style], theme = themePlanAppearance(resolveEntityPackId(prop.packId, docPackId))
    drawModuleSymbol(ctx, prop, width, depth, style === 'lineArt' ? { wood: c.wood, lightWood: c.lightWood,
      metal: c.metal, cargo: c.paper, lamp: c.paper, ink: c.ink, leaf: c.leaf } : { ...theme, ink: c.ink, leaf: c.leaf }, style === 'lineArt')
  } else if (drawableThumbnail(image)) {
    ctx.save()
    if (style === 'lineArt') ctx.filter = 'grayscale(1) contrast(1.2)'
    ctx.drawImage(image, -width / 2, -depth / 2, width, depth)
    ctx.restore()
  } else {
    ctx.save()
    ctx.scale(width / 100, depth / 100)
    drawPropSymbol(ctx, prop, style, resolveEntityPackId(prop.packId, docPackId))
    ctx.restore()
  }
}

function drawTokenFootprint(ctx: Context, { width, depth }: { width: number; depth: number }, pixel: number, emphasized: boolean,
  surface?: SurfaceAppearance2D): void {
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(-width / 2, -depth / 2, width, depth, Math.min(3 * pixel, width / 8, depth / 8))
  ctx.strokeStyle = (emphasized && surface?.halo) || '#183c39'
  ctx.lineWidth = 2.5 * pixel
  ctx.stroke()
  ctx.strokeStyle = emphasized ? (surface?.selection ?? SELECTION) : '#adf1e4'
  ctx.lineWidth = 1.2 * pixel
  ctx.setLineDash([5 * pixel, 3 * pixel])
  ctx.stroke()
  ctx.restore()
}

// At a few pixels across, repeated vector symbols dominate an overview redraw.
// Cache only plain symbols, never artwork, token appearances or player data.
const smallSymbols = new WeakMap<Document, Map<string, HTMLCanvasElement>>()
function smallSymbol(doc: Document, prop: PropV2, style: ArtStyle2D, spanPx: number, docPackId: string) {
  let symbols = smallSymbols.get(doc)
  if (!symbols) smallSymbols.set(doc, symbols = new Map())
  const size = Math.min(56, Math.max(8, 2 ** Math.ceil(Math.log2(spanPx * (doc.defaultView?.devicePixelRatio ?? 1)))))
  const packId = resolveEntityPackId(prop.packId, docPackId)
  const key = style + '/' + packId + '/' + prop.category + '/' + size
  let image = symbols.get(key)
  if (!image) {
    image = doc.createElement('canvas')
    image.width = image.height = size
    const brush = image.getContext('2d')!
    if (size < 56) {
      // Prefilter once per level instead of downsampling thousands of rotated
      // symbols from the full sheet on every pointer move.
      brush.imageSmoothingQuality = 'high'
      brush.drawImage(smallSymbol(doc, prop, style, Infinity, docPackId), 0, 0, size, size)
    } else {
      brush.translate(28, 28)
      brush.scale(0.5, 0.5)
      brush.lineJoin = 'round'
      drawPropSymbol(brush, prop, style, packId)
    }
    symbols.set(key, image)
  }
  return image
}

function airborneBadgeScale(pixel: number): number {
  return Math.max(0.55, Math.min(1, (1000 / pixel) / 12))
}

function drawProp(ctx: Context, prop: PropV2, view: WorldViewV2, opts: Render2DOptions, selected: boolean, pixel: number, sun: ReturnType<typeof mapLight>,
  image?: HTMLImageElement | HTMLCanvasElement, tokenFootprint?: { width: number; depth: number }, dx = 0, dy = 0, editor = false,
  surface?: SurfaceAppearance2D): void {
  const style = view.environment.artStyle2D
  const illustrated = opts.detailMode !== 'sketch' && style !== 'lineArt'
    && opts.tacticalContrast !== true && opts.backdropMode !== 'transparent-overlay'
  const effectivePackId = resolveEntityPackId(prop.packId, view.packId)
  const propStyleId = resolveCartographyStyleId(effectivePackId, style)
  const viewStyleId = resolveCartographyStyleId(view.packId, style)
  const { width, depth } = propFootprint(prop)
  const thumbnail = image ?? opts.bakedPropThumbnails?.get(prop.id)
  const airborneSymbol = prop.airborne && !drawableThumbnail(thumbnail)
  const canUseHeroSprite = illustrated && !airborneSymbol && !prop.token && !prop.textureAssetId
    && !thumbnail && !hasModuleSymbol(prop)
    && resolveMapStylePresetId(effectivePackId, style) !== undefined
    && !themePlanAppearance(effectivePackId).propShapes?.[prop.category]
    && hasIllustratedPropSprite(prop.category, propStyleId)
  const heroSprite = canUseHeroSprite
    ? getIllustratedPropSprite(ctx.canvas?.ownerDocument, {
      category: prop.category,
      styleId: propStyleId,
      packId: effectivePackId,
      seed: prop.modelSeed ?? cartographyHash(prop.id),
      aged: style === 'tea',
      tint: prop.tint ?? undefined,
      aspectRatio: width / Math.max(1, depth),
    })
    : undefined
  const small = !heroSprite && editor && !airborneSymbol && Math.max(width, depth) <= pixel * 22 && !prop.token && !thumbnail && !prop.tint && !hasModuleSymbol(prop)
    && ctx.canvas?.ownerDocument && style !== 'lineArt'
  const shouldShadow = !prop.airborne && style !== 'lineArt' && (
    heroSprite ? !isWindTree(prop) : (!small || !isWindTree(prop))
  )
  if (shouldShadow) {
    drawPropShadow(ctx, prop, view, sun, opts.transparentBackground, illustrated ? CARTOGRAPHY_STYLES[viewStyleId].shadow.color : undefined)
  }
  ctx.save()
  ctx.translate(prop.positionMm.x, prop.positionMm.y)
  if (dx || dy) {
    ctx.save()
    ctx.translate(dx, dy)
  }
  ctx.rotate(prop.rotationDeg * DEG)
  if (prop.mirrored) ctx.scale(1, -1)
  if (airborneSymbol) {
    ctx.save()
    ctx.rotate(-prop.rotationDeg * DEG)
    const badgeScale = airborneBadgeScale(pixel)
    const radius = Math.max(5 * pixel * badgeScale, Math.min(11 * pixel * badgeScale, Math.min(width, depth) / 3))
    ctx.fillStyle = '#15344d'
    ctx.strokeStyle = '#9bedfa'
    ctx.lineWidth = 1.5 * pixel * badgeScale
    circle(ctx, 0, 0, radius)
    ctx.fill()
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-radius * .4, 0)
    ctx.lineTo(0, -radius * .42)
    ctx.lineTo(radius * .4, 0)
    ctx.moveTo(0, -radius * .42)
    ctx.lineTo(0, radius * .46)
    ctx.stroke()
    ctx.restore()
  } else if (heroSprite) {
    ctx.drawImage(heroSprite, -width / 2, -depth / 2, width, depth)
  } else if (small) {
    const sprite = smallSymbol(ctx.canvas.ownerDocument, prop, style, Math.max(width, depth) * 1.12 / pixel, view.packId)
    ctx.imageSmoothingQuality = 'low'
    ctx.drawImage(sprite, -width * 0.56, -depth * 0.56, width * 1.12, depth * 1.12)
  } else paintProp(ctx, prop, style, width, depth, thumbnail, view.packId)
  if (dx || dy) {
    ctx.restore()
    ctx.rotate(prop.rotationDeg * DEG)
  } else if (prop.mirrored) {
    ctx.scale(1, -1)
  }
  if (tokenFootprint) drawTokenFootprint(ctx, tokenFootprint, pixel, selected, surface)
  if (selected || prop.id === opts.hoveredId) drawPropFrame(ctx, prop, view, opts, selected, pixel, surface)
  ctx.restore()
}

/** In the prop's rotated local coordinates, without any mirroring or wind offset. */
function drawPropFrame(ctx: Context, prop: PropV2, view: WorldViewV2, opts: Render2DOptions, selected: boolean,
  pixel: number, surface?: SurfaceAppearance2D) {
  const hasTransformFrame = view.audience === 'gm' && selected && opts.previewOverlay?.handles?.some(handle => handle.kind === 'scale')
  if (hasTransformFrame) return
  const { width, depth } = propFootprint(prop)
  const gap = pixel * 3
  const top = -depth / 2 - gap
  const color = selected ? (surface?.selection ?? SELECTION) : (surface?.hover ?? HOVER)
  ctx.beginPath()
  ctx.roundRect(-width / 2 - gap, top, width + gap * 2, depth + gap * 2, pixel * 3)
  strokeAccent(ctx, color, (selected ? 2 : 1.25) * pixel, pixel, surface?.halo)
  if (prop.id === opts.selectedId || prop.id === opts.selectedItem?.id) {
    line(ctx, 0, top, 0, top - 9 * pixel)
    circle(ctx, 0, top - 10 * pixel, 3.3 * pixel)
    ctx.fillStyle = surface?.selection ?? SELECTION
    ctx.fill()
    ctx.lineWidth = pixel
    ctx.strokeStyle = '#412e1c'
    ctx.stroke()
  }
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

function drawLockBadge(ctx: Context, pixel: number): void {
  const s = 5.2 * pixel
  ctx.save()
  ctx.fillStyle = '#3b2814'
  ctx.strokeStyle = '#ffd166'
  ctx.lineWidth = 1.4 * pixel
  circle(ctx, 0, 0, s * 1.45)
  ctx.fill()
  ctx.stroke()
  // Shackle
  ctx.strokeStyle = '#ffd166'
  ctx.lineWidth = 1.25 * pixel
  ctx.beginPath()
  ctx.arc(0, -s * 0.12, s * 0.48, Math.PI, 0)
  ctx.stroke()
  // Body
  ctx.fillStyle = '#ffd166'
  ctx.fillRect(-s * 0.65, -s * 0.12, s * 1.3, s * 0.92)
  ctx.fillStyle = '#3b2814'
  circle(ctx, 0, s * 0.34, s * 0.16)
  ctx.fill()
  ctx.restore()
}

function drawSwingArc(ctx: Context, pivotX: number, radius: number, dirX: 1 | -1, dirY: 1 | -1, angleRad: number,
  strokeStyle: string, lineWidth: number, alpha: number, dashed: boolean, pixel: number): void {
  const base = dirX === 1 ? 0 : Math.PI
  const end = base + dirX * dirY * angleRad
  ctx.save()
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = lineWidth
  ctx.globalAlpha *= alpha
  if (dashed) ctx.setLineDash([3 * pixel, 2.5 * pixel])
  ctx.beginPath()
  ctx.arc(pivotX, 0, radius, Math.min(base, end), Math.max(base, end))
  ctx.stroke()
  ctx.restore()
}

function drawOpeningLeaf(ctx: Context, pivotX: number, length: number, leafThickness: number, dirX: 1 | -1, dirY: 1 | -1,
  swingRad: number, fillStyle: string, strokeStyle: string, lineWidth: number, pixel: number,
  embeddedImg?: Artwork, translucent?: boolean, knobColor?: string): void {
  const x0 = dirX === 1 ? 0 : -length
  ctx.save()
  ctx.translate(pivotX, 0)
  ctx.rotate(dirX * dirY * swingRad)
  if (embeddedImg) {
    ctx.drawImage(embeddedImg, x0, -leafThickness / 2, length, leafThickness)
  } else {
    ctx.save()
    if (translucent) ctx.globalAlpha *= 0.62
    ctx.fillStyle = fillStyle
    ctx.fillRect(x0, -leafThickness / 2, length, leafThickness)
    ctx.restore()
  }
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = lineWidth
  ctx.strokeRect(x0, -leafThickness / 2, length, leafThickness)
  if (translucent && !embeddedImg) {
    ctx.save()
    ctx.strokeStyle = '#eaf8fb'
    ctx.lineWidth = Math.max(0.7 * pixel, leafThickness * 0.14)
    ctx.globalAlpha *= 0.72
    line(ctx, x0 + length * 0.14, -leafThickness * 0.16, x0 + length * 0.86, -leafThickness * 0.16)
    ctx.restore()
  } else if (!embeddedImg && !swingRad && length > 5 * leafThickness && leafThickness > 3 * pixel) {
    for (const f of [0.17, 0.83]) {
      const px = dirX === 1 ? length * f : -length * f
      line(ctx, px, -leafThickness / 2, px, leafThickness / 2)
    }
  }
  if (knobColor) {
    ctx.fillStyle = knobColor
    const knobOffset = length - Math.min(length / 4, 60)
    circle(ctx, dirX === 1 ? knobOffset : -knobOffset, 0, Math.min(leafThickness / 4, 1.45 * pixel))
    ctx.fill()
  }
  ctx.restore()
}

function drawOpeningBars(ctx: Context, xStart: number, span: number, barRadius: number, strokeStyle: string, fillStyle: string, lineWidth: number): void {
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = lineWidth
  line(ctx, xStart, 0, xStart + span, 0)
  const count = Math.max(2, Math.round(span / Math.max(120, barRadius * 4.2)))
  ctx.fillStyle = fillStyle
  for (let i = 1; i < count; i++) {
    const bx = xStart + (span * i) / count
    circle(ctx, bx, 0, barRadius)
    ctx.fill()
  }
}

function drawOpening(ctx: Context, opening: OpeningV2, thickness: number, angle: number, view: WorldViewV2, pixel: number, tactical: boolean,
  lookupTexture?: (id: Id | undefined) => Artwork | undefined): void {
  const c = palettes[view.environment.artStyle2D]
  const lineArt = view.environment.artStyle2D === 'lineArt'
  const width = opening.widthMm
  const lo = opening.centerOffsetMm - width / 2
  const hi = lo + width
  const jamb = Math.min(width / 6, Math.max(30, 1.65 * pixel))
  const gap = Math.max(0, width - jamb * 2)
  const dirY: 1 | -1 = opening.swingDirection === 'inward' ? -1 : 1
  const dirX: 1 | -1 = opening.hingeSide === 'right' ? -1 : 1
  const isOpen = opening.state === 'open'
  const embeddedImg = !lineArt && opening.assetRef?.source === 'embedded' ? lookupTexture?.(opening.assetRef.textureAssetId) : undefined
  const arcColor = tactical ? '#6f460f' : c.softInk
  const arcWidth = tactical ? Math.max(1.2 * pixel, thickness * 0.13) : 0.9 * pixel
  const arcAlpha = tactical ? 0.95 : 0.72
  const strokeMain = tactical ? '#17252e' : c.ink

  ctx.save()
  const isCavernMouth = opening.kind === 'door' && opening.style === 'cavern-mouth'
  if (isCavernMouth) {
    drawCavernMouthOpening2D(ctx, opening, thickness, resolveCartographyStyleId(view.packId, view.environment.artStyle2D), pixel)
  } else {
    ctx.lineWidth = tactical ? Math.max(pixel, thickness * 0.095) : pixel
    ctx.strokeStyle = strokeMain
    ctx.fillStyle = tactical ? '#f8f9f3' : opening.kind === 'window' ? c.stone : c.wood
    for (const x of [lo, hi - jamb]) {
      ctx.fillRect(x, -thickness / 2, jamb, thickness)
      ctx.strokeRect(x, -thickness / 2, jamb, thickness)
    }
  }

  if (!isCavernMouth && opening.kind === 'window') {
    const winStyle = opening.style ?? 'mullion'
    const sill = thickness * 0.7
    ctx.fillStyle = tactical ? '#a7dce9' : c.paper
    ctx.fillRect(lo + jamb, -sill / 2, gap, sill)
    if (embeddedImg) ctx.drawImage(embeddedImg, lo + jamb, -sill / 2, gap, sill)
    ctx.strokeRect(lo + jamb, -sill / 2, gap, sill)

    const { minute, lamps } = resolveVisuals(view.environment).light
    const { from, to, t } = daylightTime(view.environment, minute)
    const warmth = { dawn: 0.28, noon: 0, dusk: 0.82, night: 1 }
    const warm = Math.min(1, (warmth[from] * (1 - t) + warmth[to] * t) * lamps / 100)
    const drawGlassLines = (ys: readonly number[], lw: number) => {
      ctx.strokeStyle = tactical ? '#255c76' : c.glass
      ctx.lineWidth = lw
      for (const y of ys) line(ctx, lo + jamb, y, hi - jamb, y)
      if (warm && !tactical && !lineArt) {
        ctx.save()
        ctx.globalAlpha *= warm
        ctx.strokeStyle = CARTOGRAPHY_STYLES[resolveCartographyStyleId(view.packId, view.environment.artStyle2D)].atmosphere.windowGlowColor
        for (const y of ys) line(ctx, lo + jamb, y, hi - jamb, y)
        ctx.restore()
      }
    }

    if (winStyle === 'modern') {
      drawGlassLines([-sill * 0.22, sill * 0.22], tactical ? Math.max(pixel, sill * 0.1) : Math.min(sill * 0.22, 1.9 * pixel))
    } else if (winStyle === 'barred') {
      drawGlassLines([-sill / 4, sill / 4], tactical ? Math.max(pixel, sill * 0.08) : Math.min(sill * 0.18, 1.5 * pixel))
      drawOpeningBars(ctx, lo + jamb, gap, Math.min(sill * 0.2, Math.max(14, 1.2 * pixel)), strokeMain, tactical ? '#26343d' : c.metal, Math.max(pixel, sill * 0.1))
    } else if (winStyle === 'arched') {
      drawGlassLines([-sill / 4, sill / 4], tactical ? Math.max(pixel, sill * 0.09) : Math.min(sill * 0.2, 1.8 * pixel))
      ctx.strokeStyle = c.softInk
      ctx.lineWidth = 0.9 * pixel
      line(ctx, opening.centerOffsetMm, -sill / 2, opening.centerOffsetMm, sill / 2)
      ctx.beginPath()
      ctx.moveTo(lo + jamb, dirY * (sill / 2))
      ctx.quadraticCurveTo(opening.centerOffsetMm, dirY * (thickness * 0.85), hi - jamb, dirY * (sill / 2))
      ctx.stroke()
    } else if (winStyle === 'shuttered') {
      drawGlassLines([-sill / 4, sill / 4], tactical ? Math.max(pixel, sill * 0.09) : Math.min(sill * 0.2, 1.8 * pixel))
      ctx.strokeStyle = c.softInk
      ctx.lineWidth = 0.85 * pixel
      line(ctx, opening.centerOffsetMm, -sill / 2, opening.centerOffsetMm, sill / 2)
      const shutterLen = gap / 2
      const shutterThick = Math.max(24, Math.min(thickness * 0.36, Math.max(24, 2.8 * pixel)))
      const shutterFill = tactical ? '#c29258' : c.wood
      if (isOpen) {
        // Shutters swung open outward flanking both jambs
        const outY = dirY * (thickness / 2)
        for (const [px, sx] of [[lo + jamb, -1], [hi - jamb, 1]] as const) {
          ctx.save()
          ctx.translate(px, outY)
          ctx.rotate(sx * dirY * (-32 * DEG))
          ctx.fillStyle = shutterFill
          ctx.strokeStyle = strokeMain
          ctx.lineWidth = Math.max(pixel, shutterThick * 0.16)
          ctx.fillRect(sx === 1 ? 0 : -shutterLen, -shutterThick / 2, shutterLen, shutterThick)
          ctx.strokeRect(sx === 1 ? 0 : -shutterLen, -shutterThick / 2, shutterLen, shutterThick)
          ctx.restore()
        }
      } else {
        // Shutters folded closed over the window glass
        ctx.fillStyle = shutterFill
        ctx.strokeStyle = strokeMain
        ctx.lineWidth = Math.max(pixel, shutterThick * 0.16)
        ctx.fillRect(lo + jamb, -sill * 0.42, gap, sill * 0.84)
        ctx.strokeRect(lo + jamb, -sill * 0.42, gap, sill * 0.84)
        line(ctx, opening.centerOffsetMm, -sill * 0.42, opening.centerOffsetMm, sill * 0.42)
        ctx.strokeStyle = c.softInk
        ctx.lineWidth = 0.7 * pixel
        const slats = Math.max(2, Math.floor(gap / Math.max(110, 8 * pixel)))
        for (let i = 1; i < slats; i++) {
          const sx = lo + jamb + (gap * i) / slats
          line(ctx, sx, -sill * 0.38, sx, sill * 0.38)
        }
      }
    } else {
      // 'mullion' default
      drawGlassLines([-sill / 4, sill / 4], tactical ? Math.max(pixel, sill * 0.09) : Math.min(sill * 0.2, 1.8 * pixel))
      ctx.strokeStyle = c.softInk
      ctx.lineWidth = 0.85 * pixel
      line(ctx, opening.centerOffsetMm, -sill / 2, opening.centerOffsetMm, sill / 2)
    }

    // Standard casement open feedback for non-shuttered windows
    if (isOpen && winStyle !== 'shuttered') {
      const casementLen = gap / 2
      const openAngle = 55 * DEG
      const casementThick = Math.max(18, Math.min(thickness * 0.22, 2.2 * pixel))
      drawSwingArc(ctx, lo + jamb, casementLen, 1, dirY, openAngle, arcColor, 0.8 * pixel, 0.55, true, pixel)
      drawSwingArc(ctx, hi - jamb, casementLen, -1, dirY, openAngle, arcColor, 0.8 * pixel, 0.55, true, pixel)
      drawOpeningLeaf(ctx, lo + jamb, casementLen, casementThick, 1, dirY, openAngle, tactical ? '#d4f0f7' : c.glass, strokeMain, Math.max(0.9 * pixel, casementThick * 0.2), pixel, undefined, true)
      drawOpeningLeaf(ctx, hi - jamb, casementLen, casementThick, -1, dirY, openAngle, tactical ? '#d4f0f7' : c.glass, strokeMain, Math.max(0.9 * pixel, casementThick * 0.2), pixel, undefined, true)
    }
  } else if (!isCavernMouth) {
    const doorStyle = opening.style ?? 'single'
    const swing = isOpen ? 72 * DEG : 0
    const length = width - jamb
    const leafThickness = tactical ? thickness * 0.78
      : Math.min(thickness * 0.68, Math.max(swing ? 32 : thickness / 2, 3.2 * pixel))
    const leafStroke = tactical ? '#422409' : c.ink
    const leafFill = tactical ? '#ffda76' : c.lightWood
    const leafLine = Math.max(1.1 * pixel, leafThickness * 0.13)
    const pivotX = dirX === 1 ? lo + jamb / 2 : hi - jamb / 2

    if (doorStyle === 'archway') {
      // Overhead dashed archway across threshold, no door leaf
      ctx.save()
      ctx.strokeStyle = c.softInk
      ctx.lineWidth = Math.max(pixel, thickness * 0.08)
      ctx.setLineDash([3 * pixel, 2.5 * pixel])
      line(ctx, lo + jamb, -thickness * 0.26, hi - jamb, -thickness * 0.26)
      line(ctx, lo + jamb, thickness * 0.26, hi - jamb, thickness * 0.26)
      ctx.beginPath()
      ctx.moveTo(lo + jamb, 0)
      ctx.quadraticCurveTo(opening.centerOffsetMm, dirY * (thickness * 0.42), hi - jamb, 0)
      ctx.stroke()
      ctx.restore()
    } else if (doorStyle === 'double') {
      const halfLen = Math.max(20, (width - jamb) / 2)
      const leftPivot = lo + jamb / 2
      const rightPivot = hi - jamb / 2
      drawSwingArc(ctx, leftPivot, halfLen, 1, dirY, 72 * DEG, arcColor, arcWidth, isOpen ? arcAlpha : 0.36, !isOpen, pixel)
      drawSwingArc(ctx, rightPivot, halfLen, -1, dirY, 72 * DEG, arcColor, arcWidth, isOpen ? arcAlpha : 0.36, !isOpen, pixel)
      drawOpeningLeaf(ctx, leftPivot, halfLen, leafThickness, 1, dirY, swing, leafFill, leafStroke, leafLine, pixel, embeddedImg, false, c.ink)
      drawOpeningLeaf(ctx, rightPivot, halfLen, leafThickness, -1, dirY, swing, leafFill, leafStroke, leafLine, pixel, embeddedImg, false, c.ink)
    } else if (doorStyle === 'sliding') {
      const railY = dirY * (thickness * 0.22)
      ctx.save()
      ctx.strokeStyle = tactical ? '#26343d' : c.metal
      ctx.lineWidth = Math.max(pixel, thickness * 0.08)
      line(ctx, lo - gap * 0.15, railY, hi + gap * 0.15, railY)
      const slideShift = isOpen ? dirX * gap * 0.68 : 0
      const panelX = lo + jamb + slideShift
      const panelH = Math.max(24, Math.min(thickness * 0.46, 3 * pixel))
      if (embeddedImg) ctx.drawImage(embeddedImg, panelX, railY - panelH / 2, gap, panelH)
      else {
        ctx.fillStyle = leafFill
        ctx.fillRect(panelX, railY - panelH / 2, gap, panelH)
      }
      ctx.strokeStyle = leafStroke
      ctx.lineWidth = Math.max(pixel, panelH * 0.16)
      ctx.strokeRect(panelX, railY - panelH / 2, gap, panelH)
      ctx.restore()
    } else if (doorStyle === 'gate' || doorStyle === 'iron-bars') {
      const canSwing = doorStyle === 'gate' && isOpen
      const barRadius = Math.min(thickness * 0.18, Math.max(16, 1.5 * pixel))
      const railColor = tactical ? '#26343d' : c.metal
      const railWidth = Math.max(1.4 * pixel, thickness * 0.16)
      if (canSwing) {
        drawSwingArc(ctx, pivotX, length, dirX, dirY, swing, arcColor, arcWidth, arcAlpha, false, pixel)
        ctx.save()
        ctx.translate(pivotX, 0)
        ctx.rotate(dirX * dirY * swing)
        drawOpeningBars(ctx, dirX === 1 ? 0 : -length, length, barRadius, strokeMain, railColor, railWidth)
        ctx.restore()
      } else {
        if (doorStyle === 'gate') {
          drawSwingArc(ctx, pivotX, length, dirX, dirY, 72 * DEG, arcColor, arcWidth, 0.32, true, pixel)
        }
        drawOpeningBars(ctx, lo + jamb, gap, barRadius, strokeMain, railColor, railWidth)
      }
    } else if (doorStyle === 'glass') {
      drawSwingArc(ctx, pivotX, length, dirX, dirY, 72 * DEG, arcColor, arcWidth, isOpen ? arcAlpha : 0.36, !isOpen, pixel)
      drawOpeningLeaf(ctx, pivotX, length, leafThickness, dirX, dirY, swing, tactical ? '#a7dce9' : c.glass, tactical ? '#255c76' : c.ink, leafLine, pixel, embeddedImg, true)
    } else {
      // 'single' default
      drawSwingArc(ctx, pivotX, length, dirX, dirY, 72 * DEG, arcColor, arcWidth, isOpen ? arcAlpha : 0.36, !isOpen, pixel)
      drawOpeningLeaf(ctx, pivotX, length, leafThickness, dirX, dirY, swing, leafFill, leafStroke, leafLine, pixel, embeddedImg, false, c.ink)
    }
  }

  if (opening.secret && view.audience === 'gm') {
    ctx.strokeStyle = '#eeb460'
    ctx.lineWidth = 1.9 * pixel
    ctx.setLineDash([4 * pixel, 3 * pixel])
    ctx.strokeRect(lo, -thickness / 2 - 2 * pixel, width, thickness + 4 * pixel)
    ctx.setLineDash([])
    ctx.save()
    ctx.translate(opening.centerOffsetMm + (opening.locked ? -9 * pixel : 0), -thickness / 2 - 12 * pixel)
    ctx.rotate(-angle)
    tag(ctx, { x: 0, y: 0 }, 'S', pixel, '#eeb460', '#432b1c')
    ctx.restore()
  }
  if (opening.locked && view.audience === 'gm') {
    ctx.save()
    ctx.translate(opening.centerOffsetMm + (opening.secret ? 10 * pixel : 0), -thickness / 2 - 12 * pixel)
    ctx.rotate(-angle)
    drawLockBadge(ctx, pixel)
    ctx.restore()
  }
  ctx.restore()
}

function scalePlacement(ctx: Context, placement: EnvironmentMotion2D['placement'], id: string) {
  const part = placement?.get(id)
  if (part) ctx.transform(part.scale, 0, 0, part.scale, part.xMm * (1 - part.scale), part.yMm * (1 - part.scale))
}

function drawWalls(ctx: Context, spans: WallSpan[], view: WorldViewV2, pixel: number, tactical: boolean,
  placement?: EnvironmentMotion2D['placement'], lookupTexture?: (id: Id | undefined) => Artwork | undefined,
  styleId?: CartographyStyleId): void {
  const style = view.environment.artStyle2D
  const resolvedStyleId = styleId ?? resolveCartographyStyleId(view.packId, style)
  const c = palettes[style]
  const fenceWallIds = view.derivedRelations?.fenceWallIds?.length ? new Set(view.derivedRelations.fenceWallIds) : undefined
  if (style !== 'lineArt') {
    ctx.save()
    ctx.fillStyle = 'rgba(28, 24, 22, 0.26)'
    ctx.translate(pixel * 2, pixel * 3)
    for (const { wall, angle, bands } of spans) {
      if (fenceWallIds?.has(wall.id) || wall.style === 'cavern-rock' || wall.style === 'dungeon-stone') continue
      ctx.save()
      scalePlacement(ctx, placement, wall.id)
      ctx.translate(wall.startMm.x, wall.startMm.y)
      ctx.rotate(angle)
      for (const [lo, hi] of bands) ctx.fillRect(lo, -wall.thicknessMm / 2, hi - lo, wall.thicknessMm)
      ctx.restore()
    }
    ctx.restore()
  }
  const hatch = style === 'lineArt' && !tactical ? materialTile('wall-hatch', style) : undefined
  for (const { wall, angle, bands, openings } of spans) {
    if (fenceWallIds?.has(wall.id)) {
      const railWidth = Math.max(24, Math.min(wall.thicknessMm * 0.32, 60))
      const railColor = tactical ? '#5b6a6f' : style === 'lineArt' ? c.ink : c.wood
      const postColor = tactical ? '#27363e' : style === 'lineArt' ? c.paper : c.lightWood
      const postHalf = Math.max(pixel * 2.2, Math.min(wall.thicknessMm * 0.42, 75))
      ctx.save()
      scalePlacement(ctx, placement, wall.id)
      ctx.translate(wall.startMm.x, wall.startMm.y)
      ctx.rotate(angle)
      for (const [lo, hi] of bands) {
        const spanLen = hi - lo
        if (spanLen <= 0) continue
        ctx.lineCap = 'round'
        if (style !== 'lineArt') {
          ctx.strokeStyle = c.softInk
          ctx.lineWidth = railWidth + pixel * 0.9
          line(ctx, lo, 0, hi, 0)
        }
        ctx.strokeStyle = railColor
        ctx.lineWidth = style === 'lineArt' ? Math.max(1.2 * pixel, railWidth * 0.72) : railWidth
        line(ctx, lo, 0, hi, 0)
        const postCount = Math.max(1, Math.round(spanLen / 1200))
        ctx.fillStyle = postColor
        ctx.strokeStyle = c.ink
        ctx.lineWidth = Math.max(0.8 * pixel, pixel * 0.9)
        for (let i = 0; i <= postCount; i++) {
          const px = lo + (spanLen * i) / postCount
          ctx.fillRect(px - postHalf, -postHalf, postHalf * 2, postHalf * 2)
          ctx.strokeRect(px - postHalf, -postHalf, postHalf * 2, postHalf * 2)
        }
      }
      for (const opening of openings) drawOpening(ctx, opening, wall.thicknessMm, angle, view, pixel, tactical, lookupTexture)
      ctx.restore()
      continue
    }
    if (!tactical && (wall.style === 'cavern-rock' || wall.style === 'dungeon-stone')) {
      ctx.save()
      scalePlacement(ctx, placement, wall.id)
      ctx.translate(wall.startMm.x, wall.startMm.y)
      ctx.rotate(angle)
      for (const [lo, hi] of bands) drawCavernWallSegment2D(ctx, wall, lo, hi, resolvedStyleId, pixel)
      for (const opening of openings) drawOpening(ctx, opening, wall.thicknessMm, angle, view, pixel, tactical, lookupTexture)
      ctx.restore()
      continue
    }
    const half = wall.thicknessMm / 2
    const wood = wall.style === 'timber-cabin' || wall.style === 'plaster-timber'
    const paint = tactical ? '#27363e' : hatch ? (pattern(ctx, hatch, TILE_PX) ?? c.stone)
      : materialPaint(ctx, wood ? 'wood-floor' : wall.style === 'ruins-stone' ? 'basalt-floor' : 'stone-floor', style)
    ctx.save()
    scalePlacement(ctx, placement, wall.id)
    ctx.translate(wall.startMm.x, wall.startMm.y)
    ctx.rotate(angle)
    for (const [lo, hi] of bands) {
      ctx.fillStyle = paint
      ctx.fillRect(lo, -half, hi - lo, half * 2)
      ctx.strokeStyle = c.ink
      ctx.lineWidth = 1.35 * pixel
      ctx.strokeRect(lo, -half, hi - lo, half * 2)
      if (!tactical && wall.thicknessMm > 3 * pixel) {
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
    for (const opening of openings) drawOpening(ctx, opening, wall.thicknessMm, angle, view, pixel, tactical, lookupTexture)
    ctx.restore()
  }
}

const defaultGlows: Partial<Record<PropCategory, PropGlowV2>> = {
  'street-lamp': { color: '#ffba73', radiusMm: 3600, intensity: 1.0, flicker: 0.07 },
  lantern: { color: '#f9be72', radiusMm: 1850, intensity: 0.7 },
  campfire: { color: '#ff9949', radiusMm: 2600, intensity: 1.1 },
  'candle-cluster': { color: '#ffd58b', radiusMm: 1050, intensity: 0.52 },
  brazier: { color: '#ffad59', radiusMm: 1800, intensity: 0.85 },
}

function getPropGlow(prop: PropV2): PropGlowV2 | null | undefined {
  const glow = propFixtureGlow(prop)
  return glow === undefined ? defaultGlows[prop.category] : glow
}

const queryPropGlows = spatialQuery<WorldViewV2['props'][number]>(prop => {
  const glow = getPropGlow(prop)
  if (glow && glow.radiusMm > 0 && glow.intensity > 0) return pointBounds(propGlowPoint(prop), glow.radiusMm)
})

function lightGradient(ctx: Context, x: number, y: number, radius: number, color: string) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
  try {
    gradient.addColorStop(0, color)
    if (/^#[\da-f]{6}$/i.test(color)) {
      gradient.addColorStop(0.21, color + 'cf')
      gradient.addColorStop(0.57, color + '4d')
      gradient.addColorStop(0.86, color + '09')
    }
  } catch {
    gradient.addColorStop(0, '#ffb363')
  }
  gradient.addColorStop(1, 'transparent')
  return gradient
}

// Some drivers compile the first multi-stop radial gradient synchronously on
// the compositor. Reuse only the falloff. Occlusion and intensity stay live.
const lightImages = new WeakMap<Document, Map<string, HTMLCanvasElement>>()
function lightImage(doc: Document, color: string) {
  let images = lightImages.get(doc)
  if (!images) lightImages.set(doc, images = new Map())
  let image = images.get(color)
  if (!image) {
    image = doc.createElement('canvas')
    image.width = image.height = 256
    const brush = image.getContext('2d', { willReadFrequently: true })!
    brush.fillStyle = lightGradient(brush, 128, 128, 128, color)
    brush.fillRect(0, 0, 256, 256)
    if (images.size >= 16) images.delete(images.keys().next().value!)
    images.set(color, image)
  }
  return image
}

function drawLight(ctx: Context, center: PointMm, glow: PropGlowV2, strength: number, reach: ReturnType<typeof lightReach>,
  editor: boolean, maxAlpha = 0.42): void {
  const radius = glow.radiusMm
  if (!(radius > 0 && glow.intensity > 0)) return
  const distances = reach(center, radius, 128)
  ctx.save()
  if (distances.some(d => d < radius)) {
    ctx.beginPath()
    for (let i = 0; i < distances.length; i++) {
      const angle = i * Math.PI * 2 / distances.length
      ctx.lineTo(center.x + distances[i] * Math.cos(angle), center.y + distances[i] * Math.sin(angle))
    }
    ctx.closePath()
    ctx.clip()
  }
  ctx.globalAlpha = Math.min(maxAlpha, (1 - Math.exp(-glow.intensity * 0.45)) * strength * 0.65)
  if (editor && ctx.canvas?.ownerDocument) {
    // The smooth falloff needs only bilinear sampling. High quality filtering
    // can compile a new shader for the first clipped, enlarged screen blend.
    ctx.imageSmoothingQuality = 'low'
    ctx.drawImage(lightImage(ctx.canvas.ownerDocument, glow.color), center.x - radius, center.y - radius, radius * 2, radius * 2)
  } else {
    ctx.fillStyle = lightGradient(ctx, center.x, center.y, radius, glow.color)
    ctx.fillRect(center.x - radius, center.y - radius, radius * 2, radius * 2)
  }
  ctx.restore()
}

function drawAtmosphere(ctx: Context, view: WorldViewV2, visible: BoundsMm, transparent: boolean, lightSettings: ReturnType<typeof resolveVisuals>['light'],
  motion?: EnvironmentMotion2D, replacements?: PositionedReplacements, styleId?: CartographyStyleId, illustrated = false, preserveUnderlay = false): void {
  const { artStyle2D } = view.environment
  const lights = queryWithReplacements(queryLights, view.lights, visible, artStyle2D === 'lineArt' ? 100 : 0, 0, replacements?.lights)
  if (artStyle2D === 'lineArt') {
    ctx.save()
    ctx.strokeStyle = palettes.lineArt.softInk
    ctx.lineWidth = 25
    for (const light of lights) {
      if (maskedForPlayer(view, light.positionMm) || !nearBounds(light.positionMm, visible, 99)) continue
      circle(ctx, light.positionMm.x, light.positionMm.y, 85)
      ctx.stroke()
    }
    ctx.restore()
    return
  }
  const recipe = illustrated && styleId ? CARTOGRAPHY_STYLES[styleId].atmosphere : undefined
  const useStyleTint = !!recipe && (!transparent || styleId !== 'medieval-illustrated')
  ctx.save()
  if (transparent) ctx.globalCompositeOperation = 'source-atop'
  const { from, to, t } = daylightTime(view.environment, lightSettings.minute)
  const tints = useStyleTint
    ? { dawn: recipe.dawn, noon: recipe.noon, dusk: recipe.dusk, night: recipe.night }
    : { dusk: [91, 67, 99, 0.16], dawn: [195, 131, 89, 0.13], night: [23, 40, 82, 0.34], noon: [228, 196, 163, 0] }
  const tint = tints[from].map((v, i) => v + (tints[to][i] - v) * t)
  if (tint[3] && !preserveUnderlay) {
    ctx.fillStyle = 'rgba(' + tint.join(', ') + ')'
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
  const power = { dawn: 0.48, noon: 0.28, dusk: 0.68, night: 0.85 }
  const strength = (power[from] + (power[to] - power[from]) * t) * lightSettings.lamps / 100
  if (strength <= 0) { ctx.restore(); return }
  const lampBoost = recipe?.lampGlowBoost ?? 1
  const windowBoost = recipe?.windowGlowBoost ?? 1
  const windowGlowColor = recipe?.windowGlowColor ?? '#ffb551'
  const maxGlowAlpha = recipe ? 0.62 : 0.42
  if (!transparent) ctx.globalCompositeOperation = (illustrated || artStyle2D === 'original') ? 'screen' : 'source-over'
  const glows = queryWithReplacements(queryPropGlows, view.props, visible, 0, 0, replacements?.props).sort(compareProps)
  const paint = (target: Context) => {
    const reach = lightReach(view)
    for (const light of lights) {
      if (!maskedForPlayer(view, light.positionMm) && nearBounds(light.positionMm, visible, light.radiusMm)) {
        drawLight(target, light.positionMm, light, strength * lampBoost, reach, !!motion, maxGlowAlpha)
      }
    }
    for (const prop of glows) {
      const glow = getPropGlow(prop)
      const position = propGlowPoint(prop)
      if (glow && !maskedForPlayer(view, position)) drawLight(target, position, glow, strength * lampBoost, reach, !!motion, maxGlowAlpha)
    }
    for (const lamp of windowLights(view)) {
      if (!maskedForPlayer(view, lamp.positionMm) && nearBounds(lamp.positionMm, visible, lamp.radiusMm)) {
        drawLight(target, lamp.positionMm, { radiusMm: lamp.radiusMm, color: windowGlowColor, intensity: 1.35 },
          strength * 0.92 * windowBoost, reach, !!motion, maxGlowAlpha)
      }
    }
  }
  if (motion && !transparent && lights.length + glows.length >= 32) {
    motion.cache.lights.draw(ctx, [view.audience, view.privacyMasks, visible, view.walls, lights, glows, strength, styleId, illustrated], paint)
  } else paint(ctx)
  ctx.restore()
}

function traceMask(ctx: Context, mask: ResolvedMaskPolygonV2): void {
  trace(ctx, mask.outerMm, true)
  for (const hole of mask.holesMm) trace(ctx, hole, true)
}

export { pointInResolvedMask as pointInPrivacyMask2D }

export function maskedForPlayer(view: WorldViewV2, point: PointMm): boolean {
  if (view.audience !== 'player') return false
  const masks = view.privacyMasks.length >= MIN_INDEXED_ITEMS ? queryMasks(view.privacyMasks, pointBounds(point)) : view.privacyMasks
  return masks.some(mask => pointInResolvedMask(mask, point))
}

export function getPlayerEntrances2D(view: WorldViewV2): { id: Id; positionMm: PointMm }[] {
  if (view.audience !== 'player') return []
  return view.walls.flatMap(wall => {
    if (wall.roomIds.length > 1) return []
    const dx = wall.endMm.x - wall.startMm.x
    const dy = wall.endMm.y - wall.startMm.y
    const length = Math.hypot(dx, dy)
    if (!length) return []
    return wall.openings.flatMap(opening => {
      if (opening.kind !== 'door' || opening.secret && !opening.revealed) return []
      const fraction = opening.centerOffsetMm / length
      const positionMm = { x: wall.startMm.x + fraction * dx, y: wall.startMm.y + fraction * dy }
      return maskedForPlayer(view, positionMm) ? [] : [{ id: opening.id, positionMm }]
    })
  })
}

function drawMasks(ctx: Context, view: WorldViewV2, masks: readonly ResolvedMaskPolygonV2[], visible: BoundsMm, pixel: number): void {
  ctx.save()
  for (const mask of masks) {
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

function paintTag(ctx: Context, position: PointMm, text: string, pixel: number, fill: string, ink: string, width: number, maxTextWidth?: number): void {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.beginPath()
  ctx.roundRect(position.x - width / 2, position.y - 9 * pixel, width, 18 * pixel, 8 * pixel)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = 0.8 * pixel
  ctx.stroke()
  ctx.fillStyle = ink
  if (maxTextWidth === undefined) ctx.fillText(text, position.x, position.y + pixel * 0.25)
  else ctx.fillText(text, position.x, position.y + pixel * 0.25, maxTextWidth)
}

function tag(ctx: Context, position: PointMm, text: string, pixel: number, fill: string, ink: string): void {
  ctx.save()
  ctx.font = `600 ${11 * pixel}px system-ui, sans-serif`
  const width = Math.min(ctx.measureText(text).width + 14 * pixel, 224 * pixel)
  paintTag(ctx, position, text, pixel, fill, ink, width, width - 10 * pixel)
  ctx.restore()
}

function drawEntrance(ctx: Context, view: WorldViewV2, openingId: Id, visible: BoundsMm, unit: number): void {
  const entrance = getPlayerEntrances2D(view).find(door => door.id === openingId)
  if (!entrance || !nearBounds(entrance.positionMm, visible, 0)) return
  const { x, y } = entrance.positionMm
  const direction = y - visible.y < 35 * unit ? 1 : -1
  const labelX = Math.max(23 * unit + visible.x, Math.min(x, visible.x + visible.width - 23 * unit))
  const labelY = y + direction * 23 * unit
  ctx.save()
  ctx.strokeStyle = '#192c38'
  ctx.lineWidth = 3 * unit
  line(ctx, x, y, labelX, labelY)
  circle(ctx, x, y, 5 * unit)
  ctx.fillStyle = '#fff4ad'
  ctx.fill()
  ctx.stroke()
  tag(ctx, { x: labelX, y: labelY }, '入口', unit, '#fff4ad', '#192c38')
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

function drawNotes(ctx: Context, view: WorldViewV2, masks: readonly ResolvedMaskPolygonV2[], selectedIds: ReadonlySet<Id>,
  visible: BoundsMm, pixel: number, surface?: SurfaceAppearance2D, replacements?: PositionedReplacements): void {
  // A note's label can reach over a hundred CSS pixels beyond its pin at any zoom.
  const notes = queryWithReplacements(queryNotes, view.notes, visible, 120 * pixel, 0, replacements?.notes)
  if (!notes.length) return
  const c = palettes[view.environment.artStyle2D]
  const styleId = resolveCartographyStyleId(view.packId, view.environment.artStyle2D)
  ctx.save()
  if (view.audience === 'player') {
    // Intersect the visible complement of each mask so labels cannot draw over opaque coverage.
    for (const mask of masks) {
      ctx.beginPath()
      const { x, y, width, height } = view.boundsMm
      ctx.rect(x, y, width, height)
      traceMask(ctx, mask)
      ctx.clip('evenodd')
    }
  }
  for (const note of notes) {
    if (maskedForPlayer(view, note.positionMm)) continue
    const selected = selectedIds.has(note.id)
    if (note.pinNumber !== undefined) {
      drawEncounterPin2D(ctx, note, styleId, pixel, selected)
      continue
    }
    if (note.kind === 'label' && (note.curvePointsMm?.length || note.labelStyle || note.fontScale)) {
      drawStyledFreeLabel2D(ctx, note, styleId, pixel, selected)
      continue
    }
    const { x, y } = note.positionMm
    const fill = note.visibility === 'gm' || selected ? SELECTION : c.paper
    if (selected) {
      circle(ctx, x, y, 10 * pixel)
      strokeAccent(ctx, surface?.selection ?? SELECTION, 1.5 * pixel, pixel, surface?.halo)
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

function drawSupportOverlays(ctx: Context, view: WorldViewV2, props: readonly PropV2[], visible: BoundsMm,
  pixel: number, options: Render2DOptions, replacements?: PositionedReplacements): void {
  const warnings = view.audience === 'gm' ? new Set(options.supportWarnings) : undefined
  const badgeScale = airborneBadgeScale(pixel)
  const badgePixel = pixel * badgeScale
  const symbol = (position: PointMm, elevationMm: number, width: number, depth: number, rotation: number,
    airborne: boolean | undefined, unsupported: boolean) => {
    if ((!airborne && !unsupported) || !nearBounds(position, visible, Math.max(width, depth))) return
    if (view.audience === 'player' && maskedForPlayer(view, position)) return
    const x = Math.max(width / 2, 6 * badgePixel), y = Math.max(depth / 2, 6 * badgePixel)
    ctx.save()
    ctx.translate(position.x, position.y)
    ctx.rotate(rotation * DEG)
    if (airborne) {
      ctx.fillStyle = 'rgba(13, 31, 53, .24)'
      ctx.shadowColor = 'rgba(13, 31, 53, .42)'
      ctx.shadowBlur = 8 * badgeScale
      ctx.beginPath()
      ctx.ellipse(6 * badgePixel, 6 * badgePixel, x, y, 0, 0, 2 * Math.PI)
      ctx.fill()
      ctx.shadowBlur = 0
    }
    ctx.lineWidth = 2 * badgePixel
    ctx.strokeStyle = unsupported ? '#ff9d3f' : '#82e8fa'
    ctx.setLineDash([5 * badgePixel, 3 * badgePixel])
    ctx.strokeRect(-x, -y, x * 2, y * 2)
    ctx.restore()
    const height = elevationMm - view.floor.elevationMm
    const magnitude = (Math.abs(height) / 1000).toFixed(1)
    const direction = height > 0 ? '↑ ' : height < 0 && magnitude !== '0.0' ? '↓ ' : ''
    tag(ctx, { x: position.x, y: position.y - y - 9 * badgePixel },
      unsupported ? '失去支撑' : `${direction}${magnitude} m`,
      badgePixel, unsupported ? '#ffa14c' : '#15344d', unsupported ? '#352213' : '#d7faff')
  }
  for (const prop of props) {
    if (!prop.airborne && !warnings?.has(prop.id)) continue
    const { width, depth } = propFootprint(prop)
    symbol(prop.positionMm, prop.elevationMm, width, depth, prop.rotationDeg, prop.airborne, !!warnings?.has(prop.id))
  }
  for (const original of view.lights) {
    const light = replacements?.lights.get(original) ?? original
    symbol(light.positionMm, light.elevationMm, 12 * badgePixel, 12 * badgePixel, 0, light.airborne, !!warnings?.has(light.id))
  }
  if (!warnings?.size) return
  for (const room of view.rooms) {
    if (!warnings.has(room.id)) continue
    const bounds = boundsOfPlanPoints(room.polygonMm)
    if (bounds) symbol({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, 0, bounds.width, bounds.height, 0, false, true)
  }
  for (const wall of view.walls) {
    if (!warnings.has(wall.id)) continue
    const { startMm: a, endMm: b } = wall
    symbol({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 0, Math.hypot(b.x - a.x, b.y - a.y), wall.thicknessMm,
      Math.atan2(b.y - a.y, b.x - a.x) / DEG, false, true)
  }
  for (const path of view.paths) {
    if (!warnings.has(path.id)) continue
    const bounds = boundsOfPlanPoints(path.centerlineMm)
    if (bounds) symbol({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, 0,
      bounds.width + path.widthMm, bounds.height + path.widthMm, 0, false, true)
  }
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

const terrainBrushColors: Record<TerrainSculptConfig['mode'], string> = {
  raise: '#dd9735', lower: '#698ebd', smooth: '#77a981', flatten: '#9e7ac4',
  slope: '#68d9bd', erode: '#ff935e', cliff: '#df8852', ridge: '#ffd16b', canyon: '#80bef3',
  plateau: '#ebbe80', basin: '#99aef7', riverbed: '#62d9e8',
}

const naturalBrushColors: Record<NaturalSurfaceStrokeV2['kind'], string> = {
  biome: '#f9c879', wear: '#e29f74', wetness: '#8fc5ed', grass: '#b8e087', erase: '#eef0e8', lock: '#d9b7ef', unlock: '#e8cdf5',
}

/** Join edge midpoints with quadratic curves. Open strokes retain both sampled endpoints. */
function traceFreehand(ctx: Context, points: readonly PointMm[], closed: boolean): void {
  if (points.length < 3) {
    trace(ctx, points)
    return
  }
  const first = points[0], last = points[points.length - 1]
  if (closed) ctx.moveTo((last.x + first.x) / 2, (last.y + first.y) / 2)
  else ctx.moveTo(first.x, first.y)
  for (let i = closed ? 0 : 1; i < points.length - 1; i++) {
    const point = points[i], next = points[i + 1]
    ctx.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2)
  }
  if (closed) ctx.quadraticCurveTo(last.x, last.y, (last.x + first.x) / 2, (last.y + first.y) / 2)
  else ctx.lineTo(last.x, last.y)
}

function drawSketch(ctx: Context, sketch: NonNullable<PreviewOverlay2D['sketch']>, pixel: number): void {
  const { pointsMm, cursorMm, closed, closeHover, freehand, invalid } = sketch
  if (!pointsMm.length) return
  const ink = invalid ? '#ff7775' : '#adf1e4'
  const close = !!(closed || closeHover)
  ctx.save()
  ctx.strokeStyle = ink
  ctx.fillStyle = invalid ? 'rgba(235, 73, 72, 0.16)' : 'rgba(101, 214, 192, 0.22)'
  ctx.lineWidth = 2 * pixel
  ctx.setLineDash(freehand ? [] : [6 * pixel, 4 * pixel])
  ctx.beginPath()
  if (freehand) {
    const last = pointsMm[pointsMm.length - 1]
    const extend = cursorMm && !closeHover && (last.x !== cursorMm.x || last.y !== cursorMm.y)
    traceFreehand(ctx, extend ? [...pointsMm, cursorMm] : pointsMm, close)
  } else {
    trace(ctx, pointsMm)
    if (cursorMm && !closeHover) ctx.lineTo(cursorMm.x, cursorMm.y)
  }
  if (close && pointsMm.length >= 3) {
    ctx.closePath()
    ctx.fill()
  }
  ctx.stroke()
  ctx.setLineDash([])
  if (!freehand) {
    ctx.fillStyle = ink
    for (const point of sketch.placedPointsMm ?? pointsMm) {
      circle(ctx, point.x, point.y, 2.5 * pixel)
      ctx.fill()
    }
    const first = sketch.placedPointsMm?.[0]
    if (closed && first) {
      circle(ctx, first.x, first.y, 5 * pixel)
      ctx.stroke()
    }
  }
  if (closeHover && !freehand) {
    circle(ctx, pointsMm[0].x, pointsMm[0].y, 7 * pixel)
    ctx.stroke()
  }
  ctx.restore()
}

function drawPathDraft(ctx: Context, draft: Extract<PreviewOverlay2D, { kind: 'pathDraft' }>, pixel: number): void {
  const { pointsMm, pendingSegmentMm, widthMm } = draft
  const outline = '#183c39'
  const confirmed = '#adf1e4'
  const pending = '#ffd993'
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  const drawSegment = (points: readonly PointMm[], fill: string, color: string, dash: number[]) => {
    if (points.length < 2) return
    ctx.beginPath()
    trace(ctx, points)
    ctx.setLineDash([])
    ctx.strokeStyle = fill
    ctx.lineWidth = widthMm
    ctx.stroke()
    ctx.setLineDash(dash)
    ctx.strokeStyle = outline
    ctx.lineWidth = 4 * pixel
    ctx.stroke()
    ctx.strokeStyle = color
    ctx.lineWidth = 2 * pixel
    ctx.stroke()
  }
  drawSegment(pointsMm, 'rgba(101, 214, 192, 0.28)', confirmed, [])
  if (pendingSegmentMm) drawSegment(pendingSegmentMm, 'rgba(255, 217, 147, 0.16)', pending, [6 * pixel, 5 * pixel])
  ctx.setLineDash([])
  ctx.strokeStyle = outline
  ctx.lineWidth = 1.5 * pixel
  ctx.fillStyle = confirmed
  for (const point of pointsMm) {
    circle(ctx, point.x, point.y, point === pointsMm[0] ? 4.5 * pixel : 3.5 * pixel)
    ctx.fill()
    ctx.stroke()
  }
}

function drawScatter(ctx: Context, scatter: NonNullable<PreviewOverlay2D['scatter']>, pixel: number,
  style: ArtStyle2D, texture: (id?: Id) => Artwork | undefined, docPackId: string): void {
  const { centerMm, radiusMm, stamps } = scatter
  ctx.save()
  ctx.lineWidth = 1.5 * pixel
  ctx.fillStyle = 'rgba(101, 214, 192, 0.12)'
  circle(ctx, centerMm.x, centerMm.y, Math.max(0, radiusMm))
  ctx.fill()
  if (stamps?.length) {
    for (const prop of stamps) {
      const { width, depth } = propFootprint(prop)
      ctx.save()
      ctx.translate(prop.positionMm.x, prop.positionMm.y)
      ctx.rotate(prop.rotationDeg * DEG)
      if (prop.mirrored) ctx.scale(1, -1)
      ctx.globalAlpha *= 0.45
      paintProp(ctx, prop, style, width, depth, texture(prop.textureAssetId), docPackId)
      ctx.restore()
    }
  } else {
    ctx.fillStyle = 'rgba(173, 241, 228, 0.7)'
    ctx.strokeStyle = '#183c39'
    for (const point of scatter.pointsMm) {
      circle(ctx, point.x, point.y, 3.5 * pixel)
      ctx.fill()
      ctx.stroke()
    }
  }
  ctx.strokeStyle = '#adf1e4'
  ctx.setLineDash([6 * pixel, 4 * pixel])
  circle(ctx, centerMm.x, centerMm.y, Math.max(0, radiusMm))
  ctx.stroke()
  ctx.restore()
}

/** Draw outside the board clip so boundary vertices and rotation handles can be seen and picked. */
function drawHandles(ctx: Context, handles: readonly SelectionHandle2D[], surface?: SurfaceAppearance2D): void {
  const corners = handles.filter(handle => handle.kind === 'scale').sort((a, b) => a.index - b.index)
  const selection = surface?.selection ?? SELECTION
  ctx.lineWidth = 1.5
  if (corners.length === 4) {
    ctx.beginPath()
    trace(ctx, corners.map(corner => corner.screenPx), true)
    strokeAccent(ctx, selection, 1.5, 1, surface?.halo)
    const rotation = handles.find(handle => handle.kind === 'rotation')
    if (rotation) {
      const a = corners[0].screenPx, b = corners[1].screenPx
      line(ctx, (a.x + b.x) / 2, (a.y + b.y) / 2, rotation.screenPx.x, rotation.screenPx.y)
    }
  }
  for (const { kind, screenPx: { x, y } } of handles) {
    ctx.fillStyle = kind === 'rotation' ? selection : '#d4fff5'
    ctx.strokeStyle = '#183c39'
    if (kind === 'vertex') {
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = selection
    }
    if (kind === 'midpoint') {
      ctx.beginPath()
      ctx.moveTo(x, y - 6)
      ctx.lineTo(x + 6, y)
      ctx.lineTo(x, y + 6)
      ctx.lineTo(x - 6, y)
      ctx.closePath()
    } else if (kind === 'scale' || kind === 'opening-edge') {
      ctx.beginPath()
      ctx.rect(x - 4, y - 4, 8, 8)
    } else {
      circle(ctx, x, y, 4.5)
    }
    ctx.fill()
    ctx.stroke()
    if (kind === 'midpoint') {
      line(ctx, x - 2.5, y, x + 2.5, y)
      line(ctx, x, y - 2.5, x, y + 2.5)
    }
  }
}

function drawPreview(ctx: Context, preview: PreviewOverlay2D, style: ArtStyle2D, styleId: CartographyStyleId, pixel: number, grid: TacticalGridV2,
  texture: (id: Id | undefined, token?: boolean) => Artwork | undefined, docPackId: string, onPaper: boolean): void {
  const ink = onPaper ? PAPER_GUIDE : '#adf1e4'
  let label: { position: PointMm; text: string } | undefined
  ctx.save()
  ctx.strokeStyle = ink
  ctx.fillStyle = 'rgba(101, 214, 192, 0.22)'
  ctx.lineWidth = 2 * pixel
  ctx.setLineDash([6 * pixel, 4 * pixel])
  switch (preview.kind) {
    case 'pathDraft':
      drawPathDraft(ctx, preview, pixel)
      break
    case 'sightline':
      drawSightlines(ctx, [[preview.startMm, preview.endMm]], pixel)
      break
    case 'rect': {
      const x = Math.min(preview.startMm.x, preview.endMm.x)
      const y = Math.min(preview.startMm.y, preview.endMm.y)
      const w = Math.abs(preview.startMm.x - preview.endMm.x)
      const h = Math.abs(preview.startMm.y - preview.endMm.y)
      if (preview.variant === 'carve-erase') {
        ctx.strokeStyle = '#d95b43'
        ctx.fillStyle = 'rgba(224, 114, 72, 0.22)'
        ctx.setLineDash([6 * pixel, 4 * pixel])
      } else if (preview.variant === 'carve-add') {
        ctx.strokeStyle = onPaper ? '#356a4b' : '#9ee09f'
        ctx.fillStyle = 'rgba(130, 198, 128, 0.24)'
      }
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
      const carveVariant = preview.kind === 'polygon' ? preview.variant : undefined
      if (carveVariant === 'carve-erase') {
        ctx.strokeStyle = '#d95b43'
        ctx.fillStyle = 'rgba(224, 114, 72, 0.24)'
        ctx.setLineDash([6 * pixel, 4 * pixel])
      } else if (carveVariant === 'carve-add') {
        ctx.strokeStyle = onPaper ? '#356a4b' : '#9ee09f'
        ctx.fillStyle = 'rgba(138, 196, 126, 0.24)'
      }
      ctx.beginPath()
      const freehand = preview.kind !== 'line' && preview.freehand
      if (freehand && carveVariant !== 'carve-erase') ctx.setLineDash([])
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
      for (const point of freehand ? [] : points) {
        circle(ctx, point.x, point.y, 2.6 * pixel)
        ctx.save()
        ctx.fillStyle = carveVariant === 'carve-erase' ? '#d95b43' : carveVariant === 'carve-add' ? (onPaper ? '#356a4b' : '#9ee09f') : ink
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
    case 'propLine': {
      if (preview.pointsMm.length >= 2) {
        ctx.beginPath()
        trace(ctx, preview.pointsMm, false)
        ctx.stroke()
      }
      ctx.save()
      ctx.setLineDash([])
      for (const prop of preview.stamps) {
        const { width, depth } = propFootprint(prop)
        ctx.save()
        ctx.translate(prop.positionMm.x, prop.positionMm.y)
        ctx.rotate(prop.rotationDeg * DEG)
        if (prop.mirrored) ctx.scale(1, -1)
        ctx.globalAlpha = 0.56
        paintProp(ctx, prop, style, width, depth, texture(prop.textureAssetId, !!prop.token), docPackId)
        ctx.globalAlpha = 0.72
        ctx.strokeStyle = ink
        ctx.lineWidth = pixel * 1.1
        ctx.strokeRect(-width / 2, -depth / 2, width, depth)
        ctx.restore()
      }
      ctx.restore()
      if (preview.pointsMm.length >= 2) {
        const end = preview.pointsMm[preview.pointsMm.length - 1]
        label = { position: { x: end.x, y: end.y - 14 * pixel }, text: `${preview.stamps.length} 个` }
      }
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
      for (const prop of preview.group ?? [preview.prop]) {
        const { width, depth } = propFootprint(prop)
        ctx.save()
        ctx.translate(prop.positionMm.x, prop.positionMm.y)
        ctx.rotate(prop.rotationDeg * DEG)
        ctx.save()
        if (prop.mirrored) ctx.scale(1, -1)
        ctx.globalAlpha = 0.62
        ctx.setLineDash([])
        paintProp(ctx, prop, style, width, depth, texture(prop.textureAssetId, !!prop.token), docPackId)
        ctx.restore()
        if (prop.token) {
          ctx.save()
          ctx.globalAlpha = 0.5
          ctx.strokeRect(-width / 2, -depth / 2, width, depth)
          ctx.restore()
          drawTokenFootprint(ctx, getTokenFootprintMm(prop.token, grid), pixel, true)
        } else ctx.strokeRect(-width / 2, -depth / 2, width, depth)
        if (!preview.group && !preview.hud) tag(ctx, { x: 0, y: -depth / 2 - 13 * pixel },
          `${metres(width)} × ${metres(depth)} m · ${Math.round(prop.rotationDeg)}°`, pixel, '#183c39', '#adf1e4')
        ctx.restore()
      }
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
    case 'terrainBrush': {
      ctx.setLineDash([])
      ctx.fillStyle = ctx.strokeStyle = terrainBrushColors[preview.mode]
      ctx.lineWidth = 1.5 * pixel
      const { pointMm: { x, y }, shape, radiusMm: radius, startMm } = preview
      if (startMm) {
        ctx.beginPath()
        ctx.moveTo(startMm.x, startMm.y)
        ctx.lineTo(x, y)
        ctx.stroke()
      }
      function outline(r: number) {
        ctx.beginPath()
        if (shape === 'square') ctx.rect(x - r, y - r, 2 * r, 2 * r)
        else if (shape === 'diamond') {
          ctx.moveTo(x, y - r)
          ctx.lineTo(x + r, y)
          ctx.lineTo(x, y + r)
          ctx.lineTo(x - r, y)
          ctx.closePath()
        } else circle(ctx, x, y, r)
      }
      if (preview.hardness) {
        outline(preview.hardness * radius)
        ctx.globalAlpha = 0.65
        ctx.stroke()
      }
      outline(radius)
      ctx.globalAlpha = 0.18
      ctx.fill()
      ctx.globalAlpha = 0.94
      ctx.stroke()
      break
    }
    case 'naturalBrush': {
      const { pointMm, pointsMm, radiusMm, mode } = preview
      const color = naturalBrushColors[mode]
      ctx.setLineDash([])
      ctx.lineCap = 'round'
      ctx.globalAlpha = 0.22
      ctx.strokeStyle = ctx.fillStyle = color
      if (pointsMm.length > 1) {
        ctx.beginPath()
        trace(ctx, pointsMm)
        ctx.lineWidth = radiusMm * 2
        ctx.stroke()
      } else {
        circle(ctx, pointMm.x, pointMm.y, radiusMm)
        ctx.fill()
      }
      circle(ctx, pointMm.x, pointMm.y, Math.max(radiusMm, 4 * pixel))
      ctx.globalAlpha = 0.9
      ctx.strokeStyle = '#292824'
      ctx.lineWidth = 3 * pixel
      ctx.stroke()
      ctx.strokeStyle = color
      ctx.lineWidth = 1.3 * pixel
      ctx.stroke()
      break
    }
  }
  ctx.setLineDash([])
  if (preview.decalStamp) {
    const stamp = preview.decalStamp
    ctx.save()
    ctx.globalAlpha = 0.72
    drawStoryDecal2D(ctx, {
      id: '__preview-decal__',
      floorId: '',
      kind: stamp.kind,
      positionMm: stamp.positionMm,
      widthMm: stamp.widthMm,
      depthMm: stamp.depthMm,
      rotationDeg: stamp.rotationDeg,
      opacity: stamp.opacity,
      tint: stamp.tint,
      seed: stamp.seed,
      visibility: 'public',
    }, styleId, pixel, false)
    ctx.restore()
  }
  if (preview.curvedLabelDraft && preview.curvedLabelDraft.pointsMm.length >= 2) {
    const draft = preview.curvedLabelDraft
    ctx.save()
    ctx.strokeStyle = ink
    ctx.lineWidth = 1.5 * pixel
    ctx.setLineDash([5 * pixel, 4 * pixel])
    ctx.beginPath()
    trace(ctx, draft.pointsMm, false)
    ctx.stroke()
    ctx.setLineDash([])
    drawCurvedMapText2D(ctx, draft.text, draft.pointsMm, {
      styleId,
      labelStyle: draft.labelStyle,
      pixel,
      fontScale: draft.fontScale,
      selected: false,
      isWater: draft.labelStyle === 'river',
    })
    ctx.restore()
  }
  if (label && !preview.hud) tag(ctx, label.position, label.text, pixel, '#183c39', '#adf1e4')
  ctx.restore()
}

function nearBounds(point: PointMm, bounds: BoundsMm, margin: number): boolean {
  return point.x >= bounds.x - margin && point.x <= bounds.x + bounds.width + margin
    && point.y >= bounds.y - margin && point.y <= bounds.y + bounds.height + margin
}

function drawHighlights(ctx: Context, view: WorldViewV2, visible: BoundsMm, selectedIds: ReadonlySet<Id>,
  hoveredId: Id | null | undefined, props: readonly PropV2[], pixel: number, surface?: SurfaceAppearance2D, replacements?: PositionedReplacements,
  placement?: EnvironmentMotion2D['placement']): void {
  const ids = new Set(selectedIds)
  if (hoveredId) ids.add(hoveredId)
  if (!ids.size) return
  for (const prop of props) ids.delete(prop.id)
  if (!ids.size) return
  for (const note of queryWithReplacements(queryNotes, view.notes, visible, 120 * pixel, 0, replacements?.notes)) ids.delete(note.id)
  const selection = surface?.selection ?? SELECTION
  const hover = surface?.hover ?? HOVER
  ctx.save()
  for (const light of queryWithReplacements(queryLights, view.lights, visible, 9 * pixel, 0, replacements?.lights)) {
    if (!ids.delete(light.id) || maskedForPlayer(view, light.positionMm)) continue
    const selected = selectedIds.has(light.id)
    ctx.setLineDash([5 * pixel, 3 * pixel])
    circle(ctx, light.positionMm.x, light.positionMm.y, Math.max(7 * pixel, light.radiusMm))
    strokeAccent(ctx, selected ? selection : hover, (selected ? 1.8 : 1.15) * pixel, pixel, surface?.halo)
  }
  ctx.restore()
  if (!ids.size) return
  const rooms = queryRooms(view.rooms, visible, 2 * pixel)
  const terrain = queryTerrain(view.terrainAreas, visible, 2 * pixel)
  const paths = queryPaths(view.paths, visible, 2 * pixel)
  const walls = queryWalls(view.walls, visible, 2 * pixel)
  const masks = view.audience === 'gm' ? queryMasks(view.privacyMasks, visible, 2 * pixel) : []
  for (const id of ids) {
    const room = rooms.find(room => room.id === id)
    const area = terrain.find(area => area.id === id)
    const polygon = room?.polygonMm ?? area?.polygonMm
    const path = paths.find(path => path.id === id)
    const wall = walls.find(wall => wall.id === id || wall.openings.some(opening => opening.id === id))
    const mask = masks.find(mask => mask.id === id)
    if (!polygon && !path && !wall && !mask) continue
    ctx.save()
    scalePlacement(ctx, placement, id)
    const selected = selectedIds.has(id)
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
    strokeAccent(ctx, selected ? selection : hover, (selected ? 1.8 : 1.15) * pixel, pixel, surface?.halo)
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

function visibleSurfaces(view: WorldViewV2, visible: BoundsMm, pixel: number, grid: TacticalGridV2, replacements?: PositionedReplacements) {
  const terrain = queryTerrain(view.terrainAreas, visible, Math.max(380, 4 * pixel))
  // Paint visible liquids in shared visual order, including ties at different surface heights.
  if (terrain.some(area => area.kind === 'water')) {
    const order = new Map(canvasFluidField(view).areas.map((area, rank) => [area, rank]))
    terrain.sort((a, b) => a.kind === 'water' && b.kind === 'water'
      ? (order.get(b) ?? 0) - (order.get(a) ?? 0) : terrainAreaOrder(b, a))
  } else terrain.sort((a, b) => a.priority - b.priority)
  const rooms = queryRooms(view.rooms, visible, 5 * pixel).sort((a, b) => a.elevationMm - b.elevationMm)
  const props = queryWithReplacements(queryProps, view.props, visible, 18 * pixel, grid.sizeMm, replacements?.props)
    .filter(prop => !maskedForPlayer(view, prop.positionMm)).sort(compareProps)
  const underlay = view.floor.underlay
  return { terrain, rooms, props, underlay: underlay && overlapBounds(underlay.boundsMm, visible) ? underlay : undefined }
}

type VisibleSurfaces = ReturnType<typeof visibleSurfaces>

function drawBackdrop(ctx: Context, viewport: Viewport2D, style: ArtStyle2D, bounds: BoundsMm | undefined, surface?: SurfaceAppearance2D): void {
  let paint: string | CanvasGradient = surface?.table ?? palettes[style].table
  if (style === 'original' && !surface) {
    const wash = ctx.createLinearGradient(0, 0, viewport.widthPx * 0.75, viewport.heightPx)
    wash.addColorStop(0, '#38382f')
    wash.addColorStop(0.55, paint)
    wash.addColorStop(1, '#1b2020')
    paint = wash
  }
  ctx.fillStyle = paint
  ctx.fillRect(0, 0, viewport.widthPx, viewport.heightPx)
  if (surface === originalSurfaces.light && bounds) {
    // Keep the shadow in screen space, including when the board is a cached bitmap.
    const { x, y } = worldMmToScreen(bounds, viewport)
    const scale = viewport.zoomPxPerM / 1000
    const { a, b } = ctx.getTransform()
    const density = Math.hypot(a, b)
    ctx.save()
    ctx.shadowColor = 'rgba(42, 36, 22, 0.14)'
    ctx.shadowBlur = 16 * density
    ctx.shadowOffsetY = 5 * density
    ctx.fillStyle = surface.board
    ctx.fillRect(x, y, bounds.width * scale, bounds.height * scale)
    ctx.restore()
  }
}

function drawExpansion(ctx: Context, original: BoundsMm, expanded: BoundsMm, pixel: number, onPaper: boolean): void {
  ctx.save()
  ctx.beginPath()
  ctx.rect(expanded.x, expanded.y, expanded.width, expanded.height)
  ctx.rect(original.x, original.y, original.width, original.height)
  ctx.fillStyle = 'rgba(101, 214, 192, 0.24)'
  ctx.fill('evenodd')
  ctx.strokeStyle = onPaper ? PAPER_GUIDE : '#adf1e4'
  ctx.lineWidth = 2 * pixel
  ctx.setLineDash([7 * pixel, 5 * pixel])
  ctx.strokeRect(expanded.x, expanded.y, expanded.width, expanded.height)
  ctx.restore()
}

function drawCursorTag(ctx: Context, viewport: Viewport2D, x: number, y: number, text: string, invalid: boolean, reference = false): void {
  const margin = 2, padding = 7
  const available = viewport.widthPx - 2 * (margin + padding)
  if (available <= 0 || viewport.heightPx < 22) return
  ctx.save()
  ctx.font = '600 11px system-ui, sans-serif'
  let textWidth = ctx.measureText(text).width
  if (textWidth > available) {
    const characters = Array.from(text)
    do {
      characters.pop()
      text = `${characters.join('')}…`
      textWidth = ctx.measureText(text).width
    } while (textWidth > available && characters.length)
  }
  if (textWidth <= available) {
    const width = textWidth + 2 * padding
    const edge = width / 2 + margin
    const side = x + 12 + width <= viewport.widthPx - margin ? 1 : -1
    const labelX = Math.max(edge, Math.min(viewport.widthPx - edge, x + side * (12 + width / 2)))
    const labelY = Math.max(9 + margin, Math.min(viewport.heightPx - 9 - margin, y))
    const bg = invalid ? '#49272b' : reference ? '#123646' : '#183c39'
    const fg = invalid ? '#ffb0a9' : reference ? '#7de9ff' : '#adf1e4'
    paintTag(ctx, { x: labelX, y: labelY }, text, 1, bg, fg, width)
  }
  ctx.restore()
}

const guideLabels: Record<NonNullable<SnapGuide2D['kind']>, string> = {
  grid: '格点', endpoint: '端点', edge: '贴边', midpoint: '中点', align: '对齐', spacing: '等距', wall: '附墙',
  close: '闭合起点', shared: '共墙', angle: '角度约束',
}

function drawSnapGuide(ctx: Context, guide: SnapGuide2D, viewport: Viewport2D, onPaper: boolean): void {
  const { x, y } = worldMmToScreen(guide.pointMm, viewport)
  const crossFloor = Boolean(guide.referenceLabel)
  const ink = guide.invalid
    ? (onPaper ? '#a43f38' : '#ff8b82')
    : crossFloor
      ? (onPaper ? '#1b6d86' : '#5fe3ff')
      : (onPaper ? PAPER_GUIDE : '#adf1e4')
  const halo = onPaper ? originalSurfaces.light.halo : undefined
  const origin = guide.fromMm && worldMmToScreen(guide.fromMm, viewport)
  const showOffset = origin && Math.hypot(x - origin.x, y - origin.y) >= 4
  if (guide.segments?.length || showOffset) {
    ctx.beginPath()
    for (const [start, end] of guide.segments ?? []) {
      const a = worldMmToScreen(start, viewport), b = worldMmToScreen(end, viewport)
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
    }
    if (showOffset) {
      ctx.moveTo(origin.x, origin.y)
      ctx.lineTo(x, y)
    }
    ctx.setLineDash([5, 4])
    strokeAccent(ctx, ink, 1.5, 1, halo)
    ctx.setLineDash([])
  }

  ctx.beginPath()
  if (guide.invalid) {
    ctx.moveTo(x - 4, y - 4)
    ctx.lineTo(x + 4, y + 4)
    ctx.moveTo(x + 4, y - 4)
    ctx.lineTo(x - 4, y + 4)
  } else if (guide.kind === 'grid' || guide.kind === 'shared') ctx.rect(x - 4, y - 4, 8, 8)
  else if (guide.kind === 'endpoint' || guide.kind === 'spacing') {
    ctx.moveTo(x, y - 6)
    ctx.lineTo(x + 6, y)
    ctx.lineTo(x, y + 6)
    ctx.lineTo(x - 6, y)
    ctx.closePath()
  } else if (guide.kind === 'midpoint') {
    ctx.moveTo(x, y - 6)
    ctx.lineTo(x + 6, y + 4)
    ctx.lineTo(x - 6, y + 4)
    ctx.closePath()
  } else {
    const radius = guide.kind === 'close' ? 7 : guide.kind ? 4.5 : 2.5
    ctx.arc(x, y, radius, 0, Math.PI * 2)
    if (guide.kind === 'close') {
      ctx.moveTo(x + 2.5, y)
      ctx.arc(x, y, 2.5, 0, Math.PI * 2)
    }
  }
  strokeAccent(ctx, ink, 1.5, 0.75, halo ?? '#183c39')
}

/** The GM canvas and its hit tests share the same workspace visibility. */
export function visibleLayerView2D(view: WorldViewV2): WorldViewV2 {
  const layers = view.layers
  if (view.audience !== 'gm' || !layers?.some(layer => !layer.visible)) return view
  const visible = (entity: { layerId?: Id }) => !isLayerHidden(layers, entity.layerId)
  const filtered = projectEditorView(view, source => ({ ...source, layers: layers.filter(layer => layer.visible), rooms: source.rooms.filter(visible),
    escarpments: source.escarpments?.filter(visible),
    excavations: source.excavations?.filter(visible), enclosures: source.enclosures?.filter(visible),
    walls: source.walls.filter(visible), terrainAreas: source.terrainAreas.filter(visible), paths: source.paths.filter(visible),
    props: source.props.filter(visible), lights: source.lights.filter(visible), notes: source.notes.filter(visible),
    ...(source.decals ? { decals: source.decals.filter(visible) } : {}) }))
  if (view.excavations?.length || view.escarpments?.length || view.floor.surfaceHostFloorId) bindGeologyToView(filtered, geologyForView(view))
  return filtered
}

export function renderWorldView2D(ctx: CanvasRenderingContext2D, source: WorldViewV2, viewport: Viewport2D,
  options: Render2DOptions = {}, textureCache?: TextureCache2D, motion?: EnvironmentMotion2D, interactive = false): void {
  if (!textureCache) {
    textureCache = defaultTextureCaches.get(ctx)
    if (!textureCache) {
      textureCache = createTextureCache2D()
      defaultTextureCaches.set(ctx, textureCache)
    }
  }
  drawWorldView(ctx, visibleLayerView2D(source), viewport, options, textureCache, undefined, undefined, motion, interactive)
}

/** Bake only editor-local projections. No stage is available to the export path. */
export function prepareEditorStage(canvas: HTMLCanvasElement, view: WorldViewV2, viewport: Viewport2D,
  options: Render2DOptions, textures: TextureCache2D, stage: Stage2D) {
  const pixel = 1000 / viewport.zoomPxPerM
  const settings = resolveVisuals(view.environment)
  const sun = mapLight(view.environment, settings.light)
  const still = { ...options, selectedId: null, selectedItem: null, selectedItems: [],
    hoveredId: null, previewOverlay: undefined, overlayDrawers: undefined }
  const grid = options.grid ?? getTacticalGrid(view)
  return prepareStage2D(canvas, stage, view, viewport, (target, through) => {
    const visible = ({ id }: { id: string }) => (stage.parts.get(id)?.wave ?? 0) <= Math.min(3, through)
    const phase = projectEditorView(view, source => ({
      ...source, props: source.props.filter(p => !stage.parts.has(p.id) || (stage.parts.get(p.id)?.wave === 3 && through >= 3)),
      buildings: source.buildings.filter(visible),
      rooms: source.rooms.filter(visible), walls: source.walls.filter(visible),
      terrainAreas: source.terrainAreas.filter(visible).map(a =>
        through < 4 && a.furrowAngleDeg !== undefined && stage.parts.has(a.id) ? { ...a, furrowAngleDeg: undefined } : a),
      paths: source.paths.filter(visible), escarpments: source.escarpments?.filter(visible),
    }))
    // The relation pass can regenerate a bridge when the water is first added.
    const scene = through === 1 ? { ...phase, paths: phase.paths.filter(visible) } : phase
    drawWorldView(target, scene, viewport, still, textures)
  }, (target, props) => {
    if (props.some(isWindTree)) {
      daylightPainter(target, view, props, view.boundsMm, settings, pixel, undefined, true, options.detailMode)?.drawStill()
    }
    for (const prop of props.sort(compareProps)) {
      drawProp(target, prop, view, still, false, pixel, sun, textures.get(view.assets[prop.textureAssetId ?? '']),
        prop.token && getTokenFootprintMm(prop.token, grid), 0, 0, true)
    }
  })
}

export interface CameraRaster2D {
  viewport: Viewport2D
  canvas: HTMLCanvasElement
}

/** Reuse only the clipped board during a continuous camera gesture. The table
 * gradient stays in screen space. The editor drops this on every non-camera
 * invalidation (including texture completion, edits and audience changes). */
export function drawCameraMotion2D(ctx: Context, view: WorldViewV2, viewport: Viewport2D,
  options: Render2DOptions, textures: TextureCache2D, motion: EnvironmentMotion2D, raster?: CameraRaster2D): CameraRaster2D {
  const { widthPx, heightPx, zoomPxPerM, centerMm } = viewport
  const slice = matchingPlanSlice2D(view, options.planSlice)
  const bounds = slice?.layers.filter(isSolidPlanLayer).reduce((combined, layer) => {
    const b = layer.view.boundsMm
    const x = Math.min(b.x, combined.x), y = Math.min(b.y, combined.y)
    return { x, y, width: Math.max(b.x + b.width, combined.x + combined.width) - x,
      height: Math.max(b.y + b.height, combined.y + combined.height) - y }
  }, view.boundsMm) ?? view.boundsMm
  const scale = zoomPxPerM / 1000
  const board = worldMmToScreen(bounds, viewport)
  const width = bounds.width * scale, height = bounds.height * scale
  const covers = (cached: Viewport2D) => {
    const ratio = zoomPxPerM / cached.zoomPxPerM
    if (ratio < 0.8 || ratio > 1.25) return false
    const center = worldMmToScreen(cached.centerMm, viewport)
    const halfW = cached.widthPx * ratio / 2, halfH = cached.heightPx * ratio / 2
    return center.x - halfW <= Math.max(0, board.x - 4) && center.x + halfW >= Math.min(widthPx, board.x + width + 4)
      && center.y - halfH <= Math.max(0, board.y - 4) && center.y + halfH >= Math.min(heightPx, board.y + height + 4)
  }
  if (!raster || !covers(raster.viewport)) {
    // Include a small margin for objects entering the viewport without
    // allocating a bitmap of the entire map at close zoom.
    const w = Math.min(width + 16, widthPx + Math.min(384, widthPx * 0.4))
    const h = Math.min(height + 16, heightPx + Math.min(384, heightPx * 0.4))
    const canvas = raster?.canvas ?? ctx.canvas.ownerDocument.createElement('canvas')
    const density = Math.min(ctx.canvas.width / widthPx, Math.sqrt(4_000_000 / (w * h)), 4096 / Math.max(w, h))
    canvas.width = Math.ceil(w * density)
    canvas.height = Math.ceil(h * density)
    const buffer = canvas.getContext('2d')!
    // Rounding the backing size up must not change the symbol scale: the
    // same world-space layers are used at rest and on the first pan frame.
    buffer.scale(density, density)
    const frame = { widthPx: canvas.width / density, heightPx: canvas.height / density, zoomPxPerM, centerMm: {
      x: w >= width + 16 ? bounds.x + bounds.width / 2 : centerMm.x,
      y: h >= height + 16 ? bounds.y + bounds.height / 2 : centerMm.y,
    } }
    // Only the drawing target changes. Share the editor's sampled tiles and
    // rain field so the first middle-button move doesn't regenerate them.
    drawWorldView(buffer, view, frame, { ...options, hoveredId: null }, textures, undefined, undefined, motion, true, ctx)
    raster = { canvas, viewport: frame }
  }
  const center = worldMmToScreen(raster.viewport.centerMm, viewport)
  const ratio = zoomPxPerM / raster.viewport.zoomPxPerM
  const w = raster.viewport.widthPx * ratio, h = raster.viewport.heightPx * ratio
  ctx.save()
  const style = options.tacticalContrast ? 'lineArt' : view.environment.artStyle2D
  const surface = style === 'original' && options.surfaceTheme ? originalSurfaces[options.surfaceTheme] : undefined
  if (options.transparentBackground) ctx.clearRect(0, 0, widthPx, heightPx)
  else drawBackdrop(ctx, viewport, style, slice ? basePlanBoard(slice) : bounds, surface)
  ctx.drawImage(raster.canvas, center.x - w / 2, center.y - h / 2, w, h)
  ctx.restore()
  return raster
}

/** Position previews are transient overlays of the current, already layer-filtered editor snapshot. */
export function renderWorldPositionPreview2D(ctx: Context, view: WorldViewV2, viewport: Viewport2D,
  options: Render2DOptions, textures: TextureCache2D, replacements: PositionedReplacements, motion?: EnvironmentMotion2D): void {
  // The moving entity is transient, but the preview uses the live clock like the rest of the split view.
  drawWorldView(ctx, view, viewport, options, textures, undefined, replacements, motion, true)
}

function drawWorldView(...args: Parameters<typeof drawWorldSteps>) {
  for (const _step of drawWorldSteps(...args)) { /* Synchronous interaction or export. */ }
}

const opaquePlanCoverage = new WeakMap<WorldViewV2, ReturnType<typeof planLayerFootprints>>()
function playerMaskCover(view: WorldViewV2) {
  let coverage = opaquePlanCoverage.get(view)
  if (!coverage) {
    // A glass dome or a tree can have a wide picking footprint and still
    // leave a view of the lower floor. Only opaque surfaces cover a mask.
    const surfaces = bindGeologyToView({ ...view, props: [], paths: [], walls: [], enclosures: [],
      terrainAreas: view.terrainAreas.filter(area => area.kind !== 'water') }, geologyForView(view))
    coverage = planLayerFootprints(surfaces)
    opaquePlanCoverage.set(view, coverage)
  }
  return coverage
}

/** Isolate each staged drawing until masks and labels are complete. The
 * foreground and moving layers can then be published in a single operation. */
export function* drawOpeningPlan(ctx: Context, view: WorldViewV2, viewport: Viewport2D, options: Render2DOptions,
  textures: TextureCache2D, motion: EnvironmentMotion2D) {
  // A single-floor project, audience switch or raised deck may have no
  // speculative work. The fitted editor now knows its exact resolution.
  if (view.floor.nature && !motion.cache.surface.ground && !options.tacticalContrast) {
    const pixel = 1000 / viewport.zoomPxPerM
    const visible = visibleBoardRect(view.boundsMm, viewport, pixel)
    if (visible.width === view.boundsMm.width && visible.height === view.boundsMm.height) {
      prewarmPlanSamples(ctx.canvas.ownerDocument, view, pixel)
    }
  }
  const sheet = ctx.canvas.ownerDocument.createElement('canvas')
  sheet.width = ctx.canvas.width
  sheet.height = ctx.canvas.height
  const target = sheet.getContext('2d')!
  target.scale(sheet.width / viewport.widthPx, sheet.height / viewport.heightPx)
  yield* drawWorldSteps(target, view, viewport, options, textures, undefined, undefined, motion, false, undefined, true)
  return sheet
}

function* drawWorldSteps(ctx: Context, source: WorldViewV2, viewport: Viewport2D,
  options: Render2DOptions, textureCache: TextureCache2D, prepared?: VisibleSurfaces, replacements?: PositionedReplacements,
  motion?: EnvironmentMotion2D, interactive = false, cameraOwner?: Context, opening = false): Generator<void> {
  const slice = matchingPlanSlice2D(source, options.planSlice)
  if (!slice) {
    yield* drawFloorSteps(ctx, source, viewport, options, textureCache, prepared, replacements, motion, interactive, cameraOwner, opening)
    return
  }
  if (![viewport.zoomPxPerM, viewport.widthPx, viewport.heightPx].every(value => Number.isFinite(value) && value > 0)) return
  const style = options.tacticalContrast ? 'lineArt' : source.environment.artStyle2D
  const surface = style === 'original' && options.surfaceTheme ? originalSurfaces[options.surfaceTheme] : undefined
  const overlay = options.backdropMode === 'transparent-overlay'
  const transparent = overlay || options.transparentBackground
  const board = basePlanBoard(slice)
  ctx.clearRect(0, 0, viewport.widthPx, viewport.heightPx)
  if (!transparent && !cameraOwner) drawBackdrop(ctx, viewport, style, board, surface)
  const solid = slice.layers.filter(isSolidPlanLayer)
  const pixel = 1000 / viewport.zoomPxPerM
  const frame = { x: viewport.centerMm.x - viewport.widthPx * pixel / 2, y: viewport.centerMm.y - viewport.heightPx * pixel / 2,
    width: viewport.widthPx * pixel, height: viewport.heightPx * pixel }
  const cache = motion?.cache.slices ?? new PlanSliceCache2D()
  const edit = source.audience === 'gm' && !slice.readOnly
  const plain: Render2DOptions = { backdropMode: options.backdropMode, transparentBackground: options.transparentBackground,
    tacticalContrast: options.tacticalContrast, surfaceTheme: options.surfaceTheme, showBuildingRoofs: options.showBuildingRoofs,
    labelMode: options.labelMode, showGrid: false }
  const cloudBands = !transparent && style !== 'lineArt' ? [...slice.visibleLowClouds]
    .sort((a, b) => a.baseElevationMm - b.baseElevationMm) : []
  const sections = !overlay && slice.hostSections.length
    ? motion?.ground.forSlice(slice) ?? planDisplaySections2D(slice) : []
  const cutIds = new Set(slice.hostSections.flatMap(host => host.excavationIds))
  const worldTransform = () => {
    ctx.translate(viewport.widthPx / 2, viewport.heightPx / 2)
    ctx.scale(1 / pixel, 1 / pixel)
    ctx.translate(-viewport.centerMm.x, -viewport.centerMm.y)
  }
  const clouds = (elevationMm: number, view: WorldViewV2) => {
    const firstLater = cloudBands.findIndex(band => band.baseElevationMm > elevationMm)
    const bands = cloudBands.splice(0, firstLater < 0 ? cloudBands.length : firstLater)
    paintPlanLowClouds(ctx, view, viewport, bands, options.surfaceTheme, motion, interactive)
  }
  let lastView: WorldViewV2 | undefined
  for (const [i, layer] of solid.entries()) {
    const active = layer.floorId === slice.activeFloorId
    const display = layer.floorId === slice.displayFloorId
    let view = active ? source : visibleLayerView2D(layer.view)
    if (view.environment.artStyle2D !== source.environment.artStyle2D) {
      view = bindGeologyToView({ ...view, environment: { ...view.environment, artStyle2D: source.environment.artStyle2D } }, geologyForView(view))
    }
    clouds(layer.elevationMm, lastView ?? view)
    lastView = view
    const live = display ? motion : undefined
    const editable = active && edit
    const layerSurfaces = prepared ? visibleSurfaces(view, visibleBoardRect(view.boundsMm, viewport, pixel), pixel,
      options.grid ?? getTacticalGrid(view)) : undefined
    const worldOptions = { ...plain,
      hideFluidDecorations: editable && options.hideFluidDecorations,
      showNaturalProtection: editable && options.showNaturalProtection,
      traceOverlay: editable && options.traceOverlay,
      terrainAnalysis: editable ? options.terrainAnalysis ?? 'off' as const : 'off' as const,
      previewOverlay: editable && options.previewOverlay?.terrainDraft ? { terrainDraft: options.previewOverlay.terrainDraft } : undefined,
      bakedPropThumbnails: active ? options.bakedPropThumbnails : undefined,
    }
    const ground: SlicedGround2D = {
      showOcean: slice.showOcean,
      cutIds,
      sections: display ? sections : [],
      prepared: live?.ground.forView(layer.view),
    }
    const floorBoard = i === 0 && !!board
    if (!overlay) {
      const pass: PlanFloorPass2D = { kind: 'world', board: floorBoard, ground }
      if (display || !ctx.canvas?.ownerDocument) {
        yield* drawFloorSteps(ctx, view, viewport, worldOptions, textureCache, layerSurfaces, editable ? replacements : undefined,
          live, interactive, cameraOwner, opening, pass)
      } else {
        yield* cache.paint(ctx, `floor/${view.floor.id}`, [view, viewport, worldOptions, floorBoard, ground.showOcean, [...cutIds], layer.depthFade], function* (target) {
          yield* drawFloorSteps(target, view, viewport, worldOptions, textureCache, layerSurfaces, undefined, undefined, interactive, cameraOwner, opening, pass)
          if (layer.depthFade > 0) {
            target.save()
            target.globalCompositeOperation = 'source-atop'
            target.globalAlpha = layer.depthFade * .8
            target.fillStyle = style === 'lineArt' ? '#f3f3ef' : options.surfaceTheme === 'light' ? '#cfddd6' : '#95aebc'
            target.fillRect(0, 0, viewport.widthPx, viewport.heightPx)
            target.restore()
          }
        })
      }
    }
    if (i === solid.length - 1) clouds(Infinity, view)
    const above = solid.slice(i + 1)
    ctx.save()
    try {
      if (above.length) {
        const transform = ctx.getTransform()
        worldTransform()
        for (const layer of above) clipOutsidePlanFootprints(ctx, frame, planLayerFootprints(visibleLayerView2D(layer.view)))
        ctx.setTransform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f)
      }
      if (display) {
        const environment = live?.preview ? { ...view.environment, visuals3D: live.preview } : view.environment
        yield* paintPlanCues(ctx, viewport, view, slice, options.surfaceTheme, cache, environment, options.labelMode)
      }
      const decoration = { ...(editable ? options : plain), showGrid: display && (options.showGrid ?? true), grid: options.grid,
        gridSizeMm: options.gridSizeMm, entranceOpeningId: display ? options.entranceOpeningId : undefined,
        terrainAnalysis: overlay && editable ? options.terrainAnalysis : undefined,
        previewOverlay: editable && options.previewOverlay ? { ...options.previewOverlay,
          terrainDraft: overlay ? options.previewOverlay.terrainDraft : undefined } : undefined }
      yield* drawFloorSteps(ctx, view, viewport, decoration, textureCache, layerSurfaces, editable ? replacements : undefined, live,
        interactive, cameraOwner, false, { kind: 'editor' })
    } finally { ctx.restore() }
    if (view.audience === 'player' && view.privacyMasks.length) {
      const visible = visibleBoardRect(view.boundsMm, viewport, pixel)
      if (visible.width <= 0 || visible.height <= 0) continue
      ctx.save()
      try {
        ctx.globalAlpha = 1
        ctx.globalCompositeOperation = 'source-over'
        ctx.filter = 'none'
        ctx.shadowColor = 'transparent'
        worldTransform()
        ctx.beginPath()
        ctx.rect(visible.x, visible.y, visible.width, visible.height)
        ctx.clip()
        if (overlay) for (const layer of above) clipOutsidePlanFootprints(ctx, frame, playerMaskCover(visibleLayerView2D(layer.view)))
        drawMasks(ctx, view, queryMasks(view.privacyMasks, visible, 2 * pixel), visible, pixel)
      } finally { ctx.restore() }
    }
  }
}

type PlanFloorPass2D = { kind: 'world'; board: boolean; ground: SlicedGround2D } | { kind: 'editor' }

function* drawFloorSteps(ctx: Context, source: WorldViewV2, viewport: Viewport2D,
  options: Render2DOptions, textureCache: TextureCache2D, prepared?: VisibleSurfaces, replacements?: PositionedReplacements,
  motion?: EnvironmentMotion2D, interactive = false, cameraOwner?: Context, opening = false, pass?: PlanFloorPass2D): Generator<void> {
  const { centerMm, zoomPxPerM, widthPx, heightPx } = viewport
  if (![zoomPxPerM, widthPx, heightPx].every(value => Number.isFinite(value) && value > 0)) return
  const pixel = 1000 / zoomPxPerM
  const drawers = options.overlayDrawers
  const cssToBitmap = drawers?.length ? ctx.getTransform() : undefined
  const tactical = options.tacticalContrast === true
  const view = tactical && source.environment.artStyle2D !== 'lineArt'
    ? { ...source, environment: { ...source.environment, artStyle2D: 'lineArt' as const } } : source
  const style = view.environment.artStyle2D
  const styleId = resolveCartographyStyleId(view.packId, style)
  const cartography = CARTOGRAPHY_STYLES[styleId]
  const palette = palettes[style]
  const surface = style === 'original' && options.surfaceTheme ? originalSurfaces[options.surfaceTheme] : undefined
  const onPaper = surface === originalSurfaces.light
  const preview = view.audience === 'gm' ? options.previewOverlay : undefined
  const guide = (options.showGuides ?? true) ? preview?.guide : undefined
  const expansion = preview?.expansion
  const originalBounds = view.boundsMm
  const bounds = expansion?.boundsMm ?? originalBounds
  const visible = visibleBoardRect(bounds, viewport, pixel)
  const overlay = pass ? pass.kind === 'editor' : options.backdropMode === 'transparent-overlay'
  const transparent = overlay || options.transparentBackground === true
  const illustrated = options.detailMode !== 'sketch' && style !== 'lineArt' && !tactical && !overlay
  const grid = options.grid ?? getTacticalGrid(view)
  const exportTexture = prepared && createExportTextures()
  const texture = (id: Id | undefined, token = false) => {
    if (id === undefined || (style === 'lineArt' && !token)) return
    const image = textureCache.get(view.assets[id])
    return image && exportTexture ? exportTexture(image) : image
  }
  const surfaceArtwork = (ref: SurfaceAssetRefV2 | null | undefined, legacyAssetId?: Id): SurfaceArtwork2D | undefined => {
    if (style === 'lineArt') return undefined
    if (ref) {
      const tileSizeMm = ref.tileSizeMm ?? TILE_MM
      if (ref.source === 'embedded') {
        const image = texture(ref.assetId)
        if (image) return { image, tileSizeMm }
      } else if (ref.source === 'pack') {
        const url = resolvePackSurfaceUrl(ref)
        const raw = url ? textureCache.getUrl?.(url) : undefined
        const image = raw && exportTexture ? exportTexture(raw) : raw
        if (image) return { image, tileSizeMm }
      }
    }
    if (legacyAssetId !== undefined) {
      const image = texture(legacyAssetId)
      if (image) return { image, tileSizeMm: TILE_MM }
    }
    return undefined
  }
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
    if (!pass) {
      ctx.clearRect(0, 0, widthPx, heightPx)
      if (!transparent && !cameraOwner) drawBackdrop(ctx, viewport, style, bounds, surface)
    }
    ctx.translate(widthPx / 2, heightPx / 2)
    ctx.scale(1 / pixel, 1 / pixel)
    ctx.translate(-centerMm.x, -centerMm.y)
    if (!transparent && (!pass || pass.kind === 'world' && pass.board)) {
      if (pass || !onPaper || cameraOwner) {
        ctx.fillStyle = surface?.board ?? (illustrated && styleId === 'pen-parchment'
          ? (style === 'tea' ? cartography.paper.agedBase : cartography.paper.base)
          : palette.board)
        ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height)
      }
      ctx.strokeStyle = surface?.frame ?? palette.frame
      ctx.lineWidth = 2.6 * pixel
      ctx.strokeRect(originalBounds.x, originalBounds.y, originalBounds.width, originalBounds.height)
    }
    if (expansion && pass?.kind !== 'world') drawExpansion(ctx, originalBounds, bounds, pixel, onPaper)
    if (visible.width <= 0 || visible.height <= 0) return
    ctx.beginPath()
    ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height)
    ctx.clip()

    const terrainPatches = view.floor.terrainDomain === 'patches' ? planPatchOutlines(source) : undefined
    const patchOutlines = !preview?.terrainDraft ? terrainPatches : undefined
    const clipPatches = (target: Context) => {
      if (!terrainPatches) return
      target.beginPath()
      tracePlanFootprints(target, terrainPatches)
      target.clip('evenodd')
    }
    function* drawRelief(target: Context, field: TerrainHeightfieldV2 | undefined, analysis: TerrainAnalysis | undefined) {
      if (!patchOutlines) {
        yield* drawHeightfield(target, field, style, visible, pixel, analysis)
        return
      }
      if (!patchOutlines.length) return
      target.save()
      try {
        target.beginPath()
        for (const patch of patchOutlines) {
          for (const outline of patch) trace(target, outline, true)
        }
        target.clip('evenodd')
        yield* drawHeightfield(target, field, style, visible, pixel, analysis)
      } finally {
        target.restore()
      }
    }
    const { terrain, rooms, props, underlay } = prepared ?? visibleSurfaces(view, visible, pixel, grid, replacements)
    const paintGrid = () => {
      if (options.showGrid ?? true) {
        drawGrid(ctx, visible, options.grid === undefined && options.gridSizeMm !== undefined
          ? { ...grid, sizeMm: options.gridSizeMm } : grid, pixel, style, tactical, onPaper)
      }
    }
    if (overlay) {
      paintGrid()
      if (options.onionSkin && (view.audience === 'gm' || options.onionSkin.view.audience === 'player')) {
        drawOnionSkin2D(ctx, options.onionSkin, viewport)
      }
      if (view.decals?.length) {
        const decalView = replacements?.decals?.size
          ? { ...view, decals: view.decals.map(decal => replacements.decals!.get(decal) ?? decal) }
          : view
        drawStoryDecals2D(ctx, decalView, styleId, visible, pixel, selectedIds)
      }
      for (const prop of props) {
        const selected = selectedIds.has(prop.id)
        if (!selected && prop.id !== options.hoveredId) continue
        if (view.audience === 'player' && maskedForPlayer(view, prop.positionMm)) continue
        ctx.save()
        ctx.translate(prop.positionMm.x, prop.positionMm.y)
        ctx.rotate(prop.rotationDeg * DEG)
        drawPropFrame(ctx, prop, view, options, selected, pixel, surface)
        ctx.restore()
      }
      if (preview?.terrainDraft || options.terrainAnalysis) {
        yield* drawRelief(ctx, preview?.terrainDraft ?? view.floor.heightfield,
          view.audience === 'gm' ? options.terrainAnalysis : undefined)
      }
    } else {
      yield
      const traceOverlay = view.audience === 'gm' && options.traceOverlay === true
      const underlayImage = underlay && textureCache.get(view.assets[underlay.assetId])
      const hideDecorations = view.audience === 'gm' && options.hideFluidDecorations === true
      const paintView = motion && motion.preview !== null && view.audience === 'gm'
        ? { ...view, environment: { ...view.environment, visuals3D: motion.preview } } : view
      const settings = resolveVisuals(paintView.environment)
      const sun = mapLight(view.environment, settings.light)
      const partial = pass?.kind === 'world' && !pass.board
      const local = style !== 'lineArt' && !traceOverlay && !transparent
        ? planEnvironment(source, localEnvironment(paintView, view.audience === 'gm' ? motion?.draft : undefined)) : undefined
      const useNature = view.floor.nature && view.floor.nature.enabled !== false
      // Resolve visible banks and buildings while the worker samples the
      // floor. Static and animated water share the exact same flow strokes.
      // Compositing order, including the final privacy mask, is unchanged.
      const environmentVisible = !tactical && style !== 'lineArt' && !traceOverlay && !options.showNaturalProtection && !transparent
      const water = motion && environmentVisible
        ? yield* prepareWaterPainter(paintView, terrain.filter(area => area.kind === 'water'), visible, pixel, local) : undefined
      const buildingDetails = !tactical
        ? rooms.flatMap(room => {
          if (pixel > 85 && !options.showBuildingRoofs && room.purpose !== 'district-exterior') return []
          const layout = getBuildingDetails2D(view, room, options.showBuildingRoofs)
          return layout ? [{ room, layout }] : []
        }) : []
      const paving = townPavingMm(view)
      yield
      const paintNaturalGround = !!useNature
      let tufts: GrassTuft[] | undefined
      if (paintNaturalGround) {
        ctx.save()
        const { x, y, width, height } = originalBounds
        ctx.beginPath()
        ctx.rect(x, y, width, height)
        ctx.clip()
        if (partial) clipPatches(ctx)
        const contactView = replacements?.props.size
          ? { ...view, props: view.props.map(prop => replacements.props.get(prop) ?? prop) } : view
        tufts = yield* drawNaturalGround2D(ctx, contactView, expansion ? visibleBoardRect(originalBounds, viewport, pixel) : visible, pixel,
          view.audience === 'gm' && options.showNaturalProtection === true, motion?.coarseGround, motion?.deferGround, motion?.cache.surface)
        const wet = settings.surface.wet
        if (wet && style !== 'lineArt' && !options.showNaturalProtection) {
          ctx.fillStyle = `rgba(10,33,41,${wet * 0.0028})`
          ctx.fillRect(x, y, width, height)
        }
        ctx.restore()
        if (!transparent) ctx.strokeRect(x, y, width, height)
      }
      const paintArea = (area: TerrainAreaV2) => {
        if (paving?.pieces.has(area)) return
        if (!paintNaturalGround || !usesNaturalSurfaceColor(area) || area.furrowAngleDeg !== undefined) {
          drawTerrain(ctx, view, area, style, pixel, hideDecorations, surfaceArtwork(area.surfaceAssetRef, area.textureAssetId), tactical, props, !!motion && environmentVisible, styleId, illustrated, transparent)
        }
        if (illustrated && area.furrowAngleDeg !== undefined) drawFieldRows2D(ctx, area, styleId, pixel)
      }
      // The starter ground is opaque. Keep the reference above it (and paper grain) but below painted features.
      let firstFeature = 0
      const activeUnderlay = !!(underlay && underlayImage && !traceOverlay)
      if (activeUnderlay) {
        while (firstFeature < terrain.length && terrain[firstFeature].kind === 'ground' && terrain[firstFeature].priority <= 0) {
          paintArea(terrain[firstFeature++])
        }
        if (illustrated && !transparent) {
          ctx.save()
          if (partial) clipPatches(ctx)
          drawCartographyPaperOverlay(ctx, bounds, styleId, pixel, { aged: style === 'tea' })
          ctx.restore()
        }
        const { x, y, width, height } = underlay.boundsMm
        ctx.save()
        ctx.globalAlpha = underlay.opacity
        ctx.drawImage(underlayImage, x, y, width, height)
        ctx.restore()
      }
      for (let i = firstFeature; i < terrain.length; i++) {
        paintArea(terrain[i])
        yield
      }
      drawWaterRelations2D(ctx, view, style, pixel, visible)
      let trees: ReturnType<EnvironmentMotion2D['prepare']>
      if (environmentVisible) {
        const grass = tufts?.length && !underlayImage ? grassPainter(tufts, view.floor.nature!.grass, style, pixel, local) : undefined
        if (motion) trees = motion.prepare(ctx, paintView, visible, pixel, water, grass, interactive, props, settings, local)
        else grass?.(ctx, { x: 0, y: 0 }, 0)
      }
      if (illustrated && !transparent && !traceOverlay && !activeUnderlay) {
        ctx.save()
        if (partial) clipPatches(ctx)
        drawCartographyPaperOverlay(ctx, bounds, styleId, pixel, { aged: style === 'tea' })
        ctx.restore()
      }
      yield
      const field = preview?.terrainDraft ?? view.floor.heightfield
      const analysis = view.audience === 'gm' ? options.terrainAnalysis : pass ? 'off' : undefined
      const paintRelief = (target: Context) => drawRelief(target, field, analysis)
      if (motion && !preview?.terrainDraft && field && field.cols * field.rows >= 4096 && !cameraOwner) {
        // The normal plan shades sloped cells even with contours switched
        // off. Fill that layer beside pending tiles before their redraw.
        // Active analysis and exports stay synchronous.
        const defer = opening && motion.refining && (!analysis || analysis === 'off') && hasNonZeroHeightfield(field)
          ? motion.deferGround : undefined
        yield* motion.cache.relief.steps(ctx, [view.audience, field, style, visible, pixel, analysis,
          ...(patchOutlines ? [view.floor.terrainDomain, view.terrainAreas] : [])], paintRelief, undefined, defer)
      } else yield* paintRelief(ctx)
      yield
      const ground = pass?.kind === 'world' ? pass.ground.prepared : motion?.ground.forView(source)
      drawSpatialGround(ctx, source, visible, pixel, style !== 'lineArt' && !traceOverlay && (!transparent || pass?.kind === 'world'), ground,
        { styleId, sun, illustrated }, pass?.kind === 'world' ? pass.ground : undefined)
      const paths = queryPaths(view.paths, visible, 8 * pixel).sort((a, b) => a.elevationMm - b.elevationMm)
      const roads = paths.filter(path => path.kind === 'road' && !paving?.pieces.has(path))
      if (paving) drawTownPaving(ctx, paving, style, pixel, view.packId)
      if (illustrated) {
        const fallbackRoads: PathV2[] = []
        for (const road of roads) {
          if (!road.surfaceAssetRef && drawCartographyRoad2D(ctx, road, styleId, style, pixel, view.packId)) continue
          fallbackRoads.push(road)
        }
        if (fallbackRoads.length) {
          if (paintNaturalGround) drawNaturalRoads(ctx, view, fallbackRoads, style, surfaceArtwork)
          else for (const road of fallbackRoads) drawRoad(ctx, road, style, pixel, view.packId, surfaceArtwork(road.surfaceAssetRef))
        }
      } else if (paintNaturalGround && style !== 'lineArt') drawNaturalRoads(ctx, view, roads, style, surfaceArtwork)
      else for (const road of roads) drawRoad(ctx, road, style, pixel, view.packId, surfaceArtwork(road.surfaceAssetRef))
      if (view.derivedRelations?.junctions?.length) {
        const junctions = view.derivedRelations.junctions.filter(j => !paving?.coveredJunctions.has(j.id))
        drawRoadJunctions(ctx, junctions, style, visible, view.packId, surfaceArtwork)
      }
      const rails = paths.some(path => path.kind === 'bridge') ? props.filter(p => p.category === 'bridge-rail') : []
      const isJettyPath = (path: PathV2) => effectiveFluidBridgeProfile(view, path) === 'jetty'
      const touchesWater = paths.some(path => isJettyPath(path))
        ? (point: PointMm) => view.derivedRelations?.waterRegions
          ? view.derivedRelations.waterRegions.some(region => region.polygons.some(polygon => pointInWaterPolygon(point, polygon)))
          : terrain.some(area => area.kind === 'water' && pointInPlanPolygon(point, area.polygonMm))
        : undefined
      for (const path of paths) {
        if (path.kind === 'bridge') {
          const isJetty = isJettyPath(path)
          drawBridge(ctx, path, style, pixel, visible, sun, view.paths, rails, view.packId, surfaceArtwork(path.surfaceAssetRef), isJetty, touchesWater, styleId, illustrated)
        }
      }
      if (environmentVisible && !partial) {
        paintRainFilm(ctx, view, settings.surface.drying, sun, motion?.deferGround, motion?.cache.surface)
        const daylight = daylightPainter(ctx, view, props, visible, settings, pixel, trees?.crowns, ground === null, options.detailMode)
        if (daylight && motion) motion.daylight(ctx, originalBounds, interactive, daylight)
        else daylight?.draw(0)
        daylight?.drawStill(motion?.cache.shadows)
      }
      // Cast onto the exterior before drawing floors. Keep narrow passages readable at low sun.
      yield
      if (style !== 'lineArt' && !transparent && !traceOverlay && sun.opacity) {
        if (illustrated) {
          const applyShadowPlacement = motion?.placement
            ? (id: string) => {
              const part = motion.placement?.get(id)
              if (!part) return false
              ctx.transform(part.scale, 0, 0, part.scale, part.xMm * (1 - part.scale), part.yMm * (1 - part.scale))
              return true
            }
            : undefined
          drawStructureShadows2D(ctx, view, visible, styleId, pixel, sun, applyShadowPlacement)
        } else {
          const reach = 1850
          ctx.save()
          ctx.globalAlpha = 0.22 * sun.opacity
          ctx.fillStyle = '#142232'
          ctx.beginPath()
          for (const wall of queryWalls(view.walls, visible, reach)) {
            if (motion?.placement) {
              ctx.save()
              scalePlacement(ctx, motion.placement, wall.id)
            }
            const { startMm: a, endMm: b } = wall
            const travel = Math.min(reach, wall.heightMm * 0.38 * sun.length)
            const dx = sun.shadowX * travel, dy = sun.shadowY * travel
            const [p, q] = (b.x - a.x) * dy > (b.y - a.y) * dx ? [a, b] : [b, a]
            ctx.moveTo(p.x, p.y)
            ctx.lineTo(q.x, q.y)
            ctx.lineTo(q.x + dx, q.y + dy)
            ctx.lineTo(p.x + dx, p.y + dy)
            ctx.closePath()
            if (motion?.placement) ctx.restore()
          }
          ctx.fill()
          ctx.restore()
        }
      }

      const detailsByRoomId = new Map(buildingDetails.map(item => [item.room.id, item.layout]))
      const hasExterior = (room: WorldViewV2['rooms'][number]) => {
        if (room.carveKind === 'cavern' || room.carveKind === 'dungeon') return false
        const layout = detailsByRoomId.get(room.id)
        return (room.purpose === 'district-exterior' || (!tactical && options.showBuildingRoofs && layout))
          && room.storeySection?.hasRoof !== false && (layout?.roof.style ?? room.frontage?.roof.style) !== 'none'
      }
      const exteriorRooms = options.showBuildingRoofs && !tactical ? rooms.filter(hasExterior) : []
      const underRoof = (point: PointMm) => exteriorRooms.some(room => pointInPolygonMm(point, room.polygonMm))
      const deferIllustratedRoofs = illustrated && exteriorRooms.length > 0
      if (!transparent && !traceOverlay && view.floor.subterraneanBackdrop) {
        drawSubterraneanBackdrop2D(ctx, view, styleId, viewport)
      }
      for (const room of rooms) {
        if (deferIllustratedRoofs && hasExterior(room)) continue
        ctx.save()
        scalePlacement(ctx, motion?.placement, room.id)
        ctx.beginPath()
        trace(ctx, room.polygonMm, true)
        if (room.holesMm?.length) {
          for (const hole of room.holesMm) {
            if (hole.length >= 3) trace(ctx, hole, true)
          }
        }
        if (hasExterior(room)) {
          const layout = detailsByRoomId.get(room.id)
          drawExteriorRoof(ctx, room, palette, pixel, view.packId, layout, styleId, illustrated)
          if (layout) {
            ctx.save()
            ctx.clip('evenodd')
            drawBuildingAttachments2D(ctx, layout, palette, pixel, style === 'lineArt', true, illustrated ? styleId : undefined)
            ctx.restore()
            ctx.beginPath()
            trace(ctx, room.polygonMm, true)
          }
        } else if (tactical) {
          ctx.fillStyle = surfaceTones(room.floorMaterial, 'lineArt')[0]
          ctx.fill('evenodd')
        } else {
          ctx.strokeStyle = 'rgba(32, 24, 19, 0.24)'
          ctx.lineWidth = 7 * pixel
          ctx.stroke()
          const roomSurface = surfaceArtwork(room.surfaceAssetRef, room.floorTextureAssetId)
          const roomTones = cartographySurfaceTones(room.floorMaterial, resolveEntityPackId(room.packId, view.packId), style, illustrated)
          fillSurface(ctx, room.floorMaterial, style, roomSurface?.image, roomSurface?.tileSizeMm, roomTones, 'evenodd')
        }
        ctx.strokeStyle = palette.softInk
        ctx.lineWidth = 1.2 * pixel
        ctx.stroke()
        ctx.restore()
      }
      if (!transparent && !traceOverlay && view.rooms.some(r => r.carveKind === 'cavern' || r.carveKind === 'dungeon' || (r.holesMm && r.holesMm.length > 0))) {
        drawCavernExteriorRim2D(ctx, view, styleId, viewport)
      }
      for (const path of paths) if ((path.kind === 'stairs' || path.kind === 'ramp') && !path.centerlineMm.every(underRoof)) {
        drawInclinedPath(ctx, path, style, pixel, surfaceArtwork(path.surfaceAssetRef))
      }
      if (local) {
        ctx.save()
        if (partial) clipPatches(ctx)
        paintEnvironment(ctx, local, view.audience === 'gm' && !!motion?.shelterOverlay, settings.light.lamps)
        ctx.restore()
      }
      if (traceOverlay && underlay && underlayImage) {
        const { x, y, width, height } = underlay.boundsMm
        ctx.save()
        ctx.globalAlpha = 0.65
        ctx.drawImage(underlayImage, x, y, width, height)
        ctx.restore()
      }
      paintGrid()
      if (options.onionSkin && (view.audience === 'gm' || options.onionSkin.view.audience === 'player')) {
        drawOnionSkin2D(ctx, options.onionSkin, viewport)
      }
      if (view.decals?.length) {
        const decalView = replacements?.decals?.size
          ? { ...view, decals: view.decals.map(decal => replacements.decals!.get(decal) ?? decal) }
          : view
        drawStoryDecals2D(ctx, decalView, styleId, visible, pixel, selectedIds)
      }

      const paint = (prop: PropV2, dx?: number, dy?: number, target = ctx) => {
        if (underRoof(prop.positionMm)) return
        const tokenFootprint = prop.token && getTokenFootprintMm(prop.token, grid)
        const source = texture(prop.textureAssetId, !!prop.token)
        const image = source && trees?.crowns.has(prop) && 'naturalWidth' in source ? crownImage(target, source, prop, pixel) : source
        const placing = motion?.placement?.has(prop.id)
        if (placing) {
          target.save()
          scalePlacement(target, motion?.placement, prop.id)
        }
        drawProp(target, prop, view, options, selectedIds.has(prop.id), pixel, sun, image, tokenFootprint, dx, dy, !!motion, surface)
        if (placing) target.restore()
      }
      yield
      if (trees) trees.paint(paint)
      else if (motion && !transparent && !exteriorRooms.length && props.length >= 256 &&
        !options.bakedPropThumbnails?.size && !props.some(p => p.textureAssetId || p.token)) {
        // Props are ordered by layer. Placing a table underneath a large
        // canopy does not change a single tree or the order they are drawn in.
        const canopy = props.findIndex(p => p.layer === 'canopy')
        const separate = canopy >= 0 && canopy < 256 && props.length - canopy >= 256
        let start = separate ? canopy : 0, end = props.length
        // Keep one contiguous static run in the bitmap. Moving a symbol to
        // the front would incorrectly draw it over the surrounding canopy.
        const placement = motion.placement
        if (placement) {
          const first = props.findIndex((p, i) => i >= start && placement.has(p.id))
          if (first >= 0) {
            const last = props.findLastIndex(p => placement.has(p.id))
            if (first - start >= end - last - 1) end = first
            else start = last + 1
          }
        }
        for (let i = 0; i < start; i++) paint(props[i])
        const cached = start || end !== props.length ? props.slice(start, end) : props
        motion.cache.props.draw(ctx, [view.audience, view.packId, cached, style, pixel, sun, view.floor.elevationMm, options.detailMode], target => {
          // A distant grove needs only its symbols. Its canopy shadows have
          // already been projected underneath the grid.
          const still = { ...options, hoveredId: null }
          let stamp: ReturnType<typeof spriteBatch> | undefined
          for (const prop of cached) {
            const { width, depth } = propFootprint(prop)
            const span = Math.max(width, depth)
            if (style !== 'lineArt' && target.canvas.ownerDocument && span <= pixel * 22 && !prop.tint && !prop.mirrored && isWindTree(prop)) {
              if (!stamp) {
                target.save()
                stamp = spriteBatch(target)
              }
              const effectivePackId = resolveEntityPackId(prop.packId, view.packId)
              const propStyleId = resolveCartographyStyleId(effectivePackId, style)
              const hero = illustrated && resolveMapStylePresetId(effectivePackId, style) !== undefined
                && hasIllustratedPropSprite(prop.category, propStyleId)
                ? getIllustratedPropSprite(target.canvas.ownerDocument, {
                  category: prop.category,
                  styleId: propStyleId,
                  packId: effectivePackId,
                  seed: prop.modelSeed ?? cartographyHash(prop.id),
                  aged: style === 'tea',
                  aspectRatio: width / Math.max(1, depth),
                })
                : undefined
              if (hero && !('naturalWidth' in hero)) {
                stamp(hero, prop.positionMm.x, prop.positionMm.y, width / 1.12, depth / 1.12, prop.rotationDeg * DEG)
              } else {
                const image = smallSymbol(target.canvas.ownerDocument, prop, style, span * 1.12 / pixel, view.packId)
                stamp(image, prop.positionMm.x, prop.positionMm.y, width, depth, prop.rotationDeg * DEG)
              }
            } else {
              if (stamp) target.restore()
              stamp = undefined
              drawProp(target, prop, view, still, false, pixel, sun, undefined, undefined, 0, 0, true)
            }
          }
          if (stamp) target.restore()
        }, bounds)
        // Pointer feedback must never invalidate thousands of unchanged stamps.
        // The bitmap contains only non-token props and keeps their paint order.
        if (selectedIds.size || options.hoveredId) for (const prop of cached) {
          const selected = selectedIds.has(prop.id)
          if (!selected && prop.id !== options.hoveredId) continue
          ctx.save()
          ctx.translate(prop.positionMm.x, prop.positionMm.y)
          ctx.rotate(prop.rotationDeg * DEG)
          drawPropFrame(ctx, prop, view, options, selected, pixel, surface)
          ctx.restore()
        }
        for (let i = end; i < props.length; i++) paint(props[i])
      } else for (const prop of props) paint(prop)
      yield
      const walls = queryWalls(view.walls, visible, 27 * pixel)
      const paintWalls = (target: Context) => drawWalls(target, walls.map(wallSpan).filter(span => span !== null), paintView, pixel, tactical, motion?.placement, texture, styleId)
      // Even one wall pattern can move the whole animated canvas to software
      // rendering. Isolate it before capturing the grass and water layers.
      if (motion && !transparent && walls.length && (walls.length >= 64 || useNature || terrain.some(area => area.kind === 'water'))
        && !(motion.placement && walls.some(wall => motion.placement?.has(wall.id)))) {
        const { minute, lamps } = settings.light
        motion.cache.walls.draw(ctx, [view.audience, walls, style, styleId, pixel, tactical, view.environment.timeOfDay, minute, lamps, view.derivedRelations?.fenceWallIds], paintWalls)
      } else paintWalls(ctx)
      for (const { room, layout } of buildingDetails) {
        if (pixel > 85) break
        ctx.save()
        scalePlacement(ctx, motion?.placement, room.id)
        drawBuildingFacade2D(ctx, view, layout, palette, pixel, style === 'lineArt', Boolean(hasExterior(room)), !!room.tower)
        drawBuildingAttachments2D(ctx, layout, palette, pixel, style === 'lineArt', false, illustrated ? styleId : undefined)
        ctx.restore()
      }
      if (deferIllustratedRoofs) {
        for (const room of exteriorRooms) {
          ctx.save()
          scalePlacement(ctx, motion?.placement, room.id)
          const layout = detailsByRoomId.get(room.id)
          const eaveMm = Math.min(240, Math.max(150, layout?.roof.overhangMm ?? 180))
          const roofRing = outsetRoofPolygon(room.polygonMm, eaveMm)
          ctx.beginPath()
          trace(ctx, roofRing, true)
          drawExteriorRoof(ctx, room, palette, pixel, view.packId, layout, styleId, illustrated, roofRing)
          if (layout) {
            ctx.save()
            ctx.clip()
            drawBuildingAttachments2D(ctx, layout, palette, pixel, false, true, styleId)
            ctx.restore()
            ctx.beginPath()
            trace(ctx, roofRing, true)
          }
          ctx.strokeStyle = cartography.ink.primary
          ctx.lineWidth = Math.max(42, 1.55 * pixel)
          ctx.lineJoin = 'round'
          ctx.stroke()
          ctx.restore()
        }
      }
      yield
      if (!tactical) {
        ctx.save()
        if (partial) {
          ctx.beginPath()
          tracePlanFootprints(ctx, planLayerFootprints(source))
          ctx.clip('evenodd')
        }
        drawAtmosphere(ctx, view, visible, transparent, settings.light, motion, replacements, styleId, illustrated, activeUnderlay)
        ctx.restore()
      }
      if (illustrated && !transparent && !traceOverlay) {
        if (motion) {
          motion.smoke(ctx, paintView, visible, pixel, interactive, settings, { showBuildingRoofs: options.showBuildingRoofs })
        } else {
          drawChimneySmoke2D(ctx, paintView, visible, pixel, 0, {
            showBuildingRoofs: options.showBuildingRoofs,
            wind: groundWind(view.floor.nature?.enabled === false ? undefined : view.floor.nature?.grass, settings.wind),
          })
        }
      }
      yield
    }
    if (!overlay) drawEnclosures2D(ctx, view, pixel, style === 'lineArt', selectedIds)
    if (pass?.kind === 'world') return
    drawHighlights(ctx, view, visible, selectedIds, options.hoveredId, props, pixel, surface, replacements, motion?.placement)
    drawSupportOverlays(ctx, view, props, visible, pixel, options, replacements)
    if (drawers && cssToBitmap) {
      const frame = { ...viewport, centerMm: { ...centerMm } }
      let overlayView = replacements ? { ...view,
        props: view.props.map(prop => replacements.props.get(prop) ?? prop),
        lights: view.lights.map(light => replacements.lights.get(light) ?? light),
        notes: view.notes.map(note => replacements.notes.get(note) ?? note),
        ...(view.decals && replacements.decals ? { decals: view.decals.map(decal => replacements.decals!.get(decal) ?? decal) } : {}),
      } : view
      if (preview?.terrainDraft) overlayView = { ...overlayView, floor: withFloorHeightfield(view.floor, preview.terrainDraft) }
      const context: CanvasOverlayDrawContextV2 = { ctx, view: overlayView, zoomPxPerM, worldToScreen: point => worldMmToScreen(point, frame) }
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
    const masks = queryMasks(view.privacyMasks, visible, 2 * pixel)
    const exportLabelScale = !interactive ? Math.max(1, Math.max(widthPx, heightPx) / 1080) : 1
    drawMapLabels(ctx, view, visible, pixel, options.labelMode ?? 'auto', prepared ? Math.max(1, Math.max(widthPx, heightPx) / 1650) : exportLabelScale)
    if (options.entranceOpeningId) drawEntrance(ctx, view, options.entranceOpeningId, visible, Math.max(1, Math.max(widthPx, heightPx) / 460) * pixel)
    if (view.audience === 'gm') drawMasks(ctx, view, masks, visible, pixel)
    if (options.labelMode !== 'none') drawNotes(ctx, view, masks, selectedIds, visible, pixel * exportLabelScale, surface, replacements)
    if (view.audience === 'player' && !pass) drawMasks(ctx, view, masks, visible, pixel)
    if (view.audience === 'gm') {
      for (const room of rooms) {
        if (room.visibility !== 'gm' || !selectedIds.has(room.id)) continue
        const bounds = boundsOfPlanPoints(room.polygonMm)
        if (bounds) tag(ctx, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, '秘密房间', pixel, '#fee099', '#382822')
      }
      const showSightlines = options.showSightlines || options.previewOverlay?.showSightlines
        || includesSelectedProp(view.props, selectedIds)
      if (showSightlines) {
        const propsWithSightlines = queryWithReplacements(querySightlines, view.props, visible, 5 * pixel, 0, replacements?.props)
        for (const prop of propsWithSightlines.sort(compareProps)) drawSightlines(ctx, propSightlines(prop), pixel)
      }
      if (options.showClearanceHints && options.clearanceWarnings) drawWarnings(ctx, options.clearanceWarnings, pixel)
      if (preview && ((preview.kind && preview.kind !== 'overlay') || preview.decalStamp || preview.curvedLabelDraft)) {
        drawPreview(ctx, preview, style, styleId, pixel, grid, texture, view.packId, onPaper)
      }
      if (preview?.forbiddenMm) {
        const { x, y, width, height } = preview.forbiddenMm
        ctx.save()
        ctx.strokeStyle = '#ff555c'
        ctx.lineWidth = 2 * pixel
        ctx.strokeRect(x, y, width, height)
        ctx.restore()
      }
      if (preview?.sketch) drawSketch(ctx, preview.sketch, pixel)
      if (preview?.scatter) drawScatter(ctx, preview.scatter, pixel, style, texture, view.packId)
    }
    if (options.marqueeMm) {
      const { x, y, width, height } = options.marqueeMm
      ctx.save()
      ctx.fillStyle = 'rgba(93, 183, 203, 0.14)'
      ctx.strokeStyle = onPaper ? PAPER_GUIDE : '#80d2de'
      ctx.lineWidth = pixel
      ctx.setLineDash([5 * pixel, 3 * pixel])
      ctx.fillRect(x, y, width, height)
      ctx.strokeRect(x, y, width, height)
      ctx.restore()
    }
  } finally {
    ctx.restore()
    if (preview?.handles?.length || preview?.hud || expansion || guide) {
      ctx.save()
      try {
        ctx.globalAlpha = 1
        ctx.globalCompositeOperation = 'source-over'
        ctx.setLineDash([])
        if (preview?.handles?.length) {
          const id = options.selectedItem?.id ?? options.selectedId ?? options.selectedItems?.[0]?.id
          const part = id && motion?.placement?.get(id)
          if (part) {
            const pivot = worldMmToScreen({ x: part.xMm, y: part.yMm }, viewport)
            ctx.save()
            ctx.transform(part.scale, 0, 0, part.scale, pivot.x * (1 - part.scale), pivot.y * (1 - part.scale))
            drawHandles(ctx, preview.handles, surface)
            ctx.restore()
          } else drawHandles(ctx, preview.handles, surface)
        }
        if (guide) drawSnapGuide(ctx, guide, viewport, onPaper)
        const anchor = expansion?.pointMm ?? preview?.hud?.pointMm ?? guide?.pointMm
        if (anchor) {
          const { x, y } = worldMmToScreen(anchor, viewport)
          const baseGuideLabel = guide?.kind && guide.kind !== 'grid' ? guideLabels[guide.kind] : undefined
          const guideTagText = guide?.referenceLabel
            ? (baseGuideLabel ? `${guide.referenceLabel} ${baseGuideLabel}` : guide.referenceLabel)
            : baseGuideLabel
          const entries: { text: string; reference?: boolean }[] = []
          if (preview?.hud?.hint) entries.push({ text: preview.hud.hint })
          if (expansion) entries.push({ text: `扩图至 ${bounds.width / 1000} × ${bounds.height / 1000} m` })
          if (preview?.hud?.text) entries.push({ text: preview.hud.text })
          if (guideTagText) entries.push({ text: guideTagText, reference: !!guide?.referenceLabel })
          const gaps = Math.max(0, entries.length - 1)
          const spacing = gaps ? Math.min(20, Math.max(0, heightPx - 20) / gaps) : 0
          const stackHeight = 20 + spacing * gaps
          const labelY = Math.max(10, Math.min(heightPx - stackHeight + 10, y > stackHeight + 10 ? y - stackHeight : y + 20))
          const invalid = !!(preview?.forbiddenMm || preview?.guide?.invalid || preview?.sketch?.invalid)
          entries.forEach((entry, i) => drawCursorTag(ctx, viewport, x, labelY + spacing * i, entry.text, invalid, entry.reference))
        }
      } finally {
        ctx.restore()
      }
    }
  }
}

export interface Raster2DOptions extends Pick<Render2DOptions, 'grid' | 'showGrid' | 'transparentBackground' | 'tacticalContrast' | 'entranceOpeningId' | 'showBuildingRoofs' | 'labelMode' | 'backdropMode' | 'surfaceTheme' | 'planSlice' | 'detailMode'> {
  boundsMm?: BoundsMm
  longEdgePx?: number
  pixelPerMeter?: number
}

export async function renderWorldView2DToCanvas(view: WorldViewV2, options: Raster2DOptions = {}): Promise<HTMLCanvasElement> {
  if (typeof document === 'undefined') throw new Error('Canvas2D export requires a browser document')
  const { x, y, width, height } = options.boundsMm ?? view.boundsMm
  const zoomPxPerM = options.pixelPerMeter ?? (options.longEdgePx ?? 2048) * 1000 / Math.max(width, height)
  if (![x, y].every(Number.isFinite) || ![width, height, zoomPxPerM].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Canvas2D export requires positive bounds and resolution')
  }
  const widthPx = width * zoomPxPerM / 1000
  const heightPx = height * zoomPxPerM / 1000
  const canvas = document.createElement('canvas')
  const bitmapWidth = Math.max(1, Math.round(widthPx))
  const bitmapHeight = Math.max(1, Math.round(heightPx))
  canvas.width = bitmapWidth
  canvas.height = bitmapHeight
  // This one-shot bitmap is always read back. Keep tiled floors on the same
  // raster path even if the active editor has changed zoom or opened WebGL.
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || canvas.width !== bitmapWidth || canvas.height !== bitmapHeight) {
    throw new Error('Unable to allocate Canvas2D export at the requested resolution')
  }
  const textures = createTextureCache2D()
  // Keep the original bounds for clipping map content away from any export padding.
  const exportView = view.layers ? { ...view, layers: undefined } : view
  if (exportView !== view && (view.excavations?.length || view.escarpments?.length || view.floor.surfaceHostFloorId)) bindGeologyToView(exportView, geologyForView(view))
  const viewport = { centerMm: { x: x + width / 2, y: y + height / 2 }, zoomPxPerM, widthPx, heightPx }
  const pixel = 1000 / zoomPxPerM
  const visible = visibleBoardRect(exportView.boundsMm, viewport, pixel)
  const surfaces = visible.width > 0 && visible.height > 0
    ? visibleSurfaces(exportView, visible, pixel, options.grid ?? getTacticalGrid(exportView)) : undefined
  const planSlice = matchingPlanSlice2D(view, options.planSlice)
  const assets = new Set<EmbeddedAssetV2>()
  const rasterFloors = planSlice ? planSlice.layers.filter(isSolidPlanLayer).map(layer =>
    layer.floorId === exportView.floor.id ? exportView : visibleLayerView2D(layer.view)) : [exportView]
  if (options.backdropMode !== 'transparent-overlay') for (const floor of rasterFloors) {
    const floorBounds = visibleBoardRect(floor.boundsMm, viewport, pixel)
    if (floorBounds.width <= 0 || floorBounds.height <= 0) continue
    const contents = floor === exportView ? surfaces : visibleSurfaces(floor, floorBounds, pixel, options.grid ?? getTacticalGrid(floor))
    if (!contents) continue
    const add = (id?: Id) => {
      const asset = id && floor.assets[id]
      if (asset) assets.add(asset)
    }
    if (contents.underlay) add(contents.underlay.assetId)
    const lineArt = options.tacticalContrast || exportView.environment.artStyle2D === 'lineArt'
    if (!lineArt) {
      for (const room of contents.rooms) {
        add(room.floorTextureAssetId)
        if (room.surfaceAssetRef?.source === 'embedded') add(room.surfaceAssetRef.assetId)
      }
      for (const area of contents.terrain) {
        add(area.textureAssetId)
        if (area.surfaceAssetRef?.source === 'embedded') add(area.surfaceAssetRef.assetId)
      }
      for (const path of floor.paths) {
        if (path.surfaceAssetRef?.source === 'embedded') add(path.surfaceAssetRef.assetId)
      }
      for (const wall of floor.walls) {
        for (const opening of wall.openings) {
          if (opening.assetRef?.source === 'embedded') add(opening.assetRef.textureAssetId)
        }
      }
    }
    for (const prop of contents.props) if (prop.token || !lineArt) add(prop.textureAssetId)
  }
  await textures.preload(assets)
  // Use the full integer bitmap when one axis ends between pixels at the requested scale.
  ctx.scale(bitmapWidth / widthPx, bitmapHeight / heightPx)
  const { grid, showGrid, transparentBackground, tacticalContrast, entranceOpeningId, showBuildingRoofs, labelMode, backdropMode, surfaceTheme, detailMode } = options
  drawWorldView(ctx, exportView, viewport, { grid, showGrid, transparentBackground, tacticalContrast, entranceOpeningId, showBuildingRoofs, labelMode, backdropMode, surfaceTheme, planSlice, detailMode }, textures, surfaces)
  textures.clear()
  return canvas
}
