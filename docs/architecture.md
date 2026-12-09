# 当前架构与关键约束

本文记录 Sceneweave 统一 2D+3D 微内核架构的现行边界与核心约定。完整字段、校验规则和行为以源码及测试为准；设计背景见 [架构重置规格](reference/v2-architecture-reset.md)、[选择性吸纳规格](reference/v2-selective-absorption.md)、[二期演进规格](reference/v2-phase2-roadmap.md) 与 [三期架构规格](reference/v2-phase3-terrain-extensions.md)。

<a id="modules"></a>
## 可拆包逻辑分层与单入口防火墙

全仓推行逻辑包化（`@sceneweave/*` 路径别名），跨模块只允许通过目标包的 `index.ts` 公共入口通信（禁止跨包深层导入），日后可将任意包直接抽离为独立仓库或 npm 子包而无需重构内部逻辑：

| 逻辑包 | 代码入口 | 允许依赖 | 职责 |
|---|---|---|---|
| `@sceneweave/core` | [src/v2/core/index.ts](../src/v2/core/index.ts) | `zod`、`earcut`、`polygon-clipping`（零 DOM） | `WorldDocumentV2`（含 `heightfield`、`stageMode`、`extensions` 命名空间、用户图层、楼梯坡道、物件遮挡线）、整数毫米共墙拓扑、单步与批量原子命令及撤销栈、受众隐私过滤（对未知扩展默认 fail-closed）、`ExtensionRegistry`、静态位图与 SHA-256 检验 |
| `@sceneweave/terrain` | [src/v2/terrain/index.ts](../src/v2/terrain/index.ts) | `@sceneweave/core`、`zod`、`earcut`、`polygon-clipping`（零 DOM） | 紧凑量化 RLE 高度场、4 把雕塑笔刷、灰度高度图采样、房间地基自动整平、与 `WorldKit-Core` 同构的 `TerrainProvider` 与 3D AABB `compileColliders` |
| `@sceneweave/pack-*` | [src/v2/packs](../src/v2/packs) | `@sceneweave/core`、`three`（禁止跨包互引） | 5 套零侵入主题包（`fantasy-medieval`、`cyberpunk-industrial`、`cthulhu-investigation`、`modern-urban`、`ocean-archipelago`），3D 按需独立懒加载 |
| `@sceneweave/generators` | [src/v2/generators/index.ts](../src/v2/generators/index.ts) | `@sceneweave/core`、`@sceneweave/terrain`（零 DOM） | 室内建筑、探索地城、野外林溪/海岛 3 类确定性生成器，兼容全部 5 套主题包 |
| `@sceneweave/ai` | [src/v2/ai/index.ts](../src/v2/ai/index.ts) | `@sceneweave/core` | 全图与增量改图协议、温和归一化、单步干跑执行器与零后端 BYOK 客户端 |
| `@sceneweave/render-canvas2d` | [src/v2/render/canvas2d/index.ts](../src/v2/render/canvas2d/index.ts) | `@sceneweave/core`、`@sceneweave/terrain` | 四画风渲染、等高线与坡影、4 笔刷雕塑、描图底图、用户图层与遮挡线、双指捏合触控、插件叠加层钩子与高清导出 |
| `@sceneweave/render-three` | [src/v2/render/three/index.ts](../src/v2/render/three/index.ts) | `@sceneweave/core`、`@sceneweave/terrain`、`three`、`earcut`、`polygon-clipping` | 按需懒加载 Three.js 引擎：16 件 MIT `.glb` 主角件、起伏高度场与 48 m 无限远景山丘、外墙石基裙边、可剖切屋顶与多楼层叠层透视、动态点光源池与画质热切、`registerLayer` 扩展挂载点 |
| `@sceneweave/ext-*` | [src/v2/extensions](../src/v2/extensions) | `@sceneweave/core`、`@sceneweave/terrain`、`three`（仅类型，运行借用 `ctx.three`）、`react`、`lucide-react`、`zod`（严禁插件互引；`model.ts` 纯无 DOM 仅限 `zod`） | 5 个独立可拆插件：`worldkit-gameplay`、`atmosphere-plus`、`surface-materials`、`walkthrough`、`director` |
| `@sceneweave/worldkit-bridge` | [src/v2/bridges/worldkit/index.ts](../src/v2/bridges/worldkit/index.ts) | `@sceneweave/core`、`@sceneweave/terrain`、`@sceneweave/exporters`、`@sceneweave/exporters/glb`、`@sceneweave/render-three`、`fflate`、`three`（零依赖 `studio/` 与 `extensions/`） | 按需懒加载编译 `.worldkit-pack.zip`（静态 `.glb` + 回声岛 `ei/export` Zone 模块 + 便携 RLE `TerrainProvider` + 3D 碰撞盒 + `director-script.json` + 房间模板） |
| `@sceneweave/storage` | [src/v2/storage/index.ts](../src/v2/storage/index.ts) | `@sceneweave/core`、`dexie`、`fflate` | IndexedDB 工程库、个人素材库（`.sceneweave-assets.zip`）、模板库（`.sceneweave-templates.zip`）与 `.sceneweave2.zip` |
| `@sceneweave/exporters` | [src/v2/exporters/index.ts](../src/v2/exporters/index.ts) | `@sceneweave/core`、`@sceneweave/terrain`、`@sceneweave/render-*`、`three`、`fflate` | UVTT、Scene3D JSON、轻量 `.echois.json` 与独立懒加载子入口 `@sceneweave/exporters/glb` |
| `studio` | [src/v2/studio](../src/v2/studio) | `@sceneweave/*` 公共入口（禁止静载 Three.js） | 画布优先工坊、主题包注册表、`ExtensionHost` 插件宿主与动态 7 页签 / `< 900px` 底部抽屉 |
| 本机 MCP 入口 | [tools/mcp-server.mjs](../tools/mcp-server.mjs) | Node ESM + 复用公共入口 | 工作区路径隔离的 stdio JSON-RPC 2.0 MCP Server |

