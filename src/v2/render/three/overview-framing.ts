import * as THREE from 'three'

/** Fit the projected corners rather than the enclosing sphere of a low, wide street. */
export function frameStreetOverview(bounds: THREE.Box3, camera: THREE.PerspectiveCamera, datum = bounds.min.y) {
  const direction = new THREE.Vector3(0.44, 0.64, 1).normalize()
  const right = new THREE.Vector3(direction.z, 0, -direction.x).normalize()
  const up = new THREE.Vector3().crossVectors(direction, right)
  const center = bounds.getCenter(new THREE.Vector3())
  const halfY = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)) * 0.91
  const halfX = halfY * camera.aspect
  const { min, max } = bounds
  const corner = new THREE.Vector3()
  let left = -Infinity, rightmost = -Infinity, top = -Infinity, bottom = -Infinity
  for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
    corner.set(x, y, z).sub(center)
    const depth = corner.dot(direction)
    const horizontal = corner.dot(right), vertical = corner.dot(up)
    // At distance D each axis must fit within (D - depth) * halfFovTangent.
    left = Math.max(left, -horizontal + depth * halfX)
    rightmost = Math.max(rightmost, horizontal + depth * halfX)
    top = Math.max(top, vertical + depth * halfY)
    bottom = Math.max(bottom, -vertical + depth * halfY)
  }
  center.addScaledVector(right, (rightmost - left) / 2).addScaledVector(up, (top - bottom) / 2)
  const distance = Math.max(1, (rightmost + left) / (2 * halfX), (top + bottom) / (2 * halfY))
  // Slide the orbit pivot up the sight line so zooming in never aims underground.
  const target = Math.min(max.y, datum + 2)
  const shift = THREE.MathUtils.clamp((target - center.y) / direction.y, 0, Math.max(0, distance - 1))
  return { center: center.addScaledVector(direction, shift), direction, distance: distance - shift }
}
