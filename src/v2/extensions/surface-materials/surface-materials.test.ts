import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, ExtensionRegistry, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import {
  GRASS_STYLE_RECIPES, GRASS_STYLES, ROAD_STYLE_RECIPES, ROAD_STYLES, SURFACE_SLOTS,
  surfaceMaterialsCore, surfaceMaterialsPlugin, surfaceMaterialsSchema,
} from '@sceneweave/ext-surface-materials'

const mount3d = await surfaceMaterialsPlugin.load3d()
type LayerContext = Parameters<typeof mount3d>[0]

const firstUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQ8ij6DwADSAHc4n7BagAAAABJRU5ErkJggg=='
const secondUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPYtKzpPwAGwgLaJitgXgAAAABJRU5ErkJggg=='
const gmView = filterWorldForAudience(createBlankWorld(), 'gm')

class TestColor {
  constructor(public value = 0xffffff) {}
  getHex() { return Math.round(this.value) }
  setHex(value: number) { this.value = value; return this }
  set(color: string) { return this.setHex(Number.parseInt(color.slice(1), 16)) }
  equals(color: TestColor) { return this.value === color.value }
  copy(color: TestColor) { return this.setHex(color.value) }
  clone() { return new TestColor(this.value) }
}

class TestTexture {
  wrapS = 0
  wrapT = 0
  colorSpace = ''
  repeat = {
    x: 1, y: 1,
    set(x: number, y: number) { this.x = x; this.y = y },
  }
  dispose = vi.fn()
}

class TestMaterial {
  readonly isMeshStandardMaterial = true
  readonly color: TestColor
  needsUpdate = false
  dispose = vi.fn()

  constructor(hex = 0x37594b, public map: TestTexture | null = null, public roughness = 0.64) {
    this.color = new TestColor(hex)
  }

  clone() { return new TestMaterial(this.color.value, this.map, this.roughness) }
}

function mesh(name: string, material: TestMaterial | (TestMaterial | object)[] = new TestMaterial(), naturalSurface = false) {
  return { name, isMesh: true, material, geometry: {}, userData: { naturalSurface } }
}

function layerFixture(meshes: ReturnType<typeof mesh>[]) {
  const loads: { url: string; texture: TestTexture; resolve(): void; reject(): void }[] = []
  class TextureLoader {
    load(url: string, onLoad: (texture: TestTexture) => void, _onProgress: undefined, onError: () => void) {
      const texture = new TestTexture()
      loads.push({ url, texture, resolve: () => onLoad(texture), reject: onError })
      return texture
    }
  }
  const scene = { traverse(visit: (node: ReturnType<typeof mesh>) => void) { meshes.forEach(visit) } }
  const three = { Color: TestColor, TextureLoader, RepeatWrapping: 1000, SRGBColorSpace: 'srgb' }
  return { loads, context: { scene, three } as unknown as Pick<LayerContext, 'scene' | 'three'> }
}

const colorHex = (color: string | undefined) => Number.parseInt(color!.slice(1), 16)

function originalValues(material: TestMaterial) {
  return { color: material.color.value, map: material.map, roughness: material.roughness }
}

