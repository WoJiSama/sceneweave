# 当前架构与关键约束

本文记录 Sceneweave 统一 2D+3D 微内核架构的现行边界与核心约定。完整字段、校验规则和行为以源码及测试为准；最初的设计决策与背景见 [架构重置规格](reference/v2-architecture-reset.md)。

<a id="modules"></a>
## 模块分层与防火墙

| 层级 | 代码入口 | 允许依赖 | 职责 |
|---|---|---|---|
| L1 纯逻辑微内核 | [src/v2/core](../src/v2/core) | `zod`、`earcut`、`polygon-clipping` | `WorldDocumentV2` 模型、整数毫米共墙拓扑、严格校验、原子命令与撤销栈、受众隐私过滤、主题包注册表、静态位图与 SHA-256 检验 |
| 主题包（零侵入扩展） | [src/v2/packs](../src/v2/packs) | `core`、同包模块、`three` | 独立题材材质纹理、氛围预设与程序化 3D 物件工厂（现内置 `fantasy-medieval` 与 `cyberpunk-industrial`） |
| 2D 战术渲染与交互 | [src/v2/render/canvas2d](../src/v2/render/canvas2d) | `core`、`canvas2d` 内部 | 原画/手绘/茶绘/线稿四画风渲染、可交互绘图/拖拽/吸附编辑与精确外框离屏导出 |
| 3D 沙盘渲染引擎 | [src/v2/render/three](../src/v2/render/three) | `core`、`three`、`earcut`、`polygon-clipping` | 按需懒加载的 Three.js 引擎：2D 纹理血脉融合、可剖切屋顶、水体/桥梁/地形、`.glb` 加载与自动烘焙 2D 俯视图、实心玩家遮罩 |
| 本地与归档存储 | [src/v2/storage](../src/v2/storage) | `core`、`dexie`、`fflate` | IndexedDB 工程持久化（含内存回退）与防路径穿越的 `.sceneweave2.zip` 二进制工程包 |
| 历史样板只读桥接 | [src/v2/compat](../src/v2/compat) | `core`、`fflate`、`polygon-clipping` | 将现有 `.sceneweave` 样板档案无损转换为 `WorldDocumentV2`（附真实字节/CRC/SHA-256 检验） |
| 多格式导出器 | [src/v2/exporters](../src/v2/exporters) | `core`、`render`、`three`、`fflate` | UVTT (`.dd2vtt`)、二进制 `.glb`、`Scene3D JSON`、回声岛 3D 蓝图 (`.echois.json`) |
| 画布优先工坊 UI | [src/v2/studio](../src/v2/studio) | `src/v2/*`、React、`lucide-react` | 首页画廊与工程库、2D/分屏/3D 工作台、属性抽屉、导出与声明式 AI 蓝图弹窗 |

`npm run check:architecture` 通过 TypeScript AST 强制检查上述依赖方向；`npm run check:shared` 在完全屏蔽浏览器 DOM 全局的 Node 环境中编译并运行 `src/v2/core` 冒烟校验。

<a id="project"></a>
## 世界文档、拓扑与命令

- 唯一世界真相模型为 `WorldDocumentV2`（`schemaVersion: 2`），坐标统一为整数毫米。
- 房间绘制与修改通过 [topology.ts](../src/v2/core/topology.ts) 自动合并相邻共享墙、拆分交汇墙段并保持门窗附着不丢失；同时提供非阻塞的通行净宽提示（`computeClearanceWarnings`）。
- 所有编辑经由 [commands.ts](../src/v2/core/commands.ts) 的 `WorldStore` 原子命令提交，支持完整撤销/重做与声明式蓝图整包导入替换。
- 工程保存完整世界结构及内嵌真实二进制素材（PNG/WebP/GLB 等），不依赖外部临时 URL，且禁止将临时 `blob:` 地址写入持久工程。

<a id="privacy"></a>
## 零泄漏受众过滤

- 2D 渲染、3D 渲染与全部面向玩家的导出都必须先调用 `filterWorldForAudience(doc, 'player', floorId)` 得到不可变的 `WorldViewV2`。
- 秘密房间、未揭示暗门、主持人注记及隐藏物件在几何与材质生成前即被剔除，不会进入玩家渲染树、阴影或 UVTT/3D 导出；玩家遮罩以不透明实心体覆盖指定区域。

<a id="storage"></a>
## 本地存储与归档安全

- 浏览器自动保存采用防抖写入与 `navigator.locks` 项目级串行锁，防止跨标签页并发覆盖。
- `.sceneweave2.zip` 与 `.sceneweave` 导入严格校验容器字节上限、解压展开上限、非法路径（`../`、绝对路径、原型污染键）以及静态位图容器头/CRC/尺寸预算。
