import * as THREE from 'three'
import { enclosureContains, type BuildingStoreys, type EnclosureV2 } from '@sceneweave/core'
import { Detail, tile } from './details.js'
import { Layout, mm, oval, pt, rect, smooth, type XY } from './layout.js'

async function gardenFittings(w: Layout) {
  // Ground markings are editable curved paving ribbons, so their plan
  // footprint never hides an entire square behind a rectangular prop.
  const edge = tile(w, 'terrace-edge', 800, (u, v) =>
    Math.hypot(u - .5, v - .5) < .135 ? [249, 187, 113] : [46, 103, 111])
  const walks = w.doc.enclosures!.filter(e => e.shape.kind === 'vault')
  for (const { centerMm, shape } of w.doc.enclosures!) {
    if (shape.kind !== 'dome') continue
    const x = centerMm.x / 1000, y = centerMm.y / 1000
    const radius = shape.radiusMm / 1000 - .54
    const points = oval(x, y, radius, radius, 144)
    // The extra clearance covers the ribbon ends and oblique vault entries.
    const gap = points.map(p => walks.some(e => enclosureContains(e, { ...pt(p), elevationMm: 0 }, 850)))
    const first = Math.max(0, gap.indexOf(true))
    let arc: XY[] = []
    for (let i = 0; i <= points.length; i++) {
      const k = (first + i) % points.length
      if (i < points.length && !gap[k]) arc.push(points[k])
      else {
        if (arc.length > 1) w.path('road', arc, .48, { material: 'stone-floor', surfaceAssetRef: edge })
        arc = []
      }
    }
  }
  const a = new Detail()
  const metal = '#e5ac62'
  for (const i of [-1, 1]) {
    a.part(metal, new THREE.TorusGeometry(1.56, .115, 8, 40).rotateY(i * .6), [0, 2.3, 0])
    a.beam('#366574', [i * .63, .26, 0], [i * .29, 1.26, 0], .13, .086)
  }
  a.beam('#b9c5b9', [0, 0, 0], [0, .38, 0], 1.38, 1.18, 28)
  a.part('#6be7e2/1.1', new THREE.IcosahedronGeometry(.76, 1), [0, 2.3, 0])
  const sundial = await a.embed(w, 'orrery', '潮汐星仪')
  sundial(54.5, 36.7, 1.24)
  sundial(29.6, 66, .85)
  sundial(89, 42.8, .93)
}

async function beacon(w: Layout) {
  // A freestanding lighthouse on the seabed, with a submerged gallery
  // and an open-air lantern above the waves. No seal intersects the shaft.
  const tower = new Detail()
  const stone = '#e9e1cc', glass = '#175571', brass = '#c47948', light = '#ffd686/1.4'
  function drum(color: string, lo: number, hi: number, bottom: number, top = bottom) {
    tower.beam(color, [0, lo, 0], [0, hi, 0], bottom, top, 32)
  }
  drum(glass, 0, 2.1, 2.33, 2.06)
  drum(stone, 2.1, 3.6, 2.06, 1.36)
  drum(glass, 3.6, 35.45, 1.31, .72)
  for (let i = 0; i < 8; i++) {
    const t = i * Math.PI / 4
    const foot = (r: number, h: number): [number, number, number] => [r * Math.cos(t), h, r * Math.sin(t)]
    tower.beam(stone, foot(1.79, 2), foot(1.08, 16.75), .37, .19)
    tower.beam(stone, foot(1.01, 18), foot(.77, 35.6), .2, .1)
    tower.beam(stone, foot(2.05, 17.5), foot(2.05, 20.5), .09)
    tower.beam(glass, foot(1.07, 36), foot(1.07, 38.8), .075)
  }
  drum(stone, 15.66, 17.5, 1.2, 2.31)
  drum(brass, 17.5, 17.95, 2.39)
  drum(glass, 17.95, 20.34, 2.02)
  drum(light, 20.34, 20.48, 2.07)
  drum(stone, 20.48, 20.91, 2.36, 2.1)
  drum(stone, 20.91, 21.82, 2.1, 1.07)
  drum(stone, 31.3, 32.25, .94, 1.44)
  drum(light, 32.25, 32.54, 1.4)
  drum(brass, 32.54, 32.72, 1.48)
  drum(brass, 34.97, 35.83, .91, 1.84)
  drum(stone, 35.83, 36.1, 1.91)
  drum(light, 36.1, 38.51, .98)
  drum(brass, 38.51, 39.39, 1.8, .32)
  drum(glass, 39.39, 41, .13, .054)
  const place = await tower.embed(w, 'tide-beacon', '破浪观测灯塔')
  place(28.75, 48, 1, { elevationMm: -500, volumeKind: 'round', isDecoration: false })
}

