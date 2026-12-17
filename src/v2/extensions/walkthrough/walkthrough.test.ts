import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, ExtensionRegistry, filterWorldForAudience, type WorldViewV2 } from '@sceneweave/core'
import { compileColliders, createTerrainProvider, type TerrainBoundsM, type TerrainProviderV2, type WorldKitColliderV2 } from '@sceneweave/terrain'
import { walkthroughCore, walkthroughPlugin, walkthroughSchema, type WalkthroughState } from './index.js'
import { WalkthroughPanel } from './panel.js'
import { computeFogOfWarGrid, resolveCharacterMove, type CharacterMotionState } from './physics.js'
import { previewFor, resetExplored } from './preview.js'

const mount3d = await walkthroughPlugin.load3d()

const at = (x = 0, y = 0, z = 0): CharacterMotionState => ({ x, y, z, vy: 0, grounded: true })
const still = { moveX: 0, moveZ: 0 }, right = { moveX: 1, moveZ: 0 }
const surface = (height = (_x: number, _z: number) => 0, bounds: TerrainBoundsM = { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }): TerrainProviderV2 => ({
  getBounds: () => bounds, getHeightAt: height, getGroundHeightAt: height,
  getNormalAt: () => ({ x: 0, y: 1, z: 0 }), getSurfaceType: () => 'ground',
  isInsidePlayable: (x, z) => x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ,
})
const box = (patch: Partial<WorldKitColliderV2> = {}): WorldKitColliderV2 => ({ id: 'wall', kind: 'solid', tag: 'wall',
  minX: 1, maxX: 1.005, minY: 0, maxY: 3, minZ: -8, maxZ: 8, ...patch })
const platform = (minX: number, maxX: number, maxY: number) => box({ id: `step-${minX}`, tag: 'stairs', kind: 'platform', minX, maxX, maxY })
const config = (fields: Partial<WalkthroughState> = {}) => walkthroughSchema.parse(fields)

describe('walkthrough wire state', () => {
  it('defaults older documents and admits only the four published viewer settings into a player snapshot', async () => {
    expect(config()).toEqual({ cameraMode: 'free', headBob: true, fowEnabled: false, fowMode: 'warcraft', visionRadiusM: 14, blockSight: true, previewAsPlayer: true })
    const state = config({ cameraMode: 'first', headBob: false, fowEnabled: true, fowMode: 'shroud', visionRadiusM: 60, blockSight: false, previewAsPlayer: false })
    for (const invalid of [{ visionRadiusM: 3.99 }, { visionRadiusM: 60.01 }, { cameraMode: 'orbit' }, { headBob: 0 }]) {
      expect(walkthroughSchema.safeParse(invalid).success).toBe(false)
    }
    expect(walkthroughCore).toMatchObject({ id: 'walkthrough', version: 1 })
    const registry = new ExtensionRegistry()
    registry.register(walkthroughCore)
    const doc = { ...createBlankWorld(), extensions: { walkthrough: state } }
    const player = filterWorldForAudience(doc, 'player', registry)
    expect(player.extensions?.walkthrough).toEqual({ fowEnabled: true, fowMode: 'shroud', visionRadiusM: 60, blockSight: false })
    expect(doc.extensions.walkthrough).toEqual(state)
    expect((await walkthroughPlugin.loadSlots()).viewport3d).toBe(WalkthroughPanel)
    const html = renderToStaticMarkup(createElement(WalkthroughPanel, { view: player, state, setState: () => false }))
    for (const text of ['自由', '3P 漫游', '1P 漫游', '3D 迷雾', '墙体遮挡', '重置探索', 'WASD 移动 · 空格跳跃 · 拖拽转视角', 'min="4"', 'max="40"']) expect(html).toContain(text)
    const inactive = renderToStaticMarkup(createElement(WalkthroughPanel, { view: player, state: undefined, setState: () => false }))
    expect(inactive).not.toContain('重置探索'); expect(inactive).not.toContain('空格跳跃')
  })
})

