import type * as Three from 'three'
import type { MaterialCategory, MaterialTriple, RoofMaterialKind, WallStyleKind } from '@sceneweave/core'
import type { QuaterniusSurfaceKey, QuaterniusSurfaceStore } from './quaternius-surfaces.js'

const TILE = 256
const TAU = Math.PI * 2

type Canvas = CanvasRenderingContext2D
type Channels = [Canvas, Canvas, Canvas]
type Paint = [color: string, height: number, roughness: number]
type Random = () => number
type Recipe = (channels: Channels, rand: Random) => void
type XY = [number, number]

type MaterialSpec = Omit<MaterialTriple<Three.Texture>, 'map' | 'bumpMap' | 'roughnessMap'> & { paint: Recipe }

function randomFor(key: string): Random {
  let state = 2166136261
  for (const letter of key) state = Math.imul(state ^ letter.charCodeAt(0), 16777619)
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

function shade(hex: string, step: number): string {
  return `rgb(${rgb(hex).map(value => Math.round(value + step)).join(',')})`
}

function ink([color, height, roughness]: Paint): [string, string, string] {
  return [color, `rgb(${height},${height},${height})`, `rgb(${roughness},${roughness},${roughness})`]
}

function rect(channels: Channels, x: number, y: number, width: number, height: number, paint: Paint): void {
  const colors = ink(paint)
  channels.forEach((ctx, index) => {
    ctx.fillStyle = colors[index]
    ctx.fillRect(x, y, width, height)
  })
}

function draw(channels: Channels, path: (ctx: Canvas) => void, paint: Paint, width?: number, opacity = 1): void {
  const colors = ink(paint)
  channels.forEach((ctx, index) => {
    ctx.globalAlpha = opacity
    ctx.beginPath()
    path(ctx)
    if (width === undefined) {
      ctx.fillStyle = colors[index]
      ctx.fill()
    } else {
      ctx.strokeStyle = colors[index]
      ctx.lineWidth = width
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  })
}

function line(channels: Channels, points: XY[], paint: Paint, width: number, opacity = 1): void {
  draw(channels, ctx => {
    ctx.moveTo(...points[0])
    for (const point of points.slice(1)) ctx.lineTo(...point)
  }, paint, width, opacity)
}

function dot(channels: Channels, x: number, y: number, rx: number, ry: number, paint: Paint, opacity = 1, tilt = 0): void {
  draw(channels, ctx => ctx.ellipse(x, y, rx, ry, tilt, 0, TAU), paint, undefined, opacity)
}

function tileX(x: number, end: number, paint: (offset: number) => void): void {
  if (x < TILE && end > 0) paint(0)
  if (x < 0) paint(TILE)
  if (end > TILE) paint(-TILE)
}

function tileMark(x: number, y: number, radius: number, paint: (x: number, y: number) => void): void {
  tileX(x - radius, x + radius, dx => {
    paint(x + dx, y)
    if (y - radius < 0) paint(x + dx, y + TILE)
    if (y + radius > TILE) paint(x + dx, y - TILE)
  })
}

function panel(channels: Channels, y: number, height: number, paint: () => void): void {
  for (const ctx of channels) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, y, TILE, height)
    ctx.clip()
  }
  paint()
  for (const ctx of channels) ctx.restore()
}

interface BoardStyle {
  colors: string[]
  rows: number
  boards: number
  nails?: boolean
  logs?: boolean
  sawMarks?: boolean
}

function boards(channels: Channels, rand: Random, style: BoardStyle): void {
  const { colors, rows, boards: count, nails, logs, sawMarks } = style
  const h = TILE / rows
  const w = TILE / count
  rect(channels, 0, 0, TILE, TILE, ['#382820', 63, 239])

  for (let row = 0; row < rows; row++) {
    const y = row * h
    const shift = count > 1 ? w * (0.18 + (row % 3) * 0.26 + rand() * 0.12) : 0
    for (let index = 0; index < count; index++) {
      const x = index * w - shift
      const color = colors[Math.floor(rand() * colors.length)]
      const fibers = Array.from({ length: logs ? 23 : 18 }, () => ({
        x: 2 + rand() * (w - 11), y: 3 + rand() * (h - 6), length: 5 + rand() * w * 0.42,
        tone: rand() * 61 - 36, bow: rand() * 3 - 1.5, width: 0.34 + rand() * 0.65,
      }))
      const cuts = sawMarks ? Array.from({ length: 28 }, () => ({
        x: 3 + rand() * (w - 6), y: 4 + rand() * (h - 11), length: 1.6 + rand() * 5.5,
      })) : []
      const knotX = w * (0.22 + rand() * 0.58)
      const knotY = h * (0.29 + rand() * 0.42)
      const knotSize = 2.1 + rand() * 2.5
      tileX(x, x + w, offset => {
        const u = x + offset
        rect(channels, u + 0.7, y + 1.15, w - 1.4, h - 1.9, [color, 169, 216])
        rect(channels, u + 1, y + 1.35, w - 2, h * 0.14, [shade(color, 20), 188, 203])
        if (logs) rect(channels, u + 1, y + h * 0.22, w - 2, h * 0.33, [shade(color, 9), 203, 212])
        rect(channels, u + 1, y + h - 3.1, w - 2, 2.3, [shade(color, -25), 112, 233])
        for (const fiber of fibers) {
          const start = u + fiber.x
          const end = Math.min(u + w - 2, start + fiber.length)
          draw(channels, ctx => {
            ctx.moveTo(start, y + fiber.y)
            ctx.quadraticCurveTo((start + end) / 2, y + fiber.y + fiber.bow, end, y + fiber.y)
          }, [shade(color, fiber.tone), 164 + Math.round(fiber.tone * 0.64), 219 - Math.round(fiber.tone * 0.36)], fiber.width, 0.55)
        }
        for (const cut of cuts) {
          line(channels, [[u + cut.x, y + cut.y], [u + cut.x + cut.length * 0.13, y + cut.y + cut.length]],
            [shade(color, -32), 139, 231], 0.64, 0.52)
        }
        for (let ring = 3; ring >= 1; ring--) {
          draw(channels, ctx => ctx.ellipse(u + knotX, y + knotY, knotSize * ring * 0.82, ring * 0.76, -0.08, 0, TAU),
            [shade(color, -33), 133, 227], 0.58, 0.57)
        }
        dot(channels, u + knotX, y + knotY, 1.6, 0.73, [shade(color, -48), 103, 237], 0.73)
        if (nails) {
          for (const nailX of [u + 4.5, u + w - 4.5]) {
            for (const nailY of [y + h * 0.23, y + h * 0.77]) {
              dot(channels, nailX, nailY, 1.35, 1.1, ['#433a36', 98, 187])
              dot(channels, nailX - 0.3, nailY - 0.29, 0.49, 0.36, ['#998375', 199, 137])
            }
          }
        }
        if (logs) {
          const notch = row % 2 === 0 ? u + 7 : u + w - 7
          line(channels, [[notch - 2, y + 2], [notch + 1, y + h * 0.48], [notch, y + h - 2]],
            [shade(color, -37), 92, 239], 1.5)
          line(channels, [[notch + 1, y + 3], [notch + 3, y + h * 0.49], [notch + 2, y + h - 4]],
            [shade(color, 18), 186, 220], 0.85)
        }
      })
    }
  }
}

