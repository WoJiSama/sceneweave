import * as THREE from 'three'
import type { FluidContactBankV2 } from '@sceneweave/core'
import type { FluidBoundarySegment, FluidProfile, FluidSample } from '@sceneweave/terrain'
import { addMesh, meshGeometry, ringArea, surfaceMaterial, triangulate } from './architecture.js'
import type { PlanPoint, PlanRing, ThreeThemePack } from './architecture.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import { gridCutter, gridInterval } from './terrain-grid.js'

export interface FluidGroundGrid {
  x: number[]
  z: number[]
  boundaryPoints: PlanRing
  recordStageEdge(x: number, z: number): void
}

type Bank = FluidContactBankV2 | 'open'
const { clamp, lerp, smoothstep } = THREE.MathUtils

function bankTransitions(profile: FluidProfile) {
  const joins: { x: number; z: number; a: FluidBoundarySegment; b: FluidBoundarySegment; width: number; ix: number; iz: number }[] = []
  const cellSize = 3.2
  const shore = (segment: FluidBoundarySegment) => segment.visible && segment.kind !== 'open' && segment.kind !== 'seam'
  const segments = profile.boundaries
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i], b = segments[(i + 1) % segments.length]
    if (!shore(a) || !shore(b) || a.bank === b.bank && a.hard === b.hard) continue
    if (Math.hypot(a.endMm.x - b.startMm.x, a.endMm.y - b.startMm.y) > 1) continue
    const x = a.endMm.x / 1000, z = a.endMm.y / 1000
    const width = clamp(Math.max(a.bedReachMm, b.bedReachMm) / 1000 * 0.63, 0.29, 1.27)
    joins.push({ x, z, a, b, width, ix: Math.floor(x / cellSize), iz: Math.floor(z / cellSize) })
  }
  // Index the few material transitions into their neighbouring cells once.
  // Row-major order preserves ties when two transitions overlap.
  const cells = new Map<string, typeof joins>()
  for (const join of joins.sort((a, b) => a.iz - b.iz || a.ix - b.ix)) {
    for (let j = join.iz - 1; j <= join.iz + 1; j++) for (let i = join.ix - 1; i <= join.ix + 1; i++) {
      const key = i + ',' + j
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key)!.push(join)
    }
  }

  return (x: number, z: number, sample: FluidSample) => {
    if (!cells.size || !sample.bankPointMm) return undefined
    const ix = Math.floor(x / cellSize), iz = Math.floor(z / cellSize)
    let nearest: { a: FluidBoundarySegment; b: FluidBoundarySegment; weight: number; influence: number } | undefined
    const candidates = cells.get(ix + ',' + iz)
    if (!candidates) return
    for (const join of candidates) {
      const dx = x - join.x, dz = z - join.z
      const bX = sample.bankPointMm.x / 1000 - join.x, bZ = sample.bankPointMm.y / 1000 - join.z
      if (Math.hypot(bX, bZ) > join.width * 1.25) continue
      const normalX = (join.a.outward.x + join.b.outward.x) * 0.5
      const normalZ = (join.a.outward.y + join.b.outward.y) * 0.5
      const along = dx * -normalZ + dz * normalX
      const offset = Math.max(0, -dx * normalX - dz * normalZ)
      const influence = (1 - smoothstep(Math.abs(along), join.width * 0.55, join.width))
        * smoothstep(offset, 0.018, 0.17)
        * (1 - smoothstep(offset, join.width * 1.22, join.width * 2.12))
      if (influence <= (nearest?.influence ?? 0)) continue
      nearest = { a: join.a, b: join.b, weight: smoothstep(along, -join.width, join.width), influence }
    }
    return nearest
  }
}

