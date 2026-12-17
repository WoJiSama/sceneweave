import type * as THREE from 'three'
import type { BuiltProp3D, BuiltPropLight, PropBuildContext, PropCategory, PropV2 } from '@sceneweave/core'

type Vec3 = readonly [x: number, y: number, z: number]
type Point = readonly [x: number, y: number]

const amber = '#ffc079'
const paleGreen = '#b0f0ba'

const finishes = {
  mahogany: { color: '#5e382b', roughness: 0.47 },
  woodEdge: { color: '#916342', roughness: 0.47 },
  weatheredOak: { color: '#776856', roughness: 0.81 },
  walnut: { color: '#3e2923', roughness: 0.58 },
  leather: { color: '#644338', roughness: 0.69 },
  cord: { color: '#a59070', roughness: 0.86 },
  paper: { color: '#cbb894', roughness: 0.87 },
  ink: { color: '#554e47', roughness: 0.87 },
  burgundy: { color: '#653b45', roughness: 0.89 },
  wine: { color: '#7d5255', roughness: 0.86 },
  cloth: { color: '#7e7b5b', roughness: 0.9 },
  blue: { color: '#4c5d63', roughness: 0.83 },
  brass: { color: '#ad8953', roughness: 0.47, metalness: 0.61 },
  iron: { color: '#363a36', roughness: 0.59, metalness: 0.57 },
  copper: { color: '#6c8975', roughness: 0.64, metalness: 0.43 },
  marble: { color: '#b3a78d', roughness: 0.45 },
  marbleVein: { color: '#766c62', roughness: 0.58 },
  granite: { color: '#716f64', roughness: 0.85 },
  basalt: { color: '#313e39', roughness: 0.76 },
  soot: { color: '#302723', roughness: 0.94 },
  relic: { color: '#537465', roughness: 0.65, metalness: 0.23 },
  enamel: { color: '#43795a', roughness: 0.29, metalness: 0.12, emissive: '#214d37', emissiveIntensity: 0.35 },
  glass: { color: '#a7c5b7', roughness: 0.19, transparent: true, opacity: 0.2, depthWrite: false },
  lampGlass: { color: '#e8d3a3', roughness: 0.26, transparent: true, opacity: 0.26, depthWrite: false },
  wax: { color: '#d4c8a7', roughness: 0.72 },
  amberGlow: { color: '#ffdba5', roughness: 0.37, emissive: amber, emissiveIntensity: 1.45 },
  emberGlow: { color: '#8d4b2a', roughness: 0.74, emissive: amber, emissiveIntensity: 0.68 },
  greenGlow: { color: '#d6ecc2', roughness: 0.45, emissive: paleGreen, emissiveIntensity: 1.18 },
  runes: { color: '#6a9b7f', roughness: 0.61, emissive: '#427b61', emissiveIntensity: 0.54 },
  bark: { color: '#4f4538', roughness: 0.96 },
  barkLight: { color: '#70614d', roughness: 0.93 },
  moss: { color: '#5d6642', roughness: 0.96 },
  pine: { color: '#344c3c', roughness: 0.89 },
  leaf: { color: '#66734b', roughness: 0.91 },
  russet: { color: '#9b6741', roughness: 0.86 },
  ochre: { color: '#ab8a50', roughness: 0.88 },
} satisfies Record<string, THREE.MeshStandardMaterialParameters>

type Finish = keyof typeof finishes
type Flame = 'amberGlow' | 'emberGlow' | 'greenGlow'
const tintable: ReadonlySet<Finish> = new Set(['mahogany', 'leather', 'cloth', 'granite', 'leaf'])

class PropModel {
  readonly group: THREE.Group
  readonly segments: number
  private readonly meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = []
  private readonly materials = new Map<Finish, THREE.MeshStandardMaterial>()
  private readonly lights: BuiltPropLight[] = []
  private readonly animators: NonNullable<BuiltProp3D['animators']> = []

  constructor(readonly three: typeof THREE, readonly prop: PropV2, readonly view: PropBuildContext<THREE.Texture>) {
    this.group = new three.Group()
    this.segments = view.quality === 'high' ? 16 : 8
  }

  private material(finish: Finish): THREE.MeshStandardMaterial {
    let material = this.materials.get(finish)
    if (!material) {
      material = new this.three.MeshStandardMaterial(finishes[finish])
      if (tintable.has(finish) && this.prop.tint) material.color.set(this.prop.tint)
      this.materials.set(finish, material)
    }
    return material
  }

  private mesh(name: string, geometry: THREE.BufferGeometry, at: Vec3, material: THREE.MeshStandardMaterial): void {
    const mesh = new this.three.Mesh(geometry, material)
    mesh.name = name
    mesh.position.set(...at)
    mesh.castShadow = !material.transparent
    mesh.receiveShadow = !material.transparent
    this.meshes.push(mesh)
    this.group.add(mesh)
  }

  box(name: string, size: Vec3, at: Vec3, finish: Finish, rotation?: Vec3): void {
    const geometry = new this.three.BoxGeometry(...size)
    if (rotation) geometry.rotateX(rotation[0]).rotateY(rotation[1]).rotateZ(rotation[2])
    this.mesh(name, geometry, at, this.material(finish))
  }

  cylinder(name: string, size: Vec3, at: Vec3, finish: Finish, taper = 1, sides = this.segments): void {
    const geometry = new this.three.CylinderGeometry(taper * 0.5, 0.5, 1, sides).scale(...size)
    this.mesh(name, geometry, at, this.material(finish))
  }

  roll(name: string, size: Vec3, at: Vec3, finish: Finish): void {
    const geometry = new this.three.CylinderGeometry(0.5, 0.5, 1, this.segments).rotateZ(Math.PI / 2).scale(...size)
    this.mesh(name, geometry, at, this.material(finish))
  }

  lathe(name: string, outline: readonly Point[], at: Vec3, finish: Finish): void {
    const profile = outline.map(([radius, y]) => new this.three.Vector2(radius, y))
    this.mesh(name, new this.three.LatheGeometry(profile, this.segments), at, this.material(finish))
  }

  shape(name: string, [start, ...rest]: readonly Point[], depth: number, at: Vec3, finish: Finish): void {
    const profile = new this.three.Shape()
    profile.moveTo(...start)
    for (const point of rest) profile.lineTo(...point)
    profile.closePath()
    const geometry = new this.three.ExtrudeGeometry(profile, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2)
    this.mesh(name, geometry, at, this.material(finish))
  }

  orb(name: string, size: Vec3, at: Vec3, finish: Finish): void {
    const geometry = new this.three.SphereGeometry(0.5, this.segments, this.segments / 2).scale(...size)
    this.mesh(name, geometry, at, this.material(finish))
  }

  facet(name: string, size: Vec3, at: Vec3, finish: Finish, turn = 0): void {
    const geometry = new this.three.IcosahedronGeometry(0.5, 0).rotateY(turn).scale(...size)
    this.mesh(name, geometry, at, this.material(finish))
  }

  ring(name: string, radius: number, tube: number, at: Vec3, finish: Finish, horizontal = false): void {
    const geometry = new this.three.TorusGeometry(radius, tube, 6, this.segments)
    if (horizontal) geometry.rotateX(-Math.PI / 2)
    this.mesh(name, geometry, at, this.material(finish))
  }

  branch(name: string, from: Vec3, to: Vec3, radius: number, finish: Finish, taper = 0.61): void {
    const base = new this.three.Vector3(...from)
    const direction = new this.three.Vector3(...to).sub(base)
    const rotation = new this.three.Quaternion().setFromUnitVectors(new this.three.Vector3(0, 1, 0), direction.clone().normalize())
    const geometry = new this.three.CylinderGeometry(radius * taper, radius, direction.length(), 6).applyQuaternion(rotation)
    this.mesh(name, geometry, base.addScaledVector(direction, 0.5).toArray(), this.material(finish))
  }

  plaqueImage(texture: THREE.Texture): void {
    const geometry = new this.three.PlaneGeometry(0.8, 0.64).rotateX(-Math.PI / 2)
    const material = new this.three.MeshStandardMaterial({ map: texture, roughness: 0.86, transparent: true, depthWrite: false })
    this.mesh('catalog-plaque-image', geometry, [0, 0.222, 0], material)
  }

  glow([x, y, z]: Vec3, finish: Flame, intensity: number, distance: number, flicker: number): void {
    this.lights.push({ x, y, z, color: finish === 'greenGlow' ? paleGreen : amber, intensity, distance, flicker })
    if (flicker === 0) return
    const material = this.material(finish)
    const base = material.emissiveIntensity
    const phase = this.view.rand() * Math.PI * 2
    this.animators.push(seconds => {
      material.emissiveIntensity = base * (1 + Math.sin(seconds * 7 + phase) * flicker)
    })
  }

