import type * as Three from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { BuiltProp3D, BuiltPropLight, PropBuildContext, PropCategory, PropV2 } from '@sceneweave/core'
import { seededVariant } from './seeded-palette.js'
import { getDefaultFantasyPropTextures, type FantasyPropTextures, type PropSurfaceKind } from './prop-textures.js'

type Point = [number, number, number]
type Profile = [number, number][]
type Animator = NonNullable<BuiltProp3D<Three.Object3D>['animators']>[number]

const TAU = Math.PI * 2
const oak = ['#765138', '#986744', '#876045', '#ae7b50', '#966a49']
const endGrain = '#b48a5f'
const oakDark = '#533827'
const iron = '#3e3b38'
const ironEdge = '#62594f'
const bark = '#68503a'
const limestone = '#a89c82'
const limestoneLight = '#c2b499'
const limestoneShade = '#847a68'
const moss = '#687b4f'
const wax = '#efd5a0'
const linen = '#ded0ad'
const potClay = '#a75f47'
const copper = '#aa6d47'

const propSurfaces = new Map<string, PropSurfaceKind>([
  ...oak.map(color => [color, 'wood'] as const),
  [oakDark, 'wood'], [endGrain, 'wood'], [bark, 'wood'],
  [limestone, 'stone'], [limestoneLight, 'stone'], [limestoneShade, 'stone'], [moss, 'stone'],
  [linen, 'cloth'], [potClay, 'ceramic'], [wax, 'ceramic'],
])
const weatheringIndices = { clean: 0, 'lived-in': 1, weathered: 2, ruined: 3 } as const
const bumpStrengths = [0.75, 0.9, 1, 1.2] as const
const surfaceWeathering = {
  wood: { brightness: [1.015, 0.99, 0.965, 0.915], saturation: [0, 0.015, 0.035, 0.07], roughness: [0.86, 0.89, 0.92, 0.96] },
  stone: { brightness: [1.01, 0.995, 0.975, 0.94], saturation: [0, 0.01, 0.025, 0.05], roughness: [0.88, 0.9, 0.93, 0.96] },
  iron: { brightness: [1.025, 0.99, 0.955, 0.9], saturation: [0, 0, 0, 0], roughness: [0.48, 0.52, 0.57, 0.64] },
  cloth: { brightness: [1.01, 0.995, 0.97, 0.935], saturation: [0, 0, 0, 0], roughness: [0.86, 0.89, 0.93, 0.96] },
  ceramic: { brightness: [1.01, 1, 0.99, 0.97], saturation: [0, 0, 0, 0], roughness: [0.4, 0.43, 0.47, 0.54] },
} as const
const surfaceTileMeters = { wood: 0.85, stone: 1, iron: 0.65, cloth: 0.75, ceramic: 1 } as const

/** Project in metres after fitting. Only mutable copies of primitives are textured here. */
function projectSurfaceUvs(three: typeof Three, geometry: Three.BufferGeometry, transform: Three.Matrix4, tileMeters: number): void {
  const positions = geometry.getAttribute('position')
  const normals = geometry.getAttribute('normal')
  const uv = new Float32Array(positions.count * 2)
  const point = new three.Vector3(), normal = new three.Vector3()
  const normalMatrix = new three.Matrix3().getNormalMatrix(transform)
  for (let i = 0; i < positions.count; i++) {
    point.fromBufferAttribute(positions, i).applyMatrix4(transform)
    normal.fromBufferAttribute(normals, i).applyMatrix3(normalMatrix).normalize()
    const x = Math.abs(normal.x), y = Math.abs(normal.y), z = Math.abs(normal.z)
    const u = x >= y && x >= z ? point.z : point.x
    const v = y > x && y >= z ? point.z : point.y
    uv[i * 2] = u / tileMeters
    uv[i * 2 + 1] = v / tileMeters
  }
  geometry.setAttribute('uv', new three.BufferAttribute(uv, 2))
}

function geometryLayout(geometry: Three.BufferGeometry): string {
  return Object.keys(geometry.attributes).sort().map(name => {
    const attribute = geometry.getAttribute(name)
    return `${name}:${attribute.itemSize}:${attribute.array.constructor.name}:${attribute.normalized}`
  }).join('/')
}

interface LocalLight extends BuiltPropLight {
  offsetInMetres: boolean
}

function organicMaterial(three: typeof Three): Three.MeshStandardMaterial {
  return new three.MeshStandardMaterial({ vertexColors: true, flatShading: false, roughness: 0.93 })
}

// Keep only the unmodified CPU templates. Each sculpt edits its own vertex
// buffers when it bakes rotations, colour gradients and seed-dependent warps.
const primitiveTemplates = new WeakMap<object, Map<string, Three.BufferGeometry>>()
const lanternGlass = new WeakMap<Three.BufferGeometry, Three.MeshStandardMaterial>()

// Icosahedra have separate corners for the faces on either side of an edge.
// Warp each distinct point once, preserving the original face order, normals
// and UV seams. No live mesh or GPU buffer is shared between views.
interface OrganicTemplate {
  positions: Float32Array
  uv: Float32Array
  first: Uint16Array
}
const organicTemplates = new WeakMap<typeof Three, Map<number, OrganicTemplate>>()

function organicTemplate(three: typeof Three, detail: number) {
  let templates = organicTemplates.get(three)
  if (!templates) organicTemplates.set(three, templates = new Map())
  const cached = templates.get(detail)
  if (cached) return cached
  const shape = new three.IcosahedronGeometry(0.5, detail)
  const positions = shape.getAttribute('position').array as Float32Array
  const uv = shape.getAttribute('uv').array as Float32Array
  const first = new Uint16Array(positions.length / 3)
  const offsets = new Map<string, number>()
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const key = `${bits[i]}/${bits[i + 1]}/${bits[i + 2]}`
    const previous = offsets.get(key)
    if (previous === undefined) offsets.set(key, i)
    first[i / 3] = previous ?? i
  }
  const template = { positions, uv, first }
  templates.set(detail, template)
  return template
}

/** Prop recipes use proportions. The finished assembly is fitted to the physical dimensions once. */
class Sculpt {
  readonly body: Three.Group
  readonly segments: number
  readonly rand: () => number
  readonly lights: LocalLight[] = []
  readonly animators: Animator[] = []
  private readonly materials = new Map<string, Three.MeshStandardMaterial>()
  private sharedOrganicMaterial?: Three.MeshStandardMaterial
  private readonly primitives?: Map<string, Three.BufferGeometry>
  readonly weatheringLevel: NonNullable<PropBuildContext<Three.Texture>['weatheringLevel']>

  constructor(readonly three: typeof Three, context: PropBuildContext<Three.Texture>,
    private readonly propTextures: FantasyPropTextures, private readonly category: PropCategory, private readonly shareOrganic = false) {
    this.body = new three.Group()
    this.segments = context.quality === 'high' ? 16 : 12
    this.rand = context.rand
    this.weatheringLevel = context.weatheringLevel ?? 'weathered'
    if (context.resourceScope) {
      this.primitives = primitiveTemplates.get(context.resourceScope) ?? new Map()
      primitiveTemplates.set(context.resourceScope, this.primitives)
    }
  }

  /** Only pieces with no baked rotation, UV projection or vertex edits can use the template directly. */
  sharedPrimitive(key: string, create: () => Three.BufferGeometry): Three.BufferGeometry {
    if (!this.primitives) return create()
    let template = this.primitives.get(key)
    if (!template) {
      template = create()
      if (this.primitives.size >= 192) return template
      this.primitives.set(key, template)
    }
    return template
  }

  primitive(key: string, create: () => Three.BufferGeometry): Three.BufferGeometry {
    const shape = this.sharedPrimitive(key, create)
    return this.primitives?.get(key) === shape ? new this.three.BufferGeometry().copy(shape) : shape
  }

  material(color: string, metal = 0, surface?: PropSurfaceKind): Three.MeshStandardMaterial {
    surface ??= metal > 0.05 ? 'iron' : propSurfaces.get(color)
    const key = `${color}:${metal}:${surface ?? 'plain'}:${this.weatheringLevel}`
    let material = this.materials.get(key)
    if (!material) {
      const textures = surface && this.propTextures.get(this.three, surface)
      material = new this.three.MeshStandardMaterial({ color, roughness: metal ? 0.55 : 0.86, metalness: metal, ...textures })
      if (surface) {
        const age = weatheringIndices[this.weatheringLevel]
        const curve = surfaceWeathering[surface]
        material.color.offsetHSL(0, -curve.saturation[age], 0).multiplyScalar(curve.brightness[age])
        material.roughness = curve.roughness[age]
        if (textures) material.bumpScale = textures.bumpScale * bumpStrengths[age]
        material.userData.propSurface = surface
      }
      material.userData.propBaseColor = color
      material.userData.propMaterialKey = key
      this.materials.set(key, material)
    }
    return material
  }

  mesh(geometry: Three.BufferGeometry, surface: string | Three.Material, at: Point, casts = true): Three.Mesh {
    const material = typeof surface === 'string' ? this.material(surface) : surface
    const mesh = new this.three.Mesh(geometry, material)
    mesh.position.set(...at)
    mesh.castShadow = casts
    mesh.receiveShadow = true
    this.body.add(mesh)
    return mesh
  }

  box(size: Point, at: Point, surface: string | Three.Material, bevel = Math.min(...size) * 0.18): Three.Mesh {
    const geometry = bevel > 0.003
      ? this.primitive(`box/${size}/${bevel}`, () => new RoundedBoxGeometry(...size, 1, bevel))
      : new this.three.BoxGeometry(...size)
    return this.mesh(geometry, surface, at)
  }

  cylinder(top: number, bottom: number, height: number, at: Point, surface: string | Three.Material): Three.Mesh {
    return this.mesh(new this.three.CylinderGeometry(top, bottom, height, this.segments), surface, at)
  }

  vector(point: Point): Three.Vector3 {
    return new this.three.Vector3(...point)
  }

  beam(from: Point, to: Point, width: number, depth: number, color: string | Three.Material): Three.Mesh {
    const start = this.vector(from)
    const end = this.vector(to)
    const at = start.clone().lerp(end, 0.5)
    const mesh = this.box([width, start.distanceTo(end), depth], [at.x, at.y, at.z], color)
    mesh.quaternion.setFromUnitVectors(new this.three.Vector3(0, 1, 0), end.sub(start).normalize())
    return mesh
  }

  branch(from: Point, to: Point, base: number, tip: number, color: string | Three.Material): Three.Mesh {
    const start = this.vector(from)
    const end = this.vector(to)
    const at = start.clone().lerp(end, 0.5)
    const mesh = this.mesh(new this.three.CylinderGeometry(tip, base, start.distanceTo(end), 7), color, [at.x, at.y, at.z])
    mesh.quaternion.setFromUnitVectors(new this.three.Vector3(0, 1, 0), end.sub(start).normalize())
    return mesh
  }

  torus(radius: number, thickness: number, at: Point, surface: string | Three.Material, horizontal = true): Three.Mesh {
    const mesh = this.mesh(new this.three.TorusGeometry(radius, thickness, 6, this.segments), surface, at)
    if (horizontal) mesh.rotation.x = -Math.PI / 2
    return mesh
  }

  lathe(profile: Profile, at: Point, surface: string | Three.Material, segments = this.segments): Three.Mesh {
    const geometry = new this.three.LatheGeometry(profile.map(([x, y]) => new this.three.Vector2(x, y)), segments)
    return this.mesh(geometry, surface, at)
  }

  profile(points: Profile, depth: number, at: Point, surface: string | Three.Material, bevel = 0.009): Three.Mesh {
    const shape = new this.three.Shape(points.map(([x, y]) => new this.three.Vector2(x, y)))
    shape.closePath()
    const geometry = new this.three.ExtrudeGeometry(shape, {
      depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1,
    })
    geometry.translate(0, 0, -depth / 2)
    return this.mesh(geometry, surface, at)
  }

  slab(size: Point, at: Point, color: string, corner: number = 0.06, surface?: PropSurfaceKind): Three.Mesh {
    const [w, h, d] = size
    const x = w / 2
    const z = d / 2
    const cuts = Array.from({ length: 4 }, () => Math.min(w, d) * corner * (0.65 + this.rand() * 0.65))
    const mesh = this.profile([[-x, -z + cuts[0]], [-x + cuts[0], -z], [x - cuts[1], -z], [x, -z + cuts[1]],
      [x, z - cuts[2]], [x - cuts[2], z], [-x + cuts[3], z], [-x, z - cuts[3]]],
    h, at, surface ? this.material(color, 0, surface) : color, Math.min(h * 0.19, 0.018))
    mesh.rotation.x = -Math.PI / 2
    return mesh
  }

  cloth(points: Point[], faces: number[], material: Three.Material): Three.Mesh {
    const geometry = new this.three.BufferGeometry()
    geometry.setAttribute('position', new this.three.Float32BufferAttribute(points.flat(), 3))
    geometry.setIndex(faces)
    geometry.computeVertexNormals()
    projectSurfaceUvs(this.three, geometry, new this.three.Matrix4(), surfaceTileMeters.cloth)
    // The altar runner uses a separately constructed double-sided cloth material.
    if (this.category === 'stone-altar' && material instanceof this.three.MeshStandardMaterial
      && !material.transparent && !material.vertexColors && material.emissive.getHex() === 0) {
      const side = material.side
      material = this.material(`#${material.color.getHexString()}`, material.metalness, 'cloth')
      material.side = side
    }
    return this.mesh(geometry, material, [0, 0, 0])
  }

  cord(points: Point[], radius: number, color: string | Three.Material): Three.Mesh {
    const curve = new this.three.CatmullRomCurve3(points.map(point => this.vector(point)))
    return this.mesh(new this.three.TubeGeometry(curve, Math.max(8, points.length * 3), radius, 5, false), color, [0, 0, 0])
  }

  organic(size: Point, at: Point, color: string, topColor: string, detail = 0, warp = 0.16, softness = detail > 0 ? 0.53 : 0): Three.Mesh {
    const template = organicTemplate(this.three, detail)
    const geometry = new this.three.BufferGeometry()
    const vertices = new Float32Array(template.positions.length)
    const colors = new Float32Array(vertices.length)
    const phase = this.rand() * TAU
    const base = new this.three.Color(color)
    const top = new this.three.Color(topColor)
    const tint = base.clone()
    for (let i = 0; i < vertices.length; i += 3) {
      const first = template.first[i / 3]
      if (first !== i) {
        for (let k = 0; k < 3; k++) {
          vertices[i + k] = vertices[first + k]
          colors[i + k] = colors[first + k]
        }
        continue
      }
      const x = template.positions[i], y = template.positions[i + 1], z = template.positions[i + 2]
      const pattern = Math.sin(x * 17 + z * 13 + y * 9 + phase)
      const variation = 1 + pattern * warp + Math.cos(z * 15 - x * 7 + phase) * warp * 0.33
      vertices[i] = x * variation
      vertices[i + 1] = y * variation
      vertices[i + 2] = z * variation
      const amount = this.three.MathUtils.clamp(y * 1.12 + 0.51 + pattern * 0.14, 0, 1)
      tint.copy(base).lerp(top, amount).multiplyScalar(0.92 + 0.15 * (pattern + 1) / 2)
      tint.toArray(colors, i)
    }
    geometry.setAttribute('position', new this.three.BufferAttribute(vertices, 3))
    geometry.setAttribute('uv', new this.three.BufferAttribute(template.uv.slice(), 2))
    geometry.setAttribute('color', new this.three.BufferAttribute(colors, 3))
    geometry.computeVertexNormals()
    if (softness > 0) {
      const normals = geometry.getAttribute('normal')
      const radial = new this.three.Vector3()
      const normal = new this.three.Vector3()
      for (let i = 0; i < normals.count; i++) {
        radial.fromArray(vertices, i * 3).normalize()
        normal.fromBufferAttribute(normals, i).lerp(radial, softness).normalize()
        normals.setXYZ(i, normal.x, normal.y, normal.z)
      }
    }
    const material = this.shareOrganic ? (this.sharedOrganicMaterial ??= organicMaterial(this.three)) : organicMaterial(this.three)
    const mesh = this.mesh(geometry, material, at)
    mesh.scale.set(...size)
    mesh.rotation.y = phase
    return mesh
  }

