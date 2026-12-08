import type { FillCopyReport } from '../../application/workspace/fill-copy'
import type { TerrainPreview } from '../../application/workspace/terrain'
import type { TerrainInlayReview } from '../../application/workspace/terrain-inlay-review'
import type { CompositionPreview } from '../../application/workspace/workspace'
import { assetQualityAcknowledgmentsComplete, type AssetQualityAssessment } from '../../shared/assets/quality-review'
import { effectiveEditLocked } from '../../shared/commands/layers'
import { defaultDisplayFloorId } from '../../shared/floors/output'
import type { RoomFurnishingReview } from '../../shared/furnishing/contracts'
import type { CompositionCommand } from '../../shared/model/appearance'
import { canvasGroundId } from '../../shared/model/canvas-ground'
import type { BoundsMm, SceneDocument } from '../../shared/model/scene'
import { INLAND_TERRAIN_VERSION, isCoastalAscentVersion, isTerrainGenerationSize } from '../../shared/terrain-generation/recipe-capabilities'
import { formatDistanceMm } from '../native-canvas/building-session'
import type { RoomExtensionDraft } from '../native-canvas/room-extension'
import type { BuildingPrivacyReview } from './building-privacy-review'
import type { CatalogSelectorV1 } from './CatalogLibrary'
import type { PreparedCatalogEntryV1 } from './catalog'
import type { DirectEditKind } from './direct-edit-policy'
import { createEntityLabeler } from './entity-label'
import type { OutdoorSketch } from './OutdoorToolsPanel'
import type { WorkspaceFormDraft } from './session-guard'
import type { TerrainGenerationCandidateSummary } from './TerrainGenerationPanel'

export function affectedObjectLabels(before: SceneDocument, after: SceneDocument, ids: readonly string[]) {
  const previousName = createEntityLabeler(before), nextName = createEntityLabeler(after)
  return ids.filter(id => !before.vertices[id] && !after.vertices[id]).map(id => {
    const name = nextName(id)
    return { id, name: name === id ? previousName(id) : name }
  })
}

export function describeInspectorSelection(scene: SceneDocument, ids: readonly string[], name: (id: string) => string) {
  const id = ids.length === 1 ? ids[0] : undefined
  return {
    title: id ? name(id) : `已选 ${ids.length} 个对象`,
    layer: id ? scene.userLayers[scene.entityLayers[id]] : undefined,
    locked: !!id && effectiveEditLocked(scene, id),
  }
}

export function activeDisplayFloorId(scene: SceneDocument | undefined, chosenFloorId: string) {
  return scene ? (Object.hasOwn(scene.floors, chosenFloorId) ? chosenFloorId : defaultDisplayFloorId(scene) ?? '') : ''
}

export function isEmptyDrawingFloor(scene: SceneDocument | undefined, floorId: string) {
  return !!scene && scene.mapMode === 'scene'
    && !Object.entries(scene.entityLayers).some(([id, layer]) => id !== canvasGroundId(floorId) && scene.userLayers[layer]?.floorId === floorId)
    && !scene.floors[floorId]?.artwork
}

export function currentLayerForFloor(scene: SceneDocument | undefined, storedLayerId: string, floorId: string) {
  return scene?.userLayers[storedLayerId]?.floorId === floorId ? storedLayerId
    : Object.values(scene?.userLayers ?? {}).find(layer => layer.floorId === floorId)?.id ?? ''
}

export function renderHiddenLayerIds(scene: SceneDocument | undefined, hiddenLayerIds: ReadonlySet<string>, soloLayerId: string | null) {
  return soloLayerId === null ? hiddenLayerIds
    : new Set(Object.keys(scene?.userLayers ?? {}).filter(id => id !== soloLayerId || hiddenLayerIds.has(id)))
}

export function effectiveHiddenLayerIds(scene: SceneDocument | undefined, floorId: string, renderHiddenLayers: ReadonlySet<string>) {
  return new Set(Object.values(scene?.userLayers ?? {})
    .filter(layer => layer.floorId !== floorId || renderHiddenLayers.has(layer.id)).map(layer => layer.id))
}

