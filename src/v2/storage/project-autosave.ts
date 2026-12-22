import type { WorldDocumentV2 } from '@sceneweave/core'
import { ProjectSaveConflictError, type createProjectStorage, type MapSummaryV2 } from './project-db.js'

export type SnapshotRequest = {
  doc: WorldDocumentV2
  containerId?: string | null
  expected: WorldDocumentV2 | null
}
export type SnapshotReply = { status: 'ready' | 'unavailable' | 'conflict' }
  | { status: 'saved'; summary: MapSummaryV2 }
  | { status: 'error'; message: string }

// Large edits can spend an entire frame validating the previous record inside
// the write transaction. Keep the read, conflict check and put together in the
// worker. Only fall back before handing it a write, never race a second write.
async function saveInWorker(request: SnapshotRequest): Promise<MapSummaryV2 | undefined> {
  let worker: Worker
  try {
    worker = new Worker(new URL('./project-autosave.worker.ts', import.meta.url), { type: 'module' })
  } catch { return }
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<MapSummaryV2 | undefined>((resolve, reject) => {
      let sent = false
      const failed = () => sent ? reject(new Error('地图保存中断，请重试。')) : resolve(undefined)
      timeout = setTimeout(failed, 30_000)
      worker.onerror = event => { event.preventDefault(); failed() }
      worker.onmessageerror = failed
      worker.onmessage = ({ data }: MessageEvent<SnapshotReply>) => {
        switch (data.status) {
          case 'unavailable': return failed()
          case 'conflict': return reject(new ProjectSaveConflictError())
          case 'error': return reject(new Error(data.message))
          case 'saved': return resolve(data.summary)
          case 'ready':
            // One structured clone preserves shared rows between both snapshots.
            try { worker.postMessage(request); sent = true } catch { failed() }
        }
      }
    })
  } finally {
    clearTimeout(timeout)
    worker.terminate()
  }
}

// Validation walks every encoded height value, including the previous
// revision for conflict detection. A dense field can outweigh thousands
// of props even when almost nothing is visible on its floor.
function largeSnapshot(doc: WorldDocumentV2 | null) {
  if (!doc) return false
  if (doc.props.length >= 4096) return true
  let values = 0
  for (const floor of doc.floors) {
    values += floor.heightfield?.rleMm.length ?? 0
    if (values >= 16_384) return true
  }
  return false
}

/** Only pass snapshots owned by WorldStore. Raw imports go through saveProject. */
export async function saveEditorSnapshot(
  storage: ReturnType<typeof createProjectStorage>, doc: WorldDocumentV2,
  containerId: string | null | undefined, expected: WorldDocumentV2 | null,
): Promise<MapSummaryV2> {
  if (typeof Worker !== 'undefined' && (largeSnapshot(doc) || largeSnapshot(expected))
      && Object.isFrozen(doc) && await storage.usesIndexedDB()) {
    const summary = await saveInWorker({ doc, containerId, expected })
    if (summary) return summary
  }
  return storage.saveProject(doc, containerId, expected)
}
