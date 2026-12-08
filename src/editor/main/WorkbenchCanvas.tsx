import type { ComponentProps, Dispatch, ReactNode, Ref, SetStateAction } from 'react'
import type { EditableProject } from '../../application/workspace/project'
import { runtime } from '../../platform/browser/runtime'
import { attachmentLocalPoint } from '../../shared/attachments/contact'
import { bindPropTopSnap, propTopSnap } from '../../shared/attachments/prop-top-snap'
import { roomMoveParts } from '../../shared/commands/building'
import type { SceneCommand } from '../../shared/commands/commands'
import { effectiveEditLocked } from '../../shared/commands/layers'
import { copiedMapId } from '../../shared/floors/copy-map'
import { mapBasisFloors, mapDepartures, mapEndpointAt, mapEndpointPosition, mapGrid, owningMapPlace, type MapEndpoint } from '../../shared/floors/map-layout'
import { furnitureRoom } from '../../shared/geometry/furniture-room'
import { pathPolygon, roomPoints, terrainPoints } from '../../shared/geometry/geometry'
import type { CompositionCommand } from '../../shared/model/appearance'
import { defaultBuildingWallHeight, defaultOpeningHeight } from '../../shared/model/building-height'
import { wideDoorPresentation } from '../../shared/model/door-presentation'
import type { BoundsMm, Floor, PointMm, SceneDocument, SurfaceRef } from '../../shared/model/scene'
import { prepareBridgeDrag } from '../../shared/path-assembly/bridge-links'
import { preparePipeDeviceDrag } from '../../shared/path-assembly/commands'
import { pipePortLabels, type PipePort } from '../../shared/path-assembly/pipe-geometry'
import type { SceneTemplateEntry, SceneTemplatePlacement } from '../../shared/scene-templates/content'
import { sceneTemplatePlacementSketch, type SceneTemplateSketch } from '../../shared/scene-templates/preview'
import { riverGuideFromCorners, TERRAIN_RIVER_GUIDE, type TerrainGuide } from '../../shared/terrain-generation/terrain-guide'
import { SIGHT_OCCLUDER_POINT_LIMIT } from '../../shared/validation/primitives'
import type { default as AssetCanvas, CanvasSelectionDragStart } from '../native-canvas/AssetCanvas'
import { formatDistanceMm, rectangleFromPoints, rectanglePoints, type BuildingSketch, type CanvasWorldTool } from '../native-canvas/building-session'
import { NumberInput } from '../native-canvas/controls'
import type { MapCanvasTools } from '../native-canvas/MapCanvasOverlay'
import type { RoadDrawingSettings, RoadStrokeSettings } from '../native-canvas/road-sketch'
import { extensionBoundary, extensionDepth, extensionWallAt, type RoomExtensionDraft } from '../native-canvas/room-extension'
import { selectionActionReason } from '../native-canvas/selection-actions'
import type { SelectionSession } from '../native-canvas/selection-session'
import type { FinishRoom } from './BuildingPanel'
import { createEntityLabeler } from './entity-label'
import MapWorkshop, { type MapRouteIntent } from './MapWorkshop'
import ObliquePreview from './ObliquePreview'
import { openingAtPoint } from './opening-placement'
import type { OpeningTool } from './OpeningPlacementPanel'
import type { OutdoorSketch } from './OutdoorToolsPanel'
import { newId } from './runtime'
import type { WorkspaceDraft } from './session-guard'
import { sampleTerrainElevation, stepTerrainElevation, type TerrainElevationToolState } from './terrain-elevation-tools'
import type { TerrainSculptToolState } from './terrain-sculpt-tools'
import type { TerrainGuideTool } from './TerrainGenerationPanel'
import type { useAutomaticRoad } from './useAutomaticRoad'
import type { GenerationTask, InspectorMode } from './workbench-derived'
import { nativeWorkspace as compositionWorkspace } from './workspace-session'

type Audience = 'gm' | 'player'
type Setter<T> = Dispatch<SetStateAction<T>>
type AutomaticRoad = ReturnType<typeof useAutomaticRoad>
type DrawingToolState<T> = { document: SceneDocument; checkpoint: number; ids: string[]; state: T }
type CanvasPreview = (commands: SceneCommand[], description: string) => void
type BuildingPreview = (commands: SceneCommand[], description: string, source: RoomExtensionDraft | 'openingTool' | 'buildingInspector') => void
type OutdoorPreview = (commands: SceneCommand[], description: string, id?: string, form?: 'outdoorForm' | 'outdoorInspector', supportConflict?: boolean) => void