const campus = {
  lab: { style: 'tavern-masonry', tone: 'teal', tint: '#4e8694', terrace: 'open', windowSpacingMm: 1750 },
  library: { style: 'ruins-stone', tone: 'ochre', tint: '#d58d65', terrace: 'stairs', windowSpacingMm: 2500 },
  orchard: { style: 'timber-cabin', tone: 'sage', tint: '#f4dcac', terrace: 'garden', windowSpacingMm: 2150 },
  arcade: { style: 'plaster-timber', tone: 'clay', tint: '#e3e6de', terrace: 'planters', windowSpacingMm: 1950 }
} as const

async function district(w: Layout) {
  const cream = '#eedfc6', clay = '#b85f39', brass = '#d49756', blue = '#174661', lamp = '#ffcb79/1.42'
  const canopy = new Detail()
  canopy.box(clay, [4.26, .21, 1.48], [0, 2.62, 0])
  canopy.box(lamp, [3.82, .055, 1.27], [0, 2.49, 0])
  for (const sign of [-1, 1]) {
    canopy.beam(cream, [1.61 * sign, 0, .48], [1.61 * sign, 2.59, .48], .13, .09, 10)
    canopy.beam(brass, [1.61 * sign, 0, .48], [1.61 * sign, .35, .48], .16, .16, 10)
  }
  const lobby = await canopy.embed(w, 'arcade', '陶檐灯廊')
  async function hall(kind: keyof typeof campus, space: string, name: string, x: number, y: number, width: number,
    depth: number, storeys: BuildingStoreys, step = 3.25) {
    const { style, tone, tint, terrace, windowSpacingMm } = campus[kind]
    const room = w.house(name, x, y, width, depth, {
      storeys, step, style, tone, doorStyle: 'glass', space,
      roof: { style: kind === 'lab' ? 'flat' : 'terrace', material: 'stone', pitchDeg: 0, overhangMm: 150 },
      profile: { facadeStyle: kind === 'arcade' ? 'bay-balcony' : 'shopfront', windowSpacingMm,
        faceOverrides: Object.fromEntries([0, 1, 2, 3].map(edge => [edge, { tint }])) }
    })
    room.frontage!.terrace = terrace
    for (const wall of w.doc.walls) if (wall.roomIds.includes(room.id)) {
      for (const opening of wall.openings) if (opening.kind === 'door') opening.state = 'closed'
    }
    const binding = { roomId: room.id, spaceId: space }
    if (kind !== 'library' && width >= 4.26) {
      lobby(x, y + depth / 2 + .72, 1, binding)
      w.light(x, y + depth / 2 + .61, 2.29, 4.45, 7, '#ffba61', space)
    }
    if (kind === 'arcade') return
    const detail = new Detail()
    const h = storeys * step
    if (kind === 'lab') {
      // Vertical cooling fins, a recessed clerestory and a projecting roof.
      for (const side of [-1, 1]) for (const k of [-1, 1]) {
        const a = side * (width / 2 - .24), b = k * (depth / 2 - .24)
        detail.box(blue, [.59, h + .58, 1.08], [a, h / 2 + .29, b - k * .25])
        detail.box(cream, [.22, h + .58, .78], [a + side * .21, h / 2 + .29, b + k * .26])
        detail.box(brass, [.16, h - 2.88, .38], [a - side * .27, (h + 2.88) / 2, b + k * .43])
      }
      detail.box(cream, [width + .88, .43, depth + .88], [0, h + .4, 0])
      detail.box(blue, [width * .72, 1.52, depth * .65], [0, h + 1.33, 0])
      detail.box(lamp, [width * .74, .093, depth * .67], [0, h + 1.88, 0])
      detail.box(brass, [width * .86, .26, depth * .78], [0, h + 2.08, 0])
    } else {
      for (let i = 1; i <= storeys; i++) {
        const shelf = kind === 'orchard' ? .74 : .48
        const elevation = i * step
        detail.box(kind === 'orchard' ? clay : cream, [width + shelf, .215, depth + shelf],
          [0, elevation, 0])
        if (kind !== 'orchard') continue
        for (const side of [-1, 1]) {
          const a = (i % 2 ? 1 : -1) * width * .17
          const b = side * (depth / 2 + .24)
          detail.box(cream, [width * .62, .33, .49], [a, elevation + .22, b])
          for (let j = -3; j <= 3; j++) {
            const size = .49 + .19 * Math.cos(i + j * 2)
            const leaves = new THREE.IcosahedronGeometry(1, 1).scale(width * .078, size, .38)
            detail.part(j % 3 ? '#5d994e' : '#b4bf52', leaves, [a + j * width * .084, elevation + .51, b])
          }
        }
      }
    }
    const fit = await detail.embed(w, 'facade-' + room.id, kind === 'lab' ? '采光天冠' : kind === 'orchard' ? '种植露台' : '黄铜遮阳板')
    fit(x, y, 1, { ...binding, elevationMm: kind === 'lab' ? 0 : mm(step - .1075) })
  }
  await hall('lab', 'observatory', '蓝鲸研究所', 47.3, 30, 7.6, 7.2, 6, 3.45)
  await hall('library', 'observatory', '海图馆', 55.4, 25.7, 5.3, 8.9, 5)
  await hall('orchard', 'observatory', '旧图档案室', 60.45, 25.1, 3.18, 7.2, 2)
  await hall('arcade', 'observatory', '海草标本馆', 39.1, 26.3, 6, 7.4, 3)
  await hall('orchard', 'observatory', '折光咖啡馆', 61.4, 33.6, 5.4, 5.4, 3)
  await hall('orchard', 'garden', '水培工场', 14, 30.9, 7, 5, 3, 2.85)
  await hall('arcade', 'quay', '潮汐车站', 25.6, 62, 6.4, 5, 2, 2.86)
  await hall('lab', 'gallery', '悬潮展馆', 94.5, 32.6, 9.2, 9, 5, 3.05)
  await hall('library', 'gallery', '礁石书房', 83.6, 31.3, 6.9, 7, 3)
  await hall('arcade', 'gallery', '观潮台', 96, 46, 6, 7.9, 2)
}

