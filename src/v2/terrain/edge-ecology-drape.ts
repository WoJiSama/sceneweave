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
const stepS = 200, stepD = 160, clearance = 18
const aboveBrow = 600
// Include the clipped top row and one spare row for roundoff at its edge.
const rowOffset = Math.ceil(aboveBrow / stepD) + 1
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

// Each query owns its scratch. Only retained faces are copied, into slots
// reused by the next section. Keep JS doubles through every clipping plane.
const S = 0, D = 1, R = 2
class Face {
  readonly points: number[] = []
  constructor(readonly cell = false) {}
  end = 0
  peak = -Infinity
  left = Infinity
  right = -Infinity
  top = Infinity
  bottom = -Infinity

  append(s: number, d: number, r: number) {
    this.points[this.end++] = s
    this.points[this.end++] = d
    this.points[this.end++] = r
  }
}

class FacePool {
  readonly faces: Face[] = []
  count = 0
  constructor(private readonly cells = false) {}

  save(source: Face) {
    const face = this.faces[this.count++] ??= new Face(this.cells)
    face.end = source.end
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, peak = -Infinity
    for (let i = 0; i < source.end; i += 3) {
      const s = source.points[i], d = source.points[i + 1], r = source.points[i + 2]
      face.points[i] = s
      face.points[i + 1] = d
      face.points[i + 2] = r
      left = Math.min(left, s)
      right = Math.max(right, s)
      top = Math.min(top, d)
      bottom = Math.max(bottom, d)
      peak = Math.max(peak, r)
    }
    face.left = left
    face.right = right
    face.top = top
    face.bottom = bottom
    face.peak = peak
    return face
  }
}

class Clipper {
  private readonly first = new Face()
  private readonly second = new Face()
  private readonly empty = new Face()

  private plane(face: Face, axis: number, edge: number, sign: number) {
    const out = face === this.first ? this.second : this.first
    const p = face.points, q = out.points
    let end = 0
    let a = face.end - 3
    let da = sign * (p[a + axis] - edge)
    for (let b = 0; b < face.end; b += 3) {
      const db = sign * (p[b + axis] - edge)
      if (da * db < 0) {
        const t = da / (da - db)
        q[end++] = mix(p[a], p[b], t)
        q[end++] = mix(p[a + 1], p[b + 1], t)
        q[end++] = mix(p[a + 2], p[b + 2], t)
      }
      if (db >= 0) {
        q[end++] = p[b]
        q[end++] = p[b + 1]
        q[end++] = p[b + 2]
      }
      a = b
      da = db
    }
    out.end = end
    return out
  }

  strip(face: Face, axis: number, lower: number, upper: number) {
    let min = Infinity, max = -Infinity
    for (let i = axis; i < face.end; i += 3) {
      min = Math.min(min, face.points[i])
      max = Math.max(max, face.points[i])
    }
    return this.clipRange(face, axis, lower, upper, min, max)
  }

