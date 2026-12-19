import {
  Building2, Layers, Trees, WandSparkles, Warehouse, ArrowUpRight, Box, BrickWall, Bridge, DoorOpen, DoorStairwell, Grid2X2, LandPlot, Lightbulb,
  Mountain, MousePointer2, NotebookPen, Route, SprayCan, Square, SquareDashed, Waves, type LucideIcon,
} from 'lucide-react'
import type { Tool2D } from '@sceneweave/render-canvas2d'
import './map-tool-rail.css'

export const categories = [
  { id: 'select', label: '选择', icon: MousePointer2, tool: 'select' },
  { id: 'inside', label: '室内建筑', icon: Building2, tool: 'room' },
  { id: 'outside', label: '室外环境', icon: Trees, tool: 'terrain' },
  { id: 'plan', label: '区域规划', icon: Layers, tool: 'select' },
  { id: 'generate', label: '批量生成', icon: WandSparkles, tool: 'select' },
  { id: 'houses', label: '建筑库', icon: Warehouse, tool: 'select' },
  { id: 'items', label: '物品库', icon: Box, tool: 'prop' },
  { id: 'gm', label: '主持人', icon: NotebookPen, tool: 'note' },
] as const
export type Category = typeof categories[number]['id']

export const railTools = [
  { tool: 'select', label: '选择', key: 'V', group: 'select', icon: MousePointer2 },
  { tool: 'room', label: '房间', key: null, group: 'inside', icon: Square },
  { tool: 'wall', label: '墙体', key: null, group: 'inside', icon: BrickWall },
  { tool: 'door', label: '门', key: null, group: 'inside', icon: DoorOpen },
  { tool: 'window', label: '窗', key: null, group: 'inside', icon: Grid2X2 },
  { tool: 'road', label: '道路', key: 'P', group: 'outside', icon: Route },
  { tool: 'bridge', label: '桥梁', key: null, group: 'outside', icon: Bridge },
  { tool: 'stairs', label: '楼梯', key: null, group: 'inside', icon: DoorStairwell },
  { tool: 'ramp', label: '坡道', key: null, group: 'inside', icon: ArrowUpRight },
  { tool: 'terrain', label: '地形', key: 'G', group: 'outside', icon: LandPlot },
  { tool: 'water', label: '水域', key: null, group: 'outside', icon: Waves },
  { tool: 'terrain-sculpt', label: '雕塑', key: 'T', group: 'outside', icon: Mountain },
  { tool: 'prop', label: '物件', key: 'O', group: 'items', icon: Box },
  { tool: 'prop-scatter', label: '撒点', key: 'B', group: 'items', icon: SprayCan },
  { tool: 'light', label: '光源', key: 'L', group: 'gm', icon: Lightbulb },
  { tool: 'mask', label: '遮罩', key: 'M', group: 'gm', icon: SquareDashed },
  { tool: 'note', label: '注记', key: 'N', group: 'gm', icon: NotebookPen },
] as const satisfies ReadonlyArray<{
  tool: Tool2D
  label: string
  key: string | null
  group: Category
  icon: LucideIcon
}>

export function categoryOf(tool: Tool2D): Category {
  return railTools.find(item => item.tool === tool)?.group ?? 'outside'
}

export function MapToolRail({ category, onChoose, radial = false }: {
  category: Category
  onChoose: (category: Category) => void
  radial?: boolean
}) {
  return <nav className={radial ? 'sw-radial' : 'sw-map-tool-rail'} aria-label={radial ? '快捷轮盘' : '绘图工具'}>
    {categories.map(({ id, label, icon: Icon }, index) =>
      <button key={id} type="button" aria-pressed={category === id}
        title={label + ' (' + (index + 1) + ')'} onClick={() => onChoose(id)}>
        <Icon size={19} aria-hidden="true" />{label}<kbd aria-hidden="true">{index + 1}</kbd>
      </button>)}
  </nav>
}

export function ToolChoices({ category, tool, onChoose }: {
  category: Category
  tool: Tool2D
  onChoose: (tool: Tool2D) => void
}) {
  const choices = railTools.filter(item => item.group === category)
  if (choices.length < 2 || category === 'items') return null
  return <div className="sw-tool-choices" role="group" aria-label="分类工具">
    {choices.map(item => <button key={item.tool} type="button" className="sw-button"
      aria-label={'工具：' + item.label} aria-pressed={tool === item.tool || (tool === 'nature-brush' && item.tool === 'terrain')}
      title={item.key ? item.label + ' (' + item.key + ')' : item.label} onClick={() => onChoose(item.tool)}>
      <item.icon size={15} aria-hidden="true" />{item.label}
    </button>)}
  </div>
}
