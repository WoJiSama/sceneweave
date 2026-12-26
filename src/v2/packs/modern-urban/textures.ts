import type * as THREE from 'three'
import type { MaterialCategory, MaterialTriple, RoofMaterialKind, WallStyleKind } from '@sceneweave/core'

const size = 256

type Finish = readonly [color: string, relief: number, roughness: number]
type Rect = readonly [x: number, y: number, width: number, height: number]
type Point = readonly [x: number, y: number]
type Random = () => number
type CanvasChannels = readonly [CanvasRenderingContext2D, CanvasRenderingContext2D, CanvasRenderingContext2D]
type TextureChannels = Required<Pick<MaterialTriple<THREE.Texture>, 'map' | 'bumpMap' | 'roughnessMap'>>

interface Recipe {
  seed: number
  material: MaterialTriple<never> & { repeatMeters: [number, number] }
  paint: (tile: Tile, rand: Random) => void
}

function gray(value: number): string {
  return `rgb(${value}, ${value}, ${value})`
}

class Tile {
  constructor(private readonly channels: CanvasChannels) {}

  private draw([color, relief, roughness]: Finish, paint: (context: CanvasRenderingContext2D) => void): void {
    const colors = [color, gray(relief), gray(roughness)]
    this.channels.forEach((context, channel) => {
      context.fillStyle = context.strokeStyle = colors[channel]
      paint(context)
    })
  }

  fill(finish: Finish): void {
    this.rect(0, 0, size, size, finish)
  }

  rect(x: number, y: number, width: number, height: number, finish: Finish): void {
    this.draw(finish, context => context.fillRect(x, y, width, height))
  }

  dot(x: number, y: number, rx: number, ry: number, finish: Finish): void {
    this.draw(finish, context => {
      context.beginPath()
      context.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
      context.fill()
    })
  }

  stroke([first, ...rest]: readonly Point[], width: number, finish: Finish): void {
    this.draw(finish, context => {
      context.beginPath()
      context.moveTo(...first)
      for (const point of rest) context.lineTo(...point)
      context.lineWidth = width
      context.stroke()
    })
  }
}

