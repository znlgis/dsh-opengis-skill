# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2027-01-01

### Added — 1.0.0 稳定版与可验证的交付门禁

- **设置面板与配置接口加固**（`lib/panel.js`、`client.js`）：POST 路由强制 JSON 内容类型、同源与自定义头（`x-opengis-panel`）校验，前置 Content-Length 上限与流式超限拒绝，响应前检查 `headersSent`/`writableEnded`、状态码归一化与 `nosniff`/`Allow` 头，未知配置键/`__proto__` 等原型键 400 拒绝，状态快照中的敏感 env 值脱敏，`/preferences` 写盘失败时回退文档与响应状态一致，`/refresh` 复用刷新快照只探测一次。客户端拆分保存/刷新/偏好忙碌状态与请求代次，防重复提交与乱序覆盖；仅发送相对初始草稿有变化的字段的最小补丁（服务端按 key 合并）；保存后自动刷新不覆盖期间编辑；2xx 非 JSON/`ok:false`/超时与卸载中止处理；错误码双语映射、服务空态/括号/示例本地化与可访问性改进。
- **1.0.0 兼容与发布声明**（`package.json`、`lib/index.js`）：`dsh.client.inject` 声明 `@deepseek-ai/dsh-client-ui-plugin-manager`；发布包只携带 `docs/DETAIL.md` 与 `docs/compatibility.md`（内部设计稿 `docs/UPGRADE-PLAN.md` 仅保留源码并标注历史归档）；`assumed` 区间收紧为 `>0.4.0-rc.2 <0.5.0-0`，不再与已实测的 `0.4.0-rc.2` 重叠。
- **门禁可信度**（`scripts/mutate.mjs`、`scripts/check-coverage.mjs`、`scripts/check-rule-matrix.mjs`、`scripts/compat-report.mjs`、`.github/workflows/ci.yml`）：变异引擎在 engine error/超时与预算截断时不再假绿（`--require-complete`），时间预算在 setup 之后起算并按测试文件缓存 baseline 探测，`--max-mutants` 成为硬上限，`expandGlob` 拒绝逃逸并支持通配目录段，数字字面量下划线与导入扫描修复；覆盖率门禁校验期望文件集合与严格参数解析；规则矩阵校验 `RULES.sourceLine` 与真实调用点；兼容报告补齐工具/面板套件，超时/信号记 fail，`--out` 缺值报错；CI 改为统一运行 `npm run check`（含 `check:rules`）、增加 Node 26、显式超时/并发组与 sync `--expected-commit`，变异任务使用 `--require-complete`。
- **集成测试宿主探测**（`test/helpers/dsh-host.mjs`、`test/dsh-*.test.mjs`）：新增 `DSH_EXECUTABLE`/`DSH_INSTALL_DIR` 覆盖与 `DSH_REQUIRE_INTEGRATION=1` 严格模式，修正 macOS `Contents/Resources` 路径，engines 守卫补齐下一发行线探针并增加不依赖宿主安装的纯 Node 校验，固定 sleep 改为等待/轮询。

### Fixed — 选型、守卫、偏好与探测正确性

- **反引号命令与显式用法**（`lib/recipes.js`、`lib/advisor.js`）：修正反引号未匹配导致“用 `gdalwarp ...`”落入 needs-input 的缺陷；`parseUsageFromTask` 剥离成对引号并避免把疑问/文档语句当作用法；主能力加分按任务顺序；`ogrinfo` 纳入 GDAL 二进制；被目录裁剪掉的技能不再被选为确认方案；歧义提示不再承诺不存在的卡片。
- **确认与备选**（`lib/tool.js`、`lib/confirm.js`）：选择缺失/有阻塞的备选不再记为 confirmed 或写入会话方案，切换库时不会沿用原库显式用法；`acceptPath` 先校验路径确能解析到目标工具/运行时再持久化，失败不残留偏好并回报 `rememberError`/`rejectedEnv`；空输入、URL 与任意二进制名不再被接受；`resolveUserPath` 按库/运行时校验可执行文件名；非缺失流程的自定义文本不再当作填写路径；`install-retry` 空值保护；`inspect` 只读读取偏好且敏感 env 脱敏。
- **会话方案**（`lib/intent.js`）：纯追问（“为什么不用 QGIS？”）不再清空已确认计划；混合多个 GIS 库的调用不再借已确认库放行；删除只写不读、无限增长的 `tasks` 表；失效/追问/换库/换用法规则补充回归测试。
- **预执行守卫**（`lib/policy.js`）：`--help`/`--version`/`--debug` 等只读旗标不能再绕过写操作；单个 `&` 拆分命令段（保留 `2>&1` 重定向）；`docker container run` 等子命令正确判定；`PYTHON_IMPORT` 全局正则 `lastIndex` 污染修复；只识别可执行位置上的 GIS 命令，`dotnet build`/`grep grass`/`echo` 文本不再误伤；`curl -o`、SQL `INSTALL spatial`、`pip install gdal==...`/`apt-get install gdal-bin` 等边界补充；清理 `bruile` 拼写与重复写法；`run_code` 永不拦截、shell 工具检查的边界与文档统一。
- **偏好与配置**（`lib/prefs.js`、`lib/config.js`）：偏好文件容忍 UTF-8 BOM；敏感 env 过滤不再被安全名单绕过并覆盖 URL 内嵌凭据、Authorization/Bearer、常见 token 前缀；`rememberRuntime`/`remember` 拒绝未知 id/库；原子写唯一临时名与 0600/0700 权限；`tools.binaries` 键白名单、路径 trim/去成对引号、`probeTimeoutMs` 1–60000 与 `cacheTtlMs` 0–86400000 上界、重复运行时别名与空条目报错、config env 凭据拒绝。
- **本机发现与诊断**（`lib/probe.js`、`lib/runtimes.js`、`lib/diagnose.js`）：修复 Node 运行时 `found` 恒真；`describe(null)` 等非 Error cause 不再抛错；`scanConfiguredEntry` 按 wanted 过滤；`tools.qgis.root` 补齐 QGIS 派生 env/PyQGIS 解释器与安装根；运行时 env 对 standalone/python-import/node-dep/node 一致传播（配置 env 同时进入探测与执行方案）；Python import 与 QGIS 版本探测默认放宽到 10s/8s，显式非默认 `probeTimeoutMs` 统一覆盖；跳过 `qgis_mapserv.fcgi --version` 并复用套装版本；Docker inspect 区分镜像缺失/守护进程不可达/权限不足；Python 导入探测使用 `-B` 与中性 cwd；多捆绑解释器逐个尝试；`inferRoot` 识别 `Library/bin` 且不污染裸命令 root；`mergeProbeEnv` 仅 Windows 大小写不敏感；`checked` 条目有界；QGIS 行别分类按布局/包装器优先（LTS 线 `3.44+`、其余 3.x/4.x/5.x 归正式版）并支持 mapserv-only 根；GRASS 版本化包装器在按库 root/extraPaths 下可发现；node 依赖仅在 `node_modules` 已安装时 found，区分 `declared`/`installed`；发现缓存在探测完成后计时；`diagnose()` 永不抛错（`statSync`/非法路径/`readdir` 异常入 problems）、缓存键含注入项与偏好/环境变量、只读参考已记住偏好、`hostVersionHint` 路径解析稳健、`available` 计数语义一致（不再因 `auto:false` 强归零）、配方检查不因技能数不足跳过（`complete`/`missing`/`extra`/`skipped`）。
- **内容与链接工具**（`lib/catalog.js`、`lib/markdown-links.js`、`lib/taxonomy.js`、`lib/citations.js`、`lib/adaptations.js`）：同步字节规范化不再损坏非 UTF-8 文本；链接解析支持 query/fragment、`<path>` 与可选 title、忽略代码块伪链接，修复文件系统/盘根目录包含判断；taxonomy 原型链访问与配置列表 trim；三段式版本排除预发布/构建后缀且引用按文档顺序；适配层 missing→malformed 状态更新与行首标签锚定；属性测试反例写临时目录、墙钟断言放宽；`sync-units` 恢复 console 方法。
- **发布校验加固**（`scripts/validate-checks.mjs`）：`files` 必需清单补 `client.js`/`docs/DETAIL.md`/`docs/compatibility.md`，`exports` 必须声明 `./client`；严格日历日期校验（拒绝 `2026-02-31` 等滚动日期）与 hyphen 版本区间校验（拒绝 `" - "` 空区间）；`RULES` 的 129 条 `sourceLine` 与真实 `error()/warn()` 调用点重新对齐并由 `check:rules` 双向强制校验。

