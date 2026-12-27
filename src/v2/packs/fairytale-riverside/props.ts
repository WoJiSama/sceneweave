import type * as THREE from 'three'
import { prepareVertexDeformation, themePlanAppearance, type PropCategory, type PropV2, type ThemePack3D } from '@sceneweave/core'

type Pack = ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture>
type Point = [number, number, number]
type LeafPalette = readonly [string, string, string, string]
const plan = themePlanAppearance('fairytale-riverside')
const treeKinds: ReadonlySet<string> = new Set(['pine-tree', 'broadleaf-tree', 'willow-tree'])
const bark = '#784f52'
const tau = Math.PI * 2
const goldenAngle = Math.PI * (3 - Math.sqrt(5))
const oak = ['#2f6948', '#5b9846', '#96be46', '#dfd868'] as const
const lime = ['#5d8038', '#94b03c', '#c4cf48', '#f2de74'] as const
const maple = ['#a6552c', '#d97530', '#efa640', '#fad568'] as const
const cherry = ['#965450', '#c87c78', '#e89290', '#fde0cb'] as const
const cypress = ['#24564a', '#347a5b', '#5c9c4d', '#a3c556'] as const
const storybookPalettes: readonly LeafPalette[] = [oak, lime, maple, cherry, cypress]
const riversidePalettes = [oak, oak, lime, cypress]
const boughProfile = [[0, -.39], [.27, -.48], [.47, -.40], [.45, -.28], [.32, -.08], [.19, .16], [.08, .34], [0, .5]]
const overviewBoughProfile = [[0, -.42], [.49, -.36], [.29, .03], [0, .5]]

// Four immutable CPU templates per library. Every tree still owns all its
// buffers, so disposal, editing or flattening one cannot affect the others.
const crowns = new WeakMap<typeof THREE, Map<number, {
  base: THREE.BufferGeometry; deform: ReturnType<typeof prepareVertexDeformation>
}>>()
function crownTemplate(three: typeof THREE, overview: boolean, bough: boolean) {
  let cache = crowns.get(three)
  if (!cache) crowns.set(three, cache = new Map())
  const key = (overview ? 2 : 0) + Number(bough)
  const hit = cache.get(key)
  if (hit) return hit
  const profile = overview ? overviewBoughProfile : boughProfile
  const base = bough
    ? new three.LatheGeometry(profile.map(([x, y]) => new three.Vector2(x, y)), overview ? 6 : 20)
    : new three.IcosahedronGeometry(.5, overview ? 0 : 2)
  const positions = base.getAttribute('position')
  if (!bough) {
    // Even the flat-shaded overview primitive uses the original smooth
    // radial normals before the crown is deformed.
    const normals = base.getAttribute('normal'), normal = new three.Vector3()
    for (let i = 0; i < positions.count; i++) {
      normal.fromBufferAttribute(positions, i).normalize()
      normals.setXYZ(i, normal.x, normal.y, normal.z)
    }
  }
  const shape = { base, deform: prepareVertexDeformation(positions.array as Float32Array) }
  cache.set(key, shape)
  return shape
}

function seedFor({ modelSeed, id }: Pick<PropV2, 'modelSeed' | 'id'>): number {
  if (modelSeed !== undefined) return modelSeed
  let hash = 2166136261
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619)
  return hash >>> 0
}

function treePalette(prop: Pick<PropV2, 'category' | 'modelSeed'>, seed: number): LeafPalette {
  if (prop.category === 'pine-tree') return cypress
  const palettes = prop.modelSeed === undefined ? riversidePalettes : storybookPalettes
  return palettes[seed % palettes.length]
}

/** Build in normalized prop coordinates. The footprint measures the actual crown or furnishing. */
class Figure {
  readonly object: THREE.Group
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>()
  private foliageMaterial?: THREE.MeshStandardMaterial

  constructor(private readonly three: typeof THREE) {
    this.object = new three.Group()
  }

