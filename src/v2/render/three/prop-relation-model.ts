import * as THREE from 'three'
import { acceptsPropRelationGeometry, propJointSpanMm, propModuleKind, type BuiltProp3D, type PointMm, type PropJoinEndV2,
  type RelationStyle3D, type ResolvedPropV2 } from '@sceneweave/core'
import type { ResourceTracker } from './resource-tracker.js'

type Model = BuiltProp3D<THREE.Object3D>
type Finish = 'frame' | 'panel' | 'accent' | 'trim' | 'lamp' | 'leaf'
const defaults = { frame: '#5f4a40', panel: '#9e795a', accent: '#996460', trim: '#aa8960', light: '#ffc087', foliage: '#586f48', fitting: 'forged' } as const

const materialCache = new WeakMap<ResourceTracker, Map<string, THREE.MeshStandardMaterial>>()
const paletteCacheLimit = 64

function buildMaterials(tracker: ResourceTracker, prop: ResolvedPropV2, style: RelationStyle3D | undefined) {
  const palette = style ?? defaults
  let cache = materialCache.get(tracker)
  if (!cache) materialCache.set(tracker, cache = new Map())
  const light = prop.glow?.color ?? palette.light
  const metal = palette.fitting === 'conduit' || palette.fitting === 'ironwork' || palette.fitting === 'aluminium'
  const finishes = new Map<Finish, THREE.MeshStandardMaterial>()
  return (finish: Finish) => {
    const current = finishes.get(finish)
    if (current) return current
    const authored = finish === 'lamp' ? prop.glow?.color : finish === 'panel' ? prop.tint : undefined
    const tone = authored ?? (finish === 'lamp' ? light : finish === 'leaf' ? palette.foliage : palette[finish])
    const shininess = metal && (finish === 'frame' || finish === 'trim') ? .54 : 0
    const glowing = finish === 'lamp' && prop.glow !== null
    const key = `${finish}/${tone}/${shininess}/${glowing}`
    let material = authored ? undefined : cache.get(key)
    if (!material) {
      // The adapter registers the final mesh after selecting any detailed copy.
      material = new THREE.MeshStandardMaterial({ name: `module-${finish}`, color: tone, roughness: shininess ? .46 : .77,
        metalness: shininess, emissive: glowing ? light : '#000000', emissiveIntensity: glowing ? .8 : 0 })
      if (!authored) {
        if (cache.size >= paletteCacheLimit) cache.delete(cache.keys().next().value!)
        cache.set(key, material)
        material.addEventListener('dispose', () => { if (cache.get(key) === material) cache.delete(key) })
      }
    }
    finishes.set(finish, material)
    return material
  }
}

function sculpt(group: THREE.Group, material: ReturnType<typeof buildMaterials>) {
  const add = (name: string, geometry: THREE.BufferGeometry, finish: Finish, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geometry, material(finish))
    mesh.name = name
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
    return mesh
  }
  const box = (name: string, width: number, height: number, depth: number, x: number, y: number, z: number, finish: Finish) =>
    add(name, new THREE.BoxGeometry(width, height, depth), finish, x, y, z)
  const beam = (name: string, from: THREE.Vector3, to: THREE.Vector3, radius: number, finish: Finish, segments = 6) => {
    const axis = to.clone().sub(from), center = from.clone().lerp(to, .5)
    const mesh = add(name, new THREE.CylinderGeometry(radius, radius, axis.length(), segments), finish, center.x, center.y, center.z)
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize())
    return mesh
  }
  return { add, box, beam }
}

function same(a: THREE.Vector2, b: THREE.Vector2) { return a.x === b.x && a.y === b.y }

/** Closed top and bottom surfaces. Only the exterior perimeter receives side faces. */
function slab(polygon: THREE.Vector2[], sided: (a: THREE.Vector2, b: THREE.Vector2) => boolean, bottom: number, top: number) {
  const positions: number[] = [], uvs: number[] = [], index: number[] = []
  const push = (point: THREE.Vector2, y: number, u: number, v: number) => {
    positions.push(point.x, y, point.y)
    uvs.push(u, v)
  }
  const count = polygon.length
  for (const y of [bottom, top]) for (const point of polygon) push(point, y, point.x, point.y)
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(polygon, [])) index.push(a, b, c, a + count, c + count, b + count)
  const isCCW = THREE.ShapeUtils.area(polygon) > 0
  for (const [i, a] of polygon.entries()) {
    const b = polygon[(i + 1) % count]
    if (!sided(a, b)) continue
    const start = positions.length / 3, length = a.distanceTo(b), height = top - bottom
    push(a, bottom, 0, 0); push(a, top, 0, height); push(b, top, length, height); push(b, bottom, length, 0)
    if (isCCW) index.push(start, start + 1, start + 2, start, start + 2, start + 3)
    else index.push(start, start + 2, start + 1, start, start + 3, start + 2)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  return geometry
}

