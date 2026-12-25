import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping'
import type { Id, PointMm, TerrainExcavationV2, WorldDocumentV2 } from '../world.js'
import { escarpmentCorridor, validEscarpmentGuide } from './escarpment.js'
import { excavationTopMm, footprintInside } from './ownership.js'
import { MAX_EXCAVATION_INTERVALS, MAX_HOST_EXCAVATIONS } from './types.js'

const memberships = ['rooms', 'walls', 'terrainAreas', 'paths', 'props', 'lights', 'privacyMasks', 'notes'] as const

export function hasSpatialFeatures(doc: WorldDocumentV2): boolean {
  const env = doc.environment
  return !!(doc.opening3D || doc.cameraViewpoints?.length || doc.excavations?.length || doc.escarpments?.length || doc.enclosures?.length
    || env.globalWaterLevelMm !== undefined || env.underwater || env.sky || env.landscape
    || doc.floors.some(f => f.terrainDomain || f.visibility || f.surfaceHostFloorId || f.floatingShell)
    || doc.privacyMasks.some(mask => mask.bottomElevationMm !== undefined || mask.topElevationMm !== undefined)
    || doc.terrainAreas.some(area => area.groundSupport)
    || memberships.some(key => doc[key].some(row => row.spaceId || row.supportElevationMm !== undefined)))
}

/** The strict relations namespace is also an old-reader fuse. Never turn on
 * automatic editing because a user added an unrelated world feature. */
export function protectSpatialVersion(doc: WorldDocumentV2): WorldDocumentV2 {
  const needsV2 = doc.escarpments?.length || doc.floors.some(floor => floor.floatingShell)
    || doc.terrainAreas.some(({ groundSupport: rock }) => rock && 'shell' in rock && rock.shell)
    || memberships.some(key => doc[key].some(item => item.supportElevationMm !== undefined))
  const spatialVersion = needsV2 ? 2 : hasSpatialFeatures(doc) ? 1 : undefined
  if (!spatialVersion || (doc.relations?.spatialVersion ?? 0) >= spatialVersion) return doc
  const optedOut = doc.relations?.enabled === false && !doc.relations.spatialVersion
  return { ...doc, relations: { ...doc.relations, enabled: doc.relations?.enabled ?? false, spatialVersion,
    ...(optedOut && { districtCrossings: false as const }) } }
}

type Issue = (path: (string | number)[], message: string) => void

// Coverage at depth k = prior k union (prior k-1 intersect next ring).
// Only hosts with >8 cuts need this. A shared edge alone consumes no interval.
function exceedsDepthLimit(cuts: TerrainExcavationV2[]): boolean {
  if (cuts.length <= MAX_EXCAVATION_INTERVALS) return false
  const levels: MultiPolygon[] = []
  for (const cut of cuts) {
    const ring: Polygon = [cut.polygonMm.map(p => [p.x, p.y])]
    for (let k = levels.length; k >= 0; k--) {
      const extra = k === 0 ? [ring] : polygonClipping.intersection(levels[k - 1], ring)
      if (!extra.length) continue
      if (k === MAX_EXCAVATION_INTERVALS) return true
      levels[k] = levels[k] ? polygonClipping.union(levels[k], extra) : extra
    }
  }
  return false
}

