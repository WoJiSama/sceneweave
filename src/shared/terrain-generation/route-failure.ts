export const TERRAIN_BRIDGE_ROUTE_HELP = '指定路线可走地面或已有浅滩。需要另设桥位时，可先取消「生成指定路线」，采用地形后用「地形 → 绘制地形 → 桥梁」。'

const routeFailureMessages = {
  terrain_route_bridge_unsupported: TERRAIN_BRIDGE_ROUTE_HELP,
  terrain_route_search_failed: '本次未找到满足净宽的指定路线。请移动起点或终点、调小净宽，或在有浅滩时选择「允许真实浅滩」。',
  terrain_route_clearance_failed: '指定路线的转角无法满足完整净宽。请移动起点或终点，或调小净宽后重新预览。',
} as const

type TerrainRouteFailureCode = keyof typeof routeFailureMessages

export function terrainRouteFailureMessage(code: unknown): string | undefined {
  return typeof code === 'string' && Object.hasOwn(routeFailureMessages, code)
    ? routeFailureMessages[code as TerrainRouteFailureCode] : undefined
}

export class TerrainRouteGenerationError extends Error {
  constructor(readonly code: TerrainRouteFailureCode, message: string) {
    super(message)
    this.name = 'TerrainRouteGenerationError'
  }
}
