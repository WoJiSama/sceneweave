import { useEffect, useMemo, useState } from 'react'
import { filterWorldForAudience, getTacticalGrid, type BoundsMm, type WorldDocumentV2, type WorldViewV2 } from '@sceneweave/core'
import { renderWorldView2DToCanvas } from '@sceneweave/render-canvas2d'
import { ExportExtensionStatus, StudioDialog, useDocumentExtensionsReady } from './StudioModals.js'
import { ExportCrop } from './ExportCrop.js'
import { formatSize } from './MapUnits.js'
import type { StudioExtensionHost } from './extension-host.js'

interface PlayerImageProps {
  doc: WorldDocumentV2
  extensionHost: StudioExtensionHost
  floorId: string
  bounds?: BoundsMm
  onClose: () => void
}

export default function PlayerImageDialog({ doc, extensionHost, floorId, bounds, onClose }: PlayerImageProps) {
  const extensions = useDocumentExtensionsReady(extensionHost, doc)
  const { readiness, registryRevision } = extensions
  const filtered = useMemo(() => readiness === 'ready' ? filterWorldForAudience(doc, 'player', floorId) : null,
    [doc, floorId, readiness, registryRevision])
  if (!filtered) return <StudioDialog title="玩家图预览" onClose={onClose}>
    <ExportExtensionStatus {...extensions} />
  </StudioDialog>
  return <PlayerImagePreview filtered={filtered} bounds={bounds} onClose={onClose} />
}

function PlayerImagePreview({ filtered, bounds, onClose }: Pick<PlayerImageProps, 'bounds' | 'onClose'> & { filtered: WorldViewV2 }) {
  const [lines, setLines] = useState(false)
  const [showGrid, setGrid] = useState(true)
  const [longEdgePx, setSize] = useState(2048)
  const grid = getTacticalGrid(filtered)
  const [crop, setCrop] = useState(bounds)
  const [draft, setDraft] = useState<BoundsMm | null>(null)
  const frame = crop ?? filtered.boundsMm
  const editing = !!draft
  const styled = useMemo(() => lines
    ? { ...filtered, environment: { ...filtered.environment, artStyle2D: 'lineArt' as const } }
    : filtered, [filtered, lines])
  const request = useMemo(() => ({
    view: styled, options: { boundsMm: frame, showGrid: showGrid && grid.kind !== 'none', longEdgePx },
  }), [styled, frame, showGrid, grid.kind, longEdgePx])
  const [output, setOutput] = useState<{ request: typeof request; url?: string; error?: string } | null>(null)
  // The exact encoded bitmap on screen is the download. Discard stale work after changing any setting.
  useEffect(() => {
    if (editing) return
    let live = true
    let url: string | undefined
    void renderWorldView2DToCanvas(request.view, request.options).then(canvas => {
      if (!live) return
      canvas.toBlob(blob => {
        if (!live) return
        if (!blob) return setOutput({ request, error: '无法生成 PNG，请降低分辨率。' })
        url = URL.createObjectURL(blob)
        setOutput({ request, url })
      }, 'image/png')
    }).catch(() => {
      if (live) setOutput({ request, error: '无法生成玩家图，请检查素材或降低分辨率。' })
    })
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [request, editing])
  const result = output?.request === request ? output : null
  if (draft) return <StudioDialog title="玩家图预览" onClose={onClose}>
    <div className="sw-map-settings">
      <ExportCrop view={styled} bounds={draft} regionEditor onChange={box => setDraft(box ?? filtered.boundsMm)} />
      <div className="sw-modal-actions">
        <p>{formatSize(draft.width, draft.height, grid)}</p>
        <button type="button" className="sw-button" onClick={() => setDraft(null)}>取消框选</button>
        <button type="button" className="sw-button sw-button-primary"
          onClick={() => { setCrop(draft); setDraft(null) }}>预览选区</button>
      </div>
    </div>
  </StudioDialog>
  return <StudioDialog title="玩家图预览" onClose={onClose}>
    <div className="sw-map-settings">
      <div className="sw-modal-actions">
        <label className="sw-check"><input type="checkbox" checked={lines} onChange={event => setLines(event.currentTarget.checked)} />简明线稿</label>
        {grid.kind !== 'none' && <label className="sw-check"><input type="checkbox" checked={showGrid}
          onChange={event => setGrid(event.currentTarget.checked)} />显示战术网格</label>}
        <select aria-label="图片长边" value={longEdgePx} onChange={event => setSize(Number(event.currentTarget.value))}>
          {[1024, 2048, 4096].map(size => <option key={size} value={size}>{size} px</option>)}
        </select>
      </div>
      <div className="sw-player-image">
        {result?.url ? <img src={result.url} alt="玩家版地图" /> : result?.error ? <p role="alert">{result.error}</p> : <p role="status">正在生成玩家图…</p>}
      </div>
      <div className="sw-modal-actions">
        <p>{crop ? '选定区域' : '当前楼层'} · {formatSize(frame.width, frame.height, grid)}</p>
        <button type="button" className="sw-button"
          onClick={() => { setOutput(null); setDraft(frame) }}>{crop ? '调整选区' : '框选玩家图'}</button>
        {crop && <button type="button" className="sw-button" onClick={() => setCrop(undefined)}>恢复全层</button>}
        {result?.url && <a className="sw-button sw-button-primary" href={result.url} download="sceneweave-player-2d.png">下载玩家图 PNG</a>}
      </div>
    </div>
  </StudioDialog>
}
