import {
  ArrowUpRight, Box, BrickWall, Bridge, DoorOpen, DoorStairwell, Grid2X2, LandPlot, Lightbulb,
  Mountain, MousePointer2, NotebookPen, Route, SprayCan, Square, SquareDashed, Waves, type LucideIcon,
} from 'lucide-react'
import type { Tool2D } from '@sceneweave/render-canvas2d'
import './map-tool-rail.css'

const groupLabels = { build: '建造', path: '通路', terrain: '地貌', furnish: '布置', gm: '主持' }

export const railTools = [
  { tool: 'select', label: '选择', key: 'V', group: 'build', icon: MousePointer2 },
  { tool: 'room', label: '房间', key: 'R', group: 'build', icon: Square },
  { tool: 'wall', label: '墙体', key: 'W', group: 'build', icon: BrickWall },
  { tool: 'door', label: '门', key: 'D', group: 'build', icon: DoorOpen },
  { tool: 'window', label: '窗', key: 'F', group: 'build', icon: Grid2X2 },
  { tool: 'road', label: '道路', key: 'P', group: 'path', icon: Route },
  { tool: 'bridge', label: '桥梁', key: null, group: 'path', icon: Bridge },
  { tool: 'stairs', label: '楼梯', key: null, group: 'path', icon: DoorStairwell },
  { tool: 'ramp', label: '坡道', key: null, group: 'path', icon: ArrowUpRight },
  { tool: 'terrain', label: '地形', key: 'G', group: 'terrain', icon: LandPlot },
  { tool: 'water', label: '水域', key: 'A', group: 'terrain', icon: Waves },
  { tool: 'terrain-sculpt', label: '雕塑', key: 'T', group: 'terrain', icon: Mountain },
  { tool: 'prop', label: '物件', key: 'O', group: 'furnish', icon: Box },
  { tool: 'prop-scatter', label: '撒点', key: 'B', group: 'furnish', icon: SprayCan },
  { tool: 'light', label: '光源', key: 'L', group: 'furnish', icon: Lightbulb },
  { tool: 'mask', label: '遮罩', key: 'M', group: 'gm', icon: SquareDashed },
  { tool: 'note', label: '注记', key: 'N', group: 'gm', icon: NotebookPen },
] as const satisfies ReadonlyArray<{
  tool: Tool2D
  label: string
  key: string | null
  group: keyof typeof groupLabels
  icon: LucideIcon
}>

export function MapToolRail({ tool, onChoose }: {
  tool: Tool2D
  onChoose: (tool: Tool2D) => void
}) {
  return <nav className="sw-tool-rail sw-map-tool-rail" aria-label="绘图工具">
    {Object.entries(groupLabels).map(([group, label]) => <div key={group} className="sw-map-tool-group" role="group" aria-label={label}>
      <span className="sw-map-tool-heading" aria-hidden="true">{label}</span>
      <div className="sw-map-tool-buttons">
        {railTools.filter(entry => entry.group === group).map(entry => <button key={entry.tool} type="button" className="sw-map-tool-button"
          aria-label={`工具：${entry.label}`} aria-pressed={tool === entry.tool}
          title={entry.key ? `${entry.label} (${entry.key})` : entry.label}
          onClick={() => onChoose(entry.tool)}>
          <entry.icon size={14} aria-hidden="true" />
          {entry.label}
        </button>)}
      </div>
    </div>)}
  </nav>
}
