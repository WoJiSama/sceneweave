import * as THREE from 'three'
import { createEscarpmentProfile, type EscarpmentV2 } from '@sceneweave/core'
import { naturalNoise } from '@sceneweave/terrain'
import { Layout, mm, pt, rect, smooth, xyz, type XY } from './layout.js'
import { Detail, tile } from './details.js'
import { carpentry, cutStone } from './cliff-carpentry.js'

const base = .23, lower = 11.4, high = 22.8, crown = 39
type Timber = Awaited<ReturnType<typeof carpentry>>

// Both exterior flights sit on the very same surveyed cut in the editable
// relief. Keep the edge of the groove beyond the stair's clear width.
const west = [[5.5, 35.8], [23, 32]] as [XY, XY]
const east = [[85.3, 30.43], [95.3, 7.8]] as [XY, XY]
function channel(side: 'west' | 'east', x: number, z: number, rock: number) {
  const [a, b] = side === 'west' ? west : east
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const grade = ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)
  const t = Math.max(0, Math.min(1, grade))
  const distance = Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz)
  if (distance >= 7.6) return rock
  // Continue the west bearing plane through the half-metre relief cells
  // at both landings. Keep the return slope outside the tread corners.
  const bed = side === 'west'
    ? base + (lower - base) * Math.max(-.01, Math.min(1.03, grade)) - .25
    : high + (crown - high) * t - .14
  // A shallow shoulder meets the steep face along the valley, then
  // tapers back to the approach road beyond the upper landing.
  const height = side === 'west'
    ? Math.max(0, bed - base - .87 * Math.max(0, distance - 1.62)) * smooth(39, 36, z) * smooth(5.85, 3.6, distance)
    : (bed - base) * smooth(6.9 + Math.sin(x + z) * .7, 1.6, distance)
  const mass = Math.max(rock, base + height)
  return mass + (bed - mass) * smooth(2.3, side === 'west' ? 1.62 : 1.47, distance)
}