interface StoneStyle {
  colors: string[]
  mortar: string
  rows: number
  columns: number
  moss?: number
  chiseled?: boolean
  cobble?: boolean
}

function stones(channels: Channels, rand: Random, style: StoneStyle, top = 0, height = TILE): void {
  const { colors, mortar, rows, columns, moss = 0, chiseled, cobble } = style
  const rowHeight = height / rows
  const columnWidth = TILE / columns
  rect(channels, 0, top, TILE, height, [mortar, 67, 247])

  for (let row = 0; row < rows; row++) {
    const edges = Array.from({ length: columns }, (_, i) => (i - (row % 2) * 0.48) * columnWidth + (rand() - 0.5) * columnWidth * 0.26)
    for (let column = 0; column < columns; column++) {
      const x = edges[column]
      const width = (edges[column + 1] ?? edges[0] + TILE) - x
      const y = top + row * rowHeight
      const gap = cobble ? 1.35 : 1.15
      const corner = Math.min(width, rowHeight) * (cobble ? 0.28 : 0.1 + rand() * 0.13)
      const color = colors[Math.floor(rand() * colors.length)]
      const points: XY[] = [[gap, corner], [corner, gap], [width - corner, gap + rand()],
        [width - gap, corner], [width - gap * 1.3, rowHeight - corner],
        [width - corner * 1.15, rowHeight - gap], [corner * 0.92, rowHeight - gap - rand()], [gap, rowHeight - corner]]
      const freckles = Array.from({ length: Math.ceil(width * rowHeight / (cobble ? 75 : 69)) }, () => ({
        x: corner + rand() * (width - 2 * corner), y: 3 + rand() * (rowHeight - 6),
        size: 0.3 + rand() * 1.26, tint: rand() * 56 - 27,
      }))
      const crack = rand() < 0.42
      const mossy = rand() < moss
      const mossFlecks = mossy ? Array.from({ length: 14 }, () => [
        width * (0.12 + rand() * 0.75), rowHeight - 2 - rand() ** 2 * rowHeight * 0.3, 0.6 + rand() * 2.0,
      ] as const) : []
      tileX(x - 2, x + width + 2, offset => {
        const u = x + offset
        const outline = points.map(([px, py]): XY => [u + px, y + py])
        draw(channels, ctx => {
          ctx.moveTo(...outline[0])
          for (const point of outline.slice(1)) ctx.lineTo(...point)
          ctx.closePath()
        }, [color, 180, 226])
        line(channels, outline.slice(0, 4), [shade(color, 31), 213, 208], cobble ? 1.9 : 1.4, 0.75)
        line(channels, outline.slice(4).concat([outline[0]]), [shade(color, -26), 117, 243], 1.45, 0.76)
        for (const fleck of freckles) {
          const paint: Paint = [shade(color, fleck.tint), 173 + Math.round(fleck.tint * 0.57), 222 + Math.round(fleck.tint * 0.43)]
          if (chiseled) line(channels, [[u + fleck.x, y + fleck.y], [u + fleck.x + fleck.size * 2.7, y + fleck.y - fleck.size * 0.59]], paint, 0.56, 0.57)
          else dot(channels, u + fleck.x, y + fleck.y, fleck.size, fleck.size * 0.62, paint, 0.63, 0.34)
        }
        if (crack && !cobble) {
          line(channels, [[u + width * 0.65, y + 1], [u + width * 0.61, y + rowHeight * 0.2],
            [u + width * 0.66, y + rowHeight * 0.29], [u + width * 0.56, y + rowHeight * 0.49]],
          [shade(color, -41), 112, 238], 0.8, 0.68)
        }
        for (const [fx, fy, size] of mossFlecks) {
          dot(channels, u + fx, y + fy, size, size * 0.58, ['#68704a', 145, 246], 0.64, -0.3)
          dot(channels, u + fx + 0.45, y + fy - 0.6, size * 0.5, size * 0.37, ['#8a8b56', 175, 242], 0.66)
        }
      })
    }
  }
}

