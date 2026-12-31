/**
 * The opengis_decide tool: GIS plan selection, local discovery, confirmation
 * and the session's confirmed-plan record.
 *
 * Flow (see docs/UPGRADE-PLAN.md sections 7-9):
 *   1. inspect=true returns the read-only discovery/config snapshot only.
 *   2. otherwise run the discovery (TTL cache) and lib/advisor.js decide().
 *   3. direct (G3) records the plan and returns immediately.
 *   4. needs-input returns the blockers (unknown/ambiguous library, missing task).
 *   5. needs-confirmation asks via ctx.userQuestions.ask (lib/confirm.js):
 *        primary     -> record the plan, optionally remember in lib/prefs.js
 *        alternative -> record the chosen library, optionally remember
 *        install-retry -> refresh discovery and evaluate again
 *        fill-path   -> validate the supplied path, remember it, evaluate again
 *        cancel/skip -> status "cancelled", nothing recorded
 *      A delegated caller or a host without userQuestions gets the full draft
 *      with status "needs-confirmation" instead of a crash.
 *
 * The raw tool definition is a plain object (no DSH imports): the registry
 * validates output.schema only, and arguments are defensively normalized here.
 *
 * @module @dsh-gis/dsh-opengis-skill/tool
 */

import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DECISION_STATUS, confirmedNext, decide, directNext } from "./advisor.js";
import { normalizeConfig } from "./config.js";
import { QUESTION_ID, askConfirmation, buildConfirmationRequest, parseConfirmationAnswer } from "./confirm.js";
import { createIntentStore } from "./intent.js";
import { createPrefsStore } from "./prefs.js";
import { createDiscovery, summarizeEnvironment, summarizeRuntimes } from "./probe.js";
import { LIBRARIES, RECIPES, recipesOfLibrary } from "./recipes.js";
import { librariesOfRuntime, runtimeIds, runtimeLabel, runtimeOfLibrary, runtimesOfLibrary } from "./runtimes.js";

/** Tool name registered on ctx.tools. */
export const TOOL_NAME = "opengis_decide";

/** Output schema statuses. */
export const TOOL_STATUSES = Object.freeze(["confirmed", "direct", "needs-input", "needs-confirmation", "cancelled", "inspected"]);

/** Tool guidance text (rendered only while the tool is available). */
export const GUIDANCE_TEXT =
	"GIS 任务（格式转换、重投影、镶嵌、空间分析、服务发布、地图渲染等）动手前先调用 opengis_decide：未指定库或用法时它会给出主选/备选方案并在本机发现工具后请你确认；用户已指定库和用法时直通并记录方案；只读查询（--version/--help）与普通调用无需确认。确认后按返回的已确认方案（绝对路径、env、用法）执行，不要绕过确认直接执行 GIS 实操；用户取消或跳过则不执行。" +
	"opengis_decide 不可用时（旧宿主/精简组合）退回按技能目录与各技能适配说明执行，并在需要时用 ask_user_question 向用户确认选型。";

/** Guidance section name. */
export const GUIDANCE_SECTION = "tool:opengis_decide";

/** Guidance placement order: the DSH section-order name for generic tools. */
export const GUIDANCE_ORDER = "TOOLS_SDK";

/** Parameter schema of the tool. */
export const PARAMETERS = Object.freeze({
	type: "object",
	additionalProperties: false,
	properties: {
		task: { type: "string", description: "用户要完成的 GIS 任务（中文原话即可）；inspect=true 时可省略。" },
		library: { type: "string", description: "用户明确指定的库/工具标识，如 gdal、qgis、geopandas、postgis；不传时会从 task 中解析明确指定。" },
		usage: { type: "string", description: "用户明确指定的用法、命令或 API，如 'gdalwarp -t_srs EPSG:3857 in.tif out.tif'；指定后会原样保留。" },
		inspect: { type: "boolean", description: "为 true 时只返回本机工具发现与配置快照（不弹确认、不写会话方案、不记住任何偏好）。" }
	},
	required: []
});

