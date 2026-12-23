import {
  BoxGeometry, Color, CylinderGeometry, DataTexture, ExtrudeGeometry, IcosahedronGeometry, InstancedMesh, LinearFilter,
  LinearMipmapLinearFilter, MathUtils, Matrix4, Mesh, MeshStandardMaterial, OctahedronGeometry, Quaternion, ShaderChunk, Shape,
  SRGBColorSpace, Vector3, type BufferGeometry, type Group,
} from 'three'
import { architecturalBox, architecturalShape, assembleArchitecture, type ArchitecturalPart } from './architectural-parts.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { RegisterBuildingDetail } from './building-lod.js'

type Point = [number, number, number]
type ProfilePoint = [number, number]

export interface BuildingDetailMaterials {
  wall?: MeshStandardMaterial
  trim?: MeshStandardMaterial
  timber?: MeshStandardMaterial
  stone?: MeshStandardMaterial
  iron?: MeshStandardMaterial
  glass?: MeshStandardMaterial
  roof?: MeshStandardMaterial
  foliage?: MeshStandardMaterial
  fabric?: MeshStandardMaterial
}

export type DetailFinishes = Required<BuildingDetailMaterials> & {
  lanternGlass: MeshStandardMaterial
  tint(material: MeshStandardMaterial, color?: string): MeshStandardMaterial
  shade(material: MeshStandardMaterial, factor: number): MeshStandardMaterial
}

const cachedMaterials = new WeakMap<ResourceTracker, Map<string, MeshStandardMaterial>>()
type GlazingStyle = 'hearth' | 'modern-panel'
const glazingMaps = new WeakMap<ResourceTracker, Map<GlazingStyle, DataTexture>>()
// Two fixed styles. Only the read-only pixels are shared across floors.
const glazingMasters = new Map<GlazingStyle, ReturnType<typeof makeGlazingMap>>()

function detailMaterialCache(tracker: ResourceTracker) {
  let cache = cachedMaterials.get(tracker)
  if (!cache) cachedMaterials.set(tracker, cache = new Map())
  return cache
}

function glazingTexture(tracker: ResourceTracker, style: GlazingStyle): DataTexture {
  let cache = glazingMaps.get(tracker)
  if (!cache) glazingMaps.set(tracker, cache = new Map())
  const existing = cache.get(style)
  if (existing) return existing

  let master = glazingMasters.get(style)
  if (!master) glazingMasters.set(style, master = makeGlazingMap(style))
  const map = tracker.trackTexture(master.map.clone())
  // Retain the original sRGB samples for lossless separation in a static export.
  map.userData.glazingEmissiveSrgb = master.emissiveSrgb
  cache.set(style, map)
  map.addEventListener('dispose', () => cache.delete(style))
  return map
}

function makeGlazingMap(style: GlazingStyle) {
  const size = 64
  const pixels = new Uint8Array(size * size * 4), emissiveSrgb = new Uint8Array(size * size)
  const modern = style === 'modern-panel'
  const interior = new Color(modern ? '#2e4855' : '#264350'), sky = new Color(modern ? '#96c5d6' : '#7fb3c4')
  const reflection = new Color('#daedf4'), room = new Color('#ba9d7b'), pixel = new Color()
  const { smoothstep } = MathUtils
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + .5) / size, v = (y + .5) / size
    const edge = smoothstep(Math.min(u, 1 - u, v, 1 - v), .015, .095)
    const lintel = smoothstep(v, .84, 1)
    let light: number
    if (modern) {
      const horizon = smoothstep(v, .43, .54)
      const blind = 1 - smoothstep(Math.abs(v - .30), .012, .042)
      const slab = 1 - smoothstep(Math.abs(v - .57), .009, .031)
      const bead = 1 - smoothstep(Math.abs(v - .069), .006, .038)
      pixel.copy(interior).lerp(sky, .1 * v + horizon * .76)
        .lerp(room, (1 - horizon) * edge * .19)
        .multiplyScalar(1 - .23 * blind - .25 * slab)
        .lerp(reflection, bead * .53 * edge)
      light = (.74 - .17 * blind - .15 * slab - .16 * horizon)
    } else {
      const gleam = 1 - smoothstep(Math.abs(v - .67 - (u - .5) * .43), .018, .129)
      pixel.copy(interior).lerp(sky, .86 * v ** 2).lerp(reflection, gleam * .42)
      light = .76 - .2 * v
    }
    pixel.multiplyScalar((.58 + .42 * edge) * (1 - .26 * lintel)).convertLinearToSRGB()
    const index = y * size + x
    const offset = index * 4
    pixels[offset] = pixel.r * 255
    pixels[offset + 1] = pixel.g * 255
    pixels[offset + 2] = pixel.b * 255
    const glow = Math.round(light * (.62 + .38 * edge) * (1 - .25 * lintel) * 255)
    emissiveSrgb[index] = glow
    const linear = pixel.setScalar(glow / 255).convertSRGBToLinear().r
    // The GPU decodes sRGB in RGB only and filters the emissive alpha in linear space.
    pixels[offset + 3] = Math.round(linear * 255)
  }
  const map = new DataTexture(pixels, size, size)
  map.name = `Sceneweave ${style} glazing`
  map.colorSpace = SRGBColorSpace
  map.magFilter = LinearFilter
  map.minFilter = LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return { map, emissiveSrgb }
}

