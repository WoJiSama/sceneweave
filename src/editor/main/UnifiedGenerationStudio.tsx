import { useId } from 'react'
import { Armchair, DoorClosed, House, Mountain, Trees } from 'lucide-react'
import './unified-generation-studio.css'

const scenes = [
  { id: 'interior', title: '酒馆与室内建筑', description: '房间、门窗与家具布置', scale: '12×8m 起', icon: Armchair },
  { id: 'forest', title: '森林与巡林营地', description: '树群、林间空地与小径', scale: '32×24m 起', icon: Trees },
  { id: 'mixed', title: '林中建筑 / 驿站', description: '建筑与野外环境自然衔接', scale: '40×32m 起', icon: House },
  { id: 'natural', title: '河谷、海岸与岩岛', description: '溪流、高地、木桥与山路', scale: '24×18m 起', icon: Mountain },
  { id: 'exploration', title: '地下遗迹与密室', description: '石室、洞道、水道与暗门', scale: '独立场景', icon: DoorClosed },
] as const

export default function UnifiedGenerationStudio({ value, onChange }: {
  value: string
  onChange: (task: typeof scenes[number]['id']) => void
}) {
  const id = useId()
  return <div className="generation-studio">
    <p className="generation-studio-intro">挑一张场景卡片，选好规模与风格即可在本机生成，采用后仍可任意手工修改。</p>
    <div className="generation-studio-cards" role="group" aria-label="生成场景类型">
      {scenes.map(({ id: taskId, title, description, scale, icon: Icon }) => {
        const titleId = `${id}-${taskId}-title`, descriptionId = `${id}-${taskId}-description`, scaleId = `${id}-${taskId}-scale`
        return <button key={taskId} type="button" className="generation-scene-card" data-scene={taskId}
          aria-labelledby={titleId} aria-describedby={`${descriptionId} ${scaleId}`} aria-pressed={value === taskId}
          aria-haspopup="dialog" onClick={() => onChange(taskId)}>
          <span className="generation-scene-icon"><Icon size={17} strokeWidth={1.8} aria-hidden="true"/></span>
          <strong id={titleId} className="generation-scene-title">{title}</strong>
          <span id={scaleId} className="generation-scene-scale">{scale}</span>
          <span id={descriptionId} className="generation-scene-description">{description}</span>
        </button>
      })}
    </div>
  </div>
}