  build(): BuiltProp3D<THREE.Object3D> {
    const bounds = new this.three.Box3().setFromObject(this.group)
    const span = bounds.getSize(new this.three.Vector3())
    const origin = bounds.getCenter(new this.three.Vector3()).setY(bounds.min.y)
    const { width, height, depth } = this.prop.sizeMm
    const fit = new this.three.Vector3(width / 1000 / span.x, height / 1000 / span.y, depth / 1000 / span.z)
    this.group.position.copy(origin).multiply(fit).negate()
    this.group.scale.copy(fit)
    this.group.name = `cthulhu-${this.prop.category}`

    if (height === 0) {
      // Flatten positions while keeping the surface normals usable for lighting.
      this.group.scale.y = 1
      for (const mesh of this.meshes) {
        mesh.renderOrder = mesh.position.y + mesh.geometry.boundingBox!.max.y
        mesh.position.y = 0
        const vertices = mesh.geometry.getAttribute('position')
        for (let i = 0; i < vertices.count; i++) vertices.setY(i, 0)
        mesh.geometry.computeBoundingBox()
      }
    }

    const lights = this.lights.map(light => {
      const position = new this.three.Vector3(light.x, light.y, light.z).sub(origin).multiply(fit)
      return { ...light, x: position.x, y: position.y, z: position.z }
    })
    const glow = this.prop.glow
    if (glow && lights.length) {
      lights[0] = { ...lights[0], color: glow.color, intensity: glow.intensity, distance: glow.radiusMm / 1000, flicker: glow.flicker }
    }
    return { object: this.group, castShadow: true, lights, animators: this.animators }
  }
}

function flame(model: PropModel, name: string, [x, y, z]: Vec3, width: number, height: number, finish: Flame): void {
  model.orb(`${name}-core`, [width, height * 0.72, width], [x, y + height * 0.36, z], finish)
  model.branch(name, [x, y + height * 0.31, z], [x + width * 0.27, y + height, z - width * 0.13], width * 0.34, finish, 0.05)
}

function bankerLamp(model: PropModel, x: number, y: number, z: number): void {
  model.cylinder('banker-lamp-base', [0.24, 0.047, 0.2], [x, y + 0.0235, z], 'brass', 0.85)
  model.branch('banker-lamp-neck', [x, y + 0.03, z - 0.025], [x, y + 0.22, z - 0.06], 0.016, 'brass')
  model.branch('banker-lamp-arm', [x, y + 0.22, z - 0.06], [x, y + 0.245, z + 0.015], 0.014, 'brass')
  model.shape('banker-lamp-green-shade', [[-0.177, 0.013], [-0.143, 0.083], [-0.086, 0.108],
    [0.086, 0.108], [0.143, 0.083], [0.177, 0.013], [0.155, 0], [-0.155, 0]], 0.158, [x, y + 0.185, z + 0.038], 'enamel')
  model.roll('banker-lamp-bulb', [0.22, 0.039, 0.038], [x, y + 0.183, z + 0.057], 'amberGlow')
  model.branch('switch-chain', [x + 0.112, y + 0.192, z + 0.098], [x + 0.123, y + 0.099, z + 0.103], 0.007, 'brass')
  model.glow([x, y + 0.155, z + 0.084], 'amberGlow', 1.9, 2.6, 0)
}

function desk(model: PropModel, dossier: boolean): void {
  model.box('desk-writing-top', [1.12, 0.075, 0.85], [0, 0.73, 0], 'mahogany')
  model.box('desk-edge-molding', [1.08, 0.026, 0.85], [0, 0.698, 0], 'woodEdge')
  model.box('desk-leather-inlay', [0.96, 0.018, 0.69], [0, 0.773, 0], 'leather')
  model.box('desk-drawer-apron', [0.98, 0.14, 0.68], [0, 0.62, 0], 'walnut')
  for (const x of [-0.455, 0.455]) {
    for (const z of [-0.315, 0.315]) {
      model.lathe('turned-desk-leg', [[0, 0], [0.034, 0], [0.044, 0.06], [0.035, 0.18], [0.05, 0.31], [0.038, 0.43],
        [0.067, 0.51], [0.057, 0.68], [0, 0.68]], [x, 0, z], 'mahogany')
    }
  }
  for (const x of [-0.322, 0, 0.322]) {
    model.box('beveled-drawer-front', [0.3, 0.11, 0.027], [x, 0.626, 0.347], 'mahogany')
    model.ring('drawer-brass-pull', 0.023, 0.006, [x, 0.621, 0.368], 'brass')
  }

  bankerLamp(model, dossier ? -0.31 : 0.29, 0.782, -0.235)
  if (dossier) {
    model.box('clue-dossier', [0.39, 0.026, 0.29], [0.155, 0.794, 0.095], 'ochre', [0, 0.16, 0])
    model.box('dossier-photograph', [0.131, 0.009, 0.117], [0.26, 0.815, 0.117], 'paper', [0, -0.14, 0])
    model.box('dossier-photograph-image', [0.106, 0.004, 0.088], [0.26, 0.822, 0.119], 'blue', [0, -0.14, 0])
    for (const z of [0.03, 0.068, 0.106, 0.144]) model.box('typed-clue', [0.119, 0.006, 0.008], [0.061, 0.81, z], 'ink', [0, 0.16, 0])
  } else {
    for (const [i, cover] of (['burgundy', 'blue', 'leather'] as const).entries()) {
      const at: Vec3 = [-0.255 + i * 0.035, 0.809 + i * 0.055, 0.076 - i * 0.035]
      model.box('leather-bound-tome', [0.3, 0.055, 0.205], at, cover, [0, i * 0.13 - 0.17, 0])
      model.box('tome-page-block', [0.282, 0.034, 0.193], [at[0], at[1], at[2] + 0.015], 'paper', [0, i * 0.13 - 0.17, 0])
    }
  }
}

function bookcase(model: PropModel): void {
  model.box('bookcase-plinth', [1.06, 0.079, 0.73], [0, 0.04, 0], 'walnut')
  model.box('bookcase-back', [0.96, 0.94, 0.089], [0, 0.501, -0.3], 'mahogany')
  for (const x of [-0.47, 0.47]) {
    model.box('bookcase-pilaster', [0.103, 0.927, 0.62], [x, 0.52, 0], 'mahogany')
    model.box('bookcase-fluting', [0.046, 0.86, 0.016], [x, 0.52, 0.317], 'woodEdge')
  }
  model.box('bookcase-crown', [1.11, 0.06, 0.71], [0, 0.99, 0], 'walnut')
  model.box('bookcase-cornice', [1.03, 0.035, 0.68], [0, 0.952, 0], 'woodEdge')
  for (const x of [-0.245, 0.245]) {
    model.box('apothecary-drawer', [0.40, 0.146, 0.56], [x, 0.145, -0.01], 'mahogany')
    model.box('drawer-label-frame', [0.112, 0.035, 0.012], [x, 0.172, 0.277], 'brass')
    model.ring('drawer-pull', 0.02, 0.005, [x, 0.122, 0.28], 'brass')
  }
  const covers = ['burgundy', 'blue', 'moss', 'leather', 'mahogany', 'ochre'] as const
  for (let row = 0; row < 3; row++) {
    const y = 0.246 + row * 0.229
    model.box('bookcase-shelf', [0.91, 0.037, 0.61], [0, y, -0.01], 'walnut')
    for (let col = 0; col < covers.length; col++) {
      const x = -0.343 + col * 0.134 + (row % 2) * 0.016
      const height = 0.125 + ((col * 5 + row) % 4) * 0.014
      const width = 0.065 + ((col + row * 2) % 3) * 0.012
      model.box('colored-book-spine', [width, height, 0.43], [x, y + 0.02 + height / 2, 0.022], covers[(col + row * 2) % covers.length])
      model.box('gilt-spine-band', [width * 0.8, 0.008, 0.008], [x, y + height - 0.01, 0.241], 'brass')
    }
  }
}