export type BuildingCanvasSketch = BuildingSketch | RoomExtensionDraft
export type ElevationSession = DrawingToolState<TerrainElevationToolState>
export type SculptSession = DrawingToolState<TerrainSculptToolState> & { operationId: string }
export type GenerationPick = { first?: PointMm; cursor?: PointMm }
export type TerrainGuidePick = { mode: TerrainGuideTool; points: PointMm[]; cursor: PointMm | null }
export type SightSketch = { id: string; points: PointMm[]; cursor: PointMm | null }
export type PipePortTool = { id: string; port: PipePort }
export type ScatterClearing = { id: string; reason: 'manual' | 'entrance'; points: PointMm[]; cursor: PointMm | null }
export type SightView = { sceneId: string; floorId: string; origin: PointMm | null }
export type TemplatePlacement = {
  entry: SceneTemplateEntry; sketch: SceneTemplateSketch; placement: SceneTemplatePlacement
  repeat: boolean; follow: boolean; checkpoint: number
}

type CanvasWorldToolsOptions = {
  project: EditableProject | null
  completeProject: EditableProject | null
  audience: Audience
  busy: boolean
  editingBlocked: boolean
  catalogDetailOpen: boolean
  sidebar: string
  detailMode: InspectorMode
  visualTab: string
  currentLayerId: string
  scopedHiddenIds: ReadonlySet<string>
  canFinishCanvas: (completing: readonly WorkspaceDraft[]) => boolean
  preview: CanvasPreview
  previewBuilding: BuildingPreview
  previewOutdoor: OutdoorPreview
  setMessage: (message: string | null) => void
  building: {
    sketch: BuildingCanvasSketch | null; extension: RoomExtensionDraft | null; setSketch: Setter<BuildingCanvasSketch | null>; finishBuilding: FinishRoom | null
    openingTool: OpeningTool | null; setOpeningTool: Setter<OpeningTool | null>
  }
  outdoor: {
    outdoorSketch: OutdoorSketch | null; setOutdoorSketch: Setter<OutdoorSketch | null>; finishOutdoor: (() => void) | null
    automaticRoad: AutomaticRoad; roadSettings: RoadDrawingSettings | null; roadStrokeSettings: RoadStrokeSettings | null
    elevationSession: ElevationSession | null; setElevationSession: Setter<ElevationSession | null>; elevationFresh: boolean; cancelElevation: () => void
    sculptSession: SculptSession | null; setSculptSession: Setter<SculptSession | null>; sculptFresh: boolean; cancelSculpt: () => void; finishSculpt: (() => void) | null
    scatterClearing: ScatterClearing | null; setScatterClearing: Setter<ScatterClearing | null>
  }
  generation: {
    generationSize: BoundsMm | undefined; generationPick: GenerationPick | null; terrainGuidePick: TerrainGuidePick | undefined
    setGenerationPick: Setter<GenerationPick | null>; setGenerationBounds: Setter<BoundsMm | null>; setGenerationDialogOpen: Setter<boolean>
    setTerrainGuidePick: Setter<TerrainGuidePick | undefined>; setTerrainGuide: Setter<TerrainGuide | undefined>
    terrainEditScopeTool?: CanvasWorldTool | null
  }
  template: {
    templatePlacement: TemplatePlacement | null; setTemplatePlacement: Setter<TemplatePlacement | null>
    cancelTemplatePlacement: () => void
    previewSceneTemplate: (entry: SceneTemplateEntry, placement: SceneTemplatePlacement, signal: AbortSignal) => Promise<unknown>
  }
  visual: {
    lightCanvasTool: CanvasWorldTool | null
    sightSketch: SightSketch | null; setSightSketch: Setter<SightSketch | null>
    activeSight: SightView | null; setSightView: Setter<SightView | null>
    pipePortTool: PipePortTool | null; setPipePortTool: Setter<PipePortTool | null>
  }
}

