import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import type { TownMaterialsContext, TownRoofTone, WallStyleKind } from '@sceneweave/core'
import { createFantasyMedievalPack } from './index.js'

const tones: TownRoofTone[] = ['clay', 'ochre', 'slate', 'sage', 'teal', 'plum']
const styles: WallStyleKind[] = ['plaster-timber', 'tavern-masonry', 'timber-cabin', 'ruins-stone']
const levels: NonNullable<TownMaterialsContext['weatheringLevel']>[] = ['clean', 'lived-in', 'weathered', 'ruined']
const roofMaterials: NonNullable<TownMaterialsContext['roofMaterial']>[] = ['terracotta', 'slate', 'wood-shingle', 'thatch', 'stone']

function pixels(map: THREE.Texture | undefined) {
  expect(map).toBeInstanceOf(THREE.DataTexture)
  const { data, width, height } = (map as THREE.DataTexture).image
  const bytes = data as Uint8ClampedArray
  return { width, height, bytes, red: bytes.filter((_, i) => i % 4 === 0), alpha: bytes.filter((_, i) => i % 4 === 3) }
}

function range(bytes: Uint8ClampedArray) {
  const sorted = bytes.slice().sort()
  return sorted.at(-1)! - sorted[0]
}

function channels(color: string) {
  return [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16))
}

function expectTileEdges(map: THREE.Texture | undefined) {
  const { bytes, width, height } = pixels(map)
  for (const vertical of [false, true]) {
    const length = vertical ? width : height
    const last = (vertical ? height : width) - 1
    const at = (line: number, along: number) => bytes[(vertical ? line * width + along : along * width + line) * 4]
    let seam = 0, neighbor = 0
    for (let i = 0; i < length; i++) {
      seam += Math.abs(at(0, i) - at(last, i))
      neighbor += (Math.abs(at(0, i) - at(1, i)) + Math.abs(at(last, i) - at(last - 1, i))) / 2
    }
    expect(seam / length).toBeLessThan(neighbor / length * 2.5 + 3)
  }
}

function expectMaps(material: { map?: THREE.Texture; bumpMap?: THREE.Texture; roughnessMap?: THREE.Texture }, name: string) {
  for (const [map, suffix] of [[material.map, 'color'], [material.bumpMap, 'height'], [material.roughnessMap, 'roughness']] as const) {
    expect(map).toMatchObject({ name: `fantasy-medieval/town/${name}/${suffix}`, wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4 })
    expect(map!.colorSpace).toBe(suffix === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace)
    const { width, height, alpha } = pixels(map)
    expect([width, height]).toEqual([256, 256])
    expect(alpha.every(byte => byte === 255)).toBe(true)
  }
  const { bytes } = pixels(material.map)
  expect(bytes.some((byte, index) => index % 4 === 0 && (byte !== bytes[index + 1] || byte !== bytes[index + 2]))).toBe(true)
}

