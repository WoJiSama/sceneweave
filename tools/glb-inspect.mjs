/** Physical byte accounting for a local GLB. Count a shared buffer range
 * once, including Meshopt payloads. There is no decoded fallback in the BIN. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

async function inspect(path) {
  const bytes = await readFile(path)
  if (bytes.toString('ascii', 0, 4) !== 'glTF' || bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length) throw new Error('Invalid GLB 2.0 container')
  const json = bytes.readUInt32LE(12)
  const doc = JSON.parse(bytes.toString('utf8', 20, 20 + json))
  const data = bytes.subarray(28 + json)
  const tags = new Map()
  const tag = (index, label) => {
    if (index != null) tags.set(doc.accessors[index].bufferView, label)
  }
  for (const mesh of doc.meshes ?? []) for (const primitive of mesh.primitives) {
    for (const [key, i] of Object.entries(primitive.attributes)) tag(i, key)
    tag(primitive.indices, 'indices')
  }
  for (const node of doc.nodes ?? []) {
    const instances = node.extensions?.EXT_mesh_gpu_instancing?.attributes
    for (const i of Object.values(instances ?? {})) tag(i, 'instances')
  }
  for (const image of doc.images ?? []) tags.set(image.bufferView, 'images')

  const spans = (doc.bufferViews ?? []).map((view, i) => {
    const source = view.extensions?.EXT_meshopt_compression ?? view.extensions?.KHR_meshopt_compression ?? view
    const start = source.byteOffset ?? 0, end = start + source.byteLength
    if (source.buffer !== 0 || start < 0 || end > data.length || end < start) throw new Error('Invalid GLB offset')
    return { start, end, label: tags.get(i) ?? 'other' }
  }).sort((a, b) => a.start - b.start || b.end - a.end)
  const groups = {}, seen = new Map()
  let next = 0, stored = 0
  for (const { start, end, label } of spans) {
    if (end <= next) continue
    const raw = data.subarray(Math.max(start, next), end)
    next = end
    stored += raw.length
    const stats = groups[label] ??= { streams: 0, bytes: 0, unique: 0, uniqueBytes: 0 }
    stats.streams++
    stats.bytes += raw.length
    const hash = label + '/' + createHash('sha256').update(raw).digest('hex')
    if (!seen.get(hash)?.equals(raw)) {
      seen.set(hash, raw)
      stats.unique++
      stats.uniqueBytes += raw.length
    }
  }
  return { file: basename(path), bytes: bytes.length, json, headerAndPadding: bytes.length - stored - json,
    nodes: doc.nodes?.length ?? 0, meshes: doc.meshes?.length ?? 0, required: doc.extensionsRequired ?? [], groups }
}

if (!process.argv[2]) throw new Error('Usage: node tools/glb-inspect.mjs file.glb [more.glb ...]')
for (const path of process.argv.slice(2)) console.log(JSON.stringify(await inspect(path)))
