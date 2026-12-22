/// <reference types="vitest/importMeta" />

import * as THREE from 'three'
import { propSchema, type PropBuildContext, type PropV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from './index.js'
import { buildFantasyProp } from './props.js'
import {
  createFantasyPropTextures, disposeDefaultFantasyPropTextures, getDefaultFantasyPropTextures,
  type FantasyPropTextures, type PropSurfaceKind,
} from './prop-textures.js'

const { describe, expect, it, vi } = import.meta.vitest!

type PropMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

const pack = createFantasyMedievalPack()
const brazier: PropV2 = {
  id: 'brazier', category: 'brazier', name: 'Brazier', floorId: 'floor',
  positionMm: { x: 0, y: 0 }, elevationMm: 0, rotationDeg: 0,
  sizeMm: { width: 850, height: 1130, depth: 690 }, layer: 'object', visibility: 'public',
}

it('balances misty dawn, bright noon, warm dusk and readable moonlight', () => {
  const dawn = pack.getAtmosphere('dawn', 'clear').lighting
  const noon = pack.getAtmosphere('noon', 'clear').lighting
  const dusk = pack.getAtmosphere('dusk', 'clear').lighting
  const night = pack.getAtmosphere('night', 'clear').lighting
  expect(dawn).toMatchObject({ fogColor: '#dfd0c8', sunColor: '#ffd4a0' })
  expect(noon).toMatchObject({ fogNearM: 44, fogFarM: 175, hemiGroundColor: '#bca989', hemiIntensity: 1.48 })
  expect(dusk).toMatchObject({ sunColor: '#ffb978', hemiGroundColor: '#96746b', windowEmissiveIntensity: 1.45 })
  expect(night).toMatchObject({ skyTop: '#1c294a', hemiIntensity: 1.02, windowEmissiveColor: '#ffba58' })
  expect(noon.sunIntensity).toBeGreaterThan(dawn.sunIntensity)
  expect(dawn.sunIntensity).toBeGreaterThan(dusk.sunIntensity)
  expect(dusk.sunIntensity).toBeGreaterThan(night.sunIntensity)
  expect(dusk.windowEmissiveIntensity).toBeGreaterThan(noon.windowEmissiveIntensity)
  expect(night.windowEmissiveIntensity).toBeGreaterThan(dusk.windowEmissiveIntensity)
  expect(night.pointLightMultiplier).toBeGreaterThan(dusk.pointLightMultiplier)
})

it.each([
  ['dusk', 'fog', '#b1adb7', 1.15],
  ['dusk', 'rain', '#b3adb6', 1.10],
  ['night', 'fog', '#435275', 1.15],
  ['night', 'rain', '#435275', 1.10],
] as const)('adds slate haze and boosts lanterns through %s %s', (time, weather, fogColor, lampMultiplier) => {
  const clear = pack.getAtmosphere(time, 'clear')
  const overcast = pack.getAtmosphere(time, weather)
  expect(overcast.lighting.fogColor).toBe(fogColor)
  expect(overcast.weather.fogDensityMultiplier).toBeGreaterThan(clear.weather.fogDensityMultiplier)
  expect(overcast.weather.sunMultiplier).toBeLessThan(clear.weather.sunMultiplier)
  expect(overcast.lighting.windowEmissiveIntensity).toBeCloseTo(clear.lighting.windowEmissiveIntensity * lampMultiplier)
  expect(overcast.lighting.pointLightMultiplier).toBeCloseTo(clear.lighting.pointLightMultiplier * lampMultiplier)
})

it('keeps wall, stone and roof patina restrained in the base recipe', () => {
  expect(pack.renderRecipe).toMatchObject({
    surface: {
      wall: { relief: .44, staining: .28, moss: .22, importedWeight: .16 },
      stone: { relief: .66, staining: .38, moss: .34, importedWeight: .20 },
      roof: { relief: .38, staining: .18, moss: .14, importedWeight: .15 },
    },
    grade: { coolAmbient: '#b4cdf0', warmSun: '#ffebbf', ambientOcclusion: .42 },
  })
})

it('varies market awnings within a stable three-color palette and preserves the unseeded awning', () => {
  function colors(modelSeed?: number) {
    const built = pack.buildProp(THREE, { ...brazier, category: 'market-stall', modelSeed },
      { quality: 'high', rand: () => 0.23 })!
    const palette = new Set<string>()
    built.object.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return
      if (node.material.color) palette.add(node.material.userData.propBaseColor?.slice(1) ?? node.material.color.getHexString())
      node.geometry.dispose()
      node.material.dispose()
    })
    return palette
  }
  expect(colors()).toContain('9b5948')
  expect(colors(19)).toContain('9b5948')
  expect(colors(1)).toContain('357271')
  expect(colors(5)).toContain('c69241')
})

