import * as THREE from 'three'
import type { EnclosureV2 } from '@sceneweave/core'
import type { Pair } from 'polygon-clipping'

type Point = THREE.Vector3
type Face = { loop: Point[]; plane: THREE.Plane }
export interface GlassHull {
  item: EnclosureV2
  faces: Face[]
  ribs: [Point, Point][]
  bounds: THREE.Box3
}

// Section vectors are half-widths. Keep these members on the glass boundary.
// There are no freestanding columns or solid thresholds in the walkable area.
type Member = { a: Point; b: Point; u: Point; v: Point; shade: number }
export function pavilionFrame(item: EnclosureV2) {
  const { shape } = item
  const members: Member[] = []
  if (shape.kind !== 'glass-pavilion') return members
  const w = shape.widthMm * .0005, d = shape.depthMm * .0005, h = shape.heightMm * .001
  const angle = THREE.MathUtils.degToRad(item.rotationDeg)
  const x = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle))
  const z = new THREE.Vector3(-x.z, 0, x.x)
  const y = new THREE.Vector3(0, 1, 0)
  const origin = new THREE.Vector3(item.centerMm.x, item.baseElevationMm, item.centerMm.y).multiplyScalar(.001)
  const span = (item.ribSpacingMm ?? (item.frame === 'minimal' ? 6500 : item.frame === 'ribbed' ? 1800 : 3200)) * .001
  const post = Math.min(.44, Math.max(.095, h * .023), .16 * Math.min(w, d), .36 * span)
  const base = Math.min(.91, h * .058), beam = Math.min(.67, h * .036)
  for (const side of [-1, 1]) {
    const corner = origin.clone().addScaledVector(x, side * w).addScaledVector(z, side * d)
    for (const [direction, width, normal] of [[x, w, z], [z, d, x]] as const) {
      const along = direction.clone().multiplyScalar(-side)
      const outward = normal.clone().multiplyScalar(side)
      const end = corner.clone().addScaledVector(along, 2 * width)
      const count = Math.min(32, Math.ceil(2 * width / span))
      function band(level: number, height: number, depth: number, shade: number) {
        const delta = outward.clone().multiplyScalar(depth * .32).addScaledVector(y, level)
        members.push({ a: corner.clone().add(delta), b: end.clone().add(delta),
          u: outward.clone().multiplyScalar(depth / 2), v: y.clone().multiplyScalar(height / 2), shade })
      }
      // A dark recessed strip separates the thin cap from the structural fascia.
      band(base * .44, base * .88, post * .88, .59)
      band(base * .94, base * .12, post * 1.09, .92)
      band(h - .64 * beam, beam * .72, post * 1.02, .79)
      band(h - .21 * beam, .14 * beam, post * 1.14, .38)
      band(h - .07 * beam, .14 * beam, post * 1.22, 1)
      const first = direction === x ? 0 : 1
      for (let i = first; i <= count - first; i++) {
        const cornerPost = !i || i === count
        const size = post * (cornerPost ? 1.26 : item.frame === 'minimal' ? .52 : .72)
        const anchor = corner.clone().lerp(end, i / count)
        anchor.addScaledVector(outward, size * .30)
        if (cornerPost) anchor.addScaledVector(along, (i ? .3 : -.3) * size)
        const u = along.clone().multiplyScalar(size / 2), v = outward.clone().multiplyScalar(size / 2)
        members.push({ a: anchor.clone().addScaledVector(y, cornerPost ? 0 : base),
          b: anchor.addScaledVector(y, cornerPost ? h : h - beam), u, v, shade: cornerPost ? .96 : .86 })
      }
    }
  }
  return members
}

const epsilon = 1e-7 // metres

/** Broad phase shared by interactive edits and export. Include the entire
 * analytic surface, even if the nearest tessellated ring is a little inside. */
