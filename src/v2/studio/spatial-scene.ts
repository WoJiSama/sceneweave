import {
  emptyPlayerView, filterSceneForAudience, filterWorldForAudience, hasNonZeroHeightfield, visibleAudienceFloors,
  type Audience, type AudienceSceneV2, type CameraViewpointV2, type FloorCompositionV2, type Id, type WorldPointMm,
  type WorldDocumentV2, type WorldViewV2,
} from '@sceneweave/core'
import { bindGeologyToView, geologyForView, migrateFloatingShells, prepareSpatialScene } from '@sceneweave/terrain'
import { visibleLayerView2D } from '@sceneweave/render-canvas2d'
import { filterGroups, type LayerGroup } from './map-views.js'

export function openingView(doc: WorldDocumentV2, arrivalFloor?: Id, audience: Audience = 'gm') {
  const source = !arrivalFloor && audience === 'player' && doc.opening3D ? filterSceneForAudience(doc, audience) : doc
  const start = arrivalFloor ? undefined : source.opening3D
  const pose = start?.kind === 'viewpoint' ? source.cameraViewpoints?.find(v => v.id === start.viewpointId) : undefined
  const choice = start?.kind === 'composition' ? start : pose
  const floors = visibleAudienceFloors(doc, audience)
  const floorId = floors.find(f => f.id === (arrivalFloor ?? choice?.floorId))?.id ?? floors[0]?.id ?? emptyPlayerView(doc).floor.id
  return { floorId, composition: choice?.composition ?? 'single', pose }
}

export type ViewpointRequest = { id: Id; arrive: boolean }
export type CapturePose = Pick<CameraViewpointV2, 'positionMm' | 'targetMm' | 'verticalFovDeg'>

export function prepareOpeningFloatingShells(doc: WorldDocumentV2) {
  const needsShellMigration = doc.terrainAreas.some(({ groundSupport: support }) =>
    (support?.mode === 'auto' || support?.mode === 'floating') && support.shell === undefined)
    || doc.floors.some(floor => floor.terrainDomain === 'patches' && !floor.floatingShell && hasNonZeroHeightfield(floor.heightfield))
  if (!needsShellMigration) return { next: doc, restoredGeometry: undefined }
  const next = migrateFloatingShells(doc)
  return { next, restoredGeometry: previousFloatingGeometry(doc, next) }
}

export function previousFloatingGeometry(before: WorldDocumentV2, after: WorldDocumentV2): WorldDocumentV2 | undefined {
  if (before === after) return
  const oldFloors = new Map(before.floors.map(floor => [floor.id, floor.floatingShell]))
  const oldSupport = new Map(before.terrainAreas.map(area => [area.id, area.groundSupport]))
  let changed = false
  const floors = after.floors.map(floor => {
    if (floor.floatingShell !== 'contour' || oldFloors.get(floor.id) !== undefined) return floor
    changed = true
    return { ...floor, floatingShell: 'legacy' as const }
  })
  const terrainAreas = after.terrainAreas.map(area => {
    const previous = oldSupport.get(area.id), current = area.groundSupport
    if (!(previous?.mode === 'auto' || previous?.mode === 'floating') || previous.shell !== undefined ||
        !current || !('shell' in current) || current.shell !== 'contour') return area
    changed = true
    return { ...area, groundSupport: { ...current, shell: 'legacy' as const } }
  })
  return changed ? { ...after, floors, terrainAreas } : undefined
}

export function escarpmentPlacementSupport(view: WorldViewV2, scene: AudienceSceneV2 | undefined, point: WorldPointMm, targetId?: Id) {
  const hostId = view.floor.surfaceHostFloorId ?? view.floor.id
  const host = scene?.floors.find(floor => floor.floor.id === hostId) ?? view
  const cliffs = host.escarpments
  if (!cliffs?.length) return
  const spans = geologyForView(host).terrainIntervalsAt(hostId, point, 'excavated')
  const top = spans.find(span => Math.abs(span.topElevationMm - point.elevationMm) < 60)
  const id = top?.topCliffId ?? targetId
  return { supportElevationMm: Math.round(point.elevationMm), spaceId: cliffs.find(cliff => cliff.id === id)?.id }
}

/** Editor visibility is applied after the audience projection, before any geometry
 * is derived. Keep the common, single-floor legacy case lazy. */
export function projectWorkspace(doc: WorldDocumentV2, audience: Audience, floorId: Id,
  composition: FloorCompositionV2, hidden: LayerGroup[] = [], publishing = false) {
  return workspaceProjection(doc, audience, composition, hidden, publishing)(floorId)
}

/** The audience and visible groups determine the complete scene. Choosing an
 * editing floor must not independently filter it or re-weld its geology. */
export function workspaceProjection(doc: WorldDocumentV2, audience: Audience,
  composition: FloorCompositionV2, hidden: LayerGroup[] = [], publishing = false) {
  const publish = (v: WorldViewV2) => publishing && audience === 'player'
    ? { ...v, name: 'Sceneweave 玩家地图', floor: { ...v.floor, name: `楼层 ${v.floor.index}` } } : v
  if (doc.relations?.spatialVersion === undefined && composition !== 'world') return (floorId: Id) => {
    const authorized = filterWorldForAudience(doc, audience, floorId)
    const plan = filterGroups(authorized, hidden)
    return { authorized, plan, view: publish(visibleLayerView2D(plan)), scene: undefined }
  }
  const projection = filterSceneForAudience(doc, audience)
  const plans = projection.floors.map(v => filterGroups(v, hidden))
  const floors = plans.map(v => publish(visibleLayerView2D(v)))
  const filtered = floors.some((v, i) => v !== projection.floors[i])
  const scene = prepareSpatialScene(filtered ? {
    ...projection, floors,
    escarpments: floors.flatMap(v => v.escarpments ?? []),
    excavations: floors.flatMap(v => v.excavations?.filter(c => c.floorId === v.floor.id) ?? []),
    enclosures: floors.flatMap(v => v.enclosures ?? []),
    privacyVolumes: audience === 'gm' && hidden.includes('privacyMasks') ? [] : projection.privacyVolumes,
  } : projection)
  return (floorId: Id) => {
    const index = projection.floors.findIndex(v => v.floor.id === floorId)
    if (index < 0) {
      const empty = emptyPlayerView(doc)
      return { authorized: empty, plan: empty, view: empty, scene: undefined }
    }
    const view = scene.floors.find(v => v.floor.id === floorId)!
    const plan = visiblePlan(plans[index], view, floors[index])
    return { authorized: projection.floors[index], plan, view, scene }
  }
}

// Preserve invisible layers for the layer manager. Canvas rendering applies
// its own layer projection, so use the same supported heights and host here.
function visiblePlan(active: WorldViewV2, resolved: WorldViewV2, input: WorldViewV2) {
  if (active === input) return resolved
  const plan = { ...resolved, layers: active.layers }
  bindGeologyToView(plan, geologyForView(resolved))
  return plan
}

export function projectForExport(doc: WorldDocumentV2, audience: Audience, floorId: Id, world: boolean) {
  const floors = visibleAudienceFloors(doc, audience)
  const selected = floors.find(f => f.id === floorId) ?? (world && floors[0])
  if (!selected) throw new Error('当前楼层未向玩家公开。请选择公开楼层，或切换为主持人导出。')
  const { view, scene } = projectWorkspace(doc, audience, selected.id, world ? 'world' : 'single', [], true)
  return { view, scene }
}
