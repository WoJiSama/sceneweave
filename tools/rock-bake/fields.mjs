// All distances here are in texels on the same torus. Height is in millimetres.
export const size = 1024
export const field = () => new Float32Array(size * size)
export const index = (x, y) => (y & (size - 1)) * size + (x & (size - 1))
export const clamp = t => Math.max(0, Math.min(1, t))
export function ramp(a, b, t) {
  const u = clamp((t - a) / (b - a))
  return u * u * (3 - 2 * u)
}

export function random(seed) {
  return () => {
    seed = (seed + 0x9e3779b9) | 0
    let n = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad)
    n = Math.imul(n ^ (n >>> 15), 0x735a2d97)
    return ((n ^ (n >>> 15)) >>> 0) / 4294967296
  }
}

const mod = (n, period) => n - period * Math.floor(n / period)

// One tile spans the integer lattice vectors (cols, turn) and (-turn, rows).
// Use the inverse transform modulo its determinant as the site identity. This
// lets us tilt neighbouring scales independently without blending tile edges.
function lattice(seed, cols, rows, turn, makeSite) {
  const det = cols * rows + turn * turn
  const stride = cols + Math.abs(turn) + 6
  const height = rows + Math.abs(turn) + 6
  const x0 = 2 + Math.max(0, turn)
  const y0 = 2 + Math.max(0, -turn)
  const data = makeSite ? [] : new Float32Array(stride * height)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < stride; i++) {
      const u = mod((i - x0) * rows + (j - y0) * turn, det)
      const v = mod((j - y0) * cols - (i - x0) * turn, det)
      const roll = random(seed ^ Math.imul(u, 0x85ebca6b) ^ Math.imul(v, 0xc2b2ae35))
      data[j * stride + i] = makeSite ? makeSite(roll) : 2 * roll() - 1
    }
  }
  return { data, stride, origin: y0 * stride + x0 }
}

function cubic(a, b, c, d, t) {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
}

// Bicubic interpolation gives continuous slopes for both the warp and wear.
export function variation(seed, cols, rows = cols, turn = 0) {
  const { data, stride, origin } = lattice(seed, cols, rows, turn)
  const row = (i, t) => cubic(data[i - 1], data[i], data[i + 1], data[i + 2], t)
  return (x, y) => {
    x = mod(x, size) / size
    y = mod(y, size) / size
    const u = cols * x - turn * y
    const v = rows * y + turn * x
    const i = Math.floor(u), j = Math.floor(v)
    const k = origin + j * stride + i, t = u - i
    return cubic(row(k - stride, t), row(k, t), row(k + stride, t), row(k + 2 * stride, t), v - j)
  }
}

// Power diagram with unequal crystal sizes. Each site carries an independent
// cleavage plane. The runner-up supplies the distance to a break in the face.
export function crystals(seed, cols, rows, turn) {
  const { data, stride, origin } = lattice(seed, cols, rows, turn, roll => ({
    x: 0.05 + 0.9 * roll(), y: 0.05 + 0.9 * roll(), weight: 0.32 * roll(),
    mineral: roll(), level: 2 * roll() - 1, sx: 2 * roll() - 1, sy: 2 * roll() - 1,
  }))
  return (x, y) => {
    x = mod(x, size) / size
    y = mod(y, size) / size
    const u = x * cols - y * turn, v = y * rows + x * turn
    const i = Math.floor(u), j = Math.floor(v)
    let first = Infinity, second = Infinity, site, dx, dy
    for (let b = j - 2; b <= j + 2; b++) {
      for (let a = i - 2; a <= i + 2; a++) {
        const s = data[origin + b * stride + a]
        const du = u - (s.x + a), dv = v - (s.y + b)
        const d = du * du + dv * dv - s.weight
        if (d < first) {
          second = first
          first = d
          site = s
          dx = du
          dy = dv
        } else if (d < second) second = d
      }
    }
    return { mineral: site.mineral, level: site.level, plane: dx * site.sx + dy * site.sy, edge: second - first }
  }
}

