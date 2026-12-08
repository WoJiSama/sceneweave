import { Check, Figure, LessonLink, type TutorialChapter } from './lesson'

export const aiTools: TutorialChapter = {
  id: 'ai', label: 'AI 与外部工具', title: '连接 AI、审阅草稿与使用本机工具',
  description: '按需要用对话咨询、授权场景草稿，或让外部助手通过本机工具制作。',
  start: <>从编辑器左侧点「AI」，打开「AI 助手」。未连接后端时，可直接点「室内酒馆」「森林营地」「林中建筑」或「探索遗迹」，打开对应的<LessonLink chapter="generation">本机生成</LessonLink>设置。</>,
  sections: [
    { id: 'connect', title: '连接自有后端并发起对话', body: <>
      <ol>
        <li>在输入框里写一句话描述需求，也可点「雨夜林边小酒馆」「溪流木桥巡林营地」「带暗室的旧石墓库」或「海岸礁湾补给哨站」填入示例，再改成自己的内容。</li>
        <li>在「连接 AI 后端」中填「后端地址」和服务器签发的「应用凭据」，点「连接」。模型供应商密钥由服务器配置。需要调整新任务的思考程度或查看工作流时，展开「模型思考程度与工作流」。</li>
        <li>展开「能力边界与隐私说明」核对发送范围，再点「发送给 AI」。普通对话可以提供建议和执行后端支持的只读查询。需要在工程中修改时，按下一节单独创建场景草稿。</li>
        <li>任务卡显示状态和工具记录。展开「历史任务」可「查询最近任务」，也可在「按任务 ID 查询」中只读查询。要停止服务器任务，点「取消任务」。上次请求结果未知时，先查任务状态再决定是否继续。</li>
      </ol>
      <Figure file="ai" width={269} height={219} alt="AI 连接表单中的后端地址和应用凭据示例">
        旧版表单示例。当前在「连接 AI 后端」中填写地址和凭据。
      </Figure>
    </> },
    { id: 'draft', title: '只授权这次草稿需要的范围', body: <>
      <ol>
        <li>在目标地图的主持人视图打开「AI」。确认「场景草稿」支持当前工程，在「新建草稿」填写「草稿要求」，例如把圆桌向东小幅移动并保留两扇门的通行。先在画布选中公开圆桌，再点「使用画布选中对象」。</li>
        <li>展开「精细风格与授权范围」，只勾选需要的操作，例如「移动 / 旋转」。若要摆新物件，明确选择素材和放置表面。</li>
        <li>核对本次发送的元数据、公开内容和预算，勾选授权，再点「创建场景草稿」。后端支持视觉复核时，可另行授权发送本次实际玩家画面。</li>
        <li>任务有可审阅结果时，点「重放校验并审阅」。看候选画面与「对象 ID 与完整差异」，核对门、通路和玩家可见性。勾选「已检查范围和差异，采用前创建保护快照」，再点「采用草稿」。</li>
        <li>工程已有新修订时，以当前场景重新建草稿。需要先保留合法候选，可下载完整草稿备份。若有效结果与目标不符，可「暂不采用此草稿」，回到手工调整。</li>
      </ol>
      <Check>采用后的改动能在工作台选中并继续编辑。切换玩家视图，确认玩家能看到的物件与预期一致。</Check>
    </> },
    { id: 'cli', title: '用地图 CLI 生成林中建筑候选', body: <>
      <p>以下命令在 Sceneweave 源码目录运行。先运行 <code>npm ci</code> 和 <code>npx playwright install chromium</code>。用工作流目录查看当前支持的入口、字段和输出。</p>
      <pre>{`node tools/harness/sceneweave.mjs workflows
node tools/harness/sceneweave.mjs workflows --id sceneweave-forest-building
node tools/harness/sceneweave.mjs workflows --id sceneweave-forest-building --step generate
node tools/harness/sceneweave.mjs workflows --id sceneweave-forest-building --schema
node tools/harness/sceneweave.mjs workflows --id sceneweave-forest-building --effects`}</pre>
      <ol>
        <li>按 <code>parameters</code> 步骤查看字段。先执行 <code>node tools/harness/sceneweave.mjs example</code>，保存输出的 JSON，再修改用途、房间等实际支持的参数。也可用 <code>capabilities</code> 查看支持范围。</li>
        <li>按 <code>generate</code> 步骤执行。把命令中的路径换成你的绝对路径，输出目录需尚不存在，且上一级目录已存在。</li>
      </ol>
      <pre>{`node tools/harness/sceneweave.mjs generate --input "/absolute/request.json" --output "/absolute/new-map" --allow forest-building --budget standard`}</pre>
      <ol start={3}>
        <li>按 <code>review</code> 核对 <code>result.json</code> 的状态、诊断和缺项，打开 <code>preview.png</code> 查看房间、路线和入口。</li>
        <li>按 <code>deliver</code> 检查 <code>status: complete</code>，再用首页「打开工程文件」导入输出的 <code>map.sceneweave</code>。重新打开后继续编辑，并按需要导出。</li>
      </ol>
    </> },
    { id: 'mcp', title: '用图片 MCP 继续外部拆解任务', body: <>
      <p>有图像查看能力和本机 MCP 工具的外部助手，可以按<LessonLink chapter="images">标定、拆件与补底</LessonLink>的同一流程接续。配置图片服务时使用实际原图、许可、署名和输出目录。</p>
      <pre>{`node tools/image-import/server.mjs --image "/absolute/map.jpg" --license-file "/absolute/license.txt" --attribution "实际作者与来源" --output "/absolute/existing-output"`}</pre>
      <ol>
        <li>用实际宿主的 <code>tools/list</code> 核对工具。读 <code>sceneweave_workflow</code> 的 <code>sceneweave-image-items</code> 工作流和 <code>image_import_workflow</code> 的当前状态，再查看输入字段和授权范围。</li>
        <li>每次修改带最新 <code>generation</code>。用真实裁片预览核边缘、透明度和补底，记录未解决的部位。若状态过期，重新读取后按最新结果继续。</li>
        <li>换环境时带上实际制作工作包和它的 <code>.workflow.json</code> 伴随文件。用宿主支持的接续入口核对进度后继续。要在页面编辑已经完成的地图，打开输出的完整工程。</li>
      </ol>
    </> },
  ],
}
