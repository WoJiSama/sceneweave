import {
  filterWorldForAudience, isLayerHidden, isLayerLocked, pointInPolygonMm, pointInResolvedMask, streetPatternAssets,
  streetPatternSchema, type BoundsMm, type DistrictEdit, type Id, type PointMm, type PropV2,
  type StreetPatternHouseV2, type StreetPatternPropV2, type StreetPatternV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { extractRoomTemplate, type StreetPatternRecord } from '@sceneweave/storage'

type Source = NonNullable<DistrictEdit['sourceStreet']>
export interface StreetCapture {
  pattern: StreetPatternV2
  source: Source
  skipped: number
}

function localProp(p: Omit<PropV2, 'id' | 'roomId' | 'floorId' | 'layerId'>, positionMm: PointMm,
  angle: number, elevation: number): StreetPatternPropV2 {
  const { name, category, sizeMm, scale, modelSeed, sightlineSegmentsMm, layer, isDecoration, fluidContact, volumeKind,
    textureAssetId, sideTextureAssetId, modelAssetId, glow, tint, packId, nameOrigin } = p
  return { name, category, positionMm, elevationMm: p.elevationMm - elevation, rotationDeg: p.rotationDeg - angle,
    sizeMm, scale, ...(p.mirrored !== undefined && { mirrored: p.mirrored }), modelSeed, sightlineSegmentsMm, layer, isDecoration, fluidContact, volumeKind,
    textureAssetId, sideTextureAssetId, modelAssetId, glow, tint, packId, nameOrigin }
}

export function captureStreet(doc: WorldDocumentV2, roadId: Id, bounds: BoundsMm, id: Id): StreetCapture {
  const road = doc.paths.find(p => p.id === roadId && p.kind === 'road' && p.visibility === 'public')
  if (!road || isLayerHidden(doc.layers, road.layerId) || isLayerLocked(doc, road.layerId) ||
    doc.layers?.some(l => l.id === road.layerId && l.assemblyId)) {
    throw new Error('请先画一条公开道路，或选择未锁定的道路。')
  }
  const inside = (p: PointMm) => p.x >= bounds.x && p.y >= bounds.y &&
    p.x <= bounds.x + bounds.width && p.y <= bounds.y + bounds.height
  const [a, ...rest] = road.centerlineMm, b = rest.at(-1)!
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const cos = (b.x - a.x) / length, sin = (b.y - a.y) / length
  if (!length || rest.some((p, i) => Math.abs((p.y - a.y) * cos - (p.x - a.x) * sin) > 10 ||
    (p.x - road.centerlineMm[i].x) * cos + (p.y - road.centerlineMm[i].y) * sin <= 0)) {
    throw new Error('制作样板时请选择直路。应用时可以沿弯路排布。')
  }
  // Clip the road to the selection so a few metres of shoulder do not change the repeat length.
  let start = 0, end = length
  for (const [origin, delta, low, high] of [[a.x, cos, bounds.x, bounds.x + bounds.width],
    [a.y, sin, bounds.y, bounds.y + bounds.height]]) {
    if (!delta) {
      if (origin < low || origin > high) end = -1
      continue
    }
    const p = (low - origin) / delta, q = (high - origin) / delta
    start = Math.max(start, Math.min(p, q))
    end = Math.min(end, Math.max(p, q))
  }
  const lengthMm = Math.round(end - start)
  if (lengthMm < 3000 || lengthMm > 300000) throw new Error('请框选一段 3 至 300 米长的道路和两侧房屋。')
  const anchorMm = { x: Math.round(a.x + start * cos), y: Math.round(a.y + start * sin) }
  const angle = Math.atan2(sin, cos) * 180 / Math.PI
  const rotate = ({ x, y }: PointMm) => ({ x: Math.round(x * cos + y * sin), y: Math.round(y * cos - x * sin) })
  const local = (point: PointMm) => rotate({ x: point.x - anchorMm.x, y: point.y - anchorMm.y })
  const player = filterWorldForAudience(doc, 'player', road.floorId)
  const visible = (item: { layerId?: Id }) => !isLayerHidden(doc.layers, item.layerId) && !isLayerLocked(doc, item.layerId)
    && !doc.layers?.some(layer => layer.id === item.layerId && layer.assemblyId)
  const rooms = doc.rooms.filter(r => r.floorId === road.floorId)
  // Player entities deliberately omit layer IDs. Check editability on the original layer.
  const editable = new Set(doc.props.filter(p => p.floorId === road.floorId && visible(p)).map(p => p.id))
  const props = player.props.filter(p => !p.token && editable.has(p.id))
  const localDoc = { ...doc, props, notes: [], lights: [] }
  const houses: StreetPatternHouseV2[] = []
  const scenery: StreetPatternV2['scenery'] = []
  const source: Source = { roadId, anchorMm, roomIds: [], propIds: [] }
  let skipped = 0
  for (const r of rooms) {
    if (r.visibility !== 'public' || !visible(r) || !r.polygonMm.every(inside)) continue
    const walls = doc.walls.filter(w => w.roomIds.includes(r.id))
    if (walls.some(w => w.roomIds.length > 1 || !visible(w)) ||
      r.polygonMm.some(p => player.privacyMasks.some(mask => pointInResolvedMask(mask, p)))) {
      skipped++
      continue
    }
    const { room, openings, props: furniture } = extractRoomTemplate(localDoc, r.id, '街道房屋')
    const first = room.polygonMm[0]
    const positionMm = local({ x: r.polygonMm[0].x - first.x, y: r.polygonMm[0].y - first.y })
    if (positionMm.x < 0 || positionMm.x > lengthMm || !room.roof) { skipped++; continue }
    const landmark = /酒馆|教堂|神殿|旅店|tavern|church|temple/i.test(r.name + ' ' + r.purpose)
    const roof = { ...room.roof }
    if (roof.chimneyPositionMm) roof.chimneyPositionMm = rotate(roof.chimneyPositionMm)
    if (Math.abs(sin) > Math.abs(cos) && roof.ridgeAxis !== 'auto') roof.ridgeAxis = roof.ridgeAxis === 'x' ? 'y' : 'x'
    const publicOpenings = openings.filter(o => !o.secret).map(o => ({
      kind: o.kind, edgeIndex: o.edgeIndex, centerOffsetMm: Math.round(o.offsetFromEdgeStartMm), widthMm: o.widthMm,
      sillMm: o.sillMm, heightMm: o.heightMm, state: o.state, locked: o.locked,
    }))
    const building = doc.buildings.find(b => b.id === r.buildingId)
    houses.push({
      positionMm, name: room.name, purpose: room.purpose, rule: landmark ? 'unique' : 'repeat', vary: !landmark,
      yardDepthMm: landmark ? 0 : 2500, floorMaterial: room.floorMaterial, floorTextureAssetId: room.floorTextureAssetId,
      polygonMm: room.polygonMm.map(rotate), wallStyle: room.wallStyle, wallThicknessMm: room.wallThicknessMm,
      wallHeightMm: room.wallHeightMm, roof, frontage: room.frontage,
      facade: building?.facade, packId: r.packId ?? building?.packId,
      openings: publicOpenings, furniture: furniture.map(p => localProp(p, rotate(p.positionMm), angle, r.elevationMm)),
    })
    source.roomIds.push(r.id)
  }
  if (!houses.length) throw new Error('框内需要至少一栋完整的公开独栋房屋。请把整栋房屋和相邻直路一起框入。')
  for (const p of props) {
    if (!inside(p.positionMm) || p.roomId || rooms.some(r => pointInPolygonMm(p.positionMm, r.polygonMm))) continue
    const positionMm = local(p.positionMm)
    if (positionMm.x < 0 || positionMm.x > lengthMm) continue
    scenery.push({ rule: p.layer === 'canopy' || p.isDecoration ? 'scatter' : 'repeat',
      prop: localProp(p, positionMm, angle, road.elevationMm) })
    source.propIds.push(p.id)
  }
  if (houses.length > 64 || scenery.length > 512) throw new Error('请缩小选框，每段最多 64 户和 512 件户外物件。')
  return { source, skipped, pattern: { id, name: '街道样板', lengthMm, roadWidthMm: road.widthMm,
    roadMaterial: road.material, houses, scenery, lampSpacingMm: 12000 } }
}

export interface StreetSettings {
  name: string
  lampSpacingMm: number
  houses: Record<Id, { rule?: 'repeat' | 'unique' | 'skip'; vary?: boolean; yardDepthMm?: number }>
  scenery: Record<Id, 'repeat' | 'scatter' | 'unique' | 'skip'>
}

export function sceneryRule(item: StreetPatternV2['scenery'][number]) {
  return item.prop.category === 'market-stall' ? 'skip' : item.rule
}

/** Keep source IDs aligned with the filtered rules. They are never part of a saved pattern. */
export function configureStreet(capture: StreetCapture, settings: StreetSettings) {
  const { source, pattern } = capture
  const roomIds: Id[] = [], propIds: Id[] = [], keepIds: Id[] = []
  const houses = pattern.houses.flatMap((house, i) => {
    const id = source.roomIds[i]
    const changes = settings.houses[id]
    const rule = changes?.rule ?? house.rule
    if (rule === 'skip') { keepIds.push(id); return [] }
    roomIds.push(id)
    return [{ ...house, ...changes, rule }]
  })
  const scenery = pattern.scenery.flatMap((item, i) => {
    const id = source.propIds[i]
    const rule = settings.scenery[id] ?? sceneryRule(item)
    if (rule === 'skip') { keepIds.push(id); return [] }
    propIds.push(id)
    return [{ ...item, rule }]
  })
  return { source: { ...source, roomIds, propIds, keepIds },
    pattern: { ...pattern, name: settings.name.trim(), lampSpacingMm: settings.lampSpacingMm, houses, scenery } }
}

export function streetRecord(pattern: StreetPatternV2, doc: WorldDocumentV2): StreetPatternRecord {
  const result = streetPatternSchema.safeParse(pattern)
  if (!result.success) throw new Error('请检查名称、房屋、庭院和路灯间距。每份样板至少需要保留一栋房屋。')
  const assets = Object.fromEntries([...streetPatternAssets(pattern)].map(id => [id, doc.assets[id]]))
  return { pattern: result.data, assets }
}
