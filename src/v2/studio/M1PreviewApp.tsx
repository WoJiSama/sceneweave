import { Download, PanelRight, Upload } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { convertV1ArchiveBytesToWorldV2 } from '../compat/v1-bridge.js'
import { filterWorldForAudience, pointInPolygonMm } from '../core/audience.js'
import { WorldStore } from '../core/commands.js'
import type {
  ArtStyle2D, Audience, EmbeddedAssetV2, EnvironmentV2, Id, PointMm, PropV2, RoofMode,
  TimeOfDay, WeatherKind, WorldDocumentV2, WorldViewV2,
} from '../core/world.js'
import type { createFantasyMedievalPack } from '../packs/fantasy-medieval/index.js'
import type { SceneweaveThreeEngine, SelectedEntity3D } from '../render/three/engine.js'
import type { bakePropTopDownDataUrl } from '../render/three/prop-adapter.js'

const showcaseUrl = `${import.meta.env.BASE_URL}assets/home-scenes/`
const showcases = {
  fantasy: { label: '余烬酒馆', name: '余烬酒馆与旅舍', roof: 'cutaway', time: 'dusk' },
  wilderness: { label: '溪岸补给站', name: '溪岸巡林补给站', roof: 'exterior', time: 'noon' },
  ruins: { label: '旧墓库', name: '旧墓库', roof: 'cutaway', time: 'night' },
} as const satisfies Record<string, { label: string; name: string; roof: RoofMode; time: TimeOfDay }>

type ShowcaseKey = keyof typeof showcases
type Layout = 'immersive' | 'source' | 'legacy'
type SurfaceTextureMode = 'blend-2d' | 'pure-3d'
type CameraPreset = 'overview' | 'tactical' | 'street'
type HistoryAction = 'undo' | 'redo'

const sceneLabels: Record<ShowcaseKey, string> = {
  fantasy: showcases.fantasy.label, wilderness: showcases.wilderness.label, ruins: showcases.ruins.label,
}
const layoutLabels: Record<Layout, string> = {
  immersive: '3D 沉浸', source: '2D ↔ 3D 同源对照', legacy: '旧 WebGL vs 新 Three.js',
}
const roofLabels: Record<RoofMode, string> = { exterior: '外景带顶', cutaway: '剖切室内', floor: '分楼层' }
const audienceLabels: Record<Audience, string> = { gm: '主持人 GM', player: '玩家视角' }
const surfaceLabels: Record<SurfaceTextureMode, string> = { 'blend-2d': '2D 纹理融合', 'pure-3d': '纯 3D PBR' }
const artLabels: Record<ArtStyle2D, string> = { original: '原画', handDrawn: '手绘', tea: '茶绘', lineArt: '线稿' }
const timeLabels: Record<TimeOfDay, string> = { dawn: '清晨', noon: '正午', dusk: '黄昏', night: '深夜' }
const weatherLabels: Record<WeatherKind, string> = { clear: '晴朗', rain: '细雨', snow: '飘雪', fog: '薄雾' }
const cameraLabels: Record<CameraPreset, string> = { overview: '全景', tactical: '战棋俯视', street: '街道低角' }
const sunAngles: Record<TimeOfDay, [azimuth: number, elevation: number]> = {
  dawn: [300, 21], noon: [233, 58], dusk: [64, 22], night: [135, -20],
}

interface StagedModel {
  asset: EmbeddedAssetV2 & { dataUrl: string }
  sizeMm: PropV2['sizeMm']
  bake: (prop: PropV2, runtime: Runtime) => string | null
  releaseGeometry: () => void
}

interface Runtime {
  engine: SceneweaveThreeEngine & {
    setSurfaceTextureMode?: (mode: SurfaceTextureMode) => void
    setArtStyle2D?: (style: ArtStyle2D) => void
  }
  pack: ReturnType<typeof createFantasyMedievalPack>
  bake: typeof bakePropTopDownDataUrl
}

// Core commands own edits within each store. A local placement inserts a new
// validated snapshot and keeps the store on either side for undo and redo.
class ShowcaseSession {
  private readonly entries: { store: WorldStore; discard?: () => void }[]
  private index = 0

  constructor(document: WorldDocumentV2) {
    this.entries = [{ store: new WorldStore(document) }]
  }

  get store(): WorldStore {
    return this.entries[this.index].store
  }

