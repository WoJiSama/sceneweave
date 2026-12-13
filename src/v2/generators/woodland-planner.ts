import {
  distancePointToSegmentMm, FILL_MODEL_SEEDS, getTacticalGrid, getTokenFootprintMm, isLayerLocked, measurePathDeckMm, pointInPolygonMm,
  propRotationAxes, type PointMm, type PropV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { hasNonZeroHeightfield } from '@sceneweave/terrain'
import { createSeededRng } from './rng.js'

const trees = {
  'pine-tree': { name: '针叶松树', sizeMm: { width: 2300, depth: 2200, height: 5200 } },
  'broadleaf-tree': { name: '阔叶乔木', sizeMm: { width: 3500, depth: 3200, height: 5600 } },
}

export interface WoodlandOptions {
  seed: number
  count: number
  species: 'mixed' | keyof typeof trees
}

export const MAX_WOODLAND_TREES = 10_000
const minScale = 0.56
const maxScale = 1.36
const maxCrownRadius = Math.max(...Object.values(trees).map(({ sizeMm }) => Math.hypot(sizeMm.width, sizeMm.depth) * maxScale / 2))
const collisionCellMm = 8000

interface PlanBounds { left: number; top: number; right: number; bottom: number }
type CollisionTest = (point: PointMm, radiusMm: number) => boolean

function planBounds(points: readonly PointMm[]): PlanBounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { x, y } of points) {
    left = Math.min(left, x); right = Math.max(right, x)
    top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  return { left, top, right, bottom }
}

function inBounds({ x, y }: PointMm, { left, top, right, bottom }: PlanBounds, margin: number) {
  return x >= left - margin && x <= right + margin && y >= top - margin && y <= bottom + margin
}

function nearRing(point: PointMm, ring: PointMm[], clearanceMm: number) {
  for (let i = 0; i < ring.length; i++) {
    if (distancePointToSegmentMm(point, ring[i], ring[(i + 1) % ring.length]).distMm <= clearanceMm) return true
  }
  return false
}

/** Index the extent of each obstacle plus the largest possible crown. One cell lookup then suffices per attempt. */
class WoodlandClearance {
  private readonly cells = new Map<string, CollisionTest[]>()
  private readonly spanning: CollisionTest[] = []

  add(bounds: PlanBounds, paddingMm: number, overlaps: CollisionTest) {
    const { left, top, right, bottom } = bounds
    const reach = maxCrownRadius + paddingMm
    const x0 = Math.floor((left - reach) / collisionCellMm), x1 = Math.floor((right + reach) / collisionCellMm)
    const y0 = Math.floor((top - reach) / collisionCellMm), y1 = Math.floor((bottom + reach) / collisionCellMm)
    const test: CollisionTest = (point, radius) => inBounds(point, bounds, radius + paddingMm) && overlaps(point, radius + paddingMm)
    // Large lakes and long walls stay in a short supplemental list so their area cannot inflate memory use.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) {
      this.spanning.push(test)
      return
    }
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const key = `${x}/${y}`
      const cell = this.cells.get(key)
      if (cell) cell.push(test)
      else this.cells.set(key, [test])
    }
  }

  addRing(ring: PointMm[], paddingMm: number) {
    if (ring.length < 3) return
    this.add(planBounds(ring), paddingMm, (point, radius) => pointInPolygonMm(point, ring) || nearRing(point, ring, radius))
  }

  addSegment(start: PointMm, end: PointMm, paddingMm: number) {
    this.add(planBounds([start, end]), paddingMm, (point, radius) => distancePointToSegmentMm(point, start, end).distMm <= radius)
  }

  blocks(point: PointMm, radiusMm: number): boolean {
    const cell = this.cells.get(`${Math.floor(point.x / collisionCellMm)}/${Math.floor(point.y / collisionCellMm)}`)
    const test = (overlaps: CollisionTest) => overlaps(point, radiusMm)
    return this.spanning.some(test) || cell?.some(test) === true
  }
}

