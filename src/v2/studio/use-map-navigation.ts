import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
import type { SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'
import type { StudioViewMode } from './studio-types.js'

export const movement = { w: '前进', s: '后退', a: '左移', d: '右移', q: '下降', e: '上升' }
export type MoveKey = keyof typeof movement
export type Bindings = Record<MoveKey, string>
export const defaults: Bindings = { w: 'w', s: 's', a: 'a', d: 'd', q: 'q', e: 'e' }
export const usableKey = /^[wasdqehijkxzyc]$/
export function loadBindings(): Bindings {
  try {
    const keys = JSON.parse(localStorage.getItem('sceneweave.navigation') ?? 'null')
    const values = Object.keys(defaults).map(k => keys?.[k])
    if (values.every(v => typeof v === 'string' && usableKey.test(v)) && new Set(values).size === values.length) return keys
  } catch { /* Private browsing can disable local storage. */ }
  return defaults
}

export function inControl(event: KeyboardEvent) {
  return event.isComposing || (event.target instanceof HTMLElement &&
    (event.target.isContentEditable || !!event.target.closest('input, textarea, select, dialog, [role="dialog"], [role="menu"]')))
}

export function useMapNavigation(mode: StudioViewMode, editor: RefObject<SceneweaveCanvas2DEditor | null>,
  engine: SceneweaveThreeEngine | undefined, blocked: boolean, gm: boolean, onRadial: (index: number) => void) {
  const active = useRef<'2d' | '3d'>('2d')
  const [linked, setLinked] = useState(false)
  const [radial, setRadial] = useState<number | null>(null)
  const [bindings, setBindings] = useState(loadBindings)
  const choose = useEffectEvent(onRadial)
  const space = useRef(false)
  useEffect(() => {
    if (blocked) return
    let frame = 0, last = 0, hold = 0
    let wheel = false, sector = -1
    let fast = false
    const keys = new Set<MoveKey>()
    const sync = () => {
      const plan = editor.current
      if (mode !== 'split' || !linked || !plan || !engine?.navigationEnabled) return
      const a = plan.getViewport().centerMm, b = engine.getPlanCenter()
      if (Math.hypot(a.x - b.x, a.y - b.y) < 1) return
      if (active.current === '2d') engine.centerOn(a)
      else plan.centerOn(b)
    }
    function tick(time: number) {
      const dt = last ? Math.min(.05, (time - last) / 1000) : 1 / 60
      last = time
      const three = mode === '3d' || (mode === 'split' && active.current === '3d')
      const x = +keys.has('d') - +keys.has('a')
      const y = +keys.has('w') - +keys.has('s')
      const z = three ? +keys.has('e') - +keys.has('q') : 0
      const distance = dt * (fast ? 2.5 : 1) / (Math.hypot(x, y, z) || 1)
      if (x || y || z) {
        if (three) engine?.moveCamera(x * distance, y * distance, z * distance)
        else editor.current?.panByPixels(x * distance * 540, -y * distance * 540)
      }
      sync()
      frame = keys.size || (linked && mode === 'split') ? requestAnimationFrame(tick) : 0
    }
    function clear() {
      keys.clear()
      last = 0
      fast = space.current = wheel = false
      window.clearTimeout(hold)
      hold = 0
      setRadial(null)
    }
    function down(event: KeyboardEvent) {
      if ((mode !== '2d' && engine && !engine.navigationEnabled) || event.defaultPrevented || inControl(event) || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.code === 'Space') space.current = true
      if (event.key === 'Tab' && !event.shiftKey && gm) {
        if (event.repeat) { event.preventDefault(); return }
        hold = window.setTimeout(() => { wheel = true; sector = -1; setRadial(-1) }, 260)
        return
      }
      if (wheel && event.key === 'Escape') { clear(); event.preventDefault(); return }
      fast = event.shiftKey
      const key = (Object.keys(defaults) as MoveKey[]).find(k => bindings[k] === event.key.toLowerCase())
      if (!key) return
      event.preventDefault()
      if (event.repeat || keys.has(key)) return
      keys.add(key)
      // A short press must move even if the next WebGL frame arrives after keyup.
      if (keys.size === 1) {
        cancelAnimationFrame(frame)
        last = 0
        tick(performance.now())
      }
    }
    function up(event: KeyboardEvent) {
      if (event.code === 'Space') space.current = false
      if (event.key === 'Tab') {
        if (wheel && sector >= 0) choose(sector)
        clear()
      }
      fast = event.shiftKey
      for (const key of keys) if (bindings[key] === event.key.toLowerCase()) keys.delete(key)
    }
    function move(event: PointerEvent) {
      if (!wheel) return
      const dx = event.clientX - innerWidth / 2, dy = event.clientY - innerHeight / 2
      sector = Math.hypot(dx, dy) < 32 ? -1 : (Math.round(Math.atan2(dx, -dy) * 4 / Math.PI) + 8) % 8
      setRadial(sector)
    }
    function focus() {
      if (document.activeElement?.closest('input, textarea, select, [contenteditable], dialog')) keys.clear()
    }
    if (linked && mode === 'split') frame = requestAnimationFrame(tick)
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('pointermove', move)
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', clear)
    document.addEventListener('focusin', focus)
    return () => {
      clear()
      cancelAnimationFrame(frame)
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
      document.removeEventListener('focusin', focus)
    }
  }, [mode, engine, editor, blocked, linked, gm, bindings])
  return { active, linked, setLinked, radial, space, bindings, setBindings }
}
