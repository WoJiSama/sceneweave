import * as THREE from 'three'
import {
  createPublicSegmentClipper, distancePointToSegmentMm, isLayerHidden, pointInPolygonMm, pointInResolvedMask, resolveFluidSettings,
  type PointMm, type SolidIntervalV2, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { geologyForView, getFluidSurfaceElevationMm, naturalNoise } from '@sceneweave/terrain'
import { addMesh } from './architecture.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import { frameUniform } from './surface-detail.js'
import { sharedDetailTexture } from './surface-detail-textures.js'

const { clamp, lerp, smoothstep } = THREE.MathUtils
const distance = (a: PointMm, b: PointMm) => Math.hypot(b.x - a.x, b.y - a.y)

function rim(points: PointMm[]) {
  const arc = [0]
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length]
    arc.push(arc[i] + distance(a, b))
    area += a.x * b.y - a.y * b.x
  }
  const perimeter = arc.at(-1)!
  function at(s: number) {
    const d = (s % perimeter + perimeter) % perimeter
    let lo = 0, hi = points.length
    while (hi > lo + 1) {
      const mid = (lo + hi) >> 1
      if (arc[mid] <= d) lo = mid
      else hi = mid
    }
    const a = points[lo], b = points[hi % points.length], length = arc[hi] - arc[lo]
    const t = (d - arc[lo]) / length, sign = Math.sign(area)
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), nx: sign * (b.y - a.y) / length, ny: sign * (a.x - b.x) / length }
  }
  return { perimeter, at }
}

type Station = ReturnType<ReturnType<typeof rim>['at']>
interface Anchor extends Station { elevationMm: number; thickness: number; seed: number; density: number; turf?: number }
interface Cluster {
  arcMm: number
  perimeterMm: number
  widthMm: number
  spacingMm: number
  anchors: Anchor[]
}

function along(p: Station, out: number) {
  return { x: Math.round(p.x + p.nx * out), y: Math.round(p.y + p.ny * out) }
}

function nearRing(p: PointMm, ring: PointMm[], radius: number) {
  return ring.some((a, i) => distancePointToSegmentMm(p, a, ring[(i + 1) % ring.length]).distMm <= radius)
}

/** A through-cut can leave more than one span. Follow the roof connected to
 * the actual patch's top, including a thin lip above an excavated gallery. */
export function connectedLip(host: readonly SolidIntervalV2[], visible: readonly SolidIntervalV2[], owner?: string) {
  const patch = host.findLast(s => s.bottom === 'floating-rock' && s.bottomEntityId === owner && s.top === 'ground')
  if (!patch) return
  return visible.findLast(s => s.top === patch.top && s.entityId === patch.entityId &&
    Math.abs(s.topElevationMm - patch.topElevationMm) < .001 &&
    (s.bottom === 'excavation-ceiling' || s.bottom === 'floating-rock' && s.bottomEntityId === owner))
}

function growthSite(view: WorldViewV2, land: TerrainAreaV2[]) {
  const geology = geologyForView(view), id = view.floor.id
  const areas = new Map(land.map(a => [a.id, a]))
  return (station: Station): Anchor | undefined => {
    const p = along(station, -95)
    const host = geology.terrainIntervalsAt(id, p, 'host')
    // Adjacent paints can share one underside. Accept the local top paint
    // or the shell owner, but never an unrelated interval in this column.
    const local = land.find(a => pointInPolygonMm(p, a.polygonMm))
    if (land.length && !local) return
    const base = host.findLast(s => s.bottom === 'floating-rock' && s.top === 'ground' &&
      (s.bottomEntityId === local?.id || s.entityId === local?.id))
    if (!base) return
    const area = base.bottomEntityId ? areas.get(base.bottomEntityId) : undefined
    const support = area?.groundSupport ?? (!land.length ? { mode: 'auto' as const } : undefined)
    if (!support || (support.mode !== 'floating' && support.mode !== 'auto') || support.rootDensity === 0) return
    const span = connectedLip(host, geology.terrainIntervalsAt(id, p, 'excavated'), base.bottomEntityId)
    if (!span || span.topElevationMm - span.bottomElevationMm < 130) return
    // A seam between two paints with different supports is not an outer lip.
    const outside = geology.terrainIntervalsAt(id, along(station, 160), 'excavated')
    if (outside.some(s => s.topElevationMm >= span.topElevationMm - 1800 && s.bottomElevationMm < span.topElevationMm)) return
    const paint = span.entityId ? areas.get(span.entityId) : area
    const turf = paint ? (paint.material === 'ground-grass' ? 1 : paint.material === 'ground-loam' ? .7 : .08) : undefined
    return { ...station, elevationMm: span.topElevationMm, thickness: span.topElevationMm - span.bottomElevationMm,
      density: support.rootDensity ?? .48, seed: support.seed ?? 19, turf }
  }
}

