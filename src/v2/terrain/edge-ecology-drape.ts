import type { WorldPointMm } from '@sceneweave/core'
import type {
  EdgeCascadeBranchV3, EdgeCascadeStationV3, EdgeCushionSectionV3, EdgeEcologyInputV3, RockSurfaceMeshV3,
} from './edge-ecology-types.js'
import { advance, mix, padBounds, segmentBounds, smoothstep01 } from './fluid-geometry.js'
import type { GeologyFacetV2, GeologyV2 } from './geology.js'
import { ROCK_TILE_SIZE_MM, rockNoise } from './rock-mass-shared.js'
import type { RockMassBoxProxyMm as Box, RockMassInstanceV3 } from './rock-mass-types.js'
import { rockPhysicalSizeMm } from './rock-shape-contract.js'

type Frame = Pick<EdgeCushionSectionV3, 'pointMm' | 'outward' | 'tangent'>
type Local = { s: number; d: number; r: number }
type Face = Local[]
type Axis = keyof Local
const stepS = 200, stepD = 160, clearance = 18
const maxReach = 4000

// Only used without selected-LOD buffers. Use the rotated physical span,
// never a world-axis collision proxy as the attachment surface.
function fallback(rock: RockMassInstanceV3): RockSurfaceMeshV3 {
  const { id, hostId, hostKind, positionMm: p, scaleM, rotationRad: [pitch, yaw, roll] } = rock
  const [w, d, h] = rockPhysicalSizeMm(rock.archetype, [scaleM[0] * 1000, scaleM[1] * 1000, scaleM[2] * 1000])
  const positionsMm = new Float32Array(24)
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? w / 2 : -w / 2, y = i & 2 ? h / 2 : -h / 2, z = i & 4 ? d / 2 : -d / 2
    const across = x * Math.cos(roll) - y * Math.sin(roll), up = x * Math.sin(roll) + y * Math.cos(roll)
    const out = z * Math.cos(pitch) + up * Math.sin(pitch)
    positionsMm.set([p.x + across * Math.cos(yaw) + out * Math.sin(yaw), p.y - across * Math.sin(yaw) + out * Math.cos(yaw),
      p.elevationMm + up * Math.cos(pitch) - z * Math.sin(pitch)], 3 * i)
  }
  const indices = new Uint16Array([0,1,2, 1,3,2, 4,5,6, 5,7,6, 0,2,4, 2,6,4, 1,3,5, 3,7,5, 0,1,4, 1,5,4, 2,3,6, 3,7,6])
  return { id, hostId, hostKind, positionsMm, indices, boundsMm: rock.proxyMm }
}

function tiles(b: Box, visit: (key: string) => void) {
  const tile = (x: number) => Math.floor(x / ROCK_TILE_SIZE_MM)
  for (let y = tile(b.minY); y <= tile(b.maxY); y++) for (let x = tile(b.minX); x <= tile(b.maxX); x++) visit(x + ':' + y)
}

function overlap(a: Box, b: Box) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY &&
    a.minElevationMm <= b.maxElevationMm && a.maxElevationMm >= b.minElevationMm
}

function plane(face: Face, axis: Axis, edge: number, sign: number) {
  const result: Face = []
  let a = face.at(-1)!
  for (const b of face) {
    const da = sign * (a[axis] - edge), db = sign * (b[axis] - edge)
    if (da * db < 0) {
      const t = da / (da - db)
      result.push({ s: mix(a.s, b.s, t), d: mix(a.d, b.d, t), r: mix(a.r, b.r, t) })
    }
    if (db >= 0) result.push(b)
    a = b
  }
  return result
}

function strip(face: Face, axis: Axis, lower: number, upper: number) {
  let min = Infinity, max = -Infinity
  for (const p of face) {
    min = Math.min(min, p[axis])
    max = Math.max(max, p[axis])
  }
  if (max < lower || min > upper) return []
  const clipped = min < lower ? plane(face, axis, lower, 1) : face
  return max > upper ? plane(clipped, axis, upper, -1) : clipped
}

function local(frame: Frame, x: number, y: number, z: number): Local {
  const { pointMm: a, tangent: t, outward: n } = frame
  return { s: (x - a.x) * t.x + (y - a.y) * t.y, r: (x - a.x) * n.x + (y - a.y) * n.y, d: a.elevationMm - z }
}

