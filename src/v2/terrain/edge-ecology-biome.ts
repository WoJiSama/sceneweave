import {
  compileEnclosures, createNaturalSurface, createPublicSegmentClipper, distancePointToSegmentMm, getFluidSurfaceElevationMm,
  isLayerHidden, pointInPolygonMm, pointInResolvedMask, resolveFluidSettings, type PointMm, type TerrainAreaV2, type WorldPointMm,
} from '@sceneweave/core'
import type { EdgeEcologyClass, EdgeEcologyInputV3, EdgePaletteV3 } from './edge-ecology-types.js'
import { advance, clamp01, difference, dot, mix, pointBounds, segmentBounds, smoothstep01, spatialIndex, unit } from './fluid-geometry.js'
import type { GeologyV2 } from './geology.js'
import { areaBiome } from './natural-contacts.js'
import { createNaturalField } from './natural-field.js'
import { perimeterDistance } from './rock-contact-raster.js'
import type { RockContactFieldV3 } from './rock-contacts.js'
import { protectionIntersectsBox } from './rock-mass-protection.js'
import type { RockMassBoxProxyMm as Box, RockMassProtectionVolumeV3 } from './rock-mass-types.js'

type Rgb = EdgePaletteV3['soilRgb']
const blend = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
const tint = (color: Rgb, r: number, g: number, b: number): Rgb =>
  [clamp01(color[0] * r), clamp01(color[1] * g), clamp01(color[2] * b)]

function linear(hex: string): Rgb {
  const rgb = Number.parseInt(hex.slice(1), 16)
  function channel(shift: number) {
    const c = (rgb >> shift & 255) / 255
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
  }
  return [channel(16), channel(8), channel(0)]
}

function palette(kind: EdgeEcologyClass, ground: Rgb, mineral: Rgb, root: Rgb, tip: Rgb): EdgePaletteV3 {
  const dry = kind === 'dry', coast = kind === 'coastal'
  const soil = blend(ground, mineral, .48)
  const leaves = blend(blend(root, tip, coast ? .16 : dry ? .36 : .32), ground, .19)
  const main = dry ? tint(leaves, .89, .77, .61) : coast ? tint(leaves, .48, .62, .78) : tint(leaves, .39, .84, 1.13)
  const sun = blend(main, tip, dry ? .45 : coast ? .14 : .52)
  const inner = blend(main, root, .58)
  return {
    soilRgb: tint(soil, .49, .29, .21),
    innerFoliageRgb: dry || coast ? tint(inner, .44, .54, .81) : tint(inner, .36, .53, 1.16),
    mainFoliageRgb: main,
    tipFoliageRgb: dry ? tint(sun, 1.1, .89, .68) : coast ? tint(sun, 1.03, 1, .91) : tint(sun, .78, .91, .92),
    mossRgb: blend(main, soil, dry ? .62 : .34),
  }
}

// A contact texel contains a single complete height interval. Never use its
// alpha alone: a strong toe contact can be several storeys below the crest.
function pixel(field: RockContactFieldV3, p: PointMm, layer: RockContactFieldV3['layerOrder'][number]) {
  const { boundsMm: b, width, height } = field
  const x = Math.floor((p.x - b.x) * width / b.width), y = Math.floor((p.y - b.y) * height / b.height)
  const index = field.layerOrder.indexOf(layer)
  if (index < 0 || x < 0 || x >= width || y < 0 || y >= height) return -1
  return 4 * ((index * height + y) * width + x)
}

function contact(field: RockContactFieldV3 | undefined, p: WorldPointMm, layer: 'moisture' | 'shelter') {
  if (!field || !(layer === 'moisture' ? field.hasMoisture : field.hasShelter)) return 0
  const { pixels } = field
  const i = pixel(field, p, layer)
  if (i < 0 || !pixels[i + 3]) return 0
  const { minMm, spanMm } = layer === 'moisture' ? field.moistureRangeMm : field.shelterRangeMm
  const h = 255 * (p.elevationMm - minMm) / spanMm
  if (h < pixels[i] - .5 || h > pixels[i + 1] + .5) return 0
  if (layer === 'shelter') return Math.max(pixels[i + 2], pixels[i + 3]) / 255
  const peak = pixels[i + 2], edge = h < peak ? pixels[i] : pixels[i + 1]
  return pixels[i + 3] / 255 * (1 - smoothstep01(Math.abs(h - peak) / Math.max(1, Math.abs(peak - edge))))
}