  private discardFuture(): void {
    for (const entry of this.entries.splice(this.index + 1)) entry.discard?.()
  }

  edit(command: (store: WorldStore) => boolean): boolean {
    if (!command(this.store)) return false
    this.discardFuture()
    return true
  }

  addModel(asset: EmbeddedAssetV2, prop: PropV2, discard: () => void): void {
    const document = this.store.getSnapshot()
    const store = new WorldStore({
      ...document,
      assets: { ...document.assets, [asset.id]: asset },
      props: [...document.props, prop],
    })
    this.discardFuture()
    this.entries.push({ store, discard })
    this.index++
  }

  canUndo(): boolean {
    return this.store.canUndo() || this.index > 0
  }

  canRedo(): boolean {
    return this.store.canRedo() || this.index < this.entries.length - 1
  }

  undo(): boolean {
    if (this.store.undo()) return true
    if (this.index === 0) return false
    this.index--
    return true
  }

  redo(): boolean {
    if (this.store.redo()) return true
    if (this.index === this.entries.length - 1) return false
    this.index++
    return true
  }
}

interface ActiveShowcase {
  key: ShowcaseKey
  session: ShowcaseSession
  document: WorldDocumentV2
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readLocalModel(file: File): Promise<StagedModel> {
  if (!file.name.toLowerCase().endsWith('.glb') || file.size < 20 || file.size > 32 * 1024 * 1024) {
    throw new Error('请选择 32 MB 以内的 .glb 文件。')
  }
  const bytes = await file.arrayBuffer()
  const header = new DataView(bytes)
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2
    || header.getUint32(8, true) !== bytes.byteLength) {
    throw new Error('无法读取 GLB 2.0 文件头。')
  }

  const [three, { GLTFLoader }, { normalizeLoadedGlbScene }, { ResourceTracker }] = await Promise.all([
    import('three'),
    import('three/addons/loaders/GLTFLoader.js'),
    import('../render/three/prop-adapter.js'),
    import('../render/three/resource-tracker.js'),
  ])
  const mimeType = 'model/gltf-binary'
  const dataUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
  const asset = { id: crypto.randomUUID(), mimeType, dataUrl } as const
  const tracker = new ResourceTracker()
  try {
    const manager = new three.LoadingManager()
    manager.setURLModifier(resource => {
      if (resource.startsWith('blob:') || resource.startsWith('data:')) return resource
      throw new Error('试摆模型必须内嵌网格和贴图。')
    })
    const { scene, scenes } = await new GLTFLoader(manager).parseAsync(bytes, '')
    for (const gltfScene of new Set([scene, ...scenes])) tracker.trackObject(gltfScene)
    const bounds = new three.Box3().setFromObject(scene)
    const size = bounds.getSize(new three.Vector3())
    const longest = Math.max(size.x, size.y, size.z)
    if (bounds.isEmpty() || !Number.isFinite(longest) || longest < 0.000001) {
      throw new Error('模型没有可试摆的几何尺寸。')
    }
    const scale = 1800 / longest
    const sizeMm = {
      width: Math.max(1, Math.round(size.x * scale)),
      depth: Math.max(1, Math.round(size.z * scale)),
      height: Math.max(1, Math.round(size.y * scale)),
    }
    return {
      asset,
      sizeMm,
      bake(prop, runtime) {
        const object = normalizeLoadedGlbScene(scene, prop.sizeMm)
        return runtime.bake(prop, { ...runtime.pack, buildProp: () => ({ object }) }, 96)
      },
      releaseGeometry: () => tracker.disposeAll(),
    }
  } catch (error) {
    tracker.disposeAll()
    URL.revokeObjectURL(dataUrl)
    throw error
  }
}

function Segmented<T extends string>({ label, choices, value, onChange, disabled = false }: {
  label: string
  choices: Record<T, string>
  value: T
  onChange: (next: T) => void
  disabled?: boolean
}) {
  return (
    <div className="m1-segmented" role="group" aria-label={label}>
      {(Object.keys(choices) as T[]).map(choice => (
        <button key={choice} type="button" aria-pressed={choice === value} disabled={disabled} onClick={() => onChange(choice)}>
          {choices[choice]}
        </button>
      ))}
    </div>
  )
}

