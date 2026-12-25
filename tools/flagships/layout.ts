// Authoring coordinates are metres in plan, followed by absolute height.
// Only regular, editable world entities and embedded assets leave this module.
import {
  addRoomWithSharedWalls, buildCirclePolygonMm, createBlankMapProject, createNaturalSurface,
  getPackPropLabel, moodEnvironmentPatch, wallLengthMm,
  type AtmosphereMood, type BuildingProfileV2, type BuildingStoreys, type CameraViewpointV2, type FloorV2,
  type MaterialCategory, type NaturalBiomeV2, type OpeningStyleKind, type PathV2, type PropCategory, type PropV2,
  type RoofSpecV2, type RoomV2, type TerrainAreaV2, type TerrainExcavationV2, type TownRoofTone, type WallStyleKind,
  type WorldDocumentV2,
} from '@sceneweave/core'
import { encodeHeightfieldRle } from '@sceneweave/terrain'

export type XY = [number, number]
type XYZ = [number, number, number]
export const mm = (m: number) => Math.round(m * 1000)
export const pt = ([x, y]: XY) => ({ x: mm(x), y: mm(y) })
export const xyz = ([x, y, h]: XYZ) => ({ ...pt([x, y]), elevationMm: mm(h) })
export const rect = (x: number, y: number, w: number, d: number): XY[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]]
export const oval = (x: number, y: number, a: number, b: number, n = 32, roughness = 0): XY[] =>
  Array.from({ length: n }, (_, i) => {
    const u = i * Math.PI * 2 / n
    const r = 1 + roughness * (.5 * Math.sin(5 * u) + .3 * Math.cos(3 * u) + .2 * Math.sin(9 * u))
    return [x + a * r * Math.cos(u), y + b * r * Math.sin(u)]
  })
export function smooth(a: number, b: number, v: number) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

type House = {
  radius?: number
  level?: number
  storeys?: BuildingStoreys
  step?: number
  style?: WallStyleKind
  floor?: MaterialCategory
  roof?: Partial<RoofSpecV2>
  tone?: TownRoofTone
  profile?: BuildingProfileV2
  door?: number | false
  doorStyle?: OpeningStyleKind
  windows?: boolean
  space?: string
  private?: boolean
  landmark?: boolean
}

export class Layout {
  doc: WorldDocumentV2
  base: FloorV2
  floor: FloorV2
  private seed: number
  private count = 0
  constructor(id: string, name: string, packId: string, mood: AtmosphereMood, w: number, d: number, ground: string, seed: number) {
    this.seed = seed
    const doc = createBlankMapProject({
      name, packId, widthMm: mm(w), heightMm: mm(d), theme: 'outdoor',
      grid: { kind: 'none', originMm: { x: 0, y: 0 }, sizeMm: 1000, unit: 'm' }
    })
    doc.id = id
    this.doc = doc
    this.base = this.floor = doc.floors[0]
    this.base.name = ground
    this.base.terrainDomain = 'continuous'
    doc.environment = {
      ...doc.environment, ...moodEnvironmentPatch(mood, packId), stageMode: 'landscape',
      landscape: { baseFloorId: this.base.id, extentMm: 680000, seed }
    }
    doc.relations = { enabled: false, spatialVersion: 1 }
  }

