import {
  cartographyHash, filterWorldForAudience, isLayerHidden, sameJsonValue,
  type PointMm, type WorldDocumentV2, type WorldViewV2,
} from '@sceneweave/core'
import { districtBounds } from '@sceneweave/generators'
import {
  sampleStagePart, STAGE_END_MS, type Stage2D, type StageGhost, type StagePart,
} from '@sceneweave/render-canvas2d'

function center(points: PointMm[]) {
  const b = districtBounds(points)
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

function arrange(groups: StagePart[], ghosts: StageGhost[], upstream?: PointMm) {
  const origins = groups.map(p => ({ x: p.xMm, y: p.yMm })).concat(ghosts.map(g => g.center))
  const origin = upstream ?? center(origins)
  const distance = (x: number, y: number) => Math.hypot(x - origin.x, y - origin.y)
  const reach = origins.reduce((r, p) => Math.max(r, distance(p.x, p.y)), 1)
  for (const g of ghosts) g.delay = distance(g.center.x, g.center.y) / reach
  for (const p of groups) p.delay = distance(p.xMm, p.yMm) / reach
}

/** Only the visible floor contributes silhouettes. Geometry is immutable and shared with the old snapshot. */
function removed(old: WorldViewV2, view: WorldViewV2, replaced: Set<string>) {
  const ghosts: StageGhost[] = []
  const present = new Set([...view.rooms, ...view.props, ...view.terrainAreas, ...view.paths, ...view.escarpments ?? []].map(o => o.id))
  const gone = (item: { id: string; layerId?: string }) => ghosts.length < 180 && !isLayerHidden(old.layers, item.layerId)
    && (!present.has(item.id) || replaced.has(item.id))
  function outline(id: string, pts: PointMm[], kind: StageGhost['kind'], strokeMm?: number) {
    const b = districtBounds(pts)
    ghosts.push({ center: center(pts), outline: pts, radius: Math.hypot(b.width, b.height) / 2,
      kind, strokeMm, seed: cartographyHash(id), delay: 0 })
  }
  for (const area of old.terrainAreas) if (gone(area)) outline(area.id, area.polygonMm, area.kind === 'water' ? 'water' : 'ink')
  for (const cliff of old.escarpments ?? []) if (gone(cliff)) {
    outline(cliff.id, cliff.closed ? [...cliff.guideMm, cliff.guideMm[0]] : cliff.guideMm, 'stone', 450)
  }
  for (const path of old.paths) if (gone(path)) outline(path.id, path.centerlineMm, 'ink', path.widthMm)
  for (const room of old.rooms) if (gone(room)) outline(room.id, room.polygonMm, 'ink')
  for (const p of old.props) if (gone(p)) {
    const kind = p.category === 'boulder' ? 'stone' : p.layer === 'canopy' || p.category === 'shrub' ? 'leaf' : 'ink'
    const prop = p.token || p.textureAssetId || p.modelAssetId ? undefined : p
    ghosts.push({ center: p.positionMm, prop, radius: Math.max(p.sizeMm.width, p.sizeMm.depth) * (p.scale ?? 1) * 0.54,
      kind, seed: cartographyHash(p.id), delay: 0 })
  }
  return ghosts
}

/** Both live editors sample the same clock. Static exports and history have no reference to it. */
export function placementMotion(before: WorldDocumentV2, view: WorldViewV2, districtEdit = false) {
  if (view.audience !== 'gm' || before.id !== view.sourceId || view.environment.artStyle2D === 'lineArt'
    || !before.floors.some(f => f.id === view.floor.id)) return
  const old = filterWorldForAudience(before, 'gm', view.floor.id)
  const replaced = new Set<string>()
  const parts = new Map<string, StagePart>()
  const groups: StagePart[] = []
  function group(wave: StagePart['wave'], at: PointMm, baseMm?: number): StagePart {
    const entry = { xMm: at.x, yMm: at.y, baseMm, scale: 1, heightScale: 1, alpha: 1, progress: 1, wave, delay: 0 }
    groups.push(entry)
    return entry
  }
  function changes<T extends { id: string }>(prior: T[], current: T[], differs: (a: T, b: T) => boolean = sameEntityChanged) {
    const previous = new Map(prior.map(o => [o.id, o]))
    return current.filter(o => {
      const was = previous.get(o.id)
      if (!was) return true
      if (!differs(was, o)) return false
      replaced.add(o.id)
      return true
    })
  }
  function sameEntityChanged(a: unknown, b: unknown) { return districtEdit && !sameJsonValue(a, b) }
  const terrain = changes(old.terrainAreas, view.terrainAreas)
  let upstream: PointMm | undefined
  for (const a of terrain) {
    const source = a.fluid?.mode === 'river' ? a.fluid.centerlineMm?.[0] : undefined
    upstream ??= source
    parts.set(a.id, group(1, source ?? center(a.polygonMm)))
  }
  const paths = changes(old.paths, view.paths)
  for (const p of paths) parts.set(p.id, group(2, p.centerlineMm[0]))
  const cliffs = changes(old.escarpments ?? [], view.escarpments ?? [])
  for (const c of cliffs) parts.set(c.id, group(2, c.guideMm[0]))
  const rooms = changes(old.rooms, view.rooms)
  const addedRooms = new Map(rooms.map(r => [r.id, r]))
  for (const building of view.buildings) {
    const added = building.roomIds.flatMap(id => addedRooms.get(id) ?? [])
    if (!added.length) continue
    const entry = group(3, center(added.flatMap(room => room.polygonMm)), added[0].elevationMm)
    if (added.length === building.roomIds.length) parts.set(building.id, entry)
    for (const room of added) parts.set(room.id, entry)
  }
  for (const r of rooms) if (!parts.has(r.id)) parts.set(r.id, group(3, center(r.polygonMm), r.elevationMm))
  for (const wall of view.walls) {
    if (wall.roomIds.some(id => !addedRooms.has(id))) continue
    const entry = parts.get(wall.roomIds[0]) ?? (wall.buildingId && parts.get(wall.buildingId))
    if (entry) parts.set(wall.id, entry)
  }
  const added = changes(old.props, view.props, (a, b) =>
    a.category !== b.category || a.modelSeed !== b.modelSeed || a.modelAssetId !== b.modelAssetId ||
    a.textureAssetId !== b.textureAssetId || sameEntityChanged(a, b))
  const fences = added.filter(p => p.category === 'wooden-fence')
  const clusters = new Map<string, StagePart>()
  const bounds = added.length > 128 ? districtBounds(added.map(p => p.positionMm)) : undefined
  let fenceIndex = 0
  for (const prop of added) {
    const room = prop.roomId && parts.get(prop.roomId)
    if (room) { parts.set(prop.id, room); continue }
    if (prop.category === 'wooden-fence' || prop.category === 'bridge-rail') {
      parts.set(prop.id, group(2, prop.positionMm))
      continue
    }
    if (!bounds) { parts.set(prop.id, group(4, prop.positionMm)); continue }
    const w = Math.max(1, (bounds.width + 1) / 12), h = Math.max(1, (bounds.height + 1) / 9)
    const col = Math.floor((prop.positionMm.x - bounds.x) / w), row = Math.floor((prop.positionMm.y - bounds.y) / h)
    const key = col + ':' + row
    let entry = clusters.get(key)
    if (!entry) {
      entry = group(4, { x: bounds.x + (col + 0.5) * w, y: bounds.y + (row + 0.5) * h })
      clusters.set(key, entry)
    }
    parts.set(prop.id, entry)
  }
  const ghosts = removed(old, view, replaced)
  if (!groups.length && !ghosts.length) return
  const staged = districtEdit || ghosts.length || terrain.length || paths.length || cliffs.length || added.length > 1 || fences.length
  let start: number | undefined
  // Keep the short, immediate response of a single stamp or manual room command.
  if (!staged) {
    const stagger = Math.min(40, 140 / Math.max(1, groups.length - 1))
    return (now: number) => {
      start ??= now
      const elapsed = now - start
      if (elapsed >= 300 + (groups.length - 1) * stagger) return
      for (let i = 0; i < groups.length; i++) {
        const t = Math.max(0, Math.min(1, (elapsed - i * stagger) / 300)) - 1
        const offset = t * t * (2.55 * t + 1.55)
        groups[i].scale = 1 + 0.26 * offset
        groups[i].heightScale = 1 + 0.64 * offset
      }
      return parts
    }
  }
  arrange(groups, ghosts, upstream)
  for (const fence of fences) parts.get(fence.id)!.delay = fenceIndex++ / Math.max(1, fences.length - 1)
  const water = terrain.some(a => a.kind === 'water')
  const steps = [water ? '铺开水岸' : terrain.length ? '铺设地面' : '',
    cliffs.length ? '勾勒崖壁' : fences.length ? '围起木篱' : paths.some(p => p.kind === 'bridge') ? '搭起木桥' : paths.length ? '铺开街道' : '',
    rooms.length ? '建起房屋' : '', added.length > fences.length ? water ? '种下岸树' : '布置景物' : ''].filter(Boolean)
  const stage: Stage2D = { parts, elapsed: 0, ghosts, caption: '正在重塑 · ' + (steps.join(' → ') || '收起旧景') }
  // Keep the sand table and plan on one timeline. Exclude the initial 2D
  // sheet preparation cost from the collapse and first wave.
  stage.ready = now => {
    start = now
    stage.ready = undefined
    stage.elapsed = 0
    for (const part of groups) sampleStagePart(part, 0)
  }
  const frame = Object.assign(parts, { stage })
  return (now: number) => {
    start ??= now
    stage.elapsed = now - start
    if (stage.elapsed >= (groups.length ? STAGE_END_MS : 220)) return
    for (const part of groups) sampleStagePart(part, stage.elapsed)
    return frame
  }
}