  light(at: Point, color: string, intensity: number, distance: number, flicker: number, offsetInMetres = false): void {
    const [x, y, z] = at
    this.lights.push({ x, y, z, color, intensity, distance, flicker, offsetInMetres })
  }
}

// Views own their GPU resources independently. Sharing them across trackers would let one
// view's disposal invalidate another, so the cache dies with the mount that requested it.
const fixtureFrames = new WeakMap<object, Map<string, Three.Mesh[]>>()
const viewMeshes = new WeakMap<object, Map<string, Map<string, Three.Mesh>>>()
const propTextureIds = new WeakMap<FantasyPropTextures, number>()
let nextPropTextureId = 0
const viewTreeTemplates = new WeakMap<object, Map<string, Three.Group>>()

function contactShadow(s: Sculpt, width: number, depth: number, strength: number, cache?: Map<string, Three.Mesh>): Three.Mesh {
  const key = `shadow/${width}/${depth}/${strength}`
  const cached = cache?.get(key)
  if (cached) return cached.clone()
  const positions = [0, 0, 0]
  const colors = [1, 1, 1, strength]
  const indices = []
  const spokes = 24
  const rings = 6
  for (let ring = 1; ring <= rings; ring++) {
    const t = ring / rings
    const alpha = strength * (1 - t * t) ** 2.2
    for (let i = 0; i < spokes; i++) {
      const angle = TAU * i / spokes
      positions.push(Math.cos(angle) * t * width * 0.49, 0, -Math.sin(angle) * t * depth * 0.49)
      colors.push(1, 1, 1, alpha)
      const a = 1 + (ring - 1) * spokes + i
      const b = 1 + (ring - 1) * spokes + (i + 1) % spokes
      if (ring === 1) indices.push(0, a, b)
      else indices.push(a - spokes, a, b, a - spokes, b, b - spokes)
    }
  }
  const geometry = new s.three.BufferGeometry()
  geometry.setAttribute('position', new s.three.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new s.three.Float32BufferAttribute(colors, 4))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const material = new s.three.MeshBasicMaterial({
    color: '#2b211b', vertexColors: true, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
  })
  const mesh = new s.three.Mesh(geometry, material)
  mesh.position.y = 0.004
  mesh.castShadow = false
  mesh.receiveShadow = true
  mesh.userData.groundDecal = true
  cache?.set(key, mesh)
  return mesh
}

function planks(s: Sculpt, width: number, depth: number, y: number, thick: number, count: number, z = 0): void {
  for (let i = 0; i < count; i++) {
    const boardZ = z + depth * ((i + 0.5) / count - 0.5)
    const inset = s.rand() * 0.023
    s.box([width - inset, thick, depth / count - 0.004], [inset * (s.rand() - 0.5), y, boardZ], oak[i % oak.length])
    for (const x of [-width * 0.41, width * 0.41]) s.cylinder(0.009, 0.009, 0.003, [x, y + thick / 2, boardZ], oakDark)
  }
}

function ironBand(s: Sculpt, radius: number, width: number, y: number): void {
  s.lathe([[radius - 0.021, -width / 2], [radius, -width / 2], [radius + 0.011, -width * 0.32],
    [radius + 0.011, width * 0.36], [radius, width / 2], [radius - 0.021, width / 2]], [0, y, 0], s.material(iron, 0.42), s.segments * 3)
  s.box([0.081, width * 0.9, 0.008], [0, y, radius + 0.012], s.material(ironEdge, 0.42))
  for (const x of [-0.023, 0.023]) {
    const rivet = s.cylinder(0.008, 0.009, 0.008, [x, y, radius + 0.019], s.material('#887969', 0.43))
    rivet.rotation.x = Math.PI / 2
  }
}

function vessel(s: Sculpt, profile: Profile, at: Point, color: string, metalness = 0): Three.Mesh {
  return s.lathe(profile, at, s.material(color, metalness))
}

function water(s: Sculpt, radius: number, at: Point, color = '#62988e'): void {
  s.cylinder(radius, radius, 0.007, at, new s.three.MeshStandardMaterial({ color, roughness: 0.29, metalness: 0.12 }))
  for (const [x, z, w] of [[-0.09, -0.08, 0.12], [0.07, 0.07, 0.16], [-0.01, 0.18, 0.09]]) {
    s.cord([[at[0] + x - w / 2, at[1] + 0.005, at[2] + z], [at[0] + x, at[1] + 0.005, at[2] + z + 0.013],
      [at[0] + x + w / 2, at[1] + 0.005, at[2] + z]], 0.004, '#a9c3aa')
  }
}

function flame(s: Sculpt, at: Point, width: number, height: number, lean: number): void {
  const geometry = s.sharedPrimitive(`flame/${width}/${height}/${lean}`, () => {
    const geometry = new s.three.LatheGeometry([[0, 0], [width * 0.64, height * 0.13], [width, height * 0.37],
      [width * 0.63, height * 0.67], [width * 0.28, height * 0.85], [0, height]].map(([x, y]) => new s.three.Vector2(x, y)), 9)
    const positions = geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      const t = positions.getY(i) / height
      positions.setXYZ(i, positions.getX(i) + lean * t * t, positions.getY(i), positions.getZ(i) * (0.8 + t * 0.25))
    }
    geometry.computeVertexNormals()
    return geometry
  })
  const outer = new s.three.MeshStandardMaterial({ color: '#fba13f', emissive: '#ff6d25', emissiveIntensity: 1.22,
    transparent: true, opacity: 0.84, depthWrite: false, roughness: 0.58 })
  const inner = new s.three.MeshStandardMaterial({ color: '#fff3a3', emissive: '#ffb843', emissiveIntensity: 1.85,
    transparent: true, opacity: 0.93, depthWrite: false, roughness: 0.58 })
  // Only shape transforms, opacity and emission change in this animation.
  outer.userData.pulsing = inner.userData.pulsing = true
  const envelope = s.mesh(geometry, outer, at, false)
  const core = s.mesh(geometry, inner, [at[0] - lean * 0.12, at[1], at[2]], false)
  core.scale.set(0.49, 0.65, 0.49)
  envelope.renderOrder = 2
  core.renderOrder = 1
  const phase = s.rand() * TAU
  s.animators.push(elapsed => {
    const glow = Math.sin(elapsed * 8.1 + phase) * 0.61 + Math.sin(elapsed * 14.3 - phase) * 0.39
    outer.emissiveIntensity = 1.25 + glow * 0.25
    outer.opacity = 0.78 + glow * 0.095
    inner.emissiveIntensity = 1.86 + glow * 0.3
    core.scale.y = 0.64 + glow * 0.11
  })
}

function embers(s: Sculpt, center: Point, width: number, depth: number, count: number): void {
  const [x, y, z] = center
  const red = new s.three.MeshStandardMaterial({ color: '#8b3526', emissive: '#ef4919', emissiveIntensity: 0.7, roughness: 0.85 })
  const gold = new s.three.MeshStandardMaterial({ color: '#d06a32', emissive: '#ff692e', emissiveIntensity: 1.27, roughness: 0.82 })
  red.userData.pulsing = gold.userData.pulsing = true
  for (let i = 0; i < count; i++) {
    const angle = i * 2.399963 + s.rand() * 0.39
    const radius = Math.sqrt((i + 0.2) / count)
    const size = 0.043 + s.rand() * 0.048
    const shape = s.primitive('ember', () => new s.three.DodecahedronGeometry(1, 0))
    const coal = s.mesh(shape.scale(size, size, size), i % 4 === 0 ? gold : red,
      [x + Math.cos(angle) * radius * width, y + s.rand() * 0.032, z + Math.sin(angle) * radius * depth])
    coal.scale.y = 0.53
    coal.rotation.y = angle
  }
  const phase = s.rand() * TAU
  s.animators.push(elapsed => {
    const wave = Math.sin(elapsed * 4.1 + phase) * 0.67 + Math.sin(elapsed * 7.3 - phase) * 0.33
    red.emissiveIntensity = 0.7 + wave * 0.17
    gold.emissiveIntensity = 1.27 + wave * 0.24
  })
}

function trestle(s: Sculpt, watch: boolean): void {
  planks(s, 1, 1, 0.88, 0.12, 5)
  for (const x of [-0.34, 0.34]) {
    for (const side of [-1, 1]) {
      s.beam([x, 0.085, side * 0.34], [x, 0.82, side * 0.19], 0.095, 0.108, oak[1])
      s.box([0.17, 0.078, 0.19], [x, 0.05, side * 0.34], oak[2])
    }
    s.box([0.15, 0.095, 0.78], [x, 0.767, 0], oak[0])
    s.box([0.122, 0.115, 0.6], [x, 0.26, 0], oak[2])
    s.box([0.062, 0.16, 0.041], [x * 1.27, 0.282, 0], endGrain).rotation.z = -x * 0.33
  }
  s.box([0.92, 0.088, 0.091], [0, 0.273, 0], oak[0])
  if (!watch) return

  const paper = s.profile([[-0.28, 0.14], [-0.24, -0.18], [0.29, -0.17], [0.28, 0.09], [0.18, 0.15]], 0.012,
    [-0.09, 0.957, 0.035], '#ddc28a', 0.003)
  paper.rotation.x = -Math.PI / 2
  s.cord([[-0.28, 0.965, -0.018], [-0.21, 0.965, -0.037], [-0.09, 0.965, 0.038], [-0.03, 0.965, 0.09], [0.13, 0.965, 0.146]], 0.004, '#627b77')
  for (const [x, z] of [[-0.26, 0.12], [-0.2, 0.097], [-0.13, 0.132], [0.016, -0.033], [0.08, -0.025]]) {
    s.cylinder(0.008, 0.008, 0.002, [x, 0.965, z], '#815b41')
  }
  vessel(s, [[0, 0], [0.047, 0], [0.056, 0.03], [0.036, 0.066], [0.039, 0.078], [0.023, 0.078], [0.019, 0.043], [0, 0.043]],
    [0.29, 0.942, -0.14], '#393a40')
  s.beam([0.26, 0.955, 0.01], [0.36, 0.99, 0.19], 0.012, 0.009, '#867458')
}

function bench(s: Sculpt): void {
  planks(s, 1, 0.98, 0.894, 0.19, 3)
  for (const side of [-1, 1]) {
    const leg = s.profile([[-0.35, 0.015], [-0.15, 0.015], [-0.081, 0.11], [0.08, 0.11], [0.17, 0.015],
      [0.36, 0.015], [0.28, 0.68], [0.34, 0.82], [-0.33, 0.82], [-0.27, 0.68]], 0.12,
    [side * 0.33, 0, 0], oak[1])
    leg.rotation.set(0, Math.PI / 2, side * 0.135)
    s.box([0.22, 0.095, 0.79], [side * 0.34, 0.74, 0], oak[0])
  }
  s.box([0.77, 0.135, 0.23], [0, 0.333, 0], oak[2])
}

function stool(s: Sculpt): void {
  vessel(s, [[0, 0], [0.37, 0], [0.425, 0.037], [0.46, 0.087], [0.43, 0.158], [0.386, 0.181], [0, 0.184]], [0, 0.806, 0], oak[3])
  s.torus(0.372, 0.007, [0, 0.983, 0], oak[2])
  for (let i = 0; i < 3; i++) {
    const angle = i * TAU / 3 + 0.29
    const foot: Point = [Math.cos(angle) * 0.41, 0.043, Math.sin(angle) * 0.41]
    const knee: Point = [Math.cos(angle) * 0.295, 0.4, Math.sin(angle) * 0.295]
    const hip: Point = [Math.cos(angle) * 0.24, 0.823, Math.sin(angle) * 0.24]
    s.branch(foot, knee, 0.043, 0.067, oak[i])
    s.branch(knee, hip, 0.067, 0.076, oak[i])
    const next = angle + TAU / 3
    s.beam(knee, [Math.cos(next) * 0.295, 0.4, Math.sin(next) * 0.295], 0.045, 0.06, oakDark)
  }
}

function loaf(s: Sculpt, at: Point, scale: number): void {
  const [x, y, z] = at
  s.organic([0.34 * scale, 0.29 * scale, 0.48 * scale], at, '#a15c31', '#db9d52', 1, 0.07)
  for (const offset of [-0.095, 0, 0.095]) {
    s.cord([[x - 0.079 * scale, y + 0.122 * scale, z + (offset - 0.028) * scale],
      [x, y + 0.141 * scale, z + offset * scale], [x + 0.082 * scale, y + 0.117 * scale, z + (offset + 0.037) * scale]],
    0.0085 * scale, '#e8b878')
  }
}

function kitchenCounter(s: Sculpt): void {
  s.box([0.929, 0.731, 0.86], [0, 0.433, 0], oakDark)
  s.box([0.942, 0.098, 0.885], [0, 0.068, 0], oak[1])
  for (const x of [-0.31, 0, 0.31]) {
    s.box([0.281, 0.536, 0.028], [x, 0.398, 0.452], oak[2])
    s.box([0.237, 0.448, 0.031], [x, 0.39, 0.471], oak[0])
    s.box([0.192, 0.371, 0.023], [x, 0.39, 0.486], oak[1])
    const handle = s.torus(0.037, 0.008, [x, 0.54, 0.493], s.material(iron, 0.48), false)
    handle.scale.y = 0.67
  }
  for (const x of [-0.432, 0.432]) s.box([0.088, 0.747, 0.923], [x, 0.442, 0], oak[0])
  planks(s, 1.02, 1, 0.802, 0.107, 6)
  const basin: Profile = [[0, 0], [0.131, 0], [0.169, 0.033], [0.205, 0.111], [0.191, 0.125], [0.176, 0.116], [0.143, 0.05], [0, 0.033]]
  vessel(s, basin, [-0.24, 0.853, 0], copper, 0.52)
  s.torus(0.191, 0.009, [-0.24, 0.971, 0], s.material('#ba875d', 0.5))
  s.box([0.314, 0.032, 0.47], [0.239, 0.87, 0.064], endGrain).rotation.y = 0.12
  s.box([0.12, 0.029, 0.14], [0.245, 0.87, -0.18], endGrain)
  loaf(s, [0.225, 0.937, 0.095], 0.74)
}