interface WaterEdge { a: PointMm; b: PointMm; level: number; impact?: PointMm }

/** Derived shores exclude seams between adjoining water polygons. Use the
 * authored boundary only where the current view has no derived water. */
function waterEdges(view: WorldViewV2) {
  const banks: WaterEdge[] = [], falls: WaterEdge[] = []
  const clip = createPublicSegmentClipper(view.audience === 'player' ? [...view.privacyMasks, ...view.privacyVolumes ?? []] : [])
  function add(target: WaterEdge[], start: PointMm, end: PointMm, level: number, impact?: PointMm) {
    if (start.x === end.x && start.y === end.y) return
    for (const [a, b] of clip(start, end)) target.push({ a, b, level, impact })
  }
  const waters = view.terrainAreas.filter(a => a.kind === 'water' && !isLayerHidden(view.layers, a.layerId)
    && resolveFluidSettings(a).liquid === 'water')
  if (view.derivedRelations?.waterRegions) {
    for (const region of view.derivedRelations.waterRegions) if (region.liquid === 'water' && region.floorId === view.floor.id) {
      for (const e of region.shores) add(banks, e.startMm, e.endMm, region.surfaceElevationMm)
    }
  } else for (const water of waters) {
    const level = getFluidSurfaceElevationMm(view, water)
    water.polygonMm.forEach((a, i, ring) => add(banks, a, ring[(i + 1) % ring.length], level))
  }
  for (const spill of view.spills ?? []) {
    if (spill.sourceFloorId !== view.floor.id || !waters.some(w => w.id === spill.sourceAreaId)) continue
    const points = spill.edgeMm
    for (let i = 1; i < points.length; i++) add(falls, points[i - 1], points[i], spill.sourceElevationMm, spill.landingOffsetMm)
  }
  for (const fall of view.derivedRelations?.falls ?? []) {
    if (fall.floorId !== view.floor.id || fall.liquid !== 'water') continue
    const points = fall.pointsMm
    for (let i = 1; i < points.length; i++) add(falls, points[i - 1], points[i], fall.topElevationMm)
  }
  return { banks, falls }
}

function proximity(p: Anchor, edges: WaterEdge[], tolerance: number) {
  let nearest: number | undefined
  for (const { a, b, level } of edges) {
    if (Math.abs(level - p.elevationMm) > tolerance) continue
    nearest = Math.min(nearest ?? Infinity, distancePointToSegmentMm(p, a, b).distMm)
  }
  return nearest
}

function coversChannel(p: Anchor, edge: WaterEdge, radius: number) {
  const { a, b, impact, level } = edge
  if (Math.abs(p.elevationMm - level) > 1400) return false
  if (distancePointToSegmentMm(p, a, b).distMm <= radius) return true
  if (!impact || !impact.x && !impact.y) return false
  const channel = [a, b, { x: b.x + impact.x, y: b.y + impact.y }, { x: a.x + impact.x, y: a.y + impact.y }]
  return pointInPolygonMm(p, channel) || nearRing(p, channel, radius)
}

/** No geometry or placement cache. Even an overhanging card must stay clear
 * of a mask, so reserve the complete horizontal envelope around each tuft. */
