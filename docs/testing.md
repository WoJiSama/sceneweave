# 检查方法

按改动范围选择对应检查，并如实记录实际通过、失败或未运行的项目。

<a id="checks"></a>
## 常规检查入口

| 检查目的 | 命令 | 说明 |
|---|---|---|
| L1 微内核无 DOM 边界 | `npm run check:shared` | 独立编译 `src/v2/core` 并在无 DOM 的 Node ESM 中运行命令、过滤与校验冒烟 |
| 架构防火墙 | `npm run check:architecture` | 校验 `src/v2/` 各层单向依赖边界与主题包零侵入规则 |
| 代码规范 | `npm run lint` | ESLint 检查 `src/` 与 `tests/` |
| 单元测试 | `npm test` | Vitest 运行 `src/v2/**/*.test.ts`（核心、拓扑、2D、3D、存储、导出、双主题包与工坊集成） |
| 类型与生产构建 | `npm run typecheck` / `npm run build` | TypeScript 全量检查与 Vite 生产分包构建（`base: /sceneweave/`） |
| 开发环境 E2E | `npm run test:e2e` | Playwright 运行 [studio-v1.spec.ts](../tests/studio-v1.spec.ts) |
| 生产构建 E2E | `npm run test:e2e:production` | 对 `dist/` 启动 `/sceneweave/` 预览并运行 [studio-v1.spec.ts](../tests/studio-v1.spec.ts) |

CI 工作流（[.github/workflows/deploy.yml](../.github/workflows/deploy.yml)）在每次 PR 和 `main` 推送时执行以上全部检查，并在 `main` 验证通过后自动发布到 GitHub Pages。

<a id="external"></a>
## 外部软件与美术验收

- **UVTT / 回声岛兼容**：导出单元测试和浏览器 E2E 校验文件格式与受众过滤，但目标软件（Foundry VTT、回声岛等）的真实导入仍须在对应目标软件中实机核对比例、墙门、灯光色彩与玩家视角。
- **视觉与性能**：自动化截图与 WebGL 冒烟用于回归布局和防崩溃；最终美术观感由用户签收，移动端与大场景性能需记录设备、浏览器和负载后单独测量。
