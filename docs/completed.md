# 已完成功能

这里集中记录现行版本的已实现能力与界面入口。具体未解决问题与待验证项见 [剩余事项](roadmap.md)。

## 统一 2D+3D 工坊（Clean v1）

| 能力 | 可以做什么 / 从哪里用 |
|---|---|
| 首页与示范场景 | [index.html](../index.html) / [StudioHome.tsx](../src/v2/studio/StudioHome.tsx) 提供 4 套开箱即用的实景样板（余烬酒馆与旅舍、溪岸巡林补给站、旧墓库、冷媒转运枢纽），支持一键新建空白野外/室内/赛博工程、导入 `.sceneweave2.zip` / `.sceneweave` / JSON 工程、粘贴 AI 蓝图，以及基于 IndexedDB 的本地工程库（继续编辑、复制、二次确认删除）。 |
| L1 纯逻辑微内核 | [src/v2/core](../src/v2/core) 实现零 DOM、零渲染器依赖的 `WorldDocumentV2` 模型、整数毫米共墙自动合并/拆分（保留门窗附着）、非阻塞净宽提示、`WorldStore` 原子命令与撤销重做栈、声明式蓝图校验，以及静态 PNG/JPEG/WebP 容器校验与 SHA-256。 |
| 2D 战术画布 | [src/v2/render/canvas2d](../src/v2/render/canvas2d) 支持选择/移动、自动共墙画房间、画墙、开门窗、绘制地形/水体/道路/桥梁、摆件放置、缩放平移、网格切换，以及原画/手绘/茶绘/线稿四画风渲染与精确外框离屏高清导出。 |
| Three.js 3D 沙盘 | [src/v2/render/three](../src/v2/render/three) 按需懒加载：顶栏支持 `2D 平面 / 联动分屏 / 3D 沙盘` 与 `带顶 / 剖切 / 分层` 屋顶切换；支持 `2D 血脉融合` 与 `纯 3D PBR` 材质切换、随 2D 四画风同步调色、时段与天气氛围控制、水体与桥梁、3D 内按住 Shift 拖拽物件，以及 GPU 资源生命周期回收。 |
| 外部资产导入 | 工作台「物件」面板支持导入标准 `.glb` 3D 模型（自动按 `sizeMm` 归一化并贴地 `y = 0`，离屏自动烘焙 2D 俯视缩略图）与静态 PNG/WebP 2D 贴图（3D 中支持分级回退展示）。 |
| 零侵入主题包体系 | 已内置 [fantasy-medieval](../src/v2/packs/fantasy-medieval)（49 类程序化 3D 物件与 3 通道 PBR）与 [cyberpunk-industrial](../src/v2/packs/cyberpunk-industrial)（工业赛博朋克专属材质、雨夜霓虹氛围与 3D 物件），可在工作台「氛围」面板无缝切换且零侵入核心引擎。 |
| 零泄漏玩家视图 | 顶栏一键切换 `主持人 GM / 玩家`：先经 `filterWorldForAudience` 过滤秘密房间、未揭示暗门、主持人注记与隐藏物件，再分别驱动 2D 画布、3D 实心遮罩和全部面向玩家的导出。 |
| 多格式交付与归档 | 导出面板（[StudioModals.tsx](../src/v2/studio/StudioModals.tsx)）支持按受众导出 2D PNG/WebP、UVTT (`.dd2vtt`)、3D PNG、二进制 `.glb`、`.scene3d.json`、回声岛 3D 蓝图（`.echois.json`，含 1,950B 预算提示）与 `.sceneweave2.zip` 完整二进制工程包；蓝图面板支持复制 AI 提示词、查看/复制/粘贴导入完整 JSON 蓝图。 |
| 本地持久化 | [project-db.ts](../src/v2/storage/project-db.ts) 通过 Dexie IndexedDB（带内存回退与项目级串行锁）防抖自动保存完整工程与内嵌资源，支持刷新后无损续编。 |
