# 开发与贡献

先读 [协作约定](AGENTS.md)。当前已实现能力归 [已完成功能](docs/completed.md)，待办与缺口归 [剩余事项](docs/roadmap.md)。

## 本地开发

建议使用 `.nvmrc` 指定的 Node.js 24，依赖由 `package-lock.json` 锁定：

```sh
npm ci
npm run dev
```

默认地址为 `http://127.0.0.1:5173`。本地工程、个人素材库与房间模板库自动保存在当前 Origin 的独立 IndexedDB 数据库中；清理浏览器数据或切换端口前，建议导出 `.sceneweave2.zip`、`.sceneweave-assets.zip` 与 `.sceneweave-templates.zip` 备份。

## 常用检查命令

```sh
npm run check:shared       # L1 微内核纯 Node ESM 无 DOM 编译与冒烟测试
npm run check:architecture # AST 依赖防火墙校验（含 generators、ai 与 5 套主题包边界）
npm run lint               # ESLint 检查 src/ 与 tests/
npm test                   # Vitest 单元测试（全部 src/v2/**/*.test.ts）
npm run test:mcp           # 本机 stdio MCP Server 端到端协议与路径隔离测试
npm run typecheck          # 架构防火墙 + TypeScript 类型检查
npm run build              # 完整生产构建（输出到 dist/，base 为 /sceneweave/）
npm run bench:perf         # Chrome 500/2000 物件 2D+3D 真实帧率、Draw Call 与内存基准
```

### 浏览器端到端回归

首次运行前安装 Chromium（如需跨浏览器冒烟，可额外安装 Firefox 与 WebKit）：

```sh
npx playwright install chromium
```

开发服回归与生产构建（`/sceneweave/`）回归：

```sh
npm run test:e2e
npm run build && npm run test:e2e:production
```

### 本机 stdio MCP Server

供 Claude / Codex / Antigravity 等外部 Agent 在指定工作区目录内读写 `.sceneweave2.zip`、调用程序化生成器与增量改图协议：

```sh
npm run mcp -- --workspace /absolute/path/to/work
```

## 修改与交付原则

- 当前模型、防火墙规则、存储与玩家零泄漏约束见 [当前架构](docs/architecture.md)。
- 新增主题包时只增补 `src/v2/packs/<pack-id>/` 并在工作台按需动态注册，不得修改 `src/v2/core/` 或 `src/v2/render/` 内部逻辑。
- 修改功能时同步必要源码/schema、测试，以及 `docs/completed.md` / `docs/roadmap.md` 的一句能力或缺口说明。临时输出放忽略的 `work/`。
- 提交、推送和部署按当前任务授权执行；检查许可、密钥及私人资料，只提交本次相关改动。
