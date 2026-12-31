/**
 * Plugin configuration for the OpenGIS skill pack.
 *
 * The user-facing configuration is deliberately small: the 45 skills need
 * about ten runtime/bundle paths, not 45 tool paths. The fields are:
 *
 * - "runtimes": the primary configuration. One entry per runtime or bundle
 *   (python, java, dotnet, docker, node, osgeo4w, qgis, qgis-ltr, whitebox,
 *   duckdb, opengis-daf), each accepting either a path string or an object
 *   with "path"/"root" and "env".
 * - "tools": per-library override for advanced cases, keyed by a canonical
 *   library id (or an alias, normalized to the id); fields are "root",
 *   "binaries" (executable base name -> absolute path, validated against the
 *   library's owned executables) and "env".
 * - "discovery": auto toggle, extra search paths, probe timeout (1..60000 ms)
 *   and cache TTL (0..86400000 ms).
 * - "prefer": preferred library order used as a tie-breaker.
 * - "remember": whether the confirmation card may offer to persist a preference.
 * - "scenario"/"groups"/"skills"/"exclude": catalog trimming.
 *
 * Every field is optional, unknown top-level keys and malformed values are
 * rejected loudly, and a configured path that does not exist on disk is NOT a
 * configuration error: discovery marks that runtime unavailable and reports it.
 *
 * @module @dsh-gis/dsh-opengis-skill/config
 */

import { normalizeSelection } from "./taxonomy.js";
import { isSensitiveEnv } from "./prefs.js";
import { LIBRARIES, libraryIds, recipesOfLibrary, resolveLibraryName } from "./recipes.js";
import { RUNTIME_DEFS, RUNTIME_IDS, librariesOfRuntime, resolveRuntimeName, runtimesOfLibrary } from "./runtimes.js";

/** Runtime ids whose config entry may carry additional fields. */
export const EXTRA_TOOL_IDS = Object.freeze(["docker"]);

/** Top-level plugin config fields; anything else is rejected. */
export const CONFIG_FIELDS = Object.freeze(["scenario", "groups", "skills", "exclude", "runtimes", "tools", "discovery", "prefer", "remember"]);

/** Upper bounds for discovery timings (one minute per probe, one day of cache). */
export const MAX_PROBE_TIMEOUT_MS = 60000;
export const MAX_CACHE_TTL_MS = 86400000;

/** Default discovery policy. */
export const DEFAULT_DISCOVERY = Object.freeze({
	auto: true,
	extraPaths: Object.freeze([]),
	probeTimeoutMs: 3000,
	cacheTtlMs: 300000
});

/** Default remember policy. */
export const DEFAULT_REMEMBER = Object.freeze({ enabled: true });

/** Discovery fields; anything else inside "discovery" is rejected. */
const DISCOVERY_FIELDS = Object.freeze(["auto", "extraPaths", "probeTimeoutMs", "cacheTtlMs"]);

/** Per-tool configuration fields; anything else is rejected. */
const TOOL_FIELDS = Object.freeze(["root", "binaries", "env"]);

/** Runtime configuration fields. "path" and "root" are synonyms. */
const RUNTIME_FIELDS = Object.freeze(["path", "root", "env"]);

/** Remember fields; anything else is rejected. */
const REMEMBER_FIELDS = Object.freeze(["enabled"]);

/** Report whether a value is a plain object (not null, not an array). */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normalize one configured path: trim whitespace and strip one pair of wrapping
 * single or double quotes. Returns undefined when nothing remains.
 *
 * @param value - the raw path value.
 * @returns the normalized path, or undefined for empty input.
 */
export function normalizeConfiguredPath(value) {
	if (typeof value !== "string") return undefined;
	let text = value.trim();
	if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
		text = text.slice(1, -1).trim();
	}
	return text.length > 0 ? text : undefined;
}

/**
 * Throw one configuration error with the stable plugin prefix.
 *
 * @param message - the full detail after the prefix.
 * @returns never.
 */
function fail(message) {
	throw new Error("opengis-skill: plugin config " + message);
}

/**
 * Read one optional directory/path list.
 *
 * @param value - the raw value.
 * @param label - the field label used in error messages.
 * @returns a fresh string array.
 */
function readPaths(value, label) {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		fail('field "' + label + '" must be an array of non-empty strings');
	}
	const out = [];
	for (const entry of value) {
		const normalized = normalizeConfiguredPath(entry);
		if (normalized === undefined) fail('field "' + label + '" must be an array of non-empty strings');
		out.push(normalized);
	}
	return out;
}

