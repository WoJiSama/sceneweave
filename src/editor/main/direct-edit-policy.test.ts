import { describe, expect, it } from 'vitest'
import { groupLayerScene } from '../../../tests/helpers/current-project-fixtures'
import { fixture, runtime } from '../../application/workspace/test-fixtures'
import { applyCompositionCommands } from '../../shared/appearance/commands'
import { createCompositionContent } from '../../shared/appearance/graph'
import { applyCommands, type SceneCommand } from '../../shared/commands/commands'
import type { CompositionCommand } from '../../shared/model/appearance'
import type { SceneDocument } from '../../shared/model/scene'
import { atmospherePresetCommands } from './atmosphere-presets'
import { requiresExplicitEditReview, type ManualEditCandidate } from './direct-edit-policy'

const floorId = 'blank-floor'
const layerId = 'layer-default-0'
const boundaryMm = [{ x: 10000, y: 3000 }, { x: 15000, y: 3000 }, { x: 15000, y: 10000 }, { x: 10000, y: 10000 }]
const newRoom = { type: 'createRoom', id: 'extension', floorId, layerId, boundaryMm, thicknessMm: 200 } satisfies SceneCommand
const door = { type: 'addOpening', id: 'door', wallId: 'wall-0', offsetReferenceVertexId: 'vertex-0', offsetMm: 1500, widthMm: 900, kind: 'door' } satisfies SceneCommand

function manual(before: SceneDocument, commands: readonly CompositionCommand[] = [], after = before): ManualEditCandidate {
  return { source: 'manual', before, after, commands }
}

