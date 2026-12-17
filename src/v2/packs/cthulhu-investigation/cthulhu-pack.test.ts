/// <reference types="vitest/importMeta" />

import * as THREE from 'three'
import type { MaterialTriple, PropBuildContext } from '../../core/pack.js'
import { environmentSchema, propSchema, roofSchema } from '../../core/validate.js'
import type { EnvironmentV2, MaterialCategory, PropCategory, PropV2, WallStyleKind } from '../../core/world.js'
import { getCthulhuAtmosphere } from './atmosphere.js'
import { createCthulhuInvestigationPack } from './index.js'

const { afterEach, describe, expect, it, vi } = import.meta.vitest!

const surfaces = [
  'wood-floor', 'stone-floor', 'basalt-floor', 'dirt-floor', 'ground-grass', 'ground-moss',
  'ground-loam', 'ground-gravel', 'ground-rock', 'water-stream', 'path-gravel', 'path-cobble', 'bridge-timber',
] as const satisfies readonly MaterialCategory[]
const walls = ['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber'] as const satisfies readonly WallStyleKind[]
const roofs = roofSchema.shape.material.options
const times = environmentSchema.shape.timeOfDay.options
const weathers = environmentSchema.shape.weather.options
const hex = /^#[\da-f]{6}$/i
const context: PropBuildContext<THREE.Texture> = { rand: () => 0.28, quality: 'high' }

type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
type Pack = ReturnType<typeof createCthulhuInvestigationPack>

function materials(pack: Pack): MaterialTriple<THREE.Texture>[] {
  return [
    ...surfaces.map(category => pack.getSurfaceMaterial(THREE, category)),
    ...roofs.map(kind => pack.getRoofMaterial(THREE, kind)),
    ...walls.flatMap(style => {
      const { exterior, interior, cap } = pack.getWallMaterials(THREE, style)
      return [exterior, interior, cap]
    }),
  ]
}

function expectFallback(material: MaterialTriple<THREE.Texture>): void {
  expect(material.color).toMatch(hex)
  expect(material.roughness).toBeGreaterThan(0)
  expect(material.roughness).toBeLessThanOrEqual(1)
  expect(material.metalness).toBeGreaterThanOrEqual(0)
  expect(material.metalness).toBeLessThanOrEqual(1)
  expect(material.bumpScale).toBeGreaterThan(0)
  expect(material.repeatMeters).toHaveLength(2)
  expect(material.repeatMeters?.every(metres => Number.isFinite(metres) && metres > 0)).toBe(true)
  expect([material.map, material.bumpMap, material.roughnessMap]).toEqual([undefined, undefined, undefined])
}

function stubCanvas() {
  const palettes = new Map<unknown, Set<string>>()
  const createElement = vi.fn((tag: string) => {
    expect(tag).toBe('canvas')
    const colors = new Set<string>()
    const canvas = { width: 0, height: 0, getContext: (kind: string): object | null => kind === '2d' ? context : null }
    const noop = () => {}
    const context = {
      canvas,
      fillStyle: '', strokeStyle: '', globalAlpha: 1,
      beginPath: noop, closePath: noop, ellipse: noop, moveTo: noop, lineTo: noop,
      fill: () => colors.add(context.fillStyle), fillRect: () => colors.add(context.fillStyle),
      stroke: () => colors.add(context.strokeStyle),
    }
    palettes.set(canvas, colors)
    return canvas
  })
  vi.stubGlobal('document', { createElement })
  return { createElement, palettes }
}

function fixture(category: PropCategory, fields: Partial<PropV2> = {}): PropV2 {
  return {
    id: category, category, floorId: 'manor', name: category, positionMm: { x: 4000, y: -2000 },
    elevationMm: 180, rotationDeg: 73, scale: 1.25, sizeMm: { width: 1830, height: 975, depth: 640 },
    layer: 'object', visibility: 'public', ...fields,
  }
}