function hearth(model: PropModel, forge: boolean): void {
  const surround = forge ? 'granite' : 'marble'
  model.box('hearth-slab', [1.13, 0.086, 0.94], [0, 0.043, 0], surround)
  model.box('firebox-back', [0.95, 0.8, 0.14], [0, 0.468, -0.299], 'soot')
  for (const x of [-0.427, 0.427]) {
    model.box('fireplace-jamb', [0.19, 0.72, 0.59], [x, 0.425, -0.021], surround)
    for (const y of [0.13, 0.72]) model.box('jamb-molding', [0.222, 0.048, 0.65], [x, y, -0.014], surround)
    model.branch('mantel-vein', [x - 0.055, 0.31, 0.275], [x + 0.057, 0.58, 0.275], 0.004, 'marbleVein')
  }
  model.shape('fireplace-arch', [[-0.346, 0.49], [-0.244, 0.64], [-0.119, 0.71], [0, 0.729],
    [0.119, 0.71], [0.244, 0.64], [0.346, 0.49], [0.346, 0.81], [-0.346, 0.81]], 0.59, [0, 0, -0.021], surround)
  model.box('marble-mantel', [1.16, 0.105, 0.73], [0, 0.831, -0.014], surround)
  model.box('mantel-lip', [1.1, 0.029, 0.74], [0, 0.871, -0.02], 'marbleVein')
  for (const x of [-0.314, 0.314]) {
    model.box('brass-fender-return', [0.025, 0.09, 0.282], [x, 0.127, 0.293], 'brass')
    model.orb('fender-finial', [0.048, 0.056, 0.048], [x, 0.194, 0.43], 'brass')
  }
  model.box('brass-fender', [0.657, 0.085, 0.021], [0, 0.128, 0.433], 'brass')
  for (const x of [-0.19, -0.06, 0.09, 0.22]) {
    model.facet('split-coal', [0.146, 0.135, 0.27], [x, 0.151, -x * 0.23], 'soot', x * 4)
    model.facet('glowing-ember', [0.106, 0.053, 0.187], [x + 0.015, 0.198, 0.01], 'emberGlow')
  }
  model.glow([0, 0.236, 0.25], 'emberGlow', 2.2, 4, 0.15)
}

function fourPoster(model: PropModel): void {
  for (const x of [-0.452, 0.452]) {
    for (const z of [-0.466, 0.466]) {
      model.lathe('four-poster-bedpost', [[0, 0], [0.071, 0], [0.051, 0.22], [0.065, 0.4], [0.042, 0.56],
        [0.045, 0.87], [0.066, 0.91], [0.037, 0.966], [0, 0.985]], [x, 0, z], 'mahogany')
    }
    model.box('bed-canopy-rail', [0.063, 0.067, 0.96], [x, 0.9, 0], 'walnut')
  }
  for (const z of [-0.466, 0.466]) model.box('bed-canopy-cornice', [0.94, 0.062, 0.061], [0, 0.902, z], 'woodEdge')
  model.box('bedstead', [0.96, 0.132, 0.99], [0, 0.256, 0], 'walnut')
  model.shape('carved-bed-headboard', [[-0.45, 0.22], [0.45, 0.22], [0.45, 0.594], [0.31, 0.653], [0.18, 0.65],
    [0, 0.724], [-0.18, 0.65], [-0.31, 0.653], [-0.45, 0.594]], 0.067, [0, 0, -0.465], 'mahogany')
  model.box('bed-footboard', [0.94, 0.262, 0.07], [0, 0.29, 0.461], 'mahogany')
  model.box('bed-mattress', [0.836, 0.13, 0.85], [0, 0.338, -0.005], 'wax')
  model.box('dark-bed-quilt', [0.876, 0.094, 0.68], [0, 0.394, 0.082], 'burgundy')
  for (const x of [-0.28, 0, 0.28]) {
    for (const z of [-0.09, 0.13, 0.34]) {
      model.box('quilt-stitch', [0.274, 0.007, 0.011], [x, 0.444, z], 'wine', [0, (z > 0 ? 1 : -1) * 0.38, 0])
    }
  }
  for (const x of [-0.19, 0.19]) model.orb('linen-pillow', [0.344, 0.105, 0.18], [x, 0.447, -0.326], 'paper')
}

function gaslamp(model: PropModel): void {
  model.lathe('cast-iron-gaslamp-post', [[0, 0], [0.218, 0], [0.218, 0.037], [0.154, 0.068],
    [0.115, 0.09], [0.093, 0.187], [0.071, 0.228], [0.051, 0.614], [0.071, 0.69], [0.116, 0.728], [0, 0.733]], [0, 0, 0], 'iron')
  for (const y of [0.091, 0.236, 0.675]) model.ring('gaslamp-brass-collar', y < 0.1 ? 0.106 : 0.073, 0.009, [0, y, 0], 'brass', true)
  model.cylinder('hexagonal-lantern-base', [0.35, 0.057, 0.35], [0, 0.749, 0], 'iron', 1.15, 6)
  model.cylinder('amber-lantern-glass', [0.32, 0.235, 0.32], [0, 0.879, 0], 'lampGlass', 1.31, 6)
  for (let step = 0; step < 6; step++) {
    const angle = step * Math.PI / 3
    const x = Math.sin(angle)
    const z = Math.cos(angle)
    model.branch('lantern-wrought-iron-mullion', [0.16 * x, 0.758, 0.16 * z], [0.212 * x, 0.997, 0.212 * z], 0.011, 'iron', 0.84)
  }
  model.cylinder('gaslamp-crown', [0.461, 0.102, 0.461], [0, 1.037, 0], 'iron', 0.46, 6)
  model.cylinder('gaslamp-finial', [0.088, 0.09, 0.088], [0, 1.114, 0], 'brass', 0.13)
  model.cylinder('gas-burner', [0.096, 0.028, 0.096], [0, 0.794, 0], 'brass', 0.83)
  flame(model, 'gaslamp-flame', [0, 0.806, 0], 0.086, 0.154, 'amberGlow')
  model.glow([0, 0.888, 0], 'amberGlow', 5, 6.2, 0.075)
}

function candelabra(model: PropModel): void {
  model.lathe('brass-candelabra-foot', [[0, 0], [0.18, 0], [0.179, 0.045], [0.117, 0.084], [0.087, 0.163],
    [0.041, 0.217], [0.043, 0.63], [0, 0.63]], [0, 0, 0], 'brass')
  for (const side of [-1, 1]) {
    model.branch('candelabra-arm', [0, 0.285, 0], [side * 0.174, 0.31, 0.015], 0.026, 'brass', 0.87)
    model.branch('candelabra-upturn', [side * 0.174, 0.31, 0.015], [side * 0.278, 0.483, 0.031], 0.024, 'brass', 0.86)
  }
  for (const x of [-0.28, 0, 0.28]) {
    const y = x === 0 ? 0.635 : 0.5
    const z = x === 0 ? 0 : 0.03
    model.cylinder('candelabra-candle-cup', [0.158, 0.049, 0.147], [x, y, z], 'brass', 1.19)
    model.cylinder('beeswax-candle', [0.09, 0.221, 0.092], [x, y + 0.128, z], 'wax', 0.92)
    model.orb('melted-wax', [0.037, 0.114, 0.023], [x + 0.022, y + 0.163, z + 0.04], 'wax')
    flame(model, 'candelabra-flame', [x, y + 0.239, z], 0.049, 0.114, 'amberGlow')
  }
  model.glow([0, 0.916, 0], 'amberGlow', 2, 2.5, 0.13)
}

function ritualBrazier(model: PropModel): void {
  for (let i = 0; i < 3; i++) {
    const angle = i * Math.PI * 2 / 3
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    model.branch('brazier-tripod-foot', [x * 0.412, 0.023, z * 0.412], [x * 0.294, 0.195, z * 0.294], 0.043, 'iron')
    model.branch('brazier-tripod-arm', [x * 0.294, 0.195, z * 0.294], [x * 0.213, 0.394, z * 0.213], 0.035, 'brass')
  }
  model.lathe('patinated-ritual-bowl', [[0, 0.298], [0.211, 0.309], [0.328, 0.377], [0.444, 0.521],
    [0.413, 0.535], [0.354, 0.448], [0.268, 0.391], [0, 0.378]], [0, 0, 0], 'copper')
  model.ring('brazier-brass-rim', 0.427, 0.026, [0, 0.519, 0], 'brass', true)
  for (const x of [-0.171, 0, 0.175]) {
    model.facet('brazier-charcoal', [0.196, 0.137, 0.233], [x, 0.43, x * 0.4], 'soot')
    flame(model, 'green-ritual-flame', [x, 0.459, x * 0.4], 0.151, x === 0 ? 0.322 : 0.211, 'greenGlow')
  }
  model.glow([0, 0.632, 0], 'greenGlow', 3.7, 4.1, 0.17)
}

