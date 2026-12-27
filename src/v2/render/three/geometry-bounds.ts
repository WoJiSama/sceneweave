import { Box3, type BufferGeometry, Sphere } from 'three'

/** Static, tightly packed XYZ buffers only. Three derives the sphere centre
 * from the same exact box. Sharing that scan avoids another pass over large
 * surfaces when fitting the sun and culling the first visible frame. */
export function setGeometryBounds(geometry: BufferGeometry, positions: Float32Array, box?: Box3) {
  if (!positions.length) return
  if (!box) {
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2]
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    }
    box = new Box3()
    box.min.set(minX, minY, minZ)
    box.max.set(maxX, maxY, maxZ)
  }
  const sphere = new Sphere()
  const { x: cx, y: cy, z: cz } = box.getCenter(sphere.center)
  let radiusSq = 0
  for (let i = 0; i < positions.length; i += 3) {
    const x = cx - positions[i], y = cy - positions[i + 1], z = cz - positions[i + 2]
    radiusSq = Math.max(radiusSq, x * x + y * y + z * z)
  }
  if (!Number.isFinite(radiusSq)) return // Leave malformed input to Three's diagnostics.
  sphere.radius = Math.sqrt(radiusSq)
  geometry.boundingBox = box
  geometry.boundingSphere = sphere
}
