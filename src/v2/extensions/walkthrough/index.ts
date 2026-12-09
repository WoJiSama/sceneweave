import { mount3d } from './layer3d.js'
import { walkthroughCore } from './model.js'
import { WalkthroughPanel } from './panel.js'

export { computeFogOfWarGrid, resolveCharacterMove, walkthroughCore, walkthroughSchema,
  type CharacterMotionState, type CharacterMoveIntent, type FogOfWarInput, type WalkthroughPhysics, type WalkthroughState } from './model.js'
export { mount3d, resetExplored, type Walkthrough3DContext } from './layer3d.js'
export { WalkthroughPanel } from './panel.js'

export const walkthroughPlugin = {
  id: walkthroughCore.id,
  name: '漫游与战争迷雾',
  description: '切换第一或第三人称试走地形、楼梯和墙体，预览视野遮挡与已探索区域。',
  defaultEnabled: true,
  core: walkthroughCore,
  slots: { viewport3d: WalkthroughPanel },
  mount3d,
}
export default walkthroughPlugin
