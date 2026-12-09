import type { CoreExtensionDescriptor } from '@sceneweave/core'
import type { TerrainBoundsM, TerrainProviderV2, WorldKitColliderV2 } from '@sceneweave/terrain'
import { z } from 'zod'

export const walkthroughSchema = z.object({
  cameraMode: z.enum(['free', 'third', 'first']).default('free'),
  headBob: z.boolean().default(true),
  fowEnabled: z.boolean().default(false),
  fowMode: z.enum(['warcraft', 'shroud']).default('warcraft'),
  visionRadiusM: z.number().min(4).max(60).default(14),
  blockSight: z.boolean().default(true),
  previewAsPlayer: z.boolean().default(true),
})

export type WalkthroughState = z.infer<typeof walkthroughSchema>
export const walkthroughCore: CoreExtensionDescriptor<WalkthroughState> = {
  id: 'walkthrough', version: 1,
  parse: raw => walkthroughSchema.parse(raw),
  filterForAudience(state, { audience }) {
    if (audience === 'gm') return state
    const { fowEnabled, fowMode, visionRadiusM, blockSight } = state
    return { fowEnabled, fowMode, visionRadiusM, blockSight }
  },
}

/** Feet in world metres and vertical velocity in metres per second. */
export interface CharacterMotionState { x: number; y: number; z: number; vy: number; grounded: boolean }
/** World-space analogue axes and a single jump press. */
export interface CharacterMoveIntent { moveX: number; moveZ: number; jump?: boolean }
export interface WalkthroughPhysics {
  radius: number
  height: number
  stepHeight: number
  moveSpeed: number
  jumpSpeed: number
  maxFallSpeed: number
  /** Downward acceleration in m/s². Negative values pull the character upwards. */
  gravity: number
  /** Flight ceiling above the local supporting surface, measured at the head. */
  ceilingHeight: number
}
export const eyeHeight = 1.55
export const defaultPhysics: Readonly<WalkthroughPhysics> = {
  radius: 0.36, height: 1.7, stepHeight: 0.45, moveSpeed: 5.5, jumpSpeed: 7.7, gravity: 22, maxFallSpeed: 28, ceilingHeight: 12,
}

const epsilon = 1e-8
export function insetCoordinate(value: number, min: number, max: number, inset: number): number {
  const pad = Math.min(inset, (max - min) / 2)
  return Math.max(min + pad, Math.min(max - pad, value))
}

function gap(value: number, min: number, max: number): number {
  return Math.max(min - value, value - max, 0)
}

export function overlapsFootprint(x: number, z: number, box: WorldKitColliderV2, radius: number): boolean {
  const dx = gap(x, box.minX, box.maxX), dz = gap(z, box.minZ, box.maxZ)
  return dx * dx + dz * dz < radius * radius - epsilon
}

function supportHeight(x: number, z: number, feet: number, rise: number, terrain: TerrainProviderV2,
  boxes: readonly WorldKitColliderV2[], radius: number): number {
  // A deck above the character is a ceiling. The terrain bed underneath is still walkable.
  const deck = terrain.getHeightAt(x, z)
  let floor = deck <= feet + rise + epsilon ? deck : terrain.getGroundHeightAt(x, z)
  let onIncline: boolean | undefined
  for (const box of boxes) {
    if (box.maxY <= floor || box.maxY > feet + (box.kind === 'platform' ? rise : 0) + epsilon || !overlapsFootprint(x, z, box, radius)) continue
    // The compiler approximates a ramp with small AABBs. Its terrain provider has the exact inclined deck.
    if (box.tag === 'ramp' && deck <= feet + rise + epsilon) {
      onIncline ??= terrain.getSurfaceType(x, z) === 'stairs'
      if (onIncline) continue
    }
    floor = box.maxY
  }
  return floor
}

function ceilingAt(x: number, z: number, head: number, boxes: readonly WorldKitColliderV2[], p: WalkthroughPhysics): number {
  let ceiling = Infinity
  for (const box of boxes) {
    if (box.minY >= head - epsilon && box.minY < ceiling && overlapsFootprint(x, z, box, p.radius)) ceiling = box.minY
  }
  return ceiling
}

