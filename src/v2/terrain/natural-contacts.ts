import {
  isLayerHidden, measurePathDeckMm, sameJsonValue, type BoundsMm, projectFluidCenterlineSegmentMm, propRotationAxes, resolveFluidSettings,
  type MaterialCategory, type NaturalBiomeV2, type PointMm, type PropV2, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { fluidRing, mix, overlaps, padBounds, pointBounds, smoothstep01, spatialIndex, type FluidRing, type SpatialIndex } from './fluid-geometry.js'
import { terrainAreaOrder } from './provider.js'
import { roadEdgeWidthMm, roadEndFootprintsMm } from './road-ends.js'
import { createFluidField, type EffectiveFluidBank } from './fluid.js'
import { bankResponses } from './fluid-bank.js'
import { isWindTree } from './ground-environment.js'

const ROAD_EDGE_MM = 750
const FOUNDATION_EDGE_MM = 550
const WATER_EDGE_MM = 550
const MATERIAL_EDGE_MM = 850

const groundBiomes: Partial<Record<MaterialCategory, NaturalBiomeV2>> = {
  'ground-grass': 'meadow', 'ground-moss': 'meadow', 'ground-gravel': 'sand', 'ground-rock': 'rock',
  'ground-loam': 'mud', 'dirt-floor': 'mud',
}

function areaBiome(area: TerrainAreaV2): NaturalBiomeV2 | undefined {
  const biome = groundBiomes[area.material]
  if (biome && (area.fluidContact === 'sand' || area.fluidContact === 'rock')) return area.fluidContact
  return biome
}

/** The natural palette owns the starter base and untextured natural ground while it is active. */
export function usesNaturalSurfaceColor(area: TerrainAreaV2): boolean {
  return area.kind === 'ground' && (area.priority <= 0 ? !area.textureAssetId || areaBiome(area) !== undefined :
    !area.textureAssetId && areaBiome(area) !== undefined)
}

function ringDistance(ring: FluidRing, point: PointMm, reachMm: number): number {
  if (ring.contains(point)) return 0
  return ring.index.nearest(point, edge => projectFluidCenterlineSegmentMm(edge, point), reachMm)?.separationMm ?? Infinity
}

function ringMask(rings: readonly FluidRing[], falloffMm: number, paddingMm: number) {
  const reachMm = falloffMm + paddingMm
  const index = spatialIndex(rings, ring => padBounds(ring.bounds, reachMm))
  return (point: PointMm) => {
    let nearest = reachMm
    index.search(pointBounds(point), ring => {
      nearest = Math.min(nearest, ringDistance(ring, point, nearest))
      return nearest <= paddingMm
    })
    return smoothstep01((reachMm - nearest) / falloffMm)
  }
}

function wallsAsRings(view: WorldViewV2): FluidRing[] {
  return view.walls.map(wall => {
    const { startMm: a, endMm: b, thicknessMm } = wall
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const dx = (a.y - b.y) * thicknessMm / 2 / length, dy = (b.x - a.x) * thicknessMm / 2 / length
    return fluidRing([{ x: a.x + dx, y: a.y + dy }, { x: b.x + dx, y: b.y + dy },
      { x: b.x - dx, y: b.y - dy }, { x: a.x - dx, y: a.y - dy }])
  })
}

function pathsAsRings(view: WorldViewV2): FluidRing[] {
  const rings = roadEndFootprintsMm(view).map(fluidRing)
  for (const path of view.paths) {
    const corners = measurePathDeckMm(path.kind === 'road' ? { ...path, widthMm: path.widthMm + 2 * roadEdgeWidthMm } : path)?.corners
    if (!corners) continue
    for (let i = 1; i < corners.length; i++) {
      const a = corners[i - 1], b = corners[i]
      rings.push(fluidRing([a.left, b.left, b.right, a.right]))
    }
  }
  return rings
}

function visibleTerrainView(view: WorldViewV2): WorldViewV2 {
  if (!view.layers?.some(layer => !layer.visible)) return view
  const visible = (item: { layerId?: string }) => !isLayerHidden(view.layers, item.layerId)
  return { ...view, rooms: view.rooms.filter(visible), walls: view.walls.filter(visible), terrainAreas: view.terrainAreas.filter(visible),
    paths: view.paths.filter(visible), props: view.props.filter(visible) }
}

function bankBiome(bank: EffectiveFluidBank | 'auto', lava: boolean): NaturalBiomeV2 {
  if (lava || bank === 'rock' || bank === 'masonry' || bank === 'metal') return 'rock'
  return bank === 'soil' || bank === 'wood' ? 'mud' : 'sand'
}

function waterContact(view: WorldViewV2) {
  let field: ReturnType<typeof createFluidField> | undefined
  const bodies = view.terrainAreas.filter(area => area.kind === 'water').map(area => {
    const settings = resolveFluidSettings(area)
    // Resolve brushed stretches with the exact same bank selection used to draw the water.
    const profile = settings.bankOverrides?.length ? (field ??= createFluidField(view)).profile(area) : undefined
    const reachMm = Math.max(1400, Math.min(3200, (settings.bankWidthMm ?? 650) * 2.25))
    return { ring: fluidRing(area.polygonMm), reachMm, profile, settings }
  })
  const index = spatialIndex(bodies, body => padBounds(body.ring.bounds, body.profile ? 3200 : body.reachMm))
  const contact = { water: 0, wet: 0, shore: 0, biome: 'sand' as NaturalBiomeV2 }
  return (point: PointMm) => {
    contact.water = contact.wet = contact.shore = 0
    index.search(pointBounds(point), ({ ring, reachMm, profile, settings }) => {
      const distanceMm = ringDistance(ring, point, profile ? 3200 : reachMm)
      if (!Number.isFinite(distanceMm)) return
      const closest = profile?.nearestBank(point, distanceMm + 1)
      const local = closest?.overrideIndices?.length ? closest : undefined
      const bank = local?.bank ?? settings.bank
      const lava = settings.liquid === 'lava'
      const reach = local ? Math.min(3200, Math.max(local.hard ? 660 : 1400, local.bankWidthMm * 2.25)) : reachMm
      const shore = bank === 'open' ? 0 : smoothstep01(1 - distanceMm / reach)
      const wetness = local ? local.wetWidthMm / Math.max(1, bankResponses[local.bank].wetWidthMm) : settings.wetness
      const margin = smoothstep01(1 - distanceMm / WATER_EDGE_MM)
      contact.water = Math.max(contact.water, margin)
      if (!lava) contact.wet = Math.max(contact.wet, shore * wetness, local ? margin * wetness : margin)
      if (shore > contact.shore) {
        contact.shore = shore
        contact.biome = bankBiome(bank, lava)
      }
    })
    return contact
  }
}

function groundContact(view: WorldViewV2) {
  const areas = view.terrainAreas.filter(area => area.kind === 'ground' && (area.priority > 0 || !usesNaturalSurfaceColor(area)))
    .toSorted(terrainAreaOrder).map((area, order) => ({ order, ring: fluidRing(area.polygonMm), biome: areaBiome(area),
      road: area.material === 'path-gravel' || area.material === 'path-cobble' }))
  const index = spatialIndex(areas, area => padBounds(area.ring.bounds, MATERIAL_EDGE_MM))
  const hits: { area: typeof areas[number]; amount: number }[] = []
  return (point: PointMm) => {
    hits.length = 0
    index.search(pointBounds(point), area => {
      const distanceMm = ringDistance(area.ring, point, MATERIAL_EDGE_MM)
      const amount = smoothstep01(1 - distanceMm / MATERIAL_EDGE_MM)
      if (amount > 0) hits.push({ area, amount })
    })
    return hits.sort((a, b) => b.area.order - a.area.order)
  }
}

const livingGroundCover = new Set<PropV2['category']>(['shrub', 'fern', 'grass-tuft', 'flower-patch'])

function groundPropFootprints(view: WorldViewV2) {
  return view.props.filter(prop => !prop.token && (prop.layer !== 'canopy' || isWindTree(prop)) && !livingGroundCover.has(prop.category) &&
    prop.elevationMm - view.floor.elevationMm <= 500).map(prop => {
    const scale = prop.scale ?? 1
    const rock = prop.volumeKind === 'rock' || prop.category === 'boulder'
    const tree = isWindTree(prop)
    const fire = prop.category === 'campfire'
    const tent = prop.volumeKind === 'tent' || prop.category === 'tent'
    const footprint = tree ? 0.22 : rock ? 0.82 : 1
    const widthMm = prop.sizeMm.width * scale / 2 * footprint, depthMm = prop.sizeMm.depth * scale / 2 * footprint
    const reachMm = fire ? 1040 : tent ? 825 : Math.max(300, Math.min(850, Math.max(widthMm, depthMm) * 0.45))
    const { cos, sin } = propRotationAxes(prop.rotationDeg)
    const sx = Math.abs(cos), sy = Math.abs(sin)
    const bounds = { x: prop.positionMm.x - (widthMm * sx + depthMm * sy), y: prop.positionMm.y - (widthMm * sy + depthMm * sx),
      width: 2 * (widthMm * sx + depthMm * sy), height: 2 * (widthMm * sy + depthMm * sx) }
    return { prop, widthMm, depthMm, reachMm, rock, tree, fire, tent, round: rock || tree || fire, blocksGrass: fire || tent || rock || (!tree && prop.sizeMm.height * scale >= 160),
      levelBase: fire || tent || (!tree && !rock && prop.volumeKind === 'flat'), cos, sin, bounds }
  })
}

type PropFootprint = ReturnType<typeof groundPropFootprints>[number]

/** Small trunks fall between coarse ground samples on large floors. Stamp only
 * their feet into a single channel, capped at 4 MiB even for kilometre maps. */
export function treeRootShade(source: WorldViewV2) {
  const view = visibleTerrainView(source)
  const b = view.boundsMm
  if (b.width * b.height < 75_000 ** 2 || !view.props.some(isWindTree)) return
  const width = Math.min(2048, Math.ceil(b.width / 150))
  const height = Math.min(2048, Math.ceil(b.height / 150))
  const dx = b.width / width, dy = b.height / height
  let values: Uint8Array<ArrayBuffer> | undefined
  for (const { prop, tree, widthMm, depthMm } of groundPropFootprints(view)) {
    if (!tree || prop.roomId) continue
    const pressure = smoothstep01(1 - (prop.elevationMm - view.floor.elevationMm) / 500)
    if (!pressure) continue
    const radius = Math.min(1600, 230 + 2.2 * Math.min(widthMm, depthMm))
    const { x, y } = prop.positionMm
    const cx = x - b.x, cy = y - b.y
    const x0 = Math.max(0, Math.floor((cx - radius) / dx)), x1 = Math.min(width, Math.ceil((cx + radius) / dx))
    const y0 = Math.max(0, Math.floor((cy - radius) / dy)), y1 = Math.min(height, Math.ceil((cy + radius) / dy))
    values ??= new Uint8Array(width * height)
    for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) {
      const r = Math.hypot((col + 0.5) * dx - cx, (row + 0.5) * dy - cy) / radius
      const i = row * width + col
      values[i] = Math.max(values[i], Math.round(255 * pressure * smoothstep01(1 - r)))
    }
  }
  return values && { values, width, height }
}

