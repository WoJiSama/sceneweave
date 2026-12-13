import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspectImageBytes } from '@sceneweave/core'
import { strToU8, Zip, ZipPassThrough, zipSync, type Zippable } from 'fflate'
import { convertStaticModel, measureStaticModel } from './import-model.js'

afterEach(() => vi.unstubAllGlobals())

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4m+n9HwAGCQKB2IKg4gAAAABJRU5ErkJggg=='
const webp = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQy1rWsv+BiOh/AAA='
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AWf/Z'
const binaryData = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0))

function gltfFixture() {
  const vertices = new Float32Array([0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 1])
  return {
    asset: { version: '2.0' },
    buffers: [
      { uri: 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...new Uint8Array(vertices.buffer))), byteLength: 60 },
      { uri: 'data:application/gltf-buffer;base64,AAEC', byteLength: 3 },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }, { buffer: 1, byteOffset: 0, byteLength: 3 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 2, componentType: 5121, count: 3, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0.7, 0.2, 1], roughnessFactor: 0.8 } }],
    nodes: [{ name: 'triangle', mesh: 0, translation: [2, 0, 1] }],
    scenes: [{ nodes: [0] }],
  }
}

function gltfFile(value: unknown) {
  return new File([JSON.stringify(value)], 'embedded.gltf', { type: 'model/gltf+json' })
}

function bufferedFixture() {
  const model = gltfFixture()
  const buffer = binaryData(model.buffers[0].uri.split(',')[1])
  model.buffers[0].uri = './buf.bin'
  return { model, buffer }
}

function zipFile(entries: Zippable) {
  return new File([new Uint8Array(zipSync(entries))], 'pack.ZIP', { type: 'application/zip' })
}

function useNodeFileReader() {
  vi.stubGlobal('FileReader', class {
    result: ArrayBuffer | null = null
    onloadend?: () => void
    readAsArrayBuffer(blob: Blob) {
      void blob.arrayBuffer().then(result => {
        this.result = result
        this.onloadend?.()
      })
    }
  })
}

function readGlb(result: ArrayBuffer) {
  const header = new DataView(result)
  expect([header.getUint32(0, true), header.getUint32(4, true), header.getUint32(8, true)]).toEqual([0x46546c67, 2, result.byteLength])
  const jsonLength = header.getUint32(12, true)
  expect(header.getUint32(16, true)).toBe(0x4e4f534a)
  expect(header.getUint32(24 + jsonLength, true)).toBe(0x004e4942)
  const model = JSON.parse(new TextDecoder().decode(new Uint8Array(result, 20, jsonLength)))
  const binary = new Uint8Array(result, 28 + jsonLength)
  return { model, binary }
}

