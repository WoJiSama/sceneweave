import * as THREE from 'three'
import {
  DEFAULT_STOREY_HEIGHT_MM, MAX_STOREY_HEIGHT_MM, MIN_STOREY_HEIGHT_MM,
  MAX_ROUND_TOWER_RADIUS_MM, MIN_ROUND_TOWER_RADIUS_MM, type PointMm,
} from '@sceneweave/core'
import { ResourceTracker } from './resource-tracker.js'

export type GizmoHandleKind3D =
  | 'storey-height'
  | 'edge-stretch'
  | 'tower-radius'
  | 'rotate-arc'
  | 'wall-height'
  | 'path-width'
  | 'prop-rotate'
  | 'prop-elevation'

export interface GizmoHandleMeta3D {
  kind: GizmoHandleKind3D
  entityKind: 'room' | 'wall' | 'path' | 'prop'
  entityId: string
  buildingId?: string
  edgeIndex?: number
  /** World-space origin in metres */
  originM: [number, number, number]
  /** Unit drag axis in world space (for 1D axis/normal drags) */
  axisM?: [number, number, number]
  /** Reference center in world XZ metres (for rotation or radial drags) */
  pivotM?: [number, number, number]
  /** Initial entity metric (e.g. storeys, wallHeightMm, radiusMm, widthMm, rotationDeg, elevationMm) */
  initialValue: number
  /** Optional secondary metric (e.g. storeyHeightMm) */
  stepMetric?: number
}

export type GizmoTargetSpec3D =
  | {
      kind: 'room'
      id: string
      buildingId?: string
      polygonMm: PointMm[]
      elevationMm: number
      wallTopMm: number
      storeys: number
      storeyHeightMm: number
      tower?: { centerMm: PointMm; radiusMm: number }
    }
  | {
      kind: 'wall'
      id: string
      startMm: PointMm
      endMm: PointMm
      elevationMm: number
      heightMm: number
    }
  | {
      kind: 'path'
      id: string
      centerlineMm: PointMm[]
      elevationMm: number
      widthMm: number
    }
  | {
      kind: 'prop'
      id: string
      positionMm: PointMm
      elevationMm: number
      rotationDeg: number
      sizeMm: { width: number; depth: number; height: number }
      scale?: number
    }

export interface GizmoDragUpdate3D {
  handle: GizmoHandleMeta3D
  /** Computed delta or absolute target value depending on handle kind */
  deltaNormalMm?: number
  targetStoreys?: number
  targetWallHeightMm?: number
  targetRadiusMm?: number
  deltaRotationDeg?: number
  targetWidthMm?: number
  targetElevationMm?: number
  /** Live human-readable Chinese HUD text, e.g. '3 层 · +2.7 m' or '旋转 +45° · 对齐' */
  hudText: string
  snapped?: boolean
}

export interface GizmoDragOptions3D {
  shiftKey?: boolean
  altKey?: boolean
  snapDeltaDeg?: (rawDeg: number) => { deltaDeg: number; snapped: boolean; label?: string }
}

const MIN_EDGE_LENGTH_M = 0.4
const MAX_ROOM_EDGE_HANDLES = 12
const PARALLEL_EPS = 1e-4
const PLANE_EPS = 1e-5

const COLOR_HEIGHT = '#f59e0b' // warm amber
const COLOR_STRETCH = '#38bdf8' // sky blue
const COLOR_ROTATE = '#10b981' // emerald
const COLOR_HOVER = '#f43f5e' // rose

const OVERLAY_BASE = {
  depthTest: false,
  depthWrite: false,
  transparent: true,
  toneMapped: false,
  fog: false,
}

const _vecA = new THREE.Vector3()
const _vecB = new THREE.Vector3()
const _vecC = new THREE.Vector3()
const _up = new THREE.Vector3(0, 1, 0)

