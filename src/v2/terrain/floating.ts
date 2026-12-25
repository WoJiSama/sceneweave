import clipping, { type MultiPolygon, type Polygon } from 'polygon-clipping'
import {
  isLayerHidden, polygonAreaMm2, projectFluidCenterlineSegmentMm,
  type BoundsMm, type GroundSupportV2, type Id, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { fluidRing, padBounds, pointBounds, spatialIndex, type FluidRing } from './fluid-geometry.js'
import { naturalNoise } from './natural-noise.js'
import { decodeHeightfieldRle } from './heightfield.js'
import { buildFloatingShellSteps, type FloatingShell } from './floating-shell.js'
import { finishTerrain } from './steps.js'

export interface GroundPatch {
  rings: FluidRing[]
  support: GroundSupportV2
  maxDepthMm: number
  areaId?: string
  sourceAreaIds?: readonly Id[]
  shell?: FloatingShell
  contains(p: PointMm): boolean
  suspendedAt(p: PointMm, top: number): boolean
  /** Sample only at grid stations. Between them both collision and render
   * interpolate the same triangular underside, including through tunnels. */
  baseAtVertex(p: PointMm, top: number, marginMm: number): number
  contour(top: (p: PointMm) => number): Generator<void, FloatingShell>
}

export type SupportLevel = (p: PointMm, elevationMm: number, marginMm?: number) => number | undefined

/** Check any visible object whose clearance could depend on a legacy shell.
 * Ground-relative props use their floor's existing high-water mark. A bound
 * can conservatively preserve an old shell even if the object misses it. */
export function floatingClearanceRisk(views: readonly WorldViewV2[], hostHigh: (floorId: Id) => number | undefined) {
  interface Occupancy { floorId: Id; bounds: BoundsMm; bottom: number; top: () => number; anchored: boolean }
  const items: Occupancy[] = []
  for (const view of views) {
    const { id: floorId, elevationMm: datum, surfaceHostFloorId } = view.floor
    const visible = (item: { layerId?: Id }) => !isLayerHidden(view.layers, item.layerId)
    for (const prop of view.props) {
      if (!visible(prop) || prop.isDecoration || prop.volumeKind === 'flat' || prop.layer === 'ground') continue
      const scale = prop.scale ?? 1
      const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * scale / 2
      const height = prop.sizeMm.height * scale
      const anchored = !!(prop.roomId || prop.mount || prop.pinnedMount || prop.supportElevationMm !== undefined ||
        prop.spaceId && view.excavations?.some(cut => cut.id === prop.spaceId))
      const bottom = prop.supportElevationMm ?? (anchored ? prop.elevationMm : -Infinity)
      const top = anchored ? () => Math.max(prop.elevationMm, bottom) + height
        : () => (hostHigh(surfaceHostFloorId ?? floorId) ?? datum) + prop.elevationMm - datum + height
      items.push({ floorId, bounds: pointBounds(prop.positionMm, radius), bottom, top, anchored })
    }
    for (const path of view.paths) {
      if (!visible(path) || path.kind === 'road' || path.centerlineMm.length < 2) continue
      const { centerlineMm, elevationMm, fromElevationMm, toElevationMm, supportElevationMm } = path
      let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
      for (const p of centerlineMm) {
        x = Math.min(x, p.x); y = Math.min(y, p.y)
        right = Math.max(right, p.x); bottom = Math.max(bottom, p.y)
      }
      const bounds = { x, y, width: right - x, height: bottom - y }
      const lo = Math.min(fromElevationMm ?? elevationMm, toElevationMm ?? elevationMm)
      const hi = Math.max(fromElevationMm ?? elevationMm, toElevationMm ?? elevationMm)
      const anchored = fromElevationMm !== undefined || toElevationMm !== undefined || supportElevationMm !== undefined
      items.push({ floorId, bounds: padBounds(bounds, path.widthMm / 2), bottom: Math.min(lo, supportElevationMm ?? lo) - 1000,
        top: () => hi + 2200, anchored })
    }
    for (const item of view.enclosures ?? []) {
      if (!visible(item)) continue
      const { shape, baseElevationMm } = item
      const radius = shape.kind === 'dome' ? shape.radiusMm
        : Math.hypot(shape.widthMm, shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2
      items.push({ floorId, bounds: pointBounds(item.centerMm, radius), bottom: baseElevationMm,
        top: () => baseElevationMm + shape.heightMm, anchored: true })
    }
  }
  const index = spatialIndex(items, item => item.bounds)
  return (floorId: Id, bounds: BoundsMm, minBottomMm: number, maxTopMm: number) => index.search(bounds, item =>
    (item.floorId !== floorId || item.anchored) && item.bottom < maxTopMm && item.top() > minBottomMm)
}

/** Sample the same stepped bedrock for mesh, excavation, spill and collision.
 * The rim is thick even at grid vertices just outside a trimmed outline.
 * The old profiles keep their original tunnel clearances. */
function weatheredThickness(p: PointMm, depth: number, distance: number, inset: number, seed: number, grain: number) {
  const lean = naturalNoise(p.x / 8200, p.y / 8200, seed ^ 0x378d)
  const cleavage = naturalNoise((p.x + p.y * .26) / 1870, p.y / 4850, seed ^ 0x9472)
  const lip = Math.min(depth * .65, 1280 + lean * 720 + grain * 440)
  const d = Math.min(1, distance / inset)
  const fracture = Math.abs(cleavage * 2 - 1)
  const k = Math.max(0, Math.min(1, d + Math.min(1, 6 * d) *
    ((grain - .5) * .14 + (cleavage - .5) * .17 + (lean - .5) * .14)))
  // Recesses follow the joint in a column. Its exposed ledges line up
  // vertically, while the conical core cuts through the stepped courses.
  const ledge = .21 * k + .79 * Math.floor(k * 4.45) * .25
  const core = Math.max(0, (d - .61) / .39) ** 1.84
  const relief = (.56 * ledge + .44 * core) * (.76 + .24 * fracture) +
    .07 * k * (1 - fracture) * Math.max(0, 1 - Math.abs(grain - .66) * 8)
  return lip + (depth - lip) * relief
}

/** Keep room ceilings as support even when their visible roof was cut away.
 * A storey with no painted land does not itself fill its rectangular bounds. */
export function roofSupport(views: readonly WorldViewV2[]): SupportLevel {
  const decks = views.flatMap(view => {
    const heights = new Map<string, number>()
    const profiles = new Map(view.buildings.map(building => [building.id, building.profile]))
    for (const wall of view.walls) for (const id of wall.roomIds) {
      heights.set(id, Math.max(heights.get(id) ?? 0, wall.heightMm))
    }
    return view.rooms.filter(room => !isLayerHidden(view.layers, room.layerId)).map(room => {
      const profile = room.buildingId ? profiles.get(room.buildingId) : undefined
      const storeys = room.storeySection ? 1 : room.frontage?.storeys ?? profile?.storeys ?? 1
      const height = room.storeySection?.heightMm ?? profile?.storeyHeightMm ?? heights.get(room.id) ?? 3000
      return { ring: fluidRing(room.polygonMm), level: room.elevationMm + height * storeys }
    })
  })
  const index = spatialIndex(decks, item => item.ring.bounds)
  return (p, top, margin = 0) => {
    let level: number | undefined
    index.search(pointBounds(p, margin), deck => {
      if (deck.level > top + 350 || deck.level <= (level ?? -Infinity)) return
      if (deck.ring.contains(p) || margin > 0 &&
          deck.ring.index.nearest(p, edge => projectFluidCenterlineSegmentMm(edge, p), margin)) level = deck.level
    })
    return level
  }
}

function patch(rings: FluidRing[], areaId: string | undefined, support: GroundSupportV2, below: SupportLevel, scope: string): GroundPatch {
  const [outer, ...holes] = rings
  const contains = (p: PointMm) => outer.contains(p) && !holes.some(ring => ring.contains(p, false))
  const suspendedAt = (p: PointMm, top: number) =>
    support.mode !== 'grounded' && (support.mode !== 'auto' || (below(p, top) ?? -Infinity) < top - 350)
  const area = Math.abs(polygonAreaMm2(outer.points)) - holes.reduce((sum, hole) => sum + Math.abs(polygonAreaMm2(hole.points)), 0)
  const radius = Math.sqrt(Math.max(1, area) / Math.PI)
  const depth = support.mode === 'grounded' ? 100 : support.depthMm ??
    (support.mode === 'flat' ? 800 : Math.min(16000, Math.max(2500, .65 * radius)))
  const seed = 'seed' in support ? support.seed ?? 0 : 0
  const inset = Math.max(250, Math.min(radius * .8, Math.min(outer.bounds.width, outer.bounds.height) * .46))

  function supportedBase(level: number | undefined, top: number, thickness: number) {
    const gap = level === undefined ? Infinity : top - level
    if (support.mode === 'auto' && gap <= 350) return top - Math.max(20, gap)
    // Reserve pedestrian headroom when possible.
    return top - Math.max(20, Math.min(thickness, Math.max(gap - 2200, gap * .18)))
  }
  function baseAtVertex(p: PointMm, top: number, marginMm: number) {
    if (support.mode === 'grounded') return top - depth
    // At an unaligned roof rim all three vertices of a triangle may lie
    // outside the supporting room. Limit thickness at neighbouring stations
    // without changing the exact outline used for support classification.
    let thickness = depth
    if (support.mode !== 'flat') {
      let distance = contains(p) ? inset : 0
      for (const ring of rings) {
        const edge = ring.index.nearest(p, segment => projectFluidCenterlineSegmentMm(segment, p), distance)
        if (edge) distance = edge.separationMm
      }
      // Distance to the *union* outline keeps narrow necks, holes and
      // concavities intact. Offset the terraces without moving the rim.
      const noise = naturalNoise(p.x / 2310, p.y / 2310, seed)
      if (support.profile === 'weathered') thickness = weatheredThickness(p, depth, distance, inset, seed, noise)
      else {
        const t = Math.min(1, distance / inset * (.85 + .3 * noise))
        const shape = support.profile === 'rugged' ? t * (.76 + .24 * noise) : .54 * t + .46 * Math.floor(t * 6) / 6
        const lip = Math.min(depth, 350 + noise * 220)
        thickness = lip + (depth - lip) * shape
      }
    }
    return supportedBase(below(p, top, support.mode === 'auto' ? marginMm : 0), top, thickness)
  }
  return { rings, areaId, support, maxDepthMm: Math.max(depth, support.mode === 'auto' ? 350 : 20),
    contains, suspendedAt, baseAtVertex,
    contour(top) {
      // Thin, full-depth and fitted probes at one knot differ only in
      // thickness. Its terrain and supporting deck stay fixed throughout.
      let last: PointMm | undefined, surface: number, level: number | undefined
      return buildFloatingShellSteps({ rings, depth, extent: inset, areaId, seed, cacheScope: scope,
        profile: 'profile' in support ? support.profile : undefined,
        base(p, thickness) {
          if (last !== p) {
            last = p
            surface = top(p)
            level = below(p, surface, 0)
          }
          return supportedBase(level, surface, thickness)
        },
        suspendedAt: p => support.mode === 'floating' || suspendedAt(p, top(p)),
      })
    },
  }
}

export function prepareShell(...args: Parameters<typeof prepareShellSteps>) {
  return finishTerrain(prepareShellSteps(...args))
}

export function* prepareShellSteps(patch: GroundPatch, top: (p: PointMm) => number, preserveLegacy = false) {
  const { support } = patch
  if (support.mode !== 'auto' && support.mode !== 'floating') return
  if (support.shell === 'legacy' || preserveLegacy && support.shell !== 'contour') return
  return yield* patch.contour(top)
}

function sculptedPatches(view: WorldViewV2, below: SupportLevel, scope: string) {
  const field = view.floor.heightfield
  if (!field) return []
  const { cols, rows, originMm, cellSizeMm: step } = field
  const samples = decodeHeightfieldRle(field)
  const stripes: MultiPolygon = []
  for (let row = 0; row < rows - 1; row++) {
    const y = originMm.y + row * step
    let start = -1
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col
      if (col < cols - 1 && (samples[i] || samples[i + 1] || samples[i + cols] || samples[i + cols + 1])) {
        if (start < 0) start = col
      } else if (start >= 0) {
        const left = originMm.x + start * step, right = originMm.x + col * step
        stripes.push([[[left, y], [right, y], [right, y + step], [left, y + step]]])
        start = -1
      }
    }
  }
  if (!stripes.length) return []
  const { x, y, width, height } = view.boundsMm
  return clipping.intersection(stripes, [[[x, y], [x + width, y], [x + width, y + height], [x, y + height]]]).map(piece =>
    patch(piece.map(ring => fluidRing(ring.slice(0, -1).map(([x, y]) => ({ x, y })))), undefined,
      { mode: 'auto', shell: view.floor.floatingShell }, below, scope))
}

/** This selection precedes clipping. Even a clipped-away paint prevents
 * the heightfield fallback. Call only on an audience-filtered floor. */
export function groundPaints(view: WorldViewV2) {
  const cavities = new Set(view.excavations?.map(cut => cut.id))
  return view.terrainAreas.filter(a => a.kind === 'ground' && !(a.spaceId && cavities.has(a.spaceId)) && !isLayerHidden(view.layers, a.layerId))
}

/** Unite compatible paints before deriving depth. Keep priorities only for
 * conflicting support profiles, never as seams between different colours. */
export function groundPatches(view: WorldViewV2, below: SupportLevel): GroundPatch[] {
  const scope = JSON.stringify([view.sourceId, view.audience, view.floor.id])
  const order = groundPaints(view).sort((a, b) => b.priority - a.priority || b.elevationMm - a.elevationMm)
  // Sculpting an empty upper layer is also a direct way to form a patch.
  // Once painted, the editable outline owns its exact coast and overhang.
  if (!order.length) return sculptedPatches(view, below, scope)
  const { x, y, width, height } = view.boundsMm
  const editable: Polygon = [[[x, y], [x + width, y], [x + width, y + height], [x, y + height]]]
  const entries = order.map((area, rank) => {
    const support = area.groundSupport ?? { mode: 'grounded' }
    const key = JSON.stringify([support.mode, 'depthMm' in support && support.depthMm, 'profile' in support && support.profile,
      'seed' in support && support.seed, 'rootDensity' in support && support.rootDensity, 'shell' in support && support.shell])
    const polygon: Polygon = [area.polygonMm.map(p => [p.x, p.y])]
    return { key, support, area, polygon, rank, ring: fluidRing(area.polygonMm) }
  })
  const index = spatialIndex(entries, entry => entry.ring.bounds)
  const groups = new Map<string, {
    support: GroundSupportV2
    pieces: MultiPolygon
    sources: Array<{ entry: typeof entries[number]; visible: MultiPolygon }>
  }>()
  for (const entry of entries) {
    const { key, support, rank, polygon, ring } = entry
    const above: Polygon[] = []
    // Mask each paint by higher conflicting paints *before* unioning it
    // with its peers. An unrelated high-priority island must have no effect.
    index.search(ring.bounds, other => {
      if (other.key !== key && other.rank < rank) above.push(other.polygon)
    })
    const visible = above.length ? clipping.difference(polygon, ...above) : [polygon]
    if (!visible.length) continue
    let group = groups.get(key)
    if (!group) groups.set(key, group = { support, pieces: [], sources: [] })
    group.pieces.push(...visible)
    group.sources.push({ entry, visible })
  }
  const patches: GroundPatch[] = []
  for (const { pieces, support, sources } of groups.values()) {
    const merged = clipping.union(pieces[0], ...pieces.slice(1))
    for (const piece of clipping.intersection(merged, editable)) {
      const rings = piece.map(ring => fluidRing(ring.slice(0, -1).map(([x, y]) => ({ x, y }))))
      const owner = sources.find(({ entry }) => entry.ring.contains(rings[0].points[0])) ?? sources[0]
      const result = patch(rings, owner.entry.area.id, support, below, scope)
      let ids: Id[] | undefined
      Object.defineProperty(result, 'sourceAreaIds', { get: () => ids ??= sources
        .filter(({ visible }) => sources.length === 1 || clipping.intersection(piece, visible).length)
        .map(({ entry }) => entry.area.id) })
      patches.push(result)
    }
  }
  return patches
}