  clipRange(face: Face, axis: number, lower: number, upper: number, min: number, max: number) {
    if (max < lower || min > upper) return this.empty
    const clipped = min < lower ? this.plane(face, axis, lower, 1) : face
    return max > upper ? this.plane(clipped, axis, upper, -1) : clipped
  }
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
  type Chunk = { mesh: RockSurfaceMeshV3; start: number; end: number; box: Box; bounds: Float32Array; stamp: number }
  type Body = { mesh: RockSurfaceMeshV3; index?: Map<string, Chunk[]> }
  const bodies: Body[] = meshes.map(mesh => ({ mesh }))
  const nearby: Map<string, Chunk[]>[] = []
  function indexMesh(mesh: RockSurfaceMeshV3) {
    const index = new Map<string, Chunk[]>()
    const { positionsMm: pos, indices } = mesh
    // Mesh coordinates are Float32. Min/max select original coordinates,
    // so the six stored endpoints never round a triangle inward.
    const bounds = new Float32Array(2 * indices.length)
    for (let start = 0; start < indices.length; start += 96) {
      const end = Math.min(start + 96, indices.length)
      let minX = Infinity, minY = Infinity, minElevationMm = Infinity
      let maxX = -Infinity, maxY = -Infinity, maxElevationMm = -Infinity
      for (let i = start; i < end; i += 3) {
        const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2], j = i * 2
        minX = Math.min(minX, bounds[j] = Math.min(pos[a], pos[b], pos[c]))
        maxX = Math.max(maxX, bounds[j + 1] = Math.max(pos[a], pos[b], pos[c]))
        minY = Math.min(minY, bounds[j + 2] = Math.min(pos[a + 1], pos[b + 1], pos[c + 1]))
        maxY = Math.max(maxY, bounds[j + 3] = Math.max(pos[a + 1], pos[b + 1], pos[c + 1]))
        minElevationMm = Math.min(minElevationMm, bounds[j + 4] = Math.min(pos[a + 2], pos[b + 2], pos[c + 2]))
        maxElevationMm = Math.max(maxElevationMm, bounds[j + 5] = Math.max(pos[a + 2], pos[b + 2], pos[c + 2]))
      }
      const chunk = { mesh, start, end, bounds, stamp: 0, box: { minX, minY, minElevationMm, maxX, maxY, maxElevationMm } }
      tiles(chunk.box, key => {
        const bucket = index.get(key)
        if (bucket) bucket.push(chunk)
        else index.set(key, [chunk])
      })
    }
    return index
  }
  const triangle = new Face(), clip = new Clipper(), faces = new FacePool()
  let stamp = 0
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
      minElevationMm: p.elevationMm - drop, maxElevationMm: p.elevationMm + aboveBrow }
    // The padded world box bounds the local strips only in a unit frame.
    const error = Math.abs(t.x * n.x + t.y * n.y) + Math.abs(t.x * t.x + t.y * t.y - 1) +
      Math.abs(n.x * n.x + n.y * n.y - 1)
    const unit = error * (halfSpan + reach) < .25
    faces.count = 0
    stamp++
    function add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
      // A brow is only 190 mm wide. Most triangles in its world box miss
      // this first strip, so defer the other projections and scratch writes.
      const sa = (ax - p.x) * t.x + (ay - p.y) * t.y, sb = (bx - p.x) * t.x + (by - p.y) * t.y
      const sc = (cx - p.x) * t.x + (cy - p.y) * t.y
      const left = Math.min(sa, sb, sc), right = Math.max(sa, sb, sc)
      if (left > halfSpan || right < -halfSpan) return
      const da = p.elevationMm - az, db = p.elevationMm - bz, dc = p.elevationMm - cz
      const top = Math.min(da, db, dc), bottom = Math.max(da, db, dc)
      if (top > drop || bottom < -aboveBrow) return
      const ra = (ax - p.x) * n.x + (ay - p.y) * n.y, rb = (bx - p.x) * n.x + (by - p.y) * n.y
      const rc = (cx - p.x) * n.x + (cy - p.y) * n.y
      const low = Math.min(ra, rb, rc), high = Math.max(ra, rb, rc)
      if (low > reach || high < near) return
      triangle.end = 0
      triangle.append(sa, da, ra)
      triangle.append(sb, db, rb)
      triangle.append(sc, dc, rc)
      const slice = clip.clipRange(triangle, S, -halfSpan, halfSpan, left, right)
      const band = slice === triangle ? clip.clipRange(triangle, D, -aboveBrow, drop, top, bottom)
        : clip.strip(slice, D, -aboveBrow, drop)
      const face = band === triangle ? clip.clipRange(triangle, R, near, reach, low, high) : clip.strip(band, R, near, reach)
      if (face.end) faces.save(face)
    }
    // Many cliff meshes never reach a viable section. Build triangle
    // bounds only on first contact and keep the original tile/mesh order.
    // Fallback rocks have nominal proxies, not measured draw bounds.
    nearby.length = 0
    for (const body of bodies) {
      const { mesh } = body
      if (input.surfaces && !overlap(mesh.boundsMm, box)) continue
      if (neighbourOf && (mesh.hostId === neighbourOf || mesh.hostId === input.view.floor.id + '|' + neighbourOf ||
        mesh.hostKind !== 'floating-island' && mesh.hostKind !== 'host-shell')) continue
      if (supportHost && (mesh.hostKind === 'talus' || mesh.hostKind === 'heightfield' ||
        mesh.hostId !== supportHost && mesh.hostId !== input.view.floor.id + '|' + supportHost)) continue
      nearby.push(body.index ??= indexMesh(mesh))
    }
    tiles(box, key => {
      if (neighbourOf && faces.count) return
      for (const index of nearby) for (const chunk of index.get(key) ?? []) {
        if (chunk.stamp === stamp || !overlap(chunk.box, box)) continue
        chunk.stamp = stamp
        const { start, end, mesh, bounds } = chunk
        const { positionsMm: pos, indices } = mesh
        for (let i = start; i < end; i += 3) {
          const j = i * 2
          if (bounds[j + 5] < box.minElevationMm || bounds[j + 4] > box.maxElevationMm || unit &&
            (bounds[j + 1] < box.minX || bounds[j] > box.maxX || bounds[j + 3] < box.minY || bounds[j + 2] > box.maxY)) continue
          const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2]
          add(pos[a], pos[a + 1], pos[a + 2], pos[b], pos[b + 1], pos[b + 2], pos[c], pos[c + 1], pos[c + 2])
          if (neighbourOf && faces.count) return
        }
      }
    })
    // Only the obstruction predicate asks about neighbours. The first
    // fully clipped overlap already answers that predicate.
    if (neighbourOf && faces.count) return faces
    const bounds = { x: box.minX, y: box.minY, width: 2 * x, height: 2 * y }
    for (const { a, b, c, entityId, cliffId, kind } of geology.facetsIn(input.view.floor.id, bounds, box.minElevationMm - 1)) {
      if (neighbourOf && (kind !== 'floating-rock' || !entityId || entityId === neighbourOf)) continue
      if (rockOnly && kind !== 'floating-rock' && kind !== 'rock' && !cliffId) continue
      if (supportHost && (cliffId ?? entityId) && (cliffId ?? entityId) !== supportHost) continue
      add(a.x, a.y, a.elevationMm, b.x, b.y, b.elevationMm, c.x, c.y, c.elevationMm)
      if (neighbourOf && faces.count) return faces
    }
    return faces
  }
}

