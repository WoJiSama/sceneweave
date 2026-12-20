import { ArrowLeftRight, ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import type {
  AssetUsageRole,
  DerivedRelationRecordV2,
  MaterialCategory,
  PathV2,
  SurfaceAssetRefV2,
  TacticalGridV2,
  UserLayerV2,
} from '@sceneweave/core'
import type { UnifiedAssetEntry } from '../asset-catalog-types.js'
import { creationThemeChoices } from '../pack-registry.js'
import { AssetPickerField } from './AssetPickerField.js'
import { LengthField, NumberField, UNIT_LABELS } from './LengthField.js'

const PATH_KIND_LABELS: Readonly<Record<PathV2['kind'], string>> = {
  road: '道路',
  bridge: '桥梁',
  stairs: '楼梯',
  ramp: '坡道',
}

const PATH_MATERIAL_LABELS: Readonly<Partial<Record<MaterialCategory, string>>> = {
  'path-gravel': '碎石路',
  'path-cobble': '石板路',
  'bridge-timber': '桥面木板',
  'wood-floor': '木地板',
  'stone-floor': '石地板',
  'basalt-floor': '玄武岩',
  'dirt-floor': '夯土地面',
}

const PATH_STYLE_INTENT_KEYS = new Set([
  'material',
  'surfaceAssetRef',
  'packId',
  'railing',
  'widthMm',
])

const MIN_BRIDGE_WIDTH_DELTA_MM = -500
const MAX_BRIDGE_WIDTH_DELTA_MM = 2000

export type PathRelationEditDecision =
  | { kind: 'intent'; slot: 'bridge' | 'stairs'; patch: Record<string, unknown> }
  | { kind: 'pin'; patch: Partial<PathV2> }

export function isDerivedPathRecord(record?: DerivedRelationRecordV2): boolean {
  if (!record) return false
  return record.kind === 'path-water-bridge'
    || record.kind === 'path-water-jetty'
    || record.kind === 'path-slope-stairs'
}

export function classifyPathRelationEdit(
  record: DerivedRelationRecordV2,
  patch: Partial<PathV2>,
  sourceRoadWidthMm?: number,
): PathRelationEditDecision {
  const slot: 'bridge' | 'stairs' = record.kind === 'path-slope-stairs' ? 'stairs' : 'bridge'
  const keys = Object.keys(patch)
  if (!keys.length) return { kind: 'pin', patch }

  for (const key of keys) {
    if (!PATH_STYLE_INTENT_KEYS.has(key)) return { kind: 'pin', patch }
    if (key === 'widthMm') {
      if (slot !== 'bridge' || sourceRoadWidthMm === undefined || typeof patch.widthMm !== 'number') {
        return { kind: 'pin', patch }
      }
      const delta = Math.round(patch.widthMm - sourceRoadWidthMm)
      if (delta < MIN_BRIDGE_WIDTH_DELTA_MM || delta > MAX_BRIDGE_WIDTH_DELTA_MM) {
        return { kind: 'pin', patch }
      }
    }
  }

  const intentPatch: Record<string, unknown> = { ...patch }
  if ('widthMm' in intentPatch && typeof intentPatch.widthMm === 'number' && sourceRoadWidthMm !== undefined) {
    intentPatch.widthDeltaMm = Math.round(intentPatch.widthMm - sourceRoadWidthMm)
    delete intentPatch.widthMm
  }
  return { kind: 'intent', slot, patch: intentPatch }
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

export interface PathInspectorProps {
  path: PathV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  catalogEntries: readonly UnifiedAssetEntry[]
  locked?: boolean
  lockedReason?: string
  derivedRecord?: DerivedRelationRecordV2
  relationsEnabled?: boolean
  onPinDerived?: () => void
  onRestoreDerived?: () => void
  onUpdateAutoRelations?: (patch: { autoBridge?: boolean | null; autoStairs?: boolean | null }) => void
  onRestorePinnedRelations?: () => void
  onUpdate: (patch: Partial<PathV2>) => void
  onSelectSurfaceAsset?: (entry: UnifiedAssetEntry, ref: SurfaceAssetRefV2) => void
  onReverseDirection?: () => void
  onEditNodes?: () => void
  onContinueFromEnd?: () => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onDelete: () => void
}

export function PathInspector({
  path,
  grid,
  layers,
  catalogEntries,
  locked,
  lockedReason,
  derivedRecord,
  relationsEnabled,
  onPinDerived,
  onRestoreDerived,
  onUpdateAutoRelations,
  onRestorePinnedRelations,
  onUpdate,
  onSelectSurfaceAsset,
  onReverseDirection,
  onEditNodes,
  onContinueFromEnd,
  onOpenImport,
  onRequestThumb,
  onDelete,
}: PathInspectorProps) {
  const profile = path.bridgeProfile ?? (derivedRecord?.kind === 'path-water-jetty' ? 'jetty' : 'arch')
  const label = path.kind === 'bridge' && profile === 'jetty' ? '栈桥' : PATH_KIND_LABELS[path.kind]
  const isSlope = path.kind === 'stairs' || path.kind === 'ramp'
  const selectedSurfaceId = useMemo(
    () => resolveSurfaceSelectionId(path.surfaceAssetRef, catalogEntries),
    [path.surfaceAssetRef, catalogEntries],
  )

  return (
    <section className="sw-panel-section" aria-label={`所选${label}`}>
      <h3>所选{label}</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      {derivedRecord && (
        <div className="sw-inspector-hint-box">
          <p>自动联动生成（拱桥/栈桥/石阶）：换材质和栏杆会记住样式偏好并继续自动跟随；拖动或点下方按钮固定为独立路径。</p>
          {onPinDerived && (
            <button type="button" className="sw-button" disabled={locked} onClick={onPinDerived} style={{ justifySelf: 'start' }}>
              固定为独立路径
            </button>
          )}
        </div>
      )}
      {onRestoreDerived && <div className="sw-inspector-hint-box">
        <p>恢复后移除独立路径，按当前联动设置重新生成。</p>
        <button type="button" className="sw-button" disabled={locked} onClick={onRestoreDerived}>
          恢复自动联动
        </button>
      </div>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <label className="sw-field">
          <span>所选路径材质</span>
          <select
            value={path.material}
            onChange={event => onUpdate({ material: event.currentTarget.value as MaterialCategory })}
          >
            {!Object.hasOwn(PATH_MATERIAL_LABELS, path.material) && (
              <option value={path.material}>{path.material}</option>
            )}
            {(Object.entries(PATH_MATERIAL_LABELS) as [MaterialCategory, string][]).map(([key, text]) => (
              <option key={key} value={key}>{text}</option>
            ))}
          </select>
        </label>

        <AssetPickerField
          label={`${label}表面贴图`}
          role="surface"
          surfaceTarget="path"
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

        {path.surfaceAssetRef && (
          <LengthField
            label="贴图平铺尺寸"
            valueMm={path.surfaceAssetRef.tileSizeMm ?? 2400}
            minMm={200}
            maxMm={20000}
            stepMm={200}
            grid={grid}
            disabled={locked}
            onCommit={tileSizeMm => onUpdate({
              surfaceAssetRef: path.surfaceAssetRef ? { ...path.surfaceAssetRef, tileSizeMm } : null,
            })}
          />
        )}

        <LengthField
          label={`路径宽度（${UNIT_LABELS[grid.unit]}）`}
          valueMm={path.widthMm}
          minMm={300}
          maxMm={20000}
          stepMm={100}
          grid={grid}
          disabled={locked}
          onCommit={widthMm => onUpdate({ widthMm })}
        />

        {path.kind === 'bridge' && (
          <div className="sw-inspector-stack">
            {!derivedRecord && <label className="sw-field">
              <span>桥面形态</span>
              <select value={profile} onChange={event => onUpdate({ bridgeProfile: event.currentTarget.value as 'jetty' | 'arch' })}>
                <option value="arch">拱桥</option>
                <option value="jetty">平面栈桥</option>
              </select>
            </label>}
            <LengthField
              label="桥面高程"
              valueMm={path.elevationMm}
              minMm={-10000}
              maxMm={30000}
              stepMm={100}
              grid={grid}
              disabled={locked}
              onCommit={elevationMm => onUpdate({ elevationMm })}
            />
            <label className="sw-check">
              <input
                type="checkbox"
                checked={path.railing ?? false}
                onChange={event => onUpdate({ railing: event.currentTarget.checked })}
              />
              <span>显示桥面栏杆</span>
            </label>
          </div>
        )}

        {isSlope && (
          <div className="sw-inspector-stack">
            <div className="sw-inspector-grid-2">
              <LengthField
                label={grid.unit === 'm' ? '起点高度 (m)' : `起点高度 (${UNIT_LABELS[grid.unit]})`}
                valueMm={path.fromElevationMm ?? path.elevationMm}
                minMm={-20000}
                maxMm={50000}
                stepMm={100}
                grid={grid}
                disabled={locked}
                onCommit={fromElevationMm => onUpdate({ fromElevationMm })}
              />
              <LengthField
                label={grid.unit === 'm' ? '终点高度 (m)' : `终点高度 (${UNIT_LABELS[grid.unit]})`}
                valueMm={path.toElevationMm ?? (path.elevationMm + 1200)}
                minMm={-20000}
                maxMm={50000}
                stepMm={100}
                grid={grid}
                disabled={locked}
                onCommit={toElevationMm => onUpdate({ toElevationMm })}
              />
            </div>
            {path.kind === 'stairs' && (
              <NumberField
                label="台阶数"
                value={path.stepCount}
                min={1}
                max={200}
                step={1}
                integer
                allowEmpty
                placeholder="自动计算"
                disabled={locked}
                onCommit={stepCount => onUpdate({ stepCount })}
                onClear={() => onUpdate({ stepCount: undefined })}
              />
            )}
            <div className="sw-inspector-row">
              <label className="sw-check">
                <input
                  type="checkbox"
                  checked={path.railing ?? false}
                  onChange={event => onUpdate({ railing: event.currentTarget.checked })}
                />
                <span>扶手</span>
              </label>
              <button
                type="button"
                className="sw-button"
                onClick={() => {
                  if (onReverseDirection) {
                    onReverseDirection()
                    return
                  }
                  const from = path.fromElevationMm ?? path.elevationMm
                  const to = path.toElevationMm ?? (path.elevationMm + 1200)
                  onUpdate({
                    fromElevationMm: to,
                    toElevationMm: from,
                    centerlineMm: [...path.centerlineMm].reverse(),
                  })
                }}
              >
                <ArrowLeftRight size={13} aria-hidden="true" /> 反转上下方向
              </button>
            </div>
          </div>
        )}

        {!derivedRecord && path.kind === 'road' && relationsEnabled && (
          <div className="sw-inspector-stack">
            <label className="sw-check">
              <input
                type="checkbox"
                checked={path.autoBridge !== false}
                onChange={event => onUpdateAutoRelations?.({ autoBridge: event.currentTarget.checked })}
              />
              <span>过水自动建桥/栈桥</span>
            </label>
            <label className="sw-check">
              <input
                type="checkbox"
                checked={path.autoStairs !== false}
                onChange={event => onUpdateAutoRelations?.({ autoStairs: event.currentTarget.checked })}
              />
              <span>爬坡自动生成石阶</span>
            </label>
          </div>
        )}

        {!derivedRecord && path.kind === 'road' && Boolean(path.pinnedRelationKeys?.length) && onRestorePinnedRelations && (
          <button type="button" className="sw-button" onClick={onRestorePinnedRelations} style={{ justifySelf: 'start' }}>
            恢复自动联动
          </button>
        )}

        <div className="sw-inspector-actions">
          {!derivedRecord && onEditNodes && (
            <button type="button" className="sw-button" onClick={onEditNodes}>
              <Pencil size={13} aria-hidden="true" /> 编辑节点
            </button>
          )}
          {!derivedRecord && onContinueFromEnd && (
            <button type="button" className="sw-button" onClick={onContinueFromEnd}>
              <Plus size={13} aria-hidden="true" /> 从末端续画
            </button>
          )}
          <button
            type="button"
            className="sw-button sw-button-danger"
            disabled={Boolean(derivedRecord)}
            title={derivedRecord ? '自动联动生成的路径请先固定为独立路径后再删除' : undefined}
            onClick={onDelete}
          >
            <Trash2 size={14} aria-hidden="true" /> 删除{label}
          </button>
        </div>

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>高级选项</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <label className="sw-check">
              <input
                type="checkbox"
                checked={path.visibility === 'gm'}
                onChange={event => onUpdate({ visibility: event.currentTarget.checked ? 'gm' : 'public' })}
              />
              <span>仅主持人可见</span>
            </label>
            <label className="sw-check">
              <input
                type="checkbox"
                checked={path.townSurface ?? false}
                onChange={event => onUpdate({ townSurface: event.currentTarget.checked || undefined })}
              />
              <span>使用静谧城市表面（减弱杂噪）</span>
            </label>
            <label className="sw-field">
              <span>所属图层</span>
              <select
                aria-label="所属图层"
                value={path.layerId ?? ''}
                onChange={event => onUpdate({ layerId: event.currentTarget.value || undefined })}
              >
                <option value="">默认图层</option>
                {layers.map(layer => (
                  <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
                ))}
              </select>
            </label>
            <label className="sw-field">
              <span>主题风格覆盖</span>
              <select
                value={path.packId ?? ''}
                onChange={event => onUpdate({ packId: event.currentTarget.value || undefined })}
              >
                <option value="">跟随地图主题</option>
                {Object.entries(creationThemeChoices(path.packId)).map(([id, text]) => (
                  <option key={id} value={id}>{text}</option>
                ))}
              </select>
            </label>
          </div>
        </details>
      </fieldset>
    </section>
  )
}
