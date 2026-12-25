import * as THREE from 'three'
import { measureFluidCenterlineMm, type EscarpmentV2 } from '@sceneweave/core'
import { naturalNoise } from '@sceneweave/terrain'
import { Layout, mm, pt, rect, smooth, type XY } from './layout.js'
import { archivolt, Detail, tile } from './details.js'
import { cutStone, sawnTimber, wornMetal } from './cliff-carpentry.js'
import { cutter, inn, quay } from './harbour.js'

const ironstone = ['#475467', '#5c6470', '#837c74']
const paving = { material: 'path-cobble' as const }
const stairs: XY[] = [[28, 47], [13, 47], [13, 39], [26, 39], [26, 34], [15, 34], [15, 28.2], [21, 28.2], [21, 21.25]]
const landings = [.68, 6.22, 10.7, 15.54, 19.4, 24, 28.3, 31.25, 32]

// Fit the weathered spur up to each flight. The road crosses the real
// topography at both ends, including the last bend into the high ground.
function stairBed(x: number, y: number, rock: number) {
  if (x < 8 || x > 33 || y < 18 || y > 52) return rock
  let result = rock, nearest = 5
  for (let k = 1; k < stairs.length; k++) {
    const [x0, y0] = stairs[k - 1], [x1, y1] = stairs[k]
    const dx = x1 - x0, dy = y1 - y0
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)))
    const d = Math.hypot(x - x0 - t * dx, y - y0 - t * dy)
    if (d >= nearest) continue
    nearest = d
    const level = landings[k - 1] + t * (landings[k] - landings[k - 1])
    result = rock + (level - .47 - rock) * smooth(4.18, 1.57, d)
  }
  return result
}

