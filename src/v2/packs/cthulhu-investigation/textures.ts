import type * as THREE from 'three'
import type { MaterialCategory, MaterialTriple, RoofMaterialKind, WallStyleKind } from '@sceneweave/core'

const size = 256

type Point = readonly [x: number, y: number]
type Finish = readonly [color: string, relief: number, roughness: number, opacity?: number]
type Random = () => number
type Painter = (tile: Tile, rand: Random) => void
type Maps = Required<Pick<MaterialTriple<THREE.Texture>, 'map' | 'bumpMap' | 'roughnessMap'>>

interface Recipe {
  seed: number
  material: MaterialTriple<never>
  paint: Painter
}

class Tile {
  constructor(private readonly contexts: readonly CanvasRenderingContext2D[]) {}

  private paint([color, relief, roughness, opacity = 1]: Finish, draw: (context: CanvasRenderingContext2D) => void): void {
    const shades = [color, `rgb(${relief}, ${relief}, ${relief})`, `rgb(${roughness}, ${roughness}, ${roughness})`]
    this.contexts.forEach((context, i) => {
      context.fillStyle = context.strokeStyle = shades[i]
      context.globalAlpha = opacity
      draw(context)
    })
  }

  rect(x: number, y: number, w: number, h: number, finish: Finish): void {
    this.paint(finish, context => context.fillRect(x, y, w, h))
  }

  ellipse(x: number, y: number, rx: number, ry: number, finish: Finish, angle = 0): void {
    this.paint(finish, context => {
      context.beginPath()
      context.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2)
      context.fill()
    })
  }

  polygon([first, ...rest]: readonly Point[], finish: Finish): void {
    this.paint(finish, context => {
      context.beginPath()
      context.moveTo(...first)
      for (const point of rest) context.lineTo(...point)
      context.closePath()
      context.fill()
    })
  }

  line([first, ...rest]: readonly Point[], width: number, finish: Finish): void {
    this.paint(finish, context => {
      context.beginPath()
      context.moveTo(...first)
      for (const point of rest) context.lineTo(...point)
      context.lineWidth = width
      context.stroke()
    })
  }
}