  private part(geometry: THREE.BufferGeometry, color: string | THREE.MeshStandardMaterial, x: number, y: number, z: number) {
    let finish: THREE.MeshStandardMaterial
    if (typeof color === 'string') {
      const cached = this.materials.get(color)
      finish = cached ?? new this.three.MeshStandardMaterial({ color, roughness: .8 })
      if (!cached) this.materials.set(color, finish)
    } else finish = color
    const mesh = new this.three.Mesh(geometry, finish)
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    this.object.add(mesh)
    return mesh
  }

  box(x: number, y: number, z: number, width: number, height: number, depth: number, color: string) {
    return this.part(new this.three.BoxGeometry(width, height, depth), color, x, y, z)
  }

  cone(x: number, bottom: number, z: number, topRadius: number, baseRadius: number, height: number, color: string, sides = 10) {
    return this.part(new this.three.CylinderGeometry(topRadius, baseRadius, height, sides), color, x, bottom + height / 2, z)
  }

  crown(x: number, y: number, z: number, width: number, height: number, depth: number, color: string, overview = false) {
    const mesh = this.part(new this.three.IcosahedronGeometry(.5, overview ? 0 : 1), color, x, y, z)
    mesh.scale.set(width, height, depth)
    return mesh
  }

  limb(from: Point, to: Point, base: number, tip: number, sides = 7) {
    const start = new this.three.Vector3(...from)
    const direction = new this.three.Vector3(...to).sub(start)
    const geometry = new this.three.CylinderGeometry(tip, base, direction.length(), sides)
    geometry.applyQuaternion(new this.three.Quaternion().setFromUnitVectors(
      new this.three.Vector3(0, 1, 0), direction.clone().normalize()))
    return this.part(geometry, bark, ...start.addScaledVector(direction, .5).toArray())
  }

  foliage(name: string, at: Point, size: Point, palette: LeafPalette, phase: number, lift: number, overview: boolean, bough = false) {
    const { three } = this
    const { base, deform } = crownTemplate(three, overview, bough)
    const geometry = new three.BufferGeometry().copy(base)
    geometry.userData = {}
    const positions = geometry.getAttribute('position').array as Float32Array
    const colors = new Float32Array(positions.length)
    const tones = palette.map(color => new three.Color(color))
    const tint = new three.Color()
    deform(positions, colors, (i, x, y, z) => {
      const wave = Math.sin(x * 13 + y * 7 + phase) * Math.cos(z * 12 - y * 4 - phase)
      const ripple = 1 + wave * (bough ? .14 * (.5 - y) : .08)
      positions[i] = x * ripple
      positions[i + 1] = bough ? y + wave * .08 * Math.hypot(x, z) : y * ripple
      positions[i + 2] = z * ripple
      const light = three.MathUtils.clamp(.45 + y * .82 - x * .18 + z * .13 + lift + wave * .044, 0, 1) * 3
      const band = Math.min(2, Math.floor(light))
      tint.copy(tones[band]).lerp(tones[band + 1], light - band).toArray(colors, i)
    })
    geometry.setAttribute('color', new three.BufferAttribute(colors, 3))
    const material = this.foliageMaterial ??= new three.MeshStandardMaterial({ vertexColors: true, flatShading: false, roughness: .88 })
    const mesh = this.part(geometry, material, ...at)
    mesh.name = name
    mesh.scale.set(...size)
    mesh.userData.windCrown = true
    return mesh
  }

  fit(width: number, height: number, depth: number) {
    const bounds = new this.three.Box3().setFromObject(this.object)
    const center = bounds.getCenter(new this.three.Vector3())
    const size = bounds.getSize(new this.three.Vector3())
    const group = new this.three.Group()
    group.add(this.object)
    this.object.position.set(-center.x, -bounds.min.y, -center.z)
    group.scale.set(width / size.x, Math.max(.001, height) / size.y, depth / size.z)
    return group
  }

