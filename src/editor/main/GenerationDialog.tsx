import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Scan, X } from 'lucide-react'
import type { BoundsMm, SizeMm } from '../../shared/model/scene'
import { isTerrainGenerationSize } from '../../shared/terrain-generation/recipe-capabilities'
import './generation-dialog.css'

const scaleChoices = [
  { label: '小场景', size: { width: 14000, height: 10000 } },
  { label: '中场景', size: { width: 24000, height: 18000 } },
  { label: '大场景', size: { width: 36000, height: 24000 } },
  { label: '铺满当前楼层', size: null },
] as const

function fitGenerationScale(task: string, size: SizeMm | null, floor: BoundsMm, current: BoundsMm): BoundsMm | null {
  const terrain = task === 'natural' || task === 'composition'
  const minWidth = terrain ? 24000 : task === 'mixed' ? 20000 : 1000
  const minHeight = terrain ? 18000 : minWidth
  const maxWidth = terrain ? 120000 : task === 'mixed' ? 100000 : 200000
  const maxHeight = terrain ? 90000 : maxWidth
  const requested = size ?? floor
  let width = Math.min(floor.width, maxWidth, Math.max(minWidth, requested.width))
  let height = Math.min(floor.height, maxHeight, Math.max(minHeight, requested.height))
  if (terrain) {
    height = Math.min(height, width)
    width = Math.min(width, Math.floor(height * 1.8))
    if (!isTerrainGenerationSize({ width, height })) return null
  }
  if (width < minWidth || height < minHeight) return null

  return {
    x: size ? Math.min(Math.max(current.x, floor.x), floor.x + floor.width - width) : floor.x,
    y: size ? Math.min(Math.max(current.y, floor.y), floor.y + floor.height - height) : floor.y,
    width,
    height,
  }
}

const sameBounds = (a: BoundsMm, b: BoundsMm) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
const metres = ({ width, height }: SizeMm) => `${width / 1000} × ${height / 1000} 米`

export function GenerationSizeControls({ task, floorName, floorBounds, bounds, disabled, pickDisabled, onPick, onChange }: {
  task: string; floorName: string; floorBounds: BoundsMm; bounds: BoundsMm
  disabled: boolean; pickDisabled: boolean; onPick: () => void; onChange: (next: BoundsMm) => void
}) {
  const heading = useId()
  const [picked, setPicked] = useState<{ label: string; bounds: BoundsMm }>()
  const choices = scaleChoices.map(choice => ({ ...choice, fitted: fitGenerationScale(task, choice.size, floorBounds, bounds) }))
  const activeLabel = picked && sameBounds(picked.bounds, bounds) ? picked.label
    : choices.find(({ size, fitted }) => fitted && sameBounds(fitted, bounds)
      && (!size || size.width === bounds.width && size.height === bounds.height))?.label

  return <section className="generation-location" aria-label="当前画布生成范围">
    <div className="generation-location-heading">
      <strong id={heading}>场景规模</strong>
      <span>加入「{floorName}」</span>
    </div>
    <div className="generation-location-actions">
      <div className="generation-scale-pills" role="group" aria-labelledby={heading}>
        {choices.map(({ label, size, fitted }) => {
          const displayedSize = fitted ?? size
          return <button key={label} type="button" className="generation-scale-pill"
            aria-pressed={activeLabel === label} disabled={disabled || !fitted} onClick={() => {
              if (!fitted) return
              setPicked({ label, bounds: fitted })
              if (!sameBounds(fitted, bounds)) onChange(fitted)
            }}>
            <span>{label}</span>
            {displayedSize && <small>{metres(displayedSize)}</small>}
          </button>
        })}
      </div>
      <button type="button" className="secondary generation-location-pick" disabled={pickDisabled} onClick={onPick}>
        <Scan size={15} aria-hidden="true"/>在画布框选
      </button>
    </div>
    {!choices.some(choice => choice.fitted) && <p className="asset-muted">当前楼层容不下此类场景的最小尺寸。</p>}
    <details className="workspace-advanced generation-location-exact">
      <summary>精确坐标与尺寸（当前 {metres(bounds)}）</summary>
      <div className="generation-location-fields">
        {([['x', '左上 X'], ['y', '左上 Y'], ['width', '占地宽'], ['height', '占地高']] as const).map(([key, label]) =>
          <label key={key}>{label}（米）<input type="number" step="0.001" min={key === 'width' || key === 'height' ? '1' : undefined}
            value={bounds[key] / 1000} disabled={disabled} onChange={event => {
              setPicked(undefined)
              onChange({ ...bounds, [key]: Math.round(Number(event.target.value) * 1000) })
            }}/></label>)}
      </div>
    </details>
  </section>
}

export default function GenerationDialog({ open, title, onClose, children }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => {
    const dialog = ref.current!
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  return <dialog ref={ref} className="workspace-modal generation-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onInvalid={event => {
      if (!(event.target instanceof HTMLElement)) return
      // Reveal folded fields so native validation can focus the invalid input.
      for (let details = event.target.closest('details'); details; details = details.parentElement?.closest('details') ?? null) {
        details.open = true
      }
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
      event.stopPropagation()
    }}>
    <header className="generation-dialog-header">
      <h2 id={heading}>{title}</h2>
      <button className="icon-button" type="button" aria-label="关闭生成设置" onClick={onClose}><X size={18} aria-hidden="true"/></button>
    </header>
    <div className="generation-dialog-body">{children}</div>
  </dialog>
}
