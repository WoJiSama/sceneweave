import * as THREE from 'three'
import clipping from 'polygon-clipping'
import type { BuildingDetailPlacement } from '@sceneweave/core'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { architecturalBox, assembleArchitecture, type ArchitecturalPart } from './architectural-parts.js'
import { openRing, ringStrip, surfaceGeometry, type PlanPoint, type PlanRing, type RegisterExteriorLight } from './architecture.js'
import type { ResourceTracker } from './resource-tracker.js'
import { sampleSceneGust } from './wind-field.js'
import {
  containsProjectedPoint,
  buildExtendedRoofProfile,
  heightOnRoofFacets,
  isRoofDeckStyle,
  roofFacetsFromGeometry,
  roofSegmentCuts,
  type RoofEnvelope3D,
  type RoofStyleExtended,
} from './roof-miter.js'

export interface RoundTowerMaterials {
  wall: THREE.Material
  roof: THREE.Material
  trim: THREE.Material
  iron: THREE.Material
  stone: THREE.Material
  glass: THREE.Material
  pennant?: THREE.Material
}

export interface RoundTowerSpec {
  roomId: string
  buildingId?: string
  centerM: [number, number]
  radiusM: number
  segments: number
  phase?: number
  baseY: number
  wallTopY: number
  storeys: number
  storeyHeightM: number
  roofStyle: RoofStyleExtended
  pitchDeg: number
  ridgeAxis?: 'auto' | 'x' | 'y'
  saltboxSide?: -1 | 1
  overhangM: number
  hasPennant?: boolean
  pennantColor?: string
  pennantId?: string
  pennants?: readonly BuildingDetailPlacement[]
  preparedEnvelope?: RoofEnvelope3D
  seed: number
  materials: RoundTowerMaterials
  neighbourEnvelopes?: readonly RoofEnvelope3D[]
  tracker: ResourceTracker
  windField?: boolean
}

export interface RoundTowerResult {
  group: THREE.Group
  envelope: RoofEnvelope3D
  decks: Array<{ positions: ArrayLike<number>; indices: ArrayLike<number> }>
  updateWind(seconds: number, direction: THREE.Vector2, sway: number, spatial?: import('@sceneweave/core').SpatialQueryV2): void
}

function distancePointToRing(x: number, z: number, ring: PlanRing): number {
  if (ring.length < 2) return Infinity
  if (containsProjectedPoint([ring], x, z)) return 0
  let best = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const len2 = dx * dx + dz * dz
    const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2)) : 0
    const d = Math.hypot(x - (a[0] + t * dx), z - (a[1] + t * dz))
    if (d < best) best = d
  }
  return best
}

