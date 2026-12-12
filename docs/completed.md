# 已完成功能

这里集中记录现行版本的已实现能力与界面入口。具体未解决问题与待验证项见 [剩余事项](roadmap.md)。

## 统一 2D+3D 工坊（可拆包微内核 + 混合地形 + WorldKit 生态）

| 能力 | 可以做什么 / 从哪里用 |
|---|---|
| Token 棋子绘制 | 首页打开岩甲兽，可换裂钳穴兽、盲脊沙虫或从虫形胚子起步。钳、掘足、头甲、三瓣口器、软环节、感须与尾钩可跨怪物拼装，落位前可预览位置并沿三轴旋转。步足可成对安装并一步撤销，左右钳可独立调整。增减体节会带上背甲与步足，拖头可弯曲骨架。支持分区上色、多姿势、跨角色收藏、本地保存、原生工程包备份和当前视角的 1024 像素透明 PNG 导出。人形样板另有捏脸、换装和腕踝摆姿。「新建棋子」提供可摆姿挂法杖的方块人与可拼装的方块裂钳穴兽，方块人可导入 64×64 Minecraft 玩家皮肤，支持经典臂、纤细臂及透明外层衣帽，贴图随工程保存。[棋子工坊](../src/v2/studio/miniatures/TokenWorkshop.tsx) · [四只地穴怪物的可编辑工程与棋盘 PNG](../public/assets/miniatures/cavern-pack.zip) · [五枚方块人物棋子与工程](../public/assets/miniatures/mc-adventurers.zip) |
| 自定义棋子底座 | 工坊「底座」支持青石砖、旧栈木、铜环法阵与荒原砂砾预设，可调圆形、方形或六边形轮廓、占格、厚度、台面和侧边颜色、包边及花纹平铺与朝向。可导入 PNG／JPG／WebP 花纹、在台面拼接装饰并收藏底座样式供其他棋子使用。台面、包边和装饰可共用自然磨旧、干燥积尘或潮湿苔痕，强度可调。「无底座」隐藏底盘及装饰，花纹图片和质感设置随原生工程包保存。[底座面板](../src/v2/studio/miniatures/TokenBasePanel.tsx) |
| 首页与示范场景 | [index.html](../index.html) / [StudioHome.tsx](../src/v2/studio/StudioHome.tsx) 提供 4 套原生 `.sceneweave2.zip` / 代码样板与新引擎实机 3D 封面（余烬酒馆与旅舍、溪岸巡林补给站、旧墓库、冷媒转运枢纽），支持新建空白野外/室内/赛博工程、参数生成地图、导入 `.sceneweave2.zip` / JSON、粘贴蓝图以及基于 IndexedDB 的本地工程库。 |
| 可拆包逻辑微内核与扩展宿主 | 全仓推行 `@sceneweave/*` 逻辑包单入口架构（`check:architecture` 强制拦截跨模块深层导入与插件互引）；[src/v2/core](../src/v2/core/index.ts) 实现零 DOM 的 `WorldDocumentV2`（含 glTF 风格 `extensions` 命名空间、未知扩展无损透传、玩家默认 fail-closed 过滤与原子撤销）、整数毫米共墙拓扑、用户图层、物件遮挡线与 `ExtensionRegistry`；[extension-host.tsx](../src/v2/studio/extension-host.tsx) 提供动态「扩展」页签与各模块热启停开关。 |
| 混合分层统一地形内核 | [src/v2/terrain](../src/v2/terrain/index.ts)（`@sceneweave/terrain`，与 `core` 共同通过纯 Node 无 DOM 校验）提供紧凑量化 RLE 高度场（36×36 m 起伏约 2.5 KB）、抬升/凹陷/平滑/整平 4 把雕塑笔刷、灰度高度图 PNG 安全导入、房间地基自动整平与外墙防悬空石基裙边、野外物件自动贴地，以及 1:1 兼容 `WorldKit-Core` 的 `TerrainProvider` 与 3D AABB `compileColliders`。 |
| 2D 战术画布与触控编辑 | [src/v2/render/canvas2d](../src/v2/render/canvas2d/index.ts) 支持等高线（500 mm / 2000 mm）与坡度阴影、4 笔刷单步撤销雕塑、单选/Shift/框选多选与群组拖拽、右键菜单、快捷键浮层（`?`）、楼层描图底图、自动共墙画房、地形羽化与浅水晕环、楼梯/坡道、物件遮挡线手绘、双指捏合缩放平移触控与原画/手绘/茶绘/线稿四画风高清导出。 |
| Three.js 3D 沙盘与舞台模式 | [src/v2/render/three](../src/v2/render/three/index.ts) 按需懒加载：顶栏支持 `2D 平面 / 联动分屏 / 3D 沙盘`、`带顶 / 剖切 / 分层` 屋顶与多楼层 `叠层透视`；「地形」面板支持一键切换 `沙盘底座 / 无限远景山丘`（48 m 无缝远景延展，海岛/沙岸自动铺设海面）；内置 16 件原创 MIT `.glb` 主角模型、实体 3D 阶梯坡道、单指旋转/双指缩放平移、`高画质 / 流畅模式` 热切与完整 GPU 回收。 |
| 3D 静态物件合批 | [Three.js 沙盘](../src/v2/render/three/static-prop-batches.ts) 按空间分组实例化共享几何和材质的兼容静态网格，并合并材质相容的程序化网格，保留各物件的顶点形状、颜色、单件编辑和导出。 |
| 五大独立可拆扩展插件 | 全部通过 `@sceneweave/ext-*` 接入且 0 字节静载 Three.js：[ext-worldkit-gameplay](../src/v2/extensions/worldkit-gameplay/index.ts)（传送门/触发器/3D 碰撞盒线框/重力与反重力物理）、[ext-atmosphere-plus](../src/v2/extensions/atmosphere-plus/index.ts)（四季/极光银河血月全景天空/960 粒子天气含血雨逆雪/物件动态与 GLB 动画）、[ext-surface-materials](../src/v2/extensions/surface-materials/index.ts)（道路草坡预设与 5 槽位 PBR 贴图热替换）、[ext-walkthrough](../src/v2/extensions/walkthrough/index.ts)（3D 视口内 1P/3P 碰撞漫游爬楼梯 + 魔兽 3D 战争迷雾与墙体视线遮挡预演）与 [ext-director](../src/v2/extensions/director/index.ts)（3D 样条航线/6 种机位/字幕黑边回放，1:1 导出 `WorldKit-Director v1.0.0` 剧本）。 |
| WorldKit 生态发布桥接 | [src/v2/bridges/worldkit](../src/v2/bridges/worldkit/index.ts)（`@sceneweave/worldkit-bridge`，导出弹窗按需懒加载）按当前受众导出 **`.worldkit-pack.zip`**，包含回声岛 Zone 的 `echois-pack.html` / `zone-pack.js`、内置 RLE `TerrainProvider` 与 3D 碰撞盒、`starter-room.html` / `echois.json` / 中文指南，可附带静态 `.glb` 和 `director-script.json`。主题包 HTML 超过 35 KiB 建议体积时提示，仍可单独导出轻量 `.echois.json`。 |
| 跨工程素材库、模板库与图层 | [asset-library.ts](../src/v2/storage/asset-library.ts) 支持跨工程复用外部 `.glb`（自动烘焙 2D 俯视图）与静态 PNG/WebP 及 `.sceneweave-assets.zip` 备份；[template-library.ts](../src/v2/storage/template-library.ts) 支持物件群与整房（含墙门窗）90° 跨工程盖章与 `.sceneweave-templates.zip`；「图层」面板提供独立分组/显隐/锁层，「物件」面板支持自定义 VTT 视线遮挡线。 |
| 5 套零侵入主题包与生成器 | 内置奇幻中世纪、工业赛博朋克、克苏鲁调查、现代都市、远洋海岛 5 套按需懒加载主题包，全部接入 [src/v2/generators](../src/v2/generators/index.ts) 室内/地城/野外三类程序化生成器。 |
| 零后端 BYOK AI 与本机 MCP | [src/v2/ai](../src/v2/ai/index.ts) 支持 OpenAI / Gemini / DeepSeek / Ollama 纯前端直连增量改图与参考图识图（单步撤销）；[mcp-server.mjs](../tools/mcp-server.mjs) 提供工作区路径隔离的本机 stdio MCP Server。 |
| 零泄漏玩家视图与全端交付 | 顶栏一键切换 `主持人 GM / 玩家`，先经 `filterWorldForAudience` 过滤秘密房间、未揭示暗门、主持人注记、GM 底图、私有扩展与遮罩下遮挡线，再驱动渲染与 2D/3D/UVTT（Foundry ARGB + `objects_line_of_sight`）/GLB/Scene3D/WorldKit 导出；`< 900px` 手机与平板自动切换底部圆角抽屉。 |
