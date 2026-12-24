// Small original fittings, imported like ordinary GLB props. Keep every
// building, deck, collision surface, opening and room in the native plan.
import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import type { PropV2, SurfaceAssetRefV2 } from '@sceneweave/core'
import { crc32, deflateSync } from 'node:zlib'
import type { Layout } from './layout.js'

type Vec = [number, number, number]
const beamAxis = new THREE.Vector3(0, 1, 0)
const grainAxes: Vec[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

type Finish = { roughness?: number; variation?: number; endGrain?: number }
type Finishes = Readonly<Record<string, Finish>>

export class Detail {
  private parts = new Map<string, THREE.BufferGeometry[]>()

  constructor(private readonly finishes: Finishes = {}) {}

  part(finish: string, geometry: THREE.BufferGeometry, at: Vec, roll = 0, grainAxis?: Vec) {
    const parts = this.parts.get(finish) ?? []
    const surface = this.finishes[finish]
    if (surface?.variation || surface?.endGrain) {
      const normals = geometry.getAttribute('normal')
      const colors = new Float32Array(geometry.getAttribute('position').count * 3)
      // Use the stable order within a material group so duplicate corners
      // keep identical values when the finished meshes are welded.
      const salt = (Math.imul(parts.length + 1, 0x9e3779b9) >>> 0) / 0x100000000
      const shade = 1 - salt * THREE.MathUtils.clamp(surface.variation ?? 0, 0, .18)
      const endGrain = THREE.MathUtils.clamp(surface.endGrain ?? 0, 0, .14)
      for (let i = 0; i < colors.length / 3; i++) {
        const alignment = grainAxis && normals ? Math.abs(normals.getX(i) * grainAxis[0] +
          normals.getY(i) * grainAxis[1] + normals.getZ(i) * grainAxis[2]) : 0
        const value = shade - endGrain * Math.min(1, alignment) ** 6
        colors.fill(value, i * 3, i * 3 + 3)
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    }
    geometry.deleteAttribute('uv')
    geometry.rotateZ(roll).translate(...at)
    parts.push(geometry.index ? geometry.toNonIndexed() : geometry)
    this.parts.set(finish, parts)
  }

  box(color: string, size: Vec, at: Vec, roll = 0) {
    this.part(color, new THREE.BoxGeometry(...size), at, roll, grainAxes[size.indexOf(Math.max(...size))])
  }

  beam(color: string, a: Vec, b: Vec, r: number, tip = r, segments = 6) {
    const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b)
    const g = new THREE.CylinderGeometry(tip, r, from.distanceTo(to), segments)
    const axis = to.clone().sub(from).normalize()
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(beamAxis, axis))
    this.part(color, g, from.lerp(to, .5).toArray(), 0, axis.toArray())
  }

  async embed(w: Layout, id: string, name: string) {
    const root = new THREE.Scene()
    root.name = name
    root.userData = { license: 'MIT', author: 'Sceneweave' }
    for (const [finish, parts] of this.parts) {
      const [color, emission] = finish.split('/')
      const material = new THREE.MeshStandardMaterial({
        color, roughness: this.finishes[finish]?.roughness ?? .78,
        vertexColors: parts[0].hasAttribute('color'), emissive: emission ? color : 0,
        emissiveIntensity: Number(emission ?? 0)
      })
      root.add(new THREE.Mesh(mergeVertices(mergeGeometries(parts)), material))
    }
    const v = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3())
    const glb = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true }) as ArrayBuffer
    w.doc.assets[id] = { id, mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,' + Buffer.from(glb).toString('base64') }
    return (x: number, y: number, scale = 1, settings: Partial<PropV2> = {}) =>
      w.prop('generic', x, y, [v.x * scale, v.z * scale, v.y * scale], { name, nameOrigin: 'custom', modelAssetId: id, isDecoration: true, ...settings })
  }
}

