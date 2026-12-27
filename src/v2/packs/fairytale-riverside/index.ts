import type * as THREE from 'three'
import {
  themePlanAppearance, type MaterialCategory, type MaterialTriple, type RoofMaterialKind, type ThemePack3D, type WallStyleKind,
} from '@sceneweave/core'
import { fairytaleAtmosphere } from './atmosphere.js'
import { buildFairytaleProp, fairytaleOverviewModels } from './props.js'

const id = 'fairytale-riverside'
const plan = themePlanAppearance(id)
const material = (color: string, roughness = .84, metalness = 0): MaterialTriple<THREE.Texture> => ({ color, roughness, metalness })
const surfaces: Record<MaterialCategory, string> = {
  'wood-floor': '#bb8a66', 'stone-floor': '#aa9fad', 'basalt-floor': '#777587', 'dirt-floor': '#a78572',
  'ground-grass': '#86a858', 'ground-moss': '#729758', 'ground-loam': '#9e765d', 'ground-gravel': '#b7a185',
  'ground-rock': '#88869e', 'water-stream': '#4f8bb1', 'path-gravel': '#d2b78e', 'path-cobble': '#a89db0', 'bridge-timber': '#b27e62',
}
const wallColors: Record<WallStyleKind, string> = {
  'tavern-masonry': '#e7caa9', 'plaster-timber': '#e8d9be', 'ruins-stone': '#a9a4bb', 'timber-cabin': '#ba8773',
  'dungeon-stone': '#4a4d57', 'cavern-rock': '#5c5761',
}
const roofColors: Record<RoofMaterialKind, string> = {
  terracotta: plan.roof.clay, slate: plan.roof.slate, 'wood-shingle': plan.roof.ochre, thatch: '#b7a060', stone: plan.stone,
}
const cottages = ['#e9d4ad', '#e9b6a1', '#cecfaa', '#c6cedd'] as const

// The plan staggers eight rows of 25 cm stones per two-metre tile. Keep
// mortar, stone and relief in one repeat even at perpendicular crossings.
function cobbledStreet(three: typeof THREE): MaterialTriple<THREE.Texture> {
  const [, shade, light] = plan.surfaces!['path-cobble']!
  const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
  const dark = rgb(shade), bright = rgb(light)
  const size = 256, cell = size / 8
  const color = new Uint8ClampedArray(size * size * 4), relief = new Uint8ClampedArray(color.length)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const row = Math.floor(y / cell)
    const u = (x + (row % 2) * cell / 2) % size
    const dx = Math.abs(u % cell + .5 - cell / 2), dy = Math.abs(y % cell + .5 - cell / 2)
    const corner = Math.hypot(Math.max(0, dx - 11), Math.max(0, dy - 11))
    const slope = Math.max(0, Math.min(1, (4.4 - corner) / 2.5))
    const tint = .44 + ((row * 7 + Math.floor(u / cell) * 3) % 6) * .08
    const i = (y * size + x) * 4
    for (let c = 0; c < 3; c++) {
      color[i + c] = dark[c] + (bright[c] - dark[c]) * tint * slope
      relief[i + c] = 48 + slope * (142 + 36 * tint)
    }
    color[i + 3] = relief[i + 3] = 255
  }
  function texture(data: Uint8ClampedArray, colorSpace: THREE.ColorSpace) {
    const map = new three.DataTexture(data, size, size)
    map.colorSpace = colorSpace
    map.wrapS = map.wrapT = three.RepeatWrapping
    map.magFilter = three.LinearFilter
    map.minFilter = three.LinearMipmapLinearFilter
    map.generateMipmaps = true
    map.anisotropy = 4
    map.needsUpdate = true
    return map
  }
  return { ...material('#ffffff', .9), map: texture(color, three.SRGBColorSpace), bumpMap: texture(relief, three.NoColorSpace),
    repeatMeters: [2, 2], bumpScale: .014 }
}

function makeDataTexture(three: typeof THREE, data: Uint8ClampedArray, size: number, colorSpace: THREE.ColorSpace) {
  const map = new three.DataTexture(data, size, size)
  map.colorSpace = colorSpace
  map.wrapS = map.wrapT = three.RepeatWrapping
  map.magFilter = three.LinearFilter
  map.minFilter = three.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.anisotropy = 4
  map.needsUpdate = true
  return map
}

function tileHash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ seed
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  return ((h ^ (h >>> 13)) >>> 0) / 0xffffffff
}

