import { ChessKnight, Plus, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { MiniaturePreset } from '@sceneweave/pack-miniatures'
import type { HomeMiniatureSummary, MapSummaryV2 } from '@sceneweave/storage/home-index'
import { HomeUpdatedTime, StudioHomeStatus, StudioStarterCards, type HomeActionError } from './studio-home-ui.js'
import type { HomeIntentHandlers } from './studio-loading.js'

const presetNames: Record<MiniaturePreset, string> = {
  blockPlayer: '方块人 · MC 皮肤', blockBurrower: '方块裂钳穴兽',
  crawler: '岩甲兽', larva: '虫形胚子', burrower: '裂钳穴兽', sandworm: '盲脊沙虫',
  blank: '人形胚子', ogre: '双头食人魔', shaman: '独眼萨满',
}
const presetGroups: { title: string; presets: MiniaturePreset[] }[] = [
  { title: '方块棋子', presets: ['blockPlayer', 'blockBurrower'] },
  { title: '地穴生物', presets: ['crawler', 'larva', 'burrower', 'sandworm'] },
  { title: '人形骨架', presets: ['blank', 'ogre', 'shaman'] },
]
const featured = [
  { key: 'blockPlayer', thumb: 'block-player.webp', tags: ['64×64 皮肤', '经典／纤细臂', '挂件摆姿'] },
  { key: 'crawler', thumb: 'crawler.webp', tags: ['地穴怪物', '可增减体节', '成对步足'] },
  { key: 'burrower', thumb: 'burrower.webp', tags: ['重钳猎手', '自由拼装', '底座装饰'] },
  { key: 'ogre', thumb: 'ogre.webp', tags: ['人形骨架', '捏脸塑形', '套装换装'] },
] as const
const tokenCards = featured.map(card => ({ ...card, title: presetNames[card.key] }))

export interface StudioTokenHomeProps {
  miniatures: readonly HomeMiniatureSummary[] | null
  drafts: readonly MapSummaryV2[]
  busy: boolean
  intent: HomeIntentHandlers
  onOpenNew: () => void
  onSelectPreset: (preset: MiniaturePreset) => void
  onImportFile: (file: File) => void
  onOpenMiniature: (id: string) => void
  onRenameMiniature: (id: string, name: string) => void
  onDeleteMiniature: (id: string) => void
  onOpenDraft: (id: string) => void
  onDuplicateDraft: (id: string) => void
  onRenameDraft: (id: string, name: string) => void
  onDeleteDraft: (id: string) => void
}

function TokenLibraryRow({ row, busy, intent, onOpen, onRename, onDelete, onDuplicate }: {
  row: HomeMiniatureSummary
  busy: boolean
  intent: HomeIntentHandlers
  onOpen: () => void
  onRename: (name: string) => void
  onDelete: () => void
  onDuplicate?: () => void
}) {
  const [editing, setEditing] = useState<'rename' | 'delete' | null>(null)
  const [failedThumbnail, setFailedThumbnail] = useState<string>()
  const thumbnail = row.thumbnailDataUrl !== failedThumbnail ? row.thumbnailDataUrl : undefined
  const name = row.name || '未命名棋子'

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget).get('name') ?? '').trim()
    if (!value || busy) return
    onRename(value)
    setEditing(null)
  }

  return <li className="sw-project-row sw-token-row">
    <div className="sw-token-entry">
      {!onDuplicate && <span className="sw-token-thumb">
        {thumbnail
          ? <img src={thumbnail} alt="" width={48} height={48} decoding="async" onError={() => setFailedThumbnail(thumbnail)} />
          : <ChessKnight size={21} aria-hidden="true" />}
      </span>}
      <div className="sw-project-info">
        <h3>{name}</h3>
        <div className="sw-project-meta">
          {onDuplicate && <span className="sw-tag">3D 棋子</span>}
          {row.updatedAt !== undefined && <HomeUpdatedTime updatedAt={row.updatedAt} />}
        </div>
      </div>
    </div>
    <div className="sw-project-actions">
      <button type="button" className="sw-button" disabled={busy} onClick={onOpen} {...intent}>
        {onDuplicate ? '继续编辑' : '改制副本'}
      </button>
      {onDuplicate && <button type="button" className="sw-button" disabled={busy} onClick={onDuplicate}>复制</button>}
      <button type="button" className="sw-button" disabled={busy} onClick={() => setEditing('rename')}>重命名</button>
      <button type="button" className="sw-button sw-button-danger" disabled={busy} onClick={() => {
        if (editing === 'delete') {
          onDelete()
          setEditing(null)
        } else {
          setEditing('delete')
        }
      }}>{editing === 'delete' ? '确认删除' : '删除'}</button>
      {editing === 'delete' && <button type="button" className="sw-button" onClick={() => setEditing(null)}>取消</button>}
    </div>
    {editing === 'delete' && <p className="sw-directory-deletion" role="status">删除「{name}」？</p>}
    {editing === 'rename' && <form className="sw-token-rename" onSubmit={rename}>
      <label className="sw-field">
        <span>重命名 {name}</span>
        <input autoFocus type="text" name="name" defaultValue={row.name} required maxLength={100} pattern=".*\S.*" disabled={busy} />
      </label>
      <div className="sw-actions">
        <button type="submit" className="sw-button sw-button-primary" disabled={busy}>保存</button>
        <button type="button" className="sw-button" onClick={() => setEditing(null)}>取消</button>
      </div>
    </form>}
  </li>
}

