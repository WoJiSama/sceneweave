import { Children, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, ExtensionRegistry, filterWorldForAudience, WorldStore, type WorldViewV2 } from '@sceneweave/core'
import { compileColliders, createTerrainProvider } from '@sceneweave/terrain'
import {
  DEFAULT_WORLDKIT_GAMEPLAY_STATE, DEFAULT_WORLDKIT_PHYSICS, parseWorldKitGameplayState, worldKitGameplayCore,
  worldKitGameplayPlugin, worldKitGameplaySchema, type WorldKitGameplayState, type WorldKitPortal, type WorldKitTrigger,
} from './index.js'
import { drawWorldKitGameplay2D, mountWorldKitGameplay3D } from './overlay.js'

vi.mock('three', () => { throw new Error('The extension must use the Three.js runtime provided by its layer context') })

const { extensions: WorldKitGameplayPanel } = await worldKitGameplayPlugin.loadSlots()

const portal: WorldKitPortal = {
  id: 'gate', label: 'Open gate', xMm: 2800, yMm: 3600, radiusMm: 1500, targetZoneId: 'public-zone',
}
const trigger: WorldKitTrigger = {
  id: 'rune', label: 'Listening rune', xMm: 3400, yMm: 2800, radiusMm: 2000, message: 'Public clue\nSecond line', once: true,
}
const hiddenPortal = { ...portal, id: 'hidden-gate', label: 'Hidden gate', targetZoneId: 'private-zone', secret: true }
const revealedPortal = { ...portal, id: 'revealed-gate', label: 'Revealed gate', secret: true, revealed: true }
const hiddenTrigger = { ...trigger, id: 'hidden-rune', label: 'Hidden rune', message: 'Private clue', gmOnly: true }
const state: WorldKitGameplayState = {
  portals: [portal, hiddenPortal, revealedPortal],
  triggers: [trigger, hiddenTrigger],
  physics: { ...DEFAULT_WORLDKIT_PHYSICS, gravity: -22 },
  showColliderDebug: true,
}

function registeredExtension() {
  const registry = new ExtensionRegistry()
  registry.register(worldKitGameplayCore)
  return registry
}

function raisedRoomView(): WorldViewV2 {
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
  const floor = doc.floors[0]
  floor.boundsMm = { x: -1000, y: 1000, width: 12000, height: 10000 }
  doc.rooms = [{
    id: 'room', floorId: floor.id, name: 'Raised room', purpose: '', elevationMm: 2400, floorMaterial: 'wood-floor', visibility: 'public',
    polygonMm: [{ x: 1000, y: 2000 }, { x: 5000, y: 2000 }, { x: 5000, y: 6000 }, { x: 1000, y: 6000 }],
  }]
  const wall: WorldViewV2['walls'][number] = {
    id: 'wall', floorId: floor.id, startMm: { x: -800, y: 1200 }, endMm: { x: 3400, y: 1200 }, thicknessMm: 180,
    heightMm: 2600, elevationMm: 1200, style: 'plaster-timber', roomIds: [], blocksSight: true, blocksMovement: true, openings: [],
  }
  doc.walls = [wall, { ...wall, id: 'room-wall', startMm: { x: 5000, y: 2000 }, endMm: { x: 5000, y: 6000 } }]
  return filterWorldForAudience(doc, 'gm')
}

