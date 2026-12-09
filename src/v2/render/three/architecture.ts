import earcut from 'earcut'
import clipping from 'polygon-clipping'
import * as THREE from 'three'
import type {
  BuildingV2, EmbeddedAssetV2, MaterialTriple, OpeningV2, PointMm, RoofMode, RoomV2, ThemePack3D, WallV2, WorldViewV2,
} from '@sceneweave/core'
import { createTerrainProvider, hasNonZeroHeightfield, type TerrainProviderV2 } from '@sceneweave/terrain'
import type { SurfaceTextureMode } from './engine.js'
import type { ResourceTracker } from './resource-tracker.js'

export type ThreeThemePack = ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture>
export type PlanPoint = [x: number, z: number]
export type PlanRing = PlanPoint[]
type PlanPolygon = PlanRing[]
type Height = number | ((x: number, z: number) => number)
type Tiling = [number, number]

export interface ArchitectureScene {
  group: THREE.Group
  applyRoofMode(mode: RoofMode, cameraPosition: THREE.Vector3, blend?: number): void
  setWindowLighting(color: THREE.ColorRepresentation, intensity: number): void
}

export function planRing(points: PointMm[]): PlanRing {
  return openRing(points.map(({ x, y }) => [x / 1000, y / 1000]))
}

export function openRing(ring: PlanRing): PlanRing {
  const unique = ring.filter(([x, z], index) => index === 0 || x !== ring[index - 1][0] || z !== ring[index - 1][1])
  if (unique.length > 1 && unique[0][0] === unique.at(-1)![0] && unique[0][1] === unique.at(-1)![1]) unique.pop()
  return unique
}

export function ringArea(ring: PlanRing): number {
  return ring.reduce((area, [x, z], i) => {
    const [nextX, nextZ] = ring[(i + 1) % ring.length]
    return area + x * nextZ - nextX * z
  }, 0) / 2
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

export function offsetRing(ring: PlanRing, distance: number): PlanRing {
  const sign = Math.sign(ringArea(ring))
  return ring.map(([x, z], i) => {
    const [prevX, prevZ] = ring[(i + ring.length - 1) % ring.length]
    const [nextX, nextZ] = ring[(i + 1) % ring.length]
    const before = new THREE.Vector2(z - prevZ, prevX - x).normalize().multiplyScalar(sign)
    const after = new THREE.Vector2(nextZ - z, x - nextX).normalize().multiplyScalar(sign)
    const miter = before.clone().add(after).multiplyScalar(distance / Math.max(0.25, 1 + before.dot(after)))
    return [x + miter.x, z + miter.y]
  })
}

export function triangulate(rings: PlanPolygon): { points: PlanRing; indices: number[] } {
  const points: PlanRing = []
  const holes: number[] = []
  for (const [index, ring] of rings.entries()) {
    if (ring.length < 3) continue
    if (index > 0) holes.push(points.length)
    points.push(...ring)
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
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]]
    const facesUp = (b[1] - a[1]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[1] - a[1])
    if (facesUp !== upward) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]]
  }
  return meshGeometry(positions, uvs, indices)
}

export function meshGeometry(positions: number[], uvs: number[], indices: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export function ringStrip(
  lower: PlanRing, upper: PlanRing, low: Height, high: Height, repeat: Tiling = [1, 1], reverse = false,
): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  let distance = 0
  for (let i = 0; i < lower.length; i++) {
    const j = (i + 1) % lower.length
    const [a, b, c, d] = [lower[i], upper[i], lower[j], upper[j]]
    const [ay, by, cy, dy] = [heightAt(low, ...a), heightAt(high, ...b), heightAt(low, ...c), heightAt(high, ...d)]
    const end = distance + Math.hypot(d[0] - b[0], d[1] - b[1])
    const vertex = positions.length / 3
    positions.push(a[0], ay, a[1], b[0], by, b[1], c[0], cy, c[1], d[0], dy, d[1])
    uvs.push(distance / repeat[0], ay / repeat[1], distance / repeat[0], by / repeat[1],
      end / repeat[0], cy / repeat[1], end / repeat[0], dy / repeat[1])
    indices.push(...(reverse ? [vertex, vertex + 2, vertex + 1, vertex + 1, vertex + 2, vertex + 3]
      : [vertex, vertex + 1, vertex + 2, vertex + 1, vertex + 3, vertex + 2]))
    distance = end
  }
  return meshGeometry(positions, uvs, indices)
}

