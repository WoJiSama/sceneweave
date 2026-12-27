import type { RenderCamera } from './render-camera.js'
import earcut from 'earcut'
import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type {
  BuildingV2, DerivedFoundationV2, EmbeddedAssetV2, MaterialTriple, OpeningV2, PointMm, RelationStyle3D, RoofMaterialKind, RoofMode, RoomV2, SurfaceAssetRefV2,
  SpatialQueryV2, ThemePack3D, TownFrontageStyle3D, TownMaterialsContext, TownRoofTone, WallV2, WorldViewV2,
} from '@sceneweave/core'
import { layoutBuildingDetails, pointInResolvedMask, resolveBuildingProfile, resolveWeathering, usesBuildingRoofProfile, weatheringStrength } from '@sceneweave/core'
import { createRoofShelter, createTerrainProvider, hasNonZeroHeightfield, type RoofDeck, type RoofShelter, type TerrainProviderV2 } from '@sceneweave/terrain'
import type { SurfaceTextureMode } from './engine.js'
import { finishBuild, type BuildSteps } from './build-steps.js'
import type { EffectFrame } from './effect-frame.js'
import { RoofTileLod, roofTileRecipe, type ArchitectureDetailMetrics } from './roof-tiles.js'
import { BuildingPartLod } from './building-lod.js'
import { mountRelationGate } from './relation-gate.js'
import { relationBuildingStyle } from './relation-building-details.js'
import {
  addBuildingDetails, addChimneyVent, facadeFaceFinish, usesBuildingFacadeStyle, usesBuildingRoofChimney,
  type SampleBuildingRoof,
} from './building-details.js'
import type { BuildingDetailMaterials } from './building-detail-meshes.js'
import { type PackResolver } from './pack-context.js'
import { updateSurfaceNormals } from './surface-normals.js'
import { cloneSurfaceTexture, loadSurfaceTexture } from './surface-image.js'
import type { ResourceTracker } from './resource-tracker.js'
import { registerRockPreparation } from './rock-pbr-resources.js'
import {
  addTownGables, addTownStoreys, addTownTerrace, planTownRooms, townOutline,
  type NeighbourRoofHeight, type TownArchContext, type TownPalette, type TownRoomPlan,
} from './town-frontage.js'
import {
  hideNamedChildren, isPackAssetInstalled, mountArchAsset, mountEmbeddedOpeningGlb, mountExplicitArchFile, mountPairedArchAssets,
  type ArchAssetBounds,
} from './arch-assets.js'
import { getPackAssetManifest } from './prop-adapter.js'
import { addWallFacadeDetails, facadeCornerClearance, prepareWallFacades, type FacadeCorner, type WallEnd, type WallFacade } from './wall-facade.js'
import {
  addBattlementParapet, buildExtendedRoofProfile, buildValleyFlashingMesh, clipRoofGeometryAgainstNeighbours,
  isRoofDeckStyle, roofHidesPoint, roofSegmentCuts, sampleRoofSurface, type RoofEnvelope3D,
} from './roof-miter.js'
import { buildRoundTowerRoofAndDetails, prepareRoundTowerEnvelope, type RoundTowerSpec } from './round-tower.js'

export type ThreeThemePack = ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture>
export type PlanPoint = [x: number, z: number]
export type PlanRing = PlanPoint[]
type PlanPolygon = PlanRing[]
type Height = number | ((x: number, z: number) => number)
type Tiling = [number, number]

export interface ArchitectureExteriorLight {
  id: string
  position: THREE.Vector3
  radius: number
  type: 'lantern' | 'window'
  exteriorOnly?: boolean
  color?: string
}

export type RegisterExteriorLight = (id: string, position: THREE.Vector3, type: ArchitectureExteriorLight['type'],
  width?: number, color?: string) => void

export interface ArchitectureScene {
  group: THREE.Group
  readonly roofShelter?: RoofShelter
  readonly exteriorLights?: readonly ArchitectureExteriorLight[]
  applyRoofMode(mode: RoofMode, cameraPosition: THREE.Vector3, blend?: number): void
  setWindowLighting(color: THREE.ColorRepresentation, intensity: number): void
  updateWind(seconds: number, direction: THREE.Vector2, sway: number, spatial?: SpatialQueryV2): void
  updateDetails?(camera: RenderCamera, frame: EffectFrame): ArchitectureDetailMetrics
}

function planPoint({ x, y }: PointMm): PlanPoint {
  return [x / 1000, y / 1000]
}

export function planRing(points: PointMm[]): PlanRing {
  return openRing(points.map(planPoint))
}

export function footprintRing(points: PointMm[]): PlanRing {
  // A footprint must enclose more than one square millimetre to support a floor, roof or terrain surface.
  return polygonRing(points.map(planPoint), 1e-6)
}

function sameVertex(a: PlanPoint, b: PlanPoint): boolean {
  return Math.fround(a[0]) === Math.fround(b[0]) && Math.fround(a[1]) === Math.fround(b[1])
}

export function openRing(ring: PlanRing): PlanRing {
  const points: PlanRing = []
  for (const point of ring) {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return []
    if (!points.length || !sameVertex(point, points[points.length - 1])) points.push(point)
  }
  if (points.length > 1 && sameVertex(points[0], points[points.length - 1])) points.pop()
  return points
}

export function ringArea(ring: PlanRing): number {
  let twiceArea = 0
  for (let i = 2; i < ring.length; i++) {
    const [ax, az] = ring[i - 1], [bx, bz] = ring[i], [x, z] = ring[0]
    twiceArea += (ax - x) * (bz - z) - (az - z) * (bx - x)
  }
  return twiceArea / 2
}

function polygonRing(ring: PlanRing, minimumArea = 0): PlanRing {
  const points = openRing(ring)
  const outline = points.filter(([x, z], i) => {
    const a = points[(i + points.length - 1) % points.length], b = points[(i + 1) % points.length]
    const dx = b[0] - a[0], dz = b[1] - a[1]
    // Drop only intermediate points on a straight run, within a micrometre of its chord.
    return (x - a[0]) * (x - b[0]) + (z - a[1]) * (z - b[1]) > 0
      || Math.abs((x - a[0]) * dz - (z - a[1]) * dx) > 1e-6 * Math.hypot(dx, dz)
  })
  return Math.abs(ringArea(outline)) > minimumArea ? outline : []
}

export function pointInRing(x: number, z: number, ring: PlanRing): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [aX, aZ] = ring[i]
    const [bX, bZ] = ring[j]
    if ((aZ > z) !== (bZ > z) && x < aX + (bX - aX) * (z - aZ) / (bZ - aZ)) inside = !inside
  }
  return inside
}

function edgeNormals(ring: PlanRing): PlanRing {
  return ring.map(([x, z], i) => {
    const next = ring[(i + 1) % ring.length]
    const dx = next[0] - x, dz = next[1] - z, length = Math.hypot(dx, dz)
    return length ? [dz / length, -dx / length] : [0, 0]
  })
}

function miterPoint([x, z]: PlanPoint, before: PlanPoint, after: PlanPoint, distance: number): PlanPoint {
  const nx = before[0] + after[0], nz = before[1] + after[1]
  const length = Math.hypot(nx, nz)
  if (!length) return [x + after[0] * distance, z + after[1] * distance]
  // The unit bisector projects length / 2 onto either edge normal. Limit its travel to two overhangs.
  const travel = distance * Math.min(2, 2 / length)
  return [x + nx / length * travel, z + nz / length * travel]
}

export function offsetRing(ring: PlanRing, distance: number): PlanRing {
  const normals = edgeNormals(ring), signed = distance * Math.sign(ringArea(ring))
  return ring.map((p, i) => miterPoint(p, normals[(i + ring.length - 1) % ring.length], normals[i], signed))
}

export function triangulate(rings: PlanPolygon): { points: PlanRing; indices: number[] } {
  const points: PlanRing = []
  const holes: number[] = []
  for (const [i, ring] of rings.entries()) {
    const outline = polygonRing(ring)
    if (!outline.length) {
      if (i === 0) return { points, indices: [] }
      continue
    }
    if (i) holes.push(points.length)
    points.push(...outline)
  }
  return { points, indices: earcut(points.flat(), holes, 2) }
}

function heightAt(height: Height, x: number, z: number): number {
  return typeof height === 'number' ? height : height(x, z)
}

export function surfaceGeometry(rings: PlanPolygon, height: Height, repeat: Tiling = [1, 1], upward = true): THREE.BufferGeometry {
  const { points, indices } = triangulate(rings)
  const positions: number[] = []
  const uvs: number[] = []
  for (const [x, z] of points) {
    positions.push(x, heightAt(height, x, z), z)
    uvs.push(x / repeat[0], z / repeat[1])
  }
  return meshGeometry(positions, uvs, indices, upward)
}

export function meshGeometry(positions: number[] | Float32Array, uvs: number[] | Float32Array, indices: number[], upward?: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  const position = positions instanceof Float32Array ? new THREE.BufferAttribute(positions, 3) : new THREE.Float32BufferAttribute(positions, 3)
  geometry.setAttribute('position', position)
  // Grid cuts, flush skirts and ramp landings can coincide after conversion to GPU coordinates.
  const p = position.array
  let drawable: number[] | undefined
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const bx = p[b] - p[a], by = p[b + 1] - p[a + 1], bz = p[b + 2] - p[a + 2]
    const cx = p[c] - p[a], cy = p[c + 1] - p[a + 1], cz = p[c + 2] - p[a + 2]
    const normalY = bz * cx - bx * cz
    if (normalY === 0 && (upward !== undefined || (by * cz === bz * cy && bx * cy === by * cx))) {
      drawable ??= indices.slice(0, i)
    } else if (upward !== undefined && (normalY > 0) !== upward) {
      drawable ??= indices.slice(0, i)
      drawable.push(indices[i], indices[i + 2], indices[i + 1])
    } else if (drawable) drawable.push(indices[i], indices[i + 1], indices[i + 2])
  }
  geometry.setAttribute('uv', uvs instanceof Float32Array ? new THREE.BufferAttribute(uvs, 2) : new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(drawable ?? indices)
  if (position.count > 4096) updateSurfaceNormals(geometry)
  else geometry.computeVertexNormals()
  return geometry
}

export function ringStrip(
  lower: PlanRing, upper: PlanRing, low: Height, high: Height, repeat: Tiling = [1, 1], reverse = false,
): THREE.BufferGeometry {
  return finishBuild(ringStripSteps(lower, upper, low, high, repeat, reverse))
}

function* ringStripSteps(lower: PlanRing, upper: PlanRing, low: Height, high: Height, repeat: Tiling = [1, 1], reverse = false) {
  if (lower.length < 3 || lower.length !== upper.length) return meshGeometry([], [], [])
  const positions = new Float32Array(lower.length * 12)
  const uvs = new Float32Array(lower.length * 8)
  const indices: number[] = []
  // Adjacent faces split their UVs and normals, but share exactly the same
  // height sample. A foundation sample can traverse a full geological column.
  const low0 = heightAt(low, ...lower[0]), high0 = heightAt(high, ...upper[0])
  let ay = low0, by = high0
  let distance = 0
  for (let i = 0; i < lower.length; i++) {
    if (i && i % 64 === 0) yield
    const j = (i + 1) % lower.length
    const a = lower[i], b = upper[i], c = lower[j], d = upper[j]
    const cy = j ? heightAt(low, ...c) : low0, dy = j ? heightAt(high, ...d) : high0
    const end = distance + Math.hypot(d[0] - b[0], d[1] - b[1])
    const vertex = i * 4
    positions.set([a[0], ay, a[1], b[0], by, b[1], c[0], cy, c[1], d[0], dy, d[1]], i * 12)
    uvs.set([distance / repeat[0], ay / repeat[1], distance / repeat[0], by / repeat[1],
      end / repeat[0], cy / repeat[1], end / repeat[0], dy / repeat[1]], i * 8)
    if (reverse) indices.push(vertex, vertex + 2, vertex + 1, vertex + 1, vertex + 2, vertex + 3)
    else indices.push(vertex, vertex + 1, vertex + 2, vertex + 1, vertex + 3, vertex + 2)
    ay = cy
    by = dy
    distance = end
  }
  return meshGeometry(positions, uvs, indices)
}

export function surfaceMaterial(triple: MaterialTriple<THREE.Texture>, tracker: ResourceTracker): THREE.MeshStandardMaterial {
  for (const texture of [triple.map, triple.bumpMap, triple.normalMap, triple.roughnessMap]) {
    if (texture) tracker.trackSharedTexture(texture)
  }
  return tracker.trackMaterial(new THREE.MeshStandardMaterial({
    map: triple.map ?? null,
    bumpMap: triple.bumpMap ?? null,
    normalMap: triple.normalMap ?? null,
    ...(triple.normalScale && { normalScale: new THREE.Vector2(...triple.normalScale) }),
    roughnessMap: triple.roughnessMap ?? null,
    color: triple.color,
    roughness: triple.roughness,
    metalness: triple.metalness,
    bumpScale: triple.bumpScale ?? 0.035,
    transparent: triple.transparent ?? (triple.opacity !== undefined && triple.opacity < 1),
    opacity: triple.opacity ?? 1,
    emissive: triple.emissive ?? 0,
    emissiveIntensity: triple.emissiveIntensity ?? 1,
  }))
}

export function embeddedAssetUrl(asset: EmbeddedAssetV2 | undefined): string | undefined {
  if (!asset || typeof asset.dataUrl !== 'string') return undefined
  const url = asset.dataUrl
  if (url.startsWith('blob:')) {
    return /^blob:(?:null\/|[a-z][a-z0-9+.-]*:)\S+$/i.test(url) && URL.canParse(url) ? url : undefined
  }
  const prefix = `data:${asset.mimeType};base64,`
  if (!url.startsWith(prefix)) return undefined
  const payload = url.slice(prefix.length)
  const remainder = payload.length % 4
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
  if (payload.length <= padding || remainder === 1 || (remainder !== 0 && padding)) return undefined
  if (/[^A-Za-z0-9+/]/.test(payload.slice(0, payload.length - padding))) return undefined
  return url
}

interface SurfaceTextureLoad {
  texture?: THREE.Texture
  onErrors?: (() => void)[]
  onLoads?: (() => void)[]
  wait?: () => void
}

const surfaceTextures = new WeakMap<ResourceTracker, WeakMap<EmbeddedAssetV2, Map<string, SurfaceTextureLoad | null>>>()

export function loadEmbeddedSurfaceTexture(
  view: WorldViewV2, assetId: string | undefined, tracker: ResourceTracker, repeat: Tiling = [1, 1], onError?: () => void,
  onLoad?: () => void,
): THREE.Texture | undefined {
  if (!assetId || typeof document === 'undefined' || tracker.isDisposed()) return undefined
  const asset = view.assets[assetId]
  if (!asset?.mimeType?.startsWith('image/')) return undefined
  let cache = surfaceTextures.get(tracker)
  if (!cache) {
    cache = new WeakMap()
    surfaceTextures.set(tracker, cache)
  }
  let variants = cache.get(asset)
  if (!variants) {
    variants = new Map()
    cache.set(asset, variants)
  }
  const repeatKey = repeat.join(',')
  const existing = variants.get(repeatKey)
  if (existing !== undefined) {
    if (existing?.wait) {
      if (onError) (existing.onErrors ??= []).push(onError)
      if (onLoad) {
        (existing.onLoads ??= []).push(onLoad)
        existing.wait()
      }
    }
    return existing?.texture
  }
  const url = embeddedAssetUrl(asset)
  if (!url) return undefined

  const load: SurfaceTextureLoad = { onErrors: onError ? [onError] : [], onLoads: onLoad && [onLoad] }
  let deadline: ReturnType<typeof setTimeout> | undefined
  let resolve: (() => void) | undefined
  const clearHandlers = () => {
    clearTimeout(deadline)
    load.onErrors = load.onLoads = load.wait = undefined
    resolve?.()
  }
  const onDecoded = () => {
    const ready = load.onLoads
    clearHandlers()
    if (ready && !tracker.isDisposed()) for (const notify of ready) notify()
  }
  const onLoadError = () => {
    if (!load.wait) return
    variants.set(repeatKey, null)
    const fallbacks = load.onErrors ?? []
    clearHandlers()
    if (tracker.isDisposed()) return
    for (const fallback of fallbacks) fallback()
    if (load.texture) tracker.disposeTexture(load.texture)
  }
  load.wait = () => {
    if (deadline !== undefined) return
    const ready = new Promise<void>(done => { resolve = done })
    registerRockPreparation(tracker, ready)
    deadline = setTimeout(onLoadError, 4_000)
  }
  if (onLoad) load.wait()
  try {
    const texture = new THREE.TextureLoader().load(url, onDecoded, undefined, onLoadError)
    if (variants.get(repeatKey) === null) {
      texture.dispose()
      return undefined
    }
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.colorSpace = THREE.SRGBColorSpace
    // Plan Y maps to world Z, so increasing V follows the image's rows.
    texture.flipY = false
    texture.anisotropy = 4
    texture.repeat.set(...repeat)
    texture.addEventListener('dispose', clearHandlers)
    load.texture = tracker.trackTexture(texture)
    variants.set(repeatKey, load)
    return texture
  } catch {
    clearHandlers()
    variants.set(repeatKey, null)
    return undefined
  }
}

export function texturedSurfaceMaterial(
  triple: MaterialTriple<THREE.Texture>, tracker: ResourceTracker, view: WorldViewV2, assetId: string | undefined,
  mode: SurfaceTextureMode, embeddedTileMeters: Tiling, embeddedBumpFactor: number,
  onUpdated?: () => void,
): THREE.MeshStandardMaterial {
  const material = surfaceMaterial(triple, tracker)
  material.userData.surfaceSource = 'pure-3d'
  if (mode === 'pure-3d') return material

  // Keep the pack's UV scale for the bump and roughness channels.
  const [uMeters, vMeters] = triple.repeatMeters ?? [1, 1]
  const bumpScale = material.bumpScale
  const map = loadEmbeddedSurfaceTexture(view, assetId, tracker, [uMeters / embeddedTileMeters[0], vMeters / embeddedTileMeters[1]], () => {
    material.map = triple.map ?? null
    material.color.set(triple.color)
    material.bumpScale = bumpScale
    material.userData.surfaceSource = 'pure-3d'
    material.needsUpdate = true
    onUpdated?.()
  }, onUpdated)
  if (map) {
    material.map = map
    material.color.set('#ffffff')
    material.bumpScale *= embeddedBumpFactor
    material.userData.surfaceSource = 'blend-2d'
  }
  return material
}

const packAssetBaseUrl = `${import.meta.env?.BASE_URL ?? '/'}assets/packs/`
const packTextureRequests = new Map<string, Promise<THREE.Texture | null>>()
const readyPackTextures = new Map<string, THREE.Texture>()

export function clearPackSurfaceTextureCache(): void {
  for (const map of readyPackTextures.values()) map.dispose()
  packTextureRequests.clear()
  readyPackTextures.clear()
}

function loadPackTextureCached(url: string, colorSpace: THREE.ColorSpace): Promise<THREE.Texture | null> {
  if (typeof document === 'undefined') return Promise.resolve(null)
  let request = packTextureRequests.get(url)
  if (!request) {
    request = new Promise<THREE.Texture | null>(resolve => {
      try {
        loadSurfaceTexture(THREE,
          url,
          loaded => {
            if (packTextureRequests.get(url) !== request) { loaded.dispose(); resolve(null); return }
            loaded.colorSpace = colorSpace
            loaded.wrapS = loaded.wrapT = THREE.RepeatWrapping
            loaded.anisotropy = 4
            readyPackTextures.set(url, loaded)
            resolve(loaded)
          },
          () => resolve(null),
        )
      } catch {
        resolve(null)
      }
    })
    packTextureRequests.set(url, request)
  }
  return request
}

function clonePackTextureForMaterial(
  base: THREE.Texture, repeat: Tiling, tracker: ResourceTracker,
): THREE.Texture {
  tracker.trackSharedTexture(base)
  const copy = tracker.trackTexture(cloneSurfaceTexture(base))
  copy.wrapS = copy.wrapT = THREE.RepeatWrapping
  copy.colorSpace = base.colorSpace
  copy.anisotropy = base.anisotropy
  copy.repeat.set(repeat[0], repeat[1])
  return copy
}

/**
 * Resolve a procedural material upgraded by an explicit `SurfaceAssetRefV2` (pack PBR or embedded image),
 * or legacy `floorTextureAssetId` / `textureAssetId` when present. Falls back cleanly to procedural material
 * when offline or when a pack is not installed (zero 404s).
 */