export function windowGlazing(tracker: ResourceTracker, base: MeshStandardMaterial, style: GlazingStyle): MeshStandardMaterial {
  const cache = detailMaterialCache(tracker)
  const key = `${base.id}/glazing/${style}`
  const existing = cache.get(key)
  if (existing) return existing
  const material = base.clone()
  // Both material slots describe the same source. The shader samples it once.
  material.map = material.emissiveMap = glazingTexture(tracker, style)
  material.customProgramCacheKey = () => 'packed-window-glazing'
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
      ShaderChunk.map_fragment.replace('diffuseColor *= sampledDiffuseColor;', `
        float swWindowEmission = sampledDiffuseColor.a;
        sampledDiffuseColor.a = 1.0;
        diffuseColor *= sampledDiffuseColor;`))
      .replace('#include <emissivemap_fragment>', '#ifdef USE_MAP\n  totalEmissiveRadiance *= swWindowEmission;\n#endif')
  }
  material.color.lerp(new Color(0xffffff), .88)
  material.roughness = style === 'hearth' ? .16 : .13
  material.metalness = .14
  material.transparent = false
  material.depthWrite = true
  material.opacity = 1
  if (base.emissive.getHex() !== 0) {
    // Authored windows update this source material as the time of day changes.
    material.emissive = base.emissive
    Object.defineProperty(material, 'emissiveIntensity', { get: () => base.emissiveIntensity, enumerable: true })
  } else {
    material.emissive.set('#ffc28a')
    material.emissiveIntensity = style === 'modern-panel' ? .28 : .2
  }
  cache.set(key, tracker.trackMaterial(material, true))
  material.addEventListener('dispose', () => cache.delete(key))
  return material
}

export function buildDetailFinishes(tracker: ResourceTracker, supplied: BuildingDetailMaterials = {}, faceTint?: string): DetailFinishes {
  const cache = detailMaterialCache(tracker)
  const create = (color: string, roughness: number, metalness = 0) => {
    const key = [color, roughness, metalness].join('/')
    let material = cache.get(key)
    if (!material) {
      material = tracker.trackMaterial(new MeshStandardMaterial({ color, roughness, metalness }))
      cache.set(key, material)
      material.addEventListener('dispose', () => cache.delete(key))
    }
    return material
  }
  const variant = (material: MeshStandardMaterial, key: string, update: (variant: MeshStandardMaterial) => void) => {
    const id = material.id + '/' + key
    let result = cache.get(id)
    if (!result) {
      result = material.clone()
      update(result)
      tracker.trackMaterial(result, true)
      cache.set(id, result)
      result.addEventListener('dispose', () => cache.delete(id))
    }
    return result
  }
  const tint = (material: MeshStandardMaterial, color?: string) =>
    color ? variant(material, color, next => { next.color.set(color) }) : material
  const shade = (material: MeshStandardMaterial, factor: number) =>
    variant(material, String(factor), next => { next.color.multiplyScalar(factor) })
  const baseGlass = supplied.glass ?? create('#56696b', .25, .18)
  return {
    wall: supplied.wall ?? create('#b5aa95', .94),
    trim: tint(supplied.trim ?? create('#6a5645', .84), faceTint),
    timber: tint(supplied.timber ?? supplied.trim ?? create('#654b37', .89), faceTint),
    stone: supplied.stone ?? create('#8e8981', .93),
    iron: supplied.iron ?? create('#343a3a', .52, .62),
    get glass() { return windowGlazing(tracker, baseGlass, 'hearth') },
    get lanternGlass() {
      return baseGlass.transparent ? variant(baseGlass, 'opaque-lantern', next => {
        next.transparent = false
        next.depthWrite = true
        next.opacity = 1
      }) : baseGlass
    },
    roof: supplied.roof ?? create('#6c5349', .91),
    foliage: supplied.foliage ?? create('#557449', .92),
    fabric: tint(supplied.fabric ?? create('#a85340', .93), faceTint),
    tint,
    shade,
  }
}

interface Batch {
  name: string
  material: MeshStandardMaterial
  detail: boolean
  geometries: ArchitecturalPart[]
  simpler?: ArchitecturalPart[]
}

interface LeafBatch {
  name: string
  material: MeshStandardMaterial
  sites: { at: Point; size: number; tilt: number; vertical: boolean }[]
}

const leafShapes = new WeakMap<ResourceTracker, { near: BufferGeometry; medium: BufferGeometry }>()
type Profile = { near: ArchitecturalPart; medium?: ArchitecturalPart }
const extrusions = new WeakMap<ResourceTracker, Map<string, Profile>>()
const windowTrims = new Set([
  'facade-window-frame', 'facade-window-sill', 'facade-stone-arch-sill',
  'facade-shutter-backing', 'facade-shutter-stile', 'facade-shutter-rail',
])

export class BeveledWindowTrim extends Mesh {
  plainGeometry?: BufferGeometry

  override clone(recursive?: boolean): this {
    const snapshot = super.clone(recursive)
    // The static exporter clones the scene while viewport LOD still owns the bevel.
    snapshot.geometry = this.plainGeometry ?? this.geometry
    return snapshot
  }
}

/** One mesh per part and material. Small repeat geometry stays available to wall-detail LOD. */
export class BuildingPieces {
  private readonly batches = new Map<string, Batch>()
  private readonly leaves = new Map<string, LeafBatch>()

  constructor(private readonly tracker: ResourceTracker, private readonly register?: RegisterBuildingDetail) {}

