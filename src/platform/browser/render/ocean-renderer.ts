import polygonClipping from 'polygon-clipping'
import { polygonsOverlap } from '../../../shared/geometry/geometry.js'
import type { Prop } from '../../../shared/model/scene.js'
import type { ProjectedSurface, ProjectedTerrainEdge, Projection } from '../../../shared/projection/types.js'
import { oceanWaves } from '../../../shared/ocean/waves.js'
import { waterVisualBounds } from '../../../shared/ocean/presentation.js'
import { canonicalJson } from '../../../shared/validation/json.js'
import { drawFallFoam, drawRapids } from './stream-renderer.js'
import { drawMountainFallFoam, drawMountainStream } from './mountain-stream-renderer.js'
import { drawWhitewaterApproach, drawWhitewaterImpact, drawWhitewaterSill, drawWhitewaterStream } from './mountain-stream-detail.js'
import { usesSharedWaterfallSection, waterfallFrame } from './waterfall-section.js'

function surfacePath(area: ProjectedSurface): Path2D {
  const result = new Path2D()
  const ring = (points: ProjectedSurface['points']) => {
    points.forEach((p, i) => i ? result.lineTo(p.x, p.y) : result.moveTo(p.x, p.y)); result.closePath()
  }
  for (const region of area.regionsMm ?? [{ outerMm: area.points, holesMm: [] }]) {
    ring(region.outerMm); region.holesMm.forEach(ring)
  }
  return result
}

function sameStreamLevel(a: ProjectedSurface, b: ProjectedSurface) {
  return a.waterSurface?.flow === 'mountain-stream-v2' && b.waterSurface?.flow === 'mountain-stream-v2'
    && a.elevationMm === b.elevationMm && a.waterSurface.color === b.waterSurface.color
}

/** A level reach that only touches the pool cannot occlude it. Keep the inverse
 * mask for overlaps and whenever the source footprint has visible cuts. */
function disjointLevelWater(a: ProjectedSurface, b: ProjectedSurface) {
  return !a.regionsMm && !b.regionsMm && sameStreamLevel(a, b) && !polygonsOverlap(a.points, b.points)
}

function waterEdgeKeys(area: ProjectedSurface) {
  return area.points.map(({ x, y }, i) => {
    const next = area.points[(i + 1) % area.points.length]
    return [`${x},${y}`, `${next.x},${next.y}`].sort().join('|')
  })
}

/** Paint the body and bed of matching reaches once, then draw their independently editable currents. */
export function levelWaterBodies(projection: Projection) {
  const filtered = new Set(projection.visual?.filters.flatMap(filter => filter.sourceEntityIds ?? []) ?? [])
  const eligible = (area: ProjectedSurface) => area.waterSurface?.flow === 'mountain-stream-v2' && !area.boundaryBlendMm
    && !area.relief && !area.facade && !area.regionsMm && !area.bridgeSupport
    && !area.style?.overlays.length && !area.materialPatches?.length && !filtered.has(area.id)
  const bodies = new Map<string, ProjectedSurface | null>(), areas = projection.terrain
  for (let i = 0; i < areas.length; i++) {
    const first = areas[i]
    if (!eligible(first)) continue
    const bed = canonicalJson(first.style?.base ?? null), edges = new Set(waterEdgeKeys(first))
    let j = i + 1
    for (; j < areas.length; j++) {
      const next = areas[j]
      if (!eligible(next) || !sameStreamLevel(first, next) || first.priority !== next.priority
        || first.waterSurface!.clarity !== next.waterSurface!.clarity || bed !== canonicalJson(next.style?.base ?? null)) break
      const nextEdges = waterEdgeKeys(next)
      if (!nextEdges.some(key => edges.has(key))) break
      for (const key of nextEdges) edges.add(key)
    }
    if (j === i + 1) continue
    const polygon = (area: ProjectedSurface) => [area.points.map(({ x, y }): [number, number] => [x, y])]
    const joined = polygonClipping.union(polygon(first), ...areas.slice(i + 1, j).map(polygon))
    if (joined.length === 1 && joined[0].length === 1) {
      const points = joined[0][0].slice(0, -1).map(([x, y]) => ({ x, y }))
      bodies.set(first.id, { ...first, points })
      for (const area of areas.slice(i + 1, j)) bodies.set(area.id, null)
    }
    i = j - 1
  }
  return bodies
}
/** Only audience-owned visible surfaces participate. Hidden geometry never cuts public water. */
function clipWater(ctx: CanvasRenderingContext2D, area: ProjectedSurface, projection: Projection, joined?: ProjectedSurface) {
  const wet = surfacePath(area)
  if (joined) wet.addPath(surfacePath(joined))
  ctx.clip(wet, 'evenodd')
  const index = projection.terrain.findIndex(row => row.id === area.id)
  for (const cover of [...projection.terrain.slice(index + 1), ...projection.rooms]) {
    if (cover === joined) continue
    if (joined) {
      if (disjointLevelWater(area, cover) && disjointLevelWater(joined, cover)) continue
    } else if (area.waterSurface?.flow === 'mountain-stream-v2' && !area.regionsMm && !cover.regionsMm
      && !polygonsOverlap(area.points, cover.points)) {
      // A non-overlapping cover cannot hide this water. Passing its inverse
      // path to Canvas can cut a false diagonal through the waterfall foam.
      continue
    }
    const outside = new Path2D(), b = projection.bounds
    outside.rect(b.x, b.y, b.width, b.height); outside.addPath(surfacePath(cover))
    ctx.clip(outside, 'evenodd')
  }
}

