import { atmospherePlusCore } from './model.js'

export * from './model.js'

export const atmospherePlusPlugin = {
  id: atmospherePlusCore.id,
  name: '天象与动态物件',
  description: '四季光色、奇幻天空与自定义全景、粒子天气，以及物件动态和 GLB 动画。',
  defaultEnabled: true,
  core: atmospherePlusCore,
  loadSlots: () => import('./panel.js').then(m => ({ atmosphere: m.AtmospherePlusPanel, prop: m.PropAnimationPanel })),
  load3d: () => import('./layer3d.js').then(m => m.mount3d),
}

export default atmospherePlusPlugin
