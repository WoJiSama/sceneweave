/// <reference types="vitest/importMeta" />

import * as THREE from 'three'
import { propSchema, type PropBuildContext, type PropV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from './index.js'

const { describe, expect, it } = import.meta.vitest!

type PropMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

const pack = createFantasyMedievalPack()
const brazier: PropV2 = {
  id: 'brazier', category: 'brazier', name: 'Brazier', floorId: 'floor',
  positionMm: { x: 0, y: 0 }, elevationMm: 0, rotationDeg: 0,
  sizeMm: { width: 850, height: 1130, depth: 690 }, layer: 'object', visibility: 'public',
}

it('varies market awnings within a stable three-color palette and preserves the unseeded awning', () => {
  function colors(modelSeed?: number) {
    const built = pack.buildProp(THREE, { ...brazier, category: 'market-stall', modelSeed },
      { quality: 'high', rand: () => 0.23 })!
    const palette = new Set<string>()
    built.object.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return
      if (node.material.color) palette.add(node.material.color.getHexString())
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
      expect(pack.canShareSeededModel?.(prop), category).toBe(rigid && !built?.lights?.length && !built?.animators?.length)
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
      return { fixed, embers, shadow }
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
      const usesColor = (mesh: PropMesh) => mesh.material.color.getHexString() === color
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
