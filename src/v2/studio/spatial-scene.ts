import {
  emptyPlayerView, filterSceneForAudience, filterWorldForAudience, freezeSnapshot, hasNonZeroHeightfield, isWorldStoreSnapshot, matchesConstructionSite, propFixtureGlow, visibleAudienceFloors,
  type Audience, type AudienceSceneV2, type CameraViewpointV2, type FloorCompositionV2, type Id, type LightingLook, type WorldPointMm,
  type WorldDocumentV2, type WorldViewV2,
} from '@sceneweave/core'
import { bindGeologyToView, editorSupportScene, geologyForView, migrateFloatingShells, prepareSpatialScene, prepareSpatialSceneSteps } from '@sceneweave/terrain'
import { prewarmPlanClouds, prewarmPlanGround, prewarmPlanSamples, visibleLayerView2D } from '@sceneweave/render-canvas2d'
import { filterGroups, type LayerGroup } from './map-views.js'
import { runOpeningSteps } from './opening-steps.js'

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
  composition: FloorCompositionV2, hidden: LayerGroup[] = [], publishing = false, preparePlan = false) {
  return workspaceProjection(doc, audience, composition, hidden, publishing, preparePlan)(floorId)
}

function projectedLayer(view: WorldViewV2, publishing: boolean) {
  const v = visibleLayerView2D(view)
  return publishing && v.audience === 'player'
    ? { ...v, name: 'Sceneweave 玩家地图', floor: { ...v.floor, name: `楼层 ${v.floor.index}` } } : v
}

// A store can retain many snapshots for undo. Keep the two audience
// projections for only the most recently viewed snapshot. Never memoise
// mutable drafts, publications or calls involving a dynamic extension.
interface ProjectionCache {
  scene?: AudienceSceneV2
  floor?: { id: Id; view: WorldViewV2 }
}
let recent = new WeakMap<WorldDocumentV2, Record<Audience, ProjectionCache>>()

function recentProjection(doc: WorldDocumentV2, audience: Audience, publishing: boolean) {
  if (publishing || !isWorldStoreSnapshot(doc) || doc.extensions) return
  let cache = recent.get(doc)
  if (!cache) {
    cache = { gm: {}, player: {} }
    recent = new WeakMap([[doc, cache]])
  }
  return cache[audience]
}

function audienceScene(doc: WorldDocumentV2, audience: Audience, publishing: boolean) {
  const cache = recentProjection(doc, audience, publishing)
  if (cache?.scene) return cache.scene
  const scene = cache && audience === 'gm' ? editorSupportScene(doc) : filterSceneForAudience(doc, audience)
  // The player projection can also feed GM portal lighting. Neither consumer
  // may edit a cached mask, floor or entity in place before the next switch.
  if (cache) cache.scene = freezeSnapshot(scene)
  return scene
}

// The filtered scene itself is the key. A hidden layer, a portal-only
// mask projection or an export has its own input and cannot borrow work.
const pendingPlayers = new WeakMap<AudienceSceneV2, ReturnType<typeof prepareSpatialSceneSteps>>()

/** The first interactive GM viewport may prepare the corresponding player
 * geometry in background slices. A real switch can finish the same iterator
 * synchronously. No partially prepared player scene is ever displayed. */
export async function preparePlayerSwitch(doc: WorldDocumentV2, signal: AbortSignal) {
  if (!isWorldStoreSnapshot(doc) || doc.extensions || doc.relations?.spatialVersion === undefined) return
  await runOpeningSteps((function* () {
    const input = audienceScene(doc, 'player', false)
    if (!input.floors.length) return
    const work = pendingPlayers.get(input) ?? prepareSpatialSceneSteps(input)
    pendingPlayers.set(input, work)
    yield
    while (pendingPlayers.get(input) === work) {
      if (advancePlayer(input, work)) return
      yield
    }
  })(), signal, true)
}

function advancePlayer(input: AudienceSceneV2, work: ReturnType<typeof prepareSpatialSceneSteps>) {
  try {
    const step = work.next()
    if (!step.done) return
    pendingPlayers.delete(input)
    return freezeSnapshot(step.value)
  } catch (error) {
    pendingPlayers.delete(input)
    throw error
  }
}

function preparedWorkspaceScene(input: AudienceSceneV2) {
  const work = pendingPlayers.get(input)
  if (!work) {
    const ready = prepareSpatialScene(input)
    return input.audience === 'player' && Object.isFrozen(input) ? freezeSnapshot(ready) : ready
  }
  for (;;) {
    const ready = advancePlayer(input, work)
    if (ready) return ready
  }
}

