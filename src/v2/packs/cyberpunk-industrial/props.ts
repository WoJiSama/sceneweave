import type * as THREE from 'three'
import type { BuiltProp3D, BuiltPropLight, PropBuildContext, PropCategory, PropV2 } from '@sceneweave/core'

type Vec3 = readonly [x: number, y: number, z: number]
type Outline = readonly (readonly [x: number, y: number])[]

const cyan = '#43ddf1'
const amber = '#ffb35d'

const finishes = {
  steel: { color: '#354653', roughness: 0.47, metalness: 0.69 },
  edge: { color: '#6a818c', roughness: 0.4, metalness: 0.71 },
  dark: { color: '#202c35', roughness: 0.71, metalness: 0.32 },
  yellow: { color: '#c4a044', roughness: 0.55, metalness: 0.29 },
  concrete: { color: '#606969', roughness: 0.89, metalness: 0.08 },
  oxide: { color: '#7b5849', roughness: 0.74, metalness: 0.39 },
  fabric: { color: '#35626a', roughness: 0.81, metalness: 0.07 },
  soil: { color: '#303c38', roughness: 0.95, metalness: 0.02 },
  leaf: { color: '#315b54', roughness: 0.79, metalness: 0.03 },
  leafTip: { color: '#588674', roughness: 0.71, metalness: 0.04 },
  cyan: { color: '#287885', emissive: cyan, emissiveIntensity: 0.93, roughness: 0.27, metalness: 0.22 },
  amber: { color: '#985a2d', emissive: amber, emissiveIntensity: 1.12, roughness: 0.31, metalness: 0.17 },
  holo: {
    color: '#226f7e', emissive: '#28adc2', emissiveIntensity: 0.6, roughness: 0.32,
    metalness: 0.12, transparent: true, opacity: 0.76, depthWrite: false,
  },
} satisfies Record<string, THREE.MeshStandardMaterialParameters>

type Finish = keyof typeof finishes
type Glow = 'cyan' | 'amber'

class PropModel {
  readonly group: THREE.Group
  readonly lights: BuiltPropLight[] = []
  readonly animators: NonNullable<BuiltProp3D['animators']> = []
  readonly segments: number
  private readonly materials = new Map<Finish, THREE.MeshStandardMaterial>()

  constructor(readonly three: typeof THREE, readonly prop: PropV2, readonly context: PropBuildContext<THREE.Texture>) {
    this.group = new three.Group()
    this.segments = context.quality === 'high' ? 24 : 12
  }

  material(finish: Finish): THREE.MeshStandardMaterial {
    let material = this.materials.get(finish)
    if (!material) {
      const tint = finish === 'steel' || finish === 'fabric' || finish === 'concrete' ? this.prop.tint : undefined
      material = new this.three.MeshStandardMaterial({ ...finishes[finish], ...(tint ? { color: tint } : {}) })
      this.materials.set(finish, material)
    }
    return material
  }

  private mesh(name: string, geometry: THREE.BufferGeometry, position: Vec3, finish: Finish): void {
    const mesh = new this.three.Mesh(geometry, this.material(finish))
    mesh.name = name
    mesh.position.set(...position)
    mesh.castShadow = mesh.receiveShadow = finish !== 'holo'
    this.group.add(mesh)
  }

  box(name: string, size: Vec3, position: Vec3, finish: Finish, tilt = 0): void {
    const geometry = new this.three.BoxGeometry(...size)
    if (tilt) geometry.rotateX(tilt)
    this.mesh(name, geometry, position, finish)
  }

  cylinder(name: string, size: Vec3, position: Vec3, finish: Finish, top = 1, bottom = 1): void {
    const geometry = new this.three.CylinderGeometry(top / 2, bottom / 2, 1, this.segments)
    geometry.scale(...size)
    this.mesh(name, geometry, position, finish)
  }

  pipeCap(name: string, size: Vec3, position: Vec3, finish: Finish): void {
    const geometry = new this.three.CylinderGeometry(0.5, 0.5, 1, this.segments)
    geometry.rotateZ(Math.PI / 2).scale(...size)
    this.mesh(name, geometry, position, finish)
  }

  collar(name: string, size: Vec3, position: Vec3, finish: Finish, innerRatio: number, axis: 'y' | 'x' = 'y'): void {
    const inner = innerRatio / 2
    const outline = [[inner, -0.5], [0.5, -0.5], [0.5, 0.5], [inner, 0.5], [inner, -0.5]]
    const profile = outline.map(([x, y]) => new this.three.Vector2(x, y))
    const geometry = new this.three.LatheGeometry(profile, this.segments)
    if (axis === 'x') geometry.rotateZ(Math.PI / 2)
    geometry.scale(...size)
    this.mesh(name, geometry, position, finish)
  }

  profile(name: string, [first, ...rest]: Outline, depth: number, position: Vec3, finish: Finish, crosswise = false): void {
    const shape = new this.three.Shape()
    shape.moveTo(...first)
    for (const point of rest) shape.lineTo(...point)
    shape.closePath()
    const geometry = new this.three.ExtrudeGeometry(shape, { depth, bevelEnabled: false })
    geometry.translate(0, 0, -depth / 2)
    if (crosswise) geometry.rotateY(Math.PI / 2)
    this.mesh(name, geometry, position, finish)
  }

  facet(name: string, size: Vec3, position: Vec3, finish: Finish, turn = 0): void {
    const geometry = new this.three.IcosahedronGeometry(0.5, this.context.quality === 'high' ? 1 : 0)
    geometry.rotateY(turn).scale(...size)
    this.mesh(name, geometry, position, finish)
  }

  beam(name: string, from: Vec3, to: Vec3, thickness: number, finish: Finish): void {
    const base = new this.three.Vector3(...from)
    const direction = new this.three.Vector3(...to).sub(base)
    const geometry = new this.three.BoxGeometry(thickness, direction.length(), thickness)
    geometry.applyQuaternion(new this.three.Quaternion().setFromUnitVectors(new this.three.Vector3(0, 1, 0), direction.clone().normalize()))
    this.mesh(name, geometry, base.addScaledVector(direction, 0.5).toArray(), finish)
  }