function vitrine(model: PropModel): void {
  model.box('vitrine-plinth', [1.08, 0.09, 0.81], [0, 0.045, 0], 'walnut')
  model.box('vitrine-mahogany-cabinet', [0.96, 0.48, 0.71], [0, 0.296, 0], 'mahogany')
  model.box('vitrine-plinth-molding', [1.02, 0.046, 0.75], [0, 0.096, 0], 'woodEdge')
  model.box('vitrine-velvet-deck', [1.02, 0.043, 0.76], [0, 0.547, 0], 'burgundy')
  model.box('museum-catalog-tag', [0.24, 0.067, 0.017], [0, 0.45, 0.366], 'brass')
  for (const x of [-0.476, 0.476]) {
    for (const z of [-0.346, 0.346]) model.box('vitrine-brass-upright', [0.036, 0.37, 0.035], [x, 0.741, z], 'brass')
    model.box('vitrine-side-glass', [0.014, 0.348, 0.68], [x, 0.735, 0], 'glass')
    model.box('vitrine-side-cornice', [0.04, 0.036, 0.723], [x, 0.926, 0], 'brass')
  }
  for (const z of [-0.346, 0.346]) {
    model.box('vitrine-front-glass', [0.92, 0.348, 0.014], [0, 0.735, z], 'glass')
    model.box('vitrine-upper-rail', [0.95, 0.036, 0.04], [0, 0.926, z], 'brass')
  }
  model.box('vitrine-lid-glass', [0.94, 0.019, 0.69], [0, 0.927, 0], 'glass')
  model.facet('vitrine-relic', [0.318, 0.321, 0.282], [-0.114, 0.72, -0.036], 'relic', 0.41)
  model.ring('relic-carved-seal', 0.063, 0.013, [-0.114, 0.737, 0.079], 'runes')
  model.box('vitrine-specimen-card', [0.187, 0.018, 0.103], [0.212, 0.575, 0.145], 'paper', [0, -0.11, 0])
}

function altar(model: PropModel): void {
  model.box('altar-stone-step', [1.03, 0.09, 0.86], [0, 0.045, 0], 'basalt')
  model.box('altar-plinth', [0.84, 0.103, 0.7], [0, 0.134, 0], 'granite')
  model.shape('carved-basalt-monolith', [[-0.4, 0.175], [0.4, 0.175], [0.337, 0.72], [0.235, 0.826],
    [-0.272, 0.826], [-0.353, 0.711]], 0.637, [0, 0, 0], 'basalt')
  model.shape('monolith-recess', [[-0.24, 0.263], [0.24, 0.263], [0.231, 0.633], [0, 0.729], [-0.231, 0.633]],
    0.012, [0, 0, 0.32], 'soot')
  model.box('altar-offering-slab', [0.91, 0.107, 0.769], [0, 0.826, 0], 'basalt')
  model.ring('offering-slab-bronze-inlay', 0.25, 0.012, [0, 0.878, 0], 'copper', true)
  for (const [x, h] of [[-0.144, 0.144], [0, 0.21], [0.144, 0.158]]) {
    const y = 0.378
    model.branch('emerald-rune', [x, y, 0.331], [x, y + h, 0.331], 0.009, 'runes', 0.95)
    model.branch('emerald-rune-branch', [x, y + h * 0.43, 0.333], [x + 0.042, y + h * 0.74, 0.333], 0.007, 'runes', 0.92)
    model.branch('emerald-rune-branch', [x, y + h * 0.69, 0.333], [x - 0.046, y + h * 0.87, 0.333], 0.007, 'runes', 0.92)
  }
}

function steamerTrunk(model: PropModel): void {
  model.box('leather-steamer-trunk', [0.96, 0.6, 0.77], [0, 0.312, 0], 'leather')
  model.shape('trunk-rounded-lid', [[-0.485, 0.59], [0.485, 0.59], [0.47, 0.682], [0.402, 0.748],
    [-0.392, 0.748], [-0.474, 0.676]], 0.788, [0, 0, 0], 'walnut')
  for (const y of [0.045, 0.583]) model.box('trunk-bound-edge', [1.004, 0.064, 0.807], [0, y, 0], 'woodEdge')
  for (const x of [-0.324, 0.324]) {
    model.box('trunk-lid-strap', [0.071, 0.021, 0.811], [x, 0.752, 0], 'leather')
    model.box('trunk-face-strap', [0.071, 0.638, 0.027], [x, 0.355, 0.4], 'walnut')
    model.box('trunk-brass-clasp', [0.115, 0.134, 0.033], [x, 0.597, 0.423], 'brass')
    model.box('trunk-clasp-tongue', [0.044, 0.086, 0.014], [x, 0.6, 0.444], 'iron')
  }
  model.box('trunk-label', [0.168, 0.11, 0.011], [0.042, 0.367, 0.39], 'paper', [0, 0, -0.1])
}

function specimenCask(model: PropModel, open: boolean): void {
  model.lathe('specimen-cask-staves', [[0, 0], [0.313, 0], [0.367, 0.122], [0.42, 0.361], [0.43, 0.49],
    [0.387, 0.743], [0.336, 0.869], [0.298, 0.869], [0.3, 0.779], [0, 0.77]], [0, 0, 0], 'weatheredOak')
  for (const [radius, y] of [[0.347, 0.09], [0.414, 0.323], [0.415, 0.633], [0.359, 0.817]]) {
    model.ring('iron-cask-hoop', radius, 0.022, [0, y, 0], 'iron', true)
  }
  for (let i = 0; i < 10; i++) {
    const angle = i * Math.PI / 5
    const x = Math.sin(angle)
    const z = Math.cos(angle)
    model.branch('cask-stave-joint', [x * 0.398, 0.289, z * 0.398], [x * 0.429, 0.47, z * 0.429], 0.006, 'walnut')
    model.branch('cask-stave-joint', [x * 0.429, 0.47, z * 0.429], [x * 0.412, 0.628, z * 0.412], 0.006, 'walnut')
  }
  if (open) {
    model.cylinder('damp-cask-interior', [0.568, 0.022, 0.568], [0, 0.799, 0], 'basalt')
  } else {
    model.cylinder('specimen-cask-lid', [0.655, 0.054, 0.655], [0, 0.863, 0], 'walnut')
    model.cylinder('specimen-cask-bung', [0.123, 0.043, 0.123], [0.123, 0.909, -0.032], 'brass', 0.89)
  }
  model.box('specimen-label-frame', [0.29, 0.15, 0.017], [0, 0.49, 0.432], 'brass')
  model.box('specimen-label-card', [0.252, 0.111, 0.008], [0, 0.49, 0.444], 'paper')
}

function fieldSatchel(model: PropModel): void {
  model.shape('investigator-leather-satchel', [[-0.43, 0.035], [-0.489, 0.17], [-0.431, 0.624], [-0.276, 0.707],
    [0.296, 0.707], [0.43, 0.62], [0.492, 0.17], [0.43, 0.035]], 0.575, [0, 0, 0], 'leather')
  model.shape('satchel-flap', [[-0.414, 0.643], [0.414, 0.643], [0.39, 0.429], [0.288, 0.353],
    [-0.292, 0.353], [-0.386, 0.429]], 0.048, [0, 0, 0.29], 'walnut')
  for (const x of [-0.242, 0.242]) {
    model.box('satchel-buckle-strap', [0.073, 0.277, 0.029], [x, 0.43, 0.324], 'leather')
    model.ring('satchel-brass-buckle', 0.036, 0.009, [x, 0.392, 0.344], 'brass')
    model.branch('satchel-handle-rise', [x * 0.77, 0.69, 0], [x * 0.63, 0.858, 0], 0.033, 'walnut', 0.97)
  }
  model.branch('satchel-carry-handle', [-0.153, 0.858, 0], [0.153, 0.858, 0], 0.034, 'leather', 1)
}

function chart(model: PropModel): void {
  model.box('arkham-chart', [0.793, 0.024, 0.66], [-0.033, 0.037, 0.084], 'paper')
  model.roll('town-chart-parchment-roll', [0.97, 0.197, 0.225], [0, 0.099, -0.215], 'paper')
  for (const x of [-0.487, 0.487]) {
    model.roll('rolled-chart-end', [0.014, 0.122, 0.147], [x, 0.099, -0.215], 'cord')
    model.roll('parchment-spiral-core', [0.016, 0.053, 0.075], [x * 1.018, 0.099, -0.215], 'paper')
  }
  model.roll('chart-tie', [0.044, 0.213, 0.241], [0.224, 0.099, -0.215], 'burgundy')
  model.box('chart-survey-line', [0.435, 0.004, 0.021], [-0.05, 0.051, 0.096], 'blue', [0, 0.22, 0])
  for (const x of [-0.243, -0.096, 0.063, 0.219]) {
    model.box('chart-street-line', [0.013, 0.004, 0.274], [x, 0.052, 0.142], 'ink', [0, -0.22, 0])
  }
}

type TreeKind = 'pine' | 'broadleaf' | 'willow' | 'dead'

