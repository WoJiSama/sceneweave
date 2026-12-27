import earcut from 'earcut'
import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { RoofStyle } from '@sceneweave/core'
import type { PlanPoint, PlanRing } from './architecture.js'
import { setGeometryBounds } from './geometry-bounds.js'
import type { ResourceTracker } from './resource-tracker.js'

export type PlanPolygon = PlanRing[]

export type RoofStyleExtended = RoofStyle

/**
 * Half-space plane `nx*x + ny*y + nz*z <= d`.
 * Upward-facing roof slopes have `ny > 0` so `y <= (d - nx*x - nz*z) / ny`.
 */
export interface RoofPlane {
  nx: number
  ny: number
  nz: number
  d: number
}

export interface RoofEnvelope3D {
  id: string
  style: RoofStyleExtended
  baseY: number
  peakY: number
  planes: RoofPlane[]
  heightAt(x: number, z: number): number
  footprint: PlanRing
  holes?: PlanRing[]
  /** Each facet matches one rendered planar patch of a non-planar roof. */
  facets?: Array<{ ring: PlanRing; plane: RoofPlane }>
  facetsWithinFootprint?: boolean
  /** Under the eaves, only the enclosed building footprint obstructs neighbours. */
  body?: { polygon: PlanPolygon; bottom: number; top: number }
  ridgeSegments: Array<[[number, number, number], [number, number, number]]>
  cone?: {
    cx: number
    cz: number
    baseRadius: number
    baseY: number
    peakY: number
    flare: number
  }
}

export interface ExtendedRoofSpec {
  style: RoofStyleExtended
  pitchDeg: number
  ridgeAxis: 'auto' | 'x' | 'y'
  saltboxSide?: -1 | 1
  overhangMm?: number
  id?: string
  legacy?: 'detached' | 'frontage'
}

export interface RoofFrameLike {
  frontageAxis: 'x' | 'y'
  mirrored?: boolean
  toLocal(x: number, z: number): PlanPoint
  toWorld(x: number, z: number): PlanPoint
}

export interface ExtendedRoofProfileResult {
  fromUV: (u: number, v: number) => PlanPoint
  toUV: (x: number, z: number) => PlanPoint
  faces: PlanRing[]
  slopes: ((x: number, z: number) => number)[]
  height: (x: number, z: number) => number
  envelope: RoofEnvelope3D
  ridgeSegments: Array<[[number, number, number], [number, number, number]]>
  peakY: number
  ridge: number
  start: number
  end: number
}

export function isRoofDeckStyle(style: RoofStyleExtended): boolean {
  return style === 'flat' || style === 'terrace' || style === 'battlement'
}

export function planeHeight(plane: RoofPlane, x: number, z: number): number {
  return (plane.d - plane.nx * x - plane.nz * z) / plane.ny
}

export interface TileBounds3D {
  minX: number
  maxX: number
  minY: number
  maxY: number
  minZ: number
  maxZ: number
}

interface ClipVertex {
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
  u: number
  v: number
}

type ClipTriangle = [ClipVertex, ClipVertex, ClipVertex]

const CLIP_EPS = 1e-6
const AREA_EPS = 1e-8

function ringArea(ring: PlanRing): number {
  let twice = 0
  for (let i = 2; i < ring.length; i++) {
    const [ax, az] = ring[i - 1]
    const [bx, bz] = ring[i]
    const [x, z] = ring[0]
    twice += (ax - x) * (bz - z) - (az - z) * (bx - x)
  }
  return twice / 2
}

function normalizeRingCCW(ring: PlanRing): PlanRing {
  const clean: PlanRing = []
  for (const pt of ring) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue
    const prev = clean[clean.length - 1]
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1e-6) {
      clean.push([pt[0], pt[1]])
    }
  }
  if (clean.length > 1) {
    const first = clean[0]
    const last = clean[clean.length - 1]
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-6) clean.pop()
  }
  if (clean.length >= 3 && ringArea(clean) < 0) clean.reverse()
  return clean
}

function pointInRing2D(x: number, z: number, ring: PlanRing): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i]
    const [bx, bz] = ring[j]
    if ((az > z) !== (bz > z) && x < ax + ((bx - ax) * (z - az)) / (bz - az)) {
      inside = !inside
    }
  }
  return inside
}

function ringBounds2D(ring: PlanRing): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const [x, z] of ring) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { minX, maxX, minZ, maxZ }
}

function edgeNormals(ring: PlanRing): PlanRing {
  return ring.map(([x, z], i) => {
    const next = ring[(i + 1) % ring.length]
    const dx = next[0] - x
    const dz = next[1] - z
    const len = Math.hypot(dx, dz)
    return len > 1e-9 ? [dz / len, -dx / len] : [0, 0]
  })
}

function miterPoint([x, z]: PlanPoint, before: PlanPoint, after: PlanPoint, distance: number): PlanPoint {
  const nx = before[0] + after[0]
  const nz = before[1] + after[1]
  const len = Math.hypot(nx, nz)
  if (!len) return [x + after[0] * distance, z + after[1] * distance]
  const travel = distance * Math.min(2, 2 / len)
  return [x + (nx / len) * travel, z + (nz / len) * travel]
}

function expandOuterRing(ring: PlanRing, distance: number): PlanRing {
  if (distance <= 1e-6 || ring.length < 3) return ring.map(([x, z]) => [x, z])
  const microns = 1e6
  const ccw = normalizeRingCCW(ring)
  if (ccw.length < 3) return ring
  const fixed: clipping.Polygon = [ccw.map(([x, z]) => [Math.round(x * microns), Math.round(z * microns)])]
  const bands: clipping.MultiPolygon = []
  const normals = edgeNormals(fixed[0] as PlanRing)
  const dMicrons = distance * microns
  for (let i = 0; i < fixed[0].length; i++) {
    const a = fixed[0][i] as PlanPoint
    const b = fixed[0][(i + 1) % fixed[0].length] as PlanPoint
    const before = normals[(i + fixed[0].length - 1) % fixed[0].length]
    const after = normals[i]
    const start: PlanPoint = [Math.round(a[0] + after[0] * dMicrons), Math.round(a[1] + after[1] * dMicrons)]
    bands.push([[
      a,
      start,
      [Math.round(b[0] + after[0] * dMicrons), Math.round(b[1] + after[1] * dMicrons)],
      b,
    ]])
    if (before[0] * after[1] - before[1] * after[0] > 0) {
      const m = miterPoint(a, before, after, dMicrons)
      bands.push([[
        a,
        [Math.round(a[0] + before[0] * dMicrons), Math.round(a[1] + before[1] * dMicrons)],
        [Math.round(m[0]), Math.round(m[1])],
        start,
      ]])
    }
  }
  const result = clipping.union(fixed, ...bands)
  if (!result.length || !result[0][0]?.length) return ccw
  let best = result[0][0] as PlanRing
  let bestArea = Math.abs(ringArea(best))
  for (let i = 1; i < result.length; i++) {
    const candidate = result[i][0] as PlanRing
    const a = Math.abs(ringArea(candidate))
    if (a > bestArea) {
      best = candidate
      bestArea = a
    }
  }
  return normalizeRingCCW(best.map(([x, z]) => [x / microns, z / microns]))
}

export function slopeToPlane(slope: (x: number, z: number) => number): RoofPlane {
  const c = slope(0, 0)
  const ax = slope(1, 0) - c
  const az = slope(0, 1) - c
  const len = Math.hypot(ax, 1, az)
  return {
    nx: -ax / len,
    ny: 1 / len,
    nz: -az / len,
    d: c / len,
  }
}

export function roofFacet(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
  const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize()
  if (Math.abs(normal.y) < CLIP_EPS) return
  if (normal.y < 0) normal.negate()
  return { ring: [[a.x, a.z], [b.x, b.z], [c.x, c.z]] as PlanRing,
    plane: { nx: normal.x, ny: normal.y, nz: normal.z, d: normal.dot(a) } }
}

export function roofFacetsFromGeometry(geometry: THREE.BufferGeometry): NonNullable<RoofEnvelope3D['facets']> {
  const result: NonNullable<RoofEnvelope3D['facets']> = []
  const { triangles } = readTriangles(geometry)
  const vertices = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const
  for (const triangle of triangles) {
    triangle.forEach(({ x, y, z }, index) => vertices[index].set(x, y, z))
    const facet = roofFacet(...vertices)
    if (facet) result.push(facet)
  }
  return result
}

