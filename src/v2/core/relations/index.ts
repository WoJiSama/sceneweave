import type { Id, WorldViewV2 } from '../world.js'
import { prunePlayerMaskedRelations } from '../audience.js'
import { resolvePropRelations } from './prop-joints.js'
import { solvePathAndWallRelations } from './path-relations.js'
import { solveRoomAndWallFusion } from './room-fusion.js'
import { resolveWaterRelations } from './water.js'
import { resolveWaterfronts } from './waterfront.js'
import { resolveVegetation, suppressGmHiddenBackdropProps } from './vegetation.js'
import {
  resolveRelationsConfig,
  type DerivedRelationRecordV2,
} from './types.js'

const RECORD_SPECIFICITY: Record<DerivedRelationRecordV2['kind'], number> = {
  'room-room-fusion': 1,
  'wall-room-clip': 1,
  'wall-low-fence': 2,
  'slope-foundation': 3,
  'prop-joint': 3,
  'wall-mount': 4,
  'bridge-mount': 4,
  'water-merge': 2,
  'waterfall': 3,
  'waterfront-pier': 3,
  'path-path-junction': 3,
  'path-water-bridge': 4,
  'path-water-jetty': 4,
  'path-slope-stairs': 4,
  'room-road-door': 4,
  'path-wall-archway': 4,
}

function recordSpecificity(record: DerivedRelationRecordV2): number {
  if (record.kind === 'room-room-fusion' && record.wallId !== undefined) return 4
  return RECORD_SPECIFICITY[record.kind]
}

// A GM projection must be able to restore a plant suppressed by a hidden
// building, or a freestanding lamp when the wall layer is turned off.
const editableSources = new WeakMap<WorldViewV2, WorldViewV2>()

export function projectEditorView(view: WorldViewV2, project: (source: WorldViewV2) => WorldViewV2): WorldViewV2 {
  if (view.audience !== 'gm') return view
  const source = editableSources.get(view)
  if (!source) return project(view)
  return resolveWorldRelations(project(source))
}

export function buildRecordsByEntityId(
  records: readonly DerivedRelationRecordV2[],
): Record<Id, DerivedRelationRecordV2> {
  const byEntityId: Record<Id, DerivedRelationRecordV2> = {}
  for (const record of records) {
    const id = record.entityId
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue
    const existing = Object.hasOwn(byEntityId, id) ? byEntityId[id] : undefined
    if (!existing || recordSpecificity(record) > recordSpecificity(existing)) {
      byEntityId[id] = record
    }
  }
  return byEntityId
}

/**
 * Pure L1 master orchestrator for spatial relations.
 * Pass 1 resolves room fusion, freestanding wall clipping, road-facing auto-doors, and slope foundations.
 * Pass 2 resolves road bridges/jetties, road-wall archways/low fences, DP slope stairs, and road junctions,
 * propagating `wallSourceIds` so derived archways/fences attribute `intentOwner` back to the authored source wall.
 */