function hearth(s: Sculpt, forge: boolean): void {
  const palette = ['#9b8a72', '#ad987a', '#8b7964', '#b09e84', '#a1947e']
  s.slab([0.98, 0.12, 0.95], [0, 0.065, 0], limestoneShade, 0.1)
  s.box([0.865, forge ? 0.38 : 0.64, 0.14], [0, forge ? 0.277 : 0.374, -0.365], '#675b52')
  s.box([0.61, 0.24, 0.036], [0, 0.315, -0.279], '#362c29')
  s.slab([0.72, 0.065, 0.72], [0, 0.147, 0.02], '#5a4b3e')
  for (const side of [-1, 1]) {
    for (let row = 0; row < 3; row++) {
      const x = side * (0.398 - row * 0.019)
      s.slab([0.223, 0.127, 0.775], [x, 0.187 + row * 0.137, 0.004], palette[(row + (side > 0 ? 2 : 0)) % palette.length], 0.13)
      s.slab([0.19, 0.128, 0.16], [x + side * (0.012 - s.rand() * 0.026), 0.187 + row * 0.137, 0.356], palette[(row + 1) % palette.length], 0.12)
    }
  }
  if (forge) {
    s.slab([0.96, 0.068, 0.119], [0, 0.421, -0.401], limestoneLight)
    s.box([0.164, 0.336, 0.182], [-0.34, 0.67, -0.31], limestoneShade)
    s.slab([0.226, 0.074, 0.221], [-0.34, 0.868, -0.31], limestone)
    s.cylinder(0.047, 0.047, 0.032, [-0.34, 0.916, -0.31], '#352e2b')
    s.beam([0.474, 0.45, 0.2], [0.465, 0.72, -0.26], 0.027, 0.024, s.material(iron, 0.45))
  } else {
    s.slab([1.03, 0.104, 0.938], [0, 0.541, 0.003], limestoneLight, 0.07)
    s.profile([[-0.49, 0.58], [-0.33, 0.64], [-0.238, 0.87], [0.24, 0.87], [0.35, 0.65], [0.49, 0.58]],
      0.45, [0, 0, -0.207], limestone)
    s.slab([0.559, 0.095, 0.515], [0, 0.912, -0.196], limestoneShade, 0.08)
    s.slab([0.611, 0.048, 0.543], [0, 0.976, -0.196], limestoneLight, 0.07)
    s.cylinder(0.143, 0.157, 0.024, [0.294, 0.61, 0.24], s.material(iron, 0.55))
    vessel(s, [[0, 0], [0.09, 0], [0.118, 0.039], [0.125, 0.142], [0.111, 0.154], [0.1, 0.141], [0.091, 0.044], [0, 0.03]],
      [0.291, 0.629, 0.231], copper, 0.51)
    s.lathe([[0, 0.07], [0.057, 0.057], [0.116, 0.025], [0.113, 0], [0, 0]], [0.291, 0.767, 0.231], s.material('#b67c52', 0.49))
    s.cylinder(0.025, 0.029, 0.03, [0.29, 0.851, 0.231], s.material(iron, 0.44))
  }
  const grate = s.material(iron, 0.4)
  for (const z of [-0.227, 0.263]) s.box([0.66, 0.029, 0.037], [0, 0.237, z], grate)
  for (let i = -3; i <= 3; i++) s.box([0.034, 0.033, 0.505], [i * 0.088, 0.242, 0.016], grate)
  embers(s, [0, 0.197, 0.044], 0.261, 0.225, 17)
  for (let i = -1; i <= 1; i++) flame(s, [i * 0.123, 0.234, 0.03 + i * 0.045], 0.050, 0.09 + s.rand() * 0.054, i * 0.028)
  if (forge) s.light([0, 0.49, 0.02], '#ff7835', 1.55, 5.5, 0.22)
  else s.light([0, 0.9, 0], '#ff8a3d', 2.2, 6.5, 0.22, true)
}

function bed(s: Sculpt): void {
  s.box([0.907, 0.193, 0.857], [0, 0.315, 0], oakDark)
  for (const x of [-0.441, 0.441]) {
    s.box([0.095, 0.185, 0.865], [x, 0.369, 0], oak[1])
    for (const z of [-0.421, 0.421]) {
      const tall = z < 0 ? 0.95 : 0.599
      s.box([0.101, tall, 0.1], [x, tall / 2, z], oak[0])
      s.organic([0.122, 0.113, 0.102], [x, tall, z], oak[1], endGrain, 1, 0.04)
    }
  }
  s.profile([[-0.42, 0.25], [-0.42, 0.746], [-0.33, 0.8], [-0.2, 0.905], [0, 0.949], [0.203, 0.896],
    [0.33, 0.79], [0.42, 0.749], [0.42, 0.25]], 0.077, [0, 0, -0.435], oak[1])
  s.profile([[-0.37, 0.48], [-0.37, 0.706], [-0.18, 0.828], [0, 0.861], [0.18, 0.826], [0.37, 0.705], [0.37, 0.48]],
    0.011, [0, 0, -0.386], oak[0])
  s.box([0.906, 0.287, 0.103], [0, 0.464, 0.423], oak[2])
  s.box([0.812, 0.149, 0.728], [0, 0.491, -0.003], '#c1aa76', 0.026)
  s.box([0.84, 0.128, 0.746], [0, 0.545, -0.004], linen, 0.029)
  s.box([0.867, 0.057, 0.505], [0, 0.615, 0.102], '#66744f', 0.015)
  s.box([0.876, 0.052, 0.092], [0, 0.641, -0.139], '#849064', 0.013)
  for (const x of [-0.425, 0.425]) {
    s.box([0.044, 0.141, 0.463], [x, 0.552, 0.106], '#58674a', 0.013)
    s.box([0.033, 0.019, 0.449], [x * 1.03, 0.503, 0.11], '#8b916a')
  }
  s.box([0.604, 0.144, 0.177], [0.013, 0.644, -0.272], '#f0e0b9', 0.055).rotation.y = 0.041
  s.box([0.62, 0.033, 0.181], [0.013, 0.622, -0.272], '#d7c49d', 0.015).rotation.y = 0.041
}

function barrel(s: Sculpt, open: boolean): void {
  const outline: Profile = [[0.34, 0.028], [0.374, 0.079], [0.428, 0.23], [0.473, 0.49], [0.438, 0.73], [0.374, 0.917], [0.358, 0.974]]
  const core: Profile = [[0, 0.026], ...outline.map(([radius, y]): [number, number] => [radius - 0.022, y]),
    [0.312, 0.977], [0.288, 0.91], [0.314, 0.652], [0, 0.65]]
  s.lathe(core, [0, 0, 0], oakDark)
  const staves = s.segments
  const points = outline.map(([x, y]) => new s.three.Vector2(x, y))
  for (let i = 0; i < staves; i++) {
    const angle = TAU * i / staves
    const gap = 0.017 + s.rand() * 0.009
    const geometry = new s.three.LatheGeometry(points, 2, angle, TAU / staves - gap)
    const mesh = s.mesh(geometry, oak[Math.floor(s.rand() * oak.length)], [0, (s.rand() - 0.5) * 0.013, 0])
    mesh.scale.set(0.985 + s.rand() * 0.017, 1, 0.985 + s.rand() * 0.017)
  }
  for (const [radius, y, width] of [[0.418, 0.132, 0.069], [0.482, 0.476, 0.059], [0.399, 0.901, 0.072]]) ironBand(s, radius, width, y)
  s.torus(0.343, 0.024, [0, 0.966, 0], open ? endGrain : oak[1])
  if (open) water(s, 0.326, [0, 0.883, 0], '#789b8d')
  else {
    s.cylinder(0.33, 0.33, 0.043, [0, 0.945, 0], endGrain)
    for (const x of [-0.17, 0, 0.17]) s.box([0.012, 0.004, x === 0 ? 0.63 : 0.545], [x, 0.968, 0], oakDark)
    s.box([0.53, 0.022, 0.106], [0, 0.974, -0.072], oak[2])
    s.cylinder(0.032, 0.039, 0.014, [0.134, 0.98, 0.088], oakDark)
  }
}

function crate(s: Sculpt): void {
  for (let i = 0; i < 5; i++) {
    const y = 0.104 + i * 0.183
    for (const side of [-1, 1]) {
      s.box([0.9, 0.18, 0.043], [0, y, side * 0.434], oak[i % oak.length])
      s.box([0.043, 0.18, 0.879], [side * 0.433, y, 0], oak[(i + 2) % oak.length])
    }
  }
  for (const side of [-1, 1]) {
    for (const x of [-0.423, 0.423]) s.box([0.093, 0.97, 0.094], [x, 0.494, side * 0.432], oak[0])
    for (const y of [0.064, 0.93]) {
      s.box([0.966, 0.087, 0.062], [0, y, side * 0.46], oak[2])
      s.box([0.063, 0.087, 0.916], [side * 0.455, y, 0], oak[3])
    }
    s.beam([-0.388, 0.147, side * 0.464], [0.39, 0.852, side * 0.464], 0.098, 0.033, oak[3])
    s.beam([-0.382, 0.856, side * 0.48], [0.382, 0.146, side * 0.48], 0.091, 0.032, oak[1])
    s.beam([side * 0.453, 0.157, -0.37], [side * 0.453, 0.835, 0.37], 0.061, 0.08, oak[1])
  }
  planks(s, 0.911, 0.89, 0.968, 0.053, 5)
}

function grainSack(s: Sculpt): void {
  s.organic([1.07, 0.79, 1.07], [0, 0.372, 0], '#8f7150', '#b69a6b', 2, 0.08)
  const neck = [[0, 0], [0.249, 0], [0.213, 0.109], [0.13, 0.178], [0.192, 0.251], [0.159, 0.281], [0.098, 0.252], [0, 0.193]] as Profile
  vessel(s, neck, [-0.032, 0.654, 0.018], '#b49667').rotation.z = 0.134
  for (const y of [0.793, 0.812, 0.83]) s.torus(0.137, 0.014, [-0.054, y, 0.019], '#725b3d').rotation.z = 0.083
  s.cord([[-0.066, 0.825, 0.149], [0.015, 0.788, 0.164], [0.063, 0.696, 0.293], [0.105, 0.654, 0.232]], 0.014, '#8b6c46')
  s.cord([[-0.065, 0.825, 0.149], [-0.126, 0.812, 0.195], [-0.173, 0.721, 0.209]], 0.012, '#95754b')
}

function cauldron(s: Sculpt): void {
  const metal = s.material(iron, 0.48)
  vessel(s, [[0, 0.09], [0.23, 0.09], [0.36, 0.18], [0.454, 0.39], [0.449, 0.56], [0.396, 0.722],
    [0.418, 0.755], [0.406, 0.786], [0.357, 0.785], [0.342, 0.705], [0.389, 0.527], [0.325, 0.256], [0, 0.181]],
  [0, 0.113, 0], iron, 0.48)
  for (let i = 0; i < 3; i++) {
    const angle = TAU * i / 3
    s.branch([0.321 * Math.cos(angle), 0.02, 0.321 * Math.sin(angle)], [0.251 * Math.cos(angle), 0.29, 0.251 * Math.sin(angle)], 0.055, 0.073, metal)
  }
  for (const side of [-1, 1]) {
    const handle = s.torus(0.104, 0.02, [side * 0.413, 0.708, 0], metal, false)
    handle.rotation.y = Math.PI / 2
    s.box([0.067, 0.082, 0.08], [side * 0.408, 0.783, 0], metal)
  }
  s.torus(0.391, 0.018, [0, 0.878, 0], s.material(ironEdge, 0.38))
  s.cylinder(0.37, 0.37, 0.017, [0, 0.781, 0], s.material('#9c6838'))
  for (let i = 0; i < 13; i++) {
    const angle = i * 2.4
    const radius = 0.278 * Math.sqrt(i / 13)
    s.organic([0.047, 0.017, 0.032], [radius * Math.cos(angle), 0.793, radius * Math.sin(angle)],
      i % 3 === 0 ? '#797849' : '#ba8046', '#dca660', 0, 0.15)
  }
}

function lantern(s: Sculpt, prop: PropV2): void {
  const frame = s.material(iron, 0.55)
  s.slab([0.96, 0.093, 0.96], [0, 0.055, 0], iron, 0.13)
  s.box([0.78, 0.085, 0.78], [0, 0.132, 0], frame)
  for (const x of [-0.339, 0.339]) {
    for (const z of [-0.339, 0.339]) {
      s.box([0.064, 0.555, 0.064], [x, 0.406, z], frame)
      s.box([0.075, 0.031, 0.079], [x, 0.185, z], s.material(ironEdge, 0.48))
    }
  }
  s.box([0.786, 0.055, 0.786], [0, 0.693, 0], frame)
  const crown = s.cylinder(0.235, 0.537, 0.116, [0, 0.766, 0], frame)
  // A turned pyramid cap meets the square frame through a low octagonal eave.
  s.box([0.825, 0.051, 0.823], [0, 0.719, 0], frame)
  crown.scale.set(0.84, 1, 0.84)
  s.box([0.348, 0.051, 0.344], [0, 0.841, 0], s.material(ironEdge, 0.45))
  s.torus(0.117, 0.022, [0, 0.955, 0], frame, false)
  lanternLight(s, prop)
}

function lanternLight(s: Sculpt, { glow }: PropV2): void {
  const panes = s.sharedPrimitive('lantern-glass', () => new RoundedBoxGeometry(0.647, 0.493, 0.647, 1, 0.029))
  let glass = lanternGlass.get(panes)
  if (!glass) {
    glass = new s.three.MeshStandardMaterial({ color: '#edaa51', emissive: '#ff9b36', emissiveIntensity: 0.4,
      transparent: true, opacity: 0.64, roughness: 0.33, depthWrite: false })
    lanternGlass.set(panes, glass)
  }
  s.mesh(panes, glass, [0, 0.408, 0], false)
  flame(s, [0, 0.168, 0], 0.095, 0.289, 0.049)
  s.light([0, 0.455, 0], glow?.color ?? '#ffae56', glow?.intensity ?? 0.68, glow ? glow.radiusMm / 1000 : 4.1, glow?.flicker ?? 0.09)
}

function streetLamp(s: Sculpt, { glow }: PropV2): void {
  const metal = s.material(iron, 0.55, 'iron')
  const wood = s.material(oakDark, 0, 'wood')
  s.slab([0.46, 0.18, 0.46], [0, 0.09, 0], limestoneShade, 0.12, 'stone')
  s.slab([0.36, 0.20, 0.36], [0, 0.27, 0], limestone, 0.12, 'stone')
  s.box([0.18, 2.18, 0.18], [0, 1.43, 0], wood)
  for (const y of [0.45, 1.22, 2.42]) s.box([0.215, 0.075, 0.215], [0, y, 0], metal)
  s.cord([[0, 2.51, 0], [0.07, 2.66, 0], [0.29, 2.72, 0], [0.49, 2.66, 0], [0.53, 2.55, 0]], 0.033, metal)
  s.beam([0.06, 2.17, 0], [0.40, 2.62, 0], 0.035, 0.035, metal)
  s.branch([0.53, 2.56, 0], [0.53, 2.43, 0], 0.02, 0.02, metal)
  const x = 0.53, bottom = 1.98, top = 2.43, radius = 0.165
  const lit = glow !== null
  const color = glow?.color ?? '#ffba73'
  const glass = new s.three.MeshStandardMaterial({ color: lit ? '#d99852' : '#343c3b',
    emissive: lit ? color : '#000000', emissiveIntensity: lit ? 0.48 : 0,
    transparent: true, opacity: 0.72, roughness: 0.35, depthWrite: false })
  s.mesh(new s.three.CylinderGeometry(radius * 0.91, radius * 0.91, top - bottom, 6), glass, [x, (bottom + top) / 2, 0], false)
  for (let i = 0; i < 6; i++) {
    const a = TAU * i / 6, b = TAU * (i + 1) / 6
    const px = x + Math.cos(a) * radius, pz = Math.sin(a) * radius
    s.branch([px, bottom, pz], [px, top, pz], 0.012, 0.012, metal)
    for (const y of [bottom, top]) s.beam([px, y, pz], [x + Math.cos(b) * radius, y, Math.sin(b) * radius], 0.025, 0.025, metal)
  }
  s.mesh(new s.three.CylinderGeometry(0.055, 0.19, 0.105, 6), metal, [x, 2.49, 0])
  s.mesh(new s.three.CylinderGeometry(0.17, 0.11, 0.07, 6), metal, [x, 1.95, 0])
  const wick = new s.three.MeshStandardMaterial({ color: lit ? '#ffdc9b' : '#51493d',
    emissive: lit ? color : '#000000', emissiveIntensity: lit ? 1 : 0 })
  s.cylinder(0.026, 0.035, 0.14, [x, 2.16, 0], wick)
  if (lit) s.light([x, 2.20, 0], color, glow?.intensity ?? 0.95, glow ? glow.radiusMm / 1000 : 6.5, glow?.flicker ?? 0.07)
}