/** Output JSON schema; kept within the DSH supported subset. */
export const OUTPUT_SCHEMA = Object.freeze({
	type: "object",
	additionalProperties: false,
	required: ["status", "request", "selected", "alternatives", "environment", "missing", "blockers", "confirmedAt", "remembered", "next"],
	properties: {
		status: { type: "string", enum: [...TOOL_STATUSES] },
		request: { type: "object", additionalProperties: true },
		selected: { oneOf: [{ type: "object", additionalProperties: true }, { type: "null" }] },
		alternatives: { type: "array", items: { type: "object", additionalProperties: true } },
		environment: { type: "object", additionalProperties: true },
		missing: { type: "array", items: { type: "object", additionalProperties: true } },
		rememberedRuntime: { oneOf: [{ type: "object", additionalProperties: true }, { type: "null" }] },
		blockers: { type: "array", items: { type: "string" } },
		confirmedAt: { oneOf: [{ type: "string" }, { type: "null" }] },
		remembered: { type: "boolean" },
		next: { type: "string" },
		inspect: { type: "object", additionalProperties: true },
		cache: { type: "object", additionalProperties: true },
		draft: { type: "boolean" },
		needsUserConfirmation: { type: "boolean" },
		reason: { type: "string" },
		degraded: { type: "string" },
		risks: { type: "array", items: { type: "string" } },
		rejectedEnv: { type: "array", items: { type: "string" } },
		rememberError: { type: "string" }
	}
});

/** Maximum characters of a path or value accepted from a user-supplied custom answer. */
const MAX_CUSTOM_PATH = 1000;

/**
 * Reject a custom path that looks like a credential or is unreasonably long.
 *
 * @param value - the user-supplied text.
 * @returns whether it is acceptable as a path.
 */
function acceptablePath(value) {
	if (typeof value !== "string") return false;
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_CUSTOM_PATH) return false;
	return !/[\r\n\u0000]/u.test(trimmed);
}

/**
 * Read a normalized config, falling back to defaults on an invalid one.
 *
 * @param config - the raw or normalized plugin config.
 * @returns the normalized config; invalid input is reported via "configError".
 */
function resolveConfig(config) {
	try {
		// The apply() path hands over the fully normalized config, which also
		// carries the resolved catalog "selection". That derived field is not a
		// plugin config field, so strip it before validating the rest again;
		// otherwise every apply() would fall back to defaults with a configError.
		const raw =
			config !== null && typeof config === "object" && !Array.isArray(config) && Object.hasOwn(config, "selection")
				? Object.fromEntries(Object.entries(config).filter(([key]) => key !== "selection"))
				: config;
		const normalized = normalizeConfig(raw);
		return { config: normalized, error: null };
	} catch (cause) {
		return { config: normalizeConfig(undefined), error: cause.message };
	}
}

/**
 * Build the inspect snapshot: discovery per library plus config summary.
 *
 * @param options - { config, snapshot, preferences (store or document), preferencesFile?, configError? }.
 * @returns the snapshot object.
 */
export function buildInspect(options) {
	const prefsDoc = typeof options.preferences?.read === "function" ? options.preferences.read() : (options.preferences ?? { tools: {}, runtimes: {} });
	const prefsTools = prefsDoc?.tools ?? {};
	const prefsRuntimes = prefsDoc?.runtimes ?? {};
	const prefsFile = options.preferencesFile ?? options.preferences?.file ?? null;
	const config = options.config;
	const tools = {};
	for (const [library, record] of Object.entries(options.snapshot?.tools ?? {})) {
		tools[library] = {
			id: library,
			label: LIBRARIES[library]?.label ?? library,
			runtime: record.runtime ?? runtimeOfLibrary(library) ?? null,
			found: record.found === true,
			source: record.source,
			root: record.root ?? null,
			executable: record.executable ?? null,
			binaries: Object.fromEntries(Object.entries(record.binaries ?? {}).map(([binary, info]) => [binary, { path: info.path, version: info.version ?? null }])),
			...(record.python === null || record.python === undefined ? {} : { python: record.python }),
			...(record.node === null || record.node === undefined ? {} : { node: record.node }),
			...(Object.keys(record.images ?? {}).length > 0 ? { images: record.images } : {}),
			env: { ...(record.env ?? {}) },
			checked: [...(record.checked ?? [])],
			error: record.error ?? null,
			checkedAt: record.checkedAt
		};
	}
	const runtimes = summarizeRuntimes(options.snapshot);
	return {
		checkedAt: options.snapshot?.checkedAt ?? new Date(0).toISOString(),
		tools,
		runtimes,
		config: {
			runtimes: config.runtimes ?? {},
			tools: config.tools,
			discovery: config.discovery,
			prefer: config.prefer,
			remember: config.remember,
			...(options.configError === null || options.configError === undefined ? {} : { error: options.configError })
		},
		preferences: {
			file: prefsFile,
			runtimes: prefsRuntimes,
			tools: prefsTools,
			count: Object.keys(prefsTools).length + Object.keys(prefsRuntimes).length,
			runtimeCount: Object.keys(prefsRuntimes).length,
			toolCount: Object.keys(prefsTools).length
		},
		skills: { count: Object.keys(RECIPES).length, libraries: Object.keys(LIBRARIES).length, recipes: Object.keys(RECIPES).length, runtimes: runtimeIds().length }
	};
}

