import * as THREE from 'three'
import type { WorldPointMm } from '@sceneweave/core'
import type { EdgeCushionSectionV3, EdgePaletteV3, EdgePocketV3, EdgeShrubV3 } from '@sceneweave/terrain'

const { lerp, clamp, smoothstep } = THREE.MathUtils
const up = new THREE.Vector3(0, 1, 0)
const turn = Math.PI * 2

export function point(p: WorldPointMm) {
  return new THREE.Vector3(p.x, p.elevationMm, p.y)
}

export function colors(p: EdgePaletteV3) {
  return {
    soil: new THREE.Color(...p.soilRgb), inner: new THREE.Color(...p.innerFoliageRgb),
    main: new THREE.Color(...p.mainFoliageRgb), tip: new THREE.Color(...p.tipFoliageRgb),
  }
}
type Palette = ReturnType<typeof colors>

// Use independent samples so removing a detail layer never changes the rest pose.
export function sample(seed: number, i: number) {
  const n = Math.imul(seed ^ Math.imul(i + 1, 0x9e3779b1), 0x7feb352d)
  const x = Math.imul(n ^ (n >>> 16), 0x846ca68b)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

/** Work in the solver's mm until the final write. Each LOD bucket contains
 * complete closed solids or complete fronds, never a partial triangle strip. */
export class BotanicalBatch {
  readonly positions: number[] = []
  readonly colors: number[] = []
  readonly wind: number[] = []
  readonly normals: number[] = []
  readonly uv: number[] = []
  readonly levels: number[][] = [[], [], [], [], []]
  maxSwayMm = 0

  constructor(private readonly animated: boolean) {}

  get count() { return this.positions.length / 3 }
  get triangles() { return this.levels.reduce((n, level) => n + level.length, 0) / 3 }

  vertex(p: THREE.Vector3, c: THREE.Color, phase = 0, weight = 0, swayMm = 0, depth = 0) {
    const index = this.count
    this.positions.push(p.x * .001, p.y * .001, p.z * .001)
    this.colors.push(c.r, c.g, c.b)
    if (this.animated) {
      this.wind.push(phase, weight, swayMm * .001, depth)
      if (weight > 0) this.maxSwayMm = Math.max(this.maxSwayMm, swayMm)
    }
    return index
  }
}

export interface SprayRow {
  points: THREE.Vector3[]
  /** Outward exposure per column, from a shaded fold (0) to the sunlit edge (1). */
  exposure: number[]
  t: number
  weight: number
  sway: number
}

/** One complete atlas cell on a bent, three-column shoot. Use the actual
 * derivatives of each fold, including the twist through the side leaflets. */
export function foldedSpray(out: BotanicalBatch, rows: SprayRow[], palette: Palette, phase: number,
  sign: number, level: number, variant: number, roll: number) {
  const index = out.levels[level]
  const normal = new THREE.Vector3(), across = new THREE.Vector3()
  const color = new THREE.Color()
  for (const [i, row] of rows.entries()) {
    const { points, exposure, t, weight, sway } = row
    const prev = rows[Math.max(0, i - 1)], next = rows[Math.min(i + 1, rows.length - 1)]
    const first = out.count
    for (let j = 0; j < 3; j++) {
      const col = j - 1
      across.subVectors(points[Math.min(2, j + 1)], points[Math.max(0, j - 1)])
      normal.subVectors(next.points[j], prev.points[j]).cross(across).multiplyScalar(sign).normalize()
      const edge = col ? .68 + .32 * Math.sin(Math.PI * t) : smoothstep(t, .54, 1)
      const tip = edge * smoothstep(exposure[j], .42, .92) * smoothstep(t, 0, .32)
      color.copy(palette.inner).lerp(palette.main, .13 + .87 * exposure[j]).lerp(palette.tip, .72 * tip)
      out.vertex(points[j], color, phase, weight, sway, tip)
      out.normals.push(normal.x, normal.y, normal.z)
      const v = t + .52 * roll * col * t * (1 - t)
      out.uv.push(((variant % 2) * 256 + 128 + col * 116) / 512, ((variant >> 1) * 256 + 14 + v * 228) / 512)
      if (i && j < 2) {
        const a = first - 3 + j
        if (sign > 0) index.push(a, a + 3, a + 1, a + 1, a + 3, a + 4)
        else index.push(a, a + 1, a + 3, a + 1, a + 4, a + 3)
      }
    }
  }
}

/** Rings run counterclockwise looking back down the growth axis. */
export function join(index: number[], a: number, b: number, sides: number) {
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides
    index.push(a + i, a + j, b + i, a + j, b + j, b + i)
  }
}