function localPoint(prop: ResolvedPropV2, point: PointMm) {
  const yaw = prop.rotationDeg * Math.PI / 180, divisor = 1000 * (prop.scale ?? 1)
  const dx = (point.x - prop.positionMm.x) / divisor, dy = (point.y - prop.positionMm.y) / divisor
  return new THREE.Vector2(dx * Math.cos(yaw) + dy * Math.sin(yaw), (-dx * Math.sin(yaw) + dy * Math.cos(yaw)) * (prop.mirrored ? -1 : 1))
}

function furniture(prop: ResolvedPropV2, model: ReturnType<typeof sculpt>, kind: string) {
  const depth = prop.sizeMm.depth / 1000, height = prop.sizeMm.height / 1000
  const start = prop.joint?.ends.start, end = prop.joint?.ends.end
  const divisor = 1000 * (prop.scale ?? 1)
  const [startMm, endMm] = propJointSpanMm(prop)
  const left = startMm / divisor, right = endMm / divisor
  const span = right - left, center = (left + right) / 2
  const body = [new THREE.Vector2(left, -depth / 2), new THREE.Vector2(right, -depth / 2),
    new THREE.Vector2(right, depth / 2), new THREE.Vector2(left, depth / 2)]
  const frame = Math.min(.065, span / 6, depth / 6, height / 7)
  const board = Math.min(.068, depth / 7, height / 8)
  const surfaces = kind === 'fence' ? [.32, .68, .94] : kind === 'bookcase' ? [.08, .32, .57, .80, .98]
    : kind === 'shelf' ? [.10, .40, .70, .98] : kind === 'stall' ? [.48, .98] : [.98]
  const closure = (a: THREE.Vector2, b: THREE.Vector2) => !(a.x === b.x && (a.x === left ? start : end))
  const joins = [start, end].filter((join): join is PropJoinEndV2 & { polygonMm: PointMm[] } => Boolean(join?.polygonMm))
    .map(join => ({ join, polygon: join.polygonMm.map(point => localPoint(prop, point)),
      edges: join.exposedEdgesMm?.map(([a,b]) => [localPoint(prop, a), localPoint(prop, b)]) ?? [] }))
  for (const ratio of surfaces) {
    const top = ratio * height
    model.add('module-surface', slab(body, closure, top - board, top), kind === 'stall' && ratio > .9 ? 'accent' : 'panel')
    for (const { join, polygon, edges } of joins) {
      const mesh = model.add(join.turn === 'corner' ? 'module-corner' : 'module-splice', slab(polygon,
        (a, b) => edges.some(([u,v]) => same(a, u) && same(b, v) || same(a, v) && same(b, u)), top - board, top),
      kind === 'stall' && ratio > .9 ? 'accent' : 'panel')
      mesh.userData.relationKey = join.relationKey
    }
  }
  for (const [joint, x] of [[start, left + frame / 2], [end, right - frame / 2]] as const) {
    if (joint) continue
    if (kind === 'bookcase' || kind === 'counter' || kind === 'shelf') {
      model.box('module-end-panel', frame, height - board, depth, x, (height - board) / 2, 0, 'frame')
    } else if (kind === 'fence') {
      model.box('module-end-post', frame * 1.45, height, depth * 1.12, x, height / 2, 0, 'frame')
    } else for (const z of [-depth / 2 + frame, depth / 2 - frame]) {
      model.box('module-end-leg', frame, height * .95, frame, x, height * .475, z, 'frame')
    }
  }
  if (kind === 'bookcase' || kind === 'counter') model.box('module-back-panel', span, height - board, frame, center, (height - board) / 2, -depth / 2 + frame / 2, 'frame')
  if (kind === 'fence') for (const { join, polygon } of joins) {
    if (join.turn !== 'corner') continue
    const center = polygon.reduce((sum, point) => sum.add(point), new THREE.Vector2()).divideScalar(polygon.length)
    model.box('module-corner-post', frame * 1.65, height, frame * 1.65, center.x, height / 2, center.y, 'frame')
  }
}