function sceneLayers(doc: WorldDocumentV2, audience: Audience, hidden: LayerGroup[], publishing: boolean) {
  const projection = audienceScene(doc, audience, publishing)
  const plans = projection.floors.map(v => filterGroups(v, hidden))
  const floors = plans.map(v => projectedLayer(v, publishing))
  const filtered = floors.some((v, i) => v !== projection.floors[i])
  const input = filtered ? sceneWithFloors(projection, floors,
    audience === 'gm' && hidden.includes('privacyMasks') ? [] : projection.privacyVolumes) : projection
  return { projection, plans, floors, input }
}

// An opening snapshot is immutable. Never reuse its GM projection for a
// publication, a filtered layer set, another document or a player view.
const openings = new WeakMap<WorldDocumentV2, ReturnType<typeof sceneLayers>>()
const publicOpenings = new WeakMap<WorldDocumentV2, AudienceSceneV2 & { readonly audience: 'player' }>()

export function hasPublicPortalSource(doc: WorldDocumentV2) {
  return doc.lights.some(light => light.visibility === 'public')
    || doc.props.some(prop => prop.visibility === 'public' && !!propFixtureGlow(prop))
}

export function prepareOpeningScene(doc: WorldDocumentV2, startIn3D = false) {
  return resolveOpeningScene(doc, startIn3D)
}

async function resolveOpeningScene(doc: WorldDocumentV2, startIn3D: boolean, signal?: AbortSignal,
  initial?: ReturnType<typeof sceneLayers>) {
  if (!isWorldStoreSnapshot(doc) || doc.relations?.spatialVersion === undefined || doc.extensions || openings.has(doc)) return
  await runOpeningSteps((function* () {
    const layers = initial ?? sceneLayers(doc, 'gm', [], false)
    const floorId = !startIn3D && typeof document !== 'undefined' ? openingView(doc).floorId : undefined
    const floor = floorId && layers.input.floors.find(v => v.floor.id === floorId)
    // Independent floors keep this exact view while their siblings resolve
    // support heights. Never lend samples from an unprojected raised deck.
    if (floor && !floor.floor.surfaceHostFloorId && !floor.rooms.some(room => room.supportElevationMm !== undefined) &&
        floor.floor.terrainDomain !== 'patches') prewarmPlanSamples(document, floor)
    if (floorId) {
      prewarmPlanGround(document, layers.input, floorId, true)
      prewarmPlanClouds(document, doc.environment)
    }
    yield
    const plan = yield* prepareSpatialSceneSteps(layers.input, !startIn3D)
    if (floorId) prewarmPlanGround(document, plan, floorId)
    yield
    if (startIn3D && hasPublicPortalSource(doc)) {
      const input = publicLayers(doc, [])
      yield
      const ready = yield* prepareSpatialSceneSteps(input)
      if (ready.audience === 'player') publicOpenings.set(doc, freezeSnapshot(ready) as AudienceSceneV2 & { readonly audience: 'player' })
      yield
    }
    openings.set(doc, layers)
  })(), signal)
}

/** A navigation-only projection for the initial GM viewport. Always resolve
 * the exact supported floors before installing edit, capture or pick targets. */
export function openingNavigation(doc: WorldDocumentV2) {
  if (!isWorldStoreSnapshot(doc) || doc.relations?.spatialVersion === undefined || doc.extensions || openings.has(doc)) return
  const layers = sceneLayers(doc, 'gm', [], false)
  const { projection, plans, floors, input } = layers
  const project = (floorId: Id) => {
    const i = projection.floors.findIndex(v => v.floor.id === floorId)
    if (i < 0) throw new Error('找不到初始楼层')
    return { authorized: projection.floors[i], plan: plans[i], view: floors[i], scene: input }
  }
  return { project, async resolve(floorId: Id, signal: AbortSignal) {
    await resolveOpeningScene(doc, true, signal, layers)
    signal.throwIfAborted()
    const { view, scene } = projectWorkspace(doc, 'gm', floorId, 'world')
    if (!scene) throw new Error('找不到立体场景')
    return { view, scene, publicScene: workspacePublicScene(doc, 'gm', hasPublicPortalSource(doc), []) }
  } }
}

/** The audience and visible groups determine the complete scene. Choosing an
 * editing floor must not independently filter it or re-weld its geology. */