export function resolveSurfaceAssetMaterial(
  triple: MaterialTriple<THREE.Texture>,
  ref: SurfaceAssetRefV2 | null | undefined,
  view: WorldViewV2,
  tracker: ResourceTracker,
  mode: SurfaceTextureMode,
  legacyAssetId?: string,
  embeddedTileMeters: Tiling = triple.repeatMeters ?? [2, 2],
  embeddedBumpFactor = 0.55,
  onUpdated?: () => void,
): THREE.MeshStandardMaterial {
  if (!ref) {
    return texturedSurfaceMaterial(triple, tracker, view, legacyAssetId, mode, embeddedTileMeters, embeddedBumpFactor, onUpdated)
  }
  const [uBase, vBase] = triple.repeatMeters ?? [1, 1]
  if (ref.source === 'embedded') {
    const material = surfaceMaterial(triple, tracker)
    const tileM = ref.tileSizeMm && ref.tileSizeMm > 0 ? ref.tileSizeMm / 1000 : undefined
    const tileU = tileM ?? (embeddedTileMeters[0] || 2)
    const tileV = tileM ?? (embeddedTileMeters[1] || 2)
    const bumpScale = material.bumpScale
    const map = loadEmbeddedSurfaceTexture(view, ref.assetId, tracker, [uBase / tileU, vBase / tileV], () => {
      material.map = triple.map ?? null
      material.color.set(triple.color)
      material.bumpScale = bumpScale
      material.userData.surfaceSource = 'pure-3d'
      material.needsUpdate = true
      onUpdated?.()
    }, onUpdated)
    if (map) {
      material.map = map
      material.color.set('#ffffff')
      material.bumpScale *= embeddedBumpFactor
      material.userData.surfaceSource = 'embedded-surface'
      material.userData.surfaceAssetRef = ref
    }
    return material
  }
  const material = surfaceMaterial(triple, tracker)
  material.userData.surfaceSource = 'pure-3d'
  if (!isPackAssetInstalled(ref.packId) || tracker.isDisposed()) return material
  const manifestPromise = getPackAssetManifest(ref.packId)
  if (!manifestPromise) return material
  const applyEntry = (
    colorTex: THREE.Texture, normalTex: THREE.Texture | null, roughTex: THREE.Texture | null, repeat: Tiling,
  ) => {
    material.map = clonePackTextureForMaterial(colorTex, repeat, tracker)
    if (normalTex) {
      material.normalMap = clonePackTextureForMaterial(normalTex, repeat, tracker)
      material.bumpMap = null
    }
    if (roughTex) {
      material.roughnessMap = clonePackTextureForMaterial(roughTex, repeat, tracker)
    }
    material.color.set('#ffffff')
    material.userData.surfaceSource = 'pack-pbr'
    material.userData.surfaceAssetRef = ref
    material.needsUpdate = true
    onUpdated?.()
  }
  void manifestPromise.then(async manifest => {
    if (!manifest?.textures || tracker.isDisposed()) return
    const entry = manifest.textures[ref.surfaceKey]
    if (!entry) return
    const tileM = ref.tileSizeMm && ref.tileSizeMm > 0 ? ref.tileSizeMm / 1000 : undefined
    const targetU = tileM ?? entry.repeatMeters?.[0] ?? 2
    const targetV = tileM ?? entry.repeatMeters?.[1] ?? 2
    const repeat: Tiling = [uBase / targetU, vBase / targetV]
    const colorUrl = `${packAssetBaseUrl}${ref.packId}/${entry.color}`
    const normalUrl = entry.normal ? `${packAssetBaseUrl}${ref.packId}/${entry.normal}` : undefined
    const roughUrl = entry.roughness ? `${packAssetBaseUrl}${ref.packId}/${entry.roughness}` : undefined
    const readyColor = readyPackTextures.get(colorUrl)
    if (readyColor && (!normalUrl || readyPackTextures.has(normalUrl)) && (!roughUrl || readyPackTextures.has(roughUrl))) {
      applyEntry(readyColor, normalUrl ? readyPackTextures.get(normalUrl) ?? null : null,
        roughUrl ? readyPackTextures.get(roughUrl) ?? null : null, repeat)
      return
    }
    const [colorTex, normalTex, roughTex] = await Promise.all([
      loadPackTextureCached(colorUrl, THREE.SRGBColorSpace),
      normalUrl ? loadPackTextureCached(normalUrl, THREE.NoColorSpace) : Promise.resolve(null),
      roughUrl ? loadPackTextureCached(roughUrl, THREE.NoColorSpace) : Promise.resolve(null),
    ])
    if (!colorTex || tracker.isDisposed() || readyPackTextures.get(colorUrl) !== colorTex) return
    applyEntry(colorTex, normalTex, roughTex, repeat)
  }).catch(() => {
    // Offline or missing pack texture falls back cleanly to procedural material.
  })
  return material
}

export function addMesh<T extends THREE.Material | THREE.Material[]>(
  parent: THREE.Object3D, name: string, geometry: THREE.BufferGeometry, material: T,
): THREE.Mesh<THREE.BufferGeometry, T> {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.castShadow = true
  mesh.receiveShadow = true
  parent.add(mesh)
  return mesh
}

export function addBox(
  parent: THREE.Object3D, name: string, size: [number, number, number], position: [number, number, number],
  material: THREE.Material | THREE.Material[],
): THREE.Mesh {
  const mesh = addMesh(parent, name, new THREE.BoxGeometry(...size), material)
  mesh.position.set(...position)
  return mesh
}

export function addBeam(
  parent: THREE.Object3D, name: string, start: THREE.Vector3, end: THREE.Vector3, height: number, depth: number,
  material: THREE.Material,
): THREE.Mesh {
  const direction = end.clone().sub(start)
  const midpoint = start.clone().lerp(end, 0.5)
  const beam = addBox(parent, name, [direction.length(), height, depth], midpoint.toArray(), material)
  beam.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), direction.normalize())
  return beam
}

type WallPalette = {
  shapes: ReturnType<typeof wallShapes>
  exterior: THREE.MeshStandardMaterial
  interior: THREE.MeshStandardMaterial
  panel: THREE.MeshStandardMaterial
  cap: THREE.MeshStandardMaterial
  trim: THREE.MeshStandardMaterial
  iron: THREE.MeshStandardMaterial
  exteriorTriple: MaterialTriple<THREE.Texture>
  repeat: [Tiling, Tiling, Tiling]
}

// One geometry pool per wall finish and architecture build. Door pivots,
// wall cuts, picking IDs and visibility still belong to individual meshes.
function wallShapes() {
  const boxes = new Map<string, THREE.BoxGeometry>()
  const rings = new Map<number, THREE.TorusGeometry>()
  return {
    solids: new Map<string, THREE.BufferGeometry>(),
    trimBox(parent: THREE.Object3D, name: string, size: [number, number, number], position: [number, number, number], material: THREE.Material) {
      const key = size.join('/')
      let geometry = boxes.get(key)
      if (!geometry) boxes.set(key, geometry = new THREE.BoxGeometry(...size))
      const mesh = addMesh(parent, name, geometry, material)
      mesh.position.set(...position)
      return mesh
    },
    handle(trim: number) {
      let geometry = rings.get(trim)
      if (!geometry) rings.set(trim, geometry = new THREE.TorusGeometry(trim * 0.52, trim * 0.12, 6, 14))
      return geometry
    },
  }
}

type RoofPalette = {
  tile(kind: RoofMaterialKind): { material: THREE.MeshStandardMaterial; triple: MaterialTriple<THREE.Texture>; repeat?: Tiling }
  flue(): THREE.MeshStandardMaterial
}

function buildWallPalette(pack: ThreeThemePack, style: WallV2['style'], tracker: ResourceTracker, separatePanels: boolean): WallPalette {
  const { exterior, interior, cap, trimColor } = pack.getWallMaterials(THREE, style)
  const inside = surfaceMaterial(interior, tracker)
  return {
    shapes: wallShapes(),
    exterior: surfaceMaterial(exterior, tracker),
    interior: inside,
    // Only reserve a second material when a layer may customise wall faces.
    // Otherwise doors and gables can share the existing interior draw.
    panel: separatePanels ? surfaceMaterial(interior, tracker) : inside,
    cap: surfaceMaterial(cap, tracker),
    trim: tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: trimColor, roughness: 0.78 })),
    iron: tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#34302a', metalness: 0.72, roughness: 0.44 })),
    exteriorTriple: exterior,
    repeat: [exterior.repeatMeters ?? [1, 1], interior.repeatMeters ?? [1, 1], cap.repeatMeters ?? [1, 1]],
  }
}

function buildRoofPalette(pack: ThreeThemePack, tracker: ResourceTracker): RoofPalette {
  const tiles = new Map<RoofMaterialKind, ReturnType<RoofPalette['tile']>>()
  let flue: THREE.MeshStandardMaterial | undefined
  return {
    tile(kind) {
      const current = tiles.get(kind)
      if (current) return current
      const triple = pack.getRoofMaterial(THREE, kind)
      const tile = { material: surfaceMaterial(triple, tracker), triple, repeat: triple.repeatMeters }
      tiles.set(kind, tile)
      return tile
    },
    flue() {
      return flue ??= tracker.trackMaterial(new THREE.MeshStandardMaterial({
        color: '#211814', emissive: '#ee7a35', emissiveIntensity: 0.38, roughness: 0.96,
      }))
    },
  }
}

function townPalettes(
  pack: ThreeThemePack, tracker: ResourceTracker, weatheringLevel: TownMaterialsContext['weatheringLevel'],
  frontageStyle?: TownFrontageStyle3D,
) {
  const palettes = new Map<string, TownPalette>()
  const materials = new Map<string, THREE.MeshStandardMaterial>()
  const getMaterial = (triple: MaterialTriple<THREE.Texture>) => {
    const key = JSON.stringify([
      triple.map?.id, triple.bumpMap?.id, triple.normalMap?.id, triple.normalScale, triple.roughnessMap?.id, triple.color, triple.roughness,
      triple.metalness, triple.bumpScale, triple.transparent, triple.opacity, triple.emissive, triple.emissiveIntensity, triple.repeatMeters,
    ])
    const current = materials.get(key)
    if (current) return current
    const material = surfaceMaterial(triple, tracker)
    materials.set(key, material)
    return material
  }
  const surface = (triple: MaterialTriple<THREE.Texture>) => ({ material: getMaterial(triple), repeat: triple.repeatMeters })
  const solid = (color: string, roughness: number, metalness = 0) => getMaterial({ color, roughness, metalness })
  return (style: WallV2['style'], tone: TownRoofTone, material: RoofMaterialKind, variant = 0): TownPalette => {
    const key = `${pack.id}/${style}/${tone}/${material}/${weatheringLevel}/${variant}`
    const current = palettes.get(key)
    if (current) return current
    const styled = pack.getTownMaterials?.(THREE, style, tone, { roofMaterial: material, weatheringLevel, variant })
    const fallback = !styled && pack.getWallMaterials(THREE, style)
    const wall = styled?.wall ?? (fallback ? fallback.exterior : { color: '#d7c9b7', roughness: 0.86, metalness: 0 })
    const trim = styled?.trimColor ?? (fallback ? fallback.trimColor : '#4a392f')
    const sill = styled?.sillColor ?? '#c6b9a5'
    const palette = {
      wall: surface(wall),
      upperWall: styled?.upperWall && surface(styled.upperWall),
      roof: surface(styled?.roof ?? pack.getRoofMaterial(THREE, material)),
      terrace: surface(styled?.terrace ?? pack.getSurfaceMaterial(THREE, 'stone-floor')),
      get garden() {
        const lawn = styled && pack.getTownGroundMaterial?.(THREE, 'ground-grass')
        return lawn && getMaterial(lawn)
      },
      trim: solid(trim, 0.84),
      beam: solid(styled?.beamColor ?? trim, 0.94),
      roofTrim: solid(frontageStyle?.roofTrimColor ?? styled?.beamColor ?? trim, 0.9),
      groundDado: styled?.groundDado && surface(styled.groundDado),
      sill: solid(sill, 0.84),
      partition: solid('#e8e0d3', 0.94),
      door: solid(styled?.doorColor ?? trim, 0.72),
      glass: solid(styled?.glassColor ?? '#657884', 0.26, 0.18),
      iron: solid(styled?.ironColor ?? '#393839', 0.68, 0.22),
      foliage: pack.fluidStyle?.foliage.length ? solid(pack.fluidStyle.foliage[0], 0.95) : undefined,
    }
    palettes.set(key, palette)
    return palette
  }
}

function exteriorSign(wall: WallV2, view: WorldViewV2, dx: number, dz: number): number {
  const x = (wall.startMm.x + wall.endMm.x) / 2000
  const z = (wall.startMm.y + wall.endMm.y) / 2000
  const room = view.rooms.find(candidate => candidate.id === wall.roomIds[0])
  const ring = room ? planRing(room.polygonMm) : []
  const probe = wall.thicknessMm / 2000 + 0.015
  const leftInside = pointInRing(x - dz * probe, z + dx * probe, ring)
  const rightInside = pointInRing(x + dz * probe, z - dx * probe, ring)
  if (leftInside !== rightInside) return leftInside ? -1 : 1

  const center = ring.length ? {
    x: ring.reduce((sum, point) => sum + point[0], 0) / ring.length,
    z: ring.reduce((sum, point) => sum + point[1], 0) / ring.length,
  } : { x: (view.boundsMm.x + view.boundsMm.width / 2) / 1000, z: (view.boundsMm.y + view.boundsMm.height / 2) / 1000 }
  return (x - center.x) * -dz + (z - center.z) * dx >= 0 ? 1 : -1
}

const hiddenProceduralWindowParts = new Set([
  'left-jamb', 'right-jamb', 'header-trim', 'town-opening-lintel', 'window-sill-ledge', 'window-mullion', 'town-window-shutter',
  'window-bar', 'window-arch-trim', 'window-casement-left', 'window-casement-right', 'window-shutter-left', 'window-shutter-right',
])
const hiddenProceduralDoorFrameParts = new Set(['left-jamb', 'right-jamb', 'header-trim', 'town-opening-lintel', 'archway-header'])
const hiddenProceduralDoorLeafParts = new Set([
  'wood-door', 'inset-door-panel', 'iron-strap-hinge', 'iron-ring-handle',
  'gate-bar', 'gate-crossbar', 'glass-door-pane', 'glass-door-stile', 'glass-door-rail',
])

function doorSwingAngleRad(opening: OpeningV2, outward: number, hingeSide: 'left' | 'right'): number {
  const outFace = outward || 1
  const swingDirection = opening.swingDirection ?? 'outward'
  const swingFace = swingDirection === 'inward' ? -outFace : outFace
  // Right-handed Y-up: +X rotates to +Z with negative angle; -X rotates to +Z with positive angle.
  const hingeSign = hingeSide === 'right' ? 1 : -1
  return THREE.MathUtils.degToRad(72 * swingFace * hingeSign)
}

function addEmbeddedImageSlab(
  parent: THREE.Object3D, name: string, width: number, height: number, depth: number,
  x: number, y: number, view: WorldViewV2, assetId: string, tracker: ResourceTracker,
): THREE.Mesh | undefined {
  const map = loadEmbeddedSurfaceTexture(view, assetId, tracker, [1, 1])
  if (!map) return undefined
  map.flipY = true
  map.needsUpdate = true
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({
    map,
    color: '#ffffff',
    roughness: 0.72,
    metalness: 0.05,
    alphaTest: 0.1,
    transparent: true,
    side: THREE.DoubleSide,
  }))
  const slab = addBox(parent, name, [width, height, depth], [x, y, 0], material)
  slab.castShadow = true
  slab.receiveShadow = true
  return slab
}

function addArchedTrim(
  parent: THREE.Object3D, name: string, center: number, springY: number, radius: number,
  depth: number, thickness: number, material: THREE.Material, tracker: ResourceTracker,
): void {
  const segments = 8
  const group = new THREE.Group()
  group.name = name
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI
    const a1 = ((i + 1) / segments) * Math.PI
    const x0 = center - Math.cos(a0) * radius
    const y0 = springY + Math.sin(a0) * radius
    const x1 = center - Math.cos(a1) * radius
    const y1 = springY + Math.sin(a1) * radius
    const beam = addBeam(group, name, new THREE.Vector3(x0, y0, 0), new THREE.Vector3(x1, y1, 0), thickness, depth, material)
    tracker.trackGeometry(beam.geometry)
  }
  parent.add(group)
}