/**
 * Validate a user-supplied path (a root directory or an executable file).
 *
 * @param raw - the custom answer text.
 * @param library - the locked library id.
 * @param io - injectable fs operations for tests.
 * @returns { ok, kind?, path?, error? } where kind is "root" or "binary".
 */
export function resolveUserPath(raw, library, io = {}) {
	const stat = io.statSync ?? statSync;
	const candidate = resolve(String(raw ?? "").trim());
	let stats;
	try {
		stats = stat(candidate, { throwIfNoEntry: false });
	} catch {
		stats = undefined;
	}
	const isDir = stats?.isDirectory() === true;
	const isFile = stats?.isFile() === true;
	if (!isDir && !isFile) {
		if (typeof io.existsSync === "function" ? io.existsSync(candidate) : false) return { ok: true, kind: "root", path: candidate };
		return { ok: false, error: "路径不存在或不可读：" + candidate };
	}
	if (isFile) return { ok: true, kind: "binary", path: candidate };
	const binaries = library === "docker" ? ["docker"] : [...new Set(recipesOfLibrary(library).flatMap((recipe) => recipe.binaries))];
	try {
		const listing = (io.readdirSync ?? (() => []))(candidate, { withFileTypes: true });
		const names = new Set(listing.filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()));
		if (binaries.some((binary) => names.has(binary.toLowerCase()) || names.has(binary.toLowerCase() + ".exe"))) {
			return { ok: true, kind: "root", path: dirname(candidate) };
		}
	} catch {
		// Unreadable directory content is not fatal: still accept it as a root.
	}
	return { ok: true, kind: "root", path: candidate };
}

/**
 * Build the raw DSH tool definition for opengis_decide.
 *
 * @param plugin - the plugin runtime from createPluginRuntime().
 * @returns the ToolDefinition object.
 */