export function heightOnRoofFacets(facets: NonNullable<RoofEnvelope3D['facets']>, x: number, z: number, fallback: number) {
  const facet = facets.find(({ ring }) => pointInRing2D(x, z, ring) || pointNearRoofRing(x, z, ring, CLIP_EPS))
  return facet ? planeHeight(facet.plane, x, z) : fallback
}

function makeHeightEvaluator(baseY: number, planes: RoofPlane[]): (x: number, z: number) => number {
  if (!planes.length) return () => baseY
  return (x, z) => {
    let h = Infinity
    for (const p of planes) {
      if (Math.abs(p.ny) < 1e-6) continue
      const y = (p.d - p.nx * x - p.nz * z) / p.ny
      if (y < h) h = y
    }
    return Number.isFinite(h) ? h : baseY
  }
}

/**
 * Helper to build a crenellated stone parapet (wall + coping + merlons) around a flat/battlement roof ring.
 */
export function addBattlementParapet(
  group: THREE.Group,
  ring: PlanRing,
  deckY: number,
  stoneMaterial: THREE.Material,
  copingMaterial?: THREE.Material,
): void {
  const walls: THREE.BufferGeometry[] = []
  const copings: THREE.BufferGeometry[] = []
  const merlons: THREE.BufferGeometry[] = []
  const lengths = ring.map(([x, z], i) => {
    const next = ring[(i + 1) % ring.length]
    return Math.hypot(next[0] - x, next[1] - z)
  })
  const totalLen = lengths.reduce((sum, l) => sum + l, 0)
  const spacing = Math.max(0.69, totalLen / 256)
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const length = lengths[i]
    if (length < 0.02) continue
    const angle = -Math.atan2(b[1] - a[1], b[0] - a[0])
    const box = (w: number, h: number, d: number, along: number, lift: number) =>
      new THREE.BoxGeometry(w, h, d).rotateY(angle).translate(
        THREE.MathUtils.lerp(a[0], b[0], along),
        deckY + lift,
        THREE.MathUtils.lerp(a[1], b[1], along),
      )
    walls.push(box(length, 0.25, 0.22, 0.5, 0.125))
    copings.push(box(length, 0.062, 0.28, 0.5, 0.24))
    const count = Math.max(1, Math.round(length / spacing))
    for (let j = 0; j < count; j++) {
      merlons.push(box((length / count) * 0.53, 0.25, 0.22, (j + 0.5) / count, 0.36))
    }
  }
  const addMerged = (name: string, parts: THREE.BufferGeometry[], mat: THREE.Material) => {
    if (!parts.length) return
    const merged = mergeGeometries(parts)
    for (const part of parts) part.dispose()
    if (!merged) return
    const mesh = new THREE.Mesh(merged, mat)
    mesh.name = name
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
  }
  addMerged('parapet-wall', walls, stoneMaterial)
  addMerged('parapet-coping', copings, copingMaterial ?? stoneMaterial)
  addMerged('parapet-merlon', merlons, stoneMaterial)
}

