import {
  isLayerLocked, pointInPolygonMm, propRotationAxes, propSchema, transformPropSightlinesToWorldMm,
  type FloorV2, type PathV2, type PointMm, type PropV2, type RoomV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { hasNonZeroHeightfield, terrainAreaOrder } from '@sceneweave/terrain'
import { collectFillBlockers, FillClearance, propFootprint, roadHalfWidthMm } from './prop-fill-clearance.js'
import { areaSites, roadSites } from './prop-fill-sites.js'
import { createSeededRng } from './rng.js'
import { roundPoint } from './street-layout.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

export type FillSource = { kind: 'ground' | 'room' | 'road'; id: string }

/** Expanded deterministic seed pool so scatter/fill accesses all 1..5+ model variants evenly. */
export const FILL_VARIANT_SEEDS = [1, 5, 7, 11, 13, 17, 19, 23, 29, 31, 35, 39] as const

export type FillItem = Pick<PropV2, 'category' | 'sizeMm' | 'name' | 'layer'> & Partial<Pick<PropV2,
  'volumeKind' | 'modelSeed' | 'textureAssetId' | 'sideTextureAssetId' | 'modelAssetId' | 'isDecoration' | 'tint' |
  'glow' | 'sightlineSegmentsMm' | 'scale' | 'rotationDeg' | 'mirrored' | 'fluidContact' | 'packId' | 'nameOrigin' |
  'packAssetId' | 'modelVariant'
>> & { weight?: number }

export interface FillOptions {
  items: readonly FillItem[]
  seed: number
  count: number
  spacingMm: number
  minScale: number
  maxScale: number
  pattern: 'natural' | 'clusters' | 'grid' | 'road'
  rotation: 'random' | 'aligned' | 'jitter'
  side?: 'left' | 'right' | 'both'
  setbackMm?: number
}

export const MAX_FILL_PROPS = 10_000

type PlacedProp = Omit<PropV2, 'id'>
type Destination = Pick<PropV2, 'floorId' | 'layerId' | 'visibility' | 'roomId'>
type Prototype = Omit<PlacedProp, keyof Destination | 'positionMm' | 'elevationMm'>

interface PreparedItem {
  prototype: Prototype
  weight: number
  style: string
}

interface FillPlacement {
  prop: PlacedProp
  footprint: ReturnType<typeof streetFootprint>
  sightlines: ReturnType<typeof streetFootprint>[]
  style: string
}

function prepareItems(items: readonly FillItem[], maximumScale: number): PreparedItem[] {
  const prepared: PreparedItem[] = []
  for (const item of items) {
    const {
      category, sizeMm, name, layer, volumeKind, modelSeed, textureAssetId, sideTextureAssetId, modelAssetId,
      isDecoration, tint, glow, sightlineSegmentsMm, scale = 1, rotationDeg = 0, fluidContact, packId, nameOrigin,
      packAssetId, modelVariant, mirrored, weight = 1,
    } = item
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(Math.hypot(sizeMm.width, sizeMm.depth) * scale * maximumScale)) continue
    const parsed = propSchema.safeParse({
      id: 'prototype', floorId: 'floor', visibility: 'public', positionMm: { x: 0, y: 0 }, elevationMm: 0,
      category, sizeMm, name, layer, volumeKind, modelSeed, textureAssetId, sideTextureAssetId, modelAssetId,
      isDecoration, tint, glow, sightlineSegmentsMm, scale, rotationDeg, fluidContact, packId, nameOrigin,
      packAssetId, modelVariant, ...(mirrored !== undefined && { mirrored }),
    })
    if (!parsed.success) continue
    const { id: _id, floorId: _floor, visibility: _visibility, positionMm: _position, elevationMm: _elevation, ...prototype } = parsed.data
    const style = JSON.stringify([category, packId, packAssetId, modelVariant, modelSeed, modelAssetId, textureAssetId, sideTextureAssetId, tint, volumeKind])
    prepared.push({ prototype, style, weight })
  }
  return prepared
}