// The pier sits just above tide level. The northern rock, the submerged
// seabed and the winding shore all belong to one continuous editable floor.
function bay(w: Layout) {
  w.doc.terrainAreas[0].material = 'ground-rock'
  // Keep the whole bay within one basalt colour field. The common rock
  // material supplies the fractures, including those above the side cave.
  const stone = tile(w, 'basalt', 112000, (u, v) => {
    const x = u * 112, h = v * 112
    const column = naturalNoise((x + .12 * h) / 5.4, h / 14, 301) - .5
    const shade = 24 * column + 12 * (naturalNoise(x / 12, (h - .07 * x) / 3.8, 719) - .5)
    return [94 + shade, 99 + shade, 110 + shade - 6 * column]
  })
  w.doc.terrainAreas[0].surfaceAssetRef = stone
  const guide: XY[] = [[28, 25.5], [38.5, 23.4], [47, 23.9], [57, 23.9],
    [67.5, 23.2], [77.5, 24.8], [86.5, 24.9], [96, 22.8], [104, 22.8]]
  const guideMm = guide.map(pt)
  const chain = measureFluidCenterlineMm(guideMm)
  const distances = [...chain.map(edge => edge.distanceMm), chain.at(-1)!.distanceMm + chain.at(-1)!.lengthMm]
  const crests = [32, 32, 32, 32, 32.6, 30.5, 31.7, 29.9, 29]
  const offsets = [-6.4, -1.15, 0, 0, -.45, .95, 1.5, -.8, -.5]
  const recesses = [0, .32, 0, 0, .57, .96, .65, .3, 0]
  const cliff: EscarpmentV2 = {
    id: 'main-sea-cliff', floorId: w.base.id, visibility: 'public', highSide: 'left',
    guideMm, seed: 301, surfaceAssetRef: stone,
    stations: distances.map((d, i) => ({
      distanceMm: Math.round(d), bottomElevationMm: mm(.68), topElevationMm: mm(crests[i]),
      overhangMm: mm(offsets[i]), recessMm: mm(recesses[i]),
    })),
  }
  w.doc.escarpments = [cliff]
  w.doc.relations = { enabled: false, spatialVersion: 2 }

  // Keep the original mountain editable underneath the loft. The western
  // stair spur and the harbor remain separate, low-frequency heightfields.
  w.relief((x, y) => {
    const i = Math.max(0, Math.min(guide.length - 2, guide.findLastIndex(([u]) => u <= x)))
    const t = Math.max(0, Math.min(1, (x - guide[i][0]) / (guide[i + 1][0] - guide[i][0])))
    const rim = guide[i][1] + (guide[i + 1][1] - guide[i][1]) * t
    const crest = crests[i] + (crests[i + 1] - crests[i]) * t
    const rake = offsets[i] + (offsets[i + 1] - offsets[i]) * t
    const beach = .68 - 4.98 * smooth(28, 36, y) + .45 * Math.cos(x * .43 + y * .12) * smooth(29, 39, y)
    const ridge = crest + smooth(9, 0, y) * 1.4 * Math.cos((x - 18) * .09)
    const base = beach + (ridge - beach) * smooth(rim, rim + Math.min(0, rake) - 2.5, y)
    const breakwater = Math.max(
      Math.min(4.4 - Math.abs(x - 52), 71 - y, y - 24),
      Math.min(x - 16.5, 44 - x, 63 - y, y - 46.5),
      Math.min(x - 41, 53 - x, 58 - y, y - 52),
      Math.min(x - 19, 54 - x, 71 - y, y - 66),
      Math.min(x - 22, 32 - x, 69 - y, y - 59),
      Math.min(x - 71, 89 - x, 40 - y, y - 25),
      Math.min(x - 33, 76 - x, 31.5 - y, y - 25))
    const quay = smooth(-1.58, .06, breakwater) * smooth(rim - .2, rim + .42, y)
    const spur = smooth(5.5, 13, x) * smooth(32, 23.45, x) * smooth(50, 44, y) * smooth(11, 24, y)
    const back = .68 + 31.3 * smooth(48.6, 18, y)
    return stairBed(x, y, Math.max(base + (.68 - base) * quay, base + (back - base) * spur))
  })
  for (const points of [rect(17, 47, 26.5, 15.7), rect(19.4, 66.5, 36.5, 4), rect(22, 61.8, 9, 5.15), rect(42, 52, 7.5, 6),
  rect(48, 26.8, 8, 43), rect(32.5, 26.4, 44, 5.1), rect(71, 28.4, 17, 11.12)]) {
    w.area('stone-floor', points, { townSurface: true, elevationMm: 680 })
  }
  w.path('road', [[52, 68.5], [52, 28]], 4, paving)
  w.path('road', [[21, 68.5], [46, 68.5], [52, 68.5]], 2.1, paving)
  w.path('road', [[36.3, 55], [49, 55]], 2.1, paving)
  for (const x of [22, 41]) {
    w.path('bridge', [[x, 69], [x, 78 + x % 3]], 1.58, { elevationMm: 675, bridgeProfile: 'jetty' })
    w.prop('barrel', x + 1.6, 69.5, [.74, .74, 1.08])
    // Closed cargo trunks hold the lanterns. Keep the sorting bins open.
    w.prop('crate', x - 1, 67.45, [1, .85, .98], { modelVariant: 0 })
    w.prop('lantern', x - 1, 67.45, [.38, .38, .64], { elevationMm: 980 })
  }
  w.path('bridge', [[68, 30], [73, 37]], 1.84, { bridgeProfile: 'jetty', elevationMm: 680 })
  for (const [x, y, size] of [[35, 64, 1.7], [19, 62, 2.2], [7, 32, 6], [7.2, 42, 5], [92, 34, 5.8], [86, 37, 2.8], [72, 34, 2.4],
  [96, 30, 7], [42, 50, 1.8], [49, 62, 1.3], [8, 25.7, 5.2], [75, 42, 3.8]]) w.rocks(x, y, size)
  for (const x of [49.2, 54.8]) for (const y of [33, 59]) {
    w.prop('stone-altar', x, y, [.69, .66, .88])
    w.prop('brazier', x, y, [.72, .72, .92], { elevationMm: 880 })
  }
  for (const [x, y] of [[42, 67.5], [26, 62], [54.12, 69.55]]) w.prop('street-lamp', x, y, [.65, .64, 3])
  for (const [x, y] of [[37.76, 51.2], [39.4, 60.5], [28.3, 65]]) {
    w.prop('crate', x, y, [1.36, 1.15, .97], { rotationDeg: 9, modelVariant: 1 })
    w.prop('barrel', x + 1.27, y, [.86, .86, 1.22])
    w.prop('grain-sack', x - .25, y + 1.3, [.8, .74, .73])
  }
  w.prop('handcart', 40.3, 57.6, [1.6, 2.45, 1.56], { rotationDeg: 64 })
}