describe('WorldKit gameplay model and audience projection', () => {
  it('uses the WorldKit-Core v2.5 defaults and reads partial settings from existing projects', () => {
    expect(worldKitGameplayCore).toMatchObject({ id: 'worldkit-gameplay', version: 1 })
    expect(DEFAULT_WORLDKIT_PHYSICS).toEqual({
      enabled: true, gravity: 22, jumpHeight: 1.35, jumpSpeed: 7.7, maxFallSpeed: 28,
      moveSpeed: 5.5, airControl: 0.45, stepHeight: 0.45, ceilingHeight: 12,
    })
    expect(worldKitGameplaySchema.parse({})).toEqual(DEFAULT_WORLDKIT_GAMEPLAY_STATE)
    const defaults = parseWorldKitGameplayState(undefined)
    expect(defaults).toEqual({ portals: [], triggers: [], physics: DEFAULT_WORLDKIT_PHYSICS, showColliderDebug: false })
    expect(defaults.portals).not.toBe(DEFAULT_WORLDKIT_GAMEPLAY_STATE.portals)
    expect(defaults.physics).not.toBe(DEFAULT_WORLDKIT_GAMEPLAY_STATE.physics)
    expect(parseWorldKitGameplayState({ portals: [portal], physics: { enabled: false, gravity: -12 } })).toEqual({
      ...defaults, portals: [portal], physics: { ...DEFAULT_WORLDKIT_PHYSICS, enabled: false, gravity: -12 },
    })
    expect(parseWorldKitGameplayState(state)).toEqual(state)
  })

  it.each([
    null,
    { portals: { ...portal } },
    { portals: [{ ...portal, xMm: 0.1 }] },
    { portals: [{ ...portal, targetZoneId: undefined }] },
    { triggers: [{ ...trigger, radiusMm: 0 }] },
    { triggers: [{ ...trigger, message: 10 }] },
    { physics: { gravity: Infinity } },
    { showColliderDebug: 'true' },
  ].map(wire => ({ wire })))('rejects malformed extension state $wire', ({ wire }) => {
    expect(() => parseWorldKitGameplayState(wire)).toThrow()
  })

  it('publishes only visible markers, clears collider debug, and keeps the complete physics object', () => {
    const id = worldKitGameplayCore.id
    const unrevealed = { ...hiddenPortal, id: 'unrevealed', revealed: false }
    const publicTrigger = { ...trigger, gmOnly: false }
    const gmState = { ...state, portals: [...state.portals, unrevealed], triggers: [publicTrigger, hiddenTrigger] }
    const doc = { ...createBlankWorld(), extensions: { [id]: gmState } }
    const before = structuredClone(gmState)
    const registry = registeredExtension()
    expect(filterWorldForAudience(doc, 'gm', registry).extensions?.[id]).toEqual(before)
    const player = filterWorldForAudience(doc, 'player', registry).extensions?.[id]
    expect(player).toEqual({ portals: [portal, revealedPortal], triggers: [publicTrigger], physics: state.physics, showColliderDebug: false })
    expect(JSON.stringify(player)).not.toMatch(/private-zone|Private clue|hidden-gate|hidden-rune|unrevealed/)
    expect(doc.extensions[id]).toEqual(before)
  })
})

describe('WorldKit gameplay Canvas overlay', () => {
  it('draws visible rings in screen pixels and preserves canvas drawing state', () => {
    const canvas = {
      save: vi.fn(), restore: vi.fn(), setLineDash: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), stroke: vi.fn(),
      fillText: vi.fn(), strokeText: vi.fn(),
    }
    const ctx = {
      canvas: canvas as unknown as CanvasRenderingContext2D,
      view: filterWorldForAudience(createBlankWorld(), 'player'),
      toScreen: ({ x, y }: { x: number; y: number }) => ({ x: x / 20 + 10, y: y / 20 + 15 }),
      zoomPxPerM: 50,
    }
    drawWorldKitGameplay2D({ ...ctx, state: undefined })
    expect(canvas.save).not.toHaveBeenCalled()
    drawWorldKitGameplay2D({ ...ctx, state })
    expect(canvas.arc).toHaveBeenCalledTimes(5)
    expect(canvas.arc).toHaveBeenCalledWith(150, 195, 75, 0, 2 * Math.PI)
    expect(canvas.arc).toHaveBeenCalledWith(180, 155, 100, 0, 2 * Math.PI)
    expect(canvas.fillText.mock.calls.map(([label]) => label)).toEqual([trigger.label, portal.label, revealedPortal.label])
    expect(canvas.save).toHaveBeenCalledOnce()
    expect(canvas.restore).toHaveBeenCalledOnce()
  })
})

function layerHarness() {
  const geometries: Geometry[] = []
  const materials: Material[] = []
  class Node {
    name = ''
    parent: Node | undefined
    children: Node[] = []
    position = { set: vi.fn() }
    rotation = { x: 0 }
    scale = { setScalar: vi.fn() }
    add(...nodes: Node[]) {
      for (const node of nodes) {
        node.removeFromParent()
        node.parent = this
        this.children.push(node)
      }
    }
    clear() { for (const child of [...this.children]) child.removeFromParent() }
    removeFromParent() {
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this)
      this.parent = undefined
    }
  }
  class Attribute {
    readonly array: Float32Array
    constructor(vertices: number[], readonly itemSize: number) { this.array = Float32Array.from(vertices) }
  }
  class Geometry {
    position?: Attribute
    dispose = vi.fn()
    constructor() { geometries.push(this) }
    setAttribute(name: string, attribute: Attribute) { if (name === 'position') this.position = attribute }
  }
  class Material {
    opacity: number
    dispose = vi.fn()
    constructor(readonly options: { color: string; opacity?: number; depthTest?: boolean }) {
      this.opacity = options.opacity ?? 1
      materials.push(this)
    }
  }
  class Mesh extends Node {
    constructor(readonly geometry: Geometry, readonly material: Material) { super() }
  }
  class LineSegments extends Mesh {}
  const runtime = {
    Group: Node, BufferGeometry: Geometry, RingGeometry: Geometry, Float32BufferAttribute: Attribute,
    MeshBasicMaterial: Material, LineBasicMaterial: Material, Mesh, LineSegments, AdditiveBlending: 2, DoubleSide: 2,
  }
  const scene = new Node()
  type Context = Parameters<typeof mountWorldKitGameplay3D>[0]
  function mount(view: WorldViewV2 | null, state: WorldKitGameplayState | undefined) {
    return mountWorldKitGameplay3D({
      three: runtime as unknown as Context['three'], scene: scene as unknown as Context['scene'], view, state,
    })
  }
  return { scene, runtime, mount, resources: () => [...geometries, ...materials] }
}

