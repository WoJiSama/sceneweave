import type { AtmosphereMood, LightingLook } from '@sceneweave/core'
import type { PortalApertureShape } from '@sceneweave/terrain'
import type { Camera, Scene, Vector4 } from 'three'

export const MAX_PORTAL_SLOTS = 6
export const BALANCED_PORTAL_SLOTS = 3
export const PORTAL_RECORDS_PER_SLOT = 4
export const A4_PORTAL_SHAPE_TYPE = { arch: 0, rect: 1, sphere: 2 } as const satisfies Record<PortalApertureShape, number>

/** Reuse one table and zero all records above the active count. Record order per slot:
 * 0. `[centerX, centerY, centerZ, halfWidth]` in absolute world metres
 * 1. `[outwardX, outwardZ, halfHeight, reach]` with a horizontal unit normal and metre dimensions
 * 2. `[r, g, b, energy]` in linear RGB with normalized energy
 * 3. `[sillY, archFraction, spread, shapeType]` with absolute sill elevation in metres
 */
export interface PortalUniformBuffers {
  swPortalCount: number
  /** MAX_PORTAL_SLOTS × PORTAL_RECORDS_PER_SLOT vec4s, or four floats per vec4. */
  swPortalData: Float32Array | Vector4[]
  swPortalGain: number
  swPortalGrazing: number
}

export interface A4LightingTarget {
  readonly key: number
  readonly hemi: number
  readonly ambient: number
  readonly exposure: number
  /** sRGB targets. Convert to linear RGB before interpolation. */
  readonly keyTint: string
  readonly skyFillTint: string
  readonly grade: {
    readonly warmthDelta: number
    readonly saturationMultiplier: number
    readonly contrastMultiplier: number
  }
}

interface AerialTier {
  readonly midWeight: number
  readonly verticalVariation: number
}

export interface A4LookCalibration {
  /** Clear-weather targets at 100% sliders. Resolve night energy at each night clock endpoint. */
  readonly lighting: Readonly<Record<AtmosphereMood, A4LightingTarget>>
  readonly tintBlend: number
  readonly shadowLiftStrength: number
  readonly warmToe: number
  readonly nightShadow?: { readonly lift: number; readonly strength: number }
  readonly ao: {
    readonly contact: number
    readonly macro: number
    readonly maxRemovable: number
  }
  readonly skyStrength: number
  readonly portal: {
    readonly gain: number
    readonly spread: number
    readonly reachRatio: number
    /** Metres. */
    readonly maxReach: number
    readonly grazing: number
  }
  /** Fraction used for an omitted air.shafts in eligible outdoor skies. */
  readonly defaultOutdoorShaftFraction: number
  /** The daylight values also serve as the legacy spatial defaults. */
  readonly aerial: AerialTier & {
    readonly dusk: AerialTier
    readonly night: AerialTier
  }
}

export const A4_LIGHTING_ENERGY_CORRECTION = [.75, 1.25] as const

