import { resolveFloorOutput } from '../../shared/floors/output'
import { WorkspaceReview } from '../workspace/WorkspacePresentation'
import AiScopeFields, { initialExtendedScope, extendedAuthoringScope } from './AiScopeFields'
import AiBriefChecks from './AiBriefChecks'
import { useEffect, useId, useRef, useState } from 'react'
import type { Workspace, RegionalPreview } from '../../application/workspace/workspace'
import type { TerrainPreview } from '../../application/workspace/terrain'
import type { AtomicAuthorization, AtomicCandidate } from '../../application/workspace/atomic'
import type { EditableProject } from '../../application/workspace/project'
import type { Prop } from '../../shared/model/scene'
import { toBundle } from '../../application/workspace/project'
import { exportProject } from '../../shared/project/file'
import { validation } from '../../platform/browser/runtime'
import { AiClient, AiClientError, safeAiError, continuationIdentity, sameBudgetIdentity } from '../../platform/browser/ai/client'
import { AUTHORING_LIMITS, CONTINUATION_POLICY, type AuthoringScope, type DraftClaim, type DraftStamp } from '../../shared/ai/authoring-protocol'
import { getBudgetPolicyByHash, createContinuationPolicyV2 } from '../../shared/ai/budget-policy'
import { isClassifiedAuthoring } from '../../shared/ai/authoring'
import { AI_LIMITS, isTerminalTask, utf8Size, type CreateTaskRequest, type ReasoningEffort, type TaskSnapshot } from '../../shared/ai/protocol'
import { AuthoringBriefSchema, type AuthoringBrief, type AuthoringEvidenceCheck } from '../../shared/ai/plan'
import { renderPublicVision } from '../../platform/browser/ai/public-vision'
import { createRefinedBlankProject } from '../../platform/browser/content/refined-blank'
import { runtime } from '../../platform/browser/runtime'
import { canonicalJson } from '../../shared/validation/json'
import { sha256Text } from '../../shared/validation/hash'
import { RegionSceneCandidateToolOutputSchema } from '../../shared/ai/region-candidate-protocol'
import type { CurrentAuthoringScope } from '../../shared/ai/authoring-protocol-v4'
import { hasReviewableDraftRevision } from './ai-draft-reviewability'
import AssetQualityReview from './AssetQualityReview'
import { assetQualityAcknowledgmentsComplete } from '../../shared/assets/quality-review'
import { workflowBinding } from '../../shared/ai/workflows/catalog'

export interface AiAuthoringHost {
  workspace: Workspace
  sessionKey: number
  project: EditableProject
  baseMapPreview?: TerrainPreview
  selectedIds: readonly string[]
  layerId: string
  canPrepare: () => boolean
  onPreview: (candidate: AtomicCandidate | null) => void
  onRegionalPreview: (candidate: RegionalPreview | null) => void
  onAdopted: () => void
  onCritical: (busy: boolean) => void
}
interface Props { client: AiClient | null; connected: boolean; task: TaskSnapshot | null; host?: AiAuthoringHost; disabled: boolean; reasoningEffort?: ReasoningEffort; visionEnabled?: boolean; continuationSupported?: boolean; currentAuthoringSupported?: boolean; workflowDiscovery?: boolean; onTask: (task: TaskSnapshot, client: AiClient) => void }
type AdoptionUpdate = { taskId: string; claim: DraftClaim; client: AiClient } & (
  { kind: 'release' } | { kind: 'confirm'; sceneId: string; revision: number }
)
type PendingAdoptionUpdate = AdoptionUpdate & { sending: boolean }

const message = (error: unknown) => error instanceof Error && error.name !== 'AiClientError' ? error.message : safeAiError(error)
const budgetFields = (value: unknown) => {
  const identity = continuationIdentity(value)
  return identity ? { schemaVersion: identity.schemaVersion, policyHash: identity.policyHash, sourceHash: identity.sourceHash, ledgerHeadHash: identity.ledgerHeadHash, budgetStateHash: identity.budgetStateHash } : {}
}
const stamp = (candidate: AtomicCandidate): DraftStamp => {
  const base = { expectedGeneration: candidate.generation, draftRevision: candidate.draftRevision, contentHash: candidate.contentHash }
  if (candidate.schemaVersion !== 2 && candidate.schemaVersion !== 3 && candidate.schemaVersion !== 4) return base
  if (!candidate.budgetIdentity) throw new Error('程序底图接续候选缺少完整预算身份，请重新校验。')
  return { ...base, schemaVersion: candidate.schemaVersion, ...candidate.budgetIdentity }
}
const candidateIdentity = (candidate: AtomicCandidate) => ({ schemaVersion: candidate.schemaVersion, ...candidate.budgetIdentity })
const stop = (task: TaskSnapshot | null) => !task || isTerminalTask(task.status)
const rowProp = (value: unknown): Prop | null => value && typeof value === 'object' && 'prop' in value ? (value as { prop: Prop | null }).prop : null
const describeProp = (prop: Prop | null) => prop ? `位置 (${prop.positionMm.x}, ${prop.positionMm.y}) mm · 旋转 ${prop.rotationDeg}° · 透明度 ${prop.appearance.opacity}` : '无此物件'
const collectionLabel: Record<string, string> = { props: '独立物件', rooms: '房间', walls: '墙体', vertices: '墙体顶点', openings: '门窗', notes: '主持人文字', regions: '区域/遮罩', terrainAreas: '地形区域', terrainEdges: '地形边界', terrainConnections: '地形连接', paths: '道路/路径', scatterGroups: '散布组', prefabInstances: '组合实例', authoringSources: 'SVG来源', assets: '场景素材', assetBytes: '图片制品', propDefinitions: '固定素材版本', constraints: '场景关系' }
const changeAction = (collection: string | undefined, change: AtomicCandidate['changes'][number]) => collection === 'props'
  ? !rowProp(change.before) ? '新增' : !rowProp(change.after) ? '删除' : '调整'
  : change.before === null ? '新增' : change.after === null ? '删除' : '调整'