  light([x, y, z]: Vec3, color: string, intensity: number, flicker?: number): void {
    const { width, height, depth } = this.prop.sizeMm
    const distance = Math.min(7, Math.max(0.85, Math.max(width, height, depth) * 0.0019))
    this.lights.push({ x, y, z, color, intensity, distance, flicker })
  }

  pulse(finish: Glow): void {
    const material = this.material(finish)
    const base = material.emissiveIntensity
    const phase = this.context.rand() * Math.PI * 2
    this.animators.push(elapsed => {
      material.emissiveIntensity = base * (1 + Math.sin(elapsed * 2.8 + phase) * 0.12)
    })
  }

  build(): BuiltProp3D<THREE.Object3D> {
    const bounds = new this.three.Box3().setFromObject(this.group)
    const span = bounds.getSize(new this.three.Vector3())
    const origin = bounds.getCenter(new this.three.Vector3()).setY(bounds.min.y)
    const { width, height, depth } = this.prop.sizeMm
    const fit = new this.three.Vector3(width / 1000 / span.x, height / 1000 / span.y, depth / 1000 / span.z)
    const object = new this.three.Group()
    object.name = `cyberpunk-${this.prop.category}`
    this.group.position.copy(origin).multiply(fit).negate()
    this.group.scale.copy(fit)
    if (height === 0) {
      // Keep flat props lit by preserving their vertex normals at zero height.
      this.group.scale.y = 1
      for (const node of this.group.children) {
        if (!(node instanceof this.three.Mesh)) continue
        const positions = node.geometry.getAttribute('position')
        for (let i = 0; i < positions.count; i++) positions.setY(i, 0)
        node.geometry.computeBoundingBox()
        node.position.y = 0
      }
    }
    object.add(this.group, contactShadow(this.three, width / 1000, height / 1000, depth / 1000, this.segments))

    const lights = this.lights.map(light => {
      const position = new this.three.Vector3(light.x, light.y, light.z).sub(origin).multiply(fit)
      return { ...light, x: position.x, y: position.y, z: position.z }
    })
    const glow = this.prop.glow
    if (glow && lights.length) {
      lights[0] = { ...lights[0], color: glow.color, intensity: glow.intensity, distance: glow.radiusMm / 1000, flicker: glow.flicker }
    }
    return { object, castShadow: true, lights, animators: this.animators }
  }
}

function contactShadow(three: typeof THREE, width: number, height: number, depth: number, segments: number): THREE.Mesh {
  const positions = [0, 0, 0]
  const colors = [1, 1, 1, 0.46]
  const indices: number[] = []
  const rings = [[0.47, 0.4], [0.74, 0.23], [0.9, 0.07], [1, 0]]
  for (let ring = 0; ring < rings.length; ring++) {
    const [radius, opacity] = rings[ring]
    for (let i = 0; i < segments; i++) {
      const angle = i * Math.PI * 2 / segments
      positions.push(Math.cos(angle) * width * radius / 2, 0, Math.sin(angle) * depth * radius / 2)
      colors.push(1, 1, 1, opacity)
      const vertex = 1 + ring * segments + i
      const next = 1 + ring * segments + (i + 1) % segments
      if (ring === 0) indices.push(0, next, vertex)
      else indices.push(vertex - segments, next, vertex, vertex - segments, next - segments, next)
    }
  }
  const geometry = new three.BufferGeometry()
  geometry.setAttribute('position', new three.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new three.Float32BufferAttribute(colors, 4))
  geometry.setIndex(indices)
  const material = new three.MeshBasicMaterial({
    color: '#0a121c', transparent: true, depthWrite: false, vertexColors: true,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  })
  const shadow = new three.Mesh(geometry, material)
  shadow.name = 'contact-shadow'
  shadow.position.y = Math.min(0.012, height * 0.2)
  return shadow
}

function indicator(model: PropModel, size: Vec3, at: Vec3): void {
  model.box('indicator-housing', size, at, 'dark')
  model.box('indicator-strip', [size[0] * 0.75, size[1] * 0.39, size[2] * 0.2], [at[0], at[1], at[2] + size[2] * 0.52], 'cyan')
}

function screen(model: PropModel, width: number, height: number, [x, y, z]: Vec3, tilt = -0.16): void {
  model.box('console-screen-frame', [width + 0.045, height + 0.038, 0.07], [x, y, z], 'dark', tilt)
  model.box('console-screen', [width, height, 0.016], [x, y + 0.006, z + 0.034], 'holo', tilt)
  model.box('screen-header', [width * 0.8, height * 0.045, 0.012], [x, y + height * 0.28, z + 0.045], 'cyan', tilt)
  for (let i = 0; i < 3; i++) {
    model.box('screen-status-line', [width * (0.43 - i * 0.073), height * 0.035, 0.008],
      [x - width * 0.12, y - i * height * 0.1, z + 0.046 + i * 0.006], i === 2 ? 'amber' : 'cyan', tilt)
  }
}

function terminal(model: PropModel, style: 'desk' | 'watch' | 'counter' | 'altar'): void {
  const closedBase = style === 'counter' || style === 'altar'
  const support = closedBase ? 0.35 : 0.095
  for (const x of [-0.33, 0.33]) {
    model.box('terminal-foot', [support + 0.08, 0.09, 0.82], [x, 0.045, 0], 'dark')
    model.box('terminal-support', [support, 0.61, closedBase ? 0.77 : 0.65], [x, 0.34, 0], 'steel')
    model.box('terminal-edge-trim', [support * 0.76, 0.035, 0.045], [x, 0.49, closedBase ? 0.394 : 0.332], 'yellow')
  }
  if (closedBase) {
    model.box('terminal-cabinet', [0.64, 0.46, 0.72], [0, 0.34, 0], 'steel')
    indicator(model, [0.21, 0.06, 0.018], [0, 0.39, 0.368])
  } else {
    model.box('terminal-cross-brace', [0.69, 0.11, 0.075], [0, 0.37, -0.26], 'edge')
  }
  model.box('terminal-deck', [1.03, 0.083, 1], [0, 0.64, 0], 'steel')
  model.box('terminal-fascia', [0.98, 0.037, 0.025], [0, 0.652, 0.495], 'edge')
  model.box('keyboard-tray', [0.45, 0.027, 0.24], [0, 0.69, 0.21], 'dark')
  for (const z of [0.15, 0.21, 0.27]) {
    model.box('recessed-keys', [0.34, 0.013, 0.022], [0, 0.708, z], z === 0.27 ? 'cyan' : 'edge')
  }
  model.box('display-stand', [0.22, 0.15, 0.16], [0, 0.744, -0.27], 'edge')
  const twin = style === 'watch'
  screen(model, twin ? 0.35 : 0.52, 0.23, [twin ? -0.2 : 0, 0.877, -0.26])
  if (twin) screen(model, 0.35, 0.23, [0.2, 0.877, -0.26])
  model.light([0, 0.89, -0.11], cyan, twin ? 2.6 : 2.1)
}

