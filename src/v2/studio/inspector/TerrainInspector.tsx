import { ChevronDown, Copy, Shuffle, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import type {
  AssetUsageRole,
  FloorV2,
  FluidContactBankV2,
  MaterialCategory,
  SurfaceAssetRefV2,
  TacticalGridV2,
  TerrainAreaV2,
  UserLayerV2,
} from '@sceneweave/core'
import type { UnifiedAssetEntry } from '../asset-catalog-types.js'
import { creationThemeChoices } from '../pack-registry.js'
import { AssetPickerField } from './AssetPickerField.js'
import { LengthField, NumberField } from './LengthField.js'

const TERRAIN_MATERIAL_LABELS: Readonly<Partial<Record<MaterialCategory, string>>> = {
  'ground-grass': '草地',
  'ground-moss': '苔地',
  'ground-loam': '腐土',
  'ground-gravel': '砾石',
  'ground-rock': '岩面',
  'wood-floor': '木地板',
  'stone-floor': '石地板',
  'basalt-floor': '玄武岩',
  'dirt-floor': '夯土地面',
  'water-stream': '水域',
}

const FLUID_CONTACT_LABELS: Readonly<Record<FluidContactBankV2, string>> = {
  soil: '草土',
  sand: '湿沙',
  rock: '岩面',
  wood: '木料',
  masonry: '砌石',
  metal: '金属',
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

function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffff) >>> 0
}

export interface TerrainInspectorProps {
  area: TerrainAreaV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  floors?: readonly FloorV2[]
  catalogEntries: readonly UnifiedAssetEntry[]
  locked?: boolean
  lockedReason?: string
  districtSlot?: ReactNode
  onUpdate: (patch: Partial<TerrainAreaV2>) => void
  onSelectSurfaceAsset?: (entry: UnifiedAssetEntry, ref: SurfaceAssetRefV2) => void
  onDuplicate?: () => void
  onMoveToFloor?: (floorId: string) => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onDelete: () => void
}

export function TerrainInspector({
  area,
  grid,
  layers,
  floors,
  catalogEntries,
  locked,
  lockedReason,
  districtSlot,
  onUpdate,
  onSelectSurfaceAsset,
  onDuplicate,
  onMoveToFloor,
  onOpenImport,
  onRequestThumb,
  onDelete,
}: TerrainInspectorProps) {
  const selectedSurfaceId = useMemo(
    () => resolveSurfaceSelectionId(area.surfaceAssetRef, catalogEntries),
    [area.surfaceAssetRef, catalogEntries],
  )

  return (
    <section className="sw-panel-section" aria-label="所选地面">
      <h3>所选地面</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        {districtSlot}

        <label className="sw-field">
          <span>所选地面材质</span>
          <select
            value={area.material}
            onChange={event => {
              const material = event.currentTarget.value as MaterialCategory
              onUpdate({
                kind: material === 'water-stream' ? 'water' : 'ground',
                material,
                ...(material === 'water-stream' ? { fluidContact: undefined } : {}),
              })
            }}
          >
            {!Object.hasOwn(TERRAIN_MATERIAL_LABELS, area.material) && (
              <option value={area.material}>{area.material}</option>
            )}
            {(Object.entries(TERRAIN_MATERIAL_LABELS) as [MaterialCategory, string][]).map(([key, text]) => (
              <option key={key} value={key}>{text}</option>
            ))}
          </select>
        </label>

        <label className="sw-field">
          <span>液体接触材质</span>
          <select
            value={area.fluidContact ?? ''}
            onChange={event => onUpdate({ fluidContact: (event.currentTarget.value || undefined) as FluidContactBankV2 | undefined })}
          >
            <option value="">自动识别</option>
            {(Object.entries(FLUID_CONTACT_LABELS) as [FluidContactBankV2, string][]).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>

        <AssetPickerField
          label="地面材质贴图"
          role="surface"
          surfaceTarget="terrain"
          entries={catalogEntries}
          selectedId={selectedSurfaceId}
          disabled={locked}
          onRequestThumb={onRequestThumb}
          onOpenImport={onOpenImport}
          onClear={() => onUpdate({ surfaceAssetRef: null })}
          onSelect={entry => {
            const ref: SurfaceAssetRefV2 = entry.surfaceAssetRef
              ?? { source: 'embedded', assetId: entry.personalItemId ?? entry.id, tileSizeMm: entry.tileSizeMm ?? 3200 }
            if (onSelectSurfaceAsset) onSelectSurfaceAsset(entry, ref)
            else onUpdate({ surfaceAssetRef: ref })
          }}
        />

        {area.surfaceAssetRef && (
          <LengthField
            label="贴图平铺尺寸"
            valueMm={area.surfaceAssetRef.tileSizeMm ?? 3200}
            minMm={200}
            maxMm={20000}
            stepMm={200}
            grid={grid}
            disabled={locked}
            onCommit={tileSizeMm => onUpdate({
              surfaceAssetRef: area.surfaceAssetRef ? { ...area.surfaceAssetRef, tileSizeMm } : null,
            })}
          />
        )}

        <label className="sw-field">
          <span>主题风格覆盖</span>
          <select
            value={area.packId ?? ''}
            onChange={event => onUpdate({ packId: event.currentTarget.value || undefined })}
          >
            <option value="">跟随地图主题</option>
            {Object.entries(creationThemeChoices(area.packId)).map(([id, text]) => (
              <option key={id} value={id}>{text}</option>
            ))}
          </select>
        </label>

        <label className="sw-check">
          <input
            type="checkbox"
            checked={area.visibility === 'gm'}
            onChange={event => onUpdate({ visibility: event.currentTarget.checked ? 'gm' : 'public' })}
          />
          <span>仅主持人可见</span>
        </label>

        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={area.layerId ?? ''}
            onChange={event => onUpdate({ layerId: event.currentTarget.value || undefined })}
          >
            <option value="">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
            ))}
          </select>
        </label>

        {floors && floors.length > 1 && onMoveToFloor && (
          <label className="sw-field">
            <span>移到楼层</span>
            <select
              value={area.floorId}
              onChange={event => {
                if (event.currentTarget.value !== area.floorId) onMoveToFloor(event.currentTarget.value)
              }}
            >
              {floors.map(floor => (
                <option key={floor.id} value={floor.id}>{floor.name}</option>
              ))}
            </select>
          </label>
        )}

        <div className="sw-inspector-actions">
          {onDuplicate && (
            <button type="button" className="sw-button" onClick={onDuplicate}>
              <Copy size={14} aria-hidden="true" /> 复制地面
            </button>
          )}
          <button type="button" className="sw-button sw-button-danger" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除地面
          </button>
        </div>

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>高级选项</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <div className="sw-inspector-grid-2">
              <LengthField
                label="地面高程"
                valueMm={area.elevationMm}
                minMm={-20000}
                maxMm={50000}
                stepMm={100}
                grid={grid}
                disabled={locked}
                onCommit={elevationMm => onUpdate({ elevationMm })}
              />
              <NumberField
                label="叠放优先级"
                value={area.priority}
                min={-100}
                max={100}
                step={1}
                integer
                disabled={locked}
                onCommit={priority => onUpdate({ priority })}
              />
            </div>
            <label className="sw-check">
              <input
                type="checkbox"
                checked={area.townSurface ?? false}
                onChange={event => onUpdate({ townSurface: event.currentTarget.checked || undefined })}
              />
              <span>使用静谧城市表面（减弱杂噪）</span>
            </label>
          </div>
        </details>
      </fieldset>
    </section>
  )
}