function pigment(field: RockContactFieldV3 | undefined, p: WorldPointMm, ground: Rgb): Rgb {
  // The mineral contact layer is already linear. Away from a measured
  // deposit, use a desaturated sample of the local substrate.
  const grey = .21 * ground[0] + .72 * ground[1] + .07 * ground[2]
  const base = blend(ground, [grey, grey, grey], .64)
  if (!field?.hasPigment) return base
  const { pixels, toeRangeMm } = field
  const toe = pixel(field, p, 'toe'), i = pixel(field, p, 'pigment')
  if (i < 0 || toe < 0 || !pixels[toe + 3]) return base
  const elevation = toeRangeMm.minMm + (256 * pixels[toe] + pixels[toe + 1]) * toeRangeMm.spanMm / 65535
  if (Math.abs(elevation - p.elevationMm) > 1200) return base
  return blend(base, [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255], pixels[i + 3] / 255)
}

type Edge = { a: PointMm; b: PointMm; low: number; high: number }

function proximity(edges: Edge[], reach: number) {
  const index = spatialIndex(edges, edge => segmentBounds(edge.a, edge.b))
  return (p: WorldPointMm) => {
    let nearest = reach
    index.search(pointBounds(p, reach), ({ a, b, low, high }) => {
      if (p.elevationMm >= low && p.elevationMm <= high) {
        nearest = Math.min(nearest, distancePointToSegmentMm(p, a, b).distMm)
      }
    })
    return smoothstep01(1 - nearest / reach)
  }
}

