import type { StaticGlbOptions } from './glb-plugin.js'

type Slots = Record<string, number>
type View = { buffer: number; byteOffset: number; byteLength: number; byteStride?: number; target?: number; extensions?: object }
type Accessor = { bufferView: number; componentType: number; type: string; count: number; min?: number[]; max?: number[]; normalized?: boolean }
type Primitive = { attributes: Slots; targets?: Slots[]; indices?: number; material?: number; mode?: number; extras?: unknown }
interface StaticDocument {
  buffers: { byteLength: number; extensions?: object }[]
  bufferViews: View[]
  accessors: Accessor[]
  images?: { bufferView: number }[]
  samplers?: object[]
  textures?: { sampler?: number; source?: number; extensions?: { EXT_texture_webp?: { source: number } } }[]
  materials?: { extras?: unknown }[]
  meshes: { primitives: Primitive[] }[]
  nodes: { mesh?: number; extras?: { weldedTerrain?: boolean }; extensions?: { EXT_mesh_gpu_instancing?: { attributes: Slots } } }[]
  skins?: { inverseBindMatrices?: number }[]
  extensionsUsed?: string[]
  extensionsRequired?: string[]
}

// Return the old-to-new index map. All other JSON properties stay on the
// records, so a different sampler, morph target, UV transform, etc. stays distinct.
function unique<T>(records: T[] = []) {
  const known = new Map<string, number>()
  const ids = records.map(record => {
    const key = JSON.stringify(record)
    let id = known.get(key)
    if (id === undefined) {
      id = known.size
      known.set(key, id)
      records[id] = record
    }
    return id
  })
  records.length = known.size
  return ids
}

function remapMaterials(doc: StaticDocument) {
  const images = unique(doc.images), samplers = unique(doc.samplers)
  for (const texture of doc.textures ?? []) {
    if (texture.sampler !== undefined) texture.sampler = samplers[texture.sampler]
    if (texture.source !== undefined) texture.source = images[texture.source]
    const webp = texture.extensions?.EXT_texture_webp
    if (webp) webp.source = images[webp.source]
  }
  const textures = unique(doc.textures)
  function update(record: object) {
    for (const [key, value] of Object.entries(record)) {
      if (typeof value !== 'object' || !value) continue
      if (key.endsWith('Texture') && Number.isInteger(value.index)) value.index = textures[value.index]
      else update(value)
    }
  }
  for (const material of doc.materials ?? []) {
    delete material.extras
    update(material)
  }
  return unique(doc.materials)
}

function remapMeshes(doc: StaticDocument) {
  const materials = remapMaterials(doc), accessors = unique(doc.accessors)
  const semantics = new Map<number, string>()
  function use(id: number, kind: string) {
    const next = accessors[id]
    const existing = semantics.get(next)
    semantics.set(next, existing === undefined || existing === kind ? kind : 'shared')
    return next
  }
  for (const mesh of doc.meshes) for (const prim of mesh.primitives) {
    delete prim.extras
    if (prim.material !== undefined) prim.material = materials[prim.material]
    if (prim.indices !== undefined) prim.indices = use(prim.indices, prim.mode === 4 ? 'triangles' : 'indices')
    for (const key of Object.keys(prim.attributes)) prim.attributes[key] = use(prim.attributes[key], key)
    for (const target of prim.targets ?? []) for (const key of Object.keys(target)) target[key] = use(target[key], 'morph')
  }
  const meshes = unique(doc.meshes)
  for (const node of doc.nodes) {
    if (node.mesh !== undefined) node.mesh = meshes[node.mesh]
    if (node.mesh !== undefined && node.extras?.weldedTerrain) {
      for (const primitive of doc.meshes[node.mesh].primitives) semantics.set(primitive.attributes.POSITION, 'shared')
    }
    delete node.extras
    const slots = node.extensions?.EXT_mesh_gpu_instancing?.attributes
    if (slots) for (const key of Object.keys(slots)) slots[key] = use(slots[key], 'instance')
  }
  for (const skin of doc.skins ?? []) {
    if (skin.inverseBindMatrices !== undefined) skin.inverseBindMatrices = use(skin.inverseBindMatrices, 'skin')
  }
  return semantics
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sharedViews(doc: StaticDocument, binary: Uint8Array) {
  const views: View[] = [], chunks: Uint8Array[] = []
  const seen = new Map<string, number[]>()
  // Three emits one tightly packed stream per accessor and one per encoded
  // image. Hashing only finds candidates. Full bytes and layout must agree.
  for (const item of [...doc.accessors, ...(doc.images ?? [])]) {
    const view = doc.bufferViews[item.bufferView]
    const bytes = binary.subarray(view.byteOffset, view.byteOffset + view.byteLength)
    let hash = 2166136261
    for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 16777619)
    const key = [view.target, view.byteStride, view.byteLength, hash].join('/')
    const ids = seen.get(key) ?? []
    const match = ids.find(id => sameBytes(chunks[id], bytes))
    if (match !== undefined) item.bufferView = match
    else {
      item.bufferView = views.length
      ids.push(views.length)
      views.push(view)
      chunks.push(bytes)
      seen.set(key, ids)
    }
  }
  doc.bufferViews = views
  return chunks
}