function existingClearance(doc: WorldDocumentV2, { floorId, visibility }: TerrainAreaV2) {
  const clearance = new WoodlandClearance()
  for (const area of doc.terrainAreas) {
    if (area.floorId === floorId && area.kind === 'water') clearance.addRing(area.polygonMm, 250)
  }
  for (const room of doc.rooms) {
    if (room.floorId === floorId) clearance.addRing(room.polygonMm, 550)
  }
  if (visibility === 'public') {
    for (const mask of doc.privacyMasks) {
      if (mask.floorId === floorId) clearance.addRing(mask.polygonMm, 0)
    }
  }
  for (const wall of doc.walls) {
    if (wall.floorId === floorId) clearance.addSegment(wall.startMm, wall.endMm, wall.thicknessMm / 2 + 350)
  }
  for (const path of doc.paths) {
    if (path.floorId !== floorId) continue
    if (path.kind === 'stairs' || path.kind === 'ramp') {
      const corners = measurePathDeckMm(path)?.corners ?? []
      for (let i = 1; i < corners.length; i++) {
        const from = corners[i - 1], to = corners[i]
        clearance.addRing([from.left, from.right, to.right, to.left], 200)
      }
    } else {
      // Round end caps and bends extend beyond the edges of a straight strip.
      for (let i = 1; i < path.centerlineMm.length; i++) {
        clearance.addSegment(path.centerlineMm[i - 1], path.centerlineMm[i], path.widthMm * 0.65 + 200)
      }
    }
  }
  const grid = getTacticalGrid(doc)
  for (const prop of doc.props) {
    if (prop.floorId !== floorId) continue
    const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, grid) : prop.sizeMm
    const scale = prop.token ? 1 : prop.scale ?? 1
    const halfWidth = width * (scale / 2), halfDepth = depth * (scale / 2)
    const { cos, sin } = propRotationAxes(prop.rotationDeg)
    const reach = Math.hypot(halfWidth, halfDepth)
    const { x, y } = prop.positionMm
    clearance.add({ left: x - reach, top: y - reach, right: x + reach, bottom: y + reach }, 150, (point, radius) => {
      const dx = point.x - x, dy = point.y - y
      const localX = Math.max(0, Math.abs(dx * cos + dy * sin) - halfWidth)
      const localY = Math.max(0, Math.abs(dy * cos - dx * sin) - halfDepth)
      return localX ** 2 + localY ** 2 <= radius ** 2
    })
  }
  return clearance
}

function latticeValue(x: number, y: number, seed: number) {
  let bits = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x5f356495) ^ Math.imul(seed, 0x6c8e9cf5)
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d)
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b)
  return ((bits ^ (bits >>> 16)) >>> 0) / 0xffffffff
}

function woodlandNoise(x: number, y: number, seed: number) {
  const ix = Math.floor(x), iy = Math.floor(y)
  const fx = x - ix, fy = y - iy
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy)
  const top = latticeValue(ix, iy, seed) * (1 - u) + latticeValue(ix + 1, iy, seed) * u
  const bottom = latticeValue(ix, iy + 1, seed) * (1 - u) + latticeValue(ix + 1, iy + 1, seed) * u
  return top * (1 - v) + bottom * v
}

function planarSupport(doc: WorldDocumentV2, source: TerrainAreaV2) {
  const patches = doc.terrainAreas.filter(area => area.floorId === source.floorId && area.kind === 'ground')
    .map(area => ({ area, bounds: planBounds(area.polygonMm), surfaceOrder: area.elevationMm + area.priority * 2 }))
    .sort((a, b) => b.surfaceOrder - a.surfaceOrder)
  return (point: PointMm) => {
    const covers = ({ area, bounds }: typeof patches[number]) => inBounds(point, bounds, 0) && pointInPolygonMm(point, area.polygonMm)
    const support = patches.find(covers)?.area ?? source
    // A public tree's saved position must not expose the elevation of a GM-only terrace.
    if (source.visibility === 'public' && support.visibility === 'gm') {
      const publicSupport = patches.find(patch => patch.area.visibility === 'public' && covers(patch))?.area ?? source
      if (support.elevationMm !== publicSupport.elevationMm) return undefined
    }
    // Leave room for the bevel on the edge of a raised patch.
    if (support !== source && support.elevationMm !== source.elevationMm && nearRing(point, support.polygonMm, 400)) return undefined
    return support.elevationMm
  }
}

