import type { SizeMm } from '../../shared/model/scene'
import { WorkspaceReview } from '../workspace/WorkspacePresentation'
import { useId, useState } from 'react'
import type { MixedPreview } from '../../application/workspace/workspace'
import GenerationParameterAssistant from './GenerationParameterAssistant'
import ForestLoopAssistant, { type RunForestLoop } from './ForestLoopAssistant'
import { parseSemanticGenerationRequest, type SemanticGenerationRequest } from '../../shared/generation/semantic-request'
import WorkflowGuide from './WorkflowGuide'
import type { AiConnection } from './AiConversationPanel'
import './terrain-generation.css'
import './volcano-generation.css'

import type { MixedGenerationUiRequest } from '../../application/workspace/generation-intent.js'
import { MIXED_VOLCANO_LAYOUT_VERSION } from '../../shared/generation/domains/mixed/contracts.js'
export type { MixedGenerationUiRequest } from '../../application/workspace/generation-intent.js'
const initial = (): MixedGenerationUiRequest => ({ title: '林中驿站', environment: 'forest', widthMm: 40000, heightMm: 32000, seed: 'mixed-1', roomCount: 1, purpose: '驿站休息室', furniture: true, vegetationMultiplier: 1, algorithmVersion: 19, woodlandDistribution: 'auto' })

