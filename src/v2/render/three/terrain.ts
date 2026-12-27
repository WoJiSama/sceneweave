import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { effectiveFluidBridgeProfile, measureFluidBridgeDeckMm, measurePathDeckMm, pointInResolvedMask, pointInWaterPolygon } from '@sceneweave/core'
import type { BoundsMm, DerivedJunctionV2, EnclosureV2, RenderFeatures, MaterialTriple, PathSectionMm, PathV2, TerrainAreaV2, WorldViewV2 } from '@sceneweave/core'
import { compileColliders, createNaturalField, createTerrainProvider, geologyForView, getFluidSurfaceElevationMm, hasNonZeroHeightfield, hasSpatialGround,
  propContactChanges, terrainGrid as sculptGrid, townPavingMm, usesNaturalSurfaceColor,
  type NaturalSample, type RoofShelter, type TerrainBoundsM, type TerrainProviderV2, type rainField } from '@sceneweave/terrain'
import {
  addBeam, addBox, addMesh, footprintRing, meshGeometry, offsetRing, openRing, pointInRing, resolveSurfaceAssetMaterial,
  ringArea, ringStrip, surfaceGeometry, surfaceMaterial, triangulate,
} from './architecture.js'
import type { PlanPoint, PlanRing, ThreeThemePack } from './architecture.js'
import { nativeRailingSpans, resolveBridgeRailings, type BridgeDeck, type BridgeRailingCoverage, type BridgeRailPose } from './bridge-railings.js'
import type { SurfaceTextureMode } from './engine.js'
import type { EdgeEcologyMountResult } from './edge-foliage.js'
import { createFluidRendering } from './fluid.js'
import { mountGeologicalGround, type EdgeFinish } from './geology-render.js'
import { mountLandscape } from './geology-landscape.js'
import { configureFluidReflection } from './fluid-material.js'
import { buildRelationBridge } from './relation-bridge.js'
import { mountWaterfalls } from './waterfalls.js'
import { mountWaterfronts } from './waterfront.js'
import type { FluidMeshCache } from './fluid-mesh-cache.js'
import type { FluidDebugView } from './fluid-material.js'
import { createNaturalGround, type NaturalGround } from './natural-ground.js'
import { NaturalGrassRendering } from './natural-grass.js'
import { acrossPath, atDistance, bridgeWidthAt, roundedCenterline, type PathCurve } from './path-profile.js'
import { batchPathParts, batchPathPartSteps } from './path-batches.js'
import { nativePathShading, setSurfaceDetailFeatures } from './surface-detail.js'
import type { ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { matchRoadLandings, roadEdgeWidth, roadEndStations, roadLandings, type RoadJoin, type RoadJoins } from './road-landings.js'
import { roadTemplates, type RoadFacet, type RoadMeshCache } from './road-mesh-cache.js'
import { plannedLithologies, registerRockFinish, rockFinish, rockPaint, surfaceSwatch } from './rock-finish.js'
import { mountTerrainRocksSteps, rockPlanForView, rockSceneForView, rockSurfaceMesh, TerrainRockDetails } from './rock-mass-render.js'
import { gridCutter, gridInterval, rectangularGround, sampledGroundContactSteps } from './terrain-grid.js'
import { cancelBuild, finishBuild, type BuildSteps } from './build-steps.js'
import { type PackResolver } from './pack-context.js'
import { updateSurfaceNormals } from './surface-normals.js'

export type { FluidDebugView } from './fluid-material.js'

export interface TerrainScene {
  group: THREE.Group
  batchPaths?: () => void
  batchPathSteps?: () => BuildSteps<void>
  readonly sampled: boolean
  readonly plinth?: { base: THREE.Group; skirt: THREE.Mesh; top: number }
  bridgeRailPoses: ReadonlyMap<string, BridgeRailPose>
  readonly fluidSurfaces: readonly THREE.Mesh[]
  readonly fluidEffects: readonly THREE.Mesh[]
  readonly hasFluidRefraction: boolean
  readonly allowFluidReflection: boolean
  readonly grass?: NaturalGrassRendering
  readonly naturalPixels?: NaturalGround['pixels']
  readonly naturalResponse?: THREE.Vector3
  readonly edgeEcology?: EdgeEcologyMountResult
  readonly pendingDetails?: boolean
  readonly hasActiveDetailWorker?: boolean
  readonly pendingFluidDetails?: boolean
  applyRenderFeatures?(features: RenderFeatures): void
  advanceDetails?(synchronous?: boolean): boolean
  prepareGrass?(): void
  setFluidFeatures?(features: RenderFeatures, allowSampling?: boolean, globalWaterLevelMm?: number, enclosures?: readonly EnclosureV2[]): void
  patchPropContacts(before: WorldViewV2, next: WorldViewV2): BuildSteps<boolean>
  animate(elapsedSec: number, rain?: boolean): void
  setFluidRefraction(target?: THREE.WebGLRenderTarget, weight?: number): void
  setFluidSky(top: THREE.Color, horizon: THREE.Color, wind?: THREE.Vector2, atlas?: import('./environment-atlas.js').EnvironmentAtlas): void
  setFluidDebug(view: FluidDebugView): void
  setFluidDecorations(visible: boolean): void
  setFluidDetail(fraction: number): void
}

/** Retain the roof cover when the GM cuts away a storey. In world mode
 * the final shelter includes neighbouring roofs, rocks and sealed halls. */
export function setFluidShelter(...args: Parameters<typeof setFluidShelterSteps>) {
  finishBuild(setFluidShelterSteps(...args))
}

export function* setFluidShelterSteps(terrain: TerrainScene, shelter?: Pick<RoofShelter, 'contains'>,
  changedCover?: readonly THREE.Box3[]) {
  for (const water of terrain.fluidSurfaces) {
    if (changedCover && water.geometry.getAttribute('fluidOutdoor')) {
      if (!water.geometry.boundingBox) water.geometry.computeBoundingBox()
      if (!changedCover.some(box => box.intersectsBox(water.geometry.boundingBox!))) continue
    }
    const p = water.geometry.getAttribute('position')
    const previous = water.geometry.getAttribute('fluidOutdoor')
    const outside = previous?.array instanceof Uint8Array && previous.count === p.count ? previous.array : new Uint8Array(p.count)
    if (!shelter) outside.fill(1)
    else for (let i = 0; i < p.count; i++) {
      if (i && i % 512 === 0) yield
      outside[i] = shelter.contains(p.getX(i), p.getY(i), p.getZ(i)) ? 0 : 1
    }
    if (previous?.array === outside) previous.needsUpdate = true
    else water.geometry.setAttribute('fluidOutdoor', new THREE.BufferAttribute(outside, 1))
  }
}

interface TerrainRegion {
  area: TerrainAreaV2
  ring: PlanRing
  holes?: PlanRing[]
  y: number
}

function waterCut(region: TerrainRegion): PlanRing[] {
  return [region.ring, ...region.holes ?? []]
}

type GroundHeight = (x: number, z: number) => number | undefined

function* addPlinth(group: THREE.Group, view: WorldViewV2, top: number, pack: ThreeThemePack, tracker: ResourceTracker, outdoorSurface: boolean) {
  const margin = outdoorSurface || view.terrainAreas.length || view.paths.length || hasNonZeroHeightfield(view.floor.heightfield) ? 0 : 0.6
  const { x, y, width, height } = view.boundsMm
  const centerX = (x + width / 2) / 1000
  const centerZ = (y + height / 2) / 1000
  const spanX = Math.max(0.1, width / 1000) + margin * 2
  const spanZ = Math.max(0.1, height / 1000) + margin * 2
  const outdoor = margin === 0
  const finish = (color: string, roughness: number) => tracker.trackMaterial(new THREE.MeshStandardMaterial({ color, roughness }))
  const wood = outdoor ? pack.getSurfaceMaterial(THREE, 'wood-floor') : undefined
  // The first request for either outdoor finish can paint three procedural maps.
  if (wood) yield
  const material = outdoor ? surfaceMaterial(pack.getSurfaceMaterial(THREE, 'ground-loam'), tracker) : finish('#6a5646', 0.64)
  const walnut = wood ? surfaceMaterial(wood, tracker) : material
  const lip = wood ? surfaceMaterial(wood, tracker) : finish('#8f806e', 0.58)
  if (outdoor) {
    material.color.multiplyScalar(0.57)
    walnut.color.multiply(new THREE.Color('#755643'))
    lip.color.multiply(new THREE.Color('#a47857'))
  }
  // The lip is nearly coplanar with the ground in wide views.
  lip.polygonOffset = true
  lip.polygonOffsetFactor = 1
  lip.polygonOffsetUnits = 4

  const plinth = new THREE.Group()
  plinth.name = 'diorama-plinth'
  plinth.userData.plinth = true
  group.add(plinth)
  // Keep the plinth deck slightly below y = top so priority-0 ground planes never Z-fight with the plinth lip.
  const deck = top - 0.004
  const bodyDepth = outdoor ? 0.48 : 0.30
  const lipDepth = outdoor ? 0.07 : 0.045
  const trimDepth = outdoor ? 0.10 : 0.055
  const trimInset = outdoor ? 0 : 0.012
  addBox(plinth, 'plinth-body', [spanX - 0.016, bodyDepth, spanZ - 0.016],
    [centerX, deck - lipDepth - bodyDepth / 2, centerZ], material)
  addBox(plinth, 'plinth-upper-edge', [spanX, lipDepth, spanZ], [centerX, deck - lipDepth / 2, centerZ], lip)
  addBox(plinth, 'plinth-walnut-trim', [spanX - trimInset, trimDepth, spanZ - trimInset],
    [centerX, deck - lipDepth - bodyDepth - trimDepth / 2, centerZ], walnut)
  return plinth
}

// Retain every authored sample line, including a small or offset heightfield inside a much larger floor.
function gridAxis(min: number, max: number, origin: number, cell: number, count: number): number[] {
  const anchors = [min]
  for (let i = 0; i < count; i++) {
    const coordinate = (origin + i * cell) / 1000
    if (min < coordinate && coordinate < max) anchors.push(coordinate)
  }
  anchors.push(max)
  // The sculpt grid rounds its cell size up to whole millimetres. Use the
  // same precision here or e.g. 2540 mm vs 2539.0625 mm splits every cell.
  const spacing = Math.max(0.5, Math.ceil((max - min) * 1000 / 256) / 1000)
  const stations = [min]
  for (let i = 1; i < anchors.length; i++) {
    const start = anchors[i - 1], end = anchors[i]
    const steps = Math.max(1, Math.ceil((end - start) / spacing - 1e-9))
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
  return { x, z, north, south, west, east, boundaryPoints: [] as PlanRing, landEdgeHeights: new Map<string, number>() }
}

type TerrainGrid = ReturnType<typeof terrainGrid>

function recordStageEdge(grid: TerrainGrid, x: number, z: number, landHeight?: number): void {
  const north = z === Math.fround(grid.z[0]), south = z === Math.fround(grid.z.at(-1)!)
  const west = x === Math.fround(grid.x[0]), east = x === Math.fround(grid.x.at(-1)!)
  if (north) grid.north.add(x)
  if (south) grid.south.add(x)
  if (west) grid.west.add(z)
  if (east) grid.east.add(z)
  if (landHeight !== undefined && (north || south || west || east)) grid.landEdgeHeights.set(`${x},${z}`, landHeight)
}

function sampledMesh(heightAt: (x: number, z: number) => number, repeat: [number, number] = [1, 1], grid?: TerrainGrid) {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  const columns = new Map<number, Map<number, number>>()
  // Most vertices in a large cut floor are ordinary grid intersections.
  // Only off-grid cuts need a sparse map with a separate entry per point.
  const lookup = (axis: number[]) => new Map(axis.map((x, i) => [Math.fround(x), i]))
  const dense = grid && grid.x.length * grid.z.length <= 512 * 512 ? {
    x: lookup(grid.x), z: lookup(grid.z), width: grid.x.length,
    vertices: new Int32Array(grid.x.length * grid.z.length).fill(-1),
  } : undefined
  function vertex(x: number, z: number): number {
    // Weld and sample the actual Float32 coordinates that Three will draw.
    x = Math.fround(x)
    z = Math.fround(z)
    const index = positions.length / 3
    const i = dense?.x.get(x), j = dense?.z.get(z)
    if (dense && i !== undefined && j !== undefined) {
      const slot = j * dense.width + i
      if (dense.vertices[slot] >= 0) return dense.vertices[slot]
      dense.vertices[slot] = index
    } else {
      let column = columns.get(x)
      if (!column) columns.set(x, column = new Map())
      const existing = column.get(z)
      if (existing !== undefined) return existing
      column.set(z, index)
    }
    positions.push(x, heightAt(x, z), z)
    uvs.push(x / repeat[0], z / repeat[1])
    return index
  }
  return { vertex, indices, geometry: () => meshGeometry(positions, uvs, indices) }
}

interface GroundFacet {
  points: PlanRing
  height: (x: number, z: number) => number
}

function roadFacet(points: PlanRing, y0: number, y1: number, y2: number): RoadFacet | undefined {
  const [pa, pb, pc] = points, det = ringArea(points) * 2
  if (det >= 0) return
  const dyB = y1 - y0, dyC = y2 - y0
  const slopeX = (dyB * (pc[1] - pa[1]) - dyC * (pb[1] - pa[1])) / det
  const slopeZ = ((pb[0] - pa[0]) * dyC - (pc[0] - pa[0]) * dyB) / det
  return { points, y0, slopeX, slopeZ, height: (x, z) => y0 + (x - pa[0]) * slopeX + (z - pa[1]) * slopeZ }
}

// Bilinear samples can lie above or below their rendered triangle, especially around flattened rooms.
// Index only cells under roads so their contact points follow the actual drawn facets.
function roadGroundFacets(view: WorldViewV2, grid: TerrainGrid, ground: THREE.BufferGeometry[], terrain: TerrainProviderV2,
  outline: clipping.MultiPolygon, roadJoins: ReadonlyMap<PathV2, RoadJoins>) {
  const cells = new Map<number, RoadFacet[]>()
  const stride = grid.x.length
  for (const road of view.paths) {
    if (road.kind !== 'road' || road.widthMm <= 0) continue
    // Include the rounded bends and soft edges without indexing the whole bounding box of a winding road.
    const radius = road.widthMm / 1000 + 0.05
    const include = (ax: number, az: number, bx: number, bz: number) => {
      const x0 = gridInterval(grid.x, Math.min(ax, bx) - radius), x1 = gridInterval(grid.x, Math.max(ax, bx) + radius)
      const z0 = gridInterval(grid.z, Math.min(az, bz) - radius), z1 = gridInterval(grid.z, Math.max(az, bz) + radius)
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const key = z * stride + x
        if (!cells.has(key)) cells.set(key, [])
      }
    }
    for (let i = 1; i < road.centerlineMm.length; i++) {
      const a = road.centerlineMm[i - 1], b = road.centerlineMm[i]
      include(a.x / 1000, a.y / 1000, b.x / 1000, b.y / 1000)
    }
    const joins = roadJoins.get(road)
    const first = road.centerlineMm[0], last = road.centerlineMm.at(-1)
    if (first && joins?.[0]) include(first.x / 1000, first.y / 1000, joins[0].center.x, joins[0].center.y)
    if (last && joins?.[1]) include(last.x / 1000, last.y / 1000, joins[1].center.x, joins[1].center.y)
  }
  if (!cells.size) return undefined
  for (const geometry of ground) {
    const positions = geometry.getAttribute('position'), index = geometry.index!
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
      const x = (positions.getX(a) + positions.getX(b) + positions.getX(c)) / 3
      const z = (positions.getZ(a) + positions.getZ(b) + positions.getZ(c)) / 3
      const cell = cells.get(gridInterval(grid.z, z) * stride + gridInterval(grid.x, x))
      if (!cell) continue
      const points: PlanRing = [a, b, c].map(i => [positions.getX(i), positions.getZ(i)])
      const facet = roadFacet(points, positions.getY(a), positions.getY(b), positions.getY(c))
      if (facet) cell.push(facet)
    }
  }
  return { grid, cells, terrain, outline }
}

