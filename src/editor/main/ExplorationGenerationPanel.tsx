import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { EditableProject } from '../../application/workspace/project'
import { taskBudgetProfile } from '../../shared/budget/task-budget'
import { EXPLORATION_LIMITS, explorationArtStyles, explorationConditions, explorationDirections, explorationFinishes, explorationMoods, explorationPassages,
  explorationRoles, explorationSettings, explorationShapes, type ExplorationBrief, type ExplorationPassage, type ExplorationRecipe, type ExplorationSpace } from '../../shared/generation/exploration'
import { mapAuthoringExample, mapDimensions, parseMapGenerate, resolveMapGenerate, type MapGenerateRequest } from '../../shared/generation/map-authoring'
import { mineExploration, sewerExploration } from '../../shared/generation/exploration-examples'
import type { generateMapCandidate } from '../../platform/browser/content/map-authoring'
import './exploration-generation.css'

type Candidate = Awaited<ReturnType<typeof generateMapCandidate>>
type Request = Omit<MapGenerateRequest, 'recipe'> & { recipe: ExplorationRecipe | ExplorationBrief }
type Audience = 'gm' | 'player'
type Images = Record<Audience, Blob>
type CandidatePreview = { input: Request; recipe: ExplorationRecipe; output: Candidate; images: Images; original?: Images }
type Marker = { x: number; y: number }
type Channel = ExplorationRecipe['channels'][number]
const examples = { sewer: sewerExploration, mine: mineExploration }
const explorationRequest = (raw: unknown): Request => {
  const input = parseMapGenerate(raw)
  if (input.recipe.kind !== 'exploration' && input.recipe.kind !== 'exploration-brief') throw new Error('请选择探索场景配方。')
  return input.recipe.kind === 'exploration' ? { ...input, ...mapDimensions(input), recipe: input.recipe } : { ...input, recipe: input.recipe }
}
const sample = (key: keyof typeof examples) => explorationRequest(examples[key])
const briefSample = (setting: ExplorationBrief['setting']) => explorationRequest(mapAuthoringExample(`exploration-${setting}-brief`))
const blank = (): Request => ({ title: '我的探索地图', widthMm: 30000, heightMm: 24000, seed: 'sceneweave', operations: [], checks: [], heightChecks: [],
  recipe: { kind: 'exploration', finish: 'ink', mood: 'auto', spaces: [], passages: [], channels: [] } })

