import { ARCHIVE_LIMITS, crc32 } from '@sceneweave/core'
import { Inflate } from 'fflate'

const maxExpandedBytes = 32 * 1024 * 1024
const maxEntries = 1024
const chunkBytes = 8 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const forbiddenPathChars = /[\u0000-\u001f\u007f-\u009f<>:"\\|?*]/
const reservedFilename = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i

export type ReadModelSidecar = (uri: string, referringFile?: string) => { name: string; bytes: Uint8Array<ArrayBuffer> }

interface ModelZipEntry {
  name: string
  directory: boolean
  localStart: number
  localEnd: number
  dataStart: number
  dataEnd: number
  size: number
  compression: 0 | 8
  checksum: number
}

function invalidZip(): never {
  throw new Error('模型 ZIP 结构或校验值无效。请重新打包为未加密的普通 ZIP。')
}

function unsafePath(): never {
  throw new Error('模型 ZIP 含不安全路径。请将引用文件放在同目录或下级目录，并使用相对路径。')
}

function decodeZipName(bytes: Uint8Array): string {
  try { return utf8.decode(bytes) } catch { throw new Error('请使用 UTF-8 文件名重新打包模型 ZIP。') }
}

function checkPathPart(part: string) {
  if (!part || part === '.' || part === '..' || part.includes('/') || forbiddenPathChars.test(part)
    || /[. ]$/.test(part) || reservedFilename.test(part)) unsafePath()
}

function checkZipPaths(name: string, directory: boolean, registered: Map<string, { path: string; directory: boolean; included: boolean }>) {
  const parts = (directory ? name.slice(0, -1) : name).split('/')
  let path = ''
  for (const [index, part] of parts.entries()) {
    checkPathPart(part)
    path += (index ? '/' : '') + part
    const key = path.normalize('NFC').toLowerCase()
    const included = index === parts.length - 1
    const isDirectory = !included || directory
    const previous = registered.get(key)
    if (previous && (previous.path !== path || previous.directory !== isDirectory || (previous.included && included))) {
      throw new Error(`模型 ZIP 含重复或易混淆的名称「${path}」。请使用唯一的文件和目录名。`)
    }
    if (!previous || included) registered.set(key, { path, directory: isDirectory, included })
  }
}

function preflightModelZip(bytes: Uint8Array<ArrayBuffer>): ModelZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  function checkExtras(start: number, end: number, nameBytes: Uint8Array) {
    for (let offset = start; offset < end;) {
      if (offset + 4 > end) invalidZip()
      const type = u16(offset), size = u16(offset + 2)
      const data = offset + 4, next = data + size
      if (next > end || type === 0x0001) invalidZip()
      // A second Unicode filename can otherwise give one entry two identities in different readers.
      if (type === 0x7075 && (size < 5 || bytes[data] !== 1 || u32(data + 1) !== crc32(nameBytes)
        || decodeZipName(bytes.subarray(data + 5, next)).normalize('NFC') !== decodeZipName(nameBytes).normalize('NFC'))) {
        throw new Error('模型 ZIP 含不一致的 Unicode 文件名。请使用 UTF-8 文件名重新打包。')
      }
      offset = next
    }
  }

  const earliestEnd = Math.max(0, bytes.length - 22 - 0xffff)
  let end = bytes.length - 22
  while (end >= earliestEnd && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  if (end < earliestEnd || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) invalidZip()
  const count = u16(end + 10), centralStart = u32(end + 16)
  if (count > maxEntries) throw new Error('模型 ZIP 的文件和目录超过 1024 项。请只打包模型所需文件。')
  if (!count || centralStart + u32(end + 12) !== end) invalidZip()

  const entries: ModelZipEntry[] = []
  const paths = new Map<string, { path: string; directory: boolean; included: boolean }>()
  let expanded = 0, cursor = centralStart
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50 || u16(cursor + 34)) invalidZip()
    const nameStart = cursor + 46, nameEnd = nameStart + u16(cursor + 28)
    const extrasEnd = nameEnd + u16(cursor + 30), next = extrasEnd + u16(cursor + 32)
    if (next > end || nameEnd - nameStart > 1024) invalidZip()
    const nameBytes = bytes.subarray(nameStart, nameEnd)
    const name = decodeZipName(nameBytes)
    const directory = name.endsWith('/')
    checkZipPaths(name, directory, paths)
    checkExtras(nameEnd, extrasEnd, nameBytes)

    const mode = (u32(cursor + 38) >>> 16) & 0xf000
    if ((mode && mode !== (directory ? 0x4000 : 0x8000)) || (!directory && (u32(cursor + 38) & 0x10))) {
      throw new Error('模型 ZIP 只能包含普通文件和目录。请移除链接或特殊文件。')
    }
    const compression = u16(cursor + 10), flags = u16(cursor + 8)
    if ((flags & ~0x080e) || (compression !== 0 && compression !== 8)) invalidZip()
    const checksum = u32(cursor + 16), compressedSize = u32(cursor + 20), size = u32(cursor + 24)
    expanded += size
    const fileLimit = /\.(?:gltf|obj)$/i.test(name) ? maxExpandedBytes : ARCHIVE_LIMITS.imageBytes
    if (expanded > maxExpandedBytes || size > fileLimit) throw new Error('模型 ZIP 解压后超过限额。请缩小网格或贴图。')
    if ((directory && size) || (compression === 0 && compressedSize !== size) || (compression === 8 && !compressedSize)) invalidZip()

    const localStart = u32(cursor + 42)
    if (localStart + 30 > centralStart || u32(localStart) !== 0x04034b50
      || u16(localStart + 6) !== flags || u16(localStart + 8) !== compression) invalidZip()
    const localNameStart = localStart + 30, localNameEnd = localNameStart + u16(localStart + 26)
    const dataStart = localNameEnd + u16(localStart + 28), dataEnd = dataStart + compressedSize
    if (dataEnd > centralStart || nameBytes.length !== localNameEnd - localNameStart
      || nameBytes.some((byte, index) => byte !== bytes[localNameStart + index])) invalidZip()
    checkExtras(localNameEnd, dataStart, nameBytes)
    const descriptor = (flags & 8) !== 0
    const headerSizesMatch = (offset: number) => u32(offset) === checksum && u32(offset + 4) === compressedSize && u32(offset + 8) === size
    let localEnd = dataEnd
    if (descriptor) {
      if (!headerSizesMatch(localStart + 14) && (u32(localStart + 14) || u32(localStart + 18) || u32(localStart + 22))) invalidZip()
      const signed = dataEnd + 16 <= centralStart && u32(dataEnd) === 0x08074b50 && headerSizesMatch(dataEnd + 4)
      if (signed) localEnd += 16
      else if (dataEnd + 12 <= centralStart && headerSizesMatch(dataEnd)) localEnd += 12
      else invalidZip()
    } else if (!headerSizesMatch(localStart + 14)) invalidZip()
    entries.push({ name: name.normalize('NFC'), directory, localStart, localEnd, dataStart, dataEnd, size, compression, checksum })
    cursor = next
  }
  if (cursor !== end) invalidZip()
  let nextLocal = 0
  for (const entry of entries.sort((a, b) => a.localStart - b.localStart)) {
    if (entry.localStart !== nextLocal) invalidZip()
    nextLocal = entry.localEnd
  }
  if (nextLocal !== centralStart) invalidZip()
  return entries
}

