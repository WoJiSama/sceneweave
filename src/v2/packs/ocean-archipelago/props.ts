import type * as THREE from 'three'
import type { BuiltProp3D, BuiltPropLight, PropBuildContext, PropCategory, PropV2 } from '@sceneweave/core'

type Vec3 = readonly [x: number, y: number, z: number]
type Point = readonly [x: number, y: number]
type Axis = 'x' | 'y' | 'z'

const turn = Math.PI * 2
const amber = '#ffc07d'

type FinishOptions = THREE.MeshStandardMaterialParameters & { doubleSided?: boolean }

const finishes = {
  teak: { color: '#9d6641', roughness: 0.86 },
  driftwood: { color: '#c0a589', roughness: 0.94 },
  endgrain: { color: '#674936', roughness: 0.9 },
  bark: { color: '#796953', roughness: 0.94 },
  rope: { color: '#c9a67b', roughness: 0.96 },
  iron: { color: '#354049', roughness: 0.66, metalness: 0.56 },
  rust: { color: '#81543f', roughness: 0.82, metalness: 0.25 },
  brass: { color: '#c39452', roughness: 0.5, metalness: 0.54 },
  coal: { color: '#242b30', roughness: 0.91 },
  glass: { color: '#ffe6ab', roughness: 0.18, transparent: true, opacity: 0.32, depthWrite: false },
  flame: { color: '#ffae54', roughness: 0.38, emissive: amber, emissiveIntensity: 1.35 },
  ember: { color: '#b6401d', roughness: 0.57, emissive: '#e36a25', emissiveIntensity: 0.66 },
  blue: { color: '#227e99', roughness: 0.68 },
  red: { color: '#ba5043', roughness: 0.82, doubleSided: true },
  sail: { color: '#f4e5c7', roughness: 0.96, doubleSided: true },
  canvasBlue: { color: '#408b9a', roughness: 0.93, doubleSided: true },
  paper: { color: '#efd7a3', roughness: 0.91 },
  wax: { color: '#fff0d0', roughness: 0.79 },
  sandstone: { color: '#d9c8a7', roughness: 0.94 },
  basalt: { color: '#505a5d', roughness: 0.92 },
  coral: { color: '#de816e', roughness: 0.89 },
  terracotta: { color: '#b76649', roughness: 0.82 },
  basinWater: { color: '#53b6af', roughness: 0.18, metalness: 0.07 },
  palm: { color: '#427c3b', roughness: 0.83, doubleSided: true },
  leaf: { color: '#679843', roughness: 0.81, doubleSided: true },
  frondTip: { color: '#91b24f', roughness: 0.84, doubleSided: true },
  straw: { color: '#c3a45f', roughness: 0.97 },
  pink: { color: '#ed7d8f', roughness: 0.76 },
  pollen: { color: '#edbf55', roughness: 0.77 },
} satisfies Record<string, FinishOptions>

type Finish = keyof typeof finishes

interface Blade {
  base: Vec3
  tip: Vec3
  width: number
}

class PropModel {
  readonly group: THREE.Group
  readonly segments: number
  readonly lights: BuiltPropLight[] = []
  readonly animators: NonNullable<BuiltProp3D['animators']> = []
  private readonly materials = new Map<Finish, THREE.MeshStandardMaterial>()

  constructor(readonly three: typeof THREE, readonly prop: PropV2, readonly context: PropBuildContext<THREE.Texture>) {
    this.group = new three.Group()
    this.segments = context.quality === 'high' ? 24 : 12
  }

  private material(finish: Finish): THREE.MeshStandardMaterial {
    let material = this.materials.get(finish)
    if (!material) {
      const preset: FinishOptions = finishes[finish]
      const { doubleSided, ...parameters } = preset
      const tint = finish === 'teak' || finish === 'canvasBlue' ? this.prop.tint : undefined
      material = new this.three.MeshStandardMaterial({
        ...parameters,
        color: tint ?? parameters.color,
        side: doubleSided ? this.three.DoubleSide : this.three.FrontSide,
      })
      this.materials.set(finish, material)
    }
    return material
  }

  private mesh(name: string, geometry: THREE.BufferGeometry, at: Vec3, finish: Finish | THREE.MeshStandardMaterial): THREE.Mesh {
    const material = typeof finish === 'string' ? this.material(finish) : finish
    const mesh = new this.three.Mesh(geometry, material)
    mesh.name = name
    mesh.position.set(...at)
    mesh.castShadow = mesh.receiveShadow = !material.transparent
    this.group.add(mesh)
    return mesh
  }

  box(name: string, size: Vec3, at: Vec3, finish: Finish, rotation?: Vec3): void {
    const geometry = new this.three.BoxGeometry(...size)
    if (rotation) geometry.rotateX(rotation[0]).rotateY(rotation[1]).rotateZ(rotation[2])
    this.mesh(name, geometry, at, finish)
  }

  round(name: string, radius: number, height: number, at: Vec3, finish: Finish, topRadius = radius, axis: Axis = 'y'): void {
    const geometry = new this.three.CylinderGeometry(topRadius, radius, height, this.segments)
    this.mesh(name, this.orient(geometry, axis), at, finish)
  }

  lathe(name: string, profile: readonly Point[], at: Vec3, finish: Finish, axis: Axis = 'y'): void {
    const geometry = new this.three.LatheGeometry(profile.map(point => new this.three.Vector2(...point)), this.segments)
    this.mesh(name, this.orient(geometry, axis), at, finish)
  }

  private orient(geometry: THREE.BufferGeometry, axis: Axis): THREE.BufferGeometry {
    if (axis === 'x') geometry.rotateZ(-Math.PI / 2)
    if (axis === 'z') geometry.rotateX(Math.PI / 2)
    return geometry
  }

  hoop(name: string, radius: number, thickness: number, at: Vec3, finish: Finish, rotation: Vec3 = [0, 0, 0], stretch = 1): void {
    const geometry = new this.three.TorusGeometry(radius, thickness, 6, this.segments)
    geometry.scale(stretch, 1, 1).rotateX(rotation[0]).rotateY(rotation[1]).rotateZ(rotation[2])
    this.mesh(name, geometry, at, finish)
  }

  facet(name: string, size: Vec3, at: Vec3, finish: Finish, angle = 0, smooth = false): void {
    const detail = smooth && this.context.quality === 'high' ? 1 : 0
    const geometry = new this.three.IcosahedronGeometry(0.5, detail)
    geometry.rotateY(angle).scale(...size)
    this.mesh(name, geometry, at, finish)
  }

  rod(name: string, from: Vec3, to: Vec3, radius: number, finish: Finish, topRadius = radius): void {
    const start = new this.three.Vector3(...from)
    const direction = new this.three.Vector3(...to).sub(start)
    const geometry = new this.three.CylinderGeometry(topRadius, radius, direction.length(), this.segments / 3)
    const rotation = new this.three.Quaternion().setFromUnitVectors(new this.three.Vector3(0, 1, 0), direction.clone().normalize())
    geometry.applyQuaternion(rotation)
    this.mesh(name, geometry, start.addScaledVector(direction, 0.5).toArray(), finish)
  }

  tube(name: string, points: readonly Vec3[], radius: number, finish: Finish): void {
    const curve = new this.three.CatmullRomCurve3(points.map(point => new this.three.Vector3(...point)))
    const geometry = new this.three.TubeGeometry(curve, Math.max(this.segments, points.length * 2), radius, 6, false)
    this.mesh(name, geometry, [0, 0, 0], finish)
  }

  profile(name: string, [first, ...rest]: readonly Point[], depth: number, at: Vec3, finish: Finish, rotation?: Vec3): void {
    const shape = new this.three.Shape()
    shape.moveTo(...first)
    for (const point of rest) shape.lineTo(...point)
    shape.closePath()
    const geometry = new this.three.ExtrudeGeometry(shape, { depth, bevelEnabled: false })
    geometry.translate(0, 0, -depth / 2)
    if (rotation) geometry.rotateX(rotation[0]).rotateY(rotation[1]).rotateZ(rotation[2])
    this.mesh(name, geometry, at, finish)
  }

  patch(name: string, points: readonly Vec3[], indices: number[], finish: Finish): THREE.Mesh {
    const geometry = new this.three.BufferGeometry()
    geometry.setAttribute('position', new this.three.Float32BufferAttribute(points.flat(), 3))
    geometry.setIndex(indices)
    geometry.computeVertexNormals()
    return this.mesh(name, geometry, [0, 0, 0], finish)
  }

  leaves(name: string, blades: readonly Blade[], finish: Finish, windCrown = false): void {
    const points: Vec3[] = []
    const indices: number[] = []
    for (const { base, tip, width } of blades) {
      const dx = tip[0] - base[0]
      const dz = tip[2] - base[2]
      const spread = width * 0.5 / Math.hypot(dx, dz)
      const center: Vec3 = [base[0] + dx * 0.46, 0.54 * base[1] + 0.46 * tip[1], base[2] + dz * 0.46]
      const index = points.length
      points.push(base, [center[0] - dz * spread, center[1], center[2] + dx * spread], tip,
        [center[0] + dz * spread, center[1], center[2] - dx * spread], [center[0], center[1] + width * 0.18, center[2]])
      indices.push(index, index + 1, index + 4, index + 1, index + 2, index + 4,
        index + 2, index + 3, index + 4, index + 3, index, index + 4)
    }
    const mesh = this.patch(name, points, indices, finish)
    if (windCrown) mesh.userData.windCrown = true
  }

