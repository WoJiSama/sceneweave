import { useRef, type KeyboardEvent } from 'react'
import { CircleHelp } from 'lucide-react'
import { tutorialHash, tutorialHref } from '../../tutorial/location'

export function closeWorkspaceDisclosure(disclosure: HTMLDetailsElement) {
  disclosure.open = false
  disclosure.querySelector('summary')?.focus()
}

export function onWorkspaceDisclosureEscape(event: KeyboardEvent<HTMLDetailsElement>) {
  if (event.defaultPrevented || event.key !== 'Escape' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !event.currentTarget.open) return
  event.preventDefault()
  event.stopPropagation()
  closeWorkspaceDisclosure(event.currentTarget)
}

export default function WorkspaceHelp({ disclosureGroup }: { disclosureGroup: string }) {
  const disclosure = useRef<HTMLDetailsElement>(null)
  return <details className="workspace-help" name={disclosureGroup} ref={disclosure} onKeyDown={onWorkspaceDisclosureEscape}>
    <summary><CircleHelp aria-hidden="true" size={15}/>操作帮助</summary>
    <section className="workspace-file-surface" aria-label="制作流程与快捷键" tabIndex={0}>
      <p>建房间、开门窗、摆放和移动物件等常用编辑可直接生效。按 <kbd>Ctrl / ⌘ + Z</kbd> 撤销刚才的编辑。涉及秘密或多项关联改动时，按画布提示核对影响。</p>
      <p><a href={tutorialHash} target="_blank" rel="noopener">阅读完整教程（新标签页）</a></p>
      <p><a href={tutorialHref('atmosphere', 'art-style')} target="_blank" rel="noopener">全图画风教程（新标签页）</a></p>
      <p>在「氛围 → 画风」可对比和调整材质笔触。画风改动生效后也可撤销。</p>
      <p><a href={tutorialHref('scene', 'oblique')} target="_blank" rel="noopener">斜俯视取景教程（新标签页）</a></p>
      <p><a href={tutorialHref('generation', 'reference')} target="_blank" rel="noopener">从参考图生成可编辑地形（新标签页）</a></p>
      <p><a href={tutorialHref('generation', 'assistant')} target="_blank" rel="noopener">打开通用助手生成的地图（新标签页）</a></p>
      <p>斜俯视窗口上方的「预览模式」默认使用普通模式，放大后会细化地面。大地图取景时可以切到性能模式以减少预览开销。两种模式都按当前镜位导出 PNG。玩家图使用通用文件名 <code>sceneweave-player-3D.png</code>，主持人文件名以 <code>-gm-3D.png</code> 结尾。</p>
      <p>斜俯视可以取消加载或出图，也可以勾选「地图底座」并一同导出。新建房间和门窗自带高度，素材库中的「立体版」物件自带形状和高度。导入的图片物件默认平贴，可在素材副本中选择立体形状、上传侧面图并旋转预览。</p>
      <h2>保存、备份与分享</h2>
      <dl>
        <div><dt>浏览器自动保存</dt><dd>地图自动保存在当前浏览器。换设备、浏览器、站点地址或清理浏览器数据前，从「文件 → 下载工程备份」下载 .sceneweave。素材库和模板库可在各自面板备份。</dd></div>
        <div><dt>可编辑 .sceneweave</dt><dd>备份包含地图素材和主持人内容，请妥善保管。准备文件时可点「取消备份」。用「文件 → 打开工程文件」恢复编辑。若提示需要更新织境，在新版重新打开原文件。</dd></div>
        <div><dt>图片拆件草稿</dt><dd>从「文件 → 更多文件操作 → 从图片拆件新建」进入。可在「本机制作草稿」整理、打开或下载自动保存的草稿。</dd></div>
        <div><dt>空白地图的常用素材</dt><dd>地面和房间木地板随新图保存。顶栏「自选下载」可提前下载地图素材图片。摆到地图上的素材和许可随工程备份。</dd></div>
        <div><dt>玩家与主持人地图</dt><dd>在「导出」选好格式和长边像素，点「导出玩家地图」即可下载。主持人视图可导出含秘密的地图。多层地图可用「导出全部楼层（ZIP）」下载各层玩家图。</dd></div>
        <div><dt>VTT 导出</dt><dd>可将当前楼层或全部楼层打包为独立场景。包内含公开范围的原生墙、门和灯，以及烘焙了遮罩的底图。</dd></div>
      </dl>
      <p>发起下载后，请在浏览器下载列表确认文件。保存失败时，先下载当前工程，再视情况管理本地存储、重试保存或另存副本。</p>
      <h3>工作区怎么用</h3>
      <ol>
        <li>从首页「新建地图」或「文件 → 新建空白地图」开始。用「房间」工具在画布取两个对角，再完成绘制。按 <kbd>Ctrl / ⌘ + Z</kbd> 可撤销刚画的房间。</li>
        <li>画布左上角的「地图」可新建、复制或切换平面图，点图边的加号可扩格。选中船标、门或梯口后，可在「连接与路线总览」指定目标地图和落点。所有地图和基准随同一份工程备份保存。 <a href={tutorialHref('scene', 'vector-maps')} target="_blank" rel="noopener">矢量地图教程</a></li>
        <li>选中房间，点「沿墙扩建」并从外墙向外拖，或分别点外墙和外沿。「填写尺寸」可精确指定进深。用「放置门窗」在墙上开门，也可以在房间里摆放单件、组合或按用途布置家具。</li>
        <li>在房间详情展开「房间关联对象」，可选中墙上的门窗、室内物件、由房间支撑的道路或挂在它们上的注记。给已有建筑组开窗、挂线索时，组成员会一起更新。</li>
        <li>物件完整移进房间后自动归入。拖过门槛时可查看原房间和目标房间，放下后可一次撤销。停在门槛上时，可在物件属性的「归属房间」手动选择。</li>
        <li>点「地形 → 绘制地形 → 道路」后，在地形面板选择实际支撑面。窄屏会直接滚到道路参数。在完整自然组的地面上新增道路、散布植被或新建独立房屋后，可随地形一起移动。打开「自然组 · 创建与整体调整」，可预览相连自然组联动。只平移一侧时，普通道路、直坡道和单段直台阶可在原支撑上重接，预览会核对整段净宽。</li>
        <li>在「生成」里选内容类型并设定占地。预览时在画布查看轮廓、空间与细节逐步成形，也可点「跳到完整预览」。点选对象核对后，选择「加入当前画布」或「放弃生成」。</li>
        <li>默认配方的「自然地形 → 河谷」生成岩盘之间的跌水及接岸的木桥。潭面与出水段可分别选中编辑。首个构图可从东岸小路沿两段石阶登上岩台。可框出河道、画出河道走向或圈出林地。「森林」也可圈出林地。采用后可用「地形 → 起伏笔刷」调整岩面，或在「地形 → 修改地形」拖动河岸曲线的中间点并预览同步附近的自动布景。 <a href={tutorialHref('generation', 'natural')} target="_blank" rel="noopener">自然地形教程</a></li>
        <li>「自然地形」的指定路线可走地面或已有浅滩。需要另设桥位时，先采用地形，再用「地形 → 绘制地形 → 桥梁」。</li>
        <li>在「生成 → 参考图地形」上传图片并取背景色，核对叠图里的可疑取样、湾口与浅水。标记主要高低和通路后，可点「只检查几何」定位失败路线并调整。预览会复用已检查的草稿，通行通过后可打开为独立工程。</li>
        <li>生成「森林与营地」时可调整树木、灌木和草簇的覆盖目标。候选会在活动空地和路线之外布置植被，草甸、苔地与路肩可在俯视和斜俯视审阅。</li>
        <li>在「室内布局 → 详细设置 → 指定外门、内门与家具组」选择出入口方向、走廊连接、桌椅组数和服务台邻房。保存后选中任何门，在属性中改门扇表现。<a href={tutorialHref('generation', 'interior')} target="_blank" rel="noopener">室内布局教程</a></li>
        <li>生成「火山」时分别选入口和塌口方向。候选会检查火口、熔岩带和进出路线是否放得下，选坡道时会核对实际高差和水平距离。需要规则山体时选「简化台地」。</li>
        <li>在「生成设置」选择底图配方，可改变下次生成的地形与布景。要调整现有地图的画法，用「氛围 → 画风」。</li>
        <li>采用海岸或岩岛后，在「场景」搜索礁石、崖壁或台阶。点选后可在画布拖动轮廓或路线节点、在详情调整坡面岩纹、崖面和踏面。石头可移动、旋转，并在「外观变体」中更换石形。</li>
        <li>有起伏的地形可在属性的「坡面岩纹」选择「断续露岩」。坡地自动道路可在「踏步材质与覆盖」预览接合路肩与梯段。采用后可在两种视图查看实际坡面、平台和石阶。</li>
        <li>在「地形 → 修改地形」预览局部联动时，可按 Escape 或点「取消局部地形预览」。</li>
        <li>「地形 → 起伏笔刷」可跨相邻地块塑形，也可调整切口周围的岩体顶部。遇到标红的固定道路或台阶时，点「保留承托地形」并核对画布提示。整笔可一次撤销。</li>
        <li>在「素材与布景 → 布景与模板」保存完整房间时，可以连同桌面及桌上附着的物件复用。到另一个工程预览并放置后，设为随动的物件会跟随原来承托它的桌面。</li>
        <li>顶栏可以撤销、重做和查看保存状态。</li>
      </ol>
      <h3>工程快捷键</h3>
      <dl>
        <div><dt><kbd>Ctrl / ⌘ + Z</kbd></dt><dd>撤销上一步编辑</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + Shift + Z</kbd><br/>或 <kbd>Ctrl / ⌘ + Y</kbd></dt><dd>重做</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + S</kbd></dt><dd>保存到此浏览器</dd></div>
      </dl>
      <p>输入框保留文本快捷键。有未完成草稿、候选或弹窗时，请先按页面提示完成或取消。</p>
      <h3>先点击画布，再使用</h3>
      <p>窄屏点击侧边图标选模块，点顶栏的「当前详情」打开右侧内容，抽屉右上角可关闭。画布工具栏的「选项」可调整框选、组合成员与子格吸附。</p>
      <dl>
        <div><dt><kbd>空格 + 拖动</kbd></dt><dd>平移视图</dd></div>
        <div><dt><kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd></dt><dd>放大 / 缩小 / 适应全图</dd></div>
        <div><dt><kbd>方向键</kbd></dt><dd>平移视图；按住 Shift 加快</dd></div>
        <div><dt><kbd>Shift + 点击 / 框选</kbd></dt><dd>增加选择</dd></div>
        <div><dt><kbd>Option / Alt + 点击 / 框选</kbd></dt><dd>减去选择</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + A</kbd></dt><dd>选择可编辑对象，跳过隐藏和锁定项；需先退出绘图、放置或笔刷</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + C</kbd> / <kbd>Ctrl / ⌘ + V</kbd></dt><dd>复制、粘贴当前工程内的独立物件。每次在原件旁偏移 0.3 米，可一次撤销。复制源改变后需重新复制，切换或重开工程会清空</dd></div>
        <div><dt><kbd>Enter</kbd></dt><dd>完成房间、地形、区域、道路或连接的绘制。矩形需两角，多边形至少三点，道路和连接至少两点。如需核对关联影响，按画布提示继续</dd></div>
        <div><dt><kbd>Delete</kbd> / <kbd>Backspace</kbd></dt><dd>删除选中的物件或整个组合。涉及多项关联改动时，按画布提示核对影响。可一次撤销</dd></div>
        <div><dt><kbd>Esc</kbd></dt><dd>取消当前绘图、放置或拖动；侧栏表单草稿可用对应的「取消草稿」按钮清除</dd></div>
      </dl>
      <p>自动选路时，拖动转弯可固定途经点。聚焦手柄后可用方向键微调、用空格选中。选中内部固定点可「固定歇脚平台」并调长度和高程。「恢复平台自动」保留途经点，「恢复此点自动」一起解除该点与平台。</p>
      <p>物件内容只留在本次工程会话，系统剪贴板仅保存引用标记；不能粘贴到其他工程或应用。输入框仍使用普通文本复制粘贴。</p>
      <h3>列表与数值输入</h3>
      <p>最左导航用 ↑↓、Home、End 移动焦点，Enter 或空格打开模块；画布工具条用 ←→、Home、End 移动焦点。对象列表用 ↑↓、Home、End、Page Up / Page Down 浏览，Enter 或空格选择；配合 Shift 增选、Option / Alt 减选。</p>
      <p>在菜单或帮助内按 Esc 可关闭当前面板并回到入口。回到画布后，按 Esc 可取消当前画布操作。</p>
      <p>属性数值输入中，Enter 确认当前字段，Esc 恢复原值。绘图取点完成后，将焦点移回画布按 Enter。</p>
      <button className="secondary" type="button" onClick={() => { if (disclosure.current) closeWorkspaceDisclosure(disclosure.current) }}>关闭操作帮助</button>
    </section>
  </details>
}