export function drawWaterfallSills(ctx: CanvasRenderingContext2D, projection: Projection) {
  const surfaces = new Map(projection.terrain.filter(area => area.waterSurface?.flow === 'mountain-stream-v2').map(area => [area.id, area]))
  if (!surfaces.size) return
  for (const edge of projection.edges) {
    if (edge.naturalFinish?.form !== 'waterfall' || !edge.neighborAreaId) continue
    const source = surfaces.get(edge.sourceAreaId), neighbor = surfaces.get(edge.neighborAreaId)
    if (!source?.waterSurface || !neighbor?.waterSurface) continue
    const [upper, lower] = edge.elevationMm > edge.neighborElevationMm
      ? [source.waterSurface, neighbor.waterSurface] : [neighbor.waterSurface, source.waterSurface]
    const first = projection.terrain.indexOf(source) < projection.terrain.indexOf(neighbor)
    ctx.save()
    try {
      clipWater(ctx, first ? source : neighbor, projection, first ? neighbor : source)
      const frame = usesSharedWaterfallSection(edge, source, neighbor) ? waterfallFrame(edge) : undefined
      drawWhitewaterSill(ctx, edge, upper, lower, frame)
    } finally { ctx.restore() }
  }
}
export function drawOceanWaves(ctx: CanvasRenderingContext2D, area: ProjectedSurface, projection: Projection,
  falls?: readonly ProjectedTerrainEdge[], lips?: readonly ProjectedTerrainEdge[]) {
  const water = area.waterSurface
  if (!water || (!water.waveStrength && !falls?.length)) return
  ctx.save()
  try {
    clipWater(ctx, area, projection); ctx.lineCap = 'round'; ctx.strokeStyle = water.highlightColor
    if (water.waveStrength && water.flow === 'mountain-stream-v2') {
      drawWhitewaterStream(ctx, area, water, projection)
      if (lips?.length) drawWhitewaterApproach(ctx, water, lips, projection)
    } else if (water.waveStrength && water.flow === 'mountain-stream') {
      drawMountainStream(ctx, area, water, projection)
    } else if (water.waveStrength && water.flow === 'rapids') {
      drawRapids(ctx, area, water, projection)
    } else if (water.waveStrength) {
      for (const wave of oceanWaves(area.points, water, projection.bounds)) {
        if (water.flow === 'stream') {
          const vx = wave.end.x - wave.start.x, vy = wave.end.y - wave.start.y
          const trace = (u: number, v: number, spread: number) => {
            const x = wave.start.x + vx * u - vy * spread, y = wave.start.y + vy * u + vx * spread
            ctx.moveTo(x, y)
            ctx.quadraticCurveTo((x + wave.end.x) * .5 + (wave.control.x - wave.start.x - vx * .5),
              (y + wave.end.y) * .5 + (wave.control.y - wave.start.y - vy * .5),
              wave.start.x + vx * v - vy * spread, wave.start.y + vy * v + vx * spread)
          }
          ctx.globalAlpha = water.waveStrength * wave.strength * .33; ctx.lineWidth = wave.widthMm * 4.2
          ctx.beginPath(); trace(-.09, .92, .12); ctx.stroke()
          ctx.globalAlpha = water.waveStrength * wave.strength * .66; ctx.lineWidth = wave.widthMm * 1.2
          ctx.beginPath(); trace(.04, .52, .09); trace(.47, .88, -.2); ctx.stroke()
        }
        ctx.globalAlpha = water.waveStrength * wave.strength; ctx.lineWidth = wave.widthMm
        ctx.beginPath(); ctx.moveTo(wave.start.x, wave.start.y)
        ctx.quadraticCurveTo(wave.control.x, wave.control.y, wave.end.x, wave.end.y); ctx.stroke()
      }
    }
    if (falls?.length) {
      if (water.flow === 'mountain-stream-v2') drawWhitewaterImpact(ctx, water, falls, area, projection)
      else if (water.flow === 'mountain-stream') drawMountainFallFoam(ctx, water, falls)
      else drawFallFoam(ctx, water, falls)
    }
  } finally { ctx.restore() }
}