export function cap(index: number[], start: number, sides: number, center: number, last: boolean) {
  for (let i = 0; i < sides; i++) {
    const a = start + i, b = start + (i + 1) % sides
    if (last) index.push(center, a, b)
    else index.push(center, b, a)
  }
}

export interface StemNode {
  center: THREE.Vector3
  /** Omit only on a pointed final node. */
  radius?: number
  weight: number
  sway: number
}

/** Parallel transport avoids twisting around the lip or flipping at vertical tangents. */
export function woodyStem(out: BotanicalBatch, nodes: StemNode[], sides: number, phase: number, palette: Palette) {
  const index = out.levels[0]
  const axis = new THREE.Vector3(), prev = new THREE.Vector3(), rot = new THREE.Quaternion()
  const x = new THREE.Vector3(), y = new THREE.Vector3(), p = new THREE.Vector3()
  const bark = palette.soil.clone().lerp(palette.inner, .14)
  const color = new THREE.Color()
  for (let i = 0; i < nodes.length; i++) {
    const { center, radius, weight, sway } = nodes[i]
    if (radius === undefined) {
      const tip = out.vertex(center, bark.clone().lerp(palette.inner, .6), phase, weight, sway)
      cap(index, tip - sides, sides, tip, true)
      break
    }
    axis.subVectors(nodes[Math.min(i + 1, nodes.length - 1)].center, nodes[Math.max(i - 1, 0)].center).normalize()
    if (!i) {
      x.set(1, 0, 0)
      if (Math.abs(axis.x) > .9) x.copy(up)
      x.cross(axis).normalize()
    } else x.applyQuaternion(rot.setFromUnitVectors(prev, axis)).normalize()
    prev.copy(axis)
    y.crossVectors(axis, x).normalize()
    const start = out.count
    for (let j = 0; j < sides; j++) {
      const angle = j * turn / sides
      p.copy(center).addScaledVector(x, radius * Math.cos(angle)).addScaledVector(y, radius * Math.sin(angle))
      color.copy(bark).lerp(palette.inner, .45 * weight).multiplyScalar(.81 + .18 * Math.cos(angle + phase))
      out.vertex(p, color, phase, weight, sway)
    }
    if (i) join(index, start - sides, start, sides)
    if (!i || i === nodes.length - 1) for (let j = 2; j < sides; j++) {
      if (i) index.push(start, start + j - 1, start + j)
      else index.push(start, start + j, start + j - 1)
    }
  }
}

// Keep every support knot. Short two-to-four station ledges get extra
// interpolants, never extrapolated points beyond the accepted footprint.
function sectionAt(sections: readonly EdgeCushionSectionV3[], f: number) {
  const i = Math.min(sections.length - 2, Math.floor(f))
  const a = sections[i], b = sections[i + 1], t = f - i
  const drape = (s: EdgeCushionSectionV3) => s.drapeMm ?? clamp(s.thicknessMm * 1.9, 250, 480)
  const undercut = (s: EdgeCushionSectionV3) => s.undercutMm ?? clamp(s.thicknessMm * .45, 60, 120)
  const n = new THREE.Vector3(lerp(a.outward.x, b.outward.x, t), 0, lerp(a.outward.y, b.outward.y, t)).normalize()
  return {
    origin: point(a.pointMm).lerp(point(b.pointMm), t), n,
    rock: lerp(a.rockOutMm, b.rockOutMm, t), spill: lerp(a.spillMm, b.spillMm, t),
    drape: lerp(drape(a), drape(b), t), undercut: lerp(undercut(a), undercut(b), t),
    thickness: lerp(a.thicknessMm, b.thicknessMm, t), lift: lerp(a.crownLiftMm, b.crownLiftMm, t),
  }
}

/** Anchor a folded blade or a fibrous root in the interpolated lip.
 * Its broad base crosses the surface, the point follows the local roll. */
