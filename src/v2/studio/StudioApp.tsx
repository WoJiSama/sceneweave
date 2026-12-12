import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createBlankWorld, createCyberpunkHubStarter, ExtensionRegistry, MINIATURE_ID, parseWorldBlueprint, tokenDescriptor, WorldStore, type WorldDocumentV2 } from '@sceneweave/core'
import type { MiniaturePreset } from '@sceneweave/pack-miniatures'
import { createProjectStorage, importProjectArchiveV2, type ProjectSummaryV2 } from '@sceneweave/storage'
import { StudioHome } from './StudioHome.js'
import type { BlankStarterKey, StarterShowcaseKey } from './studio-types.js'
import './studio.css'
import type { StudioSaveStatus } from './StudioWorkspace.js'

const StudioWorkspace = lazy(async () => ({ default: (await import('./StudioWorkspace.js')).StudioWorkspace }))
const TokenWorkshop = lazy(() => import('./miniatures/TokenWorkshop.js'))
const StudioGeneratorModal = lazy(() => import('./StudioGeneratorModal.js'))
const StudioBlueprintModal = lazy(async () => ({ default: (await import('./StudioModals.js')).StudioBlueprintModal }))
const saveDelayMs = 600
const blankNames: Record<BlankStarterKey, string> = { outdoor: '空白野外', indoor: '空白室内', cyberpunk: '工业场景' }
const showcaseNames: Record<StarterShowcaseKey, string> = {
  fantasy: '余烬酒馆与旅舍', wilderness: '溪岸巡林补给站', ruins: '旧墓库', 'cyberpunk-hub': '冷媒转运枢纽',
}

interface WorkspaceSession {
  store: WorldStore
  saved: WorldDocumentV2 | null
  pending: Promise<void> | null
}

type Screen = { kind: 'home' } | { kind: 'workspace'; session: WorkspaceSession }

function shortcutScene(location: Location): StarterShowcaseKey | null {
  const hash = location.hash.slice(1)
  const key = new URLSearchParams(location.search).get('scene')
    ?? new URLSearchParams(hash.slice(hash.indexOf('?') + 1)).get('scene')
    ?? hash
  return Object.hasOwn(showcaseNames, key) ? key as StarterShowcaseKey : null
}

function clearShortcut() {
  const url = new URL(window.location.href)
  url.searchParams.delete('scene')
  url.hash = ''
  window.history.replaceState(window.history.state, '', url)
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function copyProject(doc: WorldDocumentV2): WorldDocumentV2 {
  if (Object.values(doc.assets).some(asset => asset.dataUrl?.startsWith('blob:'))) {
    throw new Error('工程引用了临时素材地址。请导入内嵌素材的完整工程。')
  }
  const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  return { ...doc, id }
}

export async function loadShowcase(key: StarterShowcaseKey): Promise<WorldDocumentV2> {
  if (key === 'cyberpunk-hub') return { ...createCyberpunkHubStarter(), name: showcaseNames[key] }
  const response = await fetch(`${import.meta.env.BASE_URL}assets/home-scenes/projects/${key}.sceneweave2.zip`)
  if (!response.ok) throw new Error(`样板下载失败（${response.status}）`)
  const doc = importProjectArchiveV2(new Uint8Array(await response.arrayBuffer()))
  return { ...doc, name: showcaseNames[key] }
}

async function readProjectFile(file: File): Promise<WorldDocumentV2> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.json')) return parseWorldBlueprint(await file.text())
  if (name.endsWith('.sceneweave2.zip')) {
    return importProjectArchiveV2(new Uint8Array(await file.arrayBuffer()))
  }
  throw new Error('请选择 .sceneweave2.zip 或 .json 工程文件。')
}

async function withProjectLock<T>(id: string, action: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(`sceneweave-v2-project:${id}`, action) : action()
}

