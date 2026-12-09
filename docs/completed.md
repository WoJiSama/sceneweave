# 已完成功能

这里集中记录现行版本的已实现能力与界面入口。具体未解决问题与待验证项见 [剩余事项](roadmap.md)。

## 统一 2D+3D 工坊（Clean v1）

| 能力 | 可以做什么 / 从哪里用 |
|---|---|
| 首页与示范场景 | [index.html](../index.html) / [StudioHome.tsx](../src/v2/studio/StudioHome.tsx) 提供 4 套原生 `.sceneweave2.zip` / 代码样板与新引擎实机 3D 封面（余烬酒馆与旅舍、溪岸巡林补给站、旧墓库、冷媒转运枢纽），支持新建空白野外/室内/赛博工程、参数生成地图、导入 `.sceneweave2.zip` / JSON、粘贴蓝图以及基于 IndexedDB 的本地工程库。 |
| L1 纯逻辑微内核 | [src/v2/core](../src/v2/core) 实现零 DOM、零渲染器依赖的 `WorldDocumentV2` 模型、整数毫米共墙自动合并/拆分（保留门窗附着）、非阻塞净宽提示、楼层描图底图参考层（默认仅 GM 可见）、`WorldStore` 单步与批量原子命令（移动/旋转/复制/删除）与完整撤销重做栈，以及静态位图容器校验与 SHA-256。 |
| 2D 战术画布与高效编辑 | [src/v2/render/canvas2d](../src/v2/render/canvas2d) 支持单选、Shift 点选与拖拽框选多选、群组拖拽、右键上下文菜单、复制/粘贴/克隆/旋转/删除快捷键、顶栏 `?` 快捷键浮层、楼层描图底图（可调透明度/宽度/偏移）、自动共墙画房、门窗、地形溪流路桥、原画/手绘/茶绘/线稿四画风与精确外框高清导出。 |
| Three.js 3D 沙盘 | [src/v2/render/three](../src/v2/render/three) 按需懒加载：顶栏支持 `2D 平面 / 联动分屏 / 3D 沙盘` 与 `带顶 / 剖切 / 分层` 屋顶切换；支持 `2D 血脉融合` 与 `纯 3D PBR` 材质切换、随 2D 四画风同步调色、时段与天气氛围、水体与桥梁、3D 内按住 Shift 拖拽物件，以及 GPU 资源生命周期回收。 |
| 跨工程个人素材库 | [asset-library.ts](../src/v2/storage/asset-library.ts) 与工作台「物件」面板支持导入 `.glb` 3D 模型（自动按 `sizeMm` 归一化并离屏烘焙 2D 俯视缩略图）与静态 PNG/WebP 物件，默认存入独立 IndexedDB 个人库实现全工程复用，并支持独立 `.sceneweave-assets.zip` 备份与安全校验恢复。 |
| 轻量跨主题程序化生成器 | [src/v2/generators](../src/v2/generators) 与 [StudioGeneratorModal.tsx](../src/v2/studio/StudioGeneratorModal.tsx) 提供 3 类零侵入纯逻辑生成器（室内建筑、探索地城含自动暗室与遮罩、野外林溪营地），按 `ThemePack`（奇幻中世纪 / 工业赛博朋克）自动换皮，直出可编辑 2D+3D 实体且支持一键撤销。 |
| 零后端 BYOK AI 与本机 MCP | [src/v2/ai](../src/v2/ai) 提供纯同构 AI 协议层（全图蓝图 + 局部增量改图指令 + 参考图视觉输入 + 干跑校验单步原子提交）；工坊 [StudioAiModal.tsx](../src/v2/studio/StudioAiModal.tsx) 支持 OpenAI / Gemini / DeepSeek / 本地 Ollama 纯前端直连（支持取消与一键撤销本次 AI 修改）；[mcp-server.mjs](../tools/mcp-server.mjs) 提供工作区路径隔离的本机 stdio MCP Server（建图、参数生成、检视、增量改图与多格式导出）。 |
| 零侵入主题包体系 | 已内置 [fantasy-medieval](../src/v2/packs/fantasy-medieval)（49 类程序化 3D 物件与 3 通道 PBR）与 [cyberpunk-industrial](../src/v2/packs/cyberpunk-industrial)（工业赛博朋克专属材质、雨夜霓虹氛围与 3D 物件），可在工作台「氛围」面板无缝切换且零侵入核心引擎。 |
| 零泄漏玩家视图 | 顶栏一键切换 `主持人 GM / 玩家`：先经 `filterWorldForAudience` 过滤秘密房间、未揭示暗门、主持人注记、默认仅 GM 可见的描图底图及隐藏物件，再分别驱动 2D 画布、3D 实心遮罩和全部面向玩家的导出。 |
| 多格式交付与归档 | 导出面板（[StudioModals.tsx](../src/v2/studio/StudioModals.tsx)）支持按受众导出 2D PNG/WebP、UVTT (`.dd2vtt`)、3D PNG、二进制 `.glb`、`.scene3d.json`、回声岛 3D 蓝图（`.echois.json`，含 1,950B 预算提示）与 `.sceneweave2.zip` 完整二进制工程包；蓝图面板支持复制 AI 提示词与导入导出完整 JSON 蓝图。 |
| 本地持久化 | [project-db.ts](../src/v2/storage/project-db.ts) 通过 Dexie IndexedDB（带内存回退与项目级串行锁）防抖自动保存完整工程与内嵌资源，支持刷新后无损续编。 |