export function StudioTokenHome(props: StudioTokenHomeProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  return <>
    <header className="sw-home-hero sw-token-hero">
      <div>
        <h1>Token 棋子</h1>
        <p>制作可摆姿的 3D 棋子，收藏后放到你的地图上。</p>
      </div>
      <div className="sw-home-actions">
        <button type="button" className="sw-button sw-button-primary" disabled={props.busy} aria-haspopup="dialog"
          onClick={props.onOpenNew} {...props.intent}><Plus size={17} aria-hidden="true" /> 新建棋子</button>
        <button type="button" className="sw-button" disabled={props.busy} onClick={() => fileInput.current?.click()}>
          <Upload size={17} aria-hidden="true" /> 导入棋子 / MC 皮肤
        </button>
        <input ref={fileInput} type="file" accept=".zip,.json,.png" hidden disabled={props.busy} onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) props.onImportFile(file)
        }} />
      </div>
    </header>
    <section className="sw-home-section" aria-labelledby="sw-token-starters">
      <h2 id="sw-token-starters">精选棋子样板</h2>
      <StudioStarterCards kind="tokens" cards={tokenCards} disabled={props.busy} intent={props.intent} onOpen={props.onSelectPreset} />
    </section>
    <section className="sw-home-section" aria-labelledby="sw-token-library">
      <header className="sw-section-heading">
        <h2 id="sw-token-library" tabIndex={-1}>个人棋子库</h2>
        <p>可落子成品</p>
      </header>
      {props.miniatures === null ? <p className="sw-muted" role="status">正在读取个人棋子库…</p>
        : props.miniatures.length === 0 ? <p className="sw-empty-state">在棋子工坊存入棋子库后，可在这里改制副本。</p>
          : <ul className="sw-project-list">
            {props.miniatures.map(row => <TokenLibraryRow key={row.id} row={row} busy={props.busy} intent={props.intent}
              onOpen={() => props.onOpenMiniature(row.id)} onRename={name => props.onRenameMiniature(row.id, name)}
              onDelete={() => props.onDeleteMiniature(row.id)} />)}
          </ul>}
    </section>
    <section className="sw-home-section" aria-labelledby="sw-token-drafts">
      <h2 id="sw-token-drafts">编辑中草稿</h2>
      {props.drafts.length === 0 ? <p className="sw-empty-state">暂无棋子草稿。</p> : <ul className="sw-project-list">
        {props.drafts.map(row => <TokenLibraryRow key={row.id} row={row} busy={props.busy} intent={props.intent}
          onOpen={() => props.onOpenDraft(row.id)} onDuplicate={() => props.onDuplicateDraft(row.id)}
          onRename={name => props.onRenameDraft(row.id, name)} onDelete={() => props.onDeleteDraft(row.id)} />)}
      </ul>}
    </section>
  </>
}

export function StudioNewTokenModal({ busyLabel, error, onClose, onSelect }: {
  busyLabel: string | null
  error: HomeActionError | null
  onClose: () => void
  onSelect: (preset: MiniaturePreset) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const busy = Boolean(busyLabel)
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  function dismiss() {
    if (!busy) onClose()
  }

  return <dialog ref={dialog} className="sw-modal-backdrop sw-new-token" aria-labelledby="sw-new-token-title"
    onCancel={event => { event.preventDefault(); dismiss() }}
    onClick={event => { if (event.currentTarget === event.target) dismiss() }}>
    <div className="sw-modal">
      <header className="sw-modal-header">
        <h2 id="sw-new-token-title">新建棋子</h2>
        <button type="button" className="sw-icon-button" aria-label="关闭" onClick={dismiss} disabled={busy}>
          <X size={19} aria-hidden="true" />
        </button>
      </header>
      <div className="sw-modal-body">
        {presetGroups.map(group => <fieldset key={group.title} disabled={busy}>
          <legend>{group.title}</legend>
          <div className="sw-token-presets">
            {group.presets.map(preset => <button key={preset} type="button" className="sw-button"
              onClick={() => onSelect(preset)}>{presetNames[preset]}</button>)}
          </div>
        </fieldset>)}
        <StudioHomeStatus error={error} busyLabel={busyLabel} />
      </div>
    </div>
  </dialog>
}