export function createDecideTool(plugin) {
	const { config, intent, prefs, discovery } = plugin;

	/**
	 * Run one decision step over a fresh or cached snapshot.
	 *
	 * @param request - { task, library, usage }.
	 * @param refresh - whether to bypass the discovery cache.
	 * @returns the advisor decision.
	 */
	function evaluate(request, refresh) {
		const { snapshot } = discovery.discover({ refresh });
		return decide({ task: request.task, library: request.library, usage: request.usage, config, snapshot, visibleSkills: plugin.visibleSkills });
	}

	/**
	 * Read the discovered root of one library from the current snapshot.
	 *
	 * @param library - canonical library id.
	 * @returns the root path, or undefined.
	 */
	function discoveredRootOf(library) {
		const root = discovery.discover({ refresh: false }).snapshot?.tools?.[library]?.root;
		return typeof root === "string" && root.length > 0 ? root : undefined;
	}

	/**
	 * Pick the runtime to remember for a plan: the discovered runtime line (for
	 * example qgis-ltr when only the LTS line was found) or the library's
	 * primary runtime. Docker services are remembered per library instead of
	 * rewriting the Docker CLI path.
	 *
	 * @param selected - the selected plan.
	 * @returns the runtime id, or undefined when the plan is a Docker service.
	 */
	function runtimeToRemember(selected) {
		const runtime = selected?.runtime ?? runtimeOfLibrary(selected?.library);
		if (runtime === undefined || runtime === null || runtime === "docker") return undefined;
		return runtime;
	}

	/**
	 * Persist the remembered preference for a plan when the user chose "记住".
	 *
	 * @param selected - the selected plan.
	 * @param root - discovered root to remember, when known.
	 * @returns { persisted, error, rejected }.
	 */
	function persistPreference(selected, root) {
		const runtime = runtimeToRemember(selected);
		if (runtime !== undefined && typeof prefs.rememberRuntime === "function") {
			// One runtime remembers once: every skill of the same language/bundle
			// benefits next time.
			// Only the root/executable is remembered: derived bundle env (QGIS_PREFIX_PATH,
			// GDAL_DATA, PATH, ...) is recomputed on every probe from the path, so storing
			// it would pin stale locations.
			const result = prefs.rememberRuntime(runtime, root === undefined ? {} : { path: root });
			return { persisted: result.persisted, error: result.error, rejected: result.rejected ?? [], remembered: { runtime, ...(root === undefined ? {} : { path: root }) } };
		}
		const result = prefs.remember(selected.library, { ...(root === undefined ? {} : { root }), binaries: selected.binaries, env: selected.env });
		return { persisted: result.persisted, error: result.error, rejected: result.rejected ?? [] };
	}

	/**
	 * Build the canonical answer object from one decision plus optional overrides.
	 *
	 * @param decision - the advisor decision.
	 * @param extra - fields that override the defaults derived from the decision.
	 * @returns the tool result object.
	 */
	function answer(decision, extra = {}) {
		const defined = {};
		for (const [key, value] of Object.entries(extra)) {
			if (value !== undefined) defined[key] = value;
		}
		const result = {
			status: "needs-confirmation",
			request: { ...decision.request },
			selected: decision.selected,
			alternatives: decision.alternatives,
			environment: decision.environment,
			missing: decision.missing,
			blockers: decision.blockers,
			confirmedAt: null,
			remembered: false,
			...defined
		};
		if (decision.risks?.length > 0) result.risks = decision.risks;
		if (extra.draft === true) result.needsUserConfirmation = true;
		return result;
	}

	/**
	 * Record one confirmed/direct plan in the session intent table.
	 *
	 * @param agent - exec.agent.
	 * @param decision - the advisor decision.
	 * @param selected - the plan that was accepted (primary or alternative).
	 * @returns the stored record, or undefined.
	 */
	function recordPlan(agent, decision, selected) {
		return intent.record(agent, {
			task: decision.request.task,
			library: selected.library,
			skill: selected.skill,
			mode: selected.mode,
			binaries: selected.binaries,
			env: selected.env,
			usage: selected.usage,
			status: decision.status === DECISION_STATUS.DIRECT ? "direct" : "confirmed",
			explicit: { library: decision.request.library, usage: decision.request.usage }
		});
	}

	/**
	 * Accept the primary plan: record it, optionally remember it.
	 *
	 * @param decision - the advisor decision shown in the card.
	 * @param outcome - parsed answer.
	 * @param exec - the tool execution context.
	 * @returns the confirmed tool result.
	 */
	function acceptPrimary(decision, outcome, exec) {
		const selected = decision.selected;
		const record = recordPlan(exec.agent, decision, selected);
		let remembered = false;
		let rejectedEnv = [];
		let rememberError;
		let rememberedRuntime;
		if (outcome.remember === true) {
			const result = persistPreference(selected, discoveredRootOf(selected.library));
			remembered = result.persisted;
			rejectedEnv = result.rejected;
			if (result.remembered !== undefined) rememberedRuntime = result.remembered;
			if (result.error !== null) rememberError = result.error;
		}
		const confirmedAt = record?.confirmedAt ?? new Date().toISOString();
		return answer(decision, { status: "confirmed", confirmedAt, remembered, rememberedRuntime, next: confirmedNext(selected, remembered), rejectedEnv, rememberError });
	}

	/**
	 * Accept an alternative library chosen by the user: re-decide with that library
	 * locked so the returned plan carries its concrete paths/usage, record it, and
	 * optionally remember it. The engine never switches on its own.
	 *
	 * @param decision - the advisor decision shown in the card.
	 * @param outcome - parsed answer with outcome.alternative.
	 * @param exec - the tool execution context.
	 * @returns the confirmed tool result for the alternative.
	 */
	function acceptAlternative(decision, outcome, exec) {
		const alt = outcome.alternative;
		const switched = evaluate({ task: decision.request.task, library: alt.library, usage: null }, false);
		const selected = switched.selected;
		const record = intent.record(exec.agent, { task: decision.request.task, library: selected.library, skill: selected.skill, mode: selected.mode, binaries: selected.binaries, env: selected.env, usage: selected.usage, status: "confirmed", explicit: { library: decision.request.library, usage: decision.request.usage } });
		let remembered = false;
		let rejectedEnv = [];
		let rememberError;
		let rememberedRuntime;
		if (outcome.remember === true) {
			const result = persistPreference(selected, discoveredRootOf(selected.library));
			remembered = result.persisted;
			rejectedEnv = result.rejected;
			if (result.remembered !== undefined) rememberedRuntime = result.remembered;
			if (result.error !== null) rememberError = result.error;
		}
		const confirmedAt = record.confirmedAt;
		const next = "加载技能 \"" + selected.skill + "\" 并按所选备选方案执行：" + selected.usage + "；" + (remembered ? "已记住该" + (rememberedRuntime?.runtime !== undefined ? "运行时（" + runtimeLabel(rememberedRuntime.runtime) + "）" : "工具") + "偏好；" : "") + "产物按 common.md 验证。";
		return answer(decision, { status: "confirmed", confirmedAt, remembered, rememberedRuntime, next, rejectedEnv, rememberError, selected, alternatives: decision.alternatives.filter((entry) => entry.library !== selected.library), environment: switched.environment, missing: switched.missing, blockers: switched.blockers });
	}

	/**
	 * Accept a user-supplied path: validate it, remember it as a preference, and
	 * re-evaluate. A valid path for the locked library confirms the plan; an
	 * invalid path or a still-missing tool returns a draft.
	 *
	 * @param request - the original request.
	 * @param decision - the advisor decision shown in the card.
	 * @param pathText - the user-supplied path.
	 * @param exec - the tool execution context.
	 * @returns the tool result.
	 */
	function acceptPath(request, decision, pathText, exec) {
		if (!acceptablePath(pathText)) return answer(decision, { next: "填写的路径为空或过长，请重新调用 opengis_decide 并填写有效的根目录或可执行文件路径。", reason: "invalid-path", draft: true });
		const library = decision.selected.library;
		const validation = resolveUserPath(pathText, library, plugin.io);
		if (!validation.ok) {
			return answer(decision, { next: validation.error + "；请重新调用 opengis_decide 并填写存在的路径，或改用其他库/取消。", reason: "invalid-path", draft: true });
		}
		let binary;
		let root = validation.path;
		if (validation.kind === "binary") {
			binary = validation.path.split(/[\\/]/u).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/iu, "");
			root = dirname(validation.path);
		}
		const entry = { root, ...(binary === undefined ? {} : { binaries: { [binary]: validation.path } }) };
		// Runtime-level remembering: a filled install path is remembered once for
		// the whole runtime/bundle (one Python/JDK/QGIS/OSGeo4W path covers every
		// skill in it). Docker services keep the per-library override.
		const runtime = runtimeToRemember(decision.selected ?? { library });
		const runtimePath = validation.path;
		let rememberedEntry;
		let rememberedRuntime;
		if (config.remember.enabled === false) {
			// "记住" is disabled: keep the validated path in the in-memory session overlay only.
			if (runtime !== undefined) {
				plugin.sessionRuntimes.set(runtime, { ...(plugin.sessionRuntimes.get(runtime) ?? {}), path: runtimePath });
				rememberedRuntime = { runtime, path: runtimePath, persisted: false };
			}
			plugin.sessionPrefs.set(library, { ...(plugin.sessionPrefs.get(library) ?? {}), ...entry });
			rememberedEntry = { persisted: false, error: null };
		} else if (runtime !== undefined && typeof prefs.rememberRuntime === "function") {
			rememberedEntry = prefs.rememberRuntime(runtime, { path: runtimePath });
			if (rememberedEntry.persisted !== true) plugin.sessionRuntimes.set(runtime, { ...(plugin.sessionRuntimes.get(runtime) ?? {}), path: runtimePath });
			rememberedRuntime = { runtime, path: runtimePath, persisted: rememberedEntry.persisted === true };
		} else {
			rememberedEntry = prefs.remember(library, entry);
		}
		const refreshed = evaluate(request, true);
		if (refreshed.selected !== null && refreshed.missing.length === 0 && refreshed.blockers.length === 0) {
			const plan = refreshed.selected;
			const record = recordPlan(exec.agent, refreshed, plan);
			return answer(refreshed, { status: "confirmed", confirmedAt: record?.confirmedAt ?? new Date().toISOString(), remembered: rememberedEntry.persisted, rememberedRuntime, next: confirmedNext(plan, rememberedEntry.persisted) + "（已按你填写的路径校验并使用）" });
		}
		return answer(refreshed, { rememberedRuntime, next: "已校验并记住路径 " + validation.path + (rememberedRuntime === undefined ? "" : "（已按运行时 " + rememberedRuntime.runtime + " 记住）") + "，但重新评估仍有缺失/阻塞项：" + refreshed.blockers.join("；"), draft: true, reason: "fill-path" });
	}

	/**
	 * Apply the confirmation answer to the decision and produce the tool result.
	 *
	 * @param request - { task, library, usage }.
	 * @param decision - the decision shown in the card.
	 * @param outcome - parseConfirmationAnswer() result.
	 * @param exec - the tool execution context.
	 * @returns the canonical tool result object.
	 */
	function applyOutcome(request, decision, outcome, exec) {
		if (outcome.outcome === "primary") return acceptPrimary(decision, outcome, exec);
		if (outcome.outcome === "alternative") return acceptAlternative(decision, outcome, exec);
		if (outcome.outcome === "fill-path") return acceptPath(request, decision, outcome.path, exec);
		if (outcome.outcome === "cancel") {
			return answer(decision, { status: "cancelled", next: "用户取消：不执行、不记忆；若之后仍要执行，请重新调用 opengis_decide 确认方案。" });
		}
		if (outcome.outcome === "skipped") return answer(decision, { status: "cancelled", next: "用户跳过确认：不执行、不记忆；请先向用户确认方案后再执行。" });
		return answer(decision, { next: "未识别的确认结果：" + String(outcome.label ?? outcome.outcome) + "；请重新调用 opengis_decide。" });
	}

	return {
		name: TOOL_NAME,
		host: "independent",
		description:
			"为 GIS 任务做自主选型、本机工具发现与确认：按任务能力与用户显式指定的库/用法给出主选方案、备选方案、绝对可执行路径、所需 env 与用法，必要时用确认卡片请用户确认并记录当前会话的已确认方案；inspect=true 只返回本机工具发现与配置快照。",
		parameters: PARAMETERS,
		guidance: { section: GUIDANCE_SECTION, order: GUIDANCE_ORDER, text: GUIDANCE_TEXT },
		output: {
			schema: OUTPUT_SCHEMA,
			render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
		},
		async execute(args, exec) {
			const input = args !== null && typeof args === "object" && !Array.isArray(args) ? args : {};
			if (input.inspect === true) {
				const { snapshot, cached, cachedAt, ttlMs } = discovery.discover({ refresh: false });
				return {
					status: "inspected",
					request: { task: typeof input.task === "string" && input.task.length > 0 ? input.task : null, library: typeof input.library === "string" ? input.library : null, usage: typeof input.usage === "string" ? input.usage : null },
					selected: null,
					alternatives: [],
					environment: summarizeEnvironment(snapshot),
					missing: [],
					blockers: [],
					confirmedAt: null,
					remembered: false,
					next: "以上为本机工具发现与配置快照（只读，不确认、不写会话方案）。用 opengis_decide({task}) 获取选型方案与确认。",
					inspect: buildInspect({ config, snapshot, preferences: prefs, preferencesFile: prefs.file ?? null, configError: plugin.configError ?? null }),
					cache: { cached, cachedAt, ttlMs }
				};
			}
			const request = { task: typeof input.task === "string" ? input.task : "", library: typeof input.library === "string" ? input.library : null, usage: typeof input.usage === "string" ? input.usage : null };
			let decision = evaluate(request, false);
			const context = plugin.getContext();
			// At most three card rounds: a refresh (install-retry) may surface a new plan to confirm.
			for (let round = 0; round < 3; round += 1) {
				if (decision.status === DECISION_STATUS.DIRECT) {
					const record = recordPlan(exec.agent, decision, decision.selected);
					return answer(decision, { status: "direct", confirmedAt: record?.confirmedAt ?? new Date().toISOString(), remembered: false, next: directNext(decision.selected) });
				}
				if (decision.status === DECISION_STATUS.INPUT) return answer(decision, { status: "needs-input", next: decision.next });
				const asked = await askConfirmation({ userQuestions: context.userQuestions, request: buildConfirmationRequest(decision, config), agent: exec.agent, signal: exec.signal, callId: exec.callId });
				if (asked.ok !== true) {
					if (asked.degraded === "ask-cancelled" || asked.degraded === "aborted") {
						return answer(decision, { status: "cancelled", next: "确认卡片被关闭/请求被取消：不执行、不记忆；若仍需执行请重新调用 opengis_decide。" });
					}
					const draftNote =
						asked.degraded === "delegated-caller"
							? asked.code === "CALLER_NOT_LIVE"
								? "当前调用方不是存活的会话代理，无法弹出确认卡片：完整草案已返回，请把草案交给用户确认后再执行；未确认前 GIS 实操会被守卫拒绝。"
								: "子代理无法直接询问用户：完整草案已返回，请由父代理带回给用户确认后再执行；未确认前 GIS 实操会被守卫拒绝。"
							: "当前会话没有可用的 userQuestions 服务，无法弹出确认卡片：完整草案已返回，请把草案与选项（主选/备选/取消，缺失时含填写路径/安装后重试）交给用户确认；未确认前 GIS 实操会被守卫拒绝。";
					return answer(decision, { next: draftNote, draft: true, degraded: asked.degraded, reason: asked.code });
				}
				const outcome = parseConfirmationAnswer(asked.answers, decision);
				if (outcome.outcome !== "install-retry") return applyOutcome(request, decision, outcome, exec);
				const refreshed = evaluate(request, true);
				const newlyFound = refreshed.selected !== null && refreshed.missing.length === 0 && refreshed.blockers.length === 0 && refreshed.status !== DECISION_STATUS.INPUT;
				if (!newlyFound) {
					return answer(refreshed, { next: "已强制刷新发现缓存；仍未找到 " + refreshed.selected.label + "。请确认安装是否完成，然后再次调用 opengis_decide（或选择填写路径/改用其他库/取消）。", draft: true, reason: "install-retry" });
				}
				// The tool appeared after the refresh: ask again with the refreshed plan.
				decision = refreshed;
			}
			return answer(decision, { next: "工具已找到但尚未确认：请从卡片选项中选择主选/备选/取消后再次调用 opengis_decide。", draft: true, reason: "install-retry" });
		}
	};
}