export function surfaceMaterial(triple: MaterialTriple<THREE.Texture>, tracker: ResourceTracker): THREE.MeshStandardMaterial {
  for (const texture of [triple.map, triple.bumpMap, triple.roughnessMap]) {
    if (texture) tracker.trackSharedTexture(texture)
  }
  return tracker.trackMaterial(new THREE.MeshStandardMaterial({
    map: triple.map ?? null,
    bumpMap: triple.bumpMap ?? null,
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
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || /\s/.test(payload)) return undefined
  if (remainder === 1 || (remainder !== 0 && payload.endsWith('='))) return undefined
  return url
}

interface SurfaceTextureLoad {
  texture?: THREE.Texture
  onErrors?: (() => void)[]
}

const surfaceTextures = new WeakMap<ResourceTracker, WeakMap<EmbeddedAssetV2, Map<string, SurfaceTextureLoad | null>>>()

export function loadEmbeddedSurfaceTexture(
  view: WorldViewV2, assetId: string | undefined, tracker: ResourceTracker, repeat: Tiling = [1, 1], onError?: () => void,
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
    if (onError) existing?.onErrors?.push(onError)
    return existing?.texture
  }
  const url = embeddedAssetUrl(asset)
  if (!url) return undefined

  const load: SurfaceTextureLoad = { onErrors: onError ? [onError] : [] }
  const clearErrorHandlers = () => { load.onErrors = undefined }
  const onLoadError = () => {
    variants.set(repeatKey, null)
    const fallbacks = load.onErrors ?? []
    clearErrorHandlers()
    if (tracker.isDisposed()) return
    for (const fallback of fallbacks) fallback()
    if (load.texture) tracker.disposeTexture(load.texture)
  }
  try {
    const texture = new THREE.TextureLoader().load(url, clearErrorHandlers, undefined, onLoadError)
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
    texture.addEventListener('dispose', clearErrorHandlers)
    load.texture = tracker.trackTexture(texture)
    variants.set(repeatKey, load)
    return texture
  } catch {
    variants.set(repeatKey, null)
    return undefined
  }
}

export function texturedSurfaceMaterial(
  triple: MaterialTriple<THREE.Texture>, tracker: ResourceTracker, view: WorldViewV2, assetId: string | undefined,
  mode: SurfaceTextureMode, embeddedTileMeters: Tiling, embeddedBumpFactor: number,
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
  })
  if (map) {
    material.map = map
    material.color.set('#ffffff')
    material.bumpScale *= embeddedBumpFactor
    material.userData.surfaceSource = 'blend-2d'
  }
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
  exterior: THREE.MeshStandardMaterial
  interior: THREE.MeshStandardMaterial
  cap: THREE.MeshStandardMaterial
  trim: THREE.MeshStandardMaterial
  iron: THREE.MeshStandardMaterial
  repeat: [Tiling, Tiling, Tiling]
}

function buildWallPalette(pack: ThreeThemePack, style: WallV2['style'], tracker: ResourceTracker): WallPalette {
  const { exterior, interior, cap, trimColor } = pack.getWallMaterials(THREE, style)
  return {
    exterior: surfaceMaterial(exterior, tracker),
    interior: surfaceMaterial(interior, tracker),
    cap: surfaceMaterial(cap, tracker),
    trim: tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: trimColor, roughness: 0.78 })),
    iron: tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#34302a', metalness: 0.72, roughness: 0.44 })),
    repeat: [exterior.repeatMeters ?? [1, 1], interior.repeatMeters ?? [1, 1], cap.repeatMeters ?? [1, 1]],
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

