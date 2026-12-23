import type { Id, PointMm, WorldPointMm } from '@sceneweave/core'
import type { GeologyV2 } from './geology.js'
import { naturalNoise } from './natural-noise.js'
import type { RockLithology, RockMassArchetype, RockMassBoxProxyMm, RockMassInstanceV3 } from './rock-mass-types.js'

export type RockSizeMm = readonly [width: number, depth: number, height: number]
export type RockRotationRad = RockMassInstanceV3['rotationRad']
export type RockHostRef = Pick<RockMassInstanceV3, 'floorId' | 'hostId' | 'hostKind'>

export interface RockBeddingField {
  roll: number
  throwMm: number
  lithology: RockLithology
  shade: number
}

export interface RockSeat {
  point: WorldPointMm
  pitch: number
  yaw: number
  minimum?: number
  maximum?: number
  /** Optional explicit override roll (radians), e.g., shallow rim roll [2°, 2.5°]. */
  roll?: number
}

export interface RockFitHint {
  slide?: number
  lift?: number
  relief?: number
  wrapMm?: number
  archetype?: RockMassArchetype
  part?: string
  /** Optional inward/outward normal offset in mm. */
  insetMm?: number
}

export type RockAttempt = (size: RockSizeMm, fit?: RockFitHint) => RockMassInstanceV3 | undefined

export interface RockCandidate extends RockHostRef {
  id: Id
  bay: Id
  seed: number
  priority: 0 | 1 | 2 | 3
  field: RockBeddingField
  archetype: RockMassArchetype
  size: RockSizeMm
  /** Optional custom solver hook for specialized island/slope fitting; falls back to standard place(). */
  placeCustom?(attempt: RockAttempt, geology: GeologyV2): RockMassInstanceV3[] | undefined
  /** Re-evaluate contact on the actual host after every displacement. */
  seat(size: RockSizeMm, fit: RockFitHint): RockSeat | undefined
}

export const ROCK_TILE_SIZE_MM = 16_000
export const ROCK_DEG = Math.PI / 180
export const ROCK_PLAN_LIMIT = 480

export const rockTileKey = (p: PointMm) => Math.floor(p.x / ROCK_TILE_SIZE_MM) + ':' + Math.floor(p.y / ROCK_TILE_SIZE_MM)
export const rockClamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

export function rockHash(...values: (string | number)[]): number {
  let h = 0x811c9dc5
  for (const v of values) {
    const s = String(v)
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
    h = Math.imul(h ^ 0x9e3779b9, 0x85ebca6b)
  }
  h = Math.imul(h ^ h >>> 16, 0x7feb352d)
  h = Math.imul(h ^ h >>> 15, 0x846ca68b)
  return (h ^ h >>> 16) >>> 0
}

export const rockNoise = (key: number, channel: number) => rockHash(key, channel) / 0xffffffff

export function rockBeddingField(p: PointMm, seed: number, island = false): RockBeddingField {
  const tilt = naturalNoise(p.x / 24000, p.y / 24000, seed)
  const throwMm = (naturalNoise(p.x / 13500, p.y / 13500, seed ^ 0xf157) - .5) * 4400
  const roll = (seed & 1 ? -1 : 1) * (2 + 5 * tilt) * ROCK_DEG
  const lithology: RockLithology = island ? (seed & 2 ? 'basalt' : 'granite') : 'sandstone'
  return { roll, throwMm, lithology, shade: .84 + .21 * tilt }
}

export function rockVerticalHalf([w, d, h]: RockSizeMm, pitch: number, roll: number): number {
  return Math.ceil((Math.abs(Math.cos(pitch)) * (Math.abs(Math.sin(roll)) * w + Math.abs(Math.cos(roll)) * h)
    + Math.abs(Math.sin(pitch)) * d) / 2)
}

export function rockProxyBox(p: WorldPointMm, [w, d, h]: RockSizeMm, [pitch, yaw, roll]: RockRotationRad): RockMassBoxProxyMm {
  const a = Math.cos(pitch), b = Math.sin(pitch), c = Math.cos(yaw), s = Math.sin(yaw)
  const u = Math.cos(roll), v = Math.sin(roll)
  const half = (x: number, y: number, z: number) => Math.ceil((Math.abs(x) * w + Math.abs(y) * h + Math.abs(z) * d) / 2)
  const dx = half(c * u + s * b * v, s * b * u - c * v, s * a)
  const dy = half(c * b * v - s * u, s * v + c * b * u, c * a)
  const dz = rockVerticalHalf([w, d, h], pitch, roll)
  return {
    minX: p.x - dx, maxX: p.x + dx,
    minY: p.y - dy, maxY: p.y + dy,
    minElevationMm: p.elevationMm - dz, maxElevationMm: p.elevationMm + dz,
  }
}

export const rockShallowDip = (roll: number) => roll * .35 + Math.sign(roll) * 1.35 * ROCK_DEG

export function rockBoxAttached(geology: GeologyV2, floorId: Id, p: PointMm, box: RockMassBoxProxyMm): boolean {
  for (const x of [p.x, box.minX, box.maxX]) for (const y of [p.y, box.minY, box.maxY]) {
    if (geology.terrainIntervalsAt(floorId, { x, y }, 'excavated')
      .some(s => s.bottomElevationMm < box.maxElevationMm && s.topElevationMm > box.minElevationMm)) return true
  }
  return false
}