async function reef(w: Layout) {
  const plant = new Detail()
  for (let j = 0; j < 9; j++) {
    const t = j * 2.4, l = .63 + .55 * Math.sin(3 * t)
    const x = Math.cos(t), z = Math.sin(t)
    const color = ['#137778', '#269d90', '#69b498'][j % 3]
    const tip = (s: number) => [x * s * .59 + Math.sin(s * 4 + t) * .11, s * l, z * s * .44] as [number, number, number]
    for (let i = 0; i < 4; i++) plant.beam(color, tip(i / 4), tip((i + 1) / 4), .075 - i * .009, i === 3 ? .007 : .066 - i * .009, 4)
  }
  const kelp = await plant.embed(w, 'kelp', '海白菜')
  const sponge = new Detail()
  for (let k = 1; k <= 6; k++) {
    const x = Math.cos(k * 2.4) * k * .075, z = Math.sin(k * 2.4) * k * .075
    const tip = [x, .97 - k * .081, z] as [number, number, number]
    sponge.beam('#cf8039', [x * .41, 0, z * .4], tip, .094, .137, 9)
    sponge.beam('#ffaa51', tip, [x, tip[1] + .085, z], .148, .165, 9)
    sponge.beam('#774233', [x, tip[1] + .085, z], [x, tip[1] + .09, z], .119, .119, 9)
  }
  const spongeColony = await sponge.embed(w, 'tube-coral', '黄管珊瑚')
  const seaFan = new Detail()
  const twig = (x: number, h: number, depth: number, angle: number, n: number, r: number) => {
    const end = [x + Math.sin(angle) * r, h + Math.cos(angle) * r, depth + .15 * Math.sin(7 * x - h)] as const
    seaFan.beam(n > 1 ? '#b9544a' : '#ee8869', [x, h, depth], [...end], .058 * r + .026, .046 * r + .022, 5)
    if (n) for (const side of [-1, 1]) twig(...end, angle * .72 + side * (.49 + .13 * Math.sin(x * 21)), n - 1, r * .73)
  }
  twig(0, 0, 0, -.1, 4, .85)
  twig(0, 0, .05, .97, 3, .73)
  const fan = await seaFan.embed(w, 'reef-fan', '红海扇')
  for (const [x, y, r] of [[46, 64, 2.55], [53, 73, 2.78], [76, 74, 3.32], [49, 71, 5.64], [62, 80, 1.54], [82, 74, 5.9], [67, 81, 1.2], [79, 65, 2.7], [17, 80, 3.8], [83, 57, 2.85],
  [94, 69, 4.4], [61, 56, 1.95], [49, 57, 1.55], [14, 52, 1.8], [73, 27, 2.2], [39, 12, 3.5], [58, 11, 4.9], [99, 13, 4.15], [6, 16, 5.8]]) {
    const index = w.doc.props.length
    w.rocks(x, y, r, 5, '#607774')
    for (const rock of w.doc.props.slice(index)) rock.packId = 'fairytale-riverside'
    for (let i = 0; i < 9; i++) {
      const size = r * (.18 + w.random() * .36)
      const a = (1.8 * i + w.random() * .4)
      const radius = r * (.62 + .34 * w.random())
      const place = i % 3 ? kelp : spongeColony
      place(x + radius * Math.cos(a), y + radius * Math.sin(a), size, { rotationDeg: Math.floor(w.random() * 360) })
    }
    for (let j = 0; j < 3; j++)fan(x + Math.cos(j * 2.06) * r * .7, y + Math.sin(j * 2.06) * r * .68, r * (.19 + .18 * w.random()), {
      rotationDeg: w.random() * 180
    })
  }
  // Three staggered ranks turn with the same current. Taper each fish towards
  // the tail and pivot both lobes about the same swimming axis.
  const fish = new Detail()
  for (let i = 0; i < 13; i++) {
    const k = i % 3, x = Math.floor(i / 3) * 1.2 + .26 * k - 2.5
    const y = .48 * k + .12 * x + .13 * Math.sin(i * 11), z = .17 * x * x - .55 * k
    const size = .9 + .16 * Math.sin(i * 1.73)
    const axis = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(.26 * Math.sin(i), -Math.atan(.34 * x), .13 + .12 * Math.cos(i), 'YXZ'))
      .scale(new THREE.Vector3(size, size, size))
    const color = i % 4 === 0 ? '#ffbb51' : '#89ccd0'
    const fin = i % 4 === 0 ? '#ef7736' : '#1a7083'
    const body = new THREE.SphereGeometry(1, 10, 6)
    const p = body.attributes.position
    for (let j = 0; j < p.count; j++) {
      const t = p.getX(j)
      p.setXYZ(j, t * .32, p.getY(j) * (.108 + .055 * t), p.getZ(j) * (.069 + .043 * t))
    }
    body.computeVertexNormals()
    fish.part(color, body.applyMatrix4(axis), [x, y, z])
    for (const sign of [-1, 1]) {
      const tail = new THREE.ConeGeometry(.055, .19, 4).rotateZ(-Math.PI / 2).scale(1, 1, .32)
        .translate(-.095, 0, 0).rotateZ(-sign * .56).translate(-.252, 0, Math.sin(i * 3.5) * .022)
      fish.part(fin, tail.applyMatrix4(axis), [x, y, z])
      const eye = new THREE.IcosahedronGeometry(.021).translate(.225, .022, sign * .067)
      fish.part('#122b43', eye.applyMatrix4(axis), [x, y, z])
    }
  }
  const shoal = await fish.embed(w, 'silver-dart', '银梭鱼群')
  for (const [x, y, z, s, direction] of [[48, 66, 8, 1.15, -14], [82, 67, 13.3, .86, 202], [63, 52, 22, 1.45, 144],
    [38, 32, 28.6, 1.35, 46], [23, 60, 16, 1.58, 18], [70, 21, 12, 1.2, 257], [62.2, 73.6, 12.2, 1.08, -32]]) {
    shoal(x, y, s, { airborne: true, elevationMm: mm(z), rotationDeg: direction })
  }
}

