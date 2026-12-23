import {
  hasNonZeroHeightfield, isLayerLocked, matchesConstructionSite, MAX_ENCLOSURES, MAX_SEALED_ENCLOSURES, MAX_TERRAIN_EXCAVATIONS, type EnclosureV2, type GroundSupportV2,
  type Id, type TerrainExcavationV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { Check, Choice, FloorFields, floorChoices, Metres, PrivacyChoice, Scalar, SpaceField, Strength, Tint } from './SpatialFields.js'
import { finishCut, type BuildContext } from './spatial-creation.js'
import { enclosureDimensions, enclosureShape, possibleHosts, type SpatialObject } from './spatial-tools-model.js'

type Props = BuildContext & { doc: WorldDocumentV2 }
const shapeNames = { dome: '圆顶', vault: '拱廊', 'glass-pavilion': '玻璃方亭' }
const placeChoices = { ...shapeNames, geodesic: '测地穹顶' }
const supportOptions = { grounded: '地面支撑', auto: '自动判断', floating: '悬空岩底', flat: '平底平台' }

export function FloorPanel({ doc, view, apply, store, tool, onTool, selectedAreaId, onFloor }: Props & {
  selectedAreaId?: Id; onFloor: (id: Id) => void
}) {
  const { floor } = view
  const patches = view.terrainAreas.filter(area => area.kind === 'ground' && matchesConstructionSite(area, null, view.excavations))
  const patch = patches.find(p => p.id === (tool.id ?? selectedAreaId)) ?? patches[0]
  const support = patch?.groundSupport ?? { mode: 'grounded' }
  const update = (groundSupport: GroundSupportV2) => apply(() => store.updateTerrainArea(patch.id, { groundSupport }))
  const rock = support.mode === 'auto' || support.mode === 'floating' ? support : undefined
  return <>
    <Choice label="编辑楼层" choices={floorChoices(doc.floors)} value={floor.id} onChange={onFloor} />
    <Metres label="本层标高" min={-50000} max={200000} value={floor.elevationMm} onChange={n => apply(() => store.updateFloorElevation(floor.id, n))} />
    <FloorFields floor={floor} floors={doc.floors} onChange={patch => apply(() => store.setFloorSpatial(floor.id, patch))} />
    <p className="sw-muted">{floor.terrainDomain === 'none' ? '可固定在本层标高，也可让建筑、道路和物件跟随其他楼层的起伏。'
      : floor.terrainDomain === 'patches' ? '绘制自然地面后，悬空处会自动生成岩底。下方有楼板或地面支撑的部分可作为花园。'
        : '连续地形覆盖整个地图，可塑造山坡、凿洞或延展远景。'}</p>
    {floor.terrainDomain === 'patches' && !patch && floor.floatingShell !== 'contour' && hasNonZeroHeightfield(floor.heightfield)
      && <button type="button" className="sw-button"
        onClick={() => apply(() => store.setFloorSpatial(floor.id, { floatingShell: 'contour' }))}>重塑岩底</button>}
    {floor.terrainDomain === 'patches' && patch && <>
      <Choice label="地表地块" value={patch.id} choices={Object.fromEntries(patches.map((p, i) => [p.id,
        p.mapLabel?.name ?? '地块 ' + (i + 1) + ' · ' + p.elevationMm / 1000 + ' m']))}
        onChange={id => onTool({ section: 'floor', id })} />
      <fieldset className="sw-locked-fields" disabled={isLayerLocked(doc, patch.layerId)}>
        <Choice label="下方支撑" value={support.mode} choices={supportOptions} onChange={mode => update({ mode })} />
        {support.mode !== 'grounded' && <>
          <Check label="自定岩底深度" value={support.depthMm !== undefined}
            onChange={enable => update({ ...support, depthMm: enable ? (support.mode === 'flat' ? 800 : 5000) : undefined })} />
          {support.depthMm !== undefined && <Metres label="岩底深度" value={support.depthMm} min={250} max={30000}
            onChange={depthMm => update({ ...support, depthMm })} />}
        </>}
        {rock && <>
          {rock.shell !== 'contour' && <button type="button" className="sw-button"
            onClick={() => update({ ...rock, shell: 'contour' })}>重塑岩底</button>}
          <Choice label="岩底形态" value={rock.profile ?? 'terraced'} choices={{ terraced: '分层', rugged: '粗砺', weathered: '风化岩锥' }}
            onChange={profile => update({ ...rock, profile })} />
          <Strength label="垂根密度" value={rock.rootDensity ?? .48} onChange={rootDensity => update({ ...rock, rootDensity })} />
          <Scalar label="岩底种子" value={rock.seed ?? 0} min={0} max={4294967295} onChange={v => update({ ...rock, seed: Math.round(v) })} />
        </>}
      </fieldset>
    </>}
  </>
}

function Membership({ doc, item, store, apply }: Props & { item: SpatialObject }) {
  const isGlass = 'shape' in item
  const key = isGlass ? 'enclosures' : 'excavations'
  function update(patch: Pick<Partial<SpatialObject>, 'visibility' | 'layerId'>) {
    apply(() => isGlass ? store.updateEnclosure(item.id, patch) : store.updateExcavation(item.id, patch))
  }
  return <>
    <PrivacyChoice value={item.visibility} onChange={visibility => update({ visibility })} />
    <SpaceField doc={doc} floorId={item.floorId} id={item.id} spaceId={item.spaceId}
      onChange={id => apply(() => store.setEntitySpace(key, item.id, id))} />
    {!!doc.layers?.length && <Choice label="所属图层" value={item.layerId ?? ''}
      choices={{ '': '默认图层', ...Object.fromEntries(doc.layers.filter(l => !l.locked).map(l => [l.id, l.name])) }}
      onChange={layerId => update({ layerId: layerId || undefined })} />}
  </>
}

export function ExcavationPanel(props: Props) {
  const { view, doc, tool, onTool, apply, store } = props
  const hosts = possibleHosts(doc, view.floor)
  const list = view.excavations?.filter(v => v.floorId === view.floor.id) ?? []
  const item = list.find(v => v.id === tool.id)
  const host = item?.terrainFloorId ?? tool.hostId ?? view.floor.surfaceHostFloorId ?? hosts.find(f => f.id === view.floor.id)?.id ?? hosts[0]?.id
  const arch = item?.ceiling?.kind === 'arch' ? item.ceiling : undefined
  const update = (patch: Partial<TerrainExcavationV2>) => item && apply(() => store.updateExcavation(item.id, patch))
  const draw = (drawing: 'cut' | 'tunnel') => onTool({ section: 'excavation', drawing, hostId: host, points: [] })
  const count = tool.points?.length ?? 0
  const full = (doc.excavations?.length ?? 0) >= MAX_TERRAIN_EXCAVATIONS
  return <>
    {host ? <Choice label="山体所在层" value={host} choices={floorChoices(hosts)}
      onChange={hostId => item ? update({ terrainFloorId: hostId }) : onTool({ ...tool, hostId })} />
      : <p className="sw-muted">需要一个有地形的楼层才能开洞。</p>}
    {tool.drawing ? <>
      <p className="sw-muted" role="status">{tool.drawing === 'cut' ? '在画布逐点画出洞腔平面，点回起点或按 Enter 完成。已放置 ' + count + ' 点。'
        : '点击 3D 崖面向内开洞，或在平面点选洞口。可继续拖动顶点和净高。'}</p>
      <div className="sw-actions">
        {tool.drawing === 'cut' && <>
          <button className="sw-button" type="button" disabled={count < 3} onClick={() => finishCut(props)}>完成凿岩</button>
          <button className="sw-button" type="button" disabled={!count} onClick={() => onTool({ ...tool, points: tool.points?.slice(0, -1) })}>撤回一点</button>
        </>}
        <button type="button" className="sw-button" onClick={() => onTool({ section: 'excavation', hostId: host })}>取消绘制</button>
      </div>
    </> : <div className="sw-actions">
      <button className="sw-button" type="button" disabled={!host || full} onClick={() => draw('cut')}>绘制洞腔</button>
      <button className="sw-button" type="button" disabled={!host || full} onClick={() => draw('tunnel')}>从崖面开洞</button>
    </div>}
    {!!list.length && !tool.drawing && <Choice label="本层洞腔" value={item?.id ?? ''}
      choices={{ '': '选择洞腔', ...Object.fromEntries(list.map((v, i) => [v.id, '洞腔 ' + (i + 1) + ' · ' + v.bottomElevationMm / 1000 + ' m'])) }}
      onChange={id => onTool({ section: 'excavation', id })} />}
    {item && <fieldset className="sw-locked-fields" disabled={isLayerLocked(doc, item.layerId)}>
      <Metres label="洞底标高" value={item.bottomElevationMm} onChange={bottomElevationMm => update({ bottomElevationMm })} />
      <Metres label="洞腔净高" value={item.clearHeightMm} min={250} max={50000} onChange={clearHeightMm => update({ clearHeightMm })} />
      <Choice label="洞顶形态" choices={{ flat: '平顶', natural: '天然岩面', arch: '拱顶' }} value={item.ceiling?.kind ?? 'natural'}
        onChange={kind => update({ ceiling: kind === 'arch' ? { kind, riseMm: 1500, axisDeg: 90 } : { kind } })} />
      {arch && <>
        <Scalar label="拱轴方向" value={arch.axisDeg} unit="°" min={0} max={359.99} onChange={axisDeg => update({ ceiling: { ...arch, axisDeg } })} />
        <Metres label="拱顶矢高" value={arch.riseMm} min={100} max={20000} onChange={riseMm => update({ ceiling: { ...arch, riseMm } })} />
      </>}
      <Choice label="洞口结构" choices={{ none: '无遮饰', rock: '岩拱', masonry: '石拱', timber: '木梁' }}
        value={item.entranceFrame ?? 'none'} onChange={entranceFrame => update({ entranceFrame })} />
      <Tint label="切面岩色" value={item.cutColor ?? '#928373'} onChange={cutColor => update({ cutColor })} />
      <Scalar label="岩面种子" value={item.seed ?? 0} min={0} max={4294967295} onChange={n => update({ seed: Math.round(n) })} />
      <Membership {...props} item={item} />
      <p className="sw-muted">拖动洞腔不会移走屋内物件。若子对象越界，整次修改会取消。</p>
      <button className="sw-button sw-button-danger" type="button" onClick={() => {
        if (apply(() => store.deleteExcavation(item.id))) onTool({ section: 'excavation', hostId: host })
      }}>删除洞腔</button>
    </fieldset>}
  </>
}

export function EnclosurePanel(props: Props) {
  const { view, doc, tool, onTool, apply, store } = props
  const list = view.enclosures ?? []
  const item = list.find(v => v.id === tool.id)
  const shape = item?.shape
  const sealed = doc.enclosures?.filter(v => v.sealMedium).length ?? 0
  const budget = sealed < MAX_SEALED_ENCLOSURES
  const full = (doc.enclosures?.length ?? 0) >= MAX_ENCLOSURES
  const update = (patch: Partial<EnclosureV2>) => item && apply(() => store.updateEnclosure(item.id, patch))
  const [u, v] = shape ? enclosureDimensions(shape) : [0, 0]
  return <>
    <p className="sw-muted">密封 {sealed} / {MAX_SEALED_ENCLOSURES} · 围护 {doc.enclosures?.length ?? 0} / {MAX_ENCLOSURES}</p>
    {!budget && <p role="status">已达密封预算。仍可放置不隔绝介质的普通玻璃。</p>}
    {tool.drawing ? <>
      <p className="sw-muted" role="status">点击放置中心，或按住拖出大小。松手后可拖动手柄调整。</p>
      <button type="button" className="sw-button" onClick={() => onTool({ section: 'enclosure' })}>取消放置</button>
    </> : <div className="sw-space-shapes">
      {(Object.keys(placeChoices) as (keyof typeof placeChoices)[]).map(drawing =>
        <button key={drawing} type="button" className="sw-button" disabled={full}
          onClick={() => onTool({ section: 'enclosure', drawing })}>放置{placeChoices[drawing]}</button>)}
    </div>}
    {!!list.length && !tool.drawing && <Choice label="本层围护" value={item?.id ?? ''}
      choices={{ '': '选择围护', ...Object.fromEntries(list.map((v, i) => [v.id, shapeNames[v.shape.kind] + ' ' + (i + 1)])) }}
      onChange={id => onTool({ section: 'enclosure', id })} />}
    {item && shape && <fieldset className="sw-locked-fields" disabled={isLayerLocked(doc, item.layerId)}>
      <Check label="密封并隔绝室外介质" value={item.sealMedium} disabled={!budget && !item.sealMedium} onChange={sealMedium => update({ sealMedium })} />
      <Choice label="外形" value={shape.kind} choices={shapeNames} onChange={kind => update({
        shape: enclosureShape(kind, u, v, shape.heightMm), ...(item.frame === 'geodesic' && kind !== 'dome' && { frame: 'ribbed' as const }),
      })} />
      <Choice label="骨架" value={item.frame} choices={{ minimal: '极简', radial: '放射', ribbed: '拱肋', ...(shape.kind === 'dome' && { geodesic: '测地' }) }}
        onChange={frame => update({ frame })} />
      <Metres label="基座标高" value={item.baseElevationMm} onChange={baseElevationMm => update({ baseElevationMm })} />
      <Metres label={shape.kind === 'dome' ? '半径' : '宽度'} min={500} max={shape.kind === 'dome' ? 60000 : 120000}
        value={shape.kind === 'dome' ? u : u * 2} onChange={n => update({ shape: enclosureShape(shape.kind, shape.kind === 'dome' ? n : n / 2, v, shape.heightMm) })} />
      {shape.kind !== 'dome' && <Metres label="进深" min={500} max={120000} value={v * 2} onChange={n => update({ shape: enclosureShape(shape.kind, u, n / 2, shape.heightMm) })} />}
      <Metres label="围护高度" min={500} max={60000} value={shape.heightMm} onChange={heightMm => update({ shape: { ...shape, heightMm } })} />
      <Scalar label="旋转角度" unit="°" min={0} max={359.99} value={item.rotationDeg} onChange={rotationDeg => update({ rotationDeg })} />
      <Metres label="骨架间距" min={500} max={12000} value={item.ribSpacingMm ?? (item.frame === 'minimal' ? 6500 : item.frame === 'ribbed' ? 1800 : 3200)}
        onChange={ribSpacingMm => update({ ribSpacingMm })} />
      <Tint label="骨架颜色" value={item.frameColor ?? '#a99c85'} onChange={frameColor => update({ frameColor })} />
      <Tint label="玻璃颜色" value={item.glassColor ?? '#c7edf4'} onChange={glassColor => update({ glassColor })} />
      <Strength label="玻璃不透明度" value={item.glassOpacity ?? .12} min={.02} max={.65} onChange={glassOpacity => update({ glassOpacity })} />
      <Membership {...props} item={item} />
      <button className="sw-button sw-button-danger" type="button" onClick={() => {
        if (apply(() => store.deleteEnclosure(item.id))) onTool({ section: 'enclosure' })
      }}>删除围护</button>
    </fieldset>}
  </>
}