### Tests & Docs

- 更新与新增覆盖：`lib/policy.js`、`lib/advisor.js`、`lib/intent.js`、`lib/tool.js`、`lib/confirm.js`、`lib/prefs.js`、`lib/config.js`、`lib/probe.js`、`lib/diagnose.js`、`lib/panel.js`、`lib/catalog.js`、`lib/citations.js`、`lib/markdown-links.js`、`lib/taxonomy.js`、`lib/adaptations.js`、`scripts/*`、`client.js` 与对应测试套件；`test/helpers/dsh-host.mjs` 为三份集成测试共享宿主探测。
- 文档：README 恢复并重写被截断的目录结构、设计说明、故障排查、插件关系与许可章节，更新兼容性（0.4.0-rc.2 实测/assumed 区间）、守卫边界、服务配方数量、检查命令与包体积；`docs/UPGRADE-PLAN.md` 标注历史归档；`CHANGELOG.md` 记录 1.0.0；`docs/compatibility.md` 重新生成；`locale/{zh,en}.json` 与 `docs/DETAIL.md` 同步。

### Compatibility

- `engines.dsh` 保持 `>=0.2.0-rc.2 <0.5.0-0`；零运行时依赖，不 import DSH 内部包；旧宿主（仅 `skills`）行为保持不变；`dsh.client` 新增对 `plugin-manager` 的注入声明以匹配面板注册的 `plugins.bundle.config` 槽位。
## [0.9.0] - 2026-12-31

### Changed — 按运行时简化配置（同语言/同套装只配一次）

- **运行时优先的配置模型**（`lib/runtimes.js`、`lib/config.js`）：45 个技能按“到底需要配什么”归并为 11 个可选项（10 类运行时/套装/独立工具 + QGIS 正式版与 LTS 两条线）：`python`、`java`、`dotnet`、`docker`、`node`（工作区目录）、`osgeo4w`、`qgis`（正式版）、`qgis-ltr`（LTS）、`whitebox`、`duckdb`、`opengis-daf`。新增顶层 `runtimes` 字段，每项接受路径字符串或 `{ path/root, env }`；`tools` 保留为高级的按库覆盖（`root`/`binaries`/`env`）。优先级：`tools.<库>` > `runtimes.<运行时>` > 已记住偏好 > PATH/常见目录 > Python/Node 绑定。`gdal-api`、`pyqgis` 等技能归入其所属库（`gdal`、`qgis`），不再是独立配置项。
- **QGIS 正式版 + LTS**：新增 `qgis-ltr` 运行时，`qgis` 库同时被 `qgis` 与 `qgis-ltr` 覆盖（`runtimesOfLibrary("qgis")` 返回两条线）；`config.hasExplicitPath`/`isConfiguredTool`/`configuredLibraries`、`advisor` 评分与缺失提示均按两条线处理。探测支持 OSGeo4W 布局（`apps/qgis-ltr/bin/qgis_process.exe`、`bin/qgis_process-qgis-ltr.bat`）、独立安装包布局（`Program Files/QGIS 3.44.15` 与 `4.x`）、macOS `/Applications/QGIS*.app` 与 Linux `/opt/qgis*`、`/usr`；对无版本特征的通用根目录用版本号区分 4.x 正式版与 3.x LTS，显式配置的路径不做重分类。
- **运行时优先的探测**（`lib/probe.js`）：新增 `probeRuntime`/`probeRuntimes`/`summarizeRuntimes`，`discoverTools()` 返回 `{ checkedAt, runtimes, tools }`，每个库记录带 `runtime`、`executable`。一个 Java 可执行文件覆盖 4 个 Java 库技能、一个 .NET 覆盖 7 个、一个 Python 解释器覆盖 5 个 Python 包并可用于 `osgeo`/`qgis`/`duckdb` 探测、一个 OSGeo4W 根目录覆盖 GDAL/PROJ/GRASS/PDAL/GEOS/SpatiaLite/MapServer（含 `bin/grass86.bat` 版本化包装器）、一个 QGIS 根目录覆盖 `qgis_process`/`qgis_mapserv.fcgi`/PyQGIS；GRASS 包装器只在 `grass` 库上匹配，不会污染其他 OSGeo4W 工具。
- **派生环境与包装器**：OSGeo4W 与 QGIS 运行时自动派生 `GDAL_DATA`、`PROJ_LIB`/`PROJ_DATA`、`QGIS_PREFIX_PATH`、`PYTHONPATH`、`QT_PLUGIN_PATH` 与自包含 `PATH`（`record.env` 与计划里的 `selected.env` 一致）；QGIS 选择真实 `qgis_process.exe` 而非 `.bat` 作为可执行文件（同时保留 Windows 批处理包装器作为回退，经 `cmd.exe` 以固定参数与 verbatim 引号执行，其他探测仍是无 shell 的 `spawnSync`）。Python 绑定探测优先使用已解析的 Python/QGIS/OSGeo4W 解释器，`qgis` 模块输出 `Qgis.QGIS_VERSION`。
- **确认卡片与偏好**（`lib/prefs.js`、`lib/tool.js`、`lib/confirm.js`）：偏好文件升级为 `schemaVersion: 2`，`{ tools, runtimes }` 双段（旧的 v1 文件不再读取，损坏/不支持的文件仍备份为 `.bak`）。卡片第二问与“填写已有安装路径”均改为**按运行时记住一次**：填一次 Python/JDK/QGIS/OSGeo4W 路径，同运行时/套装全部技能下次直接可用；只保存路径（派生环境每次由路径重新计算，避免固化过期路径），`remember.enabled: false` 时只写入会话内存覆盖层。`opengis_decide` 结果新增 `rememberedRuntime` 字段；Docker 服务仍按库覆盖记忆，`runtimes.docker` 只固定 Docker CLI。
- **提示与诊断**（`lib/advisor.js`、`lib/diagnose.js`、`scripts/diagnose.mjs`）：`selected`/`missing` 增加 `runtime`/`runtimeLabel`/`runtimeEntry`/`runtimeAlternates`；缺失/回退阻塞项指出所属运行时与可填写的 `runtimes.<id>`；`why` 说明“由已配置的运行时提供（覆盖 N 个库）”。`diagnose()` 新增 `runtimes` 摘要、`discovery.runtimesAvailable`、`config.runtimes` 与 `preferences.runtimes/runtimeCount/toolCount`；`--human` 输出可用/未发现的运行时与套装。
- **设置面板重构**（`lib/panel.js`、`client.js`）：五个页签调整为——**运行时与工具**（默认；每个运行时一行：检测状态、来源、实际路径/版本、覆盖技能数、路径与 env 输入、清除；底部折叠“高级：按库覆盖”）、**技能目录**（原发现策略/偏好/超时/TTL 收进“高级：发现策略与偏好”折叠区）、**本机工具状态**（按类别分组：Java、.NET、Python、Node、OSGeo4W、QGIS、独立工具、容器与服务）、**服务与镜像**（Docker 与 6 个服务技能的镜像状态，只显示、不自动拉取）、**已记住的偏好**（按运行时与按库覆盖两组，可分别移除或清空）。`GET /state` 增加 `runtimes`、`categories`、`services`、`options.runtimes` 与 v2 偏好字段；`POST /config` 白名单新增 `runtimes` 并同样拒绝凭据类 env、空条目自动丢弃；`POST /preferences` 支持 `{ action: "remove", runtime }` 与别名解析；偏好存储需同时具备 `saveTools`/`saveRuntimes`。
- **性能与正确性**：一次发现内的版本探测结果按可执行文件去重缓存（本机实测子进程调用由 33 次降至约 25 次、耗时约 3 秒）；修复 Python 解释器探测里 `join` 误传两参的缺陷；环境变量大小写不敏感合并（Windows `Path` 与 `PATH` 不重复）；`tools.docker`（配置或已记住的 `root`/`binaries`）仍可作为 Docker CLI 的高级覆盖；`opengis_decide`/`panel` 不丢弃 Node 工作区目录。

### Tests & Docs

- 新增 `test/runtimes.test.mjs`（运行时/别名/分类/覆盖完整性：41 个库、45 个技能、QGIS 两条线）；更新 `test/config.test.mjs`、`test/prefs.test.mjs`、`test/probe.test.mjs`、`test/diagnose.test.mjs`、`test/tool.test.mjs`、`test/panel.test.mjs`、`test/client-panel.test.mjs` 与 `scripts/mutation-test-map.json`；README、docs/DETAIL.md、locale/{zh,en}.json 与类型声明（新增 `lib/runtimes.d.ts`）同步说明 `runtimes`、QGIS 正式版/LTS、面板五个页签与偏好 v2 文件格式。