describe('WorldKit gameplay Three.js layer', () => {
  it('grounds and pulses rings, syncs privacy changes, and disposes each shared resource once', () => {
    const view = raisedRoomView()
    const { scene, runtime, mount, resources } = layerHarness()
    const layer = mount(null, undefined)
    const group = scene.children[0]
    expect(group.name).toBe('ext-worldkit-gameplay')
    expect(group.children).toEqual([])
    expect(resources()).toEqual([])

    layer.sync(view, state)
    expect(group.children.map(node => node.name)).toEqual([
      'portal:gate', 'portal:hidden-gate', 'portal:revealed-gate', 'trigger:rune', 'trigger:hidden-rune', 'collider:solid', 'collider:platform',
    ])
    const gate = group.children[0]
    const terrain = createTerrainProvider(view)
    expect(gate.position.set).toHaveBeenCalledWith(2.8, terrain.getHeightAt(2.8, 3.6) + 0.04, 3.6)
    expect(terrain.getHeightAt(2.8, 3.6)).toBe(2.4)
    expect(gate.rotation.x).toBe(-Math.PI / 2)
    expect(gate.scale.setScalar).toHaveBeenCalledWith(1.5)
    const ring = gate.children.find(node => node instanceof runtime.Mesh && node.material.options.color === '#62edff')
    if (!(ring instanceof runtime.Mesh)) throw new Error('Missing portal ring')
    const defaultOpacity = ring.material.opacity
    layer.update(1 / 60, Math.PI / 4)
    expect(ring.material.opacity).toBeGreaterThan(defaultOpacity)
    expect(gate.children.some(node => node instanceof runtime.LineSegments)).toBe(true)

    const gmResources = resources()
    layer.sync(view, state)
    expect(resources()).toHaveLength(gmResources.length)
    for (const resource of gmResources) expect(resource.dispose).not.toHaveBeenCalled()
    const playerView = { ...view, audience: 'player' } as const
    layer.sync(playerView, state)
    expect(group.children.map(node => node.name)).toEqual(['portal:gate', 'portal:revealed-gate', 'trigger:rune'])
    for (const resource of gmResources) expect(resource.dispose).toHaveBeenCalledOnce()
    layer.sync(playerView, undefined)
    expect(group.children).toEqual([])
    for (const resource of resources()) expect(resource.dispose).toHaveBeenCalledOnce()

    layer.sync(view, { ...state, showColliderDebug: false })
    expect(group.children.some(node => node.name.startsWith('collider:'))).toBe(false)
    const total = resources().length
    layer.dispose()
    layer.dispose()
    layer.sync(view, state)
    layer.update(1 / 60, 1)
    expect(scene.children).toEqual([])
    expect(group.children).toEqual([])
    expect(resources()).toHaveLength(total)
    for (const resource of resources()) expect(resource.dispose).toHaveBeenCalledOnce()
  })

  it('uses all twelve true AABB edges from compileColliders in each debug color', () => {
    const view = raisedRoomView()
    const { scene, runtime, mount } = layerHarness()
    const layer = mount(view, { ...DEFAULT_WORLDKIT_GAMEPLAY_STATE, showColliderDebug: true })
    const boxes = compileColliders(view)
    const group = scene.children[0]
    for (const [kind, color] of [['solid', '#ff5a5a'], ['platform', '#48d6ff']] as const) {
      const lines = group.children.find(node => node.name === `collider:${kind}`)
      if (!(lines instanceof runtime.LineSegments) || !lines.geometry.position) throw new Error(`Missing ${kind} wireframe`)
      expect(lines.material.options.color).toBe(color)
      expect(lines.geometry.position.itemSize).toBe(3)
      const positions = lines.geometry.position.array
      const ofKind = boxes.filter(box => box.kind === kind)
      expect(ofKind.length).toBeGreaterThan(0)
      expect(positions).toHaveLength(ofKind.length * 12 * 2 * 3)
      for (const [index, box] of ofKind.entries()) {
        const extents = [[box.minX, box.maxX], [box.minY, box.maxY], [box.minZ, box.maxZ]].map(pair => pair.map(Math.fround))
        const seen = new Set<string>()
        for (let offset = index * 72; offset < (index + 1) * 72; offset += 6) {
          const from = Array.from(positions.slice(offset, offset + 3))
          const to = Array.from(positions.slice(offset + 3, offset + 6))
          for (const [axis, ends] of extents.entries()) {
            expect(ends).toContain(from[axis])
            expect(ends).toContain(to[axis])
          }
          expect(from.filter((value, axis) => value !== to[axis])).toHaveLength(1)
          seen.add([from.join(','), to.join(',')].sort().join('|'))
        }
        expect(seen.size).toBe(12)
      }
    }
    layer.dispose()
  })

  it('releases partially allocated resources when a runtime allocation fails during mount', () => {
    const { scene, runtime, mount, resources } = layerHarness()
    runtime.LineBasicMaterial = class extends runtime.LineBasicMaterial {
      constructor(options: ConstructorParameters<typeof runtime.LineBasicMaterial>[0]) {
        // The collider is created after the portal and trigger resources.
        if (options.depthTest === false) throw new Error('allocation failed')
        super(options)
      }
    }
    expect(() => mount(raisedRoomView(), state)).toThrow('allocation failed')
    expect(scene.children).toEqual([])
    expect(resources().length).toBeGreaterThan(0)
    for (const resource of resources()) expect(resource.dispose).toHaveBeenCalledOnce()
  })
})