export function buildExtendedRoofProfile(
  polygon: PlanPolygon,
  spec: ExtendedRoofSpec,
  baseY: number,
  frame?: RoofFrameLike,
): ExtendedRoofProfileResult {
  const id = spec.id ?? `roof:${spec.style}`
  const rawOuter = polygon[0] ? normalizeRingCCW(polygon[0]) : []
  const identity = (x: number, z: number): PlanPoint => [x, z]

  if (spec.style === 'none' || rawOuter.length < 3) {
    const height = () => baseY
    const envelope: RoofEnvelope3D = {
      id,
      style: spec.style,
      baseY,
      peakY: baseY,
      planes: [],
      heightAt: height,
      footprint: rawOuter,
      ridgeSegments: [],
    }
    return {
      fromUV: identity,
      toUV: identity,
      faces: [],
      slopes: [],
      height,
      envelope,
      ridgeSegments: [],
      peakY: baseY,
      ridge: 0,
      start: 0,
      end: 0,
    }
  }

  const overhangM = Math.max(0, (spec.overhangMm ?? 0) / 1000)
  const footprint = overhangM > 0 ? expandOuterRing(rawOuter, overhangM) : rawOuter

  const localOuter = frame ? footprint.map(([x, z]) => frame.toLocal(x, z)) : footprint
  const xs = localOuter.map(p => p[0])
  const zs = localOuter.map(p => p[1])
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const z0 = Math.min(...zs)
  const z1 = Math.max(...zs)
  const alongX = spec.ridgeAxis === 'auto'
    ? x1 - x0 >= z1 - z0
    : spec.ridgeAxis === (frame?.frontageAxis ?? 'x')

  const [u0, u1, v0, v1] = alongX ? [x0, x1, z0, z1] : [z0, z1, x0, x1]
  const fromUV = (u: number, v: number): PlanPoint => {
    const [lx, lz] = alongX ? [u, v] : [v, u]
    return frame ? frame.toWorld(lx, lz) : [lx, lz]
  }
  const toUV = (x: number, z: number): PlanPoint => {
    const [lx, lz] = frame ? frame.toLocal(x, z) : [x, z]
    return alongX ? [lx, lz] : [lz, lx]
  }

  const half = Math.max(0.05, (v1 - v0) / 2)
  const midV = (v0 + v1) / 2
  const endRun = Math.max(0.05, (u1 - u0) / 2)
  const pitchRad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.pitchDeg, 5, 75))

  if (isRoofDeckStyle(spec.style)) {
    const deckY = baseY + (spec.legacy === 'frontage' ? 0.21 : 0.24)
    const peakY = spec.style === 'battlement' ? deckY + 0.485 : deckY
    const planes: RoofPlane[] = [{ nx: 0, ny: 1, nz: 0, d: deckY }]
    const slope = () => deckY
    const height = makeHeightEvaluator(baseY, planes)
    const envelope: RoofEnvelope3D = {
      id,
      style: spec.style,
      baseY,
      peakY,
      planes,
      heightAt: height,
      footprint,
      ridgeSegments: [],
    }
    return {
      fromUV,
      toUV,
      faces: [footprint],
      slopes: [slope],
      height,
      envelope,
      ridgeSegments: [],
      peakY,
      ridge: midV,
      start: u0,
      end: u1,
    }
  }

  if (spec.style === 'spire') {
    let [cx, cz] = fromUV((u0 + u1) / 2, midV)
    const holes = polygon.slice(1)
    if (!containsProjectedPoint([footprint, ...holes], cx, cz)) {
      const vertices = [...footprint]
      const holeOffsets = holes.map(hole => {
        const start = vertices.length
        vertices.push(...hole)
        return start
      })
      const triangles = earcut(vertices.flat(), holeOffsets, 2)
      let area = 0
      for (let i = 0; i < triangles.length; i += 3) {
        const ring = triangles.slice(i, i + 3).map(index => vertices[index]) as PlanRing
        const size = Math.abs(ringArea(ring))
        if (size <= area) continue
        area = size
        cx = ring.reduce((sum, [x]) => sum + x / 3, 0)
        cz = ring.reduce((sum, [, z]) => sum + z / 3, 0)
      }
    }
    const baseRadius = Math.max(
      0.2,
      ...footprint.map(([x, z]) => Math.hypot(x - cx, z - cz)),
    )
    const spirePitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(Math.max(spec.pitchDeg, 60), 50, 80))
    const rise = THREE.MathUtils.clamp(baseRadius * Math.tan(spirePitch), 1.2, 12.0)
    const peakY = baseY + rise
    const flare = 0.28
    const cone = { cx, cz, baseRadius, baseY, peakY, flare }
    const facets: NonNullable<RoofEnvelope3D['facets']> = []
    const facetCount = 16
    const radii = [0, 0.32, 0.56, 0.80, 1]
    const point = (a: number, t: number) => {
      // Circumscribe the footprint. The end facets also cover tips between spokes.
      const expanded = baseRadius * t / Math.cos(Math.PI / facetCount)
      return new THREE.Vector3(cx + Math.cos(a) * expanded, baseY + rise * (1 - t) * (1 - flare * t),
        cz + Math.sin(a) * expanded)
    }
    for (let i = 0; i < facetCount; i++) {
      const a0 = (i / facetCount) * Math.PI * 2
      const a1 = ((i + 1) / facetCount) * Math.PI * 2
      for (let j = 1; j < radii.length; j++) {
        const a = point(a0, radii[j - 1]), b = point(a0, radii[j]), c = point(a1, radii[j])
        const facet = roofFacet(a, b, c)!
        if (j > 1) {
          const d = point(a1, radii[j - 1])
          facet.ring.push([d.x, d.z])
        }
        facets.push(facet)
      }
    }
    const height = (x: number, z: number) => heightOnRoofFacets(facets, x, z, baseY)
    const envelope: RoofEnvelope3D = {
      id,
      style: 'spire',
      baseY,
      peakY,
      planes: [],
      facets,
      heightAt: height,
      footprint,
      ridgeSegments: [],
      cone,
    }
    return {
      fromUV,
      toUV,
      faces: facets.map(({ ring }) => ring),
      slopes: facets.map(({ plane }) => (x, z) => planeHeight(plane, x, z)),
      height,
      envelope,
      ridgeSegments: [],
      peakY,
      ridge: midV,
      start: (u0 + u1) / 2,
      end: (u0 + u1) / 2,
    }
  }

  if (spec.style === 'gambrel') {
    const breakDist = 0.58 * half
    const upperRun = Math.max(0.02, half - breakDist)
    const vLower0 = v0 + breakDist
    const vLower1 = v1 - breakDist
    const lowerPitch = THREE.MathUtils.clamp(spec.pitchDeg + 22, 22, 78)
    const upperPitch = THREE.MathUtils.clamp(spec.pitchDeg - 14, 5, lowerPitch - 6)
    const lowerRise = breakDist * Math.tan(THREE.MathUtils.degToRad(lowerPitch))
    const upperRise = upperRun * Math.tan(THREE.MathUtils.degToRad(upperPitch))
    const peakY = baseY + lowerRise + upperRise
    const uvSlopes = [
      (_u: number, v: number) => baseY + (lowerRise * (v - v0)) / breakDist,
      (_u: number, v: number) => baseY + lowerRise + (upperRise * (v - vLower0)) / upperRun,
      (_u: number, v: number) => baseY + lowerRise + (upperRise * (vLower1 - v)) / upperRun,
      (_u: number, v: number) => baseY + (lowerRise * (v1 - v)) / breakDist,
    ]
    const slopes = uvSlopes.map(fn => (x: number, z: number) => {
      const [u, v] = toUV(x, z)
      return fn(u, v)
    })
    const planes = slopes.map(slopeToPlane)
    const height = makeHeightEvaluator(baseY, planes)
    const faces: PlanRing[] = [
      [fromUV(u0, v0), fromUV(u1, v0), fromUV(u1, vLower0), fromUV(u0, vLower0)],
      [fromUV(u0, vLower0), fromUV(u1, vLower0), fromUV(u1, midV), fromUV(u0, midV)],
      [fromUV(u0, midV), fromUV(u1, midV), fromUV(u1, vLower1), fromUV(u0, vLower1)],
      [fromUV(u0, vLower1), fromUV(u1, vLower1), fromUV(u1, v1), fromUV(u0, v1)],
    ]
    const [r0x, r0z] = fromUV(u0, midV)
    const [r1x, r1z] = fromUV(u1, midV)
    const ridgeSegments: RoofEnvelope3D['ridgeSegments'] = [[[r0x, peakY, r0z], [r1x, peakY, r1z]]]
    const envelope: RoofEnvelope3D = {
      id,
      style: 'gambrel',
      baseY,
      peakY,
      planes,
      heightAt: height,
      footprint,
      ridgeSegments,
    }
    return {
      fromUV,
      toUV,
      faces,
      slopes,
      height,
      envelope,
      ridgeSegments,
      peakY,
      ridge: midV,
      start: u0,
      end: u1,
    }
  }

  if (spec.style === 'saltbox') {
    const side = (spec.saltboxSide ?? 1) * (frame?.mirrored && !alongX ? -1 : 1)
    const ridgeV = midV + side * 0.24 * half
    const run0 = Math.max(0.05, ridgeV - v0)
    const run1 = Math.max(0.05, v1 - ridgeV)
    const rise = THREE.MathUtils.clamp(half * Math.tan(pitchRad), 0.18, 6.0)
    const peakY = baseY + rise
    const uvSlopes = [
      (_u: number, v: number) => baseY + (rise * (v - v0)) / run0,
      (_u: number, v: number) => baseY + (rise * (v1 - v)) / run1,
    ]
    const slopes = uvSlopes.map(fn => (x: number, z: number) => {
      const [u, v] = toUV(x, z)
      return fn(u, v)
    })
    const planes = slopes.map(slopeToPlane)
    const height = makeHeightEvaluator(baseY, planes)
    const faces: PlanRing[] = [
      [fromUV(u0, v0), fromUV(u1, v0), fromUV(u1, ridgeV), fromUV(u0, ridgeV)],
      [fromUV(u0, ridgeV), fromUV(u1, ridgeV), fromUV(u1, v1), fromUV(u0, v1)],
    ]
    const [r0x, r0z] = fromUV(u0, ridgeV)
    const [r1x, r1z] = fromUV(u1, ridgeV)
    const ridgeSegments: RoofEnvelope3D['ridgeSegments'] = [[[r0x, peakY, r0z], [r1x, peakY, r1z]]]
    const envelope: RoofEnvelope3D = {
      id,
      style: 'saltbox',
      baseY,
      peakY,
      planes,
      heightAt: height,
      footprint,
      ridgeSegments,
    }
    return {
      fromUV,
      toUV,
      faces,
      slopes,
      height,
      envelope,
      ridgeSegments,
      peakY,
      ridge: ridgeV,
      start: u0,
      end: u1,
    }
  }

  // 'gable' or 'hip'
  const hip = spec.style === 'hip'
  const inset = hip ? (spec.legacy === 'frontage' ? endRun : Math.min(half, endRun)) : 0
  const riseRun = hip && spec.legacy !== 'detached' ? Math.min(half, endRun) : half
  const rise = THREE.MathUtils.clamp(riseRun * Math.tan(pitchRad),
    spec.legacy === 'detached' ? 1.4 : 0.18, spec.legacy === 'detached' ? 3.4 : spec.legacy === 'frontage' ? 5.8 : 6)
  const peakY = baseY + rise
  const start = u0 + inset
  const end = u1 - inset
  const uvSlopes: Array<(u: number, v: number) => number> = [
    (_u, v) => baseY + (rise * (v - v0)) / half,
    (_u, v) => baseY + (rise * (v1 - v)) / half,
  ]
  if (hip && inset > 1e-4) {
    uvSlopes.push(
      (u) => baseY + (rise * (u - u0)) / inset,
      (u) => baseY + (rise * (u1 - u)) / inset,
    )
  }
  const slopes = uvSlopes.map(fn => (x: number, z: number) => {
    const [u, v] = toUV(x, z)
    return fn(u, v)
  })
  const planes = slopes.map(slopeToPlane)
  const height = makeHeightEvaluator(baseY, planes)
  const faces: PlanRing[] = [
    [fromUV(u0, v0), fromUV(u1, v0), fromUV(end, midV), fromUV(start, midV)],
    [fromUV(u0, v1), fromUV(start, midV), fromUV(end, midV), fromUV(u1, v1)],
  ]
  if (hip) {
    faces.push(
      [fromUV(u0, v0), fromUV(start, midV), fromUV(u0, v1)],
      [fromUV(u1, v0), fromUV(u1, v1), fromUV(end, midV)],
    )
  }
  const ridgeSegments: RoofEnvelope3D['ridgeSegments'] = []
  if (end - start > 1e-3) {
    const [ax, az] = fromUV(start, midV)
    const [bx, bz] = fromUV(end, midV)
    ridgeSegments.push([[ax, peakY, az], [bx, peakY, bz]])
  }
  const envelope: RoofEnvelope3D = {
    id,
    style: spec.style,
    baseY,
    peakY,
    planes,
    heightAt: height,
    footprint,
    ridgeSegments,
  }
  return {
    fromUV,
    toUV,
    faces,
    slopes,
    height,
    envelope,
    ridgeSegments,
    peakY,
    ridge: midV,
    start,
    end,
  }
}

function lerpVertex(a: ClipVertex, b: ClipVertex, t: number): ClipVertex {
  const nx = a.nx + (b.nx - a.nx) * t
  const ny = a.ny + (b.ny - a.ny) * t
  const nz = a.nz + (b.nz - a.nz) * t
  const nLen = Math.hypot(nx, ny, nz)
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    nx: nLen > 1e-9 ? nx / nLen : a.nx,
    ny: nLen > 1e-9 ? ny / nLen : a.ny,
    nz: nLen > 1e-9 ? nz / nLen : a.nz,
    u: a.u + (b.u - a.u) * t,
    v: a.v + (b.v - a.v) * t,
  }
}

function triangleArea2(a: ClipVertex, b: ClipVertex, c: ClipVertex): number {
  const ux = b.x - a.x
  const uy = b.y - a.y
  const uz = b.z - a.z
  const vx = c.x - a.x
  const vy = c.y - a.y
  const vz = c.z - a.z
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
}