function expectBounds(object: THREE.Object3D, { width, height, depth }: PropV2['sizeMm']): void {
  for (const precise of [true, false]) {
    const bounds = new THREE.Box3().setFromObject(object, precise)
    expect(bounds.isEmpty()).toBe(false)
    expect(bounds.min.x).toBeCloseTo(-width / 2000, 6)
    expect(bounds.max.x).toBeCloseTo(width / 2000, 6)
    expect(bounds.min.y).toBeCloseTo(0, 6)
    expect(bounds.max.y).toBeCloseTo(height / 1000, 6)
    expect(bounds.min.z).toBeCloseTo(-depth / 2000, 6)
    expect(bounds.max.z).toBeCloseTo(depth / 2000, 6)
  }
}

const landmarks = {
  'trestle-table': 'leather-bound-tome', 'watch-table': 'clue-dossier', 'wooden-bench': 'oak-bench-slat',
  stool: 'tufted-stool-cushion', 'counter-kitchen': 'colored-book-spine', 'stove-masonry': 'marble-mantel', bed: 'four-poster-bedpost',
  barrel: 'specimen-cask-lid', 'open-cask': 'damp-cask-interior', crate: 'trunk-brass-clasp', 'grain-sack': 'stitched-grain-sack',
  cauldron: 'cast-cauldron-rim', lantern: 'lantern-wrought-iron-mullion', tableware: 'porcelain-teapot-handle',
  'market-stall': 'market-awning', anvil: 'blacksmith-anvil', forge: 'glowing-ember', 'tool-rack': 'hanging-tool-head',
  'pine-tree': 'windswept-pine-bough', 'broadleaf-tree': 'autumn-tree-crown', 'willow-tree': 'drooping-willow-foliage',
  'dead-tree': 'bare-tree-twig', shrub: 'scrub-leaf-cluster', fern: 'fern-leaflet', 'grass-tuft': 'plant-tip',
  'flower-patch': 'faded-garden-flower', boulder: 'coastal-granite-boulder', 'fallen-log': 'exposed-oak-endgrain', tent: 'field-tent-canvas',
  campfire: 'campfire-split-log', bedroll: 'wool-bedroll', 'trail-sign': 'arkham-direction-arrow', rucksack: 'investigator-leather-satchel',
  'map-roll': 'town-chart-parchment-roll', 'bridge-rail': 'bridge-iron-scroll', sarcophagus: 'vitrine-lid-glass',
  'grave-slab': 'grave-carved-wreath', 'broken-statue': 'broken-statue-head', 'stone-altar': 'emerald-rune',
  brazier: 'patinated-ritual-bowl', 'candle-cluster': 'brass-candelabra-foot', 'burial-urn': 'burial-urn',
  'ceremony-basin': 'ceremony-basin-bronze-bowl', 'column-base': 'column-fluting', 'fallen-column': 'broken-column-core',
  'stone-bench': 'carved-garden-bench-seat', 'rubble-pile': 'scattered-ashlar', 'iron-cage': 'wrought-cage-picket',
  'chain-ring': 'forged-mooring-ring', 'street-lamp': 'street-lamp-fluted-column',
  'stone-well': 'old-well-mossy-stone-course', handcart: 'mail-cart-leather-suitcase',
  'notice-board': 'town-notice-glass-case-frame', 'wooden-fence': 'garden-fence-brick-pier', 'hay-bale': 'straw-bale-coarse-straw',
  generic: 'catalogued-specimen',
} satisfies Record<PropCategory, string>

afterEach(() => vi.unstubAllGlobals())

