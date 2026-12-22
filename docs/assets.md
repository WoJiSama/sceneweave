# 素材、3D 模型与许可

## 2D 与 3D 素材路线

- **内置原创 MIT `.glb` 主角模型包**：[public/assets/models/manifest.json](../public/assets/models/manifest.json) 随仓库内置 16 件由 [tools/build-hero-models.mjs](../tools/build-hero-models.mjs) 确定性生成的轻量原创 `.glb` 3D 主角件（总计约 1.20 MB，单件 ≤ 150 KB），在 3D 模式下按物件品类懒加载并跨实例复用缓存资源，离线或缺失时自动无感回退到程序化几何。
- **外部版本化 CC0 主题素材包（GitHub Releases 分发）**：体积较大的精挑第三方 CC0 主题素材不进入 Git 历史，统一通过根目录 [assets.lock.json](../assets.lock.json) 锁定版本与 SHA-256，由 `npm run assets:sync`（[tools/sync-assets.mjs](../tools/sync-assets.mjs)）在构建 GitHub Pages 或本地开发时校验并解包到已忽略的 `public/assets/packs/<packId>/`（支持路径穿越与解压体积上限校验）。运行时在 3D 模式下优先按 `public/assets/packs/<packId>/manifest.json` 懒加载（支持 `variants` 按 `modelSeed` 确定性选型与 `MeshoptDecoder` / 共用贴图缓存）；未同步或离线时无 404 请求，自动回退到内置 MIT 模型与程序化几何。
  - [`fantasy-medieval` v1](https://github.com/WoJiSama/sceneweave/releases/tag/assets-fantasy-medieval-v1) 收录 Quaternius 免费 CC0 1.0 的 Fantasy Props MegaKit、Medieval Village MegaKit、Stylized Nature MegaKit 与 Modular Character Outfits - Fantasy。压缩包约 11.82 MiB，包含 108 个 GLB（33 个物件品类、12 类建筑构件与 12 枚自包含棋子）、70 张共享 WebP（含 11 套 PBR 表面材质）、12 张透明 PNG 俯视图及四份原始许可。未采用 QAL v1.0 人物和怪物包。
  - 2D 物品库按已安装清单展示奇幻棋子，预览与落子均无需 WebGL。准备放置时读取所选模型和俯视图，落子后两份素材随工程保存，离开原素材包仍能重开。
  - 重新打包时，将上述四份 Standard 原包依次解压到 `work/quaternius/src/{props,village,nature,outfits}/`，保留各自的 `License_Standard.txt`、`gltf/` 与原始贴图。使用 Python、NumPy 和支持 WebP 的 Pillow 运行 [构建脚本](../tools/build-quaternius-fantasy.py) `python -B tools/build-quaternius-fantasy.py`。脚本会调用[棋子生成器](../tools/build-quaternius-tokens.py)，仅输出 `work/pack-release/fantasy-medieval-assets-v1.zip` 和对应的 SHA-256 与字节数，保留已安装素材。
- **程序化构件和主题包**。创作目录使用中世纪（`fantasy-medieval`）、童话（`fairytale-riverside`）和现代（`modern-urban`）。旧工程可加载 `cyberpunk-industrial`、`cthulhu-investigation` 和 `ocean-archipelago`。各包的 3D 材质与物件均按需加载。
- **2D 血脉融合**：导入或内置的 2D 地表与物件贴图在 3D 模式中可直接叠加粗糙度/凹凸贴图与真实阴影（支持在 `2D 血脉融合` 与 `纯 3D PBR` 间切换），并随 2D 四画风（原画/手绘/茶绘/线稿）同步调色。
- **外部 `.glb` 与 PNG 扩展**：支持在工作台导入外部标准 `.glb` 3D 模型（自动归一化至 `sizeMm` 并贴地 `y = 0`，同时离屏烘焙 2D 俯视缩略图）以及静态 PNG/WebP 2D 物件（3D 中支持分级回退展现）。导入前使用 [image-inspect.ts](../src/v2/core/image-inspect.ts) 校验图片容器与尺寸上限。

## 许可约定

- 原创代码、内置程序化生成 `.glb` 主角模型与文档均采用根目录 [MIT License](../LICENSE)。
- 首页样板包与封面图（`public/assets/home-scenes/`）随仓库提供用于演示与回归。「主题对照」的三张河湾街缩略图来自织境生成的中型精细街区，以种子 852、晴天正午和桥心镜位渲染。若后续引入第三方 `.glb`、图片或规则书内容，须分别核对各自许可证与署名要求，不将仓库 MIT 延伸到外部素材。
  - 「精选」的四份工程由 [制图脚本](../tools/flagships/) 使用通用地图实体和工程导出器组装。自制 PNG 纹理与 GLB 摆件采用仓库 MIT 许可，直接嵌入 ZIP。运行 `npm run showcases:build` 可重建工程。安装 Playwright Chromium 后运行 `npm run showcases:capture`，从工坊实际打开的画布生成浮空城双封面和四张 WebP 缩略图。不同设备和动画时刻会影响截图。
  - [原始工程](../public/assets/home-scenes/projects/)保留 PNG 素材。酒馆、溪岸和旧墓库的首页预览及下载使用[轻量工程](../public/assets/home-scenes/web/projects/)，以原分辨率 WebP 压缩纹理，保留透明度和所有素材。更新原始工程后，用安装了 WebP 支持的 Pillow 运行 `python -B tools/build-showcase-web.py` 重新生成这三份工程。
- 方块人的行旅者示例皮肤为 Sceneweave 原创像素图，包含经典臂与纤细臂两张 64×64 RGBA PNG，和程序化方块裂钳穴兽一起采用仓库 MIT 许可。玩家导入的皮肤依其来源许可使用。[经典臂皮肤](../public/assets/miniatures/wayfarer-skin-classic.png) · [纤细臂皮肤](../public/assets/miniatures/wayfarer-skin-slim.png)
- 美术与视觉效果的最终签收由用户基于实际渲染截图完成，自动化测试通过不代替美术签收。
