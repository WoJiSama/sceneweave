import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { measurePathDeckMm } from '@sceneweave/core'
import type { MaterialTriple, PathSectionMm, PathV2, TerrainAreaV2, WorldViewV2 } from '@sceneweave/core'
import { createTerrainProvider, hasNonZeroHeightfield, type TerrainBoundsM, type TerrainProviderV2 } from '@sceneweave/terrain'
import {
  addBeam, addBox, addMesh, meshGeometry, offsetRing, openRing, planRing, pointInRing, ringArea, ringStrip, surfaceGeometry, surfaceMaterial,
  texturedSurfaceMaterial, triangulate,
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
  const margin = view.terrainAreas.length || view.paths.length || hasNonZeroHeightfield(view.floor.heightfield) ? 0 : 0.6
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

// Retain every authored sample line, including a small or offset heightfield inside a much larger floor.
function gridAxis(min: number, max: number, origin: number, cell: number, count: number): number[] {
  const anchors = [min]
  for (let i = 0; i < count; i++) {
    const coordinate = (origin + i * cell) / 1000
    if (min < coordinate && coordinate < max) anchors.push(coordinate)
  }
  anchors.push(max)
  const spacing = Math.max(0.5, (max - min) / 256)
  const stations = [min]
  for (let i = 1; i < anchors.length; i++) {
    const start = anchors[i - 1], end = anchors[i]
    const steps = Math.ceil((end - start) / spacing)
    for (let j = 1; j < steps; j++) stations.push(THREE.MathUtils.lerp(start, end, j / steps))
    if (end > start) stations.push(end)
  }
  return stations
}

function terrainGrid(view: WorldViewV2, { minX, maxX, minZ, maxZ }: TerrainBoundsM) {
  const hf = view.floor.heightfield
  const x = gridAxis(minX, maxX, hf?.originMm.x ?? 0, hf?.cellSizeMm ?? 1000, hf?.cols ?? 0)
  const z = gridAxis(minZ, maxZ, hf?.originMm.y ?? 0, hf?.cellSizeMm ?? 1000, hf?.rows ?? 0)
  const north = new Set(x.map(Math.fround)), south = new Set(north)
  const west = new Set(z.map(Math.fround)), east = new Set(west)
  return { x, z, north, south, west, east, boundaryPoints: [] as PlanRing }
}

type TerrainGrid = ReturnType<typeof terrainGrid>

function recordStageEdge(grid: TerrainGrid, x: number, z: number): void {
  if (z === Math.fround(grid.z[0])) grid.north.add(x)
  if (z === Math.fround(grid.z.at(-1)!)) grid.south.add(x)
  if (x === Math.fround(grid.x[0])) grid.west.add(z)
  if (x === Math.fround(grid.x.at(-1)!)) grid.east.add(z)
}

// Split a convex polygon at grid lines. Both sides reuse the intersection even on diagonal shorelines.
function gridStrips(polygon: PlanRing, axis: 0 | 1, stations: number[]): PlanRing[] {
  const coordinates = polygon.map(point => point[axis])
  const min = Math.min(...coordinates), max = Math.max(...coordinates)
  const strips: PlanRing[] = []
  let rest = polygon
  for (const line of stations) {
    if (line <= min) continue
    if (line >= max) break
    const low: PlanRing = [], high: PlanRing = []
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i], b = rest[(i + 1) % rest.length]
      const da = a[axis] - line, db = b[axis] - line
      if (da <= 0) low.push(a)
      if (da >= 0) high.push(a)
      if (da * db < 0) {
        const other = axis === 0 ? 1 : 0
        const cross = THREE.MathUtils.lerp(a[other], b[other], da / (da - db))
        const p: PlanPoint = axis === 0 ? [line, cross] : [cross, line]
        low.push(p)
        high.push(p)
      }
    }
    strips.push(low)
    rest = high
  }
  strips.push(rest)
  return strips
}

function sampledMesh(heightAt: (x: number, z: number) => number, repeat: [number, number] = [1, 1]) {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  const vertices = new Map<string, number>()
  function vertex(x: number, z: number): number {
    // Weld and sample the actual Float32 coordinates that Three will draw.
    x = Math.fround(x)
    z = Math.fround(z)
    const key = `${x},${z}`
    const existing = vertices.get(key)
    if (existing !== undefined) return existing
    const index = positions.length / 3
    vertices.set(key, index)
    positions.push(x, heightAt(x, z), z)
    uvs.push(x / repeat[0], z / repeat[1])
    return index
  }
  return { vertex, indices, geometry: () => meshGeometry(positions, uvs, indices) }
}