export function planHangingRoots(view: WorldViewV2): Cluster[] {
  if (view.floor.terrainDomain !== 'patches') return []
  const land = view.terrainAreas.filter(a => a.kind === 'ground' && !isLayerHidden(view.layers, a.layerId)
    && !(a.spaceId && view.excavations?.some(cut => cut.id === a.spaceId)))
    .sort((a, b) => b.priority - a.priority || b.elevationMm - a.elevationMm)
  if (land.length && !land.some(({ groundSupport: g }) => g && (g.mode === 'floating' || g.mode === 'auto') && g.rootDensity !== 0)) return []
  const outlines = geologyForView(view).patchOutlines(view.floor.id)
  if (!outlines.length) return []
  const anchor = growthSite(view, land)
  const { banks, falls } = waterEdges(view)
  const masks = view.audience === 'player' ? [...view.privacyMasks, ...view.privacyVolumes ?? []] : []
  const rooms = view.rooms.filter(room => !isLayerHidden(view.layers, room.layerId))
  const result: Cluster[] = []
  for (const [points] of outlines) {
    const { perimeter, at } = rim(points)
    if (perimeter < 4000) continue
    const count = Math.min(2048, Math.ceil(perimeter / 720)), step = perimeter / count
    const sites = []
    for (let i = 0; i < count; i++) {
      const arc = step * (i + .37)
      const p = anchor(at(arc))
      if (!p) continue
      const random = (salt: number) => naturalNoise(p.x / 580, p.y / 580, p.seed ^ salt)
      const width = 500 + 1300 * random(17)
      const reach = width / 2 + 1500
      if (masks.some(m => pointInResolvedMask(m, p) || nearRing(p, m.outerMm, reach) || m.holesMm.some(h => nearRing(p, h, reach)))) continue
      if (rooms.some(room => pointInPolygonMm(p, room.polygonMm) || nearRing(p, room.polygonMm, reach))) continue
      if (falls.some(edge => coversChannel(p, edge, reach))) continue
      const fall = proximity(p, falls, 1400), bank = proximity(p, banks, 650)
      const a = at(arc - 1200), b = at(arc + 1200)
      const curvature = clamp(1 - a.nx * b.nx - a.ny * b.ny, 0, 1)
      const recess = ((a.x + b.x - 2 * p.x) * p.nx + (a.y + b.y - 2 * p.y) * p.ny) / 2400
      const shade = .55 * smoothstep(p.thickness, 160, 2150) + .45 * clamp(.4 + recess, 0, 1)
      let score = 15 * shade + 10 * (.32 * curvature + .68 * random(73)), weight = 25
      if (fall !== undefined) { score += 35 * (1 - smoothstep(fall, reach, 9800)); weight += 35 }
      if (bank !== undefined) { score += 20 * (1 - smoothstep(bank, 0, 5500)); weight += 20 }
      if (p.turf !== undefined) { score += 20 * p.turf; weight += 20 }
      const spacing = 4000 + 2500 * (1 - p.density) + 2500 * random(37)
      sites.push({ p, arc, width, spacing, score: score / weight, shoots: 3 + Math.min(2, Math.floor(random(51) * 3)) })
    }
    const eligible = step * sites.length
    let free = eligible * .4
    let budget = Math.round(step * sites.reduce((sum, site) => sum + site.p.density, 0) / 4500)
    const first = result.length
    for (const { p, arc, width, spacing, shoots } of sites.sort((a, b) => b.score - a.score)) {
      if (!budget || result.length >= 56) break
      // Count the leaf spread too. Do not spend the empty arc on foliage.
      if (width + 850 > free) continue
      if (result.some((other, i) => {
        const d = Math.abs(arc - other.arcMm), gap = Math.max(spacing, other.spacingMm)
        return (i >= first && Math.min(d, perimeter - d) < gap) || distance(p, other.anchors[0]) < gap
      })) continue
      const anchors = [p]
      for (const offset of [-.5, .5, -.24, .24].slice(0, shoots - 1)) {
        const q = anchor(at(arc + offset * width))
        if (!q || q.nx * p.nx + q.ny * p.ny < .72 || Math.abs(q.elevationMm - p.elevationMm) > 700) break
        anchors.push(q)
      }
      if (anchors.length < 3) continue
      result.push({ arcMm: arc, perimeterMm: perimeter, widthMm: width, spacingMm: spacing, anchors })
      free -= width + 850
      budget--
    }
  }
  return result
}