function tuft(out: BotanicalBatch, level: number, origin: THREE.Vector3, tip: THREE.Vector3, width: THREE.Vector3,
  ridge: THREE.Vector3, root: THREE.Color, edge: THREE.Color) {
  const a = out.vertex(origin.clone().sub(width), root)
  const b = out.vertex(origin.clone().add(width), root)
  const c = out.vertex(origin.clone().lerp(tip, .4).add(ridge), edge.clone().lerp(root, .29))
  const d = out.vertex(tip, edge)
  const index = out.levels[level]
  if (width.clone().cross(ridge).dot(tip.clone().sub(origin)) > 0) {
    index.push(a, c, b, b, c, d, c, a, d, a, b, d)
  } else index.push(a, b, c, b, d, c, c, d, a, a, d, b)
}

interface Lip {
  crest: THREE.Vector3
  shoulder: THREE.Vector3
  brow: THREE.Vector3
  roll: THREE.Vector3
  toe: THREE.Vector3
  soil: THREE.Vector3
  n: THREE.Vector3
  lift: number
  thickness: number
}

function fringe(out: BotanicalBatch, a: Lip, b: Lip, seed: number, palette: Palette, lush: boolean) {
  const side = b.toe.clone().sub(a.toe)
  side.y = 0
  const span = Math.min(480, side.length())
  side.normalize()
  const p = sample(seed, 2), q = sample(seed, 3)
  const t = .32 + .36 * p
  const n = a.n.clone().lerp(b.n, t).normalize()
  const lift = lerp(a.lift, b.lift, t)
  const thickness = lerp(a.thickness, b.thickness, t)
  const shoulder = a.shoulder.clone().lerp(b.shoulder, t)
  const toe = a.toe.clone().lerp(b.toe, t)
  const root = lush ? a.roll.clone().lerp(b.roll, t).addScaledVector(n, -35)
    : shoulder.clone().lerp(toe, .31).addScaledVector(up, -.14 * thickness)
  const light = palette.main.clone().lerp(palette.tip, .16 + .39 * p)
  const count = lush ? 2 + Math.floor(4 * p) : 2
  for (let j = 0; j < count; j++) {
    const f = j / (count - 1) - .5
    const point = a.toe.clone().lerp(b.toe, t + f * .62)
      .addScaledVector(n, (lush ? 50 : 26) * (1 - Math.abs(f)))
      .addScaledVector(up, lift * (.8 * sample(seed, j + 4) - .28) * (lush ? .4 : 1))
    const ridge = lush ? n.clone().multiplyScalar(39) : up.clone().multiplyScalar(.28 * lift)
    tuft(out, j ? 1 + j % 3 : 0, root, point, side.clone().multiplyScalar(span * (.12 + .065 * q)),
      ridge, palette.inner, j % 2 ? light : palette.main)
  }
  if (!lush) return
  // A broken ridge of shorter blades on the turf, then dark root tips on
  // the underside. All detail stays between the two supporting sections.
  const crown = a.brow.clone().lerp(b.brow, t)
  for (let j = 0; j < 3; j++) {
    const along = (j - 1.25 + .5 * p) * span * .22
    const blade = crown.clone().addScaledVector(side, along).addScaledVector(n, 10 + 20 * q)
    blade.y = lerp(crown.y, lerp(a.crest.y, b.crest.y, t), .54 + .46 * sample(seed, 8 + j))
    tuft(out, 1 + j, crown.clone().addScaledVector(n, -28), blade, side.clone().multiplyScalar(span * .1),
      n.clone().multiplyScalar(20), palette.main, light)
    const fiber = a.soil.clone().lerp(b.soil, t).lerp(toe, .57)
    const bottom = a.soil.clone().lerp(b.soil, t + along / Math.max(1, span) * .67)
      .addScaledVector(n, 14 + q * 15).addScaledVector(up, 18 * sample(seed, 11 + j))
    tuft(out, j, fiber, bottom, side.clone().multiplyScalar(19), n.clone().multiplyScalar(24),
      palette.soil, palette.soil.clone().lerp(palette.main, .13))
  }
}

