import {
  Bot, Box, ChevronDown, ChevronUp, Download, Eye, FileCode2, Image, LockKeyhole, LockKeyholeOpen, Minus,
  MousePointer2, Plus, RotateCw, Settings2, SprayCan, Upload,
} from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import type { BufferGeometry, Material, Object3D, Texture } from 'three'
import {
  defaultPlanViewSliceConfig, hasPlanElevation, resolvePlanViewSlice, type PlanViewSliceConfig,
  ARCHIVE_LIMITS, ATMOSPHERE_MOODS, buildDefaultPropSightlinesMm, collectViewPackIds, computeClearanceWarnings, DECAL_KIND_LABELS, defaultCarveDefaults, defaultWeatheringForPack, districtForestRole, emptyPlayerView, extractNearestHostCurveMm, filterWorldForAudience, visibleAudienceFloors, getMapStylePreset, getPackPropLabel, getStoryDecalPreset, inspectImageBytes as inspectStaticImageBytes,
  clampOpeningOnWall, createNaturalSurface, footprintInside, getAssemblyFocus, getTacticalGrid, getTokenFootprintMm, isBuildingLocked, isLayerLocked, MAP_STYLE_PRESETS, matchesConstructionSite, MAX_NATURAL_STROKES, nextEncounterPinNumber, PackRegistry, pointInPolygonMm, STORY_DECAL_PRESETS,
  adaptsVegetation, canAdaptVegetation, joinedPropIds, layoutBuildingDetails, moodEnvironmentPatch, propFixtureGlow, relationGroupIds, resolveAssemblyLayerId, resolveLookStyle, resolveMapStylePresetId, resolveMood, resolveWeathering, sameJsonValue, setNaturalSurfacePreset, wallLengthMm, WorldStore, type BatchEntityRef, type RelationGroupRef,
} from '@sceneweave/core'
import type {
  CreateDistrictInput, DistrictEdit, DistrictV2,
  ArtStyle2D, AssetUsageRole, AtmosphereMood, Audience, AudienceSceneV2, BoundsMm, BuildingV2, CameraViewpointV2, DecalKind, FlagshipMapStyleId, FloorCompositionV2, DerivedRelationRecordV2, EmbeddedAssetV2, EnvironmentV2, FloorUnderlayV2, FloorV2, FluidSettingsV2, Id, MapLetteringStyle, MapTokenPlacementV2, MaterialCategory, NotePinTone, NoteV2, OpeningAssetRefV2, OpeningV2, PathV2, PointMm, PropV2,
  FrontageV2, LightingLook, NaturalSeasonV2, NaturalSurfaceV2, RenderProfilePreference, RoofMaterialKind, RoofMode, RoomCarveKind, RoomFusionModeV2, StageMode3D, SurfaceAssetRefV2, TimeOfDay, TokenFootprintV2, TownRoofTone, Visibility, WallStyleKind, WeatheringLevel, WorldDocumentV2, WorldViewV2,
} from '@sceneweave/core'
import {
  PlanLayerCache2D, roundTowerDraft, SceneweaveCanvas2DEditor, snapPointMm, snapToBoardMm, togglePlanSelection, visibleLayerView2D, type Canvas2DEditorOptions, type DrawShapeMode, type Editor2DCallbacks, type EditorDraft2D, type HitResult2D,
  type FluidEditMode2D, type NaturalBrushConfig2D, type OnionSkinConfig2D, type PointDraftState2D, type PropScatterConfig2D, type SnapMode2D, type SnapStepMm, type Tool2D, type WallDrawMode,
} from '@sceneweave/render-canvas2d'
import { analyzeRegionHydrology, beginTerrainStroke, createNaturalRelief, createSupportEditPolicy, floodLowlands, getFluidSurfaceElevationMm, gradeRoad, gradeTerrain,
  NO_SUPPORT_PLANE, type SupportDiagnostic,
  hasNonZeroHeightfield, heightfieldFromGrayscale, mapClock, timeAnchors, reliefBounds, resolveFluidSettings, type TerrainAnalysis } from '@sceneweave/terrain'
import { defaultSculpt, Grading, RoadGrading, SculptPanel, SculptQuickBar, SeaLevel, type TerrainOperation } from './TerrainTools.js'
import { useTerrainGestures, type TerrainReading } from './terrain-gestures.js'
import { TerrainHandles, type TerrainHandlePreview } from './TerrainHandles.js'
import type { TerrainHeightfieldV2, TerrainLandformStampV2, TerrainLandformEditV2 } from '@sceneweave/core'
import type {
  PickResult3D, PropPlacementMode3D, RenderMetrics3D, resolveSurfacePlacementWithReason, SceneweaveThreeEngine, StackedFloorView3D, SurfaceTextureMode, ThreeQuality, ThreeThemePack,
} from '@sceneweave/render-three'
import {
  createAssetLibraryStorage, createEmbeddedAssetsFromPersonalItem, createPropAndAssetsFromPersonalItem, effectivePersonalAssetRoles, exportAssetLibraryZip, exportProjectArchiveV2, importAssetLibraryZip,
  createTemplateLibraryStorage, exportTemplateLibraryZip, extractGroupTemplate, extractRoomTemplate, importTemplateLibraryZip, stampTemplateOntoStore,
  type PersonalAssetBinaryV2, type PersonalAssetItemV2, type QuarterTurns, type TemplateItemV2,
} from '@sceneweave/storage'
import { ExtensionSlotRender, ExtensionsTabPanel, useStudioExtensions, type InstalledStudioExtension, type StudioExtensionHost } from './extension-host.js'
import { defaultExtensions } from './extension-catalog.js'
import { CREATION_THEME_LABELS, DEFAULT_CREATION_THEME, creationThemeChoices, isCreationThemeId, isKnownStudioPackId, loadThreeThemePack, loadThemePacks, prefetchThreeThemePack,
  studioPackLabel as packLabel, WEATHERING_LABELS, WEATHERING_LEVELS } from './pack-registry.js'
import { getPropCatalogItem, PROP_CATALOG, PROP_GROUP_LABELS, PROP_MODULE_PRESETS } from './prop-catalog.js'
import { districtCanConfirm, districtFooterHints } from './district-session.js'
import { useDistrictEdit } from './use-district-edit.js'
import { MapDrawingSession } from './map-drawing-session.js'
import { MapLabelEditor } from './MapLabels.js'
import type { MapLabelMode } from '@sceneweave/core'
import { DrawingOptions } from './DrawingOptions.js'
import { defaultFurnishPurposeForCarveKind, districtBounds, fillElasticCavity, FILL_VARIANT_SEEDS, planDistrict, planRoomFurnishing, ROOM_FURNISH_PURPOSES, type RoomFurnishPurpose } from '@sceneweave/generators'
import { placementMotion } from './placement-motion.js'
import { groundOnly, groundProjection, placementChecks } from './placement-support.js'
import { PlanElevationNotice } from './workspace/PlanElevationControl.js'
import { PlanHandleLayer, planSelectionCovered } from './PlanHandleLayer.js'
import { categories, categoryOf, MapToolRail, railTools, ToolChoices, type Category } from './MapToolRail.js'
import {
  CanvasContextMenu, CarveBarControls, DecalBarControls, DISTRICT_ECOLOGIES, DistrictActions, DistrictCutInsertBar, DistrictInlineBar, LinearPropControls, NoteBarControls, ToolContextBar, ViewportRail, WorkspaceFooter, WorkspaceTopBar,
  atmospherePeriod, nextOnionSkinMode, readWorkspaceLayout, saveWorkspaceLayout, shouldAutoOpenLeftPanel,
  type CarveOperation, type CarveShape, type DistrictDrawingSettings, type DistrictInlineBarProps, type NoteToolMode, type OnionSkinMode, type SelectionOwner, type WorkspaceIntent, type WorkspaceLayout, type WorkspaceMenu,
} from './workspace/index.js'
import { describeHit2D, sampleEyedropperTarget, type EyedropperSample } from './eyedropper.js'
import { getLinearPropPreset, LINEAR_PROP_PRESETS, planLinearPropPlacements, type LinearPropPresetId } from './linear-prop-presets.js'
import './workspace/workspace.css'
import { RenderQualityPopover, selectQualityPreset } from './workspace/RenderQualityPopover.js'
export { readWorkspaceLayout } from './workspace/workspace-layout.js'
import {
  advancePropPlacementStep, computePropPlacementSample, DEFAULT_PROP_RANDOM_CONFIG, listPropVariantPresets,
  rerollPropPlacementSeed, type PropPlacementRandomConfig,
} from './prop-randomizer.js'
import { RoomFurnishing } from './inspector/RoomInspector.js'
import { CatalogPreview } from './CatalogPreview.js'
import {
  houseAssetCatalogId, houseKeysFromAssetCatalogIds, propAssetCatalogId, propCatalogKey,
  recordAssetCatalogUse, setHouseAssetCatalogFavorites, toggleAssetCatalogFavorite, useAssetCatalogFavorites,
  useRecentAssetCatalogIds,
} from './catalog-preferences.js'
import { HouseCatalogBrowser } from './HouseCatalogBrowser.js'
import { fillTargets, type FillSettings } from './fill-settings.js'
import { terraceNames, townTones } from './scenery-preview.js'
import { defaultPitchDeg, roofStyles, townRoofStyles } from './roof-options.js'
import { BuildingControls } from './inspector/BuildingControls.js'
import { applyBuildingEdit, convertedStoreys, type BuildingFocus } from './building-edit.js'
import type { UiTheme } from './ui-theme.js'
import { DirectHandles } from './DirectHandles.js'
import { RoomConnections, wallBordersSecret } from './RoomTools.js'
import { filterUnifiedAssets, furnitureCatalogEntry, loadUnifiedAssetCatalog, type UnifiedAssetCatalog } from './asset-catalog.js'
import { propFacetEntry, propItemForEntry } from './asset-catalog-facets.js'
import type { UnifiedAssetEntry, UnifiedAssetFilter } from './asset-catalog-types.js'
import { AssetImportDialog, type AssetImportPayload } from './AssetImportDialog.js'
import { AssetPlaceTagFilters } from './AssetLibraryFilters.js'
import { AssetLibraryPanel } from './AssetLibraryPanel.js'
import { clearToasts, notifyToast } from './feedback.js'
import { FeedbackOverlay } from './FeedbackOverlay.js'
import { PRESET_ASSET_TAGS, ROLE_LABELS } from './pack-asset-metadata.js'
import { bakePersonalModelThumbnails, requestLazyModelThumb } from './thumb-baker.js'
import {
  DecalInspector, LightInspector, LightToolPresets, MultiInspector, NoteInspector, OpeningInspector, OpeningToolPresets,
  PathInspector, PrivacyMaskInspector, PropInspector, RoomInspector, TerrainInspector, WallInspector, WaterExtraFields,
  type LightToolPreset, type MultiSelectionSummaryItem, type OpeningToolPreset,
} from './inspector/index.js'
import { classifyOpeningRelationEdit, isDerivedOpeningRecord } from './inspector/OpeningInspector.js'
import { classifyPathRelationEdit, isDerivedPathRecord } from './inspector/PathInspector.js'
import { practiceRoomName, publicSecretBoundaries, type PracticeAction } from './inn-practice.js'
import { catalogProp, furnitureForFloor, furnitureSets, type FreshProp, type FurnitureSet } from './furniture.js'
import type { PropCatalogItem, StudioAtlasProps, StudioPanelTab, StudioViewMode } from './studio-types.js'
import { readDataUrl, readUnderlay } from './underlay-import.js'
import { formatSize } from './MapUnits.js'
import { defaultNaturalBrush, NaturalSurfacePanel } from './NaturalSurfacePanel.js'
import { hasPlanRoofs, sceneEffects, weatherLabels } from './scene-effects.js'
import { EnvironmentBrushPanel, initialEnvironmentBrush } from './EnvironmentBrush.js'
import { formatMapTime, VisualsPanel } from './VisualsPanel.js'
import { DEFAULT_FLUID_BANK_BRUSH, DEFAULT_FLUID_PREVIEW, FluidCreationControls, FluidInspector, FluidPreviewControls, fluidToolHints,
  makeFluidBankPatch, type FluidPreviewState,
} from './FluidInspector.js'
import './prop-catalog.css'
import { bindingKey, inControl, keyLabel, useMapNavigation } from './use-map-navigation.js'
import { controlPreference, controlPresets, isOrthoPlanQuality, planPreference, planQualities, renderProfilePreference, type ControlPreset, type PlanQuality } from './viewport-preferences.js'
import { Check as SpatialCheck, Metres, SpaceField } from './SpatialFields.js'
import type { SpatialTool } from './spatial-tools-model.js'
import { escarpmentPlacementSupport, hasPublicPortalSource, openingNavigation, openingView, planConstructionSite, preparePlayerSwitch, projectWorkspace, workspaceProjection, workspaceProjectionWithLook, workspacePublicScene,
  type ViewpointRequest } from './spatial-scene.js'
import { aids, filterGroups, groups, hitGroup, makeGuides, mapViews, presets, type Aid, type LayerGroup, type MapView } from './map-views.js'

const GridDialog = lazy(async () => ({ default: (await import('./MapSetupDialog.js')).GridDialog }))
const WildernessUpgrade = lazy(() => import('./WildernessUpgrade.js'))
const ExpandDialog = lazy(async () => ({ default: (await import('./MapSetupDialog.js')).ExpandDialog }))
const UnderlayDialog = lazy(() => import('./UnderlayDialog.js'))
const SpatialTools = lazy(() => import('./SpatialTools.js'))
const SpatialHandles = lazy(() => import('./SpatialHandles.js'))
const EscarpmentHandles = lazy(() => import('./EscarpmentHandles.js'))
const MapLinkDialog = lazy(() => import('./MapLinkDialog.js'))
const AssemblyPanel = lazy(async () => ({ default: (await import('./AssemblyPanel.js')).AssemblyPanel }))
const InnGuide = lazy(() => import('./InnGuide.js'))
const MapTokenPanel = lazy(() => import('./miniatures/MapTokenPanel.js'))
const ImportPropDialog = lazy(() => import('./ImportPropDialog.js'))
const StudioGeneratorModal = lazy(() => import('./StudioGeneratorModal.js'))
const SceneryDialog = lazy(() => import('./SceneryDialog.js'))
const DistrictDialog = lazy(() => import('./DistrictDialog.js'))
const PropFillDialog = lazy(() => import('./PropFillDialog.js'))
const CatalogHouseDialog = lazy(() => import('./CatalogHouseDialog.js'))
const StudioAiModal = lazy(() => import('./StudioAiModal.js'))
const StudioBlueprintModal = lazy(async () => ({ default: (await import('./StudioModals.js')).StudioBlueprintModal }))
const StudioExportModal = lazy(async () => ({ default: (await import('./StudioModals.js')).StudioExportModal }))

const StudioShortcutsModal = lazy(async () => ({ default: (await import('./StudioShortcutsModal.js')).StudioShortcutsModal }))

const library = createAssetLibraryStorage()
const templateStorage = createTemplateLibraryStorage()

const IMAGE_EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg'])
const MODEL_EXTENSIONS = new Set(['glb', 'gltf', 'obj', 'zip'])
const ALL_ASSET_ROLES: readonly AssetUsageRole[] = ['prop', 'token', 'door', 'window', 'architecture', 'surface']
const DEFAULT_IMPORT_SIZE_MM = 1200

type ImportApplyTarget =
  | { kind: 'opening'; wallId: Id; openingId: Id }
  | { kind: 'opening-preset'; openingKind: 'door' | 'window' }
  | { kind: 'wall-surface'; wallId: Id }
  | { kind: 'room-floor-surface'; roomId: Id }
  | { kind: 'room-roof-surface'; roomId: Id; buildingId?: Id }
  | { kind: 'terrain-surface'; areaId: Id }
  | { kind: 'path-surface'; pathId: Id }
  | { kind: 'prop'; propId: Id }

function sanitizeImportSizeMm(size: PropV2['sizeMm']): PropV2['sizeMm'] {
  return {
    width: Math.max(50, Math.round(size.width)),
    depth: Math.max(50, Math.round(size.depth)),
    height: Math.max(20, Math.round(size.height)),
  }
}

function aspectPreservedModelSizeMm(requested: PropV2['sizeMm'], measured: { width: number; depth: number; height: number }): PropV2['sizeMm'] {
  const untouched = requested.width === DEFAULT_IMPORT_SIZE_MM
    && requested.depth === DEFAULT_IMPORT_SIZE_MM
    && requested.height === DEFAULT_IMPORT_SIZE_MM
  if (!untouched) return sanitizeImportSizeMm(requested)
  const longest = Math.max(measured.width, measured.depth, measured.height)
  if (!Number.isFinite(longest) || longest <= 0) return sanitizeImportSizeMm(requested)
  const scale = DEFAULT_IMPORT_SIZE_MM / longest
  return {
    width: Math.max(50, Math.round(measured.width * scale)),
    depth: Math.max(50, Math.round(measured.depth * scale)),
    height: Math.max(20, Math.round(measured.height * scale)),
  }
}

function aspectPreservedImageSizeMm(requested: PropV2['sizeMm'], pixelWidth: number, pixelHeight: number): PropV2['sizeMm'] {
  const untouched = requested.width === DEFAULT_IMPORT_SIZE_MM && requested.depth === DEFAULT_IMPORT_SIZE_MM
  if (!untouched) return sanitizeImportSizeMm(requested)
  const scale = DEFAULT_IMPORT_SIZE_MM / Math.max(pixelWidth, pixelHeight)
  return {
    width: Math.max(50, Math.round(pixelWidth * scale)),
    depth: Math.max(50, Math.round(pixelHeight * scale)),
    height: Math.max(20, Math.round(requested.height)),
  }
}

function defaultOpeningPreset(kind: 'door' | 'window'): OpeningToolPreset {
  return kind === 'door'
    ? { kind: 'door', style: 'single', assetEntryId: null, assetRef: null, widthMm: 900, heightMm: 2100, sillMm: 0, hingeSide: 'left', swingDirection: 'outward', locked: false, secret: false }
    : { kind: 'window', style: 'mullion', assetEntryId: null, assetRef: null, widthMm: 1000, heightMm: 1200, sillMm: 900, hingeSide: 'left', swingDirection: 'outward', locked: false, secret: false }
}

function defaultLightPreset(): LightToolPreset {
  return { color: '#ffd08e', radiusMm: 4500, intensity: 2, elevationMm: 1800, flicker: 0, visibility: 'public' }
}

function normalizeNullables<T extends Record<string, unknown>>(patch: T, nullableKeys: readonly (keyof T)[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...patch }
  for (const key of nullableKeys) {
    if (Object.hasOwn(patch, key) && patch[key] === undefined) {
      out[key as string] = null
    }
  }
  return out
}

function PersonalAssetEditBody({ item, onSave, onDelete, onCancel }: {
  item: PersonalAssetItemV2
  onSave: (patch: { name: string; roles: AssetUsageRole[]; tags: string[] }) => Promise<void>
  onDelete?: () => void
  onCancel: () => void
}) {
  const [name, setName] = useState(item.name)
  const [roles, setRoles] = useState<AssetUsageRole[]>(() => effectivePersonalAssetRoles(item))
  const [tags, setTags] = useState<string[]>(() => [...item.tags])
  const [customTag, setCustomTag] = useState('')
  const [busy, setBusy] = useState(false)
  const isImageOnly = !item.modelAsset

  function toggleRole(role: AssetUsageRole) {
    setRoles(prev => (prev.includes(role) ? prev.filter(r => r !== role) : [...prev, role]))
  }

  function addCustomTags(raw: string) {
    const pieces = raw.split(/[,，]/).map(s => s.trim()).filter(Boolean)
    if (!pieces.length) return
    setTags(prev => [...new Set([...prev, ...pieces])])
    setCustomTag('')
  }

  return <form className="sw-import-dialog-form" onSubmit={event => {
    event.preventDefault()
    if (!roles.length) {
      notifyToast('请至少勾选一个素材用途。', { tone: 'warning' })
      return
    }
    setBusy(true)
    const finalTags = customTag.trim() ? [...new Set([...tags, ...customTag.split(/[,，]/).map(s => s.trim()).filter(Boolean)])] : tags
    void onSave({ name: name.trim() || item.name, roles, tags: finalTags }).finally(() => setBusy(false))
  }}>
    <label className="sw-field"><span>素材名称</span>
      <input type="text" maxLength={100} value={name} disabled={busy} onChange={e => setName(e.currentTarget.value)} />
    </label>
    <div className="sw-length-field">
      <span>素材用途（可多选）</span>
      <div className="sw-import-roles-grid">
        {ALL_ASSET_ROLES.map(role => {
          const disabledSurface = role === 'surface' && !isImageOnly
          const checked = roles.includes(role)
          return <label key={role} className="sw-import-role-option" data-checked={checked ? 'true' : 'false'}
            style={disabledSurface ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}>
            <input type="checkbox" checked={checked} disabled={busy || disabledSurface} onChange={() => toggleRole(role)} />
            <div><strong>{ROLE_LABELS[role].label}</strong><small>{disabledSurface ? '仅图片贴图支持作为表面材质' : ROLE_LABELS[role].description}</small></div>
          </label>
        })}
      </div>
    </div>
    <div className="sw-length-field">
      <span>分类标签</span>
      <div className="sw-lib-tag-bar">
        {PRESET_ASSET_TAGS.map(tag => <button key={tag} type="button" className="sw-lib-tag-chip"
          aria-pressed={tags.includes(tag)} disabled={busy} onClick={() => setTags(prev => prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag])}>
          {tag}
        </button>)}
      </div>
      <div className="sw-import-tag-input-row">
        <input type="text" value={customTag} disabled={busy} placeholder="自定义标签（回车或逗号添加）"
          onChange={e => { const v = e.currentTarget.value; if (v.includes(',') || v.includes('，')) addCustomTags(v); else setCustomTag(v) }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomTags(customTag) } }} />
        <button type="button" className="sw-button" disabled={busy || !customTag.trim()} onClick={() => addCustomTags(customTag)}>添加</button>
      </div>
    </div>
    <div className="sw-modal-actions">
      <button type="submit" className="sw-button sw-button-primary" disabled={busy}>{busy ? '保存中…' : '保存更改'}</button>
      {onDelete && <button type="button" className="sw-button sw-button-danger" disabled={busy} onClick={onDelete}>删除素材</button>}
      <button type="button" className="sw-button" disabled={busy} onClick={onCancel}>取消</button>
    </div>
  </form>
}

type ContextTarget = Parameters<NonNullable<Editor2DCallbacks['onContextMenu']>>[0]
type WorkspaceClipboard = { kind: 'batch'; items: BatchEntityRef[] } | { kind: 'room'; roomId: Id }
function isMovable(hit: HitResult2D): hit is BatchEntityRef {
  return hit.kind === 'prop' || hit.kind === 'light' || hit.kind === 'note'
}
function floorCodeLabel(index: number): string {
  return index < 0 ? 'B' + -index : index + 1 + 'F'
}
function polygonCenterMm(points: readonly PointMm[]): PointMm | null {
  if (!points.length) return null
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  return { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) }
}

export type StudioSaveStatus = { kind: 'saved' | 'temporary' | 'saving' | 'preview' } | { kind: 'error'; message: string }

type CameraPreset = Parameters<SceneweaveThreeEngine['setCameraPreset']>[0]
type PropGroup = PropCatalogItem['group'] | 'all'

const threeTools = { select: '选择/移动', room: '房间', terrain: '地形', water: '水域', prop: '物件', 'terrain-sculpt': '雕塑' } satisfies Partial<Record<Tool2D, string>>
const templateRotations = [0, 1, 2, 3] as const
const tabs: Record<StudioPanelTab, string> = {
  inspect: '属性', layers: '图层', scene: '场景', extensions: '扩展',
}
const districtLabels = Object.fromEntries(DISTRICT_ECOLOGIES.map(([kind, label]) => [kind, label]))
const surfaceModes: Record<SurfaceTextureMode, string> = { 'blend-2d': '2D 血脉融合', 'pure-3d': '纯 3D PBR' }
const artStyles: Record<ArtStyle2D, string> = { original: '原画', handDrawn: '手绘', tea: '茶绘', lineArt: '线稿' }
const times: Record<TimeOfDay, string> = { dawn: '清晨', noon: '正午', dusk: '黄昏', night: '深夜' }
const moodOptions: Record<AtmosphereMood, { label: string; title: string }> = {
  bright: { label: '明朗', title: '晴昼明朗，清透日光与轻柔和画风' },
  warm: { label: '暖暮', title: '暖金黄昏，柔和夕照与暖色窗灯' },
  grim: { label: '阴郁', title: '冷雾阴沉，高对比暖灯与苍古质感' },
  night: { label: '夜色', title: '静谧夜幕，月色蓝调与灯火微光' },
}
const cameras = { overview: '全景', tactical: '战棋俯视', street: '街道低角' } as const
const floorMaterials = { 'wood-floor': '木地板', 'stone-floor': '石地板', 'basalt-floor': '玄武岩', 'dirt-floor': '夯土地面' }
const terrainMaterials = { 'ground-grass': '草地', 'ground-moss': '苔地', 'ground-loam': '腐土', 'ground-gravel': '砾石', 'ground-rock': '岩面' }
const roadMaterials = { 'path-gravel': '碎石路', 'path-cobble': '石板路' }
const pathMaterials = { ...floorMaterials, ...roadMaterials, 'bridge-timber': '桥面木板' }
const pathNames: Record<PathV2['kind'], string> = { road: '道路', bridge: '桥梁', stairs: '楼梯', ramp: '坡道' }
const wallStyles: Record<WallStyleKind, string> = {
  'tavern-masonry': '酒馆砌石', 'timber-cabin': '木屋原木', 'ruins-stone': '遗迹石墙', 'plaster-timber': '灰泥木架',
  'dungeon-stone': '地城深石', 'cavern-rock': '天然岩壁',
}
const terraces = { auto: '自动搭配', ...terraceNames } as const
const townWalls: Record<WallStyleKind, string> = {
  'plaster-timber': '半木构抹灰', 'tavern-masonry': '石砌墙裙', 'ruins-stone': '风化石砌', 'timber-cabin': '原木叠墙',
  'dungeon-stone': '地城深石', 'cavern-rock': '天然岩壁',
}
const PackSwitchDialog = lazy(() => import('./StudioModals.js').then(module => ({ default: module.StudioDialog })))
const roofMaterials: Record<RoofMaterialKind, string> = {
  terracotta: '红陶瓦', slate: '青石板', 'wood-shingle': '木瓦', thatch: '茅草', stone: '石板',
}
const roofMaterialColors: Record<RoofMaterialKind, string> = {
  terracotta: '#b95638', slate: '#496379', 'wood-shingle': '#89664c', thatch: '#b68341', stone: '#727570',
}

function townRoofTonePatch(frontage: FrontageV2, tone: TownRoofTone): Partial<FrontageV2> {
  return { roofTone: tone, roof: { ...frontage.roof,
    material: tone === 'clay' || tone === 'ochre' ? 'terracotta' : tone === 'sage' ? 'wood-shingle' : 'slate' } }
}
const roomVisibility: Record<Visibility, string> = { public: '公开', gm: '秘密房间' }
const noteVisibility: Record<Visibility, string> = { gm: '主持人私密', public: '公开标签' }
const propGroups: Record<PropGroup, string> = { all: '全部', interior: '室内', nature: '自然', camp: '营地', ruins: '遗迹', lights: '灯光' }
const pathWidths = { '1200': '1.2 m', '1600': '1.6 m', '2400': '2.4 m' }
const stageModes: Record<StageMode3D, string> = { plinth: '沙盘底座', landscape: '无限远景山丘' }
const toolHints: Record<Tool2D, string> = {
  select: '点击选择 · 拖动平移 · 拖动已选物件移动 · Ctrl 拖动框选', room: '拖出房间 · 邻接边自动共墙', wall: '拖动绘制墙段', door: '点击墙面安装门', window: '点击墙面安装窗',
  terrain: '拖出地面区域', water: '拖出水域', road: '逐点绘制 · 双击或 Enter 完成', bridge: '逐点绘制 · 双击或 Enter 完成',
  stairs: '逐点绘制楼梯 · 双击或 Enter 完成', ramp: '逐点绘制坡道 · 双击或 Enter 完成', 'terrain-sculpt': '拖动雕塑地形',
  'nature-brush': '拖动绘制地表 · 松开应用笔画 · Esc 取消当前笔画',
  'prop-scatter': '拖动笔刷批量撒点 · 单步撤销', 'prop-line': '按住拖出路径沿线连续铺设物件 · 单步撤销', prop: '点击放置 · 可旋转印章', decal: '点击铺设故事贴花 · R 旋转 · 单步撤销', light: '点击放置光源', mask: '拖出玩家遮罩', note: '点击放置图钉/注记 · 弯曲地名模式下拖出弧线',
}

const scatterPresets = { forest: '林地树丛', meadow: '草地花灌', rocks: '乱石废墟', camp: '营地杂物', current: '当前物件' }
const scatterCategories = {
  forest: ['pine-tree', 'broadleaf-tree', 'shrub', 'fern'], meadow: ['grass-tuft', 'flower-patch', 'shrub', 'fern'],
  rocks: ['boulder', 'rubble-pile', 'grass-tuft'], camp: ['crate', 'barrel', 'grain-sack', 'bedroll'],
} as const
const snapSteps: readonly SnapStepMm[] = [1000, 500, 250, 100]
const placementModes: Record<PropPlacementMode3D, string> = { auto: '自动', ground: '贴地', surface: '桌面', wall: '贴墙' }
function isPathTool(tool: Tool2D): tool is PathV2['kind'] { return Object.hasOwn(pathNames, tool) }

const geometryCollections = ['layers', 'floors', 'buildings', 'rooms', 'walls', 'terrainAreas', 'paths', 'props', 'decals', 'lights', 'privacyMasks', 'notes', 'assets', 'enclosures', 'excavations', 'escarpments'] as const
const lightingLookLabels: Record<LightingLook, string> = { miniature: '清透微缩', monumental: '史诗巨构' }

// Studio reads the URL before loading the renderer. Keep this in sync with a4-contract.ts.
export function parsePreviewLookOverride(search?: string): LightingLook | undefined {
  const params = new URLSearchParams(search)
  const [look, ...duplicates] = params.getAll('look')
  if (duplicates.length || params.get('clay') === '1') return
  if (look === 'miniature' || look === 'monumental') return look
}

export function withPreviewLook(doc: WorldDocumentV2, lookStyle?: LightingLook): WorldDocumentV2 {
  if (!lookStyle || lookStyle === doc.environment.lookStyle) return doc
  return { ...doc, environment: { ...doc.environment, lookStyle } }
}

export function resolveEffectiveLookPreview(
  saveKind: 'saved' | 'saving' | 'temporary' | 'preview' | 'error',
  showcaseLookPreview?: LightingLook,
  urlLookOverride?: LightingLook,
): LightingLook | undefined {
  return (saveKind === 'preview' ? showcaseLookPreview : undefined) ?? urlLookOverride
}

export function resolveDistrictCategoryAction(
  hasSelectedDistrict: boolean,
  isDrawingDistrict: boolean,
): 'draw' | 'keep-drawing' | 'edit' {
  if (hasSelectedDistrict) return 'edit'
  if (isDrawingDistrict) return 'keep-drawing'
  return 'draw'
}

function sameExceptLook(a: WorldDocumentV2, b: WorldDocumentV2) {
  if (a === b) return true
  const keys = Object.keys(a) as (keyof WorldDocumentV2)[]
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys) if (key !== 'environment' && a[key] !== b[key]) return false
  return sameJsonValue(a.environment, { ...b.environment, lookStyle: a.environment.lookStyle })
}

function isLookOnlyEdit(before: WorldDocumentV2, after: WorldDocumentV2) {
  return before.environment.lookStyle !== after.environment.lookStyle && sameExceptLook(before, after)
}

function entries<T extends string>(choices: Readonly<Partial<Record<T, string>>>) {
  return Object.entries(choices) as [T, string][]
}

function Segmented<T extends string>({ label, choices, compact, value, onChange, onIntent, status }: {
  label: string; choices: Readonly<Partial<Record<T, string>>>; value: T | null; onChange: (value: T) => void
  compact?: Partial<Record<T, string>>
  onIntent?: (value: T | null) => void
  status?: string
}) {
  return <div className="sw-segmented" role="group" aria-label={label}>
    {entries(choices).map(([key, text]) => <button key={key} type="button" aria-pressed={key === value}
      aria-busy={status && key === value ? true : undefined}
      // Switching audience can slide a button under a stationary pointer.
      // Only an actual mouse movement or keyboard focus indicates intent.
      onPointerMove={onIntent && (event => { if (event.pointerType === 'mouse' && !event.buttons) onIntent(key) })}
      onPointerLeave={onIntent && (() => onIntent(null))}
      onFocus={onIntent && (event => { if (event.currentTarget.matches(':focus-visible')) onIntent(key) })}
      onBlur={onIntent && (() => onIntent(null))}
      aria-label={compact?.[key] ? text : undefined} onClick={() => onChange(key)}>
      {compact?.[key] ? <><span className="sw-full-label">{text}</span><span className="sw-compact-label">{compact[key]}</span></> : text}
    </button>)}
    {status && <span role="status" className="sw-view-status">{status}</span>}
  </div>
}

function SelectField<T extends string>({ label, shortLabel, choices, value, onChange }: {
  label: string; choices: Readonly<Partial<Record<T, string>>>; value: T; onChange: (value: T) => void
  shortLabel?: string
}) {
  const options = entries(choices)
  return <label className="sw-field"><span>{shortLabel ?? label}</span>
    <select aria-label={shortLabel ? label : undefined} value={value} onChange={event => {
      const next = options.find(([key]) => key === event.currentTarget.value)
      if (next) onChange(next[0])
    }}>
      {!Object.hasOwn(choices, value) && <option value={value}>{value}</option>}
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>
}

function FrontageFields({ frontage, town, changeUnit }: {
  frontage: FrontageV2; town: boolean; changeUnit: (patch: Partial<FrontageV2>) => void
}) {
  return <>
    <label className="sw-field"><span>外观层数</span>
      <select value={frontage.storeys} onChange={event => changeUnit({ storeys: Number(event.target.value) as FrontageV2['storeys'] })}>
        {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} 层</option>)}
      </select></label>
    <SelectField label="本户墙面" choices={town ? townWalls : wallStyles} value={frontage.wallStyle}
      onChange={wallStyle => changeUnit({ wallStyle })} />
    <SelectField label="本户屋顶" choices={townRoofStyles} value={frontage.roof.style}
      onChange={style => changeUnit({ roof: { ...frontage.roof, style,
        pitchDeg: defaultPitchDeg(style) } })} />
    {town && (frontage.roof.style === 'flat' || frontage.roof.style === 'terrace') && <SelectField label="天台布置" choices={terraces} value={frontage.terrace ?? 'auto'}
      onChange={value => changeUnit({ terrace: value === 'auto' ? undefined : value })} />}
    {defaultPitchDeg(frontage.roof.style) > 0 && <>
      {town ? <>
        <span>瓦色 · {townTones[frontage.roofTone][0]}</span>
        <div role="group" aria-label="本户瓦色" className="sw-frontage-tones">
          {(Object.keys(townTones) as TownRoofTone[]).map(tone => {
            const [label, color] = townTones[tone]
            return <button type="button" key={tone} aria-label={label} title={label} aria-pressed={tone === frontage.roofTone}
              onClick={() => { if (tone !== frontage.roofTone) changeUnit(townRoofTonePatch(frontage, tone)) }}>
              <i aria-hidden="true" style={{ background: color }} /></button>
          })}
        </div></> : <SelectField label="屋顶材质" choices={roofMaterials} value={frontage.roof.material}
        onChange={material => changeUnit({ roof: { ...frontage.roof, material } })} />}
      <label className="sw-check"><input type="checkbox" checked={frontage.roof.hasChimney ?? false}
        onChange={event => changeUnit({ roof: { ...frontage.roof, hasChimney: event.currentTarget.checked } })} /> 烟囱</label>
    </>}
    <p className="sw-muted">上层用于 3D 外观。点「剖切」查看可编辑的首层。</p>
  </>
}

function PanelSection({ title, children, locked, actions }: { title: string; children: ReactNode; locked?: boolean; actions?: ReactNode }) {
  const heading = useId()
  return <section className="sw-panel-section" aria-labelledby={heading}><h3 id={heading}>{title}</h3>
    {locked ? <fieldset className="sw-locked-fields" disabled>{children}</fieldset> : children}
    {actions}
  </section>
}

function CollapsibleSection({ title, defaultOpen = false, children, onToggle }: {
  title: string; defaultOpen?: boolean; children: ReactNode; onToggle?: (open: boolean) => void
}) {
  return <details className="sw-collapsible-section" open={defaultOpen} onToggle={event => onToggle?.(event.currentTarget.open)}>
    <summary className="sw-collapsible-summary"><span>{title}</span><ChevronDown size={14} aria-hidden="true" /></summary>
    <div className="sw-collapsible-body">{children}</div>
  </details>
}

function DeleteButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="sw-button sw-button-danger" disabled={disabled} onClick={onClick}>删除</button>
}

function floorLabel(index: number): string {
  return index < 0 ? `B${-index}` : `${index + 1}F`
}

export function getStackedFloorViews(doc: WorldDocumentV2, audience: Audience, activeFloor: FloorV2, stackFloors: boolean, hidden: LayerGroup[] = []): StackedFloorView3D[] {
  if (!stackFloors || doc.floors.length <= 1) return []
  return visibleAudienceFloors(doc, audience).filter(floor => floor.id !== activeFloor.id).sort((a, b) => a.index - b.index).map(floor => ({
    view: visibleLayerView2D(filterGroups(filterWorldForAudience(doc, audience, floor.id), hidden)),
    relative: floor.index < activeFloor.index ? 'below' : 'above',
  }))
}

function roomAt(view: WorldViewV2, position: PointMm, site?: Id | null) {
  return view.rooms.findLast(room => matchesConstructionSite(room, site, view.excavations) && pointInPolygonMm(position, room.polygonMm))
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function selectedInView(view: WorldViewV2, hit: HitResult2D | null): HitResult2D | null {
  switch (hit?.kind) {
    case 'opening': return view.walls.find(wall => wall.id === hit.wallId)?.openings.some(opening => opening.id === hit.id) ? hit : null
    case 'wall': return view.walls.some(wall => wall.id === hit.id) ? hit : null
    case 'room': return view.rooms.some(room => room.id === hit.id) ? hit : null
    case 'prop': return view.props.some(prop => prop.id === hit.id) ? hit : null
    case 'terrainArea': return view.terrainAreas.some(area => area.id === hit.id) ? hit : null
    case 'path': return view.paths.some(path => path.id === hit.id) ? hit : null
    case 'light': return view.lights.some(light => light.id === hit.id) ? hit : null
    case 'note': return view.notes.some(note => note.id === hit.id) ? hit : null
    case 'privacyMask': return view.privacyMasks.some(mask => mask.id === hit.id) ? hit : null
    default: return null
  }
}

async function readPropFile(file: File, kind: 'model' | 'image'): Promise<{
  asset: EmbeddedAssetV2; sizeMm: PropV2['sizeMm']; volumeKind: PropV2['volumeKind']; rawBytes?: Uint8Array;
}> {
  const convert = kind === 'model' && /\.(?:gltf|obj|zip)$/i.test(file.name)
  const limit = convert ? 32 * 1024 * 1024 : ARCHIVE_LIMITS.imageBytes
  if (!file.size || file.size > limit) throw new Error(`请选择 ${limit / 1024 / 1024} MiB 以内的非空物件文件。`)
  const bytes = convert
    ? await (await import('./import-model.js')).convertStaticModel(file) : await file.arrayBuffer()
  if (kind === 'model') {
    const mimeType = 'model/gltf-binary'
    const sizeMm = await (await import('./import-model.js')).measureStaticModel(bytes)
    const dataUrl = await readDataUrl(new Blob([bytes], { type: mimeType }))
    return { asset: { id: crypto.randomUUID(), mimeType, dataUrl }, sizeMm, volumeKind: 'box', rawBytes: new Uint8Array(bytes) }
  }
  const { mimeType, width, height } = inspectStaticImageBytes(new Uint8Array(bytes), false)
  const blob = new Blob([bytes], { type: mimeType })
  const bitmap = await createImageBitmap(blob)
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw new Error('图片解码后的尺寸与文件不一致。')
  } finally {
    bitmap.close()
  }
  const sizeMm = { width, depth: height, height: Math.max(width, height) * 650 / 1400 }
  const dataUrl = await readDataUrl(blob)
  return { asset: { id: crypto.randomUUID(), mimeType, dataUrl, pixelWidth: width, pixelHeight: height }, sizeMm, volumeKind: 'flat' }
}

async function readGrayscaleHeightmap(file: File) {
  if (file.size > ARCHIVE_LIMITS.imageBytes) throw new Error('请选择 20 MiB 以内的高度图。')
  const bytes = await file.arrayBuffer()
  const { mimeType } = inspectStaticImageBytes(new Uint8Array(bytes), false)
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }))
  try {
    const scale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const surface = document.createElement('canvas')
    surface.width = width
    surface.height = height
    const context = surface.getContext('2d')
    if (!context) throw new Error('无法读取高度图像素。')
    context.drawImage(bitmap, 0, 0, width, height)
    const rgba = context.getImageData(0, 0, width, height).data
    const grayscale = new Uint8Array(width * height)
    for (let index = 0; index < grayscale.length; index++) {
      const offset = index * 4
      grayscale[index] = Math.round(0.299 * rgba[offset] + 0.587 * rgba[offset + 1] + 0.114 * rgba[offset + 2])
    }
    return { width, height, grayscale }
  } finally {
    bitmap.close()
  }
}

declare global {
  interface Window {
    readonly __sceneweave3dMetrics?: () => RenderMetrics3D
  }
}

interface ThreeRuntime {
  engine: SceneweaveThreeEngine
  registry: PackRegistry<typeof import('three'), Object3D, Texture>
  three: typeof import('three')
  projection: Pick<typeof import('@sceneweave/render-three'), 'projectRayToAxis' | 'projectRayToHorizontalPlane'>
  resolveSurfacePlacementWithReason: typeof resolveSurfacePlacementWithReason
  framing?: string
  lastPlan?: string
  openingNavigation?: { readonly moved: boolean; request?: ViewpointRequest; preset: CameraPreset }
}

async function startThree(host: HTMLDivElement, options: ConstructorParameters<typeof SceneweaveThreeEngine>[1],
  packId?: string, signal?: AbortSignal, presentingPlan = true): Promise<ThreeRuntime> {
  const [{ SceneweaveThreeEngine: Engine, resolveSurfacePlacementWithReason: resolvePlacement,
    projectRayToAxis, projectRayToHorizontalPlane }, three, pack] = await Promise.all([
    import('@sceneweave/render-three'), import('three'), packId && loadThreeThemePack(packId),
  ])
  const registry: ThreeRuntime['registry'] = new PackRegistry()
  if (pack) registry.registerPack(pack)
  try {
    // Dynamic imports cannot be aborted. A cancelled switch must not create
    // a WebGL context on a detached host when the downloads finally finish.
    signal?.throwIfAborted()
    // Allow the plan to present between evaluating the lazy modules and
    // synchronously initializing the WebGL context and driver extensions.
    if (options?.interactive && presentingPlan) {
      // The first callback can still run in the import's long frame.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      signal?.throwIfAborted()
    }
    return { engine: new Engine(host, options), registry, three, projection: { projectRayToAxis, projectRayToHorizontalPlane },
      resolveSurfacePlacementWithReason: resolvePlacement }
  } catch (error) {
    registry.disposeAll()
    throw error
  }
}

function disposeThree(runtime: ThreeRuntime) {
  try { runtime.engine.dispose() } finally { runtime.registry.disposeAll() }
}

function propNode(root: Object3D | null, id: Id): Object3D | undefined {
  return root?.children.find(node => node.name === 'prop' && node.userData.entity?.id === id)
}

type Drawable3D = Object3D & { geometry?: BufferGeometry; material?: Material | Material[] }

async function waitForSceneAssets(root: Object3D, cancelled: () => boolean = () => false): Promise<boolean> {
  const deadline = performance.now() + 8000
  while (!cancelled()) {
    let pending = false
    root.traverse((node: Drawable3D) => {
      if (pending) return
      if (node.name === 'glb-loading-placeholder') pending = true
      const materials = Array.isArray(node.material) ? node.material : node.material ? [node.material] : []
      pending ||= materials.some(material => Object.values(material).some(value => value?.isTexture && !value.source.data))
    })
    if (!pending) return true
    if (performance.now() >= deadline) throw new Error('等待 3D 素材加载超时。')
    await new Promise(resolve => window.setTimeout(resolve, 50))
  }
  return false
}

async function waitForExportAssets(task: Promise<void>) {
  let timer: number | undefined
  try {
    await Promise.race([task, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('等待 3D 素材加载超时，请检查连接后重试。')), 15000)
    })])
  } finally { window.clearTimeout(timer) }
}

export async function captureAppliedView<T>(view: WorldViewV2, audience: Audience,
  readApplied: () => { view: WorldViewV2 } | null,
  engine: Pick<SceneweaveThreeEngine, 'awaitReadyForCapture' | 'getViewportRevision'>,
  waitForAssets: (cancelled: () => boolean) => Promise<boolean>, capture: () => T | Promise<T>): Promise<T | null> {
  const requested = readApplied()
  if (!requested || requested.view !== view || requested.view.audience !== audience) return null
  const stale = () => {
    const current = readApplied()
    return current !== requested || current.view !== view || current.view.audience !== audience
  }
  try {
    // The first wait may install the requested view and advance its revision.
    await engine.awaitReadyForCapture()
    if (stale() || !await waitForAssets(stale) || stale()) return null
    const readyRevision = engine.getViewportRevision()
    await engine.awaitReadyForCapture()
    if (stale() || engine.getViewportRevision() !== readyRevision) return null
    const result = await capture()
    return stale() || engine.getViewportRevision() !== readyRevision ? null : result
  } catch (error) {
    if (stale()) return null
    throw error
  }
}

async function exportGlb(view: WorldViewV2, surfaceMode: SurfaceTextureMode,
  extensionHost: StudioExtensionHost, scene?: AudienceSceneV2, wholeWorld = false, compact = false): Promise<Uint8Array> {
  const [{ exportThreeGroupToGlb, prepareStaticGlbExport }, { preloadBuiltinHeroModels, waitForArchitectureDetails }] = await Promise.all([
    import('@sceneweave/exporters/glb'), import('@sceneweave/render-three'),
  ])
  const { engineOptions, spatial, views, playerMasks } = prepareStaticGlbExport(view, scene, wholeWorld)
  const runtime = await startThree(document.createElement('div'), { ...engineOptions, surfaceTextureMode: surfaceMode })
  try {
    const pack = await loadThreeThemePack(view.packId)
    runtime.registry.registerPack(pack)
    const requiredIds = collectViewPackIds(views).filter(id => id !== view.packId)
    const { packs, missing } = await loadThemePacks(requiredIds)
    for (const extraPack of packs.values()) runtime.registry.registerPack(extraPack)
    if (missing.length) throw new Error(`无法加载场景主题 ${missing.join('、')}。`)
    // The interactive viewport can replace procedural models on a later
    // frame. A one-shot export must resolve the same catalog before building.
    await waitForExportAssets(Promise.all(views.map(v => preloadBuiltinHeroModels(v, pack, packs))).then(() => {}))
    runtime.engine.setRoofMode('exterior')
    runtime.engine.setPaused(true)
    runtime.engine.loadView(view, pack, { packs, spatial })
    const root = runtime.engine.getExportSceneRoot()
    if (!root) throw new Error('当前楼层没有可导出的 3D 场景。')
    await waitForExportAssets(waitForArchitectureDetails(root))
    await waitForSceneAssets(root)
    await waitForExportAssets(extensionHost.attachStaticThree(runtime.engine, view))
    return await exportThreeGroupToGlb(root, { compact, playerMasks })
  } finally {
    disposeThree(runtime)
  }
}

async function bakeSelectedProp(runtime: ThreeRuntime, view: WorldViewV2, prop: PropV2, cancelled: () => boolean) {
  const image = prop.textureAssetId ? view.assets[prop.textureAssetId]?.dataUrl : undefined
  if (image && !prop.modelAssetId) return image
  const node = propNode(runtime.engine.getViewportRoot(), prop.id)
  if (!node || !(await waitForSceneAssets(node, cancelled))) return null
  return runtime.engine.previewProp(prop.id, cancelled)
}

async function bakeImportedModel(prop: PropV2, view: WorldViewV2): Promise<EmbeddedAssetV2> {
  const [{ buildPropNode, bakePropTopDownDataUrl, ResourceTracker }, pack] = await Promise.all([
    import('@sceneweave/render-three'), loadThreeThemePack(view.packId),
  ])
  const tracker = new ResourceTracker()
  try {
    const node = buildPropNode(prop, view, pack, tracker, 'high')
    await waitForSceneAssets(node)
    node.position.set(0, 0, 0)
    node.rotation.set(0, 0, 0)
    const dataUrl = node.userData.entity.tier === 'A' && bakePropTopDownDataUrl(prop, { ...pack, buildProp: () => ({ object: node }) }, 112)
    if (!dataUrl) throw new Error('无法生成模型俯视图。')
    return { id: crypto.randomUUID(), mimeType: 'image/png', dataUrl, pixelWidth: 112, pixelHeight: 112 }
  } finally {
    tracker.disposeAll()
    pack.disposeTextures()
  }
}

function libraryBinary(asset?: EmbeddedAssetV2) {
  if (!asset?.dataUrl?.startsWith('data:')) return undefined
  const { mimeType, dataUrl, pixelWidth, pixelHeight } = asset
  return { mimeType, dataUrl, pixelWidth, pixelHeight }
}

function MeterInput({ label, mm, positive, onCommit }: {
  label: string; mm: number; positive?: boolean; onCommit: (mm: number) => void
}) {
  return <label className="sw-field"><span>{label} (m)</span><input key={mm} type="number" step="0.001"
    min={positive ? 0.001 : undefined} defaultValue={mm / 1000} onBlur={event => {
      const input = event.currentTarget
      const next = Math.round(input.valueAsNumber * 1000)
      if (input.validity.valid && Number.isSafeInteger(next) && (!positive || next > 0)) {
        if (next !== mm) onCommit(next)
      } else input.value = String(mm / 1000)
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
}

type InclinedPathSettings = Pick<PathV2, 'fromElevationMm' | 'toElevationMm' | 'elevationMm' | 'widthMm' | 'material' | 'stepCount' | 'railing'>

function InclinedPathFields({ path, stairs, onChange }: {
  path: InclinedPathSettings; stairs: boolean; onChange: (patch: Partial<InclinedPathSettings>) => void
}) {
  const toElevationMm = path.toElevationMm ?? path.elevationMm + 1200
  return <div className="sw-path-fields">
    <MeterInput label="起点高度" mm={path.fromElevationMm ?? path.elevationMm}
      onCommit={fromElevationMm => onChange({ fromElevationMm, elevationMm: fromElevationMm, toElevationMm })} />
    <MeterInput label="终点高度" mm={toElevationMm} onCommit={toElevationMm => onChange({ toElevationMm })} />
    <MeterInput label="宽度" positive mm={path.widthMm} onCommit={widthMm => onChange({ widthMm })} />
    <SelectField label="材质" choices={pathMaterials} value={path.material} onChange={material => onChange({ material })} />
    {stairs && <label className="sw-field"><span>台阶数</span>
      <input key={path.stepCount ?? 'auto'} type="number" min={2} max={64} step={1} defaultValue={path.stepCount ?? ''} placeholder="自动"
        onBlur={event => {
          const input = event.currentTarget
          if (!input.validity.valid) { input.value = String(path.stepCount ?? ''); return }
          const stepCount = input.value === '' ? undefined : input.valueAsNumber
          if (stepCount !== path.stepCount) onChange({ stepCount })
        }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
    </label>}
    <label className="sw-check"><input type="checkbox" checked={path.railing ?? true}
      onChange={event => onChange({ railing: event.currentTarget.checked })} />扶手</label>
  </div>
}

interface DragPreview {
  pointerId: number
  x: number
  y: number
  mmPerPixel: number
  engine: SceneweaveThreeEngine
  root: Object3D | null
  node?: Object3D
  id?: Id
  origin?: PointMm
}

interface ThreeDragPreview {
  pointerId: number
  host: HTMLDivElement
  runtime: ThreeRuntime
  root: Object3D
  node: Object3D
  prop: PropV2
  anchorMm: PointMm
  positionMm: PointMm
}

function pointOnPropPlane(runtime: ThreeRuntime, event: ReactPointerEvent<HTMLDivElement>, planeY: number): PointMm | null {
  const { engine, three, projection } = runtime
  const rect = event.currentTarget.getBoundingClientRect()
  if (!rect.width || !rect.height) return null
  const pointer = new three.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2)
  const raycaster = new three.Raycaster()
  // Water and shadow passes may render this scene before the editor camera.
  const camera = engine.getViewportCamera()
  camera.updateMatrixWorld()
  raycaster.setFromCamera(pointer, camera)
  const point = projection.projectRayToHorizontalPlane(raycaster.ray, planeY)
  return point ? { x: Math.round(point.x * 1000), y: Math.round(point.z * 1000) } : null
}

function TracePeek({ editor }: { editor: { current: SceneweaveCanvas2DEditor | null } }) {
  const button = useRef<HTMLButtonElement>(null)
  const pointer = useRef<number | null>(null)
  const keys = useRef(new Set<string>())
  const [pressed, setPressed] = useState(false)

  function sync() {
    const active = pointer.current !== null || keys.current.size > 0
    editor.current?.setTraceOverlay(active)
    setPressed(active)
  }

  useLayoutEffect(() => {
    const release = () => {
      pointer.current = null
      keys.current.clear()
      sync()
    }
    const down = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { release(); return }
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      const focused = event.target
      if (focused instanceof HTMLElement && (focused.isContentEditable || focused.closest('input, textarea, select, [role="menu"]'))) return
      const activation = focused === button.current && (event.key === ' ' || event.key === 'Enter')
      if (event.code !== 'KeyU' && !activation) return
      event.preventDefault()
      if (event.repeat) return
      keys.current.add(event.code)
      sync()
    }
    const up = (event: KeyboardEvent) => {
      if (!keys.current.delete(event.code)) return
      event.preventDefault()
      sync()
    }
    const instance = editor.current
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', release)
    document.addEventListener('visibilitychange', release)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', release)
      document.removeEventListener('visibilitychange', release)
      instance?.setTraceOverlay(false)
      editor.current?.setTraceOverlay(false)
    }
  }, [editor])

  function releasePointer(event: ReactPointerEvent<HTMLButtonElement>) {
    if (pointer.current !== event.pointerId) return
    pointer.current = null
    sync()
  }

  return <button ref={button} type="button" className="sw-button sw-trace-peek" aria-pressed={pressed}
    title="按住按钮或 U 键临时叠看底图" aria-keyshortcuts="U"
    onPointerDown={event => {
      if (event.button !== 0 || pointer.current !== null) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      pointer.current = event.pointerId
      sync()
    }} onPointerUp={releasePointer} onPointerCancel={releasePointer} onLostPointerCapture={releasePointer}
    onBlur={() => { keys.current.delete('Space'); keys.current.delete('Enter'); sync() }}>
    <Image size={15} aria-hidden="true" />按住叠看底图
  </button>
}

interface WorkspaceProps {
  innPractice?: boolean
  startIn3D?: boolean
  atlas?: StudioAtlasProps
  plugins?: readonly InstalledStudioExtension[]
  store: WorldStore
  uiTheme: UiTheme
  onChangeUiTheme: (theme: UiTheme) => void
  saveStatus: StudioSaveStatus
  onHome: () => void
  onRetrySave: () => void
  saveConflict?: boolean
  onSaveCopy?: () => void
  onExitAfterConflict?: () => void
}

function bindCanvasTouches(viewport: HTMLDivElement | null) {
  if (!viewport) return
  // After a fast drag Chromium can consume the next toolbar tap to stop a fling,
  // even with touch-action: none. Pointer events still handle painting and pinch.
  function preventFling(event: TouchEvent) {
    if (event.cancelable && event.target instanceof HTMLCanvasElement) event.preventDefault()
  }
  viewport.addEventListener('touchmove', preventFling, { passive: false })
  return () => viewport.removeEventListener('touchmove', preventFling)
}

type DistrictPatch = Partial<Pick<DistrictV2, 'kind' | 'density' | 'seed' | 'waterForm' | 'plateauHeightMm'>>

function districtRule(district: DistrictV2, patch: DistrictPatch): DistrictEdit {
  const { areaId, kind, density, seed, side, roadId, pattern, waterForm, plateauHeightMm } = district
  const next = { kind, density, seed, waterForm, plateauHeightMm, ...patch }
  return {
    areaId, side, kind: next.kind, density: next.density, seed: next.seed,
    ...(next.kind === 'village' && { roadId, pattern }),
    ...(next.kind === 'water' && { waterForm: next.waterForm }),
    ...(next.kind === 'plateau' && { plateauHeightMm: next.plateauHeightMm }),
  }
}

function districtWaterForm(doc: WorldDocumentV2, floorId: Id, visibility: Visibility, polygonMm: PointMm[],
  district?: DistrictV2): DistrictInlineBarProps['resolvedWaterForm'] {
  const view = filterWorldForAudience(doc, visibility === 'public' ? 'player' : 'gm', floorId)
  const id = district?.members.find(item => item.slot === 'eco:water:surface:0')?.entityId
  const water = id && view.terrainAreas.find(area => area.kind === 'water' && area.id === id)
  if (district?.kind === 'water' && !water) return
  const terrain = id ? { ...view, terrainAreas: view.terrainAreas.filter(a => a.id !== id) } : view
  const { form, reason } = analyzeRegionHydrology(terrain, polygonMm, district?.areaId)
  if (water && (water.fluid?.mode === 'river') !== (form === 'river')) {
    return water.fluid?.mode === 'river' ? 'river' : 'lake'
  }
  return reason === 'flat' || reason === 'slope' ? form : reason
}

// Keep a slider drag out of history until release. Keyboard changes commit immediately.
function DistrictEditBar({ doc, store, district, onPreview, onChange, ...actions }:
  Omit<Extract<DistrictInlineBarProps, { mode: 'edit' }>, 'value' | 'mode'> & {
    doc: WorldDocumentV2
    store: WorldStore
    district: DistrictV2
    onPreview: (preview?: WorldDocumentV2) => void
  }) {
  const drag = useRef<{ pointerId: number; density: number; frame?: number } | null>(null)
  const [density, setDensity] = useState<number>()
  const cancel = useCallback(() => {
    const active = drag.current
    if (!active) return
    drag.current = null
    if (active.frame !== undefined) cancelAnimationFrame(active.frame)
    setDensity(undefined)
    onPreview()
  }, [onPreview])
  useLayoutEffect(() => {
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [cancel, doc, district.areaId, actions.disabled])
  return <div className="sw-district-edit" onPointerDownCapture={event => {
    const input = event.target
    if (!(input instanceof HTMLInputElement) || input.type !== 'range' || !event.isPrimary || event.button !== 0) return
    input.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, density: district.density }
  }} onPointerUpCapture={event => {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    cancel()
    if (store.getSnapshot() === doc) onChange({ density: active.density })
  }} onPointerCancel={cancel} onLostPointerCapture={cancel}
    onKeyDown={event => { if (event.key === 'Escape') cancel() }}>
    <DistrictInlineBar {...actions} mode="edit" value={density === undefined ? district : { ...district, density }}
      onChange={patch => {
        const active = drag.current
        if (!active || patch.density === undefined) return onChange(patch)
        active.density = patch.density
        setDensity(active.density)
        if (active.frame !== undefined) return
        active.frame = requestAnimationFrame(() => {
          active.frame = undefined
          if (drag.current !== active || store.getSnapshot() !== doc) return
          try {
            onPreview(store.previewDistrict(districtRule(district, { density: active.density })))
          } catch {
            // The final command reports the planner's error on release.
            onPreview()
          }
        })
      }} />
  </div>
}

export function StudioWorkspace({ store, saveStatus, onHome, onRetrySave, saveConflict, onSaveCopy, onExitAfterConflict,
  atlas, plugins = defaultExtensions, innPractice = false, startIn3D = false, uiTheme, onChangeUiTheme }: WorkspaceProps) {
  const { host: extensionHost, enabledPlugins, registryRevision } = useStudioExtensions(plugins)
  const doc = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [urlLookOverride] = useState(() => parsePreviewLookOverride(window.location.search))
  const [showcaseLookPreview, setShowcaseLookPreview] = useState<LightingLook | undefined>()
  const previewLookStyle = resolveEffectiveLookPreview(saveStatus.kind, showcaseLookPreview, urlLookOverride)
  useEffect(() => { setShowcaseLookPreview(undefined) }, [doc.id])
  const doorLinks = useMemo(() => new Map(atlas?.links.flatMap(link =>
    link.source.kind === 'door' && link.source.mapId === doc.id ? [[link.source.openingId, link] as const] : [])), [doc.id, atlas?.links])
  const linkedRooms = useMemo(() => new Set(doc.walls.filter(w => w.openings.some(o => doorLinks.has(o.id)))
    .flatMap(w => w.roomIds)), [doorLinks, doc.walls])
  useLayoutEffect(() => store.bindLinkedDoors(doorLinks.keys()), [store, doorLinks])
  useLayoutEffect(() => store.bindElasticCavityFiller(fillElasticCavity), [store])
  useLayoutEffect(() => store.bindDistrictPlanner((snapshot, edit, reserved) => {
    const protectedRooms = new Set(snapshot.walls.filter(wall => wall.openings.some(o => doorLinks.has(o.id))).flatMap(w => w.roomIds))
    return planDistrict(snapshot, edit, reserved, protectedRooms)
  }), [store, doorLinks])
  useLayoutEffect(() => { void extensionHost.ensureDocumentExtensionsReady(doc).catch(() => {}) }, [extensionHost, enabledPlugins, doc])
  const [viewMode, setViewMode] = useState<StudioViewMode>(startIn3D ? '3d' : '2d')
  const [planQuality, setPlanQuality] = useState(planPreference.read)
  const [planConfig, setPlanConfig] = useState(defaultPlanViewSliceConfig)
  const [controlPreset, setControlPreset] = useState(controlPreference.read)
  const [topDown, setTopDown] = useState(false)
  // A split view dedicates the single WebGL canvas to the interactive sandbox.
  const orthoPlan = viewMode === '2d' && isOrthoPlanQuality(planQuality)
  const orthoPreview = viewMode === '3d' && topDown
  const needsThree = viewMode !== '2d' || orthoPlan
  const lastViewport = useRef<{ scope: string; plan: ReturnType<SceneweaveCanvas2DEditor['getViewport']> } | null>(null)
  const [outgoing, setOutgoing] = useState<{ pane: '2d' | '3d'; scope: string }>()
  const fromPlan = useRef<string | null>(null)
  const fromSandTable = useRef<{ scope: string; runtime: ThreeRuntime; centerMm: PointMm; zoomPxPerM: number } | null>(null)
  const [audience, setAudience] = useState<Audience>('gm')
  const [switching3D, setSwitching3D] = useState<Audience>()
  const [allowAirborne, setAllowAirborne] = useState(false)
  const [blocked3D, setBlocked3D] = useState<string>()
  const [showAirborne, setShowAirborne] = useState(true)
  const hideAirborne = !showAirborne && audience === 'gm' && viewMode === '2d'
  const airborne = allowAirborne ? { airborne: true as const } : {}
  const pickedGround = useRef(false)
  useLayoutEffect(() => {
    store.setSupportEditPolicy(createSupportEditPolicy(() => audience, () => pickedGround.current))
    return () => store.setSupportEditPolicy()
  }, [store, audience])
  const [temporaryNoticeDismissed, setTemporaryNoticeDismissed] = useState(false)
  const [initialView] = useState(() => openingView(doc, atlas?.arrival?.floorId))
  const [openingDocument] = useState(() => new WeakRef(doc))
  const [floorId, setFloorId] = useState(initialView.floorId)
  const arrival = useRef(atlas?.arrival)
  const [assemblyFocus, setAssemblyFocus] = useState<ReturnType<typeof getAssemblyFocus> | null>(null)
  const focusBounds = useRef<BoundsMm | null>(null)
  const [focusRevision, requestFocus] = useState(0)
  const [exportScope, setExportScope] = useState<{ initialBounds?: BoundsMm; viewportBounds?: BoundsMm }>({})
  const [roofChoice, setRoofMode] = useState<RoofMode | undefined>(initialView.pose?.roofMode)
  const [composition, setComposition] = useState<FloorCompositionV2>(initialView.composition)
  const [viewpointRequest, requestViewpoint] = useState<ViewpointRequest | undefined>(() =>
    initialView.pose && { id: initialView.pose.id, arrive: false })
  const stackFloors = !orthoPlan && composition === 'xray'
  const [surfaceMode, setSurfaceMode] = useState<SurfaceTextureMode>('blend-2d')
  const [renderProfile, setRenderProfile] = useState<RenderProfilePreference>(() => {
    const saved = renderProfilePreference.read()
    return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('clay') === '1'
      ? selectQualityPreset(saved, 'clay') : saved
  })
  const [cameraChoice, setCamera] = useState<CameraPreset>()
  const [sceneRevision, reframeScene] = useState(0)
  const [tab, setTab] = useState<StudioPanelTab>('inspect')
  const [layout, setLayout] = useState(readWorkspaceLayout)
  const [cleanView, setCleanView] = useState(false)
  const [editorGuides, setEditorGuides] = useState(!initialView.pose)
  const hideHudButton = useRef<HTMLButtonElement>(null)
  const restoreHudButton = useRef<HTMLButtonElement>(null)
  const focusHudButton = useRef(false)
  const [drawerPage, setDrawerPage] = useState<'selection' | 'map' | 'spatial'>('selection')
  const [spatialTool, setSpatialTool] = useState<SpatialTool | null>(null)
  const onSpatialPick = useRef<(kind: 'enclosure' | 'excavation' | 'escarpment', id: Id) => void>(() => {})
  const [openMenu, setOpenMenu] = useState<WorkspaceMenu | null>(null)
  const menus = { open: openMenu, onChange: setOpenMenu }
  const [leftPinnedByUser, setLeftPinnedByUser] = useState(false)
  const [practiceFloor, setPracticeFloor] = useState(innPractice ? floorId : null)
  const [drawerOpen, setDrawerOpen] = useState(() => layout === 'professional' && !startIn3D && window.innerWidth > 960)
  const [leftOpen, setLeftOpen] = useState(() => !!innPractice || !!atlas?.returnToken || (layout === 'professional' && window.innerWidth > 960))
  const [tokenLibraryId, setTokenLibraryId] = useState(atlas?.returnToken?.id)
  const [continuous, setContinuous] = useState(false)
  const [houseContinuous, setHouseContinuous] = useState(false)
  const [houseNumber, setHouseNumber] = useState('1')
  const assetFavorites = useAssetCatalogFavorites()
  const assetRecentIds = useRecentAssetCatalogIds()
  const starHouses = useMemo(() => houseKeysFromAssetCatalogIds(assetFavorites), [assetFavorites])
  const recentHouses = useMemo(() => houseKeysFromAssetCatalogIds(assetRecentIds).slice(0, 8), [assetRecentIds])
  const listScroll = useRef(0)
  const restoreList = useCallback((element: HTMLDivElement | null) => {
    if (element) element.scrollTop = listScroll.current
  }, [])
  const [mapView, setMapView] = useState<MapView>('standard')
  const [guides, setGuides] = useState<Aid[]>([])
  const [relief, setRelief] = useState<TerrainAnalysis>('off')
  const [hidden, setHidden] = useState<LayerGroup[]>([])
  const [lockedGroups, setLockedGroups] = useState<LayerGroup[]>([])
  const [viewsOpen, setViewsOpen] = useState(false)
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'recent' | 'stars'>('all')
  const [tool, setTool] = useState<Tool2D>(atlas?.returnToken ? 'prop' : innPractice ? 'room' : 'select')
  const [toolIntent, setWorkspaceIntent] = useState<WorkspaceIntent>(() =>
    tool === 'select' ? { kind: 'select' } : { kind: 'draw', tool })
  const [districtSettings, setDistrictSettings] = useState<DistrictDrawingSettings>({
    shape: 'rect', kind: 'meadow', seed: 19, density: 75, side: 'both', forestRole: 'backdrop',
  })
  const drawingDistrict = toolIntent.kind === 'drawDistrict' && tool === 'terrain'
  const draftIntent = drawingDistrict ? 'drawDistrict' : 'draw'
  const [patternMode, setPatternMode] = useState<'make' | 'switch'>()
  const [bindGroundId, setBindGroundId] = useState<Id>()
  const [furnishPurpose, setFurnishPurpose] = useState<RoomFurnishPurpose>(ROOM_FURNISH_PURPOSES[0].value)
  const [carveKind, setCarveKind] = useState<RoomCarveKind>('room')
  const [carveOp, setCarveOp] = useState<CarveOperation>('add')
  const [carveShape, setCarveShape] = useState<CarveShape>('rect')
  const [carveBrushWidthMm, setCarveBrushWidthMm] = useState(2400)
  const [carveMergeExplicit, setCarveMergeExplicit] = useState(false)
  const [carveSeed, setCarveSeed] = useState(101)
  const [linearPropPresetId, setLinearPropPresetId] = useState<LinearPropPresetId>(LINEAR_PROP_PRESETS[0].id)
  const [linearPropSpacingMm, setLinearPropSpacingMm] = useState<number>(LINEAR_PROP_PRESETS[0].defaultSpacingMm)
  const [linearPropJitter, setLinearPropJitter] = useState<boolean>(LINEAR_PROP_PRESETS[0].defaultJitterMm > 0)
  const [decalKind, setDecalKind] = useState<DecalKind>('bloodstain')
  const [decalSizeScale, setDecalSizeScale] = useState<number>(1)
  const [decalOpacity, setDecalOpacity] = useState<number>(0.85)
  const [decalRotationDeg, setDecalRotationDeg] = useState<number>(0)
  const [decalVisibility, setDecalVisibility] = useState<Visibility>('public')
  const [decalSeed, setDecalSeed] = useState<number>(17)
  const [noteToolMode, setNoteToolMode] = useState<NoteToolMode>('note')
  const [notePinTone, setNotePinTone] = useState<NotePinTone>('crimson')
  const [noteLabelStyle, setNoteLabelStyle] = useState<MapLetteringStyle>('region')
  const [noteCurveText, setNoteCurveText] = useState<string>('微光河谷')
  const [areaShape, setAreaShape] = useState<Exclude<DrawShapeMode, 'brush'>>('rect')
  const [terrainShape, setTerrainShape] = useState<Exclude<DrawShapeMode, 'circle'>>('rect')
  const [brushWidthMm, setBrushWidthMm] = useState(1500)
  const [fluidLiquid, setFluidLiquid] = useState<FluidSettingsV2['liquid']>('water')
  const [fluidMode, setFluidMode] = useState<FluidSettingsV2['mode']>('still')
  const [fluidEdit, setFluidEdit] = useState<{ areaId: Id; mode: FluidEditMode2D }>()
  const [fluidDraft, setFluidDraft] = useState<{ areaId: Id; patch: Partial<FluidSettingsV2> }>()
  const [fluidBankBrush, setFluidBankBrush] = useState(DEFAULT_FLUID_BANK_BRUSH)
  const fluidBankPatch = useMemo(() => makeFluidBankPatch(fluidBankBrush.action, fluidBankBrush.bank), [fluidBankBrush.action, fluidBankBrush.bank])
  const [fluidPreview, setFluidPreview] = useState<FluidPreviewState>(DEFAULT_FLUID_PREVIEW)
  const [pathShape, setPathShape] = useState<'polygon' | 'freehand'>('polygon')
  const [wallMode, setWallMode] = useState<WallDrawMode>('single')
  const [pointDraft, setPointDraft] = useState<PointDraftState2D | null>(null)
  const [session] = useState(() => new MapDrawingSession())
  const [paused, setPaused] = useState<ReturnType<MapDrawingSession['pending']>>()
  const terrainSelectionAfterFloorChange = useRef<Id | undefined>(undefined)
  const grid = getTacticalGrid(doc)
  const [step, setStep] = useState<SnapStepMm | 'cell'>(innPractice ? 'cell' : 250)
  const snapMm = step === 'cell' ? grid.sizeMm : step
  const [snapMode, setSnapMode] = useState<SnapMode2D>('smart')
  const [snapToEndpoints, setSnapToEndpoints] = useState(true)
  const [snapToEdges, setSnapToEdges] = useState(true)
  const [showGuides, setShowGuides] = useState(true)
  const [scatterPreset, setScatterPreset] = useState<keyof typeof scatterPresets>('current')
  const [scatterRadiusMm, setScatterRadiusMm] = useState(1800)
  const [scatterSpacingMm, setScatterSpacingMm] = useState(950)
  const [scatterRandomRotation, setScatterRandomRotation] = useState(true)
  const painting = tool === 'terrain' || tool === 'water'
  const riverStroke = tool === 'water' && fluidMode === 'river'
  const shapeMode = drawingDistrict ? districtSettings.shape : isPathTool(tool) ? pathShape : riverStroke ? 'brush' : painting ? terrainShape
    : tool === 'room' ? carveShape : areaShape === 'circle' ? 'rect' : areaShape
  const areaTool = tool === 'room' || painting || tool === 'mask'
  const activeHint = riverStroke ? '从上游拖向下游 · 点按生成静水'
    : tool === 'room' && shapeMode === 'brush' ? (carveOp === 'erase' ? '按住拖动画笔擦除或挖出岩柱 · X 切回加画' : '按住拖动画笔无缝雕琢连通空间 · 按住 Alt 临时擦除')
    : tool === 'room' && carveOp === 'erase' ? '拖出区域从房间或洞穴中擦除 · X 切回加画'
    : tool === 'room' && shapeMode === 'circle' ? '从塔心向外拖出半径 · 松开建塔'
    : painting && shapeMode === 'brush' ? '按住拖动画笔 · 松开完成 · 一笔一次撤销'
    : (areaTool || isPathTool(tool)) && shapeMode === 'freehand' ? '按住拖动手绘 · 松开完成'
    : (tool === 'road' || tool === 'bridge') && !pointDraft ? '拖出直线，或点击起点逐点绘制'
    : areaTool && shapeMode === 'polygon' ? '逐点绘制 · 点击起点或 Enter 闭合'
    : tool === 'wall' && wallMode === 'chain' ? '逐点绘制连续墙 · Enter 完成' : toolHints[tool]
  const [selectedItems, setSelectedItems] = useState<HitResult2D[]>([])
  const [clipboard, setClipboard] = useState<WorkspaceClipboard | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextTarget | null>(null)
  const [onionSkinMode, setOnionSkinMode] = useState<OnionSkinMode>('off')
  const [eyedropperActive, setEyedropperActive] = useState(false)
  const [eyedropperHover, setEyedropperHover] = useState<{ clientX: number; clientY: number; label: string } | null>(null)
  const [newLayerName, setNewLayerName] = useState('')
  const [showSightlines, setShowSightlines] = useState(false)
  const [sightlineEditPropId, setSightlineEditPropId] = useState<Id | null>(null)
  const [templateItems, setTemplates] = useState<TemplateItemV2[]>()
  const templates = templateItems ?? []
  const [quarterTurns, setQuarterTurns] = useState<QuarterTurns>(0)
  const templateRevision = useRef(0)
  const templateInput = useRef<HTMLInputElement>(null)
  const [libraryItems, setLibraryItems] = useState<PersonalAssetItemV2[]>([])
  const libraryRevision = useRef(0)
  const [saveToLibrary, setSaveToLibrary] = useState(true)
  const libraryInput = useRef<HTMLInputElement>(null)
  const underlayInput = useRef<HTMLInputElement>(null)
  const heightmapInput = useRef<HTMLInputElement>(null)
  const [showGrid, setShowGrid] = useState(true)
  const [labelMode, setLabelMode] = useState<MapLabelMode>('auto')
  const [animateMap, setAnimateMap] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const effectiveProfile = useMemo<RenderProfilePreference>(() => orthoPlan
    ? { preset: planQuality === 'ortho-high' ? 'high' : 'balanced',
      overrides: { postFx: { dof: false }, ...(animateMap ? {} : { motion: 'off' }) } }
    : renderProfile, [orthoPlan, planQuality, renderProfile, animateMap])
  const threeQuality: ThreeQuality = effectiveProfile.preset === 'high' ? 'high' : 'balanced'
  const placed = useRef<{ before: WorldDocumentV2; after: WorldDocumentV2 } | null>(null)
  function markPlacement() {
    const after = store.getSnapshot()
    if (animateMap && after !== doc) placed.current = { before: doc, after }
  }
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setAnimateMap(!reduced.matches)
    reduced.addEventListener('change', change)
    return () => reduced.removeEventListener('change', change)
  }, [])
  const [showClearance, setShowClearance] = useState(false)
  const [roomMaterial, setRoomMaterial] = useState<MaterialCategory>('wood-floor')
  const [wallStyle, setWallStyle] = useState<WallStyleKind>('tavern-masonry')
  const [defaultVisibility, setDefaultVisibility] = useState<Visibility>('public')
  const [roomSite, setRoomSite] = useState<string>('')
  const [terrainMaterial, setTerrainMaterial] = useState<keyof typeof terrainMaterials>('ground-grass')
  const [localBrush, setLocalBrush] = useState(initialEnvironmentBrush)
  const [paintingLocal, setPaintingLocal] = useState(false)
  const [naturalBrush, setNaturalBrush] = useState<NaturalBrushConfig2D>(defaultNaturalBrush)
  const [sculpt, setSculpt] = useState(defaultSculpt)
  const [analysis, setAnalysis] = useState<TerrainAnalysis>('contours')
  const [dragSculpt, setDragSculpt] = useState(false)
  const dragTerrain = dragSculpt || sculpt.mode === 'slope' || sculpt.mode === 'cliff'
  const terrainReading = useRef<HTMLSpanElement>(null)
  const terrainHint = useRef<HTMLSpanElement>(null)
  const [gradeReport, setGradeReport] = useState<{ floor: FloorV2; areas: WorldDocumentV2['terrainAreas']; text: string }>()
  const [importingHeightmap, setImportingHeightmap] = useState(false)
  const [roadMaterial, setRoadMaterial] = useState<keyof typeof roadMaterials>('path-gravel')
  const [bridgeMaterial, setBridgeMaterial] = useState<keyof typeof pathMaterials>('bridge-timber')
  const [roadWidth, setRoadWidth] = useState<keyof typeof pathWidths>('1600')
  const [gradeNewRoad, setGradeNewRoad] = useState(false)
  const [roadShoulder, setRoadShoulder] = useState(1500)
  const [bridgeWidth, setBridgeWidth] = useState<keyof typeof pathWidths>('1600')
  const pathWidth = tool === 'bridge' ? bridgeWidth : roadWidth
  const [pathSettings, setPathSettings] = useState<InclinedPathSettings>({
    elevationMm: 0, widthMm: 1600, material: 'stone-floor', stepCount: 7, railing: true,
  })
  const [propGroup, setPropGroup] = useState<PropGroup>('all')
  const [propSearch, setPropSearch] = useState('')
  const [propPlace, setPropPlace] = useState<UnifiedAssetFilter['place']>('all')
  const [propTags, setPropTags] = useState<string[]>([])
  const [catalogPackOverride, setCatalogPackOverride] = useState('')
  const [propsViewMode, setPropsViewMode] = useState<'catalog' | 'unified'>('catalog')
  const [stamp, setStamp] = useState<PropCatalogItem>(PROP_CATALOG[0])
  const [armedAsset, setArmedAsset] = useState<UnifiedAssetEntry | null>(null)
  const [furniture, setFurniture] = useState<FurnitureSet | null>(null)
  const [tokenStamp, setTokenStamp] = useState<MapTokenPlacementV2 | null>(atlas?.returnToken?.placement ?? null)
  const tokenCatalogIds = useRef(new WeakMap<MapTokenPlacementV2, string>())
  const tokenRequest = useRef(0)
  const [catalogData, setCatalogData] = useState<UnifiedAssetCatalog>({ entries: [], packSummaries: [] })
  const catalogRevision = useRef(0)
  const [catalogActivated, setCatalogActivated] = useState(false)
  const [doorPreset, setDoorPreset] = useState<OpeningToolPreset>(() => defaultOpeningPreset('door'))
  const [windowPreset, setWindowPreset] = useState<OpeningToolPreset>(() => defaultOpeningPreset('window'))
  const [lightPreset, setLightPreset] = useState<LightToolPreset>(() => defaultLightPreset())
  const [unifiedImport, setUnifiedImport] = useState<{ open: boolean; defaultRoles?: AssetUsageRole[]; target?: ImportApplyTarget }>({ open: false })
  const [editingPersonalAsset, setEditingPersonalAsset] = useState<PersonalAssetItemV2 | null>(null)
  const collectionLockNotified = useRef(false)
  const [placementMode, setPlacementMode] = useState<PropPlacementMode3D>('auto')
  const [stampAngle, setStampAngle] = useState(0)
  const [propRandomConfig, setPropRandomConfig] = useState<PropPlacementRandomConfig>(DEFAULT_PROP_RANDOM_CONFIG)
  const hover3D = useRef<Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey'> | null>(null)
  const [corner, setCorner] = useState<PointMm | null>(null)
  const cornerSite = useRef<Id | null | undefined>(undefined)
  const cornerSupport = useRef<number | undefined>(undefined)
  const cornerCliff = useRef<Id | undefined>(undefined)
  const threePress = useRef<{ id: number; x: number; y: number } | null>(null)
  const pose = tokenStamp?.appearance.poses.find(pose => pose.id === tokenStamp.appearance.poseId)
  const [noteScope, setNoteScope] = useState<Visibility>('gm')
  const [noteText, setNoteText] = useState('')
  const [modal, setModal] = useState<'blueprint' | 'export' | 'shortcuts' | 'generator' | 'scenery' | 'district' | 'fill' | 'catalog' | 'ai' | 'grid' | 'expand' | 'underlay' | 'links' | 'asset' | 'pack-switch' | null>(null)
  const [pendingPackSwitch, setPendingPackSwitch] = useState<string | null>(null)
  const [packSwitchOptions, setPackSwitchOptions] = useState({ syncProps: true, syncBuildings: true, syncSurfaces: true })
  const [lastFill, setLastFill] = useState<FillSettings>()
  const [fillTargetId, setFillTargetId] = useState<Id>()
  const [catalogCenter, setCatalogCenter] = useState<PointMm>({ x: 0, y: 0 })
  const [incoming, setIncoming] = useState<{ file: File; kind: 'model' | 'image' } | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [packNotice, setPackNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [runtime, setRuntime] = useState<ThreeRuntime | null>(null)
  const [readyThree, setReadyThree] = useState<{ runtime: ThreeRuntime; pack: ThreeThemePack; scope: string }>()
  const [overview, setOverview] = useState<{ runtime: ThreeRuntime; view: WorldViewV2; scope: string }>()
  const extraPacksRef = useRef(new Map<string, ThreeThemePack>())
  const [packLoadKey, setPackLoadKey] = useState('')
  const [loadedExtraPacks, setLoadedExtraPacks] = useState<Map<string, ThreeThemePack>>(() => new Map())
  const warnedMissingPacks = useRef(new Set<string>())
  const [threeError, setThreeError] = useState<string | null>(null)
  const [threeAttempt, setThreeAttempt] = useState(0)
  const [warmScope, setWarmScope] = useState<string>()
  const warmTimer = useRef<number | undefined>(undefined)
  const [category, setCategory] = useState<Category>(() => categoryOf(tool))
  const [thumbnail, setThumbnail] = useState<{ key: string; url: string | null } | null>(null)
  const toolbar = useRef<HTMLElement>(null)
  const drawerBody = useRef<HTMLDivElement>(null)
  const [scrolledBodies] = useState(() => new WeakSet<HTMLDivElement>())
  const extendPath = useRef<Id | null>(null)
  const editor = useRef<SceneweaveCanvas2DEditor | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const threeHost = useRef<HTMLDivElement>(null)
  const sandTableLabels = useRef<HTMLCanvasElement>(null)
  const modelInput = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const drag = useRef<DragPreview | null>(null)
  const threeDrag = useRef<ThreeDragPreview | null>(null)
  const syncingSelection = useRef(false)
  const applied = useRef<{ runtime: ThreeRuntime; doc: WorldDocumentV2; view: WorldViewV2; composition: FloorCompositionV2; scene?: AudienceSceneV2;
    publicScene: ReturnType<typeof workspacePublicScene>; weathering: WeatheringLevel; packs: Map<string, ThreeThemePack>;
    hidden: LayerGroup[]; hideAirborne: boolean; registryRevision: number } | null>(null)
  const controlsId = useId()
  const entityLayerId = useId()
  const templateRotationId = useId()

  const drawingIncline = tool === 'stairs' || tool === 'ramp'
  const pathWidthMm = drawingIncline ? pathSettings.widthMm : Number(pathWidth)
  const isGM = audience === 'gm'
  useEffect(() => {
    const small = window.matchMedia('(max-width: 960px)')
    const adapt = () => {
      if (!small.matches) return
      if (leftOpen && drawerOpen) setDrawerOpen(false)
    }
    adapt()
    small.addEventListener('change', adapt)
    return () => small.removeEventListener('change', adapt)
  }, [leftOpen, drawerOpen])
  const popoverOpen = openMenu !== null
  const nav = useMapNavigation(viewMode, editor, runtime?.engine, !!modal || orthoPreview || unifiedImport.open || !!editingPersonalAsset || !!contextMenu || popoverOpen,
    isGM, index => chooseCategory(categories[index].id))
  const rotateKey = keyLabel(nav.bindings.rotate)
  const moveKeys = [nav.bindings.w, nav.bindings.a, nav.bindings.s, nav.bindings.d].map(keyLabel)
  const threePackId = isKnownStudioPackId(doc.packId) ? doc.packId : DEFAULT_CREATION_THEME
  const floors = useMemo(() => visibleAudienceFloors(doc, audience), [doc, audience])
  const activeFloor = floors.find(floor => floor.id === floorId) ?? floors[0] ?? emptyPlayerView(doc).floor
  // X-ray is a background context over the same active view. Re-entering
  // viewport preparation here would hide the active floor on every toggle.
  const preparePlan = viewMode !== '3d' && doc.relations?.spatialVersion === undefined
  const renderComposition = orthoPlan && floors.length > 1 ? 'world' : composition
  const projectionMode = renderComposition === 'world' ? 'world' : 'single'
  const runtimeScope = JSON.stringify([doc.id, projectionMode === 'world' ? null : activeFloor.id, audience, threePackId, sceneRevision, projectionMode])
  const activeThreePack = readyThree?.scope === runtimeScope && readyThree.runtime === runtime ? readyThree.pack : null
  const show3D = viewMode !== '2d'
  const overlay = orthoPlan && !!activeThreePack && !threeError
  const preparing = show3D && !activeThreePack && !threeError
  // Keep the interactive plan on screen for a 2D → 3D handoff. A direct
  // 3D open has no previous plan: avoid creating a second animated canvas.
  const initial3D = preparing && viewMode === '3d' && startIn3D && isGM && !fromPlan.current && !outgoing
  const projectionDocRef = useRef(doc)
  if (!sameExceptLook(projectionDocRef.current, doc)) projectionDocRef.current = doc
  const projectionDoc = projectionDocRef.current
  const activeLookStyle = previewLookStyle ?? doc.environment.lookStyle
  // A changed document, inspector, dialog or tool must use exact support
  // heights even if the user opens it during the first navigation frame.
  const deferGeometry = initial3D && openingDocument.deref() === doc && !hidden.length && !orthoPreview &&
    !previewLookStyle && !sceneRevision && !modal && !selectedItems.length && !drawerOpen &&
    !atlas?.arrival && !atlas?.returnToken && tool === 'select' && !spatialTool
  const navigation = useMemo(() => deferGeometry ? openingNavigation(projectionDoc) : undefined, [deferGeometry, projectionDoc])
  const baseProjectedFloor = useMemo(() => navigation?.project ?? workspaceProjection(projectionDoc, audience, projectionMode, hidden, false, preparePlan),
    [projectionDoc, audience, projectionMode, hidden, registryRevision, navigation, preparePlan])
  const projectedFloor = useMemo(() => workspaceProjectionWithLook(baseProjectedFloor), [baseProjectedFloor])
  const fullProjection = useMemo(() => projectedFloor(activeFloor.id, activeLookStyle), [projectedFloor, activeFloor.id, activeLookStyle])
  const roomCaves = fullProjection.view.excavations?.filter(c => c.floorId === activeFloor.id) ?? []
  const buildSpaceId = roomSite === 'surface' ? null : roomCaves.find(c => 'cave:' + c.id === roomSite)?.id
  const planSite = viewMode === '2d' ? buildSpaceId : undefined
  const floorProjection = useMemo(() => hideAirborne ? groundProjection(fullProjection) : fullProjection, [fullProjection, hideAirborne])
  const projection = useMemo(() => planConstructionSite(floorProjection, planSite), [floorProjection, planSite])
  const { authorized: authorizedView, plan: floorView, view, scene } = projection
  // No plan is mounted when changing audiences in a 3D-only viewport.
  // A masked player view keeps its opaque, fully filtered plan fallback.
  const directOpen = initial3D || preparing && switching3D === audience && viewMode === '3d' && !orthoPreview &&
    !fromPlan.current && !outgoing && (isGM || floors.length > 0 &&
      !(scene?.floors ?? [view]).some(v => v.privacyMasks.length || v.privacyVolumes?.length))
  const navigating = preparing && overview?.runtime === runtime && overview?.scope === runtimeScope &&
    overview.view === view && !orthoPreview
  const show2D = viewMode !== '3d' || (preparing && !directOpen && !navigating)
  const keepThree = needsThree || (warmScope === runtimeScope && !threeError)
  const anticipating = keepThree && !needsThree && !runtime
  const fading = outgoing?.scope === runtimeScope && animateMap && (!preparing || navigating) && !threeError &&
    viewMode !== 'split' && viewMode !== outgoing.pane ? outgoing.pane : undefined
  const ownsTerrain = activeFloor.terrainDomain !== 'none'
  const unavailableBrush = tool === 'terrain-sculpt' && !ownsTerrain
  const drawing3D = show3D && !orthoPreview && !!activeThreePack && isGM && (tool === 'prop' || (tool === 'terrain-sculpt' && ownsTerrain)
    || (shapeMode === 'rect' && (tool === 'room' || painting)) || (tool === 'room' && shapeMode === 'circle')
    || (viewMode === '3d' && tool === 'water' && !riverStroke))
  const gradeMessage = gradeReport?.floor === activeFloor && gradeReport.areas === doc.terrainAreas
    ? <p className="sw-muted" role="status">{gradeReport.text}</p> : null
  const sculptFloor = useMemo(() => {
    if (activeFloor.boundsMm.width && activeFloor.boundsMm.height) return activeFloor
    const boundsMm = reliefBounds(filterWorldForAudience(doc, 'player', activeFloor.id))
    return { ...activeFloor, boundsMm }
  }, [activeFloor, doc])
  const activeNature = activeFloor.nature?.enabled === false ? undefined : activeFloor.nature
  const editingNature = isGM && show2D && !modal && !!activeNature && tool === 'nature-brush'
  const editingLocal = isGM && show2D && !modal && paintingLocal && tab === 'scene' && tool === 'select'
  const canvasTool = editingLocal ? 'nature-brush' : !isGM || unavailableBrush || (tool === 'nature-brush' && !editingNature) ? 'select' : tool
  const checks = useMemo(() => placementChecks(doc, fullProjection.view, fullProjection.scene), [doc, fullProjection])
  const [inspection, setInspection] = useState<{ checks: typeof checks; issues: SupportDiagnostic[] }>()
  useEffect(() => {
    if (!checks || directOpen) return
    // Do not compete with the first plan's foreground and deferred tiles.
    // Commands still validate synchronously. A slow remote texture must not
    // indefinitely postpone the warning list.
    let frame = 0
    const timer = window.setTimeout(() => {
      let steps: ReturnType<typeof checks.diagnostics> | undefined
      const limit = performance.now() + 1000
      const inspect = () => {
        if ((canvas.current?.hasAttribute('data-refining') || editor.current?.hasActiveGesture()) && performance.now() < limit) {
          frame = requestAnimationFrame(inspect)
          return
        }
        steps ??= checks.diagnostics()
        const deadline = performance.now() + 4
        let result = steps.next()
        while (!result.done && performance.now() < deadline) result = steps.next()
        if (result.done) setInspection(result.value.length ? { checks, issues: result.value } : undefined)
        else frame = requestAnimationFrame(inspect)
      }
      inspect()
    }, 80)
    return () => { window.clearTimeout(timer); cancelAnimationFrame(frame) }
  }, [checks, directOpen])
  const supportIssues = useMemo(() => checks && inspection?.checks === checks
    ? inspection.issues.filter(issue => issue.floorId === activeFloor.id) : [], [checks, inspection, activeFloor.id])
  const supportWarnings = useMemo(() => supportIssues.map(issue => issue.id), [supportIssues])
  const spatialViewport = !navigation && keepThree && !!scene && hasPublicPortalSource(projectionDoc)
  const publicScene = useMemo(() => workspacePublicScene(projectionDoc, audience, spatialViewport, hidden),
    [projectionDoc, audience, spatialViewport, hidden, registryRevision])
  const siteDatum = (site?: Id | null) => roomCaves.find(c => c.id === site)?.bottomElevationMm ?? activeFloor.elevationMm
  const [gesturePreview, setGesturePreview] = useState<WorldDocumentV2>()
  const [roomPreview, setRoomPreview] = useState<WorldDocumentV2>()
  const outlining = !!roomPreview && isGM && tool === 'select' && !modal && show3D && !!activeThreePack
  const districtEdit = useDistrictEdit(store, doc, activeFloor, isGM && tool === 'select' && !modal, atlas?.links, apply)
  const previewDocument = isGM && tool === 'select' && !modal
    ? districtEdit.preview?.doc ?? gesturePreview ?? doc : doc
  // The plan can draw the draft directly. Keep the sandbox on its committed
  // scene while its handle overlay projects just the rooms being manipulated.
  const planDocument = outlining && show2D ? roomPreview : previewDocument
  const preview = useMemo(() => {
    if (planDocument === doc) return projection
    const next = projectWorkspace(withPreviewLook(planDocument, previewLookStyle), 'gm', activeFloor.id, projectionMode, hidden, false, preparePlan)
    return planConstructionSite(hideAirborne ? groundProjection(next) : next, planSite)
  }, [planDocument, doc, previewLookStyle, projection, activeFloor.id, projectionMode, hidden, hideAirborne, preparePlan, planSite])
  const { plan: previewFloor, scene: planScene } = useMemo(() => viewMode === 'split'
    ? planConstructionSite(!showAirborne && isGM ? groundProjection(preview) : preview, buildSpaceId) : preview,
  [preview, showAirborne, isGM, viewMode, buildSpaceId])
  const { view: previewView, scene: previewScene } = previewDocument === doc ? projection : preview
  const planSlice = useMemo(() => show2D && planScene && hasPlanElevation(planScene)
    ? resolvePlanViewSlice(planScene, activeFloor.id, planConfig, { spaceId: buildSpaceId, editorAids: !cleanView })
    : undefined, [show2D, planScene, activeFloor.id, planConfig, buildSpaceId, cleanView])
  const usingPlan = viewMode === '2d' || viewMode === 'split' && nav.activeViewport === '2d'
  const observingPlan = usingPlan && planSlice?.readOnly
  const draftSource = previewDocument === doc ? undefined : planDocument
  const spatialDraft = keepThree && !!previewScene && hasPublicPortalSource(planDocument)
  const previewPublicScene = useMemo(() => draftSource ? workspacePublicScene(draftSource, audience, spatialDraft, hidden) : publicScene,
    [draftSource, audience, spatialDraft, hidden, publicScene, registryRevision])
  const relationsEnabled = Boolean(doc.relations?.enabled)
  const derivedByEntityId = authorizedView.derivedRelations?.byEntityId
  const effectiveWeathering = resolveWeathering(view.environment, view.packId)
  const currentMood = resolveMood(doc.environment, doc.packId)
  const catalogPackId = catalogPackOverride || (isKnownStudioPackId(doc.packId) ? doc.packId : DEFAULT_CREATION_THEME)
  const followPackChoice = { '': `跟随地图主题（${packLabel(doc.packId)}）` }
  const packChoices = { ...followPackChoice, ...CREATION_THEME_LABELS }
  const choicesForPack = (packId?: string) => ({ ...followPackChoice, ...creationThemeChoices(packId) })
  const missingViewPacks = useMemo(() => collectViewPackIds([view]).filter(id => !isKnownStudioPackId(id)), [view])
  const missingViewPackNotice = missingViewPacks.length
    ? `当前地图含有无法加载的主题（${missingViewPacks.join('、')}）。受影响对象暂用可用主题显示，保存时保留原主题。`
    : null
  const stackedViews = useMemo<StackedFloorView3D[]>(() => {
    if (!keepThree || !stackFloors) return []
    if (!scene) {
      const views = getStackedFloorViews(withPreviewLook(doc, previewLookStyle), audience, activeFloor, true, hidden)
      return hideAirborne ? views.map(v => ({ ...v, view: groundOnly(v.view) })) : views
    }
    return scene.floors.filter(v => v.floor.id !== activeFloor.id).sort((a, b) => a.floor.index - b.floor.index)
      .map(v => ({ view: v, relative: v.floor.index < activeFloor.index ? 'below' : 'above' }))
  }, [keepThree, stackFloors, scene, doc, previewLookStyle, audience, activeFloor, hidden, hideAirborne])
  const neededPackIdsKey = useMemo(() => JSON.stringify(keepThree
    ? collectViewPackIds(renderComposition === 'world' && scene ? scene.floors : [view, ...stackedViews.map(s => s.view)])
      .filter(id => id !== threePackId).sort() : []), [keepThree, renderComposition, scene, view, stackedViews, threePackId])
  const neededPackIds = useMemo(() => JSON.parse(neededPackIdsKey) as string[], [neededPackIdsKey])
  const waitingForPacks = renderComposition === 'world' && neededPackIds.length > 0 && packLoadKey !== neededPackIdsKey
  const extraPacks = useMemo(() => new Map(neededPackIds.flatMap(id => {
    const pack = loadedExtraPacks.get(id)
    return pack ? [[id, pack] as const] : []
  })), [loadedExtraPacks, neededPackIds])
  useEffect(() => {
    setStamp(current => current.moduleKind ? current : getPropCatalogItem(current.category, catalogPackId) ?? current)
  }, [catalogPackId])
  const effects = useMemo(() => sceneEffects(view), [view])
  const planRoofs = useMemo(() => planSlice ? hasPlanRoofs(view, planSlice) : effects.planRoofs,
    [view, planSlice, effects.planRoofs])
  const clock = useMemo(() => mapClock(view.environment), [view.environment])
  const roofMode = roofChoice ?? (effects.exterior ? 'exterior' : 'cutaway')
  const showSandTableLabels = show3D && !orthoPreview && !!activeThreePack && !threeError && !stackFloors && labelMode !== 'none'
    && (view.rooms.some(room => room.mapLabel || room.address) || view.paths.some(path => path.mapLabel)
      || view.terrainAreas.some(area => area.mapLabel))
  useLayoutEffect(() => {
    if (!runtime || !showSandTableLabels) return
    runtime.engine.setMapLabelCanvas(sandTableLabels.current, labelMode)
    return () => runtime.engine.setMapLabelCanvas(null, 'none')
  }, [runtime, showSandTableLabels, labelMode, audience, activeFloor.id])
  const canFrameWater = effects.hasWater && !stackFloors
  const cameraOptions: Partial<Record<CameraPreset, string>> = {
    ...cameras, ...(effects.hasGrass && { street: '地表近景' }), ...(canFrameWater && { waterside: '水岸近景' }),
  }
  const camera = cameraChoice && Object.hasOwn(cameraOptions, cameraChoice) ? cameraChoice
    : stackFloors || effects.hasStreetFrontage ? 'overview'
      : effects.hasCrossing ? 'waterside' : effects.hasGrass ? 'street' : 'overview'
  const layers = useMemo(() => (doc.layers ?? []).toSorted((a, b) => a.order - b.order), [doc.layers])
  const selectionView = usingPlan && viewMode === 'split' && buildSpaceId !== undefined ? previewFloor : view
  const visibleSelection = useMemo(() => selectedItems.filter(item => selectedInView(selectionView, item)), [selectionView, selectedItems])
  const coveredSelection = useMemo(() => planSelectionCovered(planSlice, view, visibleSelection), [planSlice, view, visibleSelection])
  const groupRooms = visibleSelection.filter(item => item.kind === 'room').map(item => item.id)
  const buildingGroup = groupRooms.length > 0 && visibleSelection.length > 1
  // A command on furniture alone must never alter part of a building selection.
  const movable = buildingGroup ? [] : visibleSelection.filter(isMovable)
  const copiedBatch = clipboard?.kind === 'batch' ? clipboard.items.filter(item => selectedInView(view, item)) : []
  const copiedRoom = clipboard?.kind === 'room' ? view.rooms.find(room => room.id === clipboard.roomId) : undefined
  const canPasteClipboard = copiedBatch.length > 0 || !!copiedRoom
  const sortedFloors = useMemo(() => [...floors].sort((a, b) => a.index - b.index), [floors])
  const activeFloorOrder = sortedFloors.findIndex(floor => floor.id === activeFloor.id)
  const belowFloor = activeFloorOrder > 0 ? sortedFloors[activeFloorOrder - 1] : undefined
  const aboveFloor = activeFloorOrder >= 0 && activeFloorOrder < sortedFloors.length - 1 ? sortedFloors[activeFloorOrder + 1] : undefined
  const effectiveOnionSkinMode: OnionSkinMode = onionSkinMode === 'below' && belowFloor ? 'below'
    : onionSkinMode === 'above' && aboveFloor ? 'above' : 'off'
  const onionSkinFloor = effectiveOnionSkinMode === 'below' ? belowFloor : effectiveOnionSkinMode === 'above' ? aboveFloor : undefined
  const onionSkinConfig = useMemo<OnionSkinConfig2D | null>(() => {
    if (!isGM || !show2D || !onionSkinFloor || effectiveOnionSkinMode === 'off') return null
    return {
      view: filterWorldForAudience(doc, audience, onionSkinFloor.id),
      label: floorCodeLabel(onionSkinFloor.index),
      direction: effectiveOnionSkinMode,
    }
  }, [isGM, show2D, onionSkinFloor, effectiveOnionSkinMode, doc, audience])
  const hit = visibleSelection.length === 1 ? visibleSelection[0] : null
  const selectedRoom = hit?.kind === 'room' ? view.rooms.find(room => room.id === hit.id) : undefined
  const selectedWall = hit?.kind === 'wall' || hit?.kind === 'opening'
    ? view.walls.find(wall => wall.id === (hit.kind === 'opening' ? hit.wallId : hit.id)) : undefined
  const selectedOpening = hit?.kind === 'opening' ? selectedWall?.openings.find(opening => opening.id === hit.id) : undefined
  const selectedPath = hit?.kind === 'path' ? view.paths.find(path => path.id === hit.id) : undefined
  const selectedArea = hit?.kind === 'terrainArea' ? view.terrainAreas.find(area => area.id === hit.id) : undefined
  const selectedDistrict = isGM && selectedArea?.kind === 'ground'
    ? doc.districts?.find(district => district.areaId === selectedArea.id) : undefined
  const workspaceIntent: WorkspaceIntent = category === 'select' && selectedDistrict
    ? { kind: 'editDistrict', areaId: selectedDistrict.areaId } : toolIntent
  const floatingFloor = activeFloor.terrainDomain === 'patches'
  const boundGround = drawingDistrict && floatingFloor && selectedArea?.kind === 'ground' && selectedArea.id === bindGroundId
    ? selectedArea : undefined
  const draftVisibility = boundGround?.visibility ?? roomCaves.find(cave => cave.id === buildSpaceId)?.visibility ?? 'public'
  const resolvedWaterForm = useMemo(() => {
    if (!isGM) return
    if (drawingDistrict) {
      if (districtSettings.kind !== 'water' || (districtSettings.waterForm ?? 'auto') !== 'auto') return
      const points = boundGround?.polygonMm ?? (pointDraft?.canFinish && editor.current?.getDraftSnapshot()?.pointsMm)
      if (points) return districtWaterForm(doc, activeFloor.id, draftVisibility, [...points], boundGround && selectedDistrict)
    } else if (selectedDistrict?.kind === 'water' && selectedArea && (selectedDistrict.waterForm ?? 'auto') === 'auto') {
      return districtWaterForm(doc, activeFloor.id, selectedArea.visibility, selectedArea.polygonMm, selectedDistrict)
    }
  }, [isGM, drawingDistrict, districtSettings.kind, districtSettings.waterForm, pointDraft, activeFloor.id, doc,
    draftVisibility, boundGround, selectedDistrict, selectedArea])
  const districtRoads = drawingDistrict ? view.paths.filter(path => path.kind === 'road' && !isLayerLocked(doc, path.layerId)
    && (boundGround?.visibility === 'gm' || path.visibility === 'public')) : []
  const districtRoadId = districtRoads.find(road => road.id === districtSettings.roadId)?.id
  const selectedFluid = selectedArea?.kind === 'water' ? selectedArea : undefined
  const scenerySource = selectedPath?.kind === 'road' ? selectedPath : selectedArea?.kind === 'ground' ? selectedArea : undefined
  const selectedProp = hit?.kind === 'prop' ? view.props.find(prop => prop.id === hit.id) : undefined
  const slotContext = { view, selectedProp, store, setNaturalSeason }
  const selectedLight = hit?.kind === 'light' ? view.lights.find(light => light.id === hit.id) : undefined
  const selectedNote = hit?.kind === 'note' ? view.notes.find(note => note.id === hit.id) : undefined
  const selectedDecal = hit?.kind === 'decal' ? view.decals?.find(item => item.id === hit.id) : undefined
  const nextPinNumber = useMemo(() => nextEncounterPinNumber(doc, activeFloor.id), [doc, activeFloor.id])
  const layerOwner = selectedRoom ?? selectedWall ?? selectedArea ?? selectedPath ?? selectedProp ?? selectedDecal ?? selectedLight ?? selectedNote
  const editingLayer = isGM && assemblyFocus ? layers.find(layer => layer.id === assemblyFocus.layerId && layer.assemblyId === assemblyFocus.assemblyId) : undefined
  const activeLayerId = editingLayer?.id
  const practicing = isGM && practiceFloor === activeFloor.id && !editingLayer
  const groupLocked = (key: LayerGroup) => hidden.includes(key) || lockedGroups.includes(key)
  const housesLocked = !!editingLayer?.locked || groupLocked('rooms') || groupLocked('walls')
  function isGroupLocked(item: HitResult2D) {
    if (groupLocked(hitGroup[item.kind])) return true
    if (item.kind !== 'privacyMask') return false
    const sourceId = item.id.replace(/:\d+$/, '')
    return isLayerLocked(doc, doc.privacyMasks.find(mask => mask.id === sourceId)?.layerId)
  }
  // User layers keep their existing mixed-batch rules. A category lock applies to the entire attempted operation.
  const selectedLocked = visibleSelection.some(isGroupLocked) || isLayerLocked(doc, layerOwner?.layerId)
  const selectedLockReason = hit && groupLocked(hitGroup[hit.kind])
    ? `「${groups[hitGroup[hit.kind]]}」分类已锁定，仅可查看`
    : '所属图层已锁定，无法编辑'
  useLayoutEffect(() => store.bindCollectionLocks([...lockedGroups, ...hidden], key => {
    collectionLockNotified.current = true
    notifyToast(`「${groups[key]}」分类已${hidden.includes(key) ? '隐藏' : '锁定'}，请先在「图层」中${hidden.includes(key) ? '显示' : '解锁'}后再编辑。`, { tone: 'warning' })
  }), [store, lockedGroups, hidden])
  const shouldLoadUnifiedCatalog = catalogActivated
    || category === 'items'
    || tool === 'prop' || tool === 'prop-scatter' || tool === 'door' || tool === 'window'
    || tool === 'wall' || tool === 'room' || tool === 'terrain' || isPathTool(tool)
    || visibleSelection.length > 0
    || unifiedImport.open
  useEffect(() => {
    if (!shouldLoadUnifiedCatalog) return
    if (!catalogActivated) {
      setCatalogActivated(true)
      return
    }
    const rev = ++catalogRevision.current
    void loadUnifiedAssetCatalog(libraryItems, catalogPackId).then(next => {
      if (rev === catalogRevision.current) setCatalogData(next)
    }).catch(() => {})
  }, [shouldLoadUnifiedCatalog, catalogActivated, libraryItems, catalogPackId])
  const canEditFluid = isGM && show2D && !modal && !unifiedImport.open && !editingPersonalAsset
    && tool === 'select' && !selectedLocked && !!selectedFluid
  const editingFluid = canEditFluid && fluidEdit?.areaId === selectedFluid.id ? fluidEdit.mode : undefined
  const pendingFluid = canEditFluid && fluidDraft?.areaId === selectedFluid.id ? fluidDraft.patch : undefined
  useLayoutEffect(() => {
    if (isGM && assemblyFocus && !editingLayer) setAssemblyFocus(null)
  }, [isGM, assemblyFocus, editingLayer])
  useLayoutEffect(() => {
    if (!editingFluid && fluidEdit) setFluidEdit(undefined)
    if (fluidDraft && !pendingFluid) setFluidDraft(undefined)
  }, [editingFluid, fluidEdit, fluidDraft, pendingFluid])
  function buildCatalogProp(item: PropCatalogItem) {
    return { ...catalogProp(item), name: item.moduleKind ? item.label : getPackPropLabel(catalogPackId, item.category), nameOrigin: 'catalog' as const,
      ...(catalogPackId !== doc.packId ? { packId: catalogPackId } : {}) }
  }
  const personalStamp = armedAsset?.source === 'personal'
    ? libraryItems.find(item => item.id === armedAsset.personalItemId) : undefined
  const singleProp = tool === 'prop' && !furniture && !tokenStamp && !armedAsset?.tokenFootprint && !personalStamp?.tokenFootprint
  const variantPresets = singleProp && !armedAsset ? listPropVariantPresets(stamp.category, catalogPackId) : []
  const propSample = useMemo<Pick<PropV2, 'rotationDeg' | 'scale' | 'modelSeed' | 'modelVariant'>>(() => {
    if (!singleProp) return { rotationDeg: stampAngle }
    const sample = computePropPlacementSample(stampAngle, propRandomConfig)
    // Keep an explicitly chosen asset or model variant intact.
    return armedAsset ? { rotationDeg: sample.rotationDeg, scale: sample.scale } : sample
  }, [singleProp, stampAngle, propRandomConfig, armedAsset])
  const placementSize = armedAsset?.sizeMm ?? personalStamp?.sizeMm ?? pose?.sizeMm ?? stamp.defaultSizeMm
  const placementScale = propSample.scale ?? 1
  const previewSize = placementScale === 1 ? placementSize : {
    width: Math.round(placementSize.width * placementScale),
    depth: Math.round(placementSize.depth * placementScale),
    height: Math.round(placementSize.height * placementScale),
  }
  const scatterStamps = useMemo(() => scatterPreset === 'current' ? [buildCatalogProp(stamp)]
    : scatterCategories[scatterPreset].map(category => buildCatalogProp(getPropCatalogItem(category, catalogPackId)!)),
  [scatterPreset, stamp, catalogPackId, doc.packId])
  const scatter = useMemo<PropScatterConfig2D>(() => ({ radiusMm: scatterRadiusMm, spacingMm: scatterSpacingMm,
    randomRotation: scatterRandomRotation, variantCount: scatterStamps.length, previewStamps: scatterStamps,
  }), [scatterRadiusMm, scatterSpacingMm, scatterRandomRotation, scatterStamps])
  const editingSightlines = isGM && show2D && tab === 'inspect' && tool === 'select' && !selectedLocked
    && sightlineEditPropId !== null && sightlineEditPropId === selectedProp?.id
  const building = view.buildings.find(item => item.id === (selectedRoom?.buildingId ?? selectedWall?.buildingId))
  const [focusedDetail, setFocusedDetail] = useState<BuildingFocus>()
  const buildingFocus = useMemo<BuildingFocus | undefined>(() => selectedRoom && isGM
    ? focusedDetail?.roomId === selectedRoom.id ? focusedDetail : { roomId: selectedRoom.id, mode: 'shape' }
    : undefined, [selectedRoom, focusedDetail, isGM])
  const buildingLayout = useMemo(() => selectedRoom && building && isGM
    ? layoutBuildingDetails(view, selectedRoom, building) : undefined, [selectedRoom, building, view, isGM])
  const clearance = useMemo(() => showClearance ? computeClearanceWarnings(view) : [], [view, showClearance])
  const furnitureEntries = useMemo(() => furnitureSets.map(furnitureCatalogEntry), [])
  const showSets = tool !== 'prop-scatter' && (propGroup === 'all' || propGroup === 'interior')
  const showPropCatalog = (tool === 'prop' || tool === 'prop-scatter') && propsViewMode === 'catalog'
  const propCatalogEntries = useMemo(() => showPropCatalog ? [
    ...(showSets ? furnitureEntries : []),
    ...[...PROP_CATALOG, ...PROP_MODULE_PRESETS].map(item => propFacetEntry(item, catalogPackId))
      .filter(entry => propGroup === 'all' || propItemForEntry(entry)?.group === propGroup),
  ] : [], [showPropCatalog, propGroup, furnitureEntries, showSets, catalogPackId])
  const placementCatalogId = tokenStamp ? tokenCatalogIds.current.get(tokenStamp)
    : furniture ? furnitureEntries[furnitureSets.indexOf(furniture)]?.id
      : armedAsset?.id ?? propAssetCatalogId(propCatalogKey(stamp))
  const catalog = useMemo(() => {
    const matching = filterUnifiedAssets(propCatalogEntries, {
      query: propSearch.replace(/[_-]+/g, ' '), place: propPlace, tags: propTags,
      favoritesOnly: libraryFilter === 'stars', favoriteIds: assetFavorites,
      recentIds: libraryFilter === 'recent' ? assetRecentIds : undefined,
    })
    return {
      sets: matching.flatMap(entry => entry.furnitureSetIndex === undefined ? [] : [furnitureSets[entry.furnitureSetIndex]]),
      items: matching.flatMap(entry => propItemForEntry(entry) ?? []),
    }
  }, [propSearch, libraryFilter, assetFavorites, assetRecentIds, propCatalogEntries, propPlace, propTags])
  const thumbKey = selectedProp ? JSON.stringify([selectedProp.packId ?? view.packId, effectiveWeathering, selectedProp.id, selectedProp.category, selectedProp.sizeMm,
    selectedProp.volumeKind, selectedProp.textureAssetId, selectedProp.sideTextureAssetId, selectedProp.modelAssetId, selectedProp.tint, selectedProp.modelSeed,
    selectedProp.moduleKind, selectedProp.mount, selectedProp.pinnedMount, selectedProp.joint, selectedProp.growth]) : ''
  const currentScope = useRef<{ gm: boolean; floor: Id; show3D: boolean } | null>(null)

  function apply<T>(action: () => T, animateChanges = true): T | null {
    if (observingPlan) {
      notifyToast('当前建造空间不可见。恢复自动高度后即可编辑。', { tone: 'info' })
      return null
    }
    setEditError(null)
    collectionLockNotified.current = false
    try {
      const result = action()
      if (result === false || result === null) {
        if (!collectionLockNotified.current) {
          const reason = store.getLastError()
          notifyToast(reason ?? '无法应用此操作，请检查所选对象或绘制位置。', { tone: 'warning' })
        }
        return result
      }
      const after = store.getSnapshot()
      if (animateChanges && animateMap && after !== doc && isGM && !modal
        && after.packId === doc.packId && after.environment.artStyle2D === doc.environment.artStyle2D
        && (after.props.length !== doc.props.length || after.rooms.length !== doc.rooms.length
          || after.paths.length !== doc.paths.length || after.terrainAreas.length !== doc.terrainAreas.length
          || after.escarpments?.length !== doc.escarpments?.length
          || (after.props !== doc.props && after.props.some((p, i) => p.id !== doc.props[i]?.id
            || p.category !== doc.props[i]?.category || p.modelSeed !== doc.props[i]?.modelSeed
            || p.textureAssetId !== doc.props[i]?.textureAssetId || p.modelAssetId !== doc.props[i]?.modelAssetId)))) markPlacement()
      clearToasts()
      return result
    } catch (error) {
      notifyToast(detail(error), { tone: 'warning' })
      return null
    }
  }

  function requestPackSwitch(packId: string) {
    if (packId === doc.packId || !isCreationThemeId(packId)) return
    const ground = doc.terrainAreas[0]
    const floor = ground && doc.floors.find(item => item.id === ground.floorId)
    const bounds = floor?.boundsMm
    const defaultGround = !ground || (ground.id === 'base-ground' && ground.kind === 'ground' && !ground.packId
      && !ground.textureAssetId && !ground.fluid && !ground.fluidContact && !ground.townSurface && !ground.layerId
      && ground.visibility === 'public' && ground.priority === 0 && ground.elevationMm === 0
      && ['ground-grass', 'wood-floor', 'basalt-floor'].includes(ground.material) && bounds
      && sameJsonValue(ground.polygonMm, [
        { x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y },
        { x: bounds.x + bounds.width, y: bounds.y + bounds.height }, { x: bounds.x, y: bounds.y + bounds.height },
      ]))
    const hasContent = [doc.rooms, doc.walls, doc.props, doc.paths, doc.lights, doc.notes, doc.privacyMasks].some(items => items.length > 0)
      || doc.terrainAreas.length > 1 || !defaultGround
    if (!hasContent) {
      if (apply(() => store.switchPack(packId)) === false) setEditError('存在锁定图层实体，已取消本次主题切换。')
      return
    }
    setPackSwitchOptions({ syncProps: true, syncBuildings: true, syncSurfaces: true })
    setPendingPackSwitch(packId)
    setModal('pack-switch')
  }

  function applyMapStylePreset(presetId: FlagshipMapStyleId) {
    const preset = getMapStylePreset(presetId)
    const samePack = doc.packId === preset.packId
    const sameStyle = doc.environment.artStyle2D === preset.artStyle2D
    if (samePack && sameStyle) return
    if (samePack) {
      apply(() => store.setEnvironment({ artStyle2D: preset.artStyle2D }))
      return
    }
    if (sameStyle) {
      if (apply(() => store.switchPack(preset.packId, { syncProps: true, syncBuildings: true, syncSurfaces: true })) === false) {
        setEditError('存在锁定图层实体，已取消本次风格切换。')
      }
      return
    }
    const preview = store.previewCommand(draft =>
      draft.switchPack(preset.packId, { syncProps: true, syncBuildings: true, syncSurfaces: true })
      && draft.setEnvironment({ artStyle2D: preset.artStyle2D }),
    )
    if ('error' in preview) {
      setEditError(preview.error || '存在锁定图层实体，已取消本次风格切换。')
      return
    }
    if (apply(() => store.replaceDocument(preview.doc)) === false) {
      setEditError('存在锁定图层实体，已取消本次风格切换。')
    }
  }

  function toggleNaturalSurface(enabled: boolean) {
    if (!isGM || modal) return
    const current = store.getSnapshot()
    const nature = current.floors.find(floor => floor.id === activeFloor.id)?.nature
    if (nature) {
      if ((nature.enabled !== false) !== enabled) apply(() => store.setFloorNature(activeFloor.id, { ...nature, enabled }))
      if (!enabled && tool === 'nature-brush') chooseTool('terrain')
      return
    }
    if (!enabled) return
    const season = (current.extensions?.['atmosphere-plus'] as { season?: unknown } | undefined)?.season
    const validSeason = season === 'spring' || season === 'summer' || season === 'autumn' || season === 'winter'
    apply(() => store.setFloorNature(activeFloor.id,
      createNaturalSurface('meadow', validSeason && enabledPlugins.some(plugin => plugin.id === 'atmosphere-plus') ? season : undefined)))
  }

  function editNaturalSurface(update: (nature: NaturalSurfaceV2) => NaturalSurfaceV2): boolean {
    if (!isGM || modal) return false
    const nature = store.getSnapshot().floors.find(floor => floor.id === activeFloor.id)?.nature
    if (!nature || nature.enabled === false) return false
    const next = update(nature)
    return !sameJsonValue(next, nature) && apply(() => store.setFloorNature(activeFloor.id, next)) === true
  }

  function setNaturalSeason(season: NaturalSeasonV2): boolean {
    return editNaturalSurface(nature => setNaturalSurfacePreset(nature, nature.biome, season))
  }

  function generateNaturalRelief(amplitudeMm: number, scaleMm: number) {
    if (!isGM || modal || !activeNature) return
    const current = store.getSnapshot()
    const naturalView = filterWorldForAudience(current, 'player', activeFloor.id)
    const heightfield = createNaturalRelief(naturalView, amplitudeMm, scaleMm)
    if (sameJsonValue(heightfield, current.floors.find(floor => floor.id === activeFloor.id)?.heightfield)) {
      notifyToast('当前地形起伏已与所选参数一致，无需更新。', { tone: 'info' })
      return
    }
    apply(() => store.setFloorHeightfield(activeFloor.id, heightfield, { replaceLandforms: true }))
  }

  const [landformId, setLandformId] = useState<string>()
  const [landformPreview, setLandformPreview] = useState<TerrainHandlePreview>()
  function commitLandform(edit: TerrainLandformEditV2) {
    const id = apply(() => store.commitTerrainLandform(activeFloor.id, edit))
    if (id) setLandformId(id)
  }
  function commitHeightfield(heightfield: TerrainHeightfieldV2, landform?: TerrainLandformStampV2) {
    if (!isGM || modal || tool !== 'terrain-sculpt') return
    if (landform) commitLandform({ heightfield, landform })
    else apply(() => store.setFloorHeightfield(activeFloor.id, heightfield))
  }

  function applyTerrainOperation(operation: TerrainOperation) {
    if (!isGM || modal) return
    setGradeReport(undefined)
    apply(() => {
      const current = store.getSnapshot()
      const publicView = filterWorldForAudience(current, 'player', activeFloor.id)
      let text: string
      if (operation.kind === 'sea') {
        const areas = floodLowlands(publicView, operation.levelMm, operation.depthMm, operation.bankWidthMm)
        if (!areas.length) throw new Error('此水位以下没有可注水的公开地面。请检查已有水域和遮罩，或先挖出低地。')
        if (!store.addWaterAreas(areas)) throw new Error('无法创建水域。请调整水位并检查岸线。')
        text = `已生成 ${areas.length} 片可编辑水域。`
      } else {
        const target = (operation.kind === 'road' ? view.paths : operation.kind === 'room' ? view.rooms : view.terrainAreas)
          .find(item => item.id === operation.id)
        if (!target || isLayerLocked(current, target.layerId)) throw new Error('请选择可见且未锁定的整地对象。')
        const result = gradeTerrain(publicView, operation)
        if (operation.kind === 'water') {
          const water = publicView.terrainAreas.find(a => a.kind === 'water' && a.id === operation.id)!
          const level = getFluidSurfaceElevationMm(publicView, water)
          if (!store.excavateWaterBed(water.id, level, resolveFluidSettings(water).depthMm, result.heightfield)) {
            throw new Error('河床已达到当前深度。')
          }
        } else {
          if (!result.heightfield) throw new Error('当前地面已符合标高，或整地范围小于采样间距。')
          if (!store.setFloorHeightfield(activeFloor.id, result.heightfield)) return false
        }
        text = `估算挖方 ${result.cutM3.toFixed(1)} m³ · 填方 ${result.fillM3.toFixed(1)} m³`
      }
      const next = store.getSnapshot()
      setGradeReport({ floor: next.floors.find(f => f.id === activeFloor.id)!, areas: next.terrainAreas, text })
    })
  }

  function readTerrain(value?: TerrainReading) {
    const reading = value ? `标高 ${(value.heightMm / 1000).toFixed(2)} m · 坡度 ${value.slope.toFixed(1)}°` : ''
    const label = reading || '移入地面查看标高和坡度'
    if (terrainReading.current && terrainReading.current.textContent !== label) terrainReading.current.textContent = label
    if (terrainHint.current && terrainHint.current.textContent !== reading) terrainHint.current.textContent = reading
  }

  function districtSelection(hit: HitResult2D): HitResult2D {
    if (!isGM || tool !== 'select' || hit.kind !== 'terrainArea') return hit
    return districtTerrainOwner(hit.id, 'terrain') ?? hit
  }

  function districtTerrainOwner(id: Id, kind: 'terrain' | 'escarpment'): HitResult2D | undefined {
    const district = doc.districts?.find(item => item.floorId === activeFloor.id &&
      item.members.some(member => member.kind === kind && member.entityId === id))
    if (district && view.terrainAreas.some(area => area.id === district.areaId)) {
      return { kind: 'terrainArea', id: district.areaId }
    }
  }

  function selectEscarpment(id: Id) {
    const owner = districtTerrainOwner(id, 'escarpment')
    if (owner) selectHit(owner)
    else openSpatialTool('escarpment', id)
  }

  function selectHit(next: HitResult2D | null, activeTool = tool) {
    const selection = next && districtSelection(next)
    setSelectedItems(selection ? [selection] : [])
    inspectHit(selection, activeTool)
  }

  function inspectHit(next: HitResult2D | null, activeTool = tool) {
    if (!isGM) return
    setDrawerPage('selection')
    if (next && activeTool === 'select' && category === 'districts' && !drawingDistrict) {
      setCategory('select')
      setWorkspaceIntent({ kind: 'select' })
    }
    if (layout === 'canvas') {
      if (next && activeTool === 'select' && !practicing && !leftPinnedByUser && window.innerWidth <= 960) setLeftOpen(false)
      return
    }
    if (window.innerWidth <= 960 && (practicing || (activeTool !== 'select' && activeTool !== 'prop'))) return
    if (window.innerWidth <= 960 && activeTool === 'prop' && (continuous || tokenStamp)) return
    if (next || window.innerWidth <= 960) setDrawerOpen(!!next)
    if (next && window.innerWidth <= 960) setLeftOpen(false)
  }

  function selectNew(kind: Exclude<HitResult2D['kind'], 'opening'>, id: Id | null) {
    if (!id) return
    selectHit({ kind, id })
    if (kind === 'prop' && tool === 'prop' && !tokenStamp && !furniture && !continuous) {
      chooseTool('select')
      if (window.innerWidth <= 960 && !practicing) {
        setDrawerOpen(layout === 'professional')
        if (layout !== 'canvas' || !leftPinnedByUser) setLeftOpen(false)
      }
    }
  }

  function selectPlacedProp(id: Id | null, catalogId = placementCatalogId) {
    if (id && singleProp) setPropRandomConfig(advancePropPlacementStep)
    if (id && catalogId) recordAssetCatalogUse(catalogId)
    selectNew('prop', id)
  }

  function chooseTool(next: Tool2D, group = categoryOf(next), intent?: WorkspaceIntent) {
    districtEdit.cancel()
    if (drawerPage === 'spatial') {
      setSpatialTool(null)
      setDrawerPage('selection')
    }
    tokenRequest.current++
    setPaintingLocal(false)
    setOpenMenu(null)
    setCorner(null)
    if (next !== 'prop') {
      setTokenStamp(null)
      setFurniture(null)
      setArmedAsset(null)
      setStampAngle(0)
    }
    setSightlineEditPropId(null)
    setFluidEdit(undefined)
    setEyedropperActive(false)
    setEyedropperHover(null)
    setTool(next)
    setWorkspaceIntent(intent ?? (next === 'select' ? { kind: 'select' } : { kind: 'draw', tool: next }))
    setCategory(group)
    setTab('inspect')
    setViewsOpen(false)
    const open = shouldAutoOpenLeftPanel({
      layout, category: group, tab: 'inspect', viewsOpen: false, practicing, pinnedByUser: leftPinnedByUser,
    })
    setLeftOpen(open)
    if (window.innerWidth <= 960 && (open || next !== 'select')) setDrawerOpen(false)
    if (viewMode === '3d' && !Object.hasOwn(threeTools, next)) setViewMode('split')
    if (viewMode === '3d' && next === 'room' && areaShape !== 'circle') setAreaShape('rect')
    if (viewMode === '3d' && group !== 'districts' && (next === 'terrain' || next === 'water')) setTerrainShape('rect')
    if (viewMode === '3d' && next === 'water' && fluidMode === 'river') setViewMode('split')
  }

  function chooseFluidMode(next: FluidSettingsV2['mode']) {
    setFluidMode(next)
    setCorner(null)
    if (next === 'river' && viewMode === '3d') setViewMode('split')
  }

  function chooseFluidEdit(mode?: FluidEditMode2D) {
    if (mode && selectedFluid && !selectedLocked) {
      if (!show2D) setViewMode('split')
      if (category !== 'select' || tool !== 'select') chooseTool('select')
      setFluidEdit({ areaId: selectedFluid.id, mode })
      requestAnimationFrame(() => canvas.current?.focus({ preventScroll: true }))
    } else setFluidEdit(undefined)
  }

  function editFluid(id: Id, patch: Partial<FluidSettingsV2>) {
    if (!isGM || modal) return
    const current = store.getSnapshot()
    const area = current.terrainAreas.find(area => area.id === id && area.kind === 'water' && area.floorId === activeFloor.id)
    if (!area || isLayerLocked(current, area.layerId)) return
    apply(() => store.setTerrainFluid(id, { ...(area.fluid ?? { liquid: 'water', mode: 'still', bank: 'auto' }), ...patch }))
  }

  function chooseRailTool(next: Tool2D) {
    chooseTool(next)
    canvas.current?.focus({ preventScroll: true })
  }

  function applyMapView(next: MapView) {
    setMapView(next)
    setGuides(presets[next])
    setRelief(next === 'relief' ? 'contours' : 'off')
    setShowClearance(next === 'access')
    setShowSightlines(next === 'access')
    if (!show2D) switchView('split')
  }

  function chooseCategory(next: Category) {
    if (next === 'districts') {
      const action = resolveDistrictCategoryAction(Boolean(selectedDistrict), drawingDistrict)
      if (action === 'draw') {
        beginDistrict(districtSettings)
        return
      }
      if (action === 'keep-drawing') {
        focusDrawing()
        return
      }
    }
    const entry = categories.find(item => item.id === next)!
    const nextTool = next === category && next !== 'districts' ? tool : entry.tool
    chooseTool(nextTool, next, next === 'houses' ? { kind: 'placeAssembly' } : undefined)
    canvas.current?.focus({ preventScroll: true })
  }

  function toggleToolSettings(open: boolean) {
    if (layout === 'canvas') setLeftPinnedByUser(open)
    setLeftOpen(open)
    if (open) {
      setViewsOpen(false)
      setTab('inspect')
      if (window.innerWidth <= 960) setDrawerOpen(false)
    }
  }

  function openPanel(next: StudioPanelTab) {
    if (next === 'scene') setDrawerPage('selection')
    setViewsOpen(false)
    setLeftOpen(true)
    setTab(tab === next && leftOpen && !viewsOpen ? 'inspect' : next)
    if (window.innerWidth <= 960) setDrawerOpen(false)
  }

  function beginDistrict(settings: DistrictDrawingSettings, groundId?: Id) {
    setDistrictSettings(settings)
    setBindGroundId(groundId)
    chooseTool('terrain', 'districts', {
      kind: 'drawDistrict', districtKind: settings.kind, forestRole: settings.forestRole,
    })
    if (!show2D && settings.shape !== 'rect') switchView('split')
    focusDrawing()
  }

  function startInsert() {
    chooseTool('select', 'districts')
    if (!show2D) setViewMode('split')
    districtEdit.begin('insert')
  }

  function districtAction(intent: WorkspaceIntent) {
    if (intent.kind === 'drawDistrict') {
      const ground = floatingFloor && selectedArea?.kind === 'ground' && !selectedLocked
        && !layers.some(layer => layer.id === selectedArea.layerId && layer.assemblyId)
        && !doc.districts?.some(d => d.members.some(m => m.kind === 'yard' && m.entityId === selectedArea.id))
        ? selectedArea : undefined
      const settings = { ...districtSettings }
      if (ground && selectedDistrict) {
        const { kind, density, seed, roadId, side, waterForm, plateauHeightMm } = selectedDistrict
        Object.assign(settings, { kind, density, seed, roadId, side, waterForm, plateauHeightMm })
      }
      if (ground && selectedDistrict?.kind === 'forest') {
        settings.forestRole = districtForestRole(selectedDistrict, new Map(doc.props.map(p => [p.id, p])))
      }
      beginDistrict(settings, ground?.id)
      if (floatingFloor) notifyToast(ground
        ? '将给所选地面设置分区。可点「另画地面」改为新建。'
        : '新分区不会生成浮岛岩壳。若要沿用岛形，请先选中已有地面。', { tone: 'info' })
      return
    }
    if (intent.kind !== 'fill') return
    const alongRoad = intent.targetKind === 'road'
    const targets = fillTargets(doc, view).filter(target => !target.locked && (target.kind === 'road') === alongRoad)
    const target = targets.find(item => item.id === (scenerySource?.id ?? selectedRoom?.id ?? selectedProp?.roomId)) ?? targets[0]
    if (!target) {
      notifyToast(alongRoad ? '请先绘制道路，或解锁道路所在图层。' : '请先绘制地面或房间，或解锁所在图层。', { tone: 'warning' })
      return
    }
    setWorkspaceIntent(intent)
    setFillTargetId(target.id)
    setModal('fill')
  }

  function districtInput(polygonMm: PointMm[], site?: Id | null): CreateDistrictInput {
    const { kind, density, seed, side, forestRole, waterForm, plateauHeightMm } = districtSettings
    const district: CreateDistrictInput['district'] = {
      kind, density, seed, side,
      ...(kind === 'forest' && { forestRole }),
      ...(kind === 'water' && { waterForm }),
      ...(kind === 'plateau' && { plateauHeightMm }),
      ...(kind === 'village' && { roadId: districtRoadId, pattern: boundGround ? selectedDistrict?.pattern : undefined }),
    }
    return {
      ground: {
        floorId: activeFloor.id, layerId: activeLayerId, polygonMm, material: terrainMaterial,
        visibility: roomCaves.find(cave => cave.id === site)?.visibility ?? 'public', elevationMm: siteDatum(site),
        priority: 1 + view.terrainAreas.reduce((priority, area) => Math.max(priority, area.priority), 0),
        ...(floatingFloor && { suppressFloatingShell: true }),
      },
      district, site: site ?? null,
    }
  }

  function commitDistrict(polygonMm: PointMm[], site?: Id | null) {
    if (!isGM || !drawingDistrict || modal || store.getSnapshot() !== doc) return
    const input = districtInput(polygonMm, site)
    const ok = apply(() => boundGround
      ? store.updateDistrict({ areaId: boundGround.id, ...input.district }, doc)
      : store.createDistrict(input, doc))
    if (!ok) {
      // finishDraft clears its points before onCreate. Keep a rejected polygon editable.
      if (!boundGround && shapeMode === 'polygon') editor.current?.restoreDraft({
        sourceId: view.sourceId, floorId: activeFloor.id, tool: 'terrain', pointsMm: polygonMm, redoPointsMm: [],
      })
      return
    }
    const areaId = boundGround?.id ?? store.getSnapshot().districts?.at(-1)?.areaId
    markPlacement()
    chooseTool('select')
    if (areaId) selectHit({ kind: 'terrainArea', id: areaId }, 'select')
    if (input.district.kind === 'village') setRoofMode('exterior')
    if (floatingFloor) notifyToast(boundGround ? '已在所选地面设置分区，保留原岛形。' : '已新建分区地面，未生成浮岛岩壳。', { tone: 'info' })
  }

  function updateSelectedDistrict(patch: DistrictPatch) {
    if (!isGM || selectedLocked || !selectedDistrict) return
    const current = { ...selectedDistrict, waterForm: selectedDistrict.waterForm ?? 'auto',
      plateauHeightMm: selectedDistrict.plateauHeightMm ?? 2200 }
    if (Object.entries(patch).every(([key, value]) => current[key as keyof DistrictPatch] === value)) return
    if (apply(() => store.updateDistrict(districtRule(selectedDistrict, patch), doc))) {
      markPlacement()
      if (patch.kind === 'village') setRoofMode('exterior')
    }
  }

  function openDistrictDialog(mode?: 'make' | 'switch') {
    setPatternMode(mode)
    setModal('district')
  }

  function furnishRoom(purpose: RoomFurnishPurpose) {
    if (!isGM || !selectedRoom || selectedLocked || selectedRoom.purpose === 'district-exterior') return
    const seed = Math.floor(Math.random() * 0x100000000)
    const result = planRoomFurnishing(doc, selectedRoom.id, { purpose, seed })
    if (!result.ok) {
      notifyToast(result.reason, { tone: 'warning' })
      return
    }
    // The preview store validates the entire batch without adding any user history.
    const ok = apply(() => {
      if (store.getSnapshot() !== doc) return false
      const preview = store.previewCommand(draft => {
        const ids = draft.addPropsBatch(result.props, { requireAll: true })
        return ids.length === result.props.length && result.lights.every(light => !!draft.addLight(light))
      })
      if ('error' in preview) throw new Error(preview.error)
      return store.getSnapshot() === doc && store.replaceDocument(preview.doc)
    })
    if (ok) {
      markPlacement()
      setRoofMode('cutaway')
      notifyToast(result.summary, { tone: 'info' })
    }
  }

  function openSpatialTool(section: SpatialTool['section'] = 'floor', id?: Id) {
    if (!isGM) return
    chooseTool('select')
    setDrawerPage('spatial')
    setSpatialTool({ section, id })
    setDrawerOpen(true)
    if (window.innerWidth <= 960 || (layout === 'canvas' && !leftPinnedByUser)) setLeftOpen(false)
  }

  function openMapProperties() {
    if (tab === 'scene') {
      setTab('inspect')
      setPaintingLocal(false)
    }
    setDrawerPage('map')
    setDrawerOpen(true)
    if (window.innerWidth <= 960 || (layout === 'canvas' && !leftPinnedByUser)) setLeftOpen(false)
  }

  function changeLayout(next: WorkspaceLayout) {
    if (next === layout) return
    const plan = editor.current
    if (plan?.isViewFitted()) plan.restoreViewport(plan.getViewport())
    setLayout(next)
    saveWorkspaceLayout(next)
    const open = shouldAutoOpenLeftPanel({ layout: next, category, tab, viewsOpen, practicing, pinnedByUser: leftPinnedByUser })
    setLeftOpen(open)
    if (next === 'canvas') {
      if (drawerPage === 'selection' || (open && window.innerWidth <= 960)) setDrawerOpen(false)
    } else if (isGM) setDrawerOpen(window.innerWidth > 960)
  }

  function changeCleanView(next: boolean) {
    focusHudButton.current = true
    setCleanView(next)
    setContextMenu(null)
    setOpenMenu(null)
  }

  useLayoutEffect(() => {
    if (!focusHudButton.current) return
    focusHudButton.current = false
    const button = cleanView ? restoreHudButton.current : hideHudButton.current
    button?.focus({ preventScroll: true })
  }, [cleanView])

  function focusSelection() {
    const points = selectedRoom?.polygonMm ?? selectedArea?.polygonMm ?? selectedPath?.centerlineMm ??
      (selectedWall ? [selectedWall.startMm, selectedWall.endMm] : [
        ...view.rooms.filter(item => groupRooms.includes(item.id)).flatMap(room => room.polygonMm),
        ...visibleSelection.filter(isMovable).flatMap(item => movableEntity(item)?.positionMm ?? []),
      ])
    if (!points.length) return
    const xs = points.map(p => p.x), ys = points.map(p => p.y)
    const center = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
    if (show2D) editor.current?.centerOn(center)
    if (show3D) runtime?.engine.centerOn(center)
  }

  function changePlanSlice(next: PlanViewSliceConfig) {
    setContextMenu(null)
    stopDrag()
    setPlanConfig(next)
  }

  function changeFloor(next: FloorV2['id'], selectTerrainId?: Id) {
    if (next !== activeFloor.id) {
      setPlanConfig(current => current.elevationMm === 'auto' ? current : { ...current, elevationMm: 'auto' })
      districtEdit.cancel()
      setGesturePreview(undefined)
      setBindGroundId(undefined)
      setDistrictSettings(current => current.roadId ? { ...current, roadId: undefined } : current)
      setCamera(undefined)
      requestViewpoint(undefined)
      setRoomSite('')
      setSpatialTool(null)
    }
    terrainSelectionAfterFloorChange.current = selectTerrainId
    setCorner(null)
    setFloorId(next)
    setSelectedItems([])
    setFluidEdit(undefined)
    setFluidDraft(undefined)
    setFluidPreview(DEFAULT_FLUID_PREVIEW)
    setContextMenu(null)
    setEditError(null)
  }

  function focusMap(boundsMm: BoundsMm, focus: typeof assemblyFocus = null) {
    setModal(null)
    changeFloor(focus?.floorId ?? activeFloor.id)
    chooseTool('select')
    setViewMode('2d')
    setTab('inspect')
    focusBounds.current = boundsMm
    setAssemblyFocus(focus)
    requestFocus(n => n + 1)
  }

  function openExport(initialBounds?: BoundsMm) {
    const viewport = show2D ? editor.current?.getViewport() : undefined
    let viewportBounds: BoundsMm | undefined
    if (viewport) {
      const board = floorView.boundsMm
      const { centerMm, widthPx, heightPx, zoomPxPerM } = viewport
      const halfWidth = 500 * widthPx / zoomPxPerM
      const halfHeight = 500 * heightPx / zoomPxPerM
      const x = Math.max(board.x, Math.round(centerMm.x - halfWidth))
      const y = Math.max(board.y, Math.round(centerMm.y - halfHeight))
      const right = Math.min(board.x + board.width, Math.round(centerMm.x + halfWidth))
      const bottom = Math.min(board.y + board.height, Math.round(centerMm.y + halfHeight))
      if (right > x && bottom > y) viewportBounds = { x, y, width: right - x, height: bottom - y }
    }
    setExportScope({ initialBounds, viewportBounds })
    setModal('export')
  }

  function armFurnitureSet(set: FurnitureSet) {
    setTokenStamp(null)
    setArmedAsset(null)
    setFurniture(set)
    setStamp(getPropCatalogItem(set.parts[0].category)!)
    setSelectedItems([])
    chooseTool('prop')
  }

  function followPractice(action: PracticeAction) {
    if (!practicing || modal) return
    switch (action.kind) {
      case 'room':
        createDraft({ tool: 'room', polygonMm: action.polygonMm })
        break
      case 'visibility':
        if (!isLayerLocked(doc, action.room.layerId)) apply(() => store.updateRoom(action.room.id, { visibility: action.visibility }))
        break
      case 'opening':
        createDraft({ tool: 'door', wallId: action.wall.id, centerOffsetMm: action.centerOffsetMm, widthMm: 900 })
        chooseTool('select')
        break
      case 'hide':
        apply(() => store.updateOpening(action.wall.id, action.id, { secret: true, revealed: false }))
        break
      case 'tool':
        if (action.tool === 'prop') {
          setTab('inspect')
          setPropGroup('interior')
          setPropSearch('')
          armFurnitureSet(furnitureSets[0])
        } else {
          setTab('inspect')
          if (action.tool === 'room') setAreaShape('rect')
          chooseTool(action.tool)
        }
        break
      case 'privacy': openPanel('scene'); break
      case 'preview': openExport(); break
    }
  }

  function addFloor() {
    const top = Math.max(...doc.floors.map(floor => floor.index))
    const id = apply(() => store.addFloor({ name: floorLabel(top + 1), boundsMm: activeFloor.boundsMm }))
    if (id) changeFloor(id)
  }

  function switchComposition(value: FloorCompositionV2) {
    requestViewpoint(undefined)
    setComposition(value)
    setThreeError(null)
  }

  function visitViewpoint(pose: CameraViewpointV2, arrive = false) {
    const visible = scene?.cameraViewpoints.find(v => v.id === pose.id)
    if (!visible) return
    pose = visible
    setTopDown(false)
    if (pose.floorId !== activeFloor.id) changeFloor(pose.floorId)
    switchView('3d')
    setComposition(pose.composition)
    setRoofMode(pose.roofMode)
    requestViewpoint({ id: pose.id, arrive })
  }

  function changeAudience(next: Audience) {
    if (next === audience) return
    districtEdit.cancel()
    setGesturePreview(undefined)
    setRoomPreview(undefined)
    clearToasts()
    tokenRequest.current++
    setCamera(undefined)
    setTopDown(false)
    setSwitching3D(viewMode === '3d' && activeThreePack ? next : undefined)
    setAudience(next)
    setPlanConfig(defaultPlanViewSliceConfig())
    setRoomSite('')
    const nextFloors = visibleAudienceFloors(doc, next)
    setFloorId(nextFloors.find(f => f.id === activeFloor.id)?.id ?? nextFloors[0]?.id ?? emptyPlayerView(doc).floor.id)
    requestViewpoint(undefined)
    setSpatialTool(null)
    setOpenMenu(null)
    setPointDraft(null)
    setCorner(null)
    setTokenStamp(null)
    setFurniture(null)
    setArmedAsset(null)
    setSelectedItems([])
    setFluidEdit(undefined)
    setFluidDraft(undefined)
    setFluidPreview(DEFAULT_FLUID_PREVIEW)
    setContextMenu(null)
    setClipboard(null)
    setEyedropperActive(false)
    setEyedropperHover(null)
    setEditError(null)
  }

  function buildEmbeddedFromPersonal(item: PersonalAssetItemV2) {
    const currentAssets = store.getSnapshot().assets
    let embedded = createEmbeddedAssetsFromPersonalItem(item)
    if (embedded.assets.some(asset => {
      const existing = currentAssets[asset.id]
      return existing && (existing.dataUrl !== asset.dataUrl || existing.mimeType !== asset.mimeType
        || existing.pixelWidth !== asset.pixelWidth || existing.pixelHeight !== asset.pixelHeight)
    })) {
      embedded = createEmbeddedAssetsFromPersonalItem(item, crypto.randomUUID())
    }
    return embedded
  }

  function findPersonalForOpeningRef(ref: OpeningAssetRefV2 | null | undefined): PersonalAssetItemV2 | undefined {
    if (ref?.source !== 'embedded') return undefined
    const targetId = ref.modelAssetId ?? ref.textureAssetId
    if (!targetId) return undefined
    return libraryItems.find(item =>
      item.id === targetId
      || `personal-${item.id}-model` === targetId
      || `personal-${item.id}-texture` === targetId,
    )
  }

  function placeProp(positionMm: PointMm, input: FreshProp, asset?: EmbeddedAssetV2, site = buildSpaceId) {
    const room = roomAt(authorizedView, positionMm, site)
    if (room?.purpose === 'district-exterior') {
      notifyToast(linkedRooms.has(room.id) ? '请进入关联地图布置室内。' : '请先选中房屋，开放原地室内后再布置。', { tone: 'warning' })
      return
    }
    selectPlacedProp(apply(() => store.addProp({ ...input, ...airborne, positionMm, floorId: activeFloor.id, visibility: room?.visibility ?? input.visibility,
      layerId: resolveAssemblyLayerId(doc, room, activeLayerId), roomId: room?.id,
      elevationMm: (room?.elevationMm ?? siteDatum(site)) + input.elevationMm }, asset, site)))
  }

  function placeArmedAsset(entry: UnifiedAssetEntry, positionMm: PointMm, rotationDeg: number, elevationOverrideMm?: number, site = buildSpaceId, support?: Pick<PropV2, 'supportElevationMm' | 'spaceId'>) {
    const room = support?.supportElevationMm === undefined ? roomAt(authorizedView, positionMm, site) : undefined
    if (room?.purpose === 'district-exterior') {
      notifyToast(linkedRooms.has(room.id) ? '请进入关联地图布置室内。' : '请先选中房屋，开放原地室内后再布置。', { tone: 'warning' })
      return
    }
    const baseElevation = elevationOverrideMm ?? room?.elevationMm ?? siteDatum(site)
    if (entry.source === 'personal' && entry.personalItemId) {
      const personalItem = libraryItems.find(item => item.id === entry.personalItemId)
      if (!personalItem) {
        notifyToast('找不到对应的个人素材，请刷新素材库。', { tone: 'warning' })
        return
      }
      const id = apply(() => {
        const currentAssets = store.getSnapshot().assets
        let placement = createPropAndAssetsFromPersonalItem(personalItem, activeFloor.id, positionMm)
        if (placement.assets.some(asset => {
          const existing = currentAssets[asset.id]
          return existing && (existing.dataUrl !== asset.dataUrl || existing.mimeType !== asset.mimeType
            || existing.pixelWidth !== asset.pixelWidth || existing.pixelHeight !== asset.pixelHeight)
        })) placement = createPropAndAssetsFromPersonalItem(personalItem, activeFloor.id, positionMm, crypto.randomUUID())
        return commitAssetEdit(draft => {
          for (const asset of placement.assets) if (!currentAssets[asset.id] && !draft.upsertAsset(asset)) return null
          return draft.addProp({
            ...placement.prop,
            ...propSample,
            ...airborne,
            id: crypto.randomUUID(),
            layerId: resolveAssemblyLayerId(doc, room, activeLayerId),
            roomId: room?.id,
            elevationMm: baseElevation,
            ...support,
            rotationDeg,
            visibility: room?.visibility ?? 'public',
          }, undefined, site)
        })
      })
      selectPlacedProp(id, entry.id)
      return
    }
    const catalogItem = entry.propCategory ? getPropCatalogItem(entry.propCategory, entry.packId ?? catalogPackId) : undefined
    const sizeMm = entry.sizeMm ?? catalogItem?.defaultSizeMm ?? { width: 1000, depth: 1000, height: 1000 }
    const id = apply(() => store.addProp({
      floorId: activeFloor.id,
      layerId: resolveAssemblyLayerId(doc, room, activeLayerId),
      roomId: room?.id,
      positionMm,
      ...propSample,
      ...airborne,
      rotationDeg,
      elevationMm: baseElevation,
      ...support,
      name: entry.name,
      nameOrigin: 'catalog',
      category: entry.propCategory ?? 'generic',
      sizeMm,
      layer: entry.layer ?? catalogItem?.layer ?? 'object',
      volumeKind: entry.volumeKind,
      visibility: room?.visibility ?? 'public',
      ...(entry.packId ? { packId: entry.packId } : {}),
      ...(entry.packAssetId ? { packAssetId: entry.packAssetId } : {}),
      ...(entry.modelVariant !== undefined ? { modelVariant: entry.modelVariant } : {}),
      ...(catalogItem?.defaultGlow ? { glow: catalogItem.defaultGlow } : {}),
    }, undefined, site))
    selectPlacedProp(id, entry.id)
  }

  function placeFurniture(set: FurnitureSet, center: PointMm, rotationDeg: number, elevationMm?: number, site = buildSpaceId, support?: Pick<PropV2, 'supportElevationMm' | 'spaceId'>) {
    const ids = apply(() => {
      const floor = support ? { ...authorizedView, rooms: [] } : site === undefined ? authorizedView : { ...authorizedView,
        rooms: authorizedView.rooms.filter(room => matchesConstructionSite(room, site, roomCaves)) }
      const room = support?.supportElevationMm === undefined ? roomAt(floor, center) : undefined
      const layerId = resolveAssemblyLayerId(doc, room, activeLayerId)
      const items = furnitureForFloor(set, floor, center, rotationDeg, layerId, elevationMm ?? room?.elevationMm ?? siteDatum(site),
        catalogPackId === doc.packId ? undefined : catalogPackId)
      const placed = store.addPropsBatch(items.map(prop => ({ ...prop, ...airborne, ...(support && { ...support, roomId: undefined }) })), { site })
      return placed.length ? placed : null
    })
    if (ids) {
      recordAssetCatalogUse(furnitureEntries[furnitureSets.indexOf(set)].id)
      markPlacement()
      if (!continuous) chooseTool('select')
      if (window.innerWidth > 960 || (!continuous && !practicing)) {
        setDrawerOpen(true)
        if (window.innerWidth <= 960) setLeftOpen(false)
      }
      setSelectedItems(ids.map(id => ({ kind: 'prop', id })))
    }
  }

  function placementCenter() {
    const { x, y, width, height } = editingLayer && assemblyFocus
      ? getAssemblyFocus(doc, assemblyFocus.assemblyId, activeFloor.id).boundsMm : view.boundsMm
    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
  }

  function placeAtCenter(input: FreshProp) {
    const center = placementCenter()
    if (tokenStamp) placeToken(center, stampAngle)
    else if (armedAsset) placeArmedAsset(armedAsset, center, propSample.rotationDeg)
    else if (furniture) placeFurniture(furniture, center, stampAngle)
    else placeProp(center, { ...input, ...propSample })
  }

  function placeToken(positionMm: PointMm, rotationDeg: number, elevationMm?: number, site = buildSpaceId, support?: Pick<PropV2, 'supportElevationMm' | 'spaceId'>) {
    if (!tokenStamp) return
    const room = roomAt(authorizedView, positionMm, site)
    selectPlacedProp(apply(() => store.placeMapToken({ ...tokenStamp, ...airborne, floorId: activeFloor.id,
      layerId: resolveAssemblyLayerId(doc, room, activeLayerId), positionMm, rotationDeg,
      elevationMm: elevationMm ?? room?.elevationMm ?? siteDatum(site), ...support }, site)))
  }

  function armUnifiedPlaceEntry(entry: UnifiedAssetEntry) {
    const request = ++tokenRequest.current
    if (entry.buildingId) {
      if (housesLocked) {
        notifyToast('建房需要显示并解锁「房间」「墙与门窗」和当前图层。', { tone: 'warning' })
        return
      }
      setHouseNumber(entry.buildingId)
      openCatalog()
      return
    }
    if (entry.furnitureSetIndex !== undefined) {
      armFurnitureSet(furnitureSets[entry.furnitureSetIndex])
      return
    }
    if (entry.source === 'procedural' && entry.propCategory) {
      const item = propItemForEntry(entry, catalogPackId)
      if (!item) return
      setFurniture(null)
      setTokenStamp(null)
      setArmedAsset(null)
      setStamp(item)
      chooseTool('prop')
      return
    }
    if (entry.source === 'cc0-pack' && entry.tokenId && entry.packId) {
      const packId = entry.packId
      const tokenId = entry.tokenId
      void (async () => {
        try {
          const { listInstalledPackTokens, preparePackToken } = await import('./miniatures/pack-tokens.js')
          const tokens = await listInstalledPackTokens([packId])
          if (request !== tokenRequest.current || !currentScope.current?.gm) return
          const match = tokens.find(t => t.id === tokenId)
          if (!match) {
            notifyToast('找不到对应的 CC0 棋子素材包文件。', { tone: 'warning' })
            return
          }
          const footprint: TokenFootprintV2 = entry.tokenFootprint ?? { mode: 'cells', columns: 1, rows: 1 }
          const placement = await preparePackToken(match, footprint)
          if (request !== tokenRequest.current || !currentScope.current?.gm) return
          tokenCatalogIds.current.set(placement, entry.id)
          setFurniture(null)
          setArmedAsset(null)
          setTokenStamp(placement)
          chooseTool('prop')
          notifyToast(`已切换为「${entry.name}」，点击地图放置`, { tone: 'info' })
        } catch (error) {
          if (request !== tokenRequest.current || !currentScope.current?.gm) return
          notifyToast(`加载棋子素材失败：${detail(error)}`, { tone: 'error' })
        }
      })()
      return
    }
    setFurniture(null)
    setTokenStamp(null)
    setArmedAsset(entry)
    if (entry.propCategory) {
      const cat = getPropCatalogItem(entry.propCategory, entry.packId ?? catalogPackId)
      if (cat) setStamp(cat)
    }
    chooseTool('prop')
  }

  function armPersonalLibraryItem(item: PersonalAssetItemV2) {
    const existing = catalogData.entries.find(e => e.personalItemId === item.id)
    if (existing) {
      armUnifiedPlaceEntry(existing)
      return
    }
    armUnifiedPlaceEntry({
      id: `personal:${item.id}`,
      name: item.name,
      source: 'personal',
      sourceLabel: '个人素材',
      roles: effectivePersonalAssetRoles(item),
      tags: [...item.tags],
      propCategory: item.category,
      sizeMm: { ...item.sizeMm },
      layer: item.layer,
      volumeKind: item.volumeKind,
      thumbnailUrl: item.previewAsset?.dataUrl ?? item.textureAsset?.dataUrl,
      personalItemId: item.id,
    })
  }

  function selectOpeningFromLibrary(entry: UnifiedAssetEntry) {
    const kind: 'door' | 'window' = entry.openingKind ?? (entry.roles.includes('window') && !entry.roles.includes('door') ? 'window' : 'door')
    const base = kind === 'door' ? doorPreset : windowPreset
    const next: OpeningToolPreset = {
      ...base,
      kind,
      style: entry.openingStyle ?? base.style,
      assetEntryId: entry.id,
      assetRef: entry.openingAssetRef ?? null,
      widthMm: entry.sizeMm?.width ?? base.widthMm,
      heightMm: entry.sizeMm?.height ?? base.heightMm,
    }
    if (kind === 'door') setDoorPreset(next)
    else setWindowPreset(next)
    chooseTool(kind)
    notifyToast(`已切换为「${entry.name}」，点击墙体放置`, { tone: 'info' })
  }

  function applySurfaceAsset(
    entry: UnifiedAssetEntry,
    ref: SurfaceAssetRefV2,
    commit: (surfaceAssetRef: SurfaceAssetRefV2, assets?: readonly EmbeddedAssetV2[]) => boolean,
  ): boolean {
    const save = (nextRef: SurfaceAssetRefV2, assets?: readonly EmbeddedAssetV2[]) => {
      const saved = apply(() => commit(nextRef, assets)) === true
      if (saved) recordAssetCatalogUse(entry.id)
      return saved
    }
    if (entry.source === 'personal' && entry.personalItemId) {
      const item = libraryItems.find(i => i.id === entry.personalItemId)
      if (!item) {
        notifyToast('找不到对应的个人材质贴图。', { tone: 'warning' })
        return false
      }
      const embedded = buildEmbeddedFromPersonal(item)
      if (!embedded.surfaceAssetRef) {
        notifyToast('该个人素材缺少贴图文件，无法用作表面材质。', { tone: 'warning' })
        return false
      }
      const nextRef: SurfaceAssetRefV2 = { ...embedded.surfaceAssetRef, tileSizeMm: ref.tileSizeMm ?? embedded.surfaceAssetRef.tileSizeMm }
      return save(nextRef, embedded.assets)
    }
    return save(ref)
  }

  function findDerivedOpeningRecord(openingId: Id): DerivedRelationRecordV2 | undefined {
    const record = derivedByEntityId?.[openingId]
    return record && isDerivedOpeningRecord(record) ? record : undefined
  }

  function findDerivedPathRecord(pathId: Id): DerivedRelationRecordV2 | undefined {
    const record = derivedByEntityId?.[pathId]
    return record && isDerivedPathRecord(record) ? record : undefined
  }

  function resolveAuthoredWallId(viewWallId: Id): Id | undefined {
    if (doc.walls.some(w => w.id === viewWallId)) return viewWallId
    const record = derivedByEntityId?.[viewWallId]
    if (record?.intentOwner.kind === 'wall' && doc.walls.some(w => w.id === record.intentOwner.id)) {
      return record.intentOwner.id
    }
    for (const prefix of ['derived:fusion-wall:', 'derived:wall-clip:'] as const) {
      if (!viewWallId.startsWith(prefix)) continue
      const rest = viewWallId.slice(prefix.length)
      const sep = rest.lastIndexOf(':')
      if (sep <= 0) continue
      const origId = rest.slice(0, sep)
      if (doc.walls.some(w => w.id === origId)) return origId
    }
    return undefined
  }

  function pinAndSelectOpening(record: DerivedRelationRecordV2, patch?: Partial<OpeningV2>): boolean {
    const newId = apply(() => store.pinDerivedRelation(record, authorizedView, patch))
    if (!newId) return false
    const realWall = store.getSnapshot().walls.find(w => w.openings.some(o => o.id === newId))
    if (realWall) selectHit({ kind: 'opening', wallId: realWall.id, id: newId })
    notifyToast('已固定为独立门窗', { tone: 'info' })
    return true
  }

  function pinAndSelectPath(record: DerivedRelationRecordV2, patch?: Partial<PathV2>): boolean {
    const newId = apply(() => store.pinDerivedRelation(record, authorizedView, patch))
    if (!newId) return false
    selectHit({ kind: 'path', id: newId })
    notifyToast('已固定为独立路径', { tone: 'info' })
    return true
  }

  function restoreRelations(command: (draft: WorldStore) => boolean, clearSelection = false) {
    const ok = apply(() => {
      const result = store.previewCommand(command)
      if ('error' in result) throw new Error(result.error)
      return store.replaceDocument(result.doc)
    })
    if (!ok) return
    if (clearSelection) selectHit(null)
    notifyToast('已恢复自动联动（保留已选样式）', { tone: 'info' })
  }

  function updateOpeningWithRelationRouting(wallId: Id, openingId: Id, patch: Partial<OpeningV2>): boolean {
    const record = findDerivedOpeningRecord(openingId)
    if (!record) {
      const normalized = normalizeNullables(patch as Record<string, unknown>, [
        'name', 'style', 'packId', 'assetRef', 'hingeSide', 'swingDirection', 'blocksSight', 'blocksMovement', 'gmNote',
      ])
      return apply(() => store.updateOpening(wallId, openingId, normalized as Parameters<WorldStore['updateOpening']>[2])) === true
    }
    const decision = classifyOpeningRelationEdit(record, patch)
    if (decision.kind === 'intent') {
      const ok = apply(() => store.updateDerivedStyleIntent(
        record.intentOwner,
        decision.slot,
        decision.patch as Parameters<WorldStore['updateDerivedStyleIntent']>[2],
      )) === true
      if (ok) notifyToast('已记住默认样式（仍保持自动联动）', { tone: 'info' })
      return ok
    }
    return pinAndSelectOpening(record, decision.patch)
  }

  function updatePathWithRelationRouting(pathId: Id, patch: Partial<PathV2>): boolean {
    const record = findDerivedPathRecord(pathId)
    if (!record) {
      const normalized = normalizeNullables(patch as Record<string, unknown>, ['packId', 'surfaceAssetRef'])
      return apply(() => store.updatePath(pathId, normalized as Parameters<WorldStore['updatePath']>[1])) === true
    }
    const sourceRoadWidthMm = record.intentOwner.kind === 'path'
      ? doc.paths.find(p => p.id === record.intentOwner.id)?.widthMm
      : undefined
    const decision = classifyPathRelationEdit(record, patch, sourceRoadWidthMm)
    if (decision.kind === 'intent') {
      const ok = apply(() => store.updateDerivedStyleIntent(
        record.intentOwner,
        decision.slot,
        decision.patch as Parameters<WorldStore['updateDerivedStyleIntent']>[2],
      )) === true
      if (ok) notifyToast('已记住默认样式（仍保持自动联动）', { tone: 'info' })
      return ok
    }
    return pinAndSelectPath(record, decision.patch)
  }

  function applyOpeningAsset(wallId: Id, openingId: Id, entry: UnifiedAssetEntry, patch: Partial<OpeningV2>): boolean {
    const derivedRecord = findDerivedOpeningRecord(openingId)
    if (derivedRecord) {
      const slot = derivedRecord.kind === 'path-wall-archway' ? 'arch' : 'door'
      if (entry.source === 'personal' && entry.personalItemId) {
        const item = libraryItems.find(i => i.id === entry.personalItemId)
        if (!item) {
          notifyToast('找不到对应的个人门窗素材。', { tone: 'warning' })
          return false
        }
        const embedded = buildEmbeddedFromPersonal(item)
        const ok = apply(() => commitAssetEdit(draft => {
          if (embedded.assets.length && !draft.upsertAssets(embedded.assets)) return null
          return draft.updateDerivedStyleIntent(derivedRecord.intentOwner, slot, {
            ...(patch.style !== undefined ? { style: patch.style } : {}),
            assetRef: embedded.openingAssetRef,
            packId: undefined,
          })
        })) === true
        if (ok) notifyToast('已记住默认样式（仍保持自动联动）', { tone: 'info' })
        return ok
      }
      return updateOpeningWithRelationRouting(wallId, openingId, patch)
    }
    if (entry.source === 'personal' && entry.personalItemId) {
      const item = libraryItems.find(i => i.id === entry.personalItemId)
      if (!item) {
        notifyToast('找不到对应的个人门窗素材。', { tone: 'warning' })
        return false
      }
      const embedded = buildEmbeddedFromPersonal(item)
      return apply(() => store.updateOpening(wallId, openingId, {
        ...patch,
        assetRef: embedded.openingAssetRef,
        packId: null,
      }, embedded.assets)) === true
    }
    const normalized = normalizeNullables(patch as Record<string, unknown>, ['packId', 'assetRef', 'style', 'name', 'gmNote'])
    return apply(() => store.updateOpening(wallId, openingId, normalized as Parameters<WorldStore['updateOpening']>[2])) === true
  }

  function applyPropAsset(prop: PropV2, entry: UnifiedAssetEntry): boolean {
    if (entry.source === 'personal' && entry.personalItemId) {
      const item = libraryItems.find(i => i.id === entry.personalItemId)
      if (!item) {
        notifyToast('找不到对应的个人素材。', { tone: 'warning' })
        return false
      }
      const embedded = buildEmbeddedFromPersonal(item)
      return apply(() => store.updateProp(prop.id, {
        category: item.category,
        moduleKind: undefined,
        modelAssetId: embedded.modelAsset?.id ?? null,
        textureAssetId: embedded.textureAsset?.id ?? null,
        packAssetId: null,
        modelVariant: null,
        sizeMm: item.sizeMm,
        layer: item.layer,
        volumeKind: item.volumeKind,
      }, embedded.assets)) === true
    }
    return apply(() => store.updateProp(prop.id, {
      ...(entry.propCategory ? { category: entry.propCategory } : {}),
      moduleKind: entry.moduleKind,
      packAssetId: entry.packAssetId ?? null,
      modelVariant: entry.modelVariant ?? null,
      modelAssetId: null,
      textureAssetId: null,
      ...(entry.sizeMm ? { sizeMm: entry.sizeMm } : {}),
      ...(entry.layer ? { layer: entry.layer } : {}),
      ...(entry.volumeKind ? { volumeKind: entry.volumeKind } : {}),
      packId: entry.packId ?? null,
    })) === true
  }

  function selectSurfaceFromLibrary(entry: UnifiedAssetEntry) {
    const ref: SurfaceAssetRefV2 | undefined = entry.surfaceAssetRef
      ?? (entry.personalItemId ? { source: 'embedded', assetId: `personal-${entry.personalItemId}-texture`, tileSizeMm: entry.tileSizeMm ?? 2400 } : undefined)
    if (!selectedLocked && selectedRoom && ref) {
      if (applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updateRoom(selectedRoom.id, { surfaceAssetRef }, assets))) {
        notifyToast(`已将材质「${entry.name}」应用到房间「${selectedRoom.name}」`, { tone: 'info' })
      }
      return
    }
    if (!selectedLocked && selectedWall && !selectedOpening && ref) {
      if (applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updateWall(selectedWall.id, { surfaceAssetRef }, assets))) {
        notifyToast(`已将材质「${entry.name}」应用到所选墙体`, { tone: 'info' })
      }
      return
    }
    if (!selectedLocked && selectedArea && selectedArea.kind === 'ground' && ref) {
      if (applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updateTerrainArea(selectedArea.id, { surfaceAssetRef }, assets))) {
        notifyToast(`已将材质「${entry.name}」应用到所选地面`, { tone: 'info' })
      }
      return
    }
    if (!selectedLocked && selectedPath && ref) {
      const derivedPath = findDerivedPathRecord(selectedPath.id)
      if (derivedPath) {
        const slot = derivedPath.kind === 'path-slope-stairs' ? 'stairs' : 'bridge'
        const ok = applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => {
          if (assets?.length) {
            return commitAssetEdit(draft => {
              if (!draft.upsertAssets(assets)) return null
              return draft.updateDerivedStyleIntent(derivedPath.intentOwner, slot, { surfaceAssetRef })
            })
          }
          return store.updateDerivedStyleIntent(derivedPath.intentOwner, slot, { surfaceAssetRef })
        })
        if (ok) notifyToast(`已将材质「${entry.name}」设为默认样式（仍保持自动联动）`, { tone: 'info' })
        return
      }
      if (applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updatePath(selectedPath.id, { surfaceAssetRef }, assets))) {
        notifyToast(`已将材质「${entry.name}」应用到所选${pathNames[selectedPath.kind]}`, { tone: 'info' })
      }
      return
    }
    if (!selectedLocked && entry.fallbackMaterial) {
      if (selectedRoom) {
        if (apply(() => store.updateRoom(selectedRoom.id, { floorMaterial: entry.fallbackMaterial, surfaceAssetRef: null }))) {
          recordAssetCatalogUse(entry.id)
          notifyToast(`已将「${entry.name}」应用到房间「${selectedRoom.name}」`, { tone: 'info' })
        }
        return
      }
      if (selectedArea && selectedArea.kind === 'ground') {
        if (apply(() => store.updateTerrainArea(selectedArea.id, { material: entry.fallbackMaterial, surfaceAssetRef: null }))) {
          recordAssetCatalogUse(entry.id)
          notifyToast(`已将「${entry.name}」应用到所选地面`, { tone: 'info' })
        }
        return
      }
      if (selectedPath) {
        if (updatePathWithRelationRouting(selectedPath.id, { material: entry.fallbackMaterial, surfaceAssetRef: null })) {
          recordAssetCatalogUse(entry.id)
          if (!findDerivedPathRecord(selectedPath.id)) {
            notifyToast(`已将「${entry.name}」应用到所选${pathNames[selectedPath.kind]}`, { tone: 'info' })
          }
        }
        return
      }
    }
    notifyToast(`已选中材质「${entry.name}」，可在选中房间/墙体/地形/道路的属性中应用`, { tone: 'info' })
  }

  function openUnifiedImport(defaultRole?: AssetUsageRole, target?: ImportApplyTarget) {
    setUnifiedImport({ open: true, defaultRoles: defaultRole ? [defaultRole] : undefined, target })
  }

  async function handleConfirmUnifiedImport(payload: AssetImportPayload) {
    const ext = payload.file.name.split('.').at(-1)?.toLowerCase() ?? ''
    const isImage = IMAGE_EXTENSIONS.has(ext)
    const isModel = MODEL_EXTENSIONS.has(ext)
    if (!isImage && !isModel) {
      throw new Error('不支持的文件格式，请选择 .glb / .gltf / .obj / .zip / .png / .webp / .jpg。')
    }
    let sizeMm: PropV2['sizeMm']
    let modelAsset: PersonalAssetBinaryV2 | undefined
    let textureAsset: PersonalAssetBinaryV2 | undefined
    let previewAsset: PersonalAssetBinaryV2 | undefined

    if (isModel) {
      const needsConvert = ext === 'gltf' || ext === 'obj' || ext === 'zip'
      const maxBytes = needsConvert ? 32 * 1024 * 1024 : ARCHIVE_LIMITS.imageBytes
      if (!payload.file.size || payload.file.size > maxBytes) {
        throw new Error(`请选择 ${maxBytes / 1024 / 1024} MiB 以内的非空模型文件。`)
      }
      const { convertStaticModel, measureStaticModel } = await import('./import-model.js')
      const buffer = needsConvert ? await convertStaticModel(payload.file) : await payload.file.arrayBuffer()
      const measured = await measureStaticModel(buffer)
      sizeMm = aspectPreservedModelSizeMm(payload.sizeMm, measured)
      const glbBytes = new Uint8Array(buffer)
      const mimeType = 'model/gltf-binary' as const
      const dataUrl = await readDataUrl(new Blob([glbBytes], { type: mimeType }))
      modelAsset = { mimeType, dataUrl }
      const baked = await bakePersonalModelThumbnails(glbBytes)
      textureAsset = baked.topDown
      previewAsset = baked.cardPreview
    } else {
      if (!payload.file.size || payload.file.size > ARCHIVE_LIMITS.imageBytes) {
        throw new Error(`请选择 ${ARCHIVE_LIMITS.imageBytes / 1024 / 1024} MiB 以内的非空图片文件。`)
      }
      const buffer = await payload.file.arrayBuffer()
      const rawBytes = new Uint8Array(buffer)
      const { mimeType, width: pixelWidth, height: pixelHeight } = inspectStaticImageBytes(rawBytes, false)
      const blob = new Blob([rawBytes], { type: mimeType })
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob)
        try {
          if (bitmap.width !== pixelWidth || bitmap.height !== pixelHeight) throw new Error('图片解码后的尺寸与文件不一致。')
        } finally {
          bitmap.close()
        }
      }
      const dataUrl = await readDataUrl(blob)
      textureAsset = { mimeType, dataUrl, pixelWidth, pixelHeight }
      sizeMm = aspectPreservedImageSizeMm(payload.sizeMm, pixelWidth, pixelHeight)
    }

    const tokenFootprint: TokenFootprintV2 | undefined = payload.tokenFootprint
      ? payload.tokenFootprint.mode === 'physical'
        ? { mode: 'physical', widthMm: sizeMm.width, depthMm: sizeMm.depth }
        : payload.tokenFootprint
      : undefined

    const saved = await library.saveAsset({
      name: payload.name,
      roles: payload.roles,
      tags: payload.tags,
      sizeMm,
      ...(payload.tileSizeMm !== undefined ? { tileSizeMm: payload.tileSizeMm } : {}),
      ...(tokenFootprint ? { tokenFootprint } : {}),
      category: 'generic',
      layer: 'object',
      volumeKind: isImage ? 'flat' : 'box',
      ...(modelAsset ? { modelAsset } : {}),
      ...(textureAsset ? { textureAsset } : {}),
      ...(previewAsset ? { previewAsset } : {}),
    })
    await refreshLibrary()
    const target = unifiedImport.target
    setUnifiedImport({ open: false })

    if (target) {
      const embedded = buildEmbeddedFromPersonal(saved)
      switch (target.kind) {
        case 'opening':
          apply(() => store.updateOpening(target.wallId, target.openingId, { assetRef: embedded.openingAssetRef, packId: null }, embedded.assets))
          break
        case 'opening-preset': {
          const nextPreset: OpeningToolPreset = {
            ...(target.openingKind === 'door' ? doorPreset : windowPreset),
            assetEntryId: `personal:${saved.id}`,
            assetRef: embedded.openingAssetRef,
          }
          if (target.openingKind === 'door') setDoorPreset(nextPreset)
          else setWindowPreset(nextPreset)
          break
        }
        case 'wall-surface':
          if (embedded.surfaceAssetRef) apply(() => store.updateWall(target.wallId, { surfaceAssetRef: embedded.surfaceAssetRef }, embedded.assets))
          break
        case 'room-floor-surface':
          if (embedded.surfaceAssetRef) apply(() => store.updateRoom(target.roomId, { surfaceAssetRef: embedded.surfaceAssetRef }, embedded.assets))
          break
        case 'room-roof-surface':
          if (embedded.surfaceAssetRef) {
            const targetRoom = store.getSnapshot().rooms.find(r => r.id === target.roomId)
            if (targetRoom?.frontage) {
              apply(() => commitAssetEdit(draft => {
                if (!draft.upsertAssets(embedded.assets)) return null
                return draft.updateRoomFrontage(target.roomId, { roof: { ...targetRoom.frontage!.roof, surfaceAssetRef: embedded.surfaceAssetRef } })
              }))
            } else if (target.buildingId) {
              apply(() => store.updateBuildingRoof(target.buildingId!, { surfaceAssetRef: embedded.surfaceAssetRef }, embedded.assets))
            }
          }
          break
        case 'terrain-surface':
          if (embedded.surfaceAssetRef) apply(() => store.updateTerrainArea(target.areaId, { surfaceAssetRef: embedded.surfaceAssetRef }, embedded.assets))
          break
        case 'path-surface':
          if (embedded.surfaceAssetRef) apply(() => store.updatePath(target.pathId, { surfaceAssetRef: embedded.surfaceAssetRef }, embedded.assets))
          break
        case 'prop':
          apply(() => store.updateProp(target.propId, {
            category: saved.category,
            modelAssetId: embedded.modelAsset?.id ?? null,
            textureAssetId: embedded.textureAsset?.id ?? null,
            packAssetId: null,
            modelVariant: null,
            sizeMm: saved.sizeMm,
            layer: saved.layer,
            volumeKind: saved.volumeKind,
          }, embedded.assets))
          break
      }
      notifyToast(`已导入并应用「${saved.name}」`, { tone: 'info' })
      return
    }

    if (payload.placeImmediately && !payload.roles.includes('surface')) {
      if ((payload.roles.includes('door') || payload.roles.includes('window')) && !payload.roles.includes('prop') && !payload.roles.includes('token') && !payload.roles.includes('architecture')) {
        const embedded = buildEmbeddedFromPersonal(saved)
        const kind: 'door' | 'window' = payload.roles.includes('door') ? 'door' : 'window'
        const base = kind === 'door' ? doorPreset : windowPreset
        const nextPreset: OpeningToolPreset = { ...base, kind, assetEntryId: `personal:${saved.id}`, assetRef: embedded.openingAssetRef }
        if (kind === 'door') setDoorPreset(nextPreset)
        else setWindowPreset(nextPreset)
        chooseTool(kind)
      } else {
        armPersonalLibraryItem(saved)
      }
    }
    notifyToast(`已导入「${saved.name}」到个人素材库`, { tone: 'info' })
  }

  function selectCarveKind(next: RoomCarveKind) {
    setCarveKind(next)
    const defaults = defaultCarveDefaults(next)
    setRoomMaterial(defaults.floorMaterial)
    setWallStyle(defaults.wallStyle)
    setCarveOp('add')
    if (next === 'cavern' || next === 'dungeon') {
      setCarveShape('brush')
    } else if (carveShape === 'brush') {
      setCarveShape('rect')
    }
    setCorner(null)
  }

  function selectLinearPropPreset(nextId: string) {
    const preset = getLinearPropPreset(nextId as LinearPropPresetId)
    setLinearPropPresetId(preset.id)
    setLinearPropSpacingMm(preset.defaultSpacingMm)
    setLinearPropJitter(preset.defaultJitterMm > 0 || preset.defaultAngleJitterDeg > 0)
  }

  function createDraft(draft: EditorDraft2D, site = buildSpaceId, supportElevationMm?: number, cliffId?: Id) {
    if (!isGM || modal) return
    const floorId = activeFloor.id
    if (!('tool' in draft)) {
      if (draft.kind === 'room-carve') {
        const seed = carveSeed
        setCarveSeed(current => (current + 17) >>> 0)
        const defaults = defaultCarveDefaults(carveKind)
        const result = apply(() => store.carveRoomSpace({
          floorId,
          carveKind,
          operation: draft.operation,
          mode: draft.mode,
          mergeExplicit: carveMergeExplicit,
          polygonMm: draft.polygonMm,
          floorMaterial: roomMaterial,
          wallStyle,
          wallThicknessMm: defaults.wallThicknessMm,
          wallHeightMm: defaults.wallHeightMm,
          visibility: defaultVisibility,
          layerId: activeLayerId,
          packId: doc.packId,
          name: defaults.name,
          seed,
        }))
        if (result?.primaryRoomId) {
          markPlacement()
          selectNew('room', result.primaryRoomId)
        } else if (result?.affectedRoomIds.length) {
          markPlacement()
        }
        return
      }
      if (draft.kind === 'prop-line') {
        const items = planLinearPropPlacements(draft.pointsMm, linearPropPresetId, {
          floorId,
          spacingMm: linearPropSpacingMm,
          jitter: linearPropJitter,
          seed: carveSeed,
          visibility: 'public',
          layerId: activeLayerId,
          packId: doc.packId,
          elevationMm: siteDatum(site),
        })
        if (!items.length) return
        setCarveSeed(current => (current + 31) >>> 0)
        const ids = apply(() => store.addPropsBatch(items))
        if (ids?.length) {
          markPlacement()
          setSelectedItems(ids.map(id => ({ kind: 'prop' as const, id })))
          inspectHit({ kind: 'prop', id: ids[ids.length - 1] })
        }
        return
      }
      return
    }
    if (drawingDistrict && draft.tool === 'terrain') {
      // Never infer a private cave from a public brush footprint.
      commitDistrict(draft.polygonMm, site)
      return
    }
    if (site === undefined && supportElevationMm === undefined && roomCaves.length) {
      const points = 'polygonMm' in draft ? draft.polygonMm : 'centerlineMm' in draft ? draft.centerlineMm
        : 'startMm' in draft ? [draft.startMm, draft.endMm] : 'positionMm' in draft ? [draft.positionMm] : []
      const matching = points.length ? roomCaves.filter(c => footprintInside(points, c.polygonMm, 'polygonMm' in draft)) : []
      if (matching.length > 1) {
        notifyToast('此处有多层洞腔，请在绘制选项中选择建造空间。', { tone: 'warning' })
        return
      }
      site = matching[0]?.id
    }
    const elevationMm = siteDatum(site)
    const visibility = 'public'
    switch (draft.tool) {
      case 'room': {
        if (draft.tower) {
          const tower = draft.tower
          const result = apply(() => store.addRoundTower({ ...tower, floorId, layerId: activeLayerId,
            name: `圆塔 ${floorProjection.plan.rooms.filter(room => room.tower).length + 1}`, spaceId: cliffId ?? site, supportElevationMm,
            wallStyle, floorMaterial: roomMaterial, visibility: defaultVisibility }))
          if (result) {
            markPlacement()
            selectNew('room', result.roomId)
            setRoofMode('exterior')
          }
          break
        }
        const name = practicing ? practiceRoomName(draft.polygonMm) : undefined
        const room = apply(() => store.addRoom({ floorId, layerId: activeLayerId, spaceId: cliffId ?? site, polygonMm: draft.polygonMm, supportElevationMm,
          name: name ?? `房间 ${floorProjection.plan.rooms.length + 1}`, floorMaterial: roomMaterial, wallStyle, visibility: defaultVisibility }))
        if (room) {
          markPlacement()
          selectNew('room', room.roomId)
        }
        break
      }
      case 'wall':
        selectNew('wall', apply(() => store.addWall({ floorId, layerId: activeLayerId, startMm: draft.startMm, endMm: draft.endMm,
          thicknessMm: draft.thicknessMm, style: wallStyle }, site)))
        break
      case 'door': case 'window': {
        const wall = floorView.walls.find(candidate => candidate.id === draft.wallId)
        if (!wall || isLayerLocked(doc, wall.layerId)) {
          notifyToast('目标墙体所属图层已锁定，无法安装门窗。', { tone: 'warning' })
          return
        }
        const usePreset = tool === draft.tool
        const preset = draft.tool === 'door' ? doorPreset : windowPreset
        const personalOpeningItem = usePreset ? findPersonalForOpeningRef(preset.assetRef) : undefined
        const embeddedOpening = personalOpeningItem ? buildEmbeddedFromPersonal(personalOpeningItem) : undefined
        const openingAssetRef = usePreset ? (embeddedOpening?.openingAssetRef ?? preset.assetRef ?? undefined) : undefined
        const openingPackId = openingAssetRef?.source === 'pack' ? openingAssetRef.packId : undefined
        const id = apply(() => store.addOpening(draft.wallId, {
          kind: draft.tool,
          centerOffsetMm: draft.centerOffsetMm,
          widthMm: usePreset ? Math.min(preset.widthMm, draft.widthMm) : draft.widthMm,
          ...(usePreset ? {
            heightMm: preset.heightMm,
            sillMm: preset.sillMm,
            style: preset.style,
            hingeSide: preset.hingeSide,
            swingDirection: preset.swingDirection,
            locked: preset.locked,
          } : {}),
          ...(openingAssetRef ? { assetRef: openingAssetRef } : {}),
          ...(openingPackId ? { packId: openingPackId } : {}),
          secret: (usePreset && preset.secret) || wallBordersSecret(wall, floorView.rooms),
        }, embeddedOpening?.assets))
        if (id) {
          if (usePreset && preset.assetEntryId) recordAssetCatalogUse(preset.assetEntryId)
          selectHit({ kind: 'opening', id, wallId: draft.wallId })
        }
        break
      }
      case 'terrain': case 'water': {
        let fluid: FluidSettingsV2 | undefined
        if (draft.tool === 'water') {
          const stroke = draft.riverStroke?.centerlineMm.length ? draft.riverStroke : undefined
          const mode = fluidMode === 'river' && !stroke ? 'still' : fluidMode
          fluid = { liquid: fluidLiquid, mode, bank: 'auto' }
          if (stroke) fluid = { ...fluid, footprint: 'stroke', centerlineMm: stroke.centerlineMm, widthMm: stroke.widthMm }
        }
        selectNew('terrainArea', apply(() => store.addTerrainArea({ floorId, layerId: activeLayerId, elevationMm, visibility, spaceId: cliffId, polygonMm: draft.polygonMm,
          kind: draft.tool === 'water' ? 'water' : 'ground', material: draft.tool === 'water' ? 'water-stream' : terrainMaterial,
          priority: 1 + view.terrainAreas.reduce((priority, area) => Math.max(priority, area.priority), 0),
          ...(fluid && (fluid.liquid !== 'water' || fluid.mode !== 'still') ? { fluid } : {}) }, site)))
        break
      }
      case 'road': case 'bridge': {
        const path: Omit<PathV2, 'id'> = { floorId, layerId: activeLayerId, visibility, kind: draft.tool, centerlineMm: draft.centerlineMm,
          widthMm: draft.widthMm, elevationMm: elevationMm + (draft.tool === 'bridge' ? 300 : 0),
          material: draft.tool === 'bridge' ? bridgeMaterial : roadMaterial }
        selectNew('path', apply(() => {
          if (gradeNewRoad && path.kind === 'road' && !site && ownsTerrain) {
            const publicView = filterWorldForAudience(store.getSnapshot(), 'player', floorId)
            const { heightfield } = gradeRoad(publicView, path, { shoulderMm: roadShoulder })
            if (heightfield) return store.addGradedRoad(path, heightfield, site)
          }
          return store.addPath(path, site)
        }))
        break
      }
      case 'stairs': case 'ramp': {
        const { fromElevationMm = elevationMm, toElevationMm = elevationMm + 1200, stepCount, railing, material: pathMaterial } = pathSettings
        selectNew('path', apply(() => store.addPath({ floorId, layerId: activeLayerId, kind: draft.pathKind, centerlineMm: draft.centerlineMm,
          widthMm: draft.widthMm, elevationMm: fromElevationMm, fromElevationMm, toElevationMm,
          ...(draft.pathKind === 'stairs' ? { stepCount } : {}), railing, material: pathMaterial, visibility }, site)))
        break
      }
      case 'prop':
        if (tokenStamp) placeToken(draft.positionMm, draft.rotationDeg, undefined, site)
        else if (armedAsset) placeArmedAsset(armedAsset, draft.positionMm, draft.rotationDeg, undefined, site)
        else if (furniture) placeFurniture(furniture, draft.positionMm, draft.rotationDeg, undefined, site)
        else placeProp(draft.positionMm, { ...buildCatalogProp(stamp), ...propSample, rotationDeg: draft.rotationDeg }, undefined, site)
        break
      case 'light': {
        const room = roomAt(authorizedView, draft.positionMm, site)
        selectNew('light', apply(() => store.addLight({
          ...airborne,
          floorId,
          layerId: resolveAssemblyLayerId(doc, room, activeLayerId),
          visibility: lightPreset.visibility,
          roomId: room?.id,
          color: lightPreset.color,
          positionMm: draft.positionMm,
          elevationMm: (room?.elevationMm ?? elevationMm) + lightPreset.elevationMm,
          radiusMm: lightPreset.radiusMm,
          intensity: lightPreset.intensity,
          ...(lightPreset.flicker > 0 ? { flicker: lightPreset.flicker } : {}),
        }, site)))
        break
      }
      case 'mask': {
        const id = apply(() => store.addPrivacyMask({ floorId, layerId: activeLayerId, polygonMm: draft.polygonMm,
          ...(site && { bottomElevationMm: elevationMm, topElevationMm: elevationMm + roomCaves.find(c => c.id === site)!.clearHeightMm }) }, site))
        if (id) selectNew('privacyMask', `${id}:0`)
        break
      }
      case 'decal': {
        const preset = getStoryDecalPreset(decalKind)
        const id = apply(() => store.addDecal({
          floorId,
          layerId: activeLayerId,
          kind: decalKind,
          positionMm: draft.positionMm,
          widthMm: Math.round(preset.defaultWidthMm * decalSizeScale),
          depthMm: Math.round(preset.defaultDepthMm * decalSizeScale),
          rotationDeg: decalRotationDeg,
          opacity: decalOpacity,
          ...(preset.defaultTint ? { tint: preset.defaultTint } : {}),
          seed: decalSeed,
          visibility: decalVisibility,
        }))
        if (id) {
          setDecalSeed(s => (s + 37) >>> 0)
          selectNew('decal', id)
        }
        break
      }
      case 'note-curve': {
        const labelText = noteCurveText.trim() || noteText.trim() || '地名标注'
        selectNew('note', apply(() => store.addNote({
          floorId,
          layerId: activeLayerId,
          positionMm: draft.positionMm,
          visibility: noteScope,
          kind: 'label',
          text: labelText,
          curvePointsMm: draft.curvePointsMm,
          labelStyle: noteLabelStyle,
          fontScale: noteLabelStyle === 'region' ? 1.25 : 1,
        }, site)))
        break
      }
      case 'note': {
        if (noteToolMode === 'pin') {
          const pinNum = nextEncounterPinNumber(store.getSnapshot(), floorId)
          selectNew('note', apply(() => store.addNote({
            floorId,
            layerId: activeLayerId,
            positionMm: draft.positionMm,
            visibility: noteScope,
            kind: 'note',
            title: noteText.trim() || `遭遇点 ${pinNum}`,
            text: noteText.trim() || '',
            pinNumber: pinNum,
            pinTone: notePinTone,
          }, site)))
        } else if (noteToolMode === 'curved-label') {
          const labelText = noteCurveText.trim() || noteText.trim() || '地名标注'
          selectNew('note', apply(() => store.addNote({
            floorId,
            layerId: activeLayerId,
            positionMm: draft.positionMm,
            visibility: noteScope,
            kind: 'label',
            text: labelText,
            labelStyle: noteLabelStyle,
            fontScale: noteLabelStyle === 'region' ? 1.25 : 1,
          }, site)))
        } else {
          selectNew('note', apply(() => store.addNote({ floorId, layerId: activeLayerId, positionMm: draft.positionMm,
            visibility: noteScope, kind: noteScope === 'gm' ? 'note' : 'label', text: noteText.trim() || '注记' }, site)))
        }
        break
      }
    }
  }

  function moveProp(id: Id, positionMm: PointMm) {
    if (!isGM) return
    const prop = view.props.find(prop => prop.id === id)
    if (!prop) return
    const previous = floorView.rooms.find(candidate => candidate.id === prop.roomId)
    const site = roomCaves.find(c => c.id === (prop.spaceId ?? previous?.spaceId))?.id ?? null
    const room = roomAt(authorizedView, positionMm, site)
    const previousRoom = previous ?? roomAt(authorizedView, prop.positionMm, site)
    const visibility = previousRoom?.visibility === 'gm' && room?.visibility !== 'gm' ? 'gm' : prop.visibility
    apply(() => store.updateProp(id, { positionMm, roomId: room?.id, visibility, layerId: resolveAssemblyLayerId(doc, room, prop.layerId) }))
  }

  async function refreshLibrary() {
    const revision = ++libraryRevision.current
    const items = await library.listAssets()
    if (revision === libraryRevision.current) setLibraryItems(current => !current.length && !items.length ? current : items)
  }

  useEffect(() => {
    // Reading the personal library also validates its embedded binaries.
    // Do this once on first use of a catalog, outside the opening viewport.
    if (!catalogActivated) return
    void refreshLibrary().catch(() => {})
    return () => { libraryRevision.current++ }
  }, [catalogActivated])

  async function savePersonalProp(prop: PropV2, previewAsset?: PersonalAssetBinaryV2) {
    const assets = store.getSnapshot().assets
    const modelAsset = libraryBinary(assets[prop.modelAssetId ?? ''])
    const textureAsset = libraryBinary(assets[prop.textureAssetId ?? ''])
    const { name, category, layer, sizeMm, volumeKind } = prop
    await library.saveAsset({ name, category, layer, sizeMm, volumeKind, modelAsset, textureAsset,
      ...(previewAsset ? { previewAsset } : {}),
      roles: prop.token ? ['token'] : ['prop'], tags: [],
      ...(prop.token && { tokenFootprint: prop.token.footprint }) })
    await refreshLibrary()
  }

  async function libraryAction(action: () => Promise<void>, label = '个人素材库') {
    setEditError(null)
    try { await action() } catch (error) { if (currentScope.current?.gm) setEditError(`${label} · ${detail(error)}`) }
  }

  async function refreshTemplates() {
    const revision = ++templateRevision.current
    const items = await templateStorage.listTemplates()
    if (revision === templateRevision.current) setTemplates(items)
  }

  useEffect(() => {
    if (!isGM || category !== 'houses' || templateItems) return
    let cancelled = false
    void refreshTemplates().catch(() => { if (!cancelled && currentScope.current?.gm) setEditError('无法读取模板库。') })
    return () => { cancelled = true }
  }, [isGM, category, templateItems])

  function changeTemplates(change: () => Promise<unknown>) {
    return libraryAction(async () => { await change(); await refreshTemplates() }, '模板库')
  }

  function saveGroupTemplate() {
    const name = selectedProp?.name || selectedNote?.title || (selectedLight ? '光源布景' : `布景（${movable.length} 项）`)
    void changeTemplates(() => templateStorage.saveTemplate(extractGroupTemplate(doc, activeFloor.id, movable, name)))
    setTab('inspect')
  }

  function stampTemplate(template: TemplateItemV2) {
    const { x, y, width, height } = activeFloor.boundsMm
    const center = editor.current?.getViewport().centerMm ?? { x: x + width / 2, y: y + height / 2 }
    const result = stampTemplateOntoStore(store, template, activeFloor.id, { x: Math.round(center.x), y: Math.round(center.y) }, quarterTurns)
    if (!result.ok) { setEditError('无法放入模板，请检查放置位置和图层锁定状态。'); return }
    setEditError(null)
    setSelectedItems(result.roomId ? [{ kind: 'room', id: result.roomId }] : result.addedRefs)
    chooseTool('select')
  }

  async function exportTemplates() {
    const bytes = exportTemplateLibraryZip(await templateStorage.listTemplates())
    const { downloadBlob } = await import('./StudioModals.js')
    downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), '房间与布景.sceneweave-templates.zip')
  }

  async function importTemplates(file: File) {
    if (file.size > ARCHIVE_LIMITS.compressedBytes) throw new Error('模板库 ZIP 文件过大。')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let items: TemplateItemV2[]
    try { items = importTemplateLibraryZip(bytes) }
    catch { throw new Error('无法读取模板库，请选择完整的模板库 ZIP 文件。') }
    await templateStorage.importMany(items)
  }

  // Attach media and its owner in one undo step. A rejected edit discards the staged assets.
  function commitAssetEdit<T>(edit: (draft: WorldStore) => T | null): T {
    const draft = new WorldStore(store.getSnapshot())
    const result = edit(draft)
    if (result == null || result === false) throw new Error(draft.getLastError() ?? '无法应用素材编辑。')
    if (!store.replaceDocument(draft.getSnapshot(), { checkSupport: true })) throw new Error(store.getLastError() ?? '无法应用素材编辑。')
    return result
  }

  function placeLibraryItem(item: PersonalAssetItemV2) {
    apply(() => {
      const position = placementCenter()
      let placement = createPropAndAssetsFromPersonalItem(item, activeFloor.id, position)
      if (placement.assets.some(asset => {
        const existing = doc.assets[asset.id]
        return existing && (existing.dataUrl !== asset.dataUrl || existing.mimeType !== asset.mimeType
          || existing.pixelWidth !== asset.pixelWidth || existing.pixelHeight !== asset.pixelHeight)
      })) placement = createPropAndAssetsFromPersonalItem(item, activeFloor.id, position, crypto.randomUUID())
      const room = roomAt(authorizedView, position)
      const id = commitAssetEdit(draft => {
        for (const asset of placement.assets) if (!doc.assets[asset.id] && !draft.upsertAsset(asset)) return null
        return draft.addProp({ ...placement.prop, ...airborne, layerId: resolveAssemblyLayerId(doc, room, activeLayerId), id: crypto.randomUUID(),
          roomId: room?.id, elevationMm: room?.elevationMm ?? activeFloor.elevationMm })
      })
      recordAssetCatalogUse(`personal:${item.id}`)
      selectNew('prop', id)
      chooseTool('select')
    })
  }

  async function importProp(file: File, kind: 'model' | 'image', longestSideMm: number, asToken: boolean) {
    if (!isGM || importing) return
    const importedOn = activeFloor.id
    setImporting(true)
    setEditError(null)
    try {
      const { asset, sizeMm: originalSize, volumeKind, rawBytes } = await readPropFile(file, kind)
      const factor = longestSideMm / Math.max(originalSize.width, originalSize.depth, kind === 'model' ? originalSize.height : 0)
      const sizeMm = {
        width: Math.max(1, Math.round(originalSize.width * factor)),
        depth: Math.max(1, Math.round(originalSize.depth * factor)),
        height: Math.max(1, Math.round(originalSize.height * factor)),
      }
      const scope = currentScope.current
      if (!scope) return
      if (!scope.gm || scope.floor !== importedOn) throw new Error('导入已取消。请在要放置物件的楼层使用主持人视角。')
      const currentView = filterWorldForAudience(store.getSnapshot(), 'gm', importedOn)
      const positionMm = placementCenter()
      const room = roomAt(currentView, positionMm)
      const prop: PropV2 = { ...airborne, id: crypto.randomUUID(), floorId: importedOn, layerId: resolveAssemblyLayerId(doc, room, activeLayerId), positionMm, roomId: room?.id,
        name: file.name.replace(/\.[^.]*$/, '') || '导入物件', category: 'generic', sizeMm, volumeKind,
        elevationMm: room?.elevationMm ?? currentView.floor.elevationMm, rotationDeg: 0, layer: 'object', visibility: room?.visibility ?? 'public',
        ...(asToken && { token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } }),
      }
      let bakeError: string | undefined
      let texture: EmbeddedAssetV2 | undefined
      let cardPreview: PersonalAssetBinaryV2 | undefined
      if (kind === 'model') {
        prop.modelAssetId = asset.id
        if (rawBytes) {
          try {
            const baked = await bakePersonalModelThumbnails(rawBytes)
            if (baked.topDown) texture = { id: crypto.randomUUID(), ...baked.topDown }
            cardPreview = baked.cardPreview
          } catch (error) {
            bakeError = detail(error)
          }
        }
        if (!texture && (show3D || asToken)) {
          try { texture = await bakeImportedModel(prop, { ...currentView, assets: { ...currentView.assets, [asset.id]: asset } }) }
          catch (error) { bakeError = detail(error) }
        }
        if (!currentScope.current?.gm || currentScope.current.floor !== importedOn) return
        if (texture) prop.textureAssetId = texture.id
      } else prop.textureAssetId = asset.id
      const id = texture ? commitAssetEdit(draft => {
        if (!draft.upsertAsset(texture)) return null
        return draft.addProp(prop, asset)
      }) : apply(() => store.addProp(prop, asset))
      if (!id) return
      selectNew('prop', id)
      if (saveToLibrary) await libraryAction(() => savePersonalProp(prop, cardPreview))
      if (bakeError && !texture) notifyToast(`模型已导入，俯视图未生成 · ${bakeError}`, { tone: 'warning' })
      chooseTool('select')
    } catch (error) {
      if (currentScope.current) setEditError(`无法导入物件 · ${detail(error)}`)
    } finally {
      if (currentScope.current) setImporting(false)
    }
  }

  // The editor commits one store command on release. In split view, mirror only the presentation during the drag.
  function bootDrag(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (viewMode !== 'split' || planSlice?.readOnly || !isGM || editingSightlines || tool !== 'select' || !event.isPrimary || event.button !== 0 || !runtime || !editor.current) return
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      mmPerPixel: 1000 / editor.current.getViewport().zoomPxPerM, engine: runtime.engine, root: runtime.engine.getViewportRoot() }
  }

  function updateDrag(event: ReactPointerEvent<HTMLCanvasElement>) {
    const preview = drag.current
    if (!preview?.node || !preview.origin || !preview.id || preview.pointerId !== event.pointerId
      || preview.root !== preview.engine.getViewportRoot()) return
    const dx = event.clientX - preview.x
    const dy = event.clientY - preview.y
    if (Math.hypot(dx, dy) <= 3 && preview.node.position.x === preview.origin.x / 1000 && preview.node.position.z === preview.origin.y / 1000) return
    preview.node.position.x = Math.round(preview.origin.x + dx * preview.mmPerPixel) / 1000
    preview.node.position.z = Math.round(preview.origin.y + dy * preview.mmPerPixel) / 1000
    preview.engine.nudgePropTransform(preview.id, {})
  }

  function stopDrag(event?: ReactPointerEvent<HTMLCanvasElement>) {
    const preview = drag.current
    if (!preview || (event && preview.pointerId !== event.pointerId)) return
    drag.current = null
    if (!preview.node || !preview.origin || !preview.id || preview.root !== preview.engine.getViewportRoot()) return
    preview.node.position.x = preview.origin.x / 1000
    preview.node.position.z = preview.origin.y / 1000
    preview.engine.nudgePropTransform(preview.id, {})
  }

  function beginThreeDrag(event: ReactPointerEvent<HTMLDivElement>) {
    threePress.current = null
    if (preparing || event.altKey || nav.space.current || orthoPreview) return
    if (drawing3D && tool === 'terrain-sculpt' && (dragTerrain || event.shiftKey || event.altKey)) return
    if (drawing3D && !nav.space.current && !event.shiftKey && !modal && event.isPrimary && event.button === 0) {
      threePress.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      return
    }
    if (!isGM || !runtime || !selectedProp || selectedLocked || nav.space.current || !event.isPrimary || event.button !== 0 || threeDrag.current) return
    if (!event.shiftKey && (tool !== 'select' || runtime.engine.pickEntityAt(event.clientX, event.clientY) !== selectedProp.id)) return
    const root = runtime.engine.getViewportRoot()
    const node = propNode(root, selectedProp.id)
    if (!root || !node) return
    const anchorMm = pointOnPropPlane(runtime, event, node.position.y)
    if (!anchorMm) return
    event.preventDefault()
    event.stopPropagation()
    const host = event.currentTarget
    host.setPointerCapture(event.pointerId)
    threeDrag.current = { runtime, root, node, host, anchorMm, pointerId: event.pointerId,
      prop: selectedProp, positionMm: selectedProp.positionMm }
  }

  function updateThreeDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const tap = threePress.current
    if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 5) threePress.current = null
    const preview = threeDrag.current
    if (!preview || preview.pointerId !== event.pointerId || preview.root !== preview.runtime.engine.getViewportRoot()) return
    const pointer = pointOnPropPlane(preview.runtime, event, preview.node.position.y)
    if (!pointer) return
    preview.positionMm = {
      x: preview.prop.positionMm.x + pointer.x - preview.anchorMm.x,
      y: preview.prop.positionMm.y + pointer.y - preview.anchorMm.y,
    }
    preview.node.position.x = preview.positionMm.x / 1000
    preview.node.position.z = preview.positionMm.y / 1000
    preview.runtime.engine.nudgePropTransform(preview.prop.id, {})
    const reason = checks?.point({ ...preview.prop, positionMm: preview.positionMm })
    setBlocked3D(reason)
    preview.runtime.engine.setPlacementPreview(reason ? {
      kind: 'prop', sizeMm: preview.prop.sizeMm, scale: preview.prop.scale, invalid: true,
      placement: { kind: 'ground', positionMm: preview.positionMm, elevationMm: preview.prop.elevationMm,
        worldElevationMm: Math.round(preview.node.position.y * 1000), rotationDeg: preview.prop.rotationDeg },
    } : null)
  }

  function stopThreeDrag(event?: ReactPointerEvent<HTMLDivElement>, commit = false) {
    const tap = threePress.current
    threePress.current = null
    if (commit && tap && event?.pointerId === tap.id && drawing3D && runtime && !modal && applied.current?.view === view) {
      placeInScene(event, runtime)
      return
    }
    const preview = threeDrag.current
    if (!preview || (event && preview.pointerId !== event.pointerId)) return
    threeDrag.current = null
    setBlocked3D(undefined)
    preview.runtime.engine.setPlacementPreview(null)
    if (preview.host.hasPointerCapture(preview.pointerId)) preview.host.releasePointerCapture(preview.pointerId)
    if (preview.root !== preview.runtime.engine.getViewportRoot()) return
    preview.node.position.x = preview.prop.positionMm.x / 1000
    preview.node.position.z = preview.prop.positionMm.y / 1000
    preview.runtime.engine.nudgePropTransform(preview.prop.id, {})
    if (commit && (preview.positionMm.x !== preview.prop.positionMm.x || preview.positionMm.y !== preview.prop.positionMm.y)) {
      moveProp(preview.prop.id, preview.positionMm)
    }
  }

  function pickInScene(event: Pick<PointerEvent, 'clientX' | 'clientY'>, current: ThreeRuntime) {
    return current.engine.pickPlacement(event.clientX, event.clientY, {
      previewVoid: tool === 'prop' || tool === 'room',
      sculpt: tool === 'terrain-sculpt',
      mode: tool === 'prop' && !furniture ? placementMode : 'ground',
      sizeMm: previewSize,
      rotationDeg: propSample.rotationDeg,
    })
  }

  function checkSceneTarget(target: NonNullable<ReturnType<typeof pickInScene>>) {
    if (target.void && !(tool === 'prop' && allowAirborne)) return NO_SUPPORT_PLANE
    if (tool === 'prop' && !allowAirborne && target.kind !== 'wall') {
      return checks?.point({ ...buildCatalogProp(stamp), ...propSample, id: '', floorId: activeFloor.id,
        positionMm: target.positionMm, roomId: target.roomId, spaceId: target.site ?? undefined,
        // The triangulated terrain may differ from the millimetre heightfield
        // between samples. Use the same datum as the command on natural ground.
        elevationMm: target.kind === 'ground' ? target.elevationMm : target.worldElevationMm,
        supportElevationMm: target.kind === 'surface' ? target.worldElevationMm : undefined }, target.kind === 'ground')
    }
    if (tool === 'room' && corner && shapeMode === 'rect') {
      const end = target.positionMm
      return checks?.placement({ tool: 'room', polygonMm: [corner, { x: end.x, y: corner.y }, end, { x: corner.x, y: end.y }] },
        cornerSupport.current ?? siteDatum(target.site), target.site ?? undefined, false)
    }
  }

  function sceneCorner(positionMm: PointMm, bypass: boolean) {
    return bypass || snapMode === 'free' ? positionMm
      : step === 'cell' ? snapToBoardMm(positionMm, grid) : snapPointMm(positionMm, snapMm, grid.originMm)
  }

  const drawPlacementPreview = useEffectEvent((current: ThreeRuntime) => {
    const event = hover3D.current
    const target = event && applied.current?.view === view ? pickInScene(event, current) : null
    const error = target ? checkSceneTarget(target) : undefined
    setBlocked3D(error)
    if (!target || !event || !drawing3D || modal) return current.engine.setPlacementPreview(null)
    if (tool === 'prop') {
      current.engine.setPlacementPreview({
        kind: 'prop', placement: target, sizeMm: previewSize, parts: furniture?.parts, invalid: !!error,
        footprintMm: tokenStamp ? getTokenFootprintMm(tokenStamp, grid) : undefined,
      })
    } else if (tool === 'room' || tool === 'terrain' || tool === 'water') {
      const endMm = sceneCorner(target.positionMm, event.altKey)
      current.engine.setPlacementPreview({ kind: 'rectangle', tool, startMm: corner ?? endMm, endMm, worldElevationMm: target.worldElevationMm, invalid: !!error })
    }
  })

  useLayoutEffect(() => {
    const host = threeHost.current
    if (!host || !runtime || !drawing3D || modal || tool === 'terrain-sculpt') {
      hover3D.current = null
      return
    }
    let frame = 0
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        drawPlacementPreview(runtime)
      })
    }
    const clear = () => {
      hover3D.current = null
      setBlocked3D(undefined)
      runtime.engine.setPlacementPreview(null)
    }
    const move = (event: PointerEvent) => {
      if (event.buttons || !event.isPrimary || event.pointerType === 'touch') return clear()
      hover3D.current = { clientX: event.clientX, clientY: event.clientY, altKey: event.altKey }
      schedule()
    }
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerdown', clear)
    host.addEventListener('pointerleave', clear)
    host.addEventListener('pointercancel', clear)
    host.addEventListener('wheel', clear)
    window.addEventListener('blur', clear)
    if (hover3D.current) schedule()
    return () => {
      cancelAnimationFrame(frame)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerdown', clear)
      host.removeEventListener('pointerleave', clear)
      host.removeEventListener('pointercancel', clear)
      host.removeEventListener('wheel', clear)
      window.removeEventListener('blur', clear)
      setBlocked3D(undefined)
      runtime.engine.setPlacementPreview(null)
    }
  }, [runtime, drawing3D, modal, view, tool, corner, propSample, personalStamp, stamp, armedAsset, tokenStamp, furniture, placementMode, step, snapMode, camera, allowAirborne])

  function placeInScene(event: ReactPointerEvent<HTMLDivElement>, current: ThreeRuntime) {
    const target = pickInScene(event, current)
    if (!target) {
      let reason = '这里没有可用的放置面。可转动视角，或切换到剖切查看室内。'
      const root = current.engine.getViewportRoot()
      const host = threeHost.current
      if (root && host) {
        const rect = host.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          const pointer = new current.three.Vector2(
            (event.clientX - rect.left) / rect.width * 2 - 1,
            1 - (event.clientY - rect.top) / rect.height * 2,
          )
          const raycaster = new current.three.Raycaster()
          raycaster.setFromCamera(pointer, current.engine.getViewportCamera())
          const resolution = current.resolveSurfacePlacementWithReason(raycaster, root, view, undefined, {
            sculpt: tool === 'terrain-sculpt',
            mode: tool === 'prop' && !furniture ? placementMode : 'ground',
            sizeMm: previewSize,
            rotationDeg: propSample.rotationDeg,
          })
          if (resolution.reason) reason = resolution.reason
        }
      }
      notifyToast(reason, { tone: 'warning' })
      return
    }
    const reason = checkSceneTarget(target)
    if (reason) return notifyToast(reason, { tone: 'warning' })
    const { positionMm, roomId, rotationDeg = 0, site } = target
    const support = target.kind === 'surface' && !allowAirborne
      ? { supportElevationMm: target.worldElevationMm, spaceId: site ?? undefined }
      : target.kind === 'ground' && !site && !roomId
      ? escarpmentPlacementSupport(view, scene, { ...positionMm, elevationMm: target.worldElevationMm }, target.targetId)
      : undefined
    const supportElevationMm = support?.supportElevationMm
    const ownerId = support?.spaceId
    if (tool === 'prop') {
      const room = authorizedView.rooms.find(item => item.id === roomId)
        ?? (supportElevationMm === undefined ? roomAt(authorizedView, positionMm, site) : undefined)
      // A hosted room's projected datum already includes its foundation lift.
      // The stored prop follows that room on the next projection.
      const lifted = room && activeFloor.surfaceHostFloorId ? view.rooms.find(r => r.id === room.id) : undefined
      const elevationMm = allowAirborne || target.kind === 'surface' || target.kind === 'wall' ? target.worldElevationMm
        : supportElevationMm !== undefined ? activeFloor.elevationMm
        : target.elevationMm - (room && lifted ? lifted.elevationMm - room.elevationMm : 0)
      pickedGround.current = target.kind === 'ground'
      try {
        if (tokenStamp) placeToken(positionMm, rotationDeg, elevationMm, site, support)
        else if (armedAsset) placeArmedAsset(armedAsset, positionMm, rotationDeg, elevationMm, site, support)
        else if (furniture) placeFurniture(furniture, positionMm, rotationDeg, elevationMm, site, support)
        else selectPlacedProp(apply(() => store.addProp({ ...buildCatalogProp(stamp), ...propSample, ...airborne, positionMm, rotationDeg, roomId: room?.id,
          ...(target.kind === 'wall' && !allowAirborne && { autoMount: true }),
          floorId: activeFloor.id, layerId: resolveAssemblyLayerId(doc, room, activeLayerId), elevationMm, supportElevationMm, spaceId: ownerId, visibility: room?.visibility ?? 'public' }, undefined, site)))
      } finally { pickedGround.current = false }
    } else if (tool === 'terrain-sculpt') {
      const stroke = beginTerrainStroke(sculptFloor, positionMm, sculpt)
      if (stroke.draft === stroke.base) {
        notifyToast('本次笔刷未引起地形高度变化（斜坡/悬崖需按住拖出方向）。', { tone: 'info' })
      } else {
        commitHeightfield(stroke.draft, stroke.landform)
      }
    } else if (tool === 'room' || tool === 'terrain' || tool === 'water') {
      const point = sceneCorner(positionMm, event.altKey)
      if (!corner) {
        cornerSite.current = site
        cornerSupport.current = supportElevationMm
        cornerCliff.current = ownerId
        setCorner(point)
        setEditError(null)
        return
      }
      if (site !== cornerSite.current) {
        notifyToast('请在同一地表或洞腔中选择两个角点。', { tone: 'warning' })
        return
      }
      if (tool === 'room' && shapeMode === 'circle') {
        if (point.x === corner.x && point.y === corner.y) return
        createDraft(roundTowerDraft(corner, point), site, cornerSupport.current, cornerCliff.current ?? ownerId)
        setCorner(null)
        return
      }
      if (point.x === corner.x || point.y === corner.y) {
        notifyToast('请点击矩形的另一对角。', { tone: 'warning' })
        return
      }
      createDraft({ tool, polygonMm: [corner, { x: point.x, y: corner.y }, point, { x: corner.x, y: point.y }] }, site, cornerSupport.current, cornerCliff.current ?? ownerId)
      setCorner(null)
    }
  }

  const [planLayers] = useState(() => new PlanLayerCache2D())
  const editorCallbacks = useRef<Canvas2DEditorOptions>({ autoExpandBounds: true, cssSized: true, planLayers })
  useLayoutEffect(() => () => planLayers.clear(), [planLayers, runtimeScope, activeFloor.id])
  useEffect(() => {
    if (show2D) return
    const timer = window.setTimeout(() => planLayers.clear(), 60_000)
    return () => window.clearTimeout(timer)
  }, [planLayers, show2D])
  const onThreeSelection = useRef<(hit: HitResult2D | null, pick?: PickResult3D, additive?: boolean) => void>(() => {})
  useLayoutEffect(() => {
    const header = toolbar.current
    const workspace = header?.parentElement
    if (!header || !workspace) return
    const update = () => {
      if (!header.offsetHeight) return
      const top = `${header.offsetTop + header.offsetHeight + 6}px`
      workspace.style.setProperty('--sw-top', top)
      workspace.style.setProperty('--sw-viewport-hud-top', top)
    }
    const observer = new ResizeObserver(update)
    observer.observe(header)
    return () => observer.disconnect()
  }, [viewMode, saveStatus.kind, audience])

  useLayoutEffect(() => {
    // A newly mounted inspector starts at zero. Calling scrollTo (or even
    // reading scrollTop) here forces layout before the canvas can paint.
    const body = drawerBody.current
    if (body && scrolledBodies.delete(body)) body.scrollTo({ top: 0 })
  }, [hit?.kind, hit?.id])

  useLayoutEffect(() => {
    currentScope.current = { gm: isGM, floor: activeFloor.id, show3D }
    function editGeometry(command: () => unknown) {
      if (isGM && !modal) apply(command)
    }
    // The mounted editor keeps this object. Refresh its handlers without interrupting a pointer gesture.
    Object.assign(editorCallbacks.current, {
      isSelectionLocked: item => isGroupLocked(item) || planSelectionCovered(planSlice, view, [item]),
      onDistrictPointer: districtEdit.pointer,
      onSelect(next) {
        const preview = drag.current
        const prop = preview && next?.kind === 'prop' && view.props.find(item => item.id === next.id)
        if (preview && prop && !groupLocked('props') && !isLayerLocked(doc, prop.layerId)) {
          preview.node = propNode(preview.root, prop.id)
          preview.id = prop.id
          preview.origin = prop.positionMm
        }
        inspectHit(next)
      },
      onSelectionChange: items => setSelectedItems(items.length === 1 ? [districtSelection(items[0])] : items),
      onSelectEscarpment: id => { if (isGM && !modal) selectEscarpment(id) },
      onPointDraftChange: setPointDraft,
      onDrawingError: message => notifyToast(message, { tone: 'warning' }),
      onCheckPlacement: draft => checks?.placement(draft, siteDatum(buildSpaceId), buildSpaceId ?? undefined, allowAirborne),
      onCheckMove: checks?.move,
      onCreate: createDraft, onMoveProp: moveProp,
      onCreateWallChain: ({ pointsMm, thicknessMm }) => editGeometry(() => {
        const ids = store.addWallChain({ floorId: activeFloor.id, pointsMm, thicknessMm, style: wallStyle, layerId: activeLayerId }, buildSpaceId)
        if (ids.length) selectNew('wall', ids[ids.length - 1])
        return ids.length > 0
      }),
      onReshapeRoom: (id, polygonMm) => editGeometry(() => store.reshapeRoom(id, polygonMm)),
      onMoveRoom: (id, deltaMm) => editGeometry(() => store.moveRoom(id, deltaMm)),
      onUpdateWallGeometry: (id, patch) => editGeometry(() => store.updateWallGeometry(id, patch)),
      onMoveWall: (id, deltaMm) => editGeometry(() => store.moveWall(id, deltaMm)),
      onUpdateOpeningGeometry: (wallId, id, patch) => {
        if (!isGM || modal) return
        const derived = findDerivedOpeningRecord(id)
        if (derived) {
          pinAndSelectOpening(derived, patch)
          return
        }
        editGeometry(() => store.updateOpening(wallId, id, patch))
      },
      onUpdateTerrainPolygon: (id, polygonMm) => editGeometry(() => store.updateTerrainArea(id, { polygonMm })),
      resizeTerrainEdge: id => isGM && !!doc.districts?.some(d => d.areaId === id),
      onMoveTerrainArea: (id, deltaMm) => editGeometry(() => store.moveTerrainArea(id, deltaMm)),
      onEditFluid: (id, patch) => {
        if (editingFluid && fluidEdit?.areaId === id) editFluid(id, patch)
      },
      onUpdatePathPoints: (id, centerlineMm) => {
        if (!isGM || modal) return false
        const derived = findDerivedPathRecord(id)
        if (derived) return pinAndSelectPath(derived, { centerlineMm })
        if (!apply(() => store.updatePath(id, { centerlineMm }))) return false
        if (isPathTool(tool)) selectNew('path', id)
        return true
      },
      onMovePath: (id, deltaMm) => {
        if (!isGM || modal) return
        const derived = findDerivedPathRecord(id)
        if (derived) {
          const viewPath = view.paths.find(p => p.id === id)
          if (viewPath) {
            const centerlineMm = viewPath.centerlineMm.map(pt => ({
              x: Math.round(pt.x + deltaMm.x),
              y: Math.round(pt.y + deltaMm.y),
            }))
            pinAndSelectPath(derived, { centerlineMm })
          }
          return
        }
        editGeometry(() => store.movePath(id, deltaMm))
      },
      onUpdatePrivacyMaskPolygon: (id, polygonMm) => editGeometry(() => {
        const current = store.getSnapshot()
        const index = current.privacyMasks.findIndex(mask => mask.id === id && mask.floorId === activeFloor.id)
        if (index < 0) return false
        const privacyMasks = current.privacyMasks.with(index, { ...current.privacyMasks[index], polygonMm })
        return store.replaceDocument({ ...current, privacyMasks })
      }),
      onMovePrivacyMask: (id, deltaMm) => editGeometry(() => store.movePrivacyMask(id, deltaMm)),
      onTransformProp: (id, patch) => editGeometry(() => store.updateProp(id, patch)),
      onScatterProps: placements => {
        if (!isGM || modal) return
        if (!placements.length) {
          notifyToast('当前笔刷范围内没有满足净距的空位可放置物件。', { tone: 'warning' })
          return
        }
        apply(() => {
          let lastSeed: number | undefined
          const items = placements.map(({ variantIndex, positionMm, rotationDeg, scale }) => {
            const room = roomAt(authorizedView, positionMm, buildSpaceId)
            const choices = FILL_VARIANT_SEEDS.filter(seed => seed !== lastSeed)
            const hash = Math.imul(positionMm.x, 0x1f123bb5) ^ Math.imul(positionMm.y, 0x5f356495)
            const modelSeed = choices[(hash >>> 0) % choices.length]
            lastSeed = modelSeed
            return { ...scatterStamps[variantIndex], ...airborne, floorId: activeFloor.id, layerId: resolveAssemblyLayerId(doc, room, activeLayerId), roomId: room?.id,
              elevationMm: room?.elevationMm ?? siteDatum(buildSpaceId), positionMm, rotationDeg, scale, modelSeed }
          })
          return store.addPropsBatch(items, { site: buildSpaceId }).length > 0
        })
      },
      onCommitHeightfield: commitHeightfield,
      onTerrainReading: readTerrain,
      onTerrainPreview(preview) {
        if (show3D && isGM && tool === 'terrain-sculpt' && !modal) {
          runtime?.engine.setTerrainPreview({ brush: sculpt, analysis, ...preview })
        }
      },
      onPreviewEnvironmentStroke(stroke) {
        if (show3D && isGM) runtime?.engine.previewEnvironment(stroke)
      },
      onCommitEnvironmentStroke(floorId, stroke) {
        if (!editingLocal || floorId !== activeFloor.id) return
        const paint = activeFloor.environmentPaint ?? []
        if (paint.length >= MAX_NATURAL_STROKES) {
          notifyToast('当前楼层的环境笔画已满。', { tone: 'warning' })
          return
        }
        return apply(() => store.setEnvironmentPaint(floorId, [...paint, stroke])) === true
      },
      onCommitNaturalStroke(floorId, stroke) {
        if (!editingNature || floorId !== activeFloor.id) return
        editNaturalSurface(nature => {
          if (nature.strokes.length < MAX_NATURAL_STROKES) return { ...nature, strokes: [...nature.strokes, stroke] }
          notifyToast('地表笔画已满。可撤销或清空局部笔画后继续绘制。', { tone: 'warning' })
          return nature
        })
      },
      onAddPropSightline(propId, segment) {
        if (!editingSightlines || modal || sightlineEditPropId !== propId) return
        const prop = store.getSnapshot().props.find(item => item.id === propId)
        if (prop) apply(() => store.setPropSightlines(propId, [...(prop.sightlineSegmentsMm ?? []), segment]))
      },
      onBatchMove(items, deltaMm) {
        const refs = items.filter(isMovable)
        if (isGM && !modal && refs.length) apply(() => store.batchMoveEntities(activeFloor.id, refs, deltaMm))
      },
      onMoveDecals(ids, deltaMm) {
        if (isGM && !modal && ids.length) apply(() => store.moveDecals(activeFloor.id, ids, deltaMm))
      },
      onContextMenu(info) {
        if (!isGM || modal || planSlice?.readOnly) return
        setEyedropperActive(false)
        setEyedropperHover(null)
        if (!info.hit || !visibleSelection.some(item => item.kind === info.hit?.kind && item.id === info.hit.id)) selectHit(info.hit)
        setContextMenu(info)
      },
      onOverlapCycle(info) {
        if (!isGM || modal) return
        selectHit(info.hit)
        const desc = describeHit2D(view, info.hit, doc.districts)
        notifyToast(`${info.index + 1}/${info.total} · ${desc.title}（${desc.kindLabel}）`, { tone: 'info' })
      },
      onEyedropperHover(info) {
        if (!info || !isGM || modal) {
          setEyedropperHover(null)
          return
        }
        const sample = sampleEyedropperTarget(view, info.hit, doc.districts)
        if (sample) {
          setEyedropperHover({ clientX: info.clientX, clientY: info.clientY, label: sample.label })
        } else {
          setEyedropperHover({ clientX: info.clientX, clientY: info.clientY, label: '空白处（无样式可吸取）' })
        }
      },
      onEyedropperPick(info) {
        if (!isGM || modal) return
        applyEyedropperHit(info.hit)
      },
      onEyedropperCancel() {
        setEyedropperActive(false)
        setEyedropperHover(null)
      },
    } satisfies Editor2DCallbacks)
    onSpatialPick.current = (kind, id) => {
      if (!isGM || tool !== 'select') return
      if (kind === 'escarpment') selectEscarpment(id)
      else openSpatialTool(kind, id)
    }
    onThreeSelection.current = (hit, pick, additive) => {
      if (isGM && additive) {
        setFocusedDetail(undefined)
        const items = togglePlanSelection(visibleSelection, hit)
        setSelectedItems(items)
        inspectHit(items.at(-1) ?? null)
        return
      }
      if (isGM && hit?.kind === 'room' && pick?.edgeIndex != null) {
        setFocusedDetail({ roomId: hit.id, mode: pick.attachmentId ? 'attachment' : 'face',
          edgeIndex: pick.edgeIndex, attachmentId: pick.attachmentId })
        setTab('inspect')
      } else setFocusedDetail(undefined)
      selectHit(hit)
    }
    return () => { currentScope.current = null }
  })

  const drawingShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!isGM || !show2D || observingPlan || contextMenu || popoverOpen || inControl(event) || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
    if (event.shiftKey || modal) return
    const upper = event.key.toUpperCase()
    const entry = railTools.find(item => item.key === upper)
    if (!entry) return
    event.preventDefault()
    if (!event.repeat) chooseRailTool(entry.tool)
    setContextMenu(null)
  })

  // Capture before setTool, setView or dispose can clear this editor. Only GM drafts
  // are kept. The two audiences also keep independent zoom and camera centres.
  const viewScope = JSON.stringify([floorView.sourceId, activeFloor.id, audience])
  const draftScope = JSON.stringify([floorView.sourceId, activeFloor.id, activeLayerId])
  const draftMode = tool === 'wall' ? wallMode : shapeMode
  useLayoutEffect(() => {
    if (!show2D) return
    return () => {
      if (editor.current) {
        lastViewport.current = { scope: viewScope, plan: editor.current.getViewport() }
        session.rememberView(viewScope, editor.current)
      }
    }
  }, [session, show2D, viewScope, extensionHost])
  useLayoutEffect(() => {
    if (!show2D || !isGM) return
    return () => {
      if (!editor.current) return
      session.pause(draftScope, editor.current, activeLayerId, draftIntent)
      // Terrain and districts can share a tool and shape, but never a live brush gesture.
      if (canvasTool === 'terrain' && draftMode !== 'polygon') editor.current.cancelDraft()
    }
  }, [session, show2D, isGM, draftScope, activeLayerId, canvasTool, draftMode, draftIntent, extensionHost])

  const createPlanEditor = useEffectEvent((element: HTMLCanvasElement) => {
    const options = Object.assign(editorCallbacks.current, { surfaceTheme: uiTheme })
    return new SceneweaveCanvas2DEditor(element, options)
  })

  useLayoutEffect(() => {
    if (!show2D || !canvas.current) return
    const onDrawingKey = (event: KeyboardEvent) => drawingShortcut(event)
    window.addEventListener('keydown', onDrawingKey, true)
    const instance = createPlanEditor(canvas.current)
    const cancel = () => stopDrag()
    editor.current = instance
    const detachOverlays = extensionHost.attachCanvas(instance)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', onDrawingKey, true)
      cancel()
      detachOverlays()
      instance.dispose()
      editor.current = null
      setPointDraft(null)
    }
  }, [show2D, audience, extensionHost])

  useEffect(() => {
    (editor.current as { setSurfaceTheme?: (theme: UiTheme) => void } | null)?.setSurfaceTheme?.(uiTheme)
  }, [uiTheme, show2D])

  useLayoutEffect(() => {
    // The editor applies layer visibility itself. Keep all authorized walls available for shared-wall alignment.
    // Only lend the GM canvas the current pose/personal image until the first stamp commits its assets.
    let preview: EmbeddedAssetV2 | undefined
    if (audience === 'gm' && tool === 'prop') {
      if (pose && !Object.hasOwn(floorView.assets, pose.textureAssetId)) {
        preview = tokenStamp?.assets.find(asset => asset.id === pose.textureAssetId)
      } else if (armedAsset?.source === 'personal' && armedAsset.personalItemId) {
        const personal = personalStamp
        const previewId = `personal-preview-${armedAsset.personalItemId}`
        if (personal?.textureAsset && !Object.hasOwn(floorView.assets, previewId)) {
          preview = { id: previewId, ...personal.textureAsset }
        }
      }
    }
    const editorView = preview ? { ...floorView, assets: { ...floorView.assets, [preview.id]: preview } } : floorView
    const scoped = audience === 'gm' && tool === 'terrain-sculpt' && sculptFloor !== activeFloor
      ? { ...editorView, floor: { ...editorView.floor, boundsMm: sculptFloor.boundsMm } } : editorView
    editor.current?.setView(previewFloor === floorView ? scoped : previewFloor, audience === 'gm' ? doc.privacyMasks : undefined, planScene, planSlice)
  }, [show2D, floorView, previewFloor, planScene, planSlice, audience, doc.privacyMasks, extensionHost, tool, pose, tokenStamp, armedAsset, personalStamp, sculptFloor, activeFloor, lockedGroups])

  useLayoutEffect(() => {
    editor.current?.setDistrictEdit(districtEdit.preview?.overlay)
  }, [show2D, audience, extensionHost, districtEdit.preview])

  useLayoutEffect(() => {
    editor.current?.setOnionSkin(onionSkinConfig)
  }, [show2D, audience, extensionHost, onionSkinConfig])

  useLayoutEffect(() => {
    editor.current?.setEyedropperActive(isGM && show2D && eyedropperActive && !modal)
  }, [isGM, show2D, eyedropperActive, modal, audience, extensionHost])

  useLayoutEffect(() => {
    if (!show2D || !editor.current) return
    const focus = fromSandTable.current
    fromSandTable.current = null
    if (focus?.scope === viewScope) {
      const plan = editor.current
      plan.zoomBy(focus.zoomPxPerM / plan.getViewport().zoomPxPerM)
      plan.centerOn(focus.centerMm)
      const { centerMm, zoomPxPerM } = plan.getViewport()
      focus.runtime.lastPlan = JSON.stringify([viewScope, centerMm, zoomPxPerM])
      session.rememberView(viewScope, plan)
    } else session.restoreView(viewScope, editor.current)
  }, [session, show2D, viewScope, extensionHost])

  useEffect(() => {
    if (!show2D || (!focusBounds.current && !arrival.current)) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const instance = editor.current
        if (!instance) return
        instance.fitToView()
        const bounds = focusBounds.current
        if (bounds) {
          const { widthPx, heightPx, zoomPxPerM } = instance.getViewport()
          const zoom = Math.min(widthPx / Math.max(bounds.width, 1), heightPx / Math.max(bounds.height, 1)) * 820
          instance.zoomBy(zoom / zoomPxPerM)
          instance.centerOn({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
          focusBounds.current = null
        } else if (arrival.current) {
          instance.centerOn(arrival.current.pointMm)
          arrival.current = null
        }
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [show2D, focusRevision])

  useLayoutEffect(() => {
    stopDrag()
    let prop: NonNullable<Parameters<SceneweaveCanvas2DEditor['setTool']>[1]>['prop']
    if (pose && tokenStamp) {
      prop = { category: 'generic' as const, name: tokenStamp.name, sizeMm: pose.sizeMm,
        textureAssetId: pose.textureAssetId, token: { footprint: tokenStamp.footprint } }
    } else if (armedAsset) {
      const personal = personalStamp
      prop = {
        category: armedAsset.propCategory ?? personal?.category ?? 'generic',
        name: armedAsset.name,
        sizeMm: armedAsset.sizeMm ?? personal?.sizeMm ?? stamp.defaultSizeMm,
        ...(armedAsset.packId && { packId: armedAsset.packId }),
        ...(armedAsset.packAssetId && { packAssetId: armedAsset.packAssetId }),
        ...(armedAsset.modelVariant !== undefined && { modelVariant: armedAsset.modelVariant }),
        ...(personal?.textureAsset ? { textureAssetId: `personal-preview-${personal.id}` } : {}),
        ...(personal?.volumeKind ? { volumeKind: personal.volumeKind } : armedAsset.volumeKind ? { volumeKind: armedAsset.volumeKind } : {}),
        ...(personal?.tokenFootprint ? { token: { footprint: personal.tokenFootprint } } : {}),
      }
    } else {
      prop = buildCatalogProp(stamp)
    }
    const linearPreset = getLinearPropPreset(linearPropPresetId)
    const linearPrimaryCategory = linearPreset.categories[0]
    const linearStamp = {
      category: linearPrimaryCategory,
      sizeMm: linearPreset.sizeMm,
      packId: doc.packId,
      positionMm: { x: 0, y: 0 },
      rotationDeg: linearPreset.angleOffsetDeg,
    }
    editor.current?.setTool(canvasTool, {
      externalStampRotation: true,
      pathWidthMm,
      brushWidthMm: canvasTool === 'room' ? carveBrushWidthMm : brushWidthMm,
      riverStroke: isGM && riverStroke,
      prop: { ...prop, ...propSample, ...airborne },
      propGroup: furniture?.parts,
      shapeMode,
      wallMode,
      snapMm,
      snapMode,
      followGrid: step === 'cell',
      snapToEndpoints,
      snapToEdges,
      scatter,
      roomCarve: canvasTool === 'room' && isGM
        ? { carveKind, operation: carveOp, brushWidthMm: carveBrushWidthMm, mergeExplicit: carveMergeExplicit }
        : undefined,
      propLine: canvasTool === 'prop-line' && isGM
        ? {
            spacingMm: linearPropSpacingMm,
            stamp: linearStamp,
            jitterMm: linearPropJitter ? linearPreset.defaultJitterMm : 0,
            angleJitterDeg: linearPropJitter ? linearPreset.defaultAngleJitterDeg : 0,
            seed: carveSeed,
          }
        : undefined,
      decalStamp: canvasTool === 'decal' && isGM
        ? (() => {
            const preset = getStoryDecalPreset(decalKind)
            return {
              kind: decalKind,
              widthMm: Math.round(preset.defaultWidthMm * decalSizeScale),
              depthMm: Math.round(preset.defaultDepthMm * decalSizeScale),
              rotationDeg: decalRotationDeg,
              opacity: decalOpacity,
              ...(preset.defaultTint ? { tint: preset.defaultTint } : {}),
              seed: decalSeed,
            }
          })()
        : undefined,
      noteConfig: canvasTool === 'note' && isGM
        ? {
            mode: noteToolMode,
            pinNumber: nextPinNumber,
            pinTone: notePinTone,
            labelStyle: noteLabelStyle,
            labelText: noteCurveText.trim() || '地名标注',
            fontScale: noteLabelStyle === 'region' ? 1.25 : 1,
          }
        : undefined,
      naturalBrush: editingNature ? naturalBrush : undefined,
      environmentBrush: editingLocal ? localBrush : undefined,
    })
  }, [show2D, isGM, canvasTool, allowAirborne, stamp, armedAsset, personalStamp, propSample, furniture, tokenStamp, pose, pathWidthMm, brushWidthMm, carveBrushWidthMm, carveKind, carveOp, carveMergeExplicit, carveSeed, linearPropPresetId, linearPropSpacingMm, linearPropJitter, decalKind, decalSizeScale, decalRotationDeg, decalOpacity, decalSeed, noteToolMode, nextPinNumber, notePinTone, noteLabelStyle, noteCurveText, riverStroke, shapeMode, wallMode, step, snapMm, snapMode, snapToEndpoints, snapToEdges, scatter, editingNature, naturalBrush, editingLocal, localBrush, extensionHost, catalogPackId, doc.packId])

  useLayoutEffect(() => {
    if (isGM && show2D && editor.current) {
      if (session.resume(draftScope, canvasTool, editor.current, draftIntent) && !modal) focusDrawing()
      if (extendPath.current) {
        if (!editor.current.beginPathExtension(extendPath.current)) setEditError('暂时无法续画。请先完成或取消已有草稿，再选择道路末端。')
        extendPath.current = null
      }
    }
    setPaused(session.pending(draftScope, doc))
  }, [session, show2D, isGM, draftScope, canvasTool, draftMode, draftIntent, extensionHost, doc, modal])

  useLayoutEffect(() => {
    if (show3D && runtime) runtime.engine.setSelectionEnabled(!drawing3D)
    threePress.current = null
  }, [show3D, runtime, drawing3D, view, tool, modal])

  // Procedural wall palettes are generated on first use. Prepare the selected
  // finish while the user aims at the first corner of a new room.
  useEffect(() => {
    if (!show3D || !activeThreePack || !runtime || !isGM || tool !== 'room') return
    const id = requestAnimationFrame(() => {
      try {
        runtime.engine.prepareRoomMaterials(activeThreePack, wallStyle, roomMaterial)
      } catch (error) { setEditError(detail(error)) }
    })
    return () => cancelAnimationFrame(id)
  }, [show3D, activeThreePack, runtime, isGM, tool, roomMaterial, wallStyle])

  useLayoutEffect(() => {
    editor.current?.setTerrainSculptConfig(sculpt, analysis)
    if (modal && tool === 'terrain-sculpt') editor.current?.cancelDraft()
  }, [show2D, audience, extensionHost, sculpt, analysis, modal, tool])

  useLayoutEffect(() => {
    editor.current?.setSightlineEditPropId(editingSightlines ? sightlineEditPropId : null)
    if (!editingSightlines && sightlineEditPropId !== null) setSightlineEditPropId(null)
  }, [editingSightlines, sightlineEditPropId])

  useLayoutEffect(() => {
    const channel = fluidPreview.channel === 'normal' ? 'surface' : fluidPreview.channel
    editor.current?.setFluidEditor(isGM && selectedFluid && (tab === 'inspect' || editingFluid || pendingFluid) && !modal ? {
      areaId: selectedFluid.id, mode: editingFluid, bankPatch: fluidBankPatch, bankRadiusMm: fluidBankBrush.radiusMm,
      diagnostic: channel, draft: pendingFluid,
    } : null)
  }, [show2D, isGM, selectedFluid, tab, modal, editingFluid, fluidBankPatch, fluidBankBrush.radiusMm, fluidPreview.channel, pendingFluid, extensionHost])

  useLayoutEffect(() => {
    editor.current?.setEditorGuides(isGM ? makeGuides(guides, doc.districts) : undefined)
    editor.current?.setOptions({ backdropMode: overlay ? 'transparent-overlay' : 'vector', controlPreset,
      detailMode: planQuality === 'sketch' ? 'sketch' : 'illustrated',
      supportWarnings: cleanView ? undefined : supportWarnings,
      terrainAnalysis: isGM ? relief : undefined, showGrid, labelMode, showGuides, showClearanceHints: showClearance, clearanceWarnings: clearance,
      showBuildingRoofs: roofMode === 'exterior' && (planRoofs
        || (isGM && tool === 'select' && buildingFocus?.mode === 'attachment')),
      showSightlines: isGM && showSightlines, hideFluidDecorations: isGM && fluidPreview.hideDecorations })
  }, [show2D, isGM, overlay, controlPreset, planQuality, supportWarnings, cleanView, guides, doc.districts, relief, showGrid, labelMode, showGuides, showClearance, clearance, showSightlines,
    fluidPreview.hideDecorations, buildingFocus?.mode, roofMode, tool, planRoofs])

  useLayoutEffect(() => {
    editor.current?.setSelectedItems(visibleSelection)
  }, [show2D, audience, visibleSelection])

  useLayoutEffect(() => {
    const id = terrainSelectionAfterFloorChange.current
    terrainSelectionAfterFloorChange.current = undefined
    if (id) setSelectedItems([{ kind: 'terrainArea', id }])
  }, [activeFloor.id])

  const showThreeGuides = isGM && !cleanView && (editorGuides || tool === 'mask' || tool === 'light'
    || hit?.kind === 'privacyMask' || hit?.kind === 'light')
  useLayoutEffect(() => { runtime?.engine.setEditorGuides(showThreeGuides) }, [runtime, showThreeGuides])

  const startViewport = useEffectEvent((host: HTMLDivElement, signal: AbortSignal) => startThree(host, {
    interactive: true, renderProfile: effectiveProfile, surfaceTextureMode: surfaceMode,
    onError: error => setThreeError(detail(error)),
    onPick: (picked: PickResult3D | null, additive?: boolean) => {
      if (!applied.current || syncingSelection.current) return
      if (!picked) {
        onThreeSelection.current(null, undefined, additive)
        return
      }
      if (picked.kind === 'excavation' || picked.kind === 'enclosure' || picked.kind === 'escarpment') {
        if (applied.current.view.audience === 'gm' && applied.current.view.floor.id === currentScope.current?.floor) {
          onSpatialPick.current(picked.kind, picked.id)
        }
        return
      }
      if (picked.kind === 'opening') {
        if (picked.wallId) onThreeSelection.current({ kind: 'opening', id: picked.id, wallId: picked.wallId })
        return
      }
      onThreeSelection.current({ kind: picked.kind, id: picked.id }, picked, additive)
    },
  }, threePackId, signal, !directOpen))
  // A deliberate hover can load Three and the theme into a paused canvas.
  // Preparing the scene and its rock maps starts on entry to 3D.
  function anticipateView(next: StudioViewMode | null) {
    window.clearTimeout(warmTimer.current)
    if (!next || next === '2d' || keepThree || modal || threeError) return
    warmTimer.current = window.setTimeout(() => setWarmScope(runtimeScope), 220)
  }
  useEffect(() => () => window.clearTimeout(warmTimer.current), [runtimeScope, keepThree, modal])

  function switchView(next: StudioViewMode) {
    window.clearTimeout(warmTimer.current)
    if (next === '2d' && !activeThreePack) setWarmScope(undefined)
    if (next === viewMode) return
    setSwitching3D(undefined)
    setTopDown(false)
    if (next !== '2d' && !show3D) setThreeError(null)
    setOutgoing(!isOrthoPlanQuality(planQuality) && animateMap && viewMode !== 'split' && next !== 'split' && !preparing && !threeError
      ? { pane: viewMode, scope: runtimeScope } : undefined)
    if (!show2D && next !== '3d' && runtime && activeThreePack && !orthoPreview) {
      const focus = runtime.engine.getEditedPlanFocus()
      if (focus) fromSandTable.current = { scope: viewScope, runtime, ...focus }
    }
    if (next === '2d') fromPlan.current = null
    else if (!show3D) fromPlan.current = runtimeScope
    setViewMode(next)
  }
  // Blend the last presented canvas only within one filtered view. Input is
  // already routed to the new editor, and a gesture ends the blend immediately.
  useLayoutEffect(() => {
    if (!outgoing) return
    if (outgoing.scope === runtimeScope && preparing && !navigating && animateMap) return
    if (!fading) {
      setOutgoing(undefined)
      return
    }
    const end = () => setOutgoing(current => current === outgoing ? undefined : current)
    const timer = window.setTimeout(end, 110)
    window.addEventListener('pointerdown', end, true)
    window.addEventListener('keydown', end, true)
    window.addEventListener('wheel', end, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', end, true)
      window.removeEventListener('keydown', end, true)
      window.removeEventListener('wheel', end, true)
    }
  }, [outgoing, runtimeScope, preparing, navigating, animateMap, fading])
  const prepareViewport = useEffectEvent((owner: ThreeRuntime, pack: ThreeThemePack, signal: AbortSignal) => {
    owner.engine.setRenderProfile(effectiveProfile)
    owner.engine.setPlanViewSlice(orthoPlan ? planSlice : undefined)
    return owner.engine.prepareViewport(view, pack, camera, signal,
      !show3D || fromPlan.current === runtimeScope ? session.manualView(viewScope, editor.current) : undefined,
      // A placement or drawing tool needs real hit targets on its first
      // click. Keep the plan usable until those targets exist.
      { packs: extraPacks, publicScene, resolveOpening: navigation && (signal => navigation.resolve(activeFloor.id, signal)),
        onOverview: show3D && !orthoPreview && (directOpen ||
        tool === 'select' && !spatialTool && !editor.current?.hasActiveGesture()) ? orbit => {
        if (signal.aborted || editor.current?.hasActiveGesture()) return
        owner.openingNavigation = { get moved() { return orbit.moved }, request: viewpointRequest, preset: camera }
        setOverview({ runtime: owner, view, scope: runtimeScope })
      } : undefined, spatial: scene && { scene, composition: renderComposition,
        openingPose: viewpointRequest ? scene.cameraViewpoints.find(v => v.id === viewpointRequest.id) : undefined } })
  })

  // A brief trip to the plan should keep the camera, compiled shaders and
  // models. Hidden views stop their frame loop and hold no input gestures.
  useEffect(() => {
    if (needsThree && activeThreePack) {
      setWarmScope(runtimeScope)
      return
    }
    if (!needsThree && warmScope) {
      if (warmScope !== runtimeScope) return setWarmScope(undefined)
      const timer = window.setTimeout(() => setWarmScope(undefined), 60_000)
      return () => window.clearTimeout(timer)
    }
  }, [needsThree, activeThreePack, runtimeScope, warmScope])

  useEffect(() => {
    if (!keepThree || !threeHost.current) return
    const host = threeHost.current
    const controller = new AbortController()
    let instance: ThreeRuntime | undefined
    setThreeError(null)
    const cancel = () => stopThreeDrag()
    window.addEventListener('blur', cancel)
    void startViewport(host, controller.signal).then(next => {
      if (controller.signal.aborted) disposeThree(next)
      else {
        instance = next
        next.engine.setPaused(true)
        setRuntime(next)
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setThreeError(detail(error))
    })
    return () => {
      controller.abort()
      window.removeEventListener('blur', cancel)
      cancel()
      applied.current = null
      if (instance) {
        extraPacksRef.current = new Map()
        disposeThree(instance)
      }
      setLoadedExtraPacks(new Map())
      setPackLoadKey('')
      setReadyThree(undefined)
      setOverview(undefined)
      setRuntime(null)
    }
  }, [keepThree, threeAttempt])

  useEffect(() => {
    if (!keepThree || !runtime || activeThreePack || waitingForPacks) return
    const cached = runtime.registry.getPack(threePackId)
    setReadyThree(undefined)
    setOverview(undefined)
    runtime.openingNavigation = undefined
    let cancelled = false
    const controller = new AbortController()
    setThreeError(null)
    void (cached ? Promise.resolve(cached) : loadThreeThemePack(threePackId)).then(async pack => {
      if (cancelled) {
        if (!cached) pack.disposeTextures()
        return
      }
      if (!cached) runtime.registry.registerPack(pack)
      if (!needsThree) return
      await prepareViewport(runtime, pack, controller.signal)
      // Never unmount the plan in the middle of a pointer stroke.
      while (!cancelled && editor.current?.hasActiveGesture()) await new Promise(requestAnimationFrame)
      if (!cancelled) {
        setOverview(undefined)
        setSwitching3D(undefined)
        setReadyThree({ runtime, pack, scope: runtimeScope })
      }
    }).catch((error: unknown) => { if (!cancelled) setThreeError(detail(error)) })
    return () => { cancelled = true; controller.abort() }
  }, [keepThree, needsThree, runtime, threePackId, activeThreePack, runtimeScope, waitingForPacks])

  // Use idle slices during full model loading after the first GM overview.
  // Portal lighting already prepares its own player projection, and edits
  // must not keep scheduling speculative geometry for changing snapshots.
  const preparePlayers = isGM && show3D && !!scene && !threeError && !modal && !hidden.length &&
    openingDocument.deref() === projectionDoc && (!!activeThreePack || navigating && !hasPublicPortalSource(projectionDoc))
  useEffect(() => {
    if (!preparePlayers) return
    const controller = new AbortController()
    // A failed speculative pass must leave the regular checked switch available.
    void preparePlayerSwitch(projectionDoc, controller.signal).catch(() => {})
    return () => controller.abort()
  }, [preparePlayers, projectionDoc])

  useEffect(() => {
    if (!keepThree || runtime) return
    // Overlap module downloads with WebGL startup. Pack instances remain
    // owned by the runtime, including retries and missing-pack warnings.
    for (const id of neededPackIds) if (isKnownStudioPackId(id)) void prefetchThreeThemePack(id).catch(() => {})
  }, [keepThree, runtime, neededPackIds])

  useEffect(() => {
    if (!keepThree || !runtime || !neededPackIds.length) return
    let cancelled = false
    const existing = new Map(extraPacksRef.current)
    for (const id of neededPackIds) {
      const cached = runtime.registry.getPack(id)
      if (cached) existing.set(id, cached)
    }
    void loadThemePacks(neededPackIds, existing).then(({ packs, missing }) => {
      if (cancelled) {
        for (const [id, pack] of packs) if (existing.get(id) !== pack) pack.disposeTextures()
        return
      }
      const next = new Map(extraPacksRef.current)
      for (const [id, pack] of packs) {
        const registered = runtime.registry.getPack(id)
        if (registered && registered !== pack) {
          if (existing.get(id) !== pack) pack.disposeTextures()
          next.set(id, registered)
        } else {
          if (!registered) runtime.registry.registerPack(pack)
          next.set(id, pack)
        }
      }
      extraPacksRef.current = next
      setLoadedExtraPacks(next)
      setPackLoadKey(neededPackIdsKey)
      const unseen = missing.filter(id => !warnedMissingPacks.current.has(id))
      if (unseen.length) {
        unseen.forEach(id => warnedMissingPacks.current.add(id))
        setPackNotice(`当前画面无法加载主题 ${unseen.join('、')}。受影响对象暂用当前主题显示，保存时保留原主题。`)
      }
    })
    return () => { cancelled = true }
  }, [keepThree, runtime, neededPackIds, neededPackIdsKey])

  useLayoutEffect(() => {
    if (!needsThree || !runtime || !activeThreePack) return
    const metrics = () => runtime.engine.getRenderMetrics()
    Object.defineProperty(window, '__sceneweave3dMetrics', { value: metrics, writable: false, configurable: true })
    return () => {
      if (window.__sceneweave3dMetrics === metrics) Reflect.deleteProperty(window, '__sceneweave3dMetrics')
    }
  }, [needsThree, runtime, activeThreePack])

  useLayoutEffect(() => { runtime?.engine.setControlPreset(controlPreset) }, [runtime, controlPreset])

  useLayoutEffect(() => {
    if (activeThreePack) runtime?.engine.setPlanViewSlice(orthoPlan ? planSlice : undefined)
  }, [runtime, activeThreePack, orthoPlan, planSlice])

  useLayoutEffect(() => {
    if (!runtime || !activeThreePack || !threeHost.current) return
    const { engine } = runtime
    engine.setProjectionMode(orthoPlan || orthoPreview ? 'ortho-topdown' : 'perspective')
    if (orthoPlan && editor.current) {
      const plan = editor.current
      const sync = () => engine.syncOrthoViewport(plan.getViewport())
      sync()
      return plan.observeViewport(sync)
    }
    if (orthoPreview) {
      const host = threeHost.current
      const sync = () => {
        const { width: widthPx, height: heightPx } = host.getBoundingClientRect()
        if (!widthPx || !heightPx) return
        const { x, y, width, height } = view.boundsMm
        const saved = lastViewport.current?.scope === viewScope ? lastViewport.current.plan : null
        const centerMm = saved?.centerMm ?? { x: x + width / 2, y: y + height / 2 }
        const zoomPxPerM = saved?.zoomPxPerM ?? Math.min((widthPx - 56) * 1000 / width, (heightPx - 56) * 1000 / height)
        engine.syncOrthoViewport({ centerMm, zoomPxPerM, widthPx, heightPx })
      }
      sync()
      const observer = new ResizeObserver(sync)
      observer.observe(host)
      return () => observer.disconnect()
    }
  }, [runtime, activeThreePack, orthoPlan, orthoPreview, viewScope, view.boundsMm, extensionHost])

  useLayoutEffect(() => {
    if (!runtime || !threeHost.current) return
    const host = threeHost.current
    if (!needsThree || !activeThreePack) {
      stopThreeDrag()
      hover3D.current = null
      runtime.engine.setPlacementPreview(null)
      if (!needsThree) return
      host.style.visibility = navigating ? '' : 'hidden'
      if (applied.current) runtime.engine.clearViewport(previewView)
      applied.current = null
      return
    }
    const { engine } = runtime
    const view = previewView
    const doc = previewDocument
    syncingSelection.current = true
    try {
      const previous = applied.current
      engine.resize()
      const lookOnly = previous && previous.hidden === hidden && previous.registryRevision === registryRevision
        && isLookOnlyEdit(previous.doc, doc)
      const rebuild = previous?.runtime !== runtime || previous.view.floor.id !== view.floor.id || previous.view.audience !== audience
        || previous.composition !== renderComposition || previous.view.packId !== view.packId || previous.hideAirborne !== hideAirborne
        || !lookOnly && (previous.scene !== previewScene || geometryCollections.some(key => previous.doc[key] !== doc[key]))
        || previous.publicScene !== previewPublicScene || previous.weathering !== effectiveWeathering || previous.packs !== extraPacks
        || (previous.view.grid?.sizeMm !== view.grid?.sizeMm && view.props.some(prop => prop.token?.footprint.mode === 'cells'))
      if (rebuild) {
        stopDrag()
        stopThreeDrag()
        engine.loadView(view, activeThreePack, { packs: extraPacks, publicScene: previewPublicScene,
          spatial: previewScene && { scene: previewScene, composition: renderComposition } }, 'edit')
      } else if (previous.view !== view) {
        if (previous.view.environment !== view.environment && (!lookOnly || previous.view.environment.lookStyle !== view.environment.lookStyle)) {
          engine.setEnvironment(view.environment)
        }
        engine.syncLayerView(view)
      }
      // Stacked geometry shares the active viewport's lighting. Keep the stack mounted during a look switch.
      if (rebuild || !lookOnly && previous.view !== view) {
        engine.setMultiFloorContext(stackedViews)
      }
      engine.setArtStyle2D(view.environment.artStyle2D)
      engine.selectEntity(selectedProp?.id ?? selectedFluid?.id ?? null)
      applied.current = { runtime, doc, view, composition: renderComposition, scene: previewScene, publicScene: previewPublicScene,
        weathering: effectiveWeathering, packs: extraPacks, hidden, hideAirborne, registryRevision }
      host.style.visibility = ''
      setThreeError(null)
    } catch (error) {
      applied.current = null
      host.style.visibility = 'hidden'
      setThreeError(detail(error))
    } finally {
      syncingSelection.current = false
    }
  }, [needsThree, runtime, activeThreePack, navigating, previewDocument, previewView, previewScene, previewPublicScene, audience, renderComposition, stackedViews,
    effectiveWeathering, extraPacks, hidden, hideAirborne, registryRevision, selectedProp?.id, selectedFluid?.id])

  useLayoutEffect(() => {
    if (activeThreePack && runtime) runtime.engine.setSupportWarnings(cleanView || orthoPlan ? [] : supportWarnings)
  }, [runtime, activeThreePack, supportWarnings, cleanView, orthoPlan])

  useLayoutEffect(() => { extensionHost.setView(view) }, [extensionHost, view])

  useTerrainGestures({
    host: threeHost, editor, floor: sculptFloor, brush: sculpt, analysis, drag: dragTerrain, space: nav.space,
    engine: drawing3D && tool === 'terrain-sculpt' && !modal && !threeError && activeThreePack ? runtime?.engine : undefined,
    onRead: readTerrain, onError: message => notifyToast(message, { tone: 'warning' }), onCommit: commitHeightfield,
  })

  useLayoutEffect(() => {
    if (needsThree && runtime) runtime.engine.setFluidPreview(isGM ? fluidPreview : DEFAULT_FLUID_PREVIEW)
  }, [needsThree, runtime, activeThreePack, isGM, fluidPreview])

  useLayoutEffect(() => {
    runtime?.engine.setPaused(!needsThree || !activeThreePack || !!threeError || Boolean(modal) || outlining,
      fromPlan.current === runtimeScope ? 'next-frame' : 'immediate')
    const sync = needsThree && runtime && activeThreePack && !threeError ? () => runtime.engine.getEnvironmentTime() : undefined
    editor.current?.setEnvironmentPlayback(animateMap && !modal && !preparing, isGM && fluidPreview.paused, sync)
  }, [show2D, needsThree, preparing, runtime, runtimeScope, activeThreePack, threeError, animateMap, modal, isGM, fluidPreview.paused, extensionHost, outlining])

  useLayoutEffect(() => {
    const edit = placed.current
    placed.current = null
    if (!animateMap || !isGM || !edit || edit.after !== doc || modal
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const motion = placementMotion(edit.before, visibleLayerView2D(view), !sameJsonValue(edit.before.districts, doc.districts))
    if (!motion) return
    const plan = show2D && view.environment.artStyle2D !== 'lineArt' ? editor.current : null
    const sandTable = show3D && activeThreePack ? runtime?.engine : undefined
    plan?.setPlacementMotion(motion)
    sandTable?.setPlacementMotion(motion)
    return () => {
      plan?.setPlacementMotion()
      sandTable?.setPlacementMotion()
    }
  }, [doc, view, animateMap, isGM, modal, show2D, show3D, activeThreePack, runtime])

  useLayoutEffect(() => {
    if (needsThree && runtime && activeThreePack && !threeError && applied.current?.runtime === runtime && applied.current.view.audience === audience) {
      return extensionHost.attachThree(runtime.engine, () => applied.current?.runtime === runtime ? applied.current.view : null)
    }
  }, [extensionHost, needsThree, runtime, activeThreePack, audience, threeError])

  useLayoutEffect(() => {
    if (!needsThree || !runtime || !activeThreePack) return
    runtime.engine.setRenderProfile(effectiveProfile)
  }, [needsThree, runtime, activeThreePack, effectiveProfile])

  useLayoutEffect(() => {
    if (!needsThree || !runtime || !activeThreePack) return
    const controller = new AbortController()
    void runtime.engine.prepareSettings(runtime.engine.getQuality(), surfaceMode, controller.signal).catch((error: unknown) => {
      if (!controller.signal.aborted) setThreeError(detail(error))
    })
    return () => controller.abort()
  }, [needsThree, runtime, activeThreePack, surfaceMode])

  useLayoutEffect(() => {
    if (needsThree && runtime && activeThreePack) runtime.engine.setRoofMode(roofMode)
  }, [needsThree, runtime, activeThreePack, roofMode])

  useLayoutEffect(() => {
    // Different themes can finish loading after a replacement that reuses the old project and floor IDs.
    if (!show3D || !runtime || !activeThreePack || applied.current?.runtime !== runtime) return
    const framing = JSON.stringify([viewScope, activeThreePack.id, sceneRevision, camera])
    const entering = fromPlan.current === runtimeScope
    fromPlan.current = null
    const plan = entering ? session.manualView(viewScope, editor.current) : undefined
    const key = plan && JSON.stringify([viewScope, plan.centerMm, plan.zoomPxPerM])
    // A return trip without a pan or zoom keeps the last 3D orbit intact.
    const moved = entering && runtime.lastPlan !== key
    if (entering) runtime.lastPlan = key
    if (!viewpointRequest && runtime.framing === framing && !moved) return
    runtime.framing = framing
    const pose = viewpointRequest && scene?.cameraViewpoints.find(v => v.id === viewpointRequest.id)
    const navigation = runtime.openingNavigation
    runtime.openingNavigation = undefined
    const keepOrbit = navigation?.moved && navigation.preset === camera && navigation.request === viewpointRequest
    if (!keepOrbit && pose) {
      if (!runtime.engine.applyViewpoint(pose, viewpointRequest.arrive)) {
        notifyToast(viewpointRequest.arrive ? '抵达处缺少落脚面或净空。' : '请先结束漫游或镜头播放，再切换机位。', { tone: 'warning' })
      }
    } else if (!keepOrbit) runtime.engine.setCameraPreset(camera, plan)
    if (viewpointRequest) requestViewpoint(undefined)
    // Lock the opening preset so editing grass or drawing a bridge cannot move the camera mid-stroke.
    setCamera(current => current ?? camera)
  }, [show3D, runtime, activeThreePack, camera, viewScope, sceneRevision, runtimeScope, session, viewpointRequest, scene])

  const previewSelectedProp = show3D && isGM && drawerOpen
  useEffect(() => {
    if (!previewSelectedProp || !runtime || !activeThreePack || !selectedProp || applied.current?.view !== view || thumbnail?.key === thumbKey) return
    let cancelled = false
    // Let the first scene frame reach the compositor before compiling the
    // thumbnail's materials and reading back its separate render target.
    let task: number | undefined
    const frame = requestAnimationFrame(() => {
      task = window.setTimeout(() => {
        void bakeSelectedProp(runtime, view, selectedProp, () => cancelled).then(url => {
          if (!cancelled) setThumbnail({ key: thumbKey, url })
        }).catch(() => {
          if (!cancelled) setThumbnail({ key: thumbKey, url: null })
        })
      }, 0)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      window.clearTimeout(task)
    }
  }, [previewSelectedProp, runtime, activeThreePack, threeQuality, selectedProp, view, thumbnail?.key, thumbKey])

  function duplicate(refs: BatchEntityRef[], offsetMm?: PointMm) {
    if (!refs.length) return
    if (refs.some(isGroupLocked) || refs.some(ref => isLayerLocked(doc, movableEntity(ref)?.layerId))) {
      notifyToast('所选对象所在图层或类别已锁定，请先解锁后再操作。', { tone: 'warning' })
      return
    }
    const items = apply(() => store.batchDuplicateEntities(activeFloor.id, refs, offsetMm))
    if (items?.length) {
      setSelectedItems(items)
      inspectHit(items.at(-1)!)
      chooseTool('select')
    }
  }

  function duplicateRoomById(roomId: Id, deltaMm?: PointMm) {
    const room = view.rooms.find(candidate => candidate.id === roomId)
    if (!room) return
    if (groupLocked('rooms') || isLayerLocked(doc, room.layerId)) {
      notifyToast('所选房间所在图层或类别已锁定，请先解锁后再操作。', { tone: 'warning' })
      return
    }
    const createdId = apply(() => store.duplicateRoom(roomId, deltaMm))
    if (createdId) {
      const nextHit: HitResult2D = { kind: 'room', id: createdId }
      setSelectedItems([nextHit])
      inspectHit(nextHit)
      chooseTool('select')
    }
  }

  function copyCurrentSelection() {
    if (movable.length) {
      setClipboard({ kind: 'batch', items: movable })
      notifyToast(`已复制 ${movable.length} 项对象`, { tone: 'info' })
    } else if (selectedRoom) {
      setClipboard({ kind: 'room', roomId: selectedRoom.id })
      notifyToast(`已复制房间「${selectedRoom.name}」`, { tone: 'info' })
    }
  }

  function pasteClipboardAt(targetMm?: PointMm | null) {
    if (copiedBatch.length) {
      let deltaMm: PointMm | undefined
      if (targetMm) {
        const points = copiedBatch.map(ref => movableEntity(ref)?.positionMm).filter((pt): pt is PointMm => !!pt)
        const center = polygonCenterMm(points)
        if (center) deltaMm = { x: Math.round(targetMm.x - center.x), y: Math.round(targetMm.y - center.y) }
      }
      duplicate(copiedBatch, deltaMm)
    } else if (copiedRoom) {
      let deltaMm: PointMm | undefined
      if (targetMm) {
        const center = polygonCenterMm(copiedRoom.polygonMm)
        if (center) deltaMm = { x: Math.round(targetMm.x - center.x), y: Math.round(targetMm.y - center.y) }
      }
      duplicateRoomById(copiedRoom.id, deltaMm)
    }
  }

  function mirrorSelection(axis: 'x' | 'y') {
    if (selectedLocked) {
      notifyToast('所选对象所在图层或类别已锁定，请先解锁后再操作。', { tone: 'warning' })
      return
    }
    const ids = (kind: HitResult2D['kind']) => visibleSelection.filter(item => item.kind === kind).map(item => item.id)
    const roomIds = ids('room'), propIds = ids('prop'), lightIds = ids('light'), noteIds = ids('note')
    if (!roomIds.length && !propIds.length && !lightIds.length && !noteIds.length) return
    apply(() => store.transformPlanSelection(view.floor.id, { roomIds, propIds, lightIds, noteIds }, { kind: 'flip', axis }))
  }

  function reorderSelectionZ(direction: 'front' | 'back') {
    if (!hit || (hit.kind !== 'prop' && hit.kind !== 'terrainArea')) return
    if (selectedLocked) {
      notifyToast('所选对象所在图层或类别已锁定，请先解锁后再操作。', { tone: 'warning' })
      return
    }
    const target = { kind: hit.kind, id: hit.id } as const
    const changed = apply(() => store.reorderEntityZ(activeFloor.id, target, direction))
    if (!changed) notifyToast(direction === 'front' ? '已在当前图层最顶层。' : '已在当前图层最底层。', { tone: 'info' })
  }

  function applyEyedropperSample(sample: EyedropperSample) {
    setEyedropperActive(false)
    setEyedropperHover(null)
    switch (sample.kind) {
      case 'prop': {
        const catalogItem = getPropCatalogItem(sample.category)
        setTokenStamp(null)
        setFurniture(null)
        setArmedAsset(null)
        setStamp(catalogItem ?? {
          ...PROP_CATALOG[0],
          category: sample.category,
          label: sample.propName,
          defaultSizeMm: sample.sizeMm,
          layer: sample.layer,
        })
        setStampAngle(((Math.round(sample.rotationDeg) % 360) + 360) % 360)
        setPropRandomConfig(current => ({ ...current, randomizeRotation: false }))
        chooseRailTool('prop')
        break
      }
      case 'room': {
        if (Object.hasOwn(floorMaterials, sample.floorMaterial)) setRoomMaterial(sample.floorMaterial)
        if (sample.wallStyle) setWallStyle(sample.wallStyle)
        setDefaultVisibility(sample.visibility)
        chooseRailTool('room')
        break
      }
      case 'wall': {
        setWallStyle(sample.style)
        chooseRailTool('wall')
        break
      }
      case 'opening': {
        if (sample.openingKind === 'door') {
          setDoorPreset(prev => ({
            ...prev,
            style: sample.style ?? prev.style,
            widthMm: sample.widthMm,
            heightMm: sample.heightMm,
            sillMm: sample.sillMm,
            secret: !!sample.secret,
          }))
          chooseRailTool('door')
        } else {
          setWindowPreset(prev => ({
            ...prev,
            style: sample.style ?? prev.style,
            widthMm: sample.widthMm,
            heightMm: sample.heightMm,
            sillMm: sample.sillMm,
            secret: !!sample.secret,
          }))
          chooseRailTool('window')
        }
        break
      }
      case 'path': {
        const widthKey = (['1200', '1600', '2400'] as const).reduce((best, key) =>
          Math.abs(Number(key) - sample.widthMm) < Math.abs(Number(best) - sample.widthMm) ? key : best, '1600' as keyof typeof pathWidths)
        if (sample.pathKind === 'road') {
          if (Object.hasOwn(roadMaterials, sample.material)) setRoadMaterial(sample.material as keyof typeof roadMaterials)
          setRoadWidth(widthKey)
        } else if (sample.pathKind === 'bridge') {
          if (Object.hasOwn(pathMaterials, sample.material)) setBridgeMaterial(sample.material as keyof typeof pathMaterials)
          setBridgeWidth(widthKey)
        } else {
          setPathSettings(prev => ({
            ...prev,
            widthMm: sample.widthMm,
            material: Object.hasOwn(pathMaterials, sample.material) ? sample.material : prev.material,
          }))
        }
        chooseRailTool(sample.pathKind)
        break
      }
      case 'district': {
        const next: DistrictDrawingSettings = {
          ...districtSettings,
          kind: sample.districtKind,
          density: sample.density,
          seed: sample.seed,
          ...(sample.waterForm !== undefined ? { waterForm: sample.waterForm } : {}),
          ...(sample.plateauHeightMm !== undefined ? { plateauHeightMm: sample.plateauHeightMm } : {}),
        }
        setDistrictSettings(next)
        beginDistrict(next)
        break
      }
      case 'terrain': {
        if (sample.terrainKind === 'water') {
          if (sample.fluidLiquid) setFluidLiquid(sample.fluidLiquid)
          if (sample.fluidMode) setFluidMode(sample.fluidMode)
          chooseRailTool('water')
        } else {
          if (Object.hasOwn(terrainMaterials, sample.material)) setTerrainMaterial(sample.material as keyof typeof terrainMaterials)
          chooseRailTool('terrain')
        }
        break
      }
      case 'light': {
        setLightPreset({
          color: sample.color,
          radiusMm: sample.radiusMm,
          intensity: sample.intensity,
          elevationMm: sample.elevationMm,
          flicker: sample.flicker,
          visibility: sample.visibility,
        })
        chooseRailTool('light')
        break
      }
      case 'decal': {
        const preset = getStoryDecalPreset(sample.decalKind)
        setDecalKind(sample.decalKind)
        setDecalSizeScale(Math.max(0.5, Math.min(2, Number((sample.widthMm / preset.defaultWidthMm).toFixed(2)))))
        setDecalOpacity(sample.opacity)
        setDecalRotationDeg(sample.rotationDeg)
        setDecalVisibility(sample.visibility)
        chooseRailTool('decal')
        break
      }
      case 'note': {
        chooseRailTool('note')
        break
      }
    }
    notifyToast(`已吸取样式：${sample.label}`, { tone: 'info' })
  }

  function applyEyedropperHit(targetHit: HitResult2D | null) {
    const sample = sampleEyedropperTarget(view, targetHit, doc.districts)
    if (!sample) {
      setEyedropperActive(false)
      setEyedropperHover(null)
      notifyToast('此处没有可吸取的绘制样式。', { tone: 'info' })
      return
    }
    applyEyedropperSample(sample)
  }

  function toggleEyedropperMode() {
    if (!isGM || !show2D) return
    setContextMenu(null)
    setEyedropperActive(active => {
      if (active) setEyedropperHover(null)
      return !active
    })
  }

  function rotateStamp(reverse: boolean) {
    if (singleProp && propRandomConfig.randomizeRotation) {
      setPropRandomConfig(current => ({ ...current, randomizeRotation: false }))
    }
    setStampAngle((propSample.rotationDeg + (reverse ? 315 : 45)) % 360)
  }

  function rotateSelection(reverse = false) {
    if (selectedLocked) {
      notifyToast('所选对象所在图层或类别已锁定，请先解锁后再操作。', { tone: 'warning' })
      return
    }
    if (buildingGroup) {
      const ids = (kind: HitResult2D['kind']) => visibleSelection.filter(item => item.kind === kind).map(item => item.id)
      apply(() => store.transformPlanSelection(view.floor.id, {
        roomIds: groupRooms, propIds: ids('prop'), noteIds: ids('note'), lightIds: ids('light'),
      }, { kind: 'rotate', deltaDeg: reverse ? -90 : 90 }))
      return
    }
    const props = movable.filter(item => item.kind === 'prop')
    if (props.length > 1 && props.length === movable.length) {
      const joined = new Set(joinedPropIds(view, props[0].id))
      if (joined.size === props.length && props.every(prop => joined.has(prop.id))) {
        apply(() => store.transformPlanSelection(view.floor.id, { propIds: [...joined] }, { kind: 'rotate', deltaDeg: reverse ? -90 : 90 }))
        return
      }
    }
    if (props.length) apply(() => store.batchRotateProps(props.map(prop => prop.id), reverse ? -90 : 90))
    else if (selectedDecal) apply(() => store.updateDecal(selectedDecal.id, { rotationDeg: (selectedDecal.rotationDeg + (reverse ? -45 : 45) + 360) % 360 }))
  }

  function deleteSelection() {
    if (buildingGroup) {
      notifyToast('请单独选中要删除的房间或物件。', { tone: 'info' })
      return
    }
    if (selectedLocked) {
      notifyToast('所选对象所在图层或类别已锁定，请先解锁后再操作。', { tone: 'warning' })
      return
    }
    if ((hit?.kind === 'room' && linkedRooms.has(hit.id)) || (hit?.kind === 'opening' && doorLinks.has(hit.id))) {
      notifyToast('请先在「地图与入口」移除关联，再删除房屋或入口。', { tone: 'warning' })
      return
    }
    const deleted = apply(() => {
      if (movable.length) return store.batchDeleteEntities(movable)
      switch (hit?.kind) {
        case 'room': return store.deleteRoom(hit.id)
        case 'wall': return store.deleteWall(hit.id)
        case 'opening': return store.deleteOpening(hit.wallId, hit.id)
        case 'path': return store.deletePath(hit.id)
        case 'terrainArea': return store.deleteTerrainArea(hit.id)
        case 'decal': return store.deleteDecal(hit.id)
        case 'privacyMask': return store.deletePrivacyMask(hit.id.replace(/:\d+$/, ''))
      }
    })
    if (deleted) setSelectedItems([])
  }

  function movableEntity(ref: BatchEntityRef) {
    const entities = ref.kind === 'prop' ? view.props : ref.kind === 'light' ? view.lights : view.notes
    return entities.find(entity => entity.id === ref.id)
  }

  function toggleVisibility(ref: BatchEntityRef) {
    const entity = movableEntity(ref)
    if (!entity) return
    const visibility = entity.visibility === 'gm' ? 'public' : 'gm'
    apply(() => {
      switch (ref.kind) {
        case 'prop': return store.updateProp(ref.id, { visibility })
        case 'light': return store.updateLight(ref.id, { visibility })
        case 'note': return store.updateNote(ref.id, { visibility })
      }
    })
  }

  function toggleQuickVisibility() {
    if (movable.length === 1) {
      toggleVisibility(movable[0])
      return
    }
    if (selectedDecal) {
      apply(() => store.updateDecal(selectedDecal.id, { visibility: selectedDecal.visibility === 'gm' ? 'public' : 'gm' }))
      return
    }
    const source = selectedRoom ?? selectedPath ?? selectedArea
    if (!source) return
    const visibility = source.visibility === 'gm' ? 'public' : 'gm'
    if (selectedRoom) apply(() => store.updateRoom(source.id, { visibility }))
    else if (selectedPath) apply(() => store.updatePath(source.id, { visibility }))
    else apply(() => store.updateTerrainArea(source.id, { visibility }))
  }

  function focusDrawing() {
    canvas.current?.focus({ preventScroll: true })
  }

  function undoEdit() {
    if (!pointDraft) {
      if (store.canUndo()) apply(() => store.undo(), false)
    } else {
      editor.current?.undoDraftPoint()
      focusDrawing()
    }
  }

  function redoEdit() {
    if (!pointDraft) {
      if (store.canRedo()) apply(() => store.redo(), false)
    } else {
      editor.current?.redoDraftPoint()
      focusDrawing()
    }
  }

  function continueDraft() {
    if (!paused) return
    const next = paused.tool
    if (activeFloor.id !== paused.floorId) changeFloor(paused.floorId)
    if (paused.layerId !== activeLayerId) {
      const assembly = doc.assemblies?.find(item => item.editLayerId === paused.layerId)
      setAssemblyFocus(assembly ? getAssemblyFocus(doc, assembly.id, paused.floorId) : null)
    }
    if (paused.intent === 'drawDistrict') {
      beginDistrict({ ...districtSettings, shape: 'polygon' })
      setViewMode('2d')
      return
    }
    chooseRailTool(next)
    if (isPathTool(next)) setPathShape('polygon')
    else if (next === 'wall') setWallMode('chain')
    else if (next === 'terrain' || next === 'water') {
      if (next === 'water' && riverStroke) setFluidMode('still')
      setTerrainShape('polygon')
    } else setAreaShape('polygon')
    setViewMode('2d')
  }

  const hasDraft = !!pointDraft || !!paused
  const pausedFloor = paused && paused.floorId !== activeFloor.id && doc.floors.find(floor => floor.id === paused.floorId)
  useEffect(() => {
    if (!hasDraft) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasDraft])

  function canLeaveEditor() {
    return !hasDraft || window.confirm('还有未完成的绘制，离开后草稿将丢失。确定离开地图吗？')
  }

  function returnHome() {
    if (!canLeaveEditor()) return
    if (saveConflict && onExitAfterConflict) onExitAfterConflict()
    else onHome()
  }

  function downloadBackup() {
    if (!isGM) return
    void libraryAction(async () => {
      const { downloadBlob, safeProjectName } = await import('./StudioModals.js')
      if (!currentScope.current?.gm) return
      const snapshot = store.getSnapshot()
      const bytes = exportProjectArchiveV2(snapshot)
      downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), `${safeProjectName(snapshot.name)}.sceneweave2.zip`)
    }, '下载工程失败')
  }

  // Keep a stable listener across pane transitions. The canvas and brush
  // use window capture, so document capture lets them consume Escape and
  // vertex edits first, including when a pane has just been remounted.
  const workspaceShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return
    const modalOpen = () => document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not(dialog)')
    if (event.key === 'Escape' && event.target instanceof Element &&
      event.target.closest('.sw-render-quality[data-variant="rail"][data-open="true"]')) return
    if (event.key === 'Escape' && districtEdit.active && !unifiedImport.open && !editingPersonalAsset
      && !contextMenu && !popoverOpen && !modalOpen()) {
      event.preventDefault()
      districtEdit.cancel()
      return
    }
    if (inControl(event) && modal !== 'shortcuts' && (!contextMenu || event.key !== 'Escape')) return
    const key = bindingKey(event)
    const modifier = event.ctrlKey || event.metaKey
    if (!modifier && (key === 'h' || (cleanView && key === 'escape'))
      && !modal && !unifiedImport.open && !editingPersonalAsset && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) changeCleanView(!cleanView)
      return
    }
    if (!modifier && (key === '?' || (event.shiftKey && event.code === 'Slash')) && (!modal || modal === 'shortcuts')) {
      event.preventDefault()
      setContextMenu(null)
      if (!event.repeat) setModal(modal ? null : 'shortcuts')
      return
    }
    if (modal || unifiedImport.open || editingPersonalAsset || (key !== 'escape' && (contextMenu || popoverOpen))) return
    if (!observingPlan && event.key === 'Enter' && !modifier && !event.shiftKey && !event.repeat && event.keyCode !== 229
      && districtCanConfirm(districtEdit.active, !!districtEdit.preview?.doc)
      && !(event.target instanceof Element && event.target.closest('button, a[href], summary, [role="button"], [role="combobox"], [role="listbox"]'))
      && !modalOpen()) {
      event.preventDefault()
      districtEdit.confirm()
      return
    }
    if (key === 'escape') {
      if (eyedropperActive) {
        setEyedropperActive(false)
        setEyedropperHover(null)
        return
      }
      if (orthoPreview) return setTopDown(false)
      if (contextMenu || popoverOpen) {
        setContextMenu(null)
        setOpenMenu(null)
        return
      }
      if (pointDraft) editor.current?.cancelDraft()
      else if (corner) setCorner(null)
      else if (editingFluid || pendingFluid) {
        editor.current?.cancelDraft()
        setFluidEdit(undefined)
        setFluidDraft(undefined)
      }
      else if (viewsOpen || tab !== 'inspect') { setViewsOpen(false); setTab('inspect') }
      else if (isGM && (tool !== 'select' || category !== 'select')) chooseRailTool('select')
      else selectHit(null)
      setSightlineEditPropId(null)
      stopDrag()
      stopThreeDrag()
      setContextMenu(null)
      return
    }
    if (modifier && !event.shiftKey && key === 's') {
      event.preventDefault()
      if (isGM && !event.repeat) downloadBackup()
      return
    }
    if (!modifier && !event.repeat && key !== nav.bindings.rotate && key !== 'delete' && key !== 'backspace') {
      const digit = Number(event.code?.match(/^Digit([1-8])$/)?.[1] ?? key)
      if (digit >= 1 && digit <= 8 && event.shiftKey && digit <= 3) {
        switchView(digit === 1 ? '2d' : digit === 2 ? 'split' : '3d')
      } else if (isGM && !event.shiftKey && digit >= 1 && digit <= 8) chooseCategory(categories[digit - 1].id)
      else if (isGM && show2D && !event.shiftKey && key === 'i' && !Object.values(nav.bindings).includes('i')) {
        toggleEyedropperMode()
      } else if (isGM && show2D && !event.shiftKey && tool === 'room' && key === 'x' && !Object.values(nav.bindings).includes('x')) {
        setCarveOp(current => {
          const next = current === 'add' ? 'erase' : 'add'
          if (next === 'erase' && carveShape === 'circle') setCarveShape('brush')
          return next
        })
      } else if (key === nav.bindings.fit) {
        editor.current?.fitToView()
        if (show3D) runtime?.engine.setCameraPreset('overview')
      } else if (key === nav.bindings.focus) focusSelection()
      else if (isGM && key === nav.bindings.panels) {
        const open = !leftOpen && !drawerOpen
        toggleToolSettings(open)
        setDrawerOpen(open && !!visibleSelection.length && window.innerWidth > 960)
      } else if (isGM && !show2D && !event.shiftKey && railTools.some(item => item.key === key.toUpperCase())) {
        chooseRailTool(railTools.find(item => item.key === key.toUpperCase())!.tool)
      } else return
      event.preventDefault()
      setContextMenu(null)
      return
    }
    if (!isGM || observingPlan || (usingPlan && coveredSelection && !(modifier && (key === 'z' || key === 'y')))) return
    if (modifier && (key === 'z' || key === 'y')) {
      event.preventDefault()
      if (key === 'y' || event.shiftKey) {
        redoEdit()
      } else undoEdit()
    } else if (modifier && key === 'd') {
      event.preventDefault()
      if (!event.repeat) {
        if (movable.length) duplicate(movable)
        else if (selectedRoom) duplicateRoomById(selectedRoom.id)
        else if (visibleSelection.length) notifyToast('当前所选对象类型不支持快捷复制。', { tone: 'info' })
      }
    } else if (modifier && key === 'c' && (movable.length || selectedRoom)) {
      event.preventDefault()
      copyCurrentSelection()
    } else if (modifier && key === 'v' && canPasteClipboard) {
      event.preventDefault()
      if (!event.repeat) pasteClipboardAt(show2D ? editor.current?.getLastPointerWorldMm() : null)
    } else if (!pointDraft && !modifier && (key === 'delete' || key === 'backspace') && visibleSelection.length) {
      event.preventDefault()
      deleteSelection()
    } else if (!modifier && key === nav.bindings.rotate && (tool === 'prop' || buildingGroup || movable.some(item => item.kind === 'prop'))) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) {
        if (tool === 'prop') rotateStamp(event.shiftKey)
        else if (tool === 'decal') setDecalRotationDeg(deg => (deg + (event.shiftKey ? 315 : 45)) % 360)
        else rotateSelection(event.shiftKey)
      }
    } else return
    setContextMenu(null)
  })
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => workspaceShortcut(event)
    document.addEventListener('keydown', keyboard, true)
    return () => document.removeEventListener('keydown', keyboard, true)
  }, [])

  async function capturePng() {
    const host = threeHost.current
    const requested = applied.current
    if (!show3D || !host || !requested || requested.doc !== doc) return null
    const engine = requested.runtime.engine
    const readApplied = () => {
      const scope = currentScope.current
      if (threeHost.current !== host || host.style.visibility === 'hidden' || !scope?.show3D
        || scope.gm !== isGM || scope.floor !== activeFloor.id || store.getSnapshot() !== doc) return null
      return applied.current
    }
    return captureAppliedView(view, audience, readApplied, engine, async () => true, async () => {
      const pose = engine.getCapturePose()
      if (!pose) return null
      const { capturePerspectivePng } = await import('./perspective-export.js')
      return capturePerspectivePng({
        view, pose, scene: requested.scene, composition: requested.composition,
        publicScene: requested.publicScene, stackedViews, extensionHost, labelMode: showSandTableLabels ? labelMode : 'none',
        surfaceTextureMode: surfaceMode,
      })
    })
  }

  function changeRenderProfile(profile: RenderProfilePreference) {
    setRenderProfile(profile)
    renderProfilePreference.save(profile)
  }

  function changeControlPreset(next: ControlPreset) {
    setControlPreset(next)
    controlPreference.save(next)
  }

  function changePlanQuality(next: PlanQuality) {
    setPlanQuality(next)
    planPreference.save(next)
    if (threeError) {
      setThreeError(null)
      setThreeAttempt(attempt => attempt + 1)
    }
  }

  function atmosphere(patch: Partial<EnvironmentV2>) {
    store.setEnvironment(patch)
  }

  function changeTime(next: TimeOfDay) {
    const [, sunAzimuthDeg, elevation] = timeAnchors[next]
    const sunElevationDeg = next === 'night' ? -20 : elevation
    const visuals3D = doc.environment.visuals3D
    const light = visuals3D?.light
    atmosphere({ timeOfDay: next, sunAzimuthDeg, sunElevationDeg, ...(light?.minute !== undefined &&
      { visuals3D: { ...visuals3D, light: { ...light, minute: -1 } } }) })
  }

  function applyBlueprint(next: WorldDocumentV2) {
    const current = store.getSnapshot()
    const assets = Object.fromEntries(Object.entries(next.assets).map(([id, asset]) => {
      if (asset.dataUrl?.startsWith('blob:')) throw new Error('蓝图引用了临时素材地址。请导入内嵌素材的完整蓝图。')
      const saved = next.id === current.id && Object.hasOwn(current.assets, id) ? current.assets[id] : undefined
      if (!asset.dataUrl && saved?.dataUrl && asset.mimeType === saved.mimeType
        && asset.pixelWidth === saved.pixelWidth && asset.pixelHeight === saved.pixelHeight) {
        return [id, { ...asset, dataUrl: saved.dataUrl }]
      }
      return [id, asset]
    }))
    return replaceScene({ ...next, assets })
  }

  function replaceScene(next: WorldDocumentV2, startIn3D?: boolean) {
    if (!canLeaveEditor()) return false
    const current = store.getSnapshot()
    const replacement = { ...next, id: current.id }
    if (!store.replaceDocument(replacement) && JSON.stringify(replacement) !== JSON.stringify(current)) {
      throw new Error('工作区未能应用地图。')
    }
    editor.current?.cancelDraft()
    session.clear()
    setPaused(undefined)
    const initial = openingView(next, undefined, audience)
    setPlanConfig(defaultPlanViewSliceConfig())
    changeFloor(initial.floorId)
    chooseTool('select')
    setTab('inspect')
    setHidden([])
    setClipboard(null)
    setEyedropperActive(false)
    setEyedropperHover(null)
    setOnionSkinMode('off')
    setThumbnail(null)
    setComposition(initial.composition)
    requestViewpoint(initial.pose && { id: initial.pose.id, arrive: false })
    setRoofMode(initial.pose?.roofMode)
    setCamera(undefined)
    reframeScene(revision => revision + 1)
    if (startIn3D !== undefined) setViewMode(startIn3D ? '3d' : '2d')
    if (startIn3D) setDrawerOpen(false)
    requestAnimationFrame(() => editor.current?.fitToView())
    setModal(null)
    return true
  }

  function openCatalog() {
    setCatalogCenter(editor.current?.getViewport().centerMm ?? placementCenter())
    setModal('catalog')
  }

  function finishScenery(houses: boolean, expanded: boolean, roomId?: string) {
    markPlacement()
    setModal(null)
    setEditError(null)
    chooseTool('select')
    selectHit(roomId ? { kind: 'room', id: roomId } : null)
    if (houses) setRoofMode('exterior')
    if (expanded) requestAnimationFrame(() => editor.current?.fitToView())
  }

  function renderLayerField() {
    if (!layerOwner || !hit || hit.kind === 'privacyMask' || hit.kind === 'decal') return null
    const ref = hit.kind === 'opening' ? { kind: 'wall' as const, id: hit.wallId } : { kind: hit.kind, id: hit.id }
    return <>
      <div className="sw-inline-field"><label htmlFor={entityLayerId}>{hit.kind === 'opening' ? '墙体所属图层' : '所属图层'}</label>
        <select id={entityLayerId} value={layerOwner.layerId ?? ''} disabled={selectedLocked} onChange={event => {
          const layerId = event.currentTarget.value || null
          apply(() => store.setEntityLayer(ref, layerId))
        }}>
          <option value="">默认图层</option>
          {layers.map(layer => <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>)}
        </select>
      </div>
      {doc.relations?.spatialVersion !== undefined && <SpaceField doc={doc} floorId={activeFloor.id} id={ref.id}
          spaceId={layerOwner.spaceId} disabled={selectedLocked} onChange={id => apply(() => store.setEntitySpace(hitGroup[hit.kind], ref.id, id))} />}
      {doc.relations?.spatialVersion === 2 && !layerOwner.spaceId &&
        ((hit.kind === 'room' && selectedRoom) || (hit.kind === 'prop' && selectedProp && !selectedProp.roomId)
          || (hit.kind === 'path' && selectedPath?.kind === 'road')) && <>
        <SpatialCheck label="指定落脚标高" disabled={selectedLocked} value={layerOwner.supportElevationMm !== undefined}
          onChange={enabled => changeSupport(enabled ? activeFloor.elevationMm : undefined)} />
        {layerOwner.supportElevationMm !== undefined && <Metres label="落脚参考标高"
          value={layerOwner.supportElevationMm} disabled={selectedLocked} onChange={changeSupport} />}
      </>}
        {selectedLocked && <span className="sw-lock-badge">{groupLocked(hitGroup[hit.kind])
        ? `「${groups[hitGroup[hit.kind]]}」分类已锁定，仅可查看` : '所属图层已锁定，无法编辑'}</span>}
    </>
  }

  function changeSupport(supportElevationMm: number | undefined) {
    if (hit?.kind === 'room') apply(() => store.updateRoom(hit.id, { supportElevationMm }))
    if (hit?.kind === 'path') apply(() => store.updatePath(hit.id, { supportElevationMm }))
    if (hit?.kind === 'prop') apply(() => store.updateProp(hit.id, { supportElevationMm }))
  }

  function moveLayer(index: number, step: -1 | 1) {
    const target = index + step
    if (!layers[target]) return
    const ordered = [...layers]
    ordered[index] = layers[target]
    ordered[target] = layers[index]
    apply(() => store.replaceDocument({ ...doc, layers: ordered.map((layer, order) => ({ ...layer, order })) }))
  }

  function renderViews() {
    return <PanelSection title="2D 画布视图">
      {renderAirVisibility()}
      <div className="sw-tool-choices">{entries(mapViews).map(([id, label]) =>
        <button type="button" className="sw-button" key={id} aria-pressed={mapView === id} onClick={() => applyMapView(id)}>{label}</button>)}</div>
      <SelectField label="地形着色" choices={{ off: '关闭', elevation: '高度', slope: '坡度' }}
        value={relief === 'contours' ? 'off' : relief} onChange={next => { setRelief(next); setAnalysis(next) }} />
      {entries(aids).map(([id, label]) => <label key={id} className="sw-check"><input type="checkbox" checked={guides.includes(id)}
        onChange={() => setGuides(current => current.includes(id) ? current.filter(v => v !== id) : [...current, id])} />{label}</label>)}
      <label className="sw-check"><input type="checkbox" checked={showSightlines} onChange={() => setShowSightlines(!showSightlines)} />视线遮挡</label>
      <p className="sw-muted">辅助显示仅供编辑，不会写入玩家地图。</p>
    </PanelSection>
  }

  function renderAirVisibility() {
    return <label className="sw-check"><input type="checkbox" checked={showAirborne}
      onChange={event => setShowAirborne(event.currentTarget.checked)} />显示空中物体</label>
  }

  function renderSupportToggle(kind: 'prop' | 'light', entity: { id: Id; airborne?: true }) {
    return <>
      <label className="sw-check"><input type="checkbox" checked={!!entity.airborne} disabled={selectedLocked}
        onChange={event => apply(() => store.setEntityAirborne(kind, entity.id, event.currentTarget.checked))} />允许悬空</label>
      {(entity.airborne || supportWarnings.includes(entity.id)) && <button type="button" className="sw-button" disabled={selectedLocked}
        onClick={() => apply(() => store.dropEntityToSupport(kind, entity.id))}>贴落最近平面</button>}
    </>
  }

  function renderSupportIssues() {
    if (!supportIssues.length) return null
    return <section className="sw-support-list" aria-label="悬空告警">
      <strong>悬空告警 · {supportIssues.length}</strong>
      <p>这些对象已失去支撑，原位保留。可定位后移动或补画地面。</p>
      {supportIssues.map(({ id, kind, positionMm, elevationMm }) => {
        const item = view[hitGroup[kind]].find(entry => entry.id === id)
        const locked = isGroupLocked({ kind, id }) || isLayerLocked(doc, item?.layerId)
        return <div key={id}>
          <span>{item && 'name' in item && item.name || groups[hitGroup[kind]]} · {elevationMm / 1000} m</span>
          <button type="button" className="sw-button" onClick={() => {
            chooseTool('select')
            selectHit({ kind, id })
            editor.current?.centerOn(positionMm)
            if (show3D) runtime?.engine.centerOn(positionMm)
            setLeftOpen(false)
            setDrawerOpen(true)
          }}>定位移动</button>
          {(kind === 'prop' || kind === 'light') && <>
            <button type="button" className="sw-button" disabled={locked} onClick={() => apply(() => store.dropEntityToSupport(kind, id))}>贴落最近平面</button>
            <button type="button" className="sw-button" disabled={locked} onClick={() => apply(() => store.setEntityAirborne(kind, id, true))}>设为允许悬空</button>
          </>}
        </div>
      })}
    </section>
  }

  function renderLayers() {
    const counts = new Map<Id, number>()
    for (const collection of [authorizedView.rooms, authorizedView.walls, authorizedView.terrainAreas, authorizedView.paths, authorizedView.props, authorizedView.lights, authorizedView.notes]) {
      for (const { layerId } of collection) if (layerId !== undefined) counts.set(layerId, (counts.get(layerId) ?? 0) + 1)
    }
    return <PanelSection title="图层管理">
      {renderAirVisibility()}
      {renderSupportIssues()}
      <p className="sw-muted">取消勾选可隐藏整类对象。锁定后仍能选择并查看属性。分类设置只在本次编辑生效，不影响玩家所见。</p>
      <div className="sw-auto-layers">{entries(groups).map(([key, label]) => {
        const locked = lockedGroups.includes(key)
        const action = (locked ? '解锁' : '锁定') + label + '分类'
        const Icon = locked ? LockKeyhole : LockKeyholeOpen
        return <div key={key}>
          <label className="sw-check"><input type="checkbox" checked={!hidden.includes(key)} onChange={() => {
            setEditError(null)
            setHidden(items => items.includes(key) ? items.filter(v => v !== key) : [...items, key])
          }} />{label} <small>{authorizedView[key].length}</small></label>
          <button type="button" className="sw-icon-button" aria-label={action} title={action} aria-pressed={locked}
            onClick={() => {
              setEditError(null)
              setLockedGroups(items => items.includes(key) ? items.filter(v => v !== key) : [...items, key])
            }}><Icon size={15} aria-hidden="true" /></button>
        </div>
      })}</div>
      <h3>自定义图层</h3>
      <form className="sw-layer-create" onSubmit={event => {
        event.preventDefault()
        const name = newLayerName.trim()
        if (name && apply(() => store.addLayer(name))) setNewLayerName('')
      }}>
        <input aria-label="图层名称" placeholder="图层名称" maxLength={80} value={newLayerName} onChange={event => setNewLayerName(event.currentTarget.value)} />
        <button type="submit" className="sw-button" disabled={!newLayerName.trim()}>新建图层</button>
      </form>
      {layers.length > 0 && <ul className="sw-manager-list" aria-label="用户图层">{layers.map((layer, index) => <li key={layer.id}>
        <div className="sw-item-info"><strong>{layer.name}</strong><small>本层 {counts.get(layer.id) ?? 0} 项</small></div>
        {layers.length > 1 && <div className="sw-layer-order">
          <button type="button" className="sw-icon-button" aria-label="上移图层" title="上移图层" disabled={index === 0}
            onClick={() => moveLayer(index, -1)}><ChevronUp size={13} aria-hidden="true" /></button>
          <button type="button" className="sw-icon-button" aria-label="下移图层" title="下移图层" disabled={index === layers.length - 1}
            onClick={() => moveLayer(index, 1)}><ChevronDown size={13} aria-hidden="true" /></button>
        </div>}
        <button type="button" className="sw-button" onClick={() => apply(() => store.updateLayer(layer.id, { visible: !layer.visible }))}>
          {layer.visible ? '隐藏' : '显示'}</button>
        <button type="button" className="sw-button" onClick={() => apply(() => store.updateLayer(layer.id, { locked: !layer.locked }))}>
          {layer.locked ? '解锁' : '锁定'}</button>
        <DeleteButton onClick={() => apply(() => store.deleteLayer(layer.id))} />
      </li>)}</ul>}
    </PanelSection>
  }

  function renderTemplateLibrary() {
    return <PanelSection title="房间与布景模板库">
      {movable.length === 1 && saveGroupButton}
      {templates.length ? <>
        <div className="sw-inline-field"><label htmlFor={templateRotationId}>盖章旋转</label><select id={templateRotationId} value={quarterTurns}
          onChange={event => setQuarterTurns(templateRotations[event.currentTarget.selectedIndex])}>
          {templateRotations.map(turns => <option key={turns} value={turns}>{turns * 90}°</option>)}
        </select></div>
        <ul className="sw-manager-list" aria-label="已存模板">{templates.map(template => <li key={template.id}>
          <div className="sw-item-info"><strong>{template.name}</strong>
            <small><span className="sw-template-kind">{template.kind === 'room' ? '房间' : '布景'}</span>
              {template.footprintMm.width / 1000} m × {template.footprintMm.height / 1000} m</small></div>
          <button type="button" className="sw-button" onClick={() => stampTemplate(template)}>盖章放入</button>
          <DeleteButton onClick={() => void changeTemplates(() => templateStorage.deleteTemplate(template.id))} />
        </li>)}</ul>
      </> : <p className="sw-muted">暂无模板</p>}
      <div className="sw-actions">
        <button type="button" className="sw-button" disabled={!templates.length} onClick={() => void libraryAction(exportTemplates, '模板库')}>导出模板库 (.zip)</button>
        <button type="button" className="sw-button" onClick={() => templateInput.current?.click()}>导入模板库 (.zip)</button>
        <input ref={templateInput} type="file" accept=".zip" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void changeTemplates(() => importTemplates(file))
        }} />
      </div>
    </PanelSection>
  }

  function renderBuildingAppearanceSection() {
    if (!building) return null
    const unit = selectedRoom ?? view.rooms.find(room => selectedWall ? selectedWall.roomIds.includes(room.id)
      : room.buildingId === building.id)
    const frontage = unit?.frontage
    const town = view.packId === 'fantasy-medieval'
    const changeUnit = (patch: Partial<FrontageV2>) => {
      if (unit && apply(() => store.updateRoomFrontage(unit.id, patch))) setRoofMode('exterior')
    }
    const locked = groupLocked('rooms') || groupLocked('walls') || isBuildingLocked(doc, building)
    const content = <>
      <SelectField label="整栋主题" choices={choicesForPack(building.packId)} value={building.packId ?? ''}
        onChange={packId => apply(() => store.setBuildingPackId(building.id, packId || null))} />
      {frontage && unit ? <>
        {building.roomIds.length > 1 && <label className="sw-field"><span>同排住户</span>
          <select value={unit.id} onChange={event => selectHit({ kind: 'room', id: event.target.value })}>
            {view.rooms.filter(room => room.buildingId === building.id).map((room, index) =>
              <option key={room.id} value={room.id}>{index + 1} · {room.name}</option>)}
          </select></label>}
        <FrontageFields frontage={frontage} town={town} changeUnit={changeUnit} />
      </> : <>
        <SelectField label="屋顶形态" choices={roofStyles} value={building.roof.style}
          onChange={style => apply(() => store.updateBuildingRoof(building.id, { style, pitchDeg: defaultPitchDeg(style) }))} />
        <SelectField label="屋顶材质" choices={roofMaterials} value={building.roof.material}
          onChange={material => apply(() => store.updateBuildingRoof(building.id, { material }))} />
        <label className="sw-check"><input type="checkbox" checked={building.roof.hasChimney ?? false}
          onChange={event => apply(() => store.updateBuildingRoof(building.id, { hasChimney: event.currentTarget.checked }))} /> 烟囱</label>
        {building.facade && <SelectField label={view.rooms.some(room => room.buildingId === building.id && room.frontage)
          ? '扩建部分墙体' : '整栋墙体'} choices={wallStyles} value={building.wallStyle}
          onChange={style => apply(() => store.updateBuildingWallStyle(building.id, style))} />}
        {unit && unit.buildingId === building.id && building.roomIds.length === 1 && town &&
          <button type="button" className="sw-button" onClick={() => changeUnit({ storeys: 1, wallStyle: building.wallStyle, roof: building.roof,
            roofTone: building.roof.material === 'terracotta' ? 'clay' : building.roof.material === 'wood-shingle' ? 'ochre' : 'slate' })}>
            使用街坊外观</button>}
      </>}
      {building.facade && <>
        {frontage && building.roomIds.length > 1 && <p className="sw-muted">墙脚风化对同排生效。</p>}
        <label className="sw-inline-field">墙脚风化
          <select aria-label="墙脚风化" value={building.facade.weathering}
            onChange={event => apply(() => store.updateBuildingFacade(building.id, { weathering: Number(event.target.value) }))}>
            {[0, .25, .5, .75, 1].includes(building.facade.weathering) ? null
              : <option value={building.facade.weathering}>当前 {Math.round(building.facade.weathering * 100)}%</option>}
            <option value={0}>干净</option><option value={.25}>轻微</option><option value={.5}>适中</option>
            <option value={.75}>明显</option><option value={1}>斑驳</option>
          </select>
        </label>
      </>}
    </>
    return <CollapsibleSection title={frontage ? '本户外观' : `${building.name || '建筑'} · 屋顶与外观`}>
      {locked ? <fieldset className="sw-locked-fields" disabled>{content}</fieldset> : content}
    </CollapsibleSection>
  }

  async function importUnderlay(file: File) {
    const floorId = activeFloor.id
    setEditError(null)
    try {
      const { asset, underlay } = await readUnderlay(file, activeFloor.boundsMm)
      const floor = store.getSnapshot().floors.find(item => item.id === floorId)
      if (!currentScope.current?.gm || currentScope.current.floor !== floorId || !floor || floor.underlay) return
      commitAssetEdit(draft => draft.upsertAsset(asset) && draft.setFloorUnderlay(floorId, underlay))
    } catch (error) { setEditError(`无法导入底图 · ${detail(error)}`) }
  }

  async function importHeightmap(file: File) {
    if (!isGM || importingHeightmap) return
    const floorId = activeFloor.id
    setImportingHeightmap(true)
    setEditError(null)
    try {
      const image = await readGrayscaleHeightmap(file)
      const scope = currentScope.current
      if (!scope?.gm || scope.floor !== floorId) return
      const floor = store.getSnapshot().floors.find(item => item.id === floorId)
      if (!floor) return
      const { x, y, width, height } = reliefBounds(filterWorldForAudience(store.getSnapshot(), 'player', floor.id))
      const cellSizeMm = Math.max(1000, Math.ceil(Math.max(width, height) / 256))
      if (cellSizeMm > 10000) throw new Error('高度图的宽度和深度最多为 2560 米。')
      const heightfield = heightfieldFromGrayscale({
        ...image, originMm: { x, y }, spanWidthMm: width, spanDepthMm: height,
        cellSizeMm, minElevationMm: -1000, maxElevationMm: 4000,
      })
      if (!store.setFloorHeightfield(floor.id, heightfield, { replaceLandforms: true })) {
        notifyToast(store.getLastError() ?? '高度图未引起地形变化或无法应用，请检查当前楼层与图片。', { tone: 'warning' })
      }
    } catch (error) {
      if (currentScope.current?.gm && currentScope.current.floor === floorId) {
        setEditError(`无法导入高度图 · ${detail(error)}`)
      }
    } finally {
      if (currentScope.current) setImportingHeightmap(false)
    }
  }

  function renderGroupAction(ref: RelationGroupRef, group?: Id) {
    if (!group && (!relationsEnabled || relationGroupIds(view, ref).length < 2)) return null
    const label = ref.kind === 'prop' ? '拼接组合' : '水域与桩台组合'
    return <button className="sw-button" type="button" disabled={selectedLocked}
      title={group ? '恢复随自动联动开关变化' : '固定当前组合成员，关闭自动联动后仍然有效。原件仍可单独编辑。'}
      onClick={() => group ? restoreRelations(draft => draft.releaseRelationGroup(ref)) : apply(() => store.bakeRelationGroup(ref))}>
      {group ? '解除' : '固化'}{label}
    </button>
  }

  function renderSelectedWaterSection() {
    if (!selectedFluid) return null
    return <PanelSection key={selectedFluid.id} title="所选水域" locked={selectedLocked}
      actions={<FluidPreviewControls preview={fluidPreview} onChange={setFluidPreview} show3D={show3D} onShow3D={() => setViewMode('split')} />}>
      <FluidInspector area={selectedFluid} view={view} editMode={editingFluid} brush={fluidBankBrush} onBrush={setFluidBankBrush}
        onMode={chooseFluidEdit} onPatch={patch => editFluid(selectedFluid.id, patch)}
        onDraft={patch => setFluidDraft(patch ? { areaId: selectedFluid.id, patch } : undefined)} />
      <WaterExtraFields area={selectedFluid} grid={grid} disabled={selectedLocked}
        onUpdate={patch => apply(() => store.updateTerrainArea(selectedFluid.id, patch))} />
      {renderGroupAction({ kind: 'terrain', id: selectedFluid.id }, selectedFluid.bakedWaterGroup)}
      {relationsEnabled && !selectedFluid.bakedWaterGroup && <label className="sw-check">
        <input type="checkbox" disabled={selectedLocked} checked={selectedFluid.autoWaterMerge !== false}
          onChange={event => apply(() => store.updateTerrainArea(selectedFluid.id, { autoWaterMerge: event.currentTarget.checked }))} />
        <span>与邻水合并或形成跌水</span>
      </label>}
      <SelectField label="水域可见性" value={selectedFluid.visibility} choices={noteVisibility}
        onChange={visibility => apply(() => store.updateTerrainArea(selectedFluid.id, { visibility }))} />
      {renderLayerField()}
      <div className="sw-fluid-fields">
        <button type="button" className="sw-button" onClick={() => selectNew('terrainArea', apply(() => store.duplicateTerrainArea(selectedFluid.id)))}>
          复制水域</button>
        {doc.floors.length > 1 && <label className="sw-field"><span>移到楼层</span>
          <select value="" onChange={event => {
            const destination = event.currentTarget.value
            if (apply(() => store.moveTerrainAreaToFloor(selectedFluid.id, destination))) {
              changeFloor(destination, selectedFluid.id)
            }
          }}>
            <option value="" disabled>选择楼层</option>
            {doc.floors.filter(floor => floor.id !== activeFloor.id).map(floor => <option key={floor.id} value={floor.id}>{floor.name}</option>)}
          </select>
        </label>}
      </div>
    </PanelSection>
  }

  function renderSculptSection() {
    if (!ownsTerrain) {
      const host = floors.find(floor => floor.id === activeFloor.surfaceHostFloorId)
      return <PanelSection title="塑造地形">
        <p className="sw-muted">{host ? '本层贴合其他楼层的地表。请切到对应楼层塑形。'
          : '本层按固定标高建造。如需塑形，可在楼层设置中选择连续地形或独立地块。'}</p>
        {host ? <button type="button" className="sw-button" onClick={() => changeFloor(host.id)}>切换到{host.name}塑形</button>
          : <button type="button" className="sw-button" onClick={() => openSpatialTool('floor')}>设置本层地形</button>}
        <button type="button" className="sw-button" onClick={() => openSpatialTool('excavation')}>凿岩掏洞</button>
      </PanelSection>
    }
    return <SculptPanel floor={sculptFloor} brush={sculpt} change={setSculpt} analysis={analysis} onAnalysis={setAnalysis}
      readout={terrainReading} show3D={show3D} drag={dragTerrain} onDrag={setDragSculpt}>
      <button type="button" className="sw-button" onClick={() => openSpatialTool('excavation')}>凿岩掏洞</button>
      <button type="button" className="sw-button" onClick={() => openSpatialTool('escarpment')}>立体崖壁</button>
      <details className="sw-grading">
        <summary>工程整地</summary>
        <Grading key={activeFloor.id + ':' + hit?.id} view={view} selected={hit?.id} onApply={applyTerrainOperation} />
      </details>
      <SeaLevel onApply={applyTerrainOperation} />
      {gradeMessage}
      <div className="sw-actions">
        <button type="button" className="sw-button" disabled={importingHeightmap}
          onClick={() => heightmapInput.current?.click()}>导入灰度高度图 (PNG)</button>
        <input ref={heightmapInput} type="file" hidden accept="image/png,image/webp,image/jpeg" aria-label="导入灰度高度图"
          disabled={importingHeightmap} onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void importHeightmap(file)
          }} />
        <button type="button" className="sw-button" disabled={!hasNonZeroHeightfield(activeFloor.heightfield)}
          onClick={() => apply(() => store.setFloorHeightfield(activeFloor.id, undefined))}>全部整平</button>
      </div>
    </SculptPanel>
  }

  function renderStageEdgeSection() {
    return <CollapsibleSection title="3D 舞台边缘">
      <Segmented label="3D 舞台边缘" choices={stageModes} value={doc.environment.stageMode ?? 'plinth'}
        onChange={stageMode => apply(() => store.setEnvironment({ stageMode }))} />
    </CollapsibleSection>
  }

  function renderUnderlaySection() {
    const underlay = activeFloor.underlay
    const update = (patch: Partial<FloorUnderlayV2>) => underlay && apply(() => store.setFloorUnderlay(activeFloor.id, { ...underlay, ...patch }))
    return <CollapsibleSection title="描图底图参考层">
      {underlay ? <>
        <button type="button" className="sw-button" onClick={() => setModal('underlay')}>校准底图</button>
        <label className="sw-field"><span>不透明度 · {Math.round(underlay.opacity * 100)}%</span>
          <input type="range" min="0.1" max="1" step="0.05" value={underlay.opacity}
            onChange={event => update({ opacity: event.currentTarget.valueAsNumber })} /></label>
        <div className="sw-underlay-grid">
          <MeterInput label="宽度" mm={underlay.boundsMm.width} positive onCommit={width => update({ boundsMm: {
            ...underlay.boundsMm, width, height: Math.max(1, Math.round(underlay.boundsMm.height * width / underlay.boundsMm.width)),
          } })} />
          <MeterInput label="偏移 X" mm={underlay.boundsMm.x} onCommit={x => update({ boundsMm: { ...underlay.boundsMm, x } })} />
          <MeterInput label="偏移 Y" mm={underlay.boundsMm.y} onCommit={y => update({ boundsMm: { ...underlay.boundsMm, y } })} />
        </div>
        <label className="sw-check"><input type="checkbox" checked={underlay.visibility === 'public'}
          onChange={event => update({ visibility: event.currentTarget.checked ? 'public' : 'gm' })} />允许玩家视图与导出可见（默认仅主持人可见）</label>
        <button type="button" className="sw-button" onClick={() => apply(() => store.setFloorUnderlay(activeFloor.id, null))}>移除底图</button>
      </> : <>
        <button type="button" className="sw-button" onClick={() => underlayInput.current?.click()}>导入描图底图 (PNG/WebP/JPG)</button>
        <input ref={underlayInput} type="file" hidden accept="image/png,image/webp,image/jpeg" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void importUnderlay(file)
        }} />
      </>}
      <p className="sw-muted">默认仅主持人可见，不会泄漏到玩家视角或玩家导出。</p>
    </CollapsibleSection>
  }

  function renderMapTokenControls() {
    return <Suspense key="map-tokens" fallback={<p className="sw-muted">正在打开棋子库…</p>}>
      <MapTokenPanel store={store} selectedProp={selectedProp} initialId={tokenLibraryId}
        onWorkshop={atlas?.onOpenWorkshop && (item => {
          if (!canLeaveEditor()) return Promise.resolve()
          const point = editor.current?.getViewport().centerMm ?? placementCenter()
          return atlas.onOpenWorkshop!({ mapId: doc.id, floorId: activeFloor.id,
            pointMm: { x: Math.round(point.x), y: Math.round(point.y) } }, item)
        })} onArm={(placement, libraryId) => {
          setTokenLibraryId(libraryId)
          setFurniture(null)
          setArmedAsset(null)
          setTokenStamp(placement)
          chooseTool('prop')
        }} />
    </Suspense>
  }

  function renderPropRandomizer() {
    if (!singleProp) return null
    return <div className="sw-prop-randomizer" role="group" aria-label="单件随机化">
      {variantPresets.length > 0 && <div className="sw-ws-segments" role="group" aria-label="微变体快选">
        {variantPresets.map(({ variantIndex, modelSeed }) => <button key={modelSeed} type="button"
          aria-label={`微变体 ${variantIndex + 1}`} title={`微变体 ${variantIndex + 1} · 再次点击恢复随机变体`}
          aria-pressed={propRandomConfig.variantIndex === variantIndex}
          onClick={() => setPropRandomConfig(current => ({
            ...current, variantIndex: current.variantIndex === variantIndex ? undefined : variantIndex,
          }))}>{variantIndex + 1}</button>)}
      </div>}
      <label className="sw-check"><input type="checkbox" checked={propRandomConfig.randomizeRotation}
        onChange={() => setPropRandomConfig(current => ({ ...current, randomizeRotation: !current.randomizeRotation }))} />随机旋转</label>
      <label className="sw-check"><input type="checkbox" checked={propRandomConfig.randomizeScale}
        onChange={() => setPropRandomConfig(current => ({ ...current, randomizeScale: !current.randomizeScale }))} />随机微缩放</label>
      <button type="button" className="sw-button" title={`当前种子 ${propRandomConfig.seed}`}
        onClick={() => setPropRandomConfig(rerollPropPlacementSeed)}>重抽种子</button>
    </div>
  }
  function renderProps() {
    const stampName = tokenStamp?.name ?? armedAsset?.name ?? furniture?.label ?? stamp.label
    const stampKey = propCatalogKey(stamp)
    const favorite = !!placementCatalogId && assetFavorites.has(placementCatalogId)
    const placementName = tool === 'prop-scatter' && scatterPreset !== 'current' ? scatterPresets[scatterPreset] : stampName
    return <>
      <div className="sw-props-mode-bar" role="group" aria-label="物品库视图">
        <div className="sw-segmented">
          <button type="button" aria-pressed={propsViewMode === 'catalog'} onClick={() => setPropsViewMode('catalog')}>物件目录</button>
          <button type="button" aria-pressed={propsViewMode === 'unified'}
            title={catalogData.entries.length > 0 ? `共 ${catalogData.entries.length} 项素材（CC0 / 内置 / 个人）` : '全量素材库'}
            onClick={() => setPropsViewMode('unified')}>全量素材库</button>
        </div>
        {propsViewMode === 'catalog' && <button type="button" className="sw-button" onClick={() => openUnifiedImport('prop')}>
          <Plus size={13} aria-hidden="true" /> 导入
        </button>}
      </div>
      {propsViewMode === 'unified' ? <>
        <section className="sw-panel-section" aria-label="统一素材库操作">
          <header className="sw-prop-catalog-heading">
            <h3>{tool === 'prop' ? `放置 · ${stampName}` : '统一素材库'}</h3>
            <button type="button" className="sw-button" title="停止放置并切换到选择/移动（Esc）" aria-keyshortcuts="Escape"
              onClick={() => { chooseTool('select'); canvas.current?.focus({ preventScroll: true }) }}>
              <MousePointer2 size={14} aria-hidden="true" />选择/移动
            </button>
          </header>
          {show3D && activeThreePack && !furniture && <SelectField label="3D 放置面" choices={placementModes} value={placementMode} onChange={setPlacementMode} />}
          {viewMode === '3d' && <button type="button" className="sw-button sw-button-primary" onClick={() => placeAtCenter(buildCatalogProp(stamp))}>
            <Plus size={15} aria-hidden="true" /> 放到中心 · {stampName}
          </button>}
        </section>
        <AssetLibraryPanel
          entries={catalogData.entries}
          activeEntryId={tool === 'prop' ? placementCatalogId : null}
          favoriteIds={assetFavorites}
          recentIds={assetRecentIds}
          packId={catalogPackId}
          weatheringLevel={effectiveWeathering}
          onSelectPlaceEntry={armUnifiedPlaceEntry}
          onSelectOpeningEntry={selectOpeningFromLibrary}
          onSelectSurfaceEntry={selectSurfaceFromLibrary}
          onOpenImport={role => openUnifiedImport(role)}
          onToggleFavorite={toggleAssetCatalogFavorite}
          onEditPersonalEntry={entry => {
            const item = libraryItems.find(candidate => candidate.id === entry.personalItemId)
            if (item) setEditingPersonalAsset(item)
          }}
          onRequestThumb={requestLazyModelThumb}
        />
      </> : <>
        <section className="sw-panel-section sw-prop-catalog" aria-label="物件目录">
          <header className="sw-prop-catalog-heading">
            <SelectField label="素材主题" choices={packChoices} value={catalogPackOverride} onChange={setCatalogPackOverride} />
            <button type="button" className="sw-button" title="停止放置并切换到选择/移动（Esc）" aria-keyshortcuts="Escape"
              aria-label={tokenStamp ? `结束落子 · ${tokenStamp.name}` : undefined} onClick={() => {
                chooseTool('select')
                canvas.current?.focus({ preventScroll: true })
              }}><MousePointer2 size={14} aria-hidden="true" />{tokenStamp ? '结束落子' : '选择/移动'}</button>
          </header>
          <input type="search" aria-label="搜索物件" placeholder="搜索物件" value={propSearch} onChange={event => setPropSearch(event.currentTarget.value)} />
          <Segmented label="物件分组" choices={propGroups} value={propGroup} onChange={setPropGroup} />
          <AssetPlaceTagFilters entries={propCatalogEntries} place={propPlace} tags={propTags} onPlace={setPropPlace} onTags={setPropTags} />
          <div className="sw-prop-placement">
            <p role="status" title={furniture ? `每次放置 ${furniture.parts.length} 件，整套可一步撤销` : placementName}>
              {tool === 'prop-scatter' ? '撒点笔刷' : continuous || tokenStamp ? '连续放置' : '单次放置'} · <strong>{placementName}</strong>
              {furniture && `（${furniture.parts.length} 件/次）`}
            </p>
            {placementCatalogId && <button type="button" className="sw-button sw-catalog-star" aria-pressed={favorite}
              aria-label={`${favorite ? '★' : '☆'} ${stampName}`} title={`${favorite ? '取消收藏' : '收藏'}「${stampName}」`}
              onClick={() => toggleAssetCatalogFavorite(placementCatalogId)}>{favorite ? '★' : '☆'}</button>}
          </div>
          <div className="sw-actions">
            <Segmented label="收藏与最近" choices={{ all: '全部', stars: '收藏', recent: '最近' }} value={libraryFilter} onChange={setLibraryFilter} />
            <button type="button" className="sw-button sw-lib-reset"
              disabled={!propSearch && propPlace === 'all' && !propTags.length && propGroup === 'all' && libraryFilter === 'all'}
              onClick={() => {
                setPropSearch(''); setPropGroup('all'); setPropPlace('all'); setPropTags([]); setLibraryFilter('all')
              }}>清空筛选</button>
          </div>
          <div className="sw-prop-results" role="group" aria-label="物件结果"
            ref={restoreList} onScroll={event => { listScroll.current = event.currentTarget.scrollTop }}>
            {catalog.sets.length > 0 &&
              <div className="sw-furniture-sets" role="group" aria-label="成套家具">
                {catalog.sets.map(set => <button className="sw-catalog-item" key={set.label} type="button" aria-pressed={furniture === set}
                  title={set.parts.map(part => part.name).join(' · ')} onClick={() => armFurnitureSet(set)}>
                  <CatalogPreview item={set} packId={catalogPackId} weatheringLevel={effectiveWeathering} /><span>{set.label}</span></button>)}
              </div>}
            <div className="sw-catalog">
              {catalog.items.map(item => <button type="button" className="sw-catalog-item" key={propCatalogKey(item)}
                aria-pressed={!tokenStamp && !armedAsset && !furniture && (tool === 'prop' || (tool === 'prop-scatter' && scatterPreset === 'current')) && stampKey === propCatalogKey(item)}
                title={`${PROP_GROUP_LABELS[item.group]} · ${formatSize(item.defaultSizeMm.width, item.defaultSizeMm.depth, grid)}`}
                onClick={() => {
                  setFurniture(null)
                  setTokenStamp(null)
                  setArmedAsset(null)
                  setStamp(item)
                  if (tool === 'prop-scatter') setScatterPreset('current')
                  else chooseTool('prop')
                }}>
                <CatalogPreview item={item} packId={catalogPackId} weatheringLevel={effectiveWeathering} /> <span>{item.label}</span>
              </button>)}
            </div>
            {!catalog.items.length && !catalog.sets.length && <p className="sw-muted">没有匹配的物件</p>}
          </div>
          {show3D && activeThreePack && !furniture && <SelectField label="3D 放置面" choices={placementModes} value={placementMode} onChange={setPlacementMode} />}
          {viewMode === '3d' && <button type="button" className="sw-button sw-button-primary" onClick={() => placeAtCenter(buildCatalogProp(stamp))}>
            <Plus size={15} aria-hidden="true" /> 放到中心 · {stampName}
          </button>}
        </section>
        {!selectedProp?.token && renderMapTokenControls()}
        <CollapsibleSection title="导入本地物件与个人素材库">
          <PanelSection title="导入本地物件">
            <label className="sw-check"><input type="checkbox" checked={saveToLibrary}
              onChange={event => setSaveToLibrary(event.currentTarget.checked)} />同时保存到个人素材库</label>
            <div className="sw-actions">
              <button type="button" className="sw-button" disabled={importing} onClick={() => modelInput.current?.click()}>
                <Upload size={14} aria-hidden="true" /> 导入 GLB / glTF / OBJ / ZIP
              </button>
              <button type="button" className="sw-button" disabled={importing} onClick={() => imageInput.current?.click()}>
                <Upload size={14} aria-hidden="true" /> 导入 PNG / WebP / JPG
              </button>
              <button type="button" className="sw-button" disabled={importing} onClick={() => openUnifiedImport('prop')}>
                <Plus size={14} aria-hidden="true" /> 导入并打标（多用途）
              </button>
            </div>
            <p className="sw-muted">将 glTF 与 .bin 或 OBJ 与 .mtl 连同贴图，按原目录一起打成 ZIP 即可导入。</p>
            <input ref={modelInput} type="file" accept=".glb,.gltf,.obj,.zip,application/zip,model/gltf-binary,model/gltf+json" hidden onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) { setIncoming({ file, kind: 'model' }); setModal('asset') }
            }} />
            <input ref={imageInput} type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) { setIncoming({ file, kind: 'image' }); setModal('asset') }
            }} />
            {importing && <p className="sw-muted" role="status">正在读取素材…</p>}
          </PanelSection>
          <PanelSection title="个人素材库">
            <div className="sw-actions">
              <button className="sw-button" type="button" disabled={!libraryItems.length} onClick={() => void libraryAction(async () => {
                const { downloadBlob } = await import('./StudioModals.js')
                const bytes = exportAssetLibraryZip(await library.listAssets())
                downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), '个人素材库.sceneweave-assets.zip')
              })}>导出库 (.zip)</button>
              <button className="sw-button" type="button" onClick={() => libraryInput.current?.click()}>导入库 (.zip)</button>
              <input ref={libraryInput} type="file" accept=".zip" hidden onChange={event => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void libraryAction(async () => {
                  if (file.size > 128 * 1024 * 1024) throw new Error('素材库不能超过 128 MiB。')
                  const bytes = new Uint8Array(await file.arrayBuffer())
                  let items: PersonalAssetItemV2[]
                  try { items = importAssetLibraryZip(bytes) }
                  catch { throw new Error('无法读取素材库，请选择完整的素材库 ZIP 文件。') }
                  await library.importMany(items)
                  await refreshLibrary()
                })
              }} />
            </div>
            {libraryItems.length ? <ul className="sw-personal-library">{libraryItems.map(item => <li key={item.id}>
              {(item.previewAsset ?? item.textureAsset)
                ? <img loading="lazy" src={(item.previewAsset ?? item.textureAsset)!.dataUrl} alt="" />
                : <Box size={24} aria-hidden="true" />}
              <span><strong>{item.name}</strong><small>{item.modelAsset ? '3D GLB' : '2D'}</small></span>
              <button className="sw-button" type="button" onClick={() => placeLibraryItem(item)}>放置</button>
              <button className="sw-button" type="button" onClick={() => armPersonalLibraryItem(item)}>点选落位</button>
              <DeleteButton onClick={() => void libraryAction(async () => { await library.deleteAsset(item.id); await refreshLibrary() })} />
            </li>)}</ul> : <p className="sw-muted">暂无个人素材</p>}
          </PanelSection>
        </CollapsibleSection>
      </>}
    </>
  }

  function changeCamera(next: CameraPreset) {
    setTopDown(false)
    requestViewpoint(undefined)
    fromPlan.current = null
    if (next === camera) runtime?.engine.setCameraPreset(next)
    setCamera(next)
    nav.setActiveViewport('3d')
    if (!show3D) setViewMode('split')
  }

  function renderEnvironmentSummary() {
    const water = effects.singleWater
    return <PanelSection title="场景环境">
      <p className="sw-muted">{clock.minute < 0 ? times[clock.period] : formatMapTime(clock.minute)} · {effects.labels.join(' · ')}</p>
      {canFrameWater ? <button type="button" className="sw-button" onClick={() => changeCamera('waterside')}>查看水岸近景</button>
        : effects.hasGrass && !stackFloors && <button type="button" className="sw-button" onClick={() => changeCamera('street')}>查看地表近景</button>}
      <div className="sw-actions">
        {water && <button type="button" className="sw-button" onClick={() => selectHit({ kind: 'terrainArea', id: water.id })}>调整水流</button>}
        {!effects.hasWater && <button type="button" className="sw-button" onClick={() => {
          chooseTool('water')
          chooseFluidMode('river')
          setFluidLiquid('water')
        }}>绘制溪流</button>}
        <button type="button" className="sw-button" onClick={openMapProperties}>调整天气</button>
        <button type="button" className="sw-button" onClick={() => chooseTool('terrain')}>植被与地表</button>
      </div>
      {effects.hasWater && !water && <p className="sw-muted">点选一片水域可调整流速与流向。</p>}
      {isGM && (
        <div className="sw-inspector-stack">
          <label className="sw-check">
            <input
              type="checkbox"
              checked={relationsEnabled}
              onChange={event => {
                const enabled = event.currentTarget.checked
                apply(() => store.setWorldRelations({ enabled }))
              }}
            />
            <span>智能空间联动与万物融合</span>
          </label>
          {relationsEnabled && <>
            <p className="sw-muted">道路过河搭桥、穿墙开门。房间相交时按融合模式连接，移开再靠近会记住样式。</p>
            {([
              ['autoPropJoin', '拼接家具与围栏'], ['autoMount', '挂接灯具与墙饰'], ['autoWaterMerge', '合并水域与生成跌水'],
              ['autoWaterfront', '搭建水上桩基与挑台'], ['autoVegetation', '植被避让与墙脚绿化'],
            ] as const).map(([key, label]) => <label className="sw-check" key={key}>
              <input type="checkbox" checked={doc.relations?.[key] !== false}
                onChange={event => apply(() => store.setWorldRelations({ [key]: event.currentTarget.checked }))} />
              <span>{label}</span>
            </label>)}
          </>}
        </div>
      )}
      {!activeFloor.nature && effects.flow?.visibility === 'public' && effects.flow.fluid?.liquid === 'water' && <Suspense fallback={null}>
        <WildernessUpgrade doc={doc} floor={activeFloor} seed={effects.flow.fluid?.seed}
          onApply={create => apply(() => store.getSnapshot() === doc && store.replaceDocument(create()))} />
      </Suspense>}
    </PanelSection>
  }

  function renderMoodPills(label: string) {
    return <div className="sw-mood-pills" role="group" aria-label={label}>
      {ATMOSPHERE_MOODS.map(mood => <button key={mood} type="button" className="sw-button"
        aria-pressed={currentMood === mood} title={moodOptions[mood].title}
        onClick={() => atmosphere(moodEnvironmentPatch(mood, doc.packId))}>{moodOptions[mood].label}</button>)}
    </div>
  }

  function renderLookStyle() {
    return <div className="sw-field"><span>光影风格</span>
      <Segmented label="光影风格" choices={lightingLookLabels} value={resolveLookStyle(view.environment)}
        onChange={lookStyle => {
          if (saveStatus.kind === 'preview') setShowcaseLookPreview(lookStyle)
          else atmosphere({ lookStyle })
        }} />
    </div>
  }

  const activeMapStylePreset = resolveMapStylePresetId(doc.packId, doc.environment.artStyle2D)

  function renderMapStylePresets(label: string, compact = false) {
    return <div className="sw-mood-pills" role="group" aria-label={label}
      style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
      {MAP_STYLE_PRESETS.map(preset => {
        const active = activeMapStylePreset === preset.id
        return <button key={preset.id} type="button" className="sw-button"
          aria-pressed={active} title={preset.description}
          style={{ display: 'grid', justifyItems: 'center', gap: 4, padding: compact ? '6px 4px' : '7px 5px', fontSize: '0.76rem', lineHeight: 1.2 }}
          onClick={() => applyMapStylePreset(preset.id)}>
          <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            {preset.swatches.map((color, idx) => <i key={idx} style={{
              width: 9, height: 9, borderRadius: '50%', backgroundColor: color,
              border: '1px solid rgba(0, 0, 0, 0.22)',
            }} />)}
          </span>
          <span>{preset.label}</span>
        </button>
      })}
    </div>
  }

  function renderAtmosphere() {
    return <>
      <PanelSection title="2D 地图风格">
        {renderMapStylePresets('2D 地图风格')}
        <p className="sw-muted">一键切换三种平级 2D 地图风格，线稿与茶绘可在下方「画风」微调。</p>
      </PanelSection>
      <PanelSection title="主题包">
        <SelectField label="地图主题" choices={creationThemeChoices(doc.packId)} value={doc.packId} onChange={requestPackSwitch} />
        <div className="sw-field">
          <span>场景氛围</span>
          {renderMoodPills('场景氛围')}
          <p className="sw-muted">氛围独立于主题包：中世纪等主题可一键切换明朗晴昼或冷雾阴郁。</p>
        </div>
        {renderLookStyle()}
        <div className="sw-field">
          <span>场景旧化 · {doc.environment.weathering === undefined ? '默认' : WEATHERING_LABELS[effectiveWeathering]}</span>
          <div className="sw-weathering-segments" role="group" aria-label="场景旧化">
            {WEATHERING_LEVELS.map(level => <button type="button" key={level} aria-pressed={effectiveWeathering === level}
              className={effectiveWeathering === level ? 'is-active' : undefined}
              onClick={() => store.setEnvironment({ weathering: level })}>{WEATHERING_LABELS[level]}</button>)}
          </div>
          {doc.environment.weathering !== undefined && <button type="button" className="sw-button"
            onClick={() => store.setEnvironment({ weathering: undefined })}>恢复默认</button>}
        </div>
      </PanelSection>
      <PanelSection title="画面">
        <SelectField label="视角操作预设" choices={controlPresets} value={controlPreset} onChange={changeControlPreset} />
        <SelectField label="2D 渲染画质" choices={planQualities} value={planQuality} onChange={changePlanQuality} />
        <div className="sw-field"><span>2D / 3D 画风</span><Segmented label="画风" choices={artStyles}
          value={doc.environment.artStyle2D} onChange={artStyle2D => atmosphere({ artStyle2D })} /></div>
        <div className="sw-field"><span>3D 地表模式</span><Segmented label="3D 地表模式" choices={surfaceModes}
          value={surfaceMode} onChange={setSurfaceMode} /></div>
        <RenderQualityPopover variant="settings" profile={renderProfile} onChange={changeRenderProfile} />
        {isGM && <label className="sw-check"><input type="checkbox" checked={editorGuides}
          onChange={e => setEditorGuides(e.currentTarget.checked)} /> 3D 显示遮罩与光源辅助标记</label>}
      </PanelSection>
      <PanelSection title="时间与天气">
        <Segmented label="时段" choices={times} value={clock.minute < 0 || clock.t === 0 ? clock.period : null} onChange={changeTime} />
        {clock.minute >= 0 && <p className="sw-muted">地图时间 {formatMapTime(clock.minute)}，可在「光照」中调整。</p>}
        <Segmented label="天气" choices={weatherLabels} value={doc.environment.weather} onChange={kind => atmosphere({ weather: kind })} />
        {doc.environment.weather === 'fog' && <p className="sw-muted">在「空气」中可调节贴地雾，设备不支持体积雾时使用远景雾。</p>}
      </PanelSection>
      <ExtensionSlotRender slot="atmosphere" plugins={enabledPlugins} context={slotContext} host={extensionHost} />
    </>
  }

  function renderPrivacyOverview() {
    const shared = publicSecretBoundaries(authorizedView)
    const secretRooms = authorizedView.rooms.filter(room => room.visibility === 'gm')
    const secretOpenings = authorizedView.walls.flatMap(wall => wall.openings.filter(opening => opening.secret).map(opening => ({ wall, opening })))
    const masks = doc.privacyMasks.filter(mask => mask.floorId === activeFloor.id)
    const none = !secretRooms.length && !secretOpenings.length && !masks.length && !floorView.notes.length
    return <>
      <PanelSection title="玩家所见">
        <p className="sw-muted">玩家画布和玩家导出会先过滤秘密房间、未揭示的暗门和主持人注记，再绘制地图。玩家遮罩会覆盖指定区域。</p>
        {activeFloor.underlay?.visibility === 'public' && <div className="sw-privacy-row">
          <span>底图对玩家公开，请核对文字标注。</span>
          <button type="button" className="sw-button" onClick={() => apply(() =>
            store.setFloorUnderlay(activeFloor.id, { ...activeFloor.underlay!, visibility: 'gm' }))}>隐藏底图</button>
        </div>}
        {shared.map(({ wall, opening, hidden }) => <div key={opening.id} className="sw-privacy-row">
          <span>「{hidden.name}」共墙有{opening.revealed && opening.secret ? '已揭示的' : '公开的'}{opening.kind === 'door' ? '门' : '窗'}</span>
          <button type="button" className="sw-button" onClick={() => {
            chooseTool('select')
            selectHit({ kind: 'opening', id: opening.id, wallId: wall.id })
          }}>查看</button>
          <button type="button" className="sw-button" disabled={groupLocked('walls') || isLayerLocked(doc, wall.layerId)}
            onClick={() => apply(() => store.updateOpening(wall.id, opening.id, { secret: true, revealed: false }))}>设为秘密</button>
        </div>)}
      </PanelSection>
      <PanelSection title="当前楼层的保密内容">
        {none && <p className="sw-muted">暂无秘密房间、暗门、遮罩或注记</p>}
        {secretRooms.map(room => <div className="sw-privacy-row" key={room.id}>
          <span>秘密房间 · {room.name}</span>
          <button type="button" className="sw-button" disabled={groupLocked('rooms') || isLayerLocked(doc, room.layerId)} onClick={() => apply(() => store.updateRoom(room.id, { visibility: 'public' }))}>公开</button>
          <DeleteButton disabled={linkedRooms.has(room.id) || groupLocked('rooms') || isLayerLocked(doc, room.layerId)} onClick={() => apply(() => store.deleteRoom(room.id))} />
        </div>)}
        {secretOpenings.map(({ wall, opening }) => <div className="sw-privacy-row" key={opening.id}>
          <span>{opening.kind === 'door' ? '暗门' : '秘密窗'} · {opening.revealed ? '已揭示' : '隐藏'}</span>
          <button type="button" className="sw-button" disabled={groupLocked('walls') || isLayerLocked(doc, wall.layerId)} onClick={() => apply(() => store.updateOpening(wall.id, opening.id, { revealed: !opening.revealed }))}>
            {opening.revealed ? '隐藏' : '揭示'}
          </button>
          <DeleteButton disabled={doorLinks.has(opening.id) || groupLocked('walls') || isLayerLocked(doc, wall.layerId)} onClick={() => apply(() => store.deleteOpening(wall.id, opening.id))} />
        </div>)}
        {masks.map((mask, index) => <div className="sw-privacy-row" key={mask.id}>
          <span>遮罩区 {index + 1}</span>
          <DeleteButton disabled={groupLocked('privacyMasks') || isLayerLocked(doc, mask.layerId)} onClick={() => apply(() => store.deletePrivacyMask(mask.id))} />
        </div>)}
        {floorView.notes.map(note => <div className="sw-privacy-row" key={note.id}>
          <span title={note.text}>{note.title || note.text}</span>
          <button type="button" className="sw-button" disabled={groupLocked('notes') || isLayerLocked(doc, note.layerId)} onClick={() => apply(() => store.updateNote(note.id, { visibility: note.visibility === 'gm' ? 'public' : 'gm' }))}>
            {note.visibility === 'gm' ? '公开' : '设为私密'}
          </button>
          <DeleteButton disabled={groupLocked('notes') || isLayerLocked(doc, note.layerId)} onClick={() => apply(() => store.deleteNote(note.id))} />
        </div>)}
      </PanelSection>
    </>
  }

  function renderSiteChoice() {
    if (!show2D || !roomCaves.length) return null
    const defaultSite = drawingDistrict ? 'surface' : ''
    return <SelectField<string> label={tool === 'room' ? '新房间空间' : '建造空间'} value={buildSpaceId === undefined ? defaultSite : roomSite}
      onChange={site => {
        editor.current?.cancelDraft()
        setContextMenu(null)
        setSelectedItems([])
        setRoomSite(site)
      }} choices={{ ...(!drawingDistrict && { '': '自动识别洞腔' }), surface: '本层地表',
        ...Object.fromEntries(roomCaves.map((c, i) => ['cave:' + c.id,
          `洞腔 ${i + 1} · ${c.bottomElevationMm / 1000} m` + (c.visibility === 'gm' ? ' · 仅主持人' : '')])) }} />
  }

  function renderRoomDefaults() {
    return <>
      {renderSiteChoice()}
      {!show2D && <Segmented label="绘制形状" choices={{ rect: '矩形', circle: '圆塔' }} value={areaShape}
        onChange={value => { setAreaShape(value); setCorner(null) }} />}
      <SelectField label="下一间房默认可见性" shortLabel={show2D ? '下一间房默认' : undefined} choices={roomVisibility}
        value={defaultVisibility} onChange={setDefaultVisibility} />
      {selectedRoom && selectedRoom.visibility !== defaultVisibility && <button type="button" className="sw-button" disabled={selectedLocked}
        onClick={() => apply(() => store.updateRoom(selectedRoom.id, { visibility: defaultVisibility }))}>同时应用到所选房间</button>}
      <SelectField label="地板材质" shortLabel={show2D ? '地板' : undefined} choices={floorMaterials} value={roomMaterial} onChange={setRoomMaterial} />
      <SelectField label="墙体风格" shortLabel={show2D ? '墙体' : undefined} choices={wallStyles} value={wallStyle} onChange={setWallStyle} />
    </>
  }

  function renderToolDetails() {
    if (category === 'houses') return <>
      <PanelSection title="整栋建筑">
        <div className="sw-actions">
          <button type="button" className="sw-button" onClick={openCatalog} disabled={housesLocked}>编号建房</button>
          <label className="sw-check"><input type="checkbox" checked={houseContinuous} onChange={e => setHouseContinuous(e.currentTarget.checked)} />连续建房</label>
        </div>
        {housesLocked && <p className="sw-muted">建房需要显示并解锁「房间」「墙与门窗」和当前图层。</p>}
        <HouseCatalogBrowser favorites={starHouses} recent={recentHouses} onFavorites={setHouseAssetCatalogFavorites} disabled={housesLocked}
          onChoose={value => { setHouseNumber(value); openCatalog() }} />
        {atlas && <button type="button" className="sw-button" onClick={() => setModal('links')}>地图与建筑拼装</button>}
        <button type="button" className="sw-button" onClick={() => openDistrictDialog('switch')}>街道样板</button>
      </PanelSection>
      {view.buildings.length > 0 && <PanelSection title="地图中的建筑">
        <ul className="sw-manager-list">{view.buildings.map(item => {
          const room = view.rooms.find(r => r.buildingId === item.id)
          return room && <li key={item.id}><button type="button" className="sw-button"
            onClick={() => selectHit({ kind: 'room', id: room.id })}>{room.name}</button></li>
        })}</ul>
      </PanelSection>}
      {renderTemplateLibrary()}
    </>
    if (category === 'districts') return <PanelSection title={drawingDistrict ? '画分区' : '分区填充'}>
      {boundGround ? <p className="sw-muted">点击「确认」给所选地面赋予分区规则，原边界和材质保持不变。</p> : drawingDistrict ? <>
        {renderSiteChoice()}
        <SelectField label="地面材质" choices={terrainMaterials} value={terrainMaterial} onChange={setTerrainMaterial} />
        <p className="sw-muted">闭合轮廓即可创建分区，地面与生成内容可一起撤销。也可从下方进行批量填充、弹性插块，或选中已有分区后切分、合并、划转与结构嫁接。</p>
      </> : <p className="sw-muted">从快捷条画分区，或用弹性插块拉开空间。选中已有分区后可切分、合并、划转、用画笔擦除或恢复填充，也可进行结构嫁接。</p>}
      <div className="sw-actions">
        <button type="button" className="sw-button" onClick={() => openDistrictDialog()}>地区</button>
        <button type="button" className="sw-button" onClick={() => districtAction({ kind: 'fill' })}>批量填充</button>
        {drawingDistrict && !boundGround && <button type="button" className="sw-button" onClick={() => districtAction({ kind: 'fill', targetKind: 'road' })}>沿路填充</button>}
        <button type="button" className="sw-button" data-district-action={drawingDistrict ? 'insert' : undefined} onClick={startInsert}>弹性插块</button>
        {scenerySource && <button type="button" className="sw-button" disabled={selectedLocked}
          onClick={() => setModal('scenery')}>{scenerySource.kind === 'road' ? '沿路建房' : '区域植林'}</button>}
      </div>
    </PanelSection>
    if (tool === 'select') return <>
      <PanelSection title="选择与移动">
        <p className="sw-muted">{moveKeys.join(moveKeys.includes('Home') ? ' ' : '')} 移动镜头 · Shift 加速</p>
        <p className="sw-muted">单击查看属性，拖动空白处或未选对象平移地图。选中后再拖动可移动对象。</p>
        <p className="sw-muted">Shift 点击多选 · Ctrl 拖动框选 · {keyLabel(nav.bindings.focus)} 聚焦 · {keyLabel(nav.bindings.fit)} 全图</p>
        <button type="button" className="sw-button" onClick={() => setModal('shortcuts')}>快捷键与操作指南</button>
      </PanelSection>
      <PanelSection title={activeFloor.name}>
        <p className="sw-muted">房间 {view.rooms.length} · 墙体 {view.walls.length} · 物件 {view.props.length}</p>
      </PanelSection>
    </>

    if (tool === 'room') {
      return <>
        <button type="button" className="sw-button" onClick={() => chooseCategory('houses')}>打开建筑拼装</button>
      </>
    }
    if (tool === 'wall') {
      return <>
        <PanelSection title="绘制墙体">
          <p className="sw-muted">拖动画一段墙，或选「连续墙」依次点出转角。</p>
        </PanelSection>
      </>
    }
    if (tool === 'door') {
      return <>
        <PanelSection title="安装门">
          <p className="sw-muted">点击画布上的任意墙面即可安装门；选中已安装门后可调整样式、尺寸、合页朝向、上锁或暗门。</p>
          <OpeningToolPresets
            preset={doorPreset}
            grid={grid}
            catalogEntries={catalogData.entries}
            onChange={setDoorPreset}
            onOpenImport={role => openUnifiedImport(role, { kind: 'opening-preset', openingKind: 'door' })}
            onRequestThumb={requestLazyModelThumb}
          />
        </PanelSection>
      </>
    }
    if (tool === 'window') {
      return <>
        <PanelSection title="安装窗">
          <p className="sw-muted">点击画布上的任意墙面即可安装窗；选中已安装窗后可调整样式、窗台高度、开关状态或秘密窗。</p>
          <OpeningToolPresets
            preset={windowPreset}
            grid={grid}
            catalogEntries={catalogData.entries}
            onChange={setWindowPreset}
            onOpenImport={role => openUnifiedImport(role, { kind: 'opening-preset', openingKind: 'window' })}
            onRequestThumb={requestLazyModelThumb}
          />
        </PanelSection>
      </>
    }
    if (tool === 'terrain' || tool === 'nature-brush') {
      return <>
        {!show2D && <PanelSection title="新建地面">
          <SelectField label="地面材质" choices={terrainMaterials} value={terrainMaterial} onChange={setTerrainMaterial} />
        </PanelSection>}
        <NaturalSurfacePanel key={activeFloor.id} floor={activeFloor} painting={editingNature} brush={naturalBrush} onBrush={setNaturalBrush}
          onEnable={toggleNaturalSurface} onEdit={editNaturalSurface} onToggleBrush={() => chooseTool(editingNature ? 'select' : 'nature-brush')}
          onGenerateRelief={generateNaturalRelief} />
        {renderStageEdgeSection()}
        {renderUnderlaySection()}
      </>
    }
    if (tool === 'water') {
      return <>
        {!show2D ? <PanelSection title="新建水域">
          <FluidCreationControls liquid={fluidLiquid} mode={fluidMode} onLiquid={setFluidLiquid} onMode={chooseFluidMode} />
          {riverStroke && <button type="button" className="sw-button" onClick={() => setViewMode('split')}>打开分屏绘河</button>}
        </PanelSection> : !selectedFluid && <PanelSection title="绘制水域">
          <p className="sw-muted">在画布上拖出湖泊或水池，或在绘制选项切换溪流画笔与液体种类。</p>
        </PanelSection>}
        {ownsTerrain && !buildSpaceId && <PanelSection title="低地水域">
          <SeaLevel onApply={applyTerrainOperation} />
          {gradeMessage}
        </PanelSection>}
        {!selectedFluid && view.terrainAreas.some(area => area.kind === 'water') && <PanelSection title="流体预览">
          <FluidPreviewControls preview={fluidPreview} onChange={setFluidPreview} show3D={show3D} onShow3D={() => setViewMode('split')} />
        </PanelSection>}
      </>
    }
    if (isPathTool(tool)) {
      return <>
        {tool === 'road' && ownsTerrain && !buildSpaceId && <RoadGrading enabled={gradeNewRoad} onToggle={setGradeNewRoad}
          shoulder={roadShoulder} onShoulder={setRoadShoulder} />}
        {drawingIncline && <PanelSection title={`新建${pathNames[tool]}`}>
          <InclinedPathFields stairs={tool === 'stairs'} path={{ ...pathSettings, elevationMm: siteDatum(buildSpaceId) }}
            onChange={patch => setPathSettings(current => ({ ...current, ...patch }))} />
        </PanelSection>}
        {!show2D && <button className="sw-button" type="button" onClick={() => setViewMode('split')}>打开分屏绘制{pathNames[tool]}</button>}
        {show2D && (selectedPath?.kind !== tool || pointDraft) && <PanelSection title={`${pointDraft?.extendingPathId ? '续画' : '绘制'}${pathNames[tool]}`}>
          <p className="sw-muted">{pointDraft?.extendingPathId ? '从原末端继续点按，沿用原来的宽度和材质。完成后可一次撤销本次续画。'
            : pathShape === 'freehand' ? '按住拖动，松开完成。'
            : drawingIncline ? '依次点击起点和终点，再点「完成绘制」。'
            : '拖出直线，或逐点绘制转弯。最后点「完成绘制」。'}</p>
        </PanelSection>}
      </>
    }
    if (tool === 'terrain-sculpt') {
      return <>
        {renderSculptSection()}
        {renderStageEdgeSection()}
      </>
    }
    if (tool === 'prop' || tool === 'prop-scatter') return renderProps()
    if (tool === 'light') {
      return <>
        <PanelSection title="独立光源">
          <p className="sw-muted">点击画布任意位置放置光源；选中光源后可调整颜色、半径、强度、闪烁与可见性。</p>
          <LightToolPresets preset={lightPreset} grid={grid} onChange={setLightPreset} />
        </PanelSection>
      </>
    }
    if (tool === 'mask') {
      const masks = doc.privacyMasks.filter(mask => mask.floorId === activeFloor.id)
      return <>
        <PanelSection title="玩家遮罩">
          <p className="sw-muted">拖出矩形、多边形或手绘区域，在玩家视图与玩家导出中以不透明遮罩隐藏该区域。</p>
          {masks.length ? masks.map((mask, index) => <div className="sw-privacy-row" key={mask.id}>
            <span>遮罩区 {index + 1}</span>
            <DeleteButton onClick={() => apply(() => store.deletePrivacyMask(mask.id))} />
          </div>) : <p className="sw-muted">当前楼层暂无遮罩区</p>}
        </PanelSection>
      </>
    }
    if (tool === 'note') {
      return <>
        <PanelSection title="放置注记">
          <SelectField label="注记可见性" choices={noteVisibility} value={noteScope} onChange={setNoteScope} />
          <input aria-label="注记内容" value={noteText} onChange={event => setNoteText(event.currentTarget.value)} placeholder="注记内容" />
          <p className="sw-muted">填写文字后点击画布放置；默认仅主持人可见。</p>
        </PanelSection>
        {floorView.notes.length > 0 && <PanelSection title="当前楼层注记">
          {floorView.notes.map(note => <div className="sw-privacy-row" key={note.id}>
            <span title={note.text}>{note.title || note.text}</span>
            <button type="button" className="sw-button" disabled={groupLocked('notes') || isLayerLocked(doc, note.layerId)} onClick={() => apply(() => store.updateNote(note.id, { visibility: note.visibility === 'gm' ? 'public' : 'gm' }))}>
              {note.visibility === 'gm' ? '公开' : '设为私密'}
            </button>
            <DeleteButton disabled={groupLocked('notes') || isLayerLocked(doc, note.layerId)} onClick={() => apply(() => store.deleteNote(note.id))} />
          </div>)}
        </PanelSection>}
      </>
    }
    return null
  }

  function renderMapLabelEditor() {
    if (visibleSelection.length !== 1) return null
    const entity = selectedRoom ?? selectedArea ?? (selectedPath && !findDerivedPathRecord(selectedPath.id) ? selectedPath : undefined)
    if (!entity) return null
    return <MapLabelEditor key={JSON.stringify([entity.id, entity.mapLabel, selectedRoom?.address])}
      doc={doc} entity={entity} locked={selectedLocked}
      onSave={(mapLabel, address) => apply(() => selectedRoom ? store.updateRoom(entity.id, { mapLabel, address })
        : selectedArea ? store.updateTerrainArea(entity.id, { mapLabel }) : store.updatePath(entity.id, { mapLabel }))}
      onAssign={changes => apply(() => store.assignStreetNumbers(changes))} />
  }

  function renderInspect() {
    if (buildingGroup) return <section className="sw-building-controls" aria-label="建筑组合">
      <strong>已选 {groupRooms.length} 间房{visibleSelection.length > groupRooms.length && '及 ' + (visibleSelection.length - groupRooms.length) + ' 件物品'}</strong>
      <p>拖动外角旋转或等比缩放。按住 Shift 点选可增减成员。</p>
      <button type="button" className="sw-button" onClick={() => rotateSelection()} disabled={selectedLocked}>组合旋转 90°</button>
      <button type="button" className="sw-button" onClick={() => selectHit(null)}>取消选择</button>
    </section>
    if (movable.length > 1) {
      const summaryItems: MultiSelectionSummaryItem[] = movable.map(ref => {
        const entity = movableEntity(ref)
        const kindLabel = ref.kind === 'prop' ? '物件' : ref.kind === 'light' ? '光源' : '注记'
        const name = ref.kind === 'prop'
          ? (entity as PropV2 | undefined)?.name ?? ref.id
          : ref.kind === 'note'
            ? ((entity as NoteV2 | undefined)?.title || (entity as NoteV2 | undefined)?.text || '注记')
            : '光源'
        return { id: ref.id, kindLabel, name }
      })
      const batchUpdateMovable = (edit: (draft: WorldStore) => boolean) => {
        if (selectedLocked) {
          notifyToast(selectedLockReason ?? '选择中包含锁定对象，仅可查看', { tone: 'warning' })
          return
        }
        apply(() => {
          const snapshot = store.getSnapshot()
          const draft = new WorldStore(snapshot)
          if (!edit(draft)) return false
          const next = draft.getSnapshot()
          if (next === snapshot) return false
          return store.replaceDocument(next, { checkSupport: true })
        })
      }
      return <MultiInspector
        items={summaryItems}
        layers={doc.layers ?? []}
        grid={grid}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        supportsPack={movable.some(item => item.kind === 'prop')}
        supportsElevation={movable.some(item => item.kind === 'prop' || item.kind === 'light')}
        supportsVisibility
        onSetLayer={layerId => batchUpdateMovable(draft => movable.reduce((ok, ref) => draft.setEntityLayer(ref, layerId ?? null) || ok, false))}
        onSetVisibility={visibility => batchUpdateMovable(draft => movable.reduce((ok, ref) => (
          ref.kind === 'prop' ? draft.updateProp(ref.id, { visibility })
            : ref.kind === 'light' ? draft.updateLight(ref.id, { visibility })
              : draft.updateNote(ref.id, { visibility })
        ) || ok, false))}
        onSetPack={packId => batchUpdateMovable(draft => movable.reduce((ok, ref) => (
          ref.kind === 'prop' ? draft.updateProp(ref.id, { packId: packId ?? null }) : false
        ) || ok, false))}
        onAdjustElevation={deltaMm => batchUpdateMovable(draft => movable.reduce((ok, ref) => {
          const cur = draft.getSnapshot()
          if (ref.kind === 'prop') {
            const target = cur.props.find(item => item.id === ref.id)
            return target ? draft.updateProp(ref.id, { elevationMm: target.elevationMm + deltaMm }) || ok : ok
          }
          if (ref.kind === 'light') {
            const target = cur.lights.find(item => item.id === ref.id)
            return target ? draft.updateLight(ref.id, { elevationMm: Math.max(0, target.elevationMm + deltaMm) }) || ok : ok
          }
          return ok
        }, false))}
        onRotate90={() => rotateSelection()}
        onDuplicate={() => duplicate(movable)}
        onSaveTemplate={saveGroupTemplate}
        onDelete={deleteSelection}
      />
    }
    if (selectedOpening && selectedWall) {
      const derivedOpeningRecord = findDerivedOpeningRecord(selectedOpening.id)
      const pin = selectedOpening.pinnedSource
      const link = derivedOpeningRecord ? undefined : doorLinks.get(selectedOpening.id)
      const extRoom = selectedWall.roomIds.map(rid => view.rooms.find(r => r.id === rid)).find(r => r?.purpose === 'district-exterior')
      const hasSecretBoundaryWarning = publicSecretBoundaries(authorizedView).some(entry => entry.opening.id === selectedOpening.id)
      const ownerWallForLayer = resolveAuthoredWallId(selectedWall.id)
      return <OpeningInspector
        opening={selectedOpening}
        wall={selectedWall}
        grid={grid}
        layers={doc.layers ?? []}
        catalogEntries={catalogData.entries}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        isDistrictExterior={Boolean(extRoom)}
        hasSecretBoundaryWarning={hasSecretBoundaryWarning}
        deleteDisabled={!!link || Boolean(derivedOpeningRecord)}
        derivedRecord={derivedOpeningRecord}
        onPinDerived={derivedOpeningRecord ? () => { pinAndSelectOpening(derivedOpeningRecord) } : undefined}
        onRestoreDerived={!derivedOpeningRecord && pin && pin.kind !== 'path' && !pin.bakedWaterGroup
          ? () => restoreRelations(draft => draft.restoreAutoOpening({ kind: pin.kind === 'room' ? 'room' : 'wall', id: pin.id }, pin.key), true)
          : undefined}
        linkSlot={link?.target ? <button className="sw-button sw-button-primary" type="button" disabled={atlas?.busy}
          onClick={() => { if (canLeaveEditor()) atlas?.onFollowLink(link.id) }}>进入 {link.name}</button> : undefined}
        linkButtonLabel={link ? '编辑地图关联' : '关联另一张地图'}
        onUpdate={patch => {
          updateOpeningWithRelationRouting(selectedWall.id, selectedOpening.id, patch)
        }}
        onSelectAsset={(entry, patch) => {
          if (applyOpeningAsset(selectedWall.id, selectedOpening.id, entry, patch)) recordAssetCatalogUse(entry.id)
        }}
        onUpdateWallLayer={ownerWallForLayer ? layerId => { apply(() => store.setEntityLayer({ kind: 'wall', id: ownerWallForLayer }, layerId ?? null)) } : undefined}
        onOpenInterior={extRoom ? () => { if (apply(() => store.openDistrictInterior(extRoom.id, false))) setRoofMode('cutaway') } : undefined}
        onLinkMap={atlas && !derivedOpeningRecord && selectedOpening.kind === 'door' ? () => setModal('links') : undefined}
        onOpenImport={!derivedOpeningRecord ? role => openUnifiedImport(role, { kind: 'opening', wallId: selectedWall.id, openingId: selectedOpening.id }) : undefined}
        onRequestThumb={requestLazyModelThumb}
        onDelete={() => { apply(() => store.deleteOpening(selectedWall.id, selectedOpening.id)) }}
      />
    }
    if (selectedWall) {
      const resolvedWallId = resolveAuthoredWallId(selectedWall.id)
      const targetWallId = resolvedWallId ?? selectedWall.id
      const isDerivedWallSegment = resolvedWallId !== selectedWall.id
      const isLowFence = Boolean(authorizedView.derivedRelations?.fenceWallIds.includes(selectedWall.id))
      const hasSecretBoundaryWarning = selectedWall.roomIds.some(rid => authorizedView.rooms.find(r => r.id === rid)?.visibility === 'gm')
        && selectedWall.roomIds.some(rid => authorizedView.rooms.find(r => r.id === rid)?.visibility === 'public')
      const addWallOpening = (kind: 'door' | 'window') => {
        const widthMm = kind === 'door' ? 900 : 1000
        const centerOffsetMm = Math.round(wallLengthMm(selectedWall) / 2)
        const fit = clampOpeningOnWall(selectedWall, centerOffsetMm, widthMm)
        if (!fit || fit.widthMm !== widthMm) {
          notifyToast('当前墙体长度不足，无法居中放置门窗。', { tone: 'warning' })
          return
        }
        createDraft({ tool: kind, wallId: selectedWall.id, centerOffsetMm, widthMm })
      }
      return <WallInspector
        wall={selectedWall}
        grid={grid}
        layers={doc.layers ?? []}
        catalogEntries={catalogData.entries}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        hasSecretBoundaryWarning={hasSecretBoundaryWarning}
        relationsEnabled={relationsEnabled}
        isLowFence={isLowFence}
        buildingAppearanceSlot={renderBuildingAppearanceSection()}
        onUpdate={patch => {
          if ('layerId' in patch) {
            apply(() => store.setEntityLayer({ kind: 'wall', id: targetWallId }, patch.layerId ?? null))
            const rest = { ...patch }
            delete rest.layerId
            if (!Object.keys(rest).length) return
            const normalized = normalizeNullables(rest as Record<string, unknown>, ['packId', 'surfaceAssetRef'])
            apply(() => store.updateWall(targetWallId, normalized as Parameters<WorldStore['updateWall']>[1]))
            return
          }
          const normalized = normalizeNullables(patch as Record<string, unknown>, ['packId', 'surfaceAssetRef'])
          apply(() => store.updateWall(targetWallId, normalized as Parameters<WorldStore['updateWall']>[1]))
        }}
        onUpdateAutoRelations={patch => {
          apply(() => store.setEntityAutoRelations({ kind: 'wall', id: targetWallId }, patch))
        }}
        onRestorePinnedRelations={() => {
          const targetWall = doc.walls.find(w => w.id === targetWallId)
          const keys = targetWall?.pinnedRelationKeys
          if (!keys?.length) return
          restoreRelations(draft => keys.every(key => draft.restoreAutoOpening({ kind: 'wall', id: targetWallId }, key)))
        }}
        onSelectSurfaceAsset={(entry, ref) => {
          applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updateWall(targetWallId, { surfaceAssetRef }, assets))
        }}
        onAddDoor={isDerivedWallSegment ? undefined : () => addWallOpening('door')}
        onAddWindow={isDerivedWallSegment ? undefined : () => addWallOpening('window')}
        onOpenImport={role => openUnifiedImport(role, { kind: 'wall-surface', wallId: targetWallId })}
        onRequestThumb={requestLazyModelThumb}
        onDelete={() => { apply(() => store.deleteWall(targetWallId)) }}
      />
    }
    if (selectedRoom) {
      const doors = view.walls.filter(w => w.roomIds.length === 1 && w.roomIds[0] === selectedRoom.id)
        .flatMap(w => w.openings.filter(o => o.kind === 'door'))
      const streetDoor = doors.find(o => doorLinks.has(o.id)) ?? doors.find(o => !o.secret)
      const linked = streetDoor && doorLinks.get(streetDoor.id)
      const facade = selectedRoom.purpose === 'district-exterior'
      const local = (tavern: boolean) => {
        if (apply(() => store.openDistrictInterior(selectedRoom.id, tavern))) setRoofMode('cutaway')
      }
      const rowUnits = building ? view.rooms.filter(room => room.buildingId === building.id) : undefined
      const buildingLocked = building ? (groupLocked('rooms') || groupLocked('walls') || isBuildingLocked(doc, building)) : false
      const docRoomIds = new Set(doc.rooms.map(r => r.id))
      const fusionRecords = (authorizedView.derivedRelations?.records ?? []).filter(r => r.kind === 'room-room-fusion')
      const clusterSet = new Set<Id>()
      if (fusionRecords.some(r => r.sourceIds.includes(selectedRoom.id))) {
        clusterSet.add(selectedRoom.id)
        let grew = true
        while (grew) {
          grew = false
          for (const rec of fusionRecords) {
            if (!rec.sourceIds.some(id => clusterSet.has(id))) continue
            for (const id of rec.sourceIds) {
              if (docRoomIds.has(id) && !clusterSet.has(id)) {
                clusterSet.add(id)
                grew = true
              }
            }
          }
        }
      }
      const fusionClusterRoomIds = clusterSet.size >= 2
        ? [selectedRoom.id, ...[...clusterSet].filter(id => id !== selectedRoom.id)]
        : undefined
      const districtSlot = streetDoor && (facade || linked || selectedRoom.purpose === 'tavern' || selectedRoom.purpose === 'home')
        ? <fieldset className="sw-district-interior">
          <legend>{linked ? '关联地图' : facade ? '仅外观' : '原地室内'}</legend>
          {linked ? <button type="button" className="sw-button sw-button-primary" disabled={!linked.target || atlas?.busy}
            onClick={() => { if (canLeaveEditor()) atlas?.onFollowLink(linked.id) }}>
            {linked.target ? '进入 ' + linked.name : '入口待关联'}</button>
            : facade ? <>
              <button type="button" className="sw-button sw-button-primary" onClick={() => local(true)}>改为可进入的酒馆</button>
              <button type="button" className="sw-button" onClick={() => local(false)}>开放原地室内</button>
              {atlas && !findDerivedOpeningRecord(streetDoor.id) && <button type="button" className="sw-button" onClick={() => {
                selectHit({ kind: 'opening', wallId: streetDoor.wallId, id: streetDoor.id })
                setModal('links')
              }}>关联独立室内</button>}
            </> : <button type="button" className="sw-button" onClick={() =>
              updateOpeningWithRelationRouting(streetDoor.wallId, streetDoor.id, { state: streetDoor.state === 'open' ? 'closed' : 'open' })}>
              {streetDoor.state === 'open' ? '关闭正门' : '打开正门'}</button>}
        </fieldset> : undefined
      return <RoomInspector
        room={selectedRoom}
        waterfrontSlot={renderGroupAction({ kind: 'room', id: selectedRoom.id }, selectedRoom.bakedWaterGroup)}
        building={building}
        buildingControls={!building ? <button type="button" className="sw-button"
          disabled={groupLocked('walls') || groupLocked('rooms')}
          onClick={() => { if (apply(() => store.ensureRoomBuilding(selectedRoom.id))) chooseTool('select') }}>
          启用建筑外观
        </button> : buildingFocus && buildingLayout && <BuildingControls
          key={selectedRoom.id} view={view} room={selectedRoom} building={building} layout={buildingLayout}
          grid={grid} store={store} focus={buildingFocus} onFocus={setFocusedDetail} onApply={apply}
          onEditMode={() => { if (tool !== 'select') chooseTool('select') }}
          onExterior={() => setRoofMode('exterior')}
          onOpenFloor={(targetFloorId, roomId) => {
            changeFloor(targetFloorId)
            chooseTool('select')
            setRoofMode('cutaway')
            selectHit({ kind: 'room', id: roomId })
          }} />}
        isTownFrontage={view.packId === 'fantasy-medieval'}
        rowUnits={rowUnits}
        grid={grid}
        layers={doc.layers ?? []}
        catalogEntries={catalogData.entries}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        buildingLocked={buildingLocked}
        deleteDisabled={linkedRooms.has(selectedRoom.id)}
        relationsEnabled={relationsEnabled}
        fusionClusterRoomIds={fusionClusterRoomIds}
        onSetFusionMode={mode => { apply(() => store.setRoomFusionMode(selectedRoom.id, mode)) }}
        onToggleAutoDoor={enabled => { apply(() => store.setEntityAutoRelations({ kind: 'room', id: selectedRoom.id }, { autoDoor: enabled })) }}
        onToggleWaterfront={enabled => { apply(() => store.setEntityAutoRelations({ kind: 'room', id: selectedRoom.id }, { autoWaterfront: enabled })) }}
        onUnpinAutoDoor={() => restoreRelations(draft => draft.restoreAutoOpening(
          { kind: 'room', id: selectedRoom.id }, `room-door:${selectedRoom.id}`))}
        onBakeFusion={roomIds => {
          const bakedId = apply(() => store.bakeRoomFusion(roomIds))
          if (bakedId) {
            selectHit({ kind: 'room', id: bakedId })
            notifyToast('已固化合并为单个房间', { tone: 'info' })
          }
        }}
        connectionsSlot={<RoomConnections room={selectedRoom} walls={view.walls} rooms={view.rooms}
          isLocked={wall => groupLocked('walls') || isLayerLocked(doc, wall.layerId)}
          onSelect={(wall, entry) => { chooseTool('select'); selectHit({ kind: 'opening', id: entry.id, wallId: wall.id }) }}
          onDoor={wall => {
            createDraft({ tool: 'door', wallId: wall.id, centerOffsetMm: Math.round(wallLengthMm(wall) / 2), widthMm: 900 })
            chooseTool('select')
          }} />}
        districtSlot={districtSlot}
        onUpdateRoom={patch => {
          if ('layerId' in patch) {
            apply(() => store.setEntityLayer({ kind: 'room', id: selectedRoom.id }, patch.layerId ?? null))
            const rest = { ...patch }
            delete rest.layerId
            if (!Object.keys(rest).length) return
          }
          if (patch.frontage) {
            if (apply(() => store.updateRoomFrontage(selectedRoom.id, patch.frontage!))) setRoofMode('exterior')
            return
          }
          const rest = { ...patch }
          delete rest.layerId
          delete rest.frontage
          if (!Object.keys(rest).length) return
          const normalized = normalizeNullables(rest as Record<string, unknown>, ['packId', 'surfaceAssetRef', 'floorTextureAssetId'])
          apply(() => store.updateRoom(selectedRoom.id, normalized as Parameters<WorldStore['updateRoom']>[1]))
        }}
        onSelectFloorSurface={(entry, ref) => {
          applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updateRoom(selectedRoom.id, { surfaceAssetRef }, assets))
        }}
        onUpdateBuilding={building ? patch => {
          if (patch.roof) {
            if (apply(() => store.updateBuildingRoof(building.id, patch.roof!))) setRoofMode('exterior')
          }
          if (patch.wallStyle) {
            apply(() => store.updateBuildingWallStyle(building.id, patch.wallStyle!))
          }
          if ('packId' in patch) {
            apply(() => store.setBuildingPackId(building.id, patch.packId ?? null))
          }
          if (patch.facade) {
            if (building.facade) {
              apply(() => store.updateBuildingFacade(building.id, patch.facade!))
            } else {
              apply(() => {
                const cur = store.getSnapshot()
                const idx = cur.buildings.findIndex(item => item.id === building.id)
                if (idx < 0 || isBuildingLocked(cur, cur.buildings[idx])) return false
                return store.replaceDocument({
                  ...cur,
                  buildings: cur.buildings.with(idx, { ...cur.buildings[idx], facade: patch.facade }),
                })
              })
            }
          }
          if (patch.name !== undefined || patch.visibility !== undefined) {
            apply(() => {
              const cur = store.getSnapshot()
              const idx = cur.buildings.findIndex(item => item.id === building.id)
              if (idx < 0 || isBuildingLocked(cur, cur.buildings[idx])) return false
              return store.replaceDocument({
                ...cur,
                buildings: cur.buildings.with(idx, {
                  ...cur.buildings[idx],
                  ...(patch.name !== undefined ? { name: patch.name } : {}),
                  ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
                }),
              })
            })
          }
        } : undefined}
        onSelectRoofSurface={(entry, ref) => {
          applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => {
            if (selectedRoom.frontage) {
              return commitAssetEdit(draft => {
                if (assets?.length && !draft.upsertAssets(assets)) return null
                return draft.updateRoomFrontage(selectedRoom.id, { roof: { ...selectedRoom.frontage!.roof, surfaceAssetRef } })
              }) ?? false
            }
            if (!building) return false
            return store.updateBuildingRoof(building.id, { surfaceAssetRef }, assets)
          })
        }}
        onSelectRowUnit={roomId => selectHit({ kind: 'room', id: roomId })}
        furnishing={furnishing}
        onFurnish={!facade && !linked ? () => {
          setTab('inspect')
          setPropGroup('interior')
          setPropSearch('')
          setSelectedItems([])
          setTokenStamp(null)
          setArmedAsset(null)
          setFurniture(null)
          setStamp(PROP_CATALOG[0])
          chooseTool('prop')
        } : undefined}
        onSaveTemplate={() => void changeTemplates(() => templateStorage.saveTemplate(extractRoomTemplate(doc, selectedRoom.id)))}
        onOpenImport={role => openUnifiedImport(role, { kind: 'room-floor-surface', roomId: selectedRoom.id })}
        onRequestThumb={requestLazyModelThumb}
        onDelete={() => { apply(() => store.deleteRoom(selectedRoom.id)) }}
      />
    }
    if (selectedProp) {
      const segmentCount = selectedProp.sightlineSegmentsMm?.length ?? 0
      const original = selectedProp.mount || selectedProp.growth ? doc.props.find(p => p.id === selectedProp.id) ?? selectedProp : selectedProp
      const fixtureGlow = propFixtureGlow(selectedProp)
      const editable = fixtureGlow === original.glow ? original : { ...original, glow: fixtureGlow }
      const canSavePersonal = Boolean(libraryBinary(doc.assets[selectedProp.textureAssetId ?? '']) || libraryBinary(doc.assets[selectedProp.modelAssetId ?? '']))
      const previewThumb = (show3D && thumbnail?.key === thumbKey ? thumbnail.url : undefined) ?? doc.assets[selectedProp.textureAssetId ?? '']?.dataUrl
      return <>
        {renderSupportToggle('prop', selectedProp)}
        {selectedProp.joint && <button type="button" className="sw-button"
          onClick={() => setSelectedItems(joinedPropIds(view, selectedProp.id).map(id => ({ kind: 'prop', id })))}>
          选中整组拼接物件
        </button>}
        {(selectedProp.bakedJoinGroup || selectedProp.joint) && renderGroupAction({ kind: 'prop', id: selectedProp.id }, selectedProp.bakedJoinGroup)}
        {selectedProp.mount && <button type="button" className="sw-button" disabled={selectedLocked}
          onClick={() => apply(() => store.pinPropMount(selectedProp.id, selectedProp.mount?.relationKey))}>
          固定当前挂点与造型
        </button>}
        {selectedProp.pinnedMount && <button type="button" className="sw-button" disabled={selectedLocked}
          onClick={() => apply(() => store.updateProp(selectedProp.id, { autoMount: true }))}>
          恢复自动挂接
        </button>}
        {selectedProp.pinnedGrowth ? <button type="button" className="sw-button" disabled={selectedLocked}
          onClick={() => apply(() => store.updateProp(selectedProp.id, { autoVegetation: true }))}>
          恢复自动攀附
        </button> : selectedProp.growth && <button type="button" className="sw-button" disabled={selectedLocked}
          onClick={() => apply(() => store.pinPropGrowth(selectedProp.id))}>
          固定攀附造型
        </button>}
        {relationsEnabled && !selectedProp.pinnedGrowth && canAdaptVegetation(selectedProp) && <label className="sw-check">
          <input type="checkbox" checked={adaptsVegetation(selectedProp)} disabled={selectedLocked}
            onChange={event => {
              const autoVegetation = event.currentTarget.checked
              apply(() => store.updateProp(selectedProp.id, { autoVegetation }))
            }} />
          随地表避让与攀附
        </label>}
        {(selectedProp.mount || selectedProp.growth && !selectedProp.pinnedGrowth) && <p className="sw-muted">尺寸与变换编辑原件，画布显示联动后的造型。</p>}
        <PropInspector
          prop={editable}
          grid={grid}
          layers={doc.layers ?? []}
          catalogEntries={catalogData.entries}
          previewThumb={previewThumb}
          locked={selectedLocked}
          lockedReason={selectedLockReason}
          tokenPanelSlot={selectedProp.token ? renderMapTokenControls() : undefined}
          extensionSlot={<ExtensionSlotRender slot="prop" plugins={enabledPlugins} context={slotContext} host={extensionHost} />}
          onUpdate={patch => {
            if ('layerId' in patch) {
              apply(() => store.setEntityLayer({ kind: 'prop', id: selectedProp.id }, patch.layerId ?? null))
              const rest = { ...patch }
              delete rest.layerId
              if (!Object.keys(rest).length) return
            }
            if (patch.positionMm) {
              moveProp(selectedProp.id, patch.positionMm)
              const rest = { ...patch }
              delete rest.positionMm
              delete rest.layerId
              if (!Object.keys(rest).length) return
            }
            const rest = { ...patch }
            delete rest.layerId
            delete rest.positionMm
            if (!Object.keys(rest).length) return
            const normalized = normalizeNullables(rest as Record<string, unknown>, [
              'packId', 'packAssetId', 'modelVariant', 'tint', 'glow', 'textureAssetId', 'sideTextureAssetId', 'modelAssetId',
            ])
            apply(() => store.updateProp(selectedProp.id, normalized as Parameters<WorldStore['updateProp']>[1]))
          }}
          onSelectAsset={entry => { if (applyPropAsset(selectedProp, entry)) recordAssetCatalogUse(entry.id) }}
          onEditTokenInWorkshop={atlas?.onOpenWorkshop && selectedProp.token ? () => {
            if (!canLeaveEditor()) return
            void atlas.onOpenWorkshop!({ mapId: doc.id, floorId: activeFloor.id, pointMm: selectedProp.positionMm })
          } : undefined}
          onDuplicate={() => selectNew('prop', apply(() => store.duplicateProp(selectedProp.id)))}
          onSaveToLibrary={canSavePersonal ? () => void libraryAction(() => savePersonalProp(selectedProp)) : undefined}
          onOpenImport={role => openUnifiedImport(role, { kind: 'prop', propId: selectedProp.id })}
          onRequestThumb={requestLazyModelThumb}
          onDelete={() => { apply(() => store.deleteProp(selectedProp.id)) }}
        />
        <CollapsibleSection title="VTT 视线遮挡线">
          <p className="sw-muted">{segmentCount ? `已设 ${segmentCount} 条遮挡线` : '未设置遮挡线'}</p>
          <div className="sw-actions">
            <button type="button" className="sw-button" disabled={selectedLocked}
              onClick={() => apply(() => store.setPropSightlines(selectedProp.id, buildDefaultPropSightlinesMm(selectedProp)))}>一键默认遮挡线</button>
            <button type="button" className="sw-button" disabled={selectedLocked} aria-pressed={editingSightlines} onClick={() => {
              if (!show2D) setViewMode('split')
              chooseTool('select')
              setSightlineEditPropId(editingSightlines ? null : selectedProp.id)
            }}>手绘遮挡线</button>
            {segmentCount > 0 && <button type="button" className="sw-button" disabled={selectedLocked}
              onClick={() => apply(() => store.setPropSightlines(selectedProp.id, null))}>清除遮挡线</button>}
          </div>
          <label className="sw-check" title="取消选中物件后仍显示遮挡线"><input type="checkbox" checked={showSightlines}
            onChange={event => setShowSightlines(event.currentTarget.checked)} />显示全图物件遮挡线</label>
        </CollapsibleSection>
      </>
    }
    if (selectedFluid) {
      return <>
        {renderSelectedWaterSection()}
        <CollapsibleSection title="地形转换">
          <fieldset className="sw-locked-fields" disabled={selectedLocked}>
            <SelectField label="所选地面材质" choices={{ ...terrainMaterials, ...floorMaterials, 'water-stream': '水域' }} value={selectedFluid.material}
              onChange={material => apply(() => store.updateTerrainArea(selectedFluid.id, {
                kind: material === 'water-stream' ? 'water' : 'ground', material, textureAssetId: null, fluid: undefined,
              }))} />
            <SelectField label="地形主题" choices={choicesForPack(selectedFluid.packId)} value={selectedFluid.packId ?? ''}
              onChange={packId => apply(() => store.updateTerrainArea(selectedFluid.id, { packId: packId || null }))} />
            <DeleteButton onClick={() => apply(() => store.deleteTerrainArea(selectedFluid.id))} />
          </fieldset>
        </CollapsibleSection>
      </>
    }
    if (selectedArea) {
      const district = selectedDistrict
      const districtSlot = district ? <>
        <button type="button" className="sw-button" onClick={() => openDistrictDialog()}>
          编辑地区 · {districtLabels[district.kind]}
        </button>
        <p className="sw-muted">拖动边线中点扩缩地区。按住 Shift 拖动中点可增加顶点。</p>
      </> : selectedArea.kind === 'ground' ? <button type="button" className="sw-button" disabled={selectedLocked}
        onClick={() => openDistrictDialog()}>设置分区</button> : undefined
      return <TerrainInspector
        area={selectedArea}
        grid={grid}
        layers={doc.layers ?? []}
        floors={doc.floors}
        catalogEntries={catalogData.entries}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        districtSlot={districtSlot}
        onUpdate={patch => {
          if ('layerId' in patch) {
            apply(() => store.setEntityLayer({ kind: 'terrainArea', id: selectedArea.id }, patch.layerId ?? null))
            const rest = { ...patch }
            delete rest.layerId
            if (!Object.keys(rest).length) return
          }
          const rest = { ...patch }
          delete rest.layerId
          const normalized = normalizeNullables(rest as Record<string, unknown>, ['packId', 'surfaceAssetRef', 'textureAssetId'])
          apply(() => store.updateTerrainArea(selectedArea.id, normalized as Parameters<WorldStore['updateTerrainArea']>[1]))
        }}
        onSelectSurfaceAsset={(entry, ref) => {
          applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updateTerrainArea(selectedArea.id, { surfaceAssetRef }, assets))
        }}
        onDuplicate={() => selectNew('terrainArea', apply(() => store.duplicateTerrainArea(selectedArea.id)))}
        onMoveToFloor={destination => {
          if (apply(() => store.moveTerrainAreaToFloor(selectedArea.id, destination))) changeFloor(destination, selectedArea.id)
        }}
        onOpenImport={role => openUnifiedImport(role, { kind: 'terrain-surface', areaId: selectedArea.id })}
        onRequestThumb={requestLazyModelThumb}
        onDelete={() => { apply(() => store.deleteTerrainArea(selectedArea.id)) }}
      />
    }
    if (selectedPath) {
      const derivedPathRecord = findDerivedPathRecord(selectedPath.id)
      const pin = selectedPath.pinnedSource
      return <PathInspector
        path={selectedPath}
        grid={grid}
        layers={doc.layers ?? []}
        catalogEntries={catalogData.entries}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        derivedRecord={derivedPathRecord}
        relationsEnabled={relationsEnabled}
        onPinDerived={derivedPathRecord ? () => { pinAndSelectPath(derivedPathRecord) } : undefined}
        onRestoreDerived={!derivedPathRecord && pin?.kind === 'path'
          ? () => restoreRelations(draft => draft.unpinDerivedRelation({ kind: 'path', id: pin.id }, pin.key), true)
          : undefined}
        onUpdateAutoRelations={patch => {
          apply(() => store.setEntityAutoRelations({ kind: 'path', id: selectedPath.id }, patch))
        }}
        onRestorePinnedRelations={() => {
          const targetPath = doc.paths.find(p => p.id === selectedPath.id)
          const keys = targetPath?.pinnedRelationKeys
          if (!keys?.length) return
          restoreRelations(draft => keys.every(key => draft.unpinDerivedRelation({ kind: 'path', id: selectedPath.id }, key)))
        }}
        onUpdate={patch => {
          if (derivedPathRecord) {
            updatePathWithRelationRouting(selectedPath.id, patch)
            return
          }
          if ('layerId' in patch) {
            apply(() => store.setEntityLayer({ kind: 'path', id: selectedPath.id }, patch.layerId ?? null))
            const rest = { ...patch }
            delete rest.layerId
            if (!Object.keys(rest).length) return
          }
          const rest = { ...patch }
          delete rest.layerId
          const normalized = normalizeNullables(rest as Record<string, unknown>, ['packId', 'surfaceAssetRef'])
          apply(() => store.updatePath(selectedPath.id, normalized as Parameters<WorldStore['updatePath']>[1]))
        }}
        onSelectSurfaceAsset={(entry, ref) => {
          if (derivedPathRecord) {
            const slot = derivedPathRecord.kind === 'path-slope-stairs' ? 'stairs' : 'bridge'
            const ok = applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => {
              if (assets?.length) {
                return commitAssetEdit(draft => {
                  if (!draft.upsertAssets(assets)) return null
                  return draft.updateDerivedStyleIntent(derivedPathRecord.intentOwner, slot, { surfaceAssetRef })
                })
              }
              return store.updateDerivedStyleIntent(derivedPathRecord.intentOwner, slot, { surfaceAssetRef })
            })
            if (ok) notifyToast('已记住默认样式（仍保持自动联动）', { tone: 'info' })
            return
          }
          applySurfaceAsset(entry, ref, (surfaceAssetRef, assets) => store.updatePath(selectedPath.id, { surfaceAssetRef }, assets))
        }}
        onReverseDirection={() => {
          if (derivedPathRecord) {
            pinAndSelectPath(derivedPathRecord, {
              fromElevationMm: selectedPath.toElevationMm ?? (selectedPath.elevationMm + 1200),
              toElevationMm: selectedPath.fromElevationMm ?? selectedPath.elevationMm,
              centerlineMm: [...selectedPath.centerlineMm].reverse(),
            })
            return
          }
          apply(() => store.reversePathDirection(selectedPath.id))
        }}
        onEditNodes={tool !== 'select' ? () => {
          chooseRailTool('select')
          if (window.matchMedia('(max-width: 960px)').matches) setDrawerOpen(false)
        } : undefined}
        onContinueFromEnd={show2D && (selectedPath.kind === 'road' || selectedPath.kind === 'bridge') ? () => {
          if (tool === selectedPath.kind && pathShape === 'polygon') {
            if (!editor.current?.beginPathExtension(selectedPath.id)) notifyToast('无法继续绘制，请检查所选路径。', { tone: 'warning' })
          } else {
            extendPath.current = selectedPath.id
            setPathShape('polygon')
            chooseRailTool(selectedPath.kind)
          }
          focusDrawing()
        } : undefined}
        onOpenImport={!derivedPathRecord ? role => openUnifiedImport(role, { kind: 'path-surface', pathId: selectedPath.id }) : undefined}
        onRequestThumb={requestLazyModelThumb}
        onDelete={() => { apply(() => store.deletePath(selectedPath.id)) }}
      />
    }
    if (selectedLight) {
      const ownerRoom = selectedLight.roomId ? view.rooms.find(r => r.id === selectedLight.roomId) : undefined
      return <>{renderSupportToggle('light', selectedLight)}<LightInspector
        light={selectedLight}
        grid={grid}
        layers={doc.layers ?? []}
        roomName={ownerRoom?.name}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        onUpdate={patch => {
          if ('layerId' in patch) {
            apply(() => store.setEntityLayer({ kind: 'light', id: selectedLight.id }, patch.layerId ?? null))
            const rest = { ...patch }
            delete rest.layerId
            if (!Object.keys(rest).length) return
            apply(() => store.updateLight(selectedLight.id, rest))
            return
          }
          apply(() => store.updateLight(selectedLight.id, patch))
        }}
        onSaveTemplate={saveGroupTemplate}
        onDelete={() => { apply(() => store.deleteLight(selectedLight.id)) }}
      /></>
    }
    if (selectedDecal) {
      return <DecalInspector
        decal={selectedDecal}
        grid={grid}
        layers={doc.layers ?? []}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        onUpdate={patch => { apply(() => store.updateDecal(selectedDecal.id, patch)) }}
        onDelete={() => { if (apply(() => store.deleteDecal(selectedDecal.id))) setSelectedItems([]) }}
      />
    }
    if (selectedNote) {
      return <NoteInspector
        note={selectedNote}
        grid={grid}
        layers={doc.layers ?? []}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        onSnapCurveToHost={() => {
          const snapped = extractNearestHostCurveMm(view, selectedNote.positionMm)
          if (!snapped) {
            notifyToast('附近 4.5 米内未找到道路或河道中心线。', { tone: 'info' })
            return
          }
          apply(() => store.updateNote(selectedNote.id, {
            kind: 'label',
            curvePointsMm: snapped.curvePointsMm,
            labelStyle: snapped.labelStyle,
          }))
        }}
        onUpdate={patch => {
          if ('layerId' in patch) {
            apply(() => store.setEntityLayer({ kind: 'note', id: selectedNote.id }, patch.layerId ?? null))
            const rest = { ...patch }
            delete rest.layerId
            if (!Object.keys(rest).length) return
            apply(() => store.updateNote(selectedNote.id, rest))
            return
          }
          apply(() => store.updateNote(selectedNote.id, patch))
        }}
        onSaveTemplate={saveGroupTemplate}
        onDelete={() => { apply(() => store.deleteNote(selectedNote.id)) }}
      />
    }
    if (hit?.kind === 'privacyMask') {
      const cleanId = hit.id.replace(/:\d+$/, '')
      const mask = doc.privacyMasks.find(item => item.id === cleanId)
      if (!mask) {
        return <PanelSection title="所选玩家遮罩" locked={selectedLocked}>
          {selectedLocked && <span className="sw-lock-badge">{selectedLockReason ?? '所属图层已锁定，无法编辑'}</span>}
          <p className="sw-muted">此区域在玩家视角和玩家导出中会被不透明遮罩隐藏。</p>
          <DeleteButton onClick={() => { if (apply(() => store.deletePrivacyMask(cleanId))) setSelectedItems([]) }} />
        </PanelSection>
      }
      return <PrivacyMaskInspector
        mask={mask} floorDatum={activeFloor.elevationMm}
        layers={doc.layers ?? []}
        grid={grid}
        locked={selectedLocked}
        lockedReason={selectedLockReason}
        onUpdate={patch => {
          apply(() => store.updatePrivacyMask(cleanId, {
            ...('bottomElevationMm' in patch && { bottomElevationMm: patch.bottomElevationMm }),
            ...('topElevationMm' in patch && { topElevationMm: patch.topElevationMm }),
            ...(patch.preservePublicRooms !== undefined ? { preservePublicRooms: patch.preservePublicRooms } : {}),
            ...('layerId' in patch ? { layerId: patch.layerId ?? null } : {}),
          }))
        }}
        onDelete={id => {
          if (apply(() => store.deletePrivacyMask(id))) setSelectedItems([])
        }}
      />
    }
    return <p className="sw-muted">点击地图上的对象查看属性。</p>
  }

  function renderScene() {
    const visuals = <VisualsPanel environment={doc.environment} lookStyle={resolveLookStyle(view.environment)} store={store} masked={!!authorizedView.privacyMasks.length} editor={editor}
      hasPaint={!!view.floor.environmentPaint?.length}
      engine={show3D && activeThreePack && !threeError ? runtime?.engine : undefined} />
    const showVisualsFirst = show3D || effects.hasGrass || effects.hasWater || effects.hasTrees
    return <>
      {renderEnvironmentSummary()}
      {showVisualsFirst && visuals}
      {isGM && <EnvironmentBrushPanel brush={localBrush} active={editingLocal} done={() => setPaintingLocal(false)}
        settings={view.environment.visuals3D} enable={module => store.setVisualModule(module, { enabled: true })}
        onChange={value => {
          if (!editingLocal) { chooseTool('select'); setTab('scene') }
          if (!show2D) setViewMode('split')
          setLocalBrush(value)
          setPaintingLocal(true)
        }} />}
      <CollapsibleSection title="保密与玩家所见">{renderPrivacyOverview()}</CollapsibleSection>
      {renderUnderlaySection()}
      <CollapsibleSection title="氛围与画面" defaultOpen>{renderAtmosphere()}</CollapsibleSection>
      {!showVisualsFirst && visuals}
    </>
  }

  const saveGroupButton = <button type="button" className="sw-button" onClick={saveGroupTemplate}>存为布景模板</button>
  const snapSummary = snapMode === 'free' ? '自由绘制'
    : `${snapMode === 'smart' ? '智能吸附' : '网格吸附'} · ${step === 'cell' ? '随格距' : step / 1000 + ' 米'}`
  const canUndoPoint = !!pointDraft && pointDraft.pointCount > 0
  const traceUnderlay = !modal && activeFloor.underlay
  const stampFootprint = tool === 'prop' && tokenStamp ? getTokenFootprintMm(tokenStamp, grid) : undefined
  const secretSelection = selectedRoom?.visibility === 'gm'
  const quickBuilding = isGM && tool === 'select' && selectedRoom ? building : undefined
  const frontage = selectedRoom?.frontage
  const storeys = frontage?.storeys ?? quickBuilding?.profile?.storeys ?? 1
  const minimumStoreys = quickBuilding ? Math.max(1, ...convertedStoreys(doc, frontage && selectedRoom
    ? [selectedRoom.id] : quickBuilding.roomIds).map(room => room.storeySection!.storeyNumber)) : 1
  const quickBuildingLocked = selectedLocked || housesLocked || (!!quickBuilding && isBuildingLocked(doc, quickBuilding))
  const quickVisibility = (selectedRoom ?? selectedProp ?? selectedDecal ?? selectedPath ?? selectedArea ?? selectedLight ?? selectedNote)?.visibility
  const quickLabel = visibleSelection.length > 1 ? `已选 ${visibleSelection.length} 项`
    : selectedRoom?.mapLabel?.name || selectedRoom?.name || selectedProp?.name || selectedNote?.title
      || (selectedDecal ? (selectedDecal.label?.trim() || DECAL_KIND_LABELS[selectedDecal.kind]) : undefined)
      || selectedArea?.mapLabel?.name || selectedPath?.mapLabel?.name || selectedOpening?.name
      || railTools.find(entry => entry.tool === (selectedPath?.kind ?? selectedOpening?.kind))?.label
      || (selectedArea ? selectedArea.kind === 'water' ? '水域' : '地形'
        : selectedWall ? '墙体' : selectedLight ? '光源' : selectedNote ? '注记' : '已选对象')
  const renderPanel = {
    inspect: renderToolDetails,
    layers: renderLayers,
    scene: renderScene,
    extensions: () => <ExtensionsTabPanel host={extensionHost} context={slotContext} />,
  }

  const districtHints = districtEdit.active && districtFooterHints(districtEdit.active, !!districtEdit.preview?.doc)
  const planHint = editingSightlines ? '拖动绘制遮挡线 · Esc 结束'
    : editingFluid ? `${fluidToolHints[editingFluid]} · Esc 结束`
    : boundGround ? '确认沿用所选地面 · 选择「另画地面」新建分区'
    : drawingDistrict ? `画${districtLabels[districtSettings.kind]}分区 · ${activeHint}`
    : tool === 'prop' ? `${continuous || tokenStamp ? '连续' : '单次'}放置「${tokenStamp?.name ?? armedAsset?.name ?? furniture?.label ?? stamp.label}」· ${rotateKey} 旋转 · Shift 反向 · Esc 退出`
    : editingLocal ? '拖动绘制局部环境 · Esc 取消当前笔画' : canvasTool === 'select' ? toolHints.select : activeHint
  const touchHint = pointDraft ? '点按添加节点 · 点「完成绘制」结束'
    : editingSightlines ? '拖动绘制遮挡线' : editingFluid ? fluidToolHints[editingFluid]
    : tool === 'prop' ? '点按放置 · 点「旋转」转向 · 点「选择」退出'
    : canvasTool === 'select' ? '点选对象 · 单指拖移'
    : isPathTool(tool) && pathShape === 'polygon' ? drawingIncline ? '逐点绘制' : '拖出直线或点按添加转角'
    : (areaTool && shapeMode === 'polygon') || (tool === 'wall' && wallMode === 'chain') ? '点按添加节点'
    : activeHint.split(' · Esc')[0]
  const orbitHint = controlPreset === 'classic' ? '右拖环绕' : '中键或 Alt + 左拖环绕'
  const sceneHint = orthoPreview ? '垂直俯视 · Esc 返回透视' : !drawing3D
    ? `${selectedProp ? '3D 左拖所选物件移动' : '拖动平移'} · ${orbitHint}`
    : tool === 'terrain-sculpt' ? `${dragTerrain ? '3D 左键拖刷' : '3D 点按地面 · Shift 拖刷'} · 空格 + 左拖平移 · ${orbitHint}`
    : tool === 'prop' ? `3D 点放 · ${tokenStamp?.name ?? armedAsset?.name ?? furniture?.label ?? stamp.label} · ${placementModes[furniture ? 'ground' : placementMode]}`
    : tool === 'room' && shapeMode === 'circle' ? (corner ? '已选塔心，请点选塔身边缘' : '依次点选塔心和塔身边缘')
    : corner ? `已选 (${corner.x / 1000}, ${corner.y / 1000}) 米，请点选对角 · Esc 取消` : '在地面上依次点选矩形的两个对角'

  const landformProps = isGM && !modal && tool === 'terrain-sculpt' && sculptFloor.terrainLandforms?.length ? {
    floor: sculptFloor, editor, selectedId: landformId, preview: landformPreview, onSelect: setLandformId, onCommit: commitLandform,
    onPreview: (preview?: TerrainHandlePreview) => {
      setLandformPreview(preview)
      editor.current?.setTerrainPreview(preview)
      if (show3D && activeThreePack) runtime?.engine.setTerrainPreview({ brush: sculpt, analysis, ...preview })
    },
  } : undefined
  const spatialEditing = isGM && !modal && drawerPage === 'spatial' && drawerOpen
  const spatialProps = spatialEditing ? {
    tool: spatialTool ?? { section: 'floor' as const }, onTool: setSpatialTool, view, store, apply,
    layerId: activeLayerId, visibility: defaultVisibility,
  } : undefined
  const escarpmentHandles = spatialProps?.tool.section === 'escarpment' && spatialProps
  const spatialHandles = spatialProps && (spatialProps.tool.section === 'excavation' || spatialProps.tool.section === 'enclosure') &&
    (spatialProps.tool.drawing || spatialProps.tool.id) && spatialProps
  const showToolSettings = leftOpen && tab === 'inspect' && !viewsOpen
  const lastFurnishRoomId = useRef<Id | undefined>(undefined)
  useEffect(() => {
    if (!selectedRoom || selectedRoom.id === lastFurnishRoomId.current) return
    lastFurnishRoomId.current = selectedRoom.id
    if (selectedRoom.carveKind === 'cavern' || selectedRoom.carveKind === 'dungeon') {
      setFurnishPurpose(defaultFurnishPurposeForCarveKind(selectedRoom.carveKind))
    }
  }, [selectedRoom])
  const furnishing = isGM && selectedRoom && selectedRoom.purpose !== 'district-exterior' ? {
    purpose: furnishPurpose, onPurpose: setFurnishPurpose, onApply: () => furnishRoom(furnishPurpose),
    disabled: selectedLocked || groupLocked('props') || groupLocked('lights'),
  } : undefined

  function selectionOwners(): SelectionOwner[] {
    if (!hit || !isGM) return []
    const owners: SelectionOwner[] = []
    const roomId = selectedRoom?.id ?? selectedProp?.roomId ?? selectedLight?.roomId ?? selectedWall?.roomIds[0]
    const room = view.rooms.find(item => item.id === roomId)
    const parent = building ?? view.buildings.find(item => item.id === room?.buildingId)
    const district = doc.districts?.find(d => d.floorId === activeFloor.id && d.members.some(member =>
      member.entityId && (member.entityId === hit.id || member.entityId === roomId)))
    const ground = district && view.terrainAreas.find(area => area.id === district.areaId)
    if (district && ground) owners.push({
      kind: 'district', id: ground.id, name: ground.mapLabel?.name || districtLabels[district.kind],
    })
    if (parent && view.rooms.some(item => item.buildingId === parent.id)) {
      owners.push({ kind: 'building', id: parent.id, name: parent.name })
    }
    return owners
  }

  function promoteSelection(owner: SelectionOwner) {
    if (!isGM) return
    chooseTool('select')
    if (owner.kind === 'district') {
      selectHit({ kind: 'terrainArea', id: owner.id }, 'select')
      return
    }
    const rooms = view.rooms.filter(room => room.buildingId === owner.id)
    if (!rooms.length) return
    // Building transforms operate on a group of rooms in both editors.
    setSelectedItems(rooms.map(room => ({ kind: 'room', id: room.id })))
    setDrawerPage('selection')
    setDrawerOpen(true)
    if (window.innerWidth <= 960) setLeftOpen(false)
  }

  function renderDrawingSettings() {
    return <>
      {tool === 'room' && renderRoomDefaults()}
      {(isPathTool(tool) || tool === 'wall' || tool === 'terrain' || tool === 'water' || tool === 'prop'
        || tool === 'note' || tool === 'mask' || tool === 'light') && renderSiteChoice()}
      {tool === 'wall' && <SelectField label="墙体风格" choices={wallStyles} value={wallStyle} onChange={setWallStyle} />}
      {(show2D || !showToolSettings) && tool === 'terrain' && <SelectField label="地面材质" choices={terrainMaterials} value={terrainMaterial} onChange={setTerrainMaterial} />}
      {isPathTool(tool) && !pointDraft?.extendingPathId && <>
        {show2D && pointDraft && <Segmented label="路径形状" choices={{ polygon: '折线', freehand: '手绘' }} value={pathShape} onChange={setPathShape} />}
        {tool === 'road' && <SelectField label="道路材质" choices={roadMaterials} value={roadMaterial} onChange={setRoadMaterial} />}
        {tool === 'bridge' && <SelectField label="桥面材质" choices={pathMaterials} value={bridgeMaterial} onChange={setBridgeMaterial} />}
        {!drawingIncline && <SelectField label="宽度" choices={pathWidths} value={pathWidth} onChange={tool === 'bridge' ? setBridgeWidth : setRoadWidth} />}
      </>}
      {renderPropRandomizer()}
      {tool === 'prop-scatter' && <>
        <select aria-label="撒点预设" value={scatterPreset} onChange={event => setScatterPreset(event.target.value as keyof typeof scatterPresets)}>
          {entries(scatterPresets).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <label>半径 <input type="range" aria-label="半径" min={600} max={4000} step={50} value={scatterRadiusMm}
          onChange={event => setScatterRadiusMm(event.target.valueAsNumber)} />{scatterRadiusMm / 1000}m</label>
        <label>间距 <input type="range" aria-label="间距" min={350} max={2500} step={50} value={scatterSpacingMm}
          onChange={event => setScatterSpacingMm(event.target.valueAsNumber)} />{scatterSpacingMm / 1000}m</label>
        <label><input type="checkbox" checked={scatterRandomRotation} onChange={event => setScatterRandomRotation(event.target.checked)} />随机旋转</label>
      </>}
      {(tool === 'prop' || tool === 'prop-scatter') &&
        <button type="button" className="sw-button" onClick={() => setModal('fill')}>
          <SprayCan size={15} aria-hidden="true" />沿线 / 区域填充</button>}
    </>
  }

  function renderDrawingControls() {
    if (drawingDistrict) {
      return <>
        {boundGround && <><span>沿用所选地面</span><button type="button" className="sw-ws-button"
          onClick={() => { setBindGroundId(undefined); setCorner(null) }}>另画地面</button></>}
        <DistrictInlineBar mode="draw" drafting={!!pointDraft} value={{ ...districtSettings, roadId: districtRoadId }}
          resolvedWaterForm={resolvedWaterForm}
          roads={districtRoads.map((road, index) => ({ id: road.id, name: road.mapLabel?.name || `道路 ${index + 1}` }))}
          onChange={patch => {
            const next = { ...districtSettings, ...patch }
            setDistrictSettings(next)
            setWorkspaceIntent({ kind: 'drawDistrict', districtKind: next.kind, forestRole: next.forestRole })
            if (patch.shape) {
              setCorner(null)
              if (!show2D && patch.shape !== 'rect') switchView('split')
            }
          }}
          onReroll={() => setDistrictSettings(current => ({ ...current, seed: (current.seed + 1) >>> 0 }))}
          onInsert={startInsert}
          canConfirm={!!boundGround && !selectedLocked} onConfirm={() => { if (boundGround) commitDistrict(boundGround.polygonMm) }}
          onCancel={() => { editor.current?.cancelDraft(); chooseTool('select', 'districts'); canvas.current?.focus({ preventScroll: true }) }} />
      </>
    }
    return <DrawingOptions resetKey={tool} actions={(tool === 'prop' || (show2D && traceUnderlay)) && <>
      {tool === 'prop' && <button type="button" className="sw-button sw-rotate-stamp" aria-label="旋转印章" title={`旋转 45°（${rotateKey}，按住 Shift 反向）`}
        onClick={event => rotateStamp(event.shiftKey)}>
        <RotateCw size={15} aria-hidden="true" />旋转 <b>{propSample.rotationDeg}°</b>
      </button>}
      {show2D && traceUnderlay && <TracePeek key={`${viewScope}:${traceUnderlay.assetId}`} editor={editor} />}
    </>}>
      <ToolChoices category={category} tool={tool} onChoose={chooseRailTool} />
      {(tool === 'prop' || tool === 'light' || tool === 'prop-scatter') && <label className="sw-check">
        <input type="checkbox" checked={allowAirborne} onChange={event => {
          setAllowAirborne(event.currentTarget.checked)
          if (event.currentTarget.checked) setShowAirborne(true)
        }} />允许悬空
      </label>}
      {(show2D || !showToolSettings) && tool === 'water' &&
        <FluidCreationControls compact liquid={fluidLiquid} mode={fluidMode} onLiquid={setFluidLiquid} onMode={chooseFluidMode} />}
      {tool === 'terrain-sculpt' && ownsTerrain && !showToolSettings &&
        <SculptQuickBar brush={sculpt} change={setSculpt} />}
      {show2D && <>
        {tool === 'room' ? <CarveBarControls
          carveKind={carveKind}
          operation={carveOp}
          shape={carveShape}
          brushWidthMm={carveBrushWidthMm}
          mergeExplicit={carveMergeExplicit}
          subterraneanBackdrop={!!activeFloor.subterraneanBackdrop}
          onCarveKindChange={selectCarveKind}
          onOperationChange={next => { setCarveOp(next); if (next === 'erase' && carveShape === 'circle') setCarveShape('brush') }}
          onShapeChange={next => { setCarveShape(next); setCorner(null) }}
          onBrushWidthChange={setCarveBrushWidthMm}
          onMergeExplicitChange={setCarveMergeExplicit}
          onSubterraneanChange={enabled => { apply(() => store.setFloorSubterraneanBackdrop(activeFloor.id, enabled)) }}
        /> : painting ? !riverStroke && <Segmented label="绘制形状" choices={{ rect: '矩形', polygon: '多边形', freehand: '手绘', brush: '画笔' }}
          value={terrainShape} onChange={next => { setTerrainShape(next); setCorner(null) }} />
          : areaTool && <Segmented label="绘制形状" choices={{ rect: '矩形', polygon: '多边形', freehand: '手绘' }}
            value={areaShape === 'circle' ? 'rect' : areaShape}
            onChange={value => { setAreaShape(value); setCorner(null) }} />}
        {painting && shapeMode === 'brush' && <label>{riverStroke ? '河宽' : '直径'} <input type="range" aria-label={riverStroke ? '河流画笔宽度' : '画笔直径'} min={250} max={6000} step={250}
          value={brushWidthMm} onChange={event => setBrushWidthMm(event.currentTarget.valueAsNumber)} />{brushWidthMm / 1000} 米</label>}
        {tool === 'wall' && <Segmented label="墙体模式" choices={{ single: '单段墙', chain: '连续墙' }} value={wallMode} onChange={setWallMode} />}
        {isPathTool(tool) && !pointDraft?.extendingPathId &&
          <Segmented label="路径形状" choices={{ polygon: '折线', freehand: '手绘' }} value={pathShape} onChange={setPathShape} />}
      </>}
      {(tool === 'prop' || tool === 'prop-scatter' || tool === 'prop-line' || tool === 'decal') && <Segmented label="物件放置模式"
        choices={{ prop: '单点印章', 'prop-scatter': '撒点笔刷', 'prop-line': '沿线刷', decal: '故事贴花' }}
        value={tool} onChange={chooseTool} />}
      {tool === 'prop-line' && <LinearPropControls
        presets={LINEAR_PROP_PRESETS}
        presetId={linearPropPresetId}
        spacingMm={linearPropSpacingMm}
        jitter={linearPropJitter}
        onPresetChange={selectLinearPropPreset}
        onSpacingChange={setLinearPropSpacingMm}
        onJitterChange={setLinearPropJitter}
      />}
      {tool === 'decal' && <DecalBarControls
        presets={STORY_DECAL_PRESETS}
        kind={decalKind}
        sizeScale={decalSizeScale}
        opacity={decalOpacity}
        rotationDeg={decalRotationDeg}
        visibility={decalVisibility}
        onKindChange={next => {
          setDecalKind(next)
          setDecalOpacity(getStoryDecalPreset(next).defaultOpacity)
        }}
        onSizeScaleChange={setDecalSizeScale}
        onOpacityChange={setDecalOpacity}
        onRotate={() => setDecalRotationDeg(deg => (deg + 45) % 360)}
        onVisibilityChange={setDecalVisibility}
      />}
      {tool === 'note' && <NoteBarControls
        mode={noteToolMode}
        nextPinNumber={nextPinNumber}
        pinTone={notePinTone}
        labelStyle={noteLabelStyle}
        labelText={noteCurveText}
        visibility={noteScope}
        onModeChange={setNoteToolMode}
        onPinToneChange={setNotePinTone}
        onLabelStyleChange={setNoteLabelStyle}
        onLabelTextChange={setNoteCurveText}
        onVisibilityChange={setNoteScope}
      />}
      {tool === 'prop' && !tokenStamp && <label className="sw-check"><input type="checkbox" checked={continuous}
        onChange={event => setContinuous(event.currentTarget.checked)} />连续放置</label>}
      {!showToolSettings && renderDrawingSettings()}
    </DrawingOptions>
  }

  function renderSelectionActions() {
    if (editingFluid || pendingFluid) return <>
      <span role="status">{editingFluid ? fluidToolHints[editingFluid] : '水域参数预览中'}</span>
      <button type="button" className="sw-ws-button sw-ws-primary" onClick={() => {
        if (pendingFluid && selectedFluid) editFluid(selectedFluid.id, pendingFluid)
        setFluidDraft(undefined)
        chooseFluidEdit()
      }}>完成水域编辑</button>
      <button type="button" className="sw-ws-button" onClick={() => {
        editor.current?.cancelDraft()
        setFluidDraft(undefined)
        chooseFluidEdit()
      }}>取消水域编辑</button>
      {editProperties}
    </>
    return <>
      {selectedDistrict && <DistrictEditBar doc={doc} store={store} district={selectedDistrict} disabled={selectedLocked}
        resolvedWaterForm={resolvedWaterForm}
        onPreview={setGesturePreview}
        canGraft={doc.rooms.some(r => r.floorId === activeFloor.id)}
        onOperation={mode => {
          if (!show2D) setViewMode('split')
          districtEdit.begin(mode, selectedDistrict.areaId)
        }}
        onChange={updateSelectedDistrict} onReroll={() => updateSelectedDistrict({ seed: (selectedDistrict.seed + 1) >>> 0 })}
        onDetach={() => {
          if (apply(() => store.freezeDistrict(selectedDistrict.areaId))) {
            notifyToast('已解除自动填充，保留现有内容。', { tone: 'info' })
          }
        }}
        onMakePattern={() => openDistrictDialog('make')} onSwitchPattern={() => openDistrictDialog('switch')} />}
      {furnishing && <RoomFurnishing {...furnishing} />}
      {editProperties}
      {scenerySource && <button type="button" className="sw-ws-button" disabled={selectedLocked} onClick={() => setModal('scenery')}>
        {scenerySource.kind === 'road' ? '沿路建房' : '区域植林'}</button>}
      {selectedRoom && quickBuilding && <>
        <div className="sw-quick-storeys" role="group" aria-label="楼层数">
          <button type="button" className="sw-icon-button" aria-label="减少层数" disabled={quickBuildingLocked || storeys <= minimumStoreys}
            onClick={() => apply(() => applyBuildingEdit(store, selectedRoom, quickBuilding, { kind: 'storeys', storeys: storeys - 1 }))}><Minus size={14} aria-hidden="true" /></button>
          <span>{storeys} 层</span>
          <button type="button" className="sw-icon-button" aria-label="增加层数" disabled={quickBuildingLocked || storeys >= 6}
            onClick={() => apply(() => applyBuildingEdit(store, selectedRoom, quickBuilding, { kind: 'storeys', storeys: storeys + 1 }))}><Plus size={14} aria-hidden="true" /></button>
        </div>
        <div className="sw-quick-roof" role="group" aria-label="屋顶色">
          {frontage ? (Object.keys(townTones) as TownRoofTone[]).map(tone => {
            const [label, color] = townTones[tone]
            return <button type="button" key={tone} aria-label={label} title={label} disabled={quickBuildingLocked}
              aria-pressed={frontage.roofTone === tone} onClick={() => {
                if (tone !== frontage.roofTone && apply(() => store.updateRoomFrontage(selectedRoom.id, townRoofTonePatch(frontage, tone)))) setRoofMode('exterior')
              }}><i style={{ backgroundColor: color }} /></button>
          }) : entries(roofMaterials).map(([material, label]) =>
            <button type="button" key={material} aria-label={label} title={label} disabled={quickBuildingLocked}
              aria-pressed={quickBuilding.roof.material === material} onClick={() => {
                if (material !== quickBuilding.roof.material && apply(() => store.updateBuildingRoof(quickBuilding.id, { material }))) setRoofMode('exterior')
              }}><i style={{ backgroundColor: roofMaterialColors[material] }} /></button>)}
        </div>
      </>}
      {(buildingGroup || movable.some(item => item.kind === 'prop') || !!selectedDecal) &&
        <button type="button" className="sw-button" disabled={selectedLocked} onClick={() => rotateSelection()}>
          <RotateCw size={14} aria-hidden="true" />{selectedDecal ? '旋转 45°' : '旋转 90°'}
        </button>}
      {quickVisibility && <button type="button" className="sw-button" aria-pressed={quickVisibility === 'gm'}
        title={quickVisibility === 'gm' ? '设为公开' : '设为秘密'} disabled={selectedLocked} onClick={toggleQuickVisibility}>
        {quickVisibility === 'gm' ? <LockKeyhole size={14} aria-hidden="true" /> : <LockKeyholeOpen size={14} aria-hidden="true" />}
        {quickVisibility === 'gm' ? '秘密' : '公开'}
      </button>}
      {!selectedRoom && !buildingGroup && (hit || movable.length > 0) &&
        <button type="button" className="sw-button sw-button-danger" disabled={selectedLocked} onClick={deleteSelection}>删除</button>}
    </>
  }

  const editProperties = <button type="button" className="sw-button sw-button-primary" onClick={() => {
    setDrawerPage('selection')
    setDrawerOpen(true)
    if (window.innerWidth <= 960) setLeftOpen(false)
  }}><Settings2 size={14} aria-hidden="true" />编辑属性</button>
  const districtActions = category === 'districts' && !drawingDistrict
  const handleProps = isGM && !spatialEditing && !modal && !editingLocal && !contextMenu && !editingFluid && !editingSightlines
    && tool === 'select' && visibleSelection.length && !selectedLocked ? {
      editor, view, doc, selection: visibleSelection, store, focus: buildingFocus, layout: buildingLayout,
      buildingLocked: groupLocked('rooms') || groupLocked('walls'),
      onCommit: (command: (store: WorldStore) => boolean) => { apply(() => command(store)) },
      onFocus: setFocusedDetail, onPreview: setGesturePreview,
      onRoomPreview: show3D && activeThreePack && !threeError ? setRoomPreview : undefined,
      roomPreview: outlining ? roomPreview : undefined,
    } : undefined
  return <main className="sw-workspace" data-view={preparing && !navigating ? '2d' : viewMode} data-layout={layout} data-clean={cleanView || undefined}
    data-opening={preparing && !navigating ? viewMode : anticipating ? '3d' : undefined}
    data-scene-tone={atmospherePeriod(view.environment, clock.minute) === 'night' ? 'night' : undefined}
    data-left={isGM && leftOpen} data-gm={isGM} data-drawer={drawerOpen && isGM} data-saving={saveStatus.kind === 'saving' || undefined}>
    {isGM && <>
      <MapToolRail category={category} onChoose={chooseCategory} />
      {nav.radial !== null && <MapToolRail radial category={categories[nav.radial]?.id ?? category} onChoose={chooseCategory} />}
      {leftOpen && <aside className="sw-left-panel" aria-label="工具设置">
        <header className="sw-pane-head">
          <strong>{viewsOpen ? '视图' : tab !== 'inspect' ? tabs[tab] : categories.find(item => item.id === category)?.label}</strong>
          {(viewsOpen || tab !== 'inspect') && <button className="sw-button" type="button" onClick={() => { setViewsOpen(false); setTab('inspect') }}>返回工具</button>}
          <button type="button" className="sw-icon-button" aria-label="收起工具设置" onClick={() => toggleToolSettings(false)}>‹</button>
        </header>
        <div className="sw-drawer-body" key={viewsOpen ? 'views' : tab + category} data-tab={tab}>
          {tab === 'inspect' && !viewsOpen && !show2D && !preparing && <SelectField<Tool2D> label="3D 工具" choices={threeTools}
            value={drawing3D ? tool : 'select'} onChange={chooseRailTool} />}
          {!show2D && drawing3D && tool !== 'prop' && <button className="sw-button" type="button"
            onClick={() => chooseRailTool('select')}>结束绘制</button>}
          {practicing && <Suspense fallback={null}>
            <InnGuide doc={doc} view={floorView} onAction={followPractice} onExit={() => setPracticeFloor(null)} />
          </Suspense>}
          {showToolSettings && !drawingDistrict && tool !== 'select' &&
            <div className="sw-tool-settings">{renderDrawingSettings()}</div>}
          {viewsOpen ? renderViews() : renderPanel[tab]()}
        </div>
      </aside>}
    </>}
    <div ref={bindCanvasTouches} className="sw-viewport" aria-label="场景画布"
      onPointerMoveCapture={event => { if (show3D && event.buttons) runtime?.engine.setEditingMotion(true) }}
      onPointerUpCapture={() => runtime?.engine.setEditingMotion(false)}
      onPointerCancelCapture={() => runtime?.engine.setEditingMotion(false)}>
      {!isGM && !floors.length && <div className="sw-canvas-message" role="status">
        <strong>当前没有公开楼层</strong><p>主持人公开楼层后，地图会显示在这里。</p>
      </div>}
      {directOpen && !navigating && <div className="sw-canvas-message" role="status">正在准备 3D 场景…</div>}
      {(show2D || fading === '2d') && <section className="sw-viewport-pane sw-viewport-2d" aria-label={isGM ? '2D 战术编辑' : '2D 玩家视图'}
        onPointerDownCapture={() => nav.setActiveViewport('2d')} onWheelCapture={() => nav.setActiveViewport('2d')}
        onClickCapture={() => nav.setActiveViewport('2d')} onFocusCapture={() => nav.setActiveViewport('2d')}
        data-plan-quality={overlay ? planQuality : planQuality === 'sketch' ? 'sketch' : 'vector'} aria-busy={orthoPlan && !overlay && !threeError}
        data-leaving={fading === '2d' || undefined} inert={!show2D} aria-hidden={!show2D}>
        <canvas onDoubleClick={() => { if (tool === 'select') focusSelection() }}
          key={audience} ref={canvas} className="sw-canvas2d" data-tool={editingSightlines ? 'sightline' : editingFluid ?? canvasTool}
          data-intent={isGM ? workspaceIntent.kind : undefined} aria-label={isGM ? '编辑战术地图' : '玩家战术地图'} onPointerDownCapture={bootDrag}
          onPointerMove={updateDrag} onPointerUpCapture={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag} />
        {orthoPlan && !overlay && <span className="sw-pane-label" role="status">
          {threeError ? '俯视渲染不可用，已显示矢量图。' + threeError : '正在准备真实俯视…'}
        </span>}
        {show2D && !cleanView && <PlanElevationNotice slice={planSlice} onChange={changePlanSlice} onFloorChange={changeFloor} />}
        {show2D && <PlanHandleLayer slice={planSlice} editor={editor}>
          {handleProps && !coveredSelection && <DirectHandles {...handleProps} />}
          {landformProps && <TerrainHandles {...landformProps} />}
          {escarpmentHandles && <Suspense fallback={null}><EscarpmentHandles {...escarpmentHandles} editor={editor} /></Suspense>}
          {spatialHandles && <Suspense fallback={null}><SpatialHandles {...spatialHandles} editor={editor} /></Suspense>}
        </PlanHandleLayer>}
        {show2D && isGM && (secretSelection || stampFootprint) &&
          <div className="sw-canvas-readout" role="status">
            {secretSelection &&
              <span className="sw-secret-room-badge"><LockKeyhole size={14} aria-hidden="true" />所选秘密房间</span>}
            {stampFootprint && pose && <span className="sw-stamp-size">
              <strong>战术占地 {formatSize(stampFootprint.width, stampFootprint.depth, grid, grid.kind === 'none' ? 'm' : 'cell')}</strong>
              <small>外观范围 {formatSize(pose.sizeMm.width, pose.sizeMm.depth, grid, 'm')}</small>
            </span>}
          </div>}
        {viewMode === 'split' && !preparing && <span className="sw-pane-label">{isGM ? '2D 战术编辑' : '2D 玩家视图'}</span>}
      </section>}
      {keepThree && <section className="sw-viewport-pane sw-viewport-3d" aria-label="3D 实时沙盘"
        onPointerDownCapture={() => nav.setActiveViewport('3d')} onWheelCapture={() => nav.setActiveViewport('3d')}
        onClickCapture={() => nav.setActiveViewport('3d')} onFocusCapture={() => nav.setActiveViewport('3d')}
        hidden={!needsThree && !anticipating && fading !== '3d'} data-preparing={preparing || anticipating || (orthoPlan && !overlay)}
        data-projection={orthoPlan ? 'ortho-plan' : orthoPreview ? 'ortho-topdown' : 'perspective'} data-leaving={fading === '3d' || undefined}
        data-overview={navigating || undefined} inert={!show3D || preparing && !navigating} aria-hidden={!show3D || preparing && !navigating}>
        {navigating && <span className="sw-pane-label" role="status">可转动、缩放 · 正在加载细节</span>}
        <div className="sw-three-host" ref={threeHost} inert={orthoPreview} data-sculpt={drawing3D && tool === 'terrain-sculpt' && dragTerrain}
          onDoubleClick={() => { if (!preparing && tool === 'select') focusSelection() }}
          onPointerDownCapture={beginThreeDrag} onPointerMove={updateThreeDrag}
          onPointerUp={event => { updateThreeDrag(event); stopThreeDrag(event, true) }}
          onPointerCancel={event => stopThreeDrag(event)} onLostPointerCapture={event => stopThreeDrag(event)} />
        {showSandTableLabels && <canvas key={JSON.stringify([audience, activeFloor.id])} ref={sandTableLabels}
          className="sw-sand-table-labels" aria-hidden="true" />}
        {show3D && !orthoPreview && !preparing && !threeError && runtime && handleProps && <DirectHandles {...handleProps} runtime={runtime} />}
        {show3D && !orthoPreview && !preparing && !threeError && runtime && landformProps && <TerrainHandles {...landformProps} runtime={runtime} />}
        {show3D && !orthoPreview && !preparing && !threeError && runtime && escarpmentHandles && <Suspense fallback={null}>
        <EscarpmentHandles {...escarpmentHandles} editor={editor} runtime={runtime} />
      </Suspense>}
      {show3D && !orthoPreview && !preparing && !threeError && runtime && spatialHandles && <Suspense fallback={null}>
          <SpatialHandles {...spatialHandles} editor={editor} runtime={runtime} /></Suspense>}
        {viewMode === 'split' && !preparing && <span className="sw-pane-label">3D 实时沙盘</span>}
        {isGM && show3D && blocked3D && <span className="sw-support-reason" role="status">{blocked3D}</span>}
        {threeError ? <div className="sw-canvas-message" role="alert">
          <strong>3D 视图暂时不可用</strong><p>{threeError}</p>
          <button className="sw-button" type="button" onClick={() => setThreeAttempt(attempt => attempt + 1)}>重试 3D</button>
        </div> : null}
      </section>}
    </div>

    <WorkspaceTopBar ref={toolbar} hideHudButtonRef={hideHudButton} layout={layout} viewMode={viewMode}
      audience={audience} preparing={preparing && !navigating} linked={nav.linked} theme={uiTheme} projectName={doc.name}
      drawerOpen={drawerOpen} drawerId={controlsId} menus={menus}
      canUndo={!observingPlan && (pointDraft ? canUndoPoint : store.canUndo())}
      canRedo={!observingPlan && (pointDraft ? pointDraft.canRedo : store.canRedo())}
      onHome={returnHome} onRename={name => apply(() => store.setName(name))} onUndo={undoEdit} onRedo={redoEdit}
      onViewChange={switchView} onViewIntent={anticipateView} onAudienceChange={changeAudience} onLinkedChange={nav.setLinked}
      onExport={() => openExport()} onGenerateMap={() => setModal('generator')} onShortcuts={() => setModal('shortcuts')}
      onLayoutChange={changeLayout} onToggleDrawer={() => {
        setDrawerOpen(!drawerOpen)
        if (window.innerWidth <= 960) setLeftOpen(false)
      }}
      onThemeChange={onChangeUiTheme} onHideHud={() => changeCleanView(true)}
      saveControls={<>
        {saveStatus.kind === 'error' ? saveConflict ? <span className="sw-save-status sw-save-error">保存冲突</span>
          : isGM ? <button type="button" className="sw-save-status sw-save-error" onClick={onRetrySave}>重试保存</button>
            : <span className="sw-save-status sw-save-error">保存失败</span>
          : <span className="sw-save-status" role="status" data-saved={saveStatus.kind === 'saved'}
              title={saveStatus.kind === 'temporary' ? '刷新或关闭页面后会丢失，请先备份工程。' : undefined}>
            {saveStatus.kind === 'saved' ? '已存此浏览器' : saveStatus.kind === 'temporary' ? '仅本页暂存'
              : saveStatus.kind === 'preview' ? <><span className="sw-full-label">示范预览 · </span>编辑后另存</> : '保存中…'}
          </span>}
        {isGM && !saveConflict && <button type="button" className="sw-button sw-backup-button" title="备份工程（含秘密）"
          aria-label="备份工程" onClick={downloadBackup}><Download size={13} aria-hidden="true" /><span>备份</span></button>}
        {isGM && pointDraft && <span className="sw-unsaved" title="当前绘制还未写入工程，完成绘制后才会保存和导出">草稿未完成</span>}
        {isGM && paused && !pointDraft && <button type="button" className="sw-resume-draft" title="返回草稿所在位置并继续绘制" onClick={continueDraft}>
          继续{pausedFloor && floorLabel(pausedFloor.index)}{paused.intent === 'drawDistrict' ? '分区' : railTools.find(entry => entry.tool === paused.tool)?.label}草稿
        </button>}
      </>}
      environment={doc.environment} clockMinute={clock.minute} atmosphere={<>
        <div className="sw-field"><span>2D 地图风格</span>{renderMapStylePresets('快捷 2D 地图风格', true)}</div>
        <div className="sw-field"><span>氛围基调</span>{renderMoodPills('场景氛围基调')}</div>
        {renderLookStyle()}
        <div className="sw-field"><span>时段</span>
          <Segmented label="快捷时段" choices={times} value={clock.minute < 0 || clock.t === 0 ? clock.period : null} onChange={changeTime} />
        </div>
        <div className="sw-field"><span>天气</span>
          <Segmented label="快捷天气" choices={weatherLabels} value={doc.environment.weather} onChange={kind => atmosphere({ weather: kind })} />
        </div>
        <div className="sw-mood-popover-footer">
          <button type="button" className="sw-button" onClick={() => { setOpenMenu(null); openMapProperties() }}>
            更多画面与光影…
          </button>
        </div>
      </>}
      moreTools={<>
        <button type="button" role="menuitem" className="sw-ws-button" onClick={() => openSpatialTool()}>世界建造</button>
        {(['scene', 'extensions'] as const).map(id =>
          <button key={id} type="button" className="sw-ws-button" role="menuitem" onClick={() => openPanel(id)}>{tabs[id]}</button>)}
        <button type="button" role="menuitem" className="sw-ws-button" onClick={openMapProperties}>
          <Settings2 size={15} aria-hidden="true" /> 地图属性与天气
        </button>
        <button type="button" role="menuitem" className="sw-ws-button" onClick={() => setModal('ai')}>
          <Bot size={15} aria-hidden="true" /> AI 地图助手
        </button>
        <button type="button" role="menuitem" className="sw-ws-button" onClick={() => setModal('blueprint')}>
          <FileCode2 size={15} aria-hidden="true" /> 蓝图 JSON
        </button>
        {!saveConflict && <button type="button" role="menuitem" className="sw-ws-button" onClick={downloadBackup}>
          <Download size={15} aria-hidden="true" /> 备份工程（含秘密）
        </button>}
      </>} />
    {cleanView && <button ref={restoreHudButton} type="button" className="sw-icon-button sw-restore-hud"
      aria-label="显示界面" title="显示界面 (H / Esc)" aria-keyshortcuts="H Escape" onClick={() => changeCleanView(false)}>
      <Eye size={19} aria-hidden="true" />
    </button>}

    {isGM && drawerOpen && <aside className="sw-drawer" id={controlsId}
      aria-label={drawerPage === 'map' ? '地图属性' : drawerPage === 'spatial' ? '世界建造' : '对象属性'}>
      <header className="sw-pane-head">
        <strong>{drawerPage === 'map' ? '地图属性' : drawerPage === 'spatial' ? '世界建造' : '对象属性'}</strong>
        {drawerPage !== 'selection' && <button type="button" className="sw-button" onClick={() => setDrawerPage('selection')}>返回选区</button>}
        {visibleSelection.length > 0 && <button type="button" className="sw-button" onClick={focusSelection}>聚焦 {keyLabel(nav.bindings.focus)}</button>}
        <button type="button" className="sw-icon-button" aria-label="收起属性" onClick={() => setDrawerOpen(false)}>›</button>
      </header>
      <div className="sw-drawer-body" key={drawerPage} data-tab="inspect" ref={drawerBody}
        onScroll={event => scrolledBodies.add(event.currentTarget)}>{drawerPage === 'map' ? renderAtmosphere()
        : spatialProps ? <Suspense fallback={<p className="sw-muted">正在打开世界建造…</p>}>
            <SpatialTools {...spatialProps} doc={doc} composition={composition} onComposition={switchComposition}
              onVisit={visitViewpoint} onOpen3D={() => switchView('3d')} roofMode={roofMode}
              onFloor={changeFloor} selectedAreaId={selectedArea?.id}
              engine={show3D && activeThreePack && !threeError ? runtime?.engine : undefined} />
          </Suspense> : <>{renderMapLabelEditor()}{renderInspect()}</>}</div>
    </aside>}

    <ToolContextBar layout={layout} category={category} audience={audience} menus={menus}
      activeDraft={pointDraft ? {
        controls: drawingDistrict ? renderDrawingControls() : undefined,
        pointCount: pointDraft.pointCount, canFinish: pointDraft.canFinish, onUndoPoint: undoEdit,
        onFinish: () => { editor.current?.finishDraft(); focusDrawing() },
        onCancel: () => { editor.current?.cancelDraft(); focusDrawing() },
      } : undefined}
      previewingGeneration={districtEdit.active && districtEdit.preview
        ? <DistrictCutInsertBar draft={districtEdit.active} overlay={districtEdit.preview.overlay}
          added={districtEdit.preview.added} removed={districtEdit.preview.removed}
          canConfirm={districtCanConfirm(districtEdit.active, !!districtEdit.preview.doc)}
          onChange={districtEdit.change} onConfirm={districtEdit.confirm} onCancel={districtEdit.cancel} />
        : modal === 'fill' || modal === 'district' || modal === 'scenery' || modal === 'catalog'
        ? <span role="status">正在预览生成内容</span> : undefined}
      drawingParams={isGM && tool !== 'select' ? {
        controls: drawingDistrict && pointDraft ? undefined : renderDrawingControls(), snapSummary, relations: doc.relations,
        onRelationsChange: patch => apply(() => store.setWorldRelations(patch)),
        snapOptions: <>
          <p className="sw-muted">吸附决定落笔位置。战术格距在下方「格距」设置。</p>
          <label className="sw-field"><span>吸附模式</span>
            <select aria-label="吸附模式" title="按住 Alt 临时绕过吸附，门窗仍须附墙" value={snapMode}
              onChange={event => setSnapMode(event.target.value as SnapMode2D)}>
              <option value="smart">智能吸附</option><option value="grid">网格吸附</option><option value="free">自由绘制</option>
            </select>
          </label>
          {snapMode !== 'free' && <label className="sw-field"><span>网格步长</span>
            <select aria-label="网格吸附" title="编辑步长与战术网格互相独立" value={step}
              onChange={event => setStep(event.currentTarget.value === 'cell' ? 'cell' : Number(event.currentTarget.value))}>
              <option value="cell">随格距</option>
              {snapSteps.map(value => <option key={value} value={value}>{value / 1000} 米</option>)}
            </select>
          </label>}
          <div className="sw-snap-checks">
            {snapMode === 'smart' && <>
              <label className="sw-check"><input type="checkbox" checked={snapToEndpoints} onChange={event => setSnapToEndpoints(event.currentTarget.checked)} />端点</label>
              <label className="sw-check"><input type="checkbox" checked={snapToEdges} onChange={event => setSnapToEdges(event.currentTarget.checked)} />边线</label>
            </>}
            <label className="sw-check"><input type="checkbox" checked={showGuides} onChange={event => setShowGuides(event.currentTarget.checked)} />辅助线</label>
          </div>
        </>,
      } : undefined}
      selectionQuick={districtActions ? { label: '分区填充', actions: <DistrictActions onIntent={districtAction} onInsert={startInsert} /> }
        : isGM && tool === 'select' && visibleSelection.length ? { label: quickLabel, actions: renderSelectionActions(), owners: selectionOwners() }
        : undefined}
      onPromoteSelection={promoteSelection} onOpenSettings={() => toggleToolSettings(true)}
      eyedropperActive={isGM && show2D && eyedropperActive}
      eyedropperLabel={eyedropperHover?.label ?? null}
      onToggleEyedropper={isGM && show2D ? toggleEyedropperMode : undefined}
      emptyHint={category === 'houses' ? '从建筑拼装面板选择房型、街道样板或布景模板' : '点击选择对象 · 拖动画布平移'} />

    {isGM && show2D && eyedropperActive && eyedropperHover && !modal && <div className="sw-eyedropper-cursor-pill"
      role="status" aria-live="polite"
      style={{ left: Math.min(eyedropperHover.clientX + 14, window.innerWidth - 220), top: Math.max(8, eyedropperHover.clientY - 34) }}>
      <span>吸取：{eyedropperHover.label}</span>
    </div>}

    {contextMenu && isGM && !modal && <CanvasContextMenu
      x={contextMenu.clientX}
      y={contextMenu.clientY}
      view={view}
      districts={doc.districts}
      hit={contextMenu.hit}
      hits={contextMenu.hits}
      selectedItems={visibleSelection}
      locked={selectedLocked}
      canCopy={movable.length > 0 || !!selectedRoom}
      canDuplicate={movable.length > 0 || !!selectedRoom}
      canPaste={canPasteClipboard}
      canRotate={buildingGroup || movable.some(item => item.kind === 'prop')}
      canMirror={!!selectedRoom || buildingGroup || movable.length > 0}
      canEyedropper={!!sampleEyedropperTarget(view, hit ?? contextMenu.hit, doc.districts)}
      canReorderZ={hit?.kind === 'prop' || hit?.kind === 'terrainArea'}
      visibilityTarget={movable.length === 1
        ? { visibility: movableEntity(movable[0])?.visibility ?? 'public' }
        : selectedRoom ? { visibility: selectedRoom.visibility }
          : selectedPath ? { visibility: selectedPath.visibility }
            : selectedArea ? { visibility: selectedArea.visibility }
              : null}
      canDelete={!!hit || movable.length > 0}
      showGrid={showGrid}
      canOnionSkin={floors.length > 1 && (!!belowFloor || !!aboveFloor)}
      onionSkinLabel={onionSkinFloor
        ? `洋葱皮：${effectiveOnionSkinMode === 'below' ? '下层' : '上层'} ${floorCodeLabel(onionSkinFloor.index)}`
        : '开启跨层洋葱皮'}
      onSelectHit={nextHit => selectHit(nextHit)}
      onCopy={copyCurrentSelection}
      onDuplicate={() => {
        if (movable.length) duplicate(movable)
        else if (selectedRoom) duplicateRoomById(selectedRoom.id)
      }}
      onPasteHere={() => pasteClipboardAt(contextMenu.worldMm)}
      onRotate={() => rotateSelection()}
      onMirror={mirrorSelection}
      onEyedropper={() => applyEyedropperHit(hit ?? contextMenu.hit)}
      onBringToFront={() => reorderSelectionZ('front')}
      onSendToBack={() => reorderSelectionZ('back')}
      onToggleVisibility={toggleQuickVisibility}
      onDelete={deleteSelection}
      onFitView={() => editor.current?.fitToView()}
      onToggleGrid={() => setShowGrid(value => !value)}
      onCycleOnionSkin={() => setOnionSkinMode(current => nextOnionSkinMode(current, !!belowFloor, !!aboveFloor))}
      onClose={() => setContextMenu(null)} />}

    <ViewportRail viewMode={preparing && show2D ? '2d' : viewMode} activeViewport={nav.activeViewport}
      planQuality={planQuality} onPlanQualityChange={changePlanQuality}
      planSlice={planSlice} onPlanSliceChange={changePlanSlice} onPlanFloorChange={changeFloor}
      audience={audience} drawerOpen={isGM && drawerOpen} roofMode={roofMode} onRoofModeChange={setRoofMode}
      onFit={pane => pane === '2d' ? editor.current?.fitToView() : changeCamera('overview')}
      onReset3D={() => changeCamera(camera)} onZoom={factor => editor.current?.zoomBy(factor)}
      showGrid={showGrid} onGridChange={setShowGrid} planRoofs={planRoofs}
      showClearance={showClearance} clearanceCount={clearance.length} onClearanceChange={setShowClearance}
      animateMap={animateMap} onAnimateMapChange={view.environment.artStyle2D !== 'lineArt'
        && (isGM || effects.hasGrass || effects.hasWater || effects.hasTrees || effects.hasClouds) ? setAnimateMap : undefined}
      showContours={relief === 'contours'} onContoursChange={isGM && view.floor.heightfield
        ? enabled => setRelief(enabled ? 'contours' : 'off') : undefined}
      onionSkinMode={effectiveOnionSkinMode}
      onionSkinLabel={onionSkinFloor ? floorCodeLabel(onionSkinFloor.index) : undefined}
      canOnionSkinBelow={!!belowFloor}
      canOnionSkinAbove={!!aboveFloor}
      onOnionSkinChange={isGM && floors.length > 1 ? setOnionSkinMode : undefined}
      floorCount={floors.length} composition={composition} onCompositionChange={switchComposition}
      viewpoints={scene?.cameraViewpoints ?? []} onVisitViewpoint={id => {
        const next = scene?.cameraViewpoints.find(pose => pose.id === id)
        if (next) visitViewpoint(next, !!next.arrivalFeetMm)
      }}
      sceneExtras={activeThreePack && !threeError && <>
        <select className="sw-ws-story" aria-label="取景" title="取景机位" value={camera}
          onChange={event => changeCamera(event.currentTarget.value as CameraPreset)}>
          {entries(cameraOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {viewMode === '3d' && <button type="button" className="sw-ws-button" aria-pressed={orthoPreview}
          title="正交对照平面取景，按 Esc 恢复透视操作" onClick={() => setTopDown(value => !value)}>
          {orthoPreview ? '返回透视' : '垂直俯视'}
        </button>}
        <RenderQualityPopover variant="rail" profile={renderProfile} onChange={changeRenderProfile} />
      </>}
      extensions3D={activeThreePack && !threeError
        && <ExtensionSlotRender slot="viewport3d" plugins={enabledPlugins} context={slotContext} host={extensionHost} />} />
    <WorkspaceFooter layout={layout} view={floorProjection.view} floors={floors} onFloorChange={changeFloor} menus={menus}
      floorActions={{
        onChangeSpatial: patch => apply(() => store.setFloorSpatial(activeFloor.id, patch)),
        onRename: name => { apply(() => store.renameFloor(activeFloor.id, name)) },
        onUpdateElevation: elevationMm => { apply(() => store.updateFloorElevation(activeFloor.id, elevationMm)) },
        onDelete: () => {
          const remaining = doc.floors.filter(f => f.id !== activeFloor.id).sort((a, b) => a.index - b.index)
          if (apply(() => store.deleteFloor(activeFloor.id)) && remaining[0]) changeFloor(remaining[0].id)
        },
      }}
      onAddFloor={addFloor} mapView={mapView} viewsOpen={leftOpen && viewsOpen} layersOpen={leftOpen && tab === 'layers'}
      onToggleViews={() => {
        setLeftOpen(true)
        setTab('inspect')
        setViewsOpen(!viewsOpen || !leftOpen)
        if (window.innerWidth <= 960) setDrawerOpen(false)
        if (!show2D) switchView('split')
      }}
      onToggleLayers={() => openPanel('layers')} onOpenLinks={atlas ? () => setModal('links') : undefined}
      assembly={editingLayer ? { name: editingLayer.name, onExit: () => { setAssemblyFocus(null); editor.current?.fitToView() } } : undefined}
      labels={{ mode: labelMode, onMode: setLabelMode, onLocate: item => {
        if (isGM) {
          chooseTool('select')
          selectHit({ kind: item.kind === 'terrain' ? 'terrainArea' : item.kind, id: item.id }, 'select')
        }
        if (show2D && editor.current) {
          const zoom = editor.current.getViewport().zoomPxPerM
          if (item.kind === 'room' && zoom < 42) editor.current.zoomBy(42 / zoom)
          editor.current.centerOn(item.positionMm)
        }
        if (show3D) runtime?.engine.centerOn(item.positionMm)
      } }}
      onExpandMap={() => setModal('expand')} onEditGrid={() => setModal('grid')}
      supportCount={isGM && !cleanView ? supportIssues.length : 0}
      hint={districtHints?.hint ?? (show2D ? planHint + ' · 空格拖动平移' : sceneHint)}
      touchHint={districtHints?.touchHint ?? (show2D ? touchHint + ' · 双指缩放' : tool === 'terrain-sculpt' && drawing3D
        ? dragTerrain ? '单指拖刷 · 双指取消笔画并缩放' : '点按雕塑 · 单指平移 · 双指缩放' : sceneHint)} />
    {isGM && canvasTool === 'terrain-sculpt' && <span ref={terrainHint} aria-hidden="true"
      className="sw-terrain-live" data-panel={drawerOpen && tab === 'inspect'} />}

    <FeedbackOverlay
      alert={saveStatus.kind === 'error' ? null : (editError ?? packNotice)}
      onDismissAlert={() => { setEditError(null); setPackNotice(null) }}
    />
    {missingViewPackNotice && <div className="sw-workspace-alert sw-modal-status" role="status">{missingViewPackNotice}</div>}

    {isGM && saveStatus.kind === 'temporary' && !temporaryNoticeDismissed && !packNotice && !editError &&
      <div className="sw-workspace-alert sw-modal-status" role="alert">
        <span>浏览器无法保存到本机。刷新或关闭页面前，请备份工程（含秘密）。</span>
        <button className="sw-button sw-button-primary" type="button" onClick={downloadBackup}>下载当前工程</button>
        <button className="sw-button" type="button" onClick={() => setTemporaryNoticeDismissed(true)}>知道了</button>
      </div>}

    {isGM && saveStatus.kind === 'error' && <div className="sw-workspace-alert sw-error-banner" role="alert">
      <span>{saveConflict ? '保存冲突' : '保存失败'} · {saveStatus.message}</span>
      {editError && <span>{editError}</span>}
      {saveConflict && <div className="sw-actions" role="group" aria-label="保存冲突处理">
        {onSaveCopy && <button type="button" className="sw-button sw-button-primary" disabled={atlas?.busy}
          onClick={() => { if (canLeaveEditor()) onSaveCopy() }}>另存为副本</button>}
        <button type="button" className="sw-button" disabled={atlas?.busy} onClick={downloadBackup}>下载当前工程</button>
        {onExitAfterConflict && <button type="button" className="sw-button" disabled={atlas?.busy} onClick={returnHome}>返回首页</button>}
      </div>}
    </div>}

    <AssetImportDialog
      open={unifiedImport.open}
      defaultRoles={unifiedImport.defaultRoles}
      allowPlaceOption={!unifiedImport.target}
      onConfirmImport={handleConfirmUnifiedImport}
      onClose={() => setUnifiedImport({ open: false })}
    />

    {editingPersonalAsset && <PackSwitchDialog title={`编辑个人素材 · ${editingPersonalAsset.name}`} onClose={() => setEditingPersonalAsset(null)}>
      <PersonalAssetEditBody
        item={editingPersonalAsset}
        onSave={patch => {
          const targetId = editingPersonalAsset.id
          setEditingPersonalAsset(null)
          return libraryAction(async () => {
            await library.updateAsset(targetId, patch)
            await refreshLibrary()
            notifyToast('已更新个人素材用途与标签', { tone: 'info' })
          })
        }}
        onDelete={() => {
          const targetId = editingPersonalAsset.id
          setEditingPersonalAsset(null)
          void libraryAction(async () => {
            await library.deleteAsset(targetId)
            await refreshLibrary()
            notifyToast('已从个人素材库移除', { tone: 'info' })
          })
        }}
        onCancel={() => setEditingPersonalAsset(null)}
      />
    </PackSwitchDialog>}

    {modal && <Suspense fallback={<div className="sw-canvas-message sw-modal-loading" role="status">正在打开…</div>}>
      {modal === 'grid' ? <GridDialog view={floorView} store={store} onClose={() => setModal(null)} />
        : modal === 'asset' && incoming ? <ImportPropDialog {...incoming} grid={grid}
          onClose={() => { setModal(null); setIncoming(null) }}
          onImport={(mm, token) => { setModal(null); setIncoming(null); void importProp(incoming.file, incoming.kind, mm, token) }} />
        : modal === 'expand' ? <ExpandDialog view={floorView} store={store} onClose={() => setModal(null)} />
        : modal === 'underlay' && floorView.floor.underlay ? <UnderlayDialog view={floorView} store={store} onClose={() => setModal(null)} />
        : modal === 'links' && atlas ? <MapLinkDialog atlas={{
          ...atlas,
          onOpenMap: id => { if (canLeaveEditor()) atlas.onOpenMap(id) },
          onFollowLink: id => { if (canLeaveEditor()) atlas.onFollowLink(id) },
        }} view={floorView} doorId={selectedOpening?.kind === 'door' && !findDerivedOpeningRecord(selectedOpening.id) ? selectedOpening.id : undefined}
          store={store} onFocus={bounds => focusMap(bounds)} onShare={openExport}
          assemblyPanel={isGM && atlas.onPreviewMap && atlas.onSaveAssemblyMap && <Suspense fallback={<p role="status">正在打开建筑拼装…</p>}>
            <AssemblyPanel store={store} doc={doc} floorId={activeFloor.id} maps={atlas.maps}
              loadMap={atlas.onPreviewMap} onSaveMap={atlas.onSaveAssemblyMap} busy={atlas.busy} links={atlas.links} loadLinks={atlas.loadLinks}
              onFocus={focus => focusMap(focus.boundsMm, focus)} />
          </Suspense>}
          onClose={() => setModal(null)} />
        : modal === 'shortcuts' ? <StudioShortcutsModal bindings={nav.bindings} onBindings={nav.setBindings}
          preset={controlPreset} onPreset={changeControlPreset} onClose={() => setModal(null)} />
        : modal === 'catalog' ? isGM && <CatalogHouseDialog view={view} store={store} doc={doc} initialCenter={catalogCenter} rotateKey={nav.bindings.rotate}
          engine={show3D && activeThreePack ? runtime?.engine : undefined}
          number={houseNumber} setNumber={setHouseNumber} favorites={starHouses} onFavorites={setHouseAssetCatalogFavorites}
          layerId={activeLayerId} defaultVisibility={defaultVisibility} onClose={() => setModal(null)}
          onPlaced={(houses, expanded, roomId) => {
            const placed = String(Number(houseNumber))
            recordAssetCatalogUse(houseAssetCatalogId(placed))
            if (houseContinuous) {
              markPlacement()
              setRoofMode('exterior')
              if (roomId) selectNew('room', roomId)
            } else finishScenery(houses, expanded, roomId)
          }}
          snap={point => sceneCorner({ x: Math.round(point.x), y: Math.round(point.y) }, false)} />
        : modal === 'district' ? isGM && <DistrictDialog view={view} store={store} doc={doc} links={atlas?.links ?? []}
          initialPatternMode={patternMode}
          areaId={selectedArea?.kind === 'ground' ? selectedArea.id : undefined}
          roadId={selectedPath?.kind === 'road' ? selectedPath.id : undefined}
          onClose={() => setModal(null)} onApply={(area, village) => {
            finishScenery(village, true)
            selectNew('terrainArea', area.id)
          }} onInspect={(kind, id) => {
            const room = view.rooms.find(r => r.id === id)
            const point = view.props.find(p => p.id === id)?.positionMm
            if (room || point) {
              const b = room ? districtBounds(room.polygonMm) : { x: point!.x, y: point!.y, width: 0, height: 0 }
              focusMap({ x: b.x - 4500, y: b.y - 4500, width: b.width + 9000, height: b.height + 9000 })
              selectNew(kind, id)
              setDrawerOpen(true)
            }
          }} />
        : modal === 'scenery' ? isGM && scenerySource && <SceneryDialog key={scenerySource.id} view={view} store={store} doc={doc}
          engine={show3D && activeThreePack ? runtime?.engine : undefined}
          source={scenerySource} onClose={() => setModal(null)} onPlaced={finishScenery} />
        : modal === 'fill' ? isGM && <PropFillDialog view={view} store={store} doc={doc} selection={visibleSelection} previous={lastFill}
          engine={show3D && activeThreePack ? runtime?.engine : undefined}
          initialTargetId={fillTargetId ?? scenerySource?.id ?? selectedRoom?.id ?? selectedProp?.roomId}
          stamps={tool === 'prop-scatter' ? scatterStamps : tool === 'prop' && !tokenStamp && !furniture ? [stamp] : undefined}
          onClose={() => {
            setModal(null)
            setFillTargetId(undefined)
            if (workspaceIntent.kind === 'fill') setWorkspaceIntent({ kind: 'select' })
          }} onPlaced={(settings, target) => {
            setFillTargetId(undefined)
            setLastFill(settings)
            finishScenery(false, false)
            selectHit({ kind: target.kind === 'road' ? 'path' : target.kind === 'room' ? 'room' : 'terrainArea', id: target.id })
          }} />
        : modal === 'generator' ? <StudioGeneratorModal packId={doc.packId} onClose={() => setModal(null)} onApply={replaceScene} />
        : modal === 'ai' ? <StudioAiModal store={store} activeFloorId={activeFloor.id} onClose={() => setModal(null)} onUndo={() => store.undo()} />
        : modal === 'pack-switch' && pendingPackSwitch ? (() => {
          const allSync = packSwitchOptions.syncProps && packSwitchOptions.syncBuildings && packSwitchOptions.syncSurfaces
          const noneSync = !packSwitchOptions.syncProps && !packSwitchOptions.syncBuildings && !packSwitchOptions.syncSurfaces
          const nextDefaultWeathering = defaultWeatheringForPack(pendingPackSwitch)
          const weatheringChanges = noneSync && doc.environment.weathering === undefined
            && nextDefaultWeathering !== defaultWeatheringForPack(doc.packId)
          const closePackSwitch = () => { setModal(null); setPendingPackSwitch(null) }
          return <PackSwitchDialog title={`切换地图主题为「${packLabel(pendingPackSwitch)}」`} onClose={closePackSwitch}>
            <div className="sw-pack-switch-body">
              <p className="sw-muted">当前地图已有内容，请选择如何处理现有物品、建筑与地表（支持一步撤销/重做，棋子与自定义素材会保持原样）：</p>
              <div className="sw-pack-switch-presets" role="group" aria-label="切换模式">
                <button type="button" className={allSync ? 'sw-button sw-button-primary' : 'sw-button'} aria-pressed={allSync}
                  onClick={() => setPackSwitchOptions({ syncProps: true, syncBuildings: true, syncSurfaces: true })}>整图同步替换</button>
                <button type="button" className={noneSync ? 'sw-button sw-button-primary' : 'sw-button'} aria-pressed={noneSync}
                  onClick={() => setPackSwitchOptions({ syncProps: false, syncBuildings: false, syncSurfaces: false })}>仅换环境，保留现有物品与建筑</button>
              </div>
              <details className="sw-pack-switch-details" open={!allSync && !noneSync}>
                <summary>按类别细项调整</summary>
                <label className="sw-check"><input type="checkbox" checked={packSwitchOptions.syncProps}
                  onChange={e => setPackSwitchOptions(o => ({ ...o, syncProps: e.currentTarget.checked }))} /> 同步替换场景物品</label>
                <label className="sw-check"><input type="checkbox" checked={packSwitchOptions.syncBuildings}
                  onChange={e => setPackSwitchOptions(o => ({ ...o, syncBuildings: e.currentTarget.checked }))} /> 同步替换建筑与墙体</label>
                <label className="sw-check"><input type="checkbox" checked={packSwitchOptions.syncSurfaces}
                  onChange={e => setPackSwitchOptions(o => ({ ...o, syncSurfaces: e.currentTarget.checked }))} /> 同步替换地表与路桥</label>
              </details>
              {weatheringChanges && <p className="sw-muted">提示：当前未手动指定旧化档位，默认场景旧化将随新环境切换为「{WEATHERING_LABELS[nextDefaultWeathering]}」。</p>}
              <div className="sw-actions sw-pack-switch-actions">
                <button type="button" className="sw-button" onClick={closePackSwitch}>取消</button>
                <button type="button" className="sw-button sw-button-primary" onClick={() => {
                  const target = pendingPackSwitch
                  const opts = { ...packSwitchOptions }
                  closePackSwitch()
                  if (apply(() => store.switchPack(target, opts)) === false) setEditError('存在锁定图层实体，已取消本次主题切换。')
                }}>确认切换</button>
              </div>
            </div>
          </PackSwitchDialog>
        })()
        : modal === 'blueprint' ? <StudioBlueprintModal open doc={doc} onClose={() => setModal(null)} onApplyBlueprint={applyBlueprint} />
        : <StudioExportModal open doc={doc} extensionHost={extensionHost} activeFloorId={activeFloor.id} defaultAudience={audience} {...exportScope}
        initialCutaway={roofChoice === 'cutaway'} initialWorld={composition === 'world'} initialRoofMode={roofMode}
        planSliceConfig={planSlice ? planConfig : undefined} planSpaceId={buildSpaceId}
        capture3DReady={show3D && !!activeThreePack && !threeError}
        defaultImageEngine={viewMode === '3d' || isOrthoPlanQuality(planQuality) ? 'ortho' : 'vector'}
        onExportFloor={isGM && atlas?.onExportScope ? () => {
          setModal(null)
          atlas.onExportScope!({ kind: 'floor', mapId: doc.id, floorId: activeFloor.id })
        } : undefined}
      onClose={() => setModal(null)} onCapture3DPng={capturePng} onExportGlb={(exportView, scene, wholeWorld, compact) =>
        exportGlb(exportView, surfaceMode, extensionHost, scene, wholeWorld, compact)} />}
    </Suspense>}
  </main>
}
