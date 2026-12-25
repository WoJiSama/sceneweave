import { useEffect, useId, useState } from 'react'
import { getTacticalGrid, measureGridBounds, type WorldViewV2 } from '@sceneweave/core'
import { buildUvttDocument, type UvttDocumentV03 } from '@sceneweave/exporters'
import { renderWorldView2DToCanvas } from '@sceneweave/render-canvas2d'
import type { RasterRenderer } from './ortho-export.js'
import './uvtt-proof.css'

// Produce one bitmap for the selected audience and settings. The preview and the download use the same document.
export function prepareUvtt(view: WorldViewV2, longEdgePx: number, pad: boolean, transparentBackground: boolean,
  renderRaster: RasterRenderer = renderWorldView2DToCanvas, showBuildingRoofs?: boolean) {
  const grid = getTacticalGrid(view)
  const bounds = pad && grid.kind === 'square' ? measureGridBounds(view.boundsMm, grid).paddedBoundsMm : view.boundsMm
  if (!bounds) return null
  const boundsMm = bounds
  const pixelsPerGrid = Math.floor(longEdgePx * grid.sizeMm / Math.max(bounds.width, bounds.height))
  if (pixelsPerGrid < 1) return null
  async function generate(signal: AbortSignal) {
    const canvas = await renderRaster(view, {
      boundsMm, transparentBackground, showBuildingRoofs, showGrid: false, labelMode: 'none', pixelPerMeter: pixelsPerGrid * 1000 / grid.sizeMm,
    }, signal)
    const url = canvas.toDataURL('image/png')
    const prefix = 'data:image/png;base64,'
    if (!url.startsWith(prefix) || url.length === prefix.length) throw new Error('请降低分辨率后重试。')
    return {
      width: canvas.width, height: canvas.height,
      data: buildUvttDocument({ ...view, grid }, { boundsMm, pixelsPerGrid, imagePngBase64: url.slice(prefix.length) }),
    }
  }
  let promise: ReturnType<typeof generate> | undefined
  let capture: AbortController | undefined
  return {
    pixelsPerGrid,
    read() {
      if (promise) return promise
      const controller = new AbortController()
      capture = controller
      promise = generate(controller.signal).catch(error => {
        if (capture === controller) {
          promise = undefined
          capture = undefined
        }
        throw error
      })
      return promise
    },
    cancel() {
      capture?.abort()
      capture = undefined
      promise = undefined
    },
  }
}

type Plan = NonNullable<ReturnType<typeof prepareUvtt>>
type Sheet = Awaited<ReturnType<Plan['read']>>
function lines(segments: UvttDocumentV03['line_of_sight']) {
  return segments.map(([a, b]) => `M${a.x},${a.y}L${b.x},${b.y}`).join('')
}

function Overlay({ sheet }: { sheet: Sheet }) {
  const id = useId()
  const { data } = sheet
  const { map_origin: origin, map_size: size } = data.resolution
  const [walls, toggleWalls] = useState(true)
  const [objects, toggleObjects] = useState(true)
  const [portals, togglePortals] = useState(true)
  const [lights, toggleLights] = useState(true)
  const [showGrid, toggleGrid] = useState(false)
  const range = Math.max(size.x, size.y)
  const cells = (v: number) => Number(v.toFixed(4))
  const frame = { x: origin.x, y: origin.y, width: size.x, height: size.y }
  return <div className="sw-uvtt-proof" role="group" aria-label="UVTT 图层核对">
    <p>{sheet.width} × {sheet.height} px · {cells(size.x)} × {cells(size.y)} 格 · 左上角坐标 ({cells(origin.x)}, {cells(origin.y)}) 格</p>
    <div className="sw-modal-actions">
      <label><input type="checkbox" checked={walls} onChange={e => toggleWalls(e.target.checked)} />墙线 {data.line_of_sight.length}</label>
      <label><input type="checkbox" checked={objects} onChange={e => toggleObjects(e.target.checked)} />物件遮挡 {data.objects_line_of_sight.length}</label>
      <label><input type="checkbox" checked={portals} onChange={e => togglePortals(e.target.checked)} />门窗 {data.portals.length}</label>
      <label><input type="checkbox" checked={lights} onChange={e => toggleLights(e.target.checked)} />光源 {data.lights.length}</label>
      {range <= 150 && <label><input type="checkbox" checked={showGrid} onChange={e => toggleGrid(e.target.checked)} />对照格线</label>}
    </div>
    <svg role="img" aria-label="UVTT 底图与遮挡线" viewBox={`${origin.x} ${origin.y} ${size.x} ${size.y}`}>
      <image {...frame} href={'data:image/png;base64,' + data.image} preserveAspectRatio="none" />
      {showGrid && <>
        <defs><pattern id={id} patternUnits="userSpaceOnUse" width={1} height={1}>
          <path d="M0 1V0H1" stroke="white" strokeOpacity=".65" fill="none" strokeWidth={range / 440} />
        </pattern></defs>
        <rect {...frame} fill={`url(#${id})`} />
      </>}
      <g fill="none" strokeWidth={range / 270}>
        {walls && <path stroke="var(--wall)" d={lines(data.line_of_sight)} />}
        {objects && <path stroke="var(--object)" d={lines(data.objects_line_of_sight)} />}
        {portals && <path stroke="var(--portal)" strokeWidth={range / 145} d={lines(data.portals.map(p => p.bounds))} />}
      </g>
      {lights && data.lights.map((light, i) => <g key={i}>
        <circle cx={light.position.x} cy={light.position.y} r={light.range} fill="none" stroke="var(--light)"
          strokeWidth={range / 600} strokeDasharray={range / 130} />
        <circle cx={light.position.x} cy={light.position.y} r={range / 110} fill={'#' + light.color.slice(2)}
          stroke="var(--light)" strokeWidth={range / 320} />
      </g>)}
    </svg>
    <p>叠加线条仅供核对。文件里是无格底图，灯色使用 ARGB。</p>
  </div>
}

export function UvttProof({ plan }: { plan: Plan }) {
  const [result, setResult] = useState<{ plan: Plan; sheet?: Sheet; error?: string }>()
  useEffect(() => {
    let live = true
    void plan.read().then(sheet => {
      if (live) setResult({ plan, sheet })
    }).catch(error => {
      if (live) setResult({ plan, error: error instanceof Error ? error.message : '底图生成失败' })
    })
    return () => { live = false }
  }, [plan])
  if (result?.plan !== plan) return <p role="status">正在生成 UVTT 底图…</p>
  return result.sheet ? <Overlay sheet={result.sheet} /> : <p role="alert">{result.error}</p>
}
