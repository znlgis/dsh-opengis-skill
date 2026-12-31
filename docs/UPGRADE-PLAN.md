# OpenGIS 插件升级方案（0.7.0，历史归档）

> **文档状态**：**历史设计稿（已归档）**。0.7.0 的设计与实施记录，已被 0.8.0（设置面板）与 0.9.0（运行时/套装优先配置、QGIS 正式版/LTS、偏好 v2）的实现取代；当前行为以 [README.md](../README.md)、[docs/DETAIL.md](./DETAIL.md) 与代码为准。文中「不做独立设置页面/新 UI」「偏好 schemaVersion: 1」「基于按库配置的发现」等描述均为当时方案，不再构成现行约定。本文档仅保留在源码仓库，不随 npm 发布包分发。
>
> **归档日期**：2027-01-01（随 1.0.0 发布标注）。
> **原始状态**：设计稿，供确认后实施；本轮只更新本文档，未修改任何实现代码。
> **整理日期**：2026-12-31（已根据反馈移除不属于本插件需求的第三方工具路由内容，回归 OpenGIS 插件升级本身）
> **适用仓库**：`@dsh-gis/dsh-opengis-skill`（当前基线 0.6.2）
> **参考运行时**：本机已安装的 DeepSeek Harness 0.4.0-rc.2

---

## 1. 执行摘要

本方案把 OpenGIS 插件从“按需加载 45 个 GIS 技能正文”的纯技能包，升级为 **GIS 任务的执行入口**：插件根据用户需求、任务特征、用户显式指定的库/用法以及本机发现并配置好的工具，自主决定“用什么、怎么用”，在执行前请用户确认；确认后按方案加载技能并执行，同时保留无相关服务时的完整降级路径。

方案包含三个新增层次：

1. **自主选型与确认**：新增 `opengis_decide` 工具，按用户输入区分“未指定库”“指定库未指定用法”“指定库和用法”“指定库不可用”四种情形，分别给出主选/备选方案并请用户确认，或直通执行。
2. **本机工具发现与配置**：只读发现本机 GIS 工具（显式配置、已确认偏好、PATH、常见安装目录、Python 绑定、工作区 Node 依赖），按固定优先级优先调用用户配置好的工具；缺失时通过确认卡片让用户填写已有安装路径、安装后重试、改用其他库或取消。插件不自动安装软件、不改 PATH/系统环境、不写 profile 配置。
3. **预执行守卫与诊断**：通过 `tools/pre-execute` 守卫区分只读/无关调用与 GIS 实操，未确认的 GIS 实操先提示完成选型与确认；已知确权方案则放行。提供 `inspect` 只读查询与 `diagnose()` 诊断。

本轮同时纳入对前版方案的审查修订：修正偏好文件落点、收窄守卫避免误伤 `run_code`/终端、补齐只读查询入口、收敛确认范围、明确缓存失效与 token 成本控制。详见第 10 章。

**需要用户确认的事项**见第 17 章；建议按第 15 章分阶段实施，版本 `0.7.0`。

---

## 2. 背景与现状

当前插件（0.6.2）的行为：

- 在 `ctx.skills` 注册 provider（`opengis`，rank 600），把上游 `assets/` 中 45 个 GIS 技能正文按需加载，并在加载时追加 `adaptations/common.md` 与 `adaptations/<skill>.md`；
- 技能目录只展示名称与描述，不加载正文；
- 插件支持 `scenario` / `groups` / `skills` / `exclude` 四个目录裁剪字段；
- 不注册工具、不读取会话状态、不探测本机环境、不参与“用哪个库、怎么用”的决策，也没有让用户确认选型或配置工具的入口。

因此当前存在以下缺口：

| 缺口 | 表现 |
|---|---|
| 无自主选型 | 选哪个技能完全依赖模型自由裁量；不会检查本机是否有 GDAL/QGIS/Docker/Python 可用 |
| 无确认环节 | 插件不会在动手前把“用哪个库、怎么用、为什么”交给用户确认 |
| 无显式指定入口 | 用户指定“用 GDAL”或“用 `ogr2ogr -t_srs`”，没有结构化解析与“锁定该库/该用法”的行为 |
| 无本机工具发现与配置 | 本机 GDAL/PDAL 可能位于 `C:\OSGeo4W\bin` 而不在 PATH（本机实测即如此），插件无从得知；用户也无法把自己配置的 QGIS/GDAL 路径告诉插件 |

---

## 3. 目标、范围与非目标

### 3.1 目标

1. **自主选型**：对 GIS 任务，插件根据任务能力、用户显式指定、本机工具发现结果与用户配置，选出主选方案与备选方案，给出具体用法与理由。
2. **先确认后执行**：未指定库、指定库但未指定用法时，先让用户确认方案；用户指定库与用法时直通，仅确认阻塞项/风险项。
3. **尊重显式指定**：指定库则锁定该库、不静默换库；指定用法则保留该用法、不擅自改写。
4. **发现并优先使用已配置工具**：发现本机 GIS 工具与配置，优先级固定为“用户显式配置 > 用户确认过的偏好 > PATH > 常见安装目录 > Python/Node 绑定”。
5. **可诊断、可降级、可测试**：无 `tools`/`userQuestions` 服务、无偏好存储权限、旧版 DSH 下均有明确退化行为。

### 3.2 非目标（不做）