export function createCanvasWorldTools({
  project, completeProject, audience, busy, editingBlocked, catalogDetailOpen, sidebar, detailMode, visualTab,
  currentLayerId, scopedHiddenIds, canFinishCanvas, preview, previewBuilding, previewOutdoor, setMessage,
  building: { sketch, extension, setSketch, finishBuilding, openingTool, setOpeningTool },
  outdoor: { outdoorSketch, setOutdoorSketch, finishOutdoor, automaticRoad, roadSettings, roadStrokeSettings,
    elevationSession, setElevationSession, elevationFresh, cancelElevation, sculptSession, setSculptSession, sculptFresh, cancelSculpt, finishSculpt,
    scatterClearing, setScatterClearing },
  generation: { generationSize, generationPick, terrainGuidePick, setGenerationPick, setGenerationBounds, setGenerationDialogOpen,
    setTerrainGuidePick, setTerrainGuide, terrainEditScopeTool },
  template: { templatePlacement, setTemplatePlacement, cancelTemplatePlacement, previewSceneTemplate },
  visual: { lightCanvasTool, sightSketch, setSightSketch, activeSight, setSightView, pipePortTool, setPipePortTool },
}: CanvasWorldToolsOptions) {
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
  const canvasWorldTool = terrainGuideTool ?? generationScopeTool ?? extensionTool ?? templateWorldTool ?? sculptWorldTool ?? elevationWorldTool ?? openingWorldTool ?? lightPlacementTool ?? terrainEditScopeTool ?? sightWorldTool ?? pipePortWorldTool ?? clearingTool ?? sightViewTool ?? (automaticRoad && audience === 'gm' ? automaticRoad.pending ? null : automaticRoad.canvas : outdoorSketch && audience === 'gm' ? {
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
  return { canvasWorldTool, updateExtension, previewExtension, templateSketch, rotateTemplate, finishSightSketch, finishScatterClearing, generationScopeTool, terrainGuideTool }
}

export function createSelectionDrag({
  active, project, completeProject, audience, editDisabled, guard, setMessage, previewBuilding, previewOutdoor, preview,
  furnitureMove, batchAction, scopedHiddenIds, renderHiddenLayers,
}: {
  active: boolean
  project: EditableProject | null
  completeProject: EditableProject | null
  audience: Audience
  editDisabled: boolean
  guard: () => boolean
  setMessage: (message: string) => void
  previewBuilding: BuildingPreview
  previewOutdoor: OutdoorPreview
  preview: CanvasPreview
  furnitureMove: (command: Extract<SceneCommand, { type: 'updateProp' | 'transformPrefab' }>) => SceneCommand
  batchAction: (kind: 'move', values: { dx: number; dy: number }, ids: string[], checkpoint: number) => void
  scopedHiddenIds: ReadonlySet<string>
  renderHiddenLayers: ReadonlySet<string>
}): CanvasSelectionDragStart {
  return ids => {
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
  }
}

export type MapPick = ({ kind: 'link'; route: MapRouteIntent } | { kind: 'align' }) & {
  checkpoint: number; fromFloorId: string; targetFloorId: string; from?: MapEndpoint
}
export type MapReturn = { sceneId: string; floorId: string; point: PointMm }
export type MapUnderlay = { sceneId: string; floorId: string; referenceId: string }
export type FloorFocus = { floorId: string; sceneId: string; positionMm: PointMm; sequence: number; scope?: BoundsMm }

type MapNavigationOptions = {
  completeProject: EditableProject | null
  renderProject: EditableProject | null
  activeFloorId: string
  audience: Audience
  editDisabled: boolean
  canvasWorldTool: CanvasWorldTool | null
  pointHitTest: ComponentProps<typeof AssetCanvas>['pointHitTest']
  selectionOptions: NonNullable<ComponentProps<typeof AssetCanvas>['selectionOptions']>
  scopedHiddenIds: ReadonlySet<string>
  selectionSession: SelectionSession
  guard: () => boolean
  action: (run: () => Promise<void>, failureSource?: string, progressMessage?: string) => Promise<void>
  focusMapFloor: (floorId: string) => void
  setFloorFocus: Setter<FloorFocus | undefined>
  closeViewOptions: () => void
  enterCanvas: () => void
  setMessage: (message: string) => void
  showEditResult: (changed: boolean, description: string) => void
  mapPick: MapPick | null
  setMapPick: Setter<MapPick | null>
  mapReturn: MapReturn[]
  setMapReturn: Setter<MapReturn[]>
  mapUnderlay: MapUnderlay | undefined
  setMapUnderlay: Setter<MapUnderlay | undefined>
  showMapEntries: boolean
  setShowMapEntries: Setter<boolean>
}

export function createMapNavigation({
  completeProject, renderProject, activeFloorId, audience, editDisabled, canvasWorldTool, pointHitTest, selectionOptions,
  scopedHiddenIds, selectionSession, guard, action, focusMapFloor, setFloorFocus, closeViewOptions, enterCanvas, setMessage,
  showEditResult, mapPick, setMapPick, mapReturn, setMapReturn, mapUnderlay, setMapUnderlay, showMapEntries, setShowMapEntries,
}: MapNavigationOptions) {
  const changeFloor = (floorId: string) => {
    const scene = compositionWorkspace.getDocument()
    if (!scene?.floors[floorId] || mapBasisFloors(scene).has(floorId) || floorId === activeFloorId || !guard()) return false
    focusMapFloor(floorId)
    setMessage(`当前楼层：${scene.floors[floorId].name}。编辑、预览和PNG使用此层。`)
    return true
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
  const mapWorkshop = mapScene?.mapMode === 'scene' && <MapWorkshop key={mapScene.sceneId} scene={mapScene} floorId={activeFloorId}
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
    }}/>
  return { changeFloor, navigateEntrance, mapWorldTool, mapCanvasTools, activeMapPick, mapPickHint, cancelMapPick, mapWorkshop }
}

export function CanvasToolHints({
  audience, busy, editingBlocked, activeMapPick, mapPickHint, cancelMapPick,
  preparingTask, onCancelPreparingGeneration, canvasPreviewActions, inspect, chooseGeneration, setDetailMode,
  generationPick, generationScopeTool, terrainGuidePick, terrainGuideTool, layerNotice,
  extension, sketch, setSketch, finishBuilding, automaticRoad, displayUnit,
  outdoorSketch, setOutdoorSketch, finishOutdoor, sightSketch, setSightSketch, finishSightSketch,
  openingTool, scatterClearing, setScatterClearing, finishScatterClearing,
}: Pick<ReturnType<typeof createMapNavigation>, 'activeMapPick' | 'mapPickHint' | 'cancelMapPick'> & {
  audience: Audience
  busy: boolean
  editingBlocked: boolean
  preparingTask: { label: string } | undefined
  onCancelPreparingGeneration: () => void
  canvasPreviewActions: { adopt: () => Promise<unknown>; discard: (reset?: boolean) => void; task: GenerationTask } | null
  inspect: (mode: 'review' | 'selection') => void
  chooseGeneration: (task: GenerationTask) => void
  setDetailMode: (mode: 'selection') => void
  generationPick: GenerationPick | null
  generationScopeTool: CanvasWorldTool | null
  terrainGuidePick: TerrainGuidePick | undefined
  terrainGuideTool: CanvasWorldTool | null
  layerNotice: ReactNode
  extension: RoomExtensionDraft | null
  sketch: BuildingCanvasSketch | null
  setSketch: Setter<BuildingCanvasSketch | null>
  finishBuilding: FinishRoom | null
  automaticRoad: AutomaticRoad
  displayUnit: SceneDocument['units']['display'] | undefined
  outdoorSketch: OutdoorSketch | null
  setOutdoorSketch: Setter<OutdoorSketch | null>
  finishOutdoor: (() => void) | null
  sightSketch: SightSketch | null
  setSightSketch: Setter<SightSketch | null>
  finishSightSketch: () => void
  openingTool: OpeningTool | null
  scatterClearing: ScatterClearing | null
  setScatterClearing: Setter<ScatterClearing | null>
  finishScatterClearing: () => void
}) {
  return <>
    {activeMapPick && audience === 'gm' && <div className="workspace-canvas-hint" role="status">
      <span>{mapPickHint}</span>
      <button type="button" className="secondary" onClick={cancelMapPick}>{activeMapPick.kind === 'align' ? '取消对齐' : '取消连接'}</button>
    </div>}
    {preparingTask && <div className="workspace-generation-bar" role="group" aria-label="画布生成进度">
      <span role="status" aria-label={`${preparingTask.label}候选状态`}>正在准备{preparingTask.label}…</span>
      <button className="secondary" type="button" onClick={onCancelPreparingGeneration}>取消{preparingTask.label}预览</button>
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
    {layerNotice}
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
      <span role="status">{automaticRoad.problem ?? automaticRoad.label}{automaticRoad.lengthMm !== undefined && !automaticRoad.problem && displayUnit && ` · ${formatDistanceMm(automaticRoad.lengthMm, displayUnit)}${automaticRoad.steps ? ` · ${automaticRoad.steps} 级台阶` : ''}`}</span>
      {automaticRoad.canEditLanding && (automaticRoad.landing && displayUnit ? <fieldset className="workspace-form-pair" disabled={busy || editingBlocked}>
        <NumberInput label="平台长度" value={automaticRoad.landing.lengthMm} displayUnit={displayUnit} onCommit={lengthMm => automaticRoad.updateLanding({ lengthMm })}/>
        <NumberInput label="平台高程" value={automaticRoad.landing.elevationMm} displayUnit={displayUnit} onCommit={elevationMm => automaticRoad.updateLanding({ elevationMm })}/>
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
  </>
}

export function CanvasViewBar({
  viewFloors, activeFloorId, editDisabled, mapPickActive, changeFloor, audience, onGm, onPlayer, oblique,
  exitInspectionModes, hasProject, viewOptions, viewBoundsLabel, atmosphereBypass, atmosphereDisabled, setAtmosphereBypass,
  groundView, setGroundView, sightActive, sightDisabled, onToggleSight, mapWorkshop,
}: {
  viewFloors: Floor[]
  activeFloorId: string
  editDisabled: boolean
  mapPickActive: boolean
  changeFloor: (id: string) => boolean
  audience: Audience
  onGm: () => void
  onPlayer: () => void
  oblique: ComponentProps<typeof ObliquePreview> | null
  exitInspectionModes: { label: string; exit: string; run: () => void }[]
  hasProject: boolean
  viewOptions: Ref<HTMLDetailsElement>
  viewBoundsLabel: string
  atmosphereBypass: boolean
  atmosphereDisabled: boolean
  setAtmosphereBypass: Setter<boolean>
  groundView: boolean
  setGroundView: Setter<boolean>
  sightActive: boolean
  sightDisabled: boolean
  onToggleSight: () => void
  mapWorkshop: ReactNode
}) {
  return <div className="asset-view-bar" style={{ display: 'flex', flexWrap: 'nowrap', position: 'relative', gap: 6 }}>
    {viewFloors.length > 1 ? <div className="workspace-floor-switch">
      <select aria-label="当前楼层" value={activeFloorId} disabled={editDisabled || mapPickActive} onChange={event => changeFloor(event.target.value)}>
        {viewFloors.map(floor => <option key={floor.id} value={floor.id}>{floor.name}</option>)}
      </select>
    </div> : viewFloors.length === 1 && <span title={viewFloors[0].name} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{viewFloors[0].name}</span>}
    <div role="group" aria-label="预览受众" className="asset-audience" style={{ flex: 'none' }}>
      <button disabled={editDisabled} aria-pressed={audience === 'gm'} onClick={onGm}>主持人</button>
      <button disabled={editDisabled} aria-pressed={audience === 'player'} onClick={onPlayer}>玩家</button>
    </div>
    {oblique && <div className="asset-view-actions" role="group" aria-label="3D 斜俯视" title="3D 斜俯视" style={{ flex: 'none' }}>
      <ObliquePreview {...oblique}/>
    </div>}
    {exitInspectionModes.length > 0 && <div className="asset-view-actions" role="group" aria-label="退出当前查看模式" style={{ overflowX: 'auto', flexWrap: 'nowrap', gap: 4 }}>
      {exitInspectionModes.map(mode => <button key={mode.label} type="button" className="secondary" aria-label={mode.exit} title={mode.exit} onClick={mode.run}
        style={{ borderRadius: 999, flex: 'none', paddingInline: 5 }}>{mode.label} ×</button>)}
    </div>}
    {hasProject && <details ref={viewOptions} className="workspace-view-more" style={{ position: 'static', marginInlineStart: 'auto' }} onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !event.currentTarget.open
        || (event.target as HTMLElement).closest('.map-workshop')?.querySelector('[aria-expanded="true"]')) return
      event.preventDefault(); event.stopPropagation()
      event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus()
    }}>
      <summary>视图选项</summary>
      <section aria-label="视图选项" style={{ width: 'min(212px, calc(100% - 8px))', minWidth: 0 }}>
        <span>{viewBoundsLabel}</span>
        {audience === 'gm' && <>
          <button type="button" className="secondary" disabled={atmosphereDisabled} aria-pressed={atmosphereBypass}
            title="仅在主持人预览中关闭调色、点光、薄雾和滤镜。" onClick={() => setAtmosphereBypass(value => !value)}>原色对比</button>
          <button type="button" className="secondary" disabled={editDisabled} aria-pressed={groundView} onClick={() => setGroundView(value => !value)}>地面查看</button>
          <button type="button" className="secondary" disabled={sightDisabled} aria-pressed={sightActive} onClick={onToggleSight}>临时视野</button>
          {mapWorkshop}
        </>}
      </section>
    </details>}
  </div>
}