  add(name: string, material: MeshStandardMaterial, geometry: BufferGeometry, detail = false, medium?: BufferGeometry) {
    const part = (source: BufferGeometry): ArchitecturalPart => ({ shape: architecturalShape(source), at: [0, 0, 0] })
    this.append(name, material, part(geometry), detail, medium && part(medium))
  }

  private append(name: string, material: MeshStandardMaterial, geometry: ArchitecturalPart, detail: boolean, medium?: ArchitecturalPart) {
    const key = name + '/' + material.id + '/' + detail
    let batch = this.batches.get(key)
    if (!batch) this.batches.set(key, batch = { name, material, detail, geometries: [] })
    batch.geometries.push(geometry)
    if (medium) (batch.simpler ??= []).push(medium)
  }

  box(name: string, material: MeshStandardMaterial, size: Point, position: Point, detail = false, tilt = 0) {
    if (size.some(d => d <= 0)) return
    const box = architecturalBox(this.tracker, size, position, tilt, 'x')
    const masonry = name === 'facade-stone-arch-jamb' || name === 'roof-chimney-course'
    if (this.register && (masonry || windowTrims.has(name))) {
      const radius = Math.min(masonry ? .018 : .014, ...size.map(size => size * .26))
      const beveled = architecturalBox(this.tracker, size, position, tilt, 'x', radius)
      this.append(name, material, beveled, detail, box)
    } else this.append(name, material, box, detail)
  }

  beam(name: string, material: MeshStandardMaterial, from: Point, to: Point, breadth: number, depth = breadth, detail = false) {
    const a = new Vector3(...from), b = new Vector3(...to)
    const delta = b.clone().sub(a)
    const length = delta.length()
    if (length <= .001) return
    const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), delta.divideScalar(length))
    const center = a.lerp(b, .5)
    const geometry = new BoxGeometry(breadth, length, depth).applyQuaternion(rotation).translate(center.x, center.y, center.z)
    this.add(name, material, geometry, detail)
  }

  prism(name: string, material: MeshStandardMaterial, ring: ProfilePoint[], z: number, depth: number) {
    // Opposite faces often repeat the very same arch. Include every local
    // point because the extrusion also lays out its UVs in that plane.
    const bevel = !!this.register && name === 'facade-stone-arch-voussoir'
    const glazing = name === 'facade-stone-arch-glass'
    const key = [bevel, glazing, z, depth, ...ring.flat()].join('/')
    let cache = extrusions.get(this.tracker)
    if (!cache) extrusions.set(this.tracker, cache = new Map())
    const cached = cache.get(key)
    if (cached) return this.append(name, material, cached.near, false, cached.medium)
    const shape = new Shape()
    shape.moveTo(...ring[0])
    for (const point of ring.slice(1)) shape.lineTo(...point)
    shape.closePath()
    const geometry = new ExtrudeGeometry(shape, { bevelEnabled: false, depth, steps: 1 }).translate(0, 0, z)
    if (glazing) {
      geometry.computeBoundingBox()
      const { min, max } = geometry.boundingBox!
      const position = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (position.getX(i) - min.x) / (max.x - min.x), (position.getY(i) - min.y) / (max.y - min.y))
      }
    }
    const plain: ArchitecturalPart = { shape: architecturalShape(geometry), at: [0, 0, 0] }
    let profile: Profile = { near: plain }
    if (bevel) {
      const masonry = new ExtrudeGeometry(shape, {
        bevelEnabled: true, bevelSegments: 1, bevelThickness: .009, bevelSize: .009, depth: depth - .018, steps: 1,
      }).translate(0, 0, z + .009)
      profile = { near: { shape: architecturalShape(masonry), at: [0, 0, 0] }, medium: plain }
    }
    if (cache.size >= 512) cache.delete(cache.keys().next().value!)
    cache.set(key, profile)
    this.append(name, material, profile.near, false, profile.medium)
  }

  leaf(name: string, material: MeshStandardMaterial, size: number, tilt: number, at: Point, vertical: boolean) {
    if (!this.register) {
      const geometry = new IcosahedronGeometry(1, 0).scale(size * .62, size, size * .20).rotateZ(tilt)
      if (!vertical) geometry.rotateX(1.08)
      this.add(name, material, geometry.translate(...at), true)
      return
    }
    const key = `${name}/${material.id}`
    const batch = this.leaves.get(key) ?? { name, material, sites: [] }
    batch.sites.push({ at, size, tilt, vertical })
    this.leaves.set(key, batch)
  }

  private mountLeaves(group: Group, mirrorX: boolean) {
    if (!this.register || !this.leaves.size) return
    let shapes = leafShapes.get(this.tracker)
    if (!shapes) {
      const shared = (geometry: BufferGeometry) => {
        geometry.setIndex(Array.from({ length: geometry.getAttribute('position').count }, (_, i) => i))
        return this.tracker.trackGeometry(geometry)
      }
      shapes = { near: shared(new IcosahedronGeometry(1, 0)), medium: shared(new OctahedronGeometry(1, 0)) }
      leafShapes.set(this.tracker, shapes)
    }
    const xSign = mirrorX ? -1 : 1
    const matrix = new Matrix4(), angle = new Matrix4(), scale = new Vector3()
    for (const { name, material, sites } of this.leaves.values()) {
      const mesh = new InstancedMesh(shapes.near, material, sites.length)
      mesh.name = name
      mesh.receiveShadow = true
      for (const [i, { at, size, tilt, vertical }] of sites.entries()) {
        matrix.makeRotationX(vertical ? 0 : 1.08).multiply(angle.makeRotationZ(tilt * xSign))
          .scale(scale.set(size * .62, size, size * .2)).setPosition(at[0] * xSign, at[1], at[2])
        mesh.setMatrixAt(i, matrix)
      }
      mesh.computeBoundingSphere()
      group.add(mesh)
      this.tracker.trackInstance(mesh)
      this.register(mesh, shapes.medium, true)
    }
    this.leaves.clear()
  }

  mount(group: Group, mirrorX = false): boolean {
    const mountGeometry = (parts: ArchitecturalPart[]) => {
      const geometry = assembleArchitecture(parts)
      if (geometry && mirrorX) {
        geometry.scale(-1, 1, 1)
        const index = geometry.index!
        for (let i = 0; i < index.count; i += 3) {
          const b = index.getX(i + 1)
          index.setX(i + 1, index.getX(i + 2))
          index.setX(i + 2, b)
        }
      }
      return geometry ? this.tracker.trackGeometry(geometry) : undefined
    }
    for (const { geometries, name, material, detail, simpler } of this.batches.values()) {
      const geometry = mountGeometry(geometries)
      const medium = simpler && mountGeometry(simpler)
      if (!geometry) continue
      const mesh = medium && windowTrims.has(name) ? new BeveledWindowTrim(geometry, material) : new Mesh(geometry, material)
      if (mesh instanceof BeveledWindowTrim) mesh.plainGeometry = medium
      mesh.name = name
      mesh.castShadow = !detail
      mesh.receiveShadow = true
      mesh.userData.wallDetailLod = detail
      group.add(mesh)
      this.register?.(mesh, medium, detail && !name.startsWith('facade-ivy-stem'))
    }
    this.batches.clear()
    this.mountLeaves(group, mirrorX)
    return group.children.length > 0
  }
}

