# 织境 · Sceneweave

织境是浏览器里的 2D + 3D 同源桌面角色扮演（TRPG）地图工坊。一次绘制，同时驱动高辨识度 2D 战术平面图与按需懒加载的 Three.js 3D 立体沙盘——支持可剖切屋顶、2D 纹理血脉融合、玩家零泄漏保密遮罩、标准 `.glb` 3D 模型与独立多题材主题包。

**[在线体验](https://wojisama.github.io/sceneweave/)** · [架构设计](docs/reference/v2-architecture-reset.md) · [已完成功能](docs/completed.md) · [版本说明](CHANGELOG.md)

## 首页精选样板

| 余烬酒馆与旅舍 | 溪岸巡林补给站 | 旧墓库 | 冷媒转运枢纽 |
| :---: | :---: | :---: | :---: |
| ![余烬酒馆与旅舍](public/assets/home-scenes/fantasy-stage1.png) | ![溪岸巡林补给站](public/assets/home-scenes/wilderness-stage1.png) | ![旧墓库](public/assets/home-scenes/ruins-stage1.png) | ![冷媒转运枢纽](public/assets/home-scenes/cyberpunk-stage1.png) |

## 核心工作流

1. **打开样板或新建空白场景。** 首页内置 4 套示范场景（奇幻室内、野外林溪、带秘密藏室的地下遗迹、独立主题包赛博朋克枢纽），也支持一键新建空白野外/室内/赛博工程、导入 `.sceneweave2.zip` / `.sceneweave` / JSON 工程，或直接粘贴声明式 AI 蓝图。
2. **2D + 3D 实时同源编辑。** 顶栏一键切换 `2D 平面`、`联动分屏`、`3D 沙盘` 与 `带顶 / 剖切 / 分层` 屋顶视图。在 2D 画布上画房间（自动合并共墙）、开门窗、刷地形溪流与桥路、摆物件与灯光，3D 沙盘实时同步；支持原画/手绘/茶绘/线稿四画风与 2D 纹理血脉融合，亦可导入 `.glb` 或 PNG/WebP 物件并自动烘焙 2D 俯视缩略图。
3. **零泄漏玩家切换与多格式交付。** 分享前切到「玩家」受众核对可见范围：秘密房间、暗门与主持人注记在渲染和导出前即被底层微内核彻底过滤，并用不透明遮罩覆盖。

| 导出格式 | 用途 |
| --- | --- |
| **2D PNG / WebP** | 按受众与所选分辨率导出正俯视高清战棋图。 |
| **UVTT (`.dd2vtt`)** | 含玩家过滤后的墙体、门窗与光源，供 VTT 导入。 |
| **3D PNG** | 从 3D / 分屏当前镜位导出高清立体画面。 |
| **`.glb`** | 标准二进制 3D 网格资产，供其他 3D 工具或引擎复用。 |
| **`.scene3d.json` / `.echois.json`** | 平台无关 3D 场景协议包与回声岛 3D 场景蓝图（含 1,950B 预算提示）。 |
| **`.sceneweave2.zip` / 蓝图 JSON** | 完整工程包（含内嵌二进制素材）与可读写声明式蓝图。 |

## 本地运行

推荐使用 [.nvmrc](.nvmrc) 指定的 Node.js 24：

```sh
git clone https://github.com/WoJiSama/sceneweave.git
cd sceneweave
npm ci
npm run dev
```

默认访问 `http://127.0.0.1:5173`。运行 `npm run build` 在 `dist/` 下生成静态站点（生产构建使用 `/sceneweave/` 前缀以适配 GitHub Pages）。

## 文档与贡献

| 文档 | 内容 |
| --- | --- |
| [已完成功能](docs/completed.md) | 现行能力清单与界面入口 |
| [剩余事项](docs/roadmap.md) | 已知缺口与后续优先级 |
| [当前架构](docs/architecture.md) | 2D+3D 微内核分层、防火墙边界、隐私过滤与存储 |
| [架构重置规格](docs/reference/v2-architecture-reset.md) | 统一 v1 引擎与主题包设计依据 |
| [检查方法](docs/testing.md) | 单测、边界校验与生产浏览器回归 |
| [开发与贡献](CONTRIBUTING.md) | 本地命令与提交流程 |

## 许可

原创代码与文档采用 [MIT License](LICENSE)。素材与第三方依赖适用各自许可证，详见 [素材与许可](docs/assets.md)。
