import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** Make overflowing tool options discoverable with a mouse, touch or keyboard. */
export function DrawingOptions({ resetKey, actions, children }: { resetKey: string; actions?: ReactNode; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ before: false, after: false })

  useLayoutEffect(() => {
    const element = bar.current
    if (!element) return
    element.scrollLeft = 0
  }, [resetKey])

  useLayoutEffect(() => {
    const element = bar.current
    if (!element || !content.current) return
    const measure = () => {
      // Compare against the full track so the arrows cannot create their own overflow.
      const spare = (element.parentElement?.clientWidth ?? element.offsetWidth) - element.offsetWidth
      const overflow = element.scrollWidth - element.clientWidth > spare + 1
      const before = overflow && element.scrollLeft > 1
      const after = overflow && element.scrollLeft + element.clientWidth < element.scrollWidth - 1
      setEdges(prev => prev.before === before && prev.after === after ? prev : { before, after })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(content.current)
    element.addEventListener('scroll', measure)
    measure()
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', measure)
    }
  }, [])

  function move(direction: number) {
    const element = bar.current
    if (element) element.scrollBy({ left: direction * Math.max(120, element.clientWidth * .8) })
  }

  const overflow = edges.before || edges.after
  return <div className="sw-drawing-options">
    {actions && <div className="sw-drawing-actions">{actions}</div>}
    <div className="sw-options-track">
      {overflow && <button type="button" disabled={!edges.before} className="sw-options-arrow" aria-label="前面的绘制选项" onClick={() => move(-1)}>
        <ChevronLeft size={16} aria-hidden="true" />
      </button>}
      <div className="sw-draw-subbar" ref={bar} role="toolbar" aria-label="绘制选项">
        <div className="sw-options-content" ref={content}>{children}</div>
      </div>
      {overflow && <button type="button" disabled={!edges.after} className="sw-options-arrow" aria-label="更多绘制选项" onClick={() => move(1)}>
        <ChevronRight size={16} aria-hidden="true" />
      </button>}
    </div>
  </div>
}
