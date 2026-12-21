/// <reference types="vitest/importMeta" />

import * as THREE from 'three'
import { themePlanAppearance } from '@sceneweave/core'
import type { MaterialTriple, PropBuildContext } from '../../core/pack.js'
import type { EnvironmentV2, MaterialCategory, PropCategory, PropV2, RoofMaterialKind, TimeOfDay, WallStyleKind, WeatherKind } from '../../core/world.js'
import { getModernUrbanAtmosphere } from './atmosphere.js'
import { createModernUrbanPack } from './index.js'
import { buildModernUrbanProp } from './props.js'

const { afterEach, describe, expect, it, vi } = import.meta.vitest!

const surfaces = [
  'wood-floor', 'stone-floor', 'basalt-floor', 'dirt-floor', 'ground-grass', 'ground-moss', 'ground-loam',
  'ground-gravel', 'ground-rock', 'water-stream', 'path-gravel', 'path-cobble', 'bridge-timber',
] as const satisfies readonly MaterialCategory[]
const roofs = ['terracotta', 'slate', 'wood-shingle', 'thatch', 'stone'] as const satisfies readonly RoofMaterialKind[]
const walls = ['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber'] as const satisfies readonly WallStyleKind[]
const times = ['dawn', 'noon', 'dusk', 'night'] as const satisfies readonly TimeOfDay[]
const weathers = ['clear', 'rain', 'snow', 'fog'] as const satisfies readonly WeatherKind[]
const context: PropBuildContext<THREE.Texture> = { rand: () => 0.25, quality: 'high' }
const hex = /^#[\da-f]{6}$/

function fixture(category: PropCategory, fields: Partial<PropV2> = {}): PropV2 {
  return {
    id: category, category, floorId: 'city-block', name: category, positionMm: { x: 4100, y: -2700 },
    elevationMm: 125, rotationDeg: 90, scale: 1.4, sizeMm: { width: 1830, height: 975, depth: 640 },
    layer: 'object', visibility: 'public', ...fields,
  }
}

function expectBounds(object: THREE.Object3D, { width, height, depth }: PropV2['sizeMm']): void {
  const { min, max } = new THREE.Box3().setFromObject(object, true)
  expect(min.toArray()).toEqual([
    expect.closeTo(-width / 2000, 6), expect.closeTo(0, 6), expect.closeTo(-depth / 2000, 6),
  ])
  expect(max.toArray()).toEqual([
    expect.closeTo(width / 2000, 6), expect.closeTo(height / 1000, 6), expect.closeTo(depth / 2000, 6),
  ])
}

const landmarks = {
  'trestle-table': 'conference-glass-top', 'watch-table': 'monitor-screen', 'wooden-bench': 'bench-oak-slat',
  stool: 'chair-gas-lift', 'counter-kitchen': 'reception-quartz-counter', 'stove-masonry': 'fridge-freezer-drawer',
  bed: 'bed-folded-throw', barrel: 'recycling-label', 'open-cask': 'litter-bin-rim', crate: 'container-lock-rod',
  'street-lamp': 'streetlamp-arc-arm', 'stone-well': 'stone-well-pale-blue-water-pool',
  handcart: 'handcart-plastic-crate', 'notice-board': 'notice-board-color-poster',
  'wooden-fence': 'metal-barrier-horizontal-rail', 'hay-bale': 'hay-bale-straw-roll',
  'grain-sack': 'parcel-sealing-tape', cauldron: 'sink-basin', lantern: 'streetlamp-led-diffuser', tableware: 'paper-coffee-cup',
  'market-stall': 'shelter-glass-back', anvil: 'bench-vise-jaw', forge: 'condenser-fan-guard', 'tool-rack': 'tool-pegboard',
  'pine-tree': 'trimmed-conifer-crown', 'broadleaf-tree': 'street-tree-crown', 'willow-tree': 'weeping-willow-frond',
  'dead-tree': 'bare-sapling-twig', shrub: 'clipped-hedge', fern: 'fern-frond', 'grass-tuft': 'ornamental-grass-blade',
  'flower-patch': 'flower-bed-bloom', boulder: 'jersey-barrier-profile', 'fallen-log': 'compact-car-window-band',
  tent: 'event-canopy-roof', campfire: 'fire-table-ember', bedroll: 'rolled-exercise-mat', 'trail-sign': 'transit-direction-arrow',
  rucksack: 'backpack-zip-pocket', 'map-roll': 'tablet-map-street', 'bridge-rail': 'traffic-barrier-hazard-stripe',
  sarcophagus: 'parcel-locker-door', 'grave-slab': 'utility-hatch-cover', 'broken-statue': 'civic-sculpture-loop',
  'stone-altar': 'ticket-kiosk-touchscreen', brazier: 'bollard-amber-diffuser', 'candle-cluster': 'path-light-diffuser',
  'burial-urn': 'water-cooler-bottle', 'ceremony-basin': 'fountain-center-jet', 'column-base': 'parking-bollard-post',
  'fallen-column': 'bike-rack-steel-hoop', 'stone-bench': 'cast-concrete-seat-slab', 'rubble-pile': 'planter-groundcover',
  'iron-cage': 'utility-chain-link', 'chain-ring': 'tie-down-steel-ring', generic: 'utility-cabinet-hinged-door',
} satisfies Record<PropCategory, string>

