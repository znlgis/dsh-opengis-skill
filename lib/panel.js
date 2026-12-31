/**
 * Native settings panel backend for the OpenGIS skill bundle.
 *
 * The bundle ships a small browser module (client.js) that renders the
 * project's own settings page inside the DSH Plugins detail view. This module
 * is the Host half of that page:
 *
 * - it reads the current state (catalog selection, runtime/tool/discovery
 *   config, runtime-first discovery results, grouped categories, service
 *   images and remembered preferences) without writing anything;
 * - it refreshes discovery on demand;
 * - it saves the editable plugin config fields through DSH's configEditor
 *   service, which validates and writes the active profile patch and then
 *   reloads the plugin row (ordinary fields keep the host's normal lifecycle);
 * - it removes or clears remembered preferences (runtime-level or per-library)
 *   through the plugin's own preference store.
 *
 * Routes are registered under a same-origin prefix (/opengis-skill) with
 * auth: "required" when the host exposes the webServer service. A host without
 * that service (headless, older DSH) simply skips the routes; the skill
 * provider, opengis_decide and diagnose() are unaffected.
 *
 * @module @dsh-gis/dsh-opengis-skill/panel
 */

import { readFileSync } from "node:fs";
import { CONFIG_FIELDS, EXTRA_TOOL_IDS, normalizeConfig } from "./config.js";
import { isSensitiveEnv, readPreferencesReadOnly, sanitizeEnv } from "./prefs.js";
import { GROUP_DESCRIPTIONS, GROUP_IDS, SCENARIO_IDS } from "./taxonomy.js";
import { LIBRARIES, RECIPES, libraryIds, recipesOfLibrary, resolveLibraryName } from "./recipes.js";
import { CATEGORIES, RUNTIME_IDS, RUNTIME_KINDS, categoryOfLibrary, categoryOfRuntime, librariesOfRuntime, resolveRuntimeName, runtimeIds, runtimeLabel, runtimesOfLibrary } from "./runtimes.js";

/** HTTP prefix of the panel API; the browser module calls the same prefix. */
export const ROUTE_PREFIX = "/opengis-skill";

/** Bundle package name; the client registers its slot under this key. */
export const PANEL_PACKAGE_NAME = "@dsh-gis/dsh-opengis-skill";

/** Request body limit in bytes. */
const MAX_BODY_BYTES = 256 * 1024;

/** Refresh takes no meaningful body; keep it tiny. */
const REFRESH_BODY_BYTES = 16 * 1024;

/** Custom request header the browser module sends on every POST. */
const PANEL_HEADER = "x-opengis-panel";

/** Keys that must never be used as config map keys (prototype pollution guard). */
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Error codes raised by this module; used to decide what gets logged. */
const PANEL_ERROR_CODES = new Set([
	"BAD_JSON",
	"BAD_REQUEST",
	"BODY_TOO_LARGE",
	"CONFIG_REJECTED",
	"CONFIG_UNAVAILABLE",
	"CROSS_ORIGIN",
	"CSRF_REJECTED",
	"EMPTY_PATCH",
	"ENV_REJECTED",
	"METHOD_NOT_ALLOWED",
	"NOT_FOUND",
	"PREFERENCE_NOT_FOUND",
	"PREFERENCES_UNAVAILABLE",
	"RUNTIME_UNAVAILABLE",
	"UNKNOWN_CONFIG_FIELD",
	"UNSUPPORTED_MEDIA_TYPE"
]);

/** Report whether a value is a plain object (not null, not an array). */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Build one HTTP-facing error carrying a status and stable code. */
function panelError(status, code, message) {
	const error = new Error(message);
	error.status = status;
	error.code = code;
	return error;
}

/** Read one optional service from a Cordis-like context without throwing. */
function serviceOf(ctx, name) {
	if (!ctx || typeof ctx !== "object") return undefined;
	try {
		if (typeof ctx.get === "function") {
			const value = ctx.get(name);
			if (value !== undefined && value !== null) return value;
		}
	} catch {
		// A probing get() failure simply means the service is unavailable here.
	}
	try {
		return ctx[name];
	} catch {
		return undefined;
	}
}

/** Resolve the config editor and the plugin's loader entry for one request. */
function currentEditor(options) {
	if (typeof options.getConfigEditor === "function") {
		try {
			const value = options.getConfigEditor();
			if (isRecord(value)) return { editor: value.editor, entry: value.entry };
		} catch {
			// Fall through to the static options below.
		}
	}
	return { editor: options.editor, entry: options.entry };
}

/** Cached package.json version read by resolveVersion(). */
let cachedPackageVersion;

/**
 * Resolve the package version for the state header.
 *
 * An explicit override always wins; otherwise package.json is read once and
 * cached so repeated state requests do not touch the filesystem.
 *
 * @param override - optional explicit version (tests / hosts).
 * @returns the version string.
 */
function resolveVersion(override) {
	if (typeof override === "string" && override.trim().length > 0) return override.trim();
	if (typeof cachedPackageVersion === "string") return cachedPackageVersion;
	let version = "0.0.0";
	try {
		const parsed = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		if (typeof parsed?.version === "string" && parsed.version.length > 0) version = parsed.version;
	} catch {
		// A missing or malformed package.json only degrades the version label.
	}
	cachedPackageVersion = version;
	return version;
}

/**
 * Redact credential-looking values in one env map while preserving key names.
 *
 * @param env - candidate env map.
 * @returns { env, redacted } with sensitive values replaced by "***".
 */
function redactEnvMap(env) {
	const out = {};
	let redacted = false;
	if (isRecord(env)) {
		for (const [name, value] of Object.entries(env)) {
			if (typeof value === "string" && isSensitiveEnv(name, value)) {
				out[name] = "***";
				redacted = true;
			} else {
				out[name] = value;
			}
		}
	}
	return { env: out, redacted };
}

/**
 * Redact env maps inside a keyed object of tool/runtime config entries.
 *
 * @param entries - map of library/runtime id to entry (string or object).
 * @returns { value, redacted, perKey } where perKey marks entries that were redacted.
 */
function redactEnvEntries(entries) {
	const out = {};
	const perKey = {};
	let redacted = false;
	if (isRecord(entries)) {
		for (const [key, entry] of Object.entries(entries)) {
			if (isRecord(entry) && isRecord(entry.env)) {
				const result = redactEnvMap(entry.env);
				if (result.redacted) {
					redacted = true;
					perKey[key] = true;
				}
				out[key] = { ...entry, env: result.env };
			} else {
				out[key] = entry;
			}
		}
	}
	return { value: out, redacted, perKey };
}

