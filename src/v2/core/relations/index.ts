import type { Id, WorldViewV2 } from '../world.js'
import { solvePathAndWallRelations } from './path-relations.js'
import { solveRoomAndWallFusion } from './room-fusion.js'
import {
  resolveRelationsConfig,
  type DerivedRelationRecordV2,
} from './types.js'

const RECORD_SPECIFICITY: Record<DerivedRelationRecordV2['kind'], number> = {
  'room-room-fusion': 1,
  'wall-room-clip': 1,
  'wall-low-fence': 2,
  'slope-foundation': 3,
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

function buildRecordsByEntityId(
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
export function resolveWorldRelations(view: WorldViewV2, reservedDoorWalls?: ReadonlySet<Id>): WorldViewV2 {
  const config = resolveRelationsConfig(view.relations)
  if (!config.enabled) return view

  // Pass 1: Rooms, shared walls, freestanding wall clipping, road auto-doors, slope foundations
  const roomResult = solveRoomAndWallFusion(view, config, reservedDoorWalls)

  // Intermediate view feeding Pass 2
  const intermediateView: WorldViewV2 = {
    ...view,
    rooms: roomResult.rooms,
    walls: roomResult.walls,
  }

  // Pass 2: Paths, bridges/jetties, wall archways/low fences, slope stairs, road junctions
  const pathResult = solvePathAndWallRelations(intermediateView, config, {
    wallSourceIds: roomResult.wallSourceIds,
    reservedDoorWalls,
  })

  const records = [...roomResult.records, ...pathResult.records]
  const byEntityId = buildRecordsByEntityId(records)

  return {
    ...view,
    rooms: roomResult.rooms,
    walls: pathResult.walls,
    paths: pathResult.paths,
    derivedRelations: {
      records,
      byEntityId,
      fenceWallIds: pathResult.fenceWallIds,
      junctions: pathResult.junctions,
      foundations: roomResult.foundations,
    },
  }
}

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
