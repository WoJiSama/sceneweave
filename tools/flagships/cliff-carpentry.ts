// Original, reusable timber and masonry fittings. Like imported workshop props
// each piece has its own footprint, material and editable transform.
import * as THREE from 'three'
import { Detail } from './details.js'
import type { Layout } from './layout.js'

const wood = '#552a21', lacquer = '#933c23', brass = '#d59447'
const tile = '#294244', ridge = '#48706a', light = '#ffc468/1.32'
type Vec = [number, number, number]

export const sawnTimber = { roughness: .85, variation: .14, endGrain: .11 }
const lacqueredTimber = { roughness: .58, variation: .09, endGrain: .08 }
export const cutStone = { roughness: .94, variation: .16 }
export const wornMetal = { roughness: .55, variation: .11 }
const timberFittings = { [wood]: sawnTimber, [lacquer]: lacqueredTimber, [brass]: wornMetal }

// A hipped tiled roof with a concave pitch, kicked corners and a dark soffit.
function eave(width: number, depth: number, height: number) {
  const roof = new Detail()
  const strips = 12
  for (let side = 0; side < 4; side++) {
    const corner = (i: number, j: number): Vec => {
      const s = i / strips * 2 - 1, t = j / 4
      const x = width * .5 - depth * .5 * t, z = depth * .5 * (1 - t)
      const lift = .24 + height * (t ** 1.7 + .28 * (1 - t) * Math.abs(s) ** 3)
      switch (side) {
        case 0: return [s * x, lift, z]
        case 1: return [x, lift, -s * z]
        case 2: return [-s * x, lift, -z]
        default: return [-x, lift, s * z]
      }
    }
    const positions: number[] = []
    for (let i = 0; i < strips; i++) {
      const a = corner(i, 0), b = corner(i + 1, 0)
      roof.beam(lacquer, [a[0], a[1] - .17, a[2]], [b[0], b[1] - .17, b[2]], .126)
      roof.beam(brass, [a[0], a[1] - .05, a[2]], [b[0], b[1] - .05, b[2]], .045)
      for (let j = 0; j < 4; j++) {
        const a = corner(i, j), b = corner(i + 1, j), c = corner(i, j + 1), d = corner(i + 1, j + 1)
        positions.push(...a, ...b, ...d, ...a, ...d, ...b)
        if (j !== 3 || side % 2 === 0) positions.push(...a, ...d, ...c, ...a, ...c, ...d)
        if (!i) roof.beam(ridge, a, c, .108)
        else if (!(side % 2) && i % 2 === 0) roof.beam(ridge, a, c, .034, .026, 4)
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    g.computeVertexNormals()
    roof.part(tile, g, [0, 0, 0])
  }
  const tip = (width - depth) * .5
  roof.beam(tile, [-tip, height + .27, 0], [tip, height + .27, 0], .17)
  for (const s of [-1, 1]) {
    roof.beam(ridge, [s * tip, height + .27, 0], [s * (tip + .46), height + .61, 0], .17, .105)
    roof.beam(brass, [s * (tip + .46), height + .59, 0], [s * (tip + .49), height + .82, 0], .1, .027)
  }
  return roof
}

export async function carpentry(w: Layout) {
  const canopy = await eave(10.1, 5.9, 1.63).embed(w, 'hip-eave', '青瓦挑檐')
  const dormer = await eave(7.8, 5.6, 2.33).embed(w, 'hall-roof', '翘角重檐')
  const skirt = await eave(10.5, 8.3, 1.05).embed(w, 'lower-eave', '楼腰飞檐')
  const front = new Detail()
  for (const x of [-3.85, -1.62, 1.62, 3.85]) {
    front.beam(lacquer, [x, 0, 0], [x, 3.6, 0], .166, .135, 8)
    front.beam('#b69976', [x, 0, 0], [x, .41, 0], .255, .2, 8)
    front.box(wood, [1.04, .18, .8], [x, 3.23, 0])
    front.box(brass, [.52, .17, .52], [x, 3.04, 0])
    front.box(lacquer, [.76, .19, 1.36], [x, 3.39, 0])
    const tx = x + Math.sign(x) * .39
    front.beam(wood, [tx, 2.48, .61], [tx, 3.38, .61], .029)
    front.part(light, new THREE.SphereGeometry(.215, 8, 5).scale(1, 1.62, 1), [tx, 2.71, .61])
    for (const h of [2.37, 3.03]) front.box(lacquer, [.29, .064, .29], [tx, h, .61])
  }
  front.box(wood, [9.56, .33, .47], [0, 3.63, 0])
  front.box(brass, [9.64, .064, .52], [0, 3.76, 0])
  const colonnade = await front.embed(w, 'red-colonnade', '斗拱灯廊')
  const frame = new Detail({ ...timberFittings, '#73513e': cutStone })
  // Two seated feet are let into the cliff; the forward ends carry a timber deck.
  for (const x of [-1.54, 1.54]) {
    frame.box('#73513e', [.85, .85, 2.1], [x, .425, -3.19])
    frame.beam(wood, [x, .31, -2.9], [x, 6.4, 2.66], .26, .19, 8)
    frame.beam(wood, [x, 2.1, -3.9], [x, 6.35, 1.07], .174, .17, 8)
    frame.box(lacquer, [.43, .55, 7.65], [x, 6.45, -.22])
    frame.box(wood, [.48, .68, .5], [x, 6.42, 3.51])
    frame.box(brass, [.24, .24, .02], [x, 6.42, 3.77])
  }
  frame.box(wood, [4.18, .39, .325], [0, 6.05, 2.45])
  frame.beam(lacquer, [-1.54, 3.53, .05], [1.54, 6.04, 2.4], .091)
  frame.beam(lacquer, [1.54, 3.53, .05], [-1.54, 6.04, 2.4], .091)
  const corbel = await frame.embed(w, 'cantilever', '入岩悬臂撑架')
  const rail = new Detail(timberFittings)
  for (let i = 0; i <= 8; i++) {
    const x = 4 * (i / 8 - .5)
    rail.box(i % 4 ? wood : lacquer, [.105, .96, .105], [x, .48, 0])
    if (i % 4 === 0) rail.box(brass, [.17, .12, .17], [x, 1, 0])
  }
  for (const h of [.23, .85]) rail.box(lacquer, [4.11, .13, .16], [0, h, 0])
  const railBay = await rail.embed(w, 'gallery-balustrade', '木格栏板')
  return { canopy, dormer, skirt, colonnade, corbel, railBay }
}