function noiseGrid(size: number, rand: Random) {
  // Both callers sample a single tile in [0, 1). Duplicate the seam once
  // instead of wrapping eight indices for each noise sample.
  const stride = size + 1
  const grid = new Float64Array(stride * stride)
  for (let y = 0; y < size; y++) {
    const row = y * stride
    for (let x = 0; x < size; x++) grid[row + x] = rand()
    grid[row + size] = grid[row]
  }
  grid.copyWithin(size * stride, 0, stride)
  return grid
}

const smooth = (value: number) => value * value * (3 - 2 * value)

function periodicNoise(size: number, rand: Random): (u: number, v: number) => number {
  const stride = size + 1, grid = noiseGrid(size, rand)
  return (u, v) => {
    const x = Math.floor(u * size)
    const y = Math.floor(v * size)
    const tx = smooth(u * size - x)
    const ty = smooth(v * size - y)
    const top = y * stride + x, bottom = top + stride
    const a = grid[top] * (1 - tx) + grid[top + 1] * tx
    const b = grid[bottom] * (1 - tx) + grid[bottom + 1] * tx
    return a * (1 - ty) + b * ty
  }
}

// Painting a full tile uses the same horizontal samples on every scanline.
// Keep doubles until the channel write so the seeded pixels round identically.
function noiseRows(size: number, rand: Random) {
  const grid = noiseGrid(size, rand)
  const rows = new Float64Array((size + 1) * TILE)
  for (let x = 0; x < TILE; x++) {
    const u = x * size / TILE, col = Math.floor(u), t = smooth(u - col)
    for (let y = 0; y <= size; y++) {
      const i = y * (size + 1) + col
      rows[y * TILE + x] = grid[i] * (1 - t) + grid[i + 1] * t
    }
  }
  const line = new Float64Array(TILE)
  return (y: number) => {
    const v = y * size / TILE, row = Math.floor(v), t = smooth(v - row)
    const start = row * TILE
    for (let x = 0; x < TILE; x++) line[x] = rows[start + x] * (1 - t) + rows[start + TILE + x] * t
    return line
  }
}

function mottle(channels: Channels, rand: Random, colors: [string, string, string], relief: number, roughness: number): void {
  const coarse = noiseRows(4, rand)
  const middle = noiseRows(11, rand)
  const fine = noiseRows(29, rand)
  const images = channels.map(ctx => ctx.createImageData(TILE, TILE))
  const [albedo, bump, finish] = images.map(i => i.data)
  const palette = colors.map(rgb)
  for (let y = 0; y < TILE; y++) {
    const low = coarse(y), mid = middle(y), high = fine(y)
    for (let x = 0; x < TILE; x++) {
      const grain = (rand() - 0.5) * 13
      const micro = high[x]
      const tone = Math.min(1, Math.max(0, 0.56 * low[x] + 0.29 * mid[x] + 0.15 * micro)) * 2
      const lower = Math.min(1, Math.floor(tone))
      const blend = tone - lower
      const pixel = (y * TILE + x) * 4
      const height = 147 + (tone - 1) * relief + grain * 0.95
      const rough = roughness + (micro - 0.5) * 20 + grain * 0.55
      const a = palette[lower], b = palette[lower + 1]
      albedo[pixel] = a[0] * (1 - blend) + b[0] * blend + grain
      albedo[pixel + 1] = a[1] * (1 - blend) + b[1] * blend + grain
      albedo[pixel + 2] = a[2] * (1 - blend) + b[2] * blend + grain
      bump[pixel] = bump[pixel + 1] = bump[pixel + 2] = height
      finish[pixel] = finish[pixel + 1] = finish[pixel + 2] = rough
      albedo[pixel + 3] = bump[pixel + 3] = finish[pixel + 3] = 255
    }
  }
  channels.forEach((ctx, index) => ctx.putImageData(images[index], 0, 0))
}

type GroundDetail = 'meadow' | 'moss' | 'leaves' | 'gravel' | 'dirt' | 'rock' | 'ripples'