function seededRandom(seed: number): Random {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function flecks(
  tile: Tile, rand: Random, count: number, palette: readonly Finish[],
  [left, top, width, height]: Rect = [0, 0, size, size], [length, thickness]: Point = [2.4, 1.5],
): void {
  for (let i = 0; i < count; i++) {
    const x = rand() * width
    const y = rand() * height
    const w = Math.min(width - x, (0.3 + rand()) * length)
    const h = Math.min(height - y, (0.3 + rand()) * thickness)
    tile.rect(left + x, top + y, w, h, palette[Math.floor(rand() * palette.length)])
  }
}

const oak: Recipe = {
  seed: 1177,
  material: { color: '#c9af88', roughness: 0.56, metalness: 0, bumpScale: 0.013, repeatMeters: [3.6, 1.44] },
  paint(tile, rand) {
    const boards = ['#cdb38c', '#dac29d', '#c3a77f', '#d4b890', '#ceb99a', '#e2c9a2']
    const grain: Finish[] = [['#70483020', 122, 218], ['#fff0cb28', 135, 205], ['#ad795f26', 126, 227]]
    tile.fill(['#8d755a', 102, 238])
    for (let row = 0; row < 8; row++) {
      const y = row * 32
      const offset = row % 3 * 41
      for (let board = 0; board < 3; board++) {
        const x = board * 128 - offset
        const color = boards[(row * 2 + board % 2) % boards.length]
        tile.rect(x + 1, y + 1, 127, 31, [color, 129, 220])
        tile.rect(x + 2, y + 1, 125, 1, ['#fff4dc30', 134, 210])
        flecks(tile, rand, 66, grain, [x + 3, y + 3, 123, 27], [30, 0.85])
      }
    }
  },
}

const ceramic: Recipe = {
  seed: 2413,
  material: { color: '#dad9d4', roughness: 0.31, metalness: 0.03, bumpScale: 0.009, repeatMeters: [2.4, 2.4] },
  paint(tile, rand) {
    const shades = ['#e0ded7', '#d7d8d5', '#e4e2dc', '#d9d7d0']
    tile.fill(['#969a97', 91, 244])
    for (let y = 0; y < size; y += 64) {
      for (let x = 0; x < size; x += 64) {
        tile.rect(x + 1, y + 1, 63, 63, [shades[Math.floor(rand() * shades.length)], 133, 221])
        tile.rect(x + 2, y + 2, 61, 1, ['#fbfaf1', 139, 207])
        tile.stroke([[x + 3, y + 48], [x + 18, y + 37], [x + 34, y + 31], [x + 56, y + 12]], 0.6,
          ['#9da9a518', 131, 229])
        flecks(tile, rand, 22, [['#f4f4ed45', 135, 217], ['#797e7a13', 130, 226]], [x + 4, y + 4, 56, 56])
      }
    }
  },
}

function concrete(
  seed: number, color: string, repeatMeters: [number, number], grid: Point, staggered = false,
): Recipe {
  return {
    seed,
    material: { color, roughness: 0.87, metalness: 0, bumpScale: 0.025, repeatMeters },
    paint(tile, rand) {
      const [columns, rows] = grid
      const width = size / columns
      const height = size / rows
      const pores: Finish[] = [['#343b3b24', 117, 248], ['#f1eee739', 141, 230], ['#88807828', 126, 242]]
      tile.fill(['#676b69', 83, 252])
      for (let row = 0; row < rows; row++) {
        const y = row * height
        const offset = staggered && row % 2 ? width / 2 : 0
        for (let column = 0; column < columns + Number(offset !== 0); column++) {
          const x = column * width - offset
          tile.rect(x + 1, y + 1, width - 2, height - 2, [color, 131, 237])
          tile.rect(x + 2, y + 2, width - 4, 1.3, ['#ffffff36', 141, 225])
          tile.rect(x + width - 3, y + 3, 2, height - 5, ['#31353b38', 119, 248])
          const grain = staggered ? 3 : 10
          flecks(tile, rand, 58, pores, [x + 4, y + 4, width - 8, height - 8], [grain, 0.95])
        }
      }
    },
  }
}

function asphalt(seed: number, crossing: boolean): Recipe {
  return {
    seed,
    material: { color: '#383d40', roughness: 0.76, metalness: 0, bumpScale: 0.022, repeatMeters: [crossing ? 10.4 : 7.5, 5.2] },
    paint(tile, rand) {
      tile.fill(['#383d40', 128, 236])
      const aggregate: Finish[] = [['#1f262b', 112, 245], ['#5c6061', 148, 229], ['#444a4c', 137, 240]]
      flecks(tile, rand, 1470, aggregate)
      const paint: Finish = ['#d8d8c9', 138, 213]
      if (crossing) {
        for (let y = 15; y < 240; y += 28) {
          tile.rect(82, y, 84, 17, paint)
          flecks(tile, rand, 22, [['#383d4045', 129, 232]], [83, y + 1, 82, 15])
        }
      } else {
        tile.rect(35, 126, 101, 4, ['#c6b468', 138, 211])
        for (const y of [9, 244]) tile.rect(0, y, size, 3, ['#acb2ac', 134, 216])
      }
    },
  }
}

const overpass: Recipe = {
  seed: 2978,
  material: { color: '#929999', roughness: 0.78, metalness: 0.16, bumpScale: 0.022, repeatMeters: [3.2, 1.7] },
  paint(tile, rand) {
    tile.fill(['#969e9c', 124, 234])
    flecks(tile, rand, 580, [['#2b333b22', 120, 242], ['#d3d8d33c', 138, 220]], undefined, [9, 0.8])
    for (const x of [0, 128]) {
      tile.rect(x, 0, 8, size, ['#4d565b', 116, 209])
      tile.rect(x + 2, 0, 2, size, ['#b1b7b7', 146, 185])
      for (let y = 8; y < size; y += 16) tile.dot(x + 5, y, 1.3, 1.3, ['#2b333a', 105, 224])
    }
    for (const y of [8, 244]) tile.rect(0, y, size, 3, ['#737c7e', 130, 223])
  },
}

const canal: Recipe = {
  seed: 4941,
  material: {
    color: '#46727b', roughness: 0.23, metalness: 0.07, bumpScale: 0.013, repeatMeters: [2.6, 2.1], transparent: true, opacity: 0.81,
  },
  paint(tile, rand) {
    tile.fill(['#46727b', 126, 222])
    for (let y = 12; y < size; y += 15) {
      const phase = rand() * Math.PI * 2
      const amplitude = 1.2 + rand() * 3.5
      const points: Point[] = Array.from({ length: 21 }, (_, i) => {
        const x = (i - 2) * 16
        return [x, y + Math.sin(x / size * 4 * Math.PI + phase) * amplitude]
      })
      tile.stroke(points, 3.1, ['#2e596d48', 116, 234])
      tile.stroke(points.map(([x, v]) => [x, v + 2.3]), 1.15, ['#9bcccf52', 142, 189])
    }
  },
}

function turf(seed: number, color: string, mown: boolean): Recipe {
  return {
    seed,
    material: { color, roughness: 0.93, metalness: 0, bumpScale: 0.021, repeatMeters: [2.8, 2.8] },
    paint(tile, rand) {
      tile.fill([color, 126, 243])
      if (mown) {
        for (const x of [32, 160]) tile.rect(x, 0, 64, size, ['#91a65032', 129, 231])
      }
      const blades: Finish[] = [['#1d3a2682', 116, 248], ['#91a55f75', 150, 223], ['#526a3a', 133, 235]]
      flecks(tile, rand, 1550, blades, undefined, [1.1, mown ? 3.7 : 2.1])
    },
  }
}

function soil(seed: number, color: string, mulch: boolean): Recipe {
  return {
    seed,
    material: { color, roughness: 0.96, metalness: 0, bumpScale: mulch ? 0.039 : 0.023, repeatMeters: [1.9, 1.9] },
    paint(tile, rand) {
      tile.fill([color, 123, 236])
      flecks(tile, rand, 1220, [['#362b248a', 103, 247], ['#baa4875a', 145, 239], ['#6f574474', 135, 232]])
      if (mulch) flecks(tile, rand, 240, [['#956743', 150, 224], ['#493629', 108, 249]], undefined, [7, 2.4])
    },
  }
}

const surfaces: Record<MaterialCategory, Recipe> = {
  'wood-floor': oak,
  'stone-floor': ceramic,
  'basalt-floor': concrete(3902, '#8e9290', [2.8, 2.8], [2, 2]),
  'dirt-floor': soil(1131, '#87745d', false),
  'ground-grass': turf(5328, '#5f783e', true),
  'ground-moss': turf(5519, '#4d6341', false),
  'ground-loam': soil(8734, '#584737', true),
  'ground-gravel': concrete(5665, '#a8a5a0', [1.6, 1.28], [4, 4], true),
  'ground-rock': concrete(6972, '#a5aaa9', [3.6, 2.4], [2, 2]),
  'water-stream': canal,
  'path-gravel': asphalt(7764, false),
  'path-cobble': asphalt(7781, true),
  'bridge-timber': overpass,
}

const corrugatedMetal: Recipe = {
  seed: 9231,
  material: { color: '#626e74', roughness: 0.55, metalness: 0.59, bumpScale: 0.031, repeatMeters: [1.8, 2.4] },
  paint(tile, rand) {
    tile.fill(['#626e74', 126, 221])
    for (let x = 0; x < size; x += 32) {
      tile.rect(x, 0, 20, size, ['#536067', 111, 233])
      tile.rect(x + 2, 0, 14, size, ['#69777f', 149, 216])
      tile.rect(x + 4, 0, 8, size, ['#85939a', 174, 192])
      tile.rect(x + 13, 0, 3, size, ['#465159', 133, 225])
    }
    flecks(tile, rand, 530, [['#dae2e618', 131, 217], ['#30363b16', 122, 225]], undefined, [1.1, 11])
  },
}

function shingle(seed: number, palette: readonly string[]): Recipe {
  return {
    seed,
    material: { color: palette[1], roughness: 0.90, metalness: 0, bumpScale: 0.028, repeatMeters: [1.36, 1.2] },
    paint(tile, rand) {
      tile.fill(['#24282b', 98, 251])
      for (let row = 0; row < 8; row++) {
        const y = row * 32
        const colors = Array.from({ length: 4 }, () => palette[Math.floor(rand() * palette.length)])
        for (let col = 0; col < 5; col++) {
          const x = col * 64 - (row % 2) * 32
          tile.rect(x + 1, y + 1, 63, 30, [colors[col % 4], 134, 236])
          tile.rect(x + 2, y + 29, 61, 2, ['#181c2055', 149, 249])
          flecks(tile, rand, 32, [['#eaeee42c', 144, 219], ['#17182149', 120, 240]], [x + 2, y + 3, 60, 25])
        }
      }
    },
  }
}

const ballast: Recipe = {
  seed: 5162,
  material: { color: '#77766f', roughness: 0.94, metalness: 0, bumpScale: 0.041, repeatMeters: [1.65, 1.65] },
  paint(tile, rand) {
    tile.fill(['#555756', 109, 248])
    const gravel: Finish[] = [['#a09e93', 155, 236], ['#7a7e78', 140, 249], ['#666660', 129, 241], ['#b5ada1', 161, 233]]
    flecks(tile, rand, 2050, gravel, undefined, [4.3, 3.5])
  },
}

const membrane: Recipe = {
  seed: 6711,
  material: { color: '#4b5052', roughness: 0.83, metalness: 0.03, bumpScale: 0.018, repeatMeters: [3.2, 2.4] },
  paint(tile, rand) {
    tile.fill(['#4b5052', 126, 231])
    for (let y = 0; y < size; y += 64) {
      tile.rect(0, y, size, 4, ['#363b3f', 145, 218])
      tile.rect(0, y + 4, size, 1, ['#666d70', 139, 212])
      const x = y % 128 === 0 ? 63 : 193
      tile.rect(x, y + 5, 3, 59, ['#393e42', 140, 228])
    }
    flecks(tile, rand, 1000, [['#dfe2e414', 132, 236], ['#1d1e1e2e', 121, 237]])
  },
}

const roofs: Record<RoofMaterialKind, Recipe> = {
  terracotta: corrugatedMetal,
  slate: shingle(4191, ['#343d45', '#414a51', '#4b545b']),
  'wood-shingle': shingle(4579, ['#46413e', '#504c46', '#574f48']),
  thatch: ballast,
  stone: membrane,
}

function drywall(seed: number, color: string, exterior: boolean): Recipe {
  return {
    seed,
    material: { color, roughness: 0.84, metalness: 0, bumpScale: 0.012, repeatMeters: [2.4, 2.7] },
    paint(tile, rand) {
      tile.fill([color, 129, 236])
      flecks(tile, rand, 360, [['#92928b17', 125, 240], ['#ffffff30', 132, 226]])
      if (exterior) {
        for (const x of [0, 128]) {
          tile.rect(x, 0, 2, size, ['#9ea5a4', 101, 246])
          tile.rect(x + 2, 0, 1, size, ['#e5e9e5', 138, 233])
        }
        tile.rect(0, 128, size, 2, ['#a3aaa8', 105, 245])
      } else {
        tile.rect(0, 247, size, 9, ['#acaeab', 145, 219])
        tile.rect(0, 247, size, 1, ['#e7e8e1', 151, 205])
      }
    },
  }
}

const curtainWall: Recipe = {
  seed: 5532,
  material: { color: '#8b9ea6', roughness: 0.38, metalness: 0.24, bumpScale: 0.022, repeatMeters: [2.7, 2.85] },
  paint(tile) {
    tile.fill(['#70868f', 121, 196])
    for (const x of [0, 128]) {
      tile.rect(x + 5, 7, 122, 168, ['#879fa9', 129, 186])
      tile.rect(x + 5, 8, 122, 25, ['#9dafb830', 130, 176])
      tile.rect(x + 5, 184, 122, 67, ['#65757d', 125, 221])
      tile.rect(x, 0, 5, size, ['#40494f', 161, 227])
      tile.rect(x + 3, 0, 1, size, ['#a0aab0', 172, 189])
    }
    for (const y of [2, 175, 251]) tile.rect(0, y, size, 4, ['#535e66', 147, 223])
  },
}

function boardForm(seed: number, color: string): Recipe {
  return {
    seed,
    material: { color, roughness: 0.89, metalness: 0, bumpScale: 0.026, repeatMeters: [2.4, 2.7] },
    paint(tile, rand) {
      tile.fill([color, 128, 241])
      for (let y = 0; y < size; y += 64) {
        tile.rect(0, y, size, 2, ['#6f7473', 103, 250])
        tile.rect(0, y + 2, size, 1, ['#dedfd73d', 143, 235])
        for (const x of [30, 226]) {
          tile.dot(x, y + 32, 2.25, 2.25, ['#606561', 98, 250])
          tile.dot(x, y + 31.6, 1.15, 1.15, ['#858882', 110, 246])
        }
      }
      tile.rect(0, 0, 2, size, ['#777a75', 110, 247])
      flecks(tile, rand, 790, [['#333c3c25', 116, 246], ['#f8f5e54b', 141, 230]], undefined, [7, 0.8])
    },
  }
}

function slats(seed: number, palette: readonly string[]): Recipe {
  return {
    seed,
    material: { color: palette[1], roughness: 0.69, metalness: 0, bumpScale: 0.034, repeatMeters: [1.12, 2.65] },
    paint(tile, rand) {
      tile.fill(['#342d28', 82, 252])
      for (let x = 0; x < size; x += 16) {
        const color = palette[Math.floor(rand() * palette.length)]
        tile.rect(x + 2, 0, 12, size, [color, 142, 224])
        tile.rect(x + 3, 0, 1, size, ['#f3d4aa4a', 156, 214])
        tile.rect(x + 13, 0, 1, size, ['#4f302267', 127, 240])
        flecks(tile, rand, 30, [['#412c234b', 127, 239], ['#e5c29655', 145, 218]], [x + 4, 0, 9, size], [0.8, 25])
      }
    },
  }
}

const coping: Recipe = {
  seed: 3197,
  material: { color: '#535d62', roughness: 0.56, metalness: 0.51, bumpScale: 0.016, repeatMeters: [2.0, 0.5] },
  paint(tile, rand) {
    tile.fill(['#535d62', 129, 228])
    for (const y of [10, 244]) tile.rect(0, y, size, 2, ['#848d91', 148, 191])
    for (const x of [0, 128]) tile.rect(x, 0, 2, size, ['#39444a', 100, 246])
    flecks(tile, rand, 340, [['#d9e4e922', 133, 207], ['#1e272f21', 126, 232]], undefined, [11, 0.7])
  },
}

const dungeonStoneCap: Recipe = {
  seed: 8911,
  material: { color: '#383b41', roughness: 0.92, metalness: 0, bumpScale: 0.028, repeatMeters: [1.9, 0.7] },
  paint(tile, rand) {
    tile.fill(['#32353b', 112, 244])
    for (let x = 0; x < size; x += 64) {
      tile.rect(x + 2, 2, 60, size - 4, ['#45484e', 146, 236])
      tile.rect(x, 0, 2, size, ['#1f2125', 74, 250])
    }
    flecks(tile, rand, 680, [['#26292e', 98, 248], ['#5d6169', 162, 224], ['#44523a44', 124, 246]], undefined, [3.2, 2.1])
  },
}

const cavernCap: Recipe = {
  seed: 8977,
  material: { color: '#453e38', roughness: 0.94, metalness: 0, bumpScale: 0.036, repeatMeters: [2.4, 1.2] },
  paint(tile, rand) {
    tile.fill(['#453e38', 128, 246])
    flecks(tile, rand, 900, [['#2a2521', 88, 252], ['#5e544b', 164, 228], ['#3f493640', 118, 248]], undefined, [6.5, 2.8])
  },
}

function dungeonAshlarWall(seed: number, tones: readonly string[]): Recipe {
  return {
    seed,
    material: { color: tones[0], roughness: 0.91, metalness: 0, bumpScale: 0.032, repeatMeters: [2.6, 2.5] },
    paint(tile, rand) {
      tile.fill(['#1f2125', 66, 252])
      const cols = 4, rows = 5
      const w = size / cols, h = size / rows
      for (let row = 0; row < rows; row++) {
        const y = row * h
        const shift = (row % 2) * (w * 0.5)
        for (let col = -1; col <= cols; col++) {
          const x = col * w - shift
          const color = tones[Math.floor(rand() * tones.length)]
          tile.rect(x + 2, y + 2, w - 4, h - 4, [color, 146, 234])
          tile.rect(x + 3, y + 2, w - 6, 2, ['#696d7540', 176, 218])
          tile.rect(x + 3, y + h - 4, w - 6, 2, ['#1e202460', 96, 246])
          flecks(tile, rand, 36, [['#2b2d32', 114, 246], ['#686c7344', 170, 220]], [x + 4, y + 4, w - 8, h - 8], [5.5, 1.4])
        }
      }
      // Damp moss along the bottom edge.
      flecks(tile, rand, 220, [['#3e4d3588', 138, 248], ['#51604166', 148, 244]], [0, size - 68, size, 68], [5.0, 3.2])
    },
  }
}

function cavernBedrockWall(seed: number, base: string, light: string, dark: string): Recipe {
  return {
    seed,
    material: { color: base, roughness: 0.94, metalness: 0, bumpScale: 0.042, repeatMeters: [2.9, 2.6] },
    paint(tile, rand) {
      tile.fill([base, 128, 244])
      for (let row = 0; row < 7; row++) {
        const y0 = row * (size / 7) + 18
        const phase = rand() * Math.PI * 2
        const pts: Point[] = Array.from({ length: 17 }, (_, i) => [
          (i / 16) * size, y0 + Math.sin(i * 0.8 + phase) * 9 + Math.cos(i * 1.7 - phase) * 4,
        ])
        tile.stroke(pts, 4.5, [dark, 72, 250])
        tile.stroke(pts.map(([x, y]) => [x, y - 3]), 2.2, [light, 184, 224])
      }
      for (let i = 0; i < 28; i++) {
        const x = rand() * size, y = rand() * size
        const dx = (rand() - 0.5) * 44, dy = 18 + rand() * 44
        tile.stroke([[x, y], [x + dx * 0.45 + (rand() - 0.5) * 10, y + dy * 0.5], [x + dx, y + dy]], 2.2, [dark, 64, 252])
      }
      flecks(tile, rand, 1350, [[dark, 96, 250], [light, 168, 228], ['#3f4d3544', 132, 246]], undefined, [4.2, 2.2])
    },
  }
}

const walls: Record<WallStyleKind, { exterior: Recipe; interior: Recipe; cap?: Recipe; trimColor: string }> = {
  'tavern-masonry': { exterior: curtainWall, interior: drywall(7128, '#d7dcdd', false), trimColor: '#4b555c' },
  'plaster-timber': { exterior: drywall(7117, '#d8dfdc', true), interior: drywall(7153, '#e6e2d9', false), trimColor: '#6b7372' },
  'ruins-stone': { exterior: boardForm(8824, '#939b99'), interior: boardForm(8852, '#b2b1aa'), trimColor: '#636a68' },
  'timber-cabin': {
    exterior: slats(6231, ['#74675a', '#817263', '#6a6055']),
    interior: slats(9271, ['#ae8058', '#bd956b', '#c5a079']),
    trimColor: '#463e37',
  },
  'dungeon-stone': {
    exterior: dungeonAshlarWall(8901, ['#4b4e54', '#3b3d42', '#52565c', '#42454b']),
    interior: dungeonAshlarWall(8902, ['#3b3d42', '#35383e', '#484b51', '#3f4248']),
    cap: dungeonStoneCap,
    trimColor: '#363940',
  },
  'cavern-rock': {
    exterior: cavernBedrockWall(8951, '#574e45', '#6e6257', '#2a2521'),
    interior: cavernBedrockWall(8952, '#47413c', '#5d534a', '#24201c'),
    cap: cavernCap,
    trimColor: '#413a34',
  },
}

function createContext(): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  return canvas.getContext('2d')
}

