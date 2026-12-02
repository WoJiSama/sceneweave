# 通用助手制图

## start
户外参考图用 `map reference --stage draft`，或给 `sceneweave_map_reference` 传 `stage: "draft"`。只标背景取样、用户点名的地貌与通路。程序返回可编辑草稿、叠图和可复用的生成请求。文字题可用对应的可运行示例。

纯文字山地可用 `landscape`，林中营地用 `forest`，也可选河谷、火山、混合、岩岛或海岸示例。室内先运行 `map example interior-program`，MCP 传 `kind: "interior-program"`。用 `interior` 给房间用途、最小和最大净面积，用 `program` 指定主入口、辅助入口、内门及家具组。需要精确坐标时可用 `layout` 或追加 `operations`。

走廊用 `corridor.axis` 和 `corridor.clearWidthMm`，可在 `program.corridorId` 命名，然后在 `connections` 中引用。明确给 `connections` 时，只在列出的空间之间开内门。`entrances` 可按房间指定北、东、南、西侧和各自净宽。`furnishings` 可在一个房间指定完整四席桌椅组和 `counterNextTo` 邻房服务台。程序安排共墙、分开桌椅组、复核净宽，默认安排外墙窗。网页从「室内布局 → 详细设置 → 指定外门、内门与家具组」填写同一组需求。

下水道、矿井和地城先用 `map example exploration-sewer-brief`、`exploration-mine-brief` 或 `exploration-dungeon-brief`。`exploration-brief` 按题材给出场所用途、入口、功能空间与连通关系。用 `alternateRoute`、`keyedShortcut`、`secretRoom` 选择备用路线、钥匙和秘密空间。`activity` 可写主持人说明。题材有各自的最小画布，增大画布会留出边距并保留实际净宽和高差。网页「生成 → 探索场景」可先看规划，再生成或进入坐标编辑。

自定探索布局使用 `map example exploration` 或 `map example exploration-mine`。先写谁在使用场所、哪些空间需要挨着、从哪里进、路口为什么让玩家有选择，再用 `spaces` 和 `passages` 落到几何。记录 `reason` 说明各连接的用途。用 `design.requiredSpaces` 指定必达空间，`design.walkthroughs` 从公开入口按通路编号走查，`design.compare` 对比同起终点的两条路线。让 `keyAt` 指向可先到的公开空间，走查用 `afterUnlock` 指定需要打开的栅门。净宽、标高、水位和中心点使用整数毫米。

用 `condition` 表达湿滑、锁闭、秘密入口或塌方。只藏门时维持目的地公开，整间藏起来时将空间设为 `visibility: "gm"`。在相邻的公开房间用 `clearSides` 留出无摆件的靠墙通行带。主水道用 `channels`，洞室积水用 `pool`。桥需要在两侧接开敞的走道。

天然洞道可用 `tunnelProfile: "natural"`，程序在满足净宽、落脚和接合的前提下收放洞壁。需要退回简洁轮廓时，回执会显示实际使用的轮廓。水道折点可填 `widthMm` 来局部收窄或放宽，省略则沿用水道宽度。台阶用 `stairProfile: "cut-stone"` 可按高差生成可编辑的石阶。

要沿弯折水岸或现有洞壁接续空间，可给空间、砌石通廊或洞道填 `outlineMm`。各点用从画布左上角起算的整数毫米，按边界次序排列。空间中心应在轮廓内，出入侧应留出能接足净宽的水平或竖直边。通路仍用出入侧、对齐坐标或折点指定走向，自定边界应覆盖整段净宽。导入配方后可以在表单调整这些点。

探索场景自动按水体、用途和磨损选择氛围。用 `finish: "ink"` 选择可打印的墨线画法，用 `"lit"` 选择带局部照明的彩色画法。程序按用途摆可编辑器具，并为整条走查预留转角。题材规划默认使用 Sceneweave 内置手绘画风，可用 `recipe.style` 指定其他画风。网页可对照原画和成图，并切换玩家或主持人。其他配方可显式传 `mood: "auto"` 按题材选环境，也可指定 `daylight`、`overcast`、`warm-lit`、`damp`、`abandoned` 或 `neutral`。需要调整单层工程时用 `atmosphere` 操作。

