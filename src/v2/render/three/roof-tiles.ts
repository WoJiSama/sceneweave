import type { RenderCamera } from './render-camera.js'
import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { PackRenderRecipe, RenderFeatures, RoofMaterialKind } from '@sceneweave/core'
import {
  classifyTileAgainstNeighbours, clipRoofGeometryAgainstNeighbours, containsProjectedPoint, isRoofDeckStyle,
  planeHeight, prepareRoofFootprintClip, roofHidesPoint, sampleRoofSurface,
  type PlanPolygon, type RoofEnvelope3D, type RoofPlane,
} from './roof-miter.js'
import type { PlanPoint, PlanRing } from './architecture.js'
import { prepareArchitectureDetail } from './architecture-details.js'
import { finishBuild, type BuildSteps } from './build-steps.js'
import type { EffectFrame } from './effect-frame.js'
import { passBudget } from './adaptive-quality.js'
import type { ResourceTracker } from './resource-tracker.js'

type RoofRecipe = NonNullable<PackRenderRecipe['roof']>
type FootprintClip = ReturnType<typeof prepareRoofFootprintClip>
type RoofBasis = { origin: THREE.Vector3; across: THREE.Vector3; normal: THREE.Vector3; uphill: THREE.Vector3 }

export interface RoofTileSource {
  root: THREE.Group
  envelope: RoofEnvelope3D
  neighbours: readonly RoofEnvelope3D[]
  recipe: RoofRecipe
  packId: string
  preserveMaps?: boolean
  material: THREE.MeshStandardMaterial
  trim: THREE.Material
}

export interface ArchitectureDetailMetrics {
  tileInstances: number
  clippedTiles: number
  nearBuildings: number
  pending: boolean
  revision: number
}

type Lod = 0 | 1 | 2
type TileShape = { near: THREE.BufferGeometry; medium: THREE.BufferGeometry }
type TileCandidate = { matrix: THREE.Matrix4; tintSample: number; clip: FootprintClip; neighbours: readonly RoofEnvelope3D[] }
type RoofChunk = {
  group: THREE.Group
  tiles?: THREE.InstancedMesh
  cut?: THREE.Mesh
  clipped: number
}
type CourseChunk = {
  matrices: Float32Array
  colors: Float32Array
  cut?: { position: Float32Array; normal: Float32Array; uv: Float32Array; color: Float32Array }
  clipped: number
  last: boolean
}
type Courses = { candidates: Iterator<TileCandidate>; chunks: CourseChunk[]; bytes: number }

const precision = 1e6
const verticesPerBuildChunk = 192
const maxViewportChunksPerFrame = 4
const maxUnusedRoofs = 8
const maxPreparedBytes = 8 * 1024 * 1024
const surfaceBiasM = .004
const tileThickness = .24
const nearTileSteps = 4
const tileLipStart = .86
const up = new THREE.Vector3(0, 1, 0)

export function roofTileRecipe(recipe: RoofRecipe, material: RoofMaterialKind): RoofRecipe {
  if (recipe.profile && recipe.profile !== 'clay') return recipe
  const profiles: Record<RoofMaterialKind, RoofRecipe['profile']> = {
    terracotta: 'clay', slate: 'slate', stone: 'plate', 'wood-shingle': 'shingle', thatch: 'thatch',
  }
  return { ...recipe, profile: profiles[material] }
}

function hash(seed: number, a: number, b: number): number {
  let n = seed ^ Math.imul(a + 1, 0x2c1b3c6d) ^ Math.imul(b + 1, 0x297a2d39)
  n = Math.imul(n ^ (n >>> 15), 0x31848bab)
  return ((n ^ (n >>> 13)) >>> 0) / 0x1_0000_0000
}

function seedFor(id: string): number {
  let seed = 2166136261
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619)
  return seed
}

function tileSurface(profile: RoofRecipe['profile'], u: number, v: number) {
  const rise = Math.max(0, 1 - (2 * u - 1) ** 2)
  const curvature = profile === 'plate' ? .14 : profile === 'slate' ? .24 : profile === 'shingle' ? .32 : profile === 'thatch' ? .58 : 1
  return .21 + rise * curvature + .2 * (1 - v)
}

function tileBrightness(u: number, v: number, underside: number, detailed: boolean) {
  // Concentrate the overlap shade in the last strip. The crown sits at
  // the top of glTF's color range and the two-row LOD softens the lip.
  const edge = (2 * u - 1) ** 2
  const overlap = detailed ? .22 * Math.max(0, (v - tileLipStart) / (1 - tileLipStart)) : .045 * v
  return THREE.MathUtils.lerp(1 - .028 * edge - overlap, .55, underside)
}