- 不修改上游 `assets/` 与 `upstream.json` 契约，不手改技能正文；
- 不修改 DSH 本体，不 import DSH 内部包，保持零运行时依赖；
- 不做独立设置页面/新 UI；确认复用 `ask_user_question` / `ctx.userQuestions` 卡片；查看发现结果由 `opengis_decide` 的 `inspect` 模式与 `diagnose()` 提供；
- 不自动安装 GDAL/QGIS/GRASS/Docker 等软件，不自动改 PATH/系统环境变量/其他插件配置，不写 profile YAML；安装动作仅在用户明确授权后由用户或后续流程执行；
- 不添加第二个常驻工具（工具面成本考虑；见 10.3 与 10.6）；
- 不代模型执行安装、下载或外部服务调用，只做选型、发现、确认、守卫与记录。

---

## 4. 核心原则与规则矩阵

### 4.1 优先级

发生冲突时自高到低：

1. **用户显式指定**（提示词中明确写出的库、工具名、命令、用法）；
2. **安全与权限约束**（不自动安装、不越权写入、不泄露凭据、破坏性操作需确认）；
3. **本机工具发现与配置优先级**（配置 > 偏好 > PATH > 常见目录 > 绑定）；
4. **默认自主选型/推荐排序**。

### 4.2 GIS 选型与确认规则（G1–G4）

| 编号 | 用户输入情形 | 插件行为 |
|---|---|---|
| G1 | **未指定库** | 解析任务能力，结合发现结果与配置选出主选 + 备选；给出用法要点、环境证据与理由；**请用户确认**后执行 |
| G2 | **指定了库，未指定用法** | 候选池锁定该库及其等价别名，不自主换库；结合任务能力、本机发现/配置与版本决定用法（CLI/API、具体命令/参数/算法）；**请用户确认** |
| G3 | **指定了库，也指定了用法** | 直接按用户指定执行，不弹常规选型确认；仅当存在破坏性副作用、缺依赖或版本不兼容时确认阻塞/风险项 |
| G4 | **指定的库不可用/缺失** | 不静默换库；列出缺失项与已检查位置；给出“填写已有安装路径 / 安装后重试 / 改用其他库 / 取消”选项，由用户决定 |

### 4.3 工具发现与配置规则（D1–D5）

| 编号 | 规则 |
|---|---|
| D1 | **发现只读**：不联网、不递归全盘扫描、不执行安装；子进程探测有固定参数与超时（默认 3 秒）；结果带来源标记与 TTL 缓存（默认 5 分钟） |
| D2 | **三层配置**：静态配置（插件 Config）> 持久化确认偏好（仅用户明确选择“记住”时写入）> 会话内已确认方案 |
| D3 | **缺失流程**：填写已有安装路径 / 安装后重试 / 改用其他库 / 取消；四个选项通过确认卡片给出 |
| D4 | **不越权**：不自动安装软件、不改 PATH、不写全局环境变量、不改用户 profile/其他插件配置；工具所需的 `GDAL_DATA` 等 env 只注入该次调用的子进程 |
| D5 | **配置优先的呈现**：已确认方案返回绝对可执行文件路径、所需 env 与用法要点，模型据此调用；守卫校验调用与已确认方案一致 |

---

## 5. 总体架构

```text
                          用户消息（任务 / 指定库 / 指定用法）
                                          │
                                          ▼
          ┌──────────────────── lib/index.js  apply(ctx, config) ─────────────────────┐
          │ 原有：ctx.skills.registerProvider(...)（始终保留，不依赖新服务）            │
          │ 新增（按服务可用性可选装配）：                                              │
          │   ctx.inject(['tools'], ...)   → opengis_decide 工具 + guidance             │
          │   ctx.inject(['tools'], ...)   → tools/pre-execute 守卫                     │
          │   ctx.inject(['tools','userQuestions','agents'], ...) → 确认能力             │
          └───────┬──────────────────┬──────────────────┬─────────────────────────────┘
                  │                  │                  │
                  ▼                  ▼                  ▼
            lib/tool.js        lib/policy.js       lib/confirm.js
            opengis_decide     预执行守卫           确认卡片（userQuestions.ask）
                  │                  │                  │
                  ▼                  ▼                  ▼
            lib/advisor.js     lib/intent.js       lib/prefs.js（已确认偏好）
            解析/锁定/打分      会话任务与确认状态    仅用户“记住”时写入
                  │                  ▲                  ▲
                  └──────────────────┘                  │
                  ▼                                     │
            lib/probe.js（本机 GIS 发现）                  │
            lib/recipes.js / lib/config.js ───────────────┘
```

