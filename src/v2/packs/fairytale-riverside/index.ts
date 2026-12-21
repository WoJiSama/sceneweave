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

export function createFairytaleRiversidePack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  let paving: MaterialTriple<THREE.Texture> | undefined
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
    getWallMaterials: (_three, style) => ({
      exterior: material(wallColors[style]), interior: material('#ead8b7'), cap: material('#9b91a1'), trimColor: '#784c51',
    }),
    getFacadeStyle: style => ({
      corner: { kind: style === 'ruins-stone' ? 'quoins' : 'post', color: style === 'ruins-stone' ? '#d6cbd5' : '#88534d', widthMm: 200, reliefMm: 43 },
    }),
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
      paving?.map?.dispose()
      paving?.bumpMap?.dispose()
      paving = undefined
    },
  }
}