/** Closed tile shell. Normalized dimensions allow the same geometry on plane and tower courses. */
export function makeRoofTileGeometry(profile: RoofRecipe['profile'], detailed: boolean, scaleTile = false): THREE.BufferGeometry {
  const steps = detailed ? nearTileSteps : 2
  const rows = detailed ? [0, tileLipStart, 1] : [0, 1]
  const positions: number[] = [], uv: number[] = [], indices: number[] = [], colors: number[] = []
  const write = (i: number, j: number, top: boolean) => {
    const u = i / steps, v = rows[j]
    const x = u - .5
    const roundedTail = scaleTile ? .19 * Math.pow(Math.abs(x * 2), 2) : .025 * Math.pow(Math.abs(x * 2), 4)
    const z = v - .5 + roundedTail * (1 - v)
    const taper = scaleTile ? 1 - v * .25 : 1 - v * .035
    positions.push(x * taper, tileSurface(profile, u, v) - (top ? 0 : tileThickness), z)
    uv.push(u, v)
    const brightness = tileBrightness(u, v, top ? 0 : 1, detailed)
    colors.push(brightness, brightness, brightness)
  }
  for (const top of [true, false]) for (let j = 0; j < rows.length; j++) for (let i = 0; i <= steps; i++) write(i, j, top)
  const cols = steps + 1, layer = cols * rows.length
  for (let z = 0; z < rows.length - 1; z++) for (let x = 0; x < steps; x++) {
    const a = z * cols + x, b = a + 1, c = a + cols, d = c + 1
    indices.push(a, c, b, b, c, d, a + layer, b + layer, c + layer, b + layer, d + layer, c + layer)
  }
  const rim = [
    ...Array.from({ length: cols }, (_, i) => i),
    ...Array.from({ length: rows.length - 1 }, (_, i) => (i + 1) * cols + steps),
    ...Array.from({ length: steps }, (_, i) => layer - i - 2),
    ...Array.from({ length: rows.length - 2 }, (_, i) => (rows.length - i - 2) * cols),
  ]
  for (const [i, a] of rim.entries()) {
    const b = rim[(i + 1) % rim.length]
    indices.push(a, b, a + layer, b, b + layer, a + layer)
  }
  const result = new THREE.BufferGeometry()
  result.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  result.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  result.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  result.setIndex(indices)
  result.computeVertexNormals()
  result.computeBoundingBox()
  return result
}

function planBounds(points: PlanRing) {
  return points.reduce((b, [x, z]) => ({
    minX: Math.min(x, b.minX), maxX: Math.max(x, b.maxX), minZ: Math.min(z, b.minZ), maxZ: Math.max(z, b.maxZ),
  }), { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity })
}

function clipPlanHalfPlane(ring: PlanRing, distance: (point: PlanPoint) => number): PlanRing {
  const result: PlanRing = []
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length]
    const da = distance(a), db = distance(b)
    if (da <= 1e-8) result.push(a)
    if ((da > 1e-8) !== (db > 1e-8)) {
      const t = THREE.MathUtils.clamp(da / (da - db), 0, 1)
      result.push([THREE.MathUtils.lerp(a[0], b[0], t), THREE.MathUtils.lerp(a[1], b[1], t)])
    }
  }
  return result
}

function roofFacePolygons(envelope: RoofEnvelope3D, plane: RoofPlane): PlanPolygon[] {
  const { minX, maxX, minZ, maxZ } = planBounds(envelope.footprint)
  let face: PlanRing = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]
  for (const other of envelope.planes) {
    if (other === plane) continue
    face = clipPlanHalfPlane(face, ([x, z]) => planeHeight(plane, x, z) - planeHeight(other, x, z))
    if (face.length < 3) return []
  }
  const fixed = (ring: PlanRing): PlanRing => ring.map(([x, z]) => [Math.round(x * precision), Math.round(z * precision)])
  return clipping.intersection([envelope.footprint, ...envelope.holes ?? []].map(fixed), [fixed(face)])
    .map(polygon => polygon.map(ring => ring.slice(0, -1).map(([x, z]) => [x / precision, z / precision])))
}

function tileBasis(origin: THREE.Vector3, normal: THREE.Vector3): RoofBasis {
  const uphill = up.clone().addScaledVector(normal, -normal.y)
  if (uphill.lengthSq() < 1e-8) uphill.set(0, 0, 1)
  uphill.normalize()
  const across = normal.clone().cross(uphill).normalize()
  return { origin, across, normal, uphill }
}

function buildTileMatrix(basis: RoofBasis, width: number, depth: number, arch: number, angle: number): THREE.Matrix4 {
  const heading = new THREE.Matrix4().makeBasis(basis.across, basis.normal, basis.uphill)
  if (angle !== 0) heading.multiply(new THREE.Matrix4().makeRotationY(angle))
  return heading.scale(new THREE.Vector3(width, arch, depth))
    .setPosition(basis.origin.clone().addScaledVector(basis.normal, surfaceBiasM))
}

function tileDimensions(recipe: RoofRecipe) {
  return {
    width: THREE.MathUtils.clamp(recipe.widthMm / 1000, .12, .95),
    course: THREE.MathUtils.clamp(recipe.courseMm / 1000, .10, .95),
    arch: THREE.MathUtils.clamp(recipe.archMm / 1000, .009, .16),
    tint: THREE.MathUtils.clamp(recipe.tintSpread, 0, 1),
  }
}

function tileShade(random: number, tint: number, color: THREE.Color) {
  const firing = (random * 2 - 1) * tint
  const warm = Math.max(firing, 0), cool = Math.max(-firing, 0)
  const value = 1 - tint * (.035 + .12 * random)
  return color.setRGB(value - .3 * cool, value - .11 * warm - .075 * cool, value - .38 * warm)
}