describe('fantasy town surfaces', () => {
  it('uses the same noon lighting for town surfaces and other scenes', () => {
    const { getAtmosphere } = createFantasyMedievalPack()
    const base = getAtmosphere('noon', 'clear')
    expect(base.lighting).toMatchObject({ exposure: 1.02, fogNearM: 38, fogFarM: 145 })
    expect(getAtmosphere('noon', 'clear', { townSurface: true })).toEqual(base)
    expect(getAtmosphere('noon', 'clear', { townSurface: false })).toEqual(base)
    expect(getAtmosphere('noon', 'rain', { townSurface: true })).toEqual(getAtmosphere('noon', 'rain'))
    expect(getAtmosphere('dusk', 'clear', { townSurface: true })).toEqual(getAtmosphere('dusk', 'clear'))
  })

  it('exposes medieval frontage and bridge styles', () => {
    const pack = createFantasyMedievalPack()
    expect(pack.getTownFrontageStyle!()).toEqual({ windowStyle: 'medieval-mullion', storeyTrim: 'timber-beam',
      cornerStyle: 'timber-post', terraceRailing: 'timber-post-rail', stairhouseStyle: 'pitched-timber',
      groundDadoHeightMm: 860, roofTrimColor: '#3d291c',
      minRoofPitchDeg: 44, extraRoofOverhangMm: 140, upperJettyMm: 115 })
    expect(pack.getBridgeStyle!()).toEqual({ railingStyle: 'heavy-timber', stoneAbutments: true,
      abutmentColor: '#a59a86', plankToneSpread: 0.24 })
  })

  it('provides distinct textured wall skins and a separate tavern dado', () => {
    const pack = createFantasyMedievalPack()
    const all = styles.map(style => pack.getTownMaterials!(THREE, style, 'clay'))
    const names = ['plaster', 'tavern-plaster', 'timber', 'ruins-stone']
    const bumpScales = [0.015, 0.015, 0.021, 0.024]
    const repeats = [[2.4, 2.4], [2.4, 2.4], [2.6, 2.4], [2.6, 2.3]]
    expect(new Set(all.map(({ wall }) => wall.map)).size).toBe(4)
    for (let i = 0; i < all.length; i++) {
      const { wall } = all[i]
      expectMaps(wall, names[i])
      expect(wall.bumpScale).toBe(bumpScales[i])
      expect(wall.repeatMeters).toEqual(repeats[i])
      expect(range(pixels(wall.map).red)).toBeGreaterThan(25)
      expect(range(pixels(wall.bumpMap).red)).toBeGreaterThan(15)
      expectTileEdges(wall.map)
      expectTileEdges(wall.bumpMap)
    }
    expect(channels(all[0].wall.color).every((channel, i) => channel <= channels('#d6c3a5')[i])).toBe(true)
    expect(all[1].wall.color).toBe('#cdb896')
    expect(all[2].wall.color).toBe('#8c694b')
    expect(all[3].wall.color).toBe('#8e8777')
    expect(all[0].groundDado).toBeUndefined()
    expect(all[2].groundDado).toBeUndefined()
    const dado = all[1].groundDado!
    expectMaps(dado, 'dado')
    expect(dado).toMatchObject({ bumpScale: 0.022, repeatMeters: [2.4, 1.2] })
    expect(dado.map).not.toBe(all[1].wall.map)
    expect(all[1]).toMatchObject({ trimColor: '#4c3423', beamColor: '#3f2a1c', sillColor: '#8f8472',
      doorColor: '#66462f', glassColor: '#4d5d63', ironColor: '#3a3632' })
    pack.disposeTextures?.()
  })

  it('selects natural roof colors and material-specific images without duplicating them for finishes', () => {
    const pack = createFantasyMedievalPack()
    const town = pack.getTownMaterials!
    const colors = ['#9d533c', '#a87444', '#596471', '#6d7550', '#516863', '#74504c']
    const defaults = ['terracotta', 'wood-shingle', 'slate', 'wood-shingle', 'slate', 'terracotta']
    for (let i = 0; i < tones.length; i++) {
      const material = town(THREE, 'plaster-timber', tones[i])
      expect(material.roof.color).toBe(colors[i])
      expectMaps(material.roof, defaults[i])
      expect(town(THREE, 'plaster-timber', tones[i])).toBe(material)
    }
    const roofs = roofMaterials.map(roofMaterial => town(THREE, 'plaster-timber', 'clay', { roofMaterial }).roof)
    expect(new Set(roofs.map(roof => roof.map)).size).toBe(4)
    expect(roofs[4].map).toBe(roofs[1].map)
    expect(roofs.map(roof => roof.bumpScale)).toEqual([0.024, 0.019, 0.02, 0.019, 0.022])
    expectMaps(roofs[3], 'thatch')
    for (let i = 0; i < 4; i++) expect(range(pixels(roofs[i].bumpMap).red)).toBeGreaterThan(40)

    const base = town(THREE, 'plaster-timber', 'clay', { roofMaterial: 'slate', weatheringLevel: 'weathered', variant: 0 })
    for (const level of levels) for (let variant = 0; variant < 4; variant++) {
      const finish = town(THREE, 'plaster-timber', 'clay', { roofMaterial: 'slate', weatheringLevel: level, variant })
      expect(finish.wall.map).toBe(base.wall.map)
      expect(finish.wall.bumpMap).toBe(base.wall.bumpMap)
      expect(finish.wall.roughnessMap).toBe(base.wall.roughnessMap)
      expect(finish.roof.map).toBe(base.roof.map)
      expect(finish.roof.bumpMap).toBe(base.roof.bumpMap)
      expect(finish.roof.roughnessMap).toBe(base.roof.roughnessMap)
      expect(channels(finish.wall.color).every((channel, i) => channel <= channels('#d6c3a5')[i])).toBe(true)
      expect(finish.wall.roughness).toBeGreaterThanOrEqual(0.88)
      expect(finish.wall.roughness).toBeLessThanOrEqual(0.99)
    }
    for (const weatheringLevel of levels) {
      const wallColors = Array.from({ length: 4 }, (_, variant) =>
        town(THREE, 'plaster-timber', 'clay', { weatheringLevel, variant }).wall.color)
      expect(new Set(wallColors).size).toBe(4)
    }
    expect(town(THREE, 'plaster-timber', 'clay', { roofMaterial: 'slate', variant: -1 }))
      .toBe(town(THREE, 'plaster-timber', 'clay', { roofMaterial: 'slate', variant: 3 }))
    expect(town(THREE, 'plaster-timber', 'clay', { roofMaterial: 'slate', variant: 4 })).toBe(base)
    expect(town(THREE, 'plaster-timber', 'clay', { roofMaterial: 'slate', variant: 1 })).not.toBe(base)
    expect(town(THREE, 'plaster-timber', 'clay', { roofMaterial: 'terracotta' })).not.toBe(base)
    const clean = town(THREE, 'timber-cabin', 'clay', { weatheringLevel: 'clean' })
    const ruined = town(THREE, 'timber-cabin', 'clay', { weatheringLevel: 'ruined' })
    expect(clean.wall.color).not.toBe(ruined.wall.color)
    expect(clean.wall.roughness).toBeLessThan(ruined.wall.roughness)
    expect(clean.wall.bumpScale).toBeCloseTo(0.021 * 0.78)
    expect(ruined.wall.bumpScale).toBeCloseTo(0.021 * 1.18)
    const plasterFinishes = levels.map(weatheringLevel => town(THREE, 'plaster-timber', 'clay', { weatheringLevel }).wall.color)
    expect(new Set(plasterFinishes).size).toBe(4)
    pack.disposeTextures?.()
  })

  it('offers separate weathered paving, stone, grass and earth with fallback for other ground', () => {
    const pack = createFantasyMedievalPack()
    const getGround = pack.getTownGroundMaterial!
    const street = getGround(THREE, 'path-cobble')!
    const pavement = getGround(THREE, 'stone-floor')!
    const lawn = getGround(THREE, 'ground-grass')!
    const earth = getGround(THREE, 'ground-gravel')!
    const { terrace } = pack.getTownMaterials!(THREE, styles[0], tones[0])
    expectMaps(street, 'paving')
    expectMaps(pavement, 'stone-floor')
    expectMaps(lawn, 'grass')
    expectMaps(earth, 'gravel')
    expect(street).toMatchObject({ bumpScale: 0.019, repeatMeters: [2, 1.8] })
    expect(pavement).toMatchObject({ bumpScale: 0.017, repeatMeters: [2.3, 1.9] })
    expect(lawn).toMatchObject({ bumpScale: 0.015, repeatMeters: [3.2, 3.2] })
    expect(earth).toMatchObject({ bumpScale: 0.016, repeatMeters: [2.2, 2.2] })
    expect(terrace).toMatchObject({ color: '#9c9282', bumpScale: 0.016 })
    expect(terrace.map).toBe(pavement.map)
    expect(terrace.bumpMap).toBe(pavement.bumpMap)
    expect(street.map).not.toBe(pavement.map)
    expect(lawn.map).not.toBe(earth.map)
    expect(range(pixels(lawn.map).red)).toBeGreaterThan(35)
    expect(range(pixels(earth.map).red)).toBeGreaterThan(35)
    expect(range(pixels(lawn.bumpMap).red)).toBeGreaterThan(20)
    expect(range(pixels(earth.bumpMap).red)).toBeGreaterThan(20)
    expect(getGround(THREE, 'path-cobble')).toBe(street)
    expect(getGround(THREE, 'path-gravel')).toBe(pavement)
    expect(getGround(THREE, 'water-stream')).toBeUndefined()
    expect(getGround(THREE, 'bridge-timber')).toBeUndefined()
    pack.disposeTextures?.()
  })

  it('does not call the main surface lookup and disposes every runtime image exactly once', () => {
    const created: THREE.DataTexture[] = []
    class TrackingTexture extends THREE.DataTexture {
      constructor(...args: ConstructorParameters<typeof THREE.DataTexture>) {
        super(...args)
        created.push(this)
      }
    }
    const trackingThree = { ...THREE, DataTexture: TrackingTexture }
    const anotherThree = { ...THREE }
    const pack = createFantasyMedievalPack()
    const anotherPack = createFantasyMedievalPack()
    const surfaceSpy = vi.spyOn(pack, 'getSurfaceMaterial')
    const first = pack.getTownMaterials!(trackingThree, 'tavern-masonry', 'clay')
    const another = pack.getTownMaterials!(anotherThree, 'tavern-masonry', 'clay')
    const independent = anotherPack.getTownMaterials!(trackingThree, 'tavern-masonry', 'clay')
    expect(first.roof.map).not.toBe(another.roof.map)
    expect(first.roof.map).not.toBe(independent.roof.map)
    expect(pixels(first.roof.map).bytes).toEqual(pixels(independent.roof.map).bytes)
    for (const style of styles) for (const roofMaterial of roofMaterials) {
      pack.getTownMaterials!(trackingThree, style, 'clay', { roofMaterial })
    }
    for (const category of ['path-cobble', 'stone-floor', 'ground-grass', 'ground-gravel'] as const) {
      pack.getTownGroundMaterial!(trackingThree, category)
    }
    expect(surfaceSpy).not.toHaveBeenCalled()
    const allocated = created.length
    for (const style of styles) for (const weatheringLevel of levels) for (let variant = 0; variant < 4; variant++) {
      pack.getTownMaterials!(trackingThree, style, 'clay', { roofMaterial: 'slate', weatheringLevel, variant })
    }
    expect(created).toHaveLength(allocated)
    expect(surfaceSpy).not.toHaveBeenCalled()
    const independentMaps = new Set([independent.wall.map, independent.wall.bumpMap, independent.wall.roughnessMap,
      independent.roof.map, independent.roof.bumpMap, independent.roof.roughnessMap,
      independent.terrace.map, independent.terrace.bumpMap, independent.terrace.roughnessMap,
      independent.groundDado!.map, independent.groundDado!.bumpMap, independent.groundDado!.roughnessMap])
    const owned = created.filter(map => !independentMaps.has(map))
    expect(owned.length).toBeGreaterThan(30)
    const calls = new Map(created.map(map => {
      const listener = vi.fn()
      map.addEventListener('dispose', listener)
      return [map, listener] as const
    }))
    const otherRuntimeDisposed = vi.fn()
    another.roof.map!.addEventListener('dispose', otherRuntimeDisposed)
    pack.disposeTextures?.()
    pack.disposeTextures?.()
    for (const map of owned) expect(calls.get(map)).toHaveBeenCalledOnce()
    for (const map of independentMaps) expect(calls.get(map as THREE.DataTexture)).not.toHaveBeenCalled()
    expect(otherRuntimeDisposed).toHaveBeenCalledOnce()
    expect(pack.getTownMaterials!(trackingThree, 'tavern-masonry', 'clay').roof.map).not.toBe(first.roof.map)
    pack.disposeTextures?.()
    anotherPack.disposeTextures?.()
    for (const map of independentMaps) expect(calls.get(map as THREE.DataTexture)).toHaveBeenCalledOnce()
  }, 30000)

  it('disposes town and main-pack images once when browser canvas textures are available', () => {
    const canvasTexture = vi.fn()
    const canvas = {
      width: 0, height: 0,
      getContext: () => new Proxy({
        canvas,
        createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: vi.fn(),
      }, { get: (target, prop) => prop in target ? target[prop as keyof typeof target] : () => {} }),
    }
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) })
    const pack = createFantasyMedievalPack()
    try {
      const town = pack.getTownMaterials!(THREE, 'plaster-timber', 'clay')
      const townDisposed = vi.fn()
      town.roof.map!.addEventListener('dispose', townDisposed)
      const mainRoof = pack.getRoofMaterial(THREE, 'terracotta')
      const mainMaps = [mainRoof.map, mainRoof.bumpMap, mainRoof.roughnessMap]
      for (const map of mainMaps) {
        expect(map).toBeInstanceOf(THREE.CanvasTexture)
        expect(map).not.toBe(town.roof.map)
        map!.addEventListener('dispose', canvasTexture)
      }
      pack.disposeTextures?.()
      pack.disposeTextures?.()
      expect(townDisposed).toHaveBeenCalledOnce()
      expect(canvasTexture).toHaveBeenCalledTimes(3)
    } finally {
      pack.disposeTextures?.()
      vi.unstubAllGlobals()
    }
  })
})
