import type * as THREE from 'three'
import { themePlanAppearance, type PropCategory, type PropV2, type ThemePack3D } from '@sceneweave/core'

type Pack = ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture>
const plan = themePlanAppearance('fairytale-riverside')
const treeKinds: ReadonlySet<string> = new Set(['pine-tree', 'broadleaf-tree', 'willow-tree'])
const bark = '#784f52'

/** Build in normalized prop coordinates. The footprint measures the actual crown or furnishing. */
class Figure {
  readonly object: THREE.Group
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>()

  constructor(private readonly three: typeof THREE) {
    this.object = new three.Group()
  }

  private part(geometry: THREE.BufferGeometry, color: string, x: number, y: number, z: number) {
    let finish = this.materials.get(color)
    if (!finish) {
      finish = new this.three.MeshStandardMaterial({ color, roughness: .8 })
      this.materials.set(color, finish)
    }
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
}

function tree(figure: Figure, kind: PropCategory, overview: boolean) {
  const [shade, leaf, light] = plan.foliage![kind]!
  figure.cone(0, 0, 0, .043, .081, .68, bark, 7)
  if (kind === 'pine-tree') {
    figure.cone(0, .22, 0, .15, .5, .32, shade, 9)
    figure.cone(.015, .38, -.012, .10, .385, .32, leaf, 9)
    figure.cone(.021, .55, -.015, .06, .275, .3, leaf, 9)
    figure.cone(.033, .73, -.018, 0, .18, .29, light, 9)
    return
  }
  const willow = kind === 'willow-tree'
  figure.crown(0, .79, .018, .69, .45, .72, light, overview)
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 2 / 5
    const x = Math.cos(angle) * .24, z = Math.sin(angle) * .26
    figure.crown(x, willow ? .53 : .67, z, .52, willow ? .58 : .45, .49, i < 3 ? leaf : shade, overview)
  }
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

function flowering(figure: Figure, kind: PropCategory) {
  const tones = plan.foliage![kind]!
  const bush = kind === 'shrub'
  if (bush) figure.crown(0, .29, 0, 1, .58, 1, tones[0])
  for (let i = 0; i < 7; i++) {
    const angle = i * 2.39996, radius = .14 + i * .032
    const x = radius * Math.cos(angle), z = radius * Math.sin(angle)
    const height = (bush ? .62 : .29) + (i % 3) * .12
    if (!bush) figure.cone(x, 0, z, .012, .02, height, '#679454', 5)
    figure.crown(x, height, z, .21, .27, .21, tones[i % tones.length])
  }
}

export const buildFairytaleProp: Pack['buildProp'] = (three, prop: PropV2) => {
  if (prop.volumeKind === 'flat' || prop.sizeMm.height === 0) return null
  const figure = new Figure(three)
  if (treeKinds.has(prop.category)) tree(figure, prop.category, false)
  else if (prop.category === 'shrub' || prop.category === 'flower-patch') flowering(figure, prop.category)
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
  key: prop => treeKinds.has(prop.category) && !prop.tint ? prop.category : undefined,
  build(three, key) {
    if (!treeKinds.has(key)) return null
    const figure = new Figure(three)
    tree(figure, key as PropCategory, true)
    return figure.fit(1, 1, 1)
  },
}
