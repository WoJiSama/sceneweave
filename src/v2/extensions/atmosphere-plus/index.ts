import { mount3d } from './layer3d.js'
import { atmospherePlusCore } from './model.js'
import { AtmospherePlusPanel, PropAnimationPanel } from './panel.js'

export * from './model.js'

export const atmospherePlusPlugin = {
  id: atmospherePlusCore.id,
  name: '天象与动态物件',
  description: '四季光色、奇幻天空与自定义全景、粒子天气，以及物件动态和 GLB 动画。',
  defaultEnabled: true,
  core: atmospherePlusCore,
  slots: { atmosphere: AtmospherePlusPanel, prop: PropAnimationPanel },
  mount3d,
}

export default atmospherePlusPlugin