function gnarledTree(model: PropModel, kind: TreeKind): void {
  model.branch('gnarled-trunk-base', [-0.032, 0.003, 0.024], [-0.113, 0.351, -0.048], 0.117, 'bark', 0.74)
  model.branch('gnarled-trunk-bend', [-0.113, 0.33, -0.048], [0.044, 0.619, 0.042], 0.089, 'bark', 0.68)
  model.branch('gnarled-trunk-crown', [0.034, 0.594, 0.039], [-0.017, 0.954, -0.061], 0.06, 'barkLight', 0.15)
  const phase = model.view.rand() * Math.PI * 2
  for (let i = 0; i < 4; i++) {
    const angle = phase + i * Math.PI / 2
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    model.branch('exposed-tree-root', [-0.03, 0.121, 0.026], [x * 0.31, 0.015, z * 0.29], 0.049, i % 2 ? 'barkLight' : 'bark', 0.24)
  }
  if (kind === 'pine') {
    for (let tier = 0; tier < 4; tier++) {
      const width = 0.96 - tier * 0.195
      const x = tier % 2 === 0 ? -0.031 : 0.032
      const y = 0.465 + tier * 0.16
      model.cylinder('windswept-pine-bough', [width, 0.323 - tier * 0.023, width * 0.83], [x, y, 0], tier % 2 ? 'leaf' : 'pine', 0.10, 7)
      model.facet('ragged-pine-edge', [width * 0.52, 0.202, width * 0.34], [x - width * 0.29, y - 0.066, width * 0.14], 'pine', tier * 0.6)
    }
    return
  }
  const leaves = ['russet', 'ochre', 'leaf', 'burgundy', 'russet'] as const
  for (let i = 0; i < 5; i++) {
    const angle = phase + i * Math.PI * 2 / 5 + model.view.rand() * 0.44
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    const y = 0.625 + model.view.rand() * 0.245
    const elbow: Vec3 = [x * 0.225 - 0.04, y - 0.05, z * 0.238]
    const tip: Vec3 = [x * 0.38 + 0.043, y + 0.119, z * 0.388]
    model.branch('crooked-tree-limb', [-0.073 + i * 0.021, 0.385 + i * 0.045, -0.018], elbow, 0.056, 'bark', 0.57)
    model.branch('crooked-tree-fork', elbow, tip, 0.036, 'barkLight', 0.19)
    const fork: Vec3 = [tip[0] - z * 0.117, y + 0.205, tip[2] + x * 0.083]
    model.branch('bare-tree-twig', elbow, fork, 0.024, 'bark', 0.09)
    model.branch('bare-tree-tip', tip, [tip[0] + x * 0.07, tip[1] + 0.095, tip[2] + z * 0.073], 0.012, 'barkLight', 0.08)
    if (kind === 'broadleaf') {
      model.facet('autumn-tree-crown', [0.451, 0.376, 0.421], tip, leaves[i], angle)
      model.facet('autumn-leaf-cluster', [0.34, 0.269, 0.31], fork, leaves[(i + 1) % leaves.length], angle + 0.51)
    } else if (kind === 'willow') {
      model.facet('willow-crown', [0.41, 0.29, 0.4], tip, 'leaf', angle)
      model.branch('drooping-willow-foliage', tip, [tip[0] + x * 0.056, y - 0.227, tip[2] + z * 0.054], 0.092, 'moss', 0.13)
    }
  }
}

function bench(model: PropModel, stone: boolean): void {
  const material = stone ? 'granite' : 'iron'
  for (const x of [-0.35, 0.35]) {
    model.box('bench-foot', [0.204, 0.07, 0.84], [x, 0.035, 0], material)
    model.box('bench-pier', [0.132, 0.63, 0.52], [x, 0.337, -0.02], material)
  }
  if (stone) {
    model.box('carved-garden-bench-seat', [1.01, 0.184, 0.94], [0, 0.699, 0], 'granite')
    model.box('bench-carved-apron', [0.97, 0.056, 0.055], [0, 0.64, 0.459], 'marbleVein')
    return
  }
  for (const z of [-0.326, -0.105, 0.116, 0.337]) {
    model.box('oak-bench-slat', [1.036, 0.09, 0.179], [0, 0.683, z], 'weatheredOak')
  }
  for (const x of [-0.38, 0.38]) {
    model.branch('cast-iron-bench-back', [x, 0.332, -0.336], [x, 0.978, -0.41], 0.037, 'iron', 0.84)
  }
  for (const y of [0.806, 0.934]) model.box('oak-bench-back-slat', [1.03, 0.101, 0.062], [0, y, -0.381], 'weatheredOak')
}

function stool(model: PropModel): void {
  for (let i = 0; i < 3; i++) {
    const angle = i * Math.PI * 2 / 3
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    model.branch('stool-splayed-leg', [x * 0.42, 0.016, z * 0.42], [x * 0.28, 0.834, z * 0.28], 0.068, 'mahogany', 0.71)
  }
  model.ring('stool-footrest', 0.316, 0.032, [0, 0.32, 0], 'walnut', true)
  model.cylinder('stool-seat', [0.93, 0.13, 0.93], [0, 0.853, 0], 'woodEdge', 0.94)
  model.cylinder('tufted-stool-cushion', [0.85, 0.116, 0.85], [0, 0.946, 0], 'burgundy', 0.89)
  for (const x of [-0.14, 0.14]) model.cylinder('stool-tuft-button', [0.038, 0.011, 0.038], [x, 1.005, 0], 'wine')
}

function grainSack(model: PropModel): void {
  model.lathe('stitched-grain-sack', [[0, 0], [0.344, 0], [0.433, 0.153], [0.437, 0.407], [0.352, 0.589],
    [0.163, 0.729], [0.181, 0.811], [0.062, 0.782], [0, 0.782]], [0, 0, 0], 'cloth')
  model.ring('grain-sack-twine', 0.167, 0.021, [0, 0.734, 0], 'cord', true)
  for (let i = 0; i < 6; i++) {
    model.box('grain-sack-stitch', [0.044, 0.025, 0.032], [0, 0.19 + i * 0.062, 0.43 - i * i * 0.001], 'cord', [0, 0, 0.35])
  }
}

function vessel(model: PropModel, kind: 'cauldron' | 'urn' | 'basin'): void {
  if (kind === 'urn') {
    model.lathe('burial-urn', [[0, 0], [0.21, 0], [0.219, 0.09], [0.306, 0.216], [0.394, 0.467],
      [0.357, 0.629], [0.217, 0.757], [0.216, 0.835], [0.287, 0.862], [0.285, 0.883], [0, 0.883]], [0, 0, 0], 'relic')
    for (const x of [-0.333, 0.333]) model.ring('urn-loop-handle', 0.142, 0.025, [x, 0.661, 0], 'copper')
    model.ring('urn-oxidized-band', 0.37, 0.022, [0, 0.553, 0], 'brass', true)
    model.orb('urn-lid-knob', [0.143, 0.121, 0.143], [0, 0.9, 0], 'copper')
    return
  }
  if (kind === 'basin') {
    model.lathe('ceremony-basin-pedestal', [[0, 0], [0.34, 0], [0.319, 0.079], [0.172, 0.139], [0.133, 0.419],
      [0.246, 0.493], [0, 0.497]], [0, 0, 0], 'granite')
    model.lathe('ceremony-basin-bronze-bowl', [[0, 0.47], [0.195, 0.472], [0.363, 0.562], [0.457, 0.724],
      [0.43, 0.741], [0.37, 0.638], [0.263, 0.572], [0, 0.551]], [0, 0, 0], 'copper')
    model.cylinder('still-basin-water', [0.781, 0.012, 0.781], [0, 0.67, 0], 'relic')
    model.ring('ceremonial-basin-rim', 0.446, 0.026, [0, 0.73, 0], 'brass', true)
    return
  }
  model.lathe('iron-cauldron', [[0, 0.09], [0.255, 0.099], [0.38, 0.182], [0.45, 0.381], [0.417, 0.532],
    [0.375, 0.648], [0.337, 0.65], [0.348, 0.542], [0.31, 0.43], [0, 0.415]], [0, 0, 0], 'iron')
  model.ring('cast-cauldron-rim', 0.376, 0.028, [0, 0.647, 0], 'iron', true)
  for (const x of [-0.445, 0.445]) model.ring('cauldron-loop-handle', 0.091, 0.027, [x, 0.536, 0], 'iron')
  for (let i = 0; i < 3; i++) {
    const angle = i * Math.PI * 2 / 3
    model.branch('cauldron-foot', [Math.cos(angle) * 0.31, 0.008, Math.sin(angle) * 0.31],
      [Math.cos(angle) * 0.28, 0.184, Math.sin(angle) * 0.28], 0.048, 'iron')
  }
}

function teaService(model: PropModel): void {
  model.cylinder('tea-service-silver-tray', [1, 0.058, 0.77], [0, 0.029, 0], 'iron', 1.07)
  model.orb('tea-service-pot', [0.384, 0.346, 0.322], [-0.119, 0.237, -0.022], 'marble')
  model.cylinder('teapot-lid', [0.237, 0.044, 0.212], [-0.119, 0.397, -0.022], 'brass', 0.75)
  model.orb('teapot-knob', [0.078, 0.065, 0.078], [-0.119, 0.438, -0.022], 'brass')
  model.ring('porcelain-teapot-handle', 0.12, 0.035, [-0.312, 0.252, -0.022], 'marble')
  model.branch('teapot-spout', [0.011, 0.229, -0.022], [0.17, 0.356, -0.022], 0.074, 'marble', 0.47)
  model.cylinder('teacup-saucer', [0.263, 0.031, 0.226], [0.242, 0.071, 0.035], 'wax')
  model.cylinder('teacup', [0.157, 0.139, 0.158], [0.242, 0.145, 0.035], 'marble', 1.22)
  model.cylinder('tea-surface', [0.133, 0.009, 0.134], [0.242, 0.215, 0.035], 'leather')
}

