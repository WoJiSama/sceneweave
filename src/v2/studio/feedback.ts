export type FeedbackTone = 'warning' | 'error' | 'info'

export interface FeedbackToast {
  id: number
  message: string
  suggestion?: string
  tone: FeedbackTone
  durationMs: number
}

export interface NotifyToastOptions {
  suggestion?: string
  tone?: FeedbackTone
  durationMs?: number
}

export const DEFAULT_TOAST_DURATION_MS = 3500
export const MAX_VISIBLE_TOASTS = 2

let nextToastId = 1
let activeToasts: readonly FeedbackToast[] = []
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function clearTimer(id: number): void {
  const timer = toastTimers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    toastTimers.delete(id)
  }
}

function scheduleDismiss(id: number, durationMs: number): void {
  clearTimer(id)
  if (durationMs > 0) {
    toastTimers.set(id, setTimeout(() => {
      dismissToast(id)
    }, durationMs))
  }
}

function normalizeDuration(durationMs?: number): number {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return DEFAULT_TOAST_DURATION_MS
  return Math.max(0, Math.round(durationMs))
}

/**
 * Push an L2 auto-dismiss toast notification.
 * Duplicate messages refresh the active toast's timer instead of stacking.
 * At most {@link MAX_VISIBLE_TOASTS} toasts remain visible at once.
 */
export function notifyToast(message: string, options: NotifyToastOptions = {}): number {
  const trimmed = message.trim()
  if (!trimmed) return -1

  const existingIndex = activeToasts.findIndex(toast => toast.message === trimmed)
  if (existingIndex >= 0) {
    const existing = activeToasts[existingIndex]
    const durationMs = options.durationMs !== undefined ? normalizeDuration(options.durationMs) : existing.durationMs
    const suggestion = options.suggestion !== undefined ? options.suggestion : existing.suggestion
    const updated: FeedbackToast = {
      id: existing.id,
      message: existing.message,
      ...(suggestion ? { suggestion } : {}),
      tone: options.tone ?? existing.tone,
      durationMs,
    }
    const next = [...activeToasts]
    next[existingIndex] = updated
    activeToasts = next
    scheduleDismiss(existing.id, durationMs)
    emit()
    return existing.id
  }

  const id = nextToastId++
  const durationMs = normalizeDuration(options.durationMs)
  const toast: FeedbackToast = {
    id,
    message: trimmed,
    ...(options.suggestion ? { suggestion: options.suggestion } : {}),
    tone: options.tone ?? 'warning',
    durationMs,
  }

  const next = [...activeToasts, toast]
  while (next.length > MAX_VISIBLE_TOASTS) {
    const dropped = next.shift()
    if (dropped) clearTimer(dropped.id)
  }
  activeToasts = next
  scheduleDismiss(id, durationMs)
  emit()
  return id
}

/** Dismiss a specific toast by id. */
export function dismissToast(id: number): void {
  clearTimer(id)
  const index = activeToasts.findIndex(toast => toast.id === id)
  if (index < 0) return
  activeToasts = activeToasts.filter(toast => toast.id !== id)
  emit()
}

/** Clear all active toasts (call on the next valid edit). */
export function clearToasts(): void {
  for (const timer of toastTimers.values()) clearTimeout(timer)
  toastTimers.clear()
  if (!activeToasts.length) return
  activeToasts = []
  emit()
}

/** Subscribe to toast stack changes. Returns an unsubscribe function. */
export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Snapshot selector compatible with `useSyncExternalStore`. */
export function getToastsSnapshot(): readonly FeedbackToast[] {
  return activeToasts
}
