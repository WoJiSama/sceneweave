# 渲染架构与可开关画质管线改造计划

> Phase 0–4 已实施。下列 D1–D8 与预设表继续作为兼容和回归基线。模块边界及指标定义见[渲染架构](render-architecture.md)。

---

## 0. 工作区红线与硬约束

1. **工作目录与既有改动保护**
   - 所有阅读、编辑、构建、测试均在 `D:\code\sceneweave` 当前工作区进行。
   - **当前工作区存在其他会话遗留的未提交改动**（约 165 个文件，含近期渲染/地形性能优化与文档）。**严禁执行** `git reset`、`git checkout --`、`git clean`、`git stash`、`git commit` 或 `git push`；严禁误改或回滚与本需求无关的文件及独立 `todo.md`。
2. **仓库架构防火墙（必须通过 `check:shared` 与 `check:architecture`）**
   - `src/v2/core/` 保持零 DOM、零 React、零 Three.js、零平台全局调用（禁止 `Date.now`、`Math.random`、`performance.now`、`structuredClone`、`crypto.*`）。
   - `src/v2/studio/` 严禁静态 runtime `import` `@sceneweave/render-three`、`three`、`packs/*` 或 `extensions/*`（只能 `import type` 或动态 `import()`）。
   - 跨逻辑包只能通过公开入口 `@sceneweave/*` 导入。
   - 禁止在 `studio/studio-showcases.ts` 之外的生产源码中硬编码任何精选示范场景名称（`tools/check-architecture.mjs` 强制拦截）。
3. **产品与隐私不变量**
   - **用户手动主导**：预设切换（`clay / draft / balanced / high`）与各项功能开关全部由用户手动控制并本机持久化，绝不自动替用户切换编辑/预览模式。
   - **不污染工程文档**：不修改 `WorldDocumentV2` 持久化 Schema 与 `environment.visuals3D` 语义；本机图形开关仅存浏览器偏好，导出图片/透视截图/UVTT/GLB/WorldKit 使用独立高精配置，不受编辑低画质或白模影响。
   - **受众隐私零退化**：所有模式（含 `clay`、`draft`、`simple`/`off` 介质）都在 `filterWorldForAudience()` 之后执行；跨楼层任意可见层存在玩家遮罩时强制禁止屏幕邻域采样、镜面反射与物理透射屏幕采样；切受众时彻底清理旧阴影、反射、缓存背景、异步烘焙结果与展示几何。

---

## 1. 冻结共识决策（D1–D8）与技术契约

| 编号 | 决策项 | 冻结结论 |
|---|---|---|
| **D1** | 共享契约位置 | 纯类型、预设常量、深层合并/差异计算、白名单校验与纯导出预设放 `src/v2/core/render-features.ts`（经 `@sceneweave/core` 公开导出，不入 `WorldDocumentV2`）；`isDirectForwardEligible()` 等引擎运行判定留在 `src/v2/render/three/`。 |
| **D2** | `draft` 默认值 | 阴影 `off`、局部光 `off`、空间介质 `simple`、水体 `flat`、5 项后处理全关、微表面/屋瓦/草地/悬边/水下装饰全关、岩体 `basic`、树木远景 `aggressive`、DPR 上限 `1`。普通与 `simple` 场景走 0-RT Direct Forward 直出屏幕，冷开禁止自动预建高精草地/生态/岩体 PBR。 |
| **D3** | `balanced` 默认值 | 空间介质 `simple`，**默认关闭 `postFx.colorGrading`**（保证中配主力默认也享直出低显存优势），允许用户手动开启调色或 `full` 介质；阴影 `low(1024)`、局部光 `low`、水体 `flat`、动态 `reduced`、微表面开、屋瓦/草地/水下装饰 `reduced`、悬边开、岩体 `standard`、DPR 上限 `1`。 |
| **D4** | 自动稳帧（`adaptiveFallback`） | 默认关闭（新用户与固定档位均默认 `false`）；用户手动开启后，允许在用户选定上限内向下降级并在卸压后逐步恢复至用户上限，**绝不反向开启用户关闭的特性**。 |
| **D5** | 首次使用与旧偏好迁移 | 新增本机键 `sceneweave-v2-render-profile`（新键优先、旧键回退、不删旧键、不持续双写）：新用户/损坏数据 → `balanced` + 自动稳帧关；旧 `auto` → `high` + 自动稳帧开；旧 `balanced` → `balanced` + 自动稳帧关；旧 `high` → `high` + 自动稳帧关。 |
| **D6** | 秒切与资源策略 | 切画质当帧立即应用可用特性，缺失高精资源（草地高密分块、悬边高密网格、岩体接触图集/天空遮蔽/自动 PBR）走后台按需补齐与原子替换；**禁止低配冷启动预建 `high` 上限缓冲**；降档时按预算回收超额缓存。 |
| **D7** | `simple / off` 玻璃与介质语义 | 保留单一结构框架，将普通玻璃、密封玻璃展示、静态裁剪海面拆为独立展示组：`simple` 显示静态挖孔海面 + 简化玻璃 + 渐变天空球 + 局部水轻量裁剪；`off` 隐藏海面与玻璃展示，保留结构框架、空间查询、拾取与编辑。 |
| **D8** | 截图与导出独立性 | 正交 PNG、透视截图、UVTT、GLB、WorldKit 统一采用独立高精导出配置（固定时刻/相机/分辨率，保留显式选择的创作画风与标签，严格隔离编辑降级、白模与 `?clay=1` 调试入口，保留受众与 revision 双校验）。 |