/** Read a Map-like or plain-object overlay container. */
function overlayEntries(container) {
	if (!container || typeof container !== "object") return [];
	if (typeof container.entries === "function" && typeof container.get === "function") {
		try {
			return [...container.entries()];
		} catch {
			return [];
		}
	}
	return Object.entries(container);
}

/** Snapshot the runtime's in-memory session preference overlay. */
function sessionOverlay(runtime) {
	const tools = {};
	const runtimes = {};
	for (const [key, value] of overlayEntries(runtime?.sessionPrefs)) tools[key] = value;
	for (const [key, value] of overlayEntries(runtime?.sessionRuntimes)) runtimes[key] = value;
	return { tools, runtimes };
}

/** Delete one key from a Map-like or plain-object overlay container. */
function deleteOverlayKey(container, key) {
	if (!container || typeof container !== "object") return;
	if (typeof container.delete === "function") container.delete(key);
	else delete container[key];
}

/** Clear one Map-like or plain-object overlay container. */
function clearOverlay(container) {
	if (!container || typeof container !== "object") return;
	if (typeof container.clear === "function") container.clear();
	else for (const key of Object.keys(container)) delete container[key];
}

/** Describe one error without leaking anything beyond its message. */
function describeError(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Clear the runtime's session-only preference overlay.
 *
 * Prefers runtime.clearSessionOverrides() when the runtime exposes it and
 * defensively removes the corresponding keys from sessionPrefs/sessionRuntimes
 * so discovery re-reads without the old path even if the helper is absent.
 *
 * @param runtime - plugin runtime.
 * @param target - optional { kind: "runtime" | "tool", id } for one entry; omit to clear all.
 * @returns a warning string when cleanup partially failed, otherwise null.
 */
function clearSessionOverlay(runtime, target) {
	const warnings = [];
	const clearAll = target === undefined;
	const hasMaps = runtime?.sessionPrefs !== undefined || runtime?.sessionRuntimes !== undefined;
	const clearFn = typeof runtime?.clearSessionOverrides === "function" ? runtime.clearSessionOverrides : undefined;
	if (clearFn !== undefined && (clearAll || !hasMaps)) {
		try {
			clearFn.call(runtime);
		} catch (error) {
			warnings.push("clearing session overrides failed: " + describeError(error));
		}
	}
	try {
		if (clearAll) {
			clearOverlay(runtime?.sessionPrefs);
			clearOverlay(runtime?.sessionRuntimes);
		} else if (target.kind === "runtime") {
			deleteOverlayKey(runtime?.sessionRuntimes, target.id);
		} else if (target.kind === "tool") {
			deleteOverlayKey(runtime?.sessionPrefs, target.id);
		}
	} catch (error) {
		warnings.push("clearing session overrides failed: " + describeError(error));
	}
	return warnings.length > 0 ? warnings.join("; ") : null;
}

/** Read one field from an unknown thrown value without letting a hostile getter escape. */
function readErrorField(error, field) {
	try {
		if (error !== null && typeof error === "object") return error[field];
	} catch {
		return undefined;
	}
	return undefined;
}


/** Normalize an error status to a valid 4xx/5xx HTTP status. */
function normalizeErrorStatus(status) {
	try {
		if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599) return status;
	} catch {
		// A hostile status getter is just an invalid status.
	}
	return 500;
}

/** Read one request header as a string. */
function headerValue(req, name) {
	const headers = isRecord(req?.headers) ? req.headers : {};
	const value = headers[name] ?? headers[name.toLowerCase()];
	if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : undefined;
	return typeof value === "string" ? value : undefined;
}

/**
 * Enforce the POST security guard: JSON content type, same-origin metadata and
 * the custom panel header. Cross-site HTML forms cannot set either header and
 * browsers label cross-origin fetch with a non-same-origin Origin/Sec-Fetch-Site.
 *
 * @param req - incoming request.
 */
function checkPostGuard(req) {
	const contentType = headerValue(req, "content-type");
	const mediaType = typeof contentType === "string" ? contentType.split(";")[0].trim().toLowerCase() : "";
	if (mediaType !== "application/json") throw panelError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type 必须是 application/json");
	const host = headerValue(req, "host");
	const expectedHost = typeof host === "string" ? host.trim().toLowerCase() : "";
	const origin = headerValue(req, "origin");
	if (typeof origin === "string" && origin.trim().length > 0) {
		const trimmed = origin.trim();
		let originHost = null;
		try {
			const parsed = new URL(trimmed);
			if (parsed.protocol === "http:" || parsed.protocol === "https:") originHost = parsed.host.toLowerCase();
		} catch {
			originHost = null;
		}
		if (originHost === null || expectedHost.length === 0 || originHost !== expectedHost) {
			throw panelError(403, "CROSS_ORIGIN", "拒绝跨站请求");
		}
	}
	const fetchSite = headerValue(req, "sec-fetch-site");
	if (typeof fetchSite === "string" && fetchSite.trim().length > 0) {
		const site = fetchSite.trim().toLowerCase();
		if (site !== "same-origin" && site !== "none") throw panelError(403, "CROSS_ORIGIN", "拒绝跨站请求");
	}
	if (headerValue(req, PANEL_HEADER) !== "1") throw panelError(403, "CSRF_REJECTED", "缺少面板请求头 x-opengis-panel");
}

/** Read a declared Content-Length as a non-negative integer, or null. */
function declaredContentLength(req) {
	const raw = headerValue(req, "content-length");
	if (typeof raw !== "string" || !/^\d+$/u.test(raw.trim())) return null;
	const parsed = Number(raw.trim());
	return Number.isSafeInteger(parsed) ? parsed : null;
}

/** Stop reading a request stream without throwing. */
function destroyRequest(req) {
	try {
		if (req && typeof req.destroy === "function") req.destroy();
	} catch {
		// A request that refuses to be destroyed is still handled by the size error.
	}
}

/** Stop writing a response without throwing. */
function destroyResponse(res) {
	try {
		if (res && res.destroyed !== true && typeof res.destroy === "function") res.destroy();
	} catch {
		// Nothing left to do for a broken response.
	}
}

/** Redact credential-looking fragments from a log message. */
function redactLogText(text) {
	return String(text)
		.replace(/(https?:\/\/[^\s/:@]+):[^\s/:@]+@/giu, "$1:***@")
		.replace(/\b(?:gh[pousr]_[a-z0-9]{10,}|github_pat_[a-z0-9_]{10,}|sk-[a-z0-9]{10,}|akia[0-9a-z]{12,})\b/giu, "***")
		.replace(/((?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic|digest)?\s*)[^\s,;]+/giu, "$1***")
		.replace(/((?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth)\s*[=:]\s*)[^\s,;&]+/giu, "$1***");
}

