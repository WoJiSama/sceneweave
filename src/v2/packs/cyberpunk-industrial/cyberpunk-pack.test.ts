/// <reference types="vitest/importMeta" />

import * as THREE from 'three'
import type { MaterialTriple, PropBuildContext } from '../../core/pack.js'
import type { MaterialCategory, PropCategory, PropV2, RoofMaterialKind, TimeOfDay, WallStyleKind, WeatherKind } from '../../core/world.js'
import { createCyberpunkIndustrialPack } from './index.js'

const { afterEach, describe, expect, it, vi } = import.meta.vitest!

const surfaces = [
  'wood-floor', 'stone-floor', 'basalt-floor', 'dirt-floor', 'ground-grass', 'ground-moss', 'ground-loam',
  'ground-gravel', 'ground-rock', 'water-stream', 'path-gravel', 'path-cobble', 'bridge-timber',
] as const satisfies readonly MaterialCategory[]
const roofs = ['terracotta', 'slate', 'wood-shingle', 'thatch', 'stone'] as const satisfies readonly RoofMaterialKind[]
const walls = ['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber'] as const satisfies readonly WallStyleKind[]
const times = ['dawn', 'noon', 'dusk', 'night'] as const satisfies readonly TimeOfDay[]
const weathers = ['clear', 'rain', 'snow', 'fog'] as const satisfies readonly WeatherKind[]
const context: PropBuildContext<THREE.Texture> = { rand: () => 0, quality: 'high' }

function materials(pack: ReturnType<typeof createCyberpunkIndustrialPack>): MaterialTriple<THREE.Texture>[] {
  return [
    ...surfaces.map(category => pack.getSurfaceMaterial(THREE, category)),
    ...roofs.map(kind => pack.getRoofMaterial(THREE, kind)),
    ...walls.flatMap(style => {
      const { exterior, interior, cap } = pack.getWallMaterials(THREE, style)
      return [exterior, interior, cap]
    }),
  ]
}

function stubCanvas() {
  const draw = vi.fn()
  const noop = () => {}
  const createElement = vi.fn((tag: string) => {
    expect(tag).toBe('canvas')
    const canvas = { width: 0, height: 0, getContext: (kind: string): object | null => kind === '2d' ? context : null }
    const context = {
      canvas, fillRect: draw, beginPath: noop, closePath: noop, ellipse: noop,
      moveTo: noop, lineTo: noop, fill: noop, stroke: noop,
    }
    return canvas
  })
  vi.stubGlobal('document', { createElement })
  return { createElement, draw }
}

