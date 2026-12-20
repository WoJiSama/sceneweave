import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import {
  computeGizmoDragUpdate,
  GizmoController3D,
  projectRayToAxis,
  projectRayToHorizontalPlane,
  type GizmoHandleMeta3D,
  type GizmoTargetSpec3D,
} from './gizmos3d.js'

function makeRoomTarget(overrides: Partial<Extract<GizmoTargetSpec3D, { kind: 'room' }>> = {}): Extract<GizmoTargetSpec3D, { kind: 'room' }> {
  return {
    kind: 'room',
    id: 'room-1',
    buildingId: 'bld-1',
    polygonMm: [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 4000, y: 3000 },
      { x: 0, y: 3000 },
    ],
    elevationMm: 0,
    wallTopMm: 2700,
    storeys: 2,
    storeyHeightMm: 2700,
    ...overrides,
  }
}

function collectHandles(group: THREE.Object3D): GizmoHandleMeta3D[] {
  const seen = new Set<string>()
  const result: GizmoHandleMeta3D[] = []
  group.traverse(node => {
    const meta = node.userData.gizmoHandle as GizmoHandleMeta3D | undefined
    if (!meta) return
    const key = `${meta.kind}:${meta.entityId}:${meta.edgeIndex ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    result.push(meta)
  })
  return result
}

describe('gizmos3d pure math helpers', () => {
  it('projectRayToAxis returns exact parameter t and guards parallel or degenerate rays', () => {
    const origin = new THREE.Vector3(2, 0, 1)
    const axis = new THREE.Vector3(0, 1, 0)
    const ray = new THREE.Ray(new THREE.Vector3(6, 4.5, 1), new THREE.Vector3(-1, 0, 0).normalize())
    const t = projectRayToAxis(ray, origin, axis)
    expect(t).toBeCloseTo(4.5, 5)

    // Parallel ray to Y axis must return null instead of exploding
    const parallel = new THREE.Ray(new THREE.Vector3(3, 0, 1), new THREE.Vector3(0, 1, 0))
    expect(projectRayToAxis(parallel, origin, axis)).toBeNull()

    // Nearly parallel ray (< 0.5 deg) must also return null
    const nearlyParallel = new THREE.Ray(new THREE.Vector3(3, 0, 1), new THREE.Vector3(0.005, 1, 0).normalize())
    expect(projectRayToAxis(nearlyParallel, origin, axis)).toBeNull()

    // Degenerate zero axis must return null
    expect(projectRayToAxis(ray, origin, new THREE.Vector3(0, 0, 0))).toBeNull()

    // Behind-camera intersection must return null
    const away = new THREE.Ray(new THREE.Vector3(6, 4.5, 1), new THREE.Vector3(1, 0, 0))
    expect(projectRayToAxis(away, origin, axis)).toBeNull()
  })

  it('projectRayToHorizontalPlane intersects cleanly and rejects parallel or backward rays', () => {
    const downRay = new THREE.Ray(new THREE.Vector3(1, 5, 2), new THREE.Vector3(1, -2, 0).normalize())
    const hit = projectRayToHorizontalPlane(downRay, 1)
    expect(hit).not.toBeNull()
    expect(hit!.x).toBeCloseTo(3, 5)
    expect(hit!.y).toBeCloseTo(1, 5)
    expect(hit!.z).toBeCloseTo(2, 5)

    const horizontal = new THREE.Ray(new THREE.Vector3(0, 2, 0), new THREE.Vector3(1, 0, 0))
    expect(projectRayToHorizontalPlane(horizontal, 1)).toBeNull()

    const away = new THREE.Ray(new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, 1, 0))
    expect(projectRayToHorizontalPlane(away, 1)).toBeNull()
  })

  it('computeGizmoDragUpdate handles storey-height snapping, clamping, and shift fine wall height', () => {
    const handle: GizmoHandleMeta3D = {
      kind: 'storey-height',
      entityKind: 'room',
      entityId: 'r1',
      originM: [2, 5.4, 2],
      axisM: [0, 1, 0],
      initialValue: 2,
      stepMetric: 2700,
    }
    const start = new THREE.Vector3(2, 5.4, 2)

    const upOne = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, 8.2, 2))
    expect(upOne.targetStoreys).toBe(3)
    expect(upOne.hudText).toBe('3 层 · +2.7 m')

    const clampedHigh = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, 30, 2))
    expect(clampedHigh.targetStoreys).toBe(6)

    const clampedLow = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, -10, 2))
    expect(clampedLow.targetStoreys).toBe(1)

    const fine = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, 6.04, 2), { shiftKey: true })
    expect(fine.targetWallHeightMm).toBe(3300)
    expect(fine.targetStoreys).toBeUndefined()
    expect(fine.hudText).toContain('3.3 m')

    const fineClampLow = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, -1, 2), { shiftKey: true })
    expect(fineClampLow.targetWallHeightMm).toBe(2000)
  })

  it('computeGizmoDragUpdate handles edge-stretch with 100mm default and 10mm alt precision', () => {
    const handle: GizmoHandleMeta3D = {
      kind: 'edge-stretch',
      entityKind: 'room',
      entityId: 'r1',
      edgeIndex: 1,
      originM: [4, 0.5, 1.5],
      axisM: [1, 0, 0],
      initialValue: 0,
    }
    const start = new THREE.Vector3(4, 0.5, 1.5)
    const snapped = computeGizmoDragUpdate(handle, start, new THREE.Vector3(5.24, 0.5, 9.0))
    expect(snapped.deltaNormalMm).toBe(1200)
    expect(snapped.snapped).toBe(true)
    expect(snapped.hudText).toContain('外扩 +1.2 m')

    const fine = computeGizmoDragUpdate(handle, start, new THREE.Vector3(3.756, 0.5, 1.5), { altKey: true })
    expect(fine.deltaNormalMm).toBe(-240)
    expect(fine.snapped).toBe(false)
    expect(fine.hudText).toContain('内缩 -0.24 m')
  })

  it('computeGizmoDragUpdate handles tower-radius rounding and clamping', () => {
    const handle: GizmoHandleMeta3D = {
      kind: 'tower-radius',
      entityKind: 'room',
      entityId: 't1',
      originM: [5, 0.12, 2],
      pivotM: [2, 0.12, 2],
      initialValue: 3000,
    }
    const start = new THREE.Vector3(5, 0.12, 2)
    const grown = computeGizmoDragUpdate(handle, start, new THREE.Vector3(6.46, 0.12, 2))
    expect(grown.targetRadiusMm).toBe(4500)
    expect(grown.hudText).toBe('半径 4.5 m')

    const tooSmall = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2.2, 0.12, 2))
    expect(tooSmall.targetRadiusMm).toBe(800)

    const tooLarge = computeGizmoDragUpdate(handle, start, new THREE.Vector3(40, 0.12, 2))
    expect(tooLarge.targetRadiusMm).toBe(25000)

    const fine = computeGizmoDragUpdate(handle, start, new THREE.Vector3(5.126, 0.12, 2), { altKey: true })
    expect(fine.targetRadiusMm).toBe(3130)
  })

  it('computeGizmoDragUpdate handles rotate-arc and prop-rotate snapping and custom snapDeltaDeg', () => {
    const handle: GizmoHandleMeta3D = {
      kind: 'rotate-arc',
      entityKind: 'room',
      entityId: 'r1',
      originM: [4, 0.08, 0],
      pivotM: [0, 0.08, 0],
      initialValue: 0,
    }
    const start = new THREE.Vector3(4, 0.08, 0)
    const angle43 = THREE.MathUtils.degToRad(43)
    const current = new THREE.Vector3(Math.cos(angle43) * 4, 0.08, Math.sin(angle43) * 4)

    const snapped = computeGizmoDragUpdate(handle, start, current)
    expect(snapped.deltaRotationDeg).toBe(45)
    expect(snapped.snapped).toBe(true)
    expect(snapped.hudText).toBe('旋转 +45° · 对齐')

    const custom = computeGizmoDragUpdate(handle, start, current, {
      snapDeltaDeg: () => ({ deltaDeg: 40, snapped: true, label: '墙向对齐' }),
    })
    expect(custom.deltaRotationDeg).toBe(40)
    expect(custom.hudText).toBe('旋转 +40° · 墙向对齐')

    const free = computeGizmoDragUpdate(handle, start, current, { altKey: true })
    expect(free.deltaRotationDeg).toBeCloseTo(43, 1)
    expect(free.snapped).toBe(false)
  })

  it('computeGizmoDragUpdate shows wood-fence hint for wall-height below 1300 mm', () => {
    const handle: GizmoHandleMeta3D = {
      kind: 'wall-height',
      entityKind: 'wall',
      entityId: 'w1',
      originM: [2, 2.6, 0],
      axisM: [0, 1, 0],
      initialValue: 2400,
    }
    const start = new THREE.Vector3(2, 2.6, 0)
    const low = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, 1.38, 0))
    expect(low.targetWallHeightMm).toBe(1200)
    expect(low.hudText).toContain('木篱形态')

    const high = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, 3.0, 0))
    expect(high.targetWallHeightMm).toBe(2800)
    expect(high.hudText).not.toContain('木篱形态')

    const minClamped = computeGizmoDragUpdate(handle, start, new THREE.Vector3(2, -5, 0))
    expect(minClamped.targetWallHeightMm).toBe(400)
  })

  it('computeGizmoDragUpdate computes symmetric path-width and clamped prop-elevation', () => {
    const pathHandle: GizmoHandleMeta3D = {
      kind: 'path-width',
      entityKind: 'path',
      entityId: 'p1',
      originM: [2, 0.2, 1],
      axisM: [0, 0, 1],
      pivotM: [2, 0.2, 0],
      initialValue: 2000,
    }
    const wider = computeGizmoDragUpdate(pathHandle, new THREE.Vector3(2, 0.2, 1), new THREE.Vector3(2, 0.2, 1.6))
    expect(wider.targetWidthMm).toBe(3200)
    expect(wider.hudText).toBe('宽度 3.2 m')

    const clampedWidth = computeGizmoDragUpdate(pathHandle, new THREE.Vector3(2, 0.2, 1), new THREE.Vector3(2, 0.2, -5))
    expect(clampedWidth.targetWidthMm).toBe(400)

    const propHandle: GizmoHandleMeta3D = {
      kind: 'prop-elevation',
      entityKind: 'prop',
      entityId: 'prop-1',
      originM: [1, 1.5, 1],
      axisM: [0, 1, 0],
      initialValue: 500,
    }
    const lifted = computeGizmoDragUpdate(propHandle, new THREE.Vector3(1, 1.5, 1), new THREE.Vector3(1, 2.23, 1))
    expect(lifted.targetElevationMm).toBe(1250)
    expect(lifted.hudText).toBe('高度 1.25 m')

    const sunk = computeGizmoDragUpdate(propHandle, new THREE.Vector3(1, 1.5, 1), new THREE.Vector3(1, -10, 1))
    expect(sunk.targetElevationMm).toBe(-5000)
  })
})

describe('GizmoController3D', () => {
  it('strictly hides and clears all gizmos in player audience', () => {
    const controller = new GizmoController3D()
    const room = makeRoomTarget()
    controller.sync(room, 'player')

    expect(controller.group.visible).toBe(false)
    expect(controller.group.children).toHaveLength(0)

    const raycaster = new THREE.Raycaster(new THREE.Vector3(2, 12, 1.5), new THREE.Vector3(0, -1, 0))
    expect(controller.hitTest(raycaster)).toBeNull()

    // Switching from GM to player clears existing handles
    controller.sync(room, 'gm')
    expect(controller.group.visible).toBe(true)
    expect(controller.group.children.length).toBeGreaterThan(0)

    controller.sync(room, 'player')
    expect(controller.group.visible).toBe(false)
    expect(controller.group.children).toHaveLength(0)
    expect(controller.getStats().handles).toBe(0)

    controller.dispose()
  })

  it('builds storey-height, edge-stretch (skipping short edges), and rotate-arc handles for polygon rooms', () => {
    const controller = new GizmoController3D()
    const room = makeRoomTarget({
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4200, y: 0 }, // 0.2m short edge should be skipped
        { x: 4200, y: 3000 },
        { x: 0, y: 3000 },
      ],
    })
    controller.sync(room, 'gm')

    const handles = collectHandles(controller.group)
    expect(handles.filter(h => h.kind === 'storey-height')).toHaveLength(1)
    expect(handles.filter(h => h.kind === 'edge-stretch')).toHaveLength(4)
    expect(handles.filter(h => h.kind === 'rotate-arc')).toHaveLength(1)

    // Verify top arrow sits at wallTop + (storeys - 1) * storeyHeight + 0.65m
    const storey = handles.find(h => h.kind === 'storey-height')!
    expect(storey.originM[1]).toBeCloseTo(2.7 + 2.7 + 0.65, 5)

    controller.dispose()
  })

  it('builds radius ring, 4 cardinal knobs, storey arrow, and rotate arc for round towers', () => {
    const controller = new GizmoController3D()
    const tower = makeRoomTarget({
      id: 'tower-1',
      tower: { centerMm: { x: 5000, y: 5000 }, radiusMm: 2500 },
    })
    controller.sync(tower, 'gm')

    const handles = collectHandles(controller.group)
    expect(handles.filter(h => h.kind === 'storey-height')).toHaveLength(1)
    expect(handles.filter(h => h.kind === 'edge-stretch')).toHaveLength(0)
    // 1 base ring + 4 cardinal knobs
    expect(handles.filter(h => h.kind === 'tower-radius')).toHaveLength(5)
    expect(handles.filter(h => h.kind === 'rotate-arc')).toHaveLength(1)

    controller.dispose()
  })

  it('builds wall, path, and prop gizmos with accurate metadata', () => {
    const controller = new GizmoController3D()

    controller.sync({
      kind: 'wall',
      id: 'wall-1',
      startMm: { x: 0, y: 0 },
      endMm: { x: 6000, y: 0 },
      elevationMm: 0,
      heightMm: 2400,
    }, 'gm')
    const wallHandles = collectHandles(controller.group)
    expect(wallHandles).toHaveLength(1)
    expect(wallHandles[0].kind).toBe('wall-height')
    expect(wallHandles[0].originM[0]).toBeCloseTo(3, 5)

    controller.sync({
      kind: 'path',
      id: 'path-1',
      centerlineMm: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 8000, y: 0 }],
      elevationMm: 0,
      widthMm: 2000,
    }, 'gm')
    const pathHandles = collectHandles(controller.group)
    expect(pathHandles.filter(h => h.kind === 'path-width')).toHaveLength(2)

    controller.sync({
      kind: 'prop',
      id: 'prop-1',
      positionMm: { x: 2000, y: 3000 },
      elevationMm: 100,
      rotationDeg: 90,
      sizeMm: { width: 1000, depth: 800, height: 1200 },
    }, 'gm')
    const propHandles = collectHandles(controller.group)
    expect(propHandles.filter(h => h.kind === 'prop-rotate')).toHaveLength(1)
    expect(propHandles.filter(h => h.kind === 'prop-elevation')).toHaveLength(1)

    controller.dispose()
  })

  it('supports raycast hitTest, hover highlighting, drag lifecycle, and clean dispose', () => {
    const controller = new GizmoController3D()
    controller.sync({
      kind: 'wall',
      id: 'wall-9',
      startMm: { x: 0, y: 0 },
      endMm: { x: 4000, y: 0 },
      elevationMm: 0,
      heightMm: 2000,
    }, 'gm')

    // Arrow starts at (2, 2.25, 0) pointing up along +Y
    const raycaster = new THREE.Raycaster(
      new THREE.Vector3(2, 2.6, 5),
      new THREE.Vector3(0, 0, -1),
    )
    const hit = controller.hitTest(raycaster)
    expect(hit).not.toBeNull()
    expect(hit!.handle.kind).toBe('wall-height')
    expect(hit!.handle.entityId).toBe('wall-9')

    // Hover switches material color to rose highlight, unhover restores amber
    const mesh = controller.group.children[0].children[0] as THREE.Mesh
    const originalMat = mesh.material
    controller.setHoveredHandle(hit!.handle)
    expect(mesh.material).not.toBe(originalMat)
    expect((mesh.material as THREE.MeshBasicMaterial).color.getHexString()).toBe('f43f5e')
    controller.setHoveredHandle(null)
    expect(mesh.material).toBe(originalMat)

    // Drag lifecycle
    expect(controller.isDragging()).toBe(false)
    expect(controller.beginDrag(hit!.handle, new THREE.Ray(new THREE.Vector3(2, 2.25, 5), new THREE.Vector3(0, 0, -1)))).toBe(true)
    expect(controller.isDragging()).toBe(true)
    const update = controller.updateDrag(new THREE.Ray(new THREE.Vector3(2, 1.25, 5), new THREE.Vector3(0, 0, -1)))
    expect(update).not.toBeNull()
    expect(update!.targetWallHeightMm).toBe(1000)
    expect(update!.hudText).toContain('木篱形态')
    controller.endDrag()
    expect(controller.isDragging()).toBe(false)
    expect(controller.updateDrag(new THREE.Ray(new THREE.Vector3(2, 1.25, 5), new THREE.Vector3(0, 0, -1)))).toBeNull()

    const ray = new THREE.Ray(new THREE.Vector3(2, 2.25, 5), new THREE.Vector3(0, 0, -1))
    expect(controller.beginDrag(hit!.handle, ray)).toBe(true)
    controller.sync(makeRoomTarget(), 'gm')
    expect(controller.getActiveHandle()).toBeNull()
    expect(controller.beginDrag(hit!.handle, ray)).toBe(false)

    // Dispose cleans everything and blocks further syncs
    controller.dispose()
    expect(controller.getStats()).toEqual({ handles: 0, geometries: 0, materials: 0 })
    controller.sync(makeRoomTarget(), 'gm')
    expect(controller.group.visible).toBe(false)
    expect(controller.group.children).toHaveLength(0)
  })
})