export function resolveWorldRelations(source: WorldViewV2, reservedDoorWalls?: ReadonlySet<Id>): WorldViewV2 {
  const view = suppressGmHiddenBackdropProps(source)
  const config = resolveRelationsConfig(view.relations)
  // New streams opt into crossings locally. Keep legacy water, unrelated rules and
  // an explicit map-level opt-out unchanged. This view was already audience-filtered.
  const guardOnly = view.relations?.spatialVersion && !view.relations.enabled
    && view.relations.districtCrossings !== false && view.relations.autoBridge === undefined
  const localCrossings = (!view.relations || guardOnly) && view.paths.some(p => p.kind === 'road' && p.autoBridge !== false)
    && view.terrainAreas.some(a => a.kind === 'water' && a.autoCrossings)
  if (localCrossings) config.enabled = config.autoBridge = true
  const join = config.autoPropJoin || view.props.some(prop => prop.bakedJoinGroup)
  const merge = config.autoWaterMerge || view.terrainAreas.some(area => area.bakedWaterGroup)
  const piersEnabled = config.autoWaterfront || view.rooms.some(room => room.bakedWaterGroup)
  if (!config.enabled && !join && !merge && !piersEnabled) {
    if (view !== source) editableSources.set(view, source)
    return view
  }
  if (view.excavations?.some(cut => cut.floorId === view.floor.id)) {
    const separated = resolveExcavationRelations(view, reservedDoorWalls)
    if (separated) {
      if (view.audience === 'gm') editableSources.set(separated, source)
      return separated
    }
  }
  // A fixed set of members stays connected with all automatic switches off.
  config.enabled = true

  // Pass 1: Rooms, shared walls, freestanding wall clipping, road auto-doors, slope foundations
  const roomResult = solveRoomAndWallFusion(view, config, reservedDoorWalls)

  // Resolve exposed water before crossing spans. The source polygons remain
  // editable, including the flow settings of each tributary.
  const hasWater = view.terrainAreas.some(area => area.kind === 'water')
  const water = merge && hasWater
    ? resolveWaterRelations(view, config) : undefined
  const records = [...roomResult.records, ...(water?.records ?? [])]
  const intermediateView: WorldViewV2 = {
    ...view,
    rooms: roomResult.rooms,
    walls: roomResult.walls,
    derivedRelations: {
      records, byEntityId: {}, foundations: roomResult.foundations,
      fenceWallIds: [], junctions: [],
      ...(water && { waterRegions: water.waterRegions, falls: water.falls }),
    },
  }

  // Pass 2: Paths, bridges/jetties, wall archways/low fences, slope stairs, road junctions
  const crossingView = localCrossings ? { ...intermediateView,
    terrainAreas: intermediateView.terrainAreas.filter(a => a.kind !== 'water' || a.autoCrossings),
    derivedRelations: undefined,
  } : intermediateView
  const pathResult = solvePathAndWallRelations(crossingView, config, {
    wallSourceIds: roomResult.wallSourceIds,
    reservedDoorWalls,
  })

  records.push(...pathResult.records)

  let effective: WorldViewV2 = {
    ...intermediateView,
    walls: pathResult.walls,
    paths: pathResult.paths,
    derivedRelations: {
      ...intermediateView.derivedRelations!,
      records,
      byEntityId: buildRecordsByEntityId(records),
      fenceWallIds: pathResult.fenceWallIds,
      junctions: pathResult.junctions,
    },
  }

  // Resolve attachments against the same walls and bridge heads that will
  // reach the audience. A discarded opening must never become a lamp post.
  if (view.audience === 'player' && view.privacyMasks.length) effective = prunePlayerMaskedRelations(effective)
  const additions: DerivedRelationRecordV2[] = []
  if (hasWater && piersEnabled && effective.rooms.length) {
    const piers = resolveWaterfronts(effective, config)
    if (piers.waterfronts.length) {
      additions.push(...piers.records)
      effective.derivedRelations = { ...effective.derivedRelations!, waterfronts: piers.waterfronts }
    }
  }
  if (effective.props.length && (join || config.autoMount)) {
    const objects = resolvePropRelations(effective, config)
    if (objects.records.length) {
      additions.push(...objects.records)
      effective.props = objects.props
    }
  }
  if (additions.length) {
    const derived = effective.derivedRelations!
    const combined = [...derived.records, ...additions]
    effective.derivedRelations = { ...derived, records: combined, byEntityId: buildRecordsByEntityId(combined) }
  }
  if (config.autoVegetation && effective.props.length) effective.props = resolveVegetation(effective)
  if (view.audience === 'gm') editableSources.set(effective, source)
  return effective
}

