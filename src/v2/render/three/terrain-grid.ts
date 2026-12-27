import { BufferAttribute, BufferGeometry, MathUtils } from 'three'
import { finishBuild } from './build-steps.js'
import type { PlanPoint, PlanRing } from './architecture.js'
import { updateSurfaceNormals } from './surface-normals.js'

/** An uncut rectangular floor has no polygon edges inside its cells. Emit
 * each grid station once, including the final partial row and column. */
export function* rectangularGround(xs: number[], zs: number[], heightAt: (x: number, z: number) => number,
  repeat: [number, number] = [1, 1]) {
  const width = xs.length, count = width * zs.length
  const positions = new Float32Array(count * 3), uvs = new Float32Array(count * 2)
  const Index = count >= 65536 ? Uint32Array : Uint16Array
  const indices = new Index((width - 1) * (zs.length - 1) * 6)
  let i = 0, k = 0
  for (let row = 0; row < zs.length; row++) {
    const z = Math.fround(zs[row])
    for (let col = 0; col < width; col++, i++) {
      const x = Math.fround(xs[col])
      positions[i * 3] = x
      positions[i * 3 + 1] = heightAt(x, z)
      positions[i * 3 + 2] = z
      uvs[i * 2] = x / repeat[0]
      uvs[i * 2 + 1] = z / repeat[1]
      if (!col || !row) continue
      indices[k++] = i - width - 1
      indices[k++] = i - 1
      indices[k++] = i
      indices[k++] = i - width - 1
      indices[k++] = i
      indices[k++] = i - width
    }
    if (row % 16 === 15) yield
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2))
  geometry.setIndex(new BufferAttribute(indices, 1))
  updateSurfaceNormals(geometry)
  return geometry
}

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
export function sampledGroundContact(...args: Parameters<typeof sampledGroundContactSteps>) {
  return finishBuild(sampledGroundContactSteps(...args))
}

export function* sampledGroundContactSteps(x: number[], z: number[], geometries: readonly BufferGeometry[]) {
  const buffers = geometries.map(geometry => ({ positions: geometry.getAttribute('position'), index: geometry.index! }))
  const triangles = buffers.reduce((sum, { index }) => sum + index.count / 3, 0)
  const head = new Int32Array(x.length * z.length).fill(-1)
  const previous = new Int32Array(triangles), source = new Uint32Array(triangles), offset = new Uint32Array(triangles)
  const cellAt = (xM: number, zM: number) => gridInterval(z, zM) * x.length + gridInterval(x, xM)
  let next = 0
  for (const [buffer, { positions, index }] of buffers.entries()) for (let i = 0; i < index.count; i += 3) {
    if (!(next & 2047)) yield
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

// Stream convex pieces through a pair of work buffers. Both sides get the
// same intersection and winding, including on diagonal shorelines. A slice
// is valid only until the next cut along that axis.
function gridSlices(axis: 0 | 1, stations: number[]) {
  const low: PlanRing = [], left: PlanRing = [], right: PlanRing = []
  const other = axis === 0 ? 1 : 0
  const points: PlanRing = []
  return function* split(polygon: PlanRing) {
    let min = Infinity, max = -Infinity
    for (const p of polygon) {
      min = Math.min(min, p[axis])
      max = Math.max(max, p[axis])
    }
    let rest = polygon, used = 0
    for (let k = gridInterval(stations, min); k < stations.length && stations[k] < max; k++) {
      const line = stations[k]
      if (line <= min) continue
      const high = rest === left ? right : left
      low.length = high.length = 0
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i], b = rest[(i + 1) % rest.length]
        const da = a[axis] - line, db = b[axis] - line
        if (da <= 0) low.push(a)
        if (da >= 0) high.push(a)
        if (da * db < 0) {
          const p: PlanPoint = points[used] ??= [0, 0]
          used++
          p[axis] = line
          p[other] = MathUtils.lerp(a[other], b[other], da / (da - db))
          low.push(p)
          high.push(p)
        }
      }
      yield low
      rest = high
    }
    yield rest
  }
}

export function gridCutter(xs: number[], zs: number[]) {
  return { rows: gridSlices(1, zs), cells: gridSlices(0, xs) }
}
