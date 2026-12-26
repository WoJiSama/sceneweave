import { Brush, Combine, Eraser, Layers } from 'lucide-react'
import type { RoomCarveKind } from '@sceneweave/core'

export type CarveOperation = 'add' | 'erase'
export type CarveShape = 'brush' | 'rect' | 'polygon' | 'circle'

export interface CarveBarControlsProps {
  carveKind: RoomCarveKind
  operation: CarveOperation
  shape: CarveShape
  brushWidthMm: number
  mergeExplicit: boolean
  subterraneanBackdrop: boolean
  onCarveKindChange: (kind: RoomCarveKind) => void
  onOperationChange: (op: CarveOperation) => void
  onShapeChange: (shape: CarveShape) => void
  onBrushWidthChange: (mm: number) => void
  onMergeExplicitChange: (merge: boolean) => void
  onSubterraneanChange: (enabled: boolean) => void
}

const CARVE_KINDS = [
  ['room', '常规', '普通房间'],
  ['dungeon', '地城', '石砌地城'],
  ['cavern', '洞穴', '天然洞穴'],
] as const

const CARVE_OPERATIONS = [
  ['add', '加画', Brush],
  ['erase', '擦除', Eraser],
] as const

const BASE_SHAPES = [
  ['brush', '画笔'],
  ['rect', '矩形'],
  ['polygon', '多边形'],
] as const

const CIRCLE_SHAPE = ['circle', '圆塔'] as const

function formatMeters(mm: number): string {
  return (mm / 1000).toFixed(1) + 'm'
}

export function CarveBarControls(props: CarveBarControlsProps) {
  const {
    carveKind,
    operation,
    shape,
    brushWidthMm,
    mergeExplicit,
    subterraneanBackdrop,
    onCarveKindChange,
    onOperationChange,
    onShapeChange,
    onBrushWidthChange,
    onMergeExplicitChange,
    onSubterraneanChange,
  } = props

  const allowCircle = carveKind === 'room' && operation === 'add'
  const shapes = allowCircle ? [...BASE_SHAPES, CIRCLE_SHAPE] : BASE_SHAPES
  const showMerge = operation === 'add' && (shape === 'rect' || shape === 'polygon') && carveKind === 'room'
  const brushReadout = formatMeters(brushWidthMm)

  return <div className="sw-ws-carve" role="group" aria-label="空间雕琢控制">
    <div className="sw-ws-segments" role="group" aria-label="空间形态">
      {CARVE_KINDS.map(([kind, label, fullLabel]) => (
        <button key={kind} type="button" data-carve-kind={kind} aria-label={fullLabel} title={fullLabel}
          aria-pressed={carveKind === kind}
          onClick={() => onCarveKindChange(kind)}>
          {label}
        </button>
      ))}
    </div>
    <div className="sw-ws-segments" role="group" aria-label="雕琢模式"
      title="X 切换加画/擦除 · 笔刷按住 Alt 临时擦除">
      {CARVE_OPERATIONS.map(([op, label, Icon]) => (
        <button key={op} type="button" data-carve-op={op} aria-pressed={operation === op}
          title="X 切换加画/擦除 · 笔刷按住 Alt 临时擦除"
          onClick={() => onOperationChange(op)}>
          <Icon size={13} aria-hidden="true" />{label}
        </button>
      ))}
    </div>
    <div className="sw-ws-segments" role="group" aria-label="绘制形状">
      {shapes.map(([value, label]) => (
        <button key={value} type="button" data-carve-shape={value} aria-pressed={shape === value}
          onClick={() => onShapeChange(value)}>
          {label}
        </button>
      ))}
    </div>
    {shape === 'brush' && (
      <label className="sw-ws-carve-brush">笔径
        <input type="range" aria-label="笔径" min={1200} max={5000} step={200}
          value={brushWidthMm} aria-valuetext={brushReadout}
          onChange={event => onBrushWidthChange(event.currentTarget.valueAsNumber)} />
        <span>{brushReadout}</span>
      </label>
    )}
    {showMerge && (
      <button type="button" className="sw-ws-button sw-ws-carve-toggle" data-carve-merge=""
        aria-pressed={mergeExplicit} title="重叠/贴边时无缝合并而非隔断共墙"
        onClick={() => onMergeExplicitChange(!mergeExplicit)}>
        <Combine size={13} aria-hidden="true" />合并
      </button>
    )}
    <button type="button" className="sw-ws-button sw-ws-carve-toggle" data-carve-subterranean=""
      aria-label="纯地底深岩底板" aria-pressed={subterraneanBackdrop}
      title="开启后墙外全图铺满地底岩层，适合纯地下城"
      onClick={() => onSubterraneanChange(!subterraneanBackdrop)}>
      <Layers size={13} aria-hidden="true" />纯地底
    </button>
  </div>
}