## [0.8.0] - 2026-12-31

### Added — 原生设置面板（参考 @dsh-gis/dsh-qwen-token-plan-allin 的做法，按本项目需要精简）

- **浏览器端面板**（`client.js`，`./client` 导出，`dsh.client: { platform: "web", immediately: true, inject: ["@deepseek-ai/dsh-client-ui-conversation", "@deepseek-ai/dsh-client-ui-settings"], external: [] }`）：以 `window.__ModuleLoader__.load({ id, factory(require) { ... } })` 注册到 DSH Web 客户端，在 **Plugins → 已安装 → OpenGIS 技能包 → 设置** 的 `plugins.bundle.config` 槽位（key 为包名）渲染一个只服务本项目的面板；零构建、React 取自宿主共享模块表、样式走 DSH 主题变量与内置中/英双语。五个页签：**技能目录**（场景预设/分组/显式技能/排除）、**发现策略与偏好**（自动发现、额外搜索路径、探测超时、缓存 TTL、偏好库顺序、记住开关）、**按库指定路径**（root / binaries / env，可增删库）、**本机工具状态**（已发现/缺失、来源、根目录、可执行文件与版本、已检查位置、缺失说明）、**已记住的偏好**（文件位置/存在性/数量、按库移除、清空）。没有通用表单引擎、徽标或轮询；`document`/`slots` 缺失或注册失败时只告警不抛错，样式随 `ctx.effect` 清理。
- **Host 面板接口**（`lib/panel.js`，随 `webServer` 可选装配）：通过 `ctx.inject(["webServer"], …)` + `webCtx.effect` 注册同源前缀路由 `/opengis-skill`（`kind: "prefix"`, `auth: "required"`），提供 `GET /state`（只读快照；偏好文件只读读取，不改写/不备份）、`POST /refresh`（失效并重新探测发现缓存）、`POST /config`（请求体 `{ patch }`；只接受 `scenario/groups/skills/exclude/tools/discovery/prefer/remember`，先 `normalizeConfig()` 校验并拒绝疑似凭据的 env，再经 `configEditor.edit(entry, current => next)` 写回 profile 并沿用普通字段的重新加载生命周期；`null` 删除字段恢复默认；缺少 `configEditor`/入口返回 `CONFIG_UNAVAILABLE`）、`POST /preferences`（`remove` 指定库或 `clear` 全部，经插件自有偏好存储落盘/内存退化并失效发现缓存）。请求体上限 256KB，错误统一返回 `{ ok: false, error: { code, message } }` 与 `cache-control: no-store`。
- **共享运行时**：`apply()` 创建的运行时同时供 `opengis_decide`/预执行守卫与面板使用，面板“重新探测工具”和偏好操作立即反映到工具结果；`configEditor` 与 `ctx.fiber.entry` 在请求时解析以适配插件重载。宿主无 `webServer` 时 `apply()` 不增加任何注入/路由（`inject` 仍为 `["skills"]`），行为与 0.7.0 相同；旧版 DSH 忽略 `dsh.client` 与 `./client`。
- **修复**：`apply()` 把带派生 `selection` 的归一化配置传给 `createPluginRuntime()` 时会被二次校验拒绝并静默退回默认配置（`tools/discovery/prefer/remember` 配置因此对 `opengis_decide` 不生效、`inspect.config.error` 非空）；`resolveConfig()` 现在剥离派生字段后再校验（`lib/tool.js`）。
- **测试与文档**：新增 `test/panel.test.mjs`（状态快照、只读偏好、路由方法/路径、刷新、配置白名单/校验/凭据拒绝/错误映射/超大请求、偏好移除/清空、路由注册与释放、`wireSettingsPanel` 各分支）与 `test/client-panel.test.mjs`（在 `vm` 中加载浏览器脚本，覆盖清单声明、槽位注册/清理/降级、语言检测、翻译回退、表单解析与补丁构建、各页签渲染、保存/刷新/偏好操作/失败与只读状态）；`test/toolkit.test.mjs` 补配置传播、面板路由装配与共享运行时测试；`test/config.test.mjs`、`test/scripts.test.mjs`、`test/check-scripts.test.mjs` 同步版本/夹具。README、docs/DETAIL.md、locale/{zh,en}.json 补充面板说明与接口表；类型声明新增 `lib/panel.d.ts` 并更新 `lib/index.d.ts`。

### Compatibility

- `engines.dsh` 保持 `>=0.2.0-rc.2 <0.5.0-0`；面板相关新增能力只使用已在 DSH 0.4.0-rc.2 源码核对过的公开契约（`ctx.inject(["webServer"])`、`webServer.register({ kind: "prefix", path, auth: "required", handler })`、`configEditor.edit(entry, change)`、`plugins.bundle.config` 槽位与 `window.__ModuleLoader__` 客户端模块格式）；零运行时依赖、不 import DSH 内部包。

## [0.7.0] - 2026-12-31

### Added — GIS 任务执行入口（自主选型 + 本机工具发现/配置 + 确认 + 预执行守卫）

- **`opengis_decide` 工具**（`lib/tool.js`）：按任务能力、用户显式指定的库/用法与本机工具发现结果，给出主选方案、备选方案、绝对可执行路径、子进程 env 与用法要点。支持四种情形：未指定库（G1，给出主选+备选并请用户确认）、指定库未指定用法（G2，锁定该库并按环境决定用法后确认）、指定库和用法（G3，用法原样保留，无阻塞/风险时直通 `direct`）、指定库不可用（G4，不静默换库，列出缺失项与已检查位置，卡片给出“填写已有安装路径 / 安装后重试 / 改用其他库 / 取消”）。`inspect: true` 返回只读发现/配置快照，不弹确认、不记录任务。工具以原生对象注册（不 import DSH 内部包），输出符合 DSH 支持的 JSON Schema 子集；工具 guidance 随工具可用性渲染。
- **本机工具发现（只读）**（`lib/probe.js`、`lib/recipes.js`、`lib/config.js`）：45 个技能的能力标签、库别名、可执行文件、Python/Node 模块、Docker 镜像与用法模板登记在 `lib/recipes.js`。发现按固定优先级“用户显式配置 > 已确认偏好 > PATH（含 `discovery.extraPaths`）> 常见安装目录 > Python 绑定 > 工作区 Node 依赖 > 随包技能”进行；子进程探测使用固定参数与超时（默认 3 秒），结果带来源标记与 TTL 缓存（默认 5 分钟），不联网、不安装、不递归扫描，未找到时附已检查位置。
- **插件配置新字段**：`tools`（按库配置 `root`/`binaries`/`env`）、`discovery`（`auto`/`extraPaths`/`probeTimeoutMs`/`cacheTtlMs`）、`prefer`（偏好顺序）、`remember`（`enabled`）。未知工具标识、未知字段或错误类型在插件加载时报错；配置了但本机不存在的路径不导致加载失败，决策与诊断会说明。
- **确认偏好持久化**（`lib/prefs.js`）：仅当用户在确认卡片第二问选择“记住”时写入 `$DSH_HOME/plugin-data/opengis-skill/preferences.json`（`DSH_HOME` 优先，缺省 `~/.dsh`）；原子写（同目录临时文件 + rename）、损坏文件忽略并备份为 `.bak`、不可写时退化为仅内存并报告；拒绝保存疑似凭据的环境变量名/值；不写 profile、不改 PATH/全局环境。`remember.enabled: false` 时“填写已有安装路径”只在本次会话的内存覆盖层生效，不写入磁盘。`diagnose()` 通过只读读取器读取偏好文件（报告 `exists` / `error`，不改写、不备份用户文件）。
- **确认卡片**（`lib/confirm.js`）：复用 `ctx.userQuestions.ask`，`detail` 为受控长度（≤1800 字符）的 Markdown（任务、主选与理由、本机证据、用法、备选与取舍、将加载技能、缺失项与已检查位置），主问题选项不超过 5 个；第二问询问是否记住。子代理（`DELEGATED_CALLER`）与无 `userQuestions` 宿主不崩溃，返回 `status: "needs-confirmation"` 的完整草案（`draft: true`）并提示由父代理/用户确认；“安装后重试”强制刷新发现缓存后重新评估并再次确认。
- **会话已确认方案**（`lib/intent.js`）：按会话记录当前任务的已确认/直通方案（库、技能、路径、env、用法、任务指纹、时间、显式指定）；同一任务、短确认语（“继续/好的”）与纯追问沿用方案；新任务或显式换库/换用法时旧方案失效（装配时监听宿主的 `agent/inbox/claimed` 事件，拿到新用户消息文本即调用失效规则）；重启后内存表清空，首次 GIS 实操会重新引导确认。
- **预执行守卫**（`lib/policy.js`，`tools/pre-execute`）：只检查可直接识别的 GIS 命令/脚本调用。**永不拦截 `run_code`、终端与 shell 工具**；只读探测（`--version`/`--help`/查询类命令）与无关调用放行；GIS 实操在当前任务存在匹配的已确认/直通方案时放行，否则以可操作提示拒绝（“需先调用 `opengis_decide` 完成选型与确认…”）；识别不确定时放行；不替代宿主原有审批与沙箱规则。
- **可选装配**（`lib/index.js`）：`inject` 仍为 `["skills"]`，provider 注册行为不变；仅当宿主提供 `tools` 服务时通过 `ctx.inject(["tools"], …)` 注册工具与监听器，无 `tools`/最小宿主退回 v0.6.2 行为；卸载时自动清理。
- **诊断扩展**（`lib/diagnose.js`、`scripts/diagnose.mjs`）：新增 `tools`（每库发现结果）、`discovery`（自动发现开关/来源统计/已发现数）、`config`（归一化后的新字段）、`preferences`（偏好文件位置与已记住数量）、`recipes`（配方覆盖检查）、`environment` 字段；既有字段与 `healthy` 语义不变，真实包下 `problems` 仍为空；`--human` 输出追加工具发现与确认偏好摘要。
- **适配层与文档**：`adaptations/common.md` 新增“先选型再执行（`opengis_decide`）”说明及无该工具时的退回路径；README、docs/DETAIL.md、locale/{zh,en}.json 补充自主选型、发现/配置、确认与守卫说明及配置示例；`dsh.compatibility.verified` 补充 0.4.0-rc.2 的契约、注册表集成、工具链集成与版本区间证据。
- **测试**：新增 `test/recipes.test.mjs`、`test/config.test.mjs`、`test/prefs.test.mjs`、`test/probe.test.mjs`、`test/advisor.test.mjs`、`test/intent.test.mjs`、`test/confirm.test.mjs`、`test/tool.test.mjs`、`test/policy.test.mjs`、`test/dsh-tools-integration.test.mjs`。