// Finite cuts, each with a tapered throw, a broken lip and a much narrower
// open fissure. Evaluate through the same warped coordinates on both sides of
// a wrap. The support includes the maximum displacement of the warp.
export function joints(seed, families, warpX, warpY, wear) {
  const roll = random(seed)
  const slip = field(), depth = field(), damage = field()
  let margin = 1
  for (let i = 0; i < slip.length; i++) {
    margin = Math.max(margin, Math.abs(warpX[i]) + Math.abs(warpY[i]) + 1)
  }

  function cut(cx, cy, angle, length, width, strength, sign) {
    const ax = Math.cos(angle), ay = Math.sin(angle)
    const half = length / 2, reach = 0.23 * length + 6 * width
    const rx = Math.abs(ax) * half + Math.abs(ay) * reach + margin
    const ry = Math.abs(ay) * half + Math.abs(ax) * reach + margin
    const bend = (roll() - 0.5) * length * 0.065
    const kink = roll() * 1.2 - 0.6
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) {
      for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
        const i = index(x, y)
        const dx = x - cx + warpX[i], dy = y - cy + warpY[i]
        const along = (dx * ax + dy * ay) / half
        if (Math.abs(along) >= 1) continue
        const cross = (dy * ax - dx * ay - bend * (Math.abs(along - kink) - Math.abs(kink))) * sign
        const d = Math.abs(cross)
        if (d >= reach) continue
        const taper = ramp(1, 0.3, Math.abs(along))
        const broken = clamp(0.48 + wear[i] * 0.85)
        const w = width * (0.52 + broken * 1.2) * (0.48 + 0.52 * taper)
        const line = ramp(w * 1.35, 0, d)
        const spall = ramp(w * (cross > 0 ? 2.8 : 5.4), 0, d)
        const face = ramp(reach, 0, d) * ramp(-w * 1.7, w * 1.7, cross)
        slip[i] += strength * taper * face
        depth[i] = Math.max(depth[i], strength * taper * (0.63 * line + (0.28 + broken) * spall))
        damage[i] = Math.max(damage[i], taper * (0.6 * line + (0.24 + 0.45 * broken) * spall))
      }
    }
  }

  for (const [count, strike, spread, span, aperture, relief] of families) {
    for (let n = 0; n < count; n++) {
      const x = roll() * size, y = roll() * size
      const angle = (strike + spread * (2 * roll() - 1)) * Math.PI / 180
      const length = span * (0.35 + 0.85 * roll())
      const width = aperture * (0.45 + 0.75 * roll())
      const strength = relief * (0.45 + 0.8 * roll())
      const sign = roll() < 0.5 ? -1 : 1
      cut(x, y, angle, length, width, strength, sign)
      // Short splays often release a wedge beside the parent fault.
      if (roll() < 0.64) {
        const t = (roll() - 0.5) * length * 0.76
        cut(x + Math.cos(angle) * t, y + Math.sin(angle) * t, angle + sign * (0.1 + 0.65 * roll()),
          length * (0.2 + 0.34 * roll()), width * 0.56, strength * 0.52, -sign)
      }
    }
  }
  return { slip, depth, damage }
}

// Small lenticular hollows, vesicles or mica flakes, with a long tail of
// larger inclusions. Only the substrate chosen by the recipe exposes them.
export function inclusions(seed, count, radius, aspect, strike, spread) {
  const roll = random(seed), mask = field()
  for (let n = 0; n < count; n++) {
    const x = size * roll(), y = size * roll()
    const r = radius * (0.18 + 0.82 * roll() ** 3)
    const angle = strike + spread * (roll() - 0.5)
    const ax = Math.cos(angle) / r, ay = Math.sin(angle) / r
    const ratio = aspect * (0.6 + 0.4 * roll())
    const tilt = (roll() - 0.5) * 0.75
    for (let b = Math.floor(y - r); b <= y + r; b++) {
      for (let a = Math.floor(x - r); a <= x + r; a++) {
        const u = (a - x) * ax + (b - y) * ay
        const v = ((b - y) * ax - (a - x) * ay) / ratio
        const d = u * u + v * v + tilt * u * v
        const i = index(a, b)
        mask[i] = Math.max(mask[i], ramp(1, 0.04, d))
      }
    }
  }
  return mask
}