function gridInterval(stations: number[], coordinate: number): number {
  let lo = 0, hi = stations.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (stations[mid] <= coordinate) lo = mid
    else hi = mid
  }
  return lo
}

// Bilinear samples can lie above or below their rendered triangle, especially around flattened rooms.
// Index only cells under roads so their contact points follow the actual drawn facets.
function roadGroundFacets(view: WorldViewV2, grid: TerrainGrid, ground: THREE.BufferGeometry[], terrain: TerrainProviderV2,
  outline: clipping.MultiPolygon) {
  type GroundFacet = { positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute; a: number; b: number; c: number }
  const cells = new Map<number, GroundFacet[]>()
  const stride = grid.x.length
  for (const road of view.paths) {
    if (road.kind !== 'road' || road.widthMm <= 0 || road.centerlineMm.length < 2) continue
    const radius = road.widthMm / 2000 + 0.05
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const point of road.centerlineMm) {
      minX = Math.min(minX, point.x / 1000 - radius)
      maxX = Math.max(maxX, point.x / 1000 + radius)
      minZ = Math.min(minZ, point.y / 1000 - radius)
      maxZ = Math.max(maxZ, point.y / 1000 + radius)
    }
    const firstX = gridInterval(grid.x, minX), lastX = gridInterval(grid.x, maxX)
    const firstZ = gridInterval(grid.z, minZ), lastZ = gridInterval(grid.z, maxZ)
    for (let z = firstZ; z <= lastZ; z++) for (let x = firstX; x <= lastX; x++) cells.set(z * stride + x, [])
  }
  if (!cells.size) return undefined
  for (const geometry of ground) {
    const positions = geometry.getAttribute('position'), index = geometry.index!
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
      const x = (positions.getX(a) + positions.getX(b) + positions.getX(c)) / 3
      const z = (positions.getZ(a) + positions.getZ(b) + positions.getZ(c)) / 3
      cells.get(gridInterval(grid.z, z) * stride + gridInterval(grid.x, x))?.push({ positions, a, b, c })
    }
  }
  return { grid, cells, terrain, outline }
}

function buildSampledGround(group: THREE.Group, view: WorldViewV2, ground: TerrainRegion[], water: TerrainRegion[],
  terrain: TerrainProviderV2, grid: TerrainGrid, pack: ThreeThemePack, tracker: ResourceTracker, mode: SurfaceTextureMode) {
  const { minX, maxX, minZ, maxZ } = terrain.getBounds()
  if (minX >= maxX || minZ >= maxZ) return
  const bounds: PlanRing = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]
  const footprint = view.rooms.map(room => [planRing(room.polygonMm)]).filter(([ring]) => ring.length >= 3)
  const datum = view.floor.elevationMm / 1000
  const geometries: THREE.BufferGeometry[] = []
  const heightAt = (x: number, z: number) => {
    recordStageEdge(grid, x, z)
    return terrain.getGroundHeightAt(x, z)
  }
  function addSurface(polygons: clipping.MultiPolygon, area?: TerrainAreaV2) {
    if (!polygons.length) return
    const triple = pack.getSurfaceMaterial(THREE, area?.material ?? 'ground-grass')
    const surface = sampledMesh(heightAt, triple.repeatMeters)
    // Constrain triangles to room outlines so even a small, rotated floor stays flat right up to its walls.
    const pieces: clipping.MultiPolygon = []
    let outside = polygons
    for (const room of footprint) {
      const inside = clipping.intersection(outside, room)
      if (inside.length) {
        pieces.push(...inside)
        outside = clipping.difference(outside, room)
      }
      if (!outside.length) break
    }
    for (const piece of [...pieces, ...outside]) {
      const { points, indices } = triangulate(piece.map(openRing))
      if (water.length) for (const point of points) grid.boundaryPoints.push(point)
      for (let i = 0; i < indices.length; i += 3) {
        const triangle = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]]
        for (const row of gridStrips(triangle, 1, grid.z)) {
          for (const cell of gridStrips(row, 0, grid.x)) {
            // Earcut triangles wind counterclockwise in plan, clockwise when viewed from above in Three.
            const first = surface.vertex(...cell[0])
            for (let j = 2; j < cell.length; j++) surface.indices.push(first, surface.vertex(...cell[j]), surface.vertex(...cell[j - 1]))
          }
        }
      }
    }
    const geometry = tracker.trackGeometry(surface.geometry())
    geometries.push(geometry)
    const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
    const colors: number[] = []
    for (let i = 0; i < position.count; i++) {
      const ridge = THREE.MathUtils.smoothstep(position.getY(i) - datum, -2, 4)
      const slope = THREE.MathUtils.clamp(1 - normal.getY(i), 0, 1)
      colors.push(0.95 + ridge * 0.09 - slope * 0.06, 0.94 + ridge * 0.11 - slope * 0.19, 0.93 + ridge * 0.08 - slope * 0.20)
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    const material = texturedSurfaceMaterial(triple, tracker, view, area?.textureAssetId, mode, [3, 3], 0.5)
    material.vertexColors = true
    const mesh = addMesh(group, 'terrain-ground', geometry, material)
    mesh.castShadow = false
    if (area) mesh.userData.terrainId = area.id
  }
  // Paint only the winning area at a point. Equal-height paint never needs a Z offset.
  let remaining: clipping.MultiPolygon = [[bounds]]
  if (water.length) remaining = clipping.difference(remaining, ...water.map(({ ring }) => [ring]))
  const outline = remaining
  for (const { area, ring } of ground.toSorted((a, b) => b.area.priority - a.area.priority || b.area.elevationMm - a.area.elevationMm)) {
    if (!remaining.length) break
    const visible = clipping.intersection(remaining, [ring])
    if (visible.length) {
      addSurface(visible, area)
      remaining = clipping.difference(remaining, [ring])
    }
  }
  addSurface(remaining)
  return roadGroundFacets(view, grid, geometries, terrain, outline)
}