describe('cylindrical character motion in world metres', () => {
  it('follows slopes uphill and downhill, normalizes diagonal input, and keeps the entire cylinder within offset bounds', () => {
    const height = (x: number, z: number) => 0.21 * x - 0.12 * z
    const terrain = surface(height), origin = at()
    const body = resolveCharacterMove(origin, { moveX: 1, moveZ: 1 }, 1, terrain, [], { moveSpeed: 4 })
    expect(body.x).toBeCloseTo(4 / Math.SQRT2); expect(body.z).toBeCloseTo(body.x)
    expect(body.y).toBeCloseTo(height(body.x, body.z)); expect(body.grounded).toBe(true)
    expect(origin).toEqual(at())
    const back = resolveCharacterMove(body, { moveX: -1, moveZ: -1 }, 1, terrain, [], { moveSpeed: 4 })
    expect(back.y).toBeCloseTo(0); expect(back.grounded).toBe(true)
    const offset = surface(undefined, { minX: 47, maxX: 50, minZ: -51, maxZ: -49 })
    const corner = resolveCharacterMove(at(48, 0, -50), { moveX: 1, moveZ: -1 }, 2, offset, [])
    expect(corner.x).toBeCloseTo(49.64); expect(corner.z).toBeCloseTo(-50.64)
  })
  it('slides tangentially along thin solid walls, and uses circular contact at a corner', () => {
    const terrain = surface(), wall = box(), slide = resolveCharacterMove(at(), { moveX: 1, moveZ: 1 }, 0.8, terrain, [wall], { moveSpeed: 6 })
    expect(slide.x).toBeCloseTo(0.64, 7); expect(slide.z).toBeCloseTo(4.8 / Math.SQRT2, 6)
    expect(resolveCharacterMove(slide, right, 0.1, terrain, [wall], { moveSpeed: 80 }).x).toBeCloseTo(0.64, 7)
    const corner = box({ minZ: 1, maxZ: 2, maxY: 0.20 })
    const grazing = resolveCharacterMove(at(0, 0, 0.7), right, 1, terrain, [corner])
    expect(grazing.x).toBeCloseTo(1 - Math.sqrt(0.36 ** 2 - 0.30 ** 2), 6); expect(grazing.y).toBe(0)
    expect(resolveCharacterMove(at(0, 0, 0.63), right, 1, terrain, [corner]).x).toBeGreaterThan(3)
  })
  it('ascends successive maximum-height treads, stops at excessive rises and under low headroom', () => {
    const stairs = [platform(1, 2, 0.45), platform(2, 3, 0.9), platform(3, 4, 1.35), platform(4, 6, 1.81)]
    const terrain = surface(), climbed = resolveCharacterMove(at(), right, 1, terrain, stairs)
    expect(climbed.x).toBeCloseTo(3.64); expect(climbed.y).toBeCloseTo(1.35); expect(climbed.grounded).toBe(true)
    const roof = box({ minX: 0.8, maxX: 5, minY: 1.9, maxY: 2.0 })
    const blocked = resolveCharacterMove(at(), right, 1, terrain, [stairs[0], roof])
    expect(blocked.x).toBeCloseTo(0.64, 3); expect(blocked.y).toBe(0)
    const cliff = surface(x => x >= 1 ? 2 : 0)
    expect(resolveCharacterMove(at(), right, 1, cliff, []).x).toBeCloseTo(1, 3)
  })
  it('jumps from the floor, rejects a second airborne jump and lands on the raised platform', () => {
    const terrain = surface(), boxes = [platform(1.15, 9, 0.85)]
    const airborne = resolveCharacterMove(at(), { ...right, jump: true }, 0.19, terrain, boxes)
    expect(airborne.grounded).toBe(false); expect(airborne.vy).toBeGreaterThan(0)
    expect(resolveCharacterMove(airborne, { ...right, jump: true }, 0.2, terrain, boxes)).toEqual(resolveCharacterMove(airborne, right, 0.2, terrain, boxes))
    const landed = resolveCharacterMove(airborne, right, 0.95, terrain, boxes)
    expect(landed.x).toBeGreaterThan(4); expect(landed).toMatchObject({ y: 0.85, vy: 0, grounded: true })
    const fall = resolveCharacterMove(landed, { moveX: -1, moveZ: 0 }, 1.8, terrain, boxes)
    expect(fall).toMatchObject({ y: 0, vy: 0, grounded: true })
  })
  it('walks under a compiled bridge, clamps rising bodies at its underside, and caps anti-gravity above elevated terrain', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 10000 })
    doc.paths.push({ id: 'bridge', floorId: 'ground', kind: 'bridge', centerlineMm: [{ x: 4000, y: 5000 }, { x: 12000, y: 5000 }],
      widthMm: 1600, elevationMm: 3000, material: 'bridge-timber', visibility: 'public' })
    const view = filterWorldForAudience(doc, 'gm'), terrain = createTerrainProvider(view), boxes = compileColliders(view, { terrain })
    expect(terrain.getHeightAt(6, 5)).toBe(3)
    const under = resolveCharacterMove(at(2, 0, 5), right, 1, terrain, boxes)
    expect(under.x).toBeGreaterThan(6); expect(under.y).toBe(0)
    const rising = resolveCharacterMove(under, still, 0.2, terrain, boxes, { gravity: -8 })
    expect(rising.vy).toBeGreaterThan(0); expect(rising.grounded).toBe(false)
    const ceiling = resolveCharacterMove(rising, still, 2, terrain, boxes, { gravity: -8 })
    expect(ceiling.y + 1.7).toBeCloseTo(2.9); expect(ceiling.vy).toBe(0)
    expect(resolveCharacterMove(ceiling, still, 1, terrain, boxes).grounded).toBe(true)
    const high = resolveCharacterMove(at(0, 23), still, 3, surface(() => 23), [], { gravity: -12, ceilingHeight: 5 })
    expect(high.y + 1.7).toBeCloseTo(28); expect(high.vy).toBe(0)
  })
  it.each(['ramp', 'stairs'] as const)('traverses the terrain compiler’s %s and reaches the final landing', kind => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 7000 })
    doc.paths.push({ id: kind, kind, floorId: 'ground', centerlineMm: [{ x: 2000, y: 3000 }, { x: 9000, y: 3000 }],
      widthMm: 1300, elevationMm: 0, fromElevationMm: 0, toElevationMm: 1500, stepCount: 9, material: 'path-cobble', visibility: 'public' })
    const view = filterWorldForAudience(doc, 'gm'), terrain = createTerrainProvider(view), boxes = compileColliders(view, { terrain })
    const middle = resolveCharacterMove(at(1, 0, 3), right, 0.8, terrain, boxes)
    if (kind === 'ramp') expect(middle.y).toBeCloseTo(terrain.getHeightAt(middle.x, middle.z), 6)
    const body = resolveCharacterMove(middle, right, (9 - middle.x) / 5.5, terrain, boxes)
    expect(body.x).toBeCloseTo(9); expect(body.y).toBeCloseTo(1.5, 2); expect(body.grounded).toBe(true)
  })
})