function fixture(prop: ResolvedPropV2, model: ReturnType<typeof sculpt>, kind: string, style: RelationStyle3D | undefined): Model['lights'] {
  const w = prop.sizeMm.width / 1000, d = prop.sizeMm.depth / 1000, h = prop.sizeMm.height / 1000
  const onHost = !!(prop.mount || prop.pinnedMount)
  const fitting = style?.fitting ?? defaults.fitting
  const back = -d / 2
  if (kind === 'lamp') {
    const bulbY = onHost ? h * .6 : h * .86
    const bulbZ = onHost ? d * .18 : 0
    const radius = Math.min(w * .22, d * .25, h * .20)
    const plate = Math.min(d * .13, .045)
    const bridge = (prop.mount?.kind ?? prop.pinnedMount) === 'bridge-post'
    if (onHost) {
      const gothic = fitting === 'forged' || fitting === 'ironwork'
      model.box(bridge ? 'bridge-lamp-post-bracket' : 'lamp-wall-plate', w * .27, h * (gothic ? .55 : .38), plate, 0, bulbY, back + plate / 2, 'frame')
      model.beam('lamp-arm', new THREE.Vector3(0, bulbY + radius, back), new THREE.Vector3(0, bulbY + radius, bulbZ), radius * .20, 'trim')
      if (gothic || fitting === 'rope') model.beam('lamp-diagonal-brace', new THREE.Vector3(0, bulbY - radius, back),
        new THREE.Vector3(0, bulbY + radius * .65, bulbZ), radius * .1, 'frame')
    } else {
      model.box('lamp-base', w * .56, h * .045, d * .56, 0, h * .0225, 0, 'frame')
      model.beam('lamp-post', new THREE.Vector3(0, h * .035, 0), new THREE.Vector3(0, bulbY, 0), radius * .23, 'frame')
    }
    const segments = fitting === 'aluminium' ? 12 : fitting === 'conduit' ? 8 : 4
    const lamp = model.add('module-lamp-core', new THREE.CylinderGeometry(radius * .88, radius, radius * 1.45, segments), 'lamp', 0, bulbY, bulbZ)
    lamp.castShadow = false
    model.add('module-lamp-cap', new THREE.CylinderGeometry(radius * .38, radius * 1.21, radius * .48, segments), 'trim', 0, bulbY + radius * .94, bulbZ)
    model.add('module-lamp-rim', new THREE.CylinderGeometry(radius * 1.06, radius * .74, radius * .25, segments), 'frame', 0, bulbY - radius * .80, bulbZ)
    if (prop.glow === null) return
    const point = prop.mount?.lightPositionMm
    const xy = point && localPoint(prop, point)
    return [{ x: xy?.x ?? 0, y: point ? (point.elevationMm - prop.elevationMm) / (1000 * (prop.scale ?? 1)) : bulbY,
      z: xy?.y ?? bulbZ, color: prop.glow?.color ?? style?.light ?? defaults.light, intensity: prop.glow?.intensity ?? 1.3,
      distance: prop.glow ? prop.glow.radiusMm / 1000 : 6.5, flicker: prop.glow?.flicker ?? .06 }]
  }
  const bar = Math.min(.055, w * .10, d * .35)
  if (kind === 'sign') {
    model.box('sign-bracket', w * .76, h * .10, d * .64, 0, h * .84, back + d * .34, 'frame')
    model.box('signboard', w * .91, h * .73, bar * .78, 0, h * .45, d * .26, 'panel')
    for (const edge of [-1, 1]) model.box('sign-edge', w * .94, bar * .45, bar, 0, h * (.45 + edge * .36), d * .26, 'trim')
    model.box('sign-inlay', w * .54, h * .074, bar * .22, 0, h * .46, d * .26 + bar * .45, 'accent')
  } else if (kind === 'flag') {
    model.beam('banner-arm', new THREE.Vector3(-w * .49, h * .96, 0), new THREE.Vector3(w * .49, h * .96, 0), bar * .42, 'trim')
    const banner = new THREE.Shape()
    banner.moveTo(-w * .41, h * .95);banner.lineTo(w * .41, h * .95);banner.lineTo(w * .39, h * .08)
    banner.lineTo(0, h * .20);banner.lineTo(-w * .39, h * .08);banner.closePath()
    model.add('banner-cloth', new THREE.ExtrudeGeometry(banner, { depth: Math.min(.018, bar * .45), bevelEnabled: false }), 'accent', 0, 0, d * .16)
    model.box('banner-wall-block', w * .33, bar, d * .72, 0, h * .96, back + d * .36, 'frame')
  } else {
    model.box('flower-box', w, h * .43, d * .84, 0, h * .25, d * .075, 'panel')
    model.box('flower-box-trim', w * 1.02, h * .085, d * .87, 0, h * .46, d * .075, 'trim')
    for (let i = 0; i < 5; i++) {
      const x = w * (i / 5 - .4), radius = Math.min(w * .122, d * .36)
      model.add('flower-box-leaves', new THREE.IcosahedronGeometry(radius, 1), 'leaf', x, h * (.62 + .055 * (i % 2)), 0)
      model.add('flower-box-bloom', new THREE.IcosahedronGeometry(radius * .50, 0), 'accent', x + radius * .16, h * .82, radius * .16)
    }
  }
}

export function buildPropRelationModel(prop: ResolvedPropV2, style: RelationStyle3D | undefined, tracker: ResourceTracker): Model | undefined {
  const kind = propModuleKind(prop)
  if (!kind || !acceptsPropRelationGeometry(prop) || !prop.moduleKind && !prop.joint && !prop.mount && !prop.pinnedMount) return
  const object = new THREE.Group()
  object.name = `prop-module-${kind}`
  const model = sculpt(object, buildMaterials(tracker, prop, style))
  if (kind === 'lamp' || kind === 'sign' || kind === 'flag' || kind === 'flower-box') return { object, lights: fixture(prop, model, kind, style) }
  furniture(prop, model, kind)
  return { object }
}