function addOpening(
  wall: THREE.Group, opening: OpeningV2, openingBounds: { left: number; right: number; sill: number; head: number },
  thickness: number, palette: WallPalette, glass: THREE.Material, outward: number,
  marker?: THREE.Material, town?: TownPalette, wallLength?: number,
  frontageStyle?: TownFrontageStyle3D, arch?: TownArchContext, archSeed = 0,
  view?: WorldViewV2, wallId?: string, customFacade = false,
  physicalGate?: { style: RelationStyle3D; wallHeight: number; twoSided: boolean; registerLight?: RegisterExteriorLight },
): void {
  const { left, right, sill, head } = openingBounds
  const width = right - left
  const height = head - sill
  const center = (left + right) / 2
  const openingGroup = new THREE.Group()
  openingGroup.name = opening.kind === 'window' ? 'window-frame' : 'door-frame'
  openingGroup.userData.openingId = opening.id
  if (wallId) openingGroup.userData.pickTarget = { kind: 'opening' as const, id: opening.id, wallId }
  wall.add(openingGroup)

  const style = opening.style
  const tracker = arch?.tracker
  if (style === 'cavern-mouth') {
    const rockMaterial = tracker
      ? tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#4d4741', roughness: 0.95, metalness: 0.02 }))
      : new THREE.MeshStandardMaterial({ color: '#4d4741', roughness: 0.95, metalness: 0.02 })
    const rockDarkMaterial = tracker
      ? tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#3b3530', roughness: 0.96, metalness: 0.02 }))
      : new THREE.MeshStandardMaterial({ color: '#3b3530', roughness: 0.96, metalness: 0.02 })
    const courses = 4
    const courseH = height / courses
    const jambDepth = thickness + 0.14
    const rockW = Math.max(0.11, Math.min(0.24, width * 0.17))
    for (const side of [-1, 1] as const) {
      const baseX = side < 0 ? left : right
      for (let i = 0; i < courses; i++) {
        const stagger = ((i % 2) * 0.045 + ((i * 3) % 4) * 0.012)
        const w = rockW * (0.78 + ((i + (side > 0 ? 1 : 0)) % 3) * 0.18)
        const h = courseH * (0.94 + (i % 2) * 0.09)
        const d = jambDepth * (0.92 + ((i + 1) % 3) * 0.08)
        const x = baseX - side * (w * 0.22 - stagger * 0.35)
        const y = sill + (i + 0.5) * courseH
        const block = addBox(openingGroup, 'cavern-mouth-jamb', [w, h, d], [x, y, (i % 2 ? 0.018 : -0.016) * side],
          (i + (side > 0 ? 1 : 0)) % 2 === 0 ? rockMaterial : rockDarkMaterial)
        block.rotation.z = side * (i % 2 ? 0.04 : -0.035)
        block.userData.ignorePlacement = true
        if (tracker) tracker.trackGeometry(block.geometry)
      }
    }
    const archSegments = 7
    const archSpan = Math.max(0.25, width * 0.54)
    const archRise = Math.min(height * 0.26, archSpan * 0.42)
    const springY = head - archRise * 0.65
    for (let i = 0; i < archSegments; i++) {
      const t = (i + 0.5) / archSegments
      const angle = Math.PI * (1 - t)
      const isKeystone = i === Math.floor(archSegments / 2)
      const x = center + Math.cos(angle) * archSpan * 0.92
      const y = springY + Math.sin(angle) * archRise
      const blockW = (archSpan * Math.PI) / archSegments * (isKeystone ? 1.18 : 1.04)
      const blockH = (isKeystone ? 0.22 : 0.17) + (i % 2) * 0.03
      const blockD = jambDepth * (isKeystone ? 1.08 : 0.96)
      const stone = addBox(openingGroup, 'cavern-mouth-lintel', [blockW, blockH, blockD], [x, y, isKeystone ? 0.015 : (i % 2 ? -0.014 : 0.012)],
        i % 2 === 0 ? rockMaterial : rockDarkMaterial)
      stone.rotation.z = angle - Math.PI / 2
      stone.userData.ignorePlacement = true
      if (tracker) tracker.trackGeometry(stone.geometry)
    }
    const hitboxMaterial = tracker
      ? tracker.trackMaterial(new THREE.MeshBasicMaterial({ opacity: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide }))
      : new THREE.MeshBasicMaterial({ opacity: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide })
    const hitbox = addMesh(openingGroup, 'archway-hitbox', new THREE.PlaneGeometry(width, height), hitboxMaterial)
    hitbox.position.set(center, sill + height / 2, 0)
    hitbox.castShadow = false
    hitbox.receiveShadow = false
    hitbox.userData.ignorePlacement = true
    hitbox.userData.archwayHitbox = true
    if (wallId) hitbox.userData.pickTarget = { kind: 'opening' as const, id: opening.id, wallId }
    if (marker && opening.secret) {
      const bar = addBox(openingGroup, 'gm-secret-door-marker', [width * 0.76, 0.018, jambDepth + 0.016],
        [center, head + 0.012, 0], marker)
      bar.userData.secretDoorMarker = true
      bar.castShadow = false
      if (tracker) tracker.trackGeometry(bar.geometry)
    }
    return
  }
  const medieval = town && opening.kind === 'window' && frontageStyle?.windowStyle === 'medieval-mullion'
  const modern = style === 'modern'
  const trim = Math.min(modern ? 0.042 : medieval ? 0.105 : 0.073, width * 0.14, height * 0.14)
  const frameDepth = thickness + (medieval ? 0.065 : modern ? 0.025 : 0.038)
  const frame = modern ? palette.iron : town?.trim ?? palette.trim
  const iron = town?.iron ?? palette.iron
  const { trimBox } = palette.shapes
  trimBox(openingGroup, 'left-jamb', [trim, height, frameDepth], [left + trim / 2, sill + height / 2, 0], frame)
  trimBox(openingGroup, 'right-jamb', [trim, height, frameDepth], [right - trim / 2, sill + height / 2, 0], frame)
  trimBox(openingGroup, 'header-trim', [width, trim, frameDepth], [center, head - trim / 2, 0], frame)
  const clearWidth = Math.max(0.05, width - 2 * trim)
  const clearHeight = Math.max(0.05, height - trim)
  const margin = Math.max(0, Math.min(0.09, left, (wallLength ?? right) - right))
  const outFace = outward || 1
  const outRot = outward < 0 ? Math.PI : 0
  const assetRef = opening.assetRef ?? undefined
  let themedGate = false
  if (physicalGate && tracker && wallLength !== undefined && !assetRef && (style === 'archway' || style === 'gate')) {
    const count = openingGroup.children.length
    const sources = mountRelationGate(openingGroup, { style: physicalGate.style, tracker, width, height, thickness,
      center, sill, outward: physicalGate.twoSided ? 0 : outward, wallLength, wallHeight: physicalGate.wallHeight })
    themedGate = openingGroup.children.length > count
    for (const [index, position] of sources.entries()) {
      physicalGate.registerLight?.(`gate:${opening.id}:${index}`, position, 'lantern', undefined, physicalGate.style.light)
    }
  }
  if (town && outward) {
    const lintel = Math.min(medieval ? 0.175 : 0.11, trim * 1.7)
    trimBox(openingGroup, 'town-opening-lintel', [width + 2 * margin, lintel, medieval ? 0.14 : 0.087],
      [center, head + lintel / 2, outward * (thickness / 2 + (medieval ? 0.055 : 0.036))],
      medieval ? town.beam ?? town.trim : town.sill)
  }

  if (opening.kind === 'window') {
    trimBox(openingGroup, 'window-sill-ledge', [width + (town ? 2 * margin : trim), trim, thickness + (medieval ? 0.16 : 0.105)],
      [center, sill + trim / 2, 0], modern ? frame : town?.sill ?? palette.trim)
    const paneH = Math.max(0.04, clearHeight - trim)
    const isOpen = opening.state === 'open'
    const paneMat = town?.glass ?? glass

    if (style === 'arched' && tracker) {
      addArchedTrim(openingGroup, 'window-arch-trim', center, head - Math.min(clearWidth * 0.45, clearHeight * 0.35),
        Math.max(0.08, clearWidth * 0.48), frameDepth + 0.02, trim * 0.85, frame, tracker)
    }

    if (style === 'barred') {
      const pane = trimBox(openingGroup, 'window-pane', [clearWidth, paneH, 0.022], [center, sill + height / 2, 0], paneMat)
      pane.castShadow = false
      const barCount = Math.max(2, Math.floor(clearWidth / 0.16))
      for (let i = 1; i <= barCount; i++) {
        const bx = left + trim + (i / (barCount + 1)) * clearWidth
        trimBox(openingGroup, 'window-bar', [0.022, paneH, 0.022], [bx, sill + height / 2, 0], iron)
      }
      trimBox(openingGroup, 'window-bar', [clearWidth, 0.022, 0.026], [center, sill + height / 2, 0], iron)
    } else if (style === 'modern') {
      const pane = trimBox(openingGroup, 'window-pane', [clearWidth, paneH, 0.02], [center, sill + height / 2, 0], paneMat)
      pane.castShadow = false
      if (isOpen) {
        const casement = new THREE.Group()
        casement.name = 'window-casement-left'
        casement.userData.open = true
        casement.position.set(left + trim, sill + trim, 0)
        casement.rotation.y = doorSwingAngleRad({ ...opening, swingDirection: opening.swingDirection ?? 'outward' }, outward, 'left') * 0.55
        trimBox(casement, 'window-pane', [clearWidth, paneH, 0.02], [clearWidth / 2, paneH / 2, 0], paneMat)
        trimBox(casement, 'window-mullion', [clearWidth, 0.024, 0.032], [clearWidth / 2, paneH - 0.012, 0], frame)
        openingGroup.add(casement)
        pane.visible = false
      }
    } else if (isOpen && style !== 'shuttered') {
      // Standard mullion/arched window visibly opens two casement leaves when state === 'open'.
      const halfW = clearWidth / 2
      const swingDir = opening.swingDirection ?? 'outward'
      for (const side of ['left', 'right'] as const) {
        const isLeft = side === 'left'
        const casement = new THREE.Group()
        casement.name = isLeft ? 'window-casement-left' : 'window-casement-right'
        casement.userData.open = true
        casement.position.set(isLeft ? left + trim : right - trim, sill + trim, 0)
        casement.rotation.y = doorSwingAngleRad({ ...opening, swingDirection: swingDir }, outward, side) * 0.72
        const cx = isLeft ? halfW / 2 : -halfW / 2
        const leafPane = trimBox(casement, 'window-pane', [halfW - 0.02, paneH - 0.02, 0.022], [cx, paneH / 2, 0], paneMat)
        leafPane.castShadow = false
        trimBox(casement, 'window-mullion', [halfW, 0.026, 0.038], [cx, paneH / 2, 0], frame)
        trimBox(casement, 'window-mullion', [0.026, paneH, 0.038], [cx, paneH / 2, 0], frame)
        openingGroup.add(casement)
      }
    } else {
      const pane = trimBox(openingGroup, 'window-pane', [clearWidth, paneH, 0.024], [center, sill + height / 2, 0], paneMat)
      pane.castShadow = false
      const mullion = Math.min(medieval ? 0.048 : 0.028, trim / 2)
      for (const u of medieval && width >= 1.15 ? [1 / 3, 2 / 3] : [0.5]) {
        trimBox(openingGroup, 'window-mullion', [mullion, paneH, medieval ? 0.075 : 0.045],
          [left + trim + u * clearWidth, sill + height / 2, 0], frame)
      }
      trimBox(openingGroup, 'window-mullion', [clearWidth, mullion, medieval ? 0.075 : 0.045], [center, sill + height / 2, 0], frame)
    }

    if (style === 'shuttered') {
      // Hinged shutters on left & right jambs: closed flush over glass (0°), open folded against wall (~155°).
      const shutterW = width / 2
      const shutterZ = outFace * (thickness / 2 + 0.032)
      const shutterMat = town?.door ?? palette.trim
      for (const side of ['left', 'right'] as const) {
        const isLeft = side === 'left'
        const pivot = new THREE.Group()
        pivot.name = isLeft ? 'window-shutter-left' : 'window-shutter-right'
        pivot.userData.open = isOpen
        pivot.position.set(isLeft ? left : right, sill, shutterZ)
        if (isOpen) {
          // Swing outward away from glass, flattening back against exterior wall.
          const openSign = (isLeft ? -1 : 1) * outFace
          pivot.rotation.y = THREE.MathUtils.degToRad(155 * openSign)
        }
        trimBox(pivot, 'window-shutter-panel', [shutterW - 0.012, height, 0.042],
          [isLeft ? shutterW / 2 : -shutterW / 2, height / 2, 0], shutterMat)
        openingGroup.add(pivot)
      }
    } else if (medieval && outward && width <= 1.25 && !customFacade) {
      const shutterW = Math.min(0.24, width * 0.28)
      const leftClear = left - 0.04
      const rightClear = (wallLength ?? right) - right - 0.04
      for (const side of [-1, 1] as const) {
        if ((side < 0 ? leftClear : rightClear) < shutterW) continue
        trimBox(openingGroup, 'town-window-shutter', [shutterW, height + 0.06, 0.048],
          [center + side * (width / 2 + 0.045 + shutterW / 2), sill + height / 2, outward * (thickness / 2 + 0.036)], town.door)
      }
    }

    // Embedded custom image/GLB window support
    if (assetRef?.source === 'embedded' && view && tracker) {
      if (assetRef.textureAssetId) {
        const texSlab = addEmbeddedImageSlab(openingGroup, 'embedded-window-texture', clearWidth, paneH, 0.028,
          center, sill + height / 2, view, assetRef.textureAssetId, tracker)
        if (texSlab) texSlab.castShadow = false
      }
      if (assetRef.modelAssetId && view.assets[assetRef.modelAssetId]) {
        mountEmbeddedOpeningGlb(openingGroup, view.assets[assetRef.modelAssetId], 'embedded-window-model', tracker, (inst, bounds) => {
          const sx = width / bounds.size.x
          const sy = height / bounds.size.y
          const sz = Math.max(0.25, (thickness + 0.06) / bounds.size.z)
          inst.scale.set(sx, sy, sz)
          inst.rotation.y = outRot
          inst.position.set(center - bounds.center.x * sx, sill - bounds.min.y * sy, 0)
          hideNamedChildren(openingGroup, hiddenProceduralWindowParts)
        })
      }
    } else if (assetRef?.source === 'pack' && tracker && isPackAssetInstalled(assetRef.packId)) {
      // Explicit pack window/shutter GLBs work on ANY ordinary room/wall (no room.frontage required!).
      if (assetRef.windowFile) {
        mountExplicitArchFile(openingGroup, assetRef.packId, assetRef.windowFile, 'arch-window', tracker, (primary, bounds) => {
          const sx = (width * 1.12) / bounds.size.x
          const sy = (height * 1.08) / bounds.size.y
          const sz = Math.min(sx, sy) * 0.72
          primary.scale.set(sx, sy, sz)
          primary.rotation.y = outRot
          primary.position.set(center, sill + height / 2 - bounds.center.y * sy, outFace * (thickness / 2 + 0.025))
          hideNamedChildren(openingGroup, hiddenProceduralWindowParts)
        })
      }
      if (assetRef.shutterFile) {
        mountExplicitArchFile(openingGroup, assetRef.packId, assetRef.shutterFile, 'arch-shutter', tracker, (secondary, bounds) => {
          const sx = (width * 1.12) / bounds.size.x
          const sy = (height * 1.08) / bounds.size.y
          const sz = Math.min(sx, sy) * 0.72
          secondary.scale.set(sx, sy, sz)
          secondary.rotation.y = outRot
          secondary.position.set(center, sill + height / 2 - bounds.center.y * sy, outFace * (thickness / 2 + 0.032))
        })
      }
    } else if (medieval && outward && width <= 1.25 && arch && isPackAssetInstalled(arch.packId) && style !== 'shuttered') {
      const leftClear = left - 0.04
      const rightClear = (wallLength ?? right) - right - 0.04
      const wide = width >= 0.85
      const canFitShutters = leftClear >= 0.2 && rightClear >= 0.2
      const slot = wide ? 'window-wide' : 'window-thin'
      const seed = archSeed + Math.round(center * 10)
      const place = (primary: THREE.Group, secondary: THREE.Group | null, bounds: ArchAssetBounds) => {
        const sx = (width * 1.16) / bounds.size.x
        const sy = (height * 1.12) / bounds.size.y
        const sz = Math.min(sx, sy) * 0.72
        const offsetY = -bounds.center.y * sy
        const zPos = outward * (thickness / 2 + 0.025)
        primary.scale.set(sx, sy, sz)
        primary.rotation.y = outRot
        primary.position.set(center, sill + height / 2 + offsetY, zPos)
        if (secondary) {
          secondary.visible = canFitShutters
          if (canFitShutters) {
            secondary.scale.set(sx, sy, sz)
            secondary.rotation.y = outRot
            secondary.position.set(center, sill + height / 2 + offsetY, zPos)
          }
        }
        hideNamedChildren(openingGroup, hiddenProceduralWindowParts)
      }
      if (customFacade) mountArchAsset(openingGroup, arch.packId, slot, seed, arch.tracker,
        (primary, bounds) => place(primary, null, bounds))
      else mountPairedArchAssets(openingGroup, arch.packId, slot, wide ? 'shutters-wide' : 'shutters-thin', seed, arch.tracker, place)
    }
    return
  }

  if (town && outward && frontageStyle?.windowStyle === 'medieval-mullion' && sill < 0.15) {
    trimBox(openingGroup, 'town-door-threshold', [width + 0.24, 0.09, thickness + 0.28],
      [center, 0.045, outward * 0.08], town.sill)
  }

  const doorDepth = Math.min(0.085, thickness * 0.62)
  const hingeSide = opening.hingeSide ?? 'left'
  const isOpen = opening.state === 'open'

  // Archway: open framed passage with curved header + invisible clickable hitbox plane
  if (style === 'archway') {
    if (tracker && !themedGate) {
      addArchedTrim(openingGroup, 'archway-header', center, head - Math.min(clearWidth * 0.45, clearHeight * 0.28),
        Math.max(0.1, clearWidth * 0.49), frameDepth + 0.02, trim * 1.05, frame, tracker)
    }
    const hitboxMaterial = tracker
      ? tracker.trackMaterial(new THREE.MeshBasicMaterial({ opacity: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide }))
      : new THREE.MeshBasicMaterial({ opacity: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide })
    const hitbox = addMesh(openingGroup, 'archway-hitbox', new THREE.PlaneGeometry(width, height), hitboxMaterial)
    hitbox.position.set(center, sill + height / 2, 0)
    hitbox.castShadow = false
    hitbox.receiveShadow = false
    hitbox.userData.ignorePlacement = true
    hitbox.userData.archwayHitbox = true
    if (wallId) hitbox.userData.pickTarget = { kind: 'opening' as const, id: opening.id, wallId }
    if (assetRef?.source === 'pack' && assetRef.frameFile && tracker && isPackAssetInstalled(assetRef.packId)) {
      mountExplicitArchFile(openingGroup, assetRef.packId, assetRef.frameFile, 'arch-door-frame', tracker, (frameInst, bounds) => {
        const sx = (width * 1.14) / bounds.size.x
        const sy = (height * 1.07) / bounds.size.y
        const sz = Math.max(0.55, (thickness + 0.14) / bounds.size.z)
        frameInst.scale.set(sx, sy, sz)
        frameInst.rotation.y = outRot
        frameInst.position.set(center, sill - bounds.min.y * sy, outFace * 0.015)
        hideNamedChildren(openingGroup, hiddenProceduralDoorFrameParts)
      })
    }
    if (marker && opening.secret) {
      const bar = trimBox(openingGroup, 'gm-secret-door-marker', [width * 0.76, 0.018, frameDepth + 0.016],
        [center, head + 0.012, 0], marker)
      bar.userData.secretDoorMarker = true
      bar.castShadow = false
    }
    return
  }

  // Helper to populate a single procedural door leaf relative to its hinge pivot at X=0
  const populateLeaf = (leaf: THREE.Group, leafW: number, leafSide: 'left' | 'right') => {
    const dir = leafSide === 'right' ? -1 : 1
    const midX = dir * (leafW / 2)
    const hardwareFace = outFace
    const edge = hardwareFace * (doorDepth / 2 + 0.011)
    if (style === 'gate' || style === 'iron-bars') {
      const barCount = Math.max(2, Math.floor(leafW / 0.14))
      for (let i = 0; i <= barCount; i++) {
        const bx = dir * (i / barCount) * Math.max(0.04, leafW - 0.03)
        trimBox(leaf, 'gate-bar', [0.028, clearHeight - 0.02, 0.032], [bx, clearHeight / 2, 0], iron)
      }
      for (const frac of [0.16, 0.5, 0.86]) {
        trimBox(leaf, 'gate-crossbar', [leafW, 0.04, 0.042], [midX, clearHeight * frac, 0], iron)
      }
    } else if (style === 'glass') {
      const stile = Math.min(0.055, leafW * 0.14)
      trimBox(leaf, 'glass-door-stile', [stile, clearHeight, doorDepth * 0.75], [dir * (stile / 2), clearHeight / 2, 0], iron)
      trimBox(leaf, 'glass-door-stile', [stile, clearHeight, doorDepth * 0.75], [dir * (leafW - stile / 2), clearHeight / 2, 0], iron)
      trimBox(leaf, 'glass-door-rail', [leafW, stile, doorDepth * 0.75], [midX, stile / 2, 0], iron)
      trimBox(leaf, 'glass-door-rail', [leafW, stile, doorDepth * 0.75], [midX, clearHeight - stile / 2, 0], iron)
      const gPane = trimBox(leaf, 'glass-door-pane', [Math.max(0.04, leafW - 2 * stile), Math.max(0.04, clearHeight - 2 * stile), 0.022],
        [midX, clearHeight / 2, 0], town?.glass ?? glass)
      gPane.castShadow = false
      const handle = addMesh(leaf, 'iron-ring-handle', palette.shapes.handle(trim), iron)
      handle.position.set(dir * (leafW * 0.82), clearHeight * 0.47, edge + hardwareFace * 0.015)
    } else {
      trimBox(leaf, 'wood-door', [Math.max(0.04, leafW - trim * 0.12), Math.max(0.04, clearHeight - trim * 0.24), doorDepth],
        [midX, clearHeight / 2, 0], town?.door ?? palette.trim)
      const panel = town?.door ?? palette.panel
      trimBox(leaf, 'inset-door-panel', [leafW * 0.77, clearHeight * 0.82, doorDepth + 0.009],
        [midX, clearHeight / 2, 0], panel)
      for (const y of [clearHeight * 0.24, clearHeight * 0.77]) {
        trimBox(leaf, 'iron-strap-hinge', [leafW * (town ? 0.26 : 0.48), trim * 0.66, 0.019], [dir * (leafW * 0.25), y, edge], iron)
      }
      const handle = addMesh(leaf, 'iron-ring-handle', palette.shapes.handle(trim), iron)
      handle.position.set(dir * (leafW * 0.82), clearHeight * 0.47, edge + hardwareFace * 0.015)
    }
  }

  if (style === 'sliding') {
    // Track bar across lintel + sliding leaf that translates sideways when open.
    const trackLen = width + clearWidth * 0.9
    trimBox(openingGroup, 'sliding-track', [trackLen, 0.055, 0.07],
      [center + (hingeSide === 'right' ? -clearWidth * 0.35 : clearWidth * 0.35), head + 0.02, outFace * (thickness / 2 + 0.045)], iron)
    const leaf = new THREE.Group()
    leaf.name = 'door-leaf'
    leaf.userData.open = isOpen
    const slideDir = hingeSide === 'right' ? -1 : 1
    leaf.position.set(left + trim + (isOpen ? slideDir * clearWidth * 0.85 : 0), sill, outFace * (thickness / 2 + 0.032))
    openingGroup.add(leaf)
    populateLeaf(leaf, clearWidth, 'left')
    if (assetRef?.source === 'embedded' && view && tracker) {
      if (assetRef.textureAssetId) {
        addEmbeddedImageSlab(leaf, 'embedded-door-texture', clearWidth, clearHeight, doorDepth + 0.01, clearWidth / 2, clearHeight / 2, view, assetRef.textureAssetId, tracker)
      }
      if (assetRef.modelAssetId && view.assets[assetRef.modelAssetId]) {
        mountEmbeddedOpeningGlb(leaf, view.assets[assetRef.modelAssetId], 'embedded-door-model', tracker, (inst, bounds) => {
          const sx = clearWidth / bounds.size.x
          const sy = clearHeight / bounds.size.y
          const sz = Math.min(1.5, Math.max(0.35, doorDepth / bounds.size.z))
          inst.scale.set(sx, sy, sz)
          inst.position.set(-bounds.min.x * sx, -bounds.min.y * sy, 0)
          hideNamedChildren(leaf, hiddenProceduralDoorLeafParts)
        })
      }
    }
  } else if (style === 'double') {
    const halfW = clearWidth / 2
    const leftLeaf = new THREE.Group()
    leftLeaf.name = 'door-leaf'
    leftLeaf.userData.open = isOpen
    leftLeaf.position.set(left + trim, sill, 0)
    if (isOpen) leftLeaf.rotation.y = doorSwingAngleRad(opening, outward, 'left')
    populateLeaf(leftLeaf, halfW, 'left')
    openingGroup.add(leftLeaf)

    const rightLeaf = new THREE.Group()
    rightLeaf.name = 'door-leaf-right'
    rightLeaf.userData.open = isOpen
    rightLeaf.position.set(right - trim, sill, 0)
    if (isOpen) rightLeaf.rotation.y = doorSwingAngleRad(opening, outward, 'right')
    populateLeaf(rightLeaf, halfW, 'right')
    openingGroup.add(rightLeaf)

    if (assetRef?.source === 'embedded' && view && tracker && assetRef.textureAssetId) {
      addEmbeddedImageSlab(leftLeaf, 'embedded-door-texture', halfW, clearHeight, doorDepth + 0.01, halfW / 2, clearHeight / 2, view, assetRef.textureAssetId, tracker)
      addEmbeddedImageSlab(rightLeaf, 'embedded-door-texture', halfW, clearHeight, doorDepth + 0.01, -halfW / 2, clearHeight / 2, view, assetRef.textureAssetId, tracker)
    }
  } else {
    const leaf = new THREE.Group()
    leaf.name = 'door-leaf'
    leaf.userData.open = isOpen
    leaf.userData.hingeSide = hingeSide
    leaf.userData.swingDirection = opening.swingDirection ?? 'outward'
    leaf.position.set(hingeSide === 'right' ? right - trim : left + trim, sill, 0)
    if (isOpen) leaf.rotation.y = doorSwingAngleRad(opening, outward, hingeSide)
    openingGroup.add(leaf)
    populateLeaf(leaf, clearWidth, hingeSide)

    const dir = hingeSide === 'right' ? -1 : 1
    if (assetRef?.source === 'embedded' && view && tracker) {
      if (assetRef.textureAssetId) {
        addEmbeddedImageSlab(leaf, 'embedded-door-texture', clearWidth, clearHeight, doorDepth + 0.012, dir * (clearWidth / 2), clearHeight / 2, view, assetRef.textureAssetId, tracker)
      }
      if (assetRef.modelAssetId && view.assets[assetRef.modelAssetId]) {
        mountEmbeddedOpeningGlb(leaf, view.assets[assetRef.modelAssetId], 'embedded-door-model', tracker, (inst, bounds) => {
          const sx = clearWidth / bounds.size.x
          const sy = clearHeight / bounds.size.y
          const sz = Math.min(1.5, Math.max(0.35, thickness / bounds.size.z))
          inst.scale.set(sx, sy, sz)
          const pivotX = hingeSide === 'right' ? -bounds.max.x * sx : -bounds.min.x * sx
          inst.position.set(pivotX, -bounds.min.y * sy, 0)
          hideNamedChildren(leaf, hiddenProceduralDoorLeafParts)
        })
      }
    } else if (assetRef?.source === 'pack' && tracker && isPackAssetInstalled(assetRef.packId)) {
      if (assetRef.frameFile) {
        mountExplicitArchFile(openingGroup, assetRef.packId, assetRef.frameFile, 'arch-door-frame', tracker, (frameInst, bounds) => {
          const sx = (width * 1.14) / bounds.size.x
          const sy = (height * 1.07) / bounds.size.y
          const sz = Math.max(0.55, (thickness + 0.14) / bounds.size.z)
          frameInst.scale.set(sx, sy, sz)
          frameInst.rotation.y = outRot
          frameInst.position.set(center, sill - bounds.min.y * sy, outFace * 0.015)
          hideNamedChildren(openingGroup, hiddenProceduralDoorFrameParts)
        })
      }
      if (assetRef.leafFile) {
        mountExplicitArchFile(leaf, assetRef.packId, assetRef.leafFile, 'arch-door-leaf', tracker, (leafInst, bounds) => {
          const sx = clearWidth / bounds.size.x
          const sy = clearHeight / bounds.size.y
          const sz = Math.min(1, Math.max(0.55, thickness / 0.2))
          leafInst.scale.set(sx, sy, sz)
          const pivotX = hingeSide === 'right' ? -bounds.max.x * sx : -bounds.min.x * sx
          leafInst.position.set(pivotX, -bounds.min.y * sy, 0)
          hideNamedChildren(leaf, hiddenProceduralDoorLeafParts)
        })
      }
    } else if (town && outward && frontageStyle?.windowStyle === 'medieval-mullion' && arch && isPackAssetInstalled(arch.packId)) {
      const doorSeed = archSeed + Math.round(center * 13)
      mountArchAsset(openingGroup, arch.packId, 'door-frame', doorSeed, arch.tracker, (frameInst, bounds) => {
        const sx = (width * 1.14) / bounds.size.x
        const sy = (height * 1.07) / bounds.size.y
        const sz = Math.max(0.55, (thickness + 0.14) / bounds.size.z)
        frameInst.scale.set(sx, sy, sz)
        frameInst.rotation.y = outRot
        frameInst.position.set(center, sill - bounds.min.y * sy, outward * 0.015)
        hideNamedChildren(openingGroup, hiddenProceduralDoorFrameParts)
      })
      mountArchAsset(leaf, arch.packId, 'door-leaf', doorSeed + 3, arch.tracker, (leafInst, bounds) => {
        const sx = clearWidth / bounds.size.x
        const sy = clearHeight / bounds.size.y
        const sz = Math.min(1, Math.max(0.55, thickness / 0.2))
        leafInst.scale.set(sx, sy, sz)
        const pivotX = hingeSide === 'right' ? -bounds.max.x * sx : -bounds.min.x * sx
        leafInst.position.set(pivotX, -bounds.min.y * sy, 0)
        hideNamedChildren(leaf, hiddenProceduralDoorLeafParts)
      })
    }
  }

  if (marker && opening.secret) {
    const bar = trimBox(openingGroup, 'gm-secret-door-marker', [width * 0.76, 0.018, frameDepth + 0.016],
      [center, head + 0.012, 0], marker)
    bar.userData.secretDoorMarker = true
    bar.castShadow = false
  }
}