describe('cthulhu-investigation materials', () => {
  it('uses period town frontage and bridge details', () => {
    const pack = createCthulhuInvestigationPack()
    expect(pack.getTownFrontageStyle?.()).toMatchObject({
      windowStyle: 'tall-sash', storeyTrim: 'stone-belt', cornerStyle: 'stone-quoin',
      terraceRailing: 'stone-parapet', stairhouseStyle: 'flat-box',
    })
    expect(pack.getBridgeStyle?.()).toMatchObject({ railingStyle: 'standard', stoneAbutments: true, abutmentColor: '#6f6c61' })
  })

  it('contrasts weathered stone quoins with half-timbered facade posts', () => {
    const pack = createCthulhuInvestigationPack()
    const styles = walls.map(style => pack.getFacadeStyle!(style)!)
    expect(styles.map(style => style.corner?.kind)).toEqual(['quoins', 'post', 'quoins', 'post'])
    expect(new Set(styles.map(style => style.corner?.color)).size).toBe(walls.length)
    expect(styles[2].baseWeathering!.patchesPerMeter).toBeGreaterThan(styles[3].baseWeathering!.patchesPerMeter)
  })

  it('identifies the pack and supplies every material without a DOM', () => {
    expect(typeof document).toBe('undefined')
    const pack = createCthulhuInvestigationPack()
    expect(pack).toMatchObject({ id: 'cthulhu-investigation', name: '克苏鲁调查', description: expect.stringContaining('1920s Arkham') })
    for (const material of materials(pack)) expectFallback(material)
    for (const style of walls) expect(pack.getWallMaterials(THREE, style).trimColor).toMatch(hex)
    expect(pack.getSurfaceMaterial(THREE, 'water-stream')).toMatchObject({ transparent: true, opacity: 0.89 })
    expect(() => pack.disposeTextures()).not.toThrow()
  })

  it('returns independent material metadata and recovers when a canvas context becomes available', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    const pack = createCthulhuInvestigationPack()
    const wood = pack.getSurfaceMaterial(THREE, 'wood-floor')
    expectFallback(wood)
    wood.repeatMeters![0] = -1
    expectFallback(pack.getSurfaceMaterial(THREE, 'wood-floor'))
    stubCanvas()
    expect(pack.getSurfaceMaterial(THREE, 'wood-floor').map).toBeInstanceOf(THREE.CanvasTexture)
    pack.disposeTextures()
  })

  it('paints distinct color, bump, and roughness channels and disposes all cached maps exactly once', () => {
    const { createElement, palettes } = stubCanvas()
    const pack = createCthulhuInvestigationPack()
    const first = materials(pack)
    const canvasCount = createElement.mock.calls.length
    const second = materials(pack)
    expect(createElement).toHaveBeenCalledTimes(canvasCount)
    expect(new Set(first.slice(0, surfaces.length + roofs.length).map(material => material.map)).size).toBe(surfaces.length + roofs.length)

    const textures = new Set<THREE.Texture>()
    first.forEach(({ map, bumpMap, roughnessMap }, index) => {
      expect(new Set([map, bumpMap, roughnessMap]).size).toBe(3)
      expect(map?.colorSpace).toBe(THREE.SRGBColorSpace)
      expect(bumpMap?.colorSpace).toBe(THREE.NoColorSpace)
      expect(roughnessMap?.colorSpace).toBe(THREE.NoColorSpace)
      expect(palettes.get(bumpMap!.image)).not.toEqual(palettes.get(roughnessMap!.image))
      for (const channel of ['map', 'bumpMap', 'roughnessMap'] as const) {
        const texture = first[index][channel]!
        expect(texture).toBeInstanceOf(THREE.CanvasTexture)
        expect(texture).toBe(second[index][channel])
        expect(texture.image).toMatchObject({ width: 256, height: 256 })
        expect(palettes.get(texture.image)?.size).toBeGreaterThanOrEqual(3)
        expect(texture.wrapS).toBe(THREE.RepeatWrapping)
        expect(texture.wrapT).toBe(THREE.RepeatWrapping)
        textures.add(texture)
      }
    })
    expect(textures.size).toBe(canvasCount)
    const disposals = [...textures].map(texture => {
      const dispose = vi.fn()
      texture.addEventListener('dispose', dispose)
      return dispose
    })
    pack.disposeTextures()
    pack.disposeTextures()
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1)
    const regenerated = pack.getSurfaceMaterial(THREE, 'wood-floor').map!
    expect(regenerated).toBeInstanceOf(THREE.CanvasTexture)
    expect(textures.has(regenerated)).toBe(false)
    expect(palettes.get(regenerated.image)).toEqual(palettes.get(first[0].map!.image))
    pack.disposeTextures()
  })
})