describe('surface materials model', () => {
  it('defaults to the theme and defines a localized tint and roughness for every named preset', () => {
    expect(surfaceMaterialsSchema.parse({})).toEqual({ roadStyle: 'auto', grassStyle: 'auto', slots: {} })
    expect(ROAD_STYLES).toEqual(['auto', 'cobble', 'dirt', 'marble', 'dungeon', 'sandstone', 'planks'])
    expect(GRASS_STYLES).toEqual(['auto', 'meadow', 'wheat', 'snow', 'desert', 'volcanic', 'swamp'])
    expect(SURFACE_SLOTS).toEqual(['ground', 'road', 'wall', 'wood', 'roof'])
    expect(ROAD_STYLES.map(style => ROAD_STYLE_RECIPES[style].label)).toEqual([
      '默认', '石板路', '泥土小径', '大理石', '地牢石砖', '荒漠砂岩', '木板栈道',
    ])
    expect(GRASS_STYLES.map(style => GRASS_STYLE_RECIPES[style].label)).toEqual([
      '默认', '翠绿草甸', '金黄麦浪', '凛冬积雪', '灼热黄沙', '焦土火山', '迷雾沼泽',
    ])
    for (const recipes of [ROAD_STYLE_RECIPES, GRASS_STYLE_RECIPES]) {
      expect(recipes.auto).toEqual({ label: '默认' })
      const styled = Object.entries(recipes).filter(([style]) => style !== 'auto').map(([, recipe]) => recipe)
      expect(new Set(styled.map(recipe => recipe.tint)).size).toBe(6)
      for (const recipe of styled) {
        expect(recipe.tint).toMatch(/^#[0-9a-f]{6}$/i)
        expect(recipe.roughness).toBeGreaterThanOrEqual(0)
        expect(recipe.roughness).toBeLessThanOrEqual(1)
      }
    }
    expect(ROAD_STYLE_RECIPES.marble.roughness).toBeLessThan(ROAD_STYLE_RECIPES.dirt.roughness!)
  })

  it('accepts partial slots, canonicalizes short colors, and keeps inclusive numeric bounds', () => {
    const slots = {
      ground: { color: '#aBc', repeat: 0.25, roughness: 0 },
      road: { textureDataUrl: firstUrl, repeat: 20, roughness: 1 },
      wood: {},
    }
    expect(surfaceMaterialsSchema.parse({ roadStyle: 'planks', grassStyle: 'swamp', slots })).toEqual({
      roadStyle: 'planks', grassStyle: 'swamp', slots: { ...slots, ground: { ...slots.ground, color: '#aaBBcc' } },
    })
  })

  it.each([
    { roadStyle: 'meadow' }, { grassStyle: 'cobble' }, { slots: null }, { slots: { water: {} } },
    { slots: { roof: null } }, { slots: { roof: { color: 'red' } } }, { slots: { roof: { color: '#abcd' } } },
    { slots: { road: { repeat: 0.24 } } }, { slots: { road: { repeat: 20.01 } } }, { slots: { road: { repeat: '2' } } },
    { slots: { wall: { roughness: -0.01 } } }, { slots: { wall: { roughness: 1.01 } } }, { slots: { wall: { roughness: NaN } } },
    ...['https://example.invalid/texture.png', 'blob:example', 'data:image/svg+xml;base64,AAAA', 'data:image/gif;base64,AAAA',
      'data:image/png;base64,', 'data:image/png;base64,A=BC', 'data:image/png;base64,ABC', 'data:image/png;base64,AB?D']
      .map(textureDataUrl => ({ slots: { ground: { textureDataUrl } } })),
  ])('rejects invalid wire data %#', raw => {
    expect(surfaceMaterialsSchema.safeParse(raw).success).toBe(false)
  })

  it('publishes validated surface data through the registry and strips unrelated and unknown fields', () => {
    const extensions = new ExtensionRegistry()
    extensions.register(surfaceMaterialsCore)
    expect(surfaceMaterialsCore).toMatchObject({ id: 'surface-materials', version: 1 })
    const raw = {
      grassStyle: 'snow',
      slots: { ground: { textureDataUrl: firstUrl, color: '#abc', repeat: 2.5, gmNote: 'private' } },
      privateNote: 'GM comments',
    }
    const doc = { ...createBlankWorld(), extensions: { [surfaceMaterialsCore.id]: raw, notes: { private: true } } }
    expect(filterWorldForAudience(doc, 'gm', extensions).extensions?.[surfaceMaterialsCore.id]).toEqual(raw)
    expect(filterWorldForAudience(doc, 'player', extensions).extensions).toEqual({
      [surfaceMaterialsCore.id]: {
        roadStyle: 'auto', grassStyle: 'snow', slots: { ground: { textureDataUrl: firstUrl, color: '#aabbcc', repeat: 2.5 } },
      },
    })
    const invalid = { ...doc, extensions: { [surfaceMaterialsCore.id]: { slots: { road: { textureDataUrl: 'https://example.invalid/' } } } } }
    expect(filterWorldForAudience(invalid, 'player', extensions).extensions).toBeUndefined()
    expect(filterWorldForAudience(doc, 'player', new ExtensionRegistry()).extensions).toBeUndefined()
  })

  it('keeps surface edits and reset atomic, undoable, and independent of scene geometry', () => {
    const registry = new ExtensionRegistry()
    registry.register(surfaceMaterialsCore)
    const store = new WorldStore(createBlankWorld(), registry)
    const original = store.getSnapshot()
    expect(store.setExtensionData(surfaceMaterialsCore.id, { roadStyle: 'marble', slots: { road: { textureDataUrl: firstUrl } } })).toBe(true)
    const edited = store.getSnapshot()
    expect(edited.paths).toBe(original.paths)
    expect(edited.terrainAreas).toBe(original.terrainAreas)
    expect(store.setExtensionData(surfaceMaterialsCore.id, undefined)).toBe(true)
    expect(store.getSnapshot().extensions).toBeUndefined()
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(edited)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().extensions).toBeUndefined()
  })
})

