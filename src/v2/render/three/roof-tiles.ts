import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { PackRenderRecipe, RoofMaterialKind } from '@sceneweave/core'
import {
  classifyTileAgainstNeighbours, clipRoofGeometryAgainstNeighbours, containsProjectedPoint, isRoofDeckStyle,
  planeHeight, prepareRoofFootprintClip, roofHidesPoint, sampleRoofSurface,
  type PlanPolygon, type RoofEnvelope3D, type RoofPlane,
} from './roof-miter.js'
import type { PlanPoint, PlanRing } from './architecture.js'
import { prepareArchitectureDetail } from './architecture-details.js'
import type { EffectFrame } from './effect-frame.js'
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
type TileCandidate = { matrix: THREE.Matrix4; shade: number; clip: FootprintClip; neighbours: readonly RoofEnvelope3D[] }
type RoofChunk = {
  group: THREE.Group
  tiles?: THREE.InstancedMesh
  cut?: THREE.Mesh
  clipped: number
}

const precision = 1e6
const verticesPerBuildChunk = 192
const maxRoofTilesInViewport = 40_000
const maxViewportChunksPerFrame = 4
const maxUnusedRoofs = 8
const surfaceBiasM = .004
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

/** Closed tile shell. Normalized dimensions allow the same geometry on plane and tower courses. */
export function makeRoofTileGeometry(profile: RoofRecipe['profile'], detailed: boolean, scaleTile = false): THREE.BufferGeometry {
  const steps = detailed ? 4 : 2
  const rows = detailed ? 3 : 2
  const positions: number[] = [], uv: number[] = [], indices: number[] = []
  const surface = (x: number, z: number) => {
    const rise = Math.max(0, 1 - x * x * 4)
    const curvature = profile === 'plate' ? .14 : profile === 'slate' ? .24 : profile === 'shingle' ? .32 : profile === 'thatch' ? .58 : 1
    return .21 + rise * curvature + .2 * (1 - z)
  }
  const write = (i: number, j: number, top: boolean) => {
    const u = i / steps, v = j / (rows - 1)
    const x = u - .5
    const roundedTail = scaleTile ? .19 * Math.pow(Math.abs(x * 2), 2) : .025 * Math.pow(Math.abs(x * 2), 4)
    const z = v - .5 + roundedTail * (1 - v)
    const taper = scaleTile ? 1 - v * .25 : 1 - v * .035
    positions.push(x * taper, surface(x, v) - (top ? 0 : .24), z)
    uv.push(u, v)
  }
  for (const top of [true, false]) for (let j = 0; j < rows; j++) for (let i = 0; i <= steps; i++) write(i, j, top)
  const cols = steps + 1, layer = cols * rows
  for (let z = 0; z < rows - 1; z++) for (let x = 0; x < steps; x++) {
    const a = z * cols + x, b = a + 1, c = a + cols, d = c + 1
    indices.push(a, c, b, b, c, d, a + layer, b + layer, c + layer, b + layer, d + layer, c + layer)
  }
  const rim = [
    ...Array.from({ length: cols }, (_, i) => i),
    ...Array.from({ length: rows - 1 }, (_, i) => (i + 1) * cols + steps),
    ...Array.from({ length: steps }, (_, i) => layer - i - 2),
    ...Array.from({ length: rows - 2 }, (_, i) => (rows - i - 2) * cols),
  ]
  for (const [i, a] of rim.entries()) {
    const b = rim[(i + 1) % rim.length]
    indices.push(a, b, a + layer, b, b + layer, a + layer)
  }
  const result = new THREE.BufferGeometry()
  result.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  result.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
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

function tileShade(random: number, tint: number) {
  return Math.max(.2, 1 - (random * .8 + .1) * tint)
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
  const { width, course, arch, tint } = tileDimensions(recipe)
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
            shade: tileShade(hash(seed - facet, col, row), tint), clip, neighbours,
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
  const { width, course, arch, tint } = tileDimensions(recipe)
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
        shade: tileShade(random, tint), clip, neighbours,
      }
    }
    radius -= depth
  }
}

