import { z } from 'zod'
import { assertSafeJsonKeys, type CoreExtensionDescriptor, type ExtensionFilterContext } from '@sceneweave/core'

const num = z.number()
const nonnegative = num.nonnegative()
const name = z.string().refine(value => value.trim().length > 0, 'Expected a nonempty name')
const vec = z.tuple([num, num, num])
export type DirectorVec3 = z.infer<typeof vec>
export const directorEaseSchema = z.enum(['linear', 'in', 'out', 'inOut', 'smoothstep', 'cubicIn', 'cubicOut', 'cubicInOut'])
export type DirectorEase = z.infer<typeof directorEaseSchema>
export const directorRigSchema = z.enum(['fixed', 'orbit', 'dolly', 'crane', 'chase', 'firstLookAt'])
const ease = directorEaseSchema.optional()
const target = z.union([vec, name, z.looseObject({ actor: name, offset: vec.optional(), lead: num.optional() })])

export const directorPathSchema = z.looseObject({
  type: z.enum(['catmullrom', 'linear']).optional(), closed: z.boolean().optional(), tension: num.optional(),
  bankStrength: num.optional(), maxBank: nonnegative.optional(),
  points: z.array(z.union([vec, z.looseObject({ pos: vec, t: nonnegative.optional(), roll: num.optional() })])).min(2),
}).superRefine((path, ctx) => {
  let last = -Infinity
  path.points.forEach((point, i) => {
    if (!Array.isArray(point) && point.t !== undefined) {
      if (point.t <= last) ctx.addIssue({ code: 'custom', path: ['points', i, 't'], message: 'Waypoint times must increase strictly' })
      last = point.t
    }
  })
})
export type DirectorPathV1 = z.infer<typeof directorPathSchema>

export const directorActorSchema = z.looseObject({
  id: name, type: name, path: name.optional(), position: vec.optional(), rotation: vec.optional(), scale: z.union([num, vec]).optional(),
  startTime: nonnegative.optional(), endTime: nonnegative.optional(), duration: nonnegative.optional(), ease,
  src: z.string().optional(), clip: z.string().optional(), orientToPath: z.boolean().optional(), yawOffset: num.optional(),
  bankDamping: nonnegative.optional(), visible: z.boolean().optional(), visibleBefore: z.boolean().optional(), visibleAfter: z.boolean().optional(),
})
export type DirectorActorV1 = z.infer<typeof directorActorSchema>
export const directorShotSchema = z.looseObject({
  id: name.optional(), rig: directorRigSchema, start: nonnegative, end: nonnegative, blend: nonnegative.optional(), ease,
  fov: z.union([num, z.tuple([num, num])]).optional(), pos: target.optional(), eye: target.optional(), lookAt: target.optional(),
  path: name.optional(), lookPath: name.optional(), center: target.optional(), radius: nonnegative.optional(), height: num.optional(),
  startAngle: num.optional(), endAngle: num.optional(), from: target.optional(), to: target.optional(), arcHeight: num.optional(),
  arc: num.optional(), lookFrom: target.optional(), lookTo: target.optional(), fallbackLookAt: target.optional(),
  actor: name.optional(), target: target.optional(), offset: vec.optional(), localOffset: z.boolean().optional(), lookAhead: num.optional(),
  drift: z.union([vec, num]).optional(), sway: z.union([num, vec, z.looseObject({ amplitude: num.optional(), frequency: num.optional() })]).optional(),
  roll: num.optional(), rollFollow: num.optional(), damping: nonnegative.optional(), lookDamping: nonnegative.optional(),
})
export type DirectorShotV1 = z.infer<typeof directorShotSchema>

const range = { id: name.optional(), start: nonnegative, end: nonnegative, at: z.never().optional(), ease, fadeIn: nonnegative.optional(), fadeOut: nonnegative.optional() }
const point = { id: name.optional(), at: nonnegative, start: z.never().optional(), end: z.never().optional() }
const textFields = { text: z.string().optional(), subText: z.string().optional(), subtitle: z.string().optional(), alpha: num.optional(), opacity: num.optional() }
export const directorTrackSchema = z.discriminatedUnion('type', [
  z.looseObject({ ...range, type: z.literal('letterbox'), size: nonnegative.optional() }),
  z.looseObject({ ...range, type: z.literal('fade'), from: num.optional(), to: num.optional(), color: z.string().optional() }),
  z.looseObject({ ...range, type: z.literal('vignette'), intensity: nonnegative.optional() }),
  z.looseObject({ ...range, ...textFields, type: z.literal('title'), titleText: z.string().optional(), title: z.string().optional(),
    sub: z.string().optional(), font: z.string().optional(), letterSpacingFrom: num.optional(), letterSpacingTo: num.optional() }),
  z.looseObject({ ...range, ...textFields, type: z.literal('subtitle') }),
  z.looseObject({ ...range, type: z.literal('shake'), intensity: nonnegative.optional(), frequency: nonnegative.optional() }),
  z.looseObject({ ...point, type: z.literal('audio'), cue: z.string().optional(), src: z.string().optional(), volume: nonnegative.optional(), loop: z.boolean().optional() }),
  z.looseObject({ ...point, type: z.literal('env') }),
  z.looseObject({ ...point, type: z.literal('actorClip'), actor: name, clip: name, fade: nonnegative.optional() }),
  z.looseObject({ ...point, type: z.literal('event'), name, payload: z.json().optional() }),
])
export type DirectorTrackV1 = z.infer<typeof directorTrackSchema>