/** Plan independent, editable trees. The count is a ceiling because some sites cannot fit a full stand. */
export function planWoodland(doc: WorldDocumentV2, areaId: string, options: WoodlandOptions): Omit<PropV2, 'id'>[] {
  const { count, seed, species } = options
  if (!Number.isFinite(count) || count < 1 || !Number.isFinite(seed) || (species !== 'mixed' && !Object.hasOwn(trees, species))) return []
  const area = doc.terrainAreas.find(candidate => candidate.id === areaId && candidate.kind === 'ground')
  const floor = area && doc.floors.find(candidate => candidate.id === area.floorId)
  if (!area || !floor || isLayerLocked(doc, area.layerId) || area.polygonMm.length < 3) return []

  const { x, y, width, height } = floor.boundsMm
  const floorBounds = { left: x, top: y, right: x + width, bottom: y + height }
  const shape = planBounds(area.polygonMm)
  const left = Math.max(x, shape.left), top = Math.max(y, shape.top)
  const spanX = Math.min(floorBounds.right, shape.right) - left, spanY = Math.min(floorBounds.bottom, shape.bottom) - top
  const smallestTree = species === 'mixed' ? trees['pine-tree'] : trees[species]
  if (Math.min(spanX, spanY) <= Math.hypot(smallestTree.sizeMm.width, smallestTree.sizeMm.depth) * minScale) return []

  const relief = hasNonZeroHeightfield(floor.heightfield)
  const elevationAt = relief ? () => floor.elevationMm : planarSupport(doc, area)
  const clearance = existingClearance(doc, area)
  const sites = createSeededRng(seed), appearance = createSeededRng(seed ^ 0x471983a9)
  const models = createSeededRng(seed ^ 0x541fb26c)
  const densitySeed = seed ^ 0x56965f35, habitatSeed = seed ^ 0x39cfd027
  const patchMm = Math.max(5000, Math.min(28_000, Math.min(spanX, spanY) / 3))
  const limit = Math.min(MAX_WOODLAND_TREES, Math.floor(count))
  const output: Omit<PropV2, 'id'>[] = []
  let misses = 0
  for (let i = 0; i < 512 + limit * 24 && misses < 4096 && output.length < limit; i++) {
    misses++
    const point = { x: Math.round(left + sites.next() * spanX), y: Math.round(top + sites.next() * spanY) }
    if (!Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y) || !pointInPolygonMm(point, area.polygonMm)) continue
    const u = (point.x - left) / patchMm, v = (point.y - top) / patchMm
    const density = woodlandNoise(u * 1.2, v * 1.2, densitySeed)
    if (!sites.chance(0.18 + 0.82 * density ** 2)) continue

    let category = species
    if (category === 'mixed') {
      const habitat = woodlandNoise(u, v, habitatSeed)
      const broadleaf = 0.1 + 0.8 * Math.max(0, Math.min(1, (habitat - 0.3) / 0.4))
      category = appearance.chance(broadleaf) ? 'broadleaf-tree' : 'pine-tree'
    }
    const { name, sizeMm } = trees[category]
    const scale = Math.round((minScale + (maxScale - minScale) * (appearance.next() + appearance.next()) / 2) * 100) / 100
    const radius = Math.hypot(sizeMm.width, sizeMm.depth) * scale / 2
    if (!inBounds(point, floorBounds, -radius) || nearRing(point, area.polygonMm, radius) || clearance.blocks(point, radius)) continue
    const elevationMm = elevationAt(point)
    if (elevationMm === undefined) continue
    output.push({
      floorId: area.floorId, ...(area.layerId !== undefined && { layerId: area.layerId }),
      category, name, positionMm: point, sizeMm: { ...sizeMm }, elevationMm, rotationDeg: appearance.int(0, 359), scale,
      layer: 'canopy', visibility: area.visibility, volumeKind: 'tree', modelSeed: models.pick(FILL_MODEL_SEEDS),
    })
    clearance.add(planBounds([point]), radius + 150, (other, minDistance) =>
      (point.x - other.x) ** 2 + (point.y - other.y) ** 2 <= minDistance ** 2)
    misses = 0
  }
  return output
}
