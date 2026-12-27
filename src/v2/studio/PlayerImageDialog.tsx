import { Copy, Download } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getTacticalGrid, measureGridBounds, type Audience, type BoundsMm, type MapLabelMode,
  type ResolvedPlanViewSlice, type RoofMode, type WorldDocumentV2, type WorldViewV2 } from '@sceneweave/core'
import { getPlayerEntrances2D, renderWorldView2DToCanvas } from '@sceneweave/render-canvas2d'
import { isPlanPointOccluded } from '@sceneweave/terrain'
import type { RasterExportOptions, RasterRenderer } from './ortho-export.js'
import { downloadBlob } from './download-blob.js'
import { ExportCrop } from './ExportCrop.js'
import { formatSize } from './MapUnits.js'
import { hasPlanRoofs } from './scene-effects.js'
import { composeMapImage, encodeMapImage } from './map-image-layout.js'
import { planImageLabels } from './plan-image-export.js'
import './player-image.css'

type ImageScope = 'floor' | 'viewport' | 'crop' | 'region'
const legendOrder = new Intl.Collator('zh-CN', { numeric: true })

export interface ImageOptions {
  longEdgePx: number
  engine?: 'vector' | 'ortho'
  world?: boolean
  onlyCurrentFloor?: boolean
  transparentBackground: boolean
  pad: boolean
}

export function RasterExportSettings({ options, onChange, canPad, hasPlanSlice }: {
  options: ImageOptions; onChange: (options: ImageOptions) => void; canPad: boolean; hasPlanSlice?: boolean
}) {
  return <>
    <label className="sw-field"><span>渲染引擎</span>
      <select value={options.engine ?? 'vector'} onChange={event => onChange({ ...options,
        engine: event.currentTarget.value === 'ortho' ? 'ortho' : 'vector' })}>
        <option value="vector">极速矢量</option>
        <option value="ortho">高画质真实俯视（3D 同源）</option>
      </select>
    </label>
    <label className="sw-field"><span>长边分辨率</span>
      <select value={options.longEdgePx} onChange={event => onChange({ ...options, longEdgePx: Number(event.currentTarget.value) })}>
        {[1024, 2048, 4096].map(size => <option key={size} value={size}>{size} px</option>)}
      </select>
    </label>
    <div className="sw-export-checks">
      <label><input type="checkbox" checked={options.transparentBackground}
        onChange={event => onChange({ ...options, transparentBackground: event.currentTarget.checked })} />
        {options.engine === 'ortho' && !hasPlanSlice ? '透明地图外缘' : '透明背景'}</label>
      {canPad && <label><input type="checkbox" checked={options.pad}
        onChange={event => onChange({ ...options, pad: event.currentTarget.checked })} />仅导出时补齐整格</label>}
    </div>
  </>
}

interface ImagePanelProps {
  active: boolean
  canShowWorld?: boolean
  audience: Audience
  view: WorldViewV2 | null
  initialCutaway?: boolean
  initialRoofMode?: RoofMode
  planSlice?: ResolvedPlanViewSlice
  initialBounds?: BoundsMm
  viewportBounds?: BoundsMm
  regions?: WorldDocumentV2['regions']
  filename: string
  options: ImageOptions
  orthoRenderer?: RasterRenderer
  onOptionsChange: (options: ImageOptions) => void
}

