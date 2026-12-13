import { ARCHIVE_LIMITS } from '@sceneweave/core'
import { verifyEmbeddedGlb } from '@sceneweave/storage'
import { packEmbeddedGltf } from './import-model-gltf.js'
import { decodeModelTexture } from './import-model-image.js'
import { readObjMaterials } from './import-model-mtl.js'
import { readModelZip, type ReadModelSidecar } from './import-model-zip.js'

const maxSourceBytes = 32 * 1024 * 1024
const maxTriangles = 250_000
const maxRecords = 3 * maxTriangles
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const faceIndex = /^[+-]?\d+$/

function invalidObj(): never { throw new Error('OBJ 须包含有效的顶点、面和索引。') }

function checkObjIndex(value: string, count: number): void {
  const index = Number(value)
  if (!faceIndex.test(value) || !index || !Number.isSafeInteger(index) || Math.abs(index) > count) invalidObj()
}

function checkObj(text: string, canReadMaterialLibrary: boolean) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\\\n/g, ' ').split('\n')
  const output: string[] = []
  const uncolored: number[] = []
  const materials = new Set<string>()
  const withoutUv = new Set<string>()
  let library: string | undefined, currentMaterial: string | undefined
  let vertices = 0, normals = 0, uvs = 0, triangles = 0, groups = 0, colors = false
  for (const line of lines) {
    const clean = line.split('#', 1)[0].trim()
    if (!clean) continue
    if (clean.length > 64 * 1024) throw new Error('OBJ 单行数据超过导入上限。')
    const [type, ...values] = clean.split(/\s+/)
    if (type === 'mtllib' || type === 'usemtl' || type === 'usemap') {
      if (!canReadMaterialLibrary) throw new Error('独立 OBJ 支持几何与顶点色。需保留材质库时，请将 .obj、.mtl 和贴图一起打包为 ZIP。')
      const name = clean.slice(type.length).trim()
      if (type === 'usemap') throw new Error('OBJ ZIP 需通过 MTL 的 map_Kd 指定漫反射贴图。')
      if (type === 'mtllib') {
        if (library || !/\.mtl"?$/i.test(name) || (/\.mtl\s+\S/i.test(name) && !name.startsWith('"'))) {
          throw new Error('OBJ ZIP 支持一个本地 .mtl。请将材质整理到同一材质库。')
        }
        library = name
      } else {
        if (!name || name.length > 256) invalidObj()
        currentMaterial = name
        materials.add(name)
        output.push('usemtl ' + name)
      }
    } else if (type === 'v' || type === 'vt' || type === 'vn') {
      const numbers = values.map(Number)
      if (values.some((value, i) => !decimal.test(value) || !Number.isFinite(Math.fround(numbers[i])))) invalidObj()
      if (type === 'v') {
        if (numbers.length === 4 && numbers[3] === 1) numbers.pop()
        if (numbers.length !== 3 && numbers.length !== 6) invalidObj()
        if (numbers.length === 6) {
          if (numbers.slice(3).some(color => color < 0 || color > 1)) invalidObj()
          colors = true
        } else uncolored.push(output.length)
        vertices++
      } else if (type === 'vt') {
        if (numbers.length < 1 || numbers.length > 3) invalidObj()
        if (numbers.length === 1) numbers.push(0)
        uvs++
      } else {
        if (numbers.length !== 3 || !Math.hypot(...numbers)) invalidObj()
        normals++
      }
      output.push(type + ' ' + numbers.join(' '))
    } else if (type === 'f') {
      if (values.length < 3) invalidObj()
      let layout: string | undefined
      let hasUv = false
      for (const value of values) {
        const [vertex, uv, normal, ...rest] = value.split('/')
        if (rest.length || (!normal && value.endsWith('/'))) invalidObj()
        hasUv = Boolean(uv)
        const shape = String(hasUv) + String(Boolean(normal))
        if (layout !== undefined && shape !== layout) invalidObj()
        layout = shape
        checkObjIndex(vertex, vertices)
        if (uv) checkObjIndex(uv, uvs)
        if (normal) checkObjIndex(normal, normals)
      }
      if (currentMaterial && !hasUv) withoutUv.add(currentMaterial)
      triangles += values.length - 2
      output.push('f ' + values.join(' '))
    } else if (type === 'g' || type === 'o' || type === 's') {
      if (type !== 's') groups++
      output.push(clean)
    } else throw new Error('OBJ 仅支持多边形面与顶点色，文件包含不支持的指令。')
    if (vertices + normals + uvs > maxRecords || triangles > maxTriangles || groups > 4096 || materials.size > 4096) {
      throw new Error('OBJ 的几何数据超过导入上限。')
    }
  }
  if (!triangles) invalidObj()
  // OBJ allows missing colors per vertex. Supply white where the file omits a color to keep the attribute aligned.
  if (colors) for (const index of uncolored) output[index] += ' 1 1 1'
  return { text: output.join('\n'), library, materials, withoutUv }
}

