import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ArtStyle2D, WorldDocumentV2 } from '@sceneweave/core'
import type { MiniaturePreset } from '@sceneweave/pack-miniatures'
import type { createMiniatureLibrary, createProjectStorage, MapArchiveScope, MapDirectoryImportV2, MapLinkV2, MapLocationV2, StoredMiniature } from '@sceneweave/storage'
import { projectReaderThreshold, readHomeMapDirectory, readHomeMiniatures, unpackInWorker, withPreparedProjectReader,
  type HomeMiniatureSummary, type MapDirectoryV2, type MapSummaryV2 } from '@sceneweave/storage/home-index'
import { StudioHome, type HomeGallery, type HomeTab } from './StudioHome.js'
import type { HomeActionError } from './studio-home-ui.js'
import { cacheStudioImport, lazyStudioView } from './studio-loading.js'
import type { WorkspaceSession } from './open-project.js'
import { downloadBlob } from './download-blob.js'
import type { DirectoryEdit } from './StudioMapDirectory.js'
import type { BlankMapSize, BlankStarterKey, StarterShowcaseKey, StudioAtlasProps, StudioBlueprintModalProps, StudioNewMapEntry } from './studio-types.js'
import { DEFAULT_CREATION_THEME, prefetchThreeThemePack, type CreationThemeId } from './pack-registry.js'
import { readShowcaseBytes, riversideShowcaseThemes, showcases, showcaseUrl, type ShowcaseProgress } from './studio-showcases.js'
import type { UnderlayMapDraft } from './underlay-import.js'
import type { UvttMap } from './uvtt-import.js'
import { applyUiTheme, readUiTheme, writeUiTheme, type UiTheme } from './ui-theme.js'
import './studio-home.css'
import type { StudioSaveStatus } from './StudioWorkspace.js'

const loadCore = cacheStudioImport(() => import('@sceneweave/core'))
const loadProjectTools = cacheStudioImport(() => import('./open-project.js'))
const loadStorage = cacheStudioImport(() => import('@sceneweave/storage'))
const loadMiniaturePack = cacheStudioImport(() => import('@sceneweave/pack-miniatures'))
const loadWorkspace = cacheStudioImport(() => import('./StudioWorkspace.js'))
const loadTokenWorkshop = cacheStudioImport(() => import('./miniatures/TokenWorkshop.js'))
const loadWorkspaceStyles = cacheStudioImport(() => import('./studio-workspace-styles.css'))
const loadTokenStyles = cacheStudioImport(() => import('./miniatures/miniatures.css'))
const loadNewMapModal = cacheStudioImport(() => import('./StudioNewMapModal.js'))
const loadGeneratorModal = cacheStudioImport(() => import('./StudioGeneratorModal.js'))
const loadDirectoryExport = cacheStudioImport(() => import('./StudioDirectoryExport.js'))
const loadUvttImport = cacheStudioImport(() => import('./StudioUvttImport.js'))
const loadAssetLibraryHome = cacheStudioImport(() => import('./StudioAssetLibraryHomeHost.js'))
const loadHomeBlueprintModal = cacheStudioImport(async () => {
  const [{ createBlankWorld }, { StudioBlueprintModal }] = await Promise.all([loadCore(), import('./StudioModals.js')])
  function HomeBlueprintDialog(props: Omit<StudioBlueprintModalProps, 'doc'>) {
    const [doc] = useState(() => createBlankWorld({ name: '导入蓝图' }))
    return <StudioBlueprintModal {...props} doc={doc} />
  }
  return { default: HomeBlueprintDialog }
})
const StudioWorkspace = lazyStudioView(async () => {
  const [{ StudioWorkspace }] = await Promise.all([loadWorkspace(), loadWorkspaceStyles()])
  return { default: StudioWorkspace }
})
const TokenWorkshop = lazyStudioView(async () => {
  const [workshop] = await Promise.all([loadTokenWorkshop(), loadTokenStyles()])
  return workshop
})
const StudioNewMapModal = lazy(loadNewMapModal)
const StudioNewTokenModal = lazy(async () => ({ default: (await import('./StudioTokenHome.js')).StudioNewTokenModal }))
const StudioGeneratorModal = lazy(loadGeneratorModal)
const StudioHomeBlueprintModal = lazy(loadHomeBlueprintModal)
const StudioDirectoryExport = lazy(loadDirectoryExport)
const StudioUvttImport = lazy(loadUvttImport)
const StudioAssetLibraryHomeHost = lazy(loadAssetLibraryHome)

function prefetchMaps() {
  void Promise.all([loadCore(), loadStorage(), loadWorkspace()]).catch(() => {})
}

// Begin module downloads alongside project validation. Only explicit 3D opens
// need a renderer before the workspace is mounted.
function prefetchWorkspace(startIn3D = false) {
  void Promise.all([loadCore(), loadStorage(), loadProjectTools(), StudioWorkspace.preload(),
    !startIn3D && import('@sceneweave/render-canvas2d').then(module => module.preparePlanWorker(document)),
    startIn3D && import('@sceneweave/render-three').then(module => module.prewarmViewportRenderer()),
    startIn3D && import('three')]).catch(() => {})
}

function prefetchTokens() {
  void Promise.all([loadCore(), loadStorage(), loadMiniaturePack(), loadTokenWorkshop()]).catch(() => {})
}

async function withMiniatureLibrary<T>(action: (library: ReturnType<typeof createMiniatureLibrary>) => Promise<T>) {
  const { createMiniatureLibrary } = await loadStorage()
  const library = createMiniatureLibrary()
  try { return await action(library) } finally { library.close() }
}

const saveDelayMs = 600
const cachedMapLimit = 2
const lastMapKey = 'sceneweave.last-opened-map.v2'
const autoResumeKey = 'sceneweave.v2.auto-resume'
const blankNames: Record<BlankStarterKey, string> = { outdoor: '空白野外', indoor: '空白室内' }

interface WorkshopOrigin {
  location: MapLocationV2
  preview?: WorkspaceSession
}

