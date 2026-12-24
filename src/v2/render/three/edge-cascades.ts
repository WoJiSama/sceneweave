import * as THREE from 'three'
import type { EdgeCascadeBranchV3, EdgeCascadeStationV3, EdgeCascadeV3 } from '@sceneweave/terrain'
import { BotanicalBatch, cap, colors, foldedSpray, join, point, sample, woodyStem } from './edge-cushions.js'

const { clamp, degToRad, lerp, smoothstep } = THREE.MathUtils
type Palette = ReturnType<typeof colors>

function station(s: EdgeCascadeStationV3) {
  const { tangent: t, outward: n, u } = s
  return {
    center: point(s.positionMm), u, mm: 0, radius: s.stemRadiusMm,
    across: new THREE.Vector3(t.x, 0, t.y).multiplyScalar(s.halfWidthMm),
    out: new THREE.Vector3(n.x, 0, n.y).multiplyScalar(s.depthMm * .5),
    sway: Math.min(s.safeSwayMm, 55 + 85 * smoothstep(u, .55, 1)),
  }
}
type Section = ReturnType<typeof station>

// Interpolate the two scaled section axes, not just centre and heading.
// This keeps even the outside of a wide frond inside a narrowing bend.
function between(path: Section[], axis: 'u' | 'mm', value: number): Section {
  if (value <= path[0][axis]) return path[0]
  for (let i = 1; i < path.length; i++) {
    const b = path[i]
    if (b[axis] < value) continue
    if (b[axis] === value) return b
    const a = path[i - 1], f = (value - a[axis]) / (b[axis] - a[axis])
    return {
      center: a.center.clone().lerp(b.center, f), u: lerp(a.u, b.u, f), mm: lerp(a.mm, b.mm, f),
      across: a.across.clone().lerp(b.across, f), out: a.out.clone().lerp(b.out, f),
      sway: lerp(a.sway, b.sway, f), radius: lerp(a.radius, b.radius, f),
    }
  }
  return path[path.length - 1]
}

function exposedPath(branch: EdgeCascadeBranchV3) {
  const spine = branch.stations.map(station)
  const head = between(spine, 'u', branch.exposedStartU ?? 0)
  const path = [head]
  for (const s of spine) {
    if (s.u <= head.u) continue
    const previous = path.at(-1)!
    s.mm = previous.mm + previous.center.distanceTo(s.center)
    if (s.mm > previous.mm) path.push(s)
  }
  return path
}

// Never cut across a solved bend. Add a fold near mid-span when the
// planner's stations alone would leave a spray flat or a knot hollow.
function span(path: Section[], start: number, end: number) {
  const rows = path.filter(s => s.mm > start + .01 && s.mm < end - .01)
  const mid = (start + end) / 2
  if (!rows.some(s => Math.abs(s.mm - mid) < .24 * (end - start))) {
    rows.push(between(path, 'mm', mid))
    rows.sort((a, b) => a.mm - b.mm)
  }
  return [between(path, 'mm', start), ...rows, between(path, 'mm', end)]
}

function at(s: Section, x: number, z: number) {
  return s.center.clone().addScaledVector(s.across, clamp(x, -1, 1)).addScaledVector(s.out, clamp(z, -1, 1))
}

function crownKnot(batch: BotanicalBatch, rows: Section[], palette: Palette, phase: number, sign: number,
  offset: number, radius: number, sides: number) {
  const start = rows[0].mm, length = rows.at(-1)!.mm - start
  const index = batch.levels[0]
  let previous = 0
  for (const [i, s] of rows.entries()) {
    const t = (s.mm - start) / length
    const swell = Math.sin(Math.PI * t ** .83) ** .55
    const x = offset * (.24 + .76 * swell) + .05 * Math.sin(7 * t + phase)
    const z = -.16 + .07 * Math.sin(4 * t + phase)
    const ring = batch.count
    if (!i || i === rows.length - 1) {
      batch.vertex(at(s, x, z), palette.inner, phase, s.u, s.sway)
      if (i) cap(index, previous, sides, ring, true)
    } else {
      for (let j = 0; j < sides; j++) {
        const angle = sign * (j * Math.PI * 2 / sides + phase * .32 + .86 * t)
        const r = radius * swell * (.9 + .1 * Math.cos(3 * angle + phase + 14 * t))
        const facing = .5 + .5 * Math.sin(angle)
        const color = palette.inner.clone().lerp(palette.main, .23 * facing)
        batch.vertex(at(s, x + r * Math.cos(angle), z + r * Math.sin(angle)), color, phase, s.u, s.sway, facing)
      }
      if (i === 1) cap(index, ring, sides, previous, false)
      else join(index, previous, ring, sides)
    }
    previous = ring
  }
}

interface Spray {
  start: number
  end: number
  variant: number
  persistent: boolean
  terminal?: boolean
}

/** A group uses two to four complete shoots. End all its overlaps before
 * the same rock window. Below the wood keep an overlap at the rachis so
 * the final fork cannot float free. Distances are exposed 3D arc mm. */
