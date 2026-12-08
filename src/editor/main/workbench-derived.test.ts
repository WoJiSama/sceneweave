import { describe, expect, it, vi } from 'vitest'
import { blankScene, layerScene } from '../../../tests/helpers/current-project-fixtures'
import type { TerrainPreview } from '../../application/workspace/terrain'
import { assessAssetQuality } from '../../shared/assets/quality'
import { createAssetQualityAssessment } from '../../shared/assets/quality-review'
import { canvasGroundId } from '../../shared/model/canvas-ground'
import type { Note } from '../../shared/model/scene'
import { COASTAL_ASCENT_VERSION, INLAND_TERRAIN_VERSION } from '../../shared/terrain-generation/recipe-capabilities'
import { createEntityLabeler } from './entity-label'
import {
  activeDisplayFloorId, affectedObjectLabels, allGenerationTasks, canvasGenerationSize, currentLayerForFloor,
  describeInspectorSelection, describeViewBounds, effectiveHiddenLayerIds, isComposingShortcut, isEmptyDrawingFloor,
  isWorkspaceCommandShortcut, isWorkspaceShortcutInput, renderHiddenLayerIds, structureAdoptionDisabled, structureReviewLabels,
  terrainCandidateSummary, workbenchInspectorTitle, type GenerationTask,
} from './workbench-derived'

const floorId = 'blank-floor', layerId = 'layer-default-0'
const bounds = { x: -1200, y: 400, width: 36000, height: 24000 }
const task = (id: GenerationTask) => allGenerationTasks.find(task => task.id === id)!

function note(id: string, title: string): Note {
  return { id, title, floorId, kind: 'note', text: '', editLocked: false, visibility: 'public',
    anchor: { type: 'point', positionMm: { x: 0, y: 0 } } }
}

function layeredScene() {
  const scene = layerScene()
  scene.floors.upper = { id: 'upper', name: 'Second floor', boundsMm: bounds }
  scene.userLayers.details = { id: 'details', floorId, name: 'Details', order: 1, editLocked: false }
  scene.userLayers.upper = { id: 'upper', floorId: 'upper', name: 'Upper layer', order: 0, editLocked: false }
  return scene
}

describe('workbench object labels', () => {
  it('uses the current candidate name, falls back to the former name, and excludes vertices from both documents', () => {
    const before = blankScene(), after = blankScene()
    before.notes = { changed: note('changed', '旧 名称'), deleted: note('deleted', '旧线索') }
    after.notes = { changed: note('changed', ' 新  名称 '), added: note('added', '新线索') }
    before.vertices.oldVertex = { id: 'oldVertex', floorId, editLocked: false, xMm: 0, yMm: 0 }
    after.vertices.newVertex = { id: 'newVertex', floorId, editLocked: false, xMm: 0, yMm: 0 }

    expect(affectedObjectLabels(before, after, ['deleted', 'oldVertex', 'added', 'unknown', 'newVertex', 'changed', 'added'])).toEqual([
      { id: 'deleted', name: '旧线索' }, { id: 'added', name: '新线索' }, { id: 'unknown', name: 'unknown' },
      { id: 'changed', name: '新 名称' }, { id: 'added', name: '新线索' },
    ])
    expect(affectedObjectLabels(before, after, ['oldVertex', 'newVertex'])).toEqual([])
  })

  it('shows the selection name, layer and effective lock, including inherited layer locks', () => {
    const scene = layerScene(), name = createEntityLabeler(scene), layer = scene.userLayers[layerId]
    expect(describeInspectorSelection(scene, ['item'], name)).toEqual({ title: '桌子', layer, locked: false })
    layer.editLocked = true
    expect(describeInspectorSelection(scene, ['item'], name)).toEqual({ title: '桌子', layer, locked: true })
    expect(describeInspectorSelection(scene, ['missing'], name)).toEqual({ title: 'missing', layer: undefined, locked: false })
  })

  it('shows a count for empty and multiple selections without looking up individual entities', () => {
    const scene = layerScene(), name = vi.fn()
    expect(describeInspectorSelection(scene, [], name)).toEqual({ title: '已选 0 个对象', layer: undefined, locked: false })
    expect(describeInspectorSelection(scene, ['item', 'missing'], name)).toEqual({ title: '已选 2 个对象', layer: undefined, locked: false })
    expect(name).not.toHaveBeenCalled()
  })
})

