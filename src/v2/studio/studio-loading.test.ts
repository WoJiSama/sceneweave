import { createElement } from 'react'
import { renderToStaticMarkup, renderToReadableStream } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { lazyStudioView, useHomeIntent, type HomeIntentHandlers } from './studio-loading.js'

it('ignores touch and interrupted home intent without handling pointer presses or keyboard activation', () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  try {
    const load = vi.fn()
    let handlers!: HomeIntentHandlers
    function Button() {
      handlers = useHomeIntent(load, true)
      return createElement('button', handlers)
    }
    renderToStaticMarkup(createElement(Button))
    expect(handlers).not.toHaveProperty('onKeyDown')
    expect(handlers).not.toHaveProperty('onPointerDown')
    handlers.onPointerEnter!({ pointerType: 'touch' } as React.PointerEvent<HTMLButtonElement>)
    vi.advanceTimersByTime(500)
    handlers.onFocus!({} as React.FocusEvent<HTMLButtonElement>)
    handlers.onBlur!({} as React.FocusEvent<HTMLButtonElement>)
    vi.advanceTimersByTime(500)
    expect(load).not.toHaveBeenCalled()
    handlers.onPointerEnter!({ pointerType: 'mouse' } as React.PointerEvent<HTMLButtonElement>)
    vi.advanceTimersByTime(150)
    expect(load).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('commits a preloaded workspace immediately and leaves unopened views idle', async () => {
  const load = vi.fn(async () => ({ default: ({ name }: { name: string }) => createElement('h1', null, name) }))
  const View = lazyStudioView(load)
  const render = () => renderToStaticMarkup(createElement(View, { loading: 'waiting', name: 'map', onBack() {} }))
  expect(load).not.toHaveBeenCalled()
  await View.preload()
  expect(render()).toBe('<h1>map</h1>')
  expect(render()).toBe('<h1>map</h1>')
  expect(load).toHaveBeenCalledOnce()
})

it('loads the workspace on a direct cold render without a prior hover or preload', async () => {
  const load = vi.fn(async () => ({ default: () => createElement('article', null, 'opened') }))
  const View = lazyStudioView(load)
  const stream = await renderToReadableStream(createElement(View, { loading: 'pending', onBack() {} }))
  await stream.allReady
  const markup = await new Response(stream).text()
  expect(markup).toContain('<article>opened</article>')
  expect(load).toHaveBeenCalledOnce()
  expect(renderToStaticMarkup(createElement(View, { loading: 'pending', onBack() {} }))).toBe('<article>opened</article>')
  expect(load).toHaveBeenCalledOnce()
})

it('keeps a failed preload retryable and waits for the complete module', async () => {
  const load = vi.fn(async () => ({ default: () => createElement('article') }))
    .mockRejectedValueOnce(new Error('styles failed'))
  const View = lazyStudioView(load)
  await expect(View.preload()).rejects.toThrow('styles failed')
  await View.preload()
  expect(renderToStaticMarkup(createElement(View, { loading: 'waiting', onBack() {} }))).toBe('<article></article>')
  expect(load).toHaveBeenCalledTimes(2)
})