function clipTriangleByPlane(
  tri: [ClipVertex, ClipVertex, ClipVertex],
  plane: RoofPlane,
  keepSide: 'below' | 'above',
  keepCoplanar = true,
): [ClipVertex, ClipVertex, ClipVertex][] {
  const sign = keepSide === 'below' ? -1 : 1
  const dist = (v: ClipVertex) => {
    const signed = sign * (plane.nx * v.x + plane.ny * v.y + plane.nz * v.z - plane.d)
    return Math.abs(signed) < CLIP_EPS ? 0 : signed
  }
  const d0 = dist(tri[0])
  const d1 = dist(tri[1])
  const d2 = dist(tri[2])
  if (!keepCoplanar && d0 === 0 && d1 === 0 && d2 === 0) return []
  // Both readTriangles and the split below reject degenerates before they
  // enter the next plane. A fully retained triangle has not changed.
  if (d0 >= 0 && d1 >= 0 && d2 >= 0) return [tri]
  if (d0 <= 0 && d1 <= 0 && d2 <= 0) {
    return []
  }
  const poly: ClipVertex[] = []
  const ds = [d0, d1, d2]
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3
    const a = tri[i]
    const b = tri[j]
    const da = ds[i]
    const db = ds[j]
    const inA = da >= 0
    const inB = db >= 0
    if (inA && inB) {
      poly.push(b)
    } else if (inA && !inB) {
      const denom = da - db
      const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, da / denom)) : 0
      poly.push(lerpVertex(a, b, t))
    } else if (!inA && inB) {
      const denom = da - db
      const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, da / denom)) : 0
      poly.push(lerpVertex(a, b, t))
      poly.push(b)
    }
  }
  const out: [ClipVertex, ClipVertex, ClipVertex][] = []
  for (let i = 1; i + 1 < poly.length; i++) {
    if (triangleArea2(poly[0], poly[i], poly[i + 1]) > AREA_EPS) {
      out.push([poly[0], poly[i], poly[i + 1]])
    }
  }
  return out
}

function readTriangles(geometry: THREE.BufferGeometry): {
  triangles: [ClipVertex, ClipVertex, ClipVertex][]
  hasNormal: boolean
  hasUv: boolean
} {
  const pos = geometry.getAttribute('position')
  const norm = geometry.getAttribute('normal')
  const uv = geometry.getAttribute('uv')
  const hasNormal = Boolean(norm)
  const hasUv = Boolean(uv)
  const triangles: [ClipVertex, ClipVertex, ClipVertex][] = []
  if (!pos || pos.count < 3) return { triangles, hasNormal, hasUv }
  const readVertex = (idx: number): ClipVertex => ({
    x: pos.getX(idx),
    y: pos.getY(idx),
    z: pos.getZ(idx),
    nx: norm ? norm.getX(idx) : 0,
    ny: norm ? norm.getY(idx) : 1,
    nz: norm ? norm.getZ(idx) : 0,
    u: uv ? uv.getX(idx) : 0,
    v: uv ? uv.getY(idx) : 0,
  })
  const index = geometry.getIndex()
  const count = index ? index.count : pos.count
  // All clips read their inputs immutably, including shared shell corners.
  const vertices = index ? new Array<ClipVertex>(pos.count) : undefined
  const vertex = (i: number) => vertices ? vertices[i] ??= readVertex(i) : readVertex(i)
  for (let i = 0; i + 2 < count; i += 3) {
    const i0 = index ? index.getX(i) : i
    const i1 = index ? index.getX(i + 1) : i + 1
    const i2 = index ? index.getX(i + 2) : i + 2
    const a = vertex(i0)
    const b = vertex(i1)
    const c = vertex(i2)
    if (triangleArea2(a, b, c) > AREA_EPS) triangles.push([a, b, c])
  }
  return { triangles, hasNormal, hasUv }
}

function buildGeometryFromTriangles(
  triangles: [ClipVertex, ClipVertex, ClipVertex][],
  hasNormal: boolean,
  hasUv: boolean,
): THREE.BufferGeometry {
  const count = triangles.length * 3
  const positions = new Float32Array(count * 3)
  const normals = hasNormal ? new Float32Array(count * 3) : undefined
  const uvs = hasUv ? new Float32Array(count * 2) : undefined
  let vi = 0
  for (const tri of triangles) {
    for (const v of tri) {
      positions[vi * 3] = v.x
      positions[vi * 3 + 1] = v.y
      positions[vi * 3 + 2] = v.z
      if (normals) {
        normals[vi * 3] = v.nx
        normals[vi * 3 + 1] = v.ny
        normals[vi * 3 + 2] = v.nz
      }
      if (uvs) {
        uvs[vi * 2] = v.u
        uvs[vi * 2 + 1] = v.v
      }
      vi++
    }
  }
  return clippedGeometry(positions, normals, uvs)
}

function clippedGeometry(positions: Float32Array, normals?: Float32Array, uvs?: Float32Array) {
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  if (normals) out.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  if (uvs) out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  if (!normals && positions.length) out.computeVertexNormals()
  if (positions.length) setGeometryBounds(out, positions)
  else {
    out.computeBoundingBox()
    out.computeBoundingSphere()
  }
  return out
}

/**
 * Exact Sutherland-Hodgman triangle-by-triangle clipping against `nx*x + ny*y + nz*z = d`.
 * Preserves position, normal, and uv attributes with linear interpolation on split edges.
 */
export function clipGeometryByHalfSpace(
  geometry: THREE.BufferGeometry,
  plane: RoofPlane,
  keepSide: 'below' | 'above' = 'above',
): THREE.BufferGeometry {
  const { triangles, hasNormal, hasUv } = readTriangles(geometry)
  const out: [ClipVertex, ClipVertex, ClipVertex][] = []
  for (const tri of triangles) {
    const clipped = clipTriangleByPlane(tri, plane, keepSide)
    for (const c of clipped) out.push(c)
  }
  return buildGeometryFromTriangles(out, hasNormal, hasUv)
}

function isConvexCCW(ring: PlanRing): boolean {
  if (ring.length < 3) return false
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const c = ring[(i + 2) % ring.length]
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    if (cross < -1e-6) return false
  }
  return true
}

function ringVerticalPlanes(ring: PlanRing): RoofPlane[] {
  const planes: RoofPlane[] = []
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const len = Math.hypot(dx, dz)
    if (len < 1e-6) continue
    // In XZ, the interior of a counterclockwise ring lies to the left of each edge.
    const nx = dz / len
    const nz = -dx / len
    planes.push({ nx, ny: 0, nz, d: nx * a[0] + nz * a[1] })
  }
  return planes
}

type RoofVolume = { planes: RoofPlane[]; bounds: ReturnType<typeof ringBounds2D> }

function footprintPrisms(polygon: PlanPolygon): RoofVolume[] {
  const [ring, ...holes] = polygon.map(normalizeRingCCW)
  if (!ring) return []
  if (ring.length < 3) return []
  const volume = (ring: PlanRing): RoofVolume => ({
    bounds: ringBounds2D(ring), planes: ringVerticalPlanes(ring),
  })
  if (!holes.length && isConvexCCW(ring)) {
    return [volume(ring)]
  }
  const vertices = [...ring]
  const holeOffsets: number[] = []
  for (const hole of holes) {
    if (hole.length < 3) continue
    holeOffsets.push(vertices.length)
    vertices.push(...hole)
  }
  const indices = earcut(vertices.flat(), holeOffsets, 2)
  const volumes: RoofVolume[] = []
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const tri: PlanRing = [vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]]]
    if (ringArea(tri) < 0) tri.reverse()
    if (Math.abs(ringArea(tri)) < 1e-6) continue
    volumes.push(volume(tri))
  }
  return volumes
}

function footprintVolumePlanes(polygon: PlanPolygon, base: number, topPlanes: RoofPlane[]): RoofVolume[] {
  if (!topPlanes.length) return []
  const basePlane: RoofPlane = { nx: 0, ny: -1, nz: 0, d: -base }
  return footprintPrisms(polygon).map(({ bounds, planes }) => ({ bounds, planes: [...planes, basePlane, ...topPlanes] }))
}

type ProjectedBounds = ReturnType<typeof ringBounds2D>

function segmentHitsBounds(a: PlanPoint, b: PlanPoint, box: ProjectedBounds): boolean {
  if (Math.max(a[0], b[0]) < box.minX || Math.min(a[0], b[0]) > box.maxX
    || Math.max(a[1], b[1]) < box.minZ || Math.min(a[1], b[1]) > box.maxZ) return false
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const midX = (box.minX + box.maxX) / 2 - a[0], midZ = (box.minZ + box.maxZ) / 2 - a[1]
  return Math.abs(dx * midZ - dz * midX)
    <= (Math.abs(dx) * (box.maxZ - box.minZ) + Math.abs(dz) * (box.maxX - box.minX)) / 2 + CLIP_EPS
}

