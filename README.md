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
- **零运行时依赖**：只用 Node 内置模块，不 import DSH 内部包；全部资产、适配文件与 v0.9.0 的运行时模块随 npm 包分发，整个包解包后约 2.7 MB（技能资产约 910 kB），npm tarball 约 633 kB（170 个文件）。
- **按运行时简化配置（v0.9.0）**：45 个技能不需要 45 个路径——同语言/同套装只配一次。`runtimes` 字段把可配置项收敛为 11 个：`python`、`java`、`dotnet`、`docker`、`node`（工作区目录）、`osgeo4w`、`qgis`（正式版）、`qgis-ltr`（LTS）、`whitebox`、`duckdb`、`opengis-daf`；一个 Python 解释器覆盖 5 个 Python 包技能，一个 JDK 覆盖 4 个 Java 技能，一个 .NET 覆盖 7 个 .NET 技能，一个 OSGeo4W 根目录覆盖 GDAL/PROJ/GRASS/PDAL/GEOS/SpatiaLite/MapServer，一个 QGIS 根目录覆盖 `qgis_process`/`qgis_mapserv.fcgi`/PyQGIS（正式版与 LTS 两条线任选其一或都装），Node 类 8 个技能无需配可执行文件只需项目 `node_modules`，Docker 配一次 CLI 并只显示 6 个服务镜像状态。`tools` 保留为高级的按库覆盖。
- **原生设置面板（v0.9.0 改版，v0.8.0 引入）**：bundle 同时导出浏览器端模块 `./client`（`dsh.client` 声明 `platform: "web"`），在 DSH Web 的 **Plugins → OpenGIS 技能包**详情页注册 `plugins.bundle.config` 槽位，提供五个页签：**运行时与工具**（默认；运行时/套装的检测状态、实际路径、版本、覆盖技能数、路径与 env 输入、清除；底部折叠“高级：按库覆盖”）、**技能目录**（场景/分组/显式技能/排除，发现策略/偏好顺序/超时/TTL/记住开关收进“高级：发现策略与偏好”折叠区）、**本机工具状态**（按类别分组：Java、.NET、Python、Node、OSGeo4W、QGIS、独立工具、容器与服务）、**服务与镜像**（Docker 与 6 个服务技能的镜像已存在/缺失/未探测，只显示不自动拉取）与**已记住的偏好**（按运行时与按库覆盖两组，可分别移除或清空）。Host 侧 `lib/panel.js` 通过 `webServer` 注册同源前缀路由 `/opengis-skill/*`（`auth: "required"`），保存配置走 DSH 的 `configEditor.edit()` 写回 profile 并沿用普通字段的重新加载生命周期；`opengis_decide`、守卫与面板共享同一运行时，面板里的“重新探测工具”立即反映到工具结果。无 `webServer` 的宿主（无头、旧版）不注册路由，行为不变；不依赖构建工具，React 取自宿主共享模块表。
- **可同步上游**：`npm run sync` 从 opengis-skills 检出复制资产，记录上游 commit 与每个文件的 SHA-256 到 `upstream.json`，并重新生成本文下方技能清单。
- **可启停**：单包同时是 bundle 与插件（`dsh.bundle.patch` 插入自身行），在 Plugins 里启用/停用即可。
- **分层适配 DSH**：`assets/` 保持上游逐字节快照（SHA-256 清单可校验），DSH 专属建议单独放在 `adaptations/`：`common.md` 是通用执行约定（技能加载与索引型入口、引用分段读取、长任务与后台作业、Windows 改写、随包运行时没有 GIS 绑定、先探测再执行、多步编排、可选插件能力、GUI 验证边界、产物验证、`present` 交付、`ask_user_question` 确认、沙箱与审批、外部资料、失败定位）。命令执行分工与输出截断说明直接指向宿主工具描述，不在这里重述。`<skill>.md` 是该技能的执行建议（按需读哪个 reference、命令跑在哪、先探测什么版本、产物怎么验证、哪些操作要先确认）。加载技能时由 provider 把两段拼到正文之后，技能正文保持原样。
- **适配层强制体现 harness**：每个 `<skill>.md` 必须 900–4000 字符、含 5 个固定要点（加载与引用 / 执行环境 / 先探测版本 / 验证产物 / 风险与权限），至少点名 **2 个核心工具**（`skill`、`bash`、`read`、`job_output`、`read_image`、`ask_user_question` 等官方分发自带工具），并且「先探测版本」「验证产物」两条必须各带一条反引号命令——只写「检查一下」会被 `npm run validate` 拒绝。工具白名单按来源拆成 `CORE_TOOLS`（DSH 官方分发自带的工具）与 `OPTIONAL_TOOLS`（第三方插件如 `ops_bash`、PTC 专属的 `run_code`、桌面控制、定时任务、MCP 资源等），可选工具不计入最低数，且必须与「没有就退回」的备份方案一起写。
- **可用性靠结构而不是篇幅**：每个 `<skill>.md` 至少 4 个要点必须拆成两格缩进的子条目、全文至少 8 条子条目（`MIN_NESTED_LABELS` / `MIN_NESTED_BULLETS`）。一条 600 字的段落在模型眼里是一整块，拆成「先查什么 → 怎么判 → 失败怎么办」的子条目才用得起来。`common.md` 里点名的每个可选工具，所在行必须同时给出没有该插件时的退路。
- **上游路由元数据透出**：provider 解析上游六字段 frontmatter 里的 `metadata.category` 与 `metadata.tags`，连同本地 groups 与 keywords 一起作为 candidate 的 `metadata` 交给宿主（`SkillCandidate.metadata`）。DSH 的注册表把它当作 provider 私有数据原样保存、不渲染进模型目录，因此模型可见的路由依据始终只有名称与 `description`；解析器同时保留字段顺序，供校验确认没有引入规范外字段。
- **中文触发词与分组**：本地 `lib/taxonomy.js` 为每个技能维护 3–6 个请求原话（「格式转换」「洼地填充」「移动端地图」），作为 `metadata.keywords` 交给宿主；`metadata.groups` 同时给出技能分组并驱动插件配置过滤（`groups`）。这两个键是本包添加的，宿主不认也只是忽略；模型侧命中的仍是英文 `description`，因此路由测试衡量的是「描述 + 触发词」这层判据是否还分得开，而不是网关真的按关键词排序。
- **可裁剪目录**：插件配置支持 `scenario` / `groups` / `skills` / `exclude` 四个字段，写错的场景名、组名或技能名会直接报错而不是静默返回错误的目录。浏览器地图会话写 `scenario: web` 即可，不必为 GeoServer 与 PostGIS 的描述付上下文；当前配置下的目录开销由 `diagnose()` 的 `catalogTokens` 给出。
- **可诊断**：`npm run diagnose`（或 `node -e` 一行 import 包根调用 `diagnose()`）只读地报告技能数、可见数、缺失技能、降级技能、悬空引用、`upstream.json` 的 SHA-256 不符项、目录 token 估算与本机 DSH 版本，以及 v0.7.0 的工具发现结果（`tools` / `discovery`）、归一化配置（`config`）、偏好文件只读快照（`preferences`，含 `exists` / `error`，不会改写或备份用户文件）与配方覆盖检查（`recipes`）；`healthy` 为 false 时退出码为 1，可以直接当门禁用。适配文件缺失不再让整个技能加载失败，而是降级为「上游正文 + 通用约定」并出现在诊断里。
- **交叉引用校验**：`npm run check:citations` 检查适配层指向的技能确实存在（`加载 `x`` 与 `skill({ name: "x" })` 两种写法）、以及引用的三段式版本号能在该技能正文里找到——上游重同步后最容易出现的就是这两类悬空引用。
- **自主选型与先确认后执行（v0.7.0，`opengis_decide`）**：宿主提供 `tools` 服务时通过 `ctx.inject(["tools"], …)` 可选注册一个工具 `opengis_decide`（`host: "independent"`，原生 ToolDefinition，不 import DSH 内部包）：结合任务能力、用户显式指定的库/用法与本机工具发现结果，给出主选方案、1–2 个备选方案、绝对可执行路径、子进程 env 与用法要点；未指定库（G1）或只指定库（G2）时用 `userQuestions.ask` 确认卡片请用户选择，用户指定库和用法（G3）时用法原样保留、无阻塞/风险直接 `direct`，指定库不可用（G4）时不静默换库并给出“填写已有安装路径 / 安装后重试 / 改用其他库 / 取消”。`inspect: true` 返回只读的发现/配置快照。确认后按方案路径/用法执行，并记录会话已确认方案；取消不执行、不记忆。
- **本机工具发现（只读）与偏好**：`lib/recipes.js` 为 45 个技能登记能力标签、库别名、可执行文件、Python/Node 模块、Docker 镜像、用法模板与版本/安装提示；`lib/probe.js` 按“显式配置 > 已确认偏好 > PATH 与 `discovery.extraPaths` > 常见安装目录 > Python 绑定 > 工作区 Node 依赖 > 随包技能”探测，固定参数 `--version`、默认 3 秒超时、结果带来源与已检查位置、默认 5 分钟 TTL 缓存；不联网、不安装、不递归扫描。用户选择“记住”的路径写入 `$DSH_HOME/plugin-data/opengis-skill/preferences.json`（原子写、损坏备份 `.bak`、不可写退化内存、拒绝凭据类 env）；`remember.enabled: false` 时“填写已有安装路径”只在本次会话内生效、不落盘。本机实测 GDAL/PDAL 在 `C:\OSGeo4W\bin`，所以“未在 PATH 找到”不等于“未安装”。
- **预执行守卫（`tools/pre-execute`）**：只检查可直接识别的 GIS 命令/脚本调用（配方可执行文件、绝对路径、Python 导入 GIS 绑定、空间 SQL、安装 GIS 依赖）；**永不拦截 `run_code`、终端与 shell**；只读探测（`--version`/`--help`/查询类命令）与无关调用放行；GIS 实操在当前会话存在匹配的已确认/直通方案时放行，否则以“需先调用 `opengis_decide` 完成选型与确认…”拒绝；识别不确定时放行。守卫只校验，不改写参数，也不替代宿主审批与沙箱。
- **可选装配与降级**：`inject` 仍只有 `["skills"]`；无 `tools` 的最小宿主行为与 v0.6.2 相同；子代理（`DELEGATED_CALLER`）或宿主无 `userQuestions` 时返回 `status: "needs-confirmation"` 的完整草案而不崩溃；偏好文件不可写不影响主流程。工具装配时同时监听宿主的 `agent/inbox/claimed` 事件：新用户消息开启新任务或显式换库/换用法时，当前会话的已确认方案立即失效（短确认语与纯追问沿用，重启后内存表清空）。