export function addWindow(pieces: BuildingPieces, f: DetailFinishes, x: number, y: number, z: number,
  width: number, height: number, display = false) {
  const rail = display ? .058 : .049
  const glassZ = z + .026
  const frameZ = z + .048
  const dark = f.shade(f.trim, .48)
  pieces.box('facade-window-recess', dark, [width + .05, height + .05, .04], [x, y + height / 2, z + .013])
  pieces.box('facade-window-glass', f.glass, [width - .035, height - .035, .024], [x, y + height / 2, glassZ])
  for (const side of [-1, 1]) {
    pieces.box('facade-window-frame', f.trim, [rail, height + rail, .075], [x + side * width / 2, y + height / 2, frameZ])
  }
  for (const dy of [0, height]) {
    pieces.box('facade-window-frame', f.trim, [width + rail, rail, .075], [x, y + dy, frameZ])
  }
  for (const dx of display ? [-width / 6, width / 6] : [0]) {
    pieces.box('facade-window-mullion', f.trim, [rail * .68, height, .058], [x + dx, y + height / 2, frameZ])
  }
  pieces.box('facade-window-mullion', f.trim, [width, rail * .68, .058], [x, y + height * .58, frameZ])
  pieces.box('facade-window-sill', f.stone, [width + .16, .065, .175], [x, y - .036, z + .079])
  if (display) pieces.box('facade-shop-shelf', f.timber, [width + .12, .046, .26], [x, y + .075, z + .123])
  return [x, y + height / 2, glassZ + .012] as const
}

export function addShutters(pieces: BuildingPieces, f: DetailFinishes, x: number, y: number, z: number,
  width: number, height: number, space: number) {
  const leaf = Math.min(width * .36, (space - width) / 2 - .055, .30)
  if (leaf < .09) return
  const stiles = .035
  const count = Math.max(4, Math.floor((height - .21) / .075))
  for (const side of [-1, 1]) {
    const sx = x + side * (width / 2 + leaf / 2 + .054)
    const sy = y + height / 2
    const sz = z + .069
    pieces.box('facade-shutter-backing', f.shade(f.timber, .56), [leaf, height + .023, .039], [sx, sy, sz - .021])
    for (const dx of [-1, 1]) {
      pieces.box('facade-shutter-stile', f.timber, [stiles, height + .062, .068], [sx + dx * (leaf - stiles) / 2, sy, sz])
    }
    for (const dy of [-1, 0, 1]) {
      pieces.box('facade-shutter-rail', f.timber, [leaf, .054, .07], [sx, sy + dy * height / 2, sz])
    }
    for (let j = 0; j < count; j++) {
      const slatY = y + .077 + (height - .154) * (j + .5) / count
      if (Math.abs(slatY - sy) < .046) continue
      pieces.box('facade-shutter-louver', f.shade(f.timber, j % 2 ? .84 : .93), [leaf - stiles, .047, .044],
        [sx, slatY, sz + .016], true, -.52)
    }
    for (const dy of [-.34, .34]) {
      pieces.box('facade-shutter-strap', f.iron, [leaf * .45, .025, .025], [sx - side * leaf * .25, sy + height * dy, sz + .043], true)
    }
  }
}

