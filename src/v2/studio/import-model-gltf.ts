import { ARCHIVE_LIMITS, assertSafeJsonKeys } from '@sceneweave/core'
import { z } from 'zod'
import { decodeModelTexture, inspectModelTexture, modelTextureMime } from './import-model-image.js'

const maxEntries = 4096
const maxTriangles = 250_000
const maxVertices = 3 * maxTriangles
const maxComponents = 12_000_000
const int = z.number().int().nonnegative()
const offset = int.max(ARCHIVE_LIMITS.imageBytes).optional()
const parts = <T extends z.ZodType>(item: T) => z.array(item).max(maxEntries)
const vector = (size: number) => z.array(z.number()).length(size).optional()
const componentSize = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 } as const
const vectorSize = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as const
const imageMime = z.enum(['image/png', 'image/jpeg', 'image/webp'])
const webpExtension = 'EXT_texture_webp'
const gltfTexture = z.looseObject({ source: int.optional(), sampler: int.optional(),
  extensions: z.looseObject({ EXT_texture_webp: z.object({ source: int }).optional() }).optional() })
const triangle = z.looseObject({ attributes: z.record(z.string(), int), indices: int.optional(), material: int.optional(),
  mode: z.literal(4).optional(), targets: z.never().optional() })
const gltfSchema = z.looseObject({
  asset: z.looseObject({ version: z.literal('2.0'), minVersion: z.literal('2.0').optional() }),
  buffers: parts(z.looseObject({ uri: z.string(), byteLength: int.positive().max(ARCHIVE_LIMITS.imageBytes) })).min(1),
  bufferViews: parts(z.looseObject({ buffer: int, byteOffset: offset, byteLength: int.positive().max(ARCHIVE_LIMITS.imageBytes),
    byteStride: int.min(4).max(252).multipleOf(4).optional() })).min(1),
  accessors: parts(z.looseObject({ bufferView: int, byteOffset: offset, normalized: z.boolean().optional(),
    count: int.positive().max(maxVertices), componentType: z.literal([5120, 5121, 5122, 5123, 5125, 5126]),
    type: z.enum(['SCALAR', 'VEC2', 'VEC3', 'VEC4']), sparse: z.never().optional() })).min(1),
  meshes: parts(z.looseObject({ primitives: parts(triangle).min(1), weights: z.never().optional() })).min(1),
  nodes: parts(z.looseObject({ children: parts(int).optional(), mesh: int.optional(), skin: z.never().optional(),
    camera: z.never().optional(), weights: z.never().optional(), matrix: vector(16), translation: vector(3), rotation: vector(4), scale: vector(3) })).min(1),
  scene: int.optional(),
  scenes: parts(z.looseObject({ nodes: parts(int).optional() })).min(1),
  images: parts(z.looseObject({ uri: z.string().optional(), bufferView: int.optional(), mimeType: imageMime.optional() })).optional(),
  textures: parts(gltfTexture).optional(),
  samplers: parts(z.looseObject({})).optional(),
  materials: parts(z.looseObject({})).optional(),
  animations: z.array(z.never()).optional(),
  skins: z.array(z.never()).optional(),
  cameras: z.array(z.never()).optional(),
  extensionsUsed: parts(z.string()).optional(),
  extensionsRequired: parts(z.string()).optional(),
})

type Gltf = z.infer<typeof gltfSchema>
type ReadSidecar = (uri: string) => { name: string; bytes: Uint8Array<ArrayBuffer> }

const supportedExtensions = new Set([
  webpExtension,
  'KHR_texture_transform', 'KHR_materials_unlit', 'KHR_materials_clearcoat', 'KHR_materials_emissive_strength',
  'KHR_materials_ior', 'KHR_materials_iridescence', 'KHR_materials_sheen', 'KHR_materials_specular',
  'KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_anisotropy', 'KHR_materials_dispersion',
])

function invalidModel(): never { throw new Error('glTF 文件结构或网格数据无效。') }
function modelLimit(): never { throw new Error('模型的网格或贴图超过导入上限。') }

function jsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function checkContent(model: Gltf): void {
  function extension(name: string) {
    if (!supportedExtensions.has(name)) throw new Error('glTF 包含不支持的扩展 ' + name + '。')
  }
  for (const name of [...(model.extensionsUsed ?? []), ...(model.extensionsRequired ?? [])]) extension(name)
  const pending: unknown[] = [model]
  while (pending.length) {
    const value = pending.pop()
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item)
    } else if (jsonObject(value)) {
      delete value.extras
      if (value.extensions !== undefined) {
        if (!jsonObject(value.extensions)) invalidModel()
        Object.keys(value.extensions).forEach(extension)
      }
      for (const child of Object.values(value)) pending.push(child)
    }
  }
  for (const texture of model.textures ?? []) {
    const source = texture.source, webp = texture.extensions?.EXT_texture_webp?.source
    if ((source === undefined && webp === undefined) || (source !== undefined && !model.images?.[source])
      || (webp !== undefined && !model.images?.[webp]) || (texture.sampler !== undefined && !model.samplers?.[texture.sampler])) invalidModel()
  }
  for (const material of model.materials ?? []) {
    const objects = [material]
    while (objects.length) for (const [key, value] of Object.entries(objects.pop()!)) {
      if (key.endsWith('Texture') && (!jsonObject(value) || typeof value.index !== 'number' || !model.textures?.[value.index])) invalidModel()
      if (jsonObject(value)) objects.push(value)
    }
  }
}

function parseDataUrl(uri: string, mimes: readonly string[]) {
  const comma = uri.indexOf(',')
  const header = uri.slice(0, comma)
  const mimeType = mimes.find(mime => header === 'data:' + mime + ';base64')
  if (comma < 0 || mimeType === undefined) throw new Error('请将 glTF 缓冲区和贴图内嵌为 Base64，或把 .gltf 和相关文件一起打包为 ZIP。')
  const encoded = uri.slice(comma + 1)
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  if (!encoded.length || encoded.length % 4 || /[^A-Za-z0-9+/]/.test(encoded.slice(0, encoded.length - padding))) invalidModel()
  const size = encoded.length * 3 / 4 - padding
  if (size > ARCHIVE_LIMITS.imageBytes) modelLimit()
  const bytes = new Uint8Array(size)
  const chunkChars = 16 * 1024
  let written = 0
  for (let at = 0; at < encoded.length; at += chunkChars) {
    const decoded = atob(encoded.slice(at, at + chunkChars))
    for (let i = 0; i < decoded.length; i++) bytes[written++] = decoded.charCodeAt(i)
  }
  return { mimeType, bytes }
}