function paintClippedTile(geometry: THREE.BufferGeometry, inverse: THREE.Matrix4, profile: RoofRecipe['profile'], tint: THREE.Color) {
  // The roof clippers interpolate UVs and positions. Recover shading along the
  // piecewise-linear crown and across the rim from those same attributes.
  const position = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
  const rgb = new Float32Array(position.count * 3)
  const point = new THREE.Vector3()
  for (let i = 0; i < position.count; i++) {
    const u = THREE.MathUtils.clamp(uv.getX(i), 0, 1), v = THREE.MathUtils.clamp(uv.getY(i), 0, 1)
    const step = u * nearTileSteps
    const lo = Math.floor(step), hi = Math.min(lo + 1, nearTileSteps)
    const top = THREE.MathUtils.lerp(tileSurface(profile, lo / nearTileSteps, v),
      tileSurface(profile, hi / nearTileSteps, v), step - lo)
    point.fromBufferAttribute(position, i).applyMatrix4(inverse)
    const underside = THREE.MathUtils.clamp((top - point.y) / tileThickness, 0, 1)
    const shade = tileBrightness(u, v, underside, true)
    rgb[i * 3] = shade * tint.r
    rgb[i * 3 + 1] = shade * tint.g
    rgb[i * 3 + 2] = shade * tint.b
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
}

function roofTileMaterial(source: RoofTileSource): THREE.MeshStandardMaterial {
  const original = source.material
  const pattern = original.map
  if (source.preserveMaps || !(pattern instanceof THREE.DataTexture || pattern instanceof THREE.CanvasTexture)) return original
  const data = texturePixels(pattern)
  if (!data?.length || data.length % 4) return original
  const average = new THREE.Color(0, 0, 0), sample = new THREE.Color()
  const stride = Math.max(4, Math.floor(data.length / 1024) & ~3)
  let total = 0
  for (let i = 0; i < data.length; i += stride) {
    const a = data[i + 3] / 255
    if (a <= .01) continue
    sample.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, pattern.colorSpace)
    average.r += sample.r * a
    average.g += sample.g * a
    average.b += sample.b * a
    total += a
  }
  if (total <= 0) return original
  const material = original.clone()
  material.color.multiply(average.multiplyScalar(1 / total))
  // The deck owns the pack's baked courses. Each dimensional tile needs the
  // ceramic or timber finish without another set of courses printed onto it.
  material.map = null
  if (material.bumpMap instanceof THREE.DataTexture || material.bumpMap instanceof THREE.CanvasTexture) material.bumpMap = null
  if (material.normalMap instanceof THREE.DataTexture || material.normalMap instanceof THREE.CanvasTexture) material.normalMap = null
  if (material.roughnessMap instanceof THREE.DataTexture || material.roughnessMap instanceof THREE.CanvasTexture) material.roughnessMap = null
  return material
}

function texturePixels(texture: THREE.DataTexture | THREE.CanvasTexture): Uint8Array | Uint8ClampedArray | undefined {
  if (texture instanceof THREE.DataTexture) {
    const data = texture.image.data
    return data instanceof Uint8Array || data instanceof Uint8ClampedArray ? data : undefined
  }
  const canvas = texture.image as HTMLCanvasElement | OffscreenCanvas
  try { return canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data } catch { return undefined }
}

function roofTileNeighbours(source: RoofTileSource, plane: RoofPlane, arch: number): readonly RoofEnvelope3D[] {
  return source.neighbours.map(neighbour => {
    if (neighbour.facets) return neighbour
    // The lower ID already owns coplanar decking. Extend only that matching
    // plane to the top of its tiles so the losing row cannot duplicate it.
    const index = neighbour.planes.findIndex(other => Math.abs(other.d - plane.d) < 1e-5
      && Math.abs(other.nx - plane.nx) + Math.abs(other.ny - plane.ny) + Math.abs(other.nz - plane.nz) < 1e-5)
    if (index < 0) {
      const valley = arch * .52 + .016
      return { ...neighbour, peakY: neighbour.peakY + valley,
        planes: neighbour.planes.map(plane => ({ ...plane, d: plane.d + valley * plane.ny })) }
    }
    if (neighbour.id >= source.envelope.id) return neighbour
    const top = arch * 1.75 + .024
    const match = neighbour.planes[index]
    return { ...neighbour, peakY: neighbour.peakY + top,
      planes: neighbour.planes.with(index, { ...match, d: match.d + top * match.ny }) }
  })
}

function* planarTiles(source: RoofTileSource): Generator<TileCandidate> {
  const { envelope: roof, recipe } = source
  const { width, course, arch } = tileDimensions(recipe)
  const seed = seedFor(roof.id)
  for (const [facet, plane] of roof.planes.entries()) {
    const normal = new THREE.Vector3(plane.nx, plane.ny, plane.nz)
    const neighbours = roofTileNeighbours(source, plane, arch)
    const start = roof.footprint[0]
    const origin = new THREE.Vector3(start[0], planeHeight(plane, ...start), start[1])
    const basis = tileBasis(origin, normal)
    const local = new THREE.Vector3()
    for (const polygon of roofFacePolygons(roof, plane)) {
      const clip = prepareRoofFootprintClip(polygon)
      const box = planBounds(polygon[0].map(([x, z]) => {
        local.set(x, planeHeight(plane, x, z), z).sub(origin)
        return [local.dot(basis.across), local.dot(basis.uphill)]
      }))
      const rowCount = Math.ceil((box.maxZ - box.minZ) / course)
      for (let row = 0; row <= rowCount; row++) {
        const v = box.minZ + (row + .34) * course
        const phase = (row % 2) * .5
        const uStart = box.minX + (phase - .2) * width
        const columns = Math.ceil((box.maxX + width * .35 - uStart) / width)
        for (let col = 0; col < columns; col++) {
          const random = hash(seed + facet, row, col)
          const point = origin.clone().addScaledVector(basis.across, uStart + (col + (random - .5) * .05) * width)
            .addScaledVector(basis.uphill, v)
          yield {
            matrix: buildTileMatrix({ ...basis, origin: point }, width * 1.015, course * 1.24, arch, (random - .5) * .033),
            tintSample: hash(seed - facet, col, row), clip, neighbours,
          }
        }
      }
    }
  }
}