  chartSurface(width: number, depth: number, at: Vec3): void {
    const texture = this.context.embeddedTexture
    if (texture) {
      const geometry = new this.three.PlaneGeometry(width, depth).rotateX(-Math.PI / 2)
      const material = new this.three.MeshStandardMaterial({ map: texture, roughness: 0.91, alphaTest: 0.12 })
      this.mesh('navigation-chart', geometry, at, material)
      return
    }
    this.box('navigation-chart', [width, 0.012, depth], at, 'paper')
    this.facet('charted-reef', [width * 0.46, 0.005, depth * 0.58], [at[0] - width * 0.13, at[1] + 0.008, at[2] + 0.015], 'blue', 0.35)
    this.facet('charted-island', [width * 0.24, 0.006, depth * 0.35], [at[0] - width * 0.15, at[1] + 0.01, at[2] + 0.015], 'sandstone')
    for (const delta of [-0.28, 0.31]) {
      this.box('chart-grid-line', [width * 0.9, 0.003, 0.006], [at[0], at[1] + 0.009, at[2] + delta * depth], 'driftwood')
    }
  }

  light([x, y, z]: Vec3, intensity: number, flicker = 0.08): void {
    const { width, depth, height } = this.prop.sizeMm
    const distance = Math.min(7.5, Math.max(0.9, Math.max(width, depth, height) * 0.0026))
    this.lights.push({ x, y, z, color: amber, intensity, distance, flicker })
    const flame = this.material('flame')
    const base = flame.emissiveIntensity
    const phase = this.context.rand() * turn
    this.animators.push(elapsed => {
      flame.emissiveIntensity = base * (1 + Math.sin(elapsed * 4.6 + phase) * flicker)
    })
  }

  build(): BuiltProp3D<THREE.Object3D> {
    const bounds = new this.three.Box3().setFromObject(this.group)
    const span = bounds.getSize(new this.three.Vector3())
    const origin = bounds.getCenter(new this.three.Vector3()).setY(bounds.min.y)
    const { width, height, depth } = this.prop.sizeMm
    const fit = new this.three.Vector3(width / 1000 / span.x, height / 1000 / span.y, depth / 1000 / span.z)
    this.group.scale.copy(fit)
    this.group.position.copy(origin).multiply(fit).negate()
    if (height === 0) {
      // Preserve normals on flat map dressing by flattening positions before rendering.
      this.group.scale.y = 1
      for (const node of this.group.children) {
        if (!(node instanceof this.three.Mesh)) continue
        const positions = node.geometry.getAttribute('position')
        for (let i = 0; i < positions.count; i++) positions.setY(i, 0)
        node.geometry.computeBoundingBox()
        node.geometry.computeBoundingSphere()
        node.position.y = 0
      }
    }

    const object = new this.three.Group()
    object.name = `ocean-${this.prop.category}`
    object.add(this.group)
    const lights = this.lights.map(light => {
      const position = new this.three.Vector3(light.x, light.y, light.z).sub(origin).multiply(fit)
      return { ...light, x: position.x, y: position.y, z: position.z }
    })
    const glow = this.prop.glow
    if (glow && lights.length) {
      lights[0] = { ...lights[0], color: glow.color, intensity: glow.intensity, distance: glow.radiusMm / 1000, flicker: glow.flicker }
    }
    return { object, castShadow: height > 0, lights, animators: this.animators }
  }
}

function pinnateFrond(base: Vec3, angle: number, length: number, lift: number, droop: number, spread: number, leaflets: number, leafletWidth = 0.59): Blade[] {
  const dx = Math.cos(angle)
  const dz = Math.sin(angle)
  const spine = (t: number): Vec3 => [base[0] + dx * length * t,
    base[1] + lift * Math.sin(t * Math.PI) - droop * t * t, base[2] + dz * length * t]
  const blades: Blade[] = []
  for (let i = 0; i < leaflets; i++) {
    const t = 0.16 + 0.73 * i / leaflets
    const root = spine(t)
    const forward = spine(t + 0.11)
    const reach = spread * Math.sin(t * Math.PI)
    for (const side of [-1, 1]) {
      blades.push({ base: root, tip: [forward[0] - side * dz * reach, forward[1] - reach * 0.39, forward[2] + side * dx * reach], width: reach * leafletWidth })
    }
  }
  for (let i = 0; i < 7; i++) {
    blades.push({ base: spine(i / 7), tip: spine(Math.min(1, (i + 1.15) / 7)), width: spread * (0.3 - i * 0.023) })
  }
  return blades
}

function ringedTrunk(model: PropModel, curve: THREE.CatmullRomCurve3, baseRadius: number): void {
  const { three, segments } = model
  const rings = segments - 4
  const sides = segments / 2
  const vertices: Vec3[] = []
  const bark: number[] = []
  const scars: number[] = []
  const stations = [0, 0.15, 0.27]
  const widths = [1.05, 1.038, 0.98]
  const reference = new three.Vector3(0, 0, 1)
  for (let row = 0; row <= rings * stations.length; row++) {
    const phase = row % stations.length
    const t = (Math.floor(row / stations.length) + stations[phase]) / rings
    const center = curve.getPointAt(t)
    const tangent = curve.getTangentAt(t)
    const right = new three.Vector3().crossVectors(tangent, reference).normalize()
    const forward = new three.Vector3().crossVectors(right, tangent).normalize()
    const radius = baseRadius * (1 - 0.44 * t) * widths[phase]
    for (let side = 0; side < sides; side++) {
      const angle = side * turn / sides
      vertices.push(center.clone().addScaledVector(right, Math.cos(angle) * radius)
        .addScaledVector(forward, Math.sin(angle) * radius).toArray())
    }
    if (row === 0) continue
    const indices = phase === 1 ? scars : bark
    for (let side = 0; side < sides; side++) {
      const lower = (row - 1) * sides + side
      const next = (row - 1) * sides + (side + 1) % sides
      indices.push(lower, lower + sides, next, next, lower + sides, next + sides)
    }
  }
  model.patch('palm-trunk', vertices, bark, 'bark')
  model.patch('trunk-growth-ring', vertices, scars, 'driftwood')
}

function palm(model: PropModel, wide: boolean): void {
  const { three, segments, context } = model
  const crown: Vec3 = [wide ? 0.3 : 0.39, wide ? 1.75 : 2.08, 0.08]
  const curve = new three.CatmullRomCurve3([
    new three.Vector3(-0.28, 0.02, -0.08), new three.Vector3(-0.19, 0.57, -0.1),
    new three.Vector3(0.03, 1.13, -0.02), new three.Vector3(...crown),
  ])
  ringedTrunk(model, curve, wide ? 0.127 : 0.104)
  for (const angle of [-0.42, 1.32, 2.8, 4.3]) {
    model.rod('palm-root', [-0.28, 0.19, -0.08], [-0.28 + 0.19 * Math.cos(angle), 0.01, -0.08 + 0.17 * Math.sin(angle)], 0.066, 'bark', 0.021)
  }
  const phase = context.rand() * turn
  const count = segments === 24 ? 11 : 8
  for (let i = 0; i < count; i++) {
    const outer = i < count - 3
    const angle = phase + i * 2.39996
    const length = (wide ? 1.04 : 0.86) * (outer ? 1 : 0.63) * (0.87 + 0.19 * context.rand())
    const blades = pinnateFrond(crown, angle, length, outer ? 0.16 : 0.35, outer ? 0.34 : 0.03,
      wide ? 0.212 : 0.173, segments === 24 ? 12 : 8)
    model.leaves('palm-frond', blades, outer ? (i % 3 ? 'palm' : 'leaf') : 'frondTip', true)
  }
  for (let i = 0; i < 5; i++) {
    const angle = i * turn / 5
    const at: Vec3 = [crown[0] + 0.125 * Math.cos(angle), crown[1] - 0.076 - (i % 2) * 0.05, crown[2] + 0.13 * Math.sin(angle)]
    model.rod('coconut-stalk', crown, at, 0.018, 'endgrain')
    model.facet('coconut', [0.135, 0.172, 0.129], at, i % 2 ? 'endgrain' : 'teak', angle, true)
  }
}

function pandanus(model: PropModel): void {
  model.rod('pandanus-stalk', [0, 0.24, 0], [0.075, 0.91, -0.04], 0.1, 'bark', 0.075)
  const outer: Blade[] = []
  const inner: Blade[] = []
  for (let i = 0; i < 7; i++) {
    const angle = i * turn / 7
    model.rod('stilt-root', [0.33 * Math.cos(angle), 0.012, 0.33 * Math.sin(angle)], [0, 0.43, 0], 0.025, 'bark', 0.052)
    for (const tier of [0, 1]) {
      const dx = Math.cos(angle + tier * 0.37)
      const dz = Math.sin(angle + tier * 0.37)
      const bend: Vec3 = [dx * 0.34, 1.02 + tier * 0.12, dz * 0.34]
      inner.push({ base: [0.075, 0.89, -0.04], tip: bend, width: 0.16 })
      outer.push({ base: [dx * 0.22, 0.98 + tier * 0.1, dz * 0.22], tip: [dx * (0.71 - tier * 0.18), 0.52 + tier * 0.26, dz * (0.71 - tier * 0.18)], width: 0.17 })
    }
  }
  model.leaves('pandanus-straps', outer, 'palm', true)
  model.leaves('pandanus-crown', inner, 'leaf', true)
}

function driftwoodSnag(model: PropModel): void {
  model.rod('bleached-driftwood', [-0.24, 0.03, 0.11], [0, 0.52, -0.03], 0.15, 'driftwood', 0.096)
  model.rod('snapped-trunk', [0, 0.5, -0.03], [0.28, 0.92, -0.16], 0.101, 'driftwood', 0.053)
  model.rod('splintered-heartwood', [0.22, 0.83, -0.16], [0.36, 1.03, -0.2], 0.047, 'endgrain', 0.008)
  for (const [x, z] of [[-0.49, -0.27], [0.42, -0.29], [-0.15, 0.51]]) {
    model.rod('driftwood-root', [-0.18, 0.2, 0.08], [x, 0.016, z], 0.082, 'bark', 0.026)
    model.rod('salt-bleached-fork', [0, 0.45, -0.03], [x * 0.8, 0.79, z * 0.72], 0.074, 'driftwood', 0.018)
  }
}

