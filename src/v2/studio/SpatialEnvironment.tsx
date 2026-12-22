import type { EnvironmentV2, FloorV2, LandscapeV2, LowCloudBandV2, SkyV2 } from '@sceneweave/core'
import { Check, Choice, floorChoices, Metres, Scalar, Strength, Tint } from './SpatialFields.js'

interface EnvironmentProps {
  environment: EnvironmentV2
  change: (patch: Partial<EnvironmentV2>) => void
  floors: FloorV2[]
}

export function OceanFields({ environment, change }: EnvironmentProps) {
  const { globalWaterLevelMm: level, underwater: sea = {} } = environment
  const update = (patch: typeof sea) => change({ underwater: { ...sea, ...patch } })
  return <>
    <Check label="启用全局海平面" value={level !== undefined}
      onChange={on => change({ globalWaterLevelMm: on ? 0 : undefined })} />
    <p className="sw-muted">全图共用同一水位，海水进入低于水面的开放洞腔。密封空间内保持干燥。</p>
    {level !== undefined && <>
      <Metres label="海平面标高" value={level} onChange={globalWaterLevelMm => change({ globalWaterLevelMm })} />
      <Metres label="水下能见度" min={2000} max={300000} value={sea.visibilityMm ?? 52000} onChange={visibilityMm => update({ visibilityMm })} />
      <Metres label="深水过渡" min={1000} max={200000} value={sea.depthFadeMm ?? 50000} onChange={depthFadeMm => update({ depthFadeMm })} />
      <Tint label="浅水颜色" value={sea.shallowColor ?? '#63c6cf'} onChange={shallowColor => update({ shallowColor })} />
      <Tint label="深海颜色" value={sea.deepColor ?? '#12477b'} onChange={deepColor => update({ deepColor })} />
      <Strength label="水波焦散" value={sea.caustics ?? .72} onChange={caustics => update({ caustics })} />
      <Strength label="水下光柱" value={sea.sunShafts ?? .58} onChange={sunShafts => update({ sunShafts })} />
      <Strength label="气泡密度" value={sea.bubbles ?? .55} onChange={bubbles => update({ bubbles })} />
      <Strength label="波浪强度" value={sea.waveStrength ?? .6} onChange={waveStrength => update({ waveStrength })} />
    </>}
    {environment.underwater && <button className="sw-button" type="button" onClick={() => change({ underwater: undefined })}>重置水下效果</button>}
  </>
}

function LandscapeFields({ environment, floors, change }: EnvironmentProps) {
  const land = environment.landscape
  const hosts = floors.filter(f => (f.terrainDomain ?? 'continuous') === 'continuous')
  function set(patch: Partial<LandscapeV2>) {
    if (land) change({ landscape: { ...land, ...patch } })
  }
  return <>
    <Check label="延续边界地形" value={!!land} disabled={!hosts.length}
      onChange={enabled => change({ landscape: enabled ? { baseFloorId: hosts[0].id } : undefined })} />
    {!hosts.length && <p className="sw-muted">请先创建一层连续地形。</p>}
    {land && <>
      <Choice label="地形基底" value={land.baseFloorId} choices={floorChoices(hosts)} onChange={baseFloorId => set({ baseFloorId })} />
      <Choice label="远景地貌" value={land.horizon ?? 'auto'} choices={{ auto: '跟随地形', meadow: '草甸', ocean: '海洋', mountains: '山岭' }}
        onChange={horizon => set({ horizon })} />
      <Metres label="远景范围" value={land.extentMm ?? 650000} min={50000} max={2000000} step={10} onChange={extentMm => set({ extentMm })} />
      <Strength label="远景起伏" value={land.reliefStrength ?? 1} max={2} onChange={reliefStrength => set({ reliefStrength })} />
      <Metres label="起伏衰减距离" value={land.reliefDecayMm ?? 180000} min={32000} max={1000000} step={5}
        onChange={reliefDecayMm => set({ reliefDecayMm })} />
      <Scalar label="远景种子" value={land.seed ?? 491} min={0} max={4294967295} onChange={n => set({ seed: Math.round(n) })} />
    </>}
  </>
}