function cushion(out: BotanicalBatch, pocket: EdgePocketV3, palette: Palette, high: boolean) {
  const { sections, seed } = pocket
  const steps = sections.length - 1
  if (steps < 1) return
  const first = sectionAt(sections, 0)
  const reverse = point(sections[1].pointMm).sub(first.origin).dot(up.clone().cross(first.n)) < 0
  const lush = pocket.ecologyClass === 'lush'
  const subdivisions = Math.max(Math.ceil(4 / steps), lush && high ? 2 : 1)
  const segments = steps * subdivisions
  const index = out.levels[0]
  let previous = 0
  let lastLip: Lip | undefined
  for (let i = 0; i <= segments; i++) {
    const { origin, n, rock, thickness, spill, lift, drape, undercut } = sectionAt(sections, i / subdivisions)
    // Detail inserts extra scallops without changing a supported section.
    const k = lush ? (i % subdivisions ? steps + i : i / subdivisions) * 3 : i * 3
    const lobe = sample(seed, k), notch = sample(seed, k + 1)
    const round = .19 + .81 * Math.sin(i / segments * Math.PI) ** .48
    const end = !i || i === segments
    const h = lift * (lush && !end ? .94 + .06 * lobe : (.68 + .32 * lobe) * round)
    const d = thickness * (.73 + .25 * notch) * round
    const brow = Math.max(0, rock) * (i && i < segments ? 1 : .23)
    const toe = brow + spill * round * (lush ? .82 + .18 * lobe : .42 + .58 * lobe)
    const inset = Math.min(240, spill * .64 + thickness * .35) * (.54 + .46 * round)
    const pos = (reach: number, height: number) => origin.clone().addScaledVector(n, reach).addScaledVector(up, height)
    const start = out.count
    const top = palette.main.clone().lerp(lobe > .63 ? palette.tip : palette.inner, .19 + (lush ? .16 : .47) * notch)
    const curl = palette.inner.clone().lerp(palette.main, .08 + .4 * lobe)
    const ridge = palette.inner.clone().lerp(palette.main, .35 + .4 * sample(seed, k + 2))
    // The upper and lower faces share the lip. Two buried rails keep even a
    // narrow patch rooted rather than ending in an open green shelf.
    const ring: [number, number, THREE.Color][] = [
      [-inset, -Math.min(16, d * .3), palette.inner],
      [brow * (.18 + .43 * notch), h, palette.main],
      [brow * .75 + spill * round * .12, h * (.46 + .52 * lobe), ridge],
      [lerp(brow, toe, .61), h * (lush ? .68 + .19 * notch : .24 + .47 * notch), top],
    ]
    if (lush) {
      // The outer roll covers the supported turn even at its narrowest.
      // Only the hem scallops between stations. Keep the support depth d
      // independent of the visible drop and the recessed root ledge.
      const green = drape * (end ? round : i % subdivisions ? .83 + .15 * notch : 1)
      const cut = undercut * (end ? round : notch < .26 ? .22 : 1)
      ring.push(
        [lerp(brow, toe, .91), h * (.29 + .17 * lobe), ridge],
        [toe, -green * (.27 + .18 * notch), palette.main],
        [lerp(brow, toe, .96), -green * .74, palette.main.clone().lerp(palette.inner, .34)],
        [lerp(brow, toe, .83), -green, curl],
        [lerp(brow, toe, .61), -green * .97, palette.inner.clone().lerp(palette.soil, .45)],
        [lerp(brow, toe, .51), -green - cut, palette.soil.clone().multiplyScalar(.62)],
      )
    } else ring.push(
      [toe, -d * (.08 + .22 * notch), curl],
      [lerp(brow, toe, .84), -d * .72, palette.inner.clone().lerp(palette.soil, .59)],
    )
    ring.push([brow, -d, palette.soil], [-inset * .77, -d * .73, palette.soil.clone().multiplyScalar(.68)])
    const row = (j: number) => pos(ring[j][0], ring[j][1])
    const lip = { crest: row(1), shoulder: row(3), brow: row(4), roll: row(6), toe: row(lush ? 7 : 4), soil: row(lush ? 9 : 6),
      n, lift, thickness }
    if (reverse) ring.reverse()
    for (const [r, y, c] of ring) out.vertex(pos(r, y), c)
    if (i) join(index, previous, start, ring.length)
    previous = start
    if (!i || i === segments) {
      const center = out.vertex(pos((toe - inset) * .45, -d * .23), palette.inner)
      cap(index, start, ring.length, center, i > 0)
    }
    if (high && lastLip && (!lush || i % subdivisions === 1 || notch > .74)) {
      fringe(out, lastLip, lip, seed + i, palette, lush)
    }
    lastLip = lip
  }
}

