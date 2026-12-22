import * as THREE from 'three'
import { Detail } from './details.js'
import { Layout } from './layout.js'

// A carved granite coping over the existing stone quay. The walkable top
// and both waterlines still come from the editable terrain underneath.
export async function quay(w: Layout) {
  const edge = new Detail()
  const granite = '#626471', iron = '#392d2b', copper = '#b7824d'
  for (let i = 0; i < 22; i++) {
    const z = 1.8 * (i - 10.5)
    edge.box(i % 3 ? granite : '#535862', [.79, 1.03, 1.78], [0, .515, z])
    edge.box(granite, [.92, .22, 1.78], [0, 1.14, z])
    if (i % 4 !== 1) continue
    edge.beam(iron, [0, 1.25, z], [0, 1.75, z], .15, .12, 8)
    edge.beam(copper, [0, 1.68, z], [0, 1.78, z], .19, .19, 8)
    edge.part(iron, new THREE.TorusGeometry(.24, .042, 6, 14).rotateY(Math.PI / 2), [.42, .72, z])
  }
  const end = new Detail()
  for (let i = -2; i <= 2; i++) {
    end.box(granite, [1.71, 1.04, .78], [1.74 * i, .52, 0])
    end.box('#727178', [1.71, .19, .89], [1.74 * i, 1.135, 0])
    end.part(iron, new THREE.TorusGeometry(.22, .049, 6, 14), [1.74 * i, .65, .47])
    end.box(iron, [.17, .18, .24], [1.74 * i, .89, .44])
  }
  const coping = await edge.embed(w, 'quay-side', '系缆石堤')
  const head = await end.embed(w, 'quay-end', '铁环堤首')
  coping(56.15, 50.82, 1, { elevationMm: -1050 })
  head(52.22, 70.85, 1, { elevationMm: -1050 })
}

// A clinker-built harbour cutter. Each boat, sail and fittings make up one
// reusable scenery prop, anchored to the datum of the sea.
export async function cutter(w: Layout) {
  const boat = new Detail()
  const stations = [-3.65, -3, -2, -1, 0, 1, 2, 3, 3.92]
  const beam = (x: number) => 1.2 * Math.max(.02, 1 - ((x + .15) / 3.87) ** 2)
  const oak = '#8c5839', dark = '#402e2d', hull = '#583839', brass = '#da9553'
  for (let k = 1; k < stations.length; k++) {
    const a = stations[k - 1], b = stations[k], dx = b - a
    for (const side of [-1, 1]) for (let i = 0; i < 6; i++) {
      const point = (x: number) => [x, .11 + i * .18 + .33 * (x / 3.86) ** 4, side * beam(x) * (.64 + i * .076)] as [number, number, number]
      boat.beam([dark, hull, oak, hull, '#254552', brass][i], point(a), point(b), .115)
    }
    boat.box(dark, [dx, .23, Math.max(.14, beam((a + b) / 2) * 1.67)], [(a + b) / 2, .28, 0])
  }
  for (const x of [-2.24, -1.12, 1.12, 2.24]) boat.box(oak, [.34, .13, beam(x) * 1.82], [x, .76, 0])
  boat.beam(dark, [.3, .35, 0], [.3, 7.31, 0], .11, .045)
  boat.beam(oak, [-2.78, 5.62, 0], [.46, 6.94, 0], .05)
  boat.beam(oak, [-2.66, 1.44, 0], [.42, 1.55, 0], .061)
  for (const x of [-3.4, 3.6]) boat.beam('#736456', [x, 1.24, 0], [.3, 6.95, 0], .018)
  function fabric(color: string, fn: (u: number, v: number) => [number, number, number], n: number) {
    const vertices: number[] = []
    for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) {
      const p = fn(i / n, j / 3), q = fn((i + 1) / n, j / 3), r = fn((i + 1) / n, (j + 1) / 3), s = fn(i / n, (j + 1) / 3)
      if (q.some((v, i) => v !== r[i])) vertices.push(...p, ...q, ...r, ...r, ...q, ...p)
      if (r.some((v, i) => v !== s[i])) vertices.push(...p, ...r, ...s, ...s, ...r, ...p)
    }
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
    geom.computeVertexNormals()
    boat.part(color, geom, [0, 0, 0])
  }
  const sail = (u: number, v: number): [number, number, number] => {
    const belly = Math.sin(Math.PI * v)
    return [.24 - (1 - u) * (2.77 + .34 * belly + .22 * v), 1.54 + v * (4.1 + 1.16 * u),
      Math.sin(Math.PI * u) * (.18 + .34 * belly) - .09 * (1 - u)]
  }
  fabric('#d3ad7f', sail, 9)
  for (let i = 1; i < 5; i++) {
    const u = i / 5
    for (let j = 0; j < 3; j++) boat.beam('#b69775', sail(u, j / 3), sail(u, (j + 1) / 3), .016)
  }
  fabric('#b69775', (u, v) => [.55 + 2.72 * (1 - v) * u, 1.61 + 4.86 * v, .24 * (1 - v) * Math.sin(u * Math.PI)], 6)
  fabric('#95342a', (u, v) => [.32 - u * 1.5, 6.96 + v * .34 * (1 - u) + Math.sin(7 * u) * .078, Math.sin(6 * u) * .15], 6)
  boat.beam(dark, [-2.29, .8, .82], [-2.29, 1.52, .82], .04)
  boat.part('#ff9c38/2.3', new THREE.OctahedronGeometry(.18), [-2.29, 1.62, .82])
  return boat.embed(w, 'fishing-cutter', '双帆渔船')
}

