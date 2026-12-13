import { Dice5, ShieldCheck, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { filterWorldForAudience, type WorldDocumentV2 } from '@sceneweave/core'
import { GENERATOR_PRESETS, generateProceduralWorld, type GeneratorArchetype, type GeneratorSize } from '@sceneweave/generators'
import { STUDIO_PACK_LABELS } from './pack-registry.js'

const covers = { interior: 'fantasy', dungeon: 'ruins', wilderness: 'wilderness', street: 'street' }
const sizes = { small: '小', medium: '中', large: '大' } as const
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

  const indoor = archetype === 'interior' || archetype === 'dungeon'
  const town = packId === 'fantasy-medieval'
  const validSeed = !!seed && Number.isSafeInteger(Number(seed))
  const preview = useMemo(() => {
    if (!validSeed) return null
    let world: WorldDocumentV2
    try {
      world = generateProceduralWorld({ archetype, packId, size, seed: Number(seed), includeSecretRoom })
    } catch {
      return null
    }
    const player = filterWorldForAudience(world, 'player')
    const secretRooms = world.rooms.filter(room => room.visibility === 'gm').length
    const privateEntities = [...player.rooms, ...player.props, ...player.lights, ...player.notes].filter(entity => entity.visibility === 'gm').length
    const hiddenOpenings = player.walls.flatMap(wall => wall.openings).filter(opening => opening.secret && !opening.revealed).length
    return { world, secretRooms, playerRooms: player.rooms.length, privateCount: privateEntities + hiddenOpenings }
  }, [archetype, packId, size, seed, validSeed, includeSecretRoom])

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
            <strong>{preset.title}</strong><small>{town && preset.archetype === 'street'
              ? '共墙排屋、栏杆天台与桥头小巷' : preset.subtitle}</small>
          </button>)}
        </div>
        <div className="sw-generator-settings">
          <label>主题包<select value={packId} onChange={event => setPackId(event.target.value)}>
            {Object.entries(STUDIO_PACK_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            {!Object.hasOwn(STUDIO_PACK_LABELS, initialPackId) && <option value={initialPackId}>{initialPackId}</option>}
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
        <label className="sw-generator-secret" title={indoor ? undefined : '室内建筑与探索地城支持秘密藏室'}>
          <input type="checkbox" disabled={!indoor} checked={includeSecretRoom} onChange={event => setSecretRoom(event.target.checked)} />
          生成带遮罩的秘密藏室
        </label>
        <div className="sw-generator-preview" role="status">{preview ? <>
          <div><strong>{preview.world.name}</strong> {preview.secretRooms > 0 && <span className="sw-tag">秘密藏室 × {preview.secretRooms}</span>}</div>
          {town && archetype === 'street' ? <span>
            {preview.world.rooms.length} 户 · {preview.world.buildings.filter(b => b.roomIds.length > 1).length} 组连排
            {' · '}{preview.world.rooms.filter(r => r.frontage?.roof.style === 'flat').length} 座天台
          </span> : <span>房间 {preview.world.rooms.length} · 墙体 {preview.world.walls.length} · 物件 {preview.world.props.length} · 灯光 {preview.world.lights.length}</span>}
          <small><ShieldCheck size={15} aria-hidden="true" /> 玩家可见 {preview.playerRooms} 个房间 · {preview.privateCount === 0 ? '保密实体零泄漏' : `检测到 ${preview.privateCount} 个保密实体`}</small>
        </> : validSeed ? '当前参数无法生成有效布局，请更换种子或地图大小。' : '请输入有效的整数种子。'}</div>
        {error && <p className="sw-error-banner" role="alert">{error}</p>}
        <div className="sw-modal-actions"><button type="button" className="sw-button sw-button-primary" disabled={!preview || preview.privateCount > 0} onClick={() => {
          if (!preview) return
          try { onApply(preview.world) } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
        }}>生成并应用到画布</button></div>
      </div>
    </div>
  </dialog>
}
