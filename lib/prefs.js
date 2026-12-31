/**
 * Confirmed preferences: a small plugin-owned JSON file that remembers the
 * runtime/bundle and per-library paths a user explicitly chose to keep.
 *
 * The primary unit is a runtime (python, java, dotnet, docker, node, osgeo4w,
 * qgis, whitebox, duckdb, opengis-daf): remembering Python once covers every
 * Python package skill. The "tools" map remains for advanced per-library
 * overrides.
 *
 * Storage follows the DSH home convention used by other local plugins:
 * "$DSH_HOME/plugin-data/opengis-skill/preferences.json" (DSH_HOME falling
 * back to "~/.dsh"). It is never written to the profile directory, never
 * changes PATH or global environment, and never stores credentials: variable
 * names or values that look like secrets are rejected instead of persisted.
 *
 * Failure handling is fail-soft by design:
 * - a missing file is simply "no preferences";
 * - a corrupt file is ignored and moved aside to "preferences.json.bak";
 * - a directory or file that cannot be written degrades to memory and the
 *   caller reports that the preference was not persisted.
 *
 * Writes are atomic: a temp file in the same directory is written, flushed
 * and renamed over the target; a leftover temp file is cleaned up on failure.
 *
 * @module @dsh-gis/dsh-opengis-skill/prefs
 */

import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveLibraryName } from "./recipes.js";
import { resolveRuntimeName } from "./runtimes.js";

/** Current preferences schema version. */
export const PREFS_SCHEMA_VERSION = 2;

/** Directory name under "$DSH_HOME/plugin-data". */
export const PREFS_PLUGIN_DIR = "opengis-skill";

/** File name inside the plugin data directory. */
export const PREFS_FILE = "preferences.json";

/** Backup suffix used when a corrupt file is moved aside. */
export const PREFS_BACKUP_SUFFIX = ".bak";

/**
 * Environment variable names that must never be persisted.
 *
 * The name rules are boundary based so setup variables such as GDAL_DATA,
 * PROJ_DATA, PYTHONPATH, QT_QPA_PLATFORM or GRASS_ADDON_BASE stay allowed
 * (safety-listed names also bypass only the name rules, never the value rules).
 */
const SECRET_NAME = /(?:^|_)(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|public[_-]?key|credential|credentials|auth|authorization|cookie|proxy|database[_-]?url|db[_-]?url|dsn)(?:_|$)/iu;

/** Unambiguous secret fragments allowed anywhere in a variable name. */
const SECRET_NAME_FRAGMENT = /(?:password|passwd|secret|token|apikey|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|cookie|database[_-]?url|dsn)/iu;

/** Short credential suffixes such as OPENAI_KEY or HF_TOKEN. */
const SECRET_NAME_SUFFIX = /(?:^|_)(?:key|pass|pwd|credentials?|auth|cookie|token|secret|dsn)$/iu;

/** Environment variable values that look like credentials or secrets. */
const SECRET_VALUE = [
	/https?:\/\/[^\s/:@]+:[^\s/:@]+@/iu,
	/(?:^|\s)(?:proxy|http_proxy|https_proxy|all_proxy)=/iu,
	/\b(?:authorization|proxy-authorization)\s*[:=]/iu,
	/\b(?:bearer|basic|digest)\s+[a-z0-9._~+\/-]+=*/iu,
	/(?:^|[\s;,&])(?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|client_secret)\s*[=:]/iu,
	/(?:^|\s)(?:password|passwd|token|secret|apikey|api_key|api-key)\s*[=:]/iu,
	/(?:sk-[a-z0-9]{10,}|gh[pousr]_[a-z0-9]{10,}|github_pat_[a-z0-9_]{10,}|akia[0-9a-z]{12,}|aiza[0-9a-z_\-]{20,}|xox[baprs]-[a-z0-9-]{10,}|-----begin [a-z ]*private key-----)/iu
];

/** Environment variables allowed to be persisted even though the name is broad. */
const SAFE_ENV_NAMES = new Set(["PATH", "PYTHONHOME", "PYTHONPATH", "CONDA_PREFIX", "CONDA_DEFAULT_ENV", "VIRTUAL_ENV", "JAVA_HOME", "DOTNET_ROOT", "GDAL_DATA", "PROJ_LIB", "PROJ_DATA", "GDAL_DRIVER_PATH", "GDAL_PAM_ENABLED", "CPL_DEBUG", "CPL_VSIL_CURL_ALLOWED_EXTENSIONS", "OGR_SKIP", "QGIS_PREFIX_PATH", "QT_QPA_PLATFORM", "QT_PLUGIN_PATH", "GRASS_ADDON_BASE", "GDAL_HTTP_TIMEOUT", "GDAL_CACHEMAX"]);