function moveOnAxis(axis: 'x' | 'z', target: number, body: CharacterMotionState, rise: number,
  terrain: TerrainProviderV2, boxes: readonly WorldKitColliderV2[], p: WalkthroughPhysics): void {
  const alongX = axis === 'x', start = body[axis], other = alongX ? body.z : body.x
  if (target === start) return
  const head = body.y + p.height
  for (const box of boxes) {
    if (head <= box.minY + epsilon || body.y >= box.maxY - epsilon ||
        (box.kind === 'platform' && box.maxY <= body.y + rise + epsilon)) continue
    const distance = alongX ? gap(other, box.minZ, box.maxZ) : gap(other, box.minX, box.maxX)
    if (distance >= p.radius) continue
    // Sweep the circular footprint against the face or its rounded corner, even for a very thin wall.
    const reach = Math.sqrt(p.radius * p.radius - distance * distance)
    const near = (alongX ? box.minX : box.minZ) - reach, far = (alongX ? box.maxX : box.maxZ) + reach
    if (target > start && start <= near + epsilon) target = Math.min(target, Math.max(start, near))
    if (target < start && start >= far - epsilon) target = Math.max(target, Math.min(start, far))
    if (start > near + epsilon && start < far - epsilon && (target - start) * (start - (near + far) / 2) < 0) target = start
  }
  if (target === start) return
  function canStand(at: number): boolean {
    const x = alongX ? at : body.x, z = alongX ? body.z : at
    if (!terrain.isInsidePlayable(x, z)) return false
    const floor = supportHeight(x, z, body.y, rise, terrain, boxes, p.radius)
    return floor <= body.y + epsilon || (floor <= body.y + rise + epsilon &&
      floor + p.height <= ceilingAt(x, z, head, boxes, p) + epsilon)
  }
  if (!canStand(target)) {
    // Locate a cliff or a step without headroom while preserving motion along the other axis.
    let inside = start, outside = target
    for (let i = 0; i < 12; i++) {
      const mid = (inside + outside) / 2
      if (canStand(mid)) inside = mid
      else outside = mid
    }
    target = inside
  }
  body[axis] = target
}

export function resolveCharacterMove(state: CharacterMotionState, intent: CharacterMoveIntent, dt: number,
  terrain: TerrainProviderV2, colliders: readonly WorldKitColliderV2[], physics?: Partial<WalkthroughPhysics>): CharacterMotionState {
  if (!Number.isFinite(dt) || dt <= 0) return state
  const p = physics ? { ...defaultPhysics, ...physics } : defaultPhysics
  const bounds = terrain.getBounds(), body = { ...state }
  body.x = insetCoordinate(body.x, bounds.minX, bounds.maxX, p.radius)
  body.z = insetCoordinate(body.z, bounds.minZ, bounds.maxZ, p.radius)
  const scale = p.moveSpeed / Math.max(1, Math.hypot(intent.moveX, intent.moveZ))
  const dx = intent.moveX * scale * dt, dz = intent.moveZ * scale * dt
  const minX = body.x + Math.min(0, dx) - p.radius, maxX = body.x + Math.max(0, dx) + p.radius
  const minZ = body.z + Math.min(0, dz) - p.radius, maxZ = body.z + Math.max(0, dz) + p.radius
  const boxes = colliders.filter(b => b.maxX >= minX && b.minX <= maxX && b.maxZ >= minZ && b.minZ <= maxZ)
  if (intent.jump && body.grounded) { body.vy = p.jumpSpeed; body.grounded = false }
  const steps = Math.ceil(Math.max(dt * 60, Math.hypot(dx, dz) / Math.max(0.05, p.radius / 2)))
  const h = dt / steps
  for (let i = 0; i < steps; i++) {
    const rise = body.grounded && p.gravity >= 0 ? p.stepHeight : 0
    moveOnAxis('x', insetCoordinate(body.x + dx / steps, bounds.minX, bounds.maxX, p.radius), body, rise, terrain, boxes, p)
    moveOnAxis('z', insetCoordinate(body.z + dz / steps, bounds.minZ, bounds.maxZ, p.radius), body, rise, terrain, boxes, p)
    const floor = supportHeight(body.x, body.z, body.y, rise, terrain, boxes, p.radius)
    if (body.grounded && p.gravity >= 0 && floor >= body.y - p.stepHeight - epsilon) {
      body.y = floor; body.vy = 0
      continue
    }
    const nextVy = Math.max(-p.maxFallSpeed, body.vy - p.gravity * h)
    const nextY = body.y + (body.vy + nextVy) * 0.5 * h
    body.vy = nextVy
    body.grounded = false
    if (nextY > body.y) {
      const ceiling = ceilingAt(body.x, body.z, body.y + p.height, boxes, p)
      const limit = Math.min(ceiling, floor + Math.max(p.height, p.ceilingHeight)) - p.height
      body.y = Math.max(body.y, Math.min(nextY, limit))
      if (nextY >= limit) body.vy = 0
    } else if (nextY <= floor + epsilon) {
      body.y = floor; body.vy = 0; body.grounded = true
    } else body.y = nextY
  }
  return body
}

