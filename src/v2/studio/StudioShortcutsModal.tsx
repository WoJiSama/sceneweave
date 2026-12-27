import { useState } from 'react'
import { StudioDialog } from './StudioModals.js'
import { WORKSPACE_CATEGORIES } from './workspace/tool-registry.js'
import { commands, commandKeys, defaults, keyLabel, rebind, usableKeys, type Bindings } from './use-map-navigation.js'
import { controlPresets, type ControlPreset } from './viewport-preferences.js'

export function StudioShortcutsModal({ onClose, bindings, onBindings, preset, onPreset }: {
  preset: ControlPreset
  onPreset: (value: ControlPreset) => void
  onClose: () => void
  bindings: Bindings
  onBindings: (value: Bindings) => void
}) {
  const [message, setMessage] = useState('')
  function update(value: Bindings, notice: string) {
    onBindings(value)
    try {
      localStorage.setItem('sceneweave.navigation', JSON.stringify(value))
      setMessage(notice)
    } catch { setMessage(notice + '。浏览器不允许保存，仅本次有效。') }
  }
  return <StudioDialog title="快捷键与操作指南" onClose={onClose}>
    <h3 className="sw-shortcuts-heading">视角操作</h3>
    <div className="sw-segmented" role="group" aria-label="视角操作预设">
      {(['standard', 'classic'] as const).map(id => <button type="button" key={id} aria-pressed={id === preset}
        onClick={() => onPreset(id)}>{controlPresets[id]}</button>)}
    </div>
    <dl className="sw-shortcuts">
      <dt>3D 环绕</dt><dd>{preset === 'classic' ? '右键拖动' : '中键拖动或 Alt + 左键拖动'}，也可按住 {keyLabel(bindings.orbitLeft)} / {keyLabel(bindings.orbitRight)}。旋转时按 Esc 释放指针，靠近画布边缘可继续转动。</dd>
      <dt>平移与缩放</dt><dd>空格 + 左键或选择工具下左拖空白，滚轮缩放。{preset === 'classic' ? '中键平移，2D 也可右键拖动。' : '2D 中键平移，3D 按 Shift + 中键平移。'}</dd>
      <dt>3D 升降</dt><dd>{keyLabel(bindings.q)} 下降，{keyLabel(bindings.e)} 上升。按住 Shift 加速，分屏跟随最后操作的一侧。</dd>
    </dl>
    <h3 className="sw-shortcuts-heading">2D / 3D 快捷键设置</h3>
    <p className="sw-muted">选择已使用的按键会交换两个操作的快捷键。工具键已预留。</p>
    <dl className="sw-tool-shortcuts">
      {commandKeys.map(key => <div key={key}><dt>
        <select aria-label={commands[key]} value={bindings[key]} onChange={event => {
          const next = event.currentTarget.value
          const old = commandKeys.find(k => bindings[k] === next)
          update(rebind(bindings, key, next), old
            ? `已交换「${commands[key]}」与「${commands[old]}」的快捷键`
            : `已将「${commands[key]}」设为 ${keyLabel(next)}`)
        }}>{usableKeys.map(letter => {
          const other = commandKeys.find(k => k !== key && bindings[k] === letter)
          return <option key={letter} value={letter}>{keyLabel(letter)}{other && ' · ' + commands[other]}</option>
        })}</select>
      </dt><dd>{commands[key]}</dd></div>)}
    </dl>
    <button type="button" className="sw-button" onClick={() => update(defaults, '已恢复默认快捷键')}>恢复默认</button>
    <span className="sw-muted" role="status"> {message}</span>
    <dl className="sw-shortcuts">
      <dt>1 – 8 / 长按 Tab</dt><dd>{WORKSPACE_CATEGORIES.map(item => item.label).join('、')}</dd>
      <dt>{keyLabel(bindings.focus)} / 双击 · {keyLabel(bindings.fit)}</dt><dd>聚焦所选对象 · 查看全图</dd>
      <dt>{keyLabel(bindings.panels)}</dt><dd>收起或展开侧栏</dd>
      <dt>V / G / P / T</dt><dd>选择、地形、道路、地形雕塑</dd>
      <dt>O / B / L / M / N</dt><dd>物件、撒点、光源、遮罩、注记</dd>
    </dl>
    <h3 className="sw-shortcuts-heading">绘制与编辑</h3>
    <dl className="sw-shortcuts">
      <dt>{keyLabel(bindings.rotate)} / Shift + {keyLabel(bindings.rotate)}</dt><dd>正向 / 反向旋转印章 45°、所选物件或房型 90°</dd>
      <dt>Ctrl + S</dt><dd>下载完整工程备份（仅主持人）</dd>
      <dt>Enter / 双击</dt><dd>闭合多边形，完成折线或连续墙</dd>
      <dt>Backspace / Ctrl + Z</dt><dd>逐点绘制时先撤回最后一个点</dd>
      <dt>Ctrl + Y / Ctrl + Shift + Z</dt><dd>逐点绘制时恢复刚退回的点</dd>
      <dt>Esc</dt><dd>取消草稿或当前操作，无草稿时返回选择工具</dd>
      <dt>道路、桥梁</dt><dd>拖出直线，或逐点转弯。选中已有道路或桥梁后可从末端续画。</dd>
      <dt>草稿</dt><dd>切换工具后可继续逐点绘制。完成后才会保存、导出，离开地图会丢弃草稿。</dd>
      <dt>Alt</dt><dd>绘制时按住绕过普通吸附（门窗仍须附墙）；洞穴/房间画笔下按住 Alt 临时切擦除挖柱；选择工具下 Alt + 点击逐层穿透挑选重叠对象</dd>
      <dt>X</dt><dd>房间 / 地城 / 洞穴雕琢工具下快速切换「加画合并 / 擦除挖柱」</dd>
      <dt>I</dt><dd>2D 吸管取样，点击画布对象吸取材质、样式或分区并切到对应绘制工具</dd>
      <dt>Shift</dt><dd>绘制线段时锁定 45° 倍角（含 90° 正交），拖动物件旋转手柄时按 15° 对齐</dd>
      <dt>Shift + 点击</dt><dd>增减选中项，Ctrl 拖动框选</dd>
      <dt>Delete</dt><dd>删除选中的顶点或实体</dd>
      <dt>Ctrl + Z / Y</dt><dd>撤销 / 重做</dd>
      <dt>Ctrl + C / V / D</dt><dd>复制 / 在光标处粘贴 / 创建副本（支持房间、物件、光源与注记）</dd>
    </dl>
    <h3 className="sw-shortcuts-heading">视图与素材</h3>
    <dl className="sw-shortcuts">
      <dt>Shift + 1 / 2 / 3</dt><dd>切换平面、分屏、沙盘</dd>
      <dt>空格 + 拖动</dt><dd>平移 2D 画布</dd>
      <dt>Shift + 拖动</dt><dd>在 3D 沙盘中移动所选物件。使用雕塑时连续拖刷地形。</dd>
      <dt>Alt + 拖动</dt><dd>雕塑时临时转动 3D 视角，松开后继续使用当前笔刷。</dd>
      <dt>3D 点放</dt><dd>悬停预览落点，按 {keyLabel(bindings.rotate)} 旋转，再点地面、墙或桌面。画房间时依次点击两个对角。</dd>
      <dt>地形 → 描图底图</dt><dd>导入参考图，调整大小和位置</dd>
      <dt>物件 → 个人素材库</dt><dd>保存素材，在其他工程中放置</dd>
    </dl>
    <p className="sw-muted">Mac 使用 ⌘ 代替 Ctrl。按 ? 或 Esc 关闭。</p>
  </StudioDialog>
}
