import type * as THREE from 'three'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBlankWorld, ExtensionRegistry, filterWorldForAudience, WorldStore,
  type PropV2, type WorldViewV2,
} from '@sceneweave/core'
import {
  atmospherePlusCore, atmospherePlusPlugin, atmospherePlusSchema, DEFAULT_WEATHER_CONFIG,
  WEATHER_PRESETS, weatherConfigSchema, type AtmospherePlusState,
} from './index.js'

const three = await vi.importActual<typeof THREE>('three')
const mount3d = await atmospherePlusPlugin.load3d()
const panoramaUrl = 'data:image/png;base64,iVBORw0KGgo='
const world = () => createBlankWorld({ widthMm: 12000, heightMm: 12000 })
const state = (input: Partial<AtmospherePlusState> = {}) => atmospherePlusSchema.parse(input)

function prop(id: string, changes: Partial<PropV2> = {}): PropV2 {
  return {
    id, floorId: 'ground', name: id, category: 'generic', positionMm: { x: 1000, y: 2000 }, elevationMm: 0,
    rotationDeg: 0, sizeMm: { width: 1000, depth: 1000, height: 1000 }, layer: 'object', visibility: 'public', ...changes,
  }
}

function propGroup(id: string) {
  const group = new three.Group()
  group.userData.entity = { kind: 'prop', id }
  group.position.set(2, 3, 5)
  group.rotation.set(0.1, 0.6, 0.2)
  group.scale.set(1.1, 1.4, 1.7)
  return group
}

function layerFixture(view = filterWorldForAudience(world(), 'gm'), initialState?: AtmospherePlusState, scene = new three.Scene()) {
  const camera = new three.PerspectiveCamera()
  camera.position.set(2, 8, 6)
  const layer = mount3d({ three, scene, camera, view, state: initialState })
  const group = scene.getObjectByName('ext-atmosphere-plus') as THREE.Group
  expect(group).toBeInstanceOf(three.Group)
  return { scene, camera, layer, group, view }
}

function disposeSpies(object: THREE.Mesh | THREE.Points, texture?: THREE.Texture | null) {
  const material = object.material as THREE.Material
  return [object.geometry, material, ...(texture ? [texture] : [])].map(resource => vi.spyOn(resource, 'dispose'))
}

function config(overrides: Partial<NonNullable<AtmospherePlusState['weatherConfig']>> = {}) {
  return { ...DEFAULT_WEATHER_CONFIG, ...overrides }
}

afterEach(() => vi.restoreAllMocks())