function stageEdges(grid: TerrainGrid) {
  const sorted = (stations: Set<number>) => [...stations].sort((a, b) => a - b)
  return { north: sorted(grid.north), east: sorted(grid.east), south: sorted(grid.south), west: sorted(grid.west) }
}

type StageEdges = ReturnType<typeof stageEdges>

function addPerimeterSkirt(group: THREE.Group, edges: StageEdges, terrain: TerrainProviderV2, top: number,
  material: THREE.Material, repeat: [number, number] | undefined, tracker: ResourceTracker): void {
  const { north, east, south, west } = edges
  const perimeter: PlanRing = [
    ...north.slice(0, -1).map((x): PlanPoint => [x, east[0]]), ...east.slice(0, -1).map((z): PlanPoint => [north.at(-1)!, z]),
    ...south.toReversed().slice(0, -1).map((x): PlanPoint => [x, east.at(-1)!]), ...west.toReversed().slice(0, -1).map((z): PlanPoint => [north[0], z]),
  ]
  const strip = ringStrip(perimeter, perimeter, top - 0.004, terrain.getGroundHeightAt, repeat)
  addMesh(group, 'ground-skirt', tracker.trackGeometry(strip), material)
}

function countrysideNoise(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z)
  const hash = (i: number, j: number) => {
    const seed = Math.imul(i, 0x1f1f1f1f) ^ Math.imul(j, 0x6c8e9cf5)
    const mixed = Math.imul(seed ^ seed >>> 16, 0x45d9f3b)
    return ((mixed ^ mixed >>> 16) >>> 0) / 0xffffffff
  }
  const u = THREE.MathUtils.smoothstep(x - ix, 0, 1), v = THREE.MathUtils.smoothstep(z - iz, 0, 1)
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(hash(ix, iz), hash(ix + 1, iz), u),
    THREE.MathUtils.lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), u), v)
}

function surfaceSwatch(surface: MaterialTriple<THREE.Texture>): THREE.Color {
  const color = new THREE.Color(surface.color)
  // Textured packs use white PBR multipliers. Downsample their albedo to recover the actual palette.
  if (!(surface.map instanceof THREE.CanvasTexture) || typeof document === 'undefined') return color
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')
  if (ctx) {
    try {
      ctx.drawImage(surface.map.image, 0, 0, 1, 1)
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
      color.multiply(new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace))
    } catch { /* A pack can supply an image that cannot be read back. Its material tint still applies. */ }
  }
  return color
}

