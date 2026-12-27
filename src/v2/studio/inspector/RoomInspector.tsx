import { BookmarkPlus, ChevronDown, Shuffle, Sparkles, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import type {
  AssetUsageRole,
  BuildingV2,
  FrontageV2,
  Id,
  MaterialCategory,
  RoofMaterialKind,
  RoofSpecV2,
  RoofStyle,
  RoomFusionModeV2,
  RoomV2,
  SurfaceAssetRefV2,
  TacticalGridV2,
  TownRoofTone,
  UserLayerV2,
  Visibility,
  WallStyleKind,
} from '@sceneweave/core'
import { ROOM_FURNISH_PURPOSES, type RoomFurnishPurpose } from '@sceneweave/generators'
import type { UnifiedAssetEntry } from '../asset-catalog-types.js'
import { creationThemeChoices } from '../pack-registry.js'
import { terraceNames, townTones } from '../scenery-preview.js'
import { defaultPitchDeg, roofStyles as ROOF_STYLE_LABELS, townRoofStyles as TOWN_ROOF_STYLE_LABELS } from '../roof-options.js'
import { AssetPickerField } from './AssetPickerField.js'
import { LengthField, NumberField } from './LengthField.js'

const FLOOR_MATERIALS: Readonly<Partial<Record<MaterialCategory, string>>> = {
  'wood-floor': '木地板',
  'stone-floor': '石地板',
  'basalt-floor': '玄武岩',
  'dirt-floor': '夯土地面',
}

const WALL_STYLE_LABELS: Readonly<Record<WallStyleKind, string>> = {
  'tavern-masonry': '酒馆砌石',
  'timber-cabin': '木屋原木',
  'ruins-stone': '遗迹石墙',
  'plaster-timber': '灰泥木架',
  'dungeon-stone': '地城深石',
  'cavern-rock': '天然岩壁',
}

const TOWN_WALL_LABELS: Readonly<Record<WallStyleKind, string>> = {
  'plaster-timber': '半木构抹灰',
  'tavern-masonry': '石砌墙裙',
  'ruins-stone': '风化石砌',
  'timber-cabin': '原木叠墙',
  'dungeon-stone': '地城深石',
  'cavern-rock': '天然岩壁',
}

const ROOF_MATERIAL_LABELS: Readonly<Record<RoofMaterialKind, string>> = {
  terracotta: '红陶瓦',
  slate: '青石板',
  'wood-shingle': '木瓦',
  thatch: '茅草',
  stone: '石板',
}

const RIDGE_AXIS_LABELS: Readonly<Record<RoofSpecV2['ridgeAxis'], string>> = {
  auto: '自动',
  x: '东西',
  y: '南北',
}

const TERRACE_LABELS: Record<'auto' | NonNullable<FrontageV2['terrace']>, string> = {
  auto: '自动搭配',
  ...terraceNames,
}

function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffff) >>> 0
}

function resolveSurfaceSelectionId(
  ref: SurfaceAssetRefV2 | null | undefined,
  entries: readonly UnifiedAssetEntry[],
): string | null {
  if (!ref) return null
  if (ref.source === 'pack') {
    return entries.find(item =>
      item.surfaceAssetRef?.source === 'pack'
      && item.surfaceAssetRef.packId === ref.packId
      && item.surfaceAssetRef.surfaceKey === ref.surfaceKey,
    )?.id ?? null
  }
  return entries.find(item =>
    item.personalItemId === ref.assetId
    || (item.surfaceAssetRef?.source === 'embedded' && item.surfaceAssetRef.assetId === ref.assetId),
  )?.id ?? null
}

interface RoomFurnishingProps {
  purpose: RoomFurnishPurpose
  onPurpose: (purpose: RoomFurnishPurpose) => void
  onApply: () => void
  disabled: boolean
}

