# 三期架构与演进规格：可拆包微内核、混合分层地形与 WorldKit 扩展生态（Wave F → G → H → I）

本文固化 Sceneweave 三期演进（Phase 3）的总体架构约束、模块拆分边界、混合分层地形内核、五大独立扩展插件与 `WorldKit-Core v2.9 + WorldKit-Director v1.0` 发布桥接契约。

---

## 1. 战略定位与可拆包架构（逻辑包化）

Sceneweave 同时承担两重职责：
1. 独立、完整的浏览器端 2D + 3D TRPG 地图工坊；
2. 回声岛双引擎 `WorldKit-Core v2.9.0`（`sbid: 1b8603ff3dd057958260634d436a4861`）与 `WorldKit-Director v1.0.0`（`sbid: d4343c91d14c54508a1f6d9fb0cb908e`）的官方可视化地形、场景与过场制作台。

### 逻辑包拓扑（`@sceneweave/*`）

为保证未来任意模块均可「零重构」抽离为独立仓库或 npm 子包，单仓内推行 **逻辑包化 + 严格单入口 AST 防火墙**：

| 逻辑包别名 | 目录入口 | 运行时边界 | 允许依赖 |
|---|---|---|---|
| `@sceneweave/core` | `src/v2/core/index.ts` | 纯逻辑、零 DOM | `zod`、`earcut`、`polygon-clipping` |
| `@sceneweave/terrain` | `src/v2/terrain/index.ts` | 纯逻辑、零 DOM | `@sceneweave/core`、`earcut`、`polygon-clipping`、`zod` |
| `@sceneweave/render-canvas2d` | `src/v2/render/canvas2d/index.ts` | 浏览器 Canvas2D | `@sceneweave/core`、`@sceneweave/terrain` |
| `@sceneweave/render-three` | `src/v2/render/three/index.ts` | 懒加载 Three.js | `@sceneweave/core`、`@sceneweave/terrain`、`three`、`earcut`、`polygon-clipping`、`zod` |
| `@sceneweave/pack-*` | `src/v2/packs/<id>/index.ts` | 懒加载主题包 | `@sceneweave/core`、`three` |
| `@sceneweave/storage` | `src/v2/storage/index.ts` | IndexedDB / ZIP | `@sceneweave/core`、`dexie`、`fflate`、`zod` |
| `@sceneweave/exporters` | `src/v2/exporters/index.ts` | 多格式导出 | `@sceneweave/core`、`@sceneweave/terrain`、`@sceneweave/render-*`、`three`、`fflate` |
| `@sceneweave/generators` | `src/v2/generators/index.ts` | 纯逻辑、零 DOM | `@sceneweave/core`、`@sceneweave/terrain` |
| `@sceneweave/ai` | `src/v2/ai/index.ts` | 同构协议 + BYOK | `@sceneweave/core` |
| `@sceneweave/ext-*` | `src/v2/extensions/<id>/index.ts` | 独立插件（严禁插件间互引） | `@sceneweave/core`、`@sceneweave/terrain`、`three` / `react` / `lucide-react`（按需分文件隔离 `model.ts` 纯逻辑） |
| `@sceneweave/worldkit-bridge` | `src/v2/bridges/worldkit/index.ts` | 发布包编译与契约校验 | `@sceneweave/core`、`@sceneweave/terrain`、`@sceneweave/exporters`、`@sceneweave/render-three`、`fflate`、`three`（零依赖 `studio/`） |
| `studio` | `src/v2/studio/` | React 画布优先工坊与插件宿主 | 以上公共入口（仅通过 `index.ts` / `@sceneweave/*`） |

### 强制架构防线

1. **单入口隔离（`npm run check:architecture`）**：跨模块禁止深层相对路径引用（只能通过 `@sceneweave/<pkg>` 或目标模块 `index.js`）；`extensions/*` 之间禁止互引；`bridges/*` 禁止引用 `studio/`。
2. **双内核零 DOM 校验（`npm run check:shared`）**：同时在屏蔽浏览器 DOM 全局的纯 Node ESM 中独立编译并冒烟测试 `src/v2/core` 与 `src/v2/terrain`。
3. **glTF 风格 `doc.extensions` 命名空间**：
   - `WorldDocumentV2` 保持 `schemaVersion: 2` 向后兼容，新增 `extensions?: Record<string, unknown>`；
   - 未注册/未知扩展数据在保存和读写时原样保留（经 `assertSafeJsonKeys` 防原型污染），但在玩家视图过滤时默认 **fail-closed（不向玩家暴露未声明安全过滤的扩展字段）**；
   - `WorldStore` 提供原子命令 `setExtensionData` / `patchExtensionData`，全量纳入撤销/重做栈。