function tropicalPlants(model: PropModel, kind: 'monstera' | 'fern' | 'grass' | 'hibiscus'): void {
  const { rand } = model.context
  const phase = rand() * turn
  const count = model.segments === 24 ? 11 : 7
  const cover: Blade[] = []
  for (let i = 0; i < count; i++) {
    const angle = phase + i * turn / count
    const dx = Math.cos(angle)
    const dz = Math.sin(angle)
    const reach = 0.37 + rand() * 0.26
    const height = 0.26 + rand() * 0.39
    const base: Vec3 = [dx * 0.11, 0, dz * 0.11]
    const stalk: Vec3 = [dx * reach * 0.49, height * 0.87, dz * reach * 0.49]
    if (kind === 'fern' || kind === 'monstera') {
      model.rod('frond-stem', base, stalk, 0.017, 'leaf', 0.009)
      const frond = pinnateFrond(stalk, angle, reach * 0.79, height * 0.37, height * 0.45,
        kind === 'fern' ? 0.102 : 0.21, kind === 'fern' ? 8 : 4, kind === 'fern' ? 0.59 : 1.02)
      model.leaves(kind === 'fern' ? 'fern-frond' : 'split-monstera-leaf', frond, i % 3 ? 'leaf' : 'palm')
    } else {
      cover.push({ base, tip: [dx * reach, height, dz * reach], width: kind === 'grass' ? 0.068 : 0.22 })
      if (kind === 'hibiscus' && i % 3 === 0) {
        const flower: Vec3 = [dx * reach * 0.78, height + 0.18, dz * reach * 0.78]
        model.rod('hibiscus-stem', base, flower, 0.016, 'palm', 0.008)
        for (let petal = 0; petal < 5; petal++) {
          const a = angle + petal * turn / 5
          model.facet('hibiscus-petal', [0.142, 0.065, 0.139],
            [flower[0] + Math.cos(a) * 0.071, flower[1] + 0.009, flower[2] + Math.sin(a) * 0.071], i % 2 ? 'coral' : 'pink', a, true)
        }
        model.rod('hibiscus-stamen', flower, [flower[0] + 0.023, flower[1] + 0.087, flower[2]], 0.013, 'pollen', 0.02)
      }
    }
  }
  if (cover.length) model.leaves(kind === 'grass' ? 'dune-grass-blade' : 'hibiscus-leaf', cover, kind === 'grass' ? 'frondTip' : 'palm')
}

function reef(model: PropModel, branching: boolean): void {
  const { rand } = model.context
  model.facet(branching ? 'coral-rubble-foot' : 'volcanic-reef-spire', branching ? [0.86, 0.34, 0.78] : [0.7, 1.08, 0.73],
    [0.02, branching ? 0.15 : 0.52, 0], branching ? 'sandstone' : 'basalt', 0.4)
  for (let i = 0; i < 5; i++) {
    const angle = i * turn / 5
    const x = 0.33 * Math.cos(angle)
    const z = 0.31 * Math.sin(angle)
    const size = 0.23 + rand() * 0.18
    model.facet('reef-fragment', [size, 0.2 + rand() * 0.16, size * 1.19], [x, 0.14, z], i % 3 ? 'basalt' : 'sandstone', angle)
    if (branching) {
      const y = 0.47 + rand() * 0.22
      const elbow: Vec3 = [x * 0.85, y * 0.67, z * 0.76]
      model.rod('coral-branch', [x * 0.62, 0.18, z * 0.62], elbow, 0.072, 'coral', 0.052)
      model.rod('coral-branch', elbow, [x, y, z], 0.054, 'coral', 0.034)
      model.rod('coral-fork', elbow, [x * 1.31 - z * 0.37, y * 0.85, z * 1.25 + x * 0.34], 0.046, 'pink', 0.022)
    } else {
      model.facet('reef-barnacles', [0.16, 0.1, 0.13], [x, 0.29 + i * 0.017, z], 'sandstone', angle)
      model.facet('reef-barnacle-cup', [0.06, 0.032, 0.05], [x, 0.335 + i * 0.017, z], 'coal', angle)
    }
  }
}

function rowboat(model: PropModel, dinghy: boolean): void {
  const stations = [
    { z: -0.91, beam: dinghy ? 0.29 : 0.071, keel: 0.24, sheer: 0.45 },
    { z: -0.65, beam: 0.37, keel: 0.12, sheer: 0.4 },
    { z: -0.27, beam: 0.48, keel: 0.045, sheer: 0.36 },
    { z: 0.22, beam: 0.49, keel: 0.045, sheer: 0.37 },
    { z: 0.54, beam: 0.35, keel: 0.12, sheer: 0.41 },
    { z: 0.78, beam: 0.17, keel: 0.23, sheer: 0.49 },
    { z: 0.94, beam: 0.028, keel: 0.39, sheer: 0.57 },
  ]
  const levels = [[0, 0.12], [0.24, 0.62], [0.53, 0.84], [0.79, 0.96], [1, 1]]
  const orient = ([x, y, z]: Vec3): Vec3 => dinghy ? [z, y, -x] : [x, y, z]
  const rim = (station: typeof stations[number], level: number, side: number, inside = false) => {
    const [rise, width] = levels[level]
    const x = side * station.beam * width * (inside ? 0.92 : 1)
    const y = station.keel + rise * (station.sheer - station.keel) + (inside ? 0.025 * (1 - rise) : 0)
    return orient([x, y, station.z])
  }
  for (let band = 0; band < levels.length - 1; band++) {
    for (const inside of [false, true]) {
      const vertices: Vec3[] = []
      const indices: number[] = []
      for (const side of [-1, 1]) {
        const start = vertices.length
        for (const station of stations) vertices.push(rim(station, band, side, inside), rim(station, band + 1, side, inside))
        for (let i = 0; i < stations.length - 1; i++) {
          const k = start + i * 2
          if ((side === 1) !== inside) indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
          else indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3)
        }
      }
      const last = stations.length * 2 - 2
      const opposite = stations.length * 2
      if (inside) indices.push(0, opposite, 1, 1, opposite, opposite + 1, last, last + 1, last + opposite, last + 1, last + opposite + 1, last + opposite)
      else indices.push(0, 1, opposite, 1, opposite + 1, opposite, last, last + opposite, last + 1, last + 1, last + opposite, last + opposite + 1)
      const finish = inside ? (band % 2 ? 'teak' : 'driftwood') : (band === 3 ? 'blue' : band % 2 ? 'driftwood' : 'teak')
      model.patch(inside ? 'inner-hull-strake' : 'curved-hull-strake', vertices, indices, finish)
    }
  }
  for (const inside of [false, true]) {
    const vertices = stations.flatMap(station => [rim(station, 0, -1, inside), rim(station, 0, 1, inside)])
    const indices: number[] = []
    for (let k = 0; k < vertices.length - 2; k += 2) {
      if (inside) indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3)
      else indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
    }
    model.patch(inside ? 'hull-floor' : 'hull-underside', vertices, indices, inside ? 'driftwood' : 'teak')
  }
  model.box('keel-plank', dinghy ? [1.32, 0.09, 0.13] : [0.13, 0.09, 1.32], [0, 0.057, 0], 'endgrain')
  for (const side of [-1, 1]) {
    model.tube('gunwale', stations.map(station => rim(station, 4, side)), 0.029, 'driftwood')
    const start: Vec3 = [side * 0.18, 0.46, -0.64]
    const outer: Vec3 = [side * 0.29, 0.48, 0.44]
    model.rod('oar-shaft', orient(start), orient(outer), 0.018, 'teak')
    model.facet('oar-blade', dinghy ? [0.27, 0.041, 0.13] : [0.13, 0.041, 0.27], orient([side * 0.307, 0.48, 0.53]), 'driftwood')
  }
  for (const [z, width] of [[-0.55, 0.61], [-0.12, 0.83], [0.39, 0.65]]) {
    model.box('crosswise-thwart', dinghy ? [0.126, 0.048, width] : [width, 0.048, 0.126], orient([0, 0.29, z]), 'driftwood')
  }
}

function ropeCoil(model: PropModel, [x, y, z]: Vec3, radius: number): void {
  const points: Vec3[] = []
  for (let i = 0; i <= 47; i++) {
    const t = i / 47
    const angle = t * turn * 2.65
    const reach = radius * (0.29 + t * 0.71)
    points.push([x + Math.cos(angle) * reach, y + radius * (0.043 + 0.04 * Math.sin(angle)), z + Math.sin(angle) * reach])
  }
  const tail = points[points.length - 1]
  points.push([tail[0] - radius * 0.29, y, tail[2] - radius * 0.14])
  model.tube('coiled-hemp-rope', points, radius * 0.071, 'rope')
}

