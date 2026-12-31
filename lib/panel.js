/**
 * Native settings panel backend for the OpenGIS skill bundle.
 *
 * The bundle ships a small browser module (`client.js`) that renders the
 * project's own settings page inside the DSH Plugins detail view. This module
 * is the Host half of that page:
 *
 * - it reads the current state (catalog selection, normalized tool/discovery
 *   config, discovery results and remembered preferences) without writing
 *   anything;
 * - it refreshes discovery on demand;
 * - it saves the editable plugin config fields through DSH's `configEditor`
 *   service, which validates and writes the active profile patch and then
 *   reloads the plugin row (ordinary fields keep the host's normal lifecycle);
 * - it removes or clears remembered preferences through the plugin's own
 *   preference store.
 *
 * Routes are registered under a same-origin prefix (`/opengis-skill`) with
 * `auth: "required"` when the host exposes the `webServer` service. A host
 * without that service (headless, older DSH) simply skips the routes; the
 * skill provider, `opengis_decide` and `diagnose()` are unaffected.
 *
 * @module @dsh-gis/dsh-opengis-skill/panel
 */

import { readFileSync } from "node:fs";
import { CONFIG_FIELDS, normalizeConfig } from "./config.js";
import { readPreferencesReadOnly, sanitizeEnv } from "./prefs.js";
import { GROUP_DESCRIPTIONS, GROUP_IDS, SCENARIO_IDS } from "./taxonomy.js";
import { EXTRA_TOOL_IDS } from "./config.js";
import { LIBRARIES, libraryIds, resolveLibraryName } from "./recipes.js";

/** HTTP prefix of the panel API; the browser module calls the same prefix. */
export const ROUTE_PREFIX = "/opengis-skill";

/** Bundle package name; the client registers its slot under this key. */
export const PANEL_PACKAGE_NAME = "@dsh-gis/dsh-opengis-skill";

/** Request body limit in bytes. */
const MAX_BODY_BYTES = 256 * 1024;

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

/** Read the package version once for the state header. */
function resolveVersion(override) {
	if (typeof override === "string" && override.trim().length > 0) return override.trim();
	try {
		const parsed = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		if (typeof parsed?.version === "string" && parsed.version.length > 0) return parsed.version;
	} catch {
		// A missing or malformed package.json only degrades the version label.
	}
	return "0.0.0";
}

/** Read one raw string array field from the raw plugin config. */
function rawStrings(raw, key) {
	const value = raw[key];
	if (!Array.isArray(value)) return [];
	return value.filter((entry) => typeof entry === "string");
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
	const snapshot = runtime.discovery?.discover?.({ refresh: false })?.snapshot ?? { tools: {} };
	const tools = Object.entries(snapshot.tools ?? {})
		.map(([library, record]) => ({
			id: library,
			label: LIBRARIES[library]?.label ?? library,
			found: record.found === true,
			source: record.source ?? "missing",
			root: record.root ?? null,
			binaries: Object.fromEntries(Object.entries(record.binaries ?? {}).map(([binary, info]) => [binary, { path: info.path, version: info.version ?? null }])),
			python: record.python ?? null,
			node: record.node ?? null,
			images: record.images ?? {},
			env: { ...(record.env ?? {}) },
			checked: [...(record.checked ?? [])],
			error: record.error ?? null
		}))
		.sort((left, right) => Number(right.found) - Number(left.found) || left.id.localeCompare(right.id));
	const prefsFile = typeof runtime.prefs?.file === "string" && runtime.prefs.file.length > 0 ? runtime.prefs.file : null;
	let prefsRead;
	if (prefsFile !== null) prefsRead = readPreferencesReadOnly(prefsFile, options.io ?? {});
	else {
		const doc = typeof runtime.prefs?.read === "function" ? runtime.prefs.read() : { schemaVersion: 1, tools: {} };
		prefsRead = { doc: isRecord(doc) ? doc : { tools: {} }, exists: false, error: null };
	}
	const prefsDoc = isRecord(prefsRead.doc?.tools) ? prefsRead.doc.tools : {};
	const { editor, entry } = currentEditor(options);
	const configEditable = Boolean(editor !== undefined && editor !== null && typeof editor.edit === "function" && entry !== undefined && entry !== null);
	const preferencesEditable = Boolean(runtime.prefs !== undefined && runtime.prefs !== null && typeof runtime.prefs.clear === "function" && typeof runtime.prefs.saveTools === "function");
	const libraries = [...libraryIds().map((id) => ({ id, label: LIBRARIES[id]?.label ?? id })), ...EXTRA_TOOL_IDS.map((id) => ({ id, label: id === "docker" ? "Docker" : id }))];
	const sources = {};
	for (const tool of tools) sources[tool.source] = (sources[tool.source] ?? 0) + 1;
	return {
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
			skills: skills.map((skill) => (typeof skill === "string" ? skill : skill?.name)).filter((name) => typeof name === "string")
		},
		config: {
			tools: isRecord(config.tools) ? config.tools : {},
			discovery: isRecord(config.discovery) ? config.discovery : {},
			prefer: Array.isArray(config.prefer) ? config.prefer : [],
			remember: isRecord(config.remember) ? config.remember : { enabled: true },
			error: typeof runtime.configError === "string" ? runtime.configError : null
		},
		discovery: {
			checkedAt: snapshot.checkedAt ?? null,
			auto: config.discovery?.auto !== false,
			extraPaths: Array.isArray(config.discovery?.extraPaths) ? [...config.discovery.extraPaths] : [],
			probeTimeoutMs: config.discovery?.probeTimeoutMs ?? null,
			cacheTtlMs: config.discovery?.cacheTtlMs ?? null,
			available: tools.filter((tool) => tool.found).length,
			sources
		},
		tools,
		preferences: {
			file: prefsFile,
			exists: prefsRead.exists === true,
			error: prefsRead.error ?? null,
			tools: isRecord(prefsDoc) ? prefsDoc : {},
			count: Object.keys(isRecord(prefsDoc) ? prefsDoc : {}).length
		},
		editable: {
			config: configEditable,
			preferences: preferencesEditable,
			reason: configEditable ? null : "当前宿主未提供 configEditor 或插件入口，无法从面板保存配置。"
		}
	};
}