export function fluidHeightSampler(profile: FluidProfile, groundHeight: (x: number, z: number) => number, sampleShore = profile.sample) {
  const level = profile.surfaceElevationMm / 1000
  const { erosion } = profile.settings
  const transitionAt = bankTransitions(profile)
  const edgeDepths = new WeakMap<FluidBoundarySegment, number>()
  function bankHeight(x: number, z: number, sample: FluidSample, support: typeof groundHeight) {
    const { bankWidthMm, bedReachMm, bankPointMm, bankHard, bank, depthMm } = sample
    const bed = level - depthMm / 1000
    if (bankHard || !bankPointMm) return bed
    const distance = sample.distanceToBankMm
    if (distance >= bedReachMm) return bed
    const shoulder = Math.max(bankWidthMm, 1) * (bank === 'sand' ? 0.77 : 0.51)
    const tread = clamp(distance / shoulder, 0, 1)
    const rise = tread === 1 ? 0 : Math.max(0.009, support(bankPointMm.x / 1000, bankPointMm.y / 1000) - level)
      * (1 - tread) ** (bank === 'sand' ? 1.14 : 1.58)
    const relief = 0.8 * Math.sin(4.85 * x + 3.53 * z) * Math.sin(4.13 * z - 2.44 * x)
      + 0.38 * Math.sin(11.7 * x + 6.3 * z) * Math.sin(8.8 * z - 3.1 * x)
    const wash = erosion * 0.076 * relief * Math.sin(Math.PI * smoothstep(distance, 0, bedReachMm))
    return bed + rise + wash
  }

  function bedSample(sample: FluidSample, segment: FluidBoundarySegment): FluidSample {
    let edgeDepth = edgeDepths.get(segment)
    if (edgeDepth === undefined) {
      edgeDepth = profile.sampleBoundary(segment, 0.5).depthMm
      edgeDepths.set(segment, edgeDepth)
    }
    const depthMm = lerp(edgeDepth, profile.settings.depthMm, smoothstep(sample.distanceToBankMm, 0, Math.max(segment.bedReachMm, 1)))
    return { ...sample, bank: segment.bank, bankHard: segment.hard, bankWidthMm: segment.bankWidthMm, bedReachMm: segment.bedReachMm,
      wetWidthMm: segment.wetWidthMm, depthMm }
  }

  function bedHeight(x: number, z: number, sample: FluidSample, join: ReturnType<typeof transitionAt>, support = groundHeight) {
    const y = bankHeight(x, z, sample, support)
    if (!join) return y
    const a = bankHeight(x, z, bedSample(sample, join.a), support), b = bankHeight(x, z, bedSample(sample, join.b), support)
    return lerp(y, lerp(a, b, join.weight), join.influence)
  }
  function heightAt(x: number, z: number, sample = sampleShore(x * 1000, z * 1000)) {
    return bedHeight(x, z, sample, transitionAt(x, z, sample))
  }
  return { level, heightAt, transitionAt, bedSample, bedHeight, groundHeight }
}

export type FluidHeightSampler = ReturnType<typeof fluidHeightSampler>

interface CliffBuilder {
  positions: number[]
  uvs: number[]
  colors: number[]
  indices: number[]
}

function cliffBuilder(): CliffBuilder { return { positions: [], uvs: [], colors: [], indices: [] } }

function bankMaterial(bank: Bank, pack: ThreeThemePack, tracker: ResourceTracker) {
  const category = bank === 'wood' ? 'bridge-timber' : bank === 'masonry' ? 'stone-floor'
    : bank === 'rock' || bank === 'metal' ? 'ground-rock' : 'ground-gravel'
  const triple = pack.getSurfaceMaterial(THREE, category)
  const material = surfaceMaterial(triple, tracker)
  material.vertexColors = true
  material.side = THREE.DoubleSide
  if (bank === 'metal') {
    material.color.set('#839bab')
    material.map = material.bumpMap = material.roughnessMap = null
    material.metalness = 0.52
    material.roughness = 0.42
  } else if (bank === 'rock') {
    material.color.set('#a8a094')
    material.map = material.bumpMap = material.roughnessMap = null
    material.emissive.set('#666353')
    material.emissiveIntensity = 0.034
    material.roughness = 0.93
  }
  return { material, repeat: triple.repeatMeters ?? [1, 1] }
}