// Four 128px sprigs. The top centre of each is attached to a stem. Work
// directly in sRGB bytes so generation needs no canvas or external image.
const atlasSize = 256, cell = atlasSize / 2
const cutoff = .44

/** Keep a similar fraction of passing texels as the sprigs shrink on a
 * single-sample render target. Always filter the unscaled source alpha so
 * compensation never accumulates. Subpixel cards fade out at the last mips. */
function foliageMips(data: Uint8Array) {
  const levels = [{ data, width: atlasSize, height: atlasSize }]
  const threshold = Math.ceil(cutoff * 255)
  let coverage = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] >= threshold) coverage++
  coverage /= atlasSize * atlasSize
  for (let size = cell; size >= 1; size /= 2) {
    const raw = new Uint8Array(size * size * 4), histogram = new Uint32Array(256)
    const stride = size * 8
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4, start = y * 2 * stride + x * 8
      for (let k = 0; k < 4; k++) {
        const j = start + k
        raw[i + k] = (data[j] + data[j + 4] + data[j + stride] + data[j + stride + 4] + 2) >> 2
      }
      histogram[raw[i + 3]]++
    }
    data = raw
    const pixels = raw.slice()
    if (size >= 8) {
      let remaining = Math.round(coverage * size * size), split = 255
      while (split > 1 && remaining > histogram[split]) remaining -= histogram[split--]
      const gain = clamp(threshold / split, .95, 1.35)
      for (let i = 3; i < pixels.length; i += 4) pixels[i] = Math.min(255, Math.round(pixels[i] * gain))
    }
    levels.push({ data: pixels, width: size, height: size })
  }
  return levels
}

