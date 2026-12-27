import type { AudienceSceneV2, Id, LowCloudBandV2, TerrainExcavationV2, WorldViewV2 } from '../world.js'

export type PlanBelowMode = 'depth-fade' | 'none'
export type PlanAboveCue = 'none' | 'shadow' | 'outline'
export interface PlanViewSliceConfig {
  elevationMm: 'auto' | number
  belowMode: PlanBelowMode
  aboveCue: PlanAboveCue
}

export interface PlanSliceOptions {
  /** undefined follows the closest cavity, null explicitly chooses the surface. */
  spaceId?: Id | null
  /** Disable all editor-only annotations for image publication. */
  editorAids?: boolean
}

export type PlanSliceLayerRole = 'active' | 'below-backdrop' | 'above-solid' | 'above-cue' | 'hidden'
export interface ResolvedPlanSliceLayer {
  readonly view: WorldViewV2
  readonly floorId: Id
  readonly elevationMm: number
  readonly role: PlanSliceLayerRole
  /** Colour blend weight. A reference layer always stays opaque. */
  readonly depthFade: number
}

export interface PlanElevationLandmark {
  readonly elevationMm: number
  readonly kind: 'floor' | 'top' | 'ocean' | 'panorama' | 'space'
  readonly label: string
}

export interface PlanHostSection {
  readonly terrainFloorId: Id
  readonly elevationMm: number
  readonly excavationIds: readonly Id[]
}

export interface ResolvedPlanViewSlice {
  readonly scene: AudienceSceneV2
  readonly config: PlanViewSliceConfig
  readonly elevationMm: number
  readonly autoElevationMm: number
  readonly activeFloorId: Id
  readonly displayFloorId?: Id
  readonly activeFloorAboveView: boolean
  readonly readOnly: boolean
  readonly hasUpperSolids: boolean
  readonly layers: readonly ResolvedPlanSliceLayer[]
  readonly landmarks: readonly PlanElevationLandmark[]
  readonly hostSections: readonly PlanHostSection[]
  readonly showOcean: boolean
  readonly visibleLowClouds: readonly LowCloudBandV2[]
}

export function defaultPlanViewSliceConfig(): PlanViewSliceConfig {
  return { elevationMm: 'auto', belowMode: 'depth-fade', aboveCue: 'shadow' }
}

export function planDepthFade(deltaMm: number) {
  return .15 + .40 * (1 - Math.exp(-Math.max(0, deltaMm) / 18000))
}

export function hasPlanElevation(scene: AudienceSceneV2) {
  return scene.floors.length > 1 || scene.environment.globalWaterLevelMm !== undefined
    || !!(scene.excavations.length || scene.escarpments?.length || scene.environment.sky?.lowClouds?.length)
}

// Reuse the envelope of an immutable audience projection across slider frames.
// This is a ruler estimate, never a clipping plane or an inferred floor.
const tops = new WeakMap<WorldViewV2, number>()
function planTop(view: WorldViewV2) {
  const cached = tops.get(view)
  if (cached !== undefined) return cached
  const { floor } = view
  let top = floor.elevationMm + 1800
  const field = floor.heightfield?.rleMm
  if (field) for (let i = 1; i < field.length; i += 2) top = Math.max(top, floor.elevationMm + field[i])
  for (const wall of view.walls) top = Math.max(top, wall.elevationMm + wall.heightMm)
  const buildings = new Map(view.buildings.map(b => [b.id, b]))
  for (const room of view.rooms) {
    const building = room.buildingId && buildings.get(room.buildingId)
    const profile = building ? building.profile : undefined
    const count = room.storeySection?.storeys ?? room.frontage?.storeys ?? profile?.storeys ?? 1
    const height = room.storeySection?.heightMm ?? profile?.storeyHeightMm ?? 3000
    const roof = room.frontage?.roof ?? (building ? building.roof : undefined)
    const rise = !roof || room.storeySection?.hasRoof === false ? 0 : Math.min(6000, 3000 * Math.tan(roof.pitchDeg * Math.PI / 180))
    top = Math.max(top, room.elevationMm + count * height + rise)
  }
  for (const prop of view.props) top = Math.max(top, prop.elevationMm + prop.sizeMm.height * (prop.scale ?? 1))
  for (const area of view.terrainAreas) top = Math.max(top, area.elevationMm)
  for (const path of view.paths) top = Math.max(top, path.fromElevationMm ?? path.elevationMm, path.toElevationMm ?? path.elevationMm)
  for (const enclosure of view.enclosures ?? []) top = Math.max(top, enclosure.baseElevationMm + enclosure.shape.heightMm)
  for (const cliff of view.escarpments ?? []) for (const station of cliff.stations) top = Math.max(top, station.topElevationMm)
  top = Math.ceil(top)
  tops.set(view, top)
  return top
}