interface Bin { parts: Face[]; first: number; peak: number }
// A clipped edge can round just outside a cell. Pad only the broad phase,
// then apply the original half-open row test to the actual column slice.
const clipSlop = 1e-8

// A branch only needs the upper envelope. Bin projected faces before
// splitting them, then lazily clip the candidate only if its upper bound
// can raise that envelope. A retry reuses the exact same clipped cell.
class DrapeGrid {
  private readonly columns = new Clipper()
  private readonly rows = new Clipper()
  private readonly clipped = new FacePool(true)
  private readonly cells: Bin[] = []
  private stride = 0
  private middle = 0

  build(faces: FacePool, span: number) {
    this.middle = Math.ceil(span / stepS) + 1
    this.stride = 2 * this.middle + 1
    this.clipped.count = 0
    for (const cell of this.cells) if (cell) {
      cell.parts.length = 0
      cell.first = 0
      cell.peak = -Infinity
    }
    for (let i = 0; i < faces.count; i++) {
      const face = faces.faces[i]
      const left = Math.floor(face.left / stepS), right = Math.floor(face.right / stepS)
      const top = Math.floor((face.top - clipSlop) / stepD), bottom = Math.floor((face.bottom + clipSlop) / stepD)
      for (let y = top; y <= bottom; y++) {
        const row = (y + rowOffset) * this.stride + this.middle
        for (let x = left; x <= right; x++) {
          const cell = this.cells[row + x] ??= { parts: [], first: 0, peak: -Infinity }
          if (face.peak > cell.peak) {
            cell.peak = face.peak
            cell.first = cell.parts.length
          }
          cell.parts.push(face)
        }
      }
    }
  }