interface WorkspaceStart {
  workshopOrigin?: WorkshopOrigin
  returnToken?: StudioAtlasProps['returnToken']
  innPractice?: boolean
  startIn3D?: boolean
}
type Screen = { kind: 'home' } | (WorkspaceStart & {
  kind: 'workspace'; session: WorkspaceSession; arrival: MapLocationV2 | null
})
type HomeModal = { kind: 'new-map'; containerId: string | null; entry?: StudioNewMapEntry }
  | { kind: 'new-token' | 'generator' | 'blueprint' }
  | { kind: 'archive'; scope: MapArchiveScope; current?: WorldDocumentV2 }
  | { kind: 'uvtt'; source: UvttMap; name: string; containerId: string | null }

function shortcutScene(location: Pick<Location, 'search' | 'hash'>): StarterShowcaseKey | null {
  const hash = location.hash.slice(1)
  const key = new URLSearchParams(location.search).get('scene')
    ?? new URLSearchParams(hash.slice(hash.indexOf('?') + 1)).get('scene')
    ?? hash
  return showcases.find(scene => scene.key === key)?.key ?? null
}

const isTokenHash = (hash: string) => hash === '#tokens' || hash === '#tab=tokens'
const isAssetHash = (hash: string) => hash === '#assets' || hash === '#tab=assets'

function readHomeTab(): HomeTab {
  const { search, hash } = window.location
  const tab = new URLSearchParams(search).get('tab')
  if (tab === 'tokens' || (tab === null && isTokenHash(hash))) return 'tokens'
  if (tab === 'assets' || (tab === null && isAssetHash(hash))) return 'assets'
  return 'maps'
}

function writeHomeTab(tab: HomeTab, clearScene = false) {
  const url = new URL(window.location.href)
  if (tab === 'tokens' || tab === 'assets') url.searchParams.set('tab', tab)
  else url.searchParams.delete('tab')
  if (isTokenHash(url.hash) || isAssetHash(url.hash)) url.hash = ''
  if (clearScene) {
    url.searchParams.delete('scene')
    if (shortcutScene({ search: '', hash: url.hash })) url.hash = ''
  }
  window.history.replaceState(window.history.state, '', url)
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readLastMapId() {
  try { return localStorage.getItem(lastMapKey) } catch { return null }
}

function readAutoResume() {
  try { return localStorage.getItem(autoResumeKey) === 'true' } catch { return false }
}

function hasUnsavedChanges(active: WorkspaceSession) {
  return active.pending !== null || (active.saved ?? active.preview) !== active.store.getSnapshot()
}

function assertEmbeddedAssets(doc: WorldDocumentV2) {
  if (Object.values(doc.assets).some(asset => asset.dataUrl?.startsWith('blob:'))) {
    throw new Error('工程引用了临时素材地址。请导入内嵌素材的完整工程。')
  }
}

function freshProjectId() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
}

function copyProject(doc: WorldDocumentV2): WorldDocumentV2 {
  assertEmbeddedAssets(doc)
  return { ...doc, id: freshProjectId() }
}

type ShowcaseCache = Map<StarterShowcaseKey, Uint8Array<ArrayBuffer>>

// Small, bounded transfers can reach the validator before the workspace
// modules finish evaluating. The archive reader enforces all actual limits.
const earlyBytes = 1024 * 1024
async function readOpeningArchive(bytes: Uint8Array) {
  const limit = bytes.length <= earlyBytes ? earlyBytes : (await loadCore()).ARCHIVE_LIMITS.compressedBytes
  if (bytes.length > limit) throw new Error('Invalid project ZIP archive')
  const [entries, storage, tools] = await Promise.all([
    bytes.length < projectReaderThreshold ? undefined : unpackInWorker(bytes, limit),
    loadStorage(),
    loadProjectTools(),
  ])
  const archive = storage.readOpeningArchive(entries ?? bytes)
  return tools.openMapText(archive.text, archive.embedded)
}