export function enclosureBounds(item: EnclosureV2) {
  const { shape } = item
  const angle = THREE.MathUtils.degToRad(item.rotationDeg)
  const s = Math.abs(Math.sin(angle)), c = Math.abs(Math.cos(angle))
  const w = shape.kind === 'dome' ? shape.radiusMm : shape.widthMm / 2
  const d = shape.kind === 'dome' ? w : (shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2
  const dx = shape.kind === 'dome' ? w : c * w + s * d
  const dz = shape.kind === 'dome' ? d : s * w + c * d
  const { x, y } = item.centerMm
  return new THREE.Box3(
    new THREE.Vector3(x - dx, item.baseElevationMm, y - dz).multiplyScalar(.001),
    new THREE.Vector3(x + dx, item.baseElevationMm + shape.heightMm, y + dz).multiplyScalar(.001),
  ).expandByScalar(epsilon)
}

/** The exported hull is a convex, piecewise planar approximation. The
 * runtime sealed shell uses the analytic equation instead. Rings share
 * vertices, so each face is also an exact clipping plane for its neighbours. */
export function makeHull(item: EnclosureV2, includeGlass = true): GlassHull {
  const { shape, frame } = item
  const angle = THREE.MathUtils.degToRad(item.rotationDeg)
  const s = Math.sin(angle), c = Math.cos(angle)
  const h = shape.heightMm * .001
  const w = (shape.kind === 'dome' ? shape.radiusMm : shape.widthMm / 2) * .001
  const d = (shape.kind === 'dome' ? shape.radiusMm : (shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2) * .001
  const spacing = (item.ribSpacingMm ?? (frame === 'minimal' ? 6500 : frame === 'ribbed' ? 1800 : 3200)) * .001
  const divisions = (length: number) => THREE.MathUtils.clamp(Math.ceil(length / spacing), 1, 32)
  const faces: Face[] = [], ribs: [Point, Point][] = [], bounds = enclosureBounds(item)
  function point(x: number, y: number, z: number) {
    return new THREE.Vector3(item.centerMm.x * .001 + c * x - s * z, item.baseElevationMm * .001 + y,
      item.centerMm.y * .001 + s * x + c * z)
  }
  const center = point(0, h * .42, 0)
  function face(loop: Point[]) {
    const plane = new THREE.Plane().setFromCoplanarPoints(loop[0], loop[1], loop[2])
    if (plane.distanceToPoint(center) > 0) {
      plane.negate()
      loop = [...loop].reverse()
    }
    faces.push({ loop, plane })
  }
  function line(a: Point, b: Point) {
    if (a.distanceToSquared(b) > 1e-10) ribs.push([a, b])
  }
  function loop(ring: Point[]) {
    for (let j = 0; j < ring.length; j++) line(ring[j], ring[(j + 1) % ring.length])
  }
  if (shape.kind === 'dome') {
    const radial = Math.max(6, divisions(Math.PI * 2 * w))
    const sides = radial * Math.ceil(40 / radial)
    const bands = THREE.MathUtils.clamp(Math.ceil(Math.max(h, w) * .9), 10, 18)
    let prev: Point[] = []
    for (let band = 0; band <= bands; band++) {
      const phi = Math.PI / 2 * band / bands
      const ring = Array.from({ length: sides }, (_, i) => {
        const a = Math.PI * 2 * i / sides
        const r = w * Math.cos(phi)
        return point(r * Math.cos(a), h * Math.sin(phi), r * Math.sin(a))
      })
      if (band === 0) {
        loop(ring)
        if (includeGlass) face(ring)
      } else {
        for (let i = 0; i < sides; i++) {
          const j = (i + 1) % sides
          if (includeGlass) face(band === bands ? [prev[i], prev[j], ring[0]] : [prev[i], prev[j], ring[j], ring[i]])
          if (i % (sides / radial) === 0) line(prev[i], ring[i])
        }
        if (band !== bands && (frame !== 'minimal' || band === Math.floor(bands / 2))
          && (frame === 'minimal' || band % Math.max(1, Math.round(bands / divisions(h * 1.5))) === 0)) loop(ring)
      }
      prev = ring
    }
    if (frame === 'geodesic') {
      // Diagonals form a triangular lattice, independently of glass tessellation.
      const count = Math.max(3, divisions(h * 1.5))
      for (let k = 0; k < count - 1; k++) {
        for (let i = 0; i < radial; i++) {
          let from: Point | undefined
          for (let step = 0; step <= 3; step++) {
            const a = (i + (k % 2 ? 1 : -1) * step / 3) * Math.PI * 2 / radial
            const phi = Math.PI * .5 * (k + step / 3) / count
            const next = point(w * Math.cos(a) * Math.cos(phi), h * Math.sin(phi), w * Math.sin(a) * Math.cos(phi))
            if (from) line(from, next)
            from = next
          }
        }
      }
    }
  } else if (shape.kind === 'vault') {
    const sides = 28
    const arch = (z: number) => Array.from({ length: sides + 1 }, (_, i) =>
      point(w * Math.cos(i * Math.PI / sides), h * Math.sin(i * Math.PI / sides), z))
    const front = arch(-d), back = arch(d)
    if (includeGlass) {
      face(front)
      face(back)
    }
    for (let j = 0; j <= sides; j++) {
      const k = (j + 1) % (sides + 1)
      if (includeGlass) face([front[j], back[j], back[k], front[k]])
      if (j % (frame === 'minimal' ? sides / 2 : 7) === 0) line(front[j], back[j])
    }
    const count = divisions(2 * d)
    for (let i = 0; i <= count; i++) {
      const ring = arch(d * (i * 2 / count - 1))
      for (let j = 0; j < sides; j++) line(ring[j], ring[j + 1])
      if (i === 0 || i === count) line(ring[0], ring[sides])
    }
  } else {
    const corners = (y: number) => [point(-w, y, -d), point(w, y, -d), point(w, y, d), point(-w, y, d)]
    const floor = corners(0), roof = corners(h)
    if (includeGlass) {
      face(floor)
      face(roof)
    }
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      if (includeGlass) face([floor[i], floor[j], roof[j], roof[i]])
      const count = divisions(floor[i].distanceTo(floor[j]))
      for (let k = 1; k < count; k++) {
        const t = k / count
        if (i < 2) line(roof[i].clone().lerp(roof[j], t), roof[(j + 2) % 4].clone().lerp(roof[(i + 2) % 4], t))
      }
    }
    if (frame !== 'minimal') for (let k = 1; k < divisions(h); k++) loop(corners(h * k / divisions(h)))
  }
  return { item, bounds, faces, ribs }
}

// Subtract the convex volume by slicing one half-space at a time. Each
// outside piece is final. Retain the first of two coincident outer faces,
// and remove both sides of a shared internal face.
function subtract(points: Point[], normal: Point, hull: GlassHull, prefer: boolean): Point[][] {
  const crossing: THREE.Plane[] = []
  for (const { plane } of hull.faces) {
    let low = Infinity, high = -Infinity
    for (const p of points) {
      const value = plane.distanceToPoint(p)
      low = Math.min(value, low)
      high = Math.max(value, high)
    }
    if (low >= -epsilon && high > epsilon) return [points]
    if (low >= -epsilon && prefer && normal.dot(plane.normal) > 0) return [points]
    if (high > epsilon) crossing.push(plane)
  }
  const outside: Point[][] = []
  for (const plane of crossing) {
    const inner: Point[] = [], outer: Point[] = []
    let a = points[points.length - 1], da = plane.distanceToPoint(a)
    for (const b of points) {
      const db = plane.distanceToPoint(b)
      if ((da < -epsilon && db > epsilon) || (da > epsilon && db < -epsilon)) {
        const cut = a.clone().lerp(b, da / (da - db))
        inner.push(cut)
        outer.push(cut)
      }
      if (db >= -epsilon) outer.push(b)
      if (db <= epsilon) inner.push(b)
      a = b
      da = db
    }
    if (outer.length >= 3) outside.push(outer)
    if (inner.length < 3) break
    points = inner
  }
  return outside
}

export function exteriorGlass(hull: GlassHull, neighbours: readonly GlassHull[]) {
  const positions: number[] = [], normals: number[] = []
  const a = new THREE.Vector3(), b = new THREE.Vector3()
  for (const { loop, plane } of hull.faces) {
    let pieces = [loop]
    for (const other of neighbours) {
      pieces = pieces.flatMap(piece => subtract(piece, plane.normal, other, hull.item.id < other.item.id))
      if (!pieces.length) break
    }
    for (const vertices of pieces) {
      for (let i = 2; i < vertices.length; i++) {
        a.subVectors(vertices[i - 1], vertices[0])
        b.subVectors(vertices[i], vertices[0])
        if (a.cross(b).lengthSq() < 1e-20) continue
        for (const p of [vertices[0], vertices[i - 1], vertices[i]]) {
          positions.push(p.x, p.y, p.z)
          normals.push(plane.normal.x, plane.normal.y, plane.normal.z)
        }
      }
    }
  }
  if (positions.length) return new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
}

/** Intersect the same static faces with the waterline. Reusing the analytic
 * radius here would leave a narrow dry gap around every faceted dome. */
export function hullSection(hull: GlassHull, levelMm: number) {
  const level = levelMm / 1000
  if (level < hull.bounds.min.y - epsilon || level > hull.bounds.max.y + epsilon) return
  const points = new Map<string, Pair>()
  function add(v: Point) {
    const p: Pair = [Math.round(v.x * 1e6) / 1e3, Math.round(v.z * 1e6) / 1e3]
    points.set(p.join(','), p)
  }
  for (const { loop } of hull.faces) {
    let prev = loop[loop.length - 1]
    for (const next of loop) {
      if (Math.abs(next.y - level) < epsilon) add(next)
      else if ((prev.y - level) * (next.y - level) < 0) add(prev.clone().lerp(next, (level - prev.y) / (next.y - prev.y)))
      prev = next
    }
  }
  const { x, y } = hull.item.centerMm
  const angle = (p: Pair) => Math.atan2(p[1] - y, p[0] - x)
  if (points.size > 2) return [...points.values()].sort((a, b) => angle(a) - angle(b))
}