function Select<T extends string>({ label, value, choices, onChange, automatic }: {
  label: string; value?: T; choices: Readonly<Partial<Record<T, string>>>; onChange: (value: T | undefined) => void; automatic?: string
}) {
  return <label>{label}<select value={value ?? ''} onChange={event => onChange(event.target.value ? event.target.value as T : undefined)}>
    {automatic && <option value="">{automatic}</option>}
    {Object.entries(choices).map(([id, text]) => <option key={id} value={id}>{String(text)}</option>)}
  </select></label>
}
function Meters({ label, value, onChange, placeholder }: {
  label: string; value?: number; onChange: (value: number | undefined) => void; placeholder?: string
}) {
  return <label>{label}<input type="number" step=".1" value={value === undefined ? '' : value / 1000} placeholder={placeholder}
    onChange={event => onChange(event.target.value === '' ? undefined : Math.round(Number(event.target.value) * 1000))}/></label>
}
function PointFields({ point, change }: { point: Marker; change: (point: Marker) => void }) {
  return <><Meters label="横向位置（米）" value={point.x} onChange={x => change({ ...point, x: x ?? 0 })}/>
    <Meters label="纵向位置（米）" value={point.y} onChange={y => change({ ...point, y: y ?? 0 })}/></>
}
function nextOutlinePoint(points: Marker[]): Marker {
  const first = points[0], last = points.at(-1)!
  return { x: Math.round((first.x + last.x) / 2), y: Math.round((first.y + last.y) / 2) }
}
function PointList<T extends Marker>({ title, points, onChange, add, min, max, renderExtra }: {
  title: string; points: T[]; onChange: (points: T[]) => void; add: T; min: number; max: number
  renderExtra?: (point: T, change: (point: T) => void) => ReactNode
}) {
  return <details className="workspace-advanced"><summary>{title} · {points.length}</summary>
    {points.map((point, index) => {
      const change = (value: T) => onChange(points.map((p, j) => j === index ? value : p))
      return <div key={index} className="exploration-fields">
        <PointFields point={point} change={value => change({ ...point, ...value })}/>
        {renderExtra?.(point, change)}
        <button type="button" className="secondary" disabled={points.length <= min} onClick={() => onChange(points.filter((_, j) => j !== index))}>移除点</button>
      </div>
    })}
    <button type="button" className="secondary" disabled={points.length >= max} onClick={() => onChange([...points, add])}>添加点</button>
  </details>
}
function SpaceFields({ row, change, remove }: { row: ExplorationSpace; change: (row: ExplorationSpace) => void; remove: () => void }) {
  return <details className="workspace-advanced"><summary>{row.name} · {explorationRoles[row.role]}{row.visibility === 'gm' ? ' · 主持人' : ''}</summary>
    <div className="exploration-fields">
      <label>空间名称<input value={row.name} onChange={event => change({ ...row, name: event.target.value })}/></label>
      <Select label="用途" value={row.role} choices={explorationRoles} onChange={role => role && change({ ...row, role })}/>
      <PointFields point={row.at} change={at => change({ ...row, at })}/>
      {!row.outlineMm && <>
        <Meters label="宽（米）" value={row.widthMm} placeholder="按用途" onChange={widthMm => change({ ...row, widthMm })}/>
        <Meters label="深（米）" value={row.depthMm} placeholder="按用途" onChange={depthMm => change({ ...row, depthMm })}/>
      </>}
      <Select label="轮廓" value={row.shape} choices={explorationShapes} automatic="按用途" onChange={shape => change({ ...row, shape })}/>
      {row.role === 'pump' && <Select label="设备朝向" value={row.facing} choices={explorationDirections} automatic="朝向接入通廊" onChange={facing => change({ ...row, facing })}/>}
      <Meters label="标高（米）" value={row.elevationMm} onChange={value => change({ ...row, elevationMm: value ?? 0 })}/>
      <Select label="可见范围" value={row.visibility} choices={{ public: '玩家与主持人', gm: '仅主持人，隐藏整个空间' }} onChange={visibility => visibility && change({ ...row, visibility })}/>
      <Select label="地图出入口" value={row.entry} choices={{ ladder: '井盖或梯井', gate: '外门或出口' }} automatic="无" onChange={entry => change({ ...row, entry })}/>
    </div>
    {row.outlineMm && <>
      <PointList title="空间自定边界" points={row.outlineMm} min={3} max={EXPLORATION_LIMITS.outlinePoints} add={nextOutlinePoint(row.outlineMm)}
        onChange={outlineMm => change({ ...row, outlineMm })}/>
      <button type="button" className="secondary" onClick={() => change({ ...row, outlineMm: undefined })}>改用预设轮廓</button>
    </>}
    <details className="workspace-advanced"><summary>留出靠墙通行带</summary>
      {Object.entries(explorationDirections).map(([key, name]) => {
        const side = key as ExplorationSpace['clearSides'][number]
        return <label key={side} className="building-check"><input type="checkbox" checked={row.clearSides.includes(side)}
          onChange={event => change({ ...row, clearSides: event.target.checked ? [...row.clearSides, side] : row.clearSides.filter(value => value !== side) })}/>{name}侧</label>
      })}
    </details>
    <label className="building-check"><input type="checkbox" checked={!!row.pool} onChange={event => change(event.target.checked
      ? { ...row, shape: row.shape === 'open' ? 'open' : 'cave', pool: { side: 'south', radiusMm: 1000, depthMm: 600 } }
      : { ...row, pool: undefined })}/>下沉积水</label>
    {row.pool && <div className="exploration-fields">
      <Select label="积水方位" value={row.pool.side} choices={explorationDirections} onChange={side => side && change({ ...row, pool: { ...row.pool!, side } })}/>
      <Meters label="水池半径（米）" value={row.pool.radiusMm} onChange={radiusMm => change({ ...row, pool: { ...row.pool!, radiusMm: radiusMm ?? 0 } })}/>
      <Meters label="水深（米）" value={row.pool.depthMm} onChange={depthMm => change({ ...row, pool: { ...row.pool!, depthMm: depthMm ?? 0 } })}/>
    </div>}
    <button type="button" className="secondary" onClick={remove}>移除空间及关联通路</button>
  </details>
}
function PassageFields({ row, spaces, change, remove }: {
  row: ExplorationPassage; spaces: ExplorationSpace[]; change: (row: ExplorationPassage) => void; remove: () => void
}) {
  const names = Object.fromEntries(spaces.map(space => [space.id, space.name]))
  return <details className="workspace-advanced"><summary>{names[row.from]} ↔ {names[row.to]} · {explorationPassages[row.kind]}</summary>
    <div className="exploration-fields">
      <Select label="连接起点" value={row.from} choices={names} onChange={from => from && change({ ...row, from })}/>
      <Select label="连接终点" value={row.to} choices={names} onChange={to => to && change({ ...row, to })}/>
      <Select label="通路形式" value={row.kind} choices={explorationPassages} onChange={kind => kind && change({ ...row, kind,
        ...(kind === 'bridge' || kind === 'stairs' ? { via: [], outlineMm: undefined } : {}), ...(kind !== 'bridge' ? { deck: 'stone' } : {}),
        tunnelProfile: kind === 'tunnel' ? row.tunnelProfile ?? 'natural' : undefined,
        stairProfile: kind === 'stairs' ? row.stairProfile ?? 'cut-stone' : undefined })}/>
      {row.kind === 'bridge' && <Select label="桥面" value={row.deck} choices={{ stone: '石板', timber: '木板' }} onChange={deck => deck && change({ ...row, deck })}/>}
      {row.kind === 'tunnel' && !row.outlineMm && <Select label="洞道轮廓" value={row.tunnelProfile} choices={{ natural: '自然收放' }}
        automatic="简洁" onChange={tunnelProfile => change({ ...row, tunnelProfile })}/>}
      {row.kind === 'stairs' && <Select label="踏步铺装" value={row.stairProfile} choices={{ 'cut-stone': '整齐石阶' }}
        automatic="简洁" onChange={stairProfile => change({ ...row, stairProfile })}/>}
      <Select label="通行条件" value={row.condition} choices={explorationConditions} onChange={condition => condition && change({ ...row, condition })}/>
      <Meters label="净宽（米）" value={row.widthMm} placeholder="按通路类型" onChange={widthMm => change({ ...row, widthMm })}/>
      <Select label="起点出入侧" value={row.fromSide} choices={explorationDirections} automatic="自动" onChange={fromSide => change({ ...row, fromSide })}/>
      <Select label="终点出入侧" value={row.toSide} choices={explorationDirections} automatic="自动" onChange={toSide => change({ ...row, toSide })}/>
      <Meters label="直通路对齐坐标（米）" value={row.alignmentMm} placeholder="自动" onChange={alignmentMm => change({ ...row, alignmentMm })}/>
    </div>
    {(row.kind === 'corridor' || row.kind === 'tunnel') && <PointList title="途经点" points={row.via} min={0} max={EXPLORATION_LIMITS.routePoints} onChange={via => change({ ...row, via })}
      add={{ x: Math.round(((spaces.find(space => space.id === row.from)?.at.x ?? 0) + (spaces.find(space => space.id === row.to)?.at.x ?? 0)) / 2),
        y: Math.round(((spaces.find(space => space.id === row.from)?.at.y ?? 0) + (spaces.find(space => space.id === row.to)?.at.y ?? 0)) / 2) }}/>}
    {row.outlineMm && <>
      <PointList title="通路自定边界" points={row.outlineMm} min={3} max={EXPLORATION_LIMITS.outlinePoints} add={nextOutlinePoint(row.outlineMm)}
        onChange={outlineMm => change({ ...row, outlineMm })}/>
      <button type="button" className="secondary" onClick={() => change({ ...row, outlineMm: undefined })}>改用自动边界</button>
    </>}
    <button type="button" className="secondary" onClick={remove}>移除通路</button>
  </details>
}
function ChannelFields({ row, change, remove }: { row: Channel; change: (row: Channel) => void; remove: () => void }) {
  return <details className="workspace-advanced"><summary>水道 · {row.widthMm / 1000} 米宽</summary>
    <div className="exploration-fields">
      <Meters label="水道宽（米）" value={row.widthMm} onChange={widthMm => change({ ...row, widthMm: widthMm ?? 0 })}/>
      <Meters label="水面低于基准（米）" value={row.dropMm} onChange={dropMm => change({ ...row, dropMm: dropMm ?? 0 })}/>
    </div>
    <PointList title="水道中心线" points={row.points} min={2} max={EXPLORATION_LIMITS.channelPoints} onChange={points => change({ ...row, points })} add={row.points.at(-1)!}
      renderExtra={(p, update) => <Meters label="该点渠宽（米）" value={p.widthMm} placeholder="沿用水道宽" onChange={widthMm => update({ ...p, widthMm })}/>}/>
    <button type="button" className="secondary" onClick={remove}>移除水道</button>
  </details>
}
function nextId(prefix: string, rows: { id: string }[]) {
  let index = rows.length + 1
  while (rows.some(row => row.id === `${prefix}-${index}`)) index++
  return `${prefix}-${index}`
}