/** Keep fast whole-tile coverage and precise vertical prism clipping on the same footprint. */
export function prepareRoofFootprintClip(polygon: PlanPolygon) {
  const edges = polygon.flatMap(ring => ring.map((a, i) => [a, ring[(i + 1) % ring.length]] as const))
  let prisms: RoofVolume[] | undefined
  return {
    classify(box: ProjectedBounds): 'inside' | 'outside' | 'clip' {
      if (edges.some(([a, b]) => segmentHitsBounds(a, b, box))) return 'clip'
      return containsProjectedPoint(polygon, (box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2) ? 'inside' : 'outside'
    },
    clip(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
      const { triangles, hasNormal, hasUv } = readTriangles(geometry)
      const kept: [ClipVertex, ClipVertex, ClipVertex][] = []
      const boxes = triangles.map(triangleBounds)
      for (const prism of prisms ??= footprintPrisms(polygon)) {
        // Most tiles straddle one edge. Only that edge needs per-triangle
        // clipping. Keep the original prism, triangle and split order.
        const box = geometry.boundingBox
        const planes = box ? prism.planes.filter(({ nx, nz, d }) =>
          nx * (nx < 0 ? box.min.x : box.max.x) + nz * (nz < 0 ? box.min.z : box.max.z) - d >= 0) : prism.planes
        for (let i = 0; i < triangles.length; i++) {
          if (!projectedBoundsOverlap(boxes[i], prism.bounds)) continue
          if (!planes.length) {
            kept.push(triangles[i])
            continue
          }
          let pieces = clipTriangleByPlane(triangles[i], planes[0], 'below')
          for (let j = 1; j < planes.length && pieces.length; j++) {
            const next: typeof pieces = []
            for (const piece of pieces) for (const part of clipTriangleByPlane(piece, planes[j], 'below')) next.push(part)
            pieces = next
          }
          for (const part of pieces) kept.push(part)
        }
      }
      return buildGeometryFromTriangles(kept, hasNormal, hasUv)
    },
  }
}

const envelopeVolumes = new WeakMap<RoofEnvelope3D, { roof: RoofVolume[]; body: RoofVolume[] }>()

function envelopeConvexVolumes(envelope: RoofEnvelope3D) {
  const previous = envelopeVolumes.get(envelope)
  if (previous) return previous
  const roof = envelope.facets
    ? envelope.facets.flatMap(({ ring, plane }) => {
      if (envelope.facetsWithinFootprint) return footprintVolumePlanes([ring], envelope.baseY, [plane])
      const microns = 1e6
      const fixed = (ring: PlanRing): PlanRing => ring.map(([x, z]) => [Math.round(x * microns), Math.round(z * microns)])
      const outline = [envelope.footprint, ...envelope.holes ?? []].map(fixed)
      return clipping.intersection(outline, [fixed(ring)]).flatMap(polygon =>
        footprintVolumePlanes(polygon.map(ring => ring.map(([x, z]) => [x / microns, z / microns])), envelope.baseY, [plane]))
    })
    : footprintVolumePlanes([envelope.footprint, ...envelope.holes ?? []], envelope.baseY, envelope.planes)
  const body = envelope.body
    ? footprintVolumePlanes(envelope.body.polygon, envelope.body.bottom, [{ nx: 0, ny: 1, nz: 0, d: envelope.body.top }])
    : []
  const volumes = { roof, body }
  envelopeVolumes.set(envelope, volumes)
  return volumes
}

function triangleBounds([a, b, c]: [ClipVertex, ClipVertex, ClipVertex]): TileBounds3D {
  return {
    minX: Math.min(a.x, b.x, c.x), maxX: Math.max(a.x, b.x, c.x),
    minY: Math.min(a.y, b.y, c.y), maxY: Math.max(a.y, b.y, c.y),
    minZ: Math.min(a.z, b.z, c.z), maxZ: Math.max(a.z, b.z, c.z),
  }
}

function envelopeBounds3D(envelope: RoofEnvelope3D): TileBounds3D {
  const b = ringBounds2D(envelope.footprint)
  return {
    minX: b.minX,
    maxX: b.maxX,
    minY: Math.min(envelope.baseY, envelope.body?.bottom ?? envelope.baseY),
    maxY: envelope.peakY,
    minZ: b.minZ,
    maxZ: b.maxZ,
  }
}

export function roofSegmentCuts(envelope: RoofEnvelope3D, a: PlanPoint, b: PlanPoint, includeFootprint = false): number[] {
  const cuts = new Set([0, 1])
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]]
  const add = (t: number) => {
    if (t > CLIP_EPS && t < 1 - CLIP_EPS) cuts.add(Math.round(t * 1e7) / 1e7)
  }
  const projectRing = (ring: PlanRing) => {
    for (let i = 0; i < ring.length; i++) {
      const [x, z] = ring[i], [nextX, nextZ] = ring[(i + 1) % ring.length]
      const ex = nextX - x, ez = nextZ - z
      const determinant = dx * ez - dz * ex
      if (Math.abs(determinant) < 1e-10) continue
      const ax = x - a[0], az = z - a[1]
      const u = (ax * dz - az * dx) / determinant
      if (u >= -CLIP_EPS && u <= 1 + CLIP_EPS) add((ax * ez - az * ex) / determinant)
    }
  }
  for (const facet of envelope.facets ?? []) projectRing(facet.ring)
  if (includeFootprint) {
    projectRing(envelope.footprint)
    for (const hole of envelope.holes ?? []) projectRing(hole)
  }
  for (const [index, p] of envelope.planes.entries()) {
    for (let j = index + 1; j < envelope.planes.length; j++) {
      const q = envelope.planes[j]
      const start = planeHeight(p, ...a) - planeHeight(q, ...a)
      const end = planeHeight(p, ...b) - planeHeight(q, ...b)
      if (Math.abs(start - end) > 1e-10) add(start / (start - end))
    }
  }
  return [...cuts].sort((a, b) => a - b)
}

function boundsOverlap(a: TileBounds3D, b: TileBounds3D, eps = 1e-4): boolean {
  return !(
    a.maxX < b.minX - eps ||
    a.minX > b.maxX + eps ||
    a.maxY < b.minY - eps ||
    a.minY > b.maxY + eps ||
    a.maxZ < b.minZ - eps ||
    a.minZ > b.maxZ + eps
  )
}

function projectedBoundsOverlap(a: ReturnType<typeof ringBounds2D>, b: ReturnType<typeof ringBounds2D>): boolean {
  return a.maxX >= b.minX - CLIP_EPS && a.minX <= b.maxX + CLIP_EPS
    && a.maxZ >= b.minZ - CLIP_EPS && a.minZ <= b.maxZ + CLIP_EPS
}

type ClipGroup = { bounds: TileBounds3D; volumes: RoofVolume[]; keepCoplanar: boolean }

function subtractConvexVolume(
  tri: [ClipVertex, ClipVertex, ClipVertex],
  planes: readonly RoofPlane[],
  keepCoplanarRoof: boolean,
): [ClipVertex, ClipVertex, ClipVertex][] {
  const [a, b, c] = tri
  for (const { nx, ny, nz, d } of planes) {
    const da = nx * a.x + ny * a.y + nz * a.z - d
    if (da < -CLIP_EPS) continue
    const db = nx * b.x + ny * b.y + nz * b.z - d
    if (db < -CLIP_EPS) continue
    const dc = nx * c.x + ny * c.y + nz * c.z - d
    if (dc >= -CLIP_EPS && (Math.max(da, db, dc) > CLIP_EPS || ny > CLIP_EPS && keepCoplanarRoof)) return [tri]
  }
  const outside: [ClipVertex, ClipVertex, ClipVertex][] = []
  let inside: [ClipVertex, ClipVertex, ClipVertex][] = [tri]
  for (const plane of planes) {
    if (!inside.length) break
    const nextInside: [ClipVertex, ClipVertex, ClipVertex][] = []
    for (const part of inside) {
      const keepThisBoundary = plane.ny > CLIP_EPS && keepCoplanarRoof
      for (const outPart of clipTriangleByPlane(part, plane, 'above', keepThisBoundary)) outside.push(outPart)
      for (const inPart of clipTriangleByPlane(part, plane, 'below', !keepThisBoundary)) nextInside.push(inPart)
    }
    inside = nextInside
  }
  // Anything remaining in `inside` lies strictly inside every bounding plane of the neighbour volume -> discarded.
  return outside
}

