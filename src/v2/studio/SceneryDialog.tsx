import { Dice5, LockKeyhole, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  expandedBoundsMm, isLayerLocked, pointInPolygonMm, type PathV2, type TerrainAreaV2,
  type WorldDocumentV2, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'
import { MAX_WOODLAND_TREES, planStreet, planWoodland, type StreetLot, type StreetOptions, type WoodlandOptions } from '@sceneweave/generators'
import { MapPreview } from './MapPreview.js'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'
import { drawStreetPreview, drawWoodlandPreview, sceneryFrame, terraceNames } from './scenery-preview.js'

interface Props {
  engine?: SceneweaveThreeEngine
  source: PathV2 | TerrainAreaV2
  doc: WorldDocumentV2
  view: WorldViewV2
  store: WorldStore
  onClose: () => void
  onPlaced: (houses: boolean, expanded: boolean) => void
}

const roofNames = { gable: '双坡顶', hip: '四坡顶', flat: '平顶', none: '无顶' }
const sides = { both: '两侧', left: '左侧', right: '右侧' } as const
const species = { mixed: '混合林', 'broadleaf-tree': '阔叶林', 'pine-tree': '松林' } as const

export default function SceneryDialog({ engine, source, doc, view, store, onClose, onPlaced }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const street = source.kind === 'road'
  const [seed, setSeed] = useState('19')
  const [side, setSide] = useState<StreetOptions['side']>('both')
  const [layout, setLayout] = useState<NonNullable<StreetOptions['layout']>>(
    doc.packId === 'fantasy-medieval' ? 'terraced' : 'detached')
  const [setbackMm, setSetback] = useState(1000)
  const [count, setCount] = useState('80')
  const [trees, setTrees] = useState<WoodlandOptions['species']>('mixed')
  const [pinned, setPinned] = useState<StreetLot[]>([])
  // Unpinning permits a future reroll. It shouldn't immediately replace the house on screen.
  const [released, setReleased] = useState<StreetLot[]>([])
  const [variants, setVariants] = useState<Record<string, number>>({})
  const [selection, select] = useState('')
  const [failure, setFailure] = useState('')
  const validSeed = seed !== '' && Number.isSafeInteger(Number(seed))
  const validCount = Number.isInteger(Number(count)) && Number(count) > 0 && Number(count) <= MAX_WOODLAND_TREES
  const valid = validSeed && (street || validCount)
  const title = street ? '沿路建房' : '区域植林'
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  const draft = useMemo(() => {
    if (!valid) return null
    try {
      if (source.kind === 'road') {
        const lots = planStreet(doc, source.id, { layout, side, seed: Number(seed), setbackMm, variants, pinned: [...released, ...pinned] })
        const points = lots.flatMap(item => item.room.polygonMm)
        const boundsMm = expandedBoundsMm(view.boundsMm, points)
        const fit = sceneryFrame([...source.centerlineMm, ...points], source.widthMm / 2 + 800)
        return { lots, fit, boundsMm, forest: [], total: lots.length }
      }
      if (source.kind === 'ground') {
        const forest = planWoodland(doc, source.id, { seed: Number(seed), count: Number(count), species: trees })
        return { forest, lots: [], fit: sceneryFrame(source.polygonMm, 400), boundsMm: view.boundsMm, total: forest.length }
      }
    } catch {
      return null
    }
    return null
  }, [valid, source, doc, view, seed, side, layout, setbackMm, variants, pinned, released, count, trees])
  const lots = draft?.lots ?? []
  useEffect(() => {
    if (draft?.lots.length) return engine?.prepareBuildingMaterials(draft.lots)
  }, [engine, draft])
  const current = lots.find(item => item.key === selection) ?? lots[0]
  const locked = !!current && pinned.some(item => item.key === current.key)
  const expands = !!draft && draft.boundsMm !== view.boundsMm
  const error = !validSeed ? '请输入整数种子。' : !street && !validCount ? '请输入 1 到 10,000 之间的整数。'
    : !draft ? '这处地形无法预览，请检查选区。'
      : !draft.total ? street ? '道路旁没有足够空地。请延长道路，或尝试其他退距。' : '没有适合种树的空地，请扩大地面范围或移开障碍。' : ''
  function resetUnpinned() {
    setFailure('')
    setVariants({})
    setReleased([])
  }
  function changeSeed(next: string) {
    resetUnpinned()
    setSeed(next)
  }
  function place() {
    if (!draft?.total || view.audience !== 'gm') return
    if (doc !== store.getSnapshot() || isLayerLocked(doc, source.layerId) || view.floor.id !== source.floorId) {
      setFailure('地图或图层已改变，请重新选择后预览。')
      return
    }
    const ids = street ? store.addBuildingsBatch(draft.lots) : store.addPropsBatch(draft.forest, { requireAll: true })
    if (!ids.length) { setFailure('无法放置，请检查图层、门窗和周围的建筑。'); return }
    onPlaced(street, expands)
  }
  return <dialog ref={dialog} className="sw-modal-backdrop sw-scenery" aria-labelledby="sw-scenery-title"
    onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="sw-modal">
      <header className="sw-modal-header">
        <h2 id="sw-scenery-title">{title}</h2>
        <button className="sw-icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="sw-modal-body sw-scenery-body">
        {street && <div className="sw-street-layout">
          <div role="group" aria-label="街道布局" className="sw-segmented">
            {(['terraced', 'detached'] as const).map(key => <button type="button" key={key} aria-pressed={layout === key}
              disabled={!!pinned.length} onClick={() => { setLayout(key); select(''); resetUnpinned() }}>
              {key === 'terraced' ? '连排街坊' : '独栋住宅'}</button>)}
          </div>
          <span>{layout === 'terraced' ? '相邻住户共墙，每户可单独改屋顶和外观层数。' : '房子之间留出空地，四面都能开窗。'}</span>
        </div>}
        <div className="sw-scenery-settings">
          {street ? <>
            <div>沿绘制方向<div role="group" aria-label="建房位置" className="sw-segmented">
              {(Object.keys(sides) as StreetOptions['side'][]).map(key => <button type="button" key={key} aria-pressed={side === key}
                disabled={!!pinned.length} onClick={() => { setSide(key); resetUnpinned() }}>{sides[key]}</button>)}
            </div></div>
            <label>距路边至少 {setbackMm / 1000} 米
              <input type="range" min="500" max="5000" step="250" value={setbackMm} aria-label="建筑退距" disabled={!!pinned.length}
                onChange={event => { setSetback(event.target.valueAsNumber); resetUnpinned() }} />
            </label>
          </> : <>
            <label>林地类型<select value={trees} onChange={event => { setTrees(event.target.value as WoodlandOptions['species']); setFailure('') }}>
              {Object.entries(species).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <label>目标棵数<input type="number" min="1" max={MAX_WOODLAND_TREES} step="1" value={count}
              onChange={event => { setCount(event.target.value); setFailure('') }} /></label>
          </>}
          <div><label htmlFor="sw-scenery-seed">种子</label><div className="sw-generator-seed">
            <input id="sw-scenery-seed" type="number" step="1" value={seed} onChange={event => changeSeed(event.target.value)} />
            <button type="button" className="sw-button" onClick={() => changeSeed(String((Number(seed) + 1) >>> 0))}>
              <Dice5 size={15} aria-hidden="true" />{street ? '换一条街' : '换一片林'}</button>
          </div></div>
        </div>
        {draft && <MapPreview label={title + '预览'} view={expands ? { ...view, boundsMm: draft.boundsMm } : view}
          gridVisible={false} fit={draft.fit}
          overlay={context => {
            if (source.kind === 'road') drawStreetPreview(context, lots, current, pinned)
            if (source.kind === 'ground') drawWoodlandPreview(context, source.polygonMm, draft.forest)
          }}
          onGesture={street ? (_, point, phase) => {
            if (phase !== 'end') return
            const hit = lots.find(item => pointInPolygonMm(point, item.room.polygonMm))
            if (hit) select(hit.key)
          } : undefined} />}
        {current && <div className="sw-scenery-house">
          <label>查看<select aria-label="预览建筑" value={current.key} onChange={event => select(event.target.value)}>
            {lots.map((lot, index) => <option key={lot.key} value={lot.key}>{index + 1} 号 · {lot.room.name}</option>)}
          </select></label>
          <span>{current.frontage && current.frontage.storeys + ' 层 · '}
            {current.frontage && current.roof.style === 'flat'
              ? current.frontage.terrace ? terraceNames[current.frontage.terrace] : '天台'
              : roofNames[current.roof.style]} · 首层 {current.openings.filter(o => o.kind === 'window').length} 扇窗</span>
          <button type="button" className="sw-button" disabled={locked} onClick={() => {
            setFailure('')
            setReleased(released.filter(h => h.key !== current.key))
            setVariants(previous => ({ ...previous, [current.key]: (previous[current.key] ?? 0) + 1 }))
          }}>换这栋</button>
          <button type="button" className="sw-button" aria-pressed={locked}
            onClick={() => {
              setPinned(locked ? pinned.filter(h => h.key !== current.key) : [...pinned, current])
              setReleased(locked ? [...released, current] : released.filter(h => h.key !== current.key))
            }}>
            <LockKeyhole aria-hidden="true" size={14} />{locked ? '取消固定' : '固定这栋'}</button>
        </div>}
        <p className="sw-scenery-help">{street
          ? pinned.length ? '已固定 ' + pinned.length + ' 栋。换种子会保留它们，全部取消固定后可调整布局、位置和退距。'
            : layout === 'terraced' ? '点击选房。金色是门，浅蓝是窗，围栏表示天台。街道太短或遇到障碍时可能只放下一户。'
              : '点击预览选房。金色是门，浅蓝是窗。固定喜欢的房子后，可以再换一条街。'
          : '树木会避开道路、水域、建筑和已有物件。空地不足时会减少棵数，放置后每棵树都可单独编辑。'}</p>
        {(error || failure) && <div className="sw-error-banner" role="alert">{error || failure}</div>}
        <div className="sw-modal-actions">
          <span role="status">{source.visibility === 'gm' ? '仅主持人' : '公开'} · {expands ? '将自动扩图 · ' : ''}可一次撤销</span>
          <button className="sw-button" type="button" onClick={onClose}>取消</button>
          <button className="sw-button sw-button-primary" type="button" disabled={!draft?.total || !!error} onClick={place}>
            {street ? '放置 ' + (draft?.total ?? 0) + (layout === 'terraced' ? ' 户住宅' : ' 栋建筑') : '种下 ' + (draft?.total ?? 0) + ' 棵树'}
          </button>
        </div>
      </div>
    </div>
  </dialog>
}
