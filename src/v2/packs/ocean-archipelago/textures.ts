import type * as THREE from 'three'
import type { MaterialCategory, MaterialTriple, RoofMaterialKind, WallStyleKind } from '@sceneweave/core'

const tileSize = 256
const turn = Math.PI * 2

type Point = readonly [x: number, y: number]
type PlankDetail = 'deck' | 'boardwalk' | 'pier'
type Finish = readonly [albedo: string, bump: number, roughness: number]
type Random = () => number
type Painter = (tile: Tile, rand: Random) => void
type Channels = Required<Pick<MaterialTriple<THREE.Texture>, 'map' | 'bumpMap' | 'roughnessMap'>>

interface Recipe {
  seed: number
  material: MaterialTriple<never>
  paint: Painter
}

function gray(value: number): string {
  return `rgb(${value}, ${value}, ${value})`
}

class Tile {
  constructor(private readonly contexts: readonly [CanvasRenderingContext2D, CanvasRenderingContext2D, CanvasRenderingContext2D]) {}

  private paint([albedo, bump, roughness]: Finish, draw: (context: CanvasRenderingContext2D) => void): void {
    const colors = [albedo, gray(bump), gray(roughness)]
    this.contexts.forEach((context, index) => {
      context.fillStyle = context.strokeStyle = colors[index]
      draw(context)
    })
  }

  rect(x: number, y: number, width: number, height: number, finish: Finish): void {
    this.paint(finish, context => context.fillRect(x, y, width, height))
  }

  ellipse(x: number, y: number, radiusX: number, radiusY: number, finish: Finish, angle = 0): void {
    this.paint(finish, context => {
      context.beginPath()
      context.ellipse(x, y, radiusX, radiusY, angle, 0, turn)
      context.fill()
    })
  }

  polygon(points: readonly Point[], finish: Finish): void {
    this.path(points, finish, 0)
  }

  stroke(points: readonly Point[], width: number, finish: Finish): void {
    this.path(points, finish, width)
  }

  private path([first, ...rest]: readonly Point[], finish: Finish, width: number): void {
    this.paint(finish, context => {
      context.beginPath()
      context.moveTo(...first)
      for (const point of rest) context.lineTo(...point)
      if (width > 0) {
        context.lineWidth = width
        context.stroke()
      } else {
        context.closePath()
        context.fill()
      }
    })
  }

  grain(rand: Random, count: number, light: Finish, dark: Finish, stretch = 1): void {
    for (let i = 0; i < count; i++) {
      const x = rand() * tileSize
      const y = rand() * tileSize
      const width = (0.7 + rand() * 1.9) * stretch
      this.rect(x, y, width, 0.85, rand() > 0.5 ? light : dark)
    }
  }
}