4. **工坊插件宿主（`ExtensionRegistry`）**：
   - 每个扩展通过 `StudioExtensionPlugin` 描述符声明 `id / name / description / defaultEnabled`、数据校验与受众过滤钩子、可选 `draw2d` 叠加层、可选 `mount3d` 图层、以及声明式 UI 插槽（`atmosphere` / `prop` / `extensions` / `viewport3d`）；
   - 工作台新增统一动态 **`扩展`** 页签，支持各扩展模块独立热启停，卸载/停用时零残留且不破坏核心编辑。

---

## 2. 混合分层统一地形内核（`@sceneweave/terrain`）

同一份纯逻辑无 DOM 内核同时驱动 Sceneweave 2D、Sceneweave 3D 与 `WorldKit-Core` 导出：

1. **底层紧凑量化高度场（`TerrainHeightfieldV2`）**：
   - 字段：`{ originMm: PointMm, cellSizeMm: number, cols: number, rows: number, rleMm: number[] }`（默认步长 `1000 mm`，RLE 格式为 `[count, valueMm, count, valueMm, ...]`）；
   - 纯函数支持 4 把雕塑笔刷（`raise` / `lower` / `smooth` / `flatten`）、灰度高度图 PNG 采样导入（`heightfieldFromGrayscale`）、以及双线性连续插值与法线计算；
   - 36×36 m 场景完整起伏压缩后通常仅 **1–3 KB**。
2. **中层建筑地基整平与多边形融合**：
   - 现有 `TerrainAreaV2`（高地台地、凹陷水体）与 `RoomV2` 在地基外扩 `500 mm` 过渡带内自动平滑混合至 `room.elevationMm`，彻底杜绝山坡上房间悬空或穿帮；
   - 3D 外墙自动向下延伸地基裙边，野外物件自动按 `getHeightAt(x, z)` 贴地；
   - `EnvironmentV2.stageMode?: 'plinth' | 'landscape'` 支持一键切换 **「沙盘底座」** 与 **「无限远景山丘」**（可玩区外柔和延展远景山脊）。
3. **顶层 1:1 `WorldKit-Core` 契约编译**：
   - `createTerrainProvider(view)` 输出与 `WorldKit-Core` `TerrainProvider` 完全同构的 `{ getHeightAt, getNormalAt, getSurfaceType, isInsidePlayable, getBounds }`；
   - `compileColliders(view)` 自动从墙体（避开开启的门洞）、关闭的门、高地台地、楼梯踏步、坡道、桥面、楼板和实体障碍物生成 3D AABB 碰撞盒列表（`kind: 'solid' | 'platform'`），直接对接 `CollisionEngine` 与 3D 战争迷雾 `blockSight`。

---

## 3. 五大独立扩展插件（`@sceneweave/ext-*`）

| 插件 | 命名空间键 | 挂载插槽 | 核心职责与隐私过滤 |
|---|---|---|---|
| `@sceneweave/ext-worldkit-gameplay` | `worldkit-gameplay` | `extensions` + 2D/3D 叠加层 | 传送门（跨楼层/跨 Zone）、范围触发器（进圈线索/机关）、3D 碰撞盒线框调试、重力/反重力/跳跃/台阶物理参数；玩家视图剥离 `gmOnly` 触发器与未揭示隐藏传送门 |
| `@sceneweave/ext-atmosphere-plus` | `atmosphere-plus` | `atmosphere` + `prop` + 3D 图层 | 四季（`spring/autumn/winter/blight`）、奇幻天象（`auto/aurora/galaxy/bloodmoon/storm`）与自定义全景天空图、可调 960 粒子天气（颜色/密度/速度含负值逆雪/风向/雾浓）、物件动态（`spin/float/sway/patrol/pulse`）与 GLB `AnimationClip` 预览选择 |
| `@sceneweave/ext-surface-materials` | `surface-materials` | `atmosphere` + 3D 材质覆写 | 全图道路风格（6 种）与草坡风格（7 种）预设，以及石墙/路面/草坡/木材/屋瓦 PBR 槽位图片热替换（内嵌资产管理，原地生效零重建） |
| `@sceneweave/ext-walkthrough` | `walkthrough` | `viewport3d` 浮动胶囊 + 3D 控制器 | 在 Sceneweave 3D 内直接切入 1P/3P 漫游试走（WASD + 空格跳跃 + 鼠标拖拽/Pointer Lock + 复用 `@sceneweave/terrain` 3D 碰撞盒沿墙滑动与迈楼梯台阶 + 防晕脚步微晃），并可一键开启 `WorldKit` 同款 **魔兽 3D 立体战争迷雾预览**（视野半径 + 墙体视线遮挡 + 已探索冷暗记忆） |
| `@sceneweave/ext-director` | `director` | `extensions` + 3D 航线/镜头预览 | 可视化编辑 Catmull-Rom 相机航线、分镜机位（`fixed/orbit/dolly/crane/chase/firstLookAt`）、演员轨、字幕/黑边/淡入淡出/抖动/音效/环境轨，支持时间轴拖动与 3D 实时回放，1:1 校验并导出 `WorldKit-Director v1.0.0`（`schemaVersion: 1`）JSON 剧本 |

