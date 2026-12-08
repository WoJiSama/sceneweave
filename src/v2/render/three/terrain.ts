import clipping from 'polygon-clipping'
import * as THREE from 'three'
import type { MaterialCategory, PathV2, TerrainAreaV2, WorldViewV2 } from '../../core/world.js'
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
  addBox(plinth, 'plinth-body', [spanX - 0.016, 0.48, spanZ - 0.016], [centerX, top - 0.31, centerZ], material)
  addBox(plinth, 'plinth-upper-edge', [spanX, 0.07, spanZ], [centerX, top - 0.035, centerZ], lip)
  addBox(plinth, 'plinth-walnut-trim', [spanX, 0.10, spanZ], [centerX, top - 0.60, centerZ], walnut)
}

function insetBank(ring: PlanRing, width: number): PlanRing {
  for (let inset = width; inset >= 0.018; inset *= 0.5) {
    const inner = offsetRing(ring, -inset)
    if (Math.sign(ringArea(inner)) !== Math.sign(ringArea(ring))) continue
    const clipped = clipping.intersection([ring], [inner])
    if (clipped.length === 1 && clipped[0].length === 1 && Math.abs(Math.abs(ringArea(clipped[0][0])) - Math.abs(ringArea(inner))) < 0.00001) {
      const consistent = inner.every(([x, z], i) => {
        const j = (i + 1) % inner.length
        return (inner[j][0] - x) * (ring[j][0] - ring[i][0]) + (inner[j][1] - z) * (ring[j][1] - ring[i][1]) > 0
      })
      if (consistent) return inner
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

export function buildTerrain(
  view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, surfaceTextureMode: SurfaceTextureMode = 'blend-2d',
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
  const groundHeight: GroundHeight = (x, z) => {
    let height: number | undefined
    for (const region of ground) {
      if (pointInRing(x, z, region.ring)) height = Math.max(height ?? -Infinity, region.y)
    }
    return height
  }
  const pierBottom = Math.min(datum - 0.8, ...water.map(({ area }) => area.elevationMm / 1000 - 0.18))
  const plinthTop = Math.min(datum, ...ground.map(region => region.y), ...water.map(({ area }) => area.elevationMm / 1000 - 0.18),
    ...view.rooms.map(room => room.elevationMm / 1000), ...view.walls.map(wall => wall.elevationMm / 1000),
    ...view.paths.map(path => path.kind === 'bridge' ? pierBottom : path.elevationMm / 1000))
  addPlinth(group, view, plinthTop, pack, tracker)
  const holes = water.map(({ ring }) => [ring])
  const soil = pack.getSurfaceMaterial(THREE, 'ground-loam')
  const earth = surfaceMaterial(soil, tracker)
  earth.side = THREE.DoubleSide
  const animateWater: ((elapsedSec: number) => void)[] = []

  for (const region of regions) {
    const { area, ring, y } = region
    if (area.kind === 'water') {
      animateWater.push(addWater(group, region, groundHeight, datum, pack, tracker))
      continue
    }
    const triple = pack.getSurfaceMaterial(THREE, area.material)
    const material = texturedSurfaceMaterial(triple, tracker, view, area.textureAssetId, surfaceTextureMode, [3, 3], 0.5)
    for (const polygon of holes.length ? clipping.difference([ring], ...holes) : [[ring]]) {
      const rings = polygon.map(openRing)
      const mesh = addMesh(group, 'terrain-ground', surfaceGeometry(rings, y, triple.repeatMeters), material)
      mesh.userData.terrainId = area.id
      mesh.castShadow = false
      if (y > plinthTop) {
        for (const outline of rings) addMesh(group, 'ground-skirt', ringStrip(outline, outline, plinthTop, y, soil.repeatMeters), earth)
      }
    }
  }
  for (const path of view.paths) {
    if (path.widthMm <= 0) continue
    const curve = roundedCenterline(path)
    if (!curve) continue
    if (path.kind === 'bridge') buildBridge(group, path, curve, groundHeight, pierBottom, pack, tracker)
    else buildRoad(group, path, curve, groundHeight, pack, tracker)
  }
  tracker.trackObject(group)
  return { group, animate: elapsedSec => animateWater.forEach(animate => animate(elapsedSec)) }
}