function footprintDistanceMm({ prop, widthMm, depthMm, round, cos, sin }: PropFootprint, point: PointMm, asRectangle = false) {
  const dx = point.x - prop.positionMm.x, dy = point.y - prop.positionMm.y
  const u = dx * cos + dy * sin, v = -dx * sin + dy * cos
  return round && !asRectangle ? Math.max(0, Math.hypot(u / widthMm, v / depthMm) - 1) * Math.min(widthMm, depthMm) :
    Math.hypot(Math.max(0, Math.abs(u) - widthMm), Math.max(0, Math.abs(v) - depthMm))
}

/** A drag can rebuild this index on every pointer move. For dense forests,
 * bin small contact patches in one pass. An oversized prop stays in the
 * general index so it can never allocate a map-sized grid. */
function contactLookup(props: PropFootprint[]) {
  const boundsOf = (item: PropFootprint) => padBounds(item.bounds, item.reachMm)
  if (props.length < 512) return spatialIndex(props, boundsOf).search
  const cell = (mm: number) => Math.floor(mm / 4000)
  const rows = new Map<number, Map<number, { bounds: BoundsMm; item: PropFootprint }[]>>()
  const large: PropFootprint[] = []
  for (const item of props) {
    const bounds = boundsOf(item)
    const { x, y, width, height } = bounds
    const x0 = cell(x), x1 = cell(x + width), y0 = cell(y), y1 = cell(y + height)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 9) {
      large.push(item)
      continue
    }
    const entry = { item, bounds }
    for (let j = y0; j <= y1; j++) {
      let row = rows.get(j)
      if (!row) rows.set(j, row = new Map())
      for (let i = x0; i <= x1; i++) {
        const bucket = row.get(i)
        if (bucket) bucket.push(entry)
        else row.set(i, [entry])
      }
    }
  }
  const wide = large.length && spatialIndex(large, boundsOf)
  return (point: BoundsMm, visit: (item: PropFootprint) => void) => {
    const bucket = rows.get(cell(point.y))?.get(cell(point.x))
    if (bucket) for (const { bounds, item } of bucket) if (overlaps(point, bounds)) visit(item)
    if (wide) wide.search(point, visit)
  }
}