const planPalettes: Record<ArtStyle2D, readonly [string, string, string, string, string, string]> = {
  original: ['#29241d', '#46543d', '#786653', '#ede0c5', '#be9766', '#405c62'],
  handDrawn: ['#332b24', '#60664b', '#997e5b', '#f1dbb4', '#d2aa6b', '#5f7779'],
  tea: ['#392b20', '#69603f', '#97734d', '#efd9a0', '#d5a56b', '#64716a'],
  lineArt: ['#242321', '#514f4a', '#55504a', '#e8e2d3', '#c2b7a4', '#535e63'],
}

function PlayerPlan({ view }: { view: WorldViewV2 }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const { x, y, width, height } = view.boundsMm
    const scale = 960 / Math.max(width, height)
    const margin = 28
    canvas.width = Math.ceil(width * scale) + margin * 2
    canvas.height = Math.ceil(height * scale) + margin * 2
    const [base, ground, floor, wallColor, accent, water] = planPalettes[view.environment.artStyle2D]
    context.fillStyle = base
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.setTransform(scale, 0, 0, scale, margin - x * scale, margin - y * scale)
    context.lineJoin = 'round'
    context.lineCap = 'round'

    const trace = (points: PointMm[], close = false) => {
      if (!points.length) return
      context.moveTo(points[0].x, points[0].y)
      for (const point of points.slice(1)) context.lineTo(point.x, point.y)
      if (close) context.closePath()
    }
    for (const area of view.terrainAreas.toSorted((a, b) => a.priority - b.priority)) {
      context.beginPath()
      trace(area.polygonMm, true)
      context.fillStyle = area.kind === 'water' ? water : ground
      context.fill()
    }
    for (const path of view.paths) {
      context.beginPath()
      trace(path.centerlineMm)
      context.lineWidth = path.widthMm
      context.strokeStyle = path.kind === 'bridge' ? accent : floor
      context.stroke()
    }
    for (const room of view.rooms) {
      context.beginPath()
      trace(room.polygonMm, true)
      context.fillStyle = floor
      context.fill()
    }
    for (const prop of view.props) {
      const w = prop.sizeMm.width * (prop.scale ?? 1)
      const d = prop.sizeMm.depth * (prop.scale ?? 1)
      context.save()
      context.translate(prop.positionMm.x, prop.positionMm.y)
      context.rotate(prop.rotationDeg * Math.PI / 180)
      context.fillStyle = prop.volumeKind === 'tree' ? ground : accent
      if (prop.volumeKind === 'tree' || prop.volumeKind === 'round') {
        context.beginPath()
        context.ellipse(0, 0, w / 2, d / 2, 0, 0, Math.PI * 2)
        context.fill()
      } else {
        context.fillRect(-w / 2, -d / 2, w, d)
      }
      context.restore()
    }
    for (const wall of view.walls) {
      context.beginPath()
      trace([wall.startMm, wall.endMm])
      context.lineWidth = wall.thicknessMm
      context.strokeStyle = wallColor
      context.stroke()
      const dx = wall.endMm.x - wall.startMm.x
      const dy = wall.endMm.y - wall.startMm.y
      const length = Math.hypot(dx, dy)
      for (const opening of wall.openings) {
        const start = (opening.centerOffsetMm - opening.widthMm / 2) / length
        const end = (opening.centerOffsetMm + opening.widthMm / 2) / length
        context.beginPath()
        context.moveTo(wall.startMm.x + start * dx, wall.startMm.y + start * dy)
        context.lineTo(wall.startMm.x + end * dx, wall.startMm.y + end * dy)
        context.strokeStyle = opening.kind === 'window' ? water : accent
        context.stroke()
      }
    }
    for (const mask of view.privacyMasks) {
      context.beginPath()
      trace(mask.outerMm, true)
      for (const hole of mask.holesMm) trace(hole, true)
      context.fillStyle = '#191817'
      context.fill('evenodd')
    }
  }, [view])
  return <canvas ref={ref} className="m1-reference-art" role="img" aria-label="过滤后的玩家 2D 战棋图" />
}

const numberFormat = new Intl.NumberFormat('zh-CN')