| 模块 | 职责 |
|---|---|
| `lib/index.js` | 保留原 provider 注册；仅在 `tools`、`userQuestions` 可用时可选注册工具与守卫；`inject` 仍为 `["skills"]` |
| `lib/config.js` | 校验 `tools`、`discovery`、`prefer`、`remember` 与原有四字段；未知键/错误类型报错 |
| `lib/recipes.js` | 45 技能静态配方：能力标签、库标识与别名、可执行文件、Python/Node 模块、Docker 镜像、用法模板、版本提示、硬指定识别词 |
| `lib/probe.js` | 本机只读发现：配置、偏好、PATH、常见目录、Python 绑定、Node 依赖；超时、缓存、来源标记 |
| `lib/prefs.js` | 确认偏好 JSON 读写（原子写、不含凭据、不可写退化内存） |
| `lib/advisor.js` | 任务能力解析、硬指定锁定、候选筛选与打分、主选/备选/缺失/阻塞项生成 |
| `lib/intent.js` | 会话内当前任务已确认方案表、显式指定记录、任务指纹与失效规则 |
| `lib/confirm.js` | `userQuestions.ask` 请求构造与答案解析、“是否记住”第二问、子代理降级 |
| `lib/tool.js` | `opengis_decide` 定义（含 `inspect` 只读模式）、输出 schema、紧凑文本渲染、引导文本 |
| `lib/policy.js` | `tools/pre-execute` 守卫：GIS 实操识别、只读/无关放行、已确认方案匹配 |
| `lib/diagnose.js` | 增加工具发现、配置与诊断字段（不改变既有 `healthy` 语义） |

---

## 6. 本机工具发现与配置层

### 6.1 发现范围

`recipes.js` 为 45 个技能登记工具配方，统一工具/库标识（如 `gdal`、`qgis`、`grass`、`pdal`、`whitebox`、`docker`、`postgis`、`python-geopandas`、`python-shapely`、`node-maplibre` 等）。发现器只探测本机 GIS 工具与运行时：

| 类型 | 示例 | 探测方式 |
|---|---|---|
| CLI 可执行文件 | `gdalinfo`/`ogr2ogr`/`gdalwarp`、`qgis_process`、`grass`、`pdal`、`whitebox_tools`、`docker` | 配置路径 → 偏好 → PATH → 常见目录；执行 `--version` 取版本 |
| 安装根目录 | OSGeo4W、QGIS、GRASS、conda env | 已知目录检查 + 配置 `root` 推导 bin 路径 |
| Python 绑定 | `osgeo`、`shapely`、`geopandas`、`rasterio`、`pyproj`、`duckdb` | 候选解释器（系统 Python / OSGeo4W Python / QGIS 自带 Python）短时 import 检测 |
| Node 依赖 | `maplibre-gl`、`ol`、`leaflet`、`cesium`、`@deck.gl/core` | 仅工作区有 `package.json` 时读依赖表；不联网、不执行安装 |
| 服务/镜像 | Docker 镜像、PostGIS 服务 | 只探测本地 CLI/服务信号；不连接生产库 |

常见目录仅检查固定候选（Windows：`C:\OSGeo4W\bin`、`C:\Program Files\QGIS*`；macOS：`/Applications/QGIS*.app`、Homebrew 前缀；Linux：`/usr/bin`、`/usr/local/bin`、`/opt/...`）。**本机实测**：GDAL（`gdalinfo`/`ogr2ogr`/`gdalwarp`）与 `pdal` 位于 `C:\OSGeo4W\bin`，`qgis_process`、`grass`、`whitebox_tools`、`docker` 不在 PATH，说明“未在 PATH 找到”不等于“未安装”，配置/常见目录/偏好是必要补齐。未找到仅表述为“本次探测范围内未找到”，并附已检查位置。

统一结果结构：

```json
{
  "id": "gdal",
  "found": true,
  "source": "config | preference | path | known-dir | python-import | node-dep | missing",
  "root": "C:\\OSGeo4W",
  "binaries": { "gdalinfo": { "path": "C:\\OSGeo4W\\bin\\gdalinfo.exe", "version": "3.13.x" } },
  "env": { "GDAL_DATA": "C:\\OSGeo4W\\share\\gdal" },
  "checked": ["config", "preference", "PATH", "C:\\OSGeo4W\\bin"],
  "error": null,
  "checkedAt": "2026-12-31T..."
}
```

### 6.2 三层配置模型

| 层 | 载体 | 内容 | 写入者 |
|---|---|---|---|
| 静态配置 | 插件 `Config`（`cordis.patch.yml` 的 `opengis-skill` 行） | 工具显式路径/根目录/env、自动发现开关、额外搜索路径、偏好顺序、是否允许记住 | 用户手写或在配置页编辑 |
| 确认偏好（持久化） | 插件自有 JSON | 用户确认过的工具路径/根目录/env/版本选择 | 插件，仅用户勾选“记住”时原子写入 |
| 会话确认（临时） | 内存表（`intent.js`），按会话与任务保存 | 本次任务的已确认方案（库、路径、用法、技能）与显式指定 | `opengis_decide` 确认后写入；新任务或换库/换用法时失效 |

优先级：**静态配置 > 确认偏好 > PATH > 常见安装目录 > Python/Node 绑定**。

**存储位置**：偏好文件不放在 `$DSH_PROFILE_DIR`（profile 目录由宿主/pnpm 管理，非插件数据目录）；遵循 DSH home 约定：

- `$DSH_HOME/plugin-data/opengis-skill/preferences.json`（`DSH_HOME` 优先，缺省 `~/.dsh`；本机已有 `$DSH_HOME/plugin-data/<plugin>` 惯例）；
- 文件格式 `{ "schemaVersion": 1, "tools": { "<id>": { "root": "...", "binaries": {...}, "env": {...} } }, "updatedAt": "...", "source": "confirmed" }`；
- 原子写（同目录临时文件 + rename）、损坏文件自动忽略并备份为 `.bak`、不可写时退化为仅内存并提示；
- 只存路径、版本、env、确认时间与来源；**不存密码/token/密钥**；拒绝保存疑似凭据的环境变量名/值。