function groundMaterial(pack: ThreeThemePack, surface?: TerrainAreaV2 | PathV2) {
  const material = surface?.material ?? 'ground-grass'
  const town = surface?.townSurface ? pack.getTownGroundMaterial?.(THREE, material) : undefined
  return { triple: town ?? pack.getSurfaceMaterial(THREE, material), town: town !== undefined }
}

// Horizontal cuts depend on the grid and footprints, not the heights. Keep one
// CPU template per viewport, independent of its disposable GPU buffers.
interface GroundPlan {
  key: string
  outline: clipping.MultiPolygon
  boundary: PlanRing
  pieces: { areaId?: string; geometry: THREE.BufferGeometry }[]
}
export interface TerrainMeshCache {
  readonly fluid: FluidMeshCache
  roads?: RoadMeshCache
  readonly editable?: boolean
  ground?: GroundPlan
  rain?: { view: WorldViewV2; field: ReturnType<typeof rainField> }
}

// A small blank map can be sculpted from its very first frame. Restrict
// pre-tessellation to a single, full, flat rectangle. Complex plateaux keep
// their authored bevels and occlusion until the user actually changes relief.
function plainFloor(view: WorldViewV2) {
  const { x, y, width, height } = view.boundsMm
  const [area] = view.terrainAreas
  if (view.audience !== 'gm' || view.rooms.length || view.paths.length || view.terrainAreas.length !== 1 ||
    area.kind !== 'ground' || area.townSurface || area.priority || area.elevationMm !== view.floor.elevationMm ||
    area.polygonMm.length !== 4 || width * height > 4096e6) return false
  return area.polygonMm.every((p, i, ring) => (p.x === x || p.x === x + width) && (p.y === y || p.y === y + height)
    && (p.x === ring[(i + 1) % 4].x || p.y === ring[(i + 1) % 4].y))
}

function tintGround(geometry: THREE.BufferGeometry, datum: number, changed?: Uint8Array) {
  const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
  let color = geometry.getAttribute('color')
  if (!color) {
    color = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3)
    geometry.setAttribute('color', color)
  }
  for (let i = 0; i < position.count; i++) {
    if (changed && !changed[i]) continue
    const ridge = THREE.MathUtils.smoothstep(position.getY(i) - datum, -2, 4)
    const slope = THREE.MathUtils.clamp(1 - normal.getY(i), 0, 1)
    color.setXYZ(i, 0.95 + ridge * 0.09 - slope * 0.06, 0.94 + ridge * 0.11 - slope * 0.19, 0.93 + ridge * 0.08 - slope * 0.20)
  }
  color.needsUpdate = true
}

/** Present the new relief on the current clipped mesh immediately. Roads,
 * river beds and ground cover may require a subsequent terrain build. */
export function refitGround(terrain: TerrainScene, view: WorldViewV2, provider?: TerrainProviderV2, changes?: BoundsMm[]): void {
  if (hasSpatialGround(view)) return
  if (changes?.length === 0) return
  const bounds = changes?.[0]
  const minX = bounds ? Math.fround(bounds.x / 1000) : -Infinity
  const minZ = bounds ? Math.fround(bounds.y / 1000) : -Infinity
  const maxX = bounds ? Math.fround((bounds.x + bounds.width) / 1000) : Infinity
  const maxZ = bounds ? Math.fround((bounds.y + bounds.height) / 1000) : Infinity
  const land = view.terrainAreas.some(area => area.kind === 'water')
    ? createTerrainProvider({ ...view, paths: [], terrainAreas: view.terrainAreas.filter(area => area.kind === 'ground') })
    : provider ?? createTerrainProvider(view)
  if (terrain.plinth) {
    // Keep cuts visible below the former deck and close the outside edge.
    // The skirt is a ringStrip with alternating foot and surface vertices.
    const { base, top, skirt } = terrain.plinth
    const low = view.floor.heightfield?.rleMm.reduce((min, y, i) => i % 2 ? Math.min(min, y) : min, 0) ?? 0
    base.position.y = Math.min(0, (view.floor.elevationMm + low) / 1000 - top)
    const p = skirt.geometry.getAttribute('position')
    for (let i = 0; i < p.count; i += 2) {
      p.setY(i, top + base.position.y - 0.004)
      const x = p.getX(i + 1), z = p.getZ(i + 1)
      if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) p.setY(i + 1, land.getGroundHeightAt(x, z))
    }
    p.needsUpdate = true
    skirt.geometry.computeBoundingSphere()
  }
  for (const mesh of terrain.group.children) {
    if (!(mesh instanceof THREE.Mesh) || mesh.name !== 'terrain-ground') continue
    const geometry: THREE.BufferGeometry = mesh.geometry
    const p = geometry.getAttribute('position')
    let changed: Uint8Array | undefined
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i)
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue
      const y = Math.fround(land.getGroundHeightAt(x, z))
      if (y === p.getY(i)) continue
      p.setY(i, y)
      changed ??= new Uint8Array(p.count)
      changed[i] = 1
    }
    if (!changed) continue
    p.needsUpdate = true
    updateSurfaceNormals(geometry, changed)
    // updateSurfaceNormals marks the complete one-ring of the edited vertices.
    if (!mesh.userData.naturalSurface) tintGround(geometry, view.floor.elevationMm / 1000, changed)
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
  }
}

function terrainRegions(view: WorldViewV2) {
  const regions: TerrainRegion[] = view.terrainAreas.toSorted((a, b) => a.priority - b.priority).flatMap(area => {
    const ring = footprintRing(area.polygonMm)
    if (ringArea(ring) < 0) ring.reverse()
    return ring.length >= 3 ? [{ area, ring, y: area.elevationMm / 1000 + area.priority * 0.002 }] : []
  })
  const ground = regions.filter(region => region.area.kind === 'ground')
  const authoredWater = regions.filter(region => region.area.kind === 'water')
  const effective = view.derivedRelations?.waterRegions
  if (!effective) return { regions, ground, water: authoredWater }
  const sources = new Map(authoredWater.map(region => [region.area.id, region]))
  // Land needs the continuous outline rather than each source's internal cut.
  const water = effective.flatMap(region => {
    const source = sources.get(region.fragments[0]?.sourceId)
    if (!source) return []
    return region.polygons.map(polygon => ({ ...source, ring: footprintRing(polygon.outerMm),
      holes: polygon.holesMm.map(footprintRing) }))
  })
  return { regions, ground, water }
}

/** Only cut the horizontal mesh while the brush is active. No view objects,
 * lights or GPU resources are created. The actual stroke supplies elevations. */
export function* prepareSculptGrid(view: WorldViewV2, cache: TerrainMeshCache, pickPack: PackResolver) {
  if (view.audience !== 'gm' || view.privacyMasks.length) return
  const heightfield = sculptGrid({ boundsMm: view.boundsMm, heightfield: view.floor.heightfield })
  const { ground, water } = terrainRegions(view)
  const { x, y, width, height } = view.boundsMm
  const bounds = { minX: x / 1000, minZ: y / 1000, maxX: (x + width) / 1000, maxZ: (y + height) / 1000 }
  const grid = terrainGrid({ ...view, floor: { ...view.floor, heightfield } }, bounds)
  yield* cutGround(view, ground, water, grid, pickPack, cache)
}

function* cutGround(view: WorldViewV2, ground: TerrainRegion[], water: TerrainRegion[], grid: TerrainGrid,
  pickPack: PackResolver, cache?: TerrainMeshCache, draw?: {
    landHeight: TerrainProviderV2['getGroundHeightAt']
    addGround(geometry: THREE.BufferGeometry, area?: TerrainAreaV2): void
  }) {
  const minX = grid.x[0], maxX = grid.x.at(-1)!, minZ = grid.z[0], maxZ = grid.z.at(-1)!
  if (minX >= maxX || minZ >= maxZ) return
  const bounds: PlanRing = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]
  const footprint = view.rooms.map(room => [footprintRing(room.polygonMm)]).filter(([ring]) => ring.length >= 3)
  const roomBounds = footprint.map(([ring]) => ringBounds(ring))
  const natural = view.floor.nature && view.floor.nature.enabled !== false
  // Natural ground derives UVs from the full map bounds. Asking the pack
  // for a repeat distance here would generate an unused set of textures.
  const repeatFor = (area?: TerrainAreaV2) => natural && (!area || !area.textureAssetId && !area.surfaceAssetRef && usesNaturalSurfaceColor(area))
    ? undefined : groundMaterial(pickPack(area?.packId), area).triple.repeatMeters
  const key = cache && !view.privacyMasks.length ? JSON.stringify([view.sourceId, view.audience, view.floor.id, grid.x, grid.z,
    footprint, ground.map(({ area, ring }) => [area.id, pickPack(area.packId).id, ring, area.priority, area.elevationMm, repeatFor(area)]),
    water.map(waterCut), pickPack().id, repeatFor()]) : undefined
  const cached = cache?.ground
  const templates: GroundPlan['pieces'] = []
  const landHeight = draw?.landHeight ?? (() => 0)
  const heightAt = (x: number, z: number) => {
    const y = landHeight(x, z)
    recordStageEdge(grid, x, z, water.length ? y : undefined)
    return y
  }
  function* addSurface(polygons: clipping.MultiPolygon, area?: TerrainAreaV2) {
    if (!polygons.length) return
    const [outer] = polygons[0]
    if (!footprint.length && !water.length && polygons.length === 1 && polygons[0].length === 1 &&
      openRing(outer).length === 4 && bounds.every(([x, z]) => outer.some(p => p[0] === x && p[1] === z)) &&
      grid.x.every((x, i) => !i || Math.fround(x) > Math.fround(grid.x[i - 1])) &&
      grid.z.every((z, i) => !i || Math.fround(z) > Math.fround(grid.z[i - 1]))) {
      const geometry = yield* rectangularGround(grid.x, grid.z, landHeight, repeatFor(area))
      if (key) templates.push({ areaId: area?.id, geometry: draw ? geometry.clone() : geometry })
      yield
      draw?.addGround(geometry, area)
      return
    }
    const extent = polygons.map(([ring]) => ringBounds(ring))
    const broad = extent.some(box => (box.maxX - box.minX) * (box.maxZ - box.minZ) > (maxX - minX) * (maxZ - minZ) / 4)
    const surface = sampledMesh(heightAt, repeatFor(area), broad ? grid : undefined)
    const cut = gridCutter(grid.x, grid.z)
    // Constrain triangles to room outlines so even a small, rotated floor stays flat right up to its walls.
    const pieces: clipping.MultiPolygon = []
    let outside = polygons
    const cuts: clipping.MultiPolygon = []
    const boxes: TerrainBoundsM[] = []
    const subtract = () => {
      if (cuts.length) outside = clipping.difference(outside, ...cuts)
      cuts.length = boxes.length = 0
    }
    for (const [index, room] of footprint.entries()) {
      const bounds = roomBounds[index]
      if (!extent.some(box => overlap(box, bounds))) continue
      yield
      // Subtract disjoint rooms in one operation. Overlapping footprints
      // still consume the available surface in the original document order.
      if (boxes.length >= 64 || boxes.some(box => overlap(box, bounds))) subtract()
      if (!outside.length) break
      const inside = clipping.intersection(outside, room)
      if (inside.length) {
        pieces.push(...inside)
        cuts.push(room)
        boxes.push(bounds)
      }
    }
    subtract()
    let sliceStart = 0
    for (const piece of [...pieces, ...outside]) {
      yield
      const { points, indices } = triangulate(piece.map(openRing))
      if (water.length) for (const point of points) grid.boundaryPoints.push(point)
      for (let i = 0; i < indices.length; i += 3) {
        const triangle = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]]
        for (const row of cut.rows(triangle)) {
          if (surface.indices.length - sliceStart > 8192) {
            sliceStart = surface.indices.length
            yield
          }
          for (const cell of cut.cells(row)) {
            // Earcut triangles wind counterclockwise in plan, clockwise when viewed from above in Three.
            if (cell.length < 3) continue
            const ax = Math.fround(cell[0][0]), az = Math.fround(cell[0][1])
            let bx = Math.fround(cell[1][0]), bz = Math.fround(cell[1][1])
            let first: number | undefined, last: number | undefined
            for (let j = 2; j < cell.length; j++) {
              const cx = Math.fround(cell[j][0]), cz = Math.fround(cell[j][1])
              if ((bx - ax) * (cz - az) > (bz - az) * (cx - ax)) {
                first ??= surface.vertex(ax, az)
                const current = surface.vertex(cx, cz)
                surface.indices.push(first, current, last ?? surface.vertex(bx, bz))
                last = current
              } else last = undefined
              bx = cx
              bz = cz
            }
          }
        }
      }
    }
    if (!surface.indices.length) return
    yield
    const geometry = surface.geometry()
    if (key) templates.push({ areaId: area?.id, geometry: draw ? geometry.clone() : geometry })
    yield
    draw?.addGround(geometry, area)
  }
  let outline: clipping.MultiPolygon
  if (cached && cached.key === key) {
    if (!draw) return
    outline = cached.outline
    grid.boundaryPoints = cached.boundary.slice()
    const byId = new Map(ground.map(({ area }) => [area.id, area]))
    for (const piece of cached.pieces) {
      const geometry = piece.geometry.clone()
      const p = geometry.getAttribute('position')
      for (let i = 0; i < p.count; i++) {
        if (i % 4096 === 0) yield
        p.setY(i, heightAt(p.getX(i), p.getZ(i)))
      }
      yield
      updateSurfaceNormals(geometry)
      yield
      draw.addGround(geometry, piece.areaId === undefined ? undefined : byId.get(piece.areaId))
    }
  } else {
    // Paint only the winning area at a point. Equal-height paint never needs a Z offset.
    let remaining: clipping.MultiPolygon = [[bounds]]
    if (water.length) remaining = clipping.difference(remaining, ...water.map(waterCut))
    outline = remaining
    for (const { area, ring } of ground.toSorted((a, b) => b.area.priority - a.area.priority || b.area.elevationMm - a.area.elevationMm)) {
      if (!remaining.length) break
      const visible = clipping.intersection(remaining, [ring])
      if (visible.length) {
        yield* addSurface(visible, area)
        remaining = clipping.difference(remaining, [ring])
      }
    }
    yield* addSurface(remaining)
    if (cache && key) cache.ground = { key, outline, boundary: grid.boundaryPoints.slice(), pieces: templates }
  }
  return outline
}