function randomFrom(seed: number): Random {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function pick<T>(items: readonly T[], rand: Random): T {
  return items[Math.floor(rand() * items.length)]
}

function wrap(value: number, extent: number): number[] {
  if (value - extent < 0) return [value, value + size]
  if (value + extent > size) return [value, value - size]
  return [value]
}

function scatter(tile: Tile, rand: Random, finishes: readonly Finish[], count: number, radius: number, squash: number): void {
  for (let i = 0; i < count; i++) {
    const x = rand() * size
    const y = rand() * size
    const r = radius * (0.22 + rand() * 0.78)
    const angle = rand() * Math.PI
    const finish = pick(finishes, rand)
    for (const u of wrap(x, r)) {
      for (const v of wrap(y, r)) tile.ellipse(u, v, r, r * squash, finish, angle)
    }
  }
}

function speckle(tile: Tile, rand: Random, count = 750): void {
  scatter(tile, rand, [['#ead6b1', 151, 195, 0.18], ['#1e221e', 90, 183, 0.26]], count, 1.8, 0.72)
}

function recipe(
  seed: number, color: string, roughness: number, bumpScale: number, repeatMeters: [number, number],
  paint: Painter, metalness = 0,
): Recipe {
  return { seed, material: { color, roughness, metalness, bumpScale, repeatMeters }, paint }
}

function boardGrain(tile: Tile, rand: Random, x: number, y: number, w: number, h: number): void {
  for (let i = 0; i < Math.ceil(h * 0.68); i++) {
    const start = rand() * w * 0.76
    const u = x + start
    const v = y + 2 + rand() * (h - 4)
    const length = Math.min(w - start, 9 + rand() * w * 0.51)
    const bend = rand() * 2 - 1
    const finish: Finish = i % 3 === 0 ? ['#b38c60', 149, 109, 0.33] : ['#241914', 110, 144, 0.42]
    tile.line([[u, v], [u + length * 0.29, v + bend], [u + length * 0.56, v - bend], [u + length, v]], 0.55 + rand(), finish)
  }
}

function walnutFloor(tile: Tile, rand: Random): void {
  const planks = ['#63432f', '#523728', '#735039', '#5d3b2a', '#684732']
  for (let row = 0; row < 8; row++) {
    const y = row * 32
    tile.rect(0, y, size, 32, [pick(planks, rand), 139, 112])
    tile.rect(0, y, size, 1.8, ['#34251d', 77, 171])
    tile.rect(0, y + 2, size, 1.4, ['#967354', 156, 106])
    for (const x of [row % 2 ? 65 : 1, row % 2 ? 193 : 129]) {
      tile.rect(x, y + 2, 1.4, 30, ['#402b21', 88, 161])
    }
    boardGrain(tile, rand, 0, y, size, 32)
    const knotX = 16 + rand() * 224
    tile.ellipse(knotX, y + 16, 11, 3, ['#35231b', 116, 142, 0.52], 0.07)
    tile.ellipse(knotX + 1, y + 16, 5, 1.4, ['#9d7252', 131, 122, 0.50], 0.07)
  }

  tile.rect(0, 93, size, 70, ['#52332e', 160, 235])
  tile.rect(0, 101, size, 54, ['#79483e', 170, 223])
  for (const y of [96, 101, 154, 159]) tile.rect(0, y, size, 1.5, ['#bca27b', 181, 222])
  for (let x = 16; x < size; x += 32) {
    tile.polygon([[x - 13, 128], [x, 108], [x + 13, 128], [x, 148]], ['#b08763', 177, 232])
    tile.polygon([[x - 8, 128], [x, 116], [x + 8, 128], [x, 140]], ['#5b5b4e', 166, 219])
    tile.ellipse(x, 128, 2.5, 5.5, ['#c0a881', 182, 227])
  }
  for (let i = 0; i < 680; i++) {
    tile.rect(rand() * size, 94 + rand() * 67, 0.8, 1 + rand() * 2, ['#d8bf8f', 187, 237, 0.28])
  }
  speckle(tile, rand, 520)
}

function marble(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#655f53', 79, 178])
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const x = col * 64
      const y = row * 64
      const light = (row + col) % 2 === 0
      const color = light ? pick(['#c5b69d', '#bbb19c', '#c9bca6'], rand) : pick(['#434848', '#4b514e', '#565957'], rand)
      tile.rect(x + 1, y + 1, 62, 62, [color, 142, light ? 101 : 124])
      tile.rect(x + 1, y + 1, 62, 1.4, [light ? '#dfcfb1' : '#777d74', 168, 104])
      for (let vein = 0; vein < 4; vein++) {
        const u = x + 2 + rand() * 23
        const v = y + 2 + rand() * 26
        const finish: Finish = [light ? '#65594f' : '#a0a395', 132, 146, 0.28]
        tile.line([[u, v + 29], [u + 8, v + 21], [u + 16, v + 19], [u + 24, v + 5], [u + 32, v]], 0.6 + rand() * 1.55, finish)
      }
    }
  }
  speckle(tile, rand)
}

function masonry(
  tile: Tile, rand: Random, w: number, h: number, grout: string, stones: readonly string[], roughness: number,
): void {
  tile.rect(0, 0, size, size, [grout, 70, 224])
  for (let row = 0; row < size / h; row++) {
    const y = row * h
    for (let col = 0; col < size / w; col++) {
      const origin = col * w + (row % 2) * w / 2
      const nick = 2 + rand() * 6
      const finish: Finish = [pick(stones, rand), 139 + Math.floor(rand() * 17), roughness + Math.floor(rand() * 16)]
      for (const center of wrap(origin + w / 2, w / 2)) {
        const x = center - w / 2
        tile.polygon([
          [x + nick, y + 3], [x + w - 7, y + 2], [x + w - 2, y + 7],
          [x + w - 4, y + h - 5], [x + w - 10, y + h - 2], [x + 6, y + h - 3], [x + 2, y + nick],
        ], finish)
        tile.line([[x + nick + 2, y + 6], [x + w * 0.54, y + 5], [x + w - 8, y + 5]], 1.7, ['#bdb9aa', 176, 111, 0.32])
        tile.line([[x + 8, y + h - 5], [x + w * 0.57, y + h - 6], [x + w - 10, y + h - 5]], 2, ['#252b27', 107, 157, 0.36])
        if ((row + col) % 3 === 0) tile.ellipse(x + w * 0.72, y + h - 2, w * 0.14, 2.5, ['#505737', 108, 218], -0.08)
      }
    }
  }
  speckle(tile, rand, 1000)
}

