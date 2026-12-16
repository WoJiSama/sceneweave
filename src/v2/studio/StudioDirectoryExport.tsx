import { Download, LoaderCircle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { Audience, WorldViewV2 } from '@sceneweave/core'
import { exportMapArchive, prepareMapArchive } from '@sceneweave/storage'
import type { MapArchivePolicy, MapArchiveScope, MapDirectoryImportV2 } from '@sceneweave/storage'
import { exportPlayerPack, preparePlayerPack } from './map-player-pack.js'
import { downloadBlob, newPlayerExportName, StudioDialog } from './StudioModals.js'

type ArchiveStorage = Parameters<typeof prepareMapArchive>[0]
type Preview = { audience: 'gm'; data: MapDirectoryImportV2 } | { audience: 'player'; views: WorldViewV2[] }

function previewText(preview: Preview): string {
  if (preview.audience === 'player') {
    const maps = new Set(preview.views.map(view => view.sourceId))
    return `${maps.size} 张地图 · ${preview.views.length} 张 PNG`
  }
  const { maps, containers, links } = preview.data
  const floors = maps.reduce((total, item) => total + item.doc.floors.length, 0)
  const tokens = maps.reduce((total, item) => total + item.doc.props.filter(prop => prop.token).length, 0)
  const binaries = new Set(maps.flatMap(item => Object.values(item.doc.assets).flatMap(asset => asset.dataUrl ? [asset.dataUrl] : [])))
  const pending = links.filter(link => !maps.some(({ doc }) => doc.id === link.target?.mapId
    && doc.floors.some(floor => floor.id === link.target?.floorId))).length
  return `${maps.length} 张地图 · ${floors} 层 · ${containers.length} 个目录 · ${links.length} 个入口`
    + (pending ? `（${pending} 个待关联）` : '') + ` · ${tokens} 枚棋子 · ${binaries.size} 份内嵌素材`
}

export default function StudioDirectoryExport({ storage, scope, floors, onClose }: {
  storage: ArchiveStorage
  scope: MapArchiveScope
  floors: readonly { id: string; name: string }[]
  onClose: () => void
}) {
  const [audience, setAudience] = useState<Audience>('player')
  const [playerName] = useState(newPlayerExportName)
  const [policy, setPolicy] = useState<MapArchivePolicy>('pending')
  const [floorId, setFloorId] = useState(scope.kind === 'floor' ? scope.floorId : '')
  const [exporting, setExporting] = useState(false)
  const selection = useMemo<MapArchiveScope>(() => {
    if (scope.kind === 'container') return scope
    return floorId ? { kind: 'floor', mapId: scope.mapId, floorId } : { kind: 'map', mapId: scope.mapId }
  }, [floorId, scope])
  const request = useMemo(() => ({ audience, policy, selection, storage }), [audience, policy, selection, storage])
  const [result, setResult] = useState<{
    request: typeof request; preview?: Preview; error?: string
  } | null>(null)
  const preview = result?.request === request ? result.preview : undefined
  const error = result?.request === request ? result.error : undefined

  useEffect(() => {
    let cancelled = false
    const prepare = request.audience === 'gm'
      ? prepareMapArchive(request.storage, request.selection, request.policy).then(data => ({ audience: 'gm' as const, data }))
      : preparePlayerPack(request.storage, request.selection).then(views => ({ audience: 'player' as const, views }))
    void prepare.then(preview => {
      if (!cancelled) setResult({ request, preview })
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ request, error: error instanceof Error ? error.message : String(error) })
    })
    return () => { cancelled = true }
  }, [request])

  async function download() {
    if (!preview || exporting) return
    setResult({ request, preview })
    setExporting(true)
    try {
      if (preview.audience === 'gm') {
        const bytes = exportMapArchive(preview.data)
        downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), '地图.sceneweave-maps.zip')
      } else {
        const bytes = await exportPlayerPack(preview.views)
        downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), `${playerName}.sceneweave-player.zip`)
      }
    } catch (error) {
      setResult({ request, preview, error: error instanceof Error ? error.message : String(error) })
    } finally {
      setExporting(false)
    }
  }

  const empty = preview?.audience === 'gm' ? !preview.data.maps.length : !preview?.views.length
  return <StudioDialog title="导出地图包" onClose={() => { if (!exporting) onClose() }}>
    <div className="sw-export-settings">
      {scope.kind !== 'container' && floors.length > 0 && <label>
        范围
        <select value={floorId} disabled={exporting} onChange={event => setFloorId(event.currentTarget.value)}>
          <option value="">整张地图</option>
          {floors.map((floor, index) => <option value={floor.id} key={floor.id}>
            {audience === 'gm' ? floor.name : `第 ${index + 1} 层`}
          </option>)}
        </select>
      </label>}
      <label>
        受众
        <select value={audience} disabled={exporting} onChange={event => setAudience(event.currentTarget.value === 'player' ? 'player' : 'gm')}>
          <option value="player">玩家 · 2D 战术图</option>
          <option value="gm">主持人 · 可编辑地图包（含秘密）</option>
        </select>
      </label>
      {audience === 'gm' && <label>
        范围外的入口
        <select value={policy} disabled={exporting} onChange={event => setPolicy(event.currentTarget.value as MapArchivePolicy)}>
          <option value="pending">保留待关联入口</option>
          <option value="include">附加目标地图</option>
          <option value="remove">移除范围外关联</option>
        </select>
      </label>}
    </div>
    {audience === 'player' ? <p className="sw-export-readout">玩家包包含 2D 战术图。跨图入口和地图脚本仅随主持人包交付。</p>
      : selection.kind === 'floor' && <p className="sw-export-readout">单层包会移除适用于整张地图的扩展和脚本。</p>}
    {preview && <p className="sw-export-readout" role="status">{previewText(preview)}</p>}
    {preview?.audience === 'gm' && <details className="sw-map-package-contents">
      <summary>核对地图与楼层</summary>
      <ul>{preview.data.maps.map(({ doc }) => <li key={doc.id}>
        <strong>{doc.name}</strong> · {doc.floors.map(floor => floor.name).join('、')}
      </li>)}</ul>
    </details>}
    {!preview && !error && <p className="sw-modal-status" role="status"><LoaderCircle size={15} aria-hidden="true" /> 正在准备预览…</p>}
    {error && <p className="sw-error-banner" role="alert">{error}</p>}
    <div className="sw-modal-actions">
      <button type="button" className="sw-button sw-button-primary" disabled={empty || exporting} onClick={() => { void download() }}>
        {exporting ? <LoaderCircle size={16} aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
        {exporting ? '正在生成…' : audience === 'player' ? '下载玩家地图包' : '下载主持人地图包（含秘密）'}
      </button>
    </div>
  </StudioDialog>
}