const categories = Object.keys(landmarks) as PropCategory[]

function materialCases(pack: ReturnType<typeof createModernUrbanPack>) {
  return {
    ...Object.fromEntries(surfaces.map(category => [category, pack.getSurfaceMaterial(THREE, category)])),
    ...Object.fromEntries(roofs.map(kind => [kind, pack.getRoofMaterial(THREE, kind)])),
    ...Object.fromEntries(walls.flatMap(style => {
      const { exterior, interior, cap } = pack.getWallMaterials(THREE, style)
      return [[`${style}/exterior`, exterior], [`${style}/interior`, interior], [`${style}/cap`, cap]] as const
    })),
  }
}

function stubCanvas() {
  const draws = new Map<unknown, Set<string>>()
  const createElement = vi.fn((tag: string) => {
    if (tag !== 'canvas') throw new Error(`Unexpected element ${tag}`)
    const canvas = { width: 0, height: 0, getContext: (kind: string) => kind === '2d' ? context2D : null }
    const palette = new Set<string>()
    const context2D = {
      canvas, fillStyle: '', strokeStyle: '', lineWidth: 1,
      fillRect() { palette.add(this.fillStyle) },
      fill() { palette.add(this.fillStyle) },
      stroke() { palette.add(this.strokeStyle) },
      beginPath() {}, ellipse() {}, moveTo() {}, lineTo() {},
    }
    draws.set(canvas, palette)
    return canvas
  })
  vi.stubGlobal('document', { createElement })
  return { createElement, draws }
}

function expectMaterial(material: MaterialTriple<THREE.Texture>): void {
  expect(material.color).toMatch(hex)
  expect(material.roughness).toBeGreaterThan(0)
  expect(material.roughness).toBeLessThanOrEqual(1)
  expect(material.metalness).toBeGreaterThanOrEqual(0)
  expect(material.metalness).toBeLessThanOrEqual(1)
  expect(material.bumpScale).toBeGreaterThan(0)
  expect(material.repeatMeters).toHaveLength(2)
  expect(material.repeatMeters!.every(meters => Number.isFinite(meters) && meters > 0)).toBe(true)
}

function environment(timeOfDay: TimeOfDay, weather: WeatherKind): EnvironmentV2 {
  return { timeOfDay, weather, artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 0 }
}

afterEach(() => vi.unstubAllGlobals())

it('exports the Modern Urban identity and wired factory', () => {
  expect(createModernUrbanPack()).toMatchObject({
    id: 'modern-urban', name: '现代都市',
    description: 'Contemporary city blocks with asphalt streets, tiled offices, concrete apartments, streetlights, and urban furnishings.',
    buildProp: buildModernUrbanProp,
  })
})

it('uses the plan roof tones on flat decks and supplies turf for rooftop gardens', () => {
  const pack = createModernUrbanPack()
  const plan = themePlanAppearance(pack.id)
  for (const tone of ['clay', 'ochre', 'slate', 'sage', 'teal', 'plum'] as const) {
    const materials = pack.getTownMaterials!(THREE, 'plaster-timber', tone)
    expect(materials.terrace?.color).toBe(plan.roof[tone])
  }
  expect(pack.getTownGroundMaterial!(THREE, 'ground-grass')).toEqual(pack.getSurfaceMaterial(THREE, 'ground-grass'))
})