describe('surface materials plugin', () => {
  it('registers the Atmosphere panel and disables the whole control group in player view', async () => {
    const slots = await surfaceMaterialsPlugin.loadSlots()
    expect(surfaceMaterialsPlugin.defaultEnabled).toBe(true)
    expect(Object.keys(slots)).toEqual(['atmosphere'])
    const props = { view: gmView, state: surfaceMaterialsSchema.parse({ grassStyle: 'meadow' }), setState: vi.fn(), patchState: vi.fn() }
    const render = (audience: 'gm' | 'player') => renderToStaticMarkup(createElement(slots.atmosphere, {
      ...props, view: { ...props.view, audience },
    }))
    const gm = render('gm')
    expect(gm).toContain('class="sw-panel-section"')
    expect(gm).toContain('地表换肤与材质槽位')
    expect(gm).toContain('草坡地表预设')
    expect(gm).toContain('道路路面预设')
    expect(gm).toContain('全部还原材质')
    expect(gm.match(/type="color"/g)).toHaveLength(5)
    expect(gm.match(/<select/g)).toHaveLength(2)
    expect(gm).toContain('<option value="meadow" selected="">翠绿草甸</option>')
    expect(gm).not.toMatch(/<fieldset[^>]*disabled/)
    expect(render('player')).toMatch(/<fieldset[^>]*disabled/)
  })
})