function* radialTiles(source: RoofTileSource): Generator<TileCandidate> {
  const { envelope: roof, recipe, neighbours } = source
  const cone = roof.cone
  if (!cone) return
  const { width, course, arch } = tileDimensions(recipe)
  const polygon = [roof.footprint, ...roof.holes ?? []]
  const clip = prepareRoofFootprintClip(polygon)
  const radiusLimit = cone.baseRadius
  const originAngle = Math.atan2(roof.footprint[0][1] - cone.cz, roof.footprint[0][0] - cone.cx)
  const seed = seedFor(roof.id)
  let radius = radiusLimit - course * .28
  for (let row = 0; radius > width * .38; row++) {
    const columns = Math.max(5, Math.round(Math.PI * 2 * radius / width))
    const run = (cone.peakY - cone.baseY) / radiusLimit
    const gradient = run * (1 + cone.flare - 2 * cone.flare * (radius / radiusLimit))
    const depth = course / Math.hypot(1, gradient)
    for (let col = 0; col < columns; col++) {
      const angle = originAngle + (col + (row % 2) * .5) * Math.PI * 2 / columns
      const x = cone.cx + Math.cos(angle) * radius, z = cone.cz + Math.sin(angle) * radius
      if (!containsProjectedPoint(polygon, x, z)) continue
      const r = sampleRoofSurface(roof, [], x, z)
      if (!r) continue
      const basis = tileBasis(new THREE.Vector3(x, r.y, z), r.normal)
      const random = hash(seed, row, col)
      yield {
        matrix: buildTileMatrix(basis, (Math.PI * 2 * radius / columns) * 1.065, course * 1.27, arch, (random - .5) * .036),
        tintSample: random, clip, neighbours,
      }
    }
    radius -= depth
  }
}

function matrixBox(box: THREE.Box3) {
  return { minX: box.min.x, maxX: box.max.x, minY: box.min.y, maxY: box.max.y, minZ: box.min.z, maxZ: box.max.z }
}

const lodByRoot = new WeakMap<THREE.Group, RoofTileLod>()

export function prepareRoofTilePrograms(root: THREE.Group, features?: RenderFeatures) {
  return lodByRoot.get(root)?.prepareWarmup(features?.detail.roofTiles)
}

export function* primeRoofTileSteps(root: THREE.Group, camera: RenderCamera, frame: EffectFrame): BuildSteps<void> {
  const lod = lodByRoot.get(root)
  if (lod) yield* lod.primeSteps(camera, frame)
}

/** A source is the immutable roof patch made by buildArchitectureSteps,
 * including transformed slopes, holes, ordered neighbours and tile recipe.
 * Architecture edits replace this entire map on both sides of every seam.
 * Cache only CPU arrays. The clipped detail is always the near shape, while
 * both instance LODs use exactly the same transforms and firing colours. */
class RoofCourseCache {
  private readonly entries = new Map<RoofTileSource, Courses>()
  private bytes = 0

  clear() {
    this.entries.clear()
    this.bytes = 0
  }

  take(source: RoofTileSource) {
    const courses = this.entries.get(source)
    if (courses) {
      this.entries.delete(source)
      this.bytes -= courses.bytes
    }
    return courses
  }

  retain(source: RoofTileSource, courses: Courses) {
    if (courses.bytes > maxPreparedBytes) return
    this.take(source)
    this.entries.set(source, courses)
    this.bytes += courses.bytes
    while (this.bytes > maxPreparedBytes || this.entries.size > 32) this.take(this.entries.keys().next().value!)
  }
}

export class RoofTileLod {
  private readonly entries: TileRoof[] = []
  private readonly courses = new RoofCourseCache()
  private readonly shapes = new Map<string, TileShape>()
  private readonly materials = new WeakMap<THREE.MeshStandardMaterial, Map<number, THREE.MeshStandardMaterial>>()
  private readonly frustum = new THREE.Frustum()
  private readonly projection = new THREE.Matrix4()
  private readonly center = new THREE.Vector3()
  private readonly cameraPosition = new THREE.Vector3()
  private readonly front = new THREE.Vector3()
  private readonly sphere = new THREE.Sphere()
  private revision = 0
  private tick = 0

  constructor(private readonly root: THREE.Group, private readonly tracker: ResourceTracker) {
    lodByRoot.set(root, this)
    tracker.onDispose(() => this.courses.clear())
  }

  add(source: RoofTileSource) {
    const { envelope } = source
    if (envelope.style === 'none' || isRoofDeckStyle(envelope.style) || envelope.footprint.length < 3) return
    this.entries.push(new TileRoof(source, this.tracker, this.courses, () => this.shape(source),
      (vertexColors: boolean) => this.material(source, vertexColors)))
  }