function buildBrazier(quality: PropBuildContext<THREE.Texture>['quality']) {
  const built = pack.buildProp(THREE, brazier, { quality, rand: () => 0.218 })!
  const opaque: PropMesh[] = []
  const flames: PropMesh[] = []
  built.object.traverse(node => {
    if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) {
      const meshes = node.material.transparent ? flames : opaque
      meshes.push(node)
    }
  })
  return { ...built, opaque, flames }
}

function triangleVertices(meshes: PropMesh[]): THREE.Vector3[] {
  return meshes.flatMap(mesh => {
    mesh.updateMatrix()
    const { index } = mesh.geometry
    const positions = mesh.geometry.getAttribute('position')
    return Array.from({ length: index?.count ?? positions.count }, (_, i) =>
      new THREE.Vector3().fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(mesh.matrix))
  })
}

it('uses the selected rock colour on a placed boulder without changing the shape at the waterline', () => {
  function build(tint?: string) {
    const built = pack.buildProp(THREE, { ...brazier, category: 'boulder', tint }, { quality: 'high', rand: () => 0.36 })!
    return (built.object.children[0].children[0] as PropMesh).geometry
  }
  const original = build(), rock = build('#556688')
  expect(rock.getAttribute('position').array).toEqual(original.getAttribute('position').array)
  const color = rock.getAttribute('color')
  expect(color.getZ(0)).toBeGreaterThan(color.getX(0))
  expect(color.array).not.toEqual(original.getAttribute('color').array)
})