function constructionSpace(scene: AudienceSceneV2, view: WorldViewV2, spaceId?: Id | null) {
  if (spaceId === null) return
  const e = view.floor.elevationMm
  const cuts = scene.excavations.filter(c => c.floorId === view.floor.id)
  const explicit = cuts.find(c => c.id === spaceId)
  if (explicit) return explicit
  // An unrelated basement on this floor must not pull a surface editor underground.
  return cuts.filter(c => c.bottomElevationMm + c.clearHeightMm > e)
    .sort((a, b) => Math.abs(a.bottomElevationMm - e) - Math.abs(b.bottomElevationMm - e)
      || a.clearHeightMm - b.clearHeightMm || a.id.localeCompare(b.id))[0]
}

function autoHeight(scene: AudienceSceneV2, view: WorldViewV2, datum: number, cut?: TerrainExcavationV2) {
  const next = scene.floors.reduce((h, { floor }) => floor.id !== view.floor.id && floor.elevationMm > datum
    ? Math.min(h, floor.elevationMm) : h, Infinity)
  let h = planTop(view) + 1000
  const water = scene.environment.globalWaterLevelMm
  if (water !== undefined && water > datum) {
    const domes = scene.enclosures.filter(e => e.floorId === view.floor.id && e.sealMedium && e.baseElevationMm < water)
    if (domes.length) h = Math.max(...domes.map(e => e.baseElevationMm + e.shape.heightMm)) + 1000
    h = Math.min(h, water - 1)
  }
  if (cut) h = Math.max(datum, cut.bottomElevationMm + Math.min(2200, Math.floor(cut.clearHeightMm * .7)))
  return Math.max(datum, Math.min(h, next - 1))
}

function target(scene: AudienceSceneV2, activeFloorId: Id, options: PlanSliceOptions) {
  const active = scene.floors.find(v => v.floor.id === activeFloorId)
  if (!active || scene.floors.some(v => v.sourceId !== scene.sourceId || v.audience !== scene.audience)) {
    throw new Error('俯视楼层必须来自同一工程的当前受众视图')
  }
  const cut = constructionSpace(scene, active, options.spaceId)
  const explicit = cut && options.spaceId === cut.id ? cut : undefined
  const datum = explicit?.bottomElevationMm ?? active.floor.elevationMm
  return { active, datum, explicit, autoElevationMm: autoHeight(scene, active, datum, cut) }
}

export function computeAutoPlanElevationMm(scene: AudienceSceneV2, activeFloorId: Id, options: PlanSliceOptions = {}) {
  return target(scene, activeFloorId, options).autoElevationMm
}

function landmarks(scene: AudienceSceneV2, layers: ResolvedPlanSliceLayer[], explicit?: TerrainExcavationV2) {
  const heights = new Map<number, PlanElevationLandmark>()
  const add = (elevationMm: number, kind: PlanElevationLandmark['kind'], label: string) =>
    heights.set(elevationMm, { elevationMm, kind, label })
  for (const { view } of layers) add(planTop(view), 'top', view.floor.name + ' · 顶部')
  for (const { view } of layers) add(view.floor.elevationMm, 'floor', view.floor.name)
  if (explicit) add(explicit.bottomElevationMm, 'space', '建造空间')
  const water = scene.environment.globalWaterLevelMm
  if (water !== undefined) add(water, 'ocean', '海面')
  add(Math.max(...heights.keys(), ...(scene.environment.sky?.lowClouds ?? []).map(c => c.baseElevationMm + c.thicknessMm)) + 2000, 'panorama', '全景')
  return [...heights.values()].sort((a, b) => a.elevationMm - b.elevationMm)
}

