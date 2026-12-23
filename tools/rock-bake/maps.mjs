import { clamp, field, index, size } from './fields.mjs'
import { geology, materials } from './geology.mjs'

const roughnessRange = { sandstone: [0.78, 0.94], basalt: [0.64, 0.88], granite: [0.66, 0.91] }

// A separable binomial filter rounds fracture shoulders over a texel. Filtering
// the height before differentiation also keeps subpixel tips out of the slopes.
function soften(src) {
  const tmp = field(), out = field()
  for (let i = 0; i < src.length; i++) {
    const x = i % size, y = Math.floor(i / size)
    tmp[i] = (src[index(x - 2, y)] + 4 * src[index(x - 1, y)] + 6 * src[i]
      + 4 * src[index(x + 1, y)] + src[index(x + 2, y)]) / 16
  }
  for (let i = 0; i < src.length; i++) {
    const x = i % size, y = Math.floor(i / size)
    out[i] = (tmp[index(x, y - 2)] + 4 * tmp[index(x, y - 1)] + 6 * tmp[i]
      + 4 * tmp[index(x, y + 1)] + tmp[index(x, y + 2)]) / 16
  }
  return out
}

function normals(h, dx, dy) {
  const data = Buffer.alloc(size * size * 4)
  for (let i = 0; i < h.length; i++) {
    const x = i % size, y = Math.floor(i / size)
    // +Y points up the image, opposite the direction of increasing row.
    const sx = (h[index(x - 1, y)] - h[index(x + 1, y)]) / (2 * dx)
    const sy = (h[index(x, y + 1)] - h[index(x, y - 1)]) / (2 * dy)
    const scale = 127.5 / Math.sqrt(1 + sx * sx + sy * sy)
    const r = Math.round(127.5 + sx * scale), g = Math.round(127.5 + sy * scale)
    const z = Math.sqrt(Math.max(0, 1 - (r / 127.5 - 1) ** 2 - (g / 127.5 - 1) ** 2))
    data.set([r, g, Math.round(127.5 * (1 + z)), 255], i * 4)
  }
  return data
}

// Opposing horizon samples cancel uniform slope on a tilted face. A narrow
// notch can occlude along one axis even when it is open along the other.
function horizon(h, x, y, r, dx, dy) {
  const mid = 2 * h[index(x, y)]
  const a = (h[index(x + r, y)] + h[index(x - r, y)] - mid) / dx
  const b = (h[index(x, y + r)] + h[index(x, y - r)] - mid) / dy
  const diag = Math.sqrt(dx * dx + dy * dy)
  const c = (h[index(x + r, y + r)] + h[index(x - r, y - r)] - mid) / diag
  const d = (h[index(x - r, y + r)] + h[index(x + r, y - r)] - mid) / diag
  return (Math.max(0, a) + Math.max(0, b) + Math.max(0, c) + Math.max(0, d)) / (8 * r)
}

function controls(rock, h, dx, dy, [low, high]) {
  const data = Buffer.alloc(size * size)
  const finish = soften(rock.roughness)
  const sorted = h.slice().sort()
  // Preserve headroom for both terraces and joints without allowing a single
  // exceptional peak to set the range for the whole Height-Lerp map.
  const floor = sorted[Math.floor(h.length * 0.001)], top = sorted[Math.floor(h.length * 0.999)]
  const minRough = Math.ceil(low * 255), maxRough = Math.floor(high * 255)
  let offset = 0
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      let ao = 0, rough = 0, height = 0, cavity = 0
      let minAO = 1, minH = 1, maxCavity = 0
      for (let k = 0; k < 4; k++) {
        const u = x + (k & 1), v = y + (k >> 1), i = index(u, v)
        const near = horizon(h, u, v, 3, dx, dy)
        const mid = horizon(h, u, v, 8, dx, dy)
        const far = horizon(h, u, v, 22, dx, dy)
        const open = 1 - (165 / 255) * clamp(0.62 * near + 0.9 * mid + 0.38 * far - 0.21)
        const collect = clamp(rock.pocket[i] + 0.4 * near + 0.89 * mid + 0.65 * far - 0.31)
        // Retain coverage of sub-2px crevices in the unsmoothed source.
        const level = clamp((h[i] - floor) / (top - floor))
        minAO = Math.min(minAO, open)
        minH = Math.min(minH, clamp((rock.height[i] - floor) / (top - floor)))
        maxCavity = Math.max(maxCavity, collect)
        ao += open
        rough += finish[i]
        height += level
        cavity += collect
      }
      data[offset++] = Math.round(255 * (0.15 * ao + 0.4 * minAO))
      data[offset++] = Math.round(minRough + (maxRough - minRough) * rough / 4)
      data[offset++] = Math.round(255 * (0.2 * height + 0.2 * minH))
      data[offset++] = Math.round(255 * (0.125 * cavity + 0.5 * maxCavity))
    }
  }
  return data
}

// The renderer uploads every map with flipY=false. Put the bottom scanline at
// v=0, so increasing v is tangent +Y in both the height and the normal texture.
function bottomUp(data, width) {
  const out = Buffer.alloc(data.length)
  const stride = width * 4
  for (let y = 0; y < width; y++) {
    data.copy(out, (width - 1 - y) * stride, y * stride, (y + 1) * stride)
  }
  return out
}

export function synthesize(lithology) {
  const { seed, macroMeters } = materials[lithology]
  const [dx, dy] = macroMeters.map(m => 1000 * m / size)
  const rock = geology(lithology, seed)
  const h = soften(rock.height)
  const face = soften(soften(h))
  const bevel = soften(rock.pocket)
  const sharpness = lithology === 'basalt' ? 0.35 : 0.95
  // Preserve the tighter bevel where flaking or undercutting has exposed it.
  for (let i = 0; i < h.length; i++) {
    face[i] += clamp(bevel[i] * sharpness) * (h[i] - face[i])
  }
  return {
    albedo: bottomUp(rock.albedo, size),
    normal: bottomUp(normals(face, dx, dy), size),
    controls: bottomUp(controls(rock, h, dx, dy, roughnessRange[lithology]), size / 2),
  }
}
