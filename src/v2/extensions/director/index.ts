import { directorCore } from './model.js'

export * from './model.js'

export const directorPlugin = {
  id: directorCore.id,
  name: '导演分镜（WorldKit-Director v1）',
  description: '编排相机航线、分镜与时间轨，在沙盘预览影片并导出 WorldKit 导演剧本。',
  defaultEnabled: true,
  core: directorCore,
  loadSlots: () => import('./panel.js').then(m => ({ extensions: m.DirectorPanel, viewport3d: m.DirectorViewport })),
  load3d: () => import('./layer3d.js').then(m => m.mount3d),
}
export default directorPlugin