async function valley(w: Layout) {
  // One colour field wider than the whole cliff. Iron-rich and buff beds
  // share the rock shader's dip, leaving joints and grain to the renderer.
  const stone = tile(w, 'sandstone', 120000, (u, v) => {
    const x = u * 120, h = v * 120
    const bed = h + .073 * x + 1.2 * Math.sin(.14 * x) + .51 * Math.cos(.32 * x + .16 * h)
    const band = naturalNoise(x / 11, bed / 2.6, 187) - .5
    const iron = naturalNoise(x / 16, bed / 6, 438) - .5
    const fleck = naturalNoise(x / 2.3, bed / 1.7, 26) - .5
    const shade = 39 * band + 17 * fleck
    return [155 + shade + 12 * iron, 114 + shade - 5 * iron, 92 + shade - 14 * iron]
  })
  const n = w.nature('meadow', .67, '#ead071')
  n.grass.rootColor = '#729344'
  // The broad western recess, plumb gate and eastern projecting roof
  // share one editable guide. Keep open sky above the last stone flight.
  const wall: EscarpmentV2 = {
    id: 'red-scarp', floorId: w.base.id, visibility: 'public', highSide: 'left', surfaceAssetRef: stone,
    guideMm: [pt([0, 27]), pt([108, 27])], seed: 21,
    stations: [
      // Low saddles frame the two outlying eaves. The rear bench meets
      // the level palace approach behind them and the ridge over the gate.
      [0, 7, -3.3, .34, 41.8], [5.5, 4.13, -.94, .73, 43.12], [10, 3.4, -2.2, 0, 42.65],
      [12.8, 2.21, -.65, .53, 41.89], [16, 1.74, .74, 1.3, 43.7], [21, .75, -.3, .27, 40.3],
      [27, 1.48, .42, 1.4, 36.4], [33.5, 2.17, .23, 2.04, 35.25], [42, 1.28, -.45, .72, 39.82],
      [47, 1.05, 0, 0, 39.13], [51, .44, 0, 0, 40.52], [57.3, .44, 0, 0, 39.68],
      [63, .44, 0, 0, 36.56], [68, .67, 1.02, .5, 35.08], [77, .86, 3.48, .68, 39],
      [81, .74, 3.82, .57, 41.95], [85, .62, 1.15, .38, 39.52], [89, .58, .85, .38, 40.4],
      [93, 1.77, .89, 1.52, 42.23], [97, 3.1, -1.32, 0, 43.55], [101.4, 5.7, 1.18, 2.38, 42.06],
      [104, 6.25, -.6, 2.36, 40.67], [108, 9.3, -3.6, .87, 41.9],
    ].map(([x, offset, tilt, alcove, top]) => ({
      distanceMm: mm(x), bottomElevationMm: mm(base), topElevationMm: mm(top),
      offsetMm: mm(offset), overhangMm: mm(tilt), recessMm: mm(alcove),
    })),
  }
  w.doc.escarpments = [wall]
  w.doc.relations = { enabled: false, spatialVersion: 2 }
  const profile = createEscarpmentProfile(wall)
  w.relief((x, y) => {
    const grass = base + smooth(44, 68, y) * (.17 + .13 * Math.sin(.17 * x + .18 * y) + .11 * Math.cos(.41 * y)) +
      smooth(22, 46, Math.abs(x - 53)) * smooth(36, 48, y) * (1 + .7 * Math.sin(x * .22 + y * .28))
    const front = 27 + profile.at(mm(x)).offsetMm / 1000
    const hill = grass + (crown - grass) * smooth(front + .25, front - 5, y)
    return channel('east', x, y, channel('west', x, y, hill))
  })
  w.area('ground-rock', [[0, 0], [108, 0], [108, 44], [96, 38.6], [86, 40.6], [81, 35.1], [62, 31.55],
    [48, 32.4], [33, 32], [27.2, 36.75], [22, 39.2], [11, 39.4], [0, 43.2]], { surfaceAssetRef: stone })
  const creek: XY[] = [[95, 36], [84, 39.7], [73, 43], [65, 46.2], [58, 48.9], [51, 54], [50.1, 59],
    [53.5, 65], [59.8, 70], [69.2, 77], [74, 84]]
  const bank = (s: number): XY[] => creek.map(([x, y], i) => {
    const [a, b] = creek[Math.max(0, i - 1)], [c, d] = creek[Math.min(creek.length - 1, i + 1)]
    const t = s * (1.21 + .27 * Math.cos(i * 1.41)) / Math.hypot(c - a, d - b)
    return [x + (d - b) * t, y - (c - a) * t]
  })
  w.area('water-stream', [...bank(1), ...bank(-1).reverse()], {
    elevationMm: -850, fluid: { mode: 'river', liquid: 'water', bank: 'soil', surfaceElevationMm: 0,
      centerlineMm: creek.map(pt), speedMmPerSec: 540, depthMm: 850, seed: 833, glint: .35, foam: .16, decorationDensity: .42 },
  })
  w.path('road', [[43, 84], [45.5, 78], [50.4, 74], [52, 70], [47.4, 64.1], [46.6, 59], [47.4, 55.6]], 1.52)
  w.path('bridge', [[47.4, 55.6], [54.23, 56.82]], 1.87, { elevationMm: 530, railing: true, bridgeProfile: 'jetty' })
  w.path('road', [[54.23, 56.82], [59.9, 54.45], [65, 51]], 1.68)
  w.path('bridge', [[65, 51], [62.45, 43.1]], 1.82, { elevationMm: 490, railing: false, bridgeProfile: 'jetty' })
  w.path('road', [[62.45, 43.1], [60, 40], [57, 36], [57, 30.8]], 2.54)
  w.path('road', [[5.5, 35.8], [7.5, 40.7], [15.5, 41.2], [28, 36.2], [34, 33.9], [43, 35.1], [57, 35]], 1.26)
  // Uneven groves hold both edges. No full-size tree in front of the gate.
  for (const [x, y, h] of [[10, 39, 5.8], [13, 40, 4.1], [18, 42, 3.6], [22, 56, 4.7], [24, 55, 3.5], [29, 75, 6],
    [33, 73, 4.3], [37.4, 65, 4.2], [77, 52, 5.4], [80.7, 51, 3.38], [86, 57, 5.9], [99, 38, 6.01], [92.6, 45.3, 4.07]]) {
    w.tree(x, y, h, y > 51 ? 'willow-tree' : 'broadleaf-tree')
  }
  for (const [x, y, r] of [[3, 43, 3.4], [18, 39, 2.1], [27, 33.6, 2.6], [42.5, 33.5, 1.84], [48, 33.4, 1.73],
    [67, 32.8, 3.8], [73, 33.3, 2.2], [81, 36.3, 2.73], [102, 43.7, 5.15], [44, 59, 1.73], [50, 50, 1.9],
    [57.3, 65, 1.4], [59.6, 72, 1.3], [71.1, 46.1, 1.56], [68.9, 49.2, 1.11]]) w.rocks(x, y, r, 3, '#b47753')
  // Repeat the gate's red lacquer and brass in the timber waymark without
  // loading a separate set of maps just for one prop by the footbridge.
  const sign = new Detail()
  sign.box('#613827', [.17, 1.5, .16], [0, .75, 0])
  sign.box('#bb8948', [.26, .1, .25], [0, 1.53, 0])
  for (const side of [-1, 1]) {
    const y = 1.07 + side * .18
    sign.box('#903923', [1, .27, .1], [side * .08, y, .13])
    sign.box('#eabc69', [.63, .046, .04], [0, y, .19])
    for (const dy of [-1, 1]) sign.box('#eabc69', [.18, .046, .04], [side * .33, y + dy * .046, .19], -side * dy * .55)
  }
  const waymark = await sign.embed(w, 'valley-sign', '长明关路标')
  waymark(46.1, 57.66, 1, { category: 'trail-sign', rotationDeg: 18, isDecoration: false })
  for (let i = 0; i < 46; i++) {
    const x = 34 + 35 * w.random(), y = 68 + 15.2 * w.random()
    if (x > 41 && x < 54 || x > 56 + (y - 70) * .62) continue
    w.prop(i % 4 ? 'flower-patch' : 'grass-tuft', x, y, [1.02, .78, .31], { rotationDeg: i * 24 % 360, isDecoration: true })
  }
}

