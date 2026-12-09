import { Box, Camera, Copy, Download, FileArchive, FileCode, ImageDown, LoaderCircle, Map, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { filterWorldForAudience, parseWorldBlueprint, serializeWorldBlueprint, type Audience, type WorldDocumentV2 } from '@sceneweave/core'
import { buildEchoisBlueprint, buildScene3DBundle, buildUvttDocument } from '@sceneweave/exporters'
import { renderWorldView2DToCanvas } from '@sceneweave/render-canvas2d'
import { exportProjectArchiveV2 } from '@sceneweave/storage'
import type { StudioBlueprintModalProps, StudioExportModalProps } from './studio-types.js'

const PNG_DATA_PREFIX = 'data:image/png;base64,'
const ECHOIS_BUDGET = 1950
const byteFormatter = new Intl.NumberFormat('zh-CN')

type Notice = { kind: 'status' | 'error'; text: string }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function ModalNotice({ notice }: { notice: Notice | null }) {
  if (!notice) return null
  const isError = notice.kind === 'error'
  return <p className={isError ? 'sw-error-banner' : 'sw-modal-status'} role={isError ? 'alert' : 'status'}>{notice.text}</p>
}

function StudioDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={ref} className="sw-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="sw-modal">
        <header className="sw-modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="sw-icon-button sw-modal-close" aria-label="关闭" onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <div className="sw-modal-body">{children}</div>
      </div>
    </dialog>
  )
}

function safeProjectName(name: string): string {
  const slug = name.normalize('NFKC').replace(/[^\p{Letter}\p{Number}_-]+/gu, '-').replace(/^-+|-+$/g, '')
  return Array.from(slug).slice(0, 48).join('').replace(/-+$/, '') || 'project'
}

export function downloadBlob(blob: Blob, filename: string): void {
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.href = url
  link.download = filename
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

function bytesToBlob(bytes: Uint8Array, type: string): Blob {
  const buffer = bytes.buffer
  const data = buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes)
  return new Blob([data], { type })
}

function pngBase64(dataUrl: string): string {
  if (!dataUrl.startsWith(PNG_DATA_PREFIX) || dataUrl.length === PNG_DATA_PREFIX.length) {
    throw new Error('无法取得 PNG 图像。')
  }
  return dataUrl.slice(PNG_DATA_PREFIX.length)
}

async function copyText(text: string): Promise<void> {
  if (!navigator.clipboard) throw new Error('当前页面无法访问剪贴板。')
  await navigator.clipboard.writeText(text)
}

export function StudioExportModal(props: StudioExportModalProps) {
  if (!props.open) return null
  return <ExportDialog key={JSON.stringify([props.doc.id, props.activeFloorId, props.defaultAudience])} {...props} />
}