async function explorationImages(project: EditableProject, floorId: string, signal: AbortSignal): Promise<Images> {
  const { exportPng } = await import('../../platform/browser/render/renderer')
  const { toBundle } = await import('../../application/workspace/project')
  const bundle = toBundle(project), options = { floorId, longEdgePx: 1080, signal }
  const player = await exportPng(bundle, { ...options, audience: 'player' })
  const gm = await exportPng(bundle, { ...options, audience: 'gm' })
  return { player, gm }
}

function DesignPlan({ recipe, onEdit }: { recipe: ExplorationRecipe; onEdit?: () => void }) {
  const design = recipe.design
  if (!design) return null
  const names = new Map(recipe.spaces.map(space => [space.id, space.name]))
  return <section className="exploration-plan" aria-label="探索规划">
    <p>{design.activity}</p>
    <ul aria-label="计划走查">{design.walkthroughs.map(route => <li key={route.id}>{route.name}</li>)}</ul>
    <details className="workspace-advanced"><summary>查看空间与连通关系</summary>
      <ul>{recipe.passages.map(row => <li key={row.id}>
        <strong>{names.get(row.from)} ↔ {names.get(row.to)}</strong> · {explorationPassages[row.kind]} · {explorationConditions[row.condition]}
        {row.reason && <p>{row.reason}</p>}{row.keyAt && <p>钥匙在{names.get(row.keyAt)}</p>}
      </li>)}</ul>
    </details>
    {onEdit && <button type="button" className="secondary" onClick={onEdit}>按当前规划编辑空间与通路</button>}
  </section>
}

