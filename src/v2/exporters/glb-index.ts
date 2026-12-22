import { BufferAttribute, BufferGeometry, Vector3 } from 'three'

/** GLTFExporter temporarily replaces a non-unit normal attribute on
 * shared geometry. Give it a detached copy only for the affected meshes,
 * using the same tolerance and zero-vector fallback as the glTF writer. */
export function normalizeExportNormals(geometry: BufferGeometry) {
  const source = geometry.attributes.normal
  if (!source) return
  const v = new Vector3()
  for (let i = 0; i < source.count; i++) {
    if (Math.abs(v.fromBufferAttribute(source, i).length() - 1) <= .0005) continue
    const copy = geometry.clone()
    const normal = copy.attributes.normal
    for (let j = 0; j < source.count; j++) {
      v.fromBufferAttribute(source, j)
      if (!Number.isFinite(v.lengthSq())) throw new Error('模型包含无效的顶点法线。')
      if (v.lengthSq() === 0) v.set(1, 0, 0)
      else v.normalize()
      normal.setXYZ(j, v.x, v.y, v.z)
    }
    return copy
  }
}

/** Weld only fully identical vertex records in static, flat arrays. A component
 * mismatch (hard edge, UV seam, vertex colour, etc.) always keeps both vertices.
 * The new index has the same primitive order and material group offsets. */
export function indexStaticGeometry(source: BufferGeometry) {
  const count = source.attributes.position?.count
  if (!count || count < 48 || !source.attributes.normal || Object.keys(source.morphAttributes).length) return
  const fields = Object.entries(source.attributes)
  const streams: { name: string; size: number; words: Uint32Array }[] = []
  let width = 0
  for (const [name, attr] of fields) {
    if (!(attr instanceof BufferAttribute) || attr.count !== count || !(attr.array instanceof Float32Array)
      || attr.normalized || 'isInstancedBufferAttribute' in attr || name.startsWith('skin')) return
    const { array, itemSize } = attr
    streams.push({ name, size: itemSize, words: new Uint32Array(array.buffer, array.byteOffset, array.length) })
    width += array.BYTES_PER_ELEMENT * itemSize
  }

  // Open addressing avoids allocating millions of per-vertex strings.
  const table = new Uint32Array(2 ** Math.ceil(Math.log2(count * 1.5)))
  const sourceAt = new Uint32Array(count), targetOf = new Uint32Array(count)
  let unique = 0
  function same(a: number, b: number) {
    for (const { size, words } of streams) {
      for (let j = 0; j < size; j++) if (words[a * size + j] !== words[b * size + j]) return false
    }
    return true
  }
  for (let i = 0; i < count; i++) {
    let hash = 2166136261
    for (const { size, words } of streams) {
      for (let j = i * size; j < (i + 1) * size; j++) hash = Math.imul(hash ^ words[j], 16777619)
    }
    let slot = (hash ^ (hash >>> 16)) & (table.length - 1)
    while (table[slot] && !same(sourceAt[table[slot] - 1], i)) slot = (slot + 1) & (table.length - 1)
    if (!table[slot]) {
      sourceAt[unique] = i
      table[slot] = ++unique
    }
    targetOf[i] = table[slot] - 1
  }
  const old = source.index
  const Index = unique <= 65535 ? Uint16Array : Uint32Array
  const n = old?.count ?? count
  if ((count - unique) * width + (old?.array.byteLength ?? 0) <= n * Index.BYTES_PER_ELEMENT) return
  const geometry = new BufferGeometry()
  for (const { name, size, words } of streams) {
    const dst = new Uint32Array(unique * size)
    for (let i = 0; i < unique; i++) {
      const start = size * sourceAt[i]
      for (let j = 0; j < size; j++) dst[i * size + j] = words[start + j]
    }
    geometry.setAttribute(name, new BufferAttribute(new Float32Array(dst.buffer), size))
  }
  const index = new Index(n)
  for (let i = 0; i < n; i++) index[i] = targetOf[old ? old.getX(i) : i]
  geometry.setIndex(new BufferAttribute(index, 1))
  for (const group of source.groups) geometry.addGroup(group.start, group.count, group.materialIndex)
  geometry.setDrawRange(source.drawRange.start, source.drawRange.count)
  return geometry
}