function turf(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#525a3c', 116, 235])
  scatter(tile, rand, [['#303925', 92, 228, 0.58], ['#75774d', 134, 228, 0.45]], 110, 17, 0.73)
  scatter(tile, rand, [['#929060', 163, 227, 0.72], ['#375039', 149, 230], ['#6a7347', 143, 231]], 1600, 5.4, 0.19)
  scatter(tile, rand, [['#9b6644', 150, 221], ['#ae8753', 151, 222], ['#664d38', 145, 227]], 85, 4, 0.49)
}

function moss(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#3a4331', 113, 223])
  scatter(tile, rand, [['#56633a', 135, 229, 0.72], ['#273728', 103, 213, 0.62]], 150, 20, 0.77)
  scatter(tile, rand, [['#677747', 155, 210, 0.72], ['#7c8352', 162, 221, 0.67], ['#454a32', 128, 220]], 1450, 4.5, 0.77)
}

function earth(tile: Tile, rand: Random, wet: boolean): void {
  tile.rect(0, 0, size, size, wet ? ['#463729', 119, 184] : ['#665243', 126, 226])
  scatter(tile, rand, wet
    ? [['#272d29', 100, 117, 0.56], ['#806751', 137, 183, 0.52]]
    : [['#3a2f25', 107, 211, 0.54], ['#8b7257', 151, 226, 0.53]], 175, 15, 0.53)
  speckle(tile, rand, 1700)
}

function gravel(tile: Tile, rand: Random, packed: boolean): void {
  tile.rect(0, 0, size, size, packed ? ['#625747', 103, 209] : ['#4c4233', 98, 179])
  const pebbles = ['#807a6e', '#a39784', '#635e55', '#726450', '#444945']
  for (let i = 0; i < (packed ? 1250 : 820); i++) {
    const x = rand() * size
    const y = rand() * size
    const r = 0.6 + rand() * (packed ? 2.9 : 4.1)
    const skew = (rand() - 0.5) * r
    const color = pick(pebbles, rand)
    for (const u of wrap(x, r)) {
      for (const v of wrap(y, r)) {
        tile.polygon([[u - r, v], [u + skew, v - r * 0.72], [u + r, v - r * 0.15], [u + r * 0.53, v + r * 0.57]], [color, 152, 190])
        tile.line([[u - r * 0.72, v], [u + skew, v - r * 0.51]], 0.6, ['#ddd1b3', 166, 171, 0.39])
      }
    }
  }
}

function granite(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#6a6b63', 137, 213])
  scatter(tile, rand, [['#444a46', 114, 214, 0.62], ['#959088', 153, 210, 0.47], ['#887660', 150, 206, 0.45]], 190, 17, 0.70)
  for (let row = 0; row < 4; row++) {
    const fracture: Point[] = []
    for (let x = -4; x <= size + 4; x += 4) {
      const t = x * Math.PI * 2 / size
      fracture.push([x, 26 + row * 66 + Math.sin(t * 2 + row) * 18 + Math.cos(t * 5 + row) * 6])
    }
    tile.line(fracture, 3.1, ['#393f3a', 91, 223, 0.64])
    tile.line(fracture, 0.85, ['#b9afa2', 160, 206, 0.67])
  }
  speckle(tile, rand, 2000)
}

function cove(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#233e3b', 119, 72])
  for (let row = 0; row < 9; row++) {
    const crest: Point[] = []
    const phase = rand() * Math.PI * 2
    for (let x = -6; x <= size + 6; x += 2) {
      const t = x * Math.PI * 2 / size
      crest.push([x, 14 + row * 28 + Math.sin(t * 2 + phase) * 5 + Math.cos(t * 5 - phase) * 2])
    }
    tile.line(crest, 9 - rand() * 3, ['#355451', 132, 67, 0.63])
    tile.line(crest, 2, ['#617f78', 148, 57, 0.52])
    tile.line(crest.slice(19, 46), 0.7, ['#8d9c8e', 151, 51, 0.53])
  }
}

