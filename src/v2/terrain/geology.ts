import type { MultiPolygon } from 'polygon-clipping'
import {
  freezeSnapshot, isLayerHidden, sameJsonValue, type AudienceSceneV2, type BoundsMm, type Id, type PointMm, type SolidIntervalV2,
  type SpatialQueryOptionsV2, type SpatialSurfaceHitV2, type SpatialTraceHitV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { stitchFacets } from './excavation-weld.js'
import { gridCell, islandContacts, prepareCavity, prepareHostSteps, type Host } from './excavation.js'
import { finishTerrain } from './steps.js'
import { appendCell, bakeTile, facetNormal, tileExtents, type GeologyFacetV2, type GeologyTileV2, type TileExtent } from './excavation-mesh.js'
import { floatingClearanceRisk, groundPatches, roofSupport } from './floating.js'
import { overlaps, padBounds, pointBounds, segmentBounds, spatialIndex, type SpatialIndex } from './fluid-geometry.js'
import { sectionEdges, solidSlice } from './geology-slice.js'
import { projectSupportedView } from './geology-support.js'
import { bytesPerFacet, packTile, restoreTile, tileTransferBudget, type PackedTile } from './geology-transfer.js'
import { editorSceneInputs, gridSamples, pendingGround, pendingViews, projectionGeology as compiled, tilePublication } from './terrain-projection.js'

export type { GeologyFacetV2, GeologyTileV2 } from './excavation-mesh.js'

export interface GeologyV2 {
  readonly audience?: WorldViewV2['audience']
  readonly sourceId?: Id
  terrainIntervalsAt(terrainFloorId: Id, p: PointMm, stage: 'host' | 'excavated'): readonly SolidIntervalV2[]
  terrainSurfaceAt(terrainFloorId: Id, p: PointMm): SpatialSurfaceHitV2 | undefined
  traceSegment(fromMm: WorldPointMm, toMm: WorldPointMm, options?: SpatialQueryOptionsV2): SpatialTraceHitV2 | undefined
  groundAt(floorId: Id, p: PointMm, spaceId?: Id, supportElevationMm?: number): number | undefined
  tiles(terrainFloorId: Id, boundsMm?: BoundsMm): Iterable<GeologyTileV2>
  /** A void step is a cooperative pause. Only complete tiles enter the shared cache. */
  tileSteps(terrainFloorId: Id, boundsMm?: BoundsMm): Iterable<GeologyTileV2 | void>
  /** Optionally omit faces whose highest vertex cannot raise a known foundation. */
  facetsIn(terrainFloorId: Id, boundsMm: BoundsMm, aboveMm?: number): readonly GeologyFacetV2[]
  /** True rock cross-section, or the dry top surface as seen from above. */
  solidSlice(terrainFloorId: Id, elevationMm: number, kind?: 'solid' | 'surface', excavationIds?: readonly Id[]): MultiPolygon
  section(terrainFloorId: Id, elevationMm: number, excavationIds?: readonly Id[]): readonly [PointMm, PointMm][]
  patchShells(id: Id): ReadonlyMap<Id, 'contour' | 'legacy'>
  /** Shape decision for heightfield-only sculpted islands. */
  sculptedShell(id: Id): 'contour' | 'legacy' | undefined
  patchOutlines(terrainFloorId: Id): readonly (readonly PointMm[][])[]
  /** A support change here can also move the underside of a higher patch. */
  supportsPatchAbove(terrainFloorId: Id, outline: PointMm[]): boolean
}

type ProjectedScene = Pick<AudienceSceneV2, 'floors' | 'excavations'>
const byView = new WeakMap<WorldViewV2, GeologyV2>()
const supported = new WeakMap<AudienceSceneV2, AudienceSceneV2>()
const planOutlines = new WeakMap<WorldViewV2, ReturnType<GeologyV2['patchOutlines']>>()
// A presentation or glass edit must not evict the last welded terrain
// or its ray index. Key the last result by immutable source data, never
// by a project id. Weak references avoid pinning meshes to undo history.
const previousTerrain = new WeakMap<object, WeakRef<GeologyV2>>()
const terrainInputs = new WeakMap<GeologyV2, unknown>()
function geometryInputs(scene: ProjectedScene) {
  return [scene.excavations, scene.floors.map(v => [
    v.sourceId, v.audience, v.floor, v.boundsMm, v.escarpments, v.excavations, v.layers,
    v.rooms, v.walls, v.buildings, v.paths, v.terrainAreas, v.derivedRelations,
    v.relations, v.environment.landscape?.baseFloorId,
  ])]
}

export function hasSpatialGround(view: WorldViewV2): boolean {
  return view.floor.terrainDomain === 'none' || view.floor.terrainDomain === 'patches' ||
    !!view.escarpments?.length || !!view.floor.surfaceHostFloorId || !!view.excavations?.length ||
    view.environment.landscape?.baseFloorId === view.floor.id
}

/** Binding is intentionally ephemeral. A document, serialized scene or
 * different audience must never retain a pointer to unfiltered geology. */
export function bindGeologyToView(view: WorldViewV2, geology: GeologyV2) {
  if (geology.audience !== view.audience || geology.sourceId !== view.sourceId) throw new Error('地形与当前工程或受众不符。')
  byView.set(view, geology)
  return view
}

export function geologyForView(view: WorldViewV2): GeologyV2 {
  const pending = pendingViews.get(view)
  if (pending) return finishTerrain(pending())
  return byView.get(view) ?? compileGeology({ floors: [view], excavations: view.excavations ?? [] })
}

/** The plan clips height colours to the union of the authored paints.
 * Neither the fitted underside nor a supporting deck changes this union. */
export function planPatchOutlines(view: WorldViewV2) {
  if (!pendingViews.has(view)) return geologyForView(view).patchOutlines(view.floor.id)
  let outlines = planOutlines.get(view)
  if (!outlines) {
    outlines = groundPatches(view, () => undefined).map(patch => patch.rings.map(ring => ring.points))
    planOutlines.set(view, outlines)
  }
  return outlines
}

function facetBounds({ a, b, c }: GeologyFacetV2): BoundsMm {
  const x = Math.min(a.x, b.x, c.x), y = Math.min(a.y, b.y, c.y)
  return { x, y, width: Math.max(a.x, b.x, c.x) - x, height: Math.max(a.y, b.y, c.y) - y }
}

interface FaceIndex { head: Int32Array; prev: Int32Array; wide?: SpatialIndex<GeologyFacetV2> }
const faceIndexes = new WeakMap<GeologyTileV2, FaceIndex>()

// Keep the original 2.5D bins for small triangles. Merged faces crossing
// cell boundaries live in a second index keyed by their complete footprint.
type Ray = { origin: WorldPointMm; dx: number; dy: number; dz: number; limit: number }
function rayRange(origin: number, delta: number, left: number, right: number) {
  if (Math.abs(delta) < 1e-8) return left <= origin && origin <= right ? [0, 1] : undefined
  const first = (left - origin) / delta, last = (right - origin) / delta
  const lo = Math.max(0, Math.min(first, last)), hi = Math.min(1, Math.max(first, last))
  if (lo <= hi) return [lo, hi]
}

/** A small footprint or a 2D sight line may be queried before there is
 * any 3D renderer. Only generate cells it actually touches, through the
 * same cut kernel. Subsequent tile welding only subdivides these faces. */
const probes = new WeakMap<Host, Map<number, GeologyFacetV2[]>>()
function probe(host: Host, col: number, row: number, ray?: Ray, aboveMm?: number) {
  const { xs, ys, heightAt } = host.grid, index = row * xs.length + col
  if ((ray || aboveMm !== undefined) && (!host.relief.panels.length || !host.relief.index.search({
    x: xs[col], y: ys[row], width: xs[col + 1] - xs[col], height: ys[row + 1] - ys[row],
  }, () => true))) {
    const a = heightAt(index), b = heightAt(index + 1), c = heightAt(index + xs.length), d = heightAt(index + xs.length + 1)
    // The two affine triangles attain their maximum at a grid corner.
    // Subtracting voids or truncating a suspended base cannot raise it.
    const peak = Math.max(a, b, c, d)
    if (aboveMm !== undefined && Math.ceil(peak) <= aboveMm) return
    if (ray) {
      const start = ray.origin.elevationMm, end = start + ray.dz * ray.limit
      if (Math.min(start, end) > peak + 1e-5) return
      if (!host.patchy && Math.max(start, end) < Math.min(a, b, c, d) - 1e-5 && (!host.cuts.length ||
        !host.intersectsCavity({ x: xs[col], y: ys[row], width: xs[col + 1] - xs[col], height: ys[row + 1] - ys[row] }))) return
    }
  }
  let cache = probes.get(host)
  if (!cache) probes.set(host, cache = new Map())
  let faces = cache.get(index)
  if (!faces) {
    if (ray && host.cuts.length) {
      // Clip only the broad-phase test. Keep the original ray and full
      // precision for every entrance, jamb, arch and near-boundary cell.
      const { origin, dx, dy, dz, limit } = ray
      const x = rayRange(origin.x, dx, xs[col] - 1, xs[col + 1] + 1)
      const y = rayRange(origin.y, dy, ys[row] - 1, ys[row + 1] + 1)
      if (!x || !y) return
      const start = Math.max(x[0], y[0]), end = Math.min(x[1], y[1], limit)
      if (start > end) return
      const a = origin.elevationMm + dz * start, b = origin.elevationMm + dz * end
      if (host.insideCavity({ x: xs[col] - 1, y: ys[row] - 1, width: xs[col + 1] - xs[col] + 2,
        height: ys[row + 1] - ys[row] + 2 }, Math.min(a, b) - 1, Math.max(a, b) + 1)) return
    }
    if (cache.size >= 2048) cache.delete(cache.keys().next().value!)
    appendCell(host, faces = [], col, row)
    cache.set(index, faces)
  }
  return faces
}

function visitFaces(host: Host, extent: TileExtent, tile: GeologyTileV2 | undefined, bounds: BoundsMm,
  visit: (face: GeologyFacetV2) => void, ray?: Ray, aboveMm?: number) {
  const { xs, ys } = host.grid
  const { x: left, y: top } = extent
  const right = extent.endX - 1, bottom = extent.endY - 1
  const width = right - left + 1
  let index = tile && faceIndexes.get(tile)
  if (tile && !index) {
    const head = new Int32Array(width * (bottom - top + 1)).fill(-1)
    const prev = new Int32Array(tile.facets.length)
    const wide: GeologyFacetV2[] = []
    for (let k = 0; k < tile.facets.length; k++) {
      const { a, b, c } = tile.facets[k]
      const i = Math.min(right, Math.max(left, gridCell(xs, (a.x + b.x + c.x) / 3)))
      const j = Math.min(bottom, Math.max(top, gridCell(ys, (a.y + b.y + c.y) / 3)))
      if (host.relief.panels.length && (Math.min(a.x, b.x, c.x) < xs[i] || Math.max(a.x, b.x, c.x) > xs[i + 1] ||
        Math.min(a.y, b.y, c.y) < ys[j] || Math.max(a.y, b.y, c.y) > ys[j + 1])) {
        wide.push(tile.facets[k])
        continue
      }
      const cell = (j - top) * width + i - left
      prev[k] = head[cell]
      head[cell] = k
    }
    faceIndexes.set(tile, index = { head, prev, wide: wide.length ? spatialIndex(wide, facetBounds) : undefined })
  }
  index?.wide?.search(bounds, face => { visit(face) })
  const startX = Math.max(left, gridCell(xs, bounds.x - 1e-5)), startY = Math.max(top, gridCell(ys, bounds.y - 1e-5))
  const endX = Math.min(right, gridCell(xs, bounds.x + bounds.width + 1e-5))
  const endY = Math.min(bottom, gridCell(ys, bounds.y + bounds.height + 1e-5))
  for (let j = startY; j <= endY; j++) {
    let lo = startX, hi = endX
    if (ray && endX - startX >= 2) {
      const t = rayRange(ray.origin.y, ray.dy, ys[j] - 1e-5, ys[j + 1] + 1e-5)
      if (!t || ray.limit < t[0]) continue
      const a = ray.origin.x + ray.dx * t[0], b = ray.origin.x + ray.dx * Math.min(ray.limit, t[1])
      lo = Math.max(lo, gridCell(xs, Math.min(a, b) - 1e-5))
      hi = Math.min(hi, gridCell(xs, Math.max(a, b) + 1e-5))
    }
    for (let i = lo; i <= hi; i++) {
      if (tile && index) {
        for (let k = index.head[(j - top) * width + i - left]; k >= 0; k = index.prev[k]) visit(tile.facets[k])
      } else {
        const local = probe(host, i, j, ray, aboveMm)
        if (local) for (const face of local) visit(face)
      }
    }
  }
}

function intersection(from: WorldPointMm, dx: number, dy: number, dz: number, { a, b, c }: GeologyFacetV2) {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.elevationMm - a.elevationMm
  const vx = c.x - a.x, vy = c.y - a.y, vz = c.elevationMm - a.elevationMm
  const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx
  const determinant = ux * px + uy * py + uz * pz
  if (Math.abs(determinant) < 1e-9) return
  const tx = from.x - a.x, ty = from.y - a.y, tz = from.elevationMm - a.elevationMm
  const u = (tx * px + ty * py + tz * pz) / determinant
  if (u < -1e-8 || u > 1 + 1e-8) return
  const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux
  const v = (dx * qx + dy * qy + dz * qz) / determinant
  if (v < -1e-8 || u + v > 1 + 1e-8) return
  const t = (vx * qx + vy * qy + vz * qz) / determinant
  if (t > 1e-9 && t <= 1 + 1e-9) return Math.min(1, t)
}

/** Projections deep-copy bounds and samples on every edit. Keep only weak
 * references to the previous tile per audience and location, so switching
 * maps does not retain entire scenes. Compare exact local samples and
 * outlines, never a document revision or a lossy hash. */
const revisions = new Map<string, WeakRef<GeologyTileV2>>()
const signatures = new WeakMap<GeologyTileV2, string>()
const meshKeys = new WeakMap<GeologyTileV2, object>()

/** A renderer can reuse immutable numeric attributes between independent
 * restores. This key contains neither facets nor a projection reference. */
export function geologyMeshKey(tile: GeologyTileV2) {
  return meshKeys.get(tile)
}

// Bound detached staging across all projects, including undo history.
// Keep only the latest eligible source and charge both the exact input
// signature and the packed arrays. Weak ownership permits early collection.
type PublishedTile = { packet: PackedTile; key: object; neighbours?: object[] }
type TilePackets = { bytes: number; bySlot: Map<string, PublishedTile> }
const publications = new WeakMap<object, TilePackets>()
let currentPublication: WeakRef<object> | undefined
function stageTile(owner: object, slot: string, signature: string, tile: GeologyTileV2, neighbours?: object[], worker?: PackedTile) {
  let bank = publications.get(owner)
  if (!bank) {
    const previous = currentPublication?.deref()
    if (previous) publications.delete(previous)
    currentPublication = new WeakRef(owner)
    publications.set(owner, bank = { bytes: 0, bySlot: new Map() })
  }
  const payload = tile.facets.length * bytesPerFacet
  const bytes = payload + (slot.length + signature.length) * 2 + (neighbours?.length ?? 0) * 8
  if (payload > tileTransferBudget || bank.bytes + bytes > 3 * tileTransferBudget || bank.bySlot.size >= 1024) return
  // The worker already flattened each triangle before transfer. Copy its
  // validated buffers once instead of scanning all rehydrated points again.
  const packet = worker ? {
    slot, key: signature, boundsMm: { ...tile.boundsMm }, minElevationMm: tile.minElevationMm,
    maxElevationMm: tile.maxElevationMm, castsShadow: tile.castsShadow,
    labels: worker.labels.map(({ kind, entityId, spaceId, cliffId }) => ({ kind, entityId, spaceId, cliffId })),
    ids: worker.ids.slice(), coordinates: worker.coordinates.slice(),
  } : packTile({ slot, key: signature, tile })
  const key = {}
  meshKeys.set(tile, key)
  bank.bySlot.set(slot, { packet, key, neighbours })
  bank.bytes += bytes
}

function restorePublished(packet: PackedTile) {
  // A patch can miss one candidate extent entirely. Preserve its empty
  // slot in the ordered neighbourhood without relaxing wire validation.
  if (!packet.ids.length) return { boundsMm: { ...packet.boundsMm }, facets: [], castsShadow: packet.castsShadow,
    minElevationMm: packet.minElevationMm, maxElevationMm: packet.maxElevationMm }
  return restoreTile(packet)
}
const tileSources = new WeakMap<GeologyV2, { views: Map<Id, WorldViewV2>; hosts: Map<Id, Host> }>()
const ceilingByCell = new WeakMap<Host, Float64Array>()

/** A terrain planner can skip unrelated column attributes and request a
 * normal only for grade probes. Custom geology keeps its full solver. */
export function slopeGroundSampler(geology: GeologyV2, floorId: Id) {
  const host = tileSources.get(geology)?.hosts.get(floorId)
  if (host) return host.slopeGround
  return (p: PointMm) => {
    const span = geology.terrainIntervalsAt(floorId, p, 'excavated').at(-1)
    if (span?.top === 'ground' && span.topCliffId === undefined) return span
  }
}

/** Test the rear core against both the named host and its remaining rock
 * using the very same column. Material ownership does not affect either
 * test. A cavity can cut away one contact without removing the entire span. */
export function cliffRootAttached(geology: GeologyV2, floorId: Id, cliffId: Id, p: WorldPointMm) {
  const host = tileSources.get(geology)?.hosts.get(floorId)
  const z = p.elevationMm
  if (!host) {
    const inside = (span: SolidIntervalV2) => span.bottomElevationMm < z && z < span.topElevationMm
    return geology.terrainIntervalsAt(floorId, p, 'host').some(s =>
      (s.topCliffId === cliffId || s.bottomCliffId === cliffId) && inside(s)) &&
      geology.terrainIntervalsAt(floorId, p, 'excavated').some(inside)
  }
  const spans = host.column(p, 'host', true)
  const inside = ({ bottom, top }: typeof spans[number]) => (!bottom || bottom.value(p) < z) && z < top.value(p)
  if (!spans.some(s => (s.top.cliffId === cliffId || s.bottom?.cliffId === cliffId) && inside(s))) return false
  return !host.cuts.length || host.excavate(p, spans).some(inside)
}

/** A stone sitting over a lower floor needs only the highest whole-mm
 * clearance. Both ordinary triangles have the same XY bounds as their
 * cell. Cache their common ceiling without creating any temporary facets. */
export function clearanceCeiling(geology: GeologyV2, id: Id, box: BoundsMm, minimum: number) {
  const host = tileSources.get(geology)?.hosts.get(id)
  if (!host || host.patchy || host.cuts.length || host.relief.panels.length) {
    for (const { a, b, c } of geology.facetsIn(id, box, minimum)) {
      minimum = Math.max(minimum, Math.ceil(Math.max(a.elevationMm, b.elevationMm, c.elevationMm)))
    }
    return minimum
  }
  if (!overlaps(host.boundsMm, box)) return minimum
  const { xs, ys, heightAt } = host.grid
  let left = gridCell(xs, box.x - 1e-5), right = gridCell(xs, box.x + box.width + 1e-5)
  const top = gridCell(ys, box.y - 1e-5), bottom = gridCell(ys, box.y + box.height + 1e-5)
  while (left <= right && xs[left + 1] < box.x) left++
  while (right >= left && xs[right] > box.x + box.width) right--
  let levels = ceilingByCell.get(host)
  if (!levels) ceilingByCell.set(host, levels = new Float64Array(xs.length * ys.length).fill(NaN))
  for (let y = top; y <= bottom; y++) {
    if (ys[y] > box.y + box.height || ys[y + 1] < box.y) continue
    const last = y * xs.length + right
    for (let i = y * xs.length + left; i <= last; i++) {
      if (Number.isNaN(levels[i])) {
        const high = Math.max(heightAt(i), heightAt(i + 1), heightAt(i + xs.length), heightAt(i + xs.length + 1))
        // Match worldPoint's seam rounding before whole-mm clearance.
        levels[i] = Math.ceil(Math.round(high * 1e7) / 1e7)
      }
      minimum = Math.max(minimum, levels[i])
    }
  }
  return minimum
}
type Offer = { key: string } & ({ restore: () => GeologyTileV2 | undefined } | { takePacket: () => PackedTile })
const offeredTiles = new WeakMap<GeologyV2, ReadonlyMap<string, Offer>>()

/** Optional, short-lived results from an independent compile of this same
 * projection. Never populate the persistent cache until the local inputs
 * have been checked. The owner can drop all unused offers at once. */
export function offerGeologyTiles(geology: GeologyV2, offers: ReadonlyMap<string, Offer>) {
  offeredTiles.set(geology, offers)
  return () => {
    if (offeredTiles.get(geology) === offers) offeredTiles.delete(geology)
  }
}

function tileSlot(view: WorldViewV2, { x, y }: TileExtent) {
  return JSON.stringify([view.sourceId, view.audience, view.floor.id, x, y])
}

/** Panel intersections dominate cliff meshing. Start with the densest
 * windows and leave the regular grid to the sequential consumer. Baking a
 * candidate must not publish a tile into the worker's spatial query index. */
export function* detailedGeologyTiles(geology: GeologyV2, floorId: Id) {
  const source = tileSources.get(geology)
  const host = source?.hosts.get(floorId), view = source?.views.get(floorId)
  if (!host?.relief.panels.length || !view) return
  const jobs: { extent: TileExtent; count: number }[] = []
  let peak = 0
  for (const extent of tileExtents(host, host.boundsMm)) {
    let count = 0
    host.relief.index.search(extent.boundsMm, () => { count++ })
    // Excavations cut each intersecting panel into extra ceiling and
    // jamb fragments. Ordinary ridge ends rarely repay an early bake.
    if (count < 32) continue
    if (host.candidates(extent.boundsMm).cuts.length) count *= 2
    peak = Math.max(peak, count)
    jobs.push({ extent, count })
  }
  // Within each factor-of-two density band, keep the same row-major
  // order as tileSteps. A late result for an early tile is wasted work.
  const band = (count: number) => Math.floor(Math.log2(peak / count))
  jobs.sort((a, b) => band(a.count) - band(b.count))
  for (const { extent } of jobs) {
    const tile = yield* cachedTile(host, view, extent)
    if (tile.facets.length > 2048) yield { slot: tileSlot(view, extent), key: signatures.get(tile)!, tile }
  }
}

const areaBounds = new WeakMap<readonly PointMm[], BoundsMm>()
function footprint(points: readonly PointMm[]) {
  const previous = areaBounds.get(points)
  if (previous) return previous
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const p of points) {
    x = Math.min(x, p.x); y = Math.min(y, p.y)
    right = Math.max(right, p.x); bottom = Math.max(bottom, p.y)
  }
  const box = { x, y, width: right - x, height: bottom - y }
  areaBounds.set(points, box)
  return box
}