// The relief belongs to the two bronze leaves. Only the recessed opening
// behind them emits light, so the studs, hoops and carved waves catch it
// indirectly and retain depth when approached from the quay.
async function bronzeGate(w: Layout) {
  const bronze = '#985f32', iron = '#533928', gold = '#d39b50', oak = '#62371e'
  const door = new Detail({ [bronze]: wornMetal, [iron]: { ...wornMetal, roughness: .67 }, [gold]: wornMetal, [oak]: sawnTimber })
  const glow = '#ffca70/1.42'
  const fan = new THREE.Shape()
  fan.absarc(0, 0, 6.65, 0, Math.PI, false)
  fan.closePath()
  door.part(glow, new THREE.ExtrudeGeometry(fan, { depth: .14, bevelEnabled: false }), [0, 12.94, -.8])
  door.box(glow, [2.64, 13, .15], [0, 6.5, -.74])
  for (const s of [-1, 1]) {
    const x = s * 4.12
    door.box(iron, [5.88, 12.8, .64], [x, 6.4, 0])
    for (let i = -3; i <= 3; i++) door.box(oak, [.72, 12.36, .15], [x + i * .75, 6.39, .37])
    for (const edge of [-1, 1]) {
      const u = x + edge * 2.71
      door.box(bronze, [.48, 12.9, .38], [u, 6.45, .45])
      door.box(gold, [.07, 12.6, .09], [u + edge * .17, 6.45, .66])
      for (let k = 0; k < 10; k++) door.part(gold, new THREE.DodecahedronGeometry(.093), [u, 1.1 + k * 1.15, .66])
    }
    for (const h of [.41, 2.53, 10.22, 12.52]) {
      door.box(bronze, [5.91, .51, .39], [x, h, .45])
      for (let k = -3; k <= 3; k++) door.part(gold, new THREE.OctahedronGeometry(.105), [x + k * .71, h, .69])
    }
    for (const h of [1.5, 11.33]) for (let k = -2; k <= 2; k++) {
      door.part(bronze, new THREE.TorusGeometry(.48, .085, 5, 12, Math.PI), [x + k * .96, h - .17, .53])
    }
    door.part(iron, new THREE.CylinderGeometry(1.97, 2.27, .41, 12).rotateX(Math.PI / 2), [x, 6.5, .57])
    for (const r of [.83, 1.82]) door.part(gold, new THREE.TorusGeometry(r, .105, 6, 24), [x, 6.5, .82])
    door.part(bronze, new THREE.DodecahedronGeometry(.74), [x, 6.5, .77])
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4
      door.box(bronze, [.5, .5, .13], [x + Math.cos(a) * 1.32, 6.5 + Math.sin(a) * 1.32, .83], a + Math.PI / 4)
    }
    door.part(gold, new THREE.TorusGeometry(.53, .09, 7, 18), [x, 5.79, 1.24])
  }
  door.box(iron, [14.36, .46, 1.22], [0, 13, 0])
  for (const r of [2.45, 4.83, 6.55]) door.part(bronze, new THREE.TorusGeometry(r, .25, 6, 26, Math.PI), [0, 13, .02])
  for (let k = 1; k < 8; k++) {
    const a = k * Math.PI / 8
    door.beam(iron, [Math.cos(a) * 2.4, 13 + Math.sin(a) * 2.4, 0], [Math.cos(a) * 6.7, 13 + Math.sin(a) * 6.7, 0], .14)
  }
  return door.embed(w, 'tide-gate', '潮纹铆钉铜门')
}