### Compatibility

- `engines.dsh` 保持 `>=0.2.0-rc.2 <0.5.0-0`；新能力只使用已在 0.4.0-rc.2 源码核对过的公开服务/事件（`ctx.inject`、`ctx.tools.register`、`tools/pre-execute`、`ctx.userQuestions.ask`、`ctx.get`），可选服务缺失即退回原 provider 行为；零运行时依赖，不 import DSH 内部包。

## [0.6.2] - 2026-12-27

### Fixed — DeepSeek Harness 0.4.0-rc.1 适配

- **`engines.dsh` 放宽到 `>=0.2.0-rc.2 <0.5.0-0`**（原为 `>=0.2.0-rc.2 <0.4.0-0`）。DSH 在挂载插件行之前用 `semver.satisfies(runtime, engines.dsh, { includePrerelease: true })` 判定兼容（`dsh-app-boot` 的 `lib/types/plugin-compatibility`），上界 `<0.4.0-0` 在 0.4.0-rc.1 下不满足，整行会被拒绝加载，45 个 GIS 技能不会出现在会话目录里。上界取 `<0.5.0-0` 以保留对下一条发行线预发布的排除。0.4.0-rc.1 的 `dsh-skill` 契约经逐项核对未变：`registerProvider` 的 `signal` 与可选 `invalidate`、`list()` 完整数组简写、`get()` 的 `SkillDefinition | undefined`、`BUNDLED_SKILL_RANK = 600`、`validateCandidate`/`validateDefinition` 规则一致；`whenToUse` 仍是可选字段。
- **`dsh.compatibility` 补 0.4.0-rc.1 证据**：`verified` 新增 0.4.0-rc.1 的三条记录（契约回归、真实注册表集成、版本区间守卫）；`assumed` 新增 `>0.4.0-rc.1 <0.5.0-0`（0.4.x 后续预发布，需要新的实测），并把 `>0.3.0-rc.1 <0.4.0-0` 的说明改为 0.3.x/0.4.0 预发布过渡区间（两个端点 0.3.0-rc.1 与 0.4.0-rc.1 均已实测）。
- **`interrupt_agent` 从 `CORE_TOOLS` 移入 `OPTIONAL_TOOLS`**（`lib/adaptations.js`）：0.4.0-rc.1 的 `dsh-base` 与 `standard`/`ptc`/`cordis` web 预设都把 `dsh-tool-subagent-control` 配成 `interrupt: false`，该工具默认不再出现在模型工具面；留在核心名单会允许适配层把它当默认核心工具引用。`test/constants.test.mjs` 与 `test/adaptations.test.mjs` 同步断言；没有适配文件引用它，核心工具门槛不变。
- **`adaptations/common.md` 可选能力一段按 0.4 修正**：Agent Teams、桌面控制、派生会话仍属可选插件，`interrupt_agent` 与定时任务也可能不在当前会话（定时任务在 0.4 的 standard/ptc 预设默认挂载，其他预设或更早版本没有），保留「没有就退回」的措辞。
- **文档与注释同步**：README 兼容性一节（实测版本、`<0.5.0-0` 上界、工具清单）与 `test/dsh-contract.test.mjs` 的契约版本注释改为 0.4.0-rc.1；`docs/compatibility.md` 由 `npm run compat:report` 重新生成。

## [0.6.1] - 2026-12-12

### Fixed — DeepSeek Harness 0.3.0-rc.1 适配

- **`engines.dsh` 放宽到 `>=0.2.0-rc.2 <0.4.0-0`**（原为 `>=0.2.0-rc.2 <0.3.0-0`）。DSH 在挂载插件行之前用 `semver.satisfies(runtime, engines.dsh, { includePrerelease: true })` 判定兼容（`dsh-app-boot` 的 `lib/types/plugin-compatibility`），不满足时整行拒绝：0.3.0-rc.1 下本包的 bundle 行报 `incompatible-version`，45 个 GIS 技能一个都不出现在会话目录里。上界取 `<0.4.0-0` 而不是 `<0.4.0`，因为后者会把 0.4 的预发布一起放进来。0.3.0-rc.1 的 `dsh-skill` 契约经核对与本包实现一致（`registerProvider` 的 `signal`/`invalidate` 控制、`list()` 的完整数组简写、`get()` 的 `SkillDefinition | undefined`、`BUNDLED_SKILL_RANK = 600`、`SkillCandidate.metadata`、`validateCandidate`/`validateDefinition` 规则），新增的可选字段 `whenToUse` 不涉及本包，因此本次是版本声明的修正而不是注册逻辑的改写。
- **新增 `test/dsh-engines-range.test.mjs`**：把这类「版本声明漂移」变成可回归的测试。它借本机安装的那份 `semver` 跑与宿主相同的调用，断言四件事——当前运行版本满足 `engines.dsh`、每个 `dsh.compatibility.verified` 版本都满足、区间仍拒绝下一条发行线（`0.4.0-0` 与 `0.4.0-alpha.1`）、当前发行线有实测记录。把上界改回 `<0.3.0-0` 会立刻失败并打印「the host refuses the whole bundle, so the skill catalog disappears」；未安装 DSH 时跳过。
- **`dsh.compatibility` 补 0.3.0-rc.1 证据**：`verified` 增加 0.3.0-rc.1 的三条记录（契约回归、真实注册表集成、版本区间守卫），`assumed` 改成三段并各自写明理由（`>=0.2.0-rc.2 <0.2.2-rc.5`、`>0.2.2-rc.5 <0.3.0-rc.1`、`>0.3.0-rc.1 <0.4.0-0`），把「实测」与「只是声明」分开。

### Fixed — 工具白名单里已不存在的 `working_directory`

- **`CORE_TOOLS` 移除 `working_directory`**（`lib/adaptations.js`）：DSH 0.2.2-rc.3 起已删除该模型工具及其包，命令改用 `workdir` 参数、目录以用户上下文的 `Current working directory` 为准，只剩 Host 操作能移动会话目录。它留在核心工具名单里，等于允许适配层写出「模型去调用一个宿主只会回 `unknown tool` 的工具」而被校验放过。45 个适配文件都没有引用它，移除不影响任何技能的引号门槛。
- **`OPTIONAL_TOOLS` 增加 `enter_worktree`/`exit_worktree`**：二者来自可选 bundle `dsh-experimental-tool-worktree` 而非基础分发，会话可能没有，因此只能与「退回相对路径」的写法一起出现。
- **工具来源注释按 0.3.0-rc.1 重新核对**：`CORE_TOOLS` 的其余 31 个工具在 0.3.0-rc.1 的 `dsh-base` 与 web 预设里逐个核实仍在注册；`test/constants.test.mjs` 的两张快照与 `README` 的说明同步更新。