function canvasShelter(model: PropModel, market: boolean): void {
  const baseY = market ? 0.617 : 0.022
  const rise = market ? 0.275 : 0.65
  const halfSpan = 0.51
  const slope = Math.hypot(rise, halfSpan)
  for (const side of [-1, 1]) {
    const cover = market && side === 1 ? 'burgundy' : 'cloth'
    model.box(market ? 'market-awning' : 'field-tent-canvas', [slope, 0.032, 0.937],
      [side * halfSpan / 2, baseY + rise / 2, 0], cover, [0, 0, -side * Math.atan2(rise, halfSpan)])
  }
  model.box('canopy-ridgepole', [0.034, 0.039, 1.006], [0, baseY + rise, 0], 'weatheredOak')
  if (market) {
    for (const x of [-0.412, 0.412]) {
      for (const z of [-0.385, 0.385]) model.box('market-stall-post', [0.062, 0.689, 0.066], [x, 0.345, z], 'weatheredOak')
    }
    model.box('market-stall-counter', [0.917, 0.078, 0.73], [0, 0.432, 0.037], 'mahogany')
    model.box('market-stall-counterfront', [0.832, 0.257, 0.061], [0, 0.286, 0.355], 'walnut')
    for (const x of [-0.32, -0.15, 0.02, 0.19, 0.36]) {
      model.box('awning-scallop', [0.119, 0.102, 0.027], [x, 0.714 + (0.44 - Math.abs(x)) * 0.48, 0.48], 'cord')
    }
    return
  }
  model.shape('tent-back-canvas', [[-halfSpan, baseY], [halfSpan, baseY], [0, baseY + rise]], 0.028, [0, 0, -0.449], 'cloth')
  model.shape('tent-open-entrance', [[-0.49, baseY], [-0.138, baseY], [0, 0.539], [0.156, baseY],
    [0.49, baseY], [0, baseY + rise]], 0.023, [0, 0, 0.455], 'cloth')
  for (const z of [-0.442, 0.442]) {
    model.branch('pitched-tent-guyline', [0, baseY + rise, z], [0, 0.02, z * 1.27], 0.009, 'cord', 1)
    model.box('tent-peg', [0.036, 0.076, 0.037], [0, 0.04, z * 1.27], 'iron')
  }
}

function anvil(model: PropModel): void {
  model.cylinder('smith-stump', [0.77, 0.437, 0.79], [0.041, 0.219, 0], 'bark', 0.96, 9)
  model.box('anvil-foot', [0.585, 0.113, 0.525], [0.009, 0.475, 0], 'iron')
  model.shape('blacksmith-anvil', [[-0.28, 0.521], [0.237, 0.521], [0.269, 0.665], [0.508, 0.728], [0.549, 0.789],
    [-0.374, 0.824], [-0.377, 0.704], [-0.217, 0.654]], 0.42, [0, 0, 0], 'iron')
  model.box('anvil-face', [0.671, 0.04, 0.417], [-0.062, 0.816, 0], 'marbleVein')
}

function toolRack(model: PropModel): void {
  model.box('workshop-tool-board', [0.92, 0.829, 0.148], [0, 0.518, -0.214], 'weatheredOak')
  for (const x of [-0.393, 0.393]) {
    model.box('tool-board-post', [0.104, 0.983, 0.13], [x, 0.492, -0.105], 'mahogany')
    model.box('tool-board-foot', [0.201, 0.088, 0.62], [x, 0.044, 0], 'walnut')
  }
  model.box('workshop-tool-shelf', [1.016, 0.078, 0.607], [0, 0.213, 0], 'mahogany')
  for (const [x, y] of [[-0.253, 0.7], [-0.09, 0.66], [0.086, 0.79], [0.26, 0.65]]) {
    model.branch('hanging-tool-handle', [x, y - 0.236, -0.067], [x - 0.033, y, -0.053], 0.022, 'woodEdge', 0.81)
    model.box('hanging-tool-head', [0.095, 0.055, 0.101], [x - 0.034, y, -0.048], 'iron')
  }
}

function brush(model: PropModel, kind: 'shrub' | 'fern' | 'grass' | 'flower'): void {
  model.facet('root-ball', [0.73, 0.132, 0.71], [0, 0.042, 0], 'moss')
  const count = kind === 'fern' ? 6 : 8
  for (let i = 0; i < count; i++) {
    const angle = i * Math.PI * 2 / count + model.view.rand() * 0.43
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    const h = 0.32 + model.view.rand() * 0.43
    const r = 0.258 + model.view.rand() * 0.212
    const tip: Vec3 = [x * r, h, z * r]
    const elbow: Vec3 = [x * r * 0.59, h * 0.86, z * r * 0.59]
    model.branch('plant-stem', [x * 0.09, 0.038, z * 0.09], elbow, kind === 'shrub' ? 0.031 : 0.021, 'moss')
    model.branch(kind === 'fern' ? 'fern-frond' : 'plant-tip', elbow, tip, kind === 'grass' ? 0.029 : 0.018, 'leaf', 0.08)
    if (kind === 'shrub') {
      model.facet('scrub-leaf-cluster', [0.42, 0.35, 0.407], tip, i % 2 ? 'moss' : 'leaf', angle)
    } else if (kind === 'flower') {
      model.orb('faded-garden-flower', [0.164, 0.081, 0.152], tip, i % 2 ? 'burgundy' : 'ochre')
      model.orb('flower-center', [0.062, 0.055, 0.062], [tip[0], h + 0.03, tip[2]], 'paper')
    } else if (kind === 'fern') {
      for (const fraction of [0.31, 0.54, 0.77]) {
        const bx = x * r * fraction
        const bz = z * r * fraction
        const y = h * (0.45 + fraction * 0.57)
        for (const side of [-1, 1]) {
          model.branch('fern-leaflet', [bx, y, bz], [bx - z * side * 0.097, y + 0.063, bz + x * side * 0.097], 0.022, 'leaf', 0.08)
        }
      }
    }
  }
}

function stoneFragments(model: PropModel, pile: boolean): void {
  model.facet(pile ? 'rubble-granite-fragment' : 'coastal-granite-boulder', [0.97, 0.85, 0.92], [0, 0.372, 0], 'granite', 0.46)
  model.facet('lichen-boulder-cap', [0.69, 0.19, 0.653], [-0.087, 0.656, -0.087], 'moss', 0.69)
  if (!pile) return
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 2 / 5 + model.view.rand() * 0.4
    model.facet('scattered-ashlar', [0.31, 0.26 + model.view.rand() * 0.162, 0.324],
      [Math.cos(angle) * 0.455, 0.128, Math.sin(angle) * 0.455], i % 2 ? 'marbleVein' : 'basalt', angle)
  }
}

function fallenLog(model: PropModel): void {
  model.roll('fallen-oak-trunk', [0.984, 0.57, 0.594], [0, 0.287, 0], 'bark')
  for (const x of [-0.497, 0.497]) {
    model.roll('exposed-oak-endgrain', [0.017, 0.49, 0.499], [x, 0.286, 0], 'woodEdge')
    model.roll('endgrain-heartwood', [0.019, 0.3, 0.308], [x * 1.013, 0.281, -0.035], 'weatheredOak')
  }
  model.branch('broken-branch-stub', [-0.202, 0.388, 0.056], [-0.342, 0.718, 0.252], 0.108, 'bark', 0.58)
  model.facet('log-moss-saddle', [0.63, 0.15, 0.42], [0.126, 0.532, 0.055], 'moss')
}

function campfire(model: PropModel): void {
  model.cylinder('campfire-ash-bed', [0.81, 0.082, 0.81], [0, 0.041, 0], 'soot')
  for (let i = 0; i < 7; i++) {
    const angle = i * Math.PI * 2 / 7
    model.facet('campfire-fieldstone', [0.307, 0.267, 0.286], [Math.cos(angle) * 0.431, 0.114, Math.sin(angle) * 0.431], 'granite', angle)
  }
  for (const side of [-1, 1]) {
    model.branch('campfire-split-log', [-0.279, 0.128, side * 0.221], [0.252, 0.202, -side * 0.195], 0.082, 'bark', 0.82)
    flame(model, 'campfire-flame', [side * 0.093, 0.214, 0], 0.148, side === -1 ? 0.394 : 0.487, 'amberGlow')
  }
  model.glow([0, 0.418, 0], 'amberGlow', 3.2, 4.4, 0.16)
}

