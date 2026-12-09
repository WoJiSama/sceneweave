import { worldKitGameplayCore } from './model.js'
import { drawWorldKitGameplay2D, mountWorldKitGameplay3D } from './overlay.js'
import { WorldKitGameplayPanel } from './panel.js'

export {
  DEFAULT_WORLDKIT_GAMEPLAY_STATE, DEFAULT_WORLDKIT_PHYSICS, parseWorldKitGameplayState, worldKitGameplayCore,
  worldKitGameplaySchema, type WorldKitGameplayState, type WorldKitPhysics, type WorldKitPortal, type WorldKitTrigger,
} from './model.js'
export { drawWorldKitGameplay2D, mountWorldKitGameplay3D, type WorldKitGameplay2DContext, type WorldKitGameplay3DContext } from './overlay.js'
export { WorldKitGameplayPanel, type WorldKitGameplayPanelContext } from './panel.js'

export const worldKitGameplayPlugin = {
  id: worldKitGameplayCore.id,
  name: 'WorldKit 玩法',
  description: '传送门、范围触发器、3D 碰撞盒线框与物理参数。',
  defaultEnabled: true,
  core: worldKitGameplayCore,
  slots: { extensions: WorldKitGameplayPanel },
  draw2d: drawWorldKitGameplay2D,
  mount3d: mountWorldKitGameplay3D,
}

export default worldKitGameplayPlugin