### Changed

- **README 兼容性一节重写**：写清版本区间为什么这样写（宿主的判定调用、整行拒绝的后果、`<0.4.0-0` 与 `<0.4.0` 的区别）、实测版本变成 0.3.0-rc.1 与 0.2.2-rc.5 两个、新守卫测试守住哪些不变量。
- **`docs/compatibility.md`** 重新生成，环境一行记录本次实测的 DSH 版本。

## [0.6.0] - 2026-12-09

### Added — 验证门禁：覆盖率、规则矩阵与变异测试

- **`npm run check:coverage`**（`scripts/check-coverage.mjs`）：在整轮测试上跑 Node 覆盖率，按文件执行下限（`lib/*.js` 分支/行/函数 ≥90%，`scripts/*.mjs` ≥85%），聚合按 Node 的 `all files` 加权口径执行 ≥95/88/95，让大文件无法藏在许多小文件后面；兼容 Node 22 的 `# ` 与 Node 24 的 `ℹ ` 两种表格前缀，先剥离 ANSI 再解析，并写出 `reports/coverage.json`。
- **`npm run check:rules`**（`scripts/check-rule-matrix.mjs`）：`scripts/validate-checks.mjs` 导出 `RULES`（129 条，每条对应一个 `error()`/`warn()` 调用点），负例测试用 `// rule: <id>` 注解声明归属；门禁双向核对——规则缺负例、注解引用不存在的规则都失败，矩阵写入 `reports/rule-matrix.json`。
- **`npm run mutate`**（`scripts/mutate.mjs` + `scripts/mutate-operators.mjs`）：零依赖变异引擎，14 个算子、固定种子、`mkdtemp` 沙盒、每个变异体做 SHA-256 字节还原校验；对 lib 生成 2200、scripts 生成 5976 个变异体，按 `scripts/mutation-test-map.json` 映射到最快的检测测试，报告逐文件 killed/survived/score 与 `partial` 标记。ad-hoc 实测：lib 采样 100/100 killed = 100%，scripts 采样 113/120 = 94.17%。
- **`test/properties.test.mjs`**：固定种子的属性/模糊测试，含 10,000 条 SKILL.md 前置字段生成输入（不变量：抛带路径的 `Error`，或返回合规 `{name, description, body}`），以及选择代数、引用幂等、README 生成段往返、链接解析不变量。

### Changed — 可测性重构（CLI 输出逐字节不变）

- **`scripts/validate-skills.mjs`** 从 1013 行整体执行改为 66 行 CLI，校验逻辑移入 `scripts/validate-checks.mjs`（1,220 行纯函数，io 与 lib 读取器可注入）；重构前后仓库上的 stdout/stderr golden diff 为空，退出码一致。
- **`scripts/sync-opengis-skills.mjs`**：路径改为可注入（`pathsFor(root)`），并加 import 守卫——导入模块不再触发真实同步；`--check` 新增 `--expected-commit <sha>` / `OPENGIS_SKILLS_EXPECTED_COMMIT` seam，默认行为不变。
- **`scripts/compat-report.mjs`、`scripts/diagnose.mjs`、`scripts/check-adaptations.mjs`、`scripts/check-citations.mjs`**：判定逻辑抽出为可导出函数（新增 `scripts/check-core.mjs`），CLI 只负责文件系统边界与控制台/退出码契约。
- **`lib/diagnose.js`**：新增 test-only 注入缝（`readdir`、`probeHostVersion`、`citationProblems`），默认值与生产行为逐字节一致。

### Fixed — 测试不再依赖本机相邻 checkout

- `test/scripts.test.mjs` 的两个 sync 测试原先在缺少 `../opengis-skills` 或提交不匹配时直接 skip，现在用已 vendored 的字节在 `mkdtemp` 仓库里物化一个确定性 checkout 并提交，经 `--expected-commit` 校验 provenance；本机存在真实 checkout 时仍跑真实路径。`npm test` 的 skip 数从 2 降到 0。
- 变异引擎不再把「检测器无法运行」记为 kill：Linux 上 `node --test` 找不到测试文件时退出 1，曾产生假击杀并虚高分数；现在识别 `Could not find`/模块加载错误为 engine error 且不计入分数。

### CI

- 三 OS（ubuntu 22、ubuntu 24、windows 24）的 test job 在 `npm test` 之后加跑 `npm run check:coverage`，覆盖率回退即红。
- 新增独立 `mutation` job（120 变异体、900s 预算）并上传 `reports/mutation.json` 作为证据；预算截断时报告标 `partial`，不虚报分数。
- `npm run check` 现为 validate → check:adaptations → check:citations → test → check:rules → check:coverage，实测约 45–56 秒。
## [0.5.2] - 2026-11-24

### Added — 可诊断性与兼容性证据

- **`diagnose()`**（`lib/diagnose.js`，包根再导出）：同步、只读、不抛错的诊断入口，返回 `provider`/`packageVersion`/`skills`/`visible`/`missing`/`degraded`/`danglingRefs`/`hashMismatch`/`catalogTokens`/`hostVersionHint`/`healthy`，外加 `problems` 汇总内部异常。`healthy` 严格等于四个契约数组全空；`catalogTokens` 口径为 `ceil(Σ 可见 description 字符数 / 4)`；`hostVersionHint` 先看 `DSH_VERSION`/`DSH_HOST_VERSION`，再从已安装桌面应用的 `app.asar` 里读运行时版本，探不到给 `null`。普通 Node 无法把 `app.asar` 当目录读，因此这里按 ASAR 头解析成员，失败静默降级。
- **`npm run diagnose`**（`scripts/diagnose.mjs`）：JSON 到 stdout，`healthy === true` 退 0、否则退 1；`--human` 输出中文摘要。
- **交叉引用判定抽成 `lib/citations.js`**：`scripts/check-citations.mjs` 与 `diagnose()` 共用同一套规则（技能名指针、三段式版本漂移、两段式版本警告），避免 CI 门禁与诊断结论各说一套。
- **场景预设**（`lib/taxonomy.js` 的 `SCENARIO_PRESETS`）：`web`/`server`/`data`/`all` 四个预设映射到分组集合；插件配置新增 `scenario` 字段，与 `groups` 取并集、非空 `skills` 覆盖分组、`exclude` 最后应用，未知场景名报错。
- **`dsh.compatibility` + `npm run compat:report`**：`package.json` 声明实测版本与证据测试文件（`verified[].evidence` 必须真实存在，`npm run validate` 会校验），`scripts/compat-report.mjs` 真实执行契约测试与集成测试并生成 `docs/compatibility.md`（退出码、通过/失败/跳过数、耗时、生成时间、探测到的 DSH 版本）；测试文件缺失或全部跳过时写 `not-run` 与原因，绝不伪造 pass。

### Fixed — 缺适配文件不再让技能加载失败

- **`readAdaptation` 区分两类失败**（`lib/adaptations.js`）：文件缺失（`ENOENT`/`ENOTDIR`/`EISDIR`）时返回空串并记入模块内降级表，技能降级为「上游正文 + `common.md`」继续加载；内容不合规（不以 `## DeepSeek Harness 使用建议` 开头）仍然抛错，因为那是打包错误。`composeSkillContent` 在无专属指南时不再留下重复分隔符。降级表以 adaptation root 为键而不是挂在 provider 上：`get()` 的返回值受宿主 `validateDefinition` 约束、provider 对象是冻结的，而 `diagnose()` 必须同步（一行 `node -e` 会直接 `JSON.stringify` 结果），同步探测路径与异步加载路径共用同一张表。

### Changed

