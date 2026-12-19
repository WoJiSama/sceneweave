import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { coreExtensions, isSafeExtensionId, type CoreExtensionDescriptor, type NaturalSeasonV2, type PropV2, type WorldDocumentV2,
  type WorldStore, type WorldViewV2 } from '@sceneweave/core'
import type { CanvasOverlayDrawContextV2, CanvasOverlayDrawerV2, SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'
import type { SceneweaveThreeEngine, ThreeLayerContextV2, ThreeLayerHandleV2 } from '@sceneweave/render-three'

export type StudioExtensionSlot = 'atmosphere' | 'prop' | 'extensions' | 'viewport3d'

export interface StudioExtensionSlotContext<TState = unknown> {
  view: WorldViewV2
  selectedProp?: PropV2
  state: TState | undefined
  /** Commands write the extension's serializable wire representation. */
  setState(data: unknown): boolean
  patchState<TWire = TState>(updater: (current: TWire | undefined) => TWire | undefined): boolean
  setNaturalSeason?(season: NaturalSeasonV2): boolean
  setLocal3dActive?(active: boolean): void
}

export interface StudioExtension3DContext<TState = unknown> extends ThreeLayerContextV2 {
  readonly state: TState | undefined
}

export interface StudioExtension3DHandle<TState = unknown> {
  readonly preservesStaticMeshes?: boolean
  readonly incrementalEdits?: ThreeLayerHandleV2['incrementalEdits']
  whenReady?(): Promise<void>
  sync(view: WorldViewV2, state: TState | undefined): void
  update?(dt: number, elapsed: number): void
  dispose(): void
}

interface ExtensionMetadata {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly defaultEnabled?: boolean
}

type SlotComponent<TState> = (ctx: StudioExtensionSlotContext<TState>) => ReactNode
type ExtensionSlots<TState> = Partial<Record<StudioExtensionSlot, SlotComponent<TState>>>
type Draw2D<TState> = (ctx: {
  canvas: CanvasRenderingContext2D
  view: WorldViewV2
  state: TState | undefined
  toScreen: CanvasOverlayDrawContextV2['worldToScreen']
  zoomPxPerM: number
}) => void

export interface StudioExtensionPlugin<TState = unknown> extends ExtensionMetadata {
  readonly core?: CoreExtensionDescriptor<TState>
  /** Only layers that modify the exported meshes can opt in. */
  readonly includeInStaticExport?: boolean
  readonly slots?: ExtensionSlots<TState>
  draw2d?: Draw2D<TState>
  mount3d?(ctx: StudioExtension3DContext<TState>): StudioExtension3DHandle<TState>
  loadSlots?(): Promise<ExtensionSlots<TState>>
  load2d?(): Promise<Draw2D<TState>>
  load3d?(): Promise<NonNullable<StudioExtensionPlugin<TState>['mount3d']>>
}

// The installation list is heterogeneous. Each plugin owns the type of its own namespace.
type Plugin = StudioExtensionPlugin<any>

export interface StudioExtensionManifest extends ExtensionMetadata {
  readonly slots: readonly StudioExtensionSlot[]
  readonly has2d: boolean
  readonly has3d: boolean
  load(): Promise<Plugin>
  activateSlot?(slot: StudioExtensionSlot, view: WorldViewV2): boolean
  activate3d?(view: WorldViewV2): boolean
}

export type InstalledStudioExtension = Plugin | StudioExtensionManifest
type Plugins = readonly InstalledStudioExtension[]
type Feature = {
  entry: Plugin
  slots: ExtensionSlots<any>
  draw2d: Draw2D<any>
  mount3d: NonNullable<Plugin['mount3d']>
}
type Load<T> = { status: 'loading'; promise: Promise<T> } | { status: 'ready'; value: T } | { status: 'failed'; error: unknown }
type LoadCell<T> = { current?: Load<T> }
type ExtensionLoads = { [K in keyof Feature]: LoadCell<Feature[K]> }
type Readiness = 'ready' | 'loading' | 'failed'
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>
const storageKey = 'sceneweave-v2-enabled-extensions'

function isManifest(extension: InstalledStudioExtension): extension is StudioExtensionManifest {
  return 'load' in extension
}

function loadedValue<T>(load?: Load<T>): T | undefined {
  return load?.status === 'ready' ? load.value : undefined
}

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
  private snapshot: { plugins: Plugins; enabledPlugins: Plugins; registryRevision: number } = {
    plugins: [], enabledPlugins: [], registryRevision: 0,
  }
  private readonly unregister = new Map<CoreExtensionDescriptor, () => void>()
  private readonly listeners = new Set<() => void>()
  private readonly loads = new WeakMap<StudioExtensionManifest, ExtensionLoads>()
  private readonly local3d = new WeakMap<WorldViewV2, Set<StudioExtensionManifest>>()
  private view: WorldViewV2 | null = null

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
    for (const plugin of plugins) {
      const { id } = plugin
      const core = this.getPlugin(plugin)?.core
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

  private syncRegistry(plugins: Plugins): boolean {
    const descriptors = new Set(plugins.flatMap(extension => {
      const core = this.getPlugin(extension)?.core
      return core ? [core] : []
    }))
    let changed = false
    for (const [descriptor, remove] of this.unregister) {
      if (!descriptors.has(descriptor)) {
        remove()
        this.unregister.delete(descriptor)
        changed = true
      }
    }
    for (const descriptor of descriptors) {
      if (!this.unregister.has(descriptor)) {
        this.unregister.set(descriptor, this.registry.register(descriptor))
        changed = true
      }
    }
    return changed
  }

  private apply(plugins: Plugins, preferences: Map<string, boolean>): void {
    const enabledPlugins = plugins.filter(plugin => preferences.get(plugin.id) ?? plugin.defaultEnabled ?? true)
    let registryChanged: boolean
    try { registryChanged = this.syncRegistry(enabledPlugins) } catch (error) {
      this.syncRegistry(this.snapshot.enabledPlugins)
      throw error
    }
    this.preferences = preferences
    this.snapshot = { plugins, enabledPlugins, registryRevision: this.snapshot.registryRevision + Number(registryChanged) }
    this.notify()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private publishLoad(registryChanged = false): void {
    this.snapshot = { ...this.snapshot, registryRevision: this.snapshot.registryRevision + Number(registryChanged) }
    this.notify()
  }

  getPlugin(extension: InstalledStudioExtension): Plugin | undefined {
    return isManifest(extension) ? loadedValue(this.loads.get(extension)?.entry.current) : extension
  }

  private request<K extends keyof Feature>(
    extension: StudioExtensionManifest, key: K, load: () => Promise<Feature[K]>, retry = false,
  ): Promise<Feature[K]> {
    let resources = this.loads.get(extension)
    if (!resources) {
      resources = { entry: {}, slots: {}, draw2d: {}, mount3d: {} }
      this.loads.set(extension, resources)
    }
    const cell: LoadCell<Feature[K]> = resources[key]
    const previous = cell.current
    if (previous?.status === 'ready') return Promise.resolve(previous.value)
    if (previous?.status === 'loading') return previous.promise
    if (previous?.status === 'failed' && !retry) return Promise.reject(previous.error)

    const promise = Promise.resolve().then(load).then(value => {
      cell.current = { status: 'ready', value }
      if (this.snapshot.enabledPlugins.includes(extension)) {
        const registryChanged = key === 'entry' && this.syncRegistry(this.snapshot.enabledPlugins)
        this.publishLoad(registryChanged)
      }
      return value
    }).catch((error: unknown) => {
      cell.current = { status: 'failed', error }
      if (this.snapshot.enabledPlugins.includes(extension)) this.publishLoad()
      throw error
    })
    cell.current = { status: 'loading', promise }
    if (previous?.status === 'failed') this.publishLoad()
    return promise
  }

  private loadEntry(extension: StudioExtensionManifest, retry = false): Promise<Plugin> {
    return this.request(extension, 'entry', async () => {
      const plugin = await extension.load()
      if (plugin.id !== extension.id || (plugin.core && plugin.core.id !== extension.id)) {
        throw new Error(`无效的扩展标识：${extension.id}`)
      }
      return plugin
    }, retry)
  }

  private documentManifests(doc: WorldDocumentV2): StudioExtensionManifest[] {
    return this.snapshot.enabledPlugins.filter(isManifest).filter(extension => doc.extensions?.[extension.id] !== undefined)
  }

  async ensureDocumentExtensionsReady(doc: WorldDocumentV2, retry = false): Promise<void> {
    await Promise.all(this.documentManifests(doc).map(extension => this.loadEntry(extension, retry)))
  }

  documentReadiness(doc: WorldDocumentV2): Readiness {
    const loads = this.documentManifests(doc).map(extension => this.loads.get(extension)?.entry.current)
    if (loads.some(load => load?.status === 'failed')) return 'failed'
    return loads.every(load => load?.status === 'ready') ? 'ready' : 'loading'
  }

  getSlots(extension: StudioExtensionManifest) {
    const resources = this.loads.get(extension)
    return {
      slots: loadedValue(resources?.slots.current) ?? this.getPlugin(extension)?.slots,
      failed: resources?.entry.current?.status === 'failed' || resources?.slots.current?.status === 'failed',
    }
  }

  requestSlots(extension: StudioExtensionManifest, retry = false): void {
    if (!this.snapshot.enabledPlugins.includes(extension)) return
    const plugin = this.getPlugin(extension)
    if (!plugin) void this.loadEntry(extension, retry).catch(() => {})
    else if (plugin.loadSlots) void this.request(extension, 'slots', plugin.loadSlots.bind(plugin), retry).catch(() => {})
  }

  setView(view: WorldViewV2): void {
    if (view === this.view) return
    this.view = view
    this.notify()
  }

  setLocal3dActive(extension: StudioExtensionManifest, view: WorldViewV2, active: boolean): void {
    let previews = this.local3d.get(view)
    if (active) {
      if (previews?.has(extension)) return
      if (!previews) {
        previews = new Set()
        this.local3d.set(view, previews)
      }
      previews.add(extension)
    } else if (!previews?.delete(extension)) return
    this.notify()
  }

  private renderer<K extends 'draw2d' | 'mount3d'>(
    extension: InstalledStudioExtension, key: K,
    capabilities: (plugin: Plugin) => [Feature[K] | undefined, (() => Promise<Feature[K]>) | undefined],
  ): { plugin: Plugin; render: Feature[K] } | undefined {
    const plugin = this.getPlugin(extension)
    if (!plugin) {
      if (isManifest(extension) && !this.loads.get(extension)?.entry.current) void this.loadEntry(extension).catch(() => {})
      return
    }
    const [direct, load] = capabilities(plugin)
    if (direct) return { plugin, render: direct }
    if (!isManifest(extension) || !load) return
    const resource = this.loads.get(extension)?.[key].current
    const render = loadedValue(resource)
    if (render) return { plugin, render }
    if (!resource) void this.request(extension, key, load.bind(plugin)).catch(() => {})
  }

  attachCanvas(editor: Pick<SceneweaveCanvas2DEditor, 'setOverlayDrawers'>): () => void {
    let installed: InstalledStudioExtension[] = []
    const sync = () => {
      const next: InstalledStudioExtension[] = []
      const drawers: CanvasOverlayDrawerV2[] = []
      for (const extension of this.snapshot.enabledPlugins) {
        if (isManifest(extension) && (!extension.has2d || this.view?.extensions?.[extension.id] === undefined)) continue
        const feature = this.renderer(extension, 'draw2d', plugin => [plugin.draw2d, plugin.load2d])
        if (!feature) continue
        const { plugin, render } = feature
        next.push(extension)
        drawers.push(({ ctx, view, worldToScreen, zoomPxPerM }) => {
          render.call(plugin, { canvas: ctx, view, state: stateForView(plugin, view), toScreen: worldToScreen, zoomPxPerM })
        })
      }
      if (next.length === installed.length && next.every((extension, index) => installed[index] === extension)) return
      installed = next
      editor.setOverlayDrawers(drawers)
    }
    sync()
    const unsubscribe = this.subscribe(sync)
    return () => { unsubscribe(); editor.setOverlayDrawers([]) }
  }

  /** Attach to a disposable export engine without subscribing to editor
   * updates or applying the GM's active previews to a player snapshot. */
  async attachStaticThree(engine: Pick<SceneweaveThreeEngine, 'registerLayer'>, view: WorldViewV2) {
    for (const extension of this.snapshot.enabledPlugins) {
      if (view.extensions?.[extension.id] === undefined || (isManifest(extension) && !extension.has3d)) continue
      const plugin = isManifest(extension) ? await this.loadEntry(extension, true) : extension
      if (!plugin.includeInStaticExport) continue
      const render = plugin.mount3d ?? await plugin.load3d?.()
      if (!render) throw new Error(`无法加载「${plugin.name}」的 3D 材质。`)
      const state = stateForView(plugin, view)
      let ready: Promise<void> | undefined
      engine.registerLayer(ctx => {
        const layer = render.call(plugin, { ...ctx, view, state })
        return {
          sync() {
            layer.sync(view, state)
            ready = layer.whenReady?.()
          },
          dispose: () => layer.dispose(),
        }
      })
      await ready
    }
  }

  attachThree(engine: Pick<SceneweaveThreeEngine, 'registerLayer'>, getView = () => this.view): () => void {
    const layers = new Map<InstalledStudioExtension, () => void>()
    const sync = () => {
      const view = getView()
      const active = this.snapshot.enabledPlugins.filter(extension => !isManifest(extension) || (
        view && extension.has3d && ((extension.activate3d?.(view) ?? (view.extensions?.[extension.id] !== undefined))
          || this.local3d.get(view)?.has(extension))
      ))
      for (const [extension, dispose] of layers) {
        if (!active.includes(extension)) {
          layers.delete(extension)
          dispose()
        }
      }
      for (const extension of active) {
        if (layers.has(extension)) continue
        const feature = this.renderer(extension, 'mount3d', plugin => [plugin.mount3d, plugin.load3d])
        if (!feature) continue
        const { plugin, render } = feature
        try {
          // registerLayer syncs with the engine's current view before the next animation frame.
          const dispose = engine.registerLayer(ctx => {
            const handle = render.call(plugin, { ...ctx, state: stateForView(plugin, ctx.view) })
            return {
              get preservesStaticMeshes() { return handle.preservesStaticMeshes },
              get incrementalEdits() { return handle.incrementalEdits },
              sync: view => handle.sync(view, stateForView(plugin, view)),
              update: handle.update?.bind(handle),
              dispose: () => handle.dispose(),
            }
          })
          layers.set(extension, dispose)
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
    this.view = null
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
  setNaturalSeason?(season: NaturalSeasonV2): boolean
}

function RenderSlot({ Slot, plugin, context, setLocal3dActive }: {
  Slot: SlotComponent<any>; plugin: Plugin; context: SlotRenderContext; setLocal3dActive?: (active: boolean) => void
}) {
  const { view, selectedProp, store } = context
  return <Slot view={view} state={stateForView(plugin, view)} selectedProp={selectedProp}
    setState={data => view.audience === 'gm' && store.setExtensionData(plugin.id, data)}
    patchState={updater => view.audience === 'gm' && store.patchExtensionData(plugin.id, updater)}
    setNaturalSeason={view.audience === 'gm' ? context.setNaturalSeason : undefined} setLocal3dActive={setLocal3dActive} />
}

function LazyExtensionSlot({ extension, host, slot, context }: {
  extension: StudioExtensionManifest; host: StudioExtensionHost; slot: StudioExtensionSlot; context: SlotRenderContext
}) {
  const { enabledPlugins } = useSyncExternalStore(host.subscribe, host.getSnapshot, host.getSnapshot)
  const { view } = context
  const enabled = enabledPlugins.includes(extension)
  const plugin = host.getPlugin(extension)
  const { slots, failed } = host.getSlots(extension)
  useEffect(() => {
    if (enabled) host.requestSlots(extension)
  }, [host, extension, plugin, enabled])
  const activate = useCallback((active: boolean) => host.setLocal3dActive(extension, view, active), [host, extension, view])
  if (!enabled) return null
  const Slot = slots?.[slot]
  if (Slot && plugin) return <RenderSlot Slot={Slot} plugin={plugin} context={context}
    setLocal3dActive={slot === 'viewport3d' && extension.has3d ? activate : undefined} />
  if (slots || (plugin && !plugin.loadSlots)) return null
  return failed
    ? <div className="sw-extension-status sw-muted" role="alert">扩展面板加载失败。{' '}
      <button className="sw-button" type="button" onClick={() => host.requestSlots(extension, true)}>重试</button></div>
    : <p className="sw-extension-status sw-muted" role="status">正在加载扩展面板…</p>
}

export function ExtensionSlotRender({ slot, plugins, context, host }: {
  slot: StudioExtensionSlot; plugins: Plugins; context: SlotRenderContext; host?: StudioExtensionHost
}) {
  return <>{plugins.map(extension => {
    const key = `${context.view.audience}/${extension.id}`
    if (isManifest(extension)) {
      if (!host || !extension.slots.includes(slot) || extension.activateSlot?.(slot, context.view) === false) return null
      return <LazyExtensionSlot key={key} extension={extension} host={host} slot={slot} context={context} />
    }
    const Slot = extension.slots?.[slot]
    return Slot ? <RenderSlot key={key} Slot={Slot} plugin={extension} context={context} /> : null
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
      {enabled && <ExtensionSlotRender slot="extensions" plugins={[plugin]} context={context} host={host} />}
    </section>
  })}</>
}
