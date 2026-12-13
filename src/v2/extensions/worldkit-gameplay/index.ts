import { worldKitGameplayCore } from './model.js'

export {
  DEFAULT_WORLDKIT_GAMEPLAY_STATE, DEFAULT_WORLDKIT_PHYSICS, parseWorldKitGameplayState, worldKitGameplayCore,
  worldKitGameplaySchema, type WorldKitGameplayState, type WorldKitPhysics, type WorldKitPortal, type WorldKitTrigger,
} from './model.js'

export const worldKitGameplayPlugin = {
  id: worldKitGameplayCore.id,
  name: 'WorldKit 玩法',
  description: '传送门、范围触发器、3D 碰撞盒线框与物理参数。',
  defaultEnabled: true,
  core: worldKitGameplayCore,
  loadSlots: () => import('./panel.js').then(m => ({ extensions: m.WorldKitGameplayPanel })),
  load2d: () => import('./overlay2d.js').then(m => m.drawWorldKitGameplay2D),
  load3d: () => import('./layer3d.js').then(m => m.mountWorldKitGameplay3D),
}

export default worldKitGameplayPlugin
