import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { coreExtensions, isSafeExtensionId, type CoreExtensionDescriptor, type PropV2, type WorldStore, type WorldViewV2 } from '@sceneweave/core'
import type { CanvasOverlayDrawContextV2, CanvasOverlayDrawerV2, SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'
import type { SceneweaveThreeEngine, ThreeLayerContextV2 } from '@sceneweave/render-three'

export type StudioExtensionSlot = 'atmosphere' | 'prop' | 'extensions' | 'viewport3d'

export interface StudioExtensionSlotContext<TState = unknown> {
  view: WorldViewV2
  selectedProp?: PropV2
  state: TState | undefined
  /** Commands write the extension's serializable wire representation. */
  setState(data: unknown): boolean
  patchState<TWire = TState>(updater: (current: TWire | undefined) => TWire | undefined): boolean
}

export interface StudioExtension3DContext<TState = unknown> extends ThreeLayerContextV2 {
  readonly state: TState | undefined
}

export interface StudioExtension3DHandle<TState = unknown> {
  sync(view: WorldViewV2, state: TState | undefined): void
  update?(dt: number, elapsed: number): void
  dispose(): void
}

export interface StudioExtensionPlugin<TState = unknown> {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly defaultEnabled?: boolean
  readonly core?: CoreExtensionDescriptor<TState>
  readonly slots?: Partial<Record<StudioExtensionSlot, (ctx: StudioExtensionSlotContext<TState>) => ReactNode>>
  draw2d?(ctx: {
    canvas: CanvasRenderingContext2D
    view: WorldViewV2
    state: TState | undefined
    toScreen: CanvasOverlayDrawContextV2['worldToScreen']
    zoomPxPerM: number
  }): void
  mount3d?(ctx: StudioExtension3DContext<TState>): StudioExtension3DHandle<TState>
}

// The installation list is heterogeneous. Each plugin owns the type of its own namespace.
export type InstalledStudioExtension = StudioExtensionPlugin<any>
type Plugins = readonly InstalledStudioExtension[]
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>
const storageKey = 'sceneweave-v2-enabled-extensions'

function browserStorage(): PreferenceStorage | undefined {
  try { return typeof window === 'undefined' ? undefined : window.localStorage } catch { return undefined }
}

function readPreferences(storage?: PreferenceStorage): Map<string, boolean> {
  const preferences = new Map<string, boolean>()
  try {
    const raw = storage?.getItem(storageKey)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [id, value] of Object.entries(parsed)) {
        if (isSafeExtensionId(id) && typeof value === 'boolean') preferences.set(id, value)
      }
    }
  } catch { /* Editing also works with unavailable storage or an older preference file. */ }
  return preferences
}

const parsedStates = new WeakMap<WorldViewV2, Map<CoreExtensionDescriptor, unknown>>()

function stateForView<TState>(plugin: StudioExtensionPlugin<TState>, view: WorldViewV2 | null): TState | undefined {
  const raw = view?.extensions?.[plugin.id]
  if (raw === undefined) return undefined
  // A player projection can deliberately omit fields required by the full document parser.
  if (view?.audience !== 'gm' || !plugin.core?.parse) return raw as TState
  let states = parsedStates.get(view)
  if (!states) { states = new Map(); parsedStates.set(view, states) }
  if (!states.has(plugin.core)) {
    // Panning and animation can draw the same filtered snapshot many times.
    let parsed: TState | undefined
    try { parsed = plugin.core.parse(structuredClone(raw)) } catch { /* A newly enabled plugin may encounter older data. */ }
    states.set(plugin.core, parsed)
  }
  return states.get(plugin.core) as TState | undefined
}

