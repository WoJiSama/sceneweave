import type * as THREE from 'three'
import type { BuiltProp3D, BuiltPropLight, PropBuildContext, PropCategory, PropV2 } from '@sceneweave/core'
import { prepareVertexDeformation } from '@sceneweave/core'

type Vec3 = readonly [x: number, y: number, z: number]
type Outline = readonly (readonly [x: number, y: number])[]
type LeafPalette = readonly [shade: string, leaf: string, sun: string]

const warmWhite = '#ffe9c5'
const sodiumAmber = '#ffbb72'
const tau = Math.PI * 2
const parkGreen = ['#365b46', '#64934f', '#a6bd69'] as const
const springLime = ['#50693d', '#94ab50', '#cfd77f'] as const
const cherryBlossom = ['#894f57', '#cf8c89', '#f4c6bc'] as const
const conifer = ['#274e46', '#4d8061', '#8eae79'] as const
const streetPalettes = [parkGreen, springLime, cherryBlossom]
const boughProfile = [[0, -.45], [.33, -.49], [.48, -.39], [.39, -.17], [.27, .08], [.12, .34], [0, .5]]

const crowns = new WeakMap<typeof THREE, Map<number, {
  base: THREE.BufferGeometry; deform: ReturnType<typeof prepareVertexDeformation>
}>>()
function crownTemplate(three: typeof THREE, segments: number, bough: boolean) {
  let cache = crowns.get(three)
  if (!cache) crowns.set(three, cache = new Map())
  const key = bough ? segments : -segments
  const hit = cache.get(key)
  if (hit) return hit
  const base = bough
    ? new three.LatheGeometry(boughProfile.map(([x, y]) => new three.Vector2(x, y)), segments)
    : new three.IcosahedronGeometry(.5, segments === 20 ? 2 : 1)
  const shape = { base, deform: prepareVertexDeformation(base.getAttribute('position').array as Float32Array) }
  cache.set(key, shape)
  return shape
}

function treeVariation(seed: number, offset: number): number {
  const bits = Math.imul(seed ^ (seed >>> 16) ^ offset, 0x45d9f3b)
  return ((bits ^ (bits >>> 16)) >>> 0) / 0x1_0000_0000
}

const finishes = {
  asphalt: { color: '#282e32', roughness: 0.89 },
  charcoal: { color: '#353f45', roughness: 0.64, metalness: 0.26 },
  steel: { color: '#9da9ae', roughness: 0.40, metalness: 0.68 },
  concrete: { color: '#a3a6a1', roughness: 0.88 },
  paint: { color: '#bd5140', roughness: 0.46, metalness: 0.23 },
  blue: { color: '#3d6d86', roughness: 0.58, metalness: 0.23 },
  tailLight: { color: '#9b3037', roughness: 0.34 },
  green: { color: '#52745b', roughness: 0.65, metalness: 0.1 },
  safety: { color: '#dfb649', roughness: 0.60 },
  oak: { color: '#bc946a', roughness: 0.69 },
  cardboard: { color: '#b58d64', roughness: 0.89 },
  tape: { color: '#e0c9a2', roughness: 0.58 },
  porcelain: { color: '#ece9df', roughness: 0.32 },
  linen: { color: '#f1eee3', roughness: 0.97 },
  fabric: { color: '#59717c', roughness: 0.93 },
  label: { color: '#f0eee4', roughness: 0.62 },
  glass: { color: '#b7d4dd', roughness: 0.17, transparent: true, opacity: 0.40, depthWrite: false },
  glazing: { color: '#344c59', roughness: 0.23, metalness: 0.18 },
  screen: { color: '#435d6b', roughness: 0.28, emissive: '#345868', emissiveIntensity: 0.38 },
  display: { color: '#b9d5d8', roughness: 0.33, emissive: '#628992', emissiveIntensity: 0.35 },
  led: { color: '#f4e9d7', roughness: 0.34, emissive: warmWhite, emissiveIntensity: 1.65 },
  'lamp-glass': { color: '#dce5e4', roughness: 0.28, transparent: true, opacity: 0.82, depthWrite: false },
  amber: { color: '#e8a45d', roughness: 0.41, emissive: sodiumAmber, emissiveIntensity: 1.14 },
  ember: { color: '#c66e43', roughness: 0.63, emissive: '#ff912e', emissiveIntensity: 1.06 },
  soil: { color: '#514637', roughness: 0.98 },
  bark: { color: '#7a6150', roughness: 0.89 },
  leaf: { color: '#486844', roughness: 0.89 },
  leafTip: { color: '#749056', roughness: 0.85 },
  bloom: { color: '#cf8c89', roughness: 0.78 },
  water: { color: '#60a0b2', roughness: 0.16, transparent: true, opacity: 0.72, depthWrite: false },
  straw: { color: '#c8ad68', roughness: 0.96 },
} satisfies Record<string, THREE.MeshStandardMaterialParameters>

type Finish = keyof typeof finishes
const tintable: ReadonlySet<Finish> = new Set(['paint', 'blue', 'fabric', 'label'])

class PropModel {
  readonly group: THREE.Group
  readonly segments: number
  private readonly materials = new Map<Finish, THREE.MeshStandardMaterial>()
  private foliageMaterial?: THREE.MeshStandardMaterial
  private readonly lights: BuiltPropLight[] = []
  private readonly animators: NonNullable<BuiltProp3D['animators']> = []

  constructor(readonly three: typeof THREE, readonly prop: PropV2, readonly view: PropBuildContext<THREE.Texture>) {
    this.group = new three.Group()
    this.segments = view.quality === 'high' ? 20 : 12
  }

  material(finish: Finish): THREE.MeshStandardMaterial {
    let material = this.materials.get(finish)
    if (!material) {
      material = new this.three.MeshStandardMaterial(finishes[finish])
      if (this.prop.tint && tintable.has(finish)) material.color.set(this.prop.tint)
      if (this.prop.glow && (finish === 'led' || finish === 'amber')) material.emissive.set(this.prop.glow.color)
      this.materials.set(finish, material)
    }
    return material
  }

  private mesh(name: string, geometry: THREE.BufferGeometry, position: Vec3, finish: Finish | THREE.MeshStandardMaterial) {
    const mesh = new this.three.Mesh(geometry, typeof finish === 'string' ? this.material(finish) : finish)
    mesh.name = name
    mesh.position.set(...position)
    mesh.castShadow = !mesh.material.transparent
    mesh.receiveShadow = true
    this.group.add(mesh)
    return mesh
  }

  box(name: string, size: Vec3, position: Vec3, finish: Finish, tiltX = 0): void {
    const geometry = new this.three.BoxGeometry(...size)
    if (tiltX) geometry.rotateX(tiltX)
    this.mesh(name, geometry, position, finish)
  }

  cylinder(
    name: string, size: Vec3, position: Vec3, finish: Finish,
    { top = 1, bottom = 1, axis = 'y' }: { top?: number; bottom?: number; axis?: 'x' | 'y' | 'z' } = {},
  ): void {
    const geometry = new this.three.CylinderGeometry(top / 2, bottom / 2, 1, this.segments)
    if (axis === 'x') geometry.rotateZ(Math.PI / 2)
    if (axis === 'z') geometry.rotateX(Math.PI / 2)
    this.mesh(name, geometry.scale(...size), position, finish)
  }

  facet(name: string, size: Vec3, position: Vec3, finish: Finish): void {
    const geometry = new this.three.IcosahedronGeometry(0.5, this.view.quality === 'high' ? 1 : 0)
    this.mesh(name, geometry.scale(...size), position, finish)
  }

  foliage(name: string, size: Vec3, at: Vec3, palette: LeafPalette, phase: number, lift = 0, bough = false): void {
    const { three } = this
    const { base, deform } = crownTemplate(three, this.segments, bough)
    const geometry = new three.BufferGeometry().copy(base)
    geometry.userData = {}
    const positions = geometry.getAttribute('position').array as Float32Array
    const colors = new Float32Array(positions.length)
    const [shade, leaf, sun] = palette.map(tone => new three.Color(tone))
    const tint = new three.Color()
    deform(positions, colors, (i, x, y, z) => {
      const wave = Math.sin(x * 14 + z * 9 + phase) * Math.cos(y * 8 - z * 7 + phase)
      const ripple = 1 + wave * (bough ? .1 * (.5 - y) : .085)
      positions[i] = x * ripple
      positions[i + 1] = bough ? y + wave * .07 * Math.hypot(x, z) : y * ripple
      positions[i + 2] = z * ripple
      const light = three.MathUtils.clamp(.48 + y * .92 - x * .17 + z * .11 + wave * .04 + lift, 0, 1)
      tint.copy(leaf).lerp(light < .5 ? shade : sun, Math.abs(light * 2 - 1)).toArray(colors, i)
    })
    geometry.setAttribute('color', new three.BufferAttribute(colors, 3))
    const material = this.foliageMaterial ??= new three.MeshStandardMaterial({ vertexColors: true, flatShading: false, roughness: .88 })
    this.mesh(name, geometry.scale(...size), at, material).userData.windCrown = true
  }