export default function PlayerImagePanel({ active, canShowWorld, audience, view, initialCutaway, initialRoofMode, planSlice, initialBounds, viewportBounds, regions,
  filename, options, orthoRenderer, onOptionsChange }: ImagePanelProps) {
  const [style, setStyle] = useState<'map' | 'lineArt' | 'tactical'>('map')
  const [showGrid, setShowGrid] = useState(true)
  const [showRoofs, setShowRoofs] = useState<boolean | undefined>(initialCutaway ? false : undefined)
  const [labelMode, setLabelMode] = useState<MapLabelMode>('auto')
  const [scope, setScope] = useState<ImageScope>(initialBounds ? 'crop' : 'floor')
  const [crop, setCrop] = useState(initialBounds)
  const [regionId, setRegionId] = useState('')
  const [draft, setDraft] = useState<BoundsMm | null>(null)
  const [entranceOpeningId, setEntranceOpeningId] = useState('')
  const [decoratedFrame, setDecoratedFrame] = useState(false)
  const [title, setTitle] = useState('')
  const [legend, setLegend] = useState(false)
  const [north, setNorth] = useState(false)
  const [scale, setScale] = useState(false)
  const [settingsAudience, setSettingsAudience] = useState(audience)
  // Reset audience-specific input before committing a new preview request.
  if (settingsAudience !== audience) {
    setSettingsAudience(audience)
    setScope('floor')
    setCrop(undefined)
    setDraft(null)
    setRegionId('')
    setEntranceOpeningId('')
    setTitle('')
  }
  const displayView = planSlice ? planSlice.layers.find(layer => layer.floorId === planSlice.displayFloorId)?.view : view
  const entranceList = useMemo(() => displayView ? getPlayerEntrances2D(displayView)
    .filter(entry => !isPlanPointOccluded(planSlice, entry.positionMm)) : [], [displayView, planSlice])
  const grid = useMemo(() => getTacticalGrid(view ?? {}), [view])
  const secret = audience === 'gm' ? '（含秘密）' : ''
  const defaultRoofs = useMemo(() => !!view && hasPlanRoofs(view, planSlice), [view, planSlice])
  const ortho = options.engine === 'ortho' && !!orthoRenderer
  const vectorStyle = ortho ? 'map' : style
  const defaultExterior = initialRoofMode ? initialRoofMode === 'exterior' && (ortho || defaultRoofs)
    : ortho ? !initialCutaway : defaultRoofs
  const showBuildingRoofs = vectorStyle !== 'tactical' && (showRoofs ?? defaultExterior)
  const roofMode: RoofMode = showBuildingRoofs ? 'exterior' : initialRoofMode === 'floor' ? 'floor' : 'cutaway'
  const currentRegion = scope === 'region' && regions?.find(region => region.id === regionId)
  const activeScope = scope === 'region' && !currentRegion ? 'floor' : scope
  const bounds = (activeScope === 'crop' ? crop : activeScope === 'viewport' ? viewportBounds
    : currentRegion ? currentRegion.boundsMm : undefined) ?? view?.boundsMm
  const padding = useMemo(() => options.pad && grid.kind === 'square' && bounds
    ? measureGridBounds(bounds, grid) : null, [bounds, grid, options.pad])
  const frame = padding ? padding.paddedBoundsMm : bounds
  const renderRaster = ortho ? orthoRenderer : renderWorldView2DToCanvas
  const request = useMemo(() => active && !draft && view && displayView && frame && bounds ? {
    source: bounds === view.boundsMm && vectorStyle !== 'lineArt' ? view : {
      ...view,
      // The map is clipped to the selection before padding. Surrounding content stays outside the raster.
      boundsMm: bounds,
      environment: vectorStyle === 'lineArt' ? { ...view.environment, artStyle2D: 'lineArt' as const } : view.environment,
    },
    renderRaster,
    raster: {
      boundsMm: frame,
      longEdgePx: options.longEdgePx,
      transparentBackground: options.transparentBackground,
      showGrid: showGrid && grid.kind !== 'none',
      tacticalContrast: vectorStyle === 'tactical',
      labelMode,
      entranceOpeningId: labelMode !== 'none' && entranceList.some(entry => entry.id === entranceOpeningId) ? entranceOpeningId : undefined,
      showBuildingRoofs,
      roofMode,
      planSlice,
      surfaceTheme: 'light',
    } satisfies RasterExportOptions,
    layout: {
      frame: decoratedFrame, title: title.trim(), north, scale,
      legend: legend && labelMode !== 'none' ? Array.from(new Set(planImageLabels(view, bounds, planSlice)
        .filter(entry => labelMode === 'full' || entry.name)
        .sort((a, b) => Number(b.landmark) - Number(a.landmark) || Number(!!b.name) - Number(!!a.name)
          || legendOrder.compare(a.name || a.address, b.name || b.address))
        .map(entry => [entry.name, entry.address].filter(Boolean).join(' · ')))) : [],
    },
  } : null, [active, draft, view, displayView, frame, bounds, vectorStyle, options.longEdgePx, options.transparentBackground, showGrid,
    grid.kind, labelMode, entranceList, entranceOpeningId, showBuildingRoofs, roofMode, planSlice,
    decoratedFrame, title, legend, north, scale, renderRaster])
  const [output, setOutput] = useState<{ request: typeof request; image?: {
    url: string; blob: Blob; canvas: HTMLCanvasElement
  }; error?: string } | null>(null)
  const [action, setAction] = useState<{ request: typeof request; status?: string; error?: string } | null>(null)
  const canAct = useRef<typeof request>(null)

  useLayoutEffect(() => {
    if (!request) return
    let live = true
    const capture = new AbortController()
    let url: string | undefined
    canAct.current = request
    const timer = window.setTimeout(async () => {
      try {
        const map = await request.renderRaster(request.source, request.raster, capture.signal)
        if (!live) return
        const canvas = composeMapImage(map, request.raster.boundsMm, request.layout)
        const blob = await encodeMapImage(canvas, 'png')
        if (!live) return
        url = URL.createObjectURL(blob)
        setOutput({ request, image: { url, blob, canvas } })
      } catch {
        if (live) setOutput({ request, error: '无法生成图片，请检查素材或降低分辨率。' })
      }
    }, 80)
    return () => {
      live = false
      capture.abort()
      canAct.current = null
      window.clearTimeout(timer)
      if (url) URL.revokeObjectURL(url)
    }
  }, [request])

  const result = output?.request === request ? output : null
  const rendered = result?.image
  const notice = action?.request === request ? action : null

  async function copyImage() {
    if (!rendered || canAct.current !== request) return
    setAction(null)
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': rendered.blob })])
      if (canAct.current === request) setAction({ request, status: `已复制图片${secret}。` })
    } catch {
      if (canAct.current === request) setAction({ request, error: '当前浏览器无法复制图片，请保存 PNG。' })
    }
  }

  async function saveWebP() {
    if (!rendered || canAct.current !== request) return
    setAction(null)
    try {
      const blob = await encodeMapImage(rendered.canvas, 'webp')
      if (canAct.current !== request) return
      downloadBlob(blob, `${filename}-2d.webp`)
      setAction({ request, status: `已开始保存 WebP${secret}。` })
    } catch {
      if (canAct.current === request) setAction({ request, error: '浏览器无法保存 WebP，请保存 PNG。' })
    }
  }

  if (!active || !view || !bounds) return null
  return <div className="sw-export-image-layout">
    <div className="sw-export-preview-column">
      {draft && displayView ? <>
        <ExportCrop view={displayView === view ? view : { ...displayView, boundsMm: view.boundsMm }}
          bounds={draft} regionEditor onChange={box => setDraft(box ?? view.boundsMm)} />
        <div className="sw-modal-actions">
          <button type="button" className="sw-button" onClick={() => setDraft(null)}>取消框选</button>
          <button type="button" className="sw-button sw-button-primary" onClick={() => {
            setScope('crop')
            setCrop(draft)
            setDraft(null)
          }}>预览选区{secret}</button>
        </div>
      </> : <>
        <div className="sw-player-image">
          {rendered ? <img src={rendered.url} alt={secret ? `主持人版地图${secret}` : '玩家版地图'} />
            : !displayView ? <p role="status">此俯视高度下没有可见楼层。可将俯视范围切换为仅当前层。</p>
              : !frame ? <p role="alert">输出超出有效尺寸，请取消补边。</p>
              : result?.error ? <p role="alert">{result.error}</p> : <p role="status">正在生成图片{secret}…</p>}
        </div>
        {frame && <p className="sw-export-metric">图片范围 {formatSize(frame.width, frame.height, grid, 'm')}
          {grid.kind === 'square' && ` · ${formatSize(frame.width, frame.height, grid, 'cell')} · 约 ${Number((options.longEdgePx * grid.sizeMm / Math.max(frame.width, frame.height)).toFixed(2))} px / 格`}
        </p>}
      </>}
      <div className="sw-export-image-actions">
        <button type="button" className="sw-button sw-button-primary" disabled={!rendered} onClick={() => void copyImage()}>
          <Copy size={16} aria-hidden="true" />复制图片{secret}
        </button>
        <a role="link" className="sw-button sw-player-download" href={rendered?.url} aria-disabled={!rendered}
          download={`${filename}-2d.png`}>保存 PNG{secret}</a>
        <button type="button" className="sw-button" disabled={!rendered} onClick={() => void saveWebP()}>保存 WebP{secret}</button>
      </div>
      {notice?.error && <p className="sw-error-banner" role="alert">{notice.error}</p>}
      {notice?.status && <p className="sw-modal-status" role="status">{notice.status}</p>}
    </div>

    <div className="sw-export-image-settings">
      <fieldset disabled={!!draft}>
        <legend>范围</legend>
        <label className="sw-field"><span>图片范围</span>
          <select value={activeScope} disabled={!displayView} onChange={event => {
            const next = event.currentTarget.value as ImageScope
            if (next === 'crop') setDraft(crop ?? bounds)
            else {
              setScope(next)
              if (next === 'region' && !regionId) setRegionId(regions?.[0]?.id ?? '')
            }
          }}>
            <option value="floor">当前楼层</option>
            {viewportBounds && <option value="viewport">当前平面画面</option>}
            <option value="crop">框选区域</option>
            {!!regions?.length && <option value="region">已存区域</option>}
          </select>
        </label>
        <button type="button" className="sw-button" disabled={!displayView} onClick={() => setDraft(bounds)}>
          {activeScope === 'crop' ? '调整选区' : '框选局部图片'}
        </button>
        {!!regions?.length && <label className="sw-field"><span>已存区域</span>
          <select value={currentRegion ? currentRegion.id : ''} onChange={event => {
            setRegionId(event.currentTarget.value)
            setScope(event.currentTarget.value ? 'region' : 'floor')
          }}>
            <option value="">选择区域</option>
            {regions.map(region => <option key={region.id} value={region.id}>{region.name}</option>)}
          </select>
        </label>}
      </fieldset>
      <fieldset disabled={!!draft}>
        <legend>画面</legend>
        <RasterExportSettings options={options} onChange={onOptionsChange} canPad={grid.kind === 'square'} hasPlanSlice={!!planSlice} />
        {planSlice && <label className="sw-field"><span>俯视范围</span>
          <select value={options.onlyCurrentFloor ? 'floor' : 'slice'}
            onChange={event => onOptionsChange({ ...options, onlyCurrentFloor: event.currentTarget.value === 'floor' })}>
            <option value="slice">跟随当前俯视</option>
            <option value="floor">仅当前层</option>
          </select>
        </label>}
        {!planSlice && ortho && canShowWorld && <label className="sw-check"><input type="checkbox" checked={!!options.world}
          onChange={event => onOptionsChange({ ...options, world: event.currentTarget.checked })} />整景俯视（受众可见楼层，标注取当前层）</label>}
        <label className="sw-field"><span>标注</span>
          <select value={labelMode} onChange={event => setLabelMode(event.currentTarget.value as MapLabelMode)}>
            <option value="auto">自动</option>
            <option value="full">完整门牌</option>
            <option value="none">无字</option>
          </select>
        </label>
        <div className="sw-export-checks">
          {grid.kind !== 'none' && <label><input type="checkbox" checked={showGrid}
            onChange={event => setShowGrid(event.currentTarget.checked)} />显示战术网格</label>}
          <label><input type="checkbox" checked={showBuildingRoofs} disabled={vectorStyle === 'tactical'}
            onChange={event => setShowRoofs(event.currentTarget.checked)} />显示屋顶</label>
          {!ortho && <>
            <label><input type="checkbox" checked={style === 'lineArt'}
              onChange={event => setStyle(event.currentTarget.checked ? 'lineArt' : 'map')} />简明线稿</label>
            <label><input type="checkbox" checked={style === 'tactical'}
              onChange={event => setStyle(event.currentTarget.checked ? 'tactical' : 'map')} />战术高对比</label>
          </>}
        </div>
        {entranceList.length > 0 && <label className="sw-field"><span>标记入口</span>
          <select disabled={labelMode === 'none'} value={entranceList.some(entry => entry.id === entranceOpeningId) ? entranceOpeningId : ''}
            onChange={event => setEntranceOpeningId(event.currentTarget.value)}>
            <option value="">不标记</option>
            {entranceList.map(({ id, positionMm }, index) => <option key={id} value={id}>
              门 {index + 1} · ({Number((positionMm.x / 1000).toFixed(2))}, {Number((positionMm.y / 1000).toFixed(2))}) m
            </option>)}
          </select>
        </label>}
        {padding && <span className="sw-export-metric">实际补边 · 左 {padding.paddingMm.left} mm · 右 {padding.paddingMm.right} mm
          {' · '}上 {padding.paddingMm.top} mm · 下 {padding.paddingMm.bottom} mm</span>}
      </fieldset>
      <fieldset disabled={!!draft}>
        <legend>排版</legend>
        <label className="sw-field"><span>公开标题</span>
          <input type="text" value={title} maxLength={80} placeholder="留空则省略标题" onChange={event => setTitle(event.currentTarget.value)} />
        </label>
        <div className="sw-export-checks">
          <label><input type="checkbox" checked={decoratedFrame} onChange={event => setDecoratedFrame(event.currentTarget.checked)} />图框</label>
          <label><input type="checkbox" checked={legend && labelMode !== 'none'} disabled={labelMode === 'none'}
            onChange={event => setLegend(event.currentTarget.checked)} />图例</label>
          <label><input type="checkbox" checked={north} onChange={event => setNorth(event.currentTarget.checked)} />指北针</label>
          <label><input type="checkbox" checked={scale} onChange={event => setScale(event.currentTarget.checked)} />比例尺</label>
        </div>
      </fieldset>
    </div>
  </div>
}