function addDistantLandscape(group: THREE.Group, view: WorldViewV2, regions: TerrainRegion[], edges: StageEdges,
  terrain: TerrainProviderV2, pack: ThreeThemePack, tracker: ResourceTracker): void {
  const { north, east, south, west } = edges
  const minX = north[0], maxX = north.at(-1)!, minZ = west[0], maxZ = west.at(-1)!
  const dominant = regions.toSorted((a, b) => Math.abs(ringArea(b.ring)) - Math.abs(ringArea(a.ring)))[0]?.area
  const baseMaterial = dominant?.material ?? 'ground-grass'
  const base = pack.getSurfaceMaterial(THREE, baseMaterial)
  const baseColor = surfaceSwatch(base)
  const { h, s, l } = baseColor.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace)
  const sand = h > 0.065 && h < 0.15 && s > 0.15 && l > 0.61
  const sea = pack.id === 'ocean-archipelago' || view.packId === 'ocean-archipelago' || dominant?.kind === 'water' || baseMaterial === 'water-stream' || sand
  const surface = sea ? pack.getSurfaceMaterial(THREE, 'water-stream') : base
  const albedo = sea ? surfaceSwatch(surface) : baseColor
  const reference = surface.map ? albedo : new THREE.Color(0xffffff)
  const grass = surfaceSwatch(pack.getSurfaceMaterial(THREE, 'ground-grass'))
  const rock = surfaceSwatch(pack.getSurfaceMaterial(THREE, 'ground-rock'))
  const loam = surfaceSwatch(pack.getSurfaceMaterial(THREE, 'ground-loam'))
  const lagoon = albedo.clone().lerp(new THREE.Color('#36b9b3'), 0.55)
  const horizon = new THREE.Color(pack.getAtmosphere(view.environment.timeOfDay, view.environment.weather).lighting.fogColor)
  const datum = view.floor.elevationMm / 1000
  const seaLevel = dominant?.kind === 'water' ? dominant.elevationMm / 1000 : datum
  const colors: number[] = []
  const tint = new THREE.Color()
  const mesh = sampledMesh((x, z) => {
    const edgeX = THREE.MathUtils.clamp(x, minX, maxX), edgeZ = THREE.MathUtils.clamp(z, minZ, maxZ)
    const distance = Math.hypot(x - edgeX, z - edgeZ)
    const blend = THREE.MathUtils.smoothstep(distance, 0, 26)
    const roll = 0.74 * countrysideNoise(x / 16, z / 16) + 0.26 * countrysideNoise(x / 8 + 13, z / 8 - 7)
    const hill = sea ? seaLevel + (roll - 0.5) * 0.09 : datum + 1.5 + 4 * roll
    if (sea) tint.copy(lagoon).multiplyScalar(0.86 + 0.22 * roll)
    else tint.copy(grass).lerp(loam, 0.30 * (1 - roll)).lerp(rock, 0.22 * roll).multiplyScalar(0.94 + 0.14 * roll)
    tint.lerp(albedo, 1 - blend).lerp(horizon, 0.16 * THREE.MathUtils.smoothstep(distance, 14, 50))
    colors.push(tint.r / Math.max(0.001, reference.r), tint.g / Math.max(0.001, reference.g), tint.b / Math.max(0.001, reference.b))
    return THREE.MathUtils.lerp(terrain.getGroundHeightAt(edgeX, edgeZ), hill, blend)
  }, surface.repeatMeters)
  function patch(xs: number[], zs: number[]) {
    let previous: number[] = []
    for (const z of zs) {
      const row = xs.map(x => mesh.vertex(x, z))
      if (previous.length) for (let i = 1; i < xs.length; i++) {
        mesh.indices.push(previous[i - 1], row[i - 1], previous[i], previous[i], row[i - 1], row[i])
      }
      previous = row
    }
  }
  // Four strips use the exact playable edge stations. Four corner patches close the ring without stretching those strips.
  const apron = (start: number) => Array.from({ length: 25 }, (_, i) => start + i * 2)
  const left = apron(minX - 48), right = apron(maxX), back = apron(minZ - 48), front = apron(maxZ)
  patch(north, back)
  patch(south, front)
  patch(left, west)
  patch(right, east)
  for (const xs of [left, right]) for (const zs of [back, front]) patch(xs, zs)
  const geometry = tracker.trackGeometry(mesh.geometry())
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  const material = surfaceMaterial(surface, tracker)
  if (!surface.map) material.color.set(0xffffff)
  material.vertexColors = true
  material.transparent = false
  material.opacity = 1
  addMesh(group, 'distant-landscape', geometry, material).castShadow = false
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