自然火口用 `map example volcano`。默认西侧入口经岩阶到观测台，东侧有贯通低口，火口内有热熔岩。`entranceSide` 与 `breachSide` 可分别指定方位，`breachSide: "none"` 可省去塌口。用 `craterWidthPercent`、`craterHeightPercent` 和 `craterCenterYPercent` 给火口尺寸和横向位置。宽沿入口至山体的方向量，高沿其垂向量。程序试排真实边界、完整路线和熔岩带，空间冲突时报告需要调整的参数。需要规则地形时明确选 `shape: "terrace"`。

在 `landscape` 中，原图锚点用 `referenceSizePx` 声明宽高，程序等比映射。已知图中两点距离时可用 `referenceScale`。纯文字制图的配方位置与半径用每轴 0–1000 的相对坐标。净宽、高程和绕行距离用毫米。山路可给起终点和 `around: { landmarkId, side }`，其中 `side` 为 `north`、`east`、`south` 或 `west`。程序用真实净宽带筛选走向并计算坡面、平台和踏步。已知确切途经点时可以提供 `via`。

山脚到山顶使用 `ascent: { from: { at, radius }, toLandmarkId, minRiseMm }`，可加 `around` 指定一侧。程序按地貌的实际边界搜索内外侧走向，比较坡度、两侧留量和邻近地标。填挖保留岸线与沿途标记高程，保存后检查完整净宽、两端接入和高差。允许收窄时才填 `minWidthMm`，降宽时回执会显示被拒原因。有成段梯面时可设 `ascent.staircase: "flight"`。用 `map example landscape-ascent` 查看完整输入。

`finish: "natural"` 按坡面安排岸浪、岩面、地被和坡脚碎石，保护低地中的局部凸起。参考图能识别连续的草地颜色和部分浓密林丛，再生成为可编辑布景。特殊凸起可设 `preserveRelief: true`，有取景要求时再用 `covers` 和 `scenery` 局部调整。需要额外保留的步行走廊写入 `checks`。

分层河岸、风化岩台、裸石和土边可分别用 `edgeFinish: "layered-bank"`、`"weathered-ledge"`、`"bare-stone"` 或 `"earth-bank"`，适用于 `landscape.land` 与 `terrain` 操作。也可传完整的自定样式，用 `weathering`（0–1）调整岩台的断续、露岩和窄台苔草。自由布局可用 `palette: "landscape"` 选用山地材质、林木、碎石和木桥铺材。先定义地形，再在同一请求加入 `cover-zone`、`scenery-zone` 或木桥。露岩可用 `crownMm` 给岩顶加起伏。需要精确控制一整片陆地的连续高差时，改用 `terrain.relief`。网格使用 `version: 1`，`columns` 和 `rows` 各为 2–97，`offsetsMm` 从轮廓外接框的左上角逐行排列，每项为相对 `elevationMm` 的整数毫米。保存后可用编辑器的起伏笔刷调整。用 `water` 设不同河段的水面，并在有实际落差、相接的水面上选 `"waterfall"`。水面参数的 `flow: "rapids"` 会按水边轮廓绘制碎流和回水，`flow: "stream"` 使用原有的溪流笔触。

山地布局中的高处岩地会按轮廓和邻接地面的高差生成岩坡，并保留道路承托、桥端、房屋和必需高程检查点的标高。观测地貌起伏时可将 `heightChecks` 的 `required` 设为 `false`。可用 `form: "natural"` 给其他材质地形启用这些起伏，用 `form: "flat"` 保持指定平顶。室外 `path` 默认铺土路，`blendMm: 0` 可设硬边，`material` 可选其他铺面。用 `connection` 的 `naturalRock` 让岩阶沿真实路线铺设。木桥直接用 `bridge` 和两端落点。省略材质时程序按桥跨排木板。在干燥、同高且承托范围足够的桥头，邻近土路会自动接到桥面。

