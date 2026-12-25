import { ARCHIVE_LIMITS, parseWorldBlueprint, type WorldDocumentV2 } from '@sceneweave/core'
import { importProjectArchiveV2 } from './project-archive.js'
import { largeSnapshot } from './project-size.js'

export type ProjectReadInput = Uint8Array | string | WorldDocumentV2
export type ProjectReadResult = { doc: WorldDocumentV2 } | { error: string }

export async function readProjectArchiveV2(bytes: Uint8Array) {
  if (bytes.length < 64 * 1024 || bytes.length > ARCHIVE_LIMITS.compressedBytes) return importProjectArchiveV2(bytes)
  return readInWorker(bytes, () => importProjectArchiveV2(bytes))
}

export async function readProjectJsonV2(text: string) {
  if (text.length < 64 * 1024) return parseWorldBlueprint(text)
  return readInWorker(text, () => parseWorldBlueprint(text))
}

/** Only accept the database's private structured clone, never a caller's raw
 * object. Accessor and prototype checks must run before cloning raw inputs. */
export async function readStoredProject(doc: WorldDocumentV2) {
  if (!largeSnapshot(doc)) return parseWorldBlueprint(doc)
  return readInWorker(doc, () => parseWorldBlueprint(doc))
}

/** Keep the original input available for downloads and worker startup failures.
 * A validation failure is final, just as in the synchronous reader. */
async function readInWorker(input: ProjectReadInput, fallback: () => WorldDocumentV2): Promise<WorldDocumentV2> {
  if (typeof Worker === 'undefined') return fallback()
  let worker: Worker
  try {
    worker = new Worker(new URL('./project-reader.worker.ts', import.meta.url), { type: 'module' })
  } catch { return fallback() }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await new Promise<ProjectReadResult | undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 30_000)
      worker.onerror = event => { event.preventDefault(); resolve(undefined) }
      worker.onmessageerror = () => resolve(undefined)
      worker.onmessage = ({ data }: MessageEvent<ProjectReadResult>) =>
        resolve(data && ('error' in data || 'doc' in data) ? data : undefined)
      try { worker.postMessage(input) } catch { resolve(undefined) }
    })
    if (!result) return fallback()
    if ('error' in result) throw new Error(result.error)
    return result.doc
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}