async function passage(w: Layout) {
  const cut = w.cave(rect(44, 6.2, 16, 26), .68, 13.1, 7.8, { cutColor: '#946b44', entranceFrame: 'none' })
  const spaceId = cut.id
  const arch = await archivolt(w, 'port-ring', 15.16, 12.44, 7.31, ironstone, '#ac7746',
    { ...Object.fromEntries(ironstone.map(color => [color, cutStone])), '#ac7746': wornMetal })
  const place = { spaceId, elevationMm: 680 }
  for (const y of [26.6, 18, 10.8]) arch(52, y, 1, place)
  w.area('path-cobble', rect(44.1, 6.32, 15.8, 20.7), { ...place, townSurface: true })
  for (const x of [45.8, 58.2]) {
    for (const y of [13.75, 23.6]) {
      w.prop('brazier', x, y, [1.6, 1.6, 2.67], place)
      w.light(x, y, 3.41, 8, 7, '#ffad48', spaceId)
    }
  }
  const doors = await bronzeGate(w)
  doors(52, 8, 1, { ...place, isDecoration: false })
  // Keep the emitters inside the passage, suspended from the stone keystones.
  for (const [y, h, power, ring] of [[10.5, 7.6, 28, 10.8], [13, 15.6, 24, 10.8], [19.5, 4, 11, 18], [25, 9, 13, 26.6]]) {
    w.light(52, y, h, 16, power, '#ffb65d', spaceId, [52, ring, .68 + 12.44 + 7.31])
  }
  // Slightly projecting courses pick up moonlight on the tower drums.
  const trim = new Detail()
  for (const level of [0, 8.92, 17.84, 21.38]) {
    for (const dy of [0, .29]) trim.part(dy ? '#a59376' : '#726d70',
      new THREE.TorusGeometry(3.51, dy ? .068 : .19, 5, 16).rotateX(Math.PI / 2), [0, level + dy, 0])
  }
  const courses = await trim.embed(w, 'tower-courses', '守潮楼叠涩腰线')
  for (const [x, y, r, storeys] of [[39.65, 28, 3.44, 6], [64.35, 28, 3.44, 6]] as const) {
    const tower = w.house('守潮楼', x, y, 2 * r, 2 * r, { radius: r, style: 'ruins-stone', storeys, level: .66, step: 4.46, roof: { style: 'battlement' } })
    w.open(tower, 3, .5, 'door', .98, 'gate')
    courses(x, y, 1, { roomId: tower.id, elevationMm: 4970 })
  }
  for (const x of [32.8, 70.7]) {
    const armoury = w.house('甲胄库', x, 28.15, 5.15, 4.65, {
      storeys: 4, level: .68, step: 3.55, style: 'ruins-stone', windows: false,
      tone: 'slate', doorStyle: 'double', roof: { style: 'battlement', material: 'stone' },
      profile: { facadeStyle: 'arched-stone', attachments: { ivy: 'light' } }
    })
    w.open(armoury, 2, .19, 'window', .75)
  }
  w.pose('03 穿行 · 海门长明', [50.7, 30.2, 2.34], [52, 10, 8.5], 76, [50.7, 30.2, .68], { spaceId })
}