## reference
用 `map capabilities` 的 `referenceGuide` 查看简短例子。将示例坐标替换为原图整数像素。`map reference --image ABS_IMAGE --input ABS_GUIDE_JSON --output NEW_ABS_DIR --allow map-authoring --stage draft` 接受本地静态 PNG、JPEG 或 WebP。用 `design.landforms` 标主要高低和地貌，用 `design.ascents` 填出发区、目标地标和绕行方向。默认由程序选半径。需要只看轮廓时省略 `--stage`，需要保存独立叠图时加 `--delivery copy`。

在 `background` 点水面或背景，`foreground` 点代表性的陆地颜色，`keep` 保留局部小陆地，`omit` 忽略噪点。程序沿外海确认浅水，在浅水和干沙接近的地方限制扩张。与水同色的陆地样点只影响附近。程序会对岸线做局部圆角，识别独立礁石、主要地貌附近的岸崖与露岩。先看首图和 `paths.overlay` 叠图。需要调整时可用 `shallow` 取浅水色、用 `design.shallows` 圈浅水，或用 `corrections` 局部补陆或擦成背景。疑似取样错误、窄接缝和无效标记会在叠图中编号。

台地、山脊和低地先按少量标记拟合。想指定形状时给地貌加 `structure`，以 `{ kind: "area", boundary }` 圈范围，或以 `{ kind: "ridge", centerline }` 标脊线。还可给 `breakline` 标局部陡坡。用 `structureFromReference: false` 关闭地貌自动拟合、岸崖和贴岸露岩识别，`shorelineFromReference: false` 关闭按水色推断岸线，`surfaceFromReference: false` 关闭草地、林丛和干滩识别。网页「生成 → 参考图地形」提供取样、圈定浅水、画地貌或坡折线及几何诊断。MCP 可用 `sceneweave_map_preview` 的 `view: "overlay"` 查看叠图。

## diagnose
有结构问题时，用 `map diagnose --input ABS_JSON --allow map-authoring` 或 `sceneweave_map_diagnose` 检查轮廓、路线和地标。结果标出入水、转角冲突或挖填位置。需要完整地形和道路坐标时，用 `--geometry full` 或 MCP 的 `geometry: true`。想出图时复用这次检查的工程，可在诊断时给 `--output NEW_ABS_DIR` 或 MCP 的 `output`，再用 `map verify` 打开同一目录并出图。网页「只检查几何」支持直接调整失败路线，输入相同时「生成地图预览」会复用已检查的草稿。

火山的 `routeChecks` 记录入口到观测台及观测台到火口两段的净宽和接入证据。每段 `traversal` 给实际高差、水平距离及阶数。坡道要求高差最多为水平距离的一半。指定塌口时，`heightChecks` 会比较贯通低口和两侧岩缘。正式复核从保存工程重新测量。

## generate
文字题或已有完整请求时用 `map generate --stage draft`，或给 `sceneweave_map_generate` 传 `stage: "draft"`。`topReadyAt` 表示可打开草稿工程和实际正俯视。用进度输出或 `paths.preview` 找图。有地形高差时也会出斜俯视，可用 `oblique` 显式选择。MCP 的 `includePreview: true` 可把实际 PNG 随回执返回。

`map example river` 使用和网页「生成 → 自然地形 → 河谷」相同的地貌规则。要引导河流走向，用 `recipe.guide.river.centerlineMm` 按上游到下游放点，可指定 `widthMm`。用 `recipe.guide.woodland.boundaryMm` 圈林地。两处都用生成范围左上角起算的整数毫米。单独手绘地形时可给 `terrain` 操作加 `outline: "natural"`，程序沿草图塑形并保留与其他地形接合的轮廓。

先看用户点名的构图和通路。回执记录实际画风、比例、通行结果、地标中心与邻域高程。结构化室内的 `recipeReport` 给实际门、通过的净宽路线、桌椅组及服务台。正式复核从保存工程重新检查这些要求。有可定位的问题时，打开 `paths.diagnostic`，图片编号对应回执中的 `diagnosticMarkers`。MCP 可用 `sceneweave_map_preview` 的 `view: "diagnostic"` 和 `draft: true` 查看。预览、叠图和诊断按图像字节共享每个输出父目录下 64 MiB 的可回收缓存。用户要求留存草稿或诊断时可在草稿命令加 `--delivery copy`。自动绕行失败时可查看已生成的地形预览和原因。必需检查通过后可正式复核并保存。