export function checkSpatialReferences(doc: WorldDocumentV2, issue: Issue) {
  if (!hasSpatialFeatures(doc)) return
  const floors = new Map(doc.floors.map(floor => [floor.id, floor]))
  if (floors.size !== doc.floors.length) issue(['floors'], '空间楼层 ID 不能重复')
  const areas = doc.terrainAreas.filter(a => a.kind === 'ground')
  const spaces = new Map([...areas, ...doc.excavations ?? [], ...doc.enclosures ?? [], ...doc.escarpments ?? []].map(space => [space.id, space]))
  const ids = new Set<Id>([doc.id, ...floors.keys(), ...Object.keys(doc.assets)])
  for (const key of [...memberships, 'buildings', 'layers', 'regions', 'assemblies'] as const) {
    for (const item of doc[key] ?? []) ids.add(item.id)
  }
  for (const wall of doc.walls) for (const opening of wall.openings) ids.add(opening.id)
  const layers = new Set(doc.layers?.map(item => item.id))
  if (new Set(areas.map(a => a.id)).size !== areas.length) issue(['terrainAreas'], '地块 ID 不能重复')
  for (const [i, floor] of doc.floors.entries()) {
    if (floor.floatingShell && floor.terrainDomain !== 'patches') {
      issue(['floors', i, 'floatingShell'], '雕塑岩底需要分离地块楼层')
    }
    if (floor.terrainDomain === 'none' && (floor.heightfield || floor.terrainLandforms?.length)) {
      issue(['floors', i, 'terrainDomain'], '无自有地形的楼层不能存放高度场，请先移除地形')
    }
    if (!floor.surfaceHostFloorId) continue
    const host = floors.get(floor.surfaceHostFloorId)
    if (floor.terrainDomain !== 'none' || !host || host.id === floor.id || host.terrainDomain === 'none'
      || (floor.visibility !== 'gm' && host.visibility === 'gm')) {
      issue(['floors', i, 'surfaceHostFloorId'], '贴合地表需选择有地形且对本层受众可见的其他楼层')
    }
  }

  const landscape = doc.environment.landscape
  if (landscape && (floors.get(landscape.baseFloorId)?.terrainDomain ?? (floors.has(landscape.baseFloorId) ? 'continuous' : 'none')) !== 'continuous') {
    issue(['environment', 'landscape'], '远景需要连续地形作为基底')
  }
  const opening = doc.opening3D
  if (opening && (opening.kind === 'composition' ? !floors.has(opening.floorId)
    : !doc.cameraViewpoints?.some(camera => camera.id === opening.viewpointId))) issue(['opening3D'], '默认打开目标不存在')

  const cuts = new Map<Id, TerrainExcavationV2[]>()
  for (const [i, cut] of (doc.excavations ?? []).entries()) {
    const host = floors.get(cut.terrainFloorId)
    if (!host || host.terrainDomain === 'none' || (host.visibility === 'gm' && cut.visibility === 'public' && floors.get(cut.floorId)?.visibility !== 'gm')) {
      issue(['excavations', i, 'terrainFloorId'], '凿岩需要可访问的地形宿主')
    }
    const list = cuts.get(cut.terrainFloorId) ?? []
    list.push(cut)
    cuts.set(cut.terrainFloorId, list)
  }
  for (const list of cuts.values()) {
    if (list.length > MAX_HOST_EXCAVATIONS) issue(['excavations'], '每个地形宿主最多 64 个洞腔')
    else if (exceedsDepthLimit(list)) issue(['excavations'], '同一位置最多允许 8 层洞腔')
  }

  const corridors = new Map<Id, Polygon[]>()
  for (const [i, cliff] of (doc.escarpments ?? []).entries()) {
    const host = floors.get(cliff.floorId)
    const owner = cliff.spaceId ? spaces.get(cliff.spaceId) : undefined
    if (!host || host.terrainDomain === 'none' || (host.terrainDomain === 'patches' && (!owner || !('groundSupport' in owner)))) {
      issue(['escarpments', i, 'floorId'], '立体崖壁需要有地形的楼层，浮空崖壁需归属自然地块')
    }
    if (!validEscarpmentGuide(cliff)) {
      issue(['escarpments', i, 'guideMm'], '请检查崖线自交、控制站顺序与崖高')
      continue
    }
    const rails = escarpmentCorridor(cliff)
    if (!rails) {
      issue(['escarpments', i, 'stations'], '崖面折返或自交，请缩小局部偏移或拉开崖线')
      continue
    }
    const rings: Polygon = rails.map(ring => ring.map(({ x, y }) => [x, y]))
    const footprint = rings.length > 1
      ? polygonClipping.xor([rings[0]], [rings[1]]) : [rings]
    if (cliff.closed && (footprint.length !== 1 || footprint[0].length !== 2)) {
      issue(['escarpments', i, 'stations'], '闭合崖线的两道边界必须连续围合')
      continue
    }
    const local = corridors.get(cliff.floorId) ?? []
    if (local.some(other => footprint.some(part => polygonClipping.intersection(part, other).length))) {
      issue(['escarpments', i, 'guideMm'], '崖壁的地形衔接范围重叠，请移动崖线或将它们合成一条')
    }
    local.push(...footprint)
    corridors.set(cliff.floorId, local)
  }
  const roomSpaces = new Map(doc.rooms.map(room => [room.id, room.spaceId]))
  for (const key of ['excavations', 'enclosures', 'cameraViewpoints', 'escarpments', ...memberships] as const) {
    const spatial = key === 'excavations' || key === 'enclosures' || key === 'cameraViewpoints' || key === 'escarpments'
    for (const [i, item] of (doc[key] ?? []).entries()) {
      if (spatial) {
        if (ids.has(item.id)) issue([key, i, 'id'], '空间对象 ID 不能与现有 ID 重复')
        ids.add(item.id)
        if ('layerId' in item && item.layerId && !layers.has(item.layerId)) issue([key, i, 'layerId'], '所属图层不存在')
      }
      if ((spatial || item.spaceId || ('groundSupport' in item && item.groundSupport)) && !floors.has(item.floorId)) {
        issue([key, i, 'floorId'], '空间对象所在楼层不存在')
      }
      const spaceId = item.spaceId ?? ('roomId' in item && item.roomId ? roomSpaces.get(item.roomId) : undefined)
      if (!spaceId) continue
      const owner = spaces.get(spaceId)
      const fail = (message: string) => issue([key, i, 'spaceId'], message)
      const onHostedCliff = owner && 'guideMm' in owner && floors.get(item.floorId)?.surfaceHostFloorId === owner.floorId
      if (!owner || (owner.floorId !== item.floorId && !onHostedCliff && !('terrainFloorId' in item && owner.floorId === item.terrainFloorId))) {
        fail('所属空间不存在或与楼层不符，请先处理归属对象')
        continue
      }
      const chain = new Set([item.id])
      let next = owner as typeof owner | undefined
      while (next) {
        if (chain.has(next.id) || chain.size > 32) {
          fail('空间归属不能循环或超过 32 层')
          break
        }
        chain.add(next.id)
        next = next.spaceId ? spaces.get(next.spaceId) : undefined
      }
      if (!('terrainFloorId' in owner)) continue
      // A projecting enclosure, its camera target and the mouth frame can
      // deliberately extend outdoors. Occupants and room walls must stay put.
      const points: PointMm[] = 'polygonMm' in item ? item.polygonMm
        : 'centerlineMm' in item ? item.centerlineMm : 'startMm' in item ? [item.startMm, item.endMm]
          : 'positionMm' in item && !('targetMm' in item) ? [item.positionMm] : []
      if (!points.length) continue
      const level = 'elevationMm' in item ? item.elevationMm : owner.bottomElevationMm
      const head = level + ('heightMm' in item ? item.heightMm : 'sizeMm' in item ? item.sizeMm.height * (item.scale ?? 1) : 0)
      const flight = 'centerlineMm' in item && (item.kind === 'stairs' || item.kind === 'ramp')
      const end = flight ? item.toElevationMm ?? level + 1200 : level
      const start = flight ? item.fromElevationMm ?? level : level
      if (!footprintInside(points, owner.polygonMm, 'polygonMm' in item)
        || (flight && (Math.min(start, end) < owner.bottomElevationMm || start > excavationTopMm(owner, points[0])
          || end > excavationTopMm(owner, points[points.length - 1])))
        || level < owner.bottomElevationMm || points.some(p => head > excavationTopMm(owner, p) + 1e-5)) {
        fail('对象 ' + item.id + ' 将越出洞腔，请先移动对象或调整空间归属')
      }
    }
  }
}