配置示例（原有四字段保持不变）：

```yaml
- id: opengis-skill
  name: '@dsh-gis/dsh-opengis-skill'
  config:
    scenario: web
    tools:
      gdal:
        root: 'C:\OSGeo4W'
        binaries:
          gdalinfo: 'C:\OSGeo4W\bin\gdalinfo.exe'
          ogr2ogr: 'C:\OSGeo4W\bin\ogr2ogr.exe'
          gdalwarp: 'C:\OSGeo4W\bin\gdalwarp.exe'
        env:
          GDAL_DATA: 'C:\OSGeo4W\share\gdal'
      qgis:
        root: 'C:\Program Files\QGIS 3.44.15'
    discovery:
      auto: true
      extraPaths: ['C:\OSGeo4W\bin']
      probeTimeoutMs: 3000
      cacheTtlMs: 300000
    prefer: ['gdal', 'qgis']
    remember:
      enabled: true
```

- 未知工具标识、错误字段类型 → 启动报错（沿用现有校验风格）；
- 配置了但路径不存在 → 不导致插件加载失败，标为不可用并在决策/诊断里说明；
- 配置的 `env` 只用于该工具调用时的子进程环境，不写入全局；
- 不在插件内主动写 `ctx.configEditor` / profile YAML；静态配置由用户通过 Plugins/配置或文档修改。

### 6.3 缺失处理

工具未发现或用户指定库不可用时：方案列出缺失项与已检查位置，确认卡片提供四个选项：

1. **填写已有安装路径**（用户提供路径/根目录，插件校验存在后使用，可选择“记住”）；
2. **安装后重试**（给出官方安装入口/OSGeo4W/conda 建议；安装由用户完成；重试时强制刷新发现缓存）；
3. **改用其他库**（仅用户主动选择时换库）；
4. **取消**。

### 6.4 为什么这是“优先调用配置好的工具”

DSH 的 `tools/pre-execute` 只能允许/拒绝/询问/取消，不能改写工具参数（参数已记录并展示）。因此配置优先的方式是：`opengis_decide` 的已确认方案中给出**绝对可执行文件路径、所需 env 的注入写法、用法要点**（例如 Windows 上 `$env:GDAL_DATA = 'C:\OSGeo4W\share\gdal'; & 'C:\OSGeo4W\bin\gdalwarp.exe' ...`，或使用 `--config` 参数）；模型按方案执行；守卫校验调用是否匹配当前任务的已确认方案。

### 6.5 关于 `storageDomain` 的取舍

DSH 0.4.0-rc.2 桌面默认挂载 `storageDomain`，但使用它需要宿主 `defineDomain` 与 zod schema，会引入对 DSH 内部包的依赖，违背本包“零运行时依赖、不 import DSH 内部包”的约束。因此本版使用插件自有 JSON（6.2）；未来宿主提供无依赖公开存储 API 时可迁移。若偏好文件不可写，退化为会话内有效。

---

## 7. 决策引擎与工具

### 7.1 `opengis_decide` 工具

- 名称：`opengis_decide`；`host: "independent"`；与现有生态无冲突。
- 参数：

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `task` | string | 否（`inspect: true` 时省略） | 用户要完成的 GIS 任务 |
| `library` | string | 否 | 用户明确指定的库/工具标识 |
| `usage` | string | 否 | 用户明确指定的用法、命令、API |
| `inspect` | boolean | 否（默认 false） | 为 true 时只返回工具发现与配置快照，不发起确认、不记录任务 |

- 输出（JSON schema 约束，模型侧渲染为紧凑文本）：

```json
{
  "status": "confirmed | direct | needs-input | needs-confirmation | cancelled | inspected",
  "request": { "task": "...", "library": null, "usage": null },
  "selected": {
    "library": "gdal", "skill": "gdal", "mode": "cli",
    "binaries": { "ogr2ogr": "C:\\OSGeo4W\\bin\\ogr2ogr.exe" },
    "env": {},
    "usage": "ogr2ogr -f GPKG out.gpkg in.shp",
    "why": ["任务能力：vector-convert", "配置指定 OSGeo4W 的 GDAL", "本机已安装且版本匹配"]
  },
  "alternatives": [ { "library": "qgis", "skill": "qgis-process", "tradeoff": "本机未找到 qgis_process；需先配置或安装" } ],
  "environment": { "gdal": { "found": true, "source": "config", "version": "3.13.x" } },
  "missing": [],
  "blockers": [],
  "confirmedAt": null,
  "remembered": false,
  "next": "加载 skill \"gdal\" 并使用上述路径/用法执行；产物按 common.md 验证"
}
```

- `inspect: true` 只返回发现/配置快照，`status: "inspected"`，不弹确认、不写会话方案。
- 工具 guidance：仅当工具注册时出现一段简短说明（何时调用、不要绕过确认）。
- 不新增第二个常驻工具（见 10.3）。

### 7.2 决策流程（advisor）