探索场景回执的 `exploration` 列出公开通路的净宽、阻断、移动代价、水位和未装入的主要器具。有规划的工程在 `exploration.design` 返回入口到目标的完整实测净宽、距离、移动代价、钥匙可达性与路线取舍。钥匙检查先按存档的门状态走到钥匙和栅门，再在临时场景中验证开门通行。岗哨对比使用玩家投影中墙体与挡视物件的平面视线。缩小玩家图检查水岸、台阶、塌方和不同路线，切主持人图复核秘密位置。桥用 `deck` 选石板或木板，泵房可用 `facing` 指定设备朝向。

## revise
在 `map inspect` 或 `sceneweave_map_inspect` 查找公开对象和工程摘要。把 `projectHash`、楼层和修改交给 `map edit` 或 `sceneweave_map_edit`。用 `path-update` 加 `around` 改现有自动道路的一侧。用 `terrain-shape` 调起伏，`cover-zone` 铺地表，`scenery-zone` 布置林木、灌草或碎石，`scenery-density` 调已有组。手绘用同一工程提交 `{ "kind": "art-style", "style": "handDrawn" }`，对应网页「氛围 → 画风 → 手绘」。编辑默认使用毫米。

`terrain-edge-finish` 可套用或细调大样。用 `edit: { scope: "outline", style: "layered-bank" }` 套用整片，或用 `{ scope: "outline", patch: { widthMm: 1800 } }` 只调宽度。局部用 `{ scope: "span", from, through, patch: { grass: 0.55 } }` 沿轮廓选择起止边段，省略 `through` 时只选一段。请从 `map inspect` 的边界取点。局部只记改过的字段，`reset: ["grass"]` 使该项恢复跟随大样。网页从地形详情的「地形边缘大样」进入，也可多选地形统一套用。

精确布局先写 `room`，再用 `opening-at` 给出 `roomId`、墙面上开口中心 `at` 及 `widthMm`。共墙可给 `adjoiningRoomId`，外墙可给 `exterior: true`。程序按同批完成的实际墙段绑定门窗。旧工程用 `opening-presentation` 改双扇或门框样式，门洞原尺寸保留。用 `label` 给房间或坐标加公开标注。内置室内素材用 `map catalog --kind props --query TEXT` 或 `sceneweave_map_catalog` 查找。现有工程用 `map inspect --catalog props` 或 `--catalog materials`，MCP 对应 `request.catalog`。

编辑时带上额外需要满足的 `checks` 和 `heightChecks`。原生成请求声明的登高关系在生成候选复核时按实际路线检查。草稿中某条自动道路尚未生成时，可调整原请求的出发区、绕行侧或净宽再出候选。相邻场景与旧候选留在各自目录。

## deliver
画面可用后，用 `map verify --candidate ABS_DIR --output NEW_ABS_DIR --allow map-authoring --editor reopen`，或给 `sceneweave_map_verify` 传 `editor: true`。默认只写复验回执。仅读取原草稿工程和预览，缓存回收后可重绘同一画面。查看 `result.json` 的 `status: complete`、实际通路及重开记录。用户需要独立交付时，在复验或完整生成、编辑中加 `--delivery copy`，MCP 对应 `delivery: "copy"`。独立交付包含工程和已复核的视图。用 `delivery.markdown` 显示预览和工程。MCP 传 `includePreview: true` 可返回已复核 PNG。返回的 `storage` 报告产物写入、复用、缓存新增及回收字节。

如果已写出图和工程，复核遇到中断或像素差异，可对同一目录再次复核。通过 `error.phase` 和各视图记录查看具体失败位置。发现缺少斜俯视或图片本身损坏时，用 `map verify --previews redraw` 或 MCP 的 `previews: "redraw"` 从同一工程重绘并独立复核。若同一问题仍在，保留已满足验收的版本和具体差距。用户给了时间要求时，在约定时间内交付现有最完整的版本并说明未满足项。