## 兼容性

- **DeepSeek Harness**：`>=0.2.0-rc.2 <0.5.0-0`（`package.json` 的 `engines.dsh`）。本包通过 Host 提供的 `ctx.skills` 注册 provider，遵循 `@deepseek-ai/dsh-skill` 的 registry API 与 candidate/definition 契约。**已实测版本：`0.4.0-rc.1`（当前桌面发行版）、`0.3.0-rc.1` 与 `0.2.2-rc.5`**——三者的 `registerProvider((control) => provider)`（含注册级 `signal` 与可选 `invalidate`）、`list()` 的完整数组简写、`get()` 的 `SkillDefinition | undefined` 返回值、`BUNDLED_SKILL_RANK = 600`、`SkillCandidate.metadata` 以及 `validateCandidate`/`validateDefinition` 的校验规则都与本包实现一致；0.3.0-rc.1 新增的可选字段 `whenToUse` 与本包无关，不构成破坏；0.4.0-rc.1 的 `dsh-skill` 契约未变，但 web 预设给 `dsh-tool-subagent-control` 配了 `interrupt: false`，`interrupt_agent` 默认不再暴露，因此它从 `CORE_TOOLS` 移入 `OPTIONAL_TOOLS`。更早或更晚的版本只在 `engines.dsh` 声明的范围内被**假定**兼容，未逐一验证。
- **版本区间为什么这样写**：DSH 在挂载插件行之前用 `semver.satisfies(runtime, engines.dsh, { includePrerelease: true })` 判定兼容（`dsh-app-boot` 的 `lib/types/plugin-compatibility`），不满足时**整行拒绝**、技能目录直接消失且不给任何豁免提示。上界写 `<0.5.0-0` 而不是 `<0.5.0`：前者把 0.5 的预发布也挡在外面，后者会把它们放进来。这条判定由 `test/dsh-engines-range.test.mjs` 守住——它借用**本机安装的那份 semver** 跑与宿主相同的调用，断言「当前运行版本满足声明」「每个 `verified` 版本都满足声明」「区间仍拒绝下一条发行线」「当前发行线有实测记录」；把 0.6.0 的上界改回去，这个测试会立刻红。
- **兼容性证据是机器可读的**：`package.json` 的 `dsh.compatibility` 列出实测版本与对应测试文件（`verified[].evidence`），`assumed` 写清哪些区间只是声明、为什么。`npm run compat:report` 重新执行这些测试并生成 [docs/compatibility.md](./docs/compatibility.md)（含生成时间、命令、退出码与通过/失败数；执行不了的套件写 `not-run` 与原因，不会伪造 pass）。`npm run validate` 会核对 `verified[].evidence` 指向的文件真实存在，所以证据不会退化成散文。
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

