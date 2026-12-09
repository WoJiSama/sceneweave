import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { measurePathDeckMm } from '../../core/world.js'
import type { PathSectionMm, PathV2, TerrainAreaV2, WorldViewV2 } from '../../core/world.js'
import {
  addBeam, addBox, addMesh, meshGeometry, offsetRing, openRing, planRing, pointInRing, ringArea, ringStrip, surfaceGeometry, surfaceMaterial,
  texturedSurfaceMaterial,
} from './architecture.js'
import type { PlanPoint, PlanRing, ThreeThemePack } from './architecture.js'
import type { SurfaceTextureMode } from './engine.js'
import type { ResourceTracker } from './resource-tracker.js'

export interface TerrainScene {
  group: THREE.Group
  animate(elapsedSec: number): void
}

interface TerrainRegion {
  area: TerrainAreaV2
  ring: PlanRing
  y: number
}

type GroundHeight = (x: number, z: number) => number | undefined

function addPlinth(group: THREE.Group, view: WorldViewV2, top: number, pack: ThreeThemePack, tracker: ResourceTracker): void {
  const margin = view.terrainAreas.length || view.paths.length ? 0 : 0.6
  const { x, y, width, height } = view.boundsMm
  const centerX = (x + width / 2) / 1000
  const centerZ = (y + height / 2) / 1000
  const spanX = Math.max(0.1, width / 1000) + margin * 2
  const spanZ = Math.max(0.1, height / 1000) + margin * 2
  const wood = pack.getSurfaceMaterial(THREE, 'wood-floor')
  const loam = pack.getSurfaceMaterial(THREE, 'ground-loam')
  const outdoor = margin === 0
  const material = surfaceMaterial(outdoor ? loam : wood, tracker)
  material.color.multiplyScalar(outdoor ? 0.57 : 0.44)
  const walnut = surfaceMaterial(wood, tracker)
  walnut.color.multiply(new THREE.Color('#755643'))
  const lip = surfaceMaterial(wood, tracker)
  lip.color.multiply(new THREE.Color('#a47857'))

  const plinth = new THREE.Group()
  plinth.name = 'diorama-plinth'
  plinth.userData.plinth = true
  group.add(plinth)
  // Keep the plinth deck slightly below y = top so priority-0 ground planes never Z-fight with the plinth lip.
  const deck = top - 0.004
  addBox(plinth, 'plinth-body', [spanX - 0.016, 0.48, spanZ - 0.016], [centerX, deck - 0.31, centerZ], material)
  addBox(plinth, 'plinth-upper-edge', [spanX, 0.07, spanZ], [centerX, deck - 0.035, centerZ], lip)
  addBox(plinth, 'plinth-walnut-trim', [spanX, 0.10, spanZ], [centerX, deck - 0.60, centerZ], walnut)
}

function insetBank(ring: PlanRing, width: number, holes: PlanRing[] = []): PlanRing {
  for (let inset = width; inset >= 0.00025; inset *= 0.5) {
    const inner = offsetRing(ring, -inset)
    if (Math.sign(ringArea(inner)) !== Math.sign(ringArea(ring))) continue
    const clipped = clipping.intersection([ring], [inner])
    if (clipped.length === 1 && clipped[0].length === 1 && Math.abs(Math.abs(ringArea(clipped[0][0])) - Math.abs(ringArea(inner))) < 0.00001) {
      const consistent = inner.every(([x, z], i) => {
        const j = (i + 1) % inner.length
        return (inner[j][0] - x) * (ring[j][0] - ring[i][0]) + (inner[j][1] - z) * (ring[j][1] - ring[i][1]) > 0
      })
      if (consistent && holes.every(hole => !clipping.difference([hole], [inner]).length)) return inner
    }
  }
  return ring
}

