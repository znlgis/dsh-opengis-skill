/**
 * Read-only local discovery of GIS runtimes, bundles and tools.
 *
 * Discovery is two-staged so a user configures a runtime once instead of every
 * skill:
 *
 * 1. probeRuntimes() resolves the configurable runtimes/bundles:
 *    language runtimes (python, java, dotnet), docker, the Node dependency
 *    workspace, installation bundles (OSGeo4W, QGIS release "qgis" and QGIS LTS
 *    "qgis-ltr") and the standalone tools (whitebox, duckdb, opengis-daf).
 * 2. probeLibrary() maps each library onto its runtime(s) and reuses the
 *    runtime evidence: one java executable covers all four Java library skills,
 *    one OSGeo4W root covers seven tools plus the GDAL Python API, one QGIS
 *    root covers qgis_process, qgis_mapserv and PyQGIS.
 *
 * Priority: explicit per-library "tools" override > explicit "runtimes" path >
 * confirmed preference (runtime or per-library) > PATH / configured extra
 * paths > platform-specific known directories > Python imports > workspace
 * Node dependencies > Docker images > bundled index skill.
 *
 * Nothing is installed, fetched or scanned recursively. Subprocess probes use
 * fixed arguments ("--version"), a timeout (default 3s) and windowsHide, never
 * a shell (the one exception is running a fixed OSGeo4W/QGIS .bat wrapper
 * through cmd.exe with fixed arguments and verbatim quoting). Results are
 * cached per discovery instance for the configured TTL (default 5 minutes);
 * "refresh: true" bypasses and replaces the cache.
 *
 * @module @dsh-gis/dsh-opengis-skill/probe
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { DEFAULT_DISCOVERY } from "./config.js";
import { isSensitiveEnv } from "./prefs.js";
import { LIBRARIES, recipeBinaries, recipesOfLibrary } from "./recipes.js";
import { RUNTIME_DEFS, RUNTIME_IDS, RUNTIME_KINDS, RUNTIME_LABELS, librariesOfRuntime, runtimeIds, runtimeOfLibrary, runtimesOfLibrary } from "./runtimes.js";

/** Executable extensions searched on Windows. */
const WIN_EXTENSIONS = [".exe", ".cmd", ".bat", ".com"];

/** Regular expression for the first dotted version in a tool banner. */
const VERSION = /(\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?)/u;

/** Default timeout of a plain `--version`/inspect probe. */
const DEFAULT_PROBE_TIMEOUT_MS = DEFAULT_DISCOVERY.probeTimeoutMs;

/** Cold-start friendly timeout for a Python import probe (qgis/PyQt start is slow on Windows). */
const PYTHON_PROBE_TIMEOUT_MS = 10_000;

/** Cold-start friendly timeout for a QGIS `qgis_process --version` probe. */
const QGIS_PROBE_TIMEOUT_MS = 8_000;

/** Prefix of the version line printed by the Python import probe. */
const PYTHON_VERSION_MARKER = "__OPENGIS_VERSION__=";

/** QGIS 3.x minor versions that shipped as long-term releases. */
const QGIS_3_LTS_MINORS = new Set([4, 10, 16, 22, 28, 34, 40, 44]);

/**
 * Parse the first version-looking token of a tool banner.
 *
 * @param text - combined stdout/stderr of a version probe.
 * @returns the version string, or null.
 */
export function parseVersion(text) {
	try {
		const match = VERSION.exec(String(text));
		return match === null ? null : match[1];
	} catch {
		return null;
	}
}

/**
 * Report whether a path is an existing file.
 *
 * @param path - candidate path.
 * @param io - injectable fs operations for tests.
 * @returns whether the path is a regular file.
 */
function isFile(path, io = {}) {
	try {
		return (io.statSync ?? statSync)(path, { throwIfNoEntry: false })?.isFile() === true;
	} catch {
		return false;
	}
}

/**
 * Report whether a path is an existing directory.
 *
 * @param path - candidate path.
 * @param io - injectable fs operations for tests.
 * @returns whether the path is a directory.
 */
function isDirectory(path, io = {}) {
	try {
		return (io.statSync ?? statSync)(path, { throwIfNoEntry: false })?.isDirectory() === true;
	} catch {
		return false;
	}
}

/**
 * Return the last path segment of a path (both separators accepted).
 *
 * @param value - path text.
 * @returns the base name.
 */
function basenameOf(value) {
	const normalized = String(value ?? "").replaceAll("\\", "/");
	const index = normalized.lastIndexOf("/");
	return index === -1 ? normalized : normalized.slice(index + 1);
}

/**
 * Locate one executable inside one directory.
 *
 * On Windows the executable extensions are tried in order, and the bare name
 * is checked too so an extensionless wrapper still resolves.
 *
 * @param directory - directory to look in.
 * @param binary - executable base name.
 * @param platform - platform id.
 * @param io - injectable fs operations for tests.
 * @returns the absolute path, or null.
 */
export function findInDirectory(directory, binary, platform, io) {
	if (typeof directory !== "string" || directory.length === 0) return null;
	const names = platform === "win32" ? [...WIN_EXTENSIONS.map((extension) => binary + extension), binary] : [binary];
	for (const name of names) {
		const candidate = join(directory, name);
		if (isFile(candidate, io)) return candidate;
	}
	return null;
}

/**
 * Split PATH-like text into directories.
 *
 * @param value - the PATH value.
 * @param platform - platform id.
 * @returns the non-empty directory entries.
 */