export function SkyFields(props: EnvironmentProps) {
  const { environment, change } = props
  const sky = environment.sky
  function set(patch: SkyV2) { change({ sky: { ...sky, ...patch } }) }
  const bands = sky?.lowClouds ?? []
  function setBand(i: number, patch: Partial<LowCloudBandV2>) { set({ lowClouds: bands.with(i, { ...bands[i], ...patch }) }) }
  const moon = sky?.moon
  function setMoon(patch: Partial<NonNullable<SkyV2['moon']>>) { set({ moon: { visible: true, ...moon, ...patch } }) }
  const mist = sky?.horizonMist
  return <>
    <LandscapeFields {...props} />
    <hr />
    <Check label="自定天穹" value={!!sky} onChange={enabled => change({ sky: enabled ? { cloudShape: 'soft' } : undefined })} />
    {sky && <>
      <Choice label="云层形态" value={sky.cloudShape ?? 'soft'} choices={{ soft: '柔云', layered: '层云', wispy: '丝云' }}
        onChange={cloudShape => set({ cloudShape })} />
      {bands.map((b, i) => <fieldset className="sw-locked-fields" key={i}>
        <legend>低云带 {i + 1}</legend>
        <Metres label="云底标高" value={b.baseElevationMm} onChange={baseElevationMm => setBand(i, { baseElevationMm })} />
        <Metres label="云层厚度" value={b.thicknessMm} min={500} max={40000} onChange={thicknessMm => setBand(i, { thicknessMm })} />
        <Metres label="云团尺度" value={b.scaleMm ?? 33000} min={2000} max={200000} onChange={scaleMm => setBand(i, { scaleMm })} />
        <Strength label="覆盖率" value={b.coverage ?? .55} onChange={coverage => setBand(i, { coverage })} />
        <Strength label="云层不透明度" value={b.opacity ?? .72} onChange={opacity => setBand(i, { opacity })} />
        <Scalar label="低云种子" value={b.seed ?? i} min={0} max={4294967295} onChange={n => setBand(i, { seed: Math.round(n) })} />
        <button className="sw-button" type="button" onClick={() => set({ lowClouds: bands.filter(item => item !== b) })}>移除这条云带</button>
      </fieldset>)}
      {bands.length < 2 && <button type="button" className="sw-button" onClick={() => set({
        lowClouds: [...bands, { baseElevationMm: 12000 * (bands.length + 1), thicknessMm: 3000 }],
      })}>添加低云带</button>}
      <Check label="自定地平线薄雾" value={!!mist} onChange={enabled => set({ horizonMist: enabled ? { nearMm: 32000, farMm: 210000, opacity: .9 } : undefined })} />
      {mist && <>
        <Metres label="起雾距离" value={mist.nearMm} min={0} max={mist.farMm - 1}
          onChange={nearMm => set({ horizonMist: { ...mist, nearMm } })} />
        <Metres label="远雾距离" value={mist.farMm} min={mist.nearMm + 1} max={2000000}
          onChange={farMm => set({ horizonMist: { ...mist, farMm } })} />
        <Strength label="远雾不透明度" value={mist.opacity ?? 1} onChange={opacity => set({ horizonMist: { ...mist, opacity } })} />
        <Tint label="远雾颜色" value={mist.color ?? '#c9dce2'} onChange={color => set({ horizonMist: { ...mist, color } })} />
      </>}
      <Check label="显示太阳" value={sky.sunVisible ?? environment.timeOfDay !== 'night'} onChange={sunVisible => set({ sunVisible })} />
      <Check label="显示月亮" value={!!moon?.visible} onChange={visible => setMoon({ visible })} />
      {moon?.visible && <>
        <Scalar label="月亮视直径" unit="°" value={moon.angularDiameterDeg ?? 5} step={.1} min={.1} max={80}
          onChange={angularDiameterDeg => setMoon({ angularDiameterDeg })} />
        <Scalar label="月亮方位" unit="°" value={moon.azimuthDeg ?? 135} min={0} max={359.99} onChange={azimuthDeg => setMoon({ azimuthDeg })} />
        <Scalar label="月亮仰角" unit="°" value={moon.elevationDeg ?? 38} min={-90} max={90} onChange={elevationDeg => setMoon({ elevationDeg })} />
        <Tint label="月亮颜色" value={moon.color ?? '#ffedcd'} onChange={color => setMoon({ color })} />
      </>}
      <Strength label="繁星" value={sky.stars ?? 0} onChange={stars => set({ stars })} />
      <Strength label="极光" value={sky.aurora ?? 0} onChange={aurora => set({ aurora })} />
    </>}
  </>
}