function hiddenCove(w: Layout) {
  const cove = w.cave(rect(73.9, 11.8, 12, 19), .61, 4.65, 1.86, { entranceFrame: 'rock', cutColor: '#80746b' })
  const space = cove.id
  const guard = w.house('缆绳仓', 79.9, 17, 9, 7, { level: .61, step: 4.34, space, style: 'ruins-stone',
    roof: { style: 'none' }, windows: false, door: false })
  w.open(guard, 2, .23, 'door', 1.18, 'single')
  w.open(guard, 0, .5, 'door', 1.46, 'single', true)
  w.prop('crate', 77.5, 15.1, [1.55, 1.16, 1.54], { elevationMm: 610, roomId: guard.id, spaceId: space, modelVariant: 0 })
  w.prop('lantern', 77.5, 15.1, [.43, .4, .56], { elevationMm: 2150, roomId: guard.id, spaceId: space })
  w.prop('barrel', 83.1, 19.22, [.8, .8, 1.24], { elevationMm: 610, roomId: guard.id, spaceId: space })
  w.doc.privacyMasks.push({
    id: 'shroud', floorId: w.base.id, spaceId: space, polygonMm: rect(75.2, 11.98, 9.5, 1.39).map(pt),
    bottomElevationMm: 610, topElevationMm: 4890, preservePublicRooms: true
  })
  w.doc.notes.push({
    id: 'smudge', floorId: w.base.id, spaceId: space, visibility: 'gm', positionMm: pt([79.9, 14]),
    kind: 'clue', text: '数到第三次潮钟，压下缆绳架背后的铜铆钉。北墙暗门通往水下金库。'
  })
  const cellar = w.layer('under-port', '潮汐金库 · 主持人', -3.52)
  cellar.index = -1
  cellar.visibility = 'gm'
  const vault = w.cave(rect(74.7, 2.1, 10.4, 11.53), -3.52, 7.11, 1.43, { visibility: 'gm', entranceFrame: 'none' })
  const hidden = w.house('沉没的王家金库', 79.9, 5.55, 8.8, 5.74, { space: vault.id, style: 'ruins-stone', private: true, windows: false, roof: { style: 'none' } })
  const hoard = { roomId: hidden.id, spaceId: vault.id }
  for (const x of [76.9, 82.85]) for (const y of [4.1, 6.4]) {
    w.prop('crate', x, y, [1.23, 1.15, 1.25], { ...hoard, modelVariant: 0 })
    w.prop('burial-urn', x, y, [.67, .67, .91], { ...hoard, elevationMm: -2270 })
  }
  w.prop('stone-altar', 79.9, 4.74, [2.08, 1.45, 1.18], hoard)
  w.path('stairs', [[79.9, 8.5], [79.9, 13.57]], 1.56, { spaceId: vault.id, fromElevationMm: -3520, toElevationMm: 610, visibility: 'gm' })
  w.doc.notes.push({
    id: 'ledger', floorId: cellar.id, spaceId: vault.id, positionMm: pt([80, 5]), kind: 'clue',
    text: '浸水的航海账簿压在祭台底下，最后一行写着守夜人的名字。', visibility: 'gm'
  })
  w.floor = w.base
  // A pair of natural shoulders break the sightline into the warehouse.
  // The playable recess remains open beside the right-hand pier.
  for (const [x, y, width, h] of [[76.45, 26.4, 4.8, 5.4], [78.35, 26.7, 2.2, 3.4], [84.42, 25.9, 3.64, 4.8]]) {
    w.prop('boulder', x, y, [width, 3.3, h], { spaceId: space, elevationMm: 610, tint: '#95979f' })
  }
  w.prop('crate', 80.8, 21.29, [1.07, 1, 1.14], { spaceId: space, elevationMm: 610, modelVariant: 0 })
  w.prop('lantern', 80.8, 21.29, [.46, .46, .62], { spaceId: space, elevationMm: 1750 })
  w.light(80.8, 21.29, 2.22, 4.72, 1.8, '#ffaf78', space)
}

function citadel(w: Layout) {
  w.layer('crown', '雾岭 · 守夜堡', 32, 'none', w.base)
  for (const [x, y, r, storeys, roof] of [[51, 7.6, 4.07, 5, 'spire'], [37.5, 11, 3.55, 4, 'spire'], [67.45, 9, 3.75, 4, 'battlement']] as const) {
    const room = w.house('夜巡钟楼', x, y, r * 2, r * 2, {
      radius: r, storeys, step: x === 51 ? 3.64 : 3.35, style: 'ruins-stone',
      roof: { style: roof, material: 'slate', pitchDeg: 61 }, profile: { attachments: { towerPennant: x === 51 } }
    })
    w.open(room, 3, .5, 'door', .92, 'archway')
  }
  for (const [i, [x, y, width, depth, storeys]] of ([[51.5, 16.2, 16, 6.9, 2], [36.5, 19, 7, 5, 2], [64.6, 17.3, 8, 6.5, 2]] as const).entries()) {
    const keep = w.house(['议事厅', '传令所', '瞭望台'][i], x, y, width, depth, {
      storeys, step: i ? 3.1 : 3.82, tone: 'slate', style: 'ruins-stone', windows: false, doorStyle: 'double',
      roof: { style: i % 2 ? 'battlement' : 'hip', material: 'slate' },
      profile: { facadeStyle: 'arched-stone', windowSpacingMm: [2100, 1710, 2600][i],
        attachments: { chimney: i !== 1, chimneyStyle: 'stone', ivy: 'light' } }
    })
    for (const side of [.19, .81]) w.open(keep, 2, side, 'window', .97)
  }
  for (const [x, y, h] of [[18, 12, 6], [22, 15, 5], [27, 6, 6], [30, 9, 4], [72, 8, 7], [71, 17, 6], [83, 12, 5], [12, 6, 5], [88, 6, 5]]) w.tree(x, y, h, 'pine-tree')
  w.path('road', [[13, 16], [22, 19], [28, 21], [41, 20.6], [51, 20.8], [69, 21], [72, 14], [82, 13]], 2, paving)
  w.pose('04 仰望 · 守夜人的钟楼', [32.3, 14.65, 33.68], [38.4, 10, 44.4], 72, [32.3, 14.65, 32])
}

