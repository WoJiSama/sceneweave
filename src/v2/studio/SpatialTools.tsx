import {
  MAX_CAMERA_VIEWPOINTS, type CameraViewpointV2, type FloorCompositionV2, type Id, type RoofMode, type WorldDocumentV2,
} from '@sceneweave/core'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'
import { resolveWalkArrival } from '@sceneweave/terrain'
import { notifyToast } from './feedback.js'
import { Choice, Metres, PrivacyChoice, Scalar, SpaceField } from './SpatialFields.js'
import EscarpmentPanel from './EscarpmentPanel.js'
import { EnclosurePanel, ExcavationPanel, FloorPanel } from './SpatialObjects.js'
import { OceanFields, SkyFields } from './SpatialEnvironment.js'
import { spatialSections } from './spatial-tools-model.js'
import type { BuildContext } from './spatial-creation.js'
import './spatial-tools.css'

interface Props extends BuildContext {
  doc: WorldDocumentV2
  composition: FloorCompositionV2
  onComposition: (value: FloorCompositionV2) => void
  roofMode: RoofMode
  engine?: SceneweaveThreeEngine
  onVisit: (pose: CameraViewpointV2, arrive?: boolean) => void
  onOpen3D: () => void
  onFloor: (floorId: Id) => void
  selectedAreaId?: Id
}

const compositions = { single: '当前楼层', xray: '叠层透视', world: '天地同显' }
const roofs = { exterior: '完整外观', cutaway: '剖切室内', floor: '仅地板' }

function CameraPanel({ doc, view, store, apply, tool, onTool, engine, roofMode, composition, onVisit, onOpen3D }: Props) {
  const poses = doc.cameraViewpoints ?? []
  const pose = poses.find(v => v.id === tool.id)
  const opening = doc.opening3D
  const floorId = view.floor.id
  const set = (patch: Partial<CameraViewpointV2>) => pose && apply(() => store.updateCameraViewpoint(pose.id, patch))
  const fresh = () => engine && { ...engine.captureViewpoint(), floorId, composition, roofMode }
  const capture = () => {
    const sample = fresh()
    if (!sample) return
    const id = apply(() => store.addCameraViewpoint({ ...sample, name: '机位 ' + (poses.length + 1) }))
    if (id) onTool({ section: 'camera', id })
  }
  const makeArrival = () => {
    if (!pose) return
    const query = engine?.getSpatialQuery()
    const feet = query && resolveWalkArrival(query, { ...pose.positionMm, elevationMm: pose.positionMm.elevationMm - 1600 })
    if (feet) set({ arrivalFeetMm: feet })
    else notifyToast('请将镜头移到可落脚的地面上方约 1.6 米，更新机位后再设置抵达点。', { tone: 'warning' })
  }
  const arrival = pose?.arrivalFeetMm
  const active = pose && pose.floorId === floorId && pose.composition === composition
  return <>
    {engine ? <button type="button" className="sw-button" disabled={poses.length >= MAX_CAMERA_VIEWPOINTS} onClick={capture}>保存当前 3D 机位</button>
      : <button type="button" className="sw-button" onClick={onOpen3D}>进入 3D 取景</button>}
    <p className="sw-muted">机位会记录楼层、镜头、合成方式和屋顶状态。新机位默认仅主持人可见。</p>
    {!!poses.length && <Choice label="编辑机位" value={pose?.id ?? ''} onChange={id => onTool({ section: 'camera', id })}
      choices={{ '': '选择机位', ...Object.fromEntries(poses.map(v => [v.id, v.name])) }} />}
    {pose && <>
      <label className="sw-field"><span>机位名称</span>
        <input type="text" maxLength={80} key={pose.id + pose.name} defaultValue={pose.name} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
        }} onBlur={e => {
          const name = e.currentTarget.value.trim()
          if (name && name !== pose.name) set({ name })
          else e.currentTarget.value = pose.name
        }} />
      </label>
      <PrivacyChoice value={pose.visibility} onChange={visibility => set({ visibility })} />
      <SpaceField doc={doc} id={pose.id} floorId={pose.floorId} spaceId={pose.spaceId}
        onChange={owner => apply(() => store.setEntitySpace('cameraViewpoints', pose.id, owner))} />
      <Choice label="机位合成" value={pose.composition} choices={compositions} onChange={composition => set({ composition })} />
      <Choice label="机位屋顶" value={pose.roofMode} choices={roofs} onChange={roofMode => set({ roofMode })} />
      <Scalar label="垂直视野" value={pose.verticalFovDeg} min={20} max={100} unit="°" onChange={verticalFovDeg => set({ verticalFovDeg })} />
      <details>
        <summary>精确调整镜头</summary>
        {(['positionMm', 'targetMm'] as const).map(key => <fieldset key={key} className="sw-locked-fields">
          <legend>{key === 'positionMm' ? '镜头位置' : '注视目标'}</legend>
          {(['x', 'y', 'elevationMm'] as const).map(axis => <Metres key={axis} label={(key === 'positionMm' ? '镜头' : '目标') + (axis === 'elevationMm' ? '标高' : ' ' + axis.toUpperCase())}
            min={axis === 'elevationMm' ? -1e6 : -1e8} max={axis === 'elevationMm' ? 1e6 : 1e8}
            value={pose[key][axis]} onChange={v => set({ [key]: { ...pose[key], [axis]: v } })} />)}
        </fieldset>)}
      </details>
      <div className="sw-actions">
        <button type="button" className="sw-button" onClick={() => onVisit(pose)}>前往机位</button>
        {engine && floorId === pose.floorId && <button type="button" className="sw-button" onClick={() => set({ ...fresh(), arrivalFeetMm: undefined })}>用当前取景更新</button>}
      </div>
      {arrival ? <>
        <p className="sw-muted">抵达标高 {arrival.elevationMm / 1000} m · 仅在有支撑和净空时抵达。</p>
        <div className="sw-actions">
          <button type="button" className="sw-button" onClick={() => onVisit(pose, true)}>漫游抵达</button>
          <button type="button" className="sw-button" onClick={() => set({ arrivalFeetMm: undefined })}>取消抵达点</button>
        </div>
      </> : <button type="button" className="sw-button" disabled={!active || !engine} onClick={makeArrival}>将机位脚下设为抵达点</button>}
      <button type="button" className="sw-button" aria-pressed={opening?.kind === 'viewpoint' && opening.viewpointId === pose.id}
        onClick={() => apply(() => store.setOpening3D({ kind: 'viewpoint', viewpointId: pose.id }))}>设为默认打开机位</button>
      <button type="button" className="sw-button sw-button-danger" onClick={() => {
        if (apply(() => store.deleteCameraViewpoint(pose.id))) onTool({ section: 'camera' })
      }}>删除机位</button>
    </>}
  </>
}