async function packObj(text: string, readSidecar?: ReadModelSidecar): Promise<ArrayBuffer> {
  const checked = checkObj(text, Boolean(readSidecar))
  const mtl = checked.library && readSidecar ? readObjMaterials(checked.library, readSidecar) : undefined
  for (const name of checked.materials) {
    const material = mtl?.materials.get(name)
    if (!material) throw new Error(`MTL 缺少 OBJ 使用的材质「${name}」。请保留原始材质库。`)
    if (material.texture && checked.withoutUv.has(name)) throw new Error(`材质「${name}」的贴图缺少 UV 坐标。请重新展开网格 UV 后导出。`)
  }
  const [{ OBJLoader }, { GLTFExporter }, { ResourceTracker }, three] = await Promise.all([
    import('three/addons/loaders/OBJLoader.js'), import('three/addons/exporters/GLTFExporter.js'), import('@sceneweave/render-three'),
    import('three'),
  ])
  const { Mesh, MeshStandardMaterial, Color, Texture, SRGBColorSpace, RepeatWrapping } = three
  const tracker = new ResourceTracker()
  try {
    const model = tracker.trackObject(new OBJLoader().parse(checked.text))
    const plain = tracker.trackMaterial(new MeshStandardMaterial({ roughness: 1 }))
    const colored = tracker.trackMaterial(new MeshStandardMaterial({ roughness: 1, vertexColors: true }))
    const textures = new Map<string, InstanceType<typeof Texture>>()
    for (const [path, { bytes, header }] of mtl?.textures ?? []) {
      const bitmap = await decodeModelTexture(bytes, `「${path}」`, header)
      const texture = tracker.trackTexture(new Texture(bitmap))
      texture.colorSpace = SRGBColorSpace
      texture.wrapS = texture.wrapT = RepeatWrapping
      textures.set(path, texture)
    }
    const converted = new Map<string, InstanceType<typeof MeshStandardMaterial>>()
    model.traverse(node => {
      if (!(node instanceof Mesh)) return
      const vertexColors = Boolean(node.geometry.getAttribute('color'))
      const replace = ({ name }: { name: string }) => {
        const source = mtl?.materials.get(name)
        if (!source) return vertexColors ? colored : plain
        const key = String(vertexColors) + ':' + name
        const existing = converted.get(key)
        if (existing) return existing
        const opacity = source.opacity ?? 1
        const material = tracker.trackMaterial(new MeshStandardMaterial({ name, vertexColors, roughness: 1,
          opacity, transparent: opacity < 1, map: source.texture ? textures.get(source.texture) : null,
          ...(source.color && { color: new Color().setRGB(...source.color, SRGBColorSpace) }),
        }))
        converted.set(key, material)
        return material
      }
      node.material = Array.isArray(node.material) ? node.material.map(replace) : replace(node.material)
    })
    const result = await new GLTFExporter().parseAsync(model, { binary: true })
    if (!(result instanceof ArrayBuffer) || !result.byteLength) throw new Error('无法将 OBJ 转换为 GLB。')
    if (result.byteLength > ARCHIVE_LIMITS.imageBytes) throw new Error('转换后的 GLB 超过 20 MiB。')
    return result
  } finally { tracker.disposeAll() }
}

export async function convertStaticModel(file: File): Promise<ArrayBuffer> {
  const ext = file.name.split('.').at(-1)?.toLowerCase()
  if (ext !== 'gltf' && ext !== 'obj' && ext !== 'zip') throw new Error('请选择 glTF、OBJ 或模型 ZIP。')
  if (!file.size || file.size > maxSourceBytes) throw new Error('请选择 32 MiB 以内的非空模型文件。')
  const bytes = await file.arrayBuffer()
  const zip = ext === 'zip' ? readModelZip(new Uint8Array(bytes)) : null
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(zip?.modelBytes ?? bytes) } catch { throw new Error('模型文件须使用 UTF-8 编码。') }
  return (zip?.format ?? ext) === 'obj' ? packObj(text, zip?.sidecar) : packEmbeddedGltf(text, zip?.sidecar)
}

/** Use the same scene and bounds as the renderer. Accessor extents omit node transforms and instance offsets. */
export async function measureStaticModel(bytes: ArrayBuffer) {
  verifyEmbeddedGlb(new Uint8Array(bytes))
  const [{ GLTFLoader }, { ResourceTracker }, { Box3, LoadingManager, Mesh, Vector3 }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'), import('@sceneweave/render-three'), import('three'),
  ])
  const manager = new LoadingManager().setURLModifier(url => {
    if (url.startsWith('data:') || url.startsWith('blob:')) return url
    throw new Error('请先将外部资源嵌入模型。')
  })
  const tracker = new ResourceTracker()
  try {
    const gltf = await new GLTFLoader(manager).parseAsync(bytes, '')
    for (const root of new Set([gltf.scene, ...gltf.scenes])) tracker.trackObject(root)
    let mesh = false
    gltf.scene.traverse(node => {
      if (node instanceof Mesh && node.geometry.getAttribute('position')?.count >= 3) mesh = true
    })
    const size = new Box3().setFromObject(gltf.scene).getSize(new Vector3())
    if (!mesh || !size.toArray().every(Number.isFinite) || Math.max(size.x, size.y, size.z) <= 0) {
      throw new Error('GLB 没有尺寸有效的可放置网格。')
    }
    return { width: size.x, height: size.y, depth: size.z }
  } finally { tracker.disposeAll() }
}
