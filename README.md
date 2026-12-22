# 织境 · Sceneweave

织境是浏览器里的桌面角色扮演（TRPG）地图工坊。主持人可以从空白或底图开始，画一张能直接交付的 2D 战术图，需要时再打开同一张地图的 3D 沙盘。

**[在线体验](https://wojisama.github.io/sceneweave/)** · [产品主线](docs/product-vision.md) · [文档导航](docs/README.md)

## 首页精选样板

| 云境浮空城 | 碧海亚特兰蒂斯 | 长夜海门 · 雾岭崖堡 | 千仞崖城 |
| :---: | :---: | :---: | :---: |
| ![镜湖与浮岛](public/assets/home-scenes/thumbs/sky-island.webp) | ![海底穹顶](public/assets/home-scenes/thumbs/atlantis.webp) | ![渔港与海门](public/assets/home-scenes/thumbs/cliff-fortress.webp) | ![赤岩拱廊](public/assets/home-scenes/thumbs/canyon-city.webp) |

点场景卡查看 2D 地图，点「3D 打开」从第一个故事机位进入。四张地图都能逐层编辑、另存或下载完整工程。余烬酒馆与旅舍、溪岸巡林补给站、旧墓库和河畔街区在「经典」分类中。

## 核心工作流

1. **起稿。** 从首页新建、导入工程、打开样板或按参数生成地图，已有平面图可放到描图层。
2. **编辑。** 在 2D 画布画房间、墙、门窗和地形，按需切换联动分屏或 3D 沙盘。
3. **交付。** 切到玩家视图检查秘密区域，再导出图片、模型或 VTT 文件。完整工程包可用于继续编辑。 [导出格式](docs/completed.md#exports)

首页的「Token 棋子」可独立制作人物和怪物。操作入口与可选扩展见 [已完成功能](docs/completed.md)。

## 本地运行

推荐使用 [.nvmrc](.nvmrc) 指定的 Node.js 24。

```sh
git clone https://github.com/WoJiSama/sceneweave.git
cd sceneweave
npm ci
npm run assets:sync
npm run dev
```

`npm run assets:sync` 会下载并校验[可选的奇幻素材包](docs/assets.md)。离线时可跳过此步，继续使用内置模型。

默认访问 `http://127.0.0.1:5173`。运行 `npm run build` 在 `dist/` 下生成静态站点（生产构建使用 `/sceneweave/` 前缀以适配 GitHub Pages）。

## 许可

原创代码、内置程序化生成 `.glb` 主角模型与文档采用 [MIT License](LICENSE)。外部素材与第三方依赖适用各自许可证，详见 [素材与许可](docs/assets.md)。
