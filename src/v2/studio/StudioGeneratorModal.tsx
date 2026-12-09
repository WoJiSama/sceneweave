import { Dice5, ShieldCheck, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { filterWorldForAudience } from '../core/audience.js'
import type { WorldDocumentV2 } from '../core/world.js'
import { GENERATOR_PRESETS, generateProceduralWorld } from '../generators/index.js'
import type { GeneratorArchetype, GeneratorPackId, GeneratorSize } from '../generators/index.js'

const covers = { interior: 'fantasy', dungeon: 'ruins', wilderness: 'wilderness' }
const sizes = { small: '小', medium: '中', large: '大' } as const
const themePackLabels = {
  'fantasy-medieval': '奇幻中世纪',
  'cyberpunk-industrial': '工业赛博朋克',
  'cthulhu-investigation': '克苏鲁调查',
  'modern-urban': '现代都市',
  'ocean-archipelago': '远洋海岛',
} satisfies Record<GeneratorPackId, string>
const randomSeed = () => Math.floor(Math.random() * 999999) + 1

interface GeneratorModalProps {
  packId: string
  onApply: (world: WorldDocumentV2) => void
  onClose: () => void
}

export default function StudioGeneratorModal({ packId: initialPackId, onApply, onClose }: GeneratorModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [archetype, setArchetype] = useState<GeneratorArchetype>('interior')
  const [packId, setPackId] = useState(initialPackId)
  const [size, setSize] = useState<GeneratorSize>('medium')
  const [seed, setSeed] = useState(() => String(randomSeed()))
  const [includeSecretRoom, setSecretRoom] = useState<boolean>(GENERATOR_PRESETS[0].defaultSecretRoom)
  const [error, setError] = useState('')
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])

  const preview = useMemo(() => {
    if (!seed || !Number.isSafeInteger(Number(seed))) return null
    const world = generateProceduralWorld({ archetype, packId, size, seed: Number(seed), includeSecretRoom })
    const player = filterWorldForAudience(world, 'player')
    const secretRooms = world.rooms.filter(room => room.visibility === 'gm').length
    const privateEntities = [...player.rooms, ...player.props, ...player.lights, ...player.notes].filter(entity => entity.visibility === 'gm').length
    const hiddenOpenings = player.walls.flatMap(wall => wall.openings).filter(opening => opening.secret && !opening.revealed).length
    return { world, secretRooms, playerRooms: player.rooms.length, privateCount: privateEntities + hiddenOpenings }
  }, [archetype, packId, size, seed, includeSecretRoom])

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
            <img alt="" src={`${import.meta.env.BASE_URL}assets/home-scenes/${covers[preset.archetype]}-stage1.png`} />
            <strong>{preset.title}</strong><small>{preset.subtitle}</small>
          </button>)}
        </div>
        <div className="sw-generator-settings">
          <label>主题包<select value={packId} onChange={event => setPackId(event.target.value)}>
            {Object.entries(themePackLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            {!Object.hasOwn(themePackLabels, initialPackId) && <option value={initialPackId}>{initialPackId}</option>}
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
        <label className="sw-generator-secret" title={archetype === 'wilderness' ? '室内建筑与探索地城支持秘密藏室' : undefined}>
          <input type="checkbox" disabled={archetype === 'wilderness'} checked={includeSecretRoom} onChange={event => setSecretRoom(event.target.checked)} />
          生成带遮罩的秘密藏室
        </label>
        <div className="sw-generator-preview" role="status">{preview ? <>
          <div><strong>{preview.world.name}</strong> {preview.secretRooms > 0 && <span className="sw-tag">秘密藏室 × {preview.secretRooms}</span>}</div>
          <span>房间 {preview.world.rooms.length} · 墙体 {preview.world.walls.length} · 物件 {preview.world.props.length} · 灯光 {preview.world.lights.length}</span>
          <small><ShieldCheck size={15} aria-hidden="true" /> 玩家可见 {preview.playerRooms} 个房间 · {preview.privateCount === 0 ? '保密实体零泄漏' : `检测到 ${preview.privateCount} 个保密实体`}</small>
        </> : '请输入有效的整数种子。'}</div>
        {error && <p className="sw-error-banner" role="alert">{error}</p>}
        <div className="sw-modal-actions"><button type="button" className="sw-button sw-button-primary" disabled={!preview || preview.privateCount > 0} onClick={() => {
          if (!preview) return
          try { onApply(preview.world) } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
        }}>生成并应用到画布</button></div>
      </div>
    </div>
  </dialog>
}