### 1.1 四态数据流（冻结）

```text
RenderProfilePreference (本机偏好: preset + overrides + adaptiveFallback)
        ↓ 预设深层合并 + 白名单校验（core/render-features.ts）
RequestedRenderFeatures (用户期望的上限配置)
        ↓ 用途、硬件与隐私约束（quality-governor.ts）
EffectiveRenderFeatures (当帧只读生效配置)
        ↓ 结合交互与可选稳帧预算、资源就绪态和可见内容（effect-frame.ts、render-pipeline.ts）
RenderFramePlan (实际执行路径: clay / directForward / composedHDR + Pass 列表 + RT 生命周期)
```

### 1.2 核心契约补充约束

- **白模独占**：`clay` 由预设决定，不开放普通 `overrides.clay`；白模下允许调整阴影与分辨率等有效项，退出白模恢复切换前的非白模配置。
- **完整细节字段**：`detail` 包含 `surfaceShader`、`roofTiles`、`grass`、`edgeFoliage`、`treeOverview`、`waterDecorations`、`rockDetail`、`resolutionCap`；`postFx` 包含 `ao`、`volumetrics`、`bloom`、`dof`、`colorGrading` 5 项（深层合并，只读输出）。
- **四档预设表（已冻结）**：

| 特性 | `clay` | `draft` | `balanced` | `high` |
|---|---|---|---|---|
| `motion` | `off` | `off` | `reduced` | `full` |
| `shadows` | `low` (1024) | `off` (0) | `low` (1024) | `high` (2048) |
| `localLights` | `off` | `off` | `low` (12 / 16) | `full` (24 / 32) |
| `waterOptics` | `flat` | `flat` | `flat` | `full` |
| `worldMedium` | `off` | `simple` | `simple` | `full` |
| `postFx` (ao / vol / bloom / dof / grade) | 全关 | 全关 | 全关 | 全开 |
| `detail.surfaceShader` | `false` | `false` | `true` | `true` |
| `detail.roofTiles` | `off` | `off` | `reduced` | `full` |
| `detail.grass` | `off` | `off` | `reduced` | `full` |
| `detail.edgeFoliage` | `false` | `false` | `true` | `true` |
| `detail.treeOverview` | `standard`（白模专用代理） | `aggressive` | `standard` | `standard` |
| `detail.waterDecorations` | `off` | `off` | `reduced` | `full` |
| `detail.rockDetail` | `basic` | `basic` | `standard` | `full` |
| `detail.resolutionCap` | `1` | `1` | `1` | `2` |

