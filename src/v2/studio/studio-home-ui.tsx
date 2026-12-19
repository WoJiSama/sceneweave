import { ArrowUpRight, Box, Download, LoaderCircle } from 'lucide-react'
import { useId } from 'react'
import type { HomeIntentHandlers } from './studio-loading.js'

export interface HomeActionError {
  message: string
  retry: () => void
}

export function StudioHomeStatus({ error, busyLabel }: { error: HomeActionError | null; busyLabel?: string | null }) {
  return <>
    {error && <div className="sw-error-banner" role="alert">
      <span>{error.message}</span>
      <button type="button" className="sw-button" onClick={error.retry} disabled={Boolean(busyLabel)}>重试</button>
    </div>}
    {busyLabel && <p className="sw-busy" role="status"><LoaderCircle size={16} aria-hidden="true" /> {busyLabel}</p>}
  </>
}

interface StarterCard<Key extends string> {
  key: Key
  title: string
  thumb: string
  tags: readonly string[]
}

export function StudioStarterCards<Key extends string>({ cards, kind, disabled, intent, onOpen, onOpen3D, onDownload }: {
  cards: readonly StarterCard<Key>[]
  kind: 'maps' | 'tokens'
  disabled: boolean
  intent?: HomeIntentHandlers
  onOpen: (key: Key) => void
  onDownload?: (key: Key) => void
  onOpen3D?: (key: Key) => void
}) {
  const groupId = useId()
  const assets = kind === 'maps' ? 'home-scenes' : 'miniatures'
  return <div className="sw-home-grid">
    {cards.map(card => {
      const titleId = `${groupId}-${card.key}`
      const primary = <button key={card.key} type="button" className="sw-showcase-card"
        data-showcase={kind === 'maps' ? card.key : undefined} data-preset={kind === 'tokens' ? card.key : undefined}
        title={onOpen3D && '在 2D 画布预览，编辑后存为副本'} aria-label={card.title} disabled={disabled} onClick={() => onOpen(card.key)} {...intent}>
        <img className="sw-showcase-image" src={`${import.meta.env.BASE_URL}assets/${assets}/thumbs/${card.thumb}`} alt=""
          decoding="async" width={640} height={480} />
        <span className="sw-showcase-body">
          <span className="sw-showcase-title">
            <strong id={titleId}>{card.title}</strong>
            <ArrowUpRight size={18} aria-hidden="true" />
          </span>
          <span className="sw-showcase-tags">
            {card.tags.map(tag => <span key={tag} className="sw-tag">{tag}</span>)}
          </span>
        </span>
      </button>
      if (!onOpen3D) return primary
      return <div className="sw-showcase-item" role="group" aria-labelledby={titleId} key={card.key}>
        {primary}
        {onDownload && <button type="button" className="sw-icon-button sw-showcase-download" disabled={disabled}
          onClick={() => onDownload(card.key)} aria-label="下载工程" title="下载可编辑的工程包" aria-describedby={titleId}>
          <Download size={15} aria-hidden="true" />
        </button>}
        <button type="button" className="sw-button sw-showcase-3d" data-open-3d={card.key}
          title="在 3D 沙盘预览，编辑后存为副本" aria-describedby={titleId} disabled={disabled} onClick={() => onOpen3D(card.key)} {...intent}>
          <Box size={15} aria-hidden="true" />3D 打开
        </button>
      </div>
    })}
  </div>
}

const absoluteTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
const relativeTime = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })

export function HomeUpdatedTime({ updatedAt }: { updatedAt: number }) {
  const date = new Date(updatedAt)
  if (Number.isNaN(date.getTime())) return <span>更新时间未知</span>
  const formatted = absoluteTime.format(date)
  const minutesAgo = Math.floor((Date.now() - updatedAt) / 60_000)
  let label = formatted
  if (minutesAgo === 0) label = '刚刚'
  else if (minutesAgo > 0 && minutesAgo < 60) label = relativeTime.format(-minutesAgo, 'minute')
  else if (minutesAgo >= 60 && minutesAgo < 1440) label = relativeTime.format(-Math.floor(minutesAgo / 60), 'hour')
  else if (minutesAgo >= 1440) label = relativeTime.format(-Math.floor(minutesAgo / 1440), 'day')
  return <time dateTime={date.toISOString()} title={formatted}>{label}</time>
}