function ExportDialog({ doc, activeFloorId, defaultAudience, onClose, onCapture3DPng, onExportGlb }: StudioExportModalProps) {
  const [audience, setAudience] = useState<Audience>(defaultAudience)
  const [longEdgePx, setLongEdgePx] = useState(2048)
  const [showGrid, setShowGrid] = useState(true)
  const [transparentBackground, setTransparentBackground] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const audienceGroupName = useId()
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const { view, issue } = useMemo(() => {
    try {
      const filtered = filterWorldForAudience(doc, audience, activeFloorId)
      // Player exports use neutral titles while keeping the floor and entity references intact.
      const view = audience === 'player'
        ? { ...filtered, name: 'Sceneweave 玩家地图', floor: { ...filtered.floor, name: `楼层 ${filtered.floor.index}` } }
        : filtered
      return { view, issue: null }
    } catch (error) {
      return { view: null, issue: `无法准备当前楼层的导出视图。${messageOf(error)}` }
    }
  }, [doc, audience, activeFloorId])
  const echois = useMemo(() => view ? buildEchoisBlueprint(view) : null, [view])
  const visibleOpenings = view?.walls.reduce((total, wall) => total + wall.openings.length, 0) ?? 0
  const strippedOpenings = audience === 'player' && view
    ? doc.walls.reduce((total, wall) => total + (wall.floorId === activeFloorId ? wall.openings.length : 0), 0) - visibleOpenings
    : 0
  const isBusy = pending !== null
  const exportDisabled = isBusy || !view
  const canCaptureAudience = audience === defaultAudience
  const gmName = `sceneweave-${safeProjectName(doc.name)}-gm`
  const name = audience === 'player' ? 'sceneweave-player' : gmName
  const rasterOptions = { longEdgePx, showGrid, transparentBackground }

  function selectAudience(next: Audience) {
    setAudience(next)
    setNotice(null)
  }

  async function runAction(label: string, action: () => Promise<string>) {
    if (isBusy || !active.current) return
    setPending(label)
    setNotice(null)
    try {
      const text = await action()
      if (active.current) setNotice({ kind: 'status', text })
    } catch (error) {
      if (active.current) setNotice({ kind: 'error', text: `${label}失败。${messageOf(error)}` })
    } finally {
      if (active.current) setPending(null)
    }
  }

  function download(label: string, filename: string, create: () => Blob | Promise<Blob | null>) {
    void runAction(label, async () => {
      const blob = await create()
      if (!blob) return '当前没有可截图的 3D 镜位。请在工作区切换到分屏或 3D 视图后重试。'
      if (active.current) downloadBlob(blob, filename)
      return `已开始下载 ${filename}`
    })
  }

  function exportRaster(format: 'png' | 'webp') {
    if (!view) return
    const mimeType = `image/${format}`
    download(`导出 ${format === 'png' ? 'PNG' : 'WebP'}`, `${name}-2d.${format}`, async () => {
      const canvas = await renderWorldView2DToCanvas(view, rasterOptions)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mimeType, 0.94))
      if (blob?.type !== mimeType) {
        throw new Error(format === 'webp' ? '浏览器未能编码 WebP，可改用 PNG。' : '浏览器未能编码 PNG。')
      }
      return blob
    })
  }

  function exportUvtt() {
    if (!view) return
    download('导出 UVTT', `${name}.dd2vtt`, async () => {
      // The embedded image and the UVTT one-metre grid share the same integer pixel step.
      const longEdgeMm = Math.max(view.boundsMm.width, view.boundsMm.height)
      const pixelsPerGrid = Math.floor(longEdgePx * 1000 / longEdgeMm)
      if (pixelsPerGrid < 1) throw new Error('此尺寸需要更高的导出分辨率才能保留 1 米网格。')
      const canvas = await renderWorldView2DToCanvas(view, { ...rasterOptions, showGrid: false, pixelPerMeter: pixelsPerGrid })
      const imagePngBase64 = pngBase64(canvas.toDataURL('image/png'))
      return new Blob([JSON.stringify(buildUvttDocument(view, { imagePngBase64, pixelsPerGrid }))], { type: 'application/json' })
    })
  }

  function exportCapture() {
    if (!view || !canCaptureAudience) return
    download('截图', `${name}-3d.png`, async () => {
      const dataUrl = await onCapture3DPng()
      if (dataUrl === null) return null
      const binary = atob(pngBase64(dataUrl))
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      return new Blob([bytes], { type: 'image/png' })
    })
  }

  function exportGlb() {
    if (!view) return
    download('导出 GLB', `${name}.glb`, async () => {
      const bytes = await onExportGlb(view)
      if (!bytes?.byteLength) throw new Error('无法生成当前导出视图的 3D 模型。')
      return bytesToBlob(bytes, 'model/gltf-binary')
    })
  }

  function exportWorldKit() {
    if (!view) return
    void runAction('导出 WorldKit 发布包', async () => {
      const { exportWorldKitPackZip } = await import('@sceneweave/worldkit-bridge')
      let staticGlbBytes: Uint8Array | undefined
      let meshIssue = ''
      try {
        staticGlbBytes = (await onExportGlb(view)) ?? undefined
      } catch (error) {
        meshIssue = '3D 模型生成失败。' + messageOf(error)
      }
      const pack = await exportWorldKitPackZip(view, { staticGlbBytes })
      if (active.current) downloadBlob(bytesToBlob(pack.bytes, 'application/zip'), pack.filename)
      return [`已开始下载 ${pack.filename}。`, meshIssue, ...pack.warnings].filter(Boolean).join(' ')
    })
  }

  function exportBundle() {
    if (!view) return
    download('导出 3D 场景包', `${name}.scene3d.json`, () => (
      new Blob([JSON.stringify(buildScene3DBundle(view))], { type: 'application/json' })
    ))
  }

  function downloadEchois() {
    if (!echois) return
    download('下载回声岛蓝图', `${name}.echois.json`, () => new Blob([echois.json], { type: 'application/json' }))
  }

  function copyEchois() {
    if (!echois) return
    void runAction('复制回声岛蓝图', async () => {
      await copyText(echois.json)
      return '已复制回声岛蓝图。'
    })
  }

  return (
    <StudioDialog title="导出场景" onClose={() => {
      active.current = false
      onClose()
    }}>
      <fieldset className="sw-export-audience" disabled={isBusy}>
        <legend>导出受众</legend>
        <div className="sw-segmented">
          <label><input type="radio" name={audienceGroupName} checked={audience === 'player'} onChange={() => selectAudience('player')} /> 玩家视角 · 防剧透</label>
          <label><input type="radio" name={audienceGroupName} checked={audience === 'gm'} onChange={() => selectAudience('gm')} /> 主持人视角 · 含秘密</label>
        </div>
      </fieldset>
      {view && (
        <p className="sw-export-readout" role="status">
          可见房间 {view.rooms.length} · 可见门窗 {visibleOpenings} · 已隐藏门窗 {strippedOpenings} · 实心保密遮罩 {audience === 'player' ? view.privacyMasks.length : 0}
        </p>
      )}
      {issue && <p className="sw-error-banner" role="alert">{issue}</p>}
      {pending && <p className="sw-busy" role="status"><LoaderCircle size={16} aria-hidden="true" /> 正在{pending}…</p>}
      <ModalNotice notice={notice} />

      <fieldset className="sw-export-settings" disabled={exportDisabled}>
        <legend>2D 战棋导出设置</legend>
        <label>
          长边分辨率
          <select value={longEdgePx} onChange={event => setLongEdgePx(Number(event.currentTarget.value))}>
            <option value={1024}>1024 px</option>
            <option value={2048}>2048 px</option>
            <option value={4096}>4096 px</option>
          </select>
        </label>
        <label><input type="checkbox" checked={showGrid} onChange={event => setShowGrid(event.currentTarget.checked)} /> 显示战术网格</label>
        <label><input type="checkbox" checked={transparentBackground} onChange={event => setTransparentBackground(event.currentTarget.checked)} /> 透明背景</label>
      </fieldset>

      <section className="sw-export-grid" aria-label="导出格式">
        <article className="sw-export-card">
          <h3><ImageDown size={18} aria-hidden="true" /> 2D 战棋地图</h3>
          <p>按受众与上方分辨率导出正俯视高清地图。</p>
          <div className="sw-export-card-actions">
            <button type="button" className="sw-button" disabled={exportDisabled} onClick={() => exportRaster('png')}>2D 地图 PNG</button>
            <button type="button" className="sw-button" disabled={exportDisabled} onClick={() => exportRaster('webp')}>2D 地图 WebP</button>
          </div>
        </article>
        <article className="sw-export-card">
          <h3><Map size={18} aria-hidden="true" /> Universal VTT (.dd2vtt)</h3>
          <p>含无网格底图、墙体视线、门窗与公开光源。</p>
          <button type="button" className="sw-button" disabled={exportDisabled} onClick={exportUvtt}>
            <Download size={16} aria-hidden="true" /> 导出 .dd2vtt
          </button>
        </article>
        <article className="sw-export-card">
          <h3><Camera size={18} aria-hidden="true" /> 3D 当前镜位 PNG</h3>
          <p>{canCaptureAudience ? '从分屏或 3D 视图捕获当前镜位高清画面。' : '请在工作区切换到所选受众，再打开导出面板截图。'}</p>
          <button type="button" className="sw-button" disabled={exportDisabled || !canCaptureAudience} onClick={exportCapture}>
            <Download size={16} aria-hidden="true" /> 导出 3D PNG
          </button>
        </article>
        <article className="sw-export-card">
          <h3><Box size={18} aria-hidden="true" /> 标准 3D 模型 (.glb)</h3>
          <p>二进制 glTF 2.0 场景，兼容 Blender 与 3D VTT。</p>
          <button type="button" className="sw-button" disabled={exportDisabled} onClick={exportGlb}>
            <Download size={16} aria-hidden="true" /> 导出 .glb
          </button>
        </article>
        <article className="sw-export-card">
          <h3><FileCode size={18} aria-hidden="true" /> 3D 场景包 (.scene3d.json)</h3>
          <p>平台中立的声明式 3D 场景交换 JSON。</p>
          <button type="button" className="sw-button" disabled={exportDisabled} onClick={exportBundle}>
            <Download size={16} aria-hidden="true" /> 导出 .scene3d.json
          </button>
        </article>
        <article className="sw-export-card">
          <h3>回声岛 3D 蓝图 (.echois.json)</h3>
          {echois && (
            <>
              <p className="sw-budget-badge" data-fits={echois.fitsSingleVarBudget} title="UTF-8 字节数与单变量预算">
                {byteFormatter.format(echois.byteLength)} B / {byteFormatter.format(ECHOIS_BUDGET)} B · {echois.fitsSingleVarBudget ? '单变量可用' : '超出单变量预算'}
              </p>
              {echois.warnings.length > 0 && (
                <ul className="sw-export-warnings">{echois.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
              )}
            </>
          )}
          <div className="sw-export-card-actions">
            <button type="button" className="sw-button" disabled={exportDisabled} onClick={copyEchois}>
              <Copy size={16} aria-hidden="true" /> 一键复制蓝图
            </button>
            <button type="button" className="sw-button" disabled={exportDisabled} onClick={downloadEchois}>
              <Download size={16} aria-hidden="true" /> 下载 .echois.json
            </button>
            <button type="button" className="sw-button" disabled={exportDisabled} onClick={exportWorldKit}>
              <FileArchive size={16} aria-hidden="true" /> WorldKit 发布包 (.worldkit-pack.zip)
            </button>
          </div>
        </article>
        <article className="sw-export-card sw-export-archive">
          <button
            type="button" className="sw-button" disabled={isBusy}
            onClick={() => download('导出工程包', `${gmName}.sceneweave2.zip`, () => bytesToBlob(exportProjectArchiveV2(doc), 'application/zip'))}
          >
            <FileArchive size={17} aria-hidden="true" /> 完整可编辑工程包 (.sceneweave2.zip)
          </button>
          <p className="sw-export-warning">含全部主持人秘密与内嵌素材。</p>
        </article>
      </section>
    </StudioDialog>
  )
}