  get active() { return this.entries.length > 0 }

  /** Use the same material factory as real tiles, with one tile per draw.
   * No footprint clipping or camera-dependent courses are needed here. */
  prepareWarmup(quality?: RenderFeatures['detail']['roofTiles']) {
    if (quality === 'off' || !this.active || this.tracker.isDisposed()) return
    const group = new THREE.Group()
    const geometry = makeRoofTileGeometry('clay', quality !== 'reduced')
    const clipped = quality === 'reduced' ? undefined : geometry.toNonIndexed()
    const seen = new Map<THREE.Material, Set<string>>()
    const dispose = () => {
      group.traverse(node => { if (node instanceof THREE.InstancedMesh) node.dispose() })
      group.clear()
      geometry.dispose()
      clipped?.dispose()
    }
    try {
      for (const { source } of this.entries) {
        const material = this.material(source, true)
        let packs = seen.get(material)
        if (!packs) seen.set(material, packs = new Set())
        if (packs.has(source.packId)) continue
        packs.add(source.packId)
        const sample = new THREE.Group()
        Object.assign(sample.userData, { packId: source.packId, roomId: source.root.userData.roomId,
          buildingId: source.root.userData.buildingId })
        const tile = new THREE.InstancedMesh(geometry, material, 1)
        tile.name = source.envelope.cone ? 'tower-fish-scale-tiles' : 'roof-tile-instances'
        tile.setColorAt(0, new THREE.Color(1, 1, 1))
        tile.castShadow = quality !== 'reduced'
        tile.receiveShadow = true
        sample.add(tile)
        if (clipped) {
          const cut = new THREE.Mesh(clipped, material)
          cut.name = 'roof-tiles-cut'
          cut.castShadow = cut.receiveShadow = true
          sample.add(cut)
        }
        group.add(sample)
      }
      return { group, dispose }
    } catch (error) {
      dispose()
      throw error
    }
  }

  private material(source: RoofTileSource, vertexColors: boolean): THREE.MeshStandardMaterial {
    let variants = this.materials.get(source.material)
    if (!variants) this.materials.set(source.material, variants = new Map())
    const key = Number(Boolean(source.preserveMaps)) * 2 + Number(vertexColors)
    const existing = variants.get(key)
    if (existing) return existing
    const plain = vertexColors ? this.material(source, false) : roofTileMaterial(source)
    const material = plain.vertexColors === vertexColors ? plain : plain.clone()
    if (material !== source.material) {
      material.vertexColors = vertexColors
      material.onBeforeCompile = source.material.onBeforeCompile
      material.customProgramCacheKey = source.material.customProgramCacheKey
      material.onBeforeRender = source.material.onBeforeRender
      this.tracker.trackMaterial(material, true)
      material.addEventListener('dispose', () => variants.delete(key))
    }
    variants.set(key, material)
    return material
  }

  private shape(source: RoofTileSource) {
    const scale = Boolean(source.envelope.cone)
    const key = `${source.recipe.profile ?? 'clay'}/${Number(scale)}`
    let shape = this.shapes.get(key)
    if (!shape) {
      let near: THREE.BufferGeometry | undefined
      let medium: THREE.BufferGeometry | undefined
      shape = {
        get near() { return near ??= makeRoofTileGeometry(source.recipe.profile, true, scale) },
        get medium() { return medium ??= makeRoofTileGeometry(source.recipe.profile, false, scale) },
      }
      this.shapes.set(key, shape)
    }
    return shape
  }

