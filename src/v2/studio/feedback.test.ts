import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearToasts, DEFAULT_TOAST_DURATION_MS, dismissToast, getToastsSnapshot, MAX_VISIBLE_TOASTS,
  notifyToast, subscribeToasts,
} from './feedback.js'

describe('tiered feedback toast store', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearToasts()
  })

  afterEach(() => {
    clearToasts()
    vi.useRealTimers()
  })

  it('adds toasts with default tone and duration and auto-dismisses', () => {
    const id = notifyToast('请点击在墙体上放置门窗。', { suggestion: '先选墙体再重试' })
    expect(id).toBeGreaterThan(0)
    expect(getToastsSnapshot()).toEqual([{
      id,
      message: '请点击在墙体上放置门窗。',
      suggestion: '先选墙体再重试',
      tone: 'warning',
      durationMs: DEFAULT_TOAST_DURATION_MS,
    }])

    vi.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS - 1)
    expect(getToastsSnapshot()).toHaveLength(1)

    vi.advanceTimersByTime(1)
    expect(getToastsSnapshot()).toEqual([])
  })

  it('deduplicates identical active messages and refreshes their timer', () => {
    const firstId = notifyToast('此处与已有门窗重叠', { tone: 'warning', durationMs: 3000 })
    vi.advanceTimersByTime(2000)

    const secondId = notifyToast('此处与已有门窗重叠', { tone: 'error', durationMs: 3000 })
    expect(secondId).toBe(firstId)
    expect(getToastsSnapshot()).toHaveLength(1)
    expect(getToastsSnapshot()[0].tone).toBe('error')

    // Original timer would have expired at +1000ms; refreshed timer stays alive until +3000ms.
    vi.advanceTimersByTime(2000)
    expect(getToastsSnapshot()).toHaveLength(1)

    vi.advanceTimersByTime(1000)
    expect(getToastsSnapshot()).toEqual([])
  })

  it('caps the visible stack at MAX_VISIBLE_TOASTS by evicting oldest toasts', () => {
    expect(MAX_VISIBLE_TOASTS).toBe(2)
    const listener = vi.fn()
    const unsubscribe = subscribeToasts(listener)

    const id1 = notifyToast('第一条提示')
    const id2 = notifyToast('第二条提示')
    const id3 = notifyToast('第三条提示')

    expect(getToastsSnapshot().map(t => t.id)).toEqual([id2, id3])
    expect(getToastsSnapshot().some(t => t.id === id1)).toBe(false)
    expect(listener).toHaveBeenCalledTimes(3)

    unsubscribe()
  })

  it('supports manual dismiss and clearToasts()', () => {
    const id1 = notifyToast('提示 A', { tone: 'info' })
    notifyToast('提示 B', { tone: 'error' })

    dismissToast(id1)
    expect(getToastsSnapshot().map(t => t.message)).toEqual(['提示 B'])

    // Dismissing an unknown id is a safe no-op.
    dismissToast(999999)
    expect(getToastsSnapshot()).toHaveLength(1)

    clearToasts()
    expect(getToastsSnapshot()).toEqual([])

    // Advancing past original duration should not throw or emit extra updates.
    const listener = vi.fn()
    const unsubscribe = subscribeToasts(listener)
    vi.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS * 2)
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('ignores blank messages', () => {
    expect(notifyToast('   ')).toBe(-1)
    expect(getToastsSnapshot()).toEqual([])
  })
})
