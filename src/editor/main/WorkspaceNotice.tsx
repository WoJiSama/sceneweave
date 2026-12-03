import { useEffect, useState } from 'react'
import { X } from 'lucide-react'

type NoticeProps = {
  message: string; transient: boolean; onDismiss: () => void
}
type DismissibleNoticeProps = NoticeProps & {
  className?: string; label?: string; state?: string; dismissLabel?: string
}

export default function WorkspaceNotice(props: NoticeProps) {
  return <Notice {...props} floating={props.transient}/>
}

export function DismissibleNotice(props: DismissibleNoticeProps) {
  return <Notice {...props}/>
}

function Notice({ message, transient, onDismiss, className = 'asset-notice', label, state, dismissLabel = '关闭工坊提示', floating = false }: DismissibleNoticeProps & { floating?: boolean }) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!transient || !onDismiss || hovered || focused) return
    const timer = window.setTimeout(onDismiss, floating ? 3600 : 8000)
    return () => window.clearTimeout(timer)
  }, [message, transient, hovered, focused, onDismiss, floating])
  return <div className={className} role={transient ? 'status' : 'alert'} aria-label={label} data-state={state} data-floating={floating || undefined}
    style={transient && !floating ? { alignItems: 'center', flexWrap: 'nowrap', paddingBlock: 2, overflowWrap: 'anywhere' } : undefined}
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
    }}>
    <span>{message}</span><button type="button" aria-label={dismissLabel} onClick={onDismiss}><X size={14} aria-hidden="true"/></button>
  </div>
}