  peak = (left: number, right: number, top: number, bottom: number) => {
    let peak = -Infinity
    const start = Math.max(-this.middle, Math.floor(left / stepS)), end = Math.min(this.middle, Math.floor(right / stepS))
    for (let y = Math.floor(top / stepD); y <= Math.floor(bottom / stepD); y++) {
      const y0 = y * stepD, y1 = (y + 1) * stepD
      const cutY = top > y0 || bottom < y1
      const row = (y + rowOffset) * this.stride + this.middle
      for (let x = start; x <= end; x++) {
        const bin = this.cells[row + x]
        if (!bin || bin.peak < peak - clipSlop) continue
        const x0 = x * stepS, x1 = (x + 1) * stepS
        const cutX = left > x0 || right < x1
        const { parts, first } = bin
        for (let i = 0; i < parts.length; i++) {
          const j = i === 0 ? first : i === first ? 0 : i
          let part = parts[j]
          if (part.peak < peak - clipSlop || part.right < left - clipSlop || part.left > right + clipSlop ||
            part.bottom < top - clipSlop || part.top > bottom + clipSlop) continue
          if (!part.cell && (part.left < x0 || part.right > x1 || part.top < y0 || part.top >= y1 || part.bottom > y1)) {
            const slice = this.columns.clipRange(part, S, x0, x1, part.left, part.right)
            if (!slice.end) continue
            let low = part.top, high = part.bottom
            if (slice !== part) {
              low = Infinity
              high = -Infinity
              for (let k = D; k < slice.end; k += 3) {
                low = Math.min(low, slice.points[k])
                high = Math.max(high, slice.points[k])
              }
            }
            if (low >= y1 || high < y0) continue
            const result = this.rows.clipRange(slice, D, y0, y1, low, high)
            if (!result.end) continue
            part = parts[j] = this.clipped.save(result)
          }
          if (!cutX && !cutY) { peak = Math.max(peak, part.peak); continue }
          const f = cutX ? this.columns.clipRange(part, S, left, right, part.left, part.right) : part
          if (!f.end) continue
          const clipped = !cutY ? f : f === part
            ? this.rows.clipRange(part, D, top, bottom, part.top, part.bottom) : this.rows.strip(f, D, top, bottom)
          for (let k = R; k < clipped.end; k += 3) peak = Math.max(peak, clipped.points[k])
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

function band(a: Shape, b: Shape, peak: DrapeGrid['peak']) {
  const pad = Math.max(a.stemRadiusMm, b.stemRadiusMm) + 1
  return peak(Math.min(a.s - width(a), b.s - width(b)) - 2, Math.max(a.s + width(a), b.s + width(b)) + 2,
    a.d - pad, b.d + pad)
}

// Variable-slope least Lipschitz majorant. A fast turn around the brow
// gives way to a small inward drift in the tail, even over a deep recess.
function solve(samples: Shape[], bands: number[], shoulder: number, roll: number) {
  const bounds = samples.map(p => Math.max(-1800 + inward(p),
    shoulder - .65 * Math.max(0, p.d - roll)))
  const change = [0]
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i]
    const bound = bands[i - 1]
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
function path(frame: Frame, faces: FacePool, clip: Clipper, input: BranchInput, scale: number, peak: DrapeGrid['peak'],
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
  const bands: number[] = []
  // Both majorant passes preserve every clearance lower bound. Projecting
  // and rounding a station along its own outward axis is monotone, so a
  // bound already outside the collar cannot be repaired by the tail.
  function outside(q: Shape, bound: number) {
    const p = localPoint(frame, station(frame, q, bound).positionMm)
    return p.d <= collar && p.r + inward(q) > crown.lip + 180
  }
  function clearanceBand(a: Shape, b: Shape, high: number) {
    const bound = high + Math.max(inward(a), inward(b)) + clearance
    bands.push(bound)
    return a.d <= collar && bound > -Infinity && (outside(a, bound) || outside(b, bound))
  }
  if (clearanceBand(samples[0], samples[1], band(samples[0], samples[1], peak))) return
  let last = 0
  for (let d = 0; d < length;) {
    const a = samples.at(-1)!, b = shape(Math.min(length, d + stepD,
      d < collar ? collar : Infinity, d < terminal ? terminal : Infinity))
    const high = band(a, b, peak)
    if (b.d - d > 80 && Math.abs(high - last) > 120) {
      const mid = shape(Math.round((d + b.d) / 2))
      if (clearanceBand(a, mid, band(a, mid, peak)) || clearanceBand(mid, b, band(mid, b, peak))) return
      samples.push(mid)
    } else if (clearanceBand(a, b, high)) return
    samples.push(b)
    d = b.d
    last = high
  }
  const r = solve(samples, bands, crown.lip - 52, crown.drop)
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
  for (let i = 0; i < faces.count; i++) {
    const f = clip.strip(clip.strip(faces.faces[i], S, -base - 2, base + 2), R, -base - 2, knots[0].out + base + 2)
    for (let j = D; j < f.end; j += 3) if (lift + f.points[j] < base + 15) return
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

// Retain span records between queries, including queries with fewer hits.
class Spans {
  private readonly pool: { start: number; end: number }[] = []
  readonly active: { start: number; end: number }[] = []

  add(face: Face, axis: number) {
    if (!face.end) return
    let start = Infinity, end = -Infinity
    for (let i = axis; i < face.end; i += 3) {
      start = Math.min(start, face.points[i])
      end = Math.max(end, face.points[i])
    }
    const item = this.pool[this.active.length] ??= { start, end }
    item.start = start
    item.end = end
    this.active.push(item)
  }

  extent(gap: number) {
    let end = 0
    for (const span of this.active.sort((a, b) => a.start - b.start)) {
      if (span.start > end + gap) break
      end = Math.max(end, span.end)
    }
    this.active.length = 0
    return end
  }
}

// Check the *whole* chord, not only the supporting knots. In this frame s
// is chord progress, d the perpendicular distance and r the excess ground
// height above the chord. A cut or a steep trough leaves an uncovered span.
function supported(a: WorldPointMm, b: WorldPointMm, facets: readonly GeologyFacetV2[],
  clip: Clipper, triangle: Face, spans: Spans) {
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
  if (length < 1) return false
  const project = (p: WorldPointMm) => {
    const x = p.x - a.x, y = p.y - a.y
    const s = (x * dx + y * dy) / (length * length)
    triangle.append(s, (x * dy - y * dx) / length, p.elevationMm - mix(a.elevationMm, b.elevationMm, s))
  }
  for (const f of facets) {
    if (f.kind !== 'ground') continue
    triangle.end = 0
    project(f.a)
    project(f.b)
    project(f.c)
    const line = clip.strip(triangle, D, -.001, .001)
    if (line.end) spans.add(clip.strip(line, R, -19.9, 240), S)
  }
  return spans.extent(1e-6) >= 1 - 1e-6
}

export function edgeSurfaces(input: EdgeEcologyInputV3, geology: GeologyV2) {
  const query = surfaceQuery(input, geology)
  const clip = new Clipper(), triangle = new Face(), spans = new Spans(), grid = new DrapeGrid()
  // Only local, upper support can extend a turf lip. A lower keel or
  // the outer corner of an unrelated boulder cannot support the seam.
  function brow(frame: Frame, thickness: number, hostId?: string) {
    const faces = query(frame, 95, thickness, { supportHost: hostId })
    for (let i = 0; i < faces.count; i++) spans.add(faces.faces[i], R)
    return Math.round(spans.extent(95))
  }
  return {
    brow,
    supported(sections: readonly EdgeCushionSectionV3[]) {
      const inner = (s: EdgeCushionSectionV3) => ({ ...advance(s.pointMm, s.outward, -240), elevationMm: s.pointMm.elevationMm })
      for (let i = 1; i < sections.length; i++) {
        const a = sections[i - 1], b = sections[i]
        const region = padBounds(segmentBounds(a.pointMm, b.pointMm), 241)
        const faces = geology.facetsIn(input.view.floor.id, region, Math.min(a.pointMm.elevationMm, b.pointMm.elevationMm) - 21)
        if (!supported(a.pointMm, b.pointMm, faces, clip, triangle, spans) || !supported(inner(a), inner(b), faces, clip, triangle, spans)) return false
      }
      return true
    },
    // Look across the gap, beyond the collision grid. A foreign brow in
    // the first two metres can hide an entire head yet expose its tail.
    facesNeighbour(frame: Frame, hostId: string, halfWidth: number, approach: boolean) {
      const reach = approach ? 7800 : 5400
      const span = halfWidth + (approach ? 1900 : 900)
      return query(frame, span, 2200, { neighbourOf: hostId, reach }).count > 0
    },
    // Project onto the outwardmost clipped upper face, below the grass.
    // This query may see lower projections that must never support a brow.
    upperRock(frame: Frame, hostId?: string) {
      const drop = hostId ? 960 : 1550
      const faces = query(frame, hostId ? 55 : 180, drop, { supportHost: hostId, rockOnly: true })
      let bestR = -Infinity, bestS = 0
      for (let i = 0; i < faces.count; i++) {
        const f = clip.strip(faces.faces[i], D, 100, drop)
        for (let j = 0; j < f.end; j += 3) {
          const r = f.points[j + R], s = f.points[j + S]
          if (hostId && r < 0) continue
          if (r > bestR || r === bestR && Math.abs(s) < Math.abs(bestS)) {
            bestR = r
            bestS = s
          }
        }
      }
      if (bestR !== -Infinity) return advance(advance(frame.pointMm, frame.outward, bestR), frame.tangent, bestS)
    },
    drape(frame: Frame | EdgeCushionSectionV3, branch: BranchInput): EdgeCascadeBranchV3 | undefined {
      const { id, primary, lengthMm, seed } = branch
      const span = branch.halfWidthMm + Math.abs(branch.spread) + 380
      // Bare numeric frames have no authored turf dimensions. The planner
      // always supplies the full section, including its position on the rim.
      const crown = 'rockOutMm' in frame ? crownSupport(frame, branch.sectionFraction ?? .5)
        : { lip: brow(frame, 300) + 480, lift: 65, drop: 180 }
      const faces = query(frame, span, lengthMm + 80)
      grid.build(faces, span)
      for (const scale of [1, .72, .52, .4]) {
        const solution = path(frame, faces, clip, branch, scale, grid.peak, crown)
        if (solution) return { id, primary, seed, lengthMm, leafVariant: (seed & 3) as 0 | 1 | 2 | 3, ...solution }
      }
    },
  }
}