function* buildSampledGround(group: THREE.Group, view: WorldViewV2, ground: TerrainRegion[], water: TerrainRegion[],
  terrain: TerrainProviderV2, grid: TerrainGrid, tracker: ResourceTracker, mode: SurfaceTextureMode,
  roadJoins: ReadonlyMap<PathV2, RoadJoins>, natural: NaturalGround | undefined, needGrassContact: boolean,
  landHeight: TerrainProviderV2['getGroundHeightAt'], cache: TerrainMeshCache | undefined, pickPack: PackResolver,
  lithologies: ReturnType<typeof plannedLithologies>) {
  const geometries: THREE.BufferGeometry[] = []
  const groundContacts = new Map<THREE.MeshStandardMaterial, boolean>()
  function addGround(geometry: THREE.BufferGeometry, area?: TerrainAreaV2) {
    tracker.trackGeometry(geometry)
    geometries.push(geometry)
    const automatic = !area || !area.townSurface && !area.textureAssetId && !area.surfaceAssetRef && usesNaturalSurfaceColor(area)
    const naturalMaterial = natural && automatic ? natural.apply(geometry) : undefined
    let material = naturalMaterial
    let repeat: [number, number] = [1, 1]
    if (!material) {
      const surface = groundMaterial(pickPack(area?.packId), area).triple
      repeat = surface.repeatMeters ?? repeat
      material = resolveSurfaceAssetMaterial(surface, area?.surfaceAssetRef, view, tracker, mode, area?.textureAssetId, [3, 3], 0.5,
        () => { if (material) rockFinish(material)?.refresh() })
      tintGround(geometry, view.floor.elevationMm / 1000)
      material.vertexColors = true
    }
    if (automatic) groundContacts.set(material, !!naturalMaterial)
    if (!rockFinish(material)) {
      const stoneColor = automatic && lithologies.size
        ? surfaceSwatch(pickPack(area?.packId).getSurfaceMaterial(THREE, 'ground-rock')) : undefined
      registerRockFinish({ material, repeat, stoneColor }, { ...rockPaint(area?.surfaceAssetRef, area, !automatic),
        planner: lithologies.get(area?.id ?? view.floor.id) })
    }
    const mesh = addMesh(group, 'terrain-ground', geometry, material)
    mesh.userData.rockRepeat = repeat
    mesh.castShadow = false
    if (naturalMaterial) mesh.userData.naturalSurface = true
    if (area) {
      mesh.userData.terrainId = area.id
      mesh.userData.pickTarget = { kind: 'terrainArea' as const, id: area.id }
    }
  }
  const outline = yield* cutGround(view, ground, water, grid, pickPack, cache, { landHeight, addGround })
  if (!outline) return
  yield
  return {
    road: roadGroundFacets(view, grid, geometries, terrain, outline, roadJoins),
    grass: needGrassContact ? () => sampledGroundContactSteps(grid.x, grid.z, geometries) : undefined,
    groundContacts,
  }
}

function stageEdges(grid: TerrainGrid) {
  const sorted = (stations: Set<number>) => [...stations].sort((a, b) => a - b)
  return { north: sorted(grid.north), east: sorted(grid.east), south: sorted(grid.south), west: sorted(grid.west) }
}

type StageEdges = ReturnType<typeof stageEdges>

function addPerimeterSkirt(group: THREE.Group, edges: StageEdges, heightAt: (x: number, z: number) => number, top: number,
  material: THREE.Material, repeat: [number, number] | undefined, tracker: ResourceTracker) {
  const { north, east, south, west } = edges
  const perimeter: PlanRing = [
    ...north.slice(0, -1).map((x): PlanPoint => [x, east[0]]), ...east.slice(0, -1).map((z): PlanPoint => [north.at(-1)!, z]),
    ...south.toReversed().slice(0, -1).map((x): PlanPoint => [x, east.at(-1)!]), ...west.toReversed().slice(0, -1).map((z): PlanPoint => [north[0], z]),
  ]
  const strip = ringStrip(perimeter, perimeter, top - 0.004, heightAt, repeat)
  return addMesh(group, 'ground-skirt', tracker.trackGeometry(strip), material)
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

interface LandscapeOutlet {
  axis: 0 | 1
  edge: number
  outward: number
  start: number
  end: number
  length: number
  slope: number
  level: number
  surface: THREE.Mesh
  stations: number[]
}

function landscapeOutlets(view: WorldViewV2, regions: TerrainRegion[], edges: StageEdges, fluid: ReturnType<typeof createFluidRendering>): LandscapeOutlet[] {
  const [minX, maxX] = [edges.north[0], edges.north.at(-1)!]
  const [minZ, maxZ] = [edges.west[0], edges.west.at(-1)!]
  const sides = [[0, minX, -1], [0, maxX, 1], [1, minZ, -1], [1, maxZ, 1]] as const
  const masks = view.audience === 'player' ? view.privacyMasks : []
  const maskRings = masks.map(mask => [footprintRing(mask.outerMm), ...mask.holesMm.map(footprintRing)])
  const regionsById = new Map(regions.map(region => [region.area.id, region]))
  const outlets: LandscapeOutlet[] = []
  for (const surface of fluid.surfaces) {
    const region = regionsById.get(surface.userData.fluidAreaId)
    const settings = region?.area.fluid
    if (!region || settings?.mode !== 'river' || settings.liquid !== 'water') continue
    const { ring } = region
    const position = surface.geometry.getAttribute('position')
    const flow = surface.geometry.getAttribute('fluidFlow')
    for (const [axis, edge, outward] of sides) {
      const lateral = 1 - axis
      const mouth: [number, number][] = []
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length]
        if (Math.fround(a[axis]) === edge && Math.fround(b[axis]) === edge) {
          mouth.push([Math.min(a[lateral], b[lateral]), Math.max(a[lateral], b[lateral])])
        }
      }
      mouth.sort(([a], [b]) => a - b)
      const runs: [number, number][] = []
      for (const [start, end] of mouth) {
        const previous = runs.at(-1)
        if (previous && start <= previous[1] + 0.00001) previous[1] = Math.max(end, previous[1])
        else runs.push([start, end])
      }
      const point = (across: number, distance = 0): PlanPoint => axis === 0 ? [edge + outward * distance, across] : [across, edge + outward * distance]
      for (const [start, end] of runs) {
        if (end - start < 0.4) continue
        const center = (start + end) * 0.5
        const alongRim = (i: number) => position.getComponent(i, lateral * 2)
        const acrossRim = (i: number) => position.getComponent(i, axis * 2)
        const cover = [point(start), point(end), point(end, -0.02), point(start, -0.02)]
        if (maskRings.some(mask => clipping.intersection([cover], mask).length)) continue
        const isCovered = ([x, z]: PlanPoint) => masks.some(mask => pointInResolvedMask(mask, { x: Math.round(x * 1000), y: Math.round(z * 1000) }))
        // An authored closed bank and any amount of masking keep the corresponding extension out of the scene.
        if (cover.some(isCovered) || [0.05, 0.5, 0.95].some(t => fluid.elevationAtOpening(...point(THREE.MathUtils.lerp(start, end, t))) === undefined)) continue
        const stations: number[] = []
        for (let i = 0; i < position.count; i++) {
          if (acrossRim(i) === edge && alongRim(i) >= Math.fround(start) && alongRim(i) <= Math.fround(end)) stations.push(i)
        }
        stations.sort((a, b) => alongRim(a) - alongRim(b))
        if (stations.length < 2) continue
        const middle = stations.reduce((near, i) => Math.abs(alongRim(i) - center) < Math.abs(alongRim(near) - center) ? i : near)
        const flowNormal = axis === 0 ? flow.getX(middle) : flow.getY(middle)
        const flowLateral = axis === 0 ? flow.getY(middle) : flow.getX(middle)
        const slope = Math.abs(flowNormal) > 0.2 ? THREE.MathUtils.clamp(flowLateral / flowNormal * outward, -0.52, 0.52) : 0
        outlets.push({ axis, edge, outward, start: alongRim(stations[0]), end: alongRim(stations.at(-1)!),
          length: THREE.MathUtils.clamp((end - start) * 2.65 + 6, 10, 20), slope, level: position.getY(middle), surface, stations })
      }
    }
  }
  return outlets
}

function outletCenter(outlet: LandscapeOutlet, distance: number): number {
  // Follow the existing current at the join and relax the sideways drift away from the map.
  return (outlet.start + outlet.end) * 0.5 + outlet.slope * distance * (1 - 0.56 * distance / outlet.length)
}

function outletHalfWidth(outlet: LandscapeOutlet, distance: number): number {
  return (outlet.end - outlet.start) * 0.5 * (1 - 0.46 * THREE.MathUtils.smoothstep(distance, 2, outlet.length))
}

