# Sceneweave 质感跃迁、高阶复用与全端生态规格（Wave C / D / E）

本文记录经产品评审与模型分工确认后的三波演进规格，遵循统一 2D+3D 微内核防火墙与零泄漏原则。

## Wave C：视觉质感跃迁 + 工程收口
1. **2D/3D 地形柔化 + 实体楼梯/坡道 + 多楼层 3D 叠层透视**（`gpt-6.2-astra` max）：
   - `PathV2` 扩展 `kind: 'road' | 'bridge' | 'stairs' | 'ramp'`，新增可选 `fromElevationMm`、`toElevationMm`、`stepCount`、`railing`。
   - 2D 渲染（`renderer2d.ts`）：草地/岩石/地表边缘柔和羽化、双层浅水渐变晕环与水岸轻波纹、实体楼梯踏步线与升坡方向箭头。
   - 3D 渲染（`terrain.ts`、`architecture.ts`、`engine.ts`）：高程地块柔和倾斜坡面裙边、浅水岸边半透明过渡、实体阶梯踏面/斜坡体与可选扶手；新增「多楼层 3D 叠层透视」模式（下层实景 + 当前层高亮 + 上层半透明淡化，**逐层独立执行 `filterWorldForAudience`**，绝不泄漏秘密楼层或暗室）。
2. **16 件原创 MIT 低模 `.glb` 主角模型包 + `manifest` 懒加载**（`gpt-6.2-sol` max）：
   - 离线脚本 `tools/build-hero-models.mjs` 生成 16 件多材质风格化低模 `.glb` 至 `public/assets/models/` 及 `public/assets/models/manifest.json`（均采用 MIT 许可，方便后续随时替换为外部 CC0 `.glb`）。
   - `prop-adapter.ts` 按需懒加载内置模型（带缓存与离线/缺失时无缝程序化回退）。
3. **工程小尾巴 + 2 处实用加固**（`gpt-6.2-sol` max）：
   - `vite.config.ts` 拆分 vendor chunk，消除 `> 500 kB` 构建告警。
   - `uvtt-exporter.ts` 支持 Foundry Universal Battlemap Importer 的 `ARGB` 灯光色值（默认兼容 Foundry `ARGB`，可配置 `colorFormat: 'argb' | 'rgba'`）。
   - `ai/protocol.ts` 增加温和 LLM 容错归一化（浮点坐标自动四舍五入为整数 mm，轻微越界门洞偏移自动钳位到墙内）。
   - `.github/workflows/deploy.yml` 补充 Firefox 与 WebKit 生产预览核心回归。

## Wave D：高阶编辑与复用生态
1. **独立用户图层 + 物件自定义 VTT 视线遮挡线**（`gpt-6.2-astra` max）：
   - `WorldDocumentV2` 扩展可选 `layers?: UserLayerV2[]`（`id, name, order, visible, locked`）及实体可选 `layerId?: Id`。编辑锁定阻止移动/删除；图层显隐严格限定为**主持人编辑分组视图辅助，绝不替代 `visibility: 'gm'` 与玩家保密遮罩**。
   - `PropV2` 扩展可选 `sightlineSegmentsMm?: [PointMm, PointMm][]`（物件局部毫米坐标，随移动/旋转/缩放/模板变换同步更新），支持常用遮挡物一键默认生成与 2D 手绘编辑，导出 UVTT 时写入 `objects_line_of_sight`（严格遵循玩家过滤）。
2. **跨工程房间/布景模板库**（`gpt-6.2-sol` max）：
   - 独立 IndexedDB 存储 `src/v2/storage/template-library.ts`（含内存回退），支持保存「多选摆件/灯光组合」与「整间含门窗/家具的房间」，跨工程盖章放置支持 90° 旋转、自动分配新 ID、通过 `addRoomWithSharedWalls` 融入共墙拓扑、单步撤销，以及独立 `.sceneweave-templates.zip` 安全备份恢复。

## Wave E：3 套垂直题材 `ThemePack` + 移动端触控与大场景性能实测
1. **3 套零侵入新主题包**（`gpt-6.2-sol` max 并行）：
   - `src/v2/packs/cthulhu-investigation/`（克苏鲁调查：1920s 煤气灯浓雾、胡桃木/旧墙纸 PBR 与调查专属 3D 物件）
   - `src/v2/packs/modern-urban/`（现代都市：昼夜街灯氛围、柏油/混凝土/办公地砖 PBR 与都市专属 3D 物件）
   - `src/v2/packs/ocean-archipelago/`（远洋海岛：热带晴空/海雾、白沙/礁岩/木甲板 PBR 与航海海岛专属 3D 物件）
   - 全部接入 3 类程序化生成器与工坊切换/新建入口；首页精选保持 4 张主卡不臃肿。
2. **移动端/平板触控 + 3D 性能优化与真机实测**（`gpt-6.2-astra` max + `gpt-6.2-sol` max）：
   - 2D 画布 Pointer Events 双指捏合缩放与双指平移，3D 确认 `touch-action: none` 与双指交互；`< 900px` 窄屏切换底部可收起抽屉，补齐 `390×844` 与 `820×1180` Playwright 回归。
   - 3D 引擎补上同材质/重复件共享优化与「高画质 / 流畅」运行档开关；编写 `tools/perf-benchmark.mjs` 实测 500 与 2,000 物件的 2D/3D 帧时间（p50/p95）、Draw Calls、Geometry/Texture 计数与 JS 堆内存。