function roundTo(value: number, step: number): number {
  const rounded = Math.round(value / step) * step
  return rounded === 0 ? 0 : rounded
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function wrapDeg(deg: number): number {
  let d = deg
  while (d > 180) d -= 360
  while (d < -180) d += 360
  return d
}

function formatSigned(value: number, decimals: number): string {
  const fixed = Math.abs(value) < Math.pow(10, -decimals) / 2 ? (0).toFixed(decimals) : value.toFixed(decimals)
  if (Number(fixed) > 0) return `+${fixed}`
  return fixed
}

function sameHandle(a: GizmoHandleMeta3D | null, b: GizmoHandleMeta3D | null): boolean {
  if (!a || !b) return false
  return a.kind === b.kind && a.entityKind === b.entityKind && a.entityId === b.entityId && a.edgeIndex === b.edgeIndex
}

/**
 * Closest parameter `t` along the line `origin + axis * t` to `ray`.
 * Returns `null` for degenerate inputs, nearly parallel rays, or intersections behind the ray origin.
 */
export function projectRayToAxis(ray: THREE.Ray, origin: THREE.Vector3, axis: THREE.Vector3): number | null {
  const axisLenSq = axis.lengthSq()
  const dirLenSq = ray.direction.lengthSq()
  if (!Number.isFinite(axisLenSq) || !Number.isFinite(dirLenSq) || axisLenSq < 1e-10 || dirLenSq < 1e-10) {
    return null
  }
  const u = _vecA.copy(axis).divideScalar(Math.sqrt(axisLenSq))
  const d = _vecB.copy(ray.direction).divideScalar(Math.sqrt(dirLenSq))
  const w0 = _vecC.copy(ray.origin).sub(origin)

  const b = u.dot(d)
  const denom = 1 - b * b
  if (!Number.isFinite(denom) || Math.abs(denom) < PARALLEL_EPS) {
    return null
  }

  const dVal = u.dot(w0)
  const eVal = d.dot(w0)
  const t = (dVal - b * eVal) / denom
  const s = (b * dVal - eVal) / denom
  if (!Number.isFinite(t) || !Number.isFinite(s) || s < -1e-4) {
    return null
  }
  return t
}

/**
 * Intersects `ray` with the horizontal plane `y = planeY`.
 * Returns `null` when nearly parallel to the plane or pointing away from it.
 */
export function projectRayToHorizontalPlane(ray: THREE.Ray, planeY: number): THREE.Vector3 | null {
  if (!Number.isFinite(planeY) || !Number.isFinite(ray.direction.y) || Math.abs(ray.direction.y) < PLANE_EPS) {
    return null
  }
  const t = (planeY - ray.origin.y) / ray.direction.y
  if (!Number.isFinite(t) || t < -1e-4) {
    return null
  }
  return new THREE.Vector3(
    ray.origin.x + ray.direction.x * t,
    planeY,
    ray.origin.z + ray.direction.z * t,
  )
}

/**
 * Compute quantized drag update and live Chinese HUD text from world-space start/current points.
 */
export function computeGizmoDragUpdate(
  handle: GizmoHandleMeta3D,
  startPoint: THREE.Vector3,
  currentPoint: THREE.Vector3,
  options?: GizmoDragOptions3D,
): GizmoDragUpdate3D {
  const shiftKey = Boolean(options?.shiftKey)
  const altKey = Boolean(options?.altKey)

  switch (handle.kind) {
    case 'storey-height': {
      const dyMm = (currentPoint.y - startPoint.y) * 1000
      const storeyHeightMm = handle.stepMetric && handle.stepMetric > 0 ? handle.stepMetric : DEFAULT_STOREY_HEIGHT_MM
      if (shiftKey) {
        const targetWallHeightMm = clamp(roundTo(storeyHeightMm + dyMm, 100), MIN_STOREY_HEIGHT_MM, MAX_STOREY_HEIGHT_MM)
        return {
          handle,
          targetWallHeightMm,
          hudText: `墙高 ${(targetWallHeightMm / 1000).toFixed(1)} m`,
          snapped: true,
        }
      }
      const initialStoreys = clamp(Math.round(handle.initialValue || 1), 1, 6)
      const deltaStoreys = Math.round(dyMm / storeyHeightMm)
      const targetStoreys = clamp(initialStoreys + deltaStoreys, 1, 6)
      const deltaHeightM = ((targetStoreys - initialStoreys) * storeyHeightMm) / 1000
      return {
        handle,
        targetStoreys,
        hudText: `${targetStoreys} 层 · ${formatSigned(deltaHeightM, 1)} m`,
        snapped: true,
      }
    }

    case 'edge-stretch': {
      const rawAx = handle.axisM?.[0] ?? 1
      const rawAz = handle.axisM?.[2] ?? 0
      const len = Math.hypot(rawAx, rawAz) || 1
      const ax = rawAx / len
      const az = rawAz / len
      const projM = (currentPoint.x - startPoint.x) * ax + (currentPoint.z - startPoint.z) * az
      const stepMm = altKey ? 10 : 100
      const deltaNormalMm = roundTo(projM * 1000, stepMm)
      const decimals = altKey ? 2 : 1
      const label = deltaNormalMm > 0 ? '外扩' : deltaNormalMm < 0 ? '内缩' : '位移'
      return {
        handle,
        deltaNormalMm,
        hudText: `${label} ${formatSigned(deltaNormalMm / 1000, decimals)} m`,
        snapped: !altKey,
      }
    }

    case 'tower-radius': {
      const pivotX = handle.pivotM?.[0] ?? handle.originM[0]
      const pivotZ = handle.pivotM?.[2] ?? handle.originM[2]
      const distM = Math.hypot(currentPoint.x - pivotX, currentPoint.z - pivotZ)
      const stepMm = altKey ? 10 : 100
      const targetRadiusMm = clamp(roundTo(distM * 1000, stepMm), MIN_ROUND_TOWER_RADIUS_MM, MAX_ROUND_TOWER_RADIUS_MM)
      return {
        handle,
        targetRadiusMm,
        hudText: `半径 ${(targetRadiusMm / 1000).toFixed(altKey ? 2 : 1)} m`,
        snapped: !altKey,
      }
    }

    case 'rotate-arc':
    case 'prop-rotate': {
      const pivotX = handle.pivotM?.[0] ?? 0
      const pivotZ = handle.pivotM?.[2] ?? 0
      const startAngle = Math.atan2(startPoint.z - pivotZ, startPoint.x - pivotX)
      const currentAngle = Math.atan2(currentPoint.z - pivotZ, currentPoint.x - pivotX)
      const rawDeg = wrapDeg(THREE.MathUtils.radToDeg(currentAngle - startAngle))

      let deltaRotationDeg: number
      let snapped: boolean
      let snapLabel: string | undefined

      if (altKey) {
        deltaRotationDeg = Math.round(rawDeg * 10) / 10
        if (deltaRotationDeg === 0) deltaRotationDeg = 0
        snapped = false
      } else if (options?.snapDeltaDeg) {
        const res = options.snapDeltaDeg(rawDeg)
        deltaRotationDeg = res.deltaDeg
        snapped = res.snapped
        snapLabel = res.label
      } else {
        deltaRotationDeg = roundTo(rawDeg, 15)
        snapped = true
      }

      const suffix = snapLabel ? ` · ${snapLabel}` : snapped ? ' · 对齐' : ''
      const degText = altKey ? formatSigned(deltaRotationDeg, 1) : formatSigned(deltaRotationDeg, 0)
      return {
        handle,
        deltaRotationDeg,
        hudText: `旋转 ${degText}°${suffix}`,
        snapped,
      }
    }

    case 'wall-height': {
      const dyMm = (currentPoint.y - startPoint.y) * 1000
      const stepMm = altKey ? 10 : 100
      const targetWallHeightMm = clamp(roundTo(handle.initialValue + dyMm, stepMm), 400, 8000)
      const hint = targetWallHeightMm < 1300 ? ' · 木篱形态' : ''
      return {
        handle,
        targetWallHeightMm,
        hudText: `墙高 ${(targetWallHeightMm / 1000).toFixed(1)} m${hint}`,
        snapped: !altKey,
      }
    }

    case 'path-width': {
      let deltaWidthMm: number
      if (handle.axisM) {
        const len = Math.hypot(handle.axisM[0], handle.axisM[2]) || 1
        const ax = handle.axisM[0] / len
        const az = handle.axisM[2] / len
        const projM = (currentPoint.x - startPoint.x) * ax + (currentPoint.z - startPoint.z) * az
        deltaWidthMm = 2 * projM * 1000
      } else {
        const pivotX = handle.pivotM?.[0] ?? 0
        const pivotZ = handle.pivotM?.[2] ?? 0
        const startDist = Math.hypot(startPoint.x - pivotX, startPoint.z - pivotZ)
        const currentDist = Math.hypot(currentPoint.x - pivotX, currentPoint.z - pivotZ)
        deltaWidthMm = 2 * (currentDist - startDist) * 1000
      }
      const stepMm = altKey ? 10 : 100
      const targetWidthMm = clamp(roundTo(handle.initialValue + deltaWidthMm, stepMm), 400, 12000)
      return {
        handle,
        targetWidthMm,
        hudText: `宽度 ${(targetWidthMm / 1000).toFixed(1)} m`,
        snapped: !altKey,
      }
    }

    case 'prop-elevation': {
      const dyMm = (currentPoint.y - startPoint.y) * 1000
      const stepMm = altKey ? 10 : 50
      const targetElevationMm = clamp(roundTo(handle.initialValue + dyMm, stepMm), -5000, 20000)
      return {
        handle,
        targetElevationMm,
        hudText: `高度 ${(targetElevationMm / 1000).toFixed(2)} m`,
        snapped: !altKey,
      }
    }
  }
}

function sampleDragPoint(handle: GizmoHandleMeta3D, ray: THREE.Ray): THREE.Vector3 | null {
  const origin = new THREE.Vector3(handle.originM[0], handle.originM[1], handle.originM[2])
  const isVertical = handle.kind === 'storey-height' || handle.kind === 'wall-height' || handle.kind === 'prop-elevation'
  if (isVertical) {
    const axis = handle.axisM
      ? new THREE.Vector3(handle.axisM[0], handle.axisM[1], handle.axisM[2])
      : new THREE.Vector3(0, 1, 0)
    const t = projectRayToAxis(ray, origin, axis)
    if (t === null) return null
    return origin.clone().addScaledVector(axis.normalize(), t)
  }

  const planePoint = projectRayToHorizontalPlane(ray, handle.originM[1])
  if (planePoint) return planePoint

  if (handle.axisM) {
    const axis = new THREE.Vector3(handle.axisM[0], handle.axisM[1], handle.axisM[2])
    const t = projectRayToAxis(ray, origin, axis)
    if (t !== null) {
      return origin.clone().addScaledVector(axis.normalize(), t)
    }
  }
  return null
}

function polygonSignedAreaXZ(pointsMm: readonly PointMm[]): number {
  let sum = 0
  for (let i = 0; i < pointsMm.length; i++) {
    const a = pointsMm[i]
    const b = pointsMm[(i + 1) % pointsMm.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum * 0.5
}

function computePolygonCenterAndRadiusM(pointsMm: readonly PointMm[]): { cx: number; cz: number; radiusM: number } {
  if (!pointsMm.length) return { cx: 0, cz: 0, radiusM: 1 }
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const pt of pointsMm) {
    minX = Math.min(minX, pt.x)
    minZ = Math.min(minZ, pt.y)
    maxX = Math.max(maxX, pt.x)
    maxZ = Math.max(maxZ, pt.y)
  }
  const cx = Math.round((minX + maxX) / 2) / 1000
  const cz = Math.round((minZ + maxZ) / 2) / 1000
  let maxDistSq = 0
  for (const pt of pointsMm) {
    const dx = pt.x / 1000 - cx
    const dz = pt.y / 1000 - cz
    const dSq = dx * dx + dz * dz
    if (dSq > maxDistSq) maxDistSq = dSq
  }
  return { cx, cz, radiusM: Math.sqrt(maxDistSq) }
}

interface DragSession3D {
  handle: GizmoHandleMeta3D
  startPoint: THREE.Vector3
}

/**
 * Self-contained 3D direct manipulation gizmo controller for GM view.
 * Strictly clears and refuses raycasts when `audience !== 'gm'`.
 */
export class GizmoController3D {
  readonly group: THREE.Group

  private readonly tracker = new ResourceTracker()
  private readonly handleGeometries = new Set<THREE.BufferGeometry>()
  private readonly materials: {
    height: THREE.MeshBasicMaterial
    stretch: THREE.MeshBasicMaterial
    rotate: THREE.MeshBasicMaterial
    rotateRing: THREE.MeshBasicMaterial
    radiusRing: THREE.MeshBasicMaterial
    hover: THREE.MeshBasicMaterial
  }

  private hitTargets: THREE.Object3D[] = []
  private audience: 'gm' | 'player' = 'player'
  private hoveredHandle: GizmoHandleMeta3D | null = null
  private dragSession: DragSession3D | null = null
  private disposed = false

  constructor() {
    this.group = new THREE.Group()
    this.group.name = 'studio-gizmo-3d'
    this.group.renderOrder = 950
    this.group.visible = false

    this.materials = {
      height: this.tracker.trackMaterial(new THREE.MeshBasicMaterial({ ...OVERLAY_BASE, color: COLOR_HEIGHT, opacity: 0.95 })),
      stretch: this.tracker.trackMaterial(new THREE.MeshBasicMaterial({ ...OVERLAY_BASE, color: COLOR_STRETCH, opacity: 0.95 })),
      rotate: this.tracker.trackMaterial(new THREE.MeshBasicMaterial({ ...OVERLAY_BASE, color: COLOR_ROTATE, opacity: 0.95 })),
      rotateRing: this.tracker.trackMaterial(new THREE.MeshBasicMaterial({ ...OVERLAY_BASE, color: COLOR_ROTATE, opacity: 0.7 })),
      radiusRing: this.tracker.trackMaterial(new THREE.MeshBasicMaterial({ ...OVERLAY_BASE, color: COLOR_STRETCH, opacity: 0.72 })),
      hover: this.tracker.trackMaterial(new THREE.MeshBasicMaterial({ ...OVERLAY_BASE, color: COLOR_HOVER, opacity: 1 })),
    }
  }

  sync(target: GizmoTargetSpec3D | null, audience: 'gm' | 'player'): void {
    this.audience = audience
    this.dragSession = null
    this.hoveredHandle = null
    this.clearHandles()

    if (this.disposed || audience !== 'gm' || !target) {
      this.group.visible = false
      this.dragSession = null
      this.hoveredHandle = null
      return
    }

    switch (target.kind) {
      case 'room':
        this.buildRoomGizmos(target)
        break
      case 'wall':
        this.buildWallGizmos(target)
        break
      case 'path':
        this.buildPathGizmos(target)
        break
      case 'prop':
        this.buildPropGizmos(target)
        break
    }

    this.group.visible = this.hitTargets.length > 0
    if (this.hoveredHandle) {
      this.applyHoverVisuals()
    }
    this.group.updateMatrixWorld(true)
  }

  hitTest(raycaster: THREE.Raycaster): { handle: GizmoHandleMeta3D; point: THREE.Vector3 } | null {
    if (this.disposed || this.audience !== 'gm' || !this.group.visible || this.hitTargets.length === 0) {
      return null
    }
    this.group.updateMatrixWorld(true)
    const hits = raycaster.intersectObjects(this.hitTargets, false)
    for (const hit of hits) {
      const meta = hit.object.userData.gizmoHandle as GizmoHandleMeta3D | undefined
      if (meta) {
        return { handle: meta, point: hit.point.clone() }
      }
    }
    return null
  }

  setHoveredHandle(handle: GizmoHandleMeta3D | null): void {
    if (this.audience !== 'gm' || this.disposed) {
      this.hoveredHandle = null
      return
    }
    this.hoveredHandle = handle
    this.applyHoverVisuals()
  }

  beginDrag(handle: GizmoHandleMeta3D, ray: THREE.Ray): boolean {
    if (this.disposed || this.audience !== 'gm' || !this.hitTargets.some(node => node.userData.gizmoHandle === handle)) return false
    const startPoint = sampleDragPoint(handle, ray)
    if (!startPoint) return false
    this.dragSession = { handle, startPoint }
    return true
  }

  updateDrag(ray: THREE.Ray, options?: GizmoDragOptions3D): GizmoDragUpdate3D | null {
    if (this.disposed || this.audience !== 'gm' || !this.dragSession) return null
    const currentPoint = sampleDragPoint(this.dragSession.handle, ray)
    if (!currentPoint) return null
    return computeGizmoDragUpdate(this.dragSession.handle, this.dragSession.startPoint, currentPoint, options)
  }

  endDrag(): void {
    this.dragSession = null
  }

  isDragging(): boolean {
    return this.dragSession !== null
  }

  getActiveHandle(): GizmoHandleMeta3D | null {
    return this.dragSession?.handle ?? null
  }

  getStats(): { handles: number; geometries: number; materials: number } {
    const trackerStats = this.tracker.getStats()
    return {
      handles: this.hitTargets.length,
      geometries: this.handleGeometries.size + trackerStats.geometries,
      materials: trackerStats.materials,
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.dragSession = null
    this.hoveredHandle = null
    this.clearHandles()
    this.group.visible = false
    this.tracker.disposeAll()
  }

  private clearHandles(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0])
    }
    for (const geometry of this.handleGeometries) {
      geometry.dispose()
    }
    this.handleGeometries.clear()
    this.hitTargets = []
  }

  private trackHandleGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    this.handleGeometries.add(geometry)
    return geometry
  }

  private registerHandleMesh(mesh: THREE.Mesh, meta: GizmoHandleMeta3D, baseMaterial: THREE.MeshBasicMaterial, order = 951): THREE.Mesh {
    mesh.renderOrder = order
    mesh.userData.gizmoHandle = meta
    mesh.userData.gizmoBaseMaterial = baseMaterial
    mesh.userData.ignorePlacement = true
    this.hitTargets.push(mesh)
    return mesh
  }

  private applyHoverVisuals(): void {
    for (const target of this.hitTargets) {
      if (!(target instanceof THREE.Mesh)) continue
      const meta = target.userData.gizmoHandle as GizmoHandleMeta3D | undefined
      const baseMaterial = target.userData.gizmoBaseMaterial as THREE.MeshBasicMaterial | undefined
      if (!meta || !baseMaterial) continue
      target.material = sameHandle(meta, this.hoveredHandle) ? this.materials.hover : baseMaterial
    }
  }

  private addArrowHandle(
    origin: [number, number, number],
    direction: [number, number, number],
    meta: GizmoHandleMeta3D,
    material: THREE.MeshBasicMaterial,
    stemLength = 0.48,
    name = 'gizmo-arrow',
  ): void {
    const dirVec = new THREE.Vector3(direction[0], direction[1], direction[2])
    if (dirVec.lengthSq() < 1e-8) return
    dirVec.normalize()

    const container = new THREE.Group()
    container.name = name
    container.renderOrder = 950
    container.position.set(origin[0], origin[1], origin[2])
    container.quaternion.setFromUnitVectors(_up, dirVec)

    const stemGeo = this.trackHandleGeometry(new THREE.CylinderGeometry(0.032, 0.032, stemLength, 10))
    const stem = new THREE.Mesh(stemGeo, material)
    stem.position.y = stemLength * 0.5
    this.registerHandleMesh(stem, meta, material, 951)

    const coneHeight = 0.24
    const coneGeo = this.trackHandleGeometry(new THREE.ConeGeometry(0.11, coneHeight, 12))
    const cone = new THREE.Mesh(coneGeo, material)
    cone.position.y = stemLength + coneHeight * 0.5
    this.registerHandleMesh(cone, meta, material, 952)

    container.add(stem, cone)
    this.group.add(container)
  }

  private addKnobHandle(
    position: [number, number, number],
    meta: GizmoHandleMeta3D,
    material: THREE.MeshBasicMaterial,
    radius = 0.14,
    name = 'gizmo-knob',
  ): void {
    const geo = this.trackHandleGeometry(new THREE.SphereGeometry(radius, 12, 10))
    const mesh = new THREE.Mesh(geo, material)
    mesh.name = name
    mesh.position.set(position[0], position[1], position[2])
    this.registerHandleMesh(mesh, meta, material, 952)
    this.group.add(mesh)
  }

  private addHorizontalRing(
    center: [number, number, number],
    radiusM: number,
    tubeM: number,
    arcRad: number,
    meta: GizmoHandleMeta3D,
    material: THREE.MeshBasicMaterial,
    name = 'gizmo-ring',
  ): void {
    const geo = this.trackHandleGeometry(new THREE.TorusGeometry(radiusM, tubeM, 8, 48, arcRad))
    geo.rotateX(Math.PI / 2)
    const mesh = new THREE.Mesh(geo, material)
    mesh.name = name
    mesh.position.set(center[0], center[1], center[2])
    this.registerHandleMesh(mesh, meta, material, 950)
    this.group.add(mesh)
  }

  private buildRoomGizmos(target: Extract<GizmoTargetSpec3D, { kind: 'room' }>): void {
    const elevationY = target.elevationMm / 1000
    const wallTopY = target.wallTopMm / 1000
    const storeys = Math.max(1, Math.round(target.storeys || 1))
    const storeyHeightMm = target.storeyHeightMm > 0 ? target.storeyHeightMm : DEFAULT_STOREY_HEIGHT_MM
    const storeyHeightM = storeyHeightMm / 1000

    let cx: number
    let cz: number
    let boundingRadiusM: number
    if (target.tower) {
      cx = target.tower.centerMm.x / 1000
      cz = target.tower.centerMm.y / 1000
      boundingRadiusM = Math.max(target.tower.radiusMm / 1000, 0.8)
    } else {
      const poly = computePolygonCenterAndRadiusM(target.polygonMm)
      cx = poly.cx
      cz = poly.cz
      boundingRadiusM = Math.max(poly.radiusM, 0.8)
    }

    // Storey-height vertical arrow above roof/wall top
    const topArrowY = wallTopY + (storeys - 1) * storeyHeightM + 0.65
    const storeyMeta: GizmoHandleMeta3D = {
      kind: 'storey-height',
      entityKind: 'room',
      entityId: target.id,
      buildingId: target.buildingId,
      originM: [cx, topArrowY, cz],
      axisM: [0, 1, 0],
      pivotM: [cx, elevationY, cz],
      initialValue: storeys,
      stepMetric: storeyHeightMm,
    }
    this.addArrowHandle([cx, topArrowY, cz], [0, 1, 0], storeyMeta, this.materials.height, 0.65, 'gizmo-storey-height')

    // Tower radius ring + 4 cardinal knobs OR polygon edge-stretch arrows
    if (target.tower) {
      const towerRadiusMm = target.tower.radiusMm
      const ringY = elevationY + 0.12
      const radiusM = Math.max(towerRadiusMm / 1000, 0.4)
      const baseMeta: GizmoHandleMeta3D = {
        kind: 'tower-radius',
        entityKind: 'room',
        entityId: target.id,
        buildingId: target.buildingId,
        originM: [cx + radiusM, ringY, cz],
        pivotM: [cx, ringY, cz],
        initialValue: towerRadiusMm,
      }
      this.addHorizontalRing([cx, ringY, cz], radiusM, 0.032, Math.PI * 2, baseMeta, this.materials.radiusRing, 'gizmo-tower-radius-ring')

      const cardinals: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      cardinals.forEach(([dx, dz], idx) => {
        const knobPos: [number, number, number] = [cx + dx * radiusM, ringY, cz + dz * radiusM]
        const knobMeta: GizmoHandleMeta3D = {
          kind: 'tower-radius',
          entityKind: 'room',
          entityId: target.id,
          buildingId: target.buildingId,
          edgeIndex: idx,
          originM: knobPos,
          axisM: [dx, 0, dz],
          pivotM: [cx, ringY, cz],
          initialValue: towerRadiusMm,
        }
        this.addKnobHandle(knobPos, knobMeta, this.materials.stretch, 0.14, 'gizmo-tower-radius-knob')
      })
    } else if (target.polygonMm.length >= 3) {
      const signedArea = polygonSignedAreaXZ(target.polygonMm)
      const edgeY = elevationY + 0.45
      let added = 0
      for (let i = 0; i < target.polygonMm.length && added < MAX_ROOM_EDGE_HANDLES; i++) {
        const a = target.polygonMm[i]
        const b = target.polygonMm[(i + 1) % target.polygonMm.length]
        const dx = (b.x - a.x) / 1000
        const dz = (b.y - a.y) / 1000
        const edgeLen = Math.hypot(dx, dz)
        if (edgeLen < MIN_EDGE_LENGTH_M) continue

        // Outward normal in XZ matching signed area winding
        const nx = signedArea >= 0 ? dz / edgeLen : -dz / edgeLen
        const nz = signedArea >= 0 ? -dx / edgeLen : dx / edgeLen
        const mx = (a.x + b.x) / 2000 + nx * 0.12
        const mz = (a.y + b.y) / 2000 + nz * 0.12

        const edgeMeta: GizmoHandleMeta3D = {
          kind: 'edge-stretch',
          entityKind: 'room',
          entityId: target.id,
          buildingId: target.buildingId,
          edgeIndex: i,
          originM: [mx, edgeY, mz],
          axisM: [nx, 0, nz],
          pivotM: [cx, edgeY, cz],
          initialValue: 0,
        }
        this.addArrowHandle([mx, edgeY, mz], [nx, 0, nz], edgeMeta, this.materials.stretch, 0.46, 'gizmo-edge-stretch')
        added++
      }
    }

    // Outer rotation arc + knob
    const rotateRadiusM = Math.max(boundingRadiusM + 0.85, 1.4)
    const rotateY = elevationY + 0.08
    const rotateMeta: GizmoHandleMeta3D = {
      kind: 'rotate-arc',
      entityKind: 'room',
      entityId: target.id,
      buildingId: target.buildingId,
      originM: [cx + rotateRadiusM, rotateY, cz],
      pivotM: [cx, rotateY, cz],
      initialValue: 0,
    }
    this.addHorizontalRing([cx, rotateY, cz], rotateRadiusM, 0.028, Math.PI * 1.5, rotateMeta, this.materials.rotateRing, 'gizmo-rotate-arc')
    this.addKnobHandle([cx + rotateRadiusM, rotateY, cz], rotateMeta, this.materials.rotate, 0.16, 'gizmo-rotate-knob')
  }

  private buildWallGizmos(target: Extract<GizmoTargetSpec3D, { kind: 'wall' }>): void {
    const mx = (target.startMm.x + target.endMm.x) / 2000
    const mz = (target.startMm.y + target.endMm.y) / 2000
    const baseY = target.elevationMm / 1000
    const topY = baseY + target.heightMm / 1000 + 0.25

    const meta: GizmoHandleMeta3D = {
      kind: 'wall-height',
      entityKind: 'wall',
      entityId: target.id,
      originM: [mx, topY, mz],
      axisM: [0, 1, 0],
      pivotM: [mx, baseY, mz],
      initialValue: target.heightMm,
    }
    this.addArrowHandle([mx, topY, mz], [0, 1, 0], meta, this.materials.height, 0.55, 'gizmo-wall-height')
  }

  private buildPathGizmos(target: Extract<GizmoTargetSpec3D, { kind: 'path' }>): void {
    if (target.centerlineMm.length < 2) return
    const segIdx = Math.floor((target.centerlineMm.length - 1) / 2)
    const a = target.centerlineMm[segIdx]
    const b = target.centerlineMm[segIdx + 1]
    const dx = (b.x - a.x) / 1000
    const dz = (b.y - a.y) / 1000
    const len = Math.hypot(dx, dz)
    if (len < 1e-4) return

    const mx = (a.x + b.x) / 2000
    const mz = (a.y + b.y) / 2000
    const y = target.elevationMm / 1000 + 0.2
    const halfWidthM = Math.max(target.widthMm / 2000, 0.2)

    const normals: [number, number][] = [
      [dz / len, -dx / len],
      [-dz / len, dx / len],
    ]
    normals.forEach(([nx, nz], idx) => {
      const origin: [number, number, number] = [mx + nx * halfWidthM, y, mz + nz * halfWidthM]
      const meta: GizmoHandleMeta3D = {
        kind: 'path-width',
        entityKind: 'path',
        entityId: target.id,
        edgeIndex: idx,
        originM: origin,
        axisM: [nx, 0, nz],
        pivotM: [mx, y, mz],
        initialValue: target.widthMm,
      }
      this.addArrowHandle(origin, [nx, 0, nz], meta, this.materials.stretch, 0.44, 'gizmo-path-width')
    })
  }

  private buildPropGizmos(target: Extract<GizmoTargetSpec3D, { kind: 'prop' }>): void {
    const px = target.positionMm.x / 1000
    const pz = target.positionMm.y / 1000
    const py = target.elevationMm / 1000
    const scale = target.scale ?? 1

    const footRadiusM = Math.max(
      Math.hypot(target.sizeMm.width * scale, target.sizeMm.depth * scale) / 2000,
      0.35,
    )
    const ringRadiusM = footRadiusM + 0.35
    const ringY = py + 0.08
    const angleRad = THREE.MathUtils.degToRad(target.rotationDeg)
    const knobPos: [number, number, number] = [
      px + Math.cos(angleRad) * ringRadiusM,
      ringY,
      pz + Math.sin(angleRad) * ringRadiusM,
    ]

    const rotateMeta: GizmoHandleMeta3D = {
      kind: 'prop-rotate',
      entityKind: 'prop',
      entityId: target.id,
      originM: knobPos,
      pivotM: [px, ringY, pz],
      initialValue: target.rotationDeg,
    }
    this.addHorizontalRing([px, ringY, pz], ringRadiusM, 0.025, Math.PI * 2, rotateMeta, this.materials.rotateRing, 'gizmo-prop-rotate-ring')
    this.addKnobHandle(knobPos, rotateMeta, this.materials.rotate, 0.13, 'gizmo-prop-rotate-knob')

    const topY = py + Math.max((target.sizeMm.height * scale) / 1000, 0.3) + 0.35
    const elevMeta: GizmoHandleMeta3D = {
      kind: 'prop-elevation',
      entityKind: 'prop',
      entityId: target.id,
      originM: [px, topY, pz],
      axisM: [0, 1, 0],
      pivotM: [px, py, pz],
      initialValue: target.elevationMm,
    }
    this.addArrowHandle([px, topY, pz], [0, 1, 0], elevMeta, this.materials.height, 0.48, 'gizmo-prop-elevation')
  }
}