/**
 * Clips roof geometry against intersecting higher neighbour roof envelopes so interior
 * bleed-through is eliminated on L-wing, T-wing, and intersecting buildings.
 * Returns the original `geometry` reference untouched when no neighbour overlaps its AABB.
 */
export function clipRoofGeometryAgainstNeighbours(
  geometry: THREE.BufferGeometry,
  ownEnvelope: RoofEnvelope3D,
  neighbourEnvelopes: readonly RoofEnvelope3D[],
): THREE.BufferGeometry {
  if (!neighbourEnvelopes.length) return geometry
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  const bb = geometry.boundingBox
  if (!bb) return geometry
  const geomBounds: TileBounds3D = {
    minX: bb.min.x,
    maxX: bb.max.x,
    minY: bb.min.y,
    maxY: bb.max.y,
    minZ: bb.min.z,
    maxZ: bb.max.z,
  }

  const active: ClipGroup[] = []
  for (const neighbour of neighbourEnvelopes) {
    if (neighbour === ownEnvelope || neighbour.id === ownEnvelope.id) continue
    if (!neighbour.planes.length && !neighbour.facets?.length && !neighbour.body) continue
    if (neighbour.footprint.length < 3) continue
    const bounds = envelopeBounds3D(neighbour)
    if (!boundsOverlap(geomBounds, bounds)) continue
    const { roof, body } = envelopeConvexVolumes(neighbour)
    // Many fittings touch the roof's overall box but lie entirely above
    // its sloping planes. Reject those before expanding indexed triangles.
    const intersects = (v: RoofVolume) => projectedBoundsOverlap(geomBounds, v.bounds)
      && classifyBoxAgainstVolume(geomBounds, v.planes) !== 'outside'
    const roofs = roof.filter(intersects), bodies = body.filter(intersects)
    if (roofs.length) active.push({ bounds, volumes: roofs, keepCoplanar: ownEnvelope.id < neighbour.id })
    if (bodies.length) active.push({ bounds, volumes: bodies, keepCoplanar: false })
  }

  if (!active.length) return geometry

  const { position, normal, uv } = geometry.attributes
  const index = geometry.index
  const packed = (attribute: typeof position, size: number) => attribute instanceof THREE.BufferAttribute &&
    attribute.itemSize === size && !attribute.normalized && attribute.array instanceof Float32Array
  if (index && !index.normalized && index.itemSize === 1 && index.count >= 256 &&
    (index.array instanceof Uint16Array || index.array instanceof Uint32Array) &&
    packed(position, 3) && packed(normal, 3) && packed(uv, 2)) {
    return clipIndexed(geometry, active, index.array, position.array as Float32Array, normal.array as Float32Array, uv.array as Float32Array)
  }
  const { triangles, hasNormal, hasUv } = readTriangles(geometry)
  const current = subtractNeighbours(triangles, active)
  if (current.length === triangles.length && current.every((triangle, index) => triangle === triangles[index])) return geometry
  const clipped = buildGeometryFromTriangles(current, hasNormal, hasUv)
  if (geometry.index) indexInDrawOrder(clipped)
  return clipped
}

function indexInDrawOrder(geometry: THREE.BufferGeometry) {
  const indices = new Uint32Array(geometry.attributes.position.count)
  for (let i = 0; i < indices.length; i++) indices[i] = i
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
}

function subtractNeighbours(triangles: ClipTriangle[], active: ClipGroup[]) {
  let current = triangles
  for (const { bounds, volumes, keepCoplanar } of active) {
    const next: ClipTriangle[] = []
    for (const tri of current) {
      const box = triangleBounds(tri)
      if (!boundsOverlap(box, bounds, CLIP_EPS)) {
        next.push(tri)
        continue
      }
      let pieces: [ClipVertex, ClipVertex, ClipVertex][] = [tri]
      for (const vol of volumes) {
        if (!projectedBoundsOverlap(box, vol.bounds)) continue
        const after: [ClipVertex, ClipVertex, ClipVertex][] = []
        for (const piece of pieces) {
          for (const kept of subtractConvexVolume(piece, vol.planes, keepCoplanar)) after.push(kept)
        }
        pieces = after
        if (!pieces.length) break
      }
      for (const piece of pieces) next.push(piece)
    }
    current = next
    if (!current.length) break
  }

  return current
}

// Outside triangles pass through unchanged. Strictly buried triangles vanish.
// Send every ambiguous case (including the epsilon band) through the same
// ordered clipping as a stand-alone triangle.
function classifyTriangle(box: TileBounds3D, active: ClipGroup[]) {
  for (const { bounds, volumes } of active) {
    if (!boundsOverlap(box, bounds, CLIP_EPS)) continue
    for (const { bounds: footprint, planes } of volumes) {
      if (!projectedBoundsOverlap(box, footprint)) continue
      const status = classifyBoxAgainstVolume(box, planes, -2 * CLIP_EPS)
      if (status !== 'outside') return status
    }
  }
  return 'outside'
}

/** Merged fittings often have thousands of indexed triangles and touch a
 * neighbour only along a short seam. Keep spans of untouched indices in
 * source order. Expand attributes and interpolate only at possible cuts. */
function clipIndexed(geometry: THREE.BufferGeometry, active: ClipGroup[],
  ids: Uint16Array | Uint32Array, p: Float32Array, n: Float32Array, uv: Float32Array) {
  const box: TileBounds3D = { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 }
  const vertex = (i: number): ClipVertex => ({
    x: p[i * 3], y: p[i * 3 + 1], z: p[i * 3 + 2],
    nx: n[i * 3], ny: n[i * 3 + 1], nz: n[i * 3 + 2], u: uv[i * 2], v: uv[i * 2 + 1],
  })
  const cuts: { start: number; end: number; parts?: ClipTriangle[] }[] = []
  const limit = ids.length - ids.length % 3
  let count = limit, changed = false
  for (let i = 0; i < limit; i += 3) {
    const a = ids[i] * 3, b = ids[i + 1] * 3, c = ids[i + 2] * 3
    const ax = p[a], ay = p[a + 1], az = p[a + 2]
    const bx = p[b], by = p[b + 1], bz = p[b + 2]
    const cx = p[c], cy = p[c + 1], cz = p[c + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    // Match readTriangles on degenerates, including the identity return
    // when no valid triangle changes. Most faces need no length calculation.
    if (Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz)) > AREA_EPS * 2 || Math.hypot(nx, ny, nz) > AREA_EPS) {
      box.minX = Math.min(ax, bx, cx); box.maxX = Math.max(ax, bx, cx)
      box.minY = Math.min(ay, by, cy); box.maxY = Math.max(ay, by, cy)
      box.minZ = Math.min(az, bz, cz); box.maxZ = Math.max(az, bz, cz)
      const status = classifyTriangle(box, active)
      if (status === 'outside') continue
      if (status === 'overlap') {
        const tri: ClipTriangle = [vertex(ids[i]), vertex(ids[i + 1]), vertex(ids[i + 2])]
        const parts = subtractNeighbours([tri], active)
        if (parts.length === 1 && parts[0] === tri) continue
        if (parts.length) {
          changed = true
          cuts.push({ start: i, end: i + 3, parts })
          count += (parts.length - 1) * 3
          continue
        }
      }
      changed = true
    }
    count -= 3
    const last = cuts.at(-1)
    if (last && !last.parts && last.end === i) last.end += 3
    else cuts.push({ start: i, end: i + 3 })
  }
  if (!changed) return geometry
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), uvs = new Float32Array(count * 2)
  let first = 0, dest = 0
  cuts.push({ start: limit, end: limit })
  for (const { start, end, parts } of cuts) {
    for (let i = first; i < start; i++, dest++) {
      const src = ids[i], j = src * 3, k = dest * 3
      positions[k] = p[j]; positions[k + 1] = p[j + 1]; positions[k + 2] = p[j + 2]
      normals[k] = n[j]; normals[k + 1] = n[j + 1]; normals[k + 2] = n[j + 2]
      uvs[dest * 2] = uv[src * 2]; uvs[dest * 2 + 1] = uv[src * 2 + 1]
    }
    if (parts) for (const part of parts) for (const v of part) {
      const k = dest * 3
      positions[k] = v.x; positions[k + 1] = v.y; positions[k + 2] = v.z
      normals[k] = v.nx; normals[k + 1] = v.ny; normals[k + 2] = v.nz
      uvs[dest * 2] = v.u; uvs[dest * 2 + 1] = v.v
      dest++
    }
    first = end
  }
  const out = clippedGeometry(positions, normals, uvs)
  indexInDrawOrder(out)
  return out
}

