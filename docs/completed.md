# 已完成功能

这里集中记录现行版本的已实现能力与界面入口。具体未解决问题与待验证项见 [剩余事项](roadmap.md)。

## 统一 2D+3D 工坊（Clean v1 + 二期全量）

| 能力 | 可以做什么 / 从哪里用 |
|---|---|
| 首页与示范场景 | [index.html](../index.html) / [StudioHome.tsx](../src/v2/studio/StudioHome.tsx) 提供 4 套原生 `.sceneweave2.zip` / 代码样板与新引擎实机 3D 封面（余烬酒馆与旅舍、溪岸巡林补给站、旧墓库、冷媒转运枢纽），支持新建空白野外/室内/赛博工程、参数生成地图、导入 `.sceneweave2.zip` / JSON、粘贴蓝图以及基于 IndexedDB 的本地工程库。 |
| L1 纯逻辑微内核 | [src/v2/core](../src/v2/core) 实现零 DOM、零渲染器依赖的 `WorldDocumentV2` 模型、整数毫米共墙自动合并/拆分（保留门窗附着）、非阻塞净宽提示、楼层描图底图参考层（默认仅 GM 可见）、用户自定义图层（分组/显隐/编辑锁定，不替代保密过滤）、物件自定义 VTT 视线遮挡线、`PathV2` 实体楼梯与坡道、`WorldStore` 单步与批量原子命令（受锁层保护）及完整撤销重做栈，以及静态位图容器校验与 SHA-256。 |
| 2D 战术画布与触控编辑 | [src/v2/render/canvas2d](../src/v2/render/canvas2d) 支持单选、Shift 点选与拖拽框选多选、群组拖拽、右键上下文菜单、复制/粘贴/克隆/旋转/删除快捷键、顶栏 `?` 快捷键浮层、楼层描图底图、自动共墙画房、门窗、地形羽化与双层浅水晕环、楼梯/坡道绘制、物件遮挡线交互手绘、双指捏合缩放/平移触控、原画/手绘/茶绘/线稿四画风与精确外框高清导出。 |
| Three.js 3D 沙盘与性能档位 | [src/v2/render/three](../src/v2/render/three) 按需懒加载：顶栏支持 `2D 平面 / 联动分屏 / 3D 沙盘`、`带顶 / 剖切 / 分层` 屋顶切换与多楼层 `叠层透视`；内置 16 件原创 MIT `.glb` 主角模型按需懒加载与缓存；支持高差地形柔坡裙边、浅水岸边渐隐、实体 3D 阶梯/坡道与扶手、单指旋转/双指缩放平移触控、`高画质 / 流畅模式` 热切（有上限动态点光源池与装饰阴影裁剪）、`2D 血脉融合` 与 `纯 3D PBR` 材质切换及 GPU 生命周期完整回收。 |
| 跨工程素材库与房间模板库 | [asset-library.ts](../src/v2/storage/asset-library.ts) 支持跨工程复用外部 `.glb`（自动归一化并离屏烘焙 2D 俯视图）与静态 PNG/WebP 物件及 `.sceneweave-assets.zip` 备份；[template-library.ts](../src/v2/storage/template-library.ts) 支持将选中物件群或整个房间（含墙门窗与室内物件）存为模板，跨工程 0°/90°/180°/270° 旋转盖章（自动并入共墙且支持单步撤销），并支持 `.sceneweave-templates.zip` 安全导入导出。 |
| 独立用户图层与 VTT 遮挡线 | 工作台「图层」面板支持新建/重命名/排序/显隐/锁定用户图层（锁层禁改、GM 隐藏不改变玩家可见实体）；「物件」面板支持一键生成或手绘自定义 `sightlineSegmentsMm`，并随玩家过滤直出 UVTT `objects_line_of_sight`。 |
| 跨主题程序化生成器 | [src/v2/generators](../src/v2/generators) 与 [StudioGeneratorModal.tsx](../src/v2/studio/StudioGeneratorModal.tsx) 提供 3 类零侵入纯逻辑生成器（室内建筑、探索地城含自动暗室与遮罩、野外林溪/海岛营地），全部支持 5 套 `ThemePack` 自动换皮与同种子确定性重放，直出可编辑 2D+3D 实体且支持一键撤销。 |
| 零后端 BYOK AI 与本机 MCP | [src/v2/ai](../src/v2/ai) 提供纯同构 AI 协议层（全图蓝图 + 局部增量改图 + 参考图视觉输入 + 温和毫米整数与洞口归一化 + 干跑校验单步原子提交）；工坊 [StudioAiModal.tsx](../src/v2/studio/StudioAiModal.tsx) 支持 OpenAI / Gemini / DeepSeek / 本地 Ollama 纯前端直连；[mcp-server.mjs](../tools/mcp-server.mjs) 提供工作区路径隔离的本机 stdio MCP Server。 |
| 5 套零侵入主题包生态 | 内置 [fantasy-medieval](../src/v2/packs/fantasy-medieval)（奇幻中世纪）、[cyberpunk-industrial](../src/v2/packs/cyberpunk-industrial)（工业赛博朋克）、[cthulhu-investigation](../src/v2/packs/cthulhu-investigation)（克苏鲁调查）、[modern-urban](../src/v2/packs/modern-urban)（现代都市）与 [ocean-archipelago](../src/v2/packs/ocean-archipelago)（远洋海岛），3D 中按当前选中题材独立懒加载，零侵入核心引擎。 |
| 零泄漏玩家视图与全端适配 | 顶栏一键切换 `主持人 GM / 玩家`：经 `filterWorldForAudience` 彻底剔除秘密房间、未揭示暗门、主持人注记、GM 底图、用户图层元数据与遮罩下私有遮挡线；桌面端单行无溢出，`< 900px` 手机与平板自动切换底部抽屉面板且默认收起。 |
| 多格式交付与归档 | 导出面板（[StudioModals.tsx](../src/v2/studio/StudioModals.tsx)）支持按受众导出 2D PNG/WebP、UVTT (`.dd2vtt`，默认兼容 Foundry Universal Battlemap Importer ARGB 色值并附带公开物件 `objects_line_of_sight`)、3D PNG、二进制 `.glb`、`.scene3d.json`、回声岛 3D 蓝图（`.echois.json`，含 1,950B 预算提示）与 `.sceneweave2.zip` 完整二进制工程包。 |
| 本地持久化 | [project-db.ts](../src/v2/storage/project-db.ts) 通过 Dexie IndexedDB（带内存回退与项目级串行锁）防抖自动保存完整工程与内嵌资源，支持刷新后无损续编。 |