describe('atmosphere-plus model and slots', () => {
  it('defines an independently installable versioned namespace with strict enums and defaults', () => {
    expect(atmospherePlusPlugin.id).toBe('atmosphere-plus')
    expect(atmospherePlusPlugin.core).toBe(atmospherePlusCore)
    expect(atmospherePlusCore.version).toBe(1)
    expect(state()).toEqual({ season: 'spring', skyEffect: 'auto', propMotions: {}, propClips: {} })
    expect(atmospherePlusCore.parse({ season: 'winter', skyEffect: 'aurora', propClips: { lamp: 'Idle' } }))
      .toMatchObject({ season: 'winter', skyEffect: 'aurora', propClips: { lamp: 'Idle' } })
    expect(atmospherePlusCore.parse({ season: 'summer' })).toMatchObject({ season: 'summer' })
    for (const input of [
      null, { season: 'monsoon' }, { skyEffect: 'moon' }, { skyTextureAssetId: '' }, { propClips: { lamp: 12 } },
      { propMotions: { lamp: 'fly' } }, { propMotions: { constructor: 'spin' } }, { weatherConfig: { enabled: true } },
    ]) expect(atmospherePlusSchema.safeParse(input).success).toBe(false)
  })

  it('limits panoramas to inline static image data or project asset references', () => {
    expect(state({ skyTextureDataUrl: panoramaUrl }).skyTextureDataUrl).toBe(panoramaUrl)
    expect(state({ skyTextureAssetId: 'asset-panorama' }).skyTextureAssetId).toBe('asset-panorama')
    for (const url of [
      'https://example.test/photo.png', 'data:text/html;base64,AAAA', 'data:image/svg+xml;base64,AAAA',
      'data:image/png;base64,', 'data:image/png;base64,A=A=', 'data:image/png;base64,AA==\n',
      'data:image/png;base64,' + 'A'.repeat(4 * Math.ceil((20 * 1024 * 1024 + 1) / 3)),
    ]) expect(atmospherePlusSchema.safeParse({ skyTextureDataUrl: url }).success).toBe(false)
  })

  it('accepts all four presets and signed speed and enforces every slider bound', () => {
    expect(Object.keys(WEATHER_PRESETS)).toEqual(['bloodRain', 'reverseSnow', 'ashEmbers', 'toxicSpores'])
    expect(WEATHER_PRESETS.reverseSnow).toMatchObject({ type: 'snow', enabled: true })
    expect(WEATHER_PRESETS.reverseSnow.speed).toBeLessThan(0)
    expect(WEATHER_PRESETS.bloodRain.color).toBe('#e2384c')
    for (const preset of Object.values(WEATHER_PRESETS)) expect(weatherConfigSchema.parse(preset)).toEqual(preset)
    for (const overrides of [{ density: 0, size: 0.4, speed: -3, opacity: 0, fogDensity: 0 },
      { density: 3, size: 3, speed: 3, opacity: 1, fogDensity: 0.08 }]) {
      expect(weatherConfigSchema.safeParse(config(overrides)).success).toBe(true)
    }
    for (const overrides of [
      { density: -0.1 }, { density: 3.01 }, { speed: -3.01 }, { speed: 3.01 }, { size: 0.39 }, { size: 3.01 },
      { opacity: -0.1 }, { opacity: 1.01 }, { fogDensity: -0.01 }, { fogDensity: 0.081 }, { windX: Infinity }, { windZ: NaN },
    ]) expect(weatherConfigSchema.safeParse(config(overrides)).success).toBe(false)
  })

  it('publishes the global atmosphere and only public prop settings in the player projection', () => {
    const doc = world()
    doc.floors.push({ ...doc.floors[0], id: 'upper', index: 1, elevationMm: 3000 })
    doc.props = [prop('public-prop'), prop('gm-only-prop', { visibility: 'gm' }),
      prop('public-upper-prop', { floorId: 'upper' }), prop('in-secret-room', { positionMm: { x: 8000, y: 8000 } }),
      prop('linked-to-secret-room', { roomId: 'secret-room' })]
    doc.rooms = [{
      id: 'secret-room', floorId: 'ground', name: 'GM room', purpose: '', elevationMm: 0, visibility: 'gm', floorMaterial: 'wood-floor',
      polygonMm: [{ x: 7000, y: 7000 }, { x: 9000, y: 7000 }, { x: 9000, y: 9000 }, { x: 7000, y: 9000 }],
    }]
    const raw = state({
      season: 'winter', skyEffect: 'galaxy', skyTextureDataUrl: panoramaUrl, weatherConfig: WEATHER_PRESETS.reverseSnow,
      propMotions: { 'public-prop': 'spin', 'public-upper-prop': 'float', 'gm-only-prop': 'sway', 'in-secret-room': 'pulse', stale: 'patrol' },
      propClips: { 'public-prop': 'Idle', 'gm-only-prop': 'Secret clip', 'linked-to-secret-room': 'Secret clip too', stale: 'Deleted prop' },
    })
    doc.extensions = { 'atmosphere-plus': raw }
    const registry = new ExtensionRegistry()
    registry.register(atmospherePlusCore)
    const gm = filterWorldForAudience(doc, 'gm', registry)
    expect(gm.extensions?.['atmosphere-plus']).toEqual(raw)
    expect(atmospherePlusCore.filterForAudience(raw, { audience: 'gm', floorId: 'ground', doc })).toBe(raw)
    const player = filterWorldForAudience(doc, 'player', registry)
    expect(player.extensions?.['atmosphere-plus']).toEqual({
      season: 'winter', skyEffect: 'galaxy', skyTextureDataUrl: panoramaUrl, weatherConfig: WEATHER_PRESETS.reverseSnow,
      propMotions: { 'public-prop': 'spin', 'public-upper-prop': 'float' }, propClips: { 'public-prop': 'Idle' },
    })
    expect(raw.propClips['gm-only-prop']).toBe('Secret clip')
  })

  it('includes an explicitly selected project panorama even when it is unused by visible scene entities', () => {
    const doc = world()
    const registry = new ExtensionRegistry()
    registry.register(atmospherePlusCore)
    doc.assets = { sky: { id: 'sky', mimeType: 'image/png', dataUrl: panoramaUrl } }
    doc.extensions = { 'atmosphere-plus': { skyTextureAssetId: 'sky' } }
    const view = filterWorldForAudience(doc, 'player', registry)
    expect(view.assets).toEqual({})
    expect(view.extensions?.['atmosphere-plus']).toMatchObject({ skyTextureAssetId: 'sky', skyTextureDataUrl: panoramaUrl })
  })

  it('supports atomic extension patches through WorldStore undo and redo', () => {
    const registry = new ExtensionRegistry()
    registry.register(atmospherePlusCore)
    const store = new WorldStore(world(), registry)
    expect(store.patchExtensionData<AtmospherePlusState>('atmosphere-plus', current => ({
      ...state(current), season: 'autumn', weatherConfig: WEATHER_PRESETS.ashEmbers,
    }))).toBe(true)
    expect(store.getSnapshot().extensions?.['atmosphere-plus']).toMatchObject({ season: 'autumn' })
    store.undo()
    expect(store.getSnapshot().extensions).toBeUndefined()
    store.redo()
    expect(store.getSnapshot().extensions?.['atmosphere-plus']).toMatchObject({ weatherConfig: WEATHER_PRESETS.ashEmbers })
  })

  it('renders both slots and disables their player controls', async () => {
    const { atmosphere, prop: propSlot } = await atmospherePlusPlugin.loadSlots()
    const view = filterWorldForAudience(world(), 'player')
    const context = { view, state: state({ weatherConfig: WEATHER_PRESETS.reverseSnow }), patchState: () => false }
    const html = renderToStaticMarkup(createElement(atmosphere, context))
    expect(html).toContain('天象、四季与粒子天气')
    expect(html).toMatch(/<fieldset[^>]* disabled=""/)
    for (const label of ['极光', '全景天空图', '血雨', '逆雪', '火星灰烬', '还原', '密度', '速度（负值上升）', '南北向风速', '雾浓度']) {
      expect(html).toContain(label)
    }
    expect(renderToStaticMarkup(createElement(propSlot, context))).toBe('')
    const propHtml = renderToStaticMarkup(createElement(propSlot, { ...context, selectedProp: prop('lamp') }))
    expect(propHtml).toContain('物件动态与动画')
    expect(propHtml).toMatch(/<fieldset[^>]* disabled=""/)
    expect(propHtml).toContain('<option value="Walk"')
  })
})