function addLandscapeOutlet(parent: THREE.Mesh, outlet: LandscapeOutlet, tracker: ResourceTracker): THREE.Mesh {
  const { axis, edge, outward, surface, stations, length } = outlet
  const { position, uv, color, fluidControl, fluidFlow, fluidDecorationFlow } = surface.geometry.attributes
  const positions: number[] = [], indices: number[] = []
  const control: number[] = [], flow: number[] = [], decoration: number[] = [], colors: number[] = [], uvs: number[] = []
  const along = (i: number) => position.getComponent(i, (1 - axis) * 2)
  const stride = stations.length, center = outletCenter(outlet, 0), steps = Math.ceil(length / 1.5)
  for (let row = 0; row <= steps; row++) {
    const distance = length * (row / steps)
    const radius = outletHalfWidth(outlet, distance), centerAt = outletCenter(outlet, distance)
    const end = THREE.MathUtils.smoothstep(distance, length * 0.62, length)
    const away = THREE.MathUtils.smoothstep(distance, 0, 2)
    for (const i of stations) {
      const relative = THREE.MathUtils.clamp((along(i) - center) / outletHalfWidth(outlet, 0), -1, 1)
      const normal = edge + outward * distance, lateral = row === 0 ? along(i) : centerAt + relative * (radius + 0.48 * away)
      const current = fluidFlow.getComponent(i, axis)
      positions.push(axis === 0 ? normal : lateral, outlet.level, axis === 0 ? lateral : normal)
      uvs.push(uv.getX(i) + Math.sign(current * outward) * distance, uv.getY(i))
      const depth = THREE.MathUtils.lerp(fluidControl.getX(i), 0.38 * (1 - 0.88 * relative ** 2), away) * (1 - end)
      const bank = THREE.MathUtils.lerp(fluidControl.getZ(i), radius * (1 - Math.abs(relative)), away)
      control.push(depth, fluidControl.getY(i), bank, fluidControl.getW(i))
      flow.push(fluidFlow.getX(i), fluidFlow.getY(i), fluidFlow.getZ(i) * (1 - away), fluidFlow.getW(i) * (1 - away))
      decoration.push(fluidDecorationFlow.getX(i) * (1 - away), fluidDecorationFlow.getY(i) * (1 - away), fluidDecorationFlow.getZ(i) * (1 - away))
      colors.push(color.getX(i), color.getY(i), color.getZ(i))
    }
    if (row) for (let col = 1; col < stride; col++) {
      const a = (row - 1) * stride + col - 1, b = a + stride
      indices.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }
  const geometry = tracker.trackGeometry(meshGeometry(positions, uvs, indices, true))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setAttribute('fluidControl', new THREE.Float32BufferAttribute(control, 4))
  geometry.setAttribute('fluidFlow', new THREE.Float32BufferAttribute(flow, 4))
  geometry.setAttribute('fluidDecorationFlow', new THREE.Float32BufferAttribute(decoration, 3))
  const mesh = addMesh(parent, 'distant-stream', geometry, surface.material)
  mesh.castShadow = false
  mesh.renderOrder = surface.renderOrder
  // Reuse a capture made for playable water without requesting one for the backdrop alone.
  mesh.userData.refractive = false
  mesh.onBeforeRender = surface.onBeforeRender
  mesh.raycast = () => {}
  return mesh
}

// Keep a single CPU copy with the last ground samples. A move in the interior
// usually leaves every station, coast color and river mouth unchanged.
const landscapeCache = new WeakMap<NonNullable<NaturalGround['pixels']>, { key: string; geometry: THREE.BufferGeometry }>()

function* addDistantLandscape(group: THREE.Group, view: WorldViewV2, regions: TerrainRegion[], edges: StageEdges,
  heightAt: (x: number, z: number) => number, pack: ThreeThemePack, tracker: ResourceTracker,
  natural: NaturalGround | undefined, fluid: ReturnType<typeof createFluidRendering>, previous?: NaturalGround['pixels']) {
  const { north, east, south, west } = edges
  const minX = north[0], maxX = north.at(-1)!, minZ = west[0], maxZ = west.at(-1)!
  const dominant = regions.toSorted((a, b) => Math.abs(ringArea(b.ring)) - Math.abs(ringArea(a.ring)))[0]?.area
  const baseMaterial = dominant?.material ?? 'ground-grass'
  const base = pack.getSurfaceMaterial(THREE, baseMaterial)
  const baseColor = surfaceSwatch(base)
  yield
  const { h, s, l } = baseColor.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace)
  const sand = h > 0.065 && h < 0.15 && s > 0.15 && l > 0.61
  const sea = pack.id === 'ocean-archipelago' || view.packId === 'ocean-archipelago' || dominant?.kind === 'water' || baseMaterial === 'water-stream' || sand
  const naturalLand = !sea && natural
  const surface = sea ? pack.getSurfaceMaterial(THREE, 'water-stream') : base
  const albedo = sea ? surfaceSwatch(surface) : baseColor
  const reference = surface.map && !naturalLand ? albedo : new THREE.Color(0xffffff)
  // Only the generic countryside blends these three tiles. Natural terrain
  // samples its own field and the ocean has a single continuous palette.
  const countryside = !sea && !naturalLand ? {
    grass: surfaceSwatch(pack.getSurfaceMaterial(THREE, 'ground-grass')),
    rock: surfaceSwatch(pack.getSurfaceMaterial(THREE, 'ground-rock')),
    loam: surfaceSwatch(pack.getSurfaceMaterial(THREE, 'ground-loam')),
  } : undefined
  yield
  const lagoon = albedo.clone().lerp(new THREE.Color('#36b9b3'), 0.55)
  const horizon = new THREE.Color(pack.getAtmosphere(view.environment.timeOfDay, view.environment.weather).lighting.fogColor)
  const datum = view.floor.elevationMm / 1000
  const seaLevel = dominant?.kind === 'water' ? getFluidSurfaceElevationMm(view, dominant) / 1000 : datum
  const colors: number[] = []
  const tint = new THREE.Color()
  const coastColors = new Map<string, THREE.Color>()
  const outlets = naturalLand && fluid.surfaces.length ? landscapeOutlets(view, regions, edges, fluid) : []
  const landscapeField = naturalLand && createNaturalField({ ...view,
    floor: { ...view.floor, heightfield: undefined, nature: { ...naturalLand.settings, strokes: [] } },
    rooms: [], walls: [], terrainAreas: [], paths: [], props: [], privacyMasks: [],
  })
  const masks = view.audience === 'player' ? view.privacyMasks : []
  const pixels = naturalLand && view.audience === 'gm' && !view.privacyMasks.length && naturalLand.pixels
  const border = (x: number, z: number) => [heightAt(x, z), natural!.field.sample(Math.round(x * 1000), Math.round(z * 1000)).color]
  const signature = pixels && JSON.stringify([
    view.sourceId, view.floor.id, pack.id, datum, seaLevel, horizon.toArray(), surface.repeatMeters,
    { ...naturalLand.settings, strokes: [] }, edges,
    north.map(x => border(x, minZ)), south.map(x => border(x, maxZ)),
    west.map(z => border(minX, z)), east.map(z => border(maxX, z)),
    outlets.map(o => [o.axis, o.edge, o.outward, o.start, o.end, o.length, o.slope, o.level]),
  ])
  const cached = signature && previous && landscapeCache.get(previous)
  let landscapeSample: NaturalSample | undefined
  const mesh = sampledMesh((x, z) => {
    const edgeX = THREE.MathUtils.clamp(x, minX, maxX), edgeZ = THREE.MathUtils.clamp(z, minZ, maxZ)
    const distance = Math.hypot(x - edgeX, z - edgeZ)
    const blend = THREE.MathUtils.smoothstep(distance, 0, sea ? 26 : 24)
    const roll = 0.74 * countrysideNoise(x / 16, z / 16) + 0.26 * countrysideNoise(x / 8 + 13, z / 8 - 7)
    const hill = sea ? seaLevel + (roll - 0.5) * 0.09 : datum + 1.5 + 4 * roll
    if (naturalLand && landscapeField) {
      landscapeSample = landscapeField.sample(Math.round(x * 1000), Math.round(z * 1000), landscapeSample)
      tint.set(landscapeSample.color)
      const edgePoint = { x: Math.round(edgeX * 1000), y: Math.round(edgeZ * 1000) }
      if (distance < 4 && !masks.some(mask => pointInResolvedMask(mask, edgePoint))) {
        const key = `${edgeX},${edgeZ}`
        let color = coastColors.get(key)
        if (!color) {
          color = new THREE.Color(naturalLand.field.sample(edgePoint.x, edgePoint.y).color)
          coastColors.set(key, color)
        }
        tint.lerp(color, 1 - THREE.MathUtils.smoothstep(distance, 0, 4))
      }
      tint.multiplyScalar(1 + blend * (0.18 * roll - 0.055))
    } else {
      if (countryside) {
        tint.copy(countryside.grass).lerp(countryside.loam, 0.30 * (1 - roll)).lerp(countryside.rock, 0.22 * roll).multiplyScalar(0.94 + 0.14 * roll)
      } else tint.copy(lagoon).multiplyScalar(0.86 + 0.22 * roll)
      tint.lerp(albedo, 1 - blend)
    }
    const haze = sea ? 0.16 * THREE.MathUtils.smoothstep(distance, 14, 50) : 0.32 * THREE.MathUtils.smoothstep(distance, 8, 48)
    tint.lerp(horizon, haze)
    colors.push(tint.r / Math.max(0.001, reference.r), tint.g / Math.max(0.001, reference.g), tint.b / Math.max(0.001, reference.b))
    const edgeHeight = heightAt(edgeX, edgeZ)
    // Carry the playable land edge into the hills. At sea the next row must
    // already be level so a riverbed cannot cut a trench across the ocean.
    const foot = sea ? THREE.MathUtils.lerp(edgeHeight, seaLevel, THREE.MathUtils.smoothstep(distance, 0, 2)) : edgeHeight
    let height = THREE.MathUtils.lerp(foot, hill, blend)
    for (const outlet of outlets) {
      const along = ((outlet.axis === 0 ? x : z) - outlet.edge) * outlet.outward
      if (along <= 0 || along >= outlet.length) continue
      const across = Math.abs((outlet.axis === 0 ? z : x) - outletCenter(outlet, along))
      const half = outletHalfWidth(outlet, along)
      const shoulder = 1 - THREE.MathUtils.smoothstep(across, half + 0.35, half + 1.4)
      if (shoulder <= 0) continue
      const bank = THREE.MathUtils.smoothstep(across, half * 0.43, half + 0.12)
      const bankHeight = Math.max(outlet.level + 0.22, height)
      const bed = THREE.MathUtils.lerp(outlet.level - 0.43, bankHeight, bank)
      const end = THREE.MathUtils.smoothstep(along, outlet.length * 0.60, outlet.length * 0.94)
      height = THREE.MathUtils.lerp(height, THREE.MathUtils.lerp(bed, bankHeight, end), shoulder)
    }
    return height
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
  function apron(edge: number, axis: 0 | 1, outward: -1 | 1): number[] {
    const reach = outlets.reduce((max, outlet) => outlet.axis === axis && outlet.outward === outward ? Math.max(max, outlet.length) : max, 0)
    const dense = 2 * Math.ceil(reach / 2)
    const stations: number[] = []
    // A one-metre skirt near outlets resolves the meeting contour without refining the distant hills.
    for (let d = 0; d <= 48; d += d < dense ? 1 : 2) stations.push(edge + d * outward)
    return outward < 0 ? stations.reverse() : stations
  }
  const left = apron(minX, 0, -1), right = apron(maxX, 0, 1), back = apron(minZ, 1, -1), front = apron(maxZ, 1, 1)
  let geometry: THREE.BufferGeometry
  if (pixels && cached && cached.key === signature) {
    geometry = tracker.trackGeometry(cached.geometry.clone())
    landscapeCache.set(pixels, cached)
  } else {
    patch(north, back)
    yield
    patch(south, front)
    yield
    patch(left, west)
    yield
    patch(right, east)
    yield
    for (const xs of [left, right]) for (const zs of [back, front]) patch(xs, zs)
    geometry = tracker.trackGeometry(mesh.geometry())
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    if (pixels && signature) landscapeCache.set(pixels, { key: signature, geometry: geometry.clone() })
  }
  const material = naturalLand ? tracker.trackMaterial(new THREE.MeshStandardMaterial({ roughness: 0.93 })) : surfaceMaterial(surface, tracker)
  if (!surface.map) material.color.set(0xffffff)
  material.vertexColors = true
  material.transparent = false
  material.opacity = 1
  const landscape = addMesh(group, 'distant-landscape', geometry, material)
  landscape.castShadow = false
  if (naturalLand) landscape.userData.naturalSurface = true
  for (const outlet of outlets) fluid.surfaces.push(addLandscapeOutlet(landscape, outlet, tracker))
}

function bankInsetAt(ring: PlanRing, width: number, holes: PlanRing[]): PlanRing | undefined {
  const inner = offsetRing(ring, -width), area = ringArea(ring), insetArea = ringArea(inner)
  if (Math.sign(area) !== Math.sign(insetArea) || Math.abs(insetArea) >= Math.abs(area)) return
  if (inner.some(([x, z], i) => {
    const j = (i + 1) % inner.length
    return (inner[j][0] - x) * (ring[j][0] - ring[i][0]) + (inner[j][1] - z) * (ring[j][1] - ring[i][1]) <= 0
  })) return
  const clipped = clipping.intersection([ring], [inner])
  if (clipped.length === 1 && clipped[0].length === 1 && Math.abs(Math.abs(ringArea(clipped[0][0])) - Math.abs(insetArea)) < 0.00001
    && holes.every(hole => !clipping.difference([hole], [inner]).length)) return inner
}

function insetBank(ring: PlanRing, width: number, holes: PlanRing[] = []): PlanRing {
  for (let inset = width; inset >= 0.00025; inset *= 0.5) {
    const inner = bankInsetAt(ring, inset, holes)
    if (inner) return inner
  }
  return ring
}

function ribbonGeometry(
  curve: PathCurve, start: number, end: number, widthAt: (distance: number) => number,
  yAt: (distance: number, offset: number) => number, repeat: [number, number] = [1, 1], thickness = 0,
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
    const leftY = yAt(distance, width / 2), rightY = yAt(distance, -width / 2)
    positions.push(left.x, leftY, left.y, right.x, rightY, right.y)
    uvs.push(distance / repeat[0], 0, distance / repeat[0], width / repeat[1])
    if (thickness > 0) {
      positions.push(left.x, leftY - thickness, left.y, right.x, rightY - thickness, right.y)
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

function turn(a: PlanPoint, b: PlanPoint, c: PlanPoint): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

// Clip a convex road section against the three half-planes of a clockwise ground facet.
function clipToGround(section: PlanRing, triangle: PlanRing): PlanRing {
  let result = section
  for (let i = 0; i < 3 && result.length >= 3; i++) {
    const a = triangle[i], b = triangle[(i + 1) % 3], inside: PlanRing = []
    let previous = result[result.length - 1], before = turn(a, b, previous)
    for (const point of result) {
      const side = turn(a, b, point)
      if (before * side < 0) {
        const t = before / (before - side)
        inside.push([THREE.MathUtils.lerp(previous[0], point[0], t), THREE.MathUtils.lerp(previous[1], point[1], t)])
      }
      if (side <= 0) inside.push(point)
      previous = point
      before = side
    }
    result = inside
  }
  return result
}

type RoadGround = NonNullable<ReturnType<typeof roadGroundFacets>>

interface RoadCrossSection {
  center: THREE.Vector2
  across: THREE.Vector2
  distance: number
  halfWidth: number
}

function roadCrossSections(curve: PathCurve, width: number, spacing: number, joins: RoadJoins, limit: number): RoadCrossSection[] {
  const length = curve.getLength(), halfWidth = width / 2
  const count = THREE.MathUtils.clamp(Math.ceil(length / spacing), 2, limit)
  const body = Array.from({ length: count + 1 }, (_, i): RoadCrossSection => {
    const distance = length * i / count
    return { center: atDistance(curve, distance), across: acrossPath(curve, distance), distance, halfWidth }
  })
  const cap = (end: RoadCrossSection, sign: number, join: RoadJoin | undefined): RoadCrossSection[] => {
    // The first and last curve pieces are straight along the authored end segments.
    const curveEnd = sign < 0 ? curve.curves[0] : curve.curves[curve.curves.length - 1]
    const tangent = curveEnd.getTangent(sign < 0 ? 0 : 1)
    end.across.set(-tangent.y, tangent.x)
    return roadEndStations(end.center, tangent, halfWidth, spacing, sign, join)
      .map(({ travel, ...section }) => ({ ...section, distance: end.distance + travel * sign }))
  }
  return [...cap(body[0], -1, joins[0]).reverse(), ...body, ...cap(body[body.length - 1], 1, joins[1])]
}

// A road crossing the lip of a cut can jump from its floor to the roof in
// one sample. Clip only affected strips against their actual support planes.
function roadAtCuts(view: WorldViewV2, path: PathV2) {
  const { surfaceHostFloorId: host, id, elevationMm } = view.floor
  if (!host && !view.escarpments?.length && !view.excavations?.some(c => c.terrainFloorId === id)) return
  if (path.spaceId && view.excavations?.some(c => c.id === path.spaceId)) return
  const geology = geologyForView(view)
  // Neighbouring strips and their two road edges revisit the same host
  // triangles. Keep both exposed planes and rejected buried floors local
  // to this path, since its datum and space determine the final height.
  const planes = new WeakMap<ReturnType<typeof geology.facetsIn>[number], GroundFacet | null>()
  return (quad: PlanRing) => {
    const { minX, minZ, maxX, maxZ } = ringBounds(quad)
    const faces = geology.facetsIn(host ?? id, { x: minX * 1000, y: minZ * 1000,
      width: (maxX - minX) * 1000, height: (maxZ - minZ) * 1000 })
    if (!faces.some(f => f.spaceId || f.cliffId)) return
    const facets: GroundFacet[] = []
    for (const face of faces) {
      const { a, b, c, kind, spaceId } = face
      if (kind !== 'excavation-floor' && kind !== 'ground') continue
      const cached = planes.get(face)
      if (cached !== undefined) {
        if (cached) facets.push(cached)
        continue
      }
      if (face.cliffId) {
        const p = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 }
        const support = geology.groundAt(id, p, path.spaceId, path.supportElevationMm)
        if (support === undefined || Math.abs(support - (a.elevationMm + b.elevationMm + c.elevationMm) / 3) > .001) {
          planes.set(face, null)
          continue
        }
      }
      if (kind === 'excavation-floor') {
        // Only exposed floors belong to the outside road. A buried floor has
        // its own space and must never receive a second copy of the road.
        const p = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 }
        if (geology.terrainSurfaceAt(host ?? id, p)?.spaceId !== spaceId) {
          planes.set(face, null)
          continue
        }
      }
      const plane = roadFacet([a, c, b].map(p => [p.x / 1000, p.y / 1000]),
        a.elevationMm / 1000, c.elevationMm / 1000, b.elevationMm / 1000)
      if (!plane) continue
      const facet: GroundFacet = { points: plane.points, height: (x, z) => host && !path.spaceId
        ? plane.height(x, z) + (path.elevationMm - elevationMm) / 1000 : Math.max(path.elevationMm / 1000, plane.height(x, z)) }
      planes.set(face, facet)
      facets.push(facet)
    }
    return facets
  }
}

function* roadGeometry(curve: PathCurve, width: number, clearance: number, joins: RoadJoins,
  flatHeight: (x: number, z: number) => number, spacing: number, repeat: [number, number] = [1, 1], ground?: RoadGround,
  feather = false, atCuts?: ReturnType<typeof roadAtCuts>,
  template?: ReturnType<NonNullable<ReturnType<typeof roadTemplates>>>): BuildSteps<THREE.BufferGeometry> {
  if (template?.geometry) return template.geometry
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  const edgeDistances = feather ? [] as number[] : undefined
  const vertices = new Map<string, number>()
  const stations = roadCrossSections(curve, width, spacing, joins, ground ? 2048 : 640)
  const firstDistance = stations[0].distance, lastDistance = stations[stations.length - 1].distance
  const section = ({ center, across, halfWidth }: RoadCrossSection, side: number): PlanPoint => {
    const offset = halfWidth * side
    return [center.x + across.x * offset, center.y + across.y * offset]
  }
  for (let i = 1; i < stations.length; i++) {
    if (i % 16 === 0) yield
    const start = stations[i - 1], end = stations[i]
    const quad = [section(start, 1), section(end, 1), section(end, -1), section(start, -1)]
    // A tight switchback can fold the inner side of a wide ribbon. Resolve only those exceptional sections.
    const sections = quad.every((p, j) => turn(p, quad[(j + 1) % 4], quad[(j + 2) % 4]) <= 0) ? [quad]
      : clipping.union([quad]).flatMap(polygon => {
        const { points, indices } = triangulate(polygon)
        const triangles: PlanRing[] = []
        for (let j = 0; j < indices.length; j += 3) triangles.push([points[indices[j]], points[indices[j + 2]], points[indices[j + 1]]])
        return triangles
      })
    const acrossX = -(start.across.x + end.across.x) * width / 2
    const acrossZ = -(start.across.y + end.across.y) * width / 2
    const advanceX = end.center.x - start.center.x
    const advanceZ = end.center.y - start.center.y
    const determinant = acrossX * advanceZ - acrossZ * advanceX
    const centerX = start.center.x, centerZ = start.center.y
    const emit = (polygon: PlanRing, height: (x: number, z: number) => number) => {
      if (ringArea(polygon) > 0) polygon.reverse()
      const face = polygon.map(([px, pz]) => {
        const x = Math.fround(px), z = Math.fround(pz), y = Math.fround(height(px, pz) + clearance)
        const key = `${x},${y},${z}`
        const existing = vertices.get(key)
        if (existing !== undefined) return existing
        const progress = determinant ? THREE.MathUtils.clamp(((z - centerZ) * acrossX - (x - centerX) * acrossZ) / determinant, 0, 1) : 0
        const cross = determinant ? ((x - centerX) * advanceZ - (z - centerZ) * advanceX) / determinant + 0.5 : 0.5
        const distance = THREE.MathUtils.lerp(start.distance, end.distance, progress)
        uvs.push(distance / repeat[0], width * THREE.MathUtils.clamp(cross, 0, 1) / repeat[1])
        if (edgeDistances) {
          const halfWidth = THREE.MathUtils.lerp(start.halfWidth, end.halfWidth, progress)
          const startCap = joins[0] ? Infinity : distance - firstDistance
          const endCap = joins[1] ? Infinity : lastDistance - distance
          edgeDistances.push(width * (cross - 0.5), halfWidth, Math.max(0, Math.min(startCap, endCap, 1)))
        }
        const index = positions.length / 3
        vertices.set(key, index)
        positions.push(x, y, z)
        return index
      })
      for (let j = 2; j < face.length; j++) indices.push(face[0], face[j - 1], face[j])
    }
    if (!ground) {
      const facets = atCuts?.(quad)
      if (!facets) for (const section of sections) emit(section, flatHeight)
      else for (const facet of facets) for (const section of sections) {
        const clipped = clipToGround(section, facet.points)
        if (clipped.length >= 3) emit(clipped, facet.height)
      }
      continue
    }
    const { grid, cells, terrain } = ground
    const xs = quad.map(p => p[0]), zs = quad.map(p => p[1])
    const x0 = gridInterval(grid.x, Math.min(...xs)), x1 = gridInterval(grid.x, Math.max(...xs))
    const z0 = gridInterval(grid.z, Math.min(...zs)), z1 = gridInterval(grid.z, Math.max(...zs))
    // Project the ribbon and its ends onto the very same triangles as the ground.
    let coveredArea = 0
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const cell = z * grid.x.length + x
      template?.visited?.add(cell)
      for (const facet of cells.get(cell) ?? []) for (const section of sections) {
        const clipped = clipToGround(section, facet.points)
        const area = Math.abs(ringArea(clipped))
        if (area > 0) {
          coveredArea += area
          emit(clipped, facet.height)
        }
      }
    }
    // Water and off-map stretches have no ground facets. Fully draped sections need no polygon boolean.
    const area = sections.reduce((sum, section) => sum + Math.abs(ringArea(section)), 0)
    if (coveredArea < area - 1e-10) {
      template = undefined
      for (const piece of clipping.difference([quad], ground.outline)) {
        const { points, indices } = triangulate(piece)
        for (let j = 0; j < indices.length; j += 3) emit([points[indices[j]], points[indices[j + 1]], points[indices[j + 2]]], terrain.getGroundHeightAt)
      }
    }
  }
  const geometry = meshGeometry(positions, uvs, indices, true)
  if (edgeDistances) geometry.setAttribute('naturalRoadEdge', new THREE.Float32BufferAttribute(edgeDistances, 3))
  template?.capture?.(geometry)
  return geometry
}

function tileInPlan(geometry: THREE.BufferGeometry, [tileX, tileZ]: [number, number] = [1, 1]): void {
  const position = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
  for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i) / tileX, position.getZ(i) / tileZ)
}