describe('fog visibility and exploration', () => {
  const bounds = { minX: 0, maxX: 10, minZ: 0, maxZ: 10 }, wall = box({ minX: 5, maxX: 5.001, minZ: 0, maxZ: 10, maxY: 1.8 })
  const sight = { bounds, resolution: 10, viewerX: 2.5, viewerY: 0, viewerZ: 5.5, radiusM: 9, blockSight: true, colliders: [wall] }
  const front = 5 * 10 + 4, behind = 5 * 10 + 8
  it('blocks rays across a thin wall at eye level, reveals low obstacles from above, and sees beneath overhangs', () => {
    const { visible } = computeFogOfWarGrid(sight)
    expect(visible[front]).toBe(255); expect(visible[behind]).toBe(0)
    for (const patch of [{ viewerY: 0.26 }, { blockSight: false }, { colliders: [{ ...wall, minY: 2.5, maxY: 3.5 }] },
      { colliders: [{ ...wall, kind: 'platform' as const }] }]) expect(computeFogOfWarGrid({ ...sight, ...patch }).visible[behind]).toBe(255)
    expect(computeFogOfWarGrid({ ...sight, viewerY: 0.24 }).visible[behind]).toBe(0)
    const aperture = computeFogOfWarGrid({ ...sight, colliders: [{ ...wall, maxZ: 5.2 }, { ...wall, minZ: 5.8 }] }).visible
    expect(aperture[behind]).toBe(255); expect(aperture[8 * 10 + 8]).toBe(0)
  })
  it('casts vertical grid rays, handles off-origin rectangular bounds and enforces circular range', () => {
    const input = { ...sight, bounds: { minX: 20, maxX: 40, minZ: -10, maxZ: 0 }, viewerX: 25, viewerZ: -7.5, radiusM: 4,
      colliders: [box({ minX: 20, maxX: 40, minZ: -6, maxZ: -5.99 })] }
    const { visible } = computeFogOfWarGrid(input)
    expect(visible[3 * 10 + 2]).toBe(255); expect(visible[5 * 10 + 2]).toBe(0)
    expect(visible[2 * 10 + 4]).toBe(255); expect(visible[3 * 10 + 4]).toBe(0)
  })
  it('produces identical sight edges for dense angular sectors and individual exact slab tests', () => {
    const blockers = Array.from({ length: 80 }, (_, i) => {
      const angle = i * 2.39996, distance = 1.6 + i % 4
      const x = 5 + Math.cos(angle) * distance, z = 5 + Math.sin(angle) * distance
      return box({ minX: x, maxX: x + 0.1, minZ: z - 0.17, maxZ: z + 0.17 })
    })
    blockers.push(box({ minX: 0.4, maxX: 1.1, minZ: 0.3, maxZ: 9.7 }))
    const input = { ...sight, resolution: 65, viewerX: 5, viewerZ: 5 }
    const expected = computeFogOfWarGrid({ ...input, colliders: [] }).visible
    for (let i = 0; i < blockers.length; i += 8) {
      const batch = computeFogOfWarGrid({ ...input, colliders: blockers.slice(i, i + 8) }).visible
      for (let j = 0; j < expected.length; j++) expected[j] &= batch[j]
    }
    expect(computeFogOfWarGrid({ ...input, colliders: blockers }).visible).toEqual(expected)
  })
  it('retains visited cells after moving and keeps the input exploration buffer immutable', () => {
    const first = computeFogOfWarGrid({ ...sight, radiusM: 2 })
    const next = computeFogOfWarGrid({ ...sight, radiusM: 2, viewerX: 8.5, prevExplored: first.explored })
    expect(next.visible[front]).toBe(0); expect(next.explored[front]).toBe(255)
    expect(next.visible[behind]).toBe(255); expect(first.explored[behind]).toBe(0)
    expect(next.explored).not.toBe(first.explored)
    expect(computeFogOfWarGrid({ ...sight, resolution: 2, radiusM: 0, prevExplored: first.explored }).explored).toEqual(new Uint8Array(4))
    expect(() => computeFogOfWarGrid({ ...sight, resolution: 1.5 })).toThrow(RangeError)
  })
})