export function addBayWindow(p: BuildingPieces, f: DetailFinishes, x: number, y: number, z: number, w: number, h: number) {
  const depth = Math.min(.28, w * .39)
  const front = w * .72
  const emitter = addWindow(p, f, x, y, z + depth, front, h)
  const wing = (w - front) / 2
  const run = Math.hypot(wing, depth)
  for (const side of [-1, 1]) {
    const cx = x + side * (front / 2 + wing / 2), cz = z + depth / 2
    const angle = side * Math.atan2(depth, wing)
    p.add('facade-bay-window-glass', f.glass,
      new BoxGeometry(run, h, .045).rotateY(angle).translate(cx, y + h / 2, cz))
    for (const dy of [0, h]) {
      p.add('facade-bay-window-frame', f.trim, new BoxGeometry(run, .06, .055).rotateY(angle).translate(cx, y + dy, cz))
    }
    p.box('facade-bay-window-frame', f.trim, [.055, h, .061], [x + side * w / 2, y + h / 2, z + .019])
    p.beam('facade-bay-window-console', f.stone, [x + side * front * .41, y - .23, z + .011],
      [x + side * front * .41, y - .045, z + depth], .075)
  }
  p.box('facade-bay-window-hood', f.roof, [w + .13, .087, depth + .15], [x, y + h + .047, z + depth / 2], false, .13)
  return emitter
}

function archRing(x: number, y: number, r: number, spring: number) {
  const points: ProfilePoint[] = [[x - r, y], [x + r, y]]
  for (let i = 0; i <= 12; i++) {
    const angle = i * Math.PI / 12
    points.push([x + Math.cos(angle) * r, spring + Math.sin(angle) * r])
  }
  return points
}

export function addArchedWindow(p: BuildingPieces, f: DetailFinishes, x: number, y: number, z: number,
  width: number, height: number, surroundsOnly = false) {
  const radius = Math.min(width * .5, height * .44)
  const spring = y + height - radius
  const ring = .106
  if (!surroundsOnly) {
    p.prism('facade-stone-arch-recess', f.shade(f.stone, .53), archRing(x, y, radius + .018, spring), z + .009, .034)
    p.prism('facade-stone-arch-glass', f.glass, archRing(x, y + .022, radius - .016, spring), z + .044, .013)
    p.box('facade-stone-arch-mullion', f.iron, [.037, height - .047, .038], [x, y + height / 2 - .014, z + .062])
    p.box('facade-stone-arch-mullion', f.iron, [radius * 2, .039, .037], [x, spring - .07, z + .062])
  }
  const courses = Math.max(2, Math.ceil((spring - y) / .20))
  const courseHeight = (spring - y) / courses
  for (const side of [-1, 1]) for (let i = 0; i < courses; i++) {
    const width = ring * (1 + (i % 2) * .21)
    p.box('facade-stone-arch-jamb', f.shade(f.stone, i % 2 ? .89 : 1),
      [width, courseHeight - .008, .155], [x + side * (radius + width / 2), y + (i + .5) * courseHeight, z + .055])
  }
  for (let i = 0; i < 9; i++) {
    const from = i * Math.PI / 9 + .014, to = (i + 1) * Math.PI / 9 - .014
    const outer = radius + ring + (i === 4 ? .052 : 0)
    const point = (r: number, a: number): ProfilePoint => [x + Math.cos(a) * r, spring + Math.sin(a) * r]
    p.prism('facade-stone-arch-voussoir', f.shade(f.stone, i === 4 ? 1.16 : i % 2 ? .85 : 1),
      [point(radius, from), point(outer, from), point(outer, to), point(radius, to)], z - .014, i === 4 ? .19 : .162)
  }
  p.box('facade-stone-arch-sill', f.stone, [radius * 2 + .34, .09, .21], [x, y - .053, z + .08])
  return [x, y + height / 2 + .003, z + .057] as const
}

export function addTimberBay(p: BuildingPieces, f: DetailFinishes, from: number, to: number, y: number,
  height: number, z: number, openings: readonly (readonly [number, number])[]) {
  if (to - from < .35) return
  const clearances = openings.toSorted((a, b) => a[0] - b[0])
  const free: [number, number][] = []
  let left = from + .06
  for (const gap of clearances) {
    if (gap[1] <= left || gap[0] >= to - .06) continue
    if (gap[0] > left) free.push([left, gap[0]])
    left = gap[1]
  }
  if (left < to - .06) free.push([left, to - .06])
  p.box('facade-timber-top-plate', f.timber, [to - from - .055, .10, .16],
    [(from + to) / 2, y + height - .10, z + .046])
  for (const [a, b] of free) {
    if (b - a < .12) continue
    const count = Math.max(1, Math.ceil((b - a) / 1.5))
    const width = (b - a) / count
    for (let i = 0; i < count; i++) {
      const low = y + .18, top = y + height - .16
      const x = a + i * width
      const right = Math.max(x + .045, x + width - .045)
      p.box('facade-timber-post', f.timber, [.095, top - low, .121], [x + .045, (top + low) / 2, z + .035])
      if (i === count - 1 && width > .34) {
        p.box('facade-timber-post', f.timber, [.095, top - low, .121], [right, (top + low) / 2, z + .035])
      }
      if (width < .49) continue
      p.beam('facade-timber-brace', f.timber, [x + .087, low, z + .055], [right - .025, top, z + .055], .081, .118)
      p.box('facade-timber-noggin', f.shade(f.timber, .91), [width - .035, .08, .10], [x + width / 2, low, z + .049])
      for (const [u, v] of [[x + .045, low + .10], [right, top - .09]]) {
        p.box('facade-timber-peg', f.shade(f.timber, .53), [.026, .025, .015], [u, v, z + .105], true)
      }
    }
  }
}

