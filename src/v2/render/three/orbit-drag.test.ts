import { describe, expect, it, vi } from 'vitest'
import { edgeOrbitSpeed, isOrbitGesture, OrbitDrag } from './orbit-drag.js'

describe('orbit gestures', () => {
  it('reserves right-click in the standard preset and keeps middle-button pan in classic', () => {
    expect(isOrbitGesture('standard', 2, false, false)).toBe(false)
    expect(isOrbitGesture('standard', 1, false, false)).toBe(true)
    expect(isOrbitGesture('standard', 1, false, true)).toBe(false)
    expect(isOrbitGesture('standard', 0, true, false)).toBe(true)
    expect(isOrbitGesture('classic', 2, false, false)).toBe(true)
    expect(isOrbitGesture('classic', 1, false, false)).toBe(false)
  })

  it('releases a late event-only lock after pointerup', async () => {
    const doc = Object.assign(new EventTarget(), { pointerLockElement: null as EventTarget | null, exitPointerLock: vi.fn() })
    const canvas = Object.assign(new EventTarget(), {
      ownerDocument: doc, clientHeight: 400, requestPointerLock: vi.fn(() => undefined),
      setPointerCapture: vi.fn(), hasPointerCapture: () => false,
    })
    const drag = new OrbitDrag(canvas as unknown as HTMLCanvasElement, () => true, vi.fn(), vi.fn(), vi.fn())
    const pointer = (type: string, x: number) => Object.assign(new Event(type), {
      pointerId: 1, pointerType: 'mouse', button: 1, buttons: 4, clientX: x, clientY: 200,
    })
    canvas.dispatchEvent(pointer('pointerdown', 20))
    doc.dispatchEvent(pointer('pointermove', 40))
    await Promise.resolve()
    expect(canvas.requestPointerLock).toHaveBeenCalledOnce()
    doc.dispatchEvent(pointer('pointerup', 40))
    doc.pointerLockElement = canvas
    doc.dispatchEvent(new Event('pointerlockchange'))
    expect(doc.exitPointerLock).toHaveBeenCalledOnce()
    drag.dispose()
  })

  it('tries both lock modes and continues turning at a stationary edge after rejection', async () => {
    const win = new EventTarget()
    const doc = Object.assign(new EventTarget(), { defaultView: win, pointerLockElement: null })
    let captured = false
    const requestPointerLock = vi.fn().mockRejectedValue(new Error('Lock unavailable'))
    const canvas = Object.assign(new EventTarget(), {
      ownerDocument: doc, clientHeight: 400, requestPointerLock,
      setPointerCapture: () => { captured = true },
      releasePointerCapture: () => { captured = false },
      hasPointerCapture: () => captured,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 400 }),
    })
    const rotate = vi.fn()
    const drag = new OrbitDrag(canvas as unknown as HTMLCanvasElement, () => true, rotate, () => {}, () => {})
    const pointer = (type: string, x: number) => Object.assign(new Event(type), {
      pointerId: 1, pointerType: 'mouse', button: 1, buttons: 4, clientX: x, clientY: 200,
    })
    canvas.dispatchEvent(pointer('pointerdown', 780))
    doc.dispatchEvent(pointer('pointermove', 782))
    expect(requestPointerLock).toHaveBeenCalledTimes(0)
    doc.dispatchEvent(pointer('pointermove', 799))
    await Promise.resolve()
    expect(requestPointerLock.mock.calls).toEqual([[{ unadjustedMovement: true }], []])
    rotate.mockClear()
    const dt = 1 / 60
    drag.tick(dt)
    expect(rotate).toHaveBeenCalledExactlyOnceWith(dt * edgeOrbitSpeed(799, 0, 800), 0)
    win.dispatchEvent(new Event('blur'))
    expect(captured).toBe(false)
    rotate.mockClear()
    drag.tick(1 / 60)
    expect(rotate).toHaveBeenCalledTimes(0)
    drag.dispose()
  })
})