function validateGeometry(model: Gltf, views: Uint8Array[]): void {
  let componentCount = 0
  const accessors = model.accessors.map(accessor => {
    const view = views[accessor.bufferView]
    if (!view) invalidModel()
    const componentBytes = componentSize[accessor.componentType], size = vectorSize[accessor.type]
    const start = accessor.byteOffset ?? 0, elementBytes = size * componentBytes
    const definition = model.bufferViews[accessor.bufferView]
    const stride = definition.byteStride ?? elementBytes
    if (start % componentBytes || ((definition.byteOffset ?? 0) + start) % componentBytes || stride < elementBytes || stride % componentBytes
      || start + (accessor.count - 1) * stride + elementBytes > view.byteLength) invalidModel()
    componentCount += accessor.count * size
    if (componentCount > maxComponents) modelLimit()
    const data = new DataView(view.buffer, view.byteOffset, view.byteLength)
    const position = (element: number, axis = 0) => start + stride * element + componentBytes * axis
    const index = (element: number) => componentBytes === 4 ? data.getUint32(position(element), true)
      : componentBytes === 2 ? data.getUint16(position(element), true) : data.getUint8(position(element))
    if (accessor.componentType === 5126) {
      if (accessor.normalized) invalidModel()
      const min = Array<number>(size).fill(Infinity), max = Array<number>(size).fill(-Infinity)
      for (let i = 0; i < accessor.count; i++) for (let j = 0; j < size; j++) {
        const value = data.getFloat32(position(i, j), true)
        if (!Number.isFinite(value)) invalidModel()
        min[j] = Math.min(min[j], value)
        max[j] = Math.max(max[j], value)
      }
      accessor.min = min
      accessor.max = max
    }
    return { accessor, index }
  })
  let total = 0
  const meshTriangles = model.meshes.map(mesh => mesh.primitives.reduce((count, primitive) => {
    const positions = accessors[primitive.attributes.POSITION]?.accessor
    if (positions?.type !== 'VEC3' || positions.componentType !== 5126 || (primitive.material !== undefined && !model.materials?.[primitive.material])) invalidModel()
    if (Object.values(primitive.attributes).some(index => accessors[index]?.accessor.count !== positions.count)) invalidModel()
    const indices = primitive.indices !== undefined ? accessors[primitive.indices] : undefined
    if (primitive.indices !== undefined && (!indices || indices.accessor.type !== 'SCALAR' || indices.accessor.normalized
      || ![5121, 5123, 5125].includes(indices.accessor.componentType))) invalidModel()
    const vertices = indices?.accessor.count ?? positions.count
    if (vertices % 3) invalidModel()
    total += vertices / 3
    if (total > maxTriangles) modelLimit()
    if (indices) for (let i = 0; i < vertices; i++) if (indices.index(i) >= positions.count) invalidModel()
    return count + vertices / 3
  }, 0))

  const parents = new Set<number>()
  for (const node of model.nodes) {
    if (node.matrix && (node.translation || node.rotation || node.scale)) invalidModel()
    for (const child of node.children ?? []) {
      if (!model.nodes[child] || parents.has(child)) invalidModel()
      parents.add(child)
    }
  }
  const cached = new Map<number, number>()
  const active = new Set<number>()
  function countNode(index: number, depth: number): number {
    const node = model.nodes[index]
    if (!node || active.has(index) || depth > 128 || (node.mesh !== undefined && meshTriangles[node.mesh] === undefined)) invalidModel()
    const known = cached.get(index)
    if (known !== undefined) return known
    active.add(index)
    let count = node.mesh !== undefined ? meshTriangles[node.mesh] : 0
    for (const child of node.children ?? []) count += countNode(child, depth + 1)
    active.delete(index)
    if (count > maxTriangles) modelLimit()
    cached.set(index, count)
    return count
  }
  const perScene = model.scenes.map(scene => {
    const roots = scene.nodes ?? []
    if (new Set(roots).size !== roots.length || roots.some(index => parents.has(index))) invalidModel()
    const count = roots.reduce((sum, index) => sum + countNode(index, 0), 0)
    if (count > maxTriangles) modelLimit()
    return count
  })
  for (let i = 0; i < model.nodes.length; i++) countNode(i, 0)
  if (!perScene[model.scene ?? 0]) invalidModel()
}

const alignedLength = (length: number) => Math.ceil(length / 4) * 4

function normalizeTextureSources(model: Gltf) {
  let usesWebp = false, requiresWebp = false
  for (const texture of model.textures ?? []) {
    const { source } = texture
    const webp = texture.extensions?.EXT_texture_webp
    if (webp) {
      if (model.images![webp.source].mimeType !== 'image/webp'
        || (source !== undefined && model.images![source].mimeType === 'image/webp')) invalidModel()
    } else if (source !== undefined && model.images![source].mimeType === 'image/webp') {
      texture.extensions = { ...texture.extensions, EXT_texture_webp: { source } }
      delete texture.source
    }
    if (!texture.extensions?.EXT_texture_webp) continue
    usesWebp = true
    if (texture.source === undefined) requiresWebp = true
  }
  if (usesWebp && !model.extensionsUsed?.includes(webpExtension)) model.extensionsUsed = [...model.extensionsUsed ?? [], webpExtension]
  if (requiresWebp && !model.extensionsRequired?.includes(webpExtension)) model.extensionsRequired = [...model.extensionsRequired ?? [], webpExtension]
}

