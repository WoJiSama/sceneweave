# 当前架构与关键约束

2D 和 3D 使用同一份世界文档。渲染器接收按受众和楼层派生的视图，文件输入通过校验后才进入工程。完整字段与依赖规则见 [世界模型](../src/v2/core/world.ts) 和 [架构检查器](../tools/check-architecture.mjs)。

<a id="modules"></a>
## 模块与依赖边界

跨逻辑包通过公开入口（`@sceneweave/*` 或相应的 `index.js`）导入。主题包之间、扩展之间各自独立。Studio 通过动态 `import()` 按需加载 `render/three`、`packs/*` 和 `extensions/*`。

扩展按需加载包含 `model` 的入口，以及独立的 `panel`、`overlay2d` 和 `layer3d`。工坊在玩家受众过滤和导出前为文档中已启用且含数据的扩展注册 `core` 描述符。 [扩展宿主](../src/v2/studio/extension-host.tsx)

| 模块 | 可依赖的仓内模块 | 职责 |
|---|---|---|
| [core](../src/v2/core/index.ts) | 无 | 世界模型、校验、共墙拓扑、编辑命令、受众过滤、扩展注册 |
| [terrain](../src/v2/terrain/index.ts) | core | 高度场、地基、地表采样与碰撞编译 |
| [render-canvas2d](../src/v2/render/canvas2d/index.ts) | core、terrain | 2D 画布、输入、叠加层与图像输出 |
| [render-three](../src/v2/render/three/index.ts) | core、terrain | 3D 场景、图层、静态网格合批与资源管理 |
| [主题包](../src/v2/packs) | core | 主题材质和物件构建 |
| [generators](../src/v2/generators/index.ts) | core、terrain | 确定性地图生成 |
| [ai](../src/v2/ai/index.ts) | core | 蓝图协议、增量改图验证与端点适配 |
| [storage](../src/v2/storage/index.ts) | core | IndexedDB 和 ZIP 工程、素材及模板库 |
| [exporters](../src/v2/exporters/index.ts) | core、terrain、渲染器 | 地图与场景格式转换，GLB 有独立懒加载入口 |
| [扩展](../src/v2/extensions) | core、terrain | 独立编辑面板和渲染图层 |
| [worldkit-bridge](../src/v2/bridges/worldkit/index.ts) | core、terrain、exporters、render-three | 编译回声岛区域、场景素材和房间模板 |
| [studio](../src/v2/studio) | 各模块公开入口 | 组装地图、棋子和扩展工坊 |

