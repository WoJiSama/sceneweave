import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, Bone, Boxes, Brush, Check, ChevronDown, Circle, Download, FlipHorizontal2, Focus, Footprints,
  Hand, Layers3, Maximize, MousePointer2, Plus, Redo2, Rotate3D, RotateCcw, Save, Shield, Sparkles, Star, Undo2, X } from 'lucide-react'
import { attachTokenKit, collectTokenKit, editableTokenPose, editToken, isCoreTokenBodyPart, MINIATURE_ID, reconnectTokenPart, removeTokenBranch, removeTokenSegment, tokenColor, tokenPaints, tokenSubtree } from '@sceneweave/core'
import type { TokenDesign, TokenKit, TokenPaint, TokenPart, TokenVector, WorldStore } from '@sceneweave/core'
import { createMiniatureLibrary, exportProjectArchiveV2 } from '@sceneweave/storage'
import type { StoredMiniature, StoredMiniatureBase, StoredMiniatureSummary } from '@sceneweave/storage'
import type { MiniaturePreset } from '@sceneweave/pack-miniatures'
import type { MiniatureCallbacks, MiniatureGesture, MiniatureViewport } from '@sceneweave/render-three'
import type { StudioSaveStatus } from '../StudioWorkspace.js'
import type { StudioAtlasProps } from '../studio-types.js'
import { PlayerSkinPanel } from './PlayerSkinPanel.js'
import { TokenBaseDimensions, TokenBasePanel } from './TokenBasePanel.js'
import { EditableName, TokenSlider, VectorControls } from './TokenControls.js'
import { decodeBaseTexture } from './base-texture.js'
import { exportWorkshopMiniatureGlb, prepareMapMiniature } from './map-token-library.js'
import { decodeSkinImage } from './player-skin.js'
import { placeTokenKit } from './token-placement.js'
import type { PlacementSite } from './token-placement.js'

const regions: Record<TokenPaint, string> = { skin: '皮肤', cloth: '布料', leather: '皮革', metal: '金属', bone: '骨与角', wood: '木材',
  stone: '底座石面', gold: '铜饰', eye: '眼白', ink: '暗部', warpaint: '战纹', shell: '甲壳' }
const roleNames: Record<TokenPart['role'], string> = { body: '躯干', spine: '脊椎', neck: '脖颈', head: '头部', upperArm: '上臂',
  forearm: '前臂', hand: '手', thigh: '大腿', shin: '小腿', foot: '脚', detail: '细节', gear: '装备', mark: '贴花', scenery: '底座部件',
  segment: '体节', tail: '尾部', leg: '步足' }
const groups = ['身体', '五官', '装备', '底座', '收藏'] as const
function kitGroup(p: TokenPart) {
  if (p.role === 'gear') return '装备'
  if (p.role === 'detail' || p.role === 'mark') return '五官'
  return p.role === 'scenery' ? '底座' : '身体'
}
function PartIcon({ part, size = 17 }: { part: TokenPart; size?: number }) {
  const Icon = part.role === 'gear' ? Shield : part.role === 'mark' ? Brush : part.role === 'scenery' ? Layers3
    : part.role === 'detail' ? Sparkles : ['hand', 'upperArm', 'forearm'].includes(part.role) ? Hand
      : ['foot', 'thigh', 'shin', 'leg'].includes(part.role) ? Footprints : Bone
  return <Icon size={size} aria-hidden="true" />
}
type Pack = typeof import('@sceneweave/pack-miniatures')
type KitEntry = { id: string; kit: TokenKit }
const noRotation: TokenVector = [0, 0, 0]
const attachKit = (design: TokenDesign, kit: TokenKit, parent: TokenPart, at?: TokenVector) => attachTokenKit(design, kit, parent.id, at)
interface Props {
  store: WorldStore; saveStatus: StudioSaveStatus; busyLabel: string | null
  onReturnMap?(token?: StudioAtlasProps['returnToken']): Promise<void>
  onHome(): void; onRetrySave(): void; onNew(preset: MiniaturePreset): Promise<void>
  onOpenSaved?(miniature: StoredMiniature): Promise<void>
}

function useTokenImage(url: string | undefined, decode: (url: string) => Promise<HTMLImageElement>) {
  const [loaded, setLoaded] = useState<{ url: string; image?: HTMLImageElement; error?: string }>()
  useEffect(() => {
    if (!url) return
    let live = true
    void decode(url).then(image => { if (live) setLoaded({ url, image }) })
      .catch(error => { if (live) setLoaded({ url, error: String(error) }) })
    return () => { live = false }
  }, [url, decode])
  return loaded?.url === url ? loaded : undefined
}