function align(n: number) { return Math.ceil(n / 4) * 4 }

type Encoder = typeof import('meshoptimizer/encoder').MeshoptEncoder

function quantizeColors(floats: Float32Array, count: number, size: number) {
  const colors = new Uint8Array(count * 4)
  for (let i = 0; i < count; i++) for (let k = 0; k < size; k++) {
    const value = floats[i * size + k]
    if (!(value >= 0 && value <= 1)) return
    colors[i * 4 + k] = Math.round(value * 255)
  }
  return colors
}

function encodeStream(encoder: Encoder, view: View, bytes: Uint8Array, a: Accessor, kind: string | undefined, masked: boolean) {
  const index = view.target === 34963
  const { count } = a
  const mode = !index ? 'ATTRIBUTES' : kind === 'triangles' && count % 3 === 0 ? 'TRIANGLES' : 'INDICES'
  let stride = view.byteStride ?? bytes.length / count
  if (index) stride = a.componentType === 5125 ? 4 : a.componentType === 5123 ? 2 : 0
  if (!stride || stride > 256 || (!index && stride % 4) || bytes.length !== align(stride * count)) return
  let data = bytes.subarray(0, stride * count)
  let filter: string | undefined
  let quantizedColor = false
  if (a.componentType === 5126) {
    const floats = new Float32Array(data.buffer, data.byteOffset, data.length / 4)
    if (kind === 'NORMAL' && stride === 12) {
      const xyzw = new Float32Array(count * 4)
      for (let j = 0; j < count; j++) {
        for (let k = 0; k < 3; k++) xyzw[j * 4 + k] = floats[j * 3 + k]
      }
      data = encoder.encodeFilterOct(xyzw, count, 4, 8)
      filter = 'OCTAHEDRAL'
      stride = 4
    } else if (kind === 'COLOR_0' && (stride === 12 || stride === 16)
      && a.min?.every(x => x >= 0) && a.max?.every(x => x <= 1)) {
      const colors = quantizeColors(floats, count, stride / 4)
      if (colors) {
        data = colors
        stride = 4
        quantizedColor = true
      }
    } else if (kind?.startsWith('TEXCOORD_') || (kind === 'POSITION' && !masked && stride === 12)) {
      // A player cut and its opaque cover must agree exactly. Preserve
      // every position bit whenever the export was subject to masking.
      filter = 'EXPONENTIAL'
      data = encoder.encodeFilterExp(floats, count, stride, kind === 'POSITION' ? 20 : 17, 'SharedComponent')
    }
  }
  const encoded = encoder.encodeGltfBuffer(data, count, stride, mode)
  if (encoded.length + 150 >= bytes.length) return // account for the JSON extension
  if (filter === 'OCTAHEDRAL' || quantizedColor) {
    a.componentType = quantizedColor ? 5121 : 5120
    a.normalized = true
  }
  if (kind === 'POSITION' && filter === 'EXPONENTIAL') {
    // Decoded glTF bounds use the signed 24-bit mantissa and 8-bit exponent.
    const words = new Int32Array(data.buffer, data.byteOffset, data.byteLength / 4)
    a.min = [Infinity, Infinity, Infinity]
    a.max = [-Infinity, -Infinity, -Infinity]
    for (let j = 0; j < words.length; j++) {
      const value = ((words[j] << 8) >> 8) * 2 ** (words[j] >> 24)
      a.min[j % 3] = Math.min(a.min[j % 3], value)
      a.max[j % 3] = Math.max(a.max[j % 3], value)
    }
  } else if (kind !== 'POSITION' && kind !== 'shared' && kind !== 'morph') {
    delete a.min
    delete a.max
  }
  return { encoded, count, mode, filter, stride }
}