function hollow(w: Layout, name: string, x: number, width: number, wall: number, rise: number, depth: number, gate = false) {
  const h = w.floor === w.base ? base : w.floor.elevationMm / 1000
  const cut = w.cave(rect(x - width / 2, depth, width, 34.4 - depth), h, wall, rise, {
    cutColor: gate ? '#9d5836' : '#69392d', entranceFrame: 'none'
  })
  const at = { spaceId: cut.id, elevationMm: mm(h) }
  const room = w.house(name, x, depth + 3.43, width * .72, 5.74, {
    level: h, space: cut.id, style: 'timber-cabin', step: gate ? 5.9 : Math.min(5.9, wall - .22),
    roof: { style: 'none' }, door: gate ? false : 2, doorStyle: 'gate', windows: false, landmark: gate
  })
  if (gate) {
    w.open(room, 2, .5, 'door', 4.31, 'archway')
    w.doc.walls.find(wall => wall.roomIds.includes(room.id) && wall.openings.length)!.openings[0].heightMm = 4870
    w.light(x, depth + 3.3, h + 2.83, 5.21, 14, '#ffaa41', cut.id)
  } else if (width > 7) for (const u of [.21, .79]) w.open(room, 2, u, 'window', 1.1)
  w.area('path-cobble', rect(x - width * .47, depth + .23, width * .94, 31.54 - depth),
    { ...at, townSurface: true })
  for (const dir of [-1, 1]) {
    const u = x + dir * width * .32
    w.light(u, depth + 7.7, h + 2.07, 7, gate ? 15 : 7, '#ffb255', cut.id)
    // Projecting brackets meet the masonry beyond the windows on the front wall.
    w.prop('lantern', u, depth + 7.7, [.38, .38, .85], { ...at, fixtureOffsetMm: xyz([0, -1.4, .8]), elevationMm: mm(h + 1.58) })
    w.prop('wooden-bench', x + dir * width * .23, depth + 2.9, [1.45, .69, .82],
      { ...at, roomId: room.id, rotationDeg: 90 })
  }
  return at
}