function localPoint(frame: Frame, p: WorldPointMm) {
  return local(frame, p.x, p.y, p.elevationMm)
}

/** The same numeric surfaces are available to independent sweep tests. */
export function edgeRockMeshes(input: EdgeEcologyInputV3) {
  return input.surfaces?.meshes ?? input.rockPlan?.instances.map(fallback) ?? []
}

function surfaceQuery(input: EdgeEcologyInputV3, geology: GeologyV2) {
  const meshes = edgeRockMeshes(input)
  // Host batches can span dozens of tiles. Bound short runs of triangles
  // once so a narrow section needn't reproject a whole mountain.
  type Chunk = { mesh: RockSurfaceMeshV3; start: number; end: number; box: Box }
  const index = new Map<string, Chunk[]>()
  for (const mesh of meshes) {
    const { positionsMm: pos, indices } = mesh
    for (let start = 0; start < indices.length; start += 96) {
      const end = Math.min(start + 96, indices.length)
      let minX = Infinity, minY = Infinity, minElevationMm = Infinity
      let maxX = -Infinity, maxY = -Infinity, maxElevationMm = -Infinity
      for (let i = start; i < end; i++) {
        const v = 3 * indices[i]
        minX = Math.min(minX, pos[v])
        maxX = Math.max(maxX, pos[v])
        minY = Math.min(minY, pos[v + 1])
        maxY = Math.max(maxY, pos[v + 1])
        minElevationMm = Math.min(minElevationMm, pos[v + 2])
        maxElevationMm = Math.max(maxElevationMm, pos[v + 2])
      }
      const chunk = { mesh, start, end, box: { minX, minY, minElevationMm, maxX, maxY, maxElevationMm } }
      tiles(chunk.box, key => {
        const bucket = index.get(key)
        if (bucket) bucket.push(chunk)
        else index.set(key, [chunk])
      })
    }
  }
  // All neighbours obstruct a branch. Only the owning host and mounted
  // upper rocks can provide a ledge for a new cushion.
  return (frame: Frame, halfSpan: number, drop: number,
    { supportHost, neighbourOf, rockOnly, reach = maxReach }: {
      supportHost?: string; neighbourOf?: string; rockOnly?: boolean; reach?: number
    } = {}) => {
    const { pointMm: p, outward: n, tangent: t } = frame
    const near = neighbourOf ? 0 : -2200
    const center = advance(p, n, (near + reach) / 2)
    const x = Math.abs(t.x) * halfSpan + Math.abs(n.x) * (reach - near) / 2 + 1
    const y = Math.abs(t.y) * halfSpan + Math.abs(n.y) * (reach - near) / 2 + 1
    const box = { minX: center.x - x, maxX: center.x + x, minY: center.y - y, maxY: center.y + y,
      minElevationMm: p.elevationMm - drop, maxElevationMm: p.elevationMm + 600 }
    const faces: Face[] = []
    function add(a: Local, b: Local, c: Local) {
      if (Math.min(a.s, b.s, c.s) > halfSpan || Math.max(a.s, b.s, c.s) < -halfSpan ||
        Math.min(a.d, b.d, c.d) > drop || Math.max(a.d, b.d, c.d) < -600 ||
        Math.min(a.r, b.r, c.r) > reach || Math.max(a.r, b.r, c.r) < near) return
      const face = strip(strip(strip([a, b, c], 's', -halfSpan, halfSpan), 'd', -600, drop), 'r', near, reach)
      if (face.length) faces.push(face)
    }
    const visited = new Set<Chunk>()
    tiles(box, key => {
      for (const chunk of index.get(key) ?? []) {
        if (!overlap(chunk.box, box) || visited.has(chunk)) continue
        visited.add(chunk)
        const { start, end, mesh } = chunk
        if (neighbourOf && (mesh.hostId === neighbourOf || mesh.hostId === input.view.floor.id + '|' + neighbourOf ||
          mesh.hostKind !== 'floating-island' && mesh.hostKind !== 'host-shell')) continue
        if (supportHost && (mesh.hostKind === 'talus' || mesh.hostKind === 'heightfield' ||
          mesh.hostId !== supportHost && mesh.hostId !== input.view.floor.id + '|' + supportHost)) continue
        const { positionsMm: pos, indices } = mesh
        for (let i = start; i < end; i += 3) {
          const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2]
          if (Math.max(pos[a + 2], pos[b + 2], pos[c + 2]) < box.minElevationMm ||
            Math.min(pos[a + 2], pos[b + 2], pos[c + 2]) > box.maxElevationMm) continue
          const sa = (pos[a] - p.x) * t.x + (pos[a + 1] - p.y) * t.y
          const sb = (pos[b] - p.x) * t.x + (pos[b + 1] - p.y) * t.y
          const sc = (pos[c] - p.x) * t.x + (pos[c + 1] - p.y) * t.y
          if (Math.min(sa, sb, sc) > halfSpan || Math.max(sa, sb, sc) < -halfSpan) continue
          add(local(frame, pos[a], pos[a + 1], pos[a + 2]), local(frame, pos[b], pos[b + 1], pos[b + 2]),
            local(frame, pos[c], pos[c + 1], pos[c + 2]))
        }
      }
    })
    const bounds = { x: box.minX, y: box.minY, width: 2 * x, height: 2 * y }
    for (const { a, b, c, entityId, cliffId, kind } of geology.facetsIn(input.view.floor.id, bounds, box.minElevationMm - 1)) {
      if (neighbourOf && (kind !== 'floating-rock' || !entityId || entityId === neighbourOf)) continue
      if (rockOnly && kind !== 'floating-rock' && kind !== 'rock' && !cliffId) continue
      if (supportHost && (cliffId ?? entityId) && (cliffId ?? entityId) !== supportHost) continue
      add(localPoint(frame, a), localPoint(frame, b), localPoint(frame, c))
    }
    return faces
  }
}