function clickButton(panel: ReactNode, label: string): void {
  function find(node: ReactNode): (() => void) | undefined {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(child)) continue
      if (child.type === 'button' && child.props.children === label) return child.props.onClick
      const action = find(child.props.children)
      if (action) return action
    }
  }
  const click = find(panel)
  if (!click) throw new Error(`Missing button ${label}`)
  click()
}

describe('WorldKit gameplay Studio slot', () => {
  it('adds markers at the floor center and applies presets as undoable WorldStore edits', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    doc.floors[0].boundsMm = { x: -1400, y: 3200, width: 12000, height: 10000 }
    const id = worldKitGameplayPlugin.id
    const registry = registeredExtension()
    const store = new WorldStore(doc, registry)
    const readState = () => parseWorldKitGameplayState(store.getSnapshot().extensions?.[id])
    const panel = () => WorldKitGameplayPanel({
      view: filterWorldForAudience(store.getSnapshot(), 'gm', registry), state: readState(),
      setState: data => store.setExtensionData(id, data),
      patchState: updater => store.patchExtensionData(id, updater),
    })
    clickButton(panel(), '添加传送门')
    clickButton(panel(), '添加触发器')
    expect(readState().portals).toMatchObject([{ xMm: 4600, yMm: 8200, radiusMm: 1500 }])
    expect(readState().triggers).toMatchObject([{ xMm: 4600, yMm: 8200, radiusMm: 2000 }])
    clickButton(panel(), '反重力')
    expect(readState().physics).toEqual({ ...DEFAULT_WORLDKIT_PHYSICS, gravity: -22 })
    clickButton(panel(), '标准重力')
    expect(readState().physics).toEqual(DEFAULT_WORLDKIT_PHYSICS)
    expect(store.undo()).toBe(true)
    expect(readState().physics.gravity).toBe(-22)
    expect(store.undo()).toBe(true)
    expect(readState().physics.gravity).toBe(22)
    const [addedPortal] = readState().portals
    clickButton(panel(), '删除传送门')
    expect(readState().portals).toEqual([])
    expect(store.undo()).toBe(true)
    expect(readState().portals).toEqual([addedPortal])
  })

  it('hides GM-only data and disables the player panel controls', () => {
    const patchState = vi.fn()
    const player = WorldKitGameplayPanel({
      view: filterWorldForAudience(createBlankWorld(), 'player'), state, setState: vi.fn(), patchState,
    })
    const markup = renderToStaticMarkup(player)
    expect(markup.match(/<fieldset[^>]*disabled=""/g)).toHaveLength(3)
    expect(markup).toContain(portal.label)
    expect(markup).toContain(trigger.message)
    expect(markup).not.toMatch(/Hidden gate|Hidden rune|private-zone|Private clue|显示 3D 碰撞盒线框/)
    clickButton(player, '添加传送门')
    expect(patchState).not.toHaveBeenCalled()
  })
})