export async function packEmbeddedGltf(text: string, readSidecar?: ReadSidecar): Promise<ArrayBuffer> {
  let source: unknown
  try {
    source = JSON.parse(text)
    assertSafeJsonKeys(source)
  } catch {
    invalidModel()
  }
  const parsed = gltfSchema.safeParse(source)
  if (!parsed.success) throw new Error('请选择包含静态三角网格的 glTF 2.0 文件。骨骼、动画、形变和压缩网格不受支持。')
  const model = parsed.data
  checkContent(model)
  const chunks: { offset: number; bytes: Uint8Array<ArrayBuffer> }[] = []
  let size = 0
  function append(bytes: Uint8Array<ArrayBuffer>) {
    const offset = alignedLength(size)
    size = offset + bytes.byteLength
    if (size > ARCHIVE_LIMITS.imageBytes) modelLimit()
    const chunk = { offset, bytes }
    chunks.push(chunk)
    return chunk
  }
  const buffers = model.buffers.map(({ uri, byteLength }) => {
    const sidecar = readSidecar && !uri.startsWith('data:') ? readSidecar(uri) : undefined
    if (sidecar && !/\.bin$/i.test(sidecar.name)) throw new Error(`glTF 缓冲区「${sidecar.name}」应为 .bin 文件。`)
    const { bytes } = sidecar ?? parseDataUrl(uri, ['application/octet-stream', 'application/gltf-buffer', ''])
    if (bytes.byteLength !== byteLength) {
      if (sidecar) throw new Error(`缓冲区「${sidecar.name}」的大小和 .gltf 声明不一致。请从同一模型导出并重新打包。`)
      invalidModel()
    }
    return append(bytes)
  })
  const views = model.bufferViews.map(view => {
    const source = buffers[view.buffer], start = view.byteOffset ?? 0, end = start + view.byteLength
    if (!source || end > source.bytes.length) invalidModel()
    view.buffer = 0
    view.byteOffset = source.offset + start
    return source.bytes.subarray(start, end)
  })
  validateGeometry(model, views)
  let imagePixels = 0
  for (const [index, image] of (model.images ?? []).entries()) {
    if ((image.uri === undefined) === (image.bufferView === undefined)) invalidModel()
    const sidecar = image.uri !== undefined && readSidecar && !image.uri.startsWith('data:') ? readSidecar(image.uri) : undefined
    const inline = image.uri !== undefined && !sidecar ? parseDataUrl(image.uri, imageMime.options) : undefined
    const data = sidecar?.bytes ?? inline?.bytes ?? views[image.bufferView!]
    if (!data) invalidModel()
    const label = sidecar ? `「${sidecar.name}」` : `第 ${index + 1} 张`
    const expected = sidecar ? modelTextureMime(sidecar.name) : inline?.mimeType ?? image.mimeType
    const header = inspectModelTexture(data, label, expected, image.mimeType)
    imagePixels += header.width * header.height
    if (imagePixels > ARCHIVE_LIMITS.imagePixels) modelLimit()
    const bitmap = await decodeModelTexture(data, label, header)
    bitmap.close()
    if (image.uri !== undefined) {
      const chunk = append(data)
      image.bufferView = model.bufferViews.length
      model.bufferViews.push({ buffer: 0, byteOffset: chunk.offset, byteLength: chunk.bytes.byteLength })
      delete image.uri
    }
    image.mimeType = header.mimeType
  }
  normalizeTextureSources(model)
  const document = { ...model, buffers: [{ byteLength: size }] }
  const json = new TextEncoder().encode(JSON.stringify(document))
  const jsonLength = alignedLength(json.byteLength), binLength = alignedLength(size)
  const total = 28 + jsonLength + binLength
  if (total > ARCHIVE_LIMITS.imageBytes) modelLimit()
  const result = new ArrayBuffer(total)
  const header = new DataView(result), bytes = new Uint8Array(result)
  header.setUint32(0, 0x46546c67, true)
  header.setUint32(4, 2, true)
  header.setUint32(8, total, true)
  header.setUint32(12, jsonLength, true)
  header.setUint32(16, 0x4e4f534a, true)
  bytes.fill(0x20, 20, 20 + jsonLength)
  bytes.set(json, 20)
  header.setUint32(20 + jsonLength, binLength, true)
  header.setUint32(24 + jsonLength, 0x004e4942, true)
  for (const chunk of chunks) bytes.set(chunk.bytes, 28 + jsonLength + chunk.offset)
  return result
}