function propContact(view: WorldViewV2) {
  const lookup = contactLookup(groundPropFootprints(view))
  const contact = { wear: 0, rock: 0, mud: 0, ash: 0, block: 0, shade: 0 }
  return (point: PointMm) => {
    contact.wear = contact.rock = contact.mud = contact.ash = contact.block = contact.shade = 0
    lookup(pointBounds(point), item => {
      const { reachMm, rock, tree, fire, tent, blocksGrass } = item
      const distanceMm = footprintDistanceMm(item, point)
      const height = item.prop.sizeMm.height * (item.prop.scale ?? 1)
      const clearance = Math.max(0, item.prop.elevationMm - view.floor.elevationMm)
      const pressure = smoothstep01(1 - clearance / Math.min(500, Math.max(100, height)))
      const amount = smoothstep01(1 - distanceMm / reachMm) * pressure
      const rim = smoothstep01(1 - distanceMm / Math.min(reachMm, 115 + height * 0.22))
      contact.shade = Math.max(contact.shade, rim * pressure * Math.min(1, height / 420))
      contact.wear = Math.max(contact.wear, amount * (fire ? 0.94 : tent ? 0.77 : tree ? 0.32 : 0.43))
      if (rock) contact.rock = Math.max(contact.rock, amount * 0.65)
      if (tree) contact.mud = Math.max(contact.mud, amount * 0.44)
      if (fire) contact.ash = Math.max(contact.ash, amount)
      if (fire || tent) contact.mud = Math.max(contact.mud, amount * (fire ? 0.81 : 0.59))
      if (blocksGrass) contact.block = Math.max(contact.block, pressure * smoothstep01(1 - distanceMm / 220))
    })
    return contact
  }
}