// Coefficients of the end face in the wall's local X/Z axes, per metre of half-thickness.
interface WallCuts { start: PlanPoint; end: PlanPoint; corners?: FacadeCorner[] }
const squareCuts: WallCuts = { start: [0, 1], end: [0, 1] }

function wallJointCuts(walls: WallV2[], audience: WorldViewV2['audience'], facades: ReadonlyMap<string, WallFacade>): Map<WallV2, WallCuts> {
  interface End { wall: WallV2; end: WallEnd; dx: number; dz: number; clearance: number }
  const ends = new Map<string, End[]>(), cuts = new Map<WallV2, WallCuts>()
  for (const wall of walls) {
    const dx = wall.endMm.x - wall.startMm.x, dz = wall.endMm.y - wall.startMm.y, length = Math.hypot(dx, dz)
    if (length <= 1 || wall.thicknessMm <= 0 || wall.heightMm <= 0) continue
    for (const end of ['start', 'end'] as const) {
      const point = end === 'start' ? wall.startMm : wall.endMm, sign = end === 'start' ? 1 : -1
      const key = `${wall.floorId}/${point.x}/${point.y}/${wall.elevationMm}`
      const neighbors = ends.get(key) ?? []
      // A miter must stop before any opening and leave room for the joint at the other end.
      let clearance = length / 2
      for (const opening of wall.openings) {
        if (audience === 'player' && opening.secret && !opening.revealed) continue
        const center = end === 'start' ? opening.centerOffsetMm : length - opening.centerOffsetMm
        clearance = Math.min(clearance, center - opening.widthMm / 2)
      }
      neighbors.push({ wall, end, dx: sign * dx / length, dz: sign * dz / length, clearance })
      ends.set(key, neighbors)
    }
  }
  for (const neighbors of ends.values()) {
    if (neighbors.length !== 2) continue
    const [a, b] = neighbors
    if (a.wall.thicknessMm !== b.wall.thicknessMm) continue
    const cross = a.dx * b.dz - a.dz * b.dx, dot = a.dx * b.dx + a.dz * b.dz
    if (Math.abs(cross) < 1e-8) continue
    const shear = (1 + dot) / cross, half = a.wall.thicknessMm / 2
    const clearance = Math.min(a.clearance, b.clearance)
    if (clearance <= 0) continue
    const scale = Math.min(1, 2 / Math.hypot(shear, 1), clearance / (half * Math.abs(shear)))
    const buildingId = a.wall.buildingId
    const wrap = scale === 1 && clearance >= facadeCornerClearance * 1000
      && buildingId !== undefined && buildingId === b.wall.buildingId && facades.get(a.wall.id)?.corner && facades.get(b.wall.id)?.corner
      && a.wall.heightMm === b.wall.heightMm && a.wall.roomIds.length === 1 && b.wall.roomIds.length === 1
    for (const [node, sign] of [[a, 1], [b, -1]] as const) {
      const cut = cuts.get(node.wall) ?? { ...squareCuts }
      const along = sign * shear * scale
      cut[node.end] = [along, scale]
      if (wrap) (cut.corners ??= []).push({ end: node.end, along, alternate: sign < 0 })
      cuts.set(node.wall, cut)
    }
  }
  return cuts
}

type WallOpeningBounds = { opening: OpeningV2; left: number; right: number; sill: number; head: number }

function wallFreeSpans(length: number, openings: readonly { left: number; right: number }[], gap: number) {
  const spans: { left: number; right: number }[] = []
  let left = 0
  for (const opening of openings.toSorted((a, b) => a.left - b.left)) {
    const right = Math.max(0, opening.left - gap)
    if (right > left) spans.push({ left, right })
    left = Math.max(left, opening.right + gap)
  }
  if (left < length) spans.push({ left, right: length })
  return spans
}

function addTownGroundDetails(
  group: THREE.Group, length: number, height: number, thickness: number, outward: number,
  openings: WallOpeningBounds[], palette: TownPalette, style?: TownFrontageStyle3D,
): void {
  const detail = (name: string, size: [number, number, number], position: [number, number, number], material: THREE.Material) => {
    const mesh = addBox(group, name, size, position, material)
    mesh.userData.ignorePlacement = true
    return mesh
  }
  if (palette.groundDado) {
    const dadoBottom = 0.185
    const dadoHeight = Math.max(0, Math.min(height - 0.08, (style?.groundDadoHeightMm ?? 920) / 1000))
    const spans = wallFreeSpans(length, openings.filter(opening => opening.sill < dadoHeight + 0.05), 0.11)
    for (const { left, right } of spans) {
      if (right - left < 0.12 || dadoHeight <= dadoBottom) continue
      // Project slightly proud of the plaster face so the stone dado reads crisply without z-fighting.
      const dado = detail('wall-town-ground-dado', [right - left, dadoHeight - dadoBottom, 0.042],
        [(left + right) / 2, (dadoBottom + dadoHeight) / 2, outward * (thickness / 2 + 0.011)], palette.groundDado.material)
      const position = dado.geometry.getAttribute('position'), uv = dado.geometry.getAttribute('uv')
      const [u, v] = palette.groundDado.repeat ?? [1, 1]
      for (let i = 0; i < position.count; i++) uv.setXY(i, (position.getX(i) + (left + right) / 2) / u, (position.getY(i) + (dadoBottom + dadoHeight) / 2) / v)
      detail('wall-town-dado-cap', [right - left + 0.02, 0.065, 0.088],
        [(left + right) / 2, dadoHeight + 0.032, outward * (thickness / 2 + 0.03)], palette.sill)
    }
  }
  if (style?.cornerStyle !== 'timber-post') return
  const beam = palette.beam ?? palette.trim
  const postWidth = 0.145
  const bottom = Math.min(0.2, height * 0.1), top = height - 0.16
  const z = outward * (thickness / 2 + 0.042)
  const addBrace = (x0: number, y0: number, x1: number, y1: number) => {
    const len = Math.hypot(x1 - x0, y1 - y0)
    if (len < 0.24) return
    const brace = detail('wall-town-timber-brace', [len, 0.105, 0.105], [(x0 + x1) / 2, (y0 + y1) / 2, z], beam)
    brace.rotation.z = Math.atan2(y1 - y0, x1 - x0)
  }
  if (top > bottom) for (const { left, right } of wallFreeSpans(length, openings, 0.13)) {
    const spanW = right - left
    const atStart = left === 0, atEnd = right === length
    if (spanW < (atStart || atEnd ? 0.28 : 0.48)) continue
    const x = atStart ? 0.13 : atEnd ? length - 0.13 : (left + right) / 2
    detail('wall-town-timber-post', [postWidth, top - bottom, 0.115], [x, (bottom + top) / 2, z], beam)
    const braceTop = top - 0.02
    const braceBot = Math.max(bottom + 0.65, top - 0.68)
    if (braceTop - braceBot >= 0.35) {
      if (atStart && spanW >= 0.68) addBrace(x + 0.04, braceBot, Math.min(right - 0.05, x + 0.56), braceTop)
      else if (atEnd && spanW >= 0.68) addBrace(x - 0.04, braceBot, Math.max(left + 0.05, x - 0.56), braceTop)
      else if (!atStart && !atEnd && spanW >= 0.9) {
        addBrace(x - 0.04, braceBot, Math.max(left + 0.06, x - 0.44), braceTop)
        addBrace(x + 0.04, braceBot, Math.min(right - 0.06, x + 0.44), braceTop)
      }
    }
  }
  for (const { left, right } of wallFreeSpans(length, openings.filter(opening => opening.head > height - 0.18), 0.11)) {
    if (right - left < 0.12) continue
    detail('wall-town-timber-plate', [right - left, Math.min(0.16, height), 0.125], [(left + right) / 2, height - 0.08, z], beam)
  }
}

function townWallGeometry(
  length: number, height: number, thickness: number, cuts: WallCuts, openings: WallOpeningBounds[], repeat: Tiling,
): THREE.BufferGeometry {
  const rectangle = (left: number, bottom: number, right: number, top: number): PlanPolygon =>
    [[[left, bottom], [right, bottom], [right, top], [left, top]]]
  const base = rectangle(0, 0, length, height)
  const cutouts = openings.map(({ left, sill, right, head }) => rectangle(left, sill, right, head))
  const polygons = cutouts.length ? clipping.difference(base, ...cutouts) : [base]
  const positions: number[] = [], uv: number[] = [], side: number[] = [], caps: number[] = []
  const push = ([x, y]: PlanPoint, side: number, u: number, v: number) => {
    const z = side * thickness / 2
    const cut = Math.abs(x) < 1e-8 ? cuts.start : Math.abs(x - length) < 1e-8 ? cuts.end : undefined
    const i = positions.length / 3
    positions.push(x + (cut ? z * cut[0] : 0), y, (cut?.[1] ?? 1) * z)
    uv.push(u / repeat[0], v / repeat[1])
    return i
  }
  for (const [outline, ...holes] of polygons) {
    const outer = openRing(outline)
    const rings = [ringArea(outer) > 0 ? outer : outer.reverse(), ...holes.map(hole => {
      const ring = openRing(hole)
      return ringArea(ring) < 0 ? ring : ring.reverse()
    })]
    const { points, indices } = triangulate(rings)
    if (!indices.length) continue
    for (const sign of [-1, 1]) {
      const start = positions.length / 3
      for (const point of points) push(point, sign, ...point)
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i], b = indices[i + 1], c = indices[i + 2]
        const [ax, ay] = points[a], [bx, by] = points[b], [cx, cy] = points[c]
        const normal = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if (normal * sign > 0) side.push(start + a, start + b, start + c)
        else side.push(start + a, start + c, start + b)
      }
    }
    for (const ring of rings) for (const [i, a] of ring.entries()) {
      const b = ring[(i + 1) % ring.length]
      const distance = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (distance <= 0.000001) continue
      const first = push(a, 1, 0, thickness)
      push(a, -1, 0, 0)
      push(b, 1, distance, thickness)
      push(b, -1, distance, 0)
      caps.push(first, first + 1, first + 2, first + 2, first + 1, first + 3)
    }
  }
  const geometry = meshGeometry(positions, uv, [...side, ...caps])
  const total = geometry.index!.count
  let sideCount = side.length
  if (total !== side.length + caps.length) {
    const visibleFaces = meshGeometry(positions, uv, side)
    sideCount = visibleFaces.index!.count
    visibleFaces.dispose()
  }
  if (sideCount) geometry.addGroup(0, sideCount, 0)
  if (total > sideCount) geometry.addGroup(sideCount, total - sideCount, 1)
  return geometry
}

function buildWall(
  wall: WallV2, view: WorldViewV2, cuts: WallCuts, palette: WallPalette, glass: THREE.Material, marker?: THREE.Material,
  facade?: WallFacade, town?: TownPalette, frontageStyle?: TownFrontageStyle3D, frontageSeed?: number, weatheringMultiplier = 1,
  arch?: TownArchContext, surfaceTextureMode: SurfaceTextureMode = 'blend-2d', customFacade = false, customIvy = false,
  relationStyle?: RelationStyle3D, registerGateLight?: RegisterExteriorLight,
): { group: THREE.Group; center: THREE.Vector2; height: number; normal?: THREE.Vector2 } | undefined {
  const [dx, dz] = [(wall.endMm.x - wall.startMm.x) / 1000, (wall.endMm.y - wall.startMm.y) / 1000]
  const length = Math.hypot(dx, dz)
  const height = wall.heightMm / 1000
  const thickness = wall.thicknessMm / 1000
  if (!(length > 0.001 && height > 0 && thickness > 0)) return undefined

  const group = new THREE.Group()
  group.name = 'wall'
  group.userData.wallId = wall.id
  group.position.set(wall.startMm.x / 1000, wall.elevationMm / 1000, wall.startMm.y / 1000)
  group.rotation.y = -Math.atan2(dz, dx)
  const outward = wall.roomIds.length <= 1 ? exteriorSign(wall, view, dx / length, dz / length) : 0
  const normal = outward ? new THREE.Vector2(-dz * outward / length, dx * outward / length) : undefined
  if (normal) group.userData.exteriorWallNormal = normal.toArray()

  const customWallMaterial = wall.surfaceAssetRef && arch
    ? resolveSurfaceAssetMaterial(palette.exteriorTriple, wall.surfaceAssetRef, view, arch.tracker, surfaceTextureMode)
    : undefined
  const materials = customWallMaterial
    ? [customWallMaterial, customWallMaterial, palette.cap, palette.cap, customWallMaterial, customWallMaterial]
    : [palette.cap, palette.cap, palette.cap, palette.cap,
      outward === 1 ? palette.exterior : palette.interior, outward === -1 ? palette.exterior : palette.interior]
  const addSolid = (name: string, start: number, end: number, bottom: number, top: number) => {
    if (end - start <= 0.000001 || top - bottom <= 0.000001) return
    const x = (start + end) / 2
    const y = (bottom + top) / 2
    // Include local UV origin, face orientation and both applicable mitres.
    const key = [start, end, bottom, top, thickness, outward, start === 0 ? cuts.start : squareCuts.start,
      end === length ? cuts.end : squareCuts.end].join('/')
    const cached = palette.shapes.solids.get(key)
    if (cached) {
      const mesh = addMesh(group, name, cached, materials)
      mesh.position.set(x, y, 0)
      mesh.userData.wallPart = name
      return
    }
    const mesh = addBox(group, name, [end - start, top - bottom, thickness], [x, y, 0], materials)
    palette.shapes.solids.set(key, mesh.geometry)
    mesh.userData.wallPart = name
    const position = mesh.geometry.getAttribute('position')
    const uv = mesh.geometry.getAttribute('uv')
    if ((start === 0 && cuts.start !== squareCuts.start) || (end === length && cuts.end !== squareCuts.end)) {
      for (let i = 0; i < position.count; i++) {
        const localX = position.getX(i), localZ = position.getZ(i)
        const cut = localX < 0 && start === 0 ? cuts.start : localX > 0 && end === length ? cuts.end : undefined
        if (cut) position.setXYZ(i, localX + localZ * cut[0], position.getY(i), localZ * cut[1])
      }
      mesh.geometry.computeVertexNormals()
    }
    const faces = mesh.geometry.groups
    mesh.geometry.clearGroups()
    for (const { materialIndex, start: first, count } of faces) {
      const face = materialIndex ?? 0
      const previous = mesh.geometry.groups.at(-1)
      // Keep each face's UV projection, but submit adjacent faces of the same material together.
      if (previous && materials[previous.materialIndex ?? 0] === materials[face]) previous.count += count
      else mesh.geometry.addGroup(first, count, face)
      const repeat = face >= 4 ? palette.repeat[materials[face] === palette.exterior ? 0 : 1] : palette.repeat[2]
      for (let i = first; i < first + count; i++) {
        const vertex = mesh.geometry.index!.getX(i)
        const localX = position.getX(vertex) + x
        const localZ = position.getZ(vertex)
        const u = face < 2 ? localZ : localX
        const v = face === 2 || face === 3 ? localZ : position.getY(vertex) + y
        uv.setXY(vertex, u / repeat[0], v / repeat[1])
      }
    }
  }

  const clamp = THREE.MathUtils.clamp
  const openings = wall.openings.toSorted((a, b) => a.centerOffsetMm - b.centerOffsetMm).flatMap(opening => {
    if (view.audience === 'player' && opening.secret && !opening.revealed) return []
    const left = clamp((opening.centerOffsetMm - opening.widthMm / 2) / 1000, 0, length)
    const right = clamp((opening.centerOffsetMm + opening.widthMm / 2) / 1000, 0, length)
    const sill = clamp(opening.sillMm / 1000, 0, height)
    const head = clamp((opening.sillMm + opening.heightMm) / 1000, 0, height)
    return right - left >= 0.001 && head - sill >= 0.001 ? [{ opening, left, right, sill, head }] : []
  })
  if (town) {
    const geometry = townWallGeometry(length, height, thickness, cuts, openings, town.wall.repeat ?? [1, 1])
    if (geometry.index?.count) {
      const faceMat = customWallMaterial ?? (outward ? town.wall.material : town.partition)
      const capMat = customWallMaterial ?? (outward ? town.sill : town.partition)
      const wall = addMesh(group, 'wall-solid', geometry, [faceMat, capMat])
      wall.userData.wallPart = 'wall-solid'
    } else geometry.dispose()
  } else {
    // Each strip removes the union of the opening intervals across its width.
    const edges = [...new Set([0, length, ...openings.flatMap(({ left, right }) => [left, right])])].sort((a, b) => a - b)
    for (let i = 1; i < edges.length; i++) {
      const [left, right] = [edges[i - 1], edges[i]]
      const openingsInStrip = openings.filter(opening => opening.left < right && opening.right > left).sort((a, b) => a.sill - b.sill)
      let bottom = 0
      for (const { sill, head } of openingsInStrip) {
        addSolid(bottom === 0 ? 'wall-sill' : 'wall-between-openings', left, right, bottom, sill)
        bottom = Math.max(bottom, head)
      }
      addSolid(openingsInStrip.length ? 'wall-lintel' : 'wall-solid', left, right, bottom, height)
    }
  }
  for (const cut of openings) {
    addOpening(group, cut.opening, cut, thickness, palette, glass, outward, marker, town, length, frontageStyle, arch,
      frontageSeed ?? 0, view, wall.id, customFacade,
      relationStyle && { style: relationStyle, wallHeight: height, twoSided: wall.roomIds.length === 0, registerLight: registerGateLight })
  }
  if (town && outward) {
    const stops = [0, length, ...openings.filter(opening => opening.sill < 0.21).flatMap(({ left, right }) => [left - 0.02, right + 0.02])]
      .map(stop => clamp(stop, 0, length)).sort((a, b) => a - b)
    for (let i = 1; i < stops.length; i++) {
      const [start, end] = [stops[i - 1], stops[i]]
      if (end - start <= 0.08 || openings.some(opening => opening.sill < 0.21 && opening.left - 0.019 < end && opening.right + 0.019 > start)) continue
      const margin = Math.min(0.027, (end - start) / 8)
      const plinth = addBox(group, 'wall-town-plinth', [end - start - margin * 2, 0.185, 0.07],
        [(start + end) / 2, 0.0925, outward * (thickness / 2 + 0.028)], town.sill)
      plinth.userData.ignorePlacement = true
    }
    addTownGroundDetails(group, length, height, thickness, outward, openings, town, customFacade ? undefined : frontageStyle)
    if (!customIvy && arch && frontageStyle?.cornerStyle === 'timber-post' && isPackAssetInstalled(arch.packId)) {
      const vineSeed = (frontageSeed ?? 0) * 19 + Math.round(length * 100) + wall.id.charCodeAt(wall.id.length - 1)
      if (Math.abs(vineSeed) % 10 < 5) {
        const freeSpans = wallFreeSpans(length, openings, 0.22).filter(span => span.right - span.left >= 0.85)
        const chosen = freeSpans[Math.abs(vineSeed) % Math.max(1, freeSpans.length)]
        if (chosen) {
          const vx = chosen.left === 0 ? chosen.left + 0.45 : chosen.right === length ? chosen.right - 0.45 : (chosen.left + chosen.right) / 2
          const outRot = outward < 0 ? Math.PI : 0
          mountArchAsset(group, arch.packId, 'vine', vineSeed, arch.tracker, (vineInst, bounds) => {
            const scale = 0.62 + (Math.abs(vineSeed) % 3) * 0.08
            vineInst.scale.setScalar(scale)
            vineInst.rotation.y = outRot
            const targetTop = Math.min(height - 0.15, 2.25)
            vineInst.position.set(vx, targetTop - bounds.max.y * scale, outward * (thickness / 2 + 0.055))
          })
        }
      }
    }
  }
  if (facade && outward && wall.roomIds.length === 1 && !customFacade) {
    addWallFacadeDetails(group, {
      wall, length, height, thickness, outward, openings, corners: cuts.corners ?? [],
      plinth: town ? { height: 0.185, protrusion: 0.063 } : undefined,
      seed: frontageSeed, weatheringMultiplier,
    }, facade)
  }
  group.traverse(node => {
    if (node instanceof THREE.Mesh) {
      node.userData.wallId = wall.id
      if (normal) node.userData.exteriorWallNormal = normal.toArray()
      if (!node.userData.pickTarget) {
        let openingId: string | undefined
        for (let ancestor: THREE.Object3D | null = node; ancestor && ancestor !== group; ancestor = ancestor.parent) {
          if (typeof ancestor.userData.openingId === 'string') { openingId = ancestor.userData.openingId; break }
        }
        node.userData.pickTarget = openingId
          ? { kind: 'opening' as const, id: openingId, wallId: wall.id }
          : { kind: 'wall' as const, id: wall.id }
      }
    }
  })
  return { group, height, normal, center: new THREE.Vector2(group.position.x + dx / 2, group.position.z + dz / 2) }
}

