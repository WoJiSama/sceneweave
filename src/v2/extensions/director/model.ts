import { z } from 'zod'
import { assertSafeJsonKeys, type CoreExtensionDescriptor, type ExtensionFilterContext, type WorldViewV2 } from '@sceneweave/core'
import { createTerrainProvider } from '@sceneweave/terrain'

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
type Target = z.infer<typeof target>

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
  filterForAudience(state: DirectorExtensionState, _ctx: ExtensionFilterContext) {
    if (state.publishToPlayer !== true || !state.script) return undefined
    return { script: state.script, showPaths: false, publishToPlayer: true }
  },
} satisfies CoreExtensionDescriptor<DirectorExtensionState>

export function validateWorldKitDirectorScript(script: unknown): { ok: boolean; errors: string[] } {
  const result = worldKitDirectorScriptV1Schema.safeParse(script)
  return result.success ? { ok: true, errors: [] } : {
    ok: false, errors: result.error.issues.map(issue => `${issue.path.join('.') || 'script'}: ${issue.message}`),
  }
}

const unit = (t: number) => Number.isNaN(t) ? 0 : Math.min(1, Math.max(0, t))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export function evaluateEase(ease: DirectorEase | undefined, progress: number): number {
  const t = unit(progress)
  switch (ease) {
    case 'in': return t * t
    case 'out': return 1 - (1 - t) ** 2
    case 'inOut': return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2
    case 'smoothstep': return t * t * (3 - 2 * t)
    case 'cubicIn': return t ** 3
    case 'cubicOut': return 1 - (1 - t) ** 3
    case 'cubicInOut': return t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3
    default: return t
  }
}

const origin: DirectorVec3 = [0, 0, 0]
const defaultEye: DirectorVec3 = [0, 2, 8]
const forward: DirectorVec3 = [0, 0, 1]
const mix = (a: DirectorVec3, b: DirectorVec3, t: number): DirectorVec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
const add = (a: DirectorVec3, b: DirectorVec3, t = 1): DirectorVec3 => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t]
const length = (a: DirectorVec3) => Math.hypot(...a)
function distanceSquared(a: DirectorVec3, b: DirectorVec3) {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2]
  return x * x + y * y + z * z
}
const distance = (a: DirectorVec3, b: DirectorVec3) => Math.sqrt(distanceSquared(a, b))
const normalize = (v: DirectorVec3, fallback: DirectorVec3 = forward): DirectorVec3 => {
  const n = length(v)
  return n ? [v[0] / n, v[1] / n, v[2] / n] : [...fallback]
}
const cross = (a: DirectorVec3, b: DirectorVec3): DirectorVec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: DirectorVec3, b: DirectorVec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const directorPointPosition = (p: DirectorPathV1['points'][number]): DirectorVec3 => Array.isArray(p) ? p : p.pos

function upperBound(values: ArrayLike<number>, value: number) {
  let low = 0, high = values.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (values[mid] <= value) low = mid + 1
    else high = mid
  }
  return low
}