/** Log one unexpected panel failure without leaking request data or secrets. */
function logPanelFailure(options, error, info) {
	try {
		const logger = options?.logger;
		if (!logger || typeof logger.warn !== "function") return;
		const code = info?.code ?? "INTERNAL_ERROR";
		if (PANEL_ERROR_CODES.has(code)) return;
		let detail = "";
		if (error instanceof Error && typeof error.message === "string" && error.message.length > 0) detail = ": " + redactLogText(error.message).slice(0, 300);
		else if (typeof error === "string" && error.length > 0) detail = ": " + redactLogText(error).slice(0, 300);
		logger.warn("opengis-skill: panel request failed (" + info.method + " " + info.pathname + ") " + code + " [status " + info.status + "]" + detail);
	} catch {
		// Logging must never break the response path.
	}
}

/** Read one raw string array field from the raw plugin config. */
function rawStrings(raw, key) {
	const value = raw[key];
	if (!Array.isArray(value)) return [];
	return value.filter((entry) => typeof entry === "string");
}

/** Count the skills covered by one runtime (directly plus shared bundles). */
function skillsOfRuntime(runtime) {
	const libraries = librariesOfRuntime(runtime);
	let count = 0;
	for (const library of libraries) {
		count += LIBRARIES[library]?.skills?.length ?? 0;
	}
	return count;
}

/** Count the skills covered by one library. */
function skillsOfLibrary(library) {
	return LIBRARIES[library]?.skills?.length ?? 0;
}

/** Primary runtime of one library, or null for the index skill. */
function runtimeOf(library) {
	return runtimesOfLibrary(library)[0] ?? null;
}

/**
 * Build compact runtime records for the panel state.
 *
 * When the snapshot carries no "runtimes" map (older fixtures or a partial
 * snapshot), entries are synthesized from the configured paths and the
 * library records so the panel degrades to the library view instead of
 * showing an empty runtime tab.
 *
 * @param snapshot - discovery snapshot.
 * @param config - normalized config (env already redacted for output).
 * @param redactedRuntimeEnv - optional map of runtime ids whose env was redacted.
 * @returns the runtime array in panel order.
 */
function panelRuntimes(snapshot, config, redactedRuntimeEnv = {}) {
	const records = isRecord(snapshot?.runtimes) ? snapshot.runtimes : {};
	const tools = isRecord(snapshot?.tools) ? snapshot.tools : {};
	return runtimeIds().map((id) => {
		const record = isRecord(records[id]) ? records[id] : undefined;
		const covered = librariesOfRuntime(id);
		const configured = isRecord(config.runtimes) && isRecord(config.runtimes[id]) ? config.runtimes[id] : null;
		if (record !== undefined) {
			return {
				id,
				label: record.label ?? runtimeLabel(id),
				kind: record.kind ?? RUNTIME_KINDS[id] ?? "standalone",
				category: categoryOfRuntime(id),
				found: record.found === true,
				source: record.source ?? "missing",
				path: record.path ?? null,
				executable: record.executable ?? null,
				root: record.root ?? null,
				prefix: record.prefix ?? null,
				workdir: record.workdir ?? null,
				version: record.version ?? null,
				libraries: [...(record.libraries ?? [])],
				covers: [...(record.covers ?? covered)],
				skills: skillsOfRuntime(id),
				checked: [...(record.checked ?? [])],
				error: record.error ?? null,
				configured,
				redactedEnv: redactedRuntimeEnv[id] === true
			};
		}
		const foundLibraries = covered.filter((library) => tools[library]?.found === true);
		const first = foundLibraries[0];
		const firstRecord = first === undefined ? undefined : tools[first];
		return {
			id,
			label: runtimeLabel(id),
			kind: RUNTIME_KINDS[id] ?? "standalone",
			category: categoryOfRuntime(id),
			found: foundLibraries.length > 0,
			source: firstRecord?.source ?? (configured?.path !== undefined ? "config" : "missing"),
			path: configured?.path ?? firstRecord?.root ?? null,
			executable: firstRecord?.executable ?? null,
			root: firstRecord?.root ?? null,
			prefix: null,
			workdir: id === "node" ? (configured?.path ?? null) : null,
			version: null,
			libraries: [...covered],
			covers: [...covered],
			skills: skillsOfRuntime(id),
			checked: [],
			error: null,
			configured,
			redactedEnv: redactedRuntimeEnv[id] === true
		};
	});
}

/**
 * Build the grouped category view: runtime rows plus the libraries in each.
 *
 * @param runtimes - panelRuntimes() result.
 * @param tools - panel tool rows.
 * @returns the category groups in CATEGORIES order.
 */
function panelCategories(runtimes, tools) {
	const runtimeById = Object.fromEntries(runtimes.map((runtime) => [runtime.id, runtime]));
	const toolById = Object.fromEntries(tools.map((tool) => [tool.id, tool]));
	return CATEGORIES.map((category) => {
		const runtimeEntries = RUNTIME_IDS.filter((id) => categoryOfRuntime(id) === category.id)
			.map((id) => runtimeById[id])
			.filter((entry) => entry !== undefined);
		const libraryEntries = Object.keys(LIBRARIES)
			.filter((library) => categoryOfLibrary(library) === category.id && (category.id === "index" || (toolById[library]?.runtime ?? null) !== null))
			.map((library) => toolById[library])
			.filter((entry) => entry !== undefined);
		return {
			id: category.id,
			label: category.label,
			description: category.description,
			runtimes: runtimeEntries,
			libraries: libraryEntries,
			skills: runtimeEntries.reduce((total, entry) => total + entry.skills, 0) + (category.id === "index" ? (LIBRARIES["opengis-all"]?.skills?.length ?? 0) : 0),
			found: runtimeEntries.some((entry) => entry.found) || libraryEntries.some((entry) => entry.found)
		};
	});
}

/**
 * Build the service & image status view: Docker plus one row per service skill.
 *
 * Only status is reported; nothing is pulled or started.
 *
 * @param tools - panel tool rows.
 * @param runtimes - panel runtimes.
 * @returns { docker, services }.
 */