describe('seeded fantasy props', () => {
  it.each(propSchema.shape.category.options)('evaluates %s for rigid sharing in both quality tiers', category => {
    for (const quality of ['balanced', 'high'] as const) {
      const prop = { ...brazier, category, modelSeed: 19 }
      const built = pack.buildProp(THREE, prop, { quality, rand: () => 0.32 })
      let rigid = Boolean(built)
      built?.object.traverse(node => {
        rigid &&= node instanceof THREE.Group || node instanceof THREE.Mesh
        if (node instanceof THREE.Mesh) {
          node.geometry.dispose()
          const materials: THREE.Material[] = Array.isArray(node.material) ? node.material : [node.material]
          for (const material of materials) material.dispose()
        }
      })
      expect(pack.canShareSeededModel?.(prop), category).toBe(category !== 'street-lamp' && rigid && !built?.lights?.length && !built?.animators?.length)
    }
  })

  it('combines repeated flower pieces while retaining their placement, faces and colors', () => {
    const context: PropBuildContext<THREE.Texture> = { quality: 'high', rand: () => 0.34 }
    const prop = { ...brazier, category: 'flower-patch' as const }
    const legacy = pack.buildProp(THREE, prop, context)!.object
    const seeded = pack.buildProp(THREE, { ...prop, modelSeed: 5 }, context)!.object
    const legacyParts = legacy.children[0].children as PropMesh[]
    const seededParts = seeded.children[0].children as PropMesh[]
    expect(seededParts.length).toBeLessThan(legacyParts.length / 4)

    const byColor = (meshes: PropMesh[]) => {
      const positions = new Map<string, string[]>()
      for (const mesh of meshes) {
        const color = mesh.material.vertexColors ? 'vertex colors' : mesh.material.color.getHexString()
        const vertices = positions.get(color) ?? []
        for (const point of triangleVertices([mesh])) vertices.push(point.toArray().map(value => Math.round(value * 10_000)).join('/'))
        positions.set(color, vertices)
      }
      return Array.from(positions, ([color, vertices]) => [color, vertices.sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    }
    expect(byColor(seededParts)).toEqual(byColor(legacyParts))
  })
})

describe('fantasy-medieval brazier', () => {
  it.each(['balanced', 'high'] as const)('shares only rigid parts and identical contact shadows within a single %s mount', quality => {
    function build(resourceScope: object, seed: number, width = 850) {
      const prop = { ...brazier, sizeMm: { ...brazier.sizeMm, width } }
      const result = pack.buildProp(THREE, prop, { quality, rand: () => seed, resourceScope })!
      const fixed: PropMesh[] = []
      const embers: PropMesh[] = []
      result.object.traverse(mesh => {
        if (!(mesh instanceof THREE.Mesh) || mesh.material.transparent) return
        if (mesh.userData.staticPart) fixed.push(mesh)
        else embers.push(mesh)
      })
      const shadow = result.object.children.find(node => node.userData.groundDecal) as THREE.Mesh
      return { fixed, embers, shadow, result }
    }
    const scope = {}
    const a = build(scope, 0.19), b = build(scope, 0.91), other = build({}, 0.19)
    expect(a.fixed).toHaveLength(5)
    for (const [i, mesh] of a.fixed.entries()) {
      expect(mesh.geometry).toBe(b.fixed[i].geometry)
      expect(mesh.material).toBe(b.fixed[i].material)
      expect(mesh.geometry).not.toBe(other.fixed[i].geometry)
    }
    expect(a.embers).toHaveLength(2)
    expect(a.embers[0].material).not.toBe(b.embers[0].material)
    const fresh = build({}, 0.91)
    expect(b.result.lights?.[0].y).toBeCloseTo(fresh.result.lights![0].y, 6)
    for (const [i, mesh] of b.embers.entries()) {
      expect(mesh.geometry.getAttribute('position').array).toEqual(fresh.embers[i].geometry.getAttribute('position').array)
    }
    const before = a.embers[0].material.emissiveIntensity
    for (const animate of b.result.animators!) animate(1.4, 1 / 60)
    expect(a.embers[0].material.emissiveIntensity).toBe(before)
    expect(b.embers[0].material.emissiveIntensity).not.toBe(before)
    expect(a.shadow).not.toBe(b.shadow)
    expect(a.shadow.geometry).toBe(b.shadow.geometry)
    expect(a.shadow.geometry).not.toBe(other.shadow.geometry)
    expect(a.shadow.geometry).not.toBe(build(scope, 0.19, 1900).shadow.geometry)
    expect(pack.canUseCachedModel?.(brazier)).toBe(false)
    expect(pack.canUseCachedModel?.({ ...brazier, category: 'lantern' })).toBe(false)
    expect(pack.canUseCachedModel?.({ ...brazier, category: 'crate' })).toBe(true)
  })

  it('batches opaque shadow casters without moving the feet or embers', () => {
    const high = buildBrazier('high')
    const balanced = buildBrazier('balanced')
    expect(high.opaque).toHaveLength(34)
    expect(balanced.opaque).toHaveLength(7)
    expect(balanced.opaque.every(mesh => mesh.castShadow && mesh.receiveShadow)).toBe(true)

    for (const color of ['3e3b38', '8b3526', 'd06a32']) {
      const usesColor = (mesh: PropMesh) => (mesh.material.userData.propBaseColor?.slice(1) ?? mesh.material.color.getHexString()) === color
      const originalParts = high.opaque.filter(usesColor)
      const mergedParts = balanced.opaque.filter(usesColor)
      expect(mergedParts).toHaveLength(1)
      expect(mergedParts[0].material.roughness).toBe(originalParts[0].material.roughness)
      expect(mergedParts[0].material.metalness).toBe(originalParts[0].material.metalness)
      const originalVertices = triangleVertices(originalParts)
      const mergedVertices = triangleVertices(mergedParts)
      expect(mergedVertices).toHaveLength(originalVertices.length)
      const largestOffset = mergedVertices.reduce((distance, vertex, i) =>
        Math.max(distance, vertex.distanceTo(originalVertices[i])), 0)
      expect(largestOffset).toBeLessThan(1e-7)
    }

    const bounds = new THREE.Box3().setFromObject(balanced.object, true)
    const size = bounds.getSize(new THREE.Vector3())
    expect(size.x).toBeCloseTo(0.85, 6)
    expect(size.y).toBeCloseTo(1.13, 6)
    expect(size.z).toBeCloseTo(0.69, 6)
    expect(bounds.min.y).toBeCloseTo(0, 6)
  })

  it('preserves the flames and their order, the ember animation and the light', () => {
    const high = buildBrazier('high')
    const balanced = buildBrazier('balanced')
    expect(balanced.flames.map(mesh => mesh.renderOrder)).toEqual([2, 1, 2, 1])
    expect(balanced.flames.every(mesh => !mesh.material.depthWrite && !mesh.castShadow)).toBe(true)
    expect(balanced.lights).toMatchObject([{ color: '#ff7c32', intensity: 1.37, distance: 5.3, flicker: 0.18 }])
    const contact = balanced.object.children.find(node => node.userData.groundDecal)
    expect(contact).toBeInstanceOf(THREE.Mesh)
    expect(contact).toMatchObject({ material: { depthWrite: false, transparent: true }, castShadow: false })

    const flameState = (mesh: PropMesh) => [mesh.material.opacity, mesh.material.emissiveIntensity, mesh.scale.y]
    const initialFlames = balanced.flames.map(flameState)
    const embers = (meshes: PropMesh[]) => meshes.filter(mesh => mesh.material.emissive.getHex() !== 0)
    const initialEmbers = embers(balanced.opaque).map(mesh => mesh.material.emissiveIntensity)
    for (const built of [balanced, high]) {
      expect(built.animators).toHaveLength(3)
      for (const animate of built.animators!) animate(0.38, 1 / 60)
    }
    expect(balanced.flames.map(flameState)).toEqual(high.flames.map(flameState))
    expect(balanced.flames.map(flameState)).not.toEqual(initialFlames)
    for (const [i, mesh] of embers(balanced.opaque).entries()) {
      const original = high.opaque.find(part => part.material.emissive.equals(mesh.material.emissive))!
      expect(mesh.material.emissiveIntensity).toBe(original.material.emissiveIntensity)
      expect(mesh.material.emissiveIntensity).not.toBe(initialEmbers[i])
    }
  })
})

const texturedSurfaces = ['wood', 'stone', 'iron', 'cloth'] as const
const texturedProps = ['tent', 'market-stall', 'trestle-table', 'barrel', 'stone-altar', 'brazier'] as const

function propMeshes(object: THREE.Object3D): PropMesh[] {
  const meshes: PropMesh[] = []
  object.traverse(node => {
    if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) meshes.push(node)
  })
  return meshes
}

function disposePropObjects(...objects: THREE.Object3D[]): void {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  for (const object of objects) object.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return
    geometries.add(node.geometry)
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material)
  })
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
}