function waterEvidence({ view, scene }: EdgeEcologyInputV3) {
  const banks: Edge[] = [], spray: Edge[] = [], pools: RockMassProtectionVolumeV3[] = []
  const lips: { sourceId: string; pointMm: WorldPointMm; tangent: PointMm; outward: PointMm }[] = []
  const floors = (scene?.floors ?? [view]).filter(f => view.audience !== 'player' || f.floor.visibility !== 'gm')
  const masks = new Set(floors.flatMap(f => f.privacyMasks))
  const volumes = new Set([...(scene?.privacyVolumes ?? []), ...floors.flatMap(f => f.privacyVolumes ?? [])])
  const regions = view.audience === 'player' ? [
    ...Array.from(masks, mask => ({ mask, low: -Infinity, high: Infinity })),
    ...Array.from(volumes, mask => ({ mask, low: mask.bottomElevationMm, high: mask.topElevationMm })),
  ] : []
  // A public centre alone is insufficient. Check the complete column,
  // including the crown fade and both sides of every hole boundary.
  function publicFootprint(p: PointMm, radius: number, low: number, high: number) {
    return !regions.some(r => low <= r.high && high >= r.low &&
      (pointInResolvedMask(r.mask, p) || perimeterDistance(p, r.mask.outerMm) <= radius ||
        r.mask.holesMm.some(h => perimeterDistance(p, h) <= radius)))
  }
  const clip = createPublicSegmentClipper(regions.map(r => r.mask))
  for (const floor of floors) {
    const water = new Map<string, { level: number; polygonMm: PointMm[] }>()
    for (const area of floor.terrainAreas) {
      if (area.kind !== 'water' || area.floorId !== floor.floor.id || isLayerHidden(floor.layers, area.layerId) ||
        view.audience === 'player' && area.visibility !== 'public') continue
      const level = getFluidSurfaceElevationMm(floor, area), polygonMm = area.polygonMm
      const x = polygonMm.map(p => p.x), y = polygonMm.map(p => p.y)
      pools.push({ kind: 'waterfall', sourceId: area.id, polygonMm, boxMm: {
        minX: Math.min(...x), minY: Math.min(...y), maxX: Math.max(...x), maxY: Math.max(...y),
        minElevationMm: level - resolveFluidSettings(area).depthMm, maxElevationMm: level + 300,
      } })
      if (resolveFluidSettings(area).liquid !== 'water' || polygonMm.some(p => !publicFootprint(p, 0, level, level))) continue
      water.set(area.id, { level, polygonMm })
      if (!floor.derivedRelations?.waterRegions) polygonMm.forEach((point, i) => {
        for (const [a, b] of clip(point, polygonMm[(i + 1) % polygonMm.length])) banks.push({ a, b, low: level - 650, high: level + 760 })
      })
    }
    for (const region of floor.derivedRelations?.waterRegions ?? []) {
      if (region.liquid !== 'water' || !region.sourceIds.every(id => water.has(id))) continue
      const z = region.surfaceElevationMm
      for (const e of region.shores) for (const [a, b] of clip(e.startMm, e.endMm)) banks.push({ a, b, low: z - 650, high: z + 760 })
    }
    function sheet(sourceId: string, points: PointMm[], top: number, bottom: number,
      offset: PointMm = { x: 0, y: 0 }, flow = offset) {
      const source = water.get(sourceId)
      if (!source || top <= bottom || points.length < 2 || source.level !== top) return
      // A privacy cut is never a new waterfall endpoint. Reject stale or
      // obscured source segments before expanding their spray onto stone.
      const visible = createPublicSegmentClipper(regions.filter(r => bottom <= r.high && top >= r.low).map(r => r.mask))
      for (let i = 0; i < points.length; i++) {
        const p = points[i]
        if (!publicFootprint(p, 0, bottom, top) || i && visible(points[i - 1], p).length !== 1) return
        // Derived outlets are rounded at terrain boundaries. Allow a
        // narrow bank seam, but never reuse a spill from relocated water.
        if (!pointInPolygonMm(p, source.polygonMm) && perimeterDistance(p, source.polygonMm) > 150) return
      }
      if (floor.floor.id === view.floor.id) for (const first of [true, false]) {
        const a = first ? points[0] : points.at(-2)!, b = first ? points[1] : points.at(-1)!
        const along = unit(difference(b, a))
        if (!along.x && !along.y) continue
        const normal = { x: along.y, y: -along.x }
        const outward = dot(flow, normal) < 0 ? { x: -normal.x, y: -normal.y } : normal
        const tangent = first ? { x: -along.x, y: -along.y } : along
        lips.push({ sourceId, pointMm: { ...(first ? a : b), elevationMm: top }, tangent, outward })
      }
      // Horizontal travel is linear in time, vertical drop is quadratic.
      const count = Math.max(1, Math.ceil(Math.hypot(offset.x, offset.y) / 500))
      for (let i = 1; i < points.length; i++) for (let j = 0; j < count; j++) {
        const t = (j + .5) / count
        for (const [a, b] of clip(advance(points[i - 1], offset, t), advance(points[i], offset, t))) {
          spray.push({ a, b, low: mix(top, bottom, ((j + 1) / count) ** 2) - 500, high: mix(top, bottom, (j / count) ** 2) + 900 })
        }
      }
    }
    for (const spill of floor.spills ?? []) {
      if (spill.sourceFloorId === floor.floor.id && (!scene || !spill.landingFloorId ||
        floors.some(f => f.floor.id === spill.landingFloorId))) {
        sheet(spill.sourceAreaId, spill.edgeMm, spill.sourceElevationMm, spill.landingElevationMm, spill.landingOffsetMm)
      }
    }
    for (const fall of floor.derivedRelations?.falls ?? []) {
      if (fall.floorId === floor.floor.id && fall.liquid === 'water' && water.get(fall.lowSourceId)?.level === fall.bottomElevationMm) {
        sheet(fall.highSourceId, fall.pointsMm, fall.topElevationMm, fall.bottomElevationMm, undefined, fall.downstreamUnit)
      }
    }
  }
  const ocean = view.environment.globalWaterLevelMm
  const water = spatialIndex(pools, ({ boxMm: b }) => ({
    x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY,
  }))
  return {
    banks: proximity(banks, 3800), spray: proximity(spray, 6500), ocean, lips, publicFootprint,
    limit(box: Box) {
      let low = ocean === undefined ? -Infinity : ocean + 300
      if (pools.length) water.search({ x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY }, pool => {
        if (pool.boxMm.maxElevationMm > low && protectionIntersectsBox(box, pool, 0)) low = pool.boxMm.maxElevationMm
      })
      return low
    },
  }
}

