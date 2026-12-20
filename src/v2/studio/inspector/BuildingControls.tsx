import { FlipHorizontal2, FlipVertical2, Plus, RotateCw, Undo2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  BUILDING_ATTACHMENT_KINDS, isRoofAttachment, MAX_ROUND_TOWER_RADIUS_MM,
  MAX_ROUND_TOWER_SEGMENTS, MAX_STOREY_HEIGHT_MM, MAX_WINDOW_SPACING_MM, MIN_ROUND_TOWER_RADIUS_MM,
  MIN_ROUND_TOWER_SEGMENTS, MIN_STOREY_HEIGHT_MM, MIN_WINDOW_SPACING_MM,
  type BuildingAttachmentKind, type BuildingAttachmentOverrideV2, type BuildingAttachmentsV2,
  type BuildingDetailLayout, type BuildingFaceOverrideV2, type BuildingProfileV2, type BuildingV2,
  type FacadeStyleKind, type OpeningStyleKind, type RoomV2, type TacticalGridV2, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'
import { applyBuildingEdit, attachmentLabels, convertedStoreys, newAttachment, setRoomChimney, type BuildingEdit, type BuildingFocus } from '../building-edit.js'
import { notifyToast } from '../feedback.js'
import { BUILTIN_OPENING_PRESETS } from '../pack-asset-metadata.js'
import { LengthField, NumberField } from './LengthField.js'

const facadeNames: Record<FacadeStyleKind, string> = {
  shuttered: '百叶窗', 'half-timber': '木骨架', 'arched-stone': '石拱窗', shopfront: '临街店铺', 'bay-balcony': '挑窗阳台',
}
const ivyNames = { none: '无', light: '自然', lush: '繁茂' } as const
const doors = BUILTIN_OPENING_PRESETS.filter(item => item.kind === 'door')

interface Props {
  room: RoomV2
  building: BuildingV2
  layout: BuildingDetailLayout
  view: WorldViewV2
  grid: TacticalGridV2
  store: WorldStore
  focus: BuildingFocus
  onFocus: (focus: BuildingFocus) => void
  onApply: <T>(fn: () => T) => T | null
  onOpenFloor: (floorId: string, roomId: string) => void
  onExterior: () => void
  onEditMode: () => void
}

function Choices<T extends string>({ name, value, labels, onSelect }: {
  name: string; value: T; labels: Record<T, string>; onSelect: (choice: T) => void
}) {
  return <label className="sw-field"><span>{name}</span>
    <select value={value} onChange={event => onSelect(event.currentTarget.value as T)}>
      {Object.keys(labels).map(key => <option key={key} value={key}>{labels[key as T]}</option>)}
    </select>
  </label>
}

function ColorField({ name, value, onCommit }: { name: string; value: string; onCommit: (color: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const field = input.current!
    const change = () => { if (field.value !== value) onCommit(field.value) }
    field.addEventListener('change', change)
    return () => field.removeEventListener('change', change)
  }, [onCommit, value])
  return <label className="sw-field"><span>{name}</span>
    <input type="color" ref={input} key={value} defaultValue={value} />
  </label>
}

function toggle(label: string, checked: boolean, onChange: (value: boolean) => void) {
  return <label className="sw-check" key={label}><input type="checkbox" checked={checked}
    onChange={event => onChange(event.currentTarget.checked)} />{label}</label>
}

export function BuildingControls({
  view, room, building, layout, grid, store, focus, onFocus, onApply, onOpenFloor, onExterior, onEditMode,
}: Props) {
  const [adding, setAdding] = useState<BuildingAttachmentKind>('flowerbox')
  const { profile, roof, faces, attachments } = layout
  const preferences = profile.attachments ?? {}
  const section = room.storeySection
  const storeys = room.frontage?.storeys ?? building.profile?.storeys ?? 1
  const levels = Array.from({ length: storeys - 1 }, (_, i) => i + 2)
  const doc = store.getSnapshot()
  const buildingConversions = convertedStoreys(doc, building.roomIds)
  const converted = buildingConversions.filter(item => item.storeySection?.sourceRoomId === room.id)
  const minimumStoreys = Math.max(1, ...(room.frontage ? converted : buildingConversions)
    .map(room => room.storeySection!.storeyNumber))
  const face = faces[focus.edgeIndex ?? -1] ?? faces.find(item => item.spans.length) ?? faces[0]
  const detail = attachments.find(item => item.id === focus.attachmentId)
  const local = face?.override
  const stored = profile.attachmentOverrides ?? []
  const autoChimney = stored.find(item => item.id === 'auto:chimney')
  const pieceOverride = stored.find(item => item.id === detail?.id)
  const hasRoof = roof.style !== 'none' && section?.hasRoof !== false
  function commit(action: () => boolean) {
    if (onApply(action)) {
      onExterior()
      return true
    }
    return false
  }
  function edit(change: BuildingEdit) {
    return commit(() => applyBuildingEdit(store, room, building, change))
  }
  function update(patch: Partial<BuildingProfileV2>) {
    return commit(() => store.updateBuildingProfile(building.id, patch))
  }
  function changeAttachments(attachments: BuildingAttachmentsV2) {
    update({ attachments })
  }
  function editFace(patch: BuildingFaceOverrideV2 | null) {
    commit(() => store.setBuildingFaceOverride(building.id, face.edgeIndex, patch, room.id))
  }
  function editPiece(patch: Partial<BuildingAttachmentOverrideV2>) {
    if (detail) edit({ kind: 'attachment', item: { id: detail.id, kind: detail.kind, ...pieceOverride, ...patch } })
  }
  function resetPiece(id: string) {
    if (id === 'auto:chimney' && room.frontage && autoChimney) {
      edit({ kind: 'attachment', item: { id, kind: 'chimney', style: autoChimney.style,
        deleted: false, edgeIndex: undefined, alongRatio: undefined, positionMm: undefined,
        offsetMm: undefined, color: undefined, pinned: undefined } })
      return
    }
    commit(() => store.deleteBuildingAttachmentOverride(building.id, id, room.id))
  }
  function select(next: Partial<BuildingFocus>) {
    onEditMode()
    onFocus({ ...focus, ...next, roomId: room.id })
    if (next.mode !== 'shape') onExterior()
  }
  function addPiece() {
    const item = newAttachment(view, room, building, layout, adding, face.edgeIndex)
    if (!item) {
      notifyToast('这处没有足够的外墙或屋面，请换一个位置。', { tone: 'warning' })
    } else if (edit({ kind: 'attachment', item })) {
      select({ mode: 'attachment', attachmentId: item.id, edgeIndex: item.edgeIndex })
    }
  }

  return <div className="sw-building-controls sw-inspector-stack">
    <div className="sw-inspector-row-between">
      <h3>{room.tower ? '圆塔' : '建筑'}{section?.sourceRoomId && ` · 第 ${section.storeyNumber} 层`}</h3>
      <div className="sw-segmented" role="group" aria-label="图内操控">
        {([['shape', '形体'], ['face', '立面'], ['attachment', '构件']] as const).map(([mode, label]) =>
          <button key={mode} type="button" aria-pressed={focus.mode === mode}
            onClick={() => select({ mode })}>{label}</button>)}
      </div>
    </div>
    {focus.mode === 'shape' && <div className="sw-building-flips">
      <button type="button" className="sw-button" onClick={() => edit({ kind: 'flip', axis: 'x' })}>
        <FlipHorizontal2 size={14} />水平翻转</button>
      <button type="button" className="sw-button" onClick={() => edit({ kind: 'flip', axis: 'y' })}>
        <FlipVertical2 size={14} />垂直翻转</button>
      <button type="button" className="sw-button" aria-label="旋转 90 度" title="旋转 90 度"
        onClick={() => edit({ kind: 'rotate', angleDeg: 90 })}><RotateCw size={14} /></button>
    </div>}
    {room.tower && <div className="sw-inspector-grid-2">
      <LengthField label="圆塔半径" valueMm={room.tower.radiusMm} grid={grid} minMm={MIN_ROUND_TOWER_RADIUS_MM}
        maxMm={MAX_ROUND_TOWER_RADIUS_MM} stepMm={100} onCommit={radiusMm => edit({ kind: 'radius', radiusMm })} />
      <NumberField label="塔身分段" value={room.tower.segments ?? room.polygonMm.length}
        min={MIN_ROUND_TOWER_SEGMENTS} max={MAX_ROUND_TOWER_SEGMENTS} integer
        onCommit={segments => commit(() => store.resizeRoundTower(room.id, { segments }))} />
    </div>}
    {!section?.sourceRoomId && <>
      <div className="sw-inspector-grid-2">
        <label className="sw-field"><span>外观层数</span>
          <select value={storeys} onChange={event => edit({ kind: 'storeys', storeys: Number(event.currentTarget.value) })}>
            {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n} disabled={n < minimumStoreys}>{n} 层</option>)}
          </select>
        </label>
        <LengthField label="单层墙高" grid={grid} valueMm={profile.storeyHeightMm}
          minMm={MIN_STOREY_HEIGHT_MM} maxMm={MAX_STOREY_HEIGHT_MM} stepMm={100}
          disabled={buildingConversions.length > 0}
          onCommit={heightMm => edit({ kind: 'height', heightMm })} />
      </div>
      {levels.length > 0 && <div className="sw-building-storeys" role="group" aria-label="上层室内">
        {levels.map(level => {
          const existing = converted.find(r => r.storeySection?.storeyNumber === level)
          return <button type="button" className="sw-button" key={level} onClick={() => {
            if (existing) return onOpenFloor(existing.floorId, existing.id)
            const added = onApply(() => store.promoteStoreyToInteriorFloor(room.id, level))
            if (added) onOpenFloor(added.floorId, added.roomId)
          }}>{existing ? `进入第 ${level} 层` : `将第 ${level} 层转为可编辑室内`}</button>
        })}
      </div>}
    </>}
    {focus.mode === 'face' && face && <div className="sw-inspector-hint-box sw-inspector-stack">
      <label className="sw-field"><span>单面编辑</span>
        <select value={face.edgeIndex} onChange={event => select({ edgeIndex: Number(event.currentTarget.value) })}>
          {faces.map(item => <option key={item.edgeIndex} value={item.edgeIndex}>
            第 {item.edgeIndex + 1} 面 · {(item.lengthMm / 1000).toFixed(2)} 米{item.spans.length ? '' : ' · 内墙'}{item.override ? ' · 已调整' : ''}
          </option>)}
        </select>
      </label>
      <div className="sw-inspector-grid-2">
        <Choices name="本面立面" labels={facadeNames} value={face.style} onSelect={facadeStyle => editFace({ facadeStyle })} />
        <ColorField name="本面配色" value={local?.tint ?? '#d3b382'} onCommit={tint => editFace({ tint })} />
        <LengthField label="本面窗距" valueMm={local?.windowSpacingMm ?? profile.windowSpacingMm} grid={grid}
          minMm={MIN_WINDOW_SPACING_MM} maxMm={MAX_WINDOW_SPACING_MM} stepMm={100}
          onCommit={windowSpacingMm => editFace({ windowSpacingMm })} />
        <Choices name="本面爬藤" labels={ivyNames} value={local?.ivy ?? preferences.ivy ?? 'none'} onSelect={ivy => editFace({ ivy })} />
        {toggle('本面花箱', local?.flowerboxes ?? preferences.flowerboxes ?? false, flowerboxes => editFace({ flowerboxes }))}
        {toggle('本面雨棚', local?.awning ?? preferences.awning ?? face.style === 'shopfront', awning => editFace({ awning }))}
        {toggle('本面阳台', local?.balcony ?? preferences.balcony ?? face.style === 'bay-balcony', balcony => editFace({ balcony }))}
      </div>
      <button type="button" className="sw-button" disabled={!local} onClick={() => editFace(null)}>
        <Undo2 size={13} />恢复整栋设置</button>
    </div>}
    {focus.mode === 'attachment' && <div className="sw-inspector-hint-box sw-inspector-stack">
      <label className="sw-field"><span>选中构件</span>
        <select value={detail?.id ?? ''} onChange={event => {
          const attachmentId = event.currentTarget.value
          select({ attachmentId, edgeIndex: attachments.find(part => part.id === attachmentId)?.edgeIndex ?? face.edgeIndex })
        }}>
          <option value="">在图中点选或拖动</option>
          {attachments.map((part, index) => <option value={part.id} key={part.id}>
            {index + 1} · {attachmentLabels[part.kind]} · 第 {part.edgeIndex + 1} 面{part.pinned && ' · 已固定'}
          </option>)}
        </select>
      </label>
      {detail && <>
        <div className="sw-inspector-grid-2">
          <ColorField name="构件配色" value={detail.color ?? '#a66242'} onCommit={color => editPiece({ color })} />
          <LengthField label="高度微调" grid={grid} valueMm={detail.offsetMm} minMm={-10000} maxMm={10000}
            stepMm={50} onCommit={offsetMm => editPiece({ offsetMm })} />
        </div>
        <div className="sw-inspector-row">
          {detail.id.startsWith('auto:') && <button type="button" className="sw-button" disabled={!pieceOverride}
            onClick={() => resetPiece(detail.id)}>恢复自动排布</button>}
          <button type="button" className="sw-button sw-button-danger" onClick={() => {
            if (detail.id.startsWith('auto:')) editPiece({ deleted: true })
            else resetPiece(detail.id)
          }}>移除此构件</button>
        </div>
      </>}
      <div className="sw-building-add">
        <label className="sw-field"><span>额外构件</span>
          <select value={adding} onChange={event => setAdding(event.target.value as BuildingAttachmentKind)}>
            {BUILDING_ATTACHMENT_KINDS.filter(kind => (!isRoofAttachment(kind) || hasRoof) && (kind !== 'pennant' || room.tower))
              .map(kind => <option key={kind} value={kind}>{attachmentLabels[kind]}</option>)}
          </select>
        </label>
        <button type="button" className="sw-button" onClick={addPiece}><Plus size={13} />新增</button>
      </div>
      {stored.filter(item => item.deleted).map(item => <button type="button" className="sw-button" key={item.id}
        onClick={() => resetPiece(item.id)}>恢复{attachmentLabels[item.kind]}{item.edgeIndex != null && ` · 第 ${item.edgeIndex + 1} 面`}</button>)}
    </div>}
    <div className="sw-inspector-grid-2">
      <Choices name="立面风格" labels={facadeNames} value={profile.facadeStyle} onSelect={facadeStyle => update({ facadeStyle })} />
      <LengthField label="开窗间距" grid={grid} valueMm={profile.windowSpacingMm}
        minMm={MIN_WINDOW_SPACING_MM} maxMm={MAX_WINDOW_SPACING_MM} stepMm={100} onCommit={windowSpacingMm => update({ windowSpacingMm })} />
      <Choices name="外墙爬藤" value={preferences.ivy ?? 'none'} labels={ivyNames} onSelect={ivy => changeAttachments({ ivy })} />
      <label className="sw-field"><span>自动门样式</span>
        <select value={room.autoDoorIntent?.style ?? 'single'} onChange={event => {
          const style = event.currentTarget.value as OpeningStyleKind
          onApply(() => store.updateDerivedStyleIntent({ kind: 'room', id: room.id }, 'door', { style, assetRef: null }))
        }}>{doors.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
      </label>
      {hasRoof && <>
        <Choices name="老虎窗" value={preferences.dormers ?? 'none'} labels={{ none: '无', auto: '疏排', dense: '密排' }}
          onSelect={dormers => changeAttachments({ dormers })} />
        <Choices name="烟囱材质"
          value={autoChimney?.style === 'brick' || autoChimney?.style === 'industrial' || autoChimney?.style === 'stone'
            ? autoChimney.style : preferences.chimneyStyle ?? 'stone'}
          labels={{ stone: '石砌', brick: '红砖', industrial: '金属' }}
          onSelect={style => commit(() => setRoomChimney(store, room, building, { style }))} />
      </>}
      {hasRoof && toggle('烟囱', room.frontage?.roof.hasChimney ?? preferences.chimney ?? roof.hasChimney ?? false,
        enabled => commit(() => setRoomChimney(store, room, building, { enabled })))}
      {hasRoof && room.frontage && room.frontage.roof.hasChimney === undefined && preferences.chimney === undefined
        && <button type="button" className="sw-button" onClick={() => commit(() => setRoomChimney(store, room, building, { enabled: false }))}>
          关闭默认烟囱
        </button>}
      {toggle('窗台花箱', !!preferences.flowerboxes, flowerboxes => changeAttachments({ flowerboxes }))}
      {toggle('门灯', !!preferences.doorLantern, doorLantern => changeAttachments({ doorLantern }))}
      {toggle('雨棚', preferences.awning ?? profile.facadeStyle === 'shopfront', awning => changeAttachments({ awning }))}
      {toggle('阳台', preferences.balcony ?? profile.facadeStyle === 'bay-balcony', balcony => changeAttachments({ balcony }))}
      {room.tower && hasRoof && toggle('塔顶旗帜', !!preferences.towerPennant, towerPennant => changeAttachments({ towerPennant }))}
      {preferences.flowerboxes && <Choices name="花箱配色" value={preferences.flowerTone ?? 'warm'}
        labels={{ warm: '暖橘', wild: '野花', ivory: '象牙白', herbs: '香草' }} onSelect={flowerTone => changeAttachments({ flowerTone })} />}
      {roof.style === 'saltbox' && <Choices name="偏脊方向" value={profile.saltboxSide === 1 ? 'right' : 'left'}
        labels={{ left: '向左', right: '向右' }} onSelect={side => update({ saltboxSide: side === 'left' ? -1 : 1 })} />}
    </div>
  </div>
}
