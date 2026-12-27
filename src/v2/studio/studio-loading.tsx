import { Component, lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

const stylesheetErrorPrefix = 'Unable to preload CSS for '

function retryStylesheet(path: string): Promise<void> {
  const url = new URL(path, window.location.href)
  const original = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .find(link => (link.dataset.swStylesheet ?? link.href) === url.href)

  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.crossOrigin = original?.crossOrigin ?? ''
    if (original?.nonce) link.nonce = original.nonce
    link.dataset.swStylesheet = url.href
    url.searchParams.set('retry', String(Date.now()))
    link.href = url.href
    link.addEventListener('load', () => resolve(), { once: true })
    link.addEventListener('error', () => reject(new Error(stylesheetErrorPrefix + path)), { once: true })
    if (original) original.replaceWith(link)
    else document.head.appendChild(link)
  })
}

export function cacheStudioImport<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined
  let failedStylesheet: string | undefined
  return () => pending ??= (failedStylesheet ? retryStylesheet(failedStylesheet).then(load) : load()).catch(error => {
    // Vite records preload attempts, so importing again alone would skip a failed stylesheet.
    if (error instanceof Error && error.message.startsWith(stylesheetErrorPrefix)) {
      failedStylesheet = error.message.slice(stylesheetErrorPrefix.length)
    }
    pending = undefined
    throw error
  })
}

export type HomeIntentHandlers = Pick<ButtonHTMLAttributes<HTMLButtonElement>,
  'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur'>

export function useHomeIntent(prefetch: () => void, enabled: boolean): HomeIntentHandlers {
  const timer = useRef<number>(undefined)

  function cancel() {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }

  function schedule() {
    if (!enabled || timer.current !== undefined) return
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      prefetch()
    }, 150)
  }

  useEffect(() => cancel, [enabled, prefetch])
  return {
    onPointerEnter: event => { if (event.pointerType !== 'touch') schedule() },
    onPointerLeave: cancel,
    onFocus: schedule,
    onBlur: cancel,
  }
}

interface RecoveryProps {
  onRetry: () => void
  onBack: () => void
  backLabel: string
  children: ReactNode
}

class StudioChunkBoundary extends Component<RecoveryProps, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  render() {
    if (!this.state.failed) return this.props.children
    return <main className="sw-recovery" role="alert">
      <h1>暂时无法打开</h1>
      <p>加载所需的文件失败。请检查网络连接后重试。</p>
      <div className="sw-actions">
        <button type="button" className="sw-button sw-button-primary" onClick={this.props.onRetry}>重试加载</button>
        <button type="button" className="sw-button" onClick={this.props.onBack}>{this.props.backLabel}</button>
      </div>
    </main>
  }
}

interface StudioLazyProps {
  loading: string
  onBack: () => void
  backLabel?: string
}

export function lazyStudioView<Props extends object>(load: () => Promise<{ default: (props: Props) => ReactNode }>) {
  let ready: ((props: Props) => ReactNode) | undefined
  async function preload() {
    const module = await load()
    ready = module.default
    return module
  }
  // An already resolved chunk (including its styles) can render on the
  // first commit. React.lazy would suspend once even for a settled promise.
  function StudioLazyView({ loading, onBack, backLabel = '返回首页', ...props }: Props & StudioLazyProps) {
    const [{ View, attempt }, setView] = useState(() => ({ View: ready ?? lazy(preload), attempt: 0 }))
    return <StudioChunkBoundary key={attempt} onBack={onBack} backLabel={backLabel}
      onRetry={() => setView(current => ({ View: lazy(preload), attempt: current.attempt + 1 }))}>
      <Suspense fallback={<main className="sw-recovery" role="status">{loading}</main>}>
        <View {...props as Props} />
      </Suspense>
    </StudioChunkBoundary>
  }
  return Object.assign(StudioLazyView, { preload })
}