function addWater(
  group: THREE.Group, region: TerrainRegion, groundHeight: GroundHeight, datum: number,
  pack: ThreeThemePack, tracker: ResourceTracker,
): (elapsedSec: number) => void {
  const { area, ring } = region
  const level = area.elevationMm / 1000
  const surfaceY = level + 0.16
  const bedY = level - 0.18
  const bankY = (x: number, z: number) => Math.max(surfaceY + 0.015, groundHeight(x, z) ?? datum)
  const inner = insetBank(ring, THREE.MathUtils.clamp((datum - level) * 0.68, 0.12, 0.34))
  const waterline: PlanRing = inner.map(([x, z], i) => {
    const [outerX, outerZ] = ring[i]
    const t = (surfaceY - level) / (bankY(outerX, outerZ) - level)
    return [THREE.MathUtils.lerp(x, outerX, t), THREE.MathUtils.lerp(z, outerZ, t)]
  })
  const riverbed = pack.getSurfaceMaterial(THREE, 'ground-gravel')
  const bed = surfaceMaterial(riverbed, tracker)
  bed.color.multiplyScalar(0.49)
  bed.side = THREE.DoubleSide
  const banks = pack.getSurfaceMaterial(THREE, 'ground-loam')
  const earth = surfaceMaterial(banks, tracker)
  earth.side = THREE.DoubleSide
  const surface = pack.getSurfaceMaterial(THREE, area.material)
  const material = surfaceMaterial(surface, tracker)
  material.transparent = true
  material.opacity = Math.min(surface.opacity ?? 0.74, 0.9)
  material.roughness = Math.min(surface.roughness, 0.3)
  material.depthWrite = false
  const water = new THREE.Group()
  water.name = 'recessed-water'
  water.userData.terrainId = area.id
  group.add(water)
  addMesh(water, 'riverbed-floor', surfaceGeometry([inner], bedY, riverbed.repeatMeters), bed)
  addMesh(water, 'riverbed-edge', ringStrip(inner, inner, bedY, level, riverbed.repeatMeters), bed)
  addMesh(water, 'sloped-riverbank', ringStrip(inner, ring, level, bankY, banks.repeatMeters), earth)
  const mesh = addMesh(water, 'water-surface', surfaceGeometry([waterline], surfaceY, surface.repeatMeters), material)
  mesh.castShadow = false
  mesh.renderOrder = 1
  const shallow = insetBank(waterline, 0.24)
  if (shallow !== waterline) {
    const tint = tracker.trackMaterial(new THREE.MeshBasicMaterial({ color: '#b1e8db', transparent: true,
      opacity: 0.38, vertexColors: true, depthWrite: false, side: THREE.DoubleSide }))
    const strip = ringStrip(waterline, shallow, surfaceY + 0.002, surfaceY + 0.002)
    const colors: number[] = []
    for (let i = 0; i < strip.getAttribute('position').count; i++) colors.push(1, 1, 1, i % 2 === 0 ? 1 : 0)
    strip.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4))
    const rim = addMesh(water, 'shallow-water-rim', strip, tint)
    rim.castShadow = rim.receiveShadow = false
    rim.renderOrder = 2
  }

  // Only the scene's water sampler moves. The texture cached by the pack is also used by other views.
  const animated = [material.map, material.bumpMap, material.roughnessMap].map(texture => {
    if (!texture) return null
    const copy = tracker.trackTexture(texture.clone())
    copy.wrapS = copy.wrapT = THREE.RepeatWrapping
    copy.needsUpdate = true
    return { texture: copy, offset: copy.offset.clone() }
  })
  material.map = animated[0]?.texture ?? null
  material.bumpMap = animated[1]?.texture ?? null
  material.roughnessMap = animated[2]?.texture ?? null
  return elapsedSec => {
    for (const channel of animated) {
      if (channel) channel.texture.offset.set((channel.offset.x + elapsedSec * 0.027) % 1, (channel.offset.y + elapsedSec * 0.012) % 1)
    }
  }
}