const leafAtlas = sharedDetailTexture(() => {
  const data = new Uint8Array(atlasSize * atlasSize * 4)
  for (let variant = 0; variant < 4; variant++) {
    const ox = (variant % 2) * cell, oy = (variant >> 1) * cell
    function pixel(x: number, y: number, alpha: number, r: number, g: number, b: number) {
      if (x < 9 || y < 9 || x >= cell - 9 || y >= cell - 9 || alpha <= 0) return
      const i = ((oy + y) * atlasSize + ox + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = Math.max(data[i + 3], Math.round(Math.min(1, alpha) * 255))
    }
    function stem(x: number, y: number, tx: number, ty: number, radius: number) {
      const dx = tx - x, dy = ty - y
      for (let j = Math.floor(y - 2); j <= ty + 2; j++) for (let i = Math.floor(Math.min(x, tx) - 2); i <= Math.max(x, tx) + 2; i++) {
        const t = clamp(((i - x) * dx + (j - y) * dy) / (dx * dx + dy * dy), 0, 1)
        pixel(i, j, radius + .5 - Math.hypot(i - x - t * dx, j - y - t * dy), 111, 130, 48)
      }
    }
    function blade(x: number, y: number, dx: number, dy: number, width: number, age: number) {
      const length = Math.hypot(dx, dy), side = Math.sign(dx)
      const lo = Math.floor(Math.min(x, x + dx) - width * 1.3)
      for (let j = Math.floor(y - width); j <= y + dy + width; j++) for (let i = lo; i <= Math.max(x, x + dx) + width; i++) {
        const t = ((i - x) * dx + (j - y) * dy) / (length * length)
        if (t <= 0 || t >= 1) continue
        const across = ((i - x) * dy - (j - y) * dx) / length - side * 2.3 * t * (1 - t) * 4
        const edge = width * Math.sin(Math.PI * t ** (.68 + .07 * variant)) ** (variant === 1 ? .87 : .62)
          * (across > 0 ? 1.05 : .92) * (1 + .035 * Math.sin(t * 35))
        const margin = edge - Math.abs(across)
        if (margin < -.5) continue
        const vein = Math.max(0, 1 - Math.abs(across) / 1.35) * (1 - t)
        const ribs = Math.max(0, Math.cos(t * 29 - Math.abs(across) * .54)) ** 6
        const shade = .79 + .12 * t + .10 * (across > 0 ? 1 : 0) + .27 * vein + .07 * ribs + .09 / (1 + Math.abs(margin))
        pixel(i, j, margin + .5, (147 - age * 78) * shade, (182 - age * 66) * shade, (73 - age * 18) * shade)
      }
    }
    const bend = [-8, 6, 10, -4][variant]
    stem(64, 8, 64 + bend, 87, 1.65)
    for (let i = 0; i < 6; i++) {
      if (i === 4 && variant === 2 || i === 1 && variant === 3) continue
      const dir = (i + variant) % 2 ? -1 : 1
      const n = naturalNoise(i * 3.4, variant * 1.7, 217)
      const y = 13 + i * 10.8, x = 64 + (y - 8) * bend / 79
      const root = x + dir * (7 + 6 * n)
      stem(x, y, root, y + 7, 1.15)
      blade(root, y + 7, dir * (29 + n * 9 - i * .8), 12 + 3 * i + 6 * n,
        [12.6, 9.2, 13.8, 11.8][variant] * (.9 + .16 * n), .75 - i * .089 + n * .21)
    }
    blade(64 + bend, 83, bend * 1.25, 33, 10 + variant, .15)
  }
  // Propagate edge colour without changing alpha. A 9 px gutter on each
  // side isolates adjacent silhouettes through the first four mip levels.
  const filled = new Uint8Array(atlasSize * atlasSize)
  for (let i = 0; i < filled.length; i++) if (data[i * 4 + 3]) filled[i] = 1
  for (let pass = 1; pass <= 8; pass++) {
    for (let i = 0; i < filled.length; i++) {
      if (filled[i]) continue
      const source = filled[i - 1] === pass ? i - 1 : filled[i + 1] === pass ? i + 1 :
        filled[i - atlasSize] === pass ? i - atlasSize : filled[i + atlasSize] === pass ? i + atlasSize : -1
      if (source < 0) continue
      filled[i] = pass + 1
      for (let k = 0; k < 3; k++) data[i * 4 + k] = data[source * 4 + k]
    }
  }
  for (let i = 0; i < filled.length; i++) if (!filled[i]) {
    data[i * 4] = 80
    data[i * 4 + 1] = 132
    data[i * 4 + 2] = 52
  }
  const texture = new THREE.DataTexture(data, atlasSize, atlasSize)
  texture.name = 'Hanging root foliage'
  texture.colorSpace = THREE.SRGBColorSpace
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.mipmaps = foliageMips(data)
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return texture
})

function batch() {
  const positions: number[] = [], normals: number[] = [], uv: number[] = [], colors: number[] = []
  const levels = Array.from({ length: 5 }, () => [] as number[])
  function vertex(p: THREE.Vector3, normal: THREE.Vector3, u: number, v: number, tint: THREE.Color) {
    positions.push(p.x, p.y, p.z)
    normals.push(normal.x, normal.y, normal.z)
    uv.push(u, v)
    colors.push(tint.r, tint.g, tint.b)
  }
  return { positions, normals, uv, colors, levels, vertex }
}
type Batch = ReturnType<typeof batch>

// Unit tangent transport keeps the same ring seam through both the shoulder
// bend and the almost vertical, gravity-dominated part of the stem.
function tube(out: Batch, path: THREE.Vector3[], sides: number, base: number, tip: number, level: number) {
  const tangent = new THREE.Vector3(), prev = new THREE.Vector3()
  const u = new THREE.Vector3(), v = new THREE.Vector3(), rotation = new THREE.Quaternion()
  const normal = new THREE.Vector3(), point = new THREE.Vector3(), color = new THREE.Color()
  const bark = new THREE.Color('#75532f'), green = new THREE.Color('#647535')
  const index = out.levels[level], segments = path.length - 1
  for (let i = 0; i <= segments; i++) {
    tangent.subVectors(path[Math.min(segments, i + 1)], path[Math.max(0, i - 1)]).normalize()
    if (!i) {
      u.set(0, 1, 0)
      if (Math.abs(tangent.y) > .9) u.set(1, 0, 0)
      u.cross(tangent).normalize()
    } else u.applyQuaternion(rotation.setFromUnitVectors(prev, tangent)).normalize()
    v.crossVectors(tangent, u).normalize()
    prev.copy(tangent)
    const t = i / segments, radius = lerp(tip, base, (1 - t) ** 1.18)
    const start = out.positions.length / 3
    for (let j = 0; j < sides; j++) {
      const angle = j * Math.PI * 2 / sides
      normal.copy(u).multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle))
      point.copy(path[i]).addScaledVector(normal, radius)
      color.copy(bark).lerp(green, t).multiplyScalar(.69 + .24 * t + .07 * Math.sin(angle))
      out.vertex(point, normal, j / sides, t, color)
      if (i) {
        const a = start + j, b = start + (j + 1) % sides
        index.push(a - sides, b - sides, a, b - sides, b, a)
      }
    }
    if (!i || i === segments) for (let j = 2; j < sides; j++) {
      if (!i) index.push(start, start + j, start + j - 1)
      else index.push(start, start + j - 1, start + j)
    }
  }
}

