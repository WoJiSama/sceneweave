import type { ExporterPlugin, PointMm, PropCategory, StageMode3D, TimeOfDay, WeatherKind, WorldViewV2 } from '@sceneweave/core'
import { hasNonZeroHeightfield, mapClock } from '@sceneweave/terrain'

type StructureType = 'building' | 'room'

interface EchoisPlacement<T extends string> {
  t: T
  x: number
  z: number
  /** Plan rotation in degrees. */
  r: number
  s: number
}

export interface EchoisBlueprintV2 {
  schemaVersion: 2
  name: string
  environment: { timeOfDay: TimeOfDay; weather: WeatherKind }
  customProps: EchoisPlacement<PropCategory>[]
  structures: EchoisPlacement<StructureType>[]
  terrain?: { stageMode: StageMode3D; minElevationMm: number; maxElevationMm: number; hasHeightfield: boolean }
}

export interface EchoisBlueprintExport {
  blueprint: EchoisBlueprintV2
  json: string
  byteLength: number
  fitsSingleVarBudget: boolean
  warnings: string[]
}

const frameSizeM = 36
const halfFrameM = frameSizeM / 2
const singleVarBudgetBytes = 1950

function footprint(points: readonly PointMm[]) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  return {
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    sizeM: Math.max(maxX - minX, maxY - minY) / 1000,
  }
}

export function buildEchoisBlueprint(view: WorldViewV2): EchoisBlueprintExport {
  const { x, y, width, height } = view.boundsMm
  const centerX = x + width / 2
  const centerY = y + height / 2
  let clipped = width > frameSizeM * 1000 || height > frameSizeM * 1000
  const withinFrame = (coordinate: number) => {
    if (Math.abs(coordinate) > halfFrameM) clipped = true
    return Number(Math.max(-halfFrameM, Math.min(halfFrameM, coordinate)).toFixed(3))
  }
  const place = <T extends string>(t: T, point: PointMm, r: number, s: number): EchoisPlacement<T> => ({
    t, x: withinFrame((point.x - centerX) / 1000), z: withinFrame((point.y - centerY) / 1000), r, s,
  })
  const structure = (kind: StructureType, points: readonly PointMm[]) => {
    const { center, sizeM } = footprint(points)
    if (sizeM > frameSizeM) clipped = true
    return place(kind, center, 0, Math.min(frameSizeM, Math.max(0.001, sizeM)))
  }

  const structures = view.buildings.flatMap(building => {
    const roomIds = new Set(building.roomIds)
    const points = view.rooms.filter(room => roomIds.has(room.id) || room.buildingId === building.id).flatMap(room => room.polygonMm)
    if (points.length) return [structure('building', points)]
    const endpoints = view.walls.filter(wall => wall.buildingId === building.id).flatMap(wall => [wall.startMm, wall.endMm])
    return endpoints.length ? [structure('building', endpoints)] : []
  })
  structures.push(...view.rooms.map(room => structure('room', room.polygonMm)))
  const blueprint: EchoisBlueprintV2 = {
    schemaVersion: 2,
    name: view.name,
    environment: { timeOfDay: mapClock(view.environment).period, weather: view.environment.weather },
    customProps: view.props.map(prop => place(prop.category, prop.positionMm, prop.rotationDeg % 360, prop.scale ?? 1)),
    structures,
  }
  const { heightfield, elevationMm } = view.floor
  const stageMode = view.environment.stageMode ?? 'plinth'
  if (stageMode === 'landscape' || hasNonZeroHeightfield(heightfield)) {
    const runs = heightfield?.rleMm ?? []
    let min = runs[1] ?? 0, max = min
    for (let i = 3; i < runs.length; i += 2) {
      min = Math.min(min, runs[i])
      max = Math.max(max, runs[i])
    }
    blueprint.terrain = { stageMode, minElevationMm: elevationMm + min, maxElevationMm: elevationMm + max, hasHeightfield: !!heightfield }
  }
  const json = JSON.stringify(blueprint)
  const byteLength = new TextEncoder().encode(json).byteLength
  const fitsSingleVarBudget = byteLength <= singleVarBudgetBytes
  const warnings: string[] = []
  if (clipped) warnings.push('场景超出回声岛 36×36 米的可玩范围，超出的坐标或结构尺寸已限制在边界内。')
  if (!fitsSingleVarBudget) warnings.push('蓝图超过单变量 1,950 字节上限。可删减摆件，或通过代码节点的多槽位或模块方式导入。')
  return { blueprint, json, byteLength, fitsSingleVarBudget, warnings }
}

export function createEchoisBlueprintExporter(): ExporterPlugin {
  const extension = '.echois.json'
  return {
    id: 'echois-blueprint', name: 'Echois Blueprint', extension,
    exportView(view) {
      const { json, warnings } = buildEchoisBlueprint(view)
      return { filename: `${view.name}${extension}`, mimeType: 'application/json', data: json, warnings }
    },
  }
}
