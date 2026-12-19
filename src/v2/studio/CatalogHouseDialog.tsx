import { Dice5, RotateCw, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  expandedBoundsMm, isLayerLocked, wallLengthMm, type PointMm, type Visibility,
  type WorldDocumentV2, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'
import { buildCatalogHouse, canPlaceCatalogHouse, HOUSE_CATALOG_SIZE, type HouseCatalogPlacement } from '@sceneweave/generators'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'
import { MapPreview } from './MapPreview.js'
import { drawStreetPreview } from './scenery-preview.js'
import { bindingKey, keyLabel } from './use-map-navigation.js'
import { houseId } from './catalog-preferences.js'

interface Props {
  engine?: SceneweaveThreeEngine
  store: WorldStore
  doc: WorldDocumentV2
  view: WorldViewV2
  initialCenter: PointMm
  number: string
  rotateKey: string
  setNumber: (value: string) => void
  favorites: string[]
  onFavorites: (values: string[]) => void
  layerId?: string
  defaultVisibility: Visibility
  snap: (point: PointMm) => PointMm
  onClose: () => void
  onPlaced: (houses: boolean, expanded: boolean, roomId?: string) => void
}

const directions = ['北', '东', '南', '西']
const roofNames = { gable: '双坡顶', hip: '四坡顶', flat: '平顶', none: '无顶' }
const last = HOUSE_CATALOG_SIZE.toLocaleString('en-US')

export default function CatalogHouseDialog({ engine, store, doc, view, initialCenter, number, rotateKey, setNumber, favorites, onFavorites, layerId, defaultVisibility, snap, onClose, onPlaced }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = houseId(number)
  const favorite = !!id && favorites.includes(id)
  const [originMm, setOrigin] = useState(() => snap(initialCenter))
  const [rotation, rotate] = useState<NonNullable<HouseCatalogPlacement['quarterTurns']>>(0)
  function turn(reverse: boolean) {
    rotate(((rotation + (reverse ? 3 : 1)) % 4) as typeof rotation)
    setFailure('')
  }
  const [visibility, setVisibility] = useState(defaultVisibility)
  const [failure, setFailure] = useState('')
  const index = Number(id) - 1
  const floorId = view.floor.id

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  const plan = useMemo(() => {
    if (!Number.isSafeInteger(index) || index < 0 || index >= HOUSE_CATALOG_SIZE) return null
    try {
      const stamp = buildCatalogHouse(index, { floorId, originMm, quarterTurns: rotation, layerId, visibility })
      const [a, b, c] = stamp.room.polygonMm
      return {
        house: { ...stamp, key: 'catalog' }, possible: canPlaceCatalogHouse(doc, stamp),
        boundsMm: expandedBoundsMm(view.boundsMm, stamp.room.polygonMm),
        width: wallLengthMm({ startMm: a, endMm: b }) / 1000, depth: wallLengthMm({ startMm: b, endMm: c }) / 1000,
      }
    } catch {
      return null
    }
  }, [index, floorId, originMm, rotation, layerId, visibility, doc, view.boundsMm])
  useEffect(() => {
    if (plan) return engine?.prepareBuildingMaterials([plan.house])
  }, [engine, plan])
  const expands = !!plan && plan.boundsMm !== view.boundsMm
  const error = isLayerLocked(doc, layerId) ? '当前图层已锁定。'
    : !plan ? '请输入 1 到 ' + last + ' 之间的整数，并在图内选择房屋中心。'
      : !plan.possible ? '房屋或门前通道有遮挡，请在空地上重新选点。' : failure

  function place() {
    if (!plan?.possible || view.audience !== 'gm') return
    if (doc !== store.getSnapshot()) { setFailure('地图已改变，请重新预览。'); return }
    const [id] = store.addBuildingsBatch([plan.house])
    if (!id) { setFailure('无法放置，请检查图层和周围建筑。'); return }
    onPlaced(true, expands, store.getSnapshot().buildings.find(building => building.id === id)?.roomIds[0])
  }

  return <dialog ref={dialog} className="sw-modal-backdrop sw-scenery" aria-labelledby="sw-catalog-title"
    onKeyDown={event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing || event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) ||
        bindingKey(event.nativeEvent) !== rotateKey) return
      event.preventDefault()
      if (!event.repeat) turn(event.shiftKey)
    }}
    onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="sw-modal">
      <header className="sw-modal-header">
        <h2 id="sw-catalog-title">编号建房</h2>
        <button className="sw-icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="sw-modal-body sw-scenery-body">
        <div className="sw-scenery-settings">
          <div><label htmlFor="sw-house-index">房型编号</label><div className="sw-generator-seed">
            <input id="sw-house-index" type="number" step="1" min="1" max={HOUSE_CATALOG_SIZE} value={number}
              onChange={event => { setNumber(event.target.value); setFailure('') }} />
            <button className="sw-icon-button" type="button" aria-label="随机房型" title="随机房型"
              onClick={() => { setNumber(String(1 + Math.floor(Math.random() * HOUSE_CATALOG_SIZE))); setFailure('') }}><Dice5 size={18} /></button>
          </div></div>
          <button type="button" className="sw-button" aria-pressed={favorite} disabled={!plan}
            onClick={() => { if (id) onFavorites(favorite ? favorites.filter(value => value !== id) : [id, ...favorites]) }}>
            {favorite ? '取消收藏房型' : '收藏房型'}</button>
          <label>可见性<select value={visibility} onChange={event => { setVisibility(event.target.value as Visibility); setFailure('') }}>
            <option value="public">公开</option><option value="gm">仅主持人</option>
          </select></label>
          <div>入口朝{directions[rotation]}
            <button className="sw-button" type="button" title={`${keyLabel(rotateKey)} 旋转，按住 Shift 反向`} onClick={event => turn(event.shiftKey)}>
              <RotateCw size={15} aria-hidden="true" />旋转 90°</button>
          </div>
        </div>
        <MapPreview label="编号建房预览" view={expands ? { ...view, boundsMm: plan.boundsMm } : view} fit={view.boundsMm}
          overlay={context => { if (plan) drawStreetPreview(context, [plan.house], plan.house, [], true) }}
          onGesture={(_, point, phase) => {
            if (phase === 'move') return
            setOrigin(snap(point))
            setFailure('')
          }} />
        {plan && <div className="sw-scenery-house"><span>面宽 {plan.width} 米 · 进深 {plan.depth} 米 · {roofNames[plan.house.roof.style]}
          {' · '}{plan.house.openings.filter(opening => opening.kind === 'window').length} 扇窗</span>
          <button type="button" className="sw-button" onClick={() => { setNumber(String((index + 1) % HOUSE_CATALOG_SIZE + 1)); setFailure('') }}>下一栋</button>
        </div>}
        <p className="sw-scenery-help">点击空地设置中心，滚轮可放大。金色是门，浅蓝是窗。共有 {last} 种构件组合，相同编号可复现同一房型。</p>
        {error && <div className="sw-error-banner" role="alert">{error}</div>}
        <div className="sw-modal-actions">
          <span role="status">{expands ? '将自动扩图 · ' : ''}放置后可单独编辑墙和门窗</span>
          <button className="sw-button" type="button" onClick={onClose}>取消</button>
          <button className="sw-button sw-button-primary" type="button" disabled={!plan?.possible || !!error} onClick={place}>放置这栋</button>
        </div>
      </div>
    </div>
  </dialog>
}
