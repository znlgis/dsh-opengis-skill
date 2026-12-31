/**
 * Decision engine: turns a user task plus optional explicit library/usage
 * into a concrete plan (primary choice, alternatives, environment evidence,
 * missing items and blockers) following rules G1-G4 of the upgrade plan.
 *
 * - G1 (no library named): score every visible skill recipe by capability
 *   fit, discovery availability and user preference, then propose a primary
 *   choice and up to two alternatives for confirmation.
 * - G2 (library named, no usage): lock the candidate pool to that library and
 *   its aliases; choose the concrete skill/usage from capability fit and the
 *   discovered environment; confirmation is still required.
 * - G3 (library and usage named): keep the usage verbatim, validate that the
 *   binary belongs to the locked library and that there is no blocker; when
 *   clean the plan is "direct" (no routine confirmation).
 * - G4 (named library unavailable): never switch silently; report missing
 *   items and checked locations and mark the plan as needing confirmation.
 *
 * The module is pure apart from reading the provided discovery snapshot, so
 * every rule is unit-testable with fixture snapshots.
 *
 * @module @dsh-gis/dsh-opengis-skill/advisor
 */

import { LIBRARIES, RECIPES, belowMinVersion, containsTerm, extractCapabilities, librariesOfBinary, matchLibraries, recipesOfLibrary, resolveLibraryName } from "./recipes.js";
import { librariesOfRuntime, runtimeLabel, runtimeOfLibrary, runtimesOfLibrary } from "./runtimes.js";
import { hasExplicitPath } from "./config.js";

/** Human labels for decision statuses. */
export const DECISION_STATUS = Object.freeze({
	CONFIRM: "needs-confirmation",
	DIRECT: "direct",
	INPUT: "needs-input"
});

/** Executables whose token in a request reads as concrete usage. */
export const USAGE_BINARIES = Object.freeze(["ogr2ogr", "ogrinfo", "gdalwarp", "gdal_translate", "gdalinfo", "gdalbuildvrt", "gdal_calc.py", "qgis_process", "grass", "pdal", "whitebox_tools", "projinfo", "cs2cs", "duckdb", "spatialite", "psql", "mapserv", "map2img", "rio", "daf", "geopipe-agent", "odm"]);