/**
 * Validate the client patch shape and reject credential-looking tool env vars.
 *
 * @param patch - the raw `patch` value from the POST /config body.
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
			if (isRecord(entry) && isRecord(entry.env)) {
				const { rejected } = sanitizeEnv(entry.env);
				if (rejected.length > 0) throw panelError(400, "ENV_REJECTED", "工具 " + library + " 的环境变量被拒绝（疑似凭据或名称不合法）：" + rejected.join(", "));
			}
		}
	}
	return clean;
}

/**
 * Apply one validated patch to the raw config through `configEditor.edit`.
 *
 * @param options - panel options carrying `skills` and `getConfigEditor`.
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
					if (value === null) delete next[key];
					else if (key === "tools" && isRecord(value)) {
						// A library whose root/binaries/env were all removed becomes an
						// empty object in the patch; drop it so the saved config matches
						// "not explicitly configured" and still validates.
						const tools = {};
						for (const [library, entry] of Object.entries(value)) {
							if (isRecord(entry) && Object.keys(entry).length > 0) tools[library] = entry;
						}
						if (Object.keys(tools).length > 0) next[key] = tools;
						else delete next[key];
					} else next[key] = value;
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
 * @param req - the incoming request (async iterable).
 * @param limit - maximum bytes.
 * @returns the parsed JSON value (empty object for an empty body).
 */
async function readJsonBody(req, limit = MAX_BODY_BYTES) {
	const chunks = [];
	let total = 0;
	if (req && typeof req[Symbol.asyncIterator] === "function") {
		for await (const chunk of req) {
			const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			total += buffer.length;
			if (total > limit) throw panelError(413, "BODY_TOO_LARGE", "请求体过大");
			chunks.push(buffer);
		}
	}
	if (total === 0) return {};
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw panelError(400, "BAD_JSON", "请求体不是合法 JSON");
	}
}

/** Write one JSON response with no-store caching. */
function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"content-length": Buffer.byteLength(body)
	});
	res.end(body);
}

/** Write one structured error response. */
function sendError(res, status, code, message) {
	sendJson(res, status, { ok: false, error: { code, message } });
}

/**
 * Create the Node HTTP handler for the panel prefix route.
 *
 * @param options - { runtime | getRuntime, rawConfig, skills, getConfigEditor?, editor?, entry?, version?, io?, logger? }.
 * @returns async (req, res) handler.
 */