/** Local weather paint is composited separately from terrain and wetness. */
export function sameGroundFloor(a: WorldViewV2['floor'], b: WorldViewV2['floor']) {
  return a === b || sameJsonValue({ ...a, environmentPaint: undefined }, { ...b, environmentPaint: undefined })
}

/** Regions invalidated by local edits, including both ends of a move and
 * changed road connections. Undefined means that the whole surface changed. */
export function naturalChanges(before: WorldViewV2, after: WorldViewV2): BoundsMm[] | undefined {
  if (before === after) return []
  if (before.sourceId !== after.sourceId || before.audience !== after.audience ||
      before.privacyMasks.length || after.privacyMasks.length ||
      !sameGroundFloor(before.floor, after.floor) || !sameJsonValue(before.layers, after.layers) ||
      !sameJsonValue(before.rooms, after.rooms) || !sameJsonValue(before.walls, after.walls) ||
      !sameJsonValue(before.terrainAreas, after.terrainAreas)) return
  const changes: BoundsMm[] = []
  const old = new Map(before.props.map(p => [p.id, p]))
  function mark(p: PropV2) {
    const radius = Math.hypot(p.sizeMm.width, p.sizeMm.depth) * (p.scale ?? 1) / 2
    changes.push(pointBounds(p.positionMm, radius + 1050))
  }
  for (const p of after.props) {
    const previous = old.get(p.id)
    old.delete(p.id)
    if (previous && sameJsonValue(previous, p)) continue
    if (previous) mark(previous)
    mark(p)
    if (changes.length > 64) return
  }
  for (const p of old.values()) mark(p)
  if (!sameJsonValue(before.paths, after.paths)) {
    // Includes mitered corners and nearby roads that used to join a moved bridge.
    const footprint = (view: WorldViewV2) => new Map(pathsAsRings(view).map(ring =>
      [JSON.stringify(ring.edges.map(e => e.startMm)), ring.bounds]))
    const a = footprint(before), b = footprint(after)
    for (const [old, current] of [[a, b], [b, a]]) for (const [key, bounds] of old) {
      if (!current.has(key)) changes.push(padBounds(bounds, ROAD_EDGE_MM + 1))
    }
  }
  if (changes.length > 64 || (changes.length && after.terrainAreas.some(area =>
    area.kind === 'water' && resolveFluidSettings(area).bankOverrides?.length))) return
  return changes
}