function roundedCenterline(path: PathV2): THREE.CurvePath<THREE.Vector2> | undefined {
  const points = path.centerlineMm.map(({ x, y }) => new THREE.Vector2(x / 1000, y / 1000))
    .filter((point, i, all) => i === 0 || !point.equals(all[i - 1]))
  if (points.length < 2) return undefined
  const curve = new THREE.CurvePath<THREE.Vector2>()
  let start = points[0]
  for (let i = 1; i < points.length - 1; i++) {
    const [previous, corner, next] = [points[i - 1], points[i], points[i + 1]]
    const before = previous.distanceTo(corner)
    const after = corner.distanceTo(next)
    const trim = Math.min(before * 0.28, after * 0.28, path.widthMm / 1750)
    const entry = corner.clone().lerp(previous, trim / before)
    const exit = corner.clone().lerp(next, trim / after)
    curve.add(new THREE.LineCurve(start, entry))
    curve.add(new THREE.QuadraticBezierCurve(entry, corner, exit))
    start = exit
  }
  curve.add(new THREE.LineCurve(start, points[points.length - 1]))
  return curve
}

function atDistance(curve: THREE.CurvePath<THREE.Vector2>, distance: number): THREE.Vector2 {
  return curve.getPoint(THREE.MathUtils.clamp(distance / curve.getLength(), 0, 1))
}

function acrossPath(curve: THREE.CurvePath<THREE.Vector2>, distance: number): THREE.Vector2 {
  const step = Math.min(0.035, curve.getLength() * 0.15)
  const delta = atDistance(curve, distance + step).sub(atDistance(curve, distance - step)).normalize()
  return new THREE.Vector2(-delta.y, delta.x)
}

function ribbonGeometry(
  curve: THREE.CurvePath<THREE.Vector2>, start: number, end: number, widthAt: (distance: number) => number,
  yAt: (distance: number) => number, repeat: [number, number] = [1, 1], thickness = 0,
): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const steps = THREE.MathUtils.clamp(Math.ceil((end - start) / 0.23), 2, 640)
  const stride = thickness > 0 ? 4 : 2
  for (let step = 0; step <= steps; step++) {
    const distance = THREE.MathUtils.lerp(start, end, step / steps)
    const point = atDistance(curve, distance)
    const width = widthAt(distance)
    const across = acrossPath(curve, distance).multiplyScalar(width / 2)
    const left = point.clone().add(across)
    const right = point.clone().sub(across)
    const y = yAt(distance)
    positions.push(left.x, y, left.y, right.x, y, right.y)
    uvs.push(distance / repeat[0], 0, distance / repeat[0], width / repeat[1])
    if (thickness > 0) {
      positions.push(left.x, y - thickness, left.y, right.x, y - thickness, right.y)
      uvs.push(distance / repeat[0], 0, distance / repeat[0], width / repeat[1])
    }
    if (step === 0) continue
    const a = (step - 1) * stride
    const b = step * stride
    indices.push(a, b, a + 1, a + 1, b, b + 1)
    if (thickness > 0) {
      indices.push(a + 2, a + 3, b + 2, a + 3, b + 3, b + 2)
      indices.push(a, a + 2, b, a + 2, b + 2, b)
      indices.push(a + 1, b + 1, a + 3, a + 3, b + 1, b + 3)
    }
  }
  if (thickness > 0) {
    const last = steps * stride
    indices.push(0, 1, 2, 1, 3, 2, last, last + 2, last + 1, last + 1, last + 2, last + 3)
  }
  return meshGeometry(positions, uvs, indices)
}

function buildRoad(
  group: THREE.Group, path: PathV2, curve: THREE.CurvePath<THREE.Vector2>, groundHeight: GroundHeight,
  pack: ThreeThemePack, tracker: ResourceTracker,
): void {
  const width = path.widthMm / 1000
  const datum = path.elevationMm / 1000
  const groundAt = (distance: number) => {
    const { x, y } = atDistance(curve, distance)
    return Math.max(datum, groundHeight(x, y) ?? datum) + 0.016
  }
  const triple = pack.getSurfaceMaterial(THREE, path.material)
  const material = surfaceMaterial(triple, tracker)
  const road = addMesh(group, 'road-ribbon', ribbonGeometry(curve, 0, curve.getLength(), () => width, groundAt, triple.repeatMeters), material)
  road.userData.pathId = path.id
  road.castShadow = false
  const edge = tracker.trackMaterial(material.clone())
  edge.color.multiplyScalar(0.75)
  const frame = addMesh(group, 'road-soft-edges', ribbonGeometry(curve, 0, curve.getLength(), () => width + 0.086,
    distance => groundAt(distance) - 0.008, triple.repeatMeters), edge)
  frame.userData.pathId = path.id
  frame.castShadow = false
}