/** Split one configured path: trim, then strip one pair of matching quotes. */
function normalizePath(value) {
	if (typeof value !== "string") return undefined;
	let text = value.trim();
	if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
		text = text.slice(1, -1).trim();
	}
	return text.length > 0 ? text : undefined;
}

/** Strip a UTF-8 byte-order mark from the start of a preferences file. */
function stripBom(text) {
	return typeof text === "string" && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Extra tool ids accepted alongside recipe libraries (kept in sync with config.js). */
const EXTRA_TOOL_IDS = Object.freeze(["docker"]);

/** Read the configured extra tool ids without importing config.js (avoiding a cycle). */

/**
 * Resolve a library or extra tool id to its canonical form.
 *
 * @param library - a library id, alias or skill name.
 * @returns the canonical id, or undefined when unknown.
 */
function resolveKnownToolId(library) {
	if (typeof library !== "string" || library.trim().length === 0) return undefined;
	const lower = library.trim().toLowerCase();
	if (EXTRA_TOOL_IDS.includes(lower)) return lower;
	return resolveLibraryName(library);
}

/**
 * Resolve the DSH home directory.
 *
 * @param environment - environment map to read; defaults to process.env.
 * @param home - override for the user home directory, used by tests.
 * @returns the absolute DSH home path.
 */
export function resolveDshHome(environment = process.env, home = homedir()) {
	const value = environment?.DSH_HOME;
	if (typeof value === "string" && value.trim().length > 0) return value.trim();
	return join(home, ".dsh");
}

/**
 * Compute the preferences file path.
 *
 * @param options - optional overrides: environment, home, dataRoot (the DSH home).
 * @returns the absolute preferences file path.
 */
export function preferencesPath(options = {}) {
	const home = options.dataRoot ?? resolveDshHome(options.environment, options.home);
	return join(home, "plugin-data", PREFS_PLUGIN_DIR, PREFS_FILE);
}

/**
 * Report whether one environment entry looks like a credential.
 *
 * @param name - variable name.
 * @param value - variable value.
 * @returns true when the entry must not be persisted.
 */
export function isSensitiveEnv(name, value) {
	if (typeof name !== "string" || typeof value !== "string") return true;
	const upper = name.toUpperCase();
	if (!SAFE_ENV_NAMES.has(upper)) {
		if (SECRET_NAME.test(name) || SECRET_NAME_FRAGMENT.test(name) || SECRET_NAME_SUFFIX.test(upper)) return true;
	}
	// Value inspection always runs: even allowed names such as PATH must not carry an
	// embedded token (for example PATH="C:/bin;token=abc").
	if (SECRET_VALUE.some((pattern) => pattern.test(value))) return true;
	return false;
}

/**
 * Validate an environment map: only plain "NAME": "value" strings, no secrets.
 *
 * @param env - candidate environment map.
 * @returns { env, rejected } where rejected lists the variable names refused.
 */
export function sanitizeEnv(env) {
	const clean = {};
	const rejected = [];
	if (env === null || typeof env !== "object" || Array.isArray(env)) return { env: clean, rejected };
	for (const [name, value] of Object.entries(env)) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) || typeof value !== "string") {
			rejected.push(name);
			continue;
		}
		if (isSensitiveEnv(name, value)) {
			rejected.push(name);
			continue;
		}
		clean[name] = value;
	}
	return { env: clean, rejected };
}

/** Clean one optional { root?, binaries?, env? } per-library entry. */
function cleanToolEntry(entry) {
	const clean = {};
	if (entry.root === undefined && entry.binaries === undefined && entry.env === undefined) return clean;
	const root = normalizePath(entry.root);
	if (root !== undefined) clean.root = root;
	if (entry.binaries !== null && typeof entry.binaries === "object" && !Array.isArray(entry.binaries)) {
		const binaries = {};
		for (const [binary, path] of Object.entries(entry.binaries)) {
			const normalized = normalizePath(path);
			if (normalized !== undefined) binaries[binary] = normalized;
		}
		if (Object.keys(binaries).length > 0) clean.binaries = binaries;
	}
	if (entry.env !== null && typeof entry.env === "object" && !Array.isArray(entry.env)) {
		const { env } = sanitizeEnv(entry.env);
		if (Object.keys(env).length > 0) clean.env = env;
	}
	return clean;
}

/**
 * Validate and normalize one parsed preferences document.
 *
 * @param raw - the parsed JSON value.
 * @returns the normalized document, or undefined when the shape is unusable.
 */