  overviewMesh(name: string) {
    const { three } = this
    const fitted = this.fit(1, 1, 1)
    fitted.updateMatrixWorld(true)
    const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = []
    const point = new three.Vector3(), normal = new three.Vector3(), normalMatrix = new three.Matrix3()
    for (const { geometry, material, matrixWorld } of this.object.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]) {
      const position = geometry.getAttribute('position'), vertexNormal = geometry.getAttribute('normal')
      const vertexColor = geometry.getAttribute('color'), index = geometry.index
      const offset = positions.length / 3
      normalMatrix.getNormalMatrix(matrixWorld)
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(matrixWorld)
        normal.fromBufferAttribute(vertexNormal, i).applyNormalMatrix(normalMatrix)
        positions.push(point.x, point.y, point.z)
        normals.push(normal.x, normal.y, normal.z)
        if (vertexColor) colors.push(vertexColor.getX(i), vertexColor.getY(i), vertexColor.getZ(i))
        else colors.push(material.color.r, material.color.g, material.color.b)
      }
      for (let i = 0; i < (index?.count ?? position.count); i++) indices.push(offset + (index ? index.getX(i) : i))
      geometry.dispose()
    }
    for (const material of this.materials.values()) material.dispose()
    const geometry = new three.BufferGeometry()
    geometry.setAttribute('position', new three.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('normal', new three.Float32BufferAttribute(normals, 3))
    geometry.setAttribute('color', new three.Float32BufferAttribute(colors, 3))
    geometry.setIndex(indices)
    const mesh = new three.Mesh(geometry, this.foliageMaterial)
    mesh.name = name
    return mesh
  }
}

function tree(figure: Figure, kind: PropCategory, overview: boolean, palette: LeafPalette, seed: number) {
  const phase = (Math.imul(seed, 0x9e3779b1) >>> 0) / 0x1_0000_0000 * tau
  const willow = kind === 'willow-tree'
  const lean = willow ? .13 : .07
  const dx = Math.cos(phase) * lean, dz = Math.sin(phase) * lean
  const fork: Point = [dx * .38, .36, dz * .38]
  figure.limb([0, .015, 0], fork, .084, .057, overview ? 5 : 8)
  figure.limb(fork, [dx, kind === 'pine-tree' ? .91 : .81, dz], .061, .023, overview ? 5 : 8)
  if (!overview) for (let i = 0; i < 5; i++) {
    const angle = phase + i * tau / 5
    const reach = .17 + .034 * Math.sin(angle * 3)
    figure.limb([0, .145, 0], [Math.cos(angle) * reach, .018, Math.sin(angle) * reach], .053, .012)
  }
  if (kind === 'pine-tree') {
    for (let i = 0; i < 4; i++) {
      const width = .98 - i * .205
      figure.foliage('pine-crown-bough', [dx * i / 3, .37 + i * .165, dz * i / 3], [width, .4 - i * .028, width],
        palette, phase + i * 1.72, (i - 1.5) * .07, overview, true)
    }
    return
  }
  const lowerCount = overview ? 3 : 5
  const count = overview ? 3 : 9
  for (let i = 0; i < count; i++) {
    const lower = i < lowerCount
    const angle = phase + (lower ? i * tau / lowerCount : .65 + (i - lowerCount) * tau / 4)
    const spread = (lower ? .285 : .17) + .029 * Math.sin(i * goldenAngle + phase)
    const at: Point = [dx * .65 + Math.cos(angle) * spread,
      (lower ? (willow ? .56 : .65) : .79) + .034 * Math.sin(angle * 2), dz * .65 + Math.sin(angle) * spread]
    const width = (overview ? .65 : lower ? .47 : .43) + .038 * Math.cos(i * goldenAngle + phase)
    if (!overview && lower) figure.limb(fork, at, .034, .011)
    figure.foliage('tree-crown', at, [width, willow && lower ? .6 : .41, width * .95],
      palette, angle, lower ? -.085 : .07, overview)
  }
  figure.foliage('tree-crown', [dx, .885, dz], [overview ? .67 : .51, .35, .53], palette, phase, .15, overview)
}