function card(out: Batch, root: THREE.Vector3, facing: THREE.Vector3, width: number, variant: number, level: number) {
  const start = out.positions.length / 3
  const side = new THREE.Vector3(facing.z, 0, -facing.x)
  const point = new THREE.Vector3(), normal = new THREE.Vector3(), color = new THREE.Color()
  const index = out.levels[level]
  const lean = (variant % 2 ? 1 : -1) * (variant < 2 ? .18 : .32)
  for (let row = 0; row <= 1; row++) for (let col = -1; col <= 1; col++) {
    point.copy(root).addScaledVector(side, (col * .5 + lean * row) * width)
      .addScaledVector(facing, width * (.33 * row - .085 * Math.abs(col)))
    point.y -= width * (row * 1.04 + .03 * Math.abs(col) - col * lean * .5)
    normal.copy(facing).addScaledVector(side, col * .3)
    normal.y = .49 - .19 * row
    normal.normalize()
    color.setScalar(.77 + .21 * row)
    const x = (variant % 2) * cell + 64 + col * 58
    const y = (variant >> 1) * cell + 8 + row * 114
    out.vertex(point, normal, x / atlasSize, y / atlasSize, color)
    if (!row && col < 1) {
      const a = start + col + 1
      index.push(a, a + 3, a + 1, a + 1, a + 3, a + 4)
    }
  }
}