function seededUnit(seed: number, salt: number): number {
  let h = (Math.imul(seed | 0, 374761393) + Math.imul(salt | 0, 668265263)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

function circleRing(cx: number, cz: number, radius: number, segments: number, phase = 0): PlanRing {
  const ring: PlanRing = []
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2 + phase
    ring.push([cx + Math.cos(angle) * radius, cz + Math.sin(angle) * radius])
  }
  return ring
}

type TowerShape = Pick<RoundTowerSpec, 'roomId' | 'centerM' | 'radiusM' | 'segments' | 'phase' | 'wallTopY' | 'baseY'
  | 'storeys' | 'storeyHeightM' | 'roofStyle' | 'pitchDeg' | 'ridgeAxis' | 'saltboxSide' | 'overhangM'>

function planarTowerRoof(spec: TowerShape, footprint: PlanRing, top: number) {
  const [cx, cz] = spec.centerM
  const cos = Math.cos(spec.phase ?? 0), sin = Math.sin(spec.phase ?? 0)
  return buildExtendedRoofProfile([footprint], {
    style: spec.roofStyle, pitchDeg: spec.pitchDeg, ridgeAxis: spec.ridgeAxis ?? 'auto',
    saltboxSide: spec.saltboxSide, id: `tower:${spec.roomId}`,
  }, top, {
    frontageAxis: 'x',
    toLocal: (x, z) => [(x - cx) * cos + (z - cz) * sin, (z - cz) * cos - (x - cx) * sin],
    toWorld: (x, z) => [cx + x * cos - z * sin, cz + x * sin + z * cos],
  })
}

export function prepareRoundTowerEnvelope(spec: TowerShape): RoofEnvelope3D {
  const { roomId, centerM: [cx, cz], wallTopY, storeys, storeyHeightM, roofStyle, pitchDeg, overhangM, baseY, phase = 0 } = spec
  const segments = Math.max(12, Math.min(36, Math.round(spec.segments)))
  const radius = Math.max(0.6, spec.radiusM)
  const top = wallTopY + Math.max(0, storeys - 1) * storeyHeightM
  const body = { polygon: [circleRing(cx, cz, radius, segments, phase)], bottom: baseY, top }
  const flat = isRoofDeckStyle(roofStyle), none = roofStyle === 'none'
  const eaveRadius = none ? radius : flat ? radius + Math.max(0.14, overhangM) : radius + Math.max(0.18, overhangM)
  const footprint = circleRing(cx, cz, eaveRadius, segments, phase)
  const common = { id: `tower:${roomId}`, baseY: top, body, footprint, ridgeSegments: [] }
  if (none) return { ...common, style: roofStyle, peakY: top, planes: [], heightAt: () => top }
  if (flat) {
    const deckY = top + 0.22
    return { ...common, style: roofStyle, peakY: roofStyle === 'battlement' ? deckY + 0.92 : deckY,
      planes: [{ nx: 0, ny: 1, nz: 0, d: deckY }], heightAt: () => deckY }
  }
  if (roofStyle !== 'spire') {
    const { envelope } = planarTowerRoof(spec, footprint, top)
    return { ...envelope, body }
  }
  const spirePitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(Math.max(pitchDeg, 58), 50, 80))
  const peakY = top + THREE.MathUtils.clamp(eaveRadius * Math.tan(spirePitch), 1.6, 10)
  const cone = { cx, cz, baseRadius: eaveRadius, baseY: top, peakY, flare: 0.28 }
  const geometry = buildFlaredSpireGeometry(cx, cz, top, peakY, eaveRadius, segments, cone.flare, phase)
  const facets = roofFacetsFromGeometry(geometry)
  geometry.dispose()
  return { ...common, style: 'spire', peakY, cone, planes: [], facets, facetsWithinFootprint: true,
    heightAt: (x, z) => heightOnRoofFacets(facets, x, z, top) }
}

function mergeAndDispose(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (!parts.length) return null
  const mixed = parts.some(part => Boolean(part.index) !== Boolean(parts[0].index))
  const normalized = mixed ? parts.map(p => (p.index ? p.toNonIndexed() : p)) : parts
  const merged = mergeGeometries(normalized)
  for (let i = 0; i < parts.length; i++) {
    if (normalized[i] !== parts[i]) normalized[i].dispose()
    parts[i].dispose()
  }
  return merged
}

/**
 * Ensures triangles on a radially symmetric geometry have outward/upward winding.
 */