function buildBridge(
  group: THREE.Group, path: PathV2, curve: THREE.CurvePath<THREE.Vector2>, groundHeight: GroundHeight,
  pierBottom: number, pack: ThreeThemePack, tracker: ResourceTracker,
): void {
  const bridge = new THREE.Group()
  bridge.name = 'timber-bridge'
  bridge.userData.pathId = path.id
  group.add(bridge)
  const width = path.widthMm / 1000
  const length = curve.getLength()
  const pathY = path.elevationMm / 1000
  const approachLength = Math.min(0.9, length * 0.20)
  const [first, last] = [atDistance(curve, 0), atDistance(curve, length)]
  const fromY = (groundHeight(first.x, first.y) ?? pathY) + 0.016
  const toY = (groundHeight(last.x, last.y) ?? pathY) + 0.016
  const rise = Math.max(Math.min(length * 0.072, 0.64), 0.17, pathY - Math.min(fromY, toY) + 0.12)
  const deckY = (distance: number) => THREE.MathUtils.lerp(fromY, toY, distance / length) + Math.sin(Math.PI * distance / length) * rise
  const deckStart = approachLength
  const deckEnd = length - approachLength
  const triple = pack.getSurfaceMaterial(THREE, path.material)
  const timber = surfaceMaterial(triple, tracker)
  const oak = tracker.trackMaterial(timber.clone())
  oak.color.multiplyScalar(0.46)
  const plankColors = [timber, tracker.trackMaterial(timber.clone()), tracker.trackMaterial(timber.clone())]
  plankColors[1].color.multiplyScalar(0.89)
  plankColors[2].color.multiplyScalar(0.79)
  const count = THREE.MathUtils.clamp(Math.round((deckEnd - deckStart) / 0.25), 2, 384)
  const spacing = (deckEnd - deckStart) / count
  const pointAt = (distance: number, offset = 0, drop = 0) => {
    const point = atDistance(curve, distance).addScaledVector(acrossPath(curve, distance), offset)
    return new THREE.Vector3(point.x, deckY(distance) - drop, point.y)
  }
  for (let i = 0; i < count; i++) {
    const distance = deckStart + (i + 0.5) * spacing
    // The curve tangent includes the arch so adjacent planks follow its slope.
    const along = pointAt(distance + spacing / 2).sub(pointAt(distance - spacing / 2)).normalize()
    const cross = acrossPath(curve, distance)
    const across = new THREE.Vector3(-cross.x, 0, -cross.y)
    const up = along.clone().cross(across).normalize()
    across.crossVectors(up, along).normalize()
    const plankDepth = 0.085
    const position = pointAt(distance).addScaledVector(up, -plankDepth / 2)
    const plank = addBox(bridge, 'bridge-deck-plank', [width, plankDepth, spacing * 0.91], position.toArray(), plankColors[i % 3])
    plank.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, along))
  }
  for (const side of [-1, 1]) {
    const offset = side * width * 0.39
    const spans = THREE.MathUtils.clamp(Math.ceil((deckEnd - deckStart) / 0.7), 3, 96)
    for (let i = 0; i < spans; i++) {
      const start = pointAt(THREE.MathUtils.lerp(deckStart, deckEnd, i / spans), offset, 0.174)
      const end = pointAt(THREE.MathUtils.lerp(deckStart, deckEnd, (i + 1) / spans), offset, 0.174)
      addBeam(bridge, 'bridge-oak-stringer', start, end, 0.21, 0.17, oak)
    }
    if (path.railing) {
      const count = THREE.MathUtils.clamp(Math.ceil(length / 1.25), 1, 96)
      addPathRailing(bridge, Array.from({ length: count + 1 }, (_, i) => {
        const foot = pointAt(length * i / count, side * width * 0.435)
        return { foot, top: foot.y + 0.72 }
      }), oak, width)
    }
    for (const fraction of [0.29, 0.71]) {
      const top = pointAt(fraction * length, offset, 0.19)
      if (top.y > pierBottom) {
        const beamWidth = Math.min(0.27, width * 0.22)
        addBox(bridge, 'bridge-pier', [beamWidth, top.y - pierBottom, beamWidth],
          [top.x, (top.y + pierBottom) / 2, top.z], oak)
      }
    }
  }
  const rampWidth = (distance: number) => width * (0.77 + 0.23 * Math.min(distance, length - distance) / approachLength)
  for (const [start, end] of [[0, deckStart], [deckEnd, length]]) {
    addMesh(bridge, 'bridge-end-ramp', ribbonGeometry(curve, start, end, rampWidth, deckY, triple.repeatMeters, 0.10), timber)
  }
}