/**
 * Build the complete plugin runtime shared by the tool and the guard.
 *
 * @param options - { config, visibleSkills?, environment?, platform?, cwd?,
 *   home?, io?, run?, now?, userQuestions?, getContext?, intent?, prefs?,
 *   discovery?, dataRoot?, prefsFile?, prefsMemory? }.
 * @returns the runtime object with normalized config, intent, prefs, discovery and getContext.
 */
export function createPluginRuntime(options = {}) {
	const { config, error } = resolveConfig(options.config);
	const intent = options.intent ?? createIntentStore({ now: options.now });
	const prefs =
		options.prefs ??
		createPrefsStore({
			environment: options.environment,
			home: options.home,
			dataRoot: options.dataRoot,
			file: options.prefsFile,
			memory: options.prefsMemory,
			io: options.io
		});
	// Session-only preference overlay: entries confirmed during this session (for
	// example a filled path when remember.enabled is false) are visible to
	// discovery without ever being written to disk.
	const sessionPrefs = options.sessionPrefs ?? new Map();
	const sessionRuntimes = options.sessionRuntimes ?? new Map();
	const prefsView = {
		read() {
			const base = prefs.read();
			if (sessionPrefs.size === 0 && sessionRuntimes.size === 0) return base;
			const tools = { ...base.tools };
			for (const [library, entry] of sessionPrefs) tools[library] = { ...(tools[library] ?? {}), ...entry };
			const runtimes = { ...(base.runtimes ?? {}) };
			for (const [runtime, entry] of sessionRuntimes) runtimes[runtime] = { ...(runtimes[runtime] ?? {}), ...entry };
			return { ...base, tools, runtimes };
		}
	};
	const discovery =
		options.discovery ??
		createDiscovery({
			config,
			prefs: prefsView,
			environment: options.environment,
			platform: options.platform,
			cwd: options.cwd,
			home: options.home,
			io: options.io,
			run: options.run,
			now: options.now,
			knownDirs: options.knownDirs,
			bundleRoots: options.bundleRoots
		});
	const getContext = options.getContext ?? (() => ({ userQuestions: options.userQuestions }));
	return {
		config,
		configError: error,
		intent,
		prefs,
		sessionPrefs,
		sessionRuntimes,
		prefsView,
		discovery,
		visibleSkills: options.visibleSkills,
		getContext,
		environment: options.environment,
		platform: options.platform,
		cwd: options.cwd,
		home: options.home,
		io: options.io,
		run: options.run,
		now: options.now
	};
}
