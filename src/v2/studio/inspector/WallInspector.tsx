import { ChevronDown, DoorOpen, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import {
  wallLengthMm,
  type AssetUsageRole,
  type SurfaceAssetRefV2,
  type TacticalGridV2,
  type UserLayerV2,
  type WallStyleKind,
  type WallV2,
} from '@sceneweave/core'
import type { UnifiedAssetEntry } from '../asset-catalog-types.js'
import { creationThemeChoices } from '../pack-registry.js'
import { AssetPickerField } from './AssetPickerField.js'
import { LengthField } from './LengthField.js'

const WALL_STYLE_LABELS: Readonly<Record<WallStyleKind, string>> = {
  'tavern-masonry': '酒馆砌石',
  'timber-cabin': '木屋原木',
  'ruins-stone': '遗迹石墙',
  'plaster-timber': '灰泥木架',
  'dungeon-stone': '地城深石',
  'cavern-rock': '天然岩壁',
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

export interface WallInspectorProps {
  wall: WallV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  catalogEntries: readonly UnifiedAssetEntry[]
  locked?: boolean
  lockedReason?: string
  hasSecretBoundaryWarning?: boolean
  relationsEnabled?: boolean
  isLowFence?: boolean
  buildingAppearanceSlot?: ReactNode
  onUpdate: (patch: Partial<WallV2>) => void
  onUpdateAutoRelations?: (patch: { autoArchway?: boolean | null; autoWallClip?: boolean | null }) => void
  onRestorePinnedRelations?: () => void
  onSelectSurfaceAsset?: (entry: UnifiedAssetEntry, ref: SurfaceAssetRefV2) => void
  onAddDoor?: () => void
  onAddWindow?: () => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onDelete: () => void
}

export function WallInspector({
  wall,
  grid,
  layers,
  catalogEntries,
  locked,
  lockedReason,
  hasSecretBoundaryWarning,
  relationsEnabled,
  isLowFence,
  buildingAppearanceSlot,
  onUpdate,
  onUpdateAutoRelations,
  onRestorePinnedRelations,
  onSelectSurfaceAsset,
  onAddDoor,
  onAddWindow,
  onOpenImport,
  onRequestThumb,
  onDelete,
}: WallInspectorProps) {
  const lenMm = Math.round(wallLengthMm(wall))
  const selectedSurfaceId = useMemo(
    () => resolveSurfaceSelectionId(wall.surfaceAssetRef, catalogEntries),
    [wall.surfaceAssetRef, catalogEntries],
  )

  return (
    <section className="sw-panel-section" aria-label="所选墙体">
      <h3>所选墙体</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      {isLowFence && (
        <div className="sw-inspector-hint-box">
          <p>当前墙高低于矮墙阈值，自动呈现为木篱笆。</p>
        </div>
      )}
      {hasSecretBoundaryWarning && (
        <div className="sw-inspector-hint-box">
          <p>此墙相邻秘密房间，添加或修改门窗时请注意勾选「秘密门窗」。</p>
        </div>
      )}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <div className="sw-inspector-grid-2">
          <LengthField
            label="墙厚"
            valueMm={wall.thicknessMm}
            minMm={50}
            maxMm={2000}
            stepMm={50}
            grid={grid}
            disabled={locked}
            onCommit={thicknessMm => onUpdate({ thicknessMm })}
          />
          <LengthField
            label="墙高"
            valueMm={wall.heightMm}
            minMm={500}
            maxMm={12000}
            stepMm={100}
            grid={grid}
            disabled={locked}
            onCommit={heightMm => onUpdate({ heightMm })}
          />
        </div>

        <label className="sw-field">
          <span>墙体样式</span>
          <select
            value={wall.style}
            onChange={event => onUpdate({ style: event.currentTarget.value as WallStyleKind })}
          >
            {(Object.entries(WALL_STYLE_LABELS) as [WallStyleKind, string][]).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </label>

        <AssetPickerField
          label="墙面材质贴图"
          role="surface"
          surfaceTarget="wall"
          entries={catalogEntries}
          selectedId={selectedSurfaceId}
          disabled={locked}
          onRequestThumb={onRequestThumb}
          onOpenImport={onOpenImport}
          onClear={() => onUpdate({ surfaceAssetRef: null })}
          onSelect={entry => {
            const ref: SurfaceAssetRefV2 = entry.surfaceAssetRef
              ?? { source: 'embedded', assetId: entry.personalItemId ?? entry.id, tileSizeMm: entry.tileSizeMm ?? 2400 }
            if (onSelectSurfaceAsset) onSelectSurfaceAsset(entry, ref)
            else onUpdate({ surfaceAssetRef: ref })
          }}
        />

        {wall.surfaceAssetRef && (
          <LengthField
            label="贴图平铺尺寸"
            valueMm={wall.surfaceAssetRef.tileSizeMm ?? 2400}
            minMm={200}
            maxMm={20000}
            stepMm={200}
            grid={grid}
            disabled={locked}
            onCommit={tileSizeMm => onUpdate({
              surfaceAssetRef: wall.surfaceAssetRef ? { ...wall.surfaceAssetRef, tileSizeMm } : null,
            })}
          />
        )}

        <label className="sw-field">
          <span>主题风格覆盖</span>
          <select
            value={wall.packId ?? ''}
            onChange={event => onUpdate({ packId: event.currentTarget.value || undefined })}
          >
            <option value="">跟随地图主题</option>
            {Object.entries(creationThemeChoices(wall.packId)).map(([id, text]) => (
              <option key={id} value={id}>{text}</option>
            ))}
          </select>
        </label>

        {relationsEnabled && wall.roomIds.length === 0 && (
          <div className="sw-inspector-stack">
            <label className="sw-check">
              <input
                type="checkbox"
                checked={wall.autoArchway !== false}
                onChange={event => onUpdateAutoRelations?.({ autoArchway: event.currentTarget.checked })}
              />
              <span>道路穿墙自动拱门</span>
            </label>
            <label className="sw-check">
              <input
                type="checkbox"
                checked={wall.autoWallClip !== false}
                onChange={event => onUpdateAutoRelations?.({ autoWallClip: event.currentTarget.checked })}
              />
              <span>遇房间自动收口</span>
            </label>
            {Boolean(wall.pinnedRelationKeys?.length) && onRestorePinnedRelations && (
              <button type="button" className="sw-button" onClick={onRestorePinnedRelations} style={{ justifySelf: 'start' }}>
                恢复自动联动
              </button>
            )}
          </div>
        )}

        <div className="sw-inspector-row">
          {onAddDoor && (
            <button type="button" className="sw-button" onClick={onAddDoor}>
              <DoorOpen size={14} aria-hidden="true" /> 在墙上加门
            </button>
          )}
          {onAddWindow && (
            <button type="button" className="sw-button" onClick={onAddWindow}>
              在墙上加窗
            </button>
          )}
        </div>

        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={wall.layerId ?? ''}
            onChange={event => onUpdate({ layerId: event.currentTarget.value || undefined })}
          >
            <option value="">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
            ))}
          </select>
        </label>

        {buildingAppearanceSlot}

        <div className="sw-inspector-readonly">
          <span>墙长：<strong>{(lenMm / 1000).toFixed(2)} m</strong></span>
          <span>门窗数：<strong>{wall.openings.length}</strong></span>
        </div>

        <div className="sw-inspector-actions">
          <button type="button" className="sw-button sw-button-danger" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除墙体
          </button>
        </div>

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>高级选项</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <div className="sw-inspector-row">
              <label className="sw-check">
                <input
                  type="checkbox"
                  checked={wall.blocksSight}
                  onChange={event => onUpdate({ blocksSight: event.currentTarget.checked })}
                />
                <span>阻挡视线</span>
              </label>
              <label className="sw-check">
                <input
                  type="checkbox"
                  checked={wall.blocksMovement}
                  onChange={event => onUpdate({ blocksMovement: event.currentTarget.checked })}
                />
                <span>阻挡通行</span>
              </label>
            </div>
            <LengthField
              label="墙底高程"
              valueMm={wall.elevationMm}
              minMm={-20000}
              maxMm={50000}
              stepMm={100}
              grid={grid}
              disabled={locked}
              onCommit={elevationMm => onUpdate({ elevationMm })}
            />
            <div className="sw-inspector-grid-2">
              <LengthField
                label="起点 X"
                valueMm={wall.startMm.x}
                grid={grid}
                disabled={locked}
                onCommit={x => onUpdate({ startMm: { x, y: wall.startMm.y } })}
              />
              <LengthField
                label="起点 Y"
                valueMm={wall.startMm.y}
                grid={grid}
                disabled={locked}
                onCommit={y => onUpdate({ startMm: { x: wall.startMm.x, y } })}
              />
              <LengthField
                label="终点 X"
                valueMm={wall.endMm.x}
                grid={grid}
                disabled={locked}
                onCommit={x => onUpdate({ endMm: { x, y: wall.endMm.y } })}
              />
              <LengthField
                label="终点 Y"
                valueMm={wall.endMm.y}
                grid={grid}
                disabled={locked}
                onCommit={y => onUpdate({ endMm: { x: wall.endMm.x, y } })}
              />
            </div>
          </div>
        </details>
      </fieldset>
    </section>
  )
}
