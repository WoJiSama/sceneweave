import type * as THREE from 'three'
import type { MaterialCategory, MaterialTriple, RoofMaterialKind, WallStyleKind } from '@sceneweave/core'

const tileSize = 256

type Finish = readonly [color: string, relief: number, roughness: number]
type Point = readonly [x: number, y: number]
type Random = () => number
type Channels = Required<Pick<MaterialTriple<THREE.Texture>, 'map' | 'bumpMap' | 'roughnessMap'>>

interface Recipe {
  seed: number
  material: MaterialTriple<never>
  paint: (tile: Tile, rand: Random) => void
}

function gray(byte: number): string {
  return `rgb(${byte}, ${byte}, ${byte})`
}

class Tile {
  constructor(readonly contexts: readonly [CanvasRenderingContext2D, CanvasRenderingContext2D, CanvasRenderingContext2D]) {}

  get color(): CanvasRenderingContext2D {
    return this.contexts[0]
  }

  private paint([color, relief, roughness]: Finish, draw: (context: CanvasRenderingContext2D) => void): void {
    const colors = [color, gray(relief), gray(roughness)]
    this.contexts.forEach((context, index) => {
      context.fillStyle = context.strokeStyle = colors[index]
      draw(context)
    })
  }

  rect(x: number, y: number, width: number, height: number, finish: Finish): void {
    this.paint(finish, context => context.fillRect(x, y, width, height))
  }

