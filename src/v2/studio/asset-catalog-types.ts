import type {
  AssetUsageRole,
  Id,
  MaterialCategory,
  OpeningAssetRefV2,
  OpeningStyleKind,
  PropCategory,
  PropModuleKindV2,
  PropV2,
  PropVolumeKind,
  SurfaceAssetRefV2,
  TokenFootprintV2,
} from '@sceneweave/core'

export type UnifiedAssetSource = 'cc0-pack' | 'builtin-glb' | 'procedural' | 'personal'
export type AssetPlace = 'indoor' | 'outdoor'
export type AssetCatalogCategory = AssetUsageRole | 'opening' | 'building' | 'set'

export interface UnifiedAssetEntry {
  /** Globally unique stable ID across all sources, e.g. `cc0:fantasy-medieval:models/props-crate-apple.glb`, `personal:<id>`, `builtin:door:double`. */
  id: string
  name: string
  source: UnifiedAssetSource
  /** Display badge label such as 'CC0 3D', '内置 3D', '程序化', '个人素材'. */
  sourceLabel: string
  roles: AssetUsageRole[]
  tags: string[]
  places?: readonly AssetPlace[]
  buildingId?: string
  furnitureSetIndex?: number
  moduleKind?: PropModuleKindV2
  /** Theme pack ID when scoped to a pack (e.g. 'fantasy-medieval'). */
  packId?: string
  /** Version string for cache keys (e.g. 'v1'). */
  packVersion?: string
  /** Underlying PropCategory when applicable to props/tokens. */
  propCategory?: PropCategory
  /** Explicit model file path within pack (e.g. 'models/props-crate-apple.glb') or hero models dir. */
  modelFile?: string
  /** Explicit variant index when representing a specific model variant. */
  modelVariant?: number
  /** Full packAssetId written to PropV2.packAssetId when placed. */
  packAssetId?: string
  /** Architecture slot name (e.g. 'door-frame', 'door-leaf', 'window-wide', 'chimney'). */
  archSlot?: string
  /** Direct OpeningStyleKind for built-in door/window presets. */
  openingKind?: 'door' | 'window'
  openingStyle?: OpeningStyleKind
  /** Pre-built OpeningAssetRefV2 when selecting this asset for a door or window. */
  openingAssetRef?: OpeningAssetRefV2
  /** Pre-built SurfaceAssetRefV2 when selecting this asset as a floor/wall/terrain/path/roof material. */
  surfaceAssetRef?: SurfaceAssetRefV2
  /** Fallback MaterialCategory when applying as a surface. */
  fallbackMaterial?: MaterialCategory
  /** Recommended surface targets ('floor' | 'wall' | 'terrain' | 'path' | 'roof'). */
  surfaceTargets?: readonly ('floor' | 'wall' | 'terrain' | 'path' | 'roof')[]
  /** Default physical dimensions in mm. */
  sizeMm?: PropV2['sizeMm']
  /** Default surface tile size in mm. */
  tileSizeMm?: number
  /** Default prop layer / volumeKind. */
  layer?: PropV2['layer']
  volumeKind?: PropVolumeKind
  /** Token metadata when role includes 'token'. */
  tokenId?: string
  tokenGroup?: string
  tokenFootprint?: TokenFootprintV2
  /** Direct URL or dataUrl for immediate thumbnail rendering (WebP surface, PNG token, personal texture/preview). */
  thumbnailUrl?: string
  /** Optional model URL for lazy offscreen 3D thumbnail baking. */
  bakeModelUrl?: string
  /** Stable cache key for IndexedDB thumb-cache. */
  thumbCacheKey?: string
  /** Personal library item ID when source === 'personal'. */
  personalItemId?: Id
  /** License identifier for attribution display. */
  license?: string
}

export interface UnifiedAssetFilter {
  role?: AssetCatalogCategory | 'all'
  source?: UnifiedAssetSource | 'builtin' | 'all'
  place?: AssetPlace | 'all'
  query?: string
  tags?: readonly string[]
  packId?: string | 'all'
  openingKind?: 'door' | 'window'
  surfaceTarget?: 'floor' | 'wall' | 'terrain' | 'path' | 'roof'
  favoritesOnly?: boolean
  favoriteIds?: ReadonlySet<string>
  recentIds?: readonly string[]
}

export interface InstalledPackSummary {
  packId: string
  version: string
  license: string
  attribution: string
  installed: boolean
  modelCount: number
  variantCount: number
  archCount: number
  surfaceCount: number
  tokenCount: number
}
