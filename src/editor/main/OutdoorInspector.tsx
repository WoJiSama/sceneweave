import TerrainFacadePanel from './TerrainFacadePanel'
import StaircaseTools from './StaircaseTools'
import StaircaseFields from './StaircaseFields'
import { defaultStaircase } from '../../shared/stairs/contracts'
import { runtime } from './runtime'
import { useMemo, useState, type ComponentProps } from 'react'
import { Mountain, Trash2 } from 'lucide-react'
import type { SceneCommand } from '../../shared/commands/commands'
import { canonicalTerrainEdge, reconcileTerrainBoundary } from '../../shared/commands/outdoor'
import { defaultShorelineStyle, terrainShorelineCommands } from '../../shared/commands/terrain-shoreline'
import type { PointMm, SceneDocument } from '../../shared/model/scene'
import { partitionDecorationIds } from '../../shared/geometry/partitions'
import type { RouteWidthSection } from '../../shared/geometry/route-width'
import { createAutomaticRoadPlanner, AUTOMATIC_ROAD_VERSION } from '../../shared/geometry/automatic-road'
import { MaterialSelect, outdoorPoints, parseSurface, pointText, SurfaceMultiSelect, SurfaceSelect, surfaceValue } from './OutdoorToolsPanel'
import { outdoorInspectorStyle as styleFor } from './outdoor-inspector-style'
import ConnectionRouteFields, { newConnectionRouteDraft, readConnectionRoute } from './ConnectionRouteFields'
import type { VisualBoundaryEditor } from './VisualPanel'
import { createEntityLabeler } from './entity-label'
import PathAssemblyPanel from './PathAssemblyPanel'
import { bridgeConversionReason } from '../../shared/path-assembly/bridge-conversion'
import PathLocalWidthFields, { readPathWidthSections } from './PathLocalWidthFields'
import { NumberInput } from '../native-canvas/controls'
import OutdoorCoordinates from './OutdoorCoordinates'
import { effectiveEditLocked, effectiveLayerLocked } from '../../shared/commands/layers'
import EntityLockNotice from './EntityLockNotice'
import TerrainCliffStylePanel from './TerrainCliffStylePanel'
import NaturalTerrainEdgePanel from './NaturalTerrainEdgePanel'
import TerrainContourEditor from './TerrainContourEditor'
import TerrainEdgeFinishPanel from './TerrainEdgeFinishPanel'
import CarvedMountainTools from './CarvedMountainTools'
import TerrainInlayTools from './TerrainInlayTools'
import { WaterSurfaceTools } from './OceanTools'
import ShorelineSegmentPicker from './ShorelineSegmentPicker'
import { outdoorEntityKind } from './outdoor-entity-kind'
import { captureExecutionBudget, taskBudgetProfile } from '../../shared/budget/task-budget'

