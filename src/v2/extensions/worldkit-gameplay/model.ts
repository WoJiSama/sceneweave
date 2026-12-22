import type { Audience, CoreExtensionDescriptor } from '@sceneweave/core'
import { z } from 'zod'

export const worldKitMarkerColors = { portalCyan: '#62edff', portalViolet: '#af82ff', triggerAmber: '#ffc26c' } as const

export const DEFAULT_WORLDKIT_PHYSICS = Object.freeze({
  enabled: true,
  gravity: 22,
  jumpHeight: 1.35,
  jumpSpeed: 7.7,
  maxFallSpeed: 28,
  moveSpeed: 5.5,
  airControl: 0.45,
  stepHeight: 0.45,
  ceilingHeight: 12,
})

const markerSchema = z.object({
  id: z.string(),
  label: z.string(),
  xMm: z.int(),
  yMm: z.int(),
  radiusMm: z.int().positive(),
})

const portalSchema = markerSchema.extend({
  targetZoneId: z.string(),
  secret: z.boolean().optional(),
  revealed: z.boolean().optional(),
})

const triggerSchema = markerSchema.extend({
  message: z.string(),
  gmOnly: z.boolean().optional(),
  once: z.boolean().optional(),
})

const physicsSchema = z.object({
  enabled: z.boolean().default(DEFAULT_WORLDKIT_PHYSICS.enabled),
  gravity: z.number().default(DEFAULT_WORLDKIT_PHYSICS.gravity),
  jumpHeight: z.number().default(DEFAULT_WORLDKIT_PHYSICS.jumpHeight),
  jumpSpeed: z.number().default(DEFAULT_WORLDKIT_PHYSICS.jumpSpeed),
  maxFallSpeed: z.number().default(DEFAULT_WORLDKIT_PHYSICS.maxFallSpeed),
  moveSpeed: z.number().default(DEFAULT_WORLDKIT_PHYSICS.moveSpeed),
  airControl: z.number().default(DEFAULT_WORLDKIT_PHYSICS.airControl),
  stepHeight: z.number().default(DEFAULT_WORLDKIT_PHYSICS.stepHeight),
  ceilingHeight: z.number().default(DEFAULT_WORLDKIT_PHYSICS.ceilingHeight),
})

export const worldKitGameplaySchema = z.object({
  portals: z.array(portalSchema).default([]),
  triggers: z.array(triggerSchema).default([]),
  physics: physicsSchema.prefault({}),
  showColliderDebug: z.boolean().default(false),
}).prefault({})

export type WorldKitPortal = z.infer<typeof portalSchema>
export type WorldKitTrigger = z.infer<typeof triggerSchema>
export type WorldKitPhysics = z.infer<typeof physicsSchema>
export type WorldKitGameplayState = z.infer<typeof worldKitGameplaySchema>

export function parseWorldKitGameplayState(raw: unknown): WorldKitGameplayState {
  return worldKitGameplaySchema.parse(raw)
}

export const DEFAULT_WORLDKIT_GAMEPLAY_STATE = parseWorldKitGameplayState(undefined)

export function filterWorldKitGameplayForAudience(state: WorldKitGameplayState, audience: Audience): WorldKitGameplayState {
  if (audience === 'gm') return state
  return {
    portals: state.portals.filter(portal => !portal.secret || portal.revealed),
    triggers: state.triggers.filter(trigger => !trigger.gmOnly),
    physics: state.physics,
    showColliderDebug: false,
  }
}

export const worldKitGameplayCore: CoreExtensionDescriptor<WorldKitGameplayState> = {
  id: 'worldkit-gameplay',
  version: 1,
  parse: parseWorldKitGameplayState,
  filterForAudience(state, { audience, isVisiblePosition }) {
    const projection = filterWorldKitGameplayForAudience(state, audience)
    if (audience !== 'player' || !isVisiblePosition) return projection
    const allowed = ({ xMm, yMm }: { xMm: number; yMm: number }) => isVisiblePosition({ x: xMm, y: yMm })
    return { ...projection, portals: projection.portals.filter(allowed), triggers: projection.triggers.filter(allowed) }
  },
}
