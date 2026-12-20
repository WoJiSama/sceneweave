import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { RelationStyle3D } from '@sceneweave/core'
import type { ResourceTracker } from './resource-tracker.js'

export interface RelationBridgeDeck {
  length: number
  width: number
  widthAt(distance: number): number
  pointAt(distance: number, offset?: number, drop?: number): THREE.Vector3
}

export interface RelationRailingSpan {
  side: -1 | 1
  start: number
  end: number
}

interface RelationBridgeOptions {
  style: RelationStyle3D
  deck: RelationBridgeDeck
  approachLength: number
  pierBottom: number
  groundHeight: (x: number, z: number) => number | undefined
  railingSpans?: readonly RelationRailingSpan[]
  endRamps?: readonly THREE.BufferGeometry[]
  timber: THREE.MeshStandardMaterial
  tracker: ResourceTracker
  isJetty?: boolean
  wetEnds?: readonly number[]
}

type Material = THREE.MeshStandardMaterial
const up = new THREE.Vector3(0, 1, 0)

/** The physical deck is owned by terrain. These draw meshes follow its exact sampled points. */
export function buildRelationBridge({ style, deck, approachLength, pierBottom, groundHeight,
  railingSpans = [], endRamps = [], timber, tracker, isJetty = false, wetEnds = [] }: RelationBridgeOptions): THREE.Group {
  const group = new THREE.Group()
  group.name = `bridge-structure-${style.bridge}`
  const { length, width, widthAt, pointAt } = deck
  if (length <= .001 || width <= .001) {
    endRamps.forEach(geometry => geometry.dispose())
    return group
  }

  const material = (color: string, roughness: number, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness })
  const bridge = isJetty && style.bridge === 'masonry' ? 'plank' : style.bridge
  const metallic = bridge === 'grating' || bridge === 'concrete' || bridge === 'masonry'
  const frame = material(style.frame, metallic ? .54 : .87, metallic ? .42 : 0)
  const panel = bridge === 'plank' ? timber : material(style.panel, bridge === 'grating' ? .55 : .87, bridge === 'grating' ? .5 : 0)
  const trim = material(style.trim, metallic ? .55 : .83, metallic ? .56 : 0)
  const accent = material(style.accent, .80, bridge === 'grating' ? .28 : 0)
  for (const geometry of endRamps) {
    const mesh = new THREE.Mesh(geometry, panel)
    mesh.name = 'bridge-end-ramp'
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
  }
  const groups = new Map<string, { material: Material; name: string; parts: THREE.BufferGeometry[] }>()
  const add = (name: string, surface: Material, geometry: THREE.BufferGeometry, distance: number) => {
    const key = `${Math.floor(distance / 16)}/${name}/${surface.id}`
    let batch = groups.get(key)
    if (!batch) groups.set(key, batch = { material: surface, name, parts: [] })
    batch.parts.push(geometry)
  }
  const box = (name: string, surface: Material, at: THREE.Vector3, w: number, h: number, d: number, distance: number) => {
    if (Math.min(w, h, d) <= .001) return
    add(name, surface, new THREE.BoxGeometry(w, h, d).translate(at.x, at.y, at.z), distance)
  }
  const beam = (name: string, surface: Material, a: THREE.Vector3, b: THREE.Vector3, gauge: number, distance: number, round = false) => {
    const delta = b.clone().sub(a)
    const span = delta.length()
    if (span <= .001) return
    const shape = round ? new THREE.CylinderGeometry(gauge / 2, gauge / 2, span, 6)
      : new THREE.BoxGeometry(gauge, span, gauge)
    const shift = a.clone().lerp(b, .5)
    add(name, surface, shape.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, delta.divideScalar(span)))
      .translate(shift.x, shift.y, shift.z), distance)
  }
  const top = (distance: number, side = 0, height = 0) => pointAt(distance, side * widthAt(distance)).addScaledVector(up, height)
  const start = THREE.MathUtils.clamp(approachLength, 0, length * .45)
  const end = length - start
  const usable = end - start
  const sampleCount = THREE.MathUtils.clamp(Math.ceil(usable / (bridge === 'grating' ? .15 : .25)), 2, 384)
  const interval = usable / sampleCount
  const frameAt = (distance: number, offset: number, depth: number, long: number, wide: number) => {
    const forward = pointAt(distance + interval * .35).sub(pointAt(distance - interval * .35)).normalize()
    const cross = up.clone().cross(forward).normalize()
    const normal = forward.clone().cross(cross).normalize()
    const at = pointAt(distance, offset).addScaledVector(normal, -depth / 2)
    return new THREE.BoxGeometry(wide, depth, long)
      .applyMatrix4(new THREE.Matrix4().makeBasis(cross, normal, forward).setPosition(at))
  }

  if (bridge === 'concrete' || bridge === 'masonry') {
    const sections = THREE.MathUtils.clamp(Math.ceil(usable / 1.2), 2, 96)
    const depthAt = (t: number) => bridge === 'concrete' ? .26 : .26 + .54 * Math.abs(2 * t - 1) ** 1.5
    const vertices: number[] = [], normals: number[] = [], uv: number[] = []
    const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, distance: number) => {
      const normal = d.clone().sub(a).cross(b.clone().sub(a)).normalize()
      const coordinates = [[0, distance], [1, distance + 1], [1, distance], [0, distance], [0, distance + 1], [1, distance + 1]]
      for (const [index, p] of [a, c, b, a, d, c].entries()) {
        vertices.push(p.x, p.y, p.z)
        normals.push(normal.x, normal.y, normal.z)
        uv.push(...coordinates[index])
      }
    }
    let a, b, c, d
    for (let i = 0; i <= sections; i++) {
      const t = i / sections, distance = start + usable * t
      const left = top(distance, -.5), right = top(distance, .5)
      const lowLeft = left.clone().addScaledVector(up, -depthAt(t)), lowRight = right.clone().addScaledVector(up, -depthAt(t))
      if (a && b && c && d) {
        face(a, left, right, b, i)
        face(c, d, lowRight, lowLeft, i)
        face(a, c, lowLeft, left, i)
        face(b, right, lowRight, d, i)
      } else face(left, right, lowRight, lowLeft, 0)
      if (i === sections) face(right, left, lowLeft, lowRight, i)
      a = left; b = right; c = lowLeft; d = lowRight
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    add(bridge === 'concrete' ? 'bridge-concrete-slab' : 'bridge-masonry-arch', panel, geometry, start)
  } else {
    const partName = bridge === 'grating' ? 'bridge-grating-bars' : bridge === 'suspension' ? 'bridge-bamboo-treads' : 'bridge-deck-plank'
    for (let i = 0; i < sampleCount; i++) {
      const distance = start + (i + .5) * interval
      const tinted = i % 5 === 2 && bridge !== 'grating' ? accent : panel
      const depth = bridge === 'grating' ? .055 : bridge === 'suspension' ? .072 : .085
      const tread = interval * (bridge === 'grating' ? .47 : .94)
      add(partName, tinted, frameAt(distance, 0, depth, tread, widthAt(distance)), distance)
    }
  }

  for (const side of [-1, 1]) {
    const spans = THREE.MathUtils.clamp(Math.ceil(usable / .9), 2, 128)
    for (let i = 0; i < spans; i++) {
      const left = start + usable * i / spans, right = start + usable * (i + 1) / spans
      const under = bridge === 'concrete' ? -.22 : -.13
      beam('bridge-stringer', frame, top(left, side * .43, under), top(right, side * .43, under),
        bridge === 'grating' ? .105 : .145, left)
      if (bridge === 'grating') beam('bridge-steel-crossbrace', trim, top(left, side * .40, -.16), top(right, side * -.40, -.16), .052, left)
      if (bridge === 'masonry' && i % 2 === 0) {
        const at = top((left + right) / 2, side * .495, -.132)
        box('bridge-stone-voussoir', accent, at, .13, .22, .18, left)
      }
    }
    for (const fraction of [0.29, 0.71]) {
      const distance = fraction * length
      const at = top(distance, side * .37, -.18)
      const ground = groundHeight(at.x, at.z)
      const bottom = Math.min(ground ?? pierBottom, at.y)
      if (at.y - bottom > .08) {
        const foot = at.clone().setY(bottom)
        const dimension = Math.min(width * .22, bridge === 'masonry' || bridge === 'concrete' ? .38 : .23)
        beam('bridge-pier', frame, foot, at, dimension, distance, bridge === 'suspension')
        if (bridge === 'grating') beam('bridge-pier-brace', trim, foot, top(distance + .38, side * .37, -.18), .081, distance)
      }
    }
  }

  for (const { start: left, end: right, side } of railingSpans) {
    const span = right - left
    if (span < .04) continue
    const gauge = bridge === 'plank' || bridge === 'suspension' ? .10 : .067
    const railHeight = bridge === 'suspension' ? .82 : .78
    const count = THREE.MathUtils.clamp(Math.ceil(span / (bridge === 'masonry' ? .83 : 1.28)), 1, 96)
    const station = (t: number, height: number) => {
      const distance = left + span * t
      const offset = Math.max(0, widthAt(distance) / 2 - gauge * .8)
      return pointAt(distance, side * offset).addScaledVector(up, height)
    }
    for (let i = 0; i <= count; i++) {
      const t = i / count, distance = left + span * t
      beam('bridge-railing-post', frame, station(t, 0), station(t, railHeight + .045), gauge, distance, bridge === 'suspension')
      if (bridge === 'plank' || bridge === 'masonry') box('bridge-railing-cap', accent, station(t, railHeight + .049), gauge * 1.5, .065, gauge * 1.5, distance)
      if (i === count) continue
      const next = (i + 1) / count
      if (bridge === 'suspension') {
        for (const height of [.39, railHeight]) {
          const middle = (t + next) / 2
          beam('bridge-sagging-rope', trim, station(t, height), station(middle, height - .105), .037, distance, true)
          beam('bridge-sagging-rope', trim, station(middle, height - .105), station(next, height), .037, distance, true)
        }
        beam('bridge-rope-lashing', accent, station(t, .35), station(next, .69), .022, distance, true)
      } else {
        for (const height of bridge === 'masonry' ? [.23, railHeight] : [.46, railHeight]) {
          beam('bridge-railing-rail', trim, station(t, height), station(next, height), bridge === 'plank' ? .088 : .050, distance, bridge === 'grating')
        }
        if (bridge === 'masonry') for (const fraction of [.25, .5, .75]) {
          const at = THREE.MathUtils.lerp(t, next, fraction)
          beam('bridge-iron-baluster', frame, station(at, .23), station(at, railHeight), .03, distance, true)
        }
      }
    }
  }

  for (const distance of [0, length]) {
    beam('bridge-end-cap', accent, top(distance, -.48, -.072), top(distance, .48, -.072), .12, distance)
    if (!isJetty && (bridge === 'plank' || bridge === 'masonry' || bridge === 'concrete')) for (const side of [-1, 1]) {
      const position = distance ? length - start * .46 : start * .46
      const at = top(position, side * .43, -.027)
      const bottom = Math.min(at.y - .09, groundHeight(at.x, at.z) ?? pierBottom)
      const height = at.y - bottom
      if (height < .06) continue
      const abutment = Math.min(width * .19, .44)
      if (bridge === 'concrete') {
        box('bridge-concrete-abutment', panel, at.clone().setY((at.y + bottom) / 2), abutment, height, abutment, position)
      } else {
        const courses = Math.max(2, Math.min(8, Math.ceil(height / .22)))
        const step = height / courses
        for (let i = 0; i < courses; i++) {
          box('bridge-stone-abutment', i % 2 ? accent : trim,
            at.clone().setY(bottom + step * (i + .5)),
            abutment * (i % 2 ? .92 : 1), step - .008, abutment * (i % 2 ? .96 : 1), position)
        }
      }
    }
  }
  if (isJetty) for (const distance of wetEnds) for (const side of [-1, 1]) {
    const foot = top(distance, side * .40)
    beam('jetty-bollard', frame, foot, foot.clone().addScaledVector(up, .48), .13, distance, true)
  }

  for (const { name, material: surface, parts } of groups.values()) {
    const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts)
    if (parts.length > 1) parts.forEach(part => part.dispose())
    if (!geometry) continue
    geometry.computeBoundingSphere()
    const mesh = new THREE.Mesh(geometry, surface)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
  }
  return tracker.trackObject(group)
}