/** Plain-text imperative that introduces an explicit usage command. */
const USAGE_PREFIX = /(?:用|使用|采用|运行|执行|调用|改成|换成|改用|改为|通过|走|帮我跑)\s*(?:[A-Za-z0-9_.\/\\:-]+\s*(?:的\s*)?){0,2}["'“”‘’\x60]?\s*$/u;

/** Negated imperative ("不用/别用/不要运行 …") that must not read as explicit usage. */
const NEGATED_USAGE_PREFIX = /(?:(?<![能可])(?:不能|不可|不宜|不适合|无法|没法)|不|不要|别|勿|莫|无需|无须|不需要|不必|避免)\s*(?:再|继续)?\s*(?:用|使用|采用|运行|执行|调用|通过|走|帮我跑)?\s*(?:[A-Za-z0-9_.\/\\:-]+\s*(?:的\s*)?){0,2}["'“”‘’\x60]?\s*$/u;

/** Question/documentation cues before a command that mark it as an explanation. */
const EXPLANATION_BEFORE = /(?:解释|说明|介绍|讲解|文档|README|示例|例子|比如|例如|什么意思|含义|怎么用|如何用|用法(?:是|为|：|:)?)\s*$/iu;

/** Question/documentation cues right after a command that mark it as an explanation. */
const EXPLANATION_AFTER = /^\s*(?:[?？]|(?:是|指)?(?:什么意思|啥意思|是什么|怎么用|如何用|怎么使用|如何使用|怎么调用|如何调用|怎么跑|如何运行|有什么(?:用|区别|不同)|能做什么|是干什么的|做什么的|吗))/u;

/** Characters that end the argument tail of a plain-text usage span. */
const USAGE_TAIL_STOP = /[\n。；;\u4e00-\u9fff\uff00-\uffef\u3000-\u303f\x60]/u;

/** Argument tokens that only probe a tool instead of running it. */
const PROBE_ARG = /^(?:--version|--help|-v|-h|-V|-\?|-version|-help|-\?version|-\?help)$/iu;

/** Patterns that make a usage risky enough to ask for explicit confirmation. */
const RISKY_USAGE = [
	/\brm\s+-[rf]/iu,
	/\bdocker\s+compose\s+(?:down|rm)\b/iu,
	/\bdocker\s+(?:rm|rmi|system\s+prune)\b/iu,
	/\b(?:DROP|TRUNCATE)\s+(?:TABLE|DATABASE|SCHEMA)\b/iu,
	/\bDELETE\s+FROM\b/iu,
	/\boverwrite\b|--overwrite\b/iu,
	/\bsudo\b/iu,
	/\b(?:format|mkfs)\b/iu
];

/** Compare two strings by code point. */
function compareCodePoints(left, right) {
	return left < right ? -1 : left > right ? 1 : 0;
}

/** Return the last path segment of a token, with Windows separators handled. */
function basename(token) {
	const cleaned = String(token ?? "").split(String.fromCharCode(92)).join("/");
	const parts = cleaned.split("/");
	return parts[parts.length - 1] ?? "";
}

/**
 * Clean a raw usage candidate: drop clause punctuation and strip paired or
 * unbalanced wrapping quotes (ASCII double/single and Chinese curly quotes).
 *
 * @param raw - the raw span text.
 * @param before - text preceding the candidate, used to detect an opening quote.
 * @returns the cleaned usage string.
 */
function cleanUsageCandidate(raw, before) {
	let candidate = String(raw ?? "").trim().replace(/[\s,\uff0c\u3001;\uff1b\u3002\x60]+$/u, "");
	while (/[\u201d\u2019\u300d\u300f]$/u.test(candidate)) candidate = candidate.slice(0, -1).trimEnd();
	const opened = /["\u201c'\u2018]$/u.exec(before.trimEnd());
	const closing = opened === null ? undefined : { "\"": "\"", "\u201c": "\u201d", "'": "'", "\u2018": "\u2019" }[opened[0]];
	if (closing !== undefined && candidate.endsWith(closing) && !candidate.slice(0, -1).includes(closing)) candidate = candidate.slice(0, -1).trimEnd();
	for (const quote of ['"', "'"]) {
		let count = 0;
		for (const character of candidate) if (character === quote) count += 1;
		if (count % 2 === 1 && candidate.endsWith(quote)) candidate = candidate.slice(0, -1).trimEnd();
	}
	return candidate.replace(/[\s,\uff0c\u3001;\uff1b\u3002]+$/u, "");
}

/**
 * Build one usage candidate from a span when it names a known executable with
 * non-probe arguments.
 *
 * @param raw - raw command text.
 * @param before - text preceding the span.
 * @param after - text following the span.
 * @returns the cleaned usage string, or null.
 */
function usageCandidateOf(raw, before, after) {
	const candidate = cleanUsageCandidate(raw, before);
	const tokens = candidate.split(/\s+/u);
	const first = tokens[0] ?? "";
	const base = basename(first).toLowerCase().replace(/\.(?:exe|cmd|bat)$/iu, "");
	const rest = tokens.slice(1);
	if (!USAGE_BINARIES.includes(base)) return null;
	if (rest.length === 0 || rest.every((arg) => PROBE_ARG.test(arg))) return null;
	if (EXPLANATION_BEFORE.test(before) || EXPLANATION_AFTER.test(after)) return null;
	return candidate;
}

/**
 * Extract a concrete usage string written in the task, when present.
 *
 * Backtick-quoted commands win; otherwise only an explicit imperative
 * ("用/使用/运行 … <cmd>") followed by an executable token counts. Natural
 * language questions and explanations ("gdalwarp 怎么用", "解释一下 gdalwarp …",
 * "pdal translate 是什么意思？") are not treated as explicit usage, and wrapping
 * quotes are stripped from the result. A bare probe such as
 * "gdalinfo --version" is not treated as usage.
 *
 * @param task - the raw task text.
 * @returns the usage string, or null.
 */
export function parseUsageFromTask(task) {
	const text = String(task ?? "");
	const spans = [...text.matchAll(/\x60([^\x60]+)\x60/gu)];
	for (const span of spans) {
		const index = span.index ?? 0;
		const before = text.slice(0, index);
		const after = text.slice(index + span[0].length);
		const candidate = usageCandidateOf(span[1], before, after);
		if (candidate !== null) return candidate;
	}
	const insideSpan = (index) => spans.some((span) => index >= (span.index ?? 0) && index < (span.index ?? 0) + span[0].length);
	const ordered = [...USAGE_BINARIES].sort((left, right) => right.length - left.length);
	const pattern = new RegExp("(?<![A-Za-z0-9_-])(" + ordered.map(escapeRegExp).join("|") + ")(?![A-Za-z0-9_-])", "giu");
	for (const match of text.matchAll(pattern)) {
		const index = match.index ?? 0;
		if (insideSpan(index)) continue;
		const before = text.slice(0, index);
		if (NEGATED_USAGE_PREFIX.test(before) || !USAGE_PREFIX.test(before)) continue;
		let end = index + match[0].length;
		while (end < text.length && !USAGE_TAIL_STOP.test(text[end])) end += 1;
		const after = text.slice(end);
		if (EXPLANATION_AFTER.test(after)) continue;
		const candidate = cleanUsageCandidate(text.slice(index, end), before);
		const args = candidate.split(/\s+/u).slice(1);
		if (args.length === 0 || args.every((arg) => PROBE_ARG.test(arg))) continue;
		return candidate;
	}
	return null;
}

/** Escape one literal string for a regular expression. */
function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Resolve the explicitly designated library from the argument and the task.
 *
 * @param task - task text.
 * @param library - explicit library argument, when any.
 * @returns { library, source, unknown, ambiguous, candidates }.
 */
export function resolveDesignatedLibrary(task, library) {
	const explicit = typeof library === "string" && library.trim().length > 0 ? library.trim() : null;
	if (explicit !== null) {
		const canonical = resolveLibraryName(explicit);
		return {
			library: canonical ?? null,
			source: "argument",
			unknown: canonical === undefined ? explicit : null,
			ambiguous: false,
			candidates: canonical === undefined ? [] : [canonical]
		};
	}
	const text = String(task ?? "");
	const mentioned = matchLibraries(text);
	if (mentioned.length === 0) return { library: null, source: "none", unknown: null, ambiguous: false, candidates: [] };
	const quoteBefore = (index) => {
		const before = text.slice(Math.max(0, index - 2), index);
		return /[\u2018\u201c"'\x60]\s*$/u.test(before);
	};
	const imperative = mentioned.filter((match) => match.imperative && !match.negated);
	if (imperative.length > 0) {
		const unique = [...new Set(imperative.map((match) => match.library))];
		return { library: unique[0], source: "task", unknown: null, ambiguous: unique.length > 1, candidates: unique };
	}
	const active = mentioned.filter((match) => !match.negated);
	const plain = active.filter((match) => !quoteBefore(match.start));
	const pool = plain.length > 0 ? plain : active;
	const unique = [...new Set(pool.map((match) => match.library))];
	if (unique.length === 0) return { library: null, source: "none", unknown: null, ambiguous: false, candidates: [] };
	if (unique.length === 1) return { library: unique[0], source: "task", unknown: null, ambiguous: false, candidates: unique };
	return { library: null, source: "task", unknown: null, ambiguous: true, candidates: unique };
}

/**
 * Score one recipe against the request.
 *
 * @param recipe - the frozen recipe.
 * @param context - { task, capabilities, snapshot, config, explicitLibrary, usageBinary }.
 * @returns the numeric score and the matched capability list.
 */
function scoreRecipe(recipe, context) {
	const record = context.snapshot?.tools?.[recipe.library];
	const matched = recipe.capabilities.filter((capability) => context.capabilities.includes(capability));
	let score = 0;
	// Availability is the strongest signal after an explicit library lock.
	if (record?.found === true) score += 100;
	if (record?.source === "config") score += 8;
	else if (record?.source === "preference") score += 6;
	else if (record?.source === "path" || record?.source === "known-dir") score += 4;
	else if (record?.source === "python-import" || record?.source === "node-dep") score += 4;
	// Task fit.
	score += matched.length * 10;
	// Matching the task's primary capability is worth more than a secondary
	// one; the bonus follows task order instead of the recipe's tag order.
	for (const capability of matched) {
		const order = context.capabilities.indexOf(capability);
		if (order === 0) score += 2;
		else if (order === 1) score += 1;
	}
	for (const keyword of recipe.taskKeywords) {
		if (containsTerm(context.task, keyword)) score += 2;
	}
	// A usage token names the concrete binary/skill.
	if (context.usageBinary !== null) {
		if (recipe.binaries.includes(context.usageBinary)) score += 40;
		else if (librariesOfBinary(context.usageBinary).includes(recipe.library)) score += 12;
	}
	// Kind preference: runnable CLIs and Python bindings first, then node, then services.
	const kindScore = { cli: 6, python: 5, node: 4, service: 4, library: 2, meta: 1 };
	score += kindScore[recipe.kind] ?? 0;
	// User preference order and explicit config.
	const preferIndex = context.config?.prefer?.indexOf(recipe.library) ?? -1;
	if (preferIndex !== -1) score += 3 * (context.config.prefer.length - preferIndex);
	if (context.config?.tools !== undefined && Object.hasOwn(context.config.tools, recipe.library)) score += 5;
	// A configured runtime/bundle covers every library inside it: give the same
	// preference to each covered library so one OSGeo4W/QGIS/QGIS-LTS/Python/
	// Java/.NET path lifts all of its skills.
	if (runtimesOfLibrary(recipe.library).some((runtime) => context.config?.runtimes?.[runtime]?.path !== undefined)) score += 5;
	if (recipe.library === context.explicitLibrary) score += 30;
	return { score, matched };
}

/**
 * Pick the best recipe inside one library for the request.
 *
 * @param library - canonical library id.
 * @param context - scoring context.
 * @param visible - set of visible skill names.
 * @returns the chosen { recipe, matched, score }, or undefined when the library has no visible skill.
 */
function bestRecipeOfLibrary(library, context, visible) {
	let candidates = recipesOfLibrary(library).filter((recipe) => visible === null || visible.has(recipe.skill));
	if (context.usageBinary !== null) {
		const owned = candidates.filter((recipe) => recipe.binaries.includes(context.usageBinary));
		if (owned.length > 0) candidates = owned;
	}
	let best = null;
	for (const recipe of candidates) {
		const scored = scoreRecipe(recipe, context);
		if (best === null || scored.score > best.score || (scored.score === best.score && compareCodePoints(recipe.skill, best.recipe.skill) < 0)) {
			best = { recipe, ...scored };
		}
	}
	return best ?? undefined;
}

/**
 * Decide the execution mode for one recipe given discovery evidence.
 *
 * @param recipe - chosen recipe.
 * @param record - discovery record.
 * @param explicitUsage - explicit usage, when any.
 * @returns one of "cli" | "python" | "node" | "service" | "library" | "meta".
 */
function modeForRecord(recipe, record, explicitUsage) {
	if (typeof explicitUsage === "string" && explicitUsage.trim().length > 0) {
		const first = basename(explicitUsage.trim().split(/\s+/u)[0]).toLowerCase().replace(/\.(?:exe|cmd|bat)$/iu, "");
		if (recipe.pythonModules.length > 0 && /^(?:python|python3|py)(?:\.exe)?$/iu.test(first)) return "python";
		if (recipe.nodeModules.length > 0) return "node";
		if (recipe.binaries.length > 0) return "cli";
	}
	if (record?.source === "python-import") return "python";
	if (record?.source === "node-dep") return "node";
	return recipe.kind;
}

/**
 * Build the usage string for a chosen recipe and capability list.
 *
 * @param recipe - chosen recipe.
 * @param capabilities - matched capabilities in task order.
 * @param record - discovery record of the library.
 * @param explicitUsage - explicit usage string, preserved verbatim.
 * @returns { usage, mode }.
 */
export function planUsage(recipe, capabilities, record, explicitUsage) {
	if (typeof explicitUsage === "string" && explicitUsage.trim().length > 0) {
		const mode = modeForRecord(recipe, record, explicitUsage);
		return { usage: explicitUsage.trim(), mode };
	}
	const mode = modeForRecord(recipe, record, null);
	if (mode === "python" && typeof recipe.pythonUsage === "string" && recipe.pythonUsage.length > 0) {
		return { usage: recipe.pythonUsage, mode };
	}
	for (const capability of capabilities) {
		const usage = recipe.usage[capability];
		if (typeof usage === "string" && usage.length > 0) return { usage, mode };
	}
	return { usage: recipe.defaultUsage, mode };
}

/**
 * Build the missing-item description for one library.
 *
 * @param library - canonical library id.
 * @param record - discovery record.
 * @param recipe - representative recipe.
 * @returns the missing item object.
 */
function missingItem(library, record, recipe) {
	const images = recipe?.images ?? [];
	const docker = record?.images ?? {};
	const runtime = record?.runtime ?? runtimeOfLibrary(library) ?? null;
	return {
		library,
		label: LIBRARIES[library]?.label ?? library,
		kind: recipe?.kind ?? "cli",
		runtime,
		runtimeLabel: runtime === undefined ? null : runtimeLabel(runtime),
		runtimeEntry: runtime === null || runtime === undefined ? null : "runtimes." + runtime,
		runtimeAlternates: runtimesOfLibrary(library).map((id) => "runtimes." + id),
		binaries: [...(recipe?.binaries ?? [])],
		pythonModules: [...(recipe?.pythonModules ?? [])],
		nodeModules: [...(recipe?.nodeModules ?? [])],
		images: images.map((image) => ({ image, present: docker[image]?.present === true })),
		checked: [...(record?.checked ?? [])],
		installHint: recipe?.installHint ?? ""
	};
}

/**
 * Build the human reasons why the chosen plan was selected.
 *
 * @param recipe - chosen recipe.
 * @param matched - matched capability ids.
 * @param record - discovery record.
 * @param designated - resolveDesignatedLibrary() result.
 * @param config - normalized config.
 * @returns the reason lines.
 */
function buildWhy(recipe, matched, record, designated, config) {
	const why = [];
	if (matched.length > 0) why.push("任务能力：" + matched.join(", "));
	else why.push("任务关键词匹配：" + LIBRARIES[recipe.library].label);
	if (designated.library === recipe.library && designated.source === "task") why.push("请求中明确指定使用 " + LIBRARIES[recipe.library].label);
	if (designated.library === recipe.library && designated.source === "argument") why.push("调用参数明确指定库：" + LIBRARIES[recipe.library].label);
	const configured = config?.tools?.[recipe.library];
	if (configured !== undefined) why.push("静态配置指定了该工具的路径或根目录");
	const runtimeLines = runtimesOfLibrary(recipe.library);
	const configuredRuntime = runtimeLines.find((line) => config?.runtimes?.[line]?.path !== undefined) ?? runtimeLines.find((line) => config?.runtimes?.[line]?.env !== undefined);
	if (configuredRuntime !== undefined && record?.source === "config") why.push("由已配置的" + runtimeLabel(configuredRuntime) + "提供（同一运行时/套装覆盖 " + librariesOfRuntime(configuredRuntime).length + " 个库）");
	else if (record?.source === "preference") why.push("使用此前确认并记住的本机路径");
	else if (record?.source === "config" && configured === undefined) why.push("在配置的搜索路径中发现");
	else if (record?.source === "path") why.push("在 PATH 中发现");
	else if (record?.source === "known-dir") why.push("在常见安装目录中发现");
	else if (record?.source === "python-import") why.push("通过 Python 绑定发现（" + (record.python?.module ?? "") + "）");
	else if (record?.source === "node-dep") why.push("在工作区 Node 依赖中发现（" + (record.node?.module ?? "") + "）");
	else if (record?.source === "skill") why.push("随包索引技能，无需本机工具");
	if (record?.found === true) why.push("本机已安装且版本匹配");
	else why.push("本机未找到可执行文件/绑定");
	return why;
}

/**
 * Describe one alternative candidate and its tradeoff.
 *
 * @param recipe - alternative recipe.
 * @param snapshot - discovery snapshot.
 * @param matchedCount - capability matches.
 * @returns the alternative entry.
 */
function alternativeOf(recipe, snapshot, matchedCount) {
	const record = snapshot?.tools?.[recipe.library];
	const found = record?.found === true;
	const env = found ? "本机可用（来源：" + record.source + "）" : "本机未找到；需要先配置或安装（" + (recipe.installHint || "见文档") + "）";
	const tradeoff = (matchedCount > 0 ? "可覆盖 " + matchedCount + " 项任务能力；" : "能力仅部分匹配；") + env;
	return {
		library: recipe.library,
		label: LIBRARIES[recipe.library]?.label ?? recipe.library,
		skill: recipe.skill,
		found,
		source: record?.source ?? "missing",
		tradeoff
	};
}

/**
 * Score every visible, non-meta recipe and sort by score then skill name.
 *
 * @param context - scoring context.
 * @param visible - set of visible skill names, or null for the whole catalog.
 * @returns scored { recipe, score, matched } entries.
 */
function scoredMatches(context, visible) {
	const allMatches = [];
	for (const recipe of Object.values(RECIPES)) {
		if (visible !== null && !visible.has(recipe.skill)) continue;
		if (recipe.kind === "meta") continue;
		allMatches.push({ recipe, ...scoreRecipe(recipe, context) });
	}
	allMatches.sort((left, right) => right.score - left.score || compareCodePoints(left.recipe.skill, right.recipe.skill));
	return allMatches;
}

/**
 * Derive up to two alternative libraries from scored matches, never repeating
 * the primary library or each other.
 *
 * @param matches - scored matches.
 * @param excludedLibraries - libraries that must not appear as alternatives.
 * @param snapshot - discovery snapshot.
 * @returns alternative entries.
 */
function alternativesFrom(matches, excludedLibraries, snapshot) {
	const alternatives = [];
	const seenLibraries = new Set(excludedLibraries);
	for (const match of matches) {
		if (seenLibraries.has(match.recipe.library)) continue;
		seenLibraries.add(match.recipe.library);
		alternatives.push(alternativeOf(match.recipe, snapshot, match.matched.length));
		if (alternatives.length >= 2) break;
	}
	return alternatives;
}

/**
 * Describe a candidate library whose skills were trimmed out of the catalog.
 *
 * @param library - canonical library id.
 * @returns an alternative entry that explains the configuration trim.
 */
function trimmedAlternativeOf(library) {
	const skill = recipesOfLibrary(library)[0]?.skill ?? library;
	return {
		library,
		label: LIBRARIES[library]?.label ?? library,
		skill,
		found: false,
		source: "trimmed",
		tradeoff: "当前配置的 skills/groups 裁剪掉了该库的技能，无法加载；需放宽裁剪后才能使用。"
	};
}

/**
 * Reduce a discovery snapshot to compact evidence per library.
 *
 * @param snapshot - discovery snapshot.
 * @returns { <library>: { found, source, version, path, root } }.
 */
function summarize(snapshot) {
	const out = {};
	for (const [library, record] of Object.entries(snapshot?.tools ?? {})) {
		const first = Object.entries(record.binaries ?? {})[0];
		out[library] = {
			found: record.found === true,
			source: record.source,
			version: first?.[1]?.version ?? record.python?.version ?? record.node?.version ?? null,
			path: first?.[1]?.path ?? record.python?.interpreter ?? null,
			root: record.root ?? null
		};
	}
	return out;
}

/** Return the binaries map of a discovery record: executable name to path. */
function binariesOf(record) {
	const out = {};
	for (const [binary, info] of Object.entries(record?.binaries ?? {})) {
		if (typeof info?.path === "string") out[binary] = info.path;
	}
	return out;
}

/** Return the first discovered version of a record. */
function firstVersion(record) {
	const first = Object.values(record?.binaries ?? {})[0];
	return first?.version ?? record?.python?.version ?? record?.node?.version ?? null;
}

/**
 * Build the "next" guidance for a direct (already designated) plan.
 *
 * @param selected - the selected plan.
 * @returns the guidance sentence.
 */
export function directNext(selected) {
	const pathHint = Object.keys(selected.binaries).length > 0 ? "（可执行文件：" + Object.values(selected.binaries).join(", ") + "）" : "";
	return "直接按用户指定的库与用法执行；加载技能 \"" + selected.skill + "\"" + pathHint + "，用法保持原样：" + selected.usage + "；产物按 common.md 验证。";
}

/**
 * Build the "next" guidance for a confirmed plan.
 *
 * @param selected - the selected plan.
 * @param remembered - whether the preference was persisted.
 * @returns the guidance sentence.
 */
export function confirmedNext(selected, remembered) {
	const envHint = Object.keys(selected.env).length > 0 ? "；为本次调用注入环境变量 " + Object.entries(selected.env).map(([name, value]) => name + "=" + value).join(" ") : "";
	return (
		"加载技能 \"" +
		selected.skill +
		"\" 并按已确认方案执行：" +
		selected.usage +
		"；可执行文件：" +
		(Object.keys(selected.binaries).length > 0 ? Object.values(selected.binaries).join(", ") : selected.mode === "python" ? (selected.python?.interpreter ?? "python") : "见用法") +
		envHint +
		(remembered ? "；已记住该工具偏好" : "") +
		"；产物按 common.md 验证。"
	);
}

/**
 * Run the decision for one request.
 *
 * @param input - { task, library?, usage?, config, snapshot, visibleSkills?, now? }.
 * @returns the decision object.
 */
export function decide(input) {
	const task = typeof input?.task === "string" ? input.task.trim() : "";
	const libraryArg = typeof input?.library === "string" && input.library.trim().length > 0 ? input.library.trim() : null;
	const usageArg = typeof input?.usage === "string" && input.usage.trim().length > 0 ? input.usage.trim() : null;
	const config = input?.config ?? { tools: {}, discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 }, prefer: [], remember: { enabled: true } };
	const snapshot = input?.snapshot ?? { tools: {} };
	const visible = Array.isArray(input?.visibleSkills) ? new Set(input.visibleSkills) : null;
	const capabilities = extractCapabilities(task);
	const designated = resolveDesignatedLibrary(task, libraryArg);
	const parsedUsage = usageArg ?? parseUsageFromTask(task);
	const usageBinary =
		parsedUsage === null
			? null
			: (() => {
					const first = basename(parsedUsage.split(/\s+/u)[0]).toLowerCase().replace(/\.(?:exe|cmd|bat)$/iu, "");
					return librariesOfBinary(first).length > 0 ? first : null;
				})();
	const context = { task: task.toLowerCase(), capabilities, snapshot, config, explicitLibrary: designated.library, usageBinary };
	const request = {
		task: task.length > 0 ? task : null,
		library: libraryArg ?? designated.library,
		usage: parsedUsage,
		capabilities,
		mentioned: designated.candidates,
		ambiguous: designated.ambiguous,
		unknownLibrary: designated.unknown
	};
	const environment = summarize(snapshot);
	const base = {
		status: DECISION_STATUS.CONFIRM,
		request,
		selected: null,
		alternatives: [],
		environment,
		missing: [],
		blockers: [],
		risks: [],
		needsConfirmation: true,
		canDirect: false
	};

	if (task.length === 0 && libraryArg === null) {
		return { ...base, status: DECISION_STATUS.INPUT, blockers: ["缺少任务描述：请提供 task，或使用 inspect: true 只读查看本机工具发现。"], next: "补充任务描述后重新调用 opengis_decide。" };
	}

	// Unknown explicit library -> report it without switching to any other library.
	if (designated.unknown !== null) {
		return {
			...base,
			status: DECISION_STATUS.INPUT,
			request,
			missing: [{ library: designated.unknown, label: designated.unknown, kind: "unknown", binaries: [], pythonModules: [], nodeModules: [], images: [], checked: [], installHint: "指定的是未知库名；已知库见 inspect 返回的 tools。", available: Object.keys(LIBRARIES) }],
			blockers: ["未知的库 \"" + designated.unknown + "\"：没有匹配的内置技能/配方，请确认名称或改用已支持的库。"],
			next: "请更正 library 参数，或先运行 inspect 查看可用的库。"
		};
	}

	// Ambiguous mentions with no clear designation: ask the user which library to use.
	if (designated.library === null && designated.ambiguous) {
		const allMatches = scoredMatches(context, visible);
		const byLibrary = new Map();
		for (const match of allMatches) {
			if (!byLibrary.has(match.recipe.library)) byLibrary.set(match.recipe.library, match);
		}
		const alternatives = designated.candidates.map((library) => {
			const match = byLibrary.get(library);
			return match === undefined ? trimmedAlternativeOf(library) : alternativeOf(match.recipe, snapshot, match.matched.length);
		});
		const labels = designated.candidates.map((id) => LIBRARIES[id].label).join("、");
		return {
			...base,
			status: DECISION_STATUS.INPUT,
			request,
			alternatives,
			blockers: [
				"任务同时提到了多个库（" + labels + "），无法确定主选。",
				"请在 library 参数中指定一个主选库（候选：" + labels + "），或改写任务用“用/使用 <库>”明确指定后再调用 opengis_decide。"
			],
			next: "请用 library 参数指定主选库（候选：" + labels + "）后重新调用 opengis_decide，或改写任务明确指定。"
		};
	}

	let chosen = null;
	let candidates = [];
	const allMatches = scoredMatches(context, visible);
	if (designated.library !== null) {
		// Hard lock: only recipes of the designated library may be primary. Other
		// libraries are offered as alternatives only so the user can actively pick
		// one; the engine never switches by itself. A skill trimmed out by the
		// configured catalog is never selected: the plan stops at needs-input with
		// an explicit trim blocker instead of naming a skill that cannot be loaded.
		const libraryRecipes = recipesOfLibrary(designated.library);
		const trimmedSkills = visible === null ? [] : libraryRecipes.filter((recipe) => !visible.has(recipe.skill)).map((recipe) => recipe.skill);
		const best = bestRecipeOfLibrary(designated.library, context, visible);
		const usageSkill = usageBinary === null ? undefined : libraryRecipes.find((recipe) => recipe.binaries.includes(usageBinary));
		const usageTrimmed = usageSkill === undefined || (visible !== null && !visible.has(usageSkill.skill));
		if (best === undefined || (usageSkill !== undefined && usageTrimmed)) {
			const label = LIBRARIES[designated.library].label;
			const blockers = [];
			if (trimmedSkills.length > 0) blockers.push("指定库 " + label + " 的技能（" + trimmedSkills.join("、") + "）已被当前插件配置的 skills/groups 裁剪，无法加载执行。");
			if (usageSkill !== undefined && usageTrimmed) blockers.push("指定用法中的可执行文件 \"" + usageBinary + "\" 属于技能 \"" + usageSkill.skill + "\"，该技能已被当前插件配置裁剪，无法按原样执行。");
			if (usageSkill === undefined && usageBinary !== null) blockers.push("指定用法中的可执行文件 \"" + usageBinary + "\" 不属于 " + label + " 的任何可见技能。");
			return {
				...base,
				status: DECISION_STATUS.INPUT,
				request,
				alternatives: alternativesFrom(allMatches, [designated.library], snapshot),
				blockers,
				next: "请放宽插件配置的 skills/groups 裁剪后重新调用 opengis_decide，或改用当前可见的备选库（见 alternatives）。"
			};
		}
		chosen = best.recipe;
		candidates = allMatches.filter((match) => match.recipe.library !== designated.library);
	} else if (allMatches.length > 0) {
		chosen = allMatches[0].recipe;
		candidates = allMatches.filter((match) => match.recipe.library !== chosen.library);
	}

	if (chosen === null) {
		return {
			...base,
			status: DECISION_STATUS.INPUT,
			blockers: ["没有匹配到可用的技能配方（任务能力：" + (capabilities.length > 0 ? capabilities.join(", ") : "未识别") + "），可能是当前配置裁剪掉了相关技能。"],
			next: "请补充任务细节、放宽插件配置的 skills/groups 裁剪，或运行 inspect 查看可用工具。"
		};
	}

	const record = snapshot?.tools?.[chosen.library];
	const matched = chosen.capabilities.filter((capability) => capabilities.includes(capability));
	const plan = planUsage(chosen, matched, record, parsedUsage);
	const selected = {
		library: chosen.library,
		label: LIBRARIES[chosen.library]?.label ?? chosen.library,
		skill: chosen.skill,
		mode: plan.mode,
		runtime: record?.runtime ?? runtimeOfLibrary(chosen.library) ?? null,
		binaries: binariesOf(record),
		env: { ...(record?.env ?? {}) },
		usage: plan.usage,
		why: buildWhy(chosen, matched, record, designated, config)
	};
	if (plan.mode === "python" && record?.python !== null && record?.python !== undefined) selected.python = { interpreter: record.python.interpreter, module: record.python.module, version: record.python.version };
	if (plan.mode === "node" && record?.node !== null && record?.node !== undefined) selected.node = { module: record.node.module, version: record.node.version };
	if (typeof chosen.pythonUsage === "string" && record?.source === "python-import" && parsedUsage === null) selected.usage = chosen.pythonUsage;

	const alternatives = alternativesFrom(candidates, [chosen.library], snapshot);

	// Missing items and configured-path problems.
	const missing = [];
	const blockers = [];
	const risks = [];
	const configuredExplicit = hasExplicitPath(config, chosen.library);
	const chosenRuntime = record?.runtime ?? runtimeOfLibrary(chosen.library) ?? null;
	const runtimeEntryHint = runtimesOfLibrary(chosen.library).length > 0 ? " 可填写 runtimes." + runtimesOfLibrary(chosen.library).join(" 或 runtimes.") + "，或在面板“运行时与工具”页配置。" : "";
	if (record?.found !== true) {
		missing.push(missingItem(chosen.library, record, chosen));
		if (configuredExplicit) blockers.push("静态配置里为 " + selected.label + (chosenRuntime === null ? "" : "（" + chosenRuntime + "）") + " 指定的路径在本机不存在（已检查：" + ((record?.checked ?? []).join("; ") || "config") + "）。" + runtimeEntryHint);
		else blockers.push(selected.label + " 在本机未发现（已检查：" + ((record?.checked ?? []).join("; ") || "PATH、常见安装目录、Python/Node 绑定") + "）。" + runtimeEntryHint);
	} else if (configuredExplicit && record?.source !== "config" && record?.source !== "preference" && record?.source !== "missing") {
		blockers.push("静态配置里为 " + selected.label + " 指定的路径不可用，实际回退到 " + record.source + " 发现的路径。");
	}
	if (record?.found === true && record?.source !== "skill") {
		const version = firstVersion(record);
		if (chosen.minVersion !== undefined && version !== null && belowMinVersion(version, chosen.minVersion)) {
			blockers.push("发现版本 " + version + " 低于配方要求的最低版本 " + chosen.minVersion + "；" + (chosen.versionHint ?? "请升级或改用兼容旧版的命令。"));
		}
	}
	if (parsedUsage !== null && usageBinary !== null) {
		const owners = librariesOfBinary(usageBinary);
		if (!owners.includes(chosen.library)) {
			blockers.push("指定用法中的可执行文件 \"" + usageBinary + "\" 不属于 " + selected.label + "（属于：" + owners.map((id) => LIBRARIES[id].label).join("、") + "）。");
		}
	}
	if (parsedUsage !== null && RISKY_USAGE.some((pattern) => pattern.test(parsedUsage))) {
		risks.push("用法可能覆盖数据或执行破坏性操作，确认前请核对目标路径与影响范围。");
	}
	if (parsedUsage !== null && /(?:^|[\s;&|])(?:rm|mv)\s/iu.test(parsedUsage)) {
		risks.push("用法包含文件移动/删除操作，请确认目标路径。");
	}
	if (designated.ambiguous) blockers.push("任务同时提到多个库，主选按最先出现的祈使指定解析为 " + selected.label + "，请在确认卡片中核对或改选。");

	const direct = designated.library !== null && parsedUsage !== null && chosen.library === designated.library && missing.length === 0 && blockers.length === 0 && risks.length === 0 && usageBinary !== null && librariesOfBinary(usageBinary).includes(chosen.library);
	return {
		status: direct ? DECISION_STATUS.DIRECT : DECISION_STATUS.CONFIRM,
		request,
		selected,
		alternatives,
		environment,
		missing,
		blockers,
		risks,
		needsConfirmation: !direct,
		canDirect: direct,
		next: direct ? directNext(selected) : "请用户确认方案后执行（或按缺失/取消选项处理）。"
	};
}

export { containsTerm };