export function describeViewBounds(bounds: BoundsMm | undefined, display: SceneDocument['units']['display'] | undefined, grid?: { sizeMm: number }) {
  if (!bounds || !display) return '二维俯视'
  return grid
    ? `${Number((bounds.width / grid.sizeMm).toFixed(2))} × ${Number((bounds.height / grid.sizeMm).toFixed(2))} 格 · 出图范围`
    : `${formatDistanceMm(bounds.width, display)} × ${formatDistanceMm(bounds.height, display)} · 固定范围`
}

export const canvasOverlaySelector = '[role="dialog"],[role="menu"],.workspace-help[open],.workspace-export-menu[open]'

export function isComposingShortcut(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) {
  return event.isComposing || event.keyCode === 229
}

export function isWorkspaceCommandShortcut(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'key'>) {
  return (event.metaKey || event.ctrlKey) && ['z', 'y', 's'].includes(event.key.toLowerCase())
}

export function isWorkspaceShortcutInput(target: EventTarget | null) {
  return !!(target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable]')
}

const generationTasks = [
  { id: 'interior', label: '室内布局', description: '房间、门与家具', size: [12000, 8000] },
  { id: 'forest', label: '森林与营地', description: '空地、路线与植被', size: [32000, 24000] },
  { id: 'natural', label: '自然地形', description: '岩岛、海岸、河湖与丘陵', size: [24000, 18000] },
  { id: 'mixed', label: '混合场景', description: '建筑与自然环境', size: [40000, 32000] },
  { id: 'exploration', label: '探索场景', description: '洞道、跨水路线和秘密空间', size: [0, 0] },
] as const
export const specializedGenerationTasks = [
  { id: 'volcano', label: '火山', description: '火口、高台与通路', size: [40000, 32000] },
  { id: 'composition', label: '组合地貌', description: '群岛、河谷与台地', size: [48000, 36000] },
  { id: 'regional', label: '区域地图', description: '规划旅程与地点', size: [0, 0] },
  { id: 'reference', label: '参考图地形', description: '从图片提取轮廓、标地貌和通路', size: [0, 0] },
] as const
export const allGenerationTasks = [...generationTasks, ...specializedGenerationTasks]
export type GenerationTask = typeof allGenerationTasks[number]['id']

export function canvasGenerationSize(floorBounds: BoundsMm | undefined, task: typeof allGenerationTasks[number], bounds: BoundsMm | null, emptyDrawingFloor: boolean) {
  if (!floorBounds || task.id === 'regional' || task.id === 'reference' || task.id === 'exploration') return undefined
  return bounds ?? (task.id === 'natural' && emptyDrawingFloor && isTerrainGenerationSize(floorBounds) ? floorBounds : {
    ...floorBounds,
    width: Math.min(floorBounds.width, task.size[0]),
    height: Math.min(floorBounds.height, task.size[1]),
  })
}

export function terrainCandidateSummary(terrainPreview: TerrainPreview | null): TerrainGenerationCandidateSummary | null {
  if (!terrainPreview || terrainPreview.composition) return null
  return {
    id: terrainPreview.project.document.sceneId, name: terrainPreview.project.document.title, ...terrainPreview.input,
    ocean: !!terrainPreview.ocean, oceanReport: terrainPreview.ocean,
    ...('edgeFinish' in terrainPreview.input ? { edgeFinish: terrainPreview.input.edgeFinish } : {}),
    terrainCount: Object.keys(terrainPreview.project.document.terrainAreas).length,
    propCount: Object.keys(terrainPreview.project.document.props).length,
    connectionCount: Object.keys(terrainPreview.project.document.terrainConnections).length,
    budgetProfile: terrainPreview.baseMap?.budgetProfile,
    cost: { ...terrainPreview.cost, items: Object.entries(terrainPreview.cost.items).filter(([, value]) => value > 0).map(([label, value]) => ({ label, value })) },
    checks: [
      isCoastalAscentVersion(terrainPreview.input.algorithmVersion)
        ? { label: '山脚到峰顶的完整通路', status: 'passed', detail: '已检查两段石阶、落脚处和贯通的 1.1 米净宽。' }
        : terrainPreview.input.algorithmVersion === INLAND_TERRAIN_VERSION
          ? { label: '活动空地与地形承托', status: 'passed', detail: '已检查完整地形和活动范围内的实际承托。' }
          : { label: '活动空地与合法登高连接', status: 'passed', detail: '登高连接净宽 1.5 米；完整支撑与几何已检查。' },
      ...(terrainPreview.result.route ? [{ label: '指定路线与完整转角净宽', status: 'passed' as const, detail: `净宽 ${terrainPreview.result.route.widthMm / 1000} 米；${terrainPreview.result.route.pointsMm.length - 1} 段道路已检查。` }] : []),
    ],
  }
}