function addOpening(
  wall: THREE.Group, opening: OpeningV2, openingBounds: { left: number; right: number; sill: number; head: number },
  thickness: number, palette: WallPalette, glass: THREE.Material, outward: number, marker?: THREE.Material,
): void {
  const { left, right, sill, head } = openingBounds
  const width = right - left
  const height = head - sill
  const center = (left + right) / 2
  const openingGroup = new THREE.Group()
  openingGroup.name = opening.kind === 'window' ? 'window-frame' : 'door-frame'
  openingGroup.userData.openingId = opening.id
  wall.add(openingGroup)

  const trim = Math.min(0.073, width * 0.14, height * 0.14)
  const frameDepth = thickness + 0.038
  addBox(openingGroup, 'left-jamb', [trim, height, frameDepth], [left + trim / 2, sill + height / 2, 0], palette.trim)
  addBox(openingGroup, 'right-jamb', [trim, height, frameDepth], [right - trim / 2, sill + height / 2, 0], palette.trim)
  addBox(openingGroup, 'header-trim', [width, trim, frameDepth], [center, head - trim / 2, 0], palette.trim)
  const clearWidth = width - 2 * trim
  const clearHeight = height - trim

  if (opening.kind === 'window') {
    addBox(openingGroup, 'window-sill-ledge', [width + trim, trim, thickness + 0.105], [center, sill + trim / 2, 0], palette.trim)
    const pane = addBox(openingGroup, 'window-pane', [clearWidth, clearHeight - trim, 0.024],
      [center, sill + height / 2, 0], glass)
    pane.castShadow = false
    const mullion = Math.min(0.028, trim / 2)
    addBox(openingGroup, 'window-mullion', [mullion, clearHeight - trim, 0.045], [center, sill + height / 2, 0], palette.trim)
    addBox(openingGroup, 'window-mullion', [clearWidth, mullion, 0.045], [center, sill + height / 2, 0], palette.trim)
    return
  }

  const leaf = new THREE.Group()
  leaf.name = 'door-leaf'
  leaf.userData.open = opening.state === 'open'
  leaf.position.set(left + trim, sill, 0)
  if (leaf.userData.open) leaf.rotation.y = THREE.MathUtils.degToRad(72 * (outward || 1))
  openingGroup.add(leaf)
  const doorDepth = Math.min(0.085, thickness * 0.62)
  addBox(leaf, 'wood-door', [clearWidth - trim * 0.12, clearHeight - trim * 0.24, doorDepth],
    [clearWidth / 2, clearHeight / 2, 0], palette.trim)
  const panel = palette.interior
  addBox(leaf, 'inset-door-panel', [clearWidth * 0.77, clearHeight * 0.82, doorDepth + 0.009],
    [clearWidth / 2, clearHeight / 2, 0], panel)
  const hardwareFace = outward || 1
  const edge = hardwareFace * (doorDepth / 2 + 0.011)
  for (const y of [clearHeight * 0.24, clearHeight * 0.77]) {
    addBox(leaf, 'iron-strap-hinge', [clearWidth * 0.48, trim * 0.66, 0.019], [clearWidth * 0.25, y, edge], palette.iron)
  }
  const handle = addMesh(leaf, 'iron-ring-handle', new THREE.TorusGeometry(trim * 0.52, trim * 0.12, 6, 14), palette.iron)
  handle.position.set(clearWidth * 0.82, clearHeight * 0.47, edge + hardwareFace * 0.015)
  if (marker && opening.secret) {
    const bar = addBox(openingGroup, 'gm-secret-door-marker', [width * 0.76, 0.018, frameDepth + 0.016],
      [center, head + 0.012, 0], marker)
    bar.userData.secretDoorMarker = true
    bar.castShadow = false
  }
}

