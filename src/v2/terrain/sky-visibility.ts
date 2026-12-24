import { isLayerHidden, pointInResolvedMask, sameJsonValue, type AudienceSceneV2, type WorldViewV2 } from '@sceneweave/core'
import type { SkyVisibilityOptionsV3, SkyVisibilityStatsV3 } from './a4-types.js'
import { fluidRing, overlaps } from './fluid-geometry.js'
import type { GeologyFacetV2, GeologyV2 } from './geology.js'
import type { RockMassBoxProxyMm } from './rock-mass-types.js'
import { facetsOf, spatialSolids, surfaceBlocks } from './spatial-solids.js'

export interface SkyVisibilityInput {
  /** Nine numbers per triangle, in map X, map Y, absolute elevation order. */
  readonly trianglesMm: ArrayLike<number>
  /** Three numbers per receiver in the same coordinates. */
  readonly positionsMm: ArrayLike<number>
  readonly normals?: ArrayLike<number>
  /** Conservative structural solids. Only the named receiver can ignore its own box. */
  readonly proxies?: readonly { box: RockMassBoxProxyMm; receiver?: number }[]
}

type Face = Pick<GeologyFacetV2, 'a' | 'b' | 'c'>

/** A partially exposed polygon survives audience filtering intact. Discard
 * facets touching a protected region before they can cast oblique shadows
 * outside it. Bounds are conservative, including along hole boundaries. */
function skyMasks(floors: WorldViewV2[], scene?: AudienceSceneV2) {
  const volumes = [...new Set([...(scene?.privacyVolumes ?? []), ...floors.flatMap(v => v.privacyVolumes ?? [])])]
  // Core can project one volume onto several 2D floors with anonymized
  // IDs. Keep its actual height range, and include any 2D-only masks.
  const regions = [...volumes]
  for (const v of floors) for (const mask of v.privacyMasks) {
    if (!regions.some(r => sameJsonValue(r.outerMm, mask.outerMm) && sameJsonValue(r.holesMm, mask.holesMm))) {
      regions.push({ ...mask, bottomElevationMm: -Infinity, topElevationMm: Infinity })
    }
  }
  return regions.map(mask => {
    const outer = fluidRing(mask.outerMm), holes = mask.holesMm.map(fluidRing)
    return ({ a, b, c }: Face) => {
      if (Math.min(a.elevationMm, b.elevationMm, c.elevationMm) > mask.topElevationMm ||
          Math.max(a.elevationMm, b.elevationMm, c.elevationMm) < mask.bottomElevationMm) return false
      const x = Math.min(a.x, b.x, c.x), y = Math.min(a.y, b.y, c.y)
      const box = { x, y, width: Math.max(a.x, b.x, c.x) - x, height: Math.max(a.y, b.y, c.y) - y }
      return overlaps(outer.bounds, box) && (pointInResolvedMask(mask, a) ||
        outer.index.search(box, () => true) || holes.some(h => h.index.search(box, () => true)))
    }
  })
}

/** Collect from the mounted audience projection only. Use the same openings,
 * roof sections and effective deck heights as spatial light queries. */
export function skyOccluderTriangles(view: WorldViewV2, geology: GeologyV2, scene?: AudienceSceneV2) {
  const matches = (v: Pick<GeologyV2, 'audience' | 'sourceId'>) =>
    v.audience === view.audience && v.sourceId === view.sourceId
  if (!matches(geology) || scene && (!matches(scene) || !scene.floors.every(matches) ||
      !scene.floors.some(v => v.floor.id === view.floor.id))) throw new Error('Sky projection mismatch')
  const player = view.audience === 'player'
  const floors = (scene?.floors ?? [view]).map(v => v.floor.id === view.floor.id ? view : v)
    .filter(v => !player || v.floor.visibility !== 'gm')
  const groups: (readonly Face[])[] = []
  const masks = player ? skyMasks(floors, scene) : []
  let count = 0
  for (const floor of floors) {
    if (floor.floor.terrainDomain === 'none') continue
    for (const tile of geology.tiles(floor.floor.id)) {
      // Gentle ground cannot block the five rays of its own floor. Higher
      // storeys and suspended ground can block receivers on lower floors.
      if (!tile.castsShadow && floor.floor.elevationMm <= view.floor.elevationMm &&
        floor.floor.terrainDomain !== 'patches') continue
      groups.push(tile.facets)
      count += tile.facets.length
    }
  }
  const architecture = floors.map(v => {
    const visible = (item: { visibility?: string; layerId?: string }) =>
      (!player || item.visibility !== 'gm') && !isLayerHidden(v.layers, item.layerId)
    return { ...v, rooms: v.rooms.filter(visible), walls: v.walls.filter(visible),
      buildings: v.buildings.filter(visible), paths: v.paths.filter(p => p.kind === 'bridge' && visible(p)),
      props: [], terrainAreas: v.terrainAreas.filter(visible) }
  })
  const solids = spatialSolids(architecture, [], geology)
  const { x, y, width, height } = view.boundsMm
  solids.along({ x, y }, { x: x + width, y: y + height }, 0, part => {
    if (!surfaceBlocks(part, 'light')) return
    const faces = facetsOf(part)
    groups.push(faces)
    count += faces.length
  })
  const data = new Float32Array(count * 9)
  let i = 0
  for (const group of groups) faces: for (const face of group) {
    for (let j = 0; j < masks.length; j++) if (masks[j](face)) continue faces
    const { a, b, c } = face
    data[i++] = a.x; data[i++] = a.y; data[i++] = a.elevationMm
    data[i++] = b.x; data[i++] = b.y; data[i++] = b.elevationMm
    data[i++] = c.x; data[i++] = c.y; data[i++] = c.elevationMm
  }
  return i === data.length ? data : data.subarray(0, i)
}

