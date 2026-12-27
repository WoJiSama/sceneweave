import { Matrix4, Vector3, type PerspectiveCamera } from 'three'
import { collectMapLabels, type MapLabelEntry, type MapLabelMode, type RoofMode, type SpatialQueryV2, type WorldViewV2 } from '@sceneweave/core'
import type { RoofShelter, TerrainProviderV2 } from '@sceneweave/terrain'
import { worldPointMm } from './spatial-view.js'

interface LabelFloor {
  view: WorldViewV2
  architecture: { readonly roofShelter?: RoofShelter }
  terrainProvider?: TerrainProviderV2
}

interface ScreenLabel {
  entry: MapLabelEntry
  floor?: LabelFloor
  measured?: { text: string; width: number }
}

function behindWall(view: WorldViewV2, eye: Vector3, point: Vector3) {
  const dx = eye.x - point.x, dz = eye.z - point.z
  for (const wall of view.walls) {
    const ax = wall.startMm.x / 1000 - point.x, az = wall.startMm.y / 1000 - point.z
    const wx = (wall.endMm.x - wall.startMm.x) / 1000, wz = (wall.endMm.y - wall.startMm.y) / 1000
    const den = dx * wz - dz * wx
    if (Math.abs(den) < 1e-8) continue
    const t = (ax * wz - az * wx) / den, u = (ax * dz - az * dx) / den
    if (t <= 0 || t >= 1 || u < 0 || u > 1) continue
    const y = (point.y + t * (eye.y - point.y)) * 1000
    if (y >= wall.elevationMm && y <= wall.elevationMm + wall.heightMm) return true
  }
  return false
}

/** Project the actual roof deck for a frontage. Interior names stay below the deck. */
function labelPoint(point: Vector3, entry: MapLabelEntry, mode: RoofMode, shelter?: RoofShelter, terrain?: TerrainProviderV2) {
  const x = entry.positionMm.x / 1000, z = entry.positionMm.y / 1000
  let y = entry.elevationMm / 1000
  if (entry.kind !== 'room' && terrain) {
    const ground = entry.spaceId && terrain.isExcavation?.(entry.spaceId)
      ? terrain.getGroundHeightAt(x, z, entry.spaceId) : terrain.getHeightAt(x, z)
    y = Math.max(y, ground)
  }
  if (mode === 'exterior' && shelter && entry.kind === 'room' && entry.address) {
    const top = shelter.maxHeight + 1
    if (y < top) y = top + (y - top) * shelter.exposedFraction(x, top, z, x, y, z)
  }
  return point.set(x, y + .12, z)
}

function obscured(view: WorldViewV2, eye: Vector3, point: Vector3, mode: RoofMode, shelter?: RoofShelter) {
  return (mode === 'exterior' && shelter && shelter.exposedFraction(eye.x, eye.y, eye.z, point.x, point.y, point.z) < 1)
    || behindWall(view, eye, point)
}

export function visibleLabelPoint(view: WorldViewV2, entry: MapLabelEntry, eye: Vector3, mode: RoofMode,
  shelter?: RoofShelter, terrain?: TerrainProviderV2) {
  const point = labelPoint(new Vector3(), entry, mode, shelter, terrain)
  if (point.y >= eye.y || obscured(view, eye, point, mode, shelter)) return
  return point
}

/** The screen layer is independent of the scene graph and is excluded from GLB and reflections. */
export class MapLabelLayer3D {
  private view?: WorldViewV2
  private cameraMatrix = new Matrix4()
  private projection = new Matrix4()
  private roof?: RoofMode
  private shelter?: RoofShelter
  private terrain?: TerrainProviderV2
  private query?: SpatialQueryV2
  private siblings?: readonly LabelFloor[]
  private entries: ScreenLabel[] = []
  private blank = false
  private readonly point = new Vector3()
  private readonly projected = new Vector3()
  private width = 0
  private height = 0

  constructor(private canvas: HTMLCanvasElement, private mode: MapLabelMode) {}