// WorldKit v1 constructs a centripetal curve (its serialized tension is preserved), then
// measures 64 chords per segment. Linear paths use their exact segment lengths.
function compilePath(path: DirectorPathV1) {
  const controls = path.points.map(p => ({ pos: [...directorPointPosition(p)] as DirectorVec3, t: Array.isArray(p) ? undefined : p.t }))
  const vertices = controls.map(p => p.pos)
  const { type, closed } = path
  if (vertices.length < 2) throw new RangeError('A Director path needs at least two points')
  if (path.closed && vertices.length > 2 && distance(vertices[0], vertices.at(-1)!) === 0) vertices.pop()
  const count = vertices.length, segments = path.closed ? count : count - 1
  function vertex(i: number): DirectorVec3 {
    if (path.closed) return vertices[(i + count) % count]
    if (i < 0) return mix(vertices[0], vertices[1], -1)
    if (i >= count) return mix(vertices[count - 1], vertices[count - 2], -1)
    return vertices[i]
  }
  const curves = Array.from({ length: segments }, (_, i) => {
    const b = vertex(i), c = vertex(i + 1)
    if (path.type === 'linear') return (t: number) => mix(b, c, t)
    const a = vertex(i - 1), d = vertex(i + 2)
    const chord = (p: DirectorVec3, q: DirectorVec3, fallback: number) => {
      const interval = Math.pow(distanceSquared(p, q), 0.25)
      return interval < 1e-4 ? fallback : interval
    }
    const bc = chord(b, c, 1), ab = chord(a, b, bc), cd = chord(c, d, bc)
    const first = (k: number) => bc * ((b[k] - a[k]) / ab - (c[k] - a[k]) / (ab + bc) + (c[k] - b[k]) / bc)
    const last = (k: number) => bc * ((c[k] - b[k]) / bc - (d[k] - b[k]) / (bc + cd) + (d[k] - c[k]) / cd)
    const coordinate = (k: number) => {
      const m = first(k), n = last(k), start = b[k]
      const quadratic = -3 * start + 3 * c[k] - 2 * m - n, cubic = 2 * start - 2 * c[k] + m + n
      return (t: number, t2: number, t3: number) => start + m * t + quadratic * t2 + cubic * t3
    }
    const x = coordinate(0), y = coordinate(1), z = coordinate(2)
    return (t: number): DirectorVec3 => {
      const t2 = t * t, t3 = t2 * t
      return [x(t, t2, t3), y(t, t2, t3), z(t, t2, t3)]
    }
  })
  const steps = path.type === 'linear' ? 1 : 64, divisions = segments * steps
  const lengths = new Float64Array(divisions + 1)
  let previous = vertices[0]
  for (let i = 1; i <= divisions; i++) {
    const at = (i / divisions) * segments, segment = Math.min(segments - 1, Math.floor(at))
    const point = curves[segment](at - segment)
    lengths[i] = lengths[i - 1] + distance(previous, point)
    previous = point
  }
  const total = lengths[divisions]
  if (!Number.isFinite(total)) throw new RangeError('Path length must be finite')
  function parameter(u: number) {
    if (u <= 0 || total === 0) return 0
    if (u >= 1) return segments
    const dist = u * total
    if (dist >= total) return segments
    const next = upperBound(lengths, dist), last = next - 1
    return ((last + (dist - lengths[last]) / (lengths[next] - lengths[last])) / divisions) * segments
  }
  function position(u: number): DirectorVec3 {
    if (u <= 0 || total === 0) return [...vertices[0]]
    if (u >= 1) return [...vertex(segments)]
    const part = parameter(u), i = Math.min(segments - 1, Math.floor(part))
    return curves[i](part - i)
  }
  const times: number[] = [], distances: number[] = []
  path.points.forEach((p, i) => {
    if (!Array.isArray(p) && p.t !== undefined) {
      times.push(p.t)
      distances.push(total ? lengths[i * steps] / total : i / segments)
    }
  })
  const clock = compileWaypointClock(times, distances)
  function matches(other: DirectorPathV1) {
    return type === other.type && closed === other.closed && controls.length === other.points.length && other.points.every((point, i) => {
      const pos = directorPointPosition(point), old = controls[i]
      return pos[0] === old.pos[0] && pos[1] === old.pos[1] && pos[2] === old.pos[2] && (Array.isArray(point) ? undefined : point.t) === old.t
    })
  }
  return { position, clock, parameter, total, segments, matches }
}

// Monotone cubic interpolation of waypoint times prevents overshoot between speed changes.
function compileWaypointClock(times: number[], distances: number[]) {
  if (!times.length) return (progress: number) => progress
  const absolute = times.at(-1)! > 1, first = distances[0], last = distances.at(-1)!
  if (!absolute) {
    const approach = times[0] === 0 ? first / 2 : 0, departure = times.at(-1) === 1 ? (1 - last) / 2 : 0
    for (let i = 0; i < times.length; i++) times[i] = lerp(approach, 1 - departure, times[i])
  }
  if (first > 0 && times[0] > 0) { times.unshift(0); distances.unshift(0) }
  if (last < 1) {
    const end = absolute ? times.at(-1)! / (last || 0.5) : 1
    if (end > times.at(-1)!) { times.push(end); distances.push(1) }
  }
  const spans = times.slice(1).map((t, i) => t - times[i])
  const speeds = spans.map((s, i) => (distances[i + 1] - distances[i]) / s)
  const slopes = times.map((_, i) => {
    if (i === 0) return speeds[0] ?? 0
    if (i === times.length - 1) return speeds[i - 1]
    if (!speeds[i] || !speeds[i - 1]) return 0
    const a = 2 * spans[i] + spans[i - 1], b = 2 * spans[i - 1] + spans[i]
    return (a + b) / (a / speeds[i - 1] + b / speeds[i])
  })
  return (progress: number, duration?: number) => {
    const t = absolute ? progress * (duration ?? times.at(-1)!) : progress
    const next = upperBound(times, t), i = next - 1
    if (next === 0) return first
    if (next === times.length) return distances[i]
    const span = spans[i], u = (t - times[i]) / span
    if (!Number.isFinite(slopes[i]) || !Number.isFinite(slopes[next])) return lerp(distances[i], distances[next], u)
    const u2 = u * u, u3 = u2 * u
    return (2 * u3 - 3 * u2 + 1) * distances[i] + (u3 - 2 * u2 + u) * span * slopes[i]
      + (-2 * u3 + 3 * u2) * distances[next] + (u3 - u2) * span * slopes[next]
  }
}