function buildLowFence(
  wall: WallV2, palette: WallPalette, terrainProvider: TerrainProviderV2 | undefined, tracker: ResourceTracker,
): { group: THREE.Group; center: THREE.Vector2; height: number; normal?: THREE.Vector2 } | undefined {
  const [dx, dz] = [(wall.endMm.x - wall.startMm.x) / 1000, (wall.endMm.y - wall.startMm.y) / 1000]
  const length = Math.hypot(dx, dz)
  const height = wall.heightMm / 1000
  const thickness = wall.thicknessMm / 1000
  if (!(length > 0.001 && height > 0 && thickness > 0)) return undefined

  const group = new THREE.Group()
  group.name = `low-fence-${wall.id}`
  group.userData.wallId = wall.id
  group.userData.isLowFence = true
  group.userData.pickTarget = { kind: 'wall' as const, id: wall.id }
  const startX = wall.startMm.x / 1000
  const startY = wall.elevationMm / 1000
  const startZ = wall.startMm.y / 1000
  group.position.set(startX, startY, startZ)
  group.rotation.y = -Math.atan2(dz, dx)

  const railMaterial = palette.trim
  const postMaterial = tracker.trackMaterial(palette.trim.clone())
  postMaterial.color.multiplyScalar(0.84)

  const postCount = Math.max(1, Math.round(length / 1.2))
  const postWidth = THREE.MathUtils.clamp(thickness * 0.65, 0.08, 0.16)
  const capWidth = postWidth * 1.28
  const capHeight = Math.min(0.055, Math.max(0.02, height * 0.08))
  const railHeight = THREE.MathUtils.clamp(height * 0.09, 0.045, 0.11)
  const railDepth = THREE.MathUtils.clamp(postWidth * 0.55, 0.035, 0.085)

  const groundOffsetAt = (localX: number): number => {
    if (!terrainProvider) return 0
    const t = localX / length
    return terrainProvider.getGroundHeightAt(startX + dx * t, startZ + dz * t) - startY
  }

  const stations: { lx: number; footY: number }[] = []
  for (let i = 0; i <= postCount; i++) {
    const lx = (length * i) / postCount
    const footY = groundOffsetAt(lx)
    stations.push({ lx, footY })
    const post = addBox(group, 'fence-post', [postWidth, height, postWidth], [lx, footY + height / 2, 0], postMaterial)
    post.userData.wallId = wall.id
    post.userData.pickTarget = { kind: 'wall' as const, id: wall.id }
    const cap = addBox(group, 'fence-post-cap', [capWidth, capHeight, capWidth], [lx, footY + height + capHeight / 2, 0], railMaterial)
    cap.userData.wallId = wall.id
    cap.userData.pickTarget = { kind: 'wall' as const, id: wall.id }
  }

  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1], b = stations[i]
    for (const frac of [0.35, 0.78] as const) {
      const rail = addBeam(
        group, 'fence-rail',
        new THREE.Vector3(a.lx, a.footY + height * frac, 0),
        new THREE.Vector3(b.lx, b.footY + height * frac, 0),
        railHeight, railDepth, railMaterial,
      )
      rail.userData.wallId = wall.id
      rail.userData.pickTarget = { kind: 'wall' as const, id: wall.id }
    }
  }

  return { group, height, center: new THREE.Vector2(startX + dx / 2, startZ + dz / 2) }
}

function buildDerivedFoundation(
  foundation: DerivedFoundationV2, room: RoomV2 | undefined, material: THREE.Material,
): THREE.Group | undefined {
  const fGroup = new THREE.Group()
  fGroup.name = `derived-foundation-${foundation.roomId}`
  fGroup.userData.foundationId = foundation.id
  fGroup.userData.roomId = foundation.roomId
  fGroup.userData.pickTarget = { kind: 'room' as const, id: foundation.roomId }

  let centerX = 0, centerZ = 0, hasCenter = false
  if (room && room.polygonMm.length >= 3) {
    for (const pt of room.polygonMm) { centerX += pt.x / 1000; centerZ += pt.y / 1000 }
    centerX /= room.polygonMm.length
    centerZ /= room.polygonMm.length
    hasCenter = true
  }

  const baseDepth = 0.24
  const targetCourseHeight = 0.32
  for (const seg of foundation.segments) {
    const ax = seg.startMm.x / 1000, az = seg.startMm.y / 1000
    const bx = seg.endMm.x / 1000, bz = seg.endMm.y / 1000
    const topY = seg.topElevationMm / 1000
    const bottomY = seg.bottomElevationMm / 1000
    const dx = bx - ax, dz = bz - az
    const len = Math.hypot(dx, dz)
    const height = topY - bottomY
    if (!(len > 0.001 && height > 0.001)) continue

    let nx = -dz / len, nz = dx / len
    const midX = (ax + bx) / 2, midZ = (az + bz) / 2
    if (hasCenter && (centerX - midX) * nx + (centerZ - midZ) * nz < 0) {
      nx = -nx
      nz = -nz
    }
    const offsetX = midX + nx * 0.01
    const offsetZ = midZ + nz * 0.01
    const angle = -Math.atan2(dz, dx)

    const courses = THREE.MathUtils.clamp(Math.ceil(height / targetCourseHeight), 1, 16)
    const actualCourseH = height / courses
    for (let c = 0; c < courses; c++) {
      const stepExtra = Math.min(0.15, (courses - 1 - c) * 0.025)
      const cy = bottomY + (c + 0.5) * actualCourseH
      const course = addBox(
        fGroup, 'foundation-course',
        [len, Math.max(0.01, actualCourseH - 0.004), baseDepth + stepExtra],
        [offsetX, cy, offsetZ],
        material,
      )
      course.rotation.y = angle
      course.castShadow = true
      course.receiveShadow = true
      course.userData.roomId = foundation.roomId
      course.userData.pickTarget = { kind: 'room' as const, id: foundation.roomId }
    }
  }

  return fGroup.children.length > 0 ? fGroup : undefined
}

function* addWallFoundation(parent: THREE.Group, wall: WallV2, cuts: WallCuts, outward: THREE.Vector2, terrain: TerrainProviderV2,
  sampleStep: number, stone: THREE.Material, repeat: Tiling | undefined, tracker: ResourceTracker) {
  const a = planPoint(wall.startMm), b = planPoint(wall.endMm)
  const half = wall.thicknessMm / 2000
  const base = wall.elevationMm / 1000
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  const steps = Math.max(1, Math.min(2048, Math.ceil(length / sampleStep)))
  let lowest = base
  const heights = new Float64Array(steps + 1).fill(base)
  // The wall centerline is already flat. Sample the exposed face and the ground beyond the room's blend band.
  const offsets = wall.roomIds.length ? [0, half, half + 0.5] : [-half, 0, half]
  for (let i = 0; i <= steps; i++) {
    if (i && i % 32 === 0) yield
    const x = THREE.MathUtils.lerp(a[0], b[0], i / steps), z = THREE.MathUtils.lerp(a[1], b[1], i / steps)
    for (const offset of offsets) heights[i] = Math.min(heights[i], terrain.getGroundHeightAt(x + outward.x * offset, z + outward.y * offset))
    lowest = Math.min(lowest, heights[i])
  }
  const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length
  const corners: PlanRing = [a, b, b, a].map(([x, z], i) => {
    const [along, across] = i === 0 || i === 3 ? cuts.start : cuts.end
    const side = i < 2 ? half : -half
    return [x + side * (dx * along - dz * across), z + side * (dz * along + dx * across)]
  })
  for (const p of corners) lowest = Math.min(lowest, terrain.getGroundHeightAt(...p))
  if (lowest >= base - 0.001) return
  if (ringArea(corners) < 0) corners.reverse()
  // Keep the footing anchored when cutaway mode shortens the wall above it.
  const rim: PlanRing = []
  for (let i = 0; i < corners.length; i++) {
    const from = corners[i], to = corners[(i + 1) % corners.length]
    const count = i % 2 ? 1 : steps
    for (let j = 0; j < count; j++) rim.push([THREE.MathUtils.lerp(from[0], to[0], j / count), THREE.MathUtils.lerp(from[1], to[1], j / count)])
  }
  // Follow the local low point of each span instead of extending the entire
  // foundation to the deepest valley. Include both neighbours at a joint.
  const bottom = (x: number, z: number) => {
    const i = THREE.MathUtils.clamp(Math.round(((x - a[0]) * dx + (z - a[1]) * dz) / length * steps), 0, steps)
    return Math.min(heights[Math.max(0, i - 1)], heights[i], heights[Math.min(steps, i + 1)], terrain.getGroundHeightAt(x, z)) - 0.04
  }
  const skirt = addMesh(parent, 'wall-foundation-skirt', tracker.trackGeometry(yield* ringStripSteps(rim, rim, bottom, base, repeat)), stone)
  skirt.userData.wallId = wall.id
}

function roofPolygons(polygons: clipping.MultiPolygon): PlanPolygon[] {
  return polygons.flatMap(([outer, ...holes]) => {
    const boundary = polygonRing(outer)
    return boundary.length ? [[boundary, ...holes.map(h => polygonRing(h)).filter(h => h.length)]] : []
  })
}

function boundaryBands(footprint: PlanPolygon[], distance: number): clipping.MultiPolygon {
  // With CCW exteriors and CW holes, a positive distance sweeps outwards. Each edge and joint
  // contributes locally, including where an offset would cross another arm of a concave polygon.
  const bands: clipping.MultiPolygon = []
  for (const polygon of footprint) for (const ring of polygon) {
    const normals = edgeNormals(ring)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const before = normals[(i + ring.length - 1) % ring.length], after = normals[i]
      const start: PlanPoint = [a[0] + after[0] * distance, a[1] + after[1] * distance]
      bands.push([[a, start, [b[0] + after[0] * distance, b[1] + after[1] * distance], b]])
      if ((before[0] * after[1] - before[1] * after[0]) * distance > 0) {
        bands.push([[a, [a[0] + before[0] * distance, a[1] + before[1] * distance], miterPoint(a, before, after, distance), start]])
      }
    }
  }
  return bands
}

function sweepFootprint(footprint: PlanPolygon[], distance: number, operation: 'union' | 'intersection'): PlanPolygon[] {
  // Put both operands on the same micrometre lattice. Nearly coincident floating-point edges
  // in a sampled shoreline can otherwise leave the polygon sweep with an unclosed contour.
  const microns = 1e6
  const fixed = footprint.map(p => p.map(r => r.map(([x, z]): PlanPoint => [Math.round(x * microns), Math.round(z * microns)])))
  const bands = boundaryBands(fixed, distance * microns)
  for (const polygon of bands) for (const ring of polygon) for (const p of ring) {
    p[0] = Math.round(p[0])
    p[1] = Math.round(p[1])
  }
  return clipping[operation](fixed, bands).map(p => p.map(r => r.map(([x, z]): PlanPoint => [x / microns, z / microns])))
}

function expandFootprint(footprint: PlanPolygon[], distance: number): PlanPolygon[] {
  return footprint.length && distance > 0 ? roofPolygons(sweepFootprint(footprint, distance, 'union')) : footprint
}

export function interiorBand(ring: PlanRing, width: number): PlanPolygon[] {
  const outline = polygonRing(ring)
  if (!outline.length) return []
  if (ringArea(outline) < 0) outline.reverse()
  return sweepFootprint([[outline]], -width, 'intersection')
}

function inPolygon(x: number, z: number, [outer, ...holes]: PlanPolygon): boolean {
  return pointInRing(x, z, outer) && !holes.some(ring => pointInRing(x, z, ring))
}

interface RoofFrame {
  frontageAxis: 'x' | 'y'
  mirrored?: boolean
  toLocal(x: number, z: number): PlanPoint
  toWorld(x: number, z: number): PlanPoint
}

function roofFrame(building: BuildingV2 | undefined, rooms: RoomV2[], frontage = false): RoofFrame | undefined {
  if (rooms.length !== 1) return
  const ring = footprintRing(rooms[0].polygonMm)
  if (ring.length < 3) return
  const rectangle = ring.length === 4
  const roof = rooms[0].frontage?.roof ?? building?.roof
  const useRoomFrame = usesBuildingRoofProfile(building, rooms[0]) || roof?.style === 'gambrel'
    || roof?.style === 'saltbox' || roof?.style === 'spire'
  const profile = resolveBuildingProfile(building, rooms[0])
  const mirrored = Boolean(profile.mirroredX) !== Boolean(profile.mirroredY)
  const ordered = useRoomFrame && mirrored ? ring.toReversed() : ring
  const [a, b, c, d] = ordered.map(([x, z]) => ({ x: x * 1000, y: z * 1000 }))
  const dx = b.x - a.x, dz = b.y - a.y
  const length = Math.hypot(dx, dz)
  if (length < 1) return
  const cos = dx / length, sin = dz / length
  const rightAngles = rectangle
    && Math.hypot(c.x - b.x - d.x + a.x, c.y - b.y - d.y + a.y) <= 3
    && Math.abs((d.x - a.x) * cos + (d.y - a.y) * sin) <= 3
  if (!useRoomFrame && (!rightAngles || (!frontage && !building?.facade))) return
  const frontageAxis = useRoomFrame ? 'x'
    : Math.abs(dx) > Math.abs(dz) || (Math.abs(dx) === Math.abs(dz) && dx * dz > 0) ? 'x' : 'y'
  const x0 = a.x / 1000, z0 = a.y / 1000
  return {
    frontageAxis,
    mirrored,
    toLocal: (x, z) => [(x - x0) * cos + (z - z0) * sin, -(x - x0) * sin + (z - z0) * cos],
    toWorld: (x, z) => [x0 + x * cos - z * sin, z0 + x * sin + z * cos],
  }
}

function roofProfile(
  polygon: PlanPolygon, roof: BuildingV2['roof'], base: number, id: string, frame: RoofFrame | undefined,
  legacy: 'detached' | 'frontage' | undefined, saltboxSide?: -1 | 1,
) {
  const profile = buildExtendedRoofProfile(polygon, { ...roof, id, overhangMm: 0, saltboxSide, legacy }, base, frame)
  profile.envelope.holes = polygon.slice(1)
  return { ...profile, peak: profile.peakY }
}

function roofFaceClipper(polygon: PlanPolygon, frame?: RoofFrame) {
  if (!frame) return (face: PlanRing) => roofPolygons(clipping.intersection(polygon, [face]))
  // A rotated face and its eave can be a few rounding bits apart in world coordinates.
  // Clip both rings on the same micrometre grid in the roof frame.
  const microns = 1e6
  const localRing = (ring: PlanRing): PlanRing => ring.map(([x, z]) => {
    const [u, v] = frame.toLocal(x, z)
    return [Math.round(u * microns), Math.round(v * microns)]
  })
  const local = polygon.map(localRing)
  return (face: PlanRing) => roofPolygons(clipping.intersection(local, [localRing(face)]).map(clip =>
    clip.map(ring => ring.map(([x, z]) => frame.toWorld(x / microns, z / microns)))))
}

function splitRoofEdges(ring: PlanRing, slopes: ((x: number, z: number) => number)[]): PlanRing {
  return openRing(ring.flatMap((point, i) => {
    const end = ring[(i + 1) % ring.length]
    const cuts = new Set([0])
    for (let a = 0; a < slopes.length; a++) {
      for (let b = a + 1; b < slopes.length; b++) {
        const from = slopes[a](...point) - slopes[b](...point)
        const to = slopes[a](...end) - slopes[b](...end)
        if (from === to) continue
        const t = from / (from - to)
        if (t > 0.000001 && t < 0.999999) cuts.add(t)
      }
    }
    return [...cuts].sort((a, b) => a - b).map((t): PlanPoint => [
      THREE.MathUtils.lerp(point[0], end[0], t), THREE.MathUtils.lerp(point[1], end[1], t),
    ])
  }))
}

function addRidge(group: THREE.Group, polygon: PlanPolygon, profile: ReturnType<typeof roofProfile>, material: THREE.Material): void {
  const { fromUV, toUV, ridge, start, end, peak } = profile
  if (end - start < 0.001) {
    const [x, z] = fromUV(start, ridge)
    if (inPolygon(x, z, polygon)) addBox(group, 'roof-ridge-cap', [0.18, 0.10, 0.18], [x, peak, z], material)
    return
  }
  const cuts = new Set([start, end])
  for (const ring of polygon) {
    for (let i = 0; i < ring.length; i++) {
      const [u, v] = toUV(...ring[i])
      const [nextU, nextV] = toUV(...ring[(i + 1) % ring.length])
      const t = (ridge - v) / (nextV - v)
      if (t >= 0 && t <= 1) {
        const intersection = THREE.MathUtils.lerp(u, nextU, t)
        if (intersection > start && intersection < end) cuts.add(intersection)
      }
    }
  }
  const edges = [...cuts].sort((a, b) => a - b)
  for (let i = 1; i < edges.length; i++) {
    const [a, b] = [edges[i - 1], edges[i]]
    if (b - a < 0.001) continue
    if (!inPolygon(...fromUV((a + b) / 2, ridge), polygon)) continue
    const [[ax, az], [bx, bz]] = [fromUV(a, ridge), fromUV(b, ridge)]
    addBeam(group, 'roof-ridge-cap', new THREE.Vector3(ax, peak + 0.012, az), new THREE.Vector3(bx, peak + 0.012, bz), 0.115, 0.19, material)
  }
}

