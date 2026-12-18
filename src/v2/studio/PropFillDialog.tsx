import { Dice5, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PropCategory, PropV2, WorldDocumentV2, WorldStore, WorldViewV2 } from '@sceneweave/core'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'
import { MAX_FILL_PROPS, planPropFillSteps, type FillSource } from '@sceneweave/generators'
import { CatalogPreview } from './CatalogPreview.js'
import { FillPreview } from './FillPreview.js'
import { FILL_PRESETS } from './fill-palette.js'
import { fillEntryItem, fillPlanOptions, fillSamples, fillTargets, presetSettings,
  type FillEntry, type FillSamples, type FillSettings } from './fill-settings.js'
import { getPropCatalogItem, PROP_CATALOG, PROP_GROUP_LABELS } from './prop-catalog.js'
import './prop-fill.css'

interface Props {
  engine?: SceneweaveThreeEngine
  doc: WorldDocumentV2
  view: WorldViewV2
  store: WorldStore
  selection: readonly { kind: string; id: string }[]
  initialTargetId?: string
  stamps?: readonly { category: PropCategory }[]
  previous?: FillSettings
  onClose: () => void
  onPlaced: (settings: FillSettings, target: FillSource) => void
}

const entryKey = (entry: FillEntry) => 'category' in entry ? entry.category : 'sample:' + entry.sampleId
const empty: Omit<PropV2, 'id'>[] = []

function MixEditor({ entries, samples, onChange }: {
  entries: FillEntry[]; samples: FillSamples; onChange: (entries: FillEntry[]) => void
}) {
  const [choice, setChoice] = useState('')
  const keys = new Set(entries.map(entryKey))
  const next: FillEntry = choice.startsWith('sample:') ? { sampleId: choice.slice(7), weight: '1' }
    : { category: choice as PropCategory, weight: '1' }
  const [limit, setLimit] = useState(50)
  return <div className="sw-fill-mix">
    <div className="sw-fill-line">
      <strong>物件组合 · {entries.length} 种</strong>
      <button className="sw-button" type="button" disabled={!entries.length} onClick={() => onChange([])}>清空组合</button>
    </div>
    <div className="sw-fill-line">
      <select aria-label="选择物件或地图样本" value={choice} onChange={e => setChoice(e.target.value)}>
        <option value="" disabled>从物件库或样本中选择</option>
        {samples.size > 0 && <optgroup label="本层样本">
          {[...samples].map(([id, sample], i) => <option value={'sample:' + id} key={id}>
            {i + 1} · {sample.item.name}{sample.private ? ' · 隐藏' : sample.selected ? ' · 所选' : ''}
          </option>)}
        </optgroup>}
        {Object.entries(PROP_GROUP_LABELS).map(([group, label]) => <optgroup key={group} label={label}>
          {PROP_CATALOG.filter(item => item.group === group).map(item =>
            <option key={item.category} value={item.category}>{item.label}</option>)}
        </optgroup>)}
      </select>
      <button type="button" className="sw-button" disabled={!choice || keys.has(choice)} onClick={() => onChange([...entries, next])}>
        <Plus size={14} aria-hidden="true" />添加</button>
      <button type="button" className="sw-button" disabled={!choice} onClick={() => onChange([next])}>只用它</button>
    </div>
    <div className="sw-fill-items">
      {entries.slice(0, limit).map((entry, index) => {
        const item = fillEntryItem(entry, samples)
        const label = item?.name ?? '失效样本'
        const catalog = item && getPropCatalogItem(item.category)
        return <div key={entryKey(entry)} className="sw-fill-line">
          {catalog && <CatalogPreview item={catalog} />}
          <span title={label}>{label}{'sampleId' in entry && <small> · 样本</small>}</span>
          <label>权重<input type="number" aria-label={label + '权重'} min="0.01" step="any" value={entry.weight}
            onChange={e => onChange(entries.with(index, { ...entry, weight: e.target.value }))} /></label>
          <button type="button" className="sw-icon-button" aria-label={'移除' + label} onClick={() => onChange(entries.toSpliced(index, 1))}>
            <X size={15} /></button>
        </div>
      })}
      {entries.length > limit && <button type="button" className="sw-button" onClick={() => setLimit(limit + 50)}>显示更多</button>}
    </div>
    <p className="sw-fill-tip">权重越大越常出现。选中地图上的物件再打开，可复用它的模型和贴图。</p>
  </div>
}

