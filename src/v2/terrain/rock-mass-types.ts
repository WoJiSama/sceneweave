import type { Audience, Id, PointMm, WorldPointMm } from '@sceneweave/core'

export type RockMassArchetype =
  | 'sedimentary-pillar'
  | 'fault-ledge'
  | 'overhang-brow'
  | 'fissured-block'
  | 'weathered-shoulder'
  | 'island-spine'
  | 'talus-boulder'
  | 'talus-scree'

export type RockMassRole = 'structural' | 'detail'
export type RockLithology = 'sandstone' | 'basalt' | 'granite'
export type RockMassHostKind = 'escarpment' | 'floating-island' | 'talus' | 'heightfield'

/** Pure numeric geometry envelope shared between terrain planning and Three.js sculpture meshes. */
export interface RockShapeContractV3 {
  /** Normalized bounding-box span [xWidth, yHeight, zDepth] matching both LODs (max === 1). */
  readonly span: readonly [number, number, number]
  /** Normalized local Y of the highest front/upper visible crown plane (centered box [-0.5, 0.5]). */
  readonly crownY: number
  /** Normalized local Y of the lowest visible toe/keel tip. */
  readonly toeY: number
  /** Normalized local Z of the exposed outward front face (+Z). */
  readonly frontZ: number
  /** Normalized local Z of the buried rear back face (-Z). */
  readonly rearZ: number
  /** Representative normalized local [x, y, z] contact points inside the solid rear/root core. */
  readonly rootContacts: readonly (readonly [number, number, number])[]
}

export interface RockMassBoxProxyMm {
  readonly minX: number
  readonly minY: number
  readonly minElevationMm: number
  readonly maxX: number
  readonly maxY: number
  readonly maxElevationMm: number
}

export interface RockMassInstanceV3 {
  readonly id: Id
  readonly hostKind: RockMassHostKind
  readonly hostId: Id
  readonly floorId: Id
  readonly archetype: RockMassArchetype
  readonly lithology: RockLithology
  readonly role: RockMassRole
  /** World anchor in integer mm (x, y = canvas horizontal, elevationMm = vertical). */
  readonly positionMm: WorldPointMm
  /** Euler [pitch, yaw, roll] in radians (yaw around world up Y, pitch outward tilt, roll strata dip). */
  readonly rotationRad: readonly [number, number, number]
  /** Non-uniform physical scale in metres relative to the unit archetype (base span = 1m). */
  readonly scaleM: readonly [number, number, number]
  /** Deterministic 16m tile key for local incremental invalidation. */
  readonly tileKey: string
  /** Subtle deterministic mineral shade multiplier [0.75, 1.15] driven by geological strata. */
  readonly shade: number
  /** Deterministic seed for variation / sub-variants. */
  readonly seed: number
  /** Conservative world-space proxy box in mm for spatial query, collision, and protection checks. */
  readonly proxyMm: RockMassBoxProxyMm
}

export interface RockMassProtectionVolumeV3 {
  readonly kind: 'cave' | 'opening' | 'building' | 'bridge' | 'road' | 'waterfall' | 'decoration' | 'mask' | 'arrival' | 'island-clearance'
  readonly sourceId: Id
  readonly boxMm: RockMassBoxProxyMm
  readonly polygonMm?: readonly PointMm[]
}

export interface RockMassPlanV3 {
  readonly floorId: Id
  readonly audience: Audience
  readonly instances: readonly RockMassInstanceV3[]
  readonly protections: readonly RockMassProtectionVolumeV3[]
  readonly rejectedCount: number
}
