# 织境 · Sceneweave

织境是浏览器里的 2D + 3D 同源桌面角色扮演（TRPG）地图与立体场景工坊，也是回声岛双引擎 `WorldKit-Core v2.9 + WorldKit-Director v1.0` 的可视化地形、交互与过场制作台。一次绘制，同时驱动高辨识度 2D 战术平面图与按需懒加载的 Three.js 3D 立体沙盘——内置混合分层起伏地形与无限远景山丘、16 件原创 MIT `.glb` 主角模型、5 套零侵入垂直主题包、5 个独立可拆功能扩展（传送门触发器/天象粒子与物件动画/材质热替换/1P-3P 碰撞漫游与 3D 战争迷雾/3D 导演分镜）、一键 `.worldkit-pack.zip` 发布包、跨工程模板与素材库、BYOK AI 助手与本机 MCP。

**[在线体验](https://wojisama.github.io/sceneweave/)** · [当前架构](docs/architecture.md) · [已完成功能](docs/completed.md) · [版本说明](CHANGELOG.md)

## 首页精选样板（新引擎 3D 实机渲染）

| 余烬酒馆与旅舍 | 溪岸巡林补给站 | 旧墓库 | 冷媒转运枢纽 |
| :---: | :---: | :---: | :---: |
| ![余烬酒馆与旅舍](public/assets/home-scenes/fantasy-stage1.png) | ![溪岸巡林补给站](public/assets/home-scenes/wilderness-stage1.png) | ![旧墓库](public/assets/home-scenes/ruins-stage1.png) | ![冷媒转运枢纽](public/assets/home-scenes/cyberpunk-stage1.png) |

## 核心工作流

1. **开箱即用或 5 题材一键起稿。** 首页内置 4 套原生 `.sceneweave2.zip` / 代码样板，支持一键新建空白工程、**参数生成地图**（室内建筑 / 探索地城含暗室 / 野外林溪海岛，覆盖**奇幻中世纪 / 工业赛博朋克 / 克苏鲁调查 / 现代都市 / 远洋海岛** 5 套按需懒加载主题包）、导入工程包，或直接粘贴声明式蓝图。
2. **混合分层地形雕塑与 2D+3D 同源精雕。** 2D 画布支持 4 把地形雕塑笔刷（抬升/凹陷/平滑/整平）、等高线与灰度高度图 PNG 导入；3D 自动整平房间地基并延伸外墙石基、野外物件自动贴地，支持 `沙盘底座 / 无限远景山丘` 舞台热切、`带顶 / 剖切 / 分层` 屋顶、多楼层 `叠层透视`、16 件 MIT `.glb` 主角件与 `高画质 / 流畅模式` 切换；内置独立用户图层、VTT 视线遮挡线、跨工程 90° 房间模板库、个人 `.glb`/PNG 素材库以及手机/平板双指触控与底部抽屉。
3. **5 大独立可拆扩展与 3D 实时试走/导演。** 通过动态「扩展」页签可热启停：传送门/触发器/3D 碰撞盒线框与重力物理、四季/极光银河血月全景天空/960 粒子天气与物件动画、道路草坡预设与 5 槽位 PBR 贴图热替换、**3D 视口内 1P/3P 碰撞漫游爬楼梯 + 魔兽 3D 战争迷雾预演**，以及 **3D 镜头航线与分镜回放（1:1 导出 `WorldKit-Director v1.0.0` JSON）**。
4. **零后端 AI、本机 MCP 与零泄漏多端交付。** 纯前端 BYOK AI 助手兼容 OpenAI / Gemini / DeepSeek / 本地 Ollama（支持参考图识图与单步撤销），提供 `npm run mcp` 本机 stdio MCP Server；分享或导出前切到「玩家」受众彻底过滤保密房间、暗门、注记与 GM 私有扩展。

| 导出格式 | 用途 |
| --- | --- |
| **WorldKit 发布包 (`.worldkit-pack.zip`)** | 一键打包玩家过滤静态 `.glb`、`≤ 35 KiB` 回声岛 `ei/export` Zone 模块（内置 RLE `TerrainProvider` + 3D 碰撞盒）、`director-script.json` 与开箱即用 `starter-room.html` / `echois.json`。 |
| **2D PNG / WebP** | 按受众与所选分辨率导出正俯视高清战棋图（含等高线与四画风）。 |
| **UVTT (`.dd2vtt`)** | 含玩家过滤后的墙体、门窗、Foundry ARGB 光源与公开物件 `objects_line_of_sight`。 |
| **3D PNG / `.glb`** | 从 3D / 分屏导出高清立体图或标准二进制 `.glb` 3D 网格资产。 |
| **`.scene3d.json` / `.echois.json`** | 平台无关 3D 场景协议包与轻量回声岛蓝图（含 1,950B 单变量预算提示）。 |
| **`.sceneweave2.zip` / 蓝图 JSON** | 完整工程包（含内嵌二进制素材与扩展命名空间）与声明式蓝图。 |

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
| [剩余事项](docs/roadmap.md) | 外部软件验收项与后续优化方向 |
| [当前架构](docs/architecture.md) | `@sceneweave/*` 可拆包分层、单入口防火墙、隐私与存储 |
| [架构重置规格](docs/reference/v2-architecture-reset.md) | 统一 v1 引擎与主题包设计依据 |
| [选择性吸纳规格](docs/reference/v2-selective-absorption.md) | Wave A / Wave B 功能取舍与架构边界 |
| [二期演进规格](docs/reference/v2-phase2-roadmap.md) | Wave C / Wave D / Wave E 完整规格与模型分工 |
| [三期架构规格](docs/reference/v2-phase3-terrain-extensions.md) | Wave F / G / H / I 可拆包微内核、混合地形与 WorldKit 扩展生态 |
| [检查方法](docs/testing.md) | 单测、MCP、双内核边界、性能基准与跨浏览器回归 |
| [开发与贡献](CONTRIBUTING.md) | 本地命令、MCP 启动与提交流程 |

## 许可

原创代码、内置程序化生成 `.glb` 主角模型与文档采用 [MIT License](LICENSE)。外部素材与第三方依赖适用各自许可证，详见 [素材与许可](docs/assets.md)。