const AI_BLUEPRINT_PROMPT = `为 Sceneweave 生成一张可编辑的 2D 战棋与 3D 沙盘地图。根据下方场景需求设计动线、地形、高差、道具和光源。只输出一个符合 WorldDocumentV2 的 JSON 对象。

- 根对象包含 format "sceneweave-world"、schemaVersion 2、id、name、packId、environment、floors，以及 buildings、rooms、walls、terrainAreas、paths、props、lights、privacyMasks、notes 数组与 assets 对象。未使用的数组填 []，无素材时用 assets {} 并省略素材引用。packId 可用 fantasy-medieval 或 cyberpunk-industrial。
- 1m = 1000mm。平面点用 {x,y} 整数毫米，高程用 elevationMm，角度用度。范围与尺寸用正整数毫米。为实体分配唯一字符串 id，floorId 引用现有楼层。floors 至少一层，每层含 id、name、index、elevationMm、boundsMm {x,y,width,height}。
- environment 含 timeOfDay (dawn/noon/dusk/night)、weather (clear/rain/snow/fog)、artStyle2D (original/handDrawn/tea/lineArt)、sunAzimuthDeg、sunElevationDeg。带 visibility 的实体用 public 或 gm。
- 房间含 id、floorId、name、purpose、polygonMm（至少三个有序顶点）、elevationMm、floorMaterial、visibility，可填 buildingId。示例材质有 wood-floor、stone-floor、basalt-floor、ground-grass、ground-loam、water-stream、path-gravel、bridge-timber。
- 建筑含 id、floorId、name、roomIds、wallStyle、visibility、roof {style,material,overhangMm,pitchDeg,ridgeAxis}。墙含 id、floorId、startMm、endMm、thicknessMm、heightMm、elevationMm、style、roomIds、blocksSight、blocksMovement、openings，可填 buildingId。共墙只定义一次。style 可选 tavern-masonry、timber-cabin、ruins-stone、plaster-timber；屋顶可用 gable、hip、flat、none，材质可用 terracotta、slate、wood-shingle、thatch、stone，ridgeAxis 用 auto、x 或 y。
- 门窗在所属墙的 openings 中，含 id、wallId、kind (door/window)、centerOffsetMm（距起点的中心距离，整体须落在墙内）、widthMm、sillMm、heightMm、state (open/closed)、locked、secret、revealed。后三项为布尔值。
- 地表含 id、floorId、kind (ground/water)、polygonMm、elevationMm、priority、material、visibility。道路和桥含 id、floorId、kind (road/bridge)、centerlineMm（至少两点）、widthMm、elevationMm、material、visibility。
- 道具含 id、floorId、name、category、positionMm、elevationMm、rotationDeg、sizeMm {width,depth,height}、layer (ground/object/canopy)、visibility，可填 roomId 或 glow {color,radiusMm,intensity,flicker?}。PropCategory 示例有 trestle-table、wooden-bench、crate、pine-tree、boulder、tent、bridge-rail、sarcophagus、stone-altar、lantern、campfire、brazier 与 generic。
- 独立灯光含 id、floorId、positionMm、elevationMm、color、radiusMm、intensity、visibility，可填 flicker、roomId。注记含 id、floorId、positionMm、text、kind (note/clue/label)、visibility。用 gm 标注秘密实体，在需要屏蔽的位置用 privacyMasks 的 id、floorId、polygonMm、preservePublicRooms 设置保密遮罩。

场景需求写在这里。替换这一行，说明题材、地图尺寸、空间用途和需要公开或隐藏的内容。`

