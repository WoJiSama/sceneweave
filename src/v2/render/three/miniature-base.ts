import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { tokenBaseStyle } from '@sceneweave/core'
import type { TokenBaseProfile, TokenBaseStyle, TokenDesign } from '@sceneweave/core'
import { miniaturePaint } from './miniature-paint.js'
import type { MiniatureBaseFinish } from './miniature-finish.js'

type Point = [number, number]
const tau = Math.PI * 2
const fract = (n: number) => n - Math.floor(n)
const noise = (x: number, y: number) => fract(Math.sin(x * 27.19 + y * 61.73) * 43657.392)
const smooth = THREE.MathUtils.smoothstep

function surfacePattern(style: TokenBaseStyle) {
  const size = 256, pixels = new Uint8Array(size * size * 4)
  const hex = (color: string) => [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16))
  const base = hex(style.topColor), ink = hex(style.patternColor)
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (i + .5) / size, y = (j + .5) / size
    let relief = 1 + (noise(i, j) - .5) * .045, coverage = 0
    switch (style.pattern) {
      case 'paving': {
        const row = Math.floor(y * 4), u = x * 3 + (row % 2) * .5, v = y * 4
        const a = fract(u), b = fract(v), joint = Math.min(a, 1 - a, b, 1 - b)
        const chip = Math.sin(i * .91 + Math.cos(j * .38)) * .007
        coverage = 1 - smooth(joint + chip, .013, .033)
        relief += (noise(Math.floor(u) % 3, row) - .5) * .23 + (smooth(joint, .025, .065) - 1) * .19
        relief += .06 * Math.sin(tau * (4 * x + 3 * y)) * Math.cos(tau * (2 * x - 3 * y))
        break
      }
      case 'planks': {
        const row = Math.floor(y * 6), across = fract(y * 6), board = fract(x * 2 + (row % 3) / 3)
        const groove = Math.min(across, 1 - across, board * 1.9, (1 - board) * 1.9)
        const grain = Math.cos(across * 49 + .8 * Math.cos(x * tau * 3) + .6 * Math.sin(x * tau * 6 + row))
        const nail = Math.hypot(Math.min(Math.abs(board - .04), Math.abs(board - .96)), Math.min(Math.abs(across - .21), Math.abs(across - .79)))
        coverage = Math.max(1 - smooth(groove, .014, .03), .77 * (1 - smooth(nail, .013, .026)))
        relief += (noise(row, Math.floor(x * 2 + (row % 3) / 3) % 2) - .5) * .24 + grain * .055
        break
      }
      case 'runes': {
        const u = x - .5, v = y - .5, radius = Math.hypot(u, v)
        const angle = Math.atan2(u, v) / tau + .5
        const line = Math.min(Math.abs(radius - .435), Math.abs(radius - .395), Math.abs(radius - .315))
        const mark = Math.abs(fract(angle * 18 + .5) - .5)
        const cuts = smooth(radius, .404, .415) * (1 - smooth(radius, .425, .431)) * (1 - smooth(mark, .08, .13))
        const diamond = Math.abs(Math.abs(u) + Math.abs(v) - .256)
        const stars = smooth(radius, .333, .349) * (1 - smooth(radius, .374, .385))
          * (1 - smooth(Math.abs(fract(angle * 6 + .5) - .5), .03, .07))
        coverage = Math.max(1 - smooth(line, .004, .009), cuts, (1 - smooth(diamond, .003, .008)) * .73, stars * .87)
        relief += .09 * Math.sin(tau * (2 * x + y)) * Math.cos(tau * (x - 2 * y))
        break
      }
      case 'gravel': {
        const row = Math.floor(y * 17), u = x * 19 + (row % 2) * .5
        const cell = Math.floor(u) % 19, pebble = noise(cell, row)
        const chip = Math.hypot((fract(u) - .5 - (pebble - .5) * .26) * .95, fract(y * 17) - .5)
        coverage = (1 - smooth(chip, .15 + pebble * .18, .38 + pebble * .1)) * (.24 + .5 * pebble)
        relief += (pebble - .5) * .22 - .07 * Math.sin(tau * (x * 3 + 2 * y))
        break
      }
    }
    const index = (j * size + i) * 4
    for (let c = 0; c < 3; c++) pixels[index + c] = Math.min(255, Math.max(0, Math.round(THREE.MathUtils.lerp(base[c] * relief, ink[c], coverage))))
    pixels[index + 3] = 255
  }
  const texture = new THREE.DataTexture(pixels, size, size)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

function baseOutline(shape: TokenBaseProfile['shape']): Point[] {
  if (shape === 'square') return [[.94, 1], [1, .94], [1, -.94], [.94, -1], [-.94, -1], [-1, -.94], [-1, .94], [-.94, 1]]
  const sides = shape === 'hex' ? 6 : 80
  return Array.from({ length: sides }, (_, i) => [Math.sin(tau * i / sides), Math.cos(tau * i / sides)])
}

