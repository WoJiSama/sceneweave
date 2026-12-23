import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { describe, expect, it, vi } from 'vitest'
import { SceneAirEffects } from './air-effects.js'
import type { EffectFrame } from './effect-frame.js'
import type { PackResolver } from './pack-context.js'

const frame: EffectFrame = {
  quality: 'high', fast: false, purpose: 'viewport', heightPx: 900, widthPx: 1440, generation: 1,
  elapsed: 2, allowNeighbourSamples: true, allowReflection: true,
}
const pack = { renderRecipe: { air: { plumeTint: '#b0b4be', moteTint: '#faeaa0', moteDensity: 1,
  plume: 'steam', motes: 'spark' } } }
const resolvePack = vi.fn(() => pack) as unknown as PackResolver
const box = (x: number, z: number, w: number, d: number) => [
  { x, y: z }, { x: x + w, y: z }, { x: x + w, y: z + d }, { x, y: z + d },
]

function setup() {
  const doc = createBlankWorld({ theme: 'outdoor', widthMm: 22_000, heightMm: 22_000 })
  const store = new WorldStore(doc)
  const floorId = doc.floors[0].id
  const pub = store.addRoom({ floorId, polygonMm: box(2000, 2000, 3500, 4500) })!
  const secret = store.addRoom({ floorId, polygonMm: box(8500, 2000, 3500, 4500), visibility: 'gm' })!
  const camera = new THREE.PerspectiveCamera(37, 1.6, .1, 100)
  camera.position.set(10, 8, 16)
  camera.lookAt(7, 3, 4)
  const model = new THREE.Group()
  const vents = [pub, secret].map(({ roomId }, i) => {
    const roof = new THREE.Group()
    roof.userData.roomId = roomId
    const marker = new THREE.Object3D()
    marker.userData.airSource = 'chimney'
    marker.position.set(4.3 + i * 6.5, 5.97 + i * .3, 4.3)
    marker.visible = false
    roof.add(marker)
    model.add(roof)
    return roof
  })
  const snapshot = store.getSnapshot()
  const river = {
    ...snapshot.terrainAreas[0], id: 'pond', kind: 'water' as const, material: 'water-stream' as const,
    elevationMm: -100, polygonMm: box(3500, 9500, 8000, 4100), priority: 2,
  }
  const base = { ...snapshot, terrainAreas: [...snapshot.terrainAreas, river] }
  const wind = new THREE.Vector2(.44, .21)
  return { base, pub, secret, floorId, river, camera, wind, model, vents }
}

function snapshot(group: THREE.Group) {
  return group.children.map(child => {
    const mesh = child as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
    const attrs = mesh.geometry.attributes
    const count = mesh.geometry.drawRange.count
    return { count, position: attrs.position.array.slice(0, 3 * count), traits: attrs.traits.array.slice(0, 4 * count) }
  })
}