describe('cthulhu-investigation atmosphere', () => {
  const pack = createCthulhuInvestigationPack()

  it.each(times.flatMap(time => weathers.map(weather => [time, weather] as const)))('supports %s in %s weather', (timeOfDay, weather) => {
    const env: EnvironmentV2 = { timeOfDay, weather, artStyle2D: 'original', sunAzimuthDeg: 25, sunElevationDeg: 15 }
    const atmosphere = getCthulhuAtmosphere(env)
    expect(atmosphere).toEqual(pack.getAtmosphere(timeOfDay, weather))
    const { lighting, weather: conditions } = atmosphere
    for (const color of [lighting.skyTop, lighting.skyHorizon, lighting.skyBottom, lighting.fogColor,
      lighting.sunColor, lighting.hemiSkyColor, lighting.hemiGroundColor, lighting.ambientColor,
      lighting.windowEmissiveColor, conditions.particleColor]) expect(color).toMatch(hex)
    expect(lighting.sunPosition.every(Number.isFinite)).toBe(true)
    expect(lighting.sunPosition[1]).toBeGreaterThan(0)
    expect(lighting.fogNearM).toBeGreaterThan(0)
    expect(lighting.fogFarM).toBeGreaterThan(lighting.fogNearM)
    for (const value of [lighting.sunIntensity, lighting.hemiIntensity, lighting.ambientIntensity, lighting.exposure,
      lighting.windowEmissiveIntensity, lighting.pointLightMultiplier, conditions.fogDensityMultiplier, conditions.sunMultiplier]) {
      expect(Number.isFinite(value) && value > 0).toBe(true)
    }
    const particles = weather === 'rain' || weather === 'snow'
    expect(conditions.particleKind).toBe(particles ? weather : 'none')
    expect(Number.isInteger(conditions.particleCount)).toBe(true)
    expect(conditions.particleCount > 0).toBe(particles)
  })

  it('keeps amber windows visible against teal night light and draws heavy fog closer', () => {
    const noon = pack.getAtmosphere('noon', 'clear')
    const night = pack.getAtmosphere('night', 'clear')
    const fog = pack.getAtmosphere('night', 'fog')
    expect(new Set(times.map(time => pack.getAtmosphere(time, 'clear').lighting.skyHorizon)).size).toBe(times.length)
    expect(new THREE.Color(night.lighting.sunColor).g).toBeGreaterThan(new THREE.Color(night.lighting.sunColor).r)
    expect(new THREE.Color(night.lighting.windowEmissiveColor).r).toBeGreaterThan(new THREE.Color(night.lighting.windowEmissiveColor).b)
    expect(night.lighting.windowEmissiveIntensity).toBeGreaterThan(noon.lighting.windowEmissiveIntensity)
    expect(night.lighting.pointLightMultiplier).toBeGreaterThan(noon.lighting.pointLightMultiplier)
    const effectiveFogFar = fog.lighting.fogFarM / fog.weather.fogDensityMultiplier
    expect(effectiveFogFar).toBeGreaterThan(20)
    expect(effectiveFogFar).toBeLessThan(night.lighting.fogFarM / 2)
    expect(fog.weather.sunMultiplier).toBeLessThan(pack.getAtmosphere('night', 'rain').weather.sunMultiplier)

    night.lighting.sunPosition[1] = -99
    night.weather.sunMultiplier = 42
    expect(pack.getAtmosphere('night', 'clear').lighting.sunPosition[1]).toBeGreaterThan(0)
    expect(pack.getAtmosphere('night', 'clear').weather.sunMultiplier).toBe(1)
  })
})

