import { ArrowUpRight, Box, ChessKnight, ClipboardPaste, House, LoaderCircle, Sparkles, Trees, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import type { StarterShowcaseKey, StudioHomeProps } from './studio-types.js'

const BASE = import.meta.env.BASE_URL
const SHOWCASES: readonly { key: StarterShowcaseKey; title: string; image: string; tags: string[] }[] = [
  {
    key: 'fantasy', title: '余烬酒馆与旅舍', image: 'fantasy-stage1.png',
    tags: ['奇幻室内', '暖光', '可剖切屋顶'],
  },
  {
    key: 'wilderness', title: '溪岸巡林补给站', image: 'wilderness-stage1.png',
    tags: ['野外林溪', '木桥', '带顶木屋'],
  },
  {
    key: 'ruins', title: '旧墓库', image: 'ruins-stage1.png',
    tags: ['地下遗迹', '秘密藏室', '零泄漏遮罩'],
  },
  {
    key: 'cyberpunk-hub', title: '冷媒转运枢纽', image: 'cyberpunk-stage1.png',
    tags: ['赛博朋克', '独立主题包', '雨夜霓虹'],
  },
]

const PACK_LABELS = new Map([
  ['fantasy-medieval', '奇幻中世纪'],
  ['cyberpunk-industrial', '工业赛博朋克'],
  ['miniatures', '3D 棋子'],
])
const absoluteTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
const relativeTime = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })

function ProjectTime({ updatedAt, now }: { updatedAt: number; now: number }) {
  const date = new Date(updatedAt)
  if (Number.isNaN(date.getTime())) return <span>更新时间未知</span>
  const formatted = absoluteTime.format(date)
  const minutesAgo = Math.floor((now - updatedAt) / 60_000)
  let label = formatted
  if (minutesAgo === 0) label = '刚刚'
  else if (minutesAgo > 0 && minutesAgo < 60) label = relativeTime.format(-minutesAgo, 'minute')
  else if (minutesAgo < 1440 && minutesAgo >= 60) label = relativeTime.format(-Math.floor(minutesAgo / 60), 'hour')
  return <time dateTime={date.toISOString()} title={formatted}>{label}</time>
}