function ground(colors: [string, string, string], detail: GroundDetail): Recipe {
  return (channels, rand) => {
    mottle(channels, rand, colors, detail === 'ripples' ? 16 : 35, detail === 'ripples' ? 169 : 228)
    if (detail === 'ripples') {
      for (let i = 0; i < 183; i++) {
        const x = rand() * TILE
        const y = rand() * TILE
        const length = 5 + rand() ** 2 * 39
        const crest = rand() < 0.22
        const color = crest ? '#b0d5c9' : i % 2 ? '#6ba59f' : '#37666f'
        tileMark(x, y, length, (u, v) => {
          draw(channels, ctx => {
            ctx.moveTo(u - length * 0.5, v + 0.8)
            ctx.bezierCurveTo(u - length * 0.21, v - 1.6, u + length * 0.25, v + 1.5, u + length * 0.5, v - 0.85)
          }, [color, crest ? 184 : 150, crest ? 126 : 152], crest ? 1.2 : 0.69, crest ? 0.61 : 0.38)
        })
      }
      return
    }
    if (detail === 'rock') {
      // Broken strata with occasional cross fractures. Wrap short marks over all four tile edges.
      for (let i = 0; i < 47; i++) {
        const x = rand() * TILE, y = rand() * TILE
        const length = 8 + rand() ** 1.6 * 70
        const heading = (i % 4 === 0 ? -0.98 : 0.36) + (rand() - 0.5) * 0.72
        const dx = Math.cos(heading), dy = Math.sin(heading)
        const count = 4 + Math.floor(length / 10)
        const width = 0.55 + rand() * 1.35
        const path = Array.from({ length: count + 1 }, (_, k): XY => {
          const s = length * (k / count - 0.5)
          const shift = (rand() - 0.5) * (k % 2 === 0 ? 7 : 3.4)
          return [dx * s + dy * shift, dy * s - dx * shift]
        })
        tileMark(x, y, length / 2 + 6, (u, v) => {
          const fracture = path.map(([px, py]): XY => [px + u, py + v])
          line(channels, fracture, ['#514f49', 87, 242], width, 0.54)
          line(channels, fracture.map(([px, py]) => [px + dy, py - dx]), ['#c6bb9f', 184, 209], width * 0.6, 0.46)
        })
      }
    }
    const patches = periodicNoise(6, rand)
    for (let i = 0; i < 1680; i++) {
      const x = rand() * TILE
      const y = rand() * TILE
      const size = 0.52 + rand() * 1.9
      const phase = rand()
      const patch = patches(x / TILE, y / TILE)
      tileMark(x, y, size * 3, (u, v) => {
        if (detail === 'meadow' && phase > 0.12) {
          const color = patch > 0.54 ? '#9d9d60' : patch > 0.35 ? '#758953' : '#3e644c'
          line(channels, [[u - size * 0.31, v + size], [u, v], [u + size * (0.32 + patch * 0.31), v - size * 1.17]],
            [color, phase > 0.52 ? 178 : 124, 215], 0.45 + size * 0.1, 0.56)
        } else if (detail === 'gravel' && phase > 0.52) {
          dot(channels, u + 0.66, v + 0.8, size * 1.3, size * 0.87, ['#5e4d3b', 111, 240], 0.57, patch)
          dot(channels, u, v, size * 1.22, size * 0.77, [phase > 0.81 ? '#c6b299' : '#988a74', 180, 204], 0.87, patch)
          dot(channels, u - size * 0.26, v - size * 0.32, size * 0.57, size * 0.27, ['#d3c8ae', 195, 198], 0.53)
        } else if (detail === 'leaves' && phase > 0.48) {
          dot(channels, u, v, size * 1.45, size * 0.46, [patch > 0.5 ? '#9b7550' : '#674c36', 181, 228], 0.77, phase * TAU)
          line(channels, [[u - size * Math.cos(phase * TAU), v - size * Math.sin(phase * TAU)], [u, v]], ['#b09465', 191, 237], 0.45, 0.6)
        } else {
          const pale = detail === 'moss' ? '#878a56' : '#b5976d'
          const dark = detail === 'moss' ? '#344937' : colors[0]
          dot(channels, u, v, size, size * 0.57, [phase > 0.49 ? pale : dark, phase > 0.5 ? 174 : 117, 233], 0.42, phase * TAU)
        }
      })
    }
  }
}

type ShingleStyle = 'clay' | 'slate' | 'cedar'

function shingles(colors: string[], style: ShingleStyle, key: string): Recipe {
  return (channels, rand) => {
    const rows = style === 'cedar' ? 10 : 8
    const columns = style === 'clay' ? 9 : 8
    const w = TILE / columns
    const h = TILE / rows
    rect(channels, 0, 0, TILE, TILE, [colors[0], 105, 240])
    const seed = `${key}:${rand()}`
    // Each course covers the heads of the next course. Repeat its offsets across the tile boundary.
    for (let row = rows; row >= -1; row--) {
      const index = (row + rows) % rows
      const roll = randomFor(`${seed}:${index}`)
      const y = row * h
      const offset = index % 2 === 0 ? w * 0.25 : w * 0.75
      for (let column = 0; column < columns; column++) {
        const x = column * w - offset
        const color = colors[Math.floor(roll() * colors.length)]
        const edge = h + 1 + roll() * 2.7
        const curve = style === 'clay' ? 7 : 2.1
        const marks = Array.from({ length: 11 }, () => ({
          x: 3 + roll() * (w - 6), y: 4 + roll() * (h - 6),
          tint: roll() * 61 - 30, length: 2 + roll() * h * 0.48,
        }))
        const lichen = roll() < 0.28
        tileX(x, x + w, dx => {
          const u = x + dx
          const face = (ctx: Canvas) => {
            ctx.moveTo(u + 0.65, y - 1)
            ctx.lineTo(u + w - 0.75, y - 1)
            ctx.lineTo(u + w - 0.94, y + edge - 2.6)
            ctx.quadraticCurveTo(u + w * 0.47, y + edge + curve, u + 0.78, y + edge - 2.6)
            ctx.closePath()
          }
          draw(channels, ctx => {
            ctx.translate(0, 2.0)
            face(ctx)
            ctx.translate(0, -2.0)
          }, [shade(color, -52), 77, 246])
          draw(channels, face, [color, 164, 219])
          draw(channels, ctx => {
            ctx.moveTo(u + 2, y + edge - 4.1)
            ctx.quadraticCurveTo(u + w * 0.48, y + edge + curve - 2.2, u + w - 2, y + edge - 4.1)
          }, [shade(color, 29), 211, 205], 1.35, 0.81)
          if (style === 'clay') {
            draw(channels, ctx => {
              ctx.moveTo(u + w * 0.17, y + 2)
              ctx.quadraticCurveTo(u + w * 0.36, y + h * 0.58, u + w * 0.31, y + edge - 2)
            }, [shade(color, 24), 208, 209], w * 0.23, 0.44)
            line(channels, [[u + w - 2.2, y + 2], [u + w - 4.7, y + edge - 2]], [shade(color, -26), 117, 235], 1.5, 0.72)
          }
          for (const mark of marks) {
            const sx = u + mark.x
            const sy = Math.min(y + mark.y, y + edge - 3)
            const paint: Paint = [shade(color, mark.tint), 166 + Math.round(mark.tint * 0.55), 223]
            if (style === 'cedar') line(channels, [[sx, sy], [sx + 0.51, Math.min(sy + mark.length, y + edge - 2)]], paint, 0.61, 0.65)
            else dot(channels, sx, sy, style === 'slate' ? 2.1 : 1.1, 0.51, paint, 0.62, -0.38)
            if (lichen && mark.y > h * 0.49) dot(channels, sx, sy + 4, 1.4, 0.75, ['#807d51', 161, 245], 0.7, 0.4)
          }
        })
      }
    }
  }
}