function touchesTile(ring: readonly PointMm[], margin: BoundsMm) {
  for (let i = 0; i < ring.length; i++) {
    if (overlaps(margin, segmentBounds(ring[i], ring[(i + 1) % ring.length]))) return true
  }
  return false
}

function* cachedTile(host: Host, view: WorldViewV2, extent: TileExtent, offers?: ReadonlyMap<string, Offer>, owner?: object) {
  const { x, y, endX, endY, boundsMm } = extent
  const { grid } = host
  const margin = padBounds(boundsMm, grid.step)
  const local = host.candidates(margin)
  const samples: number[] = []
  const fromX = Math.max(0, x - 1), fromY = Math.max(0, y - 1)
  const toX = Math.min(grid.xs.length - 1, endX + 1), toY = Math.min(grid.ys.length - 1, endY + 1)
  for (let j = fromY; j <= toY; j++) for (let i = fromX; i <= toX; i++) samples.push(grid.heightAt(j * grid.xs.length + i))
  // Multiple small patches can share a tile. Only sample the base planes
  // of cells that intersect that particular outline and their common rim.
  for (const patch of local.patches) {
    if (patch.shell) continue
    const b = patch.rings[0].bounds
    const left = Math.max(fromX, gridCell(grid.xs, b.x - 1e-5)), top = Math.max(fromY, gridCell(grid.ys, b.y - 1e-5))
    const right = Math.min(toX, 1 + gridCell(grid.xs, b.x + b.width + 1e-5))
    const bottom = Math.min(toY, 1 + gridCell(grid.ys, b.y + b.height + 1e-5))
    for (let j = top; j <= bottom; j++) for (let i = left; i <= right; i++) samples.push(grid.heightAt(j * grid.xs.length + i, patch))
  }
  const areas = view.terrainAreas.filter(area => overlaps(margin, footprint(area.polygonMm)) && !isLayerHidden(view.layers, area.layerId))
  const water = view.derivedRelations?.waterRegions?.flatMap(region => region.fragments.flatMap(fragment =>
    fragment.polygons.filter(poly => overlaps(margin, footprint(poly.outerMm))).map(poly => [fragment.sourceId, poly] as const)))
  const key = JSON.stringify([boundsMm, grid.xs.slice(fromX, endX + 2), grid.ys.slice(fromY, endY + 2), host.patchy,
    // Finish colour and entrance framing belong to the renderer. They do
    // not move a seam or change which excavation owns a collision facet.
    samples, view.escarpments, local.patches.map(p => p.shell?.facetsIn(margin).map(f => [f.a, f.b, f.c, host.broad.has(f)])), local.cuts.map(({ cavity: c }) => [c.id, c.floorId, c.terrainFloorId, c.polygonMm,
      c.bottomElevationMm, c.clearHeightMm, c.ceiling]), local.patches.map(p => [p.areaId, p.support, p.rings.map(r => r.points)]),
    areas.map(area => [area.id, area.spaceId, area.kind, area.priority, area.elevationMm, area.polygonMm]), water])
  const slot = tileSlot(view, extent)
  const last = revisions.get(slot)?.deref()
  if (last && signatures.get(last) === key) return last
  // With no boundary in the halo every cell has the same priority winner.
  // Include effective water holes as well as authored area outlines.
  const uniformFinish = !host.patchy && !local.cuts.length && !areas.some(a => touchesTile(a.polygonMm, margin)) &&
    !water?.some(([, poly]) => touchesTile(poly.outerMm, margin) || poly.holesMm.some(ring => touchesTile(ring, margin)))
  const offer = offers?.get(slot)
  const published = owner && view.audience === 'player' ? publications.get(owner)?.bySlot.get(slot) : undefined
  const restored = published?.packet.key === key ? restorePublished(published.packet) : undefined
  const candidate = !restored && offer?.key === key && 'takePacket' in offer ? offer.takePacket() : undefined
  const worker = candidate?.key === key && candidate.slot === slot ? candidate : undefined
  const staged = restored ?? (worker ? restoreTile(worker) : offer?.key === key && 'restore' in offer ? offer.restore() : undefined)
  const tile = staged && sameJsonValue(staged.boundsMm, boundsMm) ? staged : yield* bakeTile(host, extent, margin, local, uniformFinish)
  if (restored === tile && published) meshKeys.set(tile, published.key)
  if (owner && view.audience === 'gm' && (tile !== staged || worker)) {
    stageTile(owner, JSON.stringify([view.sourceId, 'player', view.floor.id, x, y]), key, tile, undefined,
      tile === staged ? worker : undefined)
  }
  if (revisions.size >= 1024) revisions.delete(revisions.keys().next().value!)
  revisions.set(slot, new WeakRef(tile))
  signatures.set(tile, key)
  return tile
}