export function StudioHome(props: StudioHomeProps) {
  const archiveInput = useRef<HTMLInputElement>(null)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const isBusy = Boolean(props.busyLabel)
  const now = Date.now()
  const projects = [...props.recentProjects].sort((a, b) => b.updatedAt - a.updatedAt)

  function importArchive(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) props.onImportArchiveFile(file)
  }

  return (
    <main className="sw-home">
      <header className="sw-home-hero">
        <h1>织境 · Sceneweave</h1>
        <p>一次绘制，2D 战棋与 3D 立体沙盘实时同源——支持可剖切屋顶、玩家零泄漏导出、.glb 3D 模型与多题材主题包。</p>
        <div className="sw-home-actions">
          <button type="button" className="sw-button sw-button-primary" disabled={isBusy} title="新建 24×18m 空白野外地形" onClick={() => props.onCreateBlank('outdoor')}>
            <Trees size={17} aria-hidden="true" /> 新建野外地形
          </button>
          <button type="button" className="sw-button" disabled={isBusy} title="新建 18×14m 空白室内建筑" onClick={() => props.onCreateBlank('indoor')}>
            <House size={17} aria-hidden="true" /> 新建室内建筑
          </button>
          <button type="button" className="sw-button" disabled={isBusy} title="新建 24×18m 空白赛博码头" onClick={() => props.onCreateBlank('cyberpunk')}>
            <Box size={17} aria-hidden="true" /> 新建赛博码头
          </button>
          <button type="button" className="sw-button" disabled={isBusy} onClick={props.onOpenGenerator}>
            <Sparkles size={17} aria-hidden="true" /> 参数生成地图
          </button>
          <button type="button" className="sw-button" disabled={isBusy} onClick={props.onOpenMiniatures}>
            <ChessKnight size={17} aria-hidden="true" /> Token 棋子绘制
          </button>
          <button type="button" className="sw-button" disabled={isBusy} title="导入 .sceneweave2.zip 或 .json 工程包" onClick={() => archiveInput.current?.click()}>
            <Upload size={17} aria-hidden="true" /> 导入工程包
          </button>
          <input ref={archiveInput} type="file" accept=".zip,.json" hidden disabled={isBusy} onChange={importArchive} />
          <button type="button" className="sw-button" disabled={isBusy} onClick={props.onOpenBlueprintImport}>
            <ClipboardPaste size={17} aria-hidden="true" /> 粘贴蓝图 JSON
          </button>
        </div>
      </header>

      {props.errorMessage && <p className="sw-error-banner" role="alert">{props.errorMessage}</p>}
      {props.busyLabel && <p className="sw-busy" role="status"><LoaderCircle size={16} aria-hidden="true" /> {props.busyLabel}</p>}

      <section className="sw-home-section" aria-labelledby="sw-showcase-heading">
        <h2 id="sw-showcase-heading">精选示范场景</h2>
        <div className="sw-home-grid">
          {SHOWCASES.map(scene => (
            <button
              key={scene.key} type="button" className="sw-showcase-card" data-showcase={scene.key}
              disabled={isBusy} onClick={() => props.onOpenShowcase(scene.key)}
            >
              <img className="sw-showcase-image" src={`${BASE}assets/home-scenes/${scene.image}`} alt={scene.title} decoding="sync" />
              <span className="sw-showcase-body">
                <span className="sw-showcase-title">
                  <strong>{scene.title}</strong>
                  <ArrowUpRight size={18} aria-hidden="true" />
                </span>
                <span className="sw-showcase-tags">
                  {scene.tags.map(tag => <span key={tag} className="sw-tag">{tag}</span>)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="sw-home-section sw-project-library" aria-labelledby="sw-projects-heading">
        <header className="sw-section-heading">
          <h2 id="sw-projects-heading">本地工程库</h2>
          <p>IndexedDB 自动保存</p>
        </header>
        {projects.length === 0 ? (
          <p className="sw-empty-state">暂无本地工程。新建地图或打开示范场景即可开始。</p>
        ) : (
          <ul className="sw-project-list">
            {projects.map(project => {
              const confirmingDelete = pendingDeleteId === project.id
              return (
                <li key={project.id} className="sw-project-row">
                  <div className="sw-project-info">
                    <h3>{project.name || '未命名工程'}</h3>
                    <div className="sw-project-meta">
                      <span className="sw-tag sw-pack-badge" data-pack={project.packId}>
                        {PACK_LABELS.get(project.packId) ?? project.packId}
                      </span>
                      {project.packId !== 'miniatures' && <span>{project.roomCount} 间房间 · {project.propCount} 个摆件</span>}
                      <ProjectTime updatedAt={project.updatedAt} now={now} />
                    </div>
                  </div>
                  <div className="sw-project-actions">
                    <button type="button" className="sw-button" disabled={isBusy} onClick={() => props.onOpenStoredProject(project.id)}>
                      继续编辑
                    </button>
                    <button type="button" className="sw-button" disabled={isBusy} onClick={() => props.onDuplicateStoredProject(project.id)}>
                      复制
                    </button>
                    <button
                      type="button" className="sw-button sw-button-danger" disabled={isBusy}
                      onClick={() => {
                        if (confirmingDelete) {
                          setPendingDeleteId(null)
                          props.onDeleteStoredProject(project.id)
                        } else {
                          setPendingDeleteId(project.id)
                        }
                      }}
                    >
                      {confirmingDelete ? '确认删除' : '删除'}
                    </button>
                    {confirmingDelete && (
                      <button type="button" className="sw-button" onClick={() => setPendingDeleteId(null)}>取消</button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </main>
  )
}
