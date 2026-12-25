import * as THREE from 'three'
import { filterSceneForAudience } from '@sceneweave/core'
import { resolveSupportPlane } from '@sceneweave/terrain'
import { Detail } from './details.js'
import { Layout, mm, oval, pt, smooth, type XY } from './layout.js'

async function airFerry(w: Layout) {
  const a = new Detail()
  const tau = 2 * Math.PI
  for (let i = 0; i < 12; i++) {
    const gores = new THREE.SphereGeometry(1.44, 3, 12, i * tau / 12, tau / 12)
    a.part(i % 2 ? '#df5334' : '#fff0b5', gores.scale(1, 1.17, 1), [0, 3.43, 0])
    const p = i * tau / 12
    if (!(i % 3)) a.beam('#754931', [.49 * Math.sin(p), .59, .49 * Math.cos(p)], [.76 * Math.sin(p), 2.12, .76 * Math.cos(p)], .019)
  }
  a.beam('#b77935', [0, 0, 0], [0, .6, 0], .46, .565, 8)
  a.beam('#f2bb53', [0, .56, 0], [0, .64, 0], .58, .58, 8)
  a.beam('#99532c', [0, 1.57, 0], [0, 2.3, 0], .38, .87, 12)
  return a.embed(w, 'air-ferry', '浮空渡船')
}

async function millSails(w: Layout) {
  const rotor = new Detail()
  for (const arm of [0, 1, 2, 3]) {
    const angle = Math.PI * (.17 + .5 * arm)
    const dx = Math.cos(angle), dy = Math.sin(angle)
    rotor.beam('#885835', [0, 0, 0], [3.56 * dx, 3.56 * dy, 0], .1, .06)
    rotor.box('#ffe8ad', [2.47, .52, .088], [2.22 * dx - dy * .26, 2.22 * dy + dx * .26, 0], angle)
    for (const r of [.99, 1.83, 2.65, 3.55]) {
      rotor.box('#b65331', [.075, .63, .134], [r * dx - dy * .26, r * dy + dx * .26, 0], angle)
    }
  }
  rotor.beam('#80502b', [0, 0, -.67], [0, 0, .1], .17)
  rotor.part('#f2bc3b', new THREE.IcosahedronGeometry(.29, 1), [0, 0, .19])
  const wheel = await rotor.embed(w, 'mill-sails', '面粉坊风轮')
  wheel(14, 33.6, 1, { elevationMm: 23450 })
}

async function marketBunting(w: Layout) {
  const fair = new Detail()
  const half = 4.02
  const height = (x: number) => 4.19 + .84 * (x / half) ** 2
  const colors = ['#56adbb', '#ffdc80', '#eb7863', '#fff2ba', '#70b5ab']
  for (const x of [-half, half]) {
    fair.beam('#927457', [x, 0, 0], [x, .32, 0], .26, .2, 8)
    fair.beam('#865335', [x, .22, 0], [x, 5.22, 0], .083, .044, 8)
    for (const h of [.35, 4.94, 5.08]) fair.beam('#efb552', [x, h, 0], [x, h + .06, 0], .096)
    fair.part('#ffcb54', new THREE.OctahedronGeometry(.14).scale(1, 1.55, 1), [x, 5.3, 0])
  }
  for (let i = 0; i < 17; i++) {
    const a = half * (2 * i / 17 - 1), b = half * (2 * (i + 1) / 17 - 1), x = (a + b) / 2
    fair.beam('#936945', [a, height(a), 0], [b, height(b), 0], .014)
    const roll = Math.atan2(height(b) - height(a), b - a)
    const h = .32 + .15 * (i % 2)
    const flag = new THREE.ConeGeometry(.18, h, 4).rotateZ(Math.PI).scale(1, 1, .16)
    flag.rotateX(.21 + .26 * Math.cos(i * .9)).rotateY(.16 * Math.cos(i))
    fair.part(colors[i % colors.length], flag, [x + Math.sin(roll) * h / 2, height(x) - Math.cos(roll) * h / 2, 0], roll)
  }
  const gate = await fair.embed(w, 'star-bunting', '风铃市集的彩旗')
  gate(49, 32.64)
}

