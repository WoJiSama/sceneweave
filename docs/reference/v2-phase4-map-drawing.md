# 四期规格：地图绘制基本盘重装升级（Wave J1 / J2 / J3）

> 确立于用户 `/grill-me` 决策：暂停继续堆叠跑团运行时/过场扩展（现有 5 套扩展保持默认状态不变），将 100% 研发资源集中到**地图绘制与画布直接塑形基本盘**，把 Sceneweave 2D 主绘 + 3D 实时同步的制图体验做到顺手、精准、可靠。

## 一、已拍板的核心产品与架构决策

1. **核心突破口（自由绘制 + 画布直接塑形 + 撒点笔刷）**
   - 打破旧版房间 / 地形 / 水域 / 遮罩只能拖矩形的限制，统一支持 **矩形 + 逐点多边形 + 自由手绘平滑套索** 三种绘制子模式；墙体支持 **单段墙 + 连续折线墙（带端点吸附）**；道路 / 桥梁 / 楼梯 / 坡道支持 **逐点折线 + 自由平滑路径**。
   - 选中任意地图实体即可直接在 2D 画布上塑形：顶点拖拽、边中点插入顶点、顶点右键/Delete 删除、整体拖动平移、独立墙端点拖拽、门窗沿墙拖动与改宽、物件画布旋转手柄与四角等比缩放手柄。
   - 同期纳入 **物件撒点笔刷**（一笔拖出树林、灌木、草丛、花簇、碎石或箱桶，按笔刷半径、间距、随机旋转与缩放抖动生成，单步原子撤销）。
   - 软边像素级地表混合笔刷留待下一期，本轮保持清晰矢量/多边形几何与 3D 实时同步。

2. **智能拓扑重算（房间改形不破坏邻居、尽量保住门窗）**
   - 拖动房间顶点或平移房间时，仅重塑当前房间多边形并重新执行共享墙拆分/合并，不联动扭曲邻居房间；原有重合墙段上的门窗按世界坐标重新吸附保留；独立墙段拖端点时对其上门窗执行合法夹紧。
   - 自交多边形、退化面积或跨层非法坐标必须被内核拒绝，保证撤回栈与文档校验零脏状态。

3. **2D 精准主绘 + 3D 实时无穿帮同步**
   - 2D 画布（及联动分屏左侧）为全功能主战场；3D 视口维持实时同步渲染与轻量点选，重点通过单元测试和实机 E2E 验证异形多边形房间（L 形 / 八边形 / 斜墙）、改形共墙、自由手绘水域/地形与撒点林地在 3D 中屋顶、墙基、门窗均无穿帮，且首页与 2D 继续保持零 Three.js 下载。

4. **专业工作台布局升级**
   - 桌面端新增 **左侧竖排绘图工具条**（选择、房间、墙体、门窗、地形/水域、路径、地形雕塑、物件/撒点、灯光/遮罩/注记一键切换，配单键快捷键）+ **画布上方紧凑上下文子工具条**（当前工具的矩形/多边形/手绘切换、吸附网格档位 `1000mm / 500mm / 250mm / 自由`、撒点密度与半径等）。
   - 右侧 300px 浮动抽屉保持属性检查器、素材库、氛围、图层、保密与扩展面板（5 套扩展维持现有默认开启状态不动）。
   - 移动端（`390×844`）与平板（`820×1180`）下工具条紧凑不产生横向溢出，不遮挡画布核心编辑区。

---

## 二、分波次架构与模块分工

严格遵守四层依赖防火墙（`npm run check:shared` + `npm run check:architecture`）与世界坐标整数毫米约定。

### Wave J1 — L1 核心几何、拓扑编辑与撒点纯算法（`@sceneweave/core`）