describe('static model conversion', () => {
  it('measures the whole scene including separate translated instances when sizing a token', async () => {
    const input = gltfFixture()
    input.nodes.push({ name: 'second', mesh: 0, translation: [-2, 0, 3] })
    input.scenes[0].nodes.push(1)
    const bytes = await convertStaticModel(gltfFile(input))
    expect(await measureStaticModel(bytes)).toEqual({ width: 7, height: 2, depth: 2 })
    await expect(measureStaticModel(bytes.slice(0, -4))).rejects.toThrow(/GLB/)
  })

  it('packs multiple embedded buffers and preserves the material and authored transform', async () => {
    const input = gltfFixture()
    const result = await convertStaticModel(gltfFile(input))
    const { model, binary } = readGlb(result)
    expect(model.buffers).toEqual([{ byteLength: 63 }])
    expect(model.bufferViews[2]).toMatchObject({ buffer: 0, byteOffset: 60, byteLength: 3 })
    expect(binary.subarray(60, 63)).toEqual(Uint8Array.of(0, 1, 2))
    expect(model.accessors[0]).toMatchObject({ min: [0, 0, 0], max: [3, 2, 0] })
    expect(model.materials).toEqual(input.materials)
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const parsed = await new GLTFLoader().parseAsync(result, '')
    expect(parsed.scene.children[0].position.toArray()).toEqual([2, 0, 1])
    expect(parsed.scene.children[0].name).toBe('triangle')
  })

  it.each(['data URI', 'buffer view'] as const)('keeps the PNG bitstream from a %s in the GLB', async placement => {
    const input = gltfFixture()
    const data = Uint8Array.from(atob(png), char => char.charCodeAt(0))
    const mimeType = 'image/png'
    let image: { mimeType: string; uri?: string; bufferView?: number }
    if (placement === 'buffer view') {
      input.buffers.push({ uri: 'data:application/octet-stream;base64,' + png, byteLength: data.length })
      input.bufferViews.push({ buffer: 2, byteOffset: 0, byteLength: data.length })
      image = { mimeType, bufferView: 3 }
    } else image = { mimeType, uri: 'data:image/png;base64,' + png }
    const close = vi.fn()
    const decode = vi.fn(async () => ({ width: 1, height: 1, close }))
    vi.stubGlobal('createImageBitmap', decode)
    const material = { pbrMetallicRoughness: { ...input.materials[0].pbrMetallicRoughness, baseColorTexture: { index: 0 } } }
    const result = await convertStaticModel(gltfFile({ ...input, images: [image], textures: [{ source: 0 }], materials: [material] }))
    const { model, binary } = readGlb(result)
    expect(decode).toHaveBeenCalledWith(expect.objectContaining({ size: data.byteLength, type: mimeType }))
    expect(close).toHaveBeenCalledOnce()
    expect(model.materials[0]).toEqual(material)
    expect(model.images[0]).toEqual({ bufferView: 3, mimeType })
    const view = model.bufferViews[model.images[0].bufferView]
    const embedded = binary.subarray(view.byteOffset, view.byteOffset + view.byteLength)
    expect(embedded).toEqual(data)
    expect(inspectImageBytes(embedded, false)).toMatchObject({ mimeType, width: 1, height: 1 })
  })

  it('rejects sidecars, a truncated accessor, invalid indices and unsupported compressed models', async () => {
    const fetch = vi.fn()
    const decode = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('createImageBitmap', decode)
    const source = gltfFixture()
    const externalBuffer = { ...source, buffers: [{ ...source.buffers[0], uri: 'sidecar.bin' }, source.buffers[1]] }
    const externalImage = { ...source, images: [{ uri: 'https://example.invalid/sidecar.png' }] }
    await expect(convertStaticModel(gltfFile(externalBuffer))).rejects.toThrow(/内嵌/)
    await expect(convertStaticModel(gltfFile(externalImage))).rejects.toThrow(/内嵌/)
    const broken = { ...source, bufferViews: [{ ...source.bufferViews[0], byteLength: 32 }, ...source.bufferViews.slice(1)] }
    await expect(convertStaticModel(gltfFile(broken))).rejects.toThrow(/无效/)
    const badIndex = { ...source, buffers: [source.buffers[0], { ...source.buffers[1], uri: 'data:;base64,AAED' }] }
    await expect(convertStaticModel(gltfFile(badIndex))).rejects.toThrow(/无效/)
    const compressed = { ...source, extensionsUsed: ['KHR_draco_mesh_compression'] }
    await expect(convertStaticModel(gltfFile(compressed))).rejects.toThrow(/不支持的扩展/)
    expect(fetch).not.toHaveBeenCalled()
    expect(decode).not.toHaveBeenCalled()
  })

  it('loads a glTF and a stored buffer next to it in a nested directory', async () => {
    const { model, buffer } = bufferedFixture()
    const result = await convertStaticModel(zipFile({ '图稿/场景.gltf': strToU8(JSON.stringify(model)), '图稿/buf.bin': [buffer, { level: 0 }] }))
    const { model: output } = readGlb(result)
    expect(output.buffers).toEqual([{ byteLength: 63 }])
    expect(await measureStaticModel(result)).toEqual({ width: 3, height: 2, depth: 0 })
  })

  it('reads ordinary streaming ZIP entries with CRC and a data descriptor', async () => {
    const { model, buffer } = bufferedFixture()
    const file = await new Promise<File>((resolve, reject) => {
      const chunks: ArrayBuffer[] = []
      const zip = new Zip((error, chunk, final) => {
        if (error) reject(error)
        else {
          chunks.push(new Uint8Array(chunk).buffer)
          if (final) resolve(new File(chunks, 'pack.zip'))
        }
      })
      for (const [name, data] of Object.entries({ 'scene.gltf': strToU8(JSON.stringify(model)), 'buf.bin': buffer })) {
        const item = new ZipPassThrough(name)
        zip.add(item)
        item.push(data, true)
      }
      zip.end()
    })
    expect(readGlb(await convertStaticModel(file)).model.buffers).toEqual([{ byteLength: 63 }])
  })

  it.each([
    { extension: 'png', body: png, mime: 'image/png' },
    { extension: 'jpg', body: jpeg, mime: 'image/jpeg' },
    { extension: 'webp', body: webp, mime: 'image/webp' },
  ])('embeds a $extension texture from a percent-encoded relative path as original bytes', async ({ extension, body, mime }) => {
    const { model: input, buffer } = bufferedFixture()
    const name = `棋盘 红色.${extension}`
    const image = { uri: `textures/${encodeURIComponent(name)}` }
    const images = [image]
    const textures = extension === 'webp' ? [{ extensions: { EXT_texture_webp: { source: 0 } } }] : [{ source: 0 }]
    const material = { pbrMetallicRoughness: { ...input.materials[0].pbrMetallicRoughness, baseColorTexture: { index: 0 } } }
    const gltf = { ...input, images, textures, materials: [material] }
    const data = binaryData(body)
    const close = vi.fn()
    const decode = vi.fn(async () => ({ width: 1, height: 1, close }))
    vi.stubGlobal('createImageBitmap', decode)
    const result = await convertStaticModel(zipFile({ 'set/scene.gltf': strToU8(JSON.stringify(gltf)), 'set/buf.bin': buffer,
      [`set/textures/${name}`]: data }))
    const { model, binary } = readGlb(result)
    expect(model.images[0]).toEqual({ mimeType: mime, bufferView: 3 })
    expect(model.materials[0]).toEqual(material)
    expect(model.textures).toEqual(textures)
    if (extension === 'webp') {
      expect(model.extensionsUsed).toContain('EXT_texture_webp')
      expect(model.extensionsRequired).toContain('EXT_texture_webp')
    }
    const view = model.bufferViews[3]
    expect(binary.subarray(view.byteOffset, view.byteOffset + view.byteLength)).toEqual(data)
    expect(decode).toHaveBeenCalledWith(expect.objectContaining({ type: mime, size: data.length }))
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['https://example.invalid/a.png', '//example.invalid/a.png', '/a.png', '../a.png', 'sub/%2e%2E/a.png', 'sub%2fa.png', 'sub\\a.png'])(
    'rejects an unsafe texture reference %s before loading it', async uri => {
      const { model, buffer } = bufferedFixture()
      const fetch = vi.fn()
      const decode = vi.fn()
      vi.stubGlobal('fetch', fetch)
      vi.stubGlobal('createImageBitmap', decode)
      const bytes = strToU8(JSON.stringify({ ...model, images: [{ uri }] }))
      await expect(convertStaticModel(zipFile({ 'scene.gltf': bytes, 'buf.bin': buffer }))).rejects.toThrow(/不安全路径/)
      expect(fetch).not.toHaveBeenCalled()
      expect(decode).not.toHaveBeenCalled()
    },
  )

  it('rejects a missing or corrupt texture and a binary with the wrong length', async () => {
    const { model, buffer } = bufferedFixture()
    const data = strToU8(JSON.stringify({ ...model, images: [{ uri: 'textures/color.png' }] }))
    const files = { 'scene.gltf': data, 'buf.bin': buffer }
    await expect(convertStaticModel(zipFile(files))).rejects.toThrow(/缺少「textures\/color.png」/)
    await expect(convertStaticModel(zipFile({ ...files, 'textures/color.png': strToU8('bad png') }))).rejects.toThrow(/贴图.*color.png.*无效/)
    await expect(convertStaticModel(zipFile({ ...files, 'textures/color.png': binaryData(jpeg) }))).rejects.toThrow(/贴图.*格式/)
    await expect(convertStaticModel(zipFile({ ...files, 'buf.bin': buffer.subarray(0, 50) }))).rejects.toThrow(/缓冲区.*buf.bin.*不一致/)
  })

  it.each([
    { name: '../escape.txt', error: /不安全路径/ },
    { name: 'SET/unrelated.txt', error: /易混淆/ },
    { name: 'set/SCENE.GLTF', error: /重复/ },
    { name: 'set/another.gltf', error: /一个 .gltf/ },
    { name: 'set/buf.bin/child.txt', error: /易混淆/ },
  ])('rejects an ambiguous, unsafe, or competing entry $name', async ({ name, error }) => {
    const { model, buffer } = bufferedFixture()
    await expect(convertStaticModel(zipFile({ 'set/scene.gltf': strToU8(JSON.stringify(model)),
      'set/buf.bin': buffer, [name]: strToU8('spare') }))).rejects.toThrow(error)
  })

  it('rejects a corrupt local header or a bad stored entry CRC before loading any texture', async () => {
    const { model, buffer } = bufferedFixture()
    const archive = zipSync({ 'scene.gltf': [strToU8(JSON.stringify(model)), { level: 0 }], 'buf.bin': buffer })
    const badHeader = new Uint8Array(archive)
    badHeader[30] = 0x58
    const badCrc = new Uint8Array(archive)
    badCrc[30 + 'scene.gltf'.length] ^= 1
    for (const bytes of [badHeader, badCrc, new Uint8Array(archive.subarray(0, -3))]) {
      await expect(convertStaticModel(new File([bytes], 'bad.zip'))).rejects.toThrow(/ZIP 结构或校验值/)
    }
  })

  it('rejects non-regular ZIP entries and excessive declared expansion', async () => {
    const { model, buffer } = bufferedFixture()
    const files = { 'scene.gltf': strToU8(JSON.stringify(model)), 'buf.bin': buffer }
    const link = zipFile({ ...files, 'link.bin': [strToU8('buf.bin'), { attrs: 0xa000_0000, os: 3 }] })
    await expect(convertStaticModel(link)).rejects.toThrow(/链接或特殊文件/)
    const archive = new Uint8Array(zipSync(files))
    const header = new DataView(archive.buffer)
    const central = header.getUint32(archive.length - 6, true)
    header.setUint32(central + 24, 33 * 1024 * 1024, true)
    await expect(convertStaticModel(new File([archive], 'large.zip'))).rejects.toThrow(/超过限额/)
  })

  it('triangulates OBJ faces and preserves the supplied vertex colors', async () => {
    useNodeFileReader()
    const obj = 'o sky-dome\nv 0 0 0 1 0 0\nv 2 0 0 0 1 0\nv 2 2 0\nv 0 2 0 0 0 1\nf -4 -3 -2 -1 # a quad\n'
    const result = await convertStaticModel(new File([obj], 'colored.OBJ'))
    const { model } = readGlb(result)
    const primitive = model.meshes[0].primitives[0]
    expect(model.accessors[primitive.attributes.POSITION]).toMatchObject({ type: 'VEC3', count: 6, max: [2, 2, 0] })
    expect(model.accessors[primitive.attributes.COLOR_0]).toMatchObject({ type: 'VEC3', count: 6, max: [1, 1, 1] })
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const gltf = await new GLTFLoader().parseAsync(result, '')
    const objMesh = gltf.scene.getObjectByName('sky-dome')
    expect(objMesh).toBeDefined()
  })

  it('keeps per-face material assignments, diffuse color and opacity from one local MTL', async () => {
    useNodeFileReader()
    const object = ['mtllib mats/Wall.mtl', 'v 0 0 0', 'v 2 0 0', 'v 2 1 1', 'v 0 1 1',
      'usemtl paint red', 'f 1 2 3', 'usemtl bare', 'f 1 3 4'].join('\n')
    const materials = 'newmtl paint red\nKd 1 0 0\nd 0.75\nnewmtl bare\nKd 0 1 0\nTr 0.25\n'
    const { model } = readGlb(await convertStaticModel(zipFile({ 'set/wall.obj': strToU8(object), 'set/mats/Wall.mtl': strToU8(materials) })))
    expect(model.meshes[0].primitives.map(({ material }: { material: number }) => model.materials[material].name)).toEqual(['paint red', 'bare'])
    expect(model.materials).toMatchObject([
      { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 0.75] }, alphaMode: 'BLEND' },
      { pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 0.75] }, alphaMode: 'BLEND' },
    ])
  })

  it.each([
    { line: 'map_Kd -s 2 2 1 texture.png', error: /移除贴图选项/ },
    { line: 'map_Bump texture.png', error: /map_bump.*不受支持/ },
    { line: 'map_Kd missing.png', error: /缺少「mats\/missing.png」/ },
    { line: 'map_Kd bad.png', error: /bad.png.*无效/ },
    { line: 'map_Kd https://example.invalid/a.png', error: /不安全路径/ },
    { line: 'map_Kd pattern.png', error: /缺少 UV/ },
  ])('reports unsupported, unsafe or incomplete OBJ texture input $line', async ({ line, error }) => {
    const object = 'mtllib mats/wall.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nusemtl wall\nf 1 2 3\n'
    const fetch = vi.fn()
    const decode = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('createImageBitmap', decode)
    await expect(convertStaticModel(zipFile({ 'wall.obj': strToU8(object), 'mats/wall.mtl': strToU8(`newmtl wall\n${line}`),
      'mats/bad.png': strToU8('bad'), 'mats/pattern.png': binaryData(png) }))).rejects.toThrow(error)
    expect(fetch).not.toHaveBeenCalled()
    expect(decode).not.toHaveBeenCalled()
  })

  it('rejects unsupported OBJ materials, out-of-range OBJ indices and oversized files before parsing', async () => {
    const obj = new File(['mtllib sidecar.mtl\nv 0 0 0'], 'dependent.obj')
    await expect(convertStaticModel(obj)).rejects.toThrow(/材质库/)
    const objWithBadIndex = new File(['v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 4'], 'bad.obj')
    await expect(convertStaticModel(objWithBadIndex)).rejects.toThrow(/索引/)
    const oversized = new File(['x'], 'oversized.obj')
    const read = vi.spyOn(oversized, 'arrayBuffer')
    Object.defineProperty(oversized, 'size', { value: 32 * 1024 * 1024 + 1 })
    await expect(convertStaticModel(oversized)).rejects.toThrow(/32 MiB/)
    expect(read).not.toHaveBeenCalled()
  })
})
