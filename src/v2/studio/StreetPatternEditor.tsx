import { useMemo, useState } from 'react'
import { filterWorldForAudience, type BoundsMm, type DistrictEdit, type PathV2, type WorldDocumentV2 } from '@sceneweave/core'
import { districtBounds } from '@sceneweave/generators'
import { visibleLayerView2D } from '@sceneweave/render-canvas2d'
import type { StreetPatternRecord } from '@sceneweave/storage'
import { clampPoint, MapPreview, rectangleBetween } from './MapPreview.js'
import { captureStreet, configureStreet, sceneryRule, streetRecord, type StreetSettings } from './street-capture.js'

interface Props {
  doc: WorldDocumentV2
  floorId: string
  initial: BoundsMm
  roads: PathV2[]
  roadId: string
  onBack: () => void
  onSave: (record: StreetPatternRecord, source: NonNullable<DistrictEdit['sourceStreet']>) => Promise<void>
}

type HouseOptions = StreetSettings['houses'][string]

export default function StreetPatternEditor({ doc, floorId, initial, roads, roadId, onBack, onSave }: Props) {
  const [id] = useState(() => crypto.randomUUID())
  const [name, setName] = useState('我的街道')
  const [road, setRoad] = useState(roadId || roads.at(-1)?.id || '')
  const [spacing, setSpacing] = useState('12')
  const [houses, setHouses] = useState<StreetSettings['houses']>({})
  const [scenery, setScenery] = useState<StreetSettings['scenery']>({})
  const [bounds, setBounds] = useState(initial)
  const [drag, setDrag] = useState<BoundsMm>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const view = useMemo(() => visibleLayerView2D(filterWorldForAudience(doc, 'player', floorId)), [doc, floorId])
  const result = useMemo(() => {
    try { return { capture: captureStreet(doc, road, bounds, id) } }
    catch (e) { return { error: e instanceof Error ? e.message : '无法读取街段。' } }
  }, [doc, road, bounds, id])
  const { capture } = result
  const prepared = capture && configureStreet(capture,
    { houses, scenery, name, lampSpacingMm: Math.round(Number(spacing) * 1000) })
  const change = (id: string, patch: HouseOptions) => setHouses(all => ({ ...all, [id]: { ...all[id], ...patch } }))
  async function save() {
    if (!prepared || saving) return
    setSaving(true)
    setError('')
    try { await onSave(streetRecord(prepared.pattern, doc), prepared.source) }
    catch (e) {
      setSaving(false)
      setError(e instanceof Error ? e.message : '样板保存失败。')
    }
  }
  return <>
    <section className="sw-street-options">
      <label>样板名称<input value={name} maxLength={64} onChange={e => setName(e.currentTarget.value)} /></label>
      <label>取样道路<select value={road} onChange={e => setRoad(e.currentTarget.value)}>
        {!roads.length && <option value="">暂无公开道路</option>}
        {roads.map((r, i) => <option value={r.id} key={r.id}>道路 {i + 1} · 宽 {r.widthMm / 1000} 米</option>)}
      </select></label>
      <label>路灯间距（米）<input type="number" min="0" max="200" step=".5" value={spacing}
        onChange={e => setSpacing(e.currentTarget.value)} /></label>
      <p className="sw-muted">路灯间距设为 0 可关闭。遇到障碍会换边或跳过。</p>
      {capture && <div className="sw-street-rules" aria-label="样板规则">
        {capture.pattern.houses.map((h, i) => {
          const id = capture.source.roomIds[i]
          const rule = houses[id]?.rule ?? h.rule
          const label = (i + 1) + ' · ' + h.name
          return <div key={id} className="sw-street-row">
            <label><span title={label}>{label}</span>
              <select aria-label={label + ' 建筑规则'} value={rule} onChange={e => change(id, { rule: e.currentTarget.value as HouseOptions['rule'] })}>
                <option value="repeat">重复住宅</option>
                <option value="unique">只出现一次</option>
                <option value="skip">仅留原图</option>
              </select>
            </label>
            {rule !== 'skip' && <div className="sw-street-details">
              <label>庭院（米）<input type="number" aria-label={label + ' 庭院纵深（米）'} min="0" max="20" step=".5"
                value={(houses[id]?.yardDepthMm ?? h.yardDepthMm) / 1000}
                onChange={e => change(id, { yardDepthMm: Math.round(Number(e.currentTarget.value) * 1000) })} /></label>
              {rule === 'repeat' && <label className="sw-check"><input type="checkbox" checked={houses[id]?.vary ?? h.vary}
                onChange={e => change(id, { vary: e.currentTarget.checked })} />外观变化</label>}
            </div>}
          </div>
        })}
        {capture.pattern.scenery.map((item, i) => {
          const id = capture.source.propIds[i]
          const label = (capture.pattern.houses.length + i + 1) + ' · ' + item.prop.name
          return <div key={id} className="sw-street-row"><label><span title={label}>{label}</span>
            <select aria-label={label + ' 物件规则'} value={scenery[id] ?? sceneryRule(item)}
              onChange={e => setScenery({ ...scenery, [id]: e.currentTarget.value as StreetSettings['scenery'][string] })}>
              <option value="repeat">原位重复</option>
              <option value="scatter">随机避让</option>
              <option value="unique">只出现一次</option>
              <option value="skip">仅留原图</option>
            </select>
          </label></div>
        })}
      </div>}
      {result.error && <p role="alert" className="sw-error-banner">{result.error}</p>}
    </section>
    <section className="sw-street-preview">
      <div className="sw-district-count">
        <span>在预览中拖框选取一段直路和两侧房屋</span>
        <button className="sw-button" type="button" onClick={() => setBounds(initial)}>选取整块</button>
      </div>
      <MapPreview label="框选街道" view={view} fit={initial} outline={drag ?? bounds} shaded gridVisible={false}
        onGesture={(a, b, phase) => {
          const box = rectangleBetween(clampPoint(a, initial), clampPoint(b, initial))
          if (phase === 'end') {
            if (box.width > 100 && box.height > 100) setBounds(box)
            setDrag(undefined)
            setError('')
          } else setDrag(box)
        }}
        overlay={({ ctx, worldToScreen }) => {
          if (!capture) return
          const { roomIds, propIds } = capture.source
          const rooms = new Map(view.rooms.map(r => [r.id, r]))
          const props = new Map(view.props.map(p => [p.id, p]))
          ctx.save()
          ctx.font = 'bold 12px system-ui'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          for (const [i, id] of [...roomIds, ...propIds].entries()) {
            const room = rooms.get(id)
            const box = room && districtBounds(room.polygonMm)
            const p = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : props.get(id)?.positionMm
            if (!p) continue
            const point = worldToScreen(p)
            ctx.fillStyle = prepared?.source.roomIds.includes(id) || prepared?.source.propIds.includes(id) ? '#6d3e23' : '#495453'
            ctx.beginPath()
            ctx.arc(point.x, point.y, 11, 0, 2 * Math.PI)
            ctx.fill()
            ctx.fillStyle = '#fff5d7'
            ctx.fillText(String(i + 1), point.x, point.y)
          }
          ctx.restore()
        }} />
      {prepared && <div className="sw-district-count" role="status">
        {prepared.pattern.lengthMm / 1000} 米 · {prepared.pattern.houses.length} 栋建筑 · {prepared.pattern.scenery.length} 件户外物件
        {!!capture?.skipped && <span>跳过 {capture.skipped} 栋</span>}
      </div>}
      <p className="sw-muted">只采集公开的独栋房屋、门窗、家具和物件。地标只建一次，后续街段的空位可补同侧住宅。跨图入口留在原图。</p>
    </section>
    {error && <p className="sw-error-banner" role="alert">{error}</p>}
    <div className="sw-modal-actions">
      <button type="button" className="sw-button" disabled={saving} onClick={onBack}>返回地区</button>
      <button type="button" className="sw-button sw-button-primary" disabled={saving || !prepared?.pattern.houses.length || !name.trim()}
        onClick={() => void save()}>保存到样板库</button>
    </div>
  </>
}
