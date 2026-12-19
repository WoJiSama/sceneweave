import { surfaceMaterialsCore } from './model.js'

export * from './model.js'

export const surfaceMaterialsPlugin = {
  id: surfaceMaterialsCore.id,
  name: '地表材质',
  description: '切换草坡与道路风格，替换 3D 地表、道路、墙体、木地板及屋顶的材质。',
  defaultEnabled: true,
  includeInStaticExport: true,
  core: surfaceMaterialsCore,
  loadSlots: () => import('./panel.js').then(m => ({ atmosphere: m.SurfaceMaterialsPanel })),
  load3d: () => import('./layer3d.js').then(m => m.mount3d),
}
