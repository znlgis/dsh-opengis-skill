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
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { DEFAULT_DISCOVERY } from "./config.js";
import { isSensitiveEnv } from "./prefs.js";
import { LIBRARIES, recipeBinaries, recipesOfLibrary } from "./recipes.js";
import { RUNTIME_DEFS, RUNTIME_IDS, RUNTIME_KINDS, RUNTIME_LABELS, librariesOfRuntime, runtimeIds, runtimeOfLibrary, runtimesOfLibrary } from "./runtimes.js";

/** Executable extensions searched on Windows. */
const WIN_EXTENSIONS = [".exe", ".cmd", ".bat", ".com"];

/** Regular expression for the first dotted version in a tool banner. */
const VERSION = /(\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?)/u;

/**
 * Parse the first version-looking token of a tool banner.
 *
 * @param text - combined stdout/stderr of a version probe.
 * @returns the version string, or null.
 */
export function parseVersion(text) {
	const match = VERSION.exec(String(text));
	return match === null ? null : match[1];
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
	if (runtime === "qgis-ltr") {
		if (base === "qgis") return true;
		const hasRelease = isDirectory(join(root, "apps", "qgis"), io) || findInDirectory(join(root, "bin"), "qgis_process-qgis", platform, io) !== null;
		const hasLtr = isDirectory(join(root, "apps", "qgis-ltr"), io) || findInDirectory(join(root, "bin"), "qgis_process-qgis-ltr", platform, io) !== null;
		return hasRelease && !hasLtr;
	}
	return false;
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
					processSpecific = true;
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
	const platform = options.platform ?? process.platform;
	const base = { timeout: options.timeout, encoding: "utf8", windowsHide: true, shell: false, env: options.env };
	if (platform === "win32" && /\.(?:bat|cmd)$/iu.test(executable)) {
		const quoted = args.map((arg) => '"' + String(arg).replaceAll('"', '\\"') + '"').join(" ");
		const line = '""' + executable + '" ' + quoted + '"';
		return spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", line], { ...base, windowsVerbatimArguments: true });
	}
	return spawnSync(executable, args, base);
}

/**
 * Run one fixed version probe and parse the banner.
 *
 * @param executable - absolute executable path or command name.
 * @param options - timeoutMs, env, platform, and injectable "run".
 * @returns { version, output, error }.
 */