const comparisonNames = { distance: '路线长度', width: '通行净宽', movement: '移动代价', exposure: '岗哨视线', access: '钥匙要求' }
const metres = (mm: number) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(mm / 1000)

function DesignReview({ recipe, design }: { recipe: ExplorationRecipe; design: NonNullable<NonNullable<Candidate['exploration']>['design']> }) {
  const names = new Map(recipe.spaces.map(row => [row.id, row.name])), routeNames = new Map(design.walkthroughs.map(row => [row.id, row.name]))
  return <details className="workspace-advanced" open>
    <summary>入口走查 · {design.walkthroughs.filter(row => row.ok).length}/{design.walkthroughs.length} 条通过</summary>
    <ul>{design.walkthroughs.map(row => <li key={row.id}>
      <strong>{row.name}</strong> · {row.ok ? `已通过 ${metres(row.testedWidthMm)} 米净宽 · ${metres(row.lengthMm)} 米` : row.issues.map(issue => issue.message).join('；')}
      {row.ok && row.movementCostMm > row.lengthMm + 1 && ` · 按地面代价折合 ${metres(row.movementCostMm)} 米`}
    </li>)}</ul>
    {design.gates.length > 0 && <ul aria-label="钥匙与栅门">{design.gates.map(row => <li key={row.id}>
      {row.ok ? `从${row.fromEntries.map(id => names.get(id)).join('、')}可先到${names.get(row.keyAt)}取钥匙，开门后通行。` : row.issues.map(issue => issue.message).join('；')}
    </li>)}</ul>}
    {design.comparisons.length > 0 && <ul aria-label="路线取舍">{design.comparisons.map(row => <li key={row.id}>
      {comparisonNames[row.by]}{row.ok ? '有区别' : '未通过'} · {row.routes.map(id => routeNames.get(id)).join(' / ')}
    </li>)}</ul>}
    {design.inaccessible.length > 0 && <p className="asset-error">无法从公开入口到达{design.inaccessible.map(row => names.get(row.id)).join('、')}。</p>}
  </details>
}

