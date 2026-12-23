import { createEscarpmentProfile, isLayerLocked, MAX_ESCARPMENT_GUIDE_POINTS, MAX_ESCARPMENT_STATIONS, MAX_ESCARPMENTS, type EscarpmentStationV2 } from '@sceneweave/core'
import { Check, Choice, Metres, PrivacyChoice, SpaceField } from './SpatialFields.js'
import type { BuildContext } from './spatial-creation.js'

export default function EscarpmentPanel({ view, store, apply, tool, onTool }: BuildContext) {
  const doc = store.getSnapshot()
  const cliffs = view.escarpments ?? []
  const cliff = cliffs.find(item => item.id === tool.id)
  const index = Math.min(tool.station ?? 0, (cliff?.stations.length ?? 1) - 1)
  const station = cliff?.stations[index]
  const owner = view.terrainAreas.some(area => area.kind === 'ground')
  const length = cliff ? Math.round(createEscarpmentProfile(cliff).lengthMm) : 0
  const setStation = (patch: Partial<EscarpmentStationV2>) => {
    if (cliff && station) apply(() => store.updateEscarpment(cliff.id, { stations: cliff.stations.with(index, { ...station, ...patch }) }))
  }
  function insertStation() {
    if (!cliff) return
    const profile = createEscarpmentProfile(cliff)
    const edge = cliff.closed ? Math.round(profile.lengthMm) - 1 : Math.round(profile.lengthMm)
    const stations = cliff.stations
    const distances = [...new Set([0, ...stations.map(s => s.distanceMm), edge])]
    const longest = distances.slice(1).map((to, i) => ({ from: distances[i], to }))
      .sort((a, b) => b.to - b.from - (a.to - a.from))[0]
    if (!longest || longest.to - longest.from < 2) return
    const distanceMm = Math.floor((longest.from + longest.to) / 2)
    const { bottomElevationMm, topElevationMm, offsetMm, overhangMm, recessMm } = profile.at(distanceMm)
    const next = [...stations, { distanceMm, bottomElevationMm: Math.round(bottomElevationMm), topElevationMm: Math.round(topElevationMm),
      offsetMm: Math.round(offsetMm), overhangMm: Math.round(overhangMm), recessMm: Math.round(recessMm) }]
      .sort((a, b) => a.distanceMm - b.distanceMm)
    if (apply(() => store.updateEscarpment(cliff.id, { stations: next }))) onTool({ ...tool, station: next.findIndex(s => s.distanceMm === distanceMm) })
  }
  function insertVertex() {
    if (!cliff) return
    const profile = createEscarpmentProfile(cliff)
    const stops = profile.vertexDistancesMm
    const distance = cliff.stations[index].distanceMm
    let segment = Math.min(stops.length - 2, stops.findLastIndex(s => s <= distance))
    if (stops[segment + 1] - stops[segment] < 2) {
      segment = stops.slice(1).reduce((best, end, i) => end - stops[i] > stops[best + 1] - stops[best] ? i : best, 0)
    }
    const at = (stops[segment + 1] + stops[segment]) / 2
    const { x, y } = profile.at(at).pointMm
    const guideMm = cliff.guideMm.toSpliced(segment + 1, 0, { x: Math.round(x), y: Math.round(y) })
    apply(() => store.updateEscarpment(cliff.id, { guideMm }))
  }
  function closeGuide(closed: boolean) {
    if (!cliff) return
    const next = { ...cliff, closed }
    const nextLength = createEscarpmentProfile(next).lengthMm
    const stations = cliff.stations.map(s => ({ ...s, distanceMm: Math.min(Math.round(nextLength) - (closed ? 1 : 0),
      Math.round(s.distanceMm * nextLength / length)) }))
    apply(() => store.updateEscarpment(cliff.id, { closed, stations }))
  }
  return <>
    <button type="button" className="sw-button" aria-pressed={tool.drawing === 'cliff'}
      disabled={view.floor.terrainDomain === 'none' || view.floor.terrainDomain === 'patches' && !owner || (doc.escarpments?.length ?? 0) >= MAX_ESCARPMENTS}
      onClick={() => onTool({ section: 'escarpment', drawing: tool.drawing ? undefined : 'cliff' })}>
      {tool.drawing ? '取消画崖线' : '拉线成崖'}
    </button>
    {tool.drawing && <p className="sw-muted">按住并拉出崖线。沿绘制方向的左侧为高地。</p>}
    {!!cliffs.length && <Choice label="编辑崖壁" value={cliff?.id ?? ''} choices={{
      '': '选择崖壁', ...Object.fromEntries(cliffs.map((item, i) => [item.id, '崖壁 ' + (i + 1)])),
    }} onChange={id => onTool({ section: 'escarpment', id })} />}
    {cliff && station && <fieldset className="sw-locked-fields" disabled={isLayerLocked(doc, cliff.layerId)}>
      <Choice label="高地侧" value={cliff.highSide} choices={{ left: '左侧', right: '右侧' }}
        onChange={highSide => apply(() => store.updateEscarpment(cliff.id, { highSide }))} />
      <Check label="闭合崖线" value={!!cliff.closed} disabled={cliff.guideMm.length < 3} onChange={closeGuide} />
      <button type="button" className="sw-button" disabled={cliff.guideMm.length >= MAX_ESCARPMENT_GUIDE_POINTS}
        onClick={insertVertex}>细分崖线</button>
      <PrivacyChoice value={cliff.visibility} onChange={visibility => apply(() => store.updateEscarpment(cliff.id, { visibility }))} />
      <SpaceField doc={doc} id={cliff.id} floorId={cliff.floorId} spaceId={cliff.spaceId}
        onChange={spaceId => apply(() => store.setEntitySpace('escarpments', cliff.id, spaceId))} />
      <Choice label="剖面控制站" value={String(index)} choices={Object.fromEntries(cliff.stations.map((s, i) => [String(i), s.distanceMm / 1000 + ' m']))}
        onChange={station => onTool({ ...tool, station: Number(station) })} />
      <output aria-label="崖壁倾角">{(Math.atan2(station.topElevationMm - station.bottomElevationMm, station.overhangMm ?? 0) * 180 / Math.PI).toFixed(1)}°</output>
      <Metres label="控制站沿线位置" value={station.distanceMm} min={(cliff.stations[index - 1]?.distanceMm ?? -1) + 1}
        max={(cliff.stations[index + 1]?.distanceMm ?? length + (cliff.closed ? 0 : 1)) - 1} onChange={distanceMm => setStation({ distanceMm })} />
      <Metres label="崖脚标高" value={station.bottomElevationMm} min={-1e6} max={station.topElevationMm - 1}
        onChange={bottomElevationMm => setStation({ bottomElevationMm })} />
      <Metres label="崖顶标高" value={station.topElevationMm} min={station.bottomElevationMm + 1} max={1e6}
        onChange={topElevationMm => setStation({ topElevationMm })} />
      <Metres label="崖面水平偏移" value={station.offsetMm ?? 0} min={-120000} max={120000}
        onChange={offsetMm => setStation({ offsetMm })} />
      <Metres label="崖顶悬挑量" value={station.overhangMm ?? 0} min={-120000} max={120000}
        onChange={overhangMm => setStation({ overhangMm })} />
      <Metres label="崖腰凹进" value={station.recessMm ?? 0} min={0} max={120000}
        onChange={recessMm => setStation({ recessMm })} />
      <div className="sw-actions">
        <button type="button" className="sw-button" disabled={cliff.stations.length >= MAX_ESCARPMENT_STATIONS} onClick={insertStation}>添加控制站</button>
        <button type="button" className="sw-button" disabled={cliff.stations.length < 2} onClick={() => {
          if (apply(() => store.updateEscarpment(cliff.id, { stations: cliff.stations.toSpliced(index, 1) }))) {
            onTool({ ...tool, station: Math.max(0, index - 1) })
          }
        }}>移除控制站</button>
      </div>
      <button type="button" className="sw-button sw-button-danger" onClick={() => {
        if (apply(() => store.deleteEscarpment(cliff.id))) onTool({ section: 'escarpment' })
      }}>删除崖壁</button>
    </fieldset>}
  </>
}