1. **任务能力解析**：从任务文本抽取能力标签（格式转换、重投影、镶嵌、裁剪、空间连接、缓冲区、地图渲染、服务发布、三维可视化、数据获取等）；受控词表 + 现有 `taxonomy.js` 关键词兜底，不引入外部模型依赖。
2. **硬指定锁定**：
   - 指定库 → 候选池仅保留该库及其等价别名，主选不出现其他库；若指定库不可用，进入 6.3 缺失流程；
   - 指定用法 → 用法不再由引擎决定，只做兼容性/可用性校验，原样写入方案；
   - 歧义（一句话同时提到多个库）→ 明确祈使/指定句式优先，卡片给出解析结果供纠正，置信度低时直接询问。
3. **环境匹配**：按“配置 > 偏好 > PATH > 常见目录 > 绑定”确定实际路径、版本与来源。
4. **打分**：硬约束过滤 → 本机可用性 → 任务契合度 → 版本/用法兼容性 → 使用成本 → 生态与维护性。
5. **生成方案**：主选、1–2 个备选及取舍、环境证据、缺失/阻塞项、请求解析结果、是否需要确认。

### 7.3 确认范围

- 需要确认：G1/G2 的 GIS 选型；G3 的阻塞/风险项；缺失流程（填路径/安装后重试/换库/取消）；是否“记住”偏好；破坏性操作沿用原有安全约定。
- 不需要确认：只读发现（`inspect`）；只读/无副作用的普通调用。
- 卡片内容（`detail`，Markdown，受控长度）：任务摘要、主选库与理由、本机环境证据（路径/版本/来源）、具体用法、备选方案与代价、将加载的技能名、缺失项与已检查位置。`options`：主选（推荐）、各备选、缺失/取消选项；第二个问题询问是否“记住”该工具路径/偏好（仅用户选择“记住”才持久化）。
- 结果解析：`confirmed | alternative | cancelled` + 最终库/用法/技能/路径/env/是否记住。

### 7.4 子代理与无确认能力

- `ctx.userQuestions.ask` 在 subagent/团队成员中会以 `DELEGATED_CALLER` 被拒；`opengis_decide` 不崩溃，返回 `status: "needs-confirmation"` 与完整草案，并提示由父代理带回用户确认；子代理中的 GIS 实操守卫同样拒绝未确认调用。
- 有 `tools` 但无 `userQuestions`：`opengis_decide` 对需要确认的场景返回明确错误/草案，不静默跳过确认；`inspect` 仍可工作。

---

## 8. 会话状态与守卫

### 8.1 会话内已确认方案（intent）

- 按会话（`agent.session`/`agent.id`）记录当前任务的已确认方案：技能、库、可执行文件路径、用法、任务指纹、确认时间、状态（`confirmed` / `direct`）、解析出的显式指定。
- 有效期：**当前用户任务**；新用户消息开启新任务或显式变更库/用法时旧方案失效；短确认语（“继续/好的”）可沿用上一已确认方案；纯追问不改变方案。
- 确认过程本身作为工具调用/结果进入会话日志，可回放；不新增未知会话事件类型；内存表在重启后丢失，重启后首次 GIS 实操重新引导 `opengis_decide`，可接受。

### 8.2 守卫规则（`tools/pre-execute`）

- 仅当 `tools` 服务存在时装配；无法处理或识别不确定的调用一律 `next()` 放行。
- **只读/无关放行**：`--version`、`--help`、查询类命令、与 GIS 无关的调用。
- **GIS 实操**（命令包含配方中的 GIS 可执行文件名/绝对路径，或脚本调用 GIS 模块/包，或明确写入/转换地理数据）：
  - 当前任务存在匹配的已确认/直通方案 → 放行；
  - 无匹配方案 → `deny`，reason 提示“GIS 任务需先调用 `opengis_decide` 完成选型与确认，并按返回的已确认方案（路径、用法）执行。”
- **不拦截 `run_code`、终端与 shell**：`run_code` 是 PTC 预设的程序执行入口，也是本机 GIS 任务的正常执行方式；守卫不能解析程序内部行为，也不应因其可能包含 GIS 调用而阻断；守卫只检查可直接识别的 GIS 命令/脚本调用。
- 不替代、不改写 DSH 原有审批与沙箱规则；确认通过后的覆盖文件、装依赖等仍按原有安全约定处理。
- 守卫不能改写工具参数，故“配置优先”的执行仍依赖 `opengis_decide` 返回的绝对路径与用法，守卫只做匹配校验。

---

## 9. 典型场景走查

| 场景 | 流程 |
|---|---|
| **G1 未指定库** | 用户：“把这个 Shapefile 转成 GeoPackage” → `opengis_decide({task})` → 发现配置中 GDAL 在 `C:\OSGeo4W\bin`、PATH 无 QGIS → 推荐主选 GDAL（已配置、已安装），备选 QGIS（缺失）/GeoPandas（探测中）→ 确认卡片 → 用户选主选（不记住）→ `status: confirmed`，记录任务方案 → 模型加载 `skill("gdal")` 用返回绝对路径与用法执行 → 守卫放行 → `ogrinfo -so` 验证产物 |
| **G2 指定库、未指定用法** | 用户：“用 GDAL 把这个转 GeoPackage” → 锁定库 `gdal` + 能力 `vector-convert` → 候选池不出现其他库作为主选 → 按配置/偏好/PATH/版本决定 `ogr2ogr -f GPKG ...` 或统一 CLI → 卡片确认用法与路径 → 用户确认后执行。本机无 GDAL 时进入缺失流程，不换库 |
| **G3 指定库和用法** | 用户：“用 `gdalwarp -t_srs EPSG:3857` 把 in.tif 重投影” → 解析库 `gdal` + 用法 `gdalwarp -t_srs EPSG:3857` → 校验版本/路径 → 无阻塞项不弹确认，`status: direct` 并记录 → 守卫放行 → 执行。有覆盖已有文件等风险时只确认风险项 |
| **D1 记住后优先** | 用户曾在确认卡片选择“记住”OSGeo4W 的 GDAL 路径 → 后续新任务发现阶段直接命中 `source: "preference"`，优先于 PATH/其他版本；静态配置仍覆盖偏好 |
| **缺失与安装后重试** | 卡片展示缺失项与已检查位置 → 用户选“安装后重试” → 用户安装 QGIS → 回到 `opengis_decide` 强制刷新发现 → 找到 `qgis_process` → 确认并继续（是否记住由第二问决定） |
| **只读查看** | 用户：“看看本机有哪些 GIS 工具” → 模型调用 `opengis_decide({inspect:true})` → 返回发现/配置快照，不弹确认、不写任务方案 → 按结果回答用户 |