export function normalizePrefsDocument(raw) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	if (raw.schemaVersion !== PREFS_SCHEMA_VERSION) return undefined;
	const tools = {};
	if (raw.tools === undefined) {
		// allowed: a runtimes-only document
	} else if (raw.tools === null || typeof raw.tools !== "object" || Array.isArray(raw.tools)) return undefined;
	else for (const [library, entry] of Object.entries(raw.tools)) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const clean = cleanToolEntry(entry);
		if (Object.keys(clean).length > 0) tools[library] = clean;
	}
	const runtimes = {};
	if (raw.runtimes === undefined) {
		// allowed: a tools-only document
	} else if (raw.runtimes === null || typeof raw.runtimes !== "object" || Array.isArray(raw.runtimes)) return undefined;
	else for (const [key, entry] of Object.entries(raw.runtimes)) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const runtime = resolveRuntimeName(key);
		if (runtime === undefined) continue;
		const clean = {};
		const path = normalizePath(entry.path) ?? normalizePath(entry.root);
		if (path !== undefined) clean.path = path;
		if (entry.env !== null && typeof entry.env === "object" && !Array.isArray(entry.env)) {
			const { env } = sanitizeEnv(entry.env);
			if (Object.keys(env).length > 0) clean.env = env;
		}
		if (Object.keys(clean).length > 0) runtimes[runtime] = { ...(runtimes[runtime] ?? {}), ...clean };
	}
	return {
		schemaVersion: PREFS_SCHEMA_VERSION,
		tools,
		runtimes,
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
		source: "confirmed"
	};
}

/**
 * Atomically write one text file: temp file in the same directory, fsync, rename.
 *
 * @param path - target file path.
 * @param text - UTF-8 content.
 * @param io - injectable fs operations for tests (writeFileSync, renameSync, unlinkSync, mkdirSync).
 * @throws when the directory or file cannot be written.
 */
export function atomicWriteFile(path, text, io = {}) {
	const writeFileSync = io.writeFileSync ?? defaultWriteFileSync;
	const rename = io.renameSync ?? renameSync;
	const unlink = io.unlinkSync ?? unlinkSync;
	const mkdir = io.mkdirSync ?? mkdirSync;
	const chmod = io.chmodSync ?? chmodSync;
	const temp = path + "." + process.pid + "." + Date.now().toString(36) + "." + randomBytes(6).toString("hex") + ".tmp";
	mkdir(dirname(path), { recursive: true, mode: 0o700 });
	try {
		writeFileSync(temp, text, { mode: 0o600 });
		rename(temp, path);
		if (process.platform !== "win32") {
			try {
				chmod(path, 0o600);
			} catch {
				// Tightening permissions is best-effort; the write itself already succeeded.
			}
		}
	} catch (cause) {
		try {
			unlink(temp);
		} catch {
			// A temp file that could not be cleaned up must not hide the original error.
		}
		throw cause;
	}
}

/**
 * Default temp-file writer: write and fsync before closing so a crash cannot
 * leave a half-written file that the rename would publish.
 *
 * @param path - temp file path.
 * @param text - UTF-8 content.
 */
function defaultWriteFileSync(path, text) {
	const descriptor = openSync(path, "w", 0o600);
	try {
		writeSync(descriptor, text);
		fsyncSync(descriptor);
	} finally {
		closeSync(descriptor);
	}
}

