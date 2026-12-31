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
import { readPreferencesReadOnly, sanitizeEnv } from "./prefs.js";
import { GROUP_DESCRIPTIONS, GROUP_IDS, SCENARIO_IDS } from "./taxonomy.js";
import { LIBRARIES, RECIPES, libraryIds, recipesOfLibrary, resolveLibraryName } from "./recipes.js";
import { CATEGORIES, RUNTIME_IDS, RUNTIME_KINDS, categoryOfLibrary, categoryOfRuntime, librariesOfRuntime, resolveRuntimeName, runtimeIds, runtimeLabel, runtimesOfLibrary } from "./runtimes.js";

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
 * @param config - normalized config.
 * @returns the runtime array in panel order.
 */
function panelRuntimes(snapshot, config) {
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
				configured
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
			configured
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
	const snapshot = runtime.discovery?.discover?.({ refresh: false })?.snapshot ?? { tools: {}, runtimes: {} };
	const tools = Object.entries(snapshot.tools ?? {})
		.map(([library, record]) => ({
			id: library,
			label: LIBRARIES[library]?.label ?? library,
			runtime: record.runtime ?? runtimeOf(library),
			found: record.found === true,
			source: record.source ?? "missing",
			root: record.root ?? null,
			executable: record.executable ?? null,
			binaries: Object.fromEntries(Object.entries(record.binaries ?? {}).map(([binary, info]) => [binary, { path: info.path, version: info.version ?? null }])),
			python: record.python ?? null,
			node: record.node ?? null,
			images: record.images ?? {},
			env: { ...(record.env ?? {}) },
			checked: [...(record.checked ?? [])],
			error: record.error ?? null,
			skills: skillsOfLibrary(library)
		}))
		.sort((left, right) => Number(right.found) - Number(left.found) || left.id.localeCompare(right.id));
	const runtimes = panelRuntimes(snapshot, config);
	const categories = panelCategories(runtimes, tools);
	const services = panelServices(tools, runtimes);
	const prefsFile = typeof runtime.prefs?.file === "string" && runtime.prefs.file.length > 0 ? runtime.prefs.file : null;
	let prefsRead;
	if (prefsFile !== null) prefsRead = readPreferencesReadOnly(prefsFile, options.io ?? {});
	else {
		const doc = typeof runtime.prefs?.read === "function" ? runtime.prefs.read() : { schemaVersion: 2, tools: {}, runtimes: {} };
		prefsRead = { doc: isRecord(doc) ? doc : { tools: {}, runtimes: {} }, exists: false, error: null };
	}
	const prefsTools = isRecord(prefsRead.doc?.tools) ? prefsRead.doc.tools : {};
	const prefsRuntimes = isRecord(prefsRead.doc?.runtimes) ? prefsRead.doc.runtimes : {};
	const { editor, entry } = currentEditor(options);
	const configEditable = Boolean(editor !== undefined && editor !== null && typeof editor.edit === "function" && entry !== undefined && entry !== null);
	const preferencesEditable = Boolean(runtime.prefs !== undefined && runtime.prefs !== null && typeof runtime.prefs.clear === "function" && (typeof runtime.prefs.saveTools === "function" || typeof runtime.prefs.saveRuntimes === "function"));
	const libraries = [...libraryIds().map((id) => ({ id, label: LIBRARIES[id]?.label ?? id, runtime: runtimeOf(id) })), ...EXTRA_TOOL_IDS.map((id) => ({ id, label: id === "docker" ? "Docker" : id, runtime: id }))];
	const sources = {};
	for (const tool of tools) sources[tool.source] = (sources[tool.source] ?? 0) + 1;
	const runtimeSources = {};
	for (const entryRuntime of runtimes) runtimeSources[entryRuntime.source] = (runtimeSources[entryRuntime.source] ?? 0) + 1;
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
			runtimes: RUNTIME_IDS.map((id) => ({ id, label: runtimeLabel(id), kind: RUNTIME_KINDS[id] ?? "standalone", category: categoryOfRuntime(id), skills: skillsOfRuntime(id), libraries: librariesOfRuntime(id) })),
			categories: CATEGORIES.map((category) => ({ id: category.id, label: category.label })),
			skills: skills.map((skill) => (typeof skill === "string" ? skill : skill?.name)).filter((name) => typeof name === "string")
		},
		config: {
			runtimes: isRecord(config.runtimes) ? config.runtimes : {},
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
			runtimes: prefsRuntimes,
			tools: prefsTools,
			count: Object.keys(prefsTools).length + Object.keys(prefsRuntimes).length,
			runtimeCount: Object.keys(prefsRuntimes).length,
			toolCount: Object.keys(prefsTools).length
		},
		editable: {
			config: configEditable,
			preferences: preferencesEditable,
			reason: configEditable ? null : "当前宿主未提供 configEditor 或插件入口，无法从面板保存配置。"
		}
	};
}