function bedroll(model: PropModel): void {
  model.box('field-blanket-fold', [0.932, 0.088, 0.84], [0, 0.044, 0.056], 'cloth')
  model.roll('wool-bedroll', [0.997, 0.499, 0.68], [0, 0.257, -0.093], 'burgundy')
  for (const x of [-0.339, 0.339]) model.roll('bedroll-leather-strap', [0.074, 0.52, 0.706], [x, 0.255, -0.092], 'leather')
  for (const x of [-0.503, 0.503]) model.roll('bedroll-inner-fabric', [0.02, 0.281, 0.416], [x, 0.25, -0.093], 'cloth')
}

function waymarker(model: PropModel): void {
  model.cylinder('waymarker-stone-socket', [0.396, 0.102, 0.405], [0, 0.051, 0], 'granite', 0.83, 6)
  model.box('waymarker-oak-post', [0.127, 0.89, 0.141], [0, 0.496, 0], 'weatheredOak')
  model.shape('arkham-direction-arrow', [[-0.457, 0.67], [0.23, 0.67], [0.23, 0.627], [0.478, 0.762],
    [0.23, 0.898], [0.23, 0.858], [-0.457, 0.858]], 0.121, [0, 0, 0.007], 'mahogany')
  model.box('waymarker-faded-legend', [0.486, 0.036, 0.013], [-0.085, 0.761, 0.072], 'paper')
  model.cylinder('waymarker-finial', [0.136, 0.12, 0.136], [0, 0.983, 0], 'iron', 0.16, 4)
}

function bridgeRail(model: PropModel): void {
  for (const x of [-0.453, 0.453]) {
    model.box('bridge-rail-stone-foot', [0.184, 0.112, 0.7], [x, 0.056, 0], 'granite')
    model.cylinder('bridge-rail-post', [0.106, 0.878, 0.106], [x, 0.515, 0], 'iron', 0.9)
    model.orb('bridge-rail-finial', [0.132, 0.151, 0.132], [x, 0.99, 0], 'iron')
  }
  for (const y of [0.209, 0.851]) model.box('bridge-handrail', [0.961, 0.069, 0.109], [0, y, 0], 'iron')
  for (const x of [-0.295, -0.15, 0, 0.15, 0.295]) {
    model.cylinder('bridge-baluster', [0.044, 0.667, 0.047], [x, 0.542, 0], 'iron', 0.74, 6)
  }
  for (const x of [-0.226, 0.226]) model.ring('bridge-iron-scroll', 0.122, 0.019, [x, 0.596, 0.017], 'iron')
}

function graveSlab(model: PropModel): void {
  model.box('grave-slab-base', [1.04, 0.135, 0.92], [0, 0.069, 0], 'granite')
  model.box('grave-ledger-stone', [0.891, 0.19, 0.787], [0, 0.22, 0.013], 'marbleVein')
  model.box('grave-ledger-edge', [0.823, 0.081, 0.728], [0, 0.302, 0.013], 'granite')
  model.ring('grave-carved-wreath', 0.125, 0.018, [0, 0.346, -0.134], 'marbleVein', true)
  for (const [z, width] of [[0.05, 0.39], [0.134, 0.344], [0.218, 0.273]]) {
    model.box('grave-inscription', [width, 0.008, 0.022], [0, 0.347, z], 'basalt')
  }
  model.facet('grave-slab-lichen', [0.261, 0.058, 0.21], [-0.322, 0.337, 0.265], 'moss')
}

function fallenStatue(model: PropModel): void {
  model.box('statue-fractured-plinth', [0.94, 0.123, 0.87], [0, 0.068, 0], 'granite', [0, 0.11, 0])
  model.facet('broken-statue-torso', [0.675, 0.621, 0.735], [-0.136, 0.338, -0.059], 'marble', -0.38)
  model.orb('broken-statue-head', [0.292, 0.337, 0.31], [0.317, 0.222, 0.275], 'marble')
  model.facet('statue-fractured-brow', [0.163, 0.216, 0.213], [0.362, 0.252, 0.39], 'marbleVein')
  model.facet('statue-lichen-chips', [0.3, 0.112, 0.257], [-0.19, 0.557, -0.056], 'moss')
}

function column(model: PropModel, fallen: boolean): void {
  if (fallen) {
    model.roll('fallen-column-shaft', [1, 0.641, 0.665], [0, 0.321, 0], 'granite')
    model.roll('fallen-column-collar', [0.173, 0.759, 0.767], [-0.418, 0.38, 0], 'marbleVein')
    model.roll('fallen-column-ring', [0.058, 0.771, 0.771], [-0.481, 0.38, 0], 'granite')
    model.facet('broken-column-core', [0.222, 0.527, 0.547], [0.503, 0.32, 0.012], 'marbleVein')
    model.facet('fallen-column-lichen', [0.396, 0.062, 0.21], [0.074, 0.637, 0.019], 'moss')
    return
  }
  model.box('classical-column-plinth', [1.021, 0.163, 1], [0, 0.082, 0], 'granite')
  model.lathe('classical-column-base', [[0, 0.157], [0.427, 0.157], [0.457, 0.268], [0.373, 0.331],
    [0.413, 0.396], [0.307, 0.563], [0.273, 0.876], [0, 0.876]], [0, 0, 0], 'marble')
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    model.branch('column-fluting', [x * 0.303, 0.58, z * 0.303], [x * 0.276, 0.866, z * 0.276], 0.012, 'marbleVein')
  }
}

function wroughtCage(model: PropModel): void {
  model.box('cage-stone-socle', [1.045, 0.095, 1], [0, 0.048, 0], 'granite')
  for (const x of [-0.444, 0.444]) {
    for (const z of [-0.433, 0.433]) {
      model.box('cage-iron-corner', [0.074, 0.861, 0.075], [x, 0.511, z], 'iron')
      model.orb('cage-iron-finial', [0.105, 0.14, 0.105], [x, 0.981, z], 'iron')
    }
  }
  for (const edge of [-0.433, 0.433]) {
    for (const y of [0.169, 0.887]) {
      model.box('cage-frame-rail', [0.943, 0.04, 0.051], [0, y, edge], 'iron')
      model.box('cage-frame-rail', [0.051, 0.04, 0.929], [edge, y, 0], 'iron')
    }
    for (const pitch of [-0.287, -0.143, 0, 0.143, 0.287]) {
      model.box('wrought-cage-picket', [0.029, 0.715, 0.028], [pitch, 0.53, edge], 'iron')
      model.box('wrought-cage-picket', [0.029, 0.715, 0.028], [edge, 0.53, pitch], 'iron')
    }
  }
  model.box('cage-brass-hasp', [0.135, 0.067, 0.037], [0.135, 0.487, 0.454], 'brass')
}

function chainRing(model: PropModel): void {
  model.box('moor-ring-plate', [1.02, 0.142, 0.777], [0, 0.071, 0], 'iron')
  model.ring('forged-mooring-ring', 0.33, 0.055, [0, 0.462, 0], 'iron')
  for (const x of [-0.357, 0.357]) {
    model.cylinder('mooring-plate-bolt', [0.139, 0.082, 0.139], [x, 0.165, 0], 'brass', 0.82, 6)
  }
}

function catalogPlinth(model: PropModel): void {
  model.box('catalog-plinth', [0.994, 0.078, 0.814], [0, 0.039, 0], 'walnut')
  model.box('catalog-inset-panel', [0.908, 0.147, 0.74], [0, 0.147, 0], 'mahogany')
  const texture = model.view.embeddedTexture
  if (texture) {
    model.plaqueImage(texture)
  } else {
    model.facet('catalogued-specimen', [0.48, 0.435, 0.479], [0.045, 0.389, -0.055], 'relic', 0.38)
  }
  model.box('catalog-brass-label', [0.27, 0.091, 0.019], [0, 0.141, 0.375], 'brass')
}