export interface DirectorPathSample { pos: DirectorVec3; tangent: DirectorVec3 }
// World views and edit commands replace path objects. Weak entries release their arc tables with the view.
const compiledPaths = new WeakMap<DirectorPathV1, ReturnType<typeof compilePath>>()
function curveFor(path: DirectorPathV1) {
  let curve = compiledPaths.get(path)
  if (!curve?.matches(path)) { curve = compilePath(path); compiledPaths.set(path, curve) }
  return curve
}
function pathBasis(path: DirectorPathV1, curve: ReturnType<typeof compilePath>, progress01: number) {
  const { position } = curve, u = unit(progress01), h = 0.002
  const start = path.closed ? u - h : Math.max(0, Math.min(1 - 2 * h, u - h))
  const at = (p: number) => position(p < 0 || p > 1 ? p - Math.floor(p) : p)
  const mid = start + h, a = at(start), b = at(mid), c = at(start + 2 * h)
  const incoming = add(b, a, -1), outgoing = add(c, b, -1)
  const dir = path.closed || u === mid ? add(incoming, outgoing) : u < mid ? incoming : outgoing
  const tangent = normalize(dir, normalize(length(outgoing) ? outgoing : incoming))
  let right = cross([0, 1, 0], tangent)
  if (length(right) < 1e-6) {
    const side = normalize(cross([0, 1, 0], outgoing), normalize(cross([0, 1, 0], incoming), [1, 0, 0]))
    right = add(side, tangent, -dot(side, tangent))
  }
  right = normalize(right, [1, 0, 0])
  let bank = 0
  if (curve.total && Math.hypot(incoming[0], incoming[2]) > length(incoming) * 1e-12 && Math.hypot(outgoing[0], outgoing[2]) > length(outgoing) * 1e-12) {
    const angle = Math.atan2(incoming[2] * outgoing[0] - incoming[0] * outgoing[2], incoming[0] * outgoing[0] + incoming[2] * outgoing[2])
    const limit = path.maxBank ?? 0.65
    bank = Math.min(limit, Math.max(-limit, angle * (path.bankStrength ?? 0.85) / (h * curve.total)))
  }
  const parameter = curve.parameter(u), segment = Math.min(curve.segments - 1, Math.floor(parameter))
  const roll = (i: number) => { const p = path.points[i % path.points.length]; return Array.isArray(p) ? 0 : p.roll ?? 0 }
  bank += lerp(roll(segment), roll(segment + 1), parameter - segment)
  const up = cross(tangent, right)
  right = add(add(origin, right, Math.cos(bank)), up, -Math.sin(bank))
  return { pos: position(u), tangent, right, up: cross(tangent, right) }
}
/** Arc-length progress, identical to WorldKit SplinePath.sample. Shot and actor clocks separately apply waypoint times. */
export function sampleDirectorPath(path: DirectorPathV1, progress01: number): DirectorPathSample {
  const { pos, tangent } = pathBasis(path, curveFor(path), progress01)
  return { pos, tangent }
}
/** Preserve every linear corner and reuse one arc table for all the preview vertices. */
export function directorPathPolyline(path: DirectorPathV1): DirectorVec3[] {
  if (path.type === 'linear') {
    const points = path.points.map(directorPointPosition)
    return path.closed ? [...points, points[0]] : points
  }
  const curve = curveFor(path), steps = Math.max(64, path.points.length * 16)
  return Array.from({ length: steps + 1 }, (_, i) => curve.position(i / steps))
}
function sampleAtTime(path: DirectorPathV1, progress: number, duration: number) {
  const curve = curveFor(path)
  return pathBasis(path, curve, duration > 0 ? curve.clock(unit(progress), duration) : unit(progress))
}