function cargoCrate(model: PropModel, duffel: boolean): void {
  if (duffel) {
    model.profile('cargo-duffel', [[-0.49, 0.04], [-0.45, 0.72], [-0.32, 0.95], [0.32, 0.95], [0.45, 0.72], [0.49, 0.04]], 0.8, [0, 0, 0], 'fabric')
    model.box('duffel-skid', [1, 0.12, 0.86], [0, 0.06, 0], 'dark')
    for (const x of [-0.24, 0.24]) {
      model.box('tie-down-strap', [0.09, 0.052, 0.84], [x, 0.944, 0], 'yellow')
      model.box('strap-fastener', [0.092, 0.16, 0.025], [x, 0.8, 0.404], 'edge')
    }
  } else {
    model.box('container-shell', [0.91, 0.77, 0.89], [0, 0.51, 0], 'steel')
    for (const y of [0.072, 0.93]) model.box('container-frame', [1, 0.144, 1], [0, y, 0], 'dark')
    for (const x of [-0.45, 0.45]) {
      for (const z of [-0.45, 0.45]) model.box('container-corner-post', [0.09, 0.88, 0.096], [x, 0.49, z], 'edge')
    }
    for (const x of [-0.34, -0.19, 0.19, 0.34]) {
      model.box('cargo-hazard-banding', [0.087, 0.025, 0.85], [x, 1.006, 0], 'yellow')
      for (const z of [-0.454, 0.454]) model.box('container-pressed-rib', [0.048, 0.72, 0.039], [x, 0.49, z], 'steel')
    }
  }
  indicator(model, [0.16, 0.13, 0.025], [0, 0.65, duffel ? 0.407 : 0.455])
}

function drum(model: PropModel, open: boolean, reactorVat = false): void {
  model.cylinder('coolant-drum-foot', [0.96, 0.12, 0.96], [0, 0.06, 0], 'dark')
  model.cylinder('coolant-drum-body', [0.85, 0.74, 0.85], [0, 0.48, 0], reactorVat ? 'oxide' : 'steel')
  for (const y of [0.19, 0.69]) model.cylinder('drum-impact-hoop', [1, 0.078, 1], [0, y, 0], 'edge')
  model.cylinder('drum-hazard-band', [0.86, 0.113, 0.86], [0, 0.42, 0], 'yellow')
  if (open) {
    model.collar('vat-rim', [0.97, 0.17, 0.97], [0, 0.918, 0], 'edge', 0.81)
    model.cylinder('exposed-coolant', [0.79, 0.021, 0.79], [0, 0.929, 0], 'cyan')
  } else {
    model.cylinder('drum-lid', [0.97, 0.09, 0.97], [0, 0.89, 0], 'dark')
    model.cylinder('coolant-lid-gauge', [0.33, 0.028, 0.33], [0.11, 0.946, -0.08], 'cyan')
    model.box('drum-release-tab', [0.21, 0.05, 0.14], [-0.19, 0.952, 0.11], 'edge')
  }
  indicator(model, [0.22, 0.12, 0.041], [0, 0.55, 0.42])
  model.light([0, 0.965, open ? 0 : 0.24], cyan, reactorVat ? 2.9 : 1.7)
}

function beacon(model: PropModel, kind: 'lantern' | 'brazier' | 'campfire' | 'candle'): void {
  const color = kind === 'lantern' || kind === 'candle' ? 'amber' : 'cyan'
  const wide = kind === 'campfire' || kind === 'brazier'
  const cageRadius = wide ? 0.38 : 0.33
  model.cylinder('beacon-anchor', [1, 0.14, 1], [0, 0.07, 0], 'dark')
  model.cylinder('beacon-pedestal', [wide ? 0.64 : 0.54, 0.4, wide ? 0.64 : 0.54], [0, 0.32, 0], 'steel', 0.92)
  model.cylinder('beacon-safety-collar', [0.76, 0.085, 0.76], [0, 0.45, 0], 'yellow')
  model.cylinder('emitter-housing', [0.9, 0.14, 0.9], [0, 0.55, 0], 'dark', 1, 0.77)
  model.cylinder('beacon-emitter', [wide ? 0.59 : 0.46, 0.29, wide ? 0.59 : 0.46], [0, 0.72, 0], color, wide ? 0.62 : 0.92)
  for (let i = 0; i < 4; i++) {
    const angle = Math.PI / 4 + i * Math.PI / 2
    model.box('emitter-guard', [0.075, 0.37, 0.075], [Math.cos(angle) * cageRadius, 0.749, Math.sin(angle) * cageRadius], 'edge')
  }
  if (kind === 'candle') {
    for (const x of [-0.24, 0.24]) model.cylinder('auxiliary-marker', [0.18, 0.29, 0.18], [x, 0.64, 0.31], 'amber')
  }
  if (wide) model.facet('ion-core', [0.29, 0.35, 0.29], [0, 0.83, 0], color)
  else model.cylinder('beacon-cap', [0.75, 0.1, 0.75], [0, 0.95, 0], 'dark', 0.74)
  model.light([0, 0.84, 0], color === 'amber' ? amber : cyan, wide ? 4.1 : 3.25, wide ? 0.11 : 0.055)
  model.pulse(color)
}

