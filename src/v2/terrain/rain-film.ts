import { measureFluidCenterlineMm, projectFluidCenterlineSegmentMm, sameJsonValue, type MaterialCategory, type NaturalBiomeV2, type WorldViewV2 } from '@sceneweave/core'
import { clamp01, fluidRing, mix, padBounds, pointBounds, segmentBounds, spatialIndex } from './fluid-geometry.js'
import { decodeHeightfieldRle, sampleHeightfieldMm, sampleHeightfieldNormal } from './heightfield.js'
import { naturalNoise } from './natural-noise.js'
import { applyNaturalLock, createNaturalStrokeField } from './natural-strokes.js'
import { terrainAreaOrder } from './provider.js'

const biomeMaterial: Record<NaturalBiomeV2, MaterialCategory> = {
  meadow: 'ground-grass', sand: 'ground-gravel', rock: 'ground-rock', mud: 'ground-loam', snow: 'ground-moss',
}

/** The three channels represent retained moisture, darkening and specular response. */
function finish(material: MaterialCategory) {
  switch (material) {
    case 'wood-floor': case 'bridge-timber': return [0.75, 0.72, 0.58] as const
    case 'path-cobble': case 'basalt-floor': case 'stone-floor': case 'ground-rock': return [0.96, 0.52, 0.94] as const
    case 'dirt-floor': case 'ground-loam': return [1.35, 0.98, 0.47] as const
    case 'path-gravel': case 'ground-gravel': return [0.92, 0.77, 0.46] as const
    case 'water-stream': return [1, 0, 0] as const
    default: return [1.05, 0.72, 0.32] as const
  }
}

export function remainingFilm(drying: number, retention: number, incidence: number) {
  const t = drying / 100
  const rate = (0.55 + 1.25 * clamp01(incidence)) / Math.max(0.2, retention)
  return Math.pow(1 - t, rate)
}

/** At full wetness, slope and elevation only affect future drying. */
export function sameRainField(a: WorldViewV2, b: WorldViewV2, fullyWet = false): boolean {
  return a === b || (a.audience === b.audience && a.sourceId === b.sourceId && a.floor.id === b.floor.id &&
    sameJsonValue(a.boundsMm, b.boundsMm) && sameJsonValue(a.floor.nature, b.floor.nature) &&
    (fullyWet || sameJsonValue(a.floor.heightfield, b.floor.heightfield)) &&
    sameJsonValue(a.rooms, b.rooms) && sameJsonValue(a.buildings, b.buildings) &&
    sameJsonValue(a.paths, b.paths) && sameJsonValue(a.terrainAreas, b.terrainAreas))
}