/** A folded fan with a high ridge, offset keel and asymmetric pointed end.
 * The same construction at smaller scale gives the projecting pinnae. */
function fan(out: BotanicalBatch, level: number, base: THREE.Vector3, tip: THREE.Vector3,
  width: number, height: number, phase: number, sway: number, palette: Palette, sides: number) {
  const axis = tip.clone().sub(base).normalize()
  const x = up.clone().cross(axis).normalize()
  const y = axis.clone().cross(x)
  const mid = base.clone().lerp(tip, .52)
  const root = out.vertex(base, palette.inner, phase, .35, sway)
  const start = out.count
  for (let j = 0; j < sides; j++) {
    const angle = (j / sides + .25) * turn
    const across = Math.cos(angle), lift = Math.sin(angle)
    const p = mid.clone().addScaledVector(x, width * across * (across > 0 ? .91 : 1))
      .addScaledVector(y, height * (lift > 0 ? .43 * lift : .28 * lift))
      .addScaledVector(axis, across * width * .23)
    const color = palette.inner.clone().lerp(palette.main, .6 + lift * .39)
    out.vertex(p, color, phase, .73, sway, .5 + lift * .35)
  }
  const end = out.vertex(tip, palette.tip, phase, 1, sway, 1)
  cap(out.levels[level], start, sides, root, false)
  cap(out.levels[level], start, sides, end, true)
}

/** The persistent fans face out over the rim. Smaller shoots turn back
 * around the forks, sharing their rest pose, phase and crown sway. */
function shrubSprays(out: BotanicalBatch, shrub: EdgeShrubV3, palette: Palette, high: boolean,
  bases: THREE.Vector3[], lean: THREE.Vector3, n: THREE.Vector3, phase: number, sway: number) {
  const { seed, radiusMm: r, heightMm: h } = shrub
  const origin = point(shrub.positionMm)
  const count = high ? 5 + Math.floor(4 * sample(seed, 60)) : 4
  for (let i = 0; i < count; i++) {
    const fan = i < 3, k = 61 + i * 6
    const angle = (fan ? (i - 1) * 1.24 : Math.PI + (i - 3) * 2.4) + (sample(seed, k) - .5) * .63
    const dir = n.clone().applyAxisAngle(up, angle), side = up.clone().cross(dir)
    const roll = (i % 2 ? -1 : 1) * (.28 + .64 * sample(seed, k + 1))
    const root = bases[i % bases.length].clone().lerp(origin.clone().addScaledVector(dir, r * .52)
      .addScaledVector(up, h * .52), .42)
    const reach = r * ((fan ? .84 : .68) + .16 * sample(seed, k + 2))
    const lift = h * ((fan ? .89 : .69) + .18 * sample(seed, k + 3))
    const width = r * ((fan ? .46 : .32) + .14 * sample(seed, k + 4))
    const end = origin.clone().addScaledVector(lean, .78).addScaledVector(dir, reach).addScaledVector(up, lift)
    const rows = (high ? [0, .36, .71, 1] : [0, .54, 1]).map(t => {
      const arch = Math.sin(Math.PI * t)
      const ridge = root.clone().lerp(end, t).addScaledVector(up, h * (fan ? .09 : .135) * arch)
        .addScaledVector(dir, .16 * r * arch).addScaledVector(side, width * roll * .31 * arch)
      const points = [], exposure = []
      for (let col = -1; col <= 1; col++) {
        const wing = col * width * (.61 + .39 * arch)
        const p = ridge.clone().addScaledVector(side, wing).addScaledVector(dir, -roll * wing * (t - .28))
          .addScaledVector(up, .3 * roll * wing - .21 * Math.abs(wing))
        points.push(p)
        exposure.push(clamp(.14 + .76 * t + .18 * arch + .14 * roll * col - (fan ? 0 : .16), 0, 1))
      }
      return { points, exposure, t, weight: lerp(.35, 1, t), sway }
    })
    const level = i < Math.max(3, Math.ceil(count / 2)) ? 0 : 1 + ((i + seed) & 3)
    const variant = fan ? (i === 1 ? 1 : 2) : Math.floor(3 * sample(seed, k + 5))
    foldedSpray(out, rows, palette, phase, 1, level, variant, roll)
  }
}