function addChimney(
  group: THREE.Group, footprint: PlanPolygon[], building: BuildingV2, roofHeight: Height,
  materials: RoofPalette, rooms: readonly RoomV2[],
): void {
  let site: PlanPoint | undefined
  const specified = building.roof.chimneyPositionMm
  if (specified) {
    const [x, z] = [specified.x / 1000, specified.y / 1000]
    if (footprint.some(polygon => inPolygon(x, z, polygon))) site = [x, z]
  }
  if (!site) {
    let largest = 0
    for (const polygon of footprint) {
      const { points, indices } = triangulate(polygon)
      for (let i = 0; i < indices.length; i += 3) {
        const triangle = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]]
        const size = Math.abs(ringArea(triangle))
        if (size <= largest) continue
        const center: PlanPoint = [triangle.reduce((total, [x]) => total + x, 0) / 3, triangle.reduce((total, [, z]) => total + z, 0) / 3]
        if (!Number.isFinite(heightAt(roofHeight, ...center))) continue
        largest = size
        site = center
      }
    }
  }
  if (!site) return
  const [x, z] = site
  const y = heightAt(roofHeight, x, z)
  if (!Number.isFinite(y)) return
  const stone = materials.tile('stone').material
  addBox(group, 'stone-chimney', [0.62, 1.44, 0.55], [x, y + 0.21, z], stone)
  addBox(group, 'chimney-coping', [0.75, 0.13, 0.68], [x, y + 0.96, z], stone)
  const flue = addBox(group, 'chimney-flue', [0.44, 0.022, 0.37], [x, y + 1.028, z], materials.flue())
  const roomId = rooms.length === 1 ? rooms[0].id : rooms.find(room => inPolygon(x, z, [footprintRing(room.polygonMm)]))?.id
  addChimneyVent(flue, 0, .016, 0, building.id, roomId)
}

type RoofProfile = ReturnType<typeof roofProfile>

function roofEdges(ring: PlanRing, profile: RoofProfile): PlanRing {
  if (!profile.envelope.facets) return splitRoofEdges(ring, profile.slopes)
  return openRing(ring.flatMap((a, index) => {
    const b = ring[(index + 1) % ring.length]
    return roofSegmentCuts(profile.envelope, a, b).slice(0, -1).map((t): PlanPoint =>
      [THREE.MathUtils.lerp(a[0], b[0], t), THREE.MathUtils.lerp(a[1], b[1], t)])
  }))
}

interface RoofPatch {
  polygon: PlanPolygon
  profile: RoofProfile
}

function* clipRoofParts(
  parts: readonly THREE.Object3D[], envelope: RoofEnvelope3D, neighbours: readonly RoofEnvelope3D[], tracker?: ResourceTracker,
) {
  if (!neighbours.length) return
  const identity = new THREE.Matrix4()
  let remaining = 0
  for (const part of parts) {
    if (!(part instanceof THREE.Mesh) || part.userData.ignoreRoofClip) continue
    const source = part.geometry as THREE.BufferGeometry
    if (remaining <= 0) {
      yield
      remaining = 512
    }
    remaining -= source.index?.count ?? source.getAttribute('position').count
    part.updateMatrix()
    const transformed = !part.matrix.equals(identity)
    // Keep groups and attributes, but avoid rebuilding procedural primitives
    // in clone() just to overwrite them with the transformed clipping input.
    const world = transformed ? new THREE.BufferGeometry().copy(source).applyMatrix4(part.matrix) : source
    const visible = clipRoofGeometryAgainstNeighbours(world, envelope, neighbours)
    if (visible !== world) {
      if (tracker) tracker.disposeGeometry(source)
      else source.dispose()
      if (visible.index?.count === 0 || !visible.getAttribute('position').count) {
        visible.dispose()
        part.removeFromParent()
      } else {
        part.geometry = visible
        part.position.set(0, 0, 0)
        part.quaternion.identity()
        part.scale.set(1, 1, 1)
      }
    }
    if (transformed) world.dispose()
  }
}

function registerRoofDeck(decks: RoofDeck[], mesh: THREE.Mesh) {
  const geometry = mesh.geometry
  const positions = geometry.getAttribute('position')
  if (!positions?.count) return
  const indices = geometry.index?.array ?? Uint32Array.from({ length: positions.count }, (_, index) => index)
  if (indices.length) decks.push({ positions: positions.array, indices })
}

function mountRoofSurfaces(group: THREE.Group, name: string, parts: THREE.BufferGeometry[], material: THREE.Material) {
  if (!parts.length) return
  if (parts.length === 1) {
    addMesh(group, name, parts[0], material)
    return
  }
  const geometry = mergeGeometries(parts)
  for (const part of parts) part.dispose()
  if (geometry) addMesh(group, name, geometry, material)
}

function roofSampler(patches: RoofPatch[], neighbours: readonly RoofEnvelope3D[]): SampleBuildingRoof {
  return (x, z) => {
    for (const patch of patches) {
      const surface = sampleRoofSurface(patch.profile.envelope, neighbours, x, z)
      if (surface) return surface
    }
  }
}

function planDetachedRoofs(
  building: BuildingV2, view: Pick<WorldViewV2, 'walls'>, rooms: RoomV2[], excluded?: PlanPolygon[],
) {
  const rings = rooms.map(room => footprintRing(room.polygonMm)).filter(ring => ring.length >= 3)
  const footprint = rings.length ? roofPolygons(clipping.union([rings[0]], ...rings.slice(1).map(ring => [ring]))) : []
  const expanded = expandFootprint(footprint, Math.max(0, building.roof.overhangMm / 1000))
  const roofs = excluded?.length && expanded.length ? roofPolygons(clipping.difference(expanded, ...excluded)) : expanded
  const frame = roofFrame(building, rooms)
  const roomIds = new Set(rooms.map(room => room.id))
  const walls = view.walls.filter(wall => wall.roomIds.some(id => roomIds.has(id)))
  const base = walls.length ? Math.max(...walls.map(wall => (wall.elevationMm + wall.heightMm) / 1000))
    : Math.max(...rooms.map(room => room.elevationMm / 1000)) + 2.65
  const room = rooms[0]
  const profile = resolveBuildingProfile(building, room)
  const allCarved = rooms.length > 0 && rooms.every(candidate => candidate.carveKind === 'cavern' || candidate.carveKind === 'dungeon')
  const roof = room?.storeySection?.hasRoof === false || allCarved ? { ...building.roof, style: 'none' as const } : building.roof
  const patches = roofs.map((polygon, index): RoofPatch => ({
    polygon,
    profile: roofProfile(polygon, roof, base + (isRoofDeckStyle(roof.style) || roof.style === 'none' ? 0 : 0.18),
      `roof:${building.id}/${room?.id}/${index}`, frame, usesBuildingRoofProfile(building, room) ? undefined : 'detached', profile.saltboxSide),
  }))
  for (const { polygon, profile: shape } of patches) {
    const body = footprint.find(part => inPolygon(...part[0][0], polygon)) ?? footprint[0]
    if (body) shape.envelope.body = { polygon: body, bottom: Math.min(...rooms.map(room => room.elevationMm / 1000)),
      top: roof.style === 'none' ? base : shape.envelope.baseY }
  }
  return { building, rooms, frame, base, footprint, patches, roof }
}

function* buildRoof(
  shape: ReturnType<typeof planDetachedRoofs>, view: WorldViewV2, materials: RoofPalette, palette: WallPalette,
  decks: RoofDeck[], neighbours: readonly RoofEnvelope3D[],
  tracker?: ResourceTracker, surfaceTextureMode: SurfaceTextureMode = 'blend-2d',
  themedRoofChimney = false,
): BuildSteps<THREE.Group> {
  const { building, rooms, frame, base, footprint, patches, roof } = shape
  const group = new THREE.Group()
  group.name = 'roof'
  group.userData.roofGroup = true
  group.userData.buildingId = building.id
  group.userData.exteriorOnly = rooms.every(room => room.purpose === 'district-exterior')
  if (roof.style === 'none' || !patches.length) return group
  const tileInfo = materials.tile(roof.material)
  const material = roof.surfaceAssetRef && tracker
    ? resolveSurfaceAssetMaterial(tileInfo.triple, roof.surfaceAssetRef, view, tracker, surfaceTextureMode)
    : tileInfo.material
  const repeat = tileInfo.repeat
  for (const { polygon, profile } of patches) {
    const first = group.children.length
    if (isRoofDeckStyle(roof.style)) {
      const top = profile.height(...polygon[0][0])
      addMesh(group, 'flat-roof-deck', surfaceGeometry(polygon, top, repeat), material)
      addMesh(group, 'roof-underside', surfaceGeometry(polygon, base, repeat, false), material)
      for (const ring of polygon) {
        addMesh(group, 'flat-roof-slab-edge', ringStrip(ring, ring, base, top, repeat), material)
        if (roof.style === 'battlement' || (roof.style === 'flat' && !usesBuildingRoofProfile(building, rooms[0]))) addBattlementParapet(group, ring, top, material)
      }
      yield* clipRoofParts(group.children.slice(first), profile.envelope, neighbours)
      continue
    }
    const clipFace = roofFaceClipper(polygon, frame)
    const underside = (x: number, z: number) => profile.height(x, z) - 0.16
    const decks: THREE.BufferGeometry[] = [], linings: THREE.BufferGeometry[] = []
    for (const [index, face] of profile.faces.entries()) {
      if (index && index % 8 === 0) yield
      for (const rings of clipFace(face)) {
        const slope = profile.slopes[index]
        const deck = surfaceGeometry(rings, slope, repeat)
        const lining = surfaceGeometry(rings, (x, z) => slope(x, z) - 0.16, repeat, false)
        if (roof.style === 'spire') {
          decks.push(deck)
          linings.push(lining)
        } else {
          addMesh(group, 'pitched-roof-deck', deck, material)
          addMesh(group, 'roof-underside', lining, material)
        }
      }
    }
    mountRoofSurfaces(group, 'pitched-roof-deck', decks, material)
    mountRoofSurfaces(group, 'roof-underside', linings, material)
    for (const outline of polygon) {
      const ring = roofEdges(outline, profile)
      addMesh(group, 'roof-eave-fascia', ringStrip(ring, ring, underside, profile.height), palette.trim)
    }
    for (const original of clipping.intersection(footprint, polygon)) {
      for (const outline of original) {
        const ring = roofEdges(openRing(outline), profile)
        addMesh(group, roof.style === 'gable' ? 'timber-plaster-gable' : 'hip-roof-wall-cap',
          ringStrip(ring, ring, base, underside, palette.repeat[1]), palette.panel)
        if (roof.style === 'gable') {
          for (let i = 0; i < ring.length; i++) {
            const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
            if (Math.max(underside(...a), underside(...b)) - base < 0.22) continue
            addBeam(group, 'gable-timber', new THREE.Vector3(a[0], underside(...a), a[1]),
              new THREE.Vector3(b[0], underside(...b), b[1]), 0.09, 0.12, palette.trim)
          }
        }
      }
    }
    if (roof.style !== 'spire') addRidge(group, polygon, profile, palette.trim)
    yield* clipRoofParts(group.children.slice(first), profile.envelope, neighbours)
  }
  for (const node of group.children) {
    if (node instanceof THREE.Mesh && (node.name === 'pitched-roof-deck' || node.name === 'flat-roof-deck')) registerRoofDeck(decks, node)
  }
  if (roof.hasChimney && !isRoofDeckStyle(roof.style) && !themedRoofChimney && !usesBuildingRoofChimney(building, rooms[0])) {
    const sampleRoof = roofSampler(patches, neighbours)
    addChimney(group, footprint, building, (x, z) => sampleRoof(x, z)?.y ?? NaN, materials, rooms)
  }
  return group
}

function townRoofShape(plan: TownRoomPlan, building: BuildingV2, style?: TownFrontageStyle3D) {
  const carved = plan.room.carveKind === 'cavern' || plan.room.carveKind === 'dungeon'
  const roof = plan.room.storeySection?.hasRoof === false || carved ? { ...plan.frontage.roof, style: 'none' as const } : plan.frontage.roof
  const pitched = roof.style !== 'none' && !isRoofDeckStyle(roof.style)
  const jetty = plan.frontage.storeys > 1 && style?.upperJettyMm ? style.upperJettyMm / 1000 : 0
  const extraOverhang = pitched && style?.extraRoofOverhangMm ? style.extraRoofOverhangMm / 1000 : 0
  const overhang = roof.overhangMm / 1000 + extraOverhang + jetty
  const outline = townOutline(plan, overhang)
  const ring = ringArea(outline) > 0 ? outline : outline.toReversed()
  const polygon = plan.convex || !usesBuildingRoofProfile(building, plan.room) ? [ring] : expandFootprint([[ring]], overhang)[0] ?? [ring]
  const frame = roofFrame(building, [plan.room], true)
  const effectiveRoof = pitched && style?.minRoofPitchDeg
    ? { ...roof, pitchDeg: Math.max(roof.pitchDeg, style.minRoofPitchDeg) }
    : roof
  const profile = roofProfile(polygon, effectiveRoof, plan.top + (pitched ? 0.16 : 0),
    `frontage:${plan.room.id}`, frame, 'frontage', resolveBuildingProfile(building, plan.room).saltboxSide)
  profile.envelope.body = {
    polygon: [townOutline(plan, jetty)], bottom: plan.room.elevationMm / 1000,
    top: profile.envelope.baseY,
  }
  // Rails and rooftop fittings use the room's edge indices and outward normals.
  // Only the deck mesh needs the winding normalized for polygon clipping.
  return { plan, outline, polygon, frame, profile, roof }
}

type TownRoofShape = ReturnType<typeof townRoofShape>

function towerShape(view: Pick<WorldViewV2, 'walls'>, room: RoomV2, building: BuildingV2,
  profile: ReturnType<typeof resolveBuildingProfile>) {
  const tower = room.tower!
  const carved = room.carveKind === 'cavern' || room.carveKind === 'dungeon'
  const roof = room.storeySection?.hasRoof === false || carved ? { ...building.roof, style: 'none' as const } : room.frontage?.roof ?? building.roof
  const baseY = room.elevationMm / 1000
  const wallTopY = Math.max(baseY, ...view.walls.filter(wall => wall.roomIds.includes(room.id))
    .map(wall => (wall.elevationMm + wall.heightMm) / 1000))
  return {
    roof,
    shape: {
      roomId: room.id, centerM: planPoint(tower.centerMm), radiusM: tower.radiusMm / 1000,
      segments: tower.segments ?? planRing(room.polygonMm).length, phase: THREE.MathUtils.degToRad(tower.phaseDeg ?? 0),
      baseY, wallTopY: wallTopY > baseY ? wallTopY : baseY + profile.storeyHeightMm / 1000,
      storeys: profile.storeys, storeyHeightM: profile.storeyHeightMm / 1000,
      roofStyle: roof.style, pitchDeg: roof.pitchDeg, ridgeAxis: roof.ridgeAxis, saltboxSide: profile.saltboxSide,
      overhangM: roof.overhangMm / 1000,
    },
  }
}

type GuidePoint = [x: number, height: number, z: number]

/** Plan only the selected shells, without meshes, asset requests or a scene swap. */
export function buildingGuides(view: Pick<WorldViewV2, 'audience' | 'rooms' | 'buildings' | 'walls'>,
  selected: ReadonlySet<string>, resolvePack: PackResolver) {
  const levels: GuidePoint[][] = [], posts: GuidePoint[][] = [], roofs: GuidePoint[][] = []
  const town = planTownRooms(view, selected)
  for (const room of view.rooms) {
    if (!selected.has(room.id)) continue
    const building = view.buildings.find(item => item.roomIds.includes(room.id) || item.id === room.buildingId)
    if (!building) continue
    const plan = town.get(room.id)
    const profile = resolveBuildingProfile(building, room)
    const ring = planRing(room.polygonMm)
    const ground = room.elevationMm / 1000
    const style = resolvePack(room.packId ?? building.packId).getTownFrontageStyle?.()
    const shape = plan && townRoofShape(plan, building, style)
    const round = room.tower && towerShape(view, room, building, profile).shape
    const detached = !shape && !round ? planDetachedRoofs(building, view, [room]) : undefined
    const base = plan?.base ?? detached?.base ?? round!.wallTopY
    const step = plan?.storeyHeight ?? profile.storeyHeightMm / 1000
    const top = base + (profile.storeys - 1) * step
    const outline = shape?.profile.envelope.body?.polygon[0] ?? ring
    levels.push(ring.map(([x, z]) => [x, ground, z]))
    for (let i = 0; i < profile.storeys; i++) levels.push(outline.map(([x, z]) => [x, base + i * step, z]))
    for (const [i, [x, z]] of outline.entries()) {
      if (!room.tower || i % Math.ceil(outline.length / 6) === 0) posts.push([[x, ground, z], [x, top, z]])
    }
    if (room.storeySection?.hasRoof === false || (round?.roofStyle ?? shape?.roof.style ?? detached?.roof.style) === 'none') continue
    if (round) {
      const tower = prepareRoundTowerEnvelope(round)
      if (tower.cone) {
        const { cx, cz, peakY } = tower.cone
        for (const [x, z] of tower.footprint) posts.push([[x, top, z], [cx, peakY, cz]])
      } else {
        posts.push(...tower.ridgeSegments)
        roofs.push(tower.footprint.map(([x, z]) => [x, tower.heightAt(x, z), z]))
      }
      continue
    }
    for (const patch of shape ? [shape] : detached?.patches ?? []) {
      const { polygon, profile } = patch
      const clip = roofFaceClipper(polygon, shape?.frame ?? detached?.frame)
      for (const face of profile.faces) for (const [outer] of clip(face)) {
        roofs.push(outer.map(([x, z]) => [x, profile.height(x, z), z]))
      }
    }
  }
  return { levels, posts, roofs }
}

/** A narrow raised edge separates tiles on the gable end from roofs visible behind it.
 * Inset the entire trim into its own deck so it never crosses a party wall. */
function gableEdgeTrim(eave: PlanRing, profile: ReturnType<typeof roofProfile>) {
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  const width = Math.min(0.065, (profile.end - profile.start) * 0.1)
  for (const [i, a] of eave.entries()) {
    const b = eave[(i + 1) % eave.length]
    const [u, v] = profile.toUV(...a), [s, t] = profile.toUV(...b)
    if (Math.abs(v - t) < 0.01 || Math.abs(u - s) > 0.006) continue
    const inset = u < (profile.start + profile.end) / 2 ? width : -width
    const offset = positions.length / 3
    for (const [x, z] of [a, b, profile.fromUV(s + inset, t), profile.fromUV(u + inset, v)]) {
      positions.push(x, profile.height(x, z) + 0.023, z)
      uvs.push(x, z)
    }
    indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3)
  }
  return meshGeometry(positions, uvs, indices, true)
}

function townAdjoiningRoofHeight(
  adjacent: TownRoofShape | undefined,
  start: PlanPoint, end: PlanPoint, outward: PlanPoint,
): number {
  if (!adjacent) return Infinity
  const { plan, profile, roof } = adjacent
  if (isRoofDeckStyle(roof.style)) return plan.top + (roof.style === 'battlement' ? 0.72 : 1.22)
  if (roof.style === 'none') return plan.top
  const samples = [0, 0.18].flatMap(offset => {
    const edge = [start, end].map(([x, z]): PlanPoint => [x + offset * outward[0], z + offset * outward[1]])
    return roofSegmentCuts(profile.envelope, edge[0], edge[1]).map((t): PlanPoint =>
      [THREE.MathUtils.lerp(edge[0][0], edge[1][0], t), THREE.MathUtils.lerp(edge[0][1], edge[1][1], t)])
  })
  return Math.max(...samples.map(([x, z]) => profile.height(x, z)))
}