export function rainField(view: WorldViewV2, maxCells?: number) {
  const steps = rainFieldSteps(view, maxCells)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

interface RainGrid {
  readonly key: string
  readonly cells: Float32Array
  readonly width: number
  readonly height: number
}

// A switch between the plan and the viewport must not rasterise the same
// 48k samples twice. Share only a finished full-resolution grid. The weak
// reference retains neither the project nor the typed array after both views
// close. A caller may mutate its output bytes or its input between calls.
const fullResolution = 48000
let latestGrid: WeakRef<RainGrid> | undefined

function rainGridKey(view: WorldViewV2) {
  return JSON.stringify([
    view.sourceId, view.audience, view.floor.id, view.boundsMm, view.floor.heightfield, view.floor.nature,
    view.rooms.map(r => [r.polygonMm, r.buildingId, r.frontage?.roof?.style, r.frontage?.roof?.overhangMm]),
    view.buildings.map(b => [b.id, b.roof.style, b.roof.overhangMm]),
    view.terrainAreas.map(a => [a.polygonMm, a.kind, a.priority, a.elevationMm, a.material]),
    view.paths.map(p => [p.centerlineMm, p.widthMm, p.kind, p.material]),
  ])
}

/** A small world-space field shared by plan and perspective. Build terrain and
 * shelter once. Scrubbing the sun or drying progress only updates the bytes. */
export function* rainFieldSteps(view: WorldViewV2, maxCells = fullResolution) {
  const key = maxCells === fullResolution ? rainGridKey(view) : ''
  const previous = latestGrid?.deref()
  if (key && previous?.key === key) return rainReader(previous)
  const { floor, boundsMm: b } = view
  const { nature, heightfield: hf } = floor
  const heights = hf && decodeHeightfieldRle(hf)
  const scale = Math.max(150, Math.sqrt(b.width * b.height / maxCells))
  const width = Math.max(1, Math.min(512, Math.ceil(b.width / scale)))
  const height = Math.max(1, Math.min(512, Math.ceil(b.height / scale)))
  const roofs = new Map(view.buildings.map(building => [building.id, building.roof]))
  const rooms = view.rooms.map(room => {
    const roof = room.frontage?.roof ?? (room.buildingId && roofs.get(room.buildingId))
    return { ring: fluidRing(room.polygonMm), edge: roof && roof.style !== 'none' ? roof.overhangMm : 0 }
  })
  const roomIndex = spatialIndex(rooms, room => padBounds(room.ring.bounds, room.edge))
  const natural = nature?.enabled === false ? undefined : nature
  // The base grass polygon predates biome editing. A painted biome and its
  // eraser must affect both views without changing the finish of a deck or road.
  const regions = view.terrainAreas.filter(area => !(natural && area.kind === 'ground' && area.priority <= 0 && area.material.startsWith('ground-')))
    .toSorted(terrainAreaOrder).map((area, index) =>
    ({ index, ring: fluidRing(area.polygonMm), material: area.kind === 'water' ? 'water-stream' as const : area.material }))
  const regionIndex = spatialIndex(regions, item => item.ring.bounds)
  const spans = view.paths.flatMap(path => measureFluidCenterlineMm(path.centerlineMm)
    .map(span => ({ span, path, radius: path.widthMm / 2 })))
  const pathIndex = spatialIndex(spans, ({ span, radius }) => padBounds(segmentBounds(span.startMm, span.endMm), radius))
  const strokes = createNaturalStrokeField(natural?.strokes ?? [])
  const cells = new Float32Array(width * height * 6)
  const base = biomeMaterial[natural?.biome ?? 'meadow']
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const i = row * width + col
    if (i % 1024 === 0) yield
    const x = Math.round(b.x + (col + 0.5) * b.width / width), y = Math.round(b.y + (row + 0.5) * b.height / height)
    const point = { x, y }, box = pointBounds(point)
    let sheltered = false
    roomIndex.search(box, ({ ring, edge }) => {
      sheltered = ring.contains(point) || !!(edge && ring.index.nearest(point, s => projectFluidCenterlineSegmentMm(s, point), edge))
      return sheltered
    })
    if (sheltered) continue
    let index = Infinity, material: MaterialCategory = base
    regionIndex.search(box, area => {
      if (area.index >= index || !area.ring.contains(point)) return
      index = area.index
      material = area.material
    })
    let deck = false, onPath = false
    pathIndex.search(box, ({ span, radius, path }) => {
      if (projectFluidCenterlineSegmentMm(span, point).separationMm > radius) return
      onPath = true
      deck = path.kind === 'bridge'
      if (deck || material !== 'water-stream') material = path.material
      return deck
    })
    if (material === 'water-stream') continue
    const original = finish(material)
    let retention: number = original[0], dark: number = original[1], gloss: number = original[2]
    let locked = 0, paint = 0
    strokes(point, (stroke, amount) => {
      if (stroke.kind === 'lock' || stroke.kind === 'unlock') {
        locked = applyNaturalLock(locked, stroke, amount)
        return
      }
      const factor = amount * (1 - locked)
      if (stroke.kind === 'wetness') paint = mix(paint, 1, factor)
      if (stroke.kind === 'erase') paint = mix(paint, 0, factor)
      if (!onPath && (stroke.kind === 'biome' || stroke.kind === 'erase')) {
        const target = stroke.kind === 'biome' ? finish(biomeMaterial[stroke.biome]) : original
        retention = mix(retention, target[0], factor)
        dark = mix(dark, target[1], factor)
        gloss = mix(gloss, target[2], factor)
      }
    })
    const relief = !deck && hf
    const n = relief ? sampleHeightfieldNormal(relief, x, y, heights) : { x: 0, y: 1, z: 0 }
    const alt = relief ? sampleHeightfieldMm(relief, x, y, heights) : 0
    const pool = clamp01(0.47 - alt / 1500 + (naturalNoise(x / 1300, y / 1050, 519) - 0.5) * 0.93)
    const offset = i * 6
    cells[offset] = n.x
    cells[offset + 1] = n.y
    cells[offset + 2] = n.z
    cells[offset + 3] = retention * (0.58 + 0.98 * pool) * (0.38 + 0.62 * n.y)
    cells[offset + 4] = dark * (1 - locked) * (1 - paint)
    cells[offset + 5] = gloss * (1 - locked) * (1 - paint)
  }
  const grid = { key, width, height, cells }
  if (key) latestGrid = new WeakRef(grid)
  return rainReader(grid)
}

function rainReader(grid: RainGrid) {
  const { width, height } = grid
  const data = new Uint8Array(width * height * 4)
  function update(drying: number, sun: { x: number; y: number; z: number }) {
    const { cells } = grid
    for (let i = 0, k = 0; i < cells.length; i += 6, k += 4) {
      const incidence = cells[i] * sun.x + cells[i + 1] * sun.y + cells[i + 2] * sun.z
      const film = drying === 0 ? 1 : remainingFilm(drying, cells[i + 3], incidence)
      data[k] = Math.round(255 * cells[i + 4] * film)
      data[k + 1] = Math.round(255 * cells[i + 5] * film)
      data[k + 2] = Math.round(255 * film)
      // Water and roof samples have no retention. All exposed finishes do.
      data[k + 3] = cells[i + 3] > 0 ? 255 : 0
    }
    return data
  }
  return { width, height, update }
}