describe('surface materials 3D layer', () => {
  it('waits for all embedded textures and reports failed decoding to static exporters', async () => {
    const material = new TestMaterial()
    const { context, loads } = layerFixture([mesh('wall-solid', material)])
    const layer = mount3d({ ...context, state: surfaceMaterialsSchema.parse({
      slots: { wall: { textureDataUrl: firstUrl } },
    }) })
    try {
      const done = vi.fn()
      const ready = layer.whenReady().then(done)
      await Promise.resolve()
      expect(done).not.toHaveBeenCalled()
      loads[0].resolve()
      await ready
      expect(material.map).toBe(loads[0].texture)
      layer.sync(gmView, surfaceMaterialsSchema.parse({ slots: { wall: { textureDataUrl: secondUrl } } }))
      const failed = layer.whenReady()
      loads[1].reject()
      await expect(failed).rejects.toThrow('材质贴图加载失败')
      expect(material.map).toBeNull()
    } finally { layer.dispose() }
  })

  it('preserves natural ground while keeping the road and ordinary terrain overrides', () => {
    const natural = new TestMaterial(), plain = new TestMaterial(), road = new TestMaterial()
    const { context } = layerFixture([mesh('terrain-ground', natural, true), mesh('terrain-ground', plain), mesh('road-ribbon', road)])
    const layer = mount3d({ ...context, state: surfaceMaterialsSchema.parse({ grassStyle: 'desert', roadStyle: 'cobble' }) })
    try {
      expect(natural.color.getHex()).toBe(0x37594b)
      expect(plain.color.getHex()).toBe(colorHex(GRASS_STYLE_RECIPES.desert.tint))
      expect(road.color.getHex()).toBe(colorHex(ROAD_STYLE_RECIPES.cobble.tint))
    } finally {
      layer.dispose()
    }
  })

  it('updates all semantic faces in place with presets and custom overrides, then restores their exact originals', () => {
    const slots = {
      ground: ['terrain-ground', 'sloped-ground-skirt', 'distant-landscape'],
      road: ['road-ribbon', 'path-handrail', 'stair-tread', 'ramp-wedge'],
      wall: ['wall-solid'],
      wood: ['room-floor', 'bridge-deck-plank'],
      roof: ['roof-underside', 'flat-roof-deck', 'flat-roof-slab-edge', 'pitched-roof-deck', 'parapet-wall'],
    }
    const baseMap = new TestTexture()
    const surfaces = SURFACE_SLOTS.flatMap(slot => slots[slot].map(name => {
      const material = new TestMaterial(0x484341 + 0.25, baseMap)
      const node = mesh(name, material)
      return { slot, material, node, geometry: node.geometry, before: originalValues(material) }
    }))
    const untouched = new TestMaterial(0x333333, baseMap)
    const other = mesh('river-water', untouched)
    const { context, loads } = layerFixture([...surfaces.map(({ node }) => node), other])
    const state = surfaceMaterialsSchema.parse({ grassStyle: 'wheat', roadStyle: 'marble', slots: {
      ground: { roughness: 0 }, road: { color: '#123456' }, wall: { color: '#405060' },
      wood: { roughness: 0.33 }, roof: { color: '#665522', roughness: 0.65 },
    } })
    const layer = mount3d({ ...context, state })
    const expected = {
      ground: { color: colorHex(GRASS_STYLE_RECIPES.wheat.tint), roughness: 0 },
      road: { color: 0x123456, roughness: ROAD_STYLE_RECIPES.marble.roughness },
      wall: { color: 0x405060, roughness: 0.64 },
      wood: { color: 0x484341 + 0.25, roughness: 0.33 },
      roof: { color: 0x665522, roughness: 0.65 },
    }
    for (const surface of surfaces) {
      expect(surface.node.material).toBe(surface.material)
      expect(surface.node.geometry).toBe(surface.geometry)
      expect(originalValues(surface.material)).toEqual({ ...expected[surface.slot], map: baseMap })
    }
    expect(untouched.color.value).toBe(0x333333)
    expect(loads).toHaveLength(0)

    layer.sync(gmView, surfaceMaterialsSchema.parse({}))
    layer.dispose()
    for (const surface of surfaces) {
      expect(originalValues(surface.material)).toEqual(surface.before)
      expect(surface.material.dispose).not.toHaveBeenCalled()
    }
    expect(baseMap.dispose).not.toHaveBeenCalled()
  })

  it('reuses a loaded texture for repeat edits and restores and disposes each custom map independently', () => {
    const baseMap = new TestTexture()
    const ground = new TestMaterial(0x41552b, baseMap, 0.9)
    const road = new TestMaterial(0x856442, null, 0.73)
    const groundOriginal = originalValues(ground)
    const roadOriginal = originalValues(road)
    const { context, loads } = layerFixture([mesh('terrain-ground', ground), mesh('sloped-ground-skirt', ground), mesh('road-ribbon', road)])
    const initial = { slots: {
      ground: { textureDataUrl: firstUrl, color: '#ffffff', repeat: 2.5, roughness: 0.75 },
      road: { textureDataUrl: firstUrl, color: '#ababab', roughness: 0.5 },
    } }
    const layer = mount3d({ ...context, state: surfaceMaterialsSchema.parse(initial) })
    expect(loads.map(load => load.url)).toEqual([firstUrl, firstUrl])
    expect(ground.map).toBe(baseMap)
    expect(road.map).toBeNull()
    for (const load of loads) load.resolve()
    const [groundTexture, roadTexture] = loads.map(load => load.texture)
    expect(ground.map).toBe(groundTexture)
    expect(road.map).toBe(roadTexture)
    expect(road.needsUpdate).toBe(true)
    expect(groundTexture).toMatchObject({ wrapS: 1000, wrapT: 1000, colorSpace: 'srgb', repeat: { x: 2.5, y: 2.5 } })
    expect(roadTexture.repeat).toMatchObject({ x: 1, y: 1 })
    expect(baseMap.repeat).toMatchObject({ x: 1, y: 1 })

    layer.sync(gmView, surfaceMaterialsSchema.parse({ slots: {
      ...initial.slots, ground: { ...initial.slots.ground, repeat: 0.25 },
    } }))
    expect(loads).toHaveLength(2)
    expect(ground.map).toBe(groundTexture)
    expect(groundTexture.repeat).toMatchObject({ x: 0.25, y: 0.25 })

    groundTexture.dispose.mockImplementation(() => expect(originalValues(ground)).toEqual(groundOriginal))
    layer.sync(gmView, surfaceMaterialsSchema.parse({ slots: { road: initial.slots.road } }))
    expect(groundTexture.dispose).toHaveBeenCalledOnce()
    expect(road.map).toBe(roadTexture)
    expect(roadTexture.dispose).not.toHaveBeenCalled()

    layer.dispose()
    layer.dispose()
    layer.sync(gmView, surfaceMaterialsSchema.parse(initial))
    expect(originalValues(road)).toEqual(roadOriginal)
    expect(roadTexture.dispose).toHaveBeenCalledOnce()
    expect(groundTexture.dispose).toHaveBeenCalledOnce()
    expect(baseMap.dispose).not.toHaveBeenCalled()
    expect(loads).toHaveLength(2)
  })

  it('restores a preset when only the custom slot is cleared', () => {
    const material = new TestMaterial()
    const baseline = originalValues(material)
    const { context, loads } = layerFixture([mesh('road-ribbon', material)])
    const layer = mount3d({ ...context, state: surfaceMaterialsSchema.parse({
      roadStyle: 'dirt', slots: { road: { textureDataUrl: firstUrl, color: '#ffffff', roughness: 0 } },
    }) })
    loads[0].resolve()
    layer.sync(gmView, surfaceMaterialsSchema.parse({ roadStyle: 'dirt' }))
    expect(originalValues(material)).toEqual({ color: colorHex(ROAD_STYLE_RECIPES.dirt.tint), map: baseline.map, roughness: ROAD_STYLE_RECIPES.dirt.roughness })
    expect(loads[0].texture.dispose).toHaveBeenCalledOnce()
    layer.dispose()
    expect(originalValues(material)).toEqual(baseline)
  })

  it('ignores superseded and late callbacks and retains the theme map for failed loads', () => {
    const base = new TestTexture()
    const material = new TestMaterial(0x123456, base)
    const { context, loads } = layerFixture([mesh('wall-solid', material)])
    const texturedWall = (textureDataUrl: string) => surfaceMaterialsSchema.parse({ slots: { wall: { textureDataUrl } } })
    const layer = mount3d({ ...context, state: texturedWall(firstUrl) })
    layer.sync(gmView, texturedWall(secondUrl))
    expect(loads[0].texture.dispose).toHaveBeenCalledOnce()
    loads[0].resolve()
    expect(material.map).toBe(base)
    loads[1].reject()
    expect(material.map).toBe(base)
    expect(loads[1].texture.dispose).toHaveBeenCalledOnce()
    layer.sync(gmView, texturedWall(secondUrl))
    expect(loads).toHaveLength(2)

    layer.sync(gmView, texturedWall(firstUrl))
    loads[2].resolve()
    expect(material.map).toBe(loads[2].texture)
    layer.sync(gmView, texturedWall(secondUrl))
    expect(loads[2].texture.dispose).toHaveBeenCalledOnce()
    expect(material.map).toBe(base)
    layer.dispose()
    loads[3].resolve()
    loads[3].reject()
    expect(loads[3].texture.dispose).toHaveBeenCalledOnce()
    expect(material.map).toBe(base)
    expect(base.dispose).not.toHaveBeenCalled()
  })

  it('isolates incompatible shared materials and restores original mesh material arrays', () => {
    const shared = new TestMaterial()
    const plain = new TestMaterial()
    const nonPbr = { isMeshStandardMaterial: false }
    const baseline = originalValues(shared)
    const materials = [shared, plain, nonPbr]
    const wall = mesh('wall-solid', materials)
    const roof = mesh('roof-underside', shared)
    const trim = mesh('window-trim', shared)
    const { context } = layerFixture([wall, roof, trim])
    const state = surfaceMaterialsSchema.parse({ slots: { wall: { color: '#ff0000' }, roof: { color: '#00ff00' } } })
    const layer = mount3d({ ...context, state })
    const wallArray = wall.material as TestMaterial[]
    const wallVariant = wallArray[0]
    const roofVariant = roof.material as TestMaterial
    expect(wallVariant).not.toBe(shared)
    expect(roofVariant).not.toBe(shared)
    expect(wallArray[1]).toBe(plain)
    expect(wallArray[2]).toBe(nonPbr)
    expect(wallVariant.color.value).toBe(0xff0000)
    expect(roofVariant.color.value).toBe(0x00ff00)
    expect(trim.material).toBe(shared)
    expect(originalValues(shared)).toEqual(baseline)

    layer.sync(gmView, state)
    expect(wall.material).toBe(wallArray)
    expect(roof.material).toBe(roofVariant)
    layer.sync(gmView, surfaceMaterialsSchema.parse({ slots: { roof: { color: '#00ff00' } } }))
    expect(wall.material).toBe(materials)
    expect(wallVariant.dispose).toHaveBeenCalledOnce()
    expect(roofVariant.dispose).not.toHaveBeenCalled()
    layer.dispose()
    expect(roof.material).toBe(shared)
    expect(roofVariant.dispose).toHaveBeenCalledOnce()
    expect(shared.dispose).not.toHaveBeenCalled()
  })

  it('restores detached scene materials and applies the same texture to rebuilt meshes without reloading', () => {
    const before = new TestMaterial(0x246810, new TestTexture())
    const after = new TestMaterial(0x123456, new TestTexture())
    const beforeOriginal = originalValues(before)
    const afterOriginal = originalValues(after)
    const meshes = [mesh('terrain-ground', before)]
    const { context, loads } = layerFixture(meshes)
    const state = surfaceMaterialsSchema.parse({ grassStyle: 'meadow', slots: { ground: { textureDataUrl: firstUrl } } })
    const layer = mount3d({ ...context, state })
    loads[0].resolve()
    expect(before.map).toBe(loads[0].texture)
    meshes.splice(0, 1, mesh('terrain-ground', after))
    layer.sync(gmView, state)
    expect(originalValues(before)).toEqual(beforeOriginal)
    expect(after.map).toBe(loads[0].texture)
    expect(loads).toHaveLength(1)
    layer.dispose()
    expect(originalValues(after)).toEqual(afterOriginal)
    expect(loads[0].texture.dispose).toHaveBeenCalledOnce()
  })
})