- **README**：新增「可诊断」「场景预设」「目录 token 估算口径」「机器可读兼容性证据」说明；目录结构补 `lib/citations.js`、`lib/diagnose.js`、两个新脚本与 `docs/compatibility.md`；故障排查补诊断用法、`unknown scenario` 与降级语义。
- **`npm run validate` 扩展**：`REQUIRED_SCRIPTS` 增加 `diagnose`/`compat:report`；新增 `checkCompatibility` 校验 `dsh.compatibility` 形状、`verified[].evidence` 指向真实文件、`docs/compatibility.md` 携带生成标记；入口脚本必须存在。
- **测试**：新增 `test/diagnose.test.mjs`（好包全绿、缺 adaptation 降级、内容不合规仍抛错、哈希不符、缺失技能、悬空引用、坏安装不崩溃、非法配置、版本探测）；`test/taxonomy.test.mjs` 增加场景预设与优先级用例；`test/adaptations.test.mjs` 增加降级与同步/异步一致性用例；`test/scripts.test.mjs` 增加 `node -e` 动态 import、诊断 CLI 退出码、`compat:report` 的 pass / not-run 两种诚实记录。

## [0.5.1] - 2026-11-19

### Fixed — DeepSeek Harness 0.2.2 compatibility

- **`get()` 现在按注册表契约返回 `undefined`**（`lib/index.js`）：候选不在本 provider 目录内、已被配置过滤掉、或 `SKILL.md` 在发现与加载之间被删除时，返回 `undefined` 让宿主报告「unknown or no longer available」；此前抛出的 `unknown skill` / `ENOENT` 会把一次普通查找变成工具失败。类型声明同步为 `Promise<OpenGisSkillDefinition | undefined>`（`lib/index.d.ts`）。
- **取消不再被误报成安装损坏**（`lib/adaptations.js`）：`readFile` 取消时拒绝的是 `signal.reason` 而不是 `AbortError`，旧代码因此把取消包装成「missing DSH adaptation … run npm run validate」。新增 `isAbort()`（同时看 `signal.aborted`、`ABORT_ERR` 与 `AbortError`/`TimeoutError`），取消原样抛出；其余读取失败的错误信息带上错误码（`ENOENT`/`EACCES`），不再一律说成「缺文件」。
- **注册表生命周期信号接入加载路径**：`apply()` 把 `registerProvider` 的 `control.signal` 传进 provider，与调用方 `options.signal` 合并（`AbortSignal.any`），插件卸载时正在进行的 `get()` 会及时收敛。
- **工具清单按 0.2.2-rc.5 的真实来源重分**：`CORE_TOOLS` 改为官方分发自带的工具（`bash`、`pwsh`、文件与检索、`job_*`、`subagent` 家族、`skill`、`present`、`todo_write`、Web、`working_directory`、`ask_user_question`、目标与 Agent Teams 等，已对照 `dsh-base` 与 web 预设的行清单核实），`ops_bash`、`run_code`、`load_workspace_dependencies` 移到 `OPTIONAL_TOOLS`——它们分别来自第三方 Ops 插件、PTC 预设与 web 预设，并非每个构建都有。45 个适配文件仍各自引用不少于 2 个核心工具，`common.md` 引用 14 个，门槛不变。
- **可选工具兜底措辞**：`common.md` 新增「shell 工具名」一条，说明 `ops_bash` 与官方 `bash` 是同一消费者的两种暴露方式、没有插件时替换即可；`load_workspace_dependencies` 缺失时按平台自探解释器路径。两处都带退路，`commonProblems` 的兜底约束得以通过。
- **未完成标记检查对中文生效**（`lib/adaptations.js`）：旧正则把 `TODO/FIXME/TBD` 与 `待补充/占位` 放在同一组、外面套 ASCII 词边界符，中英文分支因此永远命不中中文文本。改为 ASCII 分支保留词边界、中文分支直接匹配，并排除合法词「占位符」；残留的 `待补充`/`占位` 现在会被 `npm run validate` 拒绝。

### Fixed — routing, links, diagnostics

- **路由打分改为整词匹配**（`lib/taxonomy.js`）：描述里的拉丁词此前用裸 `includes`，`geos` 会命中 `GeoServer`、`jts` 会命中版本号。新增 `containsTerm()` 对含拉丁字母的词要求前后非字母数字边界，纯中文关键词仍按子串匹配；给 `pyqgis` 补 `QGIS 环境`、`initQgis` 两个请求原话，中文用例仍全部命中前三。
- **Markdown 链接正则支持一层成对括号**（`lib/markdown-links.js`）：形如 `x → reference/foo_(bar).md` 的链接不再被截成 `reference/foo_(bar`，目标也不再跨行；资产里当前没有这类链接，属于失败即报错的健壮性修复。
- **`list()` 每次返回新数组**：元素仍冻结，但调用方排序或截断不再可能改到 provider 内部目录。
- **`check-citations.mjs` 版本号按整词比对**：`3.9` 不再被 `13.9`/`3.9.1` 误命中，真实漂移不再被掩盖。
- **`check-adaptations.mjs` 不再重复报标题错误**：`adaptationProblems` 已报「must start with」时不再追加一条 `wrong heading`。

### Added

- **`test/dsh-contract.test.mjs`**：按 `@deepseek-ai/dsh-skill` 0.2.2-rc.5 的 `validateCandidate`/`validateDefinition` 规则回归 45 个候选与 45 份正文（kebab-case 名称、非空描述、布尔 invocation、字符串 source/provider、有限 rank、provider 与注册名一致、`locator` 存在、可选 `path`/`whenToUse`/`resourceBase`、定义名与候选一致、`content` 为字符串），并覆盖 `list()` 返回新数组、`get()` 对未知候选与已过滤候选返回 `undefined`。
- **`test/dsh-integration.test.mjs`**：自动探测本机安装的 DeepSeek Harness，用 `ELECTRON_RUN_AS_NODE` 在真实的 `@deepseek-ai/dsh-skill` 注册表里跑 provider（45 个候选、加载 `gdal`、未知技能返回 `undefined`、取消传播、重名 provider 被拒）；没有安装或设置 `DSH_SKIP_INTEGRATION=1` 时跳过。
- **`plugin.test.mjs` 新增「文件消失」用例**：用临时夹具验证发现之后删除 `SKILL.md` 返回 `undefined`。
- **`npm run check` 与 CI 纳入 `check:adaptations`**：此前 `check` 只有 validate/citations/test，适配层的独立校验脚本不在发布门禁里。

### Changed

- **README 兼容性声明改为可核查的表述**：删掉「契约在 0.2.0-rc.2 与 0.2.1-rc.2 之间字节一致」这类无证据断言，明确「已实测 `0.2.2-rc.5`」；同时修正 `metadata` 对模型不可见（目录只渲染名称与描述）、`ops_bash`/`run_code` 的真实来源、`spillPath` 已删除、包体积按实测写、示例路径去个人化。
- **`common.md` 不再让模型去看 `metadata.keywords`/`groups`**：DSH 的模型侧目录只给名称与描述，那条指引不可执行；改为「按名称与描述判断，加载后按正文切换」。
- **新增 Plugins 详情文档**：`docs/DETAIL.md` 由 `locale/{en,zh}.json` 的 `meta.detail` 指向，插件详情页不再退回渲染 48 KB 的 README；`files` 相应加上 `docs/`。
## [0.5.0] - 2026-11-17

### Added

- **中文触发词与技能分组**（`lib/taxonomy.js`）：45 个技能各带 3–6 条请求原话（`keywordScores` 用它们打分）与至少一个分组（`desktop`/`server`/`data`/`geometry`/`web`/`dotnet`/`java`/`pipeline`/`meta`）。两套数据随 candidate 的 `metadata.keywords` 与 `metadata.groups` 交给宿主；上游描述是英文，这一层消掉了中文提问先翻译一步才命中的不确定性。
- **可裁剪的技能目录**：`apply(ctx, config)` 支持 `groups`（并集）、`skills`（白名单，优先于 groups）、`exclude`（最后应用）。未知组名、未知技能名与「筛完为空」都直接抛错，避免拼错过滤词后静默返回一半目录。
- **适配层子条目契约**：每个 `<skill>.md` 至少 4 个固定要点要拆成两格缩进的子条目、全文至少 8 条（`MIN_NESTED_LABELS` / `MIN_NESTED_BULLETS`）。45 个适配文件按语义边界重排，最长单条从 675 字符降到 300 上下。
- **`scripts/check-citations.mjs`**（`npm run check:citations`，进 CI）：校验适配层 `加载 `x`` 与 `skill({ name: "x" })` 指向的技能仍然存在，以及引用的三段式版本号能在该技能正文或参考资料里找到；两段式版本号降级为警告（迁移注记会合法地提到旧版本）。
- **分类法校验**（`checkTaxonomy`）：技能目录、分组、触发词三者必须一一对应，未知键、空分组、少于 3 条触发词都会让 `npm run validate` 失败。
- **路由回归测试**（`test/routing.test.mjs` + `test/fixtures/routing-cases.json`）：每个技能两条中文请求，用关键词命中（×3）与描述拉丁词命中（×1）打分，要求 90% 以上命中第一名、全部命中前三名。
- **`common.md` 兜底约束**：`commonProblems` 现在要求点名可选插件工具的行同时给出「没有该插件时怎么办」的退路。

