import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { WATERFRONT_DECK_THICKNESS_MM, type DerivedWaterfrontV2, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { addMesh, footprintRing, ringStrip, surfaceGeometry, surfaceMaterial } from './architecture.js'
import type { PackResolver } from './pack-context.js'
import type { ResourceTracker } from './resource-tracker.js'

const up = new THREE.Vector3(0, 1, 0)
const slabDepth = WATERFRONT_DECK_THICKNESS_MM / 1000
const floorPoint = (point: PointMm, height: number) => new THREE.Vector3(point.x / 1000, height, point.y / 1000)

function boardBetween(a: THREE.Vector3, b: THREE.Vector3, width: number, depth: number) {
  const delta = b.clone().sub(a)
  if (delta.lengthSq() < 1e-6) return
  const axis = delta.clone().normalize()
  const cross = Math.abs(axis.y) < .98 ? new THREE.Vector3().crossVectors(up, axis).normalize() : new THREE.Vector3(1, 0, 0)
  const vertical = new THREE.Vector3().crossVectors(axis, cross).normalize()
  const matrix = new THREE.Matrix4().makeBasis(cross, vertical, axis)
  matrix.setPosition(a.clone().add(b).multiplyScalar(.5))
  return new THREE.BoxGeometry(width, depth, delta.length()).applyMatrix4(matrix)
}

function solidPost(center: THREE.Vector3, height: number, width: number, round: boolean, taper = 1) {
  const geometry = round ? new THREE.CylinderGeometry(width * taper / 2, width / 2, height, 7)
    : new THREE.BoxGeometry(width, height, width)
  return geometry.translate(center.x, center.y, center.z)
}

export function* mountWaterfronts(group: THREE.Group, view: WorldViewV2, packFor: PackResolver, tracker: ResourceTracker,
  bedAt: (sourceId: string, x: number, z: number) => number | undefined) {
  const styles = new Map<string, ReturnType<typeof createWaterfrontMaterials>>()
  for (const pier of view.derivedRelations?.waterfronts ?? []) {
    const pack = packFor(pier.packId)
    let materials = styles.get(pack.id)
    if (!materials) {
      materials = createWaterfrontMaterials(pack, tracker)
      styles.set(pack.id, materials)
    }
    buildWaterfront(group, pier, tracker, bedAt, materials)
    yield
  }
}

function createWaterfrontMaterials(pack: ReturnType<PackResolver>, tracker: ResourceTracker) {
  const style = pack.getRelationStyle?.()
  const kind = style?.pier ?? 'timber'
  const finish = pack.getSurfaceMaterial(THREE, kind === 'glass' ? 'stone-floor' : 'bridge-timber')
  const standard = (color: string, roughness: number, metalness = 0) =>
    tracker.trackMaterial(new THREE.MeshStandardMaterial({ color, roughness, metalness }))
  const plated = kind === 'steel' || kind === 'glass'
  return {
    kind,
    deck: kind === 'steel' ? standard(style!.panel, .43, .72) : surfaceMaterial(finish, tracker),
    frame: standard(style?.frame ?? '#62452d', plated ? .43 : .89, plated ? .54 : 0),
    trim: standard(style?.trim ?? '#a37a54', plated ? .37 : .74, plated ? .42 : 0),
    railPanel: kind === 'glass' ? tracker.trackMaterial(new THREE.MeshStandardMaterial({
      color: style!.panel, roughness: .19, metalness: .26, transparent: true, opacity: .32, depthWrite: false,
    })) : undefined,
    repeat: finish.repeatMeters,
  }
}

function buildWaterfront(group: THREE.Group, pier: DerivedWaterfrontV2, tracker: ResourceTracker,
  bedAt: (sourceId: string, x: number, z: number) => number | undefined, materials: ReturnType<typeof createWaterfrontMaterials>) {
  const { deck, frame, trim, railPanel, kind } = materials
  const parent = new THREE.Group()
  parent.name = `waterfront-${kind}`
  parent.userData.roomId = pier.roomId
  parent.userData.packId = pier.packId
  parent.userData.waterfrontId = pier.id
  parent.userData.pickTarget = { kind: 'room', id: pier.roomId }
  const top = pier.elevationMm / 1000
  const parts = new Map<THREE.Material, THREE.BufferGeometry[]>()
  const append = (geometry: THREE.BufferGeometry | undefined, material: THREE.Material) => {
    if (!geometry) return
    const existing = parts.get(material)
    if (existing) existing.push(geometry)
    else parts.set(material, [geometry])
  }
  for (const platform of pier.platforms) {
    const rings = [footprintRing(platform.outerMm), ...platform.holesMm.map(footprintRing)]
    append(surfaceGeometry(rings, top, materials.repeat), deck)
    for (const ring of rings) append(ringStrip(ring, ring, top - slabDepth, top, materials.repeat), frame)
  }
  for (const { polygon, elevationMm } of pier.steps ?? []) {
    const rings = [footprintRing(polygon.outerMm), ...polygon.holesMm.map(footprintRing)]
    const tread = elevationMm / 1000
    append(surfaceGeometry(rings, tread, materials.repeat), deck)
    for (const ring of rings) append(ringStrip(ring, ring, top, tread, materials.repeat), frame)
  }
  for (const support of pier.supports) {
    const { positionMm, waterSourceId } = support
    const base = bedAt(waterSourceId, positionMm.x / 1000, positionMm.y / 1000)
    if (base === undefined || base >= top - slabDepth) continue
    const height = top - slabDepth - base + .045
    const center = floorPoint(positionMm, top - slabDepth - height / 2)
    const width = support.sizeMm / 1000
    if (kind === 'steel') {
      for (const sign of [-1, 1]) {
        append(new THREE.BoxGeometry(width, height, width * .18).translate(center.x, center.y, center.z + sign * width * .40), frame)
      }
      append(new THREE.BoxGeometry(width * .22, height, width).translate(center.x, center.y, center.z), frame)
    } else if (kind === 'bamboo') {
      for (const sign of [-1, 1]) {
        const cane = center.clone().add(new THREE.Vector3(sign * width * .24, 0, sign * width * .19))
        append(solidPost(cane, height, width * .55, true, .88), frame)
      }
    } else append(solidPost(center, height, width, kind === 'weathered' || kind === 'glass', .90), frame)
    append(solidPost(floorPoint(positionMm, top - slabDepth - .045), .09, width * 1.28, kind === 'bamboo'), trim)
    if (kind === 'weathered' || kind === 'glass') append(solidPost(
      floorPoint(positionMm, base + Math.min(.27, height * .23)), Math.min(.54, height * .46), width * 1.30, true, .88,
    ), trim)
  }
  const railHeight = kind === 'glass' ? 1.02 : .89
  const stations = new Set<string>()
  for (const { startMm, endMm } of pier.rails) {
    const start = floorPoint(startMm, top), end = floorPoint(endMm, top)
    const distance = start.distanceTo(end)
    const segments = Math.ceil(distance / 1.45)
    const post = kind === 'bamboo' ? .085 : .072
    for (let i = 0; i <= segments; i++) {
      const foot = start.clone().lerp(end, i / segments)
      const key = JSON.stringify([Math.round(foot.x * 1000), Math.round(foot.z * 1000)])
      if (stations.has(key)) continue
      stations.add(key)
      append(solidPost(foot.setY(top + railHeight / 2), railHeight, post, kind === 'bamboo'), frame)
    }
    append(boardBetween(start.clone().setY(top + railHeight), end.clone().setY(top + railHeight), post * 1.08, .067), trim)
    if (railPanel) {
      append(boardBetween(start.clone().setY(top + railHeight * .55), end.clone().setY(top + railHeight * .55), .024, railHeight * .72), railPanel)
    } else {
      const tier = kind === 'bamboo' ? .48 : .40
      append(boardBetween(start.clone().setY(top + railHeight * tier), end.clone().setY(top + railHeight * tier),
        kind === 'bamboo' ? .031 : .047, kind === 'bamboo' ? .032 : .054), frame)
    }
  }
  for (const { startMm, endMm } of pier.entrances) {
    append(boardBetween(floorPoint(startMm, top + .006), floorPoint(endMm, top + .006), .19, .014), trim)
  }
  for (const [material, geometries] of parts) {
    const first = geometries[0]
    const geometry = geometries.length === 1 ? first : mergeGeometries(geometries)
    if (geometry !== first) geometries.forEach(item => item.dispose())
    if (geometry) addMesh(parent, 'waterfront-structure', tracker.trackGeometry(geometry), material)
  }
  if (parent.children.length) group.add(parent)
}