function subdivideBank(outer: PlanRing, inner: PlanRing, grid: TerrainGrid): { outer: PlanRing; inner: PlanRing } {
  const shore: PlanRing = [], toe: PlanRing = []
  for (let i = 0; i < outer.length; i++) {
    const j = (i + 1) % outer.length
    const [x, z] = outer[i], dx = outer[j][0] - x, dz = outer[j][1] - z
    const cuts = new Set([0])
    const insert = (t: number) => { if (t > 0 && t < 1) cuts.add(t) }
    if (dx) for (const line of grid.x) insert((line - x) / dx)
    if (dz) for (const line of grid.z) insert((line - z) / dz)
    // Painted areas and room footprints can split a shore between grid lines, too.
    const length = Math.hypot(dx, dz)
    for (const [px, pz] of grid.boundaryPoints) {
      if (Math.abs((px - x) * dz - (pz - z) * dx) <= 1e-8 * length) insert(((px - x) * dx + (pz - z) * dz) / (length * length))
    }
    for (const t of [...cuts].sort((a, b) => a - b)) {
      const sx = Math.fround(x + dx * t), sz = Math.fround(z + dz * t)
      if (shore.at(-1)?.[0] === sx && shore.at(-1)?.[1] === sz) continue
      shore.push([sx, sz])
      recordStageEdge(grid, sx, sz)
      toe.push([THREE.MathUtils.lerp(inner[i][0], inner[j][0], t), THREE.MathUtils.lerp(inner[i][1], inner[j][1], t)])
    }
  }
  return { outer: shore, inner: toe }
}