export function createPanelHandler(options = {}) {
	const runtimeOf = () => (isRecord(options.runtime) ? options.runtime : typeof options.getRuntime === "function" ? options.getRuntime() : undefined);
	const stateOf = () => {
		const runtime = runtimeOf();
		if (!isRecord(runtime)) throw panelError(500, "RUNTIME_UNAVAILABLE", "插件运行时不可用");
		return buildPanelState({ ...options, runtime });
	};
	return async function handler(req, res) {
		try {
			let pathname = "/";
			try {
				pathname = new URL(req?.url ?? "/", "http://localhost").pathname;
			} catch {
				pathname = "/";
			}
			if (pathname !== ROUTE_PREFIX && !pathname.startsWith(ROUTE_PREFIX + "/")) {
				sendError(res, 404, "NOT_FOUND", "未找到面板接口");
				return;
			}
			const sub = pathname.slice(ROUTE_PREFIX.length).replace(/^\/+|\/+$/gu, "");
			const method = String(req?.method ?? "GET").toUpperCase();
			if (sub === "" || sub === "state") {
				if (method !== "GET") {
					sendError(res, 405, "METHOD_NOT_ALLOWED", "该接口只支持 GET");
					return;
				}
				sendJson(res, 200, stateOf());
				return;
			}
			if (sub === "refresh") {
				if (method !== "POST") {
					sendError(res, 405, "METHOD_NOT_ALLOWED", "该接口只支持 POST");
					return;
				}
				await readJsonBody(req);
				const runtime = runtimeOf();
				if (!isRecord(runtime)) throw panelError(500, "RUNTIME_UNAVAILABLE", "插件运行时不可用");
				runtime.discovery?.invalidate?.();
				runtime.discovery?.discover?.({ refresh: true });
				sendJson(res, 200, stateOf());
				return;
			}
			if (sub === "config") {
				if (method !== "POST") {
					sendError(res, 405, "METHOD_NOT_ALLOWED", "该接口只支持 POST");
					return;
				}
				const body = await readJsonBody(req);
				if (!isRecord(body)) throw panelError(400, "BAD_REQUEST", "请求体必须是 JSON 对象");
				const clean = checkConfigPatch(body.patch);
				await saveConfigPatch(options, clean);
				sendJson(res, 200, { ok: true, saved: true, reloading: true });
				return;
			}
			if (sub === "preferences") {
				if (method !== "POST") {
					sendError(res, 405, "METHOD_NOT_ALLOWED", "该接口只支持 POST");
					return;
				}
				const body = await readJsonBody(req);
				if (!isRecord(body)) throw panelError(400, "BAD_REQUEST", "请求体必须是 JSON 对象");
				const runtime = runtimeOf();
				const prefs = runtime?.prefs;
				if (!isRecord(runtime) || !prefs || typeof prefs.clear !== "function" || typeof prefs.saveTools !== "function") {
					throw panelError(500, "PREFERENCES_UNAVAILABLE", "偏好存储不可用");
				}
				const action = typeof body.action === "string" ? body.action : "";
				let result;
				if (action === "clear") {
					result = prefs.clear();
				} else if (action === "remove") {
					const rawLibrary = typeof body.library === "string" ? body.library.trim() : "";
					const library = EXTRA_TOOL_IDS.includes(rawLibrary.toLowerCase()) ? rawLibrary.toLowerCase() : resolveLibraryName(rawLibrary);
					if (!library) throw panelError(400, "BAD_REQUEST", "缺少合法的库标识");
					const doc = prefs.read();
					const tools = isRecord(doc?.tools) ? { ...doc.tools } : {};
					if (!Object.hasOwn(tools, library)) throw panelError(404, "PREFERENCE_NOT_FOUND", "没有已记住的偏好：" + library);
					delete tools[library];
					result = prefs.saveTools(tools);
				} else {
					throw panelError(400, "BAD_REQUEST", "未知的偏好操作");
				}
				runtime.discovery?.invalidate?.();
				sendJson(res, 200, {
					ok: true,
					persisted: result?.persisted === true,
					...(typeof result?.error === "string" && result.error.length > 0 ? { warning: result.error } : {}),
					state: stateOf()
				});
				return;
			}
			sendError(res, 404, "NOT_FOUND", "未找到面板接口");
		} catch (error) {
			const status = Number.isInteger(error?.status) ? error.status : 500;
			const code = typeof error?.code === "string" && error.code.length > 0 ? error.code : "INTERNAL_ERROR";
			const message = error instanceof Error ? error.message : String(error);
			sendError(res, status, code, message);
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
