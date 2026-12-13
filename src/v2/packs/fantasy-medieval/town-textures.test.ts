import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import type { TownRoofTone, WallStyleKind } from '@sceneweave/core'
import { createFantasyMedievalPack } from './index.js'

const tones: TownRoofTone[] = ['clay', 'ochre', 'slate', 'teal', 'sage', 'plum']
const styles: WallStyleKind[] = ['plaster-timber', 'tavern-masonry', 'ruins-stone', 'timber-cabin']

function pixels(map: THREE.Texture | undefined) {
  expect(map).toBeInstanceOf(THREE.DataTexture)
  const { data, width, height } = (map as THREE.DataTexture).image
  const bytes = data as Uint8ClampedArray
  return { width, height, gray: bytes.filter((_, i) => i % 4 === 0), alpha: bytes.filter((_, i) => i % 4 === 3) }
}

function range(bytes: Uint8ClampedArray) {
  const sorted = bytes.slice().sort()
  return [sorted[0], sorted.at(-1)!]
}

describe('fantasy town surfaces', () => {
  it('keeps distant roofs clear at noon without changing older maps, rain or dusk', () => {
    const { getAtmosphere } = createFantasyMedievalPack()
    const context = { townSurface: true }
    const street = getAtmosphere('noon', 'clear', context)
    const base = getAtmosphere('noon', 'clear')
    expect(street.lighting.fogNearM).toBeGreaterThan(base.lighting.fogNearM)
    expect(getAtmosphere('noon', 'clear', { townSurface: false })).toEqual(base)
    expect(getAtmosphere('noon', 'rain', context)).toEqual(getAtmosphere('noon', 'rain'))
    expect(getAtmosphere('dusk', 'clear', context)).toEqual(getAtmosphere('dusk', 'clear'))
  })

  it('shares five small textures across the twenty-four finish combinations', () => {
    const pack = createFantasyMedievalPack()
    const town = pack.getTownMaterials!
    const first = town(THREE, styles[0], tones[0])
    expect(town(THREE, styles[0], tones[0])).toBe(first)
    const all = styles.flatMap(style => tones.map(tone => town(THREE, style, tone)))
    expect(new Set(all.map(materials => materials.wall)).size).toBe(4)
    expect(new Set(all.map(materials => materials.roof)).size).toBe(6)
    expect(new Set(all.map(materials => materials.terrace)).size).toBe(1)
    expect(new Set(all.map(materials => materials.wall.color)).size).toBe(4)
    expect(new Set(all.map(materials => materials.roof.color)).size).toBe(6)
    const maps = new Set(all.flatMap(({ wall, roof, terrace }) => [wall.map, roof.map, roof.bumpMap, terrace.map, terrace.bumpMap]))
    expect(maps.size).toBe(5)
    for (const map of maps) {
      expect(map).toMatchObject({ wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
        minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true })
      const { width, height, alpha } = pixels(map)
      expect([width, height]).toEqual([256, 256])
      expect(alpha.every(byte => byte === 255)).toBe(true)
    }
    expect(first.roof.map!.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(first.roof.bumpMap!.colorSpace).toBe(THREE.NoColorSpace)
    expect(first.roof.repeatMeters).toEqual([2.16, 1.44])
    expect(first.terrace.repeatMeters).toEqual([2.4, 1.6])
    expect(pack.getRoofMaterial(THREE, 'terracotta')).toMatchObject({ color: '#a95f45', bumpScale: 0.024 })
    expect(pack.getSurfaceMaterial(THREE, 'path-cobble')).toMatchObject({ color: '#8e8473', bumpScale: 0.018 })
    pack.disposeTextures?.()
  })

  it('keeps plaster quiet and draws shallow, consistent tile courses with staggered joints', () => {
    const pack = createFantasyMedievalPack()
    const { wall, roof, terrace } = pack.getTownMaterials!(THREE, styles[1], tones[2])
    const [wallLow, wallHigh] = range(pixels(wall.map).gray)
    expect(wallHigh - wallLow).toBeLessThan(14)
    expect(wall.bumpMap).toBeUndefined()
    const { gray, width, height } = pixels(roof.map)
    const [roofLow, roofHigh] = range(gray)
    expect(roofHigh - roofLow).toBeLessThan(47)
    const roofSorted = gray.slice().sort()
    expect(roofSorted[Math.floor(gray.length * 0.9)] - roofSorted[Math.floor(gray.length * 0.1)]).toBeLessThan(16)
    const grayAverage = (row: number) => gray.subarray(row * width, (row + 1) * width).reduce((sum, shade) => sum + shade, 0) / width
    const rowsPerCourse = height / 8
    for (let course = 0; course < 8; course++) {
      const edge = course * rowsPerCourse
      expect(grayAverage(edge + 12) - grayAverage(edge)).toBeGreaterThan(12)
    }
    const courseRow = (course: number) => gray.subarray((course * rowsPerCourse + 12) * width, (course * rowsPerCourse + 13) * width)
    expect(courseRow(0)).not.toEqual(courseRow(1))
    const [stoneLow, stoneHigh] = range(pixels(terrace.map).gray)
    expect(stoneHigh - stoneLow).toBeLessThan(33)
    expect(Math.min(wall.roughness, roof.roughness, terrace.roughness)).toBeGreaterThan(0.88)
    pack.disposeTextures?.()
  })

  it('offers quiet ground recipes through a separate lookup and shares paving with the terraces', () => {
    const pack = createFantasyMedievalPack()
    const getGround = pack.getTownGroundMaterial!
    const street = getGround(THREE, 'path-cobble')!
    const pavement = getGround(THREE, 'stone-floor')!
    const lawn = getGround(THREE, 'ground-grass')!
    const earth = getGround(THREE, 'ground-gravel')!
    const { terrace } = pack.getTownMaterials!(THREE, styles[0], tones[0])
    expect(getGround(THREE, 'path-cobble')).toBe(street)
    expect(getGround(THREE, 'path-gravel')).toBe(pavement)
    expect(getGround(THREE, 'water-stream')).toBeUndefined()
    expect(getGround(THREE, 'bridge-timber')).toBeUndefined()
    expect(street.map).toBe(pavement.map)
    expect(street.map).toBe(terrace.map)
    expect(street.bumpMap).toBe(terrace.bumpMap)
    expect(lawn.map).toBe(earth.map)
    expect(lawn.bumpMap).toBeUndefined()
    expect(earth.bumpMap).toBeUndefined()
    expect(lawn.color).not.toBe(earth.color)
    const [low, high] = range(pixels(lawn.map).gray)
    expect(high - low).toBeLessThan(20)
    for (const kind of ['path-cobble', 'ground-grass', 'ground-gravel', 'stone-floor'] as const) {
      expect(getGround(THREE, kind)!.color).not.toBe(pack.getSurfaceMaterial(THREE, kind).color)
    }
    const disposed = vi.fn()
    lawn.map!.addEventListener('dispose', disposed)
    pack.disposeTextures?.()
    expect(disposed).toHaveBeenCalledOnce()
  })

  it('isolates namespaces and pack lifetimes and disposes shared images exactly once', () => {
    const pack = createFantasyMedievalPack()
    const anotherPack = createFantasyMedievalPack()
    const anotherThree = { ...THREE }
    const first = pack.getTownMaterials!(THREE, styles[0], tones[0])
    const another = pack.getTownMaterials!(anotherThree, styles[0], tones[0])
    const independent = anotherPack.getTownMaterials!(THREE, styles[0], tones[0])
    expect(first.roof.map).not.toBe(another.roof.map)
    expect(first.roof.map).not.toBe(independent.roof.map)
    const fresh = pixels(independent.roof.map).gray
    expect(pixels(first.roof.map).gray.every((value, i) => value === fresh[i])).toBe(true)
    const firstDisposed = vi.fn(), anotherDisposed = vi.fn(), independentDisposed = vi.fn()
    first.roof.map!.addEventListener('dispose', firstDisposed)
    another.roof.map!.addEventListener('dispose', anotherDisposed)
    independent.roof.map!.addEventListener('dispose', independentDisposed)
    pack.disposeTextures?.()
    pack.disposeTextures?.()
    expect(firstDisposed).toHaveBeenCalledOnce()
    expect(anotherDisposed).toHaveBeenCalledOnce()
    expect(independentDisposed).not.toHaveBeenCalled()
    expect(pack.getTownMaterials!(THREE, styles[0], tones[0]).roof.map).not.toBe(first.roof.map)
    pack.disposeTextures?.()
    anotherPack.disposeTextures?.()
  })
})