function addWater(
  group: THREE.Group, region: TerrainRegion, groundHeight: GroundHeight, datum: number,
  pack: ThreeThemePack, tracker: ResourceTracker, grid?: TerrainGrid,
): (elapsedSec: number) => void {
  const { area } = region
  const level = area.elevationMm / 1000
  const surfaceY = grid ? level : level + 0.16
  const bankFoot = grid ? level - 0.10 : level
  const bedY = level - 0.18
  const shoreY = (x: number, z: number) => groundHeight(x, z) ?? datum
  const bankY = (x: number, z: number) => Math.max(grid ? surfaceY : surfaceY + 0.015, shoreY(x, z))
  const inset = insetBank(region.ring, THREE.MathUtils.clamp((datum - level) * 0.68, 0.12, 0.34))
  const { outer: ring, inner } = grid ? subdivideBank(region.ring, inset, grid) : { outer: region.ring, inner: inset }
  const waterline: PlanRing = inner.map(([x, z], i) => {
    const [outerX, outerZ] = ring[i]
    const t = (surfaceY - bankFoot) / (bankY(outerX, outerZ) - bankFoot)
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
  addMesh(water, 'riverbed-edge', ringStrip(inner, inner, bedY, bankFoot, riverbed.repeatMeters), bed)
  addMesh(water, 'sloped-riverbank', ringStrip(inner, ring, bankFoot, bankY, banks.repeatMeters), earth)
  if (grid && ring.some(([x, z]) => shoreY(x, z) < surfaceY)) {
    addMesh(water, 'riverbank-outer-face', tracker.trackGeometry(ringStrip(ring, ring, shoreY, bankY, banks.repeatMeters)), earth)
  }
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

type RoadGround = NonNullable<ReturnType<typeof roadGroundFacets>>

function drapedRoadGeometry(curve: THREE.CurvePath<THREE.Vector2>, width: number, clearance: number, ground: RoadGround,
  spacing: number, repeat: [number, number] = [1, 1]): THREE.BufferGeometry {
  const { grid, cells, terrain } = ground
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  const vertices = new Map<string, number>()
  const length = curve.getLength()
  const count = THREE.MathUtils.clamp(Math.ceil(length / spacing), 2, 2048)
  const section = (distance: number): PlanRing => {
    const point = atDistance(curve, distance), across = acrossPath(curve, distance).multiplyScalar(width / 2)
    return [[point.x + across.x, point.y + across.y], [point.x - across.x, point.y - across.y]]
  }
  let start = section(0)
  for (let i = 1; i <= count; i++) {
    const from = length * (i - 1) / count, to = length * i / count
    const end = section(to)
    const quad = [start[0], end[0], end[1], start[1]]
    const xs = quad.map(p => p[0]), zs = quad.map(p => p[1])
    const x0 = gridInterval(grid.x, Math.min(...xs)), x1 = gridInterval(grid.x, Math.max(...xs))
    const z0 = gridInterval(grid.z, Math.min(...zs)), z1 = gridInterval(grid.z, Math.max(...zs))
    // Project the ribbon onto the very same triangles as the ground, including every ridge crossing.
    const acrossX = (start[1][0] - start[0][0] + end[1][0] - end[0][0]) / 2
    const acrossZ = (start[1][1] - start[0][1] + end[1][1] - end[0][1]) / 2
    const advanceX = (end[0][0] + end[1][0] - start[0][0] - start[1][0]) / 2
    const advanceZ = (end[0][1] + end[1][1] - start[0][1] - start[1][1]) / 2
    const determinant = acrossX * advanceZ - acrossZ * advanceX
    const centerX = (start[0][0] + start[1][0]) / 2, centerZ = (start[0][1] + start[1][1]) / 2
    const emit = (polygon: PlanRing, height: (x: number, z: number) => number) => {
      if (ringArea(polygon) > 0) polygon.reverse()
      const face = polygon.map(([px, pz]) => {
        const x = Math.fround(px), z = Math.fround(pz), y = Math.fround(height(px, pz) + clearance)
        const key = `${x},${y},${z}`
        const existing = vertices.get(key)
        if (existing !== undefined) return existing
        const progress = determinant ? THREE.MathUtils.clamp(((z - centerZ) * acrossX - (x - centerX) * acrossZ) / determinant, 0, 1) : 0
        const cross = determinant ? ((x - centerX) * advanceZ - (z - centerZ) * advanceX) / determinant + 0.5 : 0.5
        uvs.push(THREE.MathUtils.lerp(from, to, progress) / repeat[0], width * cross / repeat[1])
        const index = positions.length / 3
        vertices.set(key, index)
        positions.push(x, y, z)
        return index
      })
      for (let j = 2; j < face.length; j++) indices.push(face[0], face[j - 1], face[j])
    }
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      for (const { positions: p, a, b, c } of cells.get(z * grid.x.length + x) ?? []) {
        const pa: PlanPoint = [p.getX(a), p.getZ(a)], pb: PlanPoint = [p.getX(b), p.getZ(b)], pc: PlanPoint = [p.getX(c), p.getZ(c)]
        for (const polygon of clipping.intersection([quad], [[pa, pb, pc]])) {
          const outline = openRing(polygon[0])
          emit(outline, (sx, sz) => triangleHeight(sx, sz, pa, pb, pc, p.getY(a), p.getY(b), p.getY(c)) ?? terrain.getGroundHeightAt(sx, sz))
        }
      }
    }
    // Water and off-map stretches have no ground triangles. Keep those portions on the provider surface.
    for (const piece of clipping.difference([quad], ground.outline)) {
      const { points, indices } = triangulate(piece.map(openRing))
      for (let j = 0; j < indices.length; j += 3) emit([points[indices[j]], points[indices[j + 1]], points[indices[j + 2]]], terrain.getGroundHeightAt)
    }
    start = end
  }
  return meshGeometry(positions, uvs, indices)
}

function buildRoad(
  group: THREE.Group, path: PathV2, curve: THREE.CurvePath<THREE.Vector2>, groundHeight: GroundHeight,
  pack: ThreeThemePack, tracker: ResourceTracker, groundFacets?: RoadGround, spacing = 0.23,
): void {
  const width = path.widthMm / 1000
  const datum = path.elevationMm / 1000
  const groundAt = (distance: number) => {
    const { x, y } = atDistance(curve, distance)
    return Math.max(datum, groundHeight(x, y) ?? datum) + 0.016
  }
  const triple = pack.getSurfaceMaterial(THREE, path.material)
  const material = surfaceMaterial(triple, tracker)
  const geometry = (span: number, lift: number) => groundFacets ? tracker.trackGeometry(drapedRoadGeometry(curve, span, lift, groundFacets, spacing, triple.repeatMeters))
    : ribbonGeometry(curve, 0, curve.getLength(), () => span, distance => groundAt(distance) - (0.016 - lift), triple.repeatMeters)
  const road = addMesh(group, 'road-ribbon', geometry(width, 0.016), material)
  road.userData.pathId = path.id
  road.castShadow = false
  const edge = tracker.trackMaterial(material.clone())
  edge.color.multiplyScalar(0.75)
  const frame = addMesh(group, 'road-soft-edges', geometry(width + 0.086, 0.008), edge)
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
  includePlinth = true, terrainProvider?: TerrainProviderV2,
): TerrainScene {
  const group = new THREE.Group()
  group.name = 'terrain'
  const stageMode = view.environment.stageMode ?? 'plinth'
  const sculpted = hasNonZeroHeightfield(view.floor.heightfield)
  const sampled = sculpted || (includePlinth && stageMode === 'landscape')
    ? terrainProvider ?? createTerrainProvider(view) : undefined
  const datum = view.floor.elevationMm / 1000
  const regions = view.terrainAreas.toSorted((a, b) => a.priority - b.priority).flatMap(area => {
    const ring = planRing(area.polygonMm)
    return ring.length >= 3 ? [{ area, ring, y: area.elevationMm / 1000 + area.priority * 0.002 }] : []
  })
  const ground = regions.filter(region => region.area.kind === 'ground')
  const water = regions.filter(region => region.area.kind === 'water')
  const patches: GroundPatch[] = []
  const groundHeight: GroundHeight = sampled?.getGroundHeightAt ?? ((x, z) => {
    let height: number | undefined
    for (const patch of patches) {
      const y = patchHeight(patch, x, z)
      if (y !== undefined) height = Math.max(height ?? -Infinity, y)
    }
    return height
  })
  const pierBottom = Math.min(datum - 0.8, ...water.map(({ area }) => area.elevationMm / 1000 - 0.18))
  const lowestSampleMm = view.floor.heightfield?.rleMm.reduce((low, value, i) => i % 2 ? Math.min(low, value) : low, 0) ?? 0
  const plinthTop = Math.min(datum + lowestSampleMm / 1000, ...ground.map(region => region.y), ...water.map(({ area }) => area.elevationMm / 1000 - 0.18),
    ...view.rooms.map(room => room.elevationMm / 1000), ...view.walls.map(wall => wall.elevationMm / 1000),
    ...view.paths.map(path => path.kind === 'bridge' ? pierBottom : Math.min(path.elevationMm,
      path.fromElevationMm ?? path.elevationMm, path.toElevationMm ?? path.elevationMm) / 1000))
  if (includePlinth && stageMode === 'plinth') addPlinth(group, view, plinthTop, pack, tracker)
  const holes = water.map(({ ring }) => [ring])
  const soil = pack.getSurfaceMaterial(THREE, 'ground-loam')
  const earth = surfaceMaterial(soil, tracker)
  earth.side = THREE.DoubleSide
  const animateWater: ((elapsedSec: number) => void)[] = []

  const grid = sampled && terrainGrid(view, sampled.getBounds())
  let roadSurface: RoadGround | undefined
  if (sampled && grid) {
    roadSurface = buildSampledGround(group, view, ground, water, sampled, grid, pack, tracker, surfaceTextureMode)
  } else {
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
  }
  for (const region of water) animateWater.push(addWater(group, region, groundHeight, datum, pack, tracker, grid))
  if (includePlinth && sampled && grid) {
    const edges = stageEdges(grid)
    if (stageMode === 'landscape') addDistantLandscape(group, view, regions, edges, sampled, pack, tracker)
    else addPerimeterSkirt(group, edges, sampled, plinthTop, earth, soil.repeatMeters, tracker)
  }
  for (const path of view.paths) {
    if (path.widthMm <= 0) continue
    if (path.kind === 'stairs' || path.kind === 'ramp') {
      buildInclinedPath(group, path, datum, pack, tracker)
      continue
    }
    const curve = roundedCenterline(path)
    if (!curve) continue
    if (path.kind === 'bridge') buildBridge(group, path, curve, groundHeight, pierBottom, pack, tracker)
    else buildRoad(group, path, curve, groundHeight, pack, tracker, roadSurface, Math.min(0.23, (view.floor.heightfield?.cellSizeMm ?? 1000) / 2000))
  }
  tracker.trackObject(group)
  return { group, animate: elapsedSec => animateWater.forEach(animate => animate(elapsedSec)) }
}
