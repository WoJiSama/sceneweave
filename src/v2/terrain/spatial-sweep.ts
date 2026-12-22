import type { CapsuleMmV2, SpatialNormalV2, WorldPointMm } from '@sceneweave/core'

export interface TriangleMm { a: WorldPointMm; b: WorldPointMm; c: WorldPointMm }
type Vec = SpatialNormalV2
const minus = (a: Vec, b: Vec) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y + a.z * b.z
const add = (a: Vec, b: Vec, t: number) => ({ x: a.x + b.x * t, y: a.y + b.y * t, z: a.z + b.z * t })
const cross = (a: Vec, b: Vec) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x })
const point = (p: WorldPointMm, offset = 0) => ({ x: p.x, y: p.y, z: p.elevationMm - offset })
const epsilon = 1e-7
export interface Contact { t: number; normal: Vec }

/** Translate the triangle along the negative capsule axis. Sweeping one sphere
 * over the resulting triangular prism covers the whole capsule, including
 * contacts with a thin ledge halfway between its two ends. */
export function capsuleSweep(from: WorldPointMm, to: WorldPointMm, capsule: CapsuleMmV2) {
  const r = capsule.radiusMm
  const h = capsule.heightMm - 2 * r
  if (!Number.isFinite(r + h) || r <= 0 || h < 0) throw new RangeError('胶囊高度不能小于直径')
  const start = point(from, -r), velocity = minus(point(to), point(from))
  const staticTest = dot(velocity, velocity) < epsilon
  let first: Contact | undefined

  function hit(t: number, axis: Vec) {
    if (t < -epsilon || t > 1 || (first && first.t <= t)) return
    const len = Math.sqrt(dot(axis, axis))
    if (staticTest) {
      first = { t: 0, normal: { x: 0, y: 0, z: 1 } }
      return
    }
    if (len < epsilon || dot(velocity, axis) >= -epsilon * len) return
    first = { t: Math.max(0, t), normal: { x: axis.x / len, y: axis.y / len, z: axis.z / len } }
  }

  // Solve |offset + t * speed| = radius after projecting out the edge direction.
  function round(offset: Vec, speed: Vec, begin = 0, delta = 0) {
    const a = dot(speed, speed), b = dot(speed, offset), c = dot(offset, offset) - r * r
    if (staticTest && begin >= 0 && begin <= 1 && c < -epsilon) return hit(0, offset)
    if (a < epsilon || b >= 0) return
    const det = b * b - a * c
    if (det <= 0) return
    const t = c <= 0 ? 0 : c / (Math.sqrt(det) - b)
    if (t > 1 || begin + delta * t < 0 || begin + delta * t > 1) return
    hit(t, add(offset, speed, t))
  }
  function edge(a: Vec, b: Vec) {
    const relative = minus(start, a), unit = minus(b, a), length2 = dot(unit, unit)
    round(relative, velocity)
    if (length2 <= epsilon) return
    const begin = dot(relative, unit) / length2, delta = dot(velocity, unit) / length2
    round(add(relative, unit, -begin), add(velocity, unit, -delta), begin, delta)
  }
  function face(a: Vec, b: Vec, c: Vec) {
    const ab = minus(b, a), ac = minus(c, a)
    const n = cross(ab, ac)
    const size = Math.sqrt(dot(n, n))
    if (size < epsilon) return
    const distance = dot(minus(start, a), n) / size, speed = dot(velocity, n) / size
    if (staticTest ? Math.abs(distance) >= r - epsilon : Math.abs(speed) < epsilon || distance * speed > 0) return
    const t = staticTest ? 0 : Math.max(0, (Math.abs(distance) - r) / Math.abs(speed))
    if (t > 1 || (first && first.t <= t)) return
    const p = add(start, velocity, t)
    if (dot(cross(ab, minus(p, a)), n) < -epsilon || dot(cross(minus(c, b), minus(p, b)), n) < -epsilon
      || dot(cross(minus(a, c), minus(p, c)), n) < -epsilon) return
    hit(t, speed > 0 ? { x: -n.x, y: -n.y, z: -n.z } : n)
  }
  return (triangle: TriangleMm, limit = 1): Contact | undefined => {
    first = undefined
    const { a, b, c } = triangle
    const lo = Math.min(from.elevationMm, to.elevationMm)
    const hi = Math.max(from.elevationMm, to.elevationMm) + capsule.heightMm
    if (Math.min(a.elevationMm, b.elevationMm, c.elevationMm) >= hi
      || Math.max(a.elevationMm, b.elevationMm, c.elevationMm) <= lo) return
    const u = point(a), v = point(b), w = point(c)
    face(u, v, w)
    edge(u, v)
    edge(v, w)
    edge(w, u)
    if (h > 0) {
      const x = point(a, h), y = point(b, h), z = point(c, h)
      face(x, y, z)
      edge(x, y)
      edge(y, z)
      edge(z, x)
      edge(u, x)
      edge(v, y)
      edge(w, z)
      face(u, v, y)
      face(u, y, x)
      face(v, w, z)
      face(v, z, y)
      face(w, u, x)
      face(w, x, z)
    }
    const contact: Contact | undefined = first as Contact | undefined
    return contact && contact.t <= limit ? contact : undefined
  }
}