  private rank(camera: RenderCamera, frame: EffectFrame, unused?: TileRoof[]) {
    camera.updateWorldMatrix(true, false)
    this.cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    this.front.set(0, 0, -1).transformDirection(camera.matrixWorld)
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projection)
    const focal = frame.heightPx * camera.projectionMatrix.elements[5] * .5
    const exportAll = frame.purpose === 'export'
    const viewport = frame.purpose === 'viewport'
    const quality = viewport ? frame.features?.detail.roofTiles : undefined
    const { tiles, detail } = passBudget(viewport ? frame.detailScale : 1)
    const eligible: TileRoof[] = []
    for (const roof of this.entries) {
      const root = roof.source.root
      root.updateWorldMatrix(true, false)
      this.sphere.copy(roof.bounds).applyMatrix4(root.matrixWorld)
      const distance = this.center.copy(this.sphere.center).sub(this.cameraPosition).dot(this.front)
      const visible = (!unused || root.visible) && (exportAll || this.frustum.intersectsSphere(this.sphere))
      const pixels = focal * detail * roof.widthM / (camera instanceof THREE.OrthographicCamera ? 1 : Math.max(camera.near, distance - this.sphere.radius * .38))
      const hi = frame.quality === 'high' ? 15 : 20
      const tier: Lod = !visible || (viewport && (frame.fast || !tiles || quality === 'off')) ? 0
        : !viewport || (quality !== 'reduced' && pixels >= hi - (roof.lod === 2 ? 2 : 0)) ? 2
        : pixels >= (roof.lod >= 1 ? 5 : 6.5) ? 1 : 0
      if (tier) {
        if (unused) roof.lastUsed = this.tick
        roof.priority = pixels
        if (unused) roof.requestedLod = tier
        eligible.push(roof)
      } else if (unused) {
        if (roof.setTier(0)) this.revision++
        if (roof.built) unused.push(roof)
      }
    }
    eligible.sort((a, b) => b.priority - a.priority)
    return { eligible, tiles, detail, viewport }
  }

  /** Prepare up to two viewport frames of a saved arrival without changing
   * the presented tiers, revision, visibility, materials or GPU ownership. */
  *primeSteps(camera: RenderCamera, frame: EffectFrame): BuildSteps<void> {
    if (!this.active || this.tracker.isDisposed()) return
    const { eligible, tiles, detail } = this.rank(camera, frame)
    let budget = 2 * Math.ceil(maxViewportChunksPerFrame * detail * detail)
    let hits = 0
    for (const roof of eligible) {
      if (this.tracker.isDisposed() || budget <= 0 || hits >= tiles) return
      if (!roof.built) budget -= yield* roof.primeSteps(budget)
      hits += roof.instances
    }
  }

  update(camera: RenderCamera, frame: EffectFrame): ArchitectureDetailMetrics {
    if (this.tracker.isDisposed()) return { tileInstances: 0, clippedTiles: 0, nearBuildings: 0, pending: false, revision: this.revision }
    if (frame.purpose === 'viewport' && frame.features?.detail.roofTiles === 'off') {
      const detached: THREE.Group[] = []
      for (const roof of this.entries) {
        if (roof.setTier(0)) this.revision++
        const layer = roof.release()
        if (layer) detached.push(layer)
      }
      this.tracker.disposeDetached(detached, this.root)
      this.courses.clear()
      return { tileInstances: 0, clippedTiles: 0, nearBuildings: 0, pending: false, revision: this.revision }
    }
    this.tick++
    const unused: TileRoof[] = []
    const { eligible, tiles, detail, viewport } = this.rank(camera, frame, unused)
    let hits = 0, clipped = 0, pending = false
    let budget = viewport ? Math.ceil(maxViewportChunksPerFrame * detail * detail) : Infinity
    const nearBuildings = new Set<string>()
    for (const roof of eligible) {
      if (viewport && (hits >= tiles || hits + roof.instances > tiles && detail < 1)) {
        if (roof.setTier(0)) this.revision++
        if (roof.built) unused.push(roof)
        continue
      }
      if (roof.setTier(roof.requestedLod)) this.revision++
      if (!viewport && roof.revealPreparedForCapture()) this.revision++
      const hasBudget = !viewport || hits + roof.instances < tiles
      const work = roof.advance(hasBudget ? budget : 0, viewport)
      if (work) this.revision++
      if (roof.takeReady()) this.revision++
      budget -= work
      pending ||= (hasBudget && !roof.done) || roof.awaiting > 0
      hits += roof.instances
      if (roof.lod === 2) {
        clipped += roof.clipped
        nearBuildings.add(String(roof.source.root.userData.buildingId ?? roof.source.envelope.id))
      }
    }
    if (unused.length > maxUnusedRoofs && !frame.fast) {
      unused.sort((a, b) => b.lastUsed - a.lastUsed)
      const stale = unused.slice(maxUnusedRoofs).flatMap(roof => roof.release() ?? [])
      this.tracker.disposeDetached(stale, this.root)
    }
    return { tileInstances: hits, clippedTiles: clipped, nearBuildings: nearBuildings.size, pending, revision: this.revision }
  }
}

class TileRoof {
  readonly bounds: THREE.Sphere
  readonly widthM: number
  lod: Lod = 0
  requestedLod: Lod = 0
  lastUsed = 0
  priority = 0
  instances = 0
  clipped = 0
  done = false
  awaiting = 0
  private late = 0
  private layer?: THREE.Group
  private trim?: THREE.Group
  private chunks: RoofChunk[] = []
  private courses?: Courses
  private mountedChunks = 0
  private readonly scratchBox = new THREE.Box3()

  constructor(
    readonly source: RoofTileSource, private readonly tracker: ResourceTracker,
    private readonly cache: RoofCourseCache,
    private readonly shape: () => TileShape, private readonly material: (vertexColors: boolean) => THREE.MeshStandardMaterial,
  ) {
    const { envelope } = source
    const { minX, maxX, minZ, maxZ } = planBounds(envelope.footprint)
    this.bounds = new THREE.Box3(new THREE.Vector3(minX, envelope.baseY - .35, minZ),
      new THREE.Vector3(maxX, envelope.peakY + .35, maxZ)).getBoundingSphere(new THREE.Sphere())
    this.widthM = tileDimensions(source.recipe).width
  }

  get built() { return this.layer !== undefined }

  takeReady() {
    const count = this.late
    this.late = 0
    return count
  }

  revealPreparedForCapture(): boolean {
    if (!this.awaiting || !this.layer) return false
    for (const chunk of this.layer.children) chunk.visible = true
    return true
  }

  setTier(tier: Lod) {
    if (tier === this.lod) return false
    this.lod = tier
    if (this.layer) this.layer.visible = tier > 0
    if (this.trim) this.trim.visible = tier > 0
    for (const chunk of this.chunks) this.setChunkTier(chunk)
    return true
  }

  private setChunkTier(chunk: RoofChunk) {
    if (chunk.tiles) {
      const shape = this.shape()
      if (this.lod) chunk.tiles.geometry = this.lod === 2 ? shape.near : shape.medium
      this.tracker.trackGeometry(chunk.tiles.geometry)
      chunk.tiles.castShadow = this.lod === 2
    }
    if (chunk.cut) chunk.cut.visible = this.lod === 2
  }