function footbridge(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#302d25', 88, 182])
  for (let y = 0; y < size; y += 32) {
    tile.rect(0, y + 2, size, 28, [pick(['#675d4b', '#5d5748', '#786957', '#6e6657'], rand), 142, 149])
    boardGrain(tile, rand, 0, y + 2, size, 28)
    tile.rect(0, y + 29, size, 1.5, ['#837e6b', 144, 167])
  }
  for (const x of [12, 244]) {
    tile.rect(x - 5, 0, 10, size, ['#3f4139', 158, 136])
    tile.rect(x - 5, 0, 1.5, size, ['#8c7b5d', 177, 138, 0.71])
    for (let y = 16; y < size; y += 32) {
      tile.ellipse(x, y, 3.6, 3.6, ['#75533d', 151, 200])
      tile.ellipse(x - 0.6, y - 0.7, 2.25, 2.25, ['#827a67', 195, 140])
    }
  }
  speckle(tile, rand)
}

const surfaces: Record<MaterialCategory, Recipe> = {
  'wood-floor': recipe(20101, '#644731', 0.46, 0.028, [2.45, 2.35], walnutFloor),
  'stone-floor': recipe(20107, '#969083', 0.44, 0.023, [2.2, 2.2], marble),
  'basalt-floor': recipe(20113, '#494d46', 0.66, 0.047, [2.55, 2.25], (tile, rand) =>
    masonry(tile, rand, 64, 64, '#34392f', ['#51584e', '#4a4e4c', '#3c4440', '#585b51'], 157)),
  'dirt-floor': recipe(20117, '#665243', 0.89, 0.035, [2.9, 2.9], (tile, rand) => earth(tile, rand, false)),
  'ground-grass': recipe(20123, '#596046', 0.91, 0.036, [3.6, 3.6], turf),
  'ground-moss': recipe(20129, '#546141', 0.88, 0.041, [2.8, 2.8], moss),
  'ground-loam': recipe(20143, '#463729', 0.74, 0.037, [3.1, 3.1], (tile, rand) => earth(tile, rand, true)),
  'ground-gravel': recipe(20147, '#5e5244', 0.82, 0.043, [2.7, 2.7], (tile, rand) => gravel(tile, rand, false)),
  'ground-rock': recipe(20149, '#6a6b63', 0.83, 0.052, [3.3, 3.3], granite),
  'water-stream': {
    seed: 20161,
    paint: cove,
    material: { color: '#284642', roughness: 0.25, metalness: 0.09, bumpScale: 0.017, repeatMeters: [3.4, 2.55], transparent: true, opacity: 0.89 },
  },
  'path-gravel': recipe(20173, '#746553', 0.79, 0.032, [2.15, 2.15], (tile, rand) => gravel(tile, rand, true)),
  'path-cobble': recipe(20177, '#50534e', 0.44, 0.046, [2.05, 1.85], (tile, rand) =>
    masonry(tile, rand, 32, 32, '#2f372e', ['#595c53', '#4d5450', '#62635b', '#4b5049', '#62645d'], 105)),
  'bridge-timber': recipe(20183, '#655e50', 0.61, 0.039, [2.2, 1.82], footbridge, 0.08),
}

