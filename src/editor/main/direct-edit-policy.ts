import type { TerrainInlayReview } from '../../application/workspace/terrain-inlay-review'
import type { AssetQualityAssessment } from '../../shared/assets/quality-review'
import { inspectBuildingChanges } from '../../shared/commands/building'
import { createPublicVisibility } from '../../shared/geometry/visibility'
import type { CompositionCommand } from '../../shared/model/appearance'
import type { SceneDocument } from '../../shared/model/scene'
import { equalCheckedJson } from '../../shared/validation/json'
import type { BuildingPrivacyReview } from './building-privacy-review'

export type DirectEditKind = 'batch' | 'fill-copy' | 'layer' | 'building' | 'outdoor' | 'visual' | 'display' | 'path-check' | 'image-enhancement'

export interface ManualEditCandidate {
  source: 'manual'
  commands: readonly CompositionCommand[]
  before: SceneDocument
  after: SceneDocument
  privacyReview?: BuildingPrivacyReview
  kind?: DirectEditKind
  assetBatch?: { count: number }
  assetQuality?: readonly AssetQualityAssessment[]
  libraryPublication?: { revision: number }
  prefabRevisionNotes?: readonly string[]
  inlayReview?: readonly Pick<TerrainInlayReview, 'appearanceOnly' | 'finishOnly'>[]
  supportConflict?: boolean
  batchDeleteCount?: number
}

type EditCandidate = ManualEditCandidate | { source: 'ai' | 'generation' | 'restore' | 'structureRestore' }

function changesPrivacy(before: SceneDocument, after: SceneDocument): boolean {
  // Check both directions for additions, removals, and visibility changes in prepared snapshots.
  const changesPrivateRecords = (from: SceneDocument, to: SceneDocument) =>
    Object.values(from.rooms).some(room => room.visibility === 'gm' && to.rooms[room.id]?.visibility !== 'gm')
    || Object.values(from.openings).some(opening => opening.secret
      && (!to.openings[opening.id]?.secret || to.openings[opening.id].revealed !== opening.revealed))
    || Object.values(from.regions).some(region => region.kind === 'manualMask'
      && !equalCheckedJson({ ...region, editLocked: false }, to.regions[region.id] ? { ...to.regions[region.id], editLocked: false } : null))
  return changesPrivateRecords(before, after) || changesPrivateRecords(after, before)
}

function canCascade(command: CompositionCommand): boolean {
  switch (command.type) {
    case 'deleteRoom':
    case 'deleteWall':
    case 'deleteEmptyFloor':
    case 'deleteOutdoorEntity':
    case 'removeTerrainConnection':
    case 'deletePrefab':
    case 'deleteDecorationCluster':
    case 'removeLayer':
      return true
    default:
      return false
  }
}

function relaxesPathCheck(command: CompositionCommand, before: SceneDocument): boolean {
  if (command.type === 'deletePathCheck') return true
  if (command.type !== 'upsertPathCheck') return false
  const next = command.check
  const previous = before.constraints.pathChecks.find(check => check.id === next.id)
  return !!previous && (next.clearanceMm < previous.clearanceMm || next.floorId !== previous.floorId
    || !equalCheckedJson(previous.from, next.from) || !equalCheckedJson(previous.to, next.to)
    || previous.mode === 'current' && (next.mode === 'structural' || next.assumedOpenDoorIds.some(id => !previous.assumedOpenDoorIds.includes(id))))
}

function changesOpeningPrivacy(command: CompositionCommand, before: SceneDocument, after: SceneDocument): boolean {
  if (command.type === 'addOpening' || command.type === 'addRoomOpening') {
    return command.type === 'addOpening' && command.secret === true
      || !!after.openings[command.id] && !createPublicVisibility(after).opening(command.id)
  }
  if (command.type !== 'updateOpening') return false
  const opening = before.openings[command.id]
  if (command.changes.secret === true || opening?.secret && (command.changes.secret === false || command.changes.revealed !== undefined)) return true
  return command.changes.wallId !== undefined && command.changes.wallId !== opening?.wallId
    && createPublicVisibility(before).opening(command.id) !== createPublicVisibility(after).opening(command.id)
}

/** Decide how to present an already prepared candidate. Adoption still owns validation and undo. */
export function requiresExplicitEditReview(candidate: EditCandidate): boolean {
  if (candidate.source !== 'manual') return true
  const { before, after, commands } = candidate
  if (candidate.privacyReview || candidate.assetBatch || candidate.assetQuality || candidate.libraryPublication
    || candidate.prefabRevisionNotes || candidate.kind === 'image-enhancement' || candidate.supportConflict
    || (candidate.batchDeleteCount ?? 0) > 10) return true

  if (commands.some(command => command.type === 'upsertManualMask' || command.type === 'deleteManualMask'
    || command.type === 'createRoom' && command.visibility === 'gm'
    || command.type === 'updateRoom' && command.changes.visibility !== undefined
      && (command.changes.visibility === 'gm' || before.rooms[command.id]?.visibility === 'gm')
    || changesOpeningPrivacy(command, before, after)
    || relaxesPathCheck(command, before)
    || command.type === 'detachBridgeRoad'
    || command.type === 'adoptTerrainInlay' || command.type === 'restoreTerrainInlaySource' || command.type === 'removeTerrainInlayRoad')
    || candidate.inlayReview?.some(row => !row.appearanceOnly && !row.finishOnly)
    || changesPrivacy(before, after)) return true

  return commands.some(canCascade) && inspectBuildingChanges(before, after).removedIds.length > commands.length + 6
}
