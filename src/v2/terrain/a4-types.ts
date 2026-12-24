import type { Id, PointMm, WorldPointMm } from '@sceneweave/core'

export const A4_PORTAL_USERDATA_KEY = 'swPortalApertures'

export type PortalApertureShape = 'arch' | 'rect' | 'sphere'
export type PortalApertureSourceKind = 'excavation' | 'opening' | 'light'

/** An aperture from the public scene projection. All positions and dimensions are in world millimetres. */
export interface PortalApertureV3 {
  readonly id: Id
  readonly sourceKind: PortalApertureSourceKind
  readonly shape: PortalApertureShape
  readonly centerMm: WorldPointMm
  /** Horizontal unit normal, with map X/Y corresponding to world X/Z. */
  readonly outward: PointMm
  readonly halfWidthMm: number
  readonly halfHeightMm: number
  readonly sillElevationMm: number
  /** Fraction of the opening height occupied by the arch, from 0 to 1. */
  readonly archFraction: number
  readonly floorId: Id
  readonly spaceId?: Id
  readonly colorHex?: string
  readonly energyHint?: number
}

export interface SkyVisibilityOptionsV3 {
  readonly quality: 'high' | 'balanced'
  /** Raster edge length. High defaults to 320 and Balanced to 192. */
  readonly resolution?: number
  readonly receiverBiasMm?: number
}

export interface SkyVisibilityStatsV3 {
  readonly resolution: number
  readonly triangleCount: number
  readonly receiverCount: number
  readonly bakeMs: number
}