- **新增零 DOM 纯模块 `src/v2/core/drawing.ts`**（通过 `src/v2/core/index.ts` 导出）：
  - `isSimplePolygonMm(polygon: readonly PointMm[]): boolean` — 检测自交边、重复邻点、退化面积（`>= 3` 点且无边相交）。
  - `polygonAreaMm2(polygon: readonly PointMm[]): number`、`polylineLengthMm(points: readonly PointMm[]): number`、`constrainAnglePointMm(anchor: PointMm, raw: PointMm, stepDeg?: number): PointMm`（支持 `Shift` 0°/45°/90° 正交角锁）。
  - `simplifyPolylineMm(points: readonly PointMm[], toleranceMm?: number): PointMm[]`（Ramer-Douglas-Peucker 整数毫米抽稀）。
  - `smoothPolygonChaikinMm(points: readonly PointMm[], iterations?: number): PointMm[]` 与 `smoothPolylineChaikinMm(points: readonly PointMm[], iterations?: number): PointMm[]`（Chaikin 切角平滑 + 去重取整 + 简单多边形兜底）。
  - `simplifyAndSmoothPolygonMm(raw: readonly PointMm[], opts?: { toleranceMm?: number; smoothIterations?: number; maxPoints?: number }): PointMm[]` 与 `simplifyAndSmoothPolylineMm(...)` — 供自由手绘房间/地形/水域/遮罩/路径统一使用。
  - `generateScatterPointsMm(stroke: readonly PointMm[], opts: { radiusMm: number; spacingMm: number; seed: number; maxCount?: number; existingPointsMm?: readonly PointMm[]; minClearanceMm?: number }): Array<{ positionMm: PointMm; rotationDeg: number; scale: number; variantIndex: number }>` — 确定性种子撒点分布，保证最小间距、不堆叠。
- **扩展 `src/v2/core/topology.ts` 与 `src/v2/core/commands.ts`**：
  - `reshapeRoomWithSharedWalls(doc, roomId, polygonMm, reservedIds)`：校验非自交简单多边形、暂存原房间独占墙门窗及墙体样式、解除旧房间拓扑、按新多边形重算共享墙与建筑归属、将仍落在共线有效墙段内的门窗通过 `clampOpeningOnWall` 恢复，若 GM 秘密房间缩容则对跌出房间的原私密物件保持 GM 隐私。
  - `WorldStore.reshapeRoom(roomId, polygonMm)`、`WorldStore.moveRoom(roomId, deltaMm)`、`WorldStore.addWallChain(input)`（连续点数组原子生成多段墙，单步撤销）、`WorldStore.updateWallGeometry(wallId, patch: { startMm?: PointMm; endMm?: PointMm })`（自动按比例夹紧墙上门窗或拒绝会压垮门窗的过短墙段）、`WorldStore.moveWall(wallId, deltaMm)`、`WorldStore.moveTerrainArea(id, deltaMm)`、`WorldStore.movePath(id, deltaMm)`、`WorldStore.movePrivacyMask(id, deltaMm)`、`WorldStore.addPropsBatch(inputs)`（一次撤销撒点整笔）。
  - 全套单元测试补充到 `src/v2/core/drawing.test.ts` 与 `src/v2/core/commands-edit.test.ts`。

### Wave J2 — Canvas2D 自由绘制、全实体手柄、精度标尺与撒点笔刷（`@sceneweave/render-canvas2d`）

- **工具类型与配置扩展（`src/v2/render/canvas2d/editor2d.ts`、`renderer2d.ts`、`index.ts`）**：
  - 新增 `DrawShapeMode = 'rect' | 'polygon' | 'freehand'`、`SnapStepMm = 0 | 250 | 500 | 1000`、`WallDrawMode = 'single' | 'chain'`、`PropScatterConfig2D`（类别池/模板、半径、间距、随机旋转、缩放范围），以及 `Tool2D` 新增 `'prop-scatter'`。
  - **自由绘制**：
    - `room` / `terrain` / `water` / `mask` 均支持 `rect`（拖拽矩形）、`polygon`（逐点点击，点起点高亮闭合 / 双击 / Enter 完成，Backspace 退点，Esc 取消）、`freehand`（按住拖动轨迹，松手经 `simplifyAndSmoothPolygonMm` 闭合生成）。
    - `wall` 支持单段拖拽与 `chain` 连续折线墙（靠近已有墙端点自动吸附，双击 / Enter / Esc 结束整串，单步原子提交）。
    - `road` / `bridge` / `stairs` / `ramp` 支持 `polygon`（逐点折线）与 `freehand`（拖动平滑曲线）。
  - **全实体画布直接塑形手柄（`select` 模式）**：
    - 选中 **房间 / 地形 / 水域 / 隐私遮罩**：显示顶点圆形手柄 + 每条边中点菱形「+」插点手柄；拖动顶点实时预览改形，松手提交单步撤销；拖动中点自动插入新顶点；顶点右键或选中顶点按 `Delete`/`Backspace` 删除（最少保留 3 顶点）；拖动实体内部整体平移。
    - 选中 **墙体**：显示两端点手柄（支持端点磁吸与 Shift 45°/90° 锁定），拖墙身整体平移。
    - 选中 **门 / 窗**：拖动主体沿宿主墙滑动；拖动两侧边手柄调整门窗宽度。
    - 选中 **路径（道路/桥梁/楼梯/坡道）**：显示全部折点手柄 + 边中点插点手柄 + 右键/Delete 删点（最少保留 2 点）+ 整体平移。
    - 选中 **单个物件**：显示外框选区、上方旋转手柄（带 15° Shift 吸附）、四角等比缩放手柄（限制 `0.25×`～`4×`）。
  - **制图精度与实时标尺 HUD**：
    - 支持 `snapMm: 0 | 250 | 500 | 1000` 可配置网格吸附与对应网格线显示；`Shift` 键触发 45°/90° 角度约束；绘制或拖动手柄时在光标附近以轻盈深色胶囊显示实时尺寸（墙长/边长 `m`、矩形 `W × H m`、多边形面积 `m²`、旋转角度 `°`、缩放倍率 `×`）。
  - **物件撒点笔刷（`prop-scatter`）**：
    - 拖动笔刷时在光标下显示笔刷圆环与实时幽灵预览点位（调用 `generateScatterPointsMm` 避免与已有物件重叠），松手通过 `onScatterProps` 一次性原子提交单步撤销。
  - 全部交互与渲染逻辑补充单测到 `src/v2/render/canvas2d/canvas2d.test.ts`。