describe('direct editing policy', () => {
  it('applies a new room even when it reuses a shared wall', () => {
    const before = fixture({ building: true }).project.document
    const attached = applyCommands(before, [newRoom], runtime)
    expect(Object.keys(attached.walls)).toHaveLength(Object.keys(before.walls).length + 3)
    expect(requiresExplicitEditReview(manual(before, [newRoom], attached))).toBe(false)
  })

  it('applies public door placement and toggles directly', () => {
    const before = fixture({ building: true }).project.document
    const withDoor = applyCommands(before, [door], runtime)
    const open: SceneCommand = { type: 'updateOpening', id: door.id, changes: { state: 'open' } }
    expect(requiresExplicitEditReview(manual(before, [door], withDoor))).toBe(false)
    expect(requiresExplicitEditReview(manual(withDoor, [open], applyCommands(withDoor, [open], runtime)))).toBe(false)
  })

  it('applies terrain and road drawing directly', () => {
    const before = fixture().project.document
    const terrain: SceneCommand = { type: 'createTerrainArea', id: 'terrain', floorId, layerId, boundaryMm }
    const road: SceneCommand = { type: 'createPath', id: 'road', floorId, layerId, widthMm: 900,
      centerlineMm: [{ x: 12000, y: 4000 }, { x: 12000, y: 8000 }], supportRefs: [{ kind: 'terrainArea', id: terrain.id }] }
    const withTerrain = applyCommands(before, [terrain], runtime)
    expect(requiresExplicitEditReview(manual(before, [terrain], withTerrain))).toBe(false)
    expect(requiresExplicitEditReview(manual(withTerrain, [road], applyCommands(withTerrain, [road], runtime)))).toBe(false)
  })

  it.each(['daylight', 'overcast', 'dusk', 'moonlit', 'neutral'] as const)('applies the %s atmosphere directly', preset => {
    const baseline = fixture().project.document
    const before = preset === 'neutral' ? applyCommands(baseline, atmospherePresetCommands(baseline, layerId, 'moonlit'), runtime) : baseline
    const commands = atmospherePresetCommands(before, layerId, preset)
    expect(commands.length).toBeGreaterThan(0)
    expect(requiresExplicitEditReview(manual(before, commands, applyCommands(before, commands, runtime)))).toBe(false)
  })

  it.each([
    { type: 'updateProp', id: 'item', changes: { positionMm: { x: 5000, y: 4800 } } },
    { type: 'updateProp', id: 'item', changes: { rotationDeg: 90 } },
    { type: 'copyProp', id: 'item', newId: 'copy', offsetMm: { x: 300, y: 300 } },
    { type: 'setEditLock', kind: 'prop', id: 'item', locked: true },
    { type: 'deleteProp', id: 'item' },
  ] satisfies SceneCommand[])('applies $type directly', command => {
    const before = fixture().project.document
    expect(requiresExplicitEditReview(manual(before, [command], applyCommands(before, [command], runtime)))).toBe(false)
  })

  it('applies a prop placement directly', () => {
    const before = fixture({ image: true }).project.document
    const command: SceneCommand = { type: 'addProp', id: 'placed', floorId, layerId, definitionRef: { id: 'definition', version: 1 },
      positionMm: { x: 5000, y: 5000 }, rotationDeg: 0, supportRef: { kind: 'floor', id: floorId } }
    expect(requiresExplicitEditReview(manual(before, [command], applyCommands(before, [command], runtime)))).toBe(false)
  })

  it('applies prefab placement directly', () => {
    const before = groupLayerScene()
    const command: CompositionCommand = { type: 'instantiatePrefab', id: 'placed-group', definitionRef: { id: 'definition', version: 1 },
      memberIds: { left: 'placed-left', right: 'placed-right', removed: 'placed-third' }, anchorMm: { x: 13000, y: 10000 }, rotationDeg: 0, layerId,
      supportRef: { kind: 'floor', id: floorId } }
    const after = applyCompositionCommands(createCompositionContent(before, runtime), [command], runtime).document
    expect(requiresExplicitEditReview(manual(before, [command], after))).toBe(false)
  })

  it('applies ordinary changes to private notes directly', () => {
    let before = fixture().project.document
    const commands: SceneCommand[] = [
      { type: 'createNote', id: 'clue', floorId, layerId, anchor: { type: 'point', positionMm: { x: 17000, y: 10000 } }, kind: 'clue', text: 'A hidden note', visibility: 'gm' },
      { type: 'updateNote', id: 'clue', changes: { text: 'Updated note' } },
      { type: 'deleteNote', id: 'clue' },
    ]
    for (const command of commands) {
      const after = applyCommands(before, [command], runtime)
      expect(requiresExplicitEditReview(manual(before, [command], after))).toBe(false)
      before = after
    }
  })

  it('reviews added, removed and edited secrecy settings', () => {
    const before = fixture({ building: true }).project.document
    const withDoor = applyCommands(before, [door], runtime)
    const privateRoom = structuredClone(withDoor)
    privateRoom.rooms.room.visibility = 'gm'
    const secretDoor = structuredClone(withDoor)
    secretDoor.openings.door.secret = true
    for (const candidate of [
      manual(before, [{ ...newRoom, visibility: 'gm' }]),
      manual(withDoor, [{ type: 'updateRoom', id: 'room', changes: { visibility: 'gm' } }], privateRoom),
      manual(privateRoom, [{ type: 'updateRoom', id: 'room', changes: { visibility: 'public' } }], withDoor),
      manual(before, [{ ...door, secret: true }]),
      manual({ ...privateRoom, openings: {} }, [door], privateRoom),
      manual(withDoor, [{ type: 'updateOpening', id: door.id, changes: { secret: true } }], secretDoor),
      manual(secretDoor, [{ type: 'updateOpening', id: door.id, changes: { secret: false } }], withDoor),
      manual(secretDoor, [{ type: 'updateOpening', id: door.id, changes: { revealed: true } }],
        { ...secretDoor, openings: { door: { ...secretDoor.openings.door, revealed: true } } }),
      manual(secretDoor, [{ type: 'deleteOpening', id: door.id }], before),
      manual(withDoor, [], privateRoom),
      manual(before, [{ type: 'upsertManualMask', id: 'mask', floorId, layerId, boundsMm: { x: 3000, y: 3000, width: 5000, height: 5000 } }]),
      manual(before, [{ type: 'deleteManualMask', id: 'mask' }]),
    ]) expect(requiresExplicitEditReview(candidate)).toBe(true)
    expect(requiresExplicitEditReview({ ...manual(before), privacyReview: { floorId, coverageIssues: [], publicImpacts: [] } })).toBe(true)
    expect(requiresExplicitEditReview(manual(privateRoom, [{ type: 'updateRoom', id: 'room', changes: { purpose: 'upstairs' } }]))).toBe(false)
  })

  it.each(['ai', 'generation', 'restore', 'structureRestore'] as const)('keeps %s in explicit review', source => {
    expect(requiresExplicitEditReview({ source })).toBe(true)
  })

  it.each([
    { assetBatch: { count: 2 } },
    { assetQuality: [] },
    { libraryPublication: { revision: 1 } },
    { prefabRevisionNotes: ['sync'] },
    { kind: 'image-enhancement' },
    { supportConflict: true },
  ] satisfies Partial<ManualEditCandidate>[])('reviews special preparation %j', evidence => {
    expect(requiresExplicitEditReview({ ...manual(fixture().project.document), ...evidence })).toBe(true)
  })

  it('reviews bulk deletions starting at eleven selected objects', () => {
    const before = fixture().project.document
    const deletions = (count: number) => Array.from({ length: count }, (_, index): SceneCommand => ({ type: 'deleteProp', id: `prop-${index}` }))
    expect(requiresExplicitEditReview({ ...manual(before, deletions(10)), batchDeleteCount: 10 })).toBe(false)
    expect(requiresExplicitEditReview({ ...manual(before, deletions(11)), batchDeleteCount: 11 })).toBe(true)
  })

  it('reviews a room deletion that removes more than six extra entities', () => {
    const original = fixture().project.document
    const boundary = [{ x: 6000, y: 3000 }, { x: 8000, y: 3000 }, { x: 9000, y: 4000 }, { x: 9000, y: 6000 },
      { x: 8000, y: 7000 }, { x: 6000, y: 7000 }, { x: 5000, y: 6000 }, { x: 5000, y: 4000 }]
    const before = applyCommands(original, [{ ...newRoom, boundaryMm: boundary }], runtime)
    const remove: SceneCommand = { type: 'deleteRoom', id: newRoom.id }
    const cascade: SceneCommand = { ...remove, removeOrphanWalls: true }
    expect(requiresExplicitEditReview(manual(before, [remove], applyCommands(before, [remove], runtime)))).toBe(false)
    expect(requiresExplicitEditReview(manual(before, [cascade], applyCommands(before, [cascade], runtime)))).toBe(true)
  })

  it('reviews removing a path check or changing inlaid support and applies paint or finish directly', () => {
    const before = fixture().project.document, candidate = manual(before)
    const add: SceneCommand = { type: 'upsertPathCheck', check: { id: 'check', floorId, from: { type: 'point', positionMm: { x: 1000, y: 12000 } },
      to: { type: 'point', positionMm: { x: 18000, y: 12000 } }, clearanceMm: 1000, mode: 'current', assumedOpenDoorIds: [] } }
    expect(requiresExplicitEditReview(manual(before, [add]))).toBe(false)
    const checked = applyCommands(before, [add], runtime)
    expect(requiresExplicitEditReview(manual(checked, [{ type: 'upsertPathCheck', check: { ...add.check, clearanceMm: 900 } }]))).toBe(true)
    expect(requiresExplicitEditReview(manual(checked, [{ type: 'deletePathCheck', id: add.check.id }]))).toBe(true)
    expect(requiresExplicitEditReview({ ...candidate, inlayReview: [{}] })).toBe(true)
    expect(requiresExplicitEditReview({ ...candidate, inlayReview: [{ appearanceOnly: true }] })).toBe(false)
    expect(requiresExplicitEditReview({ ...candidate, inlayReview: [{ finishOnly: true }] })).toBe(false)
  })
})
