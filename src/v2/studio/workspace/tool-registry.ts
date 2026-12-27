import {
  ArrowUpRight, Box, BrickWall, Bridge, DoorOpen, DoorStairwell, Grid2X2, LandPlot, Lightbulb,
  Mountain, MousePointer2, NotebookPen, Route, SprayCan, Square, SquareDashed, Stamp, Waves, Waypoints, type LucideIcon,
} from 'lucide-react'
import type { DistrictV2, Id } from '@sceneweave/core'
import type { DistrictEditOverlay, Tool2D } from '@sceneweave/render-canvas2d'

/** UI session state only. Several intents share the same underlying canvas tool. */
export type WorkspaceIntent =
  | { kind: 'select' }
  | { kind: 'draw'; tool: Tool2D }
  | { kind: 'drawDistrict'; districtKind: DistrictV2['kind']; forestRole?: 'backdrop' | 'solid' }
  | { kind: 'editDistrict'; areaId: Id }
  | { kind: 'fill'; targetKind?: 'ground' | 'room' | 'road' }
  | { kind: 'placeAssembly' }

export const WORKSPACE_DISTRICT_INSERT_LABEL = '弹性插块'

export const WORKSPACE_DISTRICT_OPERATIONS = [
  { mode: 'split', label: '切分' },
  { mode: 'merge', label: '合并' },
  { mode: 'transfer', label: '划转' },
  { mode: 'erase', label: '擦除画笔' },
  { mode: 'restore', label: '恢复画笔' },
  { mode: 'graft', label: '结构嫁接' },
] as const satisfies readonly { mode: Exclude<DistrictEditOverlay['mode'], 'insert'>; label: string }[]

export const WORKSPACE_DISTRICT_ACTIONS = [
  { label: '画分区', intent: { kind: 'drawDistrict', districtKind: 'meadow' } },
  { label: '区域填充', intent: { kind: 'fill' } },
  { label: '沿路填充', intent: { kind: 'fill', targetKind: 'road' } },
] as const satisfies readonly { label: string; intent: WorkspaceIntent }[]

function category<const Key extends string, const Tool extends Tool2D>(
  shortcut: number, id: Key, label: string, tool: Tool,
) {
  return { shortcut, id, label, tool, 'data-category': id } as const
}

// Both the dock and the clockwise Tab wheel use this order.
export const WORKSPACE_CATEGORIES = [
  category(1, 'select', '选择', 'select'),
  category(2, 'inside', '室内建筑', 'room'),
  category(3, 'terrain', '地形水域', 'terrain'),
  category(4, 'paths', '道路桥梁', 'road'),
  { ...category(5, 'districts', '分区填充', 'select'), actions: WORKSPACE_DISTRICT_ACTIONS },
  category(6, 'houses', '建筑拼装', 'select'),
  category(7, 'items', '物品棋子', 'prop'),
  category(8, 'gm', '主持人', 'note'),
] as const

export type WorkspaceCategory = typeof WORKSPACE_CATEGORIES[number]['id']

export const WORKSPACE_RAIL_TOOLS = [
  { tool: 'select', label: '选择', key: 'V', group: 'select', icon: MousePointer2 },
  { tool: 'room', label: '房间', key: null, group: 'inside', icon: Square },
  { tool: 'wall', label: '墙体', key: null, group: 'inside', icon: BrickWall },
  { tool: 'door', label: '门', key: null, group: 'inside', icon: DoorOpen },
  { tool: 'window', label: '窗', key: null, group: 'inside', icon: Grid2X2 },
  { tool: 'stairs', label: '楼梯', key: null, group: 'inside', icon: DoorStairwell },
  { tool: 'ramp', label: '坡道', key: null, group: 'inside', icon: ArrowUpRight },
  { tool: 'terrain', label: '地形', key: 'G', group: 'terrain', icon: LandPlot },
  { tool: 'water', label: '水域', key: null, group: 'terrain', icon: Waves },
  { tool: 'terrain-sculpt', label: '雕塑', key: 'T', group: 'terrain', icon: Mountain },
  { tool: 'road', label: '道路', key: 'P', group: 'paths', icon: Route },
  { tool: 'bridge', label: '桥梁', key: null, group: 'paths', icon: Bridge },
  { tool: 'prop', label: '物件', key: 'O', group: 'items', icon: Box },
  { tool: 'prop-scatter', label: '撒点', key: 'B', group: 'items', icon: SprayCan },
  { tool: 'prop-line', label: '沿线刷', key: null, group: 'items', icon: Waypoints },
  { tool: 'decal', label: '故事贴花', key: null, group: 'items', icon: Stamp },
  { tool: 'light', label: '光源', key: 'L', group: 'gm', icon: Lightbulb },
  { tool: 'mask', label: '遮罩', key: 'M', group: 'gm', icon: SquareDashed },
  { tool: 'note', label: '注记', key: 'N', group: 'gm', icon: NotebookPen },
] as const satisfies readonly {
  tool: Tool2D
  label: string
  key: string | null
  group: WorkspaceCategory
  icon: LucideIcon
}[]

export function categoryOfTool(tool: Tool2D): WorkspaceCategory {
  // The nature brush is a submode of terrain, without a separate rail button.
  return WORKSPACE_RAIL_TOOLS.find(item => item.tool === tool)?.group ?? 'terrain'
}

export function categoryByShortcut(key: number | string): WorkspaceCategory | undefined {
  return WORKSPACE_CATEGORIES.find(item => String(item.shortcut) === String(key))?.id
}