function dungeonStoneWall(three: typeof THREE): MaterialTriple<THREE.Texture> {
  const size = 256, rows = 6, cols = 4
  const rowH = size / rows, colW = size / cols
  const color = new Uint8ClampedArray(size * size * 4)
  const relief = new Uint8ClampedArray(color.length)
  const rough = new Uint8ClampedArray(color.length)
  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / rowH)
    const ry = (y % rowH) / rowH
    const mossBase = Math.max(0, 1 - y / 72)
    for (let x = 0; x < size; x++) {
      const shifted = (x + (row % 2) * colW * 0.5) % size
      const col = Math.floor(shifted / colW)
      const rx = (shifted % colW) / colW
      const edge = Math.min(rx, 1 - rx, ry * 0.85, (1 - ry) * 0.85)
      const chisel = (tileHash(x, y, 913) - 0.5) * 14 + Math.sin(x * 0.25 + row * 1.9) * 4
      const stoneShade = (tileHash(col, row, 421) - 0.5) * 26
      const inStone = edge > 0.045 ? Math.min(1, (edge - 0.045) / 0.055) : 0
      const damp = mossBase * (0.35 + tileHash(Math.floor(x / 8), Math.floor(y / 8), 701) * 0.65)
      const i = (y * size + x) * 4
      const rBase = 34 + inStone * (44 + stoneShade + chisel)
      const gBase = 36 + inStone * (46 + stoneShade + chisel)
      const bBase = 41 + inStone * (52 + stoneShade + chisel)
      color[i] = Math.max(0, Math.min(255, rBase * (1 - damp * 0.35) + 56 * damp * 0.35))
      color[i + 1] = Math.max(0, Math.min(255, gBase * (1 - damp * 0.35) + 74 * damp * 0.35))
      color[i + 2] = Math.max(0, Math.min(255, bBase * (1 - damp * 0.35) + 52 * damp * 0.35))
      const hVal = Math.max(0, Math.min(255, 48 + inStone * (132 + chisel * 1.4)))
      const rgVal = Math.max(0, Math.min(255, 240 - inStone * 14 + damp * 10 + (tileHash(x, y, 509) - 0.5) * 16))
      relief[i] = relief[i + 1] = relief[i + 2] = hVal
      rough[i] = rough[i + 1] = rough[i + 2] = rgVal
      color[i + 3] = relief[i + 3] = rough[i + 3] = 255
    }
  }
  return {
    ...material('#ffffff', 0.91),
    map: makeDataTexture(three, color, size, three.SRGBColorSpace),
    bumpMap: makeDataTexture(three, relief, size, three.NoColorSpace),
    roughnessMap: makeDataTexture(three, rough, size, three.NoColorSpace),
    repeatMeters: [2.6, 2.5], bumpScale: 0.029,
  }
}

function cavernRockWall(three: typeof THREE): MaterialTriple<THREE.Texture> {
  const size = 256
  const color = new Uint8ClampedArray(size * size * 4)
  const relief = new Uint8ClampedArray(color.length)
  const rough = new Uint8ClampedArray(color.length)
  for (let y = 0; y < size; y++) {
    const v = y / size
    const mossBase = Math.max(0, 1 - y / 68)
    for (let x = 0; x < size; x++) {
      const u = x / size
      const warp = Math.sin(u * Math.PI * 4) * 0.06 + Math.cos(v * Math.PI * 6 - u * Math.PI * 2) * 0.04
      const strata = Math.sin((v + warp) * Math.PI * 10) * 18 + Math.cos((u * 2 + v) * Math.PI * 6) * 10
      const crackField = Math.abs(Math.sin((u * 3 - v * 2 + warp * 2) * Math.PI * 2))
      const crack = crackField < 0.08 ? 1 - crackField / 0.08 : 0
      const grain = (tileHash(x, y, 811) - 0.5) * 18
      const damp = mossBase * (0.28 + tileHash(Math.floor(x / 6), Math.floor(y / 6), 317) * 0.55)
      const i = (y * size + x) * 4
      const rBase = 92 + strata + grain - crack * 44
      const gBase = 86 + strata * 0.94 + grain - crack * 42
      const bBase = 96 + strata * 1.02 + grain - crack * 40
      color[i] = Math.max(0, Math.min(255, rBase * (1 - damp * 0.3) + 64 * damp * 0.3))
      color[i + 1] = Math.max(0, Math.min(255, gBase * (1 - damp * 0.3) + 84 * damp * 0.3))
      color[i + 2] = Math.max(0, Math.min(255, bBase * (1 - damp * 0.3) + 62 * damp * 0.3))
      const hVal = Math.max(0, Math.min(255, 134 + strata * 1.8 + grain * 1.4 - crack * 86))
      const rgVal = Math.max(0, Math.min(255, 238 + crack * 14 + grain * 0.6))
      relief[i] = relief[i + 1] = relief[i + 2] = hVal
      rough[i] = rough[i + 1] = rough[i + 2] = rgVal
      color[i + 3] = relief[i + 3] = rough[i + 3] = 255
    }
  }
  return {
    ...material('#ffffff', 0.94),
    map: makeDataTexture(three, color, size, three.SRGBColorSpace),
    bumpMap: makeDataTexture(three, relief, size, three.NoColorSpace),
    roughnessMap: makeDataTexture(three, rough, size, three.NoColorSpace),
    repeatMeters: [2.9, 2.6], bumpScale: 0.036,
  }
}

