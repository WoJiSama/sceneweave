import { ArrowRight, ChessKnight, ClipboardPaste, ImagePlus, Map, Plus, Sparkles, Upload } from 'lucide-react'
import { useRef } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { StudioMapDirectory } from './StudioMapDirectory.js'
import type { StudioMapDirectoryProps } from './StudioMapDirectory.js'
import { StudioTokenHome, type StudioTokenHomeProps } from './StudioTokenHome.js'
import { StudioHomeStatus, StudioStarterCards, type HomeActionError } from './studio-home-ui.js'
import { useHomeIntent, type HomeIntentHandlers } from './studio-loading.js'
import { innPlan, type StarterShowcaseKey } from './studio-types.js'

const tabs = ['maps', 'tokens'] as const
export type HomeTab = typeof tabs[number]
const tabLabels: Record<HomeTab, string> = { maps: '地图工坊', tokens: 'Token 棋子' }

interface StudioHomeProps {
  temporaryStorage?: boolean
  tab: HomeTab
  onChangeTab: (tab: HomeTab) => void
  directory: Omit<StudioMapDirectoryProps, 'busy' | 'onCreateMap' | 'onImportMap' | 'intent'>
  tokens: Omit<StudioTokenHomeProps, 'drafts' | 'busy' | 'intent'>
  busyLabel: string | null
  error: HomeActionError | null
  modalOpen: boolean
  onReadLegacyDirectory?: () => void
  prefetchMaps: () => void
  prefetchTokens: () => void
  onOpenNewMap: (containerId: string | null) => void
  onOpenInnPractice: () => void
  onOpenShowcase: (key: StarterShowcaseKey, startIn3D?: boolean) => void
  onImportMapFile: (file: File, containerId: string | null) => void
  recentMap?: { id: string; name: string }
  onOpenGenerator: () => void
  onOpenBlueprintImport: () => void
}

const SHOWCASES: readonly { key: StarterShowcaseKey; title: string; thumb: string; tags: string[] }[] = [
  {
    key: 'fantasy', title: '余烬酒馆与旅舍', thumb: 'fantasy.webp',
    tags: ['奇幻室内', '暖光', '可剖切屋顶'],
  },
  {
    key: 'wilderness', title: '溪岸巡林补给站', thumb: 'wilderness.webp',
    tags: ['溪流木桥', '风动草甸', '体积雾'],
  },
  {
    key: 'ruins', title: '旧墓库', thumb: 'ruins.webp',
    tags: ['地下遗迹', '秘密藏室', '不透明遮罩'],
  },
  {
    key: 'cyberpunk-hub', title: '冷媒转运枢纽', thumb: 'cyberpunk.webp',
    tags: ['赛博朋克', '冷却液渠', '雨夜霓虹'],
  },
]

export function StudioShowcases({ disabled, intent, onOpenShowcase }: {
  disabled: boolean
  intent?: HomeIntentHandlers
  onOpenShowcase: StudioHomeProps['onOpenShowcase']
}) {
  return <StudioStarterCards kind="maps" cards={SHOWCASES} disabled={disabled} intent={intent}
    onOpen={onOpenShowcase} onOpen3D={key => onOpenShowcase(key, true)} />
}

