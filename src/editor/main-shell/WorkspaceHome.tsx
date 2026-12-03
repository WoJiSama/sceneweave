import { useEffect, useRef, useState } from 'react'
import { ArrowRight, BookOpen, Download, FileUp, FolderOpen, HardDrive, ImagePlus, Layers3, Map as MapIcon, PencilLine, RefreshCw, Search } from 'lucide-react'
import { tutorialHash, tutorialHref } from '../../tutorial/location'
import type { ProjectDirectoryEntry, ProjectDirectoryCursor, ProjectDirectoryPage, ProjectDirectoryQuery } from '../../application/ports/project-directory'
import type { WorkspaceRequest, WorkspaceSessionSummary } from './session'
import showcaseManifest from '../../platform/browser/content/home-showcase-manifest.json'
import SampleShowcase, { obliqueImage, sceneImage } from './SampleShowcase'
import HomePreviewImage, { HomePreviewsPaused } from './HomePreviewImage'
import ResourceDownloadButton from './ResourceDownloadButton'
import { HomeArtStyleDemo, HomeObliqueDemo } from './HomeDemos'
import StartupSceneDialog, { type StartupSceneDialogProps } from './StartupSceneDialog'
import { currentDatabaseNames } from '../../platform/browser/storage/current-databases'
import { browserStorageStatus, hadLocalProjects, rememberLocalProjects } from '../../platform/browser/storage/local-retention'
import { ProjectStorageDialog } from './ProjectStorageDialog'
import { ISSUE_LINK } from './WorkspaceCrashBoundary'
import { PROJECT_WRITER_BUILD } from '../../shared/project/format'
import { homeSections, isHomeSectionHash } from './location'
import '../workspace/home.css'
import './home-ux.css'

const scenePreview = showcaseManifest.entries.wilderness
const sessionStatus: Record<string, string> = { saved: '已保存', saving: '正在保存', unsaved: '未保存', error: '保存失败', conflict: '保存冲突' }

async function listedDatabases() {
  try { return await globalThis.indexedDB?.databases?.() }
  catch { return undefined }
}

async function readProjectDirectory(query: ProjectDirectoryQuery): Promise<ProjectDirectoryPage> {
  const name = currentDatabaseNames().projects
  const databases = await listedDatabases()
  if (databases && !databases.some(database => database.name === name)) return { entries: [], total: 0, next: null }
  const { projectRepository } = await import('../../platform/browser/runtime')
  return projectRepository.projectDirectory(query)
}