describe('atmosphere-plus 3D layer', () => {
  it('bounds, styles and animates the particle pool, including wind and upward reverse snow', () => {
    const scene = new three.Scene()
    const baseSnow = new three.Points()
    baseSnow.name = 'weather-snow'
    baseSnow.layers.enable(2)
    const originalMask = baseSnow.layers.mask
    const originalFog = new three.Fog('#506070', 16, 70)
    scene.fog = originalFog
    scene.add(baseSnow)
    const weatherConfig = { ...WEATHER_PRESETS.reverseSnow, density: 3, windX: 0.25, windZ: -0.15 }
    const { layer, group, view } = layerFixture(undefined, state({ weatherConfig }), scene)
    const particles = group.getObjectByName('weather-particles') as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    expect(particles).toBeInstanceOf(three.Points)
    expect(baseSnow.layers.mask).toBe(0)
    const position = particles.geometry.getAttribute('position')
    expect(position.count).toBe(960)
    expect(particles.geometry.drawRange.count).toBe(960)
    expect(particles.material.color.getHexString()).toBe('e5f4ff')
    expect(particles.material.opacity).toBe(weatherConfig.opacity)
    expect(scene.fog).toBeInstanceOf(three.FogExp2)
    expect(scene.fog).toMatchObject({ density: weatherConfig.fogDensity })
    expect(scene.fog?.color.getHexString()).toBe('b5cbdc')
    const start = [position.getX(0), position.getY(0), position.getZ(0)]
    layer.update(0.1, 0.1)
    expect(position.getX(0)).toBeCloseTo(start[0] + 0.025)
    expect(position.getY(0)).toBeGreaterThan(start[1])
    const depth = view.boundsMm.height / 1000 + 4
    expect(position.getZ(0)).toBeCloseTo(start[2] - 0.015 + depth)

    const snowMapDisposal = vi.spyOn(particles.material.map!, 'dispose')
    layer.sync(view, state({ weatherConfig: config({ density: 1.5, color: '#ae263d', speed: 1 }) }))
    expect(snowMapDisposal).toHaveBeenCalledTimes(1)
    expect(group.getObjectByName('weather-particles')).toBe(particles)
    expect(particles.geometry.getAttribute('position')).toBe(position)
    expect(particles.geometry.drawRange.count).toBe(480)
    expect(particles.material.color.getHexString()).toBe('ae263d')
    const snowY = position.getY(0)
    layer.update(0.1, 0.2)
    expect(position.getY(0)).toBeLessThan(snowY)
    expect(scene.fog).toBe(originalFog)
    layer.sync(view, state({ weatherConfig: config({ density: 0 }) }))
    expect(particles.geometry.drawRange.count).toBe(0)
    expect(particles.visible).toBe(false)
    const disposal = disposeSpies(particles, particles.material.map)
    layer.sync(view, state({ weatherConfig: config({ enabled: false }) }))
    expect(baseSnow.layers.mask).toBe(originalMask)
    expect(group.getObjectByName('weather-particles')).toBeUndefined()
    layer.dispose()
    for (const spy of disposal) expect(spy).toHaveBeenCalledTimes(1)
  })

  it('tints lights and fog from the current host values and restores them on reset and disposal', () => {
    const scene = new three.Scene()
    const ambient = new three.AmbientLight('#d8bca2')
    const hemisphere = new three.HemisphereLight('#b3c8d2', '#765b47')
    const fog = new three.FogExp2('#a2998c', 0.01)
    scene.add(ambient, hemisphere)
    scene.fog = fog
    const before = vi.fn()
    const after = vi.fn()
    scene.onBeforeRender = before
    scene.onAfterRender = after
    const original = [ambient.color, hemisphere.color, hemisphere.groundColor, fog.color].map(color => color.getHexString())
    const colors = () => [ambient.color, hemisphere.color, hemisphere.groundColor, fog.color].map(color => color.getHexString())
    const { layer, camera, view } = layerFixture(undefined, state({ season: 'autumn' }), scene)
    const tinted = colors()
    tinted.forEach((color, i) => expect(color).not.toBe(original[i]))
    layer.update(0.1, 0.1)
    expect(colors()).toEqual(tinted)
    const draw = () => {
      Reflect.apply(scene.onBeforeRender, scene, [undefined, scene, camera])
      Reflect.apply(scene.onAfterRender, scene, [undefined, scene, camera])
    }
    draw()
    expect(before).toHaveBeenCalledTimes(1)
    expect(after).toHaveBeenCalledTimes(1)
    expect(colors()).toEqual(original)
    ambient.color.set('#8080ba')
    layer.sync(view, state({ season: 'blight', weatherConfig: WEATHER_PRESETS.toxicSpores }))
    expect(scene.fog).toBeInstanceOf(three.FogExp2)
    expect(scene.fog?.color.getHexString()).toBe('60794d')
    layer.sync(view, state())
    expect(scene.fog).toBe(fog)
    expect(ambient.color.getHexString()).toBe('8080ba')
    expect(fog.density).toBe(0.01)
    layer.sync(view, state({ season: 'winter', weatherConfig: WEATHER_PRESETS.bloodRain }))
    layer.dispose()
    expect(colors()).toEqual(['8080ba', ...original.slice(1)])
    expect(scene.fog).toBe(fog)
    expect(scene.onBeforeRender).toBe(before)
    expect(scene.onAfterRender).toBe(after)
  })

  it('replaces sky effects, tracks the camera and releases all owned geometry, materials and textures', () => {
    const texture = new three.Texture({ width: 128, height: 64 } as HTMLImageElement)
    const load = vi.spyOn(three.TextureLoader.prototype, 'load').mockImplementation((_url, onLoad) => {
      onLoad?.(texture)
      return texture
    })
    const { layer, group, view, camera, scene } = layerFixture(undefined, state({ skyEffect: 'aurora' }))
    const aurora = group.getObjectByName('sky-aurora') as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>
    const auroraDisposal = disposeSpies(aurora)
    camera.position.set(-4, 6, 12)
    layer.update(0.1, 1.25)
    expect(aurora.position.toArray()).toEqual(camera.position.toArray())
    expect(aurora.material.uniforms.time.value).toBe(1.25)
    const assetView = { ...view, assets: { sky: { id: 'sky', mimeType: 'image/png' as const, dataUrl: panoramaUrl } } }
    layer.sync(assetView, state({ skyEffect: 'storm', skyTextureAssetId: 'sky', weatherConfig: WEATHER_PRESETS.ashEmbers }))
    expect(group.getObjectByName('sky-aurora')).toBeUndefined()
    for (const spy of auroraDisposal) expect(spy).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledOnce()
    expect(load.mock.calls[0][0]).toBe(panoramaUrl)
    const dome = group.getObjectByName('sky-panorama') as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>
    expect(dome.visible).toBe(true)
    expect(dome.material.uniforms.panorama.value).toBe(texture)
    expect(texture.colorSpace).toBe(three.SRGBColorSpace)
    const otherSky = group.getObjectByName('sky-storm') as THREE.Mesh
    const weather = group.getObjectByName('weather-particles') as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    const disposal = [...disposeSpies(dome, texture), ...disposeSpies(otherSky), ...disposeSpies(weather, weather.material.map)]
    layer.dispose()
    layer.dispose()
    expect(scene.getObjectByName(group.name)).toBeUndefined()
    expect(group.children).toHaveLength(0)
    for (const spy of disposal) expect(spy).toHaveBeenCalledTimes(1)
  })

  it('ignores panorama load callbacks arriving after a reset', () => {
    const texture = new three.Texture({ width: 8, height: 4 } as HTMLImageElement)
    let loaded: Parameters<THREE.TextureLoader['load']>[1]
    vi.spyOn(three.TextureLoader.prototype, 'load').mockImplementation((_url, onLoad) => {
      loaded = onLoad
      return texture
    })
    const { layer, group, view } = layerFixture(undefined, state({ skyTextureDataUrl: panoramaUrl }))
    const dome = group.getObjectByName('sky-panorama') as THREE.Mesh
    expect(dome.visible).toBe(false)
    const disposals = disposeSpies(dome, texture)
    layer.sync(view, state())
    loaded?.(texture)
    expect(group.children).toHaveLength(0)
    expect(dome.visible).toBe(false)
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1)
    layer.dispose()
  })

  it.each(['spin', 'float', 'sway', 'patrol', 'pulse'] as const)('animates %s without resnapshotting its base on sync', motion => {
    const scene = new three.Scene()
    const group = propGroup('lamp')
    group.updateMatrix()
    const base = group.matrix.clone()
    scene.add(group)
    const current = state({ propMotions: { lamp: motion } })
    const { layer, view } = layerFixture(undefined, current, scene)
    layer.update(0.1, 0.6)
    group.updateMatrix()
    expect(group.matrix.equals(base)).toBe(false)
    const animated = group.matrix.clone()
    layer.sync(view, current)
    layer.update(0.1, 0.6)
    group.updateMatrix()
    expect(group.matrix.equals(animated)).toBe(true)
    layer.dispose()
    group.updateMatrix()
    expect(group.matrix.equals(base)).toBe(true)
  })

  it.each(['spin', 'float', 'sway', 'patrol', 'pulse'] as const)('keeps %s in phase around the edited pose', motion => {
    const scene = new three.Scene()
    const node = propGroup('lamp')
    scene.add(node)
    const current = state({ propMotions: { lamp: motion } })
    const { layer, view } = layerFixture(undefined, current, scene)
    const edits = layer.incrementalEdits!
    expect([...(edits.unbatchedProps ?? [])]).toEqual([node])
    layer.update(0.1, 1.25)
    const offset = node.position.clone().sub(new three.Vector3(2, 3, 5))
    const yaw = node.rotation.y - 0.6
    const scale = node.scale.x / 1.1
    edits.beforePoseEdit!()
    expect(node.position.toArray()).toEqual([2, 3, 5])
    expect(node.rotation.y).toBe(0.6)
    node.position.set(6, 7, 8)
    node.rotation.y = -0.8
    node.scale.setScalar(2)
    edits.beforePoseEdit!() // A rail and terrain adjustment can share a sync.
    layer.sync(view, current)
    expect(node.position.toArray()).toEqual(new three.Vector3(6, 7, 8).add(offset).toArray().map(x => expect.closeTo(x, 9)))
    expect(node.rotation.y).toBeCloseTo(-0.8 + yaw)
    expect(node.scale.x).toBeCloseTo(2 * scale)
    layer.update(0.1, 1.35)
    layer.sync(view, state())
    expect(node.position.toArray()).toEqual([6, 7, 8])
    expect(node.rotation.y).toBe(-0.8)
    expect(node.scale.toArray()).toEqual([2, 2, 2])
    expect([...(edits.unbatchedProps ?? [])]).toEqual([])
    layer.dispose()
  })

  it('restores retired props and attaches replacements after a scene rebuild', () => {
    const scene = new three.Scene()
    const oldProp = propGroup('lamp')
    const container = new three.Group().add(oldProp)
    scene.add(container)
    const current = state({ propMotions: { lamp: 'float' } })
    const { layer, view } = layerFixture(undefined, current, scene)
    layer.update(0.1, 1)
    expect(oldProp.position.y).toBeGreaterThan(3)
    container.removeFromParent()
    layer.update(0.1, 1.1)
    expect(oldProp.position.y).toBe(3)
    const nextProp = propGroup('lamp')
    nextProp.position.y = 8
    scene.add(nextProp)
    layer.sync(view, current)
    layer.update(0.1, 1.2)
    expect(nextProp.position.y).toBeGreaterThan(8)
    layer.sync(view, state({ propMotions: { lamp: 'none' } }))
    expect(nextProp.position.y).toBe(8)
    layer.dispose()
  })

  it('plays a requested clip already exposed by a mounted model and restores its pose when switched off', () => {
    const scene = new three.Scene()
    const node = propGroup('lamp')
    const model = new three.Group()
    model.position.y = 2
    model.animations = [new three.AnimationClip('Walk', 2, [new three.VectorKeyframeTrack('.position', [0, 2], [0, 2, 0, 0, 6, 0])])]
    scene.add(node)
    const { layer, view } = layerFixture(undefined, state({ propClips: { lamp: 'Walk' }, propMotions: { lamp: 'spin' } }), scene)
    node.add(model)
    layer.update(0.5, 0.5)
    expect(model.position.y).toBeCloseTo(3)
    expect(node.rotation.y).not.toBe(0.6)
    layer.sync(view, state({ propClips: { lamp: 'Missing' } }))
    expect(model.position.y).toBe(2)
    expect(node.rotation.y).toBe(0.6)
    layer.dispose()
  })
})