// Each occupied cell retains its clipped polygons. Partial edge cells and
// the refined shoulder bands must be clipped again, not rounded out to the
// next cell. r is affine, so its extremum is always a polygon vertex.
function grid(faces: Face[]) {
  type Cell = { peak: number; faces: { peak: number; clipped: Face }[] }
  const rows = new Map<number, Map<number, Cell>>()
  for (const f of faces) {
    const ss = f.map(p => Math.floor(p.s / stepS))
    for (let x = Math.min(...ss); x <= Math.max(...ss); x++) {
      const slice = strip(f, 's', x * stepS, (x + 1) * stepS)
      const ds = slice.map(p => Math.floor(p.d / stepD))
      for (let y = Math.min(...ds); y <= Math.max(...ds); y++) {
        const clipped = strip(slice, 'd', y * stepD, (y + 1) * stepD)
        let peak = -Infinity
        for (const p of clipped) peak = Math.max(peak, p.r)
        let row = rows.get(y)
        if (!row) rows.set(y, row = new Map())
        let bin = row.get(x)
        if (!bin) row.set(x, bin = { peak, faces: [] })
        bin.peak = Math.max(bin.peak, peak)
        bin.faces.push({ peak, clipped })
      }
    }
  }
  return (left: number, right: number, top: number, bottom: number) => {
    let peak = -Infinity
    for (let y = Math.floor(top / stepD); y <= Math.floor(bottom / stepD); y++) {
      const row = rows.get(y)
      if (!row) continue
      const cutY = top > y * stepD || bottom < (y + 1) * stepD
      for (let x = Math.floor(left / stepS); x <= Math.floor(right / stepS); x++) {
        const bin = row.get(x)
        if (!bin || bin.peak <= peak) continue
        const cutX = left > x * stepS || right < (x + 1) * stepS
        if (!cutX && !cutY) {
          peak = bin.peak
          continue
        }
        for (const part of bin.faces) {
          if (part.peak <= peak) continue
          const f = cutX ? strip(part.clipped, 's', left, right) : part.clipped
          for (const p of cutY ? strip(f, 'd', top, bottom) : f) peak = Math.max(peak, p.r)
        }
      }
    }
    return peak
  }
}

interface Shape {
  d: number
  s: number
  u: number
  halfWidthMm: number
  depthMm: number
  safeSwayMm: number
  stemRadiusMm: number
}

const width = (q: Shape) => q.halfWidthMm + q.safeSwayMm
const inward = (q: Shape) => q.depthMm / 2 + q.safeSwayMm