  random() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0
    return this.seed / 4294967296
  }

  layer(id: string, name: string, elevation: number, domain: 'patches' | 'none' = 'none', host?: FloorV2) {
    const floor: FloorV2 = {
      id, name, index: this.doc.floors.length, elevationMm: mm(elevation), terrainDomain: domain,
      boundsMm: { ...this.base.boundsMm }, surfaceHostFloorId: host?.id
    }
    this.doc.floors.push(floor)
    return this.floor = floor
  }

  nature(biome: NaturalBiomeV2, density: number, tipColor?: string) {
    const n = createNaturalSurface(biome)
    n.seed = this.seed
    n.grass.density = density
    if (tipColor) n.grass.tipColor = tipColor
    this.floor.nature = n
    return n
  }

  relief(sample: (x: number, y: number) => number) {
    const cols = this.floor.boundsMm.width / 500 + 1, rows = this.floor.boundsMm.height / 500 + 1
    const heights = Array.from({ length: cols * rows }, (_, i) => mm(sample((i % cols) * .5, Math.floor(i / cols) * .5)))
    this.floor.heightfield = { originMm: pt([0, 0]), cellSizeMm: 500, cols, rows, rleMm: encodeHeightfieldRle(heights) }
  }

  private entity(kind: string) {
    return { id: kind + '-' + ++this.count, floorId: this.floor.id, visibility: 'public' as const }
  }

  area(material: MaterialCategory, points: XY[], settings: Partial<TerrainAreaV2> = {}) {
    const area: TerrainAreaV2 = {
      ...this.entity('area'), material, kind: settings.fluid ? 'water' : 'ground',
      priority: this.doc.terrainAreas.length, elevationMm: this.floor.elevationMm, polygonMm: points.map(pt), ...settings
    }
    this.doc.terrainAreas.push(area)
    return area
  }

  path(kind: PathV2['kind'], points: XY[], width: number, settings: Partial<PathV2> = {}) {
    const path: PathV2 = {
      ...this.entity(kind), kind, centerlineMm: points.map(pt), widthMm: mm(width),
      elevationMm: this.floor.elevationMm, material: kind === 'road' ? 'path-gravel' : kind === 'bridge' ? 'bridge-timber' : 'stone-floor',
      ...settings
    }
    this.doc.paths.push(path)
    return path
  }

  stairs(points: XY[], width: number, start: number, end: number, railing = true) {
    this.path('stairs', points, width, { elevationMm: mm(start), fromElevationMm: mm(start), toElevationMm: mm(end), railing })
  }

  cave(points: XY[], bottom: number, wall: number, rise: number, settings: Partial<TerrainExcavationV2> = {}) {
    const cut: TerrainExcavationV2 = {
      ...this.entity('cut'), terrainFloorId: this.base.id, polygonMm: points.map(pt),
      bottomElevationMm: mm(bottom), clearHeightMm: mm(wall), entranceFrame: 'masonry',
      ceiling: rise ? { kind: 'arch', riseMm: mm(rise), axisDeg: 90 } : { kind: 'natural' }, ...settings
    }
      ; (this.doc.excavations ??= []).push(cut)
    return cut
  }

  // Use the editor's shared-wall topology, including rooms on the upper floors.
  house(name: string, x: number, y: number, width: number, depth: number, spec: House = {}) {
    const { radius, style = 'plaster-timber', step = 3, storeys = 1, tone } = spec
    const tower = radius ? { centerMm: pt([x, y]), radiusMm: mm(radius), segments: 16, phaseDeg: 11.25 } : undefined
    const polygonMm = tower ? buildCirclePolygonMm(tower.centerMm, tower.radiusMm, tower.segments, tower.phaseDeg)
      : rect(x - width / 2, y - depth / 2, width, depth).map(pt)
    const result = addRoomWithSharedWalls(this.doc, {
      floorId: this.floor.id, name, purpose: name, polygonMm,
      elevationMm: spec.level === undefined ? this.floor.elevationMm : mm(spec.level), spaceId: spec.space,
      visibility: spec.private ? 'gm' : 'public', wallStyle: style, wallHeightMm: mm(step), floorMaterial: spec.floor ?? 'stone-floor'
    })
    this.doc = result.doc
    const room = this.doc.rooms.find(r => r.id === result.roomId)!
    const building = this.doc.buildings.find(b => b.id === result.buildingId)!
    if (tower) Object.assign(room, { footprintKind: 'circle', tower })
    if (spec.landmark) room.mapLabel = { name, landmark: true }
    const seed = Math.floor(this.random() * 1e6)
    if (building.roomIds.length === 1) {
      building.name = name
      building.facade = { seed, weathering: .22 }
      building.roof = {
        style: tower ? 'spire' : 'hip', material: tower ? 'slate' : 'terracotta', pitchDeg: tower ? 64 : 39,
        ridgeAxis: 'auto', overhangMm: 330, ...spec.roof
      }
      building.profile = { storeys, storeyHeightMm: mm(step), ...spec.profile }
    }
    if (tone) room.frontage = { storeys, roofTone: tone, wallStyle: style, facadeSeed: seed, roof: building.roof }
    const door = spec.door ?? 2
    if (door !== false && !tower) this.open(room, door, .5, 'door', Math.min(1.6, [width, depth][door % 2] * .44), spec.doorStyle)
    if (spec.windows !== false && !tower) {
      for (const edge of [0, 1, 2, 3]) {
        const length = [width, depth][edge % 2]
        if (length >= 5) for (const pos of [.21, .79]) this.open(room, edge, pos, 'window', .93)
        else if (door !== edge && length > 2.2) this.open(room, edge, .5, 'window', .78)
      }
    }
    return room
  }

  open(room: RoomV2, edge: number, fraction: number, kind: 'door' | 'window', width: number, style?: OpeningStyleKind, secret = false) {
    const a = room.polygonMm[edge], b = room.polygonMm[(edge + 1) % room.polygonMm.length]
    const p = { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction }
    for (const wall of this.doc.walls) {
      if (!wall.roomIds.includes(room.id) || (kind === 'window' && wall.roomIds.length > 1)) continue
      const len = wallLengthMm(wall), dx = (wall.endMm.x - wall.startMm.x) / len, dy = (wall.endMm.y - wall.startMm.y) / len
      const u = p.x - wall.startMm.x, v = p.y - wall.startMm.y
      const center = Math.round(u * dx + v * dy)
      if (Math.abs(u * dy - v * dx) > 1 || Math.min(center, len - center) < mm(width) / 2 + 65) continue
      if (wall.openings.some(o => Math.abs(o.centerOffsetMm - center) < (o.widthMm + mm(width)) / 2 + 100)) continue
      wall.openings.push({
        id: this.entity(kind).id, wallId: wall.id, kind, style, centerOffsetMm: center, widthMm: mm(width),
        sillMm: kind === 'door' ? 0 : 840, heightMm: kind === 'door' ? 2260 : 1300,
        state: !secret && kind === 'door' ? 'open' : 'closed', secret, locked: secret, revealed: !secret
      })
      return
    }
    if (kind === 'door') throw Error('No free wall at ' + room.name + ' / ' + edge)
  }

  prop(category: PropCategory, x: number, y: number, size: XYZ, opts: Partial<PropV2> = {}) {
    const [w, d, h] = size
    const prop: PropV2 = {
      ...this.entity('prop'), category, name: getPackPropLabel(opts.packId ?? this.doc.packId, category),
      modelSeed: Math.floor(this.random() * 1e6), positionMm: pt([x, y]), elevationMm: this.floor.elevationMm,
      sizeMm: { width: mm(w), depth: mm(d), height: mm(h) }, rotationDeg: 0,
      layer: category.endsWith('-tree') ? 'canopy' : 'object', ...opts
    }
    this.doc.props.push(prop)
    return prop
  }

  tree(x: number, y: number, h: number, category: PropCategory = 'broadleaf-tree', opts: Partial<PropV2> = {}) {
    const w = h * (category === 'pine-tree' ? .51 : .83)
    this.prop(category, x, y, [w, w, h], { rotationDeg: this.random() * 360, ...opts })
  }

  rocks(x: number, y: number, size: number, count = 4, tint?: string) {
    for (let i = 0; i < count; i++) {
      const r = i === 0 ? size : size * (.13 + this.random() * .42)
      const s = i === 0 ? 0 : size * (.4 + this.random() * .5)
      const a = this.random() * 6.28
      this.prop('boulder', x + Math.cos(a) * s, y + Math.sin(a) * s, [r, .78 * r, (.37 + .41 * this.random()) * r],
        { rotationDeg: this.random() * 360, tint })
    }
  }

  light(x: number, y: number, height: number, radius: number, intensity: number, color = '#ffb553', spaceId?: string, anchor?: XYZ) {
    this.doc.lights.push({
      ...this.entity('light'), positionMm: pt([x, y]), elevationMm: mm(height),
      radiusMm: mm(radius), intensity, color, spaceId,
      ...(anchor && { fixtureOffsetMm: xyz([anchor[0] - x, anchor[1] - y, anchor[2] - height]) })
    })
  }

  pose(name: string, from: XYZ, target: XYZ, fov: number, feet?: XYZ, options: Partial<CameraViewpointV2> = {}) {
    const pose: CameraViewpointV2 = {
      ...this.entity('view'), name, positionMm: xyz(from), targetMm: xyz(target),
      verticalFovDeg: fov, composition: 'world', roofMode: 'exterior', arrivalFeetMm: feet && xyz(feet), ...options
    }
      ; (this.doc.cameraViewpoints ??= []).push(pose)
    this.doc.opening3D ??= { kind: 'viewpoint', viewpointId: pose.id }
  }
}
