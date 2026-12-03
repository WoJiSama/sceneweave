import type { SizeMm } from '../../shared/model/scene'
import { WorkspaceReview } from '../workspace/WorkspacePresentation'
import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronRight, Download, Mountain, RefreshCw, Waves, X } from 'lucide-react'
import { TERRAIN_FIXED_SEEDS, type TerrainGenerationInput } from '../../shared/terrain-generation/generate'
import { isTerrainGenerationSize } from '../../shared/terrain-generation/recipe-capabilities'
import { TERRAIN_BRIDGE_ROUTE_HELP } from '../../shared/terrain-generation/route-failure'
import { terrainGuideFits, terrainGuideSchema, terrainRiverGuideFollowsFlow, type TerrainGuide } from '../../shared/terrain-generation/terrain-guide'
import { canonicalJson } from '../../shared/validation/json'
import './terrain-generation.css'
import { TaskBudgetProfileSchema, type TaskBudgetProfile } from '../../shared/budget/task-budget'
import { NATURAL_EDGE_PRESETS, type NaturalEdgeStyleInput } from '../../shared/visual/natural-edge-finish'
import { readPersonalEdgePresets } from './natural-edge-presets'

export type TerrainGenerationKind = 'island' | 'coast' | 'river' | 'lake' | 'forest' | 'hill' | 'mixed'
export type TerrainGenerationRequest = Pick<TerrainGenerationInput, 'seed' | 'kind' | 'widthMm' | 'heightMm' | 'route'> & { ocean?: boolean; edgeFinish?: NaturalEdgeStyleInput; guide?: TerrainGuide }
export type TerrainGuideTool = 'river-frame' | 'river-line' | 'woodland-frame'
export const TERRAIN_GENERATION_REVIEW_SEEDS = TERRAIN_FIXED_SEEDS
const KIND_OPTIONS: readonly { value: TerrainGenerationKind; label: string; detail: string }[] = [
  { value: 'island', label: '岩岛', detail: '离岸礁石 · 环山旧道' },
  { value: 'coast', label: '海岸', detail: '岬角 · 潮湾 · 登高石阶' },
  { value: 'river', label: '河谷', detail: '曲流 · 高崖 · 跨河' },
  { value: 'lake', label: '内湖', detail: '湖岸 · 高地 · 静水边界' },
  { value: 'forest', label: '森林', detail: '林缘 · 林间空地 · 丘台' },
  { value: 'hill', label: '丘陵', detail: '缓坡 · 高差 · 坡顶活动区' },
  { value: 'mixed', label: '混合', detail: '河谷 · 林地 · 高差连接' },
]
const SIZE_OPTIONS = [
  { value: '24000x18000', widthMm: 24000, heightMm: 18000 },
  { value: '36000x20000', widthMm: 36000, heightMm: 20000 },
  { value: '36000x36000', widthMm: 36000, heightMm: 36000 },
  { value: '48000x36000', widthMm: 48000, heightMm: 36000 },
  { value: '120000x90000', widthMm: 120000, heightMm: 90000 },
] as const

export interface TerrainGenerationCandidateSummary extends TerrainGenerationRequest {
  id: string
  name: string
  widthMm: number
  heightMm: number
  terrainCount: number
  propCount: number
  connectionCount: number
  oceanReport?: { waterCount: number; placed: readonly string[]; skipped: readonly string[] }
  budgetProfile?: TaskBudgetProfile
  cost: { total: number; limit?: number; items?: readonly { label: string; value: number }[] }
  checks?: readonly { label: string; status: 'passed' | 'failed' | 'unchecked'; detail?: string }[]
  canAdopt?: boolean
}

export interface TerrainGenerationPanelProps {
  busy: boolean
  error: string | null
  candidate: TerrainGenerationCandidateSummary | null
  onGenerate: (request: TerrainGenerationRequest) => void | Promise<void>
  onAdopt: () => void | Promise<void>
  onCancel: () => void
  onExport?: () => void | Promise<void>
  disabled?: boolean
  disabledReason?: string
  canvasSize?: SizeMm
  guide?: TerrainGuide
  onDrawGuide?: (tool: TerrainGuideTool) => void
  onClearGuide?: (kind: keyof TerrainGuide) => void
}