function band(a: Shape, b: Shape, peak: ReturnType<typeof grid>) {
  const pad = Math.max(a.stemRadiusMm, b.stemRadiusMm) + 1
  return peak(Math.min(a.s - width(a), b.s - width(b)) - 2, Math.max(a.s + width(a), b.s + width(b)) + 2,
    a.d - pad, b.d + pad)
}

// Variable-slope least Lipschitz majorant. A fast turn around the brow
// gives way to a small inward drift in the tail, even over a deep recess.
function solve(samples: Shape[], peak: ReturnType<typeof grid>, shoulder: number, roll: number) {
  const bounds = samples.map(p => Math.max(-1800 + inward(p),
    shoulder - .65 * Math.max(0, p.d - roll)))
  const change = [0]
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i]
    const bound = band(a, b, peak) + Math.max(inward(a), inward(b)) + clearance
    bounds[i] = Math.max(bounds[i], bound)
    bounds[i - 1] = Math.max(bounds[i - 1], bound)
    const k = mix(2.65, .21, smoothstep01((b.u - .22) / .21)) * (1 - .82 * smoothstep01((b.u - .45) / .55))
    change.push(k * (b.d - a.d))
  }
  bounds[0] = Math.max(bounds[0], inward(samples[0]) + 100)
  const majorize = (r: number[]) => {
    for (let i = 1; i < r.length; i++) r[i] = Math.max(r[i], r[i - 1] - change[i])
    for (let i = r.length - 1; i > 0; i--) r[i - 1] = Math.max(r[i - 1], r[i] - change[i])
    return r
  }
  const r = majorize([...bounds])
  return majorize(r.map((v, i) => Math.max(bounds[i], ((r[i - 1] ?? v) + 2 * v + (r[i + 1] ?? v)) / 4)))
}

function station(frame: Frame, q: Shape, radius: number): EdgeCascadeStationV3 {
  const { pointMm, tangent, outward } = frame
  const { s, d, ...form } = q
  const p = advance(advance(pointMm, tangent, s), outward, radius)
  return { ...form, tangent, outward, positionMm: { x: Math.round(p.x), y: Math.round(p.y), elevationMm: pointMm.elevationMm - d } }
}

interface BranchInput {
  id: string
  primary: boolean
  lengthMm: number
  halfWidthMm: number
  depthMm: number
  seed: number
  spread: number
  /** Position along the cushion, excluding its two tapering end caps. */
  sectionFraction?: number
}

function crownSupport(section: EdgeCushionSectionV3, fraction: number) {
  // At an interior station the lush roll keeps at least 82% of its
  // tapered spill, then curls back to 83% at the hem. Use that minimum
  // across both detail levels, independent of individual scallops.
  const roll = .19 + .81 * Math.sin(Math.PI * fraction) ** .48
  return {
    lip: section.rockOutMm + roll * section.spillMm * .82 * .83,
    lift: Math.floor(roll * section.crownLiftMm * .4),
    drop: section.drapeMm ?? section.thicknessMm,
  }
}