export interface EdgeSite {
  pointMm: WorldPointMm
  outward: PointMm
  toe?: WorldPointMm
  paint?: TerrainAreaV2
  rootDensity?: number
  shelter: number
}

export function edgeBiome(input: EdgeEcologyInputV3, geology: GeologyV2) {
  const { view, contacts, scene } = input
  const { banks, spray, ocean, limit, lips, publicFootprint } = waterEvidence(input)
  // The ordinary ground field projects all banks into XY. Reintroduce them
  // separately after checking Z, including on floors with stacked relief.
  const field = createNaturalField({ ...view, terrainAreas: view.terrainAreas.filter(a => a.kind === 'ground'),
    derivedRelations: view.derivedRelations && { ...view.derivedRelations, waterRegions: [] } })
  const nature = view.floor.nature
  const grass = (nature && nature.enabled !== false ? nature : createNaturalSurface()).grass
  const root = linear(grass.rootColor), tip = linear(grass.tipColor)
  const sea = ocean === undefined ? undefined : compileEnclosures(scene?.enclosures ?? view.enclosures ?? [], ocean)

  function exposure(toe: WorldPointMm | undefined, normal: PointMm) {
    if (!toe || ocean === undefined || !sea || toe.elevationMm > ocean + 3000) return 0
    // A shelf or harbour apron can separate the toe from open water.
    // Require a wet column on an outward transect, outside sealed air.
    for (const distance of [500, 2000, 4500, 8000, 12000, 16500, 21000]) {
      for (const fan of [0, -.46, .46]) {
        const p = advance(advance(toe, normal, distance), { x: -normal.y, y: normal.x }, fan * distance)
        const ground = geology.terrainIntervalsAt(view.floor.id, p, 'excavated').at(-1)
        if (ground && ground.topElevationMm < ocean - 40 && sea.mediumAt({ ...p, elevationMm: ocean - 1 }) === 'water') {
          return 1 - .35 * distance / 21000
        }
      }
    }
    return 0
  }

  function sample({ pointMm: p, outward, toe, paint, rootDensity, shelter }: EdgeSite) {
    if (rootDensity === 0 || p.elevationMm <= (ocean ?? -Infinity)) return
    const q = advance(p, outward, -160)
    const surface = field.sample(q.x, q.y)
    const material = paint && areaBiome(paint)
    const T = material === 'meadow' ? 1 : material === 'mud' ? .79 :
      !paint && !toe ? surface.biomes.meadow + .75 * surface.biomes.mud : 0
    const G = clamp01(surface.grass * grass.density)
    const S = Math.max(shelter, contact(contacts, p, 'shelter'))
    const R = rootDensity ?? clamp01(.42 * T + .33 * G + .25 * S)
    const F = spray(p)
    const W = Math.max(surface.wetness, contact(contacts, p, 'moisture'), banks(p), F)
    const C = exposure(toe, outward)
    const A = (1 - T) * (1 - G) * (1 - W)
    const lushness = clamp01(.50 * T + .18 * R + .14 * G + .12 * W + .06 * S - .14 * C)
    const ecologyClass: EdgeEcologyClass = C ? 'coastal' : lushness >= .5 && T >= .55 ? 'lush' : 'dry'
    const score = .26 * lushness + .14 * G + .22 * W + .26 * S + .12 * R - .12 * A
    const ground = linear(surface.color)
    return { ecologyClass, lushness, moisture: W, density: R, score, activeSpray: F > .05,
      palette: palette(ecologyClass, ground, pigment(contacts, toe ?? p, ground), root, tip) }
  }
  function sprayMoss(p: WorldPointMm) {
    const ground = linear(field.sample(p.x, p.y).color)
    return palette('lush', ground, pigment(contacts, p, ground), root, tip).mossRgb
  }
  return { sample, limit, lips, publicFootprint, sprayMoss }
}
