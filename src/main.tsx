import { Component, StrictMode } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { StudioApp } from './v2/studio/StudioApp.js'

class StudioErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    const home = new URL(import.meta.env.BASE_URL, window.location.origin).href
    return <main className="sw-recovery" role="alert">
      <img src={`${import.meta.env.BASE_URL}favicon.svg`} width="56" height="56" alt="" />
      <h1>织境暂时无法打开</h1>
      <div className="sw-actions">
        <a className="sw-button" href={home}>返回首页</a>
        <button className="sw-button sw-button-primary" type="button" onClick={() => window.location.reload()}>刷新重试</button>
      </div>
    </main>
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><StudioErrorBoundary><StudioApp /></StudioErrorBoundary></StrictMode>,
)