function rumBarrel(model: PropModel, open: boolean): void {
  const outside: Point[] = [[0.38, 0.035], [0.414, 0.13], [0.459, 0.29], [0.481, 0.49], [0.457, 0.69], [0.42, 0.86], [0.376, 0.95]]
  const profile: Point[] = [[0, 0.035], ...outside, [0.308, 0.95], [0.355, 0.78], [0.389, 0.53], [0.359, 0.28], [0.299, 0.121], [0, 0.121]]
  model.lathe('rum-barrel-staves', profile, [0, 0, 0], 'teak')
  model.round('barrel-foot', 0.389, 0.074, [0, 0.037, 0], 'endgrain')
  for (const [y, radius] of [[0.133, 0.423], [0.31, 0.468], [0.687, 0.469], [0.855, 0.43]]) {
    model.lathe('barrel-iron-hoop', [[radius - 0.026, y - 0.024], [radius, y - 0.026], [radius, y + 0.026], [radius - 0.026, y + 0.027]], [0, 0, 0], 'iron')
  }
  for (let i = 0; i < 12; i++) {
    const angle = i * turn / 12
    const at = (radius: number, y: number): Vec3 => [radius * Math.cos(angle), y, radius * Math.sin(angle)]
    model.rod('salt-stained-stave', at(0.464, 0.313), at(0.484, 0.52), 0.0075, 'driftwood', 0.004)
    model.rod('stave-seam', at(0.484, 0.51), at(0.461, 0.681), 0.006, 'endgrain', 0.0045)
  }
  if (open) {
    model.round('cask-water', 0.358, 0.017, [0, 0.737, 0], 'basinWater')
    model.hoop('cask-waterline', 0.335, 0.005, [0, 0.748, 0], 'canvasBlue', [Math.PI / 2, 0, 0])
  } else {
    model.round('barrel-lid', 0.34, 0.057, [0, 0.925, 0], 'driftwood')
    for (const z of [-0.12, 0.13]) model.box('lid-stave-seam', [0.61, 0.005, 0.011], [0, 0.954, z], 'endgrain')
    model.round('rum-barrel-bung', 0.054, 0.024, [0.085, 0.96, 0], 'endgrain')
  }
}

function cargoCrate(model: PropModel): void {
  model.box('cargo-crate-core', [0.92, 0.84, 0.78], [0, 0.43, 0], 'endgrain')
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const y = 0.126 + i * 0.195
      model.box('cargo-crate-plank', [0.93, 0.179, 0.055], [0, y, side * 0.401], i % 2 ? 'driftwood' : 'teak')
      model.box('cargo-crate-side-slat', [0.052, 0.18, 0.78], [side * 0.463, y, 0], 'driftwood')
    }
    model.box('crate-cross-brace', [0.099, 0.99, 0.05], [0, 0.43, side * 0.438], 'driftwood', [0, 0, side * 0.67])
    for (const x of [-0.39, 0.39]) model.box('crate-corner-batten', [0.093, 0.85, 0.062], [x, 0.426, side * 0.433], 'teak')
  }
  model.box('crate-lid', [0.98, 0.062, 0.89], [0, 0.855, 0], 'driftwood')
  for (const x of [-0.3, 0.3]) {
    model.tube('cargo-lashing', [[x, 0.04, -0.455], [x, 0.42, -0.47], [x, 0.864, -0.47], [x, 0.913, -0.32],
      [x, 0.913, 0.32], [x, 0.864, 0.47], [x, 0.42, 0.47], [x, 0.04, 0.455]], 0.023, 'rope')
  }
  ropeCoil(model, [0.01, 0.914, -0.03], 0.21)
}

function chartRoll(model: PropModel, [x, y, z]: Vec3, scale: number): void {
  const radius = scale * 0.146
  model.round('rolled-nautical-map', radius, scale * 0.95, [x, y, z], 'paper', radius, 'x')
  for (const sign of [-1, 1]) {
    model.round('rolled-paper-end', radius * 0.81, scale * 0.018, [x + sign * scale * 0.482, y, z], 'driftwood', radius * 0.81, 'x')
    model.hoop('paper-spiral', radius * 0.52, radius * 0.085, [x + sign * scale * 0.498, y, z], 'paper', [0, Math.PI / 2, 0])
  }
  model.hoop('chart-twine', radius * 1.01, scale * 0.021, [x - scale * 0.14, y, z], 'rope', [0, Math.PI / 2, 0])
  model.box('loose-paper-edge', [scale * 0.69, scale * 0.03, scale * 0.28], [x, y - radius * 0.89, z + radius * 0.93], 'paper')
}

function navigationTable(model: PropModel, watch: boolean): void {
  for (const x of [-0.34, 0.34]) {
    model.box('table-trestle-foot', [0.21, 0.094, 0.69], [x, 0.047, 0], 'endgrain')
    model.box('table-trestle-upright', [0.105, 0.62, 0.11], [x, 0.345, 0], 'teak')
    for (const side of [-1, 1]) model.rod('table-trestle-brace', [x, 0.23, 0], [x, 0.62, 0.29 * side], 0.043, 'driftwood')
  }
  model.box('table-stretcher', [0.78, 0.075, 0.078], [0, 0.28, 0], 'teak')
  for (const z of [-0.26, 0, 0.26]) model.box('navigation-tabletop', [1.04, 0.085, 0.25], [0, 0.668, z], 'driftwood')
  model.chartSurface(0.57, 0.45, [-0.105, 0.722, 0.029])
  model.round('brass-compass', 0.105, 0.045, [0.354, 0.736, 0.178], 'brass')
  model.round('compass-dial', 0.081, 0.01, [0.354, 0.764, 0.178], 'paper')
  model.profile('compass-needle', [[0.011, -0.048], [-0.014, -0.018], [0, 0.061], [0.022, -0.012]], 0.005,
    [0.354, 0.77, 0.178], 'blue', [-Math.PI / 2, 0.48, 0])
  chartRoll(model, [-0.1, 0.778, -0.296], 0.45)
  if (watch) {
    model.round('watch-spyglass', 0.058, 0.31, [0.27, 0.77, -0.13], 'brass', 0.038, 'z')
    model.round('spyglass-leather-grip', 0.049, 0.13, [0.27, 0.77, -0.122], 'endgrain', 0.046, 'z')
    model.round('spyglass-lens', 0.041, 0.009, [0.27, 0.77, -0.287], 'blue', 0.041, 'z')
  }
}

function galleyCounter(model: PropModel): void {
  model.box('galley-counter-base', [0.97, 0.14, 0.83], [0, 0.07, 0], 'endgrain')
  model.box('galley-cabinet', [0.94, 0.61, 0.75], [0, 0.385, 0], 'canvasBlue')
  for (const x of [-0.252, 0.252]) {
    model.box('galley-cabinet-door', [0.414, 0.388, 0.061], [x, 0.385, 0.391], 'teak')
    model.box('galley-cabinet-pull', [0.094, 0.033, 0.062], [x, 0.47, 0.43], 'brass')
  }
  model.box('galley-countertop', [1.045, 0.084, 0.928], [0, 0.713, 0], 'driftwood')
  model.box('raised-sea-rail', [0.98, 0.074, 0.046], [0, 0.769, -0.44], 'teak')
  model.round('galley-enamel-bowl', 0.116, 0.073, [-0.26, 0.789, 0.15], 'blue', 0.179)
  model.round('bowl-interior', 0.134, 0.013, [-0.26, 0.827, 0.15], 'wax')
  model.box('galley-chopping-board', [0.32, 0.035, 0.3], [0.22, 0.773, -0.06], 'teak')
}

function dockSeat(model: PropModel, stone: boolean): void {
  for (const x of [-0.37, 0.37]) {
    model.box('dock-bench-foot', [0.19, 0.09, 0.62], [x, 0.045, 0], stone ? 'basalt' : 'endgrain')
    model.box('dock-bench-support', [0.13, 0.43, stone ? 0.48 : 0.24], [x, 0.29, 0], stone ? 'sandstone' : 'teak')
  }
  if (stone) model.box('coral-limestone-seat', [1.06, 0.153, 0.57], [0, 0.549, 0], 'sandstone')
  else {
    model.box('dock-bench-stretcher', [0.77, 0.079, 0.11], [0, 0.237, 0], 'teak')
    for (const z of [-0.19, 0, 0.19]) model.box('dock-seat-plank', [1.05, 0.11, 0.174], [0, 0.532, z], 'driftwood')
  }
}

function bunk(model: PropModel, rolled: boolean): void {
  if (rolled) {
    model.box('unrolled-sailcloth', [0.86, 0.054, 1.36], [0, 0.032, 0.09], 'canvasBlue')
    model.round('sailcloth-bedroll', 0.21, 0.86, [0, 0.214, -0.39], 'sail', 0.21, 'x')
    for (const x of [-0.31, 0.31]) model.hoop('bedroll-hitch', 0.213, 0.021, [x, 0.214, -0.39], 'rope', [0, Math.PI / 2, 0])
    return
  }
  for (const x of [-0.355, 0.355]) {
    model.box('bunk-siderail', [0.09, 0.21, 1.51], [x, 0.22, 0], 'teak')
    for (const z of [-0.65, 0.65]) model.box('ship-bunk-foot', [0.107, 0.33, 0.12], [x, 0.165, z], 'endgrain')
  }
  model.box('captains-bunk-headboard', [0.86, 0.59, 0.081], [0, 0.384, -0.72], 'driftwood')
  model.box('ship-bunk-mattress', [0.76, 0.21, 1.33], [0, 0.347, 0.005], 'sail')
  model.box('folded-canvas-blanket', [0.76, 0.058, 0.91], [0, 0.466, 0.22], 'canvasBlue')
  for (const z of [-0.166, -0.114, 0.591]) model.box('bunk-blanket-stripe', [0.759, 0.007, 0.026], [0, 0.498, z], 'sail')
  model.facet('bunk-pillow', [0.61, 0.21, 0.35], [0, 0.446, -0.471], 'wax', 0.2, true)
}

function deckStool(model: PropModel): void {
  for (let i = 0; i < 3; i++) {
    const angle = i * turn / 3
    const dx = Math.cos(angle)
    const dz = Math.sin(angle)
    model.rod('capstan-stool-leg', [0.36 * dx, 0.037, 0.36 * dz], [0.28 * dx, 0.55, 0.28 * dz], 0.055, 'teak', 0.063)
  }
  model.hoop('stool-footrest', 0.32, 0.029, [0, 0.219, 0], 'iron', [Math.PI / 2, 0, 0])
  model.round('capstan-stool-seat', 0.416, 0.105, [0, 0.581, 0], 'driftwood')
  model.round('stool-canvas-pad', 0.373, 0.052, [0, 0.656, 0], 'canvasBlue')
}