function sprays(b: EdgeCascadeBranchV3, length: number, woodEnd: number) {
  const { seed, leafVariant } = b
  const result: Spray[] = []
  const fork = length <= 950 ? length : Math.min(length - 320, 850 + 55 * sample(seed, 5))
  const body = length - fork
  // Reserve a final group of up to two supporting sprays plus the fork.
  // A separate preceding group needs at least 320 + 450 + 70 mm.
  const supports = body >= 840 + 640 ? 2 : body >= 840 + 320 ? 1 : Math.ceil(body / 650)
  const run = body < 840 + 320 ? 0 : clamp(Math.min(woodEnd - 35, body - supports * (410 + 110 * sample(seed, 8))),
    Math.max(840, body - supports * 650), body - supports * 320)
  const count = Math.max(Math.ceil(run / 650), Math.floor(run / 430 + .16))
  const step = run / Math.max(1, count)
  for (let i = 0; i < count;) {
    const remaining = count - i
    const size = remaining <= 4 ? remaining : Math.min(remaining - 2, 2 + Math.floor(3 * sample(seed, 100 + i)))
    const next = (i + size) * step
    // Reserve the gap first. Redistribute the other starts within the
    // group, keeping at least 320 mm between successive attachments.
    const lastStep = clamp(570 + 80 * sample(seed, 200 + i),
      step * size - 650 * (size - 1), step * size - 320 * (size - 1))
    const spacing = (step * size - lastStep) / (size - 1)
    const gap = Math.min(lastStep - 450, 86 + 62 * sample(seed, 300 + i))
    const jitter = Math.min(54, (spacing - 320) / 2, (650 - spacing) / 2)
    for (let j = 0; j < size; j++) {
      const k = i + j
      const shift = j && j < size - 1 ? jitter * (2 * sample(seed, 400 + k) - 1) : 0
      const start = step * i + j * spacing + shift
      const reach = 640 + 225 * sample(seed, 500 + k)
      const end = Math.min(next - gap, start + Math.max(reach, spacing + 115))
      const variant = (leafVariant + k + Math.floor(2 * sample(seed, 600 + k))) % 3
      result.push({ start, end, variant, persistent: j % 2 === 0 })
    }
    i += size
  }
  for (let i = 0; i < supports; i++) {
    const spacing = (body - run) / supports
    const start = run + i * spacing
    const end = Math.min(length, start + Math.max(spacing + 165, 670 + 190 * sample(seed, 700 + i)))
    result.push({ start, end, variant: i === supports - 1 ? 0 : (leafVariant + i) % 3, persistent: true })
  }
  // Ivy or a broad compound frond carries the fine split tendril to
  // the end. Compress only for legacy paths shorter than a single shoot.
  const shortEnd = length - Math.min(.09 * fork, 30 + 30 * sample(seed, 6))
  const short = Math.min(.76 * fork, Math.max(450, shortEnd - body - 320), 450 + 60 * sample(seed, 7))
  result.push({ start: body, end: length, variant: leafVariant === 2 ? 2 : 0, persistent: true, terminal: true },
    { start: shortEnd - short, end: shortEnd, variant: 3, persistent: true, terminal: true })
  return result
}

function frond(batch: BotanicalBatch, rows: Section[], spray: Spray, palette: Palette, phase: number,
  sign: number, level: number, seed: number, dir: number) {
  const { start, end, variant, terminal } = spray
  const length = end - start
  const yaw = degToRad(variant === 3 ? 36 + 9 * sample(seed, 0) : 20 + 25 * sample(seed, 0))
  const pitch = degToRad(10 + 20 * sample(seed, 1))
  const roll = dir * (.35 + .65 * sample(seed, 2))
  const recessed = !terminal && sample(seed, 3) < .26
  const width = length * (.46 + .13 * sample(seed, 4))
  let previous: THREE.Vector3 | undefined, arc = 0
  const ridges = rows.map(s => {
    const t = (s.mm - start) / length, arch = Math.sin(t * Math.PI)
    const w = Math.max(1, s.across.length()), d = Math.max(1, s.out.length())
    const open = .24 + .76 * smoothstep(s.mm, 0, 540)
    const twist = yaw * dir + roll * (t - .55) * .48
    // A shoot starts on the rachis then turns away. Clip its available
    // half-span before placing either wing, preserving the central fold.
    const reach = (s.mm - start) * Math.tan(yaw)
    const limit = terminal ? (variant === 3 ? .43 : .19) : .24 + .13 * arch
    const lean = dir * Math.min(limit, reach / w) * open
    const half = Math.min(open * (terminal ? .94 : .73), width * Math.cos(twist) / w)
    const rise = (s.mm - start) * Math.tan(pitch)
    const ridge = (recessed ? -.48 : .06) * smoothstep(t, 0, .22) + Math.min(.69, rise / d) + .13 * arch
    const center = at(s, lean, ridge)
    if (previous) arc += previous.distanceTo(center)
    previous = center
    // Let the split fork turn across the depth of a narrow tip. It
    // remains legible when the supporting ivy is seen almost edge-on.
    const depth = Math.sin(twist) * Math.min(variant === 3 ? 1.85 : .98, width / d)
    return { s, t, lean, ridge, half, depth, curl: .17 + .14 * arch }
  })
  // Turning out on a steep bend can make the actual rachis longer than its
  // solved interval. Blend its offsets back towards the spine, preserving
  // wing width. Arc length of the blend is bounded by the blended lengths.
  const scale = arc > 950 ? (950 - length) / (arc - length) : arc < 450 ? 0 : 1
  const folded = ridges.map(({ s, t, lean, ridge, half, depth, curl }) => {
    const x = lean * scale
    const points = [], exposure = []
    const shade = (recessed ? .64 : 1) * (1 - .23 * smoothstep(s.u, .42, .94))
    for (let col = -1; col <= 1; col++) {
      const z = clamp(ridge * scale + col * depth - Math.abs(col) * curl, -1, 1)
      points.push(at(s, x + col * Math.min(1 - Math.abs(x), half) * (.93 + .07 * col * roll), z))
      exposure.push(smoothstep(z, -.68, .77) * shade)
    }
    return { points, exposure, t, weight: s.u, sway: s.sway }
  })
  foldedSpray(batch, folded, palette, phase, sign, level, variant, roll)
}

