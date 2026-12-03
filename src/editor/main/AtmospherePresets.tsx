import { useEffect, useState } from 'react'
import type { SceneCommand } from '../../shared/commands/commands'
import type { SceneDocument } from '../../shared/model/scene'
import type { HistoryIdentity } from '../../shared/model/history'
import { ATMOSPHERE_PRESETS, atmospherePresetCommands, atmospherePresetUnavailable, currentAtmospherePreset, usesFloorAtmosphere } from './atmosphere-presets'

type Preset = typeof ATMOSPHERE_PRESETS[number]

export default function AtmospherePresets({ scene, layerId, historyIdentity, disabled, onPreview }: {
  scene: SceneDocument; layerId: string; historyIdentity?:HistoryIdentity;disabled: boolean; onPreview: (commands: SceneCommand[], description: string) => void
}) {
  const floor = scene.floors[scene.userLayers[layerId]?.floorId]
  const current = currentAtmospherePreset(scene, floor?.id, historyIdentity)
  const [error, setError] = useState<string | null>(null)
  const recipe = ATMOSPHERE_PRESETS.find(value => value.id === (current ?? 'daylight'))!
  const unavailable = atmospherePresetUnavailable(scene, layerId, historyIdentity)
  const floorScoped = usesFloorAtmosphere(scene, floor?.id ?? '', historyIdentity)
  const scopeName = floorScoped ? '本层' : '全图'
  useEffect(() => { setError(null) }, [scene.sceneId, floor?.id, layerId])

  const applyPreset = (preset: Preset) => {
    try {
      setError(null)
      const commands = atmospherePresetCommands(scene, layerId, preset.id, historyIdentity)
      if (commands.length) onPreview(commands, floorScoped ? `切换${floor?.name ?? '本层'}氛围 · ${preset.name}` : `切换全图氛围 · ${preset.name}`)
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const presetButton = (preset: Preset) => <button key={preset.id} type="button" className={`atmosphere-preset-button ${current === preset.id ? 'primary' : 'secondary'}`}
    aria-pressed={current === preset.id} disabled={disabled || !!unavailable}
    onClick={() => applyPreset(preset)}>{preset.name}</button>

  return <section className="workspace-control-section" aria-label="氛围预设">
    <h3>氛围预设</h3>
    <p className="workspace-panel-intro">一键切换整体光影与氛围，随时可 Ctrl+Z 撤销。</p>
    <div className="art-style-presets atmosphere-primary-presets" role="group" aria-label="切换氛围">{ATMOSPHERE_PRESETS.slice(0, 5).map(presetButton)}</div>
    <p className="asset-muted" role="status">{current ? `当前：${recipe.name}。${floorScoped && current === 'neutral' ? '恢复本层的中性光影。' : recipe.description}` : '当前使用自定氛围。'}</p>
    {unavailable && <p role="status">{unavailable}</p>}
    {error && <p role="alert" className="asset-form-error">{error}</p>}
    <details className="workspace-advanced"><summary>更多氛围</summary>
      <div className="art-style-presets">{ATMOSPHERE_PRESETS.slice(5).map(presetButton)}</div>
    </details>
    <details className="workspace-advanced"><summary>预设配方与作用范围</summary>
      <p>{floorScoped ? `光影、调色和薄雾作用于当前楼层「${floor?.name ?? '未选择'}」。` : `环境光与调色覆盖全图，薄雾覆盖当前楼层「${floor?.name ?? '未选择'}」。`}</p>
      {!current && <p>以下是{recipe.name}配方。</p>}
      <dl className="asset-facts"><dt>{scopeName}环境色</dt><dd>{recipe.environment.ambientColor} · 强度 {recipe.environment.ambientOpacity}</dd>
        <dt>{scopeName}曝光与光向</dt><dd>{recipe.environment.exposure} · {recipe.environment.lightDirectionDeg}°</dd>
        <dt>接触阴影</dt><dd>{recipe.environment.contactShadowMm} mm · 强度 {recipe.environment.contactShadowOpacity}</dd>
        <dt>{scopeName}调色</dt><dd>{recipe.filter ? `曝光 ${recipe.filter.exposure} · 饱和度 ${recipe.filter.saturation} · 对比度 ${recipe.filter.contrast} · 暗角 ${recipe.filter.vignette}` : '移除预设调色'}</dd>
        <dt>楼层薄雾</dt><dd>{recipe.fog ? `${recipe.fog.color} · 透明度 ${recipe.fog.opacity} · 纹理尺度 ${recipe.fog.scaleMm} mm` : '移除预设薄雾'}</dd>
      </dl><p>预设效果用于主持人和玩家出图。独立灯光、区域雾和滤镜可以与预设叠加。</p>
    </details>
  </section>
}
