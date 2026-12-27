import type { BoundsMm } from '@sceneweave/core'
import type { GeologyFacetV2, GeologyTileV2 } from './excavation-mesh.js'

type Label = Pick<GeologyFacetV2, 'kind' | 'entityId' | 'spaceId' | 'cliffId'>
export interface PackedTile {
  slot: string
  key: string
  boundsMm: BoundsMm
  minElevationMm: number
  maxElevationMm: number
  castsShadow: boolean
  labels: Label[]
  ids: Uint32Array<ArrayBuffer>
  coordinates: Float64Array<ArrayBuffer>
}

// Bound the transferred geometry buffers across all floors. Keep double
// precision for sub-mm seams and exact collision tests.
export const tileTransferBudget = 8 * 1024 * 1024
export const bytesPerFacet = 9 * Float64Array.BYTES_PER_ELEMENT + Uint32Array.BYTES_PER_ELEMENT

export function packTile({ slot, key, tile }: { slot: string; key: string; tile: GeologyTileV2 }): PackedTile {
  const { facets, boundsMm, minElevationMm, maxElevationMm, castsShadow } = tile
  const coordinates = new Float64Array(9 * facets.length), ids = new Uint32Array(facets.length)
  const labels: Label[] = [], lookup = new Map<string, number>()
  let last: Label | undefined, index = 0
  for (let i = 0, j = 0; i < facets.length; i++) {
    const { a, b, c, kind, entityId, spaceId, cliffId } = facets[i]
    if (!last || kind !== last.kind || entityId !== last.entityId || spaceId !== last.spaceId || cliffId !== last.cliffId) {
      const label = JSON.stringify([kind, entityId, spaceId, cliffId])
      const cached = lookup.get(label)
      if (cached === undefined) {
        index = labels.length
        lookup.set(label, index)
        labels.push({ kind, entityId, spaceId, cliffId })
      } else index = cached
      last = labels[index]
    }
    ids[i] = index
    coordinates[j++] = a.x
    coordinates[j++] = a.y
    coordinates[j++] = a.elevationMm
    coordinates[j++] = b.x
    coordinates[j++] = b.y
    coordinates[j++] = b.elevationMm
    coordinates[j++] = c.x
    coordinates[j++] = c.y
    coordinates[j++] = c.elevationMm
  }
  return { slot, key, boundsMm: { ...boundsMm }, minElevationMm, maxElevationMm, castsShadow, labels, ids, coordinates }
}

/** Rehydrate on a confirmed cache miss only. Preserve facet order, winding,
 * ownership and all three coordinate components without a structured clone
 * of thousands of small JS objects on the main thread. */
export function restoreTile(packet: PackedTile): GeologyTileV2 | undefined {
  const { coordinates, ids, labels, boundsMm, minElevationMm, maxElevationMm, castsShadow } = packet
  if (!(coordinates instanceof Float64Array) || !(ids instanceof Uint32Array) || !Array.isArray(labels) ||
    !ids.length || coordinates.length !== ids.length * 9 || ids.length * bytesPerFacet > tileTransferBudget ||
    !Number.isFinite(minElevationMm) || !Number.isFinite(maxElevationMm) || minElevationMm > maxElevationMm ||
    typeof castsShadow !== 'boolean') return
  const facets: GeologyFacetV2[] = new Array(ids.length)
  for (let i = 0, j = 0; i < ids.length; i++) {
    const label = labels[ids[i]]
    if (!label) return
    const a = { x: coordinates[j++], y: coordinates[j++], elevationMm: coordinates[j++] }
    const b = { x: coordinates[j++], y: coordinates[j++], elevationMm: coordinates[j++] }
    const c = { x: coordinates[j++], y: coordinates[j++], elevationMm: coordinates[j++] }
    if (!Number.isFinite(a.x + a.y + a.elevationMm + b.x + b.y + b.elevationMm + c.x + c.y + c.elevationMm)) return
    const face: GeologyFacetV2 = { a, b, c, kind: label.kind }
    if (label.entityId !== undefined) face.entityId = label.entityId
    if (label.spaceId !== undefined) face.spaceId = label.spaceId
    if (label.cliffId !== undefined) face.cliffId = label.cliffId
    facets[i] = face
  }
  return { boundsMm: { ...boundsMm }, facets, castsShadow, minElevationMm, maxElevationMm }
}