export interface DirectorCameraFrame { pos: DirectorVec3; lookAt: DirectorVec3; fov: number }
export interface DirectorFrame {
  camera?: DirectorCameraFrame
  letterbox: number
  fade: { opacity: number; color: string }
  vignette: number
  title?: { text: string; subText: string; alpha: number }
  subtitle?: { text: string; alpha: number }
}

function pathById(script: WorldKitDirectorScriptV1, id?: string) {
  return id && script.paths && Object.hasOwn(script.paths, id) ? script.paths[id] : undefined
}
function actorPose(script: WorldKitDirectorScriptV1, id: string, time: number) {
  const actor = script.actors?.find(actor => actor.id === id)
  if (!actor || actor.visible === false) return
  const start = actor.startTime ?? 0, end = actor.endTime ?? Infinity
  if ((time < start && !actor.visibleBefore) || (time > end && actor.visibleAfter === false)) return
  const path = pathById(script, actor.path)
  if (path) {
    const last = path.points.at(-1)!, lastTime = Array.isArray(last) ? 0 : last.t ?? 0
    const duration = actor.endTime !== undefined ? end - start : actor.duration ?? (lastTime > 1 ? lastTime : 1)
    return sampleAtTime(path, evaluateEase(actor.ease, duration > 0 ? (time - start) / duration : Number(time >= start)), duration)
  }
  const [x, y, z] = actor.rotation ?? origin
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z)
  const tangent: DirectorVec3 = [sy, -sx * cy, cx * cy], right: DirectorVec3 = [cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz]
  return { pos: actor.position ?? origin, tangent, right, up: cross(tangent, right) }
}
function shotPose(script: WorldKitDirectorScriptV1, shot: DirectorShotV1, time: number, baseFov: number, actorTime = time): DirectorCameraFrame {
  const span = shot.end - shot.start
  const t = evaluateEase(shot.ease ?? (shot.rig === 'crane' ? 'smoothstep' : 'linear'), (time - shot.start) / span)
  function resolve(ref: Target | undefined, fallback: DirectorVec3): DirectorVec3 {
    if (Array.isArray(ref)) return [...ref]
    if (ref === undefined) return [...fallback]
    const pose = actorPose(script, typeof ref === 'string' ? ref : ref.actor, actorTime)
    if (!pose) return [...fallback]
    return typeof ref === 'string' ? [...pose.pos] : add(add(pose.pos, ref.offset ?? origin), pose.tangent, ref.lead ?? 0)
  }
  const fallback = resolve(shot.fallbackLookAt, origin)
  let lookAt = resolve(shot.lookAt, fallback), pos: DirectorVec3
  switch (shot.rig) {
    case 'dolly': {
      const path = pathById(script, shot.path), focus = pathById(script, shot.lookPath)
      pos = path ? sampleAtTime(path, t, span).pos : resolve(shot.pos ?? shot.eye, defaultEye)
      if (focus) lookAt = sampleAtTime(focus, t, span).pos
      break
    }
    case 'orbit': {
      const center = resolve(shot.center, fallback), radius = shot.radius ?? 10, start = shot.startAngle ?? 0
      const angle = lerp(start, shot.endAngle ?? start + Math.PI * 2, t)
      pos = add(center, [radius * Math.cos(angle), shot.height ?? 3, radius * Math.sin(angle)])
      if (!shot.lookAt) lookAt = center
      break
    }
    case 'crane': {
      const from = resolve(shot.from, defaultEye), to = resolve(shot.to, from)
      pos = mix(from, to, t)
      pos[1] += Math.sin(Math.PI * t) * (shot.arcHeight ?? shot.arc ?? 0.12 * Math.hypot(to[0] - from[0], to[2] - from[2]))
      const first = resolve(shot.lookFrom ?? shot.lookAt, fallback)
      const focus = shot.lookTo ?? shot.lookAt
      lookAt = mix(first, focus === undefined ? first : resolve(focus, shot.fallbackLookAt ? fallback : first), t)
      break
    }
    case 'chase': {
      const ref = shot.target ?? shot.actor, id = typeof ref === 'string' ? ref : !Array.isArray(ref) ? ref?.actor : undefined
      const subject = resolve(ref, fallback), pose = id ? actorPose(script, id, actorTime) : undefined
      const offset = shot.offset ?? [0, 3, -10]
      if (pose && shot.localOffset !== false) {
        pos = add(add(add(subject, pose.right, offset[0]), pose.up, offset[1]), pose.tangent, offset[2])
      } else {
        pos = add(subject, offset)
        if (id && !pose) pos = resolve(shot.eye ?? shot.pos, pos)
      }
      lookAt = pose ? add(subject, pose.tangent, shot.lookAhead ?? 8) : subject
      break
    }
    case 'firstLookAt': {
      pos = resolve(shot.eye, defaultEye)
      const sway = shot.sway
      const amp = typeof sway === 'number' ? sway : !Array.isArray(sway) ? sway?.amplitude ?? 0 : 0
      const axes = Array.isArray(sway) ? sway : [amp, 0.55 * amp, 0.28 * amp]
      const phase = time * 2 * Math.PI * (typeof sway === 'object' && !Array.isArray(sway) ? sway.frequency ?? 0.65 : 0.65)
      pos = add(pos, [axes[0] * Math.sin(phase), axes[1] * Math.sin(phase * 0.73), axes[2] * Math.sin(phase * 1.17)])
      break
    }
    case 'fixed': {
      pos = resolve(shot.pos ?? shot.eye, defaultEye)
      if (Array.isArray(shot.drift)) pos = add(pos, shot.drift, t)
      else if (shot.drift) pos = add(pos, normalize(add(lookAt, pos, -1), origin), shot.drift * t)
      break
    }
  }
  const fov = Array.isArray(shot.fov) ? lerp(...shot.fov, t) : shot.fov ?? baseFov
  return { pos, lookAt, fov: Math.min(179, Math.max(1, fov)) }
}