function fixture(category: PropCategory, fields: Partial<PropV2> = {}): PropV2 {
  return {
    id: category, category, floorId: 'dock', name: category, positionMm: { x: 4000, y: -2000 },
    elevationMm: 180, rotationDeg: 90, scale: 1.25, sizeMm: { width: 1830, height: 975, depth: 640 },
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

const propLandmarks = {
  'trestle-table': 'console-screen', 'watch-table': 'display-stand', 'counter-kitchen': 'terminal-cabinet',
  'stone-altar': 'terminal-cabinet', crate: 'container-corner-post', 'grain-sack': 'tie-down-strap',
  barrel: 'coolant-lid-gauge', 'open-cask': 'exposed-coolant', cauldron: 'vat-rim',
  lantern: 'beacon-cap', brazier: 'ion-core', campfire: 'ion-core', 'candle-cluster': 'auxiliary-marker',
  'wooden-bench': 'bench-riveted-slat', 'stone-bench': 'bench-pier', stool: 'stool-footrest',
  bed: 'bunk-headboard', bedroll: 'bedroll-strap', sarcophagus: 'stasis-view-panel',
  'stove-masonry': 'reactor-emissive-vent', forge: 'vent-louver', anvil: 'press-die', 'tool-rack': 'hanging-tool',
  'market-stall': 'kiosk-visor', 'bridge-rail': 'upper-handrail', 'iron-cage': 'security-picket',
  'column-base': 'gantry-bollard', 'fallen-column': 'pipe-flange', 'fallen-log': 'pipe-saddle',
  'pine-tree': 'conifer-crown', 'broadleaf-tree': 'crown-center', 'willow-tree': 'hanging-willow', 'dead-tree': 'bare-twig',
  shrub: 'planter-foliage', fern: 'fern-frond', 'grass-tuft': 'planter-stem', 'flower-patch': 'cultivated-bloom',
  boulder: 'concrete-jersey-barrier', 'rubble-pile': 'exposed-rebar', tent: 'pitched-work-tarpaulin',
  'trail-sign': 'holo-direction-arrow',
  tableware: 'mess-tray', rucksack: 'cargo-duffel', 'map-roll': 'rugged-tablet-case', 'grave-slab': 'stasis-view-panel',
  'broken-statue': 'scattered-debris', 'burial-urn': 'drum-lid', 'ceremony-basin': 'exposed-coolant', 'chain-ring': 'lashing-bail',
  'street-lamp': 'street-lamp-neon-lens', 'stone-well': 'cooling-well-steel-grate', handcart: 'cargo-cart-tied-container',
  'notice-board': 'notice-terminal-screen', 'wooden-fence': 'industrial-fence-mesh-bar', 'hay-bale': 'compressed-salvage-block',
} satisfies Record<Exclude<PropCategory, 'generic'>, string>

const propCategories = Object.keys(propLandmarks) as (keyof typeof propLandmarks)[]

afterEach(() => vi.unstubAllGlobals())

describe('cyberpunk-industrial materials', () => {
  it('uses raised metal corners and leaves heavier oxidation on dockside wall panels', () => {
    const pack = createCyberpunkIndustrialPack()
    const styles = walls.map(style => pack.getFacadeStyle!(style)!)
    expect(styles.every(style => style.corner?.kind === 'post' && style.baseWeathering)).toBe(true)
    expect(new Set(styles.map(style => style.corner?.color)).size).toBe(walls.length)
    const plate = pack.getFacadeStyle!('ruins-stone')!
    const ribbed = pack.getFacadeStyle!('plaster-timber')!
    expect(plate.corner!.reliefMm).toBeGreaterThan(ribbed.corner!.reliefMm)
    expect(plate.baseWeathering!.patchesPerMeter).toBeGreaterThan(ribbed.baseWeathering!.patchesPerMeter)
  })

  it('provides plain PBR materials for every category in Node', () => {
    expect(typeof document).toBe('undefined')
    const pack = createCyberpunkIndustrialPack()
    expect(pack.id).toBe('cyberpunk-industrial')
    expect(pack.name).toBe('工业赛博朋克')
    for (const material of materials(pack)) {
      expect(material.color).toMatch(/^#[\da-f]{6}$/)
      expect(material.roughness).toBeGreaterThan(0)
      expect(material.roughness).toBeLessThanOrEqual(1)
      expect(material.metalness).toBeGreaterThanOrEqual(0)
      expect(material.metalness).toBeLessThanOrEqual(1)
      expect(material.repeatMeters?.every(size => size > 0)).toBe(true)
      expect(material).not.toHaveProperty('map')
      expect(material).not.toHaveProperty('bumpMap')
      expect(material).not.toHaveProperty('roughnessMap')
    }
    expect(pack.getSurfaceMaterial(THREE, 'water-stream')).toMatchObject({
      emissive: '#0e4c58', emissiveIntensity: 0.35, transparent: true,
    })
    for (const style of walls) expect(pack.getWallMaterials(THREE, style).trimColor).toBe('#2b3946')
    expect(() => pack.disposeTextures()).not.toThrow()
  })

  it('caches all three channels and disposes each cached texture once', () => {
    const { createElement, draw } = stubCanvas()
    const pack = createCyberpunkIndustrialPack()
    const first = materials(pack)
    const canvasCount = createElement.mock.calls.length
    const cached = materials(pack)
    expect(createElement).toHaveBeenCalledTimes(canvasCount)
    expect(draw).toHaveBeenCalled()
    const allTextures = new Set<THREE.Texture>()
    first.forEach(({ map, bumpMap, roughnessMap }, index) => {
      expect(map?.colorSpace).toBe(THREE.SRGBColorSpace)
      expect(bumpMap?.colorSpace).toBe(THREE.NoColorSpace)
      expect(roughnessMap?.colorSpace).toBe(THREE.NoColorSpace)
      expect(new Set([map, bumpMap, roughnessMap]).size).toBe(3)
      for (const channel of ['map', 'bumpMap', 'roughnessMap'] as const) {
        const texture = first[index][channel]!
        expect(texture).toBeInstanceOf(THREE.CanvasTexture)
        expect(texture.wrapS).toBe(THREE.RepeatWrapping)
        expect(texture.wrapT).toBe(THREE.RepeatWrapping)
        expect(texture.image).toMatchObject({ width: 256, height: 256 })
        expect(texture).toBe(cached[index][channel])
        allTextures.add(texture)
      }
    })
    expect(pack.getSurfaceMaterial(THREE, 'wood-floor').map).toBe(pack.getSurfaceMaterial(THREE, 'stone-floor').map)
    expect(pack.getRoofMaterial(THREE, 'terracotta').map).not.toBe(pack.getRoofMaterial(THREE, 'slate').map)
    expect(allTextures.size).toBe(canvasCount)
    const disposed = vi.fn()
    for (const texture of allTextures) texture.addEventListener('dispose', disposed)
    pack.disposeTextures()
    pack.disposeTextures()
    expect(disposed).toHaveBeenCalledTimes(allTextures.size)
    const regenerated = pack.getSurfaceMaterial(THREE, 'wood-floor').map
    expect(regenerated).toBeInstanceOf(THREE.CanvasTexture)
    expect(allTextures.has(regenerated!)).toBe(false)
    pack.disposeTextures()
  })

  it('uses the fallback when Canvas 2D is unavailable and can retry later', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    const pack = createCyberpunkIndustrialPack()
    expect(pack.getRoofMaterial(THREE, 'slate').map).toBeUndefined()
    stubCanvas()
    expect(pack.getRoofMaterial(THREE, 'slate').map).toBeInstanceOf(THREE.CanvasTexture)
    pack.disposeTextures()
  })
})

describe('cyberpunk-industrial atmosphere', () => {
  const pack = createCyberpunkIndustrialPack()
  const combinations = times.flatMap(time => weathers.map(weather => [time, weather] as const))

  it.each(combinations)('provides readable %s lighting in %s weather', (time, weather) => {
    const preset = pack.getAtmosphere(time, weather)
    expect(preset.lighting.skyTop).toMatch(/^#[\da-f]{6}$/)
    expect(preset.lighting.fogFarM).toBeGreaterThan(preset.lighting.fogNearM)
    expect(preset.lighting.ambientIntensity + preset.lighting.hemiIntensity).toBeGreaterThan(1)
    expect(preset.lighting.sunIntensity * preset.weather.sunMultiplier).toBeGreaterThan(0.4)
    expect(preset.lighting.exposure).toBeGreaterThan(0)
    expect(preset.weather.particleKind).toBe(weather === 'rain' || weather === 'snow' ? weather : 'none')
    if (weather === 'rain' || weather === 'snow') expect(preset.weather.particleCount).toBeGreaterThan(0)
    else expect(preset.weather.particleCount).toBe(0)
  })

  it('intensifies neon at night and shortens visibility in fog', () => {
    const night = pack.getAtmosphere('night', 'clear')
    expect(night.lighting).toMatchObject({
      pointLightMultiplier: 1.6, windowEmissiveColor: '#48e5ff', windowEmissiveIntensity: 1.45,
    })
    expect(night.lighting.windowEmissiveIntensity).toBeGreaterThan(pack.getAtmosphere('noon', 'clear').lighting.windowEmissiveIntensity)
    expect(pack.getAtmosphere('night', 'fog').weather.fogDensityMultiplier).toBeGreaterThan(night.weather.fogDensityMultiplier)
    expect(new Set(times.map(time => pack.getAtmosphere(time, 'clear').lighting.skyHorizon)).size).toBe(4)
  })
})

describe('cyberpunk-industrial props', () => {
  const pack = createCyberpunkIndustrialPack()

  it('builds seeded planter variants and preserves the legacy pine canopy', () => {
    const crowns = (rand: number, modelSeed?: number, id = 'planter-tree') =>
      pack.buildProp(THREE, fixture('pine-tree', { modelSeed, id }), { ...context, rand: () => rand })!.object
        .getObjectsByProperty('name', 'conifer-crown').map(node => [node.position.toArray(), node.scale.toArray()])
    expect(crowns(0.2)).toEqual(crowns(0.8))
    expect(crowns(0.2, 5)).toEqual(crowns(0.2, 5, 'other-id'))
    expect(crowns(0.2, 5)).not.toEqual(crowns(0.8, 19))
  })

  it.each(propCategories)('builds %s at its exact local bounds with contact shading', category => {
    const prop = fixture(category)
    for (const quality of ['high', 'balanced'] as const) {
      const built = pack.buildProp(THREE, prop, { ...context, quality })!
      expect(pack.canShareSeededModel?.(prop), category).toBe(!built.lights?.length && !built.animators?.length)
      const { object } = built
      expectBounds(object, prop.sizeMm)
      const part = object.getObjectByName(propLandmarks[category])
      expect(part).toBeInstanceOf(THREE.Mesh)
      const solid = object.children.flatMap(child => child.children).find(child => child.castShadow)
      expect(solid?.receiveShadow).toBe(true)
      const shadow = object.getObjectByName('contact-shadow') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
      expect(shadow.castShadow || shadow.receiveShadow).toBe(false)
      expect(shadow.material.transparent).toBe(true)
      const colors = shadow.geometry.getAttribute('color')
      expect(colors.getW(0)).toBeGreaterThan(0)
      expect(colors.getW(colors.count - 1)).toBe(0)
    }
  })

  it('leaves the generic fallback to the renderer', () => {
    const prop = fixture('generic')
    expect(pack.canShareSeededModel?.(prop)).toBe(false)
    expect(pack.buildProp(THREE, prop, context)).toBeNull()
  })

  it('uses cyberpunk frontage and bridge details', () => {
    expect(pack.getTownFrontageStyle?.()).toMatchObject({
      windowStyle: 'modern-panel', storeyTrim: 'metal-band', cornerStyle: 'flat-pilaster',
      terraceRailing: 'pipe-rail', stairhouseStyle: 'flat-box',
    })
    expect(pack.getBridgeStyle?.()).toMatchObject({ railingStyle: 'metal', stoneAbutments: false })
  })

  it.each([
    ['trestle-table', '#43ddf1'], ['barrel', '#43ddf1'], ['open-cask', '#43ddf1'], ['lantern', '#ffb35d'],
    ['brazier', '#43ddf1'], ['campfire', '#43ddf1'], ['candle-cluster', '#ffb35d'], ['stove-masonry', '#43ddf1'],
    ['forge', '#ffb35d'], ['market-stall', '#43ddf1'], ['sarcophagus', '#43ddf1'], ['trail-sign', '#43ddf1'],
    ['notice-board', '#43ddf1'], ['street-lamp', '#43ddf1'],
  ] as const)('provides %s with a local %s point light', (category, color) => {
    const prop = fixture(category)
    const built = pack.buildProp(THREE, prop, context)!
    expect(built.lights?.[0]).toMatchObject({ color })
    const light = built.lights![0]
    expect(light.intensity).toBeGreaterThan(0)
    expect(light.distance).toBeGreaterThan(0)
    expect(light.y).toBeGreaterThan(0)
    expect(light.y).toBeLessThanOrEqual(prop.sizeMm.height / 1000)
    expect(Math.abs(light.x)).toBeLessThanOrEqual(prop.sizeMm.width / 2000)
    expect(Math.abs(light.z)).toBeLessThanOrEqual(prop.sizeMm.depth / 2000)
  })

  it('uses cyan and amber street-lamp lights and extinguishes a null glow', () => {
    for (const color of ['#43ddf1', '#ffb35d']) {
      const glow = { color, radiusMm: 2600, intensity: 2.7, flicker: 0.1 }
      const built = pack.buildProp(THREE, fixture('street-lamp', { glow }), context)!
      expect(built.object.getObjectByName('street-lamp-neon-lens')).toBeInstanceOf(THREE.Mesh)
      expect(built.lights).toMatchObject([{ color, intensity: 2.7, distance: 2.6, flicker: 0.1 }])
    }
    const dark = pack.buildProp(THREE, fixture('street-lamp', { glow: null }), context)!
    expect(dark.lights).toHaveLength(0)
    const lens = dark.object.getObjectByName('street-lamp-neon-lens') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    expect(lens.material.emissive.getHex()).toBe(0)
  })

  it.each(['lantern', 'brazier', 'campfire', 'candle-cluster'] as const)('pulses the %s emitter', category => {
    const built = pack.buildProp(THREE, fixture(category), context)!
    const emitter = built.object.getObjectByName('beacon-emitter') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const base = emitter.material.emissiveIntensity
    const animate = built.animators![0]
    animate(Math.PI / 5.6, 1 / 60)
    expect(emitter.material.emissiveIntensity).toBeCloseTo(base * 1.12)
    expect(built.lights![0].flicker).toBeGreaterThan(0)
    animate(Math.PI / 2.8, 1 / 60)
    expect(emitter.material.emissiveIntensity).toBeCloseTo(base)
  })

  it('preserves explicit glow settings and accepts zero-height props', () => {
    const prop = fixture('map-roll', { sizeMm: { width: 320, height: 0, depth: 140 }, layer: 'ground' })
    const flat = pack.buildProp(THREE, prop, context)!
    expectBounds(flat.object, prop.sizeMm)
    const glow = { color: '#d39fff', radiusMm: 2400, intensity: 3.4, flicker: 0.25 }
    const lantern = pack.buildProp(THREE, fixture('lantern', { glow }), context)!
    expect(lantern.lights).toMatchObject([{ color: glow.color, distance: 2.4, intensity: glow.intensity, flicker: glow.flicker }])
  })

  it('leaves generic volumes and cards to the renderer', () => {
    const embeddedTexture = new THREE.Texture()
    for (const volumeKind of ['box', 'flat'] as const) {
      expect(pack.buildProp(THREE, fixture('generic', { volumeKind }), { ...context, embeddedTexture })).toBeNull()
    }
    embeddedTexture.dispose()
  })
})
