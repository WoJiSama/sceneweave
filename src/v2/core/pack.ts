import type { PropJointV2, PropMountV2 } from './relations/prop-types.js'
import type {
  MaterialCategory,
  PropV2,
  RoofMaterialKind,
  TimeOfDay,
  TownRoofTone,
  WeatheringLevel,
  WallStyleKind,
  WeatherKind,
  WorldViewV2,
} from './world.js'

/** Bounded model variants for repeated placements. Position, rotation and scale remain per instance. */
export const FILL_MODEL_SEEDS = [1, 5, 19] as const

/**
 * Pure L1 ThemePack & Exporter Plugin Contracts.
 *
 * Notice: ZERO Three.js import here — 3D engine types are parameterized (`TThree`, `TObject`, `TTexture`)
 * so `src/v2/core/` stays 100% pure & runtime-agnostic while `src/v2/packs/*` and `src/v2/render/three/*`
 * share full strict TypeScript contracts with zero cross-dependency.
 */

export interface AtmosphereLightingPreset {
  skyTop: string
  skyHorizon: string
  skyBottom: string
  fogColor: string
  fogNearM: number
  fogFarM: number
  sunColor: string
  sunIntensity: number
  sunPosition: [number, number, number]
  hemiSkyColor: string
  hemiGroundColor: string
  hemiIntensity: number
  ambientColor: string
  ambientIntensity: number
  exposure: number
  windowEmissiveColor: string
  windowEmissiveIntensity: number
  pointLightMultiplier: number
}

export interface WeatherPreset {
  fogDensityMultiplier: number
  sunMultiplier: number
  particleKind: 'none' | 'rain' | 'snow'
  particleCount: number
  particleColor: string
}

export interface MaterialTriple<TTexture = unknown> {
  map?: TTexture
  bumpMap?: TTexture
  normalMap?: TTexture
  normalScale?: [number, number]
  roughnessMap?: TTexture
  color: string
  roughness: number
  metalness: number
  bumpScale?: number
  /** Physical world tile size in metres [uMeters, vMeters]. */
  repeatMeters?: [number, number]
  transparent?: boolean
  opacity?: number
  emissive?: string
  emissiveIntensity?: number
}

export interface BuiltPropLight {
  /** Offset in metres in prop local coordinates (Y = up). */
  x: number
  y: number
  z: number
  color: string
  intensity: number
  distance: number
  flicker?: number
}

export interface BuiltProp3D<TObject = unknown> {
  object: TObject
  /** Geometry and materials are exclusive to this representation and may be freed when it is replaced. */
  ownsDrawResources?: true
  castShadow?: boolean
  receiveShadow?: boolean
  lights?: BuiltPropLight[]
  animators?: ((elapsedSec: number, dtSec: number) => void)[]
}

export interface PropBuildContext<TTexture = unknown> {
  readonly joint?: PropJointV2
  readonly mount?: PropMountV2
  /** Opaque cache identity for immutable geometry/materials shared only within this mounted view. */
  readonly resourceScope?: object
  /** Deterministic helper in [0, 1) keyed by modelSeed when specified, otherwise by prop ID. */
  rand: () => number
  /** Optional decoded 2D texture from embedded asset (for Tier B/C fallback or tabletop decal). */
  embeddedTexture?: TTexture
  /** Quality tier for LOD / shadow detail. */
  quality: 'high' | 'balanced'
  weathering?: number
  weatheringLevel?: WeatheringLevel
}

/** Palette for procedural banks. Theme packs own these colours even when they have no painted shoreline assets. */
export interface FluidStyle3D {
  shallow: string
  deep: string
  foam: string
  stone: readonly string[]
  foliage: readonly string[]
}

/** Theme-specific finishes for an opted-in building's exterior walls. */
export interface FacadeStyle3D {
  corner?: {
    kind: 'post' | 'quoins'
    color: string
    widthMm: number
    reliefMm: number
  }
  baseWeathering?: {
    stainColor: string
    mossColor: string
    patchesPerMeter: number
  }
}

export interface TownMaterials3D<TTexture = unknown> {
  wall: MaterialTriple<TTexture>
  /** Optional distinct upper-storey wall finish (e.g. half-timbered plaster above a stone ground floor). */
  upperWall?: MaterialTriple<TTexture>
  roof: MaterialTriple<TTexture>
  terrace: MaterialTriple<TTexture>
  /** Masonry wall dado material used on the ground storey. */
  groundDado?: MaterialTriple<TTexture>
  trimColor: string
  sillColor: string
  doorColor: string
  glassColor: string
  ironColor: string
  beamColor?: string
}

export interface TownMaterialsContext {
  roofMaterial?: RoofMaterialKind
  weatheringLevel?: WeatheringLevel
  variant?: number
}

export interface TownFrontageStyle3D {
  windowStyle?: 'medieval-mullion' | 'tall-sash' | 'modern-panel'
  storeyTrim?: 'timber-beam' | 'stone-belt' | 'metal-band'
  cornerStyle?: 'timber-post' | 'stone-quoin' | 'flat-pilaster'
  terraceRailing?: 'timber-post-rail' | 'stone-parapet' | 'iron-bar' | 'glass-panel' | 'pipe-rail' | 'rope-rail'
  stairhouseStyle?: 'pitched-timber' | 'flat-box'
  groundDadoHeightMm?: number
  roofTrimColor?: string
  /** Minimum roof pitch in degrees for gable/hip town roofs (e.g. 44° steep medieval gables). */
  minRoofPitchDeg?: number
  /** Extra roof eave overhang in mm on free edges. */
  extraRoofOverhangMm?: number
  /** Upper-storey jetty overhang in mm on free edges (never crosses party walls). */
  upperJettyMm?: number
}