function addPathRailing(group: THREE.Group, stations: { foot: THREE.Vector3; top: number }[], material: THREE.Material, width: number): void {
  const bar = Math.min(0.070, width * 0.06)
  let previous: THREE.Vector3 | undefined
  for (const { foot, top } of stations) {
    const tip = new THREE.Vector3(foot.x, top, foot.z)
    addBox(group, 'path-rail-post', [bar, top - foot.y, bar], [foot.x, (top + foot.y) / 2, foot.z], material)
    if (previous) addBeam(group, 'path-handrail', previous, tip, bar * 0.8, bar * 1.12, material)
    previous = tip
  }
}

function solidDeckGeometry(sections: PathSectionMm[], height: (section: PathSectionMm) => number, base: number,
  repeat: [number, number] = [1, 1]): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, horizontal = false) => {
    const start = positions.length / 3
    for (const p of [a, b, c, d]) {
      positions.push(p.x, p.y, p.z)
      if (horizontal) uvs.push(p.x / repeat[0], p.z / repeat[1])
      else uvs.push(Math.hypot(p.x - a.x, p.z - a.z) / repeat[0], p.y / repeat[1])
    }
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3)
  }
  const edges = sections.map(section => {
    const y = height(section)
    const left = new THREE.Vector3(section.left.x / 1000, y, section.left.y / 1000)
    const right = new THREE.Vector3(section.right.x / 1000, y, section.right.y / 1000)
    const center = new THREE.Vector3(section.center.x / 1000, y, section.center.y / 1000)
    return { left, right, center, lowLeft: left.clone().setY(base), lowRight: right.clone().setY(base) }
  })
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1]
    const b = edges[i]
    quad(a.left, b.left, b.center, a.center, true)
    quad(a.center, b.center, b.right, a.right, true)
    quad(a.lowRight, b.lowRight, b.lowLeft, a.lowLeft, true)
    quad(a.lowLeft, b.lowLeft, b.left, a.left)
    quad(a.right, b.right, b.lowRight, a.lowRight)
  }
  const first = edges[0]
  const last = edges[edges.length - 1]
  quad(first.lowRight, first.lowLeft, first.left, first.right)
  quad(last.lowLeft, last.lowRight, last.right, last.left)
  return meshGeometry(positions, uvs, indices)
}

