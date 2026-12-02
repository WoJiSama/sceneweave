import type { Table } from 'dexie'
import { captureBytes, sha256Bytes } from '../../../shared/project/binary.js'
import { PACKAGE_LIMITS } from '../../../shared/project/limits.js'
import type { StoredBytes } from './database.js'
import { waitForStorageTransaction } from './transaction-lifetime.js'

const blobSize = Object.getOwnPropertyDescriptor(Blob.prototype, 'size')!.get!
const blobRead = Blob.prototype.arrayBuffer
const blobSlice = Blob.prototype.slice

export function capturedResourceRow(row: StoredBytes, maximum = PACKAGE_LIMITS.imageBytes): Uint8Array | Blob {
  if (!row || ![Object.prototype, null].includes(Object.getPrototypeOf(row))) throw new Error('工程资源须为普通数据记录。')
  const fields = Object.getOwnPropertyDescriptors(row)
  if (Reflect.ownKeys(fields).length !== 2 || !['sha256', 'bytes'].every(key => fields[key]?.enumerable && 'value' in fields[key])
    || typeof fields.sha256.value !== 'string' || !/^[a-f0-9]{64}$/.test(fields.sha256.value)) throw new Error('工程资源记录或hash无效。')
  const input = fields.bytes.value
  if (input instanceof Blob) {
    if (Object.getPrototypeOf(input) !== Blob.prototype || Object.getOwnPropertyNames(input).length)
      throw new Error('工程资源包含非原生Blob字段。')
    const size: number = blobSize.call(input)
    if (size < 1 || size > maximum) throw new Error('工程实际资源长度不符。')
    return blobSlice.call(input, 0, size)
  }
  if (!(input instanceof Uint8Array)) throw new Error('工程资源须为原生字节或Blob。')
  const bytes = captureBytes(input, maximum)
  if (!bytes.length) throw new Error('工程实际资源长度不符。')
  return bytes
}

export function storedResourceSize(bytes: Uint8Array | Blob): number {
  return bytes instanceof Blob ? blobSize.call(bytes) : bytes.byteLength
}

export function readCapturedResource(bytes: Uint8Array | Blob): Promise<Uint8Array> {
  return bytes instanceof Blob ? blobRead.call(bytes).then(buffer => new Uint8Array(buffer)) : Promise.resolve(bytes.slice())
}

export function verifyStoredResource(bytes: Uint8Array, hash: string): Uint8Array {
  if (sha256Bytes(bytes) !== hash) throw new Error('存档实际资源字节hash损坏。')
  return bytes
}

/** Arrays can be verified in the cursor. Hold only native handles for Blob
 * rows, then materialize and verify one at a time under the same transaction. */
export function scanStoredResources(table: Table<StoredBytes, string>, inspect: (row: StoredBytes, size: number) => void,
  skipVerification?: (row: StoredBytes) => boolean): Promise<void> {
  const blobs: { row: StoredBytes; handle: Blob }[] = []
  let failed = false, failure: unknown
  return table.each(row => {
    if (failed) return
    try {
      if (skipVerification?.(row)) {
        inspect(row, row.bytes instanceof Uint8Array || row.bytes instanceof Blob ? storedResourceSize(row.bytes) : 0)
        return
      }
      const handle = capturedResourceRow(row)
      if (handle instanceof Blob) blobs.push({ row, handle })
      else inspect(row, verifyStoredResource(handle, row.sha256).length)
    } catch (error) { failed = true; failure = error }
  }).then(() => {
    if (failed) throw failure
    if (!blobs.length) return
    const verify = async () => {
      for (const { row, handle } of blobs) inspect(row, verifyStoredResource(await readCapturedResource(handle), row.sha256).length)
    }
    return waitForStorageTransaction(verify())
  })
}

export async function verifiedResourceRow(row: StoredBytes, maximum = PACKAGE_LIMITS.imageBytes): Promise<Uint8Array> {
  const captured = capturedResourceRow(row, maximum)
  const bytes = captured instanceof Blob ? await waitForStorageTransaction(readCapturedResource(captured)) : captured
  return verifyStoredResource(bytes, row.sha256)
}