async function lowGate(w: Layout) {
  // A single, tall recess. Stone piers and receding soffits frame a lit
  // passage, leaving the physical opening of the excavated arch untouched.
  const at = hollow(w, '长明关', 57, 11.8, 8.65, 5.75, 3.7, true)
  const screen = new Detail()
  // A luminous fretwork screen against the far wall. There is still a
  // full room behind the arch, with the middle of its floor left clear.
  screen.box('#943719', [7.74, 5.48, .29], [0, 2.74, 0])
  for (const x of [-2.34, -.78, .78, 2.34]) {
    screen.box('#ffb746/1.6', [1.27, 3.71, .12], [x, 2.92, .18])
    for (const s of [-1, 1]) screen.box('#722917', [.064, 3.8, .09], [x + s * .23, 2.92, .27])
    for (const y of [1.48, 2.2, 3.72, 4.31]) screen.box('#722917', [1.27, .075, .09], [x, y, .27])
    screen.box('#cd8237', [.77, .77, .11], [x, 3, .31], Math.PI / 4)
  }
  const back = await screen.embed(w, 'carved-screen', '鎏金透雕屏')
  back(57, 4.86, 1, at)
  const stoneShades = ['#54362a', '#6c4635', '#623423']
  const masonry = [...stoneShades, '#71442e', '#825339', '#b5804e', '#6b4637', '#905c3c']
  const vault = new Detail(Object.fromEntries(masonry.map(color => [color, cutStone])))
  for (let i = 0; i < 3; i++) {
    const z = -i * 6.8, shade = stoneShades[i]
    for (const dir of [-1, 1]) {
      const x = dir * 5.05
      for (let block = 0; block < 8; block++) vault.box(block % 3 ? shade : '#71442e',
        [1.68, 1.04, 1.72], [x, .53 + 1.065 * block, z])
      for (const y of [.59, 7.85]) {
        vault.box('#825339', [2.11, 1.12, 2.14], [x, y, z])
        for (const sign of [-1, 1]) vault.box('#b5804e', [2.32, .17, 2.25], [x, y + sign * .47, z])
        vault.box('#b97d39', [.52, .52, .21], [x, y, z + 1.12], Math.PI / 4)
      }
      vault.box('#ad7346', [.38, 7.63, .27], [x - .53 * dir, 4.24, z + .92])
      const lamp = x - dir * 1.37
      vault.box('#7c4622', [1.08, .45, .94], [x - dir * 1.15, 2.9, z + .71])
      vault.part('#ffb54c/1.43', new THREE.SphereGeometry(.45, 10, 6).scale(1, 1.54, 1), [lamp, 3.79, z + .71])
      for (const h of [3.21, 4.35]) vault.box('#7c4527', [.82, .18, .84], [lamp, h, z + .71])
      for (const s of [-1, 1]) vault.box('#6f4526', [.098, 1.14, .07], [lamp + s * .25, 3.79, z + 1.16])
      w.light(57 + dir * 3.36, 29 + z, 4.1, 8.2, 19, '#ffad46', at.spaceId, [57 + x, 28.15 + z, 4.1])
    }
    for (let j = 0; j < 20; j++) {
      const a = (j + .5) * Math.PI / 20
      const at: [number, number, number] = [Math.cos(a) * 5, 8.5 + Math.sin(a) * 5, z]
      vault.box(j % 3 ? shade : '#6b4637', [1.74, .97, 1.65 + j % 2 * .17], at, a)
      vault.box('#905c3c', [.32, .94, 1.88], [at[0] * .83, 8.5 + Math.sin(a) * 4.15, z], a)
      if (!i) vault.box('#a97846', [.13, .62, .24], [at[0], at[1], z + 1.01], a)
    }
    w.light(57, 26.8 + z, 7.89, 10.8, 23, '#ffb959', at.spaceId, [57, 28.15 + z, base + 13.5])
  }
  const place = await vault.embed(w, 'stone-threshold', '长明关内券')
  place(57, 21.35, 1, at)
  hollow(w, '听泉石室', 34, 5.56, 3.8, 0, 12.64)
}