const thatch: Recipe = (channels, rand) => {
  mottle(channels, rand, ['#816039', '#b38a49', '#cfaa69'], 26, 229)
  for (let row = 0; row < 6; row++) {
    const y = row * TILE / 6
    const phase = rand() * TAU
    const fringe = Array.from({ length: 25 }, (_, i): XY => [i * TILE / 24, y + 2.8 * Math.sin(i * TAU / 24 * 4 + phase)])
    for (const shift of [-TILE, 0, TILE]) {
      line(channels, fringe.map(([u, v]) => [u, v + shift]), ['#78542d', 93, 243], 2.9, 0.71)
      line(channels, fringe.map(([u, v]) => [u, v + shift - 2.5]), ['#e2bd76', 208, 220], 1.31, 0.57)
    }
  }
  for (let i = 0; i < 1640; i++) {
    const x = rand() * TILE
    const y = rand() * TILE
    const length = 3 + rand() * 22
    const shift = (rand() - 0.48) * 5
    const light = rand() > 0.49
    const paint: Paint = light ? ['#e3bd77', 193, 209] : ['#806039', 107, 243]
    tileMark(x, y, length + 3, (u, v) => {
      draw(channels, ctx => {
        ctx.moveTo(u, v - length * 0.5)
        ctx.quadraticCurveTo(u + shift * 0.8, v, u + shift, v + length * 0.5)
      }, paint, 0.47 + length * 0.022, 0.55)
    })
  }
}

const ashlar: StoneStyle = {
  colors: ['#aa967d', '#b5a38b', '#9f8c76', '#a49d8f', '#938477', '#c0ad8f'],
  mortar: '#60564b', rows: 6, columns: 4, moss: 0.36, chiseled: true,
}
const cryptAshlar: StoneStyle = {
  colors: ['#97968a', '#8f8c80', '#7b7a74', '#a3a191', '#a59a85', '#928773'],
  mortar: '#47443e', rows: 5, columns: 4, moss: 0.55, chiseled: true,
}
const dungeonAshlar: StoneStyle = {
  colors: ['#4b4e54', '#3b3d42', '#52565c', '#42454b', '#4d504f', '#36383e'],
  mortar: '#1f2125', rows: 5, columns: 4, moss: 0.64, chiseled: true,
}

function cavernRockWall(channels: Channels, rand: Random, colors: [string, string, string], dampMoss = true): void {
  mottle(channels, rand, colors, 54, 240)
  // Irregular horizontal bedrock strata bands.
  for (let band = 0; band < 7; band++) {
    const baseY = (band + 0.5) * (TILE / 7) + (rand() - 0.5) * 14
    const phase = rand() * TAU
    const amp = 4 + rand() * 8
    const pts: XY[] = Array.from({ length: 17 }, (_, i): XY => {
      const t = i / 16
      return [t * TILE, baseY + Math.sin(t * TAU * 2 + phase) * amp + Math.cos(t * TAU * 3 - phase) * (amp * 0.45)]
    })
    for (const shift of [-TILE, 0, TILE]) {
      const shifted = pts.map(([u, v]): XY => [u, v + shift])
      line(channels, shifted, ['#26221e', 74, 248], 1.6 + rand() * 2.2, 0.58)
      line(channels, shifted.map(([u, v]): XY => [u, v - 1.8]), [shade(colors[2], 14), 196, 224], 1.1, 0.42)
    }
  }
  // Fractured angular rock faces and cross fissures.
  for (let i = 0; i < 42; i++) {
    const x = rand() * TILE, y = rand() * TILE
    const length = 14 + rand() ** 1.4 * 62
    const heading = (i % 3 === 0 ? -1.1 : i % 3 === 1 ? 0.25 : 0.92) + (rand() - 0.5) * 0.5
    const dx = Math.cos(heading), dy = Math.sin(heading)
    const count = 3 + Math.floor(length / 12)
    const path = Array.from({ length: count + 1 }, (_, k): XY => {
      const s = length * (k / count - 0.5)
      const jitter = (rand() - 0.5) * 8
      return [dx * s + dy * jitter, dy * s - dx * jitter]
    })
    tileMark(x, y, length * 0.6 + 6, (u, v) => {
      const fracture = path.map(([px, py]): XY => [u + px, v + py])
      line(channels, fracture, ['#231f1b', 62, 249], 1.2 + rand() * 1.6, 0.62)
      line(channels, fracture.map(([px, py]): XY => [px + dy * 1.3, py - dx * 1.3]), [shade(colors[2], 18), 204, 220], 0.9, 0.46)
    })
  }
  // Damp subterranean moss weathering near the wall base.
  if (dampMoss) {
    for (let i = 0; i < 95; i++) {
      const mx = rand() * TILE
      const my = TILE - rand() ** 1.8 * 66
      const r = 1.6 + rand() * 4.2
      tileX(mx - r, mx + r, ox => {
        dot(channels, mx + ox, my, r, r * 0.62, [i % 2 ? '#3b4a33' : '#4a5738', 152, 246], 0.36 + rand() * 0.24, rand() * TAU)
      })
    }
  }
}

