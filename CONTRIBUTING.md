# 开发与贡献

先读 [协作约定](AGENTS.md)。当前已实现能力归 [已完成功能](docs/completed.md)，待办与缺口归 [剩余事项](docs/roadmap.md)。

## 本地开发

建议使用 `.nvmrc` 指定的 Node.js 24，依赖由 `package-lock.json` 锁定：

```sh
npm ci
npm run dev
```

默认地址为 `http://127.0.0.1:5173`。本地工程自动保存在当前 Origin 的 IndexedDB 中；清理浏览器数据或切换端口前，建议先导出 `.sceneweave2.zip` 备份。

## 常用检查命令

```sh
npm run check:shared       # L1 微内核纯 Node ESM 无 DOM 编译与冒烟测试
npm run check:architecture # AST 依赖防火墙校验（core / packs / render / storage / compat / exporters / studio）
npm run lint               # ESLint 检查 src/ 与 tests/
npm test                   # Vitest 单元测试（全部 src/v2/**/*.test.ts）
npm run typecheck          # 架构防火墙 + TypeScript 类型检查
npm run build              # 完整生产构建（输出到 dist/，base 为 /sceneweave/）
```

### 浏览器端到端回归

首次运行前安装 Chromium：

```sh
npx playwright install chromium
```

开发服回归与生产构建（`/sceneweave/`）回归：

```sh
npm run test:e2e
npm run build && npm run test:e2e:production
```

需要保留失败或通过运行的截图、下载包与 trace 时可设 `SCENEWEAVE_KEEP_TEST_OUTPUT=1`。

## 修改与交付原则

- 当前模型、防火墙规则、存储与玩家零泄漏约束见 [当前架构](docs/architecture.md)。
- 新增主题包时只增补 `src/v2/packs/<pack-id>/`，不得修改 `src/v2/core/` 或 `src/v2/render/` 内部逻辑。
- 修改功能时同步必要源码/schema、测试，以及 `docs/completed.md` / `docs/roadmap.md` 的一句能力或缺口说明。临时输出放忽略的 `work/`。
- 提交、推送和部署按当前任务授权执行；检查许可、密钥及私人资料，只提交本次相关改动。