/**
 * Validate the client patch shape and reject credential-looking env vars in
 * both per-library overrides and runtime entries.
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
			if (isRecord(entry) && isRecord(entry.env)) {
				const { rejected } = sanitizeEnv(entry.env);
				if (rejected.length > 0) throw panelError(400, "ENV_REJECTED", "工具 " + library + " 的环境变量被拒绝（疑似凭据或名称不合法）：" + rejected.join(", "));
			}
		}
	}
	if (Object.hasOwn(clean, "runtimes") && isRecord(clean.runtimes)) {
		for (const [name, entry] of Object.entries(clean.runtimes)) {
			if (isRecord(entry) && isRecord(entry.env)) {
				const { rejected } = sanitizeEnv(entry.env);
				if (rejected.length > 0) throw panelError(400, "ENV_REJECTED", "运行时 " + name + " 的环境变量被拒绝（疑似凭据或名称不合法）：" + rejected.join(", "));
			}
		}
	}
	return clean;
}

/** Drop entries of a keyed object whose values are empty objects. */
function dropEmptyEntries(value) {
	const out = {};
	for (const [key, entry] of Object.entries(value)) {
		if (isRecord(entry) && Object.keys(entry).length === 0) continue;
		out[key] = entry;
	}
	return out;
}

/**
 * Apply one validated patch to the raw config through configEditor.edit.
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
			if (value === null) delete next[key];
			else if ((key === "tools" || key === "runtimes") && isRecord(value)) {
				// Entries whose fields were all removed become empty objects in the patch;
				// drop them so the saved config matches "not explicitly configured" and still validates.
				const kept = dropEmptyEntries(value);
				if (Object.keys(kept).length > 0) next[key] = kept;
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
 * Remove one remembered preference entry: a runtime first (body.runtime, or an
 * alias in body.library that is not a remembered per-library override), then a
 * per-library override.
 *
 * @param prefs - preference store.
 * @param body - request body with a runtime or library name.
 * @returns { result, removed: "runtime" | "tool", id }.
 */
function removePreference(prefs, body) {
	const doc = prefs.read();
	const tools = isRecord(doc?.tools) ? { ...doc.tools } : {};
	const runtimes = isRecord(doc?.runtimes) ? { ...doc.runtimes } : {};
	const rawRuntime = typeof body.runtime === "string" ? body.runtime.trim() : "";
	const rawLibrary = typeof body.library === "string" ? body.library.trim() : "";
	if (rawRuntime.length > 0) {
		const runtime = resolveRuntimeName(rawRuntime);
		if (runtime === undefined) throw panelError(400, "BAD_REQUEST", "缺少合法的运行时标识");
		if (!Object.hasOwn(runtimes, runtime)) throw panelError(404, "PREFERENCE_NOT_FOUND", "没有已记住的运行时偏好：" + runtime);
		delete runtimes[runtime];
		return { result: prefs.saveRuntimes(runtimes), removed: "runtime", id: runtime };
	}
	if (rawLibrary.length === 0) throw panelError(400, "BAD_REQUEST", "缺少合法的运行时或库标识");
	const library = EXTRA_TOOL_IDS.includes(rawLibrary.toLowerCase()) ? rawLibrary.toLowerCase() : resolveLibraryName(rawLibrary);
	if (library !== undefined && Object.hasOwn(tools, library)) {
		delete tools[library];
		return { result: prefs.saveTools(tools), removed: "tool", id: library };
	}
	const runtime = resolveRuntimeName(rawLibrary);
	if (runtime !== undefined && Object.hasOwn(runtimes, runtime)) {
		delete runtimes[runtime];
		return { result: prefs.saveRuntimes(runtimes), removed: "runtime", id: runtime };
	}
	throw panelError(404, "PREFERENCE_NOT_FOUND", "没有已记住的偏好：" + (library ?? runtime ?? rawLibrary));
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
				if (!isRecord(runtime) || !prefs || typeof prefs.clear !== "function" || typeof prefs.saveTools !== "function" || typeof prefs.saveRuntimes !== "function") {
					throw panelError(500, "PREFERENCES_UNAVAILABLE", "偏好存储不可用");
				}
				const action = typeof body.action === "string" ? body.action : "";
				let result;
				let removed;
				let removedId;
				if (action === "clear") {
					result = prefs.clear();
				} else if (action === "remove") {
					const removal = removePreference(prefs, body);
					result = removal.result;
					removed = removal.removed;
					removedId = removal.id;
				} else {
					throw panelError(400, "BAD_REQUEST", "未知的偏好操作");
				}
				runtime.discovery?.invalidate?.();
				sendJson(res, 200, {
					ok: true,
					persisted: result?.persisted === true,
					...(removed === undefined ? {} : { removed, id: removedId }),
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