export interface FixedNaturalHeight { point: PointMm; heightMm: number }

/** Thin planes and tent bases follow the terrain at their center. Keep their contact patches level. */
export function createNaturalGroundPads(view: WorldViewV2, cellSizeMm: number, heightAt: (point: PointMm) => number,
  anchors: SpatialIndex<FixedNaturalHeight>) {
  const paddingMm = Math.SQRT2 * cellSizeMm + 100
  const fadeMm = Math.max(1000, cellSizeMm)
  const reachMm = paddingMm + fadeMm
  const fixtures = groundPropFootprints(view).filter(item => item.levelBase).map(item => {
    const center = item.prop.positionMm
    const radiusMm = Math.hypot(item.widthMm, item.depthMm) + paddingMm
    const anchor = anchors.nearest(center, ({ point, heightMm }) => {
      if (footprintDistanceMm(item, point, true) > paddingMm) return
      return { heightMm, separationMm: Math.hypot(point.x - center.x, point.y - center.y) }
    }, radiusMm + 1)
    return { item, heightMm: anchor?.heightMm ?? heightAt(center) }
  })
  const index = spatialIndex(fixtures, ({ item }) => padBounds(item.bounds, reachMm))
  return (point: PointMm, heightMm: number) => {
    let weight = 0, targetMm = heightMm
    index.search(pointBounds(point), fixture => {
      // Enclose the whole model footprint, including the transparent corners of round decals.
      const distanceMm = footprintDistanceMm(fixture.item, point, true)
      const amount = smoothstep01((reachMm - distanceMm) / fadeMm)
      if (amount > weight) {
        weight = amount
        targetMm = fixture.heightMm
      }
    })
    return mix(heightMm, targetMm, weight)
  }
}

export function createNaturalContacts(source: WorldViewV2) {
  const view = visibleTerrainView(source)
  return {
    indoor: ringMask([...view.rooms.map(room => fluidRing(room.polygonMm)), ...wallsAsRings(view)], FOUNDATION_EDGE_MM, 0),
    road: ringMask(pathsAsRings(view), ROAD_EDGE_MM, 0),
    water: waterContact(view),
    ground: groundContact(view),
    prop: propContact(view),
  }
}

/** Pad footprints by the height grid's diagonal so interpolation also preserves the actual contacts. */
export function createNaturalReliefProtection(view: WorldViewV2, cellSizeMm: number) {
  const paddingMm = Math.SQRT2 * cellSizeMm
  const foundations = [...view.rooms.map(room => fluidRing(room.polygonMm)), ...wallsAsRings(view)]
  const paths = pathsAsRings(view)
  const water = view.terrainAreas.filter(area => area.kind === 'water').map(area => fluidRing(area.polygonMm))
  const masks = [
    ringMask(foundations, Math.max(900, cellSizeMm), paddingMm + 250),
    ringMask(paths, Math.max(900, cellSizeMm), paddingMm + 250),
    ringMask(water, Math.max(1450, cellSizeMm), paddingMm + 850),
  ]
  return (point: PointMm) => {
    let weight = 0
    for (const mask of masks) {
      weight = Math.max(weight, mask(point))
      if (weight === 1) break
    }
    return weight
  }
}