it('provides modern town frontage and bridge styles', () => {
  const pack = createModernUrbanPack()
  expect(pack.getTownFrontageStyle?.()).toEqual({
    windowStyle: 'modern-panel', storeyTrim: 'metal-band', cornerStyle: 'flat-pilaster',
    terraceRailing: 'glass-panel', stairhouseStyle: 'flat-box',
  })
  expect(pack.getBridgeStyle?.()).toEqual({
    railingStyle: 'metal', railingColor: '#a94f44', archRiseMm: 1250, deckStyle: 'solid', stoneAbutments: false,
  })
})

describe('modern-urban atmosphere', () => {
  const pack = createModernUrbanPack()
  const cases = times.flatMap(time => weathers.map(weather => [time, weather] as const))

  it.each(cases)('provides %s / %s lighting and weather', (time, weather) => {
    const atmosphere = getModernUrbanAtmosphere(environment(time, weather))
    expect(pack.getAtmosphere(time, weather)).toEqual(atmosphere)
    const { lighting, weather: visibility } = atmosphere
    for (const color of [lighting.skyTop, lighting.skyHorizon, lighting.skyBottom, lighting.fogColor,
      lighting.sunColor, lighting.hemiSkyColor, lighting.hemiGroundColor, lighting.ambientColor,
      lighting.windowEmissiveColor, visibility.particleColor]) {
      expect(color).toMatch(hex)
    }
    expect(lighting.fogNearM).toBeGreaterThan(0)
    expect(lighting.fogFarM).toBeGreaterThan(lighting.fogNearM)
    expect(lighting.sunPosition.every(Number.isFinite)).toBe(true)
    expect(lighting.sunIntensity * visibility.sunMultiplier).toBeGreaterThan(0)
    expect(lighting.ambientIntensity + lighting.hemiIntensity).toBeGreaterThan(1)
    expect(lighting.exposure).toBeGreaterThan(0)
    expect(visibility.particleKind).toBe(weather === 'rain' || weather === 'snow' ? weather : 'none')
    if (visibility.particleKind === 'none') expect(visibility.particleCount).toBe(0)
    else expect(visibility.particleCount).toBeGreaterThan(0)
  })

  it('shifts from coastal noon to golden dusk and sapphire night', () => {
    const noon = pack.getAtmosphere('noon', 'clear').lighting
    const dusk = pack.getAtmosphere('dusk', 'clear').lighting
    const night = pack.getAtmosphere('night', 'clear').lighting
    expect(noon).toMatchObject({ fogColor: '#cee7ee', fogNearM: 48, fogFarM: 195, hemiGroundColor: '#c5beb4' })
    expect(dusk).toMatchObject({ sunColor: '#ffb566', fogColor: '#f0d4be', hemiSkyColor: '#ffd8d2' })
    expect(night).toMatchObject({ skyTop: '#1d2e50', hemiIntensity: 0.92, windowEmissiveColor: '#ffdb99' })
    expect(noon.sunIntensity).toBeGreaterThan(dusk.sunIntensity)
    expect(dusk.sunIntensity).toBeGreaterThan(night.sunIntensity)
    expect(new THREE.Color(dusk.sunColor).b).toBeLessThan(new THREE.Color(noon.sunColor).b)
    expect(new THREE.Color(night.skyTop).b).toBeGreaterThan(new THREE.Color(night.skyTop).r)
    expect(night.pointLightMultiplier).toBeGreaterThan(dusk.pointLightMultiplier)
    expect(dusk.windowEmissiveIntensity).toBeGreaterThan(noon.windowEmissiveIntensity)
    expect(night.windowEmissiveIntensity).toBeGreaterThan(dusk.windowEmissiveIntensity)
    expect(new Set(times.map(time => pack.getAtmosphere(time, 'clear').lighting.skyHorizon)).size).toBe(4)
  })

  it.each(times)('reduces sun and visibility for %s rain and fog', time => {
    const clear = pack.getAtmosphere(time, 'clear')
    const rain = pack.getAtmosphere(time, 'rain')
    const fog = pack.getAtmosphere(time, 'fog')
    expect(rain.lighting.skyTop).not.toBe(clear.lighting.skyTop)
    expect(fog.lighting.fogColor).not.toBe(rain.lighting.fogColor)
    expect(fog.weather.fogDensityMultiplier).toBeGreaterThan(rain.weather.fogDensityMultiplier)
    expect(rain.weather.fogDensityMultiplier).toBeGreaterThan(clear.weather.fogDensityMultiplier)
    expect(fog.weather.sunMultiplier).toBeLessThan(rain.weather.sunMultiplier)
    expect(rain.weather.sunMultiplier).toBeLessThan(clear.weather.sunMultiplier)
    expect(fog.lighting.ambientIntensity).toBeGreaterThan(clear.lighting.ambientIntensity)
    expect(fog.lighting.windowEmissiveIntensity).toBe(clear.lighting.windowEmissiveIntensity)
  })

  it('returns independent preset objects and vectors', () => {
    const first = pack.getAtmosphere('noon', 'clear')
    first.lighting.sunPosition[0] = 0
    first.weather.sunMultiplier = 0
    expect(pack.getAtmosphere('noon', 'clear')).toMatchObject({
      lighting: { sunPosition: [-6, 15, 7] }, weather: { sunMultiplier: 1 },
    })
  })
})

