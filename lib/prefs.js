/**
 * Confirmed tool preferences: a small plugin-owned JSON file that remembers
 * the paths, roots and environment variables a user explicitly chose to keep.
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

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Current preferences schema version. */
export const PREFS_SCHEMA_VERSION = 1;

/** Directory name under "$DSH_HOME/plugin-data". */
export const PREFS_PLUGIN_DIR = "opengis-skill";

/** File name inside the plugin data directory. */
export const PREFS_FILE = "preferences.json";

/** Backup suffix used when a corrupt file is moved aside. */
export const PREFS_BACKUP_SUFFIX = ".bak";

/** Environment variable names that must never be persisted. */
const SECRET_NAME = /(?:password|passwd|pwd|secret|token|apikey|api_key|api-key|accesskey|access_key|private_?key|credential|auth)/iu;

/** Environment variable values that look like credentials or secrets. */
const SECRET_VALUE = /(?:^|\s)(?:password|passwd|token|secret|bearer|apikey|api_key)\s*[=:]|^\s*bearer\s+[a-z0-9._-]+/iu;

/** Environment variables allowed to be persisted even though the name is broad. */
const SAFE_ENV_NAMES = new Set(["PATH", "PYTHONHOME", "PYTHONPATH", "CONDA_PREFIX", "CONDA_DEFAULT_ENV", "VIRTUAL_ENV", "JAVA_HOME", "DOTNET_ROOT", "GDAL_DATA", "PROJ_LIB", "PROJ_DATA", "GDAL_DRIVER_PATH", "GDAL_PAM_ENABLED", "CPL_DEBUG", "CPL_VSIL_CURL_ALLOWED_EXTENSIONS", "OGR_SKIP", "QGIS_PREFIX_PATH", "QT_QPA_PLATFORM", "QT_PLUGIN_PATH", "GRASS_ADDON_BASE", "GDAL_HTTP_TIMEOUT", "GDAL_CACHEMAX"]);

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
	if (SAFE_ENV_NAMES.has(name.toUpperCase())) return false;
	if (SECRET_NAME.test(name)) return true;
	if (SECRET_VALUE.test(value)) return true;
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

/**
 * Validate and normalize one parsed preferences document.
 *
 * @param raw - the parsed JSON value.
 * @returns the normalized document, or undefined when the shape is unusable.
 */
export function normalizePrefsDocument(raw) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	if (raw.schemaVersion !== PREFS_SCHEMA_VERSION) return undefined;
	if (raw.tools === null || typeof raw.tools !== "object" || Array.isArray(raw.tools)) return undefined;
	const tools = {};
	for (const [library, entry] of Object.entries(raw.tools)) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const clean = {};
		if (typeof entry.root === "string" && entry.root.trim().length > 0) clean.root = entry.root;
		if (entry.binaries !== null && typeof entry.binaries === "object" && !Array.isArray(entry.binaries)) {
			const binaries = {};
			for (const [binary, path] of Object.entries(entry.binaries)) {
				if (typeof path === "string" && path.trim().length > 0) binaries[binary] = path;
			}
			if (Object.keys(binaries).length > 0) clean.binaries = binaries;
		}
		if (entry.env !== null && typeof entry.env === "object" && !Array.isArray(entry.env)) {
			const { env } = sanitizeEnv(entry.env);
			if (Object.keys(env).length > 0) clean.env = env;
		}
		if (Object.keys(clean).length > 0) tools[library] = clean;
	}
	return {
		schemaVersion: PREFS_SCHEMA_VERSION,
		tools,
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
	const temp = path + "." + process.pid + "." + Date.now().toString(36) + ".tmp";
	mkdir(dirname(path), { recursive: true });
	try {
		writeFileSync(temp, text);
		rename(temp, path);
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
	const descriptor = openSync(path, "w");
	try {
		writeSync(descriptor, text);
		fsyncSync(descriptor);
	} finally {
		closeSync(descriptor);
	}
}

/**
 * In-memory preference store used when the file cannot be written.
 *
 * @returns a store-shaped object backed by one in-memory document.
 */
function memoryStore(options = {}) {
	let doc = { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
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
 * @returns { file, read(), write(doc), remember(library, entry), clear(), lastError }.
 */
export function createPrefsStore(options = {}) {
	const file = options.file ?? preferencesPath(options);
	const memory = options.memory === true;
	let memoryDoc = { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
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
		if (!exists(file)) return { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
		let text;
		try {
			text = readFile(file, "utf8");
		} catch (cause) {
			lastError = "cannot read preferences: " + describe(cause);
			return { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
		}
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch (cause) {
			lastError = "corrupt preferences file backed up: " + describe(cause);
			backupCorrupt(file, options.io);
			return { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
		}
		const normalized = normalizePrefsDocument(parsed);
		if (normalized === undefined) {
			lastError = "preferences file has an unsupported shape; ignored and backed up";
			backupCorrupt(file, options.io);
			return { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
		}
		return normalized;
	}

	/**
	 * Persist a full document atomically; degrades to memory on failure.
	 *
	 * @param tools - the tools map to store.
	 * @returns { persisted: boolean, error: string | null, doc }.
	 */
	function saveTools(tools) {
		const doc = { schemaVersion: PREFS_SCHEMA_VERSION, tools, updatedAt: new Date().toISOString(), source: "confirmed" };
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
	 * Remember one library's confirmed paths/env.
	 *
	 * @param library - canonical library id.
	 * @param entry - { root?, binaries?, env? }.
	 * @returns { persisted, error, rejected } where rejected lists refused env names.
	 */
	function remember(library, entry) {
		if (typeof library !== "string" || library.length === 0) return { persisted: false, error: "invalid library id", rejected: [] };
		const current = read();
		const { env, rejected } = sanitizeEnv(entry?.env ?? {});
		const clean = {};
		if (typeof entry?.root === "string" && entry.root.trim().length > 0) clean.root = entry.root;
		if (entry?.binaries !== null && typeof entry?.binaries === "object" && !Array.isArray(entry.binaries)) {
			const binaries = {};
			for (const [binary, path] of Object.entries(entry.binaries)) {
				if (typeof path === "string" && path.trim().length > 0) binaries[binary] = path;
			}
			if (Object.keys(binaries).length > 0) clean.binaries = binaries;
		}
		if (Object.keys(env).length > 0) clean.env = env;
		const tools = { ...current.tools };
		if (Object.keys(clean).length > 0) tools[library] = { ...(tools[library] ?? {}), ...clean };
		const result = saveTools(tools);
		if (result.persisted && options.memory !== true) {
			// The in-memory document mirrors the persisted one for the current process.
			memoryDoc = result.doc;
		}
		return { persisted: result.persisted, error: result.error, rejected, doc: result.doc };
	}

	/** Clear every remembered preference. */
	function clear() {
		return saveTools({});
	}

	return {
		get file() {
			return memory ? undefined : file;
		},
		get lastError() {
			return lastError;
		},
		read,
		saveTools,
		remember,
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
	const empty = { schemaVersion: PREFS_SCHEMA_VERSION, tools: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" };
	if (!exists(file)) return { doc: empty, exists: false, error: null };
	let text;
	try {
		text = readFile(file, "utf8");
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