function stoneWell(s: Sculpt): void {
  const stoneColors = [limestoneShade, limestone, limestoneLight, '#9b927e']
  for (let row = 0; row < 4; row++) for (let i = 0; i < 14; i++) {
    const angle = TAU * (i + (row % 2) * 0.5) / 14
    const mesh = s.box([0.215, 0.18, 0.14], [Math.cos(angle) * 0.51, 0.10 + row * 0.18, Math.sin(angle) * 0.51],
      s.material(stoneColors[(i + row) % stoneColors.length], 0, 'stone'), 0.018)
    mesh.rotation.y = -angle - Math.PI / 2
  }
  s.torus(0.50, 0.082, [0, 0.81, 0], s.material(limestoneLight, 0, 'stone'))
  for (const angle of [0.4, 2.5, 4.6]) {
    s.cord([[Math.cos(angle) * 0.48, 0.875, Math.sin(angle) * 0.48],
      [Math.cos(angle + 0.22) * 0.50, 0.88, Math.sin(angle + 0.22) * 0.50]], 0.015, s.material(moss, 0, 'stone'))
  }
  water(s, 0.415, [0, 0.46, 0], '#344c4a')
  for (const x of [-0.47, 0.47]) {
    s.box([0.12, 1.49, 0.13], [x, 1.27, 0], s.material(oakDark, 0, 'wood'))
    s.beam([x, 1.62, -0.48], [x, 2.11, 0], 0.075, 0.075, s.material(oak[1], 0, 'wood'))
    s.beam([x, 2.11, 0], [x, 1.62, 0.48], 0.075, 0.075, s.material(oak[1], 0, 'wood'))
  }
  for (const side of [-1, 1]) for (let i = 0; i < 5; i++) {
    const shingle = s.box([0.25, 0.055, 0.66], [-0.50 + i * 0.25, 1.86, side * 0.24], s.material(oak[(i + 1) % oak.length], 0, 'wood'))
    shingle.rotation.x = side * 0.79
  }
  const axle = s.cylinder(0.055, 0.055, 1.12, [0, 1.24, 0], s.material(oak[2], 0, 'wood'))
  axle.rotation.z = Math.PI / 2
  s.beam([0.56, 1.24, 0], [0.56, 1.47, 0], 0.04, 0.04, s.material(iron, 0.5, 'iron'))
  s.branch([0.56, 1.47, 0], [0.69, 1.47, 0], 0.04, 0.04, s.material(oak[1], 0, 'wood'))
  s.cord([[0, 1.25, 0], [0, 1.0, 0.02], [0, 0.66, 0.02]], 0.015, s.material('#806445', 0, 'cloth'))
  s.cylinder(0.115, 0.085, 0.18, [0, 0.58, 0.02], s.material(oak[2], 0, 'wood'))
  s.torus(0.108, 0.01, [0, 0.63, 0.02], s.material(iron, 0.45, 'iron'))
}

function handcart(s: Sculpt): void {
  const wood = s.material(oak[1], 0, 'wood'), darkWood = s.material(oakDark, 0, 'wood')
  const metal = s.material(iron, 0.5, 'iron')
  for (const z of [-0.46, 0.46]) {
    s.torus(0.32, 0.047, [0, 0.35, z], wood, false)
    s.torus(0.355, 0.015, [0, 0.35, z], metal, false)
    for (let i = 0; i < 8; i++) {
      const angle = TAU * i / 8
      s.beam([0, 0.35, z], [Math.cos(angle) * 0.31, 0.35 + Math.sin(angle) * 0.31, z], 0.04, 0.04, wood)
    }
    s.cylinder(0.075, 0.075, 0.13, [0, 0.35, z], darkWood).rotation.x = Math.PI / 2
  }
  for (let i = 0; i < 4; i++) s.box([1.02, 0.065, 0.19], [0, 0.51, -0.285 + i * 0.19], s.material(oak[i % oak.length], 0, 'wood'))
  for (const z of [-0.39, 0.39]) {
    for (const y of [0.63, 0.79]) s.box([1.07, 0.14, 0.055], [0, y, z], wood)
    s.beam([0.35, 0.43, z], [1.08, 0.30, z], 0.075, 0.075, darkWood)
  }
  for (const x of [-0.52, 0.52]) for (const y of [0.63, 0.79]) s.box([0.055, 0.14, 0.80], [x, y, 0], wood)
  for (const z of [-0.29, 0.29]) s.beam([0.45, 0.48, z], [0.50, 0.04, z], 0.075, 0.075, darkWood)
  const sack = s.box([0.39, 0.25, 0.35], [-0.18, 0.68, -0.13], s.material('#b49a70', 0, 'cloth'), 0.10)
  sack.rotation.z = 0.15
  s.box([0.32, 0.30, 0.31], [0.22, 0.69, 0.12], s.material(oak[3], 0, 'wood'), 0.018)
  s.beam([0.07, 0.57, 0.29], [0.36, 0.81, 0.29], 0.035, 0.025, darkWood)
}

function noticeBoard(s: Sculpt): void {
  const wood = s.material(oak[1], 0, 'wood'), darkWood = s.material(oakDark, 0, 'wood')
  for (const x of [-0.55, 0.55]) s.box([0.12, 1.94, 0.14], [x, 0.97, 0], darkWood)
  for (let i = 0; i < 4; i++) s.box([0.95, 0.23, 0.08], [0, 0.79 + i * 0.23, 0], s.material(oak[i % oak.length], 0, 'wood'))
  for (const side of [-1, 1]) for (let i = 0; i < 5; i++) {
    const tile = s.box([0.26, 0.045, 0.35], [-0.52 + i * 0.26, 1.90, side * 0.12], wood)
    tile.rotation.x = side * 0.53
  }
  const papers = [[-0.29, 1.36, 0.24, 0.31, -0.10], [0.02, 1.40, 0.23, 0.26, 0.06],
    [0.30, 1.31, 0.24, 0.34, -0.05], [-0.02, 1.02, 0.30, 0.24, 0.09]]
  for (const [x, y, width, height, angle] of papers) {
    s.box([width, height, 0.012], [x, y, 0.055], s.material('#dcc89c', 0, 'cloth'), 0.003).rotation.z = angle
    s.cylinder(0.012, 0.012, 0.01, [x, y + height * 0.36, 0.065], s.material(iron, 0.4, 'iron')).rotation.x = Math.PI / 2
    s.box([width * 0.48, 0.012, 0.004], [x, y + 0.03, 0.064], darkWood, 0).rotation.z = angle
  }
}

function woodenFence(s: Sculpt): void {
  const wood = s.material(oak[1], 0, 'wood')
  for (const [x, height] of [[-0.48, 0.96], [-0.16, 1.01], [0.17, 0.92], [0.48, 0.99]]) {
    const post = s.box([0.10, height, 0.13], [x, height / 2, 0], s.material(oak[Math.round((x + 0.5) * 3) % oak.length], 0, 'wood'))
    post.rotation.z = x * 0.035
  }
  for (const y of [0.30, 0.72]) s.box([1.08, 0.10, 0.10], [0, y, 0.065], wood)
  s.beam([-0.45, 0.24, 0.13], [0.45, 0.79, 0.13], 0.07, 0.055, s.material(oakDark, 0, 'wood'))
}

function hayBale(s: Sculpt): void {
  const bales = [[-0.35, 0.18, 0, '#b8934a'], [0.35, 0.18, 0.02, '#a07c39'], [0, 0.52, -0.04, '#c7a359']] as const
  const rope = s.material('#674727', 0, 'cloth')
  for (const [x, y, z, color] of bales) {
    s.box([0.64, 0.34, 0.55], [x, y, z], s.material(color, 0, 'cloth'), 0.065)
    for (const offset of [-0.18, 0.18]) s.cord([[x + offset, y - 0.17, z - 0.27], [x + offset, y + 0.17, z - 0.27],
      [x + offset, y + 0.17, z + 0.27], [x + offset, y - 0.17, z + 0.27], [x + offset, y - 0.17, z - 0.27]], 0.014, rope)
    for (const dz of [-0.16, 0, 0.16]) s.beam([x - 0.26, y + 0.172, z + dz], [x + 0.25, y + 0.172, z + dz + 0.03], 0.006, 0.006, '#d2b46d')
  }
}

function tableware(s: Sculpt): void {
  vessel(s, [[0, 0], [0.248, 0], [0.3, 0.07], [0.355, 0.16], [0.345, 0.225], [0.31, 0.219], [0.25, 0.108], [0, 0.091]],
    [-0.09, 0.02, -0.09], endGrain)
  loaf(s, [-0.103, 0.344, -0.096], 1.2)
  vessel(s, [[0, 0], [0.132, 0], [0.14, 0.093], [0.2, 0.248], [0.19, 0.293], [0.165, 0.297], [0.113, 0.103], [0, 0.062]],
    [-0.235, 0.029, 0.343], '#9d8771')
  s.torus(0.177, 0.009, [-0.235, 0.299, 0.343], '#654e41')
  vessel(s, [[0, 0], [0.136, 0], [0.157, 0.07], [0.146, 0.302], [0.158, 0.499], [0.143, 0.545],
    [0.119, 0.539], [0.122, 0.376], [0.106, 0.073], [0, 0.047]], [0.29, 0.017, 0.207], '#8c8b80', 0.5)
  const handle = s.torus(0.109, 0.025, [0.447, 0.296, 0.207], s.material('#817a6c', 0.48), false)
  handle.scale.y = 1.33
}

const marketPalettes = [
  { canopy: ['#9b5948', '#d6bb8d', '#a5634e'], produce: ['#9d5136', '#b57836', '#d0a257'] },
  { canopy: ['#357271', '#ebd7b1', '#477d7b'], produce: ['#678446', '#7a983e', '#c6cc5d'] },
  { canopy: ['#c69241', '#f3dfb1', '#b97c37'], produce: ['#874448', '#603750', '#b56b73'] },
]

function marketStall(s: Sculpt, prop: PropV2): void {
  const { canopy, produce } = marketPalettes[prop.modelSeed === undefined ? 0 : seededVariant(prop.modelSeed)]
  for (const side of [-1, 1]) {
    for (const z of [-0.39, 0.39]) {
      s.beam([side * 0.41, 0, z], [side * 0.408, 0.86 - z * 0.105, z], 0.059, 0.065, s.material(oak[0], 0, 'wood'))
      s.box([0.078, 0.08, 0.089], [side * 0.409, 0.066, z], oak[2])
    }
    s.beam([side * 0.409, 0.531, -0.38], [side * 0.407, 0.801, -0.14], 0.048, 0.049, oak[0])
  }
  planks(s, 0.94, 0.79, 0.471, 0.069, 5)
  s.box([0.88, 0.309, 0.041], [0, 0.282, 0.345], oak[2])
  s.box([0.9, 0.054, 0.11], [0, 0.185, 0.336], oak[0])
  for (const z of [-0.409, 0.427]) s.beam([-0.475, 0.852 - z * 0.105, z], [0.475, 0.852 - z * 0.105, z], 0.046, 0.041, oak[1])
  const cloth = canopy.map(color => {
    const material = s.material(color, 0, 'cloth')
    material.side = s.three.DoubleSide
    return material
  })
  for (let i = 0; i < 8; i++) {
    const left = -0.53 + i * 0.1325
    const right = left + 0.1325
    const center = (left + right) / 2
    const front = 0.829 + (s.rand() - 0.5) * 0.012
    const material = cloth[i % cloth.length]
    s.cloth([[left, 0.929, -0.482], [right, 0.929, -0.482], [left, 0.973, -0.12], [right, 0.973, -0.12],
      [left, 0.876, 0.456], [right, 0.876, 0.456], [left, front, 0.466], [center, front - 0.035, 0.472], [right, front, 0.466]],
    [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5, 4, 6, 7, 4, 7, 5, 5, 7, 8], material)
  }
  for (const x of [-0.249, 0.205]) {
    vessel(s, [[0, 0], [0.115, 0], [0.166, 0.092], [0.162, 0.131], [0.145, 0.13], [0.111, 0.048], [0, 0.044]],
      [x, 0.51, 0.12], '#917049')
    for (let i = 0; i < 5; i++) {
      const theta = i * TAU / 5
      s.organic([0.091, 0.1, 0.096], [x + 0.084 * Math.cos(theta), 0.618, 0.12 + 0.084 * Math.sin(theta)],
        i % 2 ? produce[0] : produce[1], produce[2], 1, 0.06)
    }
  }
}

function anvil(s: Sculpt): void {
  vessel(s, [[0, 0], [0.288, 0], [0.285, 0.1], [0.264, 0.291], [0.271, 0.427], [0.242, 0.452], [0, 0.452]],
    [0, 0, 0], bark)
  s.cylinder(0.243, 0.24, 0.019, [0, 0.449, 0], endGrain)
  for (let i = 0; i < 6; i++) {
    const angle = i * TAU / 6
    s.branch([Math.cos(angle) * 0.286, 0.047, Math.sin(angle) * 0.286],
      [Math.cos(angle + 0.12) * 0.266, 0.411, Math.sin(angle + 0.12) * 0.266], 0.016, 0.009, oakDark)
  }
  s.box([0.533, 0.105, 0.53], [0, 0.497, 0], s.material(iron, 0.55, 'iron'))
  const metal = s.material(iron, 0.57, 'iron')
  s.profile([[-0.26, 0.526], [-0.12, 0.61], [-0.11, 0.743], [-0.24, 0.8], [-0.25, 0.935],
    [0.25, 0.935], [0.25, 0.8], [0.124, 0.735], [0.138, 0.601], [0.265, 0.526]], 0.32, [0, 0, 0], metal, 0.022)
  s.profile([[-0.237, 0.827], [-0.425, 0.874], [-0.535, 0.944], [-0.19, 0.951]], 0.215, [0, 0, 0], metal, 0.013)
  s.box([0.65, 0.059, 0.375], [0.087, 0.951, 0], s.material('#77746e', 0.54), 0.018)
  s.box([0.065, 0.006, 0.066], [0.331, 0.983, 0.081], '#33302d')
}

function toolRack(s: Sculpt): void {
  for (const x of [-0.437, 0.437]) {
    s.box([0.084, 0.91, 0.087], [x, 0.46, -0.16], oak[0])
    s.box([0.151, 0.085, 0.62], [x, 0.045, 0.018], oak[2])
    s.beam([x, 0.077, 0.251], [x, 0.46, -0.155], 0.058, 0.059, oak[1])
  }
  s.box([0.972, 0.168, 0.063], [0, 0.858, -0.156], oak[2])
  s.box([0.931, 0.07, 0.074], [0, 0.321, -0.147], oak[0])
  const steel = s.material('#6d6861', 0.56)
  const wood = oak[1]
  s.beam([-0.31, 0.224, 0.087], [-0.275, 0.746, -0.019], 0.044, 0.052, wood)
  s.box([0.214, 0.107, 0.122], [-0.275, 0.741, -0.012], steel).rotation.z = -0.12
  s.beam([0.225, 0.48, 0.06], [0.26, 0.828, -0.028], 0.04, 0.047, wood)
  s.profile([[-0.089, 0.479], [-0.104, 0.355], [-0.039, 0.299], [0, 0.278], [0.067, 0.322], [0.114, 0.366], [0.083, 0.48]],
    0.039, [0.225, 0, 0.063], steel, 0.011)
  s.branch([-0.098, 0.795, 0.031], [0.046, 0.275, 0.084], 0.021, 0.019, steel)
  s.branch([0.074, 0.791, 0.035], [-0.067, 0.285, 0.086], 0.02, 0.019, steel)
  for (const x of [-0.285, -0.015, 0.267]) s.branch([x, 0.839, -0.132], [x, 0.832, 0.052], 0.023, 0.017, steel)
}