export default async function compose(id: string, title: string) {
  const w = new Layout(id, title, 'fantasy-medieval', 'grim', 104, 88, '霜港 · 海门', 59351)
  const env = w.doc.environment
  env.lookStyle = 'monumental'
  env.timeOfDay = 'night'
  env.sunAzimuthDeg = 222
  env.sunElevationDeg = 35
  env.visuals3D = {
    color: { exposure: 108, contrast: 106, saturation: 103, glow: 31, warmth: -7 },
    light: { lamps: 125, fill: 113, sun: 142 }, air: { haze: 60, mist: 17, clouds: 16 }
  }
  env.globalWaterLevelMm = 0
  env.underwater = { shallowColor: '#294771', deepColor: '#0f2048', caustics: .12, visibilityMm: 21600, waveStrength: .82 }
  env.sky = {
    sunVisible: false, stars: .54, cloudShape: 'layered',
    moon: { visible: true, angularDiameterDeg: 6.1, azimuthDeg: 16.3, elevationDeg: 28.6, color: '#fff4cb' },
    horizonMist: { nearMm: 43000, farMm: 161000, color: '#788da8', opacity: .88 },
    lowClouds: [{ baseElevationMm: 26800, thicknessMm: 4900, scaleMm: 13600, coverage: .53, opacity: .6, seed: 222 },
    { baseElevationMm: 430, thicknessMm: 2900, scaleMm: 14300, coverage: .31, opacity: .42, seed: 829 }]
  }
  env.landscape = { ...env.landscape!, horizon: 'ocean', reliefStrength: 1.12 }
  bay(w)
  await quay(w)
  await inn(w)
  const boat = await cutter(w)
  for (const [x, y, s, deg] of [[24, 73, .97, 89], [38.1, 72.12, .86, 113], [73.2, 61, .76, 166], [86, 47.3, .72, 131]]) {
    // Keep the hull at the waterline, independent of changes to the seabed.
    boat(x, y, s, { rotationDeg: deg, waterDraftMm: 180, elevationMm: (env.globalWaterLevelMm ?? 0) - 180 })
  }
  w.pose('01 远望 · 夜潮入港', [64.2, 85.4, 5.15], [51.72, 19.1, 15.8], 61)
  w.pose('02 余烬 · 归港夜客', [35.2, 55.17, 2.29], [26.35, 54.04, 2.15], 78, [35.2, 55.17, .68])
  await passage(w)
  hiddenCove(w)
  for (let k = 1; k < stairs.length; k++) {
    // Keep the previous landing clear of the next flight's second riser.
    const [x, y] = stairs[k - 1], [u, v] = stairs[k]
    const gap = k === 1 ? 0 : .8
    const start: XY = [x + gap * Math.sign(u - x), y + gap * Math.sign(v - y)]
    w.path('stairs', [start, stairs[k]], 2.19, {
      elevationMm: mm(landings[k - 1]), fromElevationMm: mm(landings[k - 1]),
      toElevationMm: mm(landings[k]), railing: true, surfaceAssetRef: w.doc.terrainAreas[0].surfaceAssetRef
    })
  }
  for (const [x, y, r] of [[7, 38, 5.49], [8.8, 36, 3.3], [10.2, 30.3, 4.26], [18.5, 30.7, 3.65], [21, 31.2, 2.69]]) w.rocks(x, y, r, 3, '#57656e')
  citadel(w)
  return w.doc
}