  ellipse(x: number, y: number, radiusX: number, radiusY: number, finish: Finish): void {
    this.paint(finish, context => {
      context.beginPath()
      context.ellipse(x, y, radiusX, radiusY, 0, 0, Math.PI * 2)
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

  stroke([first, ...rest]: readonly Point[], width: number, finish: Finish): void {
    this.paint(finish, context => {
      context.beginPath()
      context.moveTo(...first)
      for (const point of rest) context.lineTo(...point)
      context.lineWidth = width
      context.stroke()
    })
  }

  grain(rand: Random, count: number, stretch = 1): void {
    for (let i = 0; i < count; i++) {
      const x = Math.floor(rand() * tileSize)
      const y = Math.floor(rand() * tileSize)
      const length = Math.min(tileSize - x, (1 + rand() * 2) * stretch)
      const light = rand() > 0.52
      this.rect(x, y, length, 0.8, light
        ? ['#c6d6da12', 132, 158] : ['#0a151e22', 111, 113])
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

function bolt(tile: Tile, x: number, y: number, radius = 2): void {
  tile.ellipse(x, y, radius + 0.7, radius + 0.7, ['#1e292f', 85, 176])
  tile.ellipse(x - 0.35, y - 0.45, radius, radius, ['#77848b', 196, 102])
  tile.rect(x - radius * 0.6, y - 0.35, radius, 0.7, ['#29353e', 130, 139])
}

function deckplates(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#1e2931', 74, 170])
  const panels = ['#4b5961', '#41515c', '#44515a', '#505c62']
  for (let y = 0; y < tileSize; y += 128) {
    for (let x = 0; x < tileSize; x += 128) {
      tile.rect(x + 2, y + 2, 124, 124, [panels[(x / 128) + (y / 64)], 145, 113])
      tile.rect(x + 3, y + 3, 122, 1, ['#71818a', 171, 88])
      tile.rect(x + 3, y + 124, 122, 1, ['#2a3840', 97, 149])
      for (const dx of [8, 64, 120]) {
        for (const dy of [8, 120]) bolt(tile, x + dx, y + dy, 1.8)
      }
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 6; col++) {
          const cx = x + 13 + col * 19 + (row % 2) * 5
          const cy = y + 20 + row * 22
          const direction = (row + col) % 2 === 0 ? 1 : -1
          tile.polygon([[cx - 5, cy - 3 * direction], [cx + direction, cy - 2], [cx + 5, cy + 3 * direction], [cx - direction, cy + 2]], ['#60717a', 169, 101])
        }
      }
    }
  }
  tile.grain(rand, 1100, 3.5)
}

function grating(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#172329', 26, 204])
  for (let y = 8; y < tileSize; y += 32) {
    tile.rect(0, y, tileSize, 8, ['#263b45', 69, 157])
    tile.rect(0, y + 2, tileSize, 2, ['#304853', 82, 130])
  }
  for (let x = 1; x < tileSize; x += 16) {
    tile.rect(x, 0, 5, tileSize, ['#485862', 182, 120])
    tile.rect(x, 0, 1, tileSize, ['#7a929e', 218, 99])
  }
  for (const y of [0, 124, 248]) {
    tile.rect(0, y, tileSize, 8, ['#3a474f', 191, 123])
    for (let x = 12; x < tileSize; x += 32) bolt(tile, x, y + 4, 1.5)
  }
  tile.grain(rand, 420, 1.3)
}

function paving(tile: Tile, rand: Random, apron: boolean): void {
  tile.rect(0, 0, tileSize, tileSize, apron ? ['#414c50', 124, 164] : ['#373e43', 122, 181])
  tile.rect(0, 0, tileSize, 2, ['#222b32', 86, 139])
  tile.rect(126, 0, 3, tileSize, ['#232f35', 84, 144])
  for (let i = 0; i < 9; i++) {
    const x = 30 + rand() * 196
    const y = 12 + rand() * 232
    const radius = 8 + rand() * 19
    tile.ellipse(x, y, radius, radius * 0.39, ['#25344169', 116, 106])
    tile.ellipse(x + radius * 0.14, y, radius * 0.84, radius * 0.27, ['#1d2b3764', 109, 61])
    tile.ellipse(x, y - radius * 0.13, radius * 0.52, 0.8, ['#91a3a336', 117, 72])
  }
  if (apron) {
    tile.rect(0, 125, tileSize, 6, ['#283b3d', 92, 132])
    tile.rect(0, 128, tileSize, 1.6, ['#41675f', 119, 118])
    for (let x = 4; x < tileSize; x += 12) {
      tile.rect(x, 126, 6, 3, ['#172a30', 62, 135])
      tile.ellipse(x + 3, 132 + rand() * 2, 2 + rand() * 2, 1.4, ['#3e544b', 128, 183])
    }
  }
  tile.grain(rand, 1400)
}

function walkway(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#35434c', 141, 134])
  for (const y of [0, 236]) {
    tile.rect(0, y, tileSize, 20, ['#b59a46', 151, 145])
    for (let x = 0; x < tileSize; x += 32) {
      const right = y === 0
      const a = right ? x + 4 : x + 16
      const b = right ? x + 16 : x + 4
      tile.polygon([[a, y], [a + 12, y], [b + 12, y + 20], [b, y + 20]], ['#253039', 150, 162])
    }
  }
  for (const y of [29, 214]) {
    tile.rect(0, y, tileSize, 13, ['#202a30', 54, 170])
    tile.rect(0, y + 3, tileSize, 2, ['#466166', 114, 108])
    tile.rect(0, y + 8, tileSize, 2, ['#594f3e', 120, 133])
    for (let x = 0; x < tileSize; x += 32) {
      tile.rect(x + 2, y - 1, 4, 15, ['#63747b', 173, 108])
    }
  }
  for (let x = 0; x < tileSize; x += 64) {
    tile.rect(x, 50, 2, 156, ['#232f37', 81, 160])
    for (const y of [55, 201]) bolt(tile, x + 8, y)
  }
  tile.grain(rand, 770, 2.1)
}

function seawall(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#5d6667', 143, 196])
  for (let x = 0; x < tileSize; x += 32) {
    tile.rect(x, 0, 8, tileSize, ['#3a484e', 73, 183])
    tile.rect(x + 8, 0, 4, tileSize, ['#737f80', 164, 184])
    for (let i = 0; i < 4; i++) {
      tile.rect(x + 12 + rand() * 19, 0, 1, tileSize, ['#14293128', 138, 189])
    }
    for (const y of [32, 156]) tile.ellipse(x + 20, y, 2.5, 2.2, ['#333e42', 88, 175])
  }
  tile.rect(0, 216, tileSize, 22, ['#4052526c', 131, 155])
  tile.grain(rand, 1600)
}

function coolant(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#112c3b', 115, 83])
  for (let row = 0; row < 6; row++) {
    const phase = rand() * Math.PI * 2
    const ripple: Point[] = []
    const reflection: Point[] = []
    for (let x = -4; x <= tileSize + 4; x += 4) {
      const angle = x / tileSize * Math.PI * 2
      const y = 27 + row * 41 + Math.sin(angle * 2 + phase) * 9 + Math.cos(angle * 3) * 4
      ripple.push([x, y])
      if (x > 28 && x < 214) reflection.push([x, y - 4 + Math.sin(angle * 3 + phase) * 1.5])
    }
    tile.stroke(ripple, 11, ['#184454', 129, 69])
    tile.stroke(ripple, 4, ['#237483', 161, 58])
    tile.stroke(ripple, 1.15, ['#5cbac0', 177, 49])
    tile.stroke(reflection, 0.85, ['#34818b', 146, 60])
  }
  tile.grain(rand, 240, 2.5)
}

function bridgeDeck(tile: Tile, rand: Random): void {
  tile.rect(0, 0, tileSize, tileSize, ['#293840', 86, 148])
  for (let y = 0; y < tileSize; y += 32) {
    tile.rect(18, y + 2, 220, 28, ['#455660', 142, 121])
    tile.rect(18, y + 7, 220, 5, ['#627782', 178, 107])
    tile.rect(18, y + 12, 220, 2, ['#303e45', 107, 144])
    for (const x of [8, 248]) {
      tile.rect(x - 8, y + 1, 16, 30, ['#4d5760', 173, 130])
      tile.rect(x - 6, y + 4, 3, 11, ['#9d863c', 170, 150])
      bolt(tile, x, y + 22, 2.4)
    }
  }
  tile.grain(rand, 830, 1.8)
}

const deck: Recipe = {
  seed: 62491, material: { color: '#4a5963', roughness: 0.61, metalness: 0.62, bumpScale: 0.035, repeatMeters: [2, 2] }, paint: deckplates,
}
const tarmac: Recipe = {
  seed: 83237, material: { color: '#383f44', roughness: 0.59, metalness: 0.16, bumpScale: 0.033, repeatMeters: [3, 3] },
  paint: (tile, rand) => paving(tile, rand, false),
}
const apron: Recipe = {
  seed: 14219, material: { color: '#414e51', roughness: 0.55, metalness: 0.14, bumpScale: 0.033, repeatMeters: [3.2, 3.2] },
  paint: (tile, rand) => paving(tile, rand, true),
}
const safety: Recipe = {
  seed: 62911, material: { color: '#51534b', roughness: 0.65, metalness: 0.44, bumpScale: 0.039, repeatMeters: [1.8, 1.2] }, paint: walkway,
}

const surfaceRecipes: Record<MaterialCategory, Recipe> = {
  'wood-floor': deck,
  'stone-floor': deck,
  'basalt-floor': {
    seed: 51973, material: { color: '#34444e', roughness: 0.68, metalness: 0.59, bumpScale: 0.055, repeatMeters: [1.45, 1.45] }, paint: grating,
  },
  'dirt-floor': tarmac,
  'ground-loam': tarmac,
  'ground-grass': apron,
  'ground-moss': apron,
  'ground-gravel': safety,
  'path-gravel': safety,
  'path-cobble': safety,
  'ground-rock': {
    seed: 20183, material: { color: '#535e61', roughness: 0.83, metalness: 0.09, bumpScale: 0.052, repeatMeters: [2.4, 2.8] }, paint: seawall,
  },
  'water-stream': {
    seed: 51493,
    material: {
      color: '#153d49', roughness: 0.24, metalness: 0.14, bumpScale: 0.033, repeatMeters: [3.4, 2.6],
      transparent: true, opacity: 0.88, emissive: '#0e4c58', emissiveIntensity: 0.35,
    },
    paint: coolant,
  },
  'bridge-timber': {
    seed: 87107, material: { color: '#465660', roughness: 0.57, metalness: 0.6, bumpScale: 0.046, repeatMeters: [2.3, 1.7] }, paint: bridgeDeck,
  },
}

interface PanelColors {
  face: string
  shade: string
  rib: string
  edge: string
}

function ventilation(tile: Tile, x: number, y: number): void {
  tile.rect(x - 2, y + 3, 54, 40, ['#1a252e', 76, 157])
  tile.rect(x, y, 48, 38, ['#38464f', 188, 128])
  tile.rect(x + 2, y + 2, 44, 2, ['#71848b', 202, 111])
  tile.rect(x + 6, y + 7, 36, 24, ['#1e2a31', 119, 150])
  for (let dy = 9; dy < 31; dy += 4) tile.rect(x + 8, y + dy, 32, 1.5, ['#657982', 192, 123])
  bolt(tile, x + 4, y + 4, 1.4)
  bolt(tile, x + 44, y + 34, 1.4)
}

function roofRecipe(seed: number, colors: PanelColors, metalness: number): Recipe {
  return {
    seed,
    material: { color: colors.face, roughness: 0.63, metalness, bumpScale: 0.053, repeatMeters: [2.4, 2.6] },
    paint(tile, rand) {
      tile.rect(0, 0, tileSize, tileSize, [colors.face, 128, 131])
      for (let x = 0; x < tileSize; x += 16) {
        tile.rect(x, 0, 4, tileSize, [colors.shade, 90, 157])
        tile.rect(x + 4, 0, 3, tileSize, [colors.rib, 188, 110])
        tile.rect(x + 5, 0, 1, tileSize, [colors.edge, 208, 101])
        tile.rect(x + 9, 0, 2 + rand() * 3, tileSize, ['#16232c36', 124, 157])
      }
      for (const y of [0, 128]) {
        tile.rect(0, y, tileSize, 3, [colors.shade, 82, 147])
        for (let x = 10; x < tileSize; x += 32) bolt(tile, x, y + 6, 1.6)
      }
      ventilation(tile, 49, 47)
      ventilation(tile, 153, 169)
      tile.grain(rand, 900, 1.8)
    },
  }
}

const gunmetalRoof = roofRecipe(69317, { face: '#46545e', shade: '#28353e', rib: '#596f7b', edge: '#82909a' }, 0.65)
const oxideRoof = roofRecipe(49603, { face: '#674941', shade: '#3c3030', rib: '#895e4d', edge: '#a2715b' }, 0.51)
const compositeRoof = roofRecipe(70717, { face: '#414f55', shade: '#273337', rib: '#56666a', edge: '#748386' }, 0.38)

const roofRecipes: Record<RoofMaterialKind, Recipe> = {
  slate: gunmetalRoof,
  stone: gunmetalRoof,
  terracotta: oxideRoof,
  'wood-shingle': compositeRoof,
  thatch: compositeRoof,
}

function conduit(tile: Tile, y: number, kind: 'cyan' | 'amber'): void {
  tile.rect(0, y, tileSize, 12, ['#233038', 76, 161])
  tile.rect(0, y + 10, tileSize, 2, ['#61717a', 138, 131])
  for (let x = 6; x < tileSize; x += 64) {
    const color = kind === 'cyan' ? '#3f858c' : '#986236'
    const core = kind === 'cyan' ? '#82e5e5' : '#f2bd6d'
    tile.rect(x, y + 2, 50, 7, [color, 90, 97])
    tile.rect(x + 2, y + 4, 46, 2, [core, 113, 80])
    tile.rect(x + 52, y + 1, 5, 9, ['#4e5e66', 154, 136])
  }
}

function wallRecipe(seed: number, metal: boolean, interior: boolean, light: 'cyan' | 'amber'): Recipe {
  const face = metal ? (interior ? '#516067' : '#384852') : (interior ? '#6b7272' : '#515d61')
  return {
    seed,
    material: {
      color: face, roughness: metal ? 0.63 : 0.83, metalness: metal ? 0.56 : 0.16,
      bumpScale: metal ? 0.045 : 0.034, repeatMeters: [2.2, 2.55],
    },
    paint(tile, rand) {
      tile.rect(0, 0, tileSize, tileSize, ['#27343d', 85, 170])
      for (const x of [0, 128]) {
        tile.rect(x + 2, 4, 124, 248, [face, 139, metal ? 127 : 181])
        if (metal) {
          for (let rib = x + 12; rib < x + 117; rib += 13) {
            tile.rect(rib, 12, 5, 232, ['#2e3c45', 99, 157])
            tile.rect(rib + 5, 12, 2, 232, ['#697d87', 178, 112])
          }
        } else {
          tile.rect(x + 4, 123, 120, 2, ['#38474e', 97, 173])
          for (const dx of [22, 106]) {
            for (const y of [31, 145, 221]) tile.ellipse(x + dx, y, 2.5, 2.5, ['#364349', 85, 181])
          }
        }
        for (const dx of [8, 120]) {
          for (const y of [14, 240]) bolt(tile, x + dx, y, 2)
        }
      }
      tile.grain(rand, metal ? 740 : 1390, metal ? 2.4 : 1)
      conduit(tile, 80, light)
      conduit(tile, 193, light === 'cyan' ? 'amber' : 'cyan')
    },
  }
}

const coping: Recipe = {
  seed: 84211,
  material: { color: '#2b3946', roughness: 0.59, metalness: 0.65, bumpScale: 0.029, repeatMeters: [1.8, 0.55] },
  paint(tile, rand) {
    tile.rect(0, 0, tileSize, tileSize, ['#455764', 148, 128])
    for (const y of [0, 228]) {
      tile.rect(0, y, tileSize, 28, ['#2b3946', 123, 148])
      tile.rect(0, y + 11, tileSize, 3, ['#657784', 165, 109])
      for (let x = 12; x < tileSize; x += 32) bolt(tile, x, y + 20)
    }
    for (const x of [0, 128]) tile.rect(x, 28, 3, 200, ['#243440', 89, 163])
    tile.grain(rand, 680, 3)
  },
}

function dungeonStoneRecipe(seed: number, tones: readonly string[]): Recipe {
  return {
    seed,
    material: { color: tones[0], roughness: 0.91, metalness: 0, bumpScale: 0.046, repeatMeters: [2.5, 2.5] },
    paint(tile, rand) {
      tile.rect(0, 0, tileSize, tileSize, ['#1f2125', 66, 250])
      const w = 64, h = 51.2
      for (let row = 0; row < 5; row++) {
        const y = row * h
        const shift = (row % 2) * 32
        for (let col = -1; col <= 4; col++) {
          const x = col * w - shift
          const tone = tones[Math.floor(rand() * tones.length)]
          tile.rect(x + 2, y + 2, w - 4, h - 4, [tone, 146, 232])
          tile.rect(x + 3, y + 2, w - 6, 2, ['#666a73', 176, 214])
          tile.rect(x + 3, y + h - 4, w - 6, 2, ['#1e2024', 96, 246])
        }
      }
      for (let i = 0; i < 160; i++) {
        const mx = rand() * tileSize, my = tileSize - rand() * 68
        tile.ellipse(mx, my, 4 + rand() * 5, 2 + rand() * 3, ['#405036', 142, 246])
      }
      tile.grain(rand, 1200, 1.5)
    },
  }
}

function cavernRockRecipe(seed: number, base: string, ridge: string, crack: string): Recipe {
  return {
    seed,
    material: { color: base, roughness: 0.94, metalness: 0, bumpScale: 0.056, repeatMeters: [2.8, 2.6] },
    paint(tile, rand) {
      tile.rect(0, 0, tileSize, tileSize, [base, 128, 242])
      for (let row = 0; row < 7; row++) {
        const y0 = row * (tileSize / 7) + 18
        const phase = rand() * Math.PI * 2
        const pts: Point[] = Array.from({ length: 17 }, (_, i) => [
          (i / 16) * tileSize, y0 + Math.sin(i * 0.8 + phase) * 9 + Math.cos(i * 1.9 - phase) * 4,
        ])
        tile.stroke(pts, 4.4, [crack, 70, 250])
        tile.stroke(pts.map(([x, y]) => [x, y - 2.6]), 2, [ridge, 184, 224])
      }
      for (let i = 0; i < 24; i++) {
        const x = rand() * tileSize, y = rand() * tileSize
        tile.stroke([[x, y], [x + (rand() - 0.5) * 32, y + 18 + rand() * 36]], 2.1, [crack, 62, 252])
      }
      tile.grain(rand, 1400, 2.2)
    },
  }
}

const dungeonStoneCap = dungeonStoneRecipe(84221, ['#373a40', '#41444b', '#303339'])
const cavernRockCap = cavernRockRecipe(84229, '#3e3832', '#524940', '#241f1b')

const wallRecipes: Record<WallStyleKind, { exterior: Recipe; interior: Recipe; cap?: Recipe }> = {
  'tavern-masonry': { exterior: wallRecipe(44101, false, false, 'cyan'), interior: wallRecipe(47123, true, true, 'amber') },
  'timber-cabin': { exterior: wallRecipe(52631, true, false, 'amber'), interior: wallRecipe(91213, true, true, 'cyan') },
  'ruins-stone': { exterior: wallRecipe(81611, false, false, 'amber'), interior: wallRecipe(25633, false, true, 'cyan') },
  'plaster-timber': { exterior: wallRecipe(65119, true, false, 'cyan'), interior: wallRecipe(38707, false, true, 'amber') },
  'dungeon-stone': {
    exterior: dungeonStoneRecipe(84231, ['#4b4e54', '#3b3d42', '#52565c', '#42454b']),
    interior: dungeonStoneRecipe(84233, ['#3b3d42', '#35383e', '#464a51', '#3d4046']),
    cap: dungeonStoneCap,
  },
  'cavern-rock': {
    exterior: cavernRockRecipe(84241, '#574e45', '#6e6257', '#26211d'),
    interior: cavernRockRecipe(84243, '#47413c', '#5c5249', '#211d19'),
    cap: cavernRockCap,
  },
}

function createContext(): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = tileSize
  return canvas.getContext('2d')
}

export function createCyberpunkTextures() {
  const cache = new Map<Recipe, Channels>()

  function getMaterial(three: typeof THREE, recipe: Recipe): MaterialTriple<THREE.Texture> {
    const material: MaterialTriple<THREE.Texture> = { ...recipe.material }
    if (material.repeatMeters) material.repeatMeters = [...material.repeatMeters]
    if (typeof document === 'undefined') return material
    let channels = cache.get(recipe)
    if (!channels) {
      const color = createContext()
      const relief = createContext()
      const roughness = createContext()
      if (!color || !relief || !roughness) return material
      recipe.paint(new Tile([color, relief, roughness]), seededRandom(recipe.seed))
      const texture = (context: CanvasRenderingContext2D, colorSpace: THREE.ColorSpace) => {
        const result = new three.CanvasTexture(context.canvas)
        result.wrapS = result.wrapT = three.RepeatWrapping
        result.colorSpace = colorSpace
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
    getSurfaceMaterial: (three: typeof THREE, category: MaterialCategory) => getMaterial(three, surfaceRecipes[category]),
    getRoofMaterial: (three: typeof THREE, kind: RoofMaterialKind) => getMaterial(three, roofRecipes[kind]),
    getWallMaterials(three: typeof THREE, style: WallStyleKind) {
      const recipes = wallRecipes[style]
      const cap = recipes.cap ?? coping
      return {
        exterior: getMaterial(three, recipes.exterior),
        interior: getMaterial(three, recipes.interior),
        cap: getMaterial(three, cap),
        trimColor: cap.material.color,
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
