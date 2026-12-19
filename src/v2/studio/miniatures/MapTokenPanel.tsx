import { useEffect, useRef, useState } from 'react'
import { getTacticalGrid, getTokenFootprintMm, isLayerLocked, mapLengthFromMm, mapLengthToMm } from '@sceneweave/core'
import type { MapTokenPlacementV2, PropV2, TokenFootprintV2, WorldStore } from '@sceneweave/core'
import { createMiniatureLibrary, type StoredMiniature, type StoredMiniatureSummary } from '@sceneweave/storage'
import { formatSize } from '../MapUnits.js'
import { listInstalledPackTokens, preparePackToken, type InstalledPackToken } from './pack-tokens.js'

interface Props {
  store: WorldStore
  selectedProp?: PropV2 | null
  initialId?: string
  onWorkshop?: (item?: StoredMiniature) => Promise<void>
  onArm(placement: MapTokenPlacementV2, libraryId?: string): void
}

function physicalSize(base: number | undefined, sizeMm: PropV2['sizeMm']): TokenFootprintV2 {
  return { mode: 'physical', widthMm: base ?? sizeMm.width, depthMm: base ?? sizeMm.depth }
}

export default function MapTokenPanel({ store, selectedProp, onArm, initialId, onWorkshop }: Props) {
  const [items, setItems] = useState<StoredMiniatureSummary[]>([])
  const [selectedId, setSelectedId] = useState(initialId ?? '')
  const [selection, setSelection] = useState<StoredMiniature>()
  const [poseId, setPoseId] = useState('')
  const [placementMode, setPlacementMode] = useState('cells')
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const [packTokens, setPackTokens] = useState<InstalledPackToken[]>([])
  const [selectedPackTokenId, setSelectedPackTokenId] = useState('')
  const [armingPackToken, setArmingPackToken] = useState(false)
  const pendingPlacement = useRef<AbortController | null>(null)
  const library = useRef<ReturnType<typeof createMiniatureLibrary> | null>(null)

  useEffect(() => {
    let active = true
    const db = createMiniatureLibrary()
    library.current = db
    void db.listMiniatures().then(rows => { if (active) setItems(rows) })
      .catch(failure => { if (active) setError('无法读取个人棋子库 · ' + String(failure)) })
      .finally(() => { if (active) setLoading(false) })
    const controller = new AbortController()
    void listInstalledPackTokens(undefined, controller.signal).then(tokens => {
      if (!active || !tokens.length) return
      setPackTokens(tokens)
      setSelectedPackTokenId(current => current || tokens[0].key)
    })
    return () => {
      active = false
      controller.abort()
      pendingPlacement.current?.abort()
      library.current = null
      db.close()
    }
  }, [])

  useEffect(() => {
    const db = library.current
    if (!db || !selectedId) return
    let active = true
    setError('')
    void db.getMiniature(selectedId).then(row => {
      if (!active) return
      if (!row) throw new Error('个人库中找不到这枚棋子。')
      setSelection(row)
      setPoseId(row.appearance.poseId)
    }).catch(failure => { if (active) setError('无法读取棋子 · ' + String(failure)) })
    return () => { active = false }
  }, [selectedId])

  async function workshop(item?: StoredMiniature) {
    if (!onWorkshop || opening) return
    setOpening(true)
    setError('')
    try {
      await onWorkshop(item)
    } catch (failure) {
      setError('无法打开棋子工坊 · ' + String(failure))
    } finally {
      setOpening(false)
    }
  }

  function nextFootprint(base: number | undefined, sizeMm: PropV2['sizeMm']): TokenFootprintV2 {
    if (placementMode === 'physical') return physicalSize(base, sizeMm)
    const side = placementMode === 'cells' ? 1 : Number(placementMode)
    return { mode: 'cells', columns: side, rows: side }
  }

  async function armPackToken(token: InstalledPackToken) {
    if (pendingPlacement.current || opening) return
    const controller = new AbortController()
    pendingPlacement.current = controller
    setArmingPackToken(true)
    setError('')
    try {
      const placement = await preparePackToken(token, nextFootprint(token.baseFootprintMm, token.sizeMm), controller.signal)
      if (!controller.signal.aborted) onArm(placement)
    } catch (failure) {
      if (!controller.signal.aborted) setError('无法准备奇幻棋子 · ' + String(failure))
    } finally {
      pendingPlacement.current = null
      if (!controller.signal.aborted) setArmingPackToken(false)
    }
  }

  const token = selectedProp?.token
  const selectedPackToken = packTokens.find(item => item.key === selectedPackTokenId)
  const grid = getTacticalGrid(store.getSnapshot())
  const locked = Boolean(selectedProp && isLayerLocked(store.getSnapshot(), selectedProp.layerId))
  const occupied = token && getTokenFootprintMm(token, grid)
  const setFootprint = (footprint: TokenFootprintV2) => selectedProp && store.setMapTokenFootprint(selectedProp.id, footprint)
  const row = selection?.id === selectedId ? selection : undefined
  const pose = row?.appearance.poses.find(item => item.id === poseId)
  const thumb = row?.assets.find(asset => asset.id === pose?.textureAssetId)?.dataUrl
  const footprint = pose && row && nextFootprint(row.appearance.baseFootprintMm, pose.sizeMm)
  const preview = footprint && getTokenFootprintMm({ footprint }, grid)

  return <>
    {selectedProp && token && occupied && <section className="sw-panel-section" aria-label="本枚棋子">
      <h3>本枚棋子 · {selectedProp.name}</h3>
      <div className="sw-token-dimensions">
        <strong>战术占地 {grid.kind === 'none'
          ? <span>{formatSize(occupied.width, occupied.depth, grid, 'm')}</span>
          : <>{formatSize(occupied.width, occupied.depth, grid, 'cell')} · <span>{formatSize(occupied.width, occupied.depth, grid, 'm')}</span></>}</strong>
        <span>外观范围 {formatSize(selectedProp.sizeMm.width * (selectedProp.scale ?? 1), selectedProp.sizeMm.depth * (selectedProp.scale ?? 1), grid, 'm')}</span>
      </div>
      {token.appearance && <label className="sw-field"><span>本枚棋子姿势</span><select disabled={locked} value={token.appearance.poseId}
        onChange={event => store.setMapTokenPose(selectedProp.id, event.currentTarget.value)}>
        {token.appearance.poses.map(pose => <option key={pose.id} value={pose.id}>{pose.name}</option>)}
      </select></label>}
      <label className="sw-field"><span>战术占地方式</span><select disabled={locked} value={token.footprint.mode} onChange={event => {
        if (event.currentTarget.value === 'physical') setFootprint(physicalSize(token.appearance?.baseFootprintMm, selectedProp.sizeMm))
        else setFootprint({ mode: 'cells', columns: Math.max(1, Math.round(occupied.width / grid.sizeMm)),
          rows: Math.max(1, Math.round(occupied.depth / grid.sizeMm)) })
      }}><option value="cells">按格数</option><option value="physical">用底座或模型尺寸</option></select></label>
      <FootprintDimensions key={selectedProp.id} value={token.footprint} disabled={locked} onCommit={setFootprint} />
    </section>}
    <details key={token ? selectedProp?.id : undefined} className="sw-collapsible-section" open={!token}>
      <summary className="sw-collapsible-summary">下一枚的设置</summary>
      <section className="sw-collapsible-body" aria-label="工坊棋子">
        {onWorkshop && <button type="button" className="sw-button" disabled={opening || armingPackToken} onClick={() => void workshop()}>去棋子工坊制作</button>}
        {packTokens.length > 0 && <div className="sw-panel-subsection">
          <label className="sw-field"><span>内置奇幻棋子（CC0）</span>
            <select value={selectedPackTokenId} disabled={opening || armingPackToken}
              onChange={event => { setSelectedPackTokenId(event.currentTarget.value); setError('') }}>
              {packTokens.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
            </select>
          </label>
          {selectedPackToken && <div className="sw-prop-inspector">
            <img className="sw-prop-thumbnail" src={selectedPackToken.thumbnailUrl} alt={selectedPackToken.name + '俯视图'} />
            <div className="sw-token-dimensions">
              <span>模型总高 {(selectedPackToken.sizeMm.height / 1000).toFixed(2)} 米</span>
              {selectedPackToken.baseFootprintMm && <span>底座直径 {selectedPackToken.baseFootprintMm / 1000} 米</span>}
            </div>
          </div>}
          <div className="sw-actions">
            <button type="button" className="sw-button sw-button-primary" disabled={!selectedPackToken || opening || armingPackToken}
              onClick={() => selectedPackToken && void armPackToken(selectedPackToken)}>
              {armingPackToken ? '正在准备棋子…' : '放置 CC0 棋子'}
            </button>
          </div>
        </div>}
        {(packTokens.length > 0 || items.length > 0) && <label className="sw-field"><span>下一枚战术占地</span>
          <select value={placementMode} disabled={opening || armingPackToken}
            onChange={event => setPlacementMode(event.currentTarget.value)}>
            <option value="cells">1 × 1 格</option>
            {[2, 3, 4].map(value => <option value={value} key={value}>{value} × {value} 格</option>)}
            <option value="physical">用底座或模型尺寸</option>
          </select>
        </label>}
        {loading ? <p className="sw-muted" role="status">正在读取个人棋子库…</p> : items.length === 0
          ? <p className="sw-muted">在棋子工坊中选择「存入个人棋子库」。</p> : <>
            <label className="sw-field"><span>个人棋子库</span><select value={selectedId} disabled={opening || armingPackToken} onChange={event => {
              setSelectedId(event.currentTarget.value)
              setSelection(undefined)
              setError('')
            }}>
              <option value="">选择棋子</option>
              {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            {selectedId && !row && !error && <p role="status" className="sw-muted">正在读取棋子…</p>}
            {row && pose && footprint && preview && <div className="sw-prop-inspector">
              {thumb && <img className="sw-prop-thumbnail" src={thumb} alt="新棋子俯视图" />}
              <div className="sw-token-dimensions">
                <strong>战术占地 {formatSize(preview.width, preview.depth, grid, grid.kind === 'none' ? 'm' : 'cell')}</strong>
                <span>外观范围 {formatSize(pose.sizeMm.width, pose.sizeMm.depth, grid, 'm')}</span>
                <span>模型总高 {pose.sizeMm.height / 1000} 米</span>
                {row.appearance.baseFootprintMm && <span>底座尺寸 {row.appearance.baseFootprintMm / 1000} 米</span>}
              </div>
            </div>}
            {row && row.appearance.poses.length > 1 && <label className="sw-field"><span>落子姿势</span>
              <select value={poseId} disabled={opening || armingPackToken} onChange={event => setPoseId(event.currentTarget.value)}>
                {row.appearance.poses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>}
            <div className="sw-actions">
              <button type="button" className="sw-button" disabled={!footprint || opening || armingPackToken} onClick={() => {
                if (row && pose && footprint) onArm({ name: row.name, assets: row.assets, appearance: { ...row.appearance, poseId }, footprint }, row.id)
              }}>在地图上放置</button>
              {row && onWorkshop && <button type="button" className="sw-button" disabled={opening || armingPackToken} onClick={() => void workshop(row)}>改制副本</button>}
            </div>
          </>}
        {error && <p className="sw-error-banner" role="alert">{error}</p>}
      </section>
    </details>
  </>
}

function FootprintDimensions({ value, disabled, onCommit }: {
  value: TokenFootprintV2; disabled: boolean; onCommit(value: TokenFootprintV2): void
}) {
  const cells = value.mode === 'cells'
  const inputs = cells
    ? [{ label: '占地宽度（格）', axis: 'columns', shown: value.columns }, { label: '占地深度（格）', axis: 'rows', shown: value.rows }] as const
    : [{ label: '占地宽度（米）', axis: 'widthMm', shown: mapLengthFromMm(value.widthMm, 'm') },
      { label: '占地深度（米）', axis: 'depthMm', shown: mapLengthFromMm(value.depthMm, 'm') }] as const
  return <div className="sw-underlay-grid">
    {inputs.map(({ label, axis, shown }) => <label className="sw-field" key={`${axis}-${shown}`}><span>{label}</span>
      <input type="number" defaultValue={shown} disabled={disabled} min={cells ? 1 : 0.001} step={cells ? 1 : 0.001}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} onBlur={event => {
          const input = event.currentTarget
          if (input.value !== '' && input.validity.valid && Number.isFinite(input.valueAsNumber)) {
            try {
              const next = cells ? input.valueAsNumber : mapLengthToMm(input.valueAsNumber, 'm')
              if (Number.isSafeInteger(next) && next > 0) { onCommit({ ...value, [axis]: next }); return }
            } catch { /* Keep the current footprint when the new value exceeds the world range. */ }
          }
          input.value = String(shown)
        }} />
    </label>)}
  </div>
}