function blendCamera(a: DirectorCameraFrame, b: DirectorCameraFrame, t: number): DirectorCameraFrame {
  const pos = mix(a.pos, b.pos, t)
  let lookAt = mix(a.lookAt, b.lookAt, t)
  const first = add(a.lookAt, a.pos, -1), last = add(b.lookAt, b.pos, -1)
  const n = length(first), m = length(last)
  if (n && m && dot(first, last) < -0.99 * n * m) {
    // Opposing shots need a rotation; a linear target could pass through the eye.
    const dir = normalize(first), end = normalize(last), cosine = Math.max(-1, dot(dir, end))
    const axis = cosine + 1 < 1e-8
      ? normalize(Math.abs(dir[0]) > Math.abs(dir[2]) ? [-dir[1], dir[0], 0] : [0, -dir[2], dir[1]])
      : normalize(cross(dir, end))
    const angle = Math.acos(Math.min(1, cosine)) * t
    const rotated = add(add(origin, dir, Math.cos(angle)), cross(axis, dir), Math.sin(angle))
    lookAt = add(pos, rotated, lerp(n, m, t))
  }
  return { pos, lookAt, fov: lerp(a.fov, b.fov, t) }
}
function cameraAt(script: WorldKitDirectorScriptV1, time: number, baseFov: number) {
  const shots = script.shots ?? []
  let shot: DirectorShotV1 | undefined
  for (const candidate of shots) {
    if (candidate.start <= time && candidate.end >= time && (!shot || candidate.start >= shot.start)) shot = candidate
  }
  if (!shot) return
  const current = shotPose(script, shot, time, baseFov)
  if (!shot.blend || time >= shot.start + shot.blend) return current
  let previous: DirectorShotV1 | undefined, last = -Infinity
  for (const candidate of shots) {
    if (candidate.start >= shot.start) continue
    const end = Math.min(shot.start, candidate.end)
    if (end > last || (end === last && previous && candidate.start > previous.start)) { previous = candidate; last = end }
  }
  // During a seek the outgoing shot clock stops at the cut, while referenced actors
  // are sampled at the current timeline time by the WorldKit actor manager.
  return previous ? blendCamera(shotPose(script, previous, last, baseFov, time), current, evaluateEase('smoothstep', (time - shot.start) / shot.blend)) : current
}