  clear() {
    if (!this.blank) {
      this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height)
      this.blank = true
    }
    this.view = undefined
    this.query = this.siblings = undefined
    this.shelter = undefined
    this.terrain = undefined
    this.entries.length = 0
  }

  draw(view: WorldViewV2, camera: PerspectiveCamera, width: number, height: number, roof: RoofMode,
    shelter?: RoofShelter, terrain?: TerrainProviderV2, query?: SpatialQueryV2, siblings?: readonly LabelFloor[]) {
    if (width <= 0 || height <= 0 || this.mode === 'none') return
    const unchanged = this.view === view && this.query === query && this.siblings === siblings
    if (unchanged && this.width === width && this.height === height && this.roof === roof
      && this.shelter === shelter && this.terrain === terrain && this.cameraMatrix.equals(camera.matrixWorld)
      && this.projection.equals(camera.projectionMatrix)) return
    if (!unchanged) {
      this.view = view
      this.query = query
      this.siblings = siblings
      const score = (item: MapLabelEntry) => item.landmark ? 3 : item.kind === 'path' ? 2 : item.name ? 1 : 0
      const labels = (v: WorldViewV2) => collectMapLabels(v).sort((a, b) => score(b) - score(a))
      this.entries = labels(view).map(entry => ({ entry }))
      for (const floor of siblings ?? []) {
        const v = floor.view
        if (v.sourceId !== view.sourceId || v.audience !== view.audience || v.floor.id === view.floor.id) continue
        for (const entry of labels(v)) this.entries.push({ entry, floor })
      }
    }
    this.roof = roof
    this.shelter = shelter
    this.terrain = terrain
    this.cameraMatrix.copy(camera.matrixWorld)
    this.projection.copy(camera.projectionMatrix)
    const ratio = Math.min(2, this.canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1)
    if (this.width !== width || this.height !== height) {
      this.width = width
      this.height = height
      this.canvas.width = Math.round(width * ratio)
      this.canvas.height = Math.round(height * ratio)
      this.blank = true
    }
    const { point, projected: pos } = this
    const candidates = this.entries.length && camera.getWorldDirection(pos).y <= -.38
    if (this.blank && !candidates) return
    const ctx = this.canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    if (!this.blank) {
      ctx.clearRect(0, 0, width, height)
      this.blank = true
    }
    if (!candidates) return
    const visibleStreets = new Set<string>()
    const boxes: { x: number; y: number; w: number }[] = []
    const focalLength = height * camera.projectionMatrix.elements[5] / 2
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const eye = query && worldPointMm(camera.position)
    for (const label of this.entries) {
      const { entry, floor } = label
      const room = entry.kind === 'room'
      if (this.mode === 'auto' && room && !entry.name && !entry.landmark
        && entry.spanMm * focalLength < (camera.position.y - entry.elevationMm / 1000) * 48000) continue
      const cover = floor ? floor.architecture.roofShelter : shelter
      labelPoint(point, entry, roof, cover, floor ? floor.terrainProvider : terrain)
      if (point.y >= camera.position.y) continue
      const span = entry.spanMm / 1000 * focalLength / point.distanceTo(camera.position)
      if (this.mode === 'auto' && room && !entry.landmark && span < (entry.name ? 15 : 50)) continue
      pos.copy(point).project(camera)
      if (Math.max(Math.abs(pos.x), Math.abs(pos.y), Math.abs(pos.z)) > 1) continue
      const x = (1 + pos.x) * width / 2, y = (1 - pos.y) * height / 2
      const short = entry.streetId && visibleStreets.has(entry.streetId) && span < 75
      const text = entry.name && entry.address && (entry.landmark || this.mode === 'full')
        ? entry.name + ' · ' + entry.address : entry.name || (short ? entry.number : entry.address)
      ctx.font = '600 ' + (entry.landmark ? 14 : entry.name ? 12 : 11) + 'px system-ui, sans-serif'
      if (label.measured?.text !== text) label.measured = { text, width: Math.min(224, ctx.measureText(text).width + 14) }
      const w = label.measured.width
      if (x < w / 2 || x > width - w / 2 || y < 12 || y > height - 12 ||
        boxes.some(box => Math.abs(box.y - y) < 25 && Math.abs(box.x - x) < (box.w + w) / 2 + 5)) continue
      // Only trace labels that could claim space on screen. Never label through
      // a solid cliff, an upper deck, or another floor's opaque privacy volume.
      if (obscured(floor?.view ?? view, camera.position, point, roof, cover)) continue
      if (query && eye && query.traceSegment(eye, worldPointMm(point), 'sight', { ignoreRoofs: roof !== 'exterior' })) continue
      boxes.push({ x, y, w })
      if (entry.kind === 'path') visibleStreets.add(entry.id)
      const paper = room && !entry.landmark
      this.blank = false
      ctx.beginPath()
      ctx.roundRect(x - w / 2, y - 10.5, w, 21, room ? 5 : 11)
      ctx.fillStyle = paper ? '#fff4d9' : room ? '#74341e' : '#193e3c'
      ctx.fill()
      ctx.strokeStyle = paper ? '#765032' : '#ffe5af'
      ctx.stroke()
      ctx.fillStyle = paper ? '#302517' : '#fffae9'
      ctx.fillText(text, x, y, w - 8)
    }
  }
}