function animatedGlb() {
  const samples = [
    [0, 0, 0, 1, 0, 0, 0, 1, 0],
    [0, 2],
    [0, 0, 0, 2, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0],
  ]
  let byteLength = 0
  const bufferViews = samples.map(sample => {
    const view = { buffer: 0, byteOffset: byteLength, byteLength: sample.length * 4 }
    byteLength += view.byteLength
    return view
  })
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'parent', children: [1] }, { mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength }], bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [2] },
      { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 3, componentType: 5126, count: 6, type: 'VEC3' },
    ],
    animations: [
      { name: 'Walk', samplers: [{ input: 1, output: 2, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }] },
      { name: 'Hover', samplers: [{ input: 1, output: 3, interpolation: 'CUBICSPLINE' }], channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }] },
    ],
  }
  const manifest = JSON.stringify(json)
  const jsonBytes = new TextEncoder().encode(manifest.padEnd(Math.ceil(manifest.length / 4) * 4, ' '))
  const bytes = new ArrayBuffer(28 + jsonBytes.length + byteLength)
  const header = new DataView(bytes)
  header.setUint32(0, 0x46546c67, true)
  header.setUint32(4, 2, true)
  header.setUint32(8, bytes.byteLength, true)
  header.setUint32(12, jsonBytes.length, true)
  header.setUint32(16, 0x4e4f534a, true)
  new Uint8Array(bytes, 20, jsonBytes.length).set(jsonBytes)
  header.setUint32(20 + jsonBytes.length, byteLength, true)
  header.setUint32(24 + jsonBytes.length, 0x004e4942, true)
  let cursor = 28 + jsonBytes.length
  for (const sample of samples) for (const value of sample) {
    header.setFloat32(cursor, value, true)
    cursor += 4
  }
  return bytes
}