function roots(s: Sculpt, center: Point, color: string, extent = 0.26): void {
  for (let i = 0; i < 5; i++) {
    const angle = i * TAU / 5 + s.rand() * 0.49
    const length = extent * (0.7 + s.rand() * 0.36)
    s.branch([center[0], center[1] + 0.083, center[2]],
      [center[0] + Math.cos(angle) * length, center[1] + 0.013, center[2] + Math.sin(angle) * length], 0.067, 0.012, color)
  }
}

function pine(s: Sculpt): void {
  const lean = (s.rand() - 0.5) * 0.129
  const twist = s.rand() * TAU
  const hue = (s.rand() - 0.5) * 0.043
  const lightness = (s.rand() - 0.5) * 0.052
  s.branch([0, 0.018, 0], [lean * 0.5, 0.568, -0.025], 0.079, 0.044, '#77513b')
  s.branch([lean * 0.5, 0.568, -0.025], [lean, 0.935, -0.046], 0.043, 0.019, bark)
  roots(s, [0, 0, 0], '#77513b', 0.19)
  const green = new s.three.MeshStandardMaterial({ vertexColors: true, flatShading: false, roughness: 0.96 })
  const hues = [
    ['#2e543e', '#6a8d54'], ['#345c45', '#759754'], ['#3d6848', '#81a252'], ['#4c7350', '#8cae54'],
  ]
  for (let tier = 0; tier < 4; tier++) {
    const radius = 0.494 - tier * 0.097 + s.rand() * 0.016
    const height = 0.345 - tier * 0.016
    const y = 0.171 + tier * 0.186
    const phase = twist + tier * 0.89
    const profile: Profile = [[0, height * 0.11], [radius * 0.67, 0], [radius, height * 0.095],
      [radius * 0.81, height * 0.28], [radius * 0.64, height * 0.43], [radius * 0.48, height * 0.61],
      [radius * 0.23, height * 0.84], [0, height]]
    const geometry = new s.three.LatheGeometry(profile.map(point => new s.three.Vector2(...point)), s.segments + 2)
    const positions = geometry.getAttribute('position')
    const colors = []
    const shade = new s.three.Color(hues[tier][0]).offsetHSL(hue, 0, lightness)
    const lit = new s.three.Color(hues[tier][1]).offsetHSL(hue, 0, lightness)
    const tint = shade.clone()
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i)
      const h = positions.getY(i)
      const z = positions.getZ(i)
      const angle = Math.atan2(z, x)
      const t = h / height
      const ruffle = Math.sin(angle * 5 + phase) * 0.12 + Math.cos(angle * 8 - phase) * 0.095
      const scale = 1 + ruffle * (1.12 - t)
      const collar = Math.hypot(x, z) / radius
      positions.setXYZ(i, x * scale + lean * t * 0.45, h + ruffle * 0.17 * collar, z * scale - t * 0.02)
      const light = s.three.MathUtils.clamp(t * 0.86 + 0.12 + ruffle * 0.55 + Math.cos(angle - phase) * 0.1, 0, 1)
      tint.copy(shade).lerp(lit, light)
      colors.push(tint.r, tint.g, tint.b)
    }
    geometry.setAttribute('color', new s.three.Float32BufferAttribute(colors, 3))
    geometry.computeVertexNormals()
    // Smooth the duplicate vertices at the lathe seam after ruffling the profile.
    const normals = geometry.getAttribute('normal')
    const normal = new s.three.Vector3(), seam = new s.three.Vector3()
    for (let i = 0; i < profile.length; i++) {
      const last = normals.count - profile.length + i
      normal.fromBufferAttribute(normals, i).add(seam.fromBufferAttribute(normals, last)).normalize()
      normals.setXYZ(i, normal.x, normal.y, normal.z)
      normals.setXYZ(last, normal.x, normal.y, normal.z)
    }
    s.mesh(geometry, green, [lean * (tier + 1) / 4, y, -tier * 0.012]).userData.windCrown = true
  }
}

function deciduous(s: Sculpt, willow: boolean, varyColor = false): void {
  const lean = (willow ? 0.19 : 0.07) * (s.rand() + 0.44)
  const foot: Point = [-lean * 0.7, 0.017, 0.018]
  const fork: Point = [-lean * 0.13, 0.416, -0.029]
  const crown: Point = [lean * 0.7, 0.725, -0.021]
  const wood = willow ? '#746149' : '#6d503a'
  s.branch(foot, [-lean * 0.48, 0.23, 0.063], 0.115, 0.082, wood)
  // Overlap the angled cuts at both forks so the trunk stays closed in side light.
  s.branch([-lean * 0.48, 0.23, 0.063], fork, 0.085, 0.072, wood).scale.y = 1.36
  s.branch(fork, crown, 0.078, 0.037, wood)
  roots(s, foot, wood, 0.26)
  const rotation = s.rand() * TAU
  const greens = willow ? ['#41684a', '#6d8d56', '#9eb362'] : ['#2e543e', '#62864e', '#8cae54']
  if (varyColor) {
    const hue = (s.rand() - 0.5) * 0.13, saturation = (s.rand() - 0.5) * 0.13, lightness = (s.rand() - 0.5) * 0.09
    for (let i = 0; i < greens.length; i++) {
      greens[i] = '#' + new s.three.Color(greens[i]).offsetHSL(hue, saturation, lightness).getHexString()
    }
  }
  const foliage = (mesh: Three.Mesh) => { mesh.userData.windCrown = true }
  foliage(s.organic([0.58, 0.40, 0.59], [crown[0] - 0.03, 0.770, -0.025], greens[0], greens[2], 1, 0.16, 0.86))
  for (const [x, y, z] of [[-.12, .862, -.125], [.09, .894, .047], [.122, .82, .171]] as const) {
    const dx = Math.cos(rotation) * x - Math.sin(rotation) * z
    const dz = Math.sin(rotation) * x + Math.cos(rotation) * z
    foliage(s.organic([.32, .24, .35], [crown[0] * .82 + dx, y, crown[2] + dz], greens[1], greens[2], 1, .13, .79))
  }
  for (let i = 0; i < 7; i++) {
    const angle = rotation + i * TAU / 7
    const spread = 0.231 + s.rand() * 0.07
    const x = crown[0] * 0.52 + Math.cos(angle) * spread
    const z = Math.sin(angle) * spread
    const y = 0.663 + s.rand() * (willow ? 0.111 : 0.166)
    if (i % 2 === 0) s.branch(fork, [x, y, z], 0.046, 0.022, wood)
    const w = 0.36 + s.rand() * 0.162
    foliage(s.organic([w, 0.28 + s.rand() * 0.14, w * 1.07], [x, y, z], greens[0], greens[i % 3 === 0 ? 1 : 2], 1, 0.17, 0.84))
    if (willow) {
      const length = 0.29 + s.rand() * 0.19
      const drift = 0.083 + s.rand() * 0.061
      const end: Point = [x + Math.cos(angle) * drift, y - length, z + Math.sin(angle) * drift]
      s.branch([x, y + 0.04, z], end, 0.023, 0.007, greens[0])
      foliage(s.organic([0.18, length * 0.79, 0.171], [x + Math.cos(angle) * 0.076, y - length * 0.39, z + Math.sin(angle) * 0.076], greens[0], greens[1], 1, 0.16, 0.84))
      foliage(s.organic([0.106, length * 0.62, 0.112], [end[0] - 0.009, end[1] + length * 0.22, end[2]], greens[0], greens[2], 1, 0.16, 0.84))
    }
  }
  for (let i = 0; i < 3; i++) {
    const angle = rotation + (i + .5) * TAU / 3
    const spread = .28 + s.rand() * .04
    foliage(s.organic([.32, .28, .33], [crown[0] * .65 + Math.cos(angle) * spread,
      .77 + s.rand() * .075, crown[2] + Math.sin(angle) * spread], greens[1], greens[2], 1, .13, .86))
  }
}

function deadTree(s: Sculpt): void {
  const lean = (s.rand() - 0.37) * 0.16
  const grey = '#777166'
  const foot: Point = [0, 0.024, 0]
  const knee: Point = [lean - 0.08, 0.29, 0.027]
  const fork: Point = [lean + 0.04, 0.56, -0.033]
  const neck: Point = [lean + 0.124, 0.796, 0.031]
  const split: Point = [lean + 0.085, 1, -0.048]
  roots(s, foot, grey, 0.28)
  s.branch(foot, knee, 0.147, 0.105, grey)
  s.branch(knee, fork, 0.111, 0.079, '#847b6c')
  s.branch(fork, neck, 0.082, 0.053, grey)
  s.branch(neck, split, 0.058, 0.022, '#918777')
  const branches: [Point, Point, Point][] = [
    [knee, [-0.285, 0.51, 0.215], [-0.38, 0.793, 0.367]],
    [fork, [0.308, 0.672, -0.212], [0.433, 0.856, -0.314]],
    [fork, [-0.114, 0.702, -0.297], [-0.105, 0.922, -0.486]],
    [neck, [0.211, 0.826, 0.295], [0.36, 0.951, 0.43]],
  ]
  for (const [start, middle, end] of branches) {
    s.branch(start, middle, 0.061, 0.038, grey)
    s.branch(middle, end, 0.039, 0.011, '#8f8779')
    const joint = s.vector(middle).lerp(s.vector(end), 0.39)
    s.branch([joint.x, joint.y, joint.z], [joint.x * 0.92, joint.y + 0.164, joint.z * 1.18], 0.021, 0.006, '#918574')
  }
}

function shrub(s: Sculpt): void {
  for (let i = 0; i < 7; i++) {
    const angle = i * TAU / 7 + s.rand() * 0.45
    const x = Math.cos(angle) * (0.22 + s.rand() * 0.051)
    const z = Math.sin(angle) * (0.23 + s.rand() * 0.041)
    s.branch([x * 0.24, 0.02, z * 0.24], [x, 0.51, z], 0.03, 0.017, bark)
    s.organic([0.414 + s.rand() * 0.14, 0.56 + s.rand() * 0.24, 0.45], [x, 0.41 + s.rand() * 0.13, z],
      i % 2 ? '#2e543e' : '#406445', i % 3 === 0 ? '#8cae54' : '#739554', 1, 0.17, 0.85).userData.windCrown = true
  }
  s.organic([0.53, 0.73, 0.51], [-0.03, 0.59, -0.04], '#426b49', '#8cae54', 1, 0.16, 0.85).userData.windCrown = true
}

class Foliage {
  private readonly points: Float32Array
  private readonly colors: Float32Array
  private readonly facets: Uint16Array
  private readonly gradients = new Map<string, Float32Array>()
  private point = 0
  private face = 0

  constructor(private readonly s: Sculpt, ...strips: [count: number, rows: number][]) {
    const rows = strips.reduce((total, [count, length]) => total + count * length, 0)
    const quads = strips.reduce((total, [count, length]) => total + count * (length - 1), 0)
    this.points = new Float32Array(rows * 6)
    this.colors = new Float32Array(rows * 6)
    this.facets = new Uint16Array(quads * 6)
  }

  // The two sides of every blade in one palette share a colour ramp.
  private gradient(shadow: string, light: string, rows: number) {
    const key = shadow + light + rows
    const cached = this.gradients.get(key)
    if (cached) return cached
    const colors = new Float32Array(rows * 6)
    const darker = new this.s.three.Color(shadow)
    const lighter = new this.s.three.Color(light)
    const shade = darker.clone()
    for (let i = 0; i < rows; i++) {
      shade.copy(darker).lerp(lighter, i / (rows - 1)).toArray(colors, i * 6)
      shade.multiplyScalar(0.83).toArray(colors, i * 6 + 3)
    }
    this.gradients.set(key, colors)
    return colors
  }

  blade(points: Point[], widths: number[], angle: number, shadow: string, light: string): void {
    this.colors.set(this.gradient(shadow, light, points.length), this.point)
    const dx = Math.cos(angle)
    const dz = Math.sin(angle)
    for (let i = 0; i < points.length; i++) {
      const [x, y, z] = points[i]
      const w = widths[i]
      this.points[this.point++] = x - dx * w
      this.points[this.point++] = y
      this.points[this.point++] = z - dz * w
      this.points[this.point++] = x + dx * w
      this.points[this.point++] = y
      this.points[this.point++] = z + dz * w
      if (i > 0) {
        const a = this.point / 3 - 4
        this.facets[this.face++] = a
        this.facets[this.face++] = a + 1
        this.facets[this.face++] = a + 2
        this.facets[this.face++] = a + 1
        this.facets[this.face++] = a + 3
        this.facets[this.face++] = a + 2
      }
    }
  }

  add(): void {
    const three = this.s.three
    const geometry = new three.BufferGeometry()
    geometry.setAttribute('position', new three.BufferAttribute(this.points, 3))
    geometry.setAttribute('color', new three.BufferAttribute(this.colors, 3))
    geometry.setIndex(new three.BufferAttribute(this.facets, 1))
    geometry.computeVertexNormals()
    this.s.mesh(geometry, new three.MeshStandardMaterial({ vertexColors: true, side: three.DoubleSide, roughness: 0.98 }), [0, 0, 0])
  }
}

function fern(s: Sculpt): void {
  const fronds = 8, pairs = 7
  const leaves = new Foliage(s, [fronds, 7], [fronds * pairs * 2, 3])
  for (let i = 0; i < fronds; i++) {
    const angle = i * TAU / fronds + s.rand() * 0.37
    const height = 0.66 + s.rand() * 0.27
    const spread = 0.368 + s.rand() * 0.159
    const dx = Math.cos(angle)
    const dz = Math.sin(angle)
    const at = (t: number): Point => [dx * spread * t, Math.sin(t * 2.22) * height, dz * spread * t]
    leaves.blade(Array.from({ length: 7 }, (_, n) => at(n / 6)), [0.011, 0.013, 0.011, 0.009, 0.007, 0.004, 0],
      angle + Math.PI / 2, '#5f6942', '#b2af6d')
    for (let n = 0; n < pairs; n++) {
      const t = (n + 1.3) / 9
      const [x, y, z] = at(t)
      const length = (0.11 + Math.sin(t * Math.PI) * 0.127) * (1 - 0.5 * t)
      for (const side of [-1, 1]) {
        const a = angle + side * (1.08 - 0.33 * t)
        const vx = Math.cos(a) * length
        const vz = Math.sin(a) * length
        leaves.blade([[x, y, z], [x + vx * 0.4, y + 0.043, z + vz * 0.4], [x + vx, y + 0.057 - t * 0.031, z + vz]],
          [0.005, length * 0.14, 0], a + Math.PI / 2, '#3f6141', i % 3 ? '#819658' : '#a0a767')
      }
    }
  }
  leaves.add()
}