function shingledRoof(tile: Tile, rand: Random, colors: readonly string[], cedar: boolean): void {
  const joint = cedar ? '#372e22' : '#282f32'
  const w = cedar ? 32 : 64
  tile.rect(0, 0, size, size, [joint, 75, 215])
  for (let row = 0; row < 8; row++) {
    const y = row * 32
    for (let col = 0; col < size / w; col++) {
      const center = col * w + (row % 2) * w / 2 + w / 2
      const face = pick(colors, rand)
      const bevel = 2 + rand() * 3
      for (const u of wrap(center, w / 2)) {
        const x = u - w / 2
        tile.polygon([[x + 1, y], [x + w - 1, y], [x + w - 2, y + 27], [x + w - bevel - 2, y + 30],
          [x + bevel, y + 30], [x + 1, y + 27]], [face, 141, cedar ? 204 : 161])
        tile.line([[x + 4, y + 27], [x + w - 5, y + 27]], 1.7, [cedar ? '#938167' : '#899398', 179, 164, 0.44])
        if (cedar) {
          for (const dx of [5, 9, 14, 20, 26]) {
            tile.line([[x + dx, y + 2], [x + dx - 1, y + 14], [x + dx + 1, y + 27]], 0.8, ['#382d26', 114, 227, 0.56])
          }
          if ((row + col) % 3 !== 0) tile.ellipse(x + w / 2, y + 24, w * 0.29, 4.7, ['#5d6745', 169, 218], 0.03)
        }
      }
    }
  }
  speckle(tile, rand, 1250)
}

function copperRoof(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#536c61', 131, 183])
  scatter(tile, rand, [['#6d8979', 143, 200, 0.71], ['#324e4b', 118, 169, 0.61], ['#815b44', 130, 142, 0.51]], 245, 18, 0.72)
  for (let x = 0; x < size; x += 64) {
    tile.rect(x, 0, 5, size, ['#343c31', 94, 201])
    tile.rect(x + 4, 0, 2.1, size, ['#9b8462', 183, 132])
    tile.rect(x + 6.1, 0, 2, size, ['#739388', 160, 157])
    for (let y = 0; y < size; y += 64) {
      tile.rect(x + 8, y, 56, 1.6, ['#384f46', 100, 172])
      tile.ellipse(x + 11, y + 5, 1.55, 1.55, ['#887059', 173, 123])
    }
  }
  speckle(tile, rand, 1350)
}

function rushes(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#6b5f46', 117, 236])
  for (let row = 0; row < 4; row++) {
    const y = row * 64
    tile.rect(0, y, size, 4.5, ['#45402f', 80, 227])
    for (let x = 1; x < size; x += 1.85) {
      const color = pick(['#a49670', '#837552', '#514a36', '#918263'], rand)
      tile.line([[x, y + 3], [x + Math.sin(x / 17) * 3, y + 30], [x, y + 58 + rand() * 5]], 0.65 + rand(), [color, 144, 227, 0.85])
    }
  }
  scatter(tile, rand, [['#565d3b', 144, 230, 0.42]], 160, 9.5, 0.51)
}

const roofs: Record<RoofMaterialKind, Recipe> = {
  terracotta: recipe(30203, '#557265', 0.67, 0.033, [2.5, 2.65], copperRoof, 0.49),
  slate: recipe(30211, '#424e52', 0.64, 0.041, [1.94, 1.82], (tile, rand) =>
    shingledRoof(tile, rand, ['#41494d', '#4a5559', '#384347', '#51595c'], false)),
  'wood-shingle': recipe(30223, '#6b6049', 0.81, 0.048, [2.2, 1.98], (tile, rand) =>
    shingledRoof(tile, rand, ['#6e614e', '#564e3d', '#726750', '#605744'], true)),
  thatch: recipe(30241, '#796b50', 0.89, 0.049, [2.35, 2.25], rushes),
  stone: recipe(30253, '#616960', 0.77, 0.052, [2.45, 2.1], (tile, rand) =>
    masonry(tile, rand, 64, 32, '#414736', ['#616760', '#797d72', '#666a67', '#6f7565'], 183)),
}

interface WallpaperPalette {
  field: string
  stripe: string
  motif: string
  faded: string
}