// The two axes of each botanical cross-section interpolate linearly.
// In every swept strip, compare the clipped maximum against the smaller
// of the two *rounded* inner radii. This also certifies the chord when
// removing redundant stations for the renderer.
function path(frame: Frame, faces: Face[], input: BranchInput, scale: number, peak: ReturnType<typeof grid>,
  crown: ReturnType<typeof crownSupport>) {
  const { seed, lengthMm: length, spread } = input
  const phase = rockNoise(seed, 21) * 2 * Math.PI
  const base = Math.round((input.primary ? 18 : 12) + (input.primary ? 8 : 6) * rockNoise(seed, 22))
  const lift = Math.min(base + clearance + 3, crown.lift)
  if (lift < base + clearance) return
  const terminal = Math.round(.91 * length)
  const tip = Math.round(61 + 15 * rockNoise(seed, 23))
  function shape(d: number): Shape {
    const t = Math.max(0, d / length)
    const u = .065 + .935 * (d + lift) / (length + lift)
    const open = d < 0 ? 0 : .13 + .87 * smoothstep01(d / 940)
    const taper = 1 - .62 * smoothstep01((t - .28) / .63)
    const body = open * (.86 + .14 * Math.sin(t * 11 + phase)) * taper
    const stemRadiusMm = Math.round(mix(base, 5, t))
    const s = spread * smoothstep01(t) + (Math.sin(t * 6 + phase) - Math.sin(phase)) * (25 + 85 * t)
    const finish = smoothstep01((d - terminal) / (length - terminal))
    // Keep room for diverging sprays in both axes through 91% of the
    // drop. A narrow crown retry must still solve this terminal volume.
    const foliage = Math.max(open * (input.primary ? 180 : 155),
      Math.min(input.halfWidthMm * body * scale, mix(input.halfWidthMm, 220, smoothstep01((t - .73) / .18))))
    const halfWidthMm = Math.max(stemRadiusMm, Math.round(mix(foliage, tip, finish)))
    const depth = Math.max(input.depthMm * scale * body, 210 * smoothstep01((t - .42) / .36))
    const depthMm = Math.max(2 * stemRadiusMm, Math.round(depth * (1 - .64 * finish)))
    const safeSwayMm = d <= 0 ? 0 : Math.round((35 + 95 * t ** 2) * scale * smoothstep01(t * 7))
    return { d, s, u, halfWidthMm, depthMm, safeSwayMm, stemRadiusMm }
  }

  const collar = Math.max(stepD, Math.min(terminal, crown.drop))
  const samples = [shape(-lift), shape(0)]
  let last = 0
  for (let d = 0; d < length;) {
    const a = samples.at(-1)!, b = shape(Math.min(length, d + stepD,
      d < collar ? collar : Infinity, d < terminal ? terminal : Infinity))
    const high = band(a, b, peak)
    if (b.d - d > 80 && Math.abs(high - last) > 120) samples.push(shape(Math.round((d + b.d) / 2)))
    samples.push(b)
    d = b.d
    last = high
  }
  const r = solve(samples, peak, crown.lip - 52, crown.drop)
  // No long unsupported bridges to a detached wall across an air gap.
  if (r[0] > 2600 || r.some((value, i) => value + inward(samples[i]) > maxReach - 5)) return
  const knots = samples.map((q, i) => {
    const value = station(frame, q, r[i])
    const { s, d, r: out } = localPoint(frame, value.positionMm)
    return { ...q, s, d, out, value }
  })
  // Clearance is a lower bound, attachment an independent upper bound.
  // Reject a high horizontal crossing or a projecting first bend rather
  // than moving any solved knot back through the swept stone envelope.
  if (knots[0].out + base > crown.lip || knots.some(q => q.d <= collar && q.out + inward(q) > crown.lip + 180)) return
  for (const f of faces) {
    for (const p of strip(strip(f, 's', -base - 2, base + 2), 'r', -base - 2, knots[0].out + base + 2)) {
      if (lift + p.d < base + 15) return
    }
  }
  function clear(i: number, j: number) {
    const a = knots[i], b = knots[j]
    const inner = Math.min(a.out - inward(a), b.out - inward(b))
    return inner >= band(a, b, peak) + 15
  }
  const root = { ...samples[0], d: -10, u: 0, halfWidthMm: base, depthMm: 2 * base }
  // The short embedded root and its radial transition are hidden. The
  // first exposed chord starts at the supported bend and always descends.
  const stations = [station(frame, root, 0), station(frame, { ...root, d: -lift, u: .028 }, 0), knots[0].value]
  for (let i = 0; i < knots.length - 1;) {
    let next = i
    for (let j = i + 1; j < knots.length && knots[j].d - knots[i].d <= 720; j++) {
      if ((knots[i].d < collar && knots[j].d > collar) || (knots[i].d < terminal && knots[j].d > terminal)) break
      if (j > i + 1 && (i === 0 || Math.abs(knots[j].out - knots[i].out) > 260)) break
      if (clear(i, j)) next = j
    }
    if (next === i) return
    stations.push(knots[next].value)
    i = next
  }
  return { stations, exposedStartU: knots[0].u }
}