function shrub(out: BotanicalBatch, leaves: BotanicalBatch | undefined, s: EdgeShrubV3, palette: Palette, high: boolean) {
  const { seed, radiusMm: r, heightMm: h, ecologyClass } = s
  const dry = ecologyClass === 'dry', coastal = ecologyClass === 'coastal'
  const n = new THREE.Vector3(s.outward.x, 0, s.outward.y).normalize()
  const side = up.clone().cross(n)
  const origin = point(s.positionMm)
  const phase = turn * sample(seed, 1)
  const sway = clamp(s.maxSwayMm, 0, clamp(h * .048, 15, 45))
  const lean = n.clone().multiplyScalar(s.leanOutMm)
    .addScaledVector(side, (sample(seed, 3) < .5 ? -1 : 1) * r * (dry ? .32 : coastal ? .19 : .06))
    .clampLength(0, r * .46)
  const height = h * (coastal ? .71 : 1)
  const tip = palette.tip.clone()
  if (dry) tip.lerp(palette.soil, .13).lerp(new THREE.Color(tip.g * 1.13, tip.g * .86, tip.b * .62), .55)
  if (coastal) tip.lerp(palette.main, .54)
  const lush = ecologyClass === 'lush'
  if (lush) tip.copy(palette.main).lerp(palette.tip, .26)
  const tint = { ...palette, tip }
  const forks = high ? 2 + Math.floor(3 * sample(seed, 5)) : 2
  const lobes = high ? (dry ? 3 : coastal ? 4 : 5) + Math.floor(3 * sample(seed, 6)) : dry ? 3 : 4
  const bases: THREE.Vector3[] = []
  for (let i = 0; i < forks; i++) {
    const angle = phase + i * turn / forks
    const fork = origin.clone().addScaledVector(lean, .36).addScaledVector(up, height * (.23 + .12 * sample(seed, i + 7)))
      .addScaledVector(n, Math.cos(angle) * r * .19).addScaledVector(side, Math.sin(angle) * r * .19)
    const radius = Math.min(h * .052, r * .09)
    woodyStem(out, [
      { center: origin.clone().addScaledVector(up, -radius), radius, weight: 0, sway },
      { center: fork, radius: radius * .45, weight: .35, sway },
    ], high ? 4 : 3, phase, palette)
    bases.push(fork)
  }
  for (let i = 0; i < lobes; i++) {
    const angle = phase + turn * (i + .24 * sample(seed, i + 20)) / lobes
    const dir = n.clone().multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle))
    const reach = i ? .62 + .35 * sample(seed, i + 30) : .32
    const projection = lean.clone().addScaledVector(dir, r * reach).clampLength(0, r * .95)
    if (lush) projection.multiplyScalar(.7)
    const crownHeight = lush && leaves ? height * .81 : height
    const end = origin.clone().add(projection).addScaledVector(up, crownHeight * (i ? .52 + .38 * sample(seed, i + 40) : 1))
    const base = bases[Math.round(i * forks / lobes) % forks]
    const width = r * (dry ? .22 : lush ? .29 : .35) * (.76 + .24 * sample(seed, i + 50))
    fan(out, 0, base, end, width, crownHeight * (dry ? .38 : .58), phase, sway, tint, high ? 5 : 4)
    if (high && i <= 2) {
      const lateral = up.clone().cross(dir)
      for (const sign of [-1, 1]) {
        const pinna = projection.clone().multiplyScalar(.84).addScaledVector(lateral, sign * width * 1.18).clampLength(0, r)
        const bud = origin.clone().add(pinna).addScaledVector(up, (end.y - origin.y) * (sign > 0 ? .99 : .71))
        fan(out, 1 + (i + (sign > 0 ? 2 : 0)) % 4, base.clone().lerp(end, .31), bud,
          width * .36, h * .16, phase, sway, tint, 3)
      }
    }
  }
  if (lush && leaves) shrubSprays(leaves, s, palette, high, bases, lean, n, phase, sway)
}

export function* buildCushions(out: BotanicalBatch, pockets: readonly EdgePocketV3[], high: boolean, leaves?: BotanicalBatch) {
  for (const pocket of pockets) {
    const palette = colors(pocket.palette)
    cushion(out, pocket, palette, high)
    for (const s of pocket.shrubs) shrub(out, leaves, s, palette, high)
    yield
  }
}