function seat(model: PropModel, kind: 'stool' | 'workbench' | 'dock-bench'): void {
  if (kind === 'stool') {
    model.cylinder('stool-foot', [0.86, 0.08, 0.86], [0, 0.04, 0], 'dark')
    model.cylinder('stool-pedestal', [0.24, 0.7, 0.24], [0, 0.41, 0], 'steel')
    model.collar('stool-footrest', [0.61, 0.075, 0.61], [0, 0.32, 0], 'edge', 0.7)
    model.box('footrest-brace', [0.57, 0.038, 0.081], [0, 0.32, 0], 'steel')
    model.cylinder('stool-seat-rim', [1, 0.13, 1], [0, 0.88, 0], 'edge')
    model.cylinder('stool-seat', [0.91, 0.11, 0.91], [0, 0.945, 0], 'fabric')
    return
  }
  for (const x of [-0.34, 0.34]) {
    model.box('bench-skid', [0.23, 0.12, 0.91], [x, 0.06, 0], 'dark')
    model.box('bench-pier', [0.16, 0.7, 0.74], [x, 0.4, 0], kind === 'dock-bench' ? 'concrete' : 'steel')
    model.box('bench-fastener', [0.075, 0.09, 0.027], [x, 0.61, 0.382], 'yellow')
  }
  model.box('bench-frame', [0.96, 0.14, 0.91], [0, 0.79, 0], 'dark')
  for (const z of [-0.34, 0, 0.34]) model.box('bench-riveted-slat', [1, 0.14, 0.31], [0, 0.93, z], 'steel')
  for (const x of [-0.45, 0.45]) model.box('bench-corner-cap', [0.07, 0.045, 1], [x, 0.993, 0], 'edge')
}

function berth(model: PropModel, kind: 'bed' | 'bedroll' | 'stasis'): void {
  const stasis = kind === 'stasis'
  const roll = kind === 'bedroll'
  model.box('berth-skid', [0.92, 0.17, 1], [0, 0.085, 0], 'dark')
  model.profile('berth-shell', [[-0.5, 0.15], [-0.45, 0.65], [-0.32, 0.75], [0.32, 0.75], [0.45, 0.65], [0.5, 0.15]],
    0.92, [0, 0, 0], roll ? 'fabric' : 'steel')
  for (const x of [-0.46, 0.46]) model.box('berth-impact-rail', [0.085, 0.18, 0.92], [x, 0.49, 0], 'edge')
  if (stasis) {
    model.profile('stasis-lid', [[-0.43, 0.68], [-0.34, 0.91], [-0.22, 0.98], [0.22, 0.98], [0.34, 0.91], [0.43, 0.68]],
      0.86, [0, 0, 0], 'dark')
    model.box('stasis-view-panel', [0.43, 0.05, 0.58], [0, 0.986, -0.06], 'holo')
    for (const x of [-0.18, 0.18]) model.box('stasis-coolant-strip', [0.031, 0.016, 0.46], [x, 1.012, -0.06], 'cyan')
    for (const z of [-0.39, 0.36]) model.box('stasis-lock', [0.29, 0.06, 0.09], [0, 0.937, z], 'yellow')
    model.light([0, 1.015, -0.04], cyan, 1.9)
  } else {
    model.box('sleeping-pad', [0.77, 0.16, 0.85], [0, 0.776, 0.02], 'fabric')
    model.box('bolster', [0.66, 0.11, 0.19], [0, 0.905, -0.3], 'edge')
    if (roll) {
      for (const z of [-0.13, 0.26]) model.box('bedroll-strap', [0.8, 0.046, 0.09], [0, 0.868, z], 'yellow')
    } else {
      model.box('bunk-headboard', [0.88, 0.46, 0.065], [0, 0.796, -0.46], 'steel')
      indicator(model, [0.25, 0.063, 0.018], [0, 0.957, -0.426])
    }
  }
}

function reactor(model: PropModel, forge: boolean): void {
  model.box('reactor-plinth', [1, 0.12, 1], [0, 0.06, 0], 'dark')
  model.box('reactor-bulkhead', [0.91, 0.68, 0.92], [0, 0.455, 0], 'steel')
  model.box('reactor-service-cap', [0.97, 0.09, 0.93], [0, 0.815, 0], 'edge')
  model.box('vent-recess', [0.63, 0.4, 0.06], [0, 0.48, 0.463], 'dark')
  const ventColor = forge ? 'amber' : 'cyan'
  for (const y of [0.35, 0.44, 0.53, 0.62]) {
    model.box('reactor-emissive-vent', [0.49, 0.027, 0.029], [0, y, 0.502], ventColor)
    model.box('vent-louver', [0.54, 0.022, 0.057], [0, y + 0.025, 0.51], 'edge', -0.2)
  }
  for (const x of [-0.413, 0.413]) {
    model.box('reactor-bumper', [0.095, 0.56, 0.11], [x, 0.44, 0.464], 'oxide')
    model.box('reactor-hazard-tag', [0.092, 0.09, 0.042], [x, 0.57, 0.525], 'yellow')
  }
  const pipeX = forge ? 0.26 : -0.23
  model.cylinder('heat-exchanger-stack', [0.25, 0.21, 0.25], [pipeX, 0.92, -0.22], 'oxide')
  model.cylinder('stack-cap', [0.29, 0.04, 0.29], [pipeX, 1.037, -0.22], 'dark')
  model.light([0, 0.49, 0.541], forge ? amber : cyan, forge ? 3.8 : 2.85, 0.085)
  model.pulse(ventColor)
}

function workshopPress(model: PropModel): void {
  model.box('press-bed', [1, 0.13, 0.92], [0, 0.065, 0], 'dark')
  for (const x of [-0.37, 0.37]) {
    model.box('press-upright', [0.16, 0.74, 0.68], [x, 0.49, 0], 'steel')
    model.box('press-guard-stripe', [0.11, 0.17, 0.028], [x, 0.69, 0.35], 'yellow')
  }
  model.box('press-header', [0.94, 0.19, 1], [0, 0.905, 0], 'edge')
  model.cylinder('press-piston', [0.3, 0.34, 0.28], [0, 0.68, 0], 'edge')
  model.box('press-die', [0.44, 0.18, 0.51], [0, 0.23, 0], 'steel')
}