function damask(tile: Tile, rand: Random, colors: WallpaperPalette): void {
  tile.rect(0, 0, size, size, [colors.field, 122, 217])
  for (let x = 0; x < size; x += 16) tile.rect(x, 0, 6, 166, [colors.stripe, 126, 225, 0.42])
  for (let row = 0; row < 3; row++) {
    const y = 27 + row * 51
    for (let x = 16 + row % 2 * 32; x < size; x += 64) {
      const motif: Finish = [colors.motif, 134, 224, 0.82]
      const faded: Finish = [colors.faded, 128, 233, 0.61]
      tile.polygon([[x, y - 20], [x + 9, y - 6], [x + 6, y + 5], [x, y + 9], [x - 6, y + 5], [x - 9, y - 6]], motif)
      tile.ellipse(x, y - 5, 3.1, 8.2, faded)
      for (const side of [-1, 1]) {
        tile.line([[x, y + 21], [x + side * 10, y + 14], [x + side * 15, y + 6], [x + side * 12, y - 7]], 1.45, motif)
        tile.ellipse(x + side * 17, y + 1, 6.5, 3.35, motif, side * -0.63)
        tile.ellipse(x + side * 13, y + 13, 5.4, 2.7, faded, side * -0.71)
        tile.ellipse(x + side * 22, y - 8, 2.3, 2.3, faded)
      }
      tile.ellipse(x, y + 15, 2.6, 4.4, motif)
    }
  }
  scatter(tile, rand, [['#b69e70', 130, 219, 0.18], ['#302a20', 115, 226, 0.23]], 260, 4.7, 0.76)

  tile.rect(0, 160, size, 96, ['#533926', 146, 125])
  for (let x = 0; x < size; x += 64) {
    tile.rect(x + 3, 173, 58, 64, ['#36271e', 95, 155])
    tile.rect(x + 6, 176, 52, 58, ['#7d593d', 165, 115])
    tile.rect(x + 9, 179, 46, 52, ['#62432f', 138, 128])
    boardGrain(tile, rand, x + 9, 179, 46, 52)
  }
  for (const y of [160, 240]) {
    tile.rect(0, y, size, 10, ['#493322', 163, 125])
    tile.rect(0, y + 2, size, 2, ['#937052', 188, 109])
    tile.rect(0, y + 9, size, 2, ['#30231b', 99, 162])
  }
  speckle(tile, rand, 960)
}

function cladBoards(tile: Tile, rand: Random, inside: boolean): void {
  const boards = inside ? ['#7a6853', '#89755c', '#6e5d4b'] : ['#77796c', '#6d7063', '#818173', '#626859']
  tile.rect(0, 0, size, size, ['#3b3930', 89, 215])
  for (let y = 0; y < size; y += 32) {
    tile.rect(0, y, size, 30, [pick(boards, rand), 140, inside ? 178 : 204])
    boardGrain(tile, rand, 0, y, size, 30)
    tile.rect(0, y + 26, size, 3, ['#b4a58b', 165, 159, 0.46])
    for (const x of [28, 110, 202]) tile.ellipse(x, y + 24, 1.4, 1.15, ['#393b33', 102, 187])
  }
  if (!inside) scatter(tile, rand, [['#4e5341', 119, 225, 0.29]], 240, 8.5, 0.41)
  speckle(tile, rand)
}

function renderAndTimber(tile: Tile, rand: Random): void {
  tile.rect(0, 0, size, size, ['#b6ad99', 126, 214])
  scatter(tile, rand, [['#837d6c', 111, 219, 0.51], ['#d4c8ad', 147, 212, 0.55]], 310, 11, 0.63)
  for (const x of [0, 118, 246]) {
    tile.rect(x, 0, x === 118 ? 20 : 10, size, ['#57473a', 164, 174])
    tile.rect(x + 3, 0, 2, size, ['#917b60', 177, 172, 0.46])
  }
  for (const x of [17, 145]) {
    const brace: Point[] = [[x, 254], [x + 95, 10]]
    tile.line(brace, 13, ['#544438', 167, 169])
    tile.line(brace, 2, ['#90795e', 180, 161, 0.74])
  }
  tile.rect(0, 0, size, 10, ['#58483b', 166, 175])
  speckle(tile, rand, 1200)
}

