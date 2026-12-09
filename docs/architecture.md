# 当前架构与关键约束

本文记录 Sceneweave 统一 2D+3D 微内核架构的现行边界与核心约定。完整字段、校验规则和行为以源码及测试为准；背景设计见 [架构重置规格](reference/v2-architecture-reset.md)、[选择性吸纳规格](reference/v2-selective-absorption.md) 与 [二期演进规格](reference/v2-phase2-roadmap.md)。

<a id="modules"></a>
## 模块分层与防火墙

| 层级 | 代码入口 | 允许依赖 | 职责 |
|---|---|---|---|
| L1 纯逻辑微内核 | [src/v2/core](../src/v2/core) | `zod`、`earcut`、`polygon-clipping` | `WorldDocumentV2` 模型（含楼梯/坡道、用户图层、物件遮挡线）、整数毫米共墙拓扑、严格校验、单步与批量原子命令（含锁层保护）及撤销栈、受众隐私过滤、主题包注册表、静态位图与 SHA-256 检验 |
| 主题包（零侵入扩展） | [src/v2/packs](../src/v2/packs) | `core`、同包模块、`three` | 独立题材材质纹理、氛围预设与程序化 3D 物件工厂（内置 `fantasy-medieval`、`cyberpunk-industrial`、`cthulhu-investigation`、`modern-urban`、`ocean-archipelago` 5 套，3D 按需懒加载） |
| 程序化生成器 | [src/v2/generators](../src/v2/generators) | `core`、`generators`、`zod`/`earcut`/`polygon-clipping` | 室内建筑、探索地城（含暗室与遮罩）、野外林溪/海岛营地 3 类纯确定性生成器，兼容全部 5 套主题包且零引用 `packs/` |
| 纯同构 AI 协议层 | [src/v2/ai](../src/v2/ai) | `core`、`ai`、`zod`/`earcut`/`polygon-clipping` | 声明式全图与增量改图协议、毫米整数/洞口容错归一化、单步原子干跑执行器、去 base64 精简上下文构造器、零后端 BYOK 客户端 |
| 2D 战术渲染与交互 | [src/v2/render/canvas2d](../src/v2/render/canvas2d) | `core`、`canvas2d` 内部 | 四画风渲染、地形羽化与浅水晕环、楼梯/坡道、描图底图、用户图层显隐/锁定与物件遮挡线交互、双指捏合缩放平移触控与精确外框离屏导出 |
| 3D 沙盘渲染引擎 | [src/v2/render/three](../src/v2/render/three) | `core`、`three`、`earcut`、`polygon-clipping` | 按需懒加载的 Three.js 引擎：16 件内置 MIT `.glb` 主角模型懒加载缓存、2D 纹理血脉融合、可剖切屋顶、多楼层叠层透视、柔坡地形与实体楼梯坡道、有上限动态点光源池与 `high/balanced` 画质热切、实心玩家遮罩 |
| 本地与归档存储 | [src/v2/storage](../src/v2/storage) | `core`、`dexie`、`fflate` | IndexedDB 工程库、独立个人素材库（`.sceneweave-assets.zip`）、独立房间/布景模板库（`.sceneweave-templates.zip`）与 `.sceneweave2.zip` 二进制工程包 |
| 多格式导出器 | [src/v2/exporters](../src/v2/exporters) | `core`、`render`、`three`、`fflate` | UVTT (`.dd2vtt`，Foundry ARGB + 公开物件 `objects_line_of_sight`)、二进制 `.glb`、`Scene3D JSON`、回声岛 3D 蓝图 (`.echois.json`) |
| 画布优先工坊 UI | [src/v2/studio](../src/v2/studio) | `src/v2/*`、React、`lucide-react` | 首页画廊与工程库、2D/分屏/3D 工作台、6 标签抽屉（含图层与模板库）、`< 900px` 移动端底部抽屉、懒加载的生成/AI/导出/蓝图/快捷键弹窗 |
| 本机 MCP 入口 | [tools/mcp-server.mjs](../tools/mcp-server.mjs) | Node ESM + 复用 `src/v2/{core,generators,ai,storage,exporters}` | 工作区路径隔离的 stdio JSON-RPC 2.0 MCP Server |

`npm run check:architecture` 通过 TypeScript AST 强制检查上述依赖方向；`npm run check:shared` 在完全屏蔽浏览器 DOM 全局的 Node 环境中编译并运行 `src/v2/core` 冒烟校验。

<a id="project"></a>
## 世界文档、拓扑与命令

- 唯一世界真相模型为 `WorldDocumentV2`（`schemaVersion: 2`），坐标统一为整数毫米，原生归档统一为 `.sceneweave2.zip`。
- 房间绘制、修改与跨工程模板盖章均通过 [topology.ts](../src/v2/core/topology.ts) 自动合并相邻共享墙、拆分交汇墙段并保留门窗附着；同时提供非阻塞的通行净宽提示。
- 所有编辑、批量操作、模板盖章、参数生成替换与 AI 增量改图均通过 `WorldStore` 原子提交，受锁用户图层保护并支持单步完整撤销/重做。

<a id="privacy"></a>
## 零泄漏受众过滤

- 2D 渲染、3D 渲染（含多楼层叠层透视的每个相邻楼层）与全部面向玩家的导出都必须先调用 `filterWorldForAudience(doc, 'player', floorId)` 得到不可变的 `WorldViewV2`。
- 秘密房间、未揭示暗门、主持人注记、默认仅 GM 可见的楼层描图底图、隐藏物件以及遮罩区内的私有遮挡线在几何与材质生成前即被剔除；用户图层的显隐/锁定仅服务 GM 编排，玩家视图自动剥离图层元数据且始终按公开实体渲染。

<a id="storage"></a>
## 本地存储与归档安全

- 浏览器自动保存采用防抖写入与 `navigator.locks` 项目级串行锁，工程库、个人素材库与模板库使用独立 IndexedDB 数据库互不干扰。
- `.sceneweave2.zip`、`.sceneweave-assets.zip` 与 `.sceneweave-templates.zip` 导入在解压前严格校验路径穿越、非法原型键、展开字节上限、静态位图容器头/CRC 与 GLB v2 魔数。
