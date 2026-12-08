import { Suspense, useMemo, type Dispatch, type SetStateAction } from 'react'
import { LocateFixed, LockKeyhole } from 'lucide-react'
import type { EditableProject } from '../../application/workspace/project'
import type { TerrainPreview } from '../../application/workspace/terrain'
import type { TerrainLocalPreview } from '../../application/workspace/terrain-local'
import type { RestorePreview, StructureRestorePreview } from '../../application/workspace/workspace'
import { CONTINUATION_POLICY } from '../../shared/ai/budget-policy'
import type { SceneCommand } from '../../shared/commands/commands'
import type { SceneDocument } from '../../shared/model/scene'
import { formatDistanceMm } from '../native-canvas/building-session'
import { SelectionSubscriber } from '../native-canvas/SelectionSubscriber'
import type { SelectionSession } from '../native-canvas/selection-session'
import { lazyPanel } from './deferred-panel'
import { createEntityLabeler } from './entity-label'
import { affectedObjectLabels, describeInspectorSelection, structureAdoptionDisabled, structureReviewLabels, type StructurePreview } from './workbench-derived'

const TerrainInlayReviewPanel = lazyPanel(() => import('./TerrainInlayReviewPanel'), '地形铺装审阅')
const RoomFurnishingReview = lazyPanel(() => import('./RoomFurnishingReview'), '房间布置审阅')
const AssetQualityReview = lazyPanel(() => import('./AssetQualityReview'), '素材质量审阅')
const PrivacyComparisonPreview = lazyPanel(() => import('./PrivacyComparisonPreview'), '秘密设置预览')
const PrivacyMaskReviewControls = lazyPanel(() => import('./PrivacyMaskReviewControls'), '秘密遮罩参数')
const PrivacyCoverageNotice = lazyPanel(() => import('./PrivacyCoverageNotice'), '秘密覆盖范围')
const RestoreChangesPanel = lazyPanel(async () => ({ default: (await import('./HistoryPanel')).RestoreChangesPanel }), '历史恢复审查')
const StructureRestoreChangesPanel = lazyPanel(async () => ({ default: (await import('./StructureHistoryPanel')).StructureRestoreChangesPanel }), '结构恢复审查')

export function TerrainToolLoadError({ name, onCancel }: { name: string; onCancel: () => void }) {
  return <div role="alert"><p>{name}加载失败。请检查网络后刷新页面。</p><button type="button" className="secondary" onClick={onCancel}>退出工具</button></div>
}

function AffectedObjectNames({ before, after, ids }: { before: SceneDocument; after: SceneDocument; ids: readonly string[] }) {
  const labels = useMemo(() => affectedObjectLabels(before, after, ids), [before, after, ids])
  return <div className="workspace-scope-names" aria-label="关联对象">{labels.slice(0, 8).map(item => <span key={item.id}>{item.name}</span>)}{labels.length > 8 && <span>另 {labels.length - 8} 项</span>}</div>
}

export function InspectorSelectionSummary({ scene, ids }: { scene: SceneDocument; ids: readonly string[] }) {
  const name = useMemo(() => createEntityLabeler(scene), [scene])
  const { title, layer, locked } = describeInspectorSelection(scene, ids, name)
  return <div className="workspace-inspector-summary" aria-label="当前选中对象" role="group">
    <span className="workspace-inspector-summary-icon"><LocateFixed size={17} aria-hidden="true"/></span>
    <div><strong title={title}>{title}</strong>{layer && <small title={layer.name}>{layer.name}</small>}</div>
    {locked && <span className="workspace-inspector-lock"><LockKeyhole size={13} aria-hidden="true"/>已锁定</span>}
  </div>
}

export function CandidateSelectionInspector({ scene, floorName, session }: {
  scene: SceneDocument
  floorName: string | undefined
  session: SelectionSession
}) {
  return <SelectionSubscriber session={session}>{ids => {
    const name = createEntityLabeler(scene)
    const selected = ids.length === 1 ? ids[0] : null
    return <aside className="asset-inspector" aria-label="候选对象详情">
      <p className="asset-muted">{ids.length ? '正在查看预览对象。采用后可继续编辑。' : '点选预览里的对象查看属性。'}</p>
      {ids.length > 1 && <ul>{ids.slice(0, 30).map(id => <li key={id}>{name(id)}</li>)}</ul>}
      {selected && <dl className="asset-facts">
        <dt>对象</dt><dd>{name(selected)}</dd>
        <dt>楼层</dt><dd>{floorName}</dd>
        {scene.rooms[selected] && <><dt>用途</dt><dd>{scene.rooms[selected].purpose}</dd></>}
        {scene.props[selected] && <><dt>位置</dt><dd>{scene.props[selected].positionMm.x / 1000}, {scene.props[selected].positionMm.y / 1000} m</dd></>}
        {scene.terrainAreas[selected] && <><dt>高程</dt><dd>{scene.terrainAreas[selected].groundElevationMm / 1000} m</dd></>}
        {scene.paths[selected] && <><dt>宽度</dt><dd>{scene.paths[selected].widthMm / 1000} m</dd></>}
      </dl>}
    </aside>
  }}</SelectionSubscriber>
}