function panelServices(tools, runtimes) {
	const toolById = Object.fromEntries(tools.map((tool) => [tool.id, tool]));
	const docker = runtimes.find((runtime) => runtime.id === "docker") ?? null;
	const services = [];
	for (const recipe of Object.values(RECIPES)) {
		if (recipe.kind !== "service") continue;
		const record = toolById[recipe.library];
		const images = (recipe.images ?? []).map((image) => {
			const entry = record?.images?.[image];
			return { image, present: entry?.present === true, id: entry?.id ?? null };
		});
		services.push({
			skill: recipe.skill,
			library: recipe.library,
			label: LIBRARIES[recipe.library]?.label ?? recipe.library,
			images,
			shared: recipesOfLibrary(recipe.library).filter((entry) => entry.kind === "service").map((entry) => entry.skill),
			found: record?.found === true,
			source: record?.source ?? "missing"
		});
	}
	return { docker, services };
}

/**
 * Build the JSON-serializable state the browser panel renders.
 *
 * The read path is side-effect free: discovery may populate its in-memory
 * cache, but preferences are read through the read-only reader so a corrupt
 * file is reported rather than backed up by a GET request.
 *
 * @param options - { runtime, rawConfig, skills, getConfigEditor? | editor/entry, version?, io? }.
 * @returns the panel state object.
 */
export function buildPanelState(options = {}) {
	const runtime = options.runtime;
	if (!isRecord(runtime)) throw panelError(500, "RUNTIME_UNAVAILABLE", "插件运行时不可用");
	const raw = isRecord(options.rawConfig) ? options.rawConfig : {};
	const skills = Array.isArray(options.skills) ? options.skills : [];
	const config = isRecord(runtime.config) ? runtime.config : normalizeConfig(undefined);
	const snapshot = options.snapshot !== undefined
		? isRecord(options.snapshot) ? options.snapshot : { tools: {}, runtimes: {} }
		: runtime.discovery?.discover?.({ refresh: false })?.snapshot ?? { tools: {}, runtimes: {} };
	const redactedRuntimes = redactEnvEntries(config.runtimes);
	const redactedTools = redactEnvEntries(config.tools);
	const configRedacted = redactedRuntimes.redacted || redactedTools.redacted;
	const redactedConfig = { ...config, runtimes: redactedRuntimes.value, tools: redactedTools.value };
	const snapshotTools = isRecord(snapshot.tools) ? snapshot.tools : {};
	const tools = Object.entries(snapshotTools)
		.map(([library, record]) => {
			const envResult = redactEnvMap(record?.env ?? {});
			return {
				id: library,
				label: LIBRARIES[library]?.label ?? library,
				runtime: record?.runtime ?? runtimeOf(library),
				found: record?.found === true,
				source: record?.source ?? "missing",
				root: record?.root ?? null,
				executable: record?.executable ?? null,
				binaries: Object.fromEntries(Object.entries(record?.binaries ?? {}).map(([binary, info]) => [binary, { path: info.path, version: info.version ?? null }])),
				python: record?.python ?? null,
				node: record?.node ?? null,
				images: record?.images ?? {},
				env: envResult.env,
				redactedEnv: envResult.redacted,
				checked: [...(record?.checked ?? [])],
				error: record?.error ?? null,
				skills: skillsOfLibrary(library)
			};
		})
		.sort((left, right) => Number(right.found) - Number(left.found) || left.id.localeCompare(right.id));
	const runtimes = panelRuntimes(snapshot, redactedConfig, redactedRuntimes.perKey);
	const categories = panelCategories(runtimes, tools);
	const services = panelServices(tools, runtimes);
	const prefsFile = typeof runtime.prefs?.file === "string" && runtime.prefs.file.length > 0 ? runtime.prefs.file : null;
	let prefsRead;
	if (isRecord(options.preferencesDoc)) {
		prefsRead = { doc: options.preferencesDoc, exists: options.preferencesExists === true, error: null };
	} else if (prefsFile !== null) {
		prefsRead = readPreferencesReadOnly(prefsFile, options.io ?? {});
	} else {
		const doc = typeof runtime.prefs?.read === "function" ? runtime.prefs.read() : { schemaVersion: 2, tools: {}, runtimes: {} };
		prefsRead = { doc: isRecord(doc) ? doc : { tools: {}, runtimes: {} }, exists: false, error: null };
	}
	const prefsToolsSource = isRecord(prefsRead.doc?.tools) ? prefsRead.doc.tools : {};
	const prefsRuntimesSource = isRecord(prefsRead.doc?.runtimes) ? prefsRead.doc.runtimes : {};
	const prefsToolsRedacted = redactEnvEntries(prefsToolsSource);
	const prefsRuntimesRedacted = redactEnvEntries(prefsRuntimesSource);
	const overlay = sessionOverlay(runtime);
	const overlayToolsRedacted = redactEnvEntries(overlay.tools);
	const overlayRuntimesRedacted = redactEnvEntries(overlay.runtimes);
	const overlayToolCount = Object.keys(overlay.tools).length;
	const overlayRuntimeCount = Object.keys(overlay.runtimes).length;
	const overlayCount = overlayToolCount + overlayRuntimeCount;
	const { editor, entry } = currentEditor(options);
	const configEditable = Boolean(editor !== undefined && editor !== null && typeof editor.edit === "function" && entry !== undefined && entry !== null);
	const preferencesEditable = Boolean(runtime.prefs !== undefined && runtime.prefs !== null && typeof runtime.prefs.clear === "function" && (typeof runtime.prefs.saveTools === "function" || typeof runtime.prefs.saveRuntimes === "function"));
	const libraries = [...libraryIds().map((id) => ({ id, label: LIBRARIES[id]?.label ?? id, runtime: runtimeOf(id) })), ...EXTRA_TOOL_IDS.map((id) => ({ id, label: id === "docker" ? "Docker" : id, runtime: id }))];
	const sources = {};
	for (const tool of tools) sources[tool.source] = (sources[tool.source] ?? 0) + 1;
	const runtimeSources = {};
	for (const entryRuntime of runtimes) runtimeSources[entryRuntime.source] = (runtimeSources[entryRuntime.source] ?? 0) + 1;
	const state = {
		ok: true,
		plugin: { name: PANEL_PACKAGE_NAME, version: resolveVersion(options.version), routePrefix: ROUTE_PREFIX },
		catalog: {
			scenario: typeof raw.scenario === "string" ? raw.scenario : null,
			groups: rawStrings(raw, "groups"),
			skills: rawStrings(raw, "skills"),
			exclude: rawStrings(raw, "exclude"),
			total: skills.length,
			visible: Array.isArray(runtime.visibleSkills) ? runtime.visibleSkills.length : null
		},
		options: {
			scenarios: [...SCENARIO_IDS],
			groups: [...GROUP_IDS],
			groupDescriptions: { ...GROUP_DESCRIPTIONS },
			libraries,
			runtimes: RUNTIME_IDS.map((id) => ({ id, label: runtimeLabel(id), kind: RUNTIME_KINDS[id] ?? "standalone", category: categoryOfRuntime(id), skills: skillsOfRuntime(id), libraries: librariesOfRuntime(id) })),
			categories: CATEGORIES.map((category) => ({ id: category.id, label: category.label })),
			skills: skills.map((skill) => (typeof skill === "string" ? skill : skill?.name)).filter((name) => typeof name === "string")
		},
		config: {
			runtimes: redactedRuntimes.value,
			tools: redactedTools.value,
			discovery: isRecord(config.discovery) ? config.discovery : {},
			prefer: Array.isArray(config.prefer) ? config.prefer : [],
			remember: isRecord(config.remember) ? config.remember : { enabled: true },
			error: typeof runtime.configError === "string" ? runtime.configError : null,
			redactedEnv: configRedacted
		},
		discovery: {
			checkedAt: snapshot.checkedAt ?? null,
			auto: config.discovery?.auto !== false,
			extraPaths: Array.isArray(config.discovery?.extraPaths) ? [...config.discovery.extraPaths] : [],
			probeTimeoutMs: config.discovery?.probeTimeoutMs ?? null,
			cacheTtlMs: config.discovery?.cacheTtlMs ?? null,
			available: tools.filter((tool) => tool.found).length,
			runtimesAvailable: runtimes.filter((entryRuntime) => entryRuntime.found).length,
			sources,
			runtimeSources
		},
		runtimes,
		categories,
		services,
		tools,
		preferences: {
			file: prefsFile,
			exists: prefsRead.exists === true,
			error: prefsRead.error ?? null,
			runtimes: prefsRuntimesRedacted.value,
			tools: prefsToolsRedacted.value,
			count: Object.keys(prefsToolsSource).length + Object.keys(prefsRuntimesSource).length,
			runtimeCount: Object.keys(prefsRuntimesSource).length,
			toolCount: Object.keys(prefsToolsSource).length,
			redactedEnv: prefsToolsRedacted.redacted || prefsRuntimesRedacted.redacted
		},
		editable: {
			config: configEditable,
			preferences: preferencesEditable,
			reason: configEditable ? null : "当前宿主未提供 configEditor 或插件入口，无法从面板保存配置。",
			reasonCode: configEditable ? null : "NO_EDITOR"
		}
	};
	if (overlayCount > 0) {
		state.sessionPreferences = {
			runtimes: overlayRuntimesRedacted.value,
			tools: overlayToolsRedacted.value,
			count: overlayCount,
			runtimeCount: overlayRuntimeCount,
			toolCount: overlayToolCount,
			redactedEnv: overlayToolsRedacted.redacted || overlayRuntimesRedacted.redacted
		};
	}
	return state;
}
/**
 * Reject keys that would mutate object prototypes when used as config map keys.
 *
 * @param kind - "tools" or "runtimes" (used in the error message).
 * @param key - candidate map key.
 */
