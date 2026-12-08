# Sceneweave 协作约定

## 开始工作

- 读 [README](README.md)、[文档导航](docs/README.md) 和 [剩余事项](docs/roadmap.md)，核对 Git 状态，保留其他会话改动及用户独立的 `todo.md`。
- 当前实现只记在 [已完成功能](docs/completed.md)，未完成工作只记在 [剩余事项](docs/roadmap.md)。完成后从待办移走，不追加批次、日期流水、审计台账或重复状态。
- 按需读 [架构](docs/architecture.md)、[检查方法](docs/testing.md) 和 [素材说明](docs/assets.md)；精确字段/schema 和行为以源码与测试为准。
- 可用 subagent 处理独立任务，明确文件分工，主代理负责一致性与最终检查。

## 架构与开发约束

- 严格遵守四层单向依赖防火墙（由 `npm run check:architecture` 与 `npm run check:shared` 强制校验）：
  - `src/v2/core/`（L1 纯逻辑微内核）零 DOM、零 React、零 Three.js、零平台全局调用。
  - `src/v2/packs/<pack>/`（主题包）仅依赖 `core` 与自身模块，不得跨包互引或侵入渲染器/工坊。
  - `src/v2/render/{canvas2d,three}/`（渲染引擎）仅依赖 `core` 与自身引擎模块，禁止硬编码特定题材资源。
  - `src/v2/storage/`、`src/v2/compat/`、`src/v2/exporters/` 与 `src/v2/studio/` 按各自声明边界组合。
- 世界坐标统一使用整数毫米；共享墙自动合并/拆分并保留门窗附着；编辑操作通过 `WorldStore` 原子命令执行并支持完整撤销/重做。
- 玩家视角先经过 `filterWorldForAudience(doc, 'player')` 过滤，再驱动 2D/3D 渲染与导出；秘密房间、未揭示暗门、主持人注记及隐藏物件不得泄漏，玩家遮罩采用不透明填充。
- 工程保存完整世界文档与内嵌真实二进制素材（IndexedDB 与 `.sceneweave2.zip`），不只存画布节点或随机种子；坏资源、路径穿越与超限容器必须拒绝。
- Three.js 3D 引擎按需懒加载，不阻塞首屏首页与 2D 画布启动。

## 检查与交付

- 只运行与改动有关的检查，命令见 [CONTRIBUTING](CONTRIBUTING.md)。如实说明实际通过、失败或未运行的项目；文档整理不能写成产品新测通过。
- UVTT / 回声岛外部软件兼容需在目标软件中真实导入验证；美术签收由用户完成。
- 修改功能时同步必要源码/schema、测试和一句能力/缺口说明；临时输出放忽略的 `work/`。
- 提交、推送和部署按当前任务授权，历史授权不延续；只提交本次相关文件，检查许可、密钥及私人资料。