export default async function compose(id: string, title: string) {
  const w = new Layout(id, title, 'modern-urban', 'bright', 112, 92, '澄光海床 · 观潮环线', 6542)
  const env = w.doc.environment
  env.globalWaterLevelMm = 34000
  env.sunAzimuthDeg = 306
  env.sunElevationDeg = 59
  env.underwater = {
    shallowColor: '#6adfed', deepColor: '#155299', visibilityMm: 132000,
    depthFadeMm: 29600, caustics: 1, sunShafts: .85, bubbles: .63, waveStrength: .83
  }
  env.sky = { cloudShape: 'wispy', horizonMist: { nearMm: 82000, farMm: 215000, color: '#91dce1' } }
  env.visuals3D = { color: { contrast: 104, saturation: 110, glow: 21 }, light: { sun: 109, fill: 112 }, wind: { sway: 17 } }
  env.landscape = { ...env.landscape!, horizon: 'ocean', reliefStrength: .56 }
  const n = w.nature('sand', .07)
  n.grass.tipColor = '#65a789'
  w.doc.terrainAreas[0].material = 'ground-gravel'
  w.relief((x, y) => {
    const p = Math.max(Math.abs(x - 56) / 56, Math.abs(y - 45) / 45)
    const swell = Math.sin(x * .17 - y * .36) * .76 + Math.sin(x * .57 + y * .11) * .85 + 1.92
    const plaza = Math.min(Math.hypot(x - 49, y - 34) - 22, Math.hypot(x - 30, y - 66) - 13.5, Math.hypot(x - 14, y - 34) - 11,
      Math.max(Math.abs(x - 89) - 13, Math.abs(y - 39) - 14))
    return smooth(0, 6, plaza) * (swell * smooth(.7, 1, p) * (2.25 - 1.98 * smooth(22, 5, Math.abs(x - 73)) * smooth(62, 78, y)) + .3 * swell - .22)
  })

  const shells: EnclosureV2[] = w.doc.enclosures = []
  function seal(id: string, x: number, y: number, shape: EnclosureV2['shape'], frame: EnclosureV2['frame'], rotationDeg = 0) {
    const shell: EnclosureV2 = {
      id, floorId: w.floor.id, centerMm: pt([x, y]), baseElevationMm: -450, rotationDeg, shape, frame,
      frameColor: frame === 'radial' ? '#ded6b6' : '#e2f1e8', glassColor: '#b3eff8', glassOpacity: .164,
      sealMedium: true, visibility: 'public', ribSpacingMm: shape.kind === 'vault' ? 2700 : 7200
    }
    shells.push(shell)
    return shell.id
  }
  const main = seal('observatory', 49, 34, { kind: 'dome', radiusMm: 22000, heightMm: 26700 }, 'radial')
  seal('garden', 14, 34, { kind: 'dome', radiusMm: 11000, heightMm: 14900 }, 'geodesic')
  seal('quay', 30, 66, { kind: 'dome', radiusMm: 13500, heightMm: 12400 }, 'minimal')
  seal('gallery', 89, 39, { kind: 'glass-pavilion', widthMm: 26000, depthMm: 28000, heightMm: 18600 }, 'minimal')
  function tube(id: string, a: XY, b: XY) {
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const angle = (Math.atan2(-dx, dy) * 180 / Math.PI + 360) % 360
    seal(id, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { kind: 'vault', widthMm: 7350, lengthMm: mm(Math.hypot(dx, dy)), heightMm: 5450 }, 'ribbed', angle)
    w.path('road', [a, b], 3.9, { material: 'stone-floor' })
  }
  tube('east-walk', [63, 39], [83, 39])
  tube('west-walk', [20, 34], [34, 34])
  tube('pier-walk', [34, 57], [42, 46.5])

  const warm = tile(w, 'terracotta', 2400, (u, v) => {
    const seam = (u * 4 % 1 < .034 || v * 4 % 1 < .034)
    const d = seam ? -33 : Math.sin(Math.floor(u * 4) * 12.7 + Math.floor(v * 4) * 37) * 7
    return [218 + d, 156 + d, 114 + d]
  })
  for (const [x, y, r] of [[49, 34, 21.75], [30, 66, 13.22], [14, 34, 10.8]]) {
    w.area('stone-floor', oval(x, y, r, r, 64), { townSurface: true })
    w.area('path-cobble', oval(x, y, r - .95, r - .95, 64), { surfaceAssetRef: warm })
  }
  w.area('path-cobble', rect(76, 25, 26, 28), { surfaceAssetRef: warm })
  await district(w)
  w.path('road', [[30, 34], [34, 34], [37, 36.8], [47, 36.8], [63.5, 39]], 3.2, { material: 'stone-floor' })
  w.path('road', [[42, 47], [42, 44]], 2.56, { material: 'stone-floor' })
  w.path('road', [[56, 44], [59.3, 44], [59.73, 38.47]], 2.56, { material: 'stone-floor' })
  w.area('water-stream', oval(49, 44.1, 4.2, 6.4, 42), {
    elevationMm: -840, fluid: {
      mode: 'still', liquid: 'water', surfaceElevationMm: -60, depthMm: 780, bank: 'masonry', ripple: .27, seed: 875
    }
  })
  w.path('bridge', [[42, 44], [56, 44]], 3.6, { bridgeProfile: 'arch', railing: true, material: 'stone-floor' })
  w.path('road', [[83, 39], [89, 39], [89, 49]], 3.5, { material: 'stone-floor' })
  w.path('road', [[34, 56.7], [34, 68], [29, 70], [22, 69], [19, 64]], 2.4, { material: 'stone-floor' })
  for (const [x, y, rx, ry] of [[36.5, 41, 4.15, 3.05], [57.6, 48.7, 4.3, 2.3], [44, 21, 4, 2.4], [63, 43.8, 2.3, 1.72],
  [13, 38.7, 6, 2.95], [27, 72, 5, 2.4], [38.41, 64, 2.2, 4.47], [83.4, 45.6, 4.1, 5.4]]) {
    w.area('ground-grass', oval(x, y, rx, ry, 26))
    for (const side of [-1, 1]) {
      const cx = x + rx * .52 * side, cy = y + ry * .25 * side
      w.tree(cx, cy, 4.55 + w.random() * 1.65, 'broadleaf-tree', { modelSeed: Math.floor(w.random() * 987) * 3 + 2 })
      for (let j = 0; j < 4; j++) w.prop('shrub', cx + w.random() * 1.6 - .8, cy + w.random() * 2.1 - 1, [1.08, .96, .68])
    }
  }
  for (const [x, y] of [[32.5, 29.5], [42.3, 32], [54, 32.4], [66.36, 33.4], [35.5, 45.8], [41.5, 20.2], [65.95, 43.4], [86.7, 35.8], [92.25, 42.8], [81.6, 49], [24.4, 69], [35.5, 70], [16.85, 36.4]]) {
    w.tree(x, y, 4.83, 'broadleaf-tree', { modelSeed: Math.floor(w.random() * 172) * 3 + 1 })
  }
  for (const [x, y] of [[44, 35], [51, 35], [56, 41], [57, 46.2], [42.6, 48.2], [38, 38], [84, 40], [34, 69], [28, 68]]) {
    w.prop('wooden-bench', x, y, [1.9, .67, .79])
    w.prop('street-lamp', x + 1.37, y, [.69, .56, 3.3])
  }
  await gardenFittings(w)
  await beacon(w)
  await reef(w)
  w.pose('01 远望 · 沉入蔚蓝', [84.5, 81.1, 7], [54, 36, 13.5], 65)
  w.pose('02 花影 · 朱桥', [42.55, 44, 1.88], [55.2, 42, 4.1], 65, [42.55, 44, .19], { spaceId: main })
  w.pose('03 穿行 · 透明水廊', [77.8, 39, 1.64], [48.5, 39, 3.16], 72, [77.8, 39, 0], { spaceId: 'east-walk' })
  w.pose('04 仰望 · 海上天光', [49, 36.4, 1.69], [38, 46.5, 27], 78, [49, 36.4, 0], { spaceId: main })
  return w.doc
}
