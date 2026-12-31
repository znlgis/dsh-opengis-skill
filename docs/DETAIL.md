# OpenGIS 技能包（@dsh-gis/dsh-opengis-skill）

把 [opengis-skills](https://github.com/znlgis/opengis-skills) 的 `gis/` 技能打包成 DeepSeek Harness 的 bundle：**45 个 GIS 技能**，从 GDAL、QGIS、GeoServer、PostGIS 到 CesiumJS、OpenLayers、deck.gl、OpenDroneMap 与 STAC/COG。

## 它做什么

- **按需加载**：注册 `ctx.skills` provider；会话技能目录只列出名称与描述，正文与 `reference/*.md` 在调用 `skill` 时读取。
- **自主选型 + 先确认后执行（`opengis_decide`）**：宿主提供 `tools` 服务时注册一个工具 `opengis_decide`（`host: "independent"`），按任务能力、用户显式指定的库/用法与本机工具发现结果给出主选方案、备选方案、绝对可执行路径、子进程 env 与用法要点。未指定库（G1）或只指定库（G2）时通过确认卡片请用户确认；用户已指定库和用法（G3）时直通并记录；指定库不可用（G4）时不静默换库，给出“填写已有安装路径 / 安装后重试 / 改用其他库 / 取消”。`inspect: true` 返回只读的发现与配置快照，不弹确认、不记录任务。
- **本机工具发现（只读）**：按“用户显式配置 > 已确认偏好 > PATH/额外搜索路径 > 常见安装目录 > Python 绑定 > 工作区 Node 依赖 > 随包技能”的固定优先级探测 GDAL、QGIS、GRASS、PDAL、WhiteboxTools、PROJ、Docker 镜像与 Python/Node 绑定；子进程固定参数 `--version`、默认 3 秒超时、结果带来源与已检查位置、默认 5 分钟 TTL 缓存；不联网、不安装、不递归扫描。本机实测 GDAL/PDAL 位于 `C:\OSGeo4W\bin`，说明配置/偏好/常见目录是 PATH 的必要补充。
- **只写插件自有偏好**：用户选择“记住”时原子写入 `$DSH_HOME/plugin-data/opengis-skill/preferences.json`；损坏文件忽略并备份 `.bak`；不可写退化内存；拒绝保存疑似凭据的 env；不写 profile、不改 PATH/系统环境。
- **会话失效**：装配时监听 `agent/inbox/claimed`，新用户任务或显式换库/换用法会让当前会话的已确认方案立即失效；短确认语与纯追问沿用。
- **预执行守卫**：`tools/pre-execute` 只对可直接识别的 GIS 命令/脚本调用检查是否匹配当前会话的已确认方案；**永不拦截 `run_code`、终端与 shell**；只读探测（`--version`/`--help`/查询类命令）与无关调用放行；识别不确定时放行；不替代宿主原有审批与沙箱规则。
- **可选装配与完整降级**：`inject` 仍只有 `skills`；只有宿主暴露 `tools` 时才注册工具与监听器；仅 `skills` 的旧宿主退回 v0.6.2 行为；子代理或无 `userQuestions` 时返回 `needs-confirmation` 草案而不是崩溃。
- **只加这层 harness 需要的东西**：上游正文逐字节保留，`adaptations/` 里的 DSH 执行约定（工具映射、Windows 改写、后台作业、产物验证、风险与权限、可选插件退路）在加载时追加。
- **可裁剪**：插件配置 `scenario`（`web` / `server` / `data` / `all`）/ `groups` / `skills` / `exclude` 把目录裁到当前任务需要的范围；新增 `tools` / `discovery` / `prefer` / `remember` 四个可选字段配置工具路径与发现行为。
- **可诊断**：`npm run diagnose`（或 `node -e` 一行调用 `diagnose()`）报告缺失技能、降级技能、悬空引用、快照哈希不符、目录 token 估算，以及 v0.7.0 的工具发现结果、来源统计、配置快照、偏好文件只读快照（位置/是否存在/读取错误/已记住数量）与配方覆盖检查；`healthy` 为假时退出码为 1；缺一个适配文件只会让该技能降级，不会让整个技能加载失败。
- **原生设置面板（v0.8.0）**：bundle 导出 `./client`（`dsh.client.platform = "web"`），在 DSH Web 的 Plugins 详情页注册 `plugins.bundle.config` 槽位。面板只包含本项目需要的配置：技能目录（场景预设/分组/显式技能/排除）、发现策略与偏好（自动发现、额外搜索路径、探测超时、缓存 TTL、偏好库顺序、记住开关）、按库指定路径（root / binaries / env）、本机工具状态（已发现/缺失、来源、根目录、可执行文件与版本、已检查位置）以及已记住的偏好（移除/清空）。Host 侧 `lib/panel.js` 通过 `webServer` 注册同源前缀路由 `/opengis-skill`（`auth: "required"`）：`GET /state`、`POST /refresh`、`POST /config`（经 `configEditor.edit()` 写回 profile，白名单字段 + 归一化校验 + 拒绝凭据类 env）、`POST /preferences`（插件自有偏好存储的移除/清空）。面板与 `opengis_decide`/守卫共享同一运行时，重新探测与偏好操作立即生效；无 `webServer`/`configEditor` 时页面只读并说明原因，无头宿主与旧版 DSH 行为不变。
- **可启停**：单包同时是 bundle 与插件（`dsh.bundle.patch`），在 **Plugins** 里启用或停用即可。

## 适合谁

需要在本机真正跑 GIS 工作流、又想让会话带着领域约定的使用者：数据转换与重投影、服务发布、空间数据库、几何运算、三维与 Web 地图、无人机重建、影像编目。

## 不做什么

它不会替你自动安装 GDAL/QGIS/GeoServer/Docker 镜像，也不绕过沙箱与审批；缺工具时会在确认卡片与诊断里告诉你缺什么、已检查哪些位置、怎么装，安装由你完成。设置面板只在用户点击“保存配置”后经宿主的 `configEditor` 写入该插件自己的配置字段，不改系统环境、不写凭据；覆盖数据、连接生产库等破坏性操作仍走宿主原有确认规则。