const checkLabels = { passed: '已满足', failed: '需要调整', unchecked: '尚未检查' } as const
const costLabels: Record<string, string> = {
  physicalAndVisual: '地形、轮廓与布景',
  'generation.recipes': '生成设置',
  'generation.intents': '地貌安排',
  'generation.rules': '生成关系与输出',
  'generation.ownership': '自动结果管理',
  'generation.constraints': '活动区域要求',
  'generation.checks': '要求检查',
}
const aborted = (failure: unknown) => failure instanceof Error && failure.name === 'AbortError'

/** A presentation-only panel. The host owns candidates, resources, adoption and saving. */
export default function TerrainGenerationPanel({
  busy, error, candidate, onGenerate, onAdopt, onCancel, onExport, disabled = false, disabledReason, canvasSize, guide, onDrawGuide, onClearGuide,
}: TerrainGenerationPanelProps) {
  const headingId = useId(), seedHintId = useId(), settingsHintId = useId(), crossingHintId = useId()
  const [kind, setKind] = useState<TerrainGenerationRequest['kind']>('island')
  const [seed, setSeed] = useState<string>(TERRAIN_GENERATION_REVIEW_SEEDS[0])
  const [size, setSize] = useState<string>(SIZE_OPTIONS[0].value)
  const [customWidthMm, setCustomWidthMm] = useState(24000)
  const [customHeightMm, setCustomHeightMm] = useState(18000)
  const [routeEnabled, setRouteEnabled] = useState(false)
  const [ocean, setOcean] = useState(false)
  const [edgePreset, setEdgePreset] = useState('')
  const personal = readPersonalEdgePresets()
  const edgeFinish = Object.hasOwn(NATURAL_EDGE_PRESETS, edgePreset) ? edgePreset as keyof typeof NATURAL_EDGE_PRESETS
    : personal.find(row => row.id === edgePreset)?.style
  const [route, setRoute] = useState<NonNullable<TerrainGenerationInput['route']>>({ from: { x: 3000, y: 13500 }, to: { x: 21000, y: 13500 }, widthMm: 1000, crossing: 'ford' })
  const [pending, setPending] = useState<'generate' | 'adopt' | 'export' | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const operation = useRef(0), running = useRef(false), mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; operation.current++ }
  }, [])

  const occupied = busy || pending !== null
  const cleanSeed = seed.trim()
  const validSeed = cleanSeed.length > 0 && cleanSeed.length <= 128
  const selectedSize = SIZE_OPTIONS.find(option => option.value === size)
  const widthMm = canvasSize?.width ?? (size === 'custom' ? customWidthMm : selectedSize?.widthMm ?? 0)
  const heightMm = canvasSize?.height ?? (size === 'custom' ? customHeightMm : selectedSize?.heightMm ?? 0)
  const validSize = isTerrainGenerationSize({ width: widthMm, height: heightMm })
  const riverGuide = kind === 'river' && onDrawGuide ? guide?.river : undefined
  const woodlandGuide = (kind === 'river' || kind === 'forest') && onDrawGuide ? guide?.woodland : undefined
  const activeGuide = riverGuide || woodlandGuide ? {
    ...(riverGuide ? { river: riverGuide } : {}), ...(woodlandGuide ? { woodland: woodlandGuide } : {}),
  } : undefined
  const guideFits = !activeGuide || terrainGuideFits(activeGuide, { width: widthMm, height: heightMm })
  const guideFollowsFlow = !riverGuide || terrainRiverGuideFollowsFlow(riverGuide.centerlineMm, { width: widthMm, height: heightMm })
  const validGuideShape = !activeGuide || terrainGuideSchema.safeParse(activeGuide).success
  const validGuide = guideFits && guideFollowsFlow && validGuideShape
  const supportsRoute = kind !== 'island' && kind !== 'coast'
  const activeOcean = !supportsRoute && ocean
  const activeRoute = supportsRoute && routeEnabled ? route : undefined
  const validRoute = !activeRoute || [route.from.x, route.from.y, route.to.x, route.to.y, route.widthMm].every(Number.isSafeInteger)
    && route.widthMm >= 400 && route.widthMm <= 3000 && [route.from.x, route.to.x].every(value => value >= 0 && value <= widthMm)
    && [route.from.y, route.to.y].every(value => value >= 0 && value <= heightMm) && (route.from.x !== route.to.x || route.from.y !== route.to.y)
  const selectedIndex = TERRAIN_GENERATION_REVIEW_SEEDS.findIndex(value => value === cleanSeed)
  const candidateMatches = candidate !== null && candidate.seed === cleanSeed && candidate.kind === kind
    && candidate.widthMm === widthMm && candidate.heightMm === heightMm && JSON.stringify(candidate.route) === JSON.stringify(activeRoute) && !!candidate.ocean === activeOcean
    && JSON.stringify(candidate.edgeFinish) === JSON.stringify(edgeFinish)
    && canonicalJson(candidate.guide ?? null) === canonicalJson(activeGuide ?? null)
  const registered = TaskBudgetProfileSchema.safeParse(candidate?.budgetProfile)
  const requestedLimit = candidate?.cost.limit ?? 256
  const costLimit = registered.success && requestedLimit === registered.data.semanticTargets ? requestedLimit
    : Number.isSafeInteger(requestedLimit) && requestedLimit >= 0 ? Math.min(requestedLimit, 256) : 0
  const candidateAllowed = candidate !== null && candidate.canAdopt !== false
    && Number.isSafeInteger(candidate.cost.total) && candidate.cost.total >= 0 && candidate.cost.total <= costLimit
    && !candidate.checks?.some(check => check.status !== 'passed')

  const run = async (action: 'generate' | 'adopt' | 'export', perform: () => void | Promise<void>) => {
    if (running.current || busy || disabled) return
    const epoch = ++operation.current
    running.current = true; setPending(action); setLocalError(null)
    try { await perform() }
    catch (failure) {
      if (mounted.current && epoch === operation.current && !aborted(failure)) {
        setLocalError(failure instanceof Error ? failure.message : '本次操作未完成，请重新查看方案。')
      }
    } finally {
      if (epoch === operation.current) {
        running.current = false
        if (mounted.current) setPending(null)
      }
    }
  }
  const generate = (nextSeed = cleanSeed) => {
    if (!nextSeed.trim() || nextSeed.trim().length > 128 || !validSize || !validRoute || !validGuide) return
    setSeed(nextSeed.trim())
    void run('generate', () => onGenerate({ seed: nextSeed.trim(), kind, widthMm, heightMm, ...(activeOcean ? { ocean: true } : {}), ...(activeRoute ? { route: structuredClone(activeRoute) } : {}),
      ...(edgeFinish ? { edgeFinish } : {}), ...(activeGuide ? { guide: activeGuide } : {}) }))
  }
  const cancel = () => {
    if (pending === 'adopt' || pending === 'export') return
    operation.current++; running.current = false; setPending(null); setLocalError(null)
    try { onCancel() }
    catch (failure) { setLocalError(failure instanceof Error ? failure.message : '取消未完成，请重试。') }
  }

  const feedback = <>
    {occupied && <div className="terrain-generation-progress" role="status">
      <span>{pending === 'adopt' ? '正在采用方案…' : pending === 'export' ? '正在准备导出…' : '正在生成地形预览…'}</span>
      {!candidate && pending !== 'adopt' && pending !== 'export' && <button type="button" className="secondary" aria-label="取消地形生成" onClick={cancel}><X size={13} aria-hidden="true"/>取消</button>}
    </div>}
    {disabled && disabledReason && <p className="terrain-generation-notice" role="status">{disabledReason}</p>}
    {(localError || error) && <p className="asset-form-error terrain-generation-error" role="alert">{localError || error}</p>}
  </>
  return <section className="terrain-generation-panel" aria-labelledby={headingId}>
    <h2 id={headingId}>生成自然地形</h2>
    <form aria-label="地形生成设置" aria-busy={occupied} onSubmit={event => { event.preventDefault(); if (validSeed && validSize) generate() }}>
      <fieldset className="generation-form-fields" disabled={disabled || occupied}>
        <h3>地貌类型</h3>
        <div className="terrain-generation-kinds" role="group" aria-label="地形类型">
          {KIND_OPTIONS.map(option => <button key={option.value} type="button" aria-label={`选择${option.label}地形`} aria-pressed={kind === option.value}
            onClick={() => { setKind(option.value); setLocalError(null) }}>
            {option.value === 'coast' || option.value === 'river' || option.value === 'lake' ? <Waves size={17} aria-hidden="true"/> : <Mountain size={17} aria-hidden="true"/>}
            <span>{option.label}<small>{option.detail}</small></span>
          </button>)}
        </div>
        {!supportsRoute && <label className="generation-creative-check"><input type="checkbox" aria-label="生成海洋水面与布景" checked={ocean} onChange={event => setOcean(event.target.checked)}/>添加海面与舟船布景</label>}
        {!validSize && <p className="terrain-generation-notice" role="alert">请填写允许范围内的画布尺寸，宽高比须为1–1.8（宽度不少于高度）。</p>}
        {!guideFits && <p className="terrain-generation-notice" role="status">草图超出生成范围，请重画草图或调整生成范围。</p>}
        {guideFits && !guideFollowsFlow && <p className="terrain-generation-notice" role="status">沿主要流向从上游到下游取点，起终点至少跨过该方向画布长度的 15%。</p>}
        {guideFits && guideFollowsFlow && !validGuideShape && <p className="terrain-generation-notice" role="status">草图发生重叠或交叉，请重新取点。</p>}
        {!validRoute && <p className="terrain-generation-notice" role="status">请在高级与精细参数中填写范围内的不同整数端点和400–3000毫米净宽。</p>}
        {!validSeed && <p className="terrain-generation-notice" role="status">请在高级与精细参数中填写构图方案，最多128个字符。</p>}
        <button className="primary terrain-generation-submit generation-preview-button" type="submit" disabled={!validSeed || !validSize || !validRoute || !validGuide} aria-label="生成地形预览">
          <RefreshCw size={14} aria-hidden="true"/>生成预览
        </button>
        <details className="workspace-advanced generation-advanced">
          <summary>高级与精细参数</summary>
          <div className="generation-advanced-fields">
            {onDrawGuide && (kind === 'river' || kind === 'forest') && <div role="group" aria-label="地形构图草图">
              {kind === 'river' && <div className="workspace-form-actions">
                <button type="button" className="secondary" disabled={!validSize} onClick={() => onDrawGuide('river-frame')}>在画布框出河道</button>
                <button type="button" className="secondary" disabled={!validSize} onClick={() => onDrawGuide('river-line')}>在画布画河道走向</button>
                {riverGuide && <button type="button" className="secondary" onClick={() => onClearGuide?.('river')}>清除河道草图</button>}
              </div>}
              <div className="workspace-form-actions">
                <button type="button" className="secondary" disabled={!validSize} onClick={() => onDrawGuide('woodland-frame')}>在画布圈出林地</button>
                {woodlandGuide && <button type="button" className="secondary" onClick={() => onClearGuide?.('woodland')}>清除林地草图</button>}
              </div>
              {riverGuide && <small>河道草图 {riverGuide.centerlineMm.length} 个点{riverGuide.widthMm ? `，参考宽 ${riverGuide.widthMm / 1000} 米` : ''}。</small>}
              {woodlandGuide && <small>已圈出林地生长范围。</small>}
            </div>}
            {!canvasSize && <>
              <label className="terrain-generation-size">画布尺寸
                <select aria-label="地形画布尺寸" value={size} onChange={event => {
                  if (event.target.value === 'custom' && size !== 'custom') { setCustomWidthMm(widthMm); setCustomHeightMm(heightMm) }
                  setSize(event.target.value); setLocalError(null)
                }}>
                  {SIZE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.widthMm / 1000} × {option.heightMm / 1000} 米</option>)}
                  <option value="custom">自定义尺寸</option>
                </select>
              </label>
              {size === 'custom' && <div className="terrain-generation-custom-size" role="group" aria-label="自定义地形尺寸">
                <label>宽度（米）<input type="number" step="0.001" min="24" max="120" aria-label="地形宽度（米）" value={customWidthMm / 1000}
                  onChange={event => { setCustomWidthMm(Math.round(Number(event.target.value) * 1000)); setLocalError(null) }}/></label>
                <label>高度（米）<input type="number" step="0.001" min="18" max="90" aria-label="地形高度（米）" value={customHeightMm / 1000}
                  onChange={event => { setCustomHeightMm(Math.round(Number(event.target.value) * 1000)); setLocalError(null) }}/></label>
              </div>}
            </>}
            <small className="terrain-generation-hint">宽24–120米、高18–90米，宽高比1–1.8。编辑容量会按地图范围、画面细节和本机情况自动选择，也可在生成设置中选择档位；生成中不会自动降低画面细节。</small>
            {activeOcean && <p className="terrain-generation-hint">海面带有浅水浪纹、舟船与海洋生物布景。底图轮廓、岸线和通行保持原样，空间不足会列出缺项；保存后可逐件编辑。</p>}
            {supportsRoute && <div className="terrain-generation-route">
              <label className="terrain-route-toggle"><input type="checkbox" aria-label="生成指定路线" checked={routeEnabled} onChange={event => setRouteEnabled(event.target.checked)}/>生成指定路线</label>
              {routeEnabled && <>
                <small>输入整数毫米坐标。先寻找可行路线，再检查道路转角和完整净宽；找不到时保留当前工程。</small>
                {(['from', 'to'] as const).map(endpoint => <div className="terrain-route-point" key={endpoint}><span>{endpoint === 'from' ? '起点' : '终点'}</span>{(['x', 'y'] as const).map(axis => <label key={axis}>{axis.toUpperCase()}<input type="number" step="100" min="0" max={axis === 'x' ? widthMm : heightMm} aria-label={`路线${endpoint === 'from' ? '起点' : '终点'}${axis.toUpperCase()}`} value={route[endpoint][axis]} onChange={event => setRoute(value => ({ ...value, [endpoint]: { ...value[endpoint], [axis]: Number(event.target.value) } }))}/></label>)}</div>)}
                <label>通行净宽（毫米）<input type="number" step="100" min="400" max="3000" aria-label="路线净宽" value={route.widthMm} onChange={event => setRoute(value => ({ ...value, widthMm: Number(event.target.value) }))}/></label>
                <label>渡水方式<select aria-label="路线渡水方式" aria-describedby={crossingHintId} value={route.crossing} onChange={event => {
                  const crossing = event.target.value
                  if (crossing === 'ground' || crossing === 'ford') setRoute(value => ({ ...value, crossing }))
                }}>
                  <option value="ground">只走地面</option>
                  <option value="ford">允许真实浅滩</option>
                  <option value="bridge" disabled>需要桥梁（采用地形后另建）</option>
                </select></label>
                <small id={crossingHintId}>{TERRAIN_BRIDGE_ROUTE_HELP}</small>
              </>}
            </div>}
            <label>地形边缘大样<select aria-label="地形边缘大样" value={edgePreset} onChange={event => setEdgePreset(event.target.value)}>
              <option value="">沿用地貌默认</option>
              {Object.entries(NATURAL_EDGE_PRESETS).filter(([id]) => id !== 'waterfall').map(([id, row]) => <option key={id} value={id}>{row.label}</option>)}
              {personal.filter(row => row.style.form !== 'waterfall').map(row => <option key={row.id} value={row.id}>我的 · {row.name}</option>)}
            </select></label>
            <label className="terrain-generation-seed">构图方案
              <input aria-label="地形方案种子" aria-describedby={seedHintId} autoComplete="off" spellCheck={false} value={seed} maxLength={128}
                onChange={event => { setSeed(event.target.value); setLocalError(null) }}/>
            </label>
            <small id={seedHintId} className="terrain-generation-hint">更换种子可以试另一种构图。素材与设置相同时，使用同一种子可重现构图。</small>
            <h3>对比五份固定方案</h3>
            <p className="asset-muted">逐份生成并查看构图，可导出当前方案后继续比较。</p>
            <div className="terrain-generation-seeds" role="group" aria-label="五份固定地形方案">
              {TERRAIN_GENERATION_REVIEW_SEEDS.map((value, index) => <button key={value} type="button" aria-label={`生成第 ${index + 1} 份固定地形方案`}
                aria-pressed={cleanSeed === value} disabled={disabled || occupied || !validSize || !validRoute || !validGuide} onClick={() => generate(value)}>{index + 1}</button>)}
            </div>
            {selectedIndex >= 0 && selectedIndex < TERRAIN_GENERATION_REVIEW_SEEDS.length - 1 && <button className="secondary terrain-generation-next" type="button"
              disabled={disabled || occupied || !validSize || !validRoute || !validGuide} aria-label={`生成下一份固定地形方案 ${selectedIndex + 2}`} onClick={() => generate(TERRAIN_GENERATION_REVIEW_SEEDS[selectedIndex + 1])}>
              查看下一份<ChevronRight size={14} aria-hidden="true"/>
            </button>}
          </div>
        </details>
      </fieldset>
    </form>

    {!candidate && feedback}

    {candidate && <WorkspaceReview><div className="terrain-generation-panel workspace-review-panel">{feedback}<article className="terrain-generation-candidate" aria-label="当前地形候选">
      <div className="workspace-review-body">
      <div className="terrain-generation-candidate-heading"><span>当前预览</span><strong>{candidate.name}</strong></div>
      <p className="terrain-generation-candidate-seed">{KIND_OPTIONS.find(option => option.value === candidate.kind)?.label ?? candidate.kind} · {candidate.seed}</p>
      <dl className="terrain-generation-facts">
        <div><dt>场景大小</dt><dd>{candidate.widthMm / 1000} × {candidate.heightMm / 1000} 米</dd></div>
        <div><dt>地形分区</dt><dd>{candidate.terrainCount}</dd></div>
        <div><dt>树石物件</dt><dd>{candidate.propCount}</dd></div>
        <div><dt>高差连接</dt><dd>{candidate.connectionCount}</dd></div>
      </dl>
      {candidate.oceanReport && <div role="status" className="terrain-generation-notice">
        <p>海洋步骤：{candidate.oceanReport.waterCount}处水域；已放置{candidate.oceanReport.placed.join('、') || '无'}。</p>
        {candidate.oceanReport.skipped.map((text, index) => <p key={index}>{text}</p>)}
      </div>}
      {!!candidate.checks?.length && <ul className="terrain-generation-checks" aria-label="地形要求检查">{candidate.checks.map((check, index) =>
        <li key={`${check.label}-${index}`} data-status={check.status}><span>{check.label}</span><strong>{checkLabels[check.status]}</strong>{check.detail && <small>{check.detail}</small>}</li>,
      )}</ul>}
      <details className="terrain-generation-cost"><summary>制作明细</summary>
        <dl><div><dt>{registered.success ? '编辑目标' : '本次编辑量'}</dt><dd>{candidate.cost.total} / {costLimit}</dd></div>{candidate.cost.items?.map((item, index) =>
          <div key={`${item.label}-${index}`}><dt>{costLabels[item.label] ?? '其他内容'}</dt><dd>{item.value}</dd></div>,
        )}</dl>
      </details>
      {!candidateMatches && <p className="terrain-generation-notice" id={settingsHintId} role="status">设置已改变，画布仍显示上次候选。请重新生成后采用。</p>}
      {candidateMatches && !candidateAllowed && <p className="terrain-generation-notice" id={settingsHintId}>此方案仍有未解决的检查项，暂时不能采用。</p>}
      </div>
      <div className="terrain-generation-actions workspace-review-actions">
        <button className="primary" type="button" disabled={disabled || occupied || !candidateMatches || !candidateAllowed}
          aria-describedby={!candidateMatches || !candidateAllowed ? settingsHintId : undefined} aria-label="采用当前地形方案" onClick={() => void run('adopt', onAdopt)}><Check size={14} aria-hidden="true"/>采用此方案</button>
        {onExport && <button className="secondary" type="button" disabled={disabled || occupied} aria-label="导出当前地形候选" onClick={() => void run('export', onExport)}><Download size={14} aria-hidden="true"/>导出候选</button>}
        <button className="secondary" type="button" disabled={occupied} aria-label="取消当前地形候选" onClick={cancel}>取消预览</button>
      </div>
    </article></div></WorkspaceReview>}
  </section>
}