function TerrainCandidateReview({ terrainPreview, baseMapPreview, busy, terrainBusy, aiCritical, onContinue }: {
  terrainPreview: TerrainPreview
  baseMapPreview: TerrainPreview | undefined
  busy: boolean
  terrainBusy: boolean
  aiCritical: boolean
  onContinue: () => void
}) {
  const { baseMap, continuationSource, continuationError } = terrainPreview
  const generationBudget = continuationSource?.response.generationBudget
  const source = baseMap?.source === 'server' ? '服务端' : '本机'
  const budgetDetails = baseMap && (baseMap.version === 3 && baseMap.budgetProfile
    ? `编辑目标 ${baseMap.initialOperationCost}/${baseMap.operationLimit} · ${baseMap.budgetProfile.profileId} 档；轮廓点 ${baseMap.budgetUsage?.geometryPoints ?? 0}/${baseMap.budgetProfile.limits.geometryPoints}，计算采样 ${baseMap.budgetUsage?.fieldEvaluations ?? 0}/${baseMap.budgetProfile.limits.fieldEvaluations}。`
    : baseMap.version === 2
      ? generationBudget && 'complexityCost' in generationBudget
        ? `生成目标 ${generationBudget.semanticCost}/${CONTINUATION_POLICY.generationTargets}，余 ${CONTINUATION_POLICY.generationTargets - generationBudget.semanticCost}；展开复杂度 ${generationBudget.complexityCost}/256。`
        : `生成目标凭证不可用；已验证展开复杂度 ${baseMap.initialOperationCost}/256。`
      : `本次编辑量 ${baseMap.initialOperationCost}/256，余 ${baseMap.remainingOperationCost}。`)
  return <div className="asset-structure-preview" role="status">
    <div>
      <strong>自然地形候选 · 主工程尚未改变</strong><span>请审阅下方方案，再采用或取消。</span>
      {baseMap && <>
        <span>{source}程序生成。{Object.keys(terrainPreview.project.document.surfaceRules).length > 0
          ? '此规则候选当前仅可直接采用，之后可手工编辑。' : continuationSource ? '可直接采用底图，或在此底图上继续 AI 修改。' : '可直接采用合法底图。'}</span>
        <details><summary>技术详情 · 本次生成</summary><span aria-label="程序底图本次预算">{source}程序生成 · {budgetDetails}生成额度独立记录。</span></details>
      </>}
      {continuationError && <span role="alert">此底图仍可独立采用；AI 接续不可用：{continuationError}</span>}
    </div>
    {baseMapPreview && Object.keys(baseMapPreview.project.document.surfaceRules).length === 0 &&
      <button className="primary" disabled={busy || terrainBusy || aiCritical} onClick={onContinue}>继续用 AI 修改底图</button>}
  </div>
}

type CandidateDetailsPanel = typeof import('./CompositionChangesPanel')['default']
export type CandidateDetailsState = { panel: CandidateDetailsPanel } | { error: string }

type CandidateReviewProps = {
  completeProject: EditableProject | null
  structure: StructurePreview
  busy: boolean
  CandidateDetails: CandidateDetailsPanel | null
  candidateDetails?: CandidateDetailsState
  setStructure: Dispatch<SetStateAction<StructurePreview | null>>
  recheckPrivacy: (candidate: StructurePreview, commands: SceneCommand[], onFailure: (error: unknown) => void) => void
  openFurnishing: () => void
  cancelStructurePreview: (resume?: boolean) => void
  adoptStructurePreview: () => void
}

function StructureCandidateReview({
  completeProject, structure, busy, CandidateDetails, candidateDetails, setStructure, recheckPrivacy,
  openFurnishing, cancelStructurePreview, adoptStructurePreview,
}: CandidateReviewProps) {
  const labels = structureReviewLabels(structure)
  return <section className="asset-structure-preview workspace-candidate-review" aria-label="候选审阅">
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
        <button className="secondary" disabled={busy} onClick={() => cancelStructurePreview(false)}>{labels.cancel}</button>
        <button className="primary" disabled={structureAdoptionDisabled(structure, busy)} onClick={adoptStructurePreview}>{labels.adopt}</button>
      </div>
    </div>
  </section>
}