// Opposite shears share exactly the same rows. Cull triangles between
// pixel centres once per axis, reusing the same compact list of spans.
function collectRows(data: ArrayLike<number>, rows: Uint32Array, size: number, other: number,
  y0: number, sy: number, low: number) {
  let n = 0
  for (let i = 0; i < data.length; i += 9) {
    if (data[i + 2] <= low && data[i + 5] <= low && data[i + 8] <= low) continue
    const ay = (data[i + other] - y0) * sy, by = (data[i + 3 + other] - y0) * sy, cy = (data[i + 6 + other] - y0) * sy
    const yMin = Math.max(0, Math.ceil(Math.min(ay, by, cy))), yMax = Math.min(size - 1, Math.floor(Math.max(ay, by, cy)))
    if (yMin > yMax) continue
    rows[n++] = i
    rows[n++] = (yMin << 16) | yMax
  }
  return n
}

// Long, thin triangles (cliff profiles, roofs and bridge spans) can cover
// a tiny fraction of their bounding box. Walk the two edges of each row
// and interpolate the depth plane only across the covered interval.
function rasterSpans(depth: Float32Array, size: number, yMin: number, yMax: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number, az: number, dzdx: number, dzdy: number) {
  const x0 = ax, y0 = ay
  if (ay > by) { const x = ax, y = ay; ax = bx; ay = by; bx = x; by = y }
  if (by > cy) { const x = cx, y = cy; cx = bx; cy = by; bx = x; by = y }
  if (ay > by) { const x = ax, y = ay; ax = bx; ay = by; bx = x; by = y }
  const ab = (bx - ax) / (by - ay || 1), ac = (cx - ax) / (cy - ay), bc = (cx - bx) / (cy - by || 1)
  for (let y = yMin; y <= yMax; y++) {
    const a = ax + (y - ay) * ac
    const b = y < by || by === cy ? ax + (y - ay) * ab : bx + (y - by) * bc
    const left = Math.max(0, Math.ceil(Math.min(a, b) - 1e-7))
    const right = Math.min(size - 1, Math.floor(Math.max(a, b) + 1e-7))
    if (left > right) continue
    let z = az + (left - x0) * dzdx + (y - y0) * dzdy
    for (let p = (y * size + left) | 0; p <= ((y * size + right) | 0); p++, z += dzdx) {
      if (z > depth[p]) depth[p] = z
    }
  }
}

// Shear one horizontal axis by elevation. Every sky ray projects to one
// pixel, with elevation itself as depth. Pixel centres are integer stations.
function rasterTriangles(data: ArrayLike<number>, depth: Float32Array, size: number, axis: number, slope: number,
  x0: number, y0: number, sx: number, sy: number, rows: Uint32Array, n: number) {
  const other = 1 - axis
  for (let j = 0; j < n; j += 2) {
    const i = rows[j], yMin = rows[j + 1] >>> 16, yMax = rows[j + 1] & 65535
    const az = data[i + 2], bz = data[i + 5], cz = data[i + 8]
    const ax = (data[i + axis] - slope * az - x0) * sx
    const bx = (data[i + 3 + axis] - slope * bz - x0) * sx
    const cx = (data[i + 6 + axis] - slope * cz - x0) * sx
    const xMin = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), xMax = Math.min(size - 1, Math.floor(Math.max(ax, bx, cx)))
    if (xMin > xMax) continue
    const ay = (data[i + other] - y0) * sy, by = (data[i + 3 + other] - y0) * sy, cy = (data[i + 6 + other] - y0) * sy
    const ux = bx - ax, uy = by - ay, vx = cx - ax, vy = cy - ay
    const det = ux * vy - uy * vx
    if (Math.abs(det) < 1e-10) continue
    if (xMax - xMin >= 4) {
      const dzdx = ((bz - az) * vy - (cz - az) * uy) / det
      const dzdy = ((cz - az) * ux - (bz - az) * vx) / det
      rasterSpans(depth, size, yMin, yMax, ax, ay, bx, by, cx, cy, az, dzdx, dzdy)
      continue
    }
    const inv = 1 / det
    const du = vy * inv, dv = -uy * inv
    for (let y = yMin; y <= yMax; y++) {
      const start = y * size
      let u = (xMin - ax) * du - (y - ay) * vx * inv
      let v = (xMin - ax) * dv + (y - ay) * ux * inv
      for (let x = xMin | 0; x <= (xMax | 0); x++, u += du, v += dv) {
        if (u < -1e-7 || v < -1e-7 || u + v > 1.0000001) continue
        const z = az + u * (bz - az) + v * (cz - az)
        if (z > depth[start + x]) depth[start + x] = z
      }
    }
  }
}