### Wave J3 — 左侧工具条、上下文子工具条、3D 异形校验与全端 E2E（`@sceneweave/studio` + `@sceneweave/render-three` + `tests/`）

- **工坊 UI 重构（`src/v2/studio/StudioWorkspace.tsx`、`studio.css`）**：
  - 桌面端新增 **左侧竖排绘图工具条**（`<nav aria-label="绘图工具">`）：选择(`V`)、房间(`R`)、墙体(`W`)、门/窗(`D`)、地形/水域(`G`)、路径(`P`)、地形雕塑(`T`)、物件/撒点(`B`)、灯光/遮罩/注记(`L`)；保留清晰的激活态与 hover/aria-label 提示；与右侧检查器智能联动（点选某类工具时自动展开对应属性项，且保留顶部/右侧所有既有可访问性按钮名称或平滑兼容）。
  - 画布左上（工具条右侧）新增紧凑 **上下文子工具条**（`<div role="toolbar" aria-label="绘制选项">`）：
    - 针对房间/地形/水域/遮罩显示 `矩形 | 多边形 | 手绘`；针对墙体显示 `单段 | 连续墙`；针对路径显示 `折线 | 手绘`；针对物件显示 `单点印章 | 撒点笔刷`（含预设树林/草丛/碎石/营地撒点快捷池、笔刷半径与间距滑块）；
    - 常驻紧凑 **吸附切换**（`1m / 0.5m / 0.25m / 自由`）与当前操作提示。
  - 响应式：`< 960px` 移动端/平板自动将左侧工具条折叠为单行顶部/底部可滑胶囊或收起按钮，确保 `390×844` / `820×1180` 零横向溢出、不压画布。
- **3D 异形与改形校验（`src/v2/render/three/three-engine.test.ts`）**：
  - 覆盖 L 形 / 八边形 / 自由手绘多边形房间在 `gable`/`hip`/`flat` 屋顶、共享墙改形后门窗开孔、自由手绘湖泊与道路、大批量撒点树林在 3D 中的完整构建与无 NaN / 无穿帮断言。
- **端到端测试与 CI 稳健性（`tests/studio-v1.spec.ts`）**：
  - 新增 Phase 4 E2E 用例：验证左侧工具条切换、多边形房间 + 自由手绘水域绘制、画布顶点拖拽改形（含共享墙与单步撤销）、门窗沿墙拖动、物件旋转/缩放手柄、物件撒点笔刷单步撤销、3D 实时渲染同步及首页/2D 零 Three.js 下载、390px/820px/1280px 零溢出。
  - 同步排查并加固 CI 生产 E2E 在 Linux SwiftShader 下的耗时与稳定性。

---

## 三、验收标准

- `npm run check:shared`（零 DOM 双内核：`core` 含 `drawing.ts` + `terrain`）、`npm run check:architecture`、`npm run lint`、`npm test`、`npm run test:mcp`、`npm run build` 全绿。
- 生产构建 Chromium 全量 E2E + Firefox/WebKit 冒烟通过。
- 主代理实机截图核验：多边形房间 + 自由手绘水域 + 顶点手柄 + 撒点林地（2D & 3D 分屏/全景）以及 1280px 桌面 / 390px 手机端新左侧工具条排版。
