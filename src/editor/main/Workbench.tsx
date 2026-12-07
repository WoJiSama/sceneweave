import { visualBase } from '../../shared/visual/base'
import PathAttachmentTools from './PathAttachmentTools'
import { bridgeTemplateFieldLabels } from './bridge-template-labels'
import type { RoomFurnishingReview as FurnishingReview } from '../../shared/furnishing/contracts'
import { buildingFurnishingSchema, type StyledRoomFurnishing } from '../../shared/furnishing/palette'
import type { SceneTemplateEntry, SceneTemplatePlacement } from '../../shared/scene-templates/content'
import { describeSceneTemplate, sceneTemplatePlacementSketch, type SceneTemplateSketch } from '../../shared/scene-templates/preview'
import type { FloorArtworkImportRequest } from '../../application/workspace/prepare'
import AssociatedNotes from './AssociatedNotes'
import { defaultDisplayFloorId, floorDisplayStack, resolveFloorOutput } from '../../shared/floors/output'
import { mapBasisFloors, mapDepartures, mapEndpointAt, mapEndpointPosition, mapGrid, owningMapPlace, visibleMapFloors, type MapEndpoint } from '../../shared/floors/map-layout'
import { copiedMapId } from '../../shared/floors/copy-map'
import MapWorkshop, { type MapRouteIntent } from './MapWorkshop'
import type { MapCanvasTools } from '../native-canvas/MapCanvasOverlay'
import ImageImportEntry from './ImageImportEntry'
import type { SceneAssetTarget } from './SceneAssetEditor'
import type { prepareImageEnhancementCandidate, ImageEnhancementSource } from '../../platform/browser/content/image-enhancement'
import type { ImageRefinementCandidate } from '../../platform/browser/content/image-refinement'
import type { ImageEnhancementRecipe } from '../../shared/image-enhancement'
import { inspectDecorationChanges } from '../../shared/decorations/commands'
import { inspectSurfaceRuleChanges, isSurfaceRuleCommand } from '../../shared/surface-rules/commands'
import type { AssetImportRequest } from '../../application/workspace/asset-batch'
import type { AssetBatchReview } from './AssetBatchImportForm'
import { getLegacyGeneration } from '../../shared/terrain-generation/composition-contracts.js'
import { INLAND_TERRAIN_VERSION, isCoastalAscentVersion, isTerrainGenerationSize } from '../../shared/terrain-generation/recipe-capabilities'
import { offsetTerrainGuide, riverGuideFromCorners, TERRAIN_RIVER_GUIDE, type TerrainGuide } from '../../shared/terrain-generation/terrain-guide'
import type { InteriorGenerationUiRequest } from './InteriorGenerationPanel'
import type { ForestGenerationUiRequest } from './ForestGenerationPanel'
import type { VolcanoGenerationUiRequest } from './VolcanoGenerationPanel'
import type { MixedGenerationUiRequest } from './MixedGenerationPanel'
import type { RunForestLoop } from './ForestLoopAssistant'
import type { ForestLoopOutcome } from '../../platform/browser/ai/forest-loop'
import type { StoredForestLoop } from '../../platform/browser/ai/forest-loop-store'
import type { GenerationIntent, GenerationIntentDomain } from '../../application/workspace/generation-intent.js'
import type { LocalGenerationRequest } from '../../shared/generation/local'
import type { DomainPreviewMap } from '../../application/workspace/workspace'
import { domainOperationView, type DomainOperationLease } from './domain-operation-session'
import { GENERATION_DOMAINS, useDomainOperations, type GenerationDomain, type GenerationOperation, type GenerationOperationPreviewMap } from './use-domain-operations'
import { useTerrainOperations, type TerrainGenerationIntent, type TerrainOperation } from './use-terrain-operations'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Archive, ArrowDown, ArrowLeft, BookOpen, Sparkles, Palette, Shapes, Shield, WandSparkles, Layers3, PencilRuler, LoaderCircle, LocateFixed, LockKeyhole, Move, Mountain, DoorOpen, Plus, Ruler, Search, StickyNote, Redo2, Undo2, Upload, X } from 'lucide-react'
import { WorkspaceRepository } from './repository'
import type { CompositionPreview, RestorePreview, StructureRestorePreview, RegionalPreview } from '../../application/workspace/workspace'
import type { RegionalCreateUiRequest, RegionalDrillDownUiRequest } from '../../application/workspace/regional'
import type { RegionalEditRequest } from '../../shared/terrain-generation/regional-authoring'
import { fromBundle } from '../../application/workspace/project'
import { assessAddedCatalogQuality } from '../../application/workspace/asset-quality'
import { assertAssetQualityAccepted, assetQualityAcknowledgmentsComplete, type AssetQualityAssessment } from '../../shared/assets/quality-review'
import { toBundle, type EditableProject } from '../../application/workspace/project'
import { exportProject } from '../../shared/project/file'
import { exportHistoryBackup, exportProjectBackup } from '../../platform/browser/export/project-backup'
import { validateProjectBundle } from '../../shared/project/resources'
import { projectRepository, validation, runtime } from '../../platform/browser/runtime'
import { createStarterProject, createSampleProject, prepareCanvasGround } from '../../platform/browser/content/factories'
import { canvasGroundId } from '../../shared/model/canvas-ground'
import type { CanvasGenerationTarget } from '../../application/workspace/canvas-generation'
import GenerationDialog, { GenerationSizeControls } from './GenerationDialog'
import UnifiedGenerationStudio from './UnifiedGenerationStudio'
import { createHomeShowcaseProject } from '../../platform/browser/content/home-showcase'
import homeShowcase from '../../platform/browser/content/home-showcase-manifest.json'
import type { ContentLoadProgress } from '../../platform/browser/content/load-resources'
import { inspectOutdoorChanges, isOutdoorCommand, type OutdoorCommand } from '../../shared/commands/outdoor'
import { isWaterCommand } from '../../shared/ocean/commands'
import { outdoorPreviewError } from './outdoor-preview-error'
import { historyPreviewError } from './history-preview-error'
import { createPlacedProp, type SceneCommand } from '../../shared/commands/commands'
import { inspectBuildingChanges, roomMoveParts } from '../../shared/commands/building'
import { effectiveEditLocked } from '../../shared/commands/layers'
import type { BoundsMm, Path, SceneDocument, PointMm, Prop, SurfaceRef } from '../../shared/model/scene'
import { defaultBuildingWallHeight, defaultOpeningHeight } from '../../shared/model/building-height'
import { wideDoorPresentation } from '../../shared/model/door-presentation'
import { attachmentLocalPoint } from '../../shared/attachments/contact'
import { bindPropTopSnap, propTopSnap } from '../../shared/attachments/prop-top-snap'
import { createFurnitureRoomQuery, furnitureRoom } from '../../shared/geometry/furniture-room'
import { planFurnitureMove } from '../../shared/furnishing/room-move'
import { furnitureDrop } from './furniture-drop'
import { SIGHT_OCCLUDER_POINT_LIMIT } from '../../shared/validation/primitives'
import type { CompositionCommand } from '../../shared/model/appearance'
import type { FillCopyReport, FillCopyRequest } from '../../application/workspace/fill-copy'
import { exportPng, exportWebp } from '../../platform/browser/render/renderer'
import { OUTPOST_PRESET_ID } from './outpost-constraints'
import type { PreparedCatalogEntryV1 } from './catalog'
import type { OutdoorSketch, OutdoorTask } from './OutdoorToolsPanel'
import { useAutomaticRoad, type AutomaticRoadSettings } from './useAutomaticRoad'
import type { RoadDrawingSettings, RoadStrokeSettings } from '../native-canvas/road-sketch'
import { createTerrainSculptToolState, type TerrainSculptToolState } from './terrain-sculpt-tools'
import { prepareRoadDoorStart, type RoadDoorStartRequest, type RoadDoorStart } from './road-door-start'
import { createTerrainElevationToolState, sampleTerrainElevation, stepTerrainElevation, type TerrainElevationToolState } from './terrain-elevation-tools'
import { pathPolygon, roomPoints, terrainPoints } from '../../shared/geometry/geometry'
import { prepareBridgeDrag } from '../../shared/path-assembly/bridge-links'
import { preparePipeDeviceDrag } from '../../shared/path-assembly/commands'
import { linkedPipes, pipePortLabels, type PipePort } from '../../shared/path-assembly/pipe-geometry'
import { pointsBounds, projectEditorScene, projectScene } from '../../shared/projection/projection'
import { previewSight } from '../native-canvas/sight-preview'
import { resolvePartitionOutput } from '../../shared/geometry/partitions'
import { outdoorEntityKind } from './outdoor-entity-kind'
import { inspectAttachmentChanges } from '../../shared/attachments/review'
import { inspectVisualChanges, isVisualCommand } from '../../shared/visual/commands'
import type { TerrainGenerationRequest, TerrainGuideTool } from './TerrainGenerationPanel'
import type { CanvasTerrainBrush } from '../native-canvas/AssetCanvas'
import type { TerrainEditRequest } from '../../shared/terrain-generation/edit'
import type { GenerationExecutionSettingsValue } from './GenerationExecutionSettings'
import type { DomainGenerationClient } from '../../platform/browser/generation/client'
import type { DomainExecutionRequest } from '../../shared/generation/execution'
import { sketchGeneratedFloor } from '../../platform/browser/generation/drawing'
import { selectBrowserGenerationBudget } from '../../platform/browser/budget'
import { CONTINUATION_POLICY } from '../../shared/ai/budget-policy'
import { captureJson, equalCheckedJson } from '../../shared/validation/json'
import type { BaseMapGenerationSettingsValue } from './BaseMapGenerationSettings'
import type { VisualBoundaryEditor, VisualTab } from './VisualPanel'
import { artStyleSideLabel, type ArtStyleAlternatives, type ArtStyleSide } from './art-style-labels'
import { CURRENT_ART_STYLE_PAINT_VERSION, defaultSceneArtStyle, enabledArtStylePresets, type ArtStyleRecipe, type SceneArtStyle } from '../../shared/visual/art-style'
import { artStyleArtworkIds, artStyleSource } from '../../shared/visual/art-style-sources'
import { INITIAL_ART_STYLE_DIVIDER } from '../native-canvas/art-style-divider'
import OutpostTravelPanel from './OutpostTravelPanel'
import type { CatalogSelectorV1 } from './CatalogLibrary'
import { createEntityLabeler } from './entity-label'
import { aggregateReviewMembers } from './aggregate-review'
import TaskPicker from './TaskPicker'
import WorkspaceFileActions from './WorkspaceFileActions'
import ResourceDownloadButton from '../main-shell/ResourceDownloadButton'
import WorkspaceBackupFeedback, { type WorkspaceBackupAttempt } from './WorkspaceBackupFeedback'
import WorkspaceSaveRecovery from './WorkspaceSaveRecovery'
import { nearProjectStorageLimit, rememberLocalProjects } from '../../platform/browser/storage/local-retention'
import { downloadFile as download } from '../main-shell/recovery-file'
import { createWorkspaceFileController, type MapImageOptions } from './workspace-file-controller'
import OpeningPlacementPanel, { type OpeningTool } from './OpeningPlacementPanel'
import { openingAtPoint } from './opening-placement'
import { newId } from './runtime'
import type { AiConnection } from './AiConversationPanel'
import type { AtomicCandidate } from '../../application/workspace/atomic'
import type { AuthoringGuideProps } from './AuthoringGuide'
import AppearancePanel from './AppearancePanel'
import PrefabPanel, { prefabRevisionFieldLabels } from './PrefabPanel'
import { changedPrefabRevisionMembers, planPrefabRevisionSync, type PrefabRevisionChange } from '../../shared/appearance/prefab-revisions'
import { inspectTerrainInlayChanges, type TerrainInlayReview } from '../../application/workspace/terrain-inlay-review'
import type { AssetImportFields } from './AssetImportForm'
import BuildingPanel, { type BuildingTask, type FinishRoom } from './BuildingPanel'
import RoomExtensionPanel from './RoomExtensionPanel'
import { startRoomExtension, extensionBoundary, extensionDepth, extensionWallAt, type RoomExtensionDraft } from '../native-canvas/room-extension'
import SceneBoundsPanel from './SceneBoundsPanel'
import { assertMaterialTargets, surfaceMaterialCommands } from './surface-material'
import { WorkspacePresentationContext } from '../workspace/WorkspacePresentation'
import { reviewBuildingPrivacy, type BuildingPrivacyRequest, type BuildingPrivacyReview } from './building-privacy-review'
import { formatDistanceMm, rectangleFromPoints, rectanglePoints, type BuildingSketch, type CanvasWorldTool } from '../native-canvas/building-session'
import { NumberInput } from '../native-canvas/controls'
import LayerSelectionNotice from './LayerSelectionNotice'
import { domainProject, hiddenEntities, scopedHiddenEntities, hitTestLayers, selectInBoundsLayers, selectionGeometryLayers, summarizeSelectionLayers, inheritSelectionGeometryForProject } from '../native-canvas/layer-view'
import TerrainTravelPanel from './TerrainTravelPanel'
import AssetCanvas from '../native-canvas/AssetCanvas'
import GenerationSketch from '../native-canvas/GenerationSketch'
import ObliquePreview from './ObliquePreview'
import NewSceneForm, { type NewSceneOptions } from './NewSceneForm'
import PlacementInspector from './PlacementInspector'
import SelectionInspector from './SelectionInspector'
import SceneContextMenu, { type SceneMenu } from './SceneContextMenu'
import { normalizeSelection, selectionUnitId } from '../native-canvas/selection'
import { selectionActionBehavior, selectionActionReason, selectionCommands, type SelectionAction } from '../native-canvas/selection-actions'
import { requiresExplicitEditReview, type DirectEditKind } from './direct-edit-policy'
import { captureSceneClipboard, pasteSceneClipboard, type SceneClipboard } from './scene-clipboard'
import { SelectionSession } from '../native-canvas/selection-session'
import { SelectionSubscriber } from '../native-canvas/SelectionSubscriber'
import type { WorkspaceController, WorkspaceRequest, WorkspaceSessionSummary } from '../main-shell/session'
import { lazyView } from '../main-shell/lazy-view'
import { DeferredPanel, lazyPanel } from './deferred-panel'
import { loadBuiltinIndex, useStarterCatalog } from './use-starter-catalog'
import type { VegetationPreview } from './VegetationCompositionTools'
import WorkspaceLayout from '../workspace/WorkspaceLayout'
import WorkspaceNotice from './WorkspaceNotice'
import { nativeWorkspace as compositionWorkspace, saveNewScene } from './workspace-session'
import { imageImportDraftMatches, workspaceTransitionReason, workspaceFormDraftLabels, type WorkspaceDraft, type WorkspaceFormDraft, type WorkspaceTransient } from './session-guard'
import './assets.css'
import './layers.css'
import './history.css'
import './composition.css'
import './outdoor.css'
import './unified-workbench.css'
import './workspace-ux.css'
import './workspace-controls.css'
import './workspace-information-architecture.css'
import './workspace-density.css'
import './workspace-sidebars.css'

const AiConversationPanel = lazyView(() => import('./AiConversationPanel'),
  () => <p role="alert">AI 面板加载失败。</p>)
const SceneAssetEditor = lazyView(() => import('./SceneAssetEditor'),
  ({ onClose }) => <div role="alert"><p>素材编辑器加载失败。</p><button type="button" onClick={onClose}>关闭提示</button></div>)
const ThemePacksPanel = lazyView(() => import('./ThemePacksPanel'),
  () => <p role="alert">素材专题加载失败。</p>)
const UvttExportDialog = lazyView(() => import('./UvttExportDialog'),
  ({ onClose }) => <div role="alert"><p>VTT 导出工具加载失败。</p><button type="button" onClick={onClose}>关闭提示</button></div>)
const WorkspaceSampleTools = lazyView(() => import('./WorkspaceSampleTools'),
  () => <p role="alert">场景样板加载失败。</p>)
const CatalogLibrary = lazyPanel(() => import('./CatalogLibrary'), '素材库')
const UserLayerPanel = lazyPanel(() => import('./UserLayerPanel'), '图层')
const SceneLibrary = lazyPanel(() => import('./SceneLibrary'), '场景对象')
const FloorOverview = lazyPanel(() => import('./FloorOverview'), '楼层总览')
const FloorArtworkPanel = lazyPanel(() => import('./FloorArtworkPanel'), '楼层底图')
const FloorUnderlay = lazyPanel(() => import('./FloorUnderlay'), '楼层叠绘')
const FloorLinks = lazyPanel(() => import('./FloorLinks'), '楼层入口')
const FloorTools = lazyPanel(() => import('./FloorTools'), '楼层设置')
const ProjectTitleForm = lazyPanel(() => import('./ProjectTitleForm'), '工程名称')
const SceneDisplayPanel = lazyPanel(() => import('./SceneDisplayPanel'), '显示设置')
const PathChecksPanel = lazyPanel(() => import('./PathChecksPanel'), '通路检查')
const TerrainElevationTools = lazyView(() => import('./TerrainElevationTools'),
  ({ onCancel }) => <TerrainToolLoadError name="整面高程工具" onCancel={onCancel}/>)
const TerrainSculptTools = lazyView(() => import('./TerrainSculptTools'),
  ({ onCancel }) => <TerrainToolLoadError name="台地与洼地工具" onCancel={onCancel}/>)
const ReliefBrushTools = lazyView(() => import('./ReliefBrushTools'),
  ({ onCancel }) => <TerrainToolLoadError name="起伏笔刷" onCancel={onCancel}/>)
const loadCandidateDetails = () => import('./CompositionChangesPanel')
const TerrainInlayReviewPanel = lazyPanel(() => import('./TerrainInlayReviewPanel'), '地形铺装审阅')
const RoomFurnishingReview = lazyPanel(() => import('./RoomFurnishingReview'), '房间布置审阅')
const AssetQualityReview = lazyPanel(() => import('./AssetQualityReview'), '素材质量审阅')
const PrivacyComparisonPreview = lazyPanel(() => import('./PrivacyComparisonPreview'), '秘密设置预览')
const PrivacyMaskReviewControls = lazyPanel(() => import('./PrivacyMaskReviewControls'), '秘密遮罩参数')
const PrivacyCoverageNotice = lazyPanel(() => import('./PrivacyCoverageNotice'), '秘密覆盖范围')
const AggregateNaturalPanel = lazyPanel(() => import('./AggregateNaturalPanel'), '自然组工具')
const ProjectAssetReviewPanel = lazyPanel(() => import('./ProjectAssetReviewPanel'), '工程素材审查')
const DressingTemplateCapture = lazyPanel(() => import('./DressingTemplateCapture'), '布景模板')
const RoomFurnishingPanel = lazyPanel(() => import('./RoomFurnishingPanel'), '用途布置')
const SceneTemplateLibrary = lazyPanel(() => import('./SceneTemplateLibrary'), '场景模板')
const HistoryPanel = lazyPanel(() => import('./HistoryPanel'), '工程历史')
const RestoreChangesPanel = lazyPanel(async () => ({ default: (await import('./HistoryPanel')).RestoreChangesPanel }), '历史恢复审查')
const StructureRestoreChangesPanel = lazyPanel(async () => ({ default: (await import('./StructureHistoryPanel')).StructureRestoreChangesPanel }), '结构恢复审查')
const VisualPanel = lazyPanel(() => import('./VisualPanel'), '外观与氛围')
const ArtStylePanel = lazyPanel(() => import('./ArtStylePanel'), '画风设置')
const OutdoorToolsPanel = lazyPanel(() => import('./OutdoorToolsPanel'), '室外绘制工具')
const OutdoorInspector = lazyPanel(() => import('./OutdoorInspector'), '室外对象属性')
const NaturalTerrainEdgePanel = lazyPanel(() => import('./NaturalTerrainEdgePanel'), '地形边缘大样')
const BuildingInspector = lazyPanel(() => import('./BuildingInspector'), '建筑对象属性')
const SceneInspector = lazyPanel(() => import('./SceneInspector'), '场景对象属性')
const DecorationPanel = lazyPanel(() => import('./DecorationPanel'), '植被与布景')
const DecorationInspector = lazyPanel(async () => ({ default: (await import('./DecorationPanel')).DecorationInspector }), '布景属性')
const IslandDressingPanel = lazyPanel(() => import('./IslandDressingPanel'), '岛屿布景')
const VegetationCompositionTools = lazyPanel(() => import('./VegetationCompositionTools'), '植被配置')
const TerrainEditingPanel = lazyPanel(() => import('./TerrainEditingPanel'), '地形编辑')
const LocalGenerationPanel = lazyPanel(() => import('./LocalGenerationPanel'), '局部重生成')
const InteriorGenerationPanel = lazyPanel(() => import('./InteriorGenerationPanel'), '室内生成')
const ForestGenerationPanel = lazyPanel(() => import('./ForestGenerationPanel'), '森林生成')
const VolcanoGenerationPanel = lazyPanel(() => import('./VolcanoGenerationPanel'), '火山生成')
const MixedGenerationPanel = lazyPanel(() => import('./MixedGenerationPanel'), '林中建筑生成')
const TerrainGenerationPanel = lazyPanel(() => import('./TerrainGenerationPanel'), '自然地形生成')
const ReferenceMapPanel = lazyPanel(() => import('./ReferenceMapPanel'), '参考图地形')
const ExplorationGenerationPanel = lazyPanel(() => import('./ExplorationGenerationPanel'), '探索场景生成')
const TerrainCompositionPanel = lazyPanel(() => import('./TerrainCompositionPanel'), '多域地形生成')
const RegionalPanel = lazyPanel(() => import('./RegionalPanel'), '区域地图')
const GenerationExecutionSettings = lazyPanel(() => import('./GenerationExecutionSettings'), '生成执行设置')
const BaseMapGenerationSettings = lazyPanel(() => import('./BaseMapGenerationSettings'), '程序底图设置')
const AuthoringGuide = lazyPanel(() => import('./AuthoringGuide'), '场景制作教程')

function TerrainToolLoadError({ name, onCancel }: { name: string; onCancel: () => void }) {
  return <div role="alert"><p>{name}加载失败。请检查网络后刷新页面。</p><button type="button" className="secondary" onClick={onCancel}>退出工具</button></div>
}

const createRefinedBlankProject: typeof import('../../platform/browser/content/refined-blank').createRefinedBlankProject = (...args) =>
  import('../../platform/browser/content/refined-blank').then(module => module.createRefinedBlankProject(...args))
const createTerrainVariantCatalogProject: typeof import('../../platform/browser/content/terrain-variant-catalog').createTerrainVariantCatalogProject = (...args) =>
  import('../../platform/browser/content/terrain-variant-catalog').then(module => module.createTerrainVariantCatalogProject(...args))

const repository = new WorkspaceRepository()
export { nativeWorkspace } from './workspace-session'
const ready = () => repository.open()
type LoadProgress = (progress: ContentLoadProgress) => void
const createStudyProject = (signal: AbortSignal, progress?: LoadProgress) => createSampleProject('study', signal, progress)
const createIslandProject = (signal: AbortSignal, progress?: LoadProgress) => createSampleProject('island', signal, progress)
const createOutpostProject = (signal: AbortSignal, progress?: LoadProgress) => createSampleProject('outpost', signal, progress)
const createGraveyardProject = (signal: AbortSignal, progress?: LoadProgress) => createSampleProject('graveyard', signal, progress)
const createVolcanoProject = (signal: AbortSignal, progress?: LoadProgress) => createSampleProject('volcano', signal, progress)
const createCalibrationProject = (signal: AbortSignal, progress?: LoadProgress) => createSampleProject('calibration', signal, progress)
const bytesLabel = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`
const fileController = createWorkspaceFileController({
  workspace: compositionWorkspace,
  exportArchive: (sceneId, snapshotIds, signal) => repository.exportArchive(sceneId, snapshotIds, signal),
  exportProject: (bundle, signal) => exportProjectBackup(bundle, { ...validation, signal }),
  exportHistoryArchive: (archive, signal) => exportHistoryBackup(archive, { ...validation, signal }),
  exportPng,
  exportWebp,
  download,
})
type Candidate = { project: EditableProject; checkpoint: number; description: string; imageDraftToken?: string }
type ArtStyleComparisonSession =
  | { base: EditableProject; mode: 'baseline' }
  | { base: EditableProject; mode: 'alternatives'; sides: ArtStyleAlternatives; selectedSide: ArtStyleSide }
type CatalogUse = { selector: CatalogSelectorV1; layerId: string; ids: string[] }
type StructurePreview = { resumeAutomaticRoad?: OutdoorSketch; resumeExtension?: RoomExtensionDraft; libraryPublication?: { revision: number; entry: PreparedCatalogEntryV1 }; prefabRevisionNotes?: string[]; privacyIteration?: number; privacyAdjusting?: boolean; resumeForm?: WorkspaceFormDraft; privacyReview?: BuildingPrivacyReview; privacyReady?: boolean; publicPrivacyConfirmed?: boolean; furnishing?: FurnishingReview; inlayReview?: TerrainInlayReview[]; assetQuality?: readonly AssetQualityAssessment[]; qualityAcknowledgments?: readonly string[]; afterUse?: CatalogUse; assetBatch?: { count: number; addedDefinitions: number; operationCost: number }; fillCopy?: { report: FillCopyReport; cost: { total: number; limit: number } }; prepared: CompositionPreview; checkpoint: number; commands: CompositionCommand[]; document: SceneDocument; description: string; kind?: DirectEditKind; scopeIds?: string[]; layerIds?: string[]; selectionAfterAdopt?: string | null }
type ManualReviewOptions = {
  batchDeleteCount?: number
  supportConflict?: boolean
  reviewDetails?: () => Partial<Pick<StructurePreview, 'kind' | 'scopeIds' | 'layerIds'>>
}
function AffectedObjectNames({ before, after, ids }: { before: SceneDocument; after: SceneDocument; ids: readonly string[] }) {
  const labels = useMemo(() => {
    const previousName = createEntityLabeler(before), nextName = createEntityLabeler(after)
    return ids.filter(id => !before.vertices[id] && !after.vertices[id]).map(id => ({ id, name: nextName(id) === id ? previousName(id) : nextName(id) }))
  }, [before, after, ids])
  return <div className="workspace-scope-names" aria-label="关联对象">{labels.slice(0, 8).map(item => <span key={item.id}>{item.name}</span>)}{labels.length > 8 && <span>另 {labels.length - 8} 项</span>}</div>
}

function InspectorSelectionSummary({ scene, ids }: { scene: SceneDocument; ids: readonly string[] }) {
  const name = useMemo(() => createEntityLabeler(scene), [scene])
  const id = ids.length === 1 ? ids[0] : undefined
  const title = id ? name(id) : `已选 ${ids.length} 个对象`
  const layer = id ? scene.userLayers[scene.entityLayers[id]] : undefined
  return <div className="workspace-inspector-summary" aria-label="当前选中对象" role="group">
    <span className="workspace-inspector-summary-icon"><LocateFixed size={17} aria-hidden="true"/></span>
    <div><strong title={title}>{title}</strong>{layer && <small title={layer.name}>{layer.name}</small>}</div>
    {id && effectiveEditLocked(scene, id) && <span className="workspace-inspector-lock"><LockKeyhole size={13} aria-hidden="true"/>已锁定</span>}
  </div>
}
const initialFormDrafts = () => Object.fromEntries(Object.keys(workspaceFormDraftLabels).map(key => [key, false])) as Record<WorkspaceFormDraft, boolean>
const initialFormResets = () => Object.fromEntries(Object.keys(workspaceFormDraftLabels).map(key => [key, 0])) as Record<WorkspaceFormDraft, number>
const generationTasks = [
  { id: 'interior', label: '室内布局', description: '房间、门与家具', size: [12000, 8000] },
  { id: 'forest', label: '森林与营地', description: '空地、路线与植被', size: [32000, 24000] },
  { id: 'natural', label: '自然地形', description: '岩岛、海岸、河湖与丘陵', size: [24000, 18000] },
  { id: 'mixed', label: '混合场景', description: '建筑与自然环境', size: [40000, 32000] },
  { id: 'exploration', label: '探索场景', description: '洞道、跨水路线和秘密空间', size: [0, 0] },
] as const
const specializedGenerationTasks = [
  { id: 'volcano', label: '火山', description: '火口、高台与通路', size: [40000, 32000] },
  { id: 'composition', label: '组合地貌', description: '群岛、河谷与台地', size: [48000, 36000] },
  { id: 'regional', label: '区域地图', description: '规划旅程与地点', size: [0, 0] },
  { id: 'reference', label: '参考图地形', description: '从图片提取轮廓、标地貌和通路', size: [0, 0] },
] as const
const allGenerationTasks = [...generationTasks, ...specializedGenerationTasks]
type GenerationTask = typeof allGenerationTasks[number]['id']

type WorkbenchProps = {
  onBack: () => void
  onImportFile: (file: File) => void
  active?: boolean
  startInBuilding?: boolean
  onController?: (controller: WorkspaceController | null) => void
  onSession?: (summary: WorkspaceSessionSummary | null) => void
}
export default function Workbench({ onBack, onImportFile, active = true, startInBuilding, onController, onSession }: WorkbenchProps) {
  const state = useSyncExternalStore(compositionWorkspace.subscribe, compositionWorkspace.getState), completeProject = state.project
  const [backupAttempt, setBackupAttempt] = useState<WorkspaceBackupAttempt | null>(null)
  useEffect(() => { setBackupAttempt(null) }, [completeProject?.document.sceneId])
  const project = useMemo(() => {
    if (!completeProject) return null
    inheritSelectionGeometryForProject(toBundle(completeProject).project)
    return domainProject(completeProject)
  }, [completeProject])
  const [chosenFloorId, setChosenFloorId] = useState('')
  const [mapPick, setMapPick] = useState<({ kind: 'link'; route: MapRouteIntent } | { kind: 'align' }) & {
    checkpoint: number; fromFloorId: string; targetFloorId: string; from?: MapEndpoint
  } | null>(null)
  const [mapReturn, setMapReturn] = useState<{ sceneId: string; floorId: string; point: PointMm }[]>([])
  const [mapUnderlay, setMapUnderlay] = useState<{ sceneId: string; floorId: string; referenceId: string }>()
  const [showMapEntries, setShowMapEntries] = useState(true)
  const activeFloorId = completeProject ? (Object.hasOwn(completeProject.document.floors, chosenFloorId)
    ? chosenFloorId : defaultDisplayFloorId(completeProject.document) ?? '') : ''
  const emptyDrawingFloor = useMemo(() => !!completeProject && completeProject.document.mapMode === 'scene'
    && !Object.entries(completeProject.document.entityLayers).some(([id, layer]) => id !== canvasGroundId(activeFloorId)
      && completeProject.document.userLayers[layer]?.floorId === activeFloorId)
    && !completeProject.document.floors[activeFloorId]?.artwork, [completeProject, activeFloorId])
  const [storedLayerId, setCurrentLayerId] = useState(''), [hiddenLayerIds, setHiddenLayerIds] = useState<ReadonlySet<string>>(new Set()), [soloLayerId, setSoloLayerId] = useState<string | null>(null), [currentOnly, setCurrentOnly] = useState(false)
  const currentLayerId = completeProject?.document.userLayers[storedLayerId]?.floorId === activeFloorId ? storedLayerId : Object.values(completeProject?.document.userLayers ?? {}).find(layer => layer.floorId === activeFloorId)?.id ?? ''
  const renderHiddenLayers = useMemo(() => soloLayerId === null ? hiddenLayerIds
    : new Set(Object.keys(completeProject?.document.userLayers ?? {}).filter(id => id !== soloLayerId || hiddenLayerIds.has(id))),
  [completeProject?.document, hiddenLayerIds, soloLayerId])
  const effectiveHiddenLayers = useMemo(() => new Set(Object.values(completeProject?.document.userLayers ?? {})
    .filter(layer => layer.floorId !== activeFloorId || renderHiddenLayers.has(layer.id)).map(layer => layer.id)),
  [completeProject?.document, activeFloorId, renderHiddenLayers])
  const hiddenIds = useMemo(() => completeProject ? hiddenEntities(completeProject.document, effectiveHiddenLayers) : new Set<string>(), [completeProject?.document, effectiveHiddenLayers])
  const scopedHiddenIds = useMemo(() => completeProject ? scopedHiddenEntities(completeProject.document, hiddenIds, currentOnly ? currentLayerId : null) : hiddenIds, [completeProject?.document, hiddenIds, currentOnly, currentLayerId])
  const selectionOptions = useMemo(() => ({ hiddenIds: scopedHiddenIds }), [scopedHiddenIds])
  const [sessionGeneration, setSessionGeneration] = useState(0)
  const clipboard = useRef<SceneClipboard | null>(null)
  useEffect(() => { clipboard.current = null }, [project?.document.sceneId, sessionGeneration])
  const [authoringOpen, setAuthoringOpen] = useState(false)
  const [detailMode, setDetailMode] = useState<'selection' | 'settings' | 'layer' | 'building' | 'outdoor' | 'elevation' | 'sculpt' | 'outdoorAggregate' | 'visual' | 'history' | 'review' | 'samples'>('selection')
  const [inspectedLayerId, setInspectedLayerId] = useState('')
  const [buildingTask, setBuildingTask] = useState<BuildingTask>('room')
  const [outdoorTask, setOutdoorTask] = useState<OutdoorTask>('terrain')
  const [surfaceRequest, setSurfaceRequest] = useState(0)
  const [visualTab, setVisualTab] = useState<VisualTab>('surface')
  const [artStyleDraft, setArtStyleDraft] = useState<{ base: EditableProject; value: SceneArtStyle } | null>(null)
  const [paintedArtStyle, setPaintedArtStyle] = useState<SceneArtStyle | undefined>()
  const [paintedArtStyleA, setPaintedArtStyleA] = useState<SceneArtStyle | undefined>()
  const [artStyleComparison, setArtStyleComparison] = useState<ArtStyleComparisonSession | null>(null)
  const [artStyleDivider, setArtStyleDivider] = useState(INITIAL_ART_STYLE_DIVIDER)
  const [catalogDetailOpen, setCatalogDetailOpen] = useState(false)
  const [catalogDetailVersion, setCatalogDetailVersion] = useState(0)
  const [buildingTarget, setBuildingTarget] = useState<HTMLDivElement | null>(null)
  const [outdoorTarget, setOutdoorTarget] = useState<HTMLDivElement | null>(null)
  const [visualTarget, setVisualTarget] = useState<HTMLDivElement | null>(null)
  const [catalogTarget, setCatalogTarget] = useState<HTMLDivElement | null>(null)
  const [historyTarget, setHistoryTarget] = useState<HTMLDivElement | null>(null)
  const [reviewTarget, setReviewTarget] = useState<HTMLDivElement | null>(null)
  const [reviewIds, setReviewIds] = useState<ReadonlySet<string>>(new Set())
  const registerReview = useCallback((id: string) => {
    setReviewIds(current => new Set(current).add(id))
    return () => setReviewIds(current => { const next = new Set(current); next.delete(id); return next })
  }, [])
  const presentation = useMemo(() => ({ reviewTarget, registerReview }), [reviewTarget, registerReview])
  const [toolControlsTarget, setToolControlsTarget] = useState<HTMLDivElement | null>(null)
  const [viewControlsTarget, setViewControlsTarget] = useState<HTMLDivElement | null>(null)
  const viewOptions = useRef<HTMLDetailsElement>(null)
  const [layoutControlsTarget, setLayoutControlsTarget] = useState<HTMLDivElement | null>(null)
  const [panelRequest, setPanelRequest] = useState<{ id: 'resources' | 'inspector'; sequence: number; action?: 'open' | 'close'; narrowOnly?: boolean; focus?: boolean }>()
  const revealPanel = (id: 'resources' | 'inspector') => setPanelRequest(current => ({ id, sequence: (current?.sequence ?? 0) + 1 }))
  const inspect = (mode: typeof detailMode) => { setCatalogDetailOpen(false); setDetailMode(mode); revealPanel('inspector') }
  const enterCanvas = () => setPanelRequest(current => ({ id: 'inspector', sequence: (current?.sequence ?? 0) + 1, action: 'close', narrowOnly: true }))
  const closeViewOptions = () => { if (viewOptions.current) viewOptions.current.open = false }
  const [formDrafts, setFormDrafts] = useState(initialFormDrafts)
  const [formReset, setFormReset] = useState(initialFormResets)
  const [catalogBusy, setCatalogBusy] = useState(false)
  const catalogBrowse = useRef<(kind?: 'prop' | 'prefab') => void>(null)
  const libraryFocus = useRef<{ type: 'browse'; kind?: 'prop' | 'prefab' } | { type: 'furnish' } | null>(null)
  const libraryCollections = useRef<HTMLDetailsElement>(null)
  const libraryDressing = useRef<HTMLDetailsElement>(null)
  const inspectorDraftMode = useRef<'layer' | 'outdoorAggregate' | null>(null)
  const placementRoom = useRef<{ sceneId: string; selection: readonly string[]; kind: 'prop' | 'prefab' } | null>(null)
  const [pendingCatalogUse, setPendingCatalogUse] = useState<{ request: CatalogUse; project: EditableProject; checkpoint: number } | null>(null)
  const [finishBuilding, setFinishBuilding] = useState<FinishRoom | null>(null)
  const onBuildingFinishReady = useCallback((finish: FinishRoom | null) => setFinishBuilding(() => finish), [])
  const [finishOutdoor, setFinishOutdoor] = useState<(() => void) | null>(null)
  const onOutdoorFinishReady = useCallback((finish: (() => void) | null) => setFinishOutdoor(() => finish), [])
  const [finishSculpt, setFinishSculpt] = useState<(() => void) | null>(null)
  const onSculptFinishReady = useCallback((finish: (() => void) | null) => setFinishSculpt(() => finish), [])
  const catalogPending = useRef(false)
  const [variantsProject,setVariantsProject]=useState<EditableProject>(),[variantsLoading,setVariantsLoading]=useState(false),[variantsError,setVariantsError]=useState<string>()
  const variantsOperation=useRef<{abort:AbortController;promise:Promise<EditableProject>}|null>(null),variantsValue=useRef<EditableProject|null>(null)
  const requestVariants=useCallback(()=>{
    if(variantsValue.current||variantsOperation.current)return
    const abort=new AbortController(),operation={abort,promise:null! as Promise<EditableProject>}
    variantsOperation.current=operation;setVariantsLoading(true);setVariantsError(undefined)
    operation.promise=createTerrainVariantCatalogProject(abort.signal).then(value=>{if(variantsOperation.current===operation&&!abort.signal.aborted){variantsValue.current=value;setVariantsProject(value)}return value})
      .catch(error=>{if(variantsOperation.current===operation&&!abort.signal.aborted)setVariantsError(error instanceof Error?error.message:String(error));throw error})
      .finally(()=>{if(variantsOperation.current===operation){variantsOperation.current=null;setVariantsLoading(false)}})
    void operation.promise.catch(()=>{})
  },[])
  useEffect(()=>()=>{variantsOperation.current?.abort.abort();variantsOperation.current=null},[])
  const singleAssetDraft=useRef(false),batchAssetDraft=useRef(false)
  const syncAssetDraft=()=>setFormDrafts(current=>({...current,assetImportForm:singleAssetDraft.current||batchAssetDraft.current}))
  const onAssetBatchDraft=(dirty:boolean)=>{batchAssetDraft.current=dirty;syncAssetDraft()}
  useEffect(()=>{singleAssetDraft.current=false;batchAssetDraft.current=false;setFormDrafts(current=>({...current,assetImportForm:false}))},[formReset.assetImportForm,completeProject?.document.sceneId,sessionGeneration])
  const pendingCatalogSources = useRef(new Set<string>())
  const updateCatalogPending = useCallback((source: string, pending: boolean) => {
    if (pending) pendingCatalogSources.current.add(source); else pendingCatalogSources.current.delete(source)
    catalogPending.current = pendingCatalogSources.current.size > 0; setCatalogBusy(catalogPending.current)
  }, [])
  const onCatalogPending = useCallback((pending: boolean) => updateCatalogPending('catalog', pending), [updateCatalogPending])
  const onDressingTemplatePending = useCallback((pending: boolean) => updateCatalogPending('dressing-template', pending), [updateCatalogPending])
  const onSceneTemplatePending = useCallback((pending: boolean) => updateCatalogPending('scene-template', pending), [updateCatalogPending])
  const onDressingTemplateDraft = useCallback((dirty: boolean) => setFormDrafts(current => ({ ...current, dressingTemplateForm: dirty })), [])
  const onSceneTemplateDraft = useCallback((dirty: boolean) => setFormDrafts(current => ({ ...current, sceneTemplateForm: dirty })), [])
  const onRoomFurnishingDraft = useCallback((dirty: boolean) => setFormDrafts(current => ({ ...current, roomFurnishingForm: dirty })), [])
  const onThemePending = useCallback((pending: boolean) => updateCatalogPending('themes', pending), [updateCatalogPending])
  const onProjectReviewPending = useCallback((pending: boolean) => updateCatalogPending('project-review', pending), [updateCatalogPending])
  const onCatalogDraft = useCallback((dirty: boolean) => setFormDrafts(current => current.catalogForm === dirty ? current : { ...current, catalogForm: dirty }), [])
  const propAppearanceDraftOwners = useRef({ inspector: false, editor: false })
  const onPropAppearanceDraft = useCallback((dirty: boolean) => {
    propAppearanceDraftOwners.current.inspector = dirty
    const any = dirty || propAppearanceDraftOwners.current.editor
    setFormDrafts(current => current.propAppearanceForm === any ? current : { ...current, propAppearanceForm: any })
  }, [])
  const onEditorAppearanceDraft = useCallback((dirty: boolean) => {
    propAppearanceDraftOwners.current.editor = dirty
    const any = dirty || propAppearanceDraftOwners.current.inspector
    setFormDrafts(current => current.propAppearanceForm === any ? current : { ...current, propAppearanceForm: any })
  }, [])
  const [busy, setBusy] = useState(false), [busyMessage, setBusyMessage] = useState('正在处理完整工程…')
  const [notice, setNotice] = useState<{ message: string; transient: boolean } | null>(null)
  const message = notice?.message ?? null
  const setMessage = useCallback((message: string | null) => setNotice(message ? { message, transient: false } : null), [])
  const dismissMessage = useCallback(() => setNotice(current => current === notice ? null : current), [notice])
  const showTransientMessage = (message: string) => setNotice({ message, transient: true })
  const [uvtt, setUvtt] = useState<{ project: EditableProject; floorId: string } | null>(null)
  const [selectionSession] = useState(() => new SelectionSession())
  const [candidateSelection] = useState(() => new SelectionSession())
  const [placedGenerations] = useState(() => new WeakMap<object, CompositionPreview>())
  const releasePlacement = (source: object) => {
    const placed = placedGenerations.get(source)
    if (placed) compositionWorkspace.cancelPreview(placed)
    placedGenerations.delete(source)
  }
  const setSelected = (id: string | null) => selectionSession.set(id ? [id] : [])
  const [layerMoveRequest, setLayerMoveRequest] = useState(0)
  const [memberMode, setMemberMode] = useState(false), [menu, setMenu] = useState<SceneMenu | null>(null), [fitRequest, setFitRequest] = useState(0)
  const [floorFocus, setFloorFocus] = useState<{ floorId: string; sceneId: string; positionMm: PointMm; sequence: number; scope?: BoundsMm }>()
  const [partitionView, setPartitionView] = useState<{ sceneId: string; id: string }>()
  const [aiPreview, setAiPreview] = useState<AtomicCandidate | null>(null), [showAiDraft, setShowAiDraft] = useState(false), [aiCritical, setAiCritical] = useState(false)
  const aiPreviewRef = useRef(aiPreview)
  aiPreviewRef.current = aiPreview
  const terrain = useTerrainOperations({ workspace: compositionWorkspace, runtime,
    sourceKey: `${completeProject?.document.sceneId ?? 'empty'}:${sessionGeneration}:${activeFloorId}`,
    onReleaseGeneration: preview => {
      const draft = aiPreviewRef.current
      if (!preview.continuationSource || draft?.document.sceneId !== preview.project.document.sceneId) return
      compositionWorkspace.cancelAtomicCandidate(draft)
      aiPreviewRef.current = null; setAiPreview(null); setShowAiDraft(false)
    },
  })
  const terrainOperations = terrain.operations
  const { preview: terrainPreview, busy: terrainBusy, error: terrainError } = domainOperationView(terrain.state.generation)
  const { preview: terrainEditPreview, busy: terrainEditBusy, error: terrainEditError, resetKey: terrainEditReset } = domainOperationView(terrain.state.edit)
  const { preview: terrainLocalPreview, busy: terrainLocalBusy, error: terrainLocalError } = domainOperationView(terrain.state.refresh)
  const terrainEditDraft = terrain.state.edit.phase === 'draft'
  const terrainEditCanvas = terrain.editCanvas
  const terrainBlocking = (except?: TerrainOperation) => terrainOperations.summary(except).blocking || except !== 'edit' && terrainOperations.getSnapshot().edit.phase === 'draft'

  const { operations: domainOperations, state: domainOperationState } = useDomainOperations({
    sourceKey: `${completeProject?.document.sceneId ?? 'empty'}:${sessionGeneration}`,
    checkpoint: () => compositionWorkspace.checkpoint(),
    release: {
      interior: preview => { releasePlacement(preview); compositionWorkspace.cancelGeneration({ kind: 'new-project', domain: 'interior', preview }) },
      forest: preview => { releasePlacement(preview); compositionWorkspace.cancelGeneration({ kind: 'new-project', domain: 'forest', preview }) },
      volcano: preview => { releasePlacement(preview); compositionWorkspace.cancelGeneration({ kind: 'new-project', domain: 'volcano', preview }) },
      mixed: preview => { releasePlacement(preview); compositionWorkspace.cancelGeneration({ kind: 'new-project', domain: 'mixed', preview }) },
      local: preview => compositionWorkspace.cancelGeneration({ kind: 'current-project', preview }),
    },
  })
  const { preview: interiorPreview, busy: interiorBusy, dirty: interiorDraft, error: interiorError, resetKey: interiorReset } = domainOperationView(domainOperationState.interior)
  const { preview: forestPreview, busy: forestBusy, dirty: forestDraft, error: forestError, resetKey: forestReset } = domainOperationView(domainOperationState.forest)
  const { preview: volcanoPreview, busy: volcanoBusy, dirty: volcanoDraft, error: volcanoError, resetKey: volcanoReset } = domainOperationView(domainOperationState.volcano)
  const { preview: mixedPreview, busy: mixedBusy, dirty: mixedDraft, error: mixedError, resetKey: mixedReset } = domainOperationView(domainOperationState.mixed)
  const { preview: localGenerationPreview, busy: localGenerationBusy, dirty: localGenerationDraft, error: localGenerationError, resetKey: localGenerationReset } = domainOperationView(domainOperationState.local)
  const generationSummary = domainOperations.summary(), generationPreview = domainOperations.currentPreview()
  const domainGenerationBlocked = domainOperations.summary('local').blocking
  const [regionalPreview, setRegionalPreview] = useState<RegionalPreview | null>(null), [regionalBusy, setRegionalBusy] = useState(false), [regionalError, setRegionalError] = useState<string | null>(null)
  const [regionalDraft, setRegionalDraft] = useState(false), [regionalReset, setRegionalReset] = useState(0), [regionalComparison, setRegionalComparison] = useState<string | null>(null)
  const regionalPreviewRef = useRef<RegionalPreview | null>(null), regionalAbort = useRef<AbortController | null>(null), regionalEpoch = useRef(0)
  regionalPreviewRef.current = regionalPreview
  const [canopyBrush, setCanopyBrush] = useState<CanvasTerrainBrush | null>(null)
  const [reliefMode, setReliefMode] = useState<{ areaId?: string; floorId: string; sceneId: string } | null>(null)
  const [reliefBrush, setReliefBrush] = useState<CanvasTerrainBrush | null>(null)
  const closeReliefBrush = useCallback(() => setReliefMode(null), [])
  const domainClient = useRef<DomainGenerationClient | null>(null)
  const [domainSettings, setDomainSettings] = useState<GenerationExecutionSettingsValue>({ mode: 'worker', baseUrl: '', token: '' })
  const [parameterAiConnection, setParameterAiConnection] = useState<AiConnection | null>(null)
  useEffect(() => () => domainClient.current?.dispose(), [])
  const [baseMapSettings, setBaseMapSettings] = useState<BaseMapGenerationSettingsValue>({ mode: 'worker', baseUrl: '', token: '' })
  const [candidate, setCandidate] = useState<Candidate | null>(null)
  const [imageImportRequest, setImageImportRequest] = useState(0)
  const [sceneMoreOpen, setSceneMoreOpen] = useState(false)
  const [imageImportDraft, setImageImportDraft] = useState<string | null>(null)
  const imageImportDraftRef = useRef<string | null>(null)
  const [imageImportReset, setImageImportReset] = useState(0)
  const updateImageImportDraft = useCallback((token: string | null) => {
    const previous = imageImportDraftRef.current
    imageImportDraftRef.current = token; setImageImportDraft(token)
    if (token === null && previous !== null) { setImageImportRequest(0); setImageImportReset(value => value + 1) }
  }, [])
  const [imageLibraryRefresh, setImageLibraryRefresh] = useState(0)
  const [imageLibraryStatus, setImageLibraryStatus] = useState<{ sceneId: string; message: string; failed: boolean } | null>(null)
  const imageLibraryAttempts = useRef(new Set<string>())
  const imageLibraryJob = useRef<{ sceneId: string; controller: AbortController } | null>(null)
  useEffect(() => () => {
    const job = imageLibraryJob.current
    if (job) { job.controller.abort(); imageLibraryAttempts.current.delete(job.sceneId) }
    imageLibraryJob.current = null
  }, [])
  const syncImageItems = async (sceneId: string, ids: string[]) => {
    const previous = imageLibraryJob.current
    if (previous?.sceneId === sceneId) return
    if (previous) { previous.controller.abort(); imageLibraryAttempts.current.delete(previous.sceneId) }
    const job = { sceneId, controller: new AbortController() }
    imageLibraryJob.current = job
    setImageLibraryStatus({ sceneId, message: '工程已保存，正在将拆解物件加入我的素材…', failed: false })
    try {
      const { installSavedImageImportItems } = await import('../../platform/browser/content/image-import-library')
      const result = await installSavedImageImportItems(sceneId, ids, job.controller.signal)
      if (job.controller.signal.aborted || imageLibraryJob.current !== job) return
      setImageLibraryRefresh(value => value + 1)
      setImageLibraryStatus({ sceneId, message: `拆解物件已保存到我的素材，新增${result.savedCount}项，已有${result.existingCount}项。`, failed: false })
    } catch (error) {
      if (job.controller.signal.aborted || imageLibraryJob.current !== job) return
      setImageLibraryStatus({ sceneId, message: `工程已保存，素材入库待重试。${error instanceof Error ? error.message : String(error)}`, failed: true })
    } finally { if (imageLibraryJob.current === job) imageLibraryJob.current = null }
  }
  useEffect(() => {
    if (completeProject && state.status === 'saved') rememberLocalProjects()
    const document = completeProject?.document
    if (!document || state.status !== 'saved' || document.presetSnapshot.presetId !== 'image-import-manual' || imageLibraryAttempts.current.has(document.sceneId)) return
    imageLibraryAttempts.current.add(document.sceneId)
    void syncImageItems(document.sceneId, Object.keys(document.props))
  }, [completeProject?.document.sceneId, state.status])

  const [preparation, setPreparation] = useState<{ abort: AbortController; description: string; progress: ContentLoadProgress | null; cancelling: boolean } | null>(null)
  const cancelPreparation = () => { controller.current?.abort(); setPreparation(current => current ? { ...current, cancelling: true } : current) }
  const [sidebar, setSidebar] = useState<'scene' | 'generate' | 'building' | 'library' | 'outdoor' | 'visual' | 'ai' | 'history'>(() => startInBuilding ? 'building' : 'scene'), [historyRefresh, setHistoryRefresh] = useState(0)
  const [aiPanelOpened, setAiPanelOpened] = useState(false)
  const [libraryCollectionsOpen, setLibraryCollectionsOpen] = useState(false)
  const [libraryDressingOpen, setLibraryDressingOpen] = useState(false)
  const [samplesOpened, setSamplesOpened] = useState(false)
  const [generationTab, setGenerationTab] = useState<GenerationTask>('interior')
  const [generationDialogOpen, setGenerationDialogOpen] = useState(false)
  const [finishedDrawing, setFinishedDrawing] = useState<object>()
  const drawingSkipButton = useRef<HTMLButtonElement>(null)
  const finishDrawing = useCallback((token: object) => {
    if (document.activeElement === drawingSkipButton.current) {
      const stage = drawingSkipButton.current?.parentElement
      const viewport = stage?.querySelector<HTMLElement>('.asset-viewport') ?? stage
      viewport?.focus({ preventScroll: true })
    }
    setFinishedDrawing(token)
  }, [])
  const [generationSettingsOpen, setGenerationSettingsOpen] = useState(false)
  const [generationBounds, setGenerationBounds] = useState<BoundsMm | null>(null)
  const [generationPick, setGenerationPick] = useState<{ first?: PointMm; cursor?: PointMm } | null>(null)
  const [terrainGuide, setTerrainGuide] = useState<TerrainGuide>()
  const [terrainGuidePick, setTerrainGuidePick] = useState<{ mode: TerrainGuideTool; points: PointMm[]; cursor: PointMm | null }>()
  const generationFloor = completeProject?.document.mapMode === 'scene' ? completeProject.document.floors[activeFloorId] : undefined
  const generationTask = allGenerationTasks.find(task => task.id === generationTab)!
  const generationSize = generationFloor && generationTab !== 'regional' && generationTab !== 'reference' && generationTab !== 'exploration'
    ? generationBounds ?? (generationTab === 'natural' && emptyDrawingFloor && isTerrainGenerationSize(generationFloor.boundsMm)
      ? generationFloor.boundsMm : {
        ...generationFloor.boundsMm,
        width: Math.min(generationFloor.boundsMm.width, generationTask.size[0]),
        height: Math.min(generationFloor.boundsMm.height, generationTask.size[1]),
      }) : undefined
  const beginCanvasDrawing = () => { setMessage(null); setGenerationDialogOpen(false); enterCanvas() }
  useEffect(() => {
    setGenerationBounds(null); setGenerationPick(null); setTerrainGuide(undefined); setTerrainGuidePick(undefined); setGenerationDialogOpen(false)
  }, [completeProject?.document.sceneId, activeFloorId])
  const guideInScope = generationSize && terrainGuide ? offsetTerrainGuide(terrainGuide, { x: -generationSize.x, y: -generationSize.y }) : undefined
  const canvasGenerationTarget = (width: number, height: number): CanvasGenerationTarget | undefined => generationFloor ? {
    floorId: activeFloorId, layerId: currentLayerId, boundsMm: {
      x: generationSize?.x ?? generationFloor.boundsMm.x, y: generationSize?.y ?? generationFloor.boundsMm.y, width, height,
    },
  } : undefined
  const [outdoorTab, setOutdoorTab] = useState<'draw' | 'edit' | 'dress' | 'regenerate'>('draw')
  const [appearanceOpen, setAppearanceOpen] = useState(false), [prefabToolsOpen, setPrefabToolsOpen] = useState(false)
  const [restore, setRestore] = useState<RestorePreview | null>(null)
  const [restoreConfirmed, setRestoreConfirmed] = useState(false)
  const restoreRef = useRef<RestorePreview | null>(null)
  restoreRef.current = restore
  const [structureRestore, setStructureRestore] = useState<StructureRestorePreview | null>(null)
  const structureRestoreRef = useRef<StructureRestorePreview | null>(null)
  structureRestoreRef.current = structureRestore
  const [enhancementTarget, setEnhancementTarget] = useState<(SceneAssetTarget & { localPaint?: true }) | null>(null)
  const assetEditorDraft = useRef(false)
  const [assetEditorResume, setAssetEditorResume] = useState(0)
  const onAssetEditorDraft = useCallback((dirty: boolean) => { assetEditorDraft.current = dirty }, [])
  const guardAssetEditorDeparture = () => {
    if (!assetEditorDraft.current) return true
    setMessage('素材编辑还有未采用的图像草稿，请返回编辑页继续，或明确丢弃后再离开。')
    setAssetEditorResume(value => value + 1)
    return false
  }

  const [structure, setStructure] = useState<StructurePreview | null>(null), [audience, setAudience] = useState<'gm' | 'player'>('gm'), [groundView, setGroundView] = useState(false)
  const hasStructure = !!structure
  const [candidateDetails, setCandidateDetails] = useState<{ panel: typeof import('./CompositionChangesPanel')['default'] } | { error: string }>()
  const CandidateDetails = candidateDetails && 'panel' in candidateDetails ? candidateDetails.panel : null
  useEffect(() => {
    if (!hasStructure || CandidateDetails) return
    let current = true
    void loadCandidateDetails().then(({ default: panel }) => {
      if (current) setCandidateDetails({ panel })
    }, () => {
      if (current) setCandidateDetails({ error: '候选详情加载失败。请取消候选，检查网络后刷新页面。' })
    })
    return () => { current = false }
  }, [hasStructure, CandidateDetails])
  const starterIndex = useStarterCatalog(completeProject?.document.presetSnapshot.starterPalette === 'standard-v1' && audience === 'gm',
    active && (sidebar === 'library' || sidebar === 'outdoor' || sidebar === 'visual' || detailMode === 'building' || selectionSession.getSnapshot().length > 0))
  const starter = starterIndex.catalog
  const toolScene = useMemo(() => completeProject && (starter?.toolChoices(completeProject.document) ?? completeProject.document), [starter, completeProject])
  const structureRef = useRef<StructurePreview | null>(null)
  structureRef.current = structure
  const [sketch, setSketch] = useState<BuildingSketch | RoomExtensionDraft | null>(null)
  const extension = sketch?.kind === 'extension' ? sketch : null
  const [openingTool, setOpeningTool] = useState<OpeningTool | null>(null)
  const [lightCanvasTool, setLightCanvasTool] = useState<CanvasWorldTool | null>(null)
  const [outdoorSketch, setOutdoorSketch] = useState<OutdoorSketch | null>(null)
  const [sightSketch, setSightSketch] = useState<{ id: string; points: PointMm[]; cursor: PointMm | null } | null>(null)
  const [pipePortTool, setPipePortTool] = useState<{ id: string; port: PipePort } | null>(null)
  const [scatterClearing, setScatterClearing] = useState<{ id: string; reason: 'manual' | 'entrance'; points: PointMm[]; cursor: PointMm | null } | null>(null)
  const [sightView, setSightView] = useState<{ sceneId: string; floorId: string; origin: PointMm | null } | null>(null)
  const activeSight = sightView?.sceneId === completeProject?.document.sceneId && sightView?.floorId === activeFloorId ? sightView : null
  const [roadSettings, setRoadSettings] = useState<RoadDrawingSettings | null>(null)
  const [roadStrokeSettings, setRoadStrokeSettings] = useState<RoadStrokeSettings | null>(null)
  const [elevationSession, setElevationSession] = useState<{ document: SceneDocument; checkpoint: number; ids: string[]; state: TerrainElevationToolState } | null>(null)
  const elevationEpoch = useRef(0)
  const [sculptSession, setSculptSession] = useState<{ document: SceneDocument; checkpoint: number; ids: string[]; operationId: string; state: TerrainSculptToolState } | null>(null)
  const sculptEpoch = useRef(0)
  const [roadStart, setRoadStart] = useState<{ id: string; document: SceneDocument; checkpoint: number; start: RoadDoorStart } | null>(null)
  const [atmosphereBypass, setAtmosphereBypass] = useState(false)
  const [boundaryEditor, setBoundaryEditor] = useState<VisualBoundaryEditor | null>(null)
  const [outdoorBoundaryEditor, setOutdoorBoundaryEditor] = useState<(VisualBoundaryEditor & { owner: 'outdoorForm' | 'outdoorInspector' | 'terrainContourForm' }) | null>(null)
  const editOutdoorFormBoundary = useCallback((editor: VisualBoundaryEditor | null) => setOutdoorBoundaryEditor(current =>
    editor ? { ...editor, owner: 'outdoorForm' } : current?.owner === 'outdoorForm' ? null : current), [])
  const editOutdoorInspectorBoundary = useCallback((editor: VisualBoundaryEditor | null) => setOutdoorBoundaryEditor(current =>
    editor ? { ...editor, owner: 'outdoorInspector' } : current?.owner === 'outdoorInspector' ? null : current), [])
  const editTerrainContour = useCallback((editor: VisualBoundaryEditor | null) => setOutdoorBoundaryEditor(current =>
    editor ? { ...editor, owner: 'terrainContourForm' } : current?.owner === 'terrainContourForm' ? null : current), [])
  const [newScene, setNewScene] = useState(false), [visualNewScene, setVisualNewScene] = useState(false)
  const [prefabPlacement, setPrefabPlacement] = useState<{ definitionId: string; room?: { id: string; anchorMm: PointMm }; catalog?: EditableProject; checkpoint: number } | null>(null)
  const [templatePlacement, setTemplatePlacement] = useState<{ entry: SceneTemplateEntry; sketch: SceneTemplateSketch; placement: SceneTemplatePlacement; repeat: boolean; follow: boolean; checkpoint: number } | null>(null)
  const [creatingStage, setCreatingStage] = useState<'preparing' | 'saving' | null>(null)
  const creatingStageRef = useRef<'preparing' | 'saving' | null>(null)
  const [placement, setPlacement] = useState<{ prop: Prop; automatic: boolean; checkpoint: number; catalog?: EditableProject } | null>(null)
  const roomAtDrop = useMemo(() => completeProject && activeFloorId && audience === 'gm'
    ? createFurnitureRoomQuery(completeProject.document, activeFloorId, hiddenIds) : undefined, [completeProject?.document, activeFloorId, audience, hiddenIds])
  const placementDrop = useMemo(() => placement && completeProject && roomAtDrop
    ? furnitureDrop((placement.catalog ?? completeProject).document, placement.prop, placement.prop.positionMm, placement.automatic, roomAtDrop, scopedHiddenIds)
    : null, [placement, completeProject?.document, roomAtDrop, scopedHiddenIds])
  const [fillCopy, setFillCopy] = useState<{ sourceId: string; count: number; allowOverlap: boolean; checkpoint: number } | null>(null)
  const [placementReady, setPlacementReady] = useState(false)
  const placedPreview = generationPreview ? placedGenerations.get(generationPreview) : terrainPreview ? terrain.placementFor(terrainPreview) : undefined
  const hasReview = !!structure || !!restore || !!structureRestore || reviewIds.size > 0 || !!terrainLocalPreview
  const detailBeforeReview = useRef(detailMode)
  useEffect(() => {
    if (hasReview && audience === 'gm') {
      detailBeforeReview.current = detailMode
      setCatalogDetailOpen(false)
      setDetailMode('review')
      setPanelRequest(current => ({ id: 'inspector', sequence: (current?.sequence ?? 0) + 1,
        ...(placedPreview ? { action: 'close', narrowOnly: true } : {}) }))
    } else {
      setDetailMode(current => current === 'review' ? detailBeforeReview.current === 'review' ? 'selection' : detailBeforeReview.current : current)
    }
  }, [hasReview, audience, placedPreview])
  const aiCriticalRef = useRef(aiCritical)
  aiCriticalRef.current = aiCritical
  const aiShown = !!aiPreview && showAiDraft && audience === 'gm'
  useEffect(() => { setAiPreview(null); setShowAiDraft(false) }, [completeProject?.document.sceneId, sessionGeneration])
  useEffect(() => { setEnhancementTarget(null) }, [completeProject?.document.sceneId, sessionGeneration])
  const previewRef = useRef(false)
  previewRef.current = !!structure || !!restore || !!structureRestore
  const editingBlocked = localGenerationBusy || !!localGenerationPreview || domainGenerationBlocked || regionalBusy || !!regionalPreview || !!structure || !!restore || !!structureRestore || terrainOperations.summary().blocking || aiShown || aiCritical
  const placingRef = useRef(false)
  placingRef.current = !!placement || !!fillCopy
  const file = useRef<HTMLInputElement>(null), controller = useRef<AbortController | null>(null), shell = useRef<HTMLDivElement>(null), dialog = useRef<HTMLDivElement>(null)
  const backupController = useRef<AbortController | null>(null)
  const modalOrigin = useRef<HTMLElement | null>(null)
  const actionPending = useRef(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const transient = (exceptOperation?: GenerationOperation, exceptTerrain?: TerrainOperation): WorkspaceTransient => {
    const generation = domainOperations.summary(exceptOperation)
    return { busy: busy || generation.busy || terrainOperations.summary(exceptTerrain).busy || regionalBusy || actionPending.current || catalogPending.current || aiCritical, preparing: !!controller.current && creatingStageRef.current !== 'saving',
      newScene, candidate: !!candidate, terrainPreview: generation.blocking || terrainBlocking(exceptTerrain) || !!regionalPreviewRef.current || regionalDraft, placement: !!placement || !!fillCopy, prefabPlacement: !!prefabPlacement, sketch: !!sketch,
      outdoorSketch: !!outdoorSketch || !!openingTool || !!sightSketch || !!pipePortTool || !!scatterClearing, restore: !!restore, structureRestore: !!structureRestore, structure: !!structure, aiPreview: aiShown, imageImport: imageImportDraftRef.current !== null, ...formDrafts }
  }
  const transientRef = useRef(transient)
  transientRef.current = transient
  const generationTransitionReason = (operation: GenerationOperation) => workspaceTransitionReason(transientRef.current(operation))
  const terrainTransitionReason = (operation: TerrainOperation) => workspaceTransitionReason(transientRef.current(undefined, operation))
  const guard = (completing?: WorkspaceDraft | readonly WorkspaceDraft[]) => {
    const reason = workspaceTransitionReason(transientRef.current(), completing)
    if (reason) { setMessage(reason); return false }
    return true
  }
  const openLocalPaint = (target: SceneAssetTarget) => {
    if (!guardAssetEditorDeparture() || !guard()) return
    setEnhancementTarget({ ...target, localPaint: true })
    setAssetEditorResume(value => value + 1)
  }
  const hasDraft = imageImportDraft !== null || regionalDraft || terrainEditDraft || !!placement || !!fillCopy || !!prefabPlacement || !!sketch || !!outdoorSketch || !!openingTool || !!sightSketch || !!pipePortTool || !!scatterClearing || Object.values(formDrafts).some(Boolean)
  const editDisabled = busy || catalogBusy || editingBlocked || hasDraft
  const markFormDraft = (key: keyof typeof formDrafts) => setFormDrafts(current => current[key] ? current : { ...current, [key]: true })
  const finishFormDraft = (key: keyof typeof formDrafts, reset = false) => {
    if ((key === 'appearanceForm' && inspectorDraftMode.current === 'layer')
      || (key === 'outdoorForm' && inspectorDraftMode.current === 'outdoorAggregate')) inspectorDraftMode.current = null
    setFormDrafts(current => ({ ...current, [key]: false }))
    if (reset) setFormReset(current => ({ ...current, [key]: current[key] + 1 }))
  }
  const closeArtComparison = () => { setArtStyleComparison(null); setPaintedArtStyleA(undefined) }
  const cancelArtStyle = () => { setArtStyleDraft(null); setPaintedArtStyle(undefined); closeArtComparison(); finishFormDraft('artStyleForm') }
  const toolDisabled = (completing: readonly WorkspaceDraft[]) => !!workspaceTransitionReason(transient(), completing)
  const sessionActions = useRef<WorkspaceController | null>(null)
  const action = async (run: () => Promise<void>, failureSource = '工程操作', progressMessage = '正在处理完整工程…') => {
    if (actionPending.current) return
    actionPending.current = true
    if (!candidate && !newScene && !document.activeElement?.closest('[role="dialog"]')) modalOrigin.current = document.activeElement as HTMLElement | null
    setBusyMessage(progressMessage); setBusy(true); setMessage(null)
    try { await run() } catch (error) {
      const scene = compositionWorkspace.getState().project?.document
      if (scene) error = historyPreviewError(error, scene)
      if (error instanceof Error && error.name === 'AbortError') setMessage('准备已取消，当前工程和本地存档未改变。')
      else setMessage(`${failureSource}：${error instanceof Error ? error.message : String(error)}`)
    }
    finally { actionPending.current = false; setBusy(false) }
  }
  useEffect(() => {
    if (!active) { closeViewOptions(); return }
    const closeOutside = (event: PointerEvent) => {
      const options = viewOptions.current
      if (options?.open && event.target instanceof Node && !options.contains(event.target)) options.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [active])
  const applyEditHistory = (direction: 'undo' | 'redo') => {
    const checkpoint = compositionWorkspace.checkpoint()
    compositionWorkspace[direction]()
    const changed = compositionWorkspace.checkpoint() !== checkpoint
    showTransientMessage(changed ? direction === 'undo' ? '已撤销上一次编辑。' : '已重做上一次编辑。'
      : direction === 'undo' ? '当前没有可撤销的编辑。' : '当前没有可重做的编辑。')
  }
  useEffect(() => {
    void ready().catch(error => setMessage(String(error)))
    const cancelBackup = () => backupController.current?.abort()
    window.addEventListener('pagehide', cancelBackup)
    return () => { window.removeEventListener('pagehide', cancelBackup); cancelBackup(); controller.current?.abort() }
  }, [])
  useEffect(() => {
    onController?.({ leave: () => sessionActions.current!.leave(), request: request => sessionActions.current!.request(request) })
    return () => onController?.(null)
  }, [onController])
  useEffect(() => {
    onSession?.(completeProject ? { sceneId: completeProject.document.sceneId, title: completeProject.document.title,
      revision: completeProject.document.revision, status: state.status } : null)
  }, [onSession, completeProject, state.status])
  useEffect(() => {
    // Remembering the selection is optional; IndexedDB owns the complete project.
    try { if (project) localStorage.setItem('sceneweave.mainSceneId', project.document.sceneId) } catch { /* The recent list still permits reopening. */ }
    setSelected(null)
    setDetailMode('selection'); setCatalogDetailOpen(false); setInspectedLayerId('')
    inspectorDraftMode.current = null
    setFormDrafts(initialFormDrafts())
    setArtStyleDraft(null); setPaintedArtStyle(undefined); closeArtComparison(); setArtStyleDivider(INITIAL_ART_STYLE_DIVIDER)
    sculptEpoch.current++; setSculptSession(null); setRoadStart(null); setPartitionView(undefined); setAtmosphereBypass(false)
    elevationEpoch.current++; setElevationSession(null); setOpeningTool(null); setStructure(null); setRestore(null); setStructureRestore(null); setSketch(null); setOutdoorSketch(null); setPrefabPlacement(null); setTemplatePlacement(null); setAudience('gm'); setMemberMode(false); setHiddenLayerIds(new Set()); setSoloLayerId(null); setCurrentOnly(false); setChosenFloorId(''); setLayerMoveRequest(0); setCurrentLayerId(Object.keys(completeProject?.document.userLayers ?? {})[0] ?? '')
  }, [project?.document.sceneId, sessionGeneration])
  useEffect(() => {
    if (artStyleDraft && artStyleDraft.base !== completeProject) {
      setArtStyleDraft(null)
      finishFormDraft('artStyleForm')
    }
    if (artStyleComparison && (artStyleComparison.base !== completeProject || audience !== 'gm')) closeArtComparison()
  }, [completeProject, artStyleDraft, artStyleComparison, audience])
  useEffect(() => { if (structureRef.current) compositionWorkspace.cancelPreview(structureRef.current.prepared); setStructure(null) }, [project?.document.sceneId, project?.document.revision])
  useEffect(() => { if (restoreRef.current) compositionWorkspace.cancelRestore(restoreRef.current); setRestore(null) }, [project?.document.sceneId, project?.document.revision])
  useEffect(() => { setRestoreConfirmed(false) }, [restore])
  useEffect(() => { if (structureRestoreRef.current) compositionWorkspace.cancelStructureRestore(structureRestoreRef.current); setStructureRestore(null) }, [project?.document.sceneId, project?.document.revision])
  useEffect(() => { setOpeningTool(null); setPlacement(null); setFillCopy(null); setMenu(null); setSketch(null); setOutdoorSketch(null); setSightSketch(null); setPipePortTool(null); setScatterClearing(null); if (project) selectionSession.set(normalizeSelection(project.document, selectionSession.getSnapshot(), true).filter(id => !scopedHiddenIds.has(id))) }, [project, audience, scopedHiddenIds])
  useEffect(() => {
    if (import.meta.env.DEV) Reflect.set(window, '__sceneweaveOutdoorDev', { workspace: compositionWorkspace, repository })
    const unload = (event: BeforeUnloadEvent) => { if (workspaceTransitionReason(transientRef.current()) || !['empty', 'saved'].includes(compositionWorkspace.getState().status)) { event.preventDefault(); event.returnValue = '' } }
    const key = (event: KeyboardEvent) => {
      if (!activeRef.current) return
      if (event.isComposing || event.keyCode === 229) return
      // Submitting a form disables its focused button. The native dialog still
      // owns Escape when focus temporarily falls back to the document body.
      if (document.querySelector('dialog.generation-dialog[open], dialog.resource-download-dialog[open]')) return
      // Canvas Escape prevents its browser default before this candidate-level handler.
      // Menus, drawers and temporary details stop propagation when they own the event.
      if (event.key === 'Escape' && shell.current?.querySelector('[data-catalog-detail-open="true"]')) return
      if (actionPending.current || aiCriticalRef.current) return
      const generationOperation = domainOperations.active()
      if (generationOperation && generationOperation.phase !== 'draft') {
        const operation = generationOperation.domain
        if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) { event.preventDefault(); cancelDomain(operation, generationOperation.phase !== 'preparing', operation === 'mixed') }
        if ((event.metaKey || event.ctrlKey) && ['z', 'y', 's'].includes(event.key.toLowerCase()) && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) {
          event.preventDefault()
          setMessage(operation === 'local' ? '请先采用或取消局部重生成候选。' : `请先保存或取消${{ interior: '室内布局', forest: '森林与营地', volcano: '火山', mixed: '混合场景' }[operation]}候选。`)
        }
        return
      }
      const terrainState = terrainOperations.getSnapshot()
      if (terrainState.edit.phase !== 'idle') {
        if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) { event.preventDefault(); cancelTerrainEditing() }
        if ((event.metaKey || event.ctrlKey) && ['z', 'y', 's'].includes(event.key.toLowerCase()) && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) { event.preventDefault(); setMessage('请先采用或取消当前地形修改。') }
        return
      }
      if (terrainState.generation.phase === 'preparing' || terrainState.generation.phase === 'review') {
        if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) { event.preventDefault(); cancelTerrain(); setMessage('已取消地形生成，当前工程和本地存档未改变。') }
        return
      }
      if (regionalAbort.current || regionalPreviewRef.current) {
        if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) { event.preventDefault(); cancelRegional(); setMessage('已取消区域生成，当前工程和本地存档未改变。') }
        return
      }
      if (terrainState.refresh.phase === 'preparing' || terrainState.refresh.phase === 'review') {
        if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) { event.preventDefault(); cancelTerrainLocal() }
        return
      }
      if (previewRef.current) {
        if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) {
          event.preventDefault()
          if (structureRef.current) cancelStructurePreview(false)
          if (restoreRef.current || structureRestoreRef.current) setMessage('已取消历史恢复预览，工程未修改。')
          if (restoreRef.current) compositionWorkspace.cancelRestore(restoreRef.current)
          if (structureRestoreRef.current) compositionWorkspace.cancelStructureRestore(structureRestoreRef.current)
          setRestore(null); setStructureRestore(null)
        }
        return
      }
      if ((event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]') || event.isComposing || document.querySelector('[role="dialog"],[role="menu"]')) return
      if (event.key === 'Escape' && transientRef.current().outdoorSketch && !transientRef.current().outdoorForm) { event.preventDefault(); setOpeningTool(null); setOutdoorSketch(null); setSightSketch(null); setPipePortTool(null); setScatterClearing(null); return }
      if (event.key === 'Escape' && placingRef.current) { event.preventDefault(); setPlacement(null); setFillCopy(null); return }
      if (event.key === 'Escape' && transientRef.current().prefabPlacement) { event.preventDefault(); setPrefabPlacement(null); finishFormDraft('prefabForm', true); return }
      if ((event.metaKey || event.ctrlKey) && ['z', 'y', 's'].includes(event.key.toLowerCase())) {
        event.preventDefault()
        if (workspaceTransitionReason(transientRef.current())) { setMessage(workspaceTransitionReason(transientRef.current())); return }
        try {
          if (event.key.toLowerCase() === 's') void action(() => compositionWorkspace.flush())
          else if (event.key.toLowerCase() === 'y' || event.shiftKey) applyEditHistory('redo')
          else applyEditHistory('undo')
        } catch (error) { setMessage(String(error)) }
      }
    }
    window.addEventListener('beforeunload', unload); window.addEventListener('keydown', key)
    return () => { if (structureRef.current) compositionWorkspace.cancelPreview(structureRef.current.prepared); if (restoreRef.current) compositionWorkspace.cancelRestore(restoreRef.current); if (structureRestoreRef.current) compositionWorkspace.cancelStructureRestore(structureRestoreRef.current); window.removeEventListener('beforeunload', unload); window.removeEventListener('keydown', key) }
  }, [])
  useEffect(() => {
    if (!active || !candidate && !newScene && !preparation) return
    const prior = modalOrigin.current, background = shell.current
    if (background) background.inert = true
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        if (preparation) { event.preventDefault(); cancelPreparation() }
        else if (newScene && creatingStageRef.current === 'preparing') { controller.current?.abort(); setNewScene(false) }
        else if (!busy) { setCandidate(null); setNewScene(false) }
      }
      if (event.key === 'Tab') {
        const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href]') ?? [])
        if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus() }
        if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
      }
    }
    window.addEventListener('keydown', key)
    return () => { if (background) background.inert = false; window.removeEventListener('keydown', key); requestAnimationFrame(() => { if (prior?.isConnected) prior.focus() }) }
  }, [candidate, newScene, busy, active, !!preparation])
  const prepare = (factory: (signal: AbortSignal, progress?: LoadProgress) => Promise<EditableProject>, description: string, imageDraftToken?: string): boolean => {
    if (imageDraftToken !== undefined && !imageImportDraftMatches(imageImportDraftRef.current, imageDraftToken)) { setMessage('图片草稿已变化，请返回图片工具重新预览。'); return false }
    if (actionPending.current || !guard(imageDraftToken === undefined ? undefined : 'imageImport')) return false
    const abort = new AbortController(); controller.current = abort
    setPreparation({ abort, description, progress: null, cancelling: false })
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint()
      try {
        // Paint the cancellable preparation dialog before starting synchronous metadata work.
        await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
        abort.signal.throwIfAborted()
        const prepared = await factory(abort.signal, progress => setPreparation(current => current?.abort === abort && !abort.signal.aborted ? { ...current, progress } : current))
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        setCandidate({ project: prepared, checkpoint, description, ...(imageDraftToken === undefined ? {} : { imageDraftToken }) })
      } finally {
        if (controller.current === abort) controller.current = null
        setPreparation(current => current?.abort === abort ? null : current)
      }
    }, '准备打开工程')
    return true
  }
  const openReference = (sceneId: string, reload = false) => {
    if (!guardAssetEditorDeparture()) return
    if (!reload && sceneId === compositionWorkspace.getState().project?.document.sceneId) return
    if (!guard()) return
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint()
      await compositionWorkspace.flush(); compositionWorkspace.assertCheckpoint(checkpoint)
      const project = await repository.load(sceneId)
      if (!project) throw new Error('工程已不存在。')
      compositionWorkspace.assertCheckpoint(checkpoint)
      await compositionWorkspace.openPersisted(project, checkpoint)
      setSessionGeneration(value => value + 1); setAudience('gm'); setSelected(null)
      setMessage(reload ? '已重新载入本地工程，本次选区和撤销记录已重置。' : '已打开本地工程，可以继续编辑。')
    }, reload ? '重新打开工程' : '打开本地工程')
  }
  const openNewScene = () => {
    if (!guardAssetEditorDeparture()) return
    if (!guard()) return
    modalOrigin.current = document.activeElement as HTMLElement | null
    setMessage(null); setVisualNewScene(false); setNewScene(true)
  }
  const domainExecutor = (lease: DomainOperationLease, draw = false) => async (request: DomainExecutionRequest) => {
    if (!domainClient.current) {
      const { createDomainGenerationClient } = await import('../../platform/browser/generation/client')
      lease.assertCurrent()
      domainClient.current ??= createDomainGenerationClient()
    }
    return domainClient.current.execute(request, { signal: lease.signal, isCurrent: lease.isCurrent,
      onDrawing: draw ? drawing => lease.showDrawing(drawing, generationSize) : undefined,
      ...(domainSettings.mode === 'server' ? { server: { baseUrl: domainSettings.baseUrl, token: domainSettings.token } } : {}),
    })
  }
  const cancelDomain = (domain: GenerationOperation, reset = true, announce = false) => {
    const cancelled = domainOperations.cancel(domain, { reset })
    if (domain === 'mixed' && announce && cancelled) {
      const subject = cancelled.phase === 'preparing' ? '生成' : cancelled.phase === 'review' ? '候选' : '参数修改'
      setMessage(`已取消混合场景${subject}，当前工程未改变。`)
    }
  }
  const cancelInterior = (reset = true) => cancelDomain('interior', reset)
  const cancelForest = (reset = true) => cancelDomain('forest', reset)
  const cancelVolcano = (reset = true) => cancelDomain('volcano', reset)
  const cancelMixed = (reset = true, announce = false) => cancelDomain('mixed', reset, announce)
  const changeInterior = () => { domainOperations.change('interior') }
  const changeForest = () => { domainOperations.change('forest') }
  const changeVolcano = () => { domainOperations.change('volcano') }
  const changeMixed = () => { domainOperations.change('mixed') }
  const generateDomain = async <K extends GenerationOperation, I,>(domain: K, input: I, prepare: (owned: I, lease: DomainOperationLease) => Promise<GenerationOperationPreviewMap[K] | null>,
    target: 'canvas-or-new' | 'new-project' = 'canvas-or-new') => {
    if (busy || audience !== 'gm' || domainOperationView(domainOperations.getSnapshot()[domain]).busy) return
    const reason = generationTransitionReason(domain)
    if (reason) { domainOperations.reportError(domain, reason); return }
    const owned = captureJson(input)
    if (domain === 'mixed') setMessage(null)
    const draw = domain !== 'local' && target === 'canvas-or-new'
    const next = await domainOperations.run(domain, async lease => {
      if (draw) beginCanvasDrawing()
      const source = await prepare(owned, lease)
      if (!source || !('profile' in source)) return source
      try {
        if (draw) lease.showDrawing(sketchGeneratedFloor(source.project.document), generationSize)
        if (generationFloor && draw) {
          const { width, height } = Object.values(source.project.document.floors)[0].boundsMm
          const placed = await compositionWorkspace.previewCanvasGeneration(source, canvasGenerationTarget(width, height)!, { signal: lease.signal })
          placedGenerations.set(source, placed)
        }
        return source
      } catch (error) {
        compositionWorkspace.releaseCanvasGenerationSource(source)
        throw error
      }
    })
    if (!next && draw && domainOperations.getSnapshot()[domain].error && activeRef.current) setGenerationDialogOpen(true)
    if (next) {
      candidateSelection.set([]); setAudience('gm')
      if (target !== 'new-project') setGenerationDialogOpen(false)
      if (domain !== 'local' && !placedGenerations.has(next)) {
        setHiddenLayerIds(new Set()); setSoloLayerId(null); setCurrentOnly(false); setFitRequest(value => value + 1)
      }
    }
  }
  const publishGenerated = async (source: DomainPreviewMap[GenerationDomain], standalone: () => Promise<void>) => {
    const placed = placedGenerations.get(source)
    if (!placed) return standalone()
    await compositionWorkspace.adoptPreview(placed)
    releasePlacement(source)
    compositionWorkspace.releaseCanvasGenerationSource(source)
  }
  const revealAdoptedSelection = (ids: readonly string[]) => {
    setSoloLayerId(null)
    setCurrentOnly(false)
    selectionSession.set(ids)
  }
  const adoptDomain = async <K extends GenerationDomain,>(domain: K, apply: (preview: DomainPreviewMap[K]) => Promise<void>, success: string, failureSource: string, progressMessage: string) => {
    if (busy || aiCritical || domainOperationView(domainOperations.getSnapshot()[domain]).busy) return
    const source = domainOperationState[domain].preview
    const inCanvas = !!source && placedGenerations.has(source)
    const selected = candidateSelection.getSnapshot()
    await action(async () => {
      const adopted = await domainOperations.adopt(domain, async preview => { await ready(); await apply(preview) })
      if (adopted) {
        setGenerationDialogOpen(false); setCatalogDetailOpen(false); setDetailMode('selection')
        if (inCanvas) {
          revealAdoptedSelection(selected); setMessage('已加入当前画布，可选择编辑或一次撤销。')
        } else { setSelected(null); setSessionGeneration(value => value + 1); setMessage(success) }
      }
    }, failureSource, inCanvas ? '正在加入当前画布…' : progressMessage)
  }
  const prepareDomainIntent = async <K extends GenerationIntentDomain,>(intent: GenerationIntent<K> & { domain: K }, lease: DomainOperationLease) => {
    const [{ prepareGenerationIntent }, { browserGenerationContent }] = await Promise.all([
      import('../../application/workspace/generation-intent.js'),
      import('../../platform/browser/content/generation-intent.js'),
    ])
    lease.assertCurrent()
    return prepareGenerationIntent(intent, { runtime, content: browserGenerationContent, selectBudget: selectBrowserGenerationBudget, signal: lease.signal })
  }
  const generateInterior = (input: InteriorGenerationUiRequest) => generateDomain('interior', input, async (owned, lease) => {
    const request = await prepareDomainIntent({ domain: 'interior', request: owned }, lease)
    lease.assertCurrent()
    return compositionWorkspace.previewGeneration(request, { signal: lease.signal, epoch: lease.epoch, execute: domainExecutor(lease, true) })
  })
  const adoptInterior = () => adoptDomain('interior', preview => publishGenerated(preview, () => compositionWorkspace.adoptGeneration({ kind: 'new-project', domain: 'interior', preview })),
    '室内布局已完整保存并打开。首次建议的门和家具可继续修改、删除，不会自动补回。', '保存室内布局', '正在保存室内布局并准备打开…')
  const generateVolcano = (input: VolcanoGenerationUiRequest) => generateDomain('volcano', input, async (owned, lease) => {
    const request = await prepareDomainIntent({ domain: 'volcano', request: owned }, lease)
    lease.assertCurrent()
    return compositionWorkspace.previewGeneration(request, { signal: lease.signal, epoch: lease.epoch, execute: domainExecutor(lease, true) })
  })
  const adoptVolcano = () => adoptDomain('volcano', preview => publishGenerated(preview, () => compositionWorkspace.adoptGeneration({ kind: 'new-project', domain: 'volcano', preview })),
    '火山已完整保存并打开。地形、危险与通行策略可继续独立修改，不会自动补回。', '保存火山', '正在保存火山场景并准备打开…')
  const generateMixed = (input: MixedGenerationUiRequest) => generateDomain('mixed', input, async (owned, lease) => {
    const request = await prepareDomainIntent({ domain: 'mixed', request: owned }, lease)
    lease.assertCurrent()
    return compositionWorkspace.previewGeneration(request, { signal: lease.signal, epoch: lease.epoch, execute: domainExecutor(lease, true) })
  })
  const forestPreviewSource = useRef(new WeakMap<DomainPreviewMap['mixed'], StoredForestLoop>())
  const runForestCandidateLoop: RunForestLoop = async (input, observer, userSignal) => {
    const connection = parameterAiConnection
    let outcome: ForestLoopOutcome<DomainPreviewMap['mixed']> | null = null
    await generateDomain('mixed', input, async (command, lease) => {
      const signal = AbortSignal.any([userSignal, lease.signal])
      const current = () => { signal.throwIfAborted(); lease.assertCurrent() }
      const [{ forestLoopOutcome, newForestCheckpoint, runForestWorkflow }, { forestLoopStore }, { assertWorkflowBinding }, { forestLoopProjects }] = await Promise.all([
        import('../../platform/browser/ai/forest-loop'), import('../../platform/browser/ai/forest-loop-store'),
        import('../../shared/ai/workflows/catalog'), import('../../platform/browser/ai/forest-loop-project'),
      ])
      current()
      return forestLoopStore.exclusive(async () => {
        current()
        let stored = await forestLoopStore.active()
        current()
        if (command.kind === 'start') {
          if (!connection) throw new Error('请先连接AI后端。')
          if (stored) throw new Error('已有林中建筑断点，请先恢复本轮。')
          stored = await forestLoopStore.start(newForestCheckpoint(command.request), connection.client.baseUrl, signal)
        } else if (!stored || stored.checkpoint.state.runId !== command.runId || stored.revision !== command.revision) {
          throw new Error('林中建筑断点已变化，请重新读取后继续。')
        }
        if (command.kind !== 'review') assertWorkflowBinding(stored.workflow)
        current()
        const projects = forestLoopProjects(compositionWorkspace, { epoch: lease.epoch, execute: domainExecutor(lease) }, lease.assertCurrent)
        let selected: DomainPreviewMap['mixed'] | undefined
        try {
          const candidates = await projects.restore(forestLoopStore, stored.checkpoint.state, signal)
          current()
          if (command.kind === 'review') {
            outcome = forestLoopOutcome(stored.checkpoint, candidates)
            observer(outcome)
          } else {
            if (!connection || stored.endpoint !== connection.client.baseUrl) throw new Error('请重新连接本轮原 AI 后端。')
            outcome = await runForestWorkflow({ checkpoint: stored.checkpoint, workflow: stored.workflow, candidates, client: connection.client, signal,
              assertCurrent: lease.assertCurrent, onUpdate: observer, generate: projects.generate, repair: projects.repair,
              save: async (checkpoint, candidate) => {
                stored = await forestLoopStore.commit(stored!, checkpoint, candidate ? projects.fileFor(candidate.preview) : undefined, lease.signal)
              },
            })
          }
          lease.assertCurrent()
          const final = outcome.candidates.find(value => value.receipt.candidateId === outcome!.state.selectedCandidateId) ?? outcome.candidates.at(-1)
          if (!final) return null
          selected = final.preview
          forestPreviewSource.current.set(selected, stored)
          return selected
        } finally { projects.releaseExcept(selected) }
      })
    }, 'new-project')
    return outcome
  }
  const adoptMixed = () => adoptDomain('mixed', async preview => {
    const source = forestPreviewSource.current.get(preview)
    const adopt = () => publishGenerated(preview, () => compositionWorkspace.adoptGeneration({ kind: 'new-project', domain: 'mixed', preview }))
    if (!source) return adopt()
    const { forestLoopStore } = await import('../../platform/browser/ai/forest-loop-store')
    await forestLoopStore.exclusive(async () => {
      const latest = await forestLoopStore.active()
      if (latest?.checkpoint.state.runId !== source.checkpoint.state.runId || latest.revision !== source.revision) {
        throw new Error('林中建筑断点已变化，请从当前断点重新审阅候选后保存。')
      }
      await adopt()
    })
  }, '混合场景已完整保存并打开。首次建议的门、家具和接入路线可继续修改、删除，不会自动补回。', '保存混合场景', '正在保存混合场景并准备打开…')
  const generateForest = (input: ForestGenerationUiRequest) => generateDomain('forest', input, async (owned, lease) => {
    const request = await prepareDomainIntent({ domain: 'forest', request: owned }, lease)
    lease.assertCurrent()
    return compositionWorkspace.previewGeneration(request, { signal: lease.signal, epoch: lease.epoch, execute: domainExecutor(lease, true) })
  })
  const adoptForest = () => adoptDomain('forest', preview => publishGenerated(preview, () => compositionWorkspace.adoptGeneration({ kind: 'new-project', domain: 'forest', preview })),
    '森林与营地已完整保存并打开。道路与植被可继续修改、删除，不会自动补回。', '保存森林与营地', '正在保存森林与营地并准备打开…')
  const cancelTerrain = () => { terrainOperations.cancel('generation') }
  const generateBaseMap = async (intent: TerrainGenerationIntent) => {
    if (terrainBusy || busy || aiCritical || audience !== 'gm') return
    if (terrainOperations.getSnapshot().generation.preview) cancelTerrain()
    const reason = terrainTransitionReason('generation')
    if (reason) { terrainOperations.reportError('generation', reason); return }
    const preview = await terrain.prepareGeneration(intent, baseMapSettings, canvasGenerationTarget(intent.input.widthMm, intent.input.heightMm))
    if (!preview) return
    candidateSelection.set([]); setAudience('gm'); beginCanvasDrawing()
    if (!terrain.placementFor(preview)) {
      setHiddenLayerIds(new Set()); setSoloLayerId(null); setCurrentOnly(false); setFitRequest(value => value + 1)
    }
  }
  const generateTerrain = (input: TerrainGenerationRequest) => generateBaseMap({ kind: 'terrain', input })
  const generateComposition = (input: Omit<import('../../shared/terrain-generation/composition-presets').CompositionPresetInput, 'sceneId'>) => generateBaseMap({ kind: 'composition', input })
  const adoptTerrain = async () => {
    const { preview } = terrainOperations.getSnapshot().generation
    if (!preview || busy || terrainBusy || aiCritical) return
    const inCanvas = !!terrain.placementFor(preview), selected = candidateSelection.getSnapshot()
    await action(async () => {
      try { if (!await terrain.adoptGeneration(ready)) return }
      catch (error) { cancelTerrain(); setDetailMode('selection'); throw error }
      setGenerationDialogOpen(false); setCatalogDetailOpen(false); setDetailMode('selection')
      if (inCanvas) { revealAdoptedSelection(selected); setMessage('地形已加入当前画布，可选择编辑或一次撤销。') }
      else { setSelected(null); setSessionGeneration(value => value + 1); setMessage('地形工程已保存并打开，可继续移动树石和编辑轮廓。') }
    }, '采用地形方案')
  }
  const exportTerrain = async () => {
    const { preview } = terrainOperations.getSnapshot().generation
    if (!preview || busy || terrainBusy || aiCritical) return
    await action(async () => { download(new Blob([new Uint8Array(await exportProject(toBundle(terrain.placementFor(preview)?.project ?? preview.project), validation)).buffer], { type: 'application/zip' }), `terrain-${preview.input.kind}-${preview.input.seed}.sceneweave`) }, '导出地形候选')
  }
  const cancelTerrainEditing = () => { terrainOperations.cancel('edit') }
  const previewTerrainEditing = async (input: TerrainEditRequest) => {
    if (terrainEditBusy || busy || audience !== 'gm') return
    const reason = terrainTransitionReason('edit')
    if (reason) { terrainOperations.reportError('edit', reason); return }
    if (await terrain.prepareEdit(input)) setSelected(null)
  }
  const adoptTerrainEditing = async () => {
    if (terrainOperations.getSnapshot().edit.phase !== 'review' || busy) return
    await action(async () => {
      let adopted
      try { adopted = await terrain.adoptEdit(ready) }
      catch (failure) {
        terrainOperations.reportError('edit', `尚未采用，笔画仍保留；请重新预览。${failure instanceof Error ? failure.message : String(failure)}`)
        return
      }
      if (!adopted) return
      setSelected(null)
      try { await adopted.save; setMessage('已保护当前版本并采用局部地形修改；本地保存完成，可整笔撤销。') }
      catch (failure) { setMessage(`地形修改已采用，保存失败；当前成果仍可撤销。${failure instanceof Error ? failure.message : String(failure)}`) }
    }, '采用局部地形修改')
  }
  const cancelLocalGeneration = () => cancelDomain('local')
  const changeLocalGeneration = () => { domainOperations.change('local') }
  const previewLocalGeneration = (input: LocalGenerationRequest) => generateDomain('local', input, (owned, lease) =>
    compositionWorkspace.previewGeneration({ kind: 'current-project', input: owned }, { signal: lease.signal }))
  const adoptLocalGeneration = async () => {
    if (busy || aiCritical || domainOperations.getSnapshot().local.phase !== 'review') return
    await action(async () => {
      let saved: Promise<void> | undefined
      const adopted = await domainOperations.adopt('local', async preview => {
        await ready()
        const result = await compositionWorkspace.adoptGeneration({ kind: 'current-project', preview })
        saved = result.save
      })
      if (adopted && saved) {
        setSelected(null); setSessionGeneration(value => value + 1)
        try { await saved; setMessage('已保护当前版本并采用局部重生成；本地保存完成，可整笔撤销。') }
        catch (error) { setMessage(`局部重生成已采用，保存失败；当前成果仍可撤销。${error instanceof Error ? error.message : String(error)}`) }
      }
    }, '采用局部重生成')
  }
  const cancelTerrainLocal = () => { terrainOperations.cancel('refresh') }
  const previewTerrainLocal = async () => {
    if (terrainLocalBusy || busy || audience !== 'gm') return
    const reason = terrainTransitionReason('refresh')
    if (reason) { terrainOperations.reportError('refresh', reason); return }
    if (await terrain.prepareRefresh()) setSelected(null)
  }
  const adoptTerrainLocal = async () => {
    if (terrainOperations.getSnapshot().refresh.phase !== 'review' || busy) return
    await action(async () => {
      const adopted = await terrain.adoptRefresh()
      if (!adopted) return
      setSelected(null); setSessionGeneration(value => value + 1)
      try { await adopted.save; setMessage('已保护并采用局部地形联动；本地保存完成，可整笔撤销。') }
      catch (failure) { setMessage(`局部地形联动已采用，保存失败；当前成果仍可撤销。${failure instanceof Error ? failure.message : String(failure)}`) }
    }, '采用局部地形联动')
  }
  const cancelRegional = () => {
    regionalEpoch.current++; regionalAbort.current?.abort(); regionalAbort.current = null
    if (regionalPreviewRef.current) compositionWorkspace.cancelRegional(regionalPreviewRef.current)
    regionalPreviewRef.current = null; setRegionalPreview(null); setRegionalBusy(false); setRegionalError(null); setRegionalDraft(false); setRegionalReset(value => value + 1)
  }
  const receiveAiRegionalPreview = (next: RegionalPreview | null) => {
    const current = regionalPreviewRef.current
    if (current) compositionWorkspace.cancelRegional(current)
    regionalPreviewRef.current = next
    setRegionalPreview(next)
    setRegionalError(null)
    setRegionalBusy(false)
    if (next) {
      setRegionalDraft(false)
      setAudience('gm')
      setSidebar('scene')
      setSelected(null)
      setFitRequest(value => value + 1)
    }
  }
  useEffect(() => () => { regionalEpoch.current++; regionalAbort.current?.abort(); if (regionalPreviewRef.current) compositionWorkspace.cancelRegional(regionalPreviewRef.current) }, [])
  useEffect(() => { if (regionalPreviewRef.current && regionalPreviewRef.current.checkpoint !== compositionWorkspace.checkpoint()) cancelRegional() }, [completeProject?.document.sceneId, completeProject?.document.revision, sessionGeneration])
  const previewRegional = async (kind: 'create' | 'edit' | 'drillDown', input: RegionalCreateUiRequest | RegionalEditRequest | RegionalDrillDownUiRequest) => {
    if (regionalBusy || busy || audience !== 'gm') return
    const reason = workspaceTransitionReason({ ...transientRef.current(), terrainPreview: domainOperations.summary().blocking || terrainBlocking() })
    if (reason) { setRegionalError(reason); return }
    if (regionalPreviewRef.current) compositionWorkspace.cancelRegional(regionalPreviewRef.current)
    regionalPreviewRef.current = null; setRegionalPreview(null)
    const epoch = ++regionalEpoch.current, checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController()
    regionalAbort.current = abort; setRegionalBusy(true); setRegionalError(null)
    try {
      let next: RegionalPreview
      if (kind === 'create') {
        const { createRegionalBlankProject } = await import('../../platform/browser/content/regional-symbols')
        const base = await createRegionalBlankProject({}, abort.signal)
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        next = await compositionWorkspace.previewRegionalCreate(base, input as RegionalCreateUiRequest, { signal: abort.signal })
      } else if (kind === 'edit') next = await compositionWorkspace.previewRegionalEdit(input as RegionalEditRequest, { signal: abort.signal })
      else {
        const sceneBase = await createRefinedBlankProject('coast', { title: '区域下钻材质基线', widthMm: 24000, heightMm: 18000, preset: 'narrative', gridVisible: false, sceneId: runtime.ids.nextId() }, abort.signal)
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        next = await compositionWorkspace.previewRegionalDrillDown(sceneBase, input as RegionalDrillDownUiRequest, { signal: abort.signal })
      }
      if (epoch !== regionalEpoch.current || abort.signal.aborted || checkpoint !== compositionWorkspace.checkpoint()) { compositionWorkspace.cancelRegional(next); return }
      regionalPreviewRef.current = next; setRegionalPreview(next); setSelected(null); setAudience('gm'); setFitRequest(value => value + 1)
    } catch (error) { if (epoch === regionalEpoch.current && !abort.signal.aborted) setRegionalError(error instanceof Error ? error.message : String(error)) }
    finally { if (epoch === regionalEpoch.current) { regionalAbort.current = null; setRegionalBusy(false) } }
  }
  const adoptRegional = async () => {
    const next = regionalPreviewRef.current
    if (!next || busy || regionalBusy) return
    await action(async () => {
      const adopted = await compositionWorkspace.adoptRegional(next)
      regionalPreviewRef.current = null; setRegionalPreview(null); setRegionalDraft(false); setRegionalReset(value => value + 1); setSelected(null); setSessionGeneration(value => value + 1)
      try { await adopted.save; setMessage(next.kind === 'edit' ? '已保护并采用区域修改，本地保存完成。' : '独立地图已完整保存并打开。') }
      catch (error) { setMessage('区域修改已采用，本地保存失败；当前成果仍可撤销。' + (error instanceof Error ? error.message : String(error))) }
    }, '采用区域候选')
  }
  const compareRegional = async () => {
    const current = compositionWorkspace.getState().project, link = Object.values(getLegacyGeneration(current?.document ?? {})?.sourceLinks ?? {})[0]
    if (!current || !link || busy || regionalBusy) return
    await action(async () => {
      const checkpoint = compositionWorkspace.checkpoint(), bundle = await projectRepository.load(link.sourceSceneId)
      const parent = bundle ? await fromBundle(bundle, validation) : null
      const { compareRegionalSource } = await import('../../application/workspace/regional')
      const result = await compareRegionalSource(current, parent, { runtime, validation })
      compositionWorkspace.assertCheckpoint(checkpoint); setRegionalComparison(result)
    }, '比较区域来源')
  }
  const openVisualNewScene = () => { if (!guard()) return; openNewScene(); setVisualNewScene(true) }
  const requestImport = () => { if (guardAssetEditorDeparture() && guard()) file.current?.click() }
  const leave = async (): Promise<boolean> => {
    if (!guardAssetEditorDeparture()) return false
    if (!guard()) return false
    actionPending.current = true; setBusyMessage('正在保存当前编辑，完成后离开…'); setBusy(true)
    const checkpoint = compositionWorkspace.checkpoint()
    try {
      await compositionWorkspace.flush(); compositionWorkspace.assertCheckpoint(checkpoint)
      return true
    } catch (error) {
      setMessage(`暂不能离开：${error instanceof Error ? error.message : String(error)}。当前编辑与撤销已保留，可重试保存、下载当前工程或另存副本。`)
      return false
    } finally { actionPending.current = false; setBusy(false) }
  }
  const request = (requested: WorkspaceRequest) => {
    if (requested.type === 'new') openNewScene()
    else if (requested.type === 'generate') { if (guard()) { setAudience('gm'); openResources('generate') } }
    else if (requested.type === 'import') requestImport()
    else if (requested.type === 'image-import') { if (guard('imageImport')) { setAudience('gm'); openResources('scene'); setSceneMoreOpen(true); setImageImportRequest(value => value + 1) } }
    else if (requested.type === 'showcase') prepare((signal, progress) => createHomeShowcaseProject(requested.sample, signal, progress), homeShowcase.entries[requested.sample].description)
    else if (requested.type === 'open') openReference(requested.sceneId)
    else if (requested.type === 'open-project') {
      if (!guardAssetEditorDeparture()) return
      if (!requested.reload && requested.project.document.sceneId === compositionWorkspace.getState().project?.document.sceneId) return
      if (!guard()) return
      void action(async () => { const checkpoint = compositionWorkspace.checkpoint(); await compositionWorkspace.flush(); compositionWorkspace.assertCheckpoint(checkpoint); if (requested.saved !== false) await compositionWorkspace.openPersisted(requested.project, checkpoint); else await compositionWorkspace.adoptNew(requested.project, checkpoint); setSessionGeneration(value => value + 1); setAudience('gm'); setSelected(null) }, '打开工程')
    }
    else if (requested.type === 'reload') {
      const current = compositionWorkspace.getState().project
      if (current) openReference(current.document.sceneId, true)
    } else {
      const samples = {
        study: { create: createStudyProject, description: '原创室内建筑样板：书房与露台、厚墙与斜窗、墨绘原野材质及可拆分组合。' },
        island: { create: createIslandProject, description: '原创室外样板：双层岩岛、草岩浅水、高差台阶与可保留人工调整的散布。' },
        outpost: { create: createOutpostProject, description: '原创混合场景：36 × 28 m 海岸哨所，含建筑、地形、道路及布景。全部实体可继续编辑。' },
        calibration: { create: createCalibrationProject, description: 'B1 原创程序校样：重复木纹、透明书桌与椅子，用于验证素材和工程保存。' },
        graveyard: { create: createGraveyardProject, description: '原创墓地内容小样：20 × 16 m 苔石墓园，真实地面、步道、石棺墓碑和铁栏组合，可逐件编辑。' },
        volcano: { create: createVolcanoProject, description: '原创火山内容小样：20 × 16 m 灰烬熔脉，独立熔岩外观、危险区、岩台和坡道，可逐件编辑。' },
      }
      prepare(samples[requested.sample].create, samples[requested.sample].description)
    }
  }
  sessionActions.current = { leave, request }
  const createScene = (options: NewSceneOptions) => void action(async () => {
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort
    creatingStageRef.current = 'preparing'; setCreatingStage('preparing')
    const checkpoint = compositionWorkspace.checkpoint()
    try {
      await ready(); await compositionWorkspace.flush(); abort.signal.throwIfAborted()
      abort.signal.throwIfAborted()
      const { visualPalette = 'original', ...blankOptions } = options
      const blank = await (visualNewScene ? visualPalette === 'original'
        ? import('../../platform/browser/content/visual-samples').then(({ createVisualBlankProject }) => createVisualBlankProject(blankOptions, abort.signal))
        : createRefinedBlankProject(visualPalette, blankOptions, abort.signal)
        : createStarterProject(blankOptions, abort.signal))
      const prepared = await prepareCanvasGround(blank, abort.signal)
      await saveNewScene(prepared, checkpoint, abort.signal, () => {
        creatingStageRef.current = 'saving'; setCreatingStage('saving')
      })
      setNewScene(false); setSelected(null); setAudience('gm'); setSidebar('building')
    } finally { if (controller.current === abort) controller.current = null; creatingStageRef.current = null; setCreatingStage(null) }
  }, '创建空白场景')
  const cancelNewScene = () => {
    if (actionPending.current && creatingStageRef.current !== 'preparing') return
    if (creatingStageRef.current === 'preparing') controller.current?.abort()
    setNewScene(false)
  }
  useEffect(() => {
    if (completeProject && activeFloorId && chosenFloorId !== activeFloorId) setChosenFloorId(activeFloorId)
    if (completeProject && completeProject.document.userLayers[currentLayerId]?.floorId !== activeFloorId) setCurrentLayerId(Object.values(completeProject.document.userLayers).find(layer => layer.floorId === activeFloorId)?.id ?? '')
  }, [completeProject?.document, currentLayerId, activeFloorId, chosenFloorId])
  const takePlacementRoom = (kind: 'prop' | 'prefab') => {
    const target = placementRoom.current
    placementRoom.current = null
    if (!completeProject || target?.kind !== kind || target.sceneId !== completeProject.document.sceneId || target.selection !== selectionSession.getSnapshot()) return
    const scene = completeProject.document, room = scene.rooms[target.selection[0]]
    if (!room || room.floorId !== scene.userLayers[currentLayerId]?.floorId || scopedHiddenIds.has(room.id)) return
    const b = pointsBounds(roomPoints(scene, room))
    return { id: room.id, anchorMm: { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } }
  }
  const preparePlacement = (kind: 'prop' | 'prefab', definitionId: string, begin: (source: EditableProject, checkpoint: number) => void) => {
    if (!completeProject || audience !== 'gm' || !guard()) return
    const layer = completeProject.document.userLayers[currentLayerId]
    if (!layer || layer.editLocked || effectiveHiddenLayers.has(layer.id)) { setMessage('请先选择可见且未锁定的当前图层。'); return }
    const checkpoint = compositionWorkspace.checkpoint()
    if (completeProject.document[kind === 'prop' ? 'propDefinitions' : 'prefabDefinitions'][definitionId] || !starter) {
      try { begin(completeProject, checkpoint) } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
      return
    }
    void action(async () => {
      const abort = new AbortController()
      controller.current = abort
      try {
        const source = await starter.withItems(completeProject, [{ kind, definitionId }], abort.signal)
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        begin(source, checkpoint)
      } finally { if (controller.current === abort) controller.current = null }
    }, '准备放置素材', '正在读取所选素材…')
  }
  const choosePlacement = (definitionId: string, position?: PointMm) =>
    preparePlacement('prop', definitionId, (source, checkpoint) => {
      const scene = source.document, layer = scene.userLayers[currentLayerId], room = takePlacementRoom('prop'), support = position ? undefined : room
      const b = resolveFloorOutput(scene, layer.floorId).boundsMm
      const prop = createPlacedProp(scene, definitionId, position ?? support?.anchorMm ?? { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }, runtime,
        { layerId: currentLayerId, supportRef: { kind: 'floor', id: layer.floorId } })
      setPlacementReady(false); setPlacement({ prop, automatic: true, checkpoint, catalog: source === completeProject ? undefined : source }); inspect('selection'); enterCanvas(); setMessage(null)
    })
  const choosePrefab = (definitionId: string) =>
    preparePlacement('prefab', definitionId, (source, checkpoint) => {
      setPrefabPlacement({ definitionId, room: takePlacementRoom('prefab'), checkpoint, catalog: source === completeProject ? undefined : source })
      inspect('selection')
    })
  const placeAt = (positionMm: PointMm) => {
    if (!placement || !completeProject || !roomAtDrop || busy || editingBlocked || audience !== 'gm' || !placementReady) return
    void action(async () => {
      compositionWorkspace.assertCheckpoint(placement.checkpoint)
      const { prop, top } = furnitureDrop((placement.catalog ?? completeProject).document, placement.prop, positionMm, placement.automatic, roomAtDrop, scopedHiddenIds)
      const commands: SceneCommand[] = [{ type: 'addProp', id: prop.id, floorId: prop.floorId, definitionRef: prop.definitionRef!, positionMm: prop.positionMm,
        rotationDeg: prop.rotationDeg, supportRef: prop.supportRef, layerId: currentLayerId }]
      if (top) commands.push(bindPropTopSnap(top, prop.id, newId()))
      const prepared = placement.catalog
        ? await compositionWorkspace.previewCatalogCommands(placement.catalog, commands, { checkpoint: placement.checkpoint })
        : await compositionWorkspace.preview(commands)
      await submitManualPreview({ prepared, checkpoint: prepared.checkpoint, commands, document: prepared.document,
        description: '放置物件', selectionAfterAdopt: prop.id }, '放置物件')
      setPlacement(null)
    }, '放置物件')
  }
  const backup = (snapshotIds?: readonly string[], sceneId = completeProject?.document.sceneId) => {
    if (!completeProject || !sceneId) return
    void action(async () => {
      const abort = new AbortController()
      backupController.current = abort
      try { await fileController.backup({ project: completeProject, sceneId, snapshotIds }, setBackupAttempt, abort.signal) }
      finally { backupController.current = null }
    },
      '下载工程备份', snapshotIds ? '正在生成包含所选历史的工程备份…' : '正在生成完整工程备份…')
  }
  const commit = (run: () => void | Promise<void>) => { if (!guard()) return; void action(async () => { await run() }, '修改未应用') }
  const previewWithStarter = async (commands: CompositionCommand[], checkpoint: number) => {
    if (!completeProject || !starter) return compositionWorkspace.preview(commands)
    const abort = new AbortController()
    controller.current = abort
    try {
      const catalog = await starter.forCommands(completeProject, commands, abort.signal)
      abort.signal.throwIfAborted()
      compositionWorkspace.assertCheckpoint(checkpoint)
      const prepared = catalog === completeProject ? await compositionWorkspace.preview(commands)
        : await compositionWorkspace.previewCatalogCommands(catalog, commands, { checkpoint, signal: abort.signal })
      if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
      return prepared
    } finally { if (controller.current === abort) controller.current = null }
  }
  const finishStructureSelection = (candidate: StructurePreview) => {
    const id = candidate.selectionAfterAdopt
    if (id === undefined) return
    setSelected(id)
    if (candidate.commands.some(command => command.type === 'instantiatePrefab' && command.id === id)) setPrefabPlacement(null)
    if (candidate.resumeAutomaticRoad || candidate.commands.some(command =>
      (command.type === 'createRoom' || command.type === 'addOpening' || command.type === 'addRoomOpening'
        || command.type === 'createNote' || command.type === 'instantiatePrefab' || command.type === 'createTerrainArea'
        || command.type === 'createPath' || command.type === 'createTerrainConnection') && command.id === id)) inspect('selection')
  }
  const showEditResult = (changed: boolean, description: string) => {
    showTransientMessage(changed ? `已${description}（Ctrl+Z 可撤销）` : '没有需要应用的改动。')
  }
  const submitManualPreview = async (candidate: StructurePreview, shortDescription: string, options: ManualReviewOptions = {}) => {
    try {
      compositionWorkspace.assertCheckpoint(candidate.checkpoint)
      if (requiresExplicitEditReview({ ...candidate, source: 'manual', before: completeProject!.document, after: candidate.document,
        batchDeleteCount: options.batchDeleteCount, supportConflict: options.supportConflict })) {
        const next = { ...candidate, ...options.reviewDetails?.() }
        structureRef.current = next
        setStructure(next)
        return false
      }
      await compositionWorkspace.adoptPreview(candidate.prepared)
      finishStructureSelection(candidate)
      showEditResult(compositionWorkspace.checkpoint() !== candidate.checkpoint, shortDescription)
      return true
    } catch (error) { compositionWorkspace.cancelPreview(candidate.prepared); throw error }
  }
  const preview = (input: CompositionCommand[] | (() => CompositionCommand[]), description: string, scopeIds?: string[], form?: WorkspaceFormDraft) => {
    if (!project || !completeProject || audience !== 'gm') return
    const completingPrefab = Array.isArray(input) && input.length === 1 && input[0].type === 'instantiatePrefab' && input[0].definitionRef.id === prefabPlacement?.definitionId ? input[0] : undefined
    const completingSight = sightSketch && Array.isArray(input) && input.length === 1 && input[0].type === 'setPropSightOccluder' && input[0].id === sightSketch.id
    const completingPort = pipePortTool && Array.isArray(input) && input.length === 1 && input[0].type === 'setPropPipePorts' && input[0].id === pipePortTool.id
    if (!guard([...(completingPrefab ? ['prefabPlacement' as const] : []), ...(completingSight || completingPort ? ['outdoorSketch' as const] : []), ...(form ? [form] : [])])) return
    void action(async () => {
      const commands = typeof input === 'function' ? input() : input
      const checkpoint = completingPrefab && prefabPlacement ? prefabPlacement.checkpoint : compositionWorkspace.checkpoint()
      compositionWorkspace.assertCheckpoint(checkpoint)
      const prepared = completingPrefab && prefabPlacement?.catalog
        ? await compositionWorkspace.previewCatalogCommands(prefabPlacement.catalog, commands, { checkpoint }) : await previewWithStarter(commands, checkpoint)
      const before = completeProject.document, after = prepared.document
      let inlayReview: TerrainInlayReview[], privacyReview: BuildingPrivacyReview | undefined
      try {
        inlayReview = inspectTerrainInlayChanges(completeProject, prepared.project, commands)
        const maskCommands = commands.filter(command => command.type === 'upsertManualMask' || command.type === 'deleteManualMask')
        privacyReview = reviewBuildingPrivacy(before, after, prepared.project.appearance, maskCommands)
      } catch (error) { compositionWorkspace.cancelPreview(prepared); throw error }
      let kind: DirectEditKind = 'visual'
      let shortDescription = form === 'visualForm' ? '更新外观' : '应用修改'
      if (commands.some(command => command.type === 'instantiatePrefab')) shortDescription = '放置组合'
      else if (commands.some(command => command.type === 'setPropSightOccluder')) shortDescription = '更新遮挡线'
      else if (commands.some(command => command.type === 'setPropPipePorts')) shortDescription = '更新管口'
      else if (commands.some(command => command.type === 'setVisualEnvironment' || command.type === 'setFloorEnvironment')) shortDescription = '更新氛围'
      else if (commands.some(command => command.type === 'upsertPathCheck' || command.type === 'deletePathCheck')) kind = 'path-check'
      else if (commands.some(command => command.type === 'setSceneDisplay' || command.type === 'setSceneBackground')) kind = 'display'
      else if (scopeIds || commands.some(command => command.type === 'removeLayer')) kind = 'layer'
      await submitManualPreview({ prepared, checkpoint, commands, document: after, description, kind, scopeIds,
        privacyReview, inlayReview, selectionAfterAdopt: completingPrefab?.id }, shortDescription, {
        reviewDetails: () => {
          const visual = commands.filter(isVisualCommand)
          const visualImpact = inspectVisualChanges(before, after, visual)
          const waterCommands = commands.filter(isWaterCommand)
          const waterImpact = waterCommands.length ? inspectOutdoorChanges(before, after, waterCommands.map(command => command.id)) : undefined
          const attachments = inspectAttachmentChanges(before, after)
          return {
            scopeIds: [...new Set([...(scopeIds ?? []), ...visualImpact.affectedIds, ...(waterImpact?.affectedIds ?? []), ...attachments.affectedIds,
              ...inlayReview.flatMap(row => [row.connectionId, ...row.sourceIds, ...row.dependencyIds])])].sort(),
            layerIds: [...new Set([...visualImpact.layerIds, ...(waterImpact?.layerIds ?? []), ...attachments.layerIds,
              ...inlayReview.flatMap(row => row.layerIds)])].sort(),
          }
        },
      })
      if (completingSight) setSightSketch(null)
      if (completingPort) setPipePortTool(null)
      if (form) finishFormDraft(form, form === 'propAppearanceForm' || form === 'pathCheckForm' || form === 'terrainContourForm')
    }, '修改未应用', '正在检查修改…')
  }
  const previewOutdoor = (commands: SceneCommand[], description: string, selectionAfterAdopt?: string | null, form: 'outdoorForm' | 'outdoorInspector' | 'elevationForm' | 'sculptForm' | 'selectionForm' = 'outdoorForm', supportConflict = false) => {
    const clearing = scatterClearing && commands.length === 1 && commands[0].type === 'upsertScatterExclusion' && commands[0].groupId === scatterClearing.id
    if (!completeProject || audience !== 'gm' || !guard([form, ...(form === 'outdoorForm' || clearing ? ['outdoorSketch' as const] : [])])) return
    const resumeAutomaticRoad = outdoorSketch?.automaticRoad && outdoorSketch.automaticRoad.id === selectionAfterAdopt ? outdoorSketch : undefined
    const requestedElevationEpoch = elevationEpoch.current, requestedSculptEpoch = sculptEpoch.current
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint()
      const prepared = await previewWithStarter(commands, checkpoint).catch(error => { throw outdoorPreviewError(error, completeProject.document) })
      if (form === 'elevationForm' && requestedElevationEpoch !== elevationEpoch.current) { compositionWorkspace.cancelPreview(prepared); return }
      if (form === 'sculptForm' && requestedSculptEpoch !== sculptEpoch.current) { compositionWorkspace.cancelPreview(prepared); return }
      const after = prepared.document
      let inlayReview: TerrainInlayReview[]
      try { inlayReview = inspectTerrainInlayChanges(completeProject, prepared.project, commands) }
      catch (error) { compositionWorkspace.cancelPreview(prepared); throw error }
      const shortDescription = commands.some(command => command.type === 'createTerrainArea') ? '绘制地形'
        : commands.some(command => command.type === 'createPath') ? '铺设道路'
          : form === 'elevationForm' || form === 'sculptForm' ? '调整高程' : '更新室外场景'
      const adopted = await submitManualPreview({ prepared, checkpoint, commands, document: after, description, kind: 'outdoor',
        selectionAfterAdopt, inlayReview, resumeAutomaticRoad }, shortDescription, {
        supportConflict,
        reviewDetails: () => {
          const roots = commands.flatMap(command => 'id' in command ? [command.id] : 'areaId' in command ? [command.areaId] : 'groupId' in command ? [command.groupId] : [])
          const impact = inspectOutdoorChanges(completeProject.document, after, roots)
          return {
            scopeIds: [...new Set([...impact.affectedIds, ...inlayReview.flatMap(row => row.dependencyIds)])].sort(),
            layerIds: [...new Set([...impact.layerIds, ...inlayReview.flatMap(row => row.layerIds)])].sort(),
          }
        },
      })
      if (form === 'outdoorForm') setOutdoorSketch(null)
      if (clearing) setScatterClearing(null)
      if (form === 'elevationForm') setElevationSession(null)
      if (form === 'sculptForm') setSculptSession(null)
      if (commands.some(command => command.type === 'createTerrainArea' && command.relief || command.type === 'updateTerrainArea' && command.changes.relief)) closeReliefBrush()
      finishFormDraft(form)
      if (adopted && (form === 'elevationForm' || form === 'sculptForm')) setDetailMode('selection')
    }, '室外修改未应用', '正在检查室外修改…')
  }
  const previewDressing = () => {
    if (!completeProject || audience !== 'gm' || !guard()) return
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController(); controller.current = abort
      try {
        let catalogProject = completeProject
        const definitions = Object.values(completeProject.document.propDefinitions).filter(def => def.catalogId.startsWith('prop.sceneweave.terrain-dressing.'))
        if (definitions.length !== 6) {
          const [{ createTerrainDressingCatalogProject }, { describeCatalogItems, prepareCatalogEntry, prepareCatalogAdoption }] = await Promise.all([
            import('../../platform/browser/content/terrain-dressing-catalog'), import('./catalog'),
          ])
          const provider = await createTerrainDressingCatalogProject(abort.signal), entries: PreparedCatalogEntryV1[] = []
          for (const item of describeCatalogItems(provider).filter(item => item.selector.kind === 'prop')) entries.push(await prepareCatalogEntry(provider, item.selector, abort.signal))
          catalogProject = (await prepareCatalogAdoption(completeProject, entries, abort.signal)).project
        }
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        const result = await compositionWorkspace.previewTerrainDressing(catalogProject, { sceneId: completeProject.document.sceneId, floorId: activeFloorId, seed: 'terrain-dressing-0' }, { checkpoint, signal: abort.signal })
        const prepared = result.preview, commands = [...prepared.commands], before = completeProject.document, after = prepared.document
        if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
        const visual = commands.filter(isVisualCommand), visualImpact = visual.length ? inspectVisualChanges(before, after, visual) : null
        const roots = commands.flatMap(command => 'id' in command ? [command.id] : 'areaId' in command ? [command.areaId] : 'groupId' in command ? [command.groupId] : [])
        const outdoorImpact = inspectOutdoorChanges(before, after, roots)
        setStructure({ prepared, checkpoint, commands, document: after, description: `地形层次与布景 · 编辑对象 ${result.cost.total}/${result.cost.limit}`, kind: 'visual', scopeIds: [...new Set([...outdoorImpact.affectedIds, ...(visualImpact?.affectedIds ?? [])])], layerIds: [...new Set([...outdoorImpact.layerIds, ...(visualImpact?.layerIds ?? [])])] })
        setMessage([...result.report.notes, ...(result.report.preservedIds.length ? [`已保留 ${result.report.preservedIds.length} 项锁定或人工内容。`] : [])].join(' '))
      } finally { if (controller.current === abort) controller.current = null }
    }, '层次与布景候选未通过，工程未修改')
  }
  const previewImageCandidate = async (source: ImageEnhancementSource, prepare: (current: EditableProject, signal: AbortSignal) => ReturnType<typeof prepareImageEnhancementCandidate>, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    if (audience !== 'gm' || !guard() || actionPending.current) throw new Error('请先完成当前场景操作，再预览画质候选。')
    const current = compositionWorkspace.getState().project
    if (!current) throw new Error('当前工程已关闭。')
    const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController()
    const cancel = () => abort.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    controller.current = abort; actionPending.current = true; setBusy(true); setBusyMessage('正在检查画质候选与原始来源…')
    try {
      const candidate = await prepare(current, abort.signal)
      abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
      const prepared = candidate.floorArtwork
        ? await compositionWorkspace.previewFloorArtworkPatch(candidate.catalog, source.target.id, { checkpoint, signal: abort.signal })
        : await compositionWorkspace.previewCatalogCommands(candidate.catalog, candidate.commands, { checkpoint, signal: abort.signal })
      if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
      setStructure({ prepared, checkpoint, commands: candidate.commands, document: prepared.document,
        description: candidate.label, kind: 'image-enhancement', scopeIds: [source.target.id] })
      inspect('selection')
    } finally {
      signal?.removeEventListener('abort', cancel)
      if (controller.current === abort) controller.current = null
      actionPending.current = false; setBusy(false)
    }
  }
  const previewRoomFurnishing = async (input: readonly StyledRoomFurnishing[], signal: AbortSignal) => {
    if (audience !== 'gm' || !guard('roomFurnishingForm') || actionPending.current) throw new Error('请先完成当前操作，再预览用途布置。')
    const current = compositionWorkspace.getState().project
    if (!current) throw new Error('当前工程已关闭。')
    const rows = buildingFurnishingSchema.parse(captureJson(input))
    const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController(), cancel = () => abort.abort()
    signal.throwIfAborted(); signal.addEventListener('abort', cancel, { once: true })
    controller.current = abort; actionPending.current = true; setBusy(true); setBusyMessage('正在检查现有房间用途与真实通路…')
    try {
      const { describeCatalogItems, prepareCatalogEntry, prepareCatalogAdoption } = await import('./catalog')
      let catalog = current
      const entries: PreparedCatalogEntryV1[] = [], preparedIds = new Set<string>()
      const providers = new Map<string, EditableProject>()
      for (const row of rows) {
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        const missing = [...new Set(row.request.functions.map(fn => fn.definitionRef.id).filter(id => !current.document.propDefinitions[id] && !preparedIds.has(id)))]
        if (!missing.length) continue
        if (row.palette.source === 'current') {
          if (!starter) throw new Error('所选固定素材不在当前工程。')
          for (const definitionId of missing) {
            const selector = { kind: 'prop' as const, definitionId }
            entries.push(await prepareCatalogEntry(await starter.loadItem(selector, abort.signal), selector, abort.signal))
            preparedIds.add(definitionId)
          }
          continue
        }
        const key = `${row.palette.source}:${row.palette.styleId}`
        let provider = providers.get(key)
        if (!provider) {
          const { furnishingPaletteProject } = await import('../../platform/browser/content/furnishing-palette')
          abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
          provider = await furnishingPaletteProject(row.palette, abort.signal)
          providers.set(key, provider)
        }
        for (const item of describeCatalogItems(provider).filter(item => item.selector.kind === 'prop' && missing.includes(item.selector.definitionId))) {
          entries.push(await prepareCatalogEntry(provider, item.selector, abort.signal))
          if (item.selector.kind === 'prop') preparedIds.add(item.selector.definitionId)
        }
        if (missing.some(id => !preparedIds.has(id))) throw new Error('所选风格缺少明确请求的固定素材。')
      }
      if (entries.length) catalog = (await prepareCatalogAdoption(current, entries, abort.signal)).project
      const result = await compositionWorkspace.previewBuildingFurnishing(catalog, rows, { checkpoint, signal: abort.signal, cooperate: () => new Promise(resolve => setTimeout(resolve, 0)) })
      abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
      const furnishing = result.review, prepared = result.preview
      if (!prepared) return furnishing
      if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
      finishFormDraft('roomFurnishingForm')
      setStructure({ prepared, checkpoint, commands: result.commands, document: prepared.document, description: `用途布置：${furnishing.summary}`, furnishing, kind: 'building', scopeIds: result.scopeIds, layerIds: [...new Set(rows.map(row => row.request.layerId))] })
      return furnishing
    } finally { signal.removeEventListener('abort', cancel); if (controller.current === abort) controller.current = null; actionPending.current = false; setBusy(false) }
  }
  const previewSceneTemplate = async (entry: SceneTemplateEntry, placement: SceneTemplatePlacement | { bridgeId: string; original: SceneTemplateEntry }, signal: AbortSignal) => {
    if (!completeProject || audience !== 'gm' || !guard(['sceneTemplateForm', 'templatePlacementForm']) || actionPending.current) throw new Error('请先结束当前操作，再放置场景模板。')
    signal.throwIfAborted()
    const abort = new AbortController(), cancel = () => abort.abort()
    signal.addEventListener('abort', cancel, { once: true })
    controller.current = abort; actionPending.current = true; setBusy(true); setBusyMessage('正在检查完整场景模板…')
    try {
      if ('bridgeId' in placement) {
        const before = compositionWorkspace.getDocument()!
        const { bridgeId, original } = placement
        const { preview: prepared, applied, preserved } = await compositionWorkspace.previewBridgeTemplateSync(bridgeId, original, entry, { signal: abort.signal })
        if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
        const impact = inspectOutdoorChanges(before, prepared.document, [bridgeId])
        const settings = (fields: typeof applied) => fields.map(field => bridgeTemplateFieldLabels[field]).join('、')
        const description = [`同步「${entry.name}」`, applied.length && `采用${settings(applied)}`, preserved.length && `保留手设${settings(preserved)}`].filter(Boolean).join(' · ')
        finishFormDraft('sceneTemplateForm')
        setStructure({ prepared, checkpoint: prepared.checkpoint, commands: [], document: prepared.document,
          description, kind: 'outdoor', scopeIds: impact.affectedIds, layerIds: impact.layerIds, selectionAfterAdopt: bridgeId })
        inspect('selection')
        return
      }
      const result = await compositionWorkspace.previewSceneTemplate(entry.bytes, placement, { signal: abort.signal,
        cooperate: () => new Promise(resolve => setTimeout(resolve, 0)), onProgress: progress => {
          const labels = { reading: '读取并校验模板与当前工程', assessing: '评估本次完整预算', merging: '准备固定素材与许可', placing: '准备房间与家具', collisions: '检查实际占地冲突', resources: '保全真实资源', validating: '完整验证候选', ready: '候选已准备' }
          setBusyMessage(`${labels[progress.stage]}${progress.total ? ` ${progress.completed}/${progress.total}` : progress.completed ? ` · ${progress.completed}项` : '…'}${progress.profile ? ` · 本次${progress.profile.semanticTargets}目标档` : ''}`)
        } }), prepared = result.preview
      if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
      const supportConflict = templatePlacement?.entry === entry
        && sceneTemplatePlacementSketch(completeProject.document, templatePlacement.sketch, placement).issues.length > 0
      const adopted = await submitManualPreview({ prepared, checkpoint: prepared.checkpoint, commands: [], document: prepared.document,
        description: `放置「${entry.name}」`, kind: 'building', scopeIds: result.addedIds, layerIds: [placement.layerId] }, '放置场景模板', { supportConflict })
      finishFormDraft('sceneTemplateForm'); finishFormDraft('templatePlacementForm')
      if (adopted) finishTemplatePlacement()
      else inspect('selection')
    } finally { signal.removeEventListener('abort', cancel); if (controller.current === abort) controller.current = null; actionPending.current = false; setBusy(false) }
  }
  const startTemplatePlacement = async (entry: SceneTemplateEntry, placement: SceneTemplatePlacement, signal: AbortSignal) => {
    if (audience !== 'gm' || !guard('sceneTemplateForm')) throw new Error('请先完成当前操作。')
    const checkpoint = compositionWorkspace.checkpoint()
    const { loadSceneTemplate } = await import('../../shared/scene-templates/content')
    const bundle = await loadSceneTemplate(entry.bytes, { ...validation, signal })
    signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
    setTemplatePlacement({ entry, sketch: describeSceneTemplate(bundle.project.document), placement, repeat: false, follow: true, checkpoint })
    finishFormDraft('sceneTemplateForm'); markFormDraft('templatePlacementForm')
    enterCanvas()
  }
  const cancelTemplatePlacement = () => { setTemplatePlacement(null); finishFormDraft('templatePlacementForm', true) }
  const finishTemplatePlacement = () => {
    if (!templatePlacement) return
    if (!templatePlacement.repeat) { cancelTemplatePlacement(); return }
    setTemplatePlacement(current => current ? { ...current, checkpoint: compositionWorkspace.checkpoint() } : null)
    markFormDraft('templatePlacementForm')
  }
  const previewImageEnhancement = (source: ImageEnhancementSource, recipe: ImageEnhancementRecipe, scope?: Uint8Array, signal?: AbortSignal) =>
    previewImageCandidate(source, async (current, activeSignal) => {
      const { prepareImageEnhancementCandidate } = await import('../../platform/browser/content/image-enhancement')
      return prepareImageEnhancementCandidate(current, source, recipe, scope, activeSignal)
    }, signal)
  const previewImageRefinement = (source: ImageEnhancementSource, candidate: ImageRefinementCandidate, signal?: AbortSignal) => previewImageCandidate(source, async (current, activeSignal) => {
    const { prepareImageRefinementCandidate } = await import('../../platform/browser/content/image-refinement')
    activeSignal.throwIfAborted()
    return prepareImageRefinementCandidate(current, source, candidate, activeSignal)
  }, signal)
  const previewDecorationSources = (definitionIds: string[]) => {
    if (!completeProject || audience !== 'gm' || !guard('outdoorForm')) return
    const requested = [...definitionIds]
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController(); controller.current = abort
      try {
        const [provider, { describeCatalogItems, prepareCatalogEntry, prepareCatalogAdoption }] = await Promise.all([
          createTerrainVariantCatalogProject(abort.signal), import('./catalog'),
        ])
        const entries: PreparedCatalogEntryV1[] = []
        for (const item of describeCatalogItems(provider).filter(item => item.selector.kind === 'prop' && requested.includes(item.selector.definitionId))) entries.push(await prepareCatalogEntry(provider, item.selector, abort.signal))
        if (entries.length !== requested.length) throw new Error('所选固定素材来源不完整，未准备候选。')
        const candidate = (await prepareCatalogAdoption(completeProject, entries, abort.signal)).project
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        const prepared = await compositionWorkspace.previewPrepared(candidate, '簇状布景固定素材入库', checkpoint)
        if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
        finishFormDraft('outdoorForm')
        setStructure({ prepared, checkpoint, commands: [], document: prepared.document, description: `簇状布景固定素材 · ${requested.length} 项`, kind: 'outdoor', scopeIds: requested, layerIds: [] })
      } finally { if (controller.current === abort) controller.current = null }
    }, '固定素材未准备，工程未修改')
  }
  const previewDecorations = (input: SceneCommand[] | VegetationPreview, label = '', form: 'outdoorForm' | 'outdoorInspector' = 'outdoorForm', includeSources = false, exactSources = false) => {
    if (!completeProject || audience !== 'gm' || !guard(form)) return
    const request = Array.isArray(input) ? captureJson(input) : input
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController(); controller.current = abort
      try {
        let catalog = completeProject
        if (starter) catalog = Array.isArray(request) ? await starter.forCommands(catalog, request, abort.signal)
          : await starter.withItems(catalog, request.definitionIds.map(definitionId => ({ kind: 'prop', definitionId })), abort.signal)
        abort.signal.throwIfAborted()
        compositionWorkspace.assertCheckpoint(checkpoint)
        const { commands, description } = Array.isArray(request) ? { commands: request, description: label } : request.build(catalog, abort.signal)
        if (includeSources) {
          const requested = new Set(commands.flatMap(command => command.type === 'createDecorationCluster' ? command.palette.map(row => row.definitionRef.id) : command.type === 'paintSurfaceVegetation' ? command.palette.map(row => row.definitionRef.id) : command.type === 'addProp' ? [command.definitionRef.id] : []))
          const missing = [...requested].filter(id => exactSources || !catalog.document.propDefinitions[id])
          if (missing.length) {
            const [provider, { describeCatalogItems, prepareCatalogEntry, prepareCatalogAdoption }] = await Promise.all([
              createTerrainVariantCatalogProject(abort.signal), import('./catalog'),
            ])
            const entries: PreparedCatalogEntryV1[] = []
            for (const item of describeCatalogItems(provider).filter(item => item.selector.kind === 'prop' && missing.includes(item.selector.definitionId))) entries.push(await prepareCatalogEntry(provider, item.selector, abort.signal))
            if (entries.length !== missing.length) throw new Error('所选固定素材来源不完整，未准备布景候选。')
            catalog = (await prepareCatalogAdoption(catalog, entries, abort.signal)).project
          }
        }
        abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
        const prepared = includeSources || catalog !== completeProject ? await compositionWorkspace.previewCatalogCommands(catalog, commands, { checkpoint, signal: abort.signal }) : await compositionWorkspace.preview(commands)
        if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
        const after = prepared.document
        let inlayReview: TerrainInlayReview[]
        try { inlayReview = inspectTerrainInlayChanges(completeProject, prepared.project, commands) }
        catch (error) { compositionWorkspace.cancelPreview(prepared); throw error }
        await submitManualPreview({ prepared, checkpoint, commands, document: after, description, kind: 'outdoor', inlayReview,
          selectionAfterAdopt: commands.length === 1 && commands[0].type === 'createDecorationCluster' ? commands[0].id : undefined }, '更新布景', {
          reviewDetails: () => {
            const before = completeProject.document
            const impact = inspectDecorationChanges(before, after)
            const surfaceImpact = commands.some(isSurfaceRuleCommand) ? inspectSurfaceRuleChanges(before, after) : null
            const outdoorRoots = commands.flatMap(command => command.type === 'addProp' || command.type === 'updateTerrainConnection' ? [command.id] : [])
            const outdoorImpact = outdoorRoots.length ? inspectOutdoorChanges(before, after, outdoorRoots) : null
            const visualCommands = commands.filter(isVisualCommand)
            const visualImpact = visualCommands.length ? inspectVisualChanges(before, after, visualCommands) : null
            const scopeIds = new Set([...impact.affectedIds, ...(surfaceImpact?.affectedIds ?? []), ...(outdoorImpact?.affectedIds ?? []), ...(visualImpact?.affectedIds ?? []), ...inlayReview.flatMap(row => row.dependencyIds)])
            const layerIds = new Set([...impact.layerIds, ...(surfaceImpact?.layerIds ?? []), ...(outdoorImpact?.layerIds ?? []), ...(visualImpact?.layerIds ?? []), ...inlayReview.flatMap(row => row.layerIds)])
            return { scopeIds: [...scopeIds], layerIds: [...layerIds] }
          },
        })
        finishFormDraft(form)
      } finally { if (controller.current === abort) controller.current = null }
    }, '布景未应用', '正在检查布景…')
  }

  const previewIslandDressing = async (mode?: 'cliff' | 'surface') => {
    if (!completeProject || !guard()) return
    const checkpoint = compositionWorkspace.checkpoint()
    try {
      const build = mode === 'cliff'
        ? (await import('../../shared/decorations/island-cliff-detail')).buildIslandCliffDetailCommands
        : mode === 'surface'
          ? (await import('../../shared/decorations/island-dressing-v3')).buildIslandSurfaceDressingCommandsV1
          : (await import('../../shared/decorations/island-dressing')).buildIslandDressingCommandsV2
      compositionWorkspace.assertCheckpoint(checkpoint)
      const plan = build(completeProject.document, { nextId: runtime.ids.nextId, appearance: completeProject.appearance })
      const includeSources = mode !== 'cliff'
      previewDecorations(plan.commands, plan.report, 'outdoorForm', includeSources, includeSources)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }
  const previewFloorArtwork = (floorId: string, request: FloorArtworkImportRequest | null) => {
    if (!completeProject || audience !== 'gm' || !guard('displayForm')) return
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController()
      controller.current = abort
      try {
        const prepared = await compositionWorkspace.previewFloorArtwork(floorId, request, { signal: abort.signal })
        if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
        await submitManualPreview({ prepared, checkpoint, commands: [], document: prepared.document,
          description: prepared.description, kind: 'building', scopeIds: [floorId] }, request ? '设置楼层底图' : '移除楼层底图')
        finishFormDraft('displayForm')
      } finally { if (controller.current === abort) controller.current = null }
    }, '楼层底图修改未采用')
  }
  const importAsset = (input: AssetImportFields) => {
    if (!completeProject || audience !== 'gm' || !guard('assetImportForm')) return
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController(); controller.current = abort
      try {
        const { prepareAssetBatchImport } = await import('../../application/workspace/asset-batch')
        const result = await prepareAssetBatchImport(completeProject, [input], { validation, runtime, signal: abort.signal })
        const candidate = result.project
        abort.signal.throwIfAborted()
        const prepared = await compositionWorkspace.previewPrepared(candidate, `导入素材 · ${input.name}`, checkpoint)
        if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
        setStructure({ prepared, checkpoint, commands: [], document: prepared.document, description: `导入${input.kind === 'prop' ? '物件' : '材质'} · ${input.name}`, assetQuality: result.items.map(item => item.quality), qualityAcknowledgments: [] })
        singleAssetDraft.current=false;syncAssetDraft()
      } finally { if (controller.current === abort) controller.current = null }
    }, '素材导入未采用')
  }
  const invalidateAssetBatch=()=>{
    const current=structureRef.current
    if(current?.assetBatch){compositionWorkspace.cancelPreview(current.prepared);structureRef.current=null;setStructure(null)}
  }
  const importAssetBatch=async(requests:AssetImportRequest[],signal:AbortSignal):Promise<AssetBatchReview>=>{
    if(!completeProject||audience!=='gm'||!guard('assetImportForm'))throw new Error('当前工程或编辑状态不允许准备素材批次。')
    if(actionPending.current)throw new Error('另一个工程操作尚未完成。')
    const checkpoint=compositionWorkspace.checkpoint(),abort=new AbortController(),cancel=()=>abort.abort()
    signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)abort.abort()
    actionPending.current=true;setBusyMessage('正在检查导入素材并准备候选…');setBusy(true);setMessage(null);controller.current=abort
    let prepared:CompositionPreview|undefined
    try{
      const { prepareAssetBatchImport } = await import('../../application/workspace/asset-batch')
      const result=await prepareAssetBatchImport(completeProject,requests,{runtime,validation,signal:abort.signal})
      abort.signal.throwIfAborted();compositionWorkspace.assertCheckpoint(checkpoint)
      prepared=await compositionWorkspace.previewPrepared(result.project,`批量素材入库 · ${requests.length} 项`,checkpoint)
      const images=new Map<string,Blob>(),items:AssetBatchReview['items']=[]
      for(const item of result.items){
        abort.signal.throwIfAborted()
        let thumbnail=images.get(item.sha256)
        if(!thumbnail){const bytes=await result.project.resources.read(item.sha256),copy=new Uint8Array(bytes.length);copy.set(bytes);thumbnail=new Blob([copy],{type:'image/png'});images.set(item.sha256,thumbnail)}
        items.push({...item,thumbnail})
      }
      abort.signal.throwIfAborted();compositionWorkspace.assertCheckpoint(checkpoint)
      const next:StructurePreview={prepared,checkpoint,commands:[],document:prepared.document,description:`批量导入 ${requests.length} 项 · 新增 ${result.addedDefinitionIds.length} 个定义 · 完整新增记录 ${result.operationCost}/256`,assetQuality:[...new Map(result.items.map(item=>[item.quality.key,item.quality])).values()],qualityAcknowledgments:[],assetBatch:{count:requests.length,addedDefinitions:result.addedDefinitionIds.length,operationCost:result.operationCost}}
      structureRef.current=next;setStructure(next)
      batchAssetDraft.current=false;syncAssetDraft()
      return {items,addedDefinitions:result.addedDefinitionIds.length,uniqueImageBytes:result.uniqueImageBytes}
    }catch(error){if(prepared)compositionWorkspace.cancelPreview(prepared);setMessage(`素材批次未采用：${error instanceof Error?error.message:String(error)}`);throw error}
    finally{signal.removeEventListener('abort',cancel);if(controller.current===abort)controller.current=null;actionPending.current=false;setBusy(false)}
  }
  const adoptCatalog = async (input: PreparedCatalogEntryV1[] | ((signal: AbortSignal) => Promise<PreparedCatalogEntryV1[]>), signal?: AbortSignal, use?: CatalogSelectorV1) => {
    // The catalog owns its own pending flag; all other scene tools/drafts still guard adoption.
    const reason = workspaceTransitionReason({ ...transientRef.current(), busy: busy || domainOperations.summary().busy || actionPending.current })
    if (!completeProject || audience !== 'gm' || reason) throw new Error(reason ?? '请先打开主持人工程。')
    const checkpoint = compositionWorkspace.checkpoint(), abort = new AbortController()
    const afterUse = use ? { selector: { ...use }, layerId: currentLayerId, ids: [...selectionSession.getSnapshot()] } : undefined
    if (afterUse?.selector.kind === 'material') assertMaterialTargets(completeProject.document, afterUse.ids)
    const cancel = () => abort.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) abort.abort()
    actionPending.current = true; setBusyMessage('正在检查素材并准备添加候选…'); setBusy(true); setMessage(null); controller.current = abort
    try {
      const entries = typeof input === 'function' ? await input(abort.signal) : input
      const { prepareCatalogAdoption } = await import('./catalog')
      abort.signal.throwIfAborted()
      const candidate = await prepareCatalogAdoption(completeProject, entries, abort.signal)
      abort.signal.throwIfAborted()
      compositionWorkspace.assertCheckpoint(checkpoint)
      if (!candidate.operationCost) throw new Error('确切固定素材及完整依赖已在本工程，无需重复采用。')
      const assetQuality = await assessAddedCatalogQuality(completeProject, candidate.project, { ...validation, signal: abort.signal })
      abort.signal.throwIfAborted(); compositionWorkspace.assertCheckpoint(checkpoint)
      const prepared = await compositionWorkspace.previewPrepared(candidate.project, `采用素材库 · ${entries.length} 项`, checkpoint)
      if (abort.signal.aborted) { compositionWorkspace.cancelPreview(prepared); abort.signal.throwIfAborted() }
      setStructure({ prepared, checkpoint, commands: [], document: prepared.document,
        description: `${afterUse ? '添加并' + (afterUse.selector.kind === 'material' ? '应用' : '放置') : '采用素材库'} · ${entries.length} 项素材`, scopeIds: candidate.addedDefinitionIds, afterUse, assetQuality, qualityAcknowledgments: [] })
    } catch (error) {
      setMessage(`素材采用未提交：${error instanceof Error ? error.message : String(error)}`)
      throw error
    } finally {
      signal?.removeEventListener('abort', cancel)
      if (controller.current === abort) controller.current = null
      actionPending.current = false; setBusy(false)
    }
  }
  useEffect(() => {
    if (!pendingCatalogUse || busy || catalogBusy) return
    const pending = pendingCatalogUse
    setPendingCatalogUse(null)
    try {
      compositionWorkspace.assertCheckpoint(pending.checkpoint)
      if (completeProject !== pending.project || audience !== 'gm' || currentLayerId !== pending.request.layerId) throw new Error('工程或图层已变化，请从本工程素材重新选择。')
      const layer = completeProject.document.userLayers[currentLayerId]
      if (!layer || layer.editLocked || effectiveHiddenLayers.has(layer.id)) throw new Error('请先选择可见且未锁定的当前图层。')
      const { selector, ids } = pending.request
      if (selector.kind === 'prop') { choosePlacement(selector.definitionId); revealPanel('inspector') }
      else if (selector.kind === 'prefab') choosePrefab(selector.definitionId)
      else {
        if (JSON.stringify(ids) !== JSON.stringify(selectionSession.getSnapshot())) throw new Error('所选表面已变化，请重新选择后应用材质。')
        const material = completeProject.document.materials[selector.definitionId]
        if (!material) throw new Error('材质尚未完整加入工程。')
        preview(surfaceMaterialCommands(completeProject, ids, material.id), '将材质应用到所选表面')
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }, [pendingCatalogUse, busy, catalogBusy, completeProject, audience, currentLayerId, effectiveHiddenLayers])
  const useCatalogItem = async (source: EditableProject, selector: CatalogSelectorV1, signal?: AbortSignal) => {
    if (selector.kind === 'material') {
      const material = source.document.materials[selector.definitionId], ids = selectionSession.getSnapshot()
      if (!completeProject || !material) throw new Error('请先打开工程并选择有效材质。')
      assertMaterialTargets(completeProject.document, ids, material)
    }
    await adoptCatalog(async inner => {
      const { prepareCatalogEntry } = await import('./catalog')
      return [await prepareCatalogEntry(source, selector, inner)]
    }, signal, selector)
  }
  const adoptAuthoringCatalog = (catalogIds: string[]) => {
    if (!guard()) return
    void adoptCatalog(async signal => {
      const [provider, { prepareCatalogEntry }] = await Promise.all([loadBuiltinIndex(), import('./catalog')])
      signal.throwIfAborted()
      const required = catalogIds.map(id => {
        const matches = provider.items.filter(item => item.identity.catalogId === id && item.identity.fixedVersion === 1)
        if (matches.length !== 1) throw new Error(`教程素材版本未明确：${id}。`)
        return matches[0]
      })
      const entries: PreparedCatalogEntryV1[] = []
      for (const item of required) entries.push(await prepareCatalogEntry(await provider.loadItem(item.selector, signal), item.selector, signal))
      return entries
    }).catch(() => { /* The shared adoption path already reports the concrete failure. */ })
  }
  const previewAuthoring: AuthoringGuideProps['onPreview'] = (commands, description, kind) => {
    if (kind === 'composition' || kind === 'display') preview(commands, description)
    else if (kind === 'outdoor') previewOutdoor(commands as OutdoorCommand[], description)
    else previewBuilding(commands as SceneCommand[], description)
  }
  const previewBuilding = (commands: SceneCommand[], description: string, source: 'buildingForm' | 'buildingInspector' | 'openingTool' | 'outdoorForm' | 'displayForm' | 'boundsForm' | 'finishRoom' | RoomExtensionDraft = 'buildingForm', privacyReview?: BuildingPrivacyRequest, onFailure?: (error: unknown) => void) => {
    const form = typeof source === 'object' || source === 'finishRoom' ? 'buildingForm' : source
    if (!completeProject || audience !== 'gm' || !guard(form === 'openingTool' ? ['outdoorSketch'] : [form, ...(form === 'buildingForm' ? ['sketch' as const] : [])])) return
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint()
      let prepared: CompositionPreview
      try { prepared = await previewWithStarter(commands, checkpoint) }
      catch (error) { onFailure?.(error); throw error }
      const document = prepared.document
      let effectivePrivacyReview: BuildingPrivacyReview | undefined
      try { effectivePrivacyReview = reviewBuildingPrivacy(completeProject.document, document, prepared.project.appearance, commands, privacyReview) }
      catch (error) { compositionWorkspace.cancelPreview(prepared); throw error }
      const added = commands.filter(command => command.type === 'createRoom' || command.type === 'addOpening'
        || command.type === 'addRoomOpening' || command.type === 'createNote')
      const created = added.length === 1 ? added[0] : undefined
      const shortDescription = created?.type === 'createRoom' ? '建好房间' : created?.type === 'createNote' ? '添加注记'
        : created ? `放置${created.kind === 'door' ? '门' : '窗'}` : '应用修改'
      await submitManualPreview({ prepared, checkpoint, commands, document, description, kind: 'building',
        selectionAfterAdopt: created?.id,
        ...(typeof source === 'object' ? { resumeExtension: source } : {}),
        ...((effectivePrivacyReview || form === 'boundsForm') && form !== 'openingTool' ? { resumeForm: form } : {}),
        privacyReview: effectivePrivacyReview,
      }, shortDescription, {
        reviewDetails: () => {
          const before = completeProject.document, affected = new Set(aggregateReviewMembers(before, document))
          for (const command of commands) if (command.type === 'setCanvasBounds') for (const [id, layerId] of Object.entries(before.entityLayers)) if (before.userLayers[layerId]?.floorId === command.floorId) affected.add(id)
          for (const command of commands) if (command.type === 'setEntranceOpenings') for (const id of [...before.constraints.entranceOpeningIds, ...document.constraints.entranceOpeningIds]) affected.add(id)
          for (const key of ['floors', 'pathAttachments'] as const) for (const id of new Set([...Object.keys(before[key] ?? {}), ...Object.keys(document[key] ?? {})])) if (JSON.stringify(before[key]?.[id]) !== JSON.stringify(document[key]?.[id])) affected.add(id)
          for (const id of inspectAttachmentChanges(before, document).affectedIds) affected.add(id)
          const impact = inspectBuildingChanges(before, document, [...affected])
          return { scopeIds: impact.affectedIds, layerIds: impact.layerIds }
        },
      })
      if (form === 'buildingForm') setSketch(null)
      if (form === 'openingTool') setOpeningTool(null); else finishFormDraft(form)
    }, '建筑修改未应用', '正在检查建筑修改…')
  }
  const recheckPrivacy = (candidate: StructurePreview, commands: SceneCommand[], onFailure: (error: unknown) => void) => {
    void action(async () => {
      let prepared: CompositionPreview | undefined
      try {
        if (!candidate.privacyReview || structureRef.current?.prepared !== candidate.prepared) throw new Error('候选已改变，请返回当前候选。')
        compositionWorkspace.assertCheckpoint(candidate.checkpoint)
        prepared = await previewWithStarter(commands, candidate.checkpoint)
        if (structureRef.current?.prepared !== candidate.prepared) { compositionWorkspace.cancelPreview(prepared); return }
        const privacyReview = reviewBuildingPrivacy(completeProject!.document, prepared.document, prepared.project.appearance, commands, candidate.privacyReview)
        const impact = inspectBuildingChanges(completeProject!.document, prepared.document, aggregateReviewMembers(completeProject!.document, prepared.document))
        compositionWorkspace.cancelPreview(candidate.prepared)
        setStructure({ ...candidate, prepared, commands, document: prepared.document, privacyReview,
          scopeIds: impact.affectedIds, layerIds: impact.layerIds, privacyIteration: (candidate.privacyIteration ?? 0) + 1,
          privacyReady: false, privacyAdjusting: false, publicPrivacyConfirmed: undefined })
      } catch (error) { if (prepared) compositionWorkspace.cancelPreview(prepared); onFailure(error) }
    }, '遮罩重检失败，输入及当前工程已保留')
  }
  const select = (id: string | null, operation: 'replace' | 'add' | 'subtract' = 'replace') => {
    if (canInspectPreview) {
      const current = candidateSelection.getSnapshot()
      selectMany(id ? operation === 'add' ? [...current, id] : operation === 'subtract' ? current.filter(value => value !== id) : [id] : [])
      return
    }
    const artStyleInspection = detailMode === 'visual' && visualTab === 'artStyle'
    if (!guard(artStyleInspection ? 'artStyleForm' : undefined)) return
    if (id && scopedHiddenIds.has(id)) {
      const name = completeProject ? createEntityLabeler(completeProject.document)(id) : '该对象'
      setMessage(hiddenIds.has(id) ? `「${name}」在编辑视图中隐藏；请在图层中显示它、退出独显，或检查隐藏的支撑/附着对象。` : `「${name}」在当前选择范围外；请在图层中切换当前层或选择「所有可见图层」。`)
      return
    }
    setMenu(null); setMessage(null); setCatalogDetailOpen(false)
    if (!artStyleInspection) {
      setDetailMode('selection')
      requestAnimationFrame(() => shell.current?.querySelector('.workspace-inspector .workspace-panel-body')?.scrollTo({ top: 0 }))
    }
    if (!id || !project) { selectionSession.set([]); return }
    const scene = project.document, parent = selectionUnitId(scene, id)
    if (parent && parent !== id) setMemberMode(true)
    else if (scene.prefabInstances[id] || scene.paths[id]?.assembly?.bridge) setMemberMode(false)
    const current = selectionSession.getSnapshot()
    selectionSession.set(normalizeSelection(scene, operation === 'replace' ? [id] : operation === 'add' ? [...current, id] : current.filter(value => value !== id), true))
  }
  const selectMany = (ids: readonly string[]) => {
    if (canInspectPreview) {
      candidateSelection.set(ids)
      if (ids.length) inspect('selection')
      return
    }
    if (ids.length === 1 && detailMode === 'building' && buildingTask === 'room') { select(ids[0]); return }
    const artStyleInspection = detailMode === 'visual' && visualTab === 'artStyle'
    if (!guard(artStyleInspection ? 'artStyleForm' : undefined)) return
    setMenu(null); setMessage(null); selectionSession.set(ids.filter(id => !scopedHiddenIds.has(id)))
    if (ids.length && !artStyleInspection) inspect('selection')
  }
  const furnitureMove = (command: Extract<SceneCommand, { type: 'updateProp' | 'transformPrefab' }>) =>
    project && roomAtDrop ? planFurnitureMove(project.document, command, roomAtDrop) : command
  const batchAction = (kind: SelectionAction, values?: { dx?: number; dy?: number; angle?: number }, ids = selectionSession.getSnapshot(), checkpoint = compositionWorkspace.checkpoint()) => {
    if (!project || audience !== 'gm' || !guard(kind === 'move' || kind === 'rotate' ? 'selectionForm' : undefined)) return
    void action(async () => {
      compositionWorkspace.assertCheckpoint(checkpoint)
      const commands = selectionCommands(project.document, ids, kind, values, compositionWorkspace.getManualBudget(ids.length))
        .map(command => command.type === 'updateProp' || command.type === 'transformPrefab' ? furnitureMove(command) : command)
      const prepared = await compositionWorkspace.preview(commands)
      const shortDescription = { move: '移动所选', rotate: '旋转所选', delete: '删除所选', copy: '复制所选', lock: '锁定所选', unlock: '解锁所选' }[kind]
      let inlayReview: TerrainInlayReview[]
      try { inlayReview = inspectTerrainInlayChanges(completeProject!, prepared.project, commands) }
      catch (error) { compositionWorkspace.cancelPreview(prepared); throw error }
      const adopted = await submitManualPreview({ prepared, checkpoint, commands, document: prepared.document, kind: 'batch', inlayReview,
        description: `${shortDescription} · ${ids.length} 个选择单元` }, shortDescription, {
        batchDeleteCount: kind === 'delete' ? ids.length : undefined,
        reviewDetails: () => {
          const { decorationEdit, scatterEdit } = selectionActionBehavior(project.document, ids, kind)
          const before = completeProject!.document
          const outdoorRoots = [...ids, ...inlayReview.flatMap(row => [...row.sourceIds, ...row.dependencyIds])]
          const impact = decorationEdit ? inspectDecorationChanges(before, prepared.document)
            : inspectOutdoorChanges(before, prepared.document, outdoorRoots)
          return { ...(scatterEdit ? { kind: 'outdoor' as const } : {}), scopeIds: impact.affectedIds, layerIds: impact.layerIds }
        },
      })
      finishFormDraft('selectionForm')
      if (adopted && kind === 'copy') selectionSession.set(commands.flatMap(command => command.type === 'copyProp' ? [command.newId] : []))
    }, '未能修改所选对象', '正在检查所选对象…')
  }
  const canvasClipboardReady = () => active && audience === 'gm' && !editDisabled && !document.querySelector('[role="dialog"],[role="menu"],.workspace-help[open],.workspace-export-menu[open]') && guard()
  const copySelection = () => {
    if (!completeProject || !canvasClipboardReady()) return null
    try {
      const copied = captureSceneClipboard(completeProject, selectionSession.getSnapshot(), compositionWorkspace.getManualBudget(selectionSession.getSnapshot().length))
      clipboard.current = copied
      showTransientMessage('已复制，在画布按 Ctrl / ⌘ + V 粘贴。')
      return copied.marker
    } catch (error) { clipboard.current = null; setMessage(error instanceof Error ? error.message : String(error)); return null }
  }
  const pasteSelection = (marker: string) => {
    if (!completeProject || !canvasClipboardReady()) return
    const copied = clipboard.current
    if (!copied || marker !== copied.marker) { setMessage('剪贴板中没有本次工程会话复制的物件；请先选择独立物件并复制。'); return }
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint()
      const commands = pasteSceneClipboard(completeProject, copied, compositionWorkspace.getManualBudget(copied.ids.length))
      const prepared = await compositionWorkspace.preview(commands)
      const adopted = await submitManualPreview({ prepared, checkpoint, commands, document: prepared.document, kind: 'batch', description: '粘贴所选' }, '粘贴物件')
      if (adopted) selectionSession.set(commands.flatMap(command => command.type === 'copyProp' ? [command.newId] : []))
    }, '未能粘贴', '正在粘贴物件…')
  }
  const beginFillCopy = (sourceId: string, count: number, allowOverlap: boolean) => {
    if (!completeProject || audience !== 'gm' || !guard()) return
    const prefab = completeProject.document.prefabInstances[sourceId]
    const members = prefab ? 1 + Object.values(prefab.members).filter(member => member.propId !== null).length : 1
    const limit = compositionWorkspace.getManualBudget(Number.isSafeInteger(count) && count >= 0 ? Math.min(1025, count * members) : 0).semanticTargets
    if (!Number.isSafeInteger(count) || count < 1 || count > limit) { setMessage(`填充份数须为 1–${limit}；独立编辑对象、几何与资源分别完整复核。`); return }
    setFillCopy({ sourceId, count, allowOverlap, checkpoint: compositionWorkspace.checkpoint() })
    setMessage('拖动画布中的填充柄，设置副本间距和方向；Escape 可取消。')
  }
  const prepareFillCandidate = async (request: FillCopyRequest, checkpoint: number) => {
    const result = await compositionWorkspace.previewFillCopy(request, { checkpoint })
    setStructure({ prepared: result.preview, checkpoint, commands: [...result.preview.commands], document: result.preview.document,
      description: `填充复制 · ${request.count} 件`, kind: 'fill-copy', fillCopy: { report: result.report, cost: result.cost } })
  }
  const previewNumericFillCopy = (sourceId: string, count: number, allowOverlap: boolean, stepMm: PointMm) => {
    if (!completeProject || audience !== 'gm' || !guard()) return
    const checkpoint = compositionWorkspace.checkpoint()
    void action(() => prepareFillCandidate({ sourceId, count, stepMm, allowOverlap }, checkpoint), '填充复制未生成候选，工程未修改')
  }
  const finishFillCopy = (stepMm: PointMm, report: FillCopyReport) => {
    const active = fillCopy
    if (!active) return
    setFillCopy(null)
    if (report.issues.length) { setMessage(`填充复制未生成候选：${report.issues.join('；')}`); return }
    const request: FillCopyRequest = { sourceId: active.sourceId, count: active.count, stepMm, allowOverlap: active.allowOverlap }
    void action(() => prepareFillCandidate(request, active.checkpoint), '填充复制未生成候选，工程未修改')
  }
  const cancelStructurePreview = (resumeDraft = false) => {
    const candidate = structureRef.current
    if (!candidate) return
    compositionWorkspace.cancelPreview(candidate.prepared)
    structureRef.current = null
    setStructure(null)
    if (candidate.kind === 'image-enhancement' && enhancementTarget) setAssetEditorResume(value => value + 1)
    if (templatePlacement) markFormDraft('templatePlacementForm')
    if (candidate.resumeForm) {
      if (resumeDraft) markFormDraft(candidate.resumeForm)
      else finishFormDraft(candidate.resumeForm, false)
    }
    if (candidate.resumeExtension) { setSketch(candidate.resumeExtension); inspect('selection') }
    if (candidate.resumeAutomaticRoad?.automaticRoad?.document === compositionWorkspace.getState().project?.document && candidate.resumeAutomaticRoad) setOutdoorSketch(candidate.resumeAutomaticRoad)
    showTransientMessage('已取消预览。')
  }
  const preparePrefabRevision = (groupId: string, changes?: PrefabRevisionChange[]) => {
    if (!completeProject || audience !== 'gm' || !guard('prefabForm')) return
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint()
      const { CatalogRepositoryV1, loadLatestPrefabRevision, prepareCatalogEntry } = await import('./catalog')
      compositionWorkspace.assertCheckpoint(checkpoint)
      const repo = new CatalogRepositoryV1()
      let prepared: CompositionPreview | undefined
      try {
        const { latest, project: catalog, revision } = await loadLatestPrefabRevision(repo, completeProject, groupId)
        compositionWorkspace.assertCheckpoint(checkpoint)
        const instance = completeProject.document.prefabInstances[groupId]
        const command: CompositionCommand = changes
          ? { type: 'publishPrefabRevision', id: groupId, definitionId: `prefab-definition-${crypto.randomUUID()}`, version: latest.version + 1, changes }
          : { type: 'syncPrefabRevision', id: groupId, definitionId: latest.id }
        if (!changes && latest.version <= instance.definitionRef.version) {
          setMessage('此实例已使用最新模块版本。')
          finishFormDraft('prefabForm')
          return
        }
        const commands = [command], entityName = createEntityLabeler(completeProject.document)
        const prefabRevisionNotes = command.type === 'publishPrefabRevision'
          ? changedPrefabRevisionMembers(completeProject.document, groupId)
            .filter(({ key, field }) => command.changes.some(change => change.key === key && change.field === field))
            .map(({ propId, field }) => `发布 ${entityName(propId)} · ${prefabRevisionFieldLabels[field]}`)
          : planPrefabRevisionSync(catalog, command).map(({ key, field, propId, outcome }) => {
            const action = { apply: '同步新版', manual: '保留实例改动', locked: '保留锁定状态', deleted: '保留已删除成员' }[outcome]
            return `${propId ? entityName(propId) : key} · ${prefabRevisionFieldLabels[field]} · ${action}`
          })
        prepared = catalog === completeProject ? await compositionWorkspace.preview(commands)
          : await compositionWorkspace.previewCatalogCommands(catalog, commands, { checkpoint })
        const publish = command.type === 'publishPrefabRevision' ? {
          revision, entry: await prepareCatalogEntry(prepared.project, { kind: 'prefab', definitionId: command.definitionId }),
        } : undefined
        compositionWorkspace.assertCheckpoint(checkpoint)
        const description = publish ? `发布「${latest.name}」v${command.type === 'publishPrefabRevision' ? command.version : latest.version}`
          : `同步此实例到「${latest.name}」v${latest.version}`
        setStructure({ prepared, checkpoint, commands, document: prepared.document, description, libraryPublication: publish, prefabRevisionNotes })
        finishFormDraft('prefabForm', true)
      } catch (error) {
        if (prepared) compositionWorkspace.cancelPreview(prepared)
        throw error
      } finally { repo.close() }
    }, '模块版本候选未通过')
  }
  const adoptStructurePreview = () => {
    const candidate = structure
    if (!candidate) return
    if (candidate.privacyReview) {
      if (!candidate.privacyReady || candidate.privacyAdjusting) { setMessage('请先完成遮罩调整并查看两张预览。'); return }
      if (candidate.privacyReview.publicImpacts.length > 0 && !candidate.publicPrivacyConfirmed) { setMessage('请先确认遮罩对公开内容的影响。'); return }
    }
    try { assertAssetQualityAccepted(candidate.assetQuality ?? [], candidate.qualityAcknowledgments) }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return }
    void action(async () => {
      try {
        if (candidate.libraryPublication) {
          const { CatalogRepositoryV1 } = await import('./catalog')
          const repo = new CatalogRepositoryV1()
          try {
            compositionWorkspace.assertCheckpoint(candidate.checkpoint)
            const { revision, entry } = candidate.libraryPublication
            await repo.commit(revision, { put: [entry] })
            compositionWorkspace.cancelPreview(candidate.prepared)
            setStructure(null)
            setImageLibraryRefresh(value => value + 1)
            setMessage(`已发布「${entry.item.name}」v${entry.item.identity.fixedVersion} 到我的素材。`)
            return
          } finally { repo.close() }
        }
        const checkpoint = compositionWorkspace.checkpoint()
        await compositionWorkspace.adoptPreview(candidate.prepared)
        const changed = compositionWorkspace.checkpoint() !== checkpoint
        if (candidate.assetBatch) { await compositionWorkspace.flush(); finishFormDraft('assetImportForm', true) }
        setStructure(null)
        finishTemplatePlacement()
        if (candidate.afterUse) setPendingCatalogUse({ request: candidate.afterUse, project: compositionWorkspace.getState().project!, checkpoint: compositionWorkspace.checkpoint() })
        finishStructureSelection(candidate)
        showEditResult(changed, '应用修改')
      } catch (error) { compositionWorkspace.cancelPreview(candidate.prepared); setStructure(null); throw error }
    }, candidate.fillCopy ? '采用填充复制' : '采用候选')
  }
  const openMenu = (point: PointMm, hits: string[], position: { x: number; y: number }, origin: HTMLElement) => {
    if (!project || audience !== 'gm' || !guard()) return
    const currentIds = selectionSession.getSnapshot(), retained = !!hits[0] && currentIds.includes(hits[0]), ids = hits.length && !retained ? [hits[0]] : [...currentIds]
    if (!retained && hits.length) selectionSession.set(ids)
    setMenu({ ...position, point, hits, ids, checkpoint: compositionWorkspace.checkpoint(), origin, blank: !hits.length })
  }
  const closeMenu = (restore = false) => { const origin = menu?.origin; setMenu(null); if (restore) requestAnimationFrame(() => origin?.isConnected && origin.focus({ preventScroll: true })) }
  const visibleCompleteProject = placedPreview?.project ?? generationPreview?.project ?? regionalPreview?.project ?? terrainLocalPreview?.project ?? terrainEditPreview?.project
    ?? (aiShown ? aiPreview!.project : terrainPreview?.project ?? structureRestore?.project ?? restore?.project ?? structure?.prepared.project ?? completeProject)
  const canInspectPreview = !!visibleCompleteProject && visibleCompleteProject !== completeProject && audience === 'gm' && !terrainEditCanvas
  const canvasSelection = canInspectPreview ? candidateSelection : selectionSession
  useEffect(() => { candidateSelection.set([]) }, [visibleCompleteProject, candidateSelection])
  const renderProject = (audience === 'gm' && visibleCompleteProject === completeProject ? placement?.catalog : undefined) ?? visibleCompleteProject
  const obliqueBundle = useMemo(() => renderProject ? toBundle(renderProject) : null, [renderProject])
  const visibleProject = useMemo(() => renderProject ? domainProject(renderProject) : null, [renderProject])
  const visibleFloorId = visibleProject && visibleProject.document.sceneId !== completeProject?.document.sceneId
    ? defaultDisplayFloorId(visibleProject.document) ?? '' : activeFloorId
  const visibleFloor = visibleProject?.document.floors[visibleFloorId]
  const viewBounds = visibleProject && visibleFloor ? resolveFloorOutput(visibleProject.document, visibleFloorId).boundsMm : undefined
  const gridForView = visibleFloor?.mapGrid
  const viewBoundsLabel = viewBounds && visibleProject ? gridForView
    ? `${Number((viewBounds.width / gridForView.sizeMm).toFixed(2))} × ${Number((viewBounds.height / gridForView.sizeMm).toFixed(2))} 格 · 出图范围`
    : `${formatDistanceMm(viewBounds.width, visibleProject.document.units.display)} × ${formatDistanceMm(viewBounds.height, visibleProject.document.units.display)} · 固定范围`
    : '二维俯视'
  const viewFloors = completeProject ? visibleMapFloors(completeProject.document) : []
  const activeGeneration = domainOperations.active()
  const preparingDomain = activeGeneration?.phase === 'preparing' && activeGeneration.domain !== 'local' ? activeGeneration.domain : null
  const activeGenerationState = activeGeneration && domainOperationState[activeGeneration.domain]
  const drawingState = activeGenerationState?.drawing ? activeGenerationState : terrain.state.generation
  const drawingHasCandidate = drawingState.phase === 'review'
    && visibleCompleteProject === (placedPreview?.project ?? drawingState.preview.project)
  const generationDrawing = active && audience === 'gm' && (drawingState.phase === 'preparing' || drawingHasCandidate)
    && drawingState.drawing?.token !== finishedDrawing ? drawingState.drawing : undefined
  const previewedPartition = audience === 'player' && partitionView?.sceneId === visibleProject?.document.sceneId && partitionView
    ? visibleProject?.document.regions[partitionView.id] : undefined
  const partitionOutline = previewedPartition?.kind === 'partition' && previewedPartition.visibility === 'public' && previewedPartition.floorId === visibleFloorId
    ? previewedPartition.boundaryMm : undefined
  const sightOverlay = useMemo(() => {
    if (!renderProject || !activeSight?.origin || activeSight.floorId !== visibleFloorId || renderProject.document.sceneId !== activeSight.sceneId) return undefined
    try {
      const projection = audience === 'gm' ? projectEditorScene(renderProject.document, { floorId: visibleFloorId, hiddenLayerIds: renderHiddenLayers }, renderProject.appearance)
        : projectScene(renderProject.document, 'player', renderProject.appearance, { floorId: visibleFloorId })
      if (projection.limitations.length) return { error: '请先处理当前预览的覆盖问题。' }
      const boundary = previewSight(projection, activeSight.origin)
      return boundary ? { origin: activeSight.origin, boundary } : { error: '临时视点位于玩家遮罩内。' }
    } catch { return { error: '此处遮挡过密，暂时无法计算临时视野。' } }
  }, [activeSight, renderProject, visibleFloorId, audience, renderHiddenLayers])
  const baseMapPreview = terrainPreview?.continuationSource && !placedPreview ? terrainPreview : undefined
  const baseMapGenerationBudget = terrainPreview?.continuationSource?.response.generationBudget
  const authoringProject = baseMapPreview?.project ?? completeProject
  const authoringLayerId = authoringProject?.document.userLayers[currentLayerId] ? currentLayerId : Object.keys(authoringProject?.document.userLayers ?? {})[0] ?? ''
  const canPrepareAuthoring = () => {
    if (!baseMapPreview) return guard()
    if (terrainOperations.getSnapshot().generation.preview !== baseMapPreview || baseMapPreview.checkpoint !== compositionWorkspace.checkpoint()) return false
    const reason = terrainTransitionReason('generation')
    if (reason) { setMessage(reason); return false }
    return true
  }
  const savedArtStyle = useMemo(() => completeProject?.document.artStyle ?? defaultSceneArtStyle(), [completeProject?.document.artStyle])
  const pendingArtStyle = artStyleDraft?.base === completeProject && renderProject === completeProject ? artStyleDraft?.value : undefined
  const comparison = audience === 'gm' && !atmosphereBypass && artStyleComparison?.base === completeProject && renderProject === completeProject
    ? artStyleComparison : null
  const alternatives = comparison?.mode === 'alternatives' ? comparison.sides : undefined
  const artStyleSide = comparison?.mode === 'alternatives' ? comparison.selectedSide : 'b'
  const artStylePreview = alternatives?.b ?? pendingArtStyle
  const artStyleA = alternatives?.a
  const editorSource = useMemo(() => obliqueBundle ? { bundle: obliqueBundle, hiddenLayerIds: renderHiddenLayers, atmosphereBypass } : undefined, [obliqueBundle, renderHiddenLayers, atmosphereBypass])
  const structuredArt = useMemo(() => {
    if (!completeProject || sidebar !== 'visual' || visualTab !== 'artStyle' || audience !== 'gm') return null
    try {
      let guide = false, svg = false
      for (const floor of floorDisplayStack(completeProject.document, activeFloorId)) {
        const drawing = projectEditorScene(completeProject.document, { floorId: floor.id, hiddenLayerIds: renderHiddenLayers }, completeProject.appearance)
        for (const id of artStyleArtworkIds(drawing)) {
          const kind = artStyleSource(completeProject.document.assets[id], completeProject.authoringSources[id], CURRENT_ART_STYLE_PAINT_VERSION)
          if (kind === 'svg') svg = true
          else if (kind) guide = true
        }
        if (guide && svg) break
      }
      return { guide, svg }
    } catch { return null }
  }, [completeProject, sidebar, visualTab, audience, activeFloorId, renderHiddenLayers])
  const editMapArtStyle = (value: SceneArtStyle) => {
    if (!completeProject || !guard('artStyleForm')) return
    setAtmosphereBypass(false)
    if (equalCheckedJson(value, savedArtStyle)) {
      setArtStyleDraft(null); finishFormDraft('artStyleForm')
    } else {
      setArtStyleDraft({ base: completeProject, value }); markFormDraft('artStyleForm')
    }
  }
  const editArtStyle = (value: SceneArtStyle, side?: ArtStyleSide) => {
    if (comparison?.mode !== 'alternatives') { editMapArtStyle(value); return }
    if (!guard('artStyleForm')) return
    setArtStyleComparison({ ...comparison, sides: { ...comparison.sides, [side ?? comparison.selectedSide]: value } })
  }
  const toggleArtComparison = (mode: ArtStyleComparisonSession['mode']) => {
    if (!completeProject || !guard('artStyleForm')) return
    if (comparison?.mode === mode) { closeArtComparison(); return }
    setAtmosphereBypass(false)
    if (mode === 'baseline') { setArtStyleComparison({ base: completeProject, mode }); enterCanvas(); return }
    const current = pendingArtStyle ?? savedArtStyle
    const keepCurrent = current.active === 'both' || enabledArtStylePresets(current.active).includes('lineArt')
    const sideA: SceneArtStyle = keepCurrent ? current : { ...current, active: 'handDrawn' }
    const sideB: SceneArtStyle = { ...current, active: 'tea' }
    setPaintedArtStyleA(undefined)
    setArtStyleComparison({ base: completeProject, mode, sides: { a: sideA, b: sideB }, selectedSide: 'b' })
  }
  const chooseArtStyleSide = (side: ArtStyleSide) => {
    setArtStyleComparison(current => current?.mode === 'alternatives' ? { ...current, selectedSide: side } : current)
  }
  const artStyleToAdopt = alternatives?.[artStyleSide] ?? pendingArtStyle
  const artStyleAdoptionReady = artStylePreview !== undefined && artStylePreview === paintedArtStyle && (!alternatives || alternatives.a === paintedArtStyleA)
  const adoptArtStyle = () => {
    if (!completeProject || !artStyleToAdopt || !artStyleAdoptionReady || !guard('artStyleForm')) return
    if (equalCheckedJson(artStyleToAdopt, savedArtStyle)) { cancelArtStyle(); return }
    void action(async () => {
      if (compositionWorkspace.getState().project !== completeProject) throw new Error('工程已更新，请重新预览画风。')
      const candidate = await compositionWorkspace.preview([{ type: 'setSceneArtStyle', style: artStyleToAdopt }])
      try { await compositionWorkspace.adoptPreview(candidate) }
      catch (error) { compositionWorkspace.cancelPreview(candidate); throw error }
      cancelArtStyle()
      showTransientMessage('已更新画风（Ctrl+Z 可撤销）')
    }, '画风未采用', '正在校验并采用画风…')
  }
  const pointHitTest = useMemo(() => {
    if (!visibleCompleteProject) return undefined
    const hit = hitTestLayers(visibleCompleteProject.document, hiddenIds)
    if (sidebar === 'outdoor') return hit
    return (...args: Parameters<typeof hit>) => hit(...args).filter(id => id !== canvasGroundId(visibleFloorId))
  }, [visibleCompleteProject, hiddenIds, visibleFloorId, sidebar])
  const boundsSelector = useMemo(() => {
    if (!visibleCompleteProject) return undefined
    const select = selectInBoundsLayers(visibleCompleteProject.document, hiddenIds)
    return (...args: Parameters<typeof select>) => {
      const result = select(...args)
      return { ...result, ids: result.ids.filter(id => id !== canvasGroundId(visibleFloorId)) }
    }
  }, [visibleCompleteProject, hiddenIds, visibleFloorId])
  const selectionGeometry = useMemo(() => visibleCompleteProject ? selectionGeometryLayers(visibleCompleteProject.document, hiddenIds) : undefined, [visibleCompleteProject?.document, hiddenIds])
  const selectionSummaryReader = useMemo(() => visibleCompleteProject ? summarizeSelectionLayers(visibleCompleteProject.document, hiddenIds) : undefined, [visibleCompleteProject?.document, hiddenIds])
  const selectLayer = (layerId: string) => {
    if (!completeProject || !project || !boundsSelector || audience !== 'gm' || effectiveHiddenLayers.has(layerId) || !guard()) return
    const boxes = [project.document.exportBoundsMm, ...Object.values(project.document.floors).map(floor => floor.boundsMm)]
    const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y))
    const right = Math.max(...boxes.map(box => box.x + box.width)), bottom = Math.max(...boxes.map(box => box.y + box.height))
    const found = boundsSelector(project.document, { x, y, width: right - x, height: bottom - y }, 'intersect', { hiddenIds: scopedHiddenEntities(completeProject.document, hiddenIds, layerId), memberMode })
    setMenu(null); selectionSession.set(found.ids); inspect('selection')
    setMessage(`已选择本层 ${found.ids.length} 个对象；排除锁定 ${found.excludedLocked} 个。`)
  }
  const exportImage = (targetAudience: 'gm' | 'player', partitionId?: string, imageOptions?: MapImageOptions) => {
    if (!completeProject) return
    void action(() => fileController.exportImage({ ...imageOptions, project: completeProject, audience: targetAudience, floorId: activeFloorId, partitionId }, showTransientMessage),
      '导出地图图片', `正在生成${targetAudience === 'gm' ? '主持人' : '玩家'}地图…`)
  }
  const exportAllPlayerFloors = (options: MapImageOptions) => {
    if (!completeProject) return
    void action(async () => {
    showTransientMessage(await fileController.exportAllPlayerFloors(completeProject, options))
    }, '导出全部楼层', '正在逐层生成玩家地图…')
  }
  const canFinishCanvas = (completing: readonly WorkspaceDraft[]) => active && audience === 'gm' && !catalogBusy
    && !document.querySelector('[role="dialog"],[role="menu"],.workspace-help[open],.workspace-export-menu[open]') && guard(completing)
  const startAutomaticRoad = (settings: AutomaticRoadSettings, existing?: Path) => {
    if (!completeProject || audience !== 'gm' || !guard(existing ? undefined : 'outdoorForm')) return
    const document = completeProject.document, layerId = existing ? document.entityLayers[existing.id] : currentLayerId
    const layer = document.userLayers[layerId]
    if (settings.floorId !== activeFloorId || layer?.floorId !== settings.floorId || layer.editLocked || effectiveHiddenLayers.has(layerId)
      || existing && effectiveEditLocked(document, existing.id)) { setMessage('请选择当前楼层可见且未锁定的道路图层。'); return }
    setOutdoorSketch({ kind: 'polyline', purpose: 'path', points: existing?.automaticRoute?.fixedPointsMm ?? [], cursor: null,
      automaticRoad: { ...settings, document, layerId, id: existing?.id ?? `path-${newId()}`, existing } })
    setMessage(null)
    closeReliefBrush()
    enterCanvas()
  }
  const automaticRoad = useAutomaticRoad(outdoorSketch, setOutdoorSketch, completeProject?.document, (commands, description, id) => {
    if (canFinishCanvas(['outdoorSketch', 'outdoorForm'])) previewOutdoor(commands, description, id)
  })
  const updateExtension = (changes: Partial<Pick<RoomExtensionDraft, 'wall' | 'depthMm' | 'purpose'>>) =>
    setSketch(current => current?.kind === 'extension' ? { ...current, ...changes } : current)
  const previewExtension = (depthMm: number) => {
    if (!completeProject || !extension?.wall || !canFinishCanvas(['sketch'])) return
    if (extension.document !== compositionWorkspace.getState().project?.document || currentLayerId !== extension.layerId) {
      setSketch(null); setMessage('工程或绘制图层已改变，请重新选择扩建外墙。'); return
    }
    if (!Number.isSafeInteger(depthMm) || depthMm <= 0) { setMessage('请向房间外侧取点，或输入大于零的进深。'); return }
    const room = completeProject.document.rooms[extension.roomId], wall = extension.wall
    updateExtension({ depthMm })
    previewBuilding([{ type: 'createRoom', id: newId(), floorId: room.floorId, layerId: currentLayerId, boundaryMm: extensionBoundary(wall, depthMm),
      purpose: extension.purpose, thicknessMm: wall.thicknessMm, supportRef: room.supportRef, visibility: room.visibility,
      wallHeightMm: completeProject.document.walls[wall.id]?.heightMm ?? defaultBuildingWallHeight([room.purpose, extension.purpose]),
      ...(room.floorStyle ? { materialRef: room.floorStyle.base.materialRef } : {}) }], `沿${room.purpose || '房间'}外墙新建${extension.purpose || '房间'}`, { ...extension, depthMm })
  }
  const extensionTool: CanvasWorldTool | null = extension && completeProject && audience === 'gm' ? {
    kind: 'polygon', snapMm: 1, cursor: null, points: extension.wall && extension.depthMm > 0 ? extensionBoundary(extension.wall, extension.depthMm) : [],
    label: '沿外墙扩建 · Esc 退出',
    roomExtension: { walls: extension.walls, selectedId: extension.wall?.id, depthMm: extension.depthMm, chooseWall: (point, toleranceMm) => {
      const wall = extensionWallAt(extension.walls, point, toleranceMm)
      if (wall && wall.id !== extension.wall?.id) updateExtension({ wall, depthMm: extension.depthMm || 3000 })
      return !!wall
    } },
    onMove: point => {
      if (!extension.wall) return
      const depthMm = extensionDepth(extension.wall, point, completeProject.document.units.snapMm)
      if (depthMm !== extension.depthMm) updateExtension({ depthMm })
    },
    onPoint: point => {
      if (extension.wall) previewExtension(extensionDepth(extension.wall, point, completeProject.document.units.snapMm))
      else setMessage('请先点击高亮的外墙，再向外取点。')
    },
    onFinish: () => previewExtension(extension.depthMm), onCancel: () => setSketch(null),
  } : null
  const buildingWorldTool = sketch && sketch.kind !== 'extension' && audience === 'gm' ? { ...sketch, snapMm: project?.document.units.snapMm ?? 100, onCancel: () => setSketch(null),
    label: sketch.kind === 'ruler' ? '量尺 · 点击两点 · Esc 退出' : '点击绘图 · Enter 完成 · Esc 退出',
    onFinish: sketch.kind === 'ruler' ? undefined : () => {
      if (!canFinishCanvas(['sketch', 'buildingForm'])) return
      const minimum = sketch.kind === 'rectangle' ? 2 : 3
      if (sketch.points.length < minimum) { setMessage(`${sketch.kind === 'rectangle' ? '矩形房间需要 2 个角点' : '多边形房间至少需要 3 个顶点'}，当前 ${sketch.points.length} 点；请继续取点。`); return }
      if (finishBuilding) finishBuilding('finish')
      else setMessage('请检查建筑设置和当前图层的编辑锁。')
    },
    onPoint: (point: PointMm) => setSketch(current => {
      if (!current || current.kind === 'extension') return current
      const points = current.kind !== 'polygon' && current.kind !== 'orthogonal' && current.points.length >= 2 ? [point] : [...current.points, point]
      return { ...current, points, cursor: null }
    }), onMove: (point: PointMm) => setSketch(current => current && current.kind !== 'extension' && !(!['polygon', 'orthogonal'].includes(current.kind) && current.points.length >= 2) ? { ...current, cursor: point } : current),
  } : null
  const openingWorldTool = openingTool && audience === 'gm' ? { kind: 'polyline' as const, points: [], cursor: null, snapMm: 1, label: '点击墙面放置门窗 · Escape 退出', onMove: () => {}, onCancel: () => setOpeningTool(null), onPoint: (point: PointMm) => {
    if (!completeProject) return
    try {
      const attachment = openingAtPoint(completeProject.document, point, openingTool.widthMm, scopedHiddenIds)
      const vertical = defaultOpeningHeight(completeProject.document.walls[attachment.wallId], openingTool.kind)
      const presentation = wideDoorPresentation(openingTool.kind, attachment.widthMm)
      previewBuilding([{ type: 'addOpening', id: newId(), ...attachment, kind: openingTool.kind, vertical, state: 'closed', locked: false, secret: false, revealed: false, layerId: currentLayerId,
        ...(presentation ? { presentation } : {}) }], `新增${openingTool.kind === 'door' ? '门' : '窗'}`, 'openingTool')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  } } : null
  const cancelElevation = () => { elevationEpoch.current++; setElevationSession(null); finishFormDraft('elevationForm', true); setMessage('已取消高程草稿，工程未修改。') }
  const elevationFresh = !!elevationSession && elevationSession.document === completeProject?.document && elevationSession.checkpoint === compositionWorkspace.checkpoint()
  const elevationWorldTool: CanvasWorldTool | null = elevationSession && elevationFresh && !busy && !editingBlocked && !catalogDetailOpen && sidebar === 'outdoor' && detailMode === 'elevation' && elevationSession.state.mode !== 'idle' && audience === 'gm' ? {
    kind: 'polyline', points: [], cursor: null, snapMm: 1,
    label: elevationSession.state.mode === 'elevate' ? `整面高程 ${elevationSession.state.targetElevationMm} mm · 滚轮升降 · Esc 取消` : '点击地面取高 · Esc 取消',
    elevation: { mode: elevationSession.state.mode, scopeMm: elevationSession.state.mode === 'elevate' && completeProject?.document.terrainAreas[elevationSession.ids[0]] ? terrainPoints(completeProject.document.terrainAreas[elevationSession.ids[0]]) : undefined, onStep: direction => setElevationSession(current => {
      if (!current || current.document !== compositionWorkspace.getState().project?.document || current.checkpoint !== compositionWorkspace.checkpoint()) return current
      try { return { ...current, state: stepTerrainElevation(current.state, direction) } } catch { return current }
    }) }, onMove: () => {}, onCancel: cancelElevation,
    onPoint: point => {
      if (elevationSession.state.mode !== 'sample' || !completeProject) return
      try {
        const floorId = completeProject.document.terrainAreas[elevationSession.ids[0]]?.floorId ?? completeProject.document.userLayers[currentLayerId]?.floorId
        if (!floorId) throw new Error('请先选择当前地形楼层。')
        const sample = sampleTerrainElevation(completeProject.document, floorId, point)
        setElevationSession(current => current ? { ...current, state: { ...current.state, targetElevationMm: sample.elevationMm, mode: 'idle' } } : current)
        setMessage(`已读取「${createEntityLabeler(completeProject.document)(sample.surfaceRef.id)}」高程 ${sample.elevationMm} mm；仅设置工具参数。`)
      } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    },
  } : null
  const cancelSculpt = () => { sculptEpoch.current++; setSculptSession(null); finishFormDraft('sculptForm', true); setMessage('已取消局部高程草稿，工程未修改。') }
  const sculptFresh = !!sculptSession && sculptSession.document === completeProject?.document && sculptSession.checkpoint === compositionWorkspace.checkpoint()
  const sculptWorldTool: CanvasWorldTool | null = sculptSession && sculptFresh && !busy && !editingBlocked && !catalogDetailOpen && sidebar === 'outdoor' && detailMode === 'sculpt' && sculptSession.state.mode === 'polygon' && audience === 'gm' ? {
    kind: 'polygon', points: sculptSession.state.points, cursor: sculptSession.state.cursor, snapMm: project?.document.units.snapMm ?? 100,
    label: '绘制台地或洼地范围 · Enter 完成 · Esc 取消',
    onCancel: cancelSculpt,
    onPoint: point => setSculptSession(current => current && current.document === compositionWorkspace.getState().project?.document && current.checkpoint === compositionWorkspace.checkpoint() ? { ...current, state: { ...current.state, points: [...current.state.points, point], cursor: null } } : current),
    onMove: point => setSculptSession(current => current ? { ...current, state: { ...current.state, cursor: point } } : current),
    onClearCursor: () => setSculptSession(current => current ? { ...current, state: { ...current.state, cursor: null } } : current),
    onFinish: () => { if (canFinishCanvas(['sculptForm'])) finishSculpt?.() },
  } : null
  const templateSketch = templatePlacement && completeProject ? sceneTemplatePlacementSketch(completeProject.document, templatePlacement.sketch, templatePlacement.placement) : null
  const rotateTemplate = () => setTemplatePlacement(current => current ? { ...current, placement: { ...current.placement, quarterTurns: ((current.placement.quarterTurns + 1) % 4) as 0 | 1 | 2 | 3 } } : null)
  const templateWorldTool: CanvasWorldTool | null = templatePlacement && templateSketch && audience === 'gm' && !busy && !editingBlocked ? {
    kind: 'polygon', points: [], cursor: null, snapMm: completeProject?.document.units.snapMm ?? 100,
    label: `模板「${templatePlacement.entry.name}」· 点击放置 · R 旋转 · Esc 退出`,
    template: { ...templateSketch, onRotate: rotateTemplate }, onCancel: cancelTemplatePlacement,
    onMove: anchorMm => setTemplatePlacement(current => current?.follow ? { ...current, placement: { ...current.placement, anchorMm } } : current),
    onPoint: anchorMm => {
      try { compositionWorkspace.assertCheckpoint(templatePlacement.checkpoint) } catch (error) { setMessage(String(error)); cancelTemplatePlacement(); return }
      const placement = { ...templatePlacement.placement, anchorMm }
      setTemplatePlacement(current => current ? { ...current, placement } : null)
      void previewSceneTemplate(templatePlacement.entry, placement, new AbortController().signal).catch(error => setMessage(`模板未放置：${String(error)}`))
    },
  } : null
  const beginSightSketch = (id: string) => {
    if (!completeProject?.document.props[id] || audience !== 'gm' || !guard()) return
    setSightSketch({ id, points: [], cursor: null })
    enterCanvas()
  }
  const finishSightSketch = () => {
    const prop = sightSketch && completeProject?.document.props[sightSketch.id]
    if (!prop || !sightSketch || !canFinishCanvas(['outdoorSketch'])) return
    if (sightSketch.points.length < 2) { setMessage('遮挡线至少需要两个点。'); return }
    preview([{ type: 'setPropSightOccluder', id: prop.id, component: {
      id: prop.sightOccluder?.id ?? `sight-${crypto.randomUUID()}`,
      pointsLocalMm: sightSketch.points.map(point => attachmentLocalPoint(point, prop)),
      visibility: prop.sightOccluder?.visibility ?? 'public',
    } }], '绘制物件的视线遮挡线')
  }
  const sightWorldTool = sightSketch && audience === 'gm' ? {
    kind: 'polyline' as const, points: sightSketch.points, cursor: sightSketch.cursor, snapMm: 1,
    label: '点击绘制遮挡线 · Enter 完成',
    onPoint: (point: PointMm) => {
      const previous = sightSketch.points.at(-1)
      if (previous?.x === point.x && previous.y === point.y) return
      if (sightSketch.points.length >= SIGHT_OCCLUDER_POINT_LIMIT) { setMessage('遮挡线最多 32 个点。'); return }
      setSightSketch({ ...sightSketch, points: [...sightSketch.points, point], cursor: null })
    },
    onMove: (point: PointMm) => setSightSketch(current => current ? { ...current, cursor: point } : null),
    onClearCursor: () => setSightSketch(current => current ? { ...current, cursor: null } : null),
    onCancel: () => setSightSketch(null),
    onFinish: finishSightSketch,
  } : null
  const sightViewTool: CanvasWorldTool | null = activeSight && !activeSight.origin && audience === 'gm' ? {
    kind: 'polyline', points: [], cursor: null, snapMm: 1, label: '点击画布放置临时视点 · Escape 退出',
    onPoint: origin => setSightView({ ...activeSight, origin }), onMove: () => {}, onCancel: () => setSightView(null),
  } : null
  const pipePortWorldTool: CanvasWorldTool | null = pipePortTool && audience === 'gm' ? {
    kind: 'polyline', points: [], cursor: null, snapMm: 1, label: `点击画布标记${pipePortLabels[pipePortTool.port]} · Escape 退出`,
    onPoint(point) {
      const prop = completeProject?.document.props[pipePortTool.id]
      if (!prop || !canFinishCanvas(['outdoorSketch'])) return
      const ports = { ...prop.pipePorts, [pipePortTool.port]: attachmentLocalPoint(point, prop) }
      preview([{ type: 'setPropPipePorts', id: prop.id, ports }], `标记${pipePortLabels[pipePortTool.port]}`)
    }, onMove: () => {}, onCancel: () => setPipePortTool(null),
  } : null
  const finishScatterClearing = () => {
    if (!scatterClearing || !canFinishCanvas(['outdoorSketch', 'outdoorInspector'])) return
    if (scatterClearing.points.length < 3) { setMessage('留空区至少需要三个顶点。'); return }
    const { id, reason, points } = scatterClearing
    previewOutdoor([{ type: 'upsertScatterExclusion', groupId: id, clearGenerated: true, exclusion: { id: newId(), boundaryMm: points, reason } }], '圈定散布留空区', id, 'outdoorInspector')
  }
  const clearingTool: CanvasWorldTool | null = scatterClearing && audience === 'gm' ? {
    ...scatterClearing, kind: 'polygon', snapMm: completeProject?.document.units.snapMm ?? 100,
    label: '点击画布圈出留空区 · Enter 预览 · Escape 退出',
    onPoint: point => setScatterClearing(current => current ? { ...current, points: [...current.points, point], cursor: null } : null),
    onMove: cursor => setScatterClearing(current => current ? { ...current, cursor } : null),
    onClearCursor: () => setScatterClearing(current => current ? { ...current, cursor: null } : null),
    onCancel: () => setScatterClearing(null), onFinish: finishScatterClearing,
  } : null
  const lightPlacementTool = audience === 'gm' && sidebar === 'visual' && visualTab === 'light' && !catalogDetailOpen ? lightCanvasTool : null
  const generationScopeTool: CanvasWorldTool | null = generationPick && completeProject && audience === 'gm' ? {
    kind: 'rectangle', points: generationPick.first ? [generationPick.first] : [], cursor: generationPick.cursor ?? null,
    label: '生成范围', snapMm: completeProject.document.units.snapMm,
    onMove: cursor => setGenerationPick(current => current ? { ...current, cursor } : null),
    onPoint: point => {
      const first = generationPick.first
      if (!first) { setGenerationPick({ first: point, cursor: point }); return }
      const width = Math.abs(point.x - first.x), height = Math.abs(point.y - first.y)
      if (width < 1000 || height < 1000) { setMessage('生成范围宽和高至少一米，请重新点选第二个角。'); return }
      setGenerationBounds({ x: Math.min(point.x, first.x), y: Math.min(point.y, first.y), width, height })
      setGenerationPick(null); setMessage(null); setGenerationDialogOpen(true)
    },
    onCancel: () => { setGenerationPick(null); setGenerationDialogOpen(true) },
  } : null
  const endTerrainGuidePick = () => { setTerrainGuidePick(undefined); setMessage(null); setGenerationDialogOpen(true) }
  const terrainGuideTool: CanvasWorldTool | null = terrainGuidePick && generationSize && completeProject && audience === 'gm' ? {
    kind: terrainGuidePick.mode === 'river-line' ? 'polyline' : 'rectangle',
    points: terrainGuidePick.points, cursor: terrainGuidePick.cursor,
    label: { 'river-frame': '河道长方形 · 点选对角', 'river-line': '河道走向 · 沿上游到下游取点 · Enter 完成',
      'woodland-frame': '林地范围 · 点选对角' }[terrainGuidePick.mode],
    snapMm: completeProject.document.units.snapMm,
    onMove: cursor => setTerrainGuidePick(current => current && { ...current, cursor }),
    onClearCursor: () => setTerrainGuidePick(current => current && { ...current, cursor: null }),
    onPoint: point => {
      const { x, y, width, height } = generationSize
      if (point.x < x || point.y < y || point.x > x + width || point.y > y + height) {
        setMessage('请在当前生成范围内取点。')
        return
      }
      const { mode, points } = terrainGuidePick, first = points[0]
      if (mode === 'river-line' || !first) {
        if (points.some(previous => previous.x === point.x && previous.y === point.y)) return
        if (points.length >= TERRAIN_RIVER_GUIDE.maxPoints) { setMessage('河道走向已到 24 点，按 Enter 完成。'); return }
        setTerrainGuidePick({ mode, points: [...points, point], cursor: null })
        return
      }
      try {
        if (mode === 'river-frame') {
          const river = riverGuideFromCorners(first, point)
          setTerrainGuide(guide => ({ ...guide, river }))
        } else {
          const bounds = rectangleFromPoints(first, point)
          if (bounds.width < 1000 || bounds.height < 1000) throw new Error('林地长方形的宽和高至少一米。')
          const woodland = { boundaryMm: rectanglePoints(bounds) }
          setTerrainGuide(guide => ({ ...guide, woodland }))
        }
        endTerrainGuidePick()
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error))
      }
    },
    onFinish: terrainGuidePick.mode === 'river-line' ? () => {
      if (terrainGuidePick.points.length < 2) { setMessage('先沿上游到下游点选至少两个不同的点。'); return }
      setTerrainGuide(guide => ({ ...guide, river: {
        ...(guide?.river?.widthMm === undefined ? {} : { widthMm: guide.river.widthMm }),
        centerlineMm: terrainGuidePick.points,
      } }))
      endTerrainGuidePick()
    } : undefined,
    onCancel: endTerrainGuidePick,
  } : null
  const canvasWorldTool = terrainGuideTool ?? generationScopeTool ?? extensionTool ?? templateWorldTool ?? sculptWorldTool ?? elevationWorldTool ?? openingWorldTool ?? lightPlacementTool ?? terrainEditCanvas?.scopeTool ?? sightWorldTool ?? pipePortWorldTool ?? clearingTool ?? sightViewTool ?? (automaticRoad && audience === 'gm' ? automaticRoad.pending ? null : automaticRoad.canvas : outdoorSketch && audience === 'gm' ? {
    kind: outdoorSketch.kind, points: outdoorSketch.points, cursor: outdoorSketch.cursor,
    road: outdoorSketch.purpose === 'path' ? roadSettings ?? undefined : undefined,
    roadStroke: outdoorSketch.roadStroke && roadStrokeSettings ? { settings: roadStrokeSettings, onEnd: (points: PointMm[], drawnSupports: SurfaceRef[]) => {
      setOutdoorSketch(current => current?.roadStroke ? { ...current, points, drawnSupports, cursor: null } : current)
    } } : undefined,
    snapMm: project?.document.units.snapMm ?? 100, label: outdoorSketch.roadStroke ? '按住拖画道路 · Enter 预览' : '室外草图 · 逐点取坐标 · Enter 预览 · Escape 退出',
    onFinish: () => {
      if (!canFinishCanvas(['outdoorSketch', 'outdoorForm'])) return
      const minimum = outdoorSketch.kind === 'polyline' ? 2 : 3
      if (outdoorSketch.points.length < minimum) { setMessage(`${minimum === 2 ? '道路和连接至少需要 2 个点' : '地形和区域至少需要 3 个顶点'}，当前 ${outdoorSketch.points.length} 点；请继续取点。`); return }
      if (finishOutdoor) finishOutdoor()
      else setMessage('室外设置或当前图层尚不可预览，请在地形面板检查参数与编辑锁。')
    },
    onCancel: () => setOutdoorSketch(null), onPoint: (point: PointMm) => setOutdoorSketch(current => current ? { ...current, points: current.purpose === 'connection' && current.points.length >= 2 ? [point] : [...current.points, point], cursor: null } : current),
    onMove: (point: PointMm) => setOutdoorSketch(current => current ? { ...current, cursor: point } : current),
    onClearCursor: () => setOutdoorSketch(current => current ? { ...current, cursor: null } : current),
  } : buildingWorldTool)
  const transitionReason = workspaceTransitionReason(transient())
  const exportBlockedReason = !completeProject ? '请先新建或打开工程，再导出地图或备份。'
    : busy || editingBlocked ? transitionReason ?? '当前操作尚未结束，请等待完成，或采用/取消候选后再导出。' : null
  const openLayers = () => openResources('scene')
  const changeSelectionView = (change: () => void) => { if (guard()) { change(); setMessage(null) } }
  const panelKey = `${completeProject?.document.sceneId ?? 'empty'}-${sessionGeneration}-${activeFloorId}`
  const changeFloor = (floorId: string) => {
    const scene = compositionWorkspace.getDocument()
    if (!scene?.floors[floorId] || mapBasisFloors(scene).has(floorId) || floorId === activeFloorId || !guard()) return false
    focusMapFloor(floorId)
    setMessage(`当前楼层：${scene.floors[floorId].name}。编辑、预览和PNG使用此层。`)
    return true
  }
  const focusMapFloor = (floorId: string) => {
    const scene = compositionWorkspace.getDocument()!
    setFloorFocus(undefined); setChosenFloorId(floorId); setCurrentLayerId(Object.values(scene.userLayers).find(layer => layer.floorId === floorId)?.id ?? '')
    selectionSession.set([]); setInspectedLayerId(''); setSoloLayerId(null); setCurrentOnly(false); setMenu(null); clipboard.current = null
  }
  const navigateEntrance = (floorId: string, positionMm: PointMm) => {
    if (!completeProject || !guard()) return
    if (floorId !== activeFloorId) changeFloor(floorId)
    setFloorFocus({ floorId, sceneId: completeProject.document.sceneId, positionMm, sequence: performance.now() })
    setMessage(`入口定位：${completeProject.document.floors[floorId].name} (${positionMm.x}, ${positionMm.y}) mm。`)
  }
  const changeMap = (commands: CompositionCommand[], selectFloor?: string, referenceFloor?: string) => {
    if (!guard()) return
    void action(async () => {
      const checkpoint = compositionWorkspace.checkpoint()
      await compositionWorkspace.execute(commands)
      if (selectFloor) {
        focusMapFloor(selectFloor)
        setMapReturn([])
        if (referenceFloor) setMapUnderlay({ sceneId: compositionWorkspace.getDocument()!.sceneId, floorId: selectFloor, referenceId: referenceFloor })
      }
      showEditResult(compositionWorkspace.checkpoint() !== checkpoint, '更新地图')
    }, '地图修改未应用', '正在检查地图修改…')
  }
  const mapScene = completeProject?.document
  const activeMapPick = mapPick?.checkpoint === compositionWorkspace.checkpoint() ? mapPick : null
  const activeMapReturn = mapReturn.at(-1)
  const mapUnderlayId = mapUnderlay?.sceneId === mapScene?.sceneId && mapUnderlay?.floorId === activeFloorId ? mapUnderlay?.referenceId : undefined
  const mapEntries = mapScene?.mapLayout && audience === 'gm'
    ? mapDepartures(mapScene, activeFloorId).filter(entry => !entry.anchor || !scopedHiddenIds.has(entry.anchor.id)) : []
  const pendingMapEntries = mapScene && audience === 'gm' ? Object.values(mapScene.mapLayout?.instances ?? {}).flatMap(instance => {
    const departure = instance.departure
    if (departure?.floorId !== activeFloorId || departure.anchor && scopedHiddenIds.has(departure.anchor.id)) return []
    const pointMm = mapEndpointPosition(mapScene, departure)
    return pointMm ? [{ id: instance.id, name: instance.name, pointMm, anchor: departure.anchor, targetName: instance.name }] : []
  }) : []
  const openMapInstance = (id: string) => {
    if (!guard()) return
    void action(async () => {
      const previous = compositionWorkspace.getDocument()!, previousInstance = previous.mapLayout?.instances?.[id]
      if (!previousInstance) throw new Error('地点实例已不存在。')
      if (!previousInstance.levels) await compositionWorkspace.execute([{ type: 'openMapInstance', id }])
      const scene = compositionWorkspace.getDocument()!, instance = scene.mapLayout!.instances![id]
      const floorId = instance.levels?.[instance.arrivalLevel]?.floorId
      if (!floorId) throw new Error('没有可打开的抵达楼层。')
      focusMapFloor(floorId)
      const link = scene.mapLayout!.links[copiedMapId(id, 'entrance')]
      if (link && link.from.floorId === activeFloorId) {
        const point = mapEndpointPosition(previous, link.from)
        if (point) setMapReturn(history => [...history.filter(step => step.sceneId === scene.sceneId).slice(-31), { sceneId: scene.sceneId, floorId: activeFloorId, point }])
      }
      if (link) setFloorFocus({ floorId, sceneId: scene.sceneId, positionMm: link.to.pointMm, sequence: performance.now() })
      closeViewOptions()
    }, '打开实例')
  }
  const assignMapBasis = (basisId: string, versionId: string, arrivalLevel: string, name: string) => {
    if (!mapScene) return
    const ids = selectionSession.getSnapshot()
    const endpoint = mapEndpointAt(mapScene, activeFloorId, mapScene.floors[activeFloorId].boundsMm, ids)
    if (!endpoint.anchor || ids.length !== 1) { setMessage('请在当前地图选中一艘船、一道门或一处梯口。'); return }
    changeMap([{ type: 'assignMapBasis', id: newId(), name, basisId, versionId, arrivalLevel, departure: endpoint }])
  }
  const startMapLink = (intent: MapRouteIntent, from?: MapEndpoint) => {
    if (!mapScene || activeFloorId === intent.targetFloorId || !mapScene.floors[intent.targetFloorId] || mapBasisFloors(mapScene).has(intent.targetFloorId) || !guard()) return
    if (!from) {
      const selected = selectionSession.getSnapshot()
      if (selected.length === 1) {
        const candidate = mapEndpointAt(mapScene, activeFloorId, mapScene.floors[activeFloorId].boundsMm, selected)
        if (candidate.anchor) from = candidate
      }
    }
    setMapPick({ kind: 'link', route: intent, checkpoint: compositionWorkspace.checkpoint(), fromFloorId: activeFloorId,
      targetFloorId: intent.targetFloorId, ...(from ? { from } : {}) })
    if (from) changeFloor(intent.targetFloorId)
    closeViewOptions()
    enterCanvas()
  }
  const startMapAlignment = (targetFloorId: string) => {
    if (!guard()) return
    setMapPick({ kind: 'align', checkpoint: compositionWorkspace.checkpoint(), fromFloorId: activeFloorId, targetFloorId })
    closeViewOptions()
    enterCanvas()
  }
  const cancelMapPick = () => {
    setMapPick(null)
    if (activeMapPick && activeMapPick.fromFloorId !== activeFloorId) changeFloor(activeMapPick.fromFloorId)
  }
  const chooseMapPoint = (point: PointMm) => {
    if (!mapScene || !activeMapPick || !guard()) return
    const hit = pointHitTest?.(mapScene, point, Math.min(400, mapGrid(mapScene, activeFloorId).sizeMm / 4), { ...selectionOptions, memberMode: true }) ?? []
    const endpoint = mapEndpointAt(mapScene, activeFloorId, point, hit)
    if (!activeMapPick.from) {
      if (activeFloorId !== activeMapPick.fromFloorId) return
      setMapPick({ ...activeMapPick, from: endpoint })
      changeFloor(activeMapPick.targetFloorId)
      return
    }
    if (activeFloorId !== activeMapPick.targetFloorId) return
    setMapPick(null)
    if (activeMapPick.kind === 'align') {
      changeMap([{ type: 'alignMapLevels', moving: activeMapPick.from, fixed: endpoint }], activeMapPick.fromFloorId, activeMapPick.targetFloorId)
    } else {
      const { id, name, direction } = activeMapPick.route
      changeMap([{ type: 'setMapLink', link: { id, name, from: activeMapPick.from, to: endpoint, direction } }])
    }
  }
  const mapPickHint = activeMapPick?.kind === 'align'
    ? activeMapPick.from ? '点选参考层的对应落点。' : '点选当前层要对齐的梯口或位置。'
    : activeMapPick?.from ? '点选目标图的门、梯口或空地。' : '点选起点的门、梯口或空地。'
  const mapWorldTool: CanvasWorldTool | null = activeMapPick && audience === 'gm' && !editDisabled && !canvasWorldTool ? {
    kind: 'polyline', points: [], cursor: null, snapMm: 1,
    label: mapPickHint,
    onPoint: chooseMapPoint, onMove: () => {}, onCancel: cancelMapPick,
  } : null
  const mapCanvasTools: MapCanvasTools | undefined = mapScene?.mapMode === 'scene' && audience === 'gm' && renderProject === completeProject ? {
    entries: [...mapEntries.map(entry => ({ id: entry.link.id, name: entry.link.name, pointMm: entry.pointMm, anchor: entry.anchor, targetName: mapScene.floors[entry.targetFloorId].name })), ...pendingMapEntries],
    showEntries: showMapEntries,
    underlayId: mapUnderlayId,
    onDrop: (targetFloorId, point, hits) => startMapLink({ id: newId(), name: `通往${mapScene.floors[targetFloorId]?.name ?? '地图'}`.slice(0, 80), targetFloorId, direction: 'both' },
      mapEndpointAt(mapScene, activeFloorId, point, hits)),
    onFollow: id => {
      if (pendingMapEntries.some(entry => entry.id === id)) { openMapInstance(id); return }
      const entry = mapEntries.find(row => row.link.id === id)
      if (!entry || !guard() || !changeFloor(entry.targetFloorId)) return
      setMapReturn(history => [...history.filter(step => step.sceneId === mapScene.sceneId).slice(-31), { sceneId: mapScene.sceneId, floorId: activeFloorId, point: entry.pointMm }])
      setFloorFocus({ floorId: entry.targetFloorId, sceneId: mapScene.sceneId, positionMm: entry.targetMm, sequence: performance.now() })
    },
    onExpand: side => changeMap([{ type: 'expandMap', floorId: activeFloorId, side }]),
    onMoveUnderlay: (floorId, offsetMm) => changeMap([{ type: 'setMapLevelOffset', floorId, offsetMm }]),
  } : undefined
  const focusPartition = (id: string) => {
    if (!completeProject || scopedHiddenIds.has(id) || !guard()) return
    const region = completeProject.document.regions[id]
    if (!region || region.kind !== 'partition' || region.floorId !== activeFloorId) return
    const scope = pointsBounds(region.boundaryMm)
    select(id)
    setFloorFocus({ floorId: region.floorId, sceneId: completeProject.document.sceneId, scope, sequence: performance.now(),
      positionMm: { x: scope.x + scope.width / 2, y: scope.y + scope.height / 2 } })
  }
  const focusOutdoorBoundary = (form: 'outdoorInspector' | 'terrainContourForm', points: PointMm[]) => {
    if (!completeProject || !activeFloorId || !guard(form)) return
    enterCanvas()
    const scope = pointsBounds(points)
    setFloorFocus({ floorId: activeFloorId, sceneId: completeProject.document.sceneId, scope, sequence: performance.now(),
      positionMm: { x: scope.x + scope.width / 2, y: scope.y + scope.height / 2 } })
  }
  const previewPartition = (id: string) => {
    if (!completeProject || !guardAssetEditorDeparture() || !guard()) return
    try { resolvePartitionOutput(completeProject.document, id, 'player') }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return }
    focusPartition(id)
    setPartitionView({ id, sceneId: completeProject.document.sceneId })
    setAudience('player'); setGroundView(false); setAtmosphereBypass(false); setSelected(null)
  }
  const layerPanel = completeProject && audience === 'gm' ? <UserLayerPanel activeFloorId={activeFloorId} key={panelKey} scene={completeProject.document} session={selectionSession}
    currentLayerId={currentLayerId} inspectedLayerId={inspectedLayerId} onInspect={id => { if (id !== inspectedLayerId && formDrafts.appearanceForm) { setMessage('请先预览或取消当前图层外观草稿，再查看其他图层参数。'); return }; setInspectedLayerId(id); inspect('layer') }} hiddenLayerIds={hiddenLayerIds} soloLayerId={soloLayerId} currentOnly={currentOnly}
    disabled={editDisabled} onCurrent={id => { const layer = completeProject.document.userLayers[id]; if (layer.floorId !== activeFloorId) { changeFloor(layer.floorId); return }; changeSelectionView(() => setCurrentLayerId(id)) }}
    onHidden={id => changeSelectionView(() => setHiddenLayerIds(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next }))}
    onSolo={id => changeSelectionView(() => setSoloLayerId(current => current === id ? null : id))} onScope={value => changeSelectionView(() => setCurrentOnly(value))}
    moveRequest={layerMoveRequest} onSelectLayer={selectLayer} onCommand={commands => preview(commands, '修改图层')} onPreview={preview}/> : null
  const focusLibrary = useCallback(() => {
    const focus = libraryFocus.current
    if (!focus || !catalogBrowse.current) return
    libraryFocus.current = null
    if (focus.type === 'browse') catalogBrowse.current(focus.kind)
    else {
      setLibraryDressingOpen(true)
      if (libraryDressing.current) libraryDressing.current.open = true
      requestAnimationFrame(() => {
        if (libraryDressing.current) libraryDressing.current.open = true
        const control = shell.current?.querySelector<HTMLElement>('[aria-label="用途布置目标房间"]') ?? libraryDressing.current?.querySelector('summary')
        control?.scrollIntoView({ block: 'center' }); control?.focus({ preventScroll: true })
      })
    }
  }, [])
  const registerCatalogBrowse = useCallback((browse: typeof catalogBrowse.current) => {
    catalogBrowse.current = browse
    focusLibrary()
  }, [focusLibrary])
  useEffect(() => {
    if (sidebar !== 'library' || audience !== 'gm') { libraryFocus.current = null; return }
    if (libraryDressingOpen && libraryDressing.current && !libraryDressing.current.open) libraryDressing.current.open = true
  }, [sidebar, audience, libraryDressingOpen])
  const openFurnishing = () => {
    libraryFocus.current = { type: 'furnish' }
    setLibraryDressingOpen(true)
    openResources('library')
    focusLibrary()
  }
  const selectModule = (module: typeof sidebar) => {
    if (module === 'ai') setAiPanelOpened(true)
    if (module === 'generate' || module === 'scene' || module === 'library' || module === 'ai' || module === 'history') {
      if ((detailMode === 'layer' && formDrafts.appearanceForm) || (detailMode === 'outdoorAggregate' && formDrafts.outdoorForm)) inspectorDraftMode.current = detailMode
      setCatalogDetailOpen(false)
      if (detailMode === 'review' && (hasReview || editingBlocked)) detailBeforeReview.current = 'selection'
      else setDetailMode('selection')
    }
    setSidebar(module)
  }
  const openResources = (module: typeof sidebar) => { selectModule(module); revealPanel('resources') }
  const chooseOutdoorTask = (task: OutdoorTask) => {
    if (task !== outdoorTask && !guard(['outdoorForm', 'outdoorSketch'])) return
    setOutdoorTask(task)
    setDetailMode('outdoor')
    setCatalogDetailOpen(false)
    if (!outdoorTarget?.closest('.workspace-layout[data-narrow="true"]')) return
    requestAnimationFrame(() => {
      const heading = outdoorTarget.querySelector('h2')
      if (!heading || heading.closest('[hidden],[inert]')) return
      heading.focus({ preventScroll: true })
      heading.scrollIntoView({ block: 'start' })
    })
  }
  const jumpToLibrarySection = (section: HTMLDetailsElement | null) => {
    if (!section) return
    section.open = true
    section.querySelector('summary')?.focus({ preventScroll: true })
    section.scrollIntoView({ block: 'start' })
  }
  const startExtension = (selected: string) => {
    if (!completeProject || audience !== 'gm' || !guard()) return
    try {
      const scene = completeProject.document, layer = scene.userLayers[currentLayerId]
      if (!layer || layer.editLocked || effectiveHiddenLayers.has(layer.id)) throw new Error('请选择可见、可编辑的绘制图层。')
      const draft = startRoomExtension(scene, selected, scopedHiddenIds, currentLayerId)
      if (scene.rooms[draft.roomId].floorId !== layer.floorId) throw new Error('请切换到房间所在楼层。')
      setSketch(draft); setMessage(null); inspect('selection'); enterCanvas()
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }
  const startOpeningTool = () => {
    if (!guard()) return
    setOpeningTool({ kind: 'door', widthMm: 900 }); inspect('selection'); enterCanvas()
  }
  const browseProps = (kind?: 'prop' | 'prefab') => {
    if (!guard()) return
    placementRoom.current = kind && completeProject ? { sceneId: completeProject.document.sceneId, selection: selectionSession.getSnapshot(), kind } : null
    libraryFocus.current = { type: 'browse', kind }
    openResources('library')
    focusLibrary()
  }
  const openHistory = () => openResources('history')
  const startBuildingTool = (kind: BuildingSketch['kind']) => { if (!completeProject || !guard()) return; setBuildingTask(kind === 'ruler' ? 'ruler' : 'room'); if (kind !== 'ruler') markFormDraft('buildingForm'); setDetailMode('building'); setCatalogDetailOpen(false); setSketch({ kind, points: [], cursor: null }); setSidebar('building'); enterCanvas() }
  const startDoorRoad = (request: RoadDoorStartRequest) => {
    if (!completeProject || audience !== 'gm' || !guard()) return
    try {
      const checkpoint = compositionWorkspace.checkpoint(), start = prepareRoadDoorStart(completeProject.document, request, scopedHiddenIds)
      compositionWorkspace.assertCheckpoint(checkpoint)
      const layers = Object.values(completeProject.document.userLayers).filter(layer => layer.floorId === start.floorId && !layer.editLocked && !effectiveHiddenLayers.has(layer.id))
      const layerId = layers.find(layer => layer.id === currentLayerId)?.id ?? layers[0]?.id
      if (!layerId) throw new Error('门口所在楼层没有可见且未锁定的绘图层。')
      setCurrentLayerId(layerId); setOutdoorTab('draw'); setOutdoorTask('path')
      setDetailMode('outdoor'); setCatalogDetailOpen(false); openResources('outdoor')
      setRoadStart({ id: newId(), document: completeProject.document, checkpoint, start })
      setMessage('已从门口起笔。继续点击画布绘制道路。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }
  // Run after layer/selection reset effects, so a floor change cannot erase the new draft.
  useEffect(() => {
    if (!roadStart || roadStart.document !== completeProject?.document || roadStart.checkpoint !== compositionWorkspace.checkpoint()) return
    setOutdoorSketch({ kind: 'polyline', purpose: 'path', points: [roadStart.start.point], cursor: null })
    markFormDraft('outdoorForm')
  }, [roadStart, completeProject?.document])
  const startTerrainTool = () => { if (!completeProject || !guard()) return; setOutdoorTab('draw'); setOutdoorTask('terrain'); markFormDraft('outdoorForm'); setDetailMode('outdoor'); setCatalogDetailOpen(false); setOutdoorSketch({ kind: 'polygon', purpose: 'terrain', points: [], cursor: null }); setSidebar('outdoor'); enterCanvas() }
  const showSettings = () => inspect('settings')
  const showNotes = () => { if (!guard()) return; setBuildingTask('note'); setSidebar('building'); inspect('building') }
  const showSamples = () => { setSamplesOpened(true); inspect('samples') }
  const resumeDraft = () => {
    if (imageImportDraft !== null) { request({ type: 'image-import' }); return }
    if (sculptSession) { setSidebar('outdoor'); inspect('sculpt'); return }
    if (elevationSession) { setSidebar('outdoor'); inspect('elevation'); return }
    if (canopyBrush) { setOutdoorTab('dress'); openResources('outdoor'); return }
    if (localGenerationDraft) { setOutdoorTab('regenerate'); openResources('outdoor'); return }
    if (terrainEditDraft) { setOutdoorTab('edit'); openResources('outdoor'); return }
    if (formDrafts.artStyleForm) { setSidebar('visual'); setVisualTab('artStyle'); inspect('visual'); return }
    const preferredDraft = generationTab in domainOperationState && domainOperationState[generationTab as GenerationOperation].phase === 'draft'
      ? generationTab : null
    const generationDraft = generationSummary.hasDraft ? preferredDraft ?? domainOperations.active()?.domain : regionalDraft ? 'regional' : null
    if (generationDraft && generationDraft !== 'local') { setGenerationTab(generationDraft); openResources('generate'); setGenerationDialogOpen(true); return }
    if (templatePlacement) { enterCanvas(); return }
    if (formDrafts.roomFurnishingForm || formDrafts.sceneTemplateForm || formDrafts.dressingTemplateForm) {
      openResources('library'); jumpToLibrarySection(libraryDressing.current); return
    }
    if (formDrafts.catalogForm || formDrafts.assetImportForm) { openResources('library'); return }
    const draftMode = detailMode === 'selection' ? inspectorDraftMode.current : detailMode
    if (outdoorSketch || formDrafts.outdoorForm && draftMode !== 'outdoorAggregate') { openResources('outdoor'); return }
    inspect(extension || openingTool || placement || prefabPlacement ? 'selection' : formDrafts.visualForm ? 'visual' : formDrafts.displayForm || formDrafts.boundsForm || formDrafts.pathCheckForm || formDrafts.titleForm ? 'settings' : formDrafts.appearanceForm && draftMode === 'layer' ? 'layer' : formDrafts.outdoorForm ? 'outdoorAggregate' : formDrafts.buildingForm || sketch ? 'building' : 'selection')
  }
  const hasCandidate = hasReview || generationSummary.hasCandidate || !!terrainPreview || !!regionalPreview || !!terrainEditPreview || aiShown
  const resumeCandidate = () => {
    if (hasReview) { inspect('review'); return }
    if (localGenerationPreview || terrainEditPreview) { inspect('review'); return }
    if (aiShown) { openResources('ai'); return }
    const domain = domainOperations.active()?.domain
    if (domain && domain !== 'local') setGenerationTab(domain)
    else setGenerationTab(regionalPreview ? 'regional' : terrainPreview?.composition ? 'composition' : 'natural')
    openResources('generate')
    setGenerationDialogOpen(true)
  }
  const chooseGeneration = (task: GenerationTask) => {
    if (task !== generationTab) setGenerationBounds(null)
    setGenerationPick(null)
    setTerrainGuidePick(undefined)
    setGenerationTab(task); setGenerationDialogOpen(true)
  }
  const closeGenerationSettings = () => {
    const operation = domainOperations.active()
    if (operation?.phase === 'preparing' && operation.domain === generationTab) {
      cancelDomain(operation.domain, false)
      setMessage('已取消生成，可返回设置继续。')
    } else if ((generationTab === 'natural' || generationTab === 'composition') && terrainOperations.getSnapshot().generation.phase === 'preparing') {
      cancelTerrain()
      setMessage('已取消地形生成，可返回设置继续。')
    } else if (generationTab === 'regional' && regionalAbort.current) {
      cancelRegional()
      setMessage('已取消区域生成。')
    }
    setGenerationDialogOpen(false)
  }
  const activeDraftTool = !editingBlocked && (placement || prefabPlacement || sketch || outdoorSketch || openingTool)
  const dirtyFormKeys = (Object.keys(formDrafts) as WorkspaceFormDraft[]).filter(key => formDrafts[key])
  const draftControls = (activeDraftTool || dirtyFormKeys.length > 0) ? <>
          {activeDraftTool && <div className="building-sketch-status" role="group" aria-label="当前工具">
            <span>{placement ? '物件放置' : prefabPlacement ? '组合放置' : extension ? '沿墙扩建' : sketch ? '建筑绘图或量尺' : openingTool ? '门窗放置' : '室外画布取点'}</span>
            <button className="secondary" disabled={busy} onClick={() => {
              if (placement) setPlacement(null)
              else if (prefabPlacement) { setPrefabPlacement(null); finishFormDraft('prefabForm', true) }
              else if (sketch) setSketch(null)
              else if (openingTool) setOpeningTool(null)
              else setOutdoorSketch(null)
            }}>{placement ? '取消当前放置工具' : prefabPlacement ? '取消组合放置' : sketch ? '取消当前绘图工具' : openingTool ? '取消门窗工具' : '取消当前室外取点'}</button>
          </div>}
          {dirtyFormKeys.map(key => <button className="secondary asset-wide" key={key} disabled={busy || editingBlocked} onClick={() => {
            if (key === 'buildingForm') setSketch(null)
            if (key === 'outdoorForm') setOutdoorSketch(null)
            if (key === 'sculptForm') { sculptEpoch.current++; setSculptSession(null) }
            if (key === 'elevationForm') { elevationEpoch.current++; setElevationSession(null) }
            if (key === 'prefabForm') setPrefabPlacement(null)
            if (key === 'templatePlacementForm') setTemplatePlacement(null)
            if (key === 'artStyleForm') { cancelArtStyle(); return }
            finishFormDraft(key, true)
          }}>{workspaceFormDraftLabels[key].cancel}</button>)}</> : null
  const historyBrowser = completeProject && <HistoryPanel key={panelKey} detailsTarget={historyTarget} detailsActive={detailMode === 'history' && !catalogDetailOpen} onInspect={() => inspect('history')} active={active && audience === 'gm' && sidebar === 'history'} project={completeProject} repository={repository} workspace={compositionWorkspace}
            session={selectionSession} disabled={editDisabled} refreshBlocked={busy || state.status === 'unsaved' || state.status === 'saving'} refreshKey={historyRefresh} onAction={action} onPreview={setRestore} onStructurePreview={setStructureRestore} onBackup={backup}/>
  const sceneBrowser = <SelectionSubscriber session={canvasSelection}>{ids => <SceneLibrary floorId={canInspectPreview ? visibleFloorId : activeFloorId} key={panelKey} project={audience === 'player' || canInspectPreview ? visibleProject : project}
    selected={ids.length === 1 ? ids[0] : null} selectedIds={[...ids]} busy={editDisabled && !canInspectPreview} layerFilter={canInspectPreview ? undefined : inspectedLayerId || undefined} onSelect={(id, operation) => { select(id, operation); if (!workspaceTransitionReason(transient())) inspect('selection') }}
    hiddenIds={audience === 'gm' ? hiddenIds : undefined} excludedIds={audience === 'gm' ? scopedHiddenIds : undefined} onOpenLayers={audience === 'gm' ? openLayers : undefined}/>}</SelectionSubscriber>
  const projectTools = <section className="workspace-project-tools" aria-label="场景设置"><h2>场景设置</h2><p className="asset-muted">全局 · 名称、单位、格线、世界与导出范围。</p>{project && audience === 'gm' && <ProjectTitleForm key={`${project.document.sceneId}-${project.document.revision}-${formReset.titleForm}`} title={project.document.title} disabled={toolDisabled(['titleForm'])} onChange={dirty => dirty ? markFormDraft('titleForm') : finishFormDraft('titleForm')} onCancel={() => finishFormDraft('titleForm', true)} onSave={title => { if (!guard(['titleForm'])) return; void action(async () => { const checkpoint = compositionWorkspace.checkpoint(); await compositionWorkspace.execute([{ type: 'renameScene', title }]); finishFormDraft('titleForm', true); showEditResult(compositionWorkspace.checkpoint() !== checkpoint, '更新工程名称') }, '工程改名') }}/> }{project && audience === 'gm' && <div onChangeCapture={() => markFormDraft('displayForm')}><SceneDisplayPanel key={`${project.document.sceneId}-${project.document.revision}-${formReset.displayForm}`} scene={completeProject!.document} disabled={toolDisabled(['displayForm'])} onPreview={(commands, label) => preview(commands, label, undefined, 'displayForm')}/></div>}{project && <details className="workspace-authoring-details" open={authoringOpen} onToggle={event => setAuthoringOpen(event.currentTarget.open)}><summary>制作教程 · 调查宅邸与海岸哨所</summary>{authoringOpen && <Suspense fallback={<p role="status">正在打开场景制作教程…</p>}><AuthoringGuide project={completeProject!} disabled={editDisabled} onPreview={previewAuthoring} onAdoptRequiredCatalog={adoptAuthoringCatalog}/></Suspense>}</details>}
{completeProject && audience === 'gm' && <PathChecksPanel key={`${panelKey}-path-checks-${formReset.pathCheckForm}`} scene={completeProject.document} floorId={activeFloorId} disabled={toolDisabled(['pathCheckForm'])} onDraftChange={dirty => dirty ? markFormDraft('pathCheckForm') : finishFormDraft('pathCheckForm')} onPreview={(commands, description) => preview(commands, description, undefined, 'pathCheckForm')}/>}
{completeProject && audience === 'gm' && <SceneBoundsPanel key={`${panelKey}-${formReset.boundsForm}`} scene={completeProject.document} floorId={activeFloorId} disabled={toolDisabled(['boundsForm'])} onDraftChange={dirty => dirty ? markFormDraft('boundsForm') : finishFormDraft('boundsForm')} onPreview={(commands, description) => previewBuilding(commands, description, 'boundsForm')}/>}
    {project && <details className="workspace-advanced"><summary>工程资源与完整性</summary><dl className="asset-facts"><dt>场景修订</dt><dd>r{project.document.revision}</dd><dt>素材字节</dt><dd>{bytesLabel(Object.values(project.assets).reduce((sum, asset) => sum + asset.sizeBytes, 0))}</dd><dt>许可绑定</dt><dd>{project.licenseBindings.length} 条</dd></dl><button className="secondary asset-wide" disabled={busy || editingBlocked} onClick={() => void action(async () => { await validateProjectBundle(toBundle(completeProject!), validation); setMessage('完整工程校验通过：格式、历史身份、位图与许可一致。') }, '当前工程完整性检查')}>校验完整工程</button></details>}
    {audience === 'gm' && project?.document.presetSnapshot.presetId === 'sceneweave-vis02' && <TerrainTravelPanel scene={project.document} disabled={busy || editingBlocked}/>}
    {audience === 'gm' && completeProject?.document.presetSnapshot.presetId === OUTPOST_PRESET_ID && <OutpostTravelPanel scene={completeProject.document} disabled={busy || editingBlocked}/>}
    {completeProject && audience === 'gm' && <FloorTools key={`${panelKey}-${completeProject.document.revision}-${formReset.displayForm}-floors`} scene={completeProject.document} floorId={activeFloorId} disabled={toolDisabled(['displayForm'])} onDraftChange={() => markFormDraft('displayForm')} onPreview={(commands, label) => previewBuilding(commands, label, 'displayForm')}/>}

  </section>

  const terrainEditTools = <>{completeProject && completeProject.document.mapMode === 'scene' && completeProject.document.generation && audience === 'gm' && <TerrainEditingPanel floorId={activeFloorId} key={panelKey + '-terrain-edit-' + terrainEditReset} scene={completeProject.document} busy={terrainEditBusy || busy} adopting={busy} disabled={catalogBusy || !!terrainTransitionReason('edit')} error={terrainEditError} candidate={terrainEditPreview ? { ...terrainEditPreview.result, cost: terrainEditPreview.cost, impact: terrainEditPreview.impact } : null} onPreview={previewTerrainEditing} onAdopt={adoptTerrainEditing} onCancel={cancelTerrainEditing} onCanvasSession={terrain.setEditCanvas} onDraftChange={terrain.setEditDraft}/>}{completeProject && completeProject.document.visual?.version === 3 && <><button className="secondary asset-wide" disabled={editDisabled || terrainLocalBusy} onClick={() => void previewTerrainLocal()}>预览局部地形联动</button>{terrainLocalError && <p className="asset-error" role="alert">{terrainLocalError}</p>}</>}</>
  const dressingTools = <>{audience === 'gm' && completeProject && completeProject.document.mapMode === 'scene' && <button className="secondary asset-wide" disabled={editDisabled} onClick={previewDressing}>预览地形层次与布景</button>}{audience === 'gm' && completeProject && <IslandDressingPanel scene={completeProject.document} disabled={editDisabled} onPrepareSources={previewDecorationSources} onPreview={previewIslandDressing}/>}</>
  const localGenerationTools = <>{audience === 'gm' && completeProject && completeProject.document.mapMode === 'scene' && <LocalGenerationPanel key={`local-${completeProject.document.sceneId}-${completeProject.document.revision}-${localGenerationReset}`} document={completeProject.document} busy={localGenerationBusy || busy} disabled={catalogBusy || !!generationTransitionReason('local')} dirty={localGenerationDraft} error={localGenerationError} candidate={localGenerationPreview} onChange={changeLocalGeneration} onPreview={previewLocalGeneration} onAdopt={adoptLocalGeneration} onCancel={cancelLocalGeneration}/>}</>
  const generationTools = <section className="workspace-generation-tools" aria-label="生成地图">
    <UnifiedGenerationStudio value={generationTab} onChange={chooseGeneration}/>
    <details className="workspace-advanced workspace-more-tools">
      <summary>更多专题生成（火山 / 区域 / 参考图）</summary>
      <TaskPicker label="专题生成类型" value={generationTab} onChange={chooseGeneration} choices={specializedGenerationTasks}/>
    </details>
    {generationSummary.hasDraft && !generationDialogOpen && !generationPick && !terrainGuidePick && <button className="secondary asset-wide workspace-generation-resume" onClick={resumeDraft}>继续填写生成设置</button>}
    <details className="workspace-advanced workspace-generation-settings" onToggle={event => setGenerationSettingsOpen(event.currentTarget.open)}><summary>生成设置 · 配方与执行位置</summary>
      <DeferredPanel open={generationSettingsOpen} name="生成设置"><GenerationExecutionSettings value={domainSettings} disabled={editDisabled} onChange={value => { for (const domain of GENERATION_DOMAINS) cancelDomain(domain, false); setDomainSettings(value) }}/><BaseMapGenerationSettings value={baseMapSettings} disabled={editDisabled} onChange={setBaseMapSettings}/></DeferredPanel>
    </details>
  </section>
  const generationSettingsBlockReason =
    !generationSummary.busy && (generationTab === 'interior' || generationTab === 'forest' || generationTab === 'volcano' || generationTab === 'mixed')
      ? generationTransitionReason(generationTab) : null
  const generationFormOpen = active && audience === 'gm' && generationDialogOpen
  const generationSettingsDialog = <GenerationDialog open={generationFormOpen} title={generationTask.label} onClose={closeGenerationSettings}>
      {generationFloor && generationSize && <GenerationSizeControls key={`${activeFloorId}-${generationTab}`} task={generationTab}
        floorName={generationFloor.name} floorBounds={generationFloor.boundsMm} bounds={generationSize}
        disabled={busy || generationSummary.busy || terrainBusy} pickDisabled={editingBlocked || busy}
        onPick={() => {
          if (!guard()) return
          setGenerationPick({}); setGenerationDialogOpen(false); enterCanvas()
        }}
        onChange={bounds => {
          if (generationPreview && 'profile' in generationPreview) {
            const choice = domainOperations.active()?.domain
            if (choice && choice !== 'local') cancelDomain(choice, false)
          }
          if (terrainPreview) cancelTerrain()
          setGenerationBounds(bounds)
        }}/>}
      {generationSettingsBlockReason && <p className="terrain-generation-notice" role="status">{generationSettingsBlockReason}</p>}
      {!generationSize && generationTab !== 'regional' && <p className="asset-muted">将生成并打开一个独立场景。</p>}
      {generationTab === 'regional' && <p className="asset-muted">区域地图用于规划地点和旅程。新建时会打开独立的区域工程。</p>}
      {transitionReason && !hasCandidate && !generationSummary.busy && !terrainBusy && <p className="asset-form-error" role="status">{transitionReason}</p>}
    <div className="workspace-task-section" hidden={generationTab !== 'interior'}><DeferredPanel open={generationFormOpen && generationTab === 'interior'} name="室内生成"><InteriorGenerationPanel canvasSize={generationSize} key={`interior-${interiorReset}`} busy={interiorBusy || busy} disabled={audience !== 'gm' || aiCritical || !!generationTransitionReason('interior')} dirty={interiorDraft} error={interiorError} candidate={interiorPreview} onChange={changeInterior} onGenerate={generateInterior} onAdopt={adoptInterior} onCancel={() => cancelInterior()}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={generationTab !== 'forest'}><DeferredPanel open={generationFormOpen && generationTab === 'forest'} name="森林生成"><ForestGenerationPanel canvasSize={generationSize} key={`forest-${forestReset}`} busy={forestBusy || busy} disabled={audience !== 'gm' || aiCritical || !!generationTransitionReason('forest')} dirty={forestDraft} error={forestError} candidate={forestPreview} onChange={changeForest} onGenerate={generateForest} onAdopt={adoptForest} onCancel={() => cancelForest()}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={generationTab !== 'volcano'}><DeferredPanel open={generationFormOpen && generationTab === 'volcano'} name="火山生成"><VolcanoGenerationPanel canvasSize={generationSize} key={`volcano-${volcanoReset}`} busy={mixedBusy || volcanoBusy || busy} disabled={audience !== 'gm' || aiCritical || !!generationTransitionReason('volcano')} dirty={volcanoDraft} error={volcanoError} candidate={volcanoPreview} onChange={changeVolcano} onGenerate={generateVolcano} onAdopt={adoptVolcano} onCancel={() => cancelVolcano()}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={generationTab !== 'mixed'}><DeferredPanel open={generationFormOpen && generationTab === 'mixed'} name="林中建筑生成"><MixedGenerationPanel canvasSize={generationSize} key={`mixed-${mixedReset}`} busy={mixedBusy || busy} disabled={audience !== 'gm' || aiCritical || !!generationTransitionReason('mixed')} dirty={mixedDraft} error={mixedError} candidate={mixedPreview} aiConnection={parameterAiConnection} onRunForestLoop={runForestCandidateLoop} onChange={changeMixed} onGenerate={generateMixed} onAdopt={adoptMixed} onCancel={() => cancelMixed(true, true)}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={generationTab !== 'natural'}>
      <DeferredPanel open={generationFormOpen && generationTab === 'natural'} name="自然地形生成">
        <TerrainGenerationPanel canvasSize={generationSize} guide={guideInScope} busy={terrainBusy || busy || aiCritical} error={terrainError}
          onDrawGuide={generationSize && (baseMapSettings.preset ?? 'default') === 'default' ? mode => {
            if (!guard()) return
            setTerrainGuidePick({ mode, points: [], cursor: null })
            beginCanvasDrawing()
          } : undefined}
          onClearGuide={kind => {
            cancelTerrain()
            setTerrainGuide(guide => {
              if (!guide) return undefined
              const kept = { ...guide }
              delete kept[kind]
              return Object.keys(kept).length ? kept : undefined
            })
          }}
          disabled={!terrainPreview && !terrainBusy && !!workspaceTransitionReason(transient())} disabledReason={workspaceTransitionReason(transient()) ?? undefined}
          candidate={terrainPreview && !terrainPreview.composition ? {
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
          } : null} onGenerate={generateTerrain} onAdopt={adoptTerrain} onCancel={cancelTerrain} onExport={exportTerrain}/>
      </DeferredPanel>
    </div>
    <div className="workspace-task-section" hidden={generationTab !== 'composition'}><DeferredPanel open={generationFormOpen && generationTab === 'composition'} name="多域地形生成"><TerrainCompositionPanel canvasSize={generationSize} busy={terrainBusy || busy || aiCritical} error={terrainError} disabled={!terrainPreview?.composition && !terrainBusy && !!workspaceTransitionReason(transient())} disabledReason={workspaceTransitionReason(transient())} candidate={terrainPreview?.composition?terrainPreview:null} onGenerate={generateComposition} onAdopt={adoptTerrain} onCancel={cancelTerrain} onExport={exportTerrain}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={generationTab !== 'regional'}><DeferredPanel open={generationFormOpen && generationTab === 'regional'} name="区域地图">{audience === 'gm' && <RegionalPanel key={panelKey + '-regional-' + regionalReset} document={completeProject?.document ?? null} busy={regionalBusy || busy} disabled={!!workspaceTransitionReason({ ...transient(), terrainPreview: domainOperations.summary().blocking || terrainBlocking(), busy: busy || domainOperations.summary().busy || terrainOperations.summary().busy || catalogBusy || aiCritical })} error={regionalError} candidate={regionalPreview} sourceComparison={regionalComparison} onPreviewCreate={input => previewRegional('create', input)} onPreviewEdit={input => previewRegional('edit', input)} onPreviewDrillDown={input => previewRegional('drillDown', input)} onCompareSource={compareRegional} onAdopt={adoptRegional} onCancel={cancelRegional} onDraftChange={setRegionalDraft}/>}</DeferredPanel></div>
    <div className="workspace-task-section" hidden={generationTab !== 'exploration'}>
      <DeferredPanel open={generationFormOpen && generationTab === 'exploration'} name="探索场景生成">
        <ExplorationGenerationPanel active={generationFormOpen && generationTab === 'exploration'} disabled={toolDisabled([])}
          onAdopt={project => { if (prepare(async () => project, '探索场景')) setGenerationDialogOpen(false) }}/>
      </DeferredPanel>
    </div>
    <div className="workspace-task-section" hidden={generationTab !== 'reference'}>
      <DeferredPanel open={generationFormOpen && generationTab === 'reference'} name="参考图地形">
        <ReferenceMapPanel active={generationFormOpen && generationTab === 'reference'} disabled={toolDisabled([])}
          onAdopt={project => { if (prepare(async () => project, '参考图地形')) setGenerationDialogOpen(false) }}/>
      </DeferredPanel>
    </div>
    </GenerationDialog>
  const resourcePanels = <div className="layer-library-stack history-library-stack">
          {hasCandidate && (sidebar === 'building' || sidebar === 'outdoor' || sidebar === 'library') && <p className="workspace-tool-status" role="status">
            正在查看预览。采用或放弃后即可使用编辑工具。
          </p>}
          <div hidden={sidebar !== 'ai' || audience !== 'gm'}>{aiPanelOpened && <Suspense fallback={<p role="status">正在打开 AI 面板…</p>}><SelectionSubscriber session={selectionSession}>{ids => <AiConversationPanel
            onConnectionChange={setParameterAiConnection}
            onQuickGenerate={taskId => {
              selectModule('generate')
              chooseGeneration(taskId)
            }}
            allowConnectionSetup={!!mixedPreview && forestPreviewSource.current.has(mixedPreview) && !busy && !aiCritical}
            context={completeProject ? { sceneId: completeProject.document.sceneId, revision: completeProject.document.revision, audience: 'public' } : null}
            disabled={domainGenerationBlocked || regionalBusy || regionalDraft || !!regionalPreview || busy || terrainBlocking('generation') || terrainBusy || !!terrainPreview && !baseMapPreview || !!structure || !!restore || !!structureRestore || audience === 'player'}
            authoring={authoringProject ? { workspace: compositionWorkspace, sessionKey: sessionGeneration, project: authoringProject, baseMapPreview,
              selectedIds: baseMapPreview ? ids.filter(id => Object.hasOwn(authoringProject.document.props, id)) : ids, layerId: authoringLayerId, canPrepare: canPrepareAuthoring,
              onPreview: next => { setAiPreview(next); if (!next) setShowAiDraft(false) }, onRegionalPreview: receiveAiRegionalPreview,
              onAdopted: () => { setAiPreview(null); setShowAiDraft(false); if (baseMapPreview) { cancelTerrain(); setSelected(null); setSessionGeneration(value => value + 1) }; setHistoryRefresh(value => value + 1) }, onCritical: setAiCritical } : undefined}/>}</SelectionSubscriber></Suspense>}</div>
          <div className="workspace-terrain-module" hidden={sidebar !== 'outdoor' || audience !== 'gm'}><TaskPicker label="地形任务" value={outdoorTab} onChange={setOutdoorTab} choices={[{ id: 'draw', label: '绘制地形' }, { id: 'dress', label: '布置植被' }, { id: 'edit', label: '修改地形' }, { id: 'regenerate', label: '局部重生成' }]}/><div className="workspace-task-section" hidden={outdoorTab !== 'draw'} onChangeCapture={event => { if (!(event.target as HTMLElement).closest('[data-aggregate-session-control]')) markFormDraft('outdoorForm') }} onPointerDownCapture={event => { if ((event.target as HTMLElement).closest('.staircase-cover-board') && !(event.target as HTMLElement).closest('fieldset[disabled]')) markFormDraft('outdoorForm') }} onClickCapture={event => { if ((event.target as HTMLElement).closest('.connection-route-fields button, .water-preset, .staircase-covers button')) markFormDraft('outdoorForm') }}><DeferredPanel open={sidebar === 'outdoor' && audience === 'gm' && outdoorTab === 'draw' && !!completeProject} name="室外绘制工具">{completeProject && <OutdoorToolsPanel detailsTarget={outdoorTarget} detailsActive={outdoorTab === 'draw'} activeTask={outdoorTask} onTaskChange={chooseOutdoorTask} onBrowseScene={openLayers} key={`${panelKey}-${formReset.outdoorForm}`} scene={toolScene ?? completeProject.document} layerId={currentLayerId}
            disabled={toolDisabled(['outdoorSketch', 'outdoorForm']) || effectiveHiddenLayers.has(currentLayerId)} sketch={outdoorSketch} onOceanPreview={(commands, label) => preview(commands, label, undefined, 'outdoorForm')} onStylePreview={(commands, label) => preview(commands, label, undefined, 'outdoorForm')}
          onSketch={next => { if (!next) setOutdoorSketch(null); else if (guard('outdoorForm')) { setOutdoorSketch(next); markFormDraft('outdoorForm'); setDetailMode('outdoor'); setCatalogDetailOpen(false); enterCanvas() } }} onPreview={previewOutdoor} onSelect={select} onBoundaryEditor={editOutdoorFormBoundary} onRoadSettings={setRoadSettings} onRoadStrokeSettings={setRoadStrokeSettings} roadStart={roadStart} onRoadStartConsumed={id => setRoadStart(current => current?.id === id ? null : current)} onFinishReady={onOutdoorFinishReady} onAutomaticRoad={startAutomaticRoad}/>}
            <details className="workspace-advanced workspace-more-tools workspace-terrain-more">
            <summary>进阶高程与自然组</summary>
            <button type="button" className="secondary asset-wide" disabled={!completeProject || (!elevationSession && editDisabled)} onClick={() => {
              if (!completeProject) return
              if (elevationSession) { inspect('elevation'); return }
              if (!guard()) return
              const ids = [...selectionSession.getSnapshot()]
              elevationEpoch.current++
              setElevationSession({ document: completeProject.document, checkpoint: compositionWorkspace.checkpoint(), ids, state: createTerrainElevationToolState(completeProject.document, ids) })
              markFormDraft('elevationForm'); inspect('elevation')
            }}>{elevationSession ? '继续整面高程' : '开始整面高程'}</button>
            <button type="button" className="secondary asset-wide" disabled={!completeProject || (!sculptSession && editDisabled)} onClick={() => {
              if (!completeProject) return
              if (sculptSession) { inspect('sculpt'); return }
              if (!guard()) return
              const ids = [...selectionSession.getSnapshot()]
              sculptEpoch.current++
              setSculptSession({ document: completeProject.document, checkpoint: compositionWorkspace.checkpoint(), ids, operationId: newId(), state: createTerrainSculptToolState(completeProject.document, ids) })
              markFormDraft('sculptForm'); inspect('sculpt')
            }}>{sculptSession ? '继续局部台地 / 洼地' : '开始局部台地 / 洼地'}</button>
            <button className="secondary asset-wide" disabled={!completeProject} onClick={() => inspect('outdoorAggregate')}>自然组 · 创建与整体调整</button>
            </details>
            <div ref={setOutdoorTarget}/></DeferredPanel>
          </div>
          <div className="workspace-terrain-content" hidden={outdoorTab !== 'edit'}><DeferredPanel open={sidebar === 'outdoor' && audience === 'gm' && outdoorTab === 'edit'} name="地形编辑">{terrainEditTools}</DeferredPanel></div>
          <div className="workspace-terrain-content" hidden={outdoorTab !== 'regenerate'}><DeferredPanel open={sidebar === 'outdoor' && audience === 'gm' && outdoorTab === 'regenerate'} name="局部重生成">{localGenerationTools}</DeferredPanel></div>
          <div className="workspace-terrain-content" hidden={outdoorTab !== 'dress'}><DeferredPanel open={sidebar === 'outdoor' && audience === 'gm' && outdoorTab === 'dress'} name="布置植被">
            {completeProject && <DecorationPanel key={`${panelKey}-${completeProject.document.revision}-${currentLayerId}-${formReset.outdoorForm}-decorations`}
              scene={toolScene ?? completeProject.document} layerId={currentLayerId} disabled={toolDisabled(['outdoorForm']) || effectiveHiddenLayers.has(currentLayerId)}
              onPrepareSources={previewDecorationSources} onCreate={command => previewDecorations([command], '簇状布景', 'outdoorForm', true)}
              onCanvasBrushChange={setCanopyBrush} onCanvasStart={() => { setMessage(null); enterCanvas() }} onCanvasError={setMessage}
              onDraftChange={dirty => dirty ? markFormDraft('outdoorForm') : finishFormDraft('outdoorForm')}
              onPreview={previewDecorations} onSelect={select}/>}
            {dressingTools}
            {completeProject && <VegetationCompositionTools key={panelKey + '-' + completeProject.document.revision + '-' + currentLayerId + '-community'}
              scene={toolScene ?? completeProject.document} layerId={currentLayerId}
              disabled={toolDisabled(['outdoorForm']) || effectiveHiddenLayers.has(currentLayerId)}
              onDraftChange={() => markFormDraft('outdoorForm')} onPreview={plan => previewDecorations(plan)}/>}
          </DeferredPanel></div>
          </div>
          <div hidden={sidebar !== 'library' || audience !== 'gm'} onChangeCapture={event => { if ((event.target as HTMLElement).closest('.composition-import') && !(event.target as HTMLElement).closest('.asset-batch-import')) { singleAssetDraft.current=true; syncAssetDraft() } }}><DeferredPanel open={sidebar === 'library' && audience === 'gm' && !!completeProject} name="素材与布景">{completeProject && (() => {
            const libraryProps = { project: completeProject, starter, disabled: editDisabled, importDisabled: toolDisabled(['assetImportForm']), importResetKey: formReset.assetImportForm,
              onImportBatch: importAssetBatch, onAssetBatchDraftChange: onAssetBatchDraft, onInvalidateAssetBatch: invalidateAssetBatch, assetBatchPreviewActive: !!structure?.assetBatch, onPlace: choosePlacement, onPrefab: choosePrefab, onImport: importAsset,
              onMaterial: (id: string) => {
                if (!guard()) return
                const ids = selectionSession.getSnapshot()
                preview(() => surfaceMaterialCommands({ document: toolScene ?? completeProject.document, appearance: completeProject.appearance }, ids, id), '将固定材质应用到所选表面')
              } }
            return <><CatalogLibrary browseRef={registerCatalogBrowse} organizationDisabled={toolDisabled(['catalogForm'])} externalRefreshKey={imageLibraryRefresh} detailTarget={catalogTarget} detailVisible={catalogDetailOpen} detailReturnLabel={detailMode === 'review' ? '返回候选审阅' : detailMode === 'selection' ? '返回对象' : '返回当前任务'}
              onDetailChange={open => { setCatalogDetailOpen(open); if (open) { setCatalogDetailVersion(version => version + 1); revealPanel('inspector') } }}
              key={panelKey} {...libraryProps}
              onBrowse={() => openResources('library')} onManage={() => { setCatalogDetailOpen(false); openResources('library') }} variantsProject={variantsProject} variantsLoading={variantsLoading} variantsError={variantsError} onVariantsDemand={requestVariants}
              onAdopt={adoptCatalog} onUse={useCatalogItem} onPendingChange={onCatalogPending} onDraftChange={onCatalogDraft} organizationResetKey={formReset.catalogForm}
              shortcuts={<div className="workspace-library-shortcuts" role="group" aria-label="素材区快捷入口">
                <button type="button" onClick={() => jumpToLibrarySection(libraryCollections.current)}>素材专题<ArrowDown size={13} aria-hidden="true"/></button>
                <button type="button" onClick={() => jumpToLibrarySection(libraryDressing.current)}>布景与模板<ArrowDown size={13} aria-hidden="true"/></button>
              </div>}/>
              <details className="workspace-advanced workspace-more-tools workspace-library-section" ref={libraryCollections}
                onToggle={event => setLibraryCollectionsOpen(event.currentTarget.open)}>
                <summary>素材专题</summary>
                <button type="button" className="secondary" onClick={() => catalogBrowse.current?.()}><Search size={14} aria-hidden="true"/>返回搜索</button>
                <DeferredPanel open={libraryCollectionsOpen} name="素材专题">
                  <ThemePacksPanel key={`${panelKey}-theme-packs`} disabled={editDisabled} onAdopt={adoptCatalog} onPendingChange={onThemePending}/>
                  <ProjectAssetReviewPanel project={completeProject} disabled={editDisabled} onPendingChange={onProjectReviewPending}/>
                </DeferredPanel>
              </details>
            </>
          })()}{completeProject && <SelectionSubscriber session={selectionSession}>{ids => <>
            <details className="workspace-advanced workspace-more-tools workspace-library-section" ref={libraryDressing} onToggle={event => setLibraryDressingOpen(event.currentTarget.open)}>
            <summary>布景与模板</summary>
            <button type="button" className="secondary" onClick={() => catalogBrowse.current?.()}><Search size={14} aria-hidden="true"/>返回搜索</button>
            <DeferredPanel open={libraryDressingOpen} name="布景与模板">
            <DressingTemplateCapture key={`${panelKey}-dressing-${formReset.dressingTemplateForm}`} project={completeProject} ids={ids} disabled={toolDisabled(['dressingTemplateForm'])} onDraftChange={onDressingTemplateDraft} onPendingChange={onDressingTemplatePending} onSaved={() => setImageLibraryRefresh(value => value + 1)}/>
            <RoomFurnishingPanel key={`${panelKey}-furnishing-${formReset.roomFurnishingForm}`} project={completeProject} starter={starter} ids={ids} floorId={activeFloorId} layerId={currentLayerId} disabled={toolDisabled(['roomFurnishingForm'])} onDraftChange={onRoomFurnishingDraft} onPreview={previewRoomFurnishing}/>
            <SceneTemplateLibrary key={`${panelKey}-scene-template-${formReset.sceneTemplateForm}`} project={completeProject} ids={ids} floorId={activeFloorId} layerId={currentLayerId} disabled={toolDisabled(['sceneTemplateForm'])} onDraftChange={onSceneTemplateDraft} onPendingChange={onSceneTemplatePending} onPreview={previewSceneTemplate} onCanvasPlacement={startTemplatePlacement}
              onBridgeSync={(bridgeId, original, entry, signal) => previewSceneTemplate(entry, { bridgeId, original }, signal)}/>
            </DeferredPanel>
            </details>
          </>}</SelectionSubscriber>}</DeferredPanel></div>
          <div hidden={sidebar !== 'building' || audience !== 'gm'} onChangeCapture={event => { if (!(event.target as HTMLElement).closest('[data-aggregate-session-control]')) markFormDraft('buildingForm') }}>{completeProject && <BuildingPanel detailsTarget={buildingTarget} detailsActive={detailMode === 'building' && !catalogDetailOpen} activeTask={buildingTask} onTaskChange={task => { if (task !== buildingTask && !guard(['buildingForm', 'sketch'])) return; setBuildingTask(task); inspect('building') }} onBrowseScene={openLayers} onOpenSettings={showSettings} onOpenings={startOpeningTool} key={`${panelKey}-${formReset.buildingForm}`} scene={toolScene ?? completeProject.document} layerId={currentLayerId}
            disabled={!!extension || toolDisabled(['sketch', 'buildingForm']) || effectiveHiddenLayers.has(currentLayerId)} sketch={sketch?.kind === 'extension' ? null : sketch}
            onSketch={next => { if (!next) setSketch(null); else if (guard('buildingForm')) { setSketch(next); if (next.kind !== 'ruler') markFormDraft('buildingForm'); setDetailMode('building'); setCatalogDetailOpen(false); enterCanvas() } }} onPreview={(commands, label, intent) => previewBuilding(commands, label, intent === 'finish' ? 'finishRoom' : 'buildingForm')} onSelect={select} onSelectMany={selectMany} onFinishReady={onBuildingFinishReady}/>}</div>
          <div hidden={sidebar !== 'visual' || audience !== 'gm'} onChangeCapture={event => {
            if (!(event.target as HTMLElement).closest('[data-art-style-controls]')) markFormDraft('visualForm')
          }}><DeferredPanel open={audience === 'gm' && !!completeProject && (sidebar === 'visual' || detailMode === 'visual')} name="外观与氛围" target={detailMode === 'visual' && !catalogDetailOpen ? visualTarget : null}>{completeProject && <SelectionSubscriber session={selectionSession}>{ids => {
            const selected = ids.length === 1 ? completeProject.document.props[ids[0]] : undefined
            const definition = ids.length === 1 ? completeProject.document.decorations[ids[0]]?.definitionRef : undefined
            const appearance = selected?.appearance ?? (definition && completeProject.document.propDefinitions[definition.id]?.defaultAppearance)
            const image = appearance?.kind === 'image' ? appearance.assetId : undefined
            const selectedBitmap = (version: ArtStyleRecipe['paintVersion']) => !!image && !artStyleSource(completeProject.document.assets[image], completeProject.authoringSources[image], version)
            const localTarget = selected && ids[0] && visualTab === 'artStyle' && sidebar === 'visual'
              ? { kind: 'prop', id: ids[0] } as const : undefined
            const localPaint = localTarget && selectedBitmap(CURRENT_ART_STYLE_PAINT_VERSION)
              ? { project: completeProject, id: localTarget.id, open: () => openLocalPaint(localTarget) } : undefined
            return <VisualPanel surfaceRequest={surfaceRequest} detailsTarget={visualTarget} detailsActive={detailMode === 'visual' && !catalogDetailOpen} activeTab={visualTab}
              onTabChange={tab => { if (tab !== visualTab && !guard(tab === 'artStyle' ? 'artStyleForm' : 'visualForm')) return; setVisualTab(tab); inspect('visual') }}
              onInspect={() => inspect('visual')} key={`${panelKey}-${completeProject.document.revision}-${formReset.visualForm}`} scene={toolScene ?? completeProject.document}
              appearance={completeProject.appearance} historyIdentity={completeProject.historyIdentity} layerId={currentLayerId} selectedIds={ids} disabled={toolDisabled(['visualForm'])}
              artStyleControls={<Suspense fallback={<p role="status">正在打开画风设置…</p>}><ArtStylePanel value={alternatives?.[artStyleSide] ?? pendingArtStyle ?? savedArtStyle} disabled={toolDisabled(['artStyleForm'])} dirty={!!pendingArtStyle} ready={artStyleAdoptionReady}
                comparing={!!comparison} alternatives={alternatives} selectedSide={artStyleSide} selectedBitmap={selectedBitmap} onChange={editArtStyle}
                onCopyFilter={(side, style) => editArtStyle(style, side)} localPaint={localPaint}
                hasStructuredArtwork={version => !!(structuredArt?.guide || version === CURRENT_ART_STYLE_PAINT_VERSION && structuredArt?.svg)}
                onToggleComparison={toggleArtComparison} onSelectSide={chooseArtStyleSide} onAdopt={adoptArtStyle} onCancel={cancelArtStyle}/></Suspense>}
              onPreview={(commands, label) => preview(commands, label, undefined, 'visualForm')} onBoundaryEditor={setBoundaryEditor} onDraftChange={() => markFormDraft('visualForm')}
              onLightCanvasTool={setLightCanvasTool} onCanvasStart={enterCanvas}/>
          }}</SelectionSubscriber>}</DeferredPanel></div>
          <div hidden={sidebar !== 'generate' || audience !== 'gm'}>{generationTools}</div>
          <div hidden={sidebar !== 'history' || audience !== 'gm'}><DeferredPanel open={sidebar === 'history' && audience === 'gm' && !!completeProject} name="工程历史">{historyBrowser}</DeferredPanel></div>
          <div hidden={sidebar !== 'scene' && audience === 'gm'}>
            {audience === 'gm' && <div className="workspace-scene-actions"><button className="secondary" disabled={!project} onClick={showSettings}>场景设置</button></div>}
            {completeProject && <DeferredPanel open={active && (sidebar === 'scene' || audience === 'player')} name="场景工具">
              {layerPanel}{inspectedLayerId && <button className="secondary asset-wide" onClick={() => setInspectedLayerId('')}>显示所有图层的对象</button>}{sceneBrowser}
            </DeferredPanel>}
            {audience === 'gm' && <details className="workspace-advanced workspace-more-tools" open={sceneMoreOpen} onToggle={event => setSceneMoreOpen(event.currentTarget.open)}>
              <summary>更多场景工具（图片拆件 / 底图 / 叠绘）</summary>
              <ImageImportEntry key={imageImportReset} disabled={toolDisabled(['imageImport'])} requestKey={imageImportRequest} onDraftChange={updateImageImportDraft} onPrepare={(factory, description, token) => prepare(factory, description, token)}/>
              {imageLibraryStatus && imageLibraryStatus.sceneId === project?.document.sceneId && <div role="status" className="asset-muted"><p>{imageLibraryStatus.message}</p>
                {imageLibraryStatus.failed && <button className="secondary" disabled={editDisabled} onClick={() => { if (project) void syncImageItems(project.document.sceneId, Object.keys(project.document.props)) }}>重试保存拆解素材</button>}
              </div>}
              {completeProject && <DeferredPanel open={active && sidebar === 'scene' && sceneMoreOpen} name="楼层工具">
                <FloorOverview project={completeProject} floorId={activeFloorId} disabled={editDisabled} onNavigate={changeFloor}/>
                <FloorArtworkPanel key={`${panelKey}-artwork-${completeProject.document.revision}-${formReset.displayForm}`}
                  scene={completeProject.document} floorId={activeFloorId} disabled={toolDisabled(['displayForm'])}
                  onDraftChange={dirty => dirty ? markFormDraft('displayForm') : finishFormDraft('displayForm')}
                  onLocalPaint={() => openLocalPaint({ kind: 'floorArtwork', id: activeFloorId })} onImport={request => previewFloorArtwork(activeFloorId, request)} onClear={() => previewFloorArtwork(activeFloorId, null)}/>
                <FloorUnderlay key={`${panelKey}-underlay-${activeFloorId}-${completeProject.document.revision}`} scene={completeProject.document} floorId={activeFloorId} disabled={toolDisabled(['displayForm'])}
                  onDraftChange={dirty => dirty ? markFormDraft('displayForm') : finishFormDraft('displayForm')} onPreview={(commands, label) => previewBuilding(commands, label, 'displayForm')}/>
                <FloorLinks key={`${panelKey}-${completeProject.document.revision}`} scene={completeProject.document} floorId={activeFloorId} disabled={toolDisabled(['displayForm'])}
                  onDraftChange={() => markFormDraft('displayForm')} onPreview={(commands, label) => previewBuilding(commands, label, 'displayForm')} onNavigate={navigateEntrance}/>
              </DeferredPanel>}
            </details>}
          </div>
        </div>
  const editInspectorProp = (selected: string, commands: SceneCommand[], description: string, selectionAfterCommit?: string | null) => {
    if (!completeProject) return
    commands = commands.map(command => command.type === 'updateProp' ? furnitureMove(command) : command)
    if (commands.some(command => command.type === 'moveRoomFurniture')) { preview(commands, description); return }
    const scatterOwner = Object.values(completeProject.document.scatterGroups).find(group => Object.values(group.members).some(member => member.propId === selected))
    const aggregateMember = Object.values(completeProject.document.aggregateCoordinates?.groups ?? {}).some(group => group.members.some(member => member.kind === 'prop' && member.id === selected))
    if (commands.length === 1 && commands[0].type === 'updateProp' && linkedPipes(completeProject.document, selected).length) {
      previewOutdoor(commands, `${description}并核对相接管线`, selected, 'outdoorInspector'); return
    }
    if (aggregateMember && commands.length === 1 && commands[0].type === 'updateProp'
      && Object.keys(commands[0].changes).every(field => field === 'positionMm' || field === 'rotationDeg')) {
      preview(commands, description); return
    }
    if (!scatterOwner) {
      commit(async () => {
        const checkpoint = compositionWorkspace.checkpoint()
        await compositionWorkspace.execute(commands)
        if (selectionAfterCommit !== undefined) setSelected(selectionAfterCommit)
        showEditResult(compositionWorkspace.checkpoint() !== checkpoint, commands.some(command => command.type === 'deleteProp') ? '删除物件' : '更新物件')
      })
      return
    }
    if (!commands.every(isOutdoorCommand)) { setMessage('散布成员修改包含不支持的室外操作。'); return }
    previewOutdoor(commands as OutdoorCommand[], description, selectionAfterCommit)
  }
  const emptyFloorActions = emptyDrawingFloor && audience === 'gm' && !editDisabled && !effectiveHiddenLayers.has(currentLayerId)
    && !completeProject?.document.userLayers[currentLayerId]?.editLocked && <div className="room-context-actions" role="group" aria-label="空白楼层起步">
      <button className="primary" onClick={() => startBuildingTool('rectangle')}><PencilRuler size={15}/>画第一间房</button>
      <button className="secondary" onClick={startTerrainTool}><Mountain size={15}/>画地形</button>
    </div>
  const candidateInspector = canInspectPreview && visibleCompleteProject &&
    <SelectionSubscriber session={candidateSelection}>{ids => {
      const scene = visibleCompleteProject.document, name = createEntityLabeler(scene)
      const selected = ids.length === 1 ? ids[0] : null
      return <aside className="asset-inspector" aria-label="候选对象详情">
        <p className="asset-muted">{ids.length ? '正在查看预览对象。采用后可继续编辑。' : '点选预览里的对象查看属性。'}</p>
        {ids.length > 1 && <ul>{ids.slice(0, 30).map(id => <li key={id}>{name(id)}</li>)}</ul>}
        {selected && <dl className="asset-facts">
          <dt>对象</dt><dd>{name(selected)}</dd>
          <dt>楼层</dt><dd>{visibleFloor?.name}</dd>
          {scene.rooms[selected] && <><dt>用途</dt><dd>{scene.rooms[selected].purpose}</dd></>}
          {scene.props[selected] && <><dt>位置</dt><dd>{scene.props[selected].positionMm.x / 1000}, {scene.props[selected].positionMm.y / 1000} m</dd></>}
          {scene.terrainAreas[selected] && <><dt>高程</dt><dd>{scene.terrainAreas[selected].groundElevationMm / 1000} m</dd></>}
          {scene.paths[selected] && <><dt>宽度</dt><dd>{scene.paths[selected].widthMm / 1000} m</dd></>}
        </dl>}
      </aside>
    }}</SelectionSubscriber>
  const inspectorPanel = <SelectionSubscriber session={selectionSession}>{ids => {
    const selectedIds = ids, selected = ids.length === 1 ? ids[0] : null
    if (extension && completeProject && audience === 'gm') return <aside className="asset-inspector">
      <RoomExtensionPanel draft={extension} unit={completeProject.document.units.display} disabled={toolDisabled(['sketch'])}
        onChange={updateExtension} onPreview={() => previewExtension(extension.depthMm)} onCancel={() => setSketch(null)}/>
    </aside>
    const prefabTools = completeProject && audience === 'gm' && <div onChangeCapture={() => markFormDraft('prefabForm')}>
      <PrefabPanel key={`${panelKey}-${prefabPlacement?.definitionId ?? ''}-${formReset.prefabForm}`} project={prefabPlacement?.catalog ?? completeProject} ids={ids} layerId={currentLayerId}
        placementDefinitionId={prefabPlacement?.definitionId} placementRoom={prefabPlacement?.room} roomAtDrop={roomAtDrop}
        onCancelPlacement={prefabPlacement ? () => { setPrefabPlacement(null); finishFormDraft('prefabForm', true) } : undefined}
        onSelect={select} onPublishRevision={preparePrefabRevision} onSyncRevision={preparePrefabRevision} disabled={toolDisabled(['prefabPlacement', 'prefabForm'])}
        onPreview={(commands, description) => preview(commands, description, undefined, 'prefabForm')}/>
    </div>
    if (prefabPlacement && prefabTools) return <aside className="asset-inspector">{prefabTools}</aside>
    const enhancement = completeProject && selected ? (['prop', 'room', 'terrainArea', 'wall'] as const)
      .map(kind => ({ kind, id: selected })).find(target => target.kind === 'prop' ? !!completeProject.document.props[target.id] : target.kind === 'room' ? !!completeProject.document.rooms[target.id] : target.kind === 'wall' ? !!completeProject.document.walls[target.id] : !!completeProject.document.terrainAreas[target.id]) : undefined
    const editAsset = enhancement && audience === 'gm' && <button type="button" className="secondary asset-wide" disabled={editDisabled} onClick={() => { if (guardAssetEditorDeparture() && guard()) setEnhancementTarget(enhancement) }}>编辑素材</button>
    return <aside className="asset-inspector">
      {completeProject && selected && audience === 'gm' && !sketch && !openingTool && !placement && (completeProject.document.rooms[selected] || completeProject.document.walls[selected]) &&
        <section className="workspace-inspector-section workspace-room-actions">
        <h3>{completeProject.document.rooms[selected] ? '房间操作' : '墙体操作'}</h3>
        <div className="room-context-actions" role="group" aria-label={completeProject.document.rooms[selected] ? '房间操作' : '墙体操作'}>
          <button type="button" className="secondary" disabled={editDisabled} onClick={() => startExtension(selected)}><PencilRuler size={15}/>沿墙扩建</button>
          <button type="button" className="secondary" disabled={editDisabled} onClick={startOpeningTool}><DoorOpen size={15}/>放置门窗</button>
          {completeProject.document.rooms[selected] && <>
            <button type="button" className="secondary" disabled={editDisabled} onClick={() => browseProps('prop')}><Plus size={15}/>摆放单件</button>
            <button type="button" className="secondary" disabled={editDisabled} onClick={() => browseProps('prefab')}><Layers3 size={15}/>摆放组合</button>
            <button type="button" className="secondary" disabled={toolDisabled(['roomFurnishingForm'])} onClick={openFurnishing}><Shapes size={15}/>按用途布置房间</button>
          </>}
        </div>
        </section>}
      <Suspense fallback={<p role="status">正在打开对象属性…</p>}>
      {openingTool ? <OpeningPlacementPanel value={openingTool} unit={completeProject?.document.units.display ?? 'm'} disabled={busy} onChange={setOpeningTool} onCancel={() => setOpeningTool(null)}/> : project && placement && placementDrop && audience === 'gm' ? <PlacementInspector scene={placement.catalog?.document ?? project.document} prop={placementDrop.prop} automatic={placement.automatic} busy={busy} ready={placementReady} onChange={changes => setPlacement(current => current ? { ...current, prop: { ...current.prop, ...changes } } : null)} onSurface={surface => setPlacement(current => current ? { ...current, automatic: !surface, prop: { ...current.prop, supportRef: surface ?? { kind: 'floor', id: current.prop.floorId } } } : null)} onPlace={() => placeAt(placement.prop.positionMm)} onCancel={() => setPlacement(null)}/>
            : visibleProject && selectedIds.length > 1 && audience === 'gm' ? <div onChangeCapture={event => { if (!(event.target as HTMLElement).closest('[data-outdoor-view-control]')) markFormDraft('selectionForm') }}><SelectionInspector key={`${panelKey}-${formReset.selectionForm}`} scene={project!.document} ids={selectedIds} summaryReader={selectionSummaryReader} busy={toolDisabled(['selectionForm'])} onAction={batchAction} onClear={() => select(null)}/>
              {completeProject && selectedIds.every(id => {
                const area = completeProject.document.terrainAreas[id]
                return area && !area.rockBody && !area.facade
              }) && <NaturalTerrainEdgePanel key={`${selectedIds.join('|')}-${completeProject.document.revision}-${formReset.selectionForm}`}
                scene={completeProject.document} areaIds={selectedIds} disabled={toolDisabled(['selectionForm'])}
                onPreview={(commands, label) => previewOutdoor(commands, label, undefined, 'selectionForm')}/>}</div>
              : completeProject && selected && audience === 'gm' && (completeProject.document.decorations?.[selected] || completeProject.document.decorationClusters?.[selected]) ? <div onChangeCapture={() => markFormDraft('outdoorInspector')}><Suspense fallback={<p role="status">正在打开布景属性…</p>}><DecorationInspector onOpenLayers={openLayers} key={`${selected}-${completeProject.document.revision}-${formReset.outdoorInspector}`} scene={completeProject.document} id={selected} disabled={toolDisabled(['outdoorInspector'])} onPreview={(commands, label) => previewDecorations(commands, label, 'outdoorInspector')} onSelect={select}/></Suspense></div>
                : completeProject && selected && audience === 'gm' && outdoorEntityKind(completeProject.document, selected) ? <div onChangeCapture={event => { if (!(event.target as HTMLElement).closest('[data-outdoor-view-control]')) markFormDraft('outdoorInspector') }} onPointerDownCapture={event => { if ((event.target as HTMLElement).closest('.staircase-cover-board') && !(event.target as HTMLElement).closest('fieldset[disabled]')) markFormDraft('outdoorInspector') }} onClickCapture={event => { if ((event.target as HTMLElement).closest('.connection-route-fields button, .water-preset, .staircase-covers button, [data-route-width-choices] button')) markFormDraft('outdoorInspector') }}><Suspense fallback={<p role="status">正在打开室外对象属性…</p>}><OutdoorInspector onOpenLayers={openLayers} key={`${selected}-${completeProject.document.revision}-${formReset.outdoorInspector}`} scene={completeProject.document} id={selected} disabled={toolDisabled(['outdoorInspector'])} onPreview={(commands, label) => previewOutdoor(commands, label, undefined, 'outdoorInspector')} onVisualPreview={(commands, label) => preview(commands, label, undefined, 'outdoorInspector')} onSelect={select} onBoundaryEditor={editOutdoorInspectorBoundary} onFocusCanvas={points => focusOutdoorBoundary('outdoorInspector', points)} onEditAutomaticRoad={path => startAutomaticRoad(path, path)}
                  contour={{ resetKey: formReset.terrainContourForm, disabled: toolDisabled(['terrainContourForm']), onBoundaryEditor: editTerrainContour,
                    onFocusCanvas: points => focusOutdoorBoundary('terrainContourForm', points), onPreview: (commands, label) => preview(commands, label, undefined, 'terrainContourForm') }}
                  onFocusPartition={focusPartition} onSelectPartition={selectMany} onPreviewPartition={previewPartition} onExportPartition={(id, targetAudience) => { if (guard()) exportImage(targetAudience, id) }}
                  onDrawScatterExclusion={(id, reason) => { if (guard('outdoorInspector')) { setScatterClearing({ id, reason, points: [], cursor: null }); enterCanvas() } }}/></Suspense></div>
                  : completeProject && selected && audience === 'gm' && (completeProject.document.rooms[selected] || completeProject.document.walls[selected] || completeProject.document.vertices[selected] || completeProject.document.openings[selected] || completeProject.document.notes[selected] || completeProject.document.regions[selected]?.kind === 'manualMask') ? <div onChangeCapture={event => { if (!(event.target as HTMLElement).closest('[data-road-door-start], [data-aggregate-session-control]')) markFormDraft('buildingInspector') }}><BuildingInspector materialChoices={toolScene?.materials} onRoadDoorStart={startDoorRoad} onOpenLayers={openLayers} key={`${selected}-${completeProject.document.revision}-${formReset.buildingInspector}`} scene={completeProject.document} appearance={completeProject.appearance} selected={selected} layerId={currentLayerId} disabled={toolDisabled(['buildingInspector'])} onPreview={(commands, label, privacy, onFailure) => previewBuilding(commands, label, 'buildingInspector', privacy, onFailure)} onSelect={select} onLock={(kind, id, locked) => commit(() => compositionWorkspace.execute([{ type: 'setEditLock', kind, id, locked }]))}/>{completeProject.document.openings[selected]?.kind === 'door' && <PathAttachmentTools project={completeProject} openingId={selected} disabled={toolDisabled(['buildingInspector'])} onDraftChange={() => markFormDraft('buildingInspector')} onPreview={(commands, label) => previewBuilding(commands, label, 'buildingInspector')}/>}</div>
                    : completeProject && visibleProject && selected && audience === 'gm' ? <div>
                        <SceneInspector appearanceDefinitions={toolScene?.propDefinitions} appearanceAction={enhancement?.kind === 'prop' ? editAsset : undefined} showObjectName={false} onOpenLayers={openLayers} onDrawSight={beginSightSketch} onMarkPipePort={(id, port) => {
                          if (guard()) { setPipePortTool({ id, port }); enterCanvas() }
                        }} key={`${selected}-${completeProject.document.revision}-${formReset.propAppearanceForm}`} project={completeProject} selected={selected} busy={toolDisabled(['propAppearanceForm'])} appearanceResetKey={formReset.propAppearanceForm} onAppearanceDraftChange={onPropAppearanceDraft} onFillCopy={beginFillCopy} onFillCopyNumeric={previewNumericFillCopy} fillCopyBusy={!!fillCopy} workspace={compositionWorkspace} onSelect={select} onCommit={commit} onPreview={(commands, description) => preview(commands, description, undefined, Array.isArray(commands) && commands.some(command => (command.type === 'replacePropAppearance' || command.type === 'setPropWaterAppearance')) ? 'propAppearanceForm' : undefined)} onPropCommand={(commands, description, selectionAfterCommit) => editInspectorProp(selected, commands, description, selectionAfterCommit)}/>
                      </div> : <>
          {!ids.length && emptyFloorActions ? <section className="workspace-inspector-section workspace-empty-start">
            <h2>开始绘制</h2><p className="asset-muted">从一间房或一块地面开始。</p>{emptyFloorActions}
          </section> : <p className="workspace-empty-hint">{audience === 'player' ? '画布和对象列表显示玩家可见内容。' : '选中画布或场景列表里的对象，即可查看属性。'}</p>}
        </>}
      </Suspense>
      {completeProject && selected && audience === 'gm' && !openingTool && !placement && <AssociatedNotes scene={completeProject.document} selectedId={selected} onSelect={select}/>}
      {completeProject && audience === 'gm' && selected && ['rooms', 'terrainAreas', 'walls', 'paths', 'terrainEdges', 'terrainConnections'].some(kind => Object.hasOwn(completeProject.document[kind as 'rooms'], selected)) && <section className="workspace-inspector-section workspace-surface-actions"><h3>表面外观</h3><button className="secondary asset-wide" onClick={() => { if (guard()) { setVisualTab('surface'); setSurfaceRequest(value => value + 1); inspect('visual') } }}>材质与铺装</button><button className="secondary asset-wide" onClick={() => openResources('library')}>从素材选择材质</button>{editAsset}</section>}
      {enhancement?.kind === 'prop' && (openingTool || placement) && editAsset}
      {!restore && !structureRestore && project && selectedIds.length > 0 && audience === 'gm' && !placement && <button className="secondary asset-wide" disabled={busy || editingBlocked} onClick={event => {
        const b = event.currentTarget.getBoundingClientRect(), bounds = project.document.exportBoundsMm
        openMenu(project.document.props[selectedIds[0]]?.positionMm ?? { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) }, [...selectedIds], { x: b.left, y: b.bottom }, event.currentTarget)
      }}>更多操作</button>}
      {completeProject && audience === 'gm' && !restore && !structureRestore && ids.length > 0 && <>
        <details className="workspace-advanced" open={appearanceOpen} onToggle={event => setAppearanceOpen(event.currentTarget.open)}><summary>外观与图层调整</summary><div onChangeCapture={() => markFormDraft('appearanceForm')}><AppearancePanel key={`${panelKey}-${formReset.appearanceForm}`} project={completeProject} ids={ids} layerId={inspectedLayerId || currentLayerId} scopeKind="targets" disabled={toolDisabled(['appearanceForm'])} onPreview={(commands, description) => preview(commands, description, undefined, 'appearanceForm')}/></div></details>
        <details className="workspace-advanced" open={prefabToolsOpen} onToggle={event => setPrefabToolsOpen(event.currentTarget.open)}><summary>组合与重复布置</summary>{prefabTools}</details>
      </>}
    </aside> }}</SelectionSubscriber>
  const reviewPanel = <>{(structureRestore || restore) && <Suspense fallback={<p role="status">正在打开历史恢复审查…</p>}>{structureRestore && <StructureRestoreChangesPanel preview={structureRestore} current={completeProject!}/>} {restore && <RestoreChangesPanel preview={restore} current={completeProject!}/>}</Suspense>}
          {terrainLocalPreview && <div className="asset-structure-preview" role="status" aria-label="局部地形联动候选">
            <div><strong>局部地形联动候选 · 主工程尚未改变</strong><span>影响 {terrainLocalPreview.result.changedIds.length} 项；范围外内容已保留。</span></div>
            <button className="primary" disabled={busy} onClick={() => void adoptTerrainLocal()}>保护并采用</button>
            <button className="secondary" disabled={busy} onClick={cancelTerrainLocal}>取消局部地形预览</button>
          </div>}
          {terrainPreview && <div className="asset-structure-preview" role="status"><div><strong>自然地形候选 · 主工程尚未改变</strong><span>请审阅下方方案，再采用或取消。</span>{terrainPreview.baseMap && <><span>{terrainPreview.baseMap.source === 'server' ? '服务端' : '本机'}程序生成。{Object.keys(terrainPreview.project.document.surfaceRules).length > 0 ? '此规则候选当前仅可直接采用，之后可手工编辑。' : terrainPreview.continuationSource ? '可直接采用底图，或在此底图上继续 AI 修改。' : '可直接采用合法底图。'}</span><details><summary>技术详情 · 本次生成</summary><span aria-label="程序底图本次预算">{terrainPreview.baseMap.source === 'server' ? '服务端' : '本机'}程序生成 · {terrainPreview.baseMap.version === 3 && terrainPreview.baseMap.budgetProfile ? `编辑目标 ${terrainPreview.baseMap.initialOperationCost}/${terrainPreview.baseMap.operationLimit} · ${terrainPreview.baseMap.budgetProfile.profileId} 档；轮廓点 ${terrainPreview.baseMap.budgetUsage?.geometryPoints ?? 0}/${terrainPreview.baseMap.budgetProfile.limits.geometryPoints}，计算采样 ${terrainPreview.baseMap.budgetUsage?.fieldEvaluations ?? 0}/${terrainPreview.baseMap.budgetProfile.limits.fieldEvaluations}。` : terrainPreview.baseMap.version === 2 ? baseMapGenerationBudget && 'complexityCost' in baseMapGenerationBudget ? `生成目标 ${baseMapGenerationBudget.semanticCost}/${CONTINUATION_POLICY.generationTargets}，余 ${CONTINUATION_POLICY.generationTargets - baseMapGenerationBudget.semanticCost}；展开复杂度 ${baseMapGenerationBudget.complexityCost}/256。` : `生成目标凭证不可用；已验证展开复杂度 ${terrainPreview.baseMap.initialOperationCost}/256。` : `本次编辑量 ${terrainPreview.baseMap.initialOperationCost}/256，余 ${terrainPreview.baseMap.remainingOperationCost}。`}生成额度独立记录。</span></details></>}{terrainPreview.continuationError && <span role="alert">此底图仍可独立采用；AI 接续不可用：{terrainPreview.continuationError}</span>}</div>{baseMapPreview && Object.keys(baseMapPreview.project.document.surfaceRules).length === 0 && <button className="primary" disabled={busy || terrainBusy || aiCritical} onClick={() => { if (canPrepareAuthoring()) { setSidebar('ai'); revealPanel('resources') } }}>继续用 AI 修改底图</button>}</div>}{structure && <section className="asset-structure-preview workspace-candidate-review" aria-label="候选审阅">
            <div className="workspace-candidate-body">
              <strong className="workspace-candidate-title">{structure.description} · 候选预览</strong>
              <p className="workspace-confirm-help">{structure.libraryPublication ? '发布后，固定新版会出现在「我的素材」。旧实例可按需同步。' : '确认下方改动后点击应用（随时可 Ctrl+Z 撤销）。'}</p>
              {!!structure.prefabRevisionNotes?.length && <ul aria-label="模块版本改动">{structure.prefabRevisionNotes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
              {structure.privacyReview && <>
                <Suspense fallback={<p role="status">正在打开秘密设置预览…</p>}>
                  <PrivacyMaskReviewControls key={structure.privacyIteration ?? 0} scene={structure.document} floorId={structure.privacyReview.floorId}
                    commands={structure.commands as SceneCommand[]} disabled={busy}
                    onDraftChange={dirty => setStructure(current => current?.prepared === structure.prepared ? { ...current, privacyAdjusting: dirty, publicPrivacyConfirmed: undefined } : current)}
                    onRecheck={(commands, onFailure) => recheckPrivacy(structure, commands, onFailure)}/>
                  <PrivacyComparisonPreview project={structure.prepared.project} floorId={structure.privacyReview.floorId}
                    publicImpacts={structure.privacyReview.publicImpacts}
                    onReadyChange={ready => setStructure(current => current?.prepared === structure.prepared && current.privacyReady !== ready ? { ...current, privacyReady: ready } : current)}/>
                  {structure.privacyReview.coverageIssues.length > 0 && <details><summary>查看本次补齐的具体范围</summary><PrivacyCoverageNotice scene={structure.document} issues={structure.privacyReview.coverageIssues} repaired/></details>}
                </Suspense>
              </>}
              <Suspense fallback={<p role="status">正在打开候选详情…</p>}>
                {structure.furnishing && <RoomFurnishingReview review={structure.furnishing}/>}
                {!!structure.inlayReview?.length && <TerrainInlayReviewPanel scene={structure.prepared.document} rows={structure.inlayReview}/>}
                {!!structure.assetQuality?.length && <AssetQualityReview resources={structure.prepared.project.resources} assessments={structure.assetQuality} acknowledgedKeys={structure.qualityAcknowledgments ?? []} disabled={busy} onAcknowledgedKeysChange={keys => setStructure(current => current?.prepared === structure.prepared ? { ...current, qualityAcknowledgments: keys } : current)}/>}
              </Suspense>
              {CandidateDetails ? <CandidateDetails current={completeProject!} candidate={structure.prepared.project} commands={structure.commands} budgetUsage={structure.prepared.budgetUsage} budgetProfile={structure.prepared.budgetProfile} aggregateBoundaryImpact={structure.prepared.aggregateBoundaryImpact}/>
                : candidateDetails && 'error' in candidateDetails ? <p role="alert">{candidateDetails.error}</p> : <p role="status">正在加载实际改动…</p>}
              {structure.layerIds && <span>{structure.layerIds.map(id => completeProject?.document.userLayers[id]?.name ?? id).join(' · ')}</span>}
              {!!structure.scopeIds?.length && <><AffectedObjectNames before={completeProject!.document} after={structure.document} ids={structure.scopeIds}/>
                <details className="layer-preview-scope"><summary>查看涉及对象</summary><textarea readOnly aria-label="涉及对象编号" rows={4} value={structure.scopeIds.join('\n')}/></details>
              </>}
              {structure.fillCopy && <div className="fill-copy-summary" aria-label="填充复制参数"><strong>填充复制 · {structure.fillCopy.report.sourceKind === 'prefab' ? '组合' : '独立物件'} · 新增 {structure.fillCopy.report.count} 份 · 独立编辑对象 {structure.fillCopy.cost.total}/{structure.fillCopy.cost.limit}</strong>
              <p>每份偏移 {formatDistanceMm(structure.fillCopy.report.stepMm.x, structure.document.units.display)}, {formatDistanceMm(structure.fillCopy.report.stepMm.y, structure.document.units.display)}；方向 {Math.round(Math.atan2(structure.fillCopy.report.stepMm.y, structure.fillCopy.report.stepMm.x) * 180 / Math.PI)}°；首件 ({formatDistanceMm(structure.fillCopy.report.positions[0]!.x, structure.document.units.display)}, {formatDistanceMm(structure.fillCopy.report.positions[0]!.y, structure.document.units.display)}) · 末件 ({formatDistanceMm(structure.fillCopy.report.positions.at(-1)!.x, structure.document.units.display)}, {formatDistanceMm(structure.fillCopy.report.positions.at(-1)!.y, structure.document.units.display)})；支撑/锁依赖 {structure.fillCopy.report.dependencyIds.length} 项 · 重叠 {structure.fillCopy.report.overlaps.length} 处。</p>
            </div>}
            </div>
            <div className="workspace-candidate-actions">
              {structure.privacyReview && structure.privacyReview.publicImpacts.length > 0 && <label className="building-check"><input type="checkbox" aria-label="确认遮罩对公开内容的影响" checked={structure.publicPrivacyConfirmed ?? false} disabled={!structure.privacyReady || busy} onChange={event => setStructure(current => current?.prepared === structure.prepared ? { ...current, publicPrivacyConfirmed: event.target.checked } : current)}/>已检查玩家图，接受这些公开内容受到的遮挡</label>}
              <div className="workspace-candidate-buttons">
                {structure.privacyReview && <button className="secondary" disabled={busy} onClick={() => cancelStructurePreview(true)}>返回调整秘密设置</button>}
                {structure.furnishing && <button className="secondary" disabled={busy} onClick={() => { cancelStructurePreview(); openFurnishing() }}>返回调整布置</button>}
                <button className="secondary" disabled={busy} onClick={() => cancelStructurePreview(false)}>{structure.libraryPublication ? '取消发布模块'
                  : structure.kind === 'image-enhancement' ? '取消图像预览' : structure.fillCopy ? '取消填充复制预览'
                    : structure.afterUse ? '取消素材添加' : structure.assetBatch ? '取消素材导入预览'
                      : structure.kind === 'batch' ? '取消批量预览' : structure.kind === 'outdoor' ? '取消室外预览'
                        : structure.kind === 'building' ? '取消结构预览' : '取消预览'}</button>
                <button className="primary" disabled={busy || !!structure.privacyReview && (!structure.privacyReady || structure.privacyAdjusting || structure.privacyReview.publicImpacts.length > 0 && !structure.publicPrivacyConfirmed)
                  || !assetQualityAcknowledgmentsComplete(structure.assetQuality ?? [], structure.qualityAcknowledgments)} onClick={adoptStructurePreview}>
                  {structure.libraryPublication ? '发布到我的素材' : structure.kind === 'image-enhancement' ? '采用图像候选' : structure.fillCopy ? '采用填充复制'
                    : structure.afterUse ? structure.afterUse.selector.kind === 'material' ? '添加并应用材质' : '添加并继续放置'
                      : structure.assetBatch ? '采用所选素材' : structure.kind === 'batch' ? '应用批量修改' : '应用修改'}
                </button>
              </div>
            </div>
          </section>}
          {restore && <div className="asset-structure-preview history-restore-banner" role="status" aria-label="局部恢复候选"><div><strong>{restore.snapshot.name} · 局部恢复预览</strong><span>{restore.plan.request.ids.length} 件请求 · {restore.plan.changes.length} 件变化 · 当前 r{restore.currentRevision}</span><label className="building-check"><input type="checkbox" aria-label="确认恢复完整影响范围" checked={restoreConfirmed} onChange={event => setRestoreConfirmed(event.target.checked)}/>确认下方列出的全部依赖与跨层变化</label></div><button className="secondary" disabled={busy} onClick={() => { compositionWorkspace.cancelRestore(restore); setRestore(null); setMessage('已取消局部恢复预览，工程未修改。') }}>取消局部恢复</button><button className="primary" disabled={busy || !restore.plan.changed || !restoreConfirmed} onClick={() => void action(async () => { try { await compositionWorkspace.applyRestore(restore); setSelected(null); setMessage(`已保护恢复前工程并恢复「${restore.snapshot.name}」的所选内容，可撤销；保存状态见右上角。`) } finally { setRestore(null); setHistoryRefresh(value => value + 1) } }, '采用局部恢复')}>保护当前并采用</button></div>}
          {structureRestore && <div className="asset-structure-preview history-restore-banner" role="status" aria-label="结构恢复候选"><div><strong>{structureRestore.snapshot.name} · 结构恢复预览</strong><span>{structureRestore.plan.request.ids.length} 项请求 · {structureRestore.plan.changes.length} 项变化 · 当前 r{structureRestore.currentRevision}</span></div><button className="secondary" disabled={busy} onClick={() => { compositionWorkspace.cancelStructureRestore(structureRestore); setStructureRestore(null); showTransientMessage('已取消结构恢复。') }}>取消结构恢复</button><button className="primary" disabled={busy || !structureRestore.plan.changed} onClick={() => void action(async () => { try { await compositionWorkspace.applyStructureRestore(structureRestore); setSelected(null); showTransientMessage('已恢复所选结构（Ctrl+Z 可撤销）') } finally { setStructureRestore(null); setHistoryRefresh(value => value + 1) } }, '采用结构恢复')}>保护当前并采用结构恢复</button></div>}

</>
  const canvasPreviewActions = placedPreview ? terrainPreview ? { adopt: adoptTerrain, discard: cancelTerrain, task: terrainPreview.composition ? 'composition' as const : 'natural' as const }
    : interiorPreview ? { adopt: adoptInterior, discard: cancelInterior, task: 'interior' as const }
    : forestPreview ? { adopt: adoptForest, discard: cancelForest, task: 'forest' as const }
    : volcanoPreview ? { adopt: adoptVolcano, discard: cancelVolcano, task: 'volcano' as const }
    : mixedPreview ? { adopt: adoptMixed, discard: cancelMixed, task: 'mixed' as const } : null : null
  const preparingTask = allGenerationTasks.find(task => task.id === preparingDomain)
  const activeBoundaryEditor = audience === 'gm' && outdoorBoundaryEditor && (detailMode === 'outdoor' || detailMode === 'selection' || formDrafts[outdoorBoundaryEditor.owner])
    ? outdoorBoundaryEditor : audience === 'gm' && boundaryEditor && (detailMode === 'visual' || formDrafts.visualForm)
      ? { ...boundaryEditor, owner: 'visualForm' as const } : null
  const exitInspectionModes = [
    atmosphereBypass && { label: '原色', exit: '退出原色对比', run: () => setAtmosphereBypass(false) },
    groundView && { label: '地面', exit: '退出地面查看', run: () => setGroundView(false) },
    activeSight && { label: '视野', exit: '退出临时视野', run: () => setSightView(null) },
    partitionOutline && { label: '分区', exit: '退出分区迷雾预览', run: () => setPartitionView(undefined) },
  ].filter(mode => !!mode)
  const canvasPanel = <main className="asset-center">
          {activeMapPick && audience === 'gm' && <div className="workspace-canvas-hint" role="status">
            <span>{mapPickHint}</span>
            <button type="button" className="secondary" onClick={cancelMapPick}>{activeMapPick.kind === 'align' ? '取消对齐' : '取消连接'}</button>
          </div>}
          {preparingTask && <div className="workspace-generation-bar" role="group" aria-label="画布生成进度">
            <span role="status" aria-label={`${preparingTask.label}候选状态`}>正在准备{preparingTask.label}…</span>
            <button className="secondary" type="button" onClick={() => {
              if (preparingDomain) cancelDomain(preparingDomain, false, preparingDomain === 'mixed')
              setGenerationDialogOpen(false)
            }}>取消{preparingTask.label}预览</button>
          </div>}
          {canvasPreviewActions && <div className="workspace-generation-bar" role="group" aria-label="当前画布生成预览">
            <span role="status">生成预览。可点选对象查看，加入后可编辑。</span>
            <button className="secondary" type="button" onClick={() => inspect('review')}>候选详情</button>
            <button className="secondary" type="button" disabled={busy} onClick={() => { canvasPreviewActions.discard(false); chooseGeneration(canvasPreviewActions.task) }}>调整参数</button>
            <button className="secondary" type="button" disabled={busy} onClick={() => { canvasPreviewActions.discard(); setDetailMode('selection') }}>放弃生成</button>
            <button className="primary" type="button" disabled={busy} onClick={() => void canvasPreviewActions.adopt()}>加入当前画布</button>
          </div>}
          {generationPick && <div className="workspace-generation-bar">
            <span role="status">{generationPick.first ? '再点一下范围的对角。' : '点选生成范围的第一个角，再点对角。'}</span>
            <button type="button" className="secondary" onClick={generationScopeTool?.onCancel}>返回生成设置</button>
          </div>}
          {terrainGuideTool && terrainGuidePick && <div className="workspace-generation-bar">
            <span role="status">{terrainGuideTool.label}</span>
            {terrainGuideTool.onFinish && <button type="button" className="primary" disabled={terrainGuidePick.points.length < 2} onClick={terrainGuideTool.onFinish}>使用河道走向</button>}
            <button type="button" className="secondary" onClick={terrainGuideTool.onCancel}>返回生成设置</button>
          </div>}
          {completeProject && audience === 'gm' && <LayerSelectionNotice scene={completeProject.document} currentLayerId={currentLayerId} hiddenLayerIds={hiddenLayerIds} soloLayerId={soloLayerId} currentOnly={currentOnly} disabled={editDisabled}
            onOpenLayers={openLayers} onShow={id => changeSelectionView(() => setHiddenLayerIds(current => { const next = new Set(current); next.delete(id); return next }))} onExitSolo={() => changeSelectionView(() => setSoloLayerId(null))} onAllLayers={() => changeSelectionView(() => setCurrentOnly(false))}/>}
          {extension && <div className="workspace-canvas-hint" role="status" aria-label="扩建房间提示">
            <span>{extension.wall ? '向外拖动后松开，或点击新房间的外沿。' : '从高亮外墙向外拖出房间，也可以依次点击外墙和新房间的外沿。'}</span>
            <button className="secondary" onClick={() => inspect('selection')}>填写尺寸</button><button className="secondary" onClick={() => setSketch(null)}>退出扩建</button>
          </div>}
          {sketch && sketch.kind !== 'extension' && <div className="workspace-canvas-hint" role="status" aria-label={sketch.kind === 'ruler' ? '量尺操作提示' : '房间绘制提示'}>
            <span>{sketch.kind === 'ruler' ? '点击起点和终点测量距离。' : finishBuilding ? '确认轮廓后，按 Enter 完成。' : sketch.kind === 'rectangle' ? '点击矩形的两个对角。' : '点击至少三个顶点绘制房间。'}</span>
            {finishBuilding && <button className="primary" disabled={busy || editingBlocked} onClick={() => finishBuilding('finish')}>完成房间</button>}
            <button className="secondary" disabled={busy || editingBlocked} onClick={() => setSketch(null)}>退出{sketch.kind === 'ruler' ? '量尺' : '房间绘制'}</button>
          </div>}
          {automaticRoad?.pending && audience === 'gm' && <div className="workspace-canvas-hint">
            {automaticRoad.loadError ? <span role="alert">{automaticRoad.loadError}</span> : <span role="status">正在加载自动选路工具…</span>}
            <button type="button" className="secondary" onClick={automaticRoad.cancel}>退出自动选路</button>
          </div>}
          {automaticRoad && !automaticRoad.pending && audience === 'gm' && <div className="workspace-canvas-hint" aria-label="自动道路草稿">
            <span role="status">{automaticRoad.problem ?? automaticRoad.label}{automaticRoad.lengthMm !== undefined && !automaticRoad.problem && completeProject && ` · ${formatDistanceMm(automaticRoad.lengthMm, completeProject.document.units.display)}${automaticRoad.steps ? ` · ${automaticRoad.steps} 级台阶` : ''}`}</span>
            {automaticRoad.canEditLanding && (automaticRoad.landing && completeProject ? <fieldset className="workspace-form-pair" disabled={busy || editingBlocked}>
              <NumberInput label="平台长度" value={automaticRoad.landing.lengthMm} displayUnit={completeProject.document.units.display} onCommit={lengthMm => automaticRoad.updateLanding({ lengthMm })}/>
              <NumberInput label="平台高程" value={automaticRoad.landing.elevationMm} displayUnit={completeProject.document.units.display} onCommit={elevationMm => automaticRoad.updateLanding({ elevationMm })}/>
              <button type="button" className="secondary" onClick={automaticRoad.restoreLanding}>恢复平台自动</button>
            </fieldset> : <button type="button" className="secondary" disabled={busy || editingBlocked} onClick={() => automaticRoad.updateLanding()}>固定歇脚平台</button>)}
            {automaticRoad.canRestore && <button type="button" className="secondary" disabled={busy || editingBlocked} onClick={automaticRoad.restore}>恢复此点自动</button>}
            <button type="button" className="primary" disabled={busy || editingBlocked || !automaticRoad.ready} onClick={automaticRoad.finish}>铺设道路</button>
            <button type="button" className="secondary" disabled={busy || editingBlocked} onClick={automaticRoad.cancel}>退出自动选路</button>
          </div>}
          {outdoorSketch && !automaticRoad && <div className="workspace-canvas-hint" role="status" aria-label="地形绘制提示">
            <span>{outdoorSketch.points.length} 个点 · {finishOutdoor ? '按 Enter 完成绘制。' : '道路与连接至少两点，地形与区域至少三点。'}</span>
            {finishOutdoor && <button className="primary" disabled={busy || editingBlocked} onClick={finishOutdoor}>完成绘制</button>}
            <button className="secondary" disabled={busy || editingBlocked} onClick={() => setOutdoorSketch(null)}>退出地形绘制</button>
          </div>}
          {sightSketch && <div className="workspace-canvas-hint" role="status" aria-label="遮挡线绘制提示">
            <span>在物件背面取点 · {sightSketch.points.length} 个点</span>
            <button className="primary" disabled={busy || editingBlocked || sightSketch.points.length < 2} onClick={finishSightSketch}>完成遮挡线</button>
            <button className="secondary" disabled={busy || editingBlocked} onClick={() => setSightSketch(null)}>取消绘制遮挡线</button>
          </div>}
          {openingTool && <div className="workspace-canvas-hint">点击目标墙面，门窗将以点击位置为中心。净宽可在「放置门窗」面板调整；Esc 退出。</div>}
          {scatterClearing && <div className="workspace-canvas-hint" role="status" aria-label="留空区绘制提示">
            <span>{scatterClearing.points.length} 个顶点</span>
            <button type="button" className="primary" disabled={busy || editingBlocked || scatterClearing.points.length < 3} onClick={finishScatterClearing}>完成留空区</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setScatterClearing(null)}>取消圈定留空区</button>
          </div>}
          <div className="asset-view-bar" style={{ display: 'flex', flexWrap: 'nowrap', position: 'relative', gap: 6 }}>
            {viewFloors.length > 1 ? <div className="workspace-floor-switch">
              <select aria-label="当前楼层" value={activeFloorId} disabled={editDisabled || !!activeMapPick} onChange={event => changeFloor(event.target.value)}>
                {viewFloors.map(floor => <option key={floor.id} value={floor.id}>{floor.name}</option>)}
              </select>
            </div> : viewFloors.length === 1 && <span title={viewFloors[0].name} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{viewFloors[0].name}</span>}
            <div role="group" aria-label="预览受众" className="asset-audience" style={{ flex: 'none' }}>
              <button disabled={editDisabled} aria-pressed={audience === 'gm'} onClick={() => { if (guard()) { setPartitionView(undefined); setAudience('gm') } }}>主持人</button>
              <button disabled={editDisabled} aria-pressed={audience === 'player'} onClick={() => {
                if (!guardAssetEditorDeparture() || !guard()) return
                setPartitionView(undefined); setAudience('player'); setGroundView(false); setAtmosphereBypass(false)
                setSelected(null); setDetailMode('selection'); setCatalogDetailOpen(false)
              }}>玩家</button>
            </div>
            {obliqueBundle && visibleFloorId && <div className="asset-view-actions" role="group" aria-label="3D 斜俯视" title="3D 斜俯视" style={{ flex: 'none' }}>
              <ObliquePreview bundle={obliqueBundle} floorId={visibleFloorId} audience={audience} hiddenLayerIds={renderHiddenLayers} disabled={editDisabled || !!pendingArtStyle || !!comparison}/>
            </div>}
            {exitInspectionModes.length > 0 && <div className="asset-view-actions" role="group" aria-label="退出当前查看模式" style={{ overflowX: 'auto', flexWrap: 'nowrap', gap: 4 }}>
              {exitInspectionModes.map(mode => <button key={mode.label} type="button" className="secondary" aria-label={mode.exit} title={mode.exit} onClick={mode.run}
                style={{ borderRadius: 999, flex: 'none', paddingInline: 5 }}>{mode.label} ×</button>)}
            </div>}
            {project && <details ref={viewOptions} className="workspace-view-more" style={{ position: 'static', marginInlineStart: 'auto' }} onKeyDown={event => {
              if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !event.currentTarget.open
                || (event.target as HTMLElement).closest('.map-workshop')?.querySelector('[aria-expanded="true"]')) return
              event.preventDefault(); event.stopPropagation()
              event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus()
            }}>
              <summary>视图选项</summary>
              <section aria-label="视图选项" style={{ width: 'min(212px, calc(100% - 8px))', minWidth: 0 }}>
                  <span>{viewBoundsLabel}</span>
                  {audience === 'gm' && <>
                    <button type="button" className="secondary" disabled={busy || !!pendingArtStyle || !!comparison} aria-pressed={atmosphereBypass}
                      title="仅在主持人预览中关闭调色、点光、薄雾和滤镜。" onClick={() => setAtmosphereBypass(value => !value)}>原色对比</button>
                    <button type="button" className="secondary" disabled={editDisabled} aria-pressed={groundView} onClick={() => setGroundView(value => !value)}>地面查看</button>
                    <button type="button" className="secondary" disabled={busy || !activeSight && editDisabled} aria-pressed={!!activeSight} onClick={event => {
                      if (activeSight) { setSightView(null); return }
                      if (!completeProject || !guard()) return
                      setSightView({ sceneId: completeProject.document.sceneId, floorId: activeFloorId, origin: null })
                      closeViewOptions()
                      enterCanvas()
                    }}>临时视野</button>
                    {mapScene?.mapMode === 'scene' && <MapWorkshop key={mapScene.sceneId} scene={mapScene} floorId={activeFloorId}
                      disabled={editDisabled || !!activeMapPick} canReturn={activeMapReturn?.sceneId === mapScene.sceneId && !!mapScene.floors[activeMapReturn.floorId]}
                      showEntries={showMapEntries} underlayId={mapUnderlayId}
                      onSelect={id => { if (changeFloor(id)) { setMapReturn([]); closeViewOptions() } }}
                      onReturn={() => {
                        if (!activeMapReturn || !guard()) return
                        navigateEntrance(activeMapReturn.floorId, activeMapReturn.point)
                        setMapReturn(history => history.slice(0, -1))
                        closeViewOptions()
                      }}
                      onUnderlay={referenceId => setMapUnderlay(referenceId ? { sceneId: mapScene.sceneId, floorId: activeFloorId, referenceId } : undefined)}
                      onAlign={startMapAlignment}
                      onShowEntries={() => setShowMapEntries(value => !value)} onChange={changeMap} onLink={startMapLink}
                      onAssignBasis={assignMapBasis} onOpenInstance={openMapInstance}
                      onCopy={(name, asLevel) => {
                        const id = newId()
                        const placeId = asLevel ? owningMapPlace(mapScene, activeFloorId)?.id : undefined
                        changeMap([{ type: 'copyMap', floorId: activeFloorId, newFloorId: id, name, ...(placeId ? { placeId } : {}) }], id)
                      }}/>}
                  </>}
              </section>
            </details>}
          </div>
          {sightOverlay?.error && <p className="workspace-canvas-hint" role="status">{sightOverlay.error}</p>}
          {domainOperationState.local.phase === 'preparing' && <div className="asset-structure-preview" role="status" aria-label="局部重生成候选状态"><div><strong>正在准备局部重生成</strong><span>在地形的「局部重生成」中审阅实际修改与依赖，再保护并采用。</span></div><button className="secondary" disabled={busy} onClick={cancelLocalGeneration}>取消局部候选</button></div>}
          {regionalBusy && <div className="asset-structure-preview" role="status" aria-label="区域候选状态"><div><strong>{regionalBusy ? '正在准备区域完整候选' : '区域候选 · 主工程尚未改变'}</strong><span>在生成面板审阅后采用或取消。</span></div><button className="secondary" disabled={busy} onClick={cancelRegional}>取消区域预览</button></div>}
          {terrain.state.edit.phase === 'preparing' && <div className="asset-structure-preview" role="status" aria-label="局部地形候选"><div><strong>正在计算局部地形修改</strong><span>可取消计算，当前工程保持。</span></div><button className="secondary" disabled={busy} onClick={cancelTerrainEditing}>取消局部地形预览</button></div>}
          {terrain.state.refresh.phase === 'preparing' && <div className="asset-structure-preview" role="status" aria-label="局部地形联动进度">
            <div><strong>正在计算局部地形联动</strong><span>正在读取过渡、素材和依赖闭包。</span></div>
            <button className="secondary" disabled={busy} onClick={cancelTerrainLocal}>取消局部地形预览</button>
          </div>}
          {aiPreview && audience === 'gm' && <div className="ai-preview-banner" role="status"><strong>{aiShown ? 'AI草稿预览 · 主工程未改变' : baseMapPreview ? '正在查看程序底图' : '正在查看主工程'}</strong><span>草稿 {aiPreview.draftRevision} · {aiPreview.changes.length} 件差异</span><button disabled={aiCritical || busy} onClick={() => { if (showAiDraft) setShowAiDraft(false); else if (canPrepareAuthoring()) setShowAiDraft(true) }}>{aiShown ? baseMapPreview ? '查看程序底图' : '查看主工程' : '查看AI草稿'}</button></div>}
          {templatePlacement && audience === 'gm' && !structure && <section className="template-placement-controls" aria-label="模板画布放置" onFocusCapture={event => { if (event.target instanceof HTMLInputElement && event.target.type === 'number') setTemplatePlacement(current => current ? { ...current, follow: false } : null) }}>
            <strong>{templatePlacement.entry.name} · {templatePlacement.placement.quarterTurns * 90}°</strong>
            <span>支撑：{templatePlacement.placement.supportRef.id} · 图层：{completeProject?.document.userLayers[templatePlacement.placement.layerId]?.name}</span>
            <label>X米<input aria-label="画布模板锚点X米" type="number" step="0.001" value={templatePlacement.placement.anchorMm.x / 1000} disabled={busy} onChange={event => { const x = Math.round(Number(event.target.value) * 1000); if (Number.isSafeInteger(x)) setTemplatePlacement(current => current ? { ...current, placement: { ...current.placement, anchorMm: { ...current.placement.anchorMm, x } } } : null) }}/></label>
            <label>Y米<input aria-label="画布模板锚点Y米" type="number" step="0.001" value={templatePlacement.placement.anchorMm.y / 1000} disabled={busy} onChange={event => { const y = Math.round(Number(event.target.value) * 1000); if (Number.isSafeInteger(y)) setTemplatePlacement(current => current ? { ...current, placement: { ...current.placement, anchorMm: { ...current.placement.anchorMm, y } } } : null) }}/></label>
            <button className="secondary" disabled={busy || editingBlocked} onClick={rotateTemplate}>旋转模板90°</button>
            <button className="secondary" aria-pressed={templatePlacement.follow} disabled={busy || editingBlocked} onClick={() => setTemplatePlacement(current => current ? { ...current, follow: !current.follow } : null)}>{templatePlacement.follow ? '暂停鼠标跟随' : '启用鼠标跟随'}</button>
            <label><input type="checkbox" checked={templatePlacement.repeat} disabled={busy || editingBlocked} onChange={event => setTemplatePlacement(current => current ? { ...current, repeat: event.target.checked } : null)}/>连续放置</label>
            <button className="secondary" disabled={busy || editingBlocked} onClick={() => void previewSceneTemplate(templatePlacement.entry, templatePlacement.placement, new AbortController().signal).catch(error => setMessage(`模板未放置：${String(error)}`))}>放置模板</button>
            <button className="secondary" disabled={busy || editingBlocked} onClick={cancelTemplatePlacement}>结束模板放置</button>
            {templateSketch?.issues.length ? <p role="status">{templateSketch.issues.join('。')}</p> : null}
          </section>}
          {completeProject && visibleFloor && audience === 'gm' && completeProject.document.mapMode === 'scene' && !hasCandidate && !placement && !outdoorSketch && !terrainEditCanvas && !canopyBrush && sidebar === 'outdoor' &&
            (reliefMode?.floorId === activeFloorId && reliefMode.sceneId === completeProject.document.sceneId ? <Suspense fallback={<div className="terrain-relief-tools"><span role="status">正在打开起伏笔刷…</span><button type="button" className="secondary" onClick={closeReliefBrush}>退出起伏笔刷</button></div>}><ReliefBrushTools key={panelKey} scene={completeProject.document} areaId={reliefMode.areaId} floorId={activeFloorId} layerId={currentLayerId}
              hiddenLayers={renderHiddenLayers} disabled={editDisabled} onTool={setReliefBrush} onCancel={closeReliefBrush}
              onPreview={(commands, label, id) => previewOutdoor(commands, label, id)}/></Suspense>
              : <div className="terrain-relief-tools"><button type="button" className="secondary" disabled={editDisabled} onClick={() => {
                if (!guard()) return
                const ids = selectionSession.getSnapshot(), area = ids.length === 1 ? completeProject.document.terrainAreas[ids[0]] : undefined
                setReliefMode({ floorId: activeFloorId, sceneId: completeProject.document.sceneId, areaId: area?.floorId === activeFloorId ? area.id : undefined })
                enterCanvas()
              }}>起伏笔刷</button></div>)}
          <div className={`asset-stage${generationDrawing ? ' generation-sketch-stage' : ''}`} tabIndex={generationDrawing ? -1 : undefined}>
            {!generationFloor && !drawingHasCandidate && (generationDrawing || preparingDomain) ? <div className="generation-sketch-standalone">
              {generationDrawing && <GenerationSketch playback={generationDrawing} onComplete={finishDrawing}/>}
            </div> : visibleProject && visibleFloor ? <AssetCanvas floorId={visibleFloorId} key={panelKey} groundView={groundView} toolControlsTarget={toolControlsTarget} viewControlsTarget={viewControlsTarget}
            generationPlayback={generationDrawing && { playback: generationDrawing, complete: drawingHasCandidate,
              baseline: placedPreview && completeProject?.document, onComplete: finishDrawing }}
            project={visibleProject} persistenceBusy={state.status === 'unsaved' || state.status === 'saving'} editorSource={editorSource}
            artStyleDraft={artStylePreview} onArtStylePaint={setPaintedArtStyle}
            artStyleComparison={comparison ? { divider: artStyleDivider, onChange: setArtStyleDivider, style: artStyleA, onPaint: alternatives ? setPaintedArtStyleA : undefined,
              labels: alternatives ? [artStyleSideLabel('a', alternatives.a), artStyleSideLabel('b', alternatives.b)] : undefined } : undefined}
            selectionOptions={selectionOptions} pointHitTest={pointHitTest} boundsSelector={boundsSelector}
            selectionGeometry={selectionGeometry} selectionSummaryReader={selectionSummaryReader} worldTool={mapWorldTool ?? canvasWorldTool} mapTools={mapCanvasTools}
            terrainBrush={audience === 'gm' ? canopyBrush ?? terrainEditCanvas?.brush ?? (reliefMode && sidebar === 'outdoor' ? reliefBrush : null) : null} fillCopy={fillCopy} onFillCopyPreview={finishFillCopy} onFillCopyCancel={() => setFillCopy(null)}
            visualBoundary={terrainEditCanvas?.boundary ?? activeBoundaryEditor?.boundary}
            visualBoundaryNodesOnly={!terrainEditCanvas?.boundary && activeBoundaryEditor?.nodesOnly}
            onVisualBoundaryChange={next => {
              if (terrainEditCanvas?.onBoundaryChange) terrainEditCanvas.onBoundaryChange(next)
              else activeBoundaryEditor?.onChange(next)
            }} onVisualBoundaryFinish={next => {
              if (terrainEditCanvas?.onBoundaryFinish) terrainEditCanvas.onBoundaryFinish(next)
              else if (activeBoundaryEditor) markFormDraft(activeBoundaryEditor.owner)
            }}
            onWallDragPreview={(wallId, offsetMm) => {
              previewBuilding([{ type: 'translateWall', id: wallId, offsetMm }], '移动墙面', 'buildingInspector')
            }}
            onCopySelection={copySelection} onPasteSelection={pasteSelection}
            onSelectionDragStart={ids => {
              if (!active || !project || audience !== 'gm' || editDisabled || !guard()) return null
              const targets = [...ids], checkpoint = compositionWorkspace.checkpoint()
              if (targets.length === 1 && project.document.paths[targets[0]]?.assembly?.bridge) {
                try {
                  const plan = prepareBridgeDrag(project.document, targets[0], scopedHiddenIds, project.appearance)
                  let current: ReturnType<typeof plan> | undefined
                  return {
                    preview(offsetMm, snapDistanceMm) {
                      try {
                        current = plan(offsetMm, snapDistanceMm)
                        const { command, feedback, snapProblem } = current
                        const message = feedback.some(link => link.state === 'break') ? '红色接头将在放下时断开'
                          : command.attach ? '已吸附，放下将建立桥路链接' : feedback.length ? '相接路端随桥头调整' : snapProblem
                        return { offsetMm: command.offsetMm, message, allowDrop: !!(command.attach || command.offsetMm.x || command.offsetMm.y),
                          links: feedback.filter(link => !scopedHiddenIds.has(link.roadId)).map(({ state, from, to, path }) => ({ state, from, to, band: path && pathPolygon(path) })) }
                      } catch (error) {
                        current = undefined
                        return { offsetMm, message: error instanceof Error ? error.message : String(error), allowDrop: false }
                      }
                    },
                    finish() {
                      if (!current) return
                      try { compositionWorkspace.assertCheckpoint(checkpoint) }
                      catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return }
                      const count = current.feedback.filter(link => link.state === 'break').length
                      const label = count ? `移动桥梁并断开 ${count} 处链接` : current.command.attach ? '移动桥梁并建立桥路链接' : '移动桥梁与已连接路端'
                      previewOutdoor([current.command], label, targets[0], 'outdoorInspector', count > 0)
                    },
                  }
                } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return null }
              }
              if (targets.length === 1 && project.document.rooms[targets[0]]) {
                const id = targets[0], scene = project.document
                if (effectiveEditLocked(scene, id)) { setMessage('请先解除房间或所属图层的锁定。'); return null }
                const { sharedWalls } = roomMoveParts(scene, id)
                return {
                  preview: offsetMm => ({ offsetMm, message: sharedWalls.length ? '放下将分开红色共墙，共墙上的门窗留在原墙' : '移动这一间房',
                    links: sharedWalls.map(wall => {
                      const a = scene.vertices[wall.startVertexId], b = scene.vertices[wall.endVertexId]
                      const from = { x: a.xMm, y: a.yMm }, to = { x: b.xMm, y: b.yMm }
                      return { state: 'split' as const, from, to }
                    }) }),
                  finish(offsetMm) {
                    try { compositionWorkspace.assertCheckpoint(checkpoint) }
                    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return }
                    previewBuilding([{ type: 'moveRoom', id, offsetMm, splitId: newId(), openingsToMove: [] }], '移动单间房及其墙面', 'buildingInspector')
                  },
                }
              }
              const reason = selectionActionReason(project.document, targets, 'move', compositionWorkspace.getManualBudget(targets.length))
              if (reason) { setMessage(reason); return null }
              if (targets.length === 1 && project.document.props[targets[0]]?.pipePorts && completeProject) {
                const id = targets[0], plan = preparePipeDeviceDrag(project.document, id, runtime, completeProject.appearance, renderHiddenLayers)
                let current: ReturnType<typeof plan> | undefined
                return {
                  preview(offsetMm, snapDistanceMm) {
                    try {
                      current = plan(offsetMm, snapDistanceMm)
                      const { feedback, attach, problem } = current
                      const message = feedback.some(link => link.state === 'break') ? '红色管端将在放下时断开'
                        : attach ? '已吸附，放下将建立管端链接' : feedback.length ? '相接管端随设备调整' : problem
                      return { offsetMm: current.offsetMm, message, allowDrop: !!(attach || offsetMm.x || offsetMm.y),
                        links: feedback.filter(link => !renderHiddenLayers.has(project.document.visual.base.base.boundaries[link.pipeId].layerId))
                          .map(link => ({ ...link, kind: 'pipe' as const })) }
                    } catch (error) {
                      current = undefined
                      return { offsetMm, message: error instanceof Error ? error.message : String(error), allowDrop: false }
                    }
                  },
                  finish() {
                    if (!current) return
                    try { compositionWorkspace.assertCheckpoint(checkpoint) }
                    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); return }
                    const changes: SceneCommand[] = [furnitureMove({ type: 'updateProp', id, changes: { positionMm: current.positionMm } })]
                    if (current.attach) changes.push(current.attach)
                    const count = current.feedback.filter(link => link.state === 'break').length
                    const label = count ? `移动设备并断开 ${count} 处管端链接` : current.attach ? '移动设备并连接管端' : '移动设备与相接管端'
                    previewOutdoor(changes, label, id, 'outdoorInspector', count > 0)
                  },
                }
              }
              const item = targets.length === 1 ? project.document.props[targets[0]] : undefined
              const prefab = targets.length === 1 ? project.document.prefabInstances[targets[0]] : undefined
              if (item || prefab) {
                let top: ReturnType<typeof propTopSnap>
                let move: SceneCommand | undefined
                const scene = project.document, id = targets[0], anchor = item?.positionMm ?? scene.prefabInstances[id].anchorMm
                const first = item ?? Object.values(scene.prefabInstances[id].members).flatMap(m => m.propId ? [scene.props[m.propId]] : [])[0]
                const roomName = (id?: string) => id ? scene.rooms[id]?.purpose || '房间' : '房间外'
                return {
                  preview(offsetMm) {
                    const point = { x: anchor.x + offsetMm.x, y: anchor.y + offsetMm.y }
                    move = furnitureMove(item ? { type: 'updateProp', id: item.id, changes: { positionMm: point } }
                      : { type: 'transformPrefab', id, anchorMm: point })
                    const change = move.type === 'moveRoomFurniture' ? move : undefined
                    top = item && Object.keys(scene.attachmentSurfaces ?? {}).length ? propTopSnap(scene, item, point, scopedHiddenIds, change?.supportRef) : undefined
                    if (top && item) {
                      const roomId = top.supportRef.kind === 'room' ? top.supportRef.id : undefined
                      move = item.supportRef.kind === top.supportRef.kind && item.supportRef.id === top.supportRef.id && furnitureRoom(item) === roomId
                        ? undefined : { type: 'moveRoomFurniture', id, positionMm: top.positionMm, supportRef: top.supportRef, ...(roomId ? { roomId } : {}) }
                    }
                    return top ? {
                      offsetMm: { x: top.positionMm.x - anchor.x, y: top.positionMm.y - anchor.y },
                      allowDrop: true, message: '已对准承托面，放下将建立附着',
                      links: [{ state: 'attach', from: anchor, to: top.positionMm, band: top.polygon }],
                    } : change ? { offsetMm, roomOutline: change.roomId ? roomPoints(scene, scene.rooms[change.roomId]) : undefined,
                      message: change.roomId && change.supportRef.kind !== 'room' ? `跨过房间边缘，保留归属「${roomName(change.roomId)}」`
                        : `${roomName(first && furnitureRoom(first))} → ${roomName(change.roomId)}` } : { offsetMm }
                  },
                  finish(offsetMm) {
                    if (!top) { batchAction('move', { dx: offsetMm.x, dy: offsetMm.y }, targets, checkpoint); return }
                    try { compositionWorkspace.assertCheckpoint(checkpoint) }
                    catch (failure) { setMessage(failure instanceof Error ? failure.message : String(failure)); return }
                    preview([...(move?.type === 'moveRoomFurniture' ? [move] : []), bindPropTopSnap(top, id, newId())], '将物件放上承托面')
                  },
                }
              }
              return { finish: offsetMm => batchAction('move', { dx: offsetMm.x, dy: offsetMm.y }, targets, checkpoint) }
            }}
            onDeleteSelection={() => {
              if (!active || editDisabled || document.querySelector('[role="dialog"],[role="menu"],.workspace-help[open],.workspace-export-menu[open]')) return
              batchAction('delete')
            }}
            selected={null} selectionSession={canvasSelection} inspectOnly={canInspectPreview} onSelect={select} onSelectMany={selectMany} onContext={openMenu} memberMode={memberMode} onMemberMode={setMemberMode}
            focusPoint={floorFocus?.floorId === visibleFloorId && floorFocus.sceneId === visibleProject.document.sceneId ? floorFocus : undefined} onFocusPartition={focusPartition} sightOverlay={sightOverlay?.boundary ? sightOverlay : undefined} partitionOutline={partitionOutline} fitRequest={fitRequest} audience={audience} disabled={busy || terrainEditBusy || (!!terrainEditCanvas ? false : editingBlocked) || !!prefabPlacement || audience === 'player'}
            placement={placementDrop?.prop} placementTop={placementDrop?.top?.polygon} placementRoomOutline={placementDrop?.roomOutline} onPlacementMove={positionMm => setPlacement(current => current ? { ...current, prop: { ...current.prop, positionMm } } : null)} onPlace={placeAt}
            onPlacementReady={setPlacementReady} onPlacementError={error => { setPlacement(null); setMessage(error) }} onCancelPlacement={() => setPlacement(null)}/>
            : visibleProject ? <div className="asset-empty" role="status"><p>当前楼层将在此候选中移除；请核对楼层与依赖差异后采用，或取消返回原楼层。</p></div> : <div className="asset-empty"><div className="asset-empty-icon"><Layers3 size={36}/></div><span>从一张空白画布开始</span><p>手工绘制房间与地形，或先生成一张地图再继续编辑。</p><div className="workspace-start-actions"><button className="primary" disabled={busy} onClick={openNewScene}>新建场景</button><button className="secondary" disabled={busy} onClick={() => request({ type: 'generate' })}>生成地图</button><button className="secondary" disabled={busy} onClick={showSamples}>从样板开始</button></div></div>}
            {generationDrawing && <button ref={drawingSkipButton} className="secondary generation-sketch-skip" type="button"
              onClick={() => finishDrawing(generationDrawing.token)}>跳到完整预览</button>}
          </div>
        </main>
  const workspaceTools = <><div ref={setToolControlsTarget}/><button title="画矩形房间" aria-label="工具：画房间" disabled={editDisabled || !completeProject || audience === 'player'} aria-pressed={!!sketch && sketch.kind !== 'ruler'} onClick={() => startBuildingTool('rectangle')}><PencilRuler size={18}/><small>房间</small></button><button title="点击墙面放置门窗" aria-label="工具：门窗" disabled={editDisabled || !completeProject || audience === 'player'} aria-pressed={!!openingTool} onClick={startOpeningTool}><DoorOpen size={18}/><small>门窗</small></button><button title="绘制地形" aria-label="工具：画地形" disabled={editDisabled || !completeProject || audience === 'player'} aria-pressed={!!outdoorSketch} onClick={startTerrainTool}><Mountain size={18}/><small>地形</small></button><button title="选择待放置素材" aria-label="工具：放置素材" disabled={editDisabled || !completeProject || audience === 'player'} onClick={() => browseProps()}><Plus size={18}/><small>放置</small></button><button title="文字与线索" aria-label="工具：注记" disabled={editDisabled || !completeProject || audience === 'player'} onClick={showNotes}><StickyNote size={18}/><small>注记</small></button><button title="玩家遮罩" aria-label="工具：遮罩" disabled={editDisabled || !completeProject || audience === 'player'} onClick={() => { if (guard()) { setBuildingTask('mask'); setSidebar('building'); inspect('building') } }}><Shield size={18}/><small>遮罩</small></button><button title="量尺" aria-label="工具：量尺" disabled={editDisabled || !completeProject || audience === 'player'} aria-pressed={sketch?.kind === 'ruler'} onClick={() => startBuildingTool('ruler')}><Ruler size={18}/><small>量尺</small></button></>
  const workspaceFooter = <><div ref={setViewControlsTarget}/>{project && <button className="workspace-display-summary" disabled={audience === 'player'} onClick={showSettings} title="打开单位与格线设置">{project.document.units.display === 'm' ? '米' : '英尺'} · 格线{project.document.units.gridVisible ? '显示' : '隐藏'} · 吸附 {project.document.units.snapMm} mm</button>}<SelectionSubscriber session={selectionSession}>{ids => <span>已选 {ids.length} 项</span>}</SelectionSubscriber><span>{placement ? '放置物件' : prefabPlacement ? '放置组合' : sketch?.kind === 'ruler' ? '量尺' : extension ? '沿墙扩建' : sketch ? '绘制房间' : openingTool ? '放置门窗' : outdoorSketch ? '绘制室外' : '选择 / 平移'}</span><span>{audience === 'gm' ? '主持人视图' : '玩家视图'}</span></>
  const selectionTool = extension ? '沿墙扩建' : openingTool ? '放置门窗' : placement ? '放置物件' : prefabPlacement ? '放置组合' : null
  const inspectorTitle = audience === 'player' ? '玩家输出预览' : catalogDetailOpen ? '素材详情' : ({
    selection: selectionTool ?? '当前对象', settings: '场景设置', layer: '图层详情', building: '建筑参数',
    outdoor: '所选对象', elevation: '整面高程', sculpt: '台地与洼地',
    outdoorAggregate: '自然组', visual: '氛围参数',
    history: '历史详情', review: '候选审阅', samples: '场景模板',
  })[detailMode]
  const inspectorTask = detailMode === 'building' ? buildingTask : detailMode === 'outdoor' ? outdoorTask : detailMode === 'visual' ? visualTab : ''
  return <WorkspacePresentationContext.Provider value={{ ...presentation, aiReviewActive: !!aiPreview }}>
    <div className="asset-shell history-shell composition-shell outdoor-shell workspace-unified" ref={shell} data-testid="outdoor-workbench" data-native-format={`sceneweave-complete-project@${completeProject?.schemaVersion ?? 1}`} data-revision={project?.document.revision}
      data-transaction-revision={state.lastTransaction?.revision} data-transaction-committed-at={state.lastTransaction?.committedAtMs}>
      <header className="asset-header"><button className="asset-brand" aria-label="回到首页" onClick={onBack}><ArrowLeft size={18}/><span>织境<small>Sceneweave</small></span></button><div className="asset-header-title"><div className="workspace-project-title"><h1>{project?.document.title ?? '织境场景'}</h1></div></div><div className="asset-toolbar"><button aria-label="撤销编辑" title="撤销编辑（Ctrl / ⌘ + Z）" aria-keyshortcuts="Control+Z Meta+Z" disabled={!state.canUndo || editDisabled} onClick={() => commit(() => applyEditHistory('undo'))}><Undo2 size={17}/></button><button aria-label="重做编辑" title="重做编辑（Ctrl / ⌘ + Shift + Z / Y）" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y" disabled={!state.canRedo || editDisabled} onClick={() => commit(() => applyEditHistory('redo'))}><Redo2 size={17}/></button><button aria-label="命名历史快照" title="命名历史快照" disabled={!project || audience === 'player'} onClick={openHistory}><Archive size={17}/></button></div>
      {active && audience === 'gm' && <ResourceDownloadButton className="secondary workspace-download-button"/>}
      <div className="asset-header-actions"><WorkspaceFileActions status={state.status} imageDraft={imageImportDraft !== null} hasProject={!!completeProject} audience={audience}
        fileBlockedReason={editDisabled ? transitionReason ?? '当前操作尚未结束，请等待完成。' : null} imageImportDisabled={toolDisabled(['imageImport'])}
        backupBlockedReason={exportBlockedReason} pngBlockedReason={exportBlockedReason ?? transitionReason}
        onNew={openNewScene} onImport={requestImport} onImageImport={() => request({ type: 'image-import' })} onSamples={showSamples}
        onReload={() => request({ type: 'reload' })} onBackup={() => backup()} onPng={(target, options) => exportImage(target, undefined, options)}
        floorCount={viewFloors.length} onAllPlayerFloors={exportAllPlayerFloors}
        onVtt={() => { if (completeProject && guard()) setUvtt({ project: completeProject, floorId: activeFloorId }) }} onSettings={showSettings}/>
        <div className="workspace-header-layout" ref={setLayoutControlsTarget}/></div></header>
      <WorkspaceBackupFeedback project={completeProject} attempt={backupAttempt}/>
      <WorkspaceSaveRecovery status={state.status} error={state.error} busy={busy} copyBlockedReason={transitionReason} backupBlockedReason={exportBlockedReason}
        sceneId={completeProject?.document.sceneId} storageLow={nearProjectStorageLimit(projectRepository.recentStorageTotals())}
        onRetry={() => void action(() => compositionWorkspace.retry(), '重试保存失败', '正在重试保存…')}
        onCopy={() => { if (guard()) void action(() => compositionWorkspace.saveAsCopy(), '另存副本失败', '正在另存副本…') }}
        onBackup={() => backup()}/>
      {notice && <WorkspaceNotice {...notice} onDismiss={dismissMessage}/>}
      {starterIndex.error && <div className="asset-notice" role="alert"><span>常用素材目录读取失败。{starterIndex.error}</span><button type="button" onClick={starterIndex.retry}>重试读取目录</button></div>}
      {((hasCandidate && audience === 'gm') || hasDraft || draftControls) && <div className="workspace-session-feedback">
        {hasCandidate && audience === 'gm' && <button className="secondary" onClick={resumeCandidate}>返回候选审阅</button>}
        {hasDraft && <button className="secondary" onClick={resumeDraft}>返回当前工具与草稿</button>}
        {(editingBlocked || hasDraft) && !placedPreview && !preparingDomain && transitionReason && <p className="asset-muted" role="status">
          {openingTool ? '请选择一面墙放置门窗。' : transitionReason}
        </p>}
        {draftControls}
      </div>}
      <SelectionSubscriber session={canvasSelection}>{ids => {
      const showSelection = audience === 'gm' && detailMode === 'selection' && !selectionTool && !catalogDetailOpen && ids.length > 0
      return <WorkspaceLayout active={active} sessionKey={panelKey} panelRequest={panelRequest} layoutControlsTarget={layoutControlsTarget} modules={[
        { id: 'scene', label: '场景', icon: <Layers3 size={18}/> }, { id: 'generate', label: '生成', icon: <WandSparkles size={18}/>, disabled: audience === 'player' },
        { id: 'outdoor', label: '地形', icon: <Mountain size={18}/>, disabled: !completeProject || audience === 'player' }, { id: 'building', label: '建筑', icon: <PencilRuler size={18}/>, disabled: !completeProject || audience === 'player' },
        { id: 'library', label: '素材与布景', icon: <Shapes size={18}/>, disabled: !completeProject || audience === 'player' }, { id: 'visual', label: '氛围', icon: <Palette size={18}/>, disabled: !completeProject || audience === 'player' },
        { id: 'ai', label: 'AI', icon: <Sparkles size={18}/>, disabled: audience === 'player', group: 'utility' }, { id: 'history', label: '历史', icon: <BookOpen size={18}/>, disabled: !completeProject || audience === 'player', group: 'utility' },
      ]} activeModule={audience === 'player' ? 'scene' : sidebar} onModuleChange={id => selectModule(id as typeof sidebar)} inspectorTitle={inspectorTitle}
        inspectorViewKey={`${inspectorTitle}:${inspectorTask}:${catalogDetailOpen ? catalogDetailVersion : showSelection ? ids.length === 1 ? ids[0] : 'multi' : ''}`}
        inspectorSummary={showSelection && visibleCompleteProject && <InspectorSelectionSummary scene={visibleCompleteProject.document} ids={ids}/>}
        resources={resourcePanels} inspector={<>
          <div ref={setCatalogTarget} hidden={!catalogDetailOpen || audience !== 'gm'} data-catalog-detail-open={catalogDetailOpen} onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); event.stopPropagation(); setCatalogDetailOpen(false) } }}/>
          <div hidden={catalogDetailOpen && audience === 'gm'} className="workspace-context-content">
            {audience === 'gm' && detailMode !== 'selection' && detailMode !== 'outdoor' && detailMode !== 'review' && <button className="workspace-inspector-back" onClick={() => { if (guard()) inspect('selection') }}><ArrowLeft size={14} aria-hidden="true"/>返回所选对象</button>}
            <div hidden={detailMode !== 'selection' && detailMode !== 'outdoor' && audience === 'gm'}>
              <div hidden={canInspectPreview}>{inspectorPanel}</div>
              {candidateInspector}
            </div>
            <div hidden={detailMode !== 'settings' || audience !== 'gm'}>
              <DeferredPanel open={active && detailMode === 'settings' && audience === 'gm'} name="场景设置">{projectTools}</DeferredPanel>
            </div>
            <div hidden={detailMode !== 'samples' || audience !== 'gm'}>{samplesOpened && <Suspense fallback={<p role="status">正在加载场景样板…</p>}><WorkspaceSampleTools disabled={editDisabled} prepare={prepare} onVisualNew={openVisualNewScene} onFixedSample={sample => request({ type: 'sample', sample })}/></Suspense>}</div>
            <div ref={setBuildingTarget} hidden={detailMode !== 'building' || audience !== 'gm'}/><div ref={setVisualTarget} hidden={detailMode !== 'visual' || audience !== 'gm'}/><div ref={setHistoryTarget} hidden={detailMode !== 'history' || audience !== 'gm'}/>
            <div hidden={detailMode !== 'sculpt' || audience !== 'gm'}>{completeProject && sculptSession ? <Suspense fallback={<><p role="status">正在打开台地与洼地工具…</p><button type="button" className="secondary" onClick={cancelSculpt}>取消局部高程</button></>}><TerrainSculptTools project={completeProject} selectedIds={sculptSession.ids} state={sculptSession.state} operationId={sculptSession.operationId} excludedIds={scopedHiddenIds}
              disabled={toolDisabled(['sculptForm']) || !sculptFresh} disabledReason={!sculptFresh ? '工程基线已改变，请取消局部高程草稿后重新选择。' : undefined}
              onChange={next => { if (sculptFresh && guard('sculptForm')) setSculptSession(current => current ? { ...current, state: next } : current) }} onCancel={cancelSculpt} onFinishReady={onSculptFinishReady}
              onPreview={(commands, description, createdAreaId) => {
                if (!sculptFresh) { setMessage('局部高程草稿基线已改变，请取消并重新选择；工程未修改。'); return }
                previewOutdoor(commands, description, createdAreaId, 'sculptForm')
              }}/></Suspense> : <p className="asset-muted">先选择一个简单裸地面，再开始局部台地或洼地工具。</p>}</div>
            <div hidden={detailMode !== 'elevation' || audience !== 'gm'}>{completeProject && elevationSession ? <Suspense fallback={<><p role="status">正在打开整面高程工具…</p><button type="button" className="secondary" onClick={cancelElevation}>取消整面高程</button></>}><TerrainElevationTools scene={completeProject.document} selectedIds={elevationSession.ids} state={elevationSession.state}
              disabled={toolDisabled(['elevationForm']) || !elevationFresh} disabledReason={!elevationFresh ? '工程基线已改变，请取消高程草稿后重新选择。' : undefined}
              onChange={next => { if (elevationFresh && guard('elevationForm')) setElevationSession(current => current ? { ...current, state: next } : current) }} onCancel={cancelElevation}
              onPreview={(commands, description) => {
                if (!elevationFresh) { setMessage('高程草稿基线已改变，请取消并重新选择；工程未修改。'); return }
                if (!commands.every(isOutdoorCommand)) { setMessage('高程候选包含不支持的命令。'); return }
                previewOutdoor(commands as OutdoorCommand[], description, undefined, 'elevationForm')
              }}/></Suspense> : <p className="asset-muted">从地形模块开始整面高程工具；先选择完整地形面，或从地面取高。</p>}</div>
            <div hidden={detailMode !== 'outdoorAggregate' || audience !== 'gm'}>{completeProject && <DeferredPanel open={active && detailMode === 'outdoorAggregate' && audience === 'gm'} name="自然组工具">
              <AggregateNaturalPanel scene={completeProject.document} disabled={toolDisabled(['outdoorForm'])} onPreview={(commands, description) => previewBuilding(commands, description, 'outdoorForm')} onSelect={select} onSelectMany={selectMany}/>
            </DeferredPanel>}</div>
            <div hidden={detailMode !== 'layer' || audience !== 'gm'}>{completeProject && inspectedLayerId && <SelectionSubscriber session={selectionSession}>{() => <><h2>{completeProject.document.userLayers[inspectedLayerId]?.name}</h2><p className="asset-muted">图层持续规则 · 影响本层现有及后续对象。</p><div onChangeCapture={() => markFormDraft('appearanceForm')}><AppearancePanel key={`${panelKey}-${formReset.appearanceForm}-layer`} project={completeProject} ids={[]} layerId={inspectedLayerId} scopeKind="layer" disabled={toolDisabled(['appearanceForm'])} onPreview={(commands, description) => preview(commands, description, undefined, 'appearanceForm')}/></div></>}</SelectionSubscriber>}</div>
            <div className="workspace-review-context" hidden={detailMode !== 'review' || audience !== 'gm'}>{reviewPanel}<div ref={setReviewTarget}/></div>
          </div>
        </>} tools={workspaceTools} emptyFloorActions={emptyFloorActions} footer={workspaceFooter}>{canvasPanel}</WorkspaceLayout>
      }}</SelectionSubscriber>
      {generationSettingsDialog}
      {uvtt && <Suspense fallback={<p role="status">正在打开 VTT 导出工具…</p>}><UvttExportDialog {...uvtt} onClose={() => setUvtt(null)}/></Suspense>}
      <input hidden ref={file} type="file" accept=".sceneweave,.uvtt,.dd2vtt,.df2vtt,.json" aria-label="选择完整工程" onChange={event => { const selected = event.target.files?.[0]; event.target.value = ''; if (selected && guard()) onImportFile(selected) }}/>
      {busy && !preparation && <div className="asset-busy" role="status"><LoaderCircle size={17} className="spin"/>{busyMessage}{backupController.current
        ? <button onClick={() => backupController.current?.abort()}>取消备份</button>
        : controller.current && <button onClick={() => controller.current?.abort()}>取消准备</button>}</div>}
    </div>
    {active && completeProject && audience === 'gm' && enhancementTarget && <Suspense fallback={<p role="status">正在打开素材编辑器…</p>}><SceneAssetEditor key={`${completeProject.document.sceneId}-${enhancementTarget.kind}-${enhancementTarget.id}-${enhancementTarget.localPaint ? 'local' : 'overview'}`} project={completeProject} target={enhancementTarget} disabled={editDisabled} previewActive={!!structure} resumeRequest={assetEditorResume} openForLocalPaint={enhancementTarget.localPaint} onDraftChange={onAssetEditorDraft} propertiesDirty={propAppearanceDraftOwners.current.editor || enhancementTarget.kind !== 'prop' && formDrafts.appearanceForm} onPreview={previewImageEnhancement} onRefinementPreview={previewImageRefinement} onClose={() => { assetEditorDraft.current = false; onEditorAppearanceDraft(false); if (enhancementTarget.kind !== 'prop') finishFormDraft('appearanceForm', true); else setFormReset(current => ({ ...current, propAppearanceForm: current.propAppearanceForm + 1 })); setEnhancementTarget(null) }} properties={enhancementTarget.kind === 'floorArtwork' ? <p className="asset-muted">仅修改此楼层底图框内的像素。可在场景预览后采用。</p> : enhancementTarget.kind === 'prop' ? <SceneInspector appearanceDefinitions={toolScene?.propDefinitions} project={completeProject} selected={enhancementTarget.id} busy={toolDisabled(['propAppearanceForm'])} appearanceResetKey={formReset.propAppearanceForm} onAppearanceDraftChange={onEditorAppearanceDraft} workspace={compositionWorkspace} onSelect={id => { select(id) }} onCommit={commit} onPreview={(commands, description) => preview(commands, description, undefined, Array.isArray(commands) && commands.some(command => (command.type === 'replacePropAppearance' || command.type === 'setPropWaterAppearance')) ? 'propAppearanceForm' : undefined)} onPropCommand={(commands, description, selectionAfterCommit) => editInspectorProp(enhancementTarget.id, commands, description, selectionAfterCommit)}/> : <div onChangeCapture={() => markFormDraft('appearanceForm')}><AppearancePanel project={completeProject} ids={[enhancementTarget.id]} layerId={completeProject.document.entityLayers[enhancementTarget.id]} scopeKind="targets" disabled={toolDisabled(['appearanceForm'])} onPreview={(commands, description) => preview(commands, description, undefined, 'appearanceForm')}/></div>}/></Suspense>}
    {active && menu && project && <SceneContextMenu key={`${menu.checkpoint}-${menu.x}-${menu.y}-${menu.ids.join('|')}`} project={project} menu={menu} onMoveToLayer={() => { try { compositionWorkspace.assertCheckpoint(menu.checkpoint); selectionSession.set(menu.ids); setLayerMoveRequest(value => value + 1); openLayers() } catch (error) { setMessage(String(error)) } }} onClose={closeMenu} onAction={action => batchAction(action, undefined, menu.ids, menu.checkpoint)} onSelect={select} onFit={() => setFitRequest(value => value + 1)} onPlace={(id, point) => { try { compositionWorkspace.assertCheckpoint(menu.checkpoint); choosePlacement(id, point) } catch (error) { setMessage(String(error)) } }} onEdit={() => { inspect('selection'); requestAnimationFrame(() => requestAnimationFrame(() => { const input = shell.current?.querySelector<HTMLElement>('.asset-inspector input:not(:disabled)') ?? shell.current?.querySelector<HTMLElement>('.asset-inspector button:not(:disabled)'); input?.focus() })) }}/>}
    {active && (candidate || newScene || preparation) && <div className="modal-scrim workspace-modal-scrim"><div ref={dialog} className="modal workspace-modal" role="dialog" aria-modal="true" aria-label={preparation ? '准备打开工程' : newScene ? '新建空白场景' : '确认打开工程'}>
      <div className="modal-heading"><h2>{preparation ? '准备打开工程' : newScene ? '新建空白场景' : '确认打开工程'}</h2><button className="icon-button" disabled={preparation ? preparation.cancelling : busy && !(newScene && creatingStage === 'preparing')} aria-label={preparation ? '关闭准备窗口' : newScene ? '取消新建场景' : '取消打开工程'} onClick={() => { if (preparation) cancelPreparation(); else if (newScene) cancelNewScene(); else setCandidate(null) }}><X size={18}/></button></div>
      {preparation ? <>
        <p>{preparation.description}</p>
        <p role="status">{preparation.cancelling ? '正在取消准备…' : preparation.progress?.phase === 'resources' ? `正在读取场景素材 ${preparation.progress.completed} / ${preparation.progress.total}` : preparation.progress?.phase === 'validation' ? '正在检查完整场景与素材…' : '正在准备场景…'}</p>
        <progress className="asset-preparation-progress" aria-label="工程准备进度" max={preparation.progress?.total || 1} value={preparation.progress?.phase === 'resources' ? preparation.progress.completed : undefined}/>
        <p className="asset-muted">准备完成后可审阅并打开副本，当前工程保持。</p>
        <div className="modal-actions"><button className="secondary" disabled={preparation.cancelling} onClick={cancelPreparation}>取消准备</button></div>
      </> : newScene ? <NewSceneForm visualPack={visualNewScene} busy={busy} cancellable={creatingStage === 'preparing'} failure={message ?? state.error} onCreate={createScene} onCancel={cancelNewScene}/> : candidate && <><p>{candidate.description}</p><div className="asset-candidate"><strong>{candidate.project.document.title}</strong><span>{Object.keys(candidate.project.assets).length} 张位图 · {Object.keys(candidate.project.document.props).length} 件物件 · 完整工程</span></div>{message && <p role="alert" className="asset-form-error">{message}</p>}<div className="modal-actions"><button className="secondary" disabled={busy} onClick={() => setCandidate(null)}>取消</button><button className="primary" disabled={busy} onClick={() => void action(async () => { await ready(); await compositionWorkspace.adoptNew(candidate.project, candidate.checkpoint); if (imageImportDraftMatches(imageImportDraftRef.current, candidate.imageDraftToken)) updateImageImportDraft(null); setCandidate(null); setSelected(null); setAudience('gm'); setSessionGeneration(value => value + 1) })}>保存并打开副本</button></div></>}
    </div></div>}
  </WorkspacePresentationContext.Provider>
}