export function workspaceProjection(doc: WorldDocumentV2, audience: Audience,
  composition: FloorCompositionV2, hidden: LayerGroup[] = [], publishing = false, preparePlan = false) {
  // Legacy indoor projects can have independent storeys without a spatial version.
  // Resolve once for all plan heights, retaining the ordinary single-floor fast path.
  const planScene = preparePlan && (visibleAudienceFloors(doc, audience).length > 1
    || doc.environment.globalWaterLevelMm !== undefined || !!doc.environment.sky?.lowClouds?.length
    || !!doc.excavations?.length || !!doc.escarpments?.length)
  if (doc.relations?.spatialVersion === undefined && composition !== 'world' && !planScene) return (floorId: Id) => {
    const cache = recentProjection(doc, audience, publishing)
    const authorized = cache?.floor?.id === floorId ? cache.floor.view : filterWorldForAudience(doc, audience, floorId)
    if (cache) cache.floor = { id: floorId, view: freezeSnapshot(authorized) }
    const plan = filterGroups(authorized, hidden)
    return { authorized, plan, view: projectedLayer(plan, publishing), scene: undefined }
  }
  const opening = audience === 'gm' && !hidden.length && !publishing ? openings.get(doc) : undefined
  const { projection, plans, floors, input } = opening ?? sceneLayers(doc, audience, hidden, publishing)
  const scene = preparedWorkspaceScene(input)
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

function sceneWithFloors(scene: AudienceSceneV2, floors: WorldViewV2[], privacyVolumes = scene.privacyVolumes): AudienceSceneV2 {
  return { ...scene, floors, privacyVolumes,
    escarpments: floors.flatMap(v => v.escarpments ?? []),
    excavations: floors.flatMap(v => v.excavations?.filter(c => c.floorId === v.floor.id) ?? []),
    enclosures: floors.flatMap(v => v.enclosures ?? []),
  }
}

/** Portal lighting uses the player projection with the GM viewport's layer
 * visibility. Core removes layer IDs from published entities, so look up
 * visibility by authored ID after filtering. Player masks always apply. */
export function workspacePublicScene(doc: WorldDocumentV2, audience: Audience, spatial: boolean,
  hidden: readonly LayerGroup[]): (AudienceSceneV2 & { readonly audience: 'player' }) | undefined {
  if (audience !== 'gm' || !spatial) return
  const cached = !hidden.length && publicOpenings.get(doc)
  if (cached) return cached
  return preparedWorkspaceScene(publicLayers(doc, hidden)) as AudienceSceneV2 & { readonly audience: 'player' }
}

function publicLayers(doc: WorldDocumentV2, hidden: readonly LayerGroup[]) {
  // Only the audience projection is shared. The GM's portal masks and
  // hidden layers must never become the player's visible scene.
  const projection = audienceScene(doc, 'player', false)
  const hiddenLayers = new Set(doc.layers?.filter(layer => !layer.visible).map(layer => layer.id))
  const showMasks = !hidden.includes('privacyMasks') && !doc.privacyMasks.some(mask => mask.layerId && hiddenLayers.has(mask.layerId))
  const hiddenIds = new Set<Id>()
  for (const key of ['rooms', 'walls', 'terrainAreas', 'paths', 'props', 'lights', 'notes', 'escarpments', 'excavations', 'enclosures'] as const) {
    const groupHidden = hidden.some(group => group === key)
    if (!groupHidden && !hiddenLayers.size) continue
    for (const item of doc[key] ?? []) {
      if (groupHidden || item.layerId && hiddenLayers.has(item.layerId)) hiddenIds.add(item.id)
    }
  }
  const floors = hiddenIds.size ? projection.floors.map(view => {
    const records = view.derivedRelations?.byEntityId
    const visible = ({ id }: { id: Id }) => !hiddenIds.has(id) && !hiddenIds.has(records?.[id]?.intentOwner.id ?? id)
    const inGroup = <T extends { id: Id }>(items: T[], group: LayerGroup) => hidden.includes(group) ? [] : items.filter(visible)
    return { ...view, rooms: inGroup(view.rooms, 'rooms'), walls: inGroup(view.walls, 'walls'),
      terrainAreas: inGroup(view.terrainAreas, 'terrainAreas'), paths: inGroup(view.paths, 'paths'),
      props: inGroup(view.props, 'props'), lights: inGroup(view.lights, 'lights'), notes: inGroup(view.notes, 'notes'),
      escarpments: view.escarpments?.filter(visible), excavations: view.excavations?.filter(visible),
      enclosures: view.enclosures?.filter(visible),
    }
  }) : undefined
  const source = floors ? sceneWithFloors(projection, floors) : projection
  if (!showMasks) return { ...source, privacyVolumes: [], floors: source.floors.map(view => ({ ...view, privacyMasks: [], privacyVolumes: [] })) }
  return source
}

type FloorProjection = ReturnType<ReturnType<typeof workspaceProjection>>

function withViewLook(view: WorldViewV2, lookStyle?: LightingLook): WorldViewV2 {
  if (view.environment.lookStyle === lookStyle) return view
  const environment = { ...view.environment }
  if (lookStyle === undefined) delete environment.lookStyle
  else environment.lookStyle = lookStyle
  return { ...view, environment }
}

/** Cache each look with its floor views. Only presentation data changes, and
 * each view in a prepared scene keeps its existing geology binding. */
export function workspaceProjectionWithLook(project: ReturnType<typeof workspaceProjection>) {
  const originalFloors = new Map<Id, FloorProjection>()
  const looks = new Map<LightingLook | undefined, {
    floors: Map<Id, FloorProjection>
    sceneCache: WeakMap<AudienceSceneV2, { scene: AudienceSceneV2; views: Map<Id, WorldViewV2> }>
  }>()
  return (floorId: Id, lookStyle: LightingLook | undefined): FloorProjection => {
    let look = looks.get(lookStyle)
    if (!look) {
      look = { floors: new Map(), sceneCache: new WeakMap() }
      looks.set(lookStyle, look)
    }
    const cached = look.floors.get(floorId)
    if (cached) return cached
    let base = originalFloors.get(floorId)
    if (!base) {
      base = project(floorId)
      originalFloors.set(floorId, base)
    }
    let result = base
    if (base.view.environment.lookStyle !== lookStyle || (base.scene && base.scene.environment.lookStyle !== lookStyle)) {
      let scene = base.scene
      let view = withViewLook(base.view, lookStyle)
      if (scene) {
        let projected = look.sceneCache.get(scene)
        if (!projected) {
          const floors = scene.floors.map(floor => bindGeologyToView(withViewLook(floor, lookStyle), geologyForView(floor)))
          projected = { scene: { ...scene, environment: floors[0].environment, floors },
            views: new Map(floors.map(floor => [floor.floor.id, floor])) }
          look.sceneCache.set(scene, projected)
        }
        scene = projected.scene
        view = projected.views.get(floorId)!
      }
      const plan = base.plan === base.view ? view : withViewLook(base.plan, lookStyle)
      if (scene && plan !== view) bindGeologyToView(plan, geologyForView(base.view))
      result = { view, plan, scene, authorized: base.authorized === base.view ? view : withViewLook(base.authorized, lookStyle) }
    }
    look.floors.set(floorId, result)
    return result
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

/** Surface and underground rooms may share both a floor and an XY footprint.
 * Keep the geological host and every audience mask intact. This projection
 * changes only with the construction site, never with the height slider. */
export function planConstructionSite(source: FloorProjection, spaceId: Id | null | undefined): FloorProjection {
  if (spaceId === undefined || !source.scene) return source
  const cuts = source.scene.excavations.filter(c => c.floorId === source.view.floor.id)
  if (!cuts.length || spaceId !== null && !cuts.some(c => c.id === spaceId)) return source
  const scope = (v: WorldViewV2) => {
    const matches = (item: { spaceId?: Id }) => matchesConstructionSite(item, spaceId, cuts)
    const rooms = v.rooms.filter(matches)
    const ids = new Set(rooms.map(r => r.id))
    const member = (item: { spaceId?: Id; roomId?: Id }) => item.roomId ? ids.has(item.roomId) : matches(item)
    return bindGeologyToView({ ...v, rooms,
      walls: v.walls.filter(w => w.roomIds.length ? w.roomIds.some(id => ids.has(id)) : matches(w)),
      props: v.props.filter(member), lights: v.lights.filter(member),
      paths: v.paths.filter(matches), notes: v.notes.filter(matches),
    }, geologyForView(v))
  }
  const view = scope(source.view)
  const scene = { ...source.scene, floors: source.scene.floors.map(f => f.floor.id === view.floor.id ? view : f) }
  return { ...source, view, plan: source.plan === source.view ? view : scope(source.plan), scene }
}

export function projectForExport(doc: WorldDocumentV2, audience: Audience, floorId: Id, world: boolean, planSpaceId?: Id | null) {
  const floors = visibleAudienceFloors(doc, audience)
  const selected = floors.find(f => f.id === floorId) ?? (world && floors[0])
  if (!selected) throw new Error('当前楼层未向玩家公开。请选择公开楼层，或切换为主持人导出。')
  const projection = projectWorkspace(doc, audience, selected.id, world ? 'world' : 'single', [], true)
  const { view, scene } = planConstructionSite(projection, planSpaceId)
  return { view, scene }
}