  private newCourses(): Courses {
    return { candidates: this.source.envelope.cone ? radialTiles(this.source) : planarTiles(this.source), chunks: [], bytes: 0 }
  }

  *primeSteps(budget: number): BuildSteps<number> {
    const courses = this.cache.take(this.source)
    if (courses) {
      this.cache.retain(this.source, courses)
      return courses.chunks.length
    }
    // The viewport can consume the roof while this generator is suspended.
    // Keep the speculative cursor private until every recorded chunk is whole.
    const next = this.newCourses()
    while (next.chunks.length < budget) {
      const chunk = yield* this.prepareChunk(next)
      if (this.built || this.tracker.isDisposed() || next.bytes > maxPreparedBytes) return 0
      if (chunk.last) break
      yield
    }
    if (!this.built && !this.tracker.isDisposed()) this.cache.retain(this.source, next)
    return next.chunks.length
  }

  advance(budget: number, awaitProgram: boolean): number {
    if (!this.lod || budget <= 0 || this.done) return 0
    if (!this.layer) {
      this.layer = new THREE.Group()
      this.layer.name = 'roof-tile-courses'
      this.layer.userData.ignorePlacement = true
      this.source.root.add(this.layer)
      this.courses = this.cache.take(this.source) ?? this.newCourses()
    }
    let chunks = 0
    while (!this.done && chunks < budget) {
      const courses = this.courses!
      const chunk = courses.chunks[this.mountedChunks++] ?? finishBuild(this.prepareChunk(courses))
      this.done = chunk.last
      this.mountChunk(chunk, awaitProgram)
      chunks++
    }
    if (this.done && !this.trim) {
      this.trim = createRoofTrim(this.source, this.material(false))
      this.mount(this.trim, awaitProgram)
    }
    return chunks
  }

  private mount(group: THREE.Group, awaitProgram: boolean) {
    const layer = this.layer!
    group.userData.packId = this.source.packId
    group.userData.roomId = this.source.root.userData.roomId
    group.userData.buildingId = this.source.root.userData.buildingId
    layer.add(this.tracker.trackObject(group))
    const preparing = prepareArchitectureDetail(layer, group)
    if (!preparing) return
    if (!awaitProgram) {
      void preparing.catch(() => {})
      return
    }
    group.visible = false
    this.awaiting++
    void preparing.catch(() => {}).finally(() => {
      if (this.layer !== layer || this.tracker.isDisposed()) return
      this.awaiting--
      this.late++
      group.visible = true
    })
  }

  private *prepareChunk(courses: Courses): BuildSteps<CourseChunk> {
    const shape = this.shape()
    const matrices: THREE.Matrix4[] = [], samples: number[] = [], clipped: THREE.BufferGeometry[] = []
    const { tint } = tileDimensions(this.source.recipe)
    const tileColor = new THREE.Color(), inverse = new THREE.Matrix4()
    let last = false
    for (let i = 0; i < verticesPerBuildChunk; i++) {
      if (i && i % 12 === 0) yield
      const item = courses.candidates.next()
      if (item.done) {
        last = true
        break
      }
      const { matrix, tintSample, neighbours, clip } = item.value
      const bounds = matrixBox(this.scratchBox.copy(shape.near.boundingBox!).applyMatrix4(matrix))
      const own = clip.classify(bounds)
      if (own === 'outside') continue
      const adjacent = classifyTileAgainstNeighbours(bounds, neighbours)
      if (adjacent === 'cull') continue
      if (own === 'inside' && adjacent !== 'clip') {
        matrices.push(matrix)
        samples.push(tintSample)
        continue
      }
      let world = shape.near.clone().applyMatrix4(matrix)
      if (own === 'clip') {
        const cut = clip.clip(world)
        world.dispose()
        world = cut
      }
      if (adjacent === 'clip' && world.getAttribute('position').count) {
        const cut = clipRoofGeometryAgainstNeighbours(world, this.source.envelope, neighbours)
        if (cut !== world) world.dispose()
        world = cut
      }
      if (!world.getAttribute('position').count) {
        world.dispose()
        continue
      }
      if (world.index) {
        const triangles = world.toNonIndexed()
        world.dispose()
        world = triangles
      }
      paintClippedTile(world, inverse.copy(matrix).invert(), this.source.recipe.profile, tileShade(tintSample, tint, tileColor))
      clipped.push(world)
    }
    const data: CourseChunk = { last, clipped: clipped.length, matrices: new Float32Array(matrices.length * 16),
      colors: new Float32Array(matrices.length * 3) }
    matrices.forEach((matrix, index) => {
      matrix.toArray(data.matrices, index * 16)
      tileShade(samples[index], tint, tileColor).toArray(data.colors, index * 3)
    })
    courses.bytes += data.matrices.byteLength + data.colors.byteLength
    if (clipped.length) {
      const merged = mergeGeometries(clipped)
      clipped.forEach(geometry => geometry.dispose())
      if (merged) {
        const read = (name: string) => merged.getAttribute(name).array as Float32Array
        data.cut = { position: read('position'), normal: read('normal'), uv: read('uv'), color: read('color') }
        for (const array of Object.values(data.cut)) courses.bytes += array.byteLength
        merged.dispose()
      }
    }
    courses.chunks.push(data)
    return data
  }