async function compress(doc: StaticDocument, chunks: Uint8Array[], semantics: Map<number, string>, masked: boolean) {
  const { MeshoptEncoder: encoder } = await import('meshoptimizer/encoder')
  if (!encoder.supported) throw new Error('此浏览器不支持 Meshopt，请使用兼容 GLB 导出。')
  await encoder.ready
  const extension = 'EXT_meshopt_compression'
  function requireExtension(id: string) {
    for (const list of [doc.extensionsUsed ??= [], doc.extensionsRequired ??= []]) if (!list.includes(id)) list.push(id)
  }
  // An identical range can have several accessor layouts. Leave those alone.
  const ids = new Map<number, number>()
  doc.accessors.forEach((a, id) => ids.set(a.bufferView, ids.has(a.bufferView) ? -1 : id))
  let offset = 0, fallback = 0
  for (let i = 0; i < chunks.length; i++) {
    const view = doc.bufferViews[i]
    const id = ids.get(i) ?? -1
    const stream = id >= 0 && chunks[i].length >= 256
      ? encodeStream(encoder, view, chunks[i], doc.accessors[id], semantics.get(id), masked) : undefined
    if (stream) {
      const { encoded, count, mode, filter, stride } = stream
      if (filter === 'OCTAHEDRAL') requireExtension('KHR_mesh_quantization')
      if (view.byteStride) view.byteStride = stride
      // The parent view describes decoded data. A URI-less virtual buffer
      // reserves that address space without duplicating bytes in the BIN.
      view.buffer = 1
      view.byteOffset = fallback
      view.byteLength = stride * count
      view.extensions = { [extension]: { buffer: 0, byteOffset: offset, byteLength: encoded.length,
        byteStride: stride, count, mode, filter } }
      chunks[i] = encoded
      fallback += align(view.byteLength)
    }
    offset += align(chunks[i].length)
  }
  if (fallback) {
    requireExtension(extension)
    doc.buffers.push({ byteLength: fallback, extensions: { [extension]: { fallback: true } } })
  }
}

function writeGlb(doc: StaticDocument, chunks: Uint8Array[]) {
  let total = 0
  for (const [i, chunk] of chunks.entries()) {
    const view = doc.bufferViews[i]
    if (view.buffer === 0) view.byteOffset = total
    total += align(chunk.length)
  }
  doc.buffers[0].byteLength = total
  const json = new TextEncoder().encode(JSON.stringify(doc))
  const length = align(json.length)
  const bytes = new Uint8Array(28 + length + total)
  const header = new DataView(bytes.buffer)
  header.setUint32(0, 0x46546c67, true)
  header.setUint32(4, 2, true)
  header.setUint32(8, bytes.length, true)
  header.setUint32(12, length, true)
  header.setUint32(16, 0x4e4f534a, true)
  bytes.set(json, 20)
  bytes.fill(32, 20 + json.length, 20 + length)
  header.setUint32(20 + length, total, true)
  header.setUint32(24 + length, 0x004e4942, true)
  let offset = 28 + length
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += align(chunk.length)
  }
  return bytes
}

/** Only accepts Three's static export from the current filtered clone.
 * No original document, external URI or pre-redaction buffer enters the pool. */
export async function packStaticGlb(glb: ArrayBuffer, options: StaticGlbOptions) {
  const length = new DataView(glb).getUint32(12, true)
  const doc: StaticDocument = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, length)))
  if (!doc.meshes?.length || !doc.bufferViews?.length) return new Uint8Array(glb)
  const chunks = sharedViews(doc, new Uint8Array(glb, 28 + length))
  const semantics = remapMeshes(doc)
  if (options.compact) await compress(doc, chunks, semantics, !!options.playerMasks?.length)
  return writeGlb(doc, chunks)
}
