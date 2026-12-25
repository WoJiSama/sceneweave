import * as THREE from 'three'
import { excavationTopMm, matchesConstructionSite, pointInPolygonMm, propRotationAxes } from '@sceneweave/core'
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
  /** The editor needs a candidate on the active floor even over empty space.
   * The support policy determines whether the candidate can be committed. */
  previewVoid?: boolean
}

export interface PropPlacement3D {
  kind: Exclude<PropPlacementMode3D, 'auto'>
  positionMm: PointMm
  /** Elevation as stored on a prop, including the floor datum. */
  elevationMm: number
  /** Absolute scene height for drawing a placement preview over relief. */
  worldElevationMm: number
  /** The physical hit disambiguates overlapping rooms and the ground above. */
  site?: Id | null
  roomId?: Id
  targetId?: Id
  rotationDeg?: number
  void?: true
}

export interface PropPlacementResolution3D {
  placement: PropPlacement3D | null
  reason?: string
}

export const PLACEMENT_REJECT_REASONS = {
  outOfBounds: '落点超出地图边界，请在地图范围内放置。',
  roofOrWater: '请将物件放在平整屋面、楼板或地面上。',
  steepGround: '此处坡度过陡，无法平稳放置物件。',
  tiltedPropTop: '目标物件顶面不平，无法叠放。',
  modeMismatch: '当前放置模式与所指表面不匹配，可切换贴地/贴墙/桌面模式。',
} as const