function branch(opaque: BotanicalBatch, leaves: BotanicalBatch | undefined, b: EdgeCascadeBranchV3,
  palette: Palette, high: boolean) {
  const { seed, primary } = b
  if (b.stations.length < 2) return
  const path = exposedPath(b)
  if (path.length < 2) return
  const head = path[0], length = path.at(-1)!.mm
  const phase = sample(seed, 0) * Math.PI * 2
  const sign = head.across.x * head.out.z >= head.across.z * head.out.x ? 1 : -1
  const side = sample(seed, 1) < .5 ? -1 : 1

  // Omit the buried radial connector entirely. The first cap sits at
  // the supported bend. Only the leafy fork reaches full wind weight.
  // On a long vine, carry the last fan within reach of the fork.
  const minimum = between(path, 'mm', length - 2100).u
  const apex = between(path, 'u', Math.min(.76, Math.max(minimum, .65 + .11 * sample(seed, 2))))
  if (apex.mm > 0) {
    const wood = path.filter(s => s.mm < apex.mm - .01).map(s => ({
      center: s.center, radius: Math.min(s.radius, primary ? 26 : 18), weight: s.u, sway: s.sway,
    }))
    woodyStem(opaque, [...wood, { center: apex.center, weight: apex.u, sway: apex.sway }],
      high && primary ? 5 : 3, phase, palette)
  }
  if (!path.some(s => s.across.lengthSq() && s.out.lengthSq())) return
  const extent = .12 + .04 * sample(seed, 3)
  const crown = Math.min(length * extent, between(path, 'u', lerp(head.u, 1, extent)).mm)
  crownKnot(opaque, span(path, 0, crown), palette, phase, sign, side * .11, .26 + .06 * sample(seed, 4), high ? 6 : 4)
  if (primary) crownKnot(opaque, span(path, crown * .17, crown * .86), palette, phase, sign, -side * .22, .21, high ? 5 : 4)
  if (!leaves) return

  const shoots = sprays(b, length, apex.mm).map(spray => ({ spray, rows: span(path, spray.start, spray.end) }))
  // Keep at least every other shoot and both fork tips. When the omitted
  // shoots span more bends, promote whole shoots to retain the area detail too.
  const strips = shoots.reduce((n, s) => n + s.rows.length - 1, 0)
  let kept = shoots.reduce((n, s) => n + (s.spray.persistent ? s.rows.length - 1 : 0), 0)
  for (const [i, { spray, rows }] of shoots.entries()) {
    let level = 0
    if (!spray.persistent) {
      if (kept < .45 * strips) kept += rows.length - 1
      else level = 1 + ((seed + (i >> 1)) & 3)
    }
    frond(leaves, rows, spray, palette, phase, sign, level, seed ^ Math.imul(i + 1, 0x9e3779b1), i % 2 ? -side : side)
  }
}

export function* buildCascades(opaque: BotanicalBatch, leaves: BotanicalBatch | undefined,
  cascades: readonly EdgeCascadeV3[], high: boolean) {
  // The first, persistent fronds of primary branches also form the
  // Balanced shadow prefix. No separate shadow buffers are needed.
  let primaryIndices = 0
  for (const primary of [true, false]) {
    for (const cascade of cascades) {
      const palette = colors(cascade.palette)
      for (const b of cascade.branches) if (b.primary === primary) {
        branch(opaque, leaves, b, palette, high)
        yield
      }
    }
    if (primary && leaves) primaryIndices = leaves.levels[0].length
  }
  return primaryIndices
}
