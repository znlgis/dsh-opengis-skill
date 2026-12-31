/**
 * Read-only local discovery of GIS tools and runtimes.
 *
 * The discovery never installs anything, never touches the network and never
 * scans the whole disk. It probes, in the fixed priority order the upgrade
 * plan defines:
 *
 *   explicit plugin config > confirmed preference > PATH (and configured extra
 *   paths) > platform-specific known directories > Python imports > workspace
 *   Node dependencies > bundled skill ("skill", no local tool needed)
 *
 * Every probe carries the location it came from ("source") and the list of
 * places that were checked, so "not found in this probe" is reported together
 * with where we looked instead of pretending the tool does not exist.
 *
 * Subprocess probes use fixed arguments ("--version"), a timeout (default 3s)
 * and windowsHide, never a shell and never user-supplied text. Results are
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
 * List the platform-specific known directories worth checking.
 *
 * Only fixed candidates are checked; one level of wildcard expansion is used
 * for versioned installation folders (QGIS, GRASS, Python) via directory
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
	const join = platform === "win32" ? win32.join : posix.join;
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
		for (const env of ["ProgramFiles", "ProgramFiles(x86)"]) {
			const base = environment?.[env];
			if (typeof base !== "string") continue;
			for (const name of list(base)) {
				if (/^QGIS/iu.test(name)) push(join(base, name, "bin"));
				else if (/^GRASS/iu.test(name)) push(join(base, name, "bin"));
			}
			push(join(base, "WhiteboxTools"));
		}
		push("C:\\Program Files\\Docker\\Docker\\resources\\bin");
		push("C:\\ProgramData\\miniconda3\\Library\\bin");
		push("C:\\ProgramData\\miniconda3\\Scripts");
		push(join(home, "miniconda3", "Library", "bin"));
		push(join(home, "miniconda3", "Scripts"));
	} else if (platform === "darwin") {
		for (const name of list("/Applications")) {
			if (/^QGIS/iu.test(name)) push(join("/Applications", name, "Contents", "MacOS", "bin"));
			else if (/^GRASS/iu.test(name)) push(join("/Applications", name, "Contents", "MacOS"));
		}
		push("/opt/homebrew/bin");
		push("/usr/local/bin");
		push("/usr/bin");
		push(join(home, "miniconda3", "bin"));
	} else {
		for (const name of list("/opt")) {
			if (/^(qgis|grass)/iu.test(name)) push(join("/opt", name, "bin"));
		}
		push("/usr/local/bin");
		push("/usr/bin");
		push(join(home, "miniconda3", "bin"));
		push(join(home, ".local", "bin"));
	}
	return directories;
}

/**
 * List the Python interpreters worth a short import probe.
 *
 * @param options - environment, platform, root, home overrides.
 * @returns the interpreter commands (paths or bare names).
 */
export function pythonInterpreters(options = {}) {
	const platform = options.platform ?? process.platform;
	const environment = options.environment ?? process.env;
	const root = options.root;
	const join = platform === "win32" ? win32.join : posix.join;
	const candidates = [];
	const push = (value) => {
		if (typeof value === "string" && value.length > 0 && !candidates.includes(value)) candidates.push(value);
	};
	if (typeof root === "string" && root.length > 0) {
		if (platform === "win32") {
			push(join(root, "bin", "python.exe"));
			push(join(root, "apps", "Python312", "python.exe"));
			push(join(root, "apps", "Python311", "python.exe"));
			push(join(root, "apps", "Python310", "python.exe"));
		} else {
			push(join(root, "bin", "python3"));
			push(join(root, "bin", "python"));
		}
	}
	const envPython = environment?.OPENGIS_PYTHON;
	if (typeof envPython === "string") push(envPython);
	push(platform === "win32" ? "python.exe" : "python3");
	push("python");
	return candidates;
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
	if (result === null || typeof result !== "object") return { version: null, output: "", error: "probe returned no result" };
	const output = String(result.stdout ?? "") + "\n" + String(result.stderr ?? "");
	const version = parseVersion(output);
	if (result.error !== undefined && result.error !== null) {
		return { version, output, error: describe(result.error) };
	}
	if (version === null && result.status !== 0) return { version: null, output, error: "exit code " + String(result.status) };
	return { version, output, error: null };
}

/**
 * Default subprocess runner: spawnSync with fixed arguments, no shell.
 *
 * @param executable - executable path.
 * @param args - fixed argument list.
 * @param options - timeout, platform, env.
 * @returns spawnSync result shaped object.
 */