describe('medieval street furniture', () => {
  const furniture = [
    ['street-lamp', { width: 520, depth: 520, height: 2750 }, ['stone', 'wood', 'iron']],
    ['stone-well', { width: 1350, depth: 1350, height: 2150 }, ['stone', 'wood', 'iron']],
    ['handcart', { width: 1750, depth: 1050, height: 980 }, ['wood', 'iron', 'cloth']],
    ['notice-board', { width: 1350, depth: 360, height: 2050 }, ['wood', 'iron', 'cloth']],
    ['wooden-fence', { width: 2000, depth: 200, height: 1050 }, ['wood']],
    ['hay-bale', { width: 1100, depth: 820, height: 740 }, ['cloth']],
  ] as const
  it.each(furniture)('builds %s with finite grounded geometry and textured surfaces in both quality tiers', (category, sizeMm, surfaces) => {
    for (const quality of ['balanced', 'high'] as const) {
      const prop: PropV2 = { ...brazier, category, sizeMm, modelSeed: 19 }
      const built = pack.buildProp(THREE, prop, { quality, rand: () => 0.23 })!
      const meshes = propMeshes(built.object)
      expect(meshes.length).toBeGreaterThan(0)
      for (const surface of surfaces) expect(meshes.some(mesh => mesh.material.userData.propSurface === surface && mesh.material.map)).toBe(true)
      for (const mesh of meshes) {
        expect(Array.from(mesh.geometry.getAttribute('position').array).every(Number.isFinite)).toBe(true)
        const uv = mesh.geometry.getAttribute('uv')
        if (uv) expect(Array.from(uv.array).every(Number.isFinite)).toBe(true)
      }
      const bounds = new THREE.Box3().setFromObject(built.object, true)
      expect([...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)).toBe(true)
      expect(bounds.min.y).toBeCloseTo(0, 6)
      const size = bounds.getSize(new THREE.Vector3())
      expect(size.x).toBeCloseTo(sizeMm.width / 1000, 6)
      expect(size.y).toBeCloseTo(sizeMm.height / 1000, 6)
      expect(size.z).toBeCloseTo(sizeMm.depth / 1000, 6)
      expect(pack.canShareSeededModel?.(prop)).toBe(category !== 'street-lamp')
      disposePropObjects(built.object)
    }
  })

  it.each(['balanced', 'high'] as const)('places the street lamp light in its glass and honors null glow at %s quality', quality => {
    const prop: PropV2 = { ...brazier, category: 'street-lamp', sizeMm: { width: 520, depth: 520, height: 2750 } }
    const glow = { color: '#ffba73', radiusMm: 3600, intensity: 1, flicker: 0.07 }
    const lit = pack.buildProp(THREE, { ...prop, glow }, { quality, rand: () => 0.23 })!
    const defaults = pack.buildProp(THREE, prop, { quality, rand: () => 0.23 })!
    const dark = pack.buildProp(THREE, { ...prop, glow: null }, { quality, rand: () => 0.23 })!
    expect(lit.lights).toHaveLength(1)
    expect(lit.lights![0]).toMatchObject({ color: glow.color, intensity: 1, distance: 3.6, flicker: 0.07 })
    expect(defaults.lights![0]).toMatchObject({ color: '#ffba73', intensity: 0.95, distance: 6.5, flicker: 0.07 })
    expect(dark.lights).toBeUndefined()
    expect(propMeshes(dark.object).every(mesh => mesh.material.emissive.getHex() === 0)).toBe(true)
    const glass = propMeshes(lit.object).find(mesh => mesh.material.transparent && mesh.material.emissive.getHex() !== 0)!
    expect(glass).toBeDefined()
    lit.object.updateMatrixWorld(true)
    const glassBounds = new THREE.Box3().setFromObject(glass, true)
    const light = lit.lights![0]
    expect(glassBounds.containsPoint(new THREE.Vector3(light.x, light.y, light.z))).toBe(true)
    disposePropObjects(lit.object, defaults.object, dark.object)
  })
})

