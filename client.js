/**
 * OpenGIS skill bundle — browser half (DSH Web client module).
 *
 * Registered as the bundle's "./client" export and loaded lazily by the DSH
 * Web client module system. It renders the project's own settings page in the
 * Plugins detail view ("plugins.bundle.config" slot, keyed by the package
 * name) and talks to the Host half in lib/panel.js through the same-origin
 * prefix route /opengis-skill/*.
 *
 * Five tabs, matching the runtime-first configuration model:
 *   runtimes  运行时与工具 (default) — one path per language runtime or bundle,
 *             with a collapsible "advanced: per-library override" section
 *   catalog   技能目录 — scenario / groups / skills / exclude plus advanced
 *             discovery policy (auto, extraPaths, probeTimeoutMs, cacheTtlMs,
 *             prefer, remember)
 *   status    本机工具状态 — grouped by skill category
 *   services  服务与镜像 — Docker and service images (status only, never pulled)
 *   prefs     已记住的偏好 — runtime-level and per-library remembered entries
 *
 * Scope is deliberately small: only this bundle's configuration is exposed. No
 * generic form builder, no badge, no polling: the page reloads on demand and
 * after a save (the host reloads the plugin row after an ordinary config field
 * changes).
 *
 * Zero build step: plain modern browser JavaScript (no transpilation, no
 * bundler) using React.createElement from the page's shared module table,
 * following the DSH decoration template.
 */