describe('cthulhu-investigation props', () => {
  const pack = createCthulhuInvestigationPack()

  it('varies gnarled pine and broadleaf roots independently of instance identity', () => {
    for (const category of ['pine-tree', 'broadleaf-tree'] as const) {
      const roots = (rand: number, modelSeed: number, id: string = category) =>
        pack.buildProp(THREE, fixture(category, { modelSeed, id }), { ...context, rand: () => rand })!.object
          .getObjectsByProperty('name', 'exposed-tree-root').map(root => root.position.toArray())
      expect(roots(0.2, 5)).toEqual(roots(0.2, 5, 'other-id'))
      expect(roots(0.2, 5)).not.toEqual(roots(0.8, 19))
    }
  })

  it.each(propSchema.shape.category.options)('builds %s with a distinct mesh and exact grounded bounds in both quality tiers', category => {
    const prop = fixture(category)
    for (const quality of ['high', 'balanced'] as const) {
      const built = pack.buildProp(THREE, prop, { ...context, quality })!
      expect(built.object.getObjectByName(landmarks[category])).toBeInstanceOf(THREE.Mesh)
      expectBounds(built.object, prop.sizeMm)
      expect(pack.canShareSeededModel?.(prop), category).toBe(!built.lights?.length && !built.animators?.length)
      const meshes: Mesh[] = []
      built.object.traverse(node => {
        expect(node.scale.toArray().every(Number.isFinite)).toBe(true)
        if (node instanceof THREE.Mesh) meshes.push(node)
      })
      expect(meshes.length).toBeGreaterThan(1)
      expect(meshes.some(mesh => mesh.castShadow && mesh.receiveShadow)).toBe(true)
      for (const { geometry, material } of meshes) {
        const positions = geometry.getAttribute('position')
        expect(positions.count > 0 && positions.array.every(Number.isFinite)).toBe(true)
        expect(material.color.toArray().every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 1)).toBe(true)
      }
    }
  })

  it.each([
    ['trestle-table', 'banker-lamp-bulb', '#ffc079'], ['watch-table', 'banker-lamp-bulb', '#ffc079'],
    ['stove-masonry', 'glowing-ember', '#ffc079'], ['lantern', 'gaslamp-flame', '#ffc079'],
    ['candle-cluster', 'candelabra-flame', '#ffc079'], ['brazier', 'green-ritual-flame', '#b0f0ba'],
    ['street-lamp', 'street-lamp-flame', '#ffc079'],
  ] as const)('lights the %s from its local emitter', (category, name, color) => {
    const prop = fixture(category)
    const built = pack.buildProp(THREE, prop, context)!
    const mesh = built.object.getObjectByName(name) as Mesh
    expect(mesh.material.emissive.getHexString()).toBe(color.slice(1))
    const light = built.lights![0]
    expect(light.color).toBe(color)
    expect(light.intensity).toBeGreaterThan(0)
    expect(light.distance).toBeGreaterThan(0)
    expect(light.y).toBeGreaterThan(0)
    expect(light.y).toBeLessThanOrEqual(prop.sizeMm.height / 1000)
    expect(Math.abs(light.x)).toBeLessThanOrEqual(prop.sizeMm.width / 2000)
    expect(Math.abs(light.z)).toBeLessThanOrEqual(prop.sizeMm.depth / 2000)
    if (light.flicker) {
      const original = mesh.material.emissiveIntensity
      for (const animate of built.animators!) animate(0.5, 1 / 60)
      expect(mesh.material.emissiveIntensity).toBeGreaterThan(0)
      expect(mesh.material.emissiveIntensity).not.toBeCloseTo(original, 4)
    }
  })

  it('extinguishes the 1920s street lamp when glow is null', () => {
    const dark = pack.buildProp(THREE, fixture('street-lamp', { glow: null }), context)!
    expect(dark.lights).toHaveLength(0)
    expect(dark.object.getObjectByName('street-lamp-flame')).toBeUndefined()
  })

  it('preserves explicit glow settings and the exact dimensions of a flat chart', () => {
    const chart = fixture('map-roll', { sizeMm: { width: 490, height: 0, depth: 210 }, layer: 'ground' })
    expectBounds(pack.buildProp(THREE, chart, context)!.object, chart.sizeMm)
    const glow = { color: '#e3c5f9', radiusMm: 2300, intensity: 3.1, flicker: 0.12 }
    const lit = pack.buildProp(THREE, fixture('lantern', { glow }), context)!
    expect(lit.lights?.[0]).toMatchObject({ color: glow.color, intensity: glow.intensity, distance: 2.3, flicker: glow.flicker })
  })

  it('uses an embedded image on the generic prop plaque', () => {
    const embeddedTexture = new THREE.Texture()
    const built = pack.buildProp(THREE, fixture('generic'), { ...context, embeddedTexture })!
    const image = built.object.getObjectByName('catalog-plaque-image') as Mesh
    expect(image.material.map).toBe(embeddedTexture)
    embeddedTexture.dispose()
  })
})
