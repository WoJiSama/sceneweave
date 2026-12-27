import type { TerrainHeightfieldV2, WorldViewV2 } from '@sceneweave/core'

export type GroundRuns = [TerrainHeightfieldV2, Int32Array<ArrayBuffer>][]

/** A single message may contain several filtered floors. Structured
 * cloning preserves the alias between each run list and its heightfield.
 * Only the new numeric buffers are transferred, never editor storage. */
export function createGroundTransfer() {
  const runs: GroundRuns = [], buffers: ArrayBuffer[] = []

  function packField(field?: TerrainHeightfieldV2) {
    if (!field || !Array.isArray(field.rleMm) || field.rleMm.length < 4096) return field
    const data = new Int32Array(field.rleMm.length)
    for (let i = 0; i < data.length; i++) {
      const value = field.rleMm[i]
      data[i] = value
      // Never coerce an invalid draft into a valid heightfield.
      if (!Object.is(value, data[i])) return field
    }
    const packed = { ...field, rleMm: [] }
    runs.push([packed, data])
    buffers.push(data.buffer)
    return packed
  }

  function pack(view: WorldViewV2): WorldViewV2 {
    // The sculpt history can exceed the entire sampled heightfield.
    // Terrain workers use finished heights, never handles or weather paint.
    const floor = { ...view.floor, heightfield: packField(view.floor.heightfield),
      terrainLandforms: undefined, environmentPaint: undefined, underlay: undefined }
    return { ...view, floor, assets: {}, extensions: undefined, notes: [], lights: [] }
  }
  return { pack, runs, buffers }
}

/** Restore the ordinary schema input before any sampling or validation. */
export function restoreGroundRuns(packet: { runs?: GroundRuns }) {
  for (const [field, data] of packet.runs ?? []) {
    const values = new Array<number>(data.length)
    for (let i = 0; i < data.length; i++) values[i] = data[i]
    field.rleMm = values
  }
  delete packet.runs
}