describe('workbench floor and layer display', () => {
  it('honors a chosen floor and falls back to the default display floor and its first layer', () => {
    const scene = layeredScene()
    scene.floors.upper.underlayFloorId = floorId
    expect(activeDisplayFloorId(scene, 'missing')).toBe('upper')
    expect(activeDisplayFloorId(scene, floorId)).toBe(floorId)
    expect(activeDisplayFloorId(undefined, 'upper')).toBe('')
    expect(currentLayerForFloor(scene, 'details', floorId)).toBe('details')
    expect(currentLayerForFloor(scene, 'details', 'upper')).toBe('upper')
    expect(currentLayerForFloor(scene, 'missing', floorId)).toBe(layerId)
    expect(currentLayerForFloor(scene, layerId, 'absent')).toBe('')
  })

  it('reuses the manual hidden set with solo mode off and hides other floors from the active scope', () => {
    const scene = layeredScene(), hidden = new Set(['details'])
    expect(renderHiddenLayerIds(scene, hidden, null)).toBe(hidden)
    expect(renderHiddenLayerIds(scene, hidden, layerId)).toEqual(new Set(['details', 'upper']))
    expect(renderHiddenLayerIds(scene, hidden, 'details')).toEqual(new Set([layerId, 'details', 'upper']))
    expect(effectiveHiddenLayerIds(scene, floorId, hidden)).toEqual(new Set(['details', 'upper']))
    expect(effectiveHiddenLayerIds(scene, 'upper', new Set())).toEqual(new Set([layerId, 'details']))
    expect(hidden).toEqual(new Set(['details']))
  })

  it('treats canvas ground as empty and detects other objects or artwork only on the current floor', () => {
    const scene = layeredScene()
    scene.entityLayers = { [canvasGroundId(floorId)]: layerId, item: 'upper' }
    expect(isEmptyDrawingFloor(scene, floorId)).toBe(true)
    expect(isEmptyDrawingFloor(scene, 'upper')).toBe(false)
    scene.floors[floorId].artwork = { assetId: 'artwork', boundsMm: bounds }
    expect(isEmptyDrawingFloor(scene, floorId)).toBe(false)
    scene.floors[floorId].artwork = undefined
    scene.mapMode = 'regional'
    expect(isEmptyDrawingFloor(scene, floorId)).toBe(false)
    expect(isEmptyDrawingFloor(undefined, floorId)).toBe(false)
  })

  it('formats the output size in cells, meters, or feet', () => {
    expect(describeViewBounds(undefined, 'ft')).toBe('二维俯视')
    expect(describeViewBounds(bounds, 'm', { sizeMm: 1600 })).toBe('22.5 × 15 格 · 出图范围')
    expect(describeViewBounds(bounds, 'm')).toBe('36.000 m × 24.000 m · 固定范围')
    expect(describeViewBounds({ ...bounds, width: 3048, height: 1524 }, 'ft')).toBe('10.000 ft × 5.000 ft · 固定范围')
  })

  it('prioritizes player output and catalog details over the current inspector mode', () => {
    expect(workbenchInspectorTitle('player', 'review', true, '沿墙扩建')).toBe('玩家输出预览')
    expect(workbenchInspectorTitle('gm', 'selection', true, '沿墙扩建')).toBe('素材详情')
    expect(workbenchInspectorTitle('gm', 'selection', false, '沿墙扩建')).toBe('沿墙扩建')
    expect(workbenchInspectorTitle('gm', 'selection', false, null)).toBe('当前对象')
    expect(workbenchInspectorTitle('gm', 'review', false, '沿墙扩建')).toBe('候选审阅')
  })
})