function buildFlaredSpireGeometry(
  cx: number,
  cz: number,
  baseY: number,
  peakY: number,
  eaveRadius: number,
  segments: number,
  flare: number,
  phase: number,
): THREE.BufferGeometry {
  // 5 radial rings from peak down to eave (lower 3 rings curve gracefully outward via flare).
  const ts = [0, 0.28, 0.56, 0.80, 1.0]
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const rise = peakY - baseY
  const safeFlare = Math.max(0, Math.min(0.6, flare))
  const cols = segments + 1

  for (let r = 0; r < ts.length; r++) {
    const t = ts[r]
    const radius = eaveRadius * t
    const y = baseY + rise * (1 - t) * (1 - safeFlare * t)
    for (let s = 0; s <= segments; s++) {
      const u = s / segments
      const angle = u * Math.PI * 2 + phase
      positions.push(cx + Math.cos(angle) * radius, y, cz + Math.sin(angle) * radius)
      uvs.push(u * Math.max(2, Math.round(eaveRadius * 2)), (1 - t) * Math.max(1, rise * 0.7))
    }
  }

  for (let r = 0; r < ts.length - 1; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * cols + s
      const b = a + 1
      const c = (r + 1) * cols + s
      const d = c + 1
      if (r > 0) indices.push(a, b, c)
      indices.push(b, d, c)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

function buildSoffitRingGeometry(
  cx: number,
  cz: number,
  y: number,
  innerRadius: number,
  outerRadius: number,
  segments: number,
  phase: number,
): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2 + phase
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    positions.push(cx + cos * innerRadius, y, cz + sin * innerRadius)
    positions.push(cx + cos * outerRadius, y, cz + sin * outerRadius)
    uvs.push(i / segments, 0, i / segments, 1)
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3
    // Downward-facing underside soffit
    indices.push(a, b, c, b, d, c)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/**
 * Builds a curved flashing collar ring hugging the round tower exterior along
 * `neighbourEnvelope.heightAt(x, z) + 0.02` wherever a neighbouring roof intersects
 * the tower cylinder. Returns `null` if no neighbour roof is close enough.
 */
export function buildTowerRoofCollar(
  centerM: [number, number],
  radiusM: number,
  segments: number,
  baseY: number,
  towerTopY: number,
  neighbourEnvelopes: readonly RoofEnvelope3D[],
  material: THREE.Material,
  tracker?: ResourceTracker,
  phase = 0,
): THREE.Mesh | null {
  const [cx, cz] = centerM
  const ring = circleRing(cx, cz, radiusM, segments, phase)
  const collarHeight = 0.16
  const lift = 0.02

  const parts: THREE.BufferGeometry[] = []

  for (const neighbour of neighbourEnvelopes) {
    if (neighbour.style === 'none' || neighbour.footprint.length < 3) continue
    const dist = distancePointToRing(cx, cz, neighbour.footprint)
    if (dist > radiusM + 0.15) continue

    const positions: number[] = []
    const uvs: number[] = []
    const indices: number[] = []

    const outline = [neighbour.footprint, ...neighbour.holes ?? []]
    for (const [index, a] of ring.entries()) {
      const b = ring[(index + 1) % ring.length]
      const size = Math.hypot(b[0] - a[0], b[1] - a[1])
      const nx = (b[1] - a[1]) / size, nz = (a[0] - b[0]) / size
      const point = (t: number, out: number): PlanPoint =>
        [THREE.MathUtils.lerp(a[0], b[0], t) + nx * out, THREE.MathUtils.lerp(a[1], b[1], t) + nz * out]
      const cuts = [...new Set([...roofSegmentCuts(neighbour, a, b, true),
        ...roofSegmentCuts(neighbour, point(0, 0.105), point(1, 0.105), true)])].sort((x, y) => x - y)
      for (let j = 1; j < cuts.length; j++) {
        let start = cuts[j - 1], end = cuts[j]
        const mid = (start + end) / 2
        if (end - start < 0.001 || !containsProjectedPoint(outline, ...point(mid, 0.001))) continue
        const minY = Math.max(baseY, neighbour.baseY)
        const maxY = towerTopY
        const ay = neighbour.heightAt(...point(start, 0.001)), by = neighbour.heightAt(...point(end, 0.001))
        if (Math.max(ay, by) < minY - 0.001 || Math.min(ay, by) > maxY + 0.001) continue
        if (Math.abs(ay - by) > 1e-6) {
          const atHeight = (y: number) => THREE.MathUtils.lerp(cuts[j - 1], cuts[j], (y - ay) / (by - ay))
          if (ay < minY || ay > maxY) start = atHeight(THREE.MathUtils.clamp(ay, minY, maxY))
          if (by < minY || by > maxY) end = atHeight(THREE.MathUtils.clamp(by, minY, maxY))
        }
        if (end - start <= 0.001) continue
        const base = positions.length / 3
        for (const t of [start, end]) {
          const inner = point(t, 0.004)
          const out = containsProjectedPoint(outline, ...point(mid, 0.105)) ? 0.105 : 0.006
          const outer = point(t, out)
          positions.push(inner[0], neighbour.heightAt(...inner) + lift + collarHeight, inner[1],
            outer[0], neighbour.heightAt(...outer) + lift, outer[1])
          const u = (index + t) * size
          uvs.push(u, 1, u, 0)
        }
        indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
      }
    }

    if (indices.length) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
      geo.setIndex(indices)
      geo.computeVertexNormals()
      parts.push(geo)
    }
  }

  const merged = mergeAndDispose(parts)
  if (!merged) return null
  merged.computeBoundingBox()
  merged.computeBoundingSphere()
  tracker?.trackGeometry(merged)

  const mesh = new THREE.Mesh(merged, material)
  mesh.name = 'tower-roof-collar'
  mesh.castShadow = false
  mesh.receiveShadow = true
  mesh.userData.ignorePlacement = true
  return mesh
}

function isWindowBlocked(
  cx: number,
  cz: number,
  radius: number,
  angle: number,
  y: number,
  neighbours: readonly RoofEnvelope3D[],
): boolean {
  const px = cx + Math.cos(angle) * (radius + 0.15)
  const pz = cz + Math.sin(angle) * (radius + 0.15)
  for (const neighbour of neighbours) {
    if (neighbour.body && y >= neighbour.body.bottom && y <= neighbour.body.top
      && containsProjectedPoint(neighbour.body.polygon, px, pz)) return true
    if (neighbour.style === 'none' || neighbour.footprint.length < 3) continue
    if (y < neighbour.baseY - 0.1 || y > neighbour.peakY + 0.1) continue
    if (containsProjectedPoint([neighbour.footprint, ...neighbour.holes ?? []], px, pz)) {
      if (y <= neighbour.heightAt(px, pz) + 0.25) return true
    }
  }
  return false
}

function buildCurvedPennantGeometry(poleHeight: number, length: number, drop: number, seed: number): THREE.BufferGeometry {
  const cols = 6
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const phase = seededUnit(seed, 91) * Math.PI * 2
  for (let i = 0; i <= cols; i++) {
    const t = i / cols
    const x = t * length
    const wave = Math.sin(t * Math.PI * 1.6 + phase) * 0.045 * t
    const halfH = (drop * 0.5) * (1 - t * 0.92)
    const droop = -0.06 * t * t
    positions.push(x, poleHeight - drop * 0.5 + droop + halfH, wave)
    positions.push(x, poleHeight - drop * 0.5 + droop - halfH, wave)
    uvs.push(t, 1, t, 0)
  }
  for (let i = 0; i < cols; i++) {
    const a = i * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3
    indices.push(a, c, b, b, c, d)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export function buildRoundTowerRoofAndDetails(spec: RoundTowerSpec, registerLight?: RegisterExteriorLight): RoundTowerResult {
  const {
    roomId,
    buildingId,
    centerM,
    radiusM,
    phase = 0,
    baseY,
    wallTopY,
    storeys,
    storeyHeightM,
    roofStyle,
    hasPennant,
    pennantColor,
    pennantId,
    seed,
    materials,
    neighbourEnvelopes = [],
    tracker,
  } = spec

  const [cx, cz] = centerM
  const segments = Math.max(12, Math.min(36, Math.round(spec.segments)))
  const safeRadius = Math.max(0.6, radiusM)
  const extraStoreys = Math.max(0, Math.round(storeys) - 1)
  const envelope = spec.preparedEnvelope ?? prepareRoundTowerEnvelope(spec)
  const towerTopY = envelope.baseY

  const group = new THREE.Group()
  group.name = 'round-tower'
  group.userData = { roomId, buildingId, roundTower: true }

  const decks: RoundTowerResult['decks'] = []
  const flags: {
    mesh: THREE.Mesh
    site: THREE.Vector3
    restAngle: number
    seconds: { value: number }
    strength: { value: number }
  }[] = []
  const windPoint = new THREE.Vector3()

  const addMesh = (
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    castShadow = true,
    receiveShadow = true,
  ) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = castShadow
    mesh.receiveShadow = receiveShadow
    group.add(mesh)
    return mesh
  }

  // 1. Upper-storey radial masonry cylinder, stringcourses, and slit/arched windows.
  if (extraStoreys > 0) {
    const shell = envelope.body!.polygon[0]
    const wallParts: ArchitecturalPart[] = []
    const jointParts: ArchitecturalPart[] = []
    const courseParts: THREE.BufferGeometry[] = []
    const surroundParts: ArchitecturalPart[] = []
    const glassParts: ArchitecturalPart[] = []

    for (let s = 0; s < extraStoreys; s++) {
      const floorY = wallTopY + s * storeyHeightM
      const courseGeo = new THREE.CylinderGeometry(safeRadius + 0.055, safeRadius + 0.055, 0.11, segments, 1, true).rotateY(Math.PI / 2 - phase)
      courseGeo.translate(cx, floorY + 0.02, cz)
      courseParts.push(courseGeo)

      const windowCount = Math.max(3, Math.min(8, Math.round(safeRadius * 2.2)))
      const windowMidY = floorY + storeyHeightM * 0.56
      const windowOffset = Math.floor(seededUnit(seed, 17 + s) * segments / windowCount)
      const windowEdges = new Set(Array.from({ length: windowCount }, (_, i) => (Math.floor(i * segments / windowCount) + windowOffset) % segments))
      for (const [edge, [ax, az]] of shell.entries()) {
        const [bx, bz] = shell[(edge + 1) % shell.length]
        const dx = bx - ax, dz = bz - az, length = Math.hypot(dx, dz)
        const nx = dz / length, nz = -dx / length
        const angle = -Math.atan2(dz, dx)
        const window = windowEdges.has(edge) && length >= 0.30
          && !isWindowBlocked(cx, cz, safeRadius, Math.atan2(nz, nx), windowMidY, neighbourEnvelopes)
        const width = Math.min(0.28, length * 0.38)
        const height = Math.min(0.72, storeyHeightM * 0.39)
        const sill = windowMidY - height / 2, head = windowMidY + height / 2
        const left = (length - width) / 2, right = left + width
        const block = (from: number, to: number, low: number, high: number, offset: number, depth: number) => {
          const center = (from + to) / (2 * length)
          return architecturalBox(tracker, [to - from, high - low, depth],
            [ax + dx * center + nx * offset, (low + high) / 2, az + dz * center + nz * offset], angle, 'y')
        }
        const wallBand = (from: number, to: number, low: number, high: number) => {
          if (to - from > 0.001 && high - low > 0.001) wallParts.push(block(from, to, low, high, -0.06, 0.12))
        }
        if (window) {
          wallBand(0, length, floorY, sill)
          wallBand(0, left, sill, head)
          wallBand(right, length, sill, head)
          wallBand(0, length, head, floorY + storeyHeightM)
          surroundParts.push(block(left - 0.035, left + 0.015, sill, head, 0.008, 0.065),
            block(right - 0.015, right + 0.035, sill, head, 0.008, 0.065),
            block(left - 0.05, right + 0.05, sill - 0.09, sill + 0.008, 0.035, 0.10),
            block(left - 0.041, right + 0.041, head - 0.006, head + 0.075, 0.012, 0.075))
          const glassOffset = -.026, glassDepth = .018
          glassParts.push(block(left, right, sill, head, glassOffset, glassDepth))
          const face = glassOffset + glassDepth / 2
          registerLight?.(`tower:${s}:${edge}`,
            new THREE.Vector3((ax + bx) / 2 + nx * face, windowMidY, (az + bz) / 2 + nz * face), 'window', width)
        } else wallBand(0, length, floorY, floorY + storeyHeightM)

        const rows = Math.min(11, Math.max(5, Math.round(storeyHeightM / 0.34)))
        const rowHeight = storeyHeightM / rows
        const jointCount = Math.min(5, Math.max(1, Math.round(length / 0.56)))
        for (let row = 0; row < rows; row++) {
          const low = floorY + row * rowHeight, high = low + rowHeight
          const ranges: [number, number][] = window && low < head + 0.075 && high > sill - 0.09
            ? [[0, Math.max(0, left - 0.045)], [Math.min(length, right + 0.045), length]]
            : [[0, length]]
          for (const [start, end] of ranges) {
            if (end - start < 0.045) continue
            for (let j = -1; j < jointCount; j++) {
              const along = (j + ((row + edge) % 2) * 0.5) * length / jointCount
              const from = Math.max(start + 0.006, along + 0.012)
              const to = Math.min(end - 0.006, along + length / jointCount - 0.012)
              if (to - from > 0.025) jointParts.push(block(from, to, low + 0.014, high - 0.014, 0.001, 0.024))
            }
          }
        }
      }
    }

    const walls = assembleArchitecture(wallParts)
    if (walls) addMesh('tower-upper-masonry', walls, materials.wall)
    const radialStone = assembleArchitecture(jointParts)
    if (radialStone) addMesh('tower-radial-stone', radialStone, materials.wall)
    const coursesMerged = mergeAndDispose(courseParts)
    if (coursesMerged) addMesh('tower-stringcourse', coursesMerged, materials.stone)

    const surroundsMerged = assembleArchitecture(surroundParts)
    if (surroundsMerged) addMesh('tower-window', surroundsMerged, materials.stone)

    const glassMerged = assembleArchitecture(glassParts)
    if (glassMerged) addMesh('tower-window-glass', glassMerged, materials.glass, false, false)
  }

  // 2. Tower roof (flared conical spire, battlement crown, or none).
  let pennantAnchorY = towerTopY
  if (isRoofDeckStyle(roofStyle)) {
    const deckY = envelope.heightAt(cx, cz)
    const deckRadius = Math.hypot(envelope.footprint[0][0] - cx, envelope.footprint[0][1] - cz)
    const deckGeo = new THREE.CylinderGeometry(deckRadius, deckRadius, deckY - towerTopY, segments).rotateY(Math.PI / 2 - phase)
    deckGeo.translate(cx, towerTopY + 0.11, cz)
    const deckMesh = addMesh('tower-battlement-deck', deckGeo, roofStyle === 'battlement' ? materials.stone : materials.roof)
    if (deckGeo.index?.count) {
      decks.push({
        positions: deckGeo.getAttribute('position').array,
        indices: deckGeo.index.array,
      })
    }
    deckMesh.userData.roofPart = true

    if (roofStyle === 'battlement') {
      // Corbelled machicolations under parapet ring.
      const corbelParts: ArchitecturalPart[] = []
      const merlonParts: ArchitecturalPart[] = []
      const copingParts: ArchitecturalPart[] = []
      const merlonCount = Math.min(96, Math.max(8, Math.round(2 * Math.PI * deckRadius / 0.86)))

      for (let i = 0; i < merlonCount; i++) {
        const angle = (i / merlonCount) * Math.PI * 2 + phase
        const rotY = -angle + Math.PI / 2

        corbelParts.push(architecturalBox(tracker, [0.18, 0.24, 0.20], [
          cx + Math.cos(angle) * (safeRadius + 0.06),
          towerTopY - 0.04,
          cz + Math.sin(angle) * (safeRadius + 0.06),
        ], rotY, 'y'))

        const arcSpan = ((Math.PI * 2) / merlonCount) * deckRadius
        const merlonWidth = Math.max(0.26, arcSpan * 0.56)
        const x = cx + Math.cos(angle) * (deckRadius - 0.06), z = cz + Math.sin(angle) * (deckRadius - 0.06)
        merlonParts.push(architecturalBox(tracker, [merlonWidth, 0.52, 0.24], [x, deckY + 0.58, z], rotY, 'y'))
        copingParts.push(architecturalBox(tracker, [merlonWidth + 0.06, 0.08, 0.30], [x, deckY + 0.88, z], rotY, 'y'))
      }

      // Continuous low parapet ring wall.
      const ringOuter = deckRadius + 0.04
      const ringInner = Math.max(0.3, deckRadius - 0.22)
      const wallParts: ArchitecturalPart[] = []
      for (let i = 0; i < segments; i++) {
        const a0 = (i / segments) * Math.PI * 2
        const a1 = ((i + 1) / segments) * Math.PI * 2
        const mid = (a0 + a1) / 2 + phase
        const segLen = 2 * ringOuter * Math.sin((a1 - a0) / 2) + 0.02
        wallParts.push(architecturalBox(tracker, [segLen, 0.34, ringOuter - ringInner], [
          cx + Math.cos(mid) * ((ringOuter + ringInner) / 2),
          deckY + 0.17,
          cz + Math.sin(mid) * ((ringOuter + ringInner) / 2),
        ], -mid + Math.PI / 2, 'y'))
      }

      const corbelsMerged = assembleArchitecture(corbelParts)
      if (corbelsMerged) addMesh('tower-machicolation', corbelsMerged, materials.stone)

      const wallMerged = assembleArchitecture(wallParts)
      if (wallMerged) addMesh('tower-parapet-wall', wallMerged, materials.stone)

      const merlonsMerged = assembleArchitecture(merlonParts)
      if (merlonsMerged) addMesh('tower-merlon', merlonsMerged, materials.stone)

      const copingsMerged = assembleArchitecture(copingParts)
      if (copingsMerged) addMesh('tower-coping', copingsMerged, materials.trim)
    }
    pennantAnchorY = deckY
  } else if (envelope.cone) {
    const { baseRadius: eaveRadius, peakY, flare } = envelope.cone

    const spireGeo = buildFlaredSpireGeometry(cx, cz, towerTopY, peakY, eaveRadius, segments, flare, phase)
    const spireMesh = addMesh('tower-spire-roof', spireGeo, materials.roof)
    spireMesh.userData.roofPart = true
    if (spireGeo.index?.count) {
      decks.push({
        positions: spireGeo.getAttribute('position').array,
        indices: spireGeo.index.array,
      })
    }

    const soffitGeo = buildSoffitRingGeometry(cx, cz, towerTopY, safeRadius * 0.96, eaveRadius, segments, phase)
    addMesh('tower-eave-soffit', soffitGeo, materials.trim, false, true)

    const fasciaGeo = new THREE.CylinderGeometry(eaveRadius + 0.02, eaveRadius + 0.02, 0.10, segments, 1, true).rotateY(Math.PI / 2 - phase)
    fasciaGeo.translate(cx, towerTopY - 0.04, cz)
    addMesh('tower-eave-fascia', fasciaGeo, materials.trim)

    // Decorative finial orb + spike.
    const finialBase = new THREE.SphereGeometry(0.11, 10, 8)
    finialBase.translate(cx, peakY + 0.06, cz)
    const finialSpike = new THREE.ConeGeometry(0.055, 0.56, 8)
    finialSpike.translate(cx, peakY + 0.36, cz)
    const finialGeo = mergeAndDispose([finialBase, finialSpike])
    if (finialGeo) addMesh('tower-finial', finialGeo, materials.iron)

    pennantAnchorY = peakY + 0.55
  } else if (roofStyle !== 'none') {
    const profile = planarTowerRoof(spec, envelope.footprint, towerTopY)
    const microns = 1e6
    const fixed = (ring: PlanRing): PlanRing => ring.map(([x, z]) => [Math.round(x * microns), Math.round(z * microns)])
    const outline = [fixed(envelope.footprint)]
    for (const [index, face] of profile.faces.entries()) {
      for (const polygon of clipping.intersection(outline, [fixed(face)])) {
        const rings = polygon.map(ring => openRing(ring.map(([x, z]) => [x / microns, z / microns])))
        const slope = profile.slopes[index]
        const deck = surfaceGeometry(rings, slope)
        const mesh = addMesh('pitched-roof-deck', deck, materials.roof)
        mesh.userData.roofPart = true
        if (deck.index?.count) decks.push({ positions: deck.getAttribute('position').array, indices: deck.index.array })
        addMesh('roof-underside', surfaceGeometry(rings, (x, z) => slope(x, z) - 0.12, [1, 1], false), materials.trim)
      }
    }
    const split = (ring: PlanRing): PlanRing => ring.flatMap((a, index) => {
      const b = ring[(index + 1) % ring.length]
      return roofSegmentCuts(envelope, a, b).slice(0, -1).map((t): PlanPoint => [
        THREE.MathUtils.lerp(a[0], b[0], t), THREE.MathUtils.lerp(a[1], b[1], t),
      ])
    })
    const rim = split(envelope.footprint), support = split(envelope.body!.polygon[0])
    addMesh('tower-eave-fascia', ringStrip(rim, rim, (x, z) => profile.height(x, z) - 0.12, profile.height), materials.trim)
    addMesh('tower-roof-wall-cap', ringStrip(support, support, towerTopY, (x, z) =>
      Math.max(towerTopY, profile.height(x, z) - 0.12)), materials.wall)
    pennantAnchorY = profile.height(cx, cz)
  }

  // 3. Tower-roof intersection collar against nearby neighbour roofs.
  if (neighbourEnvelopes.length) {
    const collar = buildTowerRoofCollar(
      centerM,
      safeRadius,
      segments,
      baseY,
      towerTopY,
      neighbourEnvelopes,
      materials.iron,
      undefined,
      phase,
    )
    if (collar) group.add(collar)
  }

  // 4. Optional pennant flagpole + curved triangular wind pennant.
  const pennants = spec.pennants ?? (hasPennant ? [{ id: pennantId ?? 'auto:pennant', edgeIndex: 0,
    positionMm: { x: cx * 1000, y: cz * 1000 }, offsetMm: 0, color: pennantColor }] : [])
  for (const pennant of pennants) {
    const flagX = pennant.positionMm.x / 1000, flagZ = pennant.positionMm.y / 1000
    const anchor = containsProjectedPoint([envelope.footprint], flagX, flagZ) && Math.hypot(flagX - cx, flagZ - cz) > 0.06
      ? envelope.heightAt(flagX, flagZ)
      : pennantAnchorY
    const siteY = anchor + pennant.offsetMm / 1000
    const poleHeight = 1.45
    const poleGeo = new THREE.CylinderGeometry(0.026, 0.032, poleHeight, 8)
    poleGeo.translate(flagX, siteY + poleHeight / 2, flagZ)
    const pole = addMesh('tower-flagpole', poleGeo, materials.iron)
    pole.userData.ignoreRoofClip = true

    const windAngle = seededUnit(seed, 53) * Math.PI * 2
    const pennantGeo = buildCurvedPennantGeometry(poleHeight, 1.15, 0.48, seed)
    const pennantMaterial = materials.pennant?.clone() ?? new THREE.MeshStandardMaterial({
      color: pennant.color ?? '#9e2a2b',
      roughness: 0.78,
      metalness: 0.04,
      side: THREE.DoubleSide,
    })

    const wind = { seconds: { value: 0 }, strength: { value: 0 } }
    const attachWind = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      shader.uniforms.towerWindSeconds = wind.seconds
      shader.uniforms.towerWindStrength = wind.strength
      shader.vertexShader = `uniform float towerWindSeconds;
uniform float towerWindStrength;
${shader.vertexShader}`.replace('#include <begin_vertex>', `
#include <begin_vertex>
float looseCloth = clamp(position.x / 1.15, 0.0, 1.0);
float flutter = towerWindSeconds * 5.5 - looseCloth * 8.0;
transformed.z += looseCloth * looseCloth * sin(flutter) * towerWindStrength * 0.12;
transformed.y += looseCloth * sin(flutter * 0.71) * towerWindStrength * 0.043;
`)
    }
    pennantMaterial.onBeforeCompile = attachWind
    const pennantMesh = addMesh('tower-pennant', pennantGeo, pennantMaterial, Boolean(spec.windField), true)
    if (spec.windField) {
      const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide })
      const distance = new THREE.MeshDistanceMaterial({ side: THREE.DoubleSide })
      depth.onBeforeCompile = distance.onBeforeCompile = attachWind
      pennantMesh.customDepthMaterial = depth
      pennantMesh.customDistanceMaterial = distance
      pennantMesh.userData.sceneweaveDynamic = true
    }
    // Keep the deforming mesh out of static region batches and preserve its local flag coordinate.
    pennantMesh.renderOrder = 1
    pennantMesh.userData.ignoreRoofClip = true
    pennantMesh.rotation.y = windAngle
    pennantMesh.position.set(flagX, siteY, flagZ)
    flags.push({ ...wind, mesh: pennantMesh, site: new THREE.Vector3(0, poleHeight, 0), restAngle: windAngle })
    pennantMesh.userData.windPennant = true
    pennantMesh.userData.pickTarget = {
      kind: 'buildingAttachment',
      id: pennant.id,
      buildingId,
      roomId,
      edgeIndex: pennant.edgeIndex,
      attachmentKind: 'pennant',
      positionMm: pennant.positionMm,
      grabPositionMm: pennant.positionMm,
      elevationMm: Math.round((siteY + poleHeight - 0.2) * 1000),
    }
    pole.userData.pickTarget = pennantMesh.userData.pickTarget
  }

  // Track all created geometries and materials cleanly.
  tracker.trackObject(group)

  return { group, envelope, decks, updateWind(seconds, direction, sway, spatial) {
    const strength = THREE.MathUtils.clamp(direction.length() * sway / 100, 0, 2)
    for (const wind of flags) {
      wind.seconds.value = seconds
      if (spatial || spec.windField) {
        windPoint.copy(wind.site)
        wind.mesh.localToWorld(windPoint)
      }
      if (spatial && spatial.exposureAt({ x: windPoint.x * 1000, y: windPoint.z * 1000, elevationMm: windPoint.y * 1000 }).wind <= 0) {
        wind.strength.value = 0
        wind.mesh.rotation.y = wind.restAngle
        continue
      }
      if (!spec.windField) {
        wind.strength.value = strength
        continue
      }
      const gust = sampleSceneGust(windPoint.x, windPoint.z, direction, seconds, 700)
      wind.strength.value = strength * THREE.MathUtils.clamp(.68 + gust * 11, .22, 1.6)
      wind.mesh.rotation.y = strength ? -Math.atan2(direction.y, direction.x) + gust * 3 : wind.restAngle
    }
  } }
}
