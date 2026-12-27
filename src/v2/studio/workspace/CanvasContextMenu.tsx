import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import {
  BringToFront,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Grid3x3,
  Layers,
  Lock,
  Maximize2,
  Pipette,
  RotateCw,
  SendToBack,
  Trash2,
} from 'lucide-react'
import type { DistrictV2, Visibility, WorldViewV2 } from '@sceneweave/core'
import type { HitResult2D } from '@sceneweave/render-canvas2d'
import { describeHit2D } from '../eyedropper.js'
import './canvas-context-menu.css'

const VIEWPORT_MARGIN_PX = 8
const MAX_STACK_ROWS = 6

export interface CanvasContextMenuProps {
  x: number
  y: number
  view: WorldViewV2
  districts?: readonly DistrictV2[]
  hit: HitResult2D | null
  hits: readonly HitResult2D[]
  selectedItems: readonly HitResult2D[]
  locked: boolean
  canCopy: boolean
  canDuplicate: boolean
  canPaste: boolean
  canRotate: boolean
  canMirror: boolean
  canEyedropper: boolean
  canReorderZ: boolean
  visibilityTarget?: { visibility: Visibility; label?: string } | null
  canDelete: boolean
  showGrid: boolean
  canOnionSkin: boolean
  onionSkinLabel?: string
  onSelectHit: (hit: HitResult2D) => void
  onCopy: () => void
  onDuplicate: () => void
  onPasteHere: () => void
  onRotate: () => void
  onMirror: (axis: 'x' | 'y') => void
  onEyedropper: () => void
  onBringToFront: () => void
  onSendToBack: () => void
  onToggleVisibility: () => void
  onDelete: () => void
  onFitView: () => void
  onToggleGrid: () => void
  onCycleOnionSkin: () => void
  onClose: () => void
}

function sameHit(a: HitResult2D | null, b: HitResult2D): boolean {
  if (!a || a.kind !== b.kind || a.id !== b.id) return false
  if (a.kind === 'opening' && b.kind === 'opening') return a.wallId === b.wallId
  return true
}

