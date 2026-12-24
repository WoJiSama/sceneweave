import { Box3, type BufferGeometry, Sphere } from 'three'

/** Static, tightly packed XYZ buffers only. Three derives the sphere centre
 * from the same exact box. Sharing that scan avoids another pass over large
 * surfaces when fitting the sun and culling the first visible frame. */
export function setGeometryBounds(geometry: BufferGeometry, positions: Float32Array, box?: Box3) {
  if (!positions.length) return
  if (!box) {
    box = new Box3()
    const { min, max } = box
    for (let i = 0; i < positions.length; i += 3) {
      min.x = Math.min(min.x, positions[i]); max.x = Math.max(max.x, positions[i])
      min.y = Math.min(min.y, positions[i + 1]); max.y = Math.max(max.y, positions[i + 1])
      min.z = Math.min(min.z, positions[i + 2]); max.z = Math.max(max.z, positions[i + 2])
    }
  }
  const sphere = new Sphere()
  const center = box.getCenter(sphere.center)
  let radiusSq = 0
  for (let i = 0; i < positions.length; i += 3) {
    const x = center.x - positions[i], y = center.y - positions[i + 1], z = center.z - positions[i + 2]
    radiusSq = Math.max(radiusSq, x * x + y * y + z * z)
  }
  if (!Number.isFinite(radiusSq)) return // Leave malformed input to Three's diagnostics.
  sphere.radius = Math.sqrt(radiusSq)
  geometry.boundingBox = box
  geometry.boundingSphere = sphere
}