export function createFairytaleRiversidePack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  let paving: MaterialTriple<THREE.Texture> | undefined
  let dungeonWall: MaterialTriple<THREE.Texture> | undefined
  let cavernWall: MaterialTriple<THREE.Texture> | undefined
  return {
    id,
    name: '童话',
    description: '彩树、石塔、陶瓦与溪坡木桥',
    getAtmosphere: fairytaleAtmosphere,
    fluidStyle: {
      shallow: '#7cc6c6', deep: '#4189ad', foam: '#ecfaf2',
      stone: ['#9d8da9', '#b3a6ba', '#d5b9ad'], foliage: ['#70974f', '#a87e9a', '#89a459'],
    },
    getSurfaceMaterial: (_three, category) => material(plan.surfaces?.[category]?.[0] ?? surfaces[category]),
    getTownGroundMaterial: (three, category) => category === 'path-cobble' ? paving ??= cobbledStreet(three) : undefined,
    getRoofMaterial: (_three, kind) => material(roofColors[kind], .69),
    getWallMaterials: (three, style) => {
      if (style === 'dungeon-stone') {
        const tex = dungeonWall ??= dungeonStoneWall(three)
        return { exterior: tex, interior: tex, cap: material('#3b3d46', .92), trimColor: '#363942' }
      }
      if (style === 'cavern-rock') {
        const tex = cavernWall ??= cavernRockWall(three)
        return { exterior: tex, interior: tex, cap: material('#4a4550', .94), trimColor: '#433e48' }
      }
      return {
        exterior: material(wallColors[style]), interior: material('#ead8b7'), cap: material('#9b91a1'), trimColor: '#784c51',
      }
    },
    getFacadeStyle: style => {
      if (style === 'cavern-rock') {
        return { baseWeathering: { stainColor: '#3b3741', mossColor: '#4c5f46', patchesPerMeter: 0.65 } }
      }
      if (style === 'dungeon-stone') {
        return {
          corner: { kind: 'quoins', color: '#474a54', widthMm: 260, reliefMm: 46 },
          baseWeathering: { stainColor: '#30333c', mossColor: '#485b42', patchesPerMeter: 0.68 },
        }
      }
      return {
        corner: { kind: style === 'ruins-stone' ? 'quoins' : 'post', color: style === 'ruins-stone' ? '#d6cbd5' : '#88534d', widthMm: 200, reliefMm: 43 },
      }
    },
    getTownFrontageStyle: () => ({
      windowStyle: 'medieval-mullion', storeyTrim: 'timber-beam', cornerStyle: 'timber-post',
      terraceRailing: 'timber-post-rail', stairhouseStyle: 'pitched-timber',
      groundDadoHeightMm: 680, roofTrimColor: '#673f43', minRoofPitchDeg: 43, extraRoofOverhangMm: 10,
    }),
    getTownMaterials: (_three, style, tone, context) => ({
      wall: material(wallColors[style]),
      upperWall: material(style === 'ruins-stone' ? '#c5bed0' : cottages[(context?.variant ?? 0) % cottages.length]),
      roof: material(plan.roof[tone], .68),
      terrace: material('#aca1ad'), groundDado: material('#a99eb0'),
      trimColor: '#785356', sillColor: '#e8cba7', doorColor: '#6c4860', glassColor: '#83b7c6',
      ironColor: '#576171', beamColor: '#85594e',
    }),
    getBridgeStyle: () => ({ railingStyle: 'standard', railingColor: plan.bridgeRails, stoneAbutments: true, abutmentColor: '#a292a9', plankToneSpread: .18 }),
    getRelationStyle: () => ({
      architecture: 'hearth', bridge: 'plank', gate: 'voussoir', pier: 'timber', fitting: 'forged',
      frame: '#875646', panel: plan.wood, accent: '#ba6958', trim: '#6b494e',
      light: plan.lamp, foliage: '#9faf6d', foam: '#e3f9e2',
    }),
    renderRecipe: {
      roof: { widthMm: 265, courseMm: 225, archMm: 48, tintSpread: .13, profile: 'clay' },
      surface: {
        wall: { relief: .30, staining: .10, moss: .08, importedWeight: 0 },
        stone: { relief: .55, staining: .27, moss: .38, importedWeight: 0 },
        wood: { relief: .31, staining: .22, moss: .19, importedWeight: 0 },
        roof: { relief: .48, staining: .11, moss: .06, importedWeight: 0 },
        terrain: { relief: .44, staining: .29, moss: .48, importedWeight: 0 },
      },
      light: { warmTint: plan.lamp, halo: .38 },
      water: { reflection: .68, ripple: .32 },
      air: { plumeTint: '#ded3df', moteTint: '#efe6a5', moteDensity: .34, motes: 'firefly' },
      canopy: { leafTint: '#b2c188', density: .83 },
      grade: { coolAmbient: '#bdd4ff', warmSun: '#fff3ce', ambientOcclusion: .30 },
    },
    buildProp: buildFairytaleProp,
    overviewModels: fairytaleOverviewModels,
    disposeTextures() {
      for (const tex of [paving, dungeonWall, cavernWall]) {
        tex?.map?.dispose()
        tex?.bumpMap?.dispose()
        tex?.roughnessMap?.dispose()
      }
      paving = dungeonWall = cavernWall = undefined
    },
  }
}