export function addAwning(p: BuildingPieces, f: DetailFinishes, w: number, fabric: MeshStandardMaterial, style?: string) {
  const depth = Math.min(1.05, w * .43 + .32)
  const fall = .26
  const angle = Math.atan2(fall, depth)
  const cover = Math.hypot(depth, fall)
  const stripes = style === 'plain' ? 1 : Math.max(3, 2 * Math.round(w / .44) + 1)
  const band = w / stripes
  const pale = f.tint(fabric, '#dcc7a4')
  p.box('facade-awning-wall-rail', f.timber, [w + .085, .075, .089], [0, 0, .049])
  for (let i = 0; i < stripes; i++) {
    const x = -w / 2 + band * (i + .5)
    const cloth = i % 2 ? pale : fabric
    p.box('facade-awning-canvas', cloth, [band, .025, cover], [x, -fall * .5, depth * .5 + .043], false, angle)
    p.prism('facade-awning-valance', cloth, [[x - band / 2, -fall], [x - band / 2, -fall - .114],
      [x - band * .32, -fall - .167], [x + band * .32, -fall - .167],
      [x + band / 2, -fall - .114], [x + band / 2, -fall]], depth + .039, .019)
  }
  p.box('facade-awning-nose-rail', f.iron, [w + .05, .032, .037], [0, -fall - .018, depth + .023])
  for (const side of [-1, 1]) {
    const x = side * (w / 2 - .063)
    p.beam('facade-awning-bracket', f.iron, [x, -.59, .03], [x, -fall - .06, depth * .89], .038)
    p.box('facade-awning-bracket', f.iron, [.055, .16, .033], [x, -.54, .026])
  }
}

export function addBalcony(p: BuildingPieces, f: DetailFinishes, w: number, timber: MeshStandardMaterial, style?: string) {
  const depth = Math.min(.94, w * .38 + .30)
  const cap = style === 'stone' ? f.stone : timber
  const height = .81
  const edge = w / 2 - .043
  p.box('facade-balcony-deck', cap, [w, .14, depth], [0, -.065, depth / 2])
  p.box('facade-balcony-fascia', cap, [w + .065, .11, .11], [0, -.081, depth - .025])
  p.box('facade-balcony-handrail', cap, [w + .04, .072, .081], [0, height, depth - .024])
  for (const side of [-1, 1]) {
    const x = side * edge
    p.box('facade-balcony-handrail', cap, [.073, .067, depth], [x, height, depth / 2])
    p.box('facade-balcony-post', cap, [.117, height + .061, .115], [x, height / 2, depth - .028])
    p.box('facade-balcony-post', cap, [.114, height + .035, .113], [x, height / 2, .06])
    p.box('facade-balcony-post-cap', f.stone, [.139, .054, .139], [x, height + .055, depth - .028])
    p.beam('facade-balcony-console', cap, [x, -.72, .042], [x, -.126, depth - .07], .095, .117)
    p.box('facade-balcony-post', f.iron, [.036, height, .032], [x, height / 2, depth * .5], true)
  }
  const count = Math.max(1, Math.round(w / .145) - 2)
  for (let i = 0; i < count; i++) {
    const x = -edge + 2 * edge * (i + 1) / (count + 1)
    p.box('facade-balcony-baluster', f.iron, [.029, height, .038], [x, height * .5, depth - .021], true)
    if (i % 2 === 0) {
      p.add('facade-balcony-baluster', f.iron,
        new BoxGeometry(.048, .048, .047).rotateZ(Math.PI / 4).translate(x, height * .56, depth - .021), true)
    }
  }
}

const flowerPalettes: Record<string, readonly string[]> = {
  warm: ['#de9f52', '#ab5144', '#d48665'],
  wild: ['#d197b6', '#e3cb8e', '#8575ae'],
  ivory: ['#e4dbb5', '#d0c695', '#f0e5cf'],
  herbs: ['#9fac6f', '#c2b387', '#868d65'],
}

function leaf(p: BuildingPieces, name: string, material: MeshStandardMaterial, x: number, y: number, z: number,
  size: number, tilt: number, vertical = true) {
  p.leaf(name, material, size, tilt, [x, y, z], vertical)
}

export function addFlowerbox(p: BuildingPieces, f: DetailFinishes, w: number, style?: string, color?: string) {
  const depth = .29
  const planter = f.shade(f.timber, .77)
  const soil = f.tint(f.stone, '#4b3b2f')
  const palette = flowerPalettes[style ?? 'wild'] ?? flowerPalettes.wild
  p.box('facade-flowerbox-bottom', planter, [w, .045, depth], [0, -.024, .167])
  p.box('facade-flowerbox-soil', soil, [w - .08, .077, depth - .075], [0, .053, .166])
  for (let i = 0; i < 3; i++) {
    p.box('facade-flowerbox-plank', f.shade(planter, .86 + i * .12), [w + i * .02, .05, .054],
      [0, .025 + i * .054, depth + .011 + .006 * i], false, .12)
  }
  p.box('facade-flowerbox-plank', planter, [w, .154, .054], [0, .066, .03])
  for (const side of [-1, 1]) {
    p.box('facade-flowerbox-end', planter, [.042, .175, depth + .027], [side * (w / 2 - .015), .059, .164])
    p.beam('facade-flowerbox-support', f.iron, [side * w * .31, -.165, .017], [side * w * .31, -.047, .24], .039)
    p.box('facade-flowerbox-strap', f.iron, [.025, .17, .026], [side * w * .33, .059, depth + .046], true)
  }
  const count = Math.max(3, Math.min(9, Math.ceil(w / .112)))
  for (let i = 0; i < count; i++) {
    const x = (i / (count - 1) - .5) * (w - .085)
    const y = .19 + (i * 7 % 5) * .032
    const z = .17 + (i * 3 % 5) * .024
    const top: Point = [x + (i % 2 ? -.03 : .026), y, z]
    const stem = f.shade(f.foliage, .72 + (i % 3) * .16)
    p.beam('facade-flowerbox-stems', stem, [x, .087, .198], top, .013, .013, true)
    leaf(p, 'facade-flowerbox-leaves', stem, x - .022, y - .065, z + .014, .049, -.72, false)
    leaf(p, 'facade-flowerbox-leaves', stem, x + .026, y - .086, z + .024, .039, .64, false)
    const petal = f.tint(f.foliage, color ?? palette[i % palette.length])
    if (style === 'herbs' && !color) {
      leaf(p, 'facade-flowerbox-blossoms', petal, ...top, .05, i % 2 ? -.32 : .41)
      continue
    }
    for (let j = 0; j < 5; j++) {
      const a = Math.PI * 2 * j / 5
      leaf(p, 'facade-flowerbox-blossoms', petal, top[0] + Math.cos(a) * .027,
        y + .008 + Math.sin(a) * .019, z + .025 + Math.sin(a) * .02, .027, a, false)
    }
    p.add('facade-flowerbox-centres', f.tint(f.foliage, '#d7ad5d'),
      new IcosahedronGeometry(.020, 0).translate(top[0], y + .024, z + .039), true)
  }
}

