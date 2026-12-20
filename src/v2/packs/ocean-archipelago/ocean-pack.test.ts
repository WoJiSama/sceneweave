/// <reference types="vitest/importMeta" />

import * as THREE from 'three'
import type { MaterialTriple, PropBuildContext } from '../../core/pack.js'
import { environmentSchema, propSchema, roofSchema } from '../../core/validate.js'
import type { EnvironmentV2, MaterialCategory, PropCategory, PropV2, WallStyleKind } from '../../core/world.js'
import { getOceanArchipelagoAtmosphere } from './atmosphere.js'
import { createOceanArchipelagoPack } from './index.js'

const { afterEach, describe, expect, it, vi } = import.meta.vitest!
const pack = createOceanArchipelagoPack()
const hexColor = /^#[\da-f]{6}$/
const context: PropBuildContext<THREE.Texture> = { rand: () => 0.31, quality: 'high' }
const surfaces = [
  'wood-floor', 'stone-floor', 'basalt-floor', 'dirt-floor', 'ground-grass', 'ground-moss', 'ground-loam',
  'ground-gravel', 'ground-rock', 'water-stream', 'path-gravel', 'path-cobble', 'bridge-timber',
] as const satisfies readonly MaterialCategory[]
const walls = ['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber'] as const satisfies readonly WallStyleKind[]
const roofs = roofSchema.shape.material.options
const times = environmentSchema.shape.timeOfDay.options
const weathers = environmentSchema.shape.weather.options
const channels = ['map', 'bumpMap', 'roughnessMap'] as const

function allMaterials(theme: ReturnType<typeof createOceanArchipelagoPack>): MaterialTriple<THREE.Texture>[] {
  return [
    ...surfaces.map(category => theme.getSurfaceMaterial(THREE, category)),
    ...roofs.map(material => theme.getRoofMaterial(THREE, material)),
    ...walls.flatMap(style => {
      const { exterior, interior, cap } = theme.getWallMaterials(THREE, style)
      return [exterior, interior, cap]
    }),
  ]
}

function stubCanvases() {
  const createElement = vi.fn((tag: string) => {
    expect(tag).toBe('canvas')
    const canvas = {
      width: 0, height: 0, paintedStyles: new Set<string>(), draws: 0,
      getContext: (kind: string) => kind === '2d' ? ctx : null,
    }
    const noop = () => {}
    function record(style: string): void {
      canvas.paintedStyles.add(style)
      canvas.draws++
    }
    const ctx = {
      canvas, fillStyle: '', strokeStyle: '', lineWidth: 1,
      fillRect: () => record(ctx.fillStyle), fill: () => record(ctx.fillStyle), stroke: () => record(ctx.strokeStyle),
      beginPath: noop, closePath: noop, ellipse: noop, moveTo: noop, lineTo: noop,
    }
    return canvas
  })
  vi.stubGlobal('document', { createElement })
  return createElement
}

afterEach(() => vi.unstubAllGlobals())