function assertSafeConfigKey(kind, key) {
	if (!DANGEROUS_KEYS.has(key)) return;
	throw panelError(400, "UNKNOWN_CONFIG_FIELD", (kind === "tools" ? "未知的库/工具：" : "未知的运行时：") + key);
}

/**
 * Collect rejected env names: credential-like values plus unsafe object keys.
 *
 * @param entry - config entry carrying an optional env map.
 * @returns the rejected variable names.
 */
function rejectedEnvNames(entry) {
	if (!isRecord(entry) || !isRecord(entry.env)) return [];
	const unsafe = Object.keys(entry.env).filter((name) => DANGEROUS_KEYS.has(name));
	const { rejected } = sanitizeEnv(entry.env);
	return [...new Set([...unsafe, ...rejected])];
}

/**
 * Validate the client patch shape and reject credential-looking env vars in
 * both per-library overrides and runtime entries. tools/runtimes keys are
 * validated (unknown keys are rejected by normalizeConfig after merging, while
 * prototype-polluting keys are rejected here before any merge touches them).
 *
 * @param patch - the raw "patch" value from the POST /config body.
 * @returns the whitelisted patch object.
 */
function checkConfigPatch(patch) {
	if (!isRecord(patch)) throw panelError(400, "BAD_REQUEST", "patch 必须是对象");
	const keys = Object.keys(patch);
	if (keys.length === 0) throw panelError(400, "EMPTY_PATCH", "没有可保存的配置字段");
	const clean = {};
	for (const key of keys) {
		if (!CONFIG_FIELDS.includes(key)) throw panelError(400, "UNKNOWN_CONFIG_FIELD", "未知配置字段：" + key);
		clean[key] = patch[key];
	}
	if (Object.hasOwn(clean, "tools") && isRecord(clean.tools)) {
		for (const [library, entry] of Object.entries(clean.tools)) {
			assertSafeConfigKey("tools", library);
			const rejected = rejectedEnvNames(entry);
			if (rejected.length > 0) throw panelError(400, "ENV_REJECTED", "工具 " + library + " 的环境变量被拒绝（疑似凭据或名称不合法）：" + rejected.join(", "));
		}
	}
	if (Object.hasOwn(clean, "runtimes") && isRecord(clean.runtimes)) {
		const seen = new Map();
		for (const [name, entry] of Object.entries(clean.runtimes)) {
			assertSafeConfigKey("runtimes", name);
			const canonical = resolveRuntimeName(name) ?? name;
			if (seen.has(canonical)) {
				throw panelError(400, "CONFIG_REJECTED", 'opengis-skill: plugin config field "runtimes" configures the runtime "' + canonical + '" more than once (duplicate alias "' + name + '")');
			}
			seen.set(canonical, name);
			const rejected = rejectedEnvNames(entry);
			if (rejected.length > 0) throw panelError(400, "ENV_REJECTED", "运行时 " + name + " 的环境变量被拒绝（疑似凭据或名称不合法）：" + rejected.join(", "));
		}
	}
	return clean;
}

/** Drop entries of a keyed object whose values are empty objects (prototype-safe). */
function dropEmptyEntries(value) {
	const out = {};
	for (const [key, entry] of Object.entries(value)) {
		if (DANGEROUS_KEYS.has(key)) continue;
		if (isRecord(entry) && Object.keys(entry).length === 0) continue;
		Object.defineProperty(out, key, { value: entry, enumerable: true, writable: true, configurable: true });
	}
	return out;
}