const groundSurfaces = new Set([
  'excavation-shell', 'exposed-rock',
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
  terrain: Pick<TerrainProviderV2, 'getGroundHeightAt'> | undefined, targetId?: Id, rotationDeg?: number): PropPlacementResolution3D {
  const positionMm = { x: Math.round(point.x * 1000) + 0, y: Math.round(point.z * 1000) + 0 }
  const { x, y, width, height } = view.boundsMm
  if (positionMm.x < x || positionMm.y < y || positionMm.x > x + width || positionMm.y > y + height) {
    return { placement: null, reason: PLACEMENT_REJECT_REASONS.outOfBounds }
  }
  const surfaceElevationMm = point.y * 1000
  const selectedRoom = kind === 'ground' ? view.rooms.find(room => room.id === targetId) : undefined
  let site: Id | null | undefined
  if (view.excavations?.length) {
    const cut = view.excavations.find(c => c.id === targetId)
    if (cut && cut.floorId !== view.floor.id) {
      return { placement: null, reason: '请切换到洞腔所属楼层后再放置。' }
    }
    const physical = cut ?? view.excavations.find(c => c.floorId === view.floor.id && (selectedRoom
      ? c.id === selectedRoom.spaceId
      : surfaceElevationMm + 1 >= c.bottomElevationMm && surfaceElevationMm < excavationTopMm(c, positionMm)
        && pointInPolygonMm(positionMm, c.polygonMm)))
    site = physical?.id ?? null
  }
  const room = selectedRoom ?? view.rooms.reduce<WorldViewV2['rooms'][number] | undefined>((highest, candidate) =>
    matchesConstructionSite(candidate, site, view.excavations)
      && candidate.elevationMm <= surfaceElevationMm + 0.5 && (!highest || candidate.elevationMm >= highest.elevationMm)
      && pointInPolygonMm(positionMm, candidate.polygonMm) ? candidate : highest, undefined)
  const worldElevationMm = selectedRoom?.elevationMm ?? Math.round(surfaceElevationMm)
  // The prop adapter adds terrain height to floor-relative elevation for outdoor props.
  const elevationMm = terrain && !room && !site
    ? view.floor.elevationMm + Math.round(surfaceElevationMm - terrain.getGroundHeightAt(positionMm.x / 1000, positionMm.y / 1000, undefined, worldElevationMm) * 1000)
    : worldElevationMm
  return { placement: { kind, positionMm, elevationMm, worldElevationMm, roomId: room?.id, targetId, rotationDeg,
    ...(site !== undefined && { site }) } }
}

export function resolveSurfacePlacementWithReason(raycaster: THREE.Raycaster, root: THREE.Object3D, view: WorldViewV2,
  terrain: Pick<TerrainProviderV2, 'getGroundHeightAt'> | undefined, options: PropPlacementOptions3D = {}): PropPlacementResolution3D {
  if (view.audience !== 'gm') return { placement: null, reason: '仅主持人视角可放置物件。' }
  const { mode = 'auto', sizeMm, scale = 1, rotationDeg = 0, ignorePropId } = options
  const depth = (sizeMm?.depth ?? 0) * scale
  const width = (sizeMm?.width ?? sizeMm?.depth ?? 0) * scale
  if (![depth, width, scale, rotationDeg].every(Number.isFinite) || scale <= 0 || depth < 0 || width < 0) {
    return { placement: null, reason: '放置尺寸或旋转参数无效。' }
  }
  const heading = (rotationDeg % 360 + 360) % 360
  const hits = mode === 'ground' || mode === 'wall'
    ? raycaster.intersectObjects(root.children.filter(child => child.userData.entity?.kind !== 'prop'))
    : raycaster.intersectObject(root)
  let firstRejectReason: string | undefined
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
    if (object.name === 'water-surface') return { placement: null, reason: PLACEMENT_REJECT_REASONS.roofOrWater }
    const normal = surfaceNormal(hit)
    if (!normal || normal.dot(raycaster.ray.direction) >= 0) continue
    if (roof) {
      if ((mode === 'surface' || mode === 'auto') && normal.y >= .72 && /deck|terrace|roof-slab/.test(object.name)) {
        return placementAt(view, point, 'surface', terrain, object.userData.roomId, heading)
      }
      return { placement: null, reason: PLACEMENT_REJECT_REASONS.roofOrWater }
    }

    if (propId !== undefined) {
      if (mode === 'surface' || mode === 'auto') {
        return normal.y >= 0.72
          ? placementAt(view, point, 'surface', terrain, propId, heading)
          : { placement: null, reason: PLACEMENT_REJECT_REASONS.tiltedPropTop }
      }
      firstRejectReason ??= PLACEMENT_REJECT_REASONS.modeMismatch
      continue
    }
    if (object.userData.wallPart) {
      if (mode === 'wall' || mode === 'auto') {
        if (Math.abs(normal.y) > 0.05) return { placement: null, reason: PLACEMENT_REJECT_REASONS.modeMismatch }
        const outward = new THREE.Vector3(normal.x, 0, normal.z).normalize()
        const wallHeading = THREE.MathUtils.radToDeg(Math.atan2(-outward.x, outward.z))
        const { cos, sin } = propRotationAxes(heading)
        const halfDepthM = (Math.abs(cos) * depth + Math.abs(sin) * width) / 2000
        const facing = (wallHeading + heading + 360) % 360
        return placementAt(view, point.clone().addScaledVector(outward, halfDepthM), 'wall', terrain, object.userData.wallId, facing)
      }
      firstRejectReason ??= PLACEMENT_REJECT_REASONS.modeMismatch
      continue
    }
    if (groundSurfaces.has(object.name)) {
      if (object.name === 'excavation-shell' && (options.sculpt || normal.y < .35)) {
        return { placement: null, reason: options.sculpt ? '请在地表塑形，洞内尺寸可在凿岩工具中调整。' : PLACEMENT_REJECT_REASONS.steepGround }
      }
      if (normal.y < (options.sculpt ? 0 : 0.35)) {
        firstRejectReason ??= PLACEMENT_REJECT_REASONS.steepGround
        continue
      }
      if (mode !== 'ground' && mode !== 'auto') return { placement: null, reason: PLACEMENT_REJECT_REASONS.modeMismatch }
      const targetId = object.userData.roomId ?? object.userData.terrainId ?? object.userData.pathId
      return placementAt(view, point, 'ground', terrain, targetId, heading)
    }
  }
  if (!firstRejectReason && options.previewVoid && (mode === 'ground' || mode === 'auto')) {
    const point = raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -view.floor.elevationMm / 1000),
      new THREE.Vector3())
    if (point) {
      const candidate = placementAt(view, point, 'ground', undefined, undefined, heading)
      if (candidate.placement) candidate.placement.void = true
      return candidate
    }
  }
  return { placement: null, reason: firstRejectReason ?? PLACEMENT_REJECT_REASONS.outOfBounds }
}

export function pickPropPlacement3D(raycaster: THREE.Raycaster, root: THREE.Object3D, view: WorldViewV2,
  terrain: Pick<TerrainProviderV2, 'getGroundHeightAt'> | undefined, options: PropPlacementOptions3D = {}): PropPlacement3D | null {
  return resolveSurfacePlacementWithReason(raycaster, root, view, terrain, options).placement
}