function buildInclinedPath(group: THREE.Group, path: PathV2, datum: number, pack: ThreeThemePack, tracker: ResourceTracker): void {
  const deck = measurePathDeckMm(path)
  if (!deck) return
  const from = deck.fromElevationMm / 1000
  const to = deck.toElevationMm / 1000
  const base = Math.min(datum, path.elevationMm / 1000, from, to)
  const stairs = path.kind === 'stairs'
  const count = stairs ? path.stepCount ?? THREE.MathUtils.clamp(Math.round(Math.abs(to - from) / 0.18), 2, 64) : 1
  const grade = (section: PathSectionMm) => THREE.MathUtils.lerp(from, to, section.distanceMm / deck.lengthMm)
  // The first and last tread surfaces meet their authored landings in either direction.
  const treadTop = (i: number) => THREE.MathUtils.lerp(from, to, i / (count - 1))
  const triple = pack.getSurfaceMaterial(THREE, path.material)
  const material = surfaceMaterial(triple, tracker)
  const solid = new THREE.Group()
  solid.name = path.kind
  solid.userData.pathId = path.id
  group.add(solid)
  for (const [i, span] of deck.split(count).entries()) {
    const height = stairs ? () => treadTop(i) : grade
    const bottom = stairs || from === to ? Math.min(base, height(span[0]) - 0.025) : base
    addMesh(solid, stairs ? 'stair-tread' : 'ramp-wedge', solidDeckGeometry(span, height, bottom, triple.repeatMeters), material)
  }
  if (path.railing === false) return
  const rail = tracker.trackMaterial(material.clone())
  rail.color.multiplyScalar(0.55)
  const spans = deck.split(THREE.MathUtils.clamp(Math.ceil(deck.lengthMm / 1250), 1, 128))
  const stations = spans.flatMap((span, i) => i ? span.slice(1) : span)
  for (const side of ['left', 'right'] as const) {
    addPathRailing(solid, stations.map(section => {
      const i = Math.min(count - 1, Math.floor(section.distanceMm / deck.lengthMm * count))
      const foot = new THREE.Vector3(THREE.MathUtils.lerp(section.center.x, section[side].x, 0.87) / 1000,
        stairs ? treadTop(i) : grade(section), THREE.MathUtils.lerp(section.center.y, section[side].y, 0.87) / 1000)
      return { foot, top: grade(section) + 0.72 + (stairs ? Math.abs(to - from) / count : 0) }
    }), rail, path.widthMm / 1000)
  }
}

interface GroundPatch {
  outer: PlanRing
  plateau: PlanRing
  top: number
  feet: number[]
}

function triangleHeight(x: number, z: number, a: PlanPoint, b: PlanPoint, c: PlanPoint, ay: number, by: number, cy: number): number | undefined {
  const bx = b[0] - a[0], bz = b[1] - a[1], cx = c[0] - a[0], cz = c[1] - a[1]
  const det = bx * cz - bz * cx
  if (Math.abs(det) < 1e-12) return
  const u = ((x - a[0]) * cz - (z - a[1]) * cx) / det
  const v = (bx * (z - a[1]) - bz * (x - a[0])) / det
  if (u >= -1e-8 && v >= -1e-8 && u + v <= 1 + 1e-8) return ay + u * (by - ay) + v * (cy - ay)
}

function patchHeight({ outer, plateau, feet, top }: GroundPatch, x: number, z: number): number | undefined {
  if (pointInRing(x, z, plateau)) return top
  for (let i = 0; i < outer.length; i++) {
    const j = (i + 1) % outer.length
    const a = outer[i], b = outer[j]
    if (plateau === outer) {
      // Include boundary samples for adjoining banks and coincident ground layers.
      if (x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) && z >= Math.min(a[1], b[1]) && z <= Math.max(a[1], b[1])
        && Math.abs((x - a[0]) * (b[1] - a[1]) - (z - a[1]) * (b[0] - a[0])) < 1e-9) return top
    } else {
      const height = triangleHeight(x, z, a, plateau[i], b, feet[i], top, feet[j])
        ?? triangleHeight(x, z, plateau[i], plateau[j], b, top, top, feet[j])
      if (height !== undefined) return height
    }
  }
}

