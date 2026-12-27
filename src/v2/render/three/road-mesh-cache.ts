import * as THREE from 'three'
import type { WorldViewV2 } from '@sceneweave/core'
import type { PlanRing } from './architecture.js'

export interface RoadFacet {
  points: PlanRing
  y0: number
  slopeX: number
  slopeZ: number
  height(x: number, z: number): number
}

type Cells = ReadonlyMap<number, readonly RoadFacet[]>
interface Ribbon {
  support: Float64Array
  template: THREE.BufferGeometry
}

/** Replay only fully draped ribbons. The ordered triangles in every queried
 * cell (including empty cells) determine both clipping and interpolation.
 * A bridge, off-map stretch or water gap needs its own live sampler. */
function matches(support: Float64Array, cells: Cells) {
  let k = 0
  while (k < support.length) {
    const facets = cells.get(support[k++])
    if ((facets?.length ?? 0) !== support[k++]) return false
    if (!facets) continue
    for (const { points, y0, slopeX, slopeZ } of facets) {
      if (support[k++] !== y0 || support[k++] !== slopeX || support[k++] !== slopeZ) return false
      for (const [x, z] of points) if (support[k++] !== x || support[k++] !== z) return false
    }
  }
  return true
}

function copy(geometry: THREE.BufferGeometry) {
  const next = new THREE.BufferGeometry().copy(geometry)
  next.userData = {}
  return next
}

export interface RoadMeshCache {
  scope: string
  ribbons: Map<string, Ribbon>
}

/** A new generation owns its output map. Superseded builders never write
 * into a newer scope. Keep at most 4 MiB of CPU templates per viewport. */
export function roadTemplates(cache: { roads?: RoadMeshCache }, view: WorldViewV2,
  ground?: { grid: { x: number[]; z: number[] }; cells: Cells }) {
  const old = cache.roads
  cache.roads = undefined
  if (!ground || view.privacyMasks.length || view.privacyVolumes?.length || !view.paths.length) return
  const { grid, cells } = ground
  const scope = JSON.stringify([view.sourceId, view.floor.id, view.audience, grid.x, grid.z])
  if (scope.length > 64000) return
  const previous = old?.scope === scope ? old.ribbons : undefined
  const ribbons = new Map<string, Ribbon>()
  cache.roads = { scope, ribbons }
  let bytes = scope.length * 2
  return (key: string) => {
    if (bytes >= 4 * 1024 * 1024 || key.length > 32000 || ribbons.size >= 128) return
    const hit = previous?.get(key)
    const save = (entry: Ribbon) => {
      const { template, support } = entry
      bytes += key.length * 2 + support.byteLength + (template.index?.array.byteLength ?? 0)
      for (const a of Object.values(template.attributes)) bytes += a.array.byteLength
      if (bytes <= 4 * 1024 * 1024) ribbons.set(key, entry)
    }
    if (hit && matches(hit.support, cells)) {
      save(hit)
      return { geometry: copy(hit.template) }
    }
    const visited = new Set<number>()
    return { visited, capture(geometry: THREE.BufferGeometry) {
      if (geometry.attributes.position.count > 32000 || visited.size > 4096) return
      const values: number[] = []
      for (const cell of visited) {
        const facets = cells.get(cell)
        values.push(cell, facets?.length ?? 0)
        if (!facets) continue
        for (const { points, y0, slopeX, slopeZ } of facets) {
          if (values.length > 128000) return
          values.push(y0, slopeX, slopeZ)
          for (const [x, z] of points) values.push(x, z)
        }
      }
      save({ support: new Float64Array(values), template: copy(geometry) })
    } }
  }
}