export function StudioHome(props: StudioHomeProps) {
  const mapInput = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const importContainer = useRef<string | null>(null)
  const isBusy = Boolean(props.busyLabel)
  const mapsActive = props.tab === 'maps'
  const recentMap = props.recentMap
  const mapIntent = useHomeIntent(props.prefetchMaps, mapsActive && !isBusy && !props.modalOpen)
  const tokenIntent = useHomeIntent(props.prefetchTokens, !mapsActive && !isBusy && !props.modalOpen)

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    let next: HomeTab
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = mapsActive ? 'tokens' : 'maps'
    else if (event.key === 'Home' || event.key === 'End') next = event.key === 'Home' ? 'maps' : 'tokens'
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
    <main className="sw-home">
      <header className="sw-home-topbar">
        <div className="sw-home-nav">
          <span className="sw-home-brand">
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={32} height={32} />
            织境
          </span>
          <div className="sw-home-tabs" role="tablist" aria-label="工坊分类" onKeyDown={navigateTabs}>
            {tabs.map(tab => {
              const Icon = tab === 'maps' ? Map : ChessKnight
              return <button key={tab} type="button" role="tab" id={`sw-home-tab-${tab}`} aria-controls={`sw-home-panel-${tab}`}
                aria-selected={props.tab === tab} tabIndex={props.tab === tab ? 0 : -1} onClick={() => props.onChangeTab(tab)}>
                <Icon size={17} aria-hidden="true" />{tabLabels[tab]}
              </button>
            })}
          </div>
        </div>
      </header>
      <div className="sw-home-content">
        {props.temporaryStorage && <p className="sw-error-banner" role="alert">浏览器未启用本地存储，刷新或关闭页面会丢失临时工程。请先备份。</p>}
        {!props.modalOpen && <StudioHomeStatus error={props.error} busyLabel={props.busyLabel} />}
        {props.onReadLegacyDirectory && <div className="sw-home-notice">
          <span>发现旧版工程，可以读取并更新本地目录。</span>
          <button type="button" className="sw-button" disabled={isBusy} onClick={props.onReadLegacyDirectory}>读取旧版工程</button>
        </div>}
        <div role="tabpanel" id="sw-home-panel-maps" aria-labelledby="sw-home-tab-maps" hidden={!mapsActive}>
          {mapsActive && <>
            <header className="sw-home-hero">
              <div>
                <h1>地图工坊</h1>
                <p>绘制 2D 战术图，在同一场景中搭建 3D 沙盘。</p>
              </div>
              <div className="sw-home-actions">
                <button type="button" className={`sw-button${recentMap ? '' : ' sw-button-primary'}`} disabled={isBusy} aria-haspopup="dialog"
                  onClick={() => props.onOpenNewMap(null)} {...mapIntent}><Plus size={17} aria-hidden="true" /> 新建地图</button>
                <button type="button" className="sw-button" disabled={isBusy} onClick={() => imageInput.current?.click()}>
                  <ImagePlus size={17} aria-hidden="true" /> 从图片开始
                </button>
                <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择参考图片"
                  hidden disabled={isBusy} onChange={event => importFile(event, null)} />
                <button type="button" className="sw-button" disabled={isBusy} aria-haspopup="dialog"
                  onClick={props.onOpenGenerator} {...mapIntent}><Sparkles size={17} aria-hidden="true" /> 参数生成地图</button>
                <button type="button" className="sw-button" disabled={isBusy}
                  title="导入参考图片、织境工程、Universal VTT 地图或 JSON 蓝图" onClick={() => chooseMapFile(null)}>
                  <Upload size={17} aria-hidden="true" /> 导入地图 / 工程
                </button>
                <input ref={mapInput} type="file" accept=".zip,.json,.dd2vtt,.uvtt,.df2vtt,image/png,image/jpeg,image/webp"
                  aria-label="选择要导入的地图或工程" hidden disabled={isBusy} onChange={event => importFile(event, importContainer.current)} />
                <button type="button" className="sw-button" disabled={isBusy} aria-haspopup="dialog"
                  onClick={props.onOpenBlueprintImport} {...mapIntent}><ClipboardPaste size={17} aria-hidden="true" /> 粘贴蓝图 JSON</button>
              </div>
            </header>

            <div className="sw-home-start">
              {recentMap && <button type="button" className="sw-button sw-button-primary sw-home-start-card" disabled={isBusy}
                onClick={() => props.directory.onOpenMap(recentMap.id)} {...mapIntent}>
                <Map size={24} aria-hidden="true" />
                <span><strong>继续上次</strong><small>{recentMap.name || '未命名工程'}</small></span>
                <ArrowRight size={17} aria-hidden="true" />
              </button>}
              <button type="button" className="sw-button sw-home-start-card" disabled={isBusy} aria-haspopup="dialog"
                onClick={props.onOpenInnPractice} {...mapIntent}>
                <img src={innPlan} width={72} height={48} alt="" />
                <span><strong>跟画旅店</strong><small>从房间、门窗画到第一张玩家图</small></span>
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            </div>

            <section className="sw-home-section" aria-labelledby="sw-showcase-heading">
              <h2 id="sw-showcase-heading">精选示范场景</h2>
              <StudioShowcases disabled={isBusy} intent={mapIntent} onOpenShowcase={props.onOpenShowcase} />
            </section>

            <StudioMapDirectory {...props.directory} busy={isBusy} intent={mapIntent}
              onCreateMap={props.onOpenNewMap} onImportMap={chooseMapFile} />
          </>}
        </div>
        <div role="tabpanel" id="sw-home-panel-tokens" aria-labelledby="sw-home-tab-tokens" hidden={mapsActive}>
          {!mapsActive && <StudioTokenHome {...props.tokens} busy={isBusy} intent={tokenIntent}
            drafts={props.directory.directory.maps.filter(map => map.packId === 'miniatures')} />}
        </div>
      </div>
    </main>
  )
}