function promenade(w: Layout, kit: Timber, a: number, b: number, z: number, level: number) {
  w.path('bridge', [[a, z], [b, z]], 2.38, { bridgeProfile: 'jetty', railing: false })
  w.path('ramp', [[a, z - 1.84], [b - 1.96, z - 1.84]], 1.36, { railing: false,
    fromElevationMm: mm(level - .024), toElevationMm: mm(level - .024), material: 'bridge-timber' })
  const span = b - a
  const bays = Math.ceil(span / 4.1)
  for (let i = 0; i < bays; i++) {
    const x = a + span * (i + .5) / bays
    kit.railBay(x, z + 1.12).sizeMm.width = mm(span / bays)
    const frame = kit.corbel(x, z - 2.84)
    frame.sizeMm.width = mm(span / bays)
    frame.elevationMm = mm(level - .14) - frame.sizeMm.height
  }
}

function threshold(w: Layout, x: number, z: number, wM: number, level: number) {
  w.path('ramp', [[x, 23.8], [x, z]], wM, { elevationMm: mm(level - .015),
    fromElevationMm: mm(level - .015), toElevationMm: mm(level - .015), railing: false })
}

function porch(w: Layout, kit: Timber, x: number, z: number, height: number, scale: number) {
  kit.colonnade(x, z, scale, { elevationMm: mm(height) })
  kit.canopy(x, z - .33, scale, { elevationMm: mm(height + 3.62 * scale) })
}