/** Copy one keyed object without inheriting prototype keys. */
function safeCloneMap(value) {
	const out = {};
	if (!isRecord(value)) return out;
	for (const [key, entry] of Object.entries(value)) {
		if (DANGEROUS_KEYS.has(key)) continue;
		Object.defineProperty(out, key, { value: entry, enumerable: true, writable: true, configurable: true });
	}
	return out;
}

/** Merge one tools patch into the current tools map (key-level minimal patch). */
function mergeToolsPatch(baseValue, patchValue) {
	const out = safeCloneMap(baseValue);
	for (const [library, entry] of Object.entries(patchValue)) {
		if (entry === null || entry === undefined) {
			delete out[library];
			continue;
		}
		if (!isRecord(entry)) {
			out[library] = entry;
			continue;
		}
		if (Object.keys(entry).length === 0) {
			delete out[library];
			continue;
		}
		const merged = isRecord(out[library]) ? { ...out[library] } : {};
		for (const [field, value] of Object.entries(entry)) {
			if (value === null || value === undefined) delete merged[field];
			else merged[field] = value;
		}
		if (Object.keys(merged).length === 0) delete out[library];
		else out[library] = merged;
	}
	return dropEmptyEntries(out);
}

/** Merge one runtimes patch into the current runtimes map (key-level minimal patch). */
function mergeRuntimesPatch(baseValue, patchValue) {
	const out = safeCloneMap(baseValue);
	const keysOfRuntime = (canonical) => Object.keys(out).filter((key) => (resolveRuntimeName(key) ?? key) === canonical);
	for (const [key, entry] of Object.entries(patchValue)) {
		const canonical = resolveRuntimeName(key) ?? key;
		const existingKeys = keysOfRuntime(canonical);
		if (entry === null || entry === undefined) {
			for (const candidate of new Set([key, ...existingKeys])) delete out[candidate];
			continue;
		}
		if (typeof entry === "string") {
			for (const candidate of existingKeys) if (candidate !== key) delete out[candidate];
			out[key] = entry;
			continue;
		}
		if (!isRecord(entry)) {
			out[key] = entry;
			continue;
		}
		const targetKey = existingKeys.length > 0 ? existingKeys[0] : key;
		const original = existingKeys.length > 0 ? out[targetKey] : undefined;
		const merged = typeof original === "string" ? { path: original } : isRecord(original) ? { ...original } : {};
		for (const [field, value] of Object.entries(entry)) {
			if (value === null || value === undefined) {
				delete merged[field];
				continue;
			}
			if (field === "path") delete merged.root;
			else if (field === "root") delete merged.path;
			merged[field] = value;
		}
		for (const candidate of existingKeys) if (candidate !== targetKey) delete out[candidate];
		if (Object.keys(merged).length === 0) delete out[targetKey];
		else out[targetKey] = merged;
	}
	return dropEmptyEntries(out);
}

/**
 * Apply one validated patch to the raw config through configEditor.edit.
 *
 * tools/runtimes patches are merged per key into the current profile config so
 * an omitted entry stays untouched and an explicit null removes it. discovery
 * is merged per subfield for the same reason.
 *
 * @param options - panel options carrying skills and getConfigEditor.
 * @param clean - the whitelisted patch.
 * @returns { editor, entry } after the edit resolves.
 */
async function saveConfigPatch(options, clean) {
	const { editor, entry } = currentEditor(options);
	if (!editor || typeof editor.edit !== "function" || entry === undefined || entry === null) {
		throw panelError(400, "CONFIG_UNAVAILABLE", "当前 DSH profile 不支持从面板保存配置（缺少 configEditor 或插件入口）");
	}
	await editor.edit(entry, (current) => {
		const base = isRecord(current) ? current : {};
		const next = { ...base };
		for (const [key, value] of Object.entries(clean)) {
			if (value === null) {
				delete next[key];
				continue;
			}
			if (key === "tools") {
				if (isRecord(value)) {
					const merged = mergeToolsPatch(next.tools, value);
					if (Object.keys(merged).length > 0) next.tools = merged;
					else delete next.tools;
				} else next.tools = value;
				continue;
			}
			if (key === "runtimes") {
				if (isRecord(value)) {
					const merged = mergeRuntimesPatch(next.runtimes, value);
					if (Object.keys(merged).length > 0) next.runtimes = merged;
					else delete next.runtimes;
				} else next.runtimes = value;
				continue;
			}
			if (key === "discovery" && isRecord(value)) {
				const merged = isRecord(next.discovery) ? { ...next.discovery } : {};
				for (const [field, fieldValue] of Object.entries(value)) {
					if (fieldValue === null || fieldValue === undefined) delete merged[field];
					else merged[field] = fieldValue;
				}
				if (Object.keys(merged).length > 0) next.discovery = merged;
				else delete next.discovery;
				continue;
			}
			next[key] = value;
		}
		try {
			normalizeConfig(next, Array.isArray(options.skills) && options.skills.length > 0 ? options.skills : undefined);
		} catch (cause) {
			throw panelError(400, "CONFIG_REJECTED", cause instanceof Error ? cause.message : String(cause));
		}
		return next;
	});
	return { editor, entry };
}

/**
 * Read and parse one JSON request body with a hard size limit.
 *
 * The declared Content-Length is checked before any chunk is read; chunked or
 * lying streams are stopped as soon as the running total exceeds the limit.
 *
 * @param req - the incoming request (async iterable).
 * @param limit - maximum bytes.
 * @returns the parsed JSON value (empty object for an empty body).
 */
async function readJsonBody(req, limit = MAX_BODY_BYTES) {
	const declared = declaredContentLength(req);
	if (declared !== null && declared > limit) {
		destroyRequest(req);
		throw panelError(413, "BODY_TOO_LARGE", "请求体过大");
	}
	const chunks = [];
	let total = 0;
	let overflow = false;
	try {
		if (req && typeof req[Symbol.asyncIterator] === "function") {
			for await (const chunk of req) {
				const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
				total += buffer.length;
				if (total > limit) {
					overflow = true;
					destroyRequest(req);
					throw panelError(413, "BODY_TOO_LARGE", "请求体过大");
				}
				chunks.push(buffer);
			}
		}
	} catch (error) {
		if (overflow || error?.code === "BODY_TOO_LARGE") throw panelError(413, "BODY_TOO_LARGE", "请求体过大");
		throw error;
	}
	if (total === 0) return {};
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw panelError(400, "BAD_JSON", "请求体不是合法 JSON");
	}
}

