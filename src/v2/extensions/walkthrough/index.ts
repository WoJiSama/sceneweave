import { walkthroughCore } from './model.js'

export * from './model.js'

export const walkthroughPlugin = {
  id: walkthroughCore.id,
  name: '漫游与战争迷雾',
  description: '切换第一或第三人称试走地形、楼梯和墙体，预览视野遮挡与已探索区域。',
  defaultEnabled: true,
  core: walkthroughCore,
  loadSlots: () => import('./panel.js').then(m => ({ viewport3d: m.WalkthroughPanel })),
  load3d: () => import('./layer3d.js').then(m => m.mount3d),
}
export default walkthroughPlugin
