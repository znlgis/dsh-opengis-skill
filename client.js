/**
 * OpenGIS skill bundle — browser half (DSH Web client module).
 *
 * Registered as the bundle's `./client` export and loaded lazily by the DSH
 * Web client module system. It renders the project's own settings page in the
 * Plugins detail view (`plugins.bundle.config` slot, keyed by the package
 * name) and talks to the Host half in `lib/panel.js` through the same-origin
 * prefix route `/opengis-skill/*`.
 *
 * Scope is deliberately small: only this bundle's configuration is exposed —
 * catalog selection, discovery policy, preferred library order, explicit
 * per-library paths and remembered preferences. No generic form builder, no
 * badge, no polling: the page reloads on demand and after a save (the host
 * reloads the plugin row after an ordinary config field changes).
 *
 * Zero build step: plain ES5-compatible JavaScript with React.createElement
 * from the page's shared module table, following the DSH decoration template.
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

    // ── Localization ─────────────────────────────────────────────────────────────────────
    var STRINGS = {
      zh: {
        title: "OpenGIS 技能包设置",
        subtitle: "配置技能目录、本机工具发现和已记住的偏好。保存后宿主会重新加载插件行。",
        loading: "正在读取设置…",
        loadFailed: "读取设置失败",
        retry: "重试",
        refresh: "重新探测工具",
        refreshing: "正在探测本机工具…",
        refreshDone: "已完成本机工具探测。",
        save: "保存配置",
        saving: "正在保存…",
        saved: "配置已保存，插件正在重新加载；稍后将自动刷新状态。",
        saveFailed: "保存配置失败",
        noEditor: "当前宿主不支持从面板保存配置（缺少 configEditor 或插件入口）；你仍可在 cordis.patch.yml 中手动编辑。",
        stale: "插件重新加载后，本页状态可能短暂过期，请点“重新探测工具”或刷新页面。",
        catalogTitle: "技能目录",
        catalogDesc: "默认展示全部 45 个技能；场景预设与分组会取并集；显式技能列表优先于预设/分组；排除列表最后生效。",
        scenario: "场景预设",
        scenarioDefault: "不限制（全部）",
        groups: "分组",
        skills: "显式技能列表（留空表示不启用）",
        exclude: "排除技能",
        listHint: "每行一个，或用逗号分隔。",
        discoveryTitle: "发现策略与偏好",
        discoveryDesc: "自动发现按 PATH、常见安装目录、Python/Node 绑定与 Docker 探测；显式路径与已记住的偏好始终优先。",
        auto: "启用自动发现",
        extraPaths: "额外搜索路径（每行一个）",
        probeTimeoutMs: "单次探测超时（毫秒）",
        cacheTtlMs: "发现缓存 TTL（毫秒）",
        prefer: "偏好库顺序（每行一个，同分时优先）",
        remember: "允许确认卡片询问是否记住路径",
        toolsTitle: "按库指定路径",
        toolsDesc: "可选。root 是安装根目录（自动查找 bin/root 下的可执行文件）；可执行文件路径精确指定某个命令；env 只注入该工具的探测子进程，凭据类变量会被拒绝。",
        toolsAdd: "添加库",
        toolsNone: "尚未显式配置任何库，当前完全依赖自动发现与已记住的偏好。",
        root: "根目录",
        binaries: "可执行文件路径（每行 名称=路径）",
        env: "环境变量（每行 名称=值）",
        remove: "移除",
        statusTitle: "本机工具状态",
        statusDesc: "最近一次探测结果；缺失项会附已检查位置，可在终端运行 npm run diagnose -- --human 查看完整信息。",
        checkedAt: "最近探测",
        available: "已发现",
        missingCount: "缺失",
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
        prefsTitle: "已记住的偏好",
        prefsDesc: "这些是你在确认卡片中选择“记住”的路径/环境，保存在插件自有文件中，不写入 profile。",
        prefsFile: "偏好文件",
        prefsExists: "文件存在",
        prefsMissing: "尚无偏好文件",
        prefsCount: "已记住库数",
        prefsNone: "尚未记住任何库。",
        prefsClear: "清空全部偏好",
        prefsRemove: "移除",
        prefsCleared: "已清空偏好。",
        prefsRemoved: "已移除偏好：",
        prefsFailed: "偏好操作失败",
        confirmClear: "确定清空所有已记住的偏好？",
        readOnly: "只读",
        editable: "可编辑",
        none: "无",
        close: "关闭",
        errorPrefix: "错误：",
        summaryFound: "已发现工具/运行时",
        summaryMissing: "本机未发现",
        diagnosticProblems: "诊断问题",
        viewCatalog: "配置技能目录",
        viewDiscovery: "配置发现与路径",
        viewStatus: "查看工具状态",
        viewPrefs: "查看偏好",
        sourceLabels: {
          config: "显式配置",
          preference: "已记住偏好",
          path: "PATH",
          "known-dir": "常见安装目录",
          "python-import": "Python 模块",
          "node-dep": "工作区 Node 依赖",
          skill: "随包技能",
          missing: "未找到"
        }
      },
      en: {
        title: "OpenGIS Skills settings",
        subtitle: "Configure the skill catalog, local tool discovery and remembered preferences. Saving reloads the plugin row.",
        loading: "Reading settings…",
        loadFailed: "Failed to read settings",
        retry: "Retry",
        refresh: "Re-detect tools",
        refreshing: "Detecting local tools…",
        refreshDone: "Local tool detection finished.",
        save: "Save configuration",
        saving: "Saving…",
        saved: "Saved. The plugin is reloading; status refreshes shortly.",
        saveFailed: "Failed to save configuration",
        noEditor: "This host cannot save configuration from the panel (configEditor or plugin entry missing); edit cordis.patch.yml manually instead.",
        stale: "State may be briefly stale after reload; press Re-detect tools or refresh the page.",
        catalogTitle: "Skill catalog",
        catalogDesc: "All 45 skills are shown by default; scenario preset and groups union; explicit skill list wins over them; exclude applies last.",
        scenario: "Scenario preset",
        scenarioDefault: "Unrestricted (all)",
        groups: "Groups",
        skills: "Explicit skill list (empty disables it)",
        exclude: "Excluded skills",
        listHint: "One per line, or comma separated.",
        discoveryTitle: "Discovery policy & preference order",
        discoveryDesc: "Auto discovery probes PATH, known install dirs, Python/Node bindings and Docker; explicit paths and remembered preferences always win.",
        auto: "Enable auto discovery",
        extraPaths: "Extra search paths (one per line)",
        probeTimeoutMs: "Per-probe timeout (ms)",
        cacheTtlMs: "Discovery cache TTL (ms)",
        prefer: "Preferred library order (one per line)",
        remember: "Let the confirmation card offer to remember paths",
        toolsTitle: "Per-library paths",
        toolsDesc: "Optional. root is the install root (bin/ and root are scanned); binaries pin exact executable paths; env is injected only into that tool's probe subprocess and credential-like names are rejected.",
        toolsAdd: "Add library",
        toolsNone: "No library is explicitly configured; auto discovery and remembered preferences are used.",
        root: "Root directory",
        binaries: "Executable paths (one Name=Path per line)",
        env: "Environment variables (one Name=Value per line)",
        remove: "Remove",
        statusTitle: "Local tool status",
        statusDesc: "Latest probe result. Missing entries list the checked locations; run npm run diagnose -- --human for full details.",
        checkedAt: "Last probe",
        available: "Found",
        missingCount: "Missing",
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
        prefsTitle: "Remembered preferences",
        prefsDesc: "Paths/environments you chose to remember in a confirmation card. Stored in the plugin's own file, never in the profile.",
        prefsFile: "Preferences file",
        prefsExists: "File exists",
        prefsMissing: "No preferences file yet",
        prefsCount: "Remembered libraries",
        prefsNone: "No library is remembered yet.",
        prefsClear: "Clear all preferences",
        prefsRemove: "Remove",
        prefsCleared: "Preferences cleared.",
        prefsRemoved: "Removed preference: ",
        prefsFailed: "Preference operation failed",
        confirmClear: "Clear all remembered preferences?",
        readOnly: "read-only",
        editable: "editable",
        none: "None",
        close: "Close",
        errorPrefix: "Error: ",
        summaryFound: "Found tools/runtimes",
        summaryMissing: "Not found on this machine",
        diagnosticProblems: "Diagnostic problems",
        viewCatalog: "Configure skill catalog",
        viewDiscovery: "Configure discovery & paths",
        viewStatus: "View tool status",
        viewPrefs: "View preferences",
        sourceLabels: {
          config: "Explicit config",
          preference: "Remembered",
          path: "PATH",
          "known-dir": "Known install dir",
          "python-import": "Python module",
          "node-dep": "Workspace Node dep",
          skill: "Bundled skill",
          missing: "Not found"
        }
      }
    };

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

    // ── HTTP client (same-origin prefix route, cookie-authenticated by the page) ─────────
    function request(path, options) {
      var opts = options || {};
      var method = opts.method || "GET";
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var timer = null;
      if (controller) timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
      var headers = { accept: "application/json" };
      var init = { method: method, credentials: "same-origin", headers: headers, cache: "no-store" };
      if (opts.body !== undefined) {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(opts.body);
      }
      if (controller) init.signal = controller.signal;
      return Promise.resolve()
        .then(function () {
          if (typeof fetch !== "function") throw new Error("fetch is unavailable");
          return fetch(BASE + path, init);
        })
        .then(function (response) {
          if (timer !== null) { clearTimeout(timer); timer = null; }
          return response.text().then(function (text) {
            var payload = null;
            try { payload = text ? JSON.parse(text) : null; } catch (_) { payload = null; }
            if (!response.ok) {
              var message = payload && payload.error && payload.error.message ? payload.error.message : "HTTP " + response.status;
              var error = new Error(message);
              error.code = payload && payload.error && payload.error.code ? payload.error.code : "HTTP_" + response.status;
              error.status = response.status;
              throw error;
            }
            return payload;
          });
        })
        .catch(function (error) {
          if (timer !== null) { clearTimeout(timer); timer = null; }
          throw error;
        });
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
      ".ogis-tool-row{border:1px solid var(--dsw-alias-border-l1,rgba(120,120,140,.2));border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}",
      ".ogis-tool-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px}",
      ".ogis-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;background:var(--dsw-alias-state-success-primary,#1a7f37)}",
      ".ogis-dot-missing{background:var(--dsw-alias-label-tertiary,#9aa0a6)}",
      "@media (max-width:560px){.ogis-panel{padding:12px;border-radius:12px}.ogis-kv{grid-template-columns:1fr;gap:1px 0}}",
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
      return {
        scenario: catalog.scenario || "",
        groups: (catalog.groups || []).join("\n"),
        skills: (catalog.skills || []).join("\n"),
        exclude: (catalog.exclude || []).join("\n"),
        auto: config.discovery ? config.discovery.auto !== false : true,
        extraPaths: config.discovery && Array.isArray(config.discovery.extraPaths) ? config.discovery.extraPaths.join("\n") : "",
        probeTimeoutMs: config.discovery && config.discovery.probeTimeoutMs !== undefined ? String(config.discovery.probeTimeoutMs) : "3000",
        cacheTtlMs: config.discovery && config.discovery.cacheTtlMs !== undefined ? String(config.discovery.cacheTtlMs) : "300000",
        prefer: (config.prefer || []).join("\n"),
        remember: config.remember ? config.remember.enabled !== false : true,
        tools: tools,
        addTool: ""
      };
    }

    function buildPatch(draft) {
      if (!draft) return {};
      var patch = {};
      patch.scenario = draft.scenario ? draft.scenario : null;
      var groups = parseLines(draft.groups);
      patch.groups = groups.length > 0 ? groups : null;
      var skills = parseLines(draft.skills);
      patch.skills = skills.length > 0 ? skills : null;
      var exclude = parseLines(draft.exclude);
      patch.exclude = exclude.length > 0 ? exclude : null;
      var extraPaths = parseLines(draft.extraPaths);
      var probeTimeoutMs = parseInt(draft.probeTimeoutMs, 10);
      var cacheTtlMs = parseInt(draft.cacheTtlMs, 10);
      patch.discovery = {
        auto: draft.auto !== false,
        extraPaths: extraPaths,
        probeTimeoutMs: isNaN(probeTimeoutMs) ? 3000 : probeTimeoutMs,
        cacheTtlMs: isNaN(cacheTtlMs) ? 300000 : cacheTtlMs
      };
      var prefer = parseLines(draft.prefer);
      patch.prefer = prefer;
      patch.remember = { enabled: draft.remember !== false };
      var tools = {};
      var hasTools = false;
      Object.keys(draft.tools || {}).forEach(function (library) {
        var entry = draft.tools[library] || {};
        var out = {};
        var root = String(entry.root || "").trim();
        if (root) out.root = root;
        var binaries = parseMap(entry.binaries);
        if (Object.keys(binaries).length > 0) out.binaries = binaries;
        var env = parseMap(entry.env);
        if (Object.keys(env).length > 0) out.env = env;
        if (Object.keys(out).length > 0) { tools[library] = out; hasTools = true; }
      });
      patch.tools = hasTools ? tools : null;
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
      var tabTuple = useState("catalog");
      var tab = tabTuple[0];
      var setTab = tabTuple[1];
      var noticeTuple = useState(null);
      var notice = noticeTuple[0];
      var setNotice = noticeTuple[1];
      var busyTuple = useState(false);
      var busy = busyTuple[0];
      var setBusy = busyTuple[1];
      var draftTuple = useState(null);
      var draft = draftTuple[0];
      var setDraft = draftTuple[1];
      var mountedRef = React.useRef(true);
      var timerRef = React.useRef(null);

      useEffect(function () {
        mountedRef.current = true;
        return function () {
          mountedRef.current = false;
          if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null; }
        };
      }, []);

      function load() {
        setState(function (prev) { return { loading: true, data: prev.data, error: null }; });
        return request("/state", { method: "GET" }).then(function (data) {
          if (!mountedRef.current) return;
          setState({ loading: false, data: data, error: null });
          setDraft(makeDraft(data));
        }).catch(function (error) {
          if (!mountedRef.current) return;
          setState(function (prev) { return { loading: false, data: prev.data, error: error && error.message ? error.message : String(error) }; });
        });
      }

      useEffect(function () { load(); }, []);

      function updateDraft(patch) {
        setDraft(function (prev) {
          if (!prev) return prev;
          var next = {};
          for (var key in prev) if (Object.prototype.hasOwnProperty.call(prev, key)) next[key] = prev[key];
          for (var changed in patch) if (Object.prototype.hasOwnProperty.call(patch, changed)) next[changed] = patch[changed];
          return next;
        });
      }

      function updateTool(library, patch) {
        setDraft(function (prev) {
          if (!prev) return prev;
          var tools = {};
          for (var key in prev.tools) if (Object.prototype.hasOwnProperty.call(prev.tools, key)) tools[key] = prev.tools[key];
          tools[library] = Object.assign({}, tools[library] || {}, patch);
          return Object.assign({}, prev, { tools: tools });
        });
      }

      function removeTool(library) {
        setDraft(function (prev) {
          if (!prev) return prev;
          var tools = {};
          for (var key in prev.tools) if (Object.prototype.hasOwnProperty.call(prev.tools, key) && key !== library) tools[key] = prev.tools[key];
          return Object.assign({}, prev, { tools: tools });
        });
      }

      function addTool() {
        if (!draft) return;
        var library = String(draft.addTool || "").trim();
        if (!library) return;
        setDraft(function (prev) {
          if (!prev || prev.tools[library]) return prev;
          var tools = Object.assign({}, prev.tools);
          tools[library] = { root: "", binaries: "", env: "" };
          return Object.assign({}, prev, { tools: tools, addTool: "" });
        });
      }

      function save() {
        if (busy || !draft) return;
        var patch = buildPatch(draft);
        setBusy(true);
        setNotice(null);
        request("/config", { method: "POST", body: { patch: patch } }).then(function () {
          if (!mountedRef.current) return;
          setNotice({ tone: "success", text: t("saved") + " " + t("stale") });
          timerRef.current = setTimeout(function () {
            if (!mountedRef.current) return;
            request("/state", { method: "GET" }).then(function (data) {
              if (!mountedRef.current) return;
              setState({ loading: false, data: data, error: null });
              setDraft(makeDraft(data));
            }).catch(function () {});
          }, 2500);
        }).catch(function (error) {
          if (!mountedRef.current) return;
          setNotice({ tone: "error", text: t("saveFailed") + ": " + (error && error.message ? error.message : String(error)) });
        }).then(function () {
          if (mountedRef.current) setBusy(false);
        });
      }

      function refreshTools() {
        if (busy) return;
        setBusy(true);
        setNotice(null);
        request("/refresh", { method: "POST", body: {} }).then(function (data) {
          if (!mountedRef.current) return;
          setState({ loading: false, data: data, error: null });
          setDraft(makeDraft(data));
          setNotice({ tone: "success", text: t("refreshDone") });
        }).catch(function (error) {
          if (!mountedRef.current) return;
          setNotice({ tone: "error", text: (error && error.message ? error.message : String(error)) });
        }).then(function () {
          if (mountedRef.current) setBusy(false);
        });
      }

      function prefsAction(body, successText) {
        if (busy) return;
        setBusy(true);
        setNotice(null);
        request("/preferences", { method: "POST", body: body }).then(function (result) {
          if (!mountedRef.current) return;
          if (result && result.state) {
            setState({ loading: false, data: result.state, error: null });
            setDraft(makeDraft(result.state));
          }
          setNotice({ tone: result && result.warning ? "warn" : "success", text: successText + (result && result.warning ? " " + result.warning : "") });
        }).catch(function (error) {
          if (!mountedRef.current) return;
          setNotice({ tone: "error", text: t("prefsFailed") + ": " + (error && error.message ? error.message : String(error)) });
        }).then(function () {
          if (mountedRef.current) setBusy(false);
        });
      }

      var data = state.data;
      var header = h("div", { className: "ogis-header" },
        h("div", { className: "ogis-header-main" },
          h("h3", { className: "ogis-title" }, t("title")),
          h("p", { className: "ogis-subtitle" }, t("subtitle")),
          data ? h("span", { className: "ogis-meta" }, PACKAGE_NAME + " · v" + String(data.plugin ? data.plugin.version : "?") + " · " + BASE) : null
        ),
        h("div", { className: "ogis-header-actions" },
          h("button", { type: "button", className: "ogis-btn", disabled: busy, onClick: refreshTools }, busy ? t("refreshing") : t("refresh")),
          data && draft ? h("button", { type: "button", className: "ogis-btn ogis-btn-primary", disabled: busy || !(data.editable && data.editable.config), onClick: save, title: data.editable && data.editable.config ? undefined : t("noEditor") }, busy ? t("saving") : t("save")) : null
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

      var editable = data.editable && data.editable.config;
      var toolsById = {};
      (data.tools || []).forEach(function (tool) { toolsById[tool.id] = tool; });
      var foundCount = data.discovery && typeof data.discovery.available === "number" ? data.discovery.available : 0;
      var missingTools = (data.tools || []).filter(function (tool) { return !tool.found; });

      var tabs = [
        { id: "catalog", label: t("catalogTitle") },
        { id: "discovery", label: t("discoveryTitle") },
        { id: "tools", label: t("toolsTitle") },
        { id: "status", label: t("statusTitle") },
        { id: "prefs", label: t("prefsTitle") }
      ];

      var tabStrip = h("div", { className: "ogis-tabs", role: "tablist" }, tabs.map(function (entry) {
        return h("button", {
          key: entry.id,
          type: "button",
          role: "tab",
          className: "ogis-tab",
          "aria-selected": tab === entry.id ? "true" : "false",
          onClick: function () { setTab(entry.id); }
        }, entry.label);
      }));

      var summaryChips = h("div", { className: "ogis-chips" },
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

      var body = null;
      if (tab === "catalog") {
        body = h(Section, { title: t("catalogTitle"), desc: t("catalogDesc") },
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
        );
      } else if (tab === "discovery") {
        body = h(Section, { title: t("discoveryTitle"), desc: t("discoveryDesc") },
          h(CheckRow, { label: t("auto"), checked: draft.auto, disabled: !editable, onChange: function (value) { updateDraft({ auto: value }); } }),
          h("div", { className: "ogis-grid" },
            h(Field, { label: t("extraPaths"), help: t("listHint") },
              h("textarea", { className: "ogis-textarea", rows: 4, value: draft.extraPaths, disabled: !editable, onChange: function (event) { updateDraft({ extraPaths: event.target.value }); } })
            ),
            h(Field, { label: t("prefer"), help: t("listHint") },
              h("textarea", { className: "ogis-textarea", rows: 4, value: draft.prefer, disabled: !editable, onChange: function (event) { updateDraft({ prefer: event.target.value }); } })
            ),
            h(Field, { label: t("probeTimeoutMs") },
              h("input", { className: "ogis-input", type: "number", min: 1, value: draft.probeTimeoutMs, disabled: !editable, onChange: function (event) { updateDraft({ probeTimeoutMs: event.target.value }); } })
            ),
            h(Field, { label: t("cacheTtlMs") },
              h("input", { className: "ogis-input", type: "number", min: 0, value: draft.cacheTtlMs, disabled: !editable, onChange: function (event) { updateDraft({ cacheTtlMs: event.target.value }); } })
            )
          ),
          h(CheckRow, { label: t("remember"), checked: draft.remember, disabled: !editable, onChange: function (value) { updateDraft({ remember: value }); } })
        );
      } else if (tab === "tools") {
        var toolKeys = Object.keys(draft.tools);
        body = h(Section, { title: t("toolsTitle"), desc: t("toolsDesc") },
          toolKeys.length === 0 ? h("p", { className: "ogis-desc" }, t("toolsNone")) : null,
          toolKeys.map(function (library) {
            var entry = draft.tools[library];
            var status = toolsById[library];
            return h("div", { key: library, className: "ogis-tool-row" },
              h("div", { className: "ogis-tool-head" },
                h("strong", { className: "ogis-label-text" }, library + (status && status.label ? " · " + status.label : "")),
                h("div", { className: "ogis-row" },
                  status ? h(Chip, { tone: status.found ? "success" : "" }, status.found ? t("found") : t("missing")) : null,
                  h("button", { type: "button", className: "ogis-btn ogis-btn-sm ogis-btn-danger", disabled: !editable, onClick: function () { removeTool(library); } }, t("remove"))
                )
              ),
              h("div", { className: "ogis-grid" },
                h(Field, { label: t("root") },
                  h("input", { className: "ogis-input", type: "text", value: entry.root, disabled: !editable, onChange: function (event) { updateTool(library, { root: event.target.value }); } })
                ),
                h(Field, { label: t("binaries"), help: "gdalinfo=C:\\OSGeo4W\\bin\\gdalinfo.exe" },
                  h("textarea", { className: "ogis-textarea", rows: 2, value: entry.binaries, disabled: !editable, onChange: function (event) { updateTool(library, { binaries: event.target.value }); } })
                ),
                h(Field, { label: t("env"), help: "GDAL_DATA=C:\\OSGeo4W\\share\\gdal" },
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
            h("button", { type: "button", className: "ogis-btn", disabled: !editable || !draft.addTool, onClick: addTool }, t("toolsAdd"))
          )
        );
      } else if (tab === "status") {
        body = h(Section, {
          title: t("statusTitle"),
          desc: t("statusDesc"),
          actions: h("div", { className: "ogis-chips" },
            h(Chip, {}, t("checkedAt") + ": " + (data.discovery && data.discovery.checkedAt ? data.discovery.checkedAt : t("none")))
          )
        },
          h("div", { className: "ogis-table-wrap" },
            h("table", { className: "ogis-table" },
              h("thead", null,
                h("tr", null,
                  h("th", null, t("libraries")),
                  h("th", null, t("source")),
                  h("th", null, t("rootLabel")),
                  h("th", null, t("binLabel")),
                  h("th", null, t("errorLabel"))
                )
              ),
              h("tbody", null, (data.tools || []).map(function (tool) {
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
                    h("div", { className: "ogis-meta ogis-code" }, tool.id),
                    checked
                  ),
                  h("td", null, t("sourceLabels")[tool.source] || tool.source || t("missing")),
                  h("td", { className: "ogis-code" }, tool.root || t("none")),
                  h("td", { className: "ogis-code" }, binaries.length > 0 ? binaries.join("\n") : (extra.length > 0 ? extra.join("\n") : t("none"))),
                  h("td", null, tool.error || "")
                );
              }))
            )
          )
        );
      } else if (tab === "prefs") {
        var prefs = data.preferences || { tools: {} };
        var prefsKeys = Object.keys(prefs.tools || {});
        body = h(Section, {
          title: t("prefsTitle"),
          desc: t("prefsDesc"),
          actions: prefsKeys.length > 0 && data.editable && data.editable.preferences ? h("button", {
            type: "button",
            className: "ogis-btn ogis-btn-sm ogis-btn-danger",
            disabled: busy,
            onClick: function () {
              if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(t("confirmClear"))) return;
              prefsAction({ action: "clear" }, t("prefsCleared"));
            }
          }, t("prefsClear")) : null
        },
          h("dl", { className: "ogis-kv" },
            h("dt", null, t("prefsFile")),
            h("dd", { className: "ogis-code" }, prefs.file || t("none")),
            h("dt", null, t("prefsExists")),
            h("dd", null, prefs.exists ? t("prefsExists") : t("prefsMissing")),
            h("dt", null, t("prefsCount")),
            h("dd", null, String(prefs.count || 0))
          ),
          prefs.error ? h("div", { className: "ogis-notice ogis-notice-warn" }, prefs.error) : null,
          prefsKeys.length === 0 ? h("p", { className: "ogis-desc" }, t("prefsNone")) : null,
          prefsKeys.map(function (library) {
            var entry = prefs.tools[library] || {};
            var lines = [];
            if (entry.root) lines.push(t("rootLabel") + ": " + entry.root);
            if (entry.binaries) Object.keys(entry.binaries).forEach(function (binary) { lines.push(binary + "=" + entry.binaries[binary]); });
            if (entry.env) Object.keys(entry.env).forEach(function (name) { lines.push(name + "=" + entry.env[name]); });
            return h("div", { key: library, className: "ogis-tool-row" },
              h("div", { className: "ogis-tool-head" },
                h("strong", { className: "ogis-label-text" }, library),
                data.editable && data.editable.preferences ? h("button", {
                  type: "button",
                  className: "ogis-btn ogis-btn-sm ogis-btn-danger",
                  disabled: busy,
                  onClick: function () { prefsAction({ action: "remove", library: library }, t("prefsRemoved") + library); }
                }, t("prefsRemove")) : null
              ),
              h("div", { className: "ogis-stack", style: { gap: 2 } }, lines.map(function (line, index) { return h("span", { key: index, className: "ogis-code" }, line); }))
            );
          })
        );
      }

      return h("div", { className: "ogis-panel", "data-plugin": PACKAGE_NAME },
        header,
        summaryChips,
        banner,
        tabStrip,
        body,
        h("div", { className: "ogis-row" },
          h("button", { type: "button", className: "ogis-btn ogis-btn-primary", disabled: busy || !editable || !draft, onClick: save }, busy ? t("saving") : t("save"))
        )
      );
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────────────────
    function runEffect(ctx, fn, label) {
      if (ctx && typeof ctx.effect === "function") return ctx.effect(fn, label);
      return fn();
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
      __test: { Panel: Panel, detectLang: detectLang, parseLines: parseLines, parseMap: parseMap, formatMap: formatMap, buildPatch: buildPatch, makeDraft: makeDraft, translate: translate }
    };
  }
});