function ivyStone(tile: Tile, rand: Random): void {
  masonry(tile, rand, 64, 32, '#4a4e40', ['#6f7366', '#737a6b', '#7a786d', '#666e65'], 177)
  for (const [baseX, topY] of [[31, 60], [105, 150], [212, 89]]) {
    const vine: Point[] = []
    for (let y = 256; y >= topY; y -= 9) {
      const x = baseX + Math.sin(y / 23) * 12 + Math.cos(y / 12) * 4
      vine.push([x, y])
      const side = y % 2 === 0 ? -1 : 1
      const finish: Finish = [pick(['#3e5336', '#566845', '#526144', '#697451'], rand), 156, 216, 0.89]
      tile.polygon([[x, y], [x + side * 3, y - 7], [x + side * 9, y - 6], [x + side * 14, y - 10],
        [x + side * 10, y - 2], [x + side * 12, y + 1], [x + side * 7, y + 4]], finish)
    }
    tile.line(vine, 1.6, ['#4d5839', 151, 214])
  }
}

function coping(tile: Tile, rand: Random, stone: boolean): void {
  if (stone) {
    masonry(tile, rand, 128, 128, '#504c42', ['#898477', '#96917e', '#7d7c70'], 179)
    return
  }
  tile.rect(0, 0, size, size, ['#674b37', 144, 132])
  for (let y = 0; y < size; y += 64) boardGrain(tile, rand, 0, y, size, 64)
  for (const y of [0, 249]) tile.rect(0, y, size, 7, ['#443529', 100, 163])
  speckle(tile, rand)
}

const stoneCap = recipe(40351, '#898477', 0.73, 0.031, [1.5, 0.48], (tile, rand) => coping(tile, rand, true))
const woodCap = recipe(40357, '#674b37', 0.52, 0.022, [1.65, 0.38], (tile, rand) => coping(tile, rand, false))

function cavernBedrock(tile: Tile, rand: Random, base: string, strataColor: string, crackColor: string): void {
  tile.rect(0, 0, size, size, [base, 126, 240])
  scatter(tile, rand, [[crackColor, 94, 248, 0.72], [strataColor, 158, 224, 0.58]], 210, 19, 0.62)
  for (let row = 0; row < 6; row++) {
    const pts: Point[] = []
    for (let x = -4; x <= size + 4; x += 6) {
      const t = (x * Math.PI * 2) / size
      pts.push([x, 22 + row * 42 + Math.sin(t * 2 + row) * 11 + Math.cos(t * 4 - row) * 5])
    }
    tile.line(pts, 4.2, [crackColor, 72, 249, 0.78])
    tile.line(pts.map(([x, y]) => [x, y - 2.4]), 1.6, [strataColor, 182, 218, 0.65])
  }
  scatter(tile, rand, [['#3a4831', 142, 246, 0.48], ['#485539', 152, 242, 0.42]], 130, 8.5, 0.45)
  speckle(tile, rand, 1800)
}

const dungeonCap = recipe(40449, '#34373d', 0.92, 0.036, [1.6, 0.6], (tile, rand) =>
  masonry(tile, rand, 64, 64, '#1b1d21', ['#3b3d42', '#474a50', '#31343a'], 236))
const cavernCap = recipe(40453, '#3f3832', 0.94, 0.044, [2.2, 1.1], (tile, rand) =>
  cavernBedrock(tile, rand, '#3f3832', '#524940', '#241f1b'))