export default function SpatialTools(props: Props) {
  const { tool, onTool, store, doc, view, apply, composition, onComposition } = props
  const env = { environment: doc.environment, floors: doc.floors,
    change: (patch: Parameters<typeof store.setEnvironment>[0]) => { apply(() => store.setEnvironment(patch)) } }
  const opening = doc.opening3D
  return <section className="sw-panel-section sw-spatial" aria-label="世界建造工具">
    <div className="sw-space-choices" role="group" aria-label="世界工具">
      {(Object.keys(spatialSections) as (keyof typeof spatialSections)[]).map(key =>
        <button key={key} className="sw-button" type="button" aria-pressed={tool.section === key}
          onClick={() => onTool({ section: key })}>{spatialSections[key]}</button>)}
    </div>
    <h3>{spatialSections[tool.section]}</h3>
    {tool.section === 'floor' ? <FloorPanel {...props} />
      : tool.section === 'escarpment' ? <EscarpmentPanel {...props} />
        : tool.section === 'excavation' ? <ExcavationPanel {...props} />
        : tool.section === 'enclosure' ? <EnclosurePanel {...props} />
          : tool.section === 'ocean' ? <OceanFields {...env} />
            : tool.section === 'sky' ? <SkyFields {...env} /> : <CameraPanel {...props} />}
    {(tool.section === 'floor' || tool.section === 'camera') && <>
      <hr />
      <Choice label="当前 3D 合成" value={composition} choices={compositions} onChange={onComposition} />
      <button type="button" className="sw-button"
        aria-pressed={opening?.kind === 'composition' && opening.floorId === view.floor.id && opening.composition === composition}
        onClick={() => apply(() => store.setOpening3D({ kind: 'composition', floorId: view.floor.id, composition }))}>以本层与当前合成打开</button>
      {opening && <button className="sw-button" type="button" onClick={() => apply(() => store.setOpening3D(null))}>恢复默认打开方式</button>}
    </>}
  </section>
}