// Tileable two-dimensional materials. A PNG has no external dependencies.
export function tile(w: Layout, id: string, tileSizeMm: number, sample: (u: number, v: number) => Vec): SurfaceAssetRefV2 {
  const n = 128
  const pixels = Buffer.alloc(n * (n * 3 + 1))
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const rgb = sample(x / n, y / n)
    for (let k = 0; k < 3; k++) pixels[y * (n * 3 + 1) + 1 + x * 3 + k] = Math.max(0, Math.min(255, Math.round(rgb[k])))
  }
  function chunk(type: string, data: Buffer) {
    const block = Buffer.alloc(data.length + 12)
    block.writeUInt32BE(data.length)
    block.write(type, 4)
    data.copy(block, 8)
    block.writeUInt32BE(crc32(block.subarray(4, -4)), data.length + 8)
    return block
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(n)
  header.writeUInt32BE(n, 4)
  header[8] = 8
  header[9] = 2
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
  chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
  w.doc.assets[id] = { id, mimeType: 'image/png', pixelWidth: n, pixelHeight: n, dataUrl: 'data:image/png;base64,' + png.toString('base64') }
  return { source: 'embedded', assetId: id, tileSizeMm }
}

export function pennant(w: Layout) {
  const p = new Detail()
  p.beam('#543624', [0, 0, 0], [0, 4.6, 0], .075, .055)
  p.beam('#a37535', [-.86, 4.25, 0], [.86, 4.25, 0], .047)
  p.part('#f9c248', new THREE.OctahedronGeometry(.18), [0, 4.71, 0])
  p.box('#b52f34', [1.23, 2.55, .04], [0, 2.9, .09])
  for (const s of [-1, 1]) p.box('#f5c372', [.048, 2.55, .065], [s * .539, 2.9, .1])
  p.box('#ffdf92', [.5, .5, .07], [0, 3, .11], Math.PI / 4)
  p.box('#ad3639', [.29, .29, .08], [0, 3, .12], Math.PI / 4)
  p.box('#f1d393', [.13, 1.63, .08], [0, 3, .16])
  return p.embed(w, 'festival-standard', '菱纹垂旗')
}

// A decorative, hollow archivolt. The opening and its ceiling are cut in
// the actual host, so removing the trim still leaves a walkable tunnel.
export function archivolt(w: Layout, id: string, span: number, height: number, rise: number, stone: string[], accent: string, finishes?: Finishes) {
  const a = new Detail(finishes)
  const r = span / 2, thick = Math.min(.86, span * .061)
  for (const side of [-1, 1]) {
    const x = side * (r + thick * .35)
    a.box(stone[0], [thick, .99 * height, thick * 1.5], [x, height * .5, 0])
    a.box(stone[1], [thick * .57, height, thick * 1.66], [x, height * .5, .02])
    a.box(accent, [thick * .11, height, thick * .2], [x - side * thick * .41, height * .5, thick * .74])
    for (const k of [0, 1, 2, 3, 4]) {
      const h = k === 0 || k === 4 ? thick * .75 : thick * .19
      a.box(stone[2], [thick * 1.39, h, thick * 1.96], [x, (height - h) * k / 4 + h / 2, 0])
    }
  }
  const segments = 25
  for (let j = 0; j < segments; j++) {
    const t = (j + .5) * Math.PI / segments, length = Math.hypot((r + thick * .35) * Math.sin(t), (rise + thick * .35) * Math.cos(t))
    const angle = Math.atan2(-(rise + thick * .35) * Math.cos(t), (r + thick * .35) * Math.sin(t))
    const x = (r + thick * .35) * Math.cos(t), y = height + (rise + thick * .35) * Math.sin(t)
    const keystone = j === (segments - 1) / 2
    const size = length * Math.PI / segments
    a.box(stone[j % 3], [size * 1.02, thick * (keystone ? 1.7 : 1.08), thick * (keystone ? 2.1 : 1.42)], [x, y, 0], angle)
    a.box(accent, [size * 1.035, thick * .113, thick * .11], [x - Math.cos(t) * thick * .39, y - Math.sin(t) * thick * .39, thick * .78], angle)
    a.box(stone[2], [size * 1.14, thick * .23, thick * 1.64], [x + Math.cos(t) * thick * .59, y + Math.sin(t) * thick * .59, 0], angle)
  }
  return a.embed(w, id, '拱门石饰')
}