type Proxies = NonNullable<SkyVisibilityInput['proxies']>
const proxyOwner = 1 << 5

// A cardinal shear turns a box into a flat top and one linear ramp.
// Test the few owner rays before adding boxes to the shared raster. This
// keeps even a second, overlapping blocker without a second depth layer.
function rasterProxies(proxies: Proxies, owners: number[], positions: ArrayLike<number>, visibility: Uint8Array, bit: number,
  depth: Float32Array, size: number, axis: number, slope: number, x0: number, y0: number, sx: number, sy: number, bias: number) {
  const other = 1 - axis
  for (const receiver of owners) {
    visibility[receiver] |= proxyOwner
    const i = receiver * 3, z = positions[i + 2], x = positions[i + axis] - slope * z, y = positions[i + other]
    if (depth[Math.round((y - y0) * sy) * size + Math.round((x - x0) * sx)] <= z + bias) visibility[receiver] |= bit
  }
  for (const { box: b, receiver } of proxies) {
    const z = b.maxElevationMm, low = b.minElevationMm
    const left = axis ? b.minY : b.minX, right = axis ? b.maxY : b.maxX
    const min = axis ? b.minX : b.minY, max = axis ? b.maxX : b.maxY
    // Only owners in the box's unsheared span can hit it. This avoids an
    // all-pairs ray test even on densely populated suspended shells.
    let lo = 0, hi = owners.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (positions[owners[mid] * 3 + other] < min) lo = mid + 1
      else hi = mid
    }
    for (let j = lo; j < owners.length; j++) {
      const owner = owners[j], i = owner * 3
      if (positions[i + other] > max) break
      const height = positions[i + 2]
      if (owner === receiver || z <= height + bias) continue
      const x = positions[i + axis] - slope * height
      const a = x + slope * Math.max(low, height + bias), c = x + slope * z
      if (Math.max(a, c) >= left && Math.min(a, c) <= right) visibility[owner] &= ~bit
    }
    const xMin = Math.max(0, Math.ceil((left - slope * (slope > 0 ? z : low) - x0) * sx))
    const xMax = Math.min(size - 1, Math.floor((right - slope * (slope > 0 ? low : z) - x0) * sx))
    const yMin = Math.max(0, Math.ceil((min - y0) * sy)), yMax = Math.min(size - 1, Math.floor((max - y0) * sy))
    if (xMin > xMax || yMin > yMax) continue
    for (let x = xMin | 0; x <= (xMax | 0); x++) {
      const top = slope ? Math.min(z, ((slope > 0 ? right : left) - x0 - x / sx) / slope) : z
      for (let p = (yMin * size + x) | 0; p <= ((yMax * size + x) | 0); p += size) if (depth[p] < top) depth[p] = top
    }
  }
}

const directions = [[0, 0], [0, 1.2], [0, -1.2], [1, 1.2], [1, -1.2]] as const
const hemisphere = (cosine: number) => Math.min(1, Math.max(0, .5 + .5 * cosine))

// The three X shears share receiver rows, as do the two Y shears. Cache
// offsets in pixels, keeping the original rounding for the sheared axis.
function sampleReceivers(p: ArrayLike<number>, visibility: Uint8Array, depth: Float32Array, rowBases: Uint32Array,
  axis: number, slope: number, x0: number, sx: number, bias: number, bit: number) {
  for (let j = 0, i = 0; j < visibility.length; j++, i += 3) {
    if (visibility[j] & proxyOwner) continue
    const z = p[i + 2]
    const x = ((p[i + axis] - slope * z - x0) * sx + .5) | 0
    if (depth[rowBases[j] + x] <= z + bias) visibility[j] |= bit
  }
}