`check:architecture` 用 TypeScript AST 校验依赖、入口和懒加载约束。`check:shared` 在纯 Node ESM 中编译并验证无 DOM 的 `core` 和 `terrain`。本机 MCP 复用公开入口，通过 stdio 服务操作指定工作目录。 [检查方法](testing.md#checks) · [MCP 入口](../tools/mcp-server.mjs)

<a id="project"></a>
## 世界文档与编辑

- `WorldDocumentV2` 使用整数毫米，`schemaVersion` 为 2。房间改形和模板盖章重算共墙并保留可附着的门窗。物件遮挡线以局部毫米坐标保存，随物件旋转、缩放和模板放置变换。
- 每张地图的 [战术网格](../src/v2/core/tactical-grid.ts) 由各楼层共享。旧图缺省为原点 (0, 0)、每格 1 米的方格。格、米和英尺只在输入输出时换算，5 英尺精确对应 1,524 毫米。扩图修改当前层边界，校准修改底图变换。越界绘制与边界更新一次提交。
- 画布的 [吸附](../src/v2/render/canvas2d/snap2d.ts) 步长与战术格距独立。切换格距只重算按格指定的 [棋子占地](../src/v2/core/map-token.ts)，保留模型比例和实体底座。导出裁剪、整格补边和每格像素数只影响输出。UVTT 的底图、几何与灯光共用同一坐标变换。
- `WorldStore` 原子提交编辑并提供撤销与重做。扩展的命名空间数据同样走命令栈。内部命令可按引用复用上一份冻结快照中已校验的物件，完整集合仍参与跨实体校验。导入与存储继续解析完整文档。
- 环境效果在受众过滤后从同一份地表、天气和视觉设置派生。[地表采样](../src/v2/terrain/natural-field.ts)与[风场](../src/v2/terrain/ground-environment.ts)提供两种视图共用的空间信息。2D 用简化的笔触表达变化，保持格线、棋子和遮罩清晰。分屏由工坊传递动画时间，单独打开 2D 不依赖 3D 引擎。播放和暂停属于视口状态，不写入地图或撤销栈。
- [建筑组](../src/v2/core/assembly.ts) 用父组和图层表达归属，实体仍在世界文档的各自集合内。预览和提交复用同一套几何变换与冲突判断。来源标识和版本用于手动更新，打开地图只读取本图快照。跨图入口由工坊在移动、更新和删除前重读，向内核传递关联位置。
- [布景更新](../src/v2/core/assembly-scenery.ts) 在副本中记录来源对象、本地图内对象与相对变换下的内容指纹。比较基线、本地图与新版来源时保留本地删除记录，重算房间归属，避免保留的私有布景因来源结构更新而公开。
- [2D 空间索引](../src/v2/render/canvas2d/spatial-index2d.ts) 按不可变快照的数组复用，候选物件保持原绘制顺序。索引服务于画布和交互，存档、受众过滤与跨图加载仍以世界文档为准。
- 命名区域按楼层保存整数毫米矩形，独立于实体归属与地图边界。区域名称和建筑组元数据不进入玩家视图。局部玩家图只用矩形裁剪已过滤的楼层。
- 地形规则由 `TerrainProvider` 采样。漫游和 WorldKit 桥接复用碰撞编译。3D 会按空间分组实例化共享几何和材质的静态网格，并合并材质相容的程序化网格，保留单件编辑与导出。 [静态物件合批](../src/v2/render/three/static-prop-batches.ts)
- [墙面合批](../src/v2/render/three/wall-render-batches.ts) 按墙体和阴影设置分组，重复墙体须逐项核对几何、材质和绘制分组才可实例化。渲染代理随墙体剖切变换，玻璃与自定义着色保留原网格。选取、截图和导出使用原始层级。
- [工坊](../src/v2/studio/StudioWorkspace.tsx) 首次进入沙盘时继续显示可编辑的 2D 画布。[分帧构建](../src/v2/render/three/build-steps.ts) 与 GPU 预热完成后再显示真实首帧，短暂切回 2D 时暂停 3D 循环。楼层、地图、主题或受众改变时清除旧画面，按新视图重新构建。
- [地表](../src/v2/render/three/terrain.ts) 先更新可拾取的高度和笔画预览，再分帧生成细节。新笔画取代未完成任务，截图和导出使用完整场景。大型自然地表的首次采样和大型内嵌素材的存档校验可交给浏览器工作线程。
- [3D 引擎](../src/v2/render/three/engine.ts) 在交互视图中按物件 ID 更新当前主持人楼层。移动时更新实例矩阵或合并网格内对应的顶点，新增、删除、换模只重算受影响的分组。128 件是批量添加的单帧上限，也用于启用大场景优化。声明 `preservesStaticMeshes` 的图层可直接复用静态绘制列表，支持 `incrementalEdits` 的图层单独标明动态物件与材质变化。其他图层保留完整重建和逐帧校验。
- 主题包用 `resourceScope` 在单个视图内共享静态绘制资源。大图按过滤后的楼层预读主题包允许复用的内置模型，与地形构建并行。尚未就绪的模型先用程序几何表示，加载完成后只替换仍在当前视图中的实例。 [模型适配](../src/v2/render/three/prop-adapter.ts)

<a id="privacy"></a>
## 受众过滤

- 玩家视图和交付先执行 `filterWorldForAudience(doc, 'player', floorId)`，叠层 3D 逐楼层过滤。秘密房间、未揭示暗门、私有注记、GM 底图和私有扩展数据在渲染与导出前剔除，玩家遮罩用不透明填充。
- 秘密房间或遮罩内的物件、棋子、灯光和注记按落点过滤。只传递当前可见棋子的占地、必要变换和当前姿势素材。玩家地图包先过滤再统计，使用编号索引与平面图，隔离主持人目录、地图名称、入口和原始素材。 [玩家包](../src/v2/studio/map-player-pack.ts)
- 工程可保存未知扩展的数据。玩家视图只接收已注册扩展明确公开的内容。用户图层的显隐与锁定用于主持人编辑，向玩家隐藏内容时使用可见性或保密遮罩。 [过滤逻辑](../src/v2/core/audience.ts) · [扩展注册](../src/v2/core/extensions.ts)

<a id="storage"></a>
## 本地存储与归档

- 首页通过零运行时依赖的只读入口 `@sceneweave/storage/home-index` 按页签读取工程目录或个人棋子库摘要。 [首页索引](../src/v2/storage/home-index.ts)
- [工程目录](../src/v2/storage/project-db.ts) 使用独立的目录节点、地图摘要、跨图入口和单图记录。浏览目录只读摘要和关联数据。素材按内容散列去重，读取地图时还原该图内嵌素材。个人素材库、模板库和棋子库独立管理。
- 地图身份与名称、目录路径分离。入口引用地图、楼层和门的稳定标识或毫米坐标，目标可为空。删除时在同一事务内复核受影响的入口，双向入口保留仍在使用的一端。目录整理不改写地图坐标。
- 每张地图有独立的 `WorldStore`。自动保存采用防抖和 `navigator.locks` 单图串行锁，切图前写完未保存改动。保存时按文档内容比较上次快照，忽略对象字段顺序，复用未变化素材的校验结果和散列。会话最多缓存两张地图，持久化保存文档，不保存撤销栈。 [工作区切换](../src/v2/studio/StudioApp.tsx)
- `.sceneweave2.zip` 备份单图全部数据。[范围地图包](../src/v2/storage/map-archive.ts) 按选区读取地图与引用的二进制素材，显式追加的范围只扩展一跳。导入分配新的目录、地图和入口标识，重写关联，保留图内实体标识。单层副本去掉整图扩展和脚本。
- 工程归档读写检查路径、压缩和展开大小、非法原型键与二进制格式。单图工程包和范围地图包的展开上限为 128 MiB，单份素材上限为 20 MiB。带内嵌素材的蓝图、本地保存和重新打开同样检查媒体格式。 [归档校验](../src/v2/storage/archive-io.ts)

## 回声岛桥接

桥接器从已过滤的当前楼层视图编译区域，负责回声岛依赖版本和包体积校验。导出的房间模板平级引用 WorldKit、区域包和可选的 Director。按发布包内的说明上传 GLB 并装配房间。 [桥接源码](../src/v2/bridges/worldkit/zone-pack.ts)
