import { Box, Dice5, ShieldCheck, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { filterWorldForAudience, type WeatherKind, type WorldDocumentV2 } from '@sceneweave/core'
import {
  GENERATOR_PRESETS, generateProceduralWorld, type GeneratorArchetype, type GeneratorDepth, type GeneratorSecretRoomDisplay, type GeneratorSize,
} from '@sceneweave/generators'
import { CREATION_THEME_LABELS, DEFAULT_CREATION_THEME, isCreationThemeId } from './pack-registry.js'
import { MapPreview } from './MapPreview.js'
import { sceneEffects, weatherLabels } from './scene-effects.js'
import './studio-generator.css'

const covers = { interior: 'thumbs/fantasy.webp', dungeon: 'thumbs/ruins.webp', wilderness: 'thumbs/wilderness.webp', street: 'street-stage1.png' }
const sizes = { small: '小', medium: '中', large: '大' } as const
const depths = {
  basic: { label: '基础', description: '生成地形、道路、桥和建筑轮廓，留待手工布置。' },
  standard: { label: '标准', description: '在相同街区中增加建筑外观、门窗、绿化和街景。' },
  detailed: { label: '精细', description: '为可进入的住户、店铺与工坊布置家具、灯光和生活细节，预留入户通路。' },
} satisfies Record<GeneratorDepth, { label: string; description: string }>
const initialPreset = GENERATOR_PRESETS[0]
const randomSeed = () => Math.floor(Math.random() * 999999) + 1

interface GeneratorModalProps {
  packId: string
  onApply: (world: WorldDocumentV2, startIn3D: boolean) => void
  onClose: () => void
}

export default function StudioGeneratorModal({ packId: initialPackId, onApply, onClose }: GeneratorModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [archetype, setArchetype] = useState<GeneratorArchetype>(initialPreset.archetype)
  const [packId, setPackId] = useState<string>(isCreationThemeId(initialPackId) ? initialPackId : DEFAULT_CREATION_THEME)
  const [size, setSize] = useState<GeneratorSize>('medium')
  const [depth, setDepth] = useState<GeneratorDepth>('standard')
  const [weather, setWeather] = useState<WeatherKind | 'auto'>('auto')
  const [seed, setSeed] = useState(() => String(randomSeed()))
  const [includeSecretRoom, setSecretRoom] = useState<boolean>(initialPreset.defaultSecretRoom)
  const [secretRoomDisplay, setSecretRoomDisplay] = useState<GeneratorSecretRoomDisplay>('conceal')
  const [error, setError] = useState('')
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])

  const indoor = archetype === 'interior' || archetype === 'dungeon'
  const street = archetype === 'street'
  const town = isCreationThemeId(packId)
  const validSeed = !!seed && Number.isSafeInteger(Number(seed))
  const preview = useMemo(() => {
    if (!validSeed) return null
    let world: WorldDocumentV2
    try {
      world = generateProceduralWorld({ archetype, packId, size, seed: Number(seed), includeSecretRoom: indoor && includeSecretRoom,
        depth: street ? depth : undefined, streetLayout: street && town ? 'terraced' : undefined,
        secretRoomDisplay: indoor ? secretRoomDisplay : undefined,
        weather: weather === 'auto' ? undefined : weather })
    } catch {
      return null
    }
    const player = filterWorldForAudience(world, 'player')
    const secretRooms = world.rooms.filter(room => room.visibility === 'gm').length
    const privateEntities = [...player.rooms, ...player.props, ...player.lights, ...player.notes].filter(entity => entity.visibility === 'gm').length
    const hiddenOpenings = player.walls.flatMap(wall => wall.openings).filter(opening => opening.secret && !opening.revealed).length
    return { world, player, effects: sceneEffects(player), secretRooms, privateCount: privateEntities + hiddenOpenings }
  }, [archetype, packId, size, seed, validSeed, includeSecretRoom, indoor, street, town, depth, secretRoomDisplay, weather])

  function generate(startIn3D: boolean) {
    if (!preview || preview.privateCount > 0) return
    try { onApply(preview.world, startIn3D) } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }

  return <dialog ref={dialogRef} className="sw-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="sw-generator-title"
    onCancel={event => { event.preventDefault(); onClose() }} onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="sw-modal">
      <header className="sw-modal-header">
        <h2 id="sw-generator-title">参数生成地图</h2>
        <button className="sw-icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={19} /></button>
      </header>
      <div className="sw-modal-body sw-generator">
        <div className="sw-generator-presets" role="group" aria-label="地图类型">
          {GENERATOR_PRESETS.map(preset => <button type="button" className="sw-button sw-generator-card" key={preset.archetype}
            aria-label={preset.title} aria-pressed={archetype === preset.archetype} onClick={() => {
              setArchetype(preset.archetype)
              setSecretRoom(preset.defaultSecretRoom)
            }}>
            <img alt="" src={`${import.meta.env.BASE_URL}assets/home-scenes/${covers[preset.archetype]}`} />
            <strong>{preset.title}</strong><small>{town && preset.archetype === 'street'
              ? '共墙排屋、栏杆天台与桥头小巷' : preset.subtitle}</small>
          </button>)}
        </div>
        <div className="sw-generator-settings">
          <label>主题包<select value={packId} onChange={event => setPackId(event.target.value)}>
            {Object.entries(CREATION_THEME_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <label>天气<select value={weather} onChange={event => setWeather(event.target.value as WeatherKind | 'auto')}>
            <option value="auto">跟随场景</option>
            {Object.entries(weatherLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <div>地图大小<div className="sw-segmented" role="group" aria-label="地图大小">
            {(Object.keys(sizes) as GeneratorSize[]).map(value => <button type="button" key={value}
              aria-pressed={size === value} onClick={() => setSize(value)}>{sizes[value]}</button>)}
          </div></div>
          <div><label htmlFor="sw-generator-seed">种子</label><div className="sw-generator-seed">
            <input id="sw-generator-seed" type="number" step="1" value={seed} onChange={event => setSeed(event.target.value)} />
            <button className="sw-icon-button" aria-label="随机种子" title="随机种子" type="button" onClick={() => setSeed(String(randomSeed()))}><Dice5 size={18} /></button>
          </div></div>
        </div>
        {street && <div className="sw-generator-depth">
          <div>生成深度</div>
          <div className="sw-segmented" role="group" aria-label="生成深度" aria-describedby="sw-generator-depth-detail">
            {(Object.keys(depths) as GeneratorDepth[]).map(value => <button type="button" key={value}
              aria-pressed={depth === value} onClick={() => setDepth(value)}>{depths[value].label}</button>)}
          </div>
          <small id="sw-generator-depth-detail">{depths[depth].description}</small>
        </div>}
        <label className="sw-generator-secret" title={indoor ? undefined : '室内建筑与探索地城支持秘密藏室'}>
          <input type="checkbox" disabled={!indoor} checked={includeSecretRoom} onChange={event => setSecretRoom(event.target.checked)} />
          生成秘密藏室
        </label>
        {indoor && includeSecretRoom && <label className="sw-generator-secret">
          玩家图中的密室
          <select value={secretRoomDisplay} onChange={event => setSecretRoomDisplay(event.currentTarget.value === 'fog' ? 'fog' : 'conceal')}>
            <option value="conceal">隐藏存在</option>
            <option value="fog">未知区域（实色迷雾）</option>
          </select>
        </label>}
        <div className="sw-generator-result">
          {preview && <MapPreview key={preview.world.id} label="生成地图的玩家预览" view={preview.player} gridVisible={false} showBuildingRoofs={street} />}
          <div className="sw-generator-preview" role="status">{preview ? <>
            <div><strong>{preview.world.name}</strong></div>
            {town && archetype === 'street' ? <span>
              {preview.world.rooms.length} 户 · {preview.world.buildings.filter(b => b.roomIds.length > 1).length} 组连排
              {' · '}{preview.world.rooms.filter(r => r.frontage?.roof.style === 'flat').length} 座天台
            </span> : <span>房间 {preview.world.rooms.length} · 墙体 {preview.world.walls.length} · 物件 {preview.world.props.length} · 灯光 {preview.world.lights.length}</span>}
            {town && street && <span>物件 {preview.world.props.length} · 灯光 {preview.world.lights.length}</span>}
            <span className="sw-showcase-tags">{preview.effects.labels.map(label => <span className="sw-tag" key={label}>{label}</span>)}</span>
            <small><ShieldCheck size={15} aria-hidden="true" /> 玩家可见 {preview.player.rooms.length} 个房间
              {preview.privateCount ? ` · 检测到 ${preview.privateCount} 个保密实体`
                : preview.secretRooms > 0 && ` · 已隐藏 ${preview.secretRooms} 间密室，请核对玩家预览`}</small>
          </> : validSeed ? '当前参数无法生成有效布局，请更换种子或地图大小。' : '请输入有效的整数种子。'}</div>
        </div>
        {error && <p className="sw-error-banner" role="alert">{error}</p>}
      </div>
      <footer className="sw-modal-actions sw-generator-actions">
        <button type="button" className="sw-button sw-button-primary" disabled={!preview || preview.privateCount > 0}
          onClick={() => generate(false)}>生成并应用到画布</button>
        <button type="button" className="sw-button" disabled={!preview || preview.privateCount > 0}
          onClick={() => generate(true)}><Box size={16} aria-hidden="true" />生成并打开 3D 沙盘</button>
      </footer>
    </div>
  </dialog>
}