function toolRack(model: PropModel): void {
  model.box('tool-locker-skid', [1, 0.12, 1], [0, 0.06, 0], 'dark')
  model.box('tool-locker-back', [0.95, 0.79, 0.14], [0, 0.5, -0.36], 'steel')
  for (const x of [-0.44, 0.44]) model.box('locker-jamb', [0.11, 0.84, 0.73], [x, 0.53, 0.01], 'edge')
  for (const y of [0.28, 0.94]) model.box('tool-shelf', [0.91, 0.12, 0.94], [0, y, 0], 'steel')
  model.box('tool-mounting-rail', [0.77, 0.09, 0.14], [0, 0.72, -0.23], 'dark')
  for (const x of [-0.27, -0.08, 0.16, 0.29]) {
    model.box('hanging-tool', [0.065, 0.29, 0.075], [x, 0.55, -0.13], 'edge')
    model.box('tool-grip', [0.092, 0.12, 0.095], [x, 0.435, -0.117], x === 0.16 ? 'yellow' : 'oxide')
  }
}

function kiosk(model: PropModel): void {
  model.box('kiosk-anchor', [1, 0.1, 1], [0, 0.05, 0], 'dark')
  model.box('kiosk-cabinet', [0.77, 0.49, 0.73], [0, 0.32, 0], 'steel')
  model.box('kiosk-ledge', [0.94, 0.08, 0.9], [0, 0.578, 0], 'edge')
  for (const x of [-0.41, 0.41]) model.box('kiosk-mast', [0.075, 0.39, 0.15], [x, 0.77, -0.34], 'steel')
  model.box('kiosk-visor', [1, 0.064, 0.83], [0, 0.968, 0], 'dark')
  model.box('kiosk-neon-fascia', [0.85, 0.026, 0.02], [0, 0.967, 0.422], 'amber')
  screen(model, 0.61, 0.27, [0, 0.773, -0.2])
  indicator(model, [0.28, 0.07, 0.025], [0, 0.435, 0.369])
  model.light([0, 0.79, 0.02], cyan, 2.8)
}

function safetyRail(model: PropModel): void {
  for (const x of [-0.43, 0.43]) {
    model.box('rail-anchor', [0.14, 0.09, 1], [x, 0.045, 0], 'dark')
    model.box('rail-upright', [0.072, 0.88, 0.36], [x, 0.51, 0], 'edge')
    model.box('rail-warning-sleeve', [0.088, 0.135, 0.39], [x, 0.8, 0], 'yellow')
  }
  model.box('upper-handrail', [1, 0.1, 0.4], [0, 0.95, 0], 'steel')
  model.box('lower-handrail', [0.92, 0.075, 0.27], [0, 0.55, 0], 'steel')
  model.box('rail-toe-guard', [0.94, 0.145, 0.27], [0, 0.175, 0], 'oxide')
}

function cage(model: PropModel): void {
  model.box('cage-base-frame', [1, 0.075, 1], [0, 0.0375, 0], 'dark')
  for (const x of [-0.46, 0.46]) {
    for (const z of [-0.46, 0.46]) {
      model.box('cage-corner-post', [0.08, 0.96, 0.08], [x, 0.5, z], 'edge')
      model.box('cage-warning-collar', [0.092, 0.11, 0.092], [x, 0.77, z], 'yellow')
    }
    model.box('cage-roof-rail', [0.063, 0.05, 0.97], [x, 0.975, 0], 'steel')
  }
  for (const z of [-0.46, 0.46]) model.box('cage-roof-rail', [0.97, 0.05, 0.063], [0, 0.975, z], 'steel')
  for (const step of [-0.32, -0.16, 0, 0.16, 0.32]) {
    for (const side of [-0.46, 0.46]) {
      model.box('security-picket', [0.028, 0.9, 0.032], [step, 0.51, side], 'steel')
      model.box('security-picket', [0.032, 0.9, 0.028], [side, 0.51, step], 'steel')
    }
    model.box('cage-roof-picket', [0.94, 0.043, 0.027], [0, 0.963, step], 'steel')
  }
  model.box('sliding-gate-latch', [0.2, 0.075, 0.064], [0.16, 0.47, 0.461], 'yellow')
}

function bollard(model: PropModel): void {
  model.box('gantry-anchor-plate', [1, 0.12, 1], [0, 0.06, 0], 'dark')
  model.cylinder('gantry-bollard', [0.7, 0.78, 0.7], [0, 0.49, 0], 'steel', 0.91)
  model.cylinder('bollard-hazard-collar', [0.69, 0.13, 0.69], [0, 0.74, 0], 'yellow')
  model.cylinder('bollard-end-cap', [0.74, 0.16, 0.74], [0, 0.92, 0], 'edge', 0.66)
  for (const x of [-0.38, 0.38]) {
    for (const z of [-0.38, 0.38]) model.cylinder('anchor-bolt', [0.093, 0.041, 0.093], [x, 0.14, z], 'edge')
  }
}

function spentPipe(model: PropModel, conduit: boolean): void {
  const length = conduit ? 0.89 : 0.83
  model.collar('reclaimed-pipe-body', [length, 0.78, 0.77], [0, 0.52, 0], conduit ? 'steel' : 'oxide', 0.79, 'x')
  for (const x of [-0.4, 0.4]) {
    model.collar('pipe-flange', [0.14, 0.95, 1], [x, 0.52, 0], 'edge', 0.63, 'x')
    model.pipeCap('recessed-pipe-end', [0.026, 0.65, 0.66], [x * 0.72, 0.52, 0], 'dark')
    model.box('pipe-saddle', [0.145, 0.15, 0.88], [x, 0.075, 0], 'dark')
  }
  model.box('pipe-tag', [0.19, 0.04, 0.17], [0.16, 0.907, 0.17], 'yellow')
}