function helm(model: PropModel): void {
  model.box('helm-stand-base', [0.63, 0.14, 0.65], [0, 0.07, 0], 'endgrain')
  model.round('helm-stand', 0.213, 0.56, [0, 0.4, 0], 'teak', 0.154)
  model.round('helm-bearing', 0.149, 0.36, [0, 0.73, 0.048], 'brass', 0.137, 'z')
  model.hoop('helm-wheel-rim', 0.408, 0.045, [0, 0.74, 0.271], 'teak')
  model.hoop('helm-rim-inlay', 0.409, 0.013, [0, 0.74, 0.305], 'brass')
  for (let i = 0; i < 8; i++) {
    const angle = i * turn / 8
    const endpoint = (r: number): Vec3 => [Math.cos(angle) * r, 0.74 + Math.sin(angle) * r, 0.272]
    model.rod('helm-wheel-spoke', endpoint(0.08), endpoint(0.471), 0.033, 'driftwood', 0.025)
    model.rod('helm-wheel-grip', endpoint(0.444), endpoint(0.54), 0.031, 'teak', 0.021)
  }
  model.round('helm-brass-hub', 0.11, 0.069, [0, 0.74, 0.305], 'brass', 0.087, 'z')
}

function mooringCapstan(model: PropModel): void {
  model.round('capstan-foundation', 0.46, 0.12, [0, 0.06, 0], 'basalt', 0.421)
  model.lathe('mooring-capstan', [[0, 0.1], [0.34, 0.1], [0.356, 0.19], [0.256, 0.28], [0.25, 0.56], [0.342, 0.658], [0.312, 0.72], [0, 0.72]], [0, 0, 0], 'iron')
  model.round('capstan-timber-crown', 0.293, 0.071, [0, 0.72, 0], 'teak', 0.28)
  for (const angle of [0, Math.PI / 2]) model.box('mooring-bollard-crossarm', [0.84, 0.093, 0.109], [0, 0.628, 0], 'iron', [0, angle, 0])
  model.hoop('capstan-mooring-rope', 0.267, 0.032, [0, 0.294, 0], 'rope', [Math.PI / 2, 0, 0])
  model.hoop('capstan-mooring-rope', 0.269, 0.031, [0, 0.344, 0], 'rope', [Math.PI / 2, 0, 0])
}

function admiraltyAnchor(model: PropModel): void {
  model.round('anchor-shank', 0.063, 0.79, [0, 0.46, 0], 'iron', 0.041)
  model.tube('anchor-curved-arms', [[-0.5, 0.376, 0], [-0.38, 0.218, 0], [-0.185, 0.122, 0],
    [0, 0.081, 0], [0.185, 0.122, 0], [0.38, 0.218, 0], [0.5, 0.376, 0]], 0.057, 'iron')
  for (const sign of [-1, 1]) {
    model.profile('anchor-fluke', [[sign * 0.33, 0.228], [sign * 0.38, 0.43], [sign * 0.58, 0.495], [sign * 0.55, 0.258], [sign * 0.458, 0.199]],
      0.069, [0, 0, 0], 'iron')
  }
  model.round('anchor-stock', 0.049, 0.7, [0, 0.704, 0], 'iron', 0.049, 'x')
  model.hoop('anchor-shackle', 0.076, 0.021, [0, 0.9, 0], 'iron')
  for (let i = 0; i < 10; i++) {
    const t = i / 9
    const x = 0.04 + 0.57 * t
    const y = 0.904 - 0.831 * t
    model.hoop('anchor-chain-link', 0.054, 0.012, [x, y, 0.089 + 0.27 * t], i % 3 === 2 ? 'rust' : 'iron',
      [i % 2 ? Math.PI / 2 : 0, 0.39, -0.93], 1.39)
  }
}

function deckCannon(model: PropModel): void {
  for (const x of [-0.266, 0.266]) {
    model.profile('cannon-carriage', [[-0.46, 0.138], [0.44, 0.138], [0.3, 0.275], [-0.023, 0.48], [-0.37, 0.48]],
      0.096, [x, 0, 0], 'teak', [0, Math.PI / 2, 0])
    for (const z of [-0.32, 0.319]) {
      model.round('cannon-carriage-wheel', 0.16, 0.102, [x * 1.25, 0.16, z], 'endgrain', 0.16, 'x')
      model.hoop('cannon-wheel-tire', 0.147, 0.017, [x * 1.25, 0.16, z], 'iron', [0, Math.PI / 2, 0])
      model.round('cannon-axle-end', 0.054, 0.12, [x * 1.36, 0.16, z], 'brass', 0.054, 'x')
    }
  }
  model.box('carriage-cross-bolster', [0.51, 0.13, 0.65], [0, 0.254, 0], 'driftwood')
  model.lathe('display-cannon-barrel', [[0, -0.544], [0.133, -0.544], [0.174, -0.479], [0.16, -0.35], [0.128, 0.357],
    [0.15, 0.419], [0.144, 0.529], [0.094, 0.529], [0.084, 0.409], [0, 0.406]], [0, 0.507, -0.01], 'iron', 'z')
  for (const [z, radius] of [[-0.376, 0.174], [0.14, 0.147], [0.45, 0.158]]) {
    model.hoop('cast-barrel-band', radius, 0.018, [0, 0.507, z], 'iron')
  }
  model.round('cannon-muzzle-shadow', 0.087, 0.016, [0, 0.507, 0.405], 'coal', 0.087, 'z')
}

function flame(model: PropModel, [x, y, z]: Vec3, size: number): void {
  model.facet('warm-flame', [size * 0.78, size, size * 0.68], [x, y + size * 0.42, z], 'flame', 0.2, true)
  model.facet('flame-tip', [size * 0.38, size * 0.79, size * 0.44], [x + size * 0.16, y + size * 0.76, z], 'flame', 0.45)
}

function gimbalLantern(model: PropModel): void {
  model.round('lantern-foot', 0.321, 0.08, [0, 0.04, 0], 'brass', 0.29)
  model.round('lantern-oil-reservoir', 0.246, 0.15, [0, 0.139, 0], 'brass', 0.204)
  model.round('lantern-glass', 0.179, 0.409, [0, 0.417, 0], 'glass', 0.163)
  model.round('lantern-cap', 0.218, 0.12, [0, 0.655, 0], 'brass', 0.134)
  model.hoop('lantern-gimbal', 0.347, 0.027, [0, 0.368, 0], 'brass', [0, 0, -0.42])
  model.hoop('lantern-gimbal-inner', 0.222, 0.02, [0, 0.396, 0], 'brass', [Math.PI / 2, 0.19, 0.45])
  model.hoop('lantern-bail-handle', 0.145, 0.022, [0, 0.82, 0], 'brass')
  for (const sign of [-1, 1]) model.round('gimbal-pivot', 0.052, 0.052, [sign * 0.304, 0.367, 0], 'iron', 0.046, 'x')
  flame(model, [0, 0.263, 0], 0.214)
  model.light([0, 0.404, 0], 2.6, 0.068)
}

function beaconFire(model: PropModel, basket: boolean): void {
  if (basket) {
    model.round('beacon-coral-plinth', 0.387, 0.137, [0, 0.0685, 0], 'sandstone', 0.31)
    model.round('beacon-basket-stand', 0.151, 0.31, [0, 0.275, 0], 'iron', 0.11)
    model.round('beacon-ember-pan', 0.23, 0.089, [0, 0.43, 0], 'iron', 0.271)
    model.hoop('beacon-basket-rim', 0.382, 0.033, [0, 0.629, 0], 'iron', [Math.PI / 2, 0, 0])
  }
  for (let i = 0; i < 8; i++) {
    const angle = i * turn / 8
    const dx = Math.cos(angle)
    const dz = Math.sin(angle)
    if (basket) model.rod('beacon-basket-rib', [dx * 0.202, 0.445, dz * 0.202], [dx * 0.382, 0.635, dz * 0.382], 0.028, 'iron')
    else model.facet('beach-fire-stone', [0.28, 0.185, 0.24], [dx * 0.392, 0.081, dz * 0.392], i % 3 ? 'basalt' : 'sandstone', angle)
  }
  const base = basket ? 0.51 : 0.153
  for (let i = 0; i < 4; i++) {
    const angle = i * turn / 4 + 0.32
    const x = 0.24 * Math.cos(angle)
    const z = 0.24 * Math.sin(angle)
    model.rod('charred-driftwood', [x, base - 0.077, z], [-x * 0.5, base, -z * 0.5], 0.052, 'coal', 0.04)
  }
  model.facet('fire-embers', [0.38, 0.1, 0.36], [0, base - 0.02, 0], 'ember')
  flame(model, [0.01, base, 0.016], 0.31)
  flame(model, [-0.087, base - 0.036, 0.028], 0.199)
  model.light([0, base + 0.24, 0.019], basket ? 4.1 : 3.2, 0.14)
}

function candles(model: PropModel): void {
  model.round('brass-candle-tray', 0.429, 0.074, [0, 0.037, 0], 'brass')
  for (const [x, z, height] of [[-0.19, 0.05, 0.35], [0.112, 0.138, 0.22], [0.093, -0.178, 0.453]]) {
    model.round('candle-wax-column', 0.088, height, [x, 0.07 + height * 0.5, z], 'wax', 0.077)
    model.facet('wax-drip', [0.056, 0.139, 0.052], [x + 0.066, height + 0.012, z + 0.017], 'paper')
    flame(model, [x, 0.077 + height, z], 0.096)
  }
  model.light([0.035, 0.527, 0], 1.8, 0.1)
}