### Changed

- **`common.md` 去重压缩**：删掉与宿主工具说明重复的「命令执行分工」与「输出截断/spillPath」两段，把剩下的平台差异并进「长任务与后台作业」「Windows 改写」；新增「随包运行时没有 GIS 绑定」与「索引型入口先定位阶段」两条，总长 3223 字符（仍在 2600–9000 窗口内）。
- **README**：新增「配置（裁剪目录）」一节与四个新特性条目；包体积数字按实测更新为解包 1.24 MB / tarball 457 kB / 140 个文件。
- **测试夹具**：`scripts.test.mjs` 在复制仓库后会同步裁剪 `lib/taxonomy.js` 与 `GROUP_IDS`，使单技能夹具不会因为分类法覆盖全量目录而失败。

## [0.4.0] - 2026-11-11

### Added

- **Five new GIS skills synced from upstream**: `geos` (GEOS 3.15.0 C/C++ geometry
  engine), `maplibre-gl-js` (MapLibre GL JS 6.17.0, token-free vector web maps),
  `maplibre-native` (Android/iOS/desktop/Node native rendering), `opendronemap`
  (ODM 3.6.2 / WebODM 4.0.0 photogrammetry pipeline) and `stac-cog-titiler`
  (STAC 1.1.0 + COG + TiTiler 2.4.0 imagery pipeline). The pack now ships 45
  skills / 71 asset files.
- **Capability-tiered tool whitelist in the adaptation contract.** `lib/adaptations.js`
  now splits the harness vocabulary into `CORE_TOOLS` (shipped with every supported
  DeepSeek Harness build) and `OPTIONAL_TOOLS` (Agent Teams, desktop control,
  scheduled tasks, derived subagents and MCP resource reads, all delivered by optional
  plugins). The minimum citation counts are computed on core tools only, so a
  guidance file that only names plugin capabilities no longer passes; optional tools
  stay citable, but only together with the fallback for sessions that do not expose
  them. `citedCoreTools()` is exported next to `citedTools()`.
- **Concreteness gate for the two bullets that decay first.** The "先探测版本" and
  "验证产物" bullets must each carry a backticked command or tool
  (`CONCRETE_LABELS`), so "check the result" prose can no longer stand in for a probe
  command or a verification step.
- **Shared-guidance caching in the provider.** `adaptations/common.md` is read once per
  process and reused across skill loads; only a successful read is memoized, a failure
  is retried on the next load, and a caller's abort signal cannot cancel the shared
  read for other callers.
- Tests for the core/optional split, the optional-only rejection and the
  prose-only probe/verification rejection.

### Changed

- **Re-synced the vendored GIS skills from opengis-skills `e47ff34` to `55b87f4`.**
  Upstream added the five skills above and refreshed 20+ bodies: GDAL's unified
  `gdal vector/raster` CLI argument order and `--overwrite`, `gdal dataset check`
  exit code, GeoPandas 1.2.0 (`make_grid`, `read_file_info`, GeoParquet 2.0,
  pyogrio options), Shapely 2.2.0 (`minimum_width`, `get_segments`,
  `transform_coordseq`, `split`, `coverage_clean`, bundled GEOS 3.14.1), PDAL 2.10
  (`filters.m3c2`, `filters.radiusassign`, `p<percentile>` bands, GDAL 3.8 build
  floor), DuckDB's built-in GEOMETRY type plus `INSTALL AND LOAD spatial`,
  `ST_CRS`/`ST_SetCRS`, GRASS 8.5 (`grass.tools`, JSON output, GDAL 3.7+/PROJ 9.0+
  requirements), MapServer's `shp2img` → `map2img` rename, Mapsui 5.x
  `WmsProvider.CreateAsync`, GeoNode's in-container version probe, WhiteboxTools'
  tool-discovery helpers and Spatialite's CLI option order. The snapshot keeps byte
  parity: 71 asset files, SHA-256 manifest updated.
- **The shared adaptation was rewritten around what this harness actually does**, not
  around generic shell advice: foreground timeouts promoted to background jobs,
  truncated output and `spillPath`, `run_code` for batching tool calls, the bundled
  Python runtime (numpy/pandas/Pillow but no GDAL/Shapely/GeoPandas bindings), optional
  plugins vs the single-session fallback, GUI verification boundaries, and a
  "do not fabricate" rule. The file now carries 19 points and cites 19 core tools.
- Per-skill adaptations were refreshed against the new bodies (version baselines,
  renamed commands, removed workarounds) and the sibling-skill pointers gained the
  newly vendored skills (MapLibre for the web-map family, STAC/COG for
  `opengis-all`).
- README, locale metadata and the package description describe 45 skills, the
  core/optional split, the concreteness gate and the new pinned upstream commit.

### Fixed

- `adaptations/qgis-server.md` named no execution tool, so it could not be told apart
  from tool-agnostic upstream prose; the execution bullet now covers the container,
  `curl.exe` and background-job path.
- `adaptations/mapserver.md` still claimed `gml_include_items` was a MapServer 8.x
  default; upstream corrected this to "since 4.6", and the guidance follows.
- `adaptations/mapsui.md` warned about a leftover synchronous `new WmsProvider(...)`
  in the body; the refreshed body uses `WmsProvider.CreateAsync` everywhere, so the
  warning is gone.
- `adaptations/geonode.md` probed the version via `curl /version.txt`, which upstream
  replaced with an in-container `docker compose exec django python -c ...` probe.

## [0.3.0] - 2026-11-09

### Added

- **Upstream routing metadata on the provider candidate.** The frontmatter reader now
  parses the Agent Skills six-field schema, including the nested
  `metadata{category,tags}` block, and the provider exposes `metadata` on every
  candidate (`SkillCandidate.metadata`); definitions stay clean because
  `SkillSummary` does not allow that field. Tag lists are parsed into arrays, and the
  top-level field order is kept so validation can prove nothing illegal was added.
- **Harness-specificity gate for the adaptation layer.** Every `adaptations/<skill>.md`
  must now cite at least two DeepSeek Harness tools from a fixed whitelist (and must
  stay between 900 and 4000 characters), while `common.md` must cite at least six and
  carry at least twelve points. `citedTools()` is exported and shared by the plugin,
  the checker and the tests, so "read the file" prose no longer passes for tool mapping.
- **Asset content-contract validation.** `npm run validate` now rejects illegal
  frontmatter fields, a missing MIT license, a non-`gis` category, malformed or
  oversized tag lists, descriptions over 500 characters / not starting with
  `Use when` / carrying angle brackets or CJK / duplicated across skills, SKILL.md
  files over 500 lines, and `reference/` files the body never links. Stale freshness
  markers, thin FAQ tables, reference files without a table of contents, code fences
  without a language and emoji are reported as warnings so an upstream editorial commit
  cannot block a release.
- Tests for the six-field parser (nested metadata, tag list, field order, illegal
  nested forms) and for the new validator rejections.

### Changed

- **Re-synced the vendored GIS skills from opengis-skills `6562616` to `e47ff34`.**
  Upstream migrated every skill to the Agent Skills specification (six legal
  frontmatter fields, `metadata.tags` replacing the top-level `tags` array), added
  table-of-contents blocks to references, and refreshed 30+ upstream versions —
  PostGIS 3.7.0, CesiumJS 1.147.0, deck.gl 9.4.1, GeoLibre 3.7.0, GeoServer Cloud
  3.0.2.1, Mapbox GL JS 3.34.2 and others. The snapshot keeps byte parity: 66 asset
  files, SHA-256 manifest updated.
- **All 40 `adaptations/<skill>.md` files were rewritten against the new bodies.**
  Each one names the version baseline the body now claims, the exact commands to probe
  it, a verification criterion that is not "exit code 0", and the skill's real
  irreversible operations; long-running work (services, full imports, builds) is routed
  to background jobs with `job_output`/`job_kill`, rendered output is checked with
  `read_image`, deliverables go through `present`, and destructive choices go through
  `ask_user_question`. `common.md` gained skill loading via the `skill` tool, sibling
  skill loading instead of reading `../<skill>/SKILL.md`, reference section targeting
  through `## Contents`, `todo_write`/`subagent` orchestration, `present` delivery,
  failure triage and an explicit "do not fabricate" rule.
