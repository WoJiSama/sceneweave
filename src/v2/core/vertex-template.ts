/** Prepare a point-wise deformation for repeated XYZ triples. Meshes with
 * face and texture seams must keep every corner in the original order.
 * Only point-dependent attributes may be expanded this way. In particular
 * a hard edge can have different face normals at the same position. */
export function prepareVertexDeformation(source: Float32Array) {
  if (source.length % 3) throw new RangeError('Expected packed XYZ coordinates')
  const bits = new Uint32Array(source.buffer, source.byteOffset, source.length)
  const offsets = new Map<string, number>()
  const repeats: number[] = []
  for (let i = 0; i < bits.length; i += 3) {
    // No rounding or tolerance. Even signed zeros stay distinct.
    const key = `${bits[i]}/${bits[i + 1]}/${bits[i + 2]}`
    const first = offsets.get(key)
    if (first === undefined) offsets.set(key, i)
    else repeats.push(i, first)
  }
  const unique = Uint32Array.from(offsets.values())
  const copies = Uint32Array.from(repeats)
  return (positions: Float32Array, colors: Float32Array,
    write: (i: number, x: number, y: number, z: number) => void) => {
    for (let j = 0; j < unique.length; j++) {
      const i = unique[j]
      write(i, source[i], source[i + 1], source[i + 2])
    }
    for (let j = 0; j < copies.length; j += 2) {
      const i = copies[j], first = copies[j + 1]
      positions[i] = positions[first]
      positions[i + 1] = positions[first + 1]
      positions[i + 2] = positions[first + 2]
      colors[i] = colors[first]
      colors[i + 1] = colors[first + 1]
      colors[i + 2] = colors[first + 2]
    }
  }
}