describe('workbench generation summaries', () => {
  it('keeps independent generation out of the active canvas bounds', () => {
    for (const id of ['regional', 'reference', 'exploration'] as const) {
      expect(canvasGenerationSize(bounds, task(id), bounds, true)).toBeUndefined()
    }
    expect(canvasGenerationSize(undefined, task('interior'), bounds, true)).toBeUndefined()
  })

  it('preserves explicit bounds and fills a qualifying empty floor for natural terrain', () => {
    const selected = { ...bounds, x: 8000, width: 24000 }
    expect(canvasGenerationSize(bounds, task('natural'), selected, true)).toBe(selected)
    expect(canvasGenerationSize(bounds, task('natural'), null, true)).toBe(bounds)
    expect(canvasGenerationSize(bounds, task('natural'), null, false)).toEqual({ ...bounds, width: 24000, height: 18000 })
    const narrow = { ...bounds, width: 20000, height: 22000 }
    expect(canvasGenerationSize(narrow, task('natural'), null, true)).toEqual({ ...narrow, height: 18000 })
    expect(canvasGenerationSize(bounds, task('forest'), null, true)).toEqual({ ...bounds, width: 32000 })
  })

  it.each([
    [COASTAL_ASCENT_VERSION, '山脚到峰顶的完整通路'],
    [INLAND_TERRAIN_VERSION, '活动空地与地形承托'],
    [5, '活动空地与合法登高连接'],
  ])('keeps the appropriate geometry check for recipe %i', (algorithmVersion, label) => {
    const document = layerScene()
    const route = { widthMm: 1500, pointsMm: [{ x: 0, y: 0 }, { x: 1500, y: 0 }, { x: 3000, y: 1000 }] }
    const ocean = { recipeVersion: 1, seed: 'ocean', waterCount: 1, placed: [], skipped: [], attempts: 1 }
    const preview = {
      project: { document }, input: { algorithmVersion, ...bounds }, result: { route }, ocean,
      cost: { items: { terrain: 1, none: 0, props: 2 }, total: 3, limit: 20 },
    } as unknown as TerrainPreview

    const summary = terrainCandidateSummary(preview)
    expect(summary).toMatchObject({ id: document.sceneId, name: document.title, ocean: true, oceanReport: ocean, propCount: 1,
      cost: { items: [{ label: 'terrain', value: 1 }, { label: 'props', value: 2 }], total: 3, limit: 20 } })
    expect(summary?.checks).toEqual([
      { label, status: 'passed', detail: expect.any(String) },
      { label: '指定路线与完整转角净宽', status: 'passed', detail: '净宽 1.5 米；2 段道路已检查。' },
    ])
    expect(terrainCandidateSummary({ ...preview, composition: {} } as TerrainPreview)).toBeNull()
    expect(terrainCandidateSummary(null)).toBeNull()
  })
})