function galleyHearth(model: PropModel, forge: boolean): void {
  model.box('coral-hearth-plinth', [1.0, 0.115, 0.86], [0, 0.0575, 0], 'basalt')
  for (const x of [-0.323, 0.323]) {
    for (const y of [0.188, 0.332, 0.476]) model.box('hearth-coral-block', [0.28, 0.136, 0.71], [x, y, -0.021], 'sandstone')
  }
  model.box('hearth-fireback', [0.58, 0.43, 0.17], [0, 0.316, -0.303], 'basalt')
  model.box('hearth-lintel', [0.94, 0.124, 0.777], [0, 0.587, -0.017], forge ? 'iron' : 'sandstone')
  model.box('hearth-coal-bed', [0.4, 0.065, 0.40], [0, 0.153, 0.081], 'ember')
  flame(model, [0.09, 0.17, 0.164], 0.224)
  flame(model, [-0.12, 0.174, 0.16], 0.153)
  if (forge) {
    model.box('forge-bellows-base', [0.36, 0.086, 0.77], [0.64, 0.173, -0.05], 'teak')
    model.facet('forge-leather-bellows', [0.33, 0.25, 0.65], [0.64, 0.299, -0.045], 'endgrain')
    model.rod('bellows-handle', [0.64, 0.36, -0.15], [0.64, 0.481, 0.38], 0.04, 'driftwood')
  } else {
    model.round('galley-stove-flue', 0.112, 0.31, [-0.28, 0.799, -0.234], 'terracotta', 0.093)
    model.round('stove-flue-hood', 0.149, 0.067, [-0.28, 0.978, -0.234], 'iron', 0.08)
    model.round('galley-hotplate', 0.212, 0.033, [0.142, 0.667, 0.03], 'iron')
  }
  model.light([0, 0.287, 0.25], forge ? 3.0 : 2.4, 0.1)
}

function sailShelter(model: PropModel, stall: boolean): void {
  const postTop = (z: number) => stall ? (z < 0 ? 1.18 : 0.93) : 0.89
  for (const x of [-0.46, 0.46]) {
    for (const z of [-0.43, 0.43]) {
      model.round('awning-pole-socket', 0.068, 0.07, [x, 0.035, z], 'sandstone', 0.057)
      model.rod('sailcloth-awning-pole', [x, 0.038, z], [x, postTop(z), z], 0.031, 'teak', 0.026)
      model.hoop('awning-lashing', 0.035, 0.011, [x, postTop(z) - 0.031, z], 'rope', [Math.PI / 2, 0, 0])
    }
  }
  for (const z of [-0.43, 0.43]) model.rod('sailcloth-cross-spar', [-0.51, postTop(z) - 0.016, z], [0.51, postTop(z) - 0.016, z], 0.025, 'driftwood')
  const batten: Vec3[] = stall ? [[-0.5, 1.186, -0.43], [0.5, 1.186, -0.43]] : [[0, 1.19, -0.48], [0, 1.19, 0.48]]
  model.rod('sailcloth-ridge-spar', batten[0], batten[1], 0.023, 'teak')
  for (let stripe = 0; stripe < 10; stripe++) {
    const left = -0.58 + stripe * 0.116
    const points: Vec3[] = []
    const indices: number[] = []
    for (let step = 0; step <= 10; step++) {
      const t = step / 10
      const z = -0.49 + t * 1.01
      for (const x of [left, left + 0.116]) {
        const y = stall ? 1.21 - t * 0.233 - 0.074 * Math.sin(t * Math.PI) : 1.214 - Math.abs(x) * 0.626 - 0.044 * Math.sin(t * Math.PI)
        points.push([x, y, z])
      }
      if (step < 10) {
        const k = step * 2
        indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3)
      }
    }
    const finish = stripe % 2 ? (stall ? 'red' : 'canvasBlue') : 'sail'
    const [a, b] = points.slice(-2)
    points.push([a[0], a[1] - 0.065, a[2]], [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5 - 0.107, a[2]], [b[0], b[1] - 0.065, b[2]])
    indices.push(20, 22, 23, 20, 23, 21, 21, 23, 24)
    model.patch('striped-sailcloth-awning', points, indices, finish)
  }
  if (stall) {
    model.box('dockside-trader-counter', [0.83, 0.58, 0.37], [0, 0.29, 0.19], 'teak')
    model.box('trader-display-top', [0.92, 0.074, 0.47], [0, 0.617, 0.19], 'driftwood')
    for (let i = 0; i < 8; i++) {
      const x = -0.32 + (i % 4) * 0.196
      const z = 0.066 + Math.floor(i / 4) * 0.198
      model.facet('stall-tropical-produce', [0.142, 0.14, 0.136], [x, 0.714, z], i % 3 === 0 ? 'coral' : i % 3 === 1 ? 'pollen' : 'leaf', i * 0.24, true)
    }
  } else {
    for (const s of [-1, 1]) {
      model.rod('tent-guyline', [s * 0.46, 0.879, -0.38], [s * 0.72, 0.036, -0.23], 0.012, 'rope')
      model.round('ground-stake', 0.029, 0.087, [s * 0.72, 0.0435, -0.23], 'teak', 0.019)
    }
  }
}

function harborRail(model: PropModel): void {
  for (const x of [-0.52, 0, 0.52]) {
    model.round('rope-rail-piling', 0.095, 0.89, [x, 0.445, 0], 'driftwood', 0.079)
    model.round('piling-endgrain', 0.082, 0.037, [x, 0.893, 0], 'teak', 0.07)
    for (const y of [0.48, 0.746]) model.hoop('piling-rope-wrap', 0.087, 0.02, [x, y, 0], 'rope', [Math.PI / 2, 0, 0])
  }
  for (const y of [0.48, 0.746]) {
    model.tube('sagging-harbor-rope', [[-0.52, y, 0.04], [-0.26, y - 0.077, 0.04], [0, y, 0.04],
      [0.26, y - 0.077, 0.04], [0.52, y, 0.04]], 0.024, 'rope')
  }
}

function lighthouseSign(model: PropModel): void {
  model.round('lighthouse-stone-foot', 0.29, 0.095, [0, 0.0475, 0], 'sandstone', 0.25)
  model.round('whitewashed-lighthouse-tower', 0.206, 0.823, [0, 0.48, 0], 'wax', 0.128)
  model.round('lighthouse-red-band', 0.183, 0.132, [0, 0.43, 0], 'red', 0.17)
  model.round('lighthouse-gallery', 0.222, 0.073, [0, 0.896, 0], 'blue', 0.216)
  model.round('lighthouse-beacon-glass', 0.127, 0.171, [0, 1.018, 0], 'glass', 0.109)
  for (const x of [-0.09, 0.09]) {
    for (const z of [-0.075, 0.075]) model.rod('beacon-glazing-bar', [x, 0.924, z], [x * 0.9, 1.118, z * 0.83], 0.012, 'iron')
  }
  model.round('lighthouse-roof', 0.178, 0.14, [0, 1.156, 0], 'red', 0.021)
  model.round('lighthouse-lens', 0.073, 0.092, [0, 1.007, 0], 'flame')
  model.profile('pier-direction-sign', [[-0.34, -0.055], [0.21, -0.055], [0.36, 0.031], [0.2, 0.121], [-0.34, 0.121]],
    0.035, [0.093, 0.613, 0.176], 'blue')
  model.box('painted-wayfinding-stripe', [0.326, 0.026, 0.011], [0.057, 0.648, 0.201], 'wax')
  model.light([0, 1.037, 0], 2.8, 0.027)
}

function shipwrightAnvil(model: PropModel): void {
  model.round('shipwright-oak-block', 0.383, 0.461, [0, 0.23, 0], 'driftwood', 0.351)
  model.hoop('anvil-block-binding', 0.363, 0.027, [0, 0.173, 0], 'iron', [Math.PI / 2, 0, 0])
  model.box('anvil-cast-foot', [0.65, 0.095, 0.34], [0, 0.492, 0], 'iron')
  model.profile('shipwright-anvil-horn', [[-0.43, 0.1], [-0.22, 0], [0.2, 0], [0.32, 0.064], [0.54, 0.129],
    [0.29, 0.164], [-0.41, 0.17]], 0.273, [0, 0.581, 0], 'iron')
  model.box('anvil-waist', [0.398, 0.121, 0.26], [-0.041, 0.575, 0], 'iron')
}

function toolRack(model: PropModel): void {
  for (const x of [-0.43, 0.43]) {
    model.box('tool-rack-skid', [0.145, 0.067, 0.46], [x, 0.0335, 0], 'endgrain')
    model.box('shipwright-rack-upright', [0.084, 0.95, 0.092], [x, 0.494, -0.057], 'teak')
  }
  model.box('tool-rack-backboard', [0.91, 0.364, 0.066], [0, 0.721, -0.041], 'driftwood')
  model.box('tool-rack-shelf', [0.91, 0.078, 0.36], [0, 0.332, 0.05], 'driftwood')
  for (const x of [-0.28, 0.021, 0.3]) model.round('tool-rack-peg', 0.027, 0.111, [x, 0.825, 0.033], 'teak', 0.024, 'z')
  model.rod('caulking-mallet-handle', [-0.289, 0.516, 0.081], [-0.28, 0.775, 0.081], 0.031, 'endgrain')
  model.round('caulking-mallet-head', 0.066, 0.196, [-0.28, 0.765, 0.08], 'teak', 0.066, 'x')
  model.profile('deck-saw-blade', [[-0.1, -0.272], [-0.064, -0.179], [-0.045, -0.199], [-0.02, -0.109], [0.0, -0.13],
    [0.039, -0.035], [0.066, 0.045], [-0.041, 0.078], [-0.141, -0.27]], 0.022, [0.044, 0.708, 0.094], 'iron')
  model.rod('pitch-brush-handle', [0.265, 0.453, 0.096], [0.305, 0.763, 0.095], 0.029, 'teak')
  model.box('pitch-brush-bristles', [0.105, 0.106, 0.055], [0.263, 0.483, 0.096], 'coal')
}