describe('modern-urban materials', () => {
  it('uses clean walls and roofs with a clear bay palette', () => {
    expect(createModernUrbanPack()).toMatchObject({
      renderRecipe: {
        surface: {
          wall: { relief: .34, staining: .14, moss: .05, importedWeight: .16 },
          roof: { relief: .22, staining: .10, moss: .04, importedWeight: .16 },
        },
        grade: { coolAmbient: '#b9d6f0', warmSun: '#fff0d2', ambientOcclusion: .34 },
      },
      fluidStyle: { shallow: '#6eb4b8', deep: '#337996', foam: '#e2f5f7' },
    })
  })

  it('finishes each facade with its own post and keeps the glass mullions slender', () => {
    const pack = createModernUrbanPack()
    const styles = walls.map(style => pack.getFacadeStyle!(style)!)
    expect(styles.every(style => style.corner?.kind === 'post' && style.baseWeathering)).toBe(true)
    expect(new Set(styles.map(style => style.corner?.color)).size).toBe(walls.length)
    const glass = pack.getFacadeStyle!('tavern-masonry')!
    const concrete = pack.getFacadeStyle!('ruins-stone')!
    expect(glass.corner!.widthMm).toBeLessThan(concrete.corner!.widthMm)
    expect(glass.baseWeathering!.patchesPerMeter).toBeLessThan(concrete.baseWeathering!.patchesPerMeter)
  })

  it('covers every surface, roof and wall face with physically sized Node fallbacks', () => {
    vi.stubGlobal('document', undefined)
    const pack = createModernUrbanPack()
    const materials = Object.entries(materialCases(pack))
    expect(materials).toHaveLength(30)
    for (const [name, material] of materials) {
      expectMaterial(material)
      expect(material.map, name).toBeUndefined()
      expect(material.bumpMap, name).toBeUndefined()
      expect(material.roughnessMap, name).toBeUndefined()
    }
    for (const style of walls) {
      const { exterior, interior, trimColor } = pack.getWallMaterials(THREE, style)
      expect(exterior.color).not.toBe(interior.color)
      expect(trimColor).toMatch(hex)
    }
    const water = pack.getSurfaceMaterial(THREE, 'water-stream')
    expect(water).toMatchObject({ transparent: true, opacity: 0.81 })
    expect(water.roughness).toBeLessThan(pack.getSurfaceMaterial(THREE, 'path-cobble').roughness)
    const stone = pack.getSurfaceMaterial(THREE, 'stone-floor')
    expect(stone.roughness).toBeLessThan(pack.getSurfaceMaterial(THREE, 'basalt-floor').roughness)
    expect(pack.getTownGroundMaterial!(THREE, 'stone-floor')?.color).toBe(stone.color)
    expect(pack.getRoofMaterial(THREE, 'terracotta').metalness).toBeGreaterThan(pack.getRoofMaterial(THREE, 'slate').metalness)
  })

  it('draws and caches three color-managed channels for every recipe', () => {
    const { createElement, draws } = stubCanvas()
    const pack = createModernUrbanPack()
    const first = materialCases(pack)
    const second = materialCases(pack)
    const allTextures = new Set<THREE.Texture>()
    for (const [name, material] of Object.entries(first)) {
      expect(material.color, name).toBe('#ffffff')
      expect(second[name].repeatMeters).toEqual(material.repeatMeters)
      expect(second[name].repeatMeters).not.toBe(material.repeatMeters)
      const channels = ['map', 'bumpMap', 'roughnessMap'] as const
      const paintedPalettes = channels.map(channel => {
        const texture = material[channel]!
        expect(texture, `${name}/${channel}`).toBeInstanceOf(THREE.CanvasTexture)
        expect(texture).toBe(second[name][channel])
        expect(texture.image).toMatchObject({ width: 256, height: 256 })
        expect(texture.colorSpace).toBe(channel === 'map' ? THREE.SRGBColorSpace : THREE.NoColorSpace)
        expect(texture.wrapS).toBe(THREE.RepeatWrapping)
        expect(texture.wrapT).toBe(THREE.RepeatWrapping)
        const palette = [...draws.get(texture.image)!]
        expect(palette.length).toBeGreaterThan(1)
        if (channel === 'map') expect(palette.every(color => color.startsWith('#'))).toBe(true)
        else expect(palette.every(color => /^rgb\((\d+), \1, \1\)$/.test(color))).toBe(true)
        allTextures.add(texture)
        return palette
      })
      expect(new Set(channels.map(channel => material[channel])).size).toBe(3)
      expect(paintedPalettes[1]).not.toEqual(paintedPalettes[2])
    }
    expect(draws.get(first['path-cobble'].map!.image)).toContain('#d8d8c9')
    expect(draws.get(first['path-gravel'].map!.image)).toContain('#c6b468')
    expect(allTextures.size).toBe(81)
    expect(createElement).toHaveBeenCalledTimes(allTextures.size)

    const dispose = vi.fn()
    for (const texture of allTextures) texture.addEventListener('dispose', dispose)
    pack.disposeTextures()
    pack.disposeTextures()
    expect(dispose).toHaveBeenCalledTimes(allTextures.size)
    const rebuilt = pack.getSurfaceMaterial(THREE, 'wood-floor')
    expect(rebuilt.map).not.toBe(first['wood-floor'].map)
    expect(draws.get(rebuilt.map!.image)).toEqual(draws.get(first['wood-floor'].map!.image))
  })

  it('recovers when the first browser canvas has no 2D context', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    const pack = createModernUrbanPack()
    expect(pack.getSurfaceMaterial(THREE, 'wood-floor').map).toBeUndefined()
    stubCanvas()
    expect(pack.getSurfaceMaterial(THREE, 'wood-floor').map).toBeInstanceOf(THREE.CanvasTexture)
  })
})