describe('workbench shortcuts', () => {
  it('recognizes both IME signals and the modified save, undo and redo keys', () => {
    expect(isComposingShortcut({ isComposing: true, keyCode: 0 })).toBe(true)
    expect(isComposingShortcut({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(isComposingShortcut({ isComposing: false, keyCode: 0 })).toBe(false)
    for (const key of ['s', 'Z', 'y']) {
      expect(isWorkspaceCommandShortcut({ key, ctrlKey: true, metaKey: false })).toBe(true)
      expect(isWorkspaceCommandShortcut({ key, ctrlKey: false, metaKey: true })).toBe(true)
      expect(isWorkspaceCommandShortcut({ key, ctrlKey: false, metaKey: false })).toBe(false)
    }
    expect(isWorkspaceCommandShortcut({ key: 'Escape', ctrlKey: true, metaKey: true })).toBe(false)
  })

  it('checks the same ancestor selector for controls and contenteditable regions', () => {
    const closest = vi.fn().mockReturnValueOnce({}).mockReturnValueOnce(null)
    const child = Object.assign(new EventTarget(), { closest })
    expect(isWorkspaceShortcutInput(child)).toBe(true)
    expect(isWorkspaceShortcutInput(child)).toBe(false)
    expect(closest).toHaveBeenCalledWith('input,textarea,select,[contenteditable]')
    expect(isWorkspaceShortcutInput(null)).toBe(false)
  })
})

describe('workbench candidate review actions', () => {
  it.each([
    ['image-enhancement', '取消图像预览', '采用图像候选'], ['batch', '取消批量预览', '应用批量修改'],
    ['outdoor', '取消室外预览', '应用修改'], ['building', '取消结构预览', '应用修改'],
    ['visual', '取消预览', '应用修改'],
  ] as const)('uses the existing actions for a %s review', (kind, cancel, adopt) => {
    expect(structureReviewLabels({ kind })).toEqual({ cancel, adopt })
  })

  it('gives catalog and asset-batch actions priority over the generic batch label', () => {
    const assetBatch = { count: 3, addedDefinitions: 2, operationCost: 3 }
    expect(structureReviewLabels({ kind: 'batch', assetBatch })).toEqual({ cancel: '取消素材导入预览', adopt: '采用所选素材' })
    for (const kind of ['material', 'prop', 'prefab'] as const) {
      const afterUse = { selector: { kind, definitionId: 'asset' }, layerId, ids: ['item'] }
      expect(structureReviewLabels({ kind: 'batch', assetBatch, afterUse })).toEqual({
        cancel: '取消素材添加', adopt: kind === 'material' ? '添加并应用材质' : '添加并继续放置',
      })
    }
  })

  it('gives module publication priority and preserves the fill-copy actions', () => {
    const anchor = { x: 0, y: 0 }, step = { x: 1000, y: 0 }
    const fillCopy = {
      report: { sourceId: 'item', sourceKind: 'prop' as const, count: 1, stepMm: step, anchorMm: anchor, positions: [step],
        sourcePropIds: ['item'], layerIds: [layerId], dependencyIds: [], overlaps: [], issues: [], minimumCost: 1 },
      cost: { total: 1, limit: 256 },
    }
    const selector = { kind: 'prefab' as const, definitionId: 'module' }
    const hash = 'a'.repeat(64)
    const identity = { kind: 'prefab' as const, namespace: 'test', catalogId: 'module', fixedVersion: 2, contentHash: hash, logicalKey: 'module', key: 'module-v2' }
    const libraryPublication = { revision: 1, entry: { capsule: new Uint8Array(), capsuleSha256: hash,
      item: { identity, selector, name: 'Module', publisherTags: [], widthMm: 1000, heightMm: 1000, originLabel: 'Test',
        licenseRefs: [], thumbnailAssetIds: [], visibility: 'public' as const } } }

    expect(structureReviewLabels({ kind: 'batch', fillCopy })).toEqual({ cancel: '取消填充复制预览', adopt: '采用填充复制' })
    expect(structureReviewLabels({ kind: 'image-enhancement', fillCopy, libraryPublication })).toEqual({
      cancel: '取消发布模块', adopt: '发布到我的素材',
    })
  })

  it('gates privacy adoption on preview readiness and acknowledgment of actual public impact', () => {
    const privacyReview = { floorId, coverageIssues: [], publicImpacts: [] }
    const impact = { kind: 'room' as const, id: 'room', label: '大厅', coveredBoundsMm: [bounds], fullyHidden: false }
    const ready = { privacyReview: { ...privacyReview, publicImpacts: [impact] }, privacyReady: true }
    expect(structureAdoptionDisabled({}, true)).toBe(true)
    expect(structureAdoptionDisabled({}, false)).toBe(false)
    expect(structureAdoptionDisabled({ privacyReview }, false)).toBe(true)
    expect(structureAdoptionDisabled({ privacyReview, privacyReady: true }, false)).toBe(false)
    expect(structureAdoptionDisabled(ready, false)).toBe(true)
    expect(structureAdoptionDisabled({ ...ready, publicPrivacyConfirmed: true, privacyAdjusting: true }, false)).toBe(true)
    expect(structureAdoptionDisabled({ ...ready, publicPrivacyConfirmed: true }, false)).toBe(false)
  })

  it('requires the exact asset acknowledgment and keeps a blocked assessment disabled', () => {
    const context = { kind: 'prop' as const, widthMm: 1000, heightMm: 1000 }
    const pixel = (alpha: number) => assessAssetQuality({ width: 1, height: 1, rgba: new Uint8ClampedArray([80, 90, 100, alpha]) }, context)
    const review = createAssetQualityAssessment('Review', 'a'.repeat(64), pixel(255))
    const blocked = createAssetQualityAssessment('Blocked', 'b'.repeat(64), pixel(0))
    expect(structureAdoptionDisabled({ assetQuality: [review], qualityAcknowledgments: ['old-key'] }, false)).toBe(true)
    expect(structureAdoptionDisabled({ assetQuality: [review], qualityAcknowledgments: [review.key] }, false)).toBe(false)
    expect(structureAdoptionDisabled({ assetQuality: [blocked], qualityAcknowledgments: [blocked.key] }, false)).toBe(true)
  })
})