export function isSolidPlanLayer(layer: ResolvedPlanSliceLayer) {
  return layer.role !== 'hidden' && layer.role !== 'above-cue'
}

/** The physical camera stays above the geometry. Only the part of a cloud
 * between the observer and the map contributes to a plan image. */
function planClouds(scene: AudienceSceneV2, h: number, bottom: number): LowCloudBandV2[] {
  return (scene.environment.sky?.lowClouds ?? []).flatMap(band => {
    const base = Math.max(bottom, band.baseElevationMm)
    const top = Math.min(h, band.baseElevationMm + band.thicknessMm)
    if (top < base) return []
    const thicknessMm = top - base
    if (thicknessMm === band.thicknessMm) return [band]
    return [{ ...band, baseElevationMm: base, thicknessMm, opacity: (band.opacity ?? .72) * thicknessMm / band.thicknessMm }]
  })
}

/** One semantic slice of a filtered, layer-projected scene. H is absolute,
 * independent of the camera's mounting height, the roof mode and 3D composition. */
export function resolvePlanViewSlice(scene: AudienceSceneV2, activeFloorId: Id,
  config = defaultPlanViewSliceConfig(), options: PlanSliceOptions = {}): ResolvedPlanViewSlice {
  const { active, datum, explicit, autoElevationMm } = target(scene, activeFloorId, options)
  const h = config.elevationMm === 'auto' || !Number.isFinite(config.elevationMm)
    ? autoElevationMm : Math.round(config.elevationMm)
  const isolated = config.belowMode === 'none'
  const cue = scene.audience === 'gm' && options.editorAids !== false ? config.aboveCue : 'none'
  const ordered = scene.floors.map(view => ({ view, floorId: view.floor.id, elevationMm: view === active ? datum : view.floor.elevationMm }))
    .sort((a, b) => a.elevationMm - b.elevationMm || Number(a.view === active) - Number(b.view === active)
      || a.view.floor.index - b.view.floor.index || a.floorId.localeCompare(b.floorId))
  const display = ordered.findLast(f => f.elevationMm <= Math.min(h, datum) && (!isolated || f.view === active))
  const layers = ordered.map(({ view, floorId, elevationMm }): ResolvedPlanSliceLayer => {
    let role: PlanSliceLayerRole
    if (isolated && view !== active) role = 'hidden'
    else if (elevationMm > h) role = isolated || cue === 'none' ? 'hidden' : 'above-cue'
    else if (view === active) role = 'active'
    else role = elevationMm > datum ? 'above-solid' : 'below-backdrop'
    const depthFade = role === 'below-backdrop' && display && display.view !== view ? planDepthFade(display.elevationMm - elevationMm) : 0
    return { view, floorId, elevationMm, role, depthFade }
  })
  const solid = new Set(layers.filter(isSolidPlanLayer).map(l => l.floorId))
  const hosts = new Set<Id>()
  for (const cut of scene.excavations) if (solid.has(cut.floorId) || solid.has(cut.terrainFloorId)) hosts.add(cut.terrainFloorId)
  for (const cliff of scene.escarpments ?? []) if (solid.has(cliff.floorId)) hosts.add(cliff.floorId)
  const hostSections = Array.from(hosts, terrainFloorId => ({
    terrainFloorId, elevationMm: h,
    excavationIds: scene.excavations.filter(c => c.terrainFloorId === terrainFloorId && solid.has(c.floorId)
      && c.bottomElevationMm <= h && c.bottomElevationMm + c.clearHeightMm + (c.ceiling?.kind === 'arch' ? c.ceiling.riseMm : 0) > h).map(c => c.id),
  }))
  const water = scene.environment.globalWaterLevelMm
  return { scene, config: { ...config, aboveCue: cue }, activeFloorId, displayFloorId: display?.floorId,
    elevationMm: h, autoElevationMm, activeFloorAboveView: h < datum,
    readOnly: h < datum || !!explicit && h >= explicit.bottomElevationMm + explicit.clearHeightMm,
    hasUpperSolids: layers.some(l => l.role === 'above-solid'), layers, hostSections,
    landmarks: landmarks(scene, layers, explicit), showOcean: !!display && water !== undefined && water <= h,
    visibleLowClouds: display ? planClouds(scene, h, isolated ? datum : -Infinity) : [] }
}