export default function MixedGenerationPanel({ busy, disabled, error, candidate, dirty, canvasSize, onGenerate, onAdopt, onCancel, onChange, aiConnection = null, onRunForestLoop }: {
  busy: boolean; disabled: boolean; error: string | null; candidate: MixedPreview | null; dirty: boolean; canvasSize?: SizeMm
  aiConnection?: AiConnection | null
  onRunForestLoop?: RunForestLoop
  onGenerate: (input: MixedGenerationUiRequest) => void | Promise<void>
  onAdopt: () => void | Promise<void>; onCancel: () => void; onChange: () => void
}) {
  const [draft, setInput] = useState(initial)
  const input = canvasSize ? { ...draft, widthMm: canvasSize.width, heightMm: canvasSize.height } : draft
  const [formRevision, setFormRevision] = useState(0)
  const { algorithmVersion, woodlandDistribution, ...assistantParameters } = input
  const validationId = useId()
  const locked = busy || disabled
  const change = <K extends keyof MixedGenerationUiRequest>(key: K, value: MixedGenerationUiRequest[K]) => {
    if (locked) return
    onChange(); setFormRevision(value => value + 1); setInput(current => ({ ...current, [key]: value,
      ...(key === 'environment' ? { algorithmVersion: value === 'volcano' ? MIXED_VOLCANO_LAYOUT_VERSION : 19 } : {}) }))
  }
  const validationReason = (() => {
    if (!input.title.trim() || input.title.trim().length > 120) return '请填写工程名称，最多120个字符。'
    if (!input.seed.trim() || input.seed.trim().length > 128) return '请填写生成种子，最多128个字符。'
    if (![input.widthMm, input.heightMm].every(value => Number.isSafeInteger(value) && value >= 20000 && value <= 100000)) return '混合地图宽和高须为20–100米，请调整地图尺寸。'
    if (!(Number.isInteger(input.roomCount) && input.roomCount >= 1 && input.roomCount <= 4)) return '房间数量须为1–4的整数，请调整房间数量。'
    if (!input.purpose.trim() || input.purpose.trim().length > 120) return '请填写房间用途，最多120个字符。'
    if (!(Number.isFinite(input.vegetationMultiplier) && input.vegetationMultiplier >= 0 && input.vegetationMultiplier <= 2)) return input.environment === 'forest' ? '植被密度倍率须为0–2，请调整密度倍率。' : '植被密度倍率须为0–2，请切换到「林中建筑」调整密度倍率。'
    return null
  })()
  const valid = validationReason === null
  let forestRequest: SemanticGenerationRequest | null = null
  if (input.environment === 'forest' && valid) forestRequest = parseSemanticGenerationRequest({ capabilityId: 'sceneweave-forest-building@1', target: 'new-project', parameters: assistantParameters })
  const forestUnavailable = !valid ? validationReason : algorithmVersion !== 19 || woodlandDistribution !== 'auto'
    ? '自动候选使用「办公与接待完整单元」及「自动适配林地」。请在高级与精细参数里选择这两项，或沿当前设置手工预览。' : null
  const feedback = error && <><p className="asset-error" role="alert">{error}</p><p className="asset-muted">请按提示修改参数后重新预览，或选择「取消混合场景」返回当前工程。</p></>
  const cancelAction = <button className="secondary asset-wide" disabled={disabled} onClick={onCancel}>取消混合场景</button>
  const outdoor = candidate?.input.parameters.outdoor
  const volcanoShape = outdoor?.kind === 'volcano' ? candidate?.report.volcanoShape ?? (outdoor.parameters.relief ? 'natural' : 'terrace') : undefined
  return <section className="terrain-generation-panel volcano-generation-panel" aria-label="混合场景生成">
    <h2>混合场景</h2>
    {dirty && !busy && !candidate && !error && <p className="terrain-generation-notice" role="status">参数已修改，请预览当前设置。当前工程尚未改变。</p>}
    <form onSubmit={event => { event.preventDefault(); if (valid && !locked) void onGenerate({ ...input, title: input.title.trim(), seed: input.seed.trim(), purpose: input.purpose.trim() }) }}>
      <fieldset className="generation-creative-fields generation-form-fields" disabled={locked}>
        <label>室外环境<select aria-label="混合场景环境" value={input.environment} onChange={event => change('environment', event.target.value as MixedGenerationUiRequest['environment'])}><option value="forest">林中建筑</option><option value="volcano">火山平台建筑</option></select></label>
        <label>房间数量<input aria-label="混合建筑房间数量" type="number" min="1" max="4" step="1" value={input.roomCount} onChange={event => change('roomCount', Number(event.target.value))}/></label>
      </fieldset>
      {!candidate && validationReason && <p id={validationId} className="asset-form-error" role="status">{validationReason}</p>}
      <button className="primary asset-wide generation-preview-button" type="submit" disabled={locked || !valid} aria-describedby={!candidate && validationReason ? validationId : undefined}>{busy ? '正在生成混合场景…' : '预览混合场景'}</button>
      <details className="workspace-advanced generation-advanced">
        <summary>高级与精细参数</summary>
        <div className="generation-advanced-fields">
          <p className="asset-muted">林中建筑的树下有苔地，土路经活动空地接入实际外门。火山平台建筑会在自然火口旁保留平坦建房处，并核查承托和入口净宽，空间不足时指出冲突。地面、路线、门和家具均可继续编辑。</p>
          {input.environment === 'forest' && <WorkflowGuide workflowId="sceneweave-forest-building" feedback={candidate
            ? `真实候选：${candidate.report.roomIds.length}个房间、${candidate.report.propIds.length}件物件；请查看画面与缺项后保存为新工程。`
            : busy ? '现有生成器正在执行；当前工程保持。' : error ? `本次生成未通过：${error}` : '填写参数后即可预览。'}/>}
          <div hidden={input.environment !== 'forest'}><GenerationParameterAssistant connection={aiConnection} parameters={{ ...assistantParameters, environment: 'forest' }} formRevision={formRevision} disabled={locked || input.environment !== 'forest'} onApply={parameters => { if (!locked) { onChange(); setFormRevision(value => value + 1); setInput(current => ({ ...current, ...parameters })) } }}/></div>
          {input.environment === 'forest' && onRunForestLoop && <ForestLoopAssistant connection={aiConnection} request={forestRequest} unavailableReason={forestUnavailable} disabled={locked} onRun={onRunForestLoop}/>}
          <fieldset className="generation-form-fields" disabled={locked}>
            {(!canvasSize || input.environment === 'forest' && onRunForestLoop) && <label>{canvasSize ? '独立自动候选名称' : '工程名称'}<input aria-label="混合工程名称" value={input.title} maxLength={120} onChange={event => change('title', event.target.value)}/></label>}
            <p className="asset-muted">当前布置：{({
              20: '自然火口与建筑平台', 19: '办公与接待完整单元', 18: '完整桌椅与厨房功能组', 17: '家具与足宽通路',
              16: '房间邻接与功能布局', 15: '厨房工作台与柜架编排', 14: '餐桌方向与功能成组',
              13: '复杂家具布置与完整通路', 12: '餐桌成组与厨房聚合', 11: '功能分区与家具编排',
              10: '入口与外门联合安排、完整净宽连接', 9: '房间比例与短走廊、完整净宽连接',
              8: '床柜与厨房编排、完整净宽连接', 7: '门口到家具使用区、完整净宽连接',
              6: '床边使用与储物组合、树木优先', 5: '厨房成组与座位预留、树木优先',
              4: '预留座位与使用空间', 3: '门前垂直直入', 2: '原版接路', 1: '原始布置与接路',
            })[algorithmVersion ?? 19]}。</p>
            <p className="asset-muted">历史方案用于复现既有构图；切换后请重新预览。</p>
            <label>布置与接路<select aria-label="混合接路算法版本" value={algorithmVersion} onChange={event => change('algorithmVersion', Number(event.target.value) as MixedGenerationUiRequest['algorithmVersion'])}>{input.environment === 'volcano' && <option value={MIXED_VOLCANO_LAYOUT_VERSION}>自然火口与建筑平台</option>}<option value="19">办公与接待完整单元</option><option value="18">完整桌椅与厨房功能组</option><option value="17">家具与足宽通路</option><option value="16">房间邻接与功能布局</option><option value="15">厨房工作台与柜架编排</option><option value="14">餐桌方向与功能成组</option><option value="13">复杂家具布置与完整通路</option><option value="12">餐桌成组与厨房聚合</option><option value="11">功能分区与家具编排</option><option value="10">入口与外门联合安排 · 完整净宽连接</option><option value="9">房间比例与短走廊 · 完整净宽连接</option><option value="8">床柜与厨房编排 · 完整净宽连接</option><option value="7">门口到家具使用区 · 完整净宽连接</option><option value="6">床边使用与储物组合 · 树木优先</option><option value="5">厨房成组与座位预留 · 树木优先</option><option value="4">预留座位与使用空间 · 第4版</option><option value="3">门前垂直直入 · 第3版</option><option value="2">原版接路 · 第2版</option></select></label>
            {!canvasSize && <div className="volcano-field-pair"><label>地图宽（米）<input aria-label="混合地图宽米" type="number" min="20" max="100" step="1" value={input.widthMm / 1000} onChange={event => change('widthMm', Math.round(Number(event.target.value) * 1000))}/></label><label>地图高（米）<input aria-label="混合地图高米" type="number" min="20" max="100" step="1" value={input.heightMm / 1000} onChange={event => change('heightMm', Math.round(Number(event.target.value) * 1000))}/></label></div>}
            <label>构图方案<input aria-label="混合生成种子" value={input.seed} maxLength={128} onChange={event => change('seed', event.target.value)}/></label>
            <label>房间用途<input aria-label="混合建筑房间用途" value={input.purpose} maxLength={120} onChange={event => change('purpose', event.target.value)}/></label>
            <label className="volcano-check"><input aria-label="混合建筑建议家具" type="checkbox" checked={input.furniture} onChange={event => change('furniture', event.target.checked)}/>按用途和面积建议家具</label>
            {input.environment === 'forest' && <label>植被密度倍率<input aria-label="混合森林密度倍率" type="number" min="0" max="2" step="0.1" value={input.vegetationMultiplier} onChange={event => change('vegetationMultiplier', Number(event.target.value))}/></label>}
            {input.environment === 'forest' && <label>植被分布<select aria-label="混合森林植被分布" value={woodlandDistribution ?? 'uniform'} onChange={event => change('woodlandDistribution', event.target.value as NonNullable<MixedGenerationUiRequest['woodlandDistribution']>)}><option value="auto">自动适配林地</option><option value="uniform">均匀散布</option><option value="copses">疏密林地</option></select></label>}
            {input.environment === 'forest' && woodlandDistribution === 'copses' && <p className="asset-muted">把同一目标数量集中为两片不规则树群及灌草过渡，建筑与通路继续避让。区域不足会说明，实际数量以候选为准。</p>}
            <p className="asset-muted">房间、支撑或足宽接入不成立时会说明冲突，可调整需求后重新预览。</p>
          </fieldset>
        </div>
      </details>
    </form>
    {!candidate && feedback}
    {candidate && <WorkspaceReview><div className="volcano-generation-panel workspace-review-panel">{feedback}<div className="volcano-candidate" aria-label="混合候选摘要"><div className="workspace-review-body"><h3>候选 · {candidate.report.environment === 'forest' ? '林中建筑' : '火山平台建筑'}</h3>
      <p>画布展示完整候选，当前工程尚未改变。</p>
      <p aria-label="混合实际生成结果">实际生成 {candidate.report.roomIds.length} 个房间、{candidate.report.openingIds.length} 处门、{candidate.report.propIds.length} 件物件；建筑在真实地面上，外门接入路线已核查完整净宽。</p>
      {volcanoShape && <p aria-label="混合火山形状">{volcanoShape === 'natural' ? '自然火口' : '简化台地'}</p>}
      {candidate.report.notes.length > 0 && <ul aria-label="混合生成说明">{candidate.report.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
      </div>
      <div className="workspace-review-actions">
      <button className="primary asset-wide" disabled={busy || disabled} onClick={() => void onAdopt()}>保存混合场景为新工程</button>
        {cancelAction}
      </div>
    </div></div></WorkspaceReview>}
    {!candidate && (dirty || busy) && cancelAction}
  </section>
}