export default function OutdoorInspector({ scene, id, disabled, onPreview, onVisualPreview, onSelect, onBoundaryEditor, onFocusCanvas, contour, onOpenLayers, onFocusPartition, onSelectPartition, onExportPartition, onPreviewPartition, onDrawScatterExclusion, onEditAutomaticRoad }: {
  scene: SceneDocument; id: string; disabled: boolean; onPreview: (commands: SceneCommand[], description: string) => void
  onVisualPreview?: (commands: SceneCommand[], description: string) => void; onSelect: (id: string) => void
  onBoundaryEditor?: (editor: VisualBoundaryEditor | null) => void; onFocusCanvas?: (points: PointMm[]) => void; onOpenLayers?: () => void
  contour?: Omit<ComponentProps<typeof TerrainContourEditor>, 'scene' | 'areaId'> & { resetKey: number }
  onFocusPartition?: (id: string) => void; onSelectPartition?: (ids: string[]) => void; onExportPartition?: (id: string, audience: 'gm' | 'player') => void
  onPreviewPartition?: (id: string) => void
  onDrawScatterExclusion?: (id: string, reason: 'manual' | 'entrance') => void
  onEditAutomaticRoad?: (path: import('../../shared/model/scene').Path) => void
}) {
  const kind = outdoorEntityKind(scene, id), area = scene.terrainAreas[id], edge = scene.terrainEdges[id], connection = scene.terrainConnections[id], path = scene.paths[id], scatter = scene.scatterGroups[id], region = scene.regions[id]
  const entity = area ?? edge ?? connection ?? path ?? scatter ?? region
  const [roadStairs, setRoadStairs] = useState(() => path?.staircase ?? (path?.roadSurface
    ? { ...defaultStaircase(), preset: 'carved-rock' as const, material: 'earth' as const } : defaultStaircase()))
  const partition = region?.kind === 'partition' ? region : undefined
  const name = useMemo(() => createEntityLabeler(scene), [scene])
  const partitionIds = useMemo(() => partition ? partitionDecorationIds(scene, partition) : [], [partition, scene])
  const [partitionName, setPartitionName] = useState(partition?.name ?? '')
  const [showRegionOutline, setShowRegionOutline] = useState(region?.showOutlineInOutput !== false)
  const surface = area?.surfaceStyle ?? edge?.surfaceStyle ?? connection?.surfaceStyle ?? path?.surfaceStyle ?? null
  const [points, setPoints] = useState(pointText(area?.boundaryMm.map(point => point.positionMm) ?? path?.centerlineMm ?? region?.boundaryMm ?? []))
  const [elevation, setElevation] = useState(String(area?.groundElevationMm ?? 0)), [priority, setPriority] = useState(String(area?.coveragePriority ?? 0)), [material, setMaterial] = useState(surface?.base.materialRef.id ?? '')
  const [visibility, setVisibility] = useState(entity.visibility), [blocking, setBlocking] = useState('blocksMovement' in entity ? entity.blocksMovement : false), [cost, setCost] = useState(String('movementCostMultiplier' in entity ? entity.movementCostMultiplier : 1)), [width, setWidth] = useState(String(connection?.widthMm ?? path?.widthMm ?? 2000))
  const [support, setSupport] = useState(connection ? surfaceValue(connection.from.surfaceRef) : ''), [toSupport, setToSupport] = useState(connection ? surfaceValue(connection.to.surfaceRef) : '')
  const [pathSupports, setPathSupports] = useState(path?.supportRefs.map(surfaceValue) ?? [])
  const [widthSections, setWidthSections] = useState<RouteWidthSection[]>(() => path?.widthSections ?? [])
  const [ends, setEnds] = useState(connection ? pointText(connection.route ? [connection.route.segments[0].start, ...connection.route.segments.map(segment => segment.end)] : [connection.from.positionMm, connection.to.positionMm]) : ''), [connectionKind, setConnectionKind] = useState(connection?.kind ?? 'stairs')
  const [connectionRoute, setConnectionRoute] = useState(() => newConnectionRouteDraft(connection?.route))
  const [density, setDensity] = useState(String(scatter?.densityFactor ?? 0.4)), [spacing, setSpacing] = useState(String(scatter?.minDistanceMm ?? 300)), [cell, setCell] = useState(String(scatter?.cellSizeMm ?? 2500))
  const [extraBoundary, setExtraBoundary] = useState(''), [extraMaterial, setExtraMaterial] = useState(''), [blend, setBlend] = useState('150'), [segment, setSegment] = useState(area?.boundaryMm[0]?.segmentId ?? ''), [exclusionReason, setExclusionReason] = useState<'manual' | 'entrance'>('manual')
  const [error, setError] = useState<string | null>(null), [deleteConfirm, setDeleteConfirm] = useState(false)
  const [aroundId, setAroundId] = useState(''), [aroundSide, setAroundSide] = useState<'north' | 'east' | 'south' | 'west'>('north')
  const [aroundBusy, setAroundBusy] = useState(false)
  const [boundaryBlend, setBoundaryBlend] = useState(area?.boundaryBlendMm ?? 0)
  const [reliefFinish, setReliefFinish] = useState<NonNullable<typeof area>['reliefFinish']>(area?.reliefFinish)
  const relatedEdges = area ? Object.values(scene.terrainEdges).filter(item => item.source.areaId === id || item.neighborAreaId === id) : []
  const [remapEdges, setRemapEdges] = useState(false), [edgeSegments, setEdgeSegments] = useState<Record<string, number>>({})
  const [edgeSource, setEdgeSource] = useState(edge ? `${edge.source.areaId}\n${edge.source.segmentId}` : '')
  const [edgeKind, setEdgeKind] = useState(edge?.kind ?? 'materialTransition')
  const [shoreline, setShoreline] = useState(edge?.shoreline ?? false)
  const boundaryDraft = useMemo(() => {
    if (!area) return null
    try { return reconcileTerrainBoundary(area.boundaryMm, outdoorPoints(points), runtime) } catch { return null }
  }, [area, points])
  const run = (prepare: () => SceneCommand[], label: string) => { try { setError(null); onPreview(prepare(), label) } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) } }
  if (!kind) return null
  const locked = effectiveEditLocked(scene, id)
  const landmarks = path?.automaticRoute?.algorithm === AUTOMATIC_ROAD_VERSION && !path.automaticRoute.landings?.length
    ? Object.values(scene.regions).filter(row => row.floorId === path.floorId && !!row.name && (row.kind === 'terrain' || row.kind === 'partition'))
    : []
  const previewAround = async () => {
    const landmark = landmarks.find(row => row.id === aroundId)
    if (!path || !landmark || aroundBusy) return
    const floor = scene.floors[path.floorId]
    setError(null); setAroundBusy(true)
    try {
      const { planMapPathAround } = await import('../../application/workspace/map-authoring')
      const command = planMapPathAround(scene, floor, path, landmark, { landmarkId: landmark.id, side: aroundSide },
        captureExecutionBudget(taskBudgetProfile('standard')), 'gm')
      onPreview([command], '调整道路绕行方向')
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setAroundBusy(false) }
  }
  const editLocalWidth = !!path && !path.assembly && !Object.values(scene.pathAttachments ?? {}).some(row => row.pathId === path.id)
  const shoreSegments = new Set(relatedEdges.filter(edge => edge.source.areaId === id && (edge.shoreline || edge.kind === 'shore')).map(edge => edge.source.segmentId))
  if (area) {
    const reversed = new Map(area.boundaryMm.map((vertex, index) => {
      const end = area.boundaryMm[(index + 1) % area.boundaryMm.length].positionMm
      return [`${end.x},${end.y}:${vertex.positionMm.x},${vertex.positionMm.y}`, vertex.segmentId]
    }))
    for (const edge of relatedEdges) if (edge.source.areaId !== id && (edge.shoreline || edge.kind === 'shore')) {
      const boundary = scene.terrainAreas[edge.source.areaId].boundaryMm
      const index = boundary.findIndex(vertex => vertex.segmentId === edge.source.segmentId)
      if (index < 0) continue
      const a = boundary[index].positionMm, b = boundary[(index + 1) % boundary.length].positionMm
      const matching = reversed.get(`${a.x},${a.y}:${b.x},${b.y}`)
      if (matching) shoreSegments.add(matching)
    }
  }
  const chosenSegment = area?.boundaryMm.some(point => point.segmentId === segment) ? segment : area?.boundaryMm[0]?.segmentId
  const previewShoreline = (enabled: boolean, whole: boolean) => run(() => {
    if (!area || !chosenSegment) throw new Error('请先选择地形边段。')
    const segments = whole ? area.boundaryMm.map(point => point.segmentId) : [chosenSegment]
    const commands = terrainShorelineCommands(scene, segments.map(segmentId => ({ areaId: id, segmentId })), enabled, () => `edge-${runtime.ids.nextId()}`)
    if (!commands.length) throw new Error(enabled ? '所选范围已有岸边。' : '所选边段没有岸边。')
    return commands
  }, enabled ? whole ? '设置整圈岸边' : '设置岸边' : '取消此段岸边')
  const scatterRegenerationLocked = !!scatter && (scatter.editLocked || effectiveLayerLocked(scene, id))
  const edit = () => run(() => {
    if ((path || connection) && Number(width) <= 0) throw new Error('通路净宽须大于 0，请调整后重新预览。')
    if (area) {
      const next = outdoorPoints(points)
      const boundaryMm = reconcileTerrainBoundary(area.boundaryMm, next, runtime)
      const changes = { boundaryMm, groundElevationMm: Number(elevation), coveragePriority: Number(priority), surfaceStyle: styleFor(scene, material, surface), visibility, blocksMovement: blocking, movementCostMultiplier: Number(cost), ...(boundaryBlend || area.boundaryBlendMm !== undefined ? { boundaryBlendMm: boundaryBlend } : {}) }
      const commands: SceneCommand[] = [{ type: 'updateTerrainArea', id, changes }]
      if (remapEdges) {
        const candidate = structuredClone(scene); Object.assign(candidate.terrainAreas[id], changes)
        for (const item of relatedEdges) {
          const selectedIndex = edgeSegments[item.id]
          const point = item.source.areaId === id
            ? selectedIndex !== undefined && selectedIndex >= 0 ? boundaryMm[selectedIndex] : boundaryMm.find(value => value.segmentId === item.source.segmentId)
            : null
          if (item.source.areaId === id && !point) throw new Error(`请为来源边缘 ${item.id} 明确选择新段序号。`)
          const relation = canonicalTerrainEdge(candidate, point ? { areaId: id, segmentId: point.segmentId } : item.source)
          commands.push({ type: 'updateTerrainEdge', id: item.id, changes: { source: relation.source, neighborAreaId: relation.neighborAreaId, kind: relation.requiresCliff ? 'cliff' : item.kind === 'cliff' ? 'materialTransition' : item.kind, blocksMovement: relation.requiresCliff || item.blocksMovement } })
        }
      }
      return commands
    }
    if (path) {
      const localWidths = editLocalWidth && (widthSections.length || path.widthSections) ? readPathWidthSections(widthSections) : undefined
      const intent = path.automaticRoute
      const changesShape = Number(width) !== path.widthMm || localWidths !== undefined && JSON.stringify(localWidths) !== JSON.stringify(path.widthSections ?? null)
      const graded = path.roadSurface && intent?.algorithm === AUTOMATIC_ROAD_VERSION && changesShape
        ? createAutomaticRoadPlanner(scene, { floorId: path.floorId, widthMm: Number(width), widthSections: localWidths ?? undefined, visibility }, id)
          (intent.fixedPointsMm, { ...path, fixedPointsMm: intent.fixedPointsMm, landings: intent.landings }, { landings: intent.landings, widthChanged: true })
        : undefined
      return [{ type: 'updatePath', id, changes: {
      ...(!path.assembly ? { ...(!path.automaticRoute ? { centerlineMm: outdoorPoints(points, 2) } : {}), widthMm: Number(width) } : {}),
      ...(localWidths !== undefined ? { widthSections: localWidths } : {}),
      ...(graded?.roadSurface ? { roadSurface: graded.roadSurface, supportRefs: graded.supportRefs } : {}),
      ...(!path.assembly?.bridge ? { ...(!path.automaticRoute ? { supportRefs: pathSupports.map(parseSurface) } : {}), surfaceStyle: styleFor(scene, material, surface, 'path'), visibility } : {}),
      movementCostMultiplier: Number(cost),
      } }]
    }
    if (connection) {
      if (connection.terrainInlay) return [{ type: 'updateTerrainConnection', id, changes: { surfaceStyle: styleFor(scene, material, surface), visibility, blocksMovement: blocking, movementCostMultiplier: Number(cost) } }]
      const { points: positions, route } = readConnectionRoute(ends, connectionRoute, connection.route)
      return [{ type: 'updateTerrainConnection', id, changes: { kind: connectionKind, from: { surfaceRef: parseSurface(support), positionMm: positions[0] }, to: { surfaceRef: parseSurface(toSupport), positionMm: positions.at(-1)! }, widthMm: Number(width), surfaceStyle: styleFor(scene, material, surface), visibility, blocksMovement: blocking, movementCostMultiplier: Number(cost), ...(scene.mapMode === 'scene' ? { route: route ?? null } : {}) } }]
    }
    if (edge) {
      const [areaId, segmentId, ...rest] = edgeSource.trim().split(/\s+/)
      if (!areaId || !segmentId || rest.length) throw new Error('来源须为两行：地形ID、边段ID。')
      const relation = canonicalTerrainEdge(scene, { areaId, segmentId })
      const startShore = shoreline && !edge.shoreline || edgeKind === 'shore' && edge.kind !== 'shore'
      return [{ type: 'updateTerrainEdge', id, changes: { source: relation.source, neighborAreaId: relation.neighborAreaId, kind: edgeKind, shoreline, surfaceStyle: styleFor(scene, material, surface), visibility, blocksMovement: blocking,
        ...(startShore && !edge.shoreStyle ? { shoreStyle: defaultShorelineStyle(relation.requiresCliff) } : {}) } }]
    }
    if (scatter) return [{ type: 'configureScatter', id, changes: { densityFactor: Number(density), minDistanceMm: Number(spacing), cellSizeMm: Number(cell), visibility } }]
    return [{ type: 'updateRegion', id, changes: { boundaryMm: outdoorPoints(points), visibility,
      ...(partition ? { name: partitionName.trim() } : { blocksMovement: blocking, movementCostMultiplier: Number(cost),
        ...(showRegionOutline !== (region?.showOutlineInOutput !== false) ? { showOutlineInOutput: showRegionOutline } : {}) }) } }]
  }, '编辑室外对象')
  return <section className="outdoor-inspector" aria-label="室外对象属性">
    <div className="asset-section-heading"><Mountain size={16}/><h2>{name(id)}</h2></div><details><summary>对象编号</summary><code>{id}</code></details>
    <p className="asset-muted">图层：{scene.userLayers[scene.entityLayers[id]]?.name} {locked ? scatter && !scatterRegenerationLocked ? '· 部分编辑受锁保护' : '· 当前锁定' : ''}。尺寸使用{scene.units.display === 'ft' ? '英尺' : '米'}，按最近 1 mm 保存。</p>
    <EntityLockNotice scene={scene} id={id} onSelect={onSelect} onOpenLayers={onOpenLayers} description={scatter && !scatterRegenerationLocked ? '以下编辑锁保护相关内容，配置与删除保持禁用。重新散布保留固定成员，并按实际变化重新检查全部锁。' : undefined}/>
    {area && contour && <TerrainContourEditor key={contour.resetKey} scene={scene} areaId={id} disabled={contour.disabled || locked}
      onBoundaryEditor={contour.onBoundaryEditor} onFocusCanvas={contour.onFocusCanvas} onPreview={contour.onPreview}/>}
    {area?.relief && <fieldset className="workspace-form-pair" disabled={disabled || locked}>
      <label>坡面岩纹 <select value={reliefFinish ?? ''} onChange={event => {
        const value = event.target.value as '' | NonNullable<typeof reliefFinish>
        setReliefFinish(value || undefined)
      }}>
        <option value="">关闭</option><option value="weathered-v1">细岩层</option><option value="weathered-v2">风化岩面</option><option value="weathered-v3">断续露岩</option>
        <option value="canyon-strata-v1">河谷岩层</option>
      </select></label>
      <button type="button" className="secondary" disabled={reliefFinish === area.reliefFinish} onClick={() => run(() => [
        { type: 'updateTerrainArea', id, changes: { reliefFinish: reliefFinish ?? null } },
      ], '调整坡面岩纹')}>预览坡面岩纹</button>
    </fieldset>}
    {path?.automaticRoute && onEditAutomaticRoad && <button type="button" className="secondary asset-wide" disabled={disabled || locked} onClick={() => onEditAutomaticRoad(path)}>调整自动道路</button>}
    {!!landmarks.length && <details data-outdoor-view-control><summary>绕行地标</summary>
      <fieldset disabled={disabled || locked || aroundBusy} className="workspace-form-pair">
        <label>绕行地标 <select value={aroundId} onChange={event => setAroundId(event.target.value)}>
          <option value="">选择地标</option>{landmarks.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
        <label>绕行方向 <select value={aroundSide} onChange={event => setAroundSide(event.target.value as typeof aroundSide)}>
          <option value="north">北侧</option><option value="east">东侧</option>
          <option value="south">南侧</option><option value="west">西侧</option>
        </select></label>
        <button type="button" className="secondary" disabled={!aroundId} onClick={() => void previewAround()}>预览绕行调整</button>
      </fieldset>
    </details>}
    {partition && <fieldset disabled={disabled} aria-label="分区操作">
      {onFocusPartition && <button type="button" className="secondary asset-wide" onClick={() => onFocusPartition(id)}>放大到分区</button>}
      {onPreviewPartition && region.visibility === 'public' && <button type="button" className="secondary asset-wide" onClick={() => onPreviewPartition(id)}>预览玩家揭开此分区</button>}
      {onSelectPartition && <button type="button" className="secondary asset-wide" disabled={!partitionIds.length} onClick={() => onSelectPartition(partitionIds)}>选择区内布置 · {partitionIds.length} 件</button>}
      {onExportPartition && <div className="workspace-form-pair">
        <button type="button" className="secondary" onClick={() => onExportPartition(id, 'gm')}>分区主持人 PNG</button>
        {partition.visibility === 'public' && <button type="button" className="secondary" onClick={() => onExportPartition(id, 'player')}>分区玩家 PNG</button>}
      </div>}
    </fieldset>}
    {path && (path.assembly ? <PathAssemblyPanel scene={scene} layerId={scene.entityLayers[id]} path={path} disabled={disabled || locked} onPreview={onPreview} onSelect={onSelect}/>
      : <details className="outdoor-advanced"><summary>沿线铺设构件</summary>
        <PathAssemblyPanel scene={scene} layerId={scene.entityLayers[id]} path={path} disabled={disabled || locked} onPreview={onPreview}/>
      </details>)}
    {path && !path.assembly?.bridge && <details className="outdoor-advanced"><summary>将道路选段改成桥</summary>
      {bridgeConversionReason(scene, path) ?? <PathAssemblyPanel scene={scene} layerId={scene.entityLayers[id]} path={path}
        mode="bridge-conversion" disabled={disabled || locked} onPreview={onPreview}/>}
    </details>}
    {path && !path.assembly?.bridge && <details className="outdoor-advanced"><summary>{path.roadSurface ? '踏步材质与覆盖' : '沿道路铺阶'}</summary>
      <fieldset disabled={disabled || locked}>
        {path.roadSurface && <button type="button" className="secondary asset-wide" onClick={() => onPreview([
          { type: 'updatePath', id, changes: { roadFinish: path.roadFinish ? null : 'terrain-v1' } },
        ], '调整梯段与路肩外观')}>{path.roadFinish ? '预览原有铺面' : '预览接合路肩与梯段'}</button>}
        <StaircaseFields value={roadStairs} onChange={setRoadStairs} centerlineMm={path.centerlineMm} widthMm={path.widthMm} paintOnly={!!path.roadSurface}/>
        <button type="button" className="primary asset-wide" onClick={() => onPreview([{ type: 'updatePath', id, changes: { staircase: roadStairs } }], path.roadSurface ? '修改踏步材质与覆盖' : '按道路实际净宽铺阶')}>
          {path.roadSurface ? '预览踏步外观' : '预览道路铺阶'}
        </button>
        {path.staircase && <button type="button" className="secondary asset-wide" onClick={() => onPreview([{ type: 'updatePath', id, changes: { staircase: null } }], path.roadSurface ? '恢复自动踏步外观' : '移除道路阶梯')}>
          {path.roadSurface ? '恢复自动踏步外观' : '预览移除道路阶梯'}
        </button>}
      </fieldset>
    </details>}
    {scatter && <fieldset disabled={disabled || scatterRegenerationLocked} aria-label="重新散布">
      <label>密度 0–1<input aria-label="对象散布密度" type="number" min="0" max="1" step="0.05" value={density} onChange={event => setDensity(event.target.value)}/></label>
      <small>重新散布保留人工移动、删除、退出与固定成员；组或所属图层锁定时请先解锁。</small>
      <button className="secondary asset-wide" onClick={() => run(() => [{ type: 'regenerateScatter', id, densityFactor: Number(density) }], '重新预览散布')}>预览重新散布</button>
    </fieldset>}
    {scatter && <fieldset disabled={disabled || scatterRegenerationLocked} aria-label="散布留空区">
      <details><summary>留空区 · {scatter.exclusions.length}</summary>
        <label>排除用途<select aria-label="散布排除用途" value={exclusionReason} onChange={event => setExclusionReason(event.target.value as typeof exclusionReason)}><option value="manual">人工保留区</option><option value="entrance">入口净空</option></select></label>
        {onDrawScatterExclusion && <button type="button" className="secondary asset-wide" onClick={() => onDrawScatterExclusion(id, exclusionReason)}>在画布圈出留空区</button>}
        <OutdoorCoordinates text={extraBoundary} onChange={setExtraBoundary} label="散布排除轮廓" ariaLabel="散布排除坐标" minimum={3} unit={scene.units.display}/>
        <button className="secondary asset-wide" onClick={() => run(() => [{ type: 'upsertScatterExclusion', groupId: id, clearGenerated: true, exclusion: { id: `exclusion-${crypto.randomUUID()}`, boundaryMm: outdoorPoints(extraBoundary), reason: exclusionReason } }], '增加散布排除区')}>预览排除区</button>
        {scatter.exclusions.map((exclusion, index) => <p className="asset-muted" key={exclusion.id}>{index + 1}. {exclusion.reason === 'delete' ? '成员删除保留区' : exclusion.reason === 'entrance' ? '入口净空' : '人工排除'}{exclusion.reason !== 'delete' && <button className="secondary" onClick={() => run(() => [{ type: 'removeScatterExclusion', groupId: id, exclusionId: exclusion.id }], '移除明确排除区')}>移除</button>}</p>)}
      </details>
    </fieldset>}
    <fieldset disabled={disabled || locked}>
      {partition && <label>分区名称<input aria-label="对象分区名称" maxLength={80} value={partitionName} onChange={event => setPartitionName(event.target.value)}/></label>}
      {area && chosenSegment && <details className="asset-details"><summary>岸边{shoreSegments.size ? ` · 已设置 ${shoreSegments.size} 段` : ''}</summary>
        <ShorelineSegmentPicker boundary={area.boundaryMm} selected={chosenSegment} shores={shoreSegments} onSelect={setSegment}/>
        <label>地形边段<select aria-label="岸边来源边段" value={chosenSegment} onChange={event => setSegment(event.target.value)}>{area.boundaryMm.map((vertex, index) => (
          <option key={vertex.segmentId} value={vertex.segmentId}>第 {index + 1} 段 · {vertex.positionMm.x}, {vertex.positionMm.y}{shoreSegments.has(vertex.segmentId) ? ' · 岸边' : ''}</option>
        ))}</select></label>
        <small>选择边段后，浅水、湿岸和浪线会随地形边缘变化。</small>
        {shoreSegments.has(chosenSegment)
          ? <button type="button" className="secondary asset-wide" onClick={() => previewShoreline(false, false)}>预览取消此段岸边</button>
          : <button type="button" className="secondary asset-wide" onClick={() => previewShoreline(true, false)}>预览设为岸边</button>}
        {shoreSegments.size < area.boundaryMm.length && <button type="button" className="secondary asset-wide" onClick={() => previewShoreline(true, true)}>预览整圈岸边</button>}
      </details>}
      {(area || edge || connection || path && !path.assembly?.bridge) && <><MaterialSelect scene={scene} value={material} onChange={setMaterial} label="对象表面材质"/><small>更换底材保留铺法、着色和局部覆盖；选择“无铺装”移除全部铺装。</small></>}
      {area && <NumberInput label="地面高度" ariaLabel="对象地形高程" displayUnit={scene.units.display} value={Number(elevation)} onCommit={value => setElevation(String(value))}/>}
      {area && !area.rockBody && <><NumberInput label="边缘羽化宽度" ariaLabel="地形边缘羽化宽度" displayUnit={scene.units.display} value={boundaryBlend} onCommit={setBoundaryBlend}/><small>地材与水面共用。0为硬边；向当前地形内部柔化，轮廓、支撑与通行保持。</small></>}
      {(path && !path.assembly || connection && !connection.terrainInlay) && <NumberInput label="通路净宽" ariaLabel="对象通路净宽" displayUnit={scene.units.display} value={Number(width)} onCommit={value => setWidth(String(value))}/>}
      {editLocalWidth && <PathLocalWidthFields sections={widthSections} setSections={setWidthSections} widthMm={Number(width)} unit={scene.units.display}/>}
      {connection && !connection.terrainInlay && <><label>连接类型<select aria-label="对象连接类型" value={connectionKind} onChange={event => setConnectionKind(event.target.value as typeof connectionKind)}><option value="stairs">台阶</option><option value="ramp">坡道</option></select></label><SurfaceSelect scene={scene} floorId={entity.floorId} value={support} onChange={setSupport} label="对象连接起点表面"/><SurfaceSelect scene={scene} floorId={entity.floorId} value={toSupport} onChange={setToSupport} label="对象连接终点表面"/></>}
      {path && !path.assembly?.bridge && !path.automaticRoute && <><SurfaceMultiSelect scene={scene} floorId={entity.floorId} values={pathSupports} onChange={setPathSupports} label="对象道路支撑"/><small>按住 Ctrl / ⌘ 可多选。整条道路须位于所选支撑面的并集内。</small></>}
      {connection && !connection.terrainInlay && <OutdoorCoordinates text={ends} onChange={setEnds} label="连接路线节点" ariaLabel="对象连接端点" minimum={2} unit={scene.units.display}/>}
      {connection && !connection.terrainInlay && <details open={connection.route?.stairStyle === 'naturalRock' || undefined}><summary>路线形态与踏面</summary>
        <ConnectionRouteFields enabled={scene.mapMode === 'scene'} text={ends} draft={connectionRoute} retained={connection.route} onChange={setConnectionRoute}
          onPointsChange={setEnds} onFocusCanvas={onFocusCanvas} floorId={connection.floorId} layerId={scene.entityLayers[id]} visibility={visibility} onBoundaryEditor={onBoundaryEditor}/>
      </details>}
      {(area || path && !path.assembly && !path.automaticRoute || region) && <OutdoorCoordinates text={points} onChange={value => { setPoints(value); setEdgeSegments({}) }} label={path ? '道路中心线' : '轮廓'} ariaLabel="室外对象坐标" minimum={path ? 2 : 3} unit={scene.units.display}/>}
      {relatedEdges.length > 0 && <details><summary>关联来源边缘 · {relatedEdges.length}</summary><label className="composition-check"><input type="checkbox" aria-label="同时重映射来源边缘" checked={remapEdges} onChange={event => setRemapEdges(event.target.checked)}/>同一事务重新确认来源、相邻面与崖边</label><small>逐项选择编辑后轮廓的段序号。高差边缘变为崖边并阻挡移动；完整变化在采用前展示。无法保持唯一来源会拒绝整笔修改。</small>{relatedEdges.map(item => { const retainedIndex = boundaryDraft?.findIndex(point => point.segmentId === item.source.segmentId) ?? -1; return <label key={item.id}>{name(item.id)}{item.source.areaId === id ? <input aria-label={`重映射边段 ${item.id}`} type="number" min="0" max="2048" value={(edgeSegments[item.id] !== undefined && edgeSegments[item.id] >= 0 ? edgeSegments[item.id] : retainedIndex) + 1} onChange={event => setEdgeSegments(current => ({ ...current, [item.id]: Number(event.target.value) - 1 }))}/> : <small>保留来源 {name(item.source.segmentId)}，重新核对相邻面</small>}</label>})}</details>}
      {edge && <><details><summary>来源地形与边段</summary><button type="button" className="secondary asset-wide" onClick={() => onSelect(edge.source.areaId)}>选择源地形</button><p className="asset-muted">{name(edge.source.segmentId)}。修改来源需完整检查相邻地面。</p><label>地形编号 / 边段编号<textarea aria-label="边缘来源映射" rows={2} value={edgeSource} onChange={event => setEdgeSource(event.target.value)}/></label></details><label>边缘类型<select aria-label="对象边缘类型" value={edgeKind} onChange={event => setEdgeKind(event.target.value as typeof edgeKind)}><option value="materialTransition">材质边界</option><option value="cliff">崖边</option><option value="shore">岸地边缘</option></select></label><label className="composition-check"><input type="checkbox" aria-label="显示岸线" checked={shoreline || edgeKind === 'shore'} onChange={event => { setShoreline(event.target.checked); if (!event.target.checked && edgeKind === 'shore') setEdgeKind('materialTransition') }}/>显示岸线</label></>}
      {scatter && <><NumberInput label="生成采样间隔" ariaLabel="对象散布格距" displayUnit={scene.units.display} value={Number(cell)} onCommit={value => setCell(String(value))}/><NumberInput label="物件最小间距" ariaLabel="对象散布间距" displayUnit={scene.units.display} value={Number(spacing)} onCommit={value => setSpacing(String(value))}/><small>保存配置不自动重新散布。手工移动、删除、退出和锁定保持。</small></>}
      {!partition && 'blocksMovement' in entity && <label className="composition-check"><input aria-label="对象阻挡移动" type="checkbox" checked={blocking} onChange={event => setBlocking(event.target.checked)}/>阻挡移动</label>}
      {region && !partition && <label className="composition-check">
        <input type="checkbox" checked={showRegionOutline} onChange={event => setShowRegionOutline(event.target.checked)}/>出图时显示区域轮廓
      </label>}
      {!partition && (area || 'movementCostMultiplier' in entity) && <details><summary>覆盖与通行设置</summary>{area && <label>覆盖优先级<input aria-label="对象覆盖优先级" type="number" step="1" value={priority} onChange={event => setPriority(event.target.value)}/></label>}{'movementCostMultiplier' in entity && <label>移动代价倍率<input aria-label="对象移动代价" type="number" min="1" step="0.1" value={cost} onChange={event => setCost(event.target.value)}/></label>}</details>}
      {!path?.assembly?.bridge && <label>可见性<select aria-label="对象室外可见性" value={visibility} onChange={event => setVisibility(event.target.value as typeof visibility)}><option value="public">公开</option><option value="gm">仅主持人</option></select></label>}
      <button className="primary asset-wide" onClick={edit}>预览对象修改</button>
      {(area || edge) && <TerrainEdgeFinishPanel key={id + ':' + scene.revision} scene={scene}
        area={area ?? scene.terrainAreas[edge!.source.areaId]} edge={edge} onPreview={onPreview}/>}
      {area && <details><summary>来源边缘与局部铺装</summary><label>来源边段<select aria-label="来源边段" value={segment} onChange={event => setSegment(event.target.value)}>{area.boundaryMm.map((point, index) => <option key={point.segmentId} value={point.segmentId}>第 {index + 1} 段 · {point.positionMm.x}, {point.positionMm.y}</option>)}</select></label><button className="secondary asset-wide" onClick={() => run(() => [{ type: 'createTerrainEdge', id: `edge-${crypto.randomUUID()}`, source: { areaId: id, segmentId: segment }, layerId: scene.entityLayers[id] }], '固定来源边缘')}>预览来源边缘</button><OutdoorCoordinates text={extraBoundary} onChange={setExtraBoundary} label="局部覆盖轮廓" ariaLabel="局部覆盖坐标" minimum={3} unit={scene.units.display}/><MaterialSelect scene={scene} value={extraMaterial} onChange={setExtraMaterial} label="局部覆盖材质"/><NumberInput label="材质过渡宽度" ariaLabel="局部覆盖过渡宽度" displayUnit={scene.units.display} value={Number(blend)} onCommit={value => setBlend(String(value))}/><button className="secondary asset-wide" onClick={() => run(() => {
        const paint = styleFor(scene, extraMaterial, null)?.base
        if (!paint || !area.surfaceStyle) throw new Error('先给地形设置底材，再选择覆盖材质。')
        return [{ type: 'updateTerrainArea', id, changes: { surfaceStyle: { ...area.surfaceStyle, overlays: [...area.surfaceStyle.overlays, { id: `overlay-${crypto.randomUUID()}`, boundaryMm: outdoorPoints(extraBoundary), paint, blendWidthMm: Number(blend), renderOrder: area.surfaceStyle.overlays.reduce((max, overlay) => Math.max(max, overlay.renderOrder + 1), 0) }] } } }]
      }, '增加地形局部覆盖')}>预览增加覆盖</button>{area.surfaceStyle?.overlays.map((overlay, index) => <button className="secondary asset-wide" key={overlay.id} onClick={() => run(() => [{ type: 'updateTerrainArea', id, changes: { surfaceStyle: { ...area.surfaceStyle!, overlays: area.surfaceStyle!.overlays.filter(item => item.id !== overlay.id) } } }], '移除地形局部覆盖')}>移除覆盖 {index + 1}</button>)}</details>}
      {scatter && <><details><summary>完整成员记录 · {Object.keys(scatter.members).length}</summary>{Object.entries(scatter.members).map(([key, member]) => <div className="outdoor-object-list" key={key}><small>{member.state} · {key}</small>{member.propId ? <><button className="secondary" onClick={() => onSelect(member.propId!)}>{name(member.propId)}</button><button className="secondary" onClick={() => run(() => [{ type: 'detachScatterMember', groupId: id, propId: member.propId! }], '退出散布保留物件')}>退出组并保留物件</button></> : <small>保留抑制记录</small>}</div>)}</details></>}
      {edge && <details><summary>关联地形</summary><p className="asset-muted">来源 {name(edge.source.segmentId)}；邻接 {edge.neighborAreaId ? name(edge.neighborAreaId) : '基础地面'}。来源和相邻关系在轮廓编辑中重新校验。</p></details>}
      <button className="secondary outdoor-delete asset-wide" disabled={!!connection?.terrainInlay} onClick={() => setDeleteConfirm(value => !value)}><Trash2 size={13}/>删除此对象</button>{deleteConfirm && <><p className="asset-muted">有支撑、成员或注记依赖时将拒绝。预览不会删除当前内容。</p><button className="secondary outdoor-delete asset-wide" onClick={() => run(() => [{ type: 'deleteOutdoorEntity', kind, id }], '删除室外对象')}>预览删除室外对象</button></>}
    </fieldset>
      {area && !area.rockBody && !area.waterSurface && !area.boundaryBlendMm && <TerrainFacadePanel key={area.id + ':' + scene.revision} area={area} units={scene.units.display} disabled={disabled || locked} onPreview={onPreview}/>}
    {area && <WaterSurfaceTools key={`water-${id}`} scene={scene} id={id} disabled={disabled} onPreview={onVisualPreview ?? onPreview}/>}
    {connection && <StaircaseTools key={`stairs-${id}-${JSON.stringify(connection)}`} scene={scene} id={id} disabled={disabled} onPreview={onVisualPreview ?? onPreview} onBoundaryEditor={onBoundaryEditor}/>}
    {connection && <TerrainInlayTools key={`inlay-${id}-${!!connection.terrainInlay}`} scene={scene} id={id} disabled={disabled} onPreview={onVisualPreview ?? onPreview}/>}
    {(area || connection?.carvedStrip) && <CarvedMountainTools key={`carved-${id}`} scene={scene} id={id} disabled={disabled} onPreview={onVisualPreview ?? onPreview}/>}
    {area && !area.rockBody && !area.facade && <NaturalTerrainEdgePanel scene={scene} areaIds={[id]} disabled={disabled || locked} onPreview={onPreview} onFocus={onFocusCanvas}/>}
    {area && !area.rockBody && onVisualPreview && <TerrainCliffStylePanel key={`cliff-${area.id}`} scene={scene} areaId={area.id} disabled={disabled || effectiveEditLocked(scene, id)} onPreview={onVisualPreview}/>}
    <button className="secondary asset-wide" disabled={disabled || scene.userLayers[scene.entityLayers[id]]?.editLocked} onClick={() => onPreview([{ type: 'setEditLock', kind, id, locked: !entity.editLocked }], entity.editLocked ? '解除对象编辑锁' : '锁定对象编辑')}>{entity.editLocked ? '解除对象编辑锁' : '锁定对象编辑'}</button>
    {error && <p role="alert" className="asset-form-error">{error}</p>}
  </section>
}