export async function loadShowcase(key: StarterShowcaseKey, report?: (progress: ShowcaseProgress) => void,
  cache?: ShowcaseCache): Promise<WorldDocumentV2> {
  const name = showcases.find(scene => scene.key === key)!.title
  if (key === 'cyberpunk-hub') {
    const { createCyberpunkHubStarter } = await loadCore()
    return { ...createCyberpunkHubStarter(), name }
  }
  const riversideTheme = riversideShowcaseThemes[key]
  if (riversideTheme) {
    const { generateProceduralWorld } = await import('@sceneweave/generators')
    const doc = generateProceduralWorld({ name, archetype: 'street', packId: riversideTheme, size: 'medium', seed: 852,
      streetLayout: 'terraced', depth: 'detailed', timeOfDay: 'noon', weather: 'clear' })
    return { ...doc, environment: { ...doc.environment, stageMode: 'landscape' } }
  }
  const cached = cache?.get(key)
  return withPreparedProjectReader(async () => {
    if (cached) return readOpeningArchive(cached)
    report?.({ name, received: 0 })
    const request = new AbortController()
    try {
      const response = await fetch(showcaseUrl(key), { signal: request.signal })
      if (!response.ok) throw new Error(`样板下载失败（${response.status}）`)
      const length = Number(response.headers.get('Content-Length'))
      const bounded = !response.headers.get('Content-Encoding') && Number.isSafeInteger(length) && length > 0 && length <= earlyBytes
      const limit = bounded ? earlyBytes : (await loadCore()).ARCHIVE_LIMITS.compressedBytes
      const bytes = await readShowcaseBytes(response, limit, name, report)
      if (report && (typeof Worker === 'undefined' || bytes.length < projectReaderThreshold)) {
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      const doc = await readOpeningArchive(bytes)
      // Retain only validated, ready-to-download ZIPs. Each preview gets a fresh document.
      if (doc.name === name && bytes.length <= earlyBytes) cache?.set(key, bytes)
      return doc.name === name ? doc : (await loadCore()).copyWorldIdentity(doc, doc.id, name)
    } catch (error) {
      // A module can fail while fetch is still reporting progress.
      request.abort()
      throw error
    }
  }, cached?.length, 'archive')
}

async function withProjectLock<T>(id: string, action: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(`sceneweave-v2-project:${id}`, action) : action()
}

export function StudioApp() {
  const [uiTheme, setUiTheme] = useState(readUiTheme)
  useLayoutEffect(() => applyUiTheme(uiTheme), [uiTheme])

  function changeUiTheme(theme: UiTheme) {
    setUiTheme(theme)
    writeUiTheme(theme)
  }

  const [temporaryStorage, setTemporaryStorage] = useState(false)
  const storageRef = useRef<Promise<ReturnType<typeof createProjectStorage>> | undefined>(undefined)
  const getStorage = useCallback(() => {
    return storageRef.current ??= loadStorage()
      .then(async ({ createProjectStorage }) => {
        const storage = createProjectStorage()
        setTemporaryStorage(!await storage.usesIndexedDB())
        return storage
      })
      .catch(error => {
        storageRef.current = undefined
        throw error
      })
  }, [])
  const directoryStorage = useMemo(() => ({
    async listDirectory() { return (await getStorage()).listDirectory() },
    async loadProject(id: string) { return (await getStorage()).loadProject(id) },
  }), [getStorage])
  const [screen, setScreen] = useState<Screen>({ kind: 'home' })
  const [homeTab, setHomeTab] = useState(readHomeTab)
  const [gallery, setGallery] = useState<HomeGallery>({ category: '精选', cover3D: true })
  const [directory, setDirectory] = useState<MapDirectoryV2>({ maps: [], containers: [], links: [] })
  const [legacyDirectory, setLegacyDirectory] = useState(false)
  const [miniatures, setMiniatures] = useState<HomeMiniatureSummary[] | null>(null)
  const [miniatureRevision, setMiniatureRevision] = useState(0)
  const [containerId, setContainerId] = useState<string | null>(null)
  const [busyLabel, setBusyLabel] = useState<string | null>(null)
  const [download, setDownload] = useState<ShowcaseProgress | null>(null)
  const showcaseCache = useRef<ShowcaseCache>(new Map())
  const [homeError, setHomeError] = useState<HomeActionError | null>(null)
  const [atlasError, setAtlasError] = useState<string | null>(null)
  const [writeStatus, setSaveStatus] = useState<StudioSaveStatus>({ kind: 'saving' })
  // A completed in-memory write is usable for navigation, but cannot survive a reload.
  const saveStatus: StudioSaveStatus = temporaryStorage && writeStatus.kind === 'saved'
    ? { kind: 'temporary' } : writeStatus
  const [lastMapId, setLastMapId] = useState(readLastMapId)
  const [autoResume, setAutoResume] = useState(readAutoResume)
  const autoResumed = useRef(false)
  const [homeModal, setHomeModal] = useState<HomeModal | null>(null)
  const inOperation = useRef(false)
  const visitedShortcut = useRef<string | null>(null)
  const openedMaps = useRef(new Map<string, WorkspaceSession>())
  const session = screen.kind === 'workspace' ? screen.session : null
  const maps = directory.maps.filter(map => map.packId !== 'miniatures')
  const recentMap = maps.find(map => map.id === lastMapId) ?? maps[0]

  function changeAutoResume(enabled: boolean) {
    // Apply preference changes on the next startup.
    autoResumed.current = true
    setAutoResume(enabled)
    try { localStorage.setItem(autoResumeKey, String(enabled)) } catch { /* Storage may be disabled. */ }
  }

  const remember = useCallback((summary: MapSummaryV2) => {
    setDirectory(current => ({
      ...current, maps: [summary, ...current.maps.filter(map => map.id !== summary.id)]
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
    }))
  }, [])

  const refreshDirectory = useCallback(async () => {
    setDirectory(await directoryStorage.listDirectory())
    setLegacyDirectory(false)
  }, [directoryStorage])

  const trackLastMap = useCallback((id: string) => {
    setLastMapId(id)
    void storageRef.current?.then(async storage => {
      if (await storage.usesIndexedDB()) localStorage.setItem(lastMapKey, id)
    }).catch(() => { /* The directory can still provide the most recent map. */ })
  }, [])

  const flush = useCallback(async (active: WorkspaceSession, savePreview = false) => {
    if (active.conflict) return false
    try {
      while (hasUnsavedChanges(active) || (savePreview && active.preview)) {
        if (!active.pending) {
          const snapshot = active.store.getSnapshot()
          setSaveStatus({ kind: 'saving' })
          active.pending = withProjectLock(snapshot.id, async () => {
            const [storage, { ProjectSaveConflictError, saveEditorSnapshot }] = await Promise.all([getStorage(), loadStorage()])
            const firstSave = active.saved === null
            const summary = await saveEditorSnapshot(storage, snapshot, firstSave ? active.containerId : undefined, active.saved).catch(error => {
              if (error instanceof ProjectSaveConflictError && snapshot.packId !== 'miniatures') active.conflict = error.message
              throw error
            })
            active.containerId = summary.containerId
            active.saved = snapshot
            active.preview = null
            remember(summary)
            if (firstSave && snapshot.packId !== 'miniatures') trackLastMap(snapshot.id)
          }).finally(() => { active.pending = null })
        }
        await active.pending
      }
      setSaveStatus({ kind: active.preview ? 'preview' : 'saved' })
      return true
    } catch (error) {
      setSaveStatus({ kind: 'error', message: detail(error) })
      return false
    }
  }, [getStorage, remember, trackLastMap])

  useEffect(() => {
    if (!session) return
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      if (session.conflict) return
      if (!hasUnsavedChanges(session)) {
        setSaveStatus({ kind: session.preview ? 'preview' : 'saved' })
        return
      }
      setSaveStatus({ kind: 'saving' })
      timer = window.setTimeout(() => { void flush(session) }, saveDelayMs)
    }
    const unsubscribe = session.store.subscribe(schedule)
    const flushOnHide = () => {
      if (hasUnsavedChanges(session)) void flush(session)
    }
    window.addEventListener('pagehide', flushOnHide)
    schedule()
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      window.removeEventListener('pagehide', flushOnHide)
    }
  }, [flush, session])

  // Going home or switching maps keeps temporary projects in the same storage instance.
  const hasTemporaryWork = temporaryStorage && (directory.maps.length > 0 || directory.containers.length > 0)
  useEffect(() => {
    if (!session && !hasTemporaryWork) return
    const protectUnsaved = (event: BeforeUnloadEvent) => {
      if (!hasTemporaryWork && (!session || !hasUnsavedChanges(session))) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', protectUnsaved)
    return () => window.removeEventListener('beforeunload', protectUnsaved)
  }, [session, hasTemporaryWork])

  const readDirectoryIndex = useCallback(async (signal: AbortSignal) => {
    try {
      const index = await readHomeMapDirectory()
      if (signal.aborted) return
      if ('needsFullStorage' in index) setLegacyDirectory(true)
      else setDirectory(index)
    } catch (error) {
      if (!signal.aborted) setHomeError({ message: `无法读取本地工程 · ${detail(error)}`,
        retry: () => { setHomeError(null); void readDirectoryIndex(signal) } })
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void readDirectoryIndex(controller.signal)
    return () => controller.abort()
  }, [readDirectoryIndex])

  useEffect(() => {
    if (session || homeTab !== 'tokens') return
    let cancelled = false
    void readHomeMiniatures().then(rows => {
      if (!cancelled) setMiniatures(rows)
    })
    return () => { cancelled = true }
  }, [homeTab, miniatureRevision, session])

  const makeSession = useCallback(async (doc: WorldDocumentV2, saved: boolean, containerId: string | null,
    preview = false, startIn3D = false) => {
    const { makeWorkspaceSession } = await loadProjectTools()
    return makeWorkspaceSession(doc, saved, containerId, saved ? openedMaps.current.get(doc.id) : undefined, preview, startIn3D)
  }, [])

  const activate = useCallback((next: WorkspaceSession, arrival: MapLocationV2 | null = null,
    options?: WorkspaceStart) => {
    const doc = next.store.getSnapshot()
    if (doc.packId !== 'miniatures' && !next.preview) {
      const cache = openedMaps.current
      cache.delete(doc.id)
      cache.set(doc.id, next)
      const oldest = cache.keys().next().value
      if (oldest !== undefined && cache.size > cachedMapLimit) cache.delete(oldest)
      if (next.saved) trackLastMap(doc.id)
    }
    setSaveStatus({ kind: next.preview ? 'preview' : next.saved === doc ? 'saved' : 'saving' })
    setScreen({ kind: 'workspace', session: next, arrival, ...options })
    setAtlasError(null)
    setHomeModal(null)
  }, [trackLastMap])

  const open = useCallback(async (doc: WorldDocumentV2, options: WorkspaceStart & {
    saved?: boolean; preview?: boolean; previous?: WorkspaceSession; containerId?: string | null
  } = {}) => {
    if (options.startIn3D) void prefetchThreeThemePack(doc.packId).catch(() => {})
    const next = await makeSession(doc, options.saved === true, options.containerId ?? null, options.preview, options.startIn3D)
    if (options.previous && !(await flush(options.previous))) return
    setBusyLabel(doc.packId === 'miniatures' ? '正在打开棋子工坊…' : '正在打开工作区…')
    activate(next, null, { workshopOrigin: options.workshopOrigin, innPractice: options.innPractice, startIn3D: options.startIn3D })
  }, [activate, flush, makeSession])

  const runTask = useCallback(async (label: string, action: () => void | Promise<void>) => {
    if (inOperation.current) return
    inOperation.current = true
    setBusyLabel(label)
    try {
      await action()
    } finally {
      setBusyLabel(null)
      setDownload(null)
      inOperation.current = false
    }
  }, [])

  const runHomeTask = useCallback(function startHomeTask(label: string, action: () => void | Promise<void>) {
    void runTask(label, async () => {
      setHomeError(null)
      try {
        await action()
      } catch (error) {
        setHomeError({ message: detail(error), retry: () => startHomeTask(label, action) })
      }
    })
  }, [runTask])

  function runDirectoryTask(label: string, change: () => Promise<void>) {
    let committed = false
    runHomeTask(label, async () => {
      if (!committed) {
        await change()
        committed = true
      }
      await refreshDirectory()
    })
  }

  function runWorkspaceTask(label: string, action: () => void | Promise<void>) {
    void runTask(label, async () => {
      setAtlasError(null)
      try { await action() } catch (error) { setAtlasError(detail(error)) }
    })
  }

  const prepareShowcase = useCallback((key: StarterShowcaseKey, action: (doc: WorldDocumentV2) => Promise<void>) => {
    const label = key === 'cyberpunk-hub' || riversideShowcaseThemes[key] ? '正在生成示范场景…'
      : showcaseCache.current.has(key) ? '正在读取示范场景…' : '正在下载示范场景…'
    runHomeTask(label, async () => {
      const doc = await loadShowcase(key, progress => {
        setDownload(progress)
        if (progress.complete) setBusyLabel('正在读取示范场景…')
      }, showcaseCache.current)
      await action(doc)
    })
  }, [runHomeTask])

  const openShowcase = useCallback((key: StarterShowcaseKey, startIn3D = false, containerId: string | null = null) => {
    prepareShowcase(key, async doc => {
      setBusyLabel('正在打开工作区…')
      assertEmbeddedAssets(doc)
      const { copyWorldIdentity } = await loadCore()
      await open(copyWorldIdentity(doc, freshProjectId(), doc.name), { containerId, startIn3D, preview: true })
    })
    prefetchWorkspace(startIn3D)
  }, [open, prepareShowcase])

  function createBlankMap(theme: BlankStarterKey, size: BlankMapSize, packId: CreationThemeId, containerId: string | null, artStyle2D?: ArtStyle2D) {
    runHomeTask('正在加载地图引擎…', async () => {
      const { createBlankMapProject } = await loadCore()
      const doc = createBlankMapProject({ ...size, theme, packId, ...(artStyle2D ? { artStyle2D } : {}), name: blankNames[theme] })
      await open(copyProject(doc), { containerId })
    })
  }

  function createMapFromUnderlay(input: UnderlayMapDraft, containerId: string | null, innPractice = false) {
    runHomeTask('正在创建描图地图…', async () => {
      const { createBlankWorld, WorldStore } = await loadCore()
      const { size, asset, underlay } = input
      const doc = copyProject(createBlankWorld({ ...size, theme: 'indoor', name: innPractice ? '河畔旅店' : '描图地图' }))
      const floor = doc.floors[0]
      const draft = new WorldStore(doc)
      if (!draft.upsertAsset(asset) || !draft.setFloorUnderlay(floor.id, underlay)) {
        throw new Error('无法将底图加入工程。')
      }
      await open(draft.getSnapshot(), { containerId, innPractice })
    })
  }

  async function newMiniature(preset: MiniaturePreset, options: {
    previous?: WorkspaceSession; workshopOrigin?: WorkshopOrigin; skin?: File
  } = {}) {
    const [{ createBlankWorld, MINIATURE_ID }, { createMiniature, miniatureNames }] = await Promise.all([
      loadCore(), loadMiniaturePack(),
    ])
    const name = options.skin?.name.replace(/\.png$/i, '').trim().slice(0, 100).trim() || miniatureNames[preset]
    const doc = copyProject(createBlankWorld({ name }))
    const design = createMiniature(preset)
    if (design.playerSkin) {
      const { loadSampleSkin, readPlayerSkin } = await import('./miniatures/player-skin.js')
      if (options.skin) setBusyLabel('正在校验 MC 皮肤…')
      const asset = options.skin
        ? await readPlayerSkin(options.skin, design.playerSkin.assetId)
        : await loadSampleSkin(design.playerSkin.arms, design.playerSkin.assetId)
      if (options.skin) design.playerSkin.sample = false
      doc.assets[asset.id] = asset
    }
    await open({ ...doc, packId: 'miniatures', extensions: { [MINIATURE_ID]: design } }, options)
  }

  async function openMiniatureCopy(row: StoredMiniature, previous?: WorkspaceSession, workshopOrigin?: WorkshopOrigin) {
    const { createBlankWorld, MINIATURE_ID } = await loadCore()
    const doc = copyProject(createBlankWorld({ name: row.name }))
    await open({ ...doc, packId: 'miniatures', assets: row.sourceAssets, extensions: { [MINIATURE_ID]: row.design } },
      { previous, workshopOrigin })
  }

  useEffect(() => {
    if (session) return
    const syncLocation = () => {
      setHomeTab(readHomeTab())
      const { location } = window
      if (visitedShortcut.current === location.href || inOperation.current) return
      visitedShortcut.current = location.href
      const key = shortcutScene(location)
      if (key) openShowcase(key)
    }
    syncLocation()
    window.addEventListener('hashchange', syncLocation)
    window.addEventListener('popstate', syncLocation)
    return () => {
      window.removeEventListener('hashchange', syncLocation)
      window.removeEventListener('popstate', syncLocation)
    }
  }, [openShowcase, session])

  function changeHomeTab(tab: HomeTab) {
    writeHomeTab(tab)
    setHomeTab(tab)
  }

  function openHomeModal(modal: HomeModal, label: string, load: () => Promise<unknown>) {
    runHomeTask(label, async () => {
      await load()
      setHomeModal(modal)
    })
  }

  function openNewMap(target: string | null) {
    openHomeModal({ kind: 'new-map', containerId: target }, '正在打开新建地图…', loadNewMapModal)
    prefetchMaps()
  }

  function openInnPractice() {
    openHomeModal({ kind: 'new-map', containerId: null, entry: { kind: 'practice' } }, '正在打开制图练习…', loadNewMapModal)
    prefetchMaps()
  }

  function openNewToken() {
    setHomeError(null)
    setHomeModal({ kind: 'new-token' })
    prefetchTokens()
  }

  function closeHomeModal() {
    setHomeError(null)
    setHomeModal(null)
  }

  function selectTokenPreset(preset: MiniaturePreset) {
    runHomeTask('正在加载棋子工坊…', () => newMiniature(preset))
  }

  const openStoredMap = useCallback(async (id: string, active?: WorkspaceSession) => {
    if (directory.maps.some(map => map.id === id && map.packId !== 'miniatures')) prefetchWorkspace()
    const doc = await withPreparedProjectReader(() => directoryStorage.loadProject(id))
    if (!doc || (active && doc.packId === 'miniatures')) throw new Error('找不到这张本地地图。')
    const next = await makeSession(doc, true, directory.maps.find(map => map.id === id)?.containerId ?? null)
    if (active && !(await flush(active))) return
    setBusyLabel(doc.packId === 'miniatures' ? '正在打开棋子工坊…' : '正在打开工作区…')
    activate(next)
  }, [activate, directory.maps, directoryStorage, flush, makeSession])

  useEffect(() => {
    if (session || !autoResume || autoResumed.current || inOperation.current || busyLabel || homeModal
      || homeTab !== 'maps' || shortcutScene(window.location) || !recentMap) return
    autoResumed.current = true
    runHomeTask('正在恢复上次地图…', () => openStoredMap(recentMap.id))
  }, [autoResume, busyLabel, homeModal, homeTab, openStoredMap, recentMap, runHomeTask, session])

  async function followMapLink(active: WorkspaceSession, linkId: string) {
    const [storage, { resolveMapLocation }] = await Promise.all([getStorage(), loadStorage()])
    const link = await storage.loadMapLink(linkId)
    if (!link) throw new Error('找不到此入口。')
    const activeId = active.store.getSnapshot().id
    const outgoing = link.source.mapId === activeId
    const origin = outgoing ? link.source : link.bidirectional && link.target?.mapId === activeId ? link.target : null
    const destination = outgoing ? link.target : link.source
    if (!origin) throw new Error('此入口不在当前地图。')
    if (!destination) throw new Error('此入口尚未关联目标。')
    const target = await withPreparedProjectReader(() => storage.loadProject(destination.mapId))
    const arrival = target && target.packId !== 'miniatures' && resolveMapLocation(target, destination)
    if (!target || !arrival) throw new Error('找不到入口关联的地图、楼层或落点。')
    const next = await makeSession(target, true, directory.maps.find(map => map.id === target.id)?.containerId ?? null)
    if (!(await flush(active))) return
    if (!resolveMapLocation(active.store.getSnapshot(), origin)) throw new Error('找不到当前楼层上的入口。')
    activate(next, arrival)
  }

  function saveMapLink(active: WorkspaceSession, link: MapLinkV2) {
    runWorkspaceTask('正在保存入口…', async () => {
      if (link.source.mapId !== active.store.getSnapshot().id) throw new Error('请返回入口的来源地图编辑。')
      if (!(await flush(active, true))) return
      const storage = await getStorage()
      await storage.putMapLink(link)
      await refreshDirectory()
    })
  }

  function editDirectory(edit: DirectoryEdit) {
    runDirectoryTask('正在保存目录…', async () => {
      const storage = await getStorage()
      switch (edit.kind) {
        case 'create-container': await storage.createContainer(edit.containerKind, edit.name, edit.parentId); break
        case 'rename-container': await storage.renameContainer(edit.id, edit.name); break
        case 'move-container': await storage.moveContainer(edit.id, edit.parentId); break
        case 'delete-container':
          try {
            await storage.deleteContainer(edit.id)
          } catch (error) {
            await refreshDirectory().catch(() => {})
            throw error
          }
          return
        case 'move-map': await storage.moveProject(edit.id, edit.containerId); break
        case 'rename-map': {
          await withProjectLock(edit.id, () => storage.renameProject(edit.id, edit.name))
          const cached = openedMaps.current.get(edit.id)
          if (cached?.saved) {
            const { sameJsonValue } = await loadCore()
            const renamed = await storage.loadProject(edit.id)
            if (sameJsonValue({ ...cached.saved, name: edit.name }, renamed)) {
              cached.store.setName(edit.name)
              cached.saved = cached.store.getSnapshot()
            } else {
              openedMaps.current.delete(edit.id)
            }
          }
          break
        }
      }
    })
  }

  function duplicateProject(id: string, label: string) {
    runDirectoryTask(`正在复制${label}…`, async () => {
      const name = directory.maps.find(map => map.id === id)?.name
      const storage = await getStorage()
      if (!(await storage.duplicateProject(id, name && `${name} · 副本`))) throw new Error(`找不到要复制的${label}。`)
    })
  }

  function deleteProject(id: string, incoming: readonly MapLinkV2[]) {
    runDirectoryTask('正在删除本地副本…', async () => {
      const storage = await getStorage()
      try {
        await withProjectLock(id, () => storage.deleteProject(id, incoming))
        openedMaps.current.delete(id)
      } catch (error) {
        await refreshDirectory().catch(() => {})
        throw error
      }
    })
  }

  function openSavedMiniature(id: string) {
    runHomeTask('正在读取棋子副本…', async () => {
      const miniature = await withMiniatureLibrary(library => library.getMiniature(id))
      if (!miniature) throw new Error('找不到这枚已收藏的棋子。')
      await openMiniatureCopy(miniature)
    })
  }

  function editSavedMiniature(label: string, change: (library: ReturnType<typeof createMiniatureLibrary>) => Promise<unknown>) {
    runHomeTask(label, async () => {
      const result = await withMiniatureLibrary(change)
      setMiniatureRevision(revision => revision + 1)
      if (!result) throw new Error('这枚棋子已从个人棋子库移除。')
    })
  }

  function importFile(file: File, target: string | null, fromTokens = false) {
    const filename = file.name.toLowerCase()
    if (fromTokens && filename.endsWith('.png')) {
      runHomeTask('正在加载棋子工坊…', () => newMiniature('blockPlayer', { skin: file }))
      return
    }
    if (!fromTokens && (/\.(?:png|jpe?g|webp)$/.test(filename) || /^image\/(?:png|jpeg|webp)$/i.test(file.type))) {
      runHomeTask('正在读取底图…', async () => {
        const [{ readUnderlayImage }] = await Promise.all([import('./underlay-import.js'), loadNewMapModal()])
        const image = await readUnderlayImage(file)
        setHomeModal({ kind: 'new-map', containerId: target, entry: { kind: 'image', reference: { image, fileName: file.name } } })
      })
      return
    }
    if (!fromTokens && /\.(?:dd2vtt|uvtt|df2vtt)$/.test(filename)) {
      runHomeTask('正在读取 Universal VTT 地图…', async () => {
        const [{ readUvttMap }] = await Promise.all([import('./uvtt-import.js'), loadUvttImport()])
        const source = await readUvttMap(file)
        const name = file.name.replace(/\.[^.]+$/, '').trim() || 'Universal VTT 地图'
        setHomeModal({ kind: 'uvtt', source, name, containerId: target })
      })
      return
    }
    if (!fromTokens && filename.endsWith('.zip') && !filename.endsWith('.sceneweave2.zip')) {
      runDirectoryTask('正在导入地图目录…', async () => {
        if (filename.endsWith('.sceneweave-player.zip')) throw new Error('请解压玩家地图包查看其中的战术图。')
        const [bytes, { importMapArchive }] = await Promise.all([loadProjectTools().then(tools => tools.readArchiveBytes(file)), loadStorage()])
        const batch = importMapArchive(bytes)
        const folderImport: MapDirectoryImportV2 = target === null ? batch : {
          ...batch,
          containers: batch.containers.map(node => node.parentId === null
            ? { ...node, kind: 'group', parentId: target } : node),
          maps: batch.maps.map(map => ({ ...map, containerId: map.containerId ?? target })),
        }
        const storage = await getStorage()
        await storage.importDirectory(folderImport)
        setContainerId(target ?? folderImport.containers.find(node => node.parentId === null)?.id ?? null)
      })
      return
    }

    let next: WorkspaceSession | undefined
    runHomeTask('正在导入工程…', async () => {
      if (!next) {
        const archive = filename.endsWith('.sceneweave2.zip')
        const imported = await withPreparedProjectReader(async () => {
          void loadStorage().catch(() => {})
          if (archive) {
            if (file.size >= projectReaderThreshold && file.size <= earlyBytes) return readOpeningArchive(new Uint8Array(await file.arrayBuffer()))
            return readOpeningArchive(await (await loadProjectTools()).readArchiveBytes(file))
          }
          if (filename.endsWith('.json')) {
            // Large raw documents still need off-thread JSON parsing and
            // validation. Only the archive reader starts from binary entries.
            const text = await file.text()
            if (text.length >= projectReaderThreshold) return (await loadStorage()).readProjectJsonV2(text)
            return (await loadProjectTools()).openMapText(text)
          }
          return (await loadProjectTools()).readProjectFile(file)
        }, file.size, archive ? 'archive' : 'document')
        assertEmbeddedAssets(imported)
        const storage = await getStorage()
        const projects = await storage.listProjects()
        const doc = projects.some(map => map.id === imported.id)
          ? (await loadCore()).copyWorldIdentity(imported, freshProjectId(), imported.name) : imported
        const session = await makeSession(doc, true, target)
        await storage.importDirectory({ maps: [{ doc, containerId: session.containerId }], containers: [], links: [] })
        next = session
      }
      await refreshDirectory()
      activate(next)
    })
  }

  const archiveScope = homeModal?.kind === 'archive' ? homeModal.scope : null
  const archiveDoc = homeModal?.kind === 'archive' ? homeModal.current : undefined
  const archiveStorage = useMemo(() => archiveDoc ? {
    async listDirectory() {
      const [index, { makeMapSummary }] = await Promise.all([directoryStorage.listDirectory(), loadStorage()])
      const summary = makeMapSummary(archiveDoc, null)
      return { ...index, maps: [summary, ...index.maps.filter(map => map.id !== archiveDoc.id)] }
    },
    async loadProject(id: string) { return id === archiveDoc.id ? archiveDoc : directoryStorage.loadProject(id) },
  } : directoryStorage, [archiveDoc, directoryStorage])
  const archiveMapId = archiveScope?.kind === 'container' ? undefined : archiveScope?.mapId
  const archiveDialog = archiveScope && <Suspense fallback={<p className="sw-busy" role="status">正在打开导出…</p>}>
    <StudioDirectoryExport storage={archiveStorage} scope={archiveScope} onClose={closeHomeModal}
      floors={archiveDoc?.floors ?? directory.maps.find(map => map.id === archiveMapId)?.floors ?? []} />
  </Suspense>

  if (session) {
    const origin = screen.kind === 'workspace' ? screen.workshopOrigin : undefined
    const isMiniature = session.store.getSnapshot().packId === 'miniatures'
    const goHome = (discardConflict: boolean) => runHomeTask('正在返回首页…', async () => {
      autoResumed.current = true
      if (discardConflict || await flush(session)) {
        if (discardConflict) openedMaps.current.delete(session.store.getSnapshot().id)
        const tab = isMiniature ? 'tokens' : 'maps'
        writeHomeTab(tab, true)
        setHomeTab(tab)
        if (!isMiniature) setContainerId(session.containerId)
        setHomeModal(null)
        setScreen({ kind: 'home' })
        await refreshDirectory()
      }
    })
    const leave = () => goHome(false)
    if (isMiniature) return <TokenWorkshop key={session.store.getSnapshot().id}
        loading="正在加载棋子工坊…" onBack={leave} store={session.store} saveStatus={saveStatus} busyLabel={busyLabel}
        onHome={leave} onRetrySave={() => { void flush(session) }}
        onOpenSaved={row => runTask('正在打开棋子副本…', () => openMiniatureCopy(row, session, origin))}
        onReturnMap={origin && (token => runTask('正在返回地图…', async () => {
          if (!(await flush(session))) return
          const { location: originalLocation } = origin
          const preview = origin.preview?.preview ? origin.preview : undefined
          const doc = preview?.store.getSnapshot() ?? await directoryStorage.loadProject(originalLocation.mapId)
          if (!doc || doc.packId === 'miniatures') throw new Error('原地图已移除，棋子工程已保存在本地。')
          const next = preview ?? await makeSession(doc, true, directory.maps.find(map => map.id === doc.id)?.containerId ?? null)
          const location = doc.floors.some(floor => floor.id === originalLocation.floorId) ? originalLocation : null
          activate(next, location, { returnToken: token })
        }))}
        onNew={preset => runTask('正在新建棋子…', () => newMiniature(preset, { previous: session, workshopOrigin: origin }))} />
    const activeId = session.store.getSnapshot().id
    function saveConflictCopy(active: WorkspaceSession) {
      void runTask('正在另存工程…', async () => {
        try {
          const [storage, { WorldStore }] = await Promise.all([getStorage(), loadCore()])
          const original = active.store.getSnapshot()
          const copy = copyProject({ ...original, name: `${original.name} · 副本` })
          const copiedStore = new WorldStore(copy, { expandFloorBounds: true })
          const saved = copiedStore.getSnapshot()
          const summary = await storage.saveProject(saved, null, null)
          const latest = active.store.getSnapshot()
          const store = latest === original ? copiedStore
            : new WorldStore({ ...latest, id: copy.id, name: `${latest.name} · 副本` }, { expandFloorBounds: true })
          remember(summary)
          openedMaps.current.delete(original.id)
          activate({ store, saved, pending: null, preview: null, containerId: summary.containerId }, null,
            { innPractice: screen.kind === 'workspace' && screen.innPractice, startIn3D: screen.kind === 'workspace' && screen.startIn3D })
        } catch (error) {
          setSaveStatus({ kind: 'error', message: `${active.conflict} 另存失败 · ${detail(error)}` })
        }
      })
    }
    const atlas: StudioAtlasProps = {
      maps: directory.maps.filter(map => map.packId !== 'miniatures'),
      links: directory.links,
      arrival: screen.kind === 'workspace' ? screen.arrival : null,
      busy: Boolean(busyLabel),
      error: atlasError,
      onOpenMap: id => {
        if (id !== activeId) runWorkspaceTask('正在打开地图…', () => openStoredMap(id, session))
      },
      onFollowLink: id => runWorkspaceTask('正在前往关联地图…', () => followMapLink(session, id)),
      onSaveLink: link => saveMapLink(session, link),
      onDeleteLink: id => runWorkspaceTask('正在移除入口…', async () => {
        const storage = await getStorage()
        await storage.deleteMapLink(id)
        await refreshDirectory()
      }),
      onPreviewMap: directoryStorage.loadProject,
      loadLinks: async () => (await directoryStorage.listDirectory()).links,
      onOpenWorkshop: (location, item) => {
        const workshopOrigin = { location, preview: session.preview ? session : undefined }
        return runTask('正在打开棋子工坊…', () => item
          ? openMiniatureCopy(item, session, workshopOrigin) : newMiniature('crawler', { previous: session, workshopOrigin }))
      },
      returnToken: screen.kind === 'workspace' ? screen.returnToken : undefined,
      onSaveAssemblyMap: async doc => {
        // Splitting off a building must never overwrite an existing map, even in another tab.
        const storage = await getStorage()
        await storage.importDirectory({ maps: [{ doc, containerId: session.containerId }], containers: [], links: [] })
        await refreshDirectory()
      },
      onExportScope: scope => runWorkspaceTask('正在准备导出…', async () => {
        await loadDirectoryExport()
        setHomeModal({ kind: 'archive', scope, current: session.store.getSnapshot() })
      }),
    }
    return <>
      <StudioWorkspace key={activeId} loading="正在打开工作区…" onBack={leave} store={session.store} saveStatus={saveStatus} atlas={atlas}
        uiTheme={uiTheme} onChangeUiTheme={changeUiTheme}
        innPractice={screen.kind === 'workspace' && screen.innPractice}
        startIn3D={screen.kind === 'workspace' && screen.startIn3D}
        onHome={leave} onRetrySave={() => { void flush(session) }}
        saveConflict={Boolean(session.conflict)} onSaveCopy={() => saveConflictCopy(session)}
        onExitAfterConflict={() => {
          if (!inOperation.current && window.confirm('放弃本页尚未保存的修改并返回首页？另一窗口保存的工程会保留。')) goHome(true)
        }} />
      {archiveDialog}
    </>
  }

  return <>
    <StudioHome tab={homeTab} gallery={gallery} onChangeGallery={setGallery}
      uiTheme={uiTheme} onChangeUiTheme={changeUiTheme} autoResume={autoResume} onChangeAutoResume={changeAutoResume}
      temporaryStorage={temporaryStorage} onChangeTab={changeHomeTab} directory={{
      directory, containerId, onChangeContainer: setContainerId, onEdit: editDirectory,
      onOpenMap: id => runHomeTask('正在读取本地地图…', () => openStoredMap(id)),
      onDuplicateMap: id => duplicateProject(id, '地图'),
      onDeleteMap: deleteProject,
      onExportScope: scope => openHomeModal({ kind: 'archive', scope }, '正在打开导出…', loadDirectoryExport),
    }} tokens={{
      miniatures,
      onOpenNew: openNewToken, onSelectPreset: selectTokenPreset,
      onImportFile: file => importFile(file, null, true),
      onOpenMiniature: openSavedMiniature,
      onRenameMiniature: (id, name) => editSavedMiniature('正在重命名棋子…', library => library.renameMiniature(id, name)),
      onDeleteMiniature: id => editSavedMiniature('正在删除棋子…', library => library.deleteMiniature(id)),
      onOpenDraft: id => runHomeTask('正在读取棋子草稿…', () => openStoredMap(id)),
      onDuplicateDraft: id => duplicateProject(id, '草稿'),
      onRenameDraft: (id, name) => editDirectory({ kind: 'rename-map', id, name }),
      onDeleteDraft: id => deleteProject(id, []),
    }} busyLabel={busyLabel} download={download} error={homeError} modalOpen={homeModal !== null} prefetchMaps={prefetchMaps} prefetchTokens={prefetchTokens}
      onReadLegacyDirectory={legacyDirectory ? () => runHomeTask('正在读取旧版工程…', refreshDirectory) : undefined}
      onOpenNewMap={openNewMap} onOpenInnPractice={openInnPractice} recentMap={recentMap}
      onOpenShowcase={openShowcase}
      onDownloadShowcase={key => prepareShowcase(key, async doc => {
        setBusyLabel('正在打包工程…')
        const bytes = showcaseCache.current.get(key) ?? new Uint8Array((await loadStorage()).exportProjectArchiveV2(doc))
        downloadBlob(new Blob([bytes], { type: 'application/zip' }), `${doc.name}.sceneweave2.zip`)
      })}
      onImportMapFile={importFile}
      onOpenGenerator={() => openHomeModal({ kind: 'generator' }, '正在打开生成器…', loadGeneratorModal)}
      onOpenBlueprintImport={() => openHomeModal({ kind: 'blueprint' }, '正在打开蓝图…', loadHomeBlueprintModal)}
      assetsSlot={homeTab === 'assets' ? (
        <Suspense fallback={<p className="sw-muted" role="status">正在加载素材库…</p>}>
          <StudioAssetLibraryHomeHost />
        </Suspense>
      ) : null} />
    {homeModal?.kind === 'new-token' && <Suspense fallback={<p className="sw-busy" role="status">正在打开新建棋子…</p>}>
      <StudioNewTokenModal busyLabel={busyLabel} error={homeError} onClose={closeHomeModal} onSelect={selectTokenPreset} />
    </Suspense>}
    {homeModal?.kind === 'new-map' && <Suspense fallback={<p className="sw-busy" role="status">正在打开新建地图…</p>}>
      <StudioNewMapModal entry={homeModal.entry} busyLabel={busyLabel} download={download} error={homeError} onClose={closeHomeModal}
        onCreateBlank={(theme, size, packId, artStyle2D) => createBlankMap(theme, size, packId, homeModal.containerId, artStyle2D)}
        onCreateFromUnderlay={draft => createMapFromUnderlay(draft, homeModal.containerId)}
        onStartInn={(size, draft) => {
          const containerId = homeModal.containerId
          if (draft) createMapFromUnderlay(draft, containerId, true)
          else runHomeTask('正在新建旅店…', async () => {
            const { createBlankWorld } = await loadCore()
            await open(copyProject(createBlankWorld({ ...size, theme: 'indoor', name: '河畔旅店' })), { containerId, innPractice: true })
          })
        }}
        onOpenShowcase={(key, startIn3D) => openShowcase(key, startIn3D, homeModal.containerId)} />
    </Suspense>}
    {homeModal?.kind === 'generator' && <Suspense fallback={<p className="sw-busy" role="status">正在打开生成器…</p>}>
      <StudioGeneratorModal packId={DEFAULT_CREATION_THEME} onClose={closeHomeModal}
        onApply={(doc, startIn3D) => {
          closeHomeModal()
          runHomeTask('正在打开生成地图…', () => open(copyProject(doc), { startIn3D }))
        }} />
    </Suspense>}
    {homeModal?.kind === 'blueprint' && <Suspense fallback={<p className="sw-busy" role="status">正在打开蓝图…</p>}>
      <StudioHomeBlueprintModal open onClose={closeHomeModal}
        onApplyBlueprint={doc => {
          closeHomeModal()
          runHomeTask('正在打开蓝图…', () => open(copyProject(doc)))
        }} />
    </Suspense>}
    {homeModal?.kind === 'uvtt' && <Suspense fallback={<p className="sw-busy" role="status">正在打开 UVTT 导入…</p>}>
      <StudioUvttImport source={homeModal.source} name={homeModal.name} busyLabel={busyLabel} error={homeError}
        onClose={closeHomeModal}
        onApply={options => runHomeTask('正在导入地图…', async () => {
          const { buildWorldFromUvtt } = await import('./uvtt-import.js')
          await open(copyProject(buildWorldFromUvtt(homeModal.source, options)), { containerId: homeModal.containerId })
        })} />
    </Suspense>}
    {archiveDialog}
  </>
}