function grass(s: Sculpt, flowers: boolean): void {
  const greens = ['#648248', '#879554', '#809667', '#9e9d65']
  const count = s.segments * 2
  const stems = flowers ? 9 : 0
  const leaves = new Foliage(s, [count, 4], [stems, 3])
  for (let i = 0; i < count; i++) {
    const angle = i * 2.399963
    const r = Math.sqrt(i / count) * 0.361
    const x = Math.cos(angle) * r
    const z = Math.sin(angle) * r
    const h = 0.25 + s.rand() * 0.53 + 0.22 * (1 - r)
    const bend = 0.067 + s.rand() * 0.141
    const sway = angle + s.rand() - 0.5
    const dx = Math.cos(sway) * bend
    const dz = Math.sin(sway) * bend
    const w = 0.012 + s.rand() * 0.024
    leaves.blade([[x, 0, z], [x + dx * 0.14, h * 0.47, z + dz * 0.14], [x + dx * 0.56, h * 0.83, z + dz * 0.56], [x + dx, h, z + dz]],
      [w * 0.5, w, w * 0.62, 0], sway + Math.PI / 2, '#455b37', greens[i % greens.length])
  }
  if (flowers) {
    const petals = ['#f3e6cd', '#e4be63', '#b79bb5', '#e9dbc2']
    for (let i = 0; i < stems; i++) {
      const a = i * 2.399963
      const r = Math.sqrt(i / stems) * 0.374
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      const h = 0.43 + s.rand() * 0.56
      const bend = s.rand() * 0.11
      leaves.blade([[x, 0, z], [x + bend * 0.26, h * 0.53, z], [x + bend, h, z]], [0.009, 0.009, 0.005], a, '#526842', '#8c985c')
      for (let petal = 0; petal < 4; petal++) {
        const theta = petal * TAU / 4 + a
        const mesh = s.mesh(s.primitive('petal', () => new s.three.IcosahedronGeometry(0.023, 0)), petals[i % petals.length],
          [x + bend + 0.028 * Math.cos(theta), h, z + 0.027 * Math.sin(theta)])
        mesh.scale.y = 0.35
      }
      s.cylinder(0.019, 0.016, 0.014, [x + bend, h + 0.005, z], '#d9a54b')
    }
  }
  leaves.add()
}

function boulder(s: Sculpt, prop: PropV2): void {
  const tint = prop.tint ? new s.three.Color(prop.tint) : undefined
  const stone = (fallback: string, brightness: number) => tint ? '#' + tint.clone().multiplyScalar(brightness).getHexString() : fallback
  s.organic([1.07, 1.09, 0.98], [0, 0.454, 0.01], stone('#766f65', 0.65), stone('#87906a', 1.15), 1, 0.21, 0.17).rotation.z = (s.rand() - 0.5) * 0.4
  s.organic([0.584, 0.629, 0.664], [0.188, 0.359, 0.114], stone('#847c6c', 0.78), stone('#929175', 1.34), 1, 0.23, 0.15).rotation.x = 0.35
  s.organic([0.334, 0.222, 0.394], [-0.351, 0.082, 0.309], stone('#746e64', 0.58), stone('#8d8b76', 1.02), 0, 0.17)
}

function fallenLog(s: Sculpt): void {
  const axis: Point = [0.92, 0.39, -0.019]
  s.branch([-0.456, 0.334, 0.034], [axis[0] / 2, axis[1], axis[2]], 0.331, 0.273, bark)
  for (let i = 0; i < 10; i++) {
    const angle = i * TAU / 10
    const c = Math.cos(angle)
    const z = Math.sin(angle)
    const x = -0.43 + s.rand() * 0.061
    s.cord([[x, 0.334 + c * 0.323, 0.034 + z * 0.323],
      [-0.081, 0.365 + c * 0.304, z * 0.304], [0.429, 0.39 + c * 0.264, -0.019 + z * 0.267]],
    0.017 + s.rand() * 0.015, i % 3 ? '#806148' : oakDark)
  }
  for (const [x, y, z, radius] of [[-0.463, 0.335, 0.034, 0.294], [0.464, 0.39, -0.019, 0.239]]) {
    const disc = s.cylinder(radius, radius, 0.027, [x, y, z], endGrain)
    disc.rotation.z = Math.PI / 2
    for (const factor of [0.24, 0.48, 0.7, 0.89]) {
      const ring = s.torus(radius * factor, 0.009 + factor * 0.004, [x * 1.034, y - 0.012, z + 0.011], '#8f6043', false)
      ring.rotation.y = Math.PI / 2
      ring.scale.y = 0.94 + s.rand() * 0.09
    }
  }
  s.organic([0.487, 0.18, 0.319], [-0.14, 0.623, 0.031], '#556644', '#899467', 1, 0.17)
  s.organic([0.28, 0.15, 0.21], [0.25, 0.634, 0.092], '#5b6d47', moss, 1, 0.19)
  s.branch([0.151, 0.561, -0.125], [0.251, 0.907, -0.205], 0.103, 0.065, bark)
  s.branch([0.247, 0.894, -0.202], [0.253, 0.93, -0.212], 0.065, 0.057, endGrain)
  s.branch([-0.228, 0.554, 0.2], [-0.31, 0.72, 0.325], 0.076, 0.052, '#826347')
}

function tent(s: Sculpt): void {
  const canvas = ['#bca77e', '#c8b48d', '#ad976f'].map(color => {
    const material = s.material(color, 0, 'cloth')
    material.side = s.three.DoubleSide
    return material
  })
  const dark = s.material('#514333', 0, 'cloth')
  dark.side = s.three.DoubleSide
  for (const side of [-1, 1]) {
    s.cloth([[0, 0.948, -0.371], [0, 0.999, 0.012], [0, 0.951, 0.404], [side * 0.271, 0.414, -0.392],
      [side * 0.258, 0.428, 0.004], [side * 0.273, 0.396, 0.423], [side * 0.512, 0.029, -0.425],
      [side * 0.491, 0.04, 0.009], [side * 0.523, 0.016, 0.46]],
    [0, 1, 3, 1, 4, 3, 1, 2, 4, 2, 5, 4, 3, 4, 6, 4, 7, 6, 4, 5, 7, 5, 8, 7], canvas[side > 0 ? 0 : 1])
    s.cloth([[0, 0.949, 0.411], [side * 0.517, 0.022, 0.46], [side * 0.397, 0.039, 0.48],
      [side * 0.274, 0.36, 0.466], [side * 0.173, 0.558, 0.432], [side * 0.249, 0.388, 0.501]],
    [0, 1, 3, 0, 3, 4, 3, 1, 2, 3, 2, 5, 3, 5, 4], canvas[2])
    for (const z of [-0.435, 0.438]) {
      const anchor: Point = [side * 0.617, 0.032, z * 1.089]
      s.branch([anchor[0], 0.009, anchor[2]], [anchor[0] + side * 0.018, 0.084, anchor[2] + 0.013], 0.019, 0.015, oak[1])
      s.cord([[side * 0.412, 0.214, z * 0.94], [side * 0.523, 0.11, z * 1.01], anchor], 0.009, '#a18a64')
    }
  }
  s.cloth([[-0.498, 0.025, -0.4], [0.5, 0.027, -0.396], [0, 0.945, -0.371]], [0, 1, 2], dark)
  s.cloth([[-0.471, 0.014, -0.371], [0.469, 0.014, -0.371], [0.44, 0.014, 0.392], [-0.439, 0.014, 0.392]], [0, 1, 2, 0, 2, 3], dark)
  s.branch([0, 0.956, -0.431], [0, 0.953, 0.488], 0.03, 0.033, s.material(oak[1], 0, 'wood'))
  for (const z of [-0.386, 0.406]) s.branch([0, 0.018, z], [0, 0.934, z], 0.027, 0.023, s.material(oakDark, 0, 'wood'))
}

function campfire(s: Sculpt): void {
  const count = 9 + Math.floor(s.rand() * 3)
  for (let i = 0; i < count; i++) {
    const theta = i * TAU / count + s.rand() * 0.21
    const wobble = -0.018 + s.rand() * 0.044
    s.organic([0.252 + s.rand() * 0.094, 0.179 + s.rand() * 0.078, 0.248],
      [(0.397 + wobble) * Math.cos(theta), 0.102, (0.397 + wobble) * Math.sin(theta)],
      i % 2 ? '#74665a' : '#827669', i % 3 ? '#a69985' : '#908e73', 1, 0.17)
  }
  s.cylinder(0.343, 0.306, 0.044, [0, 0.036, 0], '#554238')
  for (const [x, z, y] of [[0.234, 0.218, 0.12], [0.248, -0.201, 0.192]]) {
    s.branch([-x, y - 0.023, -z], [x, y + 0.03, z], 0.067, 0.062, '#493528')
    s.branch([x * 0.94, y + 0.024, z * 0.94], [x * 1.045, y + 0.033, z * 1.045], 0.061, 0.053, '#89664a')
  }
  embers(s, [0, 0.143, 0], 0.259, 0.259, 21)
  flame(s, [-0.093, 0.169, 0.052], 0.135, 0.55, -0.083)
  flame(s, [0.035, 0.194, -0.032], 0.145, 0.79, 0.112)
  flame(s, [0.131, 0.175, 0.097], 0.097, 0.43, 0.035)
  flame(s, [-0.136, 0.184, -0.043], 0.084, 0.4, -0.057)
  s.light([0, 0.39, 0], '#ff7b2e', 1.85, 6.5, 0.28)
}

function scrollEnd(s: Sculpt, x: number, y: number, z: number, radius: number, color: string): void {
  const spiral = Array.from({ length: 13 }, (_, i): Point => {
    const a = i / 12 * TAU * 1.43
    const r = radius * (0.16 + i / 12 * 0.72)
    return [x, y + Math.cos(a) * r, z + Math.sin(a) * r]
  })
  s.cord(spiral, radius * 0.046, color)
}

function bedroll(s: Sculpt): void {
  const cylinder = s.cylinder(0.431, 0.454, 0.862, [0, 0.442, 0], '#747b54')
  cylinder.rotation.z = Math.PI / 2
  for (const x of [-0.439, 0.439]) {
    const dome = s.organic([0.124, 0.881, 0.89], [x, 0.437, 0], '#6e7151', '#a2a276', 2, 0.05)
    dome.rotation.y = 0
    scrollEnd(s, x * 1.15, 0.438, 0, 0.438, '#575f45')
  }
  for (const x of [-0.276, 0.276]) {
    const strap = s.lathe([[0.423, -0.027], [0.459, -0.027], [0.465, -0.019], [0.465, 0.022], [0.425, 0.027]],
      [x, 0.445, 0], oakDark)
    strap.rotation.z = Math.PI / 2
    s.box([0.081, 0.047, 0.072], [x, 0.903, -0.067], s.material('#a48254', 0.42))
  }
}

function trailSign(s: Sculpt): void {
  s.beam([-0.088, 0.014, -0.016], [-0.063, 0.965, -0.039], 0.107, 0.17, oak[1])
  s.slab([0.24, 0.092, 0.236], [-0.087, 0.054, -0.015], limestoneShade)
  const sign: Profile = [[-0.473, -0.08], [-0.447, 0.084], [0.295, 0.101], [0.475, -0.004], [0.31, -0.107]]
  const upper = s.profile(sign, 0.142, [0.026, 0.797, 0.077], oak[3])
  upper.rotation.z = 0.098
  const lower = s.profile(sign.map(([x, y]) => [-x * 0.88, y]), 0.139, [-0.03, 0.537, 0.11], oak[2])
  lower.rotation.y = -0.24
  lower.rotation.z = -0.1
  for (const [x, y, z] of [[-0.088, 0.79, 0.163], [0.022, 0.8, 0.163], [-0.095, 0.549, 0.211], [0.013, 0.536, 0.213]]) {
    s.cylinder(0.014, 0.016, 0.012, [x, y, z], iron).rotation.x = Math.PI / 2
  }
  s.box([0.24, 0.017, 0.011], [0.206, 0.82, 0.158], '#b4966f').rotation.z = 0.099
  s.box([0.19, 0.016, 0.011], [-0.206, 0.551, 0.147], '#a78862').rotation.z = -0.091
}

function rucksack(s: Sculpt): void {
  s.box([0.783, 0.701, 0.655], [0, 0.389, 0], '#817755', 0.133)
  s.box([0.737, 0.209, 0.539], [0, 0.704, 0.019], '#9a8a63', 0.077)
  s.box([0.547, 0.343, 0.149], [0, 0.388, 0.313], '#9e8961', 0.051)
  s.box([0.57, 0.084, 0.177], [0, 0.542, 0.311], '#66533b', 0.026)
  const roll = s.cylinder(0.163, 0.163, 0.97, [0, 0.842, -0.111], '#62714f')
  roll.rotation.z = Math.PI / 2
  for (const x of [-0.248, 0.248]) {
    s.cord([[x, 0.207, 0.343], [x, 0.634, 0.32], [x, 0.848, 0.094], [x, 0.994, -0.111], [x, 0.738, -0.264]], 0.04, '#725236')
    s.cord([[x, 0.693, -0.107], [x, 0.528, -0.44], [x, 0.225, -0.413], [x, 0.138, -0.236]], 0.051, '#66513a')
    s.box([0.121, 0.088, 0.038], [x, 0.441, 0.386], s.material('#9e7d55', 0.4), 0.011)
  }
}

function mapRoll(s: Sculpt): void {
  const paper = s.cylinder(0.357, 0.354, 0.974, [0, 0.421, 0], '#dbc192')
  paper.rotation.z = Math.PI / 2
  for (const x of [-0.491, 0.491]) scrollEnd(s, x, 0.421, 0, 0.349, '#a28760')
  const tail = new s.three.MeshStandardMaterial({ color: '#e4c99c', side: s.three.DoubleSide, roughness: 1 })
  s.cloth([[-0.458, 0.423, 0.354], [0.464, 0.415, 0.357], [-0.447, 0.214, 0.491], [0.481, 0.198, 0.477],
    [-0.411, 0.08, 0.625], [0.439, 0.107, 0.593]], [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4], tail)
  for (const x of [-0.112, -0.079]) s.torus(0.361, 0.018, [x, 0.427, 0], '#8c5a3d', false).rotation.y = Math.PI / 2
  s.cord([[-0.096, 0.771, 0.044], [0.032, 0.811, 0.138], [0.116, 0.72, 0.187], [0.163, 0.585, 0.189]], 0.019, '#925f3f')
}

function bridgeRail(s: Sculpt): void {
  for (const x of [-0.453, 0, 0.453]) {
    s.box([0.097, 0.957, 0.706], [x, 0.473, 0], oak[0])
    s.box([0.136, 0.091, 0.99], [x, 0.063, 0], oak[2])
    s.slab([0.132, 0.065, 0.86], [x, 0.957, 0], oak[3], 0.11)
    for (const y of [0.402, 0.797]) s.box([0.039, 0.047, 0.048], [x, y, 0.376], ironEdge)
  }
  s.box([1.004, 0.122, 0.427], [0, 0.797, 0.041], oak[1])
  s.box([0.998, 0.104, 0.346], [0, 0.396, 0.051], oak[2])
}

