# Sceneweave 选择性吸纳与演进规格（Wave A + Wave B）

本文记录在统一 2D+3D 微内核重构完成并清退旧版代码后，经产品评审确认需要**按新架构重做的高价值能力**、**明确放弃的旧能力**，以及分波实施边界。

---

## 1. 取舍结论

### 吸纳并按新架构重做（4 条主线 + 3 个轻量精华）
1. **彻底清零旧残留（Wave A）**：将首页 3 套经典样板（`fantasy`、`wilderness`、`ruins`）一次性迁移为原生 `.sceneweave2.zip`，使用新 2D+3D 引擎重截 4 张实机封面图，彻底删除 `src/v2/compat/`（`v1-bridge`）与旧 `.sceneweave` 文件。源码目录暂保留 `src/v2/` 以避免无意义的批量路径变更。
2. **高频编辑与复用（Wave A）**：
   - **跨工程个人素材库**：用户导入的 `.glb`（含自动烘焙 2D 俯视缩略图）与 PNG/WebP 物件持久化到独立 IndexedDB 库，全工程一键取用，并支持独立 `.sceneweave-assets.zip` 备份恢复。
   - **批量编辑与操作效率**：2D 画布框选多选、Shift 点选、整组拖拽移动、批量旋转/复制/粘贴/删除、右键上下文菜单，以及顶栏极简 `?` 快捷键与快速上手浮层。
   - **描图底图参考层（Tracing Underlay）**：楼层支持垫入一张可调透明度、比例与偏移的参考底图供手工照描，默认 `visibility: 'gm'`，经 `filterWorldForAudience(doc, 'player')` 过滤后绝不泄漏给玩家视图或玩家导出。
3. **轻量级跨主题程序化生成器（Wave B）**：
   - 新增纯逻辑层 `src/v2/generators/`（零 DOM、零 Three.js、仅依赖 `core`），提供 3 类高频生成器：**室内建筑**、**探索地城（含自动暗室与零泄漏玩家遮罩）**、**野外林溪营地（含地形起伏、溪流、道路、木桥与簇状植被）**。
   - 生成器输出原生可编辑 `WorldDocumentV2`，按当前 `ThemePack`（`fantasy-medieval` / `cyberpunk-industrial`）自动换皮，100% 同步驱动 2D 四画风与 3D 沙盘并支持一键撤销。
   - 火山、海岛、悬崖等长尾异形地貌不再编写特例算法，交给 AI 蓝图处理。
4. **零后端 AI 创作闭环 + 本机 MCP（Wave B）**：
   - 新增纯同构协议层 `src/v2/ai/`（仅依赖 `core` 与 `zod`），统一支持**全图蓝图生成**、**画布局部增量改图指令（`AiOperationV2[]`）**与**参考图视觉输入（看图转可编辑 2D+3D 地图）**，所有修改经干跑校验后以单次原子快照提交 `WorldStore`，支持一步 `Ctrl+Z` 撤销。
   - 网页工坊提供纯前端 **BYOK AI 抽屉**（兼容 OpenAI 接口 / Google Gemini / 本机 Ollama，无需自建后端或运维密钥）。
   - 仓库提供薄层本机 **stdio MCP Server**（`tools/mcp-server.mjs`），供外部 Agent 直接读写 `.sceneweave2.zip`、调用程序化生成器与增量改图协议。

### 明确放弃的旧能力（不再维护）
- **旧版成品图拆件抠图与自动像素补底管线**（改为极简的「描图底图参考层」+「AI 看图转结构化蓝图」）。
- **重型自建 AI 服务端（Hono + SQLite + Docker + Caddy）与复杂共享工作流目录**。
- **厚重静态图文教程页、首页 360° 离线对比滑块与冗余旧样板**。
- **房间模板、独立用户图层面板、自定义 VTT 视线挡线与跨图多船连接**（留作后续按需评估，不进入本轮范围）。

---

## 2. 防火墙扩展约束

在 `tools/check-architecture.mjs` 中新增并强制执行以下规则：
- `src/v2/generators/`：仅允许依赖 `src/v2/core/` 与自身模块（零 DOM、零 React、零 Three.js、零主题包硬编码）。
- `src/v2/ai/`：仅允许依赖 `src/v2/core/`、自身模块与 `zod`（纯同构 TS，可在浏览器与 Node MCP 共用）。
- Wave A 完成后彻底移除 `src/v2/compat/` 分层与旧格式桥接豁免。