/** Validate one env map: plain NAME: string entries without credentials. */
function readEnv(value, label) {
	if (value === undefined) return undefined;
	if (!isRecord(value)) fail('field "' + label + '" must be an object of environment variables');
	for (const [name, envValue] of Object.entries(value)) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) || typeof envValue !== "string") {
			fail('field "' + label + '" must map variable names to string values');
		}
		if (isSensitiveEnv(name, envValue)) {
			fail('field "' + label + '" rejects sensitive environment variable "' + name + '" (credentials and tokens are never stored or injected)');
		}
	}
	return { ...value };
}

/**
 * Collect the executable base names one library (or extra tool) owns, derived
 * from the recipe table and the runtime definitions so newly added recipe
 * binaries (for example ogrinfo) are accepted without hardcoding a list.
 *
 * @param library - canonical library id or an EXTRA_TOOL_IDS id.
 * @returns lowercased executable names (including extension-stripped forms).
 */
export function ownedExecutableNames(library) {
	const names = new Set();
	const add = (name) => {
		if (typeof name !== "string") return;
		const lower = name.trim().toLowerCase();
		if (lower.length === 0) return;
		names.add(lower);
		names.add(lower.replace(/\.(?:exe|cmd|bat|com)$/iu, ""));
	};
	const addRuntime = (runtime) => {
		const def = RUNTIME_DEFS[runtime];
		if (def === undefined) return;
		for (const binary of def.binaries ?? []) add(binary);
		for (const wrapper of def.wrappers ?? []) add(wrapper);
	};
	if (EXTRA_TOOL_IDS.includes(library)) {
		addRuntime(library);
		for (const covered of librariesOfRuntime(library)) {
			for (const recipe of recipesOfLibrary(covered)) for (const binary of recipe.binaries) add(binary);
		}
		return [...names];
	}
	for (const recipe of recipesOfLibrary(library)) for (const binary of recipe.binaries) add(binary);
	for (const runtime of runtimesOfLibrary(library)) addRuntime(runtime);
	return [...names];
}

/**
 * Normalize the "runtimes" field.
 *
 * Each runtime accepts:
 * - a non-empty path string (an executable, a bin directory or an install
 *   root); "node" accepts a workspace directory;
 * - an object with "path" (or its synonym "root") and an optional "env" map.
 *
 * @param raw - the raw runtimes value.
 * @returns the normalized runtimes map keyed by canonical runtime id. Each
 *   entry has "path" and, when given, "env".
 */
export function normalizeRuntimes(raw) {
	if (raw === undefined) return {};
	if (!isRecord(raw)) fail('field "runtimes" must be an object keyed by runtime id');
	const out = {};
	for (const [key, value] of Object.entries(raw)) {
		const runtime = resolveRuntimeName(key);
		if (runtime === undefined) fail('field "runtimes" names unknown runtime "' + key + '"; known runtimes are ' + RUNTIME_IDS.join(", "));
		const entry = {};
		if (typeof value === "string") {
			const normalized = normalizeConfiguredPath(value);
			if (normalized === undefined) fail('field "runtimes.' + key + '" must be a non-empty path string');
			entry.path = normalized;
		} else if (isRecord(value)) {
			for (const field of Object.keys(value)) {
				if (!RUNTIME_FIELDS.includes(field)) fail('field "runtimes.' + key + '" has unknown field "' + field + '"');
			}
			const path = value.path ?? value.root;
			if (path !== undefined) {
				const normalized = normalizeConfiguredPath(path);
				if (normalized === undefined) fail('field "runtimes.' + key + '.path" must be a non-empty string');
				entry.path = normalized;
			}
			const env = readEnv(value.env, "runtimes." + key + ".env");
			if (env !== undefined && Object.keys(env).length > 0) entry.env = env;
			if (Object.keys(entry).length === 0) fail('field "runtimes.' + key + '" must configure at least a path or env');
		} else {
			fail('field "runtimes.' + key + '" must be a path string or an object with path/env');
		}
		if (Object.hasOwn(out, runtime)) fail('field "runtimes" configures the runtime "' + runtime + '" more than once (duplicate alias "' + key + '")');
		out[runtime] = entry;
	}
	return out;
}

/**
 * Normalize the "tools" field: the per-library override.
 *
 * The key may be a canonical library id or a known alias/skill name; it is
 * stored under the canonical library id. Each entry may carry "root" (a
 * directory string), "binaries" (a map of executable base name to absolute
 * path) and "env" (a map of environment variable name to string value).
 *
 * @param raw - the raw tools value.
 * @returns the normalized tools map keyed by canonical library id.
 */