function bankTint(profile: FluidProfile, sample: FluidSample, x: number, y: number, z: number): [number, number, number] {
  const above = y - profile.surfaceElevationMm / 1000
  const wetWidth = Math.max(0.02, sample.wetWidthMm * 0.001)
  const variation = 0.89 + 0.10 * Math.sin(x * 1.75 + z * 2.9) * Math.sin(z * 3.58 - x * 1.63)
    + 0.09 * Math.cos(11 * x + 7 * z) * Math.cos(4 * x - 7 * z)
  const wet = (1 - smoothstep(above, -0.025, wetWidth * 0.88)) * smoothstep(sample.wetWidthMm, 0, 95)
  const shore = (1 - smoothstep(sample.distanceToBankMm, 0, Math.max(100, sample.bankWidthMm))) * wet
  if (profile.settings.liquid === 'lava') {
    const char = 1 - 0.69 * shore
    return [variation * char * 0.78, variation * char * 0.58, variation * char * 0.51]
  }
  if (profile.settings.liquid === 'coolant') {
    return [variation * (1 - wet * 0.37), variation * (1 - wet * 0.22), variation * (1 - wet * 0.09)]
  }
  if (sample.bank === 'sand') {
    return [variation * (1.38 - 0.29 * wet), variation * (1.20 - 0.31 * wet), variation * (0.93 - 0.25 * wet)]
  }
  const turfReach = 155 + 78 * Math.sin(x * 2.83 + z * 4.23) * Math.cos(z * 2.46 - x * 2.39)
  const turf = sample.bank === 'soil' ? (1 - smoothstep(sample.distanceToBankMm, 0, turfReach)) * (1 - wet) : 0
  return [variation * (1.04 - 0.23 * wet - 0.32 * turf), variation * (1.03 - 0.066 * wet + 0.15 * turf),
    variation * (0.95 - 0.10 * wet - 0.20 * turf)]
}

export function fluidTessellation(profile: FluidProfile, polygons: PlanRing[][], quality: ThreeQuality, budgetFactor = 1) {
  const { x, y, width, height } = profile.boundsMm
  const area = polygons.reduce((sum, [shell, ...holes]) =>
    sum + Math.abs(ringArea(shell)) - holes.reduce((total, hole) => total + Math.abs(ringArea(hole)), 0), 0)
  const high = quality === 'high'
  const baseSpacing = Math.min(high ? 0.145 : 0.25, Math.max(0.035, Math.min(width, height) / 4400))
  const spacing = Math.max(baseSpacing, Math.sqrt(area / ((high ? 7600 : 3400) * budgetFactor)), Math.max(width, height) / 260000)
  const stations = (origin: number, span: number) => {
    const count = Math.max(1, Math.ceil(span / 1000 / spacing))
    return Array.from({ length: count + 1 }, (_, i) => (origin + span * i / count) / 1000)
  }
  const axes = { x: stations(x, width), z: stations(y, height), spacing }
  const cut = gridCutter(axes.x, axes.z)
  const points: PlanRing = [], indices: number[] = []
  const columns = new Map<number, Map<number, number>>()
  function vertex([px, pz]: PlanPoint) {
    px = Math.fround(px)
    pz = Math.fround(pz)
    let column = columns.get(px)
    if (!column) columns.set(px, column = new Map())
    const stored = column.get(pz)
    if (stored !== undefined) return stored
    const index = points.length
    points.push([px, pz])
    column.set(pz, index)
    return index
  }
  for (const polygon of polygons) {
    const face = triangulate(polygon)
    for (let i = 0; i < face.indices.length; i += 3) {
      const triangle = face.indices.slice(i, i + 3).map(index => face.points[index])
      for (const row of cut.rows(triangle)) {
        for (const cell of cut.cells(row)) {
          if (cell.length < 3) continue
          const first = vertex(cell[0])
          let last = vertex(cell[1])
          for (let k = 2; k < cell.length; k++) {
            const current = vertex(cell[k])
            indices.push(first, last, current)
            last = current
          }
        }
      }
    }
  }
  return { points, indices, ...axes }
}

type FluidTessellation = ReturnType<typeof fluidTessellation>

