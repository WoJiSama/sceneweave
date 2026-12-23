import type { RockMassArchetype, RockShapeContractV3 } from './rock-mass-types.js'

/**
 * Pure numeric shape metadata for all eight rock archetypes.
 * Values enclose both high and low LOD meshes in normalized unit-cube space
 * (Y-up, +Z outward, centered at origin). Calibrated & verified by rock-shape-contract tests.
 */
export const ROCK_SHAPE_CONTRACTS: Record<RockMassArchetype, RockShapeContractV3> = {
  'sedimentary-pillar': {
    span: [1, 1, .8],
    crownY: .5,
    toeY: -.5,
    frontZ: .4,
    rearZ: -.4,
    rootContacts: [[0, 0, -.26], [-.28, -.22, -.24], [.28, .22, -.24]],
  },
  'fault-ledge': {
    span: [1, .78, .86],
    crownY: .39,
    toeY: -.39,
    frontZ: .43,
    rearZ: -.43,
    rootContacts: [[0, 0, -.28], [-.3, .05, -.26], [.3, -.05, -.26]],
  },
  'overhang-brow': {
    span: [1, .8, .94],
    crownY: .4,
    toeY: -.4,
    frontZ: .47,
    rearZ: -.47,
    rootContacts: [[0, .1, -.3], [-.28, .12, -.28], [.28, -.1, -.28]],
  },
  'fissured-block': {
    span: [1, .96, .86],
    crownY: .48,
    toeY: -.48,
    frontZ: .43,
    rearZ: -.43,
    rootContacts: [[-.24, 0, -.26], [.24, 0, -.26], [-.12, .24, -.26]],
  },
  'weathered-shoulder': {
    span: [1, .78, .88],
    crownY: .39,
    toeY: -.39,
    frontZ: .44,
    rearZ: -.44,
    rootContacts: [[0, -.04, -.28], [-.3, -.04, -.26], [.3, -.04, -.26]],
  },
  'island-spine': {
    span: [.96, 1, .9],
    crownY: .5,
    toeY: -.5,
    frontZ: .45,
    rearZ: -.45,
    rootContacts: [[0, .26, -.22], [-.24, .22, -.16], [.24, .22, -.16]],
  },
  'talus-boulder': {
    span: [1, .84, .9],
    crownY: .42,
    toeY: -.42,
    frontZ: .45,
    rearZ: -.45,
    rootContacts: [[0, -.2, 0], [-.24, -.18, -.18], [.22, -.2, .1]],
  },
  'talus-scree': {
    span: [1, .72, .82],
    crownY: .36,
    toeY: -.36,
    frontZ: .41,
    rearZ: -.41,
    // Each loose wedge has its own buried contact.
    rootContacts: [
      [-.25, -.26, .10], [-.14, -.27, -.28], [.20, -.27, -.22],
      [.18, -.27, .09], [.05, -.30, .32], [.40, -.30, -.08],
    ],
  },
}

export function rockPhysicalSizeMm(
  archetype: RockMassArchetype,
  nominalSizeMm: readonly [width: number, depth: number, height: number],
): readonly [widthMm: number, depthMm: number, heightMm: number] {
  const [sx, sy, sz] = ROCK_SHAPE_CONTRACTS[archetype].span
  return [nominalSizeMm[0] * sx, nominalSizeMm[1] * sz, nominalSizeMm[2] * sy]
}

export function rockNominalHeightForPhysicalRatio(
  archetype: RockMassArchetype,
  nominalWidthMm: number,
  minPhysicalHeightToWidth: number,
): number {
  const [sx, sy] = ROCK_SHAPE_CONTRACTS[archetype].span
  return nominalWidthMm * sx * minPhysicalHeightToWidth / sy
}

// Support of both LODs in directions (±sx, ±1, 0), (0, ±1, ±sz)
// and (±sx, ±1, ±sz), rounded out to 1e-4. Each pair is crown then toe.
// The renderer test remeasures these extrema directly from the buffers.
// Keeping the signs separate matters especially for the off-axis keel.
type Support = readonly [
  left: number, right: number, rear: number, front: number,
  leftRear: number, rightRear: number, leftFront: number, rightFront: number,
]

