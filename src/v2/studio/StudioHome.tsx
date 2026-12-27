import { ArrowRight, ArrowUpRight, Box, ChessKnight, ClipboardPaste, FolderOpen, ImagePlus, Map, Moon, Plus, Sparkles, Sun, Upload } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react'
import { StudioMapDirectory } from './StudioMapDirectory.js'
import type { StudioMapDirectoryProps } from './StudioMapDirectory.js'
import type { StudioTokenHomeProps } from './StudioTokenHome.js'
import { StudioHomeStatus, StudioStarterCards, type HomeActionError } from './studio-home-ui.js'
import { lazyStudioView, useHomeIntent, type HomeIntentHandlers } from './studio-loading.js'
import { innPlan, type StarterShowcaseKey } from './studio-types.js'
import { showcaseCover, showcaseGroups, showcases, type ShowcaseGroup, type ShowcaseProgress } from './studio-showcases.js'
import type { UiTheme } from './ui-theme.js'

const StudioTokenHome = lazyStudioView(async () => ({ default: (await import('./StudioTokenHome.js')).StudioTokenHome }))
const tabs = ['maps', 'tokens', 'assets'] as const
export type HomeTab = typeof tabs[number]
const tabLabels: Record<HomeTab, string> = { maps: '地图工坊', tokens: 'Token 棋子', assets: '素材库' }

export interface HomeGallery {
  category: ShowcaseGroup
  cover3D: boolean
}

interface StudioHomeProps {
  temporaryStorage?: boolean
  uiTheme: UiTheme
  onChangeUiTheme: (theme: UiTheme) => void
  autoResume?: boolean
  onChangeAutoResume?: (enabled: boolean) => void
  tab: HomeTab
  onChangeTab: (tab: HomeTab) => void
  gallery: HomeGallery
  onChangeGallery: (gallery: HomeGallery) => void
  directory: Omit<StudioMapDirectoryProps, 'busy' | 'onCreateMap' | 'onImportMap' | 'intent'>
  tokens: Omit<StudioTokenHomeProps, 'drafts' | 'busy' | 'intent'>
  busyLabel: string | null
  download: ShowcaseProgress | null
  error: HomeActionError | null
  modalOpen: boolean
  onReadLegacyDirectory?: () => void
  prefetchMaps: () => void
  prefetchTokens: () => void
  onOpenNewMap: (containerId: string | null) => void
  onOpenInnPractice: () => void
  onOpenShowcase: (key: StarterShowcaseKey, startIn3D?: boolean) => void
  onDownloadShowcase: (key: StarterShowcaseKey) => void
  onImportMapFile: (file: File, containerId: string | null) => void
  recentMap?: { id: string; name: string }
  onOpenGenerator: () => void
  onOpenBlueprintImport: () => void
  assetsSlot?: ReactNode
}

export function StudioShowcases({ disabled, category, onChangeCategory, intent, onOpenShowcase, onDownloadShowcase, heading }: {
  disabled: boolean
  category: ShowcaseGroup
  onChangeCategory: (category: ShowcaseGroup) => void
  intent?: HomeIntentHandlers
  onOpenShowcase: StudioHomeProps['onOpenShowcase']
  onDownloadShowcase?: StudioHomeProps['onDownloadShowcase']
  heading?: boolean
}) {
  return <>
    <header className="sw-gallery-heading">
      {heading && <h2 id="sw-showcase-heading">精选示范场景</h2>}
      <div className="sw-home-switch" role="group" aria-label="示范场景分类">
        {showcaseGroups.map(group => <button key={group} type="button" aria-pressed={group === category}
          onClick={() => onChangeCategory(group)} disabled={disabled}>{group}</button>)}
      </div>
      <span>点击预览，编辑后另存副本</span>
    </header>
    <StudioStarterCards kind="maps" cards={showcases.filter(card => card.group === category)} disabled={disabled} intent={intent}
      onOpen={onOpenShowcase} onOpen3D={key => onOpenShowcase(key, true)} onDownload={onDownloadShowcase} />
  </>
}

function ScenePreview({ disabled, onOpenShowcase, cover3D, onChangeView }: Pick<StudioHomeProps, 'onOpenShowcase'> & {
  disabled: boolean
  cover3D: boolean
  onChangeView: (cover3D: boolean) => void
}) {
  const { scene, plan, view } = showcaseCover
  const image = cover3D ? view : plan
  return <div className="sw-scene-preview" aria-label={scene.title} role="group">
    <div className="sw-home-switch" role="group" aria-label="切换封面视图">
      <button type="button" aria-pressed={!cover3D} disabled={disabled} onClick={() => onChangeView(false)}><Map size={14} aria-hidden="true" />2D</button>
      <button type="button" aria-pressed={cover3D} disabled={disabled} onClick={() => onChangeView(true)}><Box size={14} aria-hidden="true" />3D</button>
    </div>
    <button className="sw-scene-open" type="button" disabled={disabled} onClick={() => onOpenShowcase(scene.key, cover3D)}
      aria-label={cover3D ? '进入封面沙盘' : '进入封面地图'}>
      <img className="sw-scene-landscape" src={`${import.meta.env.BASE_URL}assets/home-scenes/${image.file}`}
        alt={image.alt} width={1200} height={675} fetchPriority="high" />
      <span>{scene.title} <ArrowUpRight size={15} aria-hidden="true" /></span>
    </button>
  </div>
}

