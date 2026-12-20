import { BookmarkPlus, Box, ChevronDown, Copy, Trash2, Wand2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import { acceptsPropRelationGeometry, isMountablePropModule, propModuleKind, propModuleKinds } from '@sceneweave/core'
import type {
  AssetUsageRole,
  FluidContactBankV2,
  PropCategory,
  PropModuleKindV2,
  PropV2,
  PropVolumeKind,
  TacticalGridV2,
  UserLayerV2,
} from '@sceneweave/core'
import type { UnifiedAssetEntry } from '../asset-catalog-types.js'
import { PROP_CATALOG, PROP_MODULE_LABELS } from '../prop-catalog.js'
import { AssetPickerField } from './AssetPickerField.js'
import { LengthField, NumberField } from './LengthField.js'

const LAYER_ORDER_LABELS: Readonly<Record<PropV2['layer'], string>> = {
  ground: '地面',
  object: '物件',
  canopy: '树冠',
}

const VOLUME_KIND_LABELS: Readonly<Record<PropVolumeKind, string>> = {
  flat: '平面',
  box: '方块',
  table: '桌台',
  seat: '座椅',
  round: '圆柱',
  rock: '岩石',
  tree: '树木',
  tent: '帐篷',
  rail: '栏杆',
  lamp: '灯柱',
}

const FLUID_CONTACT_LABELS: Readonly<Record<FluidContactBankV2, string>> = {
  soil: '草土',
  sand: '湿沙',
  rock: '岩面',
  wood: '木料',
  masonry: '砌石',
  metal: '金属',
}

function resolvePropAssetSelectionId(prop: PropV2, entries: readonly UnifiedAssetEntry[]): string | null {
  if (prop.packAssetId) {
    const byPack = entries.find(item => item.packAssetId === prop.packAssetId)
    if (byPack) return byPack.id
  }
  if (prop.modelAssetId) {
    const byPersonal = entries.find(item => item.personalItemId && (
      item.personalItemId === prop.modelAssetId
      || `personal-${item.personalItemId}-model` === prop.modelAssetId
    ))
    if (byPersonal) return byPersonal.id
  }
  if (prop.textureAssetId) {
    const byTexture = entries.find(item => item.personalItemId && (
      item.personalItemId === prop.textureAssetId
      || `personal-${item.personalItemId}-texture` === prop.textureAssetId
    ))
    if (byTexture) return byTexture.id
  }
  return entries.find(item => item.propCategory === prop.category)?.id ?? null
}

function normalizeDeg(deg: number): number {
  const mod = deg % 360
  return mod < 0 ? mod + 360 : mod
}

export interface PropInspectorProps {
  prop: PropV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  catalogEntries: readonly UnifiedAssetEntry[]
  previewThumb?: string
  locked?: boolean
  lockedReason?: string
  tokenPanelSlot?: ReactNode
  sightlineSlot?: ReactNode
  extensionSlot?: ReactNode
  onUpdate: (patch: Partial<PropV2>) => void
  onSelectAsset?: (entry: UnifiedAssetEntry) => void
  onEditTokenInWorkshop?: () => void
  onDuplicate?: () => void
  onSaveToLibrary?: () => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onDelete: () => void
}

export function PropInspector({
  prop,
  grid,
  layers,
  catalogEntries,
  previewThumb,
  locked,
  lockedReason,
  tokenPanelSlot,
  sightlineSlot,
  extensionSlot,
  onUpdate,
  onSelectAsset,
  onEditTokenInWorkshop,
  onDuplicate,
  onSaveToLibrary,
  onOpenImport,
  onRequestThumb,
  onDelete,
}: PropInspectorProps) {
  const isToken = Boolean(prop.token)
  const moduleKind = propModuleKind(prop)
  const mountable = moduleKind !== undefined && isMountablePropModule(moduleKind)
  const scale = prop.scale ?? 1
  const selectedAssetId = useMemo(
    () => resolvePropAssetSelectionId(prop, catalogEntries),
    [prop, catalogEntries],
  )
  const selectedEntry = useMemo(
    () => (selectedAssetId ? catalogEntries.find(item => item.id === selectedAssetId) : undefined),
    [catalogEntries, selectedAssetId],
  )
  const thumb = previewThumb ?? selectedEntry?.thumbnailUrl

  return (
    <section className="sw-panel-section" aria-label={isToken ? '所选棋子' : '所选物件'}>
      <h3>{isToken ? '所选棋子' : '所选物件'}</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <div className="sw-prop-inspector">
          <span className="sw-asset-picker-thumb" style={{ width: 52, height: 52 }}>
            {thumb
              ? <img src={thumb} alt={previewThumb ? '物件俯视预览' : '物件款式预览'} style={{ objectFit: 'contain' }} />
              : <Box size={22} aria-hidden="true" />}
          </span>
          <label className="sw-field" style={{ flex: 1, minWidth: 0 }}>
            <span>物件名称</span>
            <input
              key={`${prop.id}-${prop.name}`}
              type="text"
              maxLength={120}
              defaultValue={prop.name}
              onBlur={event => {
                const name = event.currentTarget.value.trim()
                if (name && name !== prop.name) onUpdate({ name, nameOrigin: 'custom' })
                else event.currentTarget.value = prop.name
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Escape') event.currentTarget.value = prop.name
                if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
              }}
            />
          </label>
        </div>

        {isToken && onEditTokenInWorkshop && (
          <button type="button" className="sw-button" onClick={onEditTokenInWorkshop} style={{ justifySelf: 'start' }}>
            <Wand2 size={14} aria-hidden="true" /> 在棋子工坊编辑
          </button>
        )}

        {tokenPanelSlot}

        <AssetPickerField
          label={isToken ? '棋子款式 / 模型' : '物件款式 / 模型'}
          role={isToken ? 'token' : 'prop'}
          entries={catalogEntries}
          selectedId={selectedAssetId}
          selectedLabel={prop.packAssetId ? selectedEntry?.name ?? prop.packAssetId : undefined}
          selectedThumb={thumb}
          disabled={locked}
          onRequestThumb={onRequestThumb}
          onOpenImport={onOpenImport}
          onSelect={entry => {
            if (onSelectAsset) {
              onSelectAsset(entry)
              return
            }
            const patch: Partial<PropV2> = {
              ...(entry.propCategory ? { category: entry.propCategory } : {}),
              packAssetId: entry.packAssetId ?? null,
              modelVariant: entry.modelVariant ?? null,
              ...(entry.sizeMm ? { sizeMm: entry.sizeMm } : {}),
              ...(entry.layer ? { layer: entry.layer } : {}),
              ...(entry.volumeKind ? { volumeKind: entry.volumeKind } : {}),
              ...(entry.packId ? { packId: entry.packId } : {}),
            }
            onUpdate(patch)
          }}
        />

        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={prop.layerId ?? ''}
            onChange={event => onUpdate({ layerId: event.currentTarget.value || undefined })}
          >
            <option value="">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
            ))}
          </select>
        </label>

        <div className="sw-inspector-grid-2">
          <LengthField
            label="位置 X"
            valueMm={prop.positionMm.x}
            grid={grid}
            disabled={locked}
            onCommit={x => onUpdate({ positionMm: { x, y: prop.positionMm.y } })}
          />
          <LengthField
            label="位置 Y"
            valueMm={prop.positionMm.y}
            grid={grid}
            disabled={locked}
            onCommit={y => onUpdate({ positionMm: { x: prop.positionMm.x, y } })}
          />
        </div>

        <div className="sw-inspector-stack">
          <div className="sw-inspector-grid-2">
            <NumberField
              label={`旋转角度 · ${normalizeDeg(prop.rotationDeg)}°`}
              value={normalizeDeg(prop.rotationDeg)}
              min={-360}
              max={720}
              step={1}
              unit="°"
              disabled={locked}
              onCommit={deg => onUpdate({ rotationDeg: normalizeDeg(deg) })}
            />
            <div className="sw-inspector-chip-row" style={{ paddingBottom: 3 }}>
              <button type="button" className="sw-button" onClick={() => onUpdate({ rotationDeg: normalizeDeg(prop.rotationDeg - 15) })}>-15°</button>
              <button type="button" className="sw-button" onClick={() => onUpdate({ rotationDeg: normalizeDeg(prop.rotationDeg + 15) })}>+15°</button>
            </div>
          </div>

          <div className="sw-inspector-grid-2">
            <LengthField
              label="离地高度"
              valueMm={prop.elevationMm}
              minMm={-10000}
              maxMm={30000}
              stepMm={100}
              grid={grid}
              disabled={locked}
              onCommit={elevationMm => onUpdate({ elevationMm })}
            />
            <div className="sw-inspector-chip-row" style={{ paddingBottom: 3 }}>
              <button type="button" className="sw-button" onClick={() => onUpdate({ elevationMm: prop.elevationMm - 100 })}>-0.1 米</button>
              <button type="button" className="sw-button" onClick={() => onUpdate({ elevationMm: prop.elevationMm + 100 })}>+0.1 米</button>
            </div>
          </div>

          <div className="sw-inspector-grid-2">
            <NumberField
              label="缩放比例"
              value={scale}
              min={0.25}
              max={4}
              step={0.05}
              unit="×"
              disabled={locked}
              onCommit={next => onUpdate({ scale: next })}
            />
            <div className="sw-inspector-chip-row" style={{ paddingBottom: 3 }}>
              {[0.8, 1, 1.25].map(preset => (
                <button
                  key={preset}
                  type="button"
                  className="sw-button"
                  aria-pressed={Math.abs(scale - preset) < 0.01}
                  onClick={() => onUpdate({ scale: preset })}
                >
                  {preset}×
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="sw-inspector-grid-3">
          <LengthField
            label="宽 W"
            valueMm={prop.sizeMm.width}
            minMm={50}
            maxMm={30000}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={width => onUpdate({ sizeMm: { ...prop.sizeMm, width } })}
          />
          <LengthField
            label="深 D"
            valueMm={prop.sizeMm.depth}
            minMm={50}
            maxMm={30000}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={depth => onUpdate({ sizeMm: { ...prop.sizeMm, depth } })}
          />
          <LengthField
            label="高 H"
            valueMm={prop.sizeMm.height}
            minMm={20}
            maxMm={30000}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={height => onUpdate({ sizeMm: { ...prop.sizeMm, height } })}
          />
        </div>

        <label className="sw-check">
          <input
            type="checkbox"
            checked={prop.visibility === 'gm'}
            onChange={event => onUpdate({ visibility: event.currentTarget.checked ? 'gm' : 'public' })}
          />
          <span>仅主持人可见</span>
        </label>

        {!isToken && acceptsPropRelationGeometry(prop) && (
          <div className="sw-inspector-stack">
            <label className="sw-field">
              <span>构件语义</span>
              <select value={prop.moduleKind ?? ''} onChange={event => onUpdate({
                moduleKind: (event.currentTarget.value || undefined) as PropModuleKindV2 | undefined,
              })}>
                <option value="">{moduleKind ? `随品类（${PROP_MODULE_LABELS[moduleKind]}）` : '随品类'}</option>
                {propModuleKinds.map(kind => <option key={kind} value={kind}>{PROP_MODULE_LABELS[kind]}</option>)}
              </select>
            </label>
            {moduleKind && !prop.pinnedMount && !prop.bakedJoinGroup && <label className="sw-check">
              <input type="checkbox" checked={mountable ? prop.autoMount !== false : prop.autoJoin !== false}
                onChange={event => onUpdate(mountable ? { autoMount: event.currentTarget.checked } : { autoJoin: event.currentTarget.checked })} />
              <span>{mountable ? '自动挂接' : '自动拼接'}</span>
            </label>}
          </div>
        )}

        <div className="sw-inspector-actions">
          {onDuplicate && (
            <button type="button" className="sw-button" onClick={onDuplicate}>
              <Copy size={14} aria-hidden="true" /> 复制
            </button>
          )}
          {onSaveToLibrary && (
            <button type="button" className="sw-button" onClick={onSaveToLibrary}>
              <BookmarkPlus size={14} aria-hidden="true" /> 存入个人素材库
            </button>
          )}
          <button type="button" className="sw-button sw-button-danger" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除
          </button>
        </div>

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>高级属性</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <label className="sw-field">
              <span>品类</span>
              <select
                value={prop.category}
                onChange={event => onUpdate({ category: event.currentTarget.value as PropCategory })}
              >
                <option value="generic">通用物件</option>
                {PROP_CATALOG.map(item => (
                  <option key={item.category} value={item.category}>{item.label}</option>
                ))}
              </select>
            </label>

            <div className="sw-length-field">
              <span>染色（Tint）</span>
              <div className="sw-color-row">
                <input
                  type="color"
                  aria-label="染色颜色"
                  value={prop.tint && /^#[0-9a-f]{6}$/i.test(prop.tint) ? prop.tint : '#ffffff'}
                  onChange={event => onUpdate({ tint: event.currentTarget.value })}
                />
                <span className="sw-muted">{prop.tint ? prop.tint.toUpperCase() : '无染色'}</span>
                <button type="button" className="sw-button" disabled={!prop.tint} onClick={() => onUpdate({ tint: null })}>
                  清除
                </button>
              </div>
            </div>

            <div className="sw-inspector-stack">
              <label className="sw-check">
                <input
                  type="checkbox"
                  checked={Boolean(prop.glow)}
                  onChange={event => {
                    onUpdate({
                      glow: event.currentTarget.checked
                        ? { color: '#ffbf6b', radiusMm: 3500, intensity: 1.4, flicker: 0.2 }
                        : null,
                    })
                  }}
                />
                <span>启用自发光</span>
              </label>
              {prop.glow && (
                <>
                  <div className="sw-color-row">
                    <input
                      type="color"
                      aria-label="自发光颜色"
                      value={/^#[0-9a-f]{6}$/i.test(prop.glow.color) ? prop.glow.color : '#ffbf6b'}
                      onChange={event => prop.glow && onUpdate({ glow: { ...prop.glow, color: event.currentTarget.value } })}
                    />
                    <span className="sw-muted">{prop.glow.color.toUpperCase()}</span>
                  </div>
                  <div className="sw-inspector-grid-3">
                    <LengthField
                      label="半径"
                      valueMm={prop.glow.radiusMm}
                      minMm={200}
                      maxMm={20000}
                      stepMm={200}
                      grid={grid}
                      disabled={locked}
                      onCommit={radiusMm => prop.glow && onUpdate({ glow: { ...prop.glow, radiusMm } })}
                    />
                    <NumberField
                      label="强度"
                      value={prop.glow.intensity}
                      min={0.1}
                      max={10}
                      step={0.1}
                      disabled={locked}
                      onCommit={intensity => prop.glow && onUpdate({ glow: { ...prop.glow, intensity } })}
                    />
                    <NumberField
                      label="闪烁"
                      value={prop.glow.flicker ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      disabled={locked}
                      onCommit={flicker => prop.glow && onUpdate({ glow: { ...prop.glow, flicker } })}
                    />
                  </div>
                </>
              )}
            </div>

            <div className="sw-inspector-grid-2">
              <label className="sw-field">
                <span>渲染层级</span>
                <select
                  value={prop.layer}
                  onChange={event => onUpdate({ layer: event.currentTarget.value as PropV2['layer'] })}
                >
                  {(Object.entries(LAYER_ORDER_LABELS) as [PropV2['layer'], string][]).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>
              <label className="sw-field">
                <span>碰撞体形态</span>
                <select
                  value={prop.volumeKind ?? ''}
                  onChange={event => onUpdate({ volumeKind: (event.currentTarget.value || undefined) as PropVolumeKind | undefined })}
                >
                  <option value="">自动</option>
                  {(Object.entries(VOLUME_KIND_LABELS) as [PropVolumeKind, string][]).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>
            </div>

            <label className="sw-check">
              <input
                type="checkbox"
                checked={prop.isDecoration ?? false}
                onChange={event => onUpdate({ isDecoration: event.currentTarget.checked || undefined })}
              />
              <span>装饰物（不阻挡通行）</span>
            </label>

            <label className="sw-field">
              <span>液体接触材质</span>
              <select
                value={prop.fluidContact ?? ''}
                onChange={event => onUpdate({ fluidContact: (event.currentTarget.value || undefined) as FluidContactBankV2 | undefined })}
              >
                <option value="">自动识别</option>
                {(Object.entries(FLUID_CONTACT_LABELS) as [FluidContactBankV2, string][]).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </label>

            {sightlineSlot}
            {extensionSlot}
          </div>
        </details>
      </fieldset>
    </section>
  )
}
