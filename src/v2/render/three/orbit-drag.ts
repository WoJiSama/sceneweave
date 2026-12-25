import { MathUtils } from 'three'

export type ControlPreset = 'standard' | 'classic'

export function isOrbitGesture(preset: ControlPreset, button: number, alt: boolean, shift: boolean) {
  return preset === 'classic' ? button === 2 : button === 1 && !shift || button === 0 && alt
}

export function edgeOrbitSpeed(coordinate: number, low: number, high: number): number {
  const band = Math.min(24, (high - low) / 3)
  if (band <= 0) return 0
  const left = MathUtils.clamp((low + band - coordinate) / band, 0, 1)
  const right = MathUtils.clamp((coordinate - high + band) / band, 0, 1)
  return (right - left) * 1.9
}

type Drag = { id: number; startX: number; startY: number; x: number; y: number; active: boolean; rebase: boolean }

export class OrbitDrag {
  private drag?: Drag
  private readonly document: Document
  private readonly events = new AbortController()
  preset: ControlPreset = 'standard'

  constructor(private readonly canvas: HTMLCanvasElement, private readonly enabled: () => boolean,
    private readonly rotate: (x: number, y: number) => void,
    private readonly start: () => void, private readonly end: () => void) {
    this.document = canvas.ownerDocument
    const capture = { capture: true, signal: this.events.signal }
    canvas.addEventListener('pointerdown', this.down, capture)
    this.document.addEventListener('pointermove', this.move, capture)
    this.document.addEventListener('pointerup', this.stopPointer, capture)
    this.document.addEventListener('pointercancel', this.stopPointer, capture)
    this.document.addEventListener('pointerlockchange', this.lockChanged, capture)
    this.document.defaultView?.addEventListener('blur', this.stop, { signal: this.events.signal })
  }

  dispose() {
    this.stop()
    this.events.abort()
  }

  private readonly down = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || this.drag || !this.enabled() ||
        !isOrbitGesture(this.preset, event.button, event.altKey, event.shiftKey)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    this.drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, rebase: false }
    this.canvas.setPointerCapture(event.pointerId)
  }

  private readonly move = (event: PointerEvent) => {
    const drag = this.drag
    if (!drag || event.pointerId !== drag.id) return
    if (!this.enabled()) { this.stop(); return }
    if (!event.buttons) { this.stop(); return }
    event.stopImmediatePropagation()
    if (!drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return
    if (!drag.active) {
      drag.active = true
      this.start()
      void this.requestLock(drag)
    }
    const locked = this.document.pointerLockElement === this.canvas
    if (!locked && drag.rebase) {
      drag.x = event.clientX
      drag.y = event.clientY
      drag.rebase = false
      return
    }
    const scale = 2 * Math.PI / Math.max(1, this.canvas.clientHeight)
    this.rotate(scale * (locked ? event.movementX : event.clientX - drag.x),
      scale * (locked ? event.movementY : event.clientY - drag.y))
    if (!locked) {
      drag.x = event.clientX
      drag.y = event.clientY
    }
  }

  private async requestLock(drag: Drag) {
    if (!this.canvas.requestPointerLock) return
    try {
      await this.canvas.requestPointerLock({ unadjustedMovement: true })
    } catch {
      if (this.drag !== drag) return
      try { await this.canvas.requestPointerLock() } catch { return }
    }
    if (this.drag !== drag && !this.drag && this.document.pointerLockElement === this.canvas) this.document.exitPointerLock()
  }

  private readonly lockChanged = () => {
    if (this.document.pointerLockElement === this.canvas) {
      // Older browsers signal success only via this event, potentially after
      // a quick release or blur has already ended the gesture.
      if (!this.drag?.active) this.document.exitPointerLock()
    } else if (this.drag) this.drag.rebase = true
  }

  private readonly stopPointer = (event: PointerEvent) => {
    if (this.drag?.id === event.pointerId) this.stop()
  }

  readonly stop = () => {
    const drag = this.drag
    if (!drag) return
    this.drag = undefined
    if (this.canvas.hasPointerCapture(drag.id)) this.canvas.releasePointerCapture(drag.id)
    if (this.document.pointerLockElement === this.canvas) this.document.exitPointerLock()
    if (drag.active) this.end()
  }

  tick(dt: number) {
    const drag = this.drag
    if (!drag?.active) return
    if (!this.enabled()) { this.stop(); return }
    if (this.document.pointerLockElement === this.canvas) return
    const rect = this.canvas.getBoundingClientRect()
    this.rotate(dt * edgeOrbitSpeed(drag.x, rect.left, rect.right), dt * edgeOrbitSpeed(drag.y, rect.top, rect.bottom))
  }
}