// Use the normal solver in each excavation's own reference plane. In particular
// a road under rock cannot form a junction with the road on top of that rock.
function resolveExcavationRelations(view: WorldViewV2, reservedDoorWalls?: ReadonlySet<Id>) {
  const cavities = view.excavations!.filter(c => c.floorId === view.floor.id)
  const cuts = new Set(cavities.map(c => c.id))
  const assigned = (row: { spaceId?: Id }) => row.spaceId && cuts.has(row.spaceId) ? row.spaceId : undefined
  const used = new Set<Id>()
  for (const rows of [view.rooms, view.walls, view.terrainAreas, view.paths, view.props, view.lights]) {
    for (const row of rows) {
      const space = assigned(row)
      if (space) used.add(space)
    }
  }
  if (!used.size) return
  const parts = [undefined, ...cavities.filter(c => used.has(c.id))].map(cut => {
    const keep = (item: { spaceId?: Id }) => assigned(item) === cut?.id
    const floor = !cut ? view.floor : { ...view.floor, heightfield: undefined, terrainLandforms: undefined, elevationMm: cut.bottomElevationMm }
    const isolated = { ...view, floor, excavations: undefined, rooms: view.rooms.filter(keep), walls: view.walls.filter(keep),
      terrainAreas: view.terrainAreas.filter(keep), paths: view.paths.filter(keep), props: view.props.filter(keep), lights: view.lights.filter(keep) }
    const solved = resolveWorldRelations(isolated, reservedDoorWalls)
    const inherit = <T extends { spaceId?: Id }>(row: T) => cut && !row.spaceId ? { ...row, spaceId: cut.id } : row
    return { ...solved, rooms: solved.rooms.map(inherit), walls: solved.walls.map(inherit), paths: solved.paths.map(inherit) }
  })
  const sets = parts.flatMap(p => p.derivedRelations ? [p.derivedRelations] : [])
  const records = sets.flatMap(s => s.records)
  const resolved: WorldViewV2 = {
    ...view, rooms: parts.flatMap(p => p.rooms), walls: parts.flatMap(p => p.walls),
    paths: parts.flatMap(p => p.paths), props: parts.flatMap(p => p.props),
    derivedRelations: {
      records, byEntityId: buildRecordsByEntityId(records), foundations: sets.flatMap(s => s.foundations),
      junctions: sets.flatMap(s => s.junctions), fenceWallIds: sets.flatMap(s => s.fenceWallIds),
      ...(sets.some(s => s.waterRegions) && { waterRegions: sets.flatMap(s => s.waterRegions ?? []), falls: sets.flatMap(s => s.falls ?? []) }),
      ...(sets.some(s => s.waterfronts) && { waterfronts: sets.flatMap(s => s.waterfronts ?? []) }),
    },
  }
  return resolved
}

export * from './prop-types.js'
export { relationGroupIds, type RelationGroupRef } from './baked-groups.js'
export { joinedPropIds, resolvePropRelations } from './prop-joints.js'
export * from './water-types.js'
export { resolveWaterRelations } from './water.js'
export { resolveWaterfronts } from './waterfront.js'
export { canAdaptVegetation, adaptsVegetation, resolveVegetation } from './vegetation.js'

export {
  DEFAULT_BRIDGE_WIDTH_DELTA_MM,
  DEFAULT_LOW_FENCE_HEIGHT_MM,
  DEFAULT_STAIR_SLOPE_THRESHOLD,
  resolveRelationsConfig,
  type AutoArchIntentV2,
  type AutoBridgeIntentV2,
  type AutoDoorIntentV2,
  type AutoStairIntentV2,
  type DerivedFoundationSegmentV2,
  type DerivedFoundationV2,
  type DerivedJunctionV2,
  type DerivedRelationKindV2,
  type DerivedRelationRecordV2,
  type DerivedRelationsViewV2,
  type ResolvedRelationsConfigV2,
  type RoomFusionModeV2,
  type WorldRelationsConfigV2,
} from './types.js'

export {
  createHeightSamplerMm,
  decodeHeightfieldSamplesMm,
  type HeightSamplerMm,
} from './height-sample.js'

export {
  solveRoomAndWallFusion,
  type RoomFusionResult,
} from './room-fusion.js'

export {
  solvePathAndWallRelations,
  type PathRelationsResult,
} from './path-relations.js'

export type {
  DerivedStyleIntentPatch,
  DerivedStyleSlot,
  EntityAutoRelationsPatch,
  PathAutoRelationsPatch,
  RelationEntityRef,
  RoomAutoRelationsPatch,
  UnpinEntityRef,
  WallAutoRelationsPatch,
} from './commands.js'
export { createGroundSamplerMm, freezeGroundPolygons } from './ground.js'