- README, locale metadata and the package description describe the execution layer, the
  metadata pass-through and the new validation split (errors vs warnings).

### Fixed

- The freshness check compared against a string instead of a regular expression, so it
  warned on every asset; it is now a real `/截至 \d{4}-\d{2}/u` match.
- The sync fixture and the adaptation fixtures were brought up to the new length, tool
  and frontmatter contract so the test suite still exercises the rules it documents.

## [0.2.0] - 2026-10-27

### Added

- A dedicated DeepSeek Harness adaptation layer under `adaptations/`, appended by the
  provider when a skill is loaded: `common.md` carries the conventions every skill
  needs (tool mapping, Windows rewrites, version probes, artifact verification,
  background jobs, sandbox and secret handling) and `<skill>.md` carries the
  skill-specific guidance (which reference file to read, where commands run, what to
  probe, what to verify, what needs consent). Vendored bodies stay byte-identical to
  upstream, so the SHA-256 manifest and `sync:check` keep working.
- Eight newly synced GIS skills: `brutile`, `duckdb-spatial`, `geolibre`,
  `geonode`, `kepler-gl`, `projnet4geoapi`, `spatialite`, and `whitebox-tools`
  (32 → 40 skills).
- `npm run check:adaptations` validates the adaptation layer alone and accepts skill
  names, so one file can be checked while the rest are still being written; `npm run
  validate` now also checks adaptation coverage, structure, length, and relative
  links resolved against the skill directory.
- `test/adaptations.test.mjs` and expanded provider tests cover the composed content
  order, coverage of every skill, and structural rejections.

### Changed

- Synced the vendored GIS skills to opengis-skills commit `6562616`, which decoupled
  the upstream repository from any single agent runtime and therefore removed the
  `## DeepSeek Harness 使用建议` sections from the bodies. The guidance now lives in
  `adaptations/` instead of inside the vendored snapshot, so future syncs no longer
  have to rewrite upstream content.
- Skill bodies and descriptions refreshed by upstream (versions, new skills, release
  notes); all 40 skills keep their upstream frontmatter.
- `package.json` ships `adaptations/`, bumps to 0.2.0, and expands the keyword list.

### Fixed

- The frontmatter reader now accepts upstream descriptions that carry unescaped inner
  double quotes (invalid YAML, written by upstream long descriptions), taking the text
  between the outermost quotes and keeping unknown escapes literal; block scalars and
  unterminated values still fail with a readable error. This removes the parity
  failure that blocked syncing commit `6562616`.

## [0.1.3] - 2026-10-20

### Added

- Every GIS skill now ends with a `## DeepSeek Harness 使用建议` section covering skill
  loading and reference reads, shell-tool mapping (`pwsh` and `run_code`), version
  probes, artifact verification, and permission/secret handling. Generic "AI 使用建议"
  sections were replaced rather than duplicated, so most skills got shorter.
- Descriptions rewritten for skill discovery: concrete commands, package coordinates,
  formats, and error symptoms, still starting with "Use when" and within the upstream
  500-character limit.

### Changed

- Synced the vendored GIS skills to opengis-skills commit `4b64b89`; version claims
  re-verified against upstream releases on 2026-10-20.
- GeoServer (plus `geoserver-rest-api` and the `opengis-all` image tag) 3.0.1 → 3.0.2:
  SourceForge binary URL, Docker tag, Java 17/21 prerequisite, and the 2026-10-19
  security-release note.
- GeoServer Cloud 3.0.1.1 → 3.0.2 and Helm chart `geoservercloud` 3.0.1 → 3.0.2.
- GeoTools 35.1 → 35.2 (JDK 17); NetTopologySuite notes now pin IO.GeoJSON 4.0.0,
  IO.Esri.Shapefile 1.2.0, and ProjNet 2.1.0.

### Fixed

- QGIS Server guidance probes the installed QGIS version instead of assuming a
  `qgis_mapserver --version` binary; Cesium no longer asserts a 1.150 removal date;
  Mapsui notes that 5.2.0-beta.1 is a prerelease.
- Escaped inner quotes in rewritten frontmatter descriptions so the strict DSH
  frontmatter parser accepts every skill.

## [0.1.2] - 2026-10-19

### Added

- Tests for the frontmatter parser, the catalog builder, Markdown link resolution,
  and the sync/validate scripts, plus expanded provider coverage in `test/plugin.test.mjs`.
- A SHA-256 integrity manifest in `upstream.json` (`schemaVersion: 1`,
  `hashAlgorithm: "sha256"`, `files` keyed by the POSIX path relative to `assets/`),
  so validation no longer needs an upstream checkout.
- Generated README sections: the skill count and skill table are rendered from the
  vendored assets and verified by `npm run validate`.
- `.editorconfig` and this changelog.

### Changed

- Compatibility: `engines.dsh` widened to `>=0.2.0-rc.2 <0.3.0-0`. The registry API
  and candidate/definition contract of `@deepseek-ai/dsh-skill` are byte-identical
  between 0.2.0-rc.2 and 0.2.1-rc.2, and 0.2.0-rc.2 already supports
  `dsh.bundle.patch`, locale and icon metadata, so the old `>=0.2.1-rc.2` gate
  needlessly blocked users on the npm-latest DSH 0.2.0-rc.2.
- Runtime hardening: canonical provider registration via
  `ctx.skills.registerProvider(() => provider)` (the returned disposer is owned by
  the calling fiber, so no extra `ctx.effect` wrapper), a strict BOM-tolerant
  frontmatter parser, a clear error when the asset root is missing, and
  forward-slash `resourceBase` paths on Windows.
- Tooling hardening: two-way `sync:check` (drift plus upstream additions/removals),
  SHA-256 manifest verification, generated README count/table verification,
  validation of every relative Markdown link in the repository docs and assets,
  and CRLF detection.
- CI: the test matrix now covers Ubuntu (Node 22/24) and Windows (Node 24), and a
  new `sync` job verifies the vendored snapshot against the pinned upstream commit.
- `npm run check` (`validate && test`) added; `prepublishOnly` now runs it.
- Docs refreshed: README rewritten without hardcoded skill counts, with an English
  summary, a compatibility note, install/uninstall/update notes, upstream integrity
  docs and a troubleshooting section; package description and locale metadata
  updated.

### Fixed

- `SKILL.md` files with a UTF-8 BOM are parsed correctly; frontmatter parsing is
  strict and reports unterminated quotes or block scalars instead of silently
  ignoring them.
- A missing `assets/` directory now fails with a clear error that names the expected
  asset root instead of an opaque `ENOENT`.
- `resourceBase` paths are emitted with forward slashes on Windows, so relative
  references resolve consistently across platforms.
- Stale hardcoded skill counts removed from the README, locale metadata and the npm
  description; count and table are generated from the vendored assets.
- CRLF line endings in vendored assets are detected and reported by validation.
- Sync refuses a `--from` directory that is not itself a git checkout root, so an
  enclosing repository's HEAD can no longer be recorded as forged upstream
  provenance; the manifest commit is now mandatory and validated.
- Sync rejects `gis/` directories without `SKILL.md` and stray files at the
  `assets/` root instead of silently dropping or blessing them.
- Stray files at the `assets/` root are pruned by sync and rejected by
  validation, so `assets/` publishes only skill directories.
- CI actions are pinned to release commit SHAs, and the external upstream
  checkout disables persisted credentials.
- Validation checks the bundle row structurally, the locale file grammar, and the
  engine range shape instead of accepting any non-empty string.

## [0.1.1] - 2026-10-19

### Fixed

- Vendored skill assets are written with LF bytes regardless of the source
  checkout's line endings, so the snapshot matches the upstream git blob on every
  platform.
- Corrected the release documentation shipped with 0.1.0.

## [0.1.0] - 2026-10-19

### Added

- Initial public release: a DeepSeek Harness bundle and plugin that vendors the
  `gis/` skills of opengis-skills and registers one skill provider (`opengis`) on
  `ctx.skills`.
- Bundled assets under `assets/<skill>/` (`SKILL.md` plus `reference/*.md`), bundle
  wiring (`cordis.patch.yml`), locale metadata, icon, and npm packaging.
- Source-repository tooling: `npm run sync` / `npm run sync:check`, `npm run
  validate`, `npm test`, and GitHub Actions CI.

## [0.0.0-stage] - 2026-10-19

### Added

- First staging release: bundle/plugin skeleton, vendored skill assets, locale and
  icon metadata, and the initial sync/validate/test scripts for installation
  checks.