function meshGeometry(positions: number[], indices: number[]) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function baseFace(points: Point[], radius: number, y: number, repeat = 1, bearingDeg = 0, underside = false) {
  const angle = THREE.MathUtils.degToRad(bearingDeg), cos = Math.cos(angle), sin = Math.sin(angle)
  const positions = [0, y, 0], indices: number[] = [], uv = [.5, .5]
  for (const [i, [x, z]] of points.entries()) {
    positions.push(x * radius, y, z * radius)
    const current = i + 1, next = (i + 1) % points.length + 1
    indices.push(0, underside ? next : current, underside ? current : next)
    uv.push(.5 + (x * cos + z * sin) * .5 * repeat, .5 + (x * sin - z * cos) * .5 * repeat)
  }
  const geometry = meshGeometry(positions, indices)
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  return geometry
}

function baseWall(points: Point[], radius: number, bands: readonly [y: number, scale: number, material: number][]) {
  const positions: number[] = [], indices: number[] = []
  for (const [y, inset] of bands) for (const [x, z] of points) positions.push(x * radius * inset, y, z * radius * inset)
  const count = points.length
  for (let j = 0; j < bands.length - 1; j++) for (let i = 0; i < count; i++) {
    const a = j * count + i, b = j * count + (i + 1) % count
    indices.push(a, b, a + count, b, b + count, a + count)
  }
  const geometry = meshGeometry(positions, indices)
  for (let j = 0; j < bands.length - 1; j++) geometry.addGroup(j * count * 6, count * 6, bands[j][2])
  return geometry
}

function legacyBase(design: TokenDesign, finish: MiniatureBaseFinish) {
  const object = new THREE.Group(), radius = design.footprintMm / 2
  const layers = [[-68, 50, 1.02, '#302c2b'], [-40, 10, 1.01, design.palette.gold],
    [-21, 30, .994, design.palette.leather], [-5, 10, .974, design.palette.stone]] as const
  const meshes = layers.map(([y, height, scale, color], index) => {
    const width = radius * scale
    const base = new THREE.Mesh(design.base === 'round' ? new THREE.CylinderGeometry(width, width, height, 80)
      : new RoundedBoxGeometry(2 * width, height, 2 * width, 2, Math.min(height / 3, 12)),
    finish.apply(miniaturePaint('stone', color, false), index === 3 ? 'stone' : index === 1 ? 'metal' : 'border'))
    base.position.y = y
    base.receiveShadow = base.castShadow = true
    object.add(base)
    return base
  })
  return { object, top: meshes[3] }
}

export function buildMiniatureBase(design: TokenDesign, finish: MiniatureBaseFinish, image?: THREE.Texture) {
  if (design.base === 'none') return
  if (!design.baseStyle && design.base !== 'hex') return legacyBase(design, finish)
  const style = tokenBaseStyle(design), t = style.thicknessMm
  const radius = design.footprintMm / 2, points = baseOutline(design.base)
  const bevel = Math.min(18, t * .17, radius * .06)
  const band = Math.min(22, t * .12), inset = .971
  const object = new THREE.Group()
  const stone = finish.apply(new THREE.MeshStandardMaterial({ color: style.edgeColor, roughness: .92 }), 'border')
  const foot = finish.apply(new THREE.MeshStandardMaterial({ color: new THREE.Color(style.edgeColor).multiplyScalar(.63), roughness: .88 }), 'border')
  const trim = finish.apply(new THREE.MeshStandardMaterial({ color: style.accentColor, metalness: .32, roughness: .74 }), 'metal')
  const rim = finish.apply(new THREE.MeshStandardMaterial({
    color: new THREE.Color(style.edgeColor).lerp(new THREE.Color(style.topColor), .24), roughness: .85,
  }), 'border')
  const wall = new THREE.Mesh(baseWall(points, radius, [
    [-t, inset, 1], [-t + bevel, 1, 1], [-t + bevel * 1.6, 1, style.rim ? 2 : 0],
    [-t + bevel * 1.6 + band, 1, 0], [-bevel, 1, 3], [0, inset, 0],
  ]), [stone, foot, trim, rim])
  const map = !['plain', 'image'].includes(style.pattern) ? surfacePattern(style) : undefined
  const top = new THREE.Mesh(baseFace(points, radius * inset, 0, style.repeat, style.bearingDeg),
    finish.apply(new THREE.MeshStandardMaterial({ color: map ? '#ffffff' : style.topColor, map: map ?? null, roughness: .91 }),
      style.pattern === 'planks' ? 'wood' : 'stone'))
  const bottom = new THREE.Mesh(baseFace(points, radius * inset, -t, 1, 0, true), foot)
  for (const mesh of [wall, top, bottom]) mesh.castShadow = mesh.receiveShadow = true
  object.add(wall, top, bottom)
  if (style.pattern === 'image' && image) {
    const decal = new THREE.Mesh(top.geometry, finish.apply(new THREE.MeshStandardMaterial({ map: image, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, roughness: .91 }), 'stone'))
    decal.receiveShadow = true
    object.add(decal)
  }
  return { object, top }
}
