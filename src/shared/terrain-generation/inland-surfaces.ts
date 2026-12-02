import type { PointMm, SceneDocument, SurfaceStyle, TerrainArea } from '../model/scene.js'
import { signedVisualArea, sampleVisualBoundary } from '../visual/geometry.js'
import { visualBase } from '../visual/base.js'
import type { VisualBoundary, VisualEnvironment } from '../visual/types.js'
import { SHORE_MATERIAL_IDS } from '../visual/shore-art.js'
import { compactCanyonId } from '../visual/canyon-detail-art.js'
import { terrainPoints } from '../geometry/geometry.js'
import { naturalEdgeStyle, type NaturalEdgeStyle } from '../visual/natural-edge-finish.js'
import { createTerrainRelief, reliefBounds } from '../geometry/terrain-relief.js'
import type { ExecutionBudget } from '../budget/task-budget.js'
import type { InlandLandform } from './inland-landform.js'

export const FLOOR = 'visual-floor', GROUND = 'visual-layer-ground', DETAILS = 'visual-layer-details', PROPS = 'visual-layer-props'
export const terrainEntity = (id: string) => ({ id, floorId: FLOOR, visibility: 'public' as const, editLocked: false })

export function inlandCanyonLighting({ world, across, along }: InlandLandform, base: VisualEnvironment): VisualEnvironment {
  const origin = world(0, 0), oppositeBank = world(1, 0), downstream = world(0, 1)
  const angle = 22 * Math.PI / 180
  const x = (oppositeBank.x - origin.x) / across * Math.cos(angle) + (downstream.x - origin.x) / along * Math.sin(angle)
  const y = (oppositeBank.y - origin.y) / across * Math.cos(angle) + (downstream.y - origin.y) / along * Math.sin(angle)
  return { ...base, lightDirectionDeg: (Math.round(Math.atan2(y, x) * 180 / Math.PI) + 360) % 360,
    directionalLight: { kind: 'sun', elevationDeg: 39, color: '#FFF0D9', intensity: .86, softness: .22 } }
}

export function inlandPaint(scene: SceneDocument, key: keyof typeof SHORE_MATERIAL_IDS, tint: string | null = null, detail?: { id: string; tint: string | null }): SurfaceStyle {
  const selected = detail && (scene.materials[detail.id] ?? scene.materials[compactCanyonId(detail.id)])
  const id = selected ? selected.id : SHORE_MATERIAL_IDS[key], material = scene.materials[id]
  if (!material) throw new Error('内陆地形缺少固定地表材质：' + id)
  return { base: { materialRef: { id, version: material.version }, tileSizeMm: { ...material.defaultTileSizeMm },
    rotationDeg: 0, alignment: 'world', originMm: { x: 0, y: 0 }, tint: selected && detail ? detail.tint : tint, opacity: 1 }, overlays: [] }
}

export function inlandArea(scene: SceneDocument, id: string, points: PointMm[], height: number, priority: number,
  style: SurfaceStyle, water = false): TerrainArea {
  const ring = signedVisualArea(points) < 0 ? points.slice().reverse() : points
  const area: TerrainArea = { ...terrainEntity(id), boundaryMm: ring.map((positionMm, index) => ({
    id: id + '-p' + index, segmentId: id + '-s' + index, positionMm: { ...positionMm },
  })), groundElevationMm: height, coveragePriority: priority, blocksMovement: water, blocksSight: false,
    movementCostMultiplier: 1, surfaceStyle: style }
  scene.terrainAreas[id] = area
  scene.entityLayers[id] = GROUND
  return area
}

export function inlandRelief(area: TerrainArea, pitch: number, height: (p: PointMm) => number, meter: ExecutionBudget) {
  const grid = createTerrainRelief(reliefBounds(terrainPoints(area)), height, pitch)
  meter.charge({ gridNodes: grid.offsetsMm.length, fieldEvaluations: grid.offsetsMm.length * 8 })
  area.relief = grid
  area.reliefFinish = 'weathered-v3'
}

export const samePoint = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
export function finishContact(area: TerrainArea, contact: readonly PointMm[], style: NaturalEdgeStyle) {
  const ring = area.boundaryMm
  const finish = area.edgeFinish ??= { local: {} }
  for (let i = 1; i < contact.length; i++) {
    const a = contact[i - 1], b = contact[i]
    const segment = ring.find((p, j) => {
      const q = ring[(j + 1) % ring.length].positionMm
      return samePoint(a, p.positionMm) && samePoint(b, q) || samePoint(b, p.positionMm) && samePoint(a, q)
    })
    if (!segment) throw new Error('地貌公共接触线与所存边段不一致：' + area.id)
    finish.local[segment.segmentId] = style
  }
}

export function inlandCurve(id: string, knots: PointMm[], closed: boolean, scale: number, limitHandles = false) {
  const count = closed ? knots.length : knots.length - 1
  const control = (a: PointMm, b: PointMm, c: PointMm, sign: number, segmentLength: number) => {
    const dx = sign * (c.x - b.x) / 7, dy = sign * (c.y - b.y) / 7
    // After rounding a rock nose, two controls can be much closer together
    // than their neighbours. A handle must not loop back across that short segment.
    const factor = limitHandles ? Math.min(1, segmentLength / (3 * Math.max(1, Math.hypot(dx, dy)))) : 1
    return { x: Math.round(a.x + dx * factor), y: Math.round(a.y + dy * factor) }
  }
  const curve: VisualBoundary = { ...terrainEntity(id), layerId: GROUND, closed,
    sampleSpacingMm: Math.min(20000, Math.round(720 * scale)), toleranceMm: Math.min(1000, Math.round(37 * scale)),
    segments: Array.from({ length: count }, (_, i) => {
      const start = knots[i], end = knots[(i + 1) % knots.length]
      const before = knots[i > 0 ? i - 1 : closed ? knots.length - 1 : 0]
      const after = knots[i + 2 < knots.length ? i + 2 : closed ? (i + 2) % knots.length : knots.length - 1]
      const length = Math.hypot(end.x - start.x, end.y - start.y)
      return { id: id + '-c' + i, start, end, control1: control(start, before, end, 1, length), control2: control(end, start, after, -1, length) }
    }), binding: { kind: 'decoration' } }
  return { curve, points: sampleVisualBoundary(curve).points }
}

/** A common seam is sampled once, then both area boundaries bind the exact same chain in their own winding. */
export function installInlandCurve(scene: SceneDocument, line: ReturnType<typeof inlandCurve>, areas: TerrainArea[]) {
  const { points, curve } = line, start = points[0], end = curve.closed ? start : points.at(-1)!
  curve.binding = { kind: 'terrain', sides: areas.map(area => {
    const ring = area.boundaryMm
    const i = ring.findIndex(row => samePoint(row.positionMm, start)), j = ring.findIndex(row => samePoint(row.positionMm, end))
    const reverse = !samePoint(ring[(i + 1) % ring.length].positionMm, points[1])
    return { areaId: area.id, startPointId: ring[reverse ? j : i].id, endPointId: ring[reverse ? i : j].id, reverse }
  }) }
  visualBase(scene)!.boundaries[curve.id] = curve
}

export const bankStyle = (scale: number): NaturalEdgeStyle => ({
  ...naturalEdgeStyle('weathered-ledge'), widthMm: Math.min(3400, Math.round(1520 * Math.sqrt(scale))),
  grainMm: Math.min(4100, Math.round(1150 * Math.sqrt(scale))), grass: .72, rubble: .57,
  color: '#322D31', accentColor: '#B6A48F', weathering: .94,
})