export function addIvy(p: BuildingPieces, f: DetailFinishes, height: number, w: number, lush: boolean,
  side: number, color?: string, openings: { x: number; width: number; low: number; high: number }[] = []) {
  const count = Math.max(3, Math.ceil(height / .162))
  const strands = lush ? 4 : 2
  const touchesOpening = (x: number, y: number) =>
    openings.some(opening => y > opening.low - .09 && y < opening.high + .09 && Math.abs(x - opening.x) < opening.width / 2 + .09)
  const foliage = f.tint(f.foliage, color)
  const stem = f.shade(foliage, .47)
  const tones = [.72, .87, 1.05, 1.2].map(value => f.shade(foliage, value))
  for (let branch = 0; branch < strands; branch++) {
    let last: Point | undefined
    for (let i = 0; i <= count; i++) {
      const t = i / count
      const y = height * t * (1 - branch * .125)
      const drift = side * w * .19 * t
      const spread = (branch - (strands - 1) / 2) / strands * w * t
      const x = drift + spread + Math.sin(i * 1.28 + branch * 1.92) * w * .135 * Math.sqrt(t)
      const z = .045 + .022 * Math.sin(i * 3.5 + branch)
      if (touchesOpening(x, y)) {
        last = undefined
        continue
      }
      const at: Point = [x, y, z]
      if (last) p.beam('facade-ivy-stem', stem, last, at, .017, .017, true)
      last = at
      for (let k = 0; k < (lush ? 3 : 2); k++) {
        const dx = Math.cos(i * 1.8 + k * 2.2 + branch) * w * .125
        const dy = Math.sin(i * 1.35 + k * 1.15 + branch) * .079
        if (touchesOpening(x + dx, y + dy)) continue
        const size = (lush ? .085 : .065) * (.87 + (i * 7 + k * 3) % 7 * .08)
        leaf(p, 'facade-ivy-leaf', tones[(i + k + branch) % tones.length], x + dx, y + dy, z + .048 + k * .021,
          size, i * 1.71 - k * 2.29)
      }
    }
  }
}

export function addLantern(p: BuildingPieces, f: DetailFinishes, metal: MeshStandardMaterial, style?: string) {
  const glow = f.shade(f.lanternGlass, 1.1)
  const warm = f.tint(glow, style === 'cool' ? '#a1c6d1' : '#efad64')
  const square = style === 'industrial' ? 8 : 4
  const rotation = square === 4 ? Math.PI / 4 : 0
  const radius = square === 4 ? .151 : .122
  const loc = .24, glassY = -.046
  p.box('facade-lantern-backplate', metal, [.106, .27, .04], [0, .07, .019])
  p.beam('facade-lantern-bracket', metal, [0, .175, .041], [0, .175, loc], .03)
  p.beam('facade-lantern-bracket', metal, [0, .037, .035], [0, .148, loc * .76], .027)
  p.box('facade-lantern-bracket', metal, [.035, .058, .038], [0, .151, loc])
  p.add('facade-lantern-glass', warm,
    new CylinderGeometry(radius * .92, radius * .68, .198, square).rotateY(rotation).translate(0, glassY, loc))
  p.add('facade-lantern-hood', metal,
    new CylinderGeometry(.032, radius * 1.18, .109, square).rotateY(rotation).translate(0, .107, loc))
  p.add('facade-lantern-base', metal,
    new CylinderGeometry(radius * .83, radius * .43, .065, square).rotateY(rotation).translate(0, -.169, loc))
  for (let i = 0; i < square; i++) {
    const a = i * 2 * Math.PI / square + rotation
    const sx = Math.sin(a) * radius, sz = Math.cos(a) * radius
    p.beam('facade-lantern-cage', metal, [sx * .67, -.144, loc + sz * .67], [sx, .059, loc + sz], .021, .021, true)
  }
  return [0, glassY, loc] as const
}