export function compileGeology(scene: ProjectedScene): GeologyV2 {
  return finishTerrain(compileGeologySteps(scene))
}

export function* compileGeologySteps(scene: ProjectedScene): Generator<void, GeologyV2> {
  const previous = compiled.get(scene)
  if (previous) return previous
  const pending = pendingGround.get(scene)
  if (pending) return yield* pending()
  const { sourceId, audience } = scene.floors[0] ?? {}
  const views = new Map(scene.floors.map(view => [view.floor.id, view]))
  for (const view of views.values()) {
    if (view.sourceId !== sourceId || view.audience !== audience) throw new Error('不能混用不同工程或受众的地表。')
  }
  const key = audience === 'gm' && scene.floors.find(v => v.floor.heightfield)?.floor.heightfield?.rleMm
  const anchor = key && Object.isFrozen(key) ? key : undefined
  const cavities = scene.excavations.filter(cut => (audience !== 'player' || cut.visibility === 'public') &&
    !isLayerHidden(views.get(cut.floorId)?.layers, cut.layerId)).map(prepareCavity)
  const ordered = scene.floors.toSorted((a, b) => a.floor.elevationMm - b.floor.elevationMm || a.floor.index - b.floor.index)
  const hosts = new Map<Id, Host>()
  const tilesByHost = new Map<Id, Map<number, GeologyTileV2>>()
  const cutsById = new Map(cavities.map(c => [c.cavity.id, c]))
  const decks = ordered.some(v => v.floor.terrainDomain === 'patches') ? roofSupport(ordered) : undefined

  const occupied = decks && floatingClearanceRisk(ordered, id => hosts.get(id)?.high)
  for (const view of ordered) {
    if (view.floor.terrainDomain === 'none') continue
    const beneath = [...hosts.values()].filter(h => h.floor.elevationMm < view.floor.elevationMm)
    const host = yield* prepareHostSteps(view, cavities, (p, top, margin) => {
      let support = decks?.(p, top, margin)
      for (const lower of beneath) {
        if (!lower.patchy && !lower.cuts.length && !lower.relief.panels.length) {
          if (!overlaps(lower.boundsMm, pointBounds(p))) continue
          const level = lower.grid.surfaceLevel(p)
          if (level <= top + 350 && level > (support ?? -Infinity)) support = level
          continue
        }
        for (const span of lower.intervals(p)) {
          if (span.topElevationMm <= top + 350 && span.topElevationMm > (support ?? -Infinity)) support = span.topElevationMm
        }
      }
      return support
    }, (bounds, minimum, maximum) => !!occupied?.(view.floor.id, bounds, minimum, maximum)
      || beneath.some(h => h.high > minimum - 2200 && overlaps(h.boundsMm, bounds))
      || ordered.some(v => v.rooms.some(r => overlaps(footprint(r.polygonMm), bounds))))
    hosts.set(view.floor.id, host)
    tilesByHost.set(view.floor.id, new Map())
    yield
  }
  const ready = compiled.get(scene)
  if (ready) return ready

  // Geometry sharing depends on the final shell decision. Moving an object
  // with ample overhead clearance must not rebuild a multi-floor island.
  const inputs = anchor ? [geometryInputs(scene), [...hosts.values()].map(h => h.patches.map(p => !!p.shell))] : undefined
  const reuse = anchor && previousTerrain.get(anchor)?.deref()
  if (reuse && sameJsonValue(terrainInputs.get(reuse), inputs)) {
    compiled.set(scene, reuse)
    for (const view of views.values()) bindGeologyToView(view, reuse)
    return reuse
  }
  const broadTiles = new Map<Host, GeologyTileV2>()
  function* tileSteps(id: Id, boundsMm?: BoundsMm) {
    const host = hosts.get(id)
    if (!host) return
    const cache = tilesByHost.get(id)!
    for (const extent of tileExtents(host, boundsMm ?? host.boundsMm)) {
      const index = extent.y * host.grid.xs.length + extent.x
      let tile = cache.get(index)
      if (!tile) {
        const built = yield* cachedTile(host, views.get(id)!, extent, offeredTiles.get(result), tilePublication.get(result))
        tile = cache.get(index) ?? built
        cache.set(index, tile)
      }
      yield tile
    }
    if (!host.broad.size) return
    let wide = broadTiles.get(host)
    if (!wide && !boundsMm) {
      // Every local signature already includes the exact intersecting
      // shell faces. Depend on the entire set in halo traversal order.
      const owner = tilePublication.get(result)
      const slot = JSON.stringify([sourceId, 'player', id, 'shell'])
      const signature = JSON.stringify([host.boundsMm, host.low, host.high, host.broad.size])
      const neighbours: object[] = []
      if (owner) for (const tile of cache.values()) {
        const key = meshKeys.get(tile)
        if (!key) break
        neighbours.push(key)
      }
      const complete = owner && neighbours.length === cache.size
      const staged = complete && audience === 'player' ? publications.get(owner)?.bySlot.get(slot) : undefined
      if (staged?.packet.key === signature && staged.neighbours?.length === neighbours.length &&
        neighbours.every((key, i) => key === staged.neighbours![i])) {
        wide = restoreTile(staged.packet)
        if (wide) meshKeys.set(wide, staged.key)
      }
      if (!wide) {
        const facets = [...host.broad]
        const count = facets.length
        // Conform the original large triangles to the exact carved seams.
        // This only splits an edge, it never samples the underside on a grid.
        for (const part of cache.values()) for (const f of part.facets) {
          if (f.kind !== 'ground' || f.cliffId) facets.push(f)
        }
        yield* stitchFacets(facets, count, true)
        wide = { boundsMm: host.boundsMm, facets, minElevationMm: host.low, maxElevationMm: host.high, castsShadow: true }
        if (complete && audience === 'gm') stageTile(owner, slot, signature, wide, neighbours)
      }
      broadTiles.set(host, wide)
    }
    if (wide && !boundsMm) yield wide
    else {
      const faces: GeologyFacetV2[] = []
      host.broadIndex.search(boundsMm!, f => { faces.push(f) })
      if (faces.length) yield { boundsMm: host.boundsMm, facets: faces, minElevationMm: host.low, maxElevationMm: host.high, castsShadow: true }
    }
  }

  function* tiles(id: Id, boundsMm?: BoundsMm) {
    for (const step of tileSteps(id, boundsMm)) if (step) yield step
  }

  function visitRegion(id: Id, bounds: BoundsMm, visit: (face: GeologyFacetV2) => void, ray?: Ray, aboveMm?: number) {
    const host = hosts.get(id)
    if (!host) return
    const cache = tilesByHost.get(id)!
    host.broadIndex.search(bounds, face => { visit(face) })
    for (const extent of tileExtents(host, bounds)) {
      const tile = cache.get(extent.y * host.grid.xs.length + extent.x)
      if (tile && aboveMm !== undefined && tile.maxElevationMm <= aboveMm) continue
      if (ray) {
        const { x, y, width, height } = extent.boundsMm
        const xRange = rayRange(ray.origin.x, ray.dx, x - 1e-5, x + width + 1e-5)
        const yRange = rayRange(ray.origin.y, ray.dy, y - 1e-5, y + height + 1e-5)
        if (!xRange || !yRange) continue
        const lo = Math.max(xRange[0], yRange[0])
        const hi = Math.min(xRange[1], yRange[1], ray.limit)
        if (lo > hi) continue
        if (tile) {
          const a = ray.origin.elevationMm + ray.dz * lo, b = ray.origin.elevationMm + ray.dz * hi
          if (Math.max(a, b) < tile.minElevationMm - 1e-5 || Math.min(a, b) > tile.maxElevationMm + 1e-5) continue
        }
      }
      visitFaces(host, extent, tile, bounds, visit, ray, aboveMm)
    }
  }

  function traceSegment(from: WorldPointMm, to: WorldPointMm, options?: SpatialQueryOptionsV2) {
    const bounds = padBounds(segmentBounds(from, to), 1e-5)
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.elevationMm - from.elevationMm
    const length = Math.hypot(dx, dy, dz)
    const ray = { origin: from, dx, dy, dz, limit: 1 }
    let hit: SpatialTraceHitV2 | undefined
    const hostId = options?.floorId && views.get(options.floorId)?.floor.surfaceHostFloorId
    const cut = options?.spaceId && cutsById.get(options.spaceId)
    for (const [id, host] of hosts) {
      if (!rayRange(from.elevationMm, dz, host.low - 1e-5, host.high + 1e-5)) continue
      if (options?.floorId && id !== options.floorId && id !== hostId &&
          !(cut && cut.cavity.terrainFloorId === id) && !host.cuts.some(c => c.cavity.floorId === options.floorId)) continue
      visitRegion(id, bounds, face => {
        if (options?.excludeEntityId && face.entityId === options.excludeEntityId) return
        const t = intersection(from, dx, dy, dz, face)
        if (t === undefined || hit && hit.t <= t) return
        ray.limit = t
        hit = { t, distanceMm: length * t, floorId: id, kind: face.kind, normal: facetNormal(face),
          pointMm: { x: from.x + dx * t, y: from.y + dy * t, elevationMm: from.elevationMm + dz * t },
          ...(face.entityId && { entityId: face.entityId }), ...(face.spaceId && { spaceId: face.spaceId }) }
      }, ray)
    }
    return hit
  }

  const slices = new Map<string, MultiPolygon>()
  function slice(id: Id, level: number, kind: 'solid' | 'surface' = 'solid', excavationIds?: readonly Id[]) {
    const host = hosts.get(id)
    if (!host) return []
    const key = JSON.stringify([id, level, kind, excavationIds])
    let polygons = slices.get(key)
    if (!polygons) {
      if (slices.size >= 16) slices.delete(slices.keys().next().value!)
      slices.set(key, polygons = solidSlice(host, level, kind, excavationIds))
    }
    return polygons
  }

  const result: GeologyV2 = {
    sourceId, audience, tiles, tileSteps, traceSegment,
    terrainIntervalsAt: (id, p, stage) => hosts.get(id)?.intervals(p, stage) ?? [],
    terrainSurfaceAt: (id, p) => hosts.get(id)?.surface(p),
    facetsIn(id, bounds, aboveMm) {
      const faces: GeologyFacetV2[] = []
      visitRegion(id, bounds, face => {
        if (aboveMm !== undefined && Math.max(face.a.elevationMm, face.b.elevationMm, face.c.elevationMm) <= aboveMm) return
        const { a, b, c } = face
        const x = Math.min(a.x, b.x, c.x), y = Math.min(a.y, b.y, c.y)
        if (x <= bounds.x + bounds.width && y <= bounds.y + bounds.height &&
          bounds.x <= x + (Math.max(a.x, b.x, c.x) - x) && bounds.y <= y + (Math.max(a.y, b.y, c.y) - y)) faces.push(face)
      }, undefined, aboveMm)
      return faces
    },
    groundAt(id, p, spaceId, supportElevationMm) {
      const floor = views.get(id)?.floor
      if (!floor || !overlaps(floor.boundsMm, pointBounds(p))) return
      const cut = spaceId && cutsById.get(spaceId)
      if (cut && cut.cavity.floorId === id && cut.ring.contains(p)) {
        const level = cut.bottom()
        return hosts.get(cut.cavity.terrainFloorId)?.column(p, 'excavated', true).find(span =>
          Math.abs(span.top.value(p) - level) < 1e-6)?.top.value(p)
      }
      if (!floor.surfaceHostFloorId && floor.terrainDomain === 'none') return floor.elevationMm
      const host = hosts.get(floor.surfaceHostFloorId ?? id)
      if (!host || !overlaps(host.boundsMm, pointBounds(p))) return
      // A foundation only needs the top of the column. Away from cuts
      // and panels the underside and the two normals cannot affect it.
      if ((!host.cuts.length || !host.intersectsCavity(pointBounds(p))) &&
        (!host.relief.panels.length || !host.relief.index.search(pointBounds(p, 1e-6), () => true))) {
        return !host.patchy || host.patchAt(p) ? host.grid.surfaceLevel(p) : undefined
      }
      // Support only reads heights and the kind of the upper face.
      // Preserve the exact excavated order without resolving finish IDs.
      const spans = host.column(p, 'excavated', true)
      if (spans.length > 1 && host.relief.panels.length) {
        const limit = (supportElevationMm ?? floor.elevationMm) + 350
        const support = spans.findLast(s => s.top.value(p) <= limit && s.top.kind !== 'excavation-floor')
        if (support) return support.top.value(p)
      }
      return spans.at(-1)?.top.value(p)
    },
    solidSlice: slice,
    section: (id, level, ids) => hosts.has(id) ? sectionEdges(hosts.get(id)!, slice(id, level, 'solid', ids)) : [],
    patchShells(id) {
      const result = new Map<Id, 'legacy' | 'contour'>()
      const groups = hosts.get(id)?.patches.filter(p => p.sourceAreaIds?.length && p.support.mode !== 'grounded') ?? []
      for (const p of groups) for (const key of p.sourceAreaIds!) {
        if (result.get(key) !== 'legacy') result.set(key, p.shell ? 'contour' : 'legacy')
      }
      // All fragments of one user-drawn area share a single support mode.
      let changed = true
      while (changed) {
        changed = false
        for (const { sourceAreaIds: keys } of groups) if (keys!.some(k => result.get(k) === 'legacy')) {
          for (const k of keys!) if (result.get(k) !== 'legacy') { result.set(k, 'legacy'); changed = true }
        }
      }
      return result
    },
    sculptedShell(id) {
      const patches = hosts.get(id)?.patches.filter(patch => patch.areaId === undefined) ?? []
      if (!patches.length) return undefined
      return patches.every(patch => !!patch.shell) ? 'contour' : 'legacy'
    },
    patchOutlines: id => hosts.get(id)?.patches.map(patch => patch.rings.map(ring => ring.points)) ?? [],
    supportsPatchAbove(id, outline) {
      const host = hosts.get(id)
      if (!host) return false
      const bounds = footprint(outline)
      for (const upper of hosts.values()) {
        if (!upper.patchy || upper.floor.elevationMm <= host.floor.elevationMm) continue
        // An edge vertex is interpolated from the stations of its grid cell.
        const area = padBounds(bounds, upper.grid.step)
        if (upper.candidates(area).patches.some(p => p.support.mode !== 'grounded')) return true
      }
      return false
    },
  }
  tileSources.set(result, { views, hosts })
  gridSamples.set(result, new Map(Array.from(hosts, ([id, host]) => [id, host.grid.samples])))
  compiled.set(scene, result)
  if (decks) {
    const contacts = new Map<Id, NonNullable<Host['contact']>>()
    for (const [id, host] of hosts) if (host.contact) contacts.set(id, host.contact)
    if (contacts.size) islandContacts.set(result, contacts)
  }
  if (anchor) {
    terrainInputs.set(result, inputs)
    previousTerrain.set(anchor, new WeakRef(result))
  }
  for (const view of views.values()) bindGeologyToView(view, result)
  return result
}