class TrackedTarget extends EventTarget {
  readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
    if (!listener) return
    const set = this.listeners.get(type) ?? new Set<EventListenerOrEventListenerObject>()
    set.add(listener); this.listeners.set(type, set); super.addEventListener(type, listener)
  }
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
    if (!listener) return
    const set = this.listeners.get(type)
    set?.delete(listener); if (!set?.size) this.listeners.delete(type)
    super.removeEventListener(type, listener)
  }
  fire(type: string, data: object = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), data)
    this.dispatchEvent(event)
    return event
  }
}
class TestCanvas extends TrackedTarget {
  readonly ownerDocument = { defaultView: new TrackedTarget(), activeElement: null as Pick<Element, 'closest'> | null }
  captured = new Set<number>()
  setPointerCapture(id: number) { this.captured.add(id) }
  hasPointerCapture(id: number) { return this.captured.has(id) }
  releasePointerCapture(id: number) { this.captured.delete(id) }
}
// Supply the engine-owned namespace to the layer, using real camera, GPU resource and event classes.
const three = await vi.importActual<typeof THREE>('three')
function fixture(audience: WorldViewV2['audience'] = 'gm') {
  const view = filterWorldForAudience(createBlankWorld({ widthMm: 40000, heightMm: 30000 }), audience)
  const scene = new three.Scene(), camera = new three.PerspectiveCamera(43, 1, 0.05, 300), canvas = new TestCanvas()
  const controls = { enabled: true, target: new three.Vector3(6, 0, 15) }
  camera.position.set(6, 8, 23); camera.lookAt(controls.target)
  const ctx = { three, view, scene, camera, controls, state: undefined, renderer: { domElement: canvas as unknown as HTMLCanvasElement } }
  return { ctx, view, scene, camera, controls, canvas, win: canvas.ownerDocument.defaultView }
}
function fogIn(scene: THREE.Scene) {
  const group = scene.getObjectByName('walkthrough-fog')!
  const plane = group.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  const texture = plane.material.uniforms.sight.value as THREE.DataTexture
  const bytes = texture.image.data as Uint8Array, res = texture.image.width
  const sample = (x: number, z: number) => {
    const i = 4 * (Math.floor(z / 30 * res) * res + Math.floor(x / 40 * res))
    return [bytes[i], bytes[i + 1]]
  }
  return { group, plane, texture, sample }
}

