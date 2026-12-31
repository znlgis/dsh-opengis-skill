# @dsh-gis/dsh-opengis-skill

> **English summary** — A DeepSeek Harness bundle that packages the `gis/` skills of
> [opengis-skills](https://github.com/znlgis/opengis-skills) as installable, toggleable skills.
> The session catalog lists names and descriptions only; skill bodies and their
> `reference/*.md` files are loaded on demand. Vendored bodies stay byte-identical to
> upstream, and a separate `adaptations/` layer is appended when a skill is loaded —
> one DeepSeek Harness guidance block per skill plus a shared one (tool mapping,
> Windows rewrites, background jobs, artifact verification, consent gates,
> sandbox semantics, optional-plugin fallbacks). When the host exposes the `tools` service, the
> pack also registers `opengis_decide` (autonomous selection over 45 recipes, read-only local
> tool discovery, confirmation card via `userQuestions`, session confirmed-plan record) and a
> narrow `tools/pre-execute` guard that never blocks `run_code`/terminals and only checks
> directly recognizable GIS commands against the confirmed plan. A per-skill block must name at least
> two *core* harness tools and give a concrete probe command and a concrete verification
> command, so the layer stays about *this* harness instead of repeating tool-agnostic
> advice the upstream bodies already carry; optional-plugin tools (Agent Teams, desktop
> control, scheduled tasks) may be cited only together with their fallback. Upstream routing
> metadata (`metadata.category` and `metadata.tags` from the Agent Skills six-field
> frontmatter) is exposed on the provider candidate. Zero runtime dependencies: every
> asset ships inside the npm package.
>
> Compatibility: DeepSeek Harness `>=0.2.0-rc.2 <0.5.0-0`, verified end to end against
> `0.4.0-rc.2` (the running desktop build), `0.4.0-rc.1`, `0.3.0-rc.1` and `0.2.2-rc.5`; Node.js
> `>=22` for development only. MIT licensed.

DeepSeek Harness 的 **OpenGIS 技能包插件**：把 [opengis-skills](https://github.com/znlgis/opengis-skills) 中 `gis/` 分类的 GIS 技能打包成可安装、可启停的 DSH bundle。会话技能目录只列出名称与描述，技能正文与参考资料按需加载。

## 特性

- **覆盖 GIS 全链路（45 个技能）**：GDAL、GDAL API、QGIS（qgis_process / PyQGIS / QGIS Server）、GeoServer（含 REST API 与 Cloud）、GeoNode、MapServer、PostGIS、DuckDB Spatial、SpatiaLite、PROJ、ProjNet4GeoAPI、PDAL、GRASS GIS、WhiteboxTools、JTS、NetTopologySuite、Esri Geometry API（Java/.NET）、GEOS、Shapely、GeoPandas、GeoPipeAgent、OpenGisDAF、CesiumJS、OpenLayers、Leaflet、BruTile、Mapbox GL JS、MapLibre GL JS、MapLibre Native、deck.gl、Kepler.gl、GeoLibre、OpenDroneMap、STAC/COG/TiTiler、SharpMap、Mapsui、GeoTools、OpenGIS Utils（Java/.NET），以及 `opengis-all` 全流程索引。
- **按需加载**：注册的是 skill provider（`ctx.skills.registerProvider`），发现阶段只读 frontmatter；正文每次加载时读取，参考资料（`reference/*.md`）通过技能目录（resource base）相对解析。
- **零运行时依赖**：只用 Node 内置模块，不 import DSH 内部包；全部资产、适配文件与 1.0.0 的运行时模块随 npm 包分发，整个包解包后约 2.0 MB（技能资产约 910 kB），npm tarball 约 673 kB（169 个文件；以 `npm pack --dry-run` 为准）。
- **按运行时简化配置（v0.9.0）**：45 个技能不需要 45 个路径——同语言/同套装只配一次。`runtimes` 字段把可配置项收敛为 11 个：`python`、`java`、`dotnet`、`docker`、`node`（工作区目录）、`osgeo4w`、`qgis`（正式版）、`qgis-ltr`（LTS）、`whitebox`、`duckdb`、`opengis-daf`；一个 Python 解释器覆盖 5 个 Python 包技能，一个 JDK 覆盖 4 个 Java 技能，一个 .NET 覆盖 7 个 .NET 技能，一个 OSGeo4W 根目录覆盖 GDAL/PROJ/GRASS/PDAL/GEOS/SpatiaLite/MapServer，一个 QGIS 根目录覆盖 `qgis_process`/`qgis_mapserv.fcgi`/PyQGIS（正式版与 LTS 两条线任选其一或都装），Node 类 8 个技能无需配可执行文件只需项目 `node_modules`，Docker 配一次 CLI 并只显示 7 个服务配方（6 个带镜像要求，QGIS Server 由 QGIS 运行时提供）的镜像状态。`tools` 保留为高级的按库覆盖。
- **原生设置面板（v0.9.0 改版，v0.8.0 引入）**：bundle 同时导出浏览器端模块 `./client`（`dsh.client` 声明 `platform: "web"`），在 DSH Web 的 **Plugins → OpenGIS 技能包**详情页注册 `plugins.bundle.config` 槽位，提供五个页签：**运行时与工具**（默认；运行时/套装的检测状态、实际路径、版本、覆盖技能数、路径与 env 输入、清除；底部折叠“高级：按库覆盖”）、**技能目录**（场景/分组/显式技能/排除，发现策略/偏好顺序/超时/TTL/记住开关收进“高级：发现策略与偏好”折叠区）、**本机工具状态**（按类别分组：Java、.NET、Python、Node、OSGeo4W、QGIS、独立工具、容器与服务）、**服务与镜像**（Docker 与 7 个服务配方——其中 6 个带镜像要求，QGIS Server 由 QGIS 运行时提供——的镜像已存在/缺失/未探测，只显示不自动拉取）与**已记住的偏好**（按运行时与按库覆盖两组，可分别移除或清空）。Host 侧 `lib/panel.js` 通过 `webServer` 注册同源前缀路由 `/opengis-skill/*`（`auth: "required"`），保存配置走 DSH 的 `configEditor.edit()` 写回 profile 并沿用普通字段的重新加载生命周期；`opengis_decide`、守卫与面板共享同一运行时，面板里的“重新探测工具”立即反映到工具结果。无 `webServer` 的宿主（无头、旧版）不注册路由，行为不变；不依赖构建工具，React 取自宿主共享模块表。
- **可同步上游**：`npm run sync` 从 opengis-skills 检出复制资产，记录上游 commit 与每个文件的 SHA-256 到 `upstream.json`，并重新生成本文下方技能清单。
- **可启停**：单包同时是 bundle 与插件（`dsh.bundle.patch` 插入自身行），在 Plugins 里启用/停用即可。
- **分层适配 DSH**：`assets/` 保持上游逐字节快照（SHA-256 清单可校验），DSH 专属建议单独放在 `adaptations/`：`common.md` 是通用执行约定（技能加载与索引型入口、引用分段读取、长任务与后台作业、Windows 改写、随包运行时没有 GIS 绑定、先探测再执行、多步编排、可选插件能力、GUI 验证边界、产物验证、`present` 交付、`ask_user_question` 确认、沙箱与审批、外部资料、失败定位）。命令执行分工与输出截断说明直接指向宿主工具描述，不在这里重述。`<skill>.md` 是该技能的执行建议（按需读哪个 reference、命令跑在哪、先探测什么版本、产物怎么验证、哪些操作要先确认）。加载技能时由 provider 把两段拼到正文之后，技能正文保持原样。
- **适配层强制体现 harness**：每个 `<skill>.md` 必须 900–4000 字符、含 5 个固定要点（加载与引用 / 执行环境 / 先探测版本 / 验证产物 / 风险与权限），至少点名 **2 个核心工具**（`skill`、`bash`、`read`、`job_output`、`read_image`、`ask_user_question` 等官方分发自带工具），并且「先探测版本」「验证产物」两条必须各带一条反引号命令——只写「检查一下」会被 `npm run validate` 拒绝。工具白名单按来源拆成 `CORE_TOOLS`（DSH 官方分发自带的工具）与 `OPTIONAL_TOOLS`（第三方插件如 `ops_bash`、PTC 专属的 `run_code`、桌面控制、定时任务、MCP 资源等），可选工具不计入最低数，且必须与「没有就退回」的备份方案一起写。
- **可用性靠结构而不是篇幅**：每个 `<skill>.md` 至少 4 个要点必须拆成两格缩进的子条目、全文至少 8 条子条目（`MIN_NESTED_LABELS` / `MIN_NESTED_BULLETS`）。一条 600 字的段落在模型眼里是一整块，拆成「先查什么 → 怎么判 → 失败怎么办」的子条目才用得起来。`common.md` 里点名的每个可选工具，所在行必须同时给出没有该插件时的退路。
- **上游路由元数据透出**：provider 解析上游 frontmatter（四个顶层字段，另有可选的 `compatibility`/`allowed-tools`）里的 `metadata.category` 与 `metadata.tags`，连同本地 groups 与 keywords 一起作为 candidate 的 `metadata` 交给宿主（`SkillCandidate.metadata`）。DSH 的注册表把它当作 provider 私有数据原样保存、不渲染进模型目录，因此模型可见的路由依据始终只有名称与 `description`；解析器同时保留字段顺序，供校验确认没有引入规范外字段。
- **中文触发词与分组**：本地 `lib/taxonomy.js` 为每个技能维护 3–6 个请求原话（「格式转换」「洼地填充」「移动端地图」），作为 `metadata.keywords` 交给宿主；`metadata.groups` 同时给出技能分组并驱动插件配置过滤（`groups`）。这两个键是本包添加的，宿主不认也只是忽略；模型侧命中的仍是英文 `description`，因此路由测试衡量的是「描述 + 触发词」这层判据是否还分得开，而不是网关真的按关键词排序。
- **可裁剪目录**：插件配置支持 `scenario` / `groups` / `skills` / `exclude` 四个字段，写错的场景名、组名或技能名会直接报错而不是静默返回错误的目录。浏览器地图会话写 `scenario: web` 即可，不必为 GeoServer 与 PostGIS 的描述付上下文；当前配置下的目录开销由 `diagnose()` 的 `catalogTokens` 给出。
- **可诊断**：`npm run diagnose`（或 `node -e` 一行 import 包根调用 `diagnose()`）只读地报告技能数、可见数、缺失技能、降级技能、悬空引用、`upstream.json` 的 SHA-256 不符项、目录 token 估算与本机 DSH 版本，以及工具发现结果（`tools` / `discovery` / `runtimes`，只读参考已记住的偏好文件）、归一化配置（`config`）、偏好文件只读快照（`preferences`，含 `exists` / `error`，不会改写或备份用户文件）与配方覆盖检查（`recipes`，含 `complete`/`missing`/`extra`/`skipped`）；`healthy` 为 false 时退出码为 1，可以直接当门禁用。适配文件缺失不再让整个技能加载失败，而是降级为「上游正文 + 通用约定」并出现在诊断里。
- **交叉引用校验**：`npm run check:citations` 检查适配层指向的技能确实存在（`加载 `x`` 与 `skill({ name: "x" })` 两种写法）、以及引用的三段式版本号能在该技能正文里找到——上游重同步后最容易出现的就是这两类悬空引用。
- **自主选型与先确认后执行（v0.7.0，`opengis_decide`）**：宿主提供 `tools` 服务时通过 `ctx.inject(["tools"], …)` 可选注册一个工具 `opengis_decide`（`host: "independent"`，原生 ToolDefinition，不 import DSH 内部包）：结合任务能力、用户显式指定的库/用法与本机工具发现结果，给出主选方案、1–2 个备选方案、绝对可执行路径、子进程 env 与用法要点；未指定库（G1）或只指定库（G2）时用 `userQuestions.ask` 确认卡片请用户选择，用户指定库和用法（G3）时用法原样保留、无阻塞/风险直接 `direct`，指定库不可用（G4）时不静默换库并给出“填写已有安装路径 / 安装后重试 / 改用其他库 / 取消”。`inspect: true` 返回只读的发现/配置快照。确认后按方案路径/用法执行，并记录会话已确认方案；取消不执行、不记忆。
- **本机工具发现（只读）与偏好**：`lib/recipes.js` 为 45 个技能登记能力标签、库别名、可执行文件、Python/Node 模块、Docker 镜像、用法模板与版本/安装提示；`lib/probe.js` 按“显式配置 > 已确认偏好 > PATH 与 `discovery.extraPaths` > 常见安装目录 > Python 绑定 > 工作区 Node 依赖 > 随包技能”探测，固定参数 `--version`、默认 3 秒超时（Python import/QGIS 独立放宽）、结果带来源与已检查位置、默认 5 分钟 TTL 缓存（从探测完成时刻起算）；Python 导入探测使用 `-B` 与中性工作目录，Node 依赖仅在 `node_modules` 已安装时算 found（仅声明时 `installed:false` 并提示安装），Docker 镜像检查区分镜像缺失/守护进程不可达/权限不足；不联网、不安装、不递归扫描。用户选择“记住”的路径写入 `$DSH_HOME/plugin-data/opengis-skill/preferences.json`（原子写、损坏备份 `.bak`、不可写退化内存、拒绝凭据类 env）；`remember.enabled: false` 时“填写已有安装路径”只在当前插件实例内存中生效、不落盘（同实例会话共享，重载/重启失效；设置面板的清除/移除操作也会一并清掉这层内存覆盖）。本机实测 GDAL/PDAL 在 `C:\OSGeo4W\bin`，所以“未在 PATH 找到”不等于“未安装”。
- **预执行守卫（`tools/pre-execute`）**：只检查可直接识别的 GIS 命令/脚本调用（配方可执行文件、绝对路径、Python 导入 GIS 绑定、空间 SQL、安装 GIS 依赖）；**永不拦截 `run_code`**；`bash`/`pwsh`/`terminal_send` 等 shell 命令工具中可直接识别的 GIS 命令按本规则检查（只读探测、纯查询与无关调用放行，真正的 GIS 实操需匹配已确认方案）；GIS 实操在当前会话存在匹配的已确认/直通方案时放行，否则以“需先调用 `opengis_decide` 完成选型与确认…”拒绝；识别不确定时放行。守卫只校验，不改写参数，也不替代宿主审批与沙箱。
- **可选装配与降级**：`inject` 仍只有 `["skills"]`；无 `tools` 的最小宿主行为与 v0.6.2 相同；子代理（`DELEGATED_CALLER`）或宿主无 `userQuestions` 时返回 `status: "needs-confirmation"` 的完整草案而不崩溃；偏好文件不可写不影响主流程。工具装配时同时监听宿主的 `agent/inbox/claimed` 事件：新用户消息开启新任务或显式换库/换用法时，当前会话的已确认方案立即失效（短确认语与纯追问沿用，重启后内存表清空）。

## 兼容性

- **DeepSeek Harness**：`>=0.2.0-rc.2 <0.5.0-0`（`package.json` 的 `engines.dsh`）。本包通过 Host 提供的 `ctx.skills` 注册 provider，遵循 `@deepseek-ai/dsh-skill` 的 registry API 与 candidate/definition 契约。**已实测版本：`0.4.0-rc.2`（当前桌面发行版）、`0.4.0-rc.1`、`0.3.0-rc.1` 与 `0.2.2-rc.5`**——各版本的 `registerProvider((control) => provider)`（含注册级 `signal` 与可选 `invalidate`）、`list()` 的完整数组简写、`get()` 的 `SkillDefinition | undefined` 返回值、`BUNDLED_SKILL_RANK = 600`、`SkillCandidate.metadata` 以及 `validateCandidate`/`validateDefinition` 的校验规则都与本包实现一致；0.3.0-rc.1 新增的可选字段 `whenToUse` 与本包无关，不构成破坏；0.4.0-rc.1 的 `dsh-skill` 契约未变，但 web 预设给 `dsh-tool-subagent-control` 配了 `interrupt: false`，`interrupt_agent` 默认不再暴露，因此它从 `CORE_TOOLS` 移入 `OPTIONAL_TOOLS`；`0.4.0-rc.2` 另补齐了工具链集成、面板/客户端单元测试与版本区间守卫证据。更早或更晚的版本只在 `engines.dsh` 声明的范围内被**假定**兼容，未逐一验证。
- **版本区间为什么这样写**：DSH 在挂载插件行之前用 `semver.satisfies(runtime, engines.dsh, { includePrerelease: true })` 判定兼容（`dsh-app-boot` 的 `lib/types/plugin-compatibility`），不满足时**整行拒绝**、技能目录直接消失且不给任何豁免提示。上界写 `<0.5.0-0` 而不是 `<0.5.0`：前者把 0.5 的预发布也挡在外面，后者会把它们放进来。这条判定由 `test/dsh-engines-range.test.mjs` 守住：它借用**本机安装的那份 semver** 跑与宿主相同的调用，断言「当前运行版本满足声明」「每个 `verified` 版本都满足声明」「区间仍拒绝下一条发行线（如 `0.5.0-0`、`0.5.0-alpha.1`、`0.5.0`）」「当前发行线有实测记录」；另有一组不依赖本机 DSH 安装的纯 Node 区间校验在 CI 上同样执行。`assumed` 区间不再覆盖任何已实测版本（`>0.4.0-rc.2 <0.5.0-0`）。
- **兼容性证据是机器可读的**：`package.json` 的 `dsh.compatibility` 列出实测版本与对应测试文件（`verified[].evidence`），`assumed` 写清哪些区间只是声明、为什么。`npm run compat:report` 重新执行 6 个证据套件（`dsh-contract`、`dsh-integration`、`dsh-engines-range`、`dsh-tools-integration`、`panel`、`client-panel`）并生成 [docs/compatibility.md](./docs/compatibility.md)（含生成时间、命令、退出码与通过/失败数；执行不了的套件写 `not-run` 与原因，超时/信号终止记 `fail`，不会伪造 pass；`--out` 缺值或未知参数退出 2 且不写文件）。`npm run validate` 会核对 `verified[].evidence` 指向的文件真实存在，所以证据不会退化成散文。
- **candidate `metadata`**：宿主契约里的 `SkillCandidate` 与 `SkillDefinition` 都声明了可选的 `metadata`。本包**有意只放在 candidate 上**：registry 的 `toSummary()` 会把它从 `list()` 摘要中丢弃，`skill` 工具渲染也只读名称、描述与正文，所以 definition 不携带它是设计选择而非契约限制；多带一个字段只会增加无谓的载荷。
- **Node.js**：`>=22`（`engines.node`）。仅开发脚本与测试需要，插件本身运行在 DSH 内。
- **运行时依赖**：无。`dependencies` 为空，只使用 Node 内置模块，不 import DSH 内部包。

## 技能清单

<!-- skills:count:start -->
共 **45** 个技能，描述取自上游 frontmatter。
<!-- skills:count:end -->

<!-- skills:start -->
| Skill | Description (upstream frontmatter) |
| --- | --- |
| `brutile` | Use when fetching or enumerating map tiles in .NET with BruTile 6.0.0 — HttpTileSource over HttpClient, KnownTileSources.Create, ITileSchema.GetTileInfos for a viewport and resolution, MbTilesTileSource for offline MBTiles, or wiring tiles into Mapsui/SharpMap. Also for missing 'BruTile.Desktop' packages, CS0246 on KnownTileSources, MBTiles SQLite native load failures, and 404s from inverted TMS/OSM y-axis. |
| `cesiumjs` | Use when building browser-based 3D globes, 3D Tiles, CZML/time-dynamic data, or glTF models with npm cesium 1.147.0 — Viewer, Cesium3DTileset, Ion token (Cesium.Ion.defaultAccessToken), CESIUM_BASE_URL for Workers/Assets/Widgets, GCJ-02 tile offset, or debugging a black screen after a Vite/Webpack build. |
| `deck-gl` | Use when visualizing large geospatial datasets in the browser with deck.gl 9.4.1 — ScatterplotLayer/GeoJsonLayer, HexagonLayer/ScreenGridLayer aggregation, MVTLayer/TileLayer, @deck.gl/mapbox MapboxOverlay over MapLibre, or debugging blank canvases, stale data props and mismatched @deck.gl/* subpackage versions. |
| `duckdb-spatial` | Use when doing spatial analysis inside a DuckDB database or SQL pipeline — INSTALL spatial / LOAD spatial, ST_Read over Shapefile/GeoPackage/GeoJSON, ST_Point/ST_GeomFromText, ST_Intersects/ST_Contains/ST_Buffer joins, ST_Area_Spheroid, ST_AsMVT tiles, DuckDB-WASM; also for 'Extension spatial is not installed' or spatial function does not exist, GEOMETRY vs WKB_BLOB friction, CRS type modifiers, and exporting query results to GeoParquet. GEOMETRY became a built-in type in DuckDB 1.5. |
| `gdal` | Use when processing geospatial raster/vector data via GDAL/OGR CLI — ogr2ogr format conversion (Shapefile/GeoPackage/GeoJSON), gdalwarp reprojection, gdal_translate, gdal_calc.py NDVI, COG, mosaicking, DEM contours, gdalinfo -json checks — or diagnosing "not recognized as a supported file format"; also covers the 3.11+ unified gdal raster / gdal vector CLI. |
| `gdal-api` | Use when programming against GDAL/OGR in C, C++, Python, Java, or .NET — raster/vector I/O, gdal.UseExceptions, OGRSpatialReference transforms, gdal.Translate / gdal.Warp, VRT/COG, or fixing "no driver registered" and UnsatisfiedLinkError; C++ gdal-config, Maven org.gdal:gdal 3.13.0, NuGet MaxRev.Gdal.Core. |
| `geolibre` | Use when scripting or self-hosting the GeoLibre GIS app — geolibre Python anywidget (Map/add_geojson/add_cog/save_project), geolibre-mcp stdio server for AI agents, ghcr.io/opengeos/geolibre Docker image, DuckDB-WASM SQL workspace, ?data= and ?url= deep links; also for a blank window on Linux WebKitGTK, sidecar path not allowed from GEOLIBRE_CONVERSION_ROOTS, and Jupyter relay not connected. GeoLibre 3.7.0. |
| `geometry-api-java` | Use when working with Esri geometry types (Point, Polyline, Polygon, Envelope) in Java — GeometryEngine, com.esri.geometry:esri-geometry-api:2.2.4, WKT/WKB/GeoJSON/Esri JSON I/O, geodesic distance; also when GeometryEngine has no intersects or WKB method and you need OperatorFactoryLocal, or when 2.3.1 coordinates fail to resolve on Maven Central. Esri Geometry API for Java. |
| `geometry-api-net` | Use when working with Esri geometry types (Point, Polyline, Polygon, Envelope) in .NET/C# — GeometryEngine, NuGet OpenGIS.Esri.Geometry.Core 1.0.9, WKT/EWKT, WKB, GeoJSON and Esri JSON I/O, System.Text.Json converters, geodesic distance; also for unclosed polygon rings, Geometry base-class casts after overlay, or the retired Esri/geometry-api-net repo. Esri Geometry API for .NET. |
| `geonode` | Use when deploying or automating GeoNode 5.1.1 — docker compose with create-envfile.py, geonode/geonode:5.1.1 image, django4geonode logs, /api/v2/resources and /api/v2/uploads/upload (action=upload\|replace\|upsert\|create), OGC WMS/WFS links from resource.links[], geonode-project customization; also for 502 after compose up, 'GeoNode has no attribute' after upgrade, and upload 401/403 with Basic vs Bearer auth. |
| `geopandas` | Use when doing vector spatial analysis in Python — gpd.read_file/to_file via pyogrio (GPKG, Shapefile, GeoParquet 2.0), sjoin/sjoin_nearest, overlay, clip, dissolve, make_grid, to_crs vs set_crs, gdf.plot choropleth; also for CRSError from a missing PROJ data dir, area/distance computed in degrees, or GeoDataFrame geometry-column conflicts. GeoPandas 1.2.0 extends pandas DataFrames with geometry columns. |
| `geopipe-agent` | Use when building YAML GIS pipelines with GeoPipeAgent — geopipe-agent validate/run, io.read_vector to vector.buffer to io.write_vector chains, 36 built-in steps (33 analysis + 3 passthrough), qc.geometry_validity/attribute_completeness/topology, native_python\|qgis_process\|gdal_cli backends, $step.output refs; also for validate not-registered errors, silent when-condition skips, and resolve/knowledge gaps. 0.1.0, source install only (not on PyPI). |
| `geos` | Use when working with the GEOS C/C++ geometry engine that powers PostGIS, QGIS, Shapely and GDAL — GEOSGeomFromWKT/GEOSIntersection/GEOSBuffer/GEOSMakeValid C API, geos::geom C++ API, OverlayNG robustness, GEOSPrepare and GEOSSTRtree, or debugging TopologyException and self-intersection. |
| `geoserver` | Use when deploying GeoServer 3.0.x to publish WMS/WFS/WMTS/WCS/MVT, or configuring SLD/CSS styles, RBAC security, and GeoWebCache seeding. Covers geoserver-3.0.2-bin.zip, docker.osgeo.org/geoserver:3.0.2 on Java 17/21, /rest/about/version.json, blank GetMap from wrong native bounds, and Shapefile charset mojibake. |
| `geoserver-cloud` | Use when deploying GeoServer Cloud 3.0.2.1 on Docker Compose or Kubernetes — gateway serving WMS/WFS/WCS/WPS/GWC microservices under /geoserver/cloud, PgConfig vs datadir backends, RabbitMQ config-bus sync, Helm chart geoservercloud 3.0.3, and diagnosing 502s via actuator/health and Consul registration. |
| `geoserver-rest-api` | Use when automating GeoServer 3.0.2 over REST — POST /rest/workspaces, datastores, featuretypes, PUT Shapefile ZIP to file.shp, GeoTIFF to coveragestores, upload SLD as application/vnd.ogc.sld+xml, ?recurse=true deletes. curl -u admin:geoserver, single-key JSON like {"workspace":{...}}, 401 on POST but 200 on GET, GWC cache masking style changes. |
| `geotools` | Use when building Java GIS apps on GeoTools 35.2 (JDK 17) — org.geotools:gt-main / gt-shapefile / gt-geopkg / gt-epsg-hsql from repo.osgeo.org (not Maven Central), CQL/ECQL filters, CRS.decode plus JTS.transform reprojection, StreamingRenderer PNG output, and disposing DataStore/SimpleFeatureIterator. |
| `grass-gis` | Use when doing GIS geoprocessing with GRASS GIS headlessly — grass --exec and --tmp-project for servers and CI, g.region computational region management, r.* raster, v.* vector, r3.* 3D raster and t.* temporal modules, r.import/v.import data import, or Python scripting with grass.script, grass.script.array and grass.tools. |
| `jts` | Use when doing precise 2D computational geometry in Java with org.locationtech.jts:jts-core 1.20.0 — GeometryFactory construction, contains/intersects predicates, overlay via OverlayNGRobust, buffer, STRtree and PreparedGeometry speedups, WKT/WKB/GeoJSON I/O, and fixing TopologyException or unclosed rings. |
| `kepler-gl` | Use when building React/Redux web apps or Jupyter notebooks for large-scale geospatial visual exploration with Kepler.gl 3.3.0-alpha.20 — @kepler.gl/components KeplerGl, @kepler.gl/actions addDataToMap, @kepler.gl/processors processGeojson/processCsvData, and the Python keplergl widget. Also for fixing blank maps from a missing reducer or wrong getState (react-redux 'Could not find ... in the context of Connect(...)'), Mapbox token basemap errors, and oversized addDataToMap payloads. |
| `leaflet` | Use when adding lightweight 2D tile maps to web pages with leaflet 1.9.4 — L.map/L.tileLayer, markers, popups, GeoJSON overlays, layer control, [lat, lng] ordering, or debugging blank maps, broken default marker icons after bundling, and sizing fixed by invalidateSize(). |
| `mapbox-gl-js` | Use when building vector web maps with mapbox-gl 3.34.2 — WebGL rendering, Style Spec layers, data-driven expressions, setTerrain raster-dem, fill-extrusion, or debugging 401 'A valid Mapbox access token is required', 'Style is not done loading', and pk./sk. token handling. Note: v2+ is proprietary under Mapbox TOS and requires a token; MapLibre GL JS is the open-source fork. |
| `maplibre-gl-js` | Use when building open-source vector web maps with maplibre-gl 6.17.0 — Map/addSource/addLayer, Style Spec v25 layers, data-driven expressions, raster-dem terrain with setTerrain, setSky, setMissingStyleImageResolver, addProtocol for PMTiles, or debugging v6 ESM-only import errors, 'WebGL2 is required', blank maps after setStyle and style-spec expression warnings. MapLibre GL JS is the BSD-3-Clause fork of Mapbox GL JS and needs no access token. |
| `maplibre-native` | Use when embedding GPU-accelerated vector maps natively in Android, iOS, macOS, Linux, Windows or Node.js with MapLibre Native (C++ core, BSD-2-Clause) — org.maplibre.gl:android-sdk MapView/MapLibre.getInstance/getMapAsync, CocoaPods MapLibre MLNMapView, @maplibre/maplibre-gl-native mbgl.Map render, offline caching, Bazel/CMake builds, or debugging green map screens, missing submodules and NDK build failures. |
| `mapserver` | Use when publishing WMS/WFS/WCS/OGC API Features from a MapServer 8.6.6 .map mapfile — MAP/LAYER/CLASS/STYLE objects, STATUS/PROJECTION/EXTENT errors, WEB.METADATA wms_enable_request and wfs_enable_request, SLD binding, FastCGI plus MS_MAP_PATTERN hardening, and blank GetMap / "No query information to decode" symptoms. |
| `mapsui` | Use when embedding interactive 2D maps in .NET desktop (WPF/WinUI/WinForms) or mobile (MAUI/Avalonia/Blazor) apps with Mapsui 5.1.0 (net8.0/net9.0) — Mapsui.Wpf/Mapsui.Maui packages, Map and Layers, OpenStreetMap.CreateTileLayer, Shapefile/GeoJSON via Mapsui.Nts, SphericalMercator.FromLonLat, or fixing a blank MapControl. |
| `nettopologysuite` | Use when doing 2D computational geometry in .NET with NuGet NetTopologySuite 2.6.0 — GeometryFactory with SRID, Contains/Intersects predicates, Intersection/Union/Buffer overlays, STRtree, GeometryFixer, WKT/WKB/GeoJSON I/O, Shapefile via IO.Esri, and EF Core spatial queries on SQL Server/Npgsql. |
| `opendronemap` | Use when turning drone/aerial imagery into orthophotos, DSM/DTM, point clouds or 3D Tiles with OpenDroneMap — odm CLI via docker run --project-path, --dsm --dtm --orthophoto-resolution --pc-quality --3d-tiles, WebODM 4.0.0 compose, /api/token-auth/ and /api/projects/{id}/tasks, pyodm Node('localhost',3000); also for 'odm_orthophoto.tif' outputs and out-of-memory failures. |
| `opengis-all` | Use when navigating end-to-end GIS workflows — GDAL CLI/API (ogr2ogr, gdalwarp, gdal_calc.py), qgis_process and PyQGIS analysis, GeoServer REST publishing, and OpenLayers/CesiumJS visualization. One-stop index covering the complete open-source GIS data pipeline. |
| `opengis-daf` | Use when building JSON-plan GIS analysis or QC pipelines with OpenGisDAF (.NET 10 / C# 14) — daf validate/run, operators buffer/clip/intersect_check/containment_check/coordinate_transform, DAG upstream bindings, GeoJSON/Shapefile/PostGIS sinks, qcMode QC reports, AssemblyLoadContext plugins; also for "zero tests ran" exit code 5, missing --recurse-submodules GDAL build errors, or PostGIS Layer already exists. Plan-driven ETL. |
| `opengis-utils-for-java` | Use when needing common GIS utilities in Java — OguLayerUtil layer read/write, GeometryUtil 60+ ops, CrsUtil CGCS2000 (EPSG:4490, 4502-4554), Shapefile/GeoJSON/FileGDB/PostGIS/land TXT I/O, topology validation; also for GDAL UnsatisfiedLinkError on gdal_jni, missing osgeo repo on GeoTools, or resolving com.znlgis.ogu4j:ogu4j:1.0.0 that is not on Maven Central. OGU4J. |
| `opengis-utils-for-net` | Use when needing common GIS utilities in .NET/C# — OguLayerUtil ReadLayer/WriteLayer/ConvertFormat, GeometryUtil 50+ ops, CrsUtil CGCS2000 transforms, Shapefile/GeoJSON/FileGDB/GeoPackage/KML/PostGIS I/O; also for Unable to load DLL gdal / DllNotFoundException, GBK shapefile mojibake, or ArgumentException from Geojson2Wkt on a whole FeatureCollection. OpenGIS.Utils 1.1.2. |
| `openlayers` | Use when adding interactive 2D maps to web apps with npm ol 10.11.0 — Map/View, fromLonLat to EPSG:3857, WMS/WMTS/XYZ sources, MVT with featureClass, Draw/Modify/Snap interactions, or debugging blank layers (missing setStyle), offset centers and ol/... module-not-found errors. |
| `pdal` | Use when processing point cloud data (LAS/LAZ/BPF/EPT/COPC) via CLI or Python — pipeline JSON workflows, format conversion, reprojection, cropping, outlier removal, ground classification (SMRF), and DEM generation from LiDAR. PDAL (Point Data Abstraction Library) is the point cloud equivalent of GDAL: pdal info/translate/pipeline commands plus pdal.Pipeline Python bindings. |
| `postgis` | Use when extending PostgreSQL with PostGIS 3.7.0 — geometry/geography/raster types, GiST and KNN distance-operator indexes, ST_Intersects/ST_Buffer/ST_Transform/ST_AsMVT, shp2pgsql -I and raster2pgsql import, and fixing "Operation on mixed SRID", slow spatial joins, and invalid polygons with ST_MakeValid. |
| `proj` | Use when transforming coordinates or inspecting CRS definitions from the command line — cs2cs, projinfo -s/-t, proj projection math, cct, EPSG lookup, datum shift with grid files, WKT/PROJJSON export, or debugging "Cannot find proj.db" and latitude-first axis order. PROJ 9.9.0: the OSGeo engine behind GDAL/QGIS, with the proj.db SQLite database. |
| `projnet4geoapi` | Use when transforming coordinates or reading CRS definitions in .NET with ProjNet 2.1.0 (NuGet ProjNet, repo ProjNet4GeoAPI) — CoordinateSystemFactory.CreateFromWkt, CoordinateTransformationFactory.CreateFromCoordinateSystems, MathTransform.Transform, CoordinateSystemServices SRID registration. Also for 'no suitable transformation' / null from GetCoordinateSystem, EPSG codes beyond 4326 and 3857 returning null, and SharpMap projects needing the legacy ProjNet4GeoAPI 1.4.1 GeoAPI build. |
| `pyqgis` | Use when scripting QGIS with Python — QgsApplication standalone init, QgsVectorLayer / QgsRasterLayer loading, processing.run after Processing.initialize(), QgsGeometry / QgsExpression, QgsMapSettings rendering and QgsLayoutExporter PDF/PNG export, qgis._3d, or debugging "import qgis.core" failures. PyQGIS for QGIS 4.2.3 and LTR 3.44.15 (use the interpreter bundled with QGIS, not system Python). |
| `qgis-process` | Use when running QGIS geoprocessing headless via qgis_process — native:buffer / native:reprojectlayer / native:clip, qgis_process list / help --json / run --json, .model3 models and .py scripts, batch CI pipelines, or debugging "Algorithm ... not found!"; includes QT_QPA_PLATFORM=offscreen and the qgis/qgis images (stable 4.2, ltr 3.44). |
| `qgis-server` | Use when publishing QGIS projects (.qgs/.qgz) as OGC web services — WMS GetMap/GetPrint, WFS and WFS-T, WMTS, OGC API Features via qgis_mapserv.fcgi with Apache mod_fcgid, Nginx, or Docker, plus QGIS_SERVER_* tuning (MAX_THREADS, PARALLEL_RENDERING, LOG_STDERR); covers "Service unknown or unsupported" and MAP/GetCapabilities checks. QGIS 4.2.3 and LTR 3.44.15. |
| `shapely` | Use when doing computational geometry in Python — shapely.intersection/union/buffer/convex_hull/simplify, STRtree queries, from_wkt/to_wkt/to_geojson, make_valid, GEOS-gated ops (coverage_clean, split); also for TopologyException on self-intersecting polygons or OOP vs function buffer quad_segs mismatch. Shapely 2.2.0 binds GEOS. |
| `sharpmap` | Use when rendering 2D maps in legacy .NET Framework 4.7.2 WinForms or ASP.NET WebForms apps with SharpMap 1.2.0 — Map.GetMap() to PNG, ShapeFile/PostGIS providers, VectorLayer with CustomTheme, TileAsyncLayer via BruTile, ProjNet4GeoAPI transforms, or debugging blank output and GDI+ handle leaks. New projects should use Mapsui. |
| `spatialite` | Use when adding spatial SQL to a single-file SQLite database with SpatiaLite — mod_spatialite loading, InitSpatialMetaData, AddGeometryColumn, CreateSpatialIndex/MbrWithin, ST_Transform and GEOS predicates, spatialite_tool or ogr2ogr import of Shapefile, and GPKG fallback; also for 'no such module: mod_spatialite', 'no such function: InitSpatialMetaData', and 'the SPATIALITE_SECURITY environment variable' errors. libspatialite 5.1.0. |
| `stac-cog-titiler` | Use when building cloud-native imagery pipelines with STAC 1.1.0, Cloud Optimized GeoTIFF and TiTiler 2.4.0 — rio cogeo create/validate, pystac-client search, stac-fastapi 7.1.1 with stac-fastapi-pgstac 7.2.1, uvicorn stac_fastapi.pgstac.app:app, titiler.application /cog and /stac tilejson endpoints, MosaicJSON mosaics, or debugging HTTP 416 range errors, blank tiles from band index mismatch and 403 on private object storage. |
| `whitebox-tools` | Use when doing advanced raster, terrain or LiDAR geoprocessing with WhiteboxTools v2.4.0 — whitebox_tools --run=Slope/FillDepressions/BreachDepressions/FlowAccumulationFullWorkflow/Watershed/ExtractStreams, lidar_* tools for LAS point clouds, or the whitebox (whitebox-python 2.3.6) WhiteboxTools wrapper in Python. Also for 'whitebox_tools: command not found', mismatched Python frontend versions, and missing DEM/flow-accumulation intermediate outputs. |
<!-- skills:end -->

## 安装

### 方式一：Plugins 界面（本地目录，适合开发）

1. 在 DSH 中打开 **Plugins / 插件** 页面，选择安装 bundle（本地目录方式）。
2. 目标填**包根目录**的绝对路径，也就是包含 `package.json` 的目录，例如 `D:\path\to\dsh-opengis-skill`。
3. 安装后在列表中找到 **OpenGIS 技能包** 并启用；记录写入当前所选 profile 的插件配置。
4. 本地目录方式直接引用源码目录，改动会随重载生效，适合开发与试用；正式使用建议走下面的 npm 方式，便于升级与版本校验。

### 方式二：npm

```bash
dsh plugin --profile <profile> add @dsh-gis/dsh-opengis-skill
```

安装后在 Plugins 页面启用该 bundle。卸载：

```bash
dsh plugin --profile <profile> remove @dsh-gis/dsh-opengis-skill
```

- desktop profile 由 Electron 应用独占，推荐直接使用 Plugins 界面操作。
- 安装、升级或启停之后，需要重载/重启 dsh，并**新开会话**，技能目录才会反映最新状态（bundle 与技能目录在会话启动时装配）。
- 升级到新版本后同样需要重载 + 新会话；本地目录方式改动 `package.json` 或 `assets/` 后也一样。

## 使用

- 技能目录只列出每个技能的名称与描述；模型用 `skill("gdal")` 之类的调用加载，用户也可以在输入框直接输入 `/gdal`。
- 常用入口：
  - `opengis-all` — 端到端 GIS 流程索引（GDAL → 处理 → GeoServer → 可视化）；
  - `gdal` / `gdal-api` — 命令行与编程式栅格/矢量处理；
  - `qgis-process` / `pyqgis` — QGIS 批处理与二次开发；
  - `geoserver` + `geoserver-rest-api` — 发布与管理 OGC 服务；
  - `postgis` / `duckdb-spatial` / `spatialite` — 空间数据库；`proj` — 坐标转换；
  - `whitebox-tools` / `grass-gis` / `pdal` — 地形水文、点云批处理；
  - `geonode` / `geoserver` / `mapserver` / `qgis-server` — 发布 OGC 服务；
  - `openlayers` / `leaflet` / `maplibre-gl-js` / `mapbox-gl-js` / `cesiumjs` / `deck-gl` / `kepler-gl` / `geolibre` — Web 2D/3D 可视化；`maplibre-native` — Android/iOS/桌面/Node 原生渲染；
  - `geos` — GEOS C/C++ 几何内核（PostGIS/QGIS/Shapely 的底层）；
  - `opendronemap` — 无人机影像摄影测量（正射/DSM/点云/3D Tiles）；`stac-cog-titiler` — 影像云原生链路（STAC + COG + TiTiler）。
- 加载结果会给出该技能的 **Base directory**；正文中的 `reference/*.md` 与 `../<其他技能>/SKILL.md` 相对链接都据此解析。因为全部技能资产随同一个包一起分发，跨技能链接不需要额外安装或配置。
- **GIS 实操走 `opengis_decide`**（宿主提供 `tools` 时自动注册，无需额外安装）：模型先调用 `opengis_decide({ task: "把这个 Shapefile 转成 GeoPackage" })`，按返回的已确认方案（绝对路径、env、用法）执行；指定库与用法（如“用 `gdalwarp -t_srs EPSG:3857` 重投影”）时直通；只读查看本机工具用 `opengis_decide({ inspect: true })`；没有该工具的旧宿主退回按技能目录与 `adaptations/common.md` 的退回说明执行。
- **在 DSH 界面里配置**（v0.9.0）：打开 **Plugins → 已安装 → OpenGIS 技能包 → 设置**，默认进入“运行时与工具”：每个运行时/套装一行，直接填路径（或 Node 工作区目录、或环境变量）后“保存配置”即可，同语言/同套装所有技能立即生效；底部折叠区仍可按库覆盖。其余页签为技能目录（发现策略在“高级”折叠区）、本机工具状态（按类别分组）、服务与镜像（只读状态）与已记住的偏好。“保存配置”通过 `configEditor.edit()` 写回当前 profile 并触发插件重新加载；“重新探测工具”强制刷新发现缓存；偏好页可移除单个运行时/库或全部清空。宿主没有 `webServer`/`configEditor` 时页面只读展示状态并说明原因，仍可用下方 `cordis.patch.yml` 配置。

## 配置（裁剪目录与工具路径）

技能目录里的 45 条描述每轮对话都在上下文里。按当前可见技能的 `description` 字符数估算，全量约 **4.1k token**（口径：`ceil(Σ description 字符数 / 4)`，技能名与分隔符不计入；与 `diagnose()` 的 `catalogTokens` 同一算法）。这个数字是 `diagnose()` 的 `catalogTokens`，配置裁剪前后的差值可以直接用它对比：全量 4108、`scenario: web` 约 929。插件配置可以把它裁剪成当前项目真正需要的子集，配置在 bundle 的插件行上。

这四个字段由 provider 自己在 `apply()` 里校验（不导出 schemastery `Config`，也不会向宿主注册配置 schema）：宿主因此只负责传递配置，写错的场景名、组名、技能名或「筛完为空」会在插件激活时报错并出现在启动诊断里，而不是静默返回半份目录：

```yaml
- insert:
    - id: opengis-skill
      name: '@dsh-gis/dsh-opengis-skill'
      config:
        scenario: web                # 预设：浏览器地图
        groups: ['data']             # 再并入数据处理分组
        exclude: ['kepler-gl']       # 最后去掉某个技能
```

四个字段的语义与优先级：

| 字段 | 类型 | 行为 |
| --- | --- | --- |
| `scenario` | `string` | 场景预设，展开成一组 `groups`；未知值报错 |
| `groups` | `string[]` | 与 scenario 展开的分组取并集；留空表示全部 |
| `skills` | `string[]` | 显式白名单，**优先于** `scenario` 与 `groups` |
| `exclude` | `string[]` | 最后应用，从结果里移除 |

优先级一句话：`scenario` 展开的分组与 `groups` 取并集 → 非空 `skills` 覆盖前面的分组筛选 → `exclude` 最后删。

可选场景预设：

| 预设 | 分组 | 可见技能数 | 估算 token |
| --- | --- | --- | --- |
| `web` | `web` | 10 | 约 929 |
| `server` | `server` | 7 | 约 623 |
| `data` | `data` | 11 | 约 1059 |
| `all` | 全部分组 | 45 | 约 4108 |

可选分组：`desktop`（QGIS 桌面）、`server`（发布与 OGC 服务）、`data`（数据读写与空间数据库）、`geometry`（几何算法库）、`web`（Web/3D 可视化）、`dotnet`、`java`、`pipeline`（流程编排与无人机重建）、`meta`（索引）。一个技能可以属于多个分组，例如 `brutile` 同时是 `web` 与 `dotnet`。

四个已知行为点：

1. **未知名字报错**：`groups` 里写了不存在的组、`skills`/`exclude` 里写了不存在的技能，插件加载直接抛错并列出合法取值。拼错一个过滤词不应该悄悄返回一半目录。
2. **筛完为空报错**：`exclude` 把所选技能全删掉时抛错，而不是注册一个空目录。
3. **顺序不变**：过滤后仍按技能名字典序排列，与上游目录一致。
4. **只影响发现**：裁剪只改变候选列表；被裁掉的技能无法通过 `skill` 加载（provider 会报未知技能），文件仍在包内，改配置即可恢复。

### 运行时、套装与工具路径（v0.9.0）

原有四个目录字段语义不变；其余可选字段全部由 `lib/config.js` 在插件加载时校验（未知运行时/工具标识、未知字段或错误类型直接报错；配置了但本机不存在的路径不会让插件加载失败，`opengis_decide` 与 `diagnose()` 会把它标为缺失并列出已检查位置）：

```yaml
- insert:
    - id: opengis-skill
      name: '@dsh-gis/dsh-opengis-skill'
      config:
        scenario: web
        runtimes:
          python: 'C:\OSGeo4W\apps\Python312\python.exe'
          java: 'C:\Program Files\Eclipse Adoptium\jdk-25\bin\java.exe'
          dotnet: 'C:\Program Files\dotnet\dotnet.exe'
          docker: 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
          node:
            path: 'D:\self\code\my-web-gis'   # 可选：Node 依赖探测的工作区目录（留空用当前工作目录）
          osgeo4w: 'C:\OSGeo4W'
          qgis: 'C:\Program Files\QGIS 4.2.3'          # 正式版
          qgis-ltr: 'C:\Program Files\QGIS 3.44.15'    # LTS（可只配其一）
        tools:                                   # 可选的高级按库覆盖（优先级最高）
          gdal:
            root: 'D:\MyGDAL'
            env:
              GDAL_DATA: 'D:\MyGDAL\share\gdal'
        discovery:
          auto: true
          extraPaths: ['C:\OSGeo4W\bin']
          probeTimeoutMs: 3000        # 单次子进程探测超时（毫秒）
          cacheTtlMs: 300000          # 发现结果 TTL（毫秒，默认 5 分钟）
        prefer: ['gdal', 'qgis']      # 未指定库时的偏好顺序（同分加分）
        remember:
          enabled: true               # 确认卡片第二问是否允许“记住”
```

| 字段 | 类型 | 行为 |
| --- | --- | --- |
| `runtimes` | `object` | 首选配置：键为运行时/套装 id 或别名（`py`、`jdk`、`dotnet-sdk`、`osgeo`、`qgis-lts`/`qgis-ltr`、`wbt`、`daf` 等，归一化为规范 id），值为路径字符串或 `{ path, env }`（`root` 是 `path` 同义词）。`path` 可以是安装根目录、bin 目录或可执行文件；`node` 的 `path` 是工作区目录；`env` 同时用于该运行时的探测子进程与返回方案中的执行环境（`record.env`/`selected.env` 一致），不会写入全局环境。未知运行时/字段、空条目、重复别名或凭据类 env 报错。 |
| `tools` | `object` | 高级按库覆盖：按库标识（或其别名/技能名，归一化为规范 id；另接受伪工具 `docker`）配置 `root` / `binaries`（可执行文件名 → 绝对路径）/ `env`。优先级高于 `runtimes`。未知工具、未知二进制名或凭据类 env 报错；路径值会 trim 并剥去成对引号。 |
| `discovery.auto` | `boolean` | 是否执行 PATH / 常见目录 / Python / Node / Docker 自动发现（默认 `true`）；显式配置与已记住的偏好始终生效。`auto: false` 时 `diagnose()`/面板的 `available`/`runtimesAvailable` 仍按实际已发现（配置/偏好命中）计数，不再强归零。 |
| `discovery.extraPaths` | `string[]` | 追加搜索目录；在其中命中的结果来源记为 `config`。 |
| `discovery.probeTimeoutMs` | `integer` | 单个 `--version` 探测的超时（默认 3000，允许 1–60000）；Python import 与 QGIS 版本探测另有默认 10000/8000ms，显式非默认 `probeTimeoutMs` 会统一覆盖。 |
| `discovery.cacheTtlMs` | `integer` | 发现快照缓存有效期（默认 300000，允许 0–86400000，从探测完成时刻起算）；“安装后重试”会强制刷新。 |
| `prefer` | `string[]` | 偏好库顺序；G1 自主选型同分时按此排序。未知库报错。 |
| `remember.enabled` | `boolean` | 为 `false` 时确认卡片不再询问是否记住（默认 `true`）。 |

**45 个技能与 11 个运行时的对应关系**：

| 类别 | 技能数 | 技能 | 需要配置的运行时 |
| --- | --- | --- | --- |
| 索引（无需本机工具） | 1 | `opengis-all` | 无 |
| Java 运行时 | 4 | `geotools`、`jts`、`geometry-api-java`、`opengis-utils-for-java` | `runtimes.java`（一个 JDK/JRE 路径；Maven 依赖由项目管） |
| .NET 运行时 | 7 | `projnet4geoapi`、`nettopologysuite`、`geometry-api-net`、`opengis-utils-for-net`、`mapsui`、`sharpmap`、`brutile` | `runtimes.dotnet`（一个 .NET SDK/Runtime 的 `dotnet`；NuGet 依赖由项目管） |
| Python 包 | 5 | `shapely`、`geopandas`、`geopipe-agent`、`stac-cog-titiler`、`geolibre` | `runtimes.python`（一个解释器；包由 pip/conda/OSGeo4W 安装） |
| Node / 前端 | 8 | `openlayers`、`leaflet`、`maplibre-gl-js`、`maplibre-native`、`mapbox-gl-js`、`cesiumjs`、`deck-gl`、`kepler-gl` | 不需要路径；依赖装进项目 `node_modules`，可选 `runtimes.node.path` 指定工作区目录 |
| OSGeo4W 套装 | 7 | `gdal`（含 `gdal-api` 技能）、`proj`、`grass-gis`、`pdal`、`geos`、`spatialite`、`mapserver` | `runtimes.osgeo4w`（一个安装根目录；自动派生 `GDAL_DATA`/`PROJ_LIB` 与 `bin`） |
| QGIS 套装 | 3 | `qgis-process`、`pyqgis`、`qgis-server` | `runtimes.qgis`（正式版）和/或 `runtimes.qgis-ltr`（LTS）；任一条可用即可 |
| 独立工具 | 3 | `whitebox-tools`、`duckdb-spatial`、`opengis-daf` | `runtimes.whitebox`、`runtimes.duckdb`、`runtimes.opengis-daf`（各自可执行文件或安装根） |
| 容器 / 服务 | 6 | `postgis`、`geoserver`、`geoserver-rest-api`、`geoserver-cloud`、`geonode`、`opendronemap` | `runtimes.docker`（Docker CLI 一次即可；镜像只显示状态，不自动拉取） |

合计 1 + 4 + 7 + 5 + 8 + 7 + 3 + 3 + 6 = 45。优先级：**`tools.<库>`（高级覆盖）> `runtimes.<运行时/套装>` > 已记住偏好 > PATH / 常见目录 > Python/Node 绑定**；`discovery.auto: false` 时只保留显式配置与已记住偏好。

**QGIS 正式版与 LTS**：`qgis` 与 `qgis-ltr` 是同属 `qgis` 库的两条运行时线，`runtimes.qgis` 可指向独立安装包目录（如 `C:\Program Files\QGIS 4.2.3` 或 `C:\Program Files\QGIS 3.44.15`）或 OSGeo4W 的 `apps/qgis` 前缀；`runtimes.qgis-ltr` 对应 LTS（如 `C:\Program Files\QGIS 3.44.15\bin\qgis_process-qgis-ltr.bat` 所在目录或 OSGeo4W 的 `C:\OSGeo4W\apps\qgis-ltr`）。只配其中一条即可覆盖 `qgis-process`/`pyqgis`/`qgis-server` 三个技能；两条都配时按优先级选用，显式配置的路径不做重分类。自动发现优先按安装布局/行别包装器判定（`apps/qgis-ltr`、`qgis_process-qgis-ltr.bat` 归 LTS；`apps/qgis`、`qgis_process-qgis.bat` 归正式版），通用根才看版本：`4.x`/`5.x` 及低于 LTS 线的 `3.x` 归正式版，`3.44+` 等 LTS 线归 LTS。QGIS 运行时会自动派生 `QGIS_PREFIX_PATH`、`PYTHONPATH`、`QT_PLUGIN_PATH`、`GDAL_DATA`/`PROJ_LIB`/`PROJ_DATA` 与自包含 `PATH`，选择真实的 `qgis_process.exe`（Windows 上必要时回退到行别包装器）；`qgis_mapserv.fcgi` 只用于定位，不会被执行 `--version`；PyQGIS 会在多个捆绑 Python 解释器中逐个尝试直到成功。`tools.qgis.root` 与等价的 `runtimes.qgis*` 派生同样的环境与 Python 探测。OSGeo4W 根目录及按库 `tools.grass.root`/`extraPaths` 都会识别 `bin/grass86.bat` 等版本化 GRASS 包装器。

偏好文件落点为 `$DSH_HOME/plugin-data/opengis-skill/preferences.json`（`DSH_HOME` 优先，缺省 `~/.dsh`），只有用户在确认卡片选择“记住”或填写路径时才原子写入；**v0.9.0 起格式为 `schemaVersion: 2`**：

```json
{
  "schemaVersion": 2,
  "tools": { "gdal": { "root": "D:/MyGDAL" } },
  "runtimes": {
    "python": { "path": "C:/OSGeo4W/apps/Python312/python.exe" },
    "qgis-ltr": { "path": "C:/Program Files/QGIS 3.44.15" }
  },
  "updatedAt": "2026-12-31T00:00:00.000Z",
  "source": "confirmed"
}
```

`runtimes` 按运行时记住路径（同类技能下次直接可用），`tools` 保留高级按库覆盖；旧的 v1 文件不再读取，损坏或不支持的文件忽略并备份为 `.bak`；不可写时退化为仅内存；只保存路径与通过 `sanitizeEnv` 的环境变量（不存密码/token，派生环境不固化到文件），不写 profile、不改 PATH 或系统环境。`remember.enabled: false` 时填写路径只写入当前插件实例内存、不落盘（同实例会话共享，重载/重启失效，可通过设置面板清空）。

### 原生设置面板与 HTTP 接口（v0.8.0）

面板挂在 DSH Web 的 Plugins 详情页（`plugins.bundle.config`，key 为包名），由根目录 `client.js` 与 `lib/panel.js` 组成，Host 路由前缀 `/opengis-skill`：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /opengis-skill/state` | 只读快照：技能目录配置与可见数、归一化配置、发现结果与来源统计、已记住偏好（只读读取，不备份/不改写文件）、是否可编辑；偏好文件缺失/损坏会如实报告；配置/运行时/工具/偏好中的敏感 env 值脱敏为 `***` 并带 `redactedEnv` 标记；存在插件实例内存临时偏好时附带 `sessionPreferences`。 |
| `POST /opengis-skill/refresh` | 清空发现缓存并重新探测（默认 3 秒超时/工具），复用本次刷新快照返回更新后的状态（不会二次探测；请求体上限 16KB）。 |
| `POST /opengis-skill/config` | 请求体 `{ "patch": { ... } }`；仅接受 `scenario/groups/skills/exclude/runtimes/tools/discovery/prefer/remember`，先经 `normalizeConfig()` 校验并拒绝 `runtimes.*.env` 与 `tools.*.env` 中疑似凭据的环境变量，再调用 `configEditor.edit(entry, current => next)` 写回并等待宿主重载。`tools`/`runtimes` 按 key 合并（未发送的 key 保持不变，显式 `null` 删除该 key/字段），`discovery` 按子字段合并，其余字段 `null` 表示删除恢复默认；空的运行时/库条目自动丢弃；`__proto__`/`constructor` 等原型键直接 400。缺少 `configEditor` 或插件入口时返回 `CONFIG_UNAVAILABLE`。 |
| `POST /opengis-skill/preferences` | 请求体 `{ "action": "remove", "runtime": "python" }`、`{ "action": "remove", "library": "gdal" }`（`library` 也接受运行时 id/别名）或 `{ "action": "clear" }`，通过插件自有偏好存储移除/清空，同时清除插件实例内存临时偏好并失效发现缓存，返回 `persisted`、`removed`、`id` 与最新状态（写盘失败时状态以内存回退文档为准并带 `warning`）。 |

**请求约定与错误码**：所有 POST 必须带 `content-type: application/json`（允许带 charset；缺失或其他返回 415 `UNSUPPORTED_MEDIA_TYPE`）与自定义头 `x-opengis-panel: 1`（缺失/错误返回 403 `CSRF_REJECTED`）；若带 `Origin` 必须与 `Host` 同源，若带 `Sec-Fetch-Site` 只接受 `same-origin`/`none`（否则 403 `CROSS_ORIGIN`）。请求体超过 256KB 返回 413 `BODY_TOO_LARGE`；非法 JSON 返回 400 `BAD_JSON`；方法不匹配返回 405（带 `Allow`）；所有响应带 `x-content-type-options: nosniff`。错误体统一为 `{ "ok": false, "error": { "code": "...", "message": "..." } }`，客户端按 `code` 显示中/英文案（未知 code 回退服务端 message）。

```bash
# 只读查看面板数据（与界面同一接口；路由声明 auth: "required"，需要宿主会话登录态，
# 未认证请求由宿主返回 401；具体认证方式随 DSH 版本而异，浏览器界面会自动带上）
curl -s http://127.0.0.1:<port>/opengis-skill/state

# 需要修改状态的请求必须同时带 JSON 内容类型与自定义头
curl -s -X POST http://127.0.0.1:<port>/opengis-skill/refresh \
  -H 'content-type: application/json' -H 'x-opengis-panel: 1' -d '{}'
```

面板只放本项目需要配置的内容，没有通用表单引擎、徽标或轮询；文案内置中/英双语（跟随 `ctx.locale` / 页面 `lang` / `navigator.language`），样式使用 DSH 主题变量。客户端文件是经典脚本（`window.__ModuleLoader__.load({ id: "@dsh-gis/dsh-opengis-skill", factory(require) { ... } })`），不需要打包步骤；客户端请求统一携带 `x-opengis-panel: 1`，POST 另带 JSON 内容类型，并拆分保存/刷新/偏好忙碌状态、用请求代次防乱序覆盖、保存后自动刷新不覆盖正在编辑的草稿。`engines.dsh` 仍为 `>=0.2.0-rc.2 <0.5.0-0`：旧宿主忽略 `dsh.client` 与 `./client`，`webServer` 不存在时不注册路由，技能、工具与守卫不受影响。

## DeepSeek Harness 适配

上游已把仓库与特定 Agent 解耦，技能正文保持通用写法。本包不去改上游快照，而是加一层只在 DSH 里生效的执行指南：

- **分层存放**：`assets/<skill>/SKILL.md` 是上游逐字节快照；`adaptations/common.md` 是每个技能都会读到的通用约定（技能加载与兄弟技能、reference 分段读取、`ops_bash`/`pwsh`/`run_code` 分工、Windows 改写、后台作业、`present` 交付、`ask_user_question` 确认、沙箱与审批、外部资料）；`adaptations/<skill>.md` 是该技能独有的执行建议（先读哪个 reference、命令跑在哪、探测什么版本、怎么验证、哪些操作要先确认）。
- **加载时拼接**：provider 的 `get` 把「上游正文 + `## DeepSeek Harness 使用建议` + `## DeepSeek Harness 通用约定`」拼成一次加载结果，正文与 `reference/*.md` 的相对链接仍以技能目录为基准解析，不需要额外配置。
- **硬约束保证「确实是 DSH」**：`<skill>.md` 必须 900–4000 字符、含 5 个固定要点、至少点名 2 个核心工具，「先探测版本」「验证产物」两条必须各带一条反引号命令，并且至少 4 个要点要拆成子条目、全文至少 8 条子条目；`common.md` 至少 14 条要点、覆盖 8 个以上核心工具。工具名从固定白名单里数，所以「读一下文件」这种泛泛叙述不算数。
- **能力按来源分级**：`lib/adaptations.js` 把工具白名单拆成 `CORE_TOOLS`（DSH 官方分发自带的工具：`bash`/`pwsh`、文件与检索、`job_*`、`subagent` 家族、`skill`、`present`、`todo_write`、Web、`ask_user_question`、目标与 Agent Teams 等，已对照 `0.4.0-rc.1` 的 `dsh-base` 与 web 预设核实；`working_directory` 自 DSH 0.2.2-rc.3 移除该工具后不再计入核心工具，命令改用 `workdir` 参数、目录以用户上下文的 `Current working directory` 为准；`interrupt_agent` 在 0.4.0-rc.1 的 `standard`/`ptc`/`cordis` 预设里因 `interrupt: false` 默认不注册，移入可选工具）与 `OPTIONAL_TOOLS`（第三方插件与可选预设：`ops_bash`、`run_code`、`load_workspace_dependencies`、`interrupt_agent`、桌面控制、定时任务、MCP 资源、配置管理等）；最低引用数只算核心工具，可选工具必须写成「会话提供时……否则退回……」的形态，避免在没有该插件的会话里给出无法执行的指引。
- **不随上游漂移**：同步只覆盖 `assets/` 与 `upstream.json`，不会碰 `adaptations/`；上游新增技能时 `npm run validate` 会点名缺少适配文件的技能，补齐后再发布，避免悄悄发布一个没有 DSH 指南的技能。
- **只写这个 harness 里才成立的事实**：通用约定按 DSH 的真实行为写，而不是泛泛的「用终端跑」——前台命令超时会被提升成后台作业并返回 `jobId`（不要重跑）、随包 Python 有 numpy/pandas/Pillow 但没有 GDAL/Shapely/GeoPandas 绑定（`load_workspace_dependencies` 只用来取解释器与 Node 路径）、Agent Teams/桌面控制属于可选插件，定时任务在 0.4 的 standard/ptc 预设默认挂载但其他预设或旧版可能没有（会话里没有就退回 `todo_write` + 后台作业 + `subagent`）、`ops_bash` 与官方 `bash` 是同一个 shell 消费者的两种暴露方式（没有插件时把正文里的 `ops_bash` 换成 `bash`）。
- **自检**：`npm run check:adaptations` 只校验适配层（可传入技能名）；`npm run validate` 会同时校验适配层的结构、长度、工具覆盖、子条目、相对链接，以及适配文件里用反引号提到的 `reference/*.md` 是否真的存在于该技能目录。`npm run check:citations` 再往前一步：校验适配层指向的技能确实存在、引用的三段式版本号能在该技能正文里找到。
- 命令统一走 DSH 的 shell 工具：官方发行版叫 `bash`，装了 Ops 类插件的部署把它包装成 `ops_bash`，两者参数与行为一致（本包正文默认写 `ops_bash`，没有该插件时换成 `bash`）；Windows 的 Bash 是 MSYS，Windows 原生命令用 `pwsh`；只暴露 `run_code` 的 PTC 会话在 TypeScript 程序里按生成的 SDK 调用同名工具。
- 文件与日志优先用 `read`（分段）/ `grep` / `glob`；大输出先落盘，长任务放后台作业并用 `job_output` 收日志。技能目录与运行时是只读资源，脚本与产物写到会话工作区。
- 技能正文标注的是上游核验时点的版本（例如 GeoServer 3.0.2、GeoTools 35.2、QGIS 4.2.3 / LTR 3.44.15、GDAL 3.13.3）。实际环境版本不同时，先探测版本，再按“低版本降级”或“高版本新增 API”说明差异，不要照搬不存在的命令。
- 技能只是领域知识与执行约定，不会替你安装工具、绕过沙箱或读取凭据；安装依赖、启动服务、覆盖数据、执行破坏性 SQL 前先向用户确认，命令与回答中不要回显密码与 token。

## 上游同步

> 本节只适用于**本仓库的源码开发**。`scripts/` 与 `test/` 不在 npm 发布包内（`package.json` 的 `files` 未包含它们），安装用户无需执行这些命令。

```bash
# 默认从 ../opengis-skills 读取，也可用 --from 或 OPENGIS_SKILLS_DIR 指定
npm run sync -- --from ../opengis-skills

# 只检查是否与上游一致（CI 可用）
npm run sync:check -- --from ../opengis-skills
```

同步脚本会：逐文件复制 `gis/<skill>/`（文本统一为 LF，保证与上游 git blob 跨平台字节一致）、校验 frontmatter（name 必须为 kebab-case 且与目录同名）、清理上游已删除的技能目录、更新 `upstream.json`，并重新生成 README 中的技能数量与技能表（生成区域由 `<!-- skills:count:* -->` 与 `<!-- skills:* -->` 标记界定）。

当前快照对应上游提交 `upstream.json` 中记录的 `commit`（本版为 `55b87f4`，45 个技能、71 个文件，摘要以清单为准）：在上次同步的 `e47ff34` 基础上新增 GEOS、MapLibre GL JS、MapLibre Native、OpenDroneMap、STAC/COG/TiTiler 五个技能，并刷新了 GDAL 统一 CLI 写法、GeoPandas 1.2 的 `make_grid`/`read_file_info`/GeoParquet 2.0、Shapely 2.2 的新函数、PDAL 2.10 的新 stage、GRASS 8.5 的 JSON 输出与 `grass.tools`、MapServer 的 `map2img` 更名、DuckDB 的 GEOMETRY 内置类型等 20 余处正文。上游 frontmatter 使用四个顶层字段（`name` / `description` / `license` / `metadata{category,tags}`，另有可选的 `compatibility` 与 `allowed-tools`）；本包的解析器认识这层嵌套结构，校验脚本会拒绝规范外字段，因此上游若再改 frontmatter 形状，`npm run validate` 会在发布前报错而不是悄悄丢字段。`sync:check` 做双向比较：既检查已同步文件是否漂移，也检查上游新增/删除的技能是否遗漏。**`adaptations/` 不参与同步**：它属于本仓库的 DSH 适配层，同步只覆盖资产快照；上游新增技能后需要手工补一个 `adaptations/<skill>.md`，否则校验失败。

为避免伪造来源，`npm run sync` 要求 `--from` 指向 opengis-skills 的 **git 检出根目录**：脚本用 `git rev-parse --show-toplevel` 校验该目录就是仓库根，避免把外层仓库的 HEAD 误记成上游 commit；无法证明 commit 时同步直接失败。上游 `gis/` 下若出现没有 `SKILL.md` 的目录，同步会报错而不是静默跳过（否则上游改名会静默丢技能）；`gis/` 根目录的普通文件（上游分类索引 `gis/SKILL.md` 等）不参与同步，也不会被当作技能打包。

`upstream.json` 同时是一份完整性清单：`schemaVersion` 为 `1`，`hashAlgorithm` 为 `"sha256"`，`files` 以相对 `assets/` 的 POSIX 路径为键、对应文件的 SHA-256 摘要为值。`npm run validate` 会重新计算并比对全部摘要，因此**不依赖上游 checkout** 也能发现资产被手改、缺失或未列入清单的情况；CI 的 `sync` 任务再用固定 commit 的上游检出做一次 `sync:check`，确保快照与上游一致。

## 开发

需要 Node.js 22+。

```bash
npm run check       # validate + check:adaptations + check:citations + test + check:rules + check:coverage，发布前必跑（也是 prepublishOnly）
npm run check:adaptations [skill...]  # 只校验 DSH 适配层，可指定技能
npm run check:citations               # 校验适配层指向的技能与版本号是否仍然存在
npm run check:rules                   # 校验 validate-checks 的每条规则都有负例测试注解（129 条规则双向核对）
npm run check:coverage                # 整轮测试的覆盖率门禁（lib 每文件 ≥90%，scripts 每文件 ≥85%，聚合门槛）
npm run validate    # 资产、frontmatter 契约、内容质量、bundle/client 接线、完整性清单、分类法、兼容性证据与 DSH 适配层
npm run diagnose    # 只读诊断：技能数/可见数/缺失/降级/悬空引用/哈希/目录 token/DSH 版本，healthy 为假时退出 1
npm run compat:report  # 重新执行契约测试并生成 docs/compatibility.md（真实退出码与通过/失败数）
npm test            # Node 内置测试运行器（本机装了 DSH 时额外跑真实注册表/工具面集成用例；DSH_REQUIRE_INTEGRATION=1 要求必须找到宿主）
npm run mutate -- --scope lib --max-mutants 120 --time-budget-seconds 900 --require-complete  # 变异测试门禁（CI 同参数；预算不含 setup，截断/engine error 非零退出）
npm pack --dry-run  # 查看实际发布内容（169 个文件，约 673 kB tarball / 2.0 MB 解包）
```

编辑器默认值见 [.editorconfig](./.editorconfig)（UTF-8、LF、最终换行；JS/MJS 用 Tab，JSON/YAML/Markdown 用 2 空格；Markdown 保留行尾空格）。版本变更记录见 [CHANGELOG.md](./CHANGELOG.md)。

### 目录结构

```text
dsh-opengis-skill/
├── package.json                  # dsh.bundle.patch、dsh.client、engines、files、图标/本地化导出
├── cordis.patch.yml              # bundle 层：把 opengis-skill provider 行插入 Host
├── client.js                     # 浏览器端设置面板：注册 plugins.bundle.config 槽位（零构建，手写 React.createElement）
├── lib/
│   ├── index.js                  # provider 插件（注册 ctx.skills、list/get），可选装配 opengis_decide 与守卫，再导出 diagnose()
│   ├── panel.js                  # 设置面板 Host 接口：GET /state、POST /refresh|/config|/preferences，webServer 前缀路由与 configEditor 保存
│   ├── diagnose.js               # 同步、只读诊断；DSH 版本探测；v0.7.0 发现/配置/偏好摘要
│   ├── adaptations.js            # DSH 适配层读取、拼接、降级记录与结构校验（插件/脚本/测试共用）
│   ├── citations.js              # 适配层交叉引用判定（技能名与版本号），脚本与诊断共用
│   ├── taxonomy.js               # 技能分组、场景预设与中文触发词，提供配置过滤与路由打分
│   ├── catalog.js                # 扫描 assets/ 构建技能目录、生成 README 区域
│   ├── markdown-links.js         # Markdown 相对链接解析与断链校验
│   ├── skill-file.js             # SKILL.md frontmatter 解析（插件/脚本/测试共用）
│   ├── recipes.js                # 45 技能配方：能力标签、库别名、可执行文件、绑定、镜像、用法、版本/安装提示
│   ├── config.js                 # 插件配置校验与归一化：runtimes/tools/discovery/prefer/remember 与目录四字段
│   ├── confirm.js                # 确认卡片请求构造与答案解析（userQuestions.ask，含无确认能力降级）
│   ├── advisor.js                # 决策引擎：任务能力、硬指定锁定、候选打分、主选/备选/缺失/阻塞
│   ├── intent.js                 # 会话内已确认方案表、任务指纹与失效规则
│   ├── policy.js                 # tools/pre-execute 守卫：GIS 命令识别、只读放行、已确认方案匹配
│   ├── prefs.js                  # 偏好文件读写（schemaVersion 2、原子写、BOM 容错、凭据过滤、内存退化）
│   ├── probe.js                  # 本机只读发现：配置/偏好/PATH/常见目录/Python/Node/Docker/镜像
│   ├── runtimes.js               # 11 个运行时/套装定义、别名、QGIS 正式版/LTS 双线与技能覆盖
│   ├── tool.js                   # opengis_decide 工具定义、输出 schema、inspect 与运行时工厂
│   └── *.d.ts                    # 手写类型声明
├── assets/<skill>/               # 上游技能快照（SKILL.md + reference/*.md，逐字节同步，勿手改）
├── adaptations/                  # DSH 适配层（不参与上游同步）
│   ├── common.md                 # 每个技能都会读到的通用执行约定
│   └── <skill>.md                # 该技能专属的执行建议
├── locale/{en,zh}.json           # Plugins 里显示的标题与描述
├── icon.svg                      # bundle 图标
├── docs/
│   ├── DETAIL.md                 # Plugins 详情页正文（locale 的 meta.detail 指向它）
│   ├── compatibility.md          # compat:report 生成的真实测试证据（生成，勿手改）
│   └── UPGRADE-PLAN.md           # 0.7.0 历史设计稿（已归档；仅在源码仓库，不随 npm 包发布）
├── scripts/                      # 仅源码仓库（不随 npm 包发布）
│   ├── sync-opengis-skills.mjs   # 上游同步（assets/、upstream.json、README 生成区域）
│   ├── validate-skills.mjs       # validate CLI 入口（校验逻辑在 validate-checks.mjs）
│   ├── validate-checks.mjs       # 发布前校验规则与 RULES 注册表
│   ├── check-adaptations.mjs     # 单独的 DSH 适配层校验（可指定技能）
│   ├── check-citations.mjs       # 适配层交叉引用校验（技能名与三段式版本号）
│   ├── check-core.mjs            # 校验脚本共享核心（结果汇总与判定）
│   ├── check-rule-matrix.mjs     # 规则矩阵门禁（RULES 与负例测试注解双向核对）
│   ├── check-coverage.mjs        # 覆盖率门禁（lib 每文件 ≥90%、scripts 每文件 ≥85%、聚合门槛）
│   ├── diagnose.mjs              # npm run diagnose 的一行诊断入口
│   ├── compat-report.mjs         # npm run compat:report：实际执行证据测试并生成兼容性报告
│   ├── mutate.mjs                # 零依赖变异测试引擎（npm run mutate）
│   ├── mutate-operators.mjs      # 变异算子（词法感知，不变异注释/字符串/正则）
│   └── mutation-test-map.json    # 源文件 → 最快检测测试的映射
├── test/                         # 仅源码仓库（Node 内置测试运行器）
│   ├── helpers/dsh-host.mjs      # 集成测试共享宿主探测（DSH_EXECUTABLE/DSH_INSTALL_DIR/DSH_REQUIRE_INTEGRATION）
│   ├── plugin.test.mjs           # provider 目录/加载/链接/适配层拼接/生命周期
│   ├── toolkit.test.mjs          # 工具/守卫/面板装配与共享运行时
│   ├── dsh-contract.test.mjs     # DSH registry 契约镜像回归
│   ├── dsh-integration.test.mjs  # 本机 DSH 注册表集成（找不到宿主则跳过；DSH_REQUIRE_INTEGRATION=1 时失败）
│   ├── dsh-tools-integration.test.mjs # 本机 DSH 工具与守卫集成
│   ├── dsh-engines-range.test.mjs # engines.dsh 版本区间守卫（含不依赖宿主安装的纯 Node 校验）
│   ├── panel.test.mjs            # Host 面板路由、状态快照与偏好操作
│   ├── client-panel.test.mjs     # 浏览器面板脚本（vm 内假 React/fetch/timer）
│   ├── tool.test.mjs / confirm.test.mjs / advisor.test.mjs / intent.test.mjs / policy.test.mjs # 选型/确认/守卫
│   ├── config.test.mjs / prefs.test.mjs / probe.test.mjs / runtimes.test.mjs / diagnose.test.mjs # 配置/偏好/发现/诊断
│   ├── recipes.test.mjs / taxonomy.test.mjs / routing.test.mjs / adaptations.test.mjs / citations.test.mjs / catalog.test.mjs / markdown-links.test.mjs / skill-file.test.mjs # 配方/分类/适配层/目录
│   ├── properties.test.mjs       # 固定种子属性/模糊测试（不污染工作树）
│   ├── mutation.test.mjs / coverage-gate.test.mjs / rule-matrix.test.mjs # 门禁自身回归
│   └── validate*.test.mjs / scripts*.test.mjs / cli-scripts.test.mjs / fixtures/ # 校验与脚本夹具
├── .editorconfig                 # 编辑器默认值
├── .github/workflows/ci.yml      # CI：统一 npm run check（Node 22/24/26 + Windows 24）、变异测试、上游同步检查
├── CHANGELOG.md                  # 版本变更记录
├── README.md
├── THIRD_PARTY_NOTICES.md
└── upstream.json                 # 上游仓库、commit、同步时间、技能清单与 SHA-256 清单
```

### 设计说明

- **规范注册**：`apply` 时调用 `ctx.skills.registerProvider(() => provider)`；返回的 disposer 由调用方 fiber 拥有，卸载时自动清理，因此**不需要**再套一层 `ctx.effect(...)`。`tools` / `webServer` 通过 `ctx.inject([...])` 可选装配，任一服务缺失时退回纯 skill provider 行为；工具注册失败时不会留下“工具不存在但守卫拒绝”的半装配状态，并记录告警。
- provider 名为 `opengis`，`source` 为 `opengis`，候选 rank 为 600（即 `BUNDLED_SKILL_RANK`，与官方内置技能包一致），`invocation` 为模型与用户均可调用。
- `list` 只返回元数据（名称、描述、rank、source、`locator`/`path`、`resourceBase`、来自上游 frontmatter 的 `metadata`），每次调用返回一个新数组、元素冻结，调用方排序或截断不会改到 provider 的目录；`get` 每次重新读盘并解析正文与 `adaptations/<skill>.md`，因此编辑资产或适配文件后重新加载插件即可生效。`adaptations/common.md` 在**一个 provider 实例内**缓存一次成功读取的结果（失败的读取不缓存，调用方取消也不会污染共享缓存），避免每加载一个技能重复读同一文件；改动它需要重载插件（或重启 DSH），而不是只重读技能正文。
- **元数据只放 candidate**：`metadata.category`/`metadata.tags`/`metadata.groups`/`metadata.keywords` 只出现在 `list` 结果上，`get` 结果保持干净。宿主的两份契约都允许 definition 携带 `metadata`，但 registry 的 `toSummary()` 与 `skill` 工具都不会读它，返回它只是增加载荷；description 始终用上游原文，不因元数据改动而偏移。groups 与 keywords 来自本地 `lib/taxonomy.js`，与上游无关。
- **目录可裁剪**：`apply(ctx, config)` 读 `scenario`/`groups`/`skills`/`exclude` 四个字段并交给 `selectSkills`；`scenario` 展开成预设分组再与 `groups` 取并集，非空 `skills` 覆盖分组，`exclude` 最后应用。未知场景名、未知组名、未知技能名、筛完为空都直接抛错，因为一次拼错的过滤会静默返回一半目录，比启动失败更难发现。目录裁剪只影响可见技能；`opengis_decide` 不会为被裁掉的技能生成确认方案。
- **路由判据有回归**：`test/routing.test.mjs` 给每个技能准备中文请求，用关键词命中（×3）与描述里的拉丁词命中（×1）打分，要求 90% 以上命中第一名、全部命中前三名。拉丁词按整词匹配（`geos` 不再命中 `geoserver`），因此这是对「英文描述 + 中文触发词」这层判据的可执行断言：改动关键词或重新同步上游后会立刻报出退步。注意 DSH 的模型侧目录只渲染名称与描述，所以该测试衡量的是判据是否分得开，不是网关真的按关键词排序。
- **不设 `whenToUse`**：宿主虽然接受这个可选路由字段，但它只在网关的 user-invocable 技能列表（`/` 命令面板）里透出，模型可见的技能目录只渲染 `description`；上游 description 已经按「Use when … / Also for …」写好，再补一份 whenToUse 只会产生第二套会漂移的文案，因此本包不引入。
- **选型与确认**：`opengis_decide` 的决策在 `lib/advisor.js`：能力标签与硬指定锁定 → 本机发现（`lib/probe.js`）→ 打分 → 主选/备选/缺失/阻塞。指定库就锁定该库及别名，指定用法原样保留；无阻塞与风险时 `direct` 直通，否则用确认卡片；候选缺失时不静默换库，选到缺失备选也不会被记成已确认方案。确认记录在 `lib/intent.js` 的会话表中，新任务、换库或换用法即失效。
- **守卫边界**：`lib/policy.js` 只检查可直接识别的 GIS 命令/脚本（可执行位置上的 GIS 二进制、嵌套 shell 命令、Python 导入 GIS 绑定、空间 SQL、安装 GIS 依赖）；`run_code` 永不拦截；`bash`/`pwsh`/`terminal_send` 等 shell 工具会被检查，只读探测与无关调用放行，识别不确定时放行；已确认方案匹配则放行，否则以可操作提示拒绝。守卫不改写参数，也不替代宿主审批与沙箱。
- **偏好与发现**：偏好写入 `$DSH_HOME/plugin-data/opengis-skill/preferences.json`（`schemaVersion: 2`、原子写、文件权限 0600/目录 0700、BOM 容错、损坏备份 `.bak`、不可写退化内存、拒绝凭据类 env）；只存用户明确“记住”的路径与通过检查的 env。发现全程只读、无网络，子进程有超时与固定参数，Python 导入探测使用 `-B` 与中性工作目录，缓存 TTL 从探测完成时刻起算。`remember.enabled: false` 时只写插件实例内存覆盖（不落盘、重载失效，面板清除偏好时一并清理）。
- **设置面板**：`lib/panel.js` 通过 `webServer` 注册 `/opengis-skill/*` 前缀路由（`auth: "required"`）；POST 校验 JSON 内容类型、同源/自定义头（`x-opengis-panel`）与 256KB 请求体上限，未知配置键、原型键与凭据类 env 一律拒绝；`/state` 只读（不写盘不备份，敏感 env 值脱敏）；偏好变更在写盘失败时以内存回退文档为准并回报 `persisted: false`；`/refresh` 复用刷新出的快照，避免重复全量探测；HTTP 错误携带稳定 `code` 供客户端映射双语。
- **兼容性有多层回归**：`test/dsh-contract.test.mjs` 按 0.4.0-rc.2 的 `validateCandidate`/`validateDefinition` 规则校验 45 个候选与正文；`test/dsh-integration.test.mjs` 与 `test/dsh-tools-integration.test.mjs` 自动探测本机安装的 DeepSeek Harness，用 `ELECTRON_RUN_AS_NODE` 把 provider、工具与守卫装进真实注册表/宿主栈跑一遍（找不到安装时跳过，`DSH_REQUIRE_INTEGRATION=1` 时改为失败），可用 `DSH_EXECUTABLE`/`DSH_INSTALL_DIR` 指定宿主；`test/dsh-engines-range.test.mjs` 守住 `engines.dsh` 区间（不依赖宿主的纯 Node 校验在 CI 也会执行）；`npm run compat:report` 实际执行全部证据套件并写入 [docs/compatibility.md](./docs/compatibility.md)，`package.json` 的 `dsh.compatibility` 用 `verified[].evidence` 指回测试文件，`npm run validate` 核对证据文件存在、报告版本与包版本一致。
- **校验分层**：`npm run validate` 把「会破坏下游契约或让内容不可发现」的问题设为错误（规范外 frontmatter 字段、license 不是 MIT、`metadata.category` 不是 `gis`、tags 数量或语法不对、description 超 500 字符/不以 `Use when` 开头/含尖括号或中文/重复、SKILL.md 超 500 行、`reference/` 有孤儿文件、分类法与技能目录不一致、适配层不达标、README 代码围栏未闭合、包入口/导出与 `dsh.client` 接线缺失、兼容报告过期），把「上游编辑口味」设为警告（缺「截至 YYYY-MM」时效标记、FAQ 少于 5 行、reference 超 100 行没有目录、代码围栏没语言、正文含 emoji），警告不会阻塞发布。
- **适配层拼接**：`get` 返回的 `content` 是「上游正文 + 分隔线 + `adaptations/<skill>.md` + `adaptations/common.md`」。正文首部保持上游原样，所以 `reference/*.md` 与 `../<skill>/SKILL.md` 的相对链接仍按技能目录解析；共用约定放在最后，保证读到的最后一段是安全与平台约束。适配文件缺失与内容不合规是两类失败：**缺失**（`ENOENT`/`ENOTDIR`/`EISDIR`）时该技能降级为「上游正文 + 通用约定」继续加载，降级原因记在 provider 内部的降级表里并由 `diagnose()` 的 `degraded` 报告——一次不完整的安装不应让整个技能不可用；**内容不合规**（不以 `## DeepSeek Harness 使用建议` 开头）仍然直接报错并指出期望路径，因为那是打包错误，静默返回一个没有 DSH 指南的技能比失败更难发现。
- **运行时加固**：frontmatter 解析严格且容忍 UTF-8 BOM；上游部分 `description` 存在未转义的内层双引号（非法 YAML 但语义明确），解析器按“首尾引号之间全部内容”宽容读取，未知转义保持字面，从而继续与上游字节一致；`assets/` 缺失时报错指明期望的资产根目录；`resourceBase` 在 Windows 上统一输出为正斜杠；同步规范化只对可严格解码为 UTF-8 的文本做 CRLF→LF，非 UTF-8 字节原样保留。
- 相对链接不做改写：包内是全量技能目录，`reference/*.md` 与 `../<skill>/SKILL.md` 都能解析；`npm run validate` 会扫描 Markdown 相对链接（忽略代码块中的示例，支持 `<path>`、可选 title、query/fragment），断链或越出 `assets/` 都会失败。

## 故障排查

- **技能目录没有出现**：确认 bundle 已在 Plugins 中启用；安装、升级或启停后需要重载/重启 dsh 并新开会话。若用本地目录方式，确认填的是包含 `package.json` 的包根目录。
- **加载技能失败**：错误信息会带出具体资产路径（例如 `.../assets/gdal/SKILL.md` 的 frontmatter 问题）；按提示修复，或从上游重新同步，不要手工编辑 `assets/`。
- **本地验证**：`npm run validate` 检查资产、元数据、bundle/client 接线、完整性清单、兼容性声明、README 生成区/围栏与链接；`npm test` 跑单元测试；`npm run check` 跑完整门禁（含 `check:rules` 与 `check:coverage`），发布前必跑。
- **目录/诊断排查**：`npm run diagnose` 打印契约字段（技能数、可见数、缺失、降级、悬空引用、哈希不符、目录 token、DSH 版本、工具发现/运行时摘要/配置/偏好快照）并以退出码表达 `healthy`；`--human` 给人读摘要。装好的包里没有 `scripts/` 时用一行等价命令：`node -e "import('@dsh-gis/dsh-opengis-skill').then(m => console.log(JSON.stringify(m.diagnose(), null, 2)))"`。`degraded` 出现 `adaptation-missing` 表示该技能缺 `adaptations/<skill>.md`，技能仍可用但只有上游正文与通用约定；`missing`/哈希不符表示快照缺文件或被改动（`npm run sync` 修复）。诊断发现会只读参考已记住的偏好文件（不写盘、不备份损坏文件）。
- **同名技能冲突**：技能注册表按 rank、再按注册顺序决定同名技能的解析优先级；本包 rank 为 600。若其他 provider 也提供了同名技能，检查是否有另一份 OpenGIS 技能包或自定义技能被同时启用。
- **不要手改 `assets/`**：它是上游快照，手工修改会导致 SHA-256 完整性校验与同步检查失败；需要改内容时先改上游，再 `npm run sync` 重新生成。
- **适配层报错**：`npm run validate` 报 `adaptations/<skill>.md: missing` 表示上游新增了技能但还没写 DSH 指南（运行时这一项会降级并在 `diagnose()` 里报告，发布前仍必须补齐）；报 `... must start with "## DeepSeek Harness 使用建议"`、`missing the "…" bullet`、`too short`/`exceeds the …-character budget`、`cites N core DeepSeek Harness tool(s)` 分别表示标题、固定要点、长度或核心工具覆盖不达标；`"先探测版本" must cite a concrete command or tool in backticks` 表示该条目只有泛泛叙述、没有可执行命令；`cites reference/x.md, which is not a file` 表示引用了不存在的参考资料。按提示修好后再发布。
- **分类法报错**：`lib/taxonomy.js: "x" has no group` / `has fewer than 3 keywords` 表示新增技能还没登记分组或触发词；`names "x", which is not a bundled skill` 表示上游删了技能而本地还留着记录；`group "x" has no members` 表示分组表里没有成员却仍在 `GROUP_IDS` 里。四类都在 `npm run validate` 的 `checkTaxonomy` 里，上游同步后必跑。
- **适配层子条目报错**：`N label(s) decompose into sub-bullets, needs at least 4` 与 `carries N sub-bullet(s), needs at least 8` 表示条目又退回了整段长文；保证至少 4 个固定要点下各有两格缩进的 `- ` 子项。
- **交叉引用报错**：`npm run check:citations` 报 `points at skill "x", which is not bundled` 是改名或删除后的悬空指引；报 `cites version 1.2.3, which x does not document` 是适配层与上游正文对同一版本号说法不一致，按上游正文或迁移说明改正。两段式版本号只报警告，用来提示「这里引的是旧版本，确认是不是迁移注记」。
- **插件配置报错**：启动时报 `unknown scenario "x"`/`unknown group "x"`/`unknown skill "x"`/`unknown runtime` 是配置里拼错了名字，合法取值见本文「配置」一节；未知的 `tools.binaries` 键、疑似凭据的 env、过大的超时/TTL、空的或重复别名的运行时条目也会直接报错；`the plugin config selects no skill` 表示 `exclude` 把结果清空了。
- **守卫拒绝执行**：`GIS 任务需先调用 opengis_decide 完成选型与确认…` 表示当前 shell 命令被识别为未确认的 GIS 实操；先调用 `opengis_decide({ task })` 完成确认，或改走 `run_code`（永不拦截）/只读查询/无关命令。已确认方案仅对当前任务有效；换库、换用法或新任务后需要重新确认。
- **偏好与发现**：`preferences.json` 损坏会被忽略并备份 `.bak`（BOM 会自动剥离，不会误判损坏）；无法写盘时退化为当前插件实例内存并在结果中报告 `persisted: false` 与错误；`inspect`/`diagnose` 只读参考偏好，不校验失败就改写。面板“重新探测工具”会强制刷新发现缓存；环境变化后 5 分钟 TTL 内可继续用旧快照。
- **上游 frontmatter 报错**：报 `illegal frontmatter field`、`"license" must be MIT`、`"metadata.category" must be "gis"`、`"metadata.tags" must list`、`description must start with "Use when"` 表示上游改了 frontmatter 形状。`assets/` 是只读快照，先看上游是否已迁移到新规范，再决定是升级解析器/校验规则还是重新同步。

## 与 @dsh-gis 其他插件的关系

- `@dsh-gis/dsh-gis`：GIS 工具与地图界面（inspect/query/CRS/OGC/UI）。
- `@dsh-gis/dsh-prompt-gis`：一段 GIS system-prompt 与两个内联技能（`gis-inspect-first`、`gis-query-patterns`）。
- 本包：45 个 GIS 技能 + DSH 执行层（`opengis_decide`、预执行守卫、按运行时配置与设置面板），可与上述插件同时安装；工具名使用 `opengis_` 前缀，面板路由独立为 `/opengis-skill`，不覆盖其他插件的工具或路由。

## 许可

MIT，见 [LICENSE](./LICENSE)。技能正文与参考资料来自 [opengis-skills](https://github.com/znlgis/opengis-skills)（MIT © 2024-2026 znlgis），详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