export type CatalogUse = { selector: CatalogSelectorV1; layerId: string; ids: string[] }

export type StructurePreview = {
  prepared: CompositionPreview
  checkpoint: number
  commands: CompositionCommand[]
  document: SceneDocument
  description: string
  kind?: DirectEditKind
  scopeIds?: string[]
  layerIds?: string[]
  selectionAfterAdopt?: string | null
  resumeAutomaticRoad?: OutdoorSketch
  resumeExtension?: RoomExtensionDraft
  libraryPublication?: { revision: number; entry: PreparedCatalogEntryV1 }
  prefabRevisionNotes?: string[]
  privacyIteration?: number
  privacyAdjusting?: boolean
  resumeForm?: WorkspaceFormDraft
  privacyReview?: BuildingPrivacyReview
  privacyReady?: boolean
  publicPrivacyConfirmed?: boolean
  furnishing?: RoomFurnishingReview
  inlayReview?: TerrainInlayReview[]
  assetQuality?: readonly AssetQualityAssessment[]
  qualityAcknowledgments?: readonly string[]
  afterUse?: CatalogUse
  assetBatch?: { count: number; addedDefinitions: number; operationCost: number }
  fillCopy?: { report: FillCopyReport; cost: { total: number; limit: number } }
}

export function structureReviewLabels(structure: Pick<StructurePreview, 'libraryPublication' | 'kind' | 'fillCopy' | 'afterUse' | 'assetBatch'>) {
  if (structure.libraryPublication) return { cancel: '取消发布模块', adopt: '发布到我的素材' }
  if (structure.kind === 'image-enhancement') return { cancel: '取消图像预览', adopt: '采用图像候选' }
  if (structure.fillCopy) return { cancel: '取消填充复制预览', adopt: '采用填充复制' }
  if (structure.afterUse) return { cancel: '取消素材添加', adopt: structure.afterUse.selector.kind === 'material' ? '添加并应用材质' : '添加并继续放置' }
  if (structure.assetBatch) return { cancel: '取消素材导入预览', adopt: '采用所选素材' }
  if (structure.kind === 'batch') return { cancel: '取消批量预览', adopt: '应用批量修改' }
  if (structure.kind === 'outdoor') return { cancel: '取消室外预览', adopt: '应用修改' }
  if (structure.kind === 'building') return { cancel: '取消结构预览', adopt: '应用修改' }
  return { cancel: '取消预览', adopt: '应用修改' }
}

export function structureAdoptionDisabled(structure: Pick<StructurePreview, 'privacyReview' | 'privacyReady' | 'privacyAdjusting' | 'publicPrivacyConfirmed' | 'assetQuality' | 'qualityAcknowledgments'>, busy: boolean) {
  return busy || !!structure.privacyReview && (!structure.privacyReady || structure.privacyAdjusting || structure.privacyReview.publicImpacts.length > 0 && !structure.publicPrivacyConfirmed)
    || !assetQualityAcknowledgmentsComplete(structure.assetQuality ?? [], structure.qualityAcknowledgments)
}

const inspectorTitles = {
  selection: '当前对象', settings: '场景设置', layer: '图层详情', building: '建筑参数',
  outdoor: '所选对象', elevation: '整面高程', sculpt: '台地与洼地',
  outdoorAggregate: '自然组', visual: '氛围参数',
  history: '历史详情', review: '候选审阅', samples: '场景模板',
} as const
export type InspectorMode = keyof typeof inspectorTitles

export function workbenchInspectorTitle(audience: 'gm' | 'player', mode: InspectorMode, catalogDetailOpen: boolean, selectionTool: string | null) {
  if (audience === 'player') return '玩家输出预览'
  if (catalogDetailOpen) return '素材详情'
  return mode === 'selection' ? selectionTool ?? inspectorTitles.selection : inspectorTitles[mode]
}
