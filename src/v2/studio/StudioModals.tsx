import { Box, Camera, Copy, Download, FileArchive, FileCode, ImageDown, LoaderCircle, Map, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { filterWorldForAudience, getTacticalGrid, measureGridBounds, parseWorldBlueprint, serializeWorldBlueprint, type Audience, type BoundsMm, type WorldDocumentV2 } from '@sceneweave/core'
import { buildEchoisBlueprint, buildScene3DBundle } from '@sceneweave/exporters'
import { prepareUvtt, UvttProof } from './UvttProof.js'
import { renderWorldView2DToCanvas } from '@sceneweave/render-canvas2d'
import { exportProjectArchiveV2, validateProjectMedia } from '@sceneweave/storage'
import type { StudioBlueprintModalProps, StudioExportModalProps } from './studio-types.js'
import { ExportCrop } from './ExportCrop.js'
import { formatSize, gridLabel } from './MapUnits.js'
import type { StudioExtensionHost } from './extension-host.js'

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

export function StudioDialog({ title, onClose, children, className }: {
  title: string; onClose: () => void; children: ReactNode; className?: string
}) {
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
      ref={ref} className={className ? `sw-modal-backdrop ${className}` : 'sw-modal-backdrop'} role="dialog" aria-modal="true" aria-labelledby={titleId}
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

export function safeProjectName(name: string): string {
  const slug = name.normalize('NFKC').replace(/[^\p{Letter}\p{Number}_-]+/gu, '-').replace(/^-+|-+$/g, '')
  return Array.from(slug).slice(0, 48).join('').replace(/-+$/, '') || 'project'
}

export function newPlayerExportName(): string {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('')
  return `sceneweave-player-${code}`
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

export function useDocumentExtensionsReady(host: StudioExtensionHost, doc: WorldDocumentV2) {
  const { enabledPlugins, registryRevision } = useSyncExternalStore(host.subscribe, host.getSnapshot, host.getSnapshot)
  const readiness = host.documentReadiness(doc)
  useEffect(() => { void host.ensureDocumentExtensionsReady(doc).catch(() => {}) }, [host, doc, enabledPlugins])
  return { readiness, registryRevision, retry: () => { void host.ensureDocumentExtensionsReady(doc, true).catch(() => {}) } }
}

export function ExportExtensionStatus({ readiness, retry }: ReturnType<typeof useDocumentExtensionsReady>) {
  if (readiness === 'ready') return null
  if (readiness === 'loading') return <p className="sw-modal-status" role="status">正在加载地图扩展…</p>
  return <div className="sw-error-banner" role="alert">地图扩展加载失败。{' '}
    <button className="sw-button" type="button" onClick={retry}>重试</button>
  </div>
}

function ExportDialog({ doc, extensionHost, activeFloorId, defaultAudience, capture3DReady,
  onClose, onCapture3DPng, onExportGlb, onExportFloor }: StudioExportModalProps) {
  const [audience, setAudience] = useState<Audience>('player')
  const [playerName] = useState(newPlayerExportName)
  const [longEdgePx, setLongEdgePx] = useState(2048)
  const [showGrid, setShowGrid] = useState(true)
  const [transparentBackground, setTransparentBackground] = useState(false)
  const [crop, setCrop] = useState<BoundsMm | null>(null)
  const [pad, setPad] = useState(false)
  const [showProof, setShowProof] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const audienceGroupName = useId()
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const extensions = useDocumentExtensionsReady(extensionHost, doc)
  const { readiness, registryRevision } = extensions
  const { view, issue } = useMemo(() => {
    if (readiness !== 'ready') return { view: null, issue: null }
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
  }, [doc, audience, activeFloorId, readiness, registryRevision])
  const echois = useMemo(() => view ? buildEchoisBlueprint(view) : null, [view])
  const visibleOpenings = view?.walls.reduce((total, wall) => total + wall.openings.length, 0) ?? 0
  const isBusy = pending !== null
  const exportDisabled = isBusy || !view
  const canCaptureAudience = audience === defaultAudience
  const canCapture = canCaptureAudience && capture3DReady
  const gmName = `sceneweave-${safeProjectName(doc.name)}-gm`
  const name = audience === 'player' ? playerName : gmName
  const privateLabel = audience === 'gm' ? '（含秘密）' : ''
  const imageLabel = audience === 'player' ? '下载玩家图' : `下载主持人图${privateLabel}`
  const rasterOptions = { longEdgePx, showGrid, transparentBackground }
  const grid = getTacticalGrid(view ?? {})
  const contentBounds = view && (crop ?? view.boundsMm)
  const gridPadding = contentBounds && grid.kind === 'square' ? measureGridBounds(contentBounds, grid) : null
  const imageFrame = pad && gridPadding ? gridPadding.paddedBoundsMm : contentBounds
  const regions = audience === 'gm' ? doc.regions?.filter(region => region.floorId === activeFloorId) : undefined
  const selectedRegion = regions?.findIndex(region => region.boundsMm === crop)
  const uvtt = useMemo(() => view && prepareUvtt(view, longEdgePx, pad, transparentBackground),
    [view, longEdgePx, pad, transparentBackground])

  function selectAudience(next: Audience) {
    setAudience(next)
    setCrop(null)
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
    if (!view || !imageFrame) return
    const mimeType = `image/${format}`
    download(`导出 ${format === 'png' ? 'PNG' : 'WebP'}`, `${name}-2d.${format}`, async () => {
      // Clip content to the selection before adding margins. A padded image must not expose its neighbours.
      const clipped = crop ? { ...view, boundsMm: crop } : view
      const canvas = await renderWorldView2DToCanvas(clipped, { ...rasterOptions, boundsMm: imageFrame })
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mimeType, 0.94))
      if (blob?.type !== mimeType) {
        throw new Error(format === 'webp' ? '浏览器未能编码 WebP，可改用 PNG。' : '浏览器未能编码 PNG。')
      }
      return blob
    })
  }

  function exportUvtt() {
    if (!uvtt) return
    download('导出 UVTT', `${name}.dd2vtt`, async () => {
      const { data } = await uvtt.read()
      return new Blob([JSON.stringify(data)], { type: 'application/json' })
    })
  }

  function exportCapture() {
    if (!view || !canCapture) return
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
      const filename = audience === 'player' ? `${name}.worldkit-pack.zip` : pack.filename
      if (active.current) downloadBlob(bytesToBlob(pack.bytes, 'application/zip'), filename)
      return [`已开始下载 ${filename}。`, meshIssue, ...pack.warnings].filter(Boolean).join(' ')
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
          可见房间 {view.rooms.length} · 可见门窗 {visibleOpenings} · {gridLabel(grid)}
        </p>
      )}
      {issue && <p className="sw-error-banner" role="alert">{issue}</p>}
      <ExportExtensionStatus {...extensions} />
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
        <label><input type="checkbox" checked={showGrid && grid.kind !== 'none'} disabled={grid.kind === 'none'} onChange={event => setShowGrid(event.currentTarget.checked)} /> 显示战术网格</label>
        <label><input type="checkbox" checked={transparentBackground} onChange={event => setTransparentBackground(event.currentTarget.checked)} /> 透明背景</label>
        {grid.kind === 'square' && <label><input type="checkbox" checked={pad} onChange={event => setPad(event.currentTarget.checked)} /> 仅导出时补齐整格</label>}
        {pad && gridPadding && <span className="sw-export-metric">实际补边 · 左 {gridPadding.paddingMm.left} mm · 右 {gridPadding.paddingMm.right} mm
          {' · '}上 {gridPadding.paddingMm.top} mm · 下 {gridPadding.paddingMm.bottom} mm</span>}
        {!!regions?.length && <label>已存区域
          <select value={crop ? selectedRegion : ''}
            onChange={event => setCrop(event.currentTarget.value ? regions[Number(event.currentTarget.value)].boundsMm : null)}>
            <option value="">整层</option>
            {crop && selectedRegion === -1 && <option value="-1" disabled>自定义范围</option>}
            {regions.map((region, index) => <option key={region.id} value={index}>{region.name}</option>)}
          </select>
        </label>}
        {view && <ExportCrop view={view} bounds={crop} onChange={setCrop} />}
        {imageFrame ? <span className="sw-export-metric">图片范围 {formatSize(imageFrame.width, imageFrame.height, grid, 'm')}
          {grid.kind === 'square' && ` · ${formatSize(imageFrame.width, imageFrame.height, grid, 'cell')}`}
          {' · '}约 {Number((longEdgePx * grid.sizeMm / Math.max(imageFrame.width, imageFrame.height)).toFixed(2))} px / 格</span>
          : view && <span role="alert">输出超出有效尺寸，请取消补边。</span>}
      </fieldset>

      <section className="sw-export-grid" aria-label="导出格式">
        <article className="sw-export-card">
          <h3><ImageDown size={18} aria-hidden="true" /> 2D 战棋地图</h3>
          <p>按受众与上方分辨率导出正俯视高清地图。</p>
          <div className="sw-export-card-actions">
            <button type="button" className="sw-button" disabled={exportDisabled || !imageFrame} onClick={() => exportRaster('png')}>{imageLabel} PNG</button>
            <button type="button" className="sw-button" disabled={exportDisabled || !imageFrame} onClick={() => exportRaster('webp')}>{imageLabel} WebP</button>
          </div>
        </article>
        <article className="sw-export-card" data-proof={showProof}>
          <h3><Map size={18} aria-hidden="true" /> Universal VTT (.dd2vtt)</h3>
          <p>整层无格底图、墙体视线、门窗和光源。每格 {grid.sizeMm / 1000} 米{uvtt && ` · ${uvtt.pixelsPerGrid} px`}。
            {grid.kind !== 'square' && 'UVTT 以等距方格表达坐标，目标平台需另设网格类型。'}</p>
          {!uvtt && view && <p className="sw-export-warning">无法按当前范围输出整像素格距，请提高分辨率或取消补边。</p>}
          {showProof && uvtt && <UvttProof plan={uvtt} />}
          <div className="sw-export-card-actions">
            <button type="button" className="sw-button" disabled={exportDisabled || !uvtt} onClick={exportUvtt}>
              <Download size={16} aria-hidden="true" /> 导出 .dd2vtt{privateLabel}
            </button>
            <button type="button" className="sw-button" aria-expanded={showProof} disabled={exportDisabled || (!uvtt && !showProof)}
              onClick={() => setShowProof(!showProof)}>{showProof ? '收起核对' : '核对底图与墙线'}</button>
          </div>
        </article>
        <article className="sw-export-card">
          <h3><Camera size={18} aria-hidden="true" /> 3D 当前镜位 PNG</h3>
          <p>{!canCaptureAudience ? '请在工作区切换到所选受众，再打开导出面板截图。'
            : capture3DReady ? '从分屏或 3D 视图捕获当前镜位高清画面。' : '分屏或 3D 视图就绪后可截图。'}</p>
          <button type="button" className="sw-button" disabled={exportDisabled || !canCapture} onClick={exportCapture}>
            <Download size={16} aria-hidden="true" /> 导出 3D PNG{privateLabel}
          </button>
        </article>
        <article className="sw-export-card">
          <h3><Box size={18} aria-hidden="true" /> 标准 3D 模型 (.glb)</h3>
          <p>二进制 glTF 2.0 场景，兼容 Blender 与 3D VTT。</p>
          <button type="button" className="sw-button" disabled={exportDisabled} onClick={exportGlb}>
            <Download size={16} aria-hidden="true" /> 导出 .glb{privateLabel}
          </button>
        </article>
        <article className="sw-export-card">
          <h3><FileCode size={18} aria-hidden="true" /> 3D 场景包 (.scene3d.json)</h3>
          <p>平台中立的声明式 3D 场景交换 JSON。</p>
          <button type="button" className="sw-button" disabled={exportDisabled} onClick={exportBundle}>
            <Download size={16} aria-hidden="true" /> 导出 .scene3d.json{privateLabel}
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
              <Copy size={16} aria-hidden="true" /> 一键复制蓝图{privateLabel}
            </button>
            <button type="button" className="sw-button" disabled={exportDisabled} onClick={downloadEchois}>
              <Download size={16} aria-hidden="true" /> 下载 .echois.json{privateLabel}
            </button>
            <button type="button" className="sw-button" disabled={exportDisabled} onClick={exportWorldKit}>
              <FileArchive size={16} aria-hidden="true" /> WorldKit 发布包 (.worldkit-pack.zip){privateLabel}
            </button>
          </div>
        </article>
        {onExportFloor && <article className="sw-export-card">
          <h3><FileArchive size={18} aria-hidden="true" /> 当前楼层地图包</h3>
          <p>选择玩家战术图或含秘密的主持人可编辑地图包。</p>
          <button type="button" className="sw-button" disabled={isBusy} onClick={onExportFloor}>单独打包当前楼层</button>
        </article>}
        {audience === 'gm' && <article className="sw-export-card sw-export-archive">
          <button
            type="button" className="sw-button" disabled={isBusy}
            onClick={() => download('导出工程包', `${gmName}.sceneweave2.zip`, () => bytesToBlob(exportProjectArchiveV2(doc), 'application/zip'))}
          >
            <FileArchive size={17} aria-hidden="true" /> 完整可编辑工程包 (.sceneweave2.zip){privateLabel}
          </button>
          <p className="sw-export-warning">含全部主持人秘密与内嵌素材。</p>
        </article>}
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
      validateProjectMedia(nextDoc)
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
      if (await onApplyBlueprint(nextDoc) === false) {
        setImportNotice({ kind: 'status', text: '已取消导入，保留当前地图和草稿。' })
        return
      }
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

import { commands, commandKeys, defaults, keyLabel, rebind, usableKeys, type Bindings } from './use-map-navigation.js'

export function StudioShortcutsModal({ onClose, bindings, onBindings }: {
  onClose: () => void
  bindings: Bindings
  onBindings: (value: Bindings) => void
}) {
  const [message, setMessage] = useState('')
  function update(value: Bindings, notice: string) {
    onBindings(value)
    try {
      localStorage.setItem('sceneweave.navigation', JSON.stringify(value))
      setMessage(notice)
    } catch { setMessage(notice + '。浏览器不允许保存，仅本次有效。') }
  }
  return <StudioDialog title="快捷键与操作指南" onClose={onClose}>
    <h3 className="sw-shortcuts-heading">2D / 3D 快捷键设置</h3>
    <p className="sw-muted">选择已使用的按键会交换两个操作的快捷键。工具键已预留。</p>
    <dl className="sw-tool-shortcuts">
      {commandKeys.map(key => <div key={key}><dt>
        <select aria-label={commands[key]} value={bindings[key]} onChange={event => {
          const next = event.currentTarget.value
          const old = commandKeys.find(k => bindings[k] === next)
          update(rebind(bindings, key, next), old
            ? `已交换「${commands[key]}」与「${commands[old]}」的快捷键`
            : `已将「${commands[key]}」设为 ${keyLabel(next)}`)
        }}>{usableKeys.map(letter => {
          const other = commandKeys.find(k => k !== key && bindings[k] === letter)
          return <option key={letter} value={letter}>{keyLabel(letter)}{other && ' · ' + commands[other]}</option>
        })}</select>
      </dt><dd>{commands[key]}</dd></div>)}
    </dl>
    <button type="button" className="sw-button" onClick={() => update(defaults, '已恢复默认快捷键')}>恢复默认</button>
    <span className="sw-muted" role="status"> {message}</span>
    <p className="sw-muted">Shift 加速，升降仅用于 3D。分屏跟随最后操作的一侧。左拖平移，右拖环绕沙盘，先选中物件再拖动可移动它。</p>
    <dl className="sw-shortcuts">
      <dt>1 – 8 / 长按 Tab</dt><dd>选择、室内建筑、室外环境、区域规划、批量生成、建筑库、物品库、主持人</dd>
      <dt>{keyLabel(bindings.focus)} / 双击 · {keyLabel(bindings.fit)}</dt><dd>聚焦所选对象 · 查看全图</dd>
      <dt>{keyLabel(bindings.panels)}</dt><dd>收起或展开侧栏</dd>
      <dt>V / G / P / T</dt><dd>选择、地形、道路、地形雕塑</dd>
      <dt>O / B / L / M / N</dt><dd>物件、撒点、光源、遮罩、注记</dd>
    </dl>
    <h3 className="sw-shortcuts-heading">绘制与编辑</h3>
    <dl className="sw-shortcuts">
      <dt>{keyLabel(bindings.rotate)} / Shift + {keyLabel(bindings.rotate)}</dt><dd>正向 / 反向旋转印章 45°、所选物件或房型 90°</dd>
      <dt>Ctrl + S</dt><dd>下载完整工程备份（仅主持人）</dd>
      <dt>Enter / 双击</dt><dd>闭合多边形，完成折线或连续墙</dd>
      <dt>Backspace / Ctrl + Z</dt><dd>逐点绘制时先撤回最后一个点</dd>
      <dt>Ctrl + Y / Ctrl + Shift + Z</dt><dd>逐点绘制时恢复刚退回的点</dd>
      <dt>Esc</dt><dd>取消草稿或当前操作，无草稿时返回选择工具</dd>
      <dt>道路、桥梁</dt><dd>拖出直线，或逐点转弯。选中已有道路或桥梁后可从末端续画。</dd>
      <dt>草稿</dt><dd>切换工具后可继续逐点绘制。完成后才会保存、导出，离开地图会丢弃草稿。</dd>
      <dt>Alt</dt><dd>按住绕过普通吸附，门窗仍须附墙</dd>
      <dt>Shift</dt><dd>绘制线段时锁定 45° 倍角（含 90° 正交），拖动物件旋转手柄时按 15° 对齐</dd>
      <dt>Shift + 点击</dt><dd>增减选中项，Ctrl 拖动框选</dd>
      <dt>Delete</dt><dd>删除选中的顶点或实体</dd>
      <dt>Ctrl + Z / Y</dt><dd>撤销 / 重做</dd>
      <dt>Ctrl + C / V / D</dt><dd>复制 / 粘贴 / 创建副本</dd>
    </dl>
    <h3 className="sw-shortcuts-heading">视图与素材</h3>
    <dl className="sw-shortcuts">
      <dt>Shift + 1 / 2 / 3</dt><dd>切换平面、分屏、沙盘</dd>
      <dt>空格 + 拖动</dt><dd>平移 2D 画布</dd>
      <dt>Shift + 拖动</dt><dd>在 3D 沙盘中移动所选物件。使用雕塑时连续拖刷地形。</dd>
      <dt>Alt + 拖动</dt><dd>雕塑时临时转动 3D 视角，松开后继续使用当前笔刷。</dd>
      <dt>3D 点放</dt><dd>悬停预览落点，按 {keyLabel(bindings.rotate)} 旋转，再点地面、墙或桌面。画房间时依次点击两个对角。</dd>
      <dt>地形 → 描图底图</dt><dd>导入参考图，调整大小和位置</dd>
      <dt>物件 → 个人素材库</dt><dd>保存素材，在其他工程中放置</dd>
    </dl>
    <p className="sw-muted">Mac 使用 ⌘ 代替 Ctrl。按 ? 或 Esc 关闭。</p>
  </StudioDialog>
}
