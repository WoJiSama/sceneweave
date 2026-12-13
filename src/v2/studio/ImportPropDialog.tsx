import { useState } from 'react'
import { mapLengthToMm, type TacticalGridV2 } from '@sceneweave/core'
import { StudioDialog } from './StudioModals.js'
import { gridLabel } from './MapUnits.js'

interface Props {
  kind: 'model' | 'image'
  file: File
  grid: TacticalGridV2
  onImport: (longestSideMm: number, asToken: boolean) => void
  onClose: () => void
}

export default function ImportPropDialog({ kind, file, grid, onImport, onClose }: Props) {
  const [asToken, setToken] = useState(false)
  const [size, setSize] = useState(kind === 'image' ? '1.4' : '1.8')
  const model = kind === 'model'
  const format = file.name.split('.').at(-1)?.toLowerCase()
  const description = !model ? '保留原图宽深比。2D 显示图片，3D 使用平面图卡，无法从图片恢复立体结构。'
    : format === 'obj' ? '导入面片与顶点色，转换为静态 GLB。使用材质的 OBJ 可与 MTL 和贴图一起打包为 ZIP。'
    : format === 'zip' ? '将一个 .gltf 或 .obj 与引用的 .bin、.mtl 和 PNG、JPEG 或 WebP 贴图一起打包，保留同目录或下级目录。OBJ 支持单个 MTL 的漫反射颜色和 map_Kd 贴图。'
    : format === 'gltf' ? '支持自包含 glTF 2.0 三角网格，缓冲区和贴图需内嵌。动画、骨骼、形变和扩展压缩数据不支持。'
    : '支持内嵌网格和贴图的 GLB 2.0。按静态模型摆放，不提供骨骼和动画编辑。'
  const valid = Number.isSafeInteger(Math.round(Number(size) * 1000)) && Number(size) >= .001
  return <StudioDialog title="导入物件或棋子" onClose={onClose}>
    <form className="sw-map-settings" onSubmit={event => {
      event.preventDefault()
      if (valid) onImport(mapLengthToMm(Number(size), 'm'), asToken)
    }}>
      <strong>{file.name}</strong>
      <p>{description}</p>
      <div className="sw-measure-fields">
        <label className="sw-field"><span>作为</span>
          <select value={asToken ? 'token' : 'prop'} onChange={event => setToken(event.currentTarget.value === 'token')}>
            <option value="prop">场景物件</option>
            <option value="token">静态棋子</option>
          </select>
        </label>
        <label className="sw-field"><span>{model ? '模型最长边' : '图片长边'}（米）</span>
          <input type="number" step="0.001" min="0.001" value={size} onChange={event => setSize(event.currentTarget.value)} required />
        </label>
      </div>
      <p>{gridLabel(grid)} · {valid && `长边约 ${Number((Number(size) * 1000 / grid.sizeMm).toFixed(3))} 格。`}
        放在当前楼层中心，可调整位置、朝向和高度。{asToken && '初始占地 1 × 1 格，可改为实际尺寸。静态棋子没有可切换的姿势。'}</p>
      <div className="sw-modal-actions">
        <button type="submit" className="sw-button sw-button-primary" disabled={!valid}>确认导入</button>
        <button type="button" className="sw-button" onClick={onClose}>取消</button>
      </div>
    </form>
  </StudioDialog>
}