function sarcophagus(s: Sculpt): void {
  s.slab([1.03, 0.105, 1.02], [0, 0.066, 0], limestoneShade, 0.089)
  s.slab([0.963, 0.101, 0.957], [0, 0.163, 0], limestone, 0.092)
  s.slab([0.902, 0.468, 0.885], [0, 0.445, 0], '#928873', 0.115)
  for (const side of [-1, 1]) {
    for (const x of [-0.331, 0.331]) s.box([0.127, 0.426, 0.047], [x, 0.445, side * 0.45], limestone)
    for (const y of [0.249, 0.624]) {
      s.box([0.803, 0.064, 0.052], [0, y, side * 0.446], limestoneLight)
      s.box([0.049, 0.058, 0.812], [side * 0.455, y, 0], limestone)
    }
    s.box([0.48, 0.257, 0.019], [0, 0.444, side * 0.462], '#7e7465')
    s.box([0.443, 0.213, 0.022], [0, 0.444, side * 0.472], '#9d927c')
    s.box([0.021, 0.225, 0.601], [side * 0.463, 0.439, 0], '#7f7767')
    s.box([0.022, 0.167, 0.539], [side * 0.474, 0.439, 0], '#a39881')
  }
  s.slab([0.979, 0.105, 0.965], [0, 0.711, 0], limestoneShade, 0.13)
  s.profile([[-0.492, 0.737], [-0.436, 0.815], [-0.093, 0.943], [0.1, 0.943], [0.42, 0.821], [0.495, 0.747]],
    0.907, [0, 0, 0], limestoneLight, 0.022)
  s.box([0.088, 0.039, 0.669], [0.004, 0.964, 0.005], '#a19883', 0.011)
  s.box([0.273, 0.023, 0.061], [0.005, 0.951, -0.142], '#aea38a', 0.009)
  s.cord([[0.367, 0.837, 0.393], [0.298, 0.875, 0.334], [0.328, 0.858, 0.276], [0.264, 0.887, 0.231]], 0.0055, '#8f8270')
}

function graveSlab(s: Sculpt): void {
  s.slab([0.93, 0.303, 0.9], [0, 0.174, 0], limestoneShade, 0.11)
  s.slab([0.991, 0.45, 0.991], [0, 0.552, 0], limestone, 0.113)
  s.slab([0.857, 0.141, 0.863], [0.01, 0.816, -0.009], '#bab096', 0.1)
  s.slab([0.697, 0.029, 0.698], [0.009, 0.892, -0.004], '#98917f', 0.1)
  s.box([0.095, 0.021, 0.459], [0.005, 0.916, -0.044], '#c1b79c')
  s.box([0.282, 0.022, 0.065], [0.005, 0.917, -0.123], '#c1b79c')
  for (const [x, z, scale] of [[-0.279, 0.344, 1], [0.29, -0.271, 0.68], [-0.315, -0.363, 0.78]]) {
    const lichen = s.organic([0.225 * scale, 0.04, 0.182 * scale], [x, 0.891, z], '#7b7b60', '#969375', 0, 0.27)
    lichen.rotation.y += scale
  }
  s.cord([[0.421, 0.894, 0.306], [0.325, 0.895, 0.284], [0.296, 0.896, 0.193], [0.209, 0.896, 0.115]], 0.006, '#80786a')
}

function brokenStatue(s: Sculpt): void {
  s.slab([1, 0.103, 0.984], [0, 0.063, 0], limestoneShade, 0.11)
  s.slab([0.84, 0.152, 0.827], [0, 0.181, 0], limestone, 0.11)
  s.slab([0.901, 0.057, 0.886], [0, 0.273, 0], limestoneLight, 0.09)
  s.box([0.425, 0.083, 0.014], [0.01, 0.193, 0.416], '#8b8270')
  for (const x of [-0.13, 0.136]) s.organic([0.192, 0.125, 0.252], [x, 0.317, 0.101], limestoneShade, limestoneLight, 1, 0.09)
  vessel(s, [[0, 0], [0.31, 0], [0.324, 0.09], [0.275, 0.18], [0.194, 0.332], [0.169, 0.399], [0, 0.401]],
    [0.007, 0.307, -0.008], '#a59b86')
  s.profile([[-0.205, 0.606], [-0.244, 0.786], [-0.286, 0.837], [-0.181, 0.879], [-0.113, 0.885], [-0.085, 0.94],
    [0.005, 0.948], [0.025, 0.898], [0.124, 0.881], [0.121, 0.845], [0.239, 0.819], [0.212, 0.761], [0.186, 0.614]],
    0.287, [0, 0, -0.039], limestone, 0.022)
  s.organic([0.201, 0.104, 0.231], [-0.066, 0.931, -0.046], '#8b8171', '#ad9f86', 0, 0.16).rotation.z = 0.34
  s.organic([0.153, 0.275, 0.19], [-0.224, 0.725, 0.082], '#867f70', limestone, 1, 0.12).rotation.z = -0.27
  s.organic([0.203, 0.121, 0.206], [0.276, 0.34, 0.274], '#8f8574', limestoneLight, 0, 0.23)
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 0.084
    const z = 0.296 * Math.sqrt(1 - (x / 0.36) ** 2)
    s.cord([[x * 0.49, 0.683, z * 0.46], [x * 0.73 - 0.018, 0.56, z * 0.71], [x, 0.359, z],
      [x * 0.94, 0.307, z * 0.91]], 0.013 + (i % 2) * 0.004, i % 2 ? limestoneLight : '#b3aa94')
  }
  s.cord([[-0.223, 0.843, 0.112], [-0.113, 0.787, 0.131], [0.017, 0.725, 0.131], [0.162, 0.716, 0.124]],
    0.025, '#b8aa90')
}

function altar(s: Sculpt): void {
  s.slab([1.007, 0.117, 0.982], [0, 0.067, 0], limestoneShade, 0.134)
  s.slab([0.899, 0.117, 0.841], [0, 0.173, 0], limestone, 0.095)
  s.slab([0.79, 0.597, 0.729], [0, 0.495, 0], '#918776', 0.128)
  for (const x of [-0.286, 0.286]) s.slab([0.117, 0.505, 0.737], [x, 0.483, 0], limestone, 0.107)
  s.box([0.457, 0.312, 0.022], [0, 0.465, 0.368], '#7e7566')
  s.box([0.392, 0.259, 0.024], [0, 0.465, 0.382], '#a69a83')
  s.slab([0.917, 0.076, 0.844], [0, 0.813, 0], limestoneShade, 0.112)
  s.slab([1.005, 0.119, 0.951], [0, 0.897, 0], limestoneLight, 0.114)
  const runner = new s.three.MeshStandardMaterial({ color: '#4a352f', side: s.three.DoubleSide, roughness: 0.96 })
  const scatter: Point[] = [[-0.192, 0.981, -0.478], [0.146, 0.981, -0.478], [-0.187, 0.981, 0.483], [0.162, 0.982, 0.487],
    [-0.197, 0.687, 0.484], [-0.104, 0.7, 0.509], [0.014, 0.66, 0.488], [0.15, 0.684, 0.497],
    [-0.182, 0.752, -0.492], [0.158, 0.739, -0.498]]
  s.cloth(scatter, [0, 2, 1, 1, 2, 3, 2, 4, 5, 2, 5, 3, 5, 6, 3, 6, 7, 3, 0, 1, 8, 1, 9, 8], runner)
  for (const x of [-0.16, 0.127]) s.cord([[x, 0.984, -0.478], [x + 0.008, 0.984, -0.008], [x + 0.016, 0.984, 0.483]], 0.004, '#836656')
  s.cord([[-0.195, 0.706, 0.486], [-0.104, 0.72, 0.513], [0.014, 0.681, 0.493], [0.149, 0.702, 0.502]], 0.008, '#917253')
}

function brazier(s: Sculpt): void {
  const metal = s.material(iron, 0.58)
  for (let i = 0; i < 3; i++) {
    const angle = i * TAU / 3 + 0.63
    const foot: Point = [Math.cos(angle) * 0.434, 0.028, Math.sin(angle) * 0.434]
    const knee: Point = [Math.cos(angle) * 0.31, 0.28, Math.sin(angle) * 0.31]
    const tip: Point = [Math.cos(angle) * 0.187, 0.632, Math.sin(angle) * 0.187]
    s.cord([foot, knee, tip], 0.036, metal)
    s.box([0.154, 0.044, 0.134], foot, metal).rotation.y = -angle
  }
  s.torus(0.193, 0.027, [0, 0.486, 0], s.material(ironEdge, 0.48))
  vessel(s, [[0, 0], [0.156, 0], [0.271, 0.045], [0.381, 0.134], [0.426, 0.233], [0.465, 0.254],
    [0.465, 0.279], [0.423, 0.288], [0.389, 0.258], [0.337, 0.144], [0.266, 0.091], [0, 0.075]],
  [0, 0.517, 0], '#514942', 0.54)
  s.torus(0.45, 0.022, [0, 0.798, 0], s.material('#847565', 0.51))
  s.cylinder(0.381, 0.349, 0.037, [0, 0.717, 0], '#3e2d27')
  brazierFire(s)
}

function brazierFire(s: Sculpt): void {
  embers(s, [0, 0.738, 0], 0.333, 0.333, 24)
  flame(s, [-0.088, 0.787, 0.125], 0.051, 0.198, -0.035)
  flame(s, [0.11, 0.777, -0.053], 0.048, 0.163, 0.031)
  s.light([0, 0.93, 0], '#ff7c32', 1.37, 5.3, 0.18)
}

function mergeOpaqueParts(s: Sculpt): void {
  const batches = new Map<Three.Material, Map<string, Three.Mesh[]>>()
  for (const part of s.body.children) {
    if (!(part instanceof s.three.Mesh) || Array.isArray(part.material) || part.material.transparent
      || !part.castShadow || !part.receiveShadow) continue
    const layout = geometryLayout(part.geometry)
    let layouts = batches.get(part.material)
    if (!layouts) {
      layouts = new Map()
      batches.set(part.material, layouts)
    }
    const parts = layouts.get(layout)
    if (parts) parts.push(part)
    else layouts.set(layout, [part])
  }

  for (const [material, layouts] of batches) for (const parts of layouts.values()) {
    if (parts.length < 2) continue
    const indexed = parts.some(part => part.geometry.index !== null)
    const geometries = parts.map(part => {
      part.updateMatrix()
      const geometry = part.geometry.clone().applyMatrix4(part.matrix)
      // Keep the tube indices when batching them with the rounded feet.
      if (indexed && !geometry.index) {
        geometry.setIndex(Array.from({ length: geometry.getAttribute('position').count }, (_, i) => i))
      }
      return geometry
    })
    const geometry = mergeGeometries(geometries)
    for (const source of geometries) source.dispose()
    if (geometry) {
      const merged = s.mesh(geometry, material, [0, 0, 0])
      if (parts.every(part => part.userData.windCrown)) merged.userData.windCrown = true
      s.body.remove(...parts)
      for (const part of parts) part.geometry.dispose()
    }
  }
}

// Stonework, posts and grate pieces can join a render batch. Only identical
// frames also share geometry across props. Keep lit or moving pieces separate.
function markFixtureFrame(s: Sculpt, scope: object | undefined, frameKey: string): void {
  const frame: Three.Mesh[] = []
  for (const mesh of s.body.children) {
    if (!(mesh instanceof s.three.Mesh) || !(mesh.material instanceof s.three.MeshStandardMaterial)
      || mesh.material.transparent || mesh.material.emissive.getHex() !== 0) continue
    mesh.userData.staticPart = true
    if (scope) frame.push(mesh.clone())
  }
  if (!scope) return
  const frames = fixtureFrames.get(scope) ?? new Map<string, Three.Mesh[]>()
  if (frames.size < 192) frames.set(frameKey, frame)
  fixtureFrames.set(scope, frames)
}

function candles(s: Sculpt): void {
  vessel(s, [[0, 0], [0.368, 0], [0.403, 0.034], [0.472, 0.129], [0.464, 0.181], [0.418, 0.185], [0.37, 0.114], [0, 0.069]],
    [0, 0.012, 0], limestoneShade)
  s.torus(0.437, 0.014, [0, 0.189, 0], limestoneLight)
  const positions = [[-0.176, 0.101, 0.714], [0.117, -0.121, 0.828], [0.214, 0.17, 0.457], [-0.182, -0.186, 0.449], [0.033, 0.223, 0.558]]
  for (let i = 0; i < positions.length; i++) {
    const [x, z, height] = positions[i]
    const radius = 0.057 + s.rand() * 0.022
    const color = i % 2 ? '#e9cb99' : wax
    vessel(s, [[0, 0], [radius * 0.96, 0], [radius * 1.08, 0.028], [radius * 0.92, height * 0.58],
      [radius, height - 0.027], [radius * 0.84, height], [radius * 0.68, height - 0.017], [0, height - 0.021]], [x, 0.093, z], color)
    const side = (s.rand() - 0.5) * 0.078
    s.cord([[x + side, 0.083 + height, z + radius * 0.71], [x + side * 0.6, 0.047 + height, z + radius * 0.97],
      [x + side, height * 0.77, z + radius]], 0.014, '#d9b986')
    s.branch([x, height + 0.074, z], [x + 0.009, height + 0.12, z], 0.009, 0.006, '#574437')
    flame(s, [x, height + 0.11, z], 0.03, 0.11 + s.rand() * 0.047, side * 0.57)
  }
  s.light([0, 0.863, 0.011], '#ffaa52', 0.83, 3.1, 0.14)
}

function burialUrn(s: Sculpt): void {
  vessel(s, [[0, 0], [0.239, 0], [0.268, 0.05], [0.268, 0.11], [0.216, 0.152], [0.277, 0.238],
    [0.397, 0.383], [0.465, 0.562], [0.456, 0.656], [0.389, 0.767], [0.277, 0.828], [0.217, 0.847],
    [0.207, 0.917], [0.263, 0.932], [0.278, 0.967], [0.251, 1.001], [0.193, 0.986], [0.161, 0.858],
    [0.284, 0.787], [0.368, 0.684], [0.397, 0.502], [0.315, 0.302], [0.169, 0.201], [0, 0.174]], [0, 0, 0], potClay)
  for (const [radius, y] of [[0.276, 0.931], [0.382, 0.771], [0.421, 0.73], [0.229, 0.122]]) s.torus(radius, 0.018, [0, y, 0], '#9a5947')
  for (const side of [-1, 1]) {
    s.cord([[side * 0.228, 0.865, -0.008], [side * 0.353, 0.878, 0.014], [side * 0.472, 0.755, 0.023],
      [side * 0.42, 0.684, 0.006]], 0.046, '#ad755d')
  }
  s.cord([[0.055, 0.933, 0.267], [0.081, 0.861, 0.227], [0.031, 0.802, 0.331],
    [0.12, 0.752, 0.4], [0.11, 0.698, 0.425], [0.158, 0.665, 0.416]], 0.006, '#65443d')
  s.cord([[0.122, 0.749, 0.4], [0.178, 0.76, 0.352], [0.204, 0.782, 0.309]], 0.0045, '#725046')
}

function ceremonyBasin(s: Sculpt): void {
  s.slab([0.738, 0.15, 0.728], [0, 0.09, 0], limestoneShade, 0.12, 'stone')
  s.slab([0.636, 0.13, 0.647], [0, 0.216, 0], limestone, 0.1, 'stone')
  vessel(s, [[0, 0], [0.253, 0], [0.256, 0.071], [0.199, 0.144], [0.182, 0.268], [0.224, 0.36], [0, 0.372]],
    [0, 0.251, 0], '#978d7a')
  vessel(s, [[0, 0], [0.232, 0], [0.351, 0.096], [0.438, 0.209], [0.477, 0.319], [0.478, 0.366], [0.422, 0.381],
    [0.393, 0.34], [0.368, 0.227], [0.279, 0.126], [0, 0.099]], [0, 0.624, 0], limestoneLight)
  s.torus(0.445, 0.031, [0, 0.971, 0], limestone)
  water(s, 0.375, [0, 0.874, 0], '#6b8178')
  for (const angle of [0.51, 1.6, 3.8, 4.7]) {
    s.organic([0.078, 0.101, 0.075], [0.435 * Math.cos(angle), 0.893, 0.435 * Math.sin(angle)],
      '#7d785f', '#9c9a74', 0, 0.17)
  }
}