// A ring chandelier and a small painted shingle, reusable as ordinary props.
async function fittings(w: Layout) {
  const ring = new Detail()
  const bronze = '#865233'
  ring.part(bronze, new THREE.TorusGeometry(.78, .055, 6, 24).rotateX(Math.PI / 2), [0, .07, 0])
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4, x = Math.cos(a) * .78, z = Math.sin(a) * .78
    ring.beam(bronze, [x, .07, z], [0, .85, 0], .017)
    ring.beam('#e5bb77', [x, .08, z], [x, .29, z], .043)
    ring.part('#ffd16c/2.67', new THREE.OctahedronGeometry(.055).scale(1, 1.8, 1), [x, .4, z])
  }
  ring.beam(bronze, [0, .43, 0], [0, 1.07, 0], .041)
  ring.beam('#ffca65/1.37', [0, .12, 0], [0, .48, 0], .21, .16, 8)
  const sign = new Detail()
  sign.beam('#422f27', [0, 0, 0], [0, 1.23, 0], .092)
  sign.box(bronze, [1.51, .19, .17], [.49, 1.19, 0])
  sign.box('#5d2921', [1.04, .85, .14], [.57, .55, 0])
  for (const x of [.21, .93]) sign.beam('#382a2a', [x, .97, 0], [x, 1.17, 0], .025)
  for (const h of [.16, .95]) sign.box('#d8943b', [1.06, .062, .19], [.57, h, 0])
  for (const z of [-.08, .08]) {
    sign.box('#ecaa5d', [.33, .4, .044], [.51, .52, z], .15)
    sign.box('#fff2bc', [.4, .115, .07], [.48, .72, z], .15)
    sign.part('#efbd64', new THREE.TorusGeometry(.11, .028, 5, 12), [.71, .53, z])
  }
  return {
    chandelier: await ring.embed(w, 'brass-ring', '铜环吊灯'),
    board: await sign.embed(w, 'ember-sign', '酒馆铜招牌'),
  }
}

