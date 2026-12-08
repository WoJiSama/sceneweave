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
      <p>建房及扩建、开普通门窗、添加注记、绘制地形、改外观或移动物件，通过校验即生效。出现「Ctrl+Z 可撤销」时，可按 <kbd>Ctrl / ⌘ + Z</kbd> 整笔撤回。</p>
      <p>秘密房间、秘密开口、固定遮罩、AI 草稿、程序生成、历史恢复、素材批量导入及质量审核或发布，需要先审阅。涉及连带删除多项内容或一次删除超过 10 项时，到「候选审阅」核对范围再应用。</p>
      <p><a href={tutorialHash} target="_blank" rel="noopener">阅读完整教程（新标签页）</a></p>
      <p><a href={tutorialHref('atmosphere', 'art-style')} target="_blank" rel="noopener">全图画风教程（新标签页）</a></p>
      <p>新地图默认启用「明快桌游手绘质感」。在「氛围 → 画风」可点击切换，或用「两侧画风对比」，点「采用画风」保存调整。在「氛围 → 环境」点「中性」「白昼」「阴天」「黄昏」或「月夜」直接应用预设。在「氛围 → 材质」选表面，用「应用材质」提交。</p>
      <p><a href={tutorialHref('scene', 'oblique')} target="_blank" rel="noopener">斜俯视取景教程（新标签页）</a></p>
      <p><a href={tutorialHref('generation', 'reference')} target="_blank" rel="noopener">从参考图生成可编辑地形（新标签页）</a></p>
      <p><a href={tutorialHref('generation', 'assistant')} target="_blank" rel="noopener">打开通用助手生成的地图（新标签页）</a></p>
      <p>斜俯视窗口上方的「预览模式」默认使用普通模式，放大后会细化地面。大地图取景时可以切到性能模式以减少预览开销。两种模式都按当前镜位导出 PNG。玩家图使用通用文件名 <code>sceneweave-player-3D.png</code>，主持人文件名以 <code>-gm-3D.png</code> 结尾。</p>
      <p>斜俯视可以取消加载或出图，也可以勾选「地图底座」并一同导出。新建房间和门窗自带高度，素材库中的「立体版」物件自带形状和高度。导入的图片物件默认平贴，可在素材副本中选择立体形状、上传侧面图并旋转预览。</p>
      <h2>保存、备份与分享</h2>
      <dl>
        <div><dt>本地自动保存</dt><dd>地图自动保存在当前浏览器。等顶栏显示「已保存」。若显示「未打开地图」，可回首页的「最近地图」打开已保存的地图。换设备、浏览器、站点地址或清理浏览器数据前，下载工程、素材库和模板库各自的备份。</dd></div>
        <div><dt>可编辑 .sceneweave</dt><dd>用「文件 → 下载工程备份 (.sceneweave)」或「导出 → 下载可编辑工程 (.sceneweave)」。备份包含地图素材和主持人内容，请妥善保管。准备文件时可点「取消备份」。用「文件 → 打开工程文件 (.sceneweave)」恢复编辑。</dd></div>
        <div><dt>图片拆件草稿</dt><dd>从首页「从图片拆件」或「文件 → 更多文件操作 → 从图片拆件新建」进入。可在「本机制作草稿」整理、打开或下载自动保存的草稿。</dd></div>
        <div><dt>空白地图的常用素材</dt><dd>地面和房间木地板随新图保存。顶栏「自选下载」可提前下载地图素材图片。摆到地图上的素材和许可随工程备份。</dd></div>
        <div><dt>玩家与主持人地图</dt><dd>在「导出」选好图片格式和长边像素，点「导出玩家地图」。主持人视图可用「导出主持人地图（含秘密）」和「调整导出范围」。多层地图可用「导出全部楼层（ZIP）」下载各层玩家图。</dd></div>
        <div><dt>VTT 导出</dt><dd>可将当前楼层或全部楼层打包为独立场景。包内含公开范围的原生墙、门和灯，以及烘焙了遮罩的底图。</dd></div>
      </dl>
      <p>在浏览器下载列表确认文件。保存失败时可从恢复区下载当前工程，再管理本地存储、重试保存或另存副本。要回到已保存版本，可先备份当前进度，再点「文件 → 更多文件操作 → 重新载入已保存版本」。</p>
      <h3>工作区怎么用</h3>
      <ol>
        <li>从首页「新建地图」或「文件 → 新建空白地图」开始。需要自定宽高和单位时展开「画布尺寸」，再点「创建空白地图」。用「房间」工具取两个对角，点「完成房间」。想从现成地图修改，可用「从样板开始」。</li>
        <li>画布上方「视图选项 → 地图」可新建、复制或切换平面图。点图边的加号可扩格。选中船标、门或梯口后，可在「连接与路线总览」指定目标地图和落点。 <a href={tutorialHref('scene', 'vector-maps')} target="_blank" rel="noopener">矢量地图教程</a></li>
        <li>选中房间，点「沿墙扩建」并从外墙向外拖，或分别点外墙和外沿。「填写尺寸」可精确指定进深，再点「扩建房间」。用「放置门窗」在墙上点选位置。需要固定玩家遮罩时，打开「建筑 → 秘密遮罩」，在候选中检查玩家图和公开内容受到的遮挡。</li>
        <li>在房间详情展开「房间关联对象」，可选中墙上的门窗、室内物件、由房间支撑的道路或挂在它们上的注记。给已有建筑组开窗、挂线索时，组成员会一起更新。</li>
        <li>物件完整移进房间后自动归入。拖过门槛时可查看原房间和目标房间，放下后可一次撤销。停在门槛上时，可在物件属性的「归属房间」手动选择。</li>
        <li>点「地形 → 绘制地形 → 道路」，选择「道路支撑表面」，在画布取点后点「完成绘制」。在「进阶高程与自然组」中点「自然组 · 创建与整体调整」，可调整一组相连地形和附着对象。只平移一侧时，普通道路、直坡道和单段直台阶可在原支撑上重接。</li>
        <li>在「生成」选题材卡片。火山、组合地貌、区域地图和参考图地形在「更多专题生成（火山 / 区域 / 参考图）」中。向当前楼层加入内容时，先选「场景规模」，也可「在画布框选」或展开「精确坐标与尺寸」。预览时可点「跳到完整预览」，核对后选择「加入当前画布」或「放弃生成」。 <a href={tutorialHref('generation', 'review')} target="_blank" rel="noopener">生成地图教程</a></li>
        <li>点「河谷、海岸与岩岛」，在「自然地形」选「河谷」。默认配方可生成跌水、接岸木桥和上岩台的两段石阶。在「高级与精细参数」可框河道、画走向或圈林地。采用后可用「起伏笔刷」调整岩面，也可从「地形 → 修改地形」预览岸线与附近布景的联动。 <a href={tutorialHref('generation', 'natural')} target="_blank" rel="noopener">自然地形教程</a></li>
        <li>「自然地形」的指定路线可走地面或已有浅滩。需要另设桥位时，先采用地形，再用「地形 → 绘制地形 → 桥梁」。</li>
        <li>在「更多专题生成（火山 / 区域 / 参考图）」选「参考图地形」。上传图片并取背景色，核对叠图中的湾口与浅水。标记高低和通路后可用「只检查几何」定位失败路线，修正后点「生成地图预览」。通过检查后可「打开为新工程」。</li>
        <li>点「森林与巡林营地」，展开「高级与精细参数」可调整树木、灌木和草簇的覆盖目标。在候选中检查活动空地和路线，并切换俯视与斜俯视查看植被。</li>
        <li>点「酒馆与室内建筑」，展开「高级与精细参数 → 指定外门、内门与家具组」，可设置出入口方向、走廊连接、桌椅组数和服务台邻房。生成后选中门，可改「门扇表现」。 <a href={tutorialHref('generation', 'interior')} target="_blank" rel="noopener">室内布局教程</a></li>
        <li>生成「火山」时分别选入口和塌口方向。候选会检查火口、熔岩带和进出路线是否放得下，选坡道时会核对实际高差和水平距离。需要规则山体时选「简化台地」。</li>
        <li>在「生成设置 · 配方与执行位置」选择底图配方，可改变下次生成的地形与布景。</li>
        <li>采用海岸或岩岛后，在「场景」搜索礁石、崖壁或台阶。点选后可在画布拖动轮廓或路线节点、在详情调整坡面岩纹、崖面和踏面。石头可移动、旋转，并在「外观变体」中更换石形。</li>
        <li>有起伏的地形可在属性的「坡面岩纹」选择「断续露岩」。坡地自动道路可在「踏步材质与覆盖」预览接合路肩与梯段。采用后可在两种视图查看实际坡面、平台和石阶。</li>
        <li>在「地形 → 修改地形」预览局部联动时，可按 Escape 或点「取消局部地形预览」。</li>
        <li>打开「地形」，在画布点「起伏笔刷」可跨相邻地块塑形。遇到标红的固定道路或台阶时，点「保留承托地形」，再点「预览这笔起伏」。整笔可一次撤销。</li>
        <li>在「素材与布景 → 浏览素材」可选「常用与本工程」或「手绘桌游包」。后者含 48 件 MIT 授权的原创素材。要找「主题素材包 · 场景与画风」，点「素材专题」。</li>
        <li>在「素材与布景 → 布景与模板」保存完整房间时，可以连同桌面及桌上附着的物件复用。到另一个工程预览并放置后，设为随动的物件会跟随原来承托它的桌面。</li>
        <li>打开「AI」可写一句话或点「快捷灵感」中的示例。未连接后端时，可点任一本机生成入口。想发起对话，可在「连接 AI 后端」填地址和凭据，再点「发送给 AI」。更多选项在「模型思考程度与工作流」「历史任务」和「能力边界与隐私说明」。 <a href={tutorialHref('ai', 'connect')} target="_blank" rel="noopener">AI 助手教程</a></li>
      </ol>
      <h3>工程快捷键</h3>
      <dl>
        <div><dt><kbd>Ctrl / ⌘ + Z</kbd></dt><dd>撤销上一步编辑</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + Shift + Z</kbd><br/>或 <kbd>Ctrl / ⌘ + Y</kbd></dt><dd>重做</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + S</kbd></dt><dd>保存到此浏览器</dd></div>
      </dl>
      <p>输入框保留文本快捷键。有未完成草稿、候选或弹窗时，请先按页面提示完成或取消。</p>
      <h3>先点击画布，再使用</h3>
      <p>窄屏点击侧边图标选模块，点顶栏的「当前详情」打开右侧抽屉。画布上的「选择与吸附」包含「全选」「框选模式」「相交」「成员」和「子格细分」。上方的「视图选项」可开启「原色对比」「地面查看」或「临时视野」。</p>
      <dl>
        <div><dt><kbd>空格 + 拖动</kbd></dt><dd>平移视图</dd></div>
        <div><dt><kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd></dt><dd>放大 / 缩小 / 适应全图</dd></div>
        <div><dt><kbd>方向键</kbd></dt><dd>平移视图；按住 Shift 加快</dd></div>
        <div><dt><kbd>Shift + 点击 / 框选</kbd></dt><dd>增加选择</dd></div>
        <div><dt><kbd>Option / Alt + 点击 / 框选</kbd></dt><dd>减去选择</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + A</kbd></dt><dd>选择可编辑对象，跳过隐藏和锁定项；需先退出绘图、放置或笔刷</dd></div>
        <div><dt><kbd>Ctrl / ⌘ + C</kbd> / <kbd>Ctrl / ⌘ + V</kbd></dt><dd>复制、粘贴当前工程内的独立物件。每次在原件旁偏移 0.3 米，可一次撤销。复制源改变后需重新复制，切换或重开工程会清空</dd></div>
        <div><dt><kbd>Enter</kbd></dt><dd>完成房间、地形、区域、道路或连接的绘制。矩形需两角，多边形至少三点，道路和连接至少两点。如需核对关联影响，按画布提示继续</dd></div>
        <div><dt><kbd>Delete</kbd> / <kbd>Backspace</kbd></dt><dd>删除所选对象。10 项以内的普通独立物件直接删除。出现候选时，先核对关联影响再应用</dd></div>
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
