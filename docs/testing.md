# 检查方法

按改动范围选择对应检查，并如实记录实际通过、失败或未运行的项目。

<a id="checks"></a>
## 常规检查入口

| 检查目的 | 命令 | 说明 |
|---|---|---|
| 双内核无 DOM 边界 | `npm run check:shared` | 独立编译 `src/v2/core` + `src/v2/terrain` 并在屏蔽 DOM 的纯 Node ESM 中运行命令、过滤、高度场、碰撞盒与校验冒烟 |
| 逻辑包单入口防火墙 | `npm run check:architecture` | AST 校验全部 `@sceneweave/*` 逻辑包单入口边界、零插件互引、零 `model.ts` DOM 依赖与零 Studio 静载 Three.js |
| 代码规范 | `npm run lint` | ESLint 检查 `src/` 与 `tests/` |
| 单元测试 | `npm test` | Vitest 全仓单测。绘制回归覆盖自由绘制、拓扑改形、2D 手柄与撒点、触控和异形屋顶。 |
| 本机 MCP 测试 | `npm run test:mcp` | Node test runner 验证 stdio JSON-RPC 2.0 协议、受众隐私过滤与工作区路径隔离 |
| 类型与生产构建 | `npm run typecheck` / `npm run build` | TypeScript 全量检查与 Vite 生产分包构建（`base: /sceneweave/`） |
| 首页精选工程 | `npm run showcases:build -- --check` | 只在内存重建四份 ZIP 并比对发布文件。核对素材、编辑撤销、两种受众的机位和抵达点、飞瀑、围护体通行、暗门遮罩和叠洞。生产 E2E 另验首页 3 个 JS/CSS 响应合计低于 115 KiB gzip、相对 110,867 字节基线增量低于 819 字节，四张缩略图合计低于 180,000 字节。 [首页 E2E](../tests/studio-home.spec.ts) |
| 打开卡顿 | `npm run bench:opening` | 空闲时串行冷开四张精选地图的 2D 和 3D。设置 `SCENEWEAVE_DIST` 与可选的 `SCENEWEAVE_BASELINE_DIST` 指向两个生产构建，交替测量三轮。记录从点击到首次可操作和完整就绪的时间、最长主线程任务、最大帧间隔，3D 另计视口出现到可以转镜的等待。简化场景只计转镜，完整帧还需核对楼层数、物件数和安装次数。结果写入 `work/opening-bench/`。加 `-- --budget` 逐图逐轮检查各耗时是否都降至对应基线的十分之一。 |
| 立体地形 | `npm test -- src/v2/terrain` · `npm run test:e2e:production -- tests/escarpment-editor.spec.ts tests/spatial-world.spec.ts` | 检查岩体几何、浮岛岩壳与浏览器空间编辑。 [回归覆盖](#立体地形回归) |
| 精选实机基准 | `npm run bench:showcases -- --budget` · `npm run check:showcase-glb` | 生产构建后分别设 `SCENEWEAVE_E2E_GPU=d3d11` 和 `vulkan`。High 首机位每图 3 轮各 120 帧，记录调用与三角面中位数、帧时间 P95、刷新峰值、冷开与机位切换。紧凑 GLB 须低于 25 MB 并可重读。 |
| 开发环境 E2E | `npm run test:e2e` | Playwright 在开发服并行检查地图和棋子工坊。支持 `SCENEWEAVE_E2E_WORKERS` 覆盖并发数，本机自动启用硬件 ANGLE（可用 `SCENEWEAVE_E2E_GPU=off` 回退软件渲染）。 [起稿和扩图](../tests/map-start.spec.ts) · [地图场景](../tests/studio-v1.spec.ts) · [棋子场景](../tests/miniature-workshop.spec.ts) |
| 生产构建 E2E | `npm run test:e2e:production` | 使用 `dist/` 的 `/sceneweave/` 预览全并行回归。设置 `SCENEWEAVE_CROSS_BROWSER=1` 可启用 Firefox 与 WebKit。 |
| 编辑响应与卡顿 | `npm run build` 后单独运行 `npm run bench:edit` | 在 1440 × 900、像素比 1 的生产页面，以侧栏布局执行三轮真实键鼠操作，结果写入 `work/edit-latency.json`。任何动作的最长停顿超过 100 毫秒即失败。可用 `SCENEWEAVE_BENCH_OUTPUT` 为编辑、冷开和精选基准分别指定输出目录，路径相对 `tools/`，以 `/` 结尾。 [基准脚本](../tools/edit-latency.mjs) |
| 大场景性能 | `npm run bench:perf` 或 `npm run bench:perf -- --sustained` | 先完成生产构建，再比较 500 与 2,000 件物件在各视图和画质下的帧率、绘制调用与内存。长测额外采集 2,000 件流畅模式下连续转动的 1,440 帧。 [基准脚本](../tools/perf-benchmark.mjs) |
| 智能画质逐档对照 | 生产构建后单独运行 `npm run bench:spatial -- --throughput` | 关闭帧率限制，以固定外景对照原画质、降 2 档、降 4 档和恢复后各 300 帧。每段均先撤去额外压力并预热 28 帧。均值包含尾帧的 GPU 等待时间。帧间隔、绘制量和离屏缓冲占用写入 `work/spatial-bench/throughput-<后端>.json`。对照需要设备能维持原画质，低配设备的自动调节用下方 `--pressure` 测量。 |
| 空间组合与智能画质 | `npm run build` 后单独运行 `npm run bench:spatial -- --pressure` | 导入 112 × 92 米双层工程，测 2D 打开和 3D 就绪时间、三个机位的帧时间分位数、绘制调用、缓冲占用、加压降档和卸压恢复。在 3D 改围护体和洞腔，或从 2D 改洞后切回原 3D 视图，最长帧间隔超过 100 毫秒即失败。完整更新耗时单独记录。报告、截图和可直接在工坊打开的 `spatial-benchmark.sceneweave2.zip` 写入 `work/spatial-bench/`，复测前另存。可设置 `SCENEWEAVE_E2E_GPU=d3d11` 或 `vulkan` 切换后端，`SCENEWEAVE_DPR=2` 测试高像素密度屏幕，`SCENEWEAVE_CPU_RATE=4` 模拟浏览器 CPU 限速。限速测试在编辑结束后另测解除 CPU 限制和额外负载后的恢复情况，仍需单独实测低功耗显卡。 [基准脚本](../tools/spatial-benchmark.mjs) |
| 2D 局部编辑 | `node tools/viewport-benchmark.mjs` | 本机 Chromium 开发版分别在 2,000 与 50,000 件场景采样三轮。比较首次绘制、平移缩放的 CPU 提交耗时、点击命中与 10 × 8 米出图解码请求数。报告保存在 `work/viewport-benchmark-report.json`，显示帧率另用整图基准测量。 |

CI 先用 `npm run assets:sync -- --ci` 校验并同步素材，再对生产构建自动发现的全部 Chromium 用例做 10 路分片回归。Firefox 和 WebKit 冒烟验证首页、示范工程、目录搜索、2D 绘房与存档。`main` 通过验证后将 `dist/` 发布到 GitHub Pages。 [CI 工作流](../.github/workflows/deploy.yml)

依赖固定侧栏、画布坐标和完整属性面板的浏览器用例通过 `useSidebarLayout()` 选用「侧栏」。默认「悬浮」布局、快捷属性和布局切换由工作区交互用例覆盖。 [浏览器测试辅助函数](../tests/home-actions.ts) · [工作区交互](../tests/map-editor-ux.spec.ts)

Chromium 在 CI 使用软件 WebGL 时，每个分片默认用一个工作进程，避免多个 3D 视口争用 CPU。绘制时使用 0.5 像素比，仍按原 CSS 视口尺寸检查布局和交互。连续调光、预设重载和多次切换水景的测试单独设置总时限，单次操作限时 60 秒，检查画面前需等待 3D 画布显示。 [测试配置](../tests/production-playwright.config.ts) · [画布检查](../tests/home-actions.ts)

**编辑延迟复测**时关闭其他图形负载。脚本覆盖空白室内外、溪岸、旅舍、其他主题、500 和 2,000 件物件、万棵林地、九片相交水域、批量填充、扩图、叠层以及动画和材质扩展。可用 `SCENEWEAVE_SCENES=river,bank` 选场景，`SCENEWEAVE_ROUNDS=1` 选轮数，`SCENEWEAVE_BROWSER_CHANNEL=chrome` 选本机 Chrome。Windows 默认用 Playwright Chromium 的 Vulkan 后端。

每次操作记录所有按键、连点和拖动采样到下一帧的时间，另测 3D 帧号更新、最长帧间隔和主线程长任务。每次至少观察 350 毫秒，等细化结束后再观察八帧。首次切入、切换受众和更换楼层时仍可编辑平面，3D 首帧等待单列，期间的页面停顿仍计入 100 毫秒上限。`first3D` 记录提交操作后首次观察到 3D 帧号更新的时间，`refined` 记录最后一段细化结束的时间，`settled3D` 还要求沙盘已显示、解除准备状态并提交新帧，避免把过渡中平面图绘制结束当成沙盘就绪。浏览器帧回调只能估计提交时间，屏幕实际显示和跨设备表现需另测。

**3D 帧率复测**时关闭其他图形负载。默认窗口为 1280 × 800、像素比 1，可用 `--viewport=1920x1080` 更改窗口。记录显卡、实际绘图缓冲尺寸、三角形和绘制调用数。预热 10 帧后默认采样 60 帧，3D 用默认中键转镜并核对方位角变化，`--pan` 改用左键平移。每帧检查 WebGL 帧号递增且有实际绘制。首次加载、切换画质和细化等待另计。

运行 `npm run bench:perf -- --compare --uncapped --idle --river --waterside`，对 500 件、2,000 件、万树、溪岸全景和水岸近景分别采样两种画质，每种动作三轮，每轮 600 帧。也可传入 `--map=work/样板.json` 单独测工程蓝图。转镜、平移和静止各自按总帧数除以总时间汇总，计入末尾 GPU 等待，记录快显帧、背景复用帧、P95、P99 和超过 6.67 毫秒的帧数。平均 150 FPS 对应约 6.67 毫秒一帧。解除限帧只测渲染吞吐，实际显示还受刷新率限制。去掉 `--uncapped` 复测普通刷新。原始数据写入 `work/perf-benchmark-report.json`，复测前另存上轮结果。

## 立体地形回归

- G01–G04 核对垂直、倒悬、内退和连续变倾角崖壁的剖面、射线、支撑与接缝。G05–G07 核对拱洞开口、岩檐上下落脚和海水交界。 [崖壁几何](../src/v2/terrain/escarpment.test.ts)
- G08–G11 核对月牙形与窄颈分瓣、带孔轮廓、矿道穿底及岛缘悬挑。G12 核对玩家场景滤除私有岩体后的轮廓、剖面、网格与射线。 [岩壳轮廓](../src/v2/terrain/floating-shell.test.ts) · [矿道穿底](../src/v2/terrain/floating-shell-geology.test.ts) · [岛缘悬挑与隐私](../src/v2/terrain/escarpment.test.ts)
- 渲染单测检查岩面折痕与 GLB 回读、岛缘垂藤的分簇留白和避让、短距石基的 600 毫米边界和网格与碰撞一致性，以及低云随不透明表面深度渐退。 [岩材](../src/v2/render/three/rock-surface.test.ts) · [垂藤](../src/v2/render/three/hanging-roots.test.ts) · [石基](../src/v2/render/three/terrain-paths.test.ts) · [低云](../src/v2/render/three/medium.test.ts)
- 生产 E2E 检查画线成崖、种子写入、旧工程回读、2D/3D 手柄与撤销，以及洞腔、围护体、跨层机位和玩家导出。 [崖壁编辑](../tests/escarpment-editor.spec.ts) · [空间组合](../tests/spatial-world.spec.ts)

<a id="inn-check"></a>
## 从河畔旅店到王城的制图验收

**首次使用计时**从首页「新建地图」开始，分别记录下载可用的玩家图、打开同一张图的 3D 场景两个时点。空白与底图两条路线分别由首次使用者完成，提供 [旅店目标图](product-vision.md#inn)，不预先演示操作。记录起稿方式、是否启用练习、是否按图放置、误操作和求助步骤。示范底图已经校准，验证自行校准时需使用普通文件导入。自动化运行耗时不能代替这项测试。

| 操作 | 验收要点 |
|---|---|
| [起稿与扩图](../tests/map-start.spec.ts) | 预览底图，比较默认适配、已知宽度、采用或修正方格建议。画 12 × 8 米旅店，越过东墙加马厩，撤销一次恢复内容与范围，重做后框选旅店交付，原图仍有马厩。 |
| [旅店与玩家图](../tests/map-inn.spec.ts) | 用宽屏空白和窄屏示范底图分别练习，检查撤销、重做、退出、重开和原图存档。检查公开共墙门窗、修改门宽、设库房和暗门、整套摆放家具。给秘密库房加货物前后比较玩家 PNG 字节。框选、取消、恢复全层，核对已存区域名仅主持人可见。 |
| [底图与比例](../tests/map-scale.spec.ts) | 对无格图两点定距，对带格图框选已知格数。改格距、拖原点、向左上扩图并重开，比较原图坐标。每格 1.5 米、原点在左上时，12 × 8 米可仅在导出时补成 8 × 6 格。 |
| [吸附与改形](../src/v2/render/canvas2d/canvas2d.test.ts) | 在不同缩放下比较端点、边线、格点和绕过吸附的预览与实际落点。改形、移动成组家具并撤销，核对 [共墙门窗、屋顶和墙基](../src/v2/render/three/room-edit.test.ts)。 |
| [联动与恢复](../tests/relations-editing.spec.ts) | 固定共墙门和桥后从单件恢复，检查样式、撤销重做与跨图入口保护。对[拼接、挂件和植被](../tests/relations-props.spec.ts)及[水域与桩台](../tests/relations-waterfront.spec.ts)关闭总联动、重开工程、解除组合，比较原件与玩家视图。切到水岸近景，在 3D 拖动岸边物件并撤销，核对平面坐标。 |
| [逐点绘制与画笔](../tests/map-pencil.spec.ts) | 在连续绘制中撤回顶点并完成共墙。用画笔画河道、换材质和逐笔撤销，检查围孔报错后原图未变。 |
| [街区与林地](../tests/map-scenery.spec.ts) | 用 `npx playwright test tests/map-scenery.spec.ts --workers=1` 检查连排共墙与独栋、预览固定、编号建房、批量撤销、玩家视角和街区重开。修改一户的层数、天台布置与瓦色，核对邻房和门窗不变。导入 650 × 650 米的万棵林地，核对全景绘制次数、三角面数和拉近后的模型切换。 |
| [河畔村庄](../tests/map-district.spec.ts) | 用 `npx playwright test tests/map-district.spec.ts --workers=1` 复测画草地、拖边、画河与道路、沿路建房、酒馆开关门、商店往返、删树摆摊、扩至三倍、撤销重做和重开后继续扩建。用 `npx vitest run src/v2/generators/district.test.ts src/v2/studio/district.test.ts` 核对固定种子、位置与间距、入口碰撞、保密、移动、缩回、冻结和地图包导入。 |
| [自定义街道](../tests/map-street-pattern.spec.ts) | 用 `npx playwright test tests/map-street-pattern.spec.ts --workers=1` 从 30 米手绘街段制作样板，扩到 300 米、精修两户后扩到 330 米，刷新后换图复用。用 `npx vitest run src/v2/studio/street-pattern.test.ts` 核对唯一地标、庭院和灯距、200 个种子、隐私、撤销、素材重名及离线工程。 |
| [批量填充](../tests/map-prop-fill.spec.ts) | 用 `npx playwright test tests/map-prop-fill.spec.ts --workers=1` 复测混合草甸、沿路模型、秘密库房、样本复用、逐件修改、工程重开和窄屏万件预览撤销。核对[样本与权限](../src/v2/studio/fill-settings.test.ts)、[间距与边界](../src/v2/generators/prop-fill.test.ts)及[静态资源共享](../src/v2/render/three/prop-fill-batches.test.ts)。 |
| [3D 搭建](../tests/map-three.spec.ts)与[棋子](../tests/map-tokens.spec.ts) | 预览、旋转、点放后切到 2D 撤销，转动镜头不应落笔。从二楼去工坊制作，回到原楼层，确认落子前地图不变且仍能撤销原有步骤。放两只岩甲兽，分别改朝向、姿势和占地。更换格距并重开，核对模型与占地变化和工坊原稿。 |
| [分屏环境](../tests/map-environment.spec.ts)与[视觉预设](../tests/map-visuals.spec.ts) | 分别在 2D、3D 和分屏中移树、移桥、关门，比较云影、碎光、尾流和门外照度。固定时刻与机位，交换绘雾和调光顺序，擦除、撤销后比对两侧画面。只改主持人内容，再比对玩家画面。比较纯 2D、分屏放大和重开同一工程后下载的玩家 PNG 字节。用同一预设切换不同主题，从万棵林地全景推近再拉远，记录两档画质的绘制次数、帧间隔和松手延迟。 |
| [静态 3D 交付](../src/v2/exporters/exporters-storage.test.ts) | 切到玩家视角，分别下载 3D PNG 和 GLB。用独立的 GLTFLoader 重开模型，核对内嵌贴图、索引与坐标，检查近水和远处河道保留顶点颜色，水流与路肩的实时属性已移除。用独立灯光查看模型，另用 PNG 核对原场景的相机和光照。 |
| [3D 墙体绘制](../src/v2/render/three/three-engine.test.ts) | 比较合并前后的三角面、顶点位置、贴图坐标、材质和绘制次数，切换全高、剖切和分层观察门窗边缘。检查材质替换后回退、导出层级与资源释放。 |
| [目录与入口](../tests/map-directory.spec.ts) | 将街道和旅店放入王城，入口可往返。改名、移动后重开，分别撤销各图操作。删除双向入口的一端，确认另一端待关联。 |
| [建筑拼装](../tests/map-assembly.spec.ts) | 将旅店放上街道，到二楼加家具，再旋转、复制和拆出。核对入口冲突提示，比较两种布景更新预览和指定副本更新后的撤销。让新版来源改楼梯，验证 [本地布景保留与可见性](../src/v2/core/assembly.test.ts)。把整条街放进王城，检查嵌套层级。 |
| [范围归档](../src/v2/storage/map-archive.test.ts) | 将王城包导入空白环境，检查子组、门口落点、二进制去重和单层拆出。北门通向组外时分别检查待关联、追加直接目标、移除关联。 |
| [交付与导入](../src/v2/studio/uvtt-import.test.ts) | 用 1 米、1.5 米和 5 英尺格距核对底图、原点、墙门、遮挡线与灯光。切换受众、补边和分辨率，比较核对图与下载文件的 PNG 字节。解压玩家包，核对编号和实际图像，检查玩家场景与素材清单无库房、暗门、私密注记、隐藏棋子或私有底图。另验 [模型 ZIP 与图片](../tests/map-import.spec.ts) 的贴图方向、尺寸、备份与复用。 |
| [局部绘制和出图](../tests/map-viewport.spec.ts) | 在大图上定位西区，再回到全图，核对两区素材解码范围。框选西区导出，检查跨边界旋转物件、透明角、公开图与主持人专属贴图。 |

### 目录读取检查

[多图读取回归](../tests/map-loading.spec.ts) 默认用旅店、街道与森林三张图。刷新后浏览目录，核对没有读取 `projects` 或 `assetData`。打开旅店并往返街道时，每次只读目标图和它引用的共享、专用两份素材，森林专用图片不应被读取。

完成生产构建后，可在 PowerShell 对照单图与百图工程。百图样本含 500 栋建筑、5 万件物件和 300 枚棋子，每图的物件数量相同。测试输出实际去重素材字节数和三次计时，起点为点击打开或跨图按钮，终点为新 2D 画布挂载后的下一帧。Chromium 另记录每次打开后的 JavaScript 堆快照。需在设备上另测交互延迟、峰值内存和大体积素材的影响。

```powershell
$env:SCENEWEAVE_LARGE_ATLAS = '1'
npm run test:e2e:production -- tests/map-loading.spec.ts --workers=1
Remove-Item Env:SCENEWEAVE_LARGE_ATLAS
```

<a id="external"></a>
## 外部软件与美术验收

- [WorldKit 桥接测试](../src/v2/bridges/worldkit/worldkit-bridge.test.ts) 检查回声岛沙盒约束和节点体积。将 `SCENEWEAVE_WORLDKIT_CORE_FIXTURE` 与 `SCENEWEAVE_WORLDKIT_DIRECTOR_FIXTURE` 指向对应的本地发布文件。Core 默认严格核对 2.9.0，使用 2.12.0 时显式设置 `SCENEWEAVE_WORLDKIT_CORE_VERSION=2.12.0`。Director 核对 1.0.0。缺少文件时对应契约测试会跳过。版本选择仅作用于测试。
- 回声岛验收分别使用带底座的岩甲兽和带皮肤的方块人。将回声岛版 GLB 导入「自定义 GLB 棋子」，检查单一底座、贴地、转向和皮肤。对比通用 GLB 作为场景物件的米制比例。离线宿主加载原版 WorldKit 可以核对装配，线上素材库与多人同步另验。
- 在目标平台验收回声岛与 Foundry VTT 导入，用实体设备检查触控。最终美术由用户签收。 [实机验收项](roadmap.md#remaining)
