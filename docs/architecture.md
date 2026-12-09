# 当前架构与关键约束

本文记录 Sceneweave 统一 2D+3D 微内核架构的现行边界与核心约定。完整字段、校验规则和行为以源码及测试为准；架构背景见 [架构重置规格](reference/v2-architecture-reset.md) 与 [选择性吸纳规格](reference/v2-selective-absorption.md)。

<a id="modules"></a>
## 模块分层与防火墙

| 层级 | 代码入口 | 允许依赖 | 职责 |
|---|---|---|---|
| L1 纯逻辑微内核 | [src/v2/core](../src/v2/core) | `zod`、`earcut`、`polygon-clipping` | `WorldDocumentV2` 模型、整数毫米共墙拓扑、严格校验、单步与批量原子命令及撤销栈、受众隐私过滤（含描图底图零泄漏）、主题包注册表、静态位图与 SHA-256 检验 |
| 主题包（零侵入扩展） | [src/v2/packs](../src/v2/packs) | `core`、同包模块、`three` | 独立题材材质纹理、氛围预设与程序化 3D 物件工厂（内置 `fantasy-medieval` 与 `cyberpunk-industrial`） |
| 程序化生成器 | [src/v2/generators](../src/v2/generators) | `core`、`generators`、`zod`/`earcut`/`polygon-clipping` | 室内建筑、探索地城（含暗室与遮罩）、野外林溪营地 3 类跨主题纯确定性生成器 |
| 纯同构 AI 协议层 | [src/v2/ai](../src/v2/ai) | `core`、`ai`、`zod`/`earcut`/`polygon-clipping` | 声明式全图与增量改图协议、单步原子干跑执行器、去 base64 精简上下文构造器、零后端 BYOK 客户端（OpenAI 兼容 / Gemini / Ollama，含参考图多模态输入） |
| 2D 战术渲染与交互 | [src/v2/render/canvas2d](../src/v2/render/canvas2d) | `core`、`canvas2d` 内部 | 原画/手绘/茶绘/线稿四画风渲染、描图底图渲染、框选多选/群组拖拽/右键上下文回调与精确外框离屏导出 |
| 3D 沙盘渲染引擎 | [src/v2/render/three](../src/v2/render/three) | `core`、`three`、`earcut`、`polygon-clipping` | 按需懒加载的 Three.js 引擎：2D 纹理血脉融合、可剖切屋顶、水体/桥梁/地形、`.glb` 加载与自动烘焙 2D 俯视图、实心玩家遮罩 |
| 本地与归档存储 | [src/v2/storage](../src/v2/storage) | `core`、`dexie`、`fflate` | IndexedDB 工程库、独立跨工程个人素材库（含 `.sceneweave-assets.zip` 安全备份恢复）与 `.sceneweave2.zip` 二进制工程包 |
| 多格式导出器 | [src/v2/exporters](../src/v2/exporters) | `core`、`render`、`three`、`fflate` | UVTT (`.dd2vtt`)、二进制 `.glb`、`Scene3D JSON`、回声岛 3D 蓝图 (`.echois.json`) |
| 画布优先工坊 UI | [src/v2/studio](../src/v2/studio) | `src/v2/*`、React、`lucide-react` | 首页画廊与工程库、2D/分屏/3D 工作台、批量浮条与右键菜单、懒加载的生成/AI/导出/蓝图/快捷键弹窗 |
| 本机 MCP 入口 | [tools/mcp-server.mjs](../tools/mcp-server.mjs) | Node ESM + 复用 `src/v2/{core,generators,ai,storage,exporters}` | 工作区路径隔离的 stdio JSON-RPC 2.0 MCP Server |

`npm run check:architecture` 通过 TypeScript AST 强制检查上述依赖方向；`npm run check:shared` 在完全屏蔽浏览器 DOM 全局的 Node 环境中编译并运行 `src/v2/core` 冒烟校验。

<a id="project"></a>
## 世界文档、拓扑与命令

- 唯一世界真相模型为 `WorldDocumentV2`（`schemaVersion: 2`），坐标统一为整数毫米，原生归档统一为 `.sceneweave2.zip`（旧版 `v1-bridge` 已彻底移除）。
- 房间绘制与修改通过 [topology.ts](../src/v2/core/topology.ts) 自动合并相邻共享墙、拆分交汇墙段并保持门窗附着不丢失；同时提供非阻塞的通行净宽提示。
- 所有编辑、批量操作、参数生成替换与 AI 增量改图均通过 `WorldStore` 原子提交，支持单步完整撤销/重做。

<a id="privacy"></a>
## 零泄漏受众过滤

- 2D 渲染、3D 渲染与全部面向玩家的导出都必须先调用 `filterWorldForAudience(doc, 'player', floorId)` 得到不可变的 `WorldViewV2`。
- 秘密房间、未揭示暗门、主持人注记、默认仅 GM 可见的楼层描图底图及隐藏物件在几何与材质生成前即被剔除；玩家遮罩以不透明实心体覆盖指定区域。

<a id="storage"></a>
## 本地存储与归档安全

- 浏览器自动保存采用防抖写入与 `navigator.locks` 项目级串行锁，工程库与跨工程个人素材库使用独立 IndexedDB 数据库互不干扰。
- `.sceneweave2.zip` 与 `.sceneweave-assets.zip` 导入在解压前严格校验路径穿越、非法原型键、展开字节上限、静态位图容器头/CRC 与 GLB v2 魔数。
