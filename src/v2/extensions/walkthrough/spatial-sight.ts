import type { SpatialQueryV2 } from '@sceneweave/core'
import type { FogOfWarInput } from './physics.js'
import { eyeHeight } from './physics.js'

type Frame = Pick<FogOfWarInput, 'bounds' | 'resolution' | 'radiusM' | 'viewerX' | 'viewerY' | 'viewerZ'>
const tau = Math.PI * 2

/** A full grid can have thousands of cells. Trace a bounded angular fan at eye
 * height instead of launching a 3D geological ray for every texel. Do not mix
 * incomplete samples with the next viewpoint, especially after an arrival. */
export function spatialSight(query: SpatialQueryV2, frame: Frame) {
  const { viewerX, viewerY, viewerZ, bounds, radiusM, resolution } = frame
  const eye = { x: viewerX * 1000, y: viewerZ * 1000, elevationMm: (viewerY + eyeHeight) * 1000 }
  const cellX = (bounds.maxX - bounds.minX) / resolution, cellZ = (bounds.maxZ - bounds.minZ) / resolution
  const count = Math.min(192, Math.max(64, Math.ceil(tau * radiusM / Math.min(cellX, cellZ))))
  const fan = new Float32Array(count)
  let next = 0
  return {
    frame,
    advance(budget: number, previous?: Uint8Array) {
      const last = Math.min(count, next + Math.max(1, budget))
      for (; next < last; next++) {
        const angle = next * tau / count
        const end = { ...eye, x: eye.x + Math.cos(angle) * radiusM * 1000, y: eye.y + Math.sin(angle) * radiusM * 1000 }
        const hit = query.traceSegment(eye, end, 'sight')
        fan[next] = hit ? hit.distanceMm / 1000 : radiusM
      }
      if (next < count) return
      const visible = new Uint8Array(resolution * resolution)
      const explored = previous?.length === visible.length ? previous.slice() : new Uint8Array(visible.length)
      for (let row = 0; row < resolution; row++) {
        const dz = bounds.minZ + (row + .5) * cellZ - viewerZ
        if (Math.abs(dz) > radiusM) continue
        for (let col = 0; col < resolution; col++) {
          const dx = bounds.minX + (col + .5) * cellX - viewerX
          const distance = dx * dx + dz * dz
          if (distance > radiusM * radiusM) continue
          const angle = Math.atan2(dz, dx) * count / tau
          const left = (Math.floor(angle) + count) % count
          const reach = Math.min(fan[left], fan[(left + 1) % count])
          if (distance <= reach * reach) visible[row * resolution + col] = explored[row * resolution + col] = 255
        }
      }
      return { visible, explored }
    },
  }
}