export function createModernUrbanTextures() {
  const cache = new Map<Recipe, TextureChannels>()
  const footway = concrete(7781, '#a2a6a5', [2, 2], [8, 8], true)
  // The existing road textures carry markings along the length of a single
  // segment. A tiled junction needs aggregate without a repeating crossing.
  const street: Recipe = {
    seed: 7764, material: { color: '#666d75', roughness: .88, metalness: 0, bumpScale: .012, repeatMeters: [2, 2] },
    paint(tile, rand) {
      tile.fill(['#666d75', 128, 236])
      flecks(tile, rand, 2200, [['#454d57a0', 110, 243], ['#8388919a', 142, 225]], undefined, [2, 1.6])
    },
  }

  function getMaterial(three: typeof THREE, recipe: Recipe): MaterialTriple<THREE.Texture> {
    const material: MaterialTriple<THREE.Texture> = { ...recipe.material, repeatMeters: [...recipe.material.repeatMeters] }
    let channels = cache.get(recipe)
    if (!channels) {
      if (typeof document === 'undefined') return material
      const color = createContext()
      const relief = createContext()
      const roughness = createContext()
      if (!color || !relief || !roughness) return material
      recipe.paint(new Tile([color, relief, roughness]), seededRandom(recipe.seed))
      const texture = (context: CanvasRenderingContext2D, colorSpace: THREE.ColorSpace) => {
        const result = new three.CanvasTexture(context.canvas)
        result.colorSpace = colorSpace
        result.wrapS = result.wrapT = three.RepeatWrapping
        return result
      }
      channels = {
        map: texture(color, three.SRGBColorSpace),
        bumpMap: texture(relief, three.NoColorSpace),
        roughnessMap: texture(roughness, three.NoColorSpace),
      }
      cache.set(recipe, channels)
    }
    return { ...material, ...channels, color: '#ffffff' }
  }

  return {
    getSurfaceMaterial: (three: typeof THREE, category: MaterialCategory) => getMaterial(three, surfaces[category]),
    getStreetMaterial: (three: typeof THREE, category: 'path-gravel' | 'path-cobble') =>
      getMaterial(three, category === 'path-gravel' ? street : footway),
    getRoofMaterial: (three: typeof THREE, material: RoofMaterialKind) => getMaterial(three, roofs[material]),
    getWallMaterials(three: typeof THREE, style: WallStyleKind) {
      const { exterior, interior, cap = coping, trimColor } = walls[style]
      return { exterior: getMaterial(three, exterior), interior: getMaterial(three, interior), cap: getMaterial(three, cap), trimColor }
    },
    disposeAll() {
      for (const { map, bumpMap, roughnessMap } of cache.values()) {
        map.dispose()
        bumpMap.dispose()
        roughnessMap.dispose()
      }
      cache.clear()
    },
  }
}