function matrixBox(box: THREE.Box3) {
  return { minX: box.min.x, maxX: box.max.x, minY: box.min.y, maxY: box.max.y, minZ: box.min.z, maxZ: box.max.z }
}

export class RoofTileLod {
  private readonly entries: TileRoof[] = []
  private readonly shapes = new Map<string, TileShape>()
  private readonly materials = new WeakMap<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>()
  private readonly frustum = new THREE.Frustum()
  private readonly projection = new THREE.Matrix4()
  private readonly center = new THREE.Vector3()
  private readonly cameraPosition = new THREE.Vector3()
  private readonly front = new THREE.Vector3()
  private readonly sphere = new THREE.Sphere()
  private revision = 0
  private tick = 0

  constructor(private readonly root: THREE.Group, private readonly tracker: ResourceTracker) {}

  add(source: RoofTileSource) {
    const { envelope } = source
    if (envelope.style === 'none' || isRoofDeckStyle(envelope.style) || envelope.footprint.length < 3) return
    this.entries.push(new TileRoof(source, this.tracker, () => this.shape(source), () => this.material(source)))
  }

  get active() { return this.entries.length > 0 }

  private material(source: RoofTileSource) {
    if (source.preserveMaps) return source.material
    let material = this.materials.get(source.material)
    if (!material) {
      material = roofTileMaterial(source)
      this.materials.set(source.material, material)
    }
    return material
  }

  private shape(source: RoofTileSource) {
    const scale = Boolean(source.envelope.cone)
    const key = `${source.recipe.profile ?? 'clay'}/${Number(scale)}`
    let shape = this.shapes.get(key)
    if (!shape) {
      shape = { near: makeRoofTileGeometry(source.recipe.profile, true, scale),
        medium: makeRoofTileGeometry(source.recipe.profile, false, scale) }
      this.shapes.set(key, shape)
    }
    return shape
  }

  update(camera: THREE.PerspectiveCamera, frame: EffectFrame): ArchitectureDetailMetrics {
    if (this.tracker.isDisposed()) return { tileInstances: 0, clippedTiles: 0, nearBuildings: 0, pending: false, revision: this.revision }
    this.tick++
    camera.updateWorldMatrix(true, false)
    this.cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    this.front.set(0, 0, -1).transformDirection(camera.matrixWorld)
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projection)
    const focal = frame.heightPx * camera.projectionMatrix.elements[5] * .5
    const exportAll = frame.purpose === 'export'
    const viewport = frame.purpose === 'viewport'
    let hits = 0, clipped = 0, pending = false
    let budget = viewport ? maxViewportChunksPerFrame : Infinity
    const nearBuildings = new Set<string>()
    const eligible: TileRoof[] = [], unused: TileRoof[] = []
    for (const roof of this.entries) {
      const root = roof.source.root
      root.updateWorldMatrix(true, false)
      this.sphere.copy(roof.bounds).applyMatrix4(root.matrixWorld)
      const distance = this.center.copy(this.sphere.center).sub(this.cameraPosition).dot(this.front)
      const visible = root.visible && (exportAll || this.frustum.intersectsSphere(this.sphere))
      const pixels = focal * roof.widthM / Math.max(camera.near, distance - this.sphere.radius * .38)
      const hi = frame.quality === 'high' ? 15 : 20
      const tier: Lod = !visible || (viewport && frame.fast) ? 0 : !viewport || pixels >= hi - (roof.lod === 2 ? 2 : 0) ? 2
        : pixels >= (roof.lod >= 1 ? 5 : 6.5) ? 1 : 0
      if (tier) {
        roof.lastUsed = this.tick
        roof.priority = pixels
        roof.requestedLod = tier
        eligible.push(roof)
      } else {
        if (roof.setTier(0)) this.revision++
        if (roof.built) unused.push(roof)
      }
    }
    eligible.sort((a, b) => b.priority - a.priority)
    for (const roof of eligible) {
      if (viewport && hits >= maxRoofTilesInViewport) {
        if (roof.setTier(0)) this.revision++
        if (roof.built) unused.push(roof)
        continue
      }
      if (roof.setTier(roof.requestedLod)) this.revision++
      if (!viewport && roof.revealPreparedForCapture()) this.revision++
      const hasBudget = !viewport || hits + roof.instances < maxRoofTilesInViewport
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
  private candidate?: Iterator<TileCandidate>
  private cutMaterial?: THREE.MeshStandardMaterial
  private readonly scratchBox = new THREE.Box3()

  constructor(
    readonly source: RoofTileSource, private readonly tracker: ResourceTracker,
    private readonly shape: () => TileShape, private readonly material: () => THREE.MeshStandardMaterial,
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
      chunk.tiles.geometry = this.lod === 2 ? shape.near : shape.medium
      this.tracker.trackGeometry(chunk.tiles.geometry)
      chunk.tiles.castShadow = this.lod === 2
    }
    if (chunk.cut) chunk.cut.visible = this.lod === 2
  }