function galleries(w: Layout, kit: Timber) {
  w.layer('market', '岩腰 · 栖霞寺', lower)
  hollow(w, '栖霞寺', 34, 17.85, 6.94, 1.83, 11.3)
  promenade(w, kit, 23, 46.2, 32, lower)
  threshold(w, 34, 31.2, 17.2, lower)
  for (const x of [29.59, 38.41]) porch(w, kit, x, 30.73, lower, .884)
  for (const x of [28.4, 39.6]) w.light(x, 30.35, lower + 2.42, 6.2, 5.2, '#ffc56a')
  w.stairs(west, 1.94, base, lower)
  // An actual cut through the sandstone for the two interior flights.
  // The intermediate landing turns at the back of the gallery.
  const stairwell = w.cave(rect(43.65, 5.6, 6.19, 28), lower, 15.21, 0,
    { cutColor: '#604033', entranceFrame: 'none' })
  const at = { spaceId: stairwell.id, elevationMm: mm(lower) }
  w.house('引灯室', 46.745, 8.87, 5.25, 5.17, { step: 3.7, space: at.spaceId, windows: false,
    style: 'timber-cabin', roof: { style: 'none' }, doorStyle: 'archway' })
  w.area('path-cobble', rect(43.8, 11.6, 5.89, 20.2), { ...at, townSurface: true })
  w.path('ramp', [[46.745, 22], [46.745, 30.64]], 5.73, { ...at, railing: false,
    fromElevationMm: mm(lower), toElevationMm: mm(lower) })
  porch(w, kit, 46.74, 30.17, lower, .603)
  const mid = (lower + high) * .5
  w.path('stairs', [[45.23, 28.53], [45.23, 15.41]], 2.18, { ...at, railing: true,
    fromElevationMm: mm(lower), toElevationMm: mm(mid) })
  w.path('ramp', [[44.22, 14.35], [49.28, 14.35]], 2.12, { ...at,
    railing: false, fromElevationMm: mm(mid), toElevationMm: mm(mid) })
  w.path('stairs', [[48.26, 15.41], [48.26, 27.91]], 2.18, { ...at, railing: true,
    fromElevationMm: mm(mid), toElevationMm: mm(high) })
  for (const [x, z, h] of [[44, 23, 15.71], [46.7, 13.6, 19.54], [49.4, 24, 23.62]]) {
    const ceiling = stairwell.bottomElevationMm + stairwell.clearHeightMm
    w.light(x, z, h, 6.5, 11, '#ffba55', at.spaceId)
    w.prop('lantern', x, z, [.49, .49, .94], { ...at, elevationMm: mm(h - .44),
      fixtureOffsetMm: { x: 0, y: 0, elevationMm: ceiling - mm(h - .44) } })
  }

  w.layer('library', '悬廊 · 松风阁', high)
  hollow(w, '藏经洞', 36.6, 7.65, 4.94, 0, 13.1)
  hollow(w, '松风阁', 76.2, 15.35, 7.61, 3.03, 11.4)
  promenade(w, kit, 32.4, 85.3, 30.43, high)
  threshold(w, 36.6, 28.55, 7.16, high)
  threshold(w, 76.2, 28.54, 14.76, high)
  porch(w, kit, 36.6, 27.93, high, .74)
  porch(w, kit, 76.2, 28.38, high, 1.14)
  porch(w, kit, 61, 28.67, high, .825)
  for (const x of [72.36, 80.04]) w.light(x, 27.5, high + 2.59, 6.52, 9, '#ffba5a')
  const pavilion = w.house('山门钟阁', 76.2, 24.07, 8.1, 5.34, {
    step: 3.32, storeys: 2, style: 'plaster-timber', tone: 'ochre',
    roof: { style: 'none', hasChimney: false }, profile: { facadeStyle: 'half-timber', attachments: { chimney: false } },
    space: w.doc.excavations!.at(-1)!.id, landmark: true
  })
  w.open(pavilion, 0, .5, 'door', 1.65, 'archway')
  kit.dormer(76.2, 24.15, 1.29, { spaceId: pavilion.spaceId, elevationMm: mm(high + 6.45) })
  const ascent = w.cave([[83.43, 31.8], [94.15, 7.05], [97.03, 7.05], [86.26, 31.8]], high, 20, 0,
    { cutColor: '#805041', entranceFrame: 'none' })
  w.path('stairs', east, 2.08, { spaceId: ascent.id, railing: true, fromElevationMm: mm(high), toElevationMm: mm(crown) })
  w.path('ramp', [[95.87, 6.51], [95.3, 7.8]], 2.1, { elevationMm: mm(crown), railing: false, fromElevationMm: mm(crown), toElevationMm: mm(crown) })
  w.pose('03 悬廊 · 松风阁', [66.24, 34.25, 25.16], [76.6, 26.85, 26.45], 72, [66.24, 30.78, 22.816])
}

