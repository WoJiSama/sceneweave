import { createProjectStorage, ProjectSaveConflictError } from './project-db.js'
import type { SnapshotRequest, SnapshotReply } from './project-autosave.js'

const storage = createProjectStorage()
const reply = (message: SnapshotReply) => self.postMessage(message)

// A memory-only database would disappear when this worker exits.
void storage.usesIndexedDB().then(available => reply({ status: available ? 'ready' : 'unavailable' }),
  () => reply({ status: 'unavailable' }))

self.onmessage = async ({ data: { doc, containerId, expected } }: MessageEvent<SnapshotRequest>) => {
  try {
    const summary = await storage.saveProject(doc, containerId, expected)
    reply({ status: 'saved', summary })
  } catch (error) {
    if (error instanceof ProjectSaveConflictError) reply({ status: 'conflict' })
    else reply({ status: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