export interface FogOfWarInput {
  bounds: TerrainBoundsM
  resolution: number
  viewerX: number; viewerY: number; viewerZ: number
  radiusM: number
  blockSight: boolean
  colliders: readonly WorldKitColliderV2[]
  prevExplored?: Uint8Array
}

/** Exact segment/slab intersection on the horizontal slice through the viewer's eyes. */
function occludes(box: WorldKitColliderV2, x: number, z: number, dx: number, dz: number): boolean {
  let enter = 0, exit = 1
  if (dx === 0) {
    if (x < box.minX || x > box.maxX) return false
  } else {
    const a = (box.minX - x) / dx, b = (box.maxX - x) / dx
    enter = Math.max(enter, Math.min(a, b)); exit = Math.min(exit, Math.max(a, b))
    if (enter > exit) return false
  }
  if (dz === 0) return z >= box.minZ && z <= box.maxZ
  const a = (box.minZ - z) / dz, b = (box.maxZ - z) / dz
  return Math.max(enter, Math.min(a, b)) <= Math.min(exit, Math.max(a, b))
}

const sectorCount = 64
const sectorOf = (angle: number) => Math.floor((angle + Math.PI) * (sectorCount / (2 * Math.PI)))

// On dense maps a ray only needs boxes in its angular sector. The projected bounding circle
// conservatively includes every direction that can hit the box, including across the ±π seam.
function sightSectors(boxes: WorldKitColliderV2[], x: number, z: number) {
  const sectors = Array.from({ length: sectorCount }, () => [] as WorldKitColliderV2[])
  for (const box of boxes) {
    const cx = (box.minX + box.maxX) / 2 - x, cz = (box.minZ + box.maxZ) / 2 - z
    const distance = Math.hypot(cx, cz), radius = Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ) / 2
    if (distance <= radius) { for (const sector of sectors) sector.push(box); continue }
    const angle = Math.atan2(cz, cx), halfAngle = Math.asin(radius / distance)
    const first = sectorOf(angle - halfAngle - epsilon), last = sectorOf(angle + halfAngle + epsilon)
    for (let i = first; i <= last; i++) sectors[(i + sectorCount) % sectorCount].push(box)
  }
  return sectors
}

/** Row-major cell centres, starting at (minX, minZ). Input exploration is always immutable. */
export function computeFogOfWarGrid({ bounds, resolution, viewerX, viewerY, viewerZ, radiusM, blockSight, colliders, prevExplored }: FogOfWarInput):
  { visible: Uint8Array; explored: Uint8Array } {
  if (!Number.isSafeInteger(resolution) || resolution < 1) throw new RangeError('Expected a positive integer fog resolution')
  const visible = new Uint8Array(resolution * resolution)
  const explored = prevExplored?.length === visible.length ? prevExplored.map(value => value ? 255 : 0) : new Uint8Array(visible.length)
  const eye = viewerY + eyeHeight, radiusSq = radiusM * radiusM
  const blockers = blockSight ? colliders.filter(b => b.kind === 'solid' && eye >= b.minY && eye <= b.maxY &&
    gap(viewerX, b.minX, b.maxX) ** 2 + gap(viewerZ, b.minZ, b.maxZ) ** 2 <= radiusSq) : []
  const sectors = blockers.length > 24 ? sightSectors(blockers, viewerX, viewerZ) : undefined
  const cellX = (bounds.maxX - bounds.minX) / resolution, cellZ = (bounds.maxZ - bounds.minZ) / resolution
  for (let row = 0; row < resolution; row++) {
    const dz = bounds.minZ + (row + 0.5) * cellZ - viewerZ
    if (dz * dz > radiusSq) continue
    for (let col = 0; col < resolution; col++) {
      const dx = bounds.minX + (col + 0.5) * cellX - viewerX
      if (dx * dx + dz * dz > radiusSq) continue
      const candidates = sectors?.[sectorOf(Math.atan2(dz, dx)) % sectorCount] ?? blockers
      if (candidates.some(b => occludes(b, viewerX, viewerZ, dx, dz))) continue
      visible[row * resolution + col] = explored[row * resolution + col] = 255
    }
  }
  return { visible, explored }
}