const BLUEPRINT_TABS = [
  { id: 'view', label: '查看 / 复制当前蓝图与 AI 提示词' },
  { id: 'import', label: '粘贴 JSON 蓝图导入' },
] as const

type BlueprintTab = (typeof BLUEPRINT_TABS)[number]['id']

export function StudioBlueprintModal(props: StudioBlueprintModalProps) {
  if (!props.open) return null
  return <BlueprintDialog key={props.doc.id} {...props} />
}

function BlueprintDialog({ doc, onClose, onApplyBlueprint }: StudioBlueprintModalProps) {
  const [tab, setTab] = useState<BlueprintTab>('import')
  const [text, setText] = useState('')
  const [applying, setApplying] = useState(false)
  const [copyNotice, setCopyNotice] = useState<Notice | null>(null)
  const [importNotice, setImportNotice] = useState<Notice | null>(null)
  const tabsId = useId()
  const assetCount = Object.keys(doc.assets).length
  const preview = useMemo(() => {
    if (tab !== 'view') return null
    try {
      const assets = Object.fromEntries(Object.entries(doc.assets).map(([id, { dataUrl: _dataUrl, ...asset }]) => [id, asset]))
      return { text: serializeWorldBlueprint({ ...doc, assets }), issue: null }
    } catch (error) {
      return { text: null, issue: `无法生成蓝图预览。${messageOf(error)}` }
    }
  }, [doc, tab])

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    let next: BlueprintTab
    switch (event.key) {
      case 'Home': next = 'view'; break
      case 'End': next = 'import'; break
      case 'ArrowLeft':
      case 'ArrowRight': next = tab === 'view' ? 'import' : 'view'; break
      default: return
    }
    event.preventDefault()
    setTab(next)
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus()
  }

  async function copyBlueprint(prompt: boolean) {
    setCopyNotice(null)
    try {
      await copyText(prompt ? AI_BLUEPRINT_PROMPT : serializeWorldBlueprint(doc))
      setCopyNotice({ kind: 'status', text: prompt ? '已复制 AI 制图提示词。' : '已复制完整工程蓝图。' })
    } catch (error) {
      setCopyNotice({ kind: 'error', text: `复制失败。${messageOf(error)}` })
    }
  }

  async function applyBlueprint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (applying) return
    setImportNotice(null)
    let nextDoc: WorldDocumentV2
    try {
      nextDoc = parseWorldBlueprint(JSON.parse(text))
    } catch (error) {
      let detail = messageOf(error)
      if (error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues)) {
        const [issue] = error.issues as { path: PropertyKey[]; message: string }[]
        if (issue) detail = [issue.path.map(String).join('.'), issue.message].filter(Boolean).join(' · ')
      }
      const heading = error instanceof SyntaxError ? 'JSON 格式无效。' : '蓝图字段校验失败。'
      setImportNotice({ kind: 'error', text: `${heading}${detail}` })
      return
    }
    setApplying(true)
    try {
      await onApplyBlueprint(nextDoc)
      setImportNotice({ kind: 'status', text: '蓝图已通过校验并提交到工作区。' })
    } catch (error) {
      setImportNotice({ kind: 'error', text: `导入蓝图失败。${messageOf(error)}` })
    } finally {
      setApplying(false)
    }
  }

  return (
    <StudioDialog title="工程蓝图" onClose={onClose}>
      <div className="sw-modal-tabs sw-segmented" role="tablist" aria-label="蓝图操作" onKeyDown={navigateTabs}>
        {BLUEPRINT_TABS.map(item => (
          <button
            key={item.id} id={`${tabsId}-${item.id}`} data-tab={item.id} type="button" className="sw-button"
            role="tab" aria-selected={tab === item.id} aria-controls={`${tabsId}-${item.id}-panel`}
            tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div id={`${tabsId}-view-panel`} role="tabpanel" aria-labelledby={`${tabsId}-view`} hidden={tab !== 'view'}>
        {preview && (
          <>
            <p className="sw-blueprint-summary">
              {doc.name || '未命名工程'} · {doc.floors.length} 层 · {doc.rooms.length} 间房间 · {doc.props.length} 个摆件 · {assetCount} 项素材
            </p>
            <p>预览省略素材 dataUrl。完整蓝图含主持人秘密与素材数据。</p>
            <div className="sw-modal-actions">
              <button type="button" className="sw-button" onClick={() => void copyBlueprint(false)}>
                <Copy size={16} aria-hidden="true" /> 复制完整蓝图
              </button>
              <button type="button" className="sw-button sw-button-primary" onClick={() => void copyBlueprint(true)}>
                <Copy size={16} aria-hidden="true" /> 一键复制给 AI 助手的制图提示词
              </button>
            </div>
            <ModalNotice notice={copyNotice} />
            {preview.issue && <p className="sw-error-banner" role="alert">{preview.issue}</p>}
            {preview.text && <pre className="sw-blueprint-preview" tabIndex={0} aria-label="格式化工程蓝图">{preview.text}</pre>}
            <details className="sw-blueprint-prompt">
              <summary>查看 AI 制图提示词</summary>
              <pre className="sw-blueprint-preview" tabIndex={0}>{AI_BLUEPRINT_PROMPT}</pre>
            </details>
          </>
        )}
      </div>
      <div id={`${tabsId}-import-panel`} role="tabpanel" aria-labelledby={`${tabsId}-import`} hidden={tab !== 'import'}>
        <form className="sw-blueprint-import" onSubmit={event => void applyBlueprint(event)}>
          <label htmlFor={`${tabsId}-json`}>Sceneweave JSON 蓝图</label>
          <textarea
            id={`${tabsId}-json`} className="sw-blueprint-input" rows={12} value={text}
            spellCheck={false} autoComplete="off" autoCapitalize="off" disabled={applying}
            placeholder="在这里粘贴完整蓝图"
            onChange={event => {
              setText(event.currentTarget.value)
              setImportNotice(null)
            }}
          />
          <ModalNotice notice={importNotice} />
          <div className="sw-modal-actions">
            <button type="submit" className="sw-button sw-button-primary" disabled={applying || !text.trim()}>
              {applying ? '正在导入…' : '校验并导入蓝图'}
            </button>
          </div>
        </form>
      </div>
    </StudioDialog>
  )
}

export function StudioShortcutsModal({ onClose }: { onClose: () => void }) {
  return <StudioDialog title="快捷键与操作指南" onClose={onClose}>
    <dl className="sw-shortcuts">
      <dt>1 / 2 / 3</dt><dd>切换平面、分屏、沙盘</dd>
      <dt>Shift + 点击</dt><dd>增减选中项，拖动空白处可框选</dd>
      <dt>Ctrl + Z / Y</dt><dd>撤销 / 重做</dd>
      <dt>Ctrl + C / V / D</dt><dd>复制 / 粘贴 / 创建副本</dd>
      <dt>R / Delete</dt><dd>旋转物件 90° / 删除所选项</dd>
      <dt>空格 + 拖动</dt><dd>平移 2D 画布</dd>
      <dt>Shift + 拖动</dt><dd>在 3D 沙盘中移动所选物件</dd>
      <dt>地形 → 描图底图</dt><dd>导入参考图，调整大小和位置</dd>
      <dt>物件 → 个人素材库</dt><dd>保存素材，在其他工程中放置</dd>
    </dl>
    <p className="sw-muted">Mac 使用 ⌘ 代替 Ctrl。按 ? 或 Esc 关闭。</p>
  </StudioDialog>
}