function barrier(model: PropModel): void {
  model.profile('concrete-jersey-barrier', [[-0.5, 0], [0.5, 0], [0.5, 0.16], [0.26, 0.43], [0.17, 0.89], [0.1, 1],
    [-0.1, 1], [-0.17, 0.89], [-0.26, 0.43], [-0.5, 0.16]], 1, [0, 0, 0], 'concrete', true)
  for (const x of [-0.36, 0, 0.36]) {
    model.box('barrier-reflector', [0.16, 0.083, 0.016], [x, 0.648, 0.222], 'yellow', -0.18)
  }
  model.box('barrier-lifting-plate', [0.28, 0.025, 0.18], [0, 1, 0], 'edge')
}

function rubble(model: PropModel): void {
  model.facet('concrete-fragment', [0.66, 0.74, 0.68], [-0.15, 0.36, 0.09], 'concrete', 0.4)
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 2 / 5 + model.context.rand() * 0.37
    const width = 0.23 + model.context.rand() * 0.21
    model.facet('scattered-debris', [width, 0.4, width], [0.35 * Math.cos(angle), 0.19, 0.35 * Math.sin(angle)], i % 2 ? 'steel' : 'concrete', angle)
  }
  model.beam('exposed-rebar', [-0.17, 0.51, 0.17], [0.27, 0.85, 0.29], 0.04, 'oxide')
}

function planter(model: PropModel, height: number, width: number): void {
  model.box('planter-heel', [width * 0.89, height * 0.26, width * 0.89], [0, height * 0.13, 0], 'dark')
  model.box('precast-planter', [width, height * 0.73, width], [0, height * 0.56, 0], 'concrete')
  model.box('planter-rim', [width * 1.04, height * 0.19, width * 1.04], [0, height * 0.905, 0], 'edge')
  model.box('planter-bed', [width * 0.83, height * 0.11, width * 0.83], [0, height, 0], 'soil')
  model.box('drainage-strip', [width * 0.64, height * 0.09, 0.026], [0, height * 0.62, width * 0.5], 'fabric')
}

function tree(model: PropModel, kind: 'pine' | 'broadleaf' | 'willow' | 'dead'): void {
  planter(model, 0.14, 0.62)
  model.cylinder('trunk', [0.18, 0.65, 0.17], [0, 0.433, 0], 'oxide', 0.57)
  if (kind === 'pine') {
    const seeded = model.prop.modelSeed !== undefined
    const phase = seeded ? model.context.rand() * Math.PI * 2 : 0
    const sway = seeded ? 0.06 + model.context.rand() * 0.12 : 0
    for (let level = 0; level < 3; level++) {
      const span = (0.95 - level * 0.19) * (seeded ? 0.9 + model.context.rand() * 0.2 : 1)
      const offset = sway * level / 2
      model.cylinder('conifer-crown', [span, 0.41, span],
        [offset * Math.cos(phase), 0.59 + level * 0.15, offset * Math.sin(phase)], level === 2 ? 'leafTip' : 'leaf', 0.12)
    }
    return
  }
  const phase = model.context.rand() * Math.PI * 2
  for (let i = 0; i < 5; i++) {
    const angle = phase + i * Math.PI * 2 / 5
    const x = 0.33 * Math.cos(angle)
    const z = 0.33 * Math.sin(angle)
    const y = 0.78 + (i % 2) * 0.08
    model.beam('tree-limb', [0, 0.47 + i * 0.025, 0], [x, y, z], 0.075 - i * 0.006, 'oxide')
    if (kind === 'dead') {
      model.beam('bare-twig', [x * 0.81, y - 0.035, z * 0.8], [x * 1.08, y + 0.16, z * 1.19], 0.03, 'oxide')
    } else {
      model.facet('tree-crown', [0.57, 0.41, 0.56], [x, y, z], i % 2 ? 'leafTip' : 'leaf', angle)
      if (kind === 'willow') model.facet('hanging-willow', [0.27, 0.52, 0.27], [x * 1.29, y - 0.21, z * 1.29], 'leaf', angle)
    }
  }
  if (kind !== 'dead') model.facet('crown-center', [0.68, 0.41, 0.66], [0, 0.94, 0], 'leafTip', phase)
}

function plantedClutter(model: PropModel, kind: 'shrub' | 'fern' | 'grass' | 'flowers'): void {
  planter(model, 0.23, 0.95)
  const count = model.context.quality === 'high' ? 9 : 6
  for (let i = 0; i < count; i++) {
    const angle = i * Math.PI * 2 / count + model.context.rand() * 0.4
    const x = Math.cos(angle) * (0.2 + model.context.rand() * 0.24)
    const z = Math.sin(angle) * (0.2 + model.context.rand() * 0.24)
    const y = 0.58 + model.context.rand() * 0.3
    if (kind === 'shrub') {
      model.facet('planter-foliage', [0.4, 0.63, 0.39], [x * 0.8, y - 0.2, z * 0.8], i % 2 ? 'leafTip' : 'leaf', angle)
    } else {
      model.beam('planter-stem', [x * 0.31, 0.24, z * 0.31], [x, y, z], kind === 'fern' ? 0.08 : 0.045, i % 2 ? 'leafTip' : 'leaf')
      if (kind === 'fern') model.facet('fern-frond', [0.27, 0.14, 0.22], [x, y - 0.1, z], 'leafTip', angle)
      if (kind === 'flowers') model.facet('cultivated-bloom', [0.19, 0.15, 0.19], [x, y, z], i % 3 ? 'cyan' : 'amber', angle)
    }
  }
}

function canopy(model: PropModel): void {
  for (const x of [-0.44, 0.44]) {
    for (const z of [-0.43, 0.43]) {
      model.box('canopy-anchor', [0.13, 0.08, 0.13], [x, 0.04, z], 'dark')
      model.box('canopy-pole', [0.049, 0.77, 0.049], [x, 0.42, z], 'edge')
      model.box('canopy-warning-collar', [0.063, 0.09, 0.063], [x, 0.57, z], 'yellow')
    }
  }
  model.profile('pitched-work-tarpaulin', [[-0.5, 0.78], [0, 1], [0.5, 0.78], [0.48, 0.731], [0, 0.95], [-0.48, 0.731]], 1.05,
    [0, 0, 0], 'fabric', true)
  for (const z of [-0.475, 0.475]) model.box('canopy-tension-bar', [1, 0.04, 0.045], [0, 0.765, z], 'steel')
  model.box('canopy-ridge', [1.05, 0.024, 0.045], [0, 1, 0], 'edge')
}

