import { SHORE_MATERIAL_IDS } from '../visual/shore-art.js'
import { isCanyonMaterial } from '../visual/canyon-detail-art.js'

export const isTrailMaterial = (id: string | undefined): boolean =>
  id === SHORE_MATERIAL_IDS.sandDry || id === SHORE_MATERIAL_IDS.sandWet || isCanyonMaterial(id, 'trail')

/** Preserve a legible worn core while softening the edges of new soil paths. */
export const trailEdgeBlendMm = (widthMm: number): number => Math.min(240, Math.round(widthMm * .135))