function pavingRing(ring: clipping.Ring): PlanRing {
  return openRing(ring.map(([x, y]): PlanPoint => [x / 1000, y / 1000]))
}

function buildTownPaving(group: THREE.Group, paving: NonNullable<ReturnType<typeof townPavingMm>>,
  footprint: clipping.MultiPolygon, datum: number, pickPack: PackResolver, tracker: ResourceTracker) {
  const top = datum + .016
  const materials = new Map<string, THREE.MeshStandardMaterial>()
  for (const [source, polygons] of paving.pieces) {
    if (!polygons.length) continue
    const pack = pickPack(source.packId)
    const key = JSON.stringify([pack.id, source.material])
    const { triple } = groundMaterial(pack, source)
    const material = materials.get(key) ?? surfaceMaterial(triple, tracker)
    materials.set(key, material)
    for (const polygon of polygons) {
      const geometry = surfaceGeometry(polygon.map(pavingRing), top, triple.repeatMeters)
      const road = source.kind === 'road'
      const mesh = addMesh(group, road ? 'road-ribbon' : 'terrain-ground', geometry, material)
      mesh.userData[road ? 'pathId' : 'terrainId'] = source.id
      mesh.userData.pickTarget = { kind: road ? 'path' : 'terrainArea', id: source.id }
      mesh.castShadow = false
    }
  }
  // Close only the outside of the cut. Interior boundaries between selectable
  // pieces have neither side walls nor a second deck below them.
  const edge = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: 0x776c60, roughness: .96 }))
  for (const polygon of footprint) for (const ring of polygon) {
    const mesh = addMesh(group, 'paving-edge', ringStrip(ring, ring, datum, top), edge)
    mesh.castShadow = false
  }
}

function* buildRoad(
  group: THREE.Group, path: PathV2, curve: PathCurve, groundHeight: GroundHeight, joins: RoadJoins,
  pack: ThreeThemePack, tracker: ResourceTracker, view: WorldViewV2, surfaceTextureMode: SurfaceTextureMode,
  groundFacets?: RoadGround, spacing = 0.23, natural?: NaturalGround, templates?: ReturnType<typeof roadTemplates>,
): BuildSteps<void> {
  const width = path.widthMm / 1000
  const datum = path.elevationMm / 1000
  const groundAt = view.floor.surfaceHostFloorId && !path.spaceId
    ? (x: number, z: number) => (groundHeight(x, z) ?? view.floor.elevationMm / 1000) + datum - view.floor.elevationMm / 1000
    : (x: number, z: number) => Math.max(datum, groundHeight(x, z) ?? datum)
  const { triple, town } = groundMaterial(pack, path)
  const material = path.surfaceAssetRef
    ? resolveSurfaceAssetMaterial(triple, path.surfaceAssetRef, view, tracker, surfaceTextureMode)
    : surfaceMaterial(triple, tracker)
  const atCuts = roadAtCuts(view, path)
  const geometry = (span: number, lift: number, feather = false) => roadGeometry(curve, span, lift, joins, groundAt, spacing,
    triple.repeatMeters, groundFacets, feather, atCuts,
    templates?.(JSON.stringify([path, span, lift, spacing, joins, triple.repeatMeters, feather])))
  natural?.featherRoad(material, width, !town && path.material === 'path-gravel')
  const deck = yield* geometry(width, 0.016, Boolean(natural))
  // Crossing ribbons need the same texture phase and orientation at a shared world point.
  if (town) tileInPlan(deck, triple.repeatMeters)
  const road = addMesh(group, 'road-ribbon', deck, material)
  road.userData.pathId = path.id
  road.userData.pickTarget = { kind: 'path' as const, id: path.id }
  road.castShadow = false
  const edgeWidth = width + roadEdgeWidth * 2
  yield
  const edgeGeometry = yield* geometry(edgeWidth, 0.008)
  if (town && !natural) tileInPlan(edgeGeometry, triple.repeatMeters)
  const edge = natural ? natural.apply(edgeGeometry, { width: edgeWidth, fade: roadEdgeWidth, tileWidth: triple.repeatMeters?.[1] ?? 1 })
    : tracker.trackMaterial(material.clone())
  if (!natural) edge.color.multiplyScalar(0.75)
  const frame = addMesh(group, 'road-soft-edges', edgeGeometry, edge)
  frame.userData.pathId = path.id
  frame.userData.pickTarget = { kind: 'path' as const, id: path.id }
  if (natural) frame.userData.naturalSurface = true
  frame.castShadow = false
}

function bridgeDeck(path: PathV2, curve: PathCurve, groundHeight: GroundHeight, isJetty = false, useSharedDeck = false): BridgeDeck {
  const width = path.widthMm / 1000
  const measured = useSharedDeck ? measureFluidBridgeDeckMm(path, point => {
    const y = groundHeight(point.x / 1000, point.y / 1000)
    return y === undefined ? undefined : y * 1000
  }, isJetty) : undefined
  if (measured) return {
    path, curve, width, length: measured.lengthMm / 1000,
    widthAt: distance => measured.widthAt(distance * 1000) / 1000,
    pointAt(distance, offset = 0, drop = 0) {
      const point = measured.pointAt(distance * 1000, offset * 1000, drop * 1000)
      return new THREE.Vector3(point.x / 1000, point.elevationMm / 1000, point.y / 1000)
    },
  }
  const length = curve.getLength()
  const pathY = path.elevationMm / 1000
  const approachLength = Math.min(0.9, length * 0.20)
  const widthAt = (distance: number) => bridgeWidthAt(width, length, distance)
  const landing = (distance: number) => {
    const center = atDistance(curve, distance), across = acrossPath(curve, distance)
    const at = (offset: number) => groundHeight(center.x + across.x * offset, center.y + across.y * offset)
    const ground = at(0) ?? pathY
    const half = widthAt(distance) / 2
    return { y: ground + 0.016, left: (at(half) ?? ground) - ground, right: (at(-half) ?? ground) - ground }
  }
  const start = landing(0), end = landing(length)
  const fromY = start.y, toY = end.y
  const jettyY = isJetty ? Math.max(fromY, toY, pathY + 0.016) : 0
  const rise = isJetty ? 0 : Math.max(Math.min(length * 0.072, 0.64), 0.17, pathY - Math.min(fromY, toY) + 0.12)
  const pointAt = (distance: number, offset = 0, drop = 0) => {
    const point = atDistance(curve, distance).addScaledVector(acrossPath(curve, distance), offset)
    if (isJetty) return new THREE.Vector3(point.x, jettyY - drop, point.y)
    const fromEnd = Math.min(distance, length - distance)
    const land = distance < length / 2 ? start : end
    // Let each ramp lip meet the bank across its width, then blend into the level cross section of the planks.
    const crossPitch = Math.max(0, 1 - fromEnd / approachLength) * THREE.MathUtils.lerp(land.right, land.left, offset / widthAt(distance) + 0.5)
    const y = THREE.MathUtils.lerp(fromY, toY, distance / length) + Math.sin(Math.PI * distance / length) * rise + crossPitch
    return new THREE.Vector3(point.x, y - drop, point.y)
  }
  return { path, curve, width, length, widthAt, pointAt }
}

const pathShade = new Map([
  // Keep the solid deck and end ramps on one finish, including the rain hook
  // installed on the approach, and keep the rail arch with its uprights.
  ['bridge-deck-plank', .098], ['bridge-solid-deck', .082], ['bridge-end-ramp', .082], ['stair-tread', .094],
  ['path-rail-post', -.055], ['bridge-rail-post-cap', .069], ['path-handrail', .069],
  ['bridge-rail-midrail', .089], ['bridge-railing-arch', .069], ['bridge-arch-upright', .069],
])

/** Leave the top finish untouched. The existing split edges put dark seams on
 * the risers, beam undersides and feet without new faces or material groups. */
function shadeNativePath(group: THREE.Group, path: PathV2) {
  if (path.surfaceAssetRef) return
  const direction = new THREE.Vector3()
  for (const mesh of group.children) {
    const amount = pathShade.get(mesh.name)
    if (!amount || !(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardMaterial)
      || mesh.material.transparent || mesh.material.emissiveMap || mesh.material.emissive.getHex()) continue
    const { normal, position } = mesh.geometry.attributes
    const colors = new Uint8Array(3 * position.count)
    for (let i = 0; i < position.count; i++) {
      const up = THREE.MathUtils.clamp(direction.fromBufferAttribute(normal, i).applyQuaternion(mesh.quaternion).y, -1, 1)
      const foot = amount < 0 && position.getY(i) < 0 ? .12 : 0
      const value = Math.round(255 * (1 - Math.abs(amount) * (1 - up) - foot))
      colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = value
    }
    // glTF consumes COLOR_0 directly. The live surface shader evaluates the
    // same scalar using the existing normal and local grain coordinates.
    mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3, true))
    nativePathShading.set(mesh.geometry, amount)
  }
}

