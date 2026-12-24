import {
  isLayerHidden, pointInResolvedMask, type AudienceSceneV2, type PointMm, type ResolvedMaskPolygonV2,
  type TerrainExcavationV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import type { PortalApertureV3 } from './a4-types.js'
import { rockVertexIndex, unpairedRockEdges } from './excavation-weld.js'
import { compileGeology, geologyForView, type GeologyFacetV2, type GeologyV2 } from './geology.js'

interface RimEdge {
  a: WorldPointMm
  b: WorldPointMm
  face: GeologyFacetV2
}

function* boundary(geology: GeologyV2, floorId: string, cuts: Map<string, TerrainExcavationV2>) {
  const faces: GeologyFacetV2[] = []
  // On a detached public host, avoid rebuilding distant GM tiles.
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const cut of cuts.values()) for (const p of cut.polygonMm) {
    x = Math.min(x, p.x); y = Math.min(y, p.y)
    right = Math.max(right, p.x); bottom = Math.max(bottom, p.y)
  }
  for (const tile of geology.tiles(floorId, { x, y, width: right - x, height: bottom - y })) {
    for (const face of tile.facets) if (face.spaceId && cuts.has(face.spaceId)) faces.push(face)
  }
  // Pair across tiles AND cut owners, including floor edges. An adjacent
  // chamber's shared jamb must never turn into an exterior aperture.
  const weld = unpairedRockEdges(faces, 1e-4)
  let result = weld.next()
  while (!result.done) result = weld.next()
  for (const side of result.value.unmatched.values()) {
    const face = faces[Math.floor(side / 3)], i = side % 3
    yield { face, a: i === 0 ? face.a : i === 1 ? face.b : face.c, b: i === 0 ? face.b : i === 1 ? face.c : face.a }
  }
}

function* loops(edges: Iterable<RimEdge>) {
  const vertex = rockVertexIndex(1e-4)
  const adjacent = new Map<number, RimEdge[]>()
  for (const edge of edges) for (const p of [edge.a, edge.b]) {
    const k = vertex(p)
    const list = adjacent.get(k)
    if (list) list.push(edge)
    else adjacent.set(k, [edge])
  }
  for (const first of adjacent.keys()) {
    const component = new Set<RimEdge>(), stack = [first]
    let closed = true
    while (stack.length) {
      const k = stack.pop()!, links = adjacent.get(k)
      if (!links) continue
      adjacent.delete(k)
      if (links.length % 2) closed = false
      for (const edge of links) {
        if (component.has(edge)) continue
        component.add(edge)
        stack.push(vertex(edge.a) === k ? vertex(edge.b) : vertex(edge.a))
      }
    }
    if (closed) yield component
  }
}

// Intersect the jambs below the spring line. A sloping bank can carry
// the sill out across the approach, or the upper lip up onto a plateau.
// Neither is a good estimator of the horizontal plane of the mouth.
function fit(edges: Set<RimEdge>, cuts: Map<string, TerrainExcavationV2>, geology: GeologyV2) {
  let sill = Infinity, crown = -Infinity
  for (const { a, b } of edges) {
    sill = Math.min(sill, a.elevationMm, b.elevationMm)
    crown = Math.max(crown, a.elevationMm, b.elevationMm)
  }
  const height = crown - sill
  const jambs: (PointMm & { cut: TerrainExcavationV2 })[] = []
  const level = sill + height * .25
  for (const { a, b, face } of edges) {
    if ((a.elevationMm > level) === (b.elevationMm > level)) continue
    const t = (level - a.elevationMm) / (b.elevationMm - a.elevationMm)
    const cut = face.spaceId && cuts.get(face.spaceId)
    if (!cut) return
    jambs.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), cut })
  }
  if (jambs.length !== 2) return
  jambs.sort((a, b) => a.x - b.x || a.y - b.y)
  const [a, b] = jambs, cut = a.cut
  // Ignore sub-sill slivers from the intersection with a rugged host.
  if (height < Math.min(250, cut.clearHeightMm * .1)) return
  const width = Math.hypot(b.x - a.x, b.y - a.y)
  if (width < 1) return
  const nx = (b.y - a.y) / width, ny = (a.x - b.x) / width
  const x = (a.x + b.x) * .5, y = (a.y + b.y) * .5
  function solid(d: number, stage: 'host' | 'excavated') {
    return geology.terrainIntervalsAt(cut.terrainFloorId, { x: x + nx * d, y: y + ny * d }, stage)
      .some(span => span.bottomElevationMm < level && level < span.topElevationMm)
  }
  // The uncut host must occupy just one side. After excavation both
  // sides must be air. Probe progressively farther for uneven cliff faces.
  for (const distance of [20, 100, 350, 900, 1800, width * .25]) {
    const plus = solid(distance, 'host'), minus = solid(-distance, 'host')
    if (plus === minus || solid(distance, 'excavated') || solid(-distance, 'excavated')) continue
    const sign = plus ? -1 : 1
    const arch = cut.ceiling?.kind === 'arch' ? Math.max(0, crown - cut.bottomElevationMm - cut.clearHeightMm) : 0
    return {
      sourceKind: 'excavation' as const, shape: arch > 0 ? 'arch' as const : 'rect' as const,
      centerMm: { x: Math.round(x), y: Math.round(y), elevationMm: Math.round((sill + crown) * .5) },
      outward: { x: nx * sign, y: ny * sign },
      halfWidthMm: Math.max(1, Math.round(width * .5)), halfHeightMm: Math.max(1, Math.round(height * .5)),
      sillElevationMm: Math.round(sill), archFraction: Math.min(1, arch / height), floorId: cut.floorId, spaceId: cut.id,
    }
  }
}