function readZipEntry(bytes: Uint8Array<ArrayBuffer>, entry: ModelZipEntry): Uint8Array<ArrayBuffer> {
  const packed = bytes.subarray(entry.dataStart, entry.dataEnd)
  let contents = packed
  if (entry.compression === 8) {
    contents = new Uint8Array(entry.size)
    let written = 0
    const inflate = new Inflate(chunk => {
      if (written + chunk.length > contents.length) invalidZip()
      contents.set(chunk, written)
      written += chunk.length
    })
    // Small input chunks bound each allocation even if an entry understates its expanded size.
    for (let offset = 0; offset < packed.length; offset += chunkBytes) {
      const end = Math.min(packed.length, offset + chunkBytes)
      try { inflate.push(packed.subarray(offset, end), end === packed.length) } catch { invalidZip() }
    }
    if (written !== contents.length) invalidZip()
  }
  if (crc32(contents) !== entry.checksum) invalidZip()
  return contents
}

export function readModelZip(bytes: Uint8Array<ArrayBuffer>) {
  const entries = preflightModelZip(bytes)
  const models = entries.filter(entry => !entry.directory && /\.(?:gltf|obj)$/i.test(entry.name) && !entry.name.startsWith('__MACOSX/'))
  if (models.length !== 1) throw new Error('模型 ZIP 需包含一个 .gltf 或 .obj 文件，以及它引用的本地资源。')
  const [model] = models
  const files = new Map<string, Uint8Array<ArrayBuffer>>()
  for (const entry of entries) {
    const data = readZipEntry(bytes, entry)
    if (!entry.directory) files.set(entry.name, data)
  }
  return {
    format: /\.gltf$/i.test(model.name) ? 'gltf' as const : 'obj' as const,
    modelBytes: files.get(model.name)!,
    sidecar(uri: string, referringFile = model.name) {
      if (uri.includes('?') || uri.includes('#')) unsafePath()
      const segments = uri.split('/')
      if (segments[0] === '.') segments.shift()
      if (!segments.length) unsafePath()
      const base = referringFile.slice(0, referringFile.lastIndexOf('/') + 1)
      const name = base + segments.map(encoded => {
        let part: string
        try { part = decodeURIComponent(encoded) } catch { return unsafePath() }
        checkPathPart(part)
        return part
      }).join('/').normalize('NFC')
      const file = files.get(name)
      if (!file) throw new Error(`模型 ZIP 缺少「${name}」。请检查文件名的大小写和相对目录。`)
      return { name, bytes: file }
    },
  }
}