const supports: Record<RockMassArchetype, readonly [crown: Support, toe: Support]> = {
  'sedimentary-pillar': [
    [.4741, .5293, .5005, .5029, .4723, .5294, .4874, .5310],
    [.5281, .4821, .4956, .5130, .5244, .4669, .5333, .5021],
  ],
  'fault-ledge': [
    [.4234, .3600, .3892, .3990, .4224, .3566, .4306, .3739],
    [.3577, .4252, .3940, .3883, .3591, .4300, .3591, .4226],
  ],
  'overhang-brow': [
    [.3672, .4346, .3981, .4124, .3649, .4320, .3823, .4433],
    [.4388, .3616, .4171, .3847, .4563, .3779, .4231, .3463],
  ],
  'fissured-block': [
    [.5017, .4616, .4730, .4949, .4970, .4507, .5134, .4766],
    [.4654, .5155, .5000, .4698, .4826, .5321, .4525, .5082],
  ],
  'weathered-shoulder': [
    [.4245, .3609, .3925, .3969, .4266, .3612, .4277, .3701],
    [.3599, .4274, .3844, .4045, .3500, .4221, .3761, .4361],
  ],
  'island-spine': [
    [.4653, .5375, .4964, .5163, .4602, .5330, .4848, .5491],
    [.5964, .4038, .5005, .5118, .5963, .4046, .6075, .4160],
  ],
  'talus-boulder': [
    [.4522, .3887, .4101, .4321, .4415, .3807, .4634, .4200],
    [.5014, .4957, .4770, .4765, .5272, .5163, .5158, .4901],
  ],
  'talus-scree': [
    [.4411, .2896, .3345, .3858, .4155, .2542, .4667, .3249],
    [.4505, .4569, .4184, .4192, .4542, .4741, .4823, .4451],
  ],
}

function verticalSupport(
  archetype: RockMassArchetype,
  [width, depth, height]: readonly [number, number, number],
  pitch: number, roll: number, direction: 1 | -1,
): number {
  // Signed Y row of YXZ after non-uniform scaling. Yaw has no vertical component.
  const cp = direction * Math.cos(pitch)
  const x = width * cp * Math.sin(roll)
  const y = height * cp * Math.cos(roll)
  const z = -direction * depth * Math.sin(pitch)
  const c = ROCK_SHAPE_CONTRACTS[archetype]
  const centre = y >= 0 ? c.crownY : -c.toeY
  const samples = supports[archetype][y >= 0 ? 0 : 1]
  const keel = archetype === 'island-spine' && y < 0
  const talus = archetype === 'talus-boulder' || archetype === 'talus-scree'
  const sx = keel ? .45 : talus ? .2 : .08
  const sz = keel ? .4 : talus ? .15 : .05
  const side = x < 0 ? 0 : 1, end = z < 0 ? 0 : 1
  const across = samples[side], along = samples[2 + end], corner = samples[4 + 2 * end + side]

  // A support function is convex. Either diagonal of this cell gives an
  // upper bound by linear interpolation. Take the tighter one, extending
  // only the excess beyond the sampled slopes by the exact axis spans.
  const h = Math.abs(y)
  const u = Math.min(h, Math.abs(x) / sx), v = Math.min(h, Math.abs(z) / sz)
  const diagonal = centre + corner - across - along
  const weight = diagonal < 0 ? Math.min(u, v) : Math.max(0, u + v - h)
  const reach = h * centre + u * (across - centre) + v * (along - centre) + weight * diagonal
  return reach + (Math.abs(x) - u * sx) * c.span[0] / 2 + (Math.abs(z) - v * sz) * c.frontZ
}

/** Conservative upper reach in mm from the instance origin. */
export function rockActualCrownMm(
  archetype: RockMassArchetype,
  nominalSizeMm: readonly [width: number, depth: number, height: number],
  pitchRad: number,
  rollRad: number,
): number {
  return verticalSupport(archetype, nominalSizeMm, pitchRad, rollRad, 1)
}

/** Conservative lower reach in mm from the instance origin. */
export function rockActualToeMm(
  archetype: RockMassArchetype,
  nominalSizeMm: readonly [width: number, depth: number, height: number],
  pitchRad: number,
  rollRad: number,
): number {
  return -verticalSupport(archetype, nominalSizeMm, pitchRad, rollRad, -1)
}
