import { CARTOGRAPHY_STYLES, escarpmentTrace, polygonAreaMm2, type BoundsMm, type CartographyStyleId, type EnclosureV2, type Id, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { excavationWallSegments, geologyForView, type mapLight } from '@sceneweave/terrain'
import { drawCartographyCliff2D } from './cartography-surface.js'
import { needsSlice, type PlanGroundResult, type PlanSections } from './plan-ground.js'

type Context = CanvasRenderingContext2D
function ring(ctx: Context, points: readonly PointMm[]) {
  if (!points.length) return
  ctx.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  ctx.closePath()
}

function footprint(ctx: Context, item: EnclosureV2, elevation = item.baseElevationMm) {
  const { centerMm, shape } = item
  const z = (elevation - item.baseElevationMm) / shape.heightMm
  if (z < 0 || z >= 1) return
  const scale = Math.sqrt(1 - z * z)
  ctx.save()
  ctx.translate(centerMm.x, centerMm.y)
  ctx.rotate(item.rotationDeg * Math.PI / 180)
  if (shape.kind === 'dome') {
    const radius = shape.radiusMm * scale
    ctx.moveTo(radius, 0)
    ctx.arc(0, 0, radius, 0, Math.PI * 2)
    ctx.closePath()
  } else {
    const width = shape.kind === 'vault' ? shape.widthMm * scale : shape.widthMm
    const depth = shape.kind === 'vault' ? shape.lengthMm : shape.depthMm
    ctx.rect(-width / 2, -depth / 2, width, depth)
  }
  ctx.restore()
}

function excludeDryInteriors(ctx: Context, view: WorldViewV2, visible: BoundsMm, elevation: number) {
  const { x, y, width, height } = visible
  // Successive clips remove the union. A single even-odd path would flood the
  // overlaps between a glass passage and the two adjacent dry spaces.
  for (const item of view.enclosures ?? []) {
    if (!item.sealMedium || elevation < item.baseElevationMm || elevation >= item.baseElevationMm + item.shape.heightMm) continue
    ctx.beginPath()
    ctx.rect(x, y, width, height)
    footprint(ctx, item, elevation)
    ctx.clip('evenodd')
  }
}

function drawOcean(ctx: Context, view: WorldViewV2, visible: BoundsMm, prepared?: PlanGroundResult,
  sliced?: SlicedGround2D, cartography?: SpatialCartographyOptions) {
  const level = view.environment.globalWaterLevelMm
  if (level === undefined) return
  const cuts = view.excavations?.filter(item => item.floorId === view.floor.id && item.bottomElevationMm < level
    && (!sliced || sliced.cutIds.has(item.id)))
  const patches = view.floor.terrainDomain === 'patches'
  const relief = view.floor.heightfield || view.floor.surfaceHostFloorId || patches || view.escarpments?.length
    || view.terrainAreas.some(area => area.elevationMm !== view.floor.elevationMm)
  if (!relief && view.floor.elevationMm >= level && !cuts?.length) return
  const { x, y, width, height } = visible
  const opacity = (height: number) => .22 + Math.min(.14,
    Math.max(0, level - height) / (view.environment.underwater?.depthFadeMm ?? 30000) * .14)
  ctx.save()
  const defaultOcean = cartography?.illustrated && cartography.styleId === 'pen-parchment'
    ? CARTOGRAPHY_STYLES['pen-parchment'].water.mid
    : '#63d8da'
  ctx.fillStyle = view.environment.underwater?.shallowColor ?? defaultOcean
  if ((!sliced || view.floor.terrainDomain !== 'none') && (relief || view.floor.elevationMm < level)) {
    ctx.save()
    ctx.globalAlpha = opacity(view.floor.elevationMm)
    excludeDryInteriors(ctx, view, visible, view.floor.elevationMm)
    if (patches) {
      // Only the island's editable land is present on this storey. The ocean
      // seen through empty sky belongs on the lower floor's plan.
      ctx.beginPath()
      for (const patch of geologyForView(view).patchOutlines(view.floor.id)) {
        for (const outline of patch) ring(ctx, outline)
      }
      ctx.clip('evenodd')
    }
    // The exact sea-level slice retains dry plateaus, off-centre coastlines,
    // and submerged lowlands even when the nominal floor datum is above water.
    ctx.beginPath()
    ctx.rect(x, y, width, height)
    if (relief && (prepared || needsSlice(view))) {
      const host = view.floor.surfaceHostFloorId ?? view.floor.id
      for (const polygon of prepared?.ocean ?? geologyForView(view).solidSlice(host, level, 'surface')) {
        for (const outline of polygon) {
          for (const [i, [u, v]] of outline.entries()) {
            if (!i) ctx.moveTo(u, v)
            else ctx.lineTo(u, v)
          }
          ctx.closePath()
        }
      }
    }
    ctx.clip('evenodd')
    for (const cut of cuts ?? []) {
      ctx.beginPath()
      ctx.rect(x, y, width, height)
      ring(ctx, cut.polygonMm)
      ctx.clip('evenodd')
    }
    ctx.fillRect(x, y, width, height)
    ctx.restore()
  }
  for (const cut of cuts ?? []) {
    // At water levels above a cave ceiling, a surface slice contains solid
    // rock. The editing level still shows the flooded cavity below it.
    ctx.save()
    ctx.globalAlpha = opacity(cut.bottomElevationMm)
    excludeDryInteriors(ctx, view, visible, cut.bottomElevationMm)
    ctx.beginPath()
    ring(ctx, cut.polygonMm)
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}

export interface SlicedGround2D {
  showOcean: boolean
  cutIds: ReadonlySet<Id>
  sections: PlanSections
  prepared?: PlanGroundResult | null
}

export interface SpatialCartographyOptions {
  readonly styleId: CartographyStyleId
  readonly sun: ReturnType<typeof mapLight>
  readonly illustrated: boolean
}

/** Draw below furniture, buildings, labels and the final opaque privacy pass. */
export function drawSpatialGround(ctx: Context, view: WorldViewV2, visible: BoundsMm, pixel: number, color: boolean,
  prepared?: PlanGroundResult | null, cartography?: SpatialCartographyOptions, sliced?: SlicedGround2D) {
  if (!sliced?.sections.length && !view.excavations?.length && !view.escarpments?.length
    && !view.spatialReferences?.length && view.environment.globalWaterLevelMm === undefined) return
  ctx.save()
  for (const cut of view.excavations ?? []) {
    if (cut.floorId !== view.floor.id) continue
    if (sliced && !sliced.cutIds.has(cut.id)) continue
    ctx.beginPath()
    ring(ctx, cut.polygonMm)
    ctx.fillStyle = color ? '#f1dfc6' : '#ffffff'
    ctx.globalAlpha = .85
    ctx.fill()
    if (color && cut.cutColor) {
      ctx.fillStyle = cut.cutColor
      ctx.globalAlpha = .18
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1
  if (color && prepared !== null && (!sliced || sliced.showOcean)) drawOcean(ctx, view, visible, prepared, sliced, cartography)
  if (sliced) {
    drawHostSections(ctx, sliced.sections, view.boundsMm, pixel, color)
    ctx.restore()
    return
  }
  for (const cliff of view.escarpments ?? []) {
    if (cartography?.illustrated && cartography.styleId !== 'line-art') {
      drawCartographyCliff2D(ctx, cliff, cartography.styleId, pixel, cartography.sun, color)
      continue
    }
    const outline = escarpmentTrace(cliff)
    ctx.strokeStyle = color ? '#634635' : '#272522'
    ctx.lineWidth = Math.max(55, pixel * 1.5)
    for (const [key, points] of Object.entries(outline)) {
      ctx.setLineDash(key === 'crest' ? [pixel * 6, pixel * 4] : [])
      ctx.beginPath()
      ctx.moveTo(points[0].x, points[0].y)
      for (const p of points.slice(1)) ctx.lineTo(p.x, p.y)
      ctx.stroke()
    }
  }
  ctx.setLineDash([])
  const section = prepared === null ? [] : prepared?.walls ?? excavationWallSegments(view)
  if (section.length) {
    ctx.beginPath()
    ctx.lineCap = 'round'
    for (const [a, b] of section) {
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
    }
    ctx.strokeStyle = color ? '#544535' : '#262728'
    ctx.lineWidth = Math.max(3.6 * pixel, 200)
    ctx.stroke()
    ctx.strokeStyle = color ? '#be9971' : '#bcbcba'
    ctx.lineWidth = Math.max(1.5 * pixel, 90)
    ctx.stroke()
  }
  if (view.audience === 'gm') {
    ctx.setLineDash([5 * pixel, 4 * pixel])
    ctx.lineWidth = 1.25 * pixel
    ctx.strokeStyle = color ? '#31656b' : '#626262'
    ctx.globalAlpha = .63
    for (const ref of [...(view.spatialReferences ?? []), ...(view.excavations ?? [])]) {
      if (ref.floorId === view.floor.id) continue
      ctx.beginPath()
      ring(ctx, ref.polygonMm)
      ctx.stroke()
    }
  }
  ctx.restore()
}

function drawHostSections(ctx: Context, sections: PlanSections, bounds: BoundsMm, pixel: number, color: boolean) {
  for (const section of sections) {
    if (!section.segments.length) continue
    const area = section.polygons.reduce((sum, outlines) => sum + outlines.reduce((value, outline, i) =>
      value + Math.abs(polygonAreaMm2(outline)) * (i ? -1 : 1), 0), 0)
    ctx.save()
    if (area < bounds.width * bounds.height * .78) {
      ctx.beginPath()
      for (const outlines of section.polygons) for (const outline of outlines) ring(ctx, outline)
      ctx.fillStyle = color ? 'rgba(94, 70, 53, .17)' : 'rgba(54, 55, 57, .1)'
      ctx.fill('evenodd')
    }
    ctx.beginPath()
    for (const [a, b] of section.segments) {
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
    }
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = color ? 'rgba(102, 80, 63, .16)' : 'rgba(55, 55, 57, .13)'
    ctx.lineWidth = Math.max(200, pixel * 8)
    ctx.stroke()
    ctx.strokeStyle = color ? '#6c5847' : '#464646'
    ctx.lineWidth = Math.max(90, pixel * 2.4)
    ctx.stroke()
    ctx.strokeStyle = color ? '#c7a582' : '#d5d5d4'
    ctx.lineWidth = Math.max(40, pixel * .8)
    ctx.stroke()
    ctx.restore()
  }
}

export function drawEnclosures2D(ctx: Context, view: WorldViewV2, pixel: number, ink: boolean, selected: ReadonlySet<string>) {
  for (const item of view.enclosures ?? []) {
    ctx.save()
    ctx.beginPath()
    footprint(ctx, item)
    if (!ink) {
      ctx.fillStyle = item.glassColor ?? '#94edfa'
      ctx.globalAlpha = .08
      ctx.fill()
    }
    ctx.globalAlpha = .84
    ctx.strokeStyle = ink ? '#fff' : '#e6ffff'
    ctx.lineWidth = pixel * 4
    ctx.stroke()
    if (!item.sealMedium) ctx.setLineDash([6 * pixel, 3 * pixel])
    ctx.lineWidth = pixel * 1.6
    ctx.strokeStyle = ink ? '#232527' : selected.has(item.id) ? '#087e96' : item.frameColor ?? '#24778a'
    ctx.stroke()
    ctx.restore()
  }
}