describe('engine-injected walkthrough layer', () => {
  it('uses a single standard lighting variant and drops the old floor binding on a remount', () => {
    const { ctx, view, scene } = fixture('player')
    let lighting = { attach: vi.fn() }
    const state = config({ cameraMode: 'third' })
    const layer = mount3d({ ...ctx, getLighting: () => lighting, state })
    try {
      const actor = scene.getObjectByName('walkthrough-avatar')!
      expect(lighting.attach).toHaveBeenCalledWith(actor)
      const parts = actor.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
      expect(parts.every(p => p.material.isMeshStandardMaterial && !p.material.flatShading)).toBe(true)
      expect(parts.some(p => !p.geometry.index && p.geometry.hasAttribute('normal'))).toBe(true)
      const dispose = vi.fn()
      parts[0].material.addEventListener('dispose', dispose)
      layer.sync(view, config({ cameraMode: 'first' }))
      layer.sync(view, state)
      expect(lighting.attach).toHaveBeenCalledTimes(1)
      lighting = { attach: vi.fn() }
      layer.sync(view, state)
      expect(dispose).toHaveBeenCalledTimes(1)
      expect(actor.parent).toBeNull()
      expect(lighting.attach).toHaveBeenCalledWith(scene.getObjectByName('walkthrough-avatar'))
    } finally { layer.dispose() }
  })

  it('passes grounded movement and its previous location to the grass surface in both walk modes', () => {
    const { ctx, view, win } = fixture(), stampGrass = vi.fn()
    const layer = mount3d({ ...ctx, stampGrass, state: config({ cameraMode: 'first' }) })
    try {
      layer.update(0.1, 0.1)
      expect(stampGrass).not.toHaveBeenCalled()
      win.fire('keydown', { code: 'KeyW' })
      layer.update(0.1, 0.2)
      expect(stampGrass).toHaveBeenCalledWith(6, 0, expect.closeTo(14.45), expect.any(Number), 6, 15)
      layer.sync(view, config({ cameraMode: 'third' }))
      layer.update(0.1, 0.3)
      expect(stampGrass).toHaveBeenLastCalledWith(6, 0, expect.closeTo(13.90), expect.any(Number), 6, expect.closeTo(14.45))
      win.fire('keydown', { code: 'Space' })
      layer.update(0.1, 0.4)
      expect(stampGrass).toHaveBeenCalledTimes(2)
    } finally {
      layer.dispose()
    }
  })

  it('leases the camera once across 1P/3P swaps, handles input and active form focus, and restores both enabled states', () => {
    const { ctx, view, scene, camera, controls, canvas, win } = fixture()
    const position = camera.position.clone(), rotation = camera.quaternion.clone(), target = controls.target.clone()
    const layer = mount3d({ ...ctx, view: null })
    expect(scene.children).toHaveLength(0); expect(win.listeners.size).toBe(0)
    layer.sync(view, config({ cameraMode: 'first', headBob: false }))
    expect(controls.enabled).toBe(false); expect(camera.fov).toBe(62); expect(camera.position.toArray()).toEqual([6, 1.55, 15])
    canvas.ownerDocument.activeElement = { closest: () => ({}) as Element }
    expect(win.fire('keydown', { code: 'KeyW' }).defaultPrevented).toBe(false)
    layer.update(0.2, 0.2); expect(camera.position.z).toBe(15)
    canvas.ownerDocument.activeElement = null
    expect(win.fire('keydown', { code: 'ArrowUp' }).defaultPrevented).toBe(true)
    layer.update(0.2, 0.4); expect(camera.position.z).toBeCloseTo(13.9)
    win.fire('keyup', { code: 'ArrowUp' }); win.fire('keydown', { code: 'Space' })
    // A state synchronization between keydown and the animation frame must not swallow a jump.
    layer.sync(view, config({ cameraMode: 'first', headBob: false }))
    layer.update(0.1, 0.5); expect(camera.position.y).toBeGreaterThan(2)
    canvas.fire('pointerdown', { isPrimary: true, button: 0, pointerId: 7, clientX: 30, clientY: 60 })
    const beforeLook = camera.quaternion.clone()
    canvas.fire('pointermove', { pointerId: 7, clientX: 90, clientY: 80 }); layer.update(0.02, 0.52)
    expect(camera.quaternion.angleTo(beforeLook)).toBeGreaterThan(0.25); expect(canvas.captured.has(7)).toBe(true)
    win.fire('blur'); expect(canvas.captured.size).toBe(0)
    layer.sync(view, config({ cameraMode: 'third' })); layer.update(1, 1.52)
    const pawn = scene.getObjectByName('walkthrough-avatar')!
    expect(pawn.visible).toBe(true); expect(pawn.position.y).toBe(0); expect(camera.position.y).toBeGreaterThan(1.7)
    expect([...win.listeners.values()].every(set => set.size === 1)).toBe(true)
    layer.sync(view, config({ cameraMode: 'first' })); expect(pawn.visible).toBe(false)
    layer.sync(view, undefined)
    expect(controls.enabled).toBe(true); expect(camera.fov).toBe(43); expect(camera.position.toArray()).toEqual(position.toArray())
    expect(camera.quaternion.toArray()).toEqual(rotation.toArray()); expect(controls.target.toArray()).toEqual(target.toArray())
    expect(win.listeners.size + canvas.listeners.size).toBe(0)
    controls.enabled = false
    layer.sync(view, config({ cameraMode: 'third' })); layer.dispose(); layer.dispose()
    expect(controls.enabled).toBe(false); expect(camera.position.toArray()).toEqual(position.toArray()); expect(scene.children).toHaveLength(0)
  })
  it('updates the RG texture at the orbit target, retains memory while disabled and resets immediately without moving', () => {
    const { ctx, view, controls, scene } = fixture(), state = config({ fowEnabled: true, visionRadiusM: 4 })
    const layer = mount3d({ ...ctx, state }), { sample, texture, plane, group } = fogIn(scene)
    expect(group.children).toHaveLength(3); expect(plane.material.transparent).toBe(true); expect(plane.material.depthWrite).toBe(false)
    plane.geometry.computeBoundingBox()
    expect(plane.geometry.boundingBox!.min.x).toBe(-8); expect(plane.geometry.boundingBox!.max.z).toBe(38)
    expect(texture.format).toBe(three.RGBAFormat); expect(sample(6, 15)).toEqual([255, 255]); expect(sample(32, 15)).toEqual([0, 0])
    const version = texture.version
    layer.update(0.1, 7); expect(texture.version).toBe(version); expect(plane.material.uniforms.clock.value).toBe(7)
    controls.target.x = 32; layer.update(0.1, 7.1)
    expect(sample(6, 15)).toEqual([0, 255]); expect(sample(32, 15)).toEqual([255, 255])
    layer.sync(view, { ...state, fowMode: 'shroud' }); expect(plane.material.uniforms.memory.value).toBe(0)
    layer.sync(view, undefined); expect(scene.getObjectByName('walkthrough-fog')).toBeUndefined()
    layer.sync(view, state); const again = fogIn(scene)
    expect(again.sample(6, 15)).toEqual([0, 255]); resetExplored(view)
    expect(again.sample(6, 15)).toEqual([0, 0]); expect(again.sample(32, 15)).toEqual([255, 255])
    layer.dispose()
  })
  it('casts sight from the walking character’s eyes through a jump in both camera modes', () => {
    const { ctx, view, scene, camera, win } = fixture()
    const courtyard: WorldViewV2 = { ...view, walls: [{ id: 'low-wall', floorId: view.floor.id, startMm: { x: 9000, y: 0 }, endMm: { x: 9000, y: 30000 },
      thicknessMm: 120, heightMm: 1750, elevationMm: 0, style: 'ruins-stone', roomIds: [], blocksSight: true, blocksMovement: true, openings: [] }] }
    const state = config({ cameraMode: 'third', fowEnabled: true }), layer = mount3d({ ...ctx, view: courtyard, state })
    const { sample } = fogIn(scene)
    expect(camera.position.y).toBeGreaterThan(1.75); expect(sample(12, 15)).toEqual([0, 0])
    win.fire('keydown', { code: 'Space' }); layer.update(0.1, 0.1)
    expect(sample(12, 15)).toEqual([255, 255])
    layer.sync(courtyard, { ...state, cameraMode: 'first' }); layer.update(1, 1.1)
    expect(camera.position.y).toBeCloseTo(1.55); expect(sample(12, 15)).toEqual([0, 255])
    layer.dispose()
  })
  it('reuses the cached grid across settings-only snapshots and recompiles edited walls', () => {
    const { ctx, view, scene } = fixture(), state = config({ fowEnabled: true })
    const layer = mount3d({ ...ctx, state }), first = fogIn(scene)
    expect(first.sample(12, 15)).toEqual([255, 255])
    const edit = { ...view, floor: { ...view.floor }, terrainAreas: [...view.terrainAreas] }
    layer.sync(edit, { ...state, visionRadiusM: 12 }); expect(fogIn(scene).texture).toBe(first.texture)
    const changed: WorldViewV2 = { ...edit, walls: [{ id: 'partition', floorId: view.floor.id, startMm: { x: 9000, y: 0 }, endMm: { x: 9000, y: 30000 },
      thicknessMm: 120, heightMm: 2500, elevationMm: 0, style: 'ruins-stone', roomIds: [], blocksSight: true, blocksMovement: true, openings: [] }] }
    const disposed = vi.fn(); first.texture.addEventListener('dispose', disposed)
    layer.sync(changed, state); expect(disposed).toHaveBeenCalledTimes(1)
    const current = fogIn(scene); expect(current.sample(12, 15)).toEqual([0, 255])
    current.plane.geometry.computeBoundingBox(); expect(current.plane.geometry.boundingBox!.max.y).toBeCloseTo(2.5)
    expect(current.plane.material.depthTest).toBe(false)
    layer.sync(changed, { ...state, blockSight: false, cameraMode: 'first' }); expect(current.sample(12, 15)).toEqual([255, 255])
    expect(current.plane.material.depthTest).toBe(true)
    layer.dispose()
  })
  it('isolates player overrides, exploration and reset events per filtered view and scope', () => {
    const { ctx, view, scene, controls } = fixture(), state = config({ fowEnabled: true, visionRadiusM: 4 })
    const layer = mount3d({ ...ctx, state })
    controls.target.x = 32; layer.update(0.1, 1); expect(fogIn(scene).sample(6, 15)).toEqual([0, 255])
    const player = { ...view, audience: 'player' as const }
    layer.sync(player, state); expect(fogIn(scene).sample(6, 15)).toEqual([0, 0])
    controls.target.x = 6; layer.update(0.1, 2)
    resetExplored(view); expect(fogIn(scene).sample(32, 15)).toEqual([0, 255])
    previewFor(player).setLocal({ cameraMode: 'third' }); expect(controls.enabled).toBe(false)
    expect(scene.getObjectByName('walkthrough-avatar')?.visible).toBe(true)
    expect(state.cameraMode).toBe('free'); expect(player.extensions).toBeUndefined()
    previewFor(player).setLocal(undefined); expect(controls.enabled).toBe(true)
    layer.dispose(); previewFor(player).setLocal({ cameraMode: 'first' }); expect(controls.enabled).toBe(true)
  })
  it('adopts the new orbit pose when the host reframes a different floor during a walk', () => {
    const { ctx, view, camera, controls } = fixture(), state = config({ cameraMode: 'first' })
    const layer = mount3d({ ...ctx, state })
    controls.target.set(20, 4, 15); camera.position.set(26, 12, 25); camera.lookAt(controls.target)
    const position = camera.position.clone(), rotation = camera.quaternion.clone(), target = controls.target.clone()
    const upstairs = { ...view, floor: { ...view.floor, id: 'upper', elevationMm: 4000 }, terrainAreas: [] }
    layer.sync(upstairs, state); expect(camera.position.y).toBeCloseTo(5.55)
    layer.dispose(); expect(controls.enabled).toBe(true); expect(camera.fov).toBe(43)
    expect(camera.position.toArray()).toEqual(position.toArray()); expect(camera.quaternion.toArray()).toEqual(rotation.toArray())
    expect(controls.target.toArray()).toEqual(target.toArray())
  })
  it('restores the host if the initial mount fails after taking control of the camera', () => {
    const { ctx, view, scene, camera, controls, canvas, win } = fixture(), position = camera.position.clone()
    const add = scene.add.bind(scene)
    vi.spyOn(scene, 'add').mockImplementationOnce((...objects) => { add(...objects); throw new Error('interrupted mount') })
    expect(() => mount3d({ ...ctx, state: config({ cameraMode: 'third' }) })).toThrow('interrupted mount')
    resetExplored(view); expect(controls.enabled).toBe(true); expect(camera.fov).toBe(43)
    expect(camera.position.toArray()).toEqual(position.toArray()); expect(scene.children).toHaveLength(0)
    expect(canvas.listeners.size + win.listeners.size).toBe(0)
  })
  it('detaches every listener and mesh and disposes every unique geometry, material and texture exactly once', () => {
    const { ctx, view, scene, controls, camera, win, canvas } = fixture(), state = config({ cameraMode: 'third', fowEnabled: true })
    const sibling = new three.Group(); scene.add(sibling)
    const position = camera.position.clone(), rotation = camera.quaternion.clone(), target = controls.target.clone()
    const layer = mount3d({ ...ctx, state })
    const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
    scene.traverse(node => {
      if (node instanceof three.Mesh) {
        resources.add(node.geometry)
        for (const m of Array.isArray(node.material) ? node.material : [node.material]) resources.add(m)
      }
    })
    resources.add(fogIn(scene).texture)
    const disposed = [...resources].map(resource => {
      const listener = vi.fn(); resource.addEventListener('dispose', listener); return listener
    })
    expect(disposed.length).toBeGreaterThan(10)
    canvas.fire('pointerdown', { button: 0, isPrimary: true, pointerId: 3, clientX: 0, clientY: 0 })
    win.fire('keydown', { code: 'KeyD' }); layer.update(0.15, 0.15)
    layer.dispose(); layer.dispose(); layer.sync(view, state); layer.update(1, 2); resetExplored(view)
    expect(disposed.every(listener => listener.mock.calls.length === 1)).toBe(true)
    expect(scene.children).toEqual([sibling]); expect(win.listeners.size + canvas.listeners.size + canvas.captured.size).toBe(0)
    expect(camera.position.toArray()).toEqual(position.toArray()); expect(camera.quaternion.toArray()).toEqual(rotation.toArray())
    expect(controls.target.toArray()).toEqual(target.toArray()); expect(controls.enabled).toBe(true); expect(camera.fov).toBe(43)
  })
})