describe('shared fantasy prop microtextures', () => {
  it('creates four deterministic RGBA masters with all three channels and mipmaps in Node', () => {
    const textures = createFantasyPropTextures(), reference = createFantasyPropTextures()
    const allocations = new Set<THREE.DataTexture>()
    try {
      for (const kind of texturedSurfaces) {
        const surface = textures.get(THREE, kind)!
        const same = reference.get(THREE, kind)!
        expect(surface).toBe(textures.get(THREE, kind))
        expect(surface.bumpMap).toBe(surface.roughnessMap)
        expect(surface.bumpScale).toBe({ wood: 0.014, stone: 0.018, iron: 0.011, cloth: 0.012 }[kind])
        for (const channel of ['map', 'bumpMap', 'roughnessMap'] as const) {
          const texture = surface[channel]
          allocations.add(texture)
          expect(texture).toBeInstanceOf(THREE.DataTexture)
          expect(texture.image.width).toBe(256)
          expect(texture.image.height).toBe(256)
          expect(texture.image.data).toBeInstanceOf(Uint8Array)
          expect(texture.image.data).toHaveLength(256 * 256 * 4)
          expect(texture.format).toBe(THREE.RGBAFormat)
          expect(texture.type).toBe(THREE.UnsignedByteType)
          expect(texture.colorSpace).toBe(channel === 'map' ? THREE.SRGBColorSpace : THREE.NoColorSpace)
          expect(texture.wrapS).toBe(THREE.RepeatWrapping)
          expect(texture.wrapT).toBe(THREE.RepeatWrapping)
          expect(texture.minFilter).toBe(THREE.LinearMipmapLinearFilter)
          expect(texture.generateMipmaps).toBe(true)
          expect(texture.anisotropy).toBe(4)
          const pixels = texture.image.data as Uint8Array
          const samePixels = same[channel].image.data as Uint8Array
          expect(pixels.every((value, i) => value === samePixels[i])).toBe(true)
          const values = new Set<number>()
          let sum = 0, opaque = true
          for (let i = 0; i < pixels.length; i += 4) {
            sum += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3
            values.add(pixels[i + (channel === 'roughnessMap' ? 1 : 0)])
            opaque &&= pixels[i + 3] === 255
          }
          expect(opaque).toBe(true)
          expect(values.size).toBeGreaterThan(12)
          if (channel === 'map') {
            const mean = sum / (256 * 256)
            expect(mean).toBeGreaterThanOrEqual(215)
            expect(mean).toBeLessThanOrEqual(232)
            expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(24)
          }
        }
      }
      expect(allocations.size).toBe(8)
      expect(textures.get(THREE, 'ceramic')).toBeUndefined()
    } finally {
      textures.disposeAll()
      reference.disposeAll()
    }
  })

  it('isolates Three namespaces and texture owners and disposes each allocated texture exactly once', () => {
    const textures = createFantasyPropTextures()
    const otherThree = { ...THREE }
    const dispose = new Map<THREE.DataTexture, ReturnType<typeof vi.fn>>()
    for (const three of [THREE, otherThree]) for (const kind of texturedSurfaces) {
      const surface = textures.get(three, kind)!
      for (const texture of new Set([surface.map, surface.bumpMap, surface.roughnessMap])) {
        const listener = vi.fn()
        texture.addEventListener('dispose', listener)
        dispose.set(texture, listener)
      }
    }
    expect(textures.get(THREE, 'wood')).not.toBe(textures.get(otherThree, 'wood'))
    expect(dispose.size).toBe(16)
    textures.disposeAll()
    textures.disposeAll()
    for (const listener of dispose.values()) expect(listener).toHaveBeenCalledTimes(1)
    const fresh = textures.get(THREE, 'wood')!
    expect(dispose.has(fresh.map)).toBe(false)
    textures.disposeAll()
    for (const listener of dispose.values()) expect(listener).toHaveBeenCalledTimes(1)
  })

  it('keeps the default owner lazy and recreates it after idempotent disposal', () => {
    const textures = getDefaultFantasyPropTextures()
    expect(getDefaultFantasyPropTextures()).toBe(textures)
    const listener = vi.fn()
    textures.get(THREE, 'cloth')!.map.addEventListener('dispose', listener)
    disposeDefaultFantasyPropTextures()
    disposeDefaultFantasyPropTextures()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(getDefaultFantasyPropTextures()).not.toBe(textures)
    disposeDefaultFantasyPropTextures()
  })
})