export default function WorkspaceHome({ session, onContinue, onRequest, disabled = false, startupScene, onReleaseActive }: {
  session: WorkspaceSessionSummary | null; onContinue: () => void; onRequest: (request: WorkspaceRequest) => void
  disabled?: boolean
  startupScene?: StartupSceneDialogProps
  onReleaseActive?(): Promise<void>
}) {
  const [entries, setEntries] = useState<ProjectDirectoryEntry[]>([]), [query, setQuery] = useState(''), [refresh, setRefresh] = useState(0)
  const [next, setNext] = useState<ProjectDirectoryCursor | null>(null), [total, setTotal] = useState(0)
  const directoryRequest = useRef(0)
  const searchInput = useRef<HTMLInputElement>(null)
  const clearSearch = () => { setQuery(''); searchInput.current?.focus() }
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null)
  const [storage, setStorage] = useState(false), [storageMissing, setStorageMissing] = useState(false), [browserStorageLow, setBrowserStorageLow] = useState(false)
  const afterMaintenance = useRef(false)
  useEffect(() => {
    let active = true
    void browserStorageStatus().then(value => {
      if (active) setBrowserStorageLow(!!value.quota && (value.used ?? 0) >= value.quota * .85)
    })
    return () => { active = false }
  }, [refresh])
  useEffect(() => {
    const showSection = () => {
      const hash = window.location.hash
      if (!isHomeSectionHash(hash)) return
      const heading = document.getElementById(hash.slice(1))
      heading?.focus({ preventScroll: true })
      heading?.scrollIntoView({ block: 'start' })
    }
    showSection()
    window.addEventListener('hashchange', showSection)
    return () => window.removeEventListener('hashchange', showSection)
  }, [])
  useEffect(() => { const ticket = ++directoryRequest.current; setLoading(true); setNext(null)
    void readProjectDirectory({ query, limit: 50 }).then(value => {
      if (ticket === directoryRequest.current) {
        setEntries(value.entries); setNext(value.next); setTotal(value.total); setError(null)
        if (!query.trim()) {
          if (value.total) rememberLocalProjects()
          else if (afterMaintenance.current) rememberLocalProjects(false)
          setStorageMissing(!value.total && hadLocalProjects())
          afterMaintenance.current = false
        }
      }
    }, failure => { if (ticket === directoryRequest.current) setError(String(failure instanceof Error ? failure.message : failure)) }).finally(() => { if (ticket === directoryRequest.current) setLoading(false) })
    // A new filter/session or unmount also invalidates a later pagination read.
    return () => { directoryRequest.current++ }
  }, [refresh, session?.sceneId, session?.revision, query])
  const loadMore = () => {
    if (!next || loading) return
    const ticket = ++directoryRequest.current; setLoading(true)
    void readProjectDirectory({ query, after: next, limit: 50 }).then(value => {
      if (ticket === directoryRequest.current) {
        setEntries(current => [...new Map([...current, ...value.entries].map(entry => [entry.sceneId, entry])).values()])
        setNext(value.next); setTotal(value.total); setError(null)
      }
    }, failure => { if (ticket === directoryRequest.current) setError(String(failure instanceof Error ? failure.message : failure)) }).finally(() => { if (ticket === directoryRequest.current) setLoading(false) })
  }
  const searching = query.trim().length > 0
  const currentStatus = session && sessionStatus[session.status]
  return <><div id="home" className="workspace-home" data-testid="workspace-home">
    <header className="home-header">
      <a href="#home" className="home-brand" aria-label="织境首页"><Layers3 size={28} aria-hidden="true"/><span>织境 <small>Sceneweave</small></span></a>
      <div className="home-header-actions">
        <span className="home-local" title="地图自动保存在当前浏览器"><HardDrive size={15} aria-hidden="true"/>本地自动保存</span>
        <ResourceDownloadButton className="home-tutorial-link"/>
        <a className="home-tutorial-link" href={tutorialHash}><BookOpen size={16} aria-hidden="true"/>使用教程</a>
      </div>
    </header>
    <main className="home-content">
      <HomePreviewsPaused.Provider value={!!startupScene}>
      <section className="home-entry" aria-labelledby="home-title">
        <div className="home-entry-copy">
          <h1 id="home-title">在浏览器里画跑团地图</h1>
          <p className="home-entry-lead">画房间、铺道路、摆家具，再切到 3D，挑个喜欢的角度出图。</p>
          <div className="home-start-actions" role="group" aria-label="开始画地图">
            {session && <button type="button" className="primary home-main-action" disabled={disabled} onClick={onContinue}>继续编辑<ArrowRight size={17} aria-hidden="true"/></button>}
            <button type="button" className={`${session ? 'secondary' : 'primary'} home-main-action`} disabled={disabled} onClick={() => onRequest({ type: 'new' })}><PencilLine size={17} aria-hidden="true"/>新建地图</button>
            <a className="home-sample-link" href={`#${homeSections.samples}`}><Layers3 size={17} aria-hidden="true"/>从样板开始</a>
          </div>
          {session && <p className="home-current-status">当前地图 <strong>{session.title}</strong>{currentStatus && ` · ${currentStatus}`}</p>}
          <div className="home-other-actions" role="group" aria-label="其他起步方式">
            <button type="button" disabled={disabled} title="按尺寸和用途生成，可在本机完成" onClick={() => onRequest({ type: 'generate' })}><MapIcon size={16} aria-hidden="true"/>生成地图</button>
            <button type="button" disabled={disabled} onClick={() => onRequest({ type: 'import' })}><FileUp size={16} aria-hidden="true"/>打开工程文件</button>
            <button type="button" disabled={disabled} onClick={() => onRequest({ type: 'image-import' })}><ImagePlus size={16} aria-hidden="true"/>从图片拆件</button>
          </div>
          <nav className="home-entry-links" aria-label="首页快捷入口">
            <a href={`#${homeSections.artStyle}`}>试画风</a>
            <a href={`#${homeSections.oblique}`}>试 3D 取景</a>
            <a href={`#${homeSections.projects}`}>最近地图</a>
          </nav>
        </div>
        <figure className="home-scene-preview">
          <div className="home-featured-views">
            <div><HomePreviewImage src={sceneImage('wilderness')} width={scenePreview.width} height={scenePreview.height} alt="溪流旁的小屋、树木和木桥"/><span>正俯视</span></div>
            <div><HomePreviewImage src={obliqueImage(scenePreview.oblique)} width={scenePreview.oblique.width} height={scenePreview.oblique.height} alt="溪岸小屋、树冠和木桥的侧面"/><span>3D 斜俯视</span></div>
          </div>
          <figcaption>{scenePreview.name}</figcaption>
        </figure>
      </section>
      <SampleShowcase onRequest={onRequest} disabled={disabled}/>
      <HomeArtStyleDemo disabled={disabled} onOpen={() => onRequest({ type: 'showcase', sample: 'fantasy' })}/>
      <HomeObliqueDemo disabled={disabled} onOpen={() => onRequest({ type: 'showcase', sample: 'wilderness' })}/>
      </HomePreviewsPaused.Provider>
      <ol className="home-steps" role="list" aria-label="备团步骤">
        <li><PencilLine size={19} aria-hidden="true"/><div><h2><a href={tutorialHref('first-map', 'rooms')}>画出布局</a></h2><p>用「房间」点两个对角，或用「地形」画出地面和道路。</p></div></li>
        <li><Layers3 size={19} aria-hidden="true"/><div><h2><a href={tutorialHref('first-map', 'furnish')}>布置场景</a></h2><p>选中房间接建隔壁一间、开门窗，或挑选家具摆到图上。</p></div></li>
        <li><Download size={19} aria-hidden="true"/><section aria-labelledby="home-delivery-title"><h2 id="home-delivery-title"><a href={tutorialHref('delivery', 'png')}>保存与交付</a></h2><p>在「导出」下载玩家地图，也可以保存可编辑的 .sceneweave 备份。</p></section></li>
      </ol>
      <section className="home-projects" aria-labelledby={homeSections.projects}>
        <div className="home-section-heading">
          <h2 id={homeSections.projects} tabIndex={-1}>最近地图</h2>
          <div className="home-list-tools">
            <label><Search size={16} aria-hidden="true"/><input ref={searchInput} aria-label="搜索最近地图" placeholder="名称或 ID" value={query} onChange={event => setQuery(event.target.value)}/></label>
            {query && <button type="button" className="secondary" onClick={clearSearch}>清空搜索</button>}
            <button type="button" className="secondary" aria-label="刷新地图列表" disabled={loading || disabled} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={15} aria-hidden="true"/>刷新</button>
          </div>
        </div>
        {loading && <p role="status">正在读取最近地图…{entries.length > 0 && '下方暂时显示上次结果。'}</p>}
        {error && <p role="alert" className="home-diagnostic">地图列表读取失败。{error} 请点击刷新重试。</p>}
        {!loading && !error && total > 0 && <p className="home-project-note" role="status">共 {total} 张地图</p>}
        {!loading && !error && !entries.length && <div className="home-empty">
          <FolderOpen size={25} aria-hidden="true"/>
          <p>{searching ? '没有找到匹配的地图' : '还没有保存过的地图，从上方新建或打开一张样板试试吧'}</p>
        </div>}
        {!loading && !searching && !error && storageMissing && <p className="home-diagnostic" role="alert">以前保存的地图找不到了。可以点「打开工程文件」恢复备份。</p>}
        {browserStorageLow && <p className="home-diagnostic" role="status">本地存储快满了。请先下载备份，再整理本地存储。</p>}
        <div className="home-project-list">{entries.map(({ sceneId, summary, issue }) => {
          const isCurrent = session?.sceneId === sceneId
          return <article className="home-project-row" key={sceneId} data-project-key={`native:${sceneId}`} title={sceneId}>
            <span className="home-file-icon"><Layers3 size={21} aria-hidden="true"/></span>
            <div className="home-project-info">
              <h3>{summary ? summary.title : '这张地图暂时打不开'}</h3>
              {summary ? <p>上次保存 <time dateTime={summary.savedAt}>{new Date(summary.savedAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}</time></p>
                : <p className="home-row-issue" role="alert" title={issue ?? undefined}>可以从备份恢复。</p>}
            </div>
            {(summary || isCurrent) && <button type="button" className="secondary" disabled={disabled}
              onClick={() => isCurrent ? onContinue() : onRequest({ type: 'open', sceneId })}>{isCurrent ? '继续编辑' : '打开'}<ArrowRight size={15} aria-hidden="true"/></button>}
          </article>
        })}</div>
        {next && <button type="button" className="secondary" disabled={loading || disabled} onClick={loadMore}>加载更多地图</button>}
      </section>
      <footer className="home-footer">
        <h2>本地保存与备份</h2>
        <p>换设备、换浏览器或清理浏览器数据前，记得在「文件」下载 .sceneweave 备份。<br/>回到首页点「打开工程文件」，就能接着画。</p>
        <div className="project-storage-actions">
          <button type="button" className="secondary" disabled={disabled} onClick={() => setStorage(true)}>管理本地存储</button>
          <a href={ISSUE_LINK} target="_blank" rel="noreferrer">反馈问题</a>
          <a href="https://github.com/WoJiSama/sceneweave/releases" target="_blank" rel="noreferrer" title={`当前构建 ${PROJECT_WRITER_BUILD}`}>版本发布</a>
        </div>
      </footer>
    </main>
  </div>
    {startupScene && <StartupSceneDialog {...startupScene}/>}
    {storage && <ProjectStorageDialog activeSceneId={session?.sceneId} onReleaseActive={onReleaseActive} onClose={() => setStorage(false)}
      onChange={() => { afterMaintenance.current = true; clearSearch(); setRefresh(value => value + 1) }}/>}
  </>
}