export async function inn(w: Layout) {
  const level = .68, upper = 4.18
  const spec = { level, step: 3.5, floor: 'wood-floor', style: 'timber-cabin', roof: { style: 'none' }, windows: false } as const
  const tap = w.house('余烬酒馆', 31, 55, 10, 10, { ...spec, door: 1, landmark: true })
  w.open(tap, 2, .5, 'door', 1.6, 'double')
  for (const f of [.19, .8]) {
    w.open(tap, 1, f, 'window', 1.25, 'mullion')
    w.open(tap, 2, f, 'window', 1.45, 'mullion')
  }
  const galley = w.house('炉房', 23, 55, 6, 10, { ...spec, door: 1 })
  w.open(galley, 2, .5, 'window', 1.25, 'mullion')
  w.open(galley, 3, .34, 'window', 1.15, 'mullion')
  const pub = { roomId: tap.id, elevationMm: 680 }
  const kitchen = { roomId: galley.id, elevationMm: 680 }
  const { chandelier, board } = await fittings(w)
  chandelier(31.45, 55.5, 1, { ...pub, elevationMm: 3110 })
  board(36.58, 56.42, 1.26, { elevationMm: 2140 })
  for (const x of [29.3, 33.7]) for (const y of [53.25, 57.5]) {
    w.prop('trestle-table', x, y, [2.45, .95, .7], pub)
    w.prop('tableware', x + .4, y, [.47, .32, .33], { ...pub, elevationMm: 1380 })
    w.prop('candle-cluster', x - .32, y, [.26, .25, .38], { ...pub, elevationMm: 1380 })
    for (const s of [-1, 1]) w.prop('wooden-bench', x, y + s * .93, [1.96, .46, .38], pub)
  }
  for (const y of [51.35, 58.52]) {
    w.prop('counter-kitchen', 26.88, y, [2.32, 1.1, 1.04], { ...pub, rotationDeg: 90 })
    for (const side of [-1, 1]) w.prop('stool', 27.55, y + .51 * side, [.42, .42, .64], pub)
  }
  w.prop('stove-masonry', 30.92, 50.93, [2.41, 1.53, 2.65], pub)
  for (const x of [32.6, 35.14]) w.prop('barrel', x, 50.62, [.86, .86, 1.1], pub)
  w.prop('notice-board', 27.79, 50.33, [1.68, .46, 2.05], pub)
  w.prop('wooden-bench', 34.5, 59.37, [1.87, .51, .53], pub)
  w.prop('stove-masonry', 21.55, 51.16, [2.45, 1.8, 2.65], kitchen)
  w.prop('counter-kitchen', 21.31, 54.67, [3.24, .84, 1.1], { ...kitchen, rotationDeg: 90 })
  w.prop('trestle-table', 23.55, 53.9, [2.13, .87, .95], { ...kitchen, rotationDeg: 90 })
  for (let i = 0; i < 3; i++) w.prop('barrel', 20.9 + i * 1.13, 59.12, [.89, .89, 1.1], kitchen)
  w.prop('cauldron', 23.78, 51.24, [1.18, 1.18, 1.06], kitchen)
  w.prop('open-cask', 21.74, 57.6, [1, 1, .89], kitchen)
  w.prop('crate', 23, 57.42, [1.2, .95, 1], { ...kitchen, modelVariant: 1 })
  w.light(31.45, 55.5, 3.08, 8, 4.4)
  w.light(22.8, 54, 2.82, 5.64, 4.6)
  const level2 = w.layer('guest-rooms', '余烬酒馆 · 二楼客房', upper)
  const roof = { style: 'gable', material: 'slate', pitchDeg: 40, ridgeAxis: 'x', hasChimney: true } as const
  const spec2 = { level: upper, step: 3.1, style: 'plaster-timber', floor: 'wood-floor', roof, windows: false } as const
  const landing = w.house('楼上会客厅', 34, 55, 4, 10, { ...spec2, door: 0 })
  w.open(landing, 1, .25, 'window', 1.3, 'mullion')
  w.open(landing, 1, .75, 'window', 1.3, 'mullion')
  w.open(landing, 2, .5, 'window', 1.44, 'mullion')
  const passage = w.house('客舍走廊', 26, 55, 12, 2, { ...spec2, door: 1 })
  w.prop('wooden-bench', 33.83, 58.65, [2, .54, .55], { roomId: landing.id })
  w.prop('watch-table', 34.91, 55.08, [1.33, .77, .91], { rotationDeg: 90, roomId: landing.id })
  for (const side of [-1, 1]) for (let k = 0; k < 2; k++) {
    const x = 23 + 6 * k, y = 55 + 3 * side
    const guest = w.house(['北斗间', '望潮间', '晚钟间', '南风间'][k + (side + 1)], x, y, 6, 4, { ...spec2, door: side === 1 ? 0 : 2 })
    w.open(guest, side === 1 ? 2 : 0, .5, 'window', 1.5, 'mullion')
    const roomId = guest.id
    w.prop('bed', x - 1.9, y + .27 * side, [1.38, 2.26, 1.12], { roomId, rotationDeg: side > 0 ? 180 : 0 })
    w.prop('watch-table', x + 1.97, y, [1.31, .64, .83], { roomId, rotationDeg: 90 })
    w.prop('lantern', x + 1.98, y, [.34, .34, .56], { roomId, elevationMm: 5010 })
    w.prop('stool', x + 1.14, y, [.47, .47, .55], { roomId })
    w.prop('crate', x - 1.86, y - 1.33 * side, [1.38, .47, .67], { roomId, modelVariant: 0 })
  }
  w.prop('lantern', 20.45, 55, [.4, .4, .6], { roomId: passage.id })
  w.light(30, 55, 6.24, 6, 5.4)
  w.floor = w.base
  w.open(tap, 0, .74, 'door', 1.43, 'single')
  w.stairs([[33.27, 49.03], [26.58, 49.03]], 1.8, level, upper)
  w.floor = level2
  w.path('bridge', [[26.58, 49.03], [26.1, 47.09], [34, 47.09], [34, 50.2]], 1.58, { bridgeProfile: 'jetty', railing: false })
  w.floor = w.base
  w.prop('notice-board', 37.46, 58.33, [1.74, .54, 2.1], { rotationDeg: 30 })
  w.prop('street-lamp', 37.8, 56.37, [.62, .62, 3.12])
}