for (const [collection, label] of Object.entries({ boundaries: '共享曲线', edgeLooks: '连续边缘', lights: '点光', fogs: '区域雾', filters: '外观滤镜', environment: '全图环境' })) {
  for (const prefix of ['visual.', 'visual.base.', 'visual.base.base.']) collectionLabel[`${prefix}${collection}`] = label
}
const phaseLabel = { layout: '布局与通路', surfaces: '材质', boundaries: '边缘', furnishing: '布景', atmosphere: '环境', review: '复核' }
const requirementLabel = { pending: '待完成', claimed: 'AI 已标记，待人工核对', unsupported: '当前工具不支持' }


/** Server metadata is untrusted: replay against the exact local grant and owned image bytes. */
export default function AiAuthoringPane({ client, connected, task, host, disabled, reasoningEffort, visionEnabled = false, continuationSupported = false, currentAuthoringSupported = false, workflowDiscovery = false, onTask }: Props) {
  const [extended, setExtended] = useState(initialExtendedScope)
  const [recipe, setRecipe] = useState<AuthoringBrief['recipe']>('custom'), [requirements, setRequirements] = useState('')
  const [checks, setChecks] = useState<AuthoringEvidenceCheck[]>([])
  const [useStyle, setUseStyle] = useState(false), [palette, setPalette] = useState('#D9BD83, #67836B, #488B99')
  const [lineWeight, setLineWeight] = useState(20), [textureScale, setTextureScale] = useState(1000), [density, setDensity] = useState(.45), [lightDirection, setLightDirection] = useState(135)
  const [sendVision, setSendVision] = useState(false)
  const disclosureId = useId(), visionHintId = useId()
  const visionFloorSupported = !host || Object.keys(host.project.document.floors).length === 1
  useEffect(() => { if (!visionFloorSupported) setSendVision(false) }, [visionFloorSupported])
  const [prompt, setPrompt] = useState(''), [consent, setConsent] = useState(false), [placing, setPlacing] = useState(false)
  const [targets, setTargets] = useState<string[]>([]), [definitions, setDefinitions] = useState<string[]>([])
  const [opacity, setOpacity] = useState(true), [transform, setTransform] = useState(true), [deleting, setDeleting] = useState(false)
  const [support, setSupport] = useState(''), [busy, setBusy] = useState(false), [activity, setActivity] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [candidate, setCandidate] = useState<AtomicCandidate | null>(null), [reviewed, setReviewed] = useState(false), [regionalBusy, setRegionalBusy] = useState(false)
  const [qualityAcknowledgments, setQualityAcknowledgments] = useState<string[]>([])
  const [pending, setPending] = useState<CreateTaskRequest | null>(null)
  const [adoptionUpdates, setAdoptionUpdates] = useState<PendingAdoptionUpdate[]>([])
  const grants = useRef(new Map<string, AtomicAuthorization>()), lastHost = useRef(host), lastTask = useRef(task), lastClient = useRef(client), candidateRef = useRef(candidate)
  const controller = useRef<AbortController | null>(null), regionalController = useRef<AbortController | null>(null), mounted = useRef(true), serial = useRef(0)
  lastHost.current = host; lastTask.current = task; lastClient.current = client; candidateRef.current = candidate
  const beginActivity = (label: string) => { setBusy(true); setActivity(label); setError('') }
  const finishActivity = () => { setBusy(false); setActivity('') }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; serial.current++; controller.current?.abort(); regionalController.current?.abort(); lastHost.current?.onRegionalPreview(null) } }, [])
  const preview = (next: AtomicCandidate | null) => { setCandidate(next); setReviewed(false); setQualityAcknowledgments([]); lastHost.current?.onPreview(next?.changes.length ? next : null) }
  useEffect(() => {
    if (candidateRef.current) host?.workspace.cancelAtomicCandidate(candidateRef.current)
    controller.current?.abort(); regionalController.current?.abort(); regionalController.current = null; serial.current++; grants.current.clear(); setBusy(false); setActivity(''); setRegionalBusy(false); setPending(null); setAdoptionUpdates(previous => previous.filter(value => value.client === client)); setTargets([]); setDefinitions([]); setConsent(false); setSendVision(false); setChecks([]); setExtended(initialExtendedScope()); preview(null); host?.onRegionalPreview(null)
  }, [host?.project.document.sceneId, host?.sessionKey, host?.baseMapPreview, client])
  const source = host?.baseMapPreview?.continuationSource
  const needsCurrentAuthoring = !!host
  const sourcePolicy = source?.version === 3 ? createContinuationPolicyV2(source.request.profile) : CONTINUATION_POLICY
  const policy = task?.authoring && 'policyHash' in task.authoring ? getBudgetPolicyByHash(task.authoring.policyHash) ?? CONTINUATION_POLICY : sourcePolicy
  const currentBaselineTask = continuationIdentity(task?.authoring)?.schemaVersion === 4
    && task?.authoring && 'policyHash' in task.authoring && task.authoring.policyHash === CONTINUATION_POLICY.policyHash
  const head = task?.authoring ? `${task.id}:${task.generation}:${task.authoring.draftRevision}:${task.authoring.contentHash}:${canonicalJson(budgetFields(task.authoring))}` : ''
  const fetchPreview = async (reattach = false, allowEmpty = false) => {
    const active = lastClient.current, selected = lastTask.current, local = lastHost.current
    if (!active || !selected?.authoring || !local || !hasReviewableDraftRevision(selected.authoring) && !allowEmpty) return
    controller.current?.abort(); const abort = new AbortController(), current = ++serial.current; controller.current = abort
    const valid = () => mounted.current && !abort.signal.aborted && current === serial.current && lastClient.current === active && lastTask.current?.id === selected.id && lastTask.current?.generation === selected.generation && lastTask.current?.authoring?.contentHash === selected.authoring?.contentHash
      && sameBudgetIdentity(selected.authoring, lastTask.current.authoring) && lastHost.current?.project.document.sceneId === local.project.document.sceneId && lastHost.current?.baseMapPreview === local.baseMapPreview
    beginActivity('正在读取服务器草稿并在本机重放校验…'); let received = false
    try {
      const draft = await active.draft(selected.id, abort.signal, continuationIdentity(selected.authoring)?.schemaVersion ?? 1)
      if (!valid()) return
      if (!sameBudgetIdentity(selected.authoring, draft.state) || draft.state.contentHash !== selected.authoring!.contentHash || draft.state.draftRevision !== selected.authoring!.draftRevision) throw new Error('草稿或预算账本已变化，请刷新后重新校验。')
      let grant = grants.current.get(draft.start.seed)
      if (reattach) { grant = await local.workspace.reattachAtomic(draft.start); grants.current.set(draft.start.seed, grant) }
      if (!grant) { preview(null); setNotice('此任务尚未绑定当前本机基线。请明确重新绑定并校验；主工程有新修改时会拒绝旧基线采用。'); return }
      received = true
      const next = await local.workspace.prepareAtomicCandidate(grant, draft, { signal: abort.signal, allowEmpty })
      if (!valid()) { local.workspace.cancelAtomicCandidate(next); return }
      preview(next); setNotice(`本机重放及实际素材校验通过：草稿 ${next.draftRevision}，${next.changes.length} 件差异。`)

    } catch (failure) { if (valid()) { preview(null); setError(message(failure)); if (received && selected.status === 'waiting_browser') void active.validateDraft(selected.id, { expectedGeneration: selected.generation, draftRevision: selected.authoring!.draftRevision, contentHash: selected.authoring!.contentHash, ...budgetFields(selected.authoring), valid: false }).then(value => { if (valid()) onTask(value, active) }).catch(() => undefined) } }
    finally { if (mounted.current && current === serial.current) finishActivity() }
  }
  const regionArtifact = task?.tools.map(tool => { try { return RegionSceneCandidateToolOutputSchema.safeParse(JSON.parse(tool.output)) } catch { return { success: false } as const } }).filter(value => value.success).at(-1)?.data
  const fetchRegionalPreview = async () => {
    const active = lastClient.current, selected = lastTask.current, local = lastHost.current
    if (!active || !selected?.authoring || !local || local.project.document.mapMode !== 'regional' || regionalBusy || !candidate || !regionArtifact
      || selected.authoring.contentHash !== candidate.contentHash || selected.authoring.draftRevision !== candidate.draftRevision
      || !['ready', 'completed'].includes(selected.status) || regionArtifact.atContentHash !== candidate.contentHash || regionArtifact.atDraftRevision !== candidate.draftRevision) return
    regionalController.current?.abort()
    const abort = new AbortController(); regionalController.current = abort
    const valid = () => mounted.current && !abort.signal.aborted && regionalController.current === abort
      && lastClient.current === active && lastTask.current?.id === selected.id && lastTask.current?.generation === selected.generation
      && lastTask.current?.authoring?.contentHash === selected.authoring?.contentHash && lastHost.current?.project.document.sceneId === local.project.document.sceneId
    setRegionalBusy(true); setError(''); local.onCritical(true)
    try {
      const draft = await active.draft(selected.id, abort.signal, continuationIdentity(selected.authoring)?.schemaVersion ?? 1), scope = draft.start.scope.scene
      if (!valid()) return
      if (!scope || draft.state.contentHash !== candidate.contentHash || draft.state.draftRevision !== candidate.draftRevision) throw new Error('区域候选已过期，请重新生成当前草稿候选。')
      const scopeHash = sha256Text(canonicalJson(scope))
      if (scopeHash !== regionArtifact.scopeHash) throw new Error('当前任务授权范围已变化，必须重新生成区域候选。')
      const response = await active.regionSceneCandidate(selected.id, { candidateId: regionArtifact.candidateId, candidateHash: regionArtifact.candidateHash, atContentHash: regionArtifact.atContentHash, draftRevision: regionArtifact.atDraftRevision, scopeHash }, abort.signal)
      if (!valid()) return
      if (response.scopeHash !== scopeHash || canonicalJson(response.scope) !== canonicalJson(scope)) throw new Error('区域候选授权范围与当前任务不一致。')
      const sceneBase = await createRefinedBlankProject('coast', { title: '区域下钻材质基线', widthMm: 24_000, heightMm: 18_000, preset: 'narrative', gridVisible: false, sceneId: runtime.ids.nextId() }, abort.signal)
      if (!valid()) return
      const preview = await local.workspace.previewRegionalAiDrillDown(candidate, sceneBase, response.result, { signal: abort.signal })
      if (!valid()) { local.workspace.cancelRegional(preview); return }
      local.onRegionalPreview(preview); setNotice('区域 AI 候选已在本机完整重放并物化；请在区域面板核对后独立保存。')
    } catch (failure) { if (valid()) setError(message(failure)) }
    finally { if (regionalController.current === abort) { regionalController.current = null; setRegionalBusy(false); local.onCritical(false) } }
  }
  useEffect(() => { regionalController.current?.abort(); regionalController.current = null; setRegionalBusy(false); setCandidate(null); setReviewed(false); if (head) void fetchPreview(false, !!regionArtifact); else { controller.current?.abort(); serial.current++; setBusy(false); lastHost.current?.onPreview(null); lastHost.current?.onRegionalPreview(null) } }, [head, client, !!regionArtifact])
  // Waiting may arrive after the last draft event, without changing the draft head.
  useEffect(() => {
    if (task?.status !== 'waiting_browser' || !candidate || !hasReviewableDraftRevision(candidate) || candidate.reviewOnly || !candidate.operationCost || !client || candidate.generation !== task.generation || candidate.contentHash !== task.authoring?.contentHash || !sameBudgetIdentity(candidateIdentity(candidate), task.authoring)) return
    const abort = new AbortController()
    void client.validateDraft(task.id, { ...stamp(candidate), valid: true }, abort.signal).then(value => { if (!abort.signal.aborted && lastTask.current?.id === value.id) onTask(value, client) }).catch(failure => { if (!abort.signal.aborted) setError(message(failure)) })
    return () => abort.abort()
  }, [task?.status, candidate])
  const start = async (retry?: CreateTaskRequest) => {
    const local = lastHost.current, active = lastClient.current
    if (!local || !active || busy || disabled || !stop(lastTask.current) || !retry && (!consent || !local.canPrepare())) return
    beginActivity(retry ? '正在按原请求 ID 重试草稿任务…' : '正在校验授权与工程基线，并创建隔离草稿…'); const current = ++serial.current, abort = new AbortController(); controller.current = abort
    const valid = () => mounted.current && current === serial.current && !abort.signal.aborted && lastHost.current?.project.document.sceneId === local.project.document.sceneId && lastHost.current?.baseMapPreview === local.baseMapPreview && lastClient.current === active
    try {
      let payload = retry
      if (needsCurrentAuthoring && !currentAuthoringSupported) throw new Error('当前连接未明确支持此完整工程的 AI 合同；请更新后端并重新连接。')
      if (local.baseMapPreview && (!continuationSupported || !local.canPrepare())) throw new Error('当前连接尚未支持此程序底图的接续策略，或底图已变化。底图仍可独立采用。')
      if (retry?.authoring && isClassifiedAuthoring(retry.authoring) && retry.authoring.source.version !== 4
        && retry.authoring.source.projectHash !== local.baseMapPreview?.continuationSource?.projectHash) throw new Error('原程序底图已不可用，请先查询原任务；不会创建新请求。')
      if (!payload) {
        const floorId = local.project.document.userLayers[local.layerId]?.floorId ?? Object.keys(local.project.document.floors)[0], [kind, ...parts] = support.split(':')
        const operations: AuthoringScope['operations'] = [...(transform ? ['transform' as const] : []), ...(opacity ? ['opacity' as const] : []), ...(deleting ? ['delete' as const] : []), ...(placing ? ['place' as const] : [])]
        if (placing && (!parts.length || !definitions.length)) throw new Error('请明确选择放置表面和允许使用的素材。')
        const scope = { ...extendedAuthoringScope(extended, local.project, floorId, local.layerId, definitions, needsCurrentAuthoring),
          ...(local.baseMapPreview || needsCurrentAuthoring ? { artwork: null, ...(!needsCurrentAuthoring ? { visual: null } : {}) } : {}),
          targetIds: targets, operations, placement: placing ? { floorId, layerId: local.layerId, supportRef: { kind: kind as 'floor' | 'room' | 'terrainArea', id: parts.join(':') }, boundsMm: extended.bounds ?? resolveFloorOutput(local.project.document, floorId).boundsMm, definitionIds: definitions } : null }
        const items = requirements.split('\n').map(value => value.trim()).filter(Boolean)
        const brief = items.length ? AuthoringBriefSchema.parse({ recipe, requirements: items, ...(checks.length ? { checks } : {}), ...(useStyle ? { style: { palette: palette.split(',').map(value => value.trim()), lineWeightMm: lineWeight, textureScaleMm: textureScale, detailDensity: density, lightDirectionDeg: lightDirection } } : {}) }) : undefined
        if ((useStyle || checks.length) && !items.length) throw new Error('使用风格参数或可核对目标时，请填写至少一项制作要求。')
        const grant = local.baseMapPreview
          ? await local.workspace.authorizeBaseMapAtomic(local.baseMapPreview, scope as AuthoringScope, brief, needsCurrentAuthoring ? { authoringVersion: 4 } : undefined)
          : needsCurrentAuthoring ? await local.workspace.authorizeCurrentAtomic(scope as CurrentAuthoringScope, brief) : await local.workspace.authorizeAtomic(scope as AuthoringScope, brief)
        grants.current.clear(); grants.current.set(grant.start.seed, grant)
        const preservation = isClassifiedAuthoring(grant.start) ? grant.start.source.preservation : null
        const currentSceneId = preservation ? preservation.sceneId : grant.currentSceneId, currentRevision = preservation ? preservation.revision : grant.currentRevision
        if (currentSceneId !== null && currentRevision === null) throw new Error('原工程的保全修订不完整，请重新准备底图。')
        payload = { schemaVersion: 1, clientRequestId: crypto.randomUUID(), prompt, context: currentSceneId === null ? null : { sceneId: currentSceneId, revision: currentRevision!, audience: 'public' }, authoring: grant.start, ...(reasoningEffort ? { reasoningEffort } : {}), ...(workflowDiscovery ? { workflow: workflowBinding('sceneweave-scene-edit') } : {}) }
        if (sendVision) {
          if (!visionEnabled) throw new Error('当前渠道尚未启用图片输入，可继续使用结构诊断。')
          if (!scope.visual && !scope.scene && !scope.artwork && !scope.placement) throw new Error('发送截图前，请在视觉、场景、素材或放置工具中明确授权矩形范围。')
          payload.vision = await renderPublicVision(local.project, extended.bounds ?? resolveFloorOutput(local.project.document, floorId).boundsMm, abort.signal,
            { draftRevision: 0, contentHash: grant.start.baseContentHash })
          local.workspace.assertCheckpoint(grant.checkpoint)
        }
      }
      if (!valid()) return
      setPending(payload)
      const value = await active.create(payload, abort.signal, () => {
        if (!valid()) throw new DOMException('Aborted', 'AbortError')
        const grant = payload.authoring && grants.current.get(payload.authoring.seed)
        if (!grant) throw new AiClientError('stale_baseline', '当前本机授权已失效；请查询原任务或重新基于当前工程授权。')
        try { local.workspace.assertCheckpoint(grant.checkpoint) }
        catch { throw new AiClientError('stale_baseline', '能力检查期间工程已变化，本次请求尚未发送；请基于当前工程重新授权。') }
      })
      if (valid()) { setPending(null); setSendVision(false); onTask(value, active); setNotice('独立草稿任务已创建。模型步骤不会写入主工程。') }
    } catch (failure) { if (valid()) { setError(message(failure)); if (failure instanceof AiClientError && failure.requestState === 'not_sent') { setPending(null); setNotice('请求尚未发送。原工程与合法底图保留。') } else setNotice('创建结果不明时，保留同一请求重试或查询最近任务；不会自动再调用模型。') } }
    finally { if (mounted.current && current === serial.current) finishActivity() }
  }
  const pendingAdoption = adoptionUpdates.find(value => value.taskId === task?.id && value.client === client)
  const canAdopt = task?.status === 'ready' && !!task.authoring && !task.authoring.claim && !pendingAdoption && !!candidate
    && !disabled && !busy && reviewed && !candidate.reviewOnly && !!candidate.changes.length && !!candidate.operationCost
    && candidate.taskId === task.id && candidate.generation === task.generation && candidate.draftRevision === task.authoring.draftRevision
    && candidate.contentHash === task.authoring.contentHash && sameBudgetIdentity(candidateIdentity(candidate), task.authoring)
    && host?.workspace.getAtomicCandidateStatus(candidate) === 'active'
    && assetQualityAcknowledgmentsComplete(candidate.assetQuality, qualityAcknowledgments)
  const syncAdoption = async (value: AdoptionUpdate) => {
    const { taskId, claim, client: active } = value
    const matches = (item: PendingAdoptionUpdate) => item.client === active && item.taskId === taskId && item.claim.claimId === claim.claimId
    setAdoptionUpdates(previous => [...previous.filter(item => !matches(item)), { ...value, sending: true }])
    try {
      let updated: TaskSnapshot
      if (value.kind === 'confirm') {
        updated = await active.appliedDraft(taskId, { ...claim, sceneId: value.sceneId, revision: value.revision })
        if (updated.status !== 'applied') throw new Error('服务器尚未确认采用结果。')
      } else {
        try { updated = await active.releaseDraft(taskId, claim) }
        catch (error) {
          // A lost reply may already have ended this exact attempt.
          updated = await active.snapshot(taskId, undefined, continuationIdentity(claim)?.schemaVersion ?? 1)
          if (updated.authoring?.claim?.claimId === claim.claimId) throw error
        }
      }
      if (lastClient.current === active && lastTask.current?.id === updated.id) onTask(updated, active)
      setAdoptionUpdates(previous => previous.filter(item => !matches(item)))
    } catch {
      setAdoptionUpdates(previous => previous.map(item => matches(item) ? { ...item, sending: false } : item))
    }
  }
  const adopt = async () => {
    if (!host || !client || !candidate || !canAdopt) return
    const selected = candidate, active = client, local = host, claim: DraftClaim = { ...stamp(selected), claimId: crypto.randomUUID() }
    const attempt = { taskId: selected.taskId, claim, client: active }
    beginActivity('正在保护当前工程并一次采用 AI 草稿…')
    local.onCritical(true)
    let committed = false, claimAttempted = false
    try {
      const result = await local.workspace.adoptAtomicCandidate(selected, { qualityAcknowledgments, claim: () => {
        claimAttempted = true
        return active.claimDraft(selected.taskId, claim)
      } })
      committed = true
      void syncAdoption({ ...attempt, kind: 'confirm', sceneId: selected.project.document.sceneId, revision: result.revision })
      preview(null)
      local.onAdopted()
      await result.save
      setNotice(`已作为一次事务采用到 r${result.revision}，保护快照和保存已完成。`)
    } catch (failure) {
      setError(committed ? `地图已应用草稿，撤销和保护点仍可用。保存未完成：${message(failure)}` : message(failure))
      if (!committed && claimAttempted) {
        setNotice('这次采用未修改本机地图。重新检查草稿后可以再尝试。')
        setReviewed(false)
        local.onPreview(null)
        void syncAdoption({ ...attempt, kind: 'release' })
      }
    } finally { finishActivity(); local.onCritical(false) }
  }
  const finishPaused = async () => {
    if (!client || !candidate || !hasReviewableDraftRevision(candidate) || candidate.reviewOnly || !candidate.operationCost || !task || !(['paused', 'failed'].includes(task.status) || task.status === 'cancelled' && continuationIdentity(task.authoring)?.schemaVersion === 4) || task.authoring?.claim || busy || disabled) return
    const active = client, selected = task, checked = candidate
    beginActivity('正在结束生成并确认当前草稿可供审阅…')
    try {
      const updated = await active.validateDraft(selected.id, { ...stamp(checked), valid: true })
      if (lastClient.current === active && lastTask.current?.id === selected.id) { onTask(updated, active); setNotice('已结束生成，当前有效草稿可审阅采用；没有发起新的模型请求。') }
    } catch (failure) { setError(message(failure)) } finally { finishActivity() }
  }
  const recoverInterruptedAdoption = () => {
    const claim = task?.authoring?.claim
    if (!client || !task || task.status !== 'paused' || !claim || pendingAdoption || busy || disabled) return
    setError('')
    void syncAdoption({ kind: 'release', taskId: task.id, client, claim: { expectedGeneration: claim.generation,
      draftRevision: claim.draftRevision, contentHash: claim.contentHash, claimId: claim.claimId, ...budgetFields(claim) } })
  }
  const backup = async () => {
    if (!candidate || busy) return
    beginActivity('正在准备完整草稿备份…')
    try {
      const bytes = await exportProject(toBundle(candidate.project), validation)
      const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'application/octet-stream' })), anchor = document.createElement('a')
      anchor.href = url; anchor.download = 'sceneweave-ai-draft.sceneweave'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 30000)
      setNotice('已下载完整草稿备份；通过普通导入打开为独立副本。')
    } catch (failure) { setError(message(failure)) } finally { finishActivity() }
  }
  const scene = host?.project.document, available = scene ? Object.values(scene.propDefinitions).filter(definition => !definition.tags.includes('sceneweave:retained-appearance')) : []
  const unsupportedSurfaceBaseMap = !!host?.baseMapPreview && Object.keys(host.project.document.surfaceRules).length > 0
  let draftStatus: string | undefined
  if (unsupportedSurfaceBaseMap) draftStatus = '此底图包含连续地表或成片植被规则。可回到工程面板直接采用底图。'
  else if (!connected) draftStatus = '连接 AI 后端后可检查草稿支持。'
  else if (!client) draftStatus = '当前后端未开放场景草稿。'
  else if (!host) draftStatus = '打开工程后可设置草稿授权范围。'
  else if (!currentAuthoringSupported || (host.baseMapPreview && !continuationSupported)) draftStatus = '当前后端未声明此工程所需的草稿协议、工程版本和预算支持。'
  const whole = scene ? Object.values(scene.props).filter(prop => prop.visibility === 'public' && !Object.values(scene.prefabInstances).some(group => Object.values(group.members).some(member => member.propId === prop.id)) && !Object.values(scene.scatterGroups).some(group => Object.values(group.members).some(member => member.propId === prop.id))).map(prop => prop.id) : []
  const toggleDefinition = (id: string) => setDefinitions(values => values.includes(id) ? values.filter(value => value !== id) : [...values, id])
  const claimRecovery = task?.authoring?.claim && task.status !== 'applied' && !pendingAdoption && !busy && (
    task.status === 'paused' ? <>
      <p>上次采用结果未确认。请先核对地图。若地图已应用这些修改，请保留任务。</p>
      <button disabled={disabled} onClick={recoverInterruptedAdoption}>地图未应用这些修改，恢复草稿审阅</button>
    </> : <p>服务器仍在等待采用结果。可以继续查看地图，稍后刷新任务。</p>
  )
  const feedback = <>
    {busy && activity && <p className="ai-operation-status" role="status" aria-label="AI 草稿操作状态" aria-live="polite" aria-atomic="true">{activity}</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="ai-error">{error}</p>}
  </>
  const hasScope = !!(targets.length || placing || extended.scene || extended.artwork || extended.visual)
  return <section className="ai-authoring" aria-label="AI 场景草稿">
    <h3>{unsupportedSurfaceBaseMap ? '程序底图暂不支持 AI 接续' : host?.baseMapPreview ? '在程序底图上继续修改' : '场景草稿'}</h3>
    {draftStatus && <p className="ai-muted" role="status">{draftStatus}</p>}
    {!candidate && feedback}
    {task?.authoring && <><p>草稿 {task.authoring.draftRevision} · {currentBaselineTask && 'budget' in task.authoring ? `当前工程实际操作 ${task.authoring.operationCost}/${AUTHORING_LIMITS.operations} · 最终采用 ${task.authoring.budget.finalAdoptionCost}/${AUTHORING_LIMITS.operations}` : 'budget' in task.authoring ? `生成 ${task.authoring.budget.generationCost}/${policy.generationTargets} · AI ${task.authoring.budget.aiCost}/${policy.aiTargets} · 最终采用 ${task.authoring.budget.finalAdoptionCost}/${policy.finalAdoptionTargets}` : `实际操作 ${task.authoring.operationCost}/${AUTHORING_LIMITS.operations}`} · 改动目标 {task.authoring.changedIds.length} 件。主工程只在最终采用时改变。</p>
      {'closeout' in task.authoring && task.authoring.closeout && <div className="ai-closeout" aria-label="AI 预算收束"><strong>{task.authoring.closeout.reviewable ? '已保留可供本机校验的合法草稿' : '已保留任务检查点'}</strong><p>收束原因：{({ time: '执行时间', request_budget: '模型请求预算', tool_budget: '工具调用预算', operation_budget: '实际操作预算', work_budget: '实际计算预算', completed: '本轮生成结束', cancelled: '用户取消' } as const)[task.authoring.closeout.reason]}；剩余实际操作 {task.authoring.closeout.remainingOperations}、模型请求 {task.authoring.closeout.remainingModelRequests}、工具调用 {task.authoring.closeout.remainingToolCalls}。</p><p>付费请求结果：{({ not_sent: '尚未发送', finished: '已结束', unknown: '未知，不会自动重发' } as const)[task.authoring.closeout.requestOutcome]}。本机重放和真实资源检查通过后，可检查差异、备份或保护当前并一次采用。</p><ol>{task.authoring.closeout.requirements.map(item => <li key={item.index}>清单第 {item.index + 1} 项：{({ pending: '待完成', claimed: 'AI 已声明，待核对', unsupported: '暂不支持', needs_human_review: '待人工核对' } as const)[item.status]}</li>)}</ol><small>外观仍未确认；收束与结构检查均不代表视觉验收或采用。</small></div>}
      {task.authoring.plan && <div aria-label="AI 制作进度"><p>当前阶段：{phaseLabel[task.authoring.plan.phase]}。清单状态来自 AI 的工具记录，画面效果仍需人工核对。</p><ol>{task.authoring.plan.requirements.map(item => <li key={item.index}>清单第 {item.index + 1} 项 · {requirementLabel[item.state]}{item.note && <p>{item.note}</p>}{!!item.evidenceIds.length && <small>关联 {item.evidenceIds.length} 项对象或素材</small>}</li>)}</ol></div>}
      <button type="button" className="ai-primary" disabled={!client || !host || busy || disabled || pendingAdoption?.kind === 'release' && pendingAdoption.sending || !hasReviewableDraftRevision(task.authoring) && !regionArtifact}
        onClick={() => void fetchPreview(true, !!regionArtifact)}>重放校验并审阅</button>
      {candidate && <WorkspaceReview kind="ai">
        <section className="ai-conversation workspace-review-panel" aria-label="AI 草稿审阅">
          {feedback}
          <div className="ai-authoring">
            <div className="workspace-review-body">
              <h3>AI 草稿 · 当前修改</h3>
              <p>本机完整校验通过，读依赖 {candidate.readIds.length} 项，写目标 {candidate.writeIds.length} 项。</p>
              <AssetQualityReview resources={candidate.project.resources} assessments={candidate.assetQuality} acknowledgedKeys={qualityAcknowledgments}
                onAcknowledgedKeysChange={setQualityAcknowledgments} disabled={busy || disabled}/>
              <ul aria-label="AI 草稿差异">{candidate.changes.map(change => {
                const collection = change.collection ?? 'props', prop = rowProp(change.after) ?? rowProp(change.before), action = changeAction(collection, change)
                return <li key={`${collection}:${change.id}`}>
                  <strong>{collectionLabel[collection] ?? collection} · {prop?.definitionRef ? candidate.project.document.propDefinitions[prop.definitionRef.id]?.name ?? '物件' : change.id} · {action}</strong>
                  {collection === 'props' && <><p>原：{describeProp(rowProp(change.before))}</p><p>新：{describeProp(rowProp(change.after))}</p></>}
                  <p>变化字段：{change.fields.join('、') || '关系'}</p>
                  <details><summary>对象 ID 与完整差异</summary><small>{change.id}</small><pre>{JSON.stringify({ before: change.before, after: change.after }, null, 2)}</pre></details>
                </li>
              })}</ul>
            </div>
            <div className="workspace-review-actions">
              <button type="button" disabled={busy} onClick={() => void backup()}>下载完整草稿备份</button>
              {(['paused', 'failed'].includes(task.status) || task.status === 'cancelled' && continuationIdentity(task.authoring)?.schemaVersion === 4) && !task.authoring.claim &&
                <button type="button" disabled={disabled || busy} onClick={() => void finishPaused()}>结束生成并审阅当前草稿</button>}
              <label className="ai-check">
                <input type="checkbox" checked={reviewed} disabled={busy} onChange={e => setReviewed(e.target.checked)}/>
                已检查范围和差异，采用前创建保护快照
              </label>
              <button type="button" className="ai-primary" disabled={!canAdopt} onClick={() => void adopt()}>采用草稿</button>
              {claimRecovery}
              <button type="button" disabled={busy || !!task.authoring.claim} onClick={() => { host?.workspace.cancelAtomicCandidate(candidate); preview(null); setNotice('暂不采用此草稿。任务继续保留，可重新绑定并校验后审阅。') }}>暂不采用此草稿</button>
            </div>
          </div>
        </section>
      </WorkspaceReview>}
      {regionArtifact && task?.authoring && host && <div className="ai-region-candidate"><p>模型准备了独立区域下钻候选 · {regionArtifact.selectionMm.width / 1000} × {regionArtifact.selectionMm.height / 1000} m · 展开 {regionArtifact.actualOperationCost}/256</p><button disabled={disabled || regionalBusy || !candidate || !['ready', 'completed'].includes(task.status) || host.project.document.mapMode !== 'regional' || candidate.contentHash !== regionArtifact.atContentHash || candidate.draftRevision !== regionArtifact.atDraftRevision} onClick={() => void fetchRegionalPreview()}>{regionalBusy ? '正在本机验证完整候选…' : '取回并审阅独立区域候选'}</button><p>候选由本机按当前公开授权范围重放；完整制品会验证来源、资源、许可和实际几何，确认后才保存为独立工程。</p></div>}
      {!candidate && claimRecovery}
    </>}
    {adoptionUpdates.filter(value => value.client === client).map(value => <div key={value.claim.claimId}>
      <p role="status">{value.kind === 'confirm'
        ? value.sending ? '正在向服务器确认采用结果。' : `草稿已在 r${value.revision} 应用。服务器尚未确认这次操作，重试只同步结果。`
        : value.sending ? '正在恢复草稿审阅。' : '草稿仍保留。服务器暂未确认上次采用已经结束。'}</p>
      {!value.sending && <button disabled={busy} onClick={() => void syncAdoption(value)}>{value.kind === 'confirm' ? '重试确认采用结果' : '重试恢复草稿审阅'}</button>}
    </div>)}
    {host && <details className="ai-authoring-form" open={!!pending || connected && !task?.authoring}>
      <summary>新建草稿</summary>
      <div className="ai-detail-body">
        {!unsupportedSurfaceBaseMap && <p className="ai-muted">{host.baseMapPreview
          ? 'AI 可在明确授权内调整底图的公开物件与地形。失败或取消时底图仍可独立采用。审阅后保护原工程并一次打开新工程。'
          : '在授权范围内创建草稿。本机校验通过后，可审阅差异、保护当前工程并一次采用。'}</p>}
        <label>草稿要求
          <textarea aria-label="AI 草稿要求" rows={2} value={prompt} onChange={e => setPrompt(e.target.value)}
            placeholder="例如：把选中的椅子向右移动500毫米，并将透明度改为0.8。"/>
        </label>
        <label>场景类型
          <select aria-label="AI 场景类型" value={recipe} onChange={e => setRecipe(e.target.value as AuthoringBrief['recipe'])}>
            <option value="custom">自定义</option>
            <option value="beach">海岸</option>
            <option value="island">岩岛</option>
            <option value="interior">室内</option>
          </select>
        </label>
        <label>制作清单（每行一项，最多16项）
          <textarea aria-label="AI 制作清单" rows={2} value={requirements} onChange={e => setRequirements(e.target.value)}
            placeholder={'保留六米活动区\n沿岸布置三组可单独编辑的礁石\n上方入口保持通畅'}/>
        </label>
        <div className="ai-actions">
          <button type="button" disabled={busy || disabled} onClick={() => setTargets([...host.selectedIds])}>使用画布选中对象</button>
          <small>已选 {targets.length} 件物件</small>
        </div>
        {!hasScope && <small>选择画布对象，或展开下方设置以授权场景创作。</small>}
        <details className="workspace-advanced">
          <summary>精细风格与授权范围</summary>
          <div className="ai-detail-body">
            <div className="ai-actions">
              <button type="button" disabled={busy || disabled} onClick={() => setTargets(whole)}>授权全部独立公开物件</button>
              <button type="button" disabled={busy || disabled} onClick={() => setTargets([])}>清空对象范围</button>
            </div>
            <p>已授权 {targets.length} 件：{targets.join('、') || '无现存对象'}。秘密、组合/散布成员、锁定及带注记/路径依赖的对象会整笔拒绝。</p>
            <div className="ai-actions">
              <label className="ai-check"><input type="checkbox" checked={transform} onChange={e => setTransform(e.target.checked)}/>移动 / 旋转</label>
              <label className="ai-check"><input type="checkbox" checked={opacity} onChange={e => setOpacity(e.target.checked)}/>透明度</label>
              <label className="ai-check"><input type="checkbox" checked={deleting} onChange={e => setDeleting(e.target.checked)}/>允许删除</label>
            </div>
            <label className="ai-check"><input type="checkbox" checked={placing} onChange={e => setPlacing(e.target.checked)}/>允许使用明确素材放置新物件</label>
            {placing && <>
              <label>放置表面
                <select aria-label="AI 放置表面" value={support} onChange={e => setSupport(e.target.value)}>
                  <option value="">请选择</option>
                  {Object.keys(scene?.floors ?? {}).map(id => <option key={id} value={`floor:${id}`}>Floor · {scene?.floors[id].name}</option>)}
                  {Object.values(scene?.rooms ?? {}).map(room => <option key={room.id} value={`room:${room.id}`}>房间 · {room.id}</option>)}
                  {Object.values(scene?.terrainAreas ?? {}).map(area => <option key={area.id} value={`terrainArea:${area.id}`}>地形 · {area.id}</option>)}
                </select>
              </label>
              <p>当前图层 {host.layerId}；放置限制为当前导出范围 {scene?.exportBoundsMm.width} × {scene?.exportBoundsMm.height} mm。只接受公开支撑与完整几何。</p>
            </>}
            {(placing || extended.scene || extended.visual) && <details className="workspace-inline-help">
              <summary>授权本工程素材（{definitions.length}）</summary>
              <div className="ai-detail-body">
                <button type="button" disabled={busy || disabled} onClick={() => setDefinitions(available.map(value => value.id))}>授权本工程全部物件素材</button>
                {available.map(definition => <label className="ai-check" key={definition.id}>
                  <input type="checkbox" checked={definitions.includes(definition.id)} onChange={() => toggleDefinition(definition.id)}/>{definition.name}
                </label>)}
              </div>
            </details>}
            <AiScopeFields value={extended} onChange={setExtended} project={host.project}
              floorId={host.project.document.userLayers[host.layerId]?.floorId ?? Object.keys(host.project.document.floors)[0]}
              selectedIds={host.selectedIds} disabled={busy || disabled} baseMapContinuation={!!host.baseMapPreview} currentAuthoring={needsCurrentAuthoring}/>
            <label className="ai-check"><input type="checkbox" checked={useStyle} onChange={e => setUseStyle(e.target.checked)}/>使用明确风格参数</label>
            {useStyle && <>
              <label>配色（十六进制，用逗号分隔）<input aria-label="AI 风格配色" value={palette} onChange={e => setPalette(e.target.value)}/></label>
              <div className="ai-style-fields">
                {([['线条毫米', lineWeight, setLineWeight], ['纹理毫米', textureScale, setTextureScale], ['细节密度', density, setDensity], ['光照方向', lightDirection, setLightDirection]] as const)
                  .map(([label, value, setter]) => <label key={label}>{label}
                    <input type="number" aria-label={`AI ${label}`} value={value} step={label === '细节密度' ? .05 : 1} onChange={e => setter(Number(e.target.value))}/>
                  </label>)}
              </div>
            </>}
            <p className="ai-muted">AI 按布局、材质、边缘、布景、环境、复核分阶段工作；文字目标的美术效果仍需人工核对。</p>
            <details className="workspace-inline-help">
              <summary>可核对目标</summary>
              <AiBriefChecks value={checks} onChange={setChecks} project={host.project} bounds={extended.bounds ?? host.project.document.exportBoundsMm}
                definitionIds={definitions} materialIds={extended.materials} disabled={busy || disabled}/>
            </details>
          </div>
        </details>
        <div className="ai-disclosure">
          <p id={disclosureId}>发送范围：自有后端接收本次要求、完整工程元数据（含主持人字段）及授权范围，用于完整校验；除另行勾选的公开截图外，不发送图片字节；不发送历史快照。模型仅接收授权公开对象、必要支撑几何、授权素材名称/标签/尺寸及工具结果。任务保留七日，可删除。{(host.baseMapPreview || needsCurrentAuthoring) && '删除任务正文后，不含对话与工程正文的流程防重置摘要仍保留至七日到期。'}</p>
          <label className="ai-check">
            <input type="checkbox" aria-describedby={disclosureId} checked={consent} onChange={e => setConsent(e.target.checked)}/>
            同意向自有后端发送上述完整元数据，并向模型发送授权的公开内容
          </label>
          <label className="ai-check">
            <input type="checkbox" aria-label="AI 发送公开截图" aria-describedby={visionHintId} checked={sendVision}
              disabled={!visionEnabled || !visionFloorSupported || busy || disabled} onChange={e => setSendVision(e.target.checked)}/>
            另行同意把明确范围的实际玩家画面发送给模型供应商（本次最多768像素，任务累计最多4张）
          </label>
          <p id={visionHintId} className="ai-muted">{!visionFloorSupported ? '截图复核当前支持单楼层工程。' : visionEnabled ? '截图用于复核当前草稿，经过玩家秘密过滤并绑定当前工程修订。截图随任务在自有后端保留七日，可删除。' : '截图复核需后端支持视觉输入和复核协议。'}</p>
        </div>
        <small>{host.baseMapPreview ? `程序底图接续：生成最多 ${sourcePolicy.generationTargets}，AI 最多 ${sourcePolicy.aiTargets} 个语义目标，最终一次采用最多 ${sourcePolicy.finalAdoptionTargets}；完整账本保留。` : needsCurrentAuthoring ? '当前完整工程：最多16轮模型请求、64次工具、累计300秒；全部实际操作仍计入本次256上限，分阶段执行不会扩大额度。' : '固定技能 v1：独立物件 / 完整场景 / SVG与同化 / 视觉创作 · 最多16轮模型请求、64次工具、累计300秒、256条实际操作。'}</small>
        {pending ? <div className="ai-actions">
          <button type="button" disabled={busy || disabled || !client} onClick={() => void start(pending)}>重试同一草稿请求</button>
          <button type="button" disabled={busy} onClick={() => { setPending(null); setNotice('已停止本地重试，请查询服务器任务确认创建结果。') }}>停止草稿重试</button>
        </div> : <button type="button" className="ai-primary"
          disabled={!client || disabled || busy || needsCurrentAuthoring && !currentAuthoringSupported || !!host.baseMapPreview && !continuationSupported || !stop(task) || !consent || !prompt.trim() || utf8Size(prompt) > AI_LIMITS.promptBytes || !hasScope}
          onClick={() => void start()}>{host.baseMapPreview ? '创建底图 AI 接续任务' : '创建场景草稿'}</button>}
      </div>
    </details>}
  </section>
}