/** Colours in sRGB. Each shape selects construction details independent of the map's active theme. */
export interface RelationStyle3D {
  readonly architecture?: 'hearth' | 'utility' | 'weathered' | 'modern' | 'tropical'
  readonly frame: string
  readonly panel: string
  readonly accent: string
  readonly trim: string
  readonly light: string
  readonly foliage: string
  readonly foam: string
  readonly bridge: 'plank' | 'grating' | 'masonry' | 'concrete' | 'suspension'
  readonly gate: 'voussoir' | 'airlock' | 'wrought' | 'portal' | 'carved'
  readonly pier: 'timber' | 'steel' | 'weathered' | 'glass' | 'bamboo'
  readonly fitting: 'forged' | 'conduit' | 'ironwork' | 'aluminium' | 'rope'
}

export interface BridgeStyle3D {
  railingStyle?: 'heavy-timber' | 'standard' | 'metal'
  railingColor?: string
  archRiseMm?: number
  deckStyle?: 'boards' | 'solid'
  stoneAbutments?: boolean
  abutmentColor?: string
  plankToneSpread?: number
}

export type SurfaceDetailKind = 'wall' | 'stone' | 'wood' | 'roof' | 'terrain'
export interface SurfaceDetailRecipe {
  readonly relief: number
  readonly staining: number
  readonly moss: number
  readonly importedWeight: number
}

/** Theme data only. Distances are integer millimetres, colours are sRGB, other weights are 0..1.
 * Omitted sections leave the existing pack material and atmosphere in control. */
export interface PackRenderRecipe {
  readonly roof?: {
    readonly widthMm: number
    readonly courseMm: number
    readonly archMm: number
    readonly tintSpread: number
    readonly profile?: 'clay' | 'plate' | 'slate' | 'shingle' | 'thatch'
  }
  readonly surface?: Partial<Readonly<Record<SurfaceDetailKind, SurfaceDetailRecipe>>>
  readonly light?: { readonly warmTint: string; readonly halo: number }
  readonly water?: { readonly reflection: number; readonly ripple: number }
  readonly air?: {
    readonly plumeTint: string
    readonly moteTint: string
    readonly moteDensity: number
    readonly plume?: 'smoke' | 'steam'
    readonly motes?: 'firefly' | 'dust' | 'spark'
  }
  readonly canopy?: { readonly leafTint: string; readonly density: number }
  readonly grade?: { readonly coolAmbient: string; readonly warmSun: string; readonly ambientOcclusion: number }
}

export interface ThemePack3D<TThree = unknown, TObject = unknown, TTexture = unknown> {
  readonly renderRecipe?: PackRenderRecipe
  /** Optional, stateless decoder for pack-owned surface files. A pack can keep its own loader. */
  setSurfaceTextureLoader?(load: (three: TThree, url: string) => TTexture): void
  readonly id: string
  readonly name: string
  readonly description: string
  readonly fluidStyle?: FluidStyle3D
  getAtmosphere(timeOfDay: TimeOfDay, weather: WeatherKind, context?: { townSurface: boolean }): {
    lighting: AtmosphereLightingPreset
    weather: WeatherPreset
  }
  getSurfaceMaterial(three: TThree, category: MaterialCategory): MaterialTriple<TTexture>
  getTownGroundMaterial?(three: TThree, category: MaterialCategory): MaterialTriple<TTexture> | undefined
  getRoofMaterial(three: TThree, material: RoofMaterialKind): MaterialTriple<TTexture>
  getWallMaterials(three: TThree, style: WallStyleKind): {
    exterior: MaterialTriple<TTexture>
    interior: MaterialTriple<TTexture>
    cap: MaterialTriple<TTexture>
    trimColor: string
  }
  getFacadeStyle?(style: WallStyleKind): FacadeStyle3D | undefined
  getTownFrontageStyle?(): TownFrontageStyle3D
  getBridgeStyle?(): BridgeStyle3D
  getRelationStyle?(): RelationStyle3D
  getTownMaterials?(three: TThree, style: WallStyleKind, tone: TownRoofTone, context?: TownMaterialsContext): TownMaterials3D<TTexture>
  /** Opt in only for static meshes determined by the seed, category, size, quality, tint and decoration flag.
   * Shared resources live inside one mounted view. Each prop still has a separate scene node. */
  canShareSeededModel?(prop: PropV2): boolean
  /** Optional static overview mesh per template. X/Z are centered, the base is at Y=0 and each axis spans one unit.
   * A new untextured mesh is owned and disposed by the requesting renderer. Undefined keys keep the authored model. */
  readonly overviewModels?: {
    key(prop: PropV2): string | undefined
    build(three: TThree, key: string): TObject | null
  }
  /** True when a ready built-in GLB can replace the recipe without losing any pack-provided lights. */
  canUseCachedModel?(prop: PropV2): boolean
  /** Linear RGB multiplier for a named surface of a seeded built-in static model.
   * Use a finite palette keyed by category, material name and model seed. */
  builtinMaterialMultiplier?(prop: PropV2, materialName: string): readonly [number, number, number] | undefined
  /**
   * Build a Tier-A procedural 3D representation for the prop.
   * Return `null` to let the 3D engine automatically fall back to Tier-B (volume) or Tier-C (2.5D standee).
   */
  buildProp(
    three: TThree,
    prop: PropV2,
    context: PropBuildContext<TTexture>,
  ): BuiltProp3D<TObject> | null
  disposeTextures(): void
}

export interface ExporterPluginResult {
  filename: string
  mimeType: string
  data: Uint8Array | string
  warnings?: string[]
}

export interface ExporterPlugin {
  readonly id: string
  readonly name: string
  readonly extension: string
  exportView(view: WorldViewV2): Promise<ExporterPluginResult> | ExporterPluginResult
}
