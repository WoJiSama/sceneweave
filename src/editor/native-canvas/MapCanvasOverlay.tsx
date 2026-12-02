import { ArrowUpRight, Move, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { mapDepartures, owningMapPlace, type MapEndpoint, type MapSide } from '../../shared/floors/map-layout'
import type { BoundsMm, PointMm, SceneDocument } from '../../shared/model/scene'
import './map-canvas-overlay.css'

export const MAP_DRAG_TYPE = 'application/x-sceneweave-map'

export interface MapCanvasTools {
  entries: { id: string; name: string; pointMm: PointMm; anchor?: MapEndpoint['anchor']; targetName: string }[]
  showEntries: boolean
  underlayId?: string
  onFollow: (linkId: string) => void
  onExpand: (side: MapSide) => void
  onDrop: (targetFloorId: string, point: PointMm, hitIds: string[]) => void
  onMoveUnderlay: (floorId: string, offsetMm: PointMm) => void
}

const edges: [MapSide, string][] = [['top', '上'], ['right', '右'], ['bottom', '下'], ['left', '左']]

export function MapCanvasOverlay({ scene, floorId, bounds, width, tools, interactive }: {
  scene: SceneDocument; floorId: string; bounds: BoundsMm; width: number; tools: MapCanvasTools; interactive: boolean
}) {
  const place = tools.underlayId ? owningMapPlace(scene, floorId) : undefined
  const reference = place?.levels.find(level => level.floorId === tools.underlayId)
  const current = place?.levels.find(level => level.floorId === floorId)
  return <div className="map-canvas-overlay">
    {reference && current && <MapAlignment key={reference.floorId} scene={scene} bounds={bounds} width={width}
      floorId={reference.floorId} offset={reference.offsetMm} currentOffset={current.offsetMm} enabled={interactive} onMove={tools.onMoveUnderlay}/>}
    {interactive && edges.map(([side, label]) => <button type="button" key={side} className={`map-expand map-expand--${side}`}
      aria-label={`向${label}扩格`} title={`向${label}扩格`} onPointerDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); tools.onExpand(side) }}>
      <Plus size={14} aria-hidden="true"/>
    </button>)}
    {interactive && tools.showEntries && tools.entries.map(({ id, name, pointMm, targetName }) => <button key={id} type="button" className="map-entrance"
      style={{ left: `${(pointMm.x - bounds.x) / bounds.width * 100}%`, top: `${(pointMm.y - bounds.y) / bounds.height * 100}%` }}
      aria-label={`进入 ${name}`} title={`${name} → ${targetName}`}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); tools.onFollow(id) }}><ArrowUpRight size={13} aria-hidden="true"/></button>)}
  </div>
}

function MapAlignment({ scene, bounds, width, floorId, offset, currentOffset, enabled, onMove }: {
  scene: SceneDocument; bounds: BoundsMm; width: number; floorId: string; offset: PointMm; currentOffset: PointMm; enabled: boolean; onMove: MapCanvasTools['onMoveUnderlay']
}) {
  const [delta, setDelta] = useState<PointMm>()
  const drag = useRef<{ x: number; y: number } | undefined>(undefined)
  const dx = offset.x - currentOffset.x + (delta?.x ?? 0), dy = offset.y - currentOffset.y + (delta?.y ?? 0)
  const floor = scene.floors[floorId], unit = bounds.width / width
  const wallLines = Object.values(scene.walls).filter(wall => wall.floorId === floorId).map(wall => ({
    id: wall.id, from: scene.vertices[wall.startVertexId], to: scene.vertices[wall.endVertexId],
  }))
  const points = mapDepartures(scene, floorId)
  const center = { x: floor.boundsMm.x + floor.boundsMm.width / 2 + dx, y: floor.boundsMm.y + floor.boundsMm.height / 2 + dy }
  return <>
    <svg viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} className="map-reference" data-testid="map-reference" aria-label={`参考楼层 ${floor.name}`}>
      <g transform={`translate(${dx} ${dy})`} stroke="#345d87" strokeWidth={2 * unit} fill="none">
        <rect x={floor.boundsMm.x} y={floor.boundsMm.y} width={floor.boundsMm.width} height={floor.boundsMm.height} strokeDasharray={`${5 * unit} ${3 * unit}`}/>
        {wallLines.map(({ id, from, to }) => <line key={id} x1={from.xMm} y1={from.yMm} x2={to.xMm} y2={to.yMm}/>)}
        {points.map(({ link, pointMm }) => <circle key={link.id} cx={pointMm.x} cy={pointMm.y} r={5 * unit}/>)}
      </g>
    </svg>
    {enabled && <button type="button" className="map-reference-handle" aria-label={`拖动对齐 ${floor.name}`}
      style={{ left: `${Math.max(4, Math.min(96, (center.x - bounds.x) / bounds.width * 100))}%`, top: `${Math.max(4, Math.min(96, (center.y - bounds.y) / bounds.height * 100))}%` }}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.stopPropagation()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, y: event.clientY }
      }} onPointerMove={event => {
        if (!drag.current) return
        setDelta({ x: Math.round((event.clientX - drag.current.x) * unit), y: Math.round((event.clientY - drag.current.y) * unit) })
      }} onPointerUp={event => {
        if (!drag.current) return
        const start = drag.current
        drag.current = undefined
        setDelta(undefined)
        const x = Math.round((event.clientX - start.x) * unit), y = Math.round((event.clientY - start.y) * unit)
        if (x || y) onMove(floorId, { x: offset.x + x, y: offset.y + y })
      }} onLostPointerCapture={() => { drag.current = undefined; setDelta(undefined) }}
      onClick={event => event.stopPropagation()}><Move size={15} aria-hidden="true"/></button>}
  </>
}