function columnBase(s: Sculpt): void {
  s.slab([1.04, 0.109, 1.02], [0, 0.071, 0], limestoneShade, 0.105)
  s.slab([0.891, 0.151, 0.909], [0, 0.188, 0], limestone, 0.084)
  vessel(s, [[0, 0], [0.402, 0], [0.423, 0.04], [0.403, 0.105], [0.323, 0.149], [0.314, 0.199],
    [0.349, 0.256], [0.322, 0.303], [0.277, 0.326], [0, 0.326]], [0, 0.245, 0], limestoneLight)
  s.cylinder(0.262, 0.284, 0.377, [0, 0.73, 0], limestone)
  s.organic([0.563, 0.123, 0.545], [0.003, 0.922, 0.011], '#908877', '#baae96', 0, 0.24).rotation.z = -0.22
  for (let i = 0; i < s.segments; i++) {
    const angle = i * TAU / s.segments
    s.cord([[Math.cos(angle) * 0.28, 0.578, Math.sin(angle) * 0.28], [Math.cos(angle) * 0.272, 0.75, Math.sin(angle) * 0.272],
      [Math.cos(angle) * 0.263, 0.867 + s.rand() * 0.043, Math.sin(angle) * 0.263]], 0.018, i % 3 ? '#b6a990' : '#aa9e87')
  }
}

function fallenColumn(s: Sculpt): void {
  const shaft = vessel(s, [[0, 0], [0.333, 0], [0.342, 0.048], [0.303, 0.085], [0.288, 0.228], [0.273, 0.678],
    [0.255, 0.764], [0, 0.765]], [0.081, 0.307, -0.049], limestone)
  shaft.rotation.z = -Math.PI / 2
  const footing = vessel(s, [[0, 0], [0.381, 0], [0.395, 0.055], [0.391, 0.078], [0.333, 0.108],
    [0.329, 0.177], [0, 0.178]], [-0.483, 0.373, -0.09], limestoneShade)
  footing.rotation.z = -Math.PI / 2 + 0.083
  s.organic([0.193, 0.536, 0.58], [0.278, 0.314, 0.186], '#86806f', limestoneLight, 0, 0.2).rotation.y = 0.13
  s.organic([0.354, 0.263, 0.378], [-0.069, 0.12, 0.47], '#827968', '#a8a085', 0, 0.24)
  for (let i = 0; i < s.segments; i++) {
    const angle = i * TAU / s.segments
    const y = Math.cos(angle)
    const z = Math.sin(angle)
    s.cord([[0.179, 0.307 + y * 0.303, -0.049 + z * 0.303], [0.356, 0.307 + y * 0.288, -0.049 + z * 0.288],
      [0.72 + s.rand() * 0.076, 0.307 + y * 0.269, -0.049 + z * 0.269]], 0.018, i % 3 ? limestoneLight : '#9a907e')
  }
  s.organic([0.175, 0.513, 0.537], [0.826, 0.322, -0.04], '#827b6e', '#aaa28d', 0, 0.29)
  s.organic([0.217, 0.076, 0.302], [0.534, 0.582, -0.133], '#626b4d', '#838563', 0, 0.17)
}

function stoneBench(s: Sculpt): void {
  for (const x of [-0.331, 0.331]) {
    s.slab([0.256, 0.156, 0.814], [x, 0.085, 0.011], limestoneShade, 0.109, 'stone')
    s.slab([0.184, 0.573, 0.636], [x, 0.437, 0.019], limestone, 0.135, 'stone')
    s.slab([0.243, 0.142, 0.752], [x, 0.724, 0.007], '#b0a58c', 0.115, 'stone')
  }
  s.slab([1, 0.154, 0.97], [0, 0.84, 0], '#8c8170', 0.089, 'stone')
  s.slab([0.976, 0.13, 0.938], [-0.006, 0.935, -0.001], limestoneLight, 0.119, 'stone')
  s.cord([[0.407, 1.003, 0.252], [0.32, 1.004, 0.187], [0.267, 1.002, 0.208], [0.169, 1.002, 0.119]], 0.005, '#9a8f7c')
}

function rubble(s: Sculpt): void {
  for (let i = 0; i < 13; i++) {
    const angle = i * 2.399963 + s.rand() * 0.32
    const distance = Math.sqrt(i / 13) * 0.427
    const size = 0.167 + s.rand() * 0.23 + (1 - distance * 2) * 0.151
    s.organic([size * (0.81 + s.rand() * 0.43), size * (1.13 + s.rand() * 0.39), size * 0.824],
      [Math.cos(angle) * distance, 0.112 + (1 - distance * 2.19) * 0.4 + s.rand() * 0.08, Math.sin(angle) * distance],
      i % 3 ? '#898070' : '#756d63', i % 4 ? limestoneLight : '#959778', 0, 0.22).rotation.z = s.rand() - 0.5
  }
  s.slab([0.374, 0.144, 0.307], [-0.212, 0.119, 0.207], limestoneShade, 0.16).rotation.z += 0.12
  s.slab([0.293, 0.163, 0.359], [0.09, 0.107, -0.213], limestone, 0.14).rotation.y = 0.31
}

function ironCage(s: Sculpt): void {
  const metal = s.material(iron, 0.56)
  const ring = s.material(ironEdge, 0.53)
  s.cylinder(0.39, 0.417, 0.098, [0, 0.061, 0], metal)
  s.cylinder(0.363, 0.363, 0.024, [0, 0.122, 0], '#5a4e43')
  for (const y of [0.153, 0.447, 0.711]) s.torus(0.387, y === 0.447 ? 0.015 : 0.025, [0, y, 0], ring)
  for (let i = 0; i < s.segments; i++) {
    const angle = TAU * (i + 0.5) / s.segments
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    s.cord([[x * 0.386, 0.106, z * 0.386], [x * 0.383, 0.491, z * 0.383], [x * 0.386, 0.708, z * 0.386],
      [x * 0.219, 0.857, z * 0.219], [x * 0.065, 0.901, z * 0.065]], i % 4 ? 0.018 : 0.023, metal)
  }
  s.torus(0.068, 0.016, [0, 0.936, 0], ring, false)
  for (const y of [0.25, 0.574]) s.box([0.211, 0.033, 0.039], [0, y, 0.385], metal)
  s.box([0.093, 0.074, 0.041], [0.079, 0.46, 0.407], ring)
  s.torus(0.032, 0.011, [0.072, 0.407, 0.428], metal, false)
}

function chainRing(s: Sculpt): void {
  const metal = s.material(iron, 0.57)
  s.slab([0.934, 0.163, 0.913], [0, 0.096, 0], limestoneShade, 0.16)
  s.slab([0.835, 0.061, 0.827], [0, 0.207, 0], limestone, 0.15)
  s.box([0.39, 0.091, 0.337], [-0.065, 0.269, 0.036], metal)
  for (const x of [-0.191, 0.055]) s.cylinder(0.04, 0.045, 0.032, [x, 0.321, 0.035], s.material(ironEdge, 0.51))
  s.torus(0.286, 0.042, [-0.04, 0.612, -0.034], metal, false).rotation.x = -0.347
  for (let i = 0; i < 3; i++) {
    const link = s.torus(0.113, 0.024, [0.144 + i * 0.069, 0.363 - i * 0.055, 0.14 + i * 0.075],
      s.material(ironEdge, 0.5), i % 2 === 0)
    link.scale.x = 0.741
    link.rotation.y = i * 0.65 + 0.31
  }
}

const animatedOrLit: ReadonlySet<PropCategory> = new Set(['stove-masonry', 'forge', 'lantern', 'street-lamp', 'campfire', 'brazier', 'candle-cluster'])

export function canShareFantasyProp(prop: PropV2): boolean {
  return prop.category !== 'generic' && !animatedOrLit.has(prop.category)
}

const recipes: Record<Exclude<PropCategory, 'generic'>, (sculpt: Sculpt, prop: PropV2) => void> = {
  'trestle-table': s => trestle(s, false),
  'watch-table': s => trestle(s, true),
  'wooden-bench': bench,
  stool,
  'counter-kitchen': kitchenCounter,
  'stove-masonry': s => hearth(s, false),
  bed,
  barrel: s => barrel(s, false),
  'open-cask': s => barrel(s, true),
  crate,
  'grain-sack': grainSack,
  cauldron,
  lantern,
  'street-lamp': streetLamp,
  'stone-well': stoneWell,
  handcart,
  'notice-board': noticeBoard,
  'wooden-fence': woodenFence,
  'hay-bale': hayBale,
  tableware,
  'market-stall': marketStall,
  anvil,
  forge: s => hearth(s, true),
  'tool-rack': toolRack,
  'pine-tree': pine,
  'broadleaf-tree': (s, prop) => deciduous(s, false, prop.modelSeed !== undefined),
  'willow-tree': s => deciduous(s, true),
  'dead-tree': deadTree,
  shrub,
  fern,
  'grass-tuft': s => grass(s, false),
  'flower-patch': s => grass(s, true),
  boulder,
  'fallen-log': fallenLog,
  tent,
  campfire,
  bedroll,
  'trail-sign': trailSign,
  rucksack,
  'map-roll': mapRoll,
  'bridge-rail': bridgeRail,
  sarcophagus,
  'grave-slab': graveSlab,
  'broken-statue': brokenStatue,
  'stone-altar': altar,
  brazier,
  'candle-cluster': candles,
  'burial-urn': burialUrn,
  'ceremony-basin': ceremonyBasin,
  'column-base': columnBase,
  'fallen-column': fallenColumn,
  'stone-bench': stoneBench,
  'rubble-pile': rubble,
  'iron-cage': ironCage,
  'chain-ring': chainRing,
}

/** A saved model seed reproduces the shape in previews, separate views and exports. */
function modelRandom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0
    let bits = Math.imul(seed ^ (seed >>> 15), seed | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

function cloneTreeTemplate(template: Three.Group): BuiltProp3D<Three.Object3D> {
  return { object: template.clone(true), castShadow: true, receiveShadow: true }
}

export function buildFantasyProp(
  three: typeof Three,
  prop: PropV2,
  context: PropBuildContext<Three.Texture>,
  propTextures: FantasyPropTextures = getDefaultFantasyPropTextures(),
): BuiltProp3D<Three.Object3D> | null {
  if (prop.category === 'generic') return null
  const scope = context.resourceScope
  const weatheringLevel = context.weatheringLevel ?? 'weathered'
  let textureId = propTextureIds.get(propTextures)
  if (textureId === undefined) propTextureIds.set(propTextures, textureId = ++nextPropTextureId)
  const resourceKey = `${weatheringLevel}/${textureId}`
  const seeded = prop.modelSeed !== undefined && canShareFantasyProp(prop)
  // These recipes have always used the saved tree seed directly for their sculpted canopy.
  const treeSeed = prop.category === 'pine-tree' || prop.category === 'broadleaf-tree' ? prop.modelSeed : undefined
  const { width: widthMm, height: heightMm, depth: depthMm } = prop.sizeMm
  const treeKey = treeSeed !== undefined && scope
    ? `${prop.category}/${treeSeed}/${widthMm}/${heightMm}/${depthMm}/${context.quality}/${prop.isDecoration === true}/${resourceKey}`
    : undefined
  const cachedTree = treeKey && scope && viewTreeTemplates.get(scope)?.get(treeKey)
  if (cachedTree) return cloneTreeTemplate(cachedTree)

  const sculpt = new Sculpt(three, treeSeed === undefined ? context : { ...context, rand: modelRandom(treeSeed) },
    propTextures, prop.category, seeded)
  const caches = scope ? viewMeshes.get(scope) ?? new Map<string, Map<string, Three.Mesh>>() : undefined
  const cache = caches ? caches.get(resourceKey) ?? new Map<string, Three.Mesh>() : undefined
  if (scope && caches && cache) {
    caches.set(resourceKey, cache)
    viewMeshes.set(scope, caches)
  }
  const fixture = prop.category === 'brazier' || prop.category === 'lantern'
  const frameKey = `${prop.category}/${sculpt.segments}/${resourceKey}/${widthMm}/${heightMm}/${depthMm}`
  const frame = fixture && scope && fixtureFrames.get(scope)?.get(frameKey)
  if (frame) {
    for (const part of frame) sculpt.body.add(part.clone())
    if (prop.category === 'lantern') lanternLight(sculpt, prop)
    else brazierFire(sculpt)
  } else recipes[prop.category](sculpt, prop)

  const width = widthMm / 1000
  const height = heightMm / 1000
  const depth = depthMm / 1000
  // Bake rotated pieces before fitting so both the vertices and the cached geometry bounds agree.
  const transform = new three.Matrix4()
  const origin = new three.Vector3()
  const identity = new three.Quaternion()
  for (const part of sculpt.body.children) {
    if (!(part instanceof three.Mesh) || part.quaternion.equals(identity)) continue
    part.geometry.applyMatrix4(transform.compose(origin, part.quaternion, part.scale))
    part.quaternion.identity()
    part.scale.setScalar(1)
  }
  const bounds = new three.Box3().setFromObject(sculpt.body)
  const size = bounds.getSize(new three.Vector3())
  const center = bounds.getCenter(new three.Vector3())
  const scale = new three.Vector3(width / size.x, height / size.y, depth / size.z)
  sculpt.body.scale.copy(scale)
  sculpt.body.position.set(-center.x * scale.x, -bounds.min.y * scale.y, -center.z * scale.z)
  sculpt.body.updateMatrix()
  for (const part of sculpt.body.children) {
    if (!(part instanceof three.Mesh) || !(part.material instanceof three.MeshStandardMaterial)
      || part.material.transparent || part.material.vertexColors || part.material.emissive.getHex() !== 0
      || !part.material.map || (frame && part.userData.staticPart)) continue
    const surface = part.material.userData.propSurface as PropSurfaceKind | undefined
    if (!surface) continue
    part.updateMatrix()
    transform.multiplyMatrices(sculpt.body.matrix, part.matrix)
    projectSurfaceUvs(three, part.geometry, transform, surfaceTileMeters[surface])
  }
  const batchFixture = fixture && (cache || context.quality === 'balanced')
  if (batchFixture || seeded) mergeOpaqueParts(sculpt)
  if (!frame && animatedOrLit.has(prop.category)) markFixtureFrame(sculpt, fixture ? scope : undefined, frameKey)

  const object = new three.Group()
  object.name = `fantasy-medieval/${prop.category}`
  object.add(sculpt.body)
  if (height >= 0.004) object.add(contactShadow(sculpt, width, depth, prop.isDecoration ? 0.29 : 0.43, cache))
  if (treeKey && scope) {
    const templates = viewTreeTemplates.get(scope) ?? new Map<string, Three.Group>()
    templates.set(treeKey, object)
    viewTreeTemplates.set(scope, templates)
    return cloneTreeTemplate(object)
  }
  const lights = sculpt.lights.map(({ x, y, z, offsetInMetres, ...light }) => ({
    ...light,
    x: offsetInMetres ? x : (x - center.x) * scale.x,
    y: offsetInMetres ? y : (y - bounds.min.y) * scale.y,
    z: offsetInMetres ? z : (z - center.z) * scale.z,
  }))
  return {
    object,
    ownsDrawResources: true,
    castShadow: true,
    receiveShadow: true,
    lights: lights.length ? lights : undefined,
    animators: sculpt.animators.length ? sculpt.animators : undefined,
  }
}