const walls: Record<WallStyleKind, { exterior: Recipe; interior: Recipe; cap: Recipe; trimColor: string }> = {
  'tavern-masonry': {
    exterior: recipe(40343, '#777164', 0.78, 0.048, [2.2, 2.7], (tile, rand) =>
      masonry(tile, rand, 64, 32, '#504c41', ['#7e776a', '#888270', '#706e62', '#8b7f6d'], 181)),
    interior: recipe(40361, '#666142', 0.76, 0.029, [2.2, 2.72], (tile, rand) =>
      damask(tile, rand, { field: '#65684c', stripe: '#55583f', motif: '#979270', faded: '#b5a27a' })),
    cap: stoneCap,
    trimColor: '#604431',
  },
  'plaster-timber': {
    exterior: recipe(40387, '#ada28e', 0.82, 0.037, [2.4, 2.72], renderAndTimber),
    interior: recipe(40393, '#6b4740', 0.75, 0.029, [2.15, 2.72], (tile, rand) =>
      damask(tile, rand, { field: '#754c49', stripe: '#553938', motif: '#aa7864', faded: '#bc9978' })),
    cap: woodCap,
    trimColor: '#5e3d2c',
  },
  'ruins-stone': {
    exterior: recipe(40423, '#6f7667', 0.79, 0.06, [2.45, 2.72], ivyStone),
    interior: recipe(40427, '#5e6257', 0.82, 0.048, [2.35, 2.72], (tile, rand) =>
      masonry(tile, rand, 64, 32, '#3f4439', ['#5e6458', '#62685e', '#6d705d', '#595f56'], 187)),
    cap: stoneCap,
    trimColor: '#555c50',
  },
  'timber-cabin': {
    exterior: recipe(40429, '#76796d', 0.8, 0.043, [2.55, 2.45], (tile, rand) => cladBoards(tile, rand, false)),
    interior: recipe(40433, '#7a6853', 0.68, 0.034, [2.5, 2.45], (tile, rand) => cladBoards(tile, rand, true)),
    cap: woodCap,
    trimColor: '#62513d',
  },
  'dungeon-stone': {
    exterior: recipe(40441, '#4b4e54', 0.91, 0.056, [2.5, 2.6], (tile, rand) =>
      masonry(tile, rand, 64, 32, '#1f2125', ['#4b4e54', '#3b3d42', '#52565c', '#42454b'], 226)),
    interior: recipe(40443, '#3b3d42', 0.92, 0.056, [2.5, 2.6], (tile, rand) =>
      masonry(tile, rand, 64, 32, '#1b1d21', ['#3b3d42', '#35383e', '#464950', '#3d4047'], 230)),
    cap: dungeonCap,
    trimColor: '#363940',
  },
  'cavern-rock': {
    exterior: recipe(40461, '#574e45', 0.94, 0.068, [2.8, 2.6], (tile, rand) =>
      cavernBedrock(tile, rand, '#574e45', '#6e6257', '#26211d')),
    interior: recipe(40463, '#47413c', 0.94, 0.068, [2.8, 2.6], (tile, rand) =>
      cavernBedrock(tile, rand, '#47413c', '#5c5249', '#211d19')),
    cap: cavernCap,
    trimColor: '#413a34',
  },
}

function context2D(): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  return canvas.getContext('2d')
}

export function createCthulhuTextures() {
  const cache = new Map<Recipe, Maps>()

  function material(three: typeof THREE, finish: Recipe): MaterialTriple<THREE.Texture> {
    const base: MaterialTriple<THREE.Texture> = { ...finish.material }
    if (base.repeatMeters) base.repeatMeters = [...base.repeatMeters]
    if (typeof document === 'undefined') return base

    let maps = cache.get(finish)
    if (!maps) {
      const color = context2D()
      const bump = context2D()
      const roughness = context2D()
      if (!color || !bump || !roughness) return base
      finish.paint(new Tile([color, bump, roughness]), randomFrom(finish.seed))
      const texture = (context: CanvasRenderingContext2D, colorSpace: THREE.ColorSpace) => {
        const map = new three.CanvasTexture(context.canvas)
        map.wrapS = map.wrapT = three.RepeatWrapping
        map.colorSpace = colorSpace
        return map
      }
      maps = {
        map: texture(color, three.SRGBColorSpace),
        bumpMap: texture(bump, three.NoColorSpace),
        roughnessMap: texture(roughness, three.NoColorSpace),
      }
      cache.set(finish, maps)
    }
    // Three multiplies the color and roughness channels by the material values.
    return { ...base, ...maps, color: '#ffffff', roughness: 1 }
  }

  return {
    getSurfaceMaterial: (three: typeof THREE, category: MaterialCategory) => material(three, surfaces[category]),
    getRoofMaterial: (three: typeof THREE, kind: RoofMaterialKind) => material(three, roofs[kind]),
    getWallMaterials(three: typeof THREE, style: WallStyleKind) {
      const { exterior, interior, cap, trimColor } = walls[style]
      return { exterior: material(three, exterior), interior: material(three, interior), cap: material(three, cap), trimColor }
    },
    disposeAll(): void {
      for (const { map, bumpMap, roughnessMap } of cache.values()) {
        map.dispose()
        bumpMap.dispose()
        roughnessMap.dispose()
      }
      cache.clear()
    },
  }
}