function seededRandom(seed: number): Random {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function matte(color: string, repeatMeters: [number, number], roughness: number, bumpScale: number): MaterialTriple<never> {
  return { color, repeatMeters, roughness, bumpScale, metalness: 0 }
}

interface TimberPalette {
  boards: readonly string[]
  caulk: string
  shade: string
  highlight: string
}

const teak: TimberPalette = {
  boards: ['#c6a47d', '#d5b68c', '#b9926b', '#d2ac81'], caulk: '#473b35', shade: '#76563862', highlight: '#fff2d877',
}
const driftwood: TimberPalette = {
  boards: ['#aea28f', '#c7bba6', '#9e9c8e', '#bcaf99'], caulk: '#544f45', shade: '#655a4c69', highlight: '#f9f3de83',
}
const pier: TimberPalette = {
  boards: ['#9a765a', '#b99570', '#b18b68', '#a98d73'], caulk: '#3e342b', shade: '#593d2c7d', highlight: '#efe1c366',
}

function nail(tile: Tile, x: number, y: number): void {
  tile.ellipse(x, y, 2.2, 2.4, ['#594b3c', 79, 235])
  tile.ellipse(x - 0.35, y - 0.35, 1.15, 1.3, ['#929185', 173, 166])
}

function plankDeck(palette: TimberPalette, detail: PlankDetail = 'deck'): Painter {
  return (tile, rand) => {
    tile.rect(0, 0, tileSize, tileSize, [palette.caulk, 72, 244])
    for (let row = 0; row < 8; row++) {
      const y = row * 32
      const stagger = 32 * (row % 4)
      for (let plank = -1; plank < 2; plank++) {
        const x = plank * 128 + stagger
        const board = palette.boards[(row + (plank + 2) % 2) % palette.boards.length]
        tile.rect(x + 2, y + 2, 125, 29, [board, 142, 222])
        tile.rect(x + 3, y + 2, 123, 1.6, [palette.highlight, 171, 213])
        tile.rect(x + 3, y + 29, 123, 1.4, [palette.shade, 112, 235])
        for (let streak = 0; streak < 17; streak++) {
          const sx = x + 5 + rand() * 99
          const sy = y + 4 + rand() * 23
          const length = Math.min(x + 126 - sx, 4 + rand() * 27)
          tile.stroke([[sx, sy], [sx + length * 0.54, sy - 0.7], [sx + length, sy]], 0.65,
            streak % 3 ? [palette.shade, 125, 226] : [palette.highlight, 152, 211])
        }
        for (const end of [6, 122]) nail(tile, x + end, y + 16)
      }
    }
    if (detail === 'pier') {
      for (const x of [9, 247]) {
        tile.rect(x - 6, 0, 12, tileSize, ['#624c39', 170, 230])
        tile.rect(x + 1, 0, 3, tileSize, ['#9d8165', 188, 223])
        for (const y of [32, 96, 160, 224]) {
          tile.ellipse(x, y, 6.1, 5.8, ['#b79b75', 197, 236])
          tile.ellipse(x, y, 4.1, 4.4, ['#8a7054', 188, 225])
          nail(tile, x, y)
        }
      }
    }
    if (detail === 'boardwalk') {
      for (const [x, edge] of [[0, 14], [242, 249]]) {
        tile.rect(x, 0, 14, tileSize, ['#cab38d', 126, 232])
        tile.rect(edge, 0, 6, tileSize, ['#8d745d', 150, 221])
        for (let i = 0; i < 95; i++) {
          const sx = x + rand() * 21
          const sy = rand() * tileSize
          const radius = 0.78 + rand() * 1.36
          tile.ellipse(sx, sy, radius, radius * 0.61, i % 4 ? ['#e7d0a5', 152, 231] : ['#a68e6d', 117, 239])
        }
      }
    }
  }
}

interface StonePalette {
  joint: string
  faces: readonly string[]
  edge: string
  pore: string
}

const coral: StonePalette = {
  joint: '#a5977f', faces: ['#dfd2b5', '#ebdfc8', '#d9c2a5', '#e2cbb0'], edge: '#fff0d7', pore: '#99836964',
}
const basalt: StonePalette = {
  joint: '#232d32', faces: ['#414b50', '#4f585a', '#495057', '#39454b'], edge: '#667777', pore: '#212a326a',
}
const cobble: StonePalette = {
  joint: '#b6a385', faces: ['#cbc4af', '#a6a99e', '#ded1ac', '#b9ac99'], edge: '#e8dfc7', pore: '#74756b59',
}
const whitewash: StonePalette = {
  joint: '#cbc5b6', faces: ['#ece8dc', '#f4efe5', '#dedacc', '#f1e7d5'], edge: '#fff8e7', pore: '#a1918050',
}

function masonry(palette: StonePalette, columns: number, rows: number, worn: number): Painter {
  return (tile, rand) => {
    tile.rect(0, 0, tileSize, tileSize, [palette.joint, 78, 244])
    const width = tileSize / columns
    const height = tileSize / rows
    for (let row = 0; row < rows; row++) {
      const y = row * height
      for (let column = -1; column < columns; column++) {
        const x = (column + (row % 2) * 0.5) * width
        const corner = Math.min(width, height) * worn
        const face = palette.faces[(row + 3 * ((column + columns) % columns)) % palette.faces.length]
        tile.polygon([
          [x + 3, y + corner], [x + corner, y + 2], [x + width - corner, y + 2.5], [x + width - 2, y + corner * 0.8],
          [x + width - 3, y + height - corner], [x + width - corner * 0.8, y + height - 2],
          [x + corner, y + height - 3], [x + 2, y + height - corner * 0.9],
        ], [face, 143, 233])
        tile.stroke([[x + corner + 1, y + 4], [x + width - corner - 1, y + 4.5],
          [x + width - 4, y + corner + 2]], 1.4, [palette.edge, 178, 212])
        for (let pit = 0; pit < 14; pit++) {
          const px = x + corner + rand() * (width - corner * 2)
          const py = y + 5 + rand() * (height - 10)
          const radius = 0.6 + rand() * 2.4
          tile.ellipse(px, py, radius, radius * 0.53, [palette.pore, 111, 246], rand() - 0.5)
        }
      }
    }
  }
}

const shellGrain: Finish = ['#fff9e0a8', 155, 238]
const sandGrain: Finish = ['#85684757', 118, 232]

interface SandPalette {
  floor: string
  swash: string
  crest: string
  shellCount: number
}

function sand(palette: SandPalette): Painter {
  return (tile, rand) => {
    tile.rect(0, 0, tileSize, tileSize, [palette.floor, 134, 222])
    for (let row = 0; row < 8; row++) {
      const phase = rand() * turn
      const ripple: Point[] = []
      for (let x = -4; x <= tileSize + 4; x += 4) {
        const angle = (x / tileSize) * turn
        ripple.push([x, row * 32 + 15 + 4.8 * Math.sin(angle * 2 + phase) + 2.1 * Math.cos(angle * 3)])
      }
      tile.stroke(ripple, 8.5, [palette.swash, 128, 214])
      tile.stroke(ripple.map(([x, y]) => [x, y + 3]), 1.6, [palette.crest, 148, 230])
    }
    tile.grain(rand, 650, shellGrain, sandGrain)
    for (let i = 0; i < palette.shellCount; i++) {
      const x = 6 + rand() * (tileSize - 12)
      const y = 6 + rand() * (tileSize - 12)
      const radius = 1.1 + rand() * 2.7
      const angle = rand() * Math.PI
      tile.ellipse(x, y, radius + 0.7, radius * 0.73, ['#776c5b80', 113, 223], angle)
      tile.ellipse(x - 0.3, y - 0.4, radius, radius * 0.56,
        [i % 5 === 0 ? '#ddaf9e' : '#f7eddb', 181, 229], angle)
    }
  }
}

function turf(fern: boolean): Painter {
  return (tile, rand) => {
    tile.rect(0, 0, tileSize, tileSize, [fern ? '#46693c' : '#6d8c39', 128, 245])
    for (let i = 0; i < 42; i++) {
      const x = 12 + rand() * 232
      const y = 12 + rand() * 232
      tile.ellipse(x, y, 6 + rand() * 12, 4 + rand() * 9,
        [i % 3 ? '#638c34b0' : '#345f3c9c', 135 + i % 4 * 6, 234], rand() * turn)
    }
    for (let i = 0; i < (fern ? 82 : 260); i++) {
      const x = 11 + rand() * 234
      const y = 11 + rand() * 234
      const angle = rand() * turn
      const length = 4 + rand() * (fern ? 14 : 7)
      const dx = Math.cos(angle) * length
      const dy = Math.sin(angle) * length
      const finish: Finish = [i % 3 ? (fern ? '#6d9f50' : '#a0b64e') : '#346e39', 164 + i % 4 * 9, 210]
      tile.stroke([[x, y], [x + dx * 0.48 - dy * 0.14, y + dy * 0.48 + dx * 0.14], [x + dx, y + dy]], 1.2, finish)
      if (fern) {
        for (const t of [0.25, 0.45, 0.65, 0.81]) {
          for (const side of [-1, 1]) {
            const spread = (1 - t) * side * 0.41
            const tipX = x + dx * (t + 0.17) - dy * spread
            const tipY = y + dy * (t + 0.17) + dx * spread
            tile.stroke([[x + dx * t, y + dy * t], [tipX, tipY]], 1.65, finish)
          }
        }
      }
    }
    tile.grain(rand, 280, ['#cbdb796b', 153, 214], ['#2b4d35a3', 111, 245])
  }
}

function reefRock(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#434b50', 106, 245])
  const slate = ['#505b5d', '#636c69', '#48545a', '#727976']
  for (let y = -32; y < tileSize; y += 32) {
    for (let x = -64; x < tileSize; x += 64) {
      const shift = (y / 32 % 2) * 15
      tile.polygon([[x + shift, y + 17], [x + 23 + shift, y + 3], [x + 63 + shift, y + 8],
        [x + 72 + shift, y + 21], [x + 34 + shift, y + 35], [x + 10 + shift, y + 29]],
      [slate[(x / 64 + y / 32 + 8) % slate.length], 149, 234])
      tile.stroke([[x + shift, y + 17], [x + 23 + shift, y + 3], [x + 63 + shift, y + 8]], 1.2, ['#a1aaa57d', 171, 223])
    }
  }
  for (let i = 0; i < 12; i++) {
    const x = 15 + rand() * 225
    const y = 14 + rand() * 227
    for (let j = 0; j < 5; j++) {
      const cx = x + (rand() - 0.5) * 17
      const cy = y + (rand() - 0.5) * 14
      const radius = 1.4 + rand() * 2.55
      tile.ellipse(cx, cy, radius + 0.6, radius * 0.79, ['#383f3d', 107, 234])
      tile.ellipse(cx, cy - 0.5, radius, radius * 0.68, ['#d5c9ae', 184, 234])
      tile.ellipse(cx, cy - 0.75, radius * 0.36, radius * 0.29, ['#817968', 131, 244])
    }
  }
  tile.grain(rand, 510, ['#b7bcb563', 153, 233], ['#26343979', 111, 246])
}

function lagoon(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#27b9b3', 115, 176])
  const phase = rand() * turn
  const warp = (x: number, y: number): Point => {
    const u = x * turn / tileSize
    const v = y * turn / tileSize
    return [x + 12 * Math.sin(v * 2 + u + phase) + 5 * Math.sin(v * 3 - u * 2),
      y + 10 * Math.cos(u * 2 - v + phase) + 5 * Math.sin(u * 3 + v)]
  }
  for (let offset = -32; offset <= tileSize + 32; offset += 32) {
    const stream: Point[] = []
    const cross: Point[] = []
    for (let distance = -24; distance <= tileSize + 24; distance += 4) {
      stream.push(warp(distance, offset + 5))
      cross.push(warp(offset - 9, distance))
    }
    tile.stroke(stream, 13, ['#32c8bc', 129, 167])
    tile.stroke(cross, 9, ['#41cfc0a9', 134, 164])
    for (const path of [stream, cross]) {
      tile.stroke(path, 4.1, ['#7ce7d1a6', 148, 151])
      tile.stroke(path, 1.25, ['#c0f6ddab', 164, 139])
    }
  }
  tile.grain(rand, 160, ['#d3ffe07b', 134, 157], ['#119e9e61', 110, 182], 2.4)
}

function palmThatch(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#bd9450', 124, 239])
  for (let y = 0; y < tileSize; y += 32) {
    tile.rect(0, y, tileSize, 4, ['#755232', 78, 244])
    tile.rect(0, y + 4, tileSize, 9, ['#c9a465', 153, 235])
    for (let x = -6; x < tileSize; x += 2.5) {
      const angle = rand() * 10 - 2
      const end = y + 22 + rand() * 10
      tile.stroke([[x, y + 4], [x + angle * 0.4, y + 16], [x + angle, end]], 1.2 + rand() * 0.8,
        [rand() < 0.6 ? '#e3c17f' : '#937044', 143 + Math.round(rand() * 45), 241])
    }
    tile.rect(0, y + 4, tileSize, 1.5, ['#e9d39b', 176, 236])
  }
}

interface ShinglePalette {
  faces: readonly string[]
  shade: string
  edge: string
  grain: string
}

function shingles(palette: ShinglePalette, curved: boolean): Painter {
  return (tile, rand) => {
    const width = curved ? 32 : 64
    tile.rect(0, 0, tileSize, tileSize, [palette.shade, 84, 240])
    for (let row = 0; row < 8; row++) {
      const y = row * 32
      const offset = (row % 2) * width * 0.5
      for (let x = offset - width; x < tileSize; x += width) {
        const face = palette.faces[(row + Math.round((x - offset) / width) + 8) % palette.faces.length]
        tile.polygon([[x + 1, y + 1], [x + width - 2, y + 1], [x + width - 3, y + 27],
          [x + width * 0.68, y + 30], [x + width * 0.28, y + 29.5], [x + 2, y + 27.5]], [face, 146, 230])
        if (curved) {
          tile.rect(x + 3, y + 2, width * 0.26, 24, [palette.shade, 106, 235])
          tile.rect(x + width * 0.61, y + 2, width * 0.17, 25, [palette.edge, 184, 219])
        } else {
          tile.stroke([[x + 4, y + 24], [x + width * 0.5, y + 27.5], [x + width - 5, y + 26]], 1.35, [palette.edge, 164, 226])
        }
        for (let i = 0; i < 6; i++) {
          const streak = x + 4 + rand() * (width - 8)
          tile.rect(streak, y + 3 + rand() * 10, 1, 3 + rand() * 12, [palette.grain, 130, 235])
        }
      }
    }
  }
}

function limePlaster(base: string, patina: string): Painter {
  return (tile, rand) => {
    tile.rect(0, 0, tileSize, tileSize, [base, 139, 240])
    for (let i = 0; i < 94; i++) {
      const x = rand() * tileSize
      const y = rand() * tileSize
      const stroke = rand() * 22 + 3
      tile.ellipse(x, y, stroke, 0.8 + rand() * 5, [i % 3 ? patina : '#fff9ef57', 134 + i % 4 * 4, 232], -0.52)
    }
    tile.grain(rand, 520, ['#fffdf5a8', 145, 233], ['#8e816e35', 123, 247])
  }
}

function blueCoping(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#247caa', 146, 194])
  for (let x = 0; x < tileSize; x += 32) {
    tile.rect(x, 0, 2, tileSize, ['#174d70', 93, 221])
    tile.rect(x + 2, 0, 2, tileSize, ['#71b8cc', 169, 175])
  }
  for (const y of [12, 237]) {
    tile.rect(0, y, tileSize, 5, ['#e4eee3', 154, 192])
    tile.rect(0, y + 5, tileSize, 2, ['#205f86', 117, 200])
  }
  tile.grain(rand, 360, ['#b3dfdb68', 158, 187], ['#174d7061', 131, 211], 1.7)
}

const surfaces: Record<MaterialCategory, Recipe> = {
  'wood-floor': { seed: 3067, material: matte('#c3a17b', [2.55, 1.38], 0.83, 0.023), paint: plankDeck(teak) },
  'stone-floor': { seed: 7079, material: matte('#dbceb2', [2.4, 2.1], 0.86, 0.041), paint: masonry(coral, 4, 4, 0.15) },
  'basalt-floor': { seed: 3301, material: matte('#495359', [1.8, 1.85], 0.86, 0.052), paint: masonry(basalt, 4, 5, 0.31) },
  'dirt-floor': {
    seed: 2963, material: matte('#bc9369', [2.1, 2.1], 0.95, 0.027),
    paint: sand({ floor: '#be9a73', swash: '#ac885f47', crest: '#dcc29c61', shellCount: 12 }),
  },
  'ground-grass': { seed: 2459, material: matte('#7e9b44', [1.7, 1.65], 0.94, 0.038), paint: turf(false) },
  'ground-moss': { seed: 3347, material: matte('#557a46', [1.5, 1.65], 0.94, 0.041), paint: turf(true) },
  'ground-loam': {
    seed: 7253, material: matte('#edd9aa', [2.8, 2.8], 0.96, 0.019),
    paint: sand({ floor: '#f1e0b8', swash: '#caad8369', crest: '#fff4d38c', shellCount: 21 }),
  },
  'ground-gravel': {
    seed: 2273, material: matte('#b9a088', [2.1, 2.1], 0.64, 0.023),
    paint: sand({ floor: '#bda68b', swash: '#8f8b7769', crest: '#eee0bc78', shellCount: 130 }),
  },
  'ground-rock': { seed: 4903, material: matte('#535f60', [2.6, 2.4], 0.88, 0.061), paint: reefRock },
  'water-stream': {
    seed: 4259,
    material: {
      ...matte('#38bdb5', [3.55, 3.15], 0.29, 0.019),
      transparent: true, opacity: 0.86, emissive: '#16635f', emissiveIntensity: 0.22,
    },
    paint: lagoon,
  },
  'path-gravel': { seed: 7607, material: matte('#c8ae86', [1.8, 1.45], 0.9, 0.03), paint: plankDeck(teak, 'boardwalk') },
  'path-cobble': { seed: 5507, material: matte('#c7b798', [1.6, 1.65], 0.91, 0.059), paint: masonry(cobble, 5, 6, 0.37) },
  'bridge-timber': { seed: 5281, material: matte('#a3886b', [2.05, 1.55], 0.86, 0.049), paint: plankDeck(pier, 'pier') },
}

const roofs: Record<RoofMaterialKind, Recipe> = {
  thatch: { seed: 3121, material: matte('#c9a469', [1.55, 1.45], 0.95, 0.054), paint: palmThatch },
  terracotta: {
    seed: 3127, material: matte('#cc7751', [1.65, 1.45], 0.81, 0.072),
    paint: shingles({ faces: ['#cf7b52', '#e19865', '#bd6448', '#d88657'], shade: '#974a36', edge: '#edae7a', grain: '#83402f58' }, true),
  },
  'wood-shingle': {
    seed: 5531, material: matte('#a69b85', [1.55, 1.35], 0.9, 0.044),
    paint: shingles({ faces: ['#b3a997', '#9e9484', '#c0b5a2', '#a69c8d'], shade: '#675f56', edge: '#d9cfb9', grain: '#635c4f60' }, false),
  },
  slate: {
    seed: 6421, material: matte('#657c88', [1.4, 1.4], 0.84, 0.035),
    paint: shingles({ faces: ['#687e89', '#6e8791', '#566c7c', '#778e97'], shade: '#3d5664', edge: '#9cabb0', grain: '#354a6360' }, false),
  },
  stone: { seed: 3797, material: matte('#d3c1a9', [2.25, 1.75], 0.92, 0.046), paint: masonry(coral, 3, 4, 0.21) },
}

const portBlue = '#247caa'
const plaster: Recipe = {
  seed: 6679, material: matte('#faf1e2', [2.7, 2.3], 0.91, 0.014), paint: limePlaster('#faf4e6', '#b7ac9261'),
}
const limeInterior: Recipe = {
  seed: 6779, material: matte('#f2e5ce', [2.4, 2.4], 0.88, 0.012), paint: limePlaster('#f4ead9', '#b8a5835c'),
}
const blueTile: Recipe = { seed: 3499, material: matte(portBlue, [1.15, 0.45], 0.66, 0.024), paint: blueCoping }
const hullTimber: Recipe = { seed: 3581, material: matte('#b3aa97', [2.35, 1.6], 0.89, 0.037), paint: plankDeck(driftwood) }
const coralStone: Recipe = {
  seed: 1987, material: matte('#c6b399', [2.25, 2.65], 0.93, 0.058), paint: masonry(coral, 3, 6, 0.24),
}

const dungeonBasalt: StonePalette = {
  joint: '#1e2126', faces: ['#4b4e54', '#3b3d42', '#52565c', '#42454b'], edge: '#62666f', pore: '#1c1f2488',
}
function cavernStrata(base: string, ridge: string, crack: string): Painter {
  return (tile, rand) => {
    tile.rect(0, 0, tileSize, tileSize, [base, 128, 242])
    for (let row = 0; row < 7; row++) {
      const y0 = row * (tileSize / 7) + 18
      const phase = rand() * turn
      const pts: Point[] = Array.from({ length: 17 }, (_, i) => [
        (i / 16) * tileSize, y0 + Math.sin(i * 0.8 + phase) * 9 + Math.cos(i * 1.9 - phase) * 4,
      ])
      tile.stroke(pts, 4.4, [crack, 70, 250])
      tile.stroke(pts.map(([x, y]) => [x, y - 2.6]), 2, [ridge, 182, 226])
    }
    for (let i = 0; i < 24; i++) {
      const x = rand() * tileSize, y = rand() * tileSize
      tile.stroke([[x, y], [x + (rand() - 0.5) * 32, y + 18 + rand() * 36]], 2.1, [crack, 62, 252])
    }
    tile.grain(rand, 720, [ridge, 168, 228], [crack, 96, 250], 2.2)
  }
}
const dungeonWallCap: Recipe = {
  seed: 3911, material: matte('#363940', [1.8, 0.7], 0.92, 0.036), paint: masonry(dungeonBasalt, 3, 2, 0.16),
}
const cavernWallCap: Recipe = {
  seed: 3917, material: matte('#3e3832', [2.2, 1.1], 0.94, 0.044), paint: cavernStrata('#3e3832', '#524940', '#241f1b'),
}

const walls: Record<WallStyleKind, { exterior: Recipe; interior: Recipe; cap: Recipe; trimColor: string }> = {
  'plaster-timber': { exterior: plaster, interior: limeInterior, cap: blueTile, trimColor: portBlue },
  'tavern-masonry': {
    exterior: { seed: 2503, material: matte('#eeeade', [2.4, 2.5], 0.89, 0.028), paint: masonry(whitewash, 4, 7, 0.14) },
    interior: limeInterior, cap: blueTile, trimColor: portBlue,
  },
  'timber-cabin': { exterior: hullTimber, interior: surfaces['wood-floor'], cap: roofs['wood-shingle'], trimColor: '#938774' },
  'ruins-stone': { exterior: coralStone, interior: surfaces['stone-floor'], cap: roofs.stone, trimColor: '#c7b596' },
  'dungeon-stone': {
    exterior: { seed: 3923, material: matte('#4b4e54', [2.5, 2.5], 0.91, 0.056), paint: masonry(dungeonBasalt, 4, 5, 0.18) },
    interior: { seed: 3929, material: matte('#3b3d42', [2.5, 2.5], 0.92, 0.056), paint: masonry(dungeonBasalt, 4, 5, 0.18) },
    cap: dungeonWallCap, trimColor: '#363940',
  },
  'cavern-rock': {
    exterior: { seed: 3931, material: matte('#574e45', [2.8, 2.6], 0.94, 0.066), paint: cavernStrata('#574e45', '#6e6257', '#26211d') },
    interior: { seed: 3943, material: matte('#47413c', [2.8, 2.6], 0.94, 0.066), paint: cavernStrata('#47413c', '#5c5249', '#211d19') },
    cap: cavernWallCap, trimColor: '#413a34',
  },
}

function canvasContext(): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = tileSize
  return canvas.getContext('2d')
}