  advance(budget: number, awaitProgram: boolean): number {
    if (!this.lod || budget <= 0 || this.done) return 0
    if (!this.layer) {
      this.layer = new THREE.Group()
      this.layer.name = 'roof-tile-courses'
      this.layer.userData.ignorePlacement = true
      this.source.root.add(this.layer)
      this.candidate = this.source.envelope.cone ? radialTiles(this.source) : planarTiles(this.source)
    }
    let chunks = 0
    while (!this.done && chunks < budget) {
      this.buildChunk(awaitProgram)
      chunks++
    }
    if (this.done && !this.trim) {
      this.trim = createRoofTrim(this.source, this.material())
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

  private buildChunk(awaitProgram: boolean) {
    const shape = this.shape()
    const matrices: THREE.Matrix4[] = [], shades: number[] = [], clipped: THREE.BufferGeometry[] = []
    for (let i = 0; i < verticesPerBuildChunk; i++) {
      const item = this.candidate!.next()
      if (item.done) {
        this.done = true
        this.candidate = undefined
        break
      }
      const { matrix, shade, neighbours, clip } = item.value
      const bounds = matrixBox(this.scratchBox.copy(shape.near.boundingBox!).applyMatrix4(matrix))
      const own = clip.classify(bounds)
      if (own === 'outside') continue
      const adjacent = classifyTileAgainstNeighbours(bounds, neighbours)
      if (adjacent === 'cull') continue
      if (own === 'inside' && adjacent !== 'clip') {
        matrices.push(matrix)
        shades.push(shade)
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
      const n = world.getAttribute('position').count
      const rgb = new Float32Array(n * 3)
      rgb.fill(shade)
      world.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
      clipped.push(world)
    }
    if (!matrices.length && !clipped.length) return
    const group = new THREE.Group()
    const chunk: RoofChunk = { group, clipped: clipped.length }
    if (matrices.length) {
      const mesh = new THREE.InstancedMesh(shape.near, this.material(), matrices.length)
      mesh.name = this.source.envelope.cone ? 'tower-fish-scale-tiles' : 'roof-tile-instances'
      const white = new THREE.Color()
      matrices.forEach((matrix, index) => {
        mesh.setMatrixAt(index, matrix)
        mesh.setColorAt(index, white.setScalar(shades[index]))
      })
      mesh.computeBoundingSphere()
      mesh.receiveShadow = true
      chunk.tiles = mesh
      group.add(mesh)
      this.instances += matrices.length
    }
    if (clipped.length) {
      const merged = mergeGeometries(clipped)
      clipped.forEach(geometry => geometry.dispose())
      if (merged) {
        if (!this.cutMaterial) {
          this.cutMaterial = this.material().clone()
          this.cutMaterial.vertexColors = true
        }
        const mesh = new THREE.Mesh(merged, this.cutMaterial)
        mesh.name = 'roof-tiles-cut'
        mesh.castShadow = mesh.receiveShadow = true
        group.add(mesh)
        chunk.cut = mesh
        this.clipped += chunk.clipped
      }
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
    this.candidate = this.cutMaterial = undefined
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