export function probeVersion(executable, options = {}) {
	const timeout = options.timeoutMs ?? DEFAULT_DISCOVERY.probeTimeoutMs;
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
	const timeout = options.timeoutMs ?? DEFAULT_DISCOVERY.probeTimeoutMs;
	const runner = options.run ?? defaultRun;
	const code =
		module === "qgis"
			? "from qgis.core import Qgis; print(Qgis.QGIS_VERSION)"
			: "import importlib, sys; m = importlib.import_module(" + JSON.stringify(module) + "); print(getattr(m, '__version__', getattr(m, 'version', 'unknown')))";
	try {
		const result = runner(interpreter, ["-c", code], { timeout, platform: options.platform, env: options.env });
		if (result === null || typeof result !== "object") return { ok: false, version: null, output: "", error: "probe returned no result" };
		const output = String(result.stdout ?? "") + "\n" + String(result.stderr ?? "");
		if (result.error !== undefined && result.error !== null) return { ok: false, version: null, output, error: describe(result.error) };
		if (result.status !== 0) return { ok: false, version: null, output, error: "exit code " + String(result.status) };
		const lines = String(result.stdout ?? "").trim().split(/\r?\n/u);
		const last = lines[lines.length - 1] ?? "";
		const match = VERSION.exec(last);
		return { ok: true, version: match === null ? (last.trim().length > 0 ? last.trim() : null) : match[1], output, error: null };
	} catch (cause) {
		return { ok: false, version: null, output: "", error: describe(cause) };
	}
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
	const timeout = options.timeoutMs ?? DEFAULT_DISCOVERY.probeTimeoutMs;
	const runner = options.run ?? defaultRun;
	try {
		const result = runner(dockerPath, ["image", "inspect", image, "--format", "{{.Id}}"], { timeout, platform: options.platform, env: options.env });
		if (result === null || typeof result !== "object") return { present: false, id: null, error: "probe returned no result" };
		if (result.error !== undefined && result.error !== null) return { present: false, id: null, error: describe(result.error) };
		if (result.status !== 0) return { present: false, id: null, error: "image-missing" };
		const id = String(result.stdout ?? "").trim();
		return { present: id.length > 0, id, error: null };
	} catch (cause) {
		return { present: false, id: null, error: describe(cause) };
	}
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
				if (base === (binary + extension).toLowerCase()) return { path: configuredPath, root: dirname(configuredPath) };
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
 * @param environment - host environment.
 * @param envMaps - candidate env maps (already validated).
 * @returns the merged environment.
 */
function mergeProbeEnv(environment, ...envMaps) {
	const out = { ...(environment ?? {}) };
	for (const env of envMaps) {
		for (const [name, value] of Object.entries(env ?? {})) {
			if (isSensitiveEnv(name, value)) continue;
			// Environment variable names are case-insensitive on Windows and
			// macOS: drop any differently-cased duplicate (Path vs PATH) first.
			const lower = name.toLowerCase();
			for (const existing of Object.keys(out)) {
				if (existing !== name && existing.toLowerCase() === lower) delete out[existing];
			}
			out[name] = value;
		}
	}
	return out;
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
	if (typeof prefix === "string") pathDirs.push(join(prefix, "bin"));
	pathDirs.push(join(installRoot, "apps", "qt5", "bin"), join(installRoot, "bin"));
	// Keep the derived PATH self-contained (only the installation's own bin
	// directories) so the plan's env stays short and independent of the caller.
	out.PATH = pathDirs.filter((directory) => isDirectory(directory, io)).join(platform === "win32" ? ";" : ":");
	return out;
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
		if (binaries.grass === undefined) {
			if (library === "grass") {
				const binDir = join(root, "bin");
				let names = [];
				try {
					names = (io.readdirSync ?? readdirSync)(binDir).map((entry) => (typeof entry === "string" ? entry : entry.name));
				} catch {
					names = [];
				}
				const wrapper = names
					.filter((name) => typeof name === "string" && /^grass(?:\d+|x)?\.(?:bat|cmd|exe)$/iu.test(name))
					.sort((left, right) => left.length - right.length || left.localeCompare(right))[0];
				if (wrapper !== undefined) binaries.grass = join(binDir, wrapper);
			}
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
	const major = Number.parseInt(version.split(".")[0] ?? "", 10);
	if (!Number.isFinite(major)) return false;
	return runtime === "qgis-ltr" ? major < 4 : major >= 4;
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
export function probeRuntime(runtime, options = {}) {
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
		const preferred = options.prefs?.read?.()?.runtimes?.node?.path;
		const workdir = configured ?? preferred ?? (typeof options.cwd === "string" && options.cwd.length > 0 ? options.cwd : process.cwd());
		record.workdir = workdir;
		record.path = workdir;
		record.root = workdir;
		record.source = configured !== undefined ? "config" : preferred !== undefined ? "preference" : "workspace";
		checked.push(configured ?? preferred ?? "cwd");
		record.found = isDirectory(workdir, io) || (io.statSync === undefined && io.readdirSync === undefined);
		if (record.found) record.libraries = [...record.covers];
		return record;
	}
	const timeoutMs = options.timeoutMs ?? config?.discovery?.probeTimeoutMs ?? DEFAULT_DISCOVERY.probeTimeoutMs;
	const configEnv = { ...(config?.runtimes?.[runtime]?.env ?? {}) };
	const env = mergeProbeEnv(environment, configEnv);
	const runOptions = { timeoutMs, env, platform, run: options.run };
	const runtimeConfig = config?.runtimes?.[runtime];
	const runtimePref = options.prefs?.read?.()?.runtimes?.[runtime];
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
				const envForProbe = mergeProbeEnv(environment, { ...bundleEnv, PATH: prependPath(environment, splitPath(bundleEnv.PATH, platform), platform, io) }, configEnv);
				const rawVersion = located.process !== null ? cachedVersion(located.process, { ...runOptions, env: envForProbe }, versionCache) : null;
				if (auto && !located.specific && located.process !== null && rawVersion !== null && !matchesQgisLine(runtime, rawVersion)) continue;
				let pyqgis = null;
				if (located.pythons.length > 0) {
					const probe = probePythonModule(located.pythons[0], "qgis", { ...runOptions, env: envForProbe });
					if (probe.ok) pyqgis = { interpreter: located.pythons[0], module: "qgis", version: probe.version };
				}
				if (auto && !located.specific && located.process === null) {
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
				record.env = { ...mergeProbeEnv({}, bundleEnv, configEnv) };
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
			record.env = { ...mergeProbeEnv({}, bundleEnv, configEnv) };
			if (record.pythons.length > 0) {
				const probe = probePythonModule(record.pythons[0], "osgeo", { ...runOptions, env: mergeProbeEnv(environment, { ...record.env, PATH: prependPath(environment, splitPath(record.env.PATH, platform), platform, io) }) });
				if (probe.ok) record.python = { interpreter: record.pythons[0], module: "osgeo", version: probe.version };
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
			const preferred = options.prefs?.read?.()?.tools?.docker;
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
		if (runtime === "java") record.env = { ...mergeProbeEnv({}, record.root !== null ? { JAVA_HOME: record.root } : undefined, configEnv) };
		if (runtime === "dotnet") record.env = { ...mergeProbeEnv({}, record.root !== null ? { DOTNET_ROOT: record.root } : undefined, configEnv) };
		if (runtime === "python") {
			record.env = { ...mergeProbeEnv({}, configEnv) };
			record.python = { interpreter: located.path, version: record.version };
		}
		if (runtime === "docker") record.env = { ...mergeProbeEnv({}, configEnv) };
	}
	return record;
}

/**
 * Probe every runtime/bundle in panel order.
 *
 * @param options - discovery options.
 * @returns { <runtime>: record }.
 */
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
 * Probe one library and build its discovery record.
 *
 * @param library - canonical library id.
 * @param options - discovery options: normalized "config", "prefs" store,
 *   "environment", "platform", "cwd", "home", "io", "run", "now",
 *   "timeoutMs", plus precomputed "runtimeRecords" and "versionCache" when
 *   called from discoverTools().
 * @returns the discovery record for that library.
 */
export function probeLibrary(library, options = {}) {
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
	const timeoutMs = options.timeoutMs ?? config?.discovery?.probeTimeoutMs ?? DEFAULT_DISCOVERY.probeTimeoutMs;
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
	const env = mergeProbeEnv(environment, config?.runtimes?.[runtimeRecord?.id ?? chosenLine ?? ""]?.env, toolConfig?.env);
	const runOptions = { timeoutMs, env, platform, run: options.run };
	const versionOf = (path) => cachedVersion(path, runOptions, versionCache);

	// 1. Explicit per-library override (advanced).
	if (toolConfig !== undefined) {
		checked.push("config");
		const matches = scanConfiguredEntry(toolConfig, binariesWanted, platform, io);
		if (matches.length > 0) {
			record.source = "config";
			record.root = toolConfig.root ?? null;
			record.executable = matches[0].path;
			record.binaries = Object.fromEntries(matches.map((match) => [match.binary, { path: match.path, version: versionOf(match.path) }]));
		record.env = { ...mergeProbeEnv({}, toolConfig.env) };
		record.found = true;
		const derived = typeof record.root === "string" ? deriveRootEnv(record.root, library, io) : {};
		if (Object.keys(derived).length > 0) record.env = { ...derived, ...record.env };
	} else if ((primaryRuntime === "qgis" || primaryRuntime === "qgis-ltr") && typeof toolConfig.root === "string") {
			for (const line of runtimeLines) {
				const located = locateQgis(line, toolConfig.root, platform, io);
				if (located === undefined || (located.process === null && located.mapserv === null)) continue;
				const bundleEnv = qgisEnv(line, located.installRoot, located.prefix, platform, io, environment);
				const bundleBinaries = {};
				if (located.process !== null) bundleBinaries.qgis_process = located.process;
				if (located.mapserv !== null) bundleBinaries["qgis_mapserv.fcgi"] = located.mapserv;
				record.source = "config";
				record.root = toolConfig.root;
				record.executable = located.process ?? located.mapserv;
				record.binaries = Object.fromEntries(Object.entries(bundleBinaries).map(([binary, path]) => [binary, { path, version: versionOf(path) }]));
				record.env = { ...mergeProbeEnv({}, bundleEnv, toolConfig.env) };
				record.found = true;
				break;
			}
		}
	}

	// 1b. Runtime/bundle coverage: one configuration covers every skill in it.
	if (!record.found && runtimeRecord !== undefined && runtimeRecord.found === true && record.runtime !== "docker") {
		const viaRuntime = runtimeRecord.source;
		if (runtimeRecord.kind === "bundle") {
			const bundle = runtimeRecord.binaries?.[library];
			if (bundle !== undefined && Object.keys(bundle).length > 0) {
				checked.push("runtime:" + record.runtime);
				record.source = viaRuntime;
				record.root = runtimeRecord.root;
				record.executable = Object.values(bundle)[0] ?? null;
				const bundleVersion = runtimeRecord.version ?? null;
				record.binaries = Object.fromEntries(Object.entries(bundle).map(([binary, path]) => [binary, { path, version: binary === "qgis_process" && bundleVersion !== null ? bundleVersion : versionOf(path) }]));
				record.env = { ...mergeProbeEnv({}, runtimeRecord.env) };
				if (library === "qgis") {
					record.python = runtimeRecord.pyqgis ?? null;
				}
				if (library === "gdal" && runtimeRecord.python !== undefined && runtimeRecord.python !== null) record.python = runtimeRecord.python;
				record.found = true;
			}
		} else if (runtimeRecord.kind === "standalone") {
			if (runtimeRecord.executable !== null) {
				checked.push("runtime:" + record.runtime);
				record.source = viaRuntime;
				record.root = runtimeRecord.root;
				record.executable = runtimeRecord.executable;
				record.binaries = Object.fromEntries(binariesWanted.map((binary) => [binary, { path: runtimeRecord.executable, version: runtimeRecord.version }]));
				record.env = { ...mergeProbeEnv({}, runtimeRecord.env) };
				record.found = true;
			}
		} else if (runtimeRecord.kind === "language") {
			// Library recipes backed by the language executable itself (Java/.NET libs).
			if (runtimeRecord.id === "java" || runtimeRecord.id === "dotnet") {
				checked.push("runtime:" + record.runtime);
				record.source = viaRuntime;
				record.root = runtimeRecord.root;
				record.executable = runtimeRecord.executable;
				record.binaries = Object.fromEntries(binariesWanted.map((binary) => [binary, { path: runtimeRecord.executable, version: runtimeRecord.version }]));
				record.env = { ...mergeProbeEnv({}, runtimeRecord.env) };
				record.found = true;
			}
		}
	}

	// 2. Per-library remembered preference (advanced override).
	if (!record.found) {
		const prefEntry = options.prefs?.read?.()?.tools?.[library];
		if (prefEntry !== undefined) {
			checked.push("preference");
			const matches = scanConfiguredEntry(prefEntry, binariesWanted, platform, io);
			if (matches.length > 0) {
				record.source = "preference";
				record.root = prefEntry.root ?? null;
				record.executable = matches[0].path;
				record.binaries = Object.fromEntries(matches.map((match) => [match.binary, { path: match.path, version: versionOf(match.path) }]));
				record.env = { ...mergeProbeEnv({}, prefEntry.env) };
				record.found = true;
			}
		}
	}

	const auto = options.auto !== false;

	// 3. Extra configured paths, then PATH.
	if (!record.found && auto) {
		const extraDirs = options.config?.discovery?.extraPaths ?? [];
		const pathDirs = splitPath(environment?.[envKeyOf(environment, "PATH") ?? "PATH"], platform);
		for (const directory of [...extraDirs, ...pathDirs]) {
			if (!checked.includes(directory)) checked.push(directory);
			const match = findBinaryInDirs(directory, binariesWanted, platform, io);
			if (match !== undefined) {
				record.source = extraDirs.includes(directory) ? "config" : "path";
				record.executable = match.path;
				record.binaries = { [match.binary]: { path: match.path, version: versionOf(match.path) } };
				record.root = inferRoot(match.path, match.binary);
				record.found = true;
				break;
			}
		}
	}

	// 4. Known installation directories.
	if (!record.found && auto) {
		const known = options.knownDirs ?? knownDirectories({ environment, platform, home: options.home, io });
		for (const directory of known) {
			if (!checked.includes(directory)) checked.push(directory);
			const match = findBinaryInDirs(directory, binariesWanted, platform, io);
			if (match !== undefined) {
				record.source = "known-dir";
				record.executable = match.path;
				record.binaries = { [match.binary]: { path: match.path, version: versionOf(match.path) } };
				record.root = inferRoot(match.path, match.binary);
				record.found = true;
				break;
			}
		}
	}

	// 5. Python bindings: use the resolved Python runtime (or bundle interpreters)
	// before falling back to a PATH python.
	if (!record.found && auto && pythonModules.length > 0) {
		checked.push("python-import");
		const roots = [];
		if (runtimeRecord?.kind === "bundle" && runtimeRecord.found === true && typeof runtimeRecord.root === "string") roots.push(runtimeRecord.root);
		const interpreters = libraryPythonInterpreters({ runtimeLines, runtimeRecord, chosenLine, runtimeRecords, toolConfig, config, environment, platform, io, roots });
		const pythonRecord = runtimeRecords.python;
		const importEnv = mergeProbeEnv(
			environment,
			runtimeRecord?.kind === "language" ? runtimeRecord.env : undefined,
			pythonRecord !== undefined && pythonRecord.kind === "language" ? pythonRecord.env : undefined,
			config?.runtimes?.[chosenLine ?? ""]?.env,
			toolConfig?.env
		);
		const importOptions = { ...runOptions, env: importEnv };
		for (const interpreter of interpreters) {
			for (const module of pythonModules) {
				const result = probePythonModule(interpreter, module, importOptions);
				if (result.ok) {
					record.source = "python-import";
					record.python = { interpreter, module, version: result.version };
					record.root = roots[0] ?? (runtimeRecord?.kind === "language" ? runtimeRecord.root ?? null : null);
					record.found = true;
					break;
				}
			}
			if (record.found) break;
		}
	}

	// 6. Workspace Node dependencies (declared or installed), using the Node
	// runtime workdir (configured, remembered, or the process working directory).
	if (!record.found && auto && nodeModules.length > 0) {
		checked.push("node-dep");
		const workdir = runtimeRecord?.kind === "node" && runtimeRecord.found === true && typeof runtimeRecord.workdir === "string" ? runtimeRecord.workdir : (options.cwd ?? process.cwd());
		const deps = workspaceDependencies(workdir, io);
		for (const module of nodeModules) {
			const declared = deps[module];
			const installed = readInstalledVersion(workdir, module, io);
			if (declared !== undefined || installed !== null) {
				record.source = "node-dep";
				record.node = { module, version: installed ?? declared, workdir };
				record.root = workdir;
				record.found = true;
				break;
			}
		}
	}

	// 7. Docker images, only when the docker runtime (CLI) is resolvable.
	if (!record.found && auto && imagesWanted.length > 0 && primaryRuntime === "docker") {
		const dockerRecord = runtimeRecord ?? runtimeRecords.docker;
		if (dockerRecord !== undefined && dockerRecord.found === true && typeof dockerRecord.executable === "string") {
			checked.push("runtime:docker");
			const dockerPath = dockerRecord.executable;
			const dockerVersion = dockerRecord.version ?? versionOf(dockerPath);
			const dockerEnv = mergeProbeEnv(environment, dockerRecord.env);
			const dockerOptions = { ...runOptions, env: dockerEnv };
			for (const image of imagesWanted) {
				const inspected = probeDockerImage(dockerPath, image, dockerOptions);
				record.images[image] = { present: inspected.present, id: inspected.id };
				if (inspected.present && !record.found) {
					record.source = dockerRecord.source;
					record.executable = dockerPath;
					record.binaries = { docker: { path: dockerPath, version: dockerVersion } };
					record.root = dockerRecord.root ?? inferRoot(dockerPath);
					record.env = { ...mergeProbeEnv({}, dockerRecord.env) };
					record.found = true;
				}
			}
			if (!record.found) {
				record.error = "docker 可用，但本地未找到镜像 " + imagesWanted.join(", ") + "（拉取镜像需要你授权）";
			}
		}
	}

	if (!record.found) {
		record.source = "missing";
		if (runtimeRecord !== undefined) {
			for (const entry of runtimeRecord.checked ?? []) {
				if (!checked.includes(entry)) checked.push(entry);
			}
		}
		if (runtimeRecord?.error !== undefined && runtimeRecord.error !== null && record.error === null) record.error = runtimeRecord.error;
	}
	// Derive GDAL_DATA / PROJ_LIB from a root only when the dirs exist.
	if (record.found && record.root !== null && (library === "gdal" || library === "proj") && Object.keys(record.env).length === 0) {
		record.env = { ...deriveRootEnv(record.root, library, io) };
	}
	return record;
}

/**
 * Build the complete discovery snapshot over every library plus every runtime.
 *
 * @param options - discovery options (config, prefs, environment, platform, cwd, home, io, run, now, timeoutMs, bundleRoots, knownDirs).
 * @returns { checkedAt, runtimes: { <runtime>: record }, tools: { <library>: record } }.
 */
export function discoverTools(options = {}) {
	const checkedAt = new Date((options.now ?? Date.now)()).toISOString();
	const normalized = { ...options, now: () => Date.parse(checkedAt), versionCache: options.versionCache ?? new Map() };
	const runtimes = probeRuntimes(normalized);
	const tools = {};
	for (const library of Object.keys(LIBRARIES)) {
		tools[library] = probeLibrary(library, { ...normalized, runtimeRecords: runtimes });
	}
	return { checkedAt, runtimes, tools };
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
		const fresh = cached !== null && at - cachedAt < ttlMs && at >= cachedAt;
		if (request.refresh === true || !fresh) {
			cached = discoverTools({ ...options, auto: options.config?.discovery?.auto !== false, prefs: options.prefs ?? options.prefsStore, now });
			cachedAt = at;
		}
		return { snapshot: cached, cached: !(request.refresh === true || !fresh), cachedAt: new Date(cachedAt).toISOString(), ttlMs };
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
		out[library] = {
			found: record.found === true,
			source: record.source,
			version: firstBinary?.version ?? record.python?.version ?? record.node?.version ?? null,
			path: firstBinary?.path ?? record.python?.interpreter ?? null,
			root: record.root ?? null,
			checked: [...(record.checked ?? [])],
			runtime: record.runtime ?? null
		};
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
	return cause.code ?? cause.message;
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
	if (entry === null || typeof entry !== "object") return matches;
	for (const [binary, path] of Object.entries(entry.binaries ?? {})) {
		if (typeof path === "string" && isFile(path, io)) matches.push({ binary, path });
	}
	if (typeof entry.root === "string" && entry.root.length > 0) {
		const dirs = [join(entry.root, "bin"), entry.root, join(entry.root, "Library", "bin"), join(entry.root, "Scripts")];
		const matched = new Set(matches.map((match) => match.binary));
		for (const binary of wanted) {
			if (matched.has(binary)) continue;
			const path = findBinaryInDirs(dirs, [binary], platform, io)?.path;
			if (path !== undefined) matches.push({ binary, path });
		}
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
	}
	return undefined;
}

/**
 * Infer an installation root from an executable located in a bin directory.
 *
 * @param executablePath - absolute executable path.
 * @param binary - executable base name.
 * @returns the parent of "bin", or the executable directory.
 */
function inferRoot(executablePath, binary) {
	const directory = dirname(executablePath);
	const base = directory.replaceAll("\\", "/").split("/").pop();
	return base !== undefined && /^bin$/iu.test(base) ? dirname(directory) : directory;
}

/**
 * Read an installed Node module's version from node_modules, if present.
 *
 * @param cwd - workspace directory.
 * @param module - module name.
 * @param io - injectable fs operations.
 * @returns the version string, or null.
 */
function readInstalledVersion(cwd, module, io) {
	if (typeof cwd !== "string" || cwd.length === 0) return null;
	const readFile = io.readFileSync ?? readFileSync;
	try {
		const parsed = JSON.parse(readFile(join(cwd, "node_modules", ...module.split("/"), "package.json"), "utf8"));
		return typeof parsed?.version === "string" ? parsed.version : null;
	} catch {
		return null;
	}
}

export { WIN_EXTENSIONS, RUNTIME_KINDS, recipeBinaries, existsSync };