/** A single sprite owns both parts. The local straight waterline rotates with it. */
export function drawWaterProp(ctx: CanvasRenderingContext2D, prop: Prop, projection: Projection, bitmap: ImageBitmap | HTMLCanvasElement, phase: 'under' | 'over', coverageOnly = false) {
  const look = prop.waterAppearance, area = projection.terrain.find(row => row.id === prop.supportRef.id), water = area?.waterSurface
  if (!look || !area || !water) throw new Error('水中物件缺少当前受众可见的实际水面。')
  if (phase === 'under' && look.mode === 'surface' || phase === 'over' && look.mode === 'submerged') return
  const v = prop.visualBoundsMm, fraction = look.mode === 'partial' ? look.submergedFraction : look.mode === 'submerged' ? 1 : 0
  const lineY = v.y + v.height * (1 - fraction)
  const depth = look.mode === 'surface' ? 0 : look.depth
  if (phase === 'under' && !water.clarity) return
  ctx.save()
  let tinted: HTMLCanvasElement | null = null
  try {
    clipWater(ctx, area, projection)
    ctx.translate(prop.positionMm.x, prop.positionMm.y); ctx.rotate(prop.rotationDeg * Math.PI / 180)
    ctx.beginPath()
    if (phase === 'under') ctx.rect(v.x, lineY, v.width, v.y + v.height - lineY)
    else ctx.rect(v.x, v.y, v.width, lineY - v.y)
    ctx.clip()
    ctx.globalAlpha = prop.appearance.opacity * (phase === 'under' ? water.clarity * (1 - depth * .82) : 1)
    if (phase === 'under' && !coverageOnly) {
      tinted = document.createElement('canvas'); tinted.width = bitmap.width; tinted.height = bitmap.height
      const source = tinted.getContext('2d')
      if (!source) throw new Error('无法创建水下图像合成画布。')
      source.drawImage(bitmap, 0, 0); source.globalCompositeOperation = 'source-atop'
      source.globalAlpha = .22 + depth * .48; source.fillStyle = water.color; source.fillRect(0, 0, tinted.width, tinted.height)
    }
    ctx.drawImage(tinted ?? bitmap, v.x, v.y, v.width, v.height)
    // Surface ripples stay inside the saved visual bounds; no new secret/shadow extent.
    if (!coverageOnly && phase === 'over' && look.mode === 'surface') {
      ctx.globalAlpha = prop.appearance.opacity * .38; ctx.strokeStyle = water.highlightColor
      ctx.lineWidth = Math.max(10, Math.min(v.width, v.height) * .006)
      ctx.beginPath(); ctx.ellipse(v.x + v.width / 2, v.y + v.height / 2, v.width * .46, v.height * .46, 0, .12, .8)
      ctx.stroke(); ctx.beginPath(); ctx.ellipse(v.x + v.width / 2, v.y + v.height / 2, v.width * .46, v.height * .46, 0, Math.PI + .12, Math.PI + .8); ctx.stroke()
    }
  } finally { ctx.restore(); if (tinted) tinted.width = tinted.height = 0 }
  if (!coverageOnly && phase === 'over' && look.mode !== 'submerged' && look.surfaceEffects) {
    const effects = look.surfaceEffects, bounds = waterVisualBounds(prop)
    ctx.save()
    let foam: HTMLCanvasElement | undefined
    try {
      clipWater(ctx, area, projection)
      ctx.translate(prop.positionMm.x, prop.positionMm.y); ctx.rotate(prop.rotationDeg * Math.PI / 180)
      ctx.beginPath(); ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height); ctx.clip()
      ctx.globalAlpha = prop.appearance.opacity * effects.ripples
      ctx.strokeStyle = water.highlightColor; ctx.lineCap = 'round'; ctx.lineJoin = 'round'
      const centerX = v.x + v.width / 2, centerY = look.mode === 'partial' ? lineY : v.y + v.height / 2
      const width = Math.max(12, Math.min(v.width, v.height) * .012)
      // Outside strokes follow the image's local frame; all rotation, opacity,
      // filtering, secret extent and support clipping remain owned by this prop.
      for (let i = 0; i < 2; i++) {
        ctx.lineWidth = width * (1 - i * .32); ctx.globalAlpha = prop.appearance.opacity * effects.ripples * (.55 - i * .18)
        const rx = v.width * (.51 + i * .035), ry = look.mode === 'partial' ? Math.min(v.width, v.height) * (.09 + i * .05) : v.height * (.45 + i * .045)
        ctx.beginPath(); ctx.ellipse(centerX, centerY, rx, ry, 0, .16, Math.PI - .16); ctx.stroke()
        ctx.beginPath(); ctx.ellipse(centerX, centerY, rx, ry, 0, Math.PI + .2, Math.PI * 2 - .2); ctx.stroke()
      }
      if (look.mode === 'partial' && effects.ripples) {
        foam = document.createElement('canvas'); foam.width = bitmap.width; foam.height = bitmap.height
        const source = foam.getContext('2d')
        if (!source) throw new Error('无法建立出水水线。')
        source.drawImage(bitmap, 0, 0); source.globalCompositeOperation = 'source-in'; source.fillStyle = water.highlightColor
        source.fillRect(0, 0, foam.width, foam.height)
        ctx.save(); ctx.beginPath(); ctx.rect(v.x, lineY - width, v.width, width * 2); ctx.clip()
        ctx.globalAlpha = prop.appearance.opacity * effects.ripples * .8; ctx.drawImage(foam, v.x, v.y, v.width, v.height); ctx.restore()
      }
      if (effects.wakeLengthMm > 0) {
        const stern = v.y + v.height * .93, end = v.y + v.height + effects.wakeLengthMm
        for (const side of [-1, 1]) for (let i = 0; i < 3; i++) {
          ctx.globalAlpha = prop.appearance.opacity * (.32 - i * .07)
          ctx.lineWidth = width * (1 - i * .18)
          ctx.beginPath(); ctx.moveTo(centerX + side * v.width * (.15 + i * .04), stern + effects.wakeLengthMm * i * .1)
          ctx.quadraticCurveTo(centerX + side * v.width * .3, stern + effects.wakeLengthMm * .55,
            centerX + side * v.width * (.43 + i * .025), end - effects.wakeLengthMm * i * .14); ctx.stroke()
        }
      }
    } finally { ctx.restore(); if (foam) foam.width = foam.height = 0 }
  }
}