  private mountChunk({ matrices, colors, cut, clipped }: CourseChunk, awaitProgram: boolean) {
    if (!matrices.length && !cut) return
    const group = new THREE.Group()
    const chunk: RoofChunk = { group, clipped }
    if (matrices.length) {
      const shape = this.shape()
      const geometry = this.lod === 2 ? shape.near : shape.medium
      const mesh = new THREE.InstancedMesh(geometry, this.material(geometry.hasAttribute('color')), matrices.length / 16)
      mesh.name = this.source.envelope.cone ? 'tower-fish-scale-tiles' : 'roof-tile-instances'
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(matrices, 16)
      mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3)
      mesh.computeBoundingSphere()
      mesh.receiveShadow = true
      chunk.tiles = mesh
      group.add(mesh)
      this.instances += mesh.count
    }
    if (cut) {
      const geometry = new THREE.BufferGeometry()
      for (const [name, array] of Object.entries(cut)) geometry.setAttribute(name, new THREE.BufferAttribute(array, name === 'uv' ? 2 : 3))
      const mesh = new THREE.Mesh(geometry, this.material(true))
      mesh.name = 'roof-tiles-cut'
      mesh.castShadow = mesh.receiveShadow = true
      group.add(mesh)
      chunk.cut = mesh
      this.clipped += chunk.clipped
    }
    group.traverse(node => { if (node instanceof THREE.Mesh) node.raycast = () => {} })
    this.chunks.push(chunk)
    this.setChunkTier(chunk)
    this.mount(group, awaitProgram)
  }

  release(): THREE.Group | undefined {
    const layer = this.layer
    if (!layer) return
    layer.removeFromParent()
    this.layer = this.trim = undefined
    this.chunks = []
    if (this.courses) this.cache.retain(this.source, this.courses)
    this.courses = undefined
    this.mountedChunks = 0
    this.instances = this.clipped = 0
    this.awaiting = this.late = 0
    this.done = false
    return layer
  }
}

function createRoofTrim(source: RoofTileSource, material: THREE.Material): THREE.Group {
  const { envelope, neighbours } = source
  const group = new THREE.Group()
  group.name = 'roof-tile-trim'
  const ridge: THREE.BufferGeometry[] = [], corbels: THREE.BufferGeometry[] = []
  const addTrim = (name: string, geometries: THREE.BufferGeometry[], material: THREE.Material) => {
    if (!geometries.length) return
    const merged = mergeGeometries(geometries)
    geometries.forEach(buffer => buffer.dispose())
    if (!merged) return
    const visible = clipRoofGeometryAgainstNeighbours(merged, envelope, neighbours)
    if (visible !== merged) merged.dispose()
    if (!visible.getAttribute('position').count) {
      visible.dispose()
      return
    }
    const mesh = new THREE.Mesh(visible, material)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    mesh.raycast = () => {}
    group.add(mesh)
  }
  for (const [[ax, ay, az], [bx, by, bz]] of envelope.ridgeSegments) {
    const a = new THREE.Vector3(ax, ay + .045, az), b = new THREE.Vector3(bx, by + .045, bz)
    const axis = b.clone().sub(a)
    const length = axis.length()
    const count = Math.ceil(length / .42)
    const turn = new THREE.Quaternion().setFromUnitVectors(up, axis.normalize())
    for (let i = 0; i < count; i++) {
      const p = a.clone().lerp(b, (i + .5) / count)
      if (!containsProjectedPoint([envelope.footprint, ...envelope.holes ?? []], p.x, p.z)) continue
      ridge.push(new THREE.CylinderGeometry(.14, .15, length / count + .018, 8, 1)
        .applyQuaternion(turn).translate(p.x, p.y, p.z))
    }
  }
  const exterior = envelope.footprint
  const footing = envelope.body?.polygon[0] ?? exterior
  for (const [i, a] of exterior.entries()) {
    const b = exterior[(i + 1) % exterior.length]
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (length < (envelope.cone ? .55 : 1.2)) continue
    const n = Math.ceil(length / 1.15)
    const rotation = -Math.atan2(b[1] - a[1], b[0] - a[0])
    for (let j = 0; j < n; j++) {
      const t = (j + .5) / n
      const x = THREE.MathUtils.lerp(a[0], b[0], t), z = THREE.MathUtils.lerp(a[1], b[1], t)
      const y = envelope.heightAt(x, z)
      if (y - envelope.baseY > .46 || neighbours.some(neighbour => roofHidesPoint(neighbour, x, y - .17, z))) continue
      const distance = footing.reduce((best, p, i) => {
        const q = footing[(i + 1) % footing.length], dx = q[0] - p[0], dz = q[1] - p[1]
        const t = THREE.MathUtils.clamp(((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1)
        return Math.min(best, Math.hypot(x - p[0] - t * dx, z - p[1] - t * dz))
      }, .8)
      const offset = Math.max(.055, distance * .55)
      corbels.push(new THREE.BoxGeometry(.12, .25, distance + .22).rotateX(.24).rotateY(rotation)
        .translate(x + Math.sin(rotation) * offset, y - .23, z + Math.cos(rotation) * offset))
    }
  }
  addTrim('roof-ridge-tiles', ridge, material)
  addTrim('roof-eave-brackets', corbels, source.trim)
  return group
}