function defaultRun(executable, args, options) {
	return spawnSync(executable, args, {
		timeout: options.timeout,
		encoding: "utf8",
		windowsHide: true,
		shell: false,
		env: options.env
	});
}

/**
 * Run one short Python import probe.
 *
 * @param interpreter - interpreter command.
 * @param module - module name to import.
 * @param options - timeoutMs, env, injectable "run".
 * @returns { ok, version, output, error }.
 */
export function probePythonModule(interpreter, module, options = {}) {
	const timeout = options.timeoutMs ?? DEFAULT_DISCOVERY.probeTimeoutMs;
	const runner = options.run ?? defaultRun;
	const code = "import importlib, sys; m = importlib.import_module(" + JSON.stringify(module) + "); print(getattr(m, '__version__', getattr(m, 'version', 'unknown')))";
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
 * Probe one library and build its discovery record.
 *
 * @param library - canonical library id.
 * @param options - discovery options: normalized "config", "prefs" store,
 *   "environment", "platform", "cwd", "home", "io", "run", "now",
 *   "timeoutMs".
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
	const record = {
		id: library,
		found: false,
		source: "missing",
		root: null,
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
	const env = probeEnv(environment, config, library);
	const runOptions = { timeoutMs, env, platform, run: options.run };

	// 1. Explicit config binaries and root.
	const configEntry = config?.tools?.[library];
	if (configEntry !== undefined) {
		checked.push("config");
		const matches = scanConfiguredEntry(configEntry, binariesWanted, platform, io);
		if (matches.length > 0) {
			record.source = "config";
			record.root = configEntry.root ?? null;
			record.binaries = Object.fromEntries(matches.map((match) => [match.binary, { path: match.path, version: probeVersion(match.path, runOptions).version }]));
			record.env = { ...(configEntry.env ?? {}) };
			record.found = true;
		}
	}

	// 2. Confirmed preference binaries and root.
	if (!record.found) {
		const prefEntry = options.prefs?.read?.()?.tools?.[library];
		if (prefEntry !== undefined) {
			checked.push("preference");
			const matches = scanConfiguredEntry(prefEntry, binariesWanted, platform, io);
			if (matches.length > 0) {
				record.source = "preference";
				record.root = prefEntry.root ?? null;
				record.binaries = Object.fromEntries(matches.map((match) => [match.binary, { path: match.path, version: probeVersion(match.path, runOptions).version }]));
				record.env = { ...(prefEntry.env ?? {}) };
				record.found = true;
			}
		}
	}

	const auto = options.auto !== false;

	// 3. Extra configured paths, then PATH.
	if (!record.found && auto) {
		const extraDirs = options.config?.discovery?.extraPaths ?? [];
		const pathDirs = splitPath(environment?.PATH, platform);
		for (const directory of [...extraDirs, ...pathDirs]) {
			if (!checked.includes(directory)) checked.push(directory);
			const match = findBinaryInDirs(directory, binariesWanted, platform, io);
			if (match !== undefined) {
				record.source = extraDirs.includes(directory) ? "config" : "path";
				record.binaries = { [match.binary]: { path: match.path, version: probeVersion(match.path, runOptions).version } };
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
				record.binaries = { [match.binary]: { path: match.path, version: probeVersion(match.path, runOptions).version } };
				record.root = inferRoot(match.path, match.binary);
				record.found = true;
				break;
			}
		}
	}

	// 5. Python bindings.
	if (!record.found && auto && pythonModules.length > 0) {
		checked.push("python-import");
		const root = configEntry?.root ?? options.prefs?.read?.().tools?.[library]?.root;
		const interpreters = pythonInterpreters({ environment, platform, root });
		for (const interpreter of interpreters) {
			for (const module of pythonModules) {
				const result = probePythonModule(interpreter, module, runOptions);
				if (result.ok) {
					record.source = "python-import";
					record.python = { interpreter, module, version: result.version };
					record.found = true;
					break;
				}
			}
			if (record.found) break;
		}
	}

	// 6. Workspace Node dependencies (declared or installed).
	if (!record.found && auto && nodeModules.length > 0) {
		checked.push("node-dep");
		const deps = workspaceDependencies(options.cwd, io);
		for (const module of nodeModules) {
			const declared = deps[module];
			const installed = readInstalledVersion(options.cwd, module, io);
			if (declared !== undefined || installed !== null) {
				record.source = "node-dep";
				record.node = { module, version: installed ?? declared };
				record.found = true;
				break;
			}
		}
	}

	// 7. Docker images, only when a docker CLI is actually resolvable.
	if (!record.found && auto && imagesWanted.length > 0) {
		const docker = findDocker(options, environment, platform, io, checked);
		if (docker !== null) {
			const dockerVersion = probeVersion(docker, runOptions).version;
			for (const image of imagesWanted) {
				const inspected = probeDockerImage(docker, image, runOptions);
				record.images[image] = { present: inspected.present, id: inspected.id };
				if (inspected.present && !record.found) {
					record.source = "path";
					record.binaries = { docker: { path: docker, version: dockerVersion } };
					record.found = true;
				}
			}
			if (!record.found) {
				record.error = "docker 可用，但本地未找到镜像 " + imagesWanted.join(", ") + "（拉取镜像需要你授权）";
			}
		}
	}

	if (!record.found) record.source = "missing";
	// Derive GDAL_DATA / PROJ_LIB from a configured root only when the dirs exist.
	if (record.found && record.root !== null && (library === "gdal" || library === "proj")) {
		record.env = { ...deriveRootEnv(record.root, library, io), ...record.env };
	}
	return record;
}

/**
 * Locate the docker CLI through config, preference, PATH or known directories.
 *
 * @param options - discovery options.
 * @param environment - environment map.
 * @param platform - platform id.
 * @param io - injectable fs operations.
 * @param checked - the checked-locations list to append to.
 * @returns the docker executable path, or null.
 */
function findDocker(options, environment, platform, io, checked) {
	const configured = scanConfiguredEntry(options.config?.tools?.["docker"] ?? {}, ["docker"], platform, io);
	if (configured.length > 0) return configured[0].path;
	const preferred = options.prefs?.read?.()?.tools?.["docker"];
	if (preferred !== undefined) {
		const remembered = scanConfiguredEntry(preferred, ["docker"], platform, io);
		if (remembered.length > 0) return remembered[0].path;
	}
	const known = options.knownDirs ?? knownDirectories({ environment, platform, home: options.home, io });
	for (const directory of [...splitPath(environment?.PATH, platform), ...known]) {
		if (!checked.includes(directory)) checked.push(directory);
		const found = findInDirectory(directory, "docker", platform, io);
		if (found !== null) return found;
	}
	return null;
}

/**
 * Build the subprocess environment from the host environment plus only the
 * non-sensitive configured env overrides for one library. Nothing is written
 * back to process.env: the map is handed to the probe subprocess only.
 *
 * @param environment - host environment.
 * @param config - normalized config.
 * @param library - canonical library id.
 * @returns the environment map for probe subprocesses.
 */
function probeEnv(environment, config, library) {
	const out = { ...(environment ?? {}) };
	const entry = config?.tools?.[library];
	for (const [name, value] of Object.entries(entry?.env ?? {})) {
		if (!isSensitiveEnv(name, value)) out[name] = value;
	}
	return out;
}

/**
 * Derive well-known data environment variables from a configured root.
 *
 * @param root - installation root.
 * @param library - "gdal" or "proj".
 * @param io - injectable fs operations.
 * @returns derived env map, empty when the directories do not exist.
 */
function deriveRootEnv(root, library, io) {
	const out = {};
	if (library === "gdal") {
		const data = join(root, "share", "gdal");
		if (isDirectory(data, io)) out.GDAL_DATA = data;
		const proj = join(root, "share", "proj");
		if (isDirectory(proj, io)) out.PROJ_LIB = proj;
	}
	if (library === "proj") {
		const proj = join(root, "share", "proj");
		if (isDirectory(proj, io)) out.PROJ_LIB = proj;
	}
	return out;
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

/**
 * Build the complete discovery snapshot over every library.
 *
 * @param options - discovery options (config, prefs, environment, platform, cwd, home, io, run, now, timeoutMs).
 * @returns { checkedAt, tools: { <library>: record } }.
 */
export function discoverTools(options = {}) {
	const checkedAt = new Date((options.now ?? Date.now)()).toISOString();
	const tools = {};
	for (const library of Object.keys(LIBRARIES)) {
		tools[library] = probeLibrary(library, { ...options, now: () => Date.parse(checkedAt) });
	}
	return { checkedAt, tools };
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
 * @returns { <library>: { found, source, version, path, root, checked } }.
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
			checked: [...(record.checked ?? [])]
		};
	}
	return out;
}

/** Describe one failure in a short stable form. */
function describe(cause) {
	return cause.code ?? cause.message;
}

export { WIN_EXTENSIONS, recipeBinaries };