import type { WorldDocumentV2 } from '@sceneweave/core'

// Validation walks every encoded height value, including the previous
// revision for conflict detection. A dense field can outweigh thousands
// of props even when almost nothing is visible on its floor.
export function largeSnapshot(doc: WorldDocumentV2 | null) {
  if (!doc) return false
  if (doc.props.length >= 4096) return true
  let values = 0
  for (const floor of doc.floors) {
    values += floor.heightfield?.rleMm.length ?? 0
    if (values >= 16_384) return true
  }
  return false
}
