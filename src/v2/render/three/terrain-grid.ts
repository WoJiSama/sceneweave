import { MathUtils } from 'three'
import type { BufferGeometry } from 'three'
import type { PlanPoint, PlanRing } from './architecture.js'

export function gridInterval(stations: number[], coordinate: number): number {
  let lo = 0, hi = stations.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (stations[mid] <= coordinate) lo = mid
    else hi = mid
  }
  return lo
}

/** Locate the rendered triangle under a grass root, including clipped shore and foundation geometry. */
export function sampledGroundContact(x: number[], z: number[], geometries: readonly BufferGeometry[]) {
  const buffers = geometries.map(geometry => ({ positions: geometry.getAttribute('position'), index: geometry.index! }))
  const triangles = buffers.reduce((sum, { index }) => sum + index.count / 3, 0)
  const head = new Int32Array(x.length * z.length).fill(-1)
  const previous = new Int32Array(triangles), source = new Uint32Array(triangles), offset = new Uint32Array(triangles)
  const cellAt = (xM: number, zM: number) => gridInterval(z, zM) * x.length + gridInterval(x, xM)
  let next = 0
  for (const [buffer, { positions, index }] of buffers.entries()) for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
    const cell = cellAt((positions.getX(a) + positions.getX(b) + positions.getX(c)) / 3,
      (positions.getZ(a) + positions.getZ(b) + positions.getZ(c)) / 3)
    source[next] = buffer
    offset[next] = i
    previous[next] = head[cell]
    head[cell] = next++
  }
  return (xM: number, zM: number): number | undefined => {
    if (xM < x[0] || xM > x[x.length - 1] || zM < z[0] || zM > z[z.length - 1]) return
    for (let i = head[cellAt(xM, zM)]; i >= 0; i = previous[i]) {
      const { positions, index } = buffers[source[i]]
      const at = offset[i], a = index.getX(at), b = index.getX(at + 1), c = index.getX(at + 2)
      const ax = positions.getX(a), az = positions.getZ(a)
      const bx = positions.getX(b) - ax, bz = positions.getZ(b) - az
      const cx = positions.getX(c) - ax, cz = positions.getZ(c) - az
      const determinant = bx * cz - bz * cx
      if (Math.abs(determinant) < 1e-12) continue
      const dx = xM - ax, dz = zM - az
      const u = (dx * cz - dz * cx) / determinant, v = (bx * dz - bz * dx) / determinant
      if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue
      const y = positions.getY(a)
      return y + u * (positions.getY(b) - y) + v * (positions.getY(c) - y)
    }
  }
}

// Split a convex polygon at grid lines. Both sides reuse the intersection even on diagonal shorelines.
export function gridStrips(polygon: PlanRing, axis: 0 | 1, stations: number[]): PlanRing[] {
  const coordinates = polygon.map(point => point[axis])
  const min = Math.min(...coordinates), max = Math.max(...coordinates)
  const strips: PlanRing[] = []
  let rest = polygon
  for (let k = gridInterval(stations, min); k < stations.length && stations[k] < max; k++) {
    const line = stations[k]
    if (line <= min) continue
    const low: PlanRing = [], high: PlanRing = []
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i], b = rest[(i + 1) % rest.length]
      const da = a[axis] - line, db = b[axis] - line
      if (da <= 0) low.push(a)
      if (da >= 0) high.push(a)
      if (da * db < 0) {
        const other = axis === 0 ? 1 : 0
        const cross = MathUtils.lerp(a[other], b[other], da / (da - db))
        const p: PlanPoint = axis === 0 ? [line, cross] : [cross, line]
        low.push(p)
        high.push(p)
      }
    }
    strips.push(low)
    rest = high
  }
  strips.push(rest)
  return strips
}