function LiveStats({ engine }: { engine: SceneweaveThreeEngine }) {
  const [stats, setStats] = useState<ReturnType<SceneweaveThreeEngine['getStats']> | null>(null)
  useEffect(() => {
    const update = () => setStats(engine.getStats())
    update()
    const timer = window.setInterval(update, 750)
    return () => window.clearInterval(timer)
  }, [engine])
  if (!stats) return null
  const { triangles, calls, propTiers: { A, B, C }, activeLights } = stats
  return (
    <dl className="m1-gpu">
      <div><dt>三角面</dt><dd>{numberFormat.format(triangles)}</dd></div>
      <div><dt>Draw Calls</dt><dd>{numberFormat.format(calls)}</dd></div>
      <div><dt>Tier A/B/C</dt><dd>{A}/{B}/{C}</dd></div>
      <div><dt>活跃光源</dt><dd>{activeLights}</dd></div>
    </dl>
  )
}

export function M1PreviewApp() {
  const [requestedScene, setRequestedScene] = useState<ShowcaseKey>('fantasy')
  const [active, setActive] = useState<ActiveShowcase | null>(null)
  const [layout, setLayout] = useState<Layout>('immersive')
  const [roof, setRoof] = useState<RoofMode>(showcases.fantasy.roof)
  const [audience, setAudience] = useState<Audience>('gm')
  const [floorId, setFloorId] = useState<Id>()
  const [surface, setSurface] = useState<SurfaceTextureMode>('blend-2d')
  const [camera, setCamera] = useState<CameraPreset>('overview')
  const [drawerOpen, setDrawerOpen] = useState(true)
  const [selection, setSelection] = useState<SelectedEntity3D | null>(null)
  const [baked, setBaked] = useState<{ key: string; url: string | null } | null>(null)
  const [runtime, setRuntime] = useState<Runtime | null>(null)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [engineError, setEngineError] = useState<string | null>(null)
  const [viewError, setViewError] = useState<string | null>(null)
  const [archiveAttempt, setArchiveAttempt] = useState(0)
  const [engineAttempt, setEngineAttempt] = useState(0)
  const [viewAttempt, setViewAttempt] = useState(0)
  const [importBusy, setImportBusy] = useState(false)
  const [importMessage, setImportMessage] = useState('')
  const [exportError, setExportError] = useState('')
  const sessions = useRef(new Map<ShowcaseKey, ShowcaseSession>())
  const localModels = useRef(new Map<Id, { url: string; thumbnail: string | null }>())
  const viewport = useRef<HTMLDivElement>(null)
  const modelInput = useRef<HTMLInputElement>(null)
  const importJob = useRef<AbortController | null>(null)
  const pendingSelection = useRef<Id | null>(null)
  const mounted = useRef<{ runtime: Runtime; document: WorldDocumentV2; view: WorldViewV2; surface: SurfaceTextureMode } | null>(null)

  const sceneKey = active?.key ?? requestedScene
  const scene = showcases[sceneKey]
  const splitView = layout !== 'immersive'
  const document = active?.document
  const view = useMemo(() => document ? filterWorldForAudience(document, audience, floorId) : null, [document, audience, floorId])
  const environment = document?.environment
  const artStyle = environment?.artStyle2D ?? 'original'
  const scenePending = active?.key !== requestedScene && !archiveError
  const selected = selection && view?.props.find(prop => prop.id === selection.id)
  const bakeKey = selected && view ? `${view.sourceId}/${selected.id}` : null

  useEffect(() => {
    const controller = new AbortController()
    async function loadArchive() {
      let session = sessions.current.get(requestedScene)
      const defaults = showcases[requestedScene]
      if (!session) {
        const res = await fetch(`${showcaseUrl}projects/${requestedScene}.sceneweave`, { signal: controller.signal })
        if (!res.ok) throw new Error(`场景归档读取失败 (${res.status})`)
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (controller.signal.aborted) return
        const document = convertV1ArchiveBytesToWorldV2(bytes)
        session = new ShowcaseSession({ ...document, environment: { ...document.environment, timeOfDay: defaults.time } })
        sessions.current.set(requestedScene, session)
      }
      setActive({ key: requestedScene, session, document: session.store.getSnapshot() })
      setRoof(defaults.roof)
      setFloorId(undefined)
      setSelection(null)
    }
    void loadArchive().catch(error => {
      if (!controller.signal.aborted) setArchiveError(errorMessage(error))
    })
    return () => controller.abort()
  }, [requestedScene, archiveAttempt])

  useEffect(() => {
    const host = viewport.current
    if (!host) return
    let cancelled = false
    let dispose: (() => void) | undefined
    async function startThree(host: HTMLDivElement) {
      const [{ SceneweaveThreeEngine }, { bakePropTopDownDataUrl }, { createFantasyMedievalPack }] = await Promise.all([
        import('../render/three/engine.js'),
        import('../render/three/prop-adapter.js'),
        import('../packs/fantasy-medieval/index.js'),
      ])
      if (cancelled) return
      const pack = createFantasyMedievalPack()
      try {
        const engine = new SceneweaveThreeEngine(host, { quality: 'balanced', onSelect: setSelection })
        dispose = () => {
          engine.dispose()
          pack.disposeTextures()
        }
        setRuntime({ engine, pack, bake: bakePropTopDownDataUrl })
      } catch (error) {
        pack.disposeTextures()
        throw error
      }
    }
    void startThree(host).catch(error => {
      if (!cancelled) setEngineError(errorMessage(error))
    })
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [engineAttempt])

  useEffect(() => {
    const models = localModels.current
    return () => {
      importJob.current?.abort()
      for (const model of models.values()) URL.revokeObjectURL(model.url)
      models.clear()
    }
  }, [])

  useLayoutEffect(() => {
    if (!runtime) return
    runtime.engine.resize()
    runtime.engine.setCameraPreset(camera)
  }, [runtime, splitView, camera])

  useLayoutEffect(() => {
    runtime?.engine.setRoofMode(roof)
  }, [runtime, roof])

  useLayoutEffect(() => {
    if (!runtime || !view || !document) return
    const { engine, pack } = runtime
    const previous = mounted.current
    const sameScope = previous?.runtime === runtime && previous.view.sourceId === view.sourceId
      && previous.view.floor.id === view.floor.id && previous.view.audience === audience
    const rebuild = !sameScope || previous.document.assets !== document.assets
    try {
      if (!sameScope) engine.selectEntity(null)
      if (previous?.runtime !== runtime || previous.surface !== surface) engine.setSurfaceTextureMode?.(surface)
      if (rebuild) {
        engine.loadView(view, pack)
      } else if (previous.document.props !== document.props) {
        // Within a store, the preview only edits rotation and elevation.
        const before = new Map(previous.view.props.map(prop => [prop.id, prop]))
        for (const prop of view.props) {
          const prior = before.get(prop.id)
          if (!prior) continue
          const rotationDeg = prop.rotationDeg - prior.rotationDeg
          const elevationMm = prop.elevationMm - prior.elevationMm
          if (rotationDeg || elevationMm) engine.nudgePropTransform(prop.id, { rotationDeg, elevationMm })
        }
      }
      if (rebuild || previous.document.environment !== document.environment) {
        engine.setEnvironment(view.environment)
        engine.setArtStyle2D?.(view.environment.artStyle2D)
      }
      if (pendingSelection.current) {
        engine.selectEntity(pendingSelection.current)
        pendingSelection.current = null
      }
      mounted.current = { runtime, document, view, surface }
      setViewError(null)
    } catch (error) {
      mounted.current = null
      setViewError(errorMessage(error))
    }
  }, [runtime, view, document, audience, surface, viewAttempt])

  useEffect(() => {
    if (!runtime || !selected || !bakeKey || !drawerOpen || baked?.key === bakeKey) return
    const model = selected.modelAssetId ? localModels.current.get(selected.modelAssetId) : undefined
    setBaked({ key: bakeKey, url: model ? model.thumbnail : runtime.bake(selected, runtime.pack, 96) })
  }, [runtime, selected, bakeKey, drawerOpen, baked])

  const history = useCallback((action: HistoryAction) => {
    if (!active || !active.session[action]()) return
    setActive({ ...active, document: active.session.store.getSnapshot() })
  }, [active])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      event.preventDefault()
      history(key === 'y' || event.shiftKey ? 'redo' : 'undo')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [history])

  function edit(command: (store: WorldStore) => boolean) {
    if (!active?.session.edit(command)) return
    setActive({ ...active, document: active.session.store.getSnapshot() })
  }

  function changeEnvironment(patch: Partial<EnvironmentV2>) {
    edit(store => store.setEnvironment(patch))
  }

  function changeTime(timeOfDay: TimeOfDay) {
    if (environment?.timeOfDay === timeOfDay) return
    const [sunAzimuthDeg, sunElevationDeg] = sunAngles[timeOfDay]
    changeEnvironment({ timeOfDay, sunAzimuthDeg, sunElevationDeg })
  }

  function nudge(property: 'rotationDeg' | 'elevationMm', delta: number) {
    if (!selected) return
    edit(store => {
      const prop = store.getSnapshot().props.find(prop => prop.id === selected.id)
      return prop ? store.updateProp(prop.id, { [property]: prop[property] + delta }) : false
    })
  }

  function cancelPendingPlacement() {
    importJob.current?.abort()
    importJob.current = null
    pendingSelection.current = null
    setImportBusy(false)
    setImportMessage('')
  }

  function chooseScene(key: ShowcaseKey) {
    if (key === requestedScene) return
    cancelPendingPlacement()
    setExportError('')
    setArchiveError(null)
    setRequestedScene(key)
  }

  function chooseAudience(next: Audience) {
    if (next === audience) return
    cancelPendingPlacement()
    setSelection(null)
    setExportError('')
    setAudience(next)
  }

  async function placeModel(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || !active || !view || !runtime || importJob.current) return
    const job = new AbortController()
    importJob.current = job
    setImportBusy(true)
    setImportMessage('正在读取模型…')
    let model: StagedModel | undefined
    let placed = false
    try {
      model = await readLocalModel(file)
      if (job.signal.aborted) return
      const document = active.session.store.getSnapshot()
      const currentView = filterWorldForAudience(document, audience, view.floor.id)
      const { x, y, width, height } = currentView.boundsMm
      const positionMm = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
      const room = currentView.rooms.find(room => pointInPolygonMm(positionMm, room.polygonMm))
      const terrain = currentView.terrainAreas.toSorted((a, b) => b.priority - a.priority)
        .find(area => pointInPolygonMm(positionMm, area.polygonMm))
      const prop: PropV2 = {
        id: crypto.randomUUID(), floorId: currentView.floor.id, name: file.name.replace(/\.glb$/i, '') || '本地模型',
        category: 'generic', positionMm, elevationMm: room?.elevationMm ?? terrain?.elevationMm ?? currentView.floor.elevationMm,
        rotationDeg: 0, sizeMm: model.sizeMm, layer: 'object', visibility: 'public', roomId: room?.id,
        modelAssetId: model.asset.id, volumeKind: 'box',
      }
      const { asset } = model
      const thumbnail = model.bake(prop, runtime)
      active.session.addModel(asset, prop, () => {
        localModels.current.delete(asset.id)
        URL.revokeObjectURL(asset.dataUrl)
      })
      localModels.current.set(asset.id, { url: asset.dataUrl, thumbnail })
      placed = true
      pendingSelection.current = prop.id
      if (room?.buildingId) setRoof(mode => mode === 'exterior' ? 'cutaway' : mode)
      setActive({ ...active, document: active.session.store.getSnapshot() })
      setImportMessage('已在场景中央放置模型。')
    } catch (error) {
      if (!job.signal.aborted) setImportMessage(`试摆失败 · ${errorMessage(error)}`)
    } finally {
      model?.releaseGeometry()
      if (model && !placed) URL.revokeObjectURL(model.asset.dataUrl)
      if (importJob.current === job) {
        importJob.current = null
        setImportBusy(false)
      }
    }
  }

  function exportPng() {
    if (!runtime || !view || viewError) return
    try {
      const link = window.document.createElement('a')
      link.href = runtime.engine.capturePng()
      link.download = audience === 'gm' ? `sceneweave-${sceneKey}-gm-3d.png` : 'sceneweave-player-3d.png'
      link.click()
      setExportError('')
    } catch (error) {
      setExportError(`PNG 导出失败 · ${errorMessage(error)}`)
    }
  }

  const referenceBadge = layout === 'legacy' ? '旧版手写 WebGL 斜俯视'
    : audience === 'player' ? '玩家 2D · 实时过滤'
      : sceneKey === 'fantasy' ? `同源 2D · ${artLabels[artStyle]}` : '同源 2D · 战棋图'
  const referenceFile = layout === 'legacy' ? `${sceneKey}-3d.webp`
    : sceneKey === 'fantasy' ? `fantasy-style-${artStyle}.webp` : `${sceneKey}-stage1.png`
  const sceneRooms = document?.rooms.filter(room => room.floorId === view?.floor.id).length ?? 0
  const hiddenDoors = document?.walls.filter(wall => wall.floorId === view?.floor.id).flatMap(wall => wall.openings)
    .filter(opening => opening.kind === 'door' && opening.secret && !opening.revealed).length ?? 0
  const drawError = engineError ?? viewError

  return (
    <div className="m1-studio">
      <header className="m1-toolbar" aria-label="预览控制">
        <div className="m1-brand"><span className="m1-brand-mark" aria-hidden="true" /><span>织境 <small>v2</small></span></div>
        <Segmented label="示例场景" choices={sceneLabels} value={requestedScene} onChange={chooseScene} />
        <Segmented label="对照布局" choices={layoutLabels} value={layout} onChange={setLayout} />
        <Segmented label="屋顶视图" choices={roofLabels} value={roof} onChange={setRoof} />
        <Segmented label="受众" choices={audienceLabels} value={audience} onChange={chooseAudience} />
        <div className="m1-toolbar-actions">
          <button type="button" className="m1-button m1-export" disabled={!runtime || !view || !!drawError} onClick={exportPng}>
            <Download aria-hidden="true" />导出 3D PNG
          </button>
          <button type="button" className="m1-button" aria-controls="m1-inspector" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(open => !open)}>
            <PanelRight aria-hidden="true" />面板
          </button>
        </div>
      </header>

      <main className="m1-stage" data-layout={layout}>
        {splitView && (
          <section className="m1-pane m1-reference" aria-label="场景对照">
            <div className="m1-pane-heading">
              <span className="m1-view-badge">{referenceBadge}</span>
              <h1>{scene.name}</h1>
            </div>
            <div className="m1-reference-mat">
              {audience === 'gm' ? <img className="m1-reference-art" src={`${showcaseUrl}${referenceFile}`} alt={`${scene.name} · ${referenceBadge}`} />
                : layout === 'legacy' ? <p className="m1-empty">旧版存档图仅供主持人查看。</p>
                  : view ? <PlayerPlan view={view} /> : <p className="m1-empty">正在准备玩家战棋图…</p>}
            </div>
          </section>
        )}
        <section className="m1-pane m1-live" aria-label="交互式 3D">
          <div className="m1-viewport" ref={viewport} data-hidden={!view || !!drawError} />
          <div className="m1-pane-heading">
            <span className="m1-view-badge"><span className="m1-view-dot" aria-hidden="true" />
              {layout === 'legacy' ? '新版 Three.js 血脉融合 3D' : '实时 Three.js 3D'}
            </span>
            {layout === 'immersive' && <h1>{scene.name}</h1>}
            {roof === 'floor' && view && <label className="m1-floor">楼层
              <select value={view.floor.id} onChange={event => {
                cancelPendingPlacement()
                setSelection(null)
                setFloorId(event.target.value)
              }}>
                {document?.floors.map(floor => <option key={floor.id} value={floor.id}>{floor.name}</option>)}
              </select>
            </label>}
          </div>
          {(drawError || !runtime || !view) && (
            <div className="m1-canvas-message" role={drawError ? 'alert' : 'status'}>
              {drawError ? <><span>无法打开 3D 视口</span><p>{audience === 'gm' ? drawError : '请重试加载玩家视图。'}</p>
                <button type="button" className="m1-button" onClick={() => {
                  if (runtime) {
                    setViewError(null)
                    setViewAttempt(n => n + 1)
                  } else {
                    setEngineError(null)
                    setEngineAttempt(n => n + 1)
                  }
                }}>重试 3D</button></>
                : scenePending || !archiveError ? '正在准备 3D 场景…' : '等待场景归档'}
            </div>
          )}
        </section>
      </main>

      <aside className="m1-drawer" id="m1-inspector" aria-label="场景面板" hidden={!drawerOpen}>
        <section>
          <h2>血脉融合与画风</h2>
          <Segmented label="地表材质模式" choices={surfaceLabels} value={surface} onChange={setSurface} />
          <Segmented label="同步画风" choices={artLabels} value={artStyle} onChange={artStyle2D => changeEnvironment({ artStyle2D })} disabled={!environment} />
        </section>
        <section>
          <h2>昼夜与天气</h2>
          <Segmented label="昼夜" choices={timeLabels} value={environment?.timeOfDay ?? scene.time} onChange={changeTime} disabled={!environment} />
          <Segmented label="天气" choices={weatherLabels} value={environment?.weather ?? 'clear'}
            onChange={weather => changeEnvironment({ weather })} disabled={!environment} />
        </section>
        <section>
          <h2>镜头取景</h2>
          <Segmented label="镜头预设" choices={cameraLabels} value={camera} onChange={preset => {
            if (preset === camera) runtime?.engine.setCameraPreset(preset)
            else setCamera(preset)
          }} />
        </section>
        <section>
          <h2>3D 点选微调</h2>
          {selected && selection ? (
            <>
              <div className="m1-selected">
                <div className="m1-selected-info">
                  <h3 title={selected.name}>{selected.name}</h3>
                  <span className="m1-category">{selected.category}</span>
                  <span className="m1-tier">Tier {selection.tier}</span>
                  <span className="m1-transform">{selected.rotationDeg}° · {selected.elevationMm} mm</span>
                </div>
                <figure className="m1-bake">
                  {baked?.key === bakeKey && baked?.url
                    ? <img src={baked.url} width="52" height="52" alt={`${selected.name}的自动烘焙顶视图`} />
                    : <span className="m1-bake-empty">{baked?.key === bakeKey ? '暂无烘焙' : '烘焙中…'}</span>}
                  <figcaption>2D 顶视烘焙</figcaption>
                </figure>
              </div>
              <div className="m1-nudge">
                <button className="m1-button" type="button" onClick={() => nudge('rotationDeg', -15)}>逆时针 -15°</button>
                <button className="m1-button" type="button" onClick={() => nudge('rotationDeg', 15)}>顺时针 +15°</button>
                <button className="m1-button" type="button" onClick={() => nudge('elevationMm', -100)}>降低 -100mm</button>
                <button className="m1-button" type="button" onClick={() => nudge('elevationMm', 100)}>抬高 +100mm</button>
              </div>
            </>
          ) : <p className="m1-empty">在 3D 场景中点击物件。</p>}
          <div className="m1-history">
            <button className="m1-button" type="button" aria-keyshortcuts="Control+Z" title="Ctrl+Z"
              disabled={!active?.session.canUndo()} onClick={() => history('undo')}>撤销</button>
            <button className="m1-button" type="button" aria-keyshortcuts="Control+Y" title="Ctrl+Y"
              disabled={!active?.session.canRedo()} onClick={() => history('redo')}>重做</button>
          </div>
        </section>
        <section>
          <h2>.glb 一等公民试摆</h2>
          <input type="file" accept=".glb" hidden ref={modelInput} onChange={placeModel} />
          <button type="button" className="m1-button m1-upload" disabled={!runtime || !view || scenePending || importBusy || !!drawError}
            onClick={() => modelInput.current?.click()}><Upload aria-hidden="true" />导入本地 .glb 试摆</button>
          {importMessage && <p className="m1-notice" role="status">{importMessage}</p>}
        </section>
      </aside>

      <div className="m1-feedback">
        {scenePending && <div className="m1-feedback-item" role="status">正在读取 {showcases[requestedScene].name}…</div>}
        {archiveError && <div className="m1-feedback-item" role="alert">
          {audience === 'gm' ? archiveError : '无法读取示例归档。'}
          <button className="m1-button" type="button" onClick={() => {
            setArchiveError(null)
            setArchiveAttempt(n => n + 1)
          }}>重试归档</button>
        </div>}
        {exportError && <div className="m1-feedback-item" role="alert">{exportError}</div>}
      </div>
      {view && (
        <div className="m1-status" aria-label="受众安全检查与实时 GPU 数据">
          <span className="m1-status-audience" data-audience={audience}>
            <span className="m1-view-dot" aria-hidden="true" />
            {audience === 'player'
              ? `玩家视图 · 公开房间 ${view.rooms.length}/${sceneRooms} · 隐藏暗门 ${hiddenDoors} · 实心遮罩 ${view.privacyMasks.length}`
              : `主持人视图 · 房间 ${view.rooms.length} · 未公开暗门 ${hiddenDoors}`}
          </span>
          {runtime && !drawError && <LiveStats key={`${view.sourceId}/${view.floor.id}/${audience}`} engine={runtime.engine} />}
        </div>
      )}
      {runtime && view && !drawError && <p className="m1-gestures">拖动旋转 <span>·</span> 滚轮缩放 <span>·</span> 右键平移</p>}
    </div>
  )
}