---

## 10. 审查与优化修订

以下为对前几轮方案的审查记录（问题 → 影响 → 修订）。

### 10.1 偏好文件落点不符合 DSH 约定

- **问题**：前版写 `$DSH_PROFILE_DIR/opengis-skill/preferences.json`，而 profile 目录不是插件数据目录；本机 DSH 已有 `$DSH_HOME/plugin-data/<plugin>`（如 `iot-thinking`）。
- **修订**：改为 `$DSH_HOME/plugin-data/opengis-skill/preferences.json`（`DSH_HOME` 优先，缺省 `~/.dsh`）；不写 profile 目录；原子写、损坏备份、不可写退化。

### 10.2 守卫误伤 `run_code` / PTC 与终端

- **问题**：本会话默认 preset 为 `ptc`，`run_code` 是程序执行入口；若守卫按关键字拦截 `run_code` 会破坏正常 PTC 执行与本机 GIS 任务。
- **修订**：守卫永不拦截 `run_code`/终端/shell；只对可直接识别的 GIS 命令/脚本调用做未确认拦截；识别不确定时放行（8.2）。

### 10.3 只读发现查询入口缺失

- **问题**：前版只有“决策即确认”，用户/模型只想查看本机发现了哪些 GIS 工具、配置是否生效时，没有不触发确认的入口。
- **修订**：`opengis_decide` 增加 `inspect: true` 只读模式（`status: "inspected"`），返回发现、配置快照，不弹确认、不写任务方案；`diagnose()` 同样提供只读视图。暂不新增第二个常驻工具（工具 schema 每轮入上下文，需控制 prompt 增量）；若后续确需独立 UI 再评估。

### 10.4 确认范围过宽与“打扰用户”

- **问题**：前版所有选型都要确认，但只读查询无需确认；反之缺失/风险/安装类操作必须确认。
- **修订**：7.3 明确确认范围：G1/G2 与缺失/风险/记住需确认；`inspect` 与只读查询不确认；确认卡片 `detail` 受控长度、选项不超过 4–5 个、推荐项在前，避免超长卡片。

### 10.5 状态与缓存失效、会话边界不清

- **问题**：前版未明确发现结果缓存 TTL、用户改口后旧方案失效、用户安装工具后如何重查。
- **修订**：发现结果默认 TTL 5 分钟；用户新任务或显式变更库/用法时旧已确认方案失效；用户选择“安装后重试”时强制刷新发现缓存；偏好文件变更后重新读取。

### 10.6 系统提示与工具面 token 成本未评估

- **问题**：新增工具 schema、guidance 与系统提示段均会增加每轮输入 token；前版未明确成本控制。
- **修订**：只注册一个工具（`opengis_decide`）；提示文案去重（同一事实不在工具描述、提示、技能正文重复），guidance 仅随工具注册并在工具可见时渲染；技能目录不变（45 技能仍仅名称+描述）；实现阶段测量首轮 prompt 增量并写入验收。“工具 guidance / 系统提示”在无 `tools` 服务时不注入；不默认加入长篇系统提示段。

### 10.7 只读发现与“不越权”边界

- 实现阶段不改 `assets/`、`upstream.json`；文档本身不修改现有 README/CHANGELOG（实现时同步更新）；偏好与配置写入必须用户确认或用户自己操作，不自动改 profile/系统。
- 偏好不含凭据；发现不读取凭据库、不调用需要凭据的外部服务。

### 10.8 文档与需求聚焦

- 前版草稿曾混入与本插件需求无关的第三方工具路由内容，经确认该内容属于审查工作可使用的辅助手段，而非本插件功能需求，已全部移除；本方案聚焦 OpenGIS 插件的选型、发现/配置、确认与守卫。

---

## 11. 文件改动清单（实施阶段）