function splitPath(value, platform) {
	if (typeof value !== "string" || value.length === 0) return [];
	return value.split(platform === "win32" ? ";" : ":").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

/**
 * Find the actual key of an environment variable (Windows uses "Path").
 *
 * @param environment - environment map.
 * @param name - variable name.
 * @returns the existing key, or undefined.
 */
function envKeyOf(environment, name) {
	if (environment === null || typeof environment !== "object") return undefined;
	return Object.keys(environment).find((key) => key.toLowerCase() === name.toLowerCase());
}

/**
 * List the platform-specific known directories worth checking.
 *
 * Only fixed candidates are checked; one level of wildcard expansion is used
 * for versioned installation folders (QGIS, GRASS, JDK, Python) via directory
 * listing of the well-known parent, never a recursive scan.
 *
 * @param options - environment, platform, home and io overrides.
 * @returns the candidate directories, deduplicated in order.
 */
export function knownDirectories(options = {}) {
	const platform = options.platform ?? process.platform;
	const environment = options.environment ?? process.env;
	const home = options.home ?? homedir();
	const io = options.io ?? {};
	const joinPath = platform === "win32" ? win32.join : posix.join;
	const directories = [];
	const push = (value) => {
		if (typeof value === "string" && value.length > 0 && !directories.includes(value)) directories.push(value);
	};
	const list = (parent) => {
		try {
			return (io.readdirSync ?? readdirSync)(parent, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
		} catch {
			return [];
		}
	};
	if (platform === "win32") {
		push("C:\\OSGeo4W\\bin");
		push("C:\\OSGeo4W64\\bin");
		for (const env of ["ProgramFiles", "ProgramFiles(x86)"]) {
			const base = environment?.[env];
			if (typeof base !== "string") continue;
			for (const name of list(base)) {
				if (/^QGIS/iu.test(name)) push(joinPath(base, name, "bin"));
				else if (/^GRASS/iu.test(name)) push(joinPath(base, name, "bin"));
				else if (/^(?:Eclipse Adoptium|Java|jdk|jre|AdoptOpenJDK|Zulu|Microsoft)$/iu.test(name)) {
					for (const version of list(joinPath(base, name))) {
						push(joinPath(base, name, version, "bin"));
						push(joinPath(base, name, version, "jre", "bin"));
					}
				}
			}
			push(joinPath(base, "WhiteboxTools"));
			push(joinPath(base, "dotnet"));
		}
		push("C:\\Program Files\\Docker\\Docker\\resources\\bin");
		push("C:\\ProgramData\\miniconda3\\Library\\bin");
		push("C:\\ProgramData\\miniconda3\\Scripts");
		push(joinPath(home, "miniconda3", "Library", "bin"));
		push(joinPath(home, "miniconda3", "Scripts"));
		push(joinPath(home, "scoop", "shims"));
	} else if (platform === "darwin") {
		for (const name of list("/Applications")) {
			if (/^QGIS/iu.test(name)) push(joinPath("/Applications", name, "Contents", "MacOS", "bin"));
			else if (/^GRASS/iu.test(name)) push(joinPath("/Applications", name, "Contents", "MacOS"));
		}
		push("/opt/homebrew/bin");
		push("/usr/local/bin");
		push("/usr/bin");
		push(joinPath(home, "miniconda3", "bin"));
	} else {
		for (const name of list("/opt")) {
			if (/^(qgis|grass)/iu.test(name)) push(joinPath("/opt", name, "bin"));
		}
		push("/usr/local/bin");
		push("/usr/bin");
		push(joinPath(home, "miniconda3", "bin"));
		push(joinPath(home, ".local", "bin"));
	}
	return directories;
}

/**
 * List candidate install roots of one bundle line (OSGeo4W, QGIS release or QGIS LTS).
 *
 * QGIS supports both the current release and the LTS line: "QGIS*" folders
 * under Program Files / Applications / /opt are offered, plus QGIS_PREFIX_PATH
 * and OSGeo4W roots that can ship an apps/qgis or apps/qgis-ltr layout. Which
 * line a root actually provides is decided by locateQgis() (layout names,
 * wrappers and, for generic roots such as /usr, the version banner).
 *
 * @param runtime - "osgeo4w", "qgis" or "qgis-ltr".
 * @param options - environment, platform, home and io overrides.
 * @returns the candidate roots, deduplicated in order.
 */
export function knownBundleRoots(runtime, options = {}) {
	const platform = options.platform ?? process.platform;
	const environment = options.environment ?? process.env;
	const home = options.home ?? homedir();
	const io = options.io ?? {};
	const joinPath = platform === "win32" ? win32.join : posix.join;
	const roots = [];
	const push = (value) => {
		if (typeof value === "string" && value.length > 0 && !roots.includes(value)) roots.push(value);
	};
	const list = (parent) => {
		try {
			return (io.readdirSync ?? readdirSync)(parent, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
		} catch {
			return [];
		}
	};
	if (runtime === "osgeo4w") {
		if (platform === "win32") {
			const env = environment?.OSGEO4W_ROOT;
			if (typeof env === "string") push(env);
			push("C:\\OSGeo4W");
			push("C:\\OSGeo4W64");
		} else if (platform === "darwin") {
			push("/opt/homebrew/opt/osgeo4w");
			push(joinPath(home, "osgeo4w"));
		} else {
			push("/opt/osgeo4w");
			push("/opt/OSGeo4W");
			push(joinPath(home, "osgeo4w"));
		}
		return roots;
	}
	if (runtime !== "qgis" && runtime !== "qgis-ltr") return roots;
	const envPrefix = environment?.QGIS_PREFIX_PATH;
	if (typeof envPrefix === "string" && envPrefix.length > 0) push(envPrefix);
	if (platform === "win32") {
		const envRoot = environment?.OSGEO4W_ROOT;
		if (typeof envRoot === "string" && envRoot.length > 0) push(envRoot);
		push("C:\\OSGeo4W");
		push("C:\\OSGeo4W64");
		for (const envName of ["ProgramFiles", "ProgramFiles(x86)"]) {
			const base = environment?.[envName];
			if (typeof base !== "string") continue;
			for (const name of list(base)) {
				if (/^QGIS/iu.test(name)) push(joinPath(base, name));
			}
		}
	} else if (platform === "darwin") {
		for (const name of list("/Applications")) {
			if (/^QGIS/iu.test(name)) push(joinPath("/Applications", name, "Contents", "MacOS"));
		}
		push("/Applications/QGIS.app/Contents/MacOS");
		push("/opt/homebrew/bin");
		push("/usr/local/bin");
		push("/usr");
		push(joinPath(home, "osgeo4w"));
	} else {
		const names = list("/opt");
		const ltr = (name) => /ltr|lts/iu.test(name);
		const ordered = runtime === "qgis-ltr" ? [...names.filter(ltr), ...names.filter((name) => !ltr(name))] : [...names.filter((name) => !ltr(name)), ...names.filter(ltr)];
		for (const name of ordered) {
			if (/^qgis/iu.test(name)) push(joinPath("/opt", name));
		}
		push("/usr");
		push("/opt/osgeo4w");
		push(joinPath(home, "osgeo4w"));
	}
	return roots;
}

/**
 * Report whether one root is clearly another QGIS line (so it must not be
 * probed as this line). Only meaningful for auto-discovered roots.
 *
 * @param root - candidate install root.
 * @param runtime - "qgis" or "qgis-ltr".
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns whether the root belongs to the other QGIS line.
 */
function rootConflictsWithOtherLine(root, runtime, platform, io) {
	const base = basenameOf(root).toLowerCase();
	if (runtime === "qgis") {
		if (base === "qgis-ltr") return true;
		const hasLtr = isDirectory(join(root, "apps", "qgis-ltr"), io) || findInDirectory(join(root, "bin"), "qgis_process-qgis-ltr", platform, io) !== null;
		const hasRelease = isDirectory(join(root, "apps", "qgis"), io) || findInDirectory(join(root, "bin"), "qgis_process-qgis", platform, io) !== null;
		return hasLtr && !hasRelease;
	}
	// Only "qgis" and "qgis-ltr" are bundles calling this helper.
	if (base === "qgis") return true;
	const hasRelease = isDirectory(join(root, "apps", "qgis"), io) || findInDirectory(join(root, "bin"), "qgis_process-qgis", platform, io) !== null;
	const hasLtr = isDirectory(join(root, "apps", "qgis-ltr"), io) || findInDirectory(join(root, "bin"), "qgis_process-qgis-ltr", platform, io) !== null;
	return hasRelease && !hasLtr;
}

/**
 * List candidate layout descriptions (install root, prefix, specific line).
 *
 * A configured path may be the install root (Program Files/QGIS 3.44.15 or
 * C:\OSGeo4W), a prefix directory (apps/qgis-ltr), a bin directory, or one
 * executable file.
 *
 * @param candidatePath - configured or discovered path.
 * @param runtime - "qgis" or "qgis-ltr".
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns the layout candidates.
 */
function qgisLayoutCandidates(candidatePath, runtime, platform, io) {
	const out = [];
	const lineName = runtime === "qgis-ltr" ? "qgis-ltr" : "qgis";
	const add = (installRoot, prefix, specific) => {
		if (typeof installRoot !== "string" || installRoot.length === 0) return;
		if (!isDirectory(installRoot, io) && !isDirectory(prefix, io)) return;
		if (out.some((entry) => entry.installRoot === installRoot && entry.prefix === prefix)) return;
		out.push({ installRoot, prefix, specific, executable: null });
	};
	const base = basenameOf(candidatePath).toLowerCase();
	if (isDirectory(candidatePath, io)) {
		if (base === "bin") {
			const parent = dirname(candidatePath);
			const parentBase = basenameOf(parent).toLowerCase();
			if (parentBase === "qgis" || parentBase === "qgis-ltr") {
				const grand = dirname(parent);
				const installRoot = basenameOf(grand).toLowerCase() === "apps" ? dirname(grand) : grand;
				add(installRoot, parent, parentBase === lineName);
			} else {
				add(parent, parent, false);
			}
		} else if (base === "qgis" || base === "qgis-ltr") {
			const parent = dirname(candidatePath);
			const installRoot = basenameOf(parent).toLowerCase() === "apps" ? dirname(parent) : parent;
			add(installRoot, candidatePath, base === lineName);
		} else {
			const lineDir = join(candidatePath, "apps", lineName);
			if (isDirectory(lineDir, io)) add(candidatePath, lineDir, true);
			add(candidatePath, candidatePath, false);
		}
		return out;
	}
	if (isFile(candidatePath, io)) {
		const directory = dirname(candidatePath);
		const dirBase = basenameOf(directory).toLowerCase();
		let prefix = directory;
		let installRoot = directory;
		let specific = false;
		if (dirBase === "bin") {
			const parent = dirname(directory);
			const parentBase = basenameOf(parent).toLowerCase();
			if (parentBase === "qgis" || parentBase === "qgis-ltr") {
				prefix = parent;
				const grand = dirname(parent);
				installRoot = basenameOf(grand).toLowerCase() === "apps" ? dirname(grand) : parent;
				specific = parentBase === lineName;
			} else {
				prefix = parent;
				installRoot = parent;
			}
		}
		if (runtime === "qgis-ltr" && /^qgis_process-qgis-ltr(?:\.|$)/iu.test(base)) specific = true;
		if (runtime === "qgis" && /^qgis_process-qgis(?:\.|$)/iu.test(base) && !/ltr/iu.test(base)) specific = true;
		out.push({ installRoot: isDirectory(installRoot, io) ? installRoot : directory, prefix, specific, executable: candidatePath });
	}
	return out;
}

/**
 * Locate the QGIS executables and bundled Python interpreters of one line.
 *
 * @param runtime - "qgis" or "qgis-ltr".
 * @param candidatePath - install root, prefix, bin directory or executable.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @param environment - host environment (for python selection only).
 * @returns { installRoot, prefix, process, mapserv, pythons, specific, generic } or undefined.
 */
function locateQgis(runtime, candidatePath, platform, io, environment) {
	const layouts = qgisLayoutCandidates(candidatePath, runtime, platform, io);
	if (layouts.length === 0) return undefined;
	const def = RUNTIME_DEFS[runtime];
	for (const layout of layouts) {
		const dirs = [];
		const pushDir = (value) => {
			if (typeof value === "string" && value.length > 0 && !dirs.includes(value)) dirs.push(value);
		};
		if (layout.prefix !== null) {
			pushDir(join(layout.prefix, "bin"));
			pushDir(layout.prefix);
		}
		pushDir(join(layout.installRoot, "bin"));
		pushDir(layout.installRoot);
		let processExecutable = layout.executable;
		let processSpecific = layout.specific;
		// Prefer the real qgis_process executable (identified by the guard and
		// recipes) over the Windows batch wrapper, which is only a fallback.
		if (processExecutable === null) {
			for (const directory of dirs) {
				const found = findInDirectory(directory, "qgis_process", platform, io);
				if (found !== null && !/\.(?:bat|cmd)$/iu.test(found)) {
					processExecutable = found;
					break;
				}
			}
		}
		if (processExecutable === null && platform === "win32") {
			for (const wrapper of def.wrappers ?? []) {
				const found = findInDirectory(join(layout.installRoot, "bin"), wrapper, platform, io);
				if (found !== null) {
					processExecutable = found;
					// Only a line-specific wrapper proves the line; the generic
					// qgis_process.bat wrapper must still pass the version check.
					processSpecific = layout.specific || isLineSpecificWrapper(runtime, wrapper);
					break;
				}
			}
		}
		if (processExecutable === null) {
			for (const directory of dirs) {
				const found = findInDirectory(directory, "qgis_process", platform, io);
				if (found !== null) {
					processExecutable = found;
					break;
				}
			}
		}
		let mapserv = null;
		const servDirs = [...dirs, join(layout.installRoot, "lib", "cgi-bin"), ...(layout.prefix !== null ? [join(layout.prefix, "lib", "cgi-bin")] : [])];
		for (const directory of servDirs) {
			const found = findInDirectory(directory, "qgis_mapserv.fcgi", platform, io);
			if (found !== null) {
				mapserv = found;
				break;
			}
		}
		const pythons = bundlePythonInterpreters(layout.installRoot, layout.prefix, platform, io);
		// A layout whose root only belongs to the other line must not claim its Python interpreters.
		if (processExecutable === null && mapserv === null && (pythons.length === 0 || rootConflictsWithOtherLine(candidatePath, runtime, platform, io))) continue;
		return {
			installRoot: layout.installRoot,
			prefix: layout.prefix,
			process: processExecutable,
			mapserv,
			pythons,
			specific: processSpecific,
			generic: processExecutable !== null && !processSpecific
		};
	}
	return undefined;
}

/**
 * List existing Python interpreters bundled with an OSGeo4W/QGIS install.
 *
 * @param installRoot - installation root.
 * @param prefix - QGIS prefix directory (or null).
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns existing interpreter paths, deduplicated in order.
 */
function bundlePythonInterpreters(installRoot, prefix, platform, io) {
	const out = [];
	const add = (value) => {
		if (typeof value === "string" && value.length > 0 && !out.includes(value) && isFile(value, io)) out.push(value);
	};
	const pushDir = (directory) => {
		if (platform === "win32") {
			add(join(directory, "python.exe"));
			add(join(directory, "python3.exe"));
		} else {
			add(join(directory, "python3"));
			add(join(directory, "python"));
		}
	};
	pushDir(join(installRoot, "bin"));
	if (prefix !== null && prefix !== undefined) pushDir(join(prefix, "bin"));
	try {
		const entries = (io.readdirSync ?? readdirSync)(join(installRoot, "apps"), { withFileTypes: true });
		for (const entry of entries) {
			const name = typeof entry === "string" ? entry : entry.name;
			const isDir = typeof entry === "string" ? true : entry.isDirectory();
			if (!isDir || !/^Python/iu.test(name)) continue;
			add(join(installRoot, "apps", name, platform === "win32" ? "python.exe" : "python3"));
			add(join(installRoot, "apps", name, "bin", "python3"));
		}
	} catch {
		// No apps directory: not an OSGeo4W-style layout.
	}
	return out;
}

/**
 * List the Python interpreters worth a short import probe.
 *
 * @param options - environment, platform, root, home, io overrides.
 * @returns the interpreter commands (paths or bare names).
 */
export function pythonInterpreters(options = {}) {
	const platform = options.platform ?? process.platform;
	const environment = options.environment ?? process.env;
	const root = options.root;
	const joinPath = platform === "win32" ? win32.join : posix.join;
	const candidates = [];
	const push = (value) => {
		if (typeof value === "string" && value.length > 0 && !candidates.includes(value)) candidates.push(value);
	};
	const addRoot = (base) => {
		if (typeof base !== "string" || base.length === 0) return;
		if (platform === "win32") {
			push(joinPath(base, "bin", "python.exe"));
			push(joinPath(base, "Scripts", "python.exe"));
			let apps = [];
			try {
				apps = (options.io?.readdirSync ?? readdirSync)(joinPath(base, "apps"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
			} catch {
				apps = [];
			}
			for (const name of apps) {
				if (/^Python/iu.test(name)) push(joinPath(base, "apps", name, "python.exe"));
			}
			for (const name of ["Python312", "Python311", "Python310"]) push(joinPath(base, "apps", name, "python.exe"));
		} else {
			push(joinPath(base, "bin", "python3"));
			push(joinPath(base, "bin", "python"));
		}
	};
	if (typeof root === "string" && root.length > 0) addRoot(root);
	if (Array.isArray(options.roots)) for (const extra of options.roots) addRoot(extra);
	const envPython = environment?.OPENGIS_PYTHON;
	if (typeof envPython === "string") push(envPython);
	push(platform === "win32" ? "python.exe" : "python3");
	push("python");
	return candidates;
}

/**
 * Default subprocess runner.
 *
 * Fixed Windows batch wrappers (OSGeo4W's qgis_process-qgis-ltr.bat,
 * grass86.bat, ...) cannot be spawned directly by Node; they are launched
 * through cmd.exe with verbatim fixed arguments. Everything else is spawned
 * without a shell.
 *
 * @param executable - executable path.
 * @param args - fixed argument list.
 * @param options - timeout, env, platform.
 * @returns spawnSync result shaped object.
 */
function defaultRun(executable, args, options) {
	try {
		const platform = options.platform ?? process.platform;
		const base = { timeout: options.timeout, encoding: "utf8", windowsHide: true, shell: false, env: options.env, killSignal: "SIGKILL" };
		if (typeof options.cwd === "string" && options.cwd.length > 0) base.cwd = options.cwd;
		let result;
		if (platform === "win32" && /\.(?:bat|cmd)$/iu.test(executable)) {
			const quoted = args.map((arg) => '"' + String(arg).replaceAll('"', '\\"') + '"').join(" ");
			const line = '""' + executable + '" ' + quoted + '"';
			result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", line], { ...base, windowsVerbatimArguments: true });
		} else {
			result = spawnSync(executable, args, base);
		}
		if (result !== null && typeof result === "object" && result.error !== undefined && result.error !== null && !(result.error instanceof Error)) {
			// spawnSync reports Errors, but an injected wrapper may hand back a string code.
			return { ...result, error: new Error(String(result.error)) };
		}
		return result;
	} catch (cause) {
		return { status: null, stdout: "", stderr: "", error: cause instanceof Error ? cause : new Error(String(cause)) };
	}
}

/**
 * Create one empty scratch directory used as the neutral Python probe cwd so a
 * module with the same name in the workspace is never imported.
 *
 * @returns the absolute directory path.
 */
function createNeutralDirectory() {
	return mkdtempSync(join(tmpdir(), "opengis-probe-"));
}

/**
 * Remove the neutral Python probe directory, ignoring cleanup failures.
 *
 * @param directory - the directory returned by createNeutralDirectory().
 */
function removeNeutralDirectory(directory) {
	if (typeof directory !== "string" || directory.length === 0) return;
	try {
		rmSync(directory, { recursive: true, force: true });
	} catch {
		// A cleanup failure must not turn a successful probe into an error.
	}
}

/**
 * Run one fixed version probe and parse the banner.
 *
 * @param executable - absolute executable path or command name.
 * @param options - timeoutMs, env, platform, and injectable "run".
 * @returns { version, output, error }.
 */
export function probeVersion(executable, options = {}) {
	try {
		const timeout = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
		const runner = options.run ?? defaultRun;
		const platform = options.platform ?? process.platform;
		const args = ["--version"];
		let result;
		try {
			result = runner(executable, args, { timeout, platform, env: options.env });
		} catch (cause) {
			return { version: null, output: "", error: describe(cause) };
		}
		if (result === null || typeof result !== "object") {
			return { version: null, output: "", error: "probe returned no result" };
		}
		const output = String(result.stdout ?? "") + "\n" + String(result.stderr ?? "");
		const version = parseVersion(output);
		if (result.error !== undefined && result.error !== null) {
			return { version, output, error: describe(result.error) };
		}
		if (version === null && result.status !== 0) return { version: null, output, error: "exit code " + String(result.status) };
		return { version, output, error: null };
	} catch (cause) {
		return { version: null, output: "", error: describe(cause) };
	}
}

/**
 * Probe one version with a per-discovery cache so the same executable is never
 * spawned twice during one snapshot.
 *
 * @param executable - executable path.
 * @param runOptions - probeVersion options.
 * @param cache - Map keyed by executable path.
 * @returns the version string or null.
 */
function cachedVersion(executable, runOptions, cache) {
	if (cache instanceof Map && cache.has(executable)) return cache.get(executable);
	const version = probeVersion(executable, runOptions).version;
	if (cache instanceof Map) cache.set(executable, version);
	return version;
}

/**
 * Run one short Python import probe.
 *
 * @param interpreter - interpreter command.
 * @param module - module name to import.
 * @param options - timeoutMs, env, platform, injectable "run".
 * @returns { ok, version, output, error }.
 */
export function probePythonModule(interpreter, module, options = {}) {
	try {
		const timeout = options.timeoutMs ?? PYTHON_PROBE_TIMEOUT_MS;
		const runner = options.run ?? defaultRun;
		const moduleName = String(module ?? "");
		const code =
			moduleName === "qgis"
				? "from qgis.core import Qgis; print(" + JSON.stringify(PYTHON_VERSION_MARKER) + " + str(Qgis.QGIS_VERSION))"
				: "import importlib; m = importlib.import_module(" + JSON.stringify(moduleName) + "); print(" + JSON.stringify(PYTHON_VERSION_MARKER) + " + str(getattr(m, '__version__', getattr(m, 'version', 'unknown'))))";
		// Run from an empty scratch directory and pass -B: the workspace is never
		// on sys.path (a same-named module cannot run code) and no __pycache__ is
		// written into the probed installation.
		const cwd = createNeutralDirectory();
		let result;
		try {
			result = runner(interpreter, ["-B", "-c", code], { timeout, platform: options.platform, env: options.env, cwd });
		} finally {
			removeNeutralDirectory(cwd);
		}
		if (result === null || typeof result !== "object") return { ok: false, version: null, output: "", error: "probe returned no result" };
		const output = String(result.stdout ?? "") + "\n" + String(result.stderr ?? "");
		if (result.error !== undefined && result.error !== null) return { ok: false, version: null, output, error: describe(result.error) };
		if (result.status !== 0) return { ok: false, version: null, output, error: "exit code " + String(result.status) };
		const markerValue = parsePythonProbeMarker(result.stdout);
		if (markerValue === null || markerValue.length === 0) {
			return { ok: false, version: null, output, error: "unexpected probe output: missing version marker" };
		}
		const match = VERSION.exec(markerValue);
		return { ok: true, version: match === null ? markerValue : match[1], output, error: null };
	} catch (cause) {
		return { ok: false, version: null, output: "", error: describe(cause) };
	}
}

/**
 * Extract the version marker value from a Python probe's stdout.
 *
 * Only an exact marker line is accepted; arbitrary stdout (from a stray
 * module or a wrapper) can never be mistaken for a version.
 *
 * @param stdout - captured standard output.
 * @returns the marker value, or null when no marker line was printed.
 */
function parsePythonProbeMarker(stdout) {
	let value = null;
	for (const line of String(stdout ?? "").split(/\r?\n/u)) {
		const trimmed = line.trim();
		if (trimmed.startsWith(PYTHON_VERSION_MARKER)) value = trimmed.slice(PYTHON_VERSION_MARKER.length).trim();
	}
	return value;
}

/**
 * Inspect a Docker image locally, when a Docker CLI is available.
 *
 * @param dockerPath - absolute docker executable path.
 * @param image - image reference.
 * @param options - timeoutMs, env, injectable "run".
 * @returns { present, id, error }.
 */
export function probeDockerImage(dockerPath, image, options = {}) {
	try {
		const timeout = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
		const runner = options.run ?? defaultRun;
		const result = runner(dockerPath, ["image", "inspect", image, "--format", "{{.Id}}"], { timeout, platform: options.platform, env: options.env });
		if (result === null || typeof result !== "object") return { present: false, id: null, error: "probe returned no result" };
		if (result.error !== undefined && result.error !== null) return { present: false, id: null, error: describe(result.error) };
		if (result.status !== 0) return { present: false, id: null, error: classifyDockerInspectFailure(result.stderr) };
		const id = String(result.stdout ?? "").trim();
		return { present: id.length > 0, id, error: null };
	} catch (cause) {
		return { present: false, id: null, error: describe(cause) };
	}
}

/**
 * Classify a failed `docker image inspect` from its stderr summary.
 *
 * The classes drive different user hints: a missing image may be pulled after
 * consent, while an unreachable daemon or a permission failure must not
 * suggest pulling.
 *
 * @param stderr - captured standard error.
 * @returns "image-missing" | "daemon-unreachable" | "permission-denied" | "unknown: <first line>".
 */
function classifyDockerInspectFailure(stderr) {
	const text = String(stderr ?? "");
	const lower = text.toLowerCase();
	const firstLine = text.split(/\r?\n/u).map((line) => line.trim()).find((line) => line.length > 0) ?? "";
	if (/no such image|no such object|not found|unknown image|image .* not known/u.test(lower)) return "image-missing";
	if (/permission denied|access is denied|eacces|got permission denied/u.test(lower)) return "permission-denied";
	if (/(?:cannot connect|error during connect|is the docker daemon running|docker daemon|\/\/\.\/pipe\/|npipe|connectex|econnrefused|the system cannot find the file specified)/u.test(lower)) return "daemon-unreachable";
	return firstLine.length > 0 ? "unknown: " + firstLine : "unknown";
}

/**
 * Read the dependencies of the workspace package.json, when present.
 *
 * @param cwd - workspace directory.
 * @param io - injectable fs operations for tests.
 * @returns the merged dependency map, or an empty object.
 */
export function workspaceDependencies(cwd, io = {}) {
	if (typeof cwd !== "string" || cwd.length === 0) return {};
	const readFile = io.readFileSync ?? readFileSync;
	try {
		const parsed = JSON.parse(readFile(join(cwd, "package.json"), "utf8"));
		if (parsed === null || typeof parsed !== "object") return {};
		const out = {};
		for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
			const deps = parsed[section];
			if (deps !== null && typeof deps === "object" && !Array.isArray(deps)) {
				for (const [name, version] of Object.entries(deps)) {
					if (typeof version === "string") out[name] = version;
				}
			}
		}
		return out;
	} catch {
		return {};
	}
}

/**
 * Find one executable for a runtime config path.
 *
 * A path may point at the executable itself, at a bin directory, or at an
 * install root containing one of the runtime's root-relative directories.
 *
 * @param configuredPath - the user/remembered path.
 * @param binaries - wanted executable base names.
 * @param rootDirs - root-relative directories to scan when the path is a root.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns { path, root } or undefined.
 */
function locateRuntimeExecutable(configuredPath, binaries, rootDirs, platform, io) {
	if (typeof configuredPath !== "string" || configuredPath.length === 0) return undefined;
	if (isFile(configuredPath, io)) return { path: configuredPath, root: inferRoot(configuredPath) };
	// A bare command name (no path separators) is accepted as-is; an absolute
	// path that does not exist must fall through to the next candidate so a
	// stale configured path is reported as missing instead of silently claimed.
	const absolute = platform === "win32" ? /^[A-Za-z]:[\\/]/u.test(configuredPath) || configuredPath.startsWith("\\\\") : configuredPath.startsWith("/");
	if (!absolute) {
		const lower = configuredPath.toLowerCase();
		const base = lower.split(/[\\/]/u).pop() ?? "";
		for (const binary of binaries) {
			for (const extension of platform === "win32" ? [...WIN_EXTENSIONS, ""] : [""]) {
				if (base === (binary + extension).toLowerCase()) {
					const root = dirname(configuredPath);
					return { path: configuredPath, root: isAbsolutePath(root) ? root : null };
				}
			}
		}
	}
	if (!isDirectory(configuredPath, io)) return undefined;
	const dirs = [configuredPath, ...rootDirs.map((entry) => join(configuredPath, ...entry.split("/")))];
	for (const directory of dirs) {
		for (const binary of binaries) {
			const found = findInDirectory(directory, binary, platform, io);
			if (found !== null) return { path: found, root: configuredPath };
		}
	}
	return undefined;
}

/**
 * Build an environment map from the host environment plus the non-sensitive
 * env maps from config entries. Never mutates process.env.
 *
 * Variable names are case-insensitive on Windows only: a `Path`/`PATH` pair is
 * deduplicated there, while POSIX keeps both `http_proxy` and `HTTP_PROXY`.
 *
 * @param environment - host environment.
 * @param platform - platform id (dedup case-insensitively only on win32).
 * @param envMaps - candidate env maps (already validated).
 * @returns the merged environment.
 */
function mergeProbeEnv(environment, platform, ...envMaps) {
	const out = { ...(environment ?? {}) };
	const caseInsensitive = platform === "win32";
	for (const env of envMaps) {
		for (const [name, value] of Object.entries(env ?? {})) {
			if (isSensitiveEnv(name, value)) continue;
			if (caseInsensitive) {
				const lower = name.toLowerCase();
				for (const existing of Object.keys(out)) {
					if (existing !== name && existing.toLowerCase() === lower) delete out[existing];
				}
			}
			out[name] = value;
		}
	}
	return out;
}

/**
 * Wrap one derived env map whose PATH must prepend the host PATH instead of
 * replacing it for subprocess probes.
 *
 * @param environment - host environment.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @param envMap - derived/env override map.
 * @returns the env map safe for a probe subprocess.
 */
function withProbePath(environment, platform, io, envMap) {
	if (envMap === null || typeof envMap !== "object" || typeof envMap.PATH !== "string") return envMap;
	return { ...envMap, PATH: prependPath(environment, splitPath(envMap.PATH, platform), platform, io) };
}

/**
 * Prepend directories to the PATH value of one derived env map.
 *
 * @param environment - host environment.
 * @param directories - directories to prepend (existing ones only).
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns the merged PATH string.
 */
function prependPath(environment, directories, platform, io) {
	const existing = environment?.[envKeyOf(environment, "PATH") ?? "PATH"] ?? "";
	const separator = platform === "win32" ? ";" : ":";
	const out = [];
	for (const directory of [...directories, ...splitPath(existing, platform)]) {
		if (typeof directory !== "string" || directory.length === 0 || out.includes(directory)) continue;
		out.push(directory);
	}
	return out.join(separator);
}

/**
 * Pick the first existing directory from candidates.
 *
 * @param candidates - candidate directories.
 * @param io - injectable fs operations.
 * @returns the first existing directory, or null.
 */
function firstExistingDirectory(candidates, io) {
	for (const candidate of candidates) {
		if (isDirectory(candidate, io)) return candidate;
	}
	return null;
}

/**
 * Derive GDAL_DATA / PROJ data variables from an install root when the dirs exist.
 *
 * @param root - installation root.
 * @param library - "gdal" or "proj".
 * @param io - injectable fs operations.
 * @returns derived env map, empty when the directories do not exist.
 */
function deriveRootEnv(root, library, io) {
	const out = {};
	const gdalData = firstExistingDirectory([join(root, "apps", "gdal", "share", "gdal"), join(root, "share", "gdal")], io);
	const projData = firstExistingDirectory([join(root, "share", "proj"), join(root, "apps", "proj", "share", "proj")], io);
	if ((library === "gdal" || library === "osgeo4w") && gdalData !== null) out.GDAL_DATA = gdalData;
	if ((library === "gdal" || library === "proj" || library === "osgeo4w") && projData !== null) {
		out.PROJ_LIB = projData;
		out.PROJ_DATA = projData;
	}
	return out;
}

/**
 * Derive the subprocess environment of an OSGeo4W installation.
 *
 * @param installRoot - OSGeo4W root.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @param environment - host environment.
 * @returns the derived env map (GDAL/PROJ data and PATH).
 */
function osgeo4wEnv(installRoot, platform, io, environment) {
	const out = deriveRootEnv(installRoot, "osgeo4w", io);
	const binDir = join(installRoot, "bin");
	if (isDirectory(binDir, io)) out.PATH = binDir;
	return out;
}

/**
 * Derive the subprocess environment of a QGIS release/LTS installation.
 *
 * This mirrors what OSGeo4W's qgis_process-qgis-ltr.bat sets: prefix, plugin
 * paths, Python path, GDAL/PROJ data and PATH. It lets the bundled
 * qgis_process.exe and PyQGIS run without opening a shell first.
 *
 * @param runtime - "qgis" or "qgis-ltr".
 * @param installRoot - installation root.
 * @param prefix - QGIS prefix (apps/qgis or apps/qgis-ltr).
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @param environment - host environment.
 * @returns the derived env map.
 */
function qgisEnv(runtime, installRoot, prefix, platform, io, environment) {
	const out = {};
	if (typeof prefix === "string" && prefix.length > 0) out.QGIS_PREFIX_PATH = prefix;
	const pythonDir = typeof prefix === "string" ? join(prefix, "python") : null;
	if (pythonDir !== null && isDirectory(pythonDir, io)) out.PYTHONPATH = pythonDir;
	const qtDirs = [];
	if (typeof prefix === "string" && isDirectory(join(prefix, "qtplugins"), io)) qtDirs.push(join(prefix, "qtplugins"));
	if (isDirectory(join(installRoot, "apps", "qt5", "plugins"), io)) qtDirs.push(join(installRoot, "apps", "qt5", "plugins"));
	if (qtDirs.length > 0) out.QT_PLUGIN_PATH = qtDirs.join(platform === "win32" ? ";" : ":");
	Object.assign(out, deriveRootEnv(installRoot, "osgeo4w", io));
	const pathDirs = [];
	const pushPathDir = (directory) => {
		if (typeof directory === "string" && directory.length > 0 && !pathDirs.includes(directory)) pathDirs.push(directory);
	};
	if (typeof prefix === "string") pushPathDir(join(prefix, "bin"));
	pushPathDir(join(installRoot, "apps", "qt5", "bin"));
	pushPathDir(join(installRoot, "bin"));
	// Keep the derived PATH self-contained (only the installation's own bin
	// directories) so the plan's env stays short and independent of the caller.
	out.PATH = pathDirs.filter((directory) => isDirectory(directory, io)).join(platform === "win32" ? ";" : ":");
	return out;
}

/**
 * Find a versioned GRASS launcher wrapper (for example `grass86.bat`) in one
 * directory.
 *
 * OSGeo4W installs GRASS only as such a wrapper, so the configured root,
 * extraPaths and PATH must recognise it exactly like the OSGeo4W scanner does.
 *
 * @param directory - directory to list.
 * @param io - injectable fs operations.
 * @returns the absolute wrapper path, or null.
 */
function findGrassWrapper(directory, io = {}) {
	try {
		const entries = (io.readdirSync ?? readdirSync)(directory);
		const names = entries.map((entry) => (typeof entry === "string" ? entry : entry?.name)).filter((name) => typeof name === "string");
		const wrapper = names
			.filter((name) => /^grass(?:\d+|x)?\.(?:bat|cmd|exe)$/iu.test(name))
			.sort((left, right) => left.length - right.length || left.localeCompare(right))[0];
		return wrapper === undefined ? null : join(directory, wrapper);
	} catch {
		return null;
	}
}

/**
 * Scan one OSGeo4W root for the binaries of every library it covers.
 *
 * GRASS on OSGeo4W is launched through a versioned wrapper such as
 * bin/grass86.bat; that wrapper is matched by name within bin/ only.
 *
 * @param root - OSGeo4W root directory.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns { library: { binaries: { name: path } } }.
 */
function scanOsgeo4w(root, platform, io) {
	const dirs = [join(root, "bin"), root, join(root, "Library", "bin"), join(root, "Scripts")];
	const out = {};
	for (const library of librariesOfRuntime("osgeo4w")) {
		const wanted = [...new Set(recipesOfLibrary(library).flatMap((recipe) => recipe.binaries))];
		const binaries = {};
		for (const binary of wanted) {
			for (const directory of dirs) {
				const found = findInDirectory(directory, binary, platform, io);
				if (found !== null) {
					binaries[binary] = found;
					break;
				}
			}
		}
		if (binaries.grass === undefined && library === "grass") {
			const wrapper = findGrassWrapper(join(root, "bin"), io);
			if (wrapper !== null) binaries.grass = wrapper;
		}
		if (Object.keys(binaries).length > 0) out[library] = { binaries };
	}
	return out;
}

/**
 * Decide which QGIS line a generic root's version belongs to.
 *
 * Only used when a root has no release/LTS-specific layout (for example
 * /usr/bin/qgis_process on Linux): the current release line is 4.x and the
 * LTS line is 3.x. Explicitly configured paths and specific layouts are never
 * reclassified.
 *
 * @param runtime - "qgis" or "qgis-ltr".
 * @param version - parsed version string.
 * @returns whether the version matches the runtime line.
 */
function matchesQgisLine(runtime, version) {
	if (typeof version !== "string") return false;
	if (/(?:^|[^a-z])(?:ltr|lts)(?:[^a-z]|$)/iu.test(version)) return runtime === "qgis-ltr";
	const parts = version.split(/[^0-9]+/u).filter((part) => part.length > 0).map(Number);
	if (parts.length === 0 || !Number.isFinite(parts[0])) return false;
	const major = parts[0];
	const minor = parts[1] ?? 0;
	if (major === 3) {
		// QGIS 3.x long-term releases (and the final 3.x line) are LTS builds;
		// other 3.x minor releases belong to the release train.
		const lts = QGIS_3_LTS_MINORS.has(minor) || minor >= 44;
		return runtime === "qgis-ltr" ? lts : !lts;
	}
	if (major === 4) return runtime === "qgis";
	if (major >= 5) return runtime === "qgis";
	return false;
}

/**
 * Report whether one Windows QGIS batch wrapper names a specific line.
 *
 * @param runtime - "qgis" or "qgis-ltr".
 * @param wrapper - wrapper file name.
 * @returns whether the wrapper is line-specific.
 */
function isLineSpecificWrapper(runtime, wrapper) {
	const name = String(wrapper ?? "");
	return runtime === "qgis-ltr" ? /^qgis_process-qgis-ltr\.(?:bat|cmd)$/iu.test(name) : /^qgis_process-qgis\.(?:bat|cmd)$/iu.test(name);
}

/**
 * Probe bundled Python interpreters in order until one can import the module.
 *
 * @param pythons - candidate interpreter paths.
 * @param module - module to import (`qgis` or `osgeo`).
 * @param options - probePythonModule options (search disabled, neutral cwd for Python).
 * @returns { interpreter, module, version, index } of the first success, or null.
 */
function probeBundledPython(pythons, module, options) {
	for (let index = 0; index < pythons.length; index += 1) {
		const interpreter = pythons[index];
		const probe = probePythonModule(interpreter, module, options);
		if (probe.ok) return { interpreter, module, version: probe.version, index };
	}
	return null;
}

/**
 * Probe one runtime/bundle.
 *
 * @param runtime - canonical runtime id.
 * @param options - discovery options: normalized config, prefs store,
 *   environment, platform, cwd, home, io, run, now, timeoutMs, plus
 *   "bundleRoots" (explicit candidate roots; when "knownDirs" is supplied
 *   without "bundleRoots", automatic bundle roots are skipped for
 *   deterministic tests) and "versionCache" (Map).
 * @returns the runtime record.
 */
function probeRuntimeInner(runtime, options = {}) {
	const checkedAt = new Date((options.now ?? Date.now)()).toISOString();
	const platform = options.platform ?? process.platform;
	const environment = options.environment ?? process.env;
	const io = options.io ?? {};
	const config = options.config;
	const def = RUNTIME_DEFS[runtime];
	const checked = [];
	const record = {
		id: runtime,
		kind: def?.kind ?? "standalone",
		label: RUNTIME_LABELS[runtime] ?? runtime,
		found: false,
		source: "missing",
		path: null,
		executable: null,
		root: null,
		prefix: null,
		workdir: null,
		version: null,
		binaries: {},
		env: {},
		libraries: [],
		covers: def?.libraries !== undefined ? [...def.libraries] : [],
		checked,
		error: null,
		checkedAt
	};
	if (def === undefined) {
		record.error = "unknown runtime " + runtime;
		return record;
	}
	if (record.kind === "node") {
		const configured = config?.runtimes?.node?.path;
		const prefEntry = readPrefsDoc(options).runtimes?.node;
		const preferred = prefEntry?.path;
		if (configured === undefined && preferred === undefined && options.auto === false) {
			// auto=false disables automatic discovery: the implicit process workspace
			// is not probed, only an explicit config path or remembered preference is.
			record.source = "missing";
			record.error = "node 工作区未配置（auto=false 时不自动探测当前工作区）";
			return record;
		}
		const workdir = configured ?? preferred ?? (typeof options.cwd === "string" && options.cwd.length > 0 ? options.cwd : process.cwd());
		record.workdir = workdir;
		record.path = workdir;
		record.root = workdir;
		record.source = configured !== undefined ? "config" : preferred !== undefined ? "preference" : "workspace";
		checked.push(configured ?? preferred ?? "cwd");
		record.found = isDirectory(workdir, io);
		record.env = mergeProbeEnv({}, platform, prefEntry?.env, config?.runtimes?.node?.env);
		if (record.found) record.libraries = [...record.covers];
		else {
			record.source = "missing";
			record.error = "node 工作区目录不存在：" + workdir;
		}
		return record;
	}
	const configuredTimeout = effectiveProbeTimeout(options, config);
	const timeoutMs = configuredTimeout ?? DEFAULT_PROBE_TIMEOUT_MS;
	const pythonTimeoutMs = configuredTimeout ?? PYTHON_PROBE_TIMEOUT_MS;
	const qgisTimeoutMs = configuredTimeout ?? QGIS_PROBE_TIMEOUT_MS;
	const configEnv = { ...(config?.runtimes?.[runtime]?.env ?? {}) };
	const runtimeConfig = config?.runtimes?.[runtime];
	const runtimePref = readPrefsDoc(options).runtimes?.[runtime];
	const prefEnv = runtimePref?.env;
	const env = mergeProbeEnv(environment, platform, prefEnv, configEnv);
	const runOptions = { timeoutMs, env, platform, run: options.run };
	const configPath = runtimeConfig?.path;
	const prefPath = runtimePref?.path;
	const versionCache = options.versionCache;

	if (record.kind === "bundle") {
		const candidates = [];
		const add = (path, source) => {
			if (typeof path === "string" && path.length > 0 && !candidates.some((entry) => entry.path === path)) candidates.push({ path, source });
		};
		add(configPath, "config");
		add(prefPath, "preference");
		const autoRoots = Array.isArray(options.bundleRoots)
			? options.bundleRoots
			: options.knownDirs !== undefined
				? []
				: knownBundleRoots(runtime, { environment, platform, home: options.home, io });
		for (const root of autoRoots) add(root, "known-dir");
		for (const entry of candidates) {
			checked.push(entry.path);
			if (!isDirectory(entry.path, io) && !isFile(entry.path, io)) continue;
			const auto = entry.source === "known-dir" && options.auto !== false;
			if (runtime === "qgis" || runtime === "qgis-ltr") {
				if (auto && rootConflictsWithOtherLine(entry.path, runtime, platform, io)) continue;
				const located = locateQgis(runtime, entry.path, platform, io, environment);
				if (located === undefined) continue;
				const bundleEnv = qgisEnv(runtime, located.installRoot, located.prefix, platform, io, environment);
				const envForProbe = mergeProbeEnv(environment, platform, withProbePath(environment, platform, io, bundleEnv), prefEnv, configEnv);
				const rawVersion = located.process !== null ? cachedVersion(located.process, { ...runOptions, timeoutMs: qgisTimeoutMs, env: envForProbe }, versionCache) : null;
				const mapservOnly = located.process === null && located.mapserv !== null;
				if (auto && !located.specific && !mapservOnly && located.process !== null && !matchesQgisLine(runtime, rawVersion)) continue;
				let pyqgis = null;
				if (located.pythons.length > 0) {
					pyqgis = probeBundledPython(located.pythons, "qgis", { ...runOptions, timeoutMs: pythonTimeoutMs, env: envForProbe });
				}
				if (auto && !located.specific && located.process === null && !mapservOnly) {
					if (pyqgis === null || !matchesQgisLine(runtime, pyqgis.version)) continue;
				}
				if (located.process === null && located.mapserv === null && pyqgis === null) continue;
				record.source = entry.source;
				record.root = located.installRoot;
				record.prefix = located.prefix;
				record.found = true;
				record.path = located.process ?? located.mapserv ?? (pyqgis !== null ? pyqgis.interpreter : located.installRoot);
				record.executable = located.process ?? located.mapserv ?? (pyqgis !== null ? pyqgis.interpreter : null);
				record.version = rawVersion ?? (pyqgis !== null ? pyqgis.version : null);
				const bundleBinaries = {};
				if (located.process !== null) bundleBinaries.qgis_process = located.process;
				if (located.mapserv !== null) bundleBinaries["qgis_mapserv.fcgi"] = located.mapserv;
				record.binaries = { qgis: bundleBinaries };
				record.libraries = ["qgis"];
				record.pythons = located.pythons;
				record.pyqgis = pyqgis;
				record.env = mergeProbeEnv({}, platform, bundleEnv, prefEnv, configEnv);
				return record;
			}
			const libraries = scanOsgeo4w(entry.path, platform, io);
			if (Object.keys(libraries).length === 0) continue;
			const bundleEnv = osgeo4wEnv(entry.path, platform, io, environment);
			record.source = entry.source;
			record.root = entry.path;
			record.path = entry.path;
			record.found = true;
			record.libraries = Object.keys(libraries);
			for (const [library, info] of Object.entries(libraries)) record.binaries[library] = info.binaries;
			const firstBinaries = Object.values(libraries)[0]?.binaries ?? {};
			record.executable = Object.values(firstBinaries)[0] ?? null;
			record.pythons = bundlePythonInterpreters(entry.path, null, platform, io);
			record.env = mergeProbeEnv({}, platform, bundleEnv, prefEnv, configEnv);
			if (record.pythons.length > 0) {
				const envForProbe = mergeProbeEnv(environment, platform, withProbePath(environment, platform, io, record.env));
				record.python = probeBundledPython(record.pythons, "osgeo", { ...runOptions, timeoutMs: pythonTimeoutMs, env: envForProbe });
			}
			return record;
		}
		return record;
	}

	// Language, container and standalone runtimes: resolve one executable.
	const binaries = [...(def.binaries ?? [])];
	const resolveFromPath = (value, source) => {
		if (isDirectory(value, io) && record.kind === "standalone") {
			for (const dir of [value, join(value, "bin")]) {
				for (const binary of binaries) {
					const found = findInDirectory(dir, binary, platform, io);
					if (found !== null) return { path: found, root: value, source };
				}
			}
		}
		const located = locateRuntimeExecutable(value, binaries, def.rootDirs ?? [], platform, io);
		return located === undefined ? undefined : { ...located, source };
	};
	let located;
	if (runtime === "docker" && options.auto !== false) {
		// Advanced per-library overrides tools.docker / remembered tools.docker still pin the CLI.
		const override = config?.tools?.docker;
		if (override !== undefined) {
			checked.push("config");
			const matches = scanConfiguredEntry(override, ["docker"], platform, io);
			if (matches.length > 0) located = { path: matches[0].path, root: override.root ?? inferRoot(matches[0].path), source: "config" };
		}
		if (located === undefined) {
			const preferred = readPrefsDoc(options).tools?.docker;
			if (preferred !== undefined) {
				checked.push("preference");
				const matches = scanConfiguredEntry(preferred, ["docker"], platform, io);
				if (matches.length > 0) located = { path: matches[0].path, root: preferred.root ?? inferRoot(matches[0].path), source: "preference" };
			}
		}
	}
	if (configPath !== undefined) {
		checked.push("config");
		const resolved = resolveFromPath(configPath, "config");
		if (resolved !== undefined) located = resolved;
		else checked.push(configPath);
	}
	if (located === undefined && options.prefs !== undefined && prefPath !== undefined) {
		checked.push("preference");
		const resolved = resolveFromPath(prefPath, "preference");
		if (resolved !== undefined) located = resolved;
		else checked.push(prefPath);
	}
	if (located === undefined && options.auto !== false) {
		const extraDirs = config?.discovery?.extraPaths ?? [];
			const envDirs = [];
			if (runtime === "java" && typeof environment?.JAVA_HOME === "string") envDirs.push(join(environment.JAVA_HOME, "bin"));
			if (runtime === "dotnet" && typeof environment?.DOTNET_ROOT === "string") envDirs.push(environment.DOTNET_ROOT);
			if (runtime === "python" && typeof environment?.OPENGIS_PYTHON === "string") envDirs.push(dirname(environment.OPENGIS_PYTHON));
			const known = options.knownDirs ?? knownDirectories({ environment, platform, home: options.home, io });
			const pathEnv = environment?.[envKeyOf(environment, "PATH") ?? "PATH"];
			const dirs = [...envDirs, ...extraDirs, ...splitPath(pathEnv, platform), ...known];
		for (const directory of dirs) {
			if (!checked.includes(directory)) checked.push(directory);
			for (const binary of binaries) {
				const found = findInDirectory(directory, binary, platform, io);
				if (found !== null) {
					located = { path: found, root: inferRoot(found), source: known.includes(directory) && !extraDirs.includes(directory) ? "known-dir" : "path" };
					break;
				}
			}
			if (located !== undefined) break;
		}
		// Python embedded in a detected OSGeo4W/QGIS installation.
		if (located === undefined && runtime === "python" && options.bundleRoots === undefined && options.knownDirs === undefined) {
			const roots = [...knownBundleRoots("osgeo4w", { environment, platform, home: options.home, io }), ...knownBundleRoots("qgis", { environment, platform, home: options.home, io })];
			for (const root of roots) {
				if (!checked.includes(root)) checked.push(root);
				for (const interpreter of bundlePythonInterpreters(root, null, platform, io)) {
					located = { path: interpreter, root, source: "known-dir" };
					break;
				}
				if (located !== undefined) break;
			}
		}
	}
	if (located !== undefined) {
		record.found = true;
		record.source = located.source;
		record.executable = located.path;
		record.path = located.path;
		record.root = located.root ?? inferRoot(located.path);
		record.version = cachedVersion(located.path, runOptions, versionCache);
		record.libraries = [...record.covers];
		// Only a real, existing absolute install root may derive JAVA_HOME/DOTNET_ROOT:
		// a bare command name or relative "." must not leak into the child env.
		const rootExists = typeof record.root === "string" && isAbsolutePath(record.root) && isDirectory(record.root, io);
		const derivedHome = runtime === "java" && rootExists ? { JAVA_HOME: record.root } : runtime === "dotnet" && rootExists ? { DOTNET_ROOT: record.root } : undefined;
		record.env = mergeProbeEnv({}, platform, derivedHome, prefEnv, configEnv);
		if (runtime === "python") record.python = { interpreter: located.path, version: record.version };
	}
	return record;
}

/**
 * Probe every runtime/bundle in panel order.
 *
 * @param options - discovery options.
 * @returns { <runtime>: record }.
 */
export function probeRuntime(runtime, options = {}) {
	try {
		return probeRuntimeInner(runtime, options);
	} catch (cause) {
		const def = RUNTIME_DEFS[runtime];
		return {
			id: runtime,
			kind: def?.kind ?? "standalone",
			label: RUNTIME_LABELS[runtime] ?? runtime,
			found: false,
			source: "missing",
			path: null,
			executable: null,
			root: null,
			prefix: null,
			workdir: null,
			version: null,
			binaries: {},
			env: {},
			libraries: [],
			covers: def?.libraries !== undefined ? [...def.libraries] : [],
			checked: [],
			error: describe(cause),
			checkedAt: new Date().toISOString()
		};
	}
}

export function probeRuntimes(options = {}) {
	const out = {};
	for (const runtime of runtimeIds()) out[runtime] = probeRuntime(runtime, options);
	return out;
}

/**
 * Pick the runtime record to use for one library.
 *
 * @param runtimeLines - covering runtime ids in preferred order.
 * @param runtimeRecords - probed runtime records keyed by runtime id.
 * @returns { line, record } of the chosen record, or undefined.
 */
function chooseRuntimeRecord(runtimeLines, runtimeRecords) {
	const candidates = runtimeLines.map((line) => ({ line, record: runtimeRecords?.[line] })).filter((entry) => entry.record !== undefined);
	if (candidates.length === 0) return undefined;
	const rank = (record) => (record.source === "config" ? 0 : record.source === "preference" ? 1 : 2);
	const found = candidates.filter((entry) => entry.record.found === true).sort((left, right) => rank(left.record) - rank(right.record));
	if (found.length > 0) return found[0];
	return candidates[0];
}

/**
 * Collect the Python interpreters worth probing for one library.
 *
 * @param options - { runtimeLines, runtimeRecord, chosenLine, runtimeRecords, toolConfig, config, environment, platform, io, roots }.
 * @returns absolute interpreter paths (when any exist), or bare fallback names.
 */
function libraryPythonInterpreters(options) {
	const { runtimeLines, runtimeRecord, chosenLine, runtimeRecords, toolConfig, config, environment, platform, io, roots } = options;
	const out = [];
	const push = (value) => {
		if (typeof value === "string" && value.length > 0 && !out.includes(value)) out.push(value);
	};
	for (const line of runtimeLines) {
		const record = runtimeRecords?.[line];
		if (record === undefined) continue;
		if (record.kind === "language" && record.found === true && typeof record.executable === "string") push(record.executable);
		if (Array.isArray(record.pythons)) for (const candidate of record.pythons) push(candidate);
		if (record.pyqgis !== undefined && record.pyqgis !== null) push(record.pyqgis.interpreter);
		if (record.python !== undefined && record.python !== null) push(record.python.interpreter);
	}
	if (runtimeRecord !== undefined && runtimeRecord.kind === "language" && runtimeRecord.found === true && typeof runtimeRecord.executable === "string") push(runtimeRecord.executable);
	const pythonRecord = runtimeRecords?.python;
	if (pythonRecord !== undefined && pythonRecord.kind === "language" && pythonRecord.found === true && typeof pythonRecord.executable === "string") push(pythonRecord.executable);
	const configuredRoot = toolConfig?.root ?? config?.runtimes?.[chosenLine]?.path;
	const existing = out.filter((candidate) => isFile(candidate, io));
	if (existing.length > 0) return existing;
	const generated = [];
	for (const candidate of pythonInterpreters({ environment, platform, root: configuredRoot, roots, io })) {
		if (!generated.includes(candidate)) generated.push(candidate);
	}
	const absolute = generated.filter((candidate) => /[\\/]/u.test(candidate) && isFile(candidate, io));
	if (absolute.length > 0) return absolute;
	return generated.filter((candidate) => !/[\\/]/u.test(candidate));
}

/**
 * Read the configured env map of one runtime (undefined when absent).
 *
 * @param config - normalized plugin config.
 * @param runtime - canonical runtime id, or null/undefined.
 * @returns the env map, or undefined.
 */
function configuredEnvForRuntime(config, runtime) {
	if (typeof runtime !== "string" || runtime.length === 0) return undefined;
	return config?.runtimes?.[runtime]?.env;
}

/**
 * Read the preference document without ever throwing.
 *
 * @param options - discovery options, optionally carrying a preference store.
 * @returns the document, or an empty object on failure.
 */
function readPrefsDoc(options) {
	try {
		return options.prefs?.read?.() ?? {};
	} catch {
		return {};
	}
}

/**
 * Resolve an explicitly configured probe timeout.
 *
 * normalizeConfig() always fills discovery.probeTimeoutMs with the 3000ms
 * default, which would otherwise mask the per-probe cold-start defaults for
 * Python imports and QGIS. An explicit options.timeoutMs or a non-default
 * configured probeTimeoutMs overrides all of them.
 *
 * @param options - discovery options.
 * @param config - normalized plugin config.
 * @returns the explicit timeout, or undefined when defaults apply.
 */
function effectiveProbeTimeout(options, config) {
	if (options.timeoutMs !== undefined) return options.timeoutMs;
	const configured = config?.discovery?.probeTimeoutMs;
	if (configured === undefined || configured === DEFAULT_PROBE_TIMEOUT_MS) return undefined;
	return configured;
}

/**
 * Version of one binary inside a bundle/QGIS record. FastCGI binaries are never
 * spawned with `--version` (that blocks waiting for a FastCGI request and times
 * out); they reuse the bundle/QGIS version or report null.
 *
 * @param binary - executable base name.
 * @param path - executable path.
 * @param versionOf - version probe helper.
 * @param bundleVersion - version already established by the bundle probe.
 * @returns the version string or null.
 */
function binaryVersion(binary, path, versionOf, bundleVersion) {
	if (typeof binary === "string" && /\.fcgi$/iu.test(binary)) return bundleVersion ?? null;
	if (typeof path === "string" && /\.fcgi$/iu.test(path)) return bundleVersion ?? null;
	if (binary === "qgis_process" && bundleVersion !== null && bundleVersion !== undefined) return bundleVersion;
	return versionOf(path);
}

/**
 * Resolve a QGIS install root configured through tools.qgis.root or a
 * remembered per-library preference.
 *
 * Layout names (apps/qgis vs apps/qgis-ltr) and line-specific wrappers decide
 * the line first; only a generic root falls back to the version banner. Both
 * lines are supported with the same env derivation and PyQGIS probing as the
 * qgis/qgis-ltr runtime records so `tools.qgis.root` and `runtimes.qgis.path`
 * produce equivalent plans.
 *
 * @param input - root, runtime lines, platform/io/environment, config and probe settings.
 * @returns the resolved line/layout/env map, or undefined when nothing QGIS-like exists.
 */
function resolveQgisRoot(input) {
	const { root, runtimeLines, platform, io, environment, config, primaryRuntime, run, timeoutMs, pythonTimeoutMs, qgisTimeoutMs, versionCache, extraEnvMaps } = input;
	const locatedByLine = [];
	for (const line of runtimeLines) {
		const located = locateQgis(line, root, platform, io, environment);
		if (located === undefined) continue;
		if (located.process === null && located.mapserv === null && located.pythons.length === 0) continue;
		locatedByLine.push({ line, located });
	}
	if (locatedByLine.length === 0) return undefined;
	const specific = locatedByLine.find((entry) => entry.located.specific);
	const candidates = specific === undefined ? locatedByLine : [specific];
	const probeBase = { timeoutMs, platform, run };
	const evaluated = candidates.map((entry) => {
		const { line, located } = entry;
		const bundleEnv = qgisEnv(line, located.installRoot, located.prefix, platform, io, environment);
		const envMaps = [bundleEnv, configuredEnvForRuntime(config, primaryRuntime), configuredEnvForRuntime(config, line), ...extraEnvMaps];
		const envForProbe = mergeProbeEnv(
			environment,
			platform,
			withProbePath(environment, platform, io, bundleEnv),
			configuredEnvForRuntime(config, primaryRuntime),
			configuredEnvForRuntime(config, line),
			...extraEnvMaps
		);
		const rawVersion = located.process !== null ? cachedVersion(located.process, { ...probeBase, timeoutMs: qgisTimeoutMs, env: envForProbe }, versionCache) : null;
		return { line, located, bundleEnv, envMaps, envForProbe, rawVersion, pyqgis: null };
	});
	const probePython = (entry) => {
		if (entry.pyqgis !== null || entry.located.pythons.length === 0) return entry.pyqgis;
		entry.pyqgis = probeBundledPython(entry.located.pythons, "qgis", { ...probeBase, timeoutMs: pythonTimeoutMs, env: entry.envForProbe });
		return entry.pyqgis;
	};
	const versioned = evaluated.filter((entry) => entry.located.process !== null);
	if (versioned.length > 0) {
		const matched = versioned.find((entry) => entry.rawVersion !== null && matchesQgisLine(entry.line, entry.rawVersion));
		const chosen = matched ?? versioned[0];
		probePython(chosen);
		return chosen;
	}
	// No qgis_process: probe the first interpreter set once and match the line by
	// the PyQGIS version; mapserv-only roots fall back to the first candidate.
	let pyqgisProbed = false;
	for (const entry of evaluated) {
		if (entry.located.pythons.length > 0) {
			if (!pyqgisProbed) {
				const firstPython = probeBundledPython(entry.located.pythons, "qgis", { ...probeBase, timeoutMs: pythonTimeoutMs, env: entry.envForProbe });
				pyqgisProbed = true;
				for (const other of evaluated) other.pyqgis = firstPython;
			}
			if (entry.pyqgis !== null && matchesQgisLine(entry.line, entry.pyqgis.version)) return entry;
		}
		if (entry.located.mapserv !== null) return entry;
	}
	return evaluated[0];
}

/**
 * Copy a resolved QGIS root into a library discovery record.
 *
 * @param record - the library record being built.
 * @param source - "config" or "preference".
 * @param resolved - resolveQgisRoot() result.
 * @param extra - { binariesWanted, versionOf, platform, io, explicitEntry }.
 */
function applyQgisRootRecord(record, source, resolved, extra) {
	const { binariesWanted, versionOf, platform, io, explicitEntry } = extra;
	record.source = source;
	record.runtime = resolved.line;
	record.root = resolved.located.installRoot;
	record.prefix = resolved.located.prefix;
	const binaries = {};
	if (resolved.located.process !== null) binaries.qgis_process = { path: resolved.located.process, version: resolved.rawVersion ?? null };
	if (resolved.located.mapserv !== null) binaries["qgis_mapserv.fcgi"] = { path: resolved.located.mapserv, version: resolved.rawVersion ?? resolved.pyqgis?.version ?? null };
	if (explicitEntry?.binaries !== undefined) {
		for (const match of scanConfiguredEntry({ binaries: explicitEntry.binaries }, binariesWanted, platform, io)) {
			binaries[match.binary] = { path: match.path, version: binaryVersion(match.binary, match.path, versionOf, resolved.rawVersion) };
		}
	}
	record.binaries = binaries;
	record.executable = binaries.qgis_process?.path ?? binaries["qgis_mapserv.fcgi"]?.path ?? resolved.pyqgis?.interpreter ?? null;
	record.python = resolved.pyqgis;
	record.env = mergeProbeEnv({}, platform, ...resolved.envMaps);
	record.found = true;
}

/**
 * Build the docker missing-image error message from the classified inspect
 * failures, so a stopped daemon never gets a "pull the image" hint.
 *
 * @param images - image references that were inspected.
 * @param errors - classified errors observed.
 * @returns the error text.
 */
function dockerLookupError(images, errors) {
	const daemon = errors.find((entry) => entry.error === "daemon-unreachable");
	if (daemon !== undefined) return "Docker CLI 可用，但无法连接 Docker 守护进程（请先启动 Docker Desktop / daemon），未检查镜像 " + images.join(", ");
	const permission = errors.find((entry) => entry.error === "permission-denied");
	if (permission !== undefined) return "Docker CLI 可用，但当前用户无权访问 Docker 守护进程（permission denied），未检查镜像 " + images.join(", ");
	const unknown = errors.find((entry) => entry.error !== "image-missing");
	if (unknown !== undefined) return "Docker 镜像检查失败（" + unknown.error + "），镜像 " + images.join(", ");
	return "docker 可用，但本地未找到镜像 " + images.join(", ") + "（拉取镜像需要你授权）";
}

/**
 * Read one installed Node module: existence plus its package.json version.
 *
 * @param cwd - workspace directory.
 * @param module - module name.
 * @param io - injectable fs operations.
 * @returns { installed, version }.
 */
function readInstalledModule(cwd, module, io) {
	if (typeof cwd !== "string" || cwd.length === 0) return { installed: false, version: null };
	const path = join(cwd, "node_modules", ...module.split("/"), "package.json");
	if (!isFile(path, io)) return { installed: false, version: null };
	const readFile = io.readFileSync ?? readFileSync;
	try {
		const parsed = JSON.parse(readFile(path, "utf8"));
		return { installed: true, version: typeof parsed?.version === "string" ? parsed.version : null };
	} catch {
		return { installed: true, version: null };
	}
}

/**
 * Probe one library and build its discovery record.
 *
 * @param library - canonical library id.
 * @param options - discovery options: normalized "config", "prefs" store,
 *   "environment", "platform", "cwd", "home", "io", "run", "now",
 *   "timeoutMs", plus precomputed "runtimeRecords" and "versionCache" when
 *   called from discoverTools().
 * @returns the discovery record for that library.
 */
function probeLibraryInner(library, options = {}) {
	const checkedAt = new Date((options.now ?? Date.now)()).toISOString();
	const platform = options.platform ?? process.platform;
	const environment = options.environment ?? process.env;
	const io = options.io ?? {};
	const config = options.config;
	const recipes = recipesOfLibrary(library);
	const def = LIBRARIES[library];
	const binariesWanted = [...new Set(recipes.flatMap((recipe) => recipe.binaries))];
	const pythonModules = [...new Set(recipes.flatMap((recipe) => recipe.pythonModules))];
	const nodeModules = [...new Set(recipes.flatMap((recipe) => recipe.nodeModules))];
	const imagesWanted = [...new Set(recipes.flatMap((recipe) => recipe.images))];
	const checked = [];
	const primaryRuntime = runtimeOfLibrary(library) ?? null;
	const runtimeLines = runtimesOfLibrary(library);
	const record = {
		id: library,
		runtime: primaryRuntime,
		found: false,
		source: "missing",
		root: null,
		executable: null,
		binaries: {},
		python: null,
		node: null,
		images: {},
		env: {},
		checked,
		error: null,
		checkedAt
	};
	if (def === undefined) {
		record.error = "unknown library " + library;
		return record;
	}
	if (recipes.every((recipe) => recipe.kind === "meta")) {
		record.found = true;
		record.source = "skill";
		return record;
	}
	const configuredTimeout = effectiveProbeTimeout(options, config);
	const timeoutMs = configuredTimeout ?? DEFAULT_PROBE_TIMEOUT_MS;
	const pythonTimeoutMs = configuredTimeout ?? PYTHON_PROBE_TIMEOUT_MS;
	const qgisTimeoutMs = configuredTimeout ?? QGIS_PROBE_TIMEOUT_MS;
	const toolConfig = config?.tools?.[library];
	const runtimeRecords =
		options.runtimeRecords ??
		(() => {
			const map = {};
			for (const line of runtimeLines) map[line] = probeRuntime(line, options);
			return map;
		})();
	const chosen = chooseRuntimeRecord(runtimeLines, runtimeRecords);
	const runtimeRecord = chosen?.record;
	const chosenLine = chosen?.line ?? primaryRuntime;
	if (chosen !== undefined && runtimeRecord.found === true) record.runtime = chosen.line;
	const versionCache = options.versionCache;
	const prefDoc = readPrefsDoc(options);
	const prefTools = prefDoc.tools ?? {};
	const runtimeConfigEnvMaps = [configuredEnvForRuntime(config, primaryRuntime), configuredEnvForRuntime(config, chosenLine)];
	const pushChecked = (entry) => {
		if (typeof entry === "string" && entry.length > 0 && !checked.includes(entry)) checked.push(entry);
	};
	const baseProbeEnvMaps = [...runtimeConfigEnvMaps, toolConfig?.env];
	const probeEnv = mergeProbeEnv(environment, platform, ...baseProbeEnvMaps.map((envMap) => withProbePath(environment, platform, io, envMap)));
	const runOptions = { timeoutMs, env: probeEnv, platform, run: options.run };
	const versionOf = (path, optionsOverride) => cachedVersion(path, optionsOverride ?? runOptions, versionCache);
	const qgisProbeOptions = { ...runOptions, timeoutMs: qgisTimeoutMs };
	const pythonProbeOptions = { ...runOptions, timeoutMs: pythonTimeoutMs };
	// Compose the record env from the runtime env, the tool override env and any
	// derived bundle env; the same maps drove the probe subprocess above.
	const assignEnv = (...maps) => {
		record.env = mergeProbeEnv({}, platform, ...maps);
	};
	// 1. Explicit per-library override (advanced).
	if (toolConfig !== undefined) {
		pushChecked("config");
		const isQgisRoot = (primaryRuntime === "qgis" || primaryRuntime === "qgis-ltr") && typeof toolConfig.root === "string";
		const resolvedQgis =
			isQgisRoot
				? resolveQgisRoot({
						root: toolConfig.root,
						runtimeLines,
						platform,
						io,
						environment,
						config,
						primaryRuntime,
						run: options.run,
						timeoutMs,
						pythonTimeoutMs,
						qgisTimeoutMs,
						versionCache,
						extraEnvMaps: [toolConfig.env]
					})
				: undefined;
		if (resolvedQgis !== undefined) {
			applyQgisRootRecord(record, "config", resolvedQgis, { binariesWanted, versionOf, platform, io, explicitEntry: toolConfig });
		} else {
			const matches = scanConfiguredEntry(toolConfig, binariesWanted, platform, io);
			if (matches.length > 0) {
				record.source = "config";
				record.root = toolConfig.root ?? null;
				record.executable = matches[0].path;
				record.binaries = Object.fromEntries(matches.map((match) => [match.binary, { path: match.path, version: binaryVersion(match.binary, match.path, versionOf, null) }]));
				assignEnv(...runtimeConfigEnvMaps, toolConfig.env);
				record.found = true;
			}
		}
	}

	// 1b. Runtime/bundle coverage: one configuration covers every skill in it.
	// A per-library remembered preference outranks the covering runtime/bundle,
	// matching the documented priority (tools override > runtimes > preference >
	// PATH/known dirs); when no preference exists the runtime covers the library.
	const hasLibraryPreference = prefTools[library] !== undefined;
	if (!record.found && !hasLibraryPreference && runtimeRecord !== undefined && runtimeRecord.found === true && record.runtime !== "docker") {
		const viaRuntime = runtimeRecord.source;
		if (runtimeRecord.kind === "bundle") {
			const bundle = runtimeRecord.binaries?.[library];
			if (bundle !== undefined && Object.keys(bundle).length > 0) {
				pushChecked("runtime:" + record.runtime);
				record.source = viaRuntime;
				record.root = runtimeRecord.root;
				record.executable = Object.values(bundle)[0] ?? null;
				const bundleVersion = runtimeRecord.version ?? null;
				record.binaries = Object.fromEntries(Object.entries(bundle).map(([binary, path]) => [binary, { path, version: binaryVersion(binary, path, versionOf, bundleVersion) }]));
				assignEnv(runtimeRecord.env, toolConfig?.env);
				if (library === "qgis") record.python = runtimeRecord.pyqgis ?? null;
				if (library === "gdal" && runtimeRecord.python !== undefined && runtimeRecord.python !== null) record.python = runtimeRecord.python;
				record.found = true;
			}
		} else if (runtimeRecord.kind === "standalone") {
			if (runtimeRecord.executable !== null) {
				pushChecked("runtime:" + record.runtime);
				record.source = viaRuntime;
				record.root = runtimeRecord.root;
				record.executable = runtimeRecord.executable;
				record.binaries = Object.fromEntries(binariesWanted.map((binary) => [binary, { path: runtimeRecord.executable, version: runtimeRecord.version }]));
				assignEnv(runtimeRecord.env, toolConfig?.env);
				record.found = true;
			}
		} else if (runtimeRecord.kind === "language") {
			// Library recipes backed by the language executable itself (Java/.NET libs).
			if (runtimeRecord.id === "java" || runtimeRecord.id === "dotnet") {
				pushChecked("runtime:" + record.runtime);
				record.source = viaRuntime;
				record.root = runtimeRecord.root;
				record.executable = runtimeRecord.executable;
				record.binaries = Object.fromEntries(binariesWanted.map((binary) => [binary, { path: runtimeRecord.executable, version: runtimeRecord.version }]));
				assignEnv(runtimeRecord.env, toolConfig?.env);
				record.found = true;
			}
		}
	}

	// 2. Per-library remembered preference (advanced override).
	if (!record.found) {
		const prefEntry = prefTools[library];
		if (prefEntry !== undefined) {
			pushChecked("preference");
			const isQgisRoot = (primaryRuntime === "qgis" || primaryRuntime === "qgis-ltr") && typeof prefEntry.root === "string";
			const resolvedQgis =
				isQgisRoot
					? resolveQgisRoot({
							root: prefEntry.root,
							runtimeLines,
							platform,
							io,
							environment,
							config,
							primaryRuntime,
							run: options.run,
							timeoutMs,
							pythonTimeoutMs,
							qgisTimeoutMs,
							versionCache,
							extraEnvMaps: [prefEntry.env, toolConfig?.env]
						})
					: undefined;
			if (resolvedQgis !== undefined) {
				applyQgisRootRecord(record, "preference", resolvedQgis, { binariesWanted, versionOf, platform, io, explicitEntry: prefEntry });
			} else {
				const matches = scanConfiguredEntry(prefEntry, binariesWanted, platform, io);
				if (matches.length > 0) {
					record.source = "preference";
					record.root = prefEntry.root ?? null;
					record.executable = matches[0].path;
					record.binaries = Object.fromEntries(matches.map((match) => [match.binary, { path: match.path, version: binaryVersion(match.binary, match.path, versionOf, null) }]));
					assignEnv(...runtimeConfigEnvMaps, prefEntry.env, toolConfig?.env);
					record.found = true;
				}
			}
		}
	}

	const auto = options.auto !== false;
	// Only binary-backed libraries search PATH/known directories: Python/Node/
	// Docker-only libraries record the candidates they actually probe.
	const binarySearch = auto && binariesWanted.length > 0;

	// 3. Extra configured paths, then PATH.
	if (!record.found && binarySearch) {
		const extraDirs = config?.discovery?.extraPaths ?? [];
		const pathDirs = splitPath(environment?.[envKeyOf(environment, "PATH") ?? "PATH"], platform);
		for (const directory of [...extraDirs, ...pathDirs]) {
			pushChecked(directory);
			const match = findBinaryInDirs(directory, binariesWanted, platform, io);
			if (match !== undefined) {
				record.source = extraDirs.includes(directory) ? "config" : "path";
				record.executable = match.path;
				record.binaries = { [match.binary]: { path: match.path, version: versionOf(match.path) } };
				record.root = inferRoot(match.path, match.binary);
				assignEnv(...runtimeConfigEnvMaps, toolConfig?.env);
				record.found = true;
				break;
			}
		}
	}

	// 4. Known installation directories.
	if (!record.found && binarySearch) {
		const known = options.knownDirs ?? knownDirectories({ environment, platform, home: options.home, io });
		for (const directory of known) {
			pushChecked(directory);
			const match = findBinaryInDirs(directory, binariesWanted, platform, io);
			if (match !== undefined) {
				record.source = "known-dir";
				record.executable = match.path;
				record.binaries = { [match.binary]: { path: match.path, version: versionOf(match.path) } };
				record.root = inferRoot(match.path, match.binary);
				assignEnv(...runtimeConfigEnvMaps, toolConfig?.env);
				record.found = true;
				break;
			}
		}
	}

	// 5. Python bindings: use the resolved Python runtime (or bundle interpreters)
	// before falling back to a PATH python.
	if (!record.found && auto && pythonModules.length > 0) {
		pushChecked("python-import");
		const roots = [];
		if (runtimeRecord?.kind === "bundle" && runtimeRecord.found === true && typeof runtimeRecord.root === "string") roots.push(runtimeRecord.root);
		const interpreters = libraryPythonInterpreters({ runtimeLines, runtimeRecord, chosenLine, runtimeRecords, toolConfig, config, environment, platform, io, roots });
		const pythonRecord = runtimeRecords.python;
		const importEnvMaps = [
			...runtimeConfigEnvMaps,
			runtimeRecord?.kind === "language" ? runtimeRecord.env : undefined,
			runtimeRecord?.kind === "bundle" && runtimeRecord.found === true ? runtimeRecord.env : undefined,
			pythonRecord !== undefined && pythonRecord.kind === "language" ? pythonRecord.env : undefined,
			toolConfig?.env
		];
		const importEnv = mergeProbeEnv(environment, platform, ...importEnvMaps.map((envMap) => withProbePath(environment, platform, io, envMap)));
		const importOptions = { ...runOptions, timeoutMs: pythonTimeoutMs, env: importEnv };
		let lastError = null;
		for (let index = 0; index < interpreters.length; index += 1) {
			const interpreter = interpreters[index];
			pushChecked(interpreter);
			for (const module of pythonModules) {
				pushChecked(module);
				const result = probePythonModule(interpreter, module, importOptions);
				if (result.ok) {
					record.source = "python-import";
					record.python = { interpreter, module, version: result.version, index };
					record.root = roots[0] ?? (runtimeRecord?.kind === "language" ? runtimeRecord.root ?? null : null);
					record.found = true;
					assignEnv(...importEnvMaps);
					break;
				}
				lastError = result.error;
			}
			if (record.found) break;
		}
		if (!record.found && record.error === null && typeof lastError === "string" && /timed?\s*out|etimedout|timeout/iu.test(lastError)) {
			record.error = "Python 导入探测超时：" + lastError;
		}
	}

	// 6. Workspace Node dependencies: installed packages satisfy the library; a
	// declared-only dependency is reported with its range and install hint but
	// does not count as found.
	if (!record.found && auto && nodeModules.length > 0) {
		pushChecked("node-dep");
		const workdir = runtimeRecord?.kind === "node" && runtimeRecord.found === true && typeof runtimeRecord.workdir === "string" ? runtimeRecord.workdir : (options.cwd ?? process.cwd());
		const deps = workspaceDependencies(workdir, io);
		const nodeEnvMaps = [runtimeConfigEnvMaps[0], runtimeRecord?.kind === "node" ? runtimeRecord.env : undefined, configuredEnvForRuntime(config, "node"), toolConfig?.env];
		let declaredOnly = null;
		for (const module of nodeModules) {
			pushChecked(module);
			const declared = deps[module];
			const installed = readInstalledModule(workdir, module, io);
			if (installed.installed) {
				record.source = "node-dep";
				record.node = { module, version: installed.version, declared: declared ?? null, installed: true, workdir };
				record.root = workdir;
				record.found = true;
				assignEnv(...nodeEnvMaps);
				break;
			}
			if (declared !== undefined && declaredOnly === null) declaredOnly = { module, declared };
		}
		if (!record.found && declaredOnly !== null) {
			record.node = { module: declaredOnly.module, version: null, declared: declaredOnly.declared, installed: false, workdir };
			if (record.error === null) {
				record.error = "Node 依赖 " + declaredOnly.module + " 已在 package.json 声明（" + declaredOnly.declared + "），但尚未安装：请在 " + workdir + " 运行 npm install";
			}
		}
	}

	// 7. Docker images, only when the docker runtime (CLI) is resolvable.
	if (!record.found && auto && imagesWanted.length > 0 && primaryRuntime === "docker") {
		const dockerRecord = runtimeRecord ?? runtimeRecords.docker;
		if (dockerRecord !== undefined && dockerRecord.found === true && typeof dockerRecord.executable === "string") {
			pushChecked("runtime:docker");
			const dockerPath = dockerRecord.executable;
			const dockerVersion = dockerRecord.version ?? versionOf(dockerPath);
			const dockerEnv = mergeProbeEnv(environment, platform, withProbePath(environment, platform, io, dockerRecord.env), toolConfig?.env);
			const dockerOptions = { ...runOptions, env: dockerEnv };
			const inspectErrors = [];
			for (const image of imagesWanted) {
				pushChecked(image);
				const inspected = probeDockerImage(dockerPath, image, dockerOptions);
				record.images[image] = { present: inspected.present, id: inspected.id };
				if (inspected.present && !record.found) {
					record.source = dockerRecord.source;
					record.executable = dockerPath;
					record.binaries = { docker: { path: dockerPath, version: dockerVersion } };
					record.root = dockerRecord.root ?? inferRoot(dockerPath);
					assignEnv(dockerRecord.env, toolConfig?.env);
					record.found = true;
				}
				if (!inspected.present && typeof inspected.error === "string" && inspected.error.length > 0) inspectErrors.push({ image, error: inspected.error });
			}
			if (!record.found) record.error = dockerLookupError(imagesWanted, inspectErrors);
		}
	}

	if (!record.found) {
		record.source = "missing";
		// Only binary-backed libraries echo the runtime's searched locations;
		// Python/Node-only libraries stay bounded to their actual candidates.
		if (runtimeRecord !== undefined && binariesWanted.length > 0) {
			for (const entry of runtimeRecord.checked ?? []) pushChecked(entry);
		}
		if (runtimeRecord?.error !== undefined && runtimeRecord.error !== null && record.error === null) record.error = runtimeRecord.error;
	}
	// Derive GDAL_DATA / PROJ_LIB from a root when the dirs exist; explicit env
	// overrides already in record.env win over the derived values.
	if (record.found && record.root !== null && (library === "gdal" || library === "proj")) {
		record.env = mergeProbeEnv({}, platform, deriveRootEnv(record.root, library, io), record.env);
	}
	return record;
}

/**
 * Build the complete discovery snapshot over every library plus every runtime.
 *
 * @param options - discovery options (config, prefs, environment, platform, cwd, home, io, run, now, timeoutMs, bundleRoots, knownDirs).
 * @returns { checkedAt, runtimes: { <runtime>: record }, tools: { <library>: record } }.
 */
export function probeLibrary(library, options = {}) {
	try {
		return probeLibraryInner(library, options);
	} catch (cause) {
		return {
			id: library,
			runtime: runtimeOfLibrary(library) ?? null,
			found: false,
			source: "missing",
			root: null,
			executable: null,
			binaries: {},
			python: null,
			node: null,
			images: {},
			env: {},
			checked: [],
			error: describe(cause),
			checkedAt: new Date().toISOString()
		};
	}
}

function discoverToolsInner(options = {}) {
	const clock = options.now ?? Date.now;
	const startedAt = new Date(clock()).toISOString();
	const normalized = { ...options, now: () => Date.parse(startedAt), versionCache: options.versionCache ?? new Map() };
	const runtimes = probeRuntimes(normalized);
	const tools = {};
	for (const library of Object.keys(LIBRARIES)) {
		tools[library] = probeLibrary(library, { ...normalized, runtimeRecords: runtimes });
	}
	// checkedAt marks the completion of the probe (not its start), matching the
	// cache TTL semantics: the snapshot is fresh for ttlMs from this instant.
	const checkedAt = new Date(clock()).toISOString();
	return { checkedAt, runtimes, tools };
}

/**
 * Build the complete discovery snapshot over every library plus every runtime.
 *
 * Never throws: an injected store or clock that throws yields an empty snapshot
 * carrying the error instead of propagating.
 *
 * @param options - discovery options (config, prefs, environment, platform, cwd, home, io, run, now, timeoutMs, bundleRoots, knownDirs).
 * @returns { checkedAt, runtimes: { <runtime>: record }, tools: { <library>: record } }.
 */
export function discoverTools(options = {}) {
	try {
		return discoverToolsInner(options);
	} catch (cause) {
		return { checkedAt: new Date().toISOString(), runtimes: {}, tools: {}, error: describe(cause) };
	}
}

/**
 * Create one discovery instance with a TTL cache.
 *
 * @param options - discovery options, including "now", optional "prefs"
 *   (preference store) and "auto" (false disables automatic PATH/known-dir/
 *   Python/Node/Docker discovery); "config" is the normalized plugin config.
 * @returns { discover({refresh}), invalidate(), ttlMs, snapshot() }.
 */
export function createDiscovery(options = {}) {
	const now = options.now ?? Date.now;
	const ttlMs = options.config?.discovery?.cacheTtlMs ?? DEFAULT_DISCOVERY.cacheTtlMs;
	let cached = null;
	let cachedAt = 0;

	/**
	 * Return the cached snapshot or recompute it.
	 *
	 * @param refresh - true to ignore and replace the cache (after an install or a config change).
	 * @returns the snapshot and its freshness.
	 */
	function discover(request = {}) {
		const at = now();
		const age = at - cachedAt;
		const fresh = cached !== null && age >= 0 && age < ttlMs;
		const useCache = request.refresh !== true && fresh;
		if (!useCache) {
			cached = discoverTools({ ...options, auto: options.config?.discovery?.auto !== false, prefs: options.prefs ?? options.prefsStore, now });
			// The TTL starts when the probe finishes, not when it started: a probe
			// slower than the TTL must not yield an already-expired entry.
			cachedAt = Date.parse(cached.checkedAt);
			if (!Number.isFinite(cachedAt)) cachedAt = now();
		}
		return { snapshot: cached, cached: useCache, cachedAt: new Date(cachedAt).toISOString(), ttlMs };
	}

	return {
		discover,
		invalidate() {
			cached = null;
			cachedAt = 0;
		},
		get ttlMs() {
			return ttlMs;
		}
	};
}

/**
 * Reduce a discovery snapshot to the compact environment evidence shape the
 * decision result and inspect mode return: one entry per library with the
 * found/source/version and the primary binary path.
 *
 * @param snapshot - discoverTools() result.
 * @returns { <library>: { found, source, version, path, root, checked, runtime } }.
 */
export function summarizeEnvironment(snapshot) {
	const out = {};
	for (const [library, record] of Object.entries(snapshot?.tools ?? {})) {
		const firstBinary = Object.values(record.binaries ?? {})[0];
		const node = record.node ?? null;
		const installedNodeVersion = node !== null && node.installed !== false ? node.version ?? null : null;
		const summary = {
			found: record.found === true,
			source: record.source,
			version: firstBinary?.version ?? record.python?.version ?? installedNodeVersion ?? null,
			path: firstBinary?.path ?? record.python?.interpreter ?? null,
			root: record.root ?? null,
			checked: [...(record.checked ?? [])],
			runtime: record.runtime ?? null
		};
		if (node !== null) {
			// Only an installed package reports a version; a declared range stays in
			// "declared" so callers cannot mistake "^1.9.4" for an installed version.
			summary.declared = node.declared ?? null;
			summary.node = { module: node.module, installed: node.installed === true, version: installedNodeVersion, declared: node.declared ?? null };
		}
		out[library] = summary;
	}
	return out;
}

/**
 * Reduce the runtime records of a discovery snapshot to compact evidence.
 *
 * @param snapshot - discoverTools() result.
 * @returns { <runtime>: { found, source, kind, label, path, executable, root, prefix, version, workdir, libraries, pythons, checked, error } }.
 */
export function summarizeRuntimes(snapshot) {
	const out = {};
	for (const [runtime, record] of Object.entries(snapshot?.runtimes ?? {})) {
		out[runtime] = {
			found: record.found === true,
			source: record.source,
			kind: record.kind ?? RUNTIME_KINDS[runtime] ?? "standalone",
			label: record.label ?? RUNTIME_LABELS[runtime] ?? runtime,
			path: record.path ?? null,
			executable: record.executable ?? null,
			root: record.root ?? null,
			prefix: record.prefix ?? null,
			version: record.version ?? null,
			workdir: record.workdir ?? null,
			libraries: [...(record.libraries ?? [])],
			pythons: [...(record.pythons ?? [])],
			checked: [...(record.checked ?? [])],
			error: record.error ?? null
		};
	}
	return out;
}

/** Describe one failure in a short stable form. */
function describe(cause) {
	if (cause !== null && typeof cause === "object") {
		const code = cause.code;
		if (typeof code === "string" && code.length > 0) return code;
		const message = cause.message;
		if (typeof message === "string" && message.length > 0) return message;
	}
	return String(cause);
}

/**
 * Report whether a path looks absolute on POSIX or Windows.
 *
 * @param value - candidate path.
 * @returns whether the path is absolute.
 */
function isAbsolutePath(value) {
	return typeof value === "string" && (/^[A-Za-z]:[\\/]/u.test(value) || value.startsWith("\\\\") || value.startsWith("/"));
}

/**
 * Find configured binaries for a library: explicit binary paths first, then
 * the root-derived directories.
 *
 * @param entry - normalized { root?, binaries?, env? } config or preference entry.
 * @param wanted - executable base names of the library.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns { binary, path } matches.
 */
export function scanConfiguredEntry(entry, wanted, platform, io) {
	const matches = [];
	try {
		if (entry === null || typeof entry !== "object") return matches;
		// Only executables the library actually wants may match: config.js rejects
		// unknown binaries keys, and a stale/foreign key must never impersonate a
		// GIS tool.
		const wantedList = (Array.isArray(wanted) ? wanted : []).filter((binary) => typeof binary === "string" && binary.length > 0);
		const wantedSet = new Set(wantedList);
		for (const [binary, path] of Object.entries(entry.binaries ?? {})) {
			if (!wantedSet.has(binary)) continue;
			if (typeof path === "string" && isFile(path, io)) matches.push({ binary, path });
		}
		if (typeof entry.root === "string" && entry.root.length > 0) {
			const dirs = [join(entry.root, "bin"), entry.root, join(entry.root, "Library", "bin"), join(entry.root, "Scripts")];
			const matched = new Set(matches.map((match) => match.binary));
			for (const binary of wantedList) {
				if (matched.has(binary)) continue;
				const path = findBinaryInDirs(dirs, [binary], platform, io)?.path;
				if (path !== undefined) matches.push({ binary, path });
			}
		}
	} catch {
		// Malformed configured entries are reported as unmatched, never thrown.
	}
	return matches;
}

/**
 * Search a list of directories for the first wanted executable.
 *
 * @param directories - directories to search, or one directory string.
 * @param wanted - executable base names.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @returns { binary, path }, or undefined.
 */
function findBinaryInDirs(directories, wanted, platform, io) {
	const list = Array.isArray(directories) ? directories : [directories];
	for (const directory of list) {
		for (const binary of wanted) {
			const path = findInDirectory(directory, binary, platform, io);
			if (path !== null) return { binary, path };
		}
		if (wanted.includes("grass")) {
			const wrapper = findGrassWrapper(directory, io);
			if (wrapper !== null) return { binary: "grass", path: wrapper };
		}
	}
	return undefined;
}

/**
 * Infer an installation root from an executable located in a bin directory.
 *
 * @param executablePath - absolute executable path.
 * @param binary - executable base name.
 * @returns the install root, or null for a bare command name without a path.
 */
function inferRoot(executablePath, binary) {
	const raw = typeof executablePath === "string" ? executablePath : "";
	if (!/[\\/]/u.test(raw)) return null;
	const windowsStyle = /^[A-Za-z]:[\\/]/u.test(raw) || raw.startsWith("\\\\") || (raw.includes("\\") && !raw.includes("/"));
	const pathOps = windowsStyle ? win32 : posix;
	const directory = pathOps.dirname(raw);
	if (pathOps.basename(directory).toLowerCase() !== "bin") return directory;
	const parent = pathOps.dirname(directory);
	const parentBase = pathOps.basename(parent).toLowerCase();
	const grand = pathOps.dirname(parent);
	const grandBase = pathOps.basename(grand).toLowerCase();
	if (parentBase === "library") return grand; // OSGeo4W Library/bin
	if (parentBase === "macos" && grandBase === "contents") return parent; // Contents/MacOS/bin
	if (grandBase === "apps") return pathOps.dirname(grand); // <root>/apps/<line>/bin
	return parent;
}


export { WIN_EXTENSIONS, RUNTIME_KINDS, recipeBinaries, existsSync };
