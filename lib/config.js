/**
 * Plugin configuration for the OpenGIS skill pack.
 *
 * The four catalog-trimming fields ("scenario", "groups", "skills", "exclude")
 * keep their v0.6.2 semantics and error messages; the upgrade adds four
 * optional fields for tool discovery and confirmation:
 *
 * - "tools": explicit per-library paths, executables and environment, keyed by
 *   a canonical library id (or a known alias, normalized to the id);
 * - "discovery": auto toggle, extra search paths, probe timeout and cache TTL;
 * - "prefer": preferred library order used as a tie-breaker;
 * - "remember": whether the confirmation card may offer to persist a preference.
 *
 * Every field is optional, unknown top-level keys and malformed values are
 * rejected loudly, and a configured path that does not exist on disk is NOT a
 * configuration error: discovery marks that tool unavailable and reports it.
 *
 * @module @dsh-gis/dsh-opengis-skill/config
 */

import { normalizeSelection } from "./taxonomy.js";
import { LIBRARIES, libraryIds, resolveLibraryName } from "./recipes.js";

/** Extra tool ids accepted in the "tools" config beyond the recipe libraries. */
export const EXTRA_TOOL_IDS = Object.freeze(["docker"]);

/** Top-level plugin config fields; anything else is rejected. */
export const CONFIG_FIELDS = Object.freeze(["scenario", "groups", "skills", "exclude", "tools", "discovery", "prefer", "remember"]);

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

/** Remember fields; anything else is rejected. */
const REMEMBER_FIELDS = Object.freeze(["enabled"]);

/** Report whether a value is a plain object (not null, not an array). */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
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
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.trim().length === 0)) {
		fail('field "' + label + '" must be an array of non-empty strings');
	}
	return [...value];
}

/**
 * Normalize the "tools" field.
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
			if (typeof value.root !== "string" || value.root.trim().length === 0) fail('field "tools.' + key + '.root" must be a non-empty string');
			entry.root = value.root;
		}
		if (value.binaries !== undefined) {
			if (!isRecord(value.binaries)) fail('field "tools.' + key + '.binaries" must be an object of executable paths');
			for (const [binary, path] of Object.entries(value.binaries)) {
				if (binary.trim().length === 0 || typeof path !== "string" || path.trim().length === 0) {
					fail('field "tools.' + key + '.binaries" must map executable names to non-empty path strings');
				}
			}
			entry.binaries = { ...value.binaries };
		}
		if (value.env !== undefined) {
			if (!isRecord(value.env)) fail('field "tools.' + key + '.env" must be an object of environment variables');
			for (const [name, envValue] of Object.entries(value.env)) {
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) || typeof envValue !== "string") {
					fail('field "tools.' + key + '.env" must map variable names to string values');
				}
			}
			entry.env = { ...value.env };
		}
		out[library] = { ...(out[library] ?? {}), ...entry };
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
	if (!Number.isInteger(probeTimeoutMs) || probeTimeoutMs < 1) fail('field "discovery.probeTimeoutMs" must be a positive integer');
	const cacheTtlMs = raw.cacheTtlMs ?? DEFAULT_DISCOVERY.cacheTtlMs;
	if (!Number.isInteger(cacheTtlMs) || cacheTtlMs < 0) fail('field "discovery.cacheTtlMs" must be a non-negative integer');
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
 * @returns { selection?, tools, discovery, prefer, remember }.
 * @throws when an unknown field names an unknown tool, or a field has the wrong type.
 */
export function normalizeConfig(config, skills) {
	if (config !== undefined && !isRecord(config)) fail("must be an object");
	const raw = config ?? {};
	for (const field of Object.keys(raw)) {
		if (!CONFIG_FIELDS.includes(field)) fail('has unknown field "' + field + '"; known fields are ' + CONFIG_FIELDS.join(", "));
	}
	const normalized = {
		tools: normalizeTools(raw.tools),
		discovery: normalizeDiscovery(raw.discovery),
		prefer: normalizePrefer(raw.prefer),
		remember: normalizeRemember(raw.remember)
	};
	if (skills !== undefined) normalized.selection = normalizeSelection(raw, skills);
	return normalized;
}

/**
 * Report whether one canonical library id is explicitly configured.
 *
 * @param config - the normalized config (or undefined).
 * @param library - canonical library id.
 * @returns whether the "tools" entry exists.
 */
export function isConfiguredTool(config, library) {
	return config?.tools !== undefined && Object.hasOwn(config.tools, library);
}

/**
 * Report whether a configured library has an explicit root or binaries.
 *
 * @param config - the normalized config (or undefined).
 * @param library - canonical library id.
 * @returns whether the user pinned a path or root.
 */
export function hasExplicitPath(config, library) {
	const entry = config?.tools?.[library];
	return entry !== undefined && (entry.root !== undefined || (entry.binaries !== undefined && Object.keys(entry.binaries).length > 0));
}

/**
 * Read the configured libraries in declaration order.
 *
 * @param config - the normalized config (or undefined).
 * @returns canonical library ids.
 */
export function configuredLibraries(config) {
	return Object.keys(config?.tools ?? {}).filter((library) => Object.hasOwn(LIBRARIES, library) || EXTRA_TOOL_IDS.includes(library));
}