function* buildBridge(
  group: THREE.Group, deck: BridgeDeck, pierBottom: number, pack: ThreeThemePack, tracker: ResourceTracker,
  groundHeight: GroundHeight, view: WorldViewV2, surfaceTextureMode: SurfaceTextureMode, occupied?: BridgeRailingCoverage,
  isJetty = false, waterAt?: (x: number, z: number) => boolean,
) {
  const { path, curve, length, width, widthAt, pointAt } = deck
  const bridgeStyle = pack.getBridgeStyle?.()
  const bridge = new THREE.Group()
  bridge.name = 'timber-bridge'
  bridge.userData.pathId = path.id
  bridge.userData.pickTarget = { kind: 'path' as const, id: path.id }
  if (isJetty) bridge.userData.isJetty = true
  group.add(bridge)
  const approachLength = Math.min(0.9, length * 0.20)
  const deckStart = approachLength
  const deckEnd = length - approachLength
  const triple = pack.getSurfaceMaterial(THREE, path.material)
  const timber = path.surfaceAssetRef
    ? resolveSurfaceAssetMaterial(triple, path.surfaceAssetRef, view, tracker, surfaceTextureMode)
    : surfaceMaterial(triple, tracker)
  const wetEnds = () => {
    const start = pointAt(0), end = pointAt(length)
    const startWet = waterAt?.(start.x, start.z), endWet = waterAt?.(end.x, end.z)
    return startWet && endWet ? [0, length] : startWet ? [0] : [length]
  }
  const style = view.relations?.enabled && !path.surfaceAssetRef ? pack.getRelationStyle?.() : undefined
  if (style) {
    const railingSpans = path.railing ? ([-1, 1] as const).flatMap(side =>
      nativeRailingSpans(length, pathRailingBarWidth(width), occupied?.[side]).map(([start, end]) => ({ side, start, end }))) : []
    const endRamps = [[0, deckStart], [deckEnd, length]].map(([start, end]) =>
      ribbonGeometry(curve, start, end, widthAt, (distance, offset) => pointAt(distance, offset).y, triple.repeatMeters, 0.10))
    bridge.add(buildRelationBridge({ style, deck, approachLength, pierBottom, groundHeight, railingSpans, timber, tracker, isJetty,
      wetEnds: isJetty ? wetEnds() : undefined, endRamps }))
    return
  }
  const oak = tracker.trackMaterial(timber.clone())
  oak.color.multiplyScalar(0.46)
  const railMaterial = bridgeStyle?.railingColor ? tracker.trackMaterial(new THREE.MeshStandardMaterial({
    color: bridgeStyle.railingColor, roughness: .57, metalness: bridgeStyle.railingStyle === 'metal' ? .46 : 0,
  })) : oak
  const spread = bridgeStyle?.plankToneSpread
  const plankTones = spread === undefined ? [1, 0.89, 0.79]
    : Array.from({ length: 4 }, (_, i) => THREE.MathUtils.lerp(1 - spread * 0.5, 1 + spread * 0.25, i / 3))
  const plankColors = plankTones.map(tone => {
    const material = tracker.trackMaterial(timber.clone())
    material.color.multiplyScalar(tone)
    return material
  })
  const stoneSurface = bridgeStyle?.stoneAbutments ? pack.getSurfaceMaterial(THREE, 'stone-floor') : undefined
  const stone = bridgeStyle?.stoneAbutments && stoneSurface ? surfaceMaterial({
    ...stoneSurface, roughness: 0.94,
    ...(bridgeStyle.abutmentColor && (stoneSurface.normalMap
      ? { color: '#ece5d8' }
      : { color: bridgeStyle.abutmentColor, map: undefined })),
  }, tracker) : undefined
  const count = THREE.MathUtils.clamp(Math.round((deckEnd - deckStart) / 0.25), 2, 384)
  const spacing = (deckEnd - deckStart) / count
  if (bridgeStyle?.deckStyle === 'solid' && path.material !== 'bridge-timber') {
    addMesh(bridge, 'bridge-solid-deck', ribbonGeometry(curve, deckStart, deckEnd, widthAt,
      (distance, offset) => pointAt(distance, offset).y, triple.repeatMeters, .17), timber)
  } else for (let i = 0; i < count; i++) {
    if (i && i % 32 === 0) yield
    const distance = deckStart + (i + 0.5) * spacing
    // The curve tangent includes the arch so adjacent planks follow its slope.
    const along = pointAt(distance + spacing / 2).sub(pointAt(distance - spacing / 2)).normalize()
    const cross = acrossPath(curve, distance)
    const across = new THREE.Vector3(-cross.x, 0, -cross.y)
    const up = along.clone().cross(across).normalize()
    across.crossVectors(up, along).normalize()
    const plankDepth = 0.085
    const position = pointAt(distance).addScaledVector(up, -plankDepth / 2)
    const toneIndex = spread === undefined ? i % 3 : Math.floor(((i * 2654435761) >>> 0) / 4294967296 * 4)
    const plank = addBox(bridge, 'bridge-deck-plank', [width, plankDepth, spacing * 0.91], position.toArray(), plankColors[toneIndex])
    plank.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, along))
  }
  for (const side of [-1, 1] as const) {
    const offset = side * width * 0.39
    const spans = THREE.MathUtils.clamp(Math.ceil((deckEnd - deckStart) / 0.7), 3, 96)
    for (let i = 0; i < spans; i++) {
      if (i % 32 === 0) yield
      const start = pointAt(THREE.MathUtils.lerp(deckStart, deckEnd, i / spans), offset, 0.174)
      const end = pointAt(THREE.MathUtils.lerp(deckStart, deckEnd, (i + 1) / spans), offset, 0.174)
      addBeam(bridge, 'bridge-oak-stringer', start, end, 0.21, 0.17, oak)
    }
    if (path.railing) {
      const bar = pathRailingBarWidth(width)
      const heavy = bridgeStyle?.railingStyle === 'heavy-timber'
      for (const [start, end] of nativeRailingSpans(length, bar, occupied?.[side])) {
        yield
        // Keep the wider caps inside the unoccupied span, including next to authored rails.
        const padding = heavy ? bar * (1.65 * 1.35 - 1) / 2 : 0
        if (end - start <= padding * 2) continue
        const count = THREE.MathUtils.clamp(Math.ceil((end - start - padding * 2) / 1.25), 1, 96)
        const stations = Array.from({ length: count + 1 }, (_, i) => {
          const distance = THREE.MathUtils.lerp(start + padding, end - padding, i / count)
          const foot = pointAt(distance, side * Math.min(widthAt(distance) * 0.435, widthAt(distance) / 2 - bar * (heavy ? 1.65 * 1.35 : 1) / 2), 0.009)
          return { foot, top: foot.y + 0.72 }
        })
        if (heavy) addHeavyTimberRailing(bridge, stations, railMaterial, bar)
        else addPathRailing(bridge, stations, railMaterial, width)
        const rise = Math.min((bridgeStyle?.archRiseMm ?? 0) / 1000, (end - start) / 4)
        if (rise > 0 && !isJetty && path.material !== 'bridge-timber') {
          addRailingArch(bridge, stations, railMaterial, bar, rise)
        }
      }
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
  for (const [start, end] of [[0, deckStart], [deckEnd, length]]) {
    yield
    // A buried sill and two tapered cheeks close the daylight under each ramp.
    const lip = start === 0 ? start : end
    const heel = start === 0 ? end : start
    const half = widthAt(lip) * 0.49
    addBeam(bridge, 'bridge-sill', pointAt(lip, -half, 0.115), pointAt(lip, half, 0.115), 0.22, 0.15, oak)
    for (const side of [-1, 1]) {
      addBeam(bridge, 'bridge-abutment', pointAt(lip, side * half * 0.90, 0.181),
        pointAt(heel, side * widthAt(heel) * 0.445, 0.181), 0.33, Math.min(0.15, width * 0.1), oak)
      if (stone) {
        const breadth = THREE.MathUtils.clamp(width * 0.19, 0.22, 0.5)
        const outside = (distance: number) => pointAt(distance, side * (widthAt(distance) / 2 + breadth / 2 + 0.045))
        const a = outside(lip), b = outside(heel)
        const center = a.clone().lerp(b, 0.5)
        const along = b.clone().sub(a).setY(0)
        const run = along.length()
        along.normalize()
        const across = new THREE.Vector3(-along.z, 0, along.x)
        const grounds: number[] = []
        for (const x of [-0.5, 0, 0.5]) for (const z of [-0.5, 0, 0.5]) {
          const sample = center.clone().addScaledVector(along, x * run).addScaledVector(across, z * breadth)
          grounds.push(groundHeight(sample.x, sample.z) ?? pierBottom)
        }
        const groundY = Math.min(...grounds)
        const bottom = Math.min(groundY, pierBottom) - 0.08
        const top = Math.max(a.y, b.y, ...grounds) + 0.06
        const height = top - bottom
        const abutment = addBox(bridge, 'bridge-stone-abutment', [run - Math.min(0.012, run * 0.1), height, breadth - 0.012],
          [center.x, (top + bottom) / 2, center.z], stone)
        abutment.rotation.y = -Math.atan2(along.z, along.x)
        const courses = THREE.MathUtils.clamp(Math.ceil(height / 0.28), 2, 8)
        const courseHeight = height / courses
        for (let course = 0; course < courses; course++) {
          const joints = course % 2 ? [0, 0.25, 0.75, 1] : [0, 0.5, 1]
          for (let block = 1; block < joints.length; block++) {
            addBox(abutment, 'bridge-stone-block', [run * (joints[block] - joints[block - 1]) - Math.min(0.008, run * 0.05), courseHeight - 0.006, breadth],
              [run * ((joints[block] + joints[block - 1]) / 2 - 0.5), -height / 2 + (course + 0.5) * courseHeight - 0.003, 0], stone)
          }
        }
        addBox(abutment, 'bridge-stone-cap', [run + 0.06, 0.12, breadth + 0.06], [0, height / 2 + 0.045, 0], stone)
      }
    }
    addMesh(bridge, 'bridge-end-ramp', ribbonGeometry(curve, start, end, widthAt, (distance, offset) => pointAt(distance, offset).y,
      triple.repeatMeters, 0.10), timber)
  }
  if (isJetty) {
    const bollardGeo = new THREE.CylinderGeometry(0.085, 0.095, 0.52, 8)
    const capGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.07, 8)
    for (const tipDistance of wetEnds()) {
      for (const side of [-1, 1] as const) {
        const tip = pointAt(tipDistance, side * width * 0.40)
        const bollard = addMesh(bridge, 'jetty-bollard', bollardGeo, oak)
        bollard.position.set(tip.x, tip.y + 0.22, tip.z)
        bollard.userData.pathId = path.id
        bollard.userData.pickTarget = { kind: 'path' as const, id: path.id }
        const cap = addMesh(bridge, 'jetty-bollard-cap', capGeo, oak)
        cap.position.set(tip.x, tip.y + 0.48, tip.z)
        cap.userData.pathId = path.id
        cap.userData.pickTarget = { kind: 'path' as const, id: path.id }
      }
    }
  }
  shadeNativePath(bridge, path)
}

function buildRoadJunction(
  group: THREE.Group, junction: DerivedJunctionV2, groundHeight: GroundHeight, pack: ThreeThemePack,
  tracker: ResourceTracker, view: WorldViewV2, surfaceTextureMode: SurfaceTextureMode,
): void {
  const ring = footprintRing(junction.polygonMm)
  if (ring.length < 3) return
  const triple = pack.getSurfaceMaterial(THREE, junction.material)
  const material = junction.surfaceAssetRef
    ? resolveSurfaceAssetMaterial(triple, junction.surfaceAssetRef, view, tracker, surfaceTextureMode)
    : surfaceMaterial(triple, tracker)
  const baseElevation = junction.elevationMm / 1000
  const yAt = (x: number, z: number) => Math.max(baseElevation, groundHeight(x, z) ?? baseElevation) + 0.008
  const geometry = tracker.trackGeometry(surfaceGeometry([ring], yAt, triple.repeatMeters))
  const mesh = addMesh(group, `road-junction-${junction.id}`, geometry, material)
  mesh.castShadow = false
  mesh.receiveShadow = true
  mesh.userData.junctionId = junction.id
}

function pathRailingBarWidth(width: number): number {
  return Math.min(0.070, width * 0.06)
}

function addRailingArch(group: THREE.Group, stations: { foot: THREE.Vector3; top: number }[], material: THREE.Material,
  bar: number, rise: number): void {
  // Use the actual rail spans so every upright meets a post, even on a curved or tapered bridge.
  const tips = stations.map(({ foot, top }) => new THREE.Vector3(foot.x, top, foot.z))
  const spans = tips.length - 1
  const steps = Math.max(1, Math.ceil(16 / spans))
  let previous = tips[0]
  for (let i = 0; i < spans; i++) {
    for (let j = 1; j <= steps; j++) {
      const t = (i + j / steps) / spans
      const point = tips[i].clone().lerp(tips[i + 1], j / steps)
      point.y += 4 * rise * t * (1 - t)
      addBeam(group, 'bridge-railing-arch', previous, point, bar * .92, bar, material)
      if (j === steps && i + 1 < spans) {
        addBeam(group, 'bridge-arch-upright', tips[i + 1], point, bar * .52, bar * .52, material)
      }
      previous = point
    }
  }
}

function addPathRailing(group: THREE.Group, stations: { foot: THREE.Vector3; top: number }[], material: THREE.Material, width: number): void {
  const bar = pathRailingBarWidth(width)
  let previous: THREE.Vector3 | undefined
  for (const { foot, top } of stations) {
    const tip = new THREE.Vector3(foot.x, top, foot.z)
    addBox(group, 'path-rail-post', [bar, top - foot.y, bar], [foot.x, (top + foot.y) / 2, foot.z], material)
    if (previous) addBeam(group, 'path-handrail', previous, tip, bar * 0.8, bar * 1.12, material)
    previous = tip
  }
}

function addHeavyTimberRailing(
  group: THREE.Group, stations: { foot: THREE.Vector3; top: number }[], material: THREE.Material, bar: number,
): void {
  const postWidth = bar * 1.65
  let previous: { tip: THREE.Vector3; middle: THREE.Vector3 } | undefined
  for (const { foot, top } of stations) {
    const tip = new THREE.Vector3(foot.x, top, foot.z)
    const middle = new THREE.Vector3(foot.x, foot.y + (top - foot.y) * 0.48, foot.z)
    addBox(group, 'path-rail-post', [postWidth, top - foot.y, postWidth], [foot.x, (top + foot.y) / 2, foot.z], material)
    addBox(group, 'bridge-rail-post-cap', [postWidth * 1.35, bar * 0.65, postWidth * 1.35], [foot.x, top, foot.z], material)
    if (previous) {
      addBeam(group, 'path-handrail', previous.tip, tip, bar * 1.1, postWidth * 1.35, material)
      addBeam(group, 'bridge-rail-midrail', previous.middle, middle, bar * 1.1, bar * 1.2, material)
    }
    previous = { tip, middle }
  }
}

function solidDeckGeometry(sections: PathSectionMm[], height: (section: PathSectionMm) => number,
  spans: ReturnType<typeof compileColliders.inclinedPathSpans>, base: number | undefined, repeat: [number, number] = [1, 1], riser = 0): THREE.BufferGeometry {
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
  if (spans.some(span => span.footings)) {
    const slab = compileColliders.pathSlabMm
    for (const { start, end, startHeightMm: a, endHeightMm: b, footings } of spans) {
      const upper = [a, b, b, a]
      const halves = [[start.left, end.left, end.center, start.center], [start.center, end.center, end.right, start.right]]
      for (const [side, points] of halves.entries()) {
        const top = points.map((p, i) => new THREE.Vector3(p.x / 1000, upper[i] / 1000, p.y / 1000))
        const bottom = top.map((p, i) => p.clone().setY((footings?.[side]?.[i] ?? upper[i] - slab) / 1000))
        quad(top[0], top[1], top[2], top[3], true)
        quad(bottom[0], bottom[3], bottom[2], bottom[1], true)
        for (let i = 0; i < 4; i++) {
          const next = (i + 1) % 4
          quad(bottom[i], bottom[next], top[next], top[i])
        }
      }
    }
    return meshGeometry(positions, uvs, indices)
  }
  const edges = sections.map(section => {
    const y = height(section)
    const left = new THREE.Vector3(section.left.x / 1000, y, section.left.y / 1000)
    const right = new THREE.Vector3(section.right.x / 1000, y, section.right.y / 1000)
    const center = new THREE.Vector3(section.center.x / 1000, y, section.center.y / 1000)
    const bottom = base ?? y - compileColliders.pathSlabMm / 1000
    return { left, right, center, lowLeft: left.clone().setY(bottom), lowRight: right.clone().setY(bottom) }
  })
  if (riser) {
    // Join the lower tread at the nose only. Leave the full run open below
    // the slab, with a short bevel behind the riser in either direction.
    const i = riser > 0 ? 0 : edges.length - 1
    const a = edges[i], b = edges[i + Math.sign(riser)]
    const t = Math.min(.5, .04 / a.center.distanceTo(b.center))
    const interpolate = (p: keyof typeof a) => a[p].clone().lerp(b[p], t)
    edges.splice(riser > 0 ? 1 : i, 0, { left: interpolate('left'), right: interpolate('right'),
      center: interpolate('center'), lowLeft: interpolate('lowLeft'), lowRight: interpolate('lowRight') })
    a.lowLeft.y -= Math.abs(riser)
    a.lowRight.y -= Math.abs(riser)
  }
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1]
    const b = edges[i]
    quad(a.left, b.left, b.center, a.center, true)
    quad(a.center, b.center, b.right, a.right, true)
    if (base === undefined && a.center.y !== b.center.y) {
      // The two halves of a ramp need the same diagonals above and below
      // a turn, where a single full-width quad is not coplanar.
      const lowA = a.center.clone().setY(a.lowLeft.y), lowB = b.center.clone().setY(b.lowLeft.y)
      quad(a.lowLeft, lowA, lowB, b.lowLeft, true)
      quad(lowA, a.lowRight, b.lowRight, lowB, true)
    } else quad(a.lowRight, b.lowRight, b.lowLeft, a.lowLeft, true)
    quad(a.lowLeft, b.lowLeft, b.left, a.left)
    quad(a.right, b.right, b.lowRight, a.lowRight)
  }
  const first = edges[0]
  const last = edges[edges.length - 1]
  quad(first.lowRight, first.lowLeft, first.left, first.right)
  quad(last.lowLeft, last.lowRight, last.right, last.left)
  return meshGeometry(positions, uvs, indices)
}

function* buildInclinedPath(
  group: THREE.Group, path: PathV2, datum: number, pack: ThreeThemePack, tracker: ResourceTracker,
  view: WorldViewV2, surfaceTextureMode: SurfaceTextureMode,
) {
  const deck = measurePathDeckMm(path)
  if (!deck) return
  const from = deck.fromElevationMm / 1000
  const to = deck.toElevationMm / 1000
  const base = Math.min(datum, path.elevationMm / 1000, from, to)
  const stairs = path.kind === 'stairs'
  const count = stairs ? path.stepCount ?? THREE.MathUtils.clamp(Math.round(Math.abs(deck.toElevationMm - deck.fromElevationMm) / 180), 2, 64) : 1
  const suspended = view.floor.terrainDomain === 'none' && !view.floor.surfaceHostFloorId &&
    !view.excavations?.some(cut => cut.id === path.spaceId)
  const rise = suspended && stairs ? (to - from) / (count - 1) : 0
  const grade = (section: PathSectionMm) => THREE.MathUtils.lerp(from, to, section.distanceMm / deck.lengthMm)
  // The first and last tread surfaces meet their authored landings in either direction.
  const treadTop = (i: number) => THREE.MathUtils.lerp(from, to, i / (count - 1))
  const triple = pack.getSurfaceMaterial(THREE, path.material)
  const material = path.surfaceAssetRef
    ? resolveSurfaceAssetMaterial(triple, path.surfaceAssetRef, view, tracker, surfaceTextureMode)
    : surfaceMaterial(triple, tracker)
  const solid = new THREE.Group()
  solid.name = path.kind
  solid.userData.pathId = path.id
  solid.userData.pickTarget = { kind: 'path' as const, id: path.id }
  group.add(solid)
  const measured = suspended ? compileColliders.inclinedPathSpans(view, path) : []
  let cursor = 0
  for (const [i, span] of deck.split(count).entries()) {
    if (i && i % 16 === 0) yield
    const height = stairs ? () => treadTop(i) : grade
    const start = cursor, end = span.at(-1)!.distanceMm
    while (cursor < measured.length && measured[cursor].start.distanceMm < end) cursor++
    const bottom = suspended ? undefined : stairs || from === to ? Math.min(base, height(span[0]) - 0.025) : base
    const riser = (rise > 0 ? i > 0 : i < count - 1) ? rise : 0
    addMesh(solid, stairs ? 'stair-tread' : 'ramp-wedge', solidDeckGeometry(span, height, suspended ? measured.slice(start, cursor) : [], bottom, triple.repeatMeters, riser), material)
  }
  if (path.railing === false) return shadeNativePath(solid, path)
  const rail = tracker.trackMaterial(material.clone())
  rail.color.multiplyScalar(0.55)
  const spans = deck.split(THREE.MathUtils.clamp(Math.ceil(deck.lengthMm / 1250), 1, 128))
  const stations = spans.flatMap((span, i) => i ? span.slice(1) : span)
  for (const side of ['left', 'right'] as const) {
    yield
    addPathRailing(solid, stations.map(section => {
      const i = Math.min(count - 1, Math.floor(section.distanceMm / deck.lengthMm * count))
      const foot = new THREE.Vector3(THREE.MathUtils.lerp(section.center.x, section[side].x, 0.87) / 1000,
        stairs ? treadTop(i) : grade(section), THREE.MathUtils.lerp(section.center.y, section[side].y, 0.87) / 1000)
      return { foot, top: grade(section) + 0.72 + (stairs ? Math.abs(to - from) / count : 0) }
    }), rail, path.widthMm / 1000)
  }
  shadeNativePath(solid, path)
}