export function containsProjectedPoint(polygon: PlanPolygon, x: number, z: number): boolean {
  const [outer, ...holes] = polygon
  return Boolean(outer && pointInRing2D(x, z, outer) && !holes.some(hole => pointInRing2D(x, z, hole)))
}

export function roofHidesPoint(envelope: RoofEnvelope3D, x: number, y: number, z: number): boolean {
  const body = envelope.body
  if (body && y >= body.bottom - CLIP_EPS && y <= body.top + CLIP_EPS && containsProjectedPoint(body.polygon, x, z)) return true
  return envelope.style !== 'none' && y >= envelope.baseY - CLIP_EPS && y <= envelope.peakY + CLIP_EPS
    && containsProjectedPoint([envelope.footprint, ...envelope.holes ?? []], x, z)
    && y <= envelope.heightAt(x, z) + CLIP_EPS
}

export function sampleRoofSurface(envelope: RoofEnvelope3D, neighbours: readonly RoofEnvelope3D[], x: number, z: number) {
  if (envelope.style === 'none' || !containsProjectedPoint([envelope.footprint, ...envelope.holes ?? []], x, z)) return
  const facet = envelope.facets?.find(({ ring }) => pointInRing2D(x, z, ring))
  let surface = facet?.plane
  let y = surface ? planeHeight(surface, x, z) : envelope.heightAt(x, z)
  if (!surface && envelope.facets?.length) {
    // At a shared facet edge either adjacent plane gives the same surface height.
    for (const { ring, plane } of envelope.facets) {
      if (Math.abs(planeHeight(plane, x, z) - y) < 1e-5 && pointNearRoofRing(x, z, ring, 1e-5)) {
        surface = plane
        break
      }
    }
  }
  if (!surface && envelope.planes.length) {
    surface = envelope.planes.reduce((a, b) => planeHeight(a, x, z) < planeHeight(b, x, z) ? a : b)
    if (!envelope.cone) y = planeHeight(surface, x, z)
  }
  for (const neighbour of neighbours) {
    const body = neighbour.body
    if (body && y >= body.bottom - CLIP_EPS && y <= body.top + CLIP_EPS && containsProjectedPoint(body.polygon, x, z)) return
    if (neighbour.style === 'none' || y < neighbour.baseY - CLIP_EPS
      || !containsProjectedPoint([neighbour.footprint, ...neighbour.holes ?? []], x, z)) continue
    const neighbourFacet = neighbour.facets?.find(({ ring }) => pointInRing2D(x, z, ring))
    const top = neighbourFacet ? planeHeight(neighbourFacet.plane, x, z) : neighbour.heightAt(x, z)
    if (top > y + CLIP_EPS || (top >= y - CLIP_EPS && neighbour.id < envelope.id)) return
  }
  const normal = surface ? new THREE.Vector3(surface.nx, surface.ny, surface.nz) : new THREE.Vector3(0, 1, 0)
  return { y, normal }
}

function classifyBoxAgainstVolume(
  box: TileBounds3D,
  planes: readonly RoofPlane[],
  insideLimit = CLIP_EPS,
): 'outside' | 'inside' | 'overlap' {
  let allInside = true
  for (const { nx, ny, nz, d } of planes) {
    // A linear function takes its extrema at the two support corners.
    if (nx * (nx < 0 ? box.maxX : box.minX) + ny * (ny < 0 ? box.maxY : box.minY)
      + nz * (nz < 0 ? box.maxZ : box.minZ) - d > CLIP_EPS) return 'outside'
    if (nx * (nx < 0 ? box.minX : box.maxX) + ny * (ny < 0 ? box.minY : box.maxY)
      + nz * (nz < 0 ? box.minZ : box.maxZ) - d > insideLimit) allInside = false
  }
  return allInside ? 'inside' : 'overlap'
}

/**
 * Classifies an instanced roof tile's 3D bounds against neighbour envelopes:
 * - `'keep-instanced'`: disjoint from all neighbour roof volumes (keep in InstancedMesh)
 * - `'cull'`: completely buried inside at least one neighbour roof volume
 * - `'clip'`: straddles a neighbour roof seam and needs exact clipping
 */
export function classifyTileAgainstNeighbours(
  bounds: TileBounds3D,
  neighbours: readonly RoofEnvelope3D[],
): 'keep-instanced' | 'cull' | 'clip' {
  if (!neighbours.length) return 'keep-instanced'
  let needsClip = false

  for (const neighbour of neighbours) {
    if (!neighbour.planes.length && !neighbour.facets?.length && !neighbour.body) continue
    if (neighbour.footprint.length < 3) continue
    if (!boundsOverlap(bounds, envelopeBounds3D(neighbour))) continue
    const { roof, body } = envelopeConvexVolumes(neighbour)
    for (const volumes of [roof, body]) for (const vol of volumes) {
      if (!projectedBoundsOverlap(bounds, vol.bounds)) continue
      const status = classifyBoxAgainstVolume(bounds, vol.planes)
      if (status === 'inside') return 'cull'
      if (status === 'overlap') needsClip = true
    }
  }

  return needsClip ? 'clip' : 'keep-instanced'
}

function pointNearRoofRing(x: number, z: number, ring: PlanRing, tolerance: number): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const len2 = dx * dx + dz * dz
    const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2)) : 0
    if (Math.hypot(x - (a[0] + t * dx), z - (a[1] + t * dz)) <= tolerance) return true
  }
  return false
}

function pointOnSurfaceCheck(x: number, y: number, z: number, env: RoofEnvelope3D): boolean {
  if (y < env.baseY - CLIP_EPS || y > env.peakY + CLIP_EPS) return false
  if (!pointInRing2D(x, z, env.footprint) && !pointNearRoofRing(x, z, env.footprint, CLIP_EPS)) return false
  if (env.holes?.some(ring => pointInRing2D(x, z, ring) && !pointNearRoofRing(x, z, ring, CLIP_EPS))) return false
  return Math.abs(y - env.heightAt(x, z)) <= 1e-5
}

function intersectPlanePairLine(
  pA: RoofPlane,
  pB: RoofPlane,
  refY: number,
): { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number } | null {
  const dx = pA.ny * pB.nz - pA.nz * pB.ny
  const dy = pA.nz * pB.nx - pA.nx * pB.nz
  const dz = pA.nx * pB.ny - pA.ny * pB.nx
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-6 || Math.hypot(dx, dz) < 1e-4) return null

  let ox = 0
  let oy = 0
  let oz = 0
  if (Math.abs(dx) >= Math.abs(dz) && Math.abs(dx) >= Math.abs(dy)) {
    const det = pA.ny * pB.nz - pA.nz * pB.ny
    oy = (pA.d * pB.nz - pB.d * pA.nz) / det
    oz = (pA.ny * pB.d - pB.ny * pA.d) / det
  } else if (Math.abs(dz) >= Math.abs(dy)) {
    const det = pA.nx * pB.ny - pA.ny * pB.nx
    ox = (pA.d * pB.ny - pB.d * pA.ny) / det
    oy = (pA.nx * pB.d - pB.nx * pA.d) / det
  } else {
    oy = refY
    const da = pA.d - pA.ny * oy
    const db = pB.d - pB.ny * oy
    const det = pA.nx * pB.nz - pA.nz * pB.nx
    ox = (da * pB.nz - db * pA.nz) / det
    oz = (pA.nx * db - pB.nx * da) / det
  }

  return { ox, oy, oz, dx: dx / len, dy: dy / len, dz: dz / len }
}

/**
 * Generates a lead/metallic valley flashing strip along the intersection seam(s) where two
 * pitched slope planes from `envelopeA` and `envelopeB` meet inside both roofs' footprints.
 * Lifted `+0.014m` to prevent Z-fighting. Returns `null` if the roofs do not form a valley.
 */