/**
 * Write one JSON response with no-store caching.
 *
 * Never throws and never writes twice: a response that already sent headers or
 * ended is skipped, and a response whose write fails is destroyed safely.
 *
 * @param res - ServerResponse-like object.
 * @param status - HTTP status.
 * @param payload - JSON-serializable payload.
 * @param extraHeaders - optional additional headers (e.g. allow).
 * @returns true when the response was written.
 */
function sendJson(res, status, payload, extraHeaders = {}) {
	try {
		if (!res || typeof res !== "object") return false;
		if (res.writableEnded === true || res.destroyed === true) return false;
		if (res.headersSent === true) {
			destroyResponse(res);
			return false;
		}
		const body = JSON.stringify(payload);
		res.writeHead(status, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"content-length": Buffer.byteLength(body),
			...extraHeaders
		});
		res.end(body);
		return true;
	} catch {
		destroyResponse(res);
		return false;
	}
}

/**
 * Write one structured error response with a clamped 4xx/5xx status.
 *
 * @param res - ServerResponse-like object.
 * @param status - requested status; invalid values fall back to 500.
 * @param code - stable error code.
 * @param message - human-readable message.
 * @param extraHeaders - optional additional headers (e.g. allow).
 * @returns true when the response was written.
 */
function sendError(res, status, code, message, extraHeaders = {}) {
	try {
		return sendJson(res, normalizeErrorStatus(status), { ok: false, error: { code, message } }, extraHeaders);
	} catch {
		destroyResponse(res);
		return false;
	}
}

/** Write a 405 response carrying an Allow header. */
function sendMethodNotAllowed(res, allow) {
	return sendError(res, 405, "METHOD_NOT_ALLOWED", "该接口只支持 " + allow, { allow });
}

/**
 * Remove one remembered preference entry: a runtime first (body.runtime, or an
 * alias in body.library that is not a remembered per-library override), then a
 * per-library override. Session-only overlay entries count as remembered too.
 *
 * @param prefs - preference store.
 * @param body - request body with a runtime or library name.
 * @param runtime - plugin runtime carrying the optional session overlay.
 * @returns { result, removed: "runtime" | "tool", id, target }.
 */
function removePreference(prefs, body, runtime) {
	const doc = typeof prefs.read === "function" ? prefs.read() : {};
	const tools = isRecord(doc?.tools) ? { ...doc.tools } : {};
	const runtimes = isRecord(doc?.runtimes) ? { ...doc.runtimes } : {};
	const overlay = sessionOverlay(runtime);
	const rawRuntime = typeof body.runtime === "string" ? body.runtime.trim() : "";
	const rawLibrary = typeof body.library === "string" ? body.library.trim() : "";
	if (rawRuntime.length > 0) {
		const runtimeId = resolveRuntimeName(rawRuntime);
		if (runtimeId === undefined) throw panelError(400, "BAD_REQUEST", "缺少合法的运行时标识");
		const inStore = Object.hasOwn(runtimes, runtimeId);
		const inOverlay = Object.hasOwn(overlay.runtimes, runtimeId);
		if (!inStore && !inOverlay) throw panelError(404, "PREFERENCE_NOT_FOUND", "没有已记住的运行时偏好：" + runtimeId);
		let result;
		if (inStore) {
			delete runtimes[runtimeId];
			result = prefs.saveRuntimes(runtimes);
		} else result = { persisted: true, error: null };
		return { result, removed: "runtime", id: runtimeId, target: { kind: "runtime", id: runtimeId } };
	}
	if (rawLibrary.length === 0) throw panelError(400, "BAD_REQUEST", "缺少合法的运行时或库标识");
	const library = EXTRA_TOOL_IDS.includes(rawLibrary.toLowerCase()) ? rawLibrary.toLowerCase() : resolveLibraryName(rawLibrary);
	if (library !== undefined && (Object.hasOwn(tools, library) || Object.hasOwn(overlay.tools, library))) {
		let result;
		if (Object.hasOwn(tools, library)) {
			delete tools[library];
			result = prefs.saveTools(tools);
		} else result = { persisted: true, error: null };
		return { result, removed: "tool", id: library, target: { kind: "tool", id: library } };
	}
	const runtimeId = resolveRuntimeName(rawLibrary);
	if (runtimeId !== undefined && (Object.hasOwn(runtimes, runtimeId) || Object.hasOwn(overlay.runtimes, runtimeId))) {
		let result;
		if (Object.hasOwn(runtimes, runtimeId)) {
			delete runtimes[runtimeId];
			result = prefs.saveRuntimes(runtimes);
		} else result = { persisted: true, error: null };
		return { result, removed: "runtime", id: runtimeId, target: { kind: "runtime", id: runtimeId } };
	}
	throw panelError(404, "PREFERENCE_NOT_FOUND", "没有已记住的偏好：" + (library ?? runtimeId ?? rawLibrary));
}

/**
 * Create the Node HTTP handler for the panel prefix route.
 *
 * GET requests are read-only and need no custom header. Every POST requires
 * Content-Type: application/json, the x-opengis-panel: 1 header, and (when
 * present) same-origin Origin / Sec-Fetch-Site metadata.
 *
 * @param options - { runtime | getRuntime, rawConfig, skills, getConfigEditor?, editor?, entry?, version?, io?, logger? }.
 * @returns async (req, res) handler.
 */