function elevationSampler(
  doc: WorldDocumentV2, floor: FloorV2, entity: Pick<PropV2, 'visibility'>, room?: RoomV2, source?: TerrainAreaV2,
) {
  if (room) return (_point: PointMm, _shape: ReturnType<typeof streetFootprint>) => room.elevationMm
  const areas = doc.terrainAreas.filter(area => area.floorId === floor.id && area.kind === 'ground').toSorted(terrainAreaOrder)
    .map(area => ({ area, ...streetFootprint(area.polygonMm) }))
  const sculpted = hasNonZeroHeightfield(floor.heightfield)

  return (point: PointMm, shape: ReturnType<typeof streetFootprint>): number | undefined => {
    const covers = (patch: typeof areas[number]) => {
      const { minX, minY, maxX, maxY } = patch.bounds
      return point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY && pointInPolygonMm(point, patch.points)
    }
    const support = areas.find(covers)
    const elevation = support?.area.elevationMm ?? floor.elevationMm
    if (entity.visibility === 'public' && support?.area.visibility === 'gm') {
      const exposed = areas.find(patch => patch.area.visibility === 'public' && covers(patch))
      if (elevation !== (exposed?.area.elevationMm ?? floor.elevationMm)) return
    }
    if (support && support.area !== source && elevation !== (source?.elevationMm ?? floor.elevationMm)) {
      const edges = support.points.some((a, i) =>
        streetFootprintsOverlap(shape, streetFootprint([a, support.points[(i + 1) % support.points.length]]), 80))
      if (edges) return
    }
    // The 3D renderer samples the terrain automatically for objects outside rooms on a sculpted floor.
    return sculpted ? floor.elevationMm : elevation
  }
}

function insideShape(
  shape: ReturnType<typeof streetFootprint>, ring: PointMm[], edges: FillClearance, center: PointMm,
): boolean {
  return pointInPolygonMm(center, ring) && !edges.blocks(shape, 0)
}

/** Plan editable props against the selected geometry. The requested count is a ceiling. */
export function planPropFill(doc: WorldDocumentV2, source: FillSource, options: FillOptions): Omit<PropV2, 'id'>[] {
  const plan = planPropFillSteps(doc, source, options)
  let step = plan.next()
  while (!step.done) step = plan.next()
  return step.value
}

/** The editor can suspend and abandon a preview without changing the seeded
 * sequence used by the synchronous planning API. */
