import { useMemo } from 'react'
import { X } from 'lucide-react'
import { filterWorldForAudience, isLayerLocked, type WorldDocumentV2, type WorldViewV2 } from '@sceneweave/core'
import { innPlan, innStep, type PracticeAction } from './inn-practice.js'
import './inn-guide.css'

export default function InnGuide({ doc, view, onAction, onExit }: {
  doc: WorldDocumentV2
  view: WorldViewV2
  onAction: (action: PracticeAction) => void
  onExit: () => void
}) {
  const step = useMemo(() => innStep(view, filterWorldForAudience(doc, 'player', view.floor.id)), [view, doc])
  const { action } = step
  const locked = 'wall' in action ? isLayerLocked(doc, action.wall.layerId)
    : 'room' in action && isLayerLocked(doc, action.room.layerId)
  return <section className="sw-inn-guide" aria-label="河畔旅店制图练习">
    <header>
      <strong>河畔旅店</strong>
      <span>{step.index} / 9</span>
      <button type="button" className="sw-icon-button" title="退出练习，保留地图" aria-label="退出练习" onClick={onExit}>
        <X size={14} aria-hidden="true" />
      </button>
    </header>
    <progress aria-label="制图进度" max={9} value={step.index} />
    <div aria-live="polite">
      <strong>{step.title}</strong>
      <p>{locked ? '对应图层已锁定，请在「图层」中解锁再继续。' : step.text}</p>
    </div>
    <div className="sw-modal-actions">
      {action.kind === 'room' && <button type="button" className="sw-button"
        onClick={() => onAction({ kind: 'tool', tool: 'room' })}>手绘房间</button>}
      <button type="button" className="sw-button" disabled={locked} onClick={() => onAction(action)}>{step.label}</button>
    </div>
    <details>
      <summary>查看示意图 · 12 × 8 米</summary>
      <img src={innPlan} alt="左边是大厅，右上为账房，右下为秘密库房，南侧有正门" />
    </details>
  </section>
}
