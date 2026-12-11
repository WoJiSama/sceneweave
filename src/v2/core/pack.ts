import type {
  MaterialCategory,
  PropV2,
  RoofMaterialKind,
  TimeOfDay,
  WallStyleKind,
  WeatherKind,
  WorldViewV2,
} from './world.js'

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
  /** Deterministic pseudo-random helper in [0, 1) keyed by prop ID. */
  rand: () => number
  /** Optional decoded 2D texture from embedded asset (for Tier B/C fallback or tabletop decal). */
  embeddedTexture?: TTexture
  /** Quality tier for LOD / shadow detail. */
  quality: 'high' | 'balanced'
}

export interface ThemePack3D<TThree = unknown, TObject = unknown, TTexture = unknown> {
  readonly id: string
  readonly name: string
  readonly description: string
  getAtmosphere(timeOfDay: TimeOfDay, weather: WeatherKind): {
    lighting: AtmosphereLightingPreset
    weather: WeatherPreset
  }
  getSurfaceMaterial(three: TThree, category: MaterialCategory): MaterialTriple<TTexture>
  getRoofMaterial(three: TThree, material: RoofMaterialKind): MaterialTriple<TTexture>
  getWallMaterials(three: TThree, style: WallStyleKind): {
    exterior: MaterialTriple<TTexture>
    interior: MaterialTriple<TTexture>
    cap: MaterialTriple<TTexture>
    trimColor: string
  }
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
