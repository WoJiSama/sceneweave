import { mount3d } from './layer3d.js'
import { directorCore } from './model.js'
import { DirectorPanel, DirectorViewport } from './panel.js'

export * from './model.js'
export { mount3d, getDirectorPlayback, type DirectorLayerContext, type DirectorPlaybackState, type DirectorPlaybackController } from './layer3d.js'
export { DirectorPanel, DirectorViewport, type DirectorSlotProps } from './panel.js'

export const directorPlugin = {
  id: directorCore.id,
  name: '导演分镜（WorldKit-Director v1）',
  description: '编排相机航线、分镜与时间轨，在沙盘预览影片并导出 WorldKit 导演剧本。',
  defaultEnabled: true,
  core: directorCore,
  slots: { extensions: DirectorPanel, viewport3d: DirectorViewport },
  mount3d,
}
export default directorPlugin