export function RoomFurnishing({ purpose, onPurpose, onApply, disabled }: RoomFurnishingProps) {
  return <div className="sw-room-furnishing" role="group" aria-label="一键陈设">
    <select aria-label="陈设用途" value={purpose} disabled={disabled}
      onChange={event => onPurpose(event.currentTarget.value as RoomFurnishPurpose)}>
      {ROOM_FURNISH_PURPOSES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
    </select>
    <button type="button" className="sw-button" onClick={onApply} disabled={disabled}>
      <Sparkles size={14} aria-hidden="true" />一键陈设
    </button>
  </div>
}

export interface RoomInspectorProps {
  room: RoomV2
  building?: BuildingV2
  buildingControls?: ReactNode
  isTownFrontage?: boolean
  rowUnits?: readonly RoomV2[]
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  catalogEntries: readonly UnifiedAssetEntry[]
  locked?: boolean
  lockedReason?: string
  buildingLocked?: boolean
  deleteDisabled?: boolean
  relationsEnabled?: boolean
  fusionClusterRoomIds?: readonly Id[]
  connectionsSlot?: ReactNode
  waterfrontSlot?: ReactNode
  districtSlot?: ReactNode
  onUpdateRoom: (patch: Partial<RoomV2>) => void
  onSetFusionMode?: (mode: RoomFusionModeV2) => void
  onToggleAutoDoor?: (enabled: boolean) => void
  onToggleWaterfront?: (enabled: boolean) => void
  onUnpinAutoDoor?: () => void
  onBakeFusion?: (roomIds: readonly Id[]) => void
  onSelectFloorSurface?: (entry: UnifiedAssetEntry, ref: SurfaceAssetRefV2) => void
  onUpdateBuilding?: (patch: Partial<BuildingV2>) => void
  onSelectRoofSurface?: (entry: UnifiedAssetEntry, ref: SurfaceAssetRefV2) => void
  onSelectRowUnit?: (roomId: string) => void
  furnishing?: RoomFurnishingProps
  onFurnish?: () => void
  onSaveTemplate?: () => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onDelete: () => void
}

export function RoomInspector({
  room,
  building,
  buildingControls,
  isTownFrontage = false,
  rowUnits,
  grid,
  layers,
  catalogEntries,
  locked,
  lockedReason,
  buildingLocked,
  deleteDisabled,
  relationsEnabled,
  fusionClusterRoomIds,
  connectionsSlot,
  waterfrontSlot,
  districtSlot,
  onUpdateRoom,
  onSetFusionMode,
  onToggleAutoDoor,
  onToggleWaterfront,
  onUnpinAutoDoor,
  onBakeFusion,
  onSelectFloorSurface,
  onUpdateBuilding,
  onSelectRoofSurface,
  onSelectRowUnit,
  furnishing,
  onFurnish,
  onSaveTemplate,
  onOpenImport,
  onRequestThumb,
  onDelete,
}: RoomInspectorProps) {
  const floorSurfaceId = useMemo(
    () => resolveSurfaceSelectionId(room.surfaceAssetRef, catalogEntries),
    [room.surfaceAssetRef, catalogEntries],
  )
  const activeRoof = room.frontage?.roof ?? building?.roof
  const roofSurfaceId = useMemo(
    () => resolveSurfaceSelectionId(activeRoof?.surfaceAssetRef, catalogEntries),
    [activeRoof?.surfaceAssetRef, catalogEntries],
  )

  function updateFrontage(patch: Partial<FrontageV2>) {
    if (!room.frontage) return
    onUpdateRoom({ frontage: { ...room.frontage, ...patch } })
  }

  function updateRoof(patch: Partial<RoofSpecV2>) {
    if (room.frontage) {
      updateFrontage({ roof: { ...room.frontage.roof, ...patch } })
    } else if (building && onUpdateBuilding) {
      onUpdateBuilding({ roof: { ...building.roof, ...patch } })
    }
  }

  const facadeSeed = room.frontage ? room.frontage.facadeSeed : building?.facade?.seed

  return (
    <section className="sw-panel-section" aria-label="所选房间">
      <h3>所选房间</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <label className="sw-field">
          <span>房间名称</span>
          <input
            key={`${room.id}-${room.name}`}
            type="text"
            maxLength={120}
            defaultValue={room.name}
            placeholder="未命名房间"
            onBlur={event => {
              const name = event.currentTarget.value.trim()
              if (name && name !== room.name) onUpdateRoom({ name })
              else event.currentTarget.value = room.name
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Escape') event.currentTarget.value = room.name
              if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
            }}
          />
        </label>

        <label className="sw-field">
          <span>本房间可见性</span>
          <select
            value={room.visibility}
            onChange={event => onUpdateRoom({ visibility: event.currentTarget.value as Visibility })}
          >
            <option value="public">公开</option>
            <option value="gm">秘密房间</option>
          </select>
        </label>

        {buildingControls && <fieldset className="sw-locked-fields" disabled={locked || buildingLocked}>
          {buildingControls}
        </fieldset>}
        {connectionsSlot}

        {furnishing && <RoomFurnishing {...furnishing} />}
        {onFurnish && (
          <button type="button" className="sw-button" onClick={onFurnish} style={{ justifySelf: 'start' }}>
            <Sparkles size={14} aria-hidden="true" /> 布置家具
          </button>
        )}

        <label className="sw-field">
          <span>地板基础材质</span>
          <select
            value={room.floorMaterial}
            onChange={event => onUpdateRoom({ floorMaterial: event.currentTarget.value as MaterialCategory })}
          >
            {!Object.hasOwn(FLOOR_MATERIALS, room.floorMaterial) && (
              <option value={room.floorMaterial}>{room.floorMaterial}</option>
            )}
            {(Object.entries(FLOOR_MATERIALS) as [MaterialCategory, string][]).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </label>

        <AssetPickerField
          label="地板材质贴图"
          role="surface"
          surfaceTarget="floor"
          entries={catalogEntries}
          selectedId={floorSurfaceId}
          disabled={locked}
          onRequestThumb={onRequestThumb}
          onOpenImport={onOpenImport}
          onClear={() => onUpdateRoom({ surfaceAssetRef: null })}
          onSelect={entry => {
            const ref: SurfaceAssetRefV2 = entry.surfaceAssetRef
              ?? { source: 'embedded', assetId: entry.personalItemId ?? entry.id, tileSizeMm: entry.tileSizeMm ?? 2400 }
            if (onSelectFloorSurface) onSelectFloorSurface(entry, ref)
            else onUpdateRoom({ surfaceAssetRef: ref })
          }}
        />

        {room.surfaceAssetRef && (
          <LengthField
            label="地板平铺尺寸"
            valueMm={room.surfaceAssetRef.tileSizeMm ?? 2400}
            minMm={200}
            maxMm={20000}
            stepMm={200}
            grid={grid}
            disabled={locked}
            onCommit={tileSizeMm => onUpdateRoom({
              surfaceAssetRef: room.surfaceAssetRef ? { ...room.surfaceAssetRef, tileSizeMm } : null,
            })}
          />
        )}

        <label className="sw-field">
          <span>主题风格覆盖</span>
          <select
            value={room.packId ?? ''}
            onChange={event => onUpdateRoom({ packId: event.currentTarget.value || undefined })}
          >
            <option value="">跟随地图主题</option>
            {Object.entries(creationThemeChoices(room.packId)).map(([id, text]) => (
              <option key={id} value={id}>{text}</option>
            ))}
          </select>
        </label>

        {districtSlot}
        {waterfrontSlot}

        {relationsEnabled && (
          <div className="sw-inspector-hint-box">
            <strong>空间融合与联动</strong>
            <div className="sw-inspector-stack">
              <label className="sw-field">
                <span>融合模式</span>
                <select
                  aria-label="融合模式"
                  value={room.fusionMode ?? 'open-merge'}
                  onChange={event => onSetFusionMode?.(event.currentTarget.value as RoomFusionModeV2)}
                >
                  <option value="open-merge">自动打通空间</option>
                  <option value="party-door">保留隔墙自动开门</option>
                  <option value="exterior-only">仅外观融合</option>
                </select>
              </label>
              <label className="sw-check">
                <input
                  type="checkbox"
                  checked={room.autoDoor !== false}
                  onChange={event => onToggleAutoDoor?.(event.currentTarget.checked)}
                />
                <span>贴近道路自动开门</span>
              </label>
              {onToggleWaterfront && !room.bakedWaterGroup && <label className="sw-check">
                <input type="checkbox" checked={room.autoWaterfront !== false}
                  onChange={event => onToggleWaterfront(event.currentTarget.checked)} />
                <span>临水自动搭建桩基与挑台</span>
              </label>}
              {room.pinnedAutoDoor && onUnpinAutoDoor && (
                <button type="button" className="sw-button" onClick={onUnpinAutoDoor} style={{ justifySelf: 'start' }}>
                  恢复自动朝路开门（保留已选门样式）
                </button>
              )}
              {fusionClusterRoomIds && fusionClusterRoomIds.length >= 2 && onBakeFusion && (
                <button type="button" className="sw-button" onClick={() => onBakeFusion(fusionClusterRoomIds)} style={{ justifySelf: 'start' }}>
                  固化合并为单个房间
                </button>
              )}
            </div>
          </div>
        )}

        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={room.layerId ?? ''}
            onChange={event => onUpdateRoom({ layerId: event.currentTarget.value || undefined })}
          >
            <option value="">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
            ))}
          </select>
        </label>

        <div className="sw-inspector-actions">
          {onSaveTemplate && (
            <button type="button" className="sw-button" onClick={onSaveTemplate}>
              <BookmarkPlus size={14} aria-hidden="true" /> 将此房间存为模板
            </button>
          )}
          <button type="button" className="sw-button sw-button-danger" disabled={deleteDisabled} onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除房间
          </button>
        </div>

        {(building || room.frontage) && activeRoof && (
          <section className="sw-panel-section">
            <h3>{room.frontage ? '本户外观' : '屋顶与墙面'}</h3>
            <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
              <fieldset className="sw-locked-fields" disabled={locked || buildingLocked}>
                {building && onUpdateBuilding && (
                  <>
                    <label className="sw-field">
                      <span>建筑名称</span>
                      <input
                        key={`${building.id}-${building.name}`}
                        type="text"
                        maxLength={120}
                        defaultValue={building.name}
                        onBlur={event => {
                          const name = event.currentTarget.value.trim()
                          if (name && name !== building.name) onUpdateBuilding({ name })
                          else event.currentTarget.value = building.name
                        }}
                      />
                    </label>
                    <div className="sw-inspector-grid-2">
                      <label className="sw-field">
                        <span>建筑可见性</span>
                        <select
                          value={building.visibility}
                          onChange={event => onUpdateBuilding({ visibility: event.currentTarget.value as Visibility })}
                        >
                          <option value="public">公开</option>
                          <option value="gm">仅主持人可见</option>
                        </select>
                      </label>
                      <label className="sw-field">
                        <span>建筑主题</span>
                        <select
                          value={building.packId ?? ''}
                          onChange={event => onUpdateBuilding({ packId: event.currentTarget.value || undefined })}
                        >
                          <option value="">跟随地图主题</option>
                          {Object.entries(creationThemeChoices(building.packId)).map(([id, text]) => (
                            <option key={id} value={id}>{text}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </>
                )}

                {rowUnits && rowUnits.length > 1 && onSelectRowUnit && (
                  <label className="sw-field">
                    <span>同排住户</span>
                    <select value={room.id} onChange={event => onSelectRowUnit(event.currentTarget.value)}>
                      {rowUnits.map(unit => (
                        <option key={unit.id} value={unit.id}>{unit.name}</option>
                      ))}
                    </select>
                  </label>
                )}

                {room.frontage && (
                  <>
                    {!buildingControls && <label className="sw-field">
                      <span>外观层数</span>
                      <select
                        value={room.frontage.storeys}
                        onChange={event => updateFrontage({ storeys: Number(event.currentTarget.value) as FrontageV2['storeys'] })}
                      >
                        {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} 层</option>)}
                      </select>
                    </label>}
                    <label className="sw-field">
                      <span>本户墙面</span>
                      <select
                        value={room.frontage.wallStyle}
                        onChange={event => updateFrontage({ wallStyle: event.currentTarget.value as WallStyleKind })}
                      >
                        {(Object.entries(isTownFrontage ? TOWN_WALL_LABELS : WALL_STYLE_LABELS) as [WallStyleKind, string][]).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}

                {!room.frontage && building && onUpdateBuilding && (
                  <label className="sw-field">
                    <span>外墙样式</span>
                    <select
                      value={building.wallStyle}
                      onChange={event => onUpdateBuilding({ wallStyle: event.currentTarget.value as WallStyleKind })}
                    >
                      {(Object.entries(WALL_STYLE_LABELS) as [WallStyleKind, string][]).map(([k, v]) => (
                        <option key={k} value={k}>{v}</option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="sw-field">
                  <span>{room.frontage ? '本户屋顶' : '屋顶样式'}</span>
                  <select
                    value={activeRoof.style}
                    onChange={event => {
                      const style = event.currentTarget.value as RoofStyle
                      updateRoof({
                        style,
                        pitchDeg: defaultPitchDeg(style),
                      })
                    }}
                  >
                    {(Object.entries(room.frontage ? TOWN_ROOF_STYLE_LABELS : ROOF_STYLE_LABELS) as [RoofStyle, string][]).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </label>

                {room.frontage && isTownFrontage && (activeRoof.style === 'flat' || activeRoof.style === 'terrace') && (
                  <label className="sw-field">
                    <span>天台布置</span>
                    <select
                      value={room.frontage.terrace ?? 'auto'}
                      onChange={event => {
                        const val = event.currentTarget.value
                        updateFrontage({ terrace: val === 'auto' ? undefined : val as FrontageV2['terrace'] })
                      }}
                    >
                      {Object.entries(TERRACE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                )}

                {defaultPitchDeg(activeRoof.style) > 0 && (
                  <>
                    {room.frontage && isTownFrontage ? (
                      <div className="sw-length-field">
                        <span>瓦色 · {townTones[room.frontage.roofTone][0]}</span>
                        <div className="sw-frontage-tones" role="group" aria-label="本户瓦色">
                          {(Object.keys(townTones) as TownRoofTone[]).map(tone => {
                            const [label, color] = townTones[tone]
                            return (
                              <button
                                key={tone}
                                type="button"
                                aria-label={label}
                                title={label}
                                aria-pressed={tone === room.frontage?.roofTone}
                                onClick={() => {
                                  if (!room.frontage || tone === room.frontage.roofTone) return
                                  updateFrontage({
                                    roofTone: tone,
                                    roof: {
                                      ...room.frontage.roof,
                                      material: tone === 'clay' || tone === 'ochre'
                                        ? 'terracotta'
                                        : tone === 'sage' ? 'wood-shingle' : 'slate',
                                    },
                                  })
                                }}
                              >
                                <i style={{ background: color }} />
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : (
                      <label className="sw-field">
                        <span>屋顶基础材质</span>
                        <select
                          value={activeRoof.material}
                          onChange={event => updateRoof({ material: event.currentTarget.value as RoofMaterialKind })}
                        >
                          {(Object.entries(ROOF_MATERIAL_LABELS) as [RoofMaterialKind, string][]).map(([k, v]) => (
                            <option key={k} value={k}>{v}</option>
                          ))}
                        </select>
                      </label>
                    )}

                    <AssetPickerField
                      label="屋顶材质贴图"
                      role="surface"
                      surfaceTarget="roof"
                      entries={catalogEntries}
                      selectedId={roofSurfaceId}
                      disabled={locked || buildingLocked}
                      onRequestThumb={onRequestThumb}
                      onOpenImport={onOpenImport}
                      onClear={() => updateRoof({ surfaceAssetRef: null })}
                      onSelect={entry => {
                        const ref: SurfaceAssetRefV2 = entry.surfaceAssetRef
                          ?? { source: 'embedded', assetId: entry.personalItemId ?? entry.id, tileSizeMm: entry.tileSizeMm ?? 2200 }
                        if (onSelectRoofSurface) onSelectRoofSurface(entry, ref)
                        else updateRoof({ surfaceAssetRef: ref })
                      }}
                    />

                    <div className="sw-inspector-grid-2">
                      <LengthField
                        label="屋顶挑檐"
                        valueMm={activeRoof.overhangMm}
                        minMm={0}
                        maxMm={2000}
                        stepMm={50}
                        grid={grid}
                        disabled={locked || buildingLocked}
                        onCommit={overhangMm => updateRoof({ overhangMm })}
                      />
                      <NumberField
                        label="屋顶坡度"
                        value={activeRoof.pitchDeg}
                        min={0}
                        max={75}
                        step={1}
                        unit="°"
                        integer
                        disabled={locked || buildingLocked}
                        onCommit={pitchDeg => updateRoof({ pitchDeg })}
                      />
                    </div>

                    <div className="sw-length-field">
                      <span>屋脊方向</span>
                      <div className="sw-segmented" role="group" aria-label="屋脊方向">
                        {(Object.entries(RIDGE_AXIS_LABELS) as [RoofSpecV2['ridgeAxis'], string][]).map(([axis, label]) => (
                          <button
                            key={axis}
                            type="button"
                            aria-pressed={activeRoof.ridgeAxis === axis}
                            onClick={() => updateRoof({ ridgeAxis: axis })}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {!buildingControls && <label className="sw-check">
                      <input
                        type="checkbox"
                        checked={activeRoof.hasChimney ?? false}
                        onChange={event => updateRoof({ hasChimney: event.currentTarget.checked })}
                      />
                      <span>烟囱</span>
                    </label>}
                  </>
                )}

                {building?.facade && onUpdateBuilding && (
                  <label className="sw-field">
                    <span>墙脚风化</span>
                    <select
                      aria-label="墙脚风化"
                      value={building.facade.weathering}
                      onChange={event => building.facade && onUpdateBuilding({
                        facade: { ...building.facade, weathering: Number(event.currentTarget.value) },
                      })}
                    >
                      {![0, 0.25, 0.5, 0.75, 1].includes(building.facade.weathering) && (
                        <option value={building.facade.weathering}>当前 {Math.round(building.facade.weathering * 100)}%</option>
                      )}
                      <option value={0}>干净</option>
                      <option value={0.25}>轻微</option>
                      <option value={0.5}>适中</option>
                      <option value={0.75}>明显</option>
                      <option value={1}>斑驳</option>
                    </select>
                  </label>
                )}

                <div className="sw-inspector-grid-2">
                  <NumberField
                    label="立面种子"
                    value={facadeSeed ?? 0}
                    min={0}
                    max={4294967295}
                    integer
                    disabled={locked || buildingLocked}
                    onCommit={seed => {
                      if (room.frontage) {
                        updateFrontage({ facadeSeed: seed })
                      } else if (building && onUpdateBuilding) {
                        onUpdateBuilding({ facade: { seed, weathering: building.facade?.weathering ?? 0.5 } })
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="sw-button"
                    onClick={() => {
                      const seed = randomSeed()
                      if (room.frontage) {
                        updateFrontage({ facadeSeed: seed })
                      } else if (building && onUpdateBuilding) {
                        onUpdateBuilding({ facade: { seed, weathering: building.facade?.weathering ?? 0.5 } })
                      }
                    }}
                  >
                    <Shuffle size={13} aria-hidden="true" /> 换一套随机外观
                  </button>
                </div>
              </fieldset>
            </div>
          </section>
        )}

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>高级选项</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <LengthField
              label="房间标高"
              valueMm={room.elevationMm}
              minMm={-20000}
              maxMm={50000}
              stepMm={100}
              grid={grid}
              disabled={locked}
              onCommit={elevationMm => onUpdateRoom({ elevationMm })}
            />
            <label className="sw-field">
              <span>房间用途</span>
              <input
                key={`${room.id}-purpose-${room.purpose}`}
                type="text"
                maxLength={60}
                defaultValue={room.purpose}
                placeholder="例如：tavern / bedroom / hall"
                onBlur={event => {
                  const purpose = event.currentTarget.value.trim()
                  if (purpose && purpose !== room.purpose) onUpdateRoom({ purpose })
                  else event.currentTarget.value = room.purpose
                }}
              />
            </label>
          </div>
        </details>
      </fieldset>
    </section>
  )
}