  ring(name: string, size: Vec3, position: Vec3, finish: Finish, horizontal = true): void {
    const geometry = new this.three.TorusGeometry(0.40, 0.10, 6, this.segments)
    if (horizontal) geometry.rotateX(-Math.PI / 2)
    this.mesh(name, geometry.scale(...size), position, finish)
  }

  profile(name: string, [first, ...rest]: Outline, depth: number, position: Vec3, finish: Finish, across = false): void {
    const outline = new this.three.Shape()
    outline.moveTo(...first)
    for (const point of rest) outline.lineTo(...point)
    outline.closePath()
    const geometry = new this.three.ExtrudeGeometry(outline, { depth, bevelEnabled: false })
    geometry.translate(0, 0, -depth / 2)
    if (across) geometry.rotateY(Math.PI / 2)
    this.mesh(name, geometry, position, finish)
  }

  beam(name: string, from: Vec3, to: Vec3, width: number, finish: Finish): void {
    const origin = new this.three.Vector3(...from)
    const direction = new this.three.Vector3(...to).sub(origin)
    const geometry = new this.three.BoxGeometry(width, direction.length(), width)
    const rotation = new this.three.Quaternion().setFromUnitVectors(new this.three.Vector3(0, 1, 0), direction.clone().normalize())
    this.mesh(name, geometry.applyQuaternion(rotation), origin.addScaledVector(direction, 0.5).toArray(), finish)
  }

  light([x, y, z]: Vec3, color: string, intensity: number, distance: number, flicker?: number): void {
    this.lights.push({ x, y, z, color, intensity, distance, flicker })
  }

  flickerEmbers(): void {
    const material = this.material('ember')
    const base = material.emissiveIntensity
    const phase = this.view.rand() * Math.PI * 2
    this.animators.push(elapsed => {
      material.emissiveIntensity = base * (1 + 0.13 * Math.sin(elapsed * 7 + phase))
    })
  }

  build(): BuiltProp3D<THREE.Object3D> {
    const { three, prop } = this
    const bounds = new three.Box3().setFromObject(this.group)
    const span = bounds.getSize(new three.Vector3())
    const origin = bounds.getCenter(new three.Vector3()).setY(bounds.min.y)
    const { width, height, depth } = prop.sizeMm
    const scale = new three.Vector3(width / 1000 / span.x, height / 1000 / span.y, depth / 1000 / span.z)
    this.group.position.copy(origin).multiply(scale).negate()
    this.group.scale.copy(scale)
    if (height === 0) {
      // Flatten vertices while keeping a nonsingular transform and the normals used to light the top faces.
      this.group.scale.y = 1
      for (const child of this.group.children) {
        if (!(child instanceof three.Mesh || child instanceof three.LineSegments)) continue
        const positions = child.geometry.getAttribute('position')
        child.renderOrder = (child.geometry.boundingBox?.max.y ?? 0) + child.position.y
        for (let index = 0; index < positions.count; index++) positions.setY(index, 0)
        positions.needsUpdate = true
        child.geometry.computeBoundingBox()
        child.position.y = 0
        child.castShadow = false
      }
    }
    const object = new three.Group()
    object.name = `modern-urban-${prop.category}`
    object.add(this.group)

    const lights = this.lights.map(light => {
      const { x, y, z } = new three.Vector3(light.x, light.y, light.z).sub(origin).multiply(scale)
      return { ...light, x, y, z }
    })
    if (prop.glow) {
      const { color, intensity, radiusMm, flicker } = prop.glow
      const location = lights[0] ?? { x: 0, y: height * 0.00075, z: 0 }
      lights[0] = { ...location, color, intensity, distance: radiusMm / 1000, flicker }
    }
    return { object, castShadow: height > 0, lights, animators: this.animators }
  }
}

function monitor(model: PropModel): void {
  model.box('monitor-foot', [0.23, 0.028, 0.15], [0.19, 0.68, -0.22], 'steel')
  model.box('monitor-stand', [0.053, 0.15, 0.05], [0.19, 0.75, -0.24], 'charcoal')
  model.box('monitor-bezel', [0.42, 0.31, 0.043], [0.19, 0.89, -0.23], 'charcoal')
  model.box('monitor-screen', [0.39, 0.27, 0.01], [0.19, 0.90, -0.204], 'screen')
  model.box('monitor-toolbar', [0.32, 0.017, 0.007], [0.19, 0.985, -0.196], 'display')
}

function laptop(model: PropModel, [x, y, z]: Vec3): void {
  model.box('laptop-keyboard-deck', [0.32, 0.03, 0.28], [x, y + 0.016, z], 'steel')
  model.box('laptop-keys', [0.25, 0.006, 0.123], [x, y + 0.033, z - 0.038], 'charcoal')
  model.box('laptop-trackpad', [0.115, 0.005, 0.058], [x, y + 0.032, z + 0.07], 'label')
  model.box('laptop-lid', [0.32, 0.23, 0.025], [x, y + 0.126, z - 0.156], 'charcoal', -0.26)
  model.box('laptop-display', [0.29, 0.199, 0.008], [x, y + 0.131, z - 0.142], 'screen', -0.26)
}

function desk(model: PropModel, conference: boolean): void {
  for (const x of [-0.36, 0.36]) {
    model.box('desk-foot', [0.12, 0.055, 0.83], [x, 0.0275, 0], 'charcoal')
    for (const z of [-0.32, 0.32]) model.box('desk-trestle', [0.057, 0.57, 0.066], [x, 0.32, z], 'steel')
    model.box('desk-top-rail', [0.096, 0.065, 0.83], [x, 0.58, 0], 'charcoal')
  }
  model.box(conference ? 'conference-glass-top' : 'oak-desktop', [1, 0.062, 1], [0, 0.634, 0], conference ? 'glass' : 'oak')
  if (conference) {
    model.box('conference-inset-power-strip', [0.22, 0.011, 0.105], [0.19, 0.668, 0], 'charcoal')
  } else {
    monitor(model)
    model.box('desk-keyboard', [0.38, 0.022, 0.138], [0.19, 0.678, 0.18], 'charcoal')
    model.box('desk-drawer-front', [0.25, 0.14, 0.047], [0.28, 0.507, 0.32], 'oak')
    model.box('desk-drawer-pull', [0.096, 0.018, 0.032], [0.28, 0.537, 0.355], 'steel')
  }
  laptop(model, [-0.20, 0.662, 0.03])
}

function parkBench(model: PropModel): void {
  for (const x of [-0.35, 0.35]) {
    for (const z of [-0.30, 0.31]) model.box('bench-foot', [0.14, 0.07, 0.15], [x, 0.035, z], 'charcoal')
    model.beam('bench-front-leg', [x, 0.04, 0.31], [x, 0.52, 0.24], 0.062, 'charcoal')
    model.beam('bench-back-standard', [x, 0.04, -0.30], [x, 0.98, -0.37], 0.062, 'charcoal')
    model.box('bench-seat-bracket', [0.064, 0.082, 0.77], [x, 0.475, 0], 'charcoal')
  }
  for (const z of [-0.27, -0.09, 0.09, 0.27]) model.box('bench-oak-slat', [1.0, 0.054, 0.153], [0, 0.535, z], 'oak')
  for (const y of [0.73, 0.84, 0.95]) model.box('bench-back-slat', [1.0, 0.091, 0.064], [0, y, -0.31], 'oak')
}

