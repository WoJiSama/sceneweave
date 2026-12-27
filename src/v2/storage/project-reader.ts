import { ARCHIVE_LIMITS, parseWorldBlueprint, type WorldDocumentV2 } from '@sceneweave/core'
import { projectReaderThreshold, readInWorker } from './home-index.js'
import { importProjectArchiveV2 } from './project-archive.js'
import { largeSnapshot } from './project-size.js'

export type ProjectReadInput = Uint8Array | string | WorldDocumentV2
export type ProjectReadResult = { doc: WorldDocumentV2 } | { error: string }

export async function readProjectArchiveV2(bytes: Uint8Array) {
  if (bytes.length < projectReaderThreshold || bytes.length > ARCHIVE_LIMITS.compressedBytes) return importProjectArchiveV2(bytes)
  return readInWorker(bytes, () => importProjectArchiveV2(bytes))
}

export async function readProjectJsonV2(text: string) {
  if (text.length < projectReaderThreshold) return parseWorldBlueprint(text)
  return readInWorker(text, () => parseWorldBlueprint(text))
}

/** Only accept the database's private structured clone, never a caller's raw
 * object. Accessor and prototype checks must run before cloning raw inputs. */
export async function readStoredProject(doc: WorldDocumentV2) {
  if (!largeSnapshot(doc)) return parseWorldBlueprint(doc)
  return readInWorker(doc, () => parseWorldBlueprint(doc))
}