export function normalizeTools(raw) {
	if (raw === undefined) return {};
	if (!isRecord(raw)) fail('field "tools" must be an object keyed by tool/library id');
	const out = {};
	for (const [key, value] of Object.entries(raw)) {
		const library = EXTRA_TOOL_IDS.includes(key.toLowerCase()) ? key.toLowerCase() : resolveLibraryName(key);
		if (library === undefined) {
			fail('field "tools" names unknown tool "' + key + '"; known tools are ' + [...libraryIds(), ...EXTRA_TOOL_IDS].join(", "));
		}
		if (!isRecord(value)) fail('field "tools.' + key + '" must be an object with optional root/binaries/env');
		for (const field of Object.keys(value)) {
			if (!TOOL_FIELDS.includes(field)) fail('field "tools.' + key + '" has unknown field "' + field + '"');
		}
		const entry = {};
		if (value.root !== undefined) {
			const root = normalizeConfiguredPath(value.root);
			if (root === undefined) fail('field "tools.' + key + '.root" must be a non-empty string');
			entry.root = root;
		}
		if (value.binaries !== undefined) {
			if (!isRecord(value.binaries)) fail('field "tools.' + key + '.binaries" must be an object of executable paths');
			const owned = new Set(ownedExecutableNames(library));
			for (const [binary, path] of Object.entries(value.binaries)) {
				const normalizedPath = normalizeConfiguredPath(path);
				if (binary.trim().length === 0 || normalizedPath === undefined) {
					fail('field "tools.' + key + '.binaries" must map executable names to non-empty path strings');
				}
				if (!owned.has(binary.trim().toLowerCase())) {
					fail('field "tools.' + key + '.binaries" names unknown executable "' + binary + '" for ' + library + '; owned executables are ' + [...owned].sort().join(", "));
				}
			}
			entry.binaries = Object.fromEntries(Object.entries(value.binaries).map(([binary, path]) => [binary.trim(), normalizeConfiguredPath(path)]));
		}
		if (value.env !== undefined) {
			entry.env = readEnv(value.env, "tools." + key + ".env");
		}
		if (Object.hasOwn(out, library)) fail('field "tools" configures the library "' + library + '" more than once (duplicate alias "' + key + '")');
		out[library] = entry;
	}
	return out;
}

/**
 * Normalize the "discovery" field.
 *
 * @param raw - the raw discovery value.
 * @returns {auto, extraPaths, probeTimeoutMs, cacheTtlMs}.
 */
export function normalizeDiscovery(raw) {
	if (raw === undefined) return { auto: DEFAULT_DISCOVERY.auto, extraPaths: [], probeTimeoutMs: DEFAULT_DISCOVERY.probeTimeoutMs, cacheTtlMs: DEFAULT_DISCOVERY.cacheTtlMs };
	if (!isRecord(raw)) fail('field "discovery" must be an object');
	for (const field of Object.keys(raw)) {
		if (!DISCOVERY_FIELDS.includes(field)) fail('field "discovery" has unknown field "' + field + '"');
	}
	const auto = raw.auto ?? DEFAULT_DISCOVERY.auto;
	if (typeof auto !== "boolean") fail('field "discovery.auto" must be a boolean');
	const extraPaths = readPaths(raw.extraPaths, "discovery.extraPaths");
	const probeTimeoutMs = raw.probeTimeoutMs ?? DEFAULT_DISCOVERY.probeTimeoutMs;
	if (!Number.isInteger(probeTimeoutMs) || probeTimeoutMs < 1 || probeTimeoutMs > MAX_PROBE_TIMEOUT_MS) fail('field "discovery.probeTimeoutMs" must be an integer between 1 and ' + MAX_PROBE_TIMEOUT_MS);
	const cacheTtlMs = raw.cacheTtlMs ?? DEFAULT_DISCOVERY.cacheTtlMs;
	if (!Number.isInteger(cacheTtlMs) || cacheTtlMs < 0 || cacheTtlMs > MAX_CACHE_TTL_MS) fail('field "discovery.cacheTtlMs" must be an integer between 0 and ' + MAX_CACHE_TTL_MS);
	return { auto, extraPaths, probeTimeoutMs, cacheTtlMs };
}

/**
 * Normalize the "prefer" field: an ordered list of library ids.
 *
 * @param raw - the raw prefer value.
 * @returns the canonical library ids, deduplicated in order.
 */