function framedPlaster(channels: Channels, rand: Random, style: 'tavern' | 'interior' | 'tudor' | 'tudor-interior'): void {
  const masonry = style === 'tavern' || style === 'interior'
  const inside = style === 'interior' || style === 'tudor-interior'
  const sill = masonry ? 164 : inside ? 182 : 243
  mottle(channels, rand, inside ? ['#ba9d7c', '#d8bda0', '#e3cda9'] : ['#b3a08b', '#d2bea1', '#ecdbc0'], 19, 233)
  if (masonry) {
    const style = inside ? { ...ashlar, colors: ['#a79177', '#b8a187', '#977f66', '#b09a7f'], moss: 0.07 } : ashlar
    panel(channels, sill, TILE - sill, () => stones(channels, rand, { ...style, rows: 3 }, sill, TILE - sill))
  } else if (inside) {
    const wood = { rows: 1, boards: 12, colors: ['#8d6649', '#9f7450', '#946b4a'], nails: false }
    panel(channels, sill, TILE - sill, () => boards(channels, rand, wood))
  }

  const wood = inside ? '#72503a' : '#5b3e2c'
  const beam = (x1: number, y1: number, x2: number, y2: number, width: number) => {
    line(channels, [[x1 + 1.8, y1 + 1.35], [x2 + 1.8, y2 + 1.35]], ['#615244', 98, 241], width + 2.6, 0.7)
    line(channels, [[x1, y1], [x2, y2]], [wood, 177, 213], width)
    line(channels, [[x1 - 1.7, y1 - 2], [x2 - 1.7, y2 - 2]], [shade(wood, 28), 200, 221], width * 0.14, 0.73)
    line(channels, [[x1 + 1.7, y1 + 3], [x2 + 1.7, y2 + 3]], [shade(wood, -16), 152, 234], width * 0.18, 0.78)
  }
  if (!inside || !masonry) {
    beam(5, sill, 61, 8, 9)
    beam(TILE - 5, sill, TILE - 61, 8, 9)
    for (const x of [0, TILE * 0.5, TILE]) beam(x, 2, x, sill - 2, inside ? 11 : 15)
    beam(0, 6, TILE, 6, 12)
  }
  beam(0, sill, TILE, sill, inside ? 10 : 13)
  for (const x of [5, TILE / 2 - 2, TILE / 2 + 2, TILE - 5]) dot(channels, x, sill - 0.4, 1.5, 1.25, ['#3c2c24', 124, 234])
}

function spec(color: string, repeatMeters: [number, number], bumpScale: number, paint: Recipe): MaterialSpec {
  return { color, repeatMeters, roughness: 0.96, metalness: 0, bumpScale, paint }
}

const surfaces: Record<MaterialCategory, MaterialSpec> = {
  'wood-floor': spec('#9c714f', [2.7, 2.0], 0.011, (ctx, rand) => boards(ctx, rand, {
    colors: ['#a37750', '#8e6344', '#b1855c', '#996c49', '#a8815b'], rows: 8, boards: 3, nails: true,
  })),
  'stone-floor': spec('#aa9a83', [2.55, 2.35], 0.019, (ctx, rand) => stones(ctx, rand, {
    ...ashlar, rows: 4, columns: 4, chiseled: false, moss: 0.14,
  })),
  'basalt-floor': spec('#585457', [2.45, 2.2], 0.016, (ctx, rand) => stones(ctx, rand, {
    colors: ['#525056', '#636065', '#635e58', '#4d4d52', '#635e62'], mortar: '#302e32', rows: 4, columns: 4, moss: 0.22, chiseled: true,
  })),
  'dirt-floor': spec('#927350', [2.6, 2.6], 0.011, ground(['#654d37', '#94744f', '#ab8f62'], 'dirt')),
  'ground-grass': spec('#62764a', [3.1, 3.1], 0.017, ground(['#3c5640', '#667e4a', '#8e995e'], 'meadow')),
  'ground-moss': spec('#505d42', [2.8, 2.8], 0.016, ground(['#303f32', '#536749', '#79844f'], 'moss')),
  'ground-loam': spec('#63503b', [2.7, 2.7], 0.016, ground(['#3f352a', '#654e36', '#886742'], 'leaves')),
  'ground-gravel': spec('#9f8a69', [2.1, 2.1], 0.017, ground(['#79674f', '#9b886a', '#bbab8e'], 'gravel')),
  'path-gravel': spec('#a78965', [1.8, 1.8], 0.017, ground(['#796449', '#a08663', '#bfa781'], 'gravel')),
  'path-cobble': spec('#8e8473', [1.92, 1.68], 0.018, (ctx, rand) => stones(ctx, rand, {
    colors: ['#9d9383', '#8b8478', '#9d8872', '#adaa9c', '#827e75', '#ae9d7e'], mortar: '#554e43', rows: 9, columns: 8, moss: 0.18, cobble: true,
  })),
  'ground-rock': spec('#8b8276', [3.2, 2.2], 0.021, ground(['#5c584e', '#888072', '#a79b87'], 'rock')),
  'water-stream': {
    ...spec('#57908e', [3.6, 2.4], 0.018, ground(['#295e69', '#4e8c8a', '#76aaa1'], 'ripples')),
    roughness: 0.46, metalness: 0.06, transparent: true, opacity: 0.77,
  },
  'bridge-timber': spec('#8c6b50', [1.75, 1.75], 0.014, (ctx, rand) => boards(ctx, rand, {
    colors: ['#8d725c', '#a17f60', '#7e6350', '#a0876e'], rows: 7, boards: 1, nails: true, sawMarks: true,
  })),
}