技能目录里的 45 条描述每轮对话都在上下文里。按当前可见技能的 `description` 字符数估算，全量约 **4.1k token**（口径：`ceil(Σ description 字符数 / 4)`，与 `validate-skills.mjs` 的目录预算同一算法；技能名与分隔符不计入）。这个数字是 `diagnose()` 的 `catalogTokens`，配置裁剪前后的差值可以直接用它对比：全量 4108、`scenario: web` 约 929。插件配置可以把它裁剪成当前项目真正需要的子集，配置在 bundle 的插件行上。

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
| `runtimes` | `object` | 首选配置：键为运行时/套装 id 或别名（`py`、`jdk`、`dotnet-sdk`、`osgeo`、`qgis-lts`/`qgis-ltr`、`wbt`、`daf` 等，归一化为规范 id），值为路径字符串或 `{ path, env }`（`root` 是 `path` 同义词）。`path` 可以是安装根目录、bin 目录或可执行文件；`node` 的 `path` 是工作区目录；`env` 仅注入该运行时探测子进程。未知运行时/字段报错。 |
| `tools` | `object` | 高级按库覆盖：按库标识（或其别名/技能名，归一化为规范 id；另接受伪工具 `docker`）配置 `root` / `binaries`（可执行文件名 → 绝对路径）/ `env`。优先级高于 `runtimes`。未知工具报错。 |
| `discovery.auto` | `boolean` | 是否执行 PATH / 常见目录 / Python / Node / Docker 自动发现（默认 `true`）；显式配置与已记住的偏好始终生效。 |
| `discovery.extraPaths` | `string[]` | 追加搜索目录；在其中命中的结果来源记为 `config`。 |
| `discovery.probeTimeoutMs` | `integer` | 单个 `--version`/import 探测的超时（默认 3000）。 |
| `discovery.cacheTtlMs` | `integer` | 发现快照缓存有效期（默认 300000）；“安装后重试”会强制刷新。 |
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