export function normalizePrefer(raw) {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string" || entry.trim().length === 0)) {
		fail('field "prefer" must be an array of library ids');
	}
	const out = [];
	for (const name of raw) {
		const library = resolveLibraryName(name);
		if (library === undefined) fail('field "prefer" names unknown tool "' + name + '"; known tools are ' + libraryIds().join(", "));
		if (!out.includes(library)) out.push(library);
	}
	return out;
}

/**
 * Normalize the "remember" field.
 *
 * @param raw - the raw remember value.
 * @returns {enabled: boolean}.
 */
export function normalizeRemember(raw) {
	if (raw === undefined) return { enabled: DEFAULT_REMEMBER.enabled };
	if (!isRecord(raw)) fail('field "remember" must be an object');
	for (const field of Object.keys(raw)) {
		if (!REMEMBER_FIELDS.includes(field)) fail('field "remember" has unknown field "' + field + '"');
	}
	const enabled = raw.enabled ?? DEFAULT_REMEMBER.enabled;
	if (typeof enabled !== "boolean") fail('field "remember.enabled" must be a boolean');
	return { enabled };
}

/**
 * Validate and normalize the whole plugin config.
 *
 * The catalog selection ("scenario"/"groups"/"skills"/"exclude") is computed
 * only when the skill catalog is supplied, because the original four fields
 * are validated by normalizeSelection() against the bundled skills.
 *
 * @param config - the raw plugin config, possibly undefined.
 * @param skills - optional catalog entries used to compute the selection.
 * @returns { selection?, runtimes, tools, discovery, prefer, remember }.
 * @throws when an unknown field names an unknown runtime/tool, or a field has the wrong type.
 */
export function normalizeConfig(config, skills) {
	if (config !== undefined && !isRecord(config)) fail("must be an object");
	const raw = config ?? {};
	for (const field of Object.keys(raw)) {
		if (!CONFIG_FIELDS.includes(field)) fail('has unknown field "' + field + '"; known fields are ' + CONFIG_FIELDS.join(", "));
	}
	const normalized = {
		runtimes: normalizeRuntimes(raw.runtimes),
		tools: normalizeTools(raw.tools),
		discovery: normalizeDiscovery(raw.discovery),
		prefer: normalizePrefer(raw.prefer),
		remember: normalizeRemember(raw.remember)
	};
	if (skills !== undefined) normalized.selection = normalizeSelection(raw, skills);
	return normalized;
}

/**
 * Report whether one canonical library id is explicitly configured by either
 * a per-library "tools" entry or its covering runtime's "runtimes" entry.
 *
 * @param config - the normalized config (or undefined).
 * @param library - canonical library id.
 * @returns whether a configuration entry covers the library.
 */
export function isConfiguredTool(config, library) {
	if (config?.tools !== undefined && Object.hasOwn(config.tools, library)) return true;
	for (const runtime of runtimesOfLibrary(library)) {
		const entry = config?.runtimes?.[runtime];
		if (entry !== undefined && (entry.path !== undefined || entry.env !== undefined)) return true;
	}
	return false;
}

/**
 * Report whether a library has an explicit path (or a binaries map on the
 * advanced override), either directly or through its runtime/bundle entry.
 *
 * @param config - the normalized config (or undefined).
 * @param library - canonical library id.
 * @returns whether the user pinned a path or root.
 */
export function hasExplicitPath(config, library) {
	const entry = config?.tools?.[library];
	if (entry !== undefined && (entry.root !== undefined || (entry.binaries !== undefined && Object.keys(entry.binaries).length > 0))) return true;
	// runtimes.docker only pins the Docker CLI; it does not pin a service's
	// credentials/client binaries, so services keep per-library overrides.
	return runtimesOfLibrary(library).some((runtime) => runtime !== "docker" && config?.runtimes?.[runtime]?.path !== undefined);
}

/**
 * Read the configured libraries in declaration order.
 *
 * @param config - the normalized config (or undefined).
 * @returns canonical library ids.
 */
export function configuredLibraries(config) {
	const keys = [...Object.keys(config?.tools ?? {}), ...Object.keys(config?.runtimes ?? {})];
	const out = [];
	for (const key of keys) {
		if (Object.hasOwn(LIBRARIES, key) || EXTRA_TOOL_IDS.includes(key)) {
			if (!out.includes(key)) out.push(key);
		} else {
			const runtime = resolveRuntimeName(key);
			if (runtime === undefined) continue;
			for (const library of Object.keys(LIBRARIES)) {
				if (runtimesOfLibrary(library).includes(runtime) && !out.includes(library)) out.push(library);
			}
		}
	}
	return out;
}