const roofs: Record<RoofMaterialKind, MaterialSpec> = {
  terracotta: spec('#a95f45', [1.95, 1.72], 0.024, shingles(['#a85b40', '#b36a4d', '#9a503b', '#c17d58', '#a6644e'], 'clay', 'tiles')),
  slate: spec('#626e7d', [2.0, 1.65], 0.019, shingles(['#596675', '#6d7782', '#52606f', '#77818b', '#656c78'], 'slate', 'slate')),
  'wood-shingle': spec('#92734f', [1.8, 1.65], 0.019, shingles(['#8f6d4c', '#a27d56', '#ae8d67', '#86694f', '#a38867'], 'cedar', 'wood')),
  thatch: spec('#b89253', [1.9, 1.8], 0.018, thatch),
  stone: spec('#898474', [2.4, 1.9], 0.023, (ctx, rand) => stones(ctx, rand, { ...cryptAshlar, rows: 4, columns: 3 })),
}

interface WallSpec {
  exterior: MaterialSpec
  interior: MaterialSpec
  cap: MaterialSpec
  trimColor: string
}

const timberCap = spec('#644936', [1.9, 0.68], 0.009, (ctx, rand) => boards(ctx, rand, {
  colors: ['#624733', '#74553d', '#80604a'], rows: 3, boards: 2,
}))
const wallStyles: Record<WallStyleKind, WallSpec> = {
  'tavern-masonry': {
    exterior: spec('#bdab91', [2.95, 2.75], 0.016, (ctx, rand) => framedPlaster(ctx, rand, 'tavern')),
    interior: spec('#c5a787', [2.95, 2.75], 0.013, (ctx, rand) => framedPlaster(ctx, rand, 'interior')),
    cap: spec('#78654f', [1.75, 0.85], 0.015, (ctx, rand) => stones(ctx, rand, {
      colors: ['#7c6953', '#8d7960', '#736454', '#967e64'], mortar: '#554639', rows: 2, columns: 4, chiseled: true,
    })),
    trimColor: '#4a3322',
  },
  'timber-cabin': {
    exterior: spec('#896648', [2.75, 2.65], 0.021, (ctx, rand) => boards(ctx, rand, {
      colors: ['#8a664b', '#9a7656', '#8e6d50', '#a37b58', '#7c5a45'], rows: 9, boards: 2, logs: true,
    })),
    interior: spec('#b78b61', [2.75, 2.65], 0.011, (ctx, rand) => boards(ctx, rand, {
      colors: ['#b2885f', '#bc946b', '#a9835e', '#c19a70'], rows: 10, boards: 2,
    })),
    cap: timberCap,
    trimColor: '#4e3521',
  },
  'ruins-stone': {
    exterior: spec('#948d7c', [2.8, 2.5], 0.024, (ctx, rand) => stones(ctx, rand, cryptAshlar)),
    interior: spec('#8f887b', [2.8, 2.5], 0.024, (ctx, rand) => stones(ctx, rand, { ...cryptAshlar, moss: 0.31 })),
    cap: spec('#6a6963', [1.85, 0.8], 0.018, (ctx, rand) => stones(ctx, rand, {
      colors: ['#716e65', '#666863', '#838075', '#6e6e65'], mortar: '#49473f', rows: 2, columns: 3, chiseled: true, moss: 0.34,
    })),
    trimColor: '#56595c',
  },
  'plaster-timber': {
    exterior: spec('#cbb79b', [2.65, 2.67], 0.015, (ctx, rand) => framedPlaster(ctx, rand, 'tudor')),
    interior: spec('#c1a484', [2.65, 2.67], 0.013, (ctx, rand) => framedPlaster(ctx, rand, 'tudor-interior')),
    cap: timberCap,
    trimColor: '#46301f',
  },
  'dungeon-stone': {
    exterior: { ...spec('#4b4e54', [2.6, 2.5], 0.029, (ctx, rand) => stones(ctx, rand, dungeonAshlar)), roughness: 0.91 },
    interior: { ...spec('#3b3d42', [2.6, 2.5], 0.029, (ctx, rand) => stones(ctx, rand, { ...dungeonAshlar, moss: 0.58 })), roughness: 0.92 },
    cap: { ...spec('#33363b', [1.85, 0.85], 0.022, (ctx, rand) => stones(ctx, rand, {
      colors: ['#3f4248', '#33363b', '#494c52', '#383a40'], mortar: '#1b1d21', rows: 2, columns: 3, chiseled: true, moss: 0.48,
    })), roughness: 0.92 },
    trimColor: '#363940',
  },
  'cavern-rock': {
    exterior: { ...spec('#574e45', [2.9, 2.6], 0.038, (ctx, rand) => cavernRockWall(ctx, rand, ['#3a342f', '#4e463e', '#63594f'], true)), roughness: 0.94 },
    interior: { ...spec('#47413c', [2.9, 2.6], 0.038, (ctx, rand) => cavernRockWall(ctx, rand, ['#2e2925', '#423c37', '#554d45'], true)), roughness: 0.94 },
    cap: { ...spec('#3d3732', [2.4, 1.4], 0.034, (ctx, rand) => cavernRockWall(ctx, rand, ['#2b2622', '#3c3631', '#4b443d'], false)), roughness: 0.94 },
    trimColor: '#413a34',
  },
}