export function addChimney(p: BuildingPieces, f: DetailFinishes, bottom: number, roof: number,
  style?: string, color?: string) {
  if (style === 'industrial') {
    const metal = f.tint(f.iron, color)
    const height = roof + 1.03 - bottom
    p.add('roof-chimney-metal-stack', metal, new CylinderGeometry(.16, .19, height, 10).translate(0, bottom + height / 2, 0))
    p.add('roof-chimney-metal-collar', f.shade(metal, .65), new CylinderGeometry(.211, .222, .095, 10).translate(0, roof + .05, 0))
    p.add('roof-chimney-metal-collar', f.shade(metal, .8), new CylinderGeometry(.192, .197, .075, 10).translate(0, roof + .86, 0))
    p.add('roof-chimney-rain-cap', metal, new CylinderGeometry(.063, .247, .107, 10).translate(0, roof + 1.17, 0))
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2
      p.box('roof-chimney-cap-stay', metal, [.027, .127, .027],
        [Math.cos(a) * .121, roof + 1.074, Math.sin(a) * .121], true)
    }
    return roof + 1.23
  }
  const body = f.tint(f.stone, color ?? (style === 'brick' ? '#a05642' : undefined))
  const mortar = f.shade(body, .68)
  const cap = f.shade(body, 1.13)
  const shaftWidth = style === 'brick' ? .49 : .56
  const shaftDepth = style === 'brick' ? .43 : .51
  const top = roof + .90
  const shaftTop = top - .065
  const collarY = roof + .035
  const baseHeight = collarY - bottom
  p.box('roof-chimney-foot', f.shade(body, .82), [shaftWidth + .07, baseHeight, shaftDepth + .07], [0, bottom + baseHeight / 2, 0])
  p.box('roof-chimney-shaft', mortar, [shaftWidth - .016, shaftTop - collarY, shaftDepth - .016],
    [0, (shaftTop + collarY) / 2, 0])
  const courses = style === 'brick' ? 9 : 6
  const course = (shaftTop - collarY) / courses
  const tones = [.81, .95, 1, 1.09].map(tone => f.shade(body, tone))
  for (let i = 0; i < courses; i++) {
    for (const axis of [0, 1]) {
      const width = axis ? shaftDepth - .046 : shaftWidth
      const split = width * (i % 2 ? .35 : .65)
      for (const sign of [-1, 1]) {
        const depth = (axis ? shaftWidth : shaftDepth) * .5
        for (let j = 0; j < 2; j++) {
          const size = j === 0 ? split : width - split
          const local = (j === 0 ? split / 2 : (width + split) / 2) - width / 2
          const y = collarY + (i + .5) * course
          const stone = tones[(i * 3 + j + axis + (sign === 1 ? 1 : 0)) % tones.length]
          p.box('roof-chimney-course', stone, axis ? [.025, course - .009, size - .01] : [size - .01, course - .009, .025],
            axis ? [sign * depth, y, local] : [local, y, sign * depth])
        }
      }
    }
  }
  p.box('roof-chimney-neck', cap, [shaftWidth + .085, .073, shaftDepth + .085], [0, top - .069, 0])
  p.box('roof-chimney-flue', f.tint(f.iron, '#252223'), [shaftWidth - .115, .035, shaftDepth - .115], [0, top - .039, 0])
  for (const side of [-1, 1]) {
    p.box('roof-chimney-coping', cap, [shaftWidth + .14, .06, .105], [0, top, (shaftDepth / 2 + .017) * side])
    p.box('roof-chimney-coping', cap, [.111, .06, shaftDepth - .072], [(shaftWidth / 2 + .017) * side, top, 0])
  }
  return top + .035
}

export function addDormer(p: BuildingPieces, f: DetailFinishes, bottom: number, frontRoof: number, rearRoof: number, color?: string) {
  const front = .33, back = -.51, half = .415
  const shoulder = Math.max(frontRoof + .65, rearRoof + .21)
  const peak = shoulder + .37
  const wall = f.tint(f.wall, color)
  const roof = f.tint(f.roof, color)
  p.prism('roof-dormer-house', wall, [[-half, bottom], [half, bottom], [half, shoulder], [0, peak], [-half, shoulder]],
    back, front - back)
  const yf = Math.max(frontRoof + .17, shoulder - .65)
  addWindow(p, f, 0, yf, front, .51, .45)
  const overhang = .082
  const edge = half + overhang
  const eave = shoulder - (peak - shoulder) * overhang / half
  const deckDepth = front - back + .17
  for (const sign of [-1, 1]) {
    const size = Math.hypot(edge, peak - eave)
    const tilt = -sign * Math.atan2(peak - eave, edge)
    const panel = new BoxGeometry(size, .065, deckDepth).rotateZ(tilt)
      .translate(edge * sign / 2, (peak + eave) / 2, (front + back) / 2)
    p.add('roof-dormer-deck', roof, panel)
    p.beam('roof-dormer-bargeboard', f.trim, [0, peak - .021, front + .082], [edge * sign, eave - .026, front + .082], .056)
    p.box('roof-dormer-eave', f.trim, [.067, .069, deckDepth], [edge * sign, eave - .015, (front + back) / 2])
    for (let i = 1; i < 4; i++) {
      const t = i / 4
      p.box('roof-dormer-roof-course', f.shade(roof, i % 2 ? .88 : 1.06), [.032, .026, deckDepth],
        [edge * t * sign, peak + .038 - (peak - eave) * t, (front + back) / 2], true)
    }
  }
  p.box('roof-dormer-ridge', f.trim, [.081, .044, deckDepth + .036], [0, peak + .035, (front + back) / 2])
}