function wayfinding(model: PropModel): void {
  model.box('signpost-anchor', [0.74, 0.09, 1], [0, 0.045, 0], 'dark')
  model.box('holo-signpost-mast', [0.16, 0.74, 0.25], [0, 0.41, 0], 'steel')
  model.box('signpost-guard', [0.2, 0.13, 0.28], [0, 0.29, 0], 'yellow')
  screen(model, 0.89, 0.25, [0, 0.856, 0], 0)
  model.profile('holo-direction-arrow', [[-0.16, -0.026], [0.025, -0.026], [0.025, -0.063], [0.15, 0], [0.025, 0.063], [0.025, 0.026], [-0.16, 0.026]],
    0.016, [0.07, 0.846, 0.067], 'cyan')
  model.light([0, 0.87, 0.16], cyan, 1.8)
}

const builders: Record<Exclude<PropCategory, 'generic'>, (model: PropModel) => void> = {
  'trestle-table': model => terminal(model, 'desk'),
  'watch-table': model => terminal(model, 'watch'),
  'counter-kitchen': model => terminal(model, 'counter'),
  'stone-altar': model => terminal(model, 'altar'),
  'crate': model => cargoCrate(model, false),
  'grain-sack': model => cargoCrate(model, true),
  'barrel': model => drum(model, false),
  'open-cask': model => drum(model, true),
  'cauldron': model => drum(model, true, true),
  'lantern': model => beacon(model, 'lantern'),
  'brazier': model => beacon(model, 'brazier'),
  'campfire': model => beacon(model, 'campfire'),
  'candle-cluster': model => beacon(model, 'candle'),
  'wooden-bench': model => seat(model, 'workbench'),
  'stone-bench': model => seat(model, 'dock-bench'),
  'stool': model => seat(model, 'stool'),
  'bed': model => berth(model, 'bed'),
  'bedroll': model => berth(model, 'bedroll'),
  'sarcophagus': model => berth(model, 'stasis'),
  'stove-masonry': model => reactor(model, false),
  'forge': model => reactor(model, true),
  'anvil': workshopPress,
  'tool-rack': toolRack,
  'market-stall': kiosk,
  'bridge-rail': safetyRail,
  'iron-cage': cage,
  'column-base': bollard,
  'fallen-column': model => spentPipe(model, false),
  'fallen-log': model => spentPipe(model, true),
  'pine-tree': model => tree(model, 'pine'),
  'broadleaf-tree': model => tree(model, 'broadleaf'),
  'willow-tree': model => tree(model, 'willow'),
  'dead-tree': model => tree(model, 'dead'),
  'shrub': model => plantedClutter(model, 'shrub'),
  'fern': model => plantedClutter(model, 'fern'),
  'grass-tuft': model => plantedClutter(model, 'grass'),
  'flower-patch': model => plantedClutter(model, 'flowers'),
  'boulder': barrier,
  'rubble-pile': rubble,
  'tent': canopy,
  'trail-sign': wayfinding,
  'tableware': model => {
    model.box('mess-tray', [1, 0.12, 1], [0, 0.06, 0], 'steel')
    model.cylinder('metal-mess-tin', [0.48, 0.25, 0.67], [-0.18, 0.24, 0], 'edge')
    model.cylinder('thermos', [0.24, 0.81, 0.3], [0.29, 0.59, -0.17], 'dark')
    model.cylinder('thermos-cap', [0.26, 0.12, 0.32], [0.29, 0.95, -0.17], 'yellow')
  },
  'rucksack': model => cargoCrate(model, true),
  'map-roll': model => {
    model.box('rugged-tablet-case', [1, 0.69, 1], [0, 0.345, 0], 'dark')
    model.box('tablet-screen', [0.87, 0.25, 0.83], [0, 0.83, 0], 'holo')
    model.box('navigation-trace', [0.64, 0.04, 0.044], [0, 0.98, 0.15], 'cyan')
  },
  'grave-slab': model => berth(model, 'stasis'),
  'broken-statue': rubble,
  'burial-urn': model => drum(model, false),
  'ceremony-basin': model => drum(model, true, true),
  'chain-ring': model => {
    model.box('tie-down-plate', [1, 0.17, 1], [0, 0.085, 0], 'dark')
    model.cylinder('lashing-ring', [0.74, 0.19, 0.75], [0, 0.23, 0], 'edge')
    for (const x of [-0.26, 0.26]) model.box('lashing-ring-strap', [0.13, 0.39, 0.62], [x, 0.51, 0], 'steel')
    model.box('lashing-bail', [0.67, 0.22, 0.2], [0, 0.83, 0], 'edge')
  },
  'street-lamp': model => {
    const glow = model.prop.glow
    const lit = glow !== null
    const color = glow?.color.toLowerCase()
    const amberLit = color !== undefined && Number.parseInt(color.slice(1, 3), 16) > Number.parseInt(color.slice(5, 7), 16)
    const lens: Finish = lit ? (amberLit ? 'amber' : 'cyan') : 'dark'
    model.cylinder('street-lamp-foot', [0.48, 0.09, 0.48], [0, 0.045, 0], 'dark')
    model.cylinder('street-lamp-riveted-column', [0.17, 0.73, 0.17], [0, 0.455, 0], 'steel', 0.68, 1)
    for (const y of [0.14, 0.31, 0.57, 0.76]) model.cylinder('street-lamp-column-collar', [0.21, 0.035, 0.21], [0, y, 0], 'edge')
    model.beam('street-lamp-industrial-arm', [0, 0.72, 0], [0.36, 0.88, 0], 0.065, 'edge')
    model.box('street-lamp-head-housing', [0.38, 0.19, 0.32], [0.45, 0.88, 0], 'dark')
    model.box('street-lamp-neon-lens', [0.27, 0.1, 0.022], [0.45, 0.88, 0.173], lens)
    model.box('street-lamp-amber-warning', [0.045, 0.12, 0.024], [0.61, 0.88, 0.173], lit ? (amberLit ? 'cyan' : 'amber') : 'dark')
    for (const x of [-0.057, 0.057]) model.box('street-lamp-lens-rivet', [0.022, 0.022, 0.03], [0.45 + x, 0.88, 0.19], 'yellow')
    if (lit) model.light([0.45, 0.87, 0.16], glow?.color ?? cyan, 2.6)
  },
  'stone-well': model => {
    model.cylinder('cooling-well-concrete-casing', [0.9, 0.32, 0.9], [0, 0.16, 0], 'concrete')
    model.collar('cooling-well-steel-rim', [0.96, 0.13, 0.96], [0, 0.34, 0], 'edge', 0.57)
    model.cylinder('cooling-well-dark-water', [0.52, 0.025, 0.52], [0, 0.35, 0], 'dark')
    for (const x of [-0.27, -0.09, 0.09, 0.27]) model.box('cooling-well-steel-grate', [0.035, 0.035, 0.67], [x, 0.42, 0], 'steel')
    for (const z of [-0.27, -0.09, 0.09, 0.27]) model.box('cooling-well-grate-crossbar', [0.67, 0.035, 0.035], [0, 0.44, z], 'edge')
    model.beam('cooling-well-return-pipe', [0.39, 0.24, 0.08], [0.39, 0.77, 0.08], 0.065, 'oxide')
    model.beam('cooling-well-pipe-elbow', [0.39, 0.77, 0.08], [0.17, 0.77, 0.08], 0.065, 'edge')
    model.box('cooling-well-pressure-gauge', [0.19, 0.19, 0.055], [0.27, 0.64, 0.13], 'steel')
    model.cylinder('cooling-well-gauge-dial', [0.13, 0.025, 0.13], [0.27, 0.65, 0.17], 'yellow')
  },
  handcart: model => {
    model.box('cargo-cart-bed', [0.92, 0.1, 0.82], [0, 0.35, 0], 'steel')
    for (const x of [-0.39, 0.39]) {
      model.box('cargo-cart-side-rail', [0.055, 0.12, 0.77], [x, 0.45, 0], 'edge')
      model.pipeCap('cargo-cart-wheel', [0.13, 0.36, 0.36], [x * 1.04, 0.2, 0], 'dark')
      model.pipeCap('cargo-cart-wheel-hub', [0.145, 0.15, 0.15], [x * 1.06, 0.2, 0], 'yellow')
    }
    model.beam('cargo-cart-push-handle-left', [-0.34, 0.4, -0.36], [-0.34, 0.78, -0.49], 0.045, 'edge')
    model.beam('cargo-cart-push-handle-right', [0.34, 0.4, -0.36], [0.34, 0.78, -0.49], 0.045, 'edge')
    model.box('cargo-cart-tied-container', [0.58, 0.42, 0.48], [0, 0.61, 0.05], 'oxide')
    for (const x of [-0.18, 0.18]) model.box('cargo-cart-container-strap', [0.055, 0.45, 0.51], [x, 0.62, 0.05], 'yellow')
  },
  'notice-board': model => {
    model.box('notice-terminal-pedestal', [0.62, 0.13, 0.42], [0, 0.065, 0], 'dark')
    model.box('notice-terminal-post', [0.16, 0.66, 0.16], [0, 0.4, -0.04], 'steel')
    model.box('notice-terminal-frame', [0.81, 0.45, 0.1], [0, 0.75, 0], 'edge')
    model.box('notice-terminal-screen', [0.68, 0.33, 0.025], [0, 0.75, 0.063], 'holo')
    model.box('notice-terminal-header', [0.54, 0.035, 0.015], [0, 0.86, 0.083], 'cyan')
    for (let row = 0; row < 3; row++) model.box('notice-terminal-data-line', [0.45 - row * 0.055, 0.018, 0.014], [-0.045, 0.79 - row * 0.065, 0.083], row === 2 ? 'amber' : 'cyan')
    model.box('notice-terminal-status', [0.07, 0.035, 0.016], [0.28, 0.63, 0.083], 'amber')
    model.light([0, 0.76, 0.14], cyan, 1.5)
  },
  'wooden-fence': model => {
    for (const x of [-0.46, 0.46]) {
      model.box('industrial-fence-upright', [0.09, 0.91, 0.09], [x, 0.455, 0], 'dark')
      model.box('industrial-fence-cap', [0.16, 0.08, 0.16], [x, 0.93, 0], 'edge')
    }
    for (const y of [0.25, 0.56, 0.87]) model.box('industrial-fence-rail', [0.96, 0.055, 0.07], [0, y, 0], 'steel')
    for (const x of [-0.32, -0.16, 0, 0.16, 0.32]) model.box('industrial-fence-mesh-bar', [0.025, 0.55, 0.025], [x, 0.56, 0], 'edge')
    for (const x of [-0.3, 0, 0.3]) model.box('industrial-fence-warning-stripe', [0.13, 0.07, 0.018], [x, 0.87, 0.045], 'yellow')
  },
  'hay-bale': model => {
    model.box('compressed-salvage-block', [0.88, 0.61, 0.72], [0, 0.36, 0], 'oxide')
    model.box('salvage-block-waterproof-wrap', [0.91, 0.18, 0.75], [0, 0.67, 0], 'fabric')
    for (const x of [-0.29, 0, 0.29]) {
      model.box('salvage-block-compression-band', [0.055, 0.84, 0.78], [x, 0.43, 0], 'yellow')
      model.box('salvage-block-band-buckle', [0.09, 0.1, 0.035], [x, 0.43, 0.406], 'edge')
    }
    model.facet('salvage-block-pressed-metal', [0.3, 0.2, 0.09], [0.13, 0.4, 0.37], 'steel', 0.4)
  },
}

export function buildCyberpunkProp(
  three: typeof THREE,
  prop: PropV2,
  context: PropBuildContext<THREE.Texture>,
): BuiltProp3D<THREE.Object3D> | null {
  if (prop.category === 'generic') return null
  const model = new PropModel(three, prop, context)
  builders[prop.category](model)
  return model.build()
}