function canvasChannel(): Canvas | null {
  const canvas = document.createElement('canvas')
  canvas.width = TILE
  canvas.height = TILE
  return canvas.getContext('2d', { alpha: false })
}

const QUATERNIUS_SURFACE: Partial<Record<MaterialCategory, { key: QuaterniusSurfaceKey; color?: string; repeatMeters?: [number, number] }>> = {
  'wood-floor': { key: 'wood-light', color: '#f2e8da' },
  'stone-floor': { key: 'uneven-stone', color: '#ede7dc' },
  'path-cobble': { key: 'cobble', color: '#f2ece2' },
  'bridge-timber': { key: 'wood-light', color: '#e6d3ba', repeatMeters: [2.4, 2.0] },
  'ground-grass': { key: 'grass', color: '#ffffff' },
  'ground-moss': { key: 'grass', color: '#dbe4cf' },
  'ground-gravel': { key: 'gravel', color: '#f5efe6' },
  'path-gravel': { key: 'gravel', color: '#f5efe6' },
  'dirt-floor': { key: 'gravel', color: '#e6d8c4' },
}

const QUATERNIUS_ROOF: Partial<Record<RoofMaterialKind, { key: QuaterniusSurfaceKey; color: string }>> = {
  terracotta: { key: 'round-tiles', color: '#ffffff' },
  slate: { key: 'round-tiles-neutral', color: '#7f95ab' },
  stone: { key: 'round-tiles-neutral', color: '#9e978c' },
  'wood-shingle': { key: 'wood-dark', color: '#e2ceb6' },
}

const QUATERNIUS_WALL: Record<WallStyleKind, QuaterniusSurfaceKey> = {
  'plaster-timber': 'plaster',
  'tavern-masonry': 'brick',
  'ruins-stone': 'uneven-stone',
  'timber-cabin': 'wood-dark',
  'dungeon-stone': 'uneven-stone',
  'cavern-rock': 'uneven-stone',
}

export function createFantasyTextures(quaternius?: QuaterniusSurfaceStore) {
  const cache = new Map<MaterialSpec, MaterialTriple<Three.Texture>>()

  function get(three: typeof Three, key: string, spec: MaterialSpec): MaterialTriple<Three.Texture> {
    const cached = cache.get(spec)
    if (cached) return cached

    const { paint, ...fallback } = spec
    if (typeof document === 'undefined') return fallback
    const channels = [canvasChannel(), canvasChannel(), canvasChannel()] as const
    const [color, height, roughness] = channels
    if (!color || !height || !roughness) return fallback
    paint([color, height, roughness], randomFor(key))

    function texture(ctx: Canvas, channel: string, colorSpace: Three.ColorSpace): Three.CanvasTexture {
      const result = new three.CanvasTexture(ctx.canvas)
      if (colorSpace === three.NoColorSpace) result.userData.staticSurface = true
      result.name = `fantasy-medieval/${key}/${channel}`
      result.colorSpace = colorSpace
      result.wrapS = result.wrapT = three.RepeatWrapping
      result.anisotropy = 4
      return result
    }

    const material = {
      ...fallback,
      color: '#ffffff',
      map: texture(color, 'color', three.SRGBColorSpace),
      bumpMap: texture(height, 'height', three.NoColorSpace),
      roughnessMap: texture(roughness, 'roughness', three.NoColorSpace),
    }
    cache.set(spec, material)
    return material
  }

  return {
    getSurfaceMaterial: (three: typeof Three, category: MaterialCategory) => {
      const q = quaternius?.isActive() ? QUATERNIUS_SURFACE[category] : undefined
      return q ? quaternius!.get(three, q.key, { color: q.color, repeatMeters: q.repeatMeters }) : get(three, category, surfaces[category])
    },
    getRoofMaterial: (three: typeof Three, material: RoofMaterialKind) => {
      const q = quaternius?.isActive() ? QUATERNIUS_ROOF[material] : undefined
      return q ? quaternius!.get(three, q.key, { color: q.color }) : get(three, `roof-${material}`, roofs[material])
    },
    getWallMaterials: (three: typeof Three, style: WallStyleKind) => {
      const wall = wallStyles[style]
      if (quaternius?.isActive() && style !== 'dungeon-stone' && style !== 'cavern-rock') {
        const key = QUATERNIUS_WALL[style]
        return {
          exterior: quaternius.get(three, key, { color: '#f5efe6' }),
          interior: quaternius.get(three, 'plaster', { color: '#f5ede0' }),
          cap: quaternius.get(three, wall.cap === timberCap ? 'wood-dark' : 'brick', { color: '#e8dfd2' }),
          trimColor: '#5c3d28',
        }
      }
      return {
        exterior: get(three, `${style}-exterior`, wall.exterior),
        interior: get(three, `${style}-interior`, wall.interior),
        cap: get(three, wall.cap === timberCap ? 'timber-wall-cap' : `${style}-cap`, wall.cap),
        trimColor: wall.trimColor,
      }
    },
    disposeAll() {
      for (const material of cache.values()) {
        material.map?.dispose()
        material.bumpMap?.dispose()
        material.roughnessMap?.dispose()
      }
      cache.clear()
    },
  }
}