export function WorkbenchReviewPanels({
  completeProject, structure, busy, CandidateDetails, candidateDetails, setStructure, recheckPrivacy, openFurnishing,
  cancelStructurePreview, adoptStructurePreview, terrainLocalPreview, adoptTerrainLocal, cancelTerrainLocal,
  terrainPreview, baseMapPreview, terrainBusy, aiCritical, onContinue, restore, structureRestore, restoreConfirmed,
  setRestoreConfirmed, onCancelRestore, onAdoptRestore, onCancelStructureRestore, onAdoptStructureRestore,
}: Omit<CandidateReviewProps, 'structure'> & {
  structure: StructurePreview | null
  terrainLocalPreview: TerrainLocalPreview | null
  adoptTerrainLocal: () => Promise<unknown>
  cancelTerrainLocal: () => void
  terrainPreview: TerrainPreview | null
  baseMapPreview: TerrainPreview | undefined
  terrainBusy: boolean
  aiCritical: boolean
  onContinue: () => void
  restore: RestorePreview | null
  structureRestore: StructureRestorePreview | null
  restoreConfirmed: boolean
  setRestoreConfirmed: (value: boolean) => void
  onCancelRestore: (preview: RestorePreview) => void
  onAdoptRestore: (preview: RestorePreview) => void
  onCancelStructureRestore: (preview: StructureRestorePreview) => void
  onAdoptStructureRestore: (preview: StructureRestorePreview) => void
}) {
  return <>{(structureRestore || restore) && <Suspense fallback={<p role="status">正在打开历史恢复审查…</p>}>{structureRestore && <StructureRestoreChangesPanel preview={structureRestore} current={completeProject!}/>} {restore && <RestoreChangesPanel preview={restore} current={completeProject!}/>}</Suspense>}
    {terrainLocalPreview && <div className="asset-structure-preview" role="status" aria-label="局部地形联动候选">
      <div><strong>局部地形联动候选 · 主工程尚未改变</strong><span>影响 {terrainLocalPreview.result.changedIds.length} 项；范围外内容已保留。</span></div>
      <button className="primary" disabled={busy} onClick={() => void adoptTerrainLocal()}>保护并采用</button>
      <button className="secondary" disabled={busy} onClick={cancelTerrainLocal}>取消局部地形预览</button>
    </div>}
    {terrainPreview && <TerrainCandidateReview terrainPreview={terrainPreview} baseMapPreview={baseMapPreview} busy={busy}
      terrainBusy={terrainBusy} aiCritical={aiCritical} onContinue={onContinue}/>}
    {structure && <StructureCandidateReview completeProject={completeProject} structure={structure} busy={busy}
      CandidateDetails={CandidateDetails} candidateDetails={candidateDetails} setStructure={setStructure}
      recheckPrivacy={recheckPrivacy} openFurnishing={openFurnishing} cancelStructurePreview={cancelStructurePreview}
      adoptStructurePreview={adoptStructurePreview}/>}
    {restore && <div className="asset-structure-preview history-restore-banner" role="status" aria-label="局部恢复候选"><div><strong>{restore.snapshot.name} · 局部恢复预览</strong><span>{restore.plan.request.ids.length} 件请求 · {restore.plan.changes.length} 件变化 · 当前 r{restore.currentRevision}</span><label className="building-check"><input type="checkbox" aria-label="确认恢复完整影响范围" checked={restoreConfirmed} onChange={event => setRestoreConfirmed(event.target.checked)}/>确认下方列出的全部依赖与跨层变化</label></div><button className="secondary" disabled={busy} onClick={() => onCancelRestore(restore)}>取消局部恢复</button><button className="primary" disabled={busy || !restore.plan.changed || !restoreConfirmed} onClick={() => onAdoptRestore(restore)}>保护当前并采用</button></div>}
    {structureRestore && <div className="asset-structure-preview history-restore-banner" role="status" aria-label="结构恢复候选"><div><strong>{structureRestore.snapshot.name} · 结构恢复预览</strong><span>{structureRestore.plan.request.ids.length} 项请求 · {structureRestore.plan.changes.length} 项变化 · 当前 r{structureRestore.currentRevision}</span></div><button className="secondary" disabled={busy} onClick={() => onCancelStructureRestore(structureRestore)}>取消结构恢复</button><button className="primary" disabled={busy || !structureRestore.plan.changed} onClick={() => onAdoptStructureRestore(structureRestore)}>保护当前并采用结构恢复</button></div>}
  </>
}