/** Only valid for the exact tessellation and sample field that own this cache. */
export interface FluidBedCache {
  vertices?: { erosion: number; liquid: string; ground: Float64Array; height: number[]; color: Float32Array }
}

export function addFluidBed(
  group: THREE.Group, profile: FluidProfile, tessellation: FluidTessellation, samples: readonly FluidSample[],
  heights: FluidHeightSampler, pack: ThreeThemePack, tracker: ResourceTracker, cache?: FluidBedCache,
): number[] {
  const triple = pack.getSurfaceMaterial(THREE, profile.settings.bedMaterial)
  const material = surfaceMaterial(triple, tracker)
  material.vertexColors = true
  material.side = THREE.DoubleSide
  const [repeatX, repeatZ] = triple.repeatMeters ?? [1, 1]
  const positions: number[] = [], uvs: number[] = []
  const { liquid, erosion } = profile.settings
  const previous = cache?.vertices
  const reuse = previous && previous.liquid === liquid && previous.erosion === erosion
  // A build can yield while assembling the water above this bed.
  const bedY: number[] = reuse ? previous.height.slice() : []
  const colors = reuse ? previous.color : new Float32Array(3 * samples.length)
  // Both sides of a join read the same projected bank point. Deep vertices
  // never read ground height. Remember the exact input, including that case.
  const ground = reuse ? previous.ground : cache && new Float64Array(samples.length).fill(NaN)
  let i = 0
  const support = ground && ((x: number, z: number) => ground[i] = heights.groundHeight(x, z))
  for (; i < tessellation.points.length; i++) {
    const [x, z] = tessellation.points[i], sample = samples[i]
    uvs.push(x / repeatX, z / repeatZ)
    if (reuse) {
      const point = sample.bankPointMm
      if (Number.isNaN(previous.ground[i]) || (point && heights.groundHeight(point.x / 1000, point.y / 1000) === previous.ground[i])) {
        positions.push(x, bedY[i], z)
        continue
      }
    }
    const join = heights.transitionAt(x, z, sample)
    const y = heights.bedHeight(x, z, sample, join, support)
    bedY[i] = y
    positions.push(x, y, z)
    const base = bankTint(profile, sample, x, y, z)
    if (join) {
      const a = bankTint(profile, heights.bedSample(sample, join.a), x, y, z)
      const b = bankTint(profile, heights.bedSample(sample, join.b), x, y, z)
      for (let c = 0; c < 3; c++) base[c] = lerp(base[c], lerp(a[c], b[c], join.weight), join.influence)
    }
    colors.set(base, 3 * i)
  }
  if (cache && ground) cache.vertices = { erosion, liquid, ground, height: bedY, color: colors }
  const geometry = meshGeometry(positions, uvs, tessellation.indices, true)
  const indices = geometry.index!
  const bank: number[] = [], bed: number[] = []
  const shore = samples.map(sample => Number(!sample.bankHard && sample.distanceToBankMm < sample.bankWidthMm * 1.1))
  for (let i = 0; i < indices.count; i += 3) {
    const a = indices.getX(i), b = indices.getX(i + 1), c = indices.getX(i + 2)
    const bucket = shore[a] + shore[b] + shore[c] >= 2 ? bank : bed
    bucket.push(a, b, c)
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setIndex(bed.length ? bed : bank)
  if (geometry.index!.count) addMesh(group, 'riverbed-floor', geometry, material).castShadow = false
  if (bank.length && bed.length) {
    const bankGeometry = new THREE.BufferGeometry()
    for (const [name, data] of Object.entries(geometry.attributes)) bankGeometry.setAttribute(name, data)
    bankGeometry.setIndex(bank)
    addMesh(group, 'sloped-riverbank', bankGeometry, material).castShadow = false
  }
  return bedY
}

// A floor can have thousands of room and area corners. Share a sorted
// index across all its banks and only project points near this short edge.
const boundaryColumns = new WeakMap<PlanRing, PlanRing>()
function segmentStations(segment: FluidBoundarySegment, tessellation: FluidTessellation, ground?: FluidGroundGrid): PlanRing {
  const { startMm: a, endMm: b } = segment
  const x = a.x / 1000, z = a.y / 1000, dx = (b.x - a.x) / 1000, dz = (b.y - a.y) / 1000
  const cuts = new Set([0, 1])
  const insert = (t: number) => { if (t > 0 && t < 1) cuts.add(t) }
  function cutAxis(lines: number[], start: number, delta: number) {
    const low = Math.min(start, start + delta), high = Math.max(start, start + delta)
    for (let i = gridInterval(lines, low); i < lines.length && lines[i] <= high; i++) insert((lines[i] - start) / delta)
  }
  if (dx) {
    cutAxis(tessellation.x, x, dx)
    if (ground) cutAxis(ground.x, x, dx)
  }
  if (dz) {
    cutAxis(tessellation.z, z, dz)
    if (ground) cutAxis(ground.z, z, dz)
  }
  const lengthSq = dx * dx + dz * dz
  if (ground?.boundaryPoints.length && lengthSq) {
    let points = boundaryColumns.get(ground.boundaryPoints)
    if (!points) {
      points = ground.boundaryPoints.toSorted((a, b) => a[0] - b[0])
      boundaryColumns.set(ground.boundaryPoints, points)
    }
    const low = Math.min(x, x + dx) - 1e-8, high = Math.max(x, x + dx) + 1e-8
    let start = 0, end = points.length
    while (start < end) {
      const i = (start + end) >>> 1
      if (points[i][0] < low) start = i + 1
      else end = i
    }
    const tolerance = 1e-8 * Math.sqrt(lengthSq)
    for (let i = start; i < points.length && points[i][0] <= high; i++) {
      const [px, pz] = points[i]
      if (Math.abs((px - x) * dz - (pz - z) * dx) <= tolerance) {
        insert(((px - x) * dx + (pz - z) * dz) / lengthSq)
      }
    }
  }
  const points: PlanRing = []
  for (const t of [...cuts].sort((s, q) => s - q)) {
    const sx = Math.fround(x + t * dx), sz = Math.fround(z + t * dz)
    if (points.at(-1)?.[0] === sx && points.at(-1)?.[1] === sz) continue
    points.push([sx, sz])
    ground?.recordStageEdge(sx, sz)
  }
  return points
}

export function addFluidCliffs(
  group: THREE.Group, profile: FluidProfile, tessellation: FluidTessellation, surface: FluidHeightSampler,
  groundHeight: (x: number, z: number) => number, pack: ThreeThemePack, tracker: ResourceTracker, grid?: FluidGroundGrid,
  shoreHeight = groundHeight,
): void {
  const walls = new Map<Bank, CliffBuilder>(), outer = cliffBuilder()
  const level = surface.level
  for (const segment of profile.boundaries) {
    if (!segment.visible || segment.kind === 'seam') continue
    const stations = segmentStations(segment, tessellation, grid)
    if (segment.kind === 'open' || stations.length < 2) continue
    if (segment.hard) {
      if (!walls.has(segment.bank)) walls.set(segment.bank, cliffBuilder())
      const wall = walls.get(segment.bank)!
      const first = wall.positions.length / 3
      let distance = segment.distanceStartMm / 1000
      for (let i = 0; i < stations.length; i++) {
        const [x, z] = stations[i]
        if (i) distance += Math.hypot(x - stations[i - 1][0], z - stations[i - 1][1])
        // Float32 shoreline coordinates can fall infinitesimally outside the authored ring.
        // Extend the facing under the deepest adjacent bed so clipped floor triangles overlap it.
        const bottom = level - profile.settings.depthMm / 1000 - 0.025
        const top = Math.max((segment.kind === 'interface' ? groundHeight : shoreHeight)(x, z), level + 0.032)
        const layers = [bottom, clamp(level - 0.17, bottom, top), clamp(level - 0.015, bottom, top),
          clamp(level + 0.026, bottom, top), clamp(level + Math.max(0.06, segment.wetWidthMm / 1000), bottom, top), top]
        for (const [index, y] of layers.entries()) {
          const damp = 1 - smoothstep(y, level - 0.025, level + Math.max(0.055, segment.wetWidthMm / 1000))
          const line = 1 - smoothstep(Math.abs(y - level - 0.023), 0.006, 0.09)
          const strata = Math.sin(y * 21 + 2.3 * Math.sin(distance * 3.1) + 0.7 * Math.sin(distance * 9.36))
          const joints = Math.sin((distance + 0.23 * Math.sin(y * 10)) * 11.7)
          const grit = 0.95 + 0.10 * Math.cos(x * 4.8 + z * 6.9) * Math.cos(x * 3.6 - z * 2.45)
            + (segment.bank === 'rock' ? 0.19 * strata + 0.07 * joints : segment.bank === 'metal' ? 0.14 * joints : 0)
          const color = profile.settings.liquid === 'lava' ? [grit * (1 - 0.76 * damp), grit * (1 - 0.83 * damp), grit * (1 - 0.86 * damp)]
            : profile.settings.liquid === 'coolant' ? [grit * (1 - 0.45 * damp), grit * (1 - 0.24 * damp) + 0.19 * line, grit * (1 - 0.10 * damp) + 0.24 * line]
              : [grit * (1 - 0.38 * damp), grit * (1 - 0.29 * damp), grit * (1 - 0.27 * damp)]
          const isCorner = i === 0 || i === stations.length - 1
          const relief = segment.bank === 'rock' && !isCorner && index > 0 && index < layers.length - 1
            ? Math.max(0, 0.014 + 0.024 * strata + 0.018 * joints) * (1 - smoothstep(y, top - 0.057, top)) : 0
          wall.positions.push(x - segment.outward.x * relief, y, z - segment.outward.y * relief)
          wall.uvs.push(distance, y)
          wall.colors.push(...color)
        }
        if (i) {
          const previous = first + (i - 1) * layers.length, current = first + i * layers.length
          for (let j = 0; j < layers.length - 1; j++) {
            wall.indices.push(previous + j, previous + j + 1, current + j, current + j, previous + j + 1, current + j + 1)
          }
        }
      }
    } else {
      const first = outer.positions.length / 3
      for (let i = 0; i < stations.length; i++) {
        const [x, z] = stations[i], low = shoreHeight(x, z)
        const high = Math.max(low, surface.heightAt(x, z))
        outer.positions.push(x, low, z, x, high, z)
        outer.uvs.push(x + z, low, x + z, high)
        outer.colors.push(0.52, 0.45, 0.38, 0.65, 0.57, 0.49)
        if (i) {
          const a = first + (i - 1) * 2, b = a + 2
          outer.indices.push(a, a + 1, b, b, a + 1, b + 1)
        }
      }
    }
  }
  function addCliff(name: string, bank: Bank, { positions, uvs, colors, indices }: CliffBuilder) {
    if (!indices.length) return
    const { material, repeat } = bankMaterial(bank, pack, tracker)
    for (let i = 0; i < uvs.length; i++) uvs[i] /= repeat[i % 2]
    const geometry = meshGeometry(positions, uvs, indices)
    if (!geometry.index!.count) {
      geometry.dispose()
      return
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    const mesh = addMesh(group, name, geometry, material)
    mesh.userData.fluidBank = bank
    mesh.castShadow = false
  }
  addCliff('riverbank-outer-face', 'soil', outer)
  for (const [bank, wall] of walls) addCliff('fluid-retaining-wall', bank, wall)
}

export function sampleFluidOpening(profile: FluidProfile, surface: FluidHeightSampler) {
  const openings = profile.boundaries.filter(segment => segment.visible && segment.kind === 'open')
  return (x: number, z: number) => {
    for (const { startMm: a, endMm: b, lengthMm } of openings) {
      const dx = b.x - a.x, dz = b.y - a.y, px = x * 1000 - a.x, pz = z * 1000 - a.y
      if (Math.abs(px * dz - pz * dx) > lengthMm * 0.02) continue
      const progress = (px * dx + pz * dz) / lengthMm
      if (progress < -0.02 || progress > lengthMm + 0.02) continue
      return surface.heightAt(x, z)
    }
    return undefined
  }
}