function taskChair(model: PropModel): void {
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 2 / 5
    const x = 0.4 * Math.cos(angle)
    const z = 0.4 * Math.sin(angle)
    model.cylinder('chair-caster', [0.12, 0.102, 0.12], [x, 0.051, z], 'asphalt')
    model.beam('chair-star-base', [0, 0.205, 0], [x, 0.11, z], 0.075, 'charcoal')
  }
  model.cylinder('chair-gas-lift', [0.13, 0.34, 0.13], [0, 0.325, 0], 'steel')
  model.box('chair-seat', [0.72, 0.122, 0.64], [0, 0.53, 0.035], 'fabric')
  model.box('chair-back-support', [0.15, 0.38, 0.083], [0, 0.615, -0.27], 'charcoal')
  model.box('chair-backrest', [0.67, 0.40, 0.096], [0, 0.80, -0.265], 'fabric', -0.15)
  for (const x of [-0.37, 0.37]) {
    model.box('chair-arm-bracket', [0.050, 0.18, 0.052], [x, 0.62, 0.07], 'charcoal')
    model.box('chair-armrest', [0.082, 0.04, 0.34], [x, 0.72, 0.05], 'asphalt')
  }
}

function reception(model: PropModel): void {
  model.box('reception-plinth', [0.91, 0.12, 0.83], [0, 0.06, 0], 'charcoal')
  model.box('reception-front-panel', [0.94, 0.82, 0.24], [0, 0.51, 0.34], 'oak')
  model.box('reception-waterfall-end', [0.13, 0.77, 0.88], [-0.425, 0.47, 0], 'porcelain')
  model.box('reception-worktop', [0.97, 0.068, 0.82], [0, 0.69, -0.05], 'porcelain')
  model.box('reception-quartz-counter', [1, 0.073, 0.35], [0, 0.951, 0.325], 'porcelain')
  for (let x = -0.36; x <= 0.37; x += 0.09) {
    model.box('reception-slat', [0.053, 0.73, 0.035], [x, 0.51, 0.467], 'oak')
  }
  model.box('reception-directory', [0.25, 0.13, 0.018], [0.15, 0.67, 0.493], 'charcoal')
  model.box('reception-directory-strip', [0.16, 0.017, 0.009], [0.15, 0.675, 0.505], 'label')
}

function refrigerator(model: PropModel): void {
  model.box('fridge-plinth', [0.90, 0.083, 0.87], [0, 0.0415, 0], 'charcoal')
  model.box('fridge-cabinet', [1, 0.88, 0.89], [0, 0.51, -0.035], 'steel')
  for (const x of [-0.247, 0.247]) {
    model.box('fridge-stainless-door', [0.484, 0.54, 0.089], [x, 0.68, 0.437], 'steel')
    model.box('fridge-door-pull', [0.034, 0.27, 0.043], [x * 0.25, 0.68, 0.497], 'charcoal')
  }
  model.box('fridge-freezer-drawer', [0.98, 0.29, 0.085], [0, 0.252, 0.438], 'steel')
  model.box('fridge-freezer-pull', [0.49, 0.023, 0.044], [0, 0.335, 0.501], 'charcoal')
  model.box('fridge-temperature-display', [0.17, 0.065, 0.01], [-0.293, 0.77, 0.486], 'screen')
}

function platformBed(model: PropModel): void {
  model.box('bed-recessed-plinth', [0.83, 0.16, 0.83], [0, 0.08, 0.018], 'charcoal')
  model.box('bed-oak-platform', [1.0, 0.19, 1.0], [0, 0.22, 0], 'oak')
  model.box('bed-upholstered-headboard', [0.99, 0.73, 0.11], [0, 0.635, -0.45], 'fabric')
  model.box('bed-mattress', [0.93, 0.20, 0.88], [0, 0.41, 0.015], 'linen')
  model.box('bed-duvet', [0.96, 0.115, 0.59], [0, 0.545, 0.167], 'linen')
  model.box('bed-folded-throw', [0.96, 0.075, 0.215], [0, 0.629, 0.36], 'fabric')
  for (const x of [-0.23, 0.23]) model.facet('bed-pillow', [0.40, 0.225, 0.265], [x, 0.61, -0.255], 'linen')
}

function dumpster(model: PropModel): void {
  for (const x of [-0.365, 0.365]) {
    for (const z of [-0.33, 0.33]) model.cylinder('dumpster-wheel', [0.145, 0.15, 0.085], [x, 0.075, z], 'asphalt', { axis: 'z' })
  }
  model.profile('dumpster-shell', [[-0.39, 0.135], [0.39, 0.135], [0.47, 0.73], [-0.47, 0.73]], 0.87, [0, 0, 0], 'blue', true)
  model.box('dumpster-top-rim', [1, 0.095, 0.95], [0, 0.744, 0], 'blue')
  for (const x of [-0.245, 0.245]) model.box('dumpster-hinged-lid', [0.477, 0.082, 0.941], [x, 0.83, 0], 'charcoal', 0.12)
  model.box('recycling-label', [0.28, 0.16, 0.017], [0, 0.57, 0.448], 'label')
  for (const x of [-0.30, 0.30]) model.box('dumpster-lift-pocket', [0.142, 0.068, 0.07], [x, 0.51, 0.442], 'charcoal')
}

function litterBin(model: PropModel): void {
  model.cylinder('litter-bin-foot', [0.86, 0.09, 0.86], [0, 0.045, 0], 'charcoal')
  model.cylinder('litter-bin-shell', [0.88, 0.75, 0.88], [0, 0.48, 0], 'green', { bottom: 0.87 })
  model.ring('litter-bin-rim', [1, 0.45, 1], [0, 0.875, 0], 'steel')
  model.cylinder('litter-bin-recess', [0.62, 0.029, 0.62], [0, 0.852, 0], 'asphalt')
  model.box('litter-bin-label', [0.29, 0.16, 0.026], [0, 0.62, 0.437], 'label')
}

function cargoContainer(model: PropModel): void {
  model.box('container-shell', [0.93, 0.86, 0.89], [0, 0.50, -0.015], 'paint')
  for (const y of [0.049, 0.956]) model.box('container-frame', [1, 0.098, 1], [0, y, 0], 'charcoal')
  for (const x of [-0.457, 0.457]) {
    for (const z of [-0.454, 0.454]) model.box('container-corner-casting', [0.087, 0.90, 0.087], [x, 0.50, z], 'steel')
  }
  for (let x = -0.38; x <= 0.39; x += 0.11) {
    model.box('container-corrugation', [0.065, 0.82, 0.038], [x, 0.51, -0.459], 'paint')
  }
  for (const x of [-0.218, 0.218]) {
    model.box('container-door', [0.423, 0.82, 0.045], [x, 0.51, 0.453], 'paint')
    model.cylinder('container-lock-rod', [0.025, 0.76, 0.025], [x + 0.09, 0.51, 0.493], 'steel')
    model.box('container-door-latch', [0.11, 0.033, 0.022], [x + 0.04, 0.46, 0.503], 'steel')
  }
}

function parcels(model: PropModel): void {
  model.box('shipping-carton', [1, 0.50, 0.94], [0, 0.25, 0], 'cardboard')
  model.box('stacked-shipping-carton', [0.66, 0.44, 0.67], [-0.095, 0.72, -0.03], 'cardboard')
  model.box('parcel-sealing-tape', [0.12, 0.016, 0.67], [-0.095, 0.945, -0.03], 'tape')
  model.box('parcel-address-label', [0.20, 0.014, 0.17], [0.09, 0.948, -0.04], 'label')
  model.box('parcel-side-label', [0.25, 0.16, 0.014], [0.25, 0.34, 0.477], 'label')
}

function sink(model: PropModel): void {
  model.box('sink-plinth', [0.86, 0.11, 0.80], [0, 0.055, 0], 'charcoal')
  model.box('sink-base-cabinet', [0.95, 0.56, 0.89], [0, 0.38, 0], 'oak')
  model.box('sink-basin', [0.68, 0.05, 0.53], [0, 0.672, 0.04], 'steel')
  for (const x of [-0.422, 0.422]) model.box('sink-side-ledger', [0.156, 0.086, 0.98], [x, 0.717, 0], 'porcelain')
  for (const z of [-0.385, 0.385]) model.box('sink-counter-rim', [0.69, 0.086, 0.21], [0, 0.717, z], 'porcelain')
  model.cylinder('faucet-stem', [0.065, 0.26, 0.065], [0.15, 0.87, -0.33], 'steel')
  model.beam('faucet-spout', [0.15, 0.98, -0.33], [0.15, 0.98, -0.12], 0.054, 'steel')
}

