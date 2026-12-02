# 文档导航

日常看[已完成功能](completed.md)了解现有能力，看[剩余事项](roadmap.md)决定下一步。其余只在任务需要时查阅，不再维护完成报告和逐次验证台账。

| 需要了解什么 | 文档 |
|---|---|
| 已经实现什么、从哪里用 | [已完成功能](completed.md) |
| 当前优先与未解决缺口 | [剩余事项](roadmap.md) |
| 模块、当前工程、事务、保存和玩家保密 | [当前架构](architecture.md) |
| 地图对象如何组成、附着、连接和共享 | [地图编辑架构整改设计](reference/map-editor-refactor.md) |
| 复合地图怎样组织平面图、跨图连接和可复用的地点 | [矢量地图设计](reference/vector-map-design.md) |
| 怎样选择和执行检查 | [检查方法](testing.md) |
| 素材、导入、画面和许可 | [素材说明](assets.md) · [导入操作](reference/asset-import.md) |
| 地图/局部/素材制作 | [制作总则](reference/project-creation-workflow.md) · [图片步骤](reference/image-item-workflow.md) |
| 安装、服务、CLI与MCP | [CONTRIBUTING](../CONTRIBUTING.md) |

Git 保留旧文档版本。用户独立的 `todo.md` 含历史引用，现行设计可从上表查找，已移除文档可在 Git 历史查看。`workflows/` 是产品实际读取的工作流定义。素材包的来源和许可证随素材分发。

## 正在运行会话的过渡文件

海洋/SVG与岩体山路会话正在使用旧04、06、07、09、14、`reference/terrain-generation.md`、`reference/editor-and-architecture.md`和`archive/workspace-content-validation.md`。这些路径暂留给它们完成当前工作，顶部已说明新入口；其他旧档已删除。待两会话完成，把新增能力/剩余缺口合入前述文档即可删除这些过渡文件。