// A receiver without a normal faces up. Its five hemisphere weights are
// exactly one, so all 32 combinations can be quantized once.
const upward = Uint8Array.from({ length: 32 }, (_, mask) => Math.round((4 * (mask & 1) +
  3 * ((mask >> 1 & 1) + (mask >> 2 & 1) + (mask >> 3 & 1) + (mask >> 4 & 1))) * (255 / 16)))

function quantize(visibility: Uint8Array, normals?: ArrayLike<number>) {
  if (!normals) {
    for (let j = 0; j < visibility.length; j++) visibility[j] = upward[visibility[j] & 31]
    return
  }
  for (let j = 0, i = 0; j < visibility.length; j++, i += 3) {
    const mask = visibility[j]
    const x = normals[i] * 1.2, y = normals[i + 1] * 1.2
    const z = x || y || normals[i + 2] ? normals[i + 2] : 1
    const light = (mask & 1 ? 4 * hemisphere(z) : 0) + 3 * (
      (mask & 2 ? hemisphere(z + x) : 0) + (mask & 4 ? hemisphere(z - x) : 0) +
      (mask & 8 ? hemisphere(z + y) : 0) + (mask & 16 ? hemisphere(z - y) : 0))
    visibility[j] = Math.round(light * (255 / 16))
  }
}

/** Pure numeric bake. The optional monotonic clock belongs to the caller.
 * Accumulate five visibility bits in the output itself, then quantize once. */
export function bakeSkyVisibility(input: SkyVisibilityInput, options: SkyVisibilityOptionsV3, now?: () => number) {
  const { trianglesMm, positionsMm: p, normals, proxies } = input
  const resolution = options.resolution ?? (options.quality === 'high' ? 320 : 192)
  if (options.receiverBiasMm !== undefined && (!Number.isFinite(options.receiverBiasMm) || options.receiverBiasMm < 0)) {
    throw new RangeError('Invalid sky visibility bias')
  }
  if (!Number.isInteger(resolution) || resolution < 2 || resolution > 4096 || trianglesMm.length % 9 ||
    p.length % 3 || normals && normals.length !== p.length) throw new RangeError('Invalid sky visibility raster or vertex layout')
  const start = now?.() ?? 0
  const receiverCount = p.length / 3
  const visibility = new Uint8Array(receiverCount)
  const stats: SkyVisibilityStatsV3 = { resolution, triangleCount: trianglesMm.length / 9, receiverCount, bakeMs: 0 }
  if (!receiverCount) return { visibility, stats }
  const depth = new Float32Array(resolution * resolution)
  const rows = new Uint32Array(stats.triangleCount * 2)
  const rowBases = new Uint32Array(receiverCount)
  const owners: number[] = []
  for (const { receiver } of proxies ?? []) if (receiver !== undefined) owners.push(receiver)
  let rowCount = 0
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity, low = Infinity, high = -Infinity
  for (let i = 0; i < p.length; i += 3) {
    left = Math.min(left, p[i]); right = Math.max(right, p[i])
    bottom = Math.min(bottom, p[i + 1]); top = Math.max(top, p[i + 1])
    low = Math.min(low, p[i + 2]); high = Math.max(high, p[i + 2])
  }
  for (let k = 0; k < directions.length; k++) {
    const [axis, slope] = directions[k], other = 1 - axis, bit = 1 << k
    const x0 = (axis ? bottom : left) - slope * (slope > 0 ? high : low), y0 = axis ? left : bottom
    const span = (axis ? top : right) - slope * (slope > 0 ? low : high) - x0
    const sx = (resolution - 1) / Math.max(1, span), sy = (resolution - 1) / Math.max(1, (axis ? right : top) - y0)
    const bias = options.receiverBiasMm ?? Math.max(12, .55 / Math.min(sx, sy))
    depth.fill(-Infinity)
    if (!k || directions[k - 1][0] !== axis) {
      rowCount = collectRows(trianglesMm, rows, resolution, other, y0, sy, low + (options.receiverBiasMm ?? 12))
      for (let j = 0, i = other; j < receiverCount; j++, i += 3) {
        rowBases[j] = (((p[i] - y0) * sy + .5) | 0) * resolution
      }
      owners.sort((a, b) => p[a * 3 + other] - p[b * 3 + other])
    }
    rasterTriangles(trianglesMm, depth, resolution, axis, slope, x0, y0, sx, sy, rows, rowCount)
    if (proxies?.length) rasterProxies(proxies, owners, p, visibility, bit, depth, resolution, axis, slope, x0, y0, sx, sy, bias)
    sampleReceivers(p, visibility, depth, rowBases, axis, slope, x0, sx, bias, bit)
  }
  quantize(visibility, normals)
  return { visibility, stats: { ...stats, bakeMs: now ? now() - start : 0 } }
}