| 文件 | 变更 |
|---|---|
| `lib/index.js` | provider 注册保持不变；通过 `ctx.inject(['tools'], ...)` 等可选装配工具、守卫与 guidance；无 `tools`/`userQuestions` 时行为与现版一致 |
| `lib/config.js`（新） | 解析/校验 `tools`、`discovery`、`prefer`、`remember` 与原有四字段 |
| `lib/recipes.js`（新） | 45 技能能力标签、库标识/别名、可执行文件、Python/Node 模块、镜像、用法模板、版本提示、硬指定识别词 |
| `lib/probe.js`（新） | 只读发现：配置、偏好、PATH、常见目录、Python 绑定、Node 依赖；超时、缓存、来源标记 |
| `lib/prefs.js`（新） | 确认偏好 JSON 读写（`$DSH_HOME/plugin-data/opengis-skill/preferences.json`、原子写、无凭据、不可写退化内存） |
| `lib/advisor.js`（新） | 能力解析、硬指定锁定、筛选、打分、主选/备选/缺失/阻塞项 |
| `lib/intent.js`（新） | 会话任务已确认方案表、显式指定记录、任务指纹与失效规则 |
| `lib/confirm.js`（新） | `userQuestions.ask` 请求构造与答案解析、“是否记住”第二问、子代理降级 |
| `lib/tool.js`（新） | `opengis_decide` 定义（含 `inspect`）、输出 schema、文本渲染、guidance |
| `lib/policy.js`（新） | `tools/pre-execute` 守卫、GIS 实操识别、只读放行、已确认方案匹配 |
| `lib/diagnose.js` | 增加工具发现/配置诊断字段（不改变既有 `healthy` 计算；保留原有字段与 CLI 行为） |
| `lib/*.d.ts`（新增/更新） | 新模块类型与配置类型；`OpenGisSkillConfig` 增加新字段 |
| `adaptations/common.md` | 增加：`opengis_decide` 可用时先调用并按确认方案（路径、用法）执行；无该工具时退回原目录 + `skill` 加载流程 |
| `package.json` | 版本 `0.7.0`；`engines.dsh` 保持 `>=0.2.0-rc.2 <0.5.0-0`；`dsh.compatibility` 补 0.4.0-rc.2 实测证据（契约/集成/区间守卫） |
| `README.md`、`docs/DETAIL.md`、`locale/{zh,en}.json` | 补充“自主选型 + 发现/配置 + 确认”说明与配置示例；修正“纯知识型技能包，不提供工具”的旧描述 |
| `CHANGELOG.md` | `0.7.0` 条目 |
| `scripts/validate-checks.mjs`（按需） | 校验配方覆盖全部技能、别名不冲突、文档声明与新配置示例有效 |
| `docs/compatibility.md` | 由 `npm run compat:report` 重新生成 |

本方案文档自身位于 `docs/UPGRADE-PLAN.md`。

---

## 12. 兼容与降级矩阵

| 环境 | 行为 |
|---|---|
| DSH 0.4.0-rc.2（完整服务） | GIS 选型/确认 + 本机工具发现/配置 + 守卫 + 诊断全部生效 |
| 有 `tools` 无 `userQuestions` | `opengis_decide` 对需确认场景返回明确错误/草案，不静默跳过确认；`inspect` 可用 |
| 子代理/团队成员 | 不能直接问用户 → 返回 `needs-confirmation` 草案；GIS 实操守卫拒绝未确认调用 |
| 仅 `skills`（旧宿主/精简组合） | 行为退回 v0.6.2：45 技能、适配层、裁剪配置与诊断照常；不注册工具与提示段 |
| 偏好文件不可写 | 退化为会话内有效（内存），不阻塞主流程 |
| 与 `@dsh-gis/dsh-gis`、`dsh-prompt-gis` 等共存 | 工具名 `opengis_` 前缀、提示段独立 section 名；不覆盖其他插件贡献 |
| 其他插件或 DSH 小版本变化 | 仅使用已在 0.4.0-rc.2 核对的公开服务/事件；可选服务缺失即退回原 provider 行为 |

不使用 0.4 之后才有的新 API；`tools/pre-execute`、`ctx.inject`、`ctx.userQuestions.ask`、`ctx.systemPrompt.section`、`ctx.tools.register` 均已在当前安装的 0.4.0-rc.2 源码中核对。

---

## 13. 安全、隐私与权限

- 发现全程只读、无网络；子进程探测使用固定参数与超时，不把用户输入拼接为 shell 命令。
- 配置与偏好只记录路径、版本、env、时间、来源；拒绝/不存储密码、token、密钥；确认卡片不回显敏感环境值。
- 只写插件自有偏好文件；不写 profile YAML、不改 PATH/全局环境、不装软件、不改其他插件配置。
- 覆盖数据、安装依赖、连接生产库、执行破坏性 SQL 仍走原有 `ask_user_question`/审批与安全约定；选型确认不等于授权破坏性操作。
- 用户取消或跳过 → 不执行、不记忆；持久化偏好只来源于用户明确选择“记住”。
- 不伪造：未安装、未运行、未验证的结果如实说明；错误与缺失原因写入结构化结果与诊断。

---

## 14. 测试计划与验收标准

### 14.1 新增/更新测试