export default function ExplorationGenerationPanel({ active, disabled, onAdopt }: {
  active: boolean; disabled: boolean; onAdopt: (project: EditableProject) => void
}) {
  const [request, setRequest] = useState<Request>(() => briefSample('sewer'))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [candidate, setCandidate] = useState<CandidatePreview | null>(null)
  const [audience, setAudience] = useState<Audience>('player')
  const [viewingOriginal, setViewingOriginal] = useState(false)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const operation = useRef<AbortController | null>(null)
  const selected = useRef<HTMLInputElement>(null)
  useEffect(() => () => { operation.current?.abort(); operation.current = null }, [])
  useEffect(() => { if (!active) operation.current?.abort() }, [active])
  useEffect(() => {
    if (!candidate) return
    const images = viewingOriginal && candidate.original ? candidate.original : candidate.images
    const url = URL.createObjectURL(images[audience])
    setImageUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [candidate, audience, viewingOriginal])

  const brief = request.recipe.kind === 'exploration-brief' ? request.recipe : undefined
  const manual = request.recipe.kind === 'exploration' ? request.recipe : undefined
  const plan = useMemo(() => {
    if (manual) return
    try {
      const resolved = resolveMapGenerate(parseMapGenerate(JSON.parse(JSON.stringify(request))))
      if (resolved.recipe.kind === 'exploration') return { request: { ...resolved, recipe: resolved.recipe }, recipe: resolved.recipe }
    } catch { /* On preview, the shared parser reports the concrete issue. */ }
  }, [request, manual])
  const selectRequest = (next: Request) => { setRequest(next); setError(null) }
  const edit = (changes: Partial<ExplorationRecipe>) => setRequest(value => value.recipe.kind === 'exploration'
    ? { ...value, recipe: { ...value.recipe, ...changes } } : value)
  const editBrief = (changes: Partial<ExplorationBrief>) => setRequest(value => value.recipe.kind === 'exploration-brief'
    ? { ...value, recipe: { ...value.recipe, ...changes } } : value)
  const chooseStyle = (style: NonNullable<ExplorationRecipe['style']>) => setRequest(value => ({ ...value,
    operations: value.operations.filter(row => row.kind !== 'art-style'), recipe: { ...value.recipe, style } }))
  const chooseSetting = (setting: ExplorationBrief['setting']) => {
    if (!brief) return
    const title = request.title === briefSample(brief.setting).title ? briefSample(setting).title : request.title
    selectRequest({ ...request, title, recipe: { ...brief, setting } })
  }
  const addSpace = () => {
    if (!manual) return
    const { widthMm, heightMm } = mapDimensions(request)
    const recipe = manual
    const id = nextId('space', recipe.spaces), center = [
      { x: .22, y: .24 }, { x: .75, y: .24 }, { x: .22, y: .73 }, { x: .75, y: .73 }, { x: .50, y: .50 },
    ].map(p => ({ x: Math.round(p.x * widthMm), y: Math.round(p.y * heightMm) }))
      .find(p => recipe.spaces.every(row => Math.hypot(row.at.x - p.x, row.at.y - p.y) > 4200))
    edit({ spaces: [...recipe.spaces, { id, name: `空间 ${recipe.spaces.length + 1}`, role: 'gallery', at: center ?? { x: 5000, y: 5000 }, elevationMm: 0, visibility: 'public', clearSides: [] }] })
  }
  const load = async (file: File | undefined) => {
    if (!file) return
    try {
      selectRequest(explorationRequest(JSON.parse((await file.text()).replace(/^\uFEFF/, ''))))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }
  const preview = async () => {
    operation.current?.abort()
    const controller = new AbortController(), signal = controller.signal, input = request
    operation.current = controller; setBusy(true); setError(null)
    try {
      const { generateMapCandidate } = await import('../../platform/browser/content/map-authoring')
      // Clearing an optional form field omits it from the request, as JSON import does.
      const raw = JSON.parse(JSON.stringify(input)), resolved = resolveMapGenerate(parseMapGenerate(raw))
      if (resolved.recipe.kind !== 'exploration') throw new Error('请选择探索场景配方。')
      const output = await generateMapCandidate(raw, taskBudgetProfile('standard'), false, signal)
      const images = await explorationImages(output.project, output.floorId, signal)
      signal.throwIfAborted()
      setCandidate({ input, recipe: resolved.recipe, output, images }); setAudience('player'); setViewingOriginal(false)
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (operation.current === controller) { operation.current = null; setBusy(false) }
    }
  }
  const compareOriginal = async () => {
    if (!candidate) return
    if (candidate.original) { setViewingOriginal(true); return }
    const controller = new AbortController(), signal = controller.signal
    operation.current = controller; setBusy(true); setError(null)
    try {
      const { restyleMapCandidate } = await import('../../platform/browser/content/map-authoring')
      const { project, floorId } = candidate.output
      const original = await restyleMapCandidate(project, floorId, 'original', taskBudgetProfile('standard'), signal)
      const images = await explorationImages(original, floorId, signal)
      signal.throwIfAborted()
      setCandidate(value => value === candidate ? { ...candidate, original: images } : value)
      setViewingOriginal(true)
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (operation.current === controller) { operation.current = null; setBusy(false) }
    }
  }
  const review = candidate?.output.exploration, current = candidate?.input === request
  const simplerTunnels = current ? review?.routes.filter(row => row.tunnelProfile === 'standard') ?? [] : []
  const outputStyle = candidate && explorationArtStyles[candidate.output.artStyle as keyof typeof explorationArtStyles]
  const selectedStyle = request.operations.findLast(row => row.kind === 'art-style')?.style ?? request.recipe.style ?? 'original'
  const dimensions = mapDimensions(request)
  return <section aria-label="探索场景生成" className="exploration-generation">
    <fieldset className="generation-form-fields" disabled={busy || disabled}>
      <div className="generation-creative-fields exploration-fields">
        {brief && <Select label="题材" value={brief.setting} choices={explorationSettings} onChange={setting => setting && chooseSetting(setting)}/>}
        {manual && <Select label="氛围" value={manual.mood} choices={explorationMoods} onChange={mood => mood && edit({ mood })}/>}
        <Select label="成图画风" value={selectedStyle} choices={explorationArtStyles} onChange={style => style && chooseStyle(style)}/>
      </div>
    </fieldset>
    {error && <p className="asset-error" role="alert">{error}</p>}
    <div className="exploration-actions">
      <button type="button" className="primary generation-preview-button" disabled={disabled || busy || manual?.spaces.length === 0} onClick={() => void preview()}>{busy ? '正在生成…' : '生成探索预览'}</button>
      {busy && <button type="button" className="secondary" onClick={() => operation.current?.abort()}>取消生成</button>}
    </div>
    <details className="workspace-advanced generation-advanced">
      <summary>高级与精细参数</summary>
      <fieldset className="generation-advanced-fields generation-form-fields" disabled={busy || disabled}>
        <div className="exploration-actions">
          {!brief && <button type="button" className="secondary" disabled={busy || disabled} onClick={() => selectRequest(briefSample('sewer'))}>按题材规划</button>}
          <button type="button" className="secondary" disabled={busy || disabled} onClick={() => selectRequest(blank())}>从空白开始</button>
          {manual && <>
            <button type="button" className="secondary" disabled={busy || disabled} onClick={() => selectRequest(sample('sewer'))}>下水道示例</button>
            <button type="button" className="secondary" disabled={busy || disabled} onClick={() => selectRequest(sample('mine'))}>矿井示例</button>
          </>}
          <button type="button" className="secondary" disabled={busy || disabled} onClick={() => selected.current?.click()}>导入配方</button>
          <input ref={selected} hidden type="file" accept=".json,application/json" onChange={event => { void load(event.target.files?.[0]); event.target.value = '' }}/>
        </div>
        <div className="exploration-fields">
          <label>地图名称<input value={request.title} onChange={event => setRequest({ ...request, title: event.target.value })}/></label>
          <Meters label="地图宽（米）" value={request.widthMm} placeholder={brief && String(dimensions.widthMm / 1000)} onChange={widthMm => setRequest({ ...request, widthMm: brief ? widthMm : widthMm ?? 0 })}/>
          <Meters label="地图高（米）" value={request.heightMm} placeholder={brief && String(dimensions.heightMm / 1000)} onChange={heightMm => setRequest({ ...request, heightMm: brief ? heightMm : heightMm ?? 0 })}/>
          <Select label="画法" value={request.recipe.finish} choices={explorationFinishes} onChange={finish => finish && (brief ? editBrief({ finish }) : edit({ finish }))}/>
          {brief && <Select label="氛围" value={brief.mood} choices={explorationMoods} onChange={mood => mood && editBrief({ mood })}/>}
        </div>
        {brief && <>
          <div className="exploration-actions">
            <label className="building-check"><input type="checkbox" checked={brief.alternateRoute} onChange={event => editBrief({ alternateRoute: event.target.checked })}/>安排备用路线</label>
            <label className="building-check"><input type="checkbox" checked={brief.keyedShortcut} onChange={event => editBrief({ keyedShortcut: event.target.checked })}/>安排钥匙与栅门</label>
            <label className="building-check"><input type="checkbox" checked={brief.secretRoom} onChange={event => editBrief({ secretRoom: event.target.checked })}/>安排秘密空间</label>
          </div>
          {plan && <DesignPlan recipe={plan.recipe} onEdit={() => selectRequest(plan.request)}/>}
        </>}
        {manual && <>
          <DesignPlan recipe={manual}/>
          <h3>空间</h3>
          <p className="asset-muted">位置从画布左上角量起。先放入口和主要空间，再指定如何通行。</p>
          {manual.spaces.map(row => <SpaceFields key={row.id} row={row} change={value => edit({ spaces: manual.spaces.map(old => old.id === row.id ? value : old) })}
            remove={() => edit({ spaces: manual.spaces.filter(old => old.id !== row.id), passages: manual.passages.filter(link => link.from !== row.id && link.to !== row.id) })}/>)}
          <button type="button" className="secondary" disabled={manual.spaces.length >= EXPLORATION_LIMITS.spaces} onClick={addSpace}>添加空间</button>
          <h3>通路</h3>
          {manual.passages.map(row => <PassageFields key={row.id} row={row} spaces={manual.spaces} change={value => edit({ passages: manual.passages.map(old => old.id === row.id ? value : old) })}
            remove={() => edit({ passages: manual.passages.filter(old => old.id !== row.id) })}/>)}
          <button type="button" className="secondary" disabled={manual.spaces.length < 2 || manual.passages.length >= EXPLORATION_LIMITS.passages} onClick={() => {
            const [from, to] = manual.spaces, id = nextId('link', manual.passages)
            edit({ passages: [...manual.passages, { id, from: from.id, to: to.id, kind: 'corridor', condition: 'open', deck: 'stone', via: [] }] })
          }}>添加通路</button>
          <h3>水道</h3>
          {manual.channels.map(row => <ChannelFields key={row.id} row={row} change={value => edit({ channels: manual.channels.map(old => old.id === row.id ? value : old) })}
            remove={() => edit({ channels: manual.channels.filter(old => old.id !== row.id) })}/>)}
          <button type="button" className="secondary" disabled={manual.channels.length >= EXPLORATION_LIMITS.channels} onClick={() => edit({ channels: [...manual.channels, {
            id: nextId('channel', manual.channels), points: [{ x: Math.round(dimensions.widthMm / 2), y: 400 }, { x: Math.round(dimensions.widthMm / 2), y: dimensions.heightMm - 400 }],
            widthMm: 2000, dropMm: 1100,
          }] })}>添加水道</button>
        </>}
        {(request.operations.some(row => row.kind !== 'art-style') || request.checks.length + request.heightChecks.length > 0) && <p className="asset-muted">已保留导入配方的坐标操作与附加检查。移动空间后请复核这些固定坐标。</p>}
      </fieldset>
    </details>
    {candidate && review && <section aria-label="探索预览" className="exploration-preview">
      <div className="exploration-actions">
        <button type="button" className="secondary" aria-pressed={audience === 'player'} onClick={() => setAudience('player')}>玩家图</button>
        <button type="button" className="secondary" aria-pressed={audience === 'gm'} onClick={() => setAudience('gm')}>主持人图</button>
      </div>
      {candidate.output.artStyle !== 'original' && <div className="exploration-actions">
        <button type="button" className="secondary" disabled={busy} aria-pressed={!viewingOriginal} onClick={() => setViewingOriginal(false)}>{outputStyle ? `成图 · ${outputStyle}` : '成图'}</button>
        <button type="button" className="secondary" disabled={busy || disabled} aria-pressed={viewingOriginal} onClick={() => void compareOriginal()}>原画对照</button>
      </div>}
      {imageUrl && <img src={imageUrl} alt={audience === 'gm' ? '探索场景主持人预览' : '无房间名的探索场景玩家预览'}/>}
      <p role="status">{current ? `${review.routes.filter(row => row.ok).length}/${review.routes.length} 条通路通过净宽或阻断检查 · ${explorationMoods[review.mood]}` : '参数已修改，当前显示上一次预览。'}</p>
      {review.design && <DesignReview recipe={candidate.recipe} design={review.design}/>}
      {simplerTunnels.length > 0 && <ul>{simplerTunnels.map(row => <li key={row.id}>
        {candidate.recipe.spaces.find(space => space.id === row.from)?.name} ↔ {candidate.recipe.spaces.find(space => space.id === row.to)?.name} · 为保留净宽和接合，采用简洁洞道。
      </li>)}</ul>}
      {(!review.ok || review.missingFixtures.length > 0 || candidate.output.routeChecks.some(row => !row.ok) || candidate.output.heightChecks.some(row => !row.ok)) && <ul>
        {review.routes.filter(row => !row.ok).map(row => <li key={row.id}>{candidate.recipe.spaces.find(space => space.id === row.from)?.name} ↔ {candidate.recipe.spaces.find(space => space.id === row.to)?.name} · {row.issues?.map(issue => issue.message).join('；')}</li>)}
        {review.waters.filter(row => !row.ok).map(row => <li key={row.id}>{row.id} · 水位或阻行检查失败</li>)}
        {!review.privateRoutesOk && <li>主持人通路的秘密入口或净宽未通过。若入口附近摆了器具，可在对应公开房间留出靠墙通行带。</li>}
        {candidate.output.routeChecks.filter(row => !row.ok).map(row => <li key={row.id}>{row.id} · {row.issues.map(issue => issue.message).join('；')}</li>)}
        {candidate.output.heightChecks.filter(row => !row.ok).map(row => <li key={row.id}>{row.id} · 高差检查未通过</li>)}
        {review.missingFixtures.map(row => <li key={row.id}>{row.name} · 空间不足，缺少主要器具</li>)}
      </ul>}
      <button type="button" className="primary" disabled={disabled || busy || !current || !review.ok
        || [...candidate.output.routeChecks, ...candidate.output.heightChecks].some(row => !row.ok && (!('required' in row) || row.required))}
        onClick={() => onAdopt(candidate.output.project)}>采用并另存新工程</button>
    </section>}
  </section>
}