function buildWall(
  wall: WallV2, view: WorldViewV2, palette: WallPalette, glass: THREE.Material, marker?: THREE.Material,
): { group: THREE.Group; center: THREE.Vector2; height: number; normal?: THREE.Vector2 } | undefined {
  const [dx, dz] = [(wall.endMm.x - wall.startMm.x) / 1000, (wall.endMm.y - wall.startMm.y) / 1000]
  const length = Math.hypot(dx, dz)
  const height = wall.heightMm / 1000
  const thickness = wall.thicknessMm / 1000
  if (length <= 0 || height <= 0 || thickness <= 0) return undefined

  const group = new THREE.Group()
  group.name = 'wall'
  group.userData.wallId = wall.id
  group.position.set(wall.startMm.x / 1000, wall.elevationMm / 1000, wall.startMm.y / 1000)
  group.rotation.y = -Math.atan2(dz, dx)
  const outward = wall.roomIds.length <= 1 ? exteriorSign(wall, view, dx / length, dz / length) : 0
  const normal = outward ? new THREE.Vector2(-dz * outward / length, dx * outward / length) : undefined
  if (normal) group.userData.exteriorWallNormal = normal.toArray()

  const materials = [palette.cap, palette.cap, palette.cap, palette.cap,
    outward === 1 ? palette.exterior : palette.interior, outward === -1 ? palette.exterior : palette.interior]
  const addSolid = (name: string, start: number, end: number, bottom: number, top: number) => {
    if (end - start <= 0.000001 || top - bottom <= 0.000001) return
    const x = (start + end) / 2
    const y = (bottom + top) / 2
    const mesh = addBox(group, name, [end - start, top - bottom, thickness], [x, y, 0], materials)
    mesh.userData.wallPart = name
    const position = mesh.geometry.getAttribute('position')
    const uv = mesh.geometry.getAttribute('uv')
    for (const { materialIndex, start: first, count } of mesh.geometry.groups) {
      const face = materialIndex ?? 0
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
    return right > left && head > sill ? [{ opening, left, right, sill, head }] : []
  })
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
  for (const cut of openings) addOpening(group, cut.opening, cut, thickness, palette, glass, outward, marker)
  group.traverse(node => {
    if (node instanceof THREE.Mesh) {
      node.userData.wallId = wall.id
      if (normal) node.userData.exteriorWallNormal = normal.toArray()
    }
  })
  return { group, height, normal, center: new THREE.Vector2(group.position.x + dx / 2, group.position.z + dz / 2) }
}

function addWallFoundation(parent: THREE.Group, wall: WallV2, outward: THREE.Vector2, terrain: TerrainProviderV2,
  sampleStep: number, stone: THREE.Material, repeat: Tiling | undefined, tracker: ResourceTracker): void {
  const [a, b] = planRing([wall.startMm, wall.endMm])
  const half = wall.thicknessMm / 2000
  const base = wall.elevationMm / 1000
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  const steps = Math.max(1, Math.min(2048, Math.ceil(length / sampleStep)))
  let lowest = base
  // The wall centerline is already flat. Sample the exposed face and the ground beyond the room's blend band.
  const offsets = wall.roomIds.length ? [0, half, half + 0.5] : [-half, 0, half]
  for (let i = 0; i <= steps; i++) {
    const x = THREE.MathUtils.lerp(a[0], b[0], i / steps), z = THREE.MathUtils.lerp(a[1], b[1], i / steps)
    for (const offset of offsets) lowest = Math.min(lowest, terrain.getGroundHeightAt(x + outward.x * offset, z + outward.y * offset))
  }
  if (lowest >= base - 0.001) return
  const corners: PlanRing = [a, b, b, a].map(([x, z], i) => {
    const offset = i < 2 ? -half : half
    return [x + outward.x * offset, z + outward.y * offset]
  })
  if (ringArea(corners) < 0) corners.reverse()
  // Keep the footing anchored when cutaway mode shortens the wall above it.
  const skirt = addMesh(parent, 'wall-foundation-skirt', tracker.trackGeometry(ringStrip(corners, corners, lowest - 0.04, base, repeat)), stone)
  skirt.userData.wallId = wall.id
}

