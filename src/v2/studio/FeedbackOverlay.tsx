import { type ReactNode, useSyncExternalStore } from 'react'
import { AlertTriangle, Info, X, XCircle } from 'lucide-react'
import { dismissToast, getToastsSnapshot, subscribeToasts, type FeedbackToast, type FeedbackTone } from './feedback.js'
import './feedback.css'

export interface FeedbackOverlayProps {
  /** Optional externally controlled toasts; defaults to the global feedback store. */
  toasts?: readonly FeedbackToast[]
  /** Optional handler when external toasts are passed. */
  onDismissToast?: (id: number) => void
  /** L3 persistent alert banner message for serious errors (save/import/corrupt archive/WebGL crash). */
  alert?: string | null
  /** Optional action buttons rendered inside the L3 persistent alert banner. */
  alertActions?: ReactNode
  /** Optional close callback for the L3 persistent alert banner. */
  onDismissAlert?: () => void
  className?: string
}

const EMPTY_TOASTS: readonly FeedbackToast[] = []

function ToneIcon({ tone }: { tone: FeedbackTone }) {
  if (tone === 'error') return <XCircle size={16} aria-hidden="true" />
  if (tone === 'info') return <Info size={16} aria-hidden="true" />
  return <AlertTriangle size={16} aria-hidden="true" />
}

export function useFeedbackToasts(): readonly FeedbackToast[] {
  return useSyncExternalStore(subscribeToasts, getToastsSnapshot, () => EMPTY_TOASTS)
}

/**
 * Unified tiered feedback overlay for both GM and player preview modes.
 * - L2: Auto-dismiss toasts stacked cleanly at top-center (max 2, non-blocking).
 * - L3: Optional persistent alert banner for critical save/import/runtime failures.
 */
export function FeedbackOverlay({
  toasts,
  onDismissToast,
  alert,
  alertActions,
  onDismissAlert,
  className,
}: FeedbackOverlayProps) {
  const storeToasts = useFeedbackToasts()
  const visibleToasts = toasts ?? storeToasts
  const handleDismiss = onDismissToast ?? dismissToast

  if (!alert && visibleToasts.length === 0) return null

  return (
    <div className={className ? `sw-feedback-layer ${className}` : 'sw-feedback-layer'}>
      {alert && (
        <div className="sw-feedback-alert" role="alert" aria-live="assertive">
          <span className="sw-feedback-icon" aria-hidden="true">
            <XCircle size={16} />
          </span>
          <span className="sw-feedback-alert-text">{alert}</span>
          {alertActions && <div className="sw-feedback-alert-actions">{alertActions}</div>}
          {onDismissAlert && (
            <button
              type="button"
              className="sw-feedback-close"
              aria-label="关闭警告"
              onClick={onDismissAlert}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {visibleToasts.length > 0 && (
        <div className="sw-feedback-toasts" aria-atomic="false">
          {visibleToasts.map(toast => (
            <div
              key={toast.id}
              className="sw-feedback-toast"
              data-tone={toast.tone}
              role={toast.tone === 'info' ? 'status' : 'alert'}
              aria-live={toast.tone === 'info' ? 'polite' : 'assertive'}
            >
              <span className="sw-feedback-icon" aria-hidden="true">
                <ToneIcon tone={toast.tone} />
              </span>
              <div className="sw-feedback-toast-body">
                <span className="sw-feedback-toast-message">{toast.message}</span>
                {toast.suggestion && <span className="sw-feedback-toast-suggestion">{toast.suggestion}</span>}
              </div>
              <button
                type="button"
                className="sw-feedback-close"
                aria-label="关闭提示"
                onClick={() => handleDismiss(toast.id)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