**QGIS 正式版与 LTS**：`qgis` 与 `qgis-ltr` 是同属 `qgis` 库的两条运行时线，`runtimes.qgis` 可指向独立安装包目录（如 `C:\Program Files\QGIS 4.2.3` 或 `C:\Program Files\QGIS 3.44.15`）或 OSGeo4W 的 `apps/qgis` 前缀；`runtimes.qgis-ltr` 对应 LTS（如 `C:\Program Files\QGIS 3.44.15\bin\qgis_process-qgis-ltr.bat` 所在目录或 OSGeo4W 的 `C:\OSGeo4W\apps\qgis-ltr`）。只配其中一条即可覆盖 `qgis-process`/`pyqgis`/`qgis-server` 三个技能；两条都配时按优先级选用，显式配置的路径不做重分类，自动发现时 `Program Files/QGIS 3.x` 归 LTS、`4.x` 归正式版，OSGeo4W 的 `apps/qgis-ltr` 归 LTS、`apps/qgis` 归正式版。QGIS 运行时会自动派生 `QGIS_PREFIX_PATH`、`PYTHONPATH`、`QT_PLUGIN_PATH`、`GDAL_DATA`/`PROJ_LIB`/`PROJ_DATA` 与自包含 `PATH`，选择真实的 `qgis_process.exe`（Windows 上必要时回退到 `qgis_process-qgis-ltr.bat`/`qgis_process-qgis.bat` 包装器）；OSGeo4W 根目录下会识别 `bin/grass86.bat` 等版本化 GRASS 包装器。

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