describe('fantasy prop surfaces and physical UVs', () => {
  it.each(texturedProps)('keeps %s textured opaque parts finite and grounded across weathering and quality tiers', category => {
    const textures = createFantasyPropTextures()
    const objects: THREE.Object3D[] = []
    const scope = {}
    try {
      const expectedSurface = category === 'tent' || category === 'market-stall' ? 'cloth'
        : category === 'stone-altar' ? 'stone' : category === 'brazier' ? 'iron' : 'wood'
      const states = new Map<string, PropMesh[]>()
      for (const quality of ['balanced', 'high'] as const) {
        for (const weatheringLevel of ['clean', 'lived-in', 'weathered', 'ruined'] as const) {
          const built = buildFantasyProp(THREE, { ...brazier, category, modelSeed: 19 },
            { quality, weatheringLevel, rand: () => 0.23, resourceScope: scope }, textures)!
          objects.push(built.object)
          const meshes = propMeshes(built.object)
          const textured = meshes.filter(mesh => !mesh.material.transparent && mesh.material.map)
          expect(textured.length).toBeGreaterThan(0)
          expect(textured.some(mesh => mesh.material.userData.propSurface === expectedSurface)).toBe(true)
          if (category === 'stone-altar') expect(textured.some(mesh => mesh.material.userData.propSurface === 'cloth')).toBe(true)
          for (const mesh of meshes) {
            expect(Array.from(mesh.geometry.getAttribute('position').array).every(Number.isFinite)).toBe(true)
            expect(mesh.material.color.toArray().every(Number.isFinite)).toBe(true)
          }
          for (const mesh of textured) {
            const uv = mesh.geometry.getAttribute('uv')
            expect(uv).toBeDefined()
            expect(uv.itemSize).toBe(2)
            expect(uv.count).toBe(mesh.geometry.getAttribute('position').count)
            expect(Array.from(uv.array).every(Number.isFinite)).toBe(true)
            expect(new Set(uv.array).size).toBeGreaterThan(2)
            const surface = textures.get(THREE, mesh.material.userData.propSurface as PropSurfaceKind)!
            expect(mesh.material.map).toBe(surface.map)
            expect(mesh.material.bumpMap).toBe(surface.bumpMap)
            expect(mesh.material.roughnessMap).toBe(surface.roughnessMap)
            expect(mesh.material.bumpScale).toBeCloseTo(surface.bumpScale
              * { clean: 0.75, 'lived-in': 0.9, weathered: 1, ruined: 1.2 }[weatheringLevel], 8)
            if (mesh.material.userData.propSurface === 'cloth') expect(mesh.material.side).toBe(THREE.DoubleSide)
          }
          const bounds = new THREE.Box3().setFromObject(built.object, true)
          expect([...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)).toBe(true)
          expect(bounds.min.y).toBeCloseTo(0, 6)
          const size = bounds.getSize(new THREE.Vector3())
          expect(size.x).toBeCloseTo(brazier.sizeMm.width / 1000, 6)
          expect(size.y).toBeCloseTo(brazier.sizeMm.height / 1000, 6)
          expect(size.z).toBeCloseTo(brazier.sizeMm.depth / 1000, 6)
          states.set(`${quality}/${weatheringLevel}`, textured)
        }
        const clean = states.get(`${quality}/clean`)![0].material
        const ruined = states.get(`${quality}/ruined`)![0].material
        expect(clean.color.equals(ruined.color)).toBe(false)
        expect(ruined.roughness).toBeGreaterThan(clean.roughness)
        expect(ruined.bumpScale).toBeGreaterThan(clean.bumpScale)
        expect(clean.map).toBe(ruined.map)
      }
    } finally {
      disposePropObjects(...objects)
      textures.disposeAll()
    }
  })

  it('projects texture coordinates in physical metres after nonuniform fitting without editing primitive templates', () => {
    const textures = createFantasyPropTextures(), scope = {}
    const objects: THREE.Object3D[] = []
    try {
      for (const quality of ['balanced', 'high'] as const) for (const category of texturedProps) {
        const prop = { ...brazier, category, modelSeed: 19 }
        const build = (width: number) => {
          const object = buildFantasyProp(THREE, { ...prop, sizeMm: { ...prop.sizeMm, width } },
            { quality, rand: () => 0.23, resourceScope: scope }, textures)!.object
          objects.push(object)
          return object
        }
        const original = build(850)
        const snapshots = propMeshes(original).filter(mesh => mesh.material.map).map(mesh => mesh.geometry.getAttribute('uv').array.slice())
        const stretched = build(2350)
        original.updateMatrixWorld(true)
        stretched.updateMatrixWorld(true)
        const tileMeters = { wood: 0.85, stone: 1, iron: 0.65, cloth: 0.75, ceramic: 1 }
        for (const object of [original, stretched]) for (const mesh of propMeshes(object)) {
          if (!mesh.material.map) continue
          const uv = mesh.geometry.getAttribute('uv')
          const positions = mesh.geometry.getAttribute('position'), normals = mesh.geometry.getAttribute('normal')
          const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)
          const meters = tileMeters[mesh.material.userData.propSurface as PropSurfaceKind]
          for (let i = 0; i < positions.count; i += Math.max(1, Math.floor(positions.count / 17))) {
            const point = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld)
            const normal = new THREE.Vector3().fromBufferAttribute(normals, i).applyMatrix3(normalMatrix).normalize()
            const x = Math.abs(normal.x), y = Math.abs(normal.y), z = Math.abs(normal.z)
            expect(uv.getX(i)).toBeCloseTo((x >= y && x >= z ? point.z : point.x) / meters, 5)
            expect(uv.getY(i)).toBeCloseTo((y > x && y >= z ? point.z : point.y) / meters, 5)
          }
        }
        const repeat = build(850)
        expect(propMeshes(original).filter(mesh => mesh.material.map).map(mesh => mesh.geometry.getAttribute('uv').array)).toEqual(snapshots)
        expect(propMeshes(repeat).filter(mesh => mesh.material.map).map(mesh => mesh.geometry.getAttribute('uv').array)).toEqual(snapshots)
      }
    } finally {
      disposePropObjects(...objects)
      textures.disposeAll()
    }
  })

  it('preserves plain details, emissive parts and vegetation vertex colors across weathering', () => {
    const textures = createFantasyPropTextures(), objects: THREE.Object3D[] = []
    try {
      for (const category of ['brazier', 'lantern', 'broadleaf-tree', 'market-stall'] as const) {
        const meshes = (weatheringLevel: 'clean' | 'ruined') => {
          const object = buildFantasyProp(THREE, { ...brazier, category, modelSeed: 19 },
            { quality: 'high', rand: () => 0.23, weatheringLevel }, textures)!.object
          objects.push(object)
          return propMeshes(object)
        }
        const original = meshes('clean'), aged = meshes('ruined')
        expect(aged).toHaveLength(original.length)
        for (const [i, mesh] of original.entries()) {
          if (mesh.material.userData.propSurface) continue
          expect(aged[i].material.map).toBeNull()
          expect(aged[i].material.color).toEqual(mesh.material.color)
          expect(aged[i].material.emissive).toEqual(mesh.material.emissive)
          expect(aged[i].material.roughness).toBe(mesh.material.roughness)
          expect(aged[i].geometry.getAttribute('color')?.array).toEqual(mesh.geometry.getAttribute('color')?.array)
        }
      }
    } finally {
      disposePropObjects(...objects)
      textures.disposeAll()
    }
  })

  it('isolates cached trees and brazier parts by weathering and texture ownership while keeping saved tree seeds stable', () => {
    const textures = createFantasyPropTextures(), otherTextures = createFantasyPropTextures()
    const objects: THREE.Object3D[] = [], scope = {}
    try {
      for (const category of ['pine-tree', 'broadleaf-tree', 'brazier'] as const) {
        const build = (weatheringLevel: 'clean' | 'ruined', owner: FantasyPropTextures, random: number) => {
          const object = buildFantasyProp(THREE, { ...brazier, category, modelSeed: 19 },
            { quality: 'high', rand: () => random, weatheringLevel, resourceScope: scope }, owner)!.object
          objects.push(object)
          return propMeshes(object)
        }
        const clean = build('clean', textures, 0.23), repeated = build('clean', textures, 0.23)
        const ruined = build('ruined', textures, 0.23), other = build('clean', otherTextures, 0.23)
        const textured = (meshes: PropMesh[]) => meshes.find(mesh => mesh.material.map)
        const representative = (meshes: PropMesh[]) => textured(meshes) ?? meshes[0]
        expect(representative(clean).geometry).toBe(representative(repeated).geometry)
        if (category === 'brazier') {
          expect(textured(clean)).toBeDefined()
          expect(textured(clean)!.material).toBe(textured(repeated)!.material)
          expect(textured(clean)!.material).not.toBe(textured(ruined)!.material)
          expect(textured(clean)!.material.color.equals(textured(ruined)!.material.color)).toBe(false)
          expect(textured(clean)!.material.map).not.toBe(textured(other)!.material.map)
        } else {
          expect(representative(clean).geometry).not.toBe(representative(ruined).geometry)
          expect(representative(clean).geometry).not.toBe(representative(other).geometry)
        }
        if (category !== 'brazier') {
          const differentRandom = build('ruined', textures, 0.91)
          for (const [i, mesh] of ruined.entries()) {
            expect(differentRandom[i].geometry.getAttribute('position').array).toEqual(mesh.geometry.getAttribute('position').array)
          }
          for (const [i, mesh] of clean.entries()) {
            expect(ruined[i].geometry.getAttribute('position').array).toEqual(mesh.geometry.getAttribute('position').array)
          }
        }
      }
    } finally {
      disposePropObjects(...objects)
      textures.disposeAll()
      otherTextures.disposeAll()
    }
  })
})
