import { ChevronDown, Link2, LockKeyhole, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import {
  clampOpeningOnWall,
  effectiveOpeningBlocksMovement,
  effectiveOpeningBlocksSight,
  wallLengthMm,
  type AssetUsageRole,
  type DerivedRelationRecordV2,
  type OpeningStyleKind,
  type OpeningV2,
  type TacticalGridV2,
  type UserLayerV2,
  type WallV2,
} from '@sceneweave/core'
import type { UnifiedAssetEntry } from '../asset-catalog-types.js'
import { notifyToast } from '../feedback.js'
import { BUILTIN_OPENING_PRESETS } from '../pack-asset-metadata.js'
import { creationThemeChoices } from '../pack-registry.js'
import { AssetPickerField } from './AssetPickerField.js'
import { LengthField, UNIT_LABELS } from './LengthField.js'

const DOOR_STYLE_SET = new Set<OpeningStyleKind>(['single', 'double', 'archway', 'cavern-mouth', 'gate', 'iron-bars', 'sliding', 'glass'])
const WINDOW_STYLE_SET = new Set<OpeningStyleKind>(['mullion', 'arched', 'shuttered', 'barred', 'modern'])

const DOOR_STYLE_INTENT_KEYS = new Set([
  'style',
  'packId',
  'assetRef',
  'widthMm',
  'heightMm',
  'sillMm',
  'hingeSide',
  'swingDirection',
])

const ARCH_STYLE_INTENT_KEYS = new Set([
  'style',
  'packId',
  'assetRef',
  'widthMm',
  'heightMm',
])

export type OpeningRelationEditDecision =
  | { kind: 'intent'; slot: 'door' | 'arch'; patch: Record<string, unknown> }
  | { kind: 'pin'; patch: Partial<OpeningV2> }

export function isDerivedOpeningRecord(record?: DerivedRelationRecordV2): boolean {
  if (!record) return false
  if (record.kind === 'room-road-door' || record.kind === 'path-wall-archway') return true
  return record.kind === 'room-room-fusion' && record.wallId !== undefined
}

export function classifyOpeningRelationEdit(
  record: DerivedRelationRecordV2,
  patch: Partial<OpeningV2>,
): OpeningRelationEditDecision {
  const slot: 'door' | 'arch' = record.kind === 'path-wall-archway' ? 'arch' : 'door'
  const allowedKeys = slot === 'arch' ? ARCH_STYLE_INTENT_KEYS : DOOR_STYLE_INTENT_KEYS
  const keys = Object.keys(patch)
  const isStyleOnly = keys.length > 0 && keys.every(key => allowedKeys.has(key))
  if (isStyleOnly) {
    return { kind: 'intent', slot, patch: { ...patch } }
  }
  return { kind: 'pin', patch }
}

function fallbackBuiltinOpeningEntries(kind: 'door' | 'window'): UnifiedAssetEntry[] {
  return BUILTIN_OPENING_PRESETS.filter(preset => preset.kind === kind).map(preset => ({
    id: `builtin:${preset.kind}:${preset.id}`,
    name: preset.name,
    source: 'procedural' as const,
    sourceLabel: '内置样式',
    roles: [...preset.roles],
    tags: [...preset.tags],
    openingKind: preset.kind,
    openingStyle: preset.id as OpeningStyleKind,
    sizeMm: { width: preset.defaultWidthMm, depth: 200, height: preset.defaultHeightMm },
  }))
}

function buildOpeningPatchFromEntry(entry: UnifiedAssetEntry, kind: 'door' | 'window'): Partial<OpeningV2> {
  if (entry.openingAssetRef) {
    return {
      assetRef: entry.openingAssetRef,
      packId: entry.packId,
      ...(entry.openingStyle ? { style: entry.openingStyle } : {}),
    }
  }
  if (entry.openingStyle) {
    return {
      style: entry.openingStyle,
      assetRef: null,
    }
  }
  if (entry.personalItemId) {
    const isImage = entry.thumbnailUrl && !entry.bakeModelUrl
    return {
      assetRef: {
        source: 'embedded',
        ...(isImage ? { textureAssetId: entry.personalItemId } : { modelAssetId: entry.personalItemId }),
      },
      packId: undefined,
    }
  }
  return {
    style: kind === 'door' ? 'single' : 'mullion',
    assetRef: null,
  }
}

function resolveOpeningSelectionId(opening: OpeningV2, entries: readonly UnifiedAssetEntry[]): string | null {
  const ref = opening.assetRef
  if (ref?.source === 'pack') {
    const hit = entries.find(entry =>
      entry.openingAssetRef?.source === 'pack'
      && entry.openingAssetRef.packId === ref.packId
      && (entry.openingAssetRef.frameFile === ref.frameFile)
      && (entry.openingAssetRef.leafFile === ref.leafFile)
      && (entry.openingAssetRef.windowFile === ref.windowFile)
      && (entry.openingAssetRef.shutterFile === ref.shutterFile),
    )
    if (hit) return hit.id
  }
  if (ref?.source === 'embedded') {
    const assetId = ref.modelAssetId ?? ref.textureAssetId
    if (assetId) {
      const hit = entries.find(entry =>
        entry.personalItemId === assetId
        || (entry.openingAssetRef?.source === 'embedded'
          && (entry.openingAssetRef.modelAssetId === assetId || entry.openingAssetRef.textureAssetId === assetId)),
      )
      if (hit) return hit.id
    }
  }
  const style = opening.style ?? (opening.kind === 'door' ? 'single' : 'mullion')
  const builtin = entries.find(entry => entry.openingKind === opening.kind && entry.openingStyle === style)
  return builtin?.id ?? `builtin:${opening.kind}:${style}`
}

function triStateValue(value: boolean | undefined): 'auto' | 'true' | 'false' {
  if (value === undefined) return 'auto'
  return value ? 'true' : 'false'
}

function parseTriState(value: string): boolean | undefined {
  if (value === 'true') return true
  if (value === 'false') return false
  return undefined
}

export interface OpeningInspectorProps {
  opening: OpeningV2
  wall: WallV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  catalogEntries: readonly UnifiedAssetEntry[]
  locked?: boolean
  lockedReason?: string
  isDistrictExterior?: boolean
  hasSecretBoundaryWarning?: boolean
  deleteDisabled?: boolean
  derivedRecord?: DerivedRelationRecordV2
  onPinDerived?: () => void
  onRestoreDerived?: () => void
  linkSlot?: ReactNode
  linkButtonLabel?: string
  onUpdate: (patch: Partial<OpeningV2>) => void
  onSelectAsset?: (entry: UnifiedAssetEntry, patch: Partial<OpeningV2>) => void
  onUpdateWallLayer?: (layerId: string | undefined) => void
  onOpenInterior?: () => void
  onLinkMap?: () => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onDelete: () => void
}

export function OpeningInspector({
  opening,
  wall,
  grid,
  layers,
  catalogEntries,
  locked,
  lockedReason,
  isDistrictExterior,
  hasSecretBoundaryWarning,
  deleteDisabled,
  derivedRecord,
  onPinDerived,
  onRestoreDerived,
  linkSlot,
  linkButtonLabel,
  onUpdate,
  onSelectAsset,
  onUpdateWallLayer,
  onOpenInterior,
  onLinkMap,
  onOpenImport,
  onRequestThumb,
  onDelete,
}: OpeningInspectorProps) {
  const isDoor = opening.kind === 'door'
  const wallLenMm = Math.max(400, Math.round(wallLengthMm(wall)))
  const mergedEntries = useMemo(() => {
    const hasKindBuiltin = catalogEntries.some(entry => entry.source === 'procedural' && entry.openingKind === opening.kind)
    return hasKindBuiltin ? catalogEntries : [...fallbackBuiltinOpeningEntries(opening.kind), ...catalogEntries]
  }, [catalogEntries, opening.kind])

  const selectedAssetId = useMemo(() => resolveOpeningSelectionId(opening, mergedEntries), [opening, mergedEntries])
  const effectiveStyle = opening.style ?? (isDoor ? 'single' : 'mullion')
  const showSwing = isDoor && effectiveStyle !== 'archway' && effectiveStyle !== 'cavern-mouth' && effectiveStyle !== 'sliding'
  const effectiveSight = effectiveOpeningBlocksSight(opening)
  const effectiveMove = effectiveOpeningBlocksMovement(opening)

  function handleKindSwitch(nextKind: 'door' | 'window') {
    if (nextKind === opening.kind) return
    const currentStyle = opening.style
    const nextStyle: OpeningStyleKind = nextKind === 'door'
      ? (currentStyle && DOOR_STYLE_SET.has(currentStyle) ? currentStyle : 'single')
      : (currentStyle && WINDOW_STYLE_SET.has(currentStyle) ? currentStyle : 'mullion')
    onUpdate({
      kind: nextKind,
      style: nextStyle,
      assetRef: null,
      sillMm: nextKind === 'door' ? 0 : Math.max(opening.sillMm, 900),
      heightMm: nextKind === 'door' ? 2100 : 1200,
    })
  }

  function handlePlacement(field: 'widthMm' | 'centerOffsetMm', nextMm: number) {
    const candidate = {
      widthMm: field === 'widthMm' ? nextMm : opening.widthMm,
      centerOffsetMm: field === 'centerOffsetMm' ? nextMm : opening.centerOffsetMm,
    }
    const fit = clampOpeningOnWall(wall, candidate.centerOffsetMm, candidate.widthMm, opening.id)
    if (!fit || fit.widthMm !== candidate.widthMm || Math.abs(fit.centerOffsetMm - candidate.centerOffsetMm) > 1) {
      notifyToast('这里靠近墙角或其他门窗', {
        suggestion: '请适当减小宽度或向墙体中段移动。',
        tone: 'warning',
      })
      return
    }
    onUpdate({ widthMm: fit.widthMm, centerOffsetMm: fit.centerOffsetMm })
  }

  return (
    <section className="sw-panel-section" aria-label={isDoor ? '所选门' : '所选窗'}>
      <h3>{isDoor ? '所选门' : '所选窗'}</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      {derivedRecord && (
        <div className="sw-inspector-hint-box">
          <p>自动联动生成：修改样式会记住偏好并继续自动跟随；拖动位置、上锁、设暗门或点击下方按钮将固定为独立门窗。</p>
          {onPinDerived && (
            <button type="button" className="sw-button" disabled={locked} onClick={onPinDerived} style={{ justifySelf: 'start' }}>
              固定为独立门窗
            </button>
          )}
        </div>
      )}
      {onRestoreDerived && <div className="sw-inspector-hint-box">
        <p>{deleteDisabled ? '请先解除这扇门的地图关联。' : '恢复后移除独立门窗，按当前联动设置重新生成。'}</p>
        <button type="button" className="sw-button" disabled={locked || deleteDisabled} onClick={onRestoreDerived}>
          恢复自动联动
        </button>
      </div>}
      {hasSecretBoundaryWarning && (
        <div className="sw-inspector-hint-box">
          <p>此门窗位于秘密房间边界墙上，若希望玩家看不到，请勾选「秘密门窗」。</p>
        </div>
      )}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <div className="sw-segmented" role="group" aria-label="开口类型">
          <button type="button" aria-pressed={isDoor} onClick={() => handleKindSwitch('door')}>门</button>
          <button type="button" aria-pressed={!isDoor} onClick={() => handleKindSwitch('window')}>窗</button>
        </div>

        <AssetPickerField
          label={isDoor ? '门款式与模型' : '窗款式与模型'}
          role={isDoor ? 'door' : 'window'}
          openingKind={opening.kind}
          entries={mergedEntries}
          selectedId={selectedAssetId}
          disabled={locked}
          onRequestThumb={onRequestThumb}
          onOpenImport={onOpenImport}
          onClear={() => onUpdate({ style: isDoor ? 'single' : 'mullion', assetRef: null })}
          onSelect={entry => {
            const patch = buildOpeningPatchFromEntry(entry, opening.kind)
            if (onSelectAsset) onSelectAsset(entry, patch)
            else onUpdate(patch)
          }}
        />

        <div className="sw-inspector-grid-2">
          <LengthField
            label={`${isDoor ? '门宽' : '窗宽'}（${UNIT_LABELS[grid.unit]}）`}
            valueMm={opening.widthMm}
            minMm={400}
            maxMm={Math.min(6000, wallLenMm)}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={mm => handlePlacement('widthMm', mm)}
          />
          <LengthField
            label={isDoor ? '门高' : '窗高'}
            valueMm={opening.heightMm}
            minMm={400}
            maxMm={4000}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={heightMm => onUpdate({ heightMm })}
          />
          <LengthField
            label={isDoor ? '门槛高' : '窗台高'}
            valueMm={opening.sillMm}
            minMm={0}
            maxMm={3000}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={sillMm => onUpdate({ sillMm })}
          />
          <LengthField
            label="中心距墙起点"
            valueMm={opening.centerOffsetMm}
            minMm={200}
            maxMm={Math.max(200, wallLenMm - 200)}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={mm => handlePlacement('centerOffsetMm', mm)}
          />
        </div>

        {showSwing && (
          <div className="sw-inspector-grid-2">
            <div className="sw-length-field">
              <span>合页侧</span>
              <div className="sw-segmented" role="group" aria-label="合页侧">
                <button
                  type="button"
                  aria-pressed={(opening.hingeSide ?? 'left') === 'left'}
                  onClick={() => onUpdate({ hingeSide: 'left' })}
                >
                  左开
                </button>
                <button
                  type="button"
                  aria-pressed={opening.hingeSide === 'right'}
                  onClick={() => onUpdate({ hingeSide: 'right' })}
                >
                  右开
                </button>
              </div>
            </div>
            <div className="sw-length-field">
              <span>开启方向</span>
              <div className="sw-segmented" role="group" aria-label="开启方向">
                <button
                  type="button"
                  aria-pressed={(opening.swingDirection ?? 'outward') === 'outward'}
                  onClick={() => onUpdate({ swingDirection: 'outward' })}
                >
                  向外
                </button>
                <button
                  type="button"
                  aria-pressed={opening.swingDirection === 'inward'}
                  onClick={() => onUpdate({ swingDirection: 'inward' })}
                >
                  向内
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="sw-inspector-row">
          <button
            type="button"
            className="sw-button"
            aria-pressed={opening.state === 'open'}
            onClick={() => onUpdate({ state: opening.state === 'open' ? 'closed' : 'open' })}
          >
            {opening.state === 'open' ? (isDoor ? '关门' : '关窗') : (isDoor ? '开门' : '开窗')}
          </button>
          <label className="sw-check">
            <input
              type="checkbox"
              checked={opening.locked}
              onChange={event => onUpdate({ locked: event.currentTarget.checked })}
            />
            <span>上锁</span>
          </label>
          <label className="sw-check">
            <input
              type="checkbox"
              checked={opening.secret}
              onChange={event => onUpdate({
                secret: event.currentTarget.checked,
                revealed: event.currentTarget.checked ? opening.revealed : false,
              })}
            />
            <span>秘密门窗</span>
          </label>
          {opening.secret && (
            <label className="sw-check">
              <input
                type="checkbox"
                checked={opening.revealed}
                onChange={event => onUpdate({ revealed: event.currentTarget.checked })}
              />
              <span>已揭示</span>
            </label>
          )}
        </div>

        {isDistrictExterior && (
          <div className="sw-inspector-hint-box">
            <p><LockKeyhole size={12} aria-hidden="true" style={{ verticalAlign: -1, marginRight: 4 }} />当前门窗属于地区房屋外观，未开放室内前处于上锁提示状态；仍可在此手动解锁。</p>
            {onOpenInterior && (
              <button type="button" className="sw-button" onClick={onOpenInterior} style={{ justifySelf: 'start' }}>
                开放室内
              </button>
            )}
          </div>
        )}

        {onUpdateWallLayer && (
          <label className="sw-field">
            <span>墙体所属图层</span>
            <select
              aria-label="墙体所属图层"
              value={wall.layerId ?? ''}
              onChange={event => onUpdateWallLayer(event.currentTarget.value || undefined)}
            >
              <option value="">默认图层</option>
              {layers.map(layer => (
                <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
              ))}
            </select>
          </label>
        )}

        <div className="sw-inspector-actions">
          {linkSlot}
          {isDoor && onLinkMap && (
            <button type="button" className="sw-button" onClick={onLinkMap}>
              <Link2 size={14} aria-hidden="true" /> {linkButtonLabel ?? '关联另一张地图'}
            </button>
          )}
          <button
            type="button"
            className="sw-button sw-button-danger"
            disabled={deleteDisabled || Boolean(derivedRecord)}
            title={derivedRecord ? '自动联动生成的门窗请先固定为独立门窗后再删除' : undefined}
            onClick={onDelete}
          >
            <Trash2 size={14} aria-hidden="true" /> 删除{isDoor ? '门' : '窗'}
          </button>
        </div>

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>高级选项</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <label className="sw-field">
              <span>自定义名称</span>
              <input
                type="text"
                maxLength={80}
                defaultValue={opening.name ?? ''}
                key={`${opening.id}-${opening.name ?? ''}`}
                placeholder={isDoor ? '例如：酒馆正门 / 密室暗门' : '例如：二楼格棂窗'}
                onBlur={event => {
                  const next = event.currentTarget.value.trim() || undefined
                  if (next !== opening.name) onUpdate({ name: next })
                }}
              />
            </label>
            <label className="sw-field">
              <span>主题风格</span>
              <select
                value={opening.packId ?? ''}
                onChange={event => onUpdate({ packId: event.currentTarget.value || undefined })}
              >
                <option value="">跟随墙体或地图</option>
                {Object.entries(creationThemeChoices(opening.packId)).map(([id, text]) => (
                  <option key={id} value={id}>{text}</option>
                ))}
              </select>
            </label>
            <div className="sw-inspector-grid-2">
              <label className="sw-field">
                <span>阻挡视线（当前：{effectiveSight ? '阻挡' : '透视'}）</span>
                <select
                  value={triStateValue(opening.blocksSight)}
                  onChange={event => onUpdate({ blocksSight: parseTriState(event.currentTarget.value) })}
                >
                  <option value="auto">自动</option>
                  <option value="true">阻挡</option>
                  <option value="false">透视</option>
                </select>
              </label>
              <label className="sw-field">
                <span>阻挡通行（当前：{effectiveMove ? '阻挡' : '可通行'}）</span>
                <select
                  value={triStateValue(opening.blocksMovement)}
                  onChange={event => onUpdate({ blocksMovement: parseTriState(event.currentTarget.value) })}
                >
                  <option value="auto">自动</option>
                  <option value="true">阻挡</option>
                  <option value="false">可通行</option>
                </select>
              </label>
            </div>
            <div className="sw-length-field">
              <div className="sw-inspector-row-between">
                <span>主持人备注 / 上锁说明</span>
                <span className="sw-inspector-badge-gm">仅主持人可见，玩家图自动隐藏</span>
              </div>
              <textarea
                aria-label="主持人备注 / 上锁说明"
                className="sw-inspector-textarea"
                rows={3}
                maxLength={600}
                key={`${opening.id}-note-${opening.gmNote ?? ''}`}
                defaultValue={opening.gmNote ?? ''}
                placeholder="例如：撬锁 DC 15，钥匙在掌柜身上。"
                onBlur={event => {
                  const next = event.currentTarget.value.trim() || undefined
                  if (next !== opening.gmNote) onUpdate({ gmNote: next })
                }}
              />
            </div>
          </div>
        </details>
      </fieldset>
    </section>
  )
}

export interface OpeningToolPreset {
  kind: 'door' | 'window'
  style: OpeningStyleKind
  assetEntryId?: string | null
  assetRef?: OpeningV2['assetRef']
  widthMm: number
  heightMm: number
  sillMm: number
  hingeSide: 'left' | 'right'
  swingDirection: 'inward' | 'outward'
  locked: boolean
  secret: boolean
}

export interface OpeningToolPresetsProps {
  preset: OpeningToolPreset
  grid: TacticalGridV2
  catalogEntries: readonly UnifiedAssetEntry[]
  onChange: (next: OpeningToolPreset) => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
}

export function OpeningToolPresets({
  preset,
  grid,
  catalogEntries,
  onChange,
  onOpenImport,
  onRequestThumb,
}: OpeningToolPresetsProps) {
  const isDoor = preset.kind === 'door'
  const mergedEntries = useMemo(() => {
    const hasKindBuiltin = catalogEntries.some(entry => entry.source === 'procedural' && entry.openingKind === preset.kind)
    return hasKindBuiltin ? catalogEntries : [...fallbackBuiltinOpeningEntries(preset.kind), ...catalogEntries]
  }, [catalogEntries, preset.kind])
  const showSwing = isDoor && preset.style !== 'archway' && preset.style !== 'cavern-mouth' && preset.style !== 'sliding'

  return (
    <div className="sw-inspector-preset-panel" role="group" aria-label={isDoor ? '放置门预设' : '放置窗预设'}>
      <h4>{isDoor ? '新门预设' : '新窗预设'}</h4>
      <AssetPickerField
        label="默认款式"
        role={isDoor ? 'door' : 'window'}
        openingKind={preset.kind}
        entries={mergedEntries}
        selectedId={preset.assetEntryId ?? `builtin:${preset.kind}:${preset.style}`}
        onRequestThumb={onRequestThumb}
        onOpenImport={onOpenImport}
        onClear={() => onChange({
          ...preset,
          style: isDoor ? 'single' : 'mullion',
          assetEntryId: null,
          assetRef: null,
        })}
        onSelect={entry => {
          const patch = buildOpeningPatchFromEntry(entry, preset.kind)
          const metaPreset = entry.openingStyle
            ? BUILTIN_OPENING_PRESETS.find(item => item.kind === preset.kind && item.id === entry.openingStyle)
            : undefined
          onChange({
            ...preset,
            style: patch.style ?? preset.style,
            assetEntryId: entry.id,
            assetRef: patch.assetRef ?? null,
            widthMm: metaPreset?.defaultWidthMm ?? preset.widthMm,
            heightMm: metaPreset?.defaultHeightMm ?? preset.heightMm,
            sillMm: metaPreset?.defaultSillMm ?? preset.sillMm,
          })
        }}
      />
      <div className="sw-inspector-grid-3">
        <LengthField label="宽度" valueMm={preset.widthMm} minMm={400} maxMm={6000} stepMm={50} grid={grid}
          onCommit={widthMm => onChange({ ...preset, widthMm })} />
        <LengthField label="高度" valueMm={preset.heightMm} minMm={400} maxMm={4000} stepMm={50} grid={grid}
          onCommit={heightMm => onChange({ ...preset, heightMm })} />
        <LengthField label={isDoor ? '门槛' : '窗台'} valueMm={preset.sillMm} minMm={0} maxMm={3000} stepMm={50} grid={grid}
          onCommit={sillMm => onChange({ ...preset, sillMm })} />
      </div>
      {showSwing && (
        <div className="sw-inspector-grid-2">
          <div className="sw-segmented" role="group" aria-label="默认合页侧">
            <button type="button" aria-pressed={preset.hingeSide === 'left'} onClick={() => onChange({ ...preset, hingeSide: 'left' })}>左开</button>
            <button type="button" aria-pressed={preset.hingeSide === 'right'} onClick={() => onChange({ ...preset, hingeSide: 'right' })}>右开</button>
          </div>
          <div className="sw-segmented" role="group" aria-label="默认开启方向">
            <button type="button" aria-pressed={preset.swingDirection === 'outward'} onClick={() => onChange({ ...preset, swingDirection: 'outward' })}>向外</button>
            <button type="button" aria-pressed={preset.swingDirection === 'inward'} onClick={() => onChange({ ...preset, swingDirection: 'inward' })}>向内</button>
          </div>
        </div>
      )}
      <div className="sw-inspector-row">
        <label className="sw-check">
          <input type="checkbox" checked={preset.locked} onChange={event => onChange({ ...preset, locked: event.currentTarget.checked })} />
          <span>默认上锁</span>
        </label>
        <label className="sw-check">
          <input type="checkbox" checked={preset.secret} onChange={event => onChange({ ...preset, secret: event.currentTarget.checked })} />
          <span>默认秘密</span>
        </label>
      </div>
    </div>
  )
}