function expandFootprint(footprint: PlanPolygon[], distance: number): PlanPolygon[] {
  if (!footprint.length || distance <= 0) return footprint
  const expanded = footprint.map(([outer, ...holes]) => [offsetRing(outer, distance), ...holes.flatMap(hole => {
    const inset = offsetRing(hole, -distance)
    const survives = inset.every(([x, z]) => pointInRing(x, z, hole)) && Math.abs(ringArea(inset)) < Math.abs(ringArea(hole))
    // Once an inset passes the opposite edge, a ring can reappear with its original winding.
    const noInvertedEdges = inset.every(([x, z], i) => {
      const j = (i + 1) % inset.length
      return (inset[j][0] - x) * (hole[j][0] - hole[i][0]) + (inset[j][1] - z) * (hole[j][1] - hole[i][1]) > 0
    })
    return survives && noInvertedEdges ? [inset] : []
  })])
  return clipping.union(footprint, expanded).map(polygon => polygon.map(openRing))
}

function inPolygon(x: number, z: number, [outer, ...holes]: PlanPolygon): boolean {
  return pointInRing(x, z, outer) && !holes.some(ring => pointInRing(x, z, ring))
}

function roofProfile(polygon: PlanPolygon, roof: BuildingV2['roof'], base: number) {
  const outer = polygon[0]
  const xs = outer.map(point => point[0])
  const zs = outer.map(point => point[1])
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
  const alongX = roof.ridgeAxis === 'x' || (roof.ridgeAxis === 'auto' && x1 - x0 >= z1 - z0)
  const [u0, u1, v0, v1] = alongX ? [x0, x1, z0, z1] : [z0, z1, x0, x1]
  const fromUV = (u: number, v: number): PlanPoint => alongX ? [u, v] : [v, u]
  const half = (v1 - v0) / 2
  const ridge = (v0 + v1) / 2
  const rise = THREE.MathUtils.clamp(half * Math.tan(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(roof.pitchDeg, 5, 75))), 1.4, 3.4)
  const hip = roof.style === 'hip'
  const inset = hip ? Math.min(half, (u1 - u0) / 2) : 0
  const [start, end] = [u0 + inset, u1 - inset]
  const planes = [(u: number, v: number) => rise * (v - v0) / half, (u: number, v: number) => rise * (v1 - v) / half]
  if (hip) planes.push((u: number) => rise * (u - u0) / inset, (u: number) => rise * (u1 - u) / inset)
  const slopes = planes.map(plane => (x: number, z: number) => alongX ? plane(x, z) : plane(z, x))
  const height = (x: number, z: number) => base + Math.min(...slopes.map(slope => slope(x, z)))
  const faces = [
    [fromUV(u0, v0), fromUV(u1, v0), fromUV(end, ridge), fromUV(start, ridge)],
    [fromUV(u0, v1), fromUV(start, ridge), fromUV(end, ridge), fromUV(u1, v1)],
  ]
  if (hip) faces.push([fromUV(u0, v0), fromUV(start, ridge), fromUV(u0, v1)],
    [fromUV(u1, v0), fromUV(u1, v1), fromUV(end, ridge)])
  return { fromUV, height, slopes, faces, alongX, ridge, start, end, peak: base + rise }
}

function splitRoofEdges(ring: PlanRing, slopes: ((x: number, z: number) => number)[]): PlanRing {
  return ring.flatMap((point, i) => {
    const end = ring[(i + 1) % ring.length]
    const cuts = new Set([0])
    for (let a = 0; a < slopes.length; a++) {
      for (let b = a + 1; b < slopes.length; b++) {
        const from = slopes[a](...point) - slopes[b](...point)
        const to = slopes[a](...end) - slopes[b](...end)
        const t = from / (from - to)
        if (t > 0.000001 && t < 0.999999) cuts.add(t)
      }
    }
    return [...cuts].sort((a, b) => a - b).map((t): PlanPoint => [
      THREE.MathUtils.lerp(point[0], end[0], t), THREE.MathUtils.lerp(point[1], end[1], t),
    ])
  })
}