export function evaluateDirectorFrame(script: WorldKitDirectorScriptV1, timeSec: number, baseFov = 60): DirectorFrame {
  const time = Math.max(0, Math.min(script.duration, Number.isNaN(timeSec) ? 0 : timeSec))
  const frame: DirectorFrame = { letterbox: 0, fade: { opacity: 0, color: '#050608' }, vignette: 0 }
  const camera = cameraAt(script, time, baseFov)
  if (camera) frame.camera = camera
  let shake = 0, frequency = 12
  for (const cue of script.tracks ?? []) {
    if (cue.at !== undefined || time < cue.start || time > cue.end) continue
    const t = (time - cue.start) / (cue.end - cue.start)
    const envelope = (fade = 0) => {
      const enter = cue.fadeIn ?? fade, exit = cue.fadeOut ?? fade
      return (enter ? evaluateEase('smoothstep', (time - cue.start) / enter) : 1)
        * (exit ? evaluateEase('smoothstep', (cue.end - time) / exit) : 1)
    }
    switch (cue.type) {
      case 'letterbox': frame.letterbox = unit((cue.size ?? 0.1) * envelope()); break
      case 'fade': frame.fade = { opacity: unit(lerp(cue.from ?? 0, cue.to ?? 1, evaluateEase(cue.ease, t))), color: cue.color ?? '#050608' }; break
      case 'vignette': frame.vignette = unit((cue.intensity ?? 0.5) * envelope()); break
      case 'title': frame.title = { text: cue.titleText ?? cue.text ?? cue.title ?? '', subText: cue.subText ?? cue.subtitle ?? cue.sub ?? '', alpha: unit((cue.alpha ?? cue.opacity ?? 1) * envelope(0.35)) }; break
      case 'subtitle': frame.subtitle = { text: cue.text ?? cue.subText ?? cue.subtitle ?? '', alpha: unit((cue.alpha ?? cue.opacity ?? 1) * envelope(0.15)) }; break
      case 'shake': shake = (cue.intensity ?? 0.2) * envelope() * (cue.fadeOut === undefined ? 1 - evaluateEase('smoothstep', t) : 1); frequency = cue.frequency ?? 12; break
    }
  }
  if (camera && shake) {
    const phase = time * 2 * Math.PI * frequency
    camera.pos = add(camera.pos, [Math.sin(phase + 0.6), 0.64 * Math.sin(phase * 1.31 + 1.2), 0.28 * Math.sin(phase * 0.83)], shake)
  }
  return frame
}

export type DirectorPreset = 'flyover' | 'orbit-reveal'
export function createPresetDirectorScript(view: WorldViewV2, preset: DirectorPreset): WorldKitDirectorScriptV1 {
  const terrain = createTerrainProvider(view)
  const { minX, maxX, minZ, maxZ } = terrain.getBounds()
  const x = (minX + maxX) / 2, z = (minZ + maxZ) / 2, w = maxX - minX, h = maxZ - minZ
  const span = Math.max(4, w, h), center: DirectorVec3 = [x, terrain.getHeightAt(x, z) + 1, z]
  // Bilinear heights and blended foundations cannot exceed their highest source. Include thin
  // bridges and isolated peaks a sparse sweep of the camera route could miss between samples.
  const datum = view.floor.elevationMm, rle = view.floor.heightfield?.rleMm ?? []
  let highest = Math.max(datum, center[1] * 1000)
  for (let i = 1; i < rle.length; i += 2) highest = Math.max(highest, datum + rle[i])
  for (const feature of [...view.terrainAreas, ...view.rooms]) highest = Math.max(highest, feature.elevationMm)
  for (const deck of view.paths) {
    if (deck.kind === 'road') continue
    const from = deck.fromElevationMm ?? deck.elevationMm
    highest = Math.max(highest, from, deck.toElevationMm ?? (deck.kind === 'bridge' ? deck.elevationMm : deck.elevationMm + 1200))
  }
  const safeY = highest / 1000 + Math.max(1.5, span * 0.06)
  const point = (dx: number, altitude: number, dz: number): DirectorVec3 => [x + dx * w, safeY + altitude * span, z + dz * h]
  const duration = 12
  let points: DirectorVec3[], shots: DirectorShotV1[]
  if (preset === 'flyover') {
    points = [point(-0.42, 0.45, 0.36), point(-0.14, 0.33, 0.12), point(0.14, 0.21, -0.12), point(0.42, 0.09, 0.12)]
    shots = [
      { id: 'flight', rig: 'dolly', start: 0, end: 8, path: 'flight', lookAt: center, fov: [65, 51], ease: 'inOut' },
      { id: 'reveal', rig: 'crane', start: 8, end: duration, from: points[3], to: point(0.32, 0.42, 0.34), arcHeight: span * 0.06, lookAt: center, fov: [51, 58] },
    ]
  } else {
    const radius = Math.max(1, Math.min(w, h) * 0.38), altitude = safeY + span * 0.22
    const onArc = (a: number): DirectorVec3 => [x + radius * Math.cos(a), altitude, z + radius * Math.sin(a)]
    points = [onArc(Math.PI), onArc(1.25 * Math.PI), onArc(1.5 * Math.PI), onArc(1.75 * Math.PI), onArc(2 * Math.PI)]
    shots = [
      { id: 'orbit', rig: 'orbit', start: 0, end: 6, center, radius, height: altitude - center[1], startAngle: 0, endAngle: Math.PI, fov: [58, 50] },
      { id: 'return', rig: 'dolly', start: 6, end: duration, path: 'flight', lookAt: center, fov: [50, 60] },
    ]
  }
  return { schemaVersion: 1, id: preset, title: view.name, duration, lockInput: true, hideHud: true, restoreCamera: true,
    paths: { flight: { type: 'catmullrom', points } }, shots,
    tracks: [
      { type: 'letterbox', start: 0, end: duration, size: 0.09, fadeIn: 0.5, fadeOut: 0.5 },
      { type: 'fade', start: 0, end: 0.8, from: 1, to: 0, color: '#050608', ease: 'smoothstep' },
      { type: 'title', id: 'opening-title', start: 0.6, end: 3.8, text: view.name, subText: view.floor.name, fadeIn: 0.5, fadeOut: 0.6 },
      { type: 'fade', start: duration - 0.8, end: duration, from: 0, to: 1, color: '#050608' },
    ] }
}