function streetLamp(model: PropModel): void {
  model.cylinder('streetlamp-bolt-flange', [0.38, 0.065, 0.50], [-0.24, 0.0325, 0], 'steel')
  model.cylinder('streetlamp-tapered-pole', [0.12, 0.90, 0.12], [-0.24, 0.486, 0], 'charcoal', { top: 0.57 })
  model.beam('streetlamp-cantilever', [-0.24, 0.89, 0], [0.23, 0.98, 0], 0.049, 'charcoal')
  model.profile('streetlamp-hood', [[-0.15, -0.023], [0.18, -0.023], [0.16, 0.020], [-0.11, 0.025]], 0.33, [0.25, 0.975, 0], 'charcoal')
  model.box('streetlamp-led-diffuser', [0.27, 0.022, 0.26], [0.26, 0.945, 0], 'led')
  const reach = Math.max(2.8, model.prop.sizeMm.height * 0.00135)
  model.light([0.26, 0.925, 0], warmWhite, 12, reach)
}


function servingTray(model: PropModel): void {
  model.box('cafeteria-tray', [1, 0.12, 1], [0, 0.06, 0], 'charcoal')
  model.cylinder('ceramic-plate', [0.58, 0.12, 0.65], [-0.13, 0.158, 0], 'porcelain', { bottom: 0.78 })
  model.cylinder('paper-coffee-cup', [0.26, 0.69, 0.31], [0.30, 0.464, -0.22], 'cardboard', { bottom: 0.76 })
  model.cylinder('coffee-cup-lid', [0.27, 0.103, 0.32], [0.30, 0.86, -0.22], 'charcoal')
  model.box('folded-napkin', [0.20, 0.045, 0.35], [0.31, 0.143, 0.24], 'linen')
  model.box('tray-spoon-handle', [0.031, 0.027, 0.28], [0.31, 0.178, 0.22], 'steel')
}

function busShelter(model: PropModel): void {
  for (const x of [-0.448, 0.448]) {
    model.box('shelter-anchor', [0.10, 0.043, 0.15], [x, 0.0215, -0.368], 'steel')
    model.box('shelter-upright', [0.055, 0.95, 0.067], [x, 0.48, -0.37], 'charcoal')
  }
  model.box('shelter-front-post', [0.055, 0.92, 0.062], [0.448, 0.47, 0.384], 'charcoal')
  model.box('shelter-glass-back', [0.88, 0.75, 0.022], [0, 0.525, -0.37], 'glass')
  model.box('shelter-glass-side', [0.021, 0.75, 0.75], [0.448, 0.525, 0], 'glass')
  model.box('bus-shelter-canopy', [1, 0.066, 1], [0, 0.963, 0], 'charcoal')
  model.box('bus-shelter-route-board', [0.39, 0.10, 0.021], [-0.23, 0.82, -0.345], 'blue')
  model.box('bus-route-mark', [0.245, 0.024, 0.012], [-0.23, 0.82, -0.327], 'label')
  model.box('shelter-bench', [0.65, 0.049, 0.32], [-0.036, 0.35, -0.195], 'oak')
  for (const x of [-0.27, 0.22]) model.box('shelter-bench-leg', [0.057, 0.35, 0.20], [x, 0.175, -0.20], 'steel')
}

function workbench(model: PropModel): void {
  for (const x of [-0.405, 0.405]) {
    for (const z of [-0.385, 0.385]) model.box('workbench-angle-leg', [0.080, 0.66, 0.075], [x, 0.33, z], 'charcoal')
  }
  model.box('workbench-bottom-shelf', [0.89, 0.05, 0.83], [0, 0.21, 0], 'steel')
  model.box('workbench-maple-top', [1, 0.11, 1], [0, 0.682, 0], 'oak')
  model.box('bench-vise-base', [0.31, 0.062, 0.26], [0.289, 0.765, 0.21], 'blue')
  for (const x of [0.19, 0.381]) model.box('bench-vise-jaw', [0.102, 0.157, 0.193], [x, 0.86, 0.21], 'steel')
  model.cylinder('bench-vise-screw', [0.012, 0.017, 0.24], [0.37, 0.835, 0.274], 'steel', { axis: 'z' })
}

function condenser(model: PropModel): void {
  for (const x of [-0.32, 0.32]) model.box('condenser-mounting-rail', [0.17, 0.085, 0.97], [x, 0.0425, 0], 'charcoal')
  model.box('condenser-cabinet', [1, 0.82, 0.91], [0, 0.49, 0], 'steel')
  model.box('condenser-coil-recess', [0.73, 0.52, 0.027], [-0.053, 0.50, 0.465], 'charcoal')
  for (let y = 0.28; y < 0.76; y += 0.067) {
    model.box('condenser-louver', [0.72, 0.029, 0.052], [-0.053, y, 0.482], 'steel', -0.28)
  }
  model.cylinder('condenser-fan-recess', [0.64, 0.024, 0.64], [-0.10, 0.91, 0], 'charcoal')
  model.ring('condenser-fan-guard', [0.68, 0.21, 0.68], [-0.10, 0.926, 0], 'steel')
  for (const z of [-0.17, -0.085, 0, 0.085, 0.17]) model.box('condenser-guard-bar', [0.54, 0.014, 0.018], [-0.10, 0.93, z], 'steel')
}

function toolCabinet(model: PropModel): void {
  model.box('tool-cabinet-plinth', [0.88, 0.078, 0.84], [0, 0.039, 0], 'asphalt')
  model.box('tool-cabinet-body', [1, 0.59, 1], [0, 0.362, 0], 'paint')
  for (const y of [0.24, 0.41, 0.58]) {
    model.box('tool-drawer', [0.84, 0.15, 0.05], [0, y, 0.50], 'paint')
    model.box('tool-drawer-pull', [0.47, 0.028, 0.035], [0, y + 0.034, 0.539], 'steel')
  }
  model.box('tool-pegboard', [0.97, 0.345, 0.083], [0, 0.812, -0.438], 'charcoal')
  for (const x of [-0.315, -0.105, 0.12, 0.325]) {
    model.box('pegboard-tool-handle', [0.045, 0.18, 0.039], [x, 0.807, -0.377], 'steel')
    model.box('pegboard-tool-head', [0.10, 0.041, 0.059], [x, 0.901, -0.367], 'safety')
  }
}

function treeGrate(model: PropModel): void {
  model.box('tree-pit-curb', [0.76, 0.084, 0.76], [0, 0.042, 0], 'concrete')
  model.box('tree-pit-soil', [0.66, 0.029, 0.66], [0, 0.081, 0], 'soil')
  for (const edge of [-0.335, 0.335]) {
    model.box('square-tree-grate-frame', [0.70, 0.024, 0.033], [0, 0.101, edge], 'charcoal')
    model.box('square-tree-grate-frame', [0.033, 0.024, 0.68], [edge, 0.101, 0], 'charcoal')
    for (const offset of [-0.255, -0.17, -0.085, 0, 0.085, 0.17, 0.255]) {
      model.box('tree-grate-slot-bar', [0.022, 0.020, 0.24], [offset, 0.105, edge * 0.64], 'charcoal')
    }
    model.box('tree-grate-infill-bar', [0.24, 0.020, 0.020], [edge * 0.64, 0.105, 0], 'charcoal')
  }
}