export function buildTerrain(
  view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, surfaceTextureMode: SurfaceTextureMode = 'blend-2d',
  includePlinth = true,
): TerrainScene {
  const group = new THREE.Group()
  group.name = 'terrain'
  const datum = view.floor.elevationMm / 1000
  const regions = view.terrainAreas.toSorted((a, b) => a.priority - b.priority).flatMap(area => {
    const ring = planRing(area.polygonMm)
    return ring.length >= 3 ? [{ area, ring, y: area.elevationMm / 1000 + area.priority * 0.002 }] : []
  })
  const ground = regions.filter(region => region.area.kind === 'ground')
  const water = regions.filter(region => region.area.kind === 'water')
  const patches: GroundPatch[] = []
  const groundHeight: GroundHeight = (x, z) => {
    let height: number | undefined
    for (const patch of patches) {
      const y = patchHeight(patch, x, z)
      if (y !== undefined) height = Math.max(height ?? -Infinity, y)
    }
    return height
  }
  const pierBottom = Math.min(datum - 0.8, ...water.map(({ area }) => area.elevationMm / 1000 - 0.18))
  const plinthTop = Math.min(datum, ...ground.map(region => region.y), ...water.map(({ area }) => area.elevationMm / 1000 - 0.18),
    ...view.rooms.map(room => room.elevationMm / 1000), ...view.walls.map(wall => wall.elevationMm / 1000),
    ...view.paths.map(path => path.kind === 'bridge' ? pierBottom : Math.min(path.elevationMm,
      path.fromElevationMm ?? path.elevationMm, path.toElevationMm ?? path.elevationMm) / 1000))
  if (includePlinth) addPlinth(group, view, plinthTop, pack, tracker)
  const holes = water.map(({ ring }) => [ring])
  const soil = pack.getSurfaceMaterial(THREE, 'ground-loam')
  const earth = surfaceMaterial(soil, tracker)
  earth.side = THREE.DoubleSide
  const animateWater: ((elapsedSec: number) => void)[] = []

  for (const { area, ring, y } of ground.sort((a, b) => a.y - b.y)) {
    const triple = pack.getSurfaceMaterial(THREE, area.material)
    const material = texturedSurfaceMaterial(triple, tracker, view, area.textureAssetId, surfaceTextureMode, [3, 3], 0.5)
    for (const polygon of holes.length ? clipping.difference([ring], ...holes) : [[ring]]) {
      const [outer, ...cutouts] = polygon.map(openRing)
      const support = (x: number, z: number) => Math.min(y, groundHeight(x, z) ?? datum)
      const feet = outer.map(([x, z]) => support(x, z))
      const rise = Math.min(y, area.elevationMm / 1000) - feet.reduce((low, foot) => Math.min(low, foot), Infinity)
      const plateau = rise > 0 ? insetBank(outer, THREE.MathUtils.clamp(0.22 + rise * 0.14, 0.22, 0.38), cutouts) : outer
      const mesh = addMesh(group, 'terrain-ground', surfaceGeometry([plateau, ...cutouts], y, triple.repeatMeters), material)
      mesh.userData.terrainId = area.id
      mesh.castShadow = false
      if (plateau !== outer) {
        const strip = ringStrip(outer, plateau, support, y, triple.repeatMeters, ringArea(outer) < 0)
        // Continue the plateau's plan-space texture across the bevel without a seam.
        const positions = strip.getAttribute('position')
        const uv = strip.getAttribute('uv')
        const [tileX, tileZ] = triple.repeatMeters ?? [1, 1]
        for (let i = 0; i < positions.count; i++) uv.setXY(i, positions.getX(i) / tileX, positions.getZ(i) / tileZ)
        const bevel = addMesh(group, 'sloped-ground-skirt', strip, material)
        bevel.userData.terrainId = area.id
      }
      if (y > plinthTop) {
        if (plateau === outer || feet.some(foot => foot > plinthTop)) {
          addMesh(group, 'ground-skirt', ringStrip(outer, outer, plinthTop, plateau === outer ? y : support, soil.repeatMeters), earth)
        }
        for (const hole of cutouts) addMesh(group, 'ground-skirt', ringStrip(hole, hole, plinthTop, y, soil.repeatMeters), earth)
      }
      patches.push({ outer, plateau, feet, top: y })
    }
  }
  for (const region of water) animateWater.push(addWater(group, region, groundHeight, datum, pack, tracker))
  for (const path of view.paths) {
    if (path.widthMm <= 0) continue
    if (path.kind === 'stairs' || path.kind === 'ramp') {
      buildInclinedPath(group, path, datum, pack, tracker)
      continue
    }
    const curve = roundedCenterline(path)
    if (!curve) continue
    if (path.kind === 'bridge') buildBridge(group, path, curve, groundHeight, pierBottom, pack, tracker)
    else buildRoad(group, path, curve, groundHeight, pack, tracker)
  }
  tracker.trackObject(group)
  return { group, animate: elapsedSec => animateWater.forEach(animate => animate(elapsedSec)) }
}