function* buildTownRoof(
  building: BuildingV2, shape: TownRoofShape, palette: TownPalette, materials: RoofPalette, decks: RoofDeck[],
  neighbours: readonly RoofEnvelope3D[],
  adjoiningRoof: NeighbourRoofHeight, style?: TownFrontageStyle3D, arch?: TownArchContext,
  view?: WorldViewV2, surfaceTextureMode: SurfaceTextureMode = 'blend-2d',
  upperWallFinish?: (edgeIndex: number) => TownPalette['wall'] | undefined,
  registerLight?: RegisterExteriorLight,
  themedRoofChimney = false,
): BuildSteps<THREE.Group> {
  const { plan, outline, polygon, frame, profile, roof } = shape
  const group = new THREE.Group()
  group.name = 'roof'
  group.userData = { roofGroup: true, buildingId: building.id, roomId: plan.room.id, frontage: true,
    exteriorOnly: plan.room.purpose === 'district-exterior' }
  const visible = (x: number, y: number, z: number) => !neighbours.some(neighbour => roofHidesPoint(neighbour, x, y, z))
  const customFacade = (edgeIndex: number) => usesBuildingFacadeStyle(building, plan.room, edgeIndex)
  addTownStoreys(group, plan, palette, adjoiningRoof, style, arch, visible, customFacade, upperWallFinish, registerLight)
  yield* clipRoofParts(group.children.slice(), profile.envelope, neighbours)
  if (roof.style === 'none') return group
  const detailStart = group.children.length
  const collectRoof = function* () {
    yield* clipRoofParts(group.children.slice(detailStart), profile.envelope, neighbours)
    for (const node of group.children.slice(detailStart)) {
      if (node instanceof THREE.Mesh && ['flat-roof-deck', 'pitched-roof-deck', 'town-terrace-cover'].includes(node.name)) {
        registerRoofDeck(decks, node)
      }
    }
  }
  if (isRoofDeckStyle(roof.style)) {
    const top = profile.height(...outline[0])
    const deck = surfaceGeometry(polygon, top, palette.terrace.repeat)
    const material = roof.surfaceAssetRef && arch && view
      ? resolveSurfaceAssetMaterial(materials.tile(roof.material).triple, roof.surfaceAssetRef, view, arch.tracker, surfaceTextureMode)
      : palette.terrace.material
    addMesh(group, 'flat-roof-deck', deck, material)
    addMesh(group, 'roof-underside', surfaceGeometry(polygon, plan.top, palette.terrace.repeat, false), palette.sill)
    addMesh(group, 'roof-terrace-edge', ringStrip(polygon[0], polygon[0], plan.top, top), palette.trim)
    if (roof.style === 'battlement') addBattlementParapet(group, polygon[0], top, palette.terrace.material, palette.trim)
    else addTownTerrace(group, plan, palette, outline, top, style, arch)
    yield* collectRoof()
    return group
  }
  const clipFace = roofFaceClipper(polygon, frame)
  const underside = (x: number, z: number) => profile.height(x, z) - (style?.minRoofPitchDeg ? 0.185 : 0.145)
  const repeat = palette.roof.repeat ?? [1, 1]
  const roofDeckMaterial = roof.surfaceAssetRef && arch && view
    ? resolveSurfaceAssetMaterial(materials.tile(roof.material).triple, roof.surfaceAssetRef, view, arch.tracker, surfaceTextureMode)
    : palette.roof.material
  const spireDecks: THREE.BufferGeometry[] = [], spireLinings: THREE.BufferGeometry[] = []
  for (const [i, face] of profile.faces.entries()) {
    if (i && i % 8 === 0) yield
    const slope = profile.slopes[i]
    const alongU = roof.style !== 'hip' || i < 2
    const change = Math.abs(slope(...profile.fromUV(alongU ? 0 : 1, alongU ? 1 : 0)) - slope(...profile.fromUV(0, 0)))
    const riseDistance = Math.hypot(1, change) / change
    for (const rings of clipFace(face)) {
      const deck = surfaceGeometry(rings, slope, repeat)
      const position = deck.getAttribute('position'), uv = deck.getAttribute('uv')
      for (let vertex = 0; vertex < position.count && Number.isFinite(riseDistance); vertex++) {
        const x = position.getX(vertex), z = position.getZ(vertex), [u, v] = profile.toUV(x, z)
        uv.setXY(vertex, (alongU ? u : v) / repeat[0], slope(x, z) * riseDistance / repeat[1])
      }
      const lining = surfaceGeometry(rings, (x, z) => slope(x, z) - (style?.minRoofPitchDeg ? 0.185 : 0.145), repeat, false)
      if (roof.style === 'spire') {
        spireDecks.push(deck)
        spireLinings.push(lining)
      } else {
        addMesh(group, 'pitched-roof-deck', deck, roofDeckMaterial)
        addMesh(group, 'roof-underside', lining, palette.trim)
      }
    }
  }
  mountRoofSurfaces(group, 'pitched-roof-deck', spireDecks, roofDeckMaterial)
  mountRoofSurfaces(group, 'roof-underside', spireLinings, palette.trim)
  const eave = roofEdges(polygon[0], profile)
  const roofTrim = style?.roofTrimColor ? palette.roofTrim ?? palette.trim : palette.trim
  if (frame && roof.style === 'gable') {
    const fascia = ringStrip(eave, eave, underside, (x, z) => profile.height(x, z) + 0.023)
    const trim = gableEdgeTrim(eave, profile)
    addMesh(group, 'roof-eave-fascia', mergeGeometries([fascia, trim]), roofTrim)
    fascia.dispose()
    trim.dispose()
  } else addMesh(group, 'roof-eave-fascia', ringStrip(eave, eave, underside, profile.height), roofTrim)
  if (style?.roofTrimColor) {
    for (const [i, [ax, az]] of eave.entries()) {
      const [bx, bz] = eave[(i + 1) % eave.length]
      const [[u, v], [s, t]] = [profile.toUV(ax, az), profile.toUV(bx, bz)]
      const du = s - u, dv = t - v, run = Math.hypot(du, dv)
      if (run < 0.001) continue
      // Inset every edge into its own roof, including the shared-wall seam.
      const inward: PlanPoint = [-(bz - az) / run, (bx - ax) / run]
      const inset = 0.043
      const trim = addBeam(group, 'town-roof-edge-trim',
        new THREE.Vector3(ax + inward[0] * inset, profile.height(ax, az) + 0.027, az + inward[1] * inset),
        new THREE.Vector3(bx + inward[0] * inset, profile.height(bx, bz) + 0.027, bz + inward[1] * inset),
        0.055, 0.065, roofTrim)
      trim.userData.ignorePlacement = true
    }
  }
  const jetty = plan.frontage.storeys > 1 && style?.upperJettyMm ? style.upperJettyMm / 1000 : 0
  const support = townOutline(plan, jetty)
  const body = roofEdges(ringArea(support) > 0 ? support : support.toReversed(), profile)
  const gableWall = palette.upperWall ?? palette.wall
  addMesh(group, 'town-roof-wall-cap', ringStrip(body, body, plan.top, underside, gableWall.repeat), gableWall.material)
  if (roof.style === 'hip') {
    if (style?.roofTrimColor) addRidge(group, polygon, profile, roofTrim)
    const [x, z] = profile.fromUV(profile.start, profile.ridge)
    if (inPolygon(x, z, polygon)) {
      const finial = new THREE.ConeGeometry(0.083, 0.44, 6).translate(x, profile.peak + 0.19, z)
      addMesh(group, 'roof-tower-finial', finial, palette.iron)
    }
  } else if (roof.style !== 'spire') {
    addRidge(group, polygon, profile, roofTrim)
    addTownGables(group, plan, palette, underside, adjoiningRoof, style, arch, visible, customFacade, registerLight)
  }
  yield* collectRoof()
  const sampleRoof = roofSampler([{ polygon, profile }], neighbours)
  const resolved = resolveBuildingProfile(building, plan.room)
  const roofSeed = (plan.frontage.facadeSeed ?? 0) * 17 + plan.room.id.charCodeAt(plan.room.id.length - 1)
  const useArchRoof = Boolean(arch && style?.windowStyle === 'medieval-mullion' && isPackAssetInstalled(arch.packId))
  const wantChimney = !themedRoofChimney && !usesBuildingRoofChimney(building, plan.room)
    && (roof.hasChimney ?? (useArchRoof && Math.abs(roofSeed) % 10 < 6))
  if (wantChimney && useArchRoof && arch) {
    const spanU = profile.end - profile.start
    const u = spanU > 0.8 ? THREE.MathUtils.lerp(profile.start, profile.end, Math.abs(roofSeed) % 2 ? 0.28 : 0.72) : (profile.start + profile.end) / 2
    const vSide = Math.abs(roofSeed) % 3 === 0 ? -1 : 1
    const [cx, cz] = profile.fromUV(u, profile.ridge + vSide * 0.65)
    const [px, pz] = inPolygon(cx, cz, polygon) ? [cx, cz] : profile.fromUV(u, profile.ridge)
    const sample = sampleRoof(px, pz)
    if (sample) {
      const cy = sample.y
      mountArchAsset(group, arch.packId, 'chimney', roofSeed, arch.tracker, (chimneyInst, bounds) => {
        const scale = 0.72 + (Math.abs(roofSeed) % 3) * 0.06
        chimneyInst.scale.setScalar(scale)
        chimneyInst.position.set(px, cy - 1.25 * scale, pz)
        addChimneyVent(chimneyInst, bounds.center.x, bounds.max.y + .015, bounds.center.z, building.id, plan.room.id)
      })
    }
  } else if (wantChimney) {
    addChimney(group, [[plan.ring]], { ...building, roof }, (x, z) => sampleRoof(x, z)?.y ?? NaN, materials, [plan.room])
  }
  if (useArchRoof && arch && roof.style === 'gable' && profile.end - profile.start >= 3.8 && Math.abs(roofSeed + 11) % 10 < 5
    && resolved.attachments?.dormers === undefined && !resolved.attachmentOverrides?.some(attachment => attachment.kind === 'dormer')) {
    const ent = plan.edges[plan.entranceEdge]
    const midX = (ent.start[0] + ent.end[0]) / 2, midZ = (ent.start[1] + ent.end[1]) / 2
    const [, entV] = profile.toUV(midX, midZ)
    const slopeSign = entV >= profile.ridge ? 1 : -1
    const u = (profile.start + profile.end) / 2
    const v = profile.ridge + slopeSign * 0.95
    const [dx, dz] = profile.fromUV(u, v)
    const sample = sampleRoof(dx, dz)
    if (sample) {
      const [rx, rz] = profile.fromUV(u, profile.ridge)
      const dy = sample.y
      const angle = -Math.atan2(dz - rz, dx - rx)
      mountArchAsset(group, arch.packId, 'dormer', roofSeed + 5, arch.tracker, (dormerInst) => {
        const scale = 0.62
        dormerInst.scale.setScalar(scale)
        dormerInst.rotation.y = angle
        dormerInst.position.set(dx, dy - 0.58 * scale, dz)
      })
    }
  }
  return group
}

export function addPrivacyMasks(group: THREE.Group, view: WorldViewV2, tracker: ResourceTracker): void {
  if (!view.privacyMasks.length && !view.privacyVolumes?.length) return
  const player = view.audience === 'player'
  const surface = tracker.trackMaterial(new THREE.MeshBasicMaterial({
    color: player ? '#15181c' : '#a47cd9',
    transparent: !player,
    opacity: player ? 1 : 0.22,
    depthWrite: player,
    side: THREE.DoubleSide,
  }))
  const outline = player ? tracker.trackMaterial(new THREE.MeshBasicMaterial({ color: '#242830', side: THREE.DoubleSide }))
    : tracker.trackMaterial(new THREE.LineDashedMaterial({ color: '#ca985f', transparent: true, opacity: 0.54, depthWrite: false, dashSize: 0.15, gapSize: 0.1 }))
  const volumes = view.privacyVolumes ?? view.privacyMasks.map(mask => ({
    ...mask, bottomElevationMm: view.floor.elevationMm, topElevationMm: view.floor.elevationMm + 2650,
  }))
  for (const mask of volumes) {
    const base = mask.bottomElevationMm / 1000
    const rings = [planRing(mask.outerMm), ...mask.holesMm.map(planRing).filter(ring => ring.length >= 3)]
    if (rings[0].length < 3) continue
    const volume = new THREE.Group()
    volume.name = player ? 'player-privacy-mask' : 'gm-privacy-overlay'
    volume.userData.privacyMask = true
    if (!tracker.staticScene) volume.userData.planFloorId = mask.floorId
    group.add(volume)
    const explicit = mask.topElevationMm !== mask.bottomElevationMm + 2650 || mask.bottomElevationMm !== view.floor.elevationMm
    const top = player || explicit ? mask.topElevationMm / 1000 : base + 0.023
    addMesh(volume, 'privacy-mask-top', surfaceGeometry(rings, top), surface)
    if (player) {
      addMesh(volume, 'privacy-mask-bottom', surfaceGeometry(rings, base, [1, 1], false), surface)
      for (const [i, ring] of rings.entries()) {
        addMesh(volume, 'privacy-mask-side', ringStrip(ring, ring, base, top), surface)
        if (top - base < 0.07) continue
        const lip = offsetRing(ring, i === 0 ? 0.027 : -0.027)
        addMesh(volume, 'privacy-mask-bevel', ringStrip(lip, ring, top - 0.042, top), outline as THREE.MeshBasicMaterial)
        addMesh(volume, 'privacy-mask-bevel', ringStrip(ring, lip, top - 0.069, top - 0.042), outline as THREE.MeshBasicMaterial)
      }
    } else {
      for (const ring of rings) {
        if (explicit) addMesh(volume, 'privacy-mask-side', ringStrip(ring, ring, base, top), surface)
        const points = [...ring, ring[0]].map(([x, z]) => new THREE.Vector3(x, top + 0.003, z))
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), outline as THREE.LineDashedMaterial)
        line.computeLineDistances()
        volume.add(line)
      }
    }
    volume.traverse(node => {
      // In a composed world this mask is attached after the architecture
      // traversal and follows the active storey. The shared owner releases it.
      if (node instanceof THREE.Mesh || node instanceof THREE.Line) tracker.trackGeometry(node.geometry)
      node.castShadow = false
      node.receiveShadow = false
    })
  }
}

function addFloor(
  group: THREE.Group, room: RoomV2, view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, surfaceTextureMode: SurfaceTextureMode,
): void {
  const polygon = footprintRing(room.polygonMm)
  if (polygon.length < 3) return
  const outerSign = Math.sign(ringArea(polygon))
  const holes = (room.holesMm ?? []).map(footprintRing).filter(ring => ring.length >= 3)
    .map(ring => outerSign !== 0 && Math.sign(ringArea(ring)) === outerSign ? ring.toReversed() : ring)
  const triple = pack.getSurfaceMaterial(THREE, room.floorMaterial)
  const material = resolveSurfaceAssetMaterial(triple, room.surfaceAssetRef, view, tracker, surfaceTextureMode,
    room.floorTextureAssetId, triple.repeatMeters ?? [2.4, 2.4], 0.55)
  // A floor also closes the storey below when the camera can look up.
  material.side = THREE.DoubleSide
  const floor = addMesh(group, 'room-floor', surfaceGeometry([polygon, ...holes], room.elevationMm / 1000 + 0.008, triple.repeatMeters), material)
  floor.userData.roomId = room.id
  floor.userData.pickTarget = { kind: 'room' as const, id: room.id }
  floor.castShadow = false
}

export function buildArchitecture(...args: Parameters<typeof buildArchitectureSteps>): ArchitectureScene {
  return finishBuild(buildArchitectureSteps(...args))
}

function roofNeighbourhood(envelopes: RoofEnvelope3D[]): Map<RoofEnvelope3D, RoofEnvelope3D[]> {
  const bounds = envelopes.map(envelope => {
    const ring = envelope.footprint
    const xs = ring.map(([x]) => x), zs = ring.map(([, z]) => z)
    return { envelope, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) }
  }).sort((a, b) => a.minX - b.minX)
  const result = new Map(envelopes.map(envelope => [envelope, [] as RoofEnvelope3D[]]))
  let active: typeof bounds = []
  for (const current of bounds) {
    active = active.filter(item => item.maxX >= current.minX - 0.001)
    for (const item of active) {
      if (item.minZ > current.maxZ + 0.001 || item.maxZ < current.minZ - 0.001) continue
      result.get(current.envelope)!.push(item.envelope)
      result.get(item.envelope)!.push(current.envelope)
    }
    active.push(current)
  }
  return result
}