export function StudioApp() {
  const [storage] = useState(createProjectStorage)
  const [screen, setScreen] = useState<Screen>({ kind: 'home' })
  const [recentProjects, setRecentProjects] = useState<ProjectSummaryV2[]>([])
  const [busyLabel, setBusyLabel] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [saveStatus, setSaveStatus] = useState<StudioSaveStatus>({ kind: 'saving' })
  const [homeModal, setHomeModal] = useState<'generator' | 'blueprint' | null>(null)
  const [blueprintSeed] = useState(() => createBlankWorld({ name: '导入蓝图' }))
  const inOperation = useRef(false)
  const visitedShortcut = useRef<string | null>(null)
  const session = screen.kind === 'workspace' ? screen.session : null

  const remember = useCallback((summary: ProjectSummaryV2) => {
    setRecentProjects(current => [summary, ...current.filter(project => project.id !== summary.id)]
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)))
  }, [])

  const flush = useCallback(async (active: WorkspaceSession) => {
    try {
      while (active.pending || active.saved !== active.store.getSnapshot()) {
        if (!active.pending) {
          const snapshot = active.store.getSnapshot()
          setSaveStatus({ kind: 'saving' })
          active.pending = withProjectLock(snapshot.id, async () => {
            const stored = await storage.loadProject(snapshot.id)
            if (JSON.stringify(stored ?? null) !== JSON.stringify(active.saved)) {
              throw new Error('此工程已在另一窗口更改。请导出当前工程副本以保留修改。')
            }
            remember(await storage.saveProject(snapshot))
            active.saved = snapshot
          }).finally(() => { active.pending = null })
        }
        await active.pending
      }
      setSaveStatus({ kind: 'saved' })
      return true
    } catch (error) {
      setSaveStatus({ kind: 'error', message: detail(error) })
      return false
    }
  }, [remember, storage])

  useEffect(() => {
    if (!session) return
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      if (!session.pending && session.saved === session.store.getSnapshot()) {
        setSaveStatus({ kind: 'saved' })
        return
      }
      setSaveStatus({ kind: 'saving' })
      timer = window.setTimeout(() => { void flush(session) }, saveDelayMs)
    }
    const unsubscribe = session.store.subscribe(schedule)
    const flushOnHide = () => {
      if (session.pending || session.saved !== session.store.getSnapshot()) void flush(session)
    }
    const protectUnsaved = (event: BeforeUnloadEvent) => {
      if (!session.pending && session.saved === session.store.getSnapshot()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('pagehide', flushOnHide)
    window.addEventListener('beforeunload', protectUnsaved)
    schedule()
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      window.removeEventListener('pagehide', flushOnHide)
      window.removeEventListener('beforeunload', protectUnsaved)
    }
  }, [flush, session])

  useEffect(() => {
    let cancelled = false
    void storage.listProjects().then(projects => {
      if (!cancelled) setRecentProjects(projects)
    }).catch((error: unknown) => {
      if (!cancelled) setErrorMessage(`无法读取本地工程 · ${detail(error)}`)
    })
    return () => { cancelled = true }
  }, [storage])

  const open = useCallback(async (doc: WorldDocumentV2, saved = false) => {
    let registry: ExtensionRegistry | undefined
    if (doc.packId === 'miniatures') {
      if (!Object.hasOwn(doc.extensions ?? {}, MINIATURE_ID)) throw new Error('棋子工程缺少骨架数据')
      registry = new ExtensionRegistry()
      registry.register(tokenDescriptor)
    }
    const store = new WorldStore(doc, registry)
    if (registry) {
      const design = tokenDescriptor.parse(store.getSnapshot().extensions![MINIATURE_ID])
      const baseTextureId = design.baseStyle?.textureAssetId
      await Promise.all([
        design.playerSkin && import('./miniatures/player-skin.js').then(({ validateSkinAsset }) => validateSkinAsset(design, doc.assets)),
        baseTextureId && import('./miniatures/base-texture.js').then(({ validateBaseTexture }) => validateBaseTexture(doc.assets[baseTextureId])),
      ])
    }
    setSaveStatus({ kind: saved ? 'saved' : 'saving' })
    setScreen({ kind: 'workspace', session: { store, saved: saved ? store.getSnapshot() : null, pending: null } })
    setHomeModal(null)
  }, [])

  const runHomeTask = useCallback((label: string, action: () => void | Promise<void>) => {
    if (inOperation.current) return
    inOperation.current = true
    setBusyLabel(label)
    setErrorMessage(null)
    void Promise.resolve().then(action).catch((error: unknown) => {
      setErrorMessage(detail(error))
    }).finally(() => {
      setBusyLabel(null)
      inOperation.current = false
    })
  }, [])

  const openShowcase = useCallback((key: StarterShowcaseKey) => {
    runHomeTask(`正在打开${showcaseNames[key]}…`, async () => open(copyProject(await loadShowcase(key))))
  }, [open, runHomeTask])

  async function newMiniature(preset: MiniaturePreset) {
    const { createMiniature, miniatureNames } = await import('@sceneweave/pack-miniatures')
    const doc = copyProject(createBlankWorld({ name: miniatureNames[preset] }))
    const design = createMiniature(preset)
    if (design.playerSkin) {
      const { loadSampleSkin } = await import('./miniatures/player-skin.js')
      const asset = await loadSampleSkin(design.playerSkin.arms, design.playerSkin.assetId)
      doc.assets[asset.id] = asset
    }
    await open({ ...doc, packId: 'miniatures', extensions: { [MINIATURE_ID]: design } })
  }

  useEffect(() => {
    if (session) return
    const openShortcut = () => {
      const { location } = window
      if (visitedShortcut.current === location.href || inOperation.current) return
      visitedShortcut.current = location.href
      const key = shortcutScene(location)
      if (key) openShowcase(key)
    }
    openShortcut()
    window.addEventListener('hashchange', openShortcut)
    window.addEventListener('popstate', openShortcut)
    return () => {
      window.removeEventListener('hashchange', openShortcut)
      window.removeEventListener('popstate', openShortcut)
    }
  }, [openShowcase, session])

  if (session) {
    const leave = async () => {
      if (inOperation.current) return
      inOperation.current = true
      try {
        if (await flush(session)) {
          if (shortcutScene(window.location)) clearShortcut()
          setScreen({ kind: 'home' })
        }
      } finally {
        inOperation.current = false
      }
    }
    if (session.store.getSnapshot().packId === 'miniatures') return <Suspense fallback={<main className="sw-recovery" role="status">正在打开棋子工坊…</main>}>
      <TokenWorkshop key={session.store.getSnapshot().id} store={session.store} saveStatus={saveStatus} onHome={leave}
        onRetrySave={() => { void flush(session) }} onNew={async preset => {
          if (inOperation.current) return
          inOperation.current = true
          try { if (await flush(session)) await newMiniature(preset) } finally { inOperation.current = false }
        }} />
    </Suspense>
    return <Suspense fallback={<main className="sw-recovery" role="status">正在打开工作区…</main>}><StudioWorkspace key={session.store.getSnapshot().id} store={session.store} saveStatus={saveStatus}
      onHome={() => { void leave() }} onRetrySave={() => { void flush(session) }} /></Suspense>
  }

  return <>
    <StudioHome recentProjects={recentProjects} busyLabel={busyLabel} errorMessage={errorMessage}
      onOpenMiniatures={() => runHomeTask('正在打开棋子工坊…', () => newMiniature('crawler'))}
      onCreateBlank={theme => runHomeTask('正在新建工程…', () => open(copyProject(createBlankWorld({ theme, name: blankNames[theme] }))))}
      onOpenShowcase={openShowcase}
      onOpenStoredProject={id => runHomeTask('正在读取本地工程…', async () => {
        const doc = await storage.loadProject(id)
        if (!doc) throw new Error('找不到这个本地工程。')
        await open(doc, true)
      })}
      onDuplicateStoredProject={id => runHomeTask('正在复制工程…', async () => {
        const name = recentProjects.find(project => project.id === id)?.name
        const doc = await storage.duplicateProject(id, name && `${name} · 副本`)
        if (!doc) throw new Error('找不到要复制的工程。')
        setRecentProjects(await storage.listProjects())
      })}
      onDeleteStoredProject={id => runHomeTask('正在删除本地副本…', async () => {
        await withProjectLock(id, () => storage.deleteProject(id))
        setRecentProjects(current => current.filter(project => project.id !== id))
      })}
      onImportArchiveFile={file => runHomeTask('正在导入工程…', async () => open(copyProject(await readProjectFile(file))))}
      onOpenGenerator={() => setHomeModal('generator')} onOpenBlueprintImport={() => setHomeModal('blueprint')} />
    {homeModal === 'generator' && <Suspense fallback={<p className="sw-busy" role="status">正在打开生成器…</p>}>
      <StudioGeneratorModal packId="fantasy-medieval" onClose={() => setHomeModal(null)}
        onApply={doc => runHomeTask('正在打开生成地图…', () => open(copyProject(doc)))} />
    </Suspense>}
    {homeModal === 'blueprint' && <Suspense fallback={<p className="sw-busy" role="status">正在打开蓝图…</p>}><StudioBlueprintModal open doc={blueprintSeed} onClose={() => setHomeModal(null)}
      onApplyBlueprint={doc => runHomeTask('正在打开蓝图…', () => open(copyProject(doc)))} /></Suspense>}
  </>
}