function addRidge(group: THREE.Group, polygon: PlanPolygon, profile: ReturnType<typeof roofProfile>, material: THREE.Material): void {
  const { fromUV, alongX, ridge, start, end, peak } = profile
  if (end - start < 0.001) {
    const [x, z] = fromUV(start, ridge)
    if (inPolygon(x, z, polygon)) addBox(group, 'roof-ridge-cap', [0.18, 0.10, 0.18], [x, peak, z], material)
    return
  }
  const cuts = new Set([start, end])
  for (const ring of polygon) {
    for (let i = 0; i < ring.length; i++) {
      const next = ring[(i + 1) % ring.length]
      const cross = alongX ? 1 : 0
      const along = alongX ? 0 : 1
      const t = (ridge - ring[i][cross]) / (next[cross] - ring[i][cross])
      if (t >= 0 && t <= 1) {
        const intersection = THREE.MathUtils.lerp(ring[i][along], next[along], t)
        if (intersection > start && intersection < end) cuts.add(intersection)
      }
    }
  }
  const edges = [...cuts].sort((a, b) => a - b)
  for (let i = 1; i < edges.length; i++) {
    const [a, b] = [edges[i - 1], edges[i]]
    if (!inPolygon(...fromUV((a + b) / 2, ridge), polygon)) continue
    const [[ax, az], [bx, bz]] = [fromUV(a, ridge), fromUV(b, ridge)]
    addBeam(group, 'roof-ridge-cap', new THREE.Vector3(ax, peak + 0.012, az), new THREE.Vector3(bx, peak + 0.012, bz), 0.115, 0.19, material)
  }
}

function addChimney(
  group: THREE.Group, footprint: PlanPolygon[], building: BuildingV2, roofHeight: Height,
  pack: ThreeThemePack, tracker: ResourceTracker,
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
        if (size > largest) {
          largest = size
          site = [triangle.reduce((total, [x]) => total + x, 0) / 3, triangle.reduce((total, [, z]) => total + z, 0) / 3]
        }
      }
    }
  }
  if (!site) return
  const [x, z] = site
  const y = heightAt(roofHeight, x, z)
  const stone = surfaceMaterial(pack.getRoofMaterial(THREE, 'stone'), tracker)
  addBox(group, 'stone-chimney', [0.62, 1.44, 0.55], [x, y + 0.21, z], stone)
  addBox(group, 'chimney-coping', [0.75, 0.13, 0.68], [x, y + 0.96, z], stone)
  const flue = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#211814', emissive: '#ee7a35', emissiveIntensity: 0.38, roughness: 0.96 }))
  addBox(group, 'chimney-flue', [0.44, 0.022, 0.37], [x, y + 1.028, z], flue)
}

function addParapet(group: THREE.Group, ring: PlanRing, y: number, stone: THREE.Material): void {
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
    const start = new THREE.Vector3(a[0], y + 0.125, a[1])
    const end = new THREE.Vector3(b[0], y + 0.125, b[1])
    const length = start.distanceTo(end)
    if (length < 0.02) continue
    addBeam(group, 'parapet-wall', start, end, 0.25, 0.22, stone)
    addBeam(group, 'parapet-coping', start.clone().add(new THREE.Vector3(0, 0.115, 0)),
      end.clone().add(new THREE.Vector3(0, 0.115, 0)), 0.062, 0.28, stone)
    const count = Math.max(1, Math.round(length / 0.69))
    for (let j = 0; j < count; j++) {
      const position = start.clone().lerp(end, (j + 0.5) / count)
      position.y = y + 0.36
      const block = addBox(group, 'parapet-merlon', [length / count * 0.53, 0.25, 0.22], position.toArray(), stone)
      block.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0])
    }
  }
}