`runtimes` 按运行时记住路径（同类技能下次直接可用），`tools` 保留高级按库覆盖；旧的 v1 文件不再读取，损坏或不支持的文件忽略并备份为 `.bak`；不可写时退化为仅内存；只保存路径与通过 `sanitizeEnv` 的环境变量（不存密码/token，派生环境不固化到文件），不写 profile、不改 PATH 或系统环境。`remember.enabled: false` 时填写路径只写入当前会话内存、不落盘。

### 原生设置面板与 HTTP 接口（v0.8.0）

面板挂在 DSH Web 的 Plugins 详情页（`plugins.bundle.config`，key 为包名），由根目录 `client.js` 与 `lib/panel.js` 组成，Host 路由前缀 `/opengis-skill`：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /opengis-skill/state` | 只读快照：技能目录配置与可见数、归一化配置、发现结果与来源统计、已记住偏好（只读读取，不备份/不改写文件）、是否可编辑；偏好文件缺失/损坏会如实报告。 |
| `POST /opengis-skill/refresh` | 清空发现缓存并重新探测（默认 3 秒超时/工具），返回更新后的状态。 |
| `POST /opengis-skill/config` | 请求体 `{ "patch": { ... } }`；仅接受 `scenario/groups/skills/exclude/runtimes/tools/discovery/prefer/remember`，先经 `normalizeConfig()` 校验并拒绝 `runtimes.*.env` 与 `tools.*.env` 中疑似凭据的环境变量，再调用 `configEditor.edit(entry, current => next)` 写回并等待宿主重载。`null` 表示删除该字段恢复默认；空的运行时/库条目自动丢弃。缺少 `configEditor` 或插件入口时返回 `CONFIG_UNAVAILABLE`。 |
| `POST /opengis-skill/preferences` | 请求体 `{ "action": "remove", "runtime": "python" }`、`{ "action": "remove", "library": "gdal" }`（`library` 也接受运行时 id/别名）或 `{ "action": "clear" }`，通过插件自有偏好存储移除/清空并失效发现缓存，返回 `persisted`、`removed`、`id` 与最新状态。 |

```bash
# 只读查看面板数据（与界面同一接口）
curl -s http://127.0.0.1:<port>/opengis-skill/state
```

面板只放本项目需要配置的内容，没有通用表单引擎、徽标或轮询；文案内置中/英双语（跟随 `ctx.locale` / 页面 `lang` / `navigator.language`），样式使用 DSH 主题变量。客户端文件是经典脚本（`window.__ModuleLoader__.load({ id: "@dsh-gis/dsh-opengis-skill", factory(require) { ... } })`），不需要打包步骤。`engines.dsh` 仍为 `>=0.2.0-rc.2 <0.5.0-0`：旧宿主忽略 `dsh.client` 与 `./client`，`webServer` 不存在时不注册路由，技能、工具与守卫不受影响。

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

当前快照对应上游提交 `upstream.json` 中记录的 `commit`（本版为 `55b87f4`，45 个技能、71 个文件，摘要以清单为准）：在上次同步的 `e47ff34` 基础上新增 GEOS、MapLibre GL JS、MapLibre Native、OpenDroneMap、STAC/COG/TiTiler 五个技能，并刷新了 GDAL 统一 CLI 写法、GeoPandas 1.2 的 `make_grid`/`read_file_info`/GeoParquet 2.0、Shapely 2.2 的新函数、PDAL 2.10 的新 stage、GRASS 8.5 的 JSON 输出与 `grass.tools`、MapServer 的 `map2img` 更名、DuckDB 的 GEOMETRY 内置类型等 20 余处正文。上游仍使用 Agent Skills 规范的六字段（`name` / `description` / `license` / `metadata{category,tags}`，另有可选的 `compatibility` 与 `allowed-tools`）；本包的解析器认识这层嵌套结构，校验脚本会拒绝规范外字段，因此上游若再改 frontmatter 形状，`npm run validate` 会在发布前报错而不是悄悄丢字段。`sync:check` 做双向比较：既检查已同步文件是否漂移，也检查上游新增/删除的技能是否遗漏。**`adaptations/` 不参与同步**：它属于本仓库的 DSH 适配层，同步只覆盖资产快照；上游新增技能后需要手工补一个 `adaptations/<skill>.md`，否则校验失败。

为避免伪造来源，`npm run sync` 要求 `--from` 指向 opengis-skills 的 **git 检出根目录**：脚本用 `git rev-parse --show-toplevel` 校验该目录就是仓库根，避免把外层仓库的 HEAD 误记成上游 commit；无法证明 commit 时同步直接失败。上游 `gis/` 下若出现没有 `SKILL.md` 的目录，同步会报错而不是静默跳过（否则上游改名会静默丢技能）；`gis/` 根目录的普通文件（上游分类索引 `gis/SKILL.md` 等）不参与同步，也不会被当作技能打包。

`upstream.json` 同时是一份完整性清单：`schemaVersion` 为 `1`，`hashAlgorithm` 为 `"sha256"`，`files` 以相对 `assets/` 的 POSIX 路径为键、对应文件的 SHA-256 摘要为值。`npm run validate` 会重新计算并比对全部摘要，因此**不依赖上游 checkout** 也能发现资产被手改、缺失或未列入清单的情况；CI 的 `sync` 任务再用固定 commit 的上游检出做一次 `sync:check`，确保快照与上游一致。

## 开发

需要 Node.js 22+。

```bash
npm run check       # validate + check:adaptations + check:citations + test，发布前必跑（也是 prepublishOnly）
npm run check:adaptations [skill...]  # 只校验 DSH 适配层，可指定技能
npm run check:citations               # 校验适配层指向的技能与版本号是否仍然存在
npm run validate    # 资产、六字段 frontmatter、内容质量、bundle 接线、完整性清单、分类法与 DSH 适配层
npm run diagnose    # 只读诊断：技能数/可见数/缺失/降级/悬空引用/哈希/目录 token/DSH 版本，healthy 为假时退出 1
npm run compat:report  # 重新执行契约测试并生成 docs/compatibility.md（真实退出码与通过/失败数）
npm test            # Node 内置测试运行器（本机装了 DSH 时额外跑真实注册表集成用例）
npm pack --dry-run  # 查看实际发布内容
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
│   ├── recipes.js                # 45 技能配方：能力标签、库别名、可执行文件、绑定、镜像、用法、版本/安装提示（v0.7.0）
│   ├── config.js                 # 插件配置校验与归一化：原有四字段 + tools/discovery/prefer/remember（v0.7.0）
