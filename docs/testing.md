# 检查方法

按改动范围选择对应检查，并如实记录实际通过、失败或未运行的项目。

<a id="checks"></a>
## 常规检查入口

| 检查目的 | 命令 | 说明 |
|---|---|---|
| 双内核无 DOM 边界 | `npm run check:shared` | 独立编译 `src/v2/core` + `src/v2/terrain` 并在屏蔽 DOM 的纯 Node ESM 中运行命令、过滤、高度场、碰撞盒与校验冒烟 |
| 逻辑包单入口防火墙 | `npm run check:architecture` | AST 校验全部 `@sceneweave/*` 逻辑包单入口边界、零插件互引、零 `model.ts` DOM 依赖与零 Studio 静载 Three.js |
| 代码规范 | `npm run lint` | ESLint 检查 `src/` 与 `tests/` |
| 单元测试 | `npm test` | Vitest 运行全仓单测（核心、扩展宿主、混合地形内核、2D 触控/等高线、3D 引擎/主角件/远景、5 套扩展、WorldKit 桥接与回声岛契约、存储/模板、导出、生成器、AI、5 套主题包与防火墙测试） |
| 本机 MCP 测试 | `npm run test:mcp` | Node test runner 验证 stdio JSON-RPC 2.0 协议、受众隐私过滤与工作区路径隔离 |
| 类型与生产构建 | `npm run typecheck` / `npm run build` | TypeScript 全量检查与 Vite 生产分包构建（`base: /sceneweave/`） |
| 开发环境 E2E | `npm run test:e2e` | Playwright 运行 [studio-v1.spec.ts](../tests/studio-v1.spec.ts) |
| 生产构建 E2E | `npm run test:e2e:production` | 对 `dist/` 启动 `/sceneweave/` 预览并在 Chromium 中运行 Playwright 发现的全部生产 E2E 用例（设 `SCENEWEAVE_CROSS_BROWSER=1` 可启用 Firefox 与 WebKit 项目） |
| 大场景性能与内存压测 | `npm run bench:perf` | 运行 [tools/perf-benchmark.mjs](../tools/perf-benchmark.mjs)，实测 Chrome 下 500 与 2,000 物件的 2D/3D 帧率、Draw Call、几何体与 JS 堆内存 |

CI 工作流（[.github/workflows/deploy.yml](../.github/workflows/deploy.yml)）在每次 PR 和 `main` 推送时执行核心检查。生产构建由 Chromium 运行全量回归，由 Firefox 和 WebKit 冒烟验证首页、2D 绘房与存档。`main` 通过验证后自动发布到 GitHub Pages。

<a id="external"></a>
## 外部软件与美术验收

- **回声岛 WorldKit / UVTT 实机导入**：单测与契约测试已覆盖回声岛沙盒规范、400 KiB 体积限制、本地 `WorldKit-Core 2.9.0` / `WorldKit-Director 1.0.0` 挂载与 UVTT 格式校验，但托管回声岛线上房间与真实 Foundry VTT 内的最终实机导入仍须在目标平台核对。
- **视觉与实体端验收**：自动化截图、WebGL 冒烟与 Chrome 压测用于回归布局、防崩溃与量化性能基线；最终美术观感由用户签收，实体手机/平板触控体验建议在真机上补充抽验。
