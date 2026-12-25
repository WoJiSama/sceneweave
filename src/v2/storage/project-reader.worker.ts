import { parseWorldBlueprint } from '@sceneweave/core'
import { importProjectArchiveV2 } from './project-archive.js'
import type { ProjectReadInput, ProjectReadResult } from './project-reader.js'

self.onmessage = ({ data }: MessageEvent<ProjectReadInput>) => {
  let result: ProjectReadResult
  try { result = { doc: data instanceof Uint8Array ? importProjectArchiveV2(data) : parseWorldBlueprint(data) } }
  catch (error) { result = { error: error instanceof Error ? error.message : String(error) } }
  self.postMessage(result)
}