/** Stage A4 calibration targets. A look switch updates uniforms within the existing program variants. */
export const A4_LOOK_CALIBRATIONS: Readonly<Record<LightingLook, A4LookCalibration>> = {
  miniature: {
    lighting: {
      bright: { key: 3.25, hemi: 1.12, ambient: .110, exposure: 1.04, keyTint: '#FFF1D5', skyFillTint: '#C8DEFF',
        grade: { warmthDelta: .010, saturationMultiplier: 1.045, contrastMultiplier: 1.020 } },
      warm: { key: 2.95, hemi: 1.02, ambient: .095, exposure: 1.07, keyTint: '#FFCD96', skyFillTint: '#BFD4F6',
        grade: { warmthDelta: .020, saturationMultiplier: 1.025, contrastMultiplier: 1.025 } },
      grim: { key: 2.80, hemi: .96, ambient: .085, exposure: 1.10, keyTint: '#DCE5F2', skyFillTint: '#ACC4E5',
        grade: { warmthDelta: -.025, saturationMultiplier: .995, contrastMultiplier: 1.030 } },
      night: { key: 1.30, hemi: .84, ambient: .100, exposure: 1.11, keyTint: '#C8DAFF', skyFillTint: '#9AB8EC',
        grade: { warmthDelta: -.015, saturationMultiplier: 1.000, contrastMultiplier: 1.015 } },
    },
    tintBlend: .60,
    shadowLiftStrength: .0030,
    warmToe: .0038,
    ao: { contact: .34, macro: .19, maxRemovable: .42 },
    skyStrength: .22,
    portal: { gain: .13, spread: .12, reachRatio: .55, maxReach: 9, grazing: .025 },
    defaultOutdoorShaftFraction: .07,
    aerial: {
      midWeight: .18, verticalVariation: .15,
      dusk: { midWeight: .11, verticalVariation: .08 },
      night: { midWeight: .03, verticalVariation: .05 },
    },
  },
  monumental: {
    lighting: {
      bright: { key: 4.10, hemi: .72, ambient: .045, exposure: 1.00, keyTint: '#FFE4B5', skyFillTint: '#AACBFA',
        grade: { warmthDelta: .015, saturationMultiplier: 1.020, contrastMultiplier: 1.075 } },
      warm: { key: 3.65, hemi: .62, ambient: .040, exposure: 1.03, keyTint: '#FFD1A0', skyFillTint: '#A2C0EC',
        grade: { warmthDelta: 0, saturationMultiplier: .985, contrastMultiplier: 1.100 } },
      grim: { key: 3.25, hemi: .56, ambient: .035, exposure: 1.08, keyTint: '#D0DEEB', skyFillTint: '#92AED7',
        grade: { warmthDelta: -.035, saturationMultiplier: .975, contrastMultiplier: 1.070 } },
      night: { key: 1.65, hemi: .64, ambient: .060, exposure: 1.15, keyTint: '#C0D6FF', skyFillTint: '#89A9DC',
        grade: { warmthDelta: -.025, saturationMultiplier: 1.010, contrastMultiplier: 1.045 } },
    },
    tintBlend: .80,
    shadowLiftStrength: .0045,
    warmToe: .0075,
    nightShadow: { lift: .0055, strength: 0 },
    ao: { contact: .43, macro: .34, maxRemovable: .58 },
    skyStrength: .34,
    portal: { gain: .29, spread: .20, reachRatio: .85, maxReach: 15, grazing: .060 },
    defaultOutdoorShaftFraction: .16,
    aerial: {
      midWeight: .34, verticalVariation: .30,
      dusk: { midWeight: .055, verticalVariation: .05 },
      night: { midWeight: .015, verticalVariation: .035 },
    },
  },
}

/** Normalized byte attributes on welded geometry and instances respectively. */
export const A4_SKY_VIS_ATTR = 'swSkyVis'
export const A4_INSTANCE_SKY_VIS_ATTR = 'swInstSkyVis'
export const A4_SKY_VIS_FLOOR = .62

/** Share these objects with the materials so a look switch only assigns uniform values. */
export interface A4SkyVisibilityUniform {
  readonly swSkyVisStrength: { value: number }
  readonly swSkyVisFloor: { value: number }
}

const skyVisBindings = new WeakMap<object, A4SkyVisibilityUniform>()
export function skyVisibilityUniforms(scope: object): A4SkyVisibilityUniform {
  let uniforms = skyVisBindings.get(scope)
  if (!uniforms) {
    uniforms = {
      swSkyVisStrength: { value: A4_LOOK_CALIBRATIONS.miniature.skyStrength },
      swSkyVisFloor: { value: A4_SKY_VIS_FLOOR },
    }
    skyVisBindings.set(scope, uniforms)
  }
  return uniforms
}

export const A4_INDIRECT_CAPTURE_UNIFORM = 'swIndirectCapture'
export const A4_MAX_REMOVABLE_BUDGET = .25
export const A4_REMOVABLE_TINT = [1.0, 0.95, 0.85] as const

/** Enable with 1 only for supported opaque, linear RGBA16F captures. Negative alpha
 * encodes the available indirect diffuse budget after material AO and fog transmission.
 * Nonnegative alpha carries zero budget. Restore coverage before caching, blending or
 * display. Use material-space AO alone where signed alpha cannot survive the path. */
export interface A4IndirectCaptureContract {
  readonly [A4_INDIRECT_CAPTURE_UNIFORM]: { value: number }
}

const indirectCaptureBindings = new WeakMap<object, A4IndirectCaptureContract>()
export function indirectCaptureUniform(scope: object): A4IndirectCaptureContract {
  let uniforms = indirectCaptureBindings.get(scope)
  if (!uniforms) {
    uniforms = { [A4_INDIRECT_CAPTURE_UNIFORM]: { value: 0 } }
    indirectCaptureBindings.set(scope, uniforms)
  }
  return uniforms
}

/** Use the framebuffer of the real pass. Screen output uses the renderer's display color space. */
export interface A4WarmupJob {
  readonly scene: Scene
  readonly camera: Camera
  readonly target: 'RGBA8' | 'RGBA16F' | 'screen'
}

/** Allow a single exact look value and give the Clay URL mode precedence. */
export function parsePreviewLookOverride(search?: string): LightingLook | undefined {
  const params = new URLSearchParams(search)
  const [look, ...duplicates] = params.getAll('look')
  if (duplicates.length || params.get('clay') === '1') return
  if (look === 'miniature' || look === 'monumental') return look
}
