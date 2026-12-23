import type { Audience, AudienceSceneV2, BoundsMm, Id, PointMm, WorldPointMm, WorldViewV2 } from '@sceneweave/core'
import type { GeologyV2 } from './geology.js'
import type { RockContactFieldV3 } from './rock-contacts.js'
import type { RockMassBoxProxyMm, RockMassHostKind, RockMassPlanV3 } from './rock-mass-types.js'

export type EdgeEcologyClass = 'lush' | 'dry' | 'coastal'

/** Read-only numeric triangle mesh exposed from Three.js selected-LOD rock/host geometry to the pure L1 planner. */
export interface RockSurfaceMeshV3 {
  readonly id: Id
  readonly hostId: Id
  readonly hostKind: RockMassHostKind | 'host-shell' | 'host-cliff'
  /** World-space positions in millimetres, interleaved [x0, y0, z0_elev, x1, y1, z1_elev, ...]. */
  readonly positionsMm: Float32Array
  readonly indices: Uint32Array | Uint16Array
  readonly boundsMm: RockMassBoxProxyMm
}

export interface RockSurfaceSetV3 {
  readonly sourceId: Id
  readonly floorId: Id
  readonly audience: Audience
  readonly quality: 'high' | 'balanced'
  readonly meshes: readonly RockSurfaceMeshV3[]
}

export interface EdgeEcologyInputV3 {
  readonly view: WorldViewV2
  readonly scene?: AudienceSceneV2
  readonly geology?: GeologyV2
  readonly rockPlan?: RockMassPlanV3
  readonly contacts?: RockContactFieldV3
  readonly surfaces?: RockSurfaceSetV3
  readonly quality?: 'high' | 'balanced'
}

export interface EdgePaletteV3 {
  /** Linear RGB [r, g, b] in [0, 1] derived from local ground/grass & mineral context. */
  readonly soilRgb: readonly [number, number, number]
  readonly innerFoliageRgb: readonly [number, number, number]
  readonly mainFoliageRgb: readonly [number, number, number]
  readonly tipFoliageRgb: readonly [number, number, number]
  readonly mossRgb: readonly [number, number, number]
}

export interface EdgeCushionSectionV3 {
  /** Anchor station along rim in integer world mm. */
  readonly pointMm: WorldPointMm
  /** Horizontal outward unit normal in map XY. */
  readonly outward: PointMm
  /** Horizontal tangent unit vector in map XY. */
  readonly tangent: PointMm
  /** Outward projection of the actual rock brow beneath this section (mm). */
  readonly rockOutMm: number
  /** Cushion soil thickness (mm). */
  readonly thicknessMm: number
  /** Cushion outward spill beyond the upper turf rim (mm). */
  readonly spillMm: number
  /** Raised turf crown offset above local rim elevation (mm). */
  readonly crownLiftMm: number
  /** Visible rolled green turf drape depth down the rock face (mm), independent of brow support thickness. */
  readonly drapeMm?: number
  /** Recessed dark soil/root undercut depth beneath the overhanging turf lip (mm). */
  readonly undercutMm?: number
}

export interface EdgeShrubV3 {
  readonly id: Id
  readonly positionMm: WorldPointMm
  readonly outward: PointMm
  readonly radiusMm: number
  readonly heightMm: number
  readonly leanOutMm: number
  readonly maxSwayMm: number
  readonly seed: number
  readonly ecologyClass: EdgeEcologyClass
}

export interface EdgePocketV3 {
  readonly id: Id
  readonly hostId: Id
  readonly hostKind: 'floating-island' | 'escarpment'
  readonly ecologyClass: EdgeEcologyClass
  readonly seed: number
  readonly arcStartMm: number
  readonly arcLengthMm: number
  readonly widthMm: number
  readonly lushness: number
  readonly moisture: number
  readonly palette: EdgePaletteV3
  readonly sections: readonly EdgeCushionSectionV3[]
  readonly shrubs: readonly EdgeShrubV3[]
  readonly boundsMm: RockMassBoxProxyMm
}

export interface EdgeCascadeStationV3 {
  readonly positionMm: WorldPointMm
  readonly outward: PointMm
  readonly tangent: PointMm
  /** Normalized progress along branch [0 = crown, 1 = tip]. */
  readonly u: number
  /** Tangential half-width of foliage cluster at this station (mm). */
  readonly halfWidthMm: number
  /** Outward/inward physical depth thickness at this station (mm). */
  readonly depthMm: number
  /** Stem radius at this station (mm). */
  readonly stemRadiusMm: number
  /** Planner-validated safe maximum sway amplitude (mm). */
  readonly safeSwayMm: number
}

export interface EdgeCascadeBranchV3 {
  readonly id: Id
  readonly seed: number
  readonly primary: boolean
  readonly lengthMm: number
  readonly leafVariant: 0 | 1 | 2 | 3
  /** Normalized progress u where the branch exits the turf cushion and begins its exposed descent (default 0). */
  readonly exposedStartU?: number
  readonly stations: readonly EdgeCascadeStationV3[]
}

export interface EdgeCascadeV3 {
  readonly id: Id
  readonly pocketId: Id
  readonly hostId: Id
  readonly ecologyClass: EdgeEcologyClass
  readonly seed: number
  readonly widthMm: number
  readonly lengthMm: number
  readonly depthMm: number
  readonly palette: EdgePaletteV3
  readonly branches: readonly EdgeCascadeBranchV3[]
  readonly boundsMm: RockMassBoxProxyMm
}

export interface EdgeRunoffV3 {
  readonly id: Id
  readonly pocketId: Id
  readonly hostId?: Id
  readonly sourceKind?: 'cascade' | 'pocket' | 'spray'
  readonly ecologyClass: EdgeEcologyClass
  readonly centerMm: PointMm
  readonly crownElevationMm: number
  readonly radiusMm: number
  readonly reachMm: number
  readonly intensity: number
  readonly activeSpray: boolean
  readonly mossRgb: readonly [number, number, number]
}

export interface EdgeEcologyPlanV3 {
  readonly sourceId: Id
  readonly floorId: Id
  readonly audience: Audience
  readonly pockets: readonly EdgePocketV3[]
  readonly cascades: readonly EdgeCascadeV3[]
  readonly runoffs: readonly EdgeRunoffV3[]
  /** Explicitly sourced, audience-filtered waterfall/spill spray footprints registered in the spray slot range (65-96). */
  readonly sprayRunoffs?: readonly EdgeRunoffV3[]
  readonly boundsMm?: BoundsMm
  readonly needsBotanicalAtlas: boolean
  readonly rejectedCount: number
  readonly signature: string
}