function usesWorldOrigin(shot: DirectorShotV1) {
  // Actor references fall back to an absolute point when the actor is absent or hidden.
  switch (shot.rig) {
    case 'orbit': return !Array.isArray(shot.center) || (shot.lookAt !== undefined && !Array.isArray(shot.lookAt))
    case 'chase': return !Array.isArray(shot.target ?? shot.actor)
    case 'crane': return !Array.isArray(shot.lookFrom ?? shot.lookAt) || (shot.lookTo !== undefined && !Array.isArray(shot.lookTo))
    case 'dolly': return !shot.lookPath && !Array.isArray(shot.lookAt)
    default: return !Array.isArray(shot.lookAt)
  }
}

/** Sceneweave and WorldKit use Y-up metres. The centered terrain provider translates only X/Z. */
export function serializeWorldKitDirectorJson(script: WorldKitDirectorScriptV1, options: { centeredForView?: WorldViewV2 } = {}): string {
  const result = worldKitDirectorScriptV1Schema.parse(script), view = options.centeredForView
  if (view) {
    const { x, y, width, height } = view.boundsMm, dx = (x + width / 2) / 1000, dz = (y + height / 2) / 1000
    if (!dx && !dz) return JSON.stringify(result, null, 2)
    const shift = ([px, py, pz]: DirectorVec3): DirectorVec3 => [px - dx, py, pz - dz]
    for (const path of Object.values(result.paths ?? {})) {
      path.points = path.points.map(point => Array.isArray(point) ? shift(point) : { ...point, pos: shift(point.pos) })
    }
    for (const actor of result.actors ?? []) {
      if (actor.position) actor.position = shift(actor.position)
      else if (!actor.path) actor.position = shift(origin)
    }
    for (const shot of result.shots ?? []) {
      // An omitted absolute anchor has a world-space default too. Keep actor offsets, turns,
      // direction vectors and point-cue payloads in their original coordinate systems.
      if ((shot.rig === 'fixed' || (shot.rig === 'dolly' && !shot.path)) && !shot.pos && !shot.eye) shot.pos = [...defaultEye]
      if (shot.rig === 'firstLookAt' && !shot.eye) shot.eye = [...defaultEye]
      if (shot.rig === 'crane' && !shot.from) shot.from = [...defaultEye]
      if (!shot.fallbackLookAt && usesWorldOrigin(shot)) shot.fallbackLookAt = [...origin]
      for (const key of ['pos', 'eye', 'lookAt', 'center', 'from', 'to', 'lookFrom', 'lookTo', 'fallbackLookAt', 'target'] as const) {
        const location = shot[key]
        if (Array.isArray(location)) shot[key] = shift(location)
      }
    }
  }
  return JSON.stringify(result, null, 2)
}