- **三时间轴分离**：拆分为**交互时钟**（持续驱动相机、拖拽降级尾窗口、编辑反馈、稳帧采样）、**模拟时钟**（`motion=off` 时冻结草木/水流/粒子/物件动画）、**导出时钟**（固定时刻）。
- **向后兼容**：保留 `setQuality` / `getQuality` / `setAutomaticQuality` / `setClayInspectionMode` / `prepareSettings` 薄适配层，新增 `setRenderProfile` / `getRenderProfile` / `getEffectiveRenderFeatures`。

---

## 2. 实施落点与复验

| 阶段 | 实现范围 | 复验重点 |
|---|---|---|
| Phase 0 | 固定安装计数、启动计时、显存估算和浏览器采样口径。保留普通、水景、四份空间样板和带遮罩夹具。 | 在相同视窗、像素密度、机位和受众下分别记录启动、首个有效帧与后台完成。旧生产包只作参考，不将不同预设间的差值当作同档加速比。 |
| Phase 1 | `core/render-features.ts`、`viewport-preferences.ts`、`quality-governor.ts` 和 `effect-frame.ts` 接入手动上限、可选稳帧、三条时间轴与灯光预算。 | 契约、偏好迁移、错误输入、交互尾窗、稳帧降级与恢复、局部灯容量和阴影资源。 |
| Phase 2A | 物件、树冠、地表、草地、悬边、屋瓦、水面与水下装饰在稳定视图上按需切换。 | 验证冷开不预建高密数据，升降档保持原节点，拾取、合批和回访楼层在同一受众内有效。 |
| Phase 2B | `rock-bake`、`rock-mass-render`、`rock-contact-atlas` 与 `rock-pbr` 管理局部烘焙、几何预算、天空遮蔽及纹理生命周期。 | 核对几何原子替换、过期任务取消、跨分辨率绑定、原始作者贴图和自动纹理请求。 |
| Phase 3 | `WorldMedium`、`PostProcessStack`、`SceneVisualPass` 分担介质几何、可选效果与统一深度合成。 | 覆盖三档介质、独立后处理、直出回收、跨层反射折射、材质回调和 WebGL 运行错误。 |
| Phase 4 | `RenderPipeline` 负责路径与目标，`WorldSceneAssembler` 负责装配。Studio 两入口共用画质控件，正交俯视与高精导出各自选择配置。 | [浏览器用例](../tests/render-profiles.spec.ts)检查热切、单项、隐私和同机位导出。普通编辑、受众切换和导出修订校验继续使用原有边界。 |

开发过程的测量与日志放在忽略目录 `work/`。不在仓库中维护按日期追加的验收记录。

---

## 3. 冻结技术验收标准

1. **静态与构建门禁**：`npm run check:shared`、`npm run check:architecture`、`npm run typecheck`、`npm run lint`、`npm run build` 全部通过（首页首屏无 Three.js 静态渗入）。
2. **零重建与低配显存量化断言**：
   - 纯画质切换满足 **`Δinstallations === 0`** 且场景根节点、相机、楼层、选中态、撤销栈与 `WorldDocumentV2` 序列化不变；
   - 默认透视 `draft` 模式下满足 **`directForward === true`**、**`targetBytes === 0`**、**`shadowBytes === 0`**、关闭的独立 Pass Draw Call 为 `0`、冷开无非必要自动高精岩材请求；
   - 性能指标分别记录**即时响应、首个有效新配置帧、后台细节完成**三段时间。
3. **隐私与导出阻断标准**：
   - 四档画质、三种介质及导出均严格基于 `filterWorldForAudience()`；带玩家遮罩视图（含跨楼层）在所有模式下禁止受限邻域采样与反射，`clay` 保持不透明玩家遮罩；
   - 同一相机/时刻/分辨率下，从 `clay / draft / balanced / high` 发起的高精 PNG / 透视截图 / UVTT / GLB 与 WorldKit 静态模型应一致。比较包内实际内容，忽略 ZIP 封装时间。
4. **指标边界**：自管目标、正交额外目标、太阳阴影和活动岩材分别计量。浏览器和 Three 内部缓冲需借助设备工具测量。软件 WebGL 用于验证行为，真机表现与外部软件导入另行签收。