// Check the *whole* chord, not only the supporting knots. In this frame s
// is chord progress, d the perpendicular distance and r the excess ground
// height above the chord. A cut or a steep trough leaves an uncovered span.
function supported(a: WorldPointMm, b: WorldPointMm, facets: readonly GeologyFacetV2[]) {
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
  if (length < 1) return false
  const project = (p: WorldPointMm) => {
    const x = p.x - a.x, y = p.y - a.y
    const s = (x * dx + y * dy) / (length * length)
    return { s, d: (x * dy - y * dx) / length, r: p.elevationMm - mix(a.elevationMm, b.elevationMm, s) }
  }
  const spans = []
  for (const f of facets) {
    if (f.kind !== 'ground') continue
    const line = strip([project(f.a), project(f.b), project(f.c)], 'd', -.001, .001)
    if (!line.length) continue
    const contact = strip(line, 'r', -19.9, 240)
    if (!contact.length) continue
    const t = contact.map(p => p.s)
    spans.push({ from: Math.min(...t), to: Math.max(...t) })
  }
  let end = 0
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    if (span.from > end + 1e-6) break
    end = Math.max(end, span.to)
  }
  return end >= 1 - 1e-6
}

export function edgeSurfaces(input: EdgeEcologyInputV3, geology: GeologyV2) {
  const query = surfaceQuery(input, geology)
  // Only local, upper support can extend a turf lip. A lower keel or
  // the outer corner of an unrelated boulder cannot support the seam.
  function brow(frame: Frame, thickness: number, hostId?: string) {
    const intervals = query(frame, 95, thickness, { supportHost: hostId }).map(f => {
      const r = f.map(p => p.r)
      return { start: Math.min(...r), end: Math.max(...r) }
    }).sort((a, b) => a.start - b.start)
    let extent = 0
    for (const interval of intervals) {
      if (interval.start > extent + 95) break
      extent = Math.max(extent, interval.end)
    }
    return Math.round(extent)
  }
  return {
    brow,
    supported(sections: readonly EdgeCushionSectionV3[]) {
      const inner = (s: EdgeCushionSectionV3) => ({ ...advance(s.pointMm, s.outward, -240), elevationMm: s.pointMm.elevationMm })
      for (let i = 1; i < sections.length; i++) {
        const a = sections[i - 1], b = sections[i]
        const region = padBounds(segmentBounds(a.pointMm, b.pointMm), 241)
        const faces = geology.facetsIn(input.view.floor.id, region, Math.min(a.pointMm.elevationMm, b.pointMm.elevationMm) - 21)
        if (!supported(a.pointMm, b.pointMm, faces) || !supported(inner(a), inner(b), faces)) return false
      }
      return true
    },
    // Look across the gap, beyond the collision grid. A foreign brow in
    // the first two metres can hide an entire head yet expose its tail.
    facesNeighbour(frame: Frame, hostId: string, halfWidth: number, approach: boolean) {
      const reach = approach ? 7800 : 5400
      const span = halfWidth + (approach ? 1900 : 900)
      return query(frame, span, 2200, { neighbourOf: hostId, reach }).length > 0
    },
    // Project onto the outwardmost clipped upper face, below the grass.
    // This query may see lower projections that must never support a brow.
    upperRock(frame: Frame, hostId?: string) {
      const drop = hostId ? 960 : 1550
      const faces = query(frame, hostId ? 55 : 180, drop, { supportHost: hostId, rockOnly: true })
      let best: Local | undefined
      for (const face of faces) for (const p of strip(face, 'd', 100, drop)) {
        if (hostId && p.r < 0) continue
        if (!best || p.r > best.r || p.r === best.r && Math.abs(p.s) < Math.abs(best.s)) best = p
      }
      if (best) return advance(advance(frame.pointMm, frame.outward, best.r), frame.tangent, best.s)
    },
    drape(frame: Frame | EdgeCushionSectionV3, branch: BranchInput): EdgeCascadeBranchV3 | undefined {
      const { id, primary, lengthMm, seed } = branch
      const span = branch.halfWidthMm + Math.abs(branch.spread) + 380
      const faces = query(frame, span, lengthMm + 80)
      const peak = grid(faces)
      // Bare numeric frames have no authored turf dimensions. The planner
      // always supplies the full section, including its position on the rim.
      const crown = 'rockOutMm' in frame ? crownSupport(frame, branch.sectionFraction ?? .5)
        : { lip: brow(frame, 300) + 480, lift: 65, drop: 180 }
      for (const scale of [1, .72, .52, .4]) {
        const solution = path(frame, faces, branch, scale, peak, crown)
        if (solution) return { id, primary, seed, lengthMm, leafVariant: (seed & 3) as 0 | 1 | 2 | 3, ...solution }
      }
    },
  }
}