export default function PropFillDialog({ doc, view, store, selection, initialTargetId, stamps, previous, onClose, onPlaced, engine }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const targets = useMemo(() => fillTargets(doc, view), [doc, view])
  const samples = useMemo(() => {
    const ids = new Set(selection.filter(ref => ref.kind === 'prop').map(ref => ref.id))
    return fillSamples(doc, view, ids, previous)
  }, [doc, view, selection, previous])
  const [targetId, setTarget] = useState(() => targets.find(t => t.id === initialTargetId)?.id
    ?? targets.find(t => !t.locked)?.id ?? targets[0]?.id)
  const target = targets.find(t => t.id === targetId)
  const road = target?.kind === 'road'
  const [settings, update] = useState(() => {
    const defaults = presetSettings(target?.defaultPreset ?? 'grove')
    const entries: FillEntry[] = stamps?.map(({ category }) => ({ category, weight: '1' }))
      ?? [...samples].filter(([, sample]) => sample.selected).map(([sampleId]) => ({ sampleId, weight: '1' }))
    if (!entries.length) return defaults
    return { ...defaults, preset: '', entries, min: '90', max: '110', spacing: road ? '2' : '0.6' }
  })
  const [failure, setFailure] = useState('')
  function edit(patch: Partial<FillSettings>) {
    setFailure('')
    update({ ...settings, ...patch })
  }
  function changeTarget(id: string) {
    const next = targets.find(t => t.id === id)
    if (next && next.defaultPreset !== target?.defaultPreset && settings.preset === target?.defaultPreset) {
      edit(presetSettings(next.defaultPreset, settings.seed))
    } else setFailure('')
    setTarget(id)
  }
  const config = useMemo(() => fillPlanOptions(settings, target, samples), [settings, target, samples])
  const [plan, setPlan] = useState<{ config: typeof config; draft: typeof empty; error: string }>()
  useEffect(() => {
    if (!target || !config.options) return
    const steps = planPropFillSteps(doc, target, config.options)
    let frame: number
    function advance() {
      try {
        const deadline = performance.now() + 7
        do {
          const step = steps.next()
          if (step.done) {
            const draft = step.value
            setPlan({ config, draft, error: draft.length ? '' : '放不下物件，请减小间距、尺寸或改选更大的范围。' })
            return
          }
        } while (performance.now() < deadline)
        frame = requestAnimationFrame(advance)
      } catch {
        setPlan({ config, draft: empty, error: '无法生成预览，请检查目标区域和样本。' })
      }
    }
    frame = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(frame)
  }, [config, doc, target])
  const busy = !!target && !!config.options && plan?.config !== config
  const result = plan?.config === config ? plan : { draft: empty, error: config.error }
  useEffect(() => engine?.preparePropFill(result.draft), [engine, result.draft])
  const total = result.draft.length
  const error = failure || result.error
  function place() {
    if (busy || error || !target || target.locked || !total || view.audience !== 'gm') return
    if (store.getSnapshot() !== doc) { setFailure('地图已改变，请重新打开预览。'); return }
    const ids = store.addPropsBatch(result.draft, { requireAll: true })
    if (ids.length !== total) { setFailure('未能完整放置，请检查图层和目标范围。'); return }
    onPlaced(settings, target)
  }
  function number(key: 'count' | 'spacing' | 'min' | 'max' | 'setback' | 'seed', label: string, min?: number, max?: number, step = 1) {
    return <label>{label}<input type="number" min={min} max={max} step={step} value={settings[key]}
      onChange={e => edit({ [key]: e.target.value })} /></label>
  }
  return <dialog ref={dialog} className="sw-modal-backdrop sw-fill" aria-labelledby="sw-fill-title"
    onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="sw-modal">
      <header className="sw-modal-header">
        <h2 id="sw-fill-title">批量填充</h2>
        <button className="sw-icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="sw-modal-body sw-fill-body">
        <section className="sw-fill-left" aria-label="范围和布局">
          <div className="sw-fill-line">
            <label>填充范围<select value={targetId ?? ''} onChange={e => changeTarget(e.target.value)}>
              {!targets.length && <option value="">暂无可见范围</option>}
              {targets.map(t => <option key={t.id} value={t.id} disabled={t.locked}>{t.label}</option>)}
            </select></label>
            <label>快速组合<select value={settings.preset} onChange={e => edit(presetSettings(e.target.value, settings.seed))}>
              <option value="" disabled>自定义组合</option>
              {FILL_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select></label>
            {previous && <button type="button" className="sw-button" onClick={() => edit({ ...previous, preset: '' })}>复用上次</button>}
          </div>
          {target && <FillPreview view={view} target={target} draft={result.draft} />}
        </section>
        <section className="sw-fill-right" aria-label="填充规则">
          <div className="sw-fill-settings">
            {road ? <label>沿绘制方向<select value={settings.side} onChange={e => edit({ side: e.target.value as FillSettings['side'] })}>
              <option value="both">两侧</option><option value="left">左侧</option><option value="right">右侧</option>
            </select></label> : <label>排列方式<select value={settings.pattern} onChange={e => edit({ pattern: e.target.value as FillSettings['pattern'] })}>
              <option value="natural">自然散布</option><option value="clusters">成簇分布</option><option value="grid">整齐阵列</option>
            </select></label>}
            <label>朝向<select value={settings.rotation} onChange={e => edit({ rotation: e.target.value as FillSettings['rotation'] })}>
              <option value="random">随机旋转</option><option value="aligned">{road ? '顺着道路' : '沿主边'}</option>
              <option value="jitter">小幅偏转</option>
            </select></label>
            {number('count', '数量上限', 1, MAX_FILL_PROPS)}
            {number('spacing', '净距（米）', 0, undefined, .1)}
            {number('min', '最小比例 %', 1)}
            {number('max', '最大比例 %', 1)}
            {road && number('setback', '路边退距（米）', 0, undefined, .1)}
            <div className="sw-fill-line sw-fill-seed">{number('seed', '种子')}
              <button type="button" className="sw-button" onClick={() => edit({ seed: String((+settings.seed + 1) >>> 0) })}>
                <Dice5 size={15} aria-hidden="true" />换一批</button>
            </div>
          </div>
          <MixEditor entries={settings.entries} samples={samples} onChange={entries => edit({ entries, preset: '' })} />
        </section>
      </div>
      <footer className="sw-modal-actions">
        {error ? <div role="alert">{error}</div> : <span role="status">{busy ? '正在更新预览…' :
          (target?.visibility === 'gm' ? '仅主持人' : '公开') + ' · ' + (total < +settings.count ? '空间有限，预计放下 ' + total + ' 件 · ' : '')
          + '可逐件编辑，整批撤销'}</span>}
        <button type="button" className="sw-button" onClick={onClose}>取消</button>
        <button type="button" className="sw-button sw-button-primary" disabled={busy || !total || !!error} onClick={place}>
          放置 {total} 件</button>
      </footer>
    </div>
  </dialog>
}