---

## 4. 回声岛 WorldKit 发布桥接（`@sceneweave/worldkit-bridge`）

在导出面板新增 **「WorldKit 发布包 (.worldkit-pack.zip)」**（并升级保留轻量 `.echois.json`）：

1. **`scene-static.glb`**：经 `filterWorldForAudience(doc, audience)` 过滤后的完整静态 3D 场景（起伏地形 + 建筑墙门屋顶 + 水体 + 静态摆件），上传回声岛 3D 素材库后 **0 字节占 HTML 体积**，材质天然兼容 `worldkitFow` 3D 战争迷雾。
2. **`echois-pack.html` & `zone-pack.js`**：严格符合回声岛 `<script type="ei/export">` 规范（目标体积 ≤ 30 KiB，远低于 400 KiB 上限；零 `import 'three'`、零 `fetch`、零 `localStorage`），内置 RLE 解码 `TerrainProvider`、3D `colliders`、`portals`、`triggers`、动态 `props`、天象/季节/天气粒子/物理/材质替换参数，并自动将静态网格与水面接入 `worldkitFow`。
3. **`director-script.json`**（按需）：当场景配置了 `@sceneweave/ext-director` 分镜时，自动附带通过校验的 `WorldKit-Director v1.0.0` 剧本。
4. **`starter-room.html` + `echois.json` + `README.md`**：开箱即用的下游回声岛房间模板，预填 `worldkit`（`1b8603ff3dd057958260634d436a4861`）与 `director`（`d4343c91d14c54508a1f6d9fb0cb908e`）依赖框架与素材库文件名清单。

---

## 5. 分波次实施与模型路由

| 波次 | 负责人与模型路由 | 核心范围 | 验收门槛 |
|---|---|---|---|
| **Wave F** | `gpt-6.2-astra (max)` | 逻辑包别名 `@sceneweave/*`、升级版单入口 AST 防火墙、`doc.extensions` + `ExtensionRegistry`、`StudioWorkspace` 拆出插件宿主与动态「扩展」页签 | 现有 626+ 单测、MCP、9/9 生产 Chrome E2E 零回归，新增防火墙与插件生命周期单测 |
| **Wave G** | G1 `astra (max)` + G2 `sol (max)` | `@sceneweave/terrain` 零 DOM 混合分层地形内核（RLE 高度场、4 笔刷、地基整平、`TerrainProvider` & 3D `colliders`）+ 2D 等高线/笔刷 + 3D 起伏网格/远景山丘 + 灰度高度图 PNG 导入 | `check:shared` 覆盖 `core + terrain`，2D/3D 雕塑与远景实机截图审图 |
| **Wave H** | H1/H2/H3 `sol (max)` + H4/H5 `astra (max)`（5 路并行） | 5 个零互引 `@sceneweave/ext-*` 独立插件 + 集成装配 | 每个插件独立单测 + 热启停零残留 E2E + 1P 漫游/3D 迷雾/天象/导演航线实机审图 |
| **Wave I** | I1 `astra (max)` + I2 `sol (max)` | `@sceneweave/worldkit-bridge`（`.worldkit-pack.zip` + 升级 `.echois.json`）+ 导出弹窗接线 + 回声岛沙盒合规性与 `WorldKit-Core`/`Director` 契约自动化测试 | 400 KiB / 禁令 API / 真实契约校验全绿 + 全量跨浏览器回归 + 实机审图 + 文档同步 |
