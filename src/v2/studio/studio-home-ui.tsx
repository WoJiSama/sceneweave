import { ArrowUpRight, LoaderCircle } from 'lucide-react'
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

export function StudioStarterCards<Key extends string>({ cards, kind, disabled, intent, onOpen }: {
  cards: readonly StarterCard<Key>[]
  kind: 'maps' | 'tokens'
  disabled: boolean
  intent?: HomeIntentHandlers
  onOpen: (key: Key) => void
}) {
  const assets = kind === 'maps' ? 'home-scenes' : 'miniatures'
  return <div className="sw-home-grid">
    {cards.map(card => (
      <button key={card.key} type="button" className="sw-showcase-card"
        data-showcase={kind === 'maps' ? card.key : undefined} data-preset={kind === 'tokens' ? card.key : undefined}
        aria-label={card.title} disabled={disabled} onClick={() => onOpen(card.key)} {...intent}>
        <img className="sw-showcase-image" src={`${import.meta.env.BASE_URL}assets/${assets}/thumbs/${card.thumb}`} alt=""
          decoding="async" width={640} height={480} />
        <span className="sw-showcase-body">
          <span className="sw-showcase-title">
            <strong>{card.title}</strong>
            <ArrowUpRight size={18} aria-hidden="true" />
          </span>
          <span className="sw-showcase-tags">
            {card.tags.map(tag => <span key={tag} className="sw-tag">{tag}</span>)}
          </span>
        </span>
      </button>
    ))}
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