describe('modern-urban prop models', () => {
  const pack = createModernUrbanPack()

  it.each(categories)('builds a grounded %s silhouette at both quality levels', category => {
    const prop = fixture(category)
    for (const quality of ['high', 'balanced'] as const) {
      const built = pack.buildProp(THREE, prop, { ...context, quality })
      const object = built!.object
      const hasLineMesh = object.getObjectByProperty('type', 'LineSegments') !== undefined
      expect(pack.canShareSeededModel?.(prop), category).toBe(!hasLineMesh && !built?.lights?.length && !built?.animators?.length)
      expect(object.name).toBe(`modern-urban-${category}`)
      expectBounds(object, prop.sizeMm)
      expect(object.getObjectByName(landmarks[category])).toBeDefined()
      expect(built!.castShadow).toBe(true)
      let solids = 0
      object.traverse(node => {
        if (node instanceof THREE.Mesh && node.castShadow && node.receiveShadow) solids++
      })
      expect(solids).toBeGreaterThan(1)
    }
  })

  it('gives the compact car tires, a roof and front versus rear lights', () => {
    const { object } = buildModernUrbanProp(THREE, fixture('fallen-log'), context)
    expect(object.getObjectsByProperty('name', 'car-tire')).toHaveLength(4)
    expect(object.getObjectByName('compact-car-roof')).toBeInstanceOf(THREE.Mesh)
    expect(object.getObjectByName('car-headlight')!.position.x).toBeGreaterThan(object.getObjectByName('car-tail-light')!.position.x)
  })

  it('retains square grates under street trees and reduces fence detail in balanced mode', () => {
    for (const category of ['pine-tree', 'broadleaf-tree'] as const) {
      const { object } = buildModernUrbanProp(THREE, fixture(category), context)
      expect(object.getObjectsByProperty('name', 'square-tree-grate-frame')).toHaveLength(4)
    }
    const enclosure = fixture('iron-cage')
    const high = buildModernUrbanProp(THREE, enclosure, context).object.getObjectByName('utility-chain-link') as THREE.LineSegments
    const balanced = buildModernUrbanProp(THREE, enclosure, { ...context, quality: 'balanced' }).object.getObjectByName('utility-chain-link') as THREE.LineSegments
    expect(high.geometry.getAttribute('position').count).toBeGreaterThan(balanced.geometry.getAttribute('position').count)
  })

  it('builds seeded street tree variants and keeps legacy conifers replayable', () => {
    const crowns = (rand: number, modelSeed?: number, id = 'street-tree') =>
      pack.buildProp(THREE, fixture('pine-tree', { modelSeed, id }), { ...context, rand: () => rand })!.object
        .getObjectsByProperty('name', 'trimmed-conifer-crown').map(node => [node.position.toArray(), node.scale.toArray()])
    expect(crowns(0.2)).toEqual(crowns(0.8))
    expect(crowns(0.2, 5)).toEqual(crowns(0.2, 5, 'other-id'))
    expect(crowns(0.2, 5)).not.toEqual(crowns(0.8, 19))
  })

  it.each([['lantern', '#ffe9c5'], ['brazier', '#ffbb72'], ['candle-cluster', '#ffe9c5'], ['campfire', '#ffb164']] as const)(
    'locates the %s emitter within its local bounds', (category, color) => {
      const prop = fixture(category, { sizeMm: { width: 830, height: 2800, depth: 640 } })
      const built = buildModernUrbanProp(THREE, prop, context)
      expect(built.lights).toHaveLength(1)
      const [light] = built.lights!
      expect(light.color).toBe(color)
      expect(light.intensity).toBeGreaterThan(0)
      expect(light.distance).toBeGreaterThan(0)
      expect(light.y).toBeGreaterThan(0)
      expect(light.y).toBeLessThanOrEqual(prop.sizeMm.height / 1000)
      expect(Math.abs(light.x)).toBeLessThanOrEqual(prop.sizeMm.width / 2000)
      expect(Math.abs(light.z)).toBeLessThanOrEqual(prop.sizeMm.depth / 2000)
    },
  )

  it('preserves a custom light and animates the fire table while the streetlamp stays steady', () => {
    const glow = { color: '#ffd29d', radiusMm: 3750, intensity: 5, flicker: 0.18 }
    const streetlamp = buildModernUrbanProp(THREE, fixture('lantern', { glow }), context)
    expect(streetlamp.lights).toMatchObject([{ color: glow.color, distance: 3.75, intensity: 5, flicker: 0.18 }])
    expect(streetlamp.animators).toHaveLength(0)
    const fire = buildModernUrbanProp(THREE, fixture('campfire'), context)
    const mesh = fire.object.getObjectByName('fire-table-ember') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const base = mesh.material.emissiveIntensity
    fire.animators![0](0, 1 / 60)
    expect(mesh.material.emissiveIntensity).toBeCloseTo(base * 1.13)
  })

  it('makes the modern street lamp emissive and lit unless glow is null', () => {
    const dark = buildModernUrbanProp(THREE, fixture('street-lamp', { glow: null }), context)
    expect(dark.lights).toHaveLength(0)
    const glow = { color: '#f5f3df', radiusMm: 4200, intensity: 6, flicker: 0 }
    const lit = buildModernUrbanProp(THREE, fixture('street-lamp', { glow }), context)
    expect(lit.lights).toMatchObject([{ color: glow.color, distance: 4.2, intensity: 6, flicker: 0 }])
    const diffuser = lit.object.getObjectByName('streetlamp-led-diffuser') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    expect(diffuser.material.emissiveIntensity).toBeGreaterThan(0)
  })

  it.each(['map-roll', 'grave-slab', 'generic', 'iron-cage'] as const)('handles flat %s geometry at zero height', category => {
    const prop = fixture(category, { sizeMm: { width: 620, height: 0, depth: 375 }, layer: 'ground', volumeKind: 'flat' })
    const built = buildModernUrbanProp(THREE, prop, context)
    expectBounds(built.object, prop.sizeMm)
    expect(built.castShadow).toBe(false)
  })

  it('keeps the supplied generic decal texture and tint', () => {
    const embeddedTexture = new THREE.Texture()
    const prop = fixture('generic', { tint: '#82b0de', volumeKind: 'box' })
    const built = buildModernUrbanProp(THREE, prop, { ...context, embeddedTexture })
    const label = built.object.getObjectByName('utility-cabinet-label') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    expect(label.material.map).toBe(embeddedTexture)
    expect(label.material.color.getHexString()).toBe('82b0de')
    embeddedTexture.dispose()
  })
})