function buildRoof(
  building: BuildingV2, view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, palette: WallPalette,
): THREE.Group {
  const group = new THREE.Group()
  group.name = 'roof'
  group.userData.roofGroup = true
  group.userData.buildingId = building.id
  const rooms = view.rooms.filter(room => building.roomIds.includes(room.id) || room.buildingId === building.id)
  const rings = rooms.map(room => planRing(room.polygonMm)).filter(ring => ring.length >= 3)
  const { roof } = building
  if (roof.style === 'none' || !rings.length) return group

  const footprint = clipping.union([rings[0]], ...rings.slice(1).map(ring => [ring])).map(polygon => polygon.map(openRing))
  const roofs = expandFootprint(footprint, Math.max(0, roof.overhangMm / 1000))
  const roomIds = new Set(rooms.map(room => room.id))
  const walls = view.walls.filter(wall => wall.buildingId === building.id || wall.roomIds.some(id => roomIds.has(id)))
  const base = walls.length ? Math.max(...walls.map(wall => (wall.elevationMm + wall.heightMm) / 1000))
    : Math.max(...rooms.map(room => room.elevationMm / 1000)) + 2.65
  const tile = pack.getRoofMaterial(THREE, roof.material)
  const material = surfaceMaterial(tile, tracker)

  for (const polygon of roofs) {
    if (roof.style === 'flat') {
      addMesh(group, 'flat-roof-deck', surfaceGeometry(polygon, base + 0.24, tile.repeatMeters), material)
      addMesh(group, 'roof-underside', surfaceGeometry(polygon, base, tile.repeatMeters, false), material)
      for (const ring of polygon) {
        addMesh(group, 'flat-roof-slab-edge', ringStrip(ring, ring, base, base + 0.24, tile.repeatMeters), material)
        addParapet(group, ring, base + 0.24, material)
      }
      continue
    }
    const profile = roofProfile(polygon, roof, base + 0.18)
    const underside = (x: number, z: number) => profile.height(x, z) - 0.16
    for (const face of profile.faces) {
      const pieces = clipping.intersection(polygon, [face])
      for (const piece of pieces) {
        const rings = piece.map(openRing)
        addMesh(group, 'pitched-roof-deck', surfaceGeometry(rings, profile.height, tile.repeatMeters), material)
        addMesh(group, 'roof-underside', surfaceGeometry(rings, underside, tile.repeatMeters, false), material)
      }
    }
    for (const outline of polygon) {
      const ring = splitRoofEdges(outline, profile.slopes)
      addMesh(group, 'roof-eave-fascia', ringStrip(ring, ring, underside, profile.height), palette.trim)
    }
    for (const original of clipping.intersection(footprint, polygon)) {
      for (const outline of original) {
        const ring = splitRoofEdges(openRing(outline), profile.slopes)
        addMesh(group, roof.style === 'gable' ? 'timber-plaster-gable' : 'hip-roof-wall-cap',
          ringStrip(ring, ring, base, underside, palette.repeat[1]), palette.interior)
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
    addRidge(group, polygon, profile, palette.trim)
  }
  if (roof.hasChimney && roof.style !== 'flat') {
    const profiles = roofs.map(polygon => ({ polygon, profile: roofProfile(polygon, roof, base + 0.18) }))
    addChimney(group, footprint, building, (x, z) => profiles.find(({ polygon }) => inPolygon(x, z, polygon))?.profile.height(x, z) ?? base,
      pack, tracker)
  }
  return group
}

function addPrivacyMasks(group: THREE.Group, view: WorldViewV2, tracker: ResourceTracker): void {
  if (!view.privacyMasks.length) return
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
  const base = view.floor.elevationMm / 1000
  for (const mask of view.privacyMasks) {
    const rings = [planRing(mask.outerMm), ...mask.holesMm.map(planRing).filter(ring => ring.length >= 3)]
    if (rings[0].length < 3) continue
    const volume = new THREE.Group()
    volume.name = player ? 'player-privacy-mask' : 'gm-privacy-overlay'
    volume.userData.privacyMask = true
    group.add(volume)
    const top = base + (player ? 2.65 : 0.023)
    addMesh(volume, 'privacy-mask-top', surfaceGeometry(rings, top), surface)
    if (player) {
      addMesh(volume, 'privacy-mask-bottom', surfaceGeometry(rings, base, [1, 1], false), surface)
      for (const [i, ring] of rings.entries()) {
        addMesh(volume, 'privacy-mask-side', ringStrip(ring, ring, base, top), surface)
        const lip = offsetRing(ring, i === 0 ? 0.027 : -0.027)
        addMesh(volume, 'privacy-mask-bevel', ringStrip(lip, ring, top - 0.042, top), outline as THREE.MeshBasicMaterial)
        addMesh(volume, 'privacy-mask-bevel', ringStrip(ring, lip, top - 0.069, top - 0.042), outline as THREE.MeshBasicMaterial)
      }
    } else {
      for (const ring of rings) {
        const points = [...ring, ring[0]].map(([x, z]) => new THREE.Vector3(x, top + 0.003, z))
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), outline as THREE.LineDashedMaterial)
        line.computeLineDistances()
        volume.add(line)
      }
    }
    volume.traverse(node => {
      node.castShadow = false
      node.receiveShadow = false
    })
  }
}