| 测试文件 | 覆盖 |
|---|---|
| `test/config.test.mjs` | 新配置字段校验；未知工具/错误类型报错；路径缺失不致命；原有四字段不变 |
| `test/recipes.test.mjs` | 45 个技能均有配方；库别名不冲突；每个配方可被识别词命中；能力标签覆盖 |
| `test/probe.test.mjs` | 固定夹具目录与伪造 PATH：来源标记、优先级、超时、缓存命中/失效、“未找到不等于不存在” |
| `test/advisor.test.mjs` | G1–G4 决策矩阵；硬指定锁库不换库；指定用法原样保留；歧义处理；缺失项与备选生成 |
| `test/tool.test.mjs` | 最小 stub 驱动 `opengis_decide`：确认/备选/取消/缺失/记住；`inspect: true` 不弹确认；`needs-confirmation`（子代理）；无 `userQuestions` 报错路径；输出符合 schema；工具名与参数无冲突 |
| `test/confirm.test.mjs` | 卡片 detail/options 生成；第二问“是否记住”；答案解析；选项数量与长度限制 |
| `test/intent.test.mjs` | 任务指纹、新任务/换库失效、短确认沿用、显式指定记录、重启后退化 |
| `test/policy.test.mjs` | 无关/只读放行；未确认 GIS 实操拒绝；已确认匹配放行；`run_code`/终端永不拦；识别不确定时放行 |
| `test/prefs.test.mjs` | 原子写、损坏文件恢复/忽略、不可写退化内存、不存敏感值、`$DSH_HOME/plugin-data` 落点 |
| `test/plugin.test.mjs`（更新） | 仅 `skills` 宿主仍通过；有 `tools`/`userQuestions` 时注册工具与监听器；卸载清理；prompt 增量测量 |
| `test/dsh-contract.test.mjs` / `test/dsh-integration.test.mjs`（扩展） | 在真实 DSH 0.4.0-rc.2 中验证工具 schema 被 `ctx.tools.register` 接受、`tools/pre-execute` 监听注册、`opengis_decide` 调用与只读 `inspect` 链路 |

### 14.2 整体验收

1. G1、G2 产生“方案 + 环境证据 + 确认”，用户选主选/备选后返回对应方案并切换技能；取消不执行。
2. G3 指定库与用法时不弹常规确认，直接返回用法与技能；仅阻塞项触发确认。
3. G4 指定库不可用绝不静默换库，给出缺失位置与四个选项。
4. 配置 GDAL 路径后，方案返回绝对路径与版本且来源 `config`；未配置时按 PATH/常见目录发现；用户“记住”的路径在后续会话优先于 PATH；静态配置覆盖偏好。
5. 只读/无关调用不被守卫拦；GIS 实操未确认被拦并收到可操作提示；确认后放行；`run_code` 不被拦。
6. `inspect: true` 返回发现/配置快照且不弹确认；`diagnose()` 报告工具发现与配置摘要且不破坏既有字段。
7. 无 `tools`/`userQuestions` 宿主下既有 359 项测试、契约测试、真实注册表集成测试全部通过；新功能测试全绿。
8. `npm run check`（validate + check:adaptations + check:citations + test + check:rules + check:coverage）全绿，覆盖率门禁不降；`npm pack --dry-run` 产物完整。

---

## 15. 实施顺序与版本

1. **基础层**：`recipes.js` + `config.js` + `probe.js` + `prefs.js` 及单测（纯函数/夹具，可离线验证）。
2. **决策与工具**：`advisor.js` + `intent.js` + `confirm.js` + `tool.js`，在 `index.js` 按可选服务装配；打通 G1–G4、缺失/记住流程与 `inspect`。
3. **守卫与诊断**：`policy.js`、`diagnose.js` 扩展、`common.md` 与工具 guidance。
4. **文档与兼容**：README/DETAIL/locale/CHANGELOG、真实 DSH 0.4.0-rc.2 契约与集成测试、`compat:report`、全量 `npm run check`。

版本：`0.7.0`（新增功能，向后兼容）；`engines.dsh` 不变。实施后由用户在 Plugins 中重载/升级并新开会话验证。

---

## 16. 参考与审查依据（只读核对，不涉及凭据）

- DSH 0.4.0-rc.2 源码：`dsh-tools`（`tools/pre-execute`、`tools.register`、`tools.guard`）、`dsh-user-questions`（`userQuestions.ask`、子代理 `DELEGATED_CALLER`）、`dsh-system-prompt`（`section`/`context`）、`dsh-skill`（provider 契约）、`dsh-home-paths`（`DSH_HOME` 与 `plugin-data` 约定）。
- 只读运行态：本机 GDAL/PDAL 位于 `C:\OSGeo4W\bin`，`qgis_process`/`grass`/`whitebox_tools`/`docker` 未在 PATH 找到。
- 仓库现有文档：`README.md`、`docs/DETAIL.md`、`adaptations/common.md`、`test/routing.test.mjs`、`lib/taxonomy.js`。

---

## 17. 待确认问题与风险登记

| # | 事项 | 默认建议 | 需用户确认 |
|---|---|---|---|
| 1 | 偏好文件落点 | `$DSH_HOME/plugin-data/opengis-skill/preferences.json` | 若你希望放在别处可指出 |
| 2 | 发现结果查询入口 | 通过 `opengis_decide({inspect:true})` 与 `diagnose()`，不新增第二个工具 | 是否接受；是否需要独立命令/面板（后续可加） |
| 3 | 版本号与发布方式 | `0.7.0`；实现阶段只改仓库并跑测试，不自动改当前 profile 已装插件/不重启 DSH；用户在 Plugins 重载后新开会话验证 | 确认版本与是否允许后续更新 profile 安装 |
| 4 | 本方案的默认优先级 | 用户显式 > 安全 > 配置/偏好 > 默认选型 | 确认无异议 |

---

**（文档结束）**
