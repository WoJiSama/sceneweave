import { memo, useMemo } from 'react'
import type { PropV2, WorldViewV2 } from '@sceneweave/core'
import type { CanvasOverlayDrawContextV2 } from '@sceneweave/render-canvas2d'
import { countFillItems, type FillTarget } from './fill-settings.js'
import { MapPreview } from './MapPreview.js'
import { sceneryFrame } from './scenery-preview.js'

type Draft = readonly Omit<PropV2, 'id'>[]
const colors = ['#c2da83', '#f5bc83', '#91d0d0', '#fdde76', '#dbaccc', '#9eb8f5', '#b9c9ab']

function drawFill({ ctx, worldToScreen, zoomPxPerM, view }: CanvasOverlayDrawContextV2,
  target: FillTarget, marks: Draft, palette: Map<string, string>) {
  if (view.audience !== 'gm' || !target.points.length) return
  const road = target.kind === 'road'
  ctx.save()
  ctx.beginPath()
  const [a, ...rest] = target.points.map(worldToScreen)
  ctx.moveTo(a.x, a.y)
  for (const p of rest) ctx.lineTo(p.x, p.y)
  if (!road) ctx.closePath()
  ctx.lineWidth = 2
  ctx.strokeStyle = '#ffdb88'
  ctx.setLineDash([7, 4])
  ctx.stroke()
  if (road && rest.length) {
    const b = rest[0]
    ctx.save()
    ctx.translate((a.x + b.x) / 2, (a.y + b.y) / 2)
    ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x))
    ctx.beginPath()
    ctx.moveTo(9, 0)
    ctx.lineTo(-5, -6)
    ctx.lineTo(-5, 6)
    ctx.closePath()
    ctx.fillStyle = '#ffdb88'
    ctx.fill()
    ctx.restore()
  }
  ctx.setLineDash([])
  ctx.lineWidth = 1
  ctx.strokeStyle = '#241c18ad'
  for (const prop of marks) {
    const point = worldToScreen(prop.positionMm)
    const factor = zoomPxPerM * (prop.scale ?? 1) / 1000
    const w = Math.max(2, prop.sizeMm.width * factor), h = Math.max(2, prop.sizeMm.depth * factor)
    ctx.fillStyle = palette.get(prop.name)!
    ctx.save()
    ctx.translate(point.x, point.y)
    ctx.rotate(prop.rotationDeg * Math.PI / 180)
    ctx.fillRect(-w / 2, -h / 2, w, h)
    if (w > 3) ctx.strokeRect(-w / 2, -h / 2, w, h)
    ctx.restore()
  }
  ctx.restore()
}

export const FillPreview = memo(function FillPreview({ view, target, draft }: { view: WorldViewV2; target: FillTarget; draft: Draft }) {
  const simplified = draft.length > 800
  const projected = useMemo(() => {
    if (simplified || !draft.length || view.audience !== 'gm') return view
    const props = draft.map((item, i) => ({ ...item, id: 'preview-fill-' + i }))
    return { ...view, props: view.props.concat(props) }
  }, [view, simplified, draft])
  const counts = useMemo(() => countFillItems(draft), [draft])
  const palette = new Map(counts.map(([name], i) => [name, colors[i % colors.length]]))
  const fit = useMemo(() => {
    if (target.kind !== 'road') return sceneryFrame(target.points, 400)
    let radius = target.widthMm / 2
    for (const prop of draft) radius = Math.max(radius, Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * (prop.scale ?? 1) / 2)
    return sceneryFrame([...target.points, ...draft.map(prop => prop.positionMm)], radius + 500)
  }, [target, draft])
  return <>
    <MapPreview key={target.id} label="批量填充预览" view={projected} gridVisible={false} fit={fit}
      overlay={context => drawFill(context, target, simplified ? draft : [], palette)} />
    <div className="sw-fill-counts" aria-label="预计放置明细">
      {counts.map(([name, count]) => <span key={name}>
        {simplified && <i style={{ backgroundColor: palette.get(name) }} />}{name} <b>{count}</b>
      </span>)}
    </div>
    <p className="sw-fill-tip">{simplified ? '色块表示物件的实际位置、尺寸和方向。' : ''}
      滚轮缩放预览。{target.kind === 'road' ? '箭头指向道路绘制方向。' : '虚线内会避开道路、水域、门口和已有物件。'}</p>
  </>
})