interface GroundPatch {
  outer: PlanRing
  plateau: PlanRing
  top: number
  feet: number[]
  bounds: TerrainBoundsM
}

function overlap(a: TerrainBoundsM, b: TerrainBoundsM) {
  return a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ
}

function ringBounds(...rings: PlanRing[]): TerrainBoundsM {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const ring of rings) for (const [x, z] of ring) {
    minX = Math.min(minX, x)
    minZ = Math.min(minZ, z)
    maxX = Math.max(maxX, x)
    maxZ = Math.max(maxZ, z)
  }
  return { minX, minZ, maxX, maxZ }
}

function patchBounds(outer: PlanRing, plateau: PlanRing) {
  const { minX, minZ, maxX, maxZ } = outer === plateau ? ringBounds(outer) : ringBounds(outer, plateau)
  // Cover the barycentric tolerance used at the sloped edge.
  const pad = Math.max(1, maxX - minX, maxZ - minZ) * 3e-8
  return { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad }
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

function groundSkirtOutsideFluids(geometry: THREE.BufferGeometry, water: readonly TerrainRegion[]): THREE.BufferGeometry {
  if (!water.length) return geometry
  const position = geometry.getAttribute('position'), index = geometry.index!
  const ordinary: number[] = []
  const tolerance = 0.00005
  for (let i = 0; i < index.count; i += 3) {
    const vertices = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
    const x = (position.getX(vertices[0]) + position.getX(vertices[1]) + position.getX(vertices[2])) / 3
    const z = (position.getZ(vertices[0]) + position.getZ(vertices[1]) + position.getZ(vertices[2])) / 3
    const onFluid = water.some(region => waterCut(region).some(ring => ring.some(([ax, az], station) => {
      const [bx, bz] = ring[(station + 1) % ring.length]
      if (x < Math.min(ax, bx) - tolerance || x > Math.max(ax, bx) + tolerance
        || z < Math.min(az, bz) - tolerance || z > Math.max(az, bz) + tolerance) return false
      return Math.abs((x - ax) * (bz - az) - (z - az) * (bx - ax)) <= tolerance * Math.hypot(bx - ax, bz - az)
    })))
    if (!onFluid) ordinary.push(...vertices)
  }
  geometry.setIndex(ordinary)
  return geometry
}

export function buildTerrain(...args: Parameters<typeof buildTerrainSteps>): TerrainScene {
  return finishBuild(buildTerrainSteps(...args))
}

/** A storey without its own terrain may still carry authored paint. Drape
 * each painted triangle over the host facets, preserving ridges and openings
 * even when this floor is the only visible one. */
function* paintSupportedAreas(group: THREE.Group, view: WorldViewV2, areas: TerrainRegion[],
  pickPack: PackResolver, tracker: ResourceTracker, mode: SurfaceTextureMode) {
  const host = view.floor.surfaceHostFloorId
  const geology = geologyForView(view)
  for (const { area, ring } of areas) {
    const cave = area.spaceId && view.excavations?.find(cut => cut.id === area.spaceId)
    if (!cave && view.floor.terrainDomain !== 'none') continue
    const triple = groundMaterial(pickPack(area.packId), area).triple
    const lift = .003 + Math.min(12, Math.max(0, area.priority)) * .001
    let geometry: THREE.BufferGeometry
    if (!host || cave) geometry = surfaceGeometry([ring], area.elevationMm / 1000 + lift, triple.repeatMeters)
    else {
      const { minX, minZ, maxX, maxZ } = ringBounds(ring)
      const offset = (area.elevationMm - view.floor.elevationMm) / 1000
      const surface = sampledMesh((x, z) =>
        (geology.groundAt(view.floor.id, { x: x * 1000, y: z * 1000 }) ?? view.floor.elevationMm) / 1000 + offset + lift, triple.repeatMeters)
      const { points, indices } = triangulate([ring])
      const bounds = { x: minX * 1000, y: minZ * 1000, width: (maxX - minX) * 1000, height: (maxZ - minZ) * 1000 }
      for (const tile of geology.tileSteps(host, bounds)) {
        if (!tile) { yield; continue }
        for (const [i, { a, b, c, kind }] of tile.facets.entries()) {
          if (i % 512 === 0) yield
          if (kind !== 'ground' || Math.max(a.x, b.x, c.x) < bounds.x || Math.min(a.x, b.x, c.x) > maxX * 1000 ||
            Math.max(a.y, b.y, c.y) < bounds.y || Math.min(a.y, b.y, c.y) > maxZ * 1000) continue
          const triangle: PlanRing = [a, c, b].map(p => [p.x / 1000, p.y / 1000])
          for (let j = 0; j < indices.length; j += 3) {
            const piece = clipToGround([points[indices[j]], points[indices[j + 1]], points[indices[j + 2]]], triangle)
            if (piece.length < 3) continue
            if (ringArea(piece) > 0) piece.reverse()
            const vertices = piece.map(p => surface.vertex(p[0], p[1]))
            for (let k = 2; k < vertices.length; k++) surface.indices.push(vertices[0], vertices[k - 1], vertices[k])
          }
        }
      }
      if (!surface.indices.length) continue
      geometry = surface.geometry()
    }
    const material = resolveSurfaceAssetMaterial(triple, area.surfaceAssetRef, view, tracker, mode, area.textureAssetId)
    const mesh = addMesh(group, 'terrain-ground', tracker.trackGeometry(geometry), material)
    mesh.castShadow = false
    mesh.userData.terrainId = area.id
    mesh.userData.pickTarget = { kind: 'terrainArea', id: area.id }
    yield
  }
}

export function* buildTerrainSteps(
  view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, surfaceTextureMode: SurfaceTextureMode = 'blend-2d',
  includePlinth = true, terrainProvider?: TerrainProviderV2, quality: ThreeQuality = 'balanced',
  meshes?: TerrainMeshCache, previous?: NaturalGround['pixels'], resolvePack?: PackResolver, includeLandscape = includePlinth,
  options?: { staticExport?: boolean; features?: RenderFeatures },
): BuildSteps<TerrainScene> {
  const managed = options?.features && !options.staticExport && !tracker.staticScene
  const rockDetails = managed ? new TerrainRockDetails() : undefined
  const pickPack = resolvePack ?? (() => pack)
  const group = new THREE.Group()
  group.name = 'terrain'
  const spatial = hasSpatialGround(view)
  const hasBase = view.floor.terrainDomain !== 'patches' && view.floor.terrainDomain !== 'none'
  const landscape = view.environment.landscape
  const stageMode = landscape?.baseFloorId === view.floor.id ? 'landscape' : view.environment.stageMode ?? 'plinth'
  const sculpted = hasNonZeroHeightfield(view.floor.heightfield)
  const sampled = spatial || sculpted || (includePlinth && (stageMode === 'landscape' || meshes?.editable && plainFloor(view)))
    ? terrainProvider ?? createTerrainProvider(view) : undefined
  const datum = view.floor.elevationMm / 1000
  const { x, y, width, height } = view.boundsMm
  const bounds = { minX: x / 1000, minZ: y / 1000, maxX: (x + width) / 1000, maxZ: (y + height) / 1000 }
  if (managed && options.features) setSurfaceDetailFeatures(tracker, options.features)
  const natural = yield* createNaturalGround(view, bounds, tracker, previous, !!managed)
  yield
  const needGrass = (includePlinth || includeLandscape) && view.floor.terrainDomain !== 'none' && Boolean(natural && natural.settings.grass.density > 0)
  const { regions, ground, water } = terrainRegions(view)
  // The clipped land owns its shoreline vertices. Float32 rounding must never assign
  // some of those vertices the water polygon's elevation.
  const sampledLand = sampled && water.length && !spatial ? ground.map(region => region.area) : undefined
  const landHeight = sampledLand ? createTerrainProvider({ ...view, paths: [], derivedRelations: undefined,
    terrainAreas: sampledLand }).getGroundHeightAt
    : sampled?.getGroundHeightAt
  const patches: GroundPatch[] = []
  const groundHeight: GroundHeight = sampled?.getGroundHeightAt ?? ((x, z) => {
    let height: number | undefined
    for (const patch of patches) {
      const { minX, minZ, maxX, maxZ } = patch.bounds
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue
      const y = patchHeight(patch, x, z)
      if (y !== undefined) height = Math.max(height ?? -Infinity, y)
    }
    if (height === undefined && natural && x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ &&
      !water.some(({ ring, holes }) => pointInRing(x, z, ring) && !holes?.some(hole => pointInRing(x, z, hole)))) return datum
    return height
  })
  const effectiveWater = view.derivedRelations?.waterRegions
  const isJettyPath = (path: PathV2) => effectiveFluidBridgeProfile(view, path) === 'jetty'
  const usesSharedBridge = (path: PathV2) => effectiveFluidBridgeProfile(view, path) !== undefined
  const bridgeGround = view.paths.some(usesSharedBridge)
    ? (terrainProvider ?? sampled ?? createTerrainProvider(view)).getGroundHeightAt : groundHeight
  const fluid = createFluidRendering(view, effectiveWater ? regions.filter(item => item.area.kind === 'water') : water,
    pack, tracker, quality, (x, z, path) => (usesSharedBridge(path) ? bridgeGround : groundHeight)(x, z), meshes?.fluid,
    effectiveWater && pickPack, options?.staticExport, options?.features)
  yield
  const pierBottom = Math.min(datum - 0.8, fluid.lowestBed)
  const lowestSampleMm = view.floor.heightfield?.rleMm.reduce((low, value, i) => i % 2 ? Math.min(low, value) : low, 0) ?? 0
  const plinthTop = Math.min(datum + lowestSampleMm / 1000, ...ground.map(region => region.y), fluid.lowestBed,
    // Even an empty tunnel can be below the lowest terrain sample. Keep the
    // decorative stage, including its pickable lip, clear of the full cavity.
    ...view.excavations?.filter(c => c.terrainFloorId === view.floor.id).map(c => c.bottomElevationMm / 1000 - .05) ?? [],
    ...view.rooms.map(room => room.elevationMm / 1000), ...view.walls.map(wall => wall.elevationMm / 1000),
    ...view.paths.map(path => path.kind === 'bridge' ? pierBottom : Math.min(path.elevationMm,
      path.fromElevationMm ?? path.elevationMm, path.toElevationMm ?? path.elevationMm) / 1000))
  const base = includePlinth && hasBase && stageMode === 'plinth' ? yield* addPlinth(group, view, plinthTop, pack, tracker, Boolean(natural)) : undefined
  const holes = water.map(waterCut)
  // Continuous landscapes have no exposed vertical edge. Avoid painting a
  // set of procedural soil textures unless a skirt will actually use it.
  function createSkirtMaterial() {
    const soil = pack.getSurfaceMaterial(THREE, 'ground-loam')
    const earth = surfaceMaterial(soil, tracker)
    earth.side = THREE.DoubleSide
    return { earth, repeat: soil.repeatMeters }
  }
  let skirtMaterial: ReturnType<typeof createSkirtMaterial> | undefined
  yield
  const curves = new Map<PathV2, PathCurve>()
  const bridges: { path: PathV2; curve: PathCurve }[] = []
  const roads: { path: PathV2; curve: PathCurve }[] = []
  for (const path of view.paths) {
    if (path.widthMm <= 0 || path.kind === 'stairs' || path.kind === 'ramp') continue
    const curve = roundedCenterline(path)
    if (!curve) continue
    curves.set(path, curve)
    if (path.kind === 'bridge') bridges.push({ path, curve })
    else roads.push({ path, curve })
  }
  const landings = roads.length ? roadLandings(view, bridges) : []
  const joins = new Map(roads.map(({ path, curve }) => [path, matchRoadLandings(path, curve, landings)]))

  const grid = sampled && terrainGrid(view, sampled.getBounds())
  const paving = !sampled && !natural ? townPavingMm(view) : undefined
  const pavedGround = paving?.footprint.map(polygon => polygon.map(pavingRing)) ?? []
  let roadSurface: RoadGround | undefined
  let finishes: Map<string, EdgeFinish> | undefined
  let edgeEcology: EdgeEcologyMountResult | undefined
  let grassContact: GroundHeight = groundHeight
  let prepareGrassContact: (() => BuildSteps<GroundHeight>) | undefined
  if (spatial && grid) {
    const geology = geologyForView(view)
    const mounted = yield* mountGeologicalGround(group, view, pickPack, tracker, surfaceTextureMode, quality, natural,
      area => groundMaterial(pickPack(area?.packId), area).triple, tintGround,
      (x, z, h) => recordStageEdge(grid, Math.fround(x), Math.fround(z), h), surfaceSwatch, undefined, options?.staticExport, rockDetails)
    finishes = mounted.finishes
    edgeEcology = mounted.edgeEcology
    yield* paintSupportedAreas(group, view, ground, pickPack, tracker, surfaceTextureMode)
    grassContact = (x, z) => {
      if (view.floor.terrainDomain === 'none') return
      const hit = geology.terrainSurfaceAt(view.floor.id, { x: x * 1000, y: z * 1000 })
      if (hit?.kind === 'ground') return hit.pointMm.elevationMm / 1000
    }
  } else if (sampled && grid) {
    const scene = rockSceneForView(view)
    const plan = rockPlanForView(view, scene)
    const lithologies = plannedLithologies(plan)
    const contact = yield* buildSampledGround(group, view, ground, water, sampled, grid, tracker, surfaceTextureMode, joins, natural, needGrass,
      landHeight ?? sampled.getGroundHeightAt, meshes, pickPack, lithologies)
    const groundMeshes = plan ? group.children.filter((node): node is THREE.Mesh =>
      node instanceof THREE.Mesh && node.name === 'terrain-ground') : []
    function* captureHosts(surfaces: ReturnType<typeof rockSurfaceMesh>[], local = false) {
      for (const [i, node] of groundMeshes.entries()) {
        const hostId = node.userData.terrainId ?? view.floor.id
        if (local) node.updateMatrix()
        else node.updateWorldMatrix(true, false)
        surfaces.push(rockSurfaceMesh(node.geometry, { id: `${hostId}/sample/${i}`, hostId, hostKind: 'host-cliff' },
          local ? node.matrix : node.matrixWorld))
        yield
      }
    }
    edgeEcology = yield* mountTerrainRocksSteps(group, view, scene, pickPack, tracker, quality, surfaceTextureMode, {
      geology: plan ? geologyForView(view) : undefined, plan, captureHosts, groundContacts: contact?.groundContacts, exportStatic: options?.staticExport, details: rockDetails,
    })
    roadSurface = contact?.road
    prepareGrassContact = contact?.grass
  } else {
    const drawOrder = ground.filter(({ area }) => !paving?.pieces.has(area)).sort((a, b) => a.y - b.y)
    const townPaint = drawOrder.some(({ area }) => area.townSurface && pickPack(area.packId).getTownGroundMaterial)
    for (const [index, { area, ring, y }] of drawOrder.entries()) {
      yield
      const naturalArea = natural && usesNaturalSurfaceColor(area) ? natural : undefined
      const triple = naturalArea ? undefined : groundMaterial(pickPack(area.packId), area).triple
      const fallback = triple && resolveSurfaceAssetMaterial(
        triple, area.surfaceAssetRef, view, tracker, surfaceTextureMode, area.textureAssetId, [3, 3], 0.5,
      )
      const finish = (geometry: THREE.BufferGeometry) => {
        if (naturalArea) return naturalArea.apply(geometry)
        // Keep the same shader as the tinted relief through the first
        // sculpt and its undo. White leaves the authored flat colour intact.
        if (meshes?.editable && view.audience === 'gm') {
          const white = new Uint8Array(geometry.getAttribute('position').count * 3).fill(255)
          geometry.setAttribute('color', new THREE.BufferAttribute(white, 3, true))
          fallback!.vertexColors = true
        }
        return fallback!
      }
      // Flat paint at the same authored height has a single visible owner. Keep the original
      // rings for raised edges and contact sampling so roads still meet the actual ground.
      const covers = townPaint ? drawOrder.flatMap(({ area: higher, ring: cover }, order) => {
        const onTop = higher.priority > area.priority || (higher.priority === area.priority && order < index)
        return onTop && higher.elevationMm === area.elevationMm && (area.townSurface || higher.townSurface) ? [[cover]] : []
      }) : []
      covers.push(...pavedGround)
      for (const polygon of holes.length ? clipping.difference([ring], ...holes) : [[ring]]) {
        const [outer, ...cutouts] = polygon.map(openRing)
        const support = (x: number, z: number) => Math.min(y, groundHeight(x, z) ?? datum)
        const feet = outer.map(([x, z]) => support(x, z))
        const rise = Math.min(y, area.elevationMm / 1000) - feet.reduce((low, foot) => Math.min(low, foot), Infinity)
        const plateau = rise > 0 ? insetBank(outer, THREE.MathUtils.clamp(0.22 + rise * 0.14, 0.22, 0.38), cutouts) : outer
        const deck = [plateau, ...cutouts]
        const visible = covers.length ? clipping.difference(deck, ...covers).map(piece => piece.map(openRing)) : [deck]
        for (const piece of visible) {
          const geometry = surfaceGeometry(piece, y, triple?.repeatMeters)
          const mesh = addMesh(group, 'terrain-ground', geometry, finish(geometry))
          mesh.userData.terrainId = area.id
          mesh.userData.pickTarget = { kind: 'terrainArea' as const, id: area.id }
          mesh.castShadow = false
          if (naturalArea) mesh.userData.naturalSurface = true
        }
        if (plateau !== outer) {
          const strip = ringStrip(outer, plateau, support, y, triple?.repeatMeters, ringArea(outer) < 0)
          // Continue the plateau's plan-space texture across the bevel without a seam.
          if (triple) tileInPlan(strip, triple.repeatMeters)
          const bevel = addMesh(group, 'sloped-ground-skirt', strip, finish(strip))
          bevel.userData.terrainId = area.id
          bevel.userData.pickTarget = { kind: 'terrainArea' as const, id: area.id }
          if (naturalArea) bevel.userData.naturalSurface = true
        }
        if (y > plinthTop) {
          if (plateau === outer || feet.some(foot => foot > plinthTop)) {
            // A through-cut also creates new outer rings. Their facing belongs to the fluid bank.
            const { earth, repeat } = skirtMaterial ??= createSkirtMaterial()
            const skirt = groundSkirtOutsideFluids(ringStrip(outer, outer, plinthTop, plateau === outer ? y : support, repeat), water)
            if (skirt.index!.count) addMesh(group, 'ground-skirt', skirt, earth)
            else skirt.dispose()
          }
        }
        patches.push({ outer, plateau, feet, top: y, bounds: patchBounds(outer, plateau) })
      }
    }
    if (natural && bounds.minX < bounds.maxX && bounds.minZ < bounds.maxZ) {
      const outline: PlanRing = [[bounds.minX, bounds.minZ], [bounds.maxX, bounds.minZ], [bounds.maxX, bounds.maxZ], [bounds.minX, bounds.maxZ]]
      const cutouts = [...holes, ...ground.map(({ ring }) => [ring])]
      const uncovered = cutouts.length ? clipping.difference([outline], ...cutouts) : [[outline]]
      for (const polygon of uncovered) {
        const geometry = surfaceGeometry(polygon.map(openRing), datum)
        const mesh = addMesh(group, 'terrain-ground', geometry, natural.apply(geometry))
        mesh.userData.naturalSurface = true
        mesh.castShadow = false
      }
    }
  }
  yield
  yield* fluid.mount(group, (x, z) => groundHeight(x, z) ?? datum, grid && { ...grid, recordStageEdge: (x, z) => recordStageEdge(grid, x, z) },
    landHeight, sampledLand)
  const waterfalls = yield* mountWaterfalls(group, view, pickPack, tracker)
  yield* mountWaterfronts(group, view, pickPack, tracker, fluid.bedHeightAt)
  const fluidAreas = new Map(regions.map(({ area }) => [area.id, area]))
  for (const mesh of fluid.surfaces) {
    configureFluidReflection(mesh, pickPack(fluidAreas.get(mesh.userData.fluidAreaId)?.packId).renderRecipe?.water)
  }
  for (const surface of fluid.surfaces) {
    if (typeof surface.userData.fluidAreaId === 'string') {
      surface.userData.pickTarget = { kind: 'terrainArea' as const, id: surface.userData.fluidAreaId }
    }
  }
  yield
  let plinth: TerrainScene['plinth']
  if (includeLandscape && landscape?.baseFloorId === view.floor.id && grid) {
    yield* mountLandscape(group, view, stageEdges(grid), tracker, pickPack, natural,
      (area, finish) => surfaceSwatch(groundMaterial(pickPack(area?.packId), area).triple, finish),
      surfaceSwatch(pack.getSurfaceMaterial(THREE, 'ground-rock')), finishes)
  } else if (includePlinth && hasBase && sampled && grid) {
    const edges = stageEdges(grid)
    const edgeHeight = (x: number, z: number) => fluid.elevationAtOpening(x, z) ?? grid.landEdgeHeights.get(`${x},${z}`) ?? sampled.getGroundHeightAt(x, z)
    if (stageMode === 'landscape' && !landscape) yield* addDistantLandscape(group, view, regions, edges, edgeHeight, pack, tracker, natural, fluid, previous)
    else if (base) {
      const { earth, repeat } = skirtMaterial ??= createSkirtMaterial()
      const skirt = addPerimeterSkirt(group, edges, edgeHeight, plinthTop, earth, repeat, tracker)
      if (!water.length) plinth = { base, skirt, top: plinthTop }
    }
  }
  const waterAt = bridges.some(({ path }) => isJettyPath(path))
    ? (x: number, z: number) => view.derivedRelations?.waterRegions
      ? view.derivedRelations.waterRegions.some(region => region.polygons.some(polygon => pointInWaterPolygon({ x: x * 1000, y: z * 1000 }, polygon)))
      : water.some(({ ring }) => pointInRing(x, z, ring))
    : undefined
  const pathGround = (path: PathV2, normal: GroundHeight) => sampled && (path.supportElevationMm !== undefined || path.spaceId && sampled.isExcavation?.(path.spaceId))
    ? (x: number, z: number) => sampled.getGroundHeightAt(x, z, path.spaceId, path.supportElevationMm) : normal
  const decks = bridges.map(({ path, curve }) => bridgeDeck(path, curve,
    pathGround(path, usesSharedBridge(path) ? bridgeGround : groundHeight), isJettyPath(path), usesSharedBridge(path)))
  const decksByPath = new Map(decks.map(deck => [deck.path, deck]))
  const bridgeRails = resolveBridgeRailings(decks, view.props)
  if (paving) buildTownPaving(group, paving, pavedGround, datum, pickPack, tracker)
  const templates = meshes && roadTemplates(meshes, view, roadSurface)
  for (const path of view.paths) {
    yield
    if (path.widthMm <= 0 || paving?.pieces.has(path)) continue
    const effectivePack = pickPack(path.packId)
    if (path.kind === 'stairs' || path.kind === 'ramp') {
      yield* buildInclinedPath(group, path, datum, effectivePack, tracker, view, surfaceTextureMode)
      continue
    }
    const curve = curves.get(path)
    if (!curve) continue
    const deck = decksByPath.get(path)
    if (deck) yield* buildBridge(group, deck, pierBottom, effectivePack, tracker, pathGround(path, groundHeight), view, surfaceTextureMode, bridgeRails.occupied.get(deck),
      isJettyPath(path), waterAt)
    else yield* buildRoad(group, path, curve, pathGround(path, groundHeight), joins.get(path) ?? [undefined, undefined], effectivePack, tracker, view, surfaceTextureMode, roadSurface,
      Math.min(0.23, (view.floor.heightfield?.cellSizeMm ?? 1000) / 2000), natural, templates)
  }
  if (view.derivedRelations?.junctions?.length) {
    for (const junction of view.derivedRelations.junctions) {
      if (paving?.coveredJunctions.has(junction.id)) continue
      yield
      buildRoadJunction(group, junction, groundHeight, pickPack(junction.packId), tracker, view, surfaceTextureMode)
    }
  }
  tracker.trackObject(group)
  let grass: NaturalGrassRendering | undefined
  let grassOwner: ResourceTracker | undefined
  let grassContactWork: BuildSteps<GroundHeight> | undefined
  let surfaceDetailOn = false
  let surfaceDetailWork: BuildSteps<void> | undefined
  let grassTier: RenderFeatures['detail']['grass'] = 'off'
  let currentView = view
  let currentField = natural?.field
  const createGrass = (tier: ThreeQuality, owner: ResourceTracker) => {
    if (!natural || !needGrass || !currentField) return
    const highestSampleMm = view.floor.heightfield?.rleMm.reduce((high, value, i) => i % 2 ? Math.max(high, value) : high, 0) ?? 0
    const lower = Math.min(datum + lowestSampleMm / 1000, ...ground.map(region => region.y), ...view.rooms.map(room => room.elevationMm / 1000))
    const upper = Math.max(datum + highestSampleMm / 1000, ...ground.map(region => region.y), ...view.rooms.map(room => room.elevationMm / 1000))
    return new NaturalGrassRendering(currentView, natural.settings, currentField, bounds,
      [lower - 0.02, upper + natural.settings.grass.heightMm / 1000 * 2.2], grassContact, tier, owner)
  }
  const retireGrass = () => {
    grass?.group.removeFromParent()
    grass = undefined
    grassOwner?.disposeAll()
    grassOwner = undefined
    if (grassContactWork) cancelBuild(grassContactWork)
    grassContactWork = undefined
    if (prepareGrassContact) grassContact = groundHeight
  }
  if (managed) tracker.onDispose(() => {
    retireGrass()
    if (surfaceDetailWork) cancelBuild(surfaceDetailWork)
    surfaceDetailWork = undefined
  })
  else {
    if (prepareGrassContact) grassContact = yield* prepareGrassContact()
    grass = createGrass(quality, tracker)
  }
  const applyRenderFeatures = (features: RenderFeatures) => {
    setSurfaceDetailFeatures(tracker, features)
    if (natural && surfaceDetailOn !== features.detail.surfaceShader) {
      surfaceDetailOn = features.detail.surfaceShader
      if (surfaceDetailWork) cancelBuild(surfaceDetailWork)
      surfaceDetailWork = surfaceDetailOn ? natural.prepareDetail() : undefined
      if (!surfaceDetailOn) natural.releaseDetail()
    }
    const tier = features.detail.grass
    if (tier !== grassTier) {
      grassTier = tier
      if (tier === 'off') retireGrass()
      else grass?.setQuality(tier === 'full' ? 'high' : 'balanced')
    }
    rockDetails?.apply?.(features.detail)
  }
  const pendingGrass = () => needGrass && grassTier !== 'off' && !grass
  const advanceGrassDetails = (synchronous: boolean) => {
    if (!tracker.isDisposed() && pendingGrass()) {
      grassContactWork ??= prepareGrassContact?.()
      if (grassContactWork) {
        const deadline = performance.now() + 2
        let step
        do { step = grassContactWork.next(synchronous) } while (!step.done && (synchronous || performance.now() < deadline))
        if (step.done) {
          grassContact = step.value
          grassContactWork = undefined
        }
      }
      if (!grassContactWork) {
        grassOwner = new ResourceTracker()
        grass = createGrass(grassTier === 'full' ? 'high' : 'balanced', grassOwner)
        if (grass) {
          grass.setSpatialShelter(currentView)
          group.add(grass.group)
        }
      }
    }
  }
  const advanceDetails = (synchronous = false) => {
    if (tracker.isDisposed()) return false
    advanceGrassDetails(synchronous)
    if (surfaceDetailWork) {
      const deadline = performance.now() + 2
      let step
      do { step = surfaceDetailWork.next(synchronous) } while (!step.done && (synchronous || performance.now() < deadline))
      if (step.done) surfaceDetailWork = undefined
    }
    const pendingRocks = rockDetails?.advance(synchronous)
    return !!grassContactWork || !!surfaceDetailWork || !!pendingRocks
  }
  if (managed && options.features) applyRenderFeatures(options.features)
  let fluidDebug: FluidDebugView = 'surface'
  const batch = view.relations?.spatialVersion !== undefined && options?.staticExport === false
  return {
    group, sampled: !!grid, plinth, get grass() { return grass },
    naturalPixels: natural?.pixels, naturalResponse: natural?.surfaceResponse,
    get edgeEcology() { return managed ? rockDetails?.ecology : edgeEcology },
    bridgeRailPoses: bridgeRails.poses,
    get hasActiveDetailWorker() { return !!rockDetails?.activeWorker },
    get pendingDetails() { return !!managed && !tracker.isDisposed() && (pendingGrass() || !!surfaceDetailWork || !!rockDetails?.work) },
    applyRenderFeatures: managed ? applyRenderFeatures : undefined,
    advanceDetails: managed ? advanceDetails : undefined,
    prepareGrass: managed ? () => advanceGrassDetails(true) : undefined,
    batchPaths: batch ? () => batchPathParts(group, tracker) : undefined,
    batchPathSteps: batch ? () => batchPathPartSteps(group, tracker) : undefined,
    animate(elapsedSec, rain) {
      fluid.animate(elapsedSec, rain)
      waterfalls.animate(elapsedSec)
    },
    *patchPropContacts(before, next) {
      const changes = propContactChanges(before, next)
      if (!changes) return false
      if (natural && changes.length) {
        const field = createNaturalField(next)
        yield
        yield* natural.patch(next, field, changes)
        currentView = next
        currentField = field
        grass?.updateContacts(next, field, changes)
      }
      return true
    },
    fluidSurfaces: fluid.surfaces, fluidEffects: waterfalls.meshes,
    get hasFluidRefraction() { return fluid.hasRefraction },
    get pendingFluidDetails() { return fluid.pendingDetails },
    setFluidRefraction: fluid.setRefraction,
    setFluidFeatures: fluid.setFeatures,
    get allowFluidReflection() { return fluidDebug === 'surface' && !view.privacyMasks.length && fluid.allowReflection },
    setFluidSky: fluid.setSky,
    setFluidDebug(debug) {
      fluidDebug = debug
      fluid.setDebug(debug)
      for (const mesh of waterfalls.meshes) mesh.visible = debug === 'surface'
    },
    setFluidDecorations: fluid.setDecorations, setFluidDetail: fluid.setDetail,
  }
}