export function createPanelHandler(options = {}) {
	const runtimeOf = () => (isRecord(options.runtime) ? options.runtime : typeof options.getRuntime === "function" ? options.getRuntime() : undefined);
	const stateOf = (overrides = {}) => {
		const runtime = runtimeOf();
		if (!isRecord(runtime)) throw panelError(500, "RUNTIME_UNAVAILABLE", "插件运行时不可用");
		return buildPanelState({ ...options, runtime, ...overrides });
	};
	return async function handler(req, res) {
		const method = String(req?.method ?? "GET").toUpperCase();
		let pathname = "/";
		try {
			pathname = new URL(req?.url ?? "/", "http://localhost").pathname;
		} catch {
			pathname = "/";
		}
		try {
			if (pathname !== ROUTE_PREFIX && !pathname.startsWith(ROUTE_PREFIX + "/")) {
				sendError(res, 404, "NOT_FOUND", "未找到面板接口");
				return;
			}
			const sub = pathname.slice(ROUTE_PREFIX.length).replace(/^\/+|\/+$/gu, "");
			if (sub === "" || sub === "state") {
				if (method !== "GET") {
					sendMethodNotAllowed(res, "GET");
					return;
				}
				sendJson(res, 200, stateOf());
				return;
			}
			if (sub === "refresh" || sub === "config" || sub === "preferences") {
				if (method !== "POST") {
					sendMethodNotAllowed(res, "POST");
					return;
				}
				checkPostGuard(req);
				if (sub === "refresh") {
					await readJsonBody(req, REFRESH_BODY_BYTES);
					const runtime = runtimeOf();
					if (!isRecord(runtime)) throw panelError(500, "RUNTIME_UNAVAILABLE", "插件运行时不可用");
					runtime.discovery?.invalidate?.();
					const refreshed = runtime.discovery?.discover?.({ refresh: true });
					const snapshot = isRecord(refreshed?.snapshot) ? refreshed.snapshot : undefined;
					sendJson(res, 200, stateOf(snapshot === undefined ? {} : { snapshot }));
					return;
				}
				if (sub === "config") {
					const body = await readJsonBody(req);
					if (!isRecord(body)) throw panelError(400, "BAD_REQUEST", "请求体必须是 JSON 对象");
					const clean = checkConfigPatch(body.patch);
					await saveConfigPatch(options, clean);
					sendJson(res, 200, { ok: true, saved: true, reloading: true });
					return;
				}
				const body = await readJsonBody(req);
				if (!isRecord(body)) throw panelError(400, "BAD_REQUEST", "请求体必须是 JSON 对象");
				const runtime = runtimeOf();
				const prefs = runtime?.prefs;
				if (!isRecord(runtime) || !prefs || typeof prefs.clear !== "function" || typeof prefs.saveTools !== "function" || typeof prefs.saveRuntimes !== "function") {
					throw panelError(500, "PREFERENCES_UNAVAILABLE", "偏好存储不可用");
				}
				const action = typeof body.action === "string" ? body.action : "";
				const warnings = [];
				let result;
				let removed;
				let removedId;
				let target;
				if (action === "clear") {
					result = prefs.clear();
				} else if (action === "remove") {
					const removal = removePreference(prefs, body, runtime);
					result = removal.result;
					removed = removal.removed;
					removedId = removal.id;
					target = removal.target;
				} else {
					throw panelError(400, "BAD_REQUEST", "未知的偏好操作");
				}
				const sessionWarning = clearSessionOverlay(runtime, target);
				if (sessionWarning !== null) warnings.push(sessionWarning);
				if (typeof result?.error === "string" && result.error.length > 0) warnings.unshift(result.error);
				runtime.discovery?.invalidate?.();
				const stateOverrides = {};
				const effectiveDoc = isRecord(result?.doc) ? result.doc : typeof prefs.read === "function" ? prefs.read() : undefined;
				if (isRecord(effectiveDoc)) {
					stateOverrides.preferencesDoc = effectiveDoc;
					let exists = result?.persisted === true;
					if (!exists && typeof prefs.file === "string" && prefs.file.length > 0) {
						try {
							exists = readPreferencesReadOnly(prefs.file, options.io ?? {}).exists === true;
						} catch {
							exists = false;
						}
					}
					stateOverrides.preferencesExists = exists;
				}
				sendJson(res, 200, {
					ok: true,
					persisted: result?.persisted === true,
					...(removed === undefined ? {} : { removed, id: removedId }),
					...(warnings.length > 0 ? { warning: warnings.join("; ") } : {}),
					state: stateOf(stateOverrides)
				});
				return;
			}
			sendError(res, 404, "NOT_FOUND", "未找到面板接口");
		} catch (error) {
			const status = normalizeErrorStatus(readErrorField(error, "status"));
			let code = "INTERNAL_ERROR";
			let message = "internal error";
			try {
				const rawCode = readErrorField(error, "code");
				if (typeof rawCode === "string" && rawCode.length > 0) code = rawCode;
				const rawMessage = error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
				if (typeof rawMessage === "string") message = rawMessage;
			} catch {
				// Hostile error objects still produce a stable 500 response.
			}
			logPanelFailure(options, error, { method, pathname, status, code });
			const written = sendError(res, status, code, message);
			if (!written && status >= 500) logPanelFailure(options, new Error("response write failed"), { method, pathname, status, code: "RESPONSE_WRITE_FAILED" });
		}
	};
}
/**
 * Register the panel prefix route on one webServer service.
 *
 * @param server - the webServer service exposing register(route).
 * @param options - panel options forwarded to createPanelHandler().
 * @returns a disposer removing the route (safe to call repeatedly).
 */
export function registerPanelRoutes(server, options = {}) {
	if (!server || typeof server.register !== "function") return () => {};
	let dispose;
	try {
		dispose = server.register({ kind: "prefix", path: ROUTE_PREFIX, auth: "required", handler: createPanelHandler(options) });
	} catch (error) {
		try {
			options.logger?.warn?.("opengis-skill: settings route registration failed (" + (error instanceof Error ? error.message : String(error)) + ")");
		} catch {
			// Logging must never turn an optional panel into a plugin failure.
		}
		return () => {};
	}
	let called = false;
	return () => {
		if (called) return;
		called = true;
		try {
			if (typeof dispose === "function") dispose();
			else dispose?.dispose?.();
		} catch {
			// A route that is already removed is harmless.
		}
	};
}

/**
 * Wire the panel routes into a Cordis-like plugin context when "webServer"
 * exists. Never throws: the settings page is an optional enhancement, the
 * skill provider and tool chain must keep working without it.
 *
 * @param ctx - the plugin context.
 * @param resolveOptions - a panel options object or a factory returning one.
 * @returns whatever the host's inject/effect call returns, or undefined.
 */
export function wireSettingsPanel(ctx, resolveOptions) {
	if (!ctx || typeof ctx !== "object") return undefined;
	const attach = (webCtx) => {
		const run = () => {
			const server = serviceOf(webCtx, "webServer") ?? serviceOf(ctx, "webServer");
			if (!server || typeof server.register !== "function") return () => {};
			const options = typeof resolveOptions === "function" ? resolveOptions() : resolveOptions;
			return registerPanelRoutes(server, options ?? {});
		};
		if (webCtx && typeof webCtx.effect === "function") {
			try {
				return webCtx.effect(run, "opengis-skill: settings routes");
			} catch {
				return undefined;
			}
		}
		return run();
	};
	// Canonical Cordis pattern (same as the qwen plugin and DSH templates):
	// declare the optional service through inject so the route follows the
	// webServer lifetime. A plain host without inject still works when it
	// already exposes the service directly.
	if (typeof ctx.inject === "function") {
		try {
			return ctx.inject(["webServer"], attach);
		} catch {
			return undefined;
		}
	}
	if (serviceOf(ctx, "webServer") !== undefined) return attach(ctx);
	return undefined;
}