function addFloor(
  group: THREE.Group, room: RoomV2, view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, surfaceTextureMode: SurfaceTextureMode,
): void {
  const polygon = planRing(room.polygonMm)
  if (polygon.length < 3) return
  const triple = pack.getSurfaceMaterial(THREE, room.floorMaterial)
  const material = texturedSurfaceMaterial(triple, tracker, view, room.floorTextureAssetId, surfaceTextureMode, triple.repeatMeters ?? [2.4, 2.4], 0.55)
  const floor = addMesh(group, 'room-floor', surfaceGeometry([polygon], room.elevationMm / 1000 + 0.008, triple.repeatMeters), material)
  floor.userData.roomId = room.id
  floor.castShadow = false
}

export function buildArchitecture(
  view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, surfaceTextureMode: SurfaceTextureMode = 'blend-2d',
  terrainProvider = hasNonZeroHeightfield(view.floor.heightfield) ? createTerrainProvider(view) : undefined,
): ArchitectureScene {
  const group = new THREE.Group()
  group.name = 'architecture'
  const palettes = new Map<WallV2['style'], WallPalette>()
  const paletteFor = (style: WallV2['style']) => {
    const existing = palettes.get(style)
    if (existing) return existing
    const created = buildWallPalette(pack, style, tracker)
    palettes.set(style, created)
    return created
  }
  const { lighting } = pack.getAtmosphere(view.environment.timeOfDay, view.environment.weather)
  const glass = tracker.trackMaterial(new THREE.MeshStandardMaterial({
    color: '#b7a382', roughness: 0.22, metalness: 0.1,
    emissive: lighting.windowEmissiveColor, emissiveIntensity: lighting.windowEmissiveIntensity,
    transparent: true, opacity: 0.79, depthWrite: false,
  }))
  const marker = view.audience === 'gm' && view.walls.some(wall => wall.openings.some(opening => opening.kind === 'door' && opening.secret))
    ? tracker.trackMaterial(new THREE.MeshBasicMaterial({ color: '#ecb655', transparent: true, opacity: 0.88 })) : undefined
  for (const room of view.rooms) addFloor(group, room, view, pack, tracker, surfaceTextureMode)
  const masonry = terrainProvider && view.walls.some(wall => wall.roomIds.length <= 1) ? pack.getSurfaceMaterial(THREE, 'stone-floor') : undefined
  const foundation = masonry && surfaceMaterial(masonry, tracker)
  const sampleStep = Math.min(0.25, (view.floor.heightfield?.cellSizeMm ?? 1000) / 2000)
  const walls = view.walls.flatMap(wall => {
    const built = buildWall(wall, view, paletteFor(wall.style), glass, marker)
    if (!built) return []
    group.add(built.group)
    if (terrainProvider && built.normal && foundation) {
      addWallFoundation(group, wall, built.normal, terrainProvider, sampleStep, foundation, masonry?.repeatMeters, tracker)
    }
    return [built]
  })
  const roofs = view.buildings.map(building => buildRoof(building, view, pack, tracker, paletteFor(building.wallStyle)))
  for (const roof of roofs) group.add(roof)
  addPrivacyMasks(group, view, tracker)
  tracker.trackObject(group)

  return {
    group,
    applyRoofMode(mode, cameraPosition, blend = 1) {
      for (const roof of roofs) roof.visible = mode === 'exterior'
      for (const wall of walls) {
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
  }
}