function trestle(figure: Figure) {
  for (const z of [-.33, 0, .33]) figure.box(0, .89, z, 1, .14, .325, plan.lightWood)
  for (const x of [-.36, .36]) figure.box(x, .41, 0, .105, .82, .68, plan.wood)
  figure.box(0, .27, 0, .8, .1, .105, plan.wood)
}

const props: Partial<Record<PropCategory, (figure: Figure) => void>> = {
  'trestle-table': trestle,
  'watch-table': figure => {
    trestle(figure)
    figure.box(0, .97, -.05, .33, .02, .42, '#fff1cb').rotation.y = -.13
    figure.cone(.29, .96, .2, .044, .06, .12, plan.roof.teal)
  },
  bed: figure => {
    figure.box(0, .25, 0, 1, .18, 1, plan.wood)
    for (const x of [-.43, .43]) for (const z of [-.46, .46]) {
      figure.box(x, .23, z, .12, .46, .08, plan.wood)
    }
    figure.box(0, .61, -.464, .96, .65, .07, plan.lightWood)
    figure.box(0, .48, 0, .92, .29, .86, '#ffedd7')
    figure.crown(0, .68, -.29, .72, .26, .24, '#fff9e6')
    figure.box(0, .604, .15, .985, .22, .58, plan.roof.clay)
    figure.box(0, .71, -.094, .99, .07, .09, '#ffedc4')
    for (const x of [-.32, .32]) figure.box(x, .717, .19, .03, .012, .49, plan.lamp)
  },
  tableware: figure => {
    figure.cone(-.15, 0, 0, .34, .24, .19, '#fffae9', 16)
    figure.cone(-.15, .19, 0, .26, .26, .02, plan.roof.teal, 16)
    figure.cone(-.15, .21, 0, .225, .225, .02, '#fff9e6', 16)
    figure.cone(.33, 0, -.23, .13, .1, .73, plan.lightWood)
    figure.cone(.33, .73, -.23, .1, .1, .01, bark)
    figure.box(.33, .035, .2, .05, .07, .37, plan.metal)
  },
  'tool-rack': figure => {
    for (const x of [-.45, .45]) figure.box(x, .5, .2, .08, 1, .14, bark)
    for (const y of [.12, .45, .78]) {
      figure.box(0, y, 0, 1, .055, .62, plan.lightWood)
      for (const x of [-.27, .27]) figure.box(x, y + .109, 0, .31, .165, .48, plan.wood)
    }
  },
  'grain-sack': figure => {
    figure.crown(0, .41, 0, 1, .85, .92, '#e3b975')
    figure.cone(0, .66, 0, .14, .36, .18, '#edcb8a', 7)
    figure.cone(0, .81, 0, .17, .18, .055, bark)
    figure.cone(0, .86, 0, .24, .12, .14, '#e3b975', 7)
  },
  'stone-bench': figure => {
    for (const x of [-.35, .35]) figure.box(x, .35, 0, .16, .7, .77, '#827b92')
    figure.box(0, .85, 0, 1, .3, 1, plan.stone)
  },
  'wooden-bench': figure => {
    figure.box(0, .66, 0, 1, .16, 1, plan.lightWood)
    for (const x of [-.38, .38]) figure.box(x, .29, 0, .12, .58, .72, plan.wood)
    figure.box(0, .87, .4, 1, .22, .12, bark)
  },
  stool: figure => {
    figure.cone(0, .8, 0, .5, .49, .2, plan.lightWood)
    figure.cone(0, .05, 0, .18, .35, .76, plan.wood, 6)
    figure.cone(0, 0, 0, .25, .44, .08, bark, 6)
  },
  'counter-kitchen': figure => {
    figure.box(0, .43, 0, .96, .86, .89, plan.wood)
    figure.box(0, .92, 0, 1, .16, 1, plan.lightWood)
    for (const x of [-.27, 0, .27]) figure.box(x, .45, -.464, .2, .58, .04, '#93684c')
  },
  'street-lamp': figure => {
    figure.cone(0, 0, 0, .21, .48, .1, plan.metal)
    figure.cone(0, .08, 0, .065, .096, .64, plan.metal)
    figure.cone(0, .68, 0, .28, .19, .24, plan.lamp, 6)
    figure.cone(0, .89, 0, .025, .39, .11, plan.roof.plum, 6)
  },
  'market-stall': figure => {
    for (const x of [-.46, .46]) for (const z of [-.41, .41]) figure.box(x, .42, z, .08, .84, .08, plan.wood)
    figure.box(0, .38, 0, .93, .12, .83, plan.lightWood)
    for (let i = 0; i < 5; i++) {
      const color = i % 2 ? '#f5daad' : '#c36966'
      for (const direction of [-1, 1]) {
        const roof = figure.box((i - 2) * .2, .87, direction * .25, .2, .04, .53, color)
        roof.rotation.x = direction * .33
      }
    }
  },
  'stone-well': figure => {
    figure.cone(0, 0, 0, .46, .5, .39, plan.stone, 10)
    figure.cone(0, .385, 0, .35, .35, .006, plan.water)
    for (const x of [-.33, .33]) figure.box(x, .58, 0, .08, .47, .08, plan.wood)
    figure.cone(0, .75, 0, .04, .5, .25, plan.roof.slate, 6)
  },
  lantern: figure => {
    figure.cone(0, .02, 0, .4, .46, .17, plan.metal, 6)
    figure.cone(0, .2, 0, .39, .36, .55, plan.lamp, 6)
    figure.cone(0, .75, 0, .16, .5, .25, plan.roof.plum, 6)
  },
  barrel: figure => {
    figure.cone(0, .01, 0, .5, .37, .5, plan.wood, 12)
    figure.cone(0, .5, 0, .385, .5, .5, plan.wood, 12)
    for (const bottom of [.18, .74]) figure.cone(0, bottom, 0, .455, .455, .065, plan.metal, 12)
  },
  crate: figure => {
    figure.box(0, .5, 0, .9, 1, .95, plan.wood)
    for (const x of [-.45, .45]) figure.box(x, .5, 0, .1, 1.02, 1, plan.lightWood)
    for (const z of [-.46, .46]) figure.box(0, .5, z, 1, .1, .08, plan.lightWood).rotation.z = .69
  },
  handcart: figure => {
    figure.box(0, .45, .13, .76, .1, .69, plan.wood)
    for (const side of [-1, 1]) {
      figure.box(side * .22, .42, -.26, .045, .07, .66, plan.wood)
      figure.box(side * .36, .61, .13, .055, .26, .7, plan.lightWood)
      figure.box(0, .61, .13 + side * .33, .71, .25, .045, plan.wood)
      for (const [radius, color, thickness] of [[.33, plan.metal, .065], [.27, plan.wood, .08], [.07, plan.metal, .11]] as const) {
        const disk = figure.cone(side * .434, .33 - thickness / 2, .14, radius, radius, thickness, color, 12)
        disk.rotation.z = Math.PI / 2
      }
    }
    figure.box(-.16, .7, 0, .29, .4, .28, plan.cargo)
    figure.crown(.14, .69, .24, .33, .4, .36, '#ffedbe')
  },
  'wooden-fence': figure => {
    for (const x of [-.46, -.23, 0, .23, .46]) {
      figure.box(x, .45, .09, .07, .9, .6, plan.wood)
      figure.box(x, .93, .09, .083, .07, .77, plan.lightWood)
    }
    for (const y of [.32, .74]) figure.box(0, y, -.29, 1, .115, .3, plan.lightWood)
  },
  boulder: figure => {
    figure.crown(-.09, .39, 0, .88, .84, .9, '#90899e', true).rotation.y = .37
    figure.crown(.29, .2, .16, .46, .45, .63, plan.stone, true)
  },
  'grass-tuft': figure => {
    for (let i = 0; i < 9; i++) {
      const angle = i * 2.4
      const blade = figure.cone(.26 * Math.cos(angle), 0, .26 * Math.sin(angle), 0, .1,
        .55 + .19 * (i % 3), i % 2 ? '#89ac57' : '#678e52', 4)
      blade.rotation.z = -.37 * Math.cos(angle)
      blade.rotation.x = .37 * Math.sin(angle)
    }
  },
  'notice-board': figure => {
    figure.box(0, .67, 0, .9, .36, .3, plan.lightWood)
    figure.box(0, .98, 0, 1, .07, 1, plan.roof.teal)
    for (const x of [-.34, .34]) figure.box(x, .47, 0, .08, .94, .22, plan.wood)
  },
}