function streetTree(model: PropModel, kind: 'pine' | 'broadleaf' | 'willow' | 'bare'): void {
  treeGrate(model)
  model.cylinder('street-tree-trunk', [0.143, 0.65, 0.146], [0, 0.413, 0], 'bark', { top: 0.58 })
  const seed = model.prop.modelSeed
  if (kind === 'pine') {
    const angle = seed === undefined ? 0 : treeVariation(seed, 89) * tau
    const sway = seed === undefined ? 0 : 0.04 + treeVariation(seed, 241) * 0.08
    for (let level = 0; level < 3; level++) {
      const width = (0.89 - level * 0.196) * (seed === undefined ? 1 : 0.92 + treeVariation(seed, level * 347 + 479) * 0.16)
      const offset = sway * level / 2
      model.foliage('trimmed-conifer-crown', [width, 0.405, width],
        [offset * Math.cos(angle), 0.549 + 0.156 * level, offset * Math.sin(angle)],
        conifer, angle + level * 1.76, (level - 1) * .09, true)
    }
    return
  }
  const angle = (seed === undefined || kind === 'bare' ? model.view.rand() : treeVariation(seed, 89)) * tau
  const palette = seed === undefined ? parkGreen : streetPalettes[seed % streetPalettes.length]
  for (let limb = 0; limb < 5; limb++) {
    const direction = angle + limb * Math.PI * 2 / 5
    const x = Math.cos(direction) * 0.29
    const z = Math.sin(direction) * 0.29
    const y = 0.70 + 0.066 * (limb % 3)
    model.beam('street-tree-limb', [0, 0.43 + limb * 0.023, 0], [x, y, z], 0.045, 'bark')
    if (kind === 'bare') {
      model.beam('bare-sapling-twig', [x * 0.76, y - 0.03, z * 0.76], [x * 1.28, y + 0.16, z * 1.28], 0.024, 'bark')
    } else {
      model.foliage('street-tree-leaf-cluster', [0.54, 0.41, 0.53], [x, y + 0.045, z], palette, direction, -.04)
      if (kind === 'willow') model.foliage('weeping-willow-frond', [0.26, 0.49, 0.28], [x * 1.3, y - 0.15, z * 1.3],
        palette, direction + .7, -.12)
    }
  }
  if (kind === 'bare') {
    for (const x of [-0.19, 0.19]) model.box('sapling-stake', [0.038, 0.48, 0.05], [x, 0.34, 0], 'oak')
    model.box('sapling-support-tie', [0.39, 0.039, 0.053], [0, 0.49, 0.039], 'charcoal')
  } else {
    model.foliage('street-tree-crown', [0.63, 0.42, 0.64], [0, 0.88, 0], palette, angle, .08)
    for (let i = 0; i < 2; i++) {
      const side = angle + i * Math.PI
      model.foliage('street-tree-leaf-cluster', [.37, .28, .38], [Math.cos(side) * .16, .96 - i * .045, Math.sin(side) * .16],
        palette, side, .12)
    }
  }
}

function planter(model: PropModel, height: number): void {
  model.box('recessed-planter-foot', [0.91, height * 0.20, 0.89], [0, height * 0.10, 0], 'charcoal')
  model.box('precast-planter', [0.99, height * 0.81, 0.96], [0, height * 0.575, 0], 'concrete')
  model.box('planter-soil', [0.86, height * 0.10, 0.83], [0, height * 0.99, 0], 'soil')
  for (const z of [-0.453, 0.453]) model.box('planter-coping', [1, height * 0.13, 0.09], [0, height, z], 'concrete')
  for (const x of [-0.453, 0.453]) model.box('planter-coping', [0.09, height * 0.13, 0.83], [x, height, 0], 'concrete')
}

function hedge(model: PropModel): void {
  planter(model, 0.28)
  const seed = model.prop.modelSeed
  const palette = seed !== undefined && seed % 3 === 1 ? springLime : parkGreen
  const phase = (seed === undefined ? model.view.rand() : treeVariation(seed, 89)) * tau
  for (let i = -1; i <= 1; i++) {
    const x = i * .27, angle = phase + i * 2.4
    model.foliage('clipped-hedge', [.48, .68, .79], [x, .57, 0], palette, angle)
    model.foliage('hedge-new-growth', [.41, .25, .70], [x, .84 + Math.sin(angle) * .027, 0], palette, angle + 1, .13)
  }
}

function plantBed(model: PropModel, kind: 'fern' | 'grass' | 'flowers' | 'groundcover'): void {
  const height = kind === 'groundcover' ? 0.68 : 0.29
  planter(model, height)
  const count = model.view.quality === 'high' ? 9 : 6
  for (let i = 0; i < count; i++) {
    const angle = i * Math.PI * 2 / count + model.view.rand() * 0.22
    const x = Math.cos(angle) * 0.31
    const z = Math.sin(angle) * 0.31
    const y = height + 0.25 + model.view.rand() * (kind === 'groundcover' ? 0.05 : 0.37)
    if (kind === 'groundcover') {
      model.facet('planter-groundcover', [0.29, 0.46, 0.28], [x, y - 0.13, z], i % 2 ? 'leafTip' : 'leaf')
    } else {
      const finish = i % 2 ? 'leafTip' : 'leaf'
      const start: Vec3 = [x * 0.35, height, z * 0.35]
      model.beam(kind === 'grass' ? 'ornamental-grass-blade' : 'planter-stem', start, [x, y, z], kind === 'grass' ? 0.028 : 0.034, finish)
      if (kind === 'fern') model.facet('fern-frond', [0.27, 0.12, 0.29], [x, y - 0.08, z], finish)
      if (kind === 'flowers') model.facet('flower-bed-bloom', [0.17, 0.13, 0.17], [x, y, z], i % 3 ? 'bloom' : 'safety')
    }
  }
}

function jerseyBarrier(model: PropModel): void {
  model.profile('jersey-barrier-profile', [[-0.5, 0], [0.5, 0], [0.5, 0.14], [0.28, 0.38], [0.15, 0.90], [0.11, 1],
    [-0.11, 1], [-0.15, 0.90], [-0.28, 0.38], [-0.5, 0.14]], 1, [0, 0, 0], 'concrete', true)
  for (const x of [-0.34, 0, 0.34]) {
    model.box('barrier-reflector', [0.16, 0.095, 0.019], [x, 0.62, 0.235], 'safety', -0.23)
  }
  model.box('barrier-lifting-insert', [0.18, 0.016, 0.093], [0, 1.003, 0], 'steel')
}

function compactCar(model: PropModel): void {
  const body: Outline = [[-0.51, 0.24], [-0.51, 0.49], [-0.43, 0.61], [-0.27, 0.67], [0.27, 0.67],
    [0.43, 0.59], [0.52, 0.48], [0.52, 0.30], [0.46, 0.25]]
  model.profile('compact-car-body', body, 0.81, [0, 0, 0], 'paint')
  model.profile('compact-car-window-band', [[-0.34, 0.65], [-0.21, 0.93], [-0.10, 0.99], [0.14, 0.98],
    [0.25, 0.88], [0.37, 0.65]], 0.72, [0, 0, 0], 'glazing')
  model.profile('compact-car-roof', [[-0.23, 0.93], [-0.12, 1.01], [0.12, 1.01], [0.24, 0.96], [0.17, 0.94], [-0.17, 0.94]],
    0.73, [0, 0, 0], 'paint')
  for (const z of [-0.42, 0.42]) {
    for (const x of [-0.332, 0.331]) {
      model.cylinder('car-tire', [0.309, 0.408, 0.152], [x, 0.204, z], 'asphalt', { axis: 'z' })
      model.cylinder('car-alloy-wheel', [0.196, 0.251, 0.023], [x, 0.204, z * 1.183], 'steel', { axis: 'z' })
    }
    model.box('car-window-pillar', [0.036, 0.276, 0.019], [0.02, 0.801, z * 0.86], 'charcoal')
    model.box('car-door-handle', [0.09, 0.028, 0.024], [0.04, 0.56, z * 0.977], 'steel')
    model.box('car-side-mirror', [0.073, 0.081, 0.11], [0.25, 0.68, z * 1.05], 'paint')
    model.box('car-headlight', [0.041, 0.087, 0.20], [0.50, 0.491, z * 0.65], 'label')
    model.box('car-tail-light', [0.028, 0.081, 0.17], [-0.511, 0.49, z * 0.67], 'tailLight')
  }
  model.box('car-front-grille', [0.021, 0.117, 0.42], [0.527, 0.413, 0], 'charcoal')
}

function eventCanopy(model: PropModel): void {
  for (const x of [-0.444, 0.444]) {
    for (const z of [-0.445, 0.445]) {
      model.box('canopy-foot', [0.109, 0.052, 0.11], [x, 0.026, z], 'charcoal')
      model.box('canopy-aluminum-upright', [0.048, 0.78, 0.048], [x, 0.411, z], 'steel')
    }
  }
  model.profile('event-canopy-roof', [[-0.5, 0.78], [-0.24, 0.98], [0.24, 0.98], [0.5, 0.78], [0.5, 0.74], [-0.5, 0.74]],
    1, [0, 0, 0], 'fabric', true)
  for (const z of [-0.486, 0.486]) model.box('canopy-fabric-valance', [0.97, 0.075, 0.032], [0, 0.761, z], 'blue')
}

function patioHeater(model: PropModel): void {
  model.box('fire-table-foot', [0.91, 0.15, 0.87], [0, 0.075, 0], 'charcoal')
  model.box('fire-table-cabinet', [0.98, 0.42, 0.96], [0, 0.335, 0], 'concrete')
  model.box('fire-table-inset-bed', [0.56, 0.026, 0.51], [0, 0.55, 0], 'asphalt')
  for (const x of [-0.38, 0.38]) model.box('fire-table-quartz-edge', [0.23, 0.105, 0.98], [x, 0.562, 0], 'porcelain')
  for (const z of [-0.365, 0.365]) model.box('fire-table-quartz-edge', [0.54, 0.105, 0.25], [0, 0.562, z], 'porcelain')
  for (const x of [-0.175, 0, 0.175]) {
    model.facet('fire-table-ember', [0.16, x === 0 ? 0.39 : 0.27, 0.18], [x, 0.707, 0], 'ember')
  }
  model.light([0, 0.76, 0.07], '#ffb164', 3.6, 3.4, 0.17)
  model.flickerEmbers()
}