function canvasCargo(model: PropModel, pack: boolean): void {
  if (pack) {
    model.facet('waxed-sailors-rucksack', [0.82, 0.9, 0.66], [0, 0.43, 0], 'canvasBlue', 0.17, true)
    model.box('rucksack-leather-bottom', [0.63, 0.107, 0.49], [0, 0.07, 0.02], 'endgrain')
    model.round('rucksack-rolled-sail', 0.136, 0.82, [0, 0.848, -0.057], 'sail', 0.136, 'x')
    for (const x of [-0.227, 0.227]) {
      model.box('rucksack-strap', [0.075, 0.50, 0.045], [x, 0.47, 0.282], 'teak')
      model.box('rucksack-brass-buckle', [0.093, 0.073, 0.026], [x, 0.536, 0.313], 'brass')
    }
  } else {
    for (const x of [-0.224, 0.206]) {
      const y = x < 0 ? 0.35 : 0.269
      model.facet('canvas-salt-sack', [0.59, y * 1.99, 0.75], [x, y, 0], 'sail', x * 2, true)
      model.round('gathered-sack-neck', 0.103, 0.136, [x + 0.066, y * 1.88, -0.045], 'paper', 0.144)
      model.hoop('sack-twine-knot', 0.1, 0.021, [x + 0.066, y * 1.84, -0.045], 'rope', [Math.PI / 2, 0, 0])
    }
  }
}

function galleyPot(model: PropModel): void {
  for (let i = 0; i < 3; i++) {
    const angle = i * turn / 3
    const dx = Math.cos(angle)
    const dz = Math.sin(angle)
    model.rod('galley-pot-tripod', [dx * 0.344, 0.028, dz * 0.344], [dx * 0.175, 0.353, dz * 0.175], 0.044, 'iron')
  }
  model.lathe('galley-pot-bowl', [[0, 0.26], [0.245, 0.266], [0.434, 0.416], [0.458, 0.557], [0.379, 0.676],
    [0.349, 0.676], [0.391, 0.521], [0.26, 0.372], [0, 0.371]], [0, 0, 0], 'iron')
  model.hoop('galley-pot-rim', 0.377, 0.029, [0, 0.662, 0], 'brass', [Math.PI / 2, 0, 0])
  model.hoop('galley-pot-handle', 0.384, 0.021, [0, 0.67, 0], 'iron')
  model.round('galley-pot-contents', 0.37, 0.015, [0, 0.545, 0], 'terracotta')
}

function enamelTableware(model: PropModel): void {
  model.round('enamel-ship-plate', 0.37, 0.066, [-0.09, 0.045, 0.018], 'wax', 0.405)
  model.hoop('enamel-blue-plate-rim', 0.372, 0.016, [-0.09, 0.078, 0.018], 'blue', [Math.PI / 2, 0, 0])
  model.lathe('enamel-ship-mug', [[0, 0.052], [0.113, 0.052], [0.117, 0.302], [0.096, 0.302],
    [0.091, 0.095], [0, 0.095]], [0.356, 0, -0.1], 'blue')
  model.hoop('enamel-mug-handle', 0.071, 0.021, [0.48, 0.188, -0.1], 'blue')
  model.rod('galley-spoon-handle', [-0.276, 0.099, -0.11], [0.068, 0.102, 0.205], 0.019, 'brass')
  model.facet('galley-spoon-bowl', [0.158, 0.044, 0.149], [0.11, 0.107, 0.244], 'brass', 0.17, true)
}

function reefMemorial(model: PropModel): void {
  model.box('mariner-memorial-foot', [0.9, 0.12, 1.2], [0, 0.06, 0], 'basalt')
  model.profile('mariner-memorial-slab', [[-0.42, -0.52], [0.42, -0.52], [0.46, 0.39],
    [0.31, 0.56], [-0.31, 0.56], [-0.46, 0.39]], 0.109, [0, 0.168, 0], 'sandstone', [-Math.PI / 2, 0, 0])
  model.hoop('engraved-compass-rose', 0.24, 0.017, [0, 0.223, -0.101], 'blue', [Math.PI / 2, 0, 0])
  for (let i = 0; i < 8; i++) {
    model.profile('compass-rose-spike', [[-0.046, 0], [0.041, 0], [0, i % 2 ? 0.165 : 0.285]],
      0.009, [0, 0.224, -0.101], i % 2 ? 'driftwood' : 'blue', [-Math.PI / 2, i * turn / 8, 0])
  }
}

function shipFigurehead(model: PropModel): void {
  model.facet('figurehead-stone-plinth', [0.77, 0.25, 0.74], [0, 0.109, 0], 'basalt', 0.31)
  model.profile('carved-figurehead-tail', [[-0.29, 0.16], [-0.33, 0.32], [-0.14, 0.37], [-0.05, 0.59], [0.15, 0.64],
    [0.21, 0.48], [0.09, 0.22], [-0.06, 0.139]], 0.27, [0, 0, 0], 'teak')
  model.facet('figurehead-torso', [0.37, 0.49, 0.27], [0.09, 0.662, 0.012], 'driftwood', 0.3, true)
  model.rod('figurehead-carved-arm', [0.18, 0.782, 0.024], [0.346, 0.63, 0.121], 0.052, 'driftwood', 0.032)
  model.facet('figurehead-carved-head', [0.23, 0.282, 0.23], [0.082, 0.952, 0.006], 'driftwood', 0.22, true)
  model.facet('figurehead-windblown-hair', [0.262, 0.266, 0.15], [0.051, 0.937, -0.081], 'bark', 0.32)
}

function amphora(model: PropModel): void {
  const outline: Point[] = [[0, 0.07], [0.098, 0.07], [0.228, 0.275], [0.297, 0.541], [0.225, 0.735], [0.125, 0.816],
    [0.105, 0.929], [0.156, 0.947], [0.157, 0.99], [0.096, 0.99], [0.086, 0.839], [0.202, 0.722], [0.233, 0.561], [0, 0.18]]
  model.lathe('traders-terracotta-amphora', outline, [0, 0, 0], 'terracotta')
  model.round('amphora-foot', 0.153, 0.09, [0, 0.045, 0], 'terracotta', 0.112)
  model.hoop('amphora-blue-band', 0.272, 0.014, [0, 0.637, 0], 'blue', [Math.PI / 2, 0, 0])
  for (const sign of [-1, 1]) {
    model.tube('amphora-loop-handle', [[sign * 0.116, 0.859, 0], [sign * 0.275, 0.845, 0],
      [sign * 0.299, 0.707, 0], [sign * 0.242, 0.663, 0]], 0.033, 'terracotta')
  }
  model.round('amphora-cork', 0.09, 0.064, [0, 0.994, 0], 'rope', 0.084)
}

function tideBasin(model: PropModel): void {
  model.round('tidal-basin-foot', 0.343, 0.125, [0, 0.0625, 0], 'basalt', 0.31)
  model.round('tidal-basin-column', 0.219, 0.376, [0, 0.252, 0], 'sandstone', 0.174)
  model.lathe('coral-tidal-basin', [[0, 0.353], [0.196, 0.353], [0.363, 0.456], [0.47, 0.59], [0.49, 0.646],
    [0.455, 0.666], [0.415, 0.59], [0.275, 0.455], [0, 0.439]], [0, 0, 0], 'sandstone')
  model.round('tidepool-water', 0.413, 0.012, [0, 0.576, 0], 'basinWater')
  for (let i = 0; i < 10; i++) {
    const angle = i * turn / 10
    model.facet('scalloped-basin-rim', [0.117, 0.086, 0.111], [0.456 * Math.cos(angle), 0.629, 0.456 * Math.sin(angle)], 'wax', angle)
  }
}

function fallenMast(model: PropModel): void {
  model.round('wrecked-mast', 0.226, 1.36, [0, 0.233, 0], 'driftwood', 0.147, 'x')
  model.round('exposed-mast-endgrain', 0.181, 0.041, [-0.679, 0.233, 0], 'endgrain', 0.169, 'x')
  for (const x of [-0.278, -0.224, 0.356]) model.hoop('mast-cordage', x < 0 ? 0.211 : 0.174, 0.029, [x, 0.233, 0], 'rope', [0, Math.PI / 2, 0])
  model.rod('mast-splinter', [0.561, 0.242, -0.068], [0.861, 0.32, -0.19], 0.071, 'driftwood', 0.013)
  model.rod('broken-yardarm', [-0.065, 0.271, -0.036], [0.037, 0.086, 0.354], 0.064, 'teak', 0.025)
}

function mooringFloat(model: PropModel): void {
  ropeCoil(model, [-0.048, 0.045, 0.026], 0.441)
  model.facet('cork-mooring-float', [0.49, 0.44, 0.46], [0.061, 0.231, -0.054], 'blue', 0.4, true)
  model.hoop('float-painted-stripe', 0.225, 0.029, [0.061, 0.214, -0.054], 'wax', [Math.PI / 2, 0, 0])
  model.hoop('float-rope-eye', 0.064, 0.02, [0.061, 0.469, -0.054], 'rope')
}

function islandStreetLamp(model: PropModel): void {
  model.round('harbor-lamp-bleached-thick-wood-post', 0.105, 0.82, [0, 0.43, 0], 'driftwood', 0.12)
  for (const y of [0.31, 0.38, 0.45, 0.52]) model.hoop('harbor-lamp-post-hemp-wrap', 0.108, 0.013, [0, y, 0], 'rope')
  model.rod('harbor-lamp-curved-crossarm', [0, 0.79, 0], [0.24, 0.84, 0], 0.027, 'driftwood')
  model.rod('harbor-lamp-hanging-rope', [0.24, 0.83, 0], [0.24, 0.74, 0], 0.012, 'rope')
  model.round('harbor-lamp-brass-hood', 0.15, 0.06, [0.24, 0.75, 0], 'brass', 0.12)
  model.round('harbor-lamp-copper-lantern-glass', 0.105, 0.19, [0.24, 0.64, 0], 'glass', 0.08)
  model.round('harbor-lamp-brass-lantern-base', 0.11, 0.045, [0.24, 0.535, 0], 'brass', 0.09)
  model.round('harbor-lamp-warm-bulb', 0.043, 0.09, [0.24, 0.64, 0], 'wax', 0.036)
  if (model.prop.glow) model.light([0.24, 0.64, 0], 3.8)
}

