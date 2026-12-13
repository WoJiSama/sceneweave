import {
  isLayerHidden, measurePathDeckMm, projectFluidCenterlineSegmentMm, propRotationAxes, resolveFluidSettings,
  type MaterialCategory, type NaturalBiomeV2, type PointMm, type PropV2, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { fluidRing, mix, padBounds, pointBounds, smoothstep01, spatialIndex, type FluidRing, type SpatialIndex } from './fluid-geometry.js'
import { terrainAreaOrder } from './provider.js'
import { roadEdgeWidthMm, roadEndFootprintsMm } from './road-ends.js'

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

function waterContact(view: WorldViewV2) {
  const bodies = view.terrainAreas.filter(area => area.kind === 'water').map(area => {
    const settings = resolveFluidSettings(area)
    const reachMm = Math.max(1400, Math.min(3200, (settings.bankWidthMm ?? 650) * 2.25))
    const biome: NaturalBiomeV2 = settings.bank === 'rock' || settings.bank === 'masonry' || settings.bank === 'metal' ||
      settings.liquid === 'lava' ? 'rock' : settings.bank === 'soil' ? 'mud' : 'sand'
    return { ring: fluidRing(area.polygonMm), reachMm, biome, wetness: settings.wetness }
  })
  const index = spatialIndex(bodies, body => padBounds(body.ring.bounds, body.reachMm))
  const contact = { water: 0, wet: 0, shore: 0, biome: 'sand' as NaturalBiomeV2 }
  return (point: PointMm) => {
    contact.water = contact.wet = contact.shore = 0
    index.search(pointBounds(point), ({ ring, reachMm, wetness, biome }) => {
      const distanceMm = ringDistance(ring, point, reachMm)
      const shore = smoothstep01(1 - distanceMm / reachMm)
      contact.water = Math.max(contact.water, smoothstep01(1 - distanceMm / WATER_EDGE_MM))
      contact.wet = Math.max(contact.wet, shore * wetness)
      if (shore > contact.shore) {
        contact.shore = shore
        contact.biome = biome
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
  return view.props.filter(prop => !prop.token && prop.layer !== 'canopy' && !livingGroundCover.has(prop.category) &&
    prop.elevationMm - view.floor.elevationMm <= 500).map(prop => {
    const scale = prop.scale ?? 1
    const rock = prop.volumeKind === 'rock' || prop.category === 'boulder'
    const tree = prop.volumeKind === 'tree' || prop.category === 'pine-tree' || prop.category === 'broadleaf-tree' ||
      prop.category === 'willow-tree' || prop.category === 'dead-tree'
    const fire = prop.category === 'campfire'
    const tent = prop.volumeKind === 'tent' || prop.category === 'tent'
    const footprint = tree ? 0.22 : rock ? 0.82 : 1
    const widthMm = prop.sizeMm.width * scale / 2 * footprint, depthMm = prop.sizeMm.depth * scale / 2 * footprint
    const reachMm = fire ? 1040 : tent ? 825 : Math.max(300, Math.min(850, Math.max(widthMm, depthMm) * 0.45))
    const { cos, sin } = propRotationAxes(prop.rotationDeg)
    const sx = Math.abs(cos), sy = Math.abs(sin)
    const bounds = { x: prop.positionMm.x - (widthMm * sx + depthMm * sy), y: prop.positionMm.y - (widthMm * sy + depthMm * sx),
      width: 2 * (widthMm * sx + depthMm * sy), height: 2 * (widthMm * sy + depthMm * sx) }
    return { prop, widthMm, depthMm, reachMm, rock, tree, fire, tent, round: rock || tree || fire, blocksGrass: fire || tent,
      levelBase: fire || tent || (!tree && !rock && prop.volumeKind === 'flat'), cos, sin, bounds }
  })
}

type PropFootprint = ReturnType<typeof groundPropFootprints>[number]

function footprintDistanceMm({ prop, widthMm, depthMm, round, cos, sin }: PropFootprint, point: PointMm, asRectangle = false) {
  const dx = point.x - prop.positionMm.x, dy = point.y - prop.positionMm.y
  const u = dx * cos + dy * sin, v = -dx * sin + dy * cos
  return round && !asRectangle ? Math.max(0, Math.hypot(u / widthMm, v / depthMm) - 1) * Math.min(widthMm, depthMm) :
    Math.hypot(Math.max(0, Math.abs(u) - widthMm), Math.max(0, Math.abs(v) - depthMm))
}

function propContact(view: WorldViewV2) {
  const props = groundPropFootprints(view)
  const index = spatialIndex(props, item => padBounds(item.bounds, item.reachMm))
  const contact = { wear: 0, rock: 0, mud: 0, ash: 0, block: 0 }
  return (point: PointMm) => {
    contact.wear = contact.rock = contact.mud = contact.ash = contact.block = 0
    index.search(pointBounds(point), item => {
      const { reachMm, rock, tree, fire, tent, blocksGrass } = item
      const distanceMm = footprintDistanceMm(item, point)
      const amount = smoothstep01(1 - distanceMm / reachMm)
      contact.wear = Math.max(contact.wear, amount * (fire ? 0.94 : tent ? 0.77 : tree ? 0.32 : 0.43))
      if (rock) contact.rock = Math.max(contact.rock, amount * 0.65)
      if (tree) contact.mud = Math.max(contact.mud, amount * 0.44)
      if (fire) contact.ash = Math.max(contact.ash, amount)
      if (fire || tent) contact.mud = Math.max(contact.mud, amount * (fire ? 0.81 : 0.59))
      if (blocksGrass) contact.block = Math.max(contact.block, smoothstep01(1 - distanceMm / 220))
    })
    return contact
  }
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