const builders: Record<PropCategory, (model: PropModel) => void> = {
  'trestle-table': model => desk(model, false),
  'watch-table': model => desk(model, true),
  'wooden-bench': model => bench(model, false),
  stool,
  'counter-kitchen': bookcase,
  'stove-masonry': model => hearth(model, false),
  bed: fourPoster,
  barrel: model => specimenCask(model, false),
  'open-cask': model => specimenCask(model, true),
  crate: steamerTrunk,
  'grain-sack': grainSack,
  cauldron: model => vessel(model, 'cauldron'),
  lantern: gaslamp,
  tableware: teaService,
  'market-stall': model => canvasShelter(model, true),
  anvil,
  forge: model => hearth(model, true),
  'tool-rack': toolRack,
  'pine-tree': model => gnarledTree(model, 'pine'),
  'broadleaf-tree': model => gnarledTree(model, 'broadleaf'),
  'willow-tree': model => gnarledTree(model, 'willow'),
  'dead-tree': model => gnarledTree(model, 'dead'),
  shrub: model => brush(model, 'shrub'),
  fern: model => brush(model, 'fern'),
  'grass-tuft': model => brush(model, 'grass'),
  'flower-patch': model => brush(model, 'flower'),
  boulder: model => stoneFragments(model, false),
  'fallen-log': fallenLog,
  tent: model => canvasShelter(model, false),
  campfire,
  bedroll,
  'trail-sign': waymarker,
  rucksack: fieldSatchel,
  'map-roll': chart,
  'bridge-rail': bridgeRail,
  sarcophagus: vitrine,
  'grave-slab': graveSlab,
  'broken-statue': fallenStatue,
  'stone-altar': altar,
  brazier: ritualBrazier,
  'candle-cluster': candelabra,
  'burial-urn': model => vessel(model, 'urn'),
  'ceremony-basin': model => vessel(model, 'basin'),
  'column-base': model => column(model, false),
  'fallen-column': model => column(model, true),
  'stone-bench': model => bench(model, true),
  'rubble-pile': model => stoneFragments(model, true),
  'iron-cage': wroughtCage,
  'chain-ring': chainRing,
  'street-lamp': model => {
    const lit = model.prop.glow !== null
    model.cylinder('street-lamp-cast-iron-foot', [0.42, 0.1, 0.42], [0, 0.05, 0], 'iron')
    model.lathe('street-lamp-fluted-column', [[0, 0], [0.09, 0], [0.105, 0.08], [0.067, 0.18], [0.053, 0.7], [0.094, 0.78], [0, 0.78]], [0, 0.08, 0], 'iron')
    for (const x of [-0.027, 0.027]) model.branch('street-lamp-scroll-arm', [x, 0.82, 0], [x * 2.1, 0.95, 0], 0.018, 'brass')
    model.box('street-lamp-lantern-base', [0.35, 0.055, 0.31], [0, 0.95, 0], 'iron')
    for (const x of [-0.082, 0.082]) model.box('street-lamp-glass-pane', [0.018, 0.2, 0.14], [x, 0.83, 0], 'lampGlass')
    for (const z of [-0.065, 0.065]) model.box('street-lamp-glass-pane', [0.15, 0.2, 0.018], [0, 0.83, z], 'lampGlass')
    model.box('street-lamp-hipped-cap', [0.39, 0.07, 0.35], [0, 0.965, 0], 'iron')
    model.lathe('street-lamp-finial', [[0, 0], [0.06, 0], [0.035, 0.07], [0, 0.15]], [0, 1, 0], 'iron')
    if (lit) {
      model.orb('street-lamp-flame', [0.075, 0.14, 0.075], [0, 0.83, 0], 'amberGlow')
      model.glow([0, 0.84, 0], 'amberGlow', 3.2, 4.8, 0.045)
    }
  },
  'stone-well': model => {
    model.cylinder('old-well-mossy-stone-course', [0.96, 0.38, 0.96], [0, 0.19, 0], 'granite')
    model.cylinder('old-well-inner-shadow', [0.59, 0.32, 0.59], [0, 0.27, 0], 'basalt')
    model.lathe('old-well-lipped-stone-rim', [[0.29, 0.33], [0.495, 0.33], [0.495, 0.45], [0.29, 0.45], [0.29, 0.33]], [0, 0, 0], 'moss')
    model.cylinder('old-well-water', [0.54, 0.018, 0.54], [0, 0.365, 0], 'relic')
    for (const x of [-0.39, 0.39]) model.branch('old-well-forged-arch-post', [x, 0.35, 0], [x, 0.97, 0], 0.035, 'iron')
    model.branch('old-well-forged-arch', [-0.4, 0.96, 0], [0, 1.04, 0], 0.032, 'iron')
    model.branch('old-well-forged-arch', [0, 1.04, 0], [0.4, 0.96, 0], 0.032, 'iron')
    model.ring('old-well-rope-pulley', 0.09, 0.018, [0, 0.91, 0], 'brass')
    for (const y of [0.74, 0.68, 0.62, 0.56]) model.branch('old-well-rusty-chain-link', [-0.012, y, 0.015], [0.012, y - 0.035, 0.015], 0.008, 'copper')
    model.branch('old-well-hanging-rope', [0, 0.84, 0.02], [0, 0.51, 0.02], 0.013, 'cord')
  },
  handcart: model => {
    model.box('mail-cart-oak-bed', [0.89, 0.075, 0.78], [0, 0.37, 0], 'weatheredOak')
    for (const x of [-0.39, 0.39]) {
      model.box('mail-cart-iron-side-rail', [0.045, 0.13, 0.75], [x, 0.46, 0], 'iron')
      model.roll('mail-cart-iron-spoked-wheel', [0.09, 0.38, 0.38], [x * 1.08, 0.2, 0], 'iron')
      model.ring('mail-cart-wheel-tire', 0.174, 0.025, [x * 1.08, 0.2, 0], 'soot', true)
    }
    for (const x of [-0.31, 0.31]) model.branch('mail-cart-oak-handle', [x, 0.39, -0.34], [x, 0.76, -0.49], 0.025, 'woodEdge')
    model.box('mail-cart-leather-suitcase', [0.58, 0.36, 0.45], [0, 0.59, 0.02], 'leather')
    model.box('mail-cart-brass-case-clasp', [0.085, 0.12, 0.035], [0, 0.59, 0.255], 'brass')
    model.box('mail-cart-parcel-wrapping', [0.34, 0.19, 0.32], [0.12, 0.87, 0.02], 'cloth')
    model.branch('mail-cart-parcel-twine', [0.12, 0.78, 0.19], [0.12, 0.96, -0.14], 0.012, 'cord')
  },
  'notice-board': model => {
    for (const x of [-0.39, 0.39]) model.box('town-notice-oak-post', [0.08, 0.96, 0.1], [x, 0.48, 0], 'weatheredOak')
    model.box('town-notice-glass-case-frame', [0.88, 0.58, 0.14], [0, 0.68, 0.015], 'mahogany')
    model.box('town-notice-glass-door', [0.75, 0.45, 0.018], [0, 0.69, 0.093], 'glass')
    model.box('town-notice-yellowed-clipping', [0.32, 0.26, 0.018], [-0.19, 0.7, 0.11], 'paper')
    model.box('town-notice-faded-handbill', [0.25, 0.32, 0.018], [0.2, 0.67, 0.11], 'paper')
    model.box('town-notice-clipping-ink', [0.22, 0.028, 0.012], [-0.19, 0.76, 0.126], 'ink')
    for (const y of [0.68, 0.63]) model.box('town-notice-faded-print', [0.19, 0.014, 0.012], [-0.19, y, 0.126], 'burgundy')
    model.box('town-notice-shelf', [1.02, 0.07, 0.19], [0, 0.34, 0.025], 'mahogany')
  },
  'wooden-fence': model => {
    for (const x of [-0.47, 0.47]) {
      model.box('garden-fence-brick-pier', [0.19, 0.94, 0.2], [x, 0.47, 0], 'granite')
      model.box('garden-fence-pier-cap', [0.24, 0.07, 0.25], [x, 0.95, 0], 'marbleVein')
    }
    for (const y of [0.25, 0.82]) model.branch('garden-fence-iron-rail', [-0.38, y, 0], [0.38, y, 0], 0.027, 'iron')
    for (const x of [-0.34, -0.17, 0, 0.17, 0.34]) {
      model.branch('garden-fence-cast-iron-picket', [x, 0.26, 0], [x, 0.82, 0], 0.018, 'iron')
      model.lathe('garden-fence-spear-finial', [[0, 0], [0.04, 0], [0.027, 0.07], [0, 0.15]], [x, 0.82, 0], 'iron')
    }
  },
  'hay-bale': model => {
    model.shape('straw-bale-coarse-straw', [[-0.45, 0.08], [-0.4, 0.48], [-0.31, 0.58], [0.31, 0.58], [0.43, 0.47], [0.45, 0.08]], 0.68, [0, 0, 0], 'ochre')
    for (const x of [-0.28, 0, 0.28]) model.branch('straw-bale-hemp-twine', [x, 0.1, -0.34], [x, 0.54, -0.34], 0.014, 'cord')
    model.box('hay-bale-old-burlap-sack', [0.43, 0.39, 0.35], [0.15, 0.28, 0.08], 'cloth')
    model.branch('burlap-sack-tied-mouth', [0.03, 0.51, 0.08], [0.27, 0.51, 0.08], 0.018, 'cord')
    for (const x of [-0.2, 0.2]) model.branch('straw-bale-loose-stem', [x, 0.42, 0.34], [x * 1.1, 0.59, 0.34], 0.009, 'ochre')
  },
  generic: catalogPlinth,
}

export function buildCthulhuProp(
  three: typeof THREE,
  prop: PropV2,
  view: PropBuildContext<THREE.Texture>,
): BuiltProp3D<THREE.Object3D> {
  const model = new PropModel(three, prop, view)
  builders[prop.category](model)
  return model.build()
}
