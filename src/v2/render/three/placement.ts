import * as THREE from 'three'
import { pointInPolygonMm, propRotationAxes } from '@sceneweave/core'
import type { Id, PointMm, WorldViewV2 } from '@sceneweave/core'
import type { TerrainProviderV2 } from '@sceneweave/terrain'

export type PropPlacementMode3D = 'auto' | 'ground' | 'surface' | 'wall'

export interface PropPlacementOptions3D {
  mode?: PropPlacementMode3D
  sizeMm?: { width?: number; depth: number }
  scale?: number
  /** Heading on horizontal surfaces and an offset from the outward heading on a wall. */
  rotationDeg?: number
  ignorePropId?: Id
  /** Steep ground remains editable even where it cannot support a prop. */
  sculpt?: boolean
}

export interface PropPlacement3D {
  kind: Exclude<PropPlacementMode3D, 'auto'>
  positionMm: PointMm
  /** Elevation as stored on a prop, including the floor datum. */
  elevationMm: number
  /** Absolute scene height for drawing a placement preview over relief. */
  worldElevationMm: number
  roomId?: Id
  targetId?: Id
  rotationDeg?: number
}

const groundSurfaces = new Set([
  'room-floor', 'terrain-ground', 'sloped-ground-skirt', 'road-ribbon', 'road-soft-edges', 'bridge-deck-plank',
  'bridge-end-ramp', 'stair-tread', 'ramp-wedge', 'plinth-upper-edge',
])

function surfaceNormal(hit: THREE.Intersection): THREE.Vector3 | undefined {
  const face = hit.face
  if (!face) return
  const object = hit.object
  let worldMatrix = object.matrixWorld
  if (object instanceof THREE.InstancedMesh && hit.instanceId !== undefined) {
    worldMatrix = new THREE.Matrix4()
    object.getMatrixAt(hit.instanceId, worldMatrix)
    worldMatrix.premultiply(object.matrixWorld)
  }
  return face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(worldMatrix))
}

function placementAt(view: WorldViewV2, point: THREE.Vector3, kind: PropPlacement3D['kind'],
  terrain: Pick<TerrainProviderV2, 'getGroundHeightAt'> | undefined, targetId?: Id, rotationDeg?: number): PropPlacement3D | null {
  const positionMm = { x: Math.round(point.x * 1000) + 0, y: Math.round(point.z * 1000) + 0 }
  const { x, y, width, height } = view.boundsMm
  if (positionMm.x < x || positionMm.y < y || positionMm.x > x + width || positionMm.y > y + height) return null
  const surfaceElevationMm = point.y * 1000
  const selectedRoom = kind === 'ground' ? view.rooms.find(room => room.id === targetId) : undefined
  const room = selectedRoom ?? view.rooms.reduce<WorldViewV2['rooms'][number] | undefined>((highest, candidate) =>
    candidate.elevationMm <= surfaceElevationMm + 0.5 && (!highest || candidate.elevationMm >= highest.elevationMm)
      && pointInPolygonMm(positionMm, candidate.polygonMm) ? candidate : highest, undefined)
  const worldElevationMm = selectedRoom?.elevationMm ?? Math.round(surfaceElevationMm)
  // The prop adapter adds terrain height to floor-relative elevation for outdoor props.
  const elevationMm = terrain && !room
    ? view.floor.elevationMm + Math.round(surfaceElevationMm - terrain.getGroundHeightAt(positionMm.x / 1000, positionMm.y / 1000) * 1000)
    : worldElevationMm
  return { kind, positionMm, elevationMm, worldElevationMm, roomId: room?.id, targetId, rotationDeg }
}

export function pickPropPlacement3D(raycaster: THREE.Raycaster, root: THREE.Object3D, view: WorldViewV2,
  terrain: Pick<TerrainProviderV2, 'getGroundHeightAt'> | undefined, options: PropPlacementOptions3D = {}): PropPlacement3D | null {
  if (view.audience !== 'gm') return null
  const { mode = 'auto', sizeMm, scale = 1, rotationDeg = 0, ignorePropId } = options
  const depth = (sizeMm?.depth ?? 0) * scale
  const width = (sizeMm?.width ?? sizeMm?.depth ?? 0) * scale
  if (![depth, width, scale, rotationDeg].every(Number.isFinite) || scale <= 0 || depth < 0 || width < 0) return null
  const heading = (rotationDeg % 360 + 360) % 360
  const hits = mode === 'ground' || mode === 'wall'
    ? raycaster.intersectObjects(root.children.filter(child => child.userData.entity?.kind !== 'prop'))
    : raycaster.intersectObject(root)
  for (const hit of hits) {
    const { object, point } = hit
    if (!(object instanceof THREE.Mesh)) continue
    const material = Array.isArray(object.material) ? object.material[hit.face?.materialIndex ?? 0] : object.material
    if (!material?.visible || material.opacity === 0) continue
    let concealed = false, roof = false
    let propId: Id | undefined
    for (let node: THREE.Object3D | null = object; node && node !== root; node = node.parent) {
      if (!node.visible || node.userData.privacyMask || node.userData.ignorePlacement || node.name === 'glb-loading-placeholder') {
        concealed = true
        break
      }
      if (node.userData.roofGroup) roof = true
      if (node.parent === root && node.userData.entity?.kind === 'prop') propId = node.userData.entity.id
    }
    if (concealed || object.name === 'window-pane' || (propId !== undefined && propId === ignorePropId)) continue
    if (roof || object.name === 'water-surface') return null
    const normal = surfaceNormal(hit)
    if (!normal || normal.dot(raycaster.ray.direction) >= 0) continue

    if (propId !== undefined) {
      if (mode === 'surface' || mode === 'auto') {
        return normal.y >= 0.72 ? placementAt(view, point, 'surface', terrain, propId, heading) : null
      }
      continue
    }
    if (object.userData.wallPart) {
      if (mode === 'wall' || mode === 'auto') {
        if (Math.abs(normal.y) > 0.05) return null
        const outward = new THREE.Vector3(normal.x, 0, normal.z).normalize()
        const wallHeading = THREE.MathUtils.radToDeg(Math.atan2(-outward.x, outward.z))
        const { cos, sin } = propRotationAxes(heading)
        const halfDepthM = (Math.abs(cos) * depth + Math.abs(sin) * width) / 2000
        const facing = (wallHeading + heading + 360) % 360
        return placementAt(view, point.clone().addScaledVector(outward, halfDepthM), 'wall', terrain, object.userData.wallId, facing)
      }
      continue
    }
    if (groundSurfaces.has(object.name) && normal.y >= (options.sculpt ? 0 : 0.35)) {
      if (mode !== 'ground' && mode !== 'auto') return null
      const targetId = object.userData.roomId ?? object.userData.terrainId ?? object.userData.pathId
      return placementAt(view, point, 'ground', terrain, targetId, heading)
    }
  }
  return null
}