function coralFreshwaterWell(model: PropModel): void {
  model.round('coral-well-stone-foundation', 0.46, 0.13, [0, 0.065, 0], 'sandstone')
  model.round('coral-well-raised-course', 0.39, 0.24, [0, 0.23, 0], 'coral', 0.37)
  model.round('coral-well-freshwater', 0.30, 0.025, [0, 0.16, 0], 'basinWater')
  for (const x of [-0.29, 0.29]) model.rod('coral-well-thatch-shelter-post', [x, 0.34, 0], [x * 0.78, 0.76, 0], 0.036, 'teak')
  model.profile('coral-well-palm-thatch-pitched-roof', [[-0.46, 0], [0, 0.21], [0.46, 0], [0.37, -0.055], [-0.37, -0.055]], 0.40, [0, 0.73, 0], 'straw')
  model.rod('coral-well-rope-bucket-line', [0.20, 0.80, 0], [0.20, 0.47, 0], 0.013, 'rope')
  model.round('coral-well-hemp-rope-bucket', 0.085, 0.12, [0.20, 0.42, 0], 'teak', 0.065)
  model.hoop('coral-well-bucket-rim', 0.084, 0.014, [0.20, 0.48, 0], 'rope')
}

function dockFishHandcart(model: PropModel): void {
  for (const z of [-0.25, 0.25]) model.round('fish-cart-wide-plank-wheel', 0.16, 0.075, [0, 0.17, z], 'endgrain', 0.16, 'z')
  model.box('fish-cart-wide-deck-planks', [0.86, 0.09, 0.57], [0, 0.38, 0], 'teak')
  for (const z of [-0.27, 0.27]) model.box('fish-cart-raised-edge-board', [0.86, 0.16, 0.035], [0, 0.49, z], 'driftwood')
  for (const x of [-0.40, 0.40]) model.rod('fish-cart-iron-axle-support', [x, 0.24, -0.29], [x, 0.24, 0.29], 0.022, 'iron')
  model.rod('fish-cart-push-shaft-left', [-0.36, 0.43, -0.24], [-0.42, 0.83, -0.40], 0.032, 'teak')
  model.rod('fish-cart-push-shaft-right', [0.36, 0.43, -0.24], [0.42, 0.83, -0.40], 0.032, 'teak')
  model.box('fish-cart-catch-crate', [0.45, 0.26, 0.35], [-0.16, 0.57, 0.06], 'driftwood')
  model.box('fish-cart-fish-net-bundle', [0.30, 0.16, 0.25], [0.18, 0.53, 0.07], 'canvasBlue')
  model.hoop('fish-cart-netted-rope-loop', 0.14, 0.018, [0.18, 0.63, 0.07], 'rope')
}

function harborNoticeBoard(model: PropModel): void {
  for (const x of [-0.39, 0.39]) {
    model.box('harbor-notice-bleached-frame-post', [0.065, 0.79, 0.065], [x, 0.395, 0], 'driftwood')
    model.round('harbor-notice-post-foot', 0.07, 0.06, [x, 0.03, 0], 'endgrain')
  }
  model.box('harbor-notice-paper-board', [0.78, 0.48, 0.055], [0, 0.55, 0.015], 'teak')
  model.box('harbor-notice-tide-chart', [0.31, 0.38, 0.014], [-0.20, 0.56, 0.052], 'paper')
  model.box('harbor-notice-bounty-poster', [0.30, 0.37, 0.014], [0.20, 0.56, 0.053], 'wax')
  model.box('harbor-notice-tide-mark', [0.23, 0.035, 0.017], [-0.20, 0.68, 0.063], 'blue')
  model.box('harbor-notice-red-bounty-seal', [0.12, 0.12, 0.018], [0.20, 0.55, 0.065], 'red')
  model.profile('harbor-notice-sailcloth-awning', [[-0.49, 0], [0.49, 0], [0.35, -0.11], [-0.35, -0.11]], 0.31, [0, 0.91, -0.02], 'sail')
  model.hoop('harbor-notice-awning-rope-knot', 0.045, 0.014, [0.43, 0.83, 0.07], 'rope')
}

function harborRopeFence(model: PropModel): void {
  for (const x of [-0.44, 0, 0.44]) {
    model.round('coast-fence-heavy-wood-post', 0.07, 0.82, [x, 0.41, 0], 'driftwood', 0.05)
    model.round('coast-fence-dark-endgrain-cap', 0.085, 0.055, [x, 0.83, 0], 'endgrain')
    for (const y of [0.34, 0.65]) model.hoop('coast-fence-hemp-post-wrap', 0.073, 0.014, [x, y, 0], 'rope')
  }
  model.tube('coast-fence-sagging-upper-hemp-rope', [[-0.44, 0.66, 0], [-0.25, 0.59, 0], [0, 0.57, 0], [0.25, 0.59, 0], [0.44, 0.66, 0]], 0.025, 'rope')
  model.tube('coast-fence-sagging-lower-hemp-rope', [[-0.44, 0.35, 0], [-0.25, 0.29, 0], [0, 0.27, 0], [0.25, 0.29, 0], [0.44, 0.35, 0]], 0.024, 'rope')
}

function palmGrassAndHawser(model: PropModel): void {
  model.box('hay-bale-dried-palm-grass-bundle', [0.49, 0.38, 0.52], [-0.19, 0.19, 0], 'straw')
  model.box('hay-bale-straw-tie-left', [0.035, 0.40, 0.54], [-0.35, 0.20, 0], 'rope')
  model.box('hay-bale-straw-tie-right', [0.035, 0.40, 0.54], [-0.03, 0.20, 0], 'rope')
  const circle = (cx: number, cy: number, cz: number, radius: number): Vec3[] => Array.from({ length: 17 }, (_, index) => {
    const angle = turn * index / 16
    return [cx + Math.cos(angle) * radius, cy, cz + Math.sin(angle) * radius]
  })
  model.tube('hay-bale-coiled-ship-hawser-lower', circle(0.19, 0.085, 0.12, 0.19), 0.036, 'rope')
  model.tube('hay-bale-coiled-ship-hawser-upper', circle(0.19, 0.16, 0.12, 0.14), 0.032, 'rope')
  model.box('hay-bale-palm-frond-strand', [0.27, 0.08, 0.035], [-0.20, 0.42, 0.03], 'frondTip', [0, 0, -0.22])
}

const builders: Record<PropCategory, (model: PropModel) => void> = {
  'trestle-table': model => navigationTable(model, false),
  'watch-table': model => navigationTable(model, true),
  'wooden-bench': model => dockSeat(model, false),
  stool: deckStool,
  'counter-kitchen': galleyCounter,
  'stove-masonry': model => galleyHearth(model, false),
  bed: model => bunk(model, false),
  barrel: model => rumBarrel(model, false),
  'open-cask': model => rumBarrel(model, true),
  crate: cargoCrate,
  'grain-sack': model => canvasCargo(model, false),
  cauldron: galleyPot,
  lantern: gimbalLantern,
  'street-lamp': islandStreetLamp,
  'stone-well': coralFreshwaterWell,
  handcart: dockFishHandcart,
  'notice-board': harborNoticeBoard,
  'wooden-fence': harborRopeFence,
  'hay-bale': palmGrassAndHawser,
  tableware: enamelTableware,
  'market-stall': model => sailShelter(model, true),
  anvil: shipwrightAnvil,
  forge: model => galleyHearth(model, true),
  'tool-rack': toolRack,
  'pine-tree': model => palm(model, false),
  'broadleaf-tree': model => palm(model, true),
  'willow-tree': pandanus,
  'dead-tree': driftwoodSnag,
  shrub: model => tropicalPlants(model, 'monstera'),
  fern: model => tropicalPlants(model, 'fern'),
  'grass-tuft': model => tropicalPlants(model, 'grass'),
  'flower-patch': model => tropicalPlants(model, 'hibiscus'),
  boulder: model => reef(model, false),
  'fallen-log': model => rowboat(model, true),
  tent: model => sailShelter(model, false),
  campfire: model => beaconFire(model, false),
  bedroll: model => bunk(model, true),
  'trail-sign': lighthouseSign,
  rucksack: model => canvasCargo(model, true),
  'map-roll': model => chartRoll(model, [0, 0.146, 0], 1),
  'bridge-rail': harborRail,
  sarcophagus: model => rowboat(model, false),
  'grave-slab': reefMemorial,
  'broken-statue': shipFigurehead,
  'stone-altar': helm,
  brazier: model => beaconFire(model, true),
  'candle-cluster': candles,
  'burial-urn': amphora,
  'ceremony-basin': tideBasin,
  'column-base': mooringCapstan,
  'fallen-column': fallenMast,
  'stone-bench': model => dockSeat(model, true),
  'rubble-pile': model => reef(model, true),
  'iron-cage': admiraltyAnchor,
  'chain-ring': deckCannon,
  generic: mooringFloat,
}

export function buildOceanArchipelagoProp(
  three: typeof THREE,
  prop: PropV2,
  context: PropBuildContext<THREE.Texture>,
): BuiltProp3D<THREE.Object3D> {
  const model = new PropModel(three, prop, context)
  builders[prop.category](model)
  return model.build()
}