export function buildValleyFlashingMesh(
  envelopeA: RoofEnvelope3D,
  envelopeB: RoofEnvelope3D,
  material: THREE.Material,
  tracker?: ResourceTracker,
): THREE.Mesh | null {
  const validStyle = (s: RoofStyleExtended) => s !== 'none' && !isRoofDeckStyle(s)
  if (!validStyle(envelopeA.style) || !validStyle(envelopeB.style)) return null
  if ((!envelopeA.planes.length && !envelopeA.facets?.length) || (!envelopeB.planes.length && !envelopeB.facets?.length)) return null
  if (envelopeA.footprint.length < 3 || envelopeB.footprint.length < 3) return null

  const bA = envelopeBounds3D(envelopeA)
  const bB = envelopeBounds3D(envelopeB)
  if (!boundsOverlap(bA, bB, 0.02)) return null

  const minBase = Math.max(envelopeA.baseY, envelopeB.baseY)
  const maxPeak = Math.min(envelopeA.peakY, envelopeB.peakY)

  const slopes = (envelope: RoofEnvelope3D, bounds: TileBounds3D) => envelope.facets
    ? envelope.facets.map(({ plane, ring }) => ({ plane, ring, bounds: ringBounds2D(ring) }))
    : envelope.planes.filter(p => Math.hypot(p.nx, p.nz) > 0.02 && p.ny > 0.02)
      .map(plane => ({ plane, ring: undefined, bounds }))
  const pitchedA = slopes(envelopeA, bA)
  const pitchedB = slopes(envelopeB, bB)
  if (!pitchedA.length || !pitchedB.length) return null

  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const halfWidth = 0.09
  const lift = 0.014

  const seenSegments = new Set<string>()
  const edgeCrossings = (
    ox: number,
    oz: number,
    dx: number,
    dz: number,
    ring: PlanRing,
    cuts: number[],
  ) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % ring.length]
      const ex = b[0] - a[0]
      const ez = b[1] - a[1]
      const denom = dx * ez - dz * ex
      if (Math.abs(denom) < 1e-9) continue
      const rx = a[0] - ox
      const rz = a[1] - oz
      const t = (rx * ez - rz * ex) / denom
      const u = (rx * dz - rz * dx) / denom
      if (u >= -1e-4 && u <= 1 + 1e-4 && Number.isFinite(t)) cuts.push(t)
    }
  }

  for (const a of pitchedA) {
    for (const b of pitchedB) {
      const overlapMinX = Math.max(a.bounds.minX, b.bounds.minX)
      const overlapMaxX = Math.min(a.bounds.maxX, b.bounds.maxX)
      const overlapMinZ = Math.max(a.bounds.minZ, b.bounds.minZ)
      const overlapMaxZ = Math.min(a.bounds.maxZ, b.bounds.maxZ)
      if (overlapMaxX < overlapMinX || overlapMaxZ < overlapMinZ) continue
      const line = intersectPlanePairLine(a.plane, b.plane, minBase)
      if (!line) continue
      const { ox, oy, oz, dx, dy, dz } = line

      // Bound t to the XZ overlap rectangle.
      let tLo = -Infinity
      let tHi = Infinity
      if (Math.abs(dx) > 1e-7) {
        const t1 = (overlapMinX - ox) / dx
        const t2 = (overlapMaxX - ox) / dx
        tLo = Math.max(tLo, Math.min(t1, t2))
        tHi = Math.min(tHi, Math.max(t1, t2))
      } else if (ox < overlapMinX || ox > overlapMaxX) {
        continue
      }
      if (Math.abs(dz) > 1e-7) {
        const t1 = (overlapMinZ - oz) / dz
        const t2 = (overlapMaxZ - oz) / dz
        tLo = Math.max(tLo, Math.min(t1, t2))
        tHi = Math.min(tHi, Math.max(t1, t2))
      } else if (oz < overlapMinZ || oz > overlapMaxZ) {
        continue
      }
      if (tHi - tLo < 0.05) continue

      const cuts: number[] = [tLo, tHi]
      const clipByPlane = (p: RoofPlane, dOverride?: number) => {
        const target = dOverride ?? p.d
        const val = p.nx * ox + p.ny * oy + p.nz * oz - target
        const slope = p.nx * dx + p.ny * dy + p.nz * dz
        if (Math.abs(slope) > 1e-7) {
          const t = -val / slope
          if (t > tLo && t < tHi) cuts.push(t)
        }
      }
      for (const p of envelopeA.planes) clipByPlane(p)
      for (const p of envelopeB.planes) clipByPlane(p)
      clipByPlane({ nx: 0, ny: -1, nz: 0, d: -minBase })
      clipByPlane({ nx: 0, ny: 1, nz: 0, d: maxPeak })
      edgeCrossings(ox, oz, dx, dz, envelopeA.footprint, cuts)
      edgeCrossings(ox, oz, dx, dz, envelopeB.footprint, cuts)
      for (const hole of [...envelopeA.holes ?? [], ...envelopeB.holes ?? []]) edgeCrossings(ox, oz, dx, dz, hole, cuts)
      if (a.ring) edgeCrossings(ox, oz, dx, dz, a.ring, cuts)
      if (b.ring) edgeCrossings(ox, oz, dx, dz, b.ring, cuts)

      cuts.sort((a, b) => a - b)
      for (let i = 1; i < cuts.length; i++) {
        const t0 = cuts[i - 1]
        const t1 = cuts[i]
        if (t1 - t0 < 0.05) continue
        const tm = (t0 + t1) / 2
        const mx = ox + dx * tm
        const my = oy + dy * tm
        const mz = oz + dz * tm
        if (a.ring && !pointInRing2D(mx, mz, a.ring) && !pointNearRoofRing(mx, mz, a.ring, CLIP_EPS)) continue
        if (b.ring && !pointInRing2D(mx, mz, b.ring) && !pointNearRoofRing(mx, mz, b.ring, CLIP_EPS)) continue
        if (!pointOnSurfaceCheck(mx, my, mz, envelopeA)) continue
        if (!pointOnSurfaceCheck(mx, my, mz, envelopeB)) continue

        const ax = ox + dx * t0
        const ay = oy + dy * t0
        const az = oz + dz * t0
        const bx = ox + dx * t1
        const by = oy + dy * t1
        const bz = oz + dz * t1

        // Deduplicate nearly identical segments (e.g. from symmetric cone approximations).
        const keyA = `${Math.round(ax * 100)},${Math.round(ay * 100)},${Math.round(az * 100)}`
        const keyB = `${Math.round(bx * 100)},${Math.round(by * 100)},${Math.round(bz * 100)}`
        const key = keyA < keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`
        if (seenSegments.has(key)) continue
        seenSegments.add(key)

        const xzLen = Math.hypot(bx - ax, bz - az)
        if (xzLen < 0.04) continue
        const px = (-(bz - az) / xzLen) * halfWidth
        const pz = ((bx - ax) / xzLen) * halfWidth

        const edgeHeight = (x: number, z: number, fallbackY: number) =>
          Math.max(fallbackY, envelopeA.heightAt(x, z), envelopeB.heightAt(x, z)) + lift + 0.01

        const segLen = Math.hypot(bx - ax, by - ay, bz - az)
        const baseIdx = positions.length / 3
        // 3 vertices per cross-section (left flange, center valley spine, right flange) -> folded V-channel
        const aL: [number, number, number] = [ax + px, edgeHeight(ax + px, az + pz, ay), az + pz]
        const aC: [number, number, number] = [ax, ay + lift, az]
        const aR: [number, number, number] = [ax - px, edgeHeight(ax - px, az - pz, ay), az - pz]
        const bL: [number, number, number] = [bx + px, edgeHeight(bx + px, bz + pz, by), bz + pz]
        const bC: [number, number, number] = [bx, by + lift, bz]
        const bR: [number, number, number] = [bx - px, edgeHeight(bx - px, bz - pz, by), bz - pz]

        positions.push(
          ...aL, ...aC, ...aR,
          ...bL, ...bC, ...bR,
        )
        uvs.push(
          0, 0, 0.5, 0, 1, 0,
          0, segLen, 0.5, segLen, 1, segLen,
        )
        // Left wing (upward-facing winding)
        indices.push(baseIdx, baseIdx + 1, baseIdx + 3, baseIdx + 1, baseIdx + 4, baseIdx + 3)
        // Right wing (upward-facing winding)
        indices.push(baseIdx + 1, baseIdx + 2, baseIdx + 4, baseIdx + 2, baseIdx + 5, baseIdx + 4)
      }
    }
  }

  if (!indices.length) return null

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  // Ensure every triangle has upward normal.
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3
    const b = indices[i + 1] * 3
    const c = indices[i + 2] * 3
    const bx = positions[b] - positions[a]
    const bz = positions[b + 2] - positions[a + 2]
    const cx = positions[c] - positions[a]
    const cz = positions[c + 2] - positions[a + 2]
    if (bz * cx - bx * cz < 0) {
      const tmp = indices[i + 1]
      indices[i + 1] = indices[i + 2]
      indices[i + 2] = tmp
    }
  }
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()

  tracker?.trackGeometry(geometry)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = 'roof-valley-flashing'
  mesh.castShadow = false
  mesh.receiveShadow = true
  mesh.userData.ignorePlacement = true
  return mesh
}