window.__ModuleLoader__.load({
  id: "@dsh-gis/dsh-opengis-skill",
  factory(require) {
    "use strict";

    var React = require("react");
    var h = React.createElement;
    var PACKAGE_NAME = "@dsh-gis/dsh-opengis-skill";
    var BASE = "/opengis-skill";
    var STYLE_ID = "opengis-skill-panel";
    var REQUEST_TIMEOUT_MS = 30000;
    var DEFAULT_TAB = "runtimes";

    // ── Localization ─────────────────────────────────────────────────────────────────────
    var STRINGS = {
      zh: {
        title: "OpenGIS 技能包设置",
        subtitle: "同语言/同套装只配一次：配置运行时、查看分类工具状态与镜像、管理已记住的偏好。保存后宿主会重新加载插件行。",
        loading: "正在读取设置…",
        loadFailed: "读取设置失败",
        retry: "重试",
        refresh: "重新探测工具",
        refreshing: "正在探测本机工具…",
        refreshDone: "已完成本机工具探测。",
        refreshFailed: "重新探测失败",
        save: "保存配置",
        saving: "正在保存…",
        saved: "配置已保存，插件正在重新加载；稍后将自动刷新状态。",
        saveFailed: "保存配置失败",
        noEditor: "当前宿主不支持从面板保存配置（缺少 configEditor 或插件入口）；你仍可在 cordis.patch.yml 中手动编辑。",
        stale: "插件重新加载后，本页状态可能短暂过期，请点“重新探测工具”或刷新页面。",
        noChanges: "没有需要保存的更改。",
        invalidConfig: "配置校验未通过，请先修正字段旁的错误：",
        autoRefreshFailed: "保存后的自动刷新失败",
        requestTimeout: "请求超时：结果未知，可能已保存，请刷新状态后再确认。",
        tabs: {
          runtimes: "运行时与工具",
          catalog: "技能目录",
          status: "本机工具状态",
          services: "服务与镜像",
          prefs: "已记住的偏好"
        },
        runtimesTitle: "运行时与工具",
        runtimesDesc: "同语言/同套装只需配置一次：一个 Python、Java、.NET、Docker、OSGeo4W 或 QGIS 路径即可覆盖同类全部技能；留空表示自动探测。优先级：高级按库覆盖 > 此处运行时 > 已记住偏好 > PATH/常见目录/Python/Node 绑定。",
        runtimePathLabel: "安装路径（根目录或可执行文件）",
        runtimeWorkdirLabel: "工作区目录（含 package.json 或 node_modules）",
        runtimeDetected: "检测到",
        runtimeNotDetected: "未检测到",
        runtimeCovers: "覆盖技能",
        runtimeConfigured: "已显式配置",
        runtimeClear: "清除此项",
        runtimeEnv: "环境变量（每行 名称=值，仅注入该运行时探测）",
        runtimeNodeHint: "Node 类技能不配可执行文件：依赖装在项目 node_modules，这里只需指定工作区目录（留空用当前工作目录）。",
        runtimeQgisHint: "QGIS 支持正式版（qgis）与 LTS（qgis-ltr）两条线：可只配其一，或两条都配；同一套技能任选可用的一条。",
        runtimeStatusLabel: "状态",
        runtimeActualLabel: "实际路径",
        runtimeVersionLabel: "版本",
        runtimeCheckedLabel: "已检查位置",
        runtimeClearHint: "清空输入框后保存即可移除该运行时的显式配置。",
        runtimeStatusSource: "{status}（{source}）",
        advancedTitle: "高级：按库覆盖（tools）",
        toolsDesc: "可选。root 是安装根目录（自动查找 bin/root 下的可执行文件）；可执行文件路径精确指定某个命令；env 只注入该工具的探测子进程，凭据类变量会被拒绝。通常不需要，优先使用上面的运行时配置。",
        toolsAdd: "添加库",
        toolsNone: "尚未显式配置任何库。",
        root: "根目录",
        binaries: "可执行文件路径（每行 名称=路径）",
        binariesExample: "示例：gdalinfo=/usr/bin/gdalinfo 或 C:\\OSGeo4W\\bin\\gdalinfo.exe",
        env: "环境变量（每行 名称=值）",
        envExample: "示例：GDAL_DATA=/usr/share/gdal 或 C:\\OSGeo4W\\share\\gdal",
        remove: "移除",
        catalogTitle: "技能目录",
        catalogDesc: "默认展示全部 45 个技能；场景预设与分组会取并集；显式技能列表优先于预设/分组；排除列表最后生效。",
        scenario: "场景预设",
        scenarioDefault: "不限制（全部）",
        groups: "分组",
        skills: "显式技能列表（留空表示不启用）",
        exclude: "排除技能",
        listHint: "每行一个，或用逗号分隔。",
        advancedDiscoveryTitle: "高级：发现策略与偏好",
        discoveryDesc: "自动发现按 PATH、常见安装目录、Python/Node 绑定与 Docker 探测；显式路径与已记住的偏好始终优先。",
        auto: "启用自动发现",
        extraPaths: "额外搜索路径（每行一个）",
        probeTimeoutMs: "单次探测超时（毫秒）",
        cacheTtlMs: "发现缓存 TTL（毫秒）",
        prefer: "偏好库顺序（每行一个，同分时优先）",
        remember: "允许确认卡片询问是否记住路径",
        probeTimeoutInvalid: "请输入 1 到 60000 之间的整数（毫秒）。",
        cacheTtlInvalid: "请输入 0 到 86400000 之间的整数（毫秒）。",
        statusTitle: "本机工具状态",
        statusDesc: "最近一次探测结果，按技能类别分组；缺失项会附已检查位置，可在终端运行 npm run diagnose -- --human 查看完整信息。",
        checkedAt: "最近探测",
        libraries: "库",
        autoOn: "自动发现开启",
        autoOff: "自动发现关闭",
        found: "已发现",
        missing: "缺失",
        source: "来源",
        rootLabel: "根目录",
        binLabel: "可执行文件",
        errorLabel: "说明",
        checkLocations: "已检查位置",
        categoryRuntimeRow: "运行时/套装",
        categoryLibraryRow: "技能库",
        categorySkills: "技能数",
        categoryNone: "该类别没有可探测项。",
        servicesTitle: "服务与镜像",
        servicesDesc: "有镜像要求的服务由 Docker 提供；这里只显示镜像状态，不自动拉取。远程已部署的 GeoServer/PostGIS 无需本地镜像，也不由插件保存连接串或密码。",
        servicesSummary: "共 {count} 个服务，其中 {withImages} 个有镜像要求。",
        dockerTitle: "Docker CLI",
        dockerFound: "Docker 可用",
        dockerMissing: "未检测到 Docker",
        imagesTitle: "服务镜像",
        imagePresent: "镜像存在",
        imageMissing: "镜像缺失",
        imageUnknown: "未探测（需 Docker CLI）",
        servicesHint: "镜像缺失时可在终端按技能文档执行 docker pull；本面板不会自动拉取或启动容器。",
        noImages: "该服务没有镜像要求",
        servicesNone: "没有可显示的服务。",
        prefsTitle: "已记住的偏好",
        prefsDesc: "这些是你在确认卡片中选择“记住”的路径/环境，保存在插件自有文件中，不写入 profile。按运行时记住一次即可覆盖同类全部技能。",
        prefsRuntimeGroup: "按运行时记住（runtimes）",
        prefsToolGroup: "按库覆盖（tools，高级）",
        prefsFile: "偏好文件",
        prefsStatus: "文件状态",
        prefsExists: "文件存在",
        prefsMissing: "尚无偏好文件",
        prefsCount: "已记住项",
        prefsNone: "尚未记住任何运行时或库。",
        prefsClear: "清空全部偏好",
        prefsRemove: "移除",
        prefsCleared: "已清空偏好。",
        prefsRemoved: "已移除偏好：",
        prefsFailed: "偏好操作失败",
        prefsBreakdown: "{total}（运行时 {runtimes} / 库覆盖 {tools}）",
        prefsSessionTitle: "本次会话临时偏好（仅内存）",
        prefsSessionDesc: "来自确认卡片但未写入偏好文件的路径/环境；移除或清空后立即失效，重新探测不再使用。",
        prefsSessionChip: "仅本次会话",
        confirmClear: "确定清空所有已记住的偏好？",
        none: "无",
        summaryFound: "已发现工具/运行时",
        summaryFoundRuntimes: "已发现运行时",
        summaryMissing: "本机未发现",
        diagnosticProblems: "诊断问题",
        sourceLabels: {
          config: "显式配置",
          preference: "已记住偏好",
          path: "PATH",
          "known-dir": "常见安装目录",
          "python-import": "Python 模块",
          "node-dep": "工作区 Node 依赖",
          workspace: "当前工作区",
          skill: "随包技能",
          missing: "未找到"
        },
        errorBodyTooLarge: "请求体过大",
        errorBadJson: "请求体不是合法 JSON",
        errorUnknownConfigField: "存在未知的配置字段",
        errorEnvRejected: "环境变量被拒绝（疑似凭据或名称不合法）",
        errorPreferenceNotFound: "没有找到要移除的已记住偏好",
        errorConfigRejected: "配置未通过校验",
        errorConfigUnavailable: "当前宿主不支持从面板保存配置",
        errorPreferencesUnavailable: "偏好存储不可用",
        errorBadRequest: "请求参数不合法",
        errorEmptyPatch: "没有可保存的配置字段",
        errorRuntimeUnavailable: "插件运行时不可用",
        errorNotFound: "未找到面板接口",
        errorMethodNotAllowed: "请求方法不被允许",
        errorUnsupportedMediaType: "请求 Content-Type 必须是 application/json",
        errorCrossOrigin: "已拒绝跨站请求",
        errorCsrfRejected: "缺少或无效的面板请求头",
        errorBadResponse: "服务器返回了无法解析的响应",
        errorRequestFailed: "请求失败",
        errorInternal: "服务器内部错误"
      },
      en: {
        title: "OpenGIS Skills settings",
        subtitle: "Configure each language runtime or bundle once, review categorized tool and image status, and manage remembered preferences. Saving reloads the plugin row.",
        loading: "Reading settings…",
        loadFailed: "Failed to read settings",
        retry: "Retry",
        refresh: "Re-detect tools",
        refreshing: "Detecting local tools…",
        refreshDone: "Local tool detection finished.",
        refreshFailed: "Re-detection failed",
        save: "Save configuration",
        saving: "Saving…",
        saved: "Saved. The plugin is reloading; status refreshes shortly.",
        saveFailed: "Failed to save configuration",
        noEditor: "This host cannot save configuration from the panel (configEditor or plugin entry missing); edit cordis.patch.yml manually instead.",
        stale: "State may be briefly stale after reload; press Re-detect tools or refresh the page.",
        noChanges: "No changes to save.",
        invalidConfig: "Configuration validation failed; fix the fields marked below first:",
        autoRefreshFailed: "Automatic refresh after saving failed",
        requestTimeout: "Request timed out: the result is unknown and may already have been saved. Refresh the status before assuming it failed.",
        tabs: {
          runtimes: "Runtimes & tools",
          catalog: "Skill catalog",
          status: "Local tool status",
          services: "Services & images",
          prefs: "Remembered preferences"
        },
        runtimesTitle: "Runtimes & tools",
        runtimesDesc: "Configure each language runtime or bundle once: one Python, Java, .NET, Docker, OSGeo4W or QGIS path covers every skill of that kind; leave empty for auto-detection. Priority: advanced per-library override > runtime entry here > remembered preferences > PATH / known dirs / Python / Node bindings.",
        runtimePathLabel: "Install path (root directory or executable)",
        runtimeWorkdirLabel: "Workspace directory (with package.json or node_modules)",
        runtimeDetected: "Detected",
        runtimeNotDetected: "Not detected",
        runtimeCovers: "Covers skills",
        runtimeConfigured: "Configured",
        runtimeClear: "Clear",
        runtimeEnv: "Environment variables (one Name=Value per line; probe subprocess only)",
        runtimeNodeHint: "Node skills need no executable: install packages in the project's node_modules and optionally set the workspace directory here (defaults to the current working directory).",
        runtimeQgisHint: "QGIS ships a release line (qgis) and an LTS line (qgis-ltr): configure one or both; every QGIS skill uses whichever line is available.",
        runtimeStatusLabel: "Status",
        runtimeActualLabel: "Detected path",
        runtimeVersionLabel: "Version",
        runtimeCheckedLabel: "Checked locations",
        runtimeClearHint: "Clear the input and save to remove the explicit configuration of that runtime.",
        runtimeStatusSource: "{status} ({source})",
        advancedTitle: "Advanced: per-library override (tools)",
        toolsDesc: "Optional. root is the install root (bin/ and root are scanned); binaries pin exact executable paths; env is injected only into that tool's probe subprocess and credential-like names are rejected. Rarely needed: prefer the runtime entries above.",
        toolsAdd: "Add library",
        toolsNone: "No library override is configured.",
        root: "Root directory",
        binaries: "Executable paths (one Name=Path per line)",
        binariesExample: "Example: gdalinfo=/usr/bin/gdalinfo or C:\\OSGeo4W\\bin\\gdalinfo.exe",
        env: "Environment variables (one Name=Value per line)",
        envExample: "Example: GDAL_DATA=/usr/share/gdal or C:\\OSGeo4W\\share\\gdal",
        remove: "Remove",
        catalogTitle: "Skill catalog",
        catalogDesc: "All 45 skills are shown by default; scenario preset and groups union; explicit skill list wins over them; exclude applies last.",
        scenario: "Scenario preset",
        scenarioDefault: "Unrestricted (all)",
        groups: "Groups",
        skills: "Explicit skill list (empty disables it)",
        exclude: "Excluded skills",
        listHint: "One per line, or comma separated.",
        advancedDiscoveryTitle: "Advanced: discovery policy & preference order",
        discoveryDesc: "Auto discovery probes PATH, known install dirs, Python/Node bindings and Docker; explicit paths and remembered preferences always win.",
        auto: "Enable auto discovery",
        extraPaths: "Extra search paths (one per line)",
        probeTimeoutMs: "Per-probe timeout (ms)",
        cacheTtlMs: "Discovery cache TTL (ms)",
        prefer: "Preferred library order (one per line)",
        remember: "Let the confirmation card offer to remember paths",
        probeTimeoutInvalid: "Enter an integer between 1 and 60000 (milliseconds).",
        cacheTtlInvalid: "Enter an integer between 0 and 86400000 (milliseconds).",
        statusTitle: "Local tool status",
        statusDesc: "Latest probe result grouped by skill category. Missing entries list the checked locations; run npm run diagnose -- --human for full details.",
        checkedAt: "Last probe",
        libraries: "Libraries",
        autoOn: "Auto discovery on",
        autoOff: "Auto discovery off",
        found: "Found",
        missing: "Missing",
        source: "Source",
        rootLabel: "Root",
        binLabel: "Executables",
        errorLabel: "Note",
        checkLocations: "Checked locations",
        categoryRuntimeRow: "Runtime/bundle",
        categoryLibraryRow: "Libraries",
        categorySkills: "Skills",
        categoryNone: "Nothing to probe in this category.",
        servicesTitle: "Services & images",
        servicesDesc: "Services with image requirements are provided by Docker; this page only reports image status and never pulls. Remotely deployed GeoServer/PostGIS need no local image; connection strings and passwords are never stored by the plugin.",
        servicesSummary: "{count} services, {withImages} with image requirements.",
        dockerTitle: "Docker CLI",
        dockerFound: "Docker available",
        dockerMissing: "Docker not detected",
        imagesTitle: "Service images",
        imagePresent: "Image present",
        imageMissing: "Image missing",
        imageUnknown: "Not probed (Docker CLI required)",
        servicesHint: "When an image is missing, run docker pull as described in the skill docs; this panel never pulls images or starts containers.",
        noImages: "No image required for this service",
        servicesNone: "No services to show.",
        prefsTitle: "Remembered preferences",
        prefsDesc: "Paths/environments you chose to remember in a confirmation card. Stored in the plugin's own file, never in the profile. A runtime entry covers every skill of that runtime or bundle.",
        prefsRuntimeGroup: "Remembered runtimes (runtimes)",
        prefsToolGroup: "Per-library overrides (tools, advanced)",
        prefsFile: "Preferences file",
        prefsStatus: "File status",
        prefsExists: "File exists",
        prefsMissing: "No preferences file yet",
        prefsCount: "Remembered entries",
        prefsNone: "No runtime or library is remembered yet.",
        prefsClear: "Clear all preferences",
        prefsRemove: "Remove",
        prefsCleared: "Preferences cleared.",
        prefsRemoved: "Removed preference: ",
        prefsFailed: "Preference operation failed",
        prefsBreakdown: "{total} (runtimes {runtimes} / overrides {tools})",
        prefsSessionTitle: "Session-only preferences (memory only)",
        prefsSessionDesc: "Paths/environments from confirmation cards that were not persisted. Removing or clearing them takes effect immediately and re-detection no longer uses them.",
        prefsSessionChip: "Session only",
        confirmClear: "Clear all remembered preferences?",
        none: "None",
        summaryFound: "Found tools/runtimes",
        summaryFoundRuntimes: "Found runtimes",
        summaryMissing: "Not found on this machine",
        diagnosticProblems: "Diagnostic problems",
        sourceLabels: {
          config: "Explicit config",
          preference: "Remembered",
          path: "PATH",
          "known-dir": "Known install dir",
          "python-import": "Python module",
          "node-dep": "Workspace Node dep",
          workspace: "Current workspace",
          skill: "Bundled skill",
          missing: "Not found"
        },
        errorBodyTooLarge: "The request body is too large",
        errorBadJson: "The request body is not valid JSON",
        errorUnknownConfigField: "The configuration contains an unknown field",
        errorEnvRejected: "One or more environment variables were rejected (credential-like or invalid names)",
        errorPreferenceNotFound: "The remembered preference to remove was not found",
        errorConfigRejected: "The configuration failed validation",
        errorConfigUnavailable: "This host cannot save configuration from the panel",
        errorPreferencesUnavailable: "Preference storage is unavailable",
        errorBadRequest: "Invalid request",
        errorEmptyPatch: "No configuration fields to save",
        errorRuntimeUnavailable: "The plugin runtime is unavailable",
        errorNotFound: "Panel endpoint not found",
        errorMethodNotAllowed: "Method not allowed",
        errorUnsupportedMediaType: "Content-Type must be application/json",
        errorCrossOrigin: "Cross-origin request rejected",
        errorCsrfRejected: "Missing or invalid panel request header",
        errorBadResponse: "The server returned an unreadable response",
        errorRequestFailed: "Request failed",
        errorInternal: "Internal server error"
      }
    };

    var ERROR_KEYS = {
      BODY_TOO_LARGE: "errorBodyTooLarge",
      BAD_JSON: "errorBadJson",
      UNKNOWN_CONFIG_FIELD: "errorUnknownConfigField",
      ENV_REJECTED: "errorEnvRejected",
      PREFERENCE_NOT_FOUND: "errorPreferenceNotFound",
      CONFIG_REJECTED: "errorConfigRejected",
      CONFIG_UNAVAILABLE: "errorConfigUnavailable",
      PREFERENCES_UNAVAILABLE: "errorPreferencesUnavailable",
      BAD_REQUEST: "errorBadRequest",
      EMPTY_PATCH: "errorEmptyPatch",
      RUNTIME_UNAVAILABLE: "errorRuntimeUnavailable",
      NOT_FOUND: "errorNotFound",
      METHOD_NOT_ALLOWED: "errorMethodNotAllowed",
      UNSUPPORTED_MEDIA_TYPE: "errorUnsupportedMediaType",
      CROSS_ORIGIN: "errorCrossOrigin",
      CSRF_REJECTED: "errorCsrfRejected",
      BAD_RESPONSE: "errorBadResponse",
      REQUEST_FAILED: "errorRequestFailed",
      REQUEST_TIMEOUT: "requestTimeout",
      ABORTED: "requestTimeout",
      INTERNAL_ERROR: "errorInternal"
    };

    /** Error codes generated by the browser module itself (their messages are not localized by the server). */
    var CLIENT_ERROR_CODES = { BAD_RESPONSE: true, ABORTED: true, REQUEST_FAILED: true, FETCH_UNAVAILABLE: true };

    function detectLang(ctx) {
      var candidates = [];
      try {
        if (ctx) {
          if (typeof ctx.locale === "string") candidates.push(ctx.locale);
          if (typeof ctx.get === "function") {
            var service = ctx.get("locale");
            if (service) candidates.push(service);
          }
        }
      } catch (_) {}
      for (var i = 0; i < candidates.length; i += 1) {
        var candidate = candidates[i];
        try {
          if (typeof candidate === "string" && candidate.length > 0) return candidate.toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
          if (candidate && typeof candidate.getLocale === "function") {
            var snap = candidate.getLocale();
            if (typeof snap === "string" && snap.length > 0) return snap.toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
            var active = snap && (snap.active || snap.locale || snap.language);
            if (typeof active === "string" && active.length > 0) return active.toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
          }
          if (candidate && typeof candidate.locale === "string") return candidate.locale.toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
        } catch (_) {}
      }
      try {
        var htmlLang = typeof document !== "undefined" && document.documentElement ? String(document.documentElement.lang || "") : "";
        if (htmlLang) return htmlLang.toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
      } catch (_) {}
      try {
        var nav = typeof navigator !== "undefined" ? String(navigator.language || (navigator.languages && navigator.languages[0]) || "") : "";
        if (nav) return nav.toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
      } catch (_) {}
      return "zh";
    }

    function translate(lang, key) {
      var table = STRINGS[lang] || STRINGS.zh;
      var value = table[key];
      if (value === undefined) value = STRINGS.zh[key];
      return value === undefined ? key : value;
    }

    /** Fill {name} placeholders in one localized template. */
    function format(template, values) {
      var out = String(template);
      for (var name in values) {
        if (Object.prototype.hasOwnProperty.call(values, name)) out = out.split("{" + name + "}").join(String(values[name]));
      }
      return out;
    }

    /**
     * Render one error for the active language.
     *
     * Known server error codes map to bilingual client strings (so English mode
     * never shows a Chinese server message); unknown codes fall back to the
     * server message.
     */
    function errorMessage(lang, error) {
      var code = error && typeof error.code === "string" ? error.code : "";
      var serverMessage = error && error.message ? String(error.message) : "";
      var key = ERROR_KEYS[code];
      if (key) {
        if (lang === "zh" && !CLIENT_ERROR_CODES[code] && serverMessage.length > 0) return serverMessage;
        return translate(lang, key);
      }
      if (serverMessage.length > 0) return serverMessage;
      return translate(lang, error ? "errorRequestFailed" : "errorInternal");
    }

    /** Build one coded error. */
    function makeError(message, code, status) {
      var error = new Error(message);
      if (code) error.code = code;
      if (status !== undefined) error.status = status;
      return error;
    }


    // ── HTTP client (same-origin prefix route, cookie-authenticated by the page) ─────────
    function request(path, options) {
      var opts = options || {};
      var method = opts.method || "GET";
      var external = opts.signal;
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var timer = null;
      var onExternalAbort = null;
      function stopTimer() {
        if (timer !== null) { clearTimeout(timer); timer = null; }
      }
      function cleanup() {
        stopTimer();
        if (controller && external && onExternalAbort && typeof external.removeEventListener === "function") {
          try { external.removeEventListener("abort", onExternalAbort); } catch (_) {}
        }
      }
      if (controller) {
        if (external) {
          if (external.aborted) controller.abort();
          else if (typeof external.addEventListener === "function") {
            onExternalAbort = function () { controller.abort(); };
            external.addEventListener("abort", onExternalAbort);
          }
        }
        timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
      }
      var headers = { accept: "application/json", "x-opengis-panel": "1" };
      var init = { method: method, credentials: "same-origin", headers: headers, cache: "no-store" };
      if (opts.body !== undefined) {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(opts.body);
      }
      if (controller) init.signal = controller.signal;
      return Promise.resolve()
        .then(function () {
          if (typeof fetch !== "function") throw makeError("fetch is unavailable", "FETCH_UNAVAILABLE");
          return fetch(BASE + path, init);
        })
        .then(function (response) {
          return response.text().then(function (text) {
            var payload = null;
            var parsed = true;
            if (text) {
              try { payload = JSON.parse(text); } catch (_) { parsed = false; payload = null; }
            }
            if (!response.ok) {
              var failure = payload && payload.error && typeof payload.error === "object" ? payload.error : null;
              var message = failure && failure.message ? failure.message : "HTTP " + response.status;
              var code = failure && failure.code ? failure.code : "HTTP_" + response.status;
              throw makeError(message, code, response.status);
            }
            if (!parsed || payload === null || typeof payload !== "object" || Array.isArray(payload)) {
              throw makeError("Invalid JSON response from server", "BAD_RESPONSE", response.status);
            }
            if (payload.ok === false) {
              var reason = payload.error && typeof payload.error === "object" ? payload.error : null;
              throw makeError(reason && reason.message ? reason.message : "Request failed", reason && reason.code ? reason.code : "REQUEST_FAILED", response.status);
            }
            return payload;
          });
        })
        .then(
          function (payload) { cleanup(); return payload; },
          function (error) {
            cleanup();
            if (error && (error.name === "AbortError" || (controller && controller.signal && controller.signal.aborted))) {
              throw makeError("request timed out or was aborted", "ABORTED");
            }
            throw error;
          }
        );
    }

    // ── Styles ────────────────────────────────────────────────────────────────────────────
    var CSS_TEXT = [
      ".ogis-panel{color:var(--dsw-alias-label-primary,#1f2328);background:var(--dsw-alias-bg-base,#ffffff);border:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.28));border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:14px;font-size:13px;line-height:1.5;text-align:left;box-sizing:border-box}",
      ".ogis-panel *{box-sizing:border-box}",
      ".ogis-header{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:10px 16px}",
      ".ogis-header-main{min-width:0;display:flex;flex-direction:column;gap:4px}",
      ".ogis-title{margin:0;font-size:16px;line-height:1.35;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}",
      ".ogis-subtitle{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,#6e7781)}",
      ".ogis-header-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}",
      ".ogis-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781)}",
      ".ogis-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
      ".ogis-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:1px 7px;border-radius:999px;font-size:11px;line-height:18px;border:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.3));background:var(--dsw-alias-bg-l1,rgba(120,120,140,.08));color:var(--dsw-alias-label-secondary,#57606a);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".ogis-chip-success{color:var(--dsw-alias-state-success-primary,#1a7f37);border-color:var(--dsw-alias-state-success-primary,#1a7f37);background:var(--dsw-alias-state-success-tertiary,rgba(26,127,55,.10))}",
      ".ogis-chip-warn{color:var(--dsw-alias-state-warn-label,#b45309);border-color:var(--dsw-alias-state-warn-primary,#b45309);background:var(--dsw-alias-state-warn-tertiary,rgba(180,83,9,.10))}",
      ".ogis-chip-error{color:var(--dsw-alias-label-error,#c62828);border-color:var(--dsw-alias-state-error-primary,#c62828);background:var(--dsw-alias-state-error-secondary,rgba(198,40,40,.10))}",
      ".ogis-chip-brand{color:var(--dsw-alias-brand-text,#3b59e8);border-color:var(--dsw-alias-brand-primary,#4d6bfe);background:var(--dsw-alias-appearance-selected-fill,rgba(77,107,254,.10))}",
      ".ogis-btn{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.35));background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-base,#ffffff));color:var(--dsw-alias-label-primary,#1f2328);border-radius:8px;padding:5px 12px;font-size:12px;line-height:1.4;font-family:inherit;cursor:pointer}",
      ".ogis-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(120,120,140,.12))}",
      ".ogis-btn:disabled{opacity:.55;cursor:not-allowed}",
      ".ogis-btn-primary{background:var(--dsw-alias-button-primary-fill,#4d6bfe);border-color:var(--dsw-alias-button-primary-fill,#4d6bfe);color:var(--dsw-alias-label-on-color,#ffffff)}",
      ".ogis-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#3b59e8)}",
      ".ogis-btn-danger{color:var(--dsw-alias-label-error,#c62828);border-color:var(--dsw-alias-state-error-primary,#c62828);background:transparent}",
      ".ogis-btn-sm{padding:3px 9px;font-size:11px;border-radius:7px}",
      ".ogis-tabs{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.25));padding-bottom:6px}",
      ".ogis-tab{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#57606a);font-size:12px;line-height:1.4;padding:5px 10px;border-radius:8px;cursor:pointer;font-family:inherit}",
      ".ogis-tab:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(120,120,140,.12))}",
      ".ogis-tab[aria-selected=\"true\"]{color:var(--dsw-alias-label-primary,#1f2328);background:var(--dsw-alias-interactive-bg-active,rgba(120,120,140,.18));font-weight:600}",
      ".ogis-panel :focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:2px}",
      ".ogis-card{border:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.24));border-radius:10px;padding:12px 14px;background:var(--dsw-alias-card-fill,var(--dsw-alias-bg-l1,#f7f8fa));display:flex;flex-direction:column;gap:8px}",
      ".ogis-card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}",
      ".ogis-card-title{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}",
      ".ogis-desc{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,#6e7781)}",
      ".ogis-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}",
      ".ogis-stack{display:flex;flex-direction:column;gap:8px}",
      ".ogis-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a);min-width:0}",
      ".ogis-label-text{font-weight:500;color:var(--dsw-alias-label-primary,#1f2328)}",
      ".ogis-input,.ogis-textarea{width:100%;padding:5px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.35));background:var(--dsw-alias-bg-base,#ffffff);color:var(--dsw-alias-label-primary,#1f2328);font-size:12px;font-family:inherit;line-height:1.45}",
      ".ogis-input{min-height:30px}",
      ".ogis-textarea{min-height:64px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}",
      ".ogis-input:focus-visible,.ogis-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px;border-color:var(--dsw-alias-brand-primary,#4d6bfe)}",
      ".ogis-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px 12px}",
      ".ogis-help{font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781);margin:0}",
      ".ogis-error-text{font-size:11px;color:var(--dsw-alias-label-error,#c62828);margin:0}",
      ".ogis-ok-text{font-size:11px;color:var(--dsw-alias-state-success-primary,#1a7f37);margin:0}",
      ".ogis-notice{padding:8px 10px;border-radius:8px;font-size:12px;border:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.3));background:var(--dsw-alias-bg-l1,rgba(120,120,140,.08));color:var(--dsw-alias-label-primary,#1f2328)}",
      ".ogis-notice-info{border-color:var(--dsw-alias-border-selected,rgba(77,107,254,.5));background:var(--dsw-alias-appearance-selected-fill,rgba(77,107,254,.08))}",
      ".ogis-notice-success{border-color:var(--dsw-alias-state-success-primary,#1a7f37);background:var(--dsw-alias-state-success-tertiary,rgba(26,127,55,.10));color:var(--dsw-alias-state-success-primary,#1a7f37)}",
      ".ogis-notice-warn{border-color:var(--dsw-alias-state-warn-primary,#b45309);background:var(--dsw-alias-state-warn-tertiary,rgba(180,83,9,.10));color:var(--dsw-alias-state-warn-label,#b45309)}",
      ".ogis-notice-error{border-color:var(--dsw-alias-state-error-primary,#c62828);background:var(--dsw-alias-state-error-secondary,rgba(198,40,40,.10));color:var(--dsw-alias-label-error,#c62828)}",
      ".ogis-table-wrap{overflow-x:auto;max-width:100%}",
      ".ogis-table{width:100%;border-collapse:collapse;font-size:12px}",
      ".ogis-table th,.ogis-table td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(120,120,140,.2));vertical-align:top}",
      ".ogis-table th{font-weight:600;color:var(--dsw-alias-label-tertiary,#6e7781);white-space:nowrap}",
      ".ogis-table tr:last-child td{border-bottom:none}",
      ".ogis-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;overflow-wrap:anywhere}",
      ".ogis-switch-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}",
      ".ogis-switch{position:relative;width:36px;height:20px;min-width:36px;padding:0;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(120,120,140,.35));background:var(--dsw-alias-bg-l2,rgba(120,120,140,.22));cursor:pointer}",
      ".ogis-switch[aria-checked=\"true\"]{background:var(--dsw-alias-brand-primary,#4d6bfe);border-color:var(--dsw-alias-brand-primary,#4d6bfe)}",
      ".ogis-switch-thumb{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#ffffff);box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .15s}",
      ".ogis-switch[aria-checked=\"true\"] .ogis-switch-thumb{transform:translateX(16px)}",
      ".ogis-loading{display:flex;align-items:center;gap:8px;padding:14px 4px;color:var(--dsw-alias-label-secondary,#57606a);font-size:12px}",
      ".ogis-loading-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-primary,#4d6bfe);opacity:.7}",
      ".ogis-kv{margin:0;display:grid;grid-template-columns:minmax(96px,max-content) minmax(0,1fr);gap:5px 12px;font-size:12px}",
      ".ogis-kv dt{color:var(--dsw-alias-label-tertiary,#6e7781)}",
      ".ogis-kv dd{margin:0;color:var(--dsw-alias-label-primary,#1f2328);overflow-wrap:anywhere}",
      ".ogis-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px;font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781);overflow-wrap:anywhere}",
      ".ogis-tool-row{border:1px solid var(--dsw-alias-border-l1,rgba(120,120,140,.2));border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-base,#ffffff)}",
      ".ogis-tool-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px}",
      ".ogis-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;background:var(--dsw-alias-state-success-primary,#1a7f37)}",
      ".ogis-dot-missing{background:var(--dsw-alias-label-tertiary,#9aa0a6)}",
      ".ogis-advanced{border:1px dashed var(--dsw-alias-border-l2,rgba(120,120,140,.35));border-radius:10px;padding:8px 12px;background:var(--dsw-alias-bg-l1,rgba(120,120,140,.05))}",
      ".ogis-advanced>summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#57606a)}",
      ".ogis-advanced[open]>summary{margin-bottom:8px}",
      ".ogis-cat-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px}",
      ".ogis-runtime-meta{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781)}",
      "@media (max-width:560px){.ogis-panel{padding:12px;border-radius:12px}.ogis-kv{grid-template-columns:1fr;gap:1px 0}}",
      ".ogis-table td.ogis-preline{white-space:pre-line}",
      "@media (prefers-color-scheme:dark){.ogis-panel{color-scheme:light dark}}"
    ].join("\n");

    // ── Primitive helpers ────────────────────────────────────────────────────────────────
    function Chip(props) {
      return h("span", { className: "ogis-chip" + (props.tone ? " ogis-chip-" + props.tone : ""), title: props.title || undefined }, props.children);
    }

    function Section(props) {
      var head = (props.title || props.actions || props.desc)
        ? h("div", { className: "ogis-card-head" },
            h("div", { className: "ogis-stack", style: { gap: 2, minWidth: 0 } },
              props.title ? h("h4", { className: "ogis-card-title" }, props.title) : null,
              props.desc ? h("p", { className: "ogis-desc" }, props.desc) : null
            ),
            props.actions ? h("div", { className: "ogis-row" }, props.actions) : null
          )
        : null;
      return h("section", { className: "ogis-card" }, head, props.children);
    }

    function Notice(props) {
      if (!props.notice) return null;
      return h("div", { className: "ogis-notice ogis-notice-" + (props.notice.tone || "info"), role: props.notice.tone === "error" ? "alert" : "status" }, props.notice.text);
    }

    function Field(props) {
      return h("label", { className: "ogis-field" },
        h("span", { className: "ogis-label-text" }, props.label),
        props.children,
        props.error ? h("p", { className: "ogis-error-text", role: "alert" }, props.error) : null,
        props.help ? h("p", { className: "ogis-help" }, props.help) : null
      );
    }

    function CheckRow(props) {
      return h("div", { className: "ogis-switch-row" },
        h("div", { className: "ogis-stack", style: { gap: 2, minWidth: 0 } },
          h("span", { className: "ogis-label-text" }, props.label),
          props.help ? h("p", { className: "ogis-help" }, props.help) : null
        ),
        h("button", {
          type: "button",
          role: "switch",
          className: "ogis-switch",
          "aria-checked": props.checked ? "true" : "false",
          "aria-label": props.label,
          disabled: props.disabled,
          onClick: function () { if (!props.disabled) props.onChange(!props.checked); }
        }, h("span", { className: "ogis-switch-thumb" }))
      );
    }

    function parseLines(text) {
      return String(text || "")
        .split(/[\r\n,]+/u)
        .map(function (entry) { return entry.trim(); })
        .filter(function (entry) { return entry.length > 0; });
    }

    function parseMap(text) {
      var out = {};
      var lines = String(text || "").split(/\r?\n/u);
      for (var i = 0; i < lines.length; i += 1) {
        var line = lines[i].trim();
        if (line.length === 0) continue;
        var eq = line.indexOf("=");
        if (eq <= 0) continue;
        var key = line.slice(0, eq).trim();
        var value = line.slice(eq + 1).trim();
        if (key.length > 0) out[key] = value;
      }
      return out;
    }

    function formatMap(map) {
      var out = [];
      if (map && typeof map === "object") {
        var keys = Object.keys(map);
        for (var i = 0; i < keys.length; i += 1) out.push(keys[i] + "=" + map[keys[i]]);
      }
      return out.join("\n");
    }

    // ── Pure form model helpers (top-level so they are directly testable) ───────────────
    function runtimeIdsOf(data) {
      var options = data && data.options && Array.isArray(data.options.runtimes) ? data.options.runtimes : [];
      if (options.length > 0) {
        return options.map(function (entry) { return typeof entry === "string" ? entry : entry.id; }).filter(function (id) { return typeof id === "string" && id.length > 0; });
      }
      return data && data.runtimes && Array.isArray(data.runtimes) ? data.runtimes.map(function (entry) { return entry.id; }) : [];
    }

    function makeDraft(data) {
      if (!data || !data.config || !data.catalog) return null;
      var config = data.config;
      var catalog = data.catalog;
      var tools = {};
      if (config.tools && typeof config.tools === "object") {
        Object.keys(config.tools).forEach(function (library) {
          var entry = config.tools[library] || {};
          tools[library] = {
            root: typeof entry.root === "string" ? entry.root : "",
            binaries: formatMap(entry.binaries),
            env: formatMap(entry.env)
          };
        });
      }
      var runtimes = {};
      runtimeIdsOf(data).forEach(function (id) {
        var raw = config.runtimes && typeof config.runtimes === "object" ? config.runtimes[id] : undefined;
        var path = "";
        var env = "";
        if (typeof raw === "string") path = raw;
        else if (raw && typeof raw === "object") {
          if (typeof raw.path === "string") path = raw.path;
          else if (typeof raw.root === "string") path = raw.root;
          env = formatMap(raw.env);
        }
        runtimes[id] = { path: path, env: env };
      });
      var discovery = config.discovery && typeof config.discovery === "object" ? config.discovery : {};
      return {
        scenario: catalog.scenario || "",
        groups: (catalog.groups || []).join("\n"),
        skills: (catalog.skills || []).join("\n"),
        exclude: (catalog.exclude || []).join("\n"),
        auto: discovery.auto !== false,
        extraPaths: Array.isArray(discovery.extraPaths) ? discovery.extraPaths.join("\n") : "",
        probeTimeoutMs: discovery.probeTimeoutMs !== undefined && discovery.probeTimeoutMs !== null ? String(discovery.probeTimeoutMs) : "3000",
        cacheTtlMs: discovery.cacheTtlMs !== undefined && discovery.cacheTtlMs !== null ? String(discovery.cacheTtlMs) : "300000",
        prefer: (config.prefer || []).join("\n"),
        remember: config.remember ? config.remember.enabled !== false : true,
        runtimes: runtimes,
        tools: tools,
        addTool: ""
      };
    }

    /** Deep-clone a draft (plain JSON data only). */
    function cloneDraft(draft) {
      return draft ? JSON.parse(JSON.stringify(draft)) : draft;
    }

    /** Deterministic JSON serialization used to detect real draft edits. */
    function stableStringify(value) {
      if (value === null || typeof value !== "object") return JSON.stringify(value);
      if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
      var keys = Object.keys(value).sort();
      return "{" + keys.map(function (key) { return JSON.stringify(key) + ":" + stableStringify(value[key]); }).join(",") + "}";
    }

    function buildError(code, message) {
      var error = new Error(message);
      error.code = code;
      return error;
    }

    /** Parse one strict non-negative integer string within [min, max]; null when invalid. */
    function parseDiscoveryInt(value, min, max) {
      var text = String(value === undefined || value === null ? "" : value).trim();
      if (!/^\d+$/u.test(text)) return null;
      var number = Number(text);
      if (!Number.isSafeInteger(number) || number < min || number > max) return null;
      return number;
    }

    /** Validate the discovery integer fields; returns localized messages (null when valid). */
    function validateDraft(draft, lang) {
      var issues = { probeTimeoutMs: null, cacheTtlMs: null };
      if (!draft) return issues;
      if (parseDiscoveryInt(draft.probeTimeoutMs, 1, 60000) === null) issues.probeTimeoutMs = translate(lang, "probeTimeoutInvalid");
      if (parseDiscoveryInt(draft.cacheTtlMs, 0, 86400000) === null) issues.cacheTtlMs = translate(lang, "cacheTtlInvalid");
      return issues;
    }

    function listsEqual(left, right) {
      if (left.length !== right.length) return false;
      for (var i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return false;
      return true;
    }

    function mapsEqual(left, right) {
      var leftKeys = Object.keys(left || {}).sort();
      var rightKeys = Object.keys(right || {}).sort();
      if (leftKeys.length !== rightKeys.length) return false;
      for (var i = 0; i < leftKeys.length; i += 1) {
        if (leftKeys[i] !== rightKeys[i]) return false;
        if (left[leftKeys[i]] !== right[rightKeys[i]]) return false;
      }
      return true;
    }

    function normalizeRuntimeDraftEntry(entry) {
      if (typeof entry === "string") return { path: entry.trim(), env: {} };
      if (!entry || typeof entry !== "object") return { path: "", env: {} };
      return { path: String(entry.path || "").trim(), env: parseMap(entry.env) };
    }

    function normalizeToolDraftEntry(entry) {
      if (typeof entry === "string") return { root: entry.trim(), binaries: {}, env: {} };
      if (!entry || typeof entry !== "object") return { root: "", binaries: {}, env: {} };
      return { root: String(entry.root || "").trim(), binaries: parseMap(entry.binaries), env: parseMap(entry.env) };
    }

    /** Baseline used when buildPatch() is called without an explicit initial draft. */
    function emptyDraft() {
      return {
        scenario: "", groups: "", skills: "", exclude: "", auto: true, extraPaths: "",
        probeTimeoutMs: "3000", cacheTtlMs: "300000", prefer: "", remember: true,
        runtimes: {}, tools: {}, addTool: ""
      };
    }

    /**
     * Build a minimal patch containing only fields that changed relative to the
     * initial draft. tools/runtimes carry only changed/deleted keys: a partial
     * object sends only changed fields (or null to clear one) and null removes
     * the whole entry. discovery is sent per changed subfield.
     */
    function buildPatch(draft, baseline) {
      if (!draft) return {};
      var base = baseline || emptyDraft();
      var patch = {};
      var scenario = typeof draft.scenario === "string" ? draft.scenario : "";
      var baseScenario = typeof base.scenario === "string" ? base.scenario : "";
      if (scenario !== baseScenario) patch.scenario = scenario || null;
      var groups = parseLines(draft.groups);
      if (!listsEqual(groups, parseLines(base.groups))) patch.groups = groups.length > 0 ? groups : null;
      var skills = parseLines(draft.skills);
      if (!listsEqual(skills, parseLines(base.skills))) patch.skills = skills.length > 0 ? skills : null;
      var exclude = parseLines(draft.exclude);
      if (!listsEqual(exclude, parseLines(base.exclude))) patch.exclude = exclude.length > 0 ? exclude : null;
      var prefer = parseLines(draft.prefer);
      if (!listsEqual(prefer, parseLines(base.prefer))) patch.prefer = prefer.length > 0 ? prefer : null;
      var discovery = {};
      var hasDiscovery = false;
      var auto = draft.auto !== false;
      if (auto !== (base.auto !== false)) {
        discovery.auto = auto;
        hasDiscovery = true;
      }
      var extraPaths = parseLines(draft.extraPaths);
      if (!listsEqual(extraPaths, parseLines(base.extraPaths))) {
        discovery.extraPaths = extraPaths;
        hasDiscovery = true;
      }
      var probeTimeoutMs = parseDiscoveryInt(draft.probeTimeoutMs, 1, 60000);
      if (probeTimeoutMs === null) throw buildError("INVALID_DISCOVERY", "probeTimeoutMs must be an integer between 1 and 60000");
      var baseProbeTimeoutMs = parseDiscoveryInt(base.probeTimeoutMs, 1, 60000);
      if (probeTimeoutMs !== baseProbeTimeoutMs) {
        discovery.probeTimeoutMs = probeTimeoutMs;
        hasDiscovery = true;
      }
      var cacheTtlMs = parseDiscoveryInt(draft.cacheTtlMs, 0, 86400000);
      if (cacheTtlMs === null) throw buildError("INVALID_DISCOVERY", "cacheTtlMs must be an integer between 0 and 86400000");
      var baseCacheTtlMs = parseDiscoveryInt(base.cacheTtlMs, 0, 86400000);
      if (cacheTtlMs !== baseCacheTtlMs) {
        discovery.cacheTtlMs = cacheTtlMs;
        hasDiscovery = true;
      }
      if (hasDiscovery) patch.discovery = discovery;
      var remember = draft.remember !== false;
      if (remember !== (base.remember !== false)) patch.remember = { enabled: remember };
      var runtimeIds = {};
      Object.keys(base.runtimes || {}).forEach(function (id) { runtimeIds[id] = true; });
      Object.keys(draft.runtimes || {}).forEach(function (id) { runtimeIds[id] = true; });
      var runtimesPatch = {};
      var hasRuntimesPatch = false;
      Object.keys(runtimeIds).forEach(function (id) {
        var previous = normalizeRuntimeDraftEntry((base.runtimes || {})[id]);
        var next = normalizeRuntimeDraftEntry((draft.runtimes || {})[id]);
        var pathChanged = next.path !== previous.path;
        var envChanged = !mapsEqual(next.env, previous.env);
        if (!pathChanged && !envChanged) return;
        var envKeys = Object.keys(next.env);
        if (!next.path && envKeys.length === 0) {
          runtimesPatch[id] = null;
          hasRuntimesPatch = true;
          return;
        }
        var entryPatch = {};
        if (pathChanged) entryPatch.path = next.path || null;
        if (envChanged) entryPatch.env = envKeys.length > 0 ? next.env : null;
        runtimesPatch[id] = entryPatch;
        hasRuntimesPatch = true;
      });
      if (hasRuntimesPatch) patch.runtimes = runtimesPatch;
      var toolIds = {};
      Object.keys(base.tools || {}).forEach(function (id) { toolIds[id] = true; });
      Object.keys(draft.tools || {}).forEach(function (id) { toolIds[id] = true; });
      var toolsPatch = {};
      var hasToolsPatch = false;
      Object.keys(toolIds).forEach(function (id) {
        var previous = normalizeToolDraftEntry((base.tools || {})[id]);
        var next = normalizeToolDraftEntry((draft.tools || {})[id]);
        var rootChanged = next.root !== previous.root;
        var binariesChanged = !mapsEqual(next.binaries, previous.binaries);
        var envChanged = !mapsEqual(next.env, previous.env);
        if (!rootChanged && !binariesChanged && !envChanged) return;
        var binariesKeys = Object.keys(next.binaries);
        var envKeys = Object.keys(next.env);
        if (!next.root && binariesKeys.length === 0 && envKeys.length === 0) {
          toolsPatch[id] = null;
          hasToolsPatch = true;
          return;
        }
        var entryPatch = {};
        if (rootChanged) entryPatch.root = next.root || null;
        if (binariesChanged) entryPatch.binaries = binariesKeys.length > 0 ? next.binaries : null;
        if (envChanged) entryPatch.env = envKeys.length > 0 ? next.env : null;
        toolsPatch[id] = entryPatch;
        hasToolsPatch = true;
      });
      if (hasToolsPatch) patch.tools = toolsPatch;
      return patch;
    }

    // ── Component ─────────────────────────────────────────────────────────────────────────
    function Panel(props) {
      var ctx = props.ctx;
      var lang = detectLang(ctx);
      var t = function (key) { return translate(lang, key); };
      var useState = React.useState;
      var useEffect = React.useEffect;

      var stateTuple = useState({ loading: true, data: null, error: null });
      var state = stateTuple[0];
      var setState = stateTuple[1];
      var tabTuple = useState(DEFAULT_TAB);
      var tab = tabTuple[0];
      var setTab = tabTuple[1];
      var noticeTuple = useState(null);
      var notice = noticeTuple[0];
      var setNotice = noticeTuple[1];
      var actionTuple = useState(null);
      var action = actionTuple[0];
      var setAction = actionTuple[1];
      var draftTuple = useState(null);
      var draft = draftTuple[0];
      var setDraftState = draftTuple[1];
      var mountedRef = React.useRef(true);
      var timerRef = React.useRef(null);
      var lockRef = React.useRef(null);
      var draftRef = React.useRef(null);
      var baselineRef = React.useRef(null);
      var seqRef = React.useRef(0);
      var controllersRef = React.useRef([]);

      useEffect(function () {
        mountedRef.current = true;
        return function () {
          mountedRef.current = false;
          if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null; }
          var controllers = controllersRef.current;
          controllersRef.current = [];
          for (var i = 0; i < controllers.length; i += 1) {
            try { controllers[i].abort(); } catch (_) {}
          }
        };
      }, []);

      function setDraftValue(next) {
        draftRef.current = next;
        setDraftState(next);
      }

      function applyDraft(updater) {
        var previous = draftRef.current;
        if (!previous) return;
        var next = updater(previous);
        if (!next || next === previous) return;
        setDraftValue(next);
      }

      function nextSeq() {
        seqRef.current += 1;
        return seqRef.current;
      }

      function clearAutoRefresh() {
        if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null; }
      }

      function beginAction(kind) {
        if (lockRef.current !== null) return false;
        lockRef.current = kind;
        setAction(kind);
        return true;
      }

      function endAction(kind) {
        if (lockRef.current !== kind) return;
        lockRef.current = null;
        if (mountedRef.current) setAction(null);
      }

      function trackController() {
        var controller = typeof AbortController === "function" ? new AbortController() : null;
        if (controller) controllersRef.current.push(controller);
        return controller;
      }

      function releaseController(controller) {
        if (!controller) return;
        var index = controllersRef.current.indexOf(controller);
        if (index !== -1) controllersRef.current.splice(index, 1);
      }

      function requestWith(controller, path, options) {
        var opts = options || {};
        if (controller) opts.signal = controller.signal;
        return request(path, opts);
      }

      function applyLoadedState(data, keepDraft) {
        var freshDraft = makeDraft(data);
        baselineRef.current = freshDraft ? cloneDraft(freshDraft) : null;
        if (!keepDraft || draftRef.current === null) setDraftValue(freshDraft);
        setState({ loading: false, data: data, error: null });
      }

      function load() {
        clearAutoRefresh();
        var seq = nextSeq();
        setState(function (prev) { return { loading: true, data: prev.data, error: null }; });
        var controller = trackController();
        return requestWith(controller, "/state", { method: "GET" }).then(function (data) {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          applyLoadedState(data, false);
        }).catch(function (error) {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          setState(function (prev) { return { loading: false, data: prev.data, error: errorMessage(lang, error) }; });
        });
      }

      useEffect(function () { load(); }, []);

      function updateDraft(patch) {
        applyDraft(function (prev) {
          var next = {};
          for (var key in prev) if (Object.prototype.hasOwnProperty.call(prev, key)) next[key] = prev[key];
          for (var changed in patch) if (Object.prototype.hasOwnProperty.call(patch, changed)) next[changed] = patch[changed];
          return next;
        });
      }

      function updateRuntime(id, patch) {
        applyDraft(function (prev) {
          var runtimes = {};
          for (var key in prev.runtimes) if (Object.prototype.hasOwnProperty.call(prev.runtimes, key)) runtimes[key] = prev.runtimes[key];
          runtimes[id] = Object.assign({ path: "", env: "" }, runtimes[id] || {}, patch);
          return Object.assign({}, prev, { runtimes: runtimes });
        });
      }

      function clearRuntime(id) {
        updateRuntime(id, { path: "", env: "" });
      }

      function updateTool(library, patch) {
        applyDraft(function (prev) {
          var tools = {};
          for (var key in prev.tools) if (Object.prototype.hasOwnProperty.call(prev.tools, key)) tools[key] = prev.tools[key];
          tools[library] = Object.assign({}, tools[library] || {}, patch);
          return Object.assign({}, prev, { tools: tools });
        });
      }

      function removeTool(library) {
        applyDraft(function (prev) {
          var tools = {};
          for (var key in prev.tools) if (Object.prototype.hasOwnProperty.call(prev.tools, key) && key !== library) tools[key] = prev.tools[key];
          return Object.assign({}, prev, { tools: tools });
        });
      }

      function addTool() {
        var current = draftRef.current;
        if (!current) return;
        var library = String(current.addTool || "").trim();
        if (!library || (current.tools && current.tools[library])) return;
        var tools = Object.assign({}, current.tools);
        tools[library] = { root: "", binaries: "", env: "" };
        setDraftValue(Object.assign({}, current, { tools: tools, addTool: "" }));
      }

      function save() {
        if (!draftRef.current) return;
        if (!beginAction("saving")) return;
        clearAutoRefresh();
        var sentDraft = cloneDraft(draftRef.current);
        var sentSignature = stableStringify(sentDraft);
        var issues = validateDraft(sentDraft, lang);
        var issueText = [issues.probeTimeoutMs, issues.cacheTtlMs].filter(function (entry) { return Boolean(entry); }).join(" ");
        if (issueText.length > 0) {
          endAction("saving");
          setNotice({ tone: "error", text: t("invalidConfig") + " " + issueText });
          return;
        }
        var patch;
        try {
          patch = buildPatch(sentDraft, baselineRef.current);
        } catch (error) {
          endAction("saving");
          setNotice({ tone: "error", text: t("invalidConfig") + " " + (error && error.message ? error.message : String(error)) });
          return;
        }
        if (Object.keys(patch).length === 0) {
          endAction("saving");
          setNotice({ tone: "info", text: t("noChanges") });
          return;
        }
        var seq = nextSeq();
        setNotice(null);
        var controller = trackController();
        requestWith(controller, "/config", { method: "POST", body: { patch: patch } }).then(function () {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          baselineRef.current = sentDraft;
          setNotice({ tone: "success", text: t("saved") + " " + t("stale") });
          clearAutoRefresh();
          timerRef.current = setTimeout(function () {
            timerRef.current = null;
            if (!mountedRef.current) return;
            var refreshSeq = nextSeq();
            var autoController = trackController();
            requestWith(autoController, "/state", { method: "GET" }).then(function (data) {
              releaseController(autoController);
              if (!mountedRef.current || refreshSeq !== seqRef.current) return;
              var freshDraft = makeDraft(data);
              baselineRef.current = freshDraft ? cloneDraft(freshDraft) : null;
              var untouched = stableStringify(draftRef.current) === sentSignature;
              if (untouched && freshDraft) setDraftValue(freshDraft);
              setState({ loading: false, data: data, error: null });
            }).catch(function (error) {
              releaseController(autoController);
              if (!mountedRef.current || refreshSeq !== seqRef.current) return;
              setNotice({ tone: "error", text: t("autoRefreshFailed") + ": " + errorMessage(lang, error) });
            });
          }, 2500);
        }).catch(function (error) {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          setNotice({ tone: "error", text: t("saveFailed") + ": " + errorMessage(lang, error) });
        }).then(function () {
          endAction("saving");
        });
      }

      function refreshTools() {
        if (!beginAction("refreshing")) return;
        clearAutoRefresh();
        var seq = nextSeq();
        setNotice(null);
        var controller = trackController();
        requestWith(controller, "/refresh", { method: "POST", body: {} }).then(function (data) {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          applyLoadedState(data, false);
          setNotice({ tone: "success", text: t("refreshDone") });
        }).catch(function (error) {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          setNotice({ tone: "error", text: t("refreshFailed") + ": " + errorMessage(lang, error) });
        }).then(function () {
          endAction("refreshing");
        });
      }

      function prefsAction(body, successText) {
        if (!beginAction("prefs")) return;
        clearAutoRefresh();
        var seq = nextSeq();
        setNotice(null);
        var controller = trackController();
        requestWith(controller, "/preferences", { method: "POST", body: body }).then(function (result) {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          if (result && result.state) {
            var freshDraft = makeDraft(result.state);
            baselineRef.current = freshDraft ? cloneDraft(freshDraft) : null;
            setDraftValue(freshDraft);
            setState({ loading: false, data: result.state, error: null });
          }
          var warning = result && result.warning ? String(result.warning) : "";
          setNotice({ tone: warning ? "warn" : "success", text: successText + (warning ? " " + warning : "") });
        }).catch(function (error) {
          releaseController(controller);
          if (!mountedRef.current || seq !== seqRef.current) return;
          setNotice({ tone: "error", text: t("prefsFailed") + ": " + errorMessage(lang, error) });
        }).then(function () {
          endAction("prefs");
        });
      }

      var data = state.data;
      var validation = draft ? validateDraft(draft, lang) : { probeTimeoutMs: null, cacheTtlMs: null };
      var hasInvalid = Boolean(validation.probeTimeoutMs || validation.cacheTtlMs);
      var editable = Boolean(data && data.editable && data.editable.config);
      var saving = action === "saving";
      var refreshing = action === "refreshing";
      var prefsBusy = action === "prefs";
      var anyBusy = action !== null;
      var saveDisabled = anyBusy || !editable || hasInvalid;

      var header = h("div", { className: "ogis-header" },
        h("div", { className: "ogis-header-main" },
          h("h3", { className: "ogis-title" }, t("title")),
          h("p", { className: "ogis-subtitle" }, t("subtitle")),
          data ? h("span", { className: "ogis-meta" }, PACKAGE_NAME + " · v" + String(data.plugin ? data.plugin.version : "?") + " · " + BASE) : null
        ),
        h("div", { className: "ogis-header-actions" },
          h("button", { type: "button", className: "ogis-btn", disabled: anyBusy, "aria-busy": refreshing ? "true" : "false", onClick: refreshTools }, refreshing ? t("refreshing") : t("refresh")),
          data && draft ? h("button", { type: "button", className: "ogis-btn ogis-btn-primary", disabled: saveDisabled, "aria-busy": saving ? "true" : "false", onClick: save, title: editable ? undefined : t("noEditor") }, saving ? t("saving") : t("save")) : null
        )
      );

      if (state.loading && !data) {
        return h("div", { className: "ogis-panel" }, header,
          h("div", { className: "ogis-loading" }, h("span", { className: "ogis-loading-dot" }), t("loading"))
        );
      }

      if (state.error && !data) {
        return h("div", { className: "ogis-panel" }, header,
          h("div", { className: "ogis-notice ogis-notice-error", role: "alert" }, t("loadFailed") + ": " + state.error),
          h("div", { className: "ogis-row" }, h("button", { type: "button", className: "ogis-btn", onClick: load }, t("retry")))
        );
      }

      if (!data || !draft) {
        return h("div", { className: "ogis-panel" }, header,
          h("div", { className: "ogis-notice ogis-notice-error", role: "alert" }, t("loadFailed"))
        );
      }

      var runtimeList = Array.isArray(data.runtimes) ? data.runtimes : [];
      var runtimeById = {};
      runtimeList.forEach(function (entry) { runtimeById[entry.id] = entry; });
      var toolsById = {};
      (data.tools || []).forEach(function (tool) { toolsById[tool.id] = tool; });
      var foundCount = data.discovery && typeof data.discovery.available === "number" ? data.discovery.available : 0;
      var missingTools = (data.tools || []).filter(function (tool) { return !tool.found; });
      var runtimesFound = runtimeList.filter(function (entry) { return entry.found; }).length;
      var runtimeOptionList = data.options && Array.isArray(data.options.runtimes) && data.options.runtimes.length > 0
        ? data.options.runtimes
        : runtimeList.map(function (entry) { return { id: entry.id, label: entry.label, kind: entry.kind }; });
      var sourceLabel = function (source) { return (t("sourceLabels") || {})[source] || source || t("missing"); };

      var tabs = [
        { id: "runtimes", label: t("tabs").runtimes },
        { id: "catalog", label: t("tabs").catalog },
        { id: "status", label: t("tabs").status },
        { id: "services", label: t("tabs").services },
        { id: "prefs", label: t("tabs").prefs }
      ];

      var tabStrip = h("div", { className: "ogis-tabs", role: "tablist" }, tabs.map(function (entry) {
        return h("button", {
          key: entry.id,
          id: "ogis-tab-" + entry.id,
          type: "button",
          role: "tab",
          className: "ogis-tab",
          "aria-selected": tab === entry.id ? "true" : "false",
          "aria-controls": "ogis-panel-tab-" + entry.id,
          onClick: function () { setTab(entry.id); }
        }, entry.label);
      }));

      var summaryChips = h("div", { className: "ogis-chips" },
        h(Chip, { tone: runtimesFound > 0 ? "success" : "warn" }, t("summaryFoundRuntimes") + ": " + runtimesFound + " / " + runtimeList.length),
        h(Chip, { tone: foundCount > 0 ? "success" : "warn" }, t("summaryFound") + ": " + foundCount),
        h(Chip, { tone: missingTools.length > 0 ? "" : "success" }, t("summaryMissing") + ": " + missingTools.length),
        data.discovery && data.discovery.auto === false ? h(Chip, { tone: "warn" }, t("autoOff")) : h(Chip, {}, t("autoOn")),
        h(Chip, {}, t("libraries") + ": " + (data.options && data.options.libraries ? data.options.libraries.length : 0))
      );

      var banner = h("div", { className: "ogis-stack" },
        !editable ? h("div", { className: "ogis-notice ogis-notice-warn" }, t("noEditor")) : null,
        data.config && data.config.error ? h("div", { className: "ogis-notice ogis-notice-error", role: "alert" }, t("diagnosticProblems") + ": " + data.config.error) : null,
        h(Notice, { notice: notice }),
        state.error && data ? h("div", { className: "ogis-notice ogis-notice-error", role: "alert" }, t("loadFailed") + ": " + state.error) : null
      );

      function prefsEntryLines(entry, kind) {
        var lines = [];
        if (kind === "runtime") {
          if (entry.path) lines.push(t("runtimePathLabel") + ": " + entry.path);
          if (entry.env) Object.keys(entry.env).forEach(function (name) { lines.push(name + "=" + entry.env[name]); });
        } else {
          if (entry.root) lines.push(t("rootLabel") + ": " + entry.root);
          if (entry.binaries) Object.keys(entry.binaries).forEach(function (binary) { lines.push(binary + "=" + entry.binaries[binary]); });
          if (entry.env) Object.keys(entry.env).forEach(function (name) { lines.push(name + "=" + entry.env[name]); });
        }
        return lines;
      }

      function prefsRow(entry, key, id, kind, canRemove) {
        var lines = prefsEntryLines(entry || {}, kind);
        var removeBody = { action: "remove" };
        if (kind === "runtime") removeBody.runtime = id;
        else removeBody.library = id;
        return h("div", { key: key, className: "ogis-tool-row" },
          h("div", { className: "ogis-tool-head" },
            h("strong", { className: "ogis-label-text" }, id),
            canRemove ? h("button", {
              type: "button",
              className: "ogis-btn ogis-btn-sm ogis-btn-danger",
              disabled: anyBusy,
              "aria-busy": prefsBusy ? "true" : "false",
              onClick: function () { prefsAction(removeBody, t("prefsRemoved") + id); }
            }, t("prefsRemove")) : null
          ),
          h("div", { className: "ogis-stack", style: { gap: 2 } }, lines.map(function (line, index) { return h("span", { key: index, className: "ogis-code" }, line); }))
        );
      }

      var body = null;
      if (tab === "runtimes") {
        body = h("div", { className: "ogis-stack" },
          h(Section, { title: t("runtimesTitle"), desc: t("runtimesDesc") },
            runtimeOptionList.map(function (option) {
              var id = option.id;
              var status = runtimeById[id] || { id: id, label: option.label || id, found: false, source: "missing", libraries: [], skills: option.skills || 0 };
              var entry = draft.runtimes[id] || { path: "", env: "" };
              var isNode = id === "node";
              var tone = status.found ? "success" : "";
              var actual = status.executable || status.path || status.root || t("none");
              var configuredDraft = Boolean(String(entry.path || "").trim() || String(entry.env || "").trim());
              var checked = status.checked && status.checked.length > 0 ? h("details", null,
                h("summary", { className: "ogis-help" }, t("runtimeCheckedLabel") + " (" + status.checked.length + ")"),
                h("ul", { className: "ogis-list" }, status.checked.map(function (location, index) { return h("li", { key: index, className: "ogis-code" }, location); }))
              ) : null;
              return h("div", { key: id, className: "ogis-tool-row" },
                h("div", { className: "ogis-tool-head" },
                  h("div", { className: "ogis-row" },
                    h("strong", { className: "ogis-label-text" }, status.label || option.label || id),
                    h("span", { className: "ogis-meta ogis-code" }, id)
                  ),
                  h("div", { className: "ogis-row" },
                    h(Chip, { tone: tone }, status.found ? t("runtimeDetected") : t("runtimeNotDetected")),
                    h(Chip, {}, t("runtimeCovers") + ": " + (status.skills || (status.libraries ? status.libraries.length : 0))),
                    configuredDraft ? h(Chip, { tone: "brand" }, t("runtimeConfigured")) : null,
                    configuredDraft ? h("button", { type: "button", className: "ogis-btn ogis-btn-sm ogis-btn-danger", disabled: !editable || anyBusy, onClick: function () { clearRuntime(id); } }, t("runtimeClear")) : null
                  )
                ),
                h("div", { className: "ogis-runtime-meta" },
                  h("span", null, t("runtimeStatusLabel") + ": " + format(t("runtimeStatusSource"), {
                    status: status.found ? t("runtimeDetected") : t("runtimeNotDetected"),
                    source: sourceLabel(status.source)
                  })),
                  h("span", null, t("runtimeActualLabel") + ": "),
                  h("span", { className: "ogis-code" }, actual),
                  status.version ? h("span", null, t("runtimeVersionLabel") + ": " + status.version) : null
                ),
                h("div", { className: "ogis-grid" },
                  h(Field, { label: isNode ? t("runtimeWorkdirLabel") : t("runtimePathLabel"), help: id === "qgis" || id === "qgis-ltr" ? t("runtimeQgisHint") : (isNode ? t("runtimeNodeHint") : t("runtimeClearHint")) },
                    h("input", { className: "ogis-input", type: "text", value: entry.path, disabled: !editable, onChange: function (event) { updateRuntime(id, { path: event.target.value }); } })
                  ),
                  h(Field, { label: t("runtimeEnv") },
                    h("textarea", { className: "ogis-textarea", rows: 2, value: entry.env, disabled: !editable, onChange: function (event) { updateRuntime(id, { env: event.target.value }); } })
                  )
                ),
                status.error ? h("p", { className: "ogis-error-text" }, status.error) : null,
                checked
              );
            })
          ),
          h("details", { className: "ogis-advanced" },
            h("summary", null, t("advancedTitle")),
            h("p", { className: "ogis-desc" }, t("toolsDesc")),
            Object.keys(draft.tools).length === 0 ? h("p", { className: "ogis-desc" }, t("toolsNone")) : null,
            Object.keys(draft.tools).map(function (library) {
              var entry = draft.tools[library];
              var status = toolsById[library];
              return h("div", { key: library, className: "ogis-tool-row" },
                h("div", { className: "ogis-tool-head" },
                  h("strong", { className: "ogis-label-text" }, library + (status && status.label ? " · " + status.label : "")),
                  h("div", { className: "ogis-row" },
                    status ? h(Chip, { tone: status.found ? "success" : "" }, status.found ? t("found") : t("missing")) : null,
                    h("button", { type: "button", className: "ogis-btn ogis-btn-sm ogis-btn-danger", disabled: !editable || anyBusy, onClick: function () { removeTool(library); } }, t("remove"))
                  )
                ),
                h("div", { className: "ogis-grid" },
                  h(Field, { label: t("root") },
                    h("input", { className: "ogis-input", type: "text", value: entry.root, disabled: !editable, onChange: function (event) { updateTool(library, { root: event.target.value }); } })
                  ),
                  h(Field, { label: t("binaries"), help: t("binariesExample") },
                    h("textarea", { className: "ogis-textarea", rows: 2, value: entry.binaries, disabled: !editable, onChange: function (event) { updateTool(library, { binaries: event.target.value }); } })
                  ),
                  h(Field, { label: t("env"), help: t("envExample") },
                    h("textarea", { className: "ogis-textarea", rows: 2, value: entry.env, disabled: !editable, onChange: function (event) { updateTool(library, { env: event.target.value }); } })
                  )
                )
              );
            }),
            h("div", { className: "ogis-row" },
              h("select", {
                className: "ogis-input",
                style: { maxWidth: 260 },
                value: draft.addTool,
                disabled: !editable,
                onChange: function (event) { updateDraft({ addTool: event.target.value }); }
              },
                h("option", { value: "" }, "— " + t("toolsAdd") + " —"),
                (data.options.libraries || []).filter(function (entry) { return !draft.tools[entry.id]; }).map(function (entry) {
                  return h("option", { key: entry.id, value: entry.id }, entry.id + " · " + entry.label);
                })
              ),
              h("button", { type: "button", className: "ogis-btn", disabled: !editable || !draft.addTool || anyBusy, onClick: addTool }, t("toolsAdd"))
            )
          )
        );
      } else if (tab === "catalog") {
        body = h("div", { className: "ogis-stack" },
          h(Section, { title: t("catalogTitle"), desc: t("catalogDesc") },
            h("div", { className: "ogis-grid" },
              h(Field, { label: t("scenario") },
                h("select", {
                  className: "ogis-input",
                  value: draft.scenario,
                  disabled: !editable,
                  onChange: function (event) { updateDraft({ scenario: event.target.value }); }
                },
                  h("option", { value: "" }, t("scenarioDefault")),
                  (data.options.scenarios || []).map(function (scenario) {
                    return h("option", { key: scenario, value: scenario }, scenario);
                  })
                )
              ),
              h(Field, { label: t("groups"), help: t("listHint") },
                h("textarea", { className: "ogis-textarea", rows: 4, value: draft.groups, disabled: !editable, onChange: function (event) { updateDraft({ groups: event.target.value }); } })
              ),
              h(Field, { label: t("skills"), help: t("listHint") },
                h("textarea", { className: "ogis-textarea", rows: 4, value: draft.skills, disabled: !editable, onChange: function (event) { updateDraft({ skills: event.target.value }); } })
              ),
              h(Field, { label: t("exclude"), help: t("listHint") },
                h("textarea", { className: "ogis-textarea", rows: 4, value: draft.exclude, disabled: !editable, onChange: function (event) { updateDraft({ exclude: event.target.value }); } })
              )
            ),
            h("div", { className: "ogis-row" },
              h("span", { className: "ogis-help" }, t("groups") + ": " + (data.options.groups || []).join(", ")),
              h("span", { className: "ogis-help" }, "· " + t("summaryFound") + " " + foundCount + " / " + (data.options.libraries ? data.options.libraries.length : 0))
            )
          ),
          h("details", { className: "ogis-advanced" },
            h("summary", null, t("advancedDiscoveryTitle")),
            h("p", { className: "ogis-desc" }, t("discoveryDesc")),
            h(CheckRow, { label: t("auto"), checked: draft.auto, disabled: !editable, onChange: function (value) { updateDraft({ auto: value }); } }),
            h("div", { className: "ogis-grid" },
              h(Field, { label: t("extraPaths"), help: t("listHint") },
                h("textarea", { className: "ogis-textarea", rows: 4, value: draft.extraPaths, disabled: !editable, onChange: function (event) { updateDraft({ extraPaths: event.target.value }); } })
              ),
              h(Field, { label: t("prefer"), help: t("listHint") },
                h("textarea", { className: "ogis-textarea", rows: 4, value: draft.prefer, disabled: !editable, onChange: function (event) { updateDraft({ prefer: event.target.value }); } })
              ),
              h(Field, { label: t("probeTimeoutMs"), error: validation.probeTimeoutMs },
                h("input", { className: "ogis-input", type: "number", min: 1, max: 60000, step: 1, value: draft.probeTimeoutMs, disabled: !editable, "aria-invalid": validation.probeTimeoutMs ? "true" : "false", onChange: function (event) { updateDraft({ probeTimeoutMs: event.target.value }); } })
              ),
              h(Field, { label: t("cacheTtlMs"), error: validation.cacheTtlMs },
                h("input", { className: "ogis-input", type: "number", min: 0, max: 86400000, step: 1, value: draft.cacheTtlMs, disabled: !editable, "aria-invalid": validation.cacheTtlMs ? "true" : "false", onChange: function (event) { updateDraft({ cacheTtlMs: event.target.value }); } })
              )
            ),
            h(CheckRow, { label: t("remember"), checked: draft.remember, disabled: !editable, onChange: function (value) { updateDraft({ remember: value }); } })
          )
        );
      } else if (tab === "status") {
        var categories = Array.isArray(data.categories) ? data.categories : [];
        body = h(Section, {
          title: t("statusTitle"),
          desc: t("statusDesc"),
          actions: h("div", { className: "ogis-chips" },
            h(Chip, {}, t("checkedAt") + ": " + (data.discovery && data.discovery.checkedAt ? data.discovery.checkedAt : t("none")))
          )
        },
          categories.map(function (category) {
            var runtimes = category.runtimes || [];
            var librariesInCategory = category.libraries || [];
            return h("div", { key: category.id, className: "ogis-tool-row", "data-category": category.id },
              h("div", { className: "ogis-cat-head" },
                h("div", { className: "ogis-stack", style: { gap: 2, minWidth: 0 } },
                  h("strong", { className: "ogis-label-text" }, category.label || category.id),
                  category.description ? h("p", { className: "ogis-desc" }, category.description) : null
                ),
                h("div", { className: "ogis-row" },
                  h(Chip, { tone: category.found ? "success" : "" }, category.found ? t("found") : t("missing")),
                  h(Chip, {}, t("categorySkills") + ": " + (category.skills || 0))
                )
              ),
              runtimes.map(function (entry) {
                var actual = entry.executable || entry.path || entry.root || t("none");
                return h("div", { key: entry.id, className: "ogis-row" },
                  h("span", { className: "ogis-dot" + (entry.found ? "" : " ogis-dot-missing") }),
                  h("span", { className: "ogis-label-text" }, t("categoryRuntimeRow") + " · " + (entry.label || entry.id)),
                  h("span", { className: "ogis-code" }, entry.id),
                  h(Chip, { tone: entry.found ? "success" : "" }, entry.found ? t("found") : t("missing")),
                  h("span", { className: "ogis-meta" }, sourceLabel(entry.source) + (entry.version ? " · v" + entry.version : "")),
                  h("span", { className: "ogis-code" }, actual),
                  entry.error ? h("span", { className: "ogis-error-text" }, entry.error) : null,
                  entry.checked && entry.checked.length > 0 ? h("details", null,
                    h("summary", { className: "ogis-help" }, t("checkLocations") + " (" + entry.checked.length + ")"),
                    h("ul", { className: "ogis-list" }, entry.checked.map(function (location, index) { return h("li", { key: index, className: "ogis-code" }, location); }))
                  ) : null
                );
              }),
              librariesInCategory.length === 0 && runtimes.length === 0 ? h("p", { className: "ogis-desc" }, t("categoryNone")) : null,
              librariesInCategory.length > 0 ? h("div", { className: "ogis-table-wrap" },
                h("table", { className: "ogis-table" },
                  h("thead", null,
                    h("tr", null,
                      h("th", { scope: "col" }, t("categoryLibraryRow")),
                      h("th", { scope: "col" }, t("source")),
                      h("th", { scope: "col" }, t("rootLabel")),
                      h("th", { scope: "col" }, t("binLabel")),
                      h("th", { scope: "col" }, t("errorLabel"))
                    )
                  ),
                  h("tbody", null, librariesInCategory.map(function (tool) {
                    var binaries = Object.keys(tool.binaries || {}).map(function (binary) {
                      var info = tool.binaries[binary] || {};
                      return binary + (info.version ? " " + info.version : "") + (info.path ? " — " + info.path : "");
                    });
                    var extra = [];
                    if (tool.python && tool.python.version) extra.push("python " + tool.python.version);
                    if (tool.node && tool.node.version) extra.push("node " + tool.node.version);
                    var checked = tool.checked && tool.checked.length > 0 ? h("details", null,
                      h("summary", { className: "ogis-help" }, t("checkLocations") + " (" + tool.checked.length + ")"),
                      h("ul", { className: "ogis-list" }, tool.checked.map(function (location, index) { return h("li", { key: index, className: "ogis-code" }, location); }))
                    ) : null;
                    return h("tr", { key: tool.id },
                      h("td", null,
                        h("span", { className: "ogis-dot" + (tool.found ? "" : " ogis-dot-missing") }),
                        tool.label || tool.id,
                        h("div", { className: "ogis-meta ogis-code" }, tool.id + (tool.runtime ? " · " + tool.runtime : "")),
                        checked
                      ),
                      h("td", null, sourceLabel(tool.source)),
                      h("td", { className: "ogis-code" }, tool.root || t("none")),
                      h("td", { className: "ogis-code ogis-preline" }, binaries.length > 0 ? binaries.join("\n") : (extra.length > 0 ? extra.join("\n") : t("none"))),
                      h("td", null, tool.error || "")
                    );
                  }))
                )
              ) : null
            );
          })
        );
      } else if (tab === "services") {
        var servicesData = data.services || { docker: null, services: [] };
        var dockerInfo = servicesData.docker;
        var serviceRows = Array.isArray(servicesData.services) ? servicesData.services : [];
        var servicesWithImages = serviceRows.filter(function (row) { return (row.images || []).length > 0; }).length;
        body = h("div", { className: "ogis-stack" },
          h(Section, { title: t("servicesTitle"), desc: t("servicesDesc") + " " + format(t("servicesSummary"), { count: serviceRows.length, withImages: servicesWithImages }) },
            h("div", { className: "ogis-tool-row" },
              h("div", { className: "ogis-tool-head" },
                h("strong", { className: "ogis-label-text" }, t("dockerTitle")),
                h(Chip, { tone: dockerInfo && dockerInfo.found ? "success" : "" }, dockerInfo && dockerInfo.found ? t("dockerFound") : t("dockerMissing"))
              ),
              h("div", { className: "ogis-runtime-meta" },
                h("span", null, t("runtimeActualLabel") + ": "),
                h("span", { className: "ogis-code" }, dockerInfo ? (dockerInfo.executable || dockerInfo.path || t("none")) : t("none")),
                dockerInfo && dockerInfo.version ? h("span", null, t("runtimeVersionLabel") + ": " + dockerInfo.version) : null
              )
            )
          ),
          h(Section, { title: t("imagesTitle"), desc: t("servicesHint") },
            serviceRows.length === 0 ? h("p", { className: "ogis-desc" }, t("servicesNone")) : null,
            serviceRows.map(function (row) {
              var images = row.images || [];
              return h("div", { key: row.skill, className: "ogis-tool-row" },
                h("div", { className: "ogis-tool-head" },
                  h("div", { className: "ogis-row" },
                    h("strong", { className: "ogis-label-text" }, row.label || row.library),
                    h("span", { className: "ogis-meta ogis-code" }, row.skill)
                  ),
                  h(Chip, { tone: row.found ? "success" : "" }, row.found ? t("found") : t("missing"))
                ),
                images.length === 0 ? h("p", { className: "ogis-desc" }, t("noImages")) : images.map(function (image) {
                  var label = !dockerInfo || !dockerInfo.found ? t("imageUnknown") : (image.present ? t("imagePresent") : t("imageMissing"));
                  var tone = !dockerInfo || !dockerInfo.found ? "" : (image.present ? "success" : "warn");
                  return h("div", { key: image.image, className: "ogis-row" },
                    h("span", { className: "ogis-code" }, image.image),
                    h(Chip, { tone: tone }, label)
                  );
                })
              );
            })
          )
        );
      } else if (tab === "prefs") {
        var prefs = data.preferences || { tools: {}, runtimes: {} };
        var prefsToolKeys = Object.keys(prefs.tools || {});
        var prefsRuntimeKeys = Object.keys(prefs.runtimes || {});
        var prefsCount = prefsToolKeys.length + prefsRuntimeKeys.length;
        var session = data.sessionPreferences && typeof data.sessionPreferences === "object" ? data.sessionPreferences : null;
        var sessionToolKeys = session ? Object.keys(session.tools || {}) : [];
        var sessionRuntimeKeys = session ? Object.keys(session.runtimes || {}) : [];
        var sessionCount = sessionToolKeys.length + sessionRuntimeKeys.length;
        var canEditPrefs = Boolean(data.editable && data.editable.preferences);
        body = h("div", { className: "ogis-stack" },
          h(Section, {
            title: t("prefsTitle"),
            desc: t("prefsDesc"),
            actions: prefsCount > 0 && canEditPrefs ? h("button", {
              type: "button",
              className: "ogis-btn ogis-btn-sm ogis-btn-danger",
              disabled: anyBusy,
              "aria-busy": prefsBusy ? "true" : "false",
              onClick: function () {
                if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(t("confirmClear"))) return;
                prefsAction({ action: "clear" }, t("prefsCleared"));
              }
            }, t("prefsClear")) : null
          },
            h("dl", { className: "ogis-kv" },
              h("dt", null, t("prefsFile")),
              h("dd", { className: "ogis-code" }, prefs.file || t("none")),
              h("dt", null, t("prefsStatus")),
              h("dd", null, prefs.exists ? t("prefsExists") : t("prefsMissing")),
              h("dt", null, t("prefsCount")),
              h("dd", null, format(t("prefsBreakdown"), { total: prefsCount, runtimes: prefsRuntimeKeys.length, tools: prefsToolKeys.length }))
            ),
            prefs.error ? h("div", { className: "ogis-notice ogis-notice-warn" }, prefs.error) : null,
            prefsCount === 0 ? h("p", { className: "ogis-desc" }, t("prefsNone")) : null,
            prefsRuntimeKeys.length > 0 ? h("h5", { className: "ogis-label-text" }, t("prefsRuntimeGroup")) : null,
            prefsRuntimeKeys.map(function (runtime) { return prefsRow(prefs.runtimes[runtime] || {}, "rt-" + runtime, runtime, "runtime", canEditPrefs); }),
            prefsToolKeys.length > 0 ? h("h5", { className: "ogis-label-text" }, t("prefsToolGroup")) : null,
            prefsToolKeys.map(function (library) { return prefsRow(prefs.tools[library] || {}, library, library, "tool", canEditPrefs); })
          ),
          sessionCount > 0 ? h(Section, {
            title: t("prefsSessionTitle"),
            desc: t("prefsSessionDesc"),
            actions: h("div", { className: "ogis-row" },
              h(Chip, { tone: "warn" }, t("prefsSessionChip")),
              canEditPrefs ? h("button", {
                type: "button",
                className: "ogis-btn ogis-btn-sm ogis-btn-danger",
                disabled: anyBusy,
                "aria-busy": prefsBusy ? "true" : "false",
                onClick: function () {
                  if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(t("confirmClear"))) return;
                  prefsAction({ action: "clear" }, t("prefsCleared"));
                }
              }, t("prefsClear")) : null
            )
          },
            sessionRuntimeKeys.length > 0 ? h("h5", { className: "ogis-label-text" }, t("prefsRuntimeGroup")) : null,
            sessionRuntimeKeys.map(function (runtime) { return prefsRow(session.runtimes[runtime] || {}, "session-rt-" + runtime, runtime, "runtime", canEditPrefs); }),
            sessionToolKeys.length > 0 ? h("h5", { className: "ogis-label-text" }, t("prefsToolGroup")) : null,
            sessionToolKeys.map(function (library) { return prefsRow(session.tools[library] || {}, "session-tool-" + library, library, "tool", canEditPrefs); })
          ) : null
        );
      }

      return h("div", { className: "ogis-panel", "data-plugin": PACKAGE_NAME },
        header,
        summaryChips,
        banner,
        tabStrip,
        h("div", { role: "tabpanel", id: "ogis-panel-tab-" + tab, "aria-labelledby": "ogis-tab-" + tab, className: "ogis-tabpanel" }, body),
        h("div", { className: "ogis-row" },
          h("button", { type: "button", className: "ogis-btn ogis-btn-primary", disabled: saveDisabled || !draft, "aria-busy": saving ? "true" : "false", onClick: save }, saving ? t("saving") : t("save"))
        )
      );
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────────────────
    function runEffect(ctx, fn, label) {
      try {
        if (ctx && typeof ctx.effect === "function") return ctx.effect(fn, label);
        return fn();
      } catch (error) {
        logWarn(ctx, (label || "effect") + " failed: " + (error && error.message ? error.message : String(error)));
        return undefined;
      }
    }

    function logWarn(ctx, message) {
      try {
        var logger = ctx && ctx.logger;
        if (logger && typeof logger.warn === "function") logger.warn("[opengis-skill] " + message);
      } catch (_) {}
    }

    function apply(ctx) {
      runEffect(ctx, function () {
        if (typeof document === "undefined" || !document.head || typeof document.createElement !== "function") return function () {};
        var style = null;
        try {
          style = document.createElement("style");
          style.dataset.plugin = PACKAGE_NAME;
          style.dataset.pluginCss = STYLE_ID;
          style.textContent = CSS_TEXT;
          document.head.appendChild(style);
        } catch (error) {
          logWarn(ctx, "style injection failed: " + (error && error.message ? error.message : String(error)));
          return function () {};
        }
        return function () {
          try { if (style && style.parentNode) style.parentNode.removeChild(style); } catch (_) {}
        };
      }, "opengis-skill: styles");

      var slots = null;
      try { slots = ctx && typeof ctx.get === "function" ? ctx.get("slots") : null; } catch (_) { slots = null; }
      if (!slots && ctx && ctx.slots) slots = ctx.slots;
      if (!slots || typeof slots.inject !== "function" || typeof slots.register !== "function") {
        logWarn(ctx, "slots service unavailable; settings panel is not mounted");
        return;
      }

      function PanelComponent(props) {
        return h(Panel, Object.assign({ ctx: ctx }, props));
      }

      runEffect(ctx, function () {
        try {
          return slots.inject("plugins.bundle.config", function () {
            try {
              var dispose = slots.register({ name: "plugins.bundle.config", key: PACKAGE_NAME }, PanelComponent);
              return typeof dispose === "function" ? dispose : function () {};
            } catch (error) {
              logWarn(ctx, "bundle config mount failed: " + (error && error.message ? error.message : String(error)));
              return function () {};
            }
          });
        } catch (error) {
          logWarn(ctx, "bundle config inject failed: " + (error && error.message ? error.message : String(error)));
          return function () {};
        }
      }, "opengis-skill: bundle config");
    }

    return {
      inject: ["slots"],
      apply: apply,
      // Exported for the repository's behavior tests only; the host consumes
      // inject and apply from the module face.
      __test: {
        Panel: Panel,
        detectLang: detectLang,
        parseLines: parseLines,
        parseMap: parseMap,
        formatMap: formatMap,
        buildPatch: buildPatch,
        makeDraft: makeDraft,
        cloneDraft: cloneDraft,
        validateDraft: validateDraft,
        errorMessage: errorMessage,
        ERROR_KEYS: ERROR_KEYS,
        REQUEST_TIMEOUT_MS: REQUEST_TIMEOUT_MS,
        translate: translate,
        request: request,
        STRINGS: STRINGS,
        CSS_TEXT: CSS_TEXT,
        DEFAULT_TAB: DEFAULT_TAB
      }
    };
  }
});