function skyline(w: Layout, kit: Timber) {
  w.layer('crown', '崖顶 · 云阙', crown, 'none', w.base)
  // A stepped skyline with two separate silhouettes. Window details are
  // driven by the ordinary multi-storey facade profiles.
  for (const [name, x, z, width, depth, n, step] of [
    ['望舒楼', 26, 10.2, 6.2, 5.2, 3, 3.28], ['云阙', 45, 15.4, 7.65, 6.2, 5, 3.1],
    ['钟楼', 56.3, 14.2, 5.3, 4.6, 4, 3.26], ['听雪堂', 34.3, 15.4, 8.9, 5.5, 2, 3.21],
    ['正殿', 47.3, 7.12, 12, 5.21, 3, 3.16], ['山房', 63.35, 14, 6.25, 5.3, 1, 3.06],
    ['东府', 75.3, 8.2, 9.49, 6.6, 3, 3.09], ['文庙', 80.8, 16, 9.6, 5.4, 2, 3.12],
    ['石阁', 70.9, 16.05, 5.2, 4.7, 2, 2.97]
  ] as const) {
    const tower = n >= 4
    w.house(name, x, z, width, depth, {
      storeys: n, step, style: tower ? 'plaster-timber' : 'tavern-masonry', tone: x > 60 ? 'teal' : 'slate',
      roof: { style: 'none', hasChimney: false }, windows: false, landmark: name === '云阙',
      profile: { facadeStyle: tower ? 'half-timber' : 'arched-stone', windowSpacingMm: 1620, attachments: { chimney: false } }
    })
    const room = w.doc.rooms.at(-1)!
    for (const offset of [.18, .82]) w.open(room, 2, offset, 'window', .9)
    const at = (level: number) => ({ elevationMm: mm(crown + level * step - .22) })
    if (tower) {
      for (let i = 1; i < n; i++) kit.skirt(x, z, (width + 3.72 - .21 * i) / 10.5, at(i))
      kit.dormer(x, z, (width + 3.23) / 7.8, at(n))
    } else kit.canopy(x, z, Math.max((width + 1.83) / 10.1, (depth + .98) / 5.9), at(n))
  }
  w.path('road', [[12, 19.87], [37, 20.08], [49, 20.1], [73, 20.09], [86.25, 20], [88.4, 11.6], [91.6, 6.1], [95.87, 6.51]], 2.16,
    { material: 'path-cobble' })
  for (const [x, z, size] of [[17.5, 13, 6.8], [21, 16, 4.5], [26, 16, 5.2], [34, 7, 6.9], [36, 6, 5.24],
    [50.5, 11.2, 6.7], [61, 5, 4.65], [69.8, 6, 5.7], [74.54, 17.9, 4.6], [85.9, 8.3, 7], [98.15, 13.5, 5.4]]) {
    w.tree(x, z, size, 'pine-tree')
  }
  for (const [x, z, size] of [[10.1, 25.9, 4.1], [14.2, 27.35, 5.45], [17.1, 26.4, 3.4], [22.8, 25.1, 2.65],
    [39.4, 25.8, 2.9], [78.7, 27.1, 3.2], [80.6, 26.8, 5.65], [95.4, 26.5, 5.2], [100.3, 28.9, 5.65]]) {
    w.tree(x, z, size, 'pine-tree')
  }
  w.pose('04 云上 · 望阙', [93.5, 33.4, 51.1], [46, 10.5, 44.5], 61, [68.5, 20, crown])
}

export default async function compose(id: string, title: string) {
  const w = new Layout(id, title, 'fantasy-medieval', 'warm', 108, 84, '金溪 · 长明关', 5978)
  const env = w.doc.environment
  env.lookStyle = 'monumental'
  env.sunAzimuthDeg = 222
  env.sunElevationDeg = 26
  env.landscape = { ...env.landscape!, horizon: 'mountains', reliefStrength: 1.31 }
  env.sky = {
    cloudShape: 'wispy', horizonMist: { nearMm: 52500, farMm: 197000, color: '#ffdbb6', opacity: .88 },
    lowClouds: [{ baseElevationMm: 3200, thicknessMm: 4400, scaleMm: 13400, coverage: .29, opacity: .11, seed: 402 },
      { baseElevationMm: 41200, thicknessMm: 3300, scaleMm: 22400, coverage: .28, opacity: .235, seed: 137 }]
  }
  env.visuals3D = {
    color: { contrast: 99, saturation: 97, glow: 14, exposure: 114 },
    light: { lamps: 152, fill: 108, minute: 953, azimuth: 127, elevation: -4 }, air: { clouds: 21 }
  }
  await valley(w)
  w.pose('01 远望 · 千仞云阙', [43.45, 83.2, 2.6], [54.16, 28, 17.68], 59)
  w.pose('02 门前 · 长明关', [54.1, 42.4, 1.96], [58.4, 24.4, 11.39], 74, [54.1, 42.4, base])
  await lowGate(w)
  const kit = await carpentry(w)
  galleries(w, kit)
  skyline(w, kit)
  return w.doc
}