function flowering(figure: Figure, prop: PropV2) {
  const bush = prop.category === 'shrub'
  const phase = seedFor(prop) % 360 * Math.PI / 180
  const blooms = bush ? ['#b879a6', '#e6abc8', '#f6c1a9'] : ['#efca68', '#e599b0', '#b692d3', '#ffe1bc']
  figure.foliage('foliage', [0, bush ? .34 : .17, 0], [.78, bush ? .64 : .29, .74], oak, phase, -.03, false)
  for (let i = 0; i < 7; i++) {
    const angle = phase + i * goldenAngle, radius = .17 + i * .025
    const x = radius * Math.cos(angle), z = radius * Math.sin(angle)
    const y = (bush ? .31 : .15) + (i % 3) * .058
    figure.foliage('foliage', [x, y, z], [.43, bush ? .51 : .25, .41], i % 3 === 0 ? lime : oak,
      angle, i % 2 ? -.06 : .05, false)
    if (bush && i % 2) continue
    const height = y + (bush ? .27 : .18)
    if (!bush) figure.cone(x, y, z, .01, .016, height - y, '#679454', 5)
    const tone = blooms[i % blooms.length]
    for (let petal = 0; petal < 5; petal++) {
      const turn = angle + petal * tau / 5
      const bloom = figure.crown(x + .054 * Math.cos(turn), height, z + .054 * Math.sin(turn), .104, .046, .071, tone)
      bloom.rotation.y = -turn
    }
    figure.crown(x, height + .017, z, .065, .05, .065, '#e8af49')
  }
}