export default function TokenWorkshop({ store, saveStatus, busyLabel, onHome, onRetrySave, onNew, onOpenSaved, onReturnMap }: Props) {
  const doc = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const design = doc.extensions![MINIATURE_ID] as TokenDesign
  const pose = design.poses.find(p => p.id === design.activePose)!
  const segmented = design.bodyPlan === 'segmented'
  const block = design.style === 'block'
  const skinUrl = design.playerSkin && doc.assets[design.playerSkin.assetId]?.dataUrl
  const baseTextureId = design.base !== 'none' && design.baseStyle?.pattern === 'image' ? design.baseStyle.textureAssetId : undefined
  const baseUrl = baseTextureId ? doc.assets[baseTextureId]?.dataUrl : undefined
  const [selected, select] = useState(() => design.parts.find(p => p.role === (segmented ? 'segment' : 'head'))?.id ?? design.parts[0].id)
  const part = design.parts.find(p => p.id === selected) ?? design.parts[0]
  const [mode, setMode] = useState<'build' | 'pose'>('build')
  const [baseExpanded, setBaseExpanded] = useState(false)
  const [group, setGroup] = useState<typeof groups[number]>(design.playerSkin ? '装备' : '身体')
  const [armed, arm] = useState<string | null>(null)
  const [site, setSite] = useState<PlacementSite>()
  const [paired, setPaired] = useState(false)
  const [rotation, setRotation] = useState<TokenVector>(noRotation)
  const [axis, setAxis] = useState(1)
  const [pack, setPack] = useState<Pack>()
  const [favorites, setFavorites] = useState<KitEntry[]>([])
  const [savedBases, setSavedBases] = useState<StoredMiniatureBase[]>([])
  const [savedMiniatures, setSavedMiniatures] = useState<StoredMiniatureSummary[]>([])
  const [libraryAction, setLibraryAction] = useState<'saving' | 'opening' | 'exporting' | null>(null)
  const [hover, setHover] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [viewError, setViewError] = useState('')
  const [viewport, setViewport] = useState<MiniatureViewport>()
  const [poseName, setPoseName] = useState('')
  const host = useRef<HTMLDivElement>(null)
  const library = useRef<ReturnType<typeof createMiniatureLibrary> | null>(null)
  const latest = useRef<MiniatureCallbacks>(null!)
  const currentSkin = useTokenImage(skinUrl, decodeSkinImage)
  const currentBase = useTokenImage(baseUrl, decodeBaseTexture)
  const image = currentSkin?.image
  const baseImage = currentBase?.image
  const awaitingImages = Boolean((skinUrl && !image) || (baseUrl && !baseImage))
  const view = awaitingImages ? undefined : viewport
  const viewErrorMessage = viewError || currentSkin?.error || currentBase?.error
  const viewReady = !!view && !viewErrorMessage
  const tokenKits = segmented ? (block ? pack?.blockBurrowerKits : pack?.crawlerKits) : (block ? pack?.blockPlayerKits : pack?.miniatureKits)
  const catalog = [...(tokenKits ?? []), ...(pack?.miniatureBaseDecorations ?? [])]
  const attachPart = (segmented ? pack?.attachCrawlerPart : design.playerSkin ? pack?.attachBlockPlayerPart : undefined) ?? attachKit
  const entries: KitEntry[] = [...catalog.map((kit, i) => ({ id: 'kit-' + i, kit })), ...favorites]
  const targetKit = entries.find(e => e.id === armed)?.kit
  const placementKind = targetKit ? targetKit.parts[0].role === 'scenery' ? 'base' : 'part' : false
  const canPair = segmented && targetKit?.parts[0].role === 'leg'
  function chooseKit(id: string | null) {
    arm(id); setSite(undefined); setRotation(noRotation); setPaired(false); setNotice('')
  }
  function selectPart(id: string) { select(id); setSite(undefined) }
  const placement = useMemo(() => {
    if (!targetKit) return
    try {
      return placeTokenKit(design, targetKit, part.id, site, rotation, canPair && paired, (id, point) => view?.socket(id, point), attachPart)
    } catch (e) { return { error: String(e) } }
  }, [design, targetKit, part.id, site, rotation, canPair, paired, view, attachPart])
  const report = (e: unknown) => setError(e instanceof Error ? e.message : String(e))
  const message = (text: string, error?: unknown) => { setNotice(text); if (error) report(error); else setError('') }
  const commit = (fn: (draft: TokenDesign) => void) => {
    try {
      const before = store.getSnapshot().extensions![MINIATURE_ID] as TokenDesign
      const next = editToken(before, fn)
      store.setExtensionData(MINIATURE_ID, next)
      setError('')
    } catch (e) { view?.setDesign(store.getSnapshot().extensions![MINIATURE_ID] as TokenDesign, image, baseImage); report(e) }
  }
  const updatePart = (patch: Partial<TokenPart>) => commit(d => Object.assign(d.parts.find(p => p.id === part.id)!, patch))
  const previewPart = (patch: Partial<TokenPart>) => view?.previewDesign({ ...design,
    parts: design.parts.map(item => item.id === part.id ? { ...item, ...patch } : item) })
  function attach(point = site, kitId = armed) {
    const kit = entries.find(e => e.id === kitId)?.kit
    if (!kit) return
    try {
      const before = store.getSnapshot().extensions![MINIATURE_ID] as TokenDesign
      const prepared = before === design && point === site && kit === targetKit && placement && 'next' in placement
        ? placement : placeTokenKit(before, kit, part.id, point, kit === targetKit ? rotation : noRotation,
          kit === targetKit && canPair && paired, (id, world) => view?.socket(id, world), attachPart)
      store.setExtensionData(MINIATURE_ID, prepared.next)
      select(prepared.id); chooseKit(null); setError(''); setNotice('已接上' + (kit === targetKit && paired ? '一对步足' : kit.name))
    } catch (e) { report(e) }
  }
  function gesture(id: string, kind: MiniatureGesture, value: TokenVector) {
    commit(d => {
      if (kind === 'move') d.parts.find(p => p.id === id)!.at = value
      else {
        const working = editableTokenPose(d)
        if (kind === 'turn') working.turns[id] = value
        else working.targets[id] = value
      }
    })
  }
  function sculpt(id: string, form: number, radius: number) {
    commit(d => { d.parts.find(p => p.id === id)!.forms[form].radii[0] = radius })
  }
  useLayoutEffect(() => {
    latest.current = { select: selectPart, hover: setHover, edit: gesture, attach, preview: setSite, sculpt }
  })
  useEffect(() => {
    let live = true
    let viewport: MiniatureViewport | undefined
    void import('@sceneweave/pack-miniatures').then(data => { if (live) setPack(data) }).catch(e => { if (live) report(e) })
    void import('@sceneweave/render-three').then(engine => engine.loadMiniatureRenderer()).then(({ MiniatureViewport: View }) => {
      if (!live || !host.current) return
      viewport = new View(host.current, {
        select: id => latest.current.select(id), hover: name => latest.current.hover(name),
        edit: (id, kind, at) => latest.current.edit(id, kind, at),
        sculpt: (id, form, radius) => latest.current.sculpt(id, form, radius),
        attach: (point, kit) => latest.current.attach(point, kit),
        preview: point => latest.current.preview(point),
      })
      setViewport(viewport)
    }).catch(e => { if (live) setViewError('无法开启 3D 视口 · ' + String(e)) })
    const db = createMiniatureLibrary()
    library.current = db
    void db.list().then(items => { if (live) setFavorites(items) }).catch(e => { if (live) report(e) })
    void db.listBases().then(items => { if (live) setSavedBases(items) }).catch(e => { if (live) report(e) })
    void db.listMiniatures().then(items => { if (live) setSavedMiniatures(items) }).catch(e => { if (live) report(e) })
    return () => { live = false; viewport?.dispose(); db.close(); library.current = null }
  }, [])
  useLayoutEffect(() => {
    if (!view) return
    try { view.setDesign(design, image, baseImage); setViewError('') } catch (e) { setViewError('无法显示棋子 · ' + String(e)) }
  }, [view, design, image, baseImage])
  useLayoutEffect(() => { view?.setTools(mode, part.id, placementKind) }, [view, mode, part.id, placementKind])
  useLayoutEffect(() => {
    if (!view) return
    if (placement && 'next' in placement) {
      try { view.setPlacement(placement.next, placement.added) } catch (e) { report(e) }
    } else view.clearPlacement()
  }, [view, placement, image, baseImage])
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') { chooseKit(null); return }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || (event.target as HTMLElement)?.closest('input,select,textarea')) return
      if (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y') {
        event.preventDefault()
        if (event.shiftKey || event.key.toLowerCase() === 'y') store.redo(); else store.undo()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [store])
  async function favorite() {
    try {
      const row = await library.current!.add(collectTokenKit(design.parts, part.id))
      setFavorites(current => [...current, row]); setGroup('收藏'); setNotice('已收藏' + row.kit.name)
    } catch (e) { report(e) }
  }
  async function saveBase(entry: Omit<StoredMiniatureBase, 'id'>) {
    const row = await library.current!.addBase(entry)
    setSavedBases(items => [...items, row])
  }
  async function spine(insert: boolean) {
    try {
      const { changeMiniatureSpine } = await (await import('@sceneweave/render-three')).loadMiniatureRenderer()
      if (host.current) commit(d => select(changeMiniatureSpine(d, part.id, insert)))
    } catch (e) { report(e) }
  }
  function togglePin() {
    const point = view?.position(part.id)
    if (!point) return
    commit(d => {
      const working = editableTokenPose(d)
      if (working.targets[part.id]) delete working.targets[part.id]; else working.targets[part.id] = point
    })
  }
  async function backup() {
    try {
      const { downloadBlob } = await import('../StudioModals.js')
      const bytes = exportProjectArchiveV2(store.getSnapshot())
      downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), doc.name + '.sceneweave2.zip')
    } catch (e) { report(e) }
  }
  async function exportImage() {
    if (!view) return
    try {
      const blob = await view.renderTokenPng()
      const { downloadBlob } = await import('../StudioModals.js')
      downloadBlob(blob,doc.name + '-' + pose.name + '.png')
    } catch (e) { report(e) }
  }
  async function exportModel(forWorldKit = false) {
    if (!viewReady || libraryAction) return
    setLibraryAction('exporting')
    message('')
    try {
      // WorldKit's custom token supplies its own base. Leave the saved design and normal GLB untouched.
      const [bytes, { downloadBlob, safeProjectName }] = await Promise.all([
        exportWorkshopMiniatureGlb(forWorldKit ? { ...design, base: 'none' } : design, image, forWorldKit ? undefined : baseImage),
        import('../StudioModals.js'),
      ])
      const name = doc.name + '-' + pose.name
      const file = forWorldKit ? 'echois-' + safeProjectName(name) : name
      downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'model/gltf-binary' }), file + '.glb')
    } catch (e) { report(e) } finally { setLibraryAction(null) }
  }
  async function saveMiniature(returnToMap = false) {
    const db = library.current
    if (!db || !viewReady || libraryAction) return
    setLibraryAction('saving')
    message('')
    try {
      const prepared = await prepareMapMiniature(store.getSnapshot(), image, baseImage)
      const row = await db.addMiniature(prepared)
      if (library.current !== db) return
      setSavedMiniatures(items => [...items, row])
      message('已存入个人棋子库 · ' + row.name)
      if (returnToMap && onReturnMap) {
        const { name, appearance, assets } = prepared
        await onReturnMap({ id: row.id, placement: { name, appearance, assets, footprint: { mode: 'cells', columns: 1, rows: 1 } } })
      }
    } catch (e) {
      if (library.current === db) report(e)
    } finally {
      if (library.current === db) setLibraryAction(null)
    }
  }
  async function openSavedMiniature(id: string) {
    const db = library.current
    if (!db || !onOpenSaved || libraryAction || !id) return
    setLibraryAction('opening')
    try {
      const row = await db.getMiniature(id)
      if (library.current !== db) return
      if (!row) throw new Error('个人库中找不到这枚棋子。')
      await onOpenSaved(row)
    } catch (e) {
      if (library.current === db) report(e)
    } finally {
      if (library.current === db) setLibraryAction(null)
    }
  }
  function tab(value: 'build' | 'pose') {
    setMode(value); chooseKit(null); setHover('')
  }
  function previewBase(patch: Partial<TokenDesign>) { view?.previewDesign({ ...design, ...patch }) }
  const axialHead = segmented && part.role === 'head' && design.parts.find(p => p.id === part.parent)?.role === 'segment'
  const lockedBody = isCoreTokenBodyPart(design, part)
  const hasPartSculpt = part.scale.some(v => Math.abs(v - 1) > 1e-3) || Math.abs(part.bend) > 1e-3
    || (!lockedBody && part.rotation.some(v => v !== 0))
  const hasPartPose = Boolean(pose.targets[part.id] || pose.turns[part.id]?.some(angle => angle !== 0))
  const hasAnyPose = Object.keys(pose.targets).length > 0 || Object.values(pose.turns).some(angles => angles.some(angle => angle !== 0))
  const forms = design.parts.flatMap(p => p.forms)
  const inks = design.playerSkin ? tokenPaints.filter(region => forms.some(f => f.paint === region && !f.atlas)
    || (design.base !== 'none' && ['stone', 'leather', 'gold'].includes(region)))
    : tokenPaints.filter(region => region !== 'shell' || segmented || forms.some(f => f.paint === 'shell'))
  const branch = new Set(tokenSubtree(design.parts, part.id).map(p => p.id))
  const children = new Map<string | null, TokenPart[]>()
  for (const item of design.parts) {
    if (!children.has(item.parent)) children.set(item.parent, [])
    children.get(item.parent)!.push(item)
  }
  function treeRows(id: string | null, level: number): { part: TokenPart; level: number }[] {
    return (children.get(id) ?? []).flatMap(item => [{ part: item, level }, ...treeRows(item.id, level + 1)])
  }
  const available = group === '收藏' ? favorites : entries.filter(e => e.id.startsWith('kit-') && kitGroup(e.kit.parts[0]) === group)
  const categories = groups.filter(g => !block || !pack || g === '收藏' || catalog.some(kit => kitGroup(kit.parts[0]) === g))
  const partRows = treeRows(null, 0)
  return <main className="tk-workshop">
    <header className="tk-header">
      <button className="sw-icon-button" aria-label="返回首页" title="返回首页" disabled={!!busyLabel || !!libraryAction} onClick={onHome}><ArrowLeft size={18} /></button>
      <div className="tk-brand"><span>Token 棋子绘制</span><EditableName label="棋子名称" value={doc.name} onCommit={name => store.setName(name)} /></div>
      <div className="tk-project-actions">
        {onReturnMap && <>
          <button type="button" className="sw-button" disabled={!!libraryAction || !!busyLabel}
            onClick={() => void onReturnMap().catch(report)}>返回地图</button>
          <button type="button" className="sw-button sw-button-primary" disabled={!viewReady || !!libraryAction || !!busyLabel}
            onClick={() => void saveMiniature(true)}>存入并回地图落子</button>
        </>}
        <label className="tk-new"><Plus size={15} /><select aria-label="新建棋子" value="" disabled={!!busyLabel || !!libraryAction} onChange={e => {
          if (e.target.value) void onNew(e.target.value as MiniaturePreset).catch(report)
        }}><option value="">新建棋子</option><optgroup label="方块棋子"><option value="blockPlayer">方块人 · MC 皮肤</option>
          <option value="blockBurrower">方块裂钳穴兽</option></optgroup><optgroup label="地穴生物"><option value="crawler">岩甲兽</option><option value="larva">虫形胚子</option>
          <option value="burrower">裂钳穴兽</option><option value="sandworm">盲脊沙虫</option></optgroup>
        <optgroup label="人形骨架"><option value="blank">人形胚子</option><option value="ogre">双头食人魔</option><option value="shaman">独眼萨满</option></optgroup></select></label>
        <details className="tk-model-actions">
          <summary className="sw-button"><Boxes size={15} aria-hidden="true" />棋子库<ChevronDown size={13} aria-hidden="true" /></summary>
          <div className="tk-model-menu">
            <button className="sw-button" disabled={!viewReady || !!libraryAction || !!busyLabel} onClick={() => void saveMiniature()}>
              <Boxes size={15} aria-hidden="true" />存入个人棋子库
            </button>
            {onOpenSaved && savedMiniatures.length > 0 && <label className="tk-new"><select aria-label="打开个人棋子" value=""
              disabled={!!libraryAction || !!busyLabel} onChange={event => void openSavedMiniature(event.currentTarget.value)}>
              <option value="">打开个人棋子</option>
              {savedMiniatures.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select></label>}
          </div>
        </details>
        <details className="tk-model-actions">
          <summary className="sw-button"><Download size={15} aria-hidden="true" />导出<ChevronDown size={13} aria-hidden="true" /></summary>
          <div className="tk-model-menu">
            <button className="sw-button" disabled={!viewReady} onClick={exportImage}>
              <Download size={15} aria-hidden="true" />导出 PNG
            </button>
            <button className="sw-button" disabled={!viewReady || !!libraryAction || !!busyLabel} onClick={() => void exportModel()}>
              <Download size={15} aria-hidden="true" />导出当前姿势 GLB
            </button>
            <button className="sw-button" disabled={!viewReady || !!libraryAction || !!busyLabel} onClick={() => void exportModel(true)}>
              <Download size={15} aria-hidden="true" />导出回声岛棋子 GLB
            </button>
            <button className="sw-button" onClick={backup}>
              <Save size={15} aria-hidden="true" />备份工程
            </button>
            <p className="tk-hint">回声岛导出省略底座与装饰，由宿主自动缩放并添加底座。</p>
          </div>
        </details>
      </div>
      <div className="tk-history"><button className="sw-icon-button" aria-label="撤销" disabled={!store.canUndo()} onClick={() => store.undo()}><Undo2 size={16} /></button>
        <button className="sw-icon-button" aria-label="重做" disabled={!store.canRedo()} onClick={() => store.redo()}><Redo2 size={16} /></button></div>
      {saveStatus.kind === 'error' ? <button className="sw-button" onClick={onRetrySave}>重试保存</button> :
        saveStatus.kind === 'temporary' ? <button type="button" className="sw-button" onClick={backup}
          title="刷新或关闭页面后会丢失，点击下载棋子工程。">仅本页暂存 · 备份</button> :
        <span className="tk-saved" role="status"><Check size={14} />{busyLabel ?? (libraryAction === 'saving' ? '正在存入棋子库…'
          : libraryAction === 'opening' ? '正在打开棋子…' : libraryAction === 'exporting' ? '正在导出模型…'
            : saveStatus.kind === 'saved' ? '已保存' : '保存中…')}</span>}
    </header>
    {(error || saveStatus.kind === 'error') && <div className="sw-error-banner" role="alert">{saveStatus.kind === 'error' ? saveStatus.message : error}</div>}
    <div className="tk-desk">
      <aside className="tk-left" aria-label="部件与骨架">
        <section><h2><Boxes size={17} />部件库</h2>
          <div className="tk-categories">{categories.map(g => <button key={g} aria-pressed={g === group}
            onClick={() => { setGroup(g); chooseKit(null) }}>{g === '底座' ? '装饰' : segmented && g === '五官' ? (block ? '钳肢' : '角与触须') : g}</button>)}</div>
          <div className="tk-kits">{available.map(({ id, kit }) => <button key={id} draggable aria-pressed={armed === id} title={'拼接' + kit.name}
            disabled={design.base === 'none' && kit.parts[0].role === 'scenery'}
            onDragStart={event => {
              event.dataTransfer.setData('application/x-sceneweave-part', id); event.dataTransfer.effectAllowed = 'copy'
              setMode('build')
              if (armed !== id) chooseKit(id)
            }}
            onDragEnd={() => chooseKit(null)}
            onClick={() => { setMode('build'); chooseKit(armed === id ? null : id) }}>
            <PartIcon part={kit.parts[0]} size={20} /><span>{kit.name}</span><Plus size={12} /></button>)}</div>
          {group === '收藏' && !available.length && <p className="tk-hint">选中一个部件，点击「收藏组合」即可在其他棋子上复用。</p>}
          {group === '底座' && design.base === 'none' && <p className="tk-hint">选好底座形状后即可放置装饰。</p>}
          {targetKit && <button className="sw-button sw-button-primary tk-attach" disabled={Boolean(placement && 'error' in placement)}
            onClick={() => attach()}>{placementKind === 'base' && placement && 'parent' in placement && !placement.parent.parent ? '放到底座'
              : '接到' + (placement && 'parent' in placement ? placement.parent.name : part.name)}</button>}
          {targetKit?.parts.length === 1 && part.kitFamily === 'spur' && targetKit.parts[0].kitFamily === 'spur' &&
            <button className="sw-button tk-attach" onClick={() => commit(d => {
              const current = d.parts.find(p => p.id === part.id)!
              current.name = targetKit.name; current.forms = targetKit.parts[0].forms
              chooseKit(null)
            })}>替换所选角刺</button>}
        </section>
        <section className="tk-tree-section"><h2><Bone size={17} />部件树 <small>{partRows.length}</small></h2>
          <div className="tk-tree" aria-label="部件树">{partRows.map(({ part: p, level }) => {
            return <button key={p.id} aria-pressed={part.id === p.id} data-part-id={p.id} style={{ paddingLeft: 9 + Math.min(level, 6) * 10 }}
              onClick={() => { selectPart(p.id); setNotice('') }}><PartIcon part={p} size={13} />{p.name}</button>
          })}</div>
        </section>
      </aside>
      <section className="tk-stage" aria-label="棋子预览">
        <div className="tk-view" ref={host} inert={!viewReady} />
        <nav className="tk-modes" aria-label="编辑模式">{([['build', '编辑', Boxes], ['pose', '摆姿', Rotate3D]] as const)
          .map(([key, title, Icon]) => <button key={key} aria-pressed={mode === key} onClick={() => tab(key)}><Icon size={16} />{title}</button>)}</nav>
        {viewErrorMessage && <p className="tk-view-error" role="alert">{viewErrorMessage}</p>}
        {!view && !viewErrorMessage && <p className="tk-view-error" role="status">正在准备 3D 视口…</p>}
        {targetKit && <div className="tk-placement" role="group" aria-label="部件落位预览">
          <div className="tk-placement-controls">
            {canPair && <label className="tk-pair"><input type="checkbox" checked={paired} onChange={e => setPaired(e.target.checked)} />成对装步足</label>}
            <select aria-label="预览旋转轴" value={axis} onChange={e => setAxis(Number(e.target.value))}>
              <option value={0}>俯仰</option><option value={1}>转向</option><option value={2}>侧倾</option>
            </select>
            {[-15, 15].map(delta => <button className="sw-button" key={delta} aria-label={delta < 0 ? '向负方向旋转预览' : '向正方向旋转预览'}
              onClick={() => setRotation(values => values.map((angle, i) => i === axis ? ((angle + delta + 540) % 360) - 180 : angle) as TokenVector)}>
              {delta < 0 ? '−15°' : '+15°'}</button>)}
            <output aria-label="预览旋转角度">{rotation[axis]}°</output>
            <button className="sw-button sw-button-primary" disabled={Boolean(placement && 'error' in placement)} onClick={() => attach()}>确认落位</button>
            <button className="sw-icon-button" aria-label="取消落位" onClick={() => chooseKit(null)}><X size={15} /></button>
          </div>
          {placement && 'error' in placement && <p role="status">{placement.error}</p>}
        </div>}
        <footer className="tk-stage-foot"><span><MousePointer2 size={14} />{targetKit ? (placementKind === 'base' ? '移动或轻触台面预览 · 点击或确认落位' : '移动或轻触表面预览 · 点击或确认落位')
          : hover || (mode === 'pose' ? (segmented ? '拖头部探身 · 拖体节或尾扇转向'
            : block ? '拖动头部、手臂或腿来摆姿' : '拖腕踝摆姿，拖头部转向') : '拖空白处旋转 · 滚轮或双指缩放')}</span>
          <button className="sw-icon-button" aria-label="全身取景" title="全身取景" disabled={!viewReady} onClick={() => view?.frameModel(false)}><Maximize size={15} /></button></footer>
      </section>
      <aside className="tk-inspector" aria-label="棋子属性">
        {mode === 'build' && design.playerSkin && skinUrl && pack && <PlayerSkinPanel store={store} skin={design.playerSkin} imageUrl={skinUrl}
          resizeArms={pack.setPlayerSkinArms} onMessage={message} />}
        <section key={part.id}><div className="tk-part-heading"><span><PartIcon part={part} size={20} /></span><div><small>{roleNames[part.role]}</small>
          <EditableName label="部件名称" value={part.name} onCommit={name => updatePart({ name })} /></div></div>
        {mode === 'build' && <>
          <h3>部件塑形</h3><VectorControls names={['宽度', '高度', '厚度']} value={part.scale} min={15} max={500} unit="%" factor={100}
            onPreview={scale => previewPart({ scale })} onCommit={scale => updatePart({ scale })} />
          {!design.playerSkin && <TokenSlider label="弯曲" value={Math.round(part.bend * 100)} min={-200} max={200} unit="%" onPreview={v => previewPart({ bend: v / 100 })} onCommit={v => updatePart({ bend: v / 100 })} />}
          {part.forms.map((f, index) => f.control && <TokenSlider key={index} label={f.control} value={f.radii[0]} min={15} max={400} unit="mm"
            onCommit={v => sculpt(part.id, index, v)} />)}
          {!lockedBody && <details><summary>连接位置与朝向 <ChevronDown size={14} /></summary>
            {part.parent && <label className="tk-parent">连接到<select aria-label="连接部位" value={part.parent} onChange={e => {
              const id = e.target.value; commit(d => reconnectTokenPart(d, part.id, id))
            }}>{design.parts.filter(p => !branch.has(p.id))
              .map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
            <VectorControls names={['左右', '上下', '前后']} value={part.at} min={-30000} max={30000} unit="mm" onPreview={at => previewPart({ at })} onCommit={at => updatePart({ at })} />
            <VectorControls names={['俯仰', '转向', '侧倾']} value={part.rotation} min={-180} max={180} unit="°" onPreview={rotation => previewPart({ rotation })} onCommit={rotation => updatePart({ rotation })} />
          </details>}
          <div className="tk-actions">
            <button className="sw-button" disabled={!hasPartSculpt} onClick={() => commit(d => {
              const current = d.parts.find(p => p.id === part.id)!
              current.scale = [1, 1, 1]
              current.bend = 0
              if (!lockedBody) current.rotation = [0, 0, 0]
            })}><RotateCcw size={14} />重置部件塑形</button>
            {part.parent && !lockedBody && <button className="sw-button" onClick={() => commit(d => select(attachTokenKit(d, collectTokenKit(d.parts, part.id), part.parent!, undefined, true)))}><FlipHorizontal2 size={14} />镜像复制</button>}
            <button className="sw-button" onClick={favorite}><Star size={14} />收藏组合</button>
            {segmented && <button className="sw-button" disabled={!pack} onClick={() => commit(d => select(pack!.repeatCrawlerSegment(d,part)))}><Plus size={14} />增添体节</button>}
            {!segmented && !design.playerSkin && ['spine', 'body'].includes(part.role) && <button className="sw-button" onClick={() => spine(true)}><Plus size={14} />增添脊椎</button>}
            {part.role === 'segment' ? <button className="sw-button" onClick={() => commit(d => select(removeTokenSegment(d,part.id)))}><X size={14} />移除体节</button> :
            part.parent && !lockedBody && <button className="sw-button" onClick={() => part.role === 'spine' ? void spine(false) :
              commit(d => { removeTokenBranch(d, part.id); select(part.parent!) })}><X size={14} />卸下部件</button>}
          </div>
        </>}
        {mode === 'pose' && <>
          <h3>关节角度</h3><VectorControls names={['俯仰', '转向', '侧倾']} value={pose.turns[part.id] ?? [0, 0, 0]} min={-180} max={180} unit="°"
            onCommit={value => gesture(part.id, 'turn', value)} />
          <div className="tk-actions">
            <button className="sw-button" disabled={!hasPartPose} onClick={() => commit(d => {
              const working = editableTokenPose(d)
              delete working.turns[part.id]
              delete working.targets[part.id]
            })}><RotateCcw size={14} />重置当前关节</button>
            <button className="sw-button" disabled={!hasAnyPose} onClick={() => commit(d => {
              const working = editableTokenPose(d)
              working.turns = {}
              working.targets = {}
            })}><RotateCcw size={14} />重置姿势</button>
          </div>
          {(axialHead || ['hand', 'foot'].includes(part.role)) && <><button className="sw-button" aria-pressed={!!pose.targets[part.id]} disabled={!viewReady} onClick={togglePin}><Focus size={14} />{pose.targets[part.id] ? '解除固定' : '固定当前位置'}</button>
            <details><summary>{axialHead ? '探身目标' : '腕踝目标'} <ChevronDown size={14} /></summary><VectorControls names={['目标左右', '目标高度', '目标前后']}
              value={pose.targets[part.id] ?? view?.position(part.id) ?? [0, 0, 0]} min={-4500} max={4500} unit="mm" onCommit={v => gesture(part.id, 'target', v)} /></details></>}
        </>}
        </section>
        {mode === 'build' && inks.length > 0 && <section><h2><Brush size={16} />分区调色</h2><div className="tk-swatches">{inks.map(color =>
          <label key={color}><input type="color" aria-label={regions[color] + '颜色'} value={tokenColor(design,color)} onChange={e => {
            const value = e.currentTarget.value; commit(d => { d.palette[color] = value })
          }} />{design.playerSkin && color === 'warpaint' ? '法杖晶石' : regions[color]}</label>)}</div>
          {entries.some(e => e.kit.parts[0].role === 'mark') && <button className="sw-button" onClick={() => {
            const entry = entries.find(e => e.kit.parts[0].role === 'mark')
            if (entry) { chooseKit(entry.id); setGroup('五官') }
          }}><Brush size={14} />放置战纹</button>}</section>}
        {mode === 'pose' ? <section><h2><Rotate3D size={16} />姿势库</h2>
          <select aria-label="当前姿势" className="tk-select" value={pose.id} onChange={e => { const id = e.target.value; commit(d => { d.activePose = id }) }}>
            {design.poses.map(p => <option key={p.id} value={p.id}>{p.name}{p.draft ? '（草稿）' : ''}</option>)}</select>
          <div className="tk-pose-save"><input placeholder="新姿势名称" aria-label="新姿势名称" value={poseName} maxLength={80} onChange={e => setPoseName(e.target.value)} />
            <button className="sw-button" title="保存为新姿势" aria-label="保存为新姿势" onClick={() => commit(d => {
              const working = editableTokenPose(d); working.name = poseName.trim() || working.name; delete working.draft; setPoseName(''); setNotice('姿势已存入姿势库')
            })}><Save size={16} /></button></div>
          {design.parts.some(p => p.role === 'foot') && <button className="sw-button" disabled={!viewReady} onClick={() => commit(d => {
            const working = editableTokenPose(d)
            for (const p of d.parts.filter(p => p.role === 'foot')) { const at = view?.position(p.id); if (at) working.targets[p.id] = at }
          })}><Footprints size={15} />固定双脚</button>}
          {design.poses.length > 1 && <button className="sw-button" onClick={() => commit(d => {
            d.poses = d.poses.filter(p => p.id !== d.activePose); d.activePose = d.poses[0].id
          })}><X size={14} />移除当前姿势</button>}
        </section> : !block && <section><h2><Shield size={16} />穿戴</h2><button className="sw-button" disabled={!pack} onClick={() => commit(d => {
          if (segmented) select(pack!.fitCrawlerSaddle(d,part))
          else pack!.dressMiniature(d)
        })}><Layers3 size={15} />{segmented ? '装上行旅驮具' : '穿上部落套装'}</button></section>}
        {mode === 'build' && (baseExpanded ? <>
          <TokenBasePanel store={store} design={design} edit={commit} preview={previewBase} presets={pack?.miniatureBasePresets ?? []}
            saved={savedBases} save={saveBase} onMessage={message} />
          <button className="sw-button" onClick={() => setBaseExpanded(false)}>收起底座样式</button>
        </> : <section><h2><Circle size={16} />棋子底座</h2>
          <TokenBaseDimensions design={design} edit={commit} preview={previewBase} />
          <button className="sw-button" onClick={() => setBaseExpanded(true)}>展开底座样式</button>
        </section>)}
        {notice && <p className="tk-hint" role="status">{notice}</p>}
      </aside>
    </div>
  </main>
}
