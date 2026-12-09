# 检查方法

按改动范围选择对应检查，并如实记录实际通过、失败或未运行的项目。

<a id="checks"></a>
## 常规检查入口

| 检查目的 | 命令 | 说明 |
|---|---|---|
| L1 微内核无 DOM 边界 | `npm run check:shared` | 独立编译 `src/v2/core` 并在无 DOM 的 Node ESM 中运行命令、过滤与校验冒烟 |
| 架构防火墙 | `npm run check:architecture` | 校验 `src/v2/` 各层单向依赖边界与 5 套主题包零侵入规则 |
| 代码规范 | `npm run lint` | ESLint 检查 `src/` 与 `tests/` |
| 单元测试 | `npm test` | Vitest 运行全部 `src/v2/**/*.test.ts`（核心、拓扑、2D 触控、3D 引擎/主角模型、存储/模板库、导出、生成器、AI、5 套主题包与工坊集成） |
| 本机 MCP 测试 | `npm run test:mcp` | Node test runner 验证 stdio JSON-RPC 2.0 协议、受众隐私过滤与工作区路径隔离 |
| 类型与生产构建 | `npm run typecheck` / `npm run build` | TypeScript 全量检查与 Vite 生产分包构建（`base: /sceneweave/`） |
| 开发环境 E2E | `npm run test:e2e` | Playwright 运行 [studio-v1.spec.ts](../tests/studio-v1.spec.ts) |
| 生产构建 E2E | `npm run test:e2e:production` | 对 `dist/` 启动 `/sceneweave/` 预览并运行 [studio-v1.spec.ts](../tests/studio-v1.spec.ts)（设 `SCENEWEAVE_CROSS_BROWSER=1` 可同时运行 Firefox 与 WebKit 核心冒烟） |
| 大场景性能与内存压测 | `npm run bench:perf` | 运行 [tools/perf-benchmark.mjs](../tools/perf-benchmark.mjs)，在真实 Chrome 下实测 500 与 2,000 物件的 2D/3D（`high` / `balanced`）帧率、Draw Call、几何体与 JS 堆内存，输出至 `work/perf-benchmark-report.json` |

CI 工作流（[.github/workflows/deploy.yml](../.github/workflows/deploy.yml)）在每次 PR 和 `main` 推送时执行以上核心检查及 Chromium / Firefox / WebKit 生产构建回归，并在 `main` 验证通过后自动发布到 GitHub Pages。

<a id="external"></a>
## 外部软件与美术验收

- **UVTT / 回声岛兼容**：导出单元测试和浏览器 E2E 校验文件格式、Foundry ARGB 灯色、`objects_line_of_sight` 与受众过滤，但目标软件（Foundry VTT、回声岛等）的真实导入仍须在对应目标软件中实机核对。
- **视觉与实体端验收**：自动化截图、WebGL 冒烟与 Chrome 压测用于回归布局、防崩溃与量化性能基线；最终美术观感由用户签收，实体手机/平板触控体验建议在真机上补充抽验。