export const buildFairytaleProp: Pack['buildProp'] = (three, prop: PropV2) => {
  if (prop.volumeKind === 'flat' || prop.sizeMm.height === 0) return null
  const figure = new Figure(three)
  if (treeKinds.has(prop.category)) {
    const seed = seedFor(prop)
    tree(figure, prop.category, false, treePalette(prop, seed), seed)
  } else if (prop.category === 'shrub' || prop.category === 'flower-patch') flowering(figure, prop)
  else {
    const make = props[prop.category]
    if (!make) return null
    make(figure)
  }
  const { width, depth, height } = prop.sizeMm
  return { object: figure.fit(width / 1000, height / 1000, depth / 1000), ownsDrawResources: true,
    castShadow: true, receiveShadow: true }
}

export const fairytaleOverviewModels: Pack['overviewModels'] = {
  key(prop) {
    if (!treeKinds.has(prop.category) || prop.tint || prop.token || prop.glow
      || prop.modelAssetId || prop.packAssetId || prop.textureAssetId || prop.sideTextureAssetId
      || (prop.volumeKind !== undefined && prop.volumeKind !== 'tree')) return
    if (prop.category === 'pine-tree') return prop.category
    const index = storybookPalettes.indexOf(treePalette(prop, seedFor(prop)))
    return index === 0 ? prop.category : `${prop.category}:${index}`
  },
  build(three, key) {
    const match = /^(pine-tree|broadleaf-tree|willow-tree)(?::([1-4]))?$/.exec(key)
    if (!match || (match[1] === 'pine-tree' && match[2])) return null
    const kind = match[1] as PropCategory, index = Number(match[2] ?? 0)
    const figure = new Figure(three)
    tree(figure, kind, true, kind === 'pine-tree' ? cypress : storybookPalettes[index], index)
    return figure.overviewMesh(`fairytale-riverside/overview/${key}`)
  },
}