function grow(stems: Batch, leaves: Batch, anchor: Anchor, length: number, shoot: number) {
  const { x, y, nx, ny, seed, elevationMm, thickness } = anchor
  const noise = (salt: number) => naturalNoise(x * .0031, y * .0037, seed ^ salt)
  const facing = new THREE.Vector3(nx, 0, ny), side = new THREE.Vector3(ny, 0, -nx)
  const origin = new THREE.Vector3(x, elevationMm - Math.min(195, thickness * .33), y)
    .multiplyScalar(.001).addScaledVector(facing, -.095)
  const sides = 5 + Math.min(2, Math.floor(noise(13) * 3))
  const segments = clamp(4 + Math.round(length * 1.15), 6, 12)
  const path = [origin]
  const phase = noise(137) * 2 * Math.PI
  const step = (length - .51) / (segments - 2)
  for (let i = 1; i <= segments; i++) {
    // Short steps hug the lip. The remaining arc is measured along the
    // curve, so a more sinuous vine is not artificially longer.
    const run = i === 1 ? .215 : i === 2 ? .295 : step
    const t = i / segments
    const outward = i === 1 ? .91 : i === 2 ? .49 : .042 * Math.sin(phase + t * 9)
    const sway = .14 * Math.cos(t * 10 + phase) + .023 * Math.sin(phase)
    const next = path[i - 1].clone().addScaledVector(facing, run * outward).addScaledVector(side, run * sway)
    next.y -= run * Math.sqrt(1 - outward * outward - sway * sway)
    path.push(next)
  }
  const level = shoot === 0 ? (noise(19) < .48 ? 4 : 3) : shoot === 1 ? 2 : 1
  tube(stems, path, sides, .025 + noise(41) * (shoot ? .022 : .04), .005 + noise(53) * .01, level)
  const dir = new THREE.Vector3(), bud = new THREE.Vector3()
  for (let i = 1; i < segments; i++) {
    const t = i / segments
    const yaw = (i % 2 ? -1 : 1) * (.18 + 1.08 * noise(101 + i))
    dir.copy(facing).multiplyScalar(Math.cos(yaw)).addScaledVector(side, Math.sin(yaw))
    const size = (.49 + .32 * noise(191 + i)) * (1 - .44 * t)
    const detail = i === 2 || i === Math.ceil(segments * .6) ? 3 : i % 3 === 0 ? 2 : i % 2 ? 1 : 0
    bud.lerpVectors(path[i], path[i + 1], noise(239 + i) * .36)
    card(leaves, bud, dir, size, (shoot + i + Math.floor(phase)) % 4, Math.min(level, detail))
  }
  if (!shoot && noise(89) > .33) {
    const start = path[Math.floor(segments * .44)]
    const branch = [start]
    const sign = noise(49) > .5 ? 1 : -1
    for (let i = 1; i <= 5; i++) {
      const point = start.clone().addScaledVector(facing, .039 * i).addScaledVector(side, sign * .39 * (1 - Math.exp(-i * .57)))
      point.y -= .105 * i + .019 * i * i
      branch.push(point)
    }
    tube(stems, branch, 5, .019, .005, 0)
    card(leaves, branch[2], facing, .48, 2, 0)
    card(leaves, branch[4], dir, .34, 0, 0)
  }
}

function mount(out: Batch, foliage: boolean, frame: ReturnType<typeof frameUniform>, tracker: ResourceTracker, group: THREE.Group) {
  const { positions, normals, colors, uv, levels } = out
  const geometry = tracker.trackGeometry(new THREE.BufferGeometry())
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  const counts = new Uint32Array(5)
  const indices = levels.reverse().flat()
  geometry.setIndex(indices)
  let end = 0
  for (let i = 0; i < 5; i++) counts[4 - i] = end += levels[i].length
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({
    vertexColors: true, side: THREE.DoubleSide, depthWrite: true, transparent: false,
    roughness: foliage ? .87 : .91, alphaTest: cutoff, map: foliage ? leafAtlas(tracker) : null,
  }))
  const mesh = addMesh(group, foliage ? 'hanging-root-leaves' : 'hanging-roots', geometry, material)
  mesh.castShadow = false
  mesh.raycast = () => {}
  // Export starts with the complete buffers. Every live pass, including
  // reflections, selects only a prefix of the immutable index sequence.
  geometry.setDrawRange(0, counts[0])
  mesh.onBeforeRender = () => {
    const scale = frame.value.x
    const level = scale >= .925 ? 0 : scale >= .775 ? 1 : scale >= .625 ? 2 : scale >= .475 ? 3 : 4
    if (geometry.drawRange.count !== counts[level]) geometry.setDrawRange(0, counts[level])
  }
}

export function hangingRoots(view: WorldViewV2, quality: ThreeQuality, tracker: ResourceTracker, group: THREE.Group) {
  const clusters = planHangingRoots(view)
  if (!clusters.length) return
  const stems = batch(), leaves = batch()
  for (const { anchors } of clusters) {
    const { x, y, seed } = anchors[0]
    const sample = naturalNoise(x / 1650, y / 1650, seed ^ 113)
    const length = sample > .83 ? 7 + (sample - .83) * 17 : 3.8 + 3.2 * sample / .83
    anchors.forEach((a, i) => {
      const ratio = i ? .35 + .5 * naturalNoise(a.x / 570, a.y / 580, seed ^ (i * 79)) : 1
      grow(stems, leaves, a, Math.max(1.8, length * ratio), i)
    })
  }
  const frame = frameUniform(tracker, quality)
  mount(stems, false, frame, tracker, group)
  mount(leaves, true, frame, tracker, group)
}