describe('ocean-archipelago materials', () => {
  it('uses masonry quoins and marine-painted posts on coastal facades', () => {
    const styles = walls.map(style => pack.getFacadeStyle!(style)!)
    expect(styles.map(style => style.corner?.kind)).toEqual(['quoins', 'post', 'quoins', 'post'])
    expect(new Set(styles.map(style => style.corner?.color)).size).toBe(walls.length)
    expect(styles.every(style => style.baseWeathering?.mossColor.match(hexColor))).toBe(true)
    const harborPost = styles[3].corner!
    const blue = new THREE.Color(harborPost.color)
    expect(blue.b).toBeGreaterThan(blue.r)
  })

  it('provides the complete material catalog in Node', () => {
    expect(typeof document).toBe('undefined')
    expect(pack).toMatchObject({ id: 'ocean-archipelago', name: '远洋海岛' })
    expect(pack.description).toContain('coral lagoons')
    const materials = allMaterials(pack)
    expect(materials).toHaveLength(30)
    for (const material of materials) {
      expect(material.color).toMatch(hexColor)
      expect(material.roughness).toBeGreaterThan(0)
      expect(material.roughness).toBeLessThanOrEqual(1)
      expect(material.metalness).toBeGreaterThanOrEqual(0)
      expect(material.metalness).toBeLessThanOrEqual(1)
      expect(material.repeatMeters).toHaveLength(2)
      expect(material.repeatMeters?.every(size => size > 0)).toBe(true)
      expect(material.bumpScale).toBeGreaterThan(0)
      for (const channel of channels) expect(material[channel]).toBeUndefined()
    }
    const water = pack.getSurfaceMaterial(THREE, 'water-stream')
    expect(water.transparent).toBe(true)
    expect(water.opacity).toBeGreaterThan(0.6)
    expect(water.opacity).toBeLessThan(1)
    expect(water.roughness).toBeLessThan(pack.getSurfaceMaterial(THREE, 'ground-gravel').roughness)
    for (const style of walls) expect(pack.getWallMaterials(THREE, style).trimColor).toMatch(hexColor)
    const portBlue = new THREE.Color(pack.getWallMaterials(THREE, 'plaster-timber').trimColor)
    expect(portBlue.b).toBeGreaterThan(portBlue.r)
    expect(pack.getWallMaterials(THREE, 'tavern-masonry').trimColor).toBe(pack.getWallMaterials(THREE, 'plaster-timber').trimColor)
  })

  it('paints and caches three independent channels and releases the textures once', () => {
    const createElement = stubCanvases()
    const theme = createOceanArchipelagoPack()
    const first = allMaterials(theme)
    const canvasCount = createElement.mock.calls.length
    const cached = allMaterials(theme)
    expect(createElement).toHaveBeenCalledTimes(canvasCount)
    const allTextures = new Set<THREE.Texture>()
    for (const [index, material] of first.entries()) {
      expect(material.color).toBe('#ffffff')
      expect(new Set(channels.map(channel => material[channel])).size).toBe(3)
      for (const channel of channels) {
        const texture = material[channel]!
        expect(texture).toBeInstanceOf(THREE.CanvasTexture)
        expect(texture).toBe(cached[index][channel])
        expect(texture.wrapS).toBe(THREE.RepeatWrapping)
        expect(texture.wrapT).toBe(THREE.RepeatWrapping)
        expect(texture.colorSpace).toBe(channel === 'map' ? THREE.SRGBColorSpace : THREE.NoColorSpace)
        const image = texture.image as ReturnType<typeof createElement>
        expect(image).toMatchObject({ width: 256, height: 256 })
        expect(image.draws).toBeGreaterThan(20)
        expect(image.paintedStyles.size).toBeGreaterThan(2)
        for (const style of image.paintedStyles) {
          expect(style).toMatch(channel === 'map' ? /^#[\da-f]{6}([\da-f]{2})?$/ : /^rgb\(\d+, \d+, \d+\)$/)
        }
        allTextures.add(texture)
      }
    }
    expect(new Set(first.slice(0, surfaces.length + roofs.length).map(material => material.map)).size).toBe(surfaces.length + roofs.length)
    expect(allTextures.size).toBe(canvasCount)
    expect(first[0].repeatMeters).not.toBe(cached[0].repeatMeters)

    const disposed = vi.fn()
    for (const texture of allTextures) texture.addEventListener('dispose', disposed)
    const originalDeck = theme.getSurfaceMaterial(THREE, 'wood-floor').map!
    theme.disposeTextures()
    theme.disposeTextures()
    expect(disposed).toHaveBeenCalledTimes(allTextures.size)
    const remadeDeck = theme.getSurfaceMaterial(THREE, 'wood-floor').map!
    expect(remadeDeck).not.toBe(originalDeck)
    const originalImage = originalDeck.image as ReturnType<typeof createElement>
    const remadeImage = remadeDeck.image as ReturnType<typeof createElement>
    expect(remadeImage.paintedStyles).toEqual(originalImage.paintedStyles)
    expect(remadeImage.draws).toBe(originalImage.draws)
    theme.disposeTextures()
  })

  it('can regenerate materials when a Canvas 2D context becomes available', () => {
    const theme = createOceanArchipelagoPack()
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    const before = theme.getRoofMaterial(THREE, 'thatch')
    expect(before.color).toMatch(hexColor)
    expect(before.map).toBeUndefined()
    stubCanvases()
    expect(theme.getRoofMaterial(THREE, 'thatch').map).toBeInstanceOf(THREE.CanvasTexture)
    theme.disposeTextures()
  })
})

describe('ocean-archipelago atmosphere', () => {
  const combinations = times.flatMap(timeOfDay => weathers.map(weather => [timeOfDay, weather] as const))

  it.each(combinations)('sets %s lighting in %s weather', (timeOfDay, weather) => {
    const environment: EnvironmentV2 = { timeOfDay, weather, artStyle2D: 'original', sunAzimuthDeg: 40, sunElevationDeg: 37 }
    const preset = pack.getAtmosphere(timeOfDay, weather)
    expect(preset).toEqual(getOceanArchipelagoAtmosphere(environment))
    expect(preset.lighting.fogFarM).toBeGreaterThan(preset.lighting.fogNearM)
    expect(preset.lighting.sunPosition.every(Number.isFinite)).toBe(true)
    expect(preset.lighting.sunIntensity * preset.weather.sunMultiplier).toBeGreaterThan(0.4)
    expect(preset.lighting.hemiIntensity + preset.lighting.ambientIntensity).toBeGreaterThan(1)
    for (const color of [preset.lighting.skyTop, preset.lighting.skyHorizon, preset.lighting.skyBottom,
      preset.lighting.fogColor, preset.lighting.sunColor, preset.weather.particleColor]) expect(color).toMatch(hexColor)
    expect(preset.weather.particleKind).toBe(weather === 'rain' || weather === 'snow' ? weather : 'none')
    if (weather === 'rain' || weather === 'snow') expect(preset.weather.particleCount).toBeGreaterThan(0)
    else expect(preset.weather.particleCount).toBe(0)
  })

  it('distinguishes a tropical noon, coral sunset, indigo night, and sea squall', () => {
    expect(new Set(times.map(time => pack.getAtmosphere(time, 'clear').lighting.skyTop)).size).toBe(4)
    const noon = pack.getAtmosphere('noon', 'clear')
    const dusk = pack.getAtmosphere('dusk', 'clear')
    const night = pack.getAtmosphere('night', 'clear')
    const turquoise = new THREE.Color(noon.lighting.skyTop)
    const coral = new THREE.Color(dusk.lighting.skyHorizon)
    const indigo = new THREE.Color(night.lighting.skyTop)
    expect(turquoise.g).toBeGreaterThan(turquoise.r)
    expect(turquoise.b).toBeGreaterThan(turquoise.g)
    expect(coral.r).toBeGreaterThan(coral.g)
    expect(indigo.b).toBeGreaterThan(indigo.g)
    expect(indigo.g).toBeLessThan(turquoise.g)
    expect(night.lighting.pointLightMultiplier).toBeGreaterThan(noon.lighting.pointLightMultiplier)
    for (const weather of ['rain', 'fog'] as const) {
      const overcast = pack.getAtmosphere('noon', weather)
      expect(overcast.lighting.skyTop).not.toBe(noon.lighting.skyTop)
      expect(overcast.lighting.fogColor).not.toBe(noon.lighting.fogColor)
      expect(overcast.weather.fogDensityMultiplier).toBeGreaterThan(noon.weather.fogDensityMultiplier)
      expect(overcast.weather.sunMultiplier).toBeLessThan(noon.weather.sunMultiplier)
    }
    noon.lighting.sunPosition[0] = 0
    noon.weather.fogDensityMultiplier = 500
    expect(pack.getAtmosphere('noon', 'clear').lighting.sunPosition[0]).not.toBe(0)
    expect(pack.getAtmosphere('noon', 'clear').weather.fogDensityMultiplier).toBe(1)
  })
})

const propLandmarks = {
  'trestle-table': 'navigation-chart', 'watch-table': 'watch-spyglass', 'wooden-bench': 'dock-seat-plank',
  stool: 'capstan-stool-seat', 'counter-kitchen': 'galley-enamel-bowl', 'stove-masonry': 'galley-stove-flue', bed: 'captains-bunk-headboard',
  barrel: 'rum-barrel-bung', 'open-cask': 'cask-water', crate: 'cargo-lashing', 'grain-sack': 'canvas-salt-sack', cauldron: 'galley-pot-bowl',
  lantern: 'lantern-gimbal', 'street-lamp': 'harbor-lamp-bleached-thick-wood-post',
  'stone-well': 'coral-well-freshwater', handcart: 'fish-cart-wide-deck-planks',
  'notice-board': 'harbor-notice-tide-chart', 'wooden-fence': 'coast-fence-sagging-upper-hemp-rope',
  'hay-bale': 'hay-bale-dried-palm-grass-bundle',
  tableware: 'enamel-ship-plate', 'market-stall': 'stall-tropical-produce',
  anvil: 'shipwright-anvil-horn', forge: 'forge-leather-bellows', 'tool-rack': 'caulking-mallet-head',
  'pine-tree': 'palm-frond', 'broadleaf-tree': 'coconut', 'willow-tree': 'pandanus-straps', 'dead-tree': 'bleached-driftwood',
  shrub: 'split-monstera-leaf', fern: 'fern-frond', 'grass-tuft': 'dune-grass-blade', 'flower-patch': 'hibiscus-petal',
  boulder: 'volcanic-reef-spire', 'fallen-log': 'inner-hull-strake', tent: 'striped-sailcloth-awning', campfire: 'beach-fire-stone',
  bedroll: 'bedroll-hitch', 'trail-sign': 'whitewashed-lighthouse-tower', rucksack: 'waxed-sailors-rucksack', 'map-roll': 'rolled-nautical-map',
  'bridge-rail': 'sagging-harbor-rope', sarcophagus: 'curved-hull-strake', 'grave-slab': 'engraved-compass-rose',
  'broken-statue': 'carved-figurehead-tail', 'stone-altar': 'helm-wheel-spoke', brazier: 'beacon-basket-rib',
  'candle-cluster': 'candle-wax-column', 'burial-urn': 'amphora-loop-handle', 'ceremony-basin': 'coral-tidal-basin',
  'column-base': 'mooring-capstan', 'fallen-column': 'wrecked-mast', 'stone-bench': 'coral-limestone-seat',
  'rubble-pile': 'coral-branch', 'iron-cage': 'anchor-chain-link', 'chain-ring': 'cannon-carriage-wheel', generic: 'cork-mooring-float',
} satisfies Record<PropCategory, string>

function fixture(category: PropCategory, fields: Partial<PropV2> = {}): PropV2 {
  return {
    id: `test-${category}`, floorId: 'deck', name: category, category, positionMm: { x: 2300, y: 4200 },
    elevationMm: 210, rotationDeg: 19, sizeMm: { width: 1200, height: 950, depth: 640 },
    layer: 'object', visibility: 'public', ...fields,
  }
}

function expectBounds(object: THREE.Object3D, { width, height, depth }: PropV2['sizeMm']): void {
  for (const precise of [false, true]) {
    const bounds = new THREE.Box3().setFromObject(object, precise)
    expect(bounds.min.x).toBeCloseTo(-width / 2000, 6)
    expect(bounds.max.x).toBeCloseTo(width / 2000, 6)
    expect(bounds.min.y).toBeCloseTo(0, 6)
    expect(bounds.max.y).toBeCloseTo(height / 1000, 6)
    expect(bounds.min.z).toBeCloseTo(-depth / 2000, 6)
    expect(bounds.max.z).toBeCloseTo(depth / 2000, 6)
  }
}

describe('ocean-archipelago props', () => {
  it('provides island town frontage and bridge styles', () => {
    expect(pack.getTownFrontageStyle?.()).toEqual({
      windowStyle: 'medieval-mullion', storeyTrim: 'timber-beam', cornerStyle: 'timber-post',
      terraceRailing: 'rope-rail', stairhouseStyle: 'pitched-timber', roofTrimColor: '#796242', extraRoofOverhangMm: 190,
    })
    expect(pack.getBridgeStyle?.()).toEqual({ railingStyle: 'heavy-timber', stoneAbutments: false })
  })

  it.each(propSchema.shape.category.options)('builds and grounds %s at both quality tiers', category => {
    const prop = fixture(category)
    for (const quality of ['high', 'balanced'] as const) {
      const built = pack.buildProp(THREE, prop, { ...context, quality })!
      expect(pack.canShareSeededModel?.(prop), category).toBe(category !== 'street-lamp' && !built.lights?.length && !built.animators?.length)
      expect(built.object).toBeInstanceOf(THREE.Object3D)
      expectBounds(built.object, prop.sizeMm)
      const landmark = built.object.getObjectByName(propLandmarks[category]) as THREE.Mesh
      expect(landmark).toBeInstanceOf(THREE.Mesh)
      expect(landmark.castShadow && landmark.receiveShadow).toBe(true)
      expect(landmark.geometry.getAttribute('position').count).toBeGreaterThan(0)
      for (const light of built.lights ?? []) {
        expect(light.y).toBeGreaterThan(0)
        expect(light.y).toBeLessThanOrEqual(prop.sizeMm.height / 1000)
        expect(light.intensity).toBeGreaterThan(0)
        expect(light.distance).toBeGreaterThan(0)
      }
    }
  })

  it('adds ringed trunks, coconuts, and drooping mesh fronds to both palms', () => {
    for (const category of ['pine-tree', 'broadleaf-tree'] as const) {
      const high = pack.buildProp(THREE, fixture(category), context)!.object
      const balanced = pack.buildProp(THREE, fixture(category), { ...context, quality: 'balanced' })!.object
      const trunk = high.getObjectByName('palm-trunk') as THREE.Mesh
      const positions = trunk.geometry.getAttribute('position')
      expect(positions.getX(positions.count - 1)).toBeGreaterThan(positions.getX(0) + 0.4)
      const scars = high.getObjectByName('trunk-growth-ring') as THREE.Mesh
      expect(scars.geometry.index!.count).toBeGreaterThan(500)
      expect(high.getObjectsByProperty('name', 'coconut').length).toBeGreaterThan(2)
      const getFrond = (object: THREE.Object3D) => object.getObjectByName('palm-frond') as THREE.Mesh
      expect(getFrond(high).geometry.getAttribute('position').count).toBeGreaterThan(getFrond(balanced).geometry.getAttribute('position').count)
    }
  })

  it('varies both palms’ fronds independently of identity', () => {
    for (const category of ['pine-tree', 'broadleaf-tree'] as const) {
      const frondVertices = (rand: number, modelSeed: number, id: string = category) => {
        const { object } = pack.buildProp(THREE, fixture(category, { modelSeed, id }), { ...context, rand: () => rand })!
        const frond = object.getObjectByName('palm-frond') as THREE.Mesh
        return frond.geometry.getAttribute('position').array
      }
      expect(frondVertices(0.19, 5)).toEqual(frondVertices(0.19, 5, 'other-palm'))
      expect(frondVertices(0.19, 5)).not.toEqual(frondVertices(0.71, 19))
    }
  })

  it('builds open, planked hulls with seats and oars in both boat orientations', () => {
    for (const category of ['sarcophagus', 'fallen-log'] as const) {
      const { object } = pack.buildProp(THREE, fixture(category), context)!
      expect(object.getObjectsByProperty('name', 'inner-hull-strake').length).toBeGreaterThan(2)
      expect(object.getObjectsByProperty('name', 'crosswise-thwart')).toHaveLength(3)
      expect(object.getObjectsByProperty('name', 'oar-blade')).toHaveLength(2)
    }
  })

  it.each(['lantern', 'brazier', 'campfire', 'candle-cluster'] as const)('lights and animates %s', category => {
    const built = pack.buildProp(THREE, fixture(category), { ...context, rand: () => 0 })!
    const emitter = built.object.getObjectByName('warm-flame') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const brightness = emitter.material.emissiveIntensity
    const light = built.lights![0]
    expect(light).toMatchObject({ color: '#ffc07d' })
    expect(light.flicker).toBeGreaterThan(0)
    built.animators![0](Math.PI / 9.2, 1 / 60)
    expect(emitter.material.emissiveIntensity).toBeGreaterThan(brightness)
  })

  it('keeps flat props grounded and applies an explicit light override', () => {
    const flat = fixture('map-roll', { layer: 'ground', sizeMm: { width: 420, height: 0, depth: 180 } })
    expectBounds(pack.buildProp(THREE, flat, context)!.object, flat.sizeMm)
    const glow = { color: '#8dd7ff', radiusMm: 1960, intensity: 1.75, flicker: 0.16 }
    const lit = pack.buildProp(THREE, fixture('lantern', { glow }), context)!
    expect(lit.lights).toMatchObject([{ color: glow.color, distance: 1.96, intensity: glow.intensity, flicker: glow.flicker }])
  })

  it('adds a harbor street-lamp point light only when glow is enabled', () => {
    const dark = pack.buildProp(THREE, fixture('street-lamp'), context)!
    expect(dark.lights).toHaveLength(0)
    const glow = { color: '#ffeac1', radiusMm: 2450, intensity: 2.4, flicker: 0.11 }
    const lit = pack.buildProp(THREE, fixture('street-lamp', { glow }), context)!
    expect(lit.lights).toMatchObject([{ color: glow.color, distance: 2.45, intensity: 2.4, flicker: 0.11 }])
  })

  it('accepts an embedded chart image on the navigation table', () => {
    const embeddedTexture = new THREE.Texture()
    const built = pack.buildProp(THREE, fixture('watch-table'), { ...context, embeddedTexture })!
    const chart = built.object.getObjectByName('navigation-chart') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    expect(chart.material.map).toBe(embeddedTexture)
    expect(built.object.getObjectByName('brass-compass')).toBeInstanceOf(THREE.Mesh)
    expect(built.object.getObjectByName('rolled-nautical-map')).toBeInstanceOf(THREE.Mesh)
    embeddedTexture.dispose()
  })
})