function exerciseMat(model: PropModel): void {
  model.box('unrolled-exercise-mat', [1, 0.10, 0.84], [0, 0.05, 0.055], 'fabric')
  model.cylinder('rolled-exercise-mat', [1, 0.81, 0.49], [0, 0.482, -0.24], 'fabric', { axis: 'x' })
  for (const x of [-0.30, 0.30]) model.cylinder('exercise-mat-strap', [0.068, 0.84, 0.51], [x, 0.482, -0.24], 'charcoal', { axis: 'x' })
  model.cylinder('exercise-mat-roll-core', [0.014, 0.38, 0.22], [0.504, 0.482, -0.24], 'label', { axis: 'x' })
}

function transitSign(model: PropModel): void {
  model.box('transit-sign-anchor', [0.40, 0.078, 0.76], [0, 0.039, 0], 'concrete')
  model.box('transit-sign-post', [0.105, 0.82, 0.17], [0, 0.45, 0], 'steel')
  model.box('transit-sign-panel', [0.99, 0.25, 0.12], [0, 0.871, 0], 'blue')
  model.profile('transit-direction-arrow', [[-0.22, -0.024], [0.06, -0.024], [0.06, -0.073], [0.23, 0],
    [0.06, 0.073], [0.06, 0.024], [-0.22, 0.024]], 0.019, [0.14, 0.87, 0.069], 'label')
  model.box('transit-route-id', [0.10, 0.10, 0.02], [-0.31, 0.871, 0.069], 'safety')
}

function backpack(model: PropModel): void {
  model.profile('commuter-backpack-shell', [[-0.40, 0], [0.40, 0], [0.43, 0.17], [0.39, 0.74],
    [0.25, 0.88], [-0.25, 0.88], [-0.39, 0.74], [-0.43, 0.17]], 0.74, [0, 0, 0], 'fabric')
  model.box('backpack-zip-pocket', [0.53, 0.42, 0.16], [0.02, 0.327, 0.40], 'blue')
  model.box('backpack-zip-track', [0.49, 0.031, 0.031], [0.02, 0.49, 0.495], 'charcoal')
  model.box('backpack-zip-pull', [0.064, 0.059, 0.033], [0.17, 0.467, 0.509], 'steel')
  model.ring('backpack-grab-handle', [0.29, 0.23, 0.19], [0, 0.867, -0.05], 'charcoal', false)
  for (const x of [-0.24, 0.24]) model.box('backpack-padded-strap', [0.129, 0.64, 0.11], [x, 0.49, -0.39], 'charcoal', 0.071)
}

function tablet(model: PropModel): void {
  model.box('tablet-shell', [1, 0.68, 1], [0, 0.34, 0], 'charcoal')
  model.box('tablet-touchscreen', [0.91, 0.15, 0.89], [0, 0.755, 0], 'screen')
  model.box('tablet-map-waterfront', [0.67, 0.048, 0.14], [0.045, 0.847, -0.28], 'blue')
  for (const z of [-0.14, 0.08, 0.31]) model.box('tablet-map-street', [0.69, 0.041, 0.06], [-0.027, 0.848, z], 'display')
  for (const x of [-0.235, 0.075, 0.28]) model.box('tablet-map-cross-street', [0.039, 0.044, 0.48], [x, 0.849, 0.09], 'display')
  model.box('tablet-map-pin', [0.095, 0.071, 0.113], [0.18, 0.908, 0.05], 'safety')
}


function trafficBarrier(model: PropModel): void {
  for (const x of [-0.365, 0.365]) {
    model.box('traffic-barrier-weighted-foot', [0.164, 0.095, 1], [x, 0.0475, 0], 'asphalt')
    model.box('traffic-barrier-post', [0.073, 0.90, 0.125], [x, 0.50, 0], 'charcoal')
  }
  model.box('traffic-barrier-yellow-board', [1, 0.27, 0.11], [0, 0.675, 0.068], 'safety')
  for (const x of [-0.46, -0.301, -0.142, 0.017, 0.176, 0.335]) {
    model.profile('traffic-barrier-hazard-stripe', [[x, 0.544], [x + 0.065, 0.544], [x + 0.145, 0.806], [x + 0.08, 0.806]],
      0.012, [0, 0, 0.129], 'asphalt')
  }
  model.box('traffic-barrier-lower-brace', [0.80, 0.070, 0.074], [0, 0.323, 0], 'charcoal')
}

function parcelLocker(model: PropModel): void {
  model.box('parcel-locker-plinth', [0.94, 0.11, 0.93], [0, 0.055, 0], 'charcoal')
  model.box('parcel-locker-bank', [1, 0.86, 1], [0, 0.53, 0], 'blue')
  for (const x of [-0.364, -0.121, 0.121, 0.364]) {
    for (const y of [0.265, 0.50, 0.735]) {
      model.box('parcel-locker-door', [0.225, 0.219, 0.035], [x, y, 0.505], 'steel')
      model.box('parcel-locker-latch', [0.027, 0.052, 0.025], [x + 0.070, y, 0.532], 'charcoal')
    }
  }
  model.box('parcel-locker-header', [0.963, 0.074, 0.044], [0, 0.911, 0.506], 'safety')
}

function utilityHatch(model: PropModel): void {
  model.box('hatch-sidewalk-frame', [1, 0.48, 1], [0, 0.24, 0], 'concrete')
  model.box('hatch-recess', [0.88, 0.17, 0.88], [0, 0.542, 0], 'asphalt')
  model.box('utility-hatch-cover', [0.82, 0.22, 0.82], [0, 0.677, 0], 'steel')
  for (const x of [-0.22, 0, 0.22]) {
    for (const z of [-0.23, -0.08, 0.08, 0.23]) {
      model.box('utility-hatch-tread', [0.116, 0.048, 0.036], [x, 0.807, z], 'charcoal')
    }
  }
  for (const z of [-0.335, 0.335]) model.box('hatch-lifting-recess', [0.21, 0.022, 0.044], [0, 0.794, z], 'asphalt')
}

function civicSculpture(model: PropModel): void {
  model.box('sculpture-granite-plinth', [1, 0.191, 1], [0, 0.0955, 0], 'concrete')
  model.box('sculpture-anchor', [0.38, 0.145, 0.39], [0, 0.233, 0], 'charcoal')
  model.ring('civic-sculpture-loop', [0.78, 0.77, 0.67], [0.03, 0.676, 0], 'steel', false)
  model.beam('sculpture-diagonal', [-0.26, 0.365, 0.11], [0.32, 0.93, -0.12], 0.102, 'paint')
  model.box('sculpture-plaque', [0.21, 0.064, 0.017], [0.24, 0.12, 0.504], 'steel')
}

function ticketKiosk(model: PropModel): void {
  model.box('ticket-kiosk-base', [0.98, 0.10, 0.91], [0, 0.05, 0], 'charcoal')
  model.box('ticket-kiosk-cabinet', [0.85, 0.60, 0.75], [0, 0.38, 0], 'blue')
  model.box('ticket-kiosk-control-head', [1, 0.35, 0.81], [0, 0.79, -0.042], 'charcoal', -0.13)
  model.box('ticket-kiosk-touchscreen', [0.66, 0.22, 0.018], [-0.087, 0.84, 0.372], 'screen', -0.13)
  model.box('ticket-kiosk-card-reader', [0.125, 0.085, 0.048], [0.342, 0.797, 0.376], 'display')
  model.box('ticket-kiosk-ticket-slot', [0.43, 0.074, 0.029], [0, 0.48, 0.391], 'asphalt')
  model.box('ticket-kiosk-label-strip', [0.32, 0.032, 0.015], [0, 0.41, 0.386], 'label')
}