export interface WaterExtraFieldsProps {
  area: TerrainAreaV2
  grid: TacticalGridV2
  disabled?: boolean
  onUpdate: (patch: Partial<TerrainAreaV2>) => void
}

/**
 * Extra numeric/seed controls designed to sit cleanly alongside the existing FluidInspector.
 */
export function WaterExtraFields({ area, grid, disabled, onUpdate }: WaterExtraFieldsProps) {
  const seed = area.fluid?.seed ?? 1
  return (
    <div className="sw-inspector-stack">
      <div className="sw-inspector-grid-2">
        <NumberField
          label="叠放优先级"
          value={area.priority}
          min={-100}
          max={100}
          step={1}
          integer
          disabled={disabled}
          onCommit={priority => onUpdate({ priority })}
        />
        <LengthField
          label="河床高程"
          valueMm={area.elevationMm}
          minMm={-20000}
          maxMm={50000}
          stepMm={100}
          grid={grid}
          disabled={disabled}
          onCommit={elevationMm => onUpdate({ elevationMm })}
        />
      </div>
      <div className="sw-inspector-grid-2">
        <NumberField
          label="水面纹理种子"
          value={seed}
          min={0}
          max={4294967295}
          integer
          disabled={disabled}
          onCommit={nextSeed => onUpdate({
            fluid: {
              liquid: area.fluid?.liquid ?? 'water',
              mode: area.fluid?.mode ?? 'still',
              bank: area.fluid?.bank ?? 'auto',
              ...area.fluid,
              seed: nextSeed,
            },
          })}
        />
        <button
          type="button"
          className="sw-button"
          disabled={disabled}
          onClick={() => onUpdate({
            fluid: {
              liquid: area.fluid?.liquid ?? 'water',
              mode: area.fluid?.mode ?? 'still',
              bank: area.fluid?.bank ?? 'auto',
              ...area.fluid,
              seed: randomSeed(),
            },
          })}
        >
          <Shuffle size={13} aria-hidden="true" /> 换一组随机纹理
        </button>
      </div>
    </div>
  )
}