it('plays embedded GLB clips on the prop adapter model, including clips with cubic tangents', async () => {
  const [{ GLTFLoader }, { buildPropNode, ResourceTracker }, { createFantasyMedievalPack }] = await Promise.all([
    vi.importActual<typeof import('three/addons/loaders/GLTFLoader.js')>('three/addons/loaders/GLTFLoader.js'),
    vi.importActual<typeof import('@sceneweave/render-three')>('@sceneweave/render-three'),
    vi.importActual<typeof import('@sceneweave/pack-fantasy-medieval')>('@sceneweave/pack-fantasy-medieval'),
  ])
  const bytes = animatedGlb()
  const loader = new GLTFLoader()
  const loaded = await loader.parseAsync(bytes, '')
  expect(loaded.animations.map(clip => clip.name)).toEqual(['Walk', 'Hover'])
  expect(loaded.scene.animations).toHaveLength(0)
  let completeLoad!: (model: typeof loaded) => void
  vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockReturnValue(new Promise(resolve => { completeLoad = resolve }))
  const actor = prop('actor', { modelAssetId: 'animated' })
  const document = world()
  document.props = [actor]
  document.assets = {
    animated: { id: 'animated', mimeType: 'model/gltf-binary', dataUrl: `data:model/gltf-binary;base64,${Buffer.from(bytes).toString('base64')}` },
  }
  const view: WorldViewV2 = filterWorldForAudience(document, 'gm')
  const scene = new three.Scene()
  const pack = createFantasyMedievalPack()
  const tracker = new ResourceTracker()
  const mounted = buildPropNode(actor, view, pack, tracker, 'balanced')
  scene.add(mounted)
  const { layer } = layerFixture(view, state({ propClips: { actor: 'Walk' }, propMotions: { actor: 'spin' } }), scene)
  try {
    expect(mounted.getObjectByName('glb-loading-placeholder')).toBeDefined()
    const mesh = loaded.scene.getObjectByName('parent')?.children[0]
    expect(mesh).toBeInstanceOf(three.Mesh)
    const base = mesh!.position.clone()
    completeLoad(loaded)
    await vi.waitFor(() => {
      layer.update(0.5, 0.5)
      expect(mesh!.position.x).toBeGreaterThan(base.x)
    })
    expect(mounted.getObjectByName('glb-loading-placeholder')).toBeUndefined()
    expect(mounted.rotation.y).not.toBe(0)
    layer.sync(view, state({ propClips: { actor: 'Hover' } }))
    expect(mesh!.position.equals(base)).toBe(true)
    layer.update(0.5, 1)
    expect(mesh!.position.y).toBeCloseTo(0.3125)
    layer.dispose()
    expect(mesh!.position.equals(base)).toBe(true)
    expect(mounted.rotation.y).toBe(-0)
  } finally {
    layer.dispose()
    tracker.disposeAll()
    pack.disposeTextures()
  }
})
