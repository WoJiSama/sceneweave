import { ARCHIVE_LIMITS } from '@sceneweave/core'
import { inspectModelTexture, modelTextureMime } from './import-model-image.js'
import type { ReadModelSidecar } from './import-model-zip.js'

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const otherColors = new Set(['ka', 'ks', 'ke', 'tf'])
const otherScalars = new Set(['ns', 'ni', 'illum', 'sharpness', 'pr', 'pm', 'ps', 'pc', 'pcr', 'aniso', 'anisor'])

interface ObjMaterial {
  color?: [number, number, number]
  opacity?: number
  texture?: string
}

function invalidMaterial(): never {
  throw new Error('MTL 材质名、数值或贴图声明无效。请重新导出材质库。')
}

export function wavefrontFilePath(value: string): string {
  const path = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value
  if (!path || path.includes('"')) invalidMaterial()
  // Wavefront paths are literal filenames. Only glTF references are URI-encoded at source.
  return path.split('/').map(encodeURIComponent).join('/')
}

function numbers(value: string, length: number) {
  const fields = value.split(/\s+/)
  const values = fields.map(Number)
  if (fields.length !== length || fields.some((field, index) => !decimal.test(field) || !Number.isFinite(values[index]))) invalidMaterial()
  return values
}

export function readObjMaterials(library: string, readSidecar: ReadModelSidecar) {
  const mtl = readSidecar(wavefrontFilePath(library))
  if (!/\.mtl$/i.test(mtl.name)) throw new Error('OBJ ZIP 的材质库须为 .mtl 文件。')
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(mtl.bytes) } catch { throw new Error('MTL 材质库须使用 UTF-8 编码。') }

  const materials = new Map<string, ObjMaterial>()
  const textures = new Map<string, { bytes: Uint8Array<ArrayBuffer>; header: ReturnType<typeof inspectModelTexture> }>()
  let material: ObjMaterial | undefined
  let pixels = 0
  for (const line of text.split(/\r\n?|\n/)) {
    const clean = line.split('#', 1)[0].trim()
    if (!clean) continue
    if (clean.length > 64 * 1024) invalidMaterial()
    const key = clean.split(/\s/, 1)[0].toLowerCase()
    const value = clean.slice(key.length).trim()
    if (key === 'newmtl') {
      if (!value || value.length > 256 || materials.has(value) || materials.size >= 4096) invalidMaterial()
      material = {}
      materials.set(value, material)
      continue
    }
    if (!value || !material) invalidMaterial()
    if (key === 'kd') {
      const [r, g, b] = numbers(value, 3)
      if ([r, g, b].some(color => color < 0 || color > 1)) invalidMaterial()
      material.color = [r, g, b]
    } else if (key === 'd' || key === 'tr') {
      const [opacity] = numbers(value, 1)
      if (opacity < 0 || opacity > 1) invalidMaterial()
      material.opacity = key === 'd' ? opacity : 1 - opacity
    } else if (key === 'map_kd') {
      if (value.startsWith('-')) throw new Error('OBJ ZIP 支持直接引用的 map_Kd 漫反射贴图。请移除贴图选项或导出为 glTF ZIP。')
      if (material.texture) invalidMaterial()
      const file = readSidecar(wavefrontFilePath(value), mtl.name)
      if (!textures.has(file.name)) {
        const header = inspectModelTexture(file.bytes, `「${file.name}」`, modelTextureMime(file.name))
        pixels += header.width * header.height
        if (pixels > ARCHIVE_LIMITS.imagePixels) throw new Error('MTL 贴图总像素超过导入上限。请缩小图片。')
        textures.set(file.name, { bytes: file.bytes, header })
      }
      material.texture = file.name
    } else if (otherColors.has(key)) numbers(value, 3)
    else if (otherScalars.has(key)) numbers(value, 1)
    else throw new Error(`MTL 指令「${key}」暂不受支持。可改用 glTF ZIP 保留其他贴图和材质设置。`)
  }
  if (!materials.size) invalidMaterial()
  return { materials, textures }
}