describe('recipe air emitters', () => {
  it('uses isolated one-point buffers and preserves the live materials on release', () => {
    const { camera } = setup()
    const air = new SceneAirEffects()
    const before = snapshot(air.group)
    const samples = air.prepareWarmup(camera)
    try {
      expect(samples.group.parent).toBeNull()
      const releases = samples.group.children.map((child, i) => {
        const points = child as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
        const live = air.group.children[i] as typeof points
        expect(points).toBeInstanceOf(THREE.Points)
        expect(points.material).toBe(live.material)
        expect(points.material.blending).toBe(i === 0 ? THREE.NormalBlending : THREE.AdditiveBlending)
        expect(points.geometry).not.toBe(live.geometry)
        expect(points.geometry.drawRange).toEqual({ start: 0, count: 1 })
        for (const [name, size] of [['position', 3], ['tint', 3], ['traits', 4]] as const) {
          expect(points.geometry.getAttribute(name)).toMatchObject({ itemSize: size, count: 1 })
        }
        return { geometry: vi.spyOn(points.geometry, 'dispose'), live: vi.spyOn(live.material, 'dispose') }
      })
      samples.dispose()
      for (const { geometry, live } of releases) {
        expect(geometry).toHaveBeenCalledOnce()
        expect(live).not.toHaveBeenCalled()
      }
      expect(samples.group.children).toHaveLength(0)
      expect(air.group.visible).toBe(false)
      expect(snapshot(air.group)).toEqual(before)
      expect(air.count).toBe(0)
    } finally { air.dispose() }
  })

  it('uses the actual chimney marker and keeps public emitters present for an unobstructed player', () => {
    const { base, camera, wind, model, vents } = setup()
    const air = new SceneAirEffects()
    try {
      const input = { camera, wind, architecture: model, resolvePack }
      air.update(frame, { ...input, view: filterWorldForAudience(base, 'gm') })
      const gameMaster = snapshot(air.group)
      expect(gameMaster[0].count).toBe(38)
      expect([...gameMaster[0].position]).toContain(Math.fround(5.97))
      expect(gameMaster[1].count).toBeGreaterThan(0)

      const view = filterWorldForAudience(base, 'player')
      air.update(frame, { ...input, view })
      const player = snapshot(air.group)
      expect(player[0].count).toBe(19)
      expect([...player[0].position]).toContain(Math.fround(5.97))
      expect(player[1]).toEqual(gameMaster[1])
      vents[0].visible = false
      air.update(frame, { ...input, view })
      expect(snapshot(air.group)[0].count).toBe(0)
      air.update({ ...frame, purpose: 'export' }, { ...input, view })
      expect(air.group.visible).toBe(false)
      expect(air.count).toBe(0)
      for (const child of air.group.children) {
        expect((child as THREE.Points).material).toMatchObject({ depthTest: true, depthWrite: false })
      }
    } finally { air.dispose() }
  })

  it('keeps player buffers identical when private rooms, shores and lights change, and clears a masked view', () => {
    const { base, floorId, secret, camera, wind, model, river } = setup()
    const doc = { ...base, terrainAreas: [...base.terrainAreas, { ...river, id: 'secret-pond', visibility: 'gm' as const,
      polygonMm: box(3100, 12500, 11500, 3800) }],
    lights: [...base.lights, { floorId, id: 'secret-lamp', roomId: secret.roomId,
      positionMm: { x: 9000, y: 5000 }, elevationMm: 900, color: '#ffee55', radiusMm: 3500, intensity: 1, visibility: 'gm' as const }],
    }
    const air = new SceneAirEffects()
    const input = { camera, wind, architecture: model, resolvePack }
    try {
      air.update(frame, { ...input, view: filterWorldForAudience(base, 'player') })
      const original = snapshot(air.group)
      air.update(frame, { ...input, view: filterWorldForAudience(doc, 'player') })
      expect(snapshot(air.group)).toEqual(original)
      const mask = { id: 'fog', floorId, name: 'Fog', polygonMm: box(1100, 1100, 4500, 7500), preservePublicRooms: false }
      const masked = filterWorldForAudience({ ...doc, privacyMasks: [mask] }, 'player')
      expect(masked.privacyMasks.length).toBeGreaterThan(0)
      air.update(frame, { ...input, view: masked })
      expect(snapshot(air.group).every(buffer => buffer.count === 0)).toBe(true)
      air.update(frame, { ...input, view: filterWorldForAudience(base, 'player') })
      expect(snapshot(air.group)).toEqual(original)
      air.update({ ...frame, fast: true }, { ...input, view: filterWorldForAudience(base, 'gm') })
      expect(air.group.visible).toBe(false)
    } finally { air.dispose() }
  })

  it('fades fireflies in with darkness while retaining the frame clock and quality budget', () => {
    const { base, camera, wind, model } = setup()
    const air = new SceneAirEffects()
    const fireflyPack = { renderRecipe: { air: { ...pack.renderRecipe.air, motes: 'firefly' } } }
    const input = { camera, wind, architecture: model, resolvePack: (() => fireflyPack) as unknown as PackResolver,
      view: filterWorldForAudience(base, 'gm') }
    const motes = air.group.children[1] as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
    const { uniforms } = motes.material
    try {
      air.update(frame, { ...input, darkness: .35 })
      expect(uniforms.fireflyLight.value).toBe(0)
      const daylight = snapshot(air.group)
      expect(daylight[1].count).toBeGreaterThan(0)
      expect(daylight[1].traits[1]).toBe(2)

      air.update(frame, { ...input, darkness: .76 })
      expect(uniforms.fireflyLight.value).toBeGreaterThan(.5)
      expect(uniforms.fireflyLight.value).toBeLessThan(1)
      expect(uniforms.time.value).toBe(frame.elapsed)
      expect(snapshot(air.group)).toEqual(daylight)

      air.update({ ...frame, quality: 'balanced', elapsed: frame.elapsed + 1 }, { ...input, darkness: 1 })
      expect(uniforms.fireflyLight.value).toBe(1)
      expect(uniforms.time.value).toBe(frame.elapsed + 1)
      expect(air.count).toBeLessThan(daylight[0].count + daylight[1].count)
    } finally { air.dispose() }
  })
})