const scriptSchema = z.looseObject({
  schemaVersion: z.literal(1), id: name, title: z.string(), duration: num.positive(), cameraFar: num.positive().optional(),
  lockInput: z.boolean().optional(), hideHud: z.boolean().optional(), restoreCamera: z.boolean().optional(),
  paths: z.record(name, directorPathSchema).optional(), actors: z.array(directorActorSchema).optional(),
  shots: z.array(directorShotSchema).optional(), tracks: z.array(directorTrackSchema).optional(),
}).superRefine((script, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  function checkPath(id: string | undefined, field: (string | number)[]) {
    if (id !== undefined && !Object.hasOwn(script.paths ?? {}, id)) issue(field, `Unknown path: ${id}`)
  }
  for (const key of ['actors', 'shots', 'tracks'] as const) {
    const ids = new Set<string>()
    script[key]?.forEach(({ id }, i) => {
      if (id === undefined) return
      if (ids.has(id)) issue([key, i, 'id'], `Duplicate ID: ${id}`)
      ids.add(id)
    })
  }
  script.actors?.forEach((actor, i) => {
    const start = actor.startTime ?? 0, end = actor.endTime ?? script.duration
    if (end < start || end > script.duration) issue(['actors', i], 'Actor time is outside the script')
    checkPath(actor.path, ['actors', i, 'path'])
  })
  function checkRange(start: number, end: number, field: (string | number)[]) {
    if (start >= end || end > script.duration) issue(field, 'Expected 0 ≤ start < end ≤ duration')
  }
  script.shots?.forEach((shot, i) => {
    checkRange(shot.start, shot.end, ['shots', i])
    checkPath(shot.path, ['shots', i, 'path'])
    checkPath(shot.lookPath, ['shots', i, 'lookPath'])
  })
  script.tracks?.forEach((cue, i) => {
    if (cue.at === undefined) checkRange(cue.start, cue.end, ['tracks', i])
    else if (cue.at > script.duration) issue(['tracks', i, 'at'], 'Cue is outside the script')
    if (cue.type === 'audio' && !(cue.cue?.trim() || cue.src?.trim())) issue(['tracks', i], 'An audio cue or source is required')
  })
})

// Factory-specific actor options and host environment/event data must survive a v1 round trip.
const json = z.json()
export const worldKitDirectorScriptV1Schema = z.preprocess((raw, ctx) => {
  try { assertSafeJsonKeys(raw) } catch (error) {
    ctx.addIssue({ code: 'custom', message: String(error) })
    return z.NEVER
  }
  if (!json.safeParse(raw).success) {
    ctx.addIssue({ code: 'custom', message: 'Expected finite JSON data' })
    return z.NEVER
  }
  return raw
}, scriptSchema)
export type WorldKitDirectorScriptV1 = z.infer<typeof worldKitDirectorScriptV1Schema>
export const directorExtensionStateSchema = z.object({
  script: worldKitDirectorScriptV1Schema.optional(), showPaths: z.boolean().default(true), publishToPlayer: z.boolean().default(false),
})
export type DirectorExtensionState = z.infer<typeof directorExtensionStateSchema>
export const directorCore = {
  id: 'director', version: 1,
  parse: (raw: unknown) => directorExtensionStateSchema.parse(raw),
  filterForAudience(state: DirectorExtensionState, ctx: ExtensionFilterContext) {
    // V1 scripts contain unscoped world coordinates and arbitrary actor/event payloads.
    // Camera paths cannot be safely redacted point by point through a hidden space.
    if (state.publishToPlayer !== true || !state.script || ctx.hasRestrictedSpaces) return undefined
    return { script: state.script, showPaths: false, publishToPlayer: true }
  },
} satisfies CoreExtensionDescriptor<DirectorExtensionState>

export function validateWorldKitDirectorScript(script: unknown): { ok: boolean; errors: string[] } {
  const result = worldKitDirectorScriptV1Schema.safeParse(script)
  return result.success ? { ok: true, errors: [] } : {
    ok: false, errors: result.error.issues.map(issue => `${issue.path.join('.') || 'script'}: ${issue.message}`),
  }
}
