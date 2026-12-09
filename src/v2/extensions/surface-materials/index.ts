import { mount3d } from './layer3d.js'
import { surfaceMaterialsCore } from './model.js'
import { SurfaceMaterialsPanel } from './panel.js'

export * from './model.js'
export { mount3d } from './layer3d.js'
export { SurfaceMaterialsPanel } from './panel.js'

export const surfaceMaterialsPlugin = {
  id: surfaceMaterialsCore.id,
  name: '地表材质',
  description: '切换草坡与道路风格，替换 3D 地表、道路、墙体、木地板及屋顶的材质。',
  core: surfaceMaterialsCore,
  slots: { atmosphere: SurfaceMaterialsPanel },
  mount3d,
}