export function* buildArchitectureSteps(
  view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, surfaceTextureMode: SurfaceTextureMode = 'blend-2d',
  terrainProvider = hasNonZeroHeightfield(view.floor.heightfield) ? createTerrainProvider(view) : undefined,
  resolvePack?: PackResolver,
): BuildSteps<ArchitectureScene> {
  const pickPack = resolvePack ?? (() => pack)
  const group = new THREE.Group()
  group.name = 'architecture'
  const tileLod = new RoofTileLod(group, tracker)
  const visualDetail = new BuildingPartLod()
  const exteriorDetails = new THREE.Group()
  exteriorDetails.name = 'building-facades'
  const exteriorLights: ArchitectureExteriorLight[] = []
  const registerLights = (ownerId: string, exteriorOnly: boolean, effectivePack: ThreeThemePack): RegisterExteriorLight | undefined => {
    if (!effectivePack.renderRecipe?.light) return undefined
    return (id, position, type, width = .4, color) => {
      const { x, y, z } = position
      if (view.audience === 'player' && view.privacyMasks.length) {
        const at = { x: Math.round(x * 1000), y: Math.round(z * 1000) }
        if (view.privacyMasks.some(mask => pointInResolvedMask(mask, at))) return
      }
      if (terrainProvider && y <= terrainProvider.getGroundHeightAt(x, z)) return
      exteriorLights.push({ id: `${ownerId}:${id}`, position, type,
        radius: type === 'lantern' ? 3.2 : THREE.MathUtils.clamp(width * 2.3, 1.6, 3.3),
        exteriorOnly, ...(color && { color }) })
    }
  }
  const registerLightsFor = (room: RoomV2, effectivePack: ThreeThemePack) =>
    registerLights(room.id, room.purpose === 'district-exterior', effectivePack)
  const wallPalettes = new WeakMap<ThreeThemePack, Map<WallV2['style'], WallPalette>>()
  const roofPalettes = new WeakMap<ThreeThemePack, RoofPalette>()
  const frontageStyles = new WeakMap<ThreeThemePack, TownFrontageStyle3D | undefined>()
  const separatePanels = Object.keys(view.extensions ?? {}).length > 0
  const paletteFor = (effectivePack: ThreeThemePack, style: WallV2['style']) => {
    let palettes = wallPalettes.get(effectivePack)
    if (!palettes) wallPalettes.set(effectivePack, palettes = new Map())
    const existing = palettes.get(style)
    if (existing) return existing
    const created = buildWallPalette(effectivePack, style, tracker, separatePanels)
    palettes.set(style, created)
    return created
  }
  const roofPaletteFor = (effectivePack: ThreeThemePack) => {
    let palette = roofPalettes.get(effectivePack)
    if (!palette) roofPalettes.set(effectivePack, palette = buildRoofPalette(effectivePack, tracker))
    return palette
  }
  const faceTints = new WeakMap<THREE.MeshStandardMaterial, Map<string, THREE.MeshStandardMaterial>>()
  const faceTint = (material: THREE.MeshStandardMaterial, tint?: string) => {
    if (!tint) return material
    let palette = faceTints.get(material)
    if (!palette) faceTints.set(material, palette = new Map())
    const existing = palette.get(tint)
    if (existing) return existing
    const color = tracker.trackMaterial(material.clone())
    color.color.set(tint)
    palette.set(tint, color)
    return color
  }
  const frontageStyleFor = (effectivePack: ThreeThemePack) => {
    if (!frontageStyles.has(effectivePack)) frontageStyles.set(effectivePack, effectivePack.getTownFrontageStyle?.())
    return frontageStyles.get(effectivePack)
  }
  const { lighting } = pack.getAtmosphere(view.environment.timeOfDay, view.environment.weather)
  const glass = tracker.trackMaterial(new THREE.MeshStandardMaterial({
    color: '#b7a382', roughness: 0.22, metalness: 0.1,
    emissive: lighting.windowEmissiveColor, emissiveIntensity: lighting.windowEmissiveIntensity,
    transparent: true, opacity: 0.79, depthWrite: false,
  }))
  const marker = view.audience === 'gm' && view.walls.some(wall => wall.openings.some(opening => opening.kind === 'door' && opening.secret))
    ? tracker.trackMaterial(new THREE.MeshBasicMaterial({ color: '#ecb655', transparent: true, opacity: 0.88 })) : undefined
  for (const room of view.rooms) {
    addFloor(group, room, view, pickPack(room.packId), tracker, surfaceTextureMode)
    yield
  }
  const foundations = new WeakMap<ThreeThemePack, { material: THREE.MeshStandardMaterial; repeat?: Tiling }>()
  const foundationFor = (effectivePack: ThreeThemePack) => {
    let foundation = foundations.get(effectivePack)
    if (!foundation) {
      const masonry = effectivePack.getSurfaceMaterial(THREE, 'stone-floor')
      foundation = { material: surfaceMaterial(masonry, tracker), repeat: masonry.repeatMeters }
      foundations.set(effectivePack, foundation)
    }
    return foundation
  }
  const sampleStep = Math.min(0.25, (view.floor.heightfield?.cellSizeMm ?? 1000) / 2000)
  const exteriorIds = new Set(view.rooms.filter(r => r.purpose === 'district-exterior').map(r => r.id))
  const roomsByBuilding = new Map<string, RoomV2[]>()
  const ownerByRoom = new Map(view.buildings.flatMap(building => building.roomIds.map(id => [id, building] as const)))
  const buildingsById = new Map(view.buildings.map(building => [building.id, building]))
  const roomsById = new Map(view.rooms.map(room => [room.id, room]))
  for (const room of view.rooms) {
    const building = room.buildingId ? buildingsById.get(room.buildingId) ?? ownerByRoom.get(room.id) : ownerByRoom.get(room.id)
    if (!building) continue
    ownerByRoom.set(room.id, building)
    const rooms = roomsByBuilding.get(building.id)
    if (rooms) rooms.push(room)
    else roomsByBuilding.set(building.id, [room])
  }
  const town = planTownRooms(view)
  const weatheringLevel = resolveWeathering(view.environment, view.packId)
  const townPlans = [...town.values()]
  const firstFrontage = new Map<string, number>(), frontageByRoom = new Map<string, number>()
  for (const [index, plan] of townPlans.entries()) {
    const id = plan.room.buildingId
    if (id && !firstFrontage.has(id)) firstFrontage.set(id, index)
    frontageByRoom.set(plan.room.id, index)
  }
  const facadeBuildings = view.buildings.map(building => {
    if (building.facade) return building
    // Either side may name the association. Keep the first in town order.
    let first = firstFrontage.get(building.id) ?? townPlans.length
    for (const id of building.roomIds) first = Math.min(first, frontageByRoom.get(id) ?? townPlans.length)
    const plan = townPlans[first]
    return plan ? { ...building, facade: { seed: plan.frontage.facadeSeed ?? 0, weathering: 0.55 } } : building
  })
  const facadePacks = new Map<ThreeThemePack, { buildings: BuildingV2[]; walls: WallV2[] }>()
  const facadeGroupFor = (effectivePack: ThreeThemePack) => {
    let entries = facadePacks.get(effectivePack)
    if (!entries) facadePacks.set(effectivePack, entries = { buildings: [], walls: [] })
    return entries
  }
  for (const building of facadeBuildings) facadeGroupFor(pickPack(building.packId)).buildings.push(building)
  // An omitted wall pack follows the document, including shared walls between different room packs.
  for (const wall of view.walls) facadeGroupFor(pickPack(wall.packId)).walls.push(wall)
  const facades = new Map<string, WallFacade>()
  for (const [effectivePack, entries] of facadePacks) {
    yield
    const buildingIds = new Set(entries.buildings.map(building => building.id))
    const ownerIds = new Set(entries.walls.map(wall => wall.buildingId))
    const wallIds = new Set(entries.walls.map(wall => wall.id))
    const owners = facadeBuildings.filter(building => buildingIds.has(building.id) || ownerIds.has(building.id))
    for (const [id, facade] of prepareWallFacades(owners, effectivePack, tracker, entries.walls)) {
      if (buildingIds.has(id) || wallIds.has(id)) facades.set(id, facade)
    }
  }
  const townRoofs = new Map([...town].flatMap(([id, plan]) => {
    const owner = ownerByRoom.get(id)
    return owner ? [[id, townRoofShape(plan, owner, frontageStyleFor(pickPack(plan.room.packId ?? owner.packId)))] as const] : []
  }))
  const adjoiningRoof: NeighbourRoofHeight = (id, a, b, normal) => townAdjoiningRoofHeight(townRoofs.get(id), a, b, normal)
  const townPaletteSets = new WeakMap<ThreeThemePack, ReturnType<typeof townPalettes>>()
  const paletteForTown = (effectivePack: ThreeThemePack) => {
    let palettes = townPaletteSets.get(effectivePack)
    if (!palettes) {
      palettes = townPalettes(effectivePack, tracker, weatheringLevel, frontageStyleFor(effectivePack))
      townPaletteSets.set(effectivePack, palettes)
    }
    return palettes
  }
  const frontageVariant = ({ facadeSeed = 0 }: TownRoomPlan['frontage']) => ((facadeSeed % 4) + 4) % 4
  const townPalette = ({ room, frontage }: TownRoomPlan) => paletteForTown(pickPack(room.packId ?? ownerByRoom.get(room.id)?.packId))(
    frontage.wallStyle, frontage.roofTone, frontage.roof.material, frontageVariant(frontage))
  const detailsMaterials = (room: RoomV2, building: BuildingV2, wallStyle = room.frontage?.wallStyle ?? building.wallStyle): BuildingDetailMaterials => {
    const effectivePack = pickPack(room.packId ?? building.packId)
    const wall = paletteFor(effectivePack, wallStyle)
    const frontage = town.get(room.id)
    const townFinish = frontage ? townPalette(frontage) : undefined
    return { wall: wall.exterior, trim: townFinish?.trim ?? wall.trim, timber: townFinish?.beam ?? wall.trim,
      stone: townFinish?.terrace.material ?? wall.cap, iron: townFinish?.iron ?? wall.iron, glass,
      roof: townFinish?.roof.material ?? roofPaletteFor(effectivePack).tile((room.frontage?.roof ?? building.roof).material).material,
      foliage: townFinish?.foliage }
  }
  const joints = wallJointCuts(view.walls, view.audience, facades)
  const fenceWallIds = view.derivedRelations?.fenceWallIds?.length ? new Set(view.derivedRelations.fenceWallIds) : undefined
  const walls: NonNullable<ReturnType<typeof buildWall>>[] = []
  for (const wall of view.walls) {
    yield
    const effectivePack = pickPack(wall.packId)
    if (fenceWallIds?.has(wall.id) && wall.openings.length === 0) {
      const fence = buildLowFence(wall, paletteFor(effectivePack, wall.style), terrainProvider, tracker)
      if (!fence) continue
      fence.group.userData.exteriorOnly = wall.roomIds.some(id => exteriorIds.has(id))
      group.add(fence.group)
      walls.push(fence)
      continue
    }
    const cuts = joints.get(wall) ?? squareCuts
    const facade = facades.get(wall.id)
    const plan = wall.roomIds.map(id => town.get(id)).find(candidate => candidate?.room.frontage !== undefined)
    const room = wall.roomIds.length === 1 ? roomsById.get(wall.roomIds[0]) : undefined
    const owner = room ? ownerByRoom.get(room.id) : undefined
    const finish = owner && room ? facadeFaceFinish(view, wall, owner, room) : undefined
    const profile = owner && room ? resolveBuildingProfile(owner, room) : undefined
    const customFacade = Boolean(owner && room && finish && usesBuildingFacadeStyle(owner, room, finish.edgeIndex))
    const customIvy = profile?.attachments?.ivy !== undefined
      || (finish && profile?.faceOverrides?.[finish.edgeIndex]?.ivy !== undefined)
      || profile?.attachmentOverrides?.some(item => item.kind === 'ivy')
    const wallStyle = finish?.wallStyle ?? wall.style
    const wallPalette = paletteFor(effectivePack, wallStyle)
    const townFinish = plan && paletteForTown(effectivePack)(wallStyle, plan.frontage.roofTone, plan.frontage.roof.material, frontageVariant(plan.frontage))
    const surface = townFinish && finish?.tint ? { ...townFinish,
      wall: { ...townFinish.wall, material: faceTint(townFinish.wall.material, finish.tint) } } : townFinish
    const wallSurface = finish?.tint ? { ...wallPalette, exterior: faceTint(wallPalette.exterior, finish.tint) } : wallPalette
    const relationStyle = view.relations?.enabled && view.relations.autoArchway !== false ? effectivePack.getRelationStyle?.() : undefined
    const exteriorOnly = wall.roomIds.some(id => exteriorIds.has(id))
    const built = buildWall(wall, view, cuts, wallSurface, glass, marker, facade, surface,
      frontageStyleFor(effectivePack), plan?.frontage.facadeSeed, weatheringStrength(weatheringLevel),
      { packId: effectivePack.id, tracker }, surfaceTextureMode, customFacade, customIvy,
      relationStyle, relationStyle ? registerLights(wall.id, exteriorOnly, effectivePack) : undefined)
    if (!built) continue
    if (finish) built.group.traverse(node => {
      if (node.userData.wallPart && node.userData.pickTarget?.kind === 'wall') node.userData.pickTarget = finish.pickTarget
    })
    built.group.userData.exteriorOnly = exteriorOnly
    group.add(built.group)
    if (terrainProvider && built.normal) {
      const foundation = foundationFor(effectivePack)
      yield* addWallFoundation(group, wall, cuts, built.normal, terrainProvider, sampleStep, foundation.material, foundation.repeat, tracker)
    }
    walls.push(built)
  }
  if (view.derivedRelations?.foundations?.length) {
    for (const foundation of view.derivedRelations.foundations) {
      yield
      const effectivePack = pickPack(foundation.packId)
      const wallPalette = paletteFor(effectivePack, foundation.style)
      const builtFoundation = buildDerivedFoundation(foundation, roomsById.get(foundation.roomId), wallPalette.exterior)
      if (builtFoundation) group.add(builtFoundation)
    }
  }
  yield
  const decks: RoofDeck[] = []
  const roofs: THREE.Group[] = []
  const updateTowerWind: ArchitectureScene['updateWind'][] = []
  const roofOwners = new Map<RoofEnvelope3D, { room: RoomV2; building: BuildingV2 }>()
  const detached = new Map<string, ReturnType<typeof planDetachedRoofs>[]>()
  const towers = new Map<string, RoundTowerSpec>()
  for (const building of view.buildings) {
    yield
    const effectivePack = pickPack(building.packId)
    const rooms = roomsByBuilding.get(building.id) ?? []
    const frontages = rooms.flatMap(room => { const plan = town.get(room.id); return plan ? [plan] : [] })
    for (const plan of frontages) {
      const shape = townRoofs.get(plan.room.id)
      if (shape) roofOwners.set(shape.profile.envelope, { room: plan.room, building })
    }
    const towerRooms = rooms.filter(room => room.footprintKind === 'circle' && room.tower)
    for (const room of towerRooms) {
      const profile = resolveBuildingProfile(building, room)
      const { roof, shape } = towerShape(view, room, building, profile)
      const pack = pickPack(room.packId ?? building.packId)
      const tiles = roofPaletteFor(pack)
      const wall = paletteFor(pack, room.frontage?.wallStyle ?? building.wallStyle)
      const tile = roof.style === 'none' ? undefined : tiles.tile(roof.material)
      const spec: RoundTowerSpec = {
        ...shape, buildingId: building.id,
        pennants: profile.attachments?.towerPennant || profile.attachmentOverrides?.some(item => item.kind === 'pennant')
          ? layoutBuildingDetails(view, room, building).attachments.filter(item => item.kind === 'pennant')
          : [],
        seed: room.frontage?.facadeSeed ?? building.facade?.seed ?? 0, tracker,
        windField: Boolean(pack.renderRecipe?.canopy || pack.renderRecipe?.air),
        materials: { wall: wall.exterior, trim: wall.trim, iron: wall.iron, glass, stone: wall.cap,
          roof: roof.surfaceAssetRef && tile
            ? resolveSurfaceAssetMaterial(tile.triple, roof.surfaceAssetRef, view, tracker, surfaceTextureMode)
            : tile?.material ?? wall.cap },
      }
      const envelope = prepareRoundTowerEnvelope(spec)
      spec.preparedEnvelope = envelope
      towers.set(room.id, spec)
      roofOwners.set(envelope, { room, building })
    }
    const traditional = rooms.filter(room => !town.has(room.id) && !towers.has(room.id))
    if (!traditional.length) continue
    const excluded = frontages.map(plan => [townOutline(plan, plan.frontage.roof.overhangMm / 1000)])
    const split = traditional.some(room => room.storeySection)
      || (traditional.length > 1 && traditional.some(room => usesBuildingRoofProfile(building, room)))
    const shapes = (split ? traditional.map(room => [room]) : [traditional]).map(rooms =>
      planDetachedRoofs(building, view, rooms, excluded))
    detached.set(building.id, shapes)
    for (const shape of shapes) for (const { profile } of shape.patches) roofOwners.set(profile.envelope, { room: shape.rooms[0], building })
  }
  const neighbourhood = roofNeighbourhood([...roofOwners.keys()])
  const neighboursFor = (...envelopes: RoofEnvelope3D[]) =>
    [...new Set(envelopes.flatMap(envelope => neighbourhood.get(envelope) ?? []))].filter(envelope => !envelopes.includes(envelope))
  for (const building of view.buildings) {
    yield
    const rooms = roomsByBuilding.get(building.id) ?? []
    const frontages = rooms.flatMap(room => { const plan = town.get(room.id); return plan ? [plan] : [] })
    for (const plan of frontages) {
      const roomPack = pickPack(plan.room.packId ?? building.packId)
      const shape = townRoofs.get(plan.room.id)!
      const neighbours = neighboursFor(shape.profile.envelope)
      const resolved = resolveBuildingProfile(building, plan.room)
      const finish = (index: number) => {
        const override = resolved.faceOverrides?.[index]
        if (!override?.wallStyle && !override?.tint) return
        const palette = paletteForTown(roomPack)(override.wallStyle ?? plan.frontage.wallStyle,
          plan.frontage.roofTone, plan.frontage.roof.material, frontageVariant(plan.frontage))
        const surface = palette.upperWall ?? palette.wall
        return { ...surface, material: faceTint(surface.material, override.tint) }
      }
      const registerLight = registerLightsFor(plan.room, roomPack)
      const relationStyle = roomPack.getRelationStyle?.()
      const themedRoofChimney = shape.roof.hasChimney === true && Boolean(relationBuildingStyle(relationStyle))
      const roof = yield* buildTownRoof(building, shape, townPalette(plan), roofPaletteFor(roomPack), decks, neighbours, adjoiningRoof,
        frontageStyleFor(roomPack), { packId: roomPack.id, tracker }, view, surfaceTextureMode, finish, registerLight, themedRoofChimney)
      const recipe = roomPack.renderRecipe?.roof
      const deck = roof.getObjectByName('pitched-roof-deck')
      if (recipe && deck instanceof THREE.Mesh && deck.material instanceof THREE.MeshStandardMaterial) {
        tileLod.add({ root: roof, envelope: shape.profile.envelope, neighbours, recipe: roofTileRecipe(recipe, shape.roof.material),
          packId: roomPack.id, preserveMaps: Boolean(shape.roof.surfaceAssetRef), material: deck.material, trim: townPalette(plan).trim })
      }
      const style = frontageStyleFor(roomPack)
      yield
      yield* addBuildingDetails({ group: roof, facadeGroup: exteriorDetails, view, room: plan.room, building,
        baseY: plan.room.elevationMm / 1000, groundTopY: plan.base, eaveY: plan.top, sampleRoof: roofSampler([shape], neighbours), tracker,
        registerDetail: roomPack.renderRecipe ? visualDetail.add : undefined, registerLight, relationStyle, themedRoofChimney,
        facadeDepth: (face, _alongMm, y) => {
          const edge = plan.edges[face.edgeIndex]
          if (!edge || y <= plan.base) return
          return edge.partyWalls.length ? 0 : edge.halfWall + (style?.upperJettyMm ?? 0) / 1000
        },
        materials: face => detailsMaterials(plan.room, building, face?.override?.wallStyle),
      })
      roofs.push(tracker.trackObject(roof))
      yield
    }
    for (const room of rooms) {
      const tower = towers.get(room.id)
      if (!tower) continue
      const envelope = tower.preparedEnvelope!
      const neighbours = neighboursFor(envelope)
      const pennants = tower.pennants?.filter(item => sampleRoofSurface(envelope, neighbours, ...planPoint(item.positionMm)))
      const roomPack = pickPack(room.packId ?? building.packId)
      const registerLight = registerLightsFor(room, roomPack)
      const result = buildRoundTowerRoofAndDetails({ ...tower, pennants, neighbourEnvelopes: neighbours }, registerLight)
      if (tower.pennants?.length) updateTowerWind.push(result.updateWind)
      const roof = result.group
      roof.userData.roofGroup = true
      roof.userData.exteriorOnly = exteriorIds.has(room.id)
      const collar = roof.getObjectByName('tower-roof-collar')
      if (collar) collar.userData.ignoreRoofClip = true
      yield* clipRoofParts(roof.children.slice(), envelope, neighbours, tracker)
      for (const mesh of roof.children) {
        if (mesh instanceof THREE.Mesh && mesh.userData.roofPart) registerRoofDeck(decks, mesh)
      }
      const recipe = roomPack.renderRecipe?.roof
      if (recipe && tower.materials.roof instanceof THREE.MeshStandardMaterial) {
        const finish = room.frontage?.roof ?? building.roof
        tileLod.add({ root: roof, envelope, neighbours, recipe: roofTileRecipe(recipe, finish.material), packId: roomPack.id,
          preserveMaps: Boolean(finish.surfaceAssetRef), material: tower.materials.roof, trim: tower.materials.trim })
      }
      yield
      yield* addBuildingDetails({ group: roof, facadeGroup: exteriorDetails, view, room, building, baseY: tower.baseY,
        groundTopY: tower.wallTopY, eaveY: envelope.baseY, sampleRoof: (x, z) => sampleRoofSurface(envelope, neighbours, x, z),
        registerDetail: roomPack.renderRecipe ? visualDetail.add : undefined, registerLight, relationStyle: roomPack.getRelationStyle?.(),
        materials: face => detailsMaterials(room, building, face?.override?.wallStyle), tracker })
      roofs.push(tracker.trackObject(roof))
      yield
    }
    for (const shape of detached.get(building.id) ?? []) {
      const firstRoom = shape.rooms[0]
      const effectivePack = pickPack(firstRoom.packId ?? building.packId)
      const neighbours = neighboursFor(...shape.patches.map(patch => patch.profile.envelope))
      const themedRoofChimney = shape.roof.hasChimney === true && Boolean(relationBuildingStyle(effectivePack.getRelationStyle?.()))
      const roof = yield* buildRoof(shape, view, roofPaletteFor(effectivePack), paletteFor(effectivePack, building.wallStyle),
        decks, neighbours, tracker, surfaceTextureMode, themedRoofChimney)
      const recipe = effectivePack.renderRecipe?.roof
      const deck = roof.getObjectByName('pitched-roof-deck')
      if (recipe && deck instanceof THREE.Mesh && deck.material instanceof THREE.MeshStandardMaterial) {
        for (const patch of shape.patches) tileLod.add({ root: roof, envelope: patch.profile.envelope,
          neighbours, recipe: roofTileRecipe(recipe, shape.roof.material), packId: effectivePack.id,
          preserveMaps: Boolean(shape.roof.surfaceAssetRef), material: deck.material, trim: paletteFor(effectivePack, building.wallStyle).trim })
      }
      for (const room of shape.rooms) {
        yield
        const roomPack = pickPack(room.packId ?? building.packId)
        yield* addBuildingDetails({ group: roof, facadeGroup: exteriorDetails, view, room, building,
          baseY: room.elevationMm / 1000, groundTopY: shape.base, eaveY: shape.base, sampleRoof: roofSampler(shape.patches, neighbours),
          registerDetail: roomPack.renderRecipe ? visualDetail.add : undefined, registerLight: registerLightsFor(room, roomPack),
          relationStyle: roomPack.getRelationStyle?.(), themedRoofChimney: room === firstRoom && themedRoofChimney,
          materials: face => detailsMaterials(room, building, face?.override?.wallStyle), tracker })
      }
      roofs.push(tracker.trackObject(roof))
    }
  }
  for (const [left, neighbours] of neighbourhood) {
    yield
    const owner = roofOwners.get(left)!
    for (const right of neighbours) {
      if (left.id >= right.id) continue
      const neighbourOwner = roofOwners.get(right)!
      const flashing = buildValleyFlashingMesh(left, right, paletteFor(pickPack(owner.building.packId), owner.building.wallStyle).iron)
      if (!flashing) continue
      const trim = new THREE.Group()
      trim.name = 'roof-junction'
      trim.userData.roofGroup = true
      trim.userData.exteriorOnly = exteriorIds.has(owner.room.id) && exteriorIds.has(neighbourOwner.room.id)
      // A third roof can cover a portion of this junction in a clustered building.
      trim.add(flashing)
      yield* clipRoofParts(trim.children.slice(), { ...left, id: `flashing:${left.id}/${right.id}` },
        neighboursFor(left, right))
      if (trim.children.length) roofs.push(tracker.trackObject(trim))
    }
  }
  yield
  for (const roof of roofs) group.add(roof)
  if (exteriorDetails.children.length) group.add(exteriorDetails)
  addPrivacyMasks(group, view, tracker)
  tracker.trackObject(group)

  return {
    group,
    ...(exteriorLights.length && { exteriorLights }),
    ...((tileLod.active || visualDetail.active) && { updateDetails: (camera: RenderCamera, frame: EffectFrame) => {
      visualDetail.update(camera, frame)
      const metrics = tileLod.update(camera, frame)
      return { ...metrics, revision: metrics.revision + visualDetail.revision }
    } }),
    roofShelter: createRoofShelter(decks),
    applyRoofMode(mode, cameraPosition, blend = 1) {
      for (const roof of roofs) roof.visible = mode === 'exterior' || roof.userData.exteriorOnly === true
      for (const face of exteriorDetails.children) face.visible = mode === 'exterior' || face.userData.exteriorOnly === true
      for (const wall of walls) {
        if (wall.group.userData.exteriorOnly || wall.group.userData.isLowFence) continue
        let scale = mode === 'floor' ? 0.65 : 1
        if (mode === 'cutaway' && wall.normal) {
          const dx = cameraPosition.x - wall.center.x
          const dz = cameraPosition.z - wall.center.y
          const distance = Math.hypot(dx, dz)
          if (distance > 0 && (wall.normal.x * dx + wall.normal.y * dz) / distance > 0.22) scale = Math.min(1, 0.38 / wall.height)
        }
        wall.group.scale.y = THREE.MathUtils.lerp(wall.group.scale.y, scale, blend)
      }
    },
    setWindowLighting(color, intensity) {
      glass.emissive.set(color)
      glass.emissiveIntensity = intensity
    },
    updateWind(seconds, direction, sway, spatial) {
      for (const update of updateTowerWind) update(seconds, direction, sway, spatial)
    },
  }
}