/** Build an empty preferences document. */
function emptyDocument() {
	return { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, runtimes: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
}

/**
 * In-memory preference store used when the file cannot be written.
 *
 * @returns a store-shaped object backed by one in-memory document.
 */
function memoryStore(options = {}) {
	let doc = emptyDocument();
	return {
		read: () => doc,
		write: (next) => {
			doc = next;
			return { persisted: false, error: options.memory === true ? "preference persistence is disabled" : "preference file is not writable; using in-memory preferences" };
		},
		file: undefined
	};
}

/**
 * Create the preference store over one file path.
 *
 * @param options - optional overrides: "dataRoot" (DSH home), "file" (explicit
 *   preferences path), "environment" and "home" for resolveDshHome, "io" for
 *   test seams, "memory" to force the in-memory fallback.
 * @returns { file, read(), saveTools(), saveRuntimes(), remember(), rememberRuntime(), clear(), lastError }.
 */
export function createPrefsStore(options = {}) {
	const file = options.file ?? preferencesPath(options);
	const memory = options.memory === true;
	let memoryDoc = emptyDocument();
	let fallbackDoc = null;
	let lastError = null;

	/**
	 * Read the current document, tolerating a missing or corrupt file.
	 *
	 * @returns the normalized document.
	 */
	function read() {
		if (memory || fallbackDoc !== null) return memory ? memoryDoc : fallbackDoc;
		const exists = options.io?.existsSync ?? existsSync;
		const readFile = options.io?.readFileSync ?? readFileSync;
		if (!exists(file)) return emptyDocument();
		let text;
		try {
			text = stripBom(readFile(file, "utf8"));
		} catch (cause) {
			lastError = "cannot read preferences: " + describe(cause);
			return emptyDocument();
		}
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch (cause) {
			lastError = "corrupt preferences file backed up: " + describe(cause);
			backupCorrupt(file, options.io);
			return emptyDocument();
		}
		const normalized = normalizePrefsDocument(parsed);
		if (normalized === undefined) {
			lastError = "preferences file has an unsupported shape; ignored and backed up";
			backupCorrupt(file, options.io);
			return emptyDocument();
		}
		return normalized;
	}

	/**
	 * Persist a full document atomically; degrades to memory on failure.
	 *
	 * @param tools - the tools map to store.
	 * @param runtimes - the runtimes map to store.
	 * @returns { persisted: boolean, error: string | null, doc }.
	 */
	function saveDoc(tools, runtimes) {
		const doc = { schemaVersion: PREFS_SCHEMA_VERSION, tools, runtimes, updatedAt: new Date().toISOString(), source: "confirmed" };
		if (memory) {
			memoryDoc = doc;
			return { persisted: false, error: "preference persistence is disabled", doc };
		}
		if (fallbackDoc !== null) {
			fallbackDoc = doc;
			return { persisted: false, error: lastError, doc };
		}
		try {
			atomicWriteFile(file, JSON.stringify(doc, null, 2) + "\n", options.io);
			lastError = null;
			return { persisted: true, error: null, doc };
		} catch (cause) {
			lastError = "cannot write preferences (" + describe(cause) + "); using in-memory preferences";
			memoryDoc = doc;
			fallbackDoc = doc;
			return { persisted: false, error: lastError, doc };
		}
	}

	/**
	 * Replace the remembered per-library overrides, keeping runtimes.
	 *
	 * @param tools - the tools map to store.
	 * @returns { persisted, error, doc }.
	 */
	function saveTools(tools) {
		return saveDoc(tools ?? {}, read().runtimes ?? {});
	}

	/**
	 * Replace the remembered runtimes, keeping per-library overrides.
	 *
	 * @param runtimes - the runtimes map to store.
	 * @returns { persisted, error, doc }.
	 */
	function saveRuntimes(runtimes) {
		return saveDoc(read().tools ?? {}, runtimes ?? {});
	}

	/**
	 * Remember one runtime's confirmed path/env.
	 *
	 * @param runtime - canonical runtime id (or alias).
	 * @param entry - { path?, env? }.
	 * @returns { persisted, error, rejected } where rejected lists refused env names.
	 */
	function rememberRuntime(runtime, entry) {
		const key = resolveRuntimeName(runtime);
		if (key === undefined) return { persisted: false, error: "invalid runtime id: " + String(runtime ?? ""), rejected: [] };
		const current = read();
		const { env, rejected } = sanitizeEnv(entry?.env ?? {});
		const clean = {};
		const path = normalizePath(entry?.path);
		if (path !== undefined) clean.path = path;
		if (Object.keys(env).length > 0) clean.env = env;
		const runtimes = { ...(current.runtimes ?? {}) };
		if (Object.keys(clean).length > 0) runtimes[key] = { ...(runtimes[key] ?? {}), ...clean };
		const result = saveDoc(current.tools ?? {}, runtimes);
		if (result.persisted && options.memory !== true) memoryDoc = result.doc;
		return { persisted: result.persisted, error: result.error, rejected, doc: result.doc };
	}

	/**
	 * Remember one library's confirmed paths/env (advanced override).
	 *
	 * @param library - canonical library id.
	 * @param entry - { root?, binaries?, env? }.
	 * @returns { persisted, error, rejected } where rejected lists refused env names.
	 */
	function remember(library, entry) {
		const canonical = resolveKnownToolId(library);
		if (canonical === undefined) return { persisted: false, error: "invalid library id: " + String(library ?? ""), rejected: [] };
		const current = read();
		const { env, rejected } = sanitizeEnv(entry?.env ?? {});
		const clean = {};
		const root = normalizePath(entry?.root);
		if (root !== undefined) clean.root = root;
		if (entry?.binaries !== null && typeof entry?.binaries === "object" && !Array.isArray(entry.binaries)) {
			const binaries = {};
			for (const [binary, path] of Object.entries(entry.binaries)) {
				const normalized = normalizePath(path);
				if (normalized !== undefined) binaries[binary] = normalized;
			}
			if (Object.keys(binaries).length > 0) clean.binaries = binaries;
		}
		if (Object.keys(env).length > 0) clean.env = env;
		const tools = { ...(current.tools ?? {}) };
		if (Object.keys(clean).length > 0) tools[canonical] = { ...(tools[canonical] ?? {}), ...clean };
		const result = saveDoc(tools, current.runtimes ?? {});
		if (result.persisted && options.memory !== true) memoryDoc = result.doc;
		return { persisted: result.persisted, error: result.error, rejected, doc: result.doc };
	}

	/** Clear every remembered preference (both runtimes and tools). */
	function clear() {
		return saveDoc({}, {});
	}

	/**
	 * Read the current document without backing up or writing anything.
	 *
	 * @returns { doc, exists, error } like readPreferencesReadOnly(), or the
	 *   in-memory document when persistence is disabled or in fallback mode.
	 */
	function readOnly() {
		if (memory) return { doc: memoryDoc, exists: false, error: null };
		if (fallbackDoc !== null) {
			const exists = options.io?.existsSync ?? existsSync;
			return { doc: fallbackDoc, exists: exists(file), error: null };
		}
		return readPreferencesReadOnly(file, options.io);
	}

	return {
		get file() {
			return memory ? undefined : file;
		},
		get lastError() {
			return lastError;
		},
		read,
		readOnly,
		saveTools,
		saveRuntimes,
		remember,
		rememberRuntime,
		clear
	};
}

/**
 * Move a corrupt preferences file aside so it is inspectable but ignored.
 *
 * @param file - the corrupt file path.
 * @param io - injectable fs operations for tests.
 */
function backupCorrupt(file, io = {}) {
	const rename = io.renameSync ?? renameSync;
	const exists = io.existsSync ?? existsSync;
	try {
		if (exists(file)) rename(file, file + PREFS_BACKUP_SUFFIX);
	} catch {
		try {
			(io.unlinkSync ?? unlinkSync)(file);
		} catch {
			// Ignoring an unremovable corrupt file is still better than failing every lookup.
		}
	}
}

/** Describe one failure in a short stable form. */
function describe(cause) {
	const code = cause?.code;
	return typeof code === "string" && code.length > 0 ? code : cause instanceof Error ? cause.message : String(cause);
}

/**
 * Read a preference override for one library from the store, sanitized.
 *
 * @param store - a createPrefsStore() instance, possibly undefined.
 * @param library - canonical library id.
 * @returns the normalized entry, or undefined when none is remembered.
 */
export function rememberedTool(store, library) {
	const doc = store?.read();
	const entry = doc?.tools?.[library];
	if (entry === undefined) return undefined;
	return entry;
}

/**
 * Read a remembered runtime entry from the store.
 *
 * @param store - a createPrefsStore() instance, possibly undefined.
 * @param runtime - runtime id or alias.
 * @returns the normalized { path?, env? } entry, or undefined.
 */
export function rememberedRuntime(store, runtime) {
	const key = resolveRuntimeName(runtime);
	if (key === undefined) return undefined;
	return store?.read?.()?.runtimes?.[key];
}

/**
 * Read a preferences file without creating, moving or modifying anything.
 *
 * This is the read-only probe used by diagnose(): a missing or corrupt file is
 * reported through the returned error instead of being backed up, because a
 * diagnostic must not write.
 *
 * @param file - the absolute preferences path.
 * @param io - injectable fs operations for tests.
 * @returns { doc, exists, error } where doc is the normalized document (default
 *   empty document when missing/corrupt) and error is null or a reason.
 */
export function readPreferencesReadOnly(file, io = {}) {
	const exists = io.existsSync ?? existsSync;
	const readFile = io.readFileSync ?? readFileSync;
	const empty = emptyDocument();
	if (!exists(file)) return { doc: empty, exists: false, error: null };
	let text;
	try {
		text = stripBom(readFile(file, "utf8"));
	} catch (cause) {
		return { doc: empty, exists: true, error: "cannot read preferences: " + describe(cause) };
	}
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch (cause) {
		return { doc: empty, exists: true, error: "corrupt preferences file ignored: " + describe(cause) };
	}
	const normalized = normalizePrefsDocument(parsed);
	if (normalized === undefined) return { doc: empty, exists: true, error: "preferences file has an unsupported shape; ignored" };
	return { doc: normalized, exists: true, error: null };
}

export { memoryStore };