export function* planPropFillSteps(doc: WorldDocumentV2, source: FillSource, options: FillOptions): Generator<void, Omit<PropV2, 'id'>[]> {
  const { seed, count, spacingMm, minScale, maxScale, pattern, rotation, side, setbackMm = 500 } = options
  if (![seed, count, spacingMm, minScale, maxScale, setbackMm].every(Number.isFinite)
    || count < 1 || spacingMm < 0 || minScale <= 0 || maxScale < minScale || setbackMm < 0
    || !['natural', 'clusters', 'grid', 'road'].includes(pattern) || !['random', 'aligned', 'jitter'].includes(rotation)
    || (side !== undefined && !['left', 'right', 'both'].includes(side))) return []
  const ground = source.kind === 'ground' ? doc.terrainAreas.find(area => area.id === source.id && area.kind === 'ground') : undefined
  const room = source.kind === 'room' ? doc.rooms.find(room => room.id === source.id) : undefined
  const road = source.kind === 'road' ? doc.paths.find(path => path.id === source.id && path.kind === 'road') : undefined
  const shape = ground ?? room, target = shape ?? road
  if (!target || isLayerLocked(doc, target.layerId) || (target.layerId !== undefined && !doc.layers?.some(layer => layer.id === target.layerId))) return []
  const floor = doc.floors.find(candidate => candidate.id === target.floorId)
  if (!floor || floor.boundsMm.width <= 0 || floor.boundsMm.height <= 0 || (shape && shape.polygonMm.length < 3)) return []

  const items = prepareItems(options.items, maxScale)
  if (!items.length) return []
  let largestWeight = 0, smallestWidth = Infinity, maxRadius = 0
  for (const { prototype, weight } of items) {
    const { width, depth } = prototype.sizeMm
    const scale = prototype.scale ?? 1
    largestWeight = Math.max(largestWeight, weight)
    smallestWidth = Math.min(smallestWidth, (road ? Math.min(width, depth) : Math.max(width, depth)) * scale * minScale)
    maxRadius = Math.max(maxRadius, Math.hypot(width, depth) * scale * maxScale / 2)
  }
  if (!Number.isFinite(maxRadius)) return []
  const weights: number[] = []
  let weightTotal = 0
  for (const { weight } of items) {
    weightTotal += weight / largestWeight
    weights.push(weightTotal)
  }
  const choose = (fraction: number) => {
    const draw = fraction * weightTotal
    let low = 0, high = weights.length - 1
    while (low < high) {
      const mid = (low + high) >>> 1
      if (draw < weights[mid]) high = mid
      else low = mid + 1
    }
    return items[low]
  }
  const limit = Math.min(MAX_FILL_PROPS, Math.floor(count))
  const budget = 480 + limit * 24
  const cellMm = Math.max(1000, Math.min(16_000, smallestWidth + spacingMm))
  const pitchMm = Math.max(1, smallestWidth + spacingMm)
  const sites = createSeededRng(seed ^ 0x43a983e7)
  const nextSite = road ? roadSites(road, floor.boundsMm, options, pitchMm, maxRadius, limit, budget, sites)
    : shape && areaSites(shape.polygonMm, floor.boundsMm, options, pitchMm, limit, budget, sites)
  if (!nextSite) return []
  const obstacles = collectFillBlockers(doc, floor.id, cellMm, room, road, setbackMm)
  if (!obstacles) return []

  const elevationAt = elevationSampler(doc, floor, target, room, ground)
  const generated = new FillClearance(cellMm)
  const edges = new FillClearance(cellMm)
  if (shape) for (let i = 0; i < shape.polygonMm.length; i++) {
    edges.add(streetFootprint([shape.polygonMm[i], shape.polygonMm[(i + 1) % shape.polygonMm.length]]))
  }
  const appearance = createSeededRng(seed ^ 0x71c38d55)
  const modelChoices = createSeededRng(seed ^ 0x24fcd85b)
  const dest: Destination = { floorId: target.floorId, layerId: target.layerId, visibility: target.visibility, roomId: room?.id }
  const { x, y, width, height } = floor.boundsMm
  const result: PlacedProp[] = []
  const placedByItem = new Map<PreparedItem, number>()
  const repeatGap = spacingMm + Math.max(320, Math.min(1400, smallestWidth * 0.6))
  let lastStyle: string | undefined
  let misses = 0

  for (let i = 0; i < budget && result.length < limit && misses < 4096; i++) {
    if (i % 64 === 0) yield
    const site = nextSite()
    if (!site) break
    misses++
    const selected = choose(appearance.next())
    const candidate = (item: PreparedItem): FillPlacement | undefined => {
      const { prototype } = item
      const scale = (prototype.scale ?? 1) * (minScale + (maxScale - minScale) * appearance.next())
      if (!(scale > 0) || !Number.isFinite(scale)) return
      const detail = rotation === 'aligned' ? 0 : rotation === 'random' ? appearance.int(0, 359) : appearance.int(-16, 16)
      const heading = (rotation === 'random' ? detail : detail + site.heading) + prototype.rotationDeg % 360
      const rotationDeg = ((Math.round(heading * 1000) / 1000) % 360 + 360) % 360
      const widthMm = prototype.sizeMm.width * scale, depthMm = prototype.sizeMm.depth * scale
      if (widthMm < 1e-8 || depthMm < 1e-8) return
      let positionMm = site.point
      if (road && site.roadside) {
        const normal = site.roadside
        const { cos, sin } = propRotationAxes(rotationDeg)
        const extent = (Math.abs(normal.x * cos + normal.y * sin) * widthMm
          + Math.abs(normal.y * cos - normal.x * sin) * depthMm) / 2
        const offset = roadHalfWidthMm(road) + setbackMm + extent + 24
        positionMm = roundPoint({ x: positionMm.x + normal.x * offset, y: positionMm.y + normal.y * offset })
      }
      if (!Number.isSafeInteger(positionMm.x) || !Number.isSafeInteger(positionMm.y)) return
      const footprint = propFootprint(positionMm, widthMm, depthMm, rotationDeg)
      const { minX, minY, maxX, maxY } = footprint.bounds
      if (minX < x || minY < y || maxX > x + width || maxY > y + height
        || minX >= maxX || minY >= maxY || (shape && !insideShape(footprint, shape.polygonMm, edges, positionMm))
        || obstacles.blocks(footprint, 0) || generated.blocks(footprint, spacingMm)) return
      const elevationMm = elevationAt(positionMm, footprint)
      if (elevationMm === undefined) return
      const prop = { ...prototype, ...dest, positionMm, elevationMm, rotationDeg, scale }
      const sightlines = transformPropSightlinesToWorldMm({ ...prop, id: 'planned' }).map(streetFootprint)
      for (const segment of sightlines) {
        const { minX, minY, maxX, maxY } = segment.bounds
        if (minX < x || minY < y || maxX > x + width || maxY > y + height
          || (shape && !insideShape(segment, shape.polygonMm, edges, segment.points[0]))
          || obstacles.blocks(segment, 0) || generated.blocks(segment, 0)) return
      }
      return { prop, footprint, sightlines, style: item.style }
    }
    const original = candidate(selected)
    const hasMatchingNeighbor = (choice: FillPlacement) => generated.blocks(choice.footprint, repeatGap, choice.style)
    const repeat = original && (lastStyle === selected.style || hasMatchingNeighbor(original))
    let accepted = original
    let picked = selected
    if (items.length > 1 && (!original || (repeat && appearance.chance(0.8)))) {
      // Prefer a different nearby look without flattening the supplied weights into round robin.
      for (let retry = 0, index = appearance.int(0, items.length - 1); retry < Math.min(items.length, 5); retry++, index++) {
        const item = items[index % items.length]
        if (original && selected.style === item.style) continue
        // A rare accent should not become every second item just to break up a run.
        // Relax the quota when only smaller alternatives can fit the site.
        if (original && (placedByItem.get(item) ?? 0) >= (result.length + 1) * (item.weight / largestWeight) / weightTotal) continue
        const alternative = candidate(item)
        if (!alternative || (original && hasMatchingNeighbor(alternative))) continue
        accepted = alternative
        picked = item
        break
      }
    }
    if (!accepted) continue
    placedByItem.set(picked, (placedByItem.get(picked) ?? 0) + 1)
    const { prop, footprint } = accepted
    if (prop.modelSeed === undefined && prop.modelVariant == null && !prop.packAssetId
      && !prop.modelAssetId && !prop.textureAssetId && !prop.sideTextureAssetId) {
      const previous = result.at(-1)
      const choices = FILL_VARIANT_SEEDS.filter(seed => previous?.category !== prop.category || previous.modelSeed !== seed)
      const local = choices.filter(seed => !generated.blocks(footprint, repeatGap, `${accepted.style}:${seed}`))
      prop.modelSeed = modelChoices.pick(local.length ? local : choices)
    }
    result.push(prop)
    generated.add(footprint, 0, prop.modelSeed === undefined ? accepted.style : [accepted.style, `${accepted.style}:${prop.modelSeed}`])
    for (const segment of accepted.sightlines) generated.add(segment)
    misses = 0
    lastStyle = accepted.style
  }
  return result
}