function bollardLight(model: PropModel): void {
  model.cylinder('bollard-light-base', [0.95, 0.075, 0.95], [0, 0.0375, 0], 'steel')
  model.cylinder('bollard-light-column', [0.75, 0.68, 0.75], [0, 0.41, 0], 'charcoal')
  model.cylinder('bollard-amber-diffuser', [0.70, 0.162, 0.70], [0, 0.826, 0], 'amber')
  model.cylinder('bollard-light-hood', [0.81, 0.104, 0.81], [0, 0.944, 0], 'charcoal')
  model.light([0, 0.858, 0], sodiumAmber, 3.2, 3.6)
}

function pathLights(model: PropModel): void {
  const markers = [[-0.27, 0.11, 0.49], [0.26, -0.21, 0.74], [0.22, 0.25, 0.39]] as const
  for (const [x, z, height] of markers) {
    model.box('path-light-anchor', [0.34, 0.088, 0.32], [x, 0.044, z], 'concrete')
    model.box('path-light-pedestal', [0.21, height, 0.21], [x, 0.075 + height / 2, z], 'charcoal')
    model.box('path-light-diffuser', [0.18, 0.102, 0.18], [x, 0.107 + height, z], 'led')
    model.box('path-light-visor', [0.24, 0.047, 0.24], [x, 0.174 + height, z], 'steel')
  }
  model.light([0.26, 0.84, -0.21], warmWhite, 2.6, 2.9)
}

function waterCooler(model: PropModel): void {
  model.box('cooler-foot', [0.86, 0.073, 0.88], [0, 0.0365, 0], 'charcoal')
  model.box('cooler-dispenser', [0.94, 0.57, 0.89], [0, 0.345, 0], 'porcelain')
  model.box('cooler-dispense-recess', [0.50, 0.22, 0.021], [0, 0.445, 0.453], 'charcoal')
  model.box('cooler-drip-tray', [0.53, 0.036, 0.19], [0, 0.326, 0.483], 'steel')
  for (const x of [-0.145, 0.145]) model.box('cooler-tap', [0.098, 0.061, 0.085], [x, 0.50, 0.482], x < 0 ? 'blue' : 'paint')
  model.cylinder('cooler-neck', [0.33, 0.12, 0.33], [0, 0.66, 0], 'blue')
  model.cylinder('water-cooler-bottle', [0.69, 0.33, 0.69], [0, 0.825, 0], 'water', { bottom: 0.68 })
  model.cylinder('cooler-bottle-rib', [0.71, 0.044, 0.71], [0, 0.935, 0], 'water')
}

function fountain(model: PropModel): void {
  model.box('fountain-plinth', [1, 0.11, 1], [0, 0.055, 0], 'concrete')
  model.box('fountain-basin-floor', [0.87, 0.09, 0.88], [0, 0.135, 0], 'blue')
  for (const x of [-0.446, 0.446]) model.box('fountain-coping', [0.107, 0.27, 1], [x, 0.204, 0], 'concrete')
  for (const z of [-0.446, 0.446]) model.box('fountain-coping', [0.79, 0.27, 0.107], [0, 0.204, z], 'concrete')
  model.box('fountain-water', [0.78, 0.019, 0.78], [0, 0.267, 0], 'water')
  model.cylinder('fountain-nozzle', [0.13, 0.32, 0.13], [0, 0.38, 0], 'steel', { top: 0.72 })
  model.cylinder('fountain-center-jet', [0.052, 0.49, 0.052], [0, 0.755, 0], 'water', { top: 0.55 })
}

function parkingBollard(model: PropModel): void {
  model.cylinder('parking-bollard-flange', [1, 0.083, 1], [0, 0.0415, 0], 'steel')
  model.cylinder('parking-bollard-post', [0.73, 0.83, 0.73], [0, 0.48, 0], 'safety')
  model.cylinder('parking-bollard-reflector', [0.755, 0.15, 0.755], [0, 0.731, 0], 'charcoal')
  model.cylinder('parking-bollard-cap', [0.73, 0.11, 0.73], [0, 0.94, 0], 'safety', { top: 0.57 })
}

function bicycleRack(model: PropModel): void {
  const hoop: Outline = [[-0.44, 0.078], [-0.44, 0.73], [-0.36, 0.91], [-0.22, 1], [0.22, 1], [0.36, 0.91], [0.44, 0.73],
    [0.44, 0.078], [0.335, 0.078], [0.335, 0.70], [0.275, 0.84], [0.18, 0.895], [-0.18, 0.895], [-0.275, 0.84],
    [-0.335, 0.70], [-0.335, 0.078]]
  for (const x of [-0.38, 0, 0.38]) {
    model.profile('bike-rack-steel-hoop', hoop, 0.065, [x, 0, 0], 'steel', true)
    for (const z of [-0.387, 0.387]) model.box('bike-rack-anchor', [0.15, 0.087, 0.23], [x, 0.0435, z], 'charcoal')
  }
}

function concreteBench(model: PropModel): void {
  for (const x of [-0.36, 0.36]) {
    model.box('cast-concrete-bench-pier', [0.21, 0.77, 0.82], [x, 0.385, 0], 'concrete')
  }
  model.box('cast-concrete-seat-slab', [1, 0.23, 1], [0, 0.822, 0], 'concrete')
  for (const z of [-0.245, 0, 0.245]) model.box('bench-inset-wood-strip', [0.79, 0.052, 0.21], [0, 0.953, z], 'oak')
}

function utilityEnclosure(model: PropModel): void {
  model.box('enclosure-concrete-sill', [1, 0.09, 1], [0, 0.045, 0], 'concrete')
  for (const x of [-0.456, 0.456]) {
    for (const z of [-0.456, 0.456]) model.box('enclosure-galvanized-post', [0.059, 0.92, 0.059], [x, 0.54, z], 'steel')
    for (const y of [0.13, 0.955]) model.box('enclosure-side-rail', [0.046, 0.048, 0.92], [x, y, 0], 'steel')
  }
  for (const z of [-0.456, 0.456]) {
    for (const y of [0.13, 0.955]) model.box('enclosure-end-rail', [0.92, 0.048, 0.046], [0, y, z], 'steel')
  }
  const divisions = model.view.quality === 'high' ? 11 : 7
  const wires: number[] = []
  for (let lane = 1 - divisions; lane < divisions; lane++) {
    const shift = lane / divisions
    const start = Math.max(0, -shift)
    const end = Math.min(1, 1 - shift)
    const y1 = 0.13 + 0.825 * start
    const y2 = 0.13 + 0.825 * end
    for (const direction of [-1, 1]) {
      const a = 0.91 * (start + shift - 0.5) * direction
      const b = 0.91 * (end + shift - 0.5) * direction
      for (const side of [-0.456, 0.456]) wires.push(a, y1, side, b, y2, side, side, y1, a, side, y2, b)
    }
  }
  const { three } = model
  const geometry = new three.BufferGeometry().setAttribute('position', new three.Float32BufferAttribute(wires, 3))
  const fence = new three.LineSegments(geometry, new three.LineBasicMaterial({ color: '#818d90' }))
  fence.name = 'utility-chain-link'
  model.group.add(fence)
  model.box('enclosure-sliding-gate-stile', [0.054, 0.83, 0.054], [0.15, 0.54, 0.462], 'steel')
  model.box('enclosure-gate-latch', [0.165, 0.061, 0.043], [0.124, 0.52, 0.502], 'safety')
}

function tieDown(model: PropModel): void {
  model.box('tie-down-backplate', [1, 0.23, 1], [0, 0.115, 0], 'charcoal')
  model.box('tie-down-hinge', [0.50, 0.33, 0.18], [0, 0.267, -0.234], 'steel')
  model.ring('tie-down-steel-ring', [0.79, 0.66, 0.66], [0, 0.581, 0.028], 'steel', false)
  for (const x of [-0.38, 0.38]) model.cylinder('tie-down-anchor-bolt', [0.12, 0.16, 0.12], [x, 0.226, 0.32], 'steel')
}

function utilityCabinet(model: PropModel): void {
  model.box('utility-cabinet-plinth', [0.92, 0.12, 0.90], [0, 0.06, 0], 'charcoal')
  model.box('utility-cabinet-shell', [1, 0.78, 1], [0, 0.50, 0], 'green')
  model.box('utility-cabinet-hinged-door', [0.87, 0.70, 0.046], [0, 0.51, 0.507], 'green')
  model.box('utility-cabinet-pull', [0.047, 0.14, 0.029], [0.321, 0.49, 0.544], 'steel')
  const texture = model.view.embeddedTexture
  if (texture) model.material('label').map = texture
  if (model.prop.volumeKind === 'flat' || model.prop.sizeMm.height === 0) {
    model.box('utility-cabinet-label', [0.88, 0.018, 0.87], [0, 0.899, 0], 'label')
  } else {
    const size: Vec3 = texture ? [0.70, 0.53, 0.015] : [0.29, 0.14, 0.015]
    model.box('utility-cabinet-label', size, [-0.042, 0.57, 0.540], 'label')
  }
}