export default async function compose(id: string, title: string) {
  const w = new Layout(id, title, 'fairytale-riverside', 'bright', 104, 88, '镜湖 · 柳堤', 2419)
  w.doc.relations = { enabled: false, spatialVersion: 2 }
  const env = w.doc.environment
  env.sky = {
    cloudShape: 'soft', horizonMist: { nearMm: 52000, farMm: 234000, color: '#dae6ed' },
    lowClouds: [{ baseElevationMm: 4100, thicknessMm: 2000, coverage: .36, opacity: .14, scaleMm: 18800, seed: 253 },
    { baseElevationMm: 28800, thicknessMm: 5100, coverage: .3, opacity: .29, scaleMm: 24000, seed: 758 }]
  }
  env.landscape = { ...env.landscape!, horizon: 'mountains', reliefStrength: 1.2 }
  env.visuals3D = { color: { saturation: 96, contrast: 97, glow: 9 }, air: { clouds: 26 }, wind: { sway: 35, motes: 17 } }
  const n = w.nature('meadow', .68, '#e1c965')
  n.grass.rootColor = '#658239'
  w.relief((x, y) => .14 + (Math.sin(x * .21) * .48 + .5 * Math.cos(.19 * y) + 1.1) *
    smooth(1, 1.6, Math.hypot((x - 52) / 34, (y - 50) / 22)) + (3 + 1.5 * Math.cos(.19 * x)) * smooth(32, 1, y))
  w.area('water-stream', oval(52, 50, 34, 22, 76, .09), {
    elevationMm: -1800, fluid: {
      liquid: 'water', mode: 'still', bank: 'soil', surfaceElevationMm: 0, depthMm: 1800,
      ripple: .15, glint: .4, opacity: .88, decorationDensity: .39, seed: 307,
    }
  })
  w.path('road', [[2, 54], [12, 65], [22, 69], [31, 75], [40, 76], [48, 80], [54, 82], [59, 80], [70, 78], [81, 72], [92, 57], [103, 54]], 1.65)
  w.path('road', [[48, 80], [45, 84], [42, 88]], 1.55)
  w.path('bridge', [[59, 80], [58, 75], [55, 65.1]], 2.4, { bridgeProfile: 'jetty', elevationMm: 240, railing: false })
  w.path('bridge', [[30.3, 75], [32, 72.4], [32.17, 67.48], [37.5, 61.1]], 1.95, { bridgeProfile: 'jetty', elevationMm: 700, railing: false })
  w.house('听雨亭', 32, 70, 5.4, 4.5, {
    level: .716, style: 'timber-cabin', roof: { material: 'slate', pitchDeg: 44 },
    windows: false, doorStyle: 'archway'
  })
  for (const i of [0, 1, 3]) w.open(w.doc.rooms[0], i, .5, 'door', 3.2, 'archway')
  w.prop('wooden-bench', 35.7, 72.3, [1.9, .55, .82], { rotationDeg: 26 })
  for (const [x, y, h] of [[24, 69, 8], [28, 71, 6], [40, 81, 5.7], [69, 78, 6.6], [76, 72, 6], [82, 65, 7], [12, 63, 6], [16, 46, 9]]) {
    w.tree(x, y, h, 'willow-tree')
  }
  // Keep the low saddle and the mist at the foot of the fall in open air.
  // Large trees sit inside each grove, with smaller birches on the fringes.
  for (const [cx, cy, count, height, radius] of [[11, 53, 5, 7.6, 6], [21, 30, 9, 9.5, 8.7],
    [31, 24, 4, 5.9, 5.6], [43.5, 20.8, 3, 4.6, 3.9], [72, 18.3, 3, 5.3, 4.2],
    [81.4, 30.5, 7, 8.1, 6.8], [94.4, 43, 8, 9.5, 7.1], [88, 60, 4, 6.1, 4.2]]) {
    const turn = w.random() * Math.PI * 2
    for (let i = 0; i < count; i++) {
      const a = turn + i * 2.4, r = radius * Math.sqrt(i / count)
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a)
      if (Math.hypot((x - 52) / 34, (y - 50) / 22) < 1.09) continue
      const h = height * (1 - .59 * r / radius) * (.87 + w.random() * .26)
      w.tree(x, y, h, i === 0 || i % 3 === 1 ? 'pine-tree' : 'broadleaf-tree')
    }
  }
  for (const [x, y, r] of [[18, 51, 3.3], [27, 65, 2.1], [42, 72, 1.6], [53, 74, 1.2], [61, 72, 1.9], [74, 64, 3.3], [84, 56, 2.3], [77, 39, 2.2], [45, 29, 2.4]]) w.rocks(x, y, r)
  for (let i = 0; i < 85; i++) {
    const x = 28 + 46 * w.random(), y = 73 + 14 * w.random()
    if (Math.abs(x - 51) < 4 || (x > 54 && x < 60) || Math.abs(y - 78) < 1) continue
    w.prop(i % 4 ? 'flower-patch' : 'grass-tuft', x, y, [1.1, .86, .34], { rotationDeg: w.random() * 360, isDecoration: true })
  }

  // A high terrace with a stair facing the market and a stream spilling over the eastern lip.
  const sky = w.layer('sky', '云上 · 风车集与星冠堡', 22, 'patches')
  w.relief((x, y) => 4.6 * Math.min(1, Math.max(0, (32.88 - y) / 9.86)) * smooth(30, 37, x) * smooth(68, 58, x) +
    .65 * smooth(66, 73, x) * smooth(38, 20, y))
  const coast: XY[] = [[26, 26], [28, 19], [32, 16], [32, 12], [41, 10], [47, 6], [56, 7], [59, 10], [68, 10], [72, 14],
  [71, 18], [77, 22], [76, 27], [79, 31], [74, 34], [73, 39], [67, 40], [66, 43], [57, 43], [54.43, 46.5], [46.54, 44.45],
  [41.8, 45.25], [37.7, 42.3], [32.4, 41.15], [31, 36], [25, 34], [27, 30]]
  // Break the long south-facing facet beneath the market. Keep the
  // waterfall's lip fixed and leave more bare rock on the outer islands.
  const island = (outline: XY[], depth: number, seed: number, rootDensity: number) => w.area('ground-grass', outline, {
    groundSupport: {
      mode: 'auto', profile: 'weathered', shell: 'contour', depthMm: mm(depth), rootDensity, seed
    }
  })
  const crown = island(coast, 18.6, 153, .74)
  island(oval(13.6, 32.6, 9.1, 8, 20, .15), 8.9, 7, .49)
  island(oval(90, 24, 8.5, 7.1, 19, .23), 10.8, 24, .44)
  w.area('water-stream', [[63, 25], [65, 23], [68, 24], [70, 27], [68.5, 31], [66.2, 35], [65, 39], [65, 43.3],
  [60.2, 43.3], [60.2, 38], [61.8, 34], [63.8, 30], [62, 28]], {
    elevationMm: 21400, spaceId: crown.id, fluid: {
      liquid: 'water', mode: 'river', bank: 'open', surfaceElevationMm: 22000,
      centerlineMm: [[65.4, 25.3], [66, 28], [65.7, 31], [63.5, 35], [61.8, 38], [63.4, 43.2]].map(([x, y]) => pt([x, y])),
      depthMm: 600, speedMmPerSec: 2280, seed: 77, foam: .74, glint: .62
    }
  })
  w.path('road', [[12, 33.4], [20, 33.8]], 1.5)
  w.path('bridge', [[19, 34], [30.5, 32]], 1.85, { railing: true })
  w.path('bridge', [[74, 25], [86, 25]], 1.85, { railing: true, elevationMm: 22650 })
  w.path('road', [[29.5, 32], [37, 34.5], [48, 36.5], [56, 37], [60, 37]], 2.45, { material: 'path-cobble' })
  w.path('bridge', [[59, 37], [67, 37]], 2.45, { railing: true })
  w.path('road', [[67, 37], [68.6, 34.6], [72.96, 32.63], [73.22, 28.2], [74, 25]], 2.1)
  w.path('road', [[49, 42], [49, 33.2]], 4, { material: 'path-cobble' })
  w.stairs([[49, 33.4], [49, 23.7]], 6.6, 22, 26.65)
  w.path('road', [[36.5, 22], [49, 23.6], [59, 21.7]], 2.6, { material: 'path-cobble' })
  w.house('星冠大厅', 49, 18.5, 11, 8.4, {
    level: 26.6, step: 3.5, storeys: 3, tone: 'slate',
    style: 'tavern-masonry', roof: { style: 'gable', pitchDeg: 53, material: 'slate' },
    profile: { facadeStyle: 'arched-stone', attachments: { balcony: true, dormers: 'dense', doorLantern: true } }, doorStyle: 'gate'
  })
  for (const [x, y, r, storeys, level] of [[49, 10.78, 3.44, 6, 26.6], [39.6, 17.3, 3.1, 4, 26.6], [58.68, 16, 3.25, 4, 26.6],
  [42.7, 24, 2.4, 3, 26.6], [55.72, 23.6, 2.4, 3, 26.6], [34.4, 22, 2.15, 3, 24.7], [63.5, 19, 2.2, 4, 23.7],
  [14, 30.44, 2.65, 2, 22], [89, 23, 2.3, 2, 22.55]] as const) {
    const tower = w.house('风信塔', x, y, 2 * r, 2 * r, {
      radius: r, level, step: x === 49 ? 3.93 : storeys > 3 ? 3.42 : 3.15, storeys,
      style: 'tavern-masonry', profile: { attachments: { towerPennant: true, pennantColor: '#e55249' } }
    })
    w.open(tower, 3, .5, 'door', r < 2.5 ? .67 : .84, 'archway')
  }
  for (const [i, [x, y, tone]] of ([[35, 29, 'ochre'], [40.8, 29.5, 'clay'], [56.6, 30, 'teal'],
  [70, 30, 'plum'], [36.5, 38.6, 'teal'], [43, 40, 'ochre'], [54.8, 40.2, 'clay']] as const).entries()) {
    w.house(['蜂蜜铺', '面包坊', '风铃行', '染坊', '摆渡人家', '金穗坊', '织云铺'][i], x, y, 4.35, 3.85,
      {
        level: i === 1 ? 23.6 : i === 2 ? 23.1 : 22, storeys: i > 3 ? 1 : 2, tone, door: y > 36 ? 0 : 2,
        roof: { style: i % 2 ? 'gable' : 'hip', ridgeAxis: 'y', pitchDeg: 47 }, profile: {
          attachments: {
            chimney: true, flowerboxes: true, dormers: 'auto', ivy: 'light', awning: true
          }
        }
      })
  }
  for (const [x, y, rotationDeg] of [[34, 31.86, 0], [39, 32.7, 0], [44.1, 34, 10], [53.8, 34, 0], [57.4, 34, 0], [40, 37, 180]]) {
    w.prop('market-stall', x, y, [2.35, 1.6, 2.35], { rotationDeg })
  }
  for (const [x, y, h] of [[9, 34.6, 4.7], [17, 28.5, 3.6], [12, 26.3, 5], [29, 28, 5], [32.1, 36.72, 3.4], [39, 41, 3.1], [45.9, 42, 3],
  [52.5, 42, 3], [59, 40, 3], [71.45, 37.95, 4.65], [75.77, 31.55, 3.8], [72.4, 21.45, 5], [68, 20, 4], [36, 15, 5], [60, 11, 6], [93, 25, 5.5], [86, 21, 4]]) w.tree(x, y, h)
  for (const [x, y] of [[45, 33.5], [53, 33.5], [45.4, 23], [52.6, 23], [28.26, 34.55], [66.9, 33.9]]) w.prop('street-lamp', x, y, [.54, .54, 2.8])
  w.prop('stone-well', 46.4, 38.25, [1.8, 1.8, 2.5])
  w.prop('handcart', 57.1, 38.98, [1.3, 1.8, 1.2], { rotationDeg: 35 })
  w.rocks(67, 25, 2.35)
  w.rocks(59.67, 42.21, .94, 3)
  w.rocks(65.52, 41.62, .86, 3)
  await marketBunting(w)
  await millSails(w)
  const ferry = await airFerry(w)
  ferry(25, 26, 1.28, { elevationMm: 36300, airborne: true })
  ferry(77, 29, .91, { elevationMm: 27700, airborne: true })
  w.floor = w.base
  // Set the lamps on the pavilion floor and the two ends of the jetty.
  const supports = filterSceneForAudience(w.doc, 'gm')
  for (const [x, y] of [[31, 70.8], [59.5, 77.5], [55.75, 65.6]]) {
    const support = resolveSupportPlane(supports, { ...pt([x, y]), elevationMm: 1000 }, { floorId: w.base.id })
    if (!support || support.pointMm.elevationMm < 0) throw Error('Missing pavilion or jetty under a lantern')
    const level = support.pointMm.elevationMm
    w.prop('lantern', x, y, [.42, .42, .82], { elevationMm: level, supportElevationMm: level })
  }
  for (let i = 0; i < 32; i++) {
    const x = 42 + w.random() * 21, y = 77 + w.random() * 6
    if (Math.abs(x - 53) < 2.8 || Math.abs(x - 59) < 1.45) continue
    w.prop(i % 3 ? 'flower-patch' : 'shrub', x, y, [1.4, .9, i % 3 ? .55 : .84], { isDecoration: true, rotationDeg: i * 31 })
  }
  w.tree(32.34, 78.6, 6.38, 'willow-tree')
  w.tree(65.6, 76.4, 6.1, 'willow-tree')
  w.prop('wooden-bench', 42.5, 75.7, [1.73, .55, .8], { rotationDeg: 346 })
  w.floor = sky
  w.pose('01 远望 · 镜湖云城', [49.8, 87.5, 4.15], [49.55, 28, 16.7], 62, undefined, { floorId: sky.id })
  w.floor = w.base
  w.pose('02 柳堤 · 瀑声', [58, 75.16, 2.06], [52.55, 34, 11.2], 66, [58, 75.16, .57])
  w.floor = sky
  w.pose('03 市集 · 登星阶', [49, 38.7, 23.65], [49, 16, 34.35], 64, [49, 38.7, 22], { spaceId: crown.id })
  w.floor = w.base
  w.pose('04 仰望 · 岩底银练', [58.8, 63.1, 1.7], [54.1, 34.8, 16.65], 74)
  return w.doc
}