function masked(portal: Omit<PortalApertureV3, 'id'>, mask: ResolvedMaskPolygonV2) {
  const { centerMm: c, outward: n, halfWidthMm: w } = portal
  if (pointInResolvedMask(mask, c)) return true
  // Intersect the complete aperture chord, including narrow masks and
  // the boundary of any public hole. A clear centre alone is insufficient.
  for (const ring of [mask.outerMm, ...mask.holesMm]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const u = (a.x - c.x) * n.x + (a.y - c.y) * n.y, v = (b.x - c.x) * n.x + (b.y - c.y) * n.y
      if (u * v > 0) continue
      const left = (a.x - c.x) * n.y - (a.y - c.y) * n.x, right = (b.x - c.x) * n.y - (b.y - c.y) * n.x
      if (u === v ? Math.min(left, right) <= w && Math.max(left, right) >= -w :
        Math.abs(left + (right - left) * u / (u - v)) <= w) return true
    }
  }
  return false
}

/** Public openings belong to the geological host once, even when the
 * author edited the cavity on another storey. Frames are purely cosmetic. */
export function extractExcavationApertures(view: WorldViewV2, geology: GeologyV2 = geologyForView(view),
  scene?: AudienceSceneV2, weldedRim?: Iterable<RimEdge>): PortalApertureV3[] {
  const { floor, audience, sourceId } = view
  if (geology.audience !== audience || geology.sourceId !== sourceId ||
    scene && (scene.audience !== audience || scene.sourceId !== sourceId ||
      !scene.floors.some(v => v.floor.id === floor.id) ||
      scene.floors.some(v => v.audience !== audience || v.sourceId !== sourceId))) throw new Error('Aperture projection mismatch')
  if (floor.visibility === 'gm') return []
  const hostCuts = (view.excavations ?? []).filter(c => c.terrainFloorId === floor.id)
  if (!hostCuts.length) return []
  const floors = scene?.floors ?? [view]
  // GM projections retain nominally public objects inside private spaces.
  // Suppress those dependants as well as the private host itself.
  const hidden = new Set<string>()
  const spaces = floors.flatMap(v => [...v.terrainAreas, ...v.excavations ?? [], ...v.escarpments ?? [], ...v.enclosures ?? []])
  for (const space of spaces) {
    const owner = scene ? floors.find(v => v.floor.id === space.floorId) : view
    if (space.visibility !== 'public' || !owner || owner.floor.visibility === 'gm' ||
      isLayerHidden(owner.layers, space.layerId)) hidden.add(space.id)
  }
  if (hidden.size) {
    let size
    do {
      size = hidden.size
      for (const space of spaces) if (space.spaceId && hidden.has(space.spaceId)) hidden.add(space.id)
    } while (size !== hidden.size)
  }
  const published = (entity: { id: string; visibility: string; spaceId?: string; layerId?: string }) =>
    entity.visibility === 'public' && !hidden.has(entity.id) && !(entity.spaceId && hidden.has(entity.spaceId)) &&
    !isLayerHidden(view.layers, entity.layerId)
  const cuts = new Map<string, TerrainExcavationV2>()
  for (const cut of hostCuts) if (published(cut)) cuts.set(cut.id, cut)
  if (!cuts.size) return []
  // A private cut can remove part of a public rim. Recover the public
  // shell on a detached host, never rebinding the GM renderer's geology.
  if (hostCuts.length !== cuts.size || view.escarpments?.some(c => !published(c)) ||
    view.terrainAreas.some(area => !published(area)) || view.rooms.some(room => !published(room))) {
    const excavations = [...cuts.values()]
    const host = { ...view, excavations, escarpments: view.escarpments?.filter(published),
      rooms: view.rooms.filter(published), terrainAreas: view.terrainAreas.filter(published) }
    geology = compileGeology({ floors: [host], excavations })
    weldedRim = undefined
  }
  const volumes = [...new Set([...(scene?.privacyVolumes ?? []), ...(view.privacyVolumes ?? [])])]
  const portals: Omit<PortalApertureV3, 'id'>[] = []
  for (const loop of loops(weldedRim ?? boundary(geology, floor.id, cuts))) {
    const aperture = fit(loop, cuts, geology)
    if (!aperture) continue
    const { sillElevationMm: low, halfHeightMm } = aperture
    if (volumes.some(v => v.bottomElevationMm <= low + 2 * halfHeightMm && v.topElevationMm >= low && masked(aperture, v)) ||
      view.privacyMasks.some(m => masked(aperture, m))) continue
    portals.push(aperture)
  }
  // The renderer visits material batches, whereas the standalone extractor
  // visits tiles. Keep both candidate order and IDs independent of that walk.
  portals.sort(({ centerMm: a }, { centerMm: b }) => a.x - b.x || a.y - b.y || a.elevationMm - b.elevationMm)
  return portals.map((p, i) => ({ ...p, id: 'excavation/' + p.spaceId + '/' + i }))
}