/** Project once, after audience filtering. Neither the document nor its
 * shared rooms/walls are changed, including when the terrain host is hidden. */
export function resolveSupportedFloors(scene: AudienceSceneV2): AudienceSceneV2 {
  return finishTerrain(resolveSupportedFloorSteps(scene))
}

export function* resolveSupportedFloorSteps(scene: AudienceSceneV2): Generator<void, AudienceSceneV2> {
  const prior = supported.get(scene)
  if (prior) return prior
  if (!scene.floors.some(v => v.floor.surfaceHostFloorId || v.rooms.some(room => room.supportElevationMm !== undefined))) return scene
  const source = yield* compileGeologySteps(scene)
  const floors: WorldViewV2[] = []
  for (const view of scene.floors) floors.push(yield* projectSupportedView(view, source))
  const ready = supported.get(scene)
  if (ready) return ready
  const result = { ...scene, floors }
  // Foundation projection also creates new arrays when every lift is zero.
  // In that case the source already owns the exact fitted shells and panels.
  // Projecting rooms on a terrain-free storey cannot move the underlying
  // bed. Suspended patches still depend on its roofs and clearance.
  const decks = scene.floors.some(v => v.floor.terrainDomain === 'patches')
  if (scene.floors.every((v, i) => v === floors[i] ||
    (!decks && v.floor.terrainDomain === 'none') || sameJsonValue(v, floors[i]))) {
    compiled.set(result, source)
    for (const view of result.floors) bindGeologyToView(view, source)
  }
  if (editorSceneInputs.has(scene)) freezeSnapshot(result)
  supported.set(scene, result)
  supported.set(result, result)
  return result
}