`npm run check:architecture` 通过 TypeScript AST 强制检查以上全部包边界与单入口规则；`npm run check:shared` 在屏蔽浏览器 DOM 全局的纯 Node ESM 中独立编译并冒烟测试 `core + terrain` 双内核。

<a id="project"></a>
## 世界文档、拓扑、地形与扩展

- 唯一世界真相模型为 `WorldDocumentV2`（`schemaVersion: 2`），坐标统一为整数毫米，原生归档统一为 `.sceneweave2.zip`。
- 房间绘制、修改与跨工程模板盖章均通过共墙拓扑自动合并/拆分墙体并保留门窗附着；建筑地基自动平滑整平底层高度场并延伸外墙石基防悬空。
- 所有编辑、批量操作、地形雕塑、扩展状态修改、模板盖章、参数生成与 AI 改图均通过 `WorldStore` 原子提交，受锁用户图层保护并支持单步完整撤销/重做。

<a id="privacy"></a>
## 零泄漏受众过滤

- 2D 渲染、3D 渲染（含多楼层叠层透视及全部 5 个扩展插件）与面向玩家的全部导出（含 `.worldkit-pack.zip`）均先经 `filterWorldForAudience(doc, 'player', floorId)` 过滤。
- 秘密房间、未揭示暗门、主持人注记、GM 底图、用户图层元数据、遮罩区下私有遮挡线、GM 专属触发器、未揭示隐藏传送门、未公开导演剧本及未知扩展命名空间在渲染与导出前即被剔除。

<a id="storage"></a>
## 本地存储与归档安全

- 浏览器自动保存采用防抖写入与 `navigator.locks` 项目级串行锁，工程库、个人素材库与模板库使用独立 IndexedDB 数据库互不干扰。
- `.sceneweave2.zip`、`.sceneweave-assets.zip`、`.sceneweave-templates.zip` 与图片/GLB 导入严格校验路径穿越、非法原型键、展开字节上限、静态位图容器头/CRC 与 GLB v2 魔数。
