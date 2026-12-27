import { BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute, Matrix3, type Matrix4 } from 'three'

export function packedAttribute(attribute: BufferAttribute | InterleavedBufferAttribute, size: number,
  count?: number): attribute is BufferAttribute {
  return attribute instanceof BufferAttribute && attribute.array instanceof Float32Array && !attribute.normalized &&
    attribute.itemSize === size && (count === undefined || attribute.count === count)
}

export function copyOffsetIndices(target: Uint16Array | Uint32Array, cursor: number, index: BufferAttribute, offset: number) {
  if (index.itemSize === 1 && !index.normalized && index.getX === BufferAttribute.prototype.getX) {
    const ids = index.array
    for (let i = 0; i < index.count; i++) target[cursor++] = ids[i] + offset
  } else {
    for (let i = 0; i < index.count; i++) target[cursor++] = index.getX(i) + offset
  }
  return cursor
}

/** All callers validate contiguous, unnormalized float triples. Always use
 * the original attributes so repeated moves never accumulate rounding error. */
export function writeTransform(target: BufferGeometry, offset: number, source: BufferGeometry, matrix: Matrix4,
  scratch = new Matrix3()) {
  const position = target.attributes.position.array, normal = target.attributes.normal.array
  const points = source.attributes.position.array, normals = source.attributes.normal.array
  const m = matrix.elements
  const xx = m[0], xy = m[4], xz = m[8], tx = m[12]
  const yx = m[1], yy = m[5], yz = m[9], ty = m[13]
  const zx = m[2], zy = m[6], zz = m[10], tz = m[14]
  let i = 0, at = offset * 3
  // Upright objects need neither perspective division nor cross terms
  // involving Y. A negative-zero translation can make a dropped zero term
  // observable. Leave it and any non-finite vertices to the full formula.
  if (m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1 &&
    xy === 0 && yx === 0 && yz === 0 && zy === 0 && !Object.is(tx, -0) && !Object.is(ty, -0) && !Object.is(tz, -0)) {
    if (xz === 0 && zx === 0) {
      for (; i < points.length; i += 3, at += 3) {
        const x = points[i], y = points[i + 1], z = points[i + 2]
        if (!Number.isFinite(x + y + z)) break
        position[at] = xx * x + tx
        position[at + 1] = yy * y + ty
        position[at + 2] = zz * z + tz
      }
    } else {
      for (; i < points.length; i += 3, at += 3) {
        const x = points[i], y = points[i + 1], z = points[i + 2]
        if (!Number.isFinite(x + y + z)) break
        position[at] = xx * x + xz * z + tx
        position[at + 1] = yy * y + ty
        position[at + 2] = zx * x + zz * z + tz
      }
    }
  }
  for (; i < points.length; i += 3, at += 3) {
    const x = points[i], y = points[i + 1], z = points[i + 2]
    const w = 1 / (m[3] * x + m[7] * y + m[11] * z + m[15])
    position[at] = (xx * x + xy * y + xz * z + tx) * w
    position[at + 1] = (yx * x + yy * y + yz * z + ty) * w
    position[at + 2] = (zx * x + zy * y + zz * z + tz) * w
  }
  // Keep the normal stream independent. A unit source normal or a pure
  // translation still needs Three's exact inverse-transpose normalization.
  const n = scratch.getNormalMatrix(matrix).elements
  const a = n[0], b = n[3], c = n[6], d = n[1], e = n[4], f = n[7], g = n[2], h = n[5], k = n[8]
  for (let i = 0, j = offset * 3; i < points.length; i += 3, j += 3) {
    const x = normals[i], y = normals[i + 1], z = normals[i + 2]
    const nx = a * x + b * y + c * z
    const ny = d * x + e * y + f * z
    const nz = g * x + h * y + k * z
    const inv = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
    normal[j] = nx * inv
    normal[j + 1] = ny * inv
    normal[j + 2] = nz * inv
  }
}