export class StudioExtensionHost {
  private preferences: Map<string, boolean>
  private snapshot: { plugins: Plugins; enabledPlugins: Plugins } = { plugins: [], enabledPlugins: [] }
  private readonly unregister = new Map<CoreExtensionDescriptor, () => void>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly registry = coreExtensions, private readonly storage = browserStorage()) {
    this.preferences = readPreferences(storage)
  }

  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  setPlugins(plugins: Plugins): void {
    if (plugins.length === this.snapshot.plugins.length && plugins.every((plugin, i) => plugin === this.snapshot.plugins[i])) return
    const ids = new Set<string>()
    for (const { id, core } of plugins) {
      if (!isSafeExtensionId(id) || ids.has(id) || (core && core.id !== id)) throw new Error(`无效或重复的扩展标识：${id}`)
      ids.add(id)
    }
    this.apply([...plugins], this.preferences)
  }

  setEnabled(id: string, value: boolean): boolean {
    const { plugins, enabledPlugins } = this.snapshot
    const plugin = plugins.find(item => item.id === id)
    if (!plugin || enabledPlugins.includes(plugin) === value) return false
    const preferences = new Map(this.preferences).set(id, value)
    this.apply(plugins, preferences)
    try { this.storage?.setItem(storageKey, JSON.stringify(Object.fromEntries(preferences))) } catch { /* Keep the session preference. */ }
    return true
  }

  private syncRegistry(plugins: Plugins): void {
    const descriptors = new Set(plugins.flatMap(plugin => plugin.core ? [plugin.core] : []))
    for (const [descriptor, remove] of this.unregister) {
      if (!descriptors.has(descriptor)) {
        remove()
        this.unregister.delete(descriptor)
      }
    }
    for (const descriptor of descriptors) {
      if (!this.unregister.has(descriptor)) this.unregister.set(descriptor, this.registry.register(descriptor))
    }
  }

  private apply(plugins: Plugins, preferences: Map<string, boolean>): void {
    const enabledPlugins = plugins.filter(plugin => preferences.get(plugin.id) ?? plugin.defaultEnabled ?? true)
    try { this.syncRegistry(enabledPlugins) } catch (error) {
      this.syncRegistry(this.snapshot.enabledPlugins)
      throw error
    }
    this.preferences = preferences
    this.snapshot = { plugins, enabledPlugins }
    for (const listener of [...this.listeners]) listener()
  }

  attachCanvas(editor: Pick<SceneweaveCanvas2DEditor, 'setOverlayDrawers'>): () => void {
    const sync = () => {
      const drawers: CanvasOverlayDrawerV2[] = []
      for (const plugin of this.snapshot.enabledPlugins) {
        const draw = plugin.draw2d?.bind(plugin)
        if (!draw) continue
        drawers.push(({ ctx, view, worldToScreen, zoomPxPerM }) => {
          draw({ canvas: ctx, view, state: stateForView(plugin, view), toScreen: worldToScreen, zoomPxPerM })
        })
      }
      editor.setOverlayDrawers(drawers)
    }
    sync()
    const unsubscribe = this.subscribe(sync)
    return () => { unsubscribe(); editor.setOverlayDrawers([]) }
  }

  attachThree(engine: Pick<SceneweaveThreeEngine, 'registerLayer'>): () => void {
    const layers = new Map<InstalledStudioExtension, () => void>()
    const sync = () => {
      const { enabledPlugins } = this.snapshot
      for (const [plugin, dispose] of layers) {
        if (!enabledPlugins.includes(plugin)) {
          layers.delete(plugin)
          dispose()
        }
      }
      for (const plugin of enabledPlugins) {
        if (!plugin.mount3d || layers.has(plugin)) continue
        const mount = plugin.mount3d.bind(plugin)
        try {
          const dispose = engine.registerLayer(ctx => {
            const handle = mount({ ...ctx, state: stateForView(plugin, ctx.view) })
            return {
              sync: view => handle.sync(view, stateForView(plugin, view)),
              update: handle.update?.bind(handle),
              dispose: () => handle.dispose(),
            }
          })
          layers.set(plugin, dispose)
        } catch (error) { console.error('Studio extension layer failed to mount', plugin.id, error) }
      }
    }
    sync()
    const unsubscribe = this.subscribe(sync)
    return () => {
      unsubscribe()
      for (const dispose of layers.values()) dispose()
      layers.clear()
    }
  }

  dispose(): void {
    this.setPlugins([])
    this.listeners.clear()
  }
}

export function useStudioExtensions(plugins: Plugins) {
  const [host] = useState(() => new StudioExtensionHost())
  const snapshot = useSyncExternalStore(host.subscribe, host.getSnapshot, host.getSnapshot)
  useLayoutEffect(() => { host.setPlugins(plugins) }, [host, plugins])
  useLayoutEffect(() => () => host.dispose(), [host])
  return { host, ...snapshot }
}

interface SlotRenderContext {
  view: WorldViewV2
  selectedProp?: PropV2
  store: Pick<WorldStore, 'setExtensionData' | 'patchExtensionData'>
}

export function ExtensionSlotRender({ slot, plugins, context }: {
  slot: StudioExtensionSlot; plugins: Plugins; context: SlotRenderContext
}) {
  const { view, selectedProp, store } = context
  return <>{plugins.map(plugin => {
    const Slot = plugin.slots?.[slot]
    if (!Slot) return null
    return <Slot key={`${view.audience}/${plugin.id}`} view={view} state={stateForView(plugin, view)} selectedProp={selectedProp}
      setState={data => view.audience === 'gm' && store.setExtensionData(plugin.id, data)}
      patchState={updater => view.audience === 'gm' && store.patchExtensionData(plugin.id, updater)} />
  })}</>
}

export function ExtensionsTabPanel({ host, context }: { host: StudioExtensionHost; context: SlotRenderContext }) {
  const { plugins, enabledPlugins } = useSyncExternalStore(host.subscribe, host.getSnapshot, host.getSnapshot)
  if (!plugins.length) return <p className="sw-extension-empty sw-muted">暂无已安装的扩展</p>
  return <>{plugins.map(plugin => {
    const enabled = enabledPlugins.includes(plugin)
    return <section key={plugin.id} className="sw-panel-section">
      <div className="sw-extension-heading">
        <h3>{plugin.name}</h3>
        <button type="button" className="sw-button" role="switch" aria-label={plugin.name} aria-checked={enabled}
          onClick={() => host.setEnabled(plugin.id, !enabled)}>{enabled ? '已启用' : '已停用'}</button>
      </div>
      <p className="sw-muted">{plugin.description}</p>
      {enabled && <ExtensionSlotRender slot="extensions" plugins={[plugin]} context={context} />}
    </section>
  })}</>
}