export function CanvasContextMenu(props: CanvasContextMenuProps) {
  const {
    x,
    y,
    view,
    districts,
    hit,
    hits,
    selectedItems,
    locked,
    canCopy,
    canDuplicate,
    canPaste,
    canRotate,
    canMirror,
    canEyedropper,
    canReorderZ,
    visibilityTarget,
    canDelete,
    showGrid,
    canOnionSkin,
    onionSkinLabel,
    onSelectHit,
    onCopy,
    onDuplicate,
    onPasteHere,
    onRotate,
    onMirror,
    onEyedropper,
    onBringToFront,
    onSendToBack,
    onToggleVisibility,
    onDelete,
    onFitView,
    onToggleGrid,
    onCycleOnionSkin,
    onClose,
  } = props

  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const clamp = () => {
      const maxLeft = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - menu.offsetWidth - VIEWPORT_MARGIN_PX)
      const maxTop = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - menu.offsetHeight - VIEWPORT_MARGIN_PX)
      menu.style.left = `${Math.max(VIEWPORT_MARGIN_PX, Math.min(x, maxLeft))}px`
      menu.style.top = `${Math.max(VIEWPORT_MARGIN_PX, Math.min(y, maxTop))}px`
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target)) {
        onClose()
      }
    }
    clamp()
    menu.focus({ preventScroll: true })
    window.addEventListener('resize', clamp)
    window.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      window.removeEventListener('resize', clamp)
      window.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [x, y, hits.length, hit, selectedItems.length, onClose])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key === 'Tab') {
      onClose()
      return
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    if (!buttons.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = index < 0 ? (step > 0 ? 0 : buttons.length - 1) : (index + step + buttons.length) % buttons.length
      buttons[next]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      buttons[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      buttons[buttons.length - 1]?.focus()
    }
  }

  const run = (action: () => void) => () => {
    action()
    onClose()
  }

  const isBlank = !hit && selectedItems.length === 0
  const primary = hit ?? selectedItems[0] ?? null
  const header = isBlank
    ? { title: '画布空白处', kindLabel: '画布' }
    : selectedItems.length > 1
      ? { title: `已选 ${selectedItems.length} 项`, kindLabel: '多选' }
      : primary
        ? describeHit2D(view, primary, districts)
        : { title: '画布空白处', kindLabel: '画布' }

  const visibleStack = hits.length > 1 ? hits.slice(0, MAX_STACK_ROWS) : []
  const hasTransformGroup = !isBlank && (canRotate || canMirror || canEyedropper)
  const hasClipboardGroup = !isBlank && (canCopy || canDuplicate || canPaste)
  const hasOrderOrVisibility = !isBlank && (canReorderZ || !!visibilityTarget)
  const hasDelete = !isBlank && canDelete
  const showGroundViewGroup = !isBlank && hit?.kind === 'terrainArea' && selectedItems.length <= 1

  const visibilityLabel =
    visibilityTarget?.label ??
    (visibilityTarget?.visibility === 'gm' ? '设为公开' : '仅主持人可见')

  const showDividerAfterStack = visibleStack.length > 0 && (hasTransformGroup || hasClipboardGroup || hasOrderOrVisibility || hasDelete || isBlank)
  const showDividerBeforeClipboard = hasTransformGroup && hasClipboardGroup
  const showDividerBeforeOrder = (hasTransformGroup || hasClipboardGroup) && hasOrderOrVisibility
  const showDividerBeforeDelete = (hasTransformGroup || hasClipboardGroup || hasOrderOrVisibility) && hasDelete

  return (
    <div
      ref={menuRef}
      className="sw-cmenu"
      role="menu"
      tabIndex={-1}
      aria-label="画布快捷菜单"
      style={{ left: `${x}px`, top: `${y}px` }}
      onKeyDown={handleKeyDown}
    >
      <div className="sw-cmenu-header">
        <span className="sw-cmenu-title" title={header.title}>{header.title}</span>
        <span className="sw-cmenu-badges">
          {!isBlank && locked && (
            <span className="sw-cmenu-pill sw-cmenu-lock" title="所在图层已锁定">
              <Lock size={10} aria-hidden="true" />已锁定
            </span>
          )}
          <span className="sw-cmenu-pill">{header.kindLabel}</span>
        </span>
      </div>

      {visibleStack.length > 0 && (
        <div className="sw-cmenu-group" role="group" aria-label="拾取下方对象">
          <div className="sw-cmenu-section-label">
            {hits.length > MAX_STACK_ROWS ? `拾取下方对象（${MAX_STACK_ROWS}/${hits.length}）` : '拾取下方对象'}
          </div>
          {visibleStack.map((item, index) => {
            const desc = describeHit2D(view, item, districts)
            const active = sameHit(hit, item) || (!hit && selectedItems.some(sel => sameHit(sel, item)))
            return (
              <button
                key={`${item.kind}:${item.kind === 'opening' ? `${item.wallId}:` : ''}${item.id}`}
                type="button"
                role="menuitem"
                className="sw-cmenu-item sw-cmenu-stack-item"
                aria-current={active ? 'true' : undefined}
                onClick={run(() => onSelectHit(item))}
              >
                <span className="sw-cmenu-item-main">
                  <span className="sw-cmenu-stack-dot" aria-hidden="true" />
                  <span className="sw-cmenu-label" title={desc.title}>{desc.title}</span>
                </span>
                <span className="sw-cmenu-stack-meta">
                  <span>{desc.kindLabel}</span>
                  <span className="sw-cmenu-rank">{`${index + 1}/${hits.length}`}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {showDividerAfterStack && <div className="sw-cmenu-divider" role="separator" />}

      {isBlank ? (
        <>
          <div className="sw-cmenu-group">
            <button
              type="button"
              role="menuitem"
              className="sw-cmenu-item"
              disabled={!canPaste}
              onClick={run(onPasteHere)}
            >
              <span className="sw-cmenu-item-main">
                <ClipboardPaste size={14} aria-hidden="true" />
                <span className="sw-cmenu-label">粘贴到此位置</span>
              </span>
              <kbd className="sw-cmenu-kbd">Ctrl+V</kbd>
            </button>
          </div>
          <div className="sw-cmenu-divider" role="separator" />
          <div className="sw-cmenu-group">
            <button
              type="button"
              role="menuitem"
              className="sw-cmenu-item"
              onClick={run(onFitView)}
            >
              <span className="sw-cmenu-item-main">
                <Maximize2 size={14} aria-hidden="true" />
                <span className="sw-cmenu-label">适配全图</span>
              </span>
              <kbd className="sw-cmenu-kbd">Home</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              className="sw-cmenu-item"
              onClick={run(onToggleGrid)}
            >
              <span className="sw-cmenu-item-main">
                <Grid3x3 size={14} aria-hidden="true" />
                <span className="sw-cmenu-label">{showGrid ? '隐藏格线' : '显示格线'}</span>
              </span>
            </button>
            {canOnionSkin && (
              <button
                type="button"
                role="menuitem"
                className="sw-cmenu-item"
                onClick={run(onCycleOnionSkin)}
              >
                <span className="sw-cmenu-item-main">
                  <Layers size={14} aria-hidden="true" />
                  <span className="sw-cmenu-label">{onionSkinLabel ?? '跨层洋葱皮'}</span>
                </span>
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          {hasTransformGroup && (
            <div className="sw-cmenu-group">
              {canRotate && (
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  disabled={locked}
                  onClick={run(onRotate)}
                >
                  <span className="sw-cmenu-item-main">
                    <RotateCw size={14} aria-hidden="true" />
                    <span className="sw-cmenu-label">旋转 90°</span>
                  </span>
                  <kbd className="sw-cmenu-kbd">R</kbd>
                </button>
              )}
              {canMirror && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="sw-cmenu-item"
                    disabled={locked}
                    onClick={run(() => onMirror('x'))}
                  >
                    <span className="sw-cmenu-item-main">
                      <FlipHorizontal2 size={14} aria-hidden="true" />
                      <span className="sw-cmenu-label">水平镜像</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sw-cmenu-item"
                    disabled={locked}
                    onClick={run(() => onMirror('y'))}
                  >
                    <span className="sw-cmenu-item-main">
                      <FlipVertical2 size={14} aria-hidden="true" />
                      <span className="sw-cmenu-label">垂直镜像</span>
                    </span>
                  </button>
                </>
              )}
              {canEyedropper && (
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  onClick={run(onEyedropper)}
                >
                  <span className="sw-cmenu-item-main">
                    <Pipette size={14} aria-hidden="true" />
                    <span className="sw-cmenu-label">吸取样式</span>
                  </span>
                  <kbd className="sw-cmenu-kbd">I</kbd>
                </button>
              )}
            </div>
          )}

          {showDividerBeforeClipboard && <div className="sw-cmenu-divider" role="separator" />}

          {hasClipboardGroup && (
            <div className="sw-cmenu-group">
              {canCopy && (
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  onClick={run(onCopy)}
                >
                  <span className="sw-cmenu-item-main">
                    <Copy size={14} aria-hidden="true" />
                    <span className="sw-cmenu-label">复制</span>
                  </span>
                  <kbd className="sw-cmenu-kbd">Ctrl+C</kbd>
                </button>
              )}
              {canDuplicate && (
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  disabled={locked}
                  onClick={run(onDuplicate)}
                >
                  <span className="sw-cmenu-item-main">
                    <CopyPlus size={14} aria-hidden="true" />
                    <span className="sw-cmenu-label">创建副本</span>
                  </span>
                  <kbd className="sw-cmenu-kbd">Ctrl+D</kbd>
                </button>
              )}
              {canPaste && (
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  onClick={run(onPasteHere)}
                >
                  <span className="sw-cmenu-item-main">
                    <ClipboardPaste size={14} aria-hidden="true" />
                    <span className="sw-cmenu-label">粘贴到此位置</span>
                  </span>
                  <kbd className="sw-cmenu-kbd">Ctrl+V</kbd>
                </button>
              )}
            </div>
          )}

          {showDividerBeforeOrder && <div className="sw-cmenu-divider" role="separator" />}

          {hasOrderOrVisibility && (
            <div className="sw-cmenu-group">
              {canReorderZ && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="sw-cmenu-item"
                    disabled={locked}
                    onClick={run(onBringToFront)}
                  >
                    <span className="sw-cmenu-item-main">
                      <BringToFront size={14} aria-hidden="true" />
                      <span className="sw-cmenu-label">置于顶层</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sw-cmenu-item"
                    disabled={locked}
                    onClick={run(onSendToBack)}
                  >
                    <span className="sw-cmenu-item-main">
                      <SendToBack size={14} aria-hidden="true" />
                      <span className="sw-cmenu-label">置于底层</span>
                    </span>
                  </button>
                </>
              )}
              {visibilityTarget && (
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  disabled={locked}
                  onClick={run(onToggleVisibility)}
                >
                  <span className="sw-cmenu-item-main">
                    {visibilityTarget.visibility === 'gm'
                      ? <Eye size={14} aria-hidden="true" />
                      : <EyeOff size={14} aria-hidden="true" />}
                    <span className="sw-cmenu-label">{visibilityLabel}</span>
                  </span>
                </button>
              )}
            </div>
          )}

          {showDividerBeforeDelete && <div className="sw-cmenu-divider" role="separator" />}

          {hasDelete && (
            <div className="sw-cmenu-group">
              <button
                type="button"
                role="menuitem"
                className="sw-cmenu-item sw-cmenu-danger"
                disabled={locked}
                onClick={run(onDelete)}
              >
                <span className="sw-cmenu-item-main">
                  <Trash2 size={14} aria-hidden="true" />
                  <span className="sw-cmenu-label">删除</span>
                </span>
                <kbd className="sw-cmenu-kbd">Del</kbd>
              </button>
            </div>
          )}

          {showGroundViewGroup && (
            <>
              <div className="sw-cmenu-divider" role="separator" />
              <div className="sw-cmenu-group">
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  onClick={run(onFitView)}
                >
                  <span className="sw-cmenu-item-main">
                    <Maximize2 size={14} aria-hidden="true" />
                    <span className="sw-cmenu-label">适配全图</span>
                  </span>
                  <kbd className="sw-cmenu-kbd">Home</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sw-cmenu-item"
                  onClick={run(onToggleGrid)}
                >
                  <span className="sw-cmenu-item-main">
                    <Grid3x3 size={14} aria-hidden="true" />
                    <span className="sw-cmenu-label">{showGrid ? '隐藏格线' : '显示格线'}</span>
                  </span>
                </button>
                {canOnionSkin && (
                  <button
                    type="button"
                    role="menuitem"
                    className="sw-cmenu-item"
                    onClick={run(onCycleOnionSkin)}
                  >
                    <span className="sw-cmenu-item-main">
                      <Layers size={14} aria-hidden="true" />
                      <span className="sw-cmenu-label">{onionSkinLabel ?? '跨层洋葱皮'}</span>
                    </span>
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