function modernStreetLamp(model: PropModel): void {
  model.cylinder('streetlamp-bolt-flange', [0.31, 0.07, 0.31], [0, 0.035, 0], 'steel')
  model.cylinder('streetlamp-modern-round-pole', [0.095, 0.82, 0.095], [0, 0.44, 0], 'charcoal', { top: 0.72 })
  model.beam('streetlamp-arc-arm', [-0.012, 0.82, 0], [0.29, 0.91, 0], 0.042, 'charcoal')
  model.box('streetlamp-modern-head', [0.34, 0.068, 0.18], [0.31, 0.91, 0], 'charcoal')
  const lit = model.prop.glow !== null
  model.box('streetlamp-led-diffuser', [0.27, 0.018, 0.13], [0.31, 0.866, 0], lit ? 'led' : 'lamp-glass')
  if (lit) {
    const reach = Math.max(2.8, model.prop.sizeMm.height * 0.00135)
    model.light([0.31, 0.855, 0], warmWhite, 8, reach)
  }
}

function stoneWell(model: PropModel): void {
  model.cylinder('stone-well-round-foundation', [0.92, 0.12, 0.92], [0, 0.06, 0], 'concrete')
  model.ring('stone-well-carved-coping', [0.88, 0.25, 0.88], [0, 0.23, 0], 'concrete')
  model.cylinder('stone-well-pale-blue-water-pool', [0.67, 0.022, 0.67], [0, 0.16, 0], 'water')
  model.cylinder('stone-well-metal-outlet-column', [0.074, 0.43, 0.074], [0, 0.38, 0], 'steel', { top: 0.76 })
  model.beam('stone-well-drinking-spout', [0, 0.54, 0], [0.16, 0.54, 0], 0.035, 'steel')
}

function modernHandcart(model: PropModel): void {
  model.box('handcart-steel-platform', [0.83, 0.075, 0.67], [0, 0.31, 0], 'steel')
  model.box('handcart-platform-grip', [0.76, 0.018, 0.58], [0, 0.357, 0], 'charcoal')
  for (const x of [-0.34, 0.34]) {
    for (const z of [-0.29, 0.29]) {
      model.cylinder('handcart-rubber-wheel', [0.31, 0.31, 0.075], [x, 0.16, z], 'charcoal', { axis: 'z' })
      model.cylinder('handcart-wheel-hub', [0.105, 0.105, 0.082], [x, 0.16, z * 1.04], 'steel', { axis: 'z' })
    }
  }
  for (const x of [-0.34, 0.34]) model.beam('handcart-push-handle', [x, 0.34, -0.29], [x, 0.84, -0.40], 0.035, 'charcoal')
  model.box('handcart-plastic-crate', [0.56, 0.30, 0.44], [0, 0.54, 0.015], 'blue')
  model.box('handcart-crate-rim', [0.59, 0.035, 0.47], [0, 0.705, 0.015], 'steel')
}

function modernNoticeBoard(model: PropModel): void {
  for (const x of [-0.39, 0.39]) {
    model.box('notice-board-aluminum-post', [0.055, 0.86, 0.055], [x, 0.43, 0], 'steel')
    model.cylinder('notice-board-post-foot', [0.14, 0.055, 0.14], [x, 0.0275, 0], 'charcoal')
  }
  model.box('notice-board-aluminum-frame', [0.82, 0.52, 0.09], [0, 0.57, 0.015], 'charcoal')
  model.box('notice-board-community-panel', [0.74, 0.44, 0.018], [0, 0.57, 0.067], 'label')
  model.box('notice-board-color-poster', [0.28, 0.29, 0.012], [-0.21, 0.58, 0.083], 'paint')
  model.box('notice-board-events-poster', [0.29, 0.30, 0.012], [0.20, 0.58, 0.084], 'blue')
  model.box('notice-board-poster-stripe', [0.21, 0.025, 0.014], [-0.21, 0.64, 0.092], 'safety')
  model.box('notice-board-roof-canopy', [0.98, 0.075, 0.26], [0, 0.89, -0.025], 'steel')
  model.box('notice-board-canopy-valance', [0.94, 0.055, 0.035], [0, 0.83, 0.09], 'charcoal')
}

function modernMetalFence(model: PropModel): void {
  for (const x of [-0.43, 0, 0.43]) {
    model.cylinder('metal-barrier-post-foot', [0.16, 0.045, 0.16], [x, 0.0225, 0], 'charcoal')
    model.cylinder('metal-barrier-post', [0.075, 0.82, 0.075], [x, 0.43, 0], 'paint', { top: 0.82 })
    model.cylinder('metal-barrier-post-cap', [0.10, 0.045, 0.10], [x, 0.85, 0], 'steel')
  }
  for (const y of [0.27, 0.59, 0.80]) model.beam('metal-barrier-horizontal-rail', [-0.45, y, 0], [0.45, y, 0], 0.042, 'paint')
}

function hayBaleLogisticsStack(model: PropModel): void {
  model.box('hay-bale-straw-roll', [0.77, 0.42, 0.58], [0, 0.21, 0], 'straw')
  model.box('hay-bale-twine-band-left', [0.035, 0.44, 0.60], [-0.20, 0.22, 0], 'oak')
  model.box('hay-bale-twine-band-right', [0.035, 0.44, 0.60], [0.20, 0.22, 0], 'oak')
  model.box('hay-bale-stacked-carton', [0.48, 0.34, 0.44], [0.12, 0.59, 0.025], 'cardboard')
  model.box('hay-bale-carton-tape', [0.07, 0.35, 0.45], [0.12, 0.59, 0.025], 'tape')
}

const builders: Record<PropCategory, (model: PropModel) => void> = {
  'trestle-table': model => desk(model, true),
  'watch-table': model => desk(model, false),
  'wooden-bench': parkBench,
  stool: taskChair,
  'counter-kitchen': reception,
  'stove-masonry': refrigerator,
  bed: platformBed,
  barrel: dumpster,
  'open-cask': litterBin,
  crate: cargoContainer,
  'grain-sack': parcels,
  cauldron: sink,
  lantern: streetLamp,
  'street-lamp': modernStreetLamp,
  'stone-well': stoneWell,
  handcart: modernHandcart,
  'notice-board': modernNoticeBoard,
  'wooden-fence': modernMetalFence,
  'hay-bale': hayBaleLogisticsStack,
  tableware: servingTray,
  'market-stall': busShelter,
  anvil: workbench,
  forge: condenser,
  'tool-rack': toolCabinet,
  'pine-tree': model => streetTree(model, 'pine'),
  'broadleaf-tree': model => streetTree(model, 'broadleaf'),
  'willow-tree': model => streetTree(model, 'willow'),
  'dead-tree': model => streetTree(model, 'bare'),
  shrub: hedge,
  fern: model => plantBed(model, 'fern'),
  'grass-tuft': model => plantBed(model, 'grass'),
  'flower-patch': model => plantBed(model, 'flowers'),
  boulder: jerseyBarrier,
  'fallen-log': compactCar,
  tent: eventCanopy,
  campfire: patioHeater,
  bedroll: exerciseMat,
  'trail-sign': transitSign,
  rucksack: backpack,
  'map-roll': tablet,
  'bridge-rail': trafficBarrier,
  sarcophagus: parcelLocker,
  'grave-slab': utilityHatch,
  'broken-statue': civicSculpture,
  'stone-altar': ticketKiosk,
  brazier: bollardLight,
  'candle-cluster': pathLights,
  'burial-urn': waterCooler,
  'ceremony-basin': fountain,
  'column-base': parkingBollard,
  'fallen-column': bicycleRack,
  'stone-bench': concreteBench,
  'rubble-pile': model => plantBed(model, 'groundcover'),
  'iron-cage': utilityEnclosure,
  'chain-ring': tieDown,
  generic: utilityCabinet,
}

export function buildModernUrbanProp(
  three: typeof THREE,
  prop: PropV2,
  view: PropBuildContext<THREE.Texture>,
): BuiltProp3D<THREE.Object3D> {
  const model = new PropModel(three, prop, view)
  builders[prop.category](model)
  return model.build()
}