export function StudioHome(props: StudioHomeProps) {
  const mapInput = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const importContainer = useRef<string | null>(null)
  const isBusy = Boolean(props.busyLabel)
  const mapsActive = props.tab === 'maps'
  const tokensActive = props.tab === 'tokens'
  const assetsActive = props.tab === 'assets'
  const recentMap = props.recentMap
  const mapIntent = useHomeIntent(props.prefetchMaps, mapsActive && !isBusy && !props.modalOpen)
  const tokenIntent = useHomeIntent(props.prefetchTokens, tokensActive && !isBusy && !props.modalOpen)

  const returnFocus = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const button = returnFocus.current
    if (!props.modalOpen && !isBusy && button) {
      if (document.activeElement === document.body && button.isConnected) button.focus({ preventScroll: true })
      returnFocus.current = null
    }
  }, [props.modalOpen, isBusy])

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.indexOf(props.tab)
    let next: HomeTab
    if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length]
    else if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length]
    else if (event.key === 'Home') next = tabs[0]
    else if (event.key === 'End') next = tabs[tabs.length - 1]
    else return

    event.preventDefault()
    props.onChangeTab(next)
    event.currentTarget.querySelector<HTMLButtonElement>(`#sw-home-tab-${next}`)?.focus()
  }

  function importFile(event: ChangeEvent<HTMLInputElement>, target: string | null) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) props.onImportMapFile(file, target)
  }

  function chooseMapFile(containerId: string | null) {
    importContainer.current = containerId
    mapInput.current?.click()
  }

  return (
    <main className="sw-home" onClickCapture={event => {
      const button = (event.target as Element).closest('button')
      returnFocus.current = button?.getAttribute('aria-haspopup') === 'dialog' ? button : null
    }}>
      <header className="sw-home-topbar">
        <div className="sw-home-nav">
          <span className="sw-home-brand">
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={32} height={32} />
            织境 <small>Sceneweave</small>
          </span>
          <div className="sw-home-tabs" role="tablist" aria-label="工坊分类" onKeyDown={navigateTabs}>
            {tabs.map(tab => {
              const Icon = tab === 'maps' ? Map : tab === 'tokens' ? ChessKnight : Box
              return <button key={tab} type="button" role="tab" id={`sw-home-tab-${tab}`} aria-controls={`sw-home-panel-${tab}`}
                aria-selected={props.tab === tab} tabIndex={props.tab === tab ? 0 : -1} onClick={() => props.onChangeTab(tab)}>
                <Icon size={17} aria-hidden="true" />{tabLabels[tab]}
              </button>
            })}
          </div>
          <button className="sw-home-jump" type="button" onClick={() => {
            const targetId = mapsActive ? 'sw-projects-heading' : tokensActive ? 'sw-token-library' : 'sw-asset-library-home'
            const heading = document.getElementById(targetId)
            heading?.focus({ preventScroll: true })
            heading?.scrollIntoView({ block: 'start' })
          }} aria-label={mapsActive ? '前往本地工程库' : tokensActive ? '前往个人棋子库' : '前往本地素材库'}>
            <FolderOpen size={17} aria-hidden="true" /><span>{mapsActive ? '本地工程库' : tokensActive ? '个人棋子库' : '本地素材库'}</span>
          </button>
          <button className="sw-icon-button sw-home-theme" type="button" aria-label="切换界面外观"
            title={props.uiTheme === 'light' ? '切换到柔暗夜览' : '切换到浅色纸韵'}
            onClick={() => props.onChangeUiTheme(props.uiTheme === 'light' ? 'dark' : 'light')}>
            {props.uiTheme === 'light' ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
          </button>
        </div>
      </header>
      <div className="sw-home-content">
        {props.temporaryStorage && <p className="sw-error-banner" role="alert">浏览器未启用本地存储，刷新或关闭页面会丢失临时工程。请先备份。</p>}
        {!props.modalOpen && <StudioHomeStatus error={props.error} busyLabel={props.busyLabel} download={props.download} />}
        {props.onReadLegacyDirectory && <div className="sw-home-notice">
          <span>发现旧版工程，可以读取并更新本地目录。</span>
          <button type="button" className="sw-button" disabled={isBusy} onClick={props.onReadLegacyDirectory}>读取旧版工程</button>
        </div>}
        <div role="tabpanel" id="sw-home-panel-maps" aria-labelledby="sw-home-tab-maps" hidden={!mapsActive}>
          {mapsActive && <>
            <header className="sw-home-hero">
              <div className="sw-create-map">
                <h1>地图工坊</h1>
                <p>绘制 2D 战术图，在同一场景中搭建 3D 沙盘。</p>
                <div className="sw-home-actions">
                  <button type="button" className="sw-button sw-button-primary" disabled={isBusy} aria-haspopup="dialog"
                    onClick={() => props.onOpenNewMap(null)} {...mapIntent}><Plus size={18} aria-hidden="true" /> 新建地图</button>
                  <button type="button" className="sw-button" disabled={isBusy}
                    title="导入参考图片、织境工程、Universal VTT 地图或 JSON 蓝图" onClick={() => chooseMapFile(null)}>
                    <Upload size={17} aria-hidden="true" /> 导入地图 / 工程
                  </button>
                  <input ref={mapInput} type="file" accept=".zip,.json,.dd2vtt,.uvtt,.df2vtt,image/png,image/jpeg,image/webp"
                    aria-label="选择要导入的地图或工程" hidden disabled={isBusy} onChange={event => importFile(event, importContainer.current)} />
                </div>
                <div className="sw-home-shortcuts">
                  <button type="button" disabled={isBusy} onClick={() => imageInput.current?.click()}>
                    <ImagePlus size={16} aria-hidden="true" /> 从图片开始
                  </button>
                  <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择参考图片"
                    hidden disabled={isBusy} onChange={event => importFile(event, null)} />
                  <button type="button" disabled={isBusy} aria-haspopup="dialog"
                    onClick={props.onOpenGenerator} {...mapIntent}><Sparkles size={16} aria-hidden="true" /> 参数生成地图</button>
                  <button type="button" disabled={isBusy} aria-haspopup="dialog"
                    onClick={props.onOpenBlueprintImport} {...mapIntent}><ClipboardPaste size={16} aria-hidden="true" /> 粘贴蓝图 JSON</button>
                </div>
              </div>
              <ScenePreview disabled={isBusy} onOpenShowcase={props.onOpenShowcase} cover3D={props.gallery.cover3D}
                onChangeView={cover3D => props.onChangeGallery({ ...props.gallery, cover3D })} />
            </header>

            <div className="sw-home-start">
              {recentMap && <div className="sw-resume-wrap">
                <button type="button" className="sw-button sw-home-start-card sw-resume" disabled={isBusy}
                  onClick={() => props.directory.onOpenMap(recentMap.id)} {...mapIntent}>
                  <Map size={24} aria-hidden="true" />
                  <span><strong>继续上次</strong><small>{recentMap.name || '未命名工程'}</small></span>
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
                {props.onChangeAutoResume && <label className="sw-auto-resume">
                  <input type="checkbox" checked={Boolean(props.autoResume)}
                    onChange={event => props.onChangeAutoResume?.(event.currentTarget.checked)} />
                  <span>启动时自动恢复上次地图</span>
                </label>}
              </div>}
              <button type="button" className="sw-button sw-home-start-card" disabled={isBusy} aria-haspopup="dialog"
                onClick={props.onOpenInnPractice} {...mapIntent}>
                <img src={innPlan} width={72} height={48} alt="" />
                <span><strong>跟画旅店</strong><small>从房间、门窗画到第一张玩家图</small></span>
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            </div>

            <section className="sw-home-section" aria-labelledby="sw-showcase-heading">
              <StudioShowcases heading disabled={isBusy} intent={mapIntent} onOpenShowcase={props.onOpenShowcase}
                category={props.gallery.category} onChangeCategory={category => props.onChangeGallery({ ...props.gallery, category })}
                onDownloadShowcase={props.onDownloadShowcase} />
            </section>

            <StudioMapDirectory {...props.directory} busy={isBusy} intent={mapIntent}
              onCreateMap={props.onOpenNewMap} onImportMap={chooseMapFile} />
          </>}
        </div>
        <div role="tabpanel" id="sw-home-panel-tokens" aria-labelledby="sw-home-tab-tokens" hidden={!tokensActive}>
          {tokensActive && <StudioTokenHome {...props.tokens} busy={isBusy} intent={tokenIntent}
            loading="正在加载棋子库…" onBack={() => props.onChangeTab('maps')} backLabel="返回地图工坊"
            drafts={props.directory.directory.maps.filter(map => map.packId === 'miniatures')} />}
        </div>
        <section id="sw-home-panel-assets" role="tabpanel" aria-labelledby="sw-home-tab-assets" hidden={!assetsActive}>
          {assetsActive && props.assetsSlot}
        </section>
      </div>
    </main>
  )
}