export function createOceanArchipelagoTextures() {
  const cache = new Map<Recipe, Channels>()

  function getMaterial(three: typeof THREE, recipe: Recipe): MaterialTriple<THREE.Texture> {
    const material: MaterialTriple<THREE.Texture> = { ...recipe.material }
    if (material.repeatMeters) material.repeatMeters = [...material.repeatMeters]
    if (typeof document === 'undefined') return material

    let channels = cache.get(recipe)
    if (!channels) {
      const albedo = canvasContext()
      if (!albedo) return material
      const bump = canvasContext()
      const roughness = canvasContext()
      if (!bump || !roughness) return material
      recipe.paint(new Tile([albedo, bump, roughness]), seededRandom(recipe.seed))
      const texture = (context: CanvasRenderingContext2D, colorSpace: THREE.ColorSpace): THREE.CanvasTexture => {
        const channel = new three.CanvasTexture(context.canvas)
        channel.wrapS = channel.wrapT = three.RepeatWrapping
        channel.colorSpace = colorSpace
        return channel
      }
      channels = {
        map: texture(albedo, three.SRGBColorSpace),
        bumpMap: texture(bump, three.NoColorSpace),
        roughnessMap: texture(roughness, three.NoColorSpace),
      }
      cache.set(recipe, channels)
    }
    return { ...material, ...channels, color: '#ffffff' }
  }

  return {
    getSurfaceMaterial: (three: typeof THREE, category: MaterialCategory) => getMaterial(three, surfaces[category]),
    getRoofMaterial: (three: typeof THREE, kind: RoofMaterialKind) => getMaterial(three, roofs[kind]),
    getWallMaterials(three: typeof THREE, style: WallStyleKind) {
      const { exterior, interior, cap, trimColor } = walls[style]
      return {
        exterior: getMaterial(three, exterior), interior: getMaterial(three, interior), cap: getMaterial(three, cap), trimColor,
      }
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
