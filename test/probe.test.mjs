import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import test from "node:test";
import { normalizeConfig } from "../lib/config.js";
import { createPrefsStore } from "../lib/prefs.js";
import {
	WIN_EXTENSIONS,
	createDiscovery,
	discoverTools,
	findInDirectory,
	knownBundleRoots,
	knownDirectories,
	parseVersion,
	probeDockerImage,
	probeLibrary,
	probePythonModule,
	probeRuntime,
	probeRuntimes,
	probeVersion,
	pythonInterpreters,
	scanConfiguredEntry,
	summarizeEnvironment,
	summarizeRuntimes,
	workspaceDependencies
} from "../lib/probe.js";
import { recipeBinaries } from "../lib/recipes.js";

/** Build a scratch tree with fake executables. */
function scratch(t) {
	const directory = mkdtempSync(join(tmpdir(), "opengis-probe-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

/** Write a zero-byte placeholder file. */
function touch(path) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, "");
	return path;
}

const WIN = "win32";
const runOk = (stdout) => () => ({ status: 0, stdout, stderr: "" });
const runFail = () => ({ status: 1, stdout: "", stderr: "boom" });
/** Shared io stubs: reused so uncalled closures do not multiply uncovered functions. */
const noReaddir = () => [];
const noStat = () => undefined;
const emptyDirs = { readdirSync: noReaddir };
const missingRun = () => ({ status: 1, stdout: "", stderr: "" });
const okRun = () => ({ status: 0, stdout: "3.13.4", stderr: "" });
const failingRun = () => ({ status: 1, stdout: "", stderr: "", error: new Error("probe failed") });
/** Python probe output carrying the expected marker line. */
const PY = "__OPENGIS_VERSION__=";
const pyOk = (value) => ({ status: 0, stdout: PY + value + "\n", stderr: "" });
/** Whether a runner invocation is the Python import probe. */
const isPyProbe = (args) => Array.isArray(args) && args.includes("-c");

test("parseVersion reads the first dotted version and tolerates garbage", () => {
	assert.equal(parseVersion("GDAL 3.13.4, released 2026/01/01"), "3.13.4");
	assert.equal(parseVersion("QGIS 3.44.15 'Solothurn'"), "3.44.15");
	assert.equal(parseVersion("pdal 2.10.0"), "2.10.0");
	assert.equal(parseVersion("no version here"), null);
	assert.equal(parseVersion(undefined), null);
	assert.equal(parseVersion(null), null);
	assert.equal(parseVersion(42), null);
	assert.equal(parseVersion(3.13), "3.13");
	assert.equal(parseVersion("3.13"), "3.13");
});

test("findInDirectory resolves executables with platform extensions", (t) => {
	const directory = scratch(t);
	touch(join(directory, "gdalinfo.exe"));
	touch(join(directory, "ogr2ogr"));
	assert.equal(findInDirectory(directory, "gdalinfo", WIN), join(directory, "gdalinfo.exe"));
	assert.equal(findInDirectory(directory, "gdalinfo", "linux"), null);
	assert.equal(findInDirectory(directory, "ogr2ogr", "linux"), join(directory, "ogr2ogr"));
	assert.equal(findInDirectory(directory, "missing", WIN), null);
	assert.equal(findInDirectory(directory, "missing", WIN), null);
	assert.equal(findInDirectory("", "gdalinfo", WIN), null);
	assert.equal(findInDirectory(undefined, "gdalinfo", WIN), null);
	assert.deepEqual([...WIN_EXTENSIONS], [".exe", ".cmd", ".bat", ".com"]);
});

test("knownDirectories lists platform candidates without scanning the disk", (t) => {
	const base = scratch(t);
	const programFiles = join(base, "Program Files");
	mkdirSync(join(programFiles, "QGIS 3.44.15"), { recursive: true });
	mkdirSync(join(programFiles, "GRASS 8.4"), { recursive: true });
	const win = knownDirectories({ platform: "win32", environment: { ProgramFiles: programFiles }, home: join(base, "home"), io: { readdirSync } });
	assert.ok(win.includes("C:\\OSGeo4W\\bin"));
	assert.ok(win.includes(win32.join(programFiles, "QGIS 3.44.15", "bin")), JSON.stringify(win));
	assert.ok(win.includes(win32.join(programFiles, "GRASS 8.4", "bin")));
	assert.ok(win.includes(win32.join(join(base, "home"), "miniconda3", "Scripts")));
	const mac = knownDirectories({ platform: "darwin", environment: {}, home: join(base, "home"), io: emptyDirs });
	assert.ok(mac.includes("/usr/bin"));
	assert.ok(mac.includes("/opt/homebrew/bin"));
	assert.ok(mac.includes("/usr/local/bin"));
	const linux = knownDirectories({ platform: "linux", environment: {}, home: join(base, "home"), io: emptyDirs });
	assert.ok(linux.includes("/usr/bin"));
	assert.ok(linux.some((dir) => dir.endsWith(".local/bin") || dir.endsWith(".local\\bin")), JSON.stringify(linux));
	// Unknown parents are simply skipped.
	assert.ok(knownDirectories({ platform: "linux", environment: {}, home: join(base, "h"), io: { readdirSync: () => { throw new Error("gone"); } } }).length > 0);
	assert.ok(knownDirectories({ platform: "win32", environment: { ProgramFiles: programFiles }, home: join(base, "h"), io: emptyDirs }).includes("C:\\OSGeo4W\\bin"));
});

test("pythonInterpreters prefers the configured root and falls back to bare names", () => {
	assert.deepEqual(pythonInterpreters({ platform: "win32", environment: {}, root: "C:/QGIS" }), ["C:/QGIS/bin/python.exe", "C:/QGIS/Scripts/python.exe", "C:/QGIS/apps/Python312/python.exe", "C:/QGIS/apps/Python311/python.exe", "C:/QGIS/apps/Python310/python.exe", "python.exe", "python"].map((p) => win32.join(...p.split("/"))));
	assert.deepEqual(pythonInterpreters({ platform: "linux", environment: { OPENGIS_PYTHON: "/opt/py" }, root: "/opt/qgis" }), ["/opt/qgis/bin/python3", "/opt/qgis/bin/python", "/opt/py", "python3", "python"]);
	assert.deepEqual(pythonInterpreters({ platform: "darwin", environment: {} }), ["python3", "python"]);
});

test("probeVersion and probePythonModule parse banners and failures", () => {
	const seen = [];
	const originalCwd = process.cwd();
	const callerCwd = mkdtempSync(join(tmpdir(), "opengis-probe-ws-"));
	try {
		writeFileSync(join(callerCwd, "shapely.py"), "raise RuntimeError('must not be imported')\n", "utf8");
		const captured = probePythonModule("python", "shapely", { cwd: callerCwd, run: (exe, args, opts) => { seen.push({ exe, args, opts }); return pyOk("2.2.0"); } });
		assert.equal(captured.ok, true);
		assert.equal(seen.length, 1);
		assert.equal(seen[0].args[0], "-B", "the Python probe must disable bytecode writes with -B");
		assert.deepEqual(seen[0].args.slice(1, 2), ["-c"]);
		assert.equal(typeof seen[0].opts.cwd, "string");
		assert.notEqual(seen[0].opts.cwd, callerCwd, "a neutral cwd is used instead of the workspace");
		assert.notEqual(seen[0].opts.cwd, originalCwd);
		assert.equal(existsSync(seen[0].opts.cwd), false, "the neutral cwd is removed after the probe");
		assert.equal(seen[0].opts.timeout, 10000, "Python probes get a cold-start friendly timeout");
	} finally {
		rmSync(callerCwd, { recursive: true, force: true });
	}
	assert.equal(probePythonModule("python", "shapely", { run: () => pyOk("2.2.0") }).version, "2.2.0");
	assert.equal(probeVersion("gdalinfo.exe", { run: runOk("GDAL 3.13.4"), platform: WIN }).version, "3.13.4");
	assert.equal(probeVersion("x", { run: () => ({ status: 1, stdout: "", stderr: "GDAL 3.9.0" }) }).version, "3.9.0");
	const failed = probeVersion("x", { run: () => ({ status: 1, stdout: "oops", stderr: "", error: new Error("boom") }) });
	assert.equal(failed.version, null);
	assert.equal(failed.error, "boom");
	assert.equal(probeVersion("x", { run: runFail }).error, "exit code 1");
	const threw = probeVersion("x", { run: () => { throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }); } });
	assert.equal(threw.error, "ETIMEDOUT");
	assert.equal(probeVersion("x", { run: () => null }).error, "probe returned no result");
	const nonzero = probeVersion("x", { run: () => ({ status: 2, stdout: "", stderr: "" }) });
	assert.equal(nonzero.error, "exit code 2");
	assert.equal(probePythonModule("python", "shapely", { run: () => pyOk("2.2.0") }).ok, true);
	assert.equal(probePythonModule("python", "shapely", { run: () => pyOk("2.2.0") }).version, "2.2.0");
	assert.equal(probePythonModule("python", "whitebox", { run: () => pyOk("unknown") }).version, "unknown");
	assert.equal(probePythonModule("python", "qgis", { run: () => pyOk("3.44.15") }).version, "3.44.15");
	assert.equal(probePythonModule("python", "x", { run: runFail }).ok, false);
	assert.equal(probePythonModule("python", "x", { run: () => ({ status: 1, stdout: "", stderr: "", error: new Error("spawn failed") }) }).error, "spawn failed");
	assert.equal(probePythonModule("python", "x", { run: () => null }).error, "probe returned no result");
	assert.equal(probePythonModule("python", "x", { run: () => { throw new Error("nope"); } }).ok, false);
	// Only the expected marker line is parsed: arbitrary stdout is never a version.
	const noise = probePythonModule("python", "x", { run: () => ({ status: 0, stdout: "noise\n2.2.0\nmore noise\n", stderr: "" }) });
	assert.equal(noise.ok, false);
	assert.match(noise.error, /missing version marker/u);
	const markerAtEnd = probePythonModule("python", "x", { run: () => ({ status: 0, stdout: "warning\n" + PY + "2.2.0\n", stderr: "" }) });
	assert.equal(markerAtEnd.ok, true);
	assert.equal(markerAtEnd.version, "2.2.0");
	const emptyMarker = probePythonModule("python", "x", { run: () => ({ status: 0, stdout: PY + "\n", stderr: "" }) });
	assert.equal(emptyMarker.ok, false);
	// A timeout never counts as found.
	const timedOut = probePythonModule("python", "x", { run: () => ({ status: null, stdout: "", stderr: "", error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) }) });
	assert.equal(timedOut.ok, false);
	assert.equal(timedOut.error, "ETIMEDOUT");
	const configuredTimeout = [];
	probePythonModule("python", "x", { timeoutMs: 500, run: (exe, args, opts) => { configuredTimeout.push(opts.timeout); return runFail(); } });
	assert.deepEqual(configuredTimeout, [500], "an explicit timeout overrides the Python default");
});

test("probeDockerImage distinguishes present, missing and failure", () => {
	const present = probeDockerImage("docker", "postgis/postgis", { run: runOk("sha256:abc\n") });
	assert.deepEqual(present, { present: true, id: "sha256:abc", error: null });
	assert.deepEqual(probeDockerImage("docker", "postgis/postgis", { run: () => ({ status: 1, stdout: "", stderr: "No such image" }) }), { present: false, id: null, error: "image-missing" });
	assert.deepEqual(probeDockerImage("docker", "x", { run: () => null }).present, false);
	assert.equal(probeDockerImage("docker", "x", { run: () => { throw new Error("no docker"); } }).error, "no docker");
	assert.equal(probeDockerImage("docker", "x", { run: runOk("") }).present, false);
});

test("workspaceDependencies merges dependency sections and tolerates missing files", (t) => {
	const directory = scratch(t);
	assert.deepEqual(workspaceDependencies(directory), {});
	assert.deepEqual(workspaceDependencies(""), {});
	writeFileSync(join(directory, "package.json"), JSON.stringify({ dependencies: { "maplibre-gl": "^6.17.0" }, devDependencies: { ol: "10.11.0" }, other: 1 }), "utf8");
	assert.deepEqual(workspaceDependencies(directory), { "maplibre-gl": "^6.17.0", ol: "10.11.0" });
	writeFileSync(join(directory, "package.json"), "[]", "utf8");
	assert.deepEqual(workspaceDependencies(directory), {});
	writeFileSync(join(directory, "package.json"), "{bad", "utf8");
	assert.deepEqual(workspaceDependencies(directory), {});
});

test("configured entries and roots are honoured before PATH, with source labels", (t) => {
	const base = scratch(t);
	const root = join(base, "OSGeo4W");
	const configuredInfo = touch(join(root, "bin", "gdalinfo.exe"));
	mkdirSync(join(root, "share", "gdal"), { recursive: true });
	mkdirSync(join(root, "share", "proj"), { recursive: true });
	const pathDir = join(base, "pathbin");
	touch(join(pathDir, "gdalwarp.exe"));
	const config = normalizeConfig({ tools: { gdal: { root, env: { GDAL_DATA: join(root, "share", "gdal") } } } });
	const pathDir2 = join(base, "pathbin2");
	touch(join(pathDir2, "pdal.exe"));
	const path2 = pathDir + ";" + pathDir2;
	const options = { config, environment: { PATH: path2 }, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: emptyDirs };
	const snapshot = discoverTools({ knownDirs: [], ...options });
	const gdal = snapshot.tools.gdal;
	assert.equal(gdal.found, true);
	assert.equal(gdal.source, "config");
	assert.equal(gdal.binaries.gdalinfo.path, configuredInfo);
	assert.equal(gdal.binaries.gdalinfo.version, "3.13.4");
	assert.equal(gdal.env.GDAL_DATA, join(root, "share", "gdal"));
	assert.ok(gdal.env.PROJ_LIB.endsWith("proj"));
	assert.ok(gdal.checked.includes("config"));
	// A different library still discovers through PATH.
	const pdalDir = join(pathDir2, "pdal.exe");
	const pdal = snapshot.tools.pdal;
	assert.equal(pdal.source, "path");
	assert.equal(pdal.binaries.pdal.path, pdalDir);
	// A configured path that does not exist falls through to PATH, keeping the report honest.
	const stale = discoverTools({ knownDirs: [], config: normalizeConfig({ tools: { pdal: { root: join(base, "missing-root") } } }), environment: { PATH: path2 }, platform: WIN, home: join(base, "home"), run: runOk("PDAL 2.10.0"), io: emptyDirs });
	assert.equal(stale.tools.pdal.source, "path");
	assert.ok(stale.tools.pdal.checked.includes("config"));
});

test("confirmed preferences outrank PATH and static config outranks preferences", (t) => {
	const base = scratch(t);
	const prefRoot = join(base, "PrefGDAL");
	const prefBin = touch(join(prefRoot, "bin", "gdalinfo.exe"));
	const pathDir = join(base, "pathbin");
	touch(join(pathDir, "gdalinfo.exe"));
	const prefs = createPrefsStore({ dataRoot: join(base, "dsh") });
	prefs.remember("gdal", { root: prefRoot });
	const environment = { PATH: pathDir };
	const withPrefs = discoverTools({ knownDirs: [],  config: normalizeConfig({}), prefs, environment, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.0"), io: emptyDirs });
	assert.equal(withPrefs.tools.gdal.source, "preference");
	assert.equal(withPrefs.tools.gdal.binaries.gdalinfo.path, prefBin);
	assert.ok(withPrefs.tools.gdal.checked.includes("preference"));
	const cfgBin = touch(join(base, "CfgGDAL", "bin", "gdalinfo.exe"));
	const withConfig = discoverTools({ knownDirs: [],  config: normalizeConfig({ tools: { gdal: { binaries: { gdalinfo: cfgBin } } } }), prefs, environment, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: emptyDirs });
	assert.equal(withConfig.tools.gdal.source, "config");
	assert.equal(withConfig.tools.gdal.binaries.gdalinfo.path, cfgBin);
	// Without config or preference the PATH copy wins.
	const bare = discoverTools({ knownDirs: [],  config: normalizeConfig({}), environment, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: emptyDirs });
	assert.equal(bare.tools.gdal.source, "path");
	assert.equal(bare.tools.gdal.binaries.gdalinfo.path, join(pathDir, "gdalinfo.exe"));
});

test("extraPaths count as config-sourced discovery", (t) => {
	const base = scratch(t);
	const extra = join(base, "extra");
	touch(join(extra, "gdalinfo.exe"));
	const snapshot = discoverTools({ knownDirs: [],  config: normalizeConfig({ discovery: { extraPaths: [extra] } }), environment: { PATH: "" }, platform: WIN, home: join(base, "home"), run: runOk("GDAL 3.13.4"), io: emptyDirs });
	assert.equal(snapshot.tools.gdal.source, "config");
	assert.equal(snapshot.tools.gdal.binaries.gdalinfo.path, join(extra, "gdalinfo.exe"));
	assert.ok(snapshot.tools.gdal.checked.includes(extra));
});

test("known directories, python imports and node dependencies are reported with their sources", (t) => {
	const base = scratch(t);
	const found = probeLibrary("qgis", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), io: emptyDirs, run: (exe, args) => (isPyProbe(args) ? { status: 1, stdout: "", stderr: "ModuleNotFoundError" } : { status: 0, stdout: "QGIS 3.44", stderr: "" }) });
	assert.equal(found.found, false);
	assert.equal(found.source, "missing");
	assert.ok(found.checked.includes("python-import"));
	const py = probeLibrary("shapely", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), run: (exe, args) => (isPyProbe(args) ? pyOk("2.2.0") : { status: 1, stdout: "", stderr: "" }), io: emptyDirs });
	assert.equal(py.source, "python-import");
	assert.equal(py.python.module, "shapely");
	assert.equal(py.python.version, "2.2.0");
	assert.equal(py.python.interpreter, "python3");
	const ws = join(base, "ws");
	mkdirSync(join(ws, "node_modules", "maplibre-gl"), { recursive: true });
	writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "maplibre-gl": "^6.17.0" } }), "utf8");
	writeFileSync(join(ws, "node_modules", "maplibre-gl", "package.json"), JSON.stringify({ version: "6.17.0" }), "utf8");
	const node = probeLibrary("maplibre-gl-js", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: ws, run: runFail, io: emptyDirs });
	assert.equal(node.source, "node-dep");
	assert.equal(node.node.module, "maplibre-gl");
	assert.equal(node.node.version, "6.17.0", "an installed package reports its installed version");
	assert.equal(node.node.installed, true);
	assert.equal(node.node.declared, "^6.17.0", "the declared range stays in its own field");
	const declaredOnly = probeLibrary("leaflet", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: join(base, "empty-ws"), run: runFail, io: emptyDirs });
	assert.equal(declaredOnly.found, false);
	// A declared-only node dependency is NOT found: it reports the range separately and asks to install.
	writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { leaflet: "^1.9.4" } }), "utf8");
	const leafletDeclared = probeLibrary("leaflet", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: ws, run: runFail, io: emptyDirs });
	assert.equal(leafletDeclared.found, false);
	assert.equal(leafletDeclared.source, "missing");
	assert.equal(leafletDeclared.node.module, "leaflet");
	assert.equal(leafletDeclared.node.installed, false);
	assert.equal(leafletDeclared.node.version, null, "a declared range is not an installed version");
	assert.equal(leafletDeclared.node.declared, "^1.9.4");
	assert.match(leafletDeclared.error, /已.*声明.*尚未安装.*npm install/u);
	// The metadata-only skill is available as "skill".
	const meta = probeLibrary("opengis-all", { config: normalizeConfig({}) });
	assert.equal(meta.found, true);
	assert.equal(meta.source, "skill");
	assert.equal(probeLibrary("not-a-library", { config: normalizeConfig({}) }).error, "unknown library not-a-library");
	// known-dir probe uses the injected kernel.
	const qgisKnown = probeLibrary("qgis", { knownDirs: ["/fake/knownbin"], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), run: runOk("QGIS 3.44"), io: { readdirSync: noReaddir, statSync: (path) => (path.endsWith("qgis_process") ? { isFile: () => true, isDirectory: () => false } : { isFile: () => false, isDirectory: () => false }) } });
	assert.equal(qgisKnown.source, "known-dir");
	assert.equal(qgisKnown.binaries.qgis_process.version, "3.44");
});

test("docker images are probed only through a resolvable docker CLI", (t) => {
	const base = scratch(t);
	const dockerDir = join(base, "dockerbin");
	const docker = touch(join(dockerDir, "docker.exe"));
	const config = normalizeConfig({});
	const withImage = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: dockerDir }, platform: WIN, home: join(base, "home"), run: (exe, args) => (args[0] === "--version" ? { status: 0, stdout: "Docker 27.0", stderr: "" } : args[0] === "image" ? { status: 0, stdout: "sha256:img", stderr: "" } : { status: 1, stdout: "", stderr: "" }), io: emptyDirs });
	assert.equal(withImage.source, "path");
	assert.equal(withImage.binaries.docker.path, docker);
	assert.equal(withImage.images["docker.osgeo.org/geoserver"].present, true);
	assert.equal(withImage.images.geoserver.present, true);
	const withoutImage = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: dockerDir }, platform: WIN, home: join(base, "home"), run: (exe, args) => (args[0] === "--version" ? { status: 0, stdout: "Docker 27.0", stderr: "" } : { status: 1, stdout: "", stderr: "No such image" }), io: emptyDirs });
	assert.equal(withoutImage.found, false);
	assert.match(withoutImage.error, /docker 可用，但本地未找到镜像/u);
	// Docker configured under tools.docker is honoured.
	const configured = probeLibrary("geoserver", { config: normalizeConfig({ tools: { docker: { binaries: { docker } } } }), environment: { PATH: "" }, platform: WIN, home: join(base, "home"), run: (exe, args) => (args[0] === "image" ? { status: 0, stdout: "sha256:x", stderr: "" } : { status: 0, stdout: "Docker 27", stderr: "" }), io: emptyDirs });
	assert.equal(configured.found, true);
	// No docker anywhere: no docker probing error, just missing.
	const noDocker = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: "" }, platform: "linux", home: join(base, "home"), io: emptyDirs });
	assert.equal(noDocker.found, false);
	assert.equal(noDocker.error, null);
});

test("createDiscovery caches within TTL and refreshes on demand", (t) => {
	const base = scratch(t);
	let clock = 1_000_000;
	let calls = 0;
	const config = normalizeConfig({ discovery: { cacheTtlMs: 50_000 } });
	const discovery = createDiscovery({
		config,
		knownDirs: [],
		prefs: createPrefsStore({ dataRoot: join(base, "dsh") }),
		environment: { PATH: "" },
		platform: "linux",
		home: join(base, "home"),
		now: () => clock,
		io: emptyDirs,
		run: (exe, args) => {
			calls += 1;
			return { status: 1, stdout: "", stderr: "" };
		}
	});
	const first = discovery.discover();
	assert.equal(first.cached, false);
	const second = discovery.discover();
	assert.equal(second.cached, true);
	assert.equal(second.snapshot, first.snapshot);
	clock += 60_000;
	const third = discovery.discover();
	assert.equal(third.cached, false);
	assert.notEqual(third.snapshot, first.snapshot);
	const refreshed = discovery.discover({ refresh: true });
	assert.equal(refreshed.cached, false);
	assert.equal(refreshed.cachedAt, new Date(clock).toISOString());
	assert.equal(discovery.ttlMs, 50_000);
	const callsBefore = calls;
	discovery.invalidate();
	assert.equal(discovery.discover().cached, false);
	assert.ok(calls >= callsBefore);
	// A clock that moves backwards invalidates rather than returning a stale entry.
	clock -= 10;
	assert.equal(discovery.discover().cached, false);
	const env = summarizeEnvironment(first.snapshot);
	assert.equal(typeof env.gdal.found, "boolean");
	assert.equal(typeof env.gdal.source, "string");
	assert.equal(typeof env.gdal.checked, "object");
	assert.equal(env["opengis-all"].source, "skill");
	assert.deepEqual(summarizeEnvironment(undefined), {});
});

test("auto=false skips automatic discovery but still honours explicit config", (t) => {
	const base = scratch(t);
	const bin = touch(join(base, "gdalinfo.exe"));
	const withConfig = discoverTools({ knownDirs: [],  config: normalizeConfig({ tools: { gdal: { binaries: { gdalinfo: bin } } } }), auto: false, environment: { PATH: base }, platform: WIN, home: join(base, "home"), run: runOk("3.13.4"), io: emptyDirs });
	assert.equal(withConfig.tools.gdal.source, "config");
	const noAuto = discoverTools({ knownDirs: [],  config: normalizeConfig({}), auto: false, environment: { PATH: base }, platform: WIN, home: join(base, "home"), run: runOk("3.13.4"), io: emptyDirs });
	assert.equal(noAuto.tools.gdal.found, false);
	assert.equal(noAuto.tools["maplibre-gl-js"].found, false);
	const viaDiscovery = createDiscovery({ knownDirs: [], config: normalizeConfig({ discovery: { auto: false } }), prefs: createPrefsStore({ dataRoot: join(base, "dsh") }), environment: { PATH: base }, platform: WIN, home: join(base, "home"), run: runOk("3.13.4"), io: emptyDirs });
	assert.equal(viaDiscovery.discover().snapshot.tools.gdal.found, false);
});

test("scanConfiguredEntry and recipeBinaries cover configured shapes", (t) => {
	const realRoot = join(scratch(t), "OSGeo4W");
	const explicit = touch(join(realRoot, "explicit", "gdalinfo.exe"));
	const derived = touch(join(realRoot, "bin", "ogr2ogr.exe"));
	const io = undefined;
	assert.deepEqual(scanConfiguredEntry({ binaries: { gdalinfo: explicit, bogus: join(realRoot, "missing.exe") } }, ["gdalinfo"], WIN, io), [{ binary: "gdalinfo", path: explicit }]);
	const byRoot = scanConfiguredEntry({ root: realRoot, binaries: { gdalinfo: explicit } }, ["gdalinfo", "ogr2ogr"], WIN, io);
	assert.deepEqual(byRoot.map((m) => m.binary), ["gdalinfo", "ogr2ogr"]);
	assert.equal(byRoot[0].path, explicit);
	assert.equal(byRoot[1].path, derived);
	assert.deepEqual(scanConfiguredEntry(null, ["gdalinfo"], WIN, io), []);
	assert.deepEqual(scanConfiguredEntry({}, ["gdalinfo"], WIN, io), []);
	assert.ok(recipeBinaries().length > 20);
});
test("default runner and platform defaults work through real subprocesses", () => {
	// The real default runner is exercised with a harmless version probe on the current runtime.
	const real = probeVersion(process.execPath, {});
	assert.equal(typeof real.version === "string" || real.error !== null, true);
	assert.match(real.version ?? "", /^\d+\.\d+/u);
	// probeVersion/probePythonModule/probeDockerImage fall back to process defaults when options are omitted.
	const pyReal = probePythonModule(process.execPath, "os", {});
	assert.equal(pyReal.ok, false);
	assert.equal(typeof pyReal.error, "string");
	const dockerReal = probeDockerImage(process.execPath, "no-such-image", {});
	assert.equal(dockerReal.present, false);
	// A non-empty PATH value split on the platform separator drives discovery.
	const base = mkdtempSync(join(tmpdir(), "opengis-probe-real-"));
	try {
		const dirA = join(base, "a");
		const dirB = join(base, "b");
		mkdirSync(dirA, { recursive: true });
		mkdirSync(dirB, { recursive: true });
		const gdalWarp = join(dirB, "gdalwarp.exe");
		if (process.platform === "win32") writeFileSync(gdalWarp, "");
		else writeFileSync(join(dirB, "gdalwarp"), "");
		const snapshot = discoverTools({ config: normalizeConfig({}), knownDirs: [], environment: { PATH: dirA + (process.platform === "win32" ? ";" : ":") + dirB + (process.platform === "win32" ? ";;" : "::") }, platform: process.platform, home: base });
		assert.equal(snapshot.tools.gdal.found, true);
		assert.equal(snapshot.tools.gdal.source, "path");
		// The placeholder executable has no version banner, so the version is null while the path is real.
		assert.equal(snapshot.tools.gdal.binaries.gdalwarp.version, null);
		assert.equal(snapshot.tools.gdal.binaries.gdalwarp.path.endsWith(process.platform === "win32" ? "gdalwarp.exe" : "gdalwarp"), true);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("platform directories cover macOS and Linux layouts and unreadable parents", () => {
	const list = (names) => ({ readdirSync: () => names.map((name) => ({ name, isDirectory: () => true })) });
	const mac = knownDirectories({ platform: "darwin", environment: {}, home: "/Users/x", io: list(["QGIS 3.app", "GRASS 8.app", "Safari.app"]) });
	assert.ok(mac.some((dir) => dir.includes("QGIS 3.app")));
	assert.ok(mac.some((dir) => dir.includes("GRASS 8.app")));
	const linux = knownDirectories({ platform: "linux", environment: {}, home: "/home/x", io: list(["qgis", "grass", "other"]) });
	assert.ok(linux.includes("/opt/qgis/bin"));
	assert.ok(linux.includes("/opt/grass/bin"));
	const win = knownDirectories({ platform: "win32", environment: { "ProgramFiles(x86)": "C:/PF86" }, home: "C:/Users/x", io: list(["QGIS 3.44", "GRASS 8", "Other"]) });
	assert.ok(win.includes(win32.join("C:/PF86", "QGIS 3.44", "bin")), JSON.stringify(win));
	assert.ok(win.includes(win32.join("C:/PF86", "GRASS 8", "bin")));
	assert.ok(win.includes(win32.join("C:/PF86", "WhiteboxTools")));
	// Unreadable parents are skipped instead of throwing.
	const broken = knownDirectories({ platform: "darwin", environment: {}, home: "/Users/x", io: { readdirSync: () => { throw new Error("EACCES"); } } });
	assert.ok(broken.includes("/usr/bin"));
	// Stat failures make a path look absent rather than throwing.
	const result = probeLibrary("gdal", { config: normalizeConfig({}), environment: { PATH: "/nonexistent" }, platform: "linux", home: "/tmp", knownDirs: [], io: { statSync: () => { throw new Error("EACCES"); }, readdirSync: noReaddir }, run: failingRun });
	assert.equal(result.found, false);
	assert.equal(result.source, "missing");
});
test("probe helpers cover remaining fallbacks: env sanitisation, docker preference, empty snapshots", () => {
	// config.js rejects credential-looking env; a hand-built normalized config is still
	// filtered by mergeProbeEnv so no sensitive value reaches a probe subprocess.
	assert.throws(() => normalizeConfig({ tools: { gdal: { env: { GDAL_DATA: "C:/gdal", MY_TOKEN: "secret" } } } }), /sensitive environment variable/u);
	const seen = [];
	const config = { runtimes: {}, tools: { gdal: { env: { GDAL_DATA: "C:/gdal", MY_TOKEN: "secret" } } }, discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 }, prefer: [], remember: { enabled: true } };
	const result = probeLibrary("gdal", { config, knownDirs: [], environment: { PATH: "", GDAL_DATA: "C:/host" }, platform: "linux", home: "/tmp", io: emptyDirs, run: (exe, args, opts) => { seen.push(opts.env); return { status: 1, stdout: "", stderr: "" }; } });
	assert.equal(result.found, false);
	assert.equal(seen.every((env) => env.MY_TOKEN === undefined && env.GDAL_DATA === "C:/gdal"), true);
	// Docker remembered in preferences is honoured before PATH.
	const base = mkdtempSync(join(tmpdir(), "opengis-probe-docker-"));
	try {
		const dockerDir = join(base, "docker");
		mkdirSync(dockerDir, { recursive: true });
		const dockerPath = join(dockerDir, "docker.exe");
		writeFileSync(dockerPath, "");
		const prefs = createPrefsStore({ dataRoot: join(base, "dsh") });
		prefs.remember("docker", { binaries: { docker: dockerPath } });
		const snapshot = discoverTools({ config: normalizeConfig({}), prefs, knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, io: emptyDirs, run: (exe, args) => (args[0] === "image" ? { status: 0, stdout: "sha256:img", stderr: "" } : { status: 0, stdout: "Docker 27", stderr: "" }) });
		assert.equal(snapshot.tools.geoserver.found, true);
		assert.equal(snapshot.tools.geoserver.binaries.docker.path, dockerPath);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
	// summarizeEnvironment handles sparse records and unreadable workspace package.json.
	const sparse = summarizeEnvironment({ tools: { empty: { found: false, source: "missing" }, py: { found: true, source: "python-import", binaries: {}, python: { interpreter: "py", version: "1.0" } } } });
	assert.deepEqual(sparse.empty, { found: false, source: "missing", version: null, path: null, root: null, checked: [], runtime: null });
	assert.equal(sparse.py.path, "py");
	assert.equal(sparse.py.version, "1.0");
	assert.deepEqual(summarizeEnvironment(null), {});
	const ws = mkdtempSync(join(tmpdir(), "opengis-probe-ws-"));
	try {
		writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { leaflet: "^1.9.4" } }), "utf8");
		assert.deepEqual(workspaceDependencies(ws, { readFileSync: () => { throw new Error("denied"); } }), {});
		const declared = probeLibrary("leaflet", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: "" }, platform: "linux", home: ws, cwd: ws, io: emptyDirs, run: runFail });
		assert.equal(declared.found, false);
		assert.equal(declared.source, "missing");
		assert.equal(declared.node.version, null);
		assert.equal(declared.node.declared, "^1.9.4");
		assert.equal(declared.node.installed, false);
		assert.match(declared.error, /npm install/u);
		// A node_modules package.json without a version is installed but has no installed version.
		mkdirSync(join(ws, "node_modules", "leaflet"), { recursive: true });
		writeFileSync(join(ws, "node_modules", "leaflet", "package.json"), JSON.stringify({ name: "leaflet" }), "utf8");
		const installed = probeLibrary("leaflet", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: "" }, platform: "linux", home: ws, cwd: ws, io: emptyDirs, run: runFail });
		assert.equal(installed.found, true);
		assert.equal(installed.node.installed, true);
		assert.equal(installed.node.version, null);
		assert.equal(installed.node.declared, "^1.9.4");
		assert.equal(installed.error, null);
	} finally {
		rmSync(ws, { recursive: true, force: true });
	}
	// probing with no cwd / no config still works.
	const bare = probeLibrary("leaflet", { knownDirs: [], environment: { PATH: "" }, platform: "linux", home: "/tmp", io: emptyDirs, run: runFail });
	assert.equal(bare.found, false);
	// Docker image inspect with an explicit error object.
	const err = probeDockerImage("docker", "x", { run: () => ({ status: 0, stdout: "id", stderr: "", error: new Error("spawn ENOENT") }) });
	assert.equal(err.error, "spawn ENOENT");
	// discover with options.auto default (no config) runs automatic discovery.
	const discovery = createDiscovery({ knownDirs: [], environment: { PATH: "" }, platform: "linux", home: "/tmp", io: emptyDirs, run: runFail });
	assert.equal(discovery.discover().snapshot.tools.gdal.found, false);
	assert.equal(discovery.ttlMs, 300000);
});

/** Build a fake install tree from a { relativePath: true } map for probeRuntime tests. */
function tree(t, files) {
	const base = scratch(t);
	for (const relative of Object.keys(files)) {
		if (files[relative] === "dir") mkdirSync(join(base, ...relative.split("/")), { recursive: true });
		else touch(join(base, ...relative.split("/")));
	}
	return base;
}

test("probeRuntime resolves language, container and standalone runtimes from configured paths", (t) => {
	// Java: a configured JDK root resolves bin/java(.exe) and derives JAVA_HOME.
	const jdk = tree(t, { "bin/java.exe": true, "lib/modules": true });
	const java = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: jdk } }), environment: {}, platform: WIN, home: jdk, run: runOk("java 25.0.5"), io: emptyDirs });
	assert.equal(java.found, true);
	assert.equal(java.source, "config");
	assert.equal(java.executable, join(jdk, "bin", "java.exe"));
	assert.equal(java.root, jdk);
	assert.equal(java.version, "25.0.5");
	assert.deepEqual(java.env, { JAVA_HOME: jdk });
	assert.deepEqual(java.libraries, ["geotools", "jts", "geometry-api-java", "opengis-utils-for-java"]);
	// .NET: configured as a direct executable path.
	const dotnetRoot = tree(t, { "dotnet.exe": true });
	const dotnet = probeRuntime("dotnet", { config: normalizeConfig({ runtimes: { dotnet: join(dotnetRoot, "dotnet.exe") } }), environment: {}, platform: WIN, home: dotnetRoot, run: runOk("11.0.101"), io: emptyDirs });
	assert.equal(dotnet.found, true);
	assert.equal(dotnet.executable, join(dotnetRoot, "dotnet.exe"));
	assert.deepEqual(dotnet.env, { DOTNET_ROOT: dotnetRoot });
	// Python: config path may be the interpreter itself; a missing configured path falls through to PATH.
	const pyRoot = tree(t, { "bin/python.exe": true });
	const py = probeRuntime("python", { config: normalizeConfig({}, [{ name: "x" }]), environment: { PATH: join(pyRoot, "bin") }, platform: WIN, home: pyRoot, knownDirs: [], run: runOk("Python 3.12.16"), io: emptyDirs });
	assert.equal(py.found, true);
	assert.equal(py.source, "path");
	assert.equal(py.executable, join(pyRoot, "bin", "python.exe"));
	assert.deepEqual(py.python, { interpreter: join(pyRoot, "bin", "python.exe"), version: "3.12.16" });
	const pyConfig = probeRuntime("python", { config: normalizeConfig({ runtimes: { python: { path: "C:/missing/python.exe" } } }), environment: { PATH: join(pyRoot, "bin") }, platform: WIN, home: pyRoot, knownDirs: [], run: runOk("Python 3.12.16"), io: emptyDirs });
	assert.equal(pyConfig.source, "path", "a stale configured path falls through to PATH and records the checked locations");
	assert.ok(pyConfig.checked.includes("config") && pyConfig.checked.includes("C:/missing/python.exe"));
	assert.ok(pyConfig.checked.includes(join(pyRoot, "bin")));
	// Docker: configured executable path via runtimes.docker, and the advanced tools.docker override.
	const dockerDir = tree(t, { "docker.exe": true });
	const dockerExe = join(dockerDir, "docker.exe");
	const docker = probeRuntime("docker", { config: normalizeConfig({ runtimes: { docker: dockerExe } }), environment: {}, platform: WIN, home: dockerDir, run: runOk("Docker 27.0"), io: emptyDirs });
	assert.equal(docker.found, true);
	assert.equal(docker.executable, dockerExe);
	assert.equal(docker.version, "27.0");
	assert.equal(docker.kind, "container");
	const toolsDocker = probeRuntime("docker", { config: normalizeConfig({ tools: { docker: { binaries: { docker: dockerExe } } } }), environment: {}, platform: WIN, home: dockerDir, run: runOk("Docker 27.0"), io: emptyDirs });
	assert.equal(toolsDocker.found, true);
	assert.equal(toolsDocker.source, "config");
	// Standalone tool configured as an install root (bin/ holds the executable).
	const wbt = tree(t, { "bin/whitebox_tools.exe": true });
	const whitebox = probeRuntime("whitebox", { config: normalizeConfig({ runtimes: { whitebox: wbt } }), environment: {}, platform: WIN, home: wbt, run: runOk("WhiteboxTools v2.4.0"), io: emptyDirs });
	assert.equal(whitebox.found, true);
	assert.equal(whitebox.executable, join(wbt, "bin", "whitebox_tools.exe"));
	assert.equal(whitebox.version, "2.4.0");
	// Unknown runtime and a bundled index runtime with no libraries still produce records.
	const unknown = probeRuntime("nope", { config: normalizeConfig({}) });
	assert.equal(unknown.found, false);
	assert.equal(unknown.error, "unknown runtime nope");
	assert.equal(unknown.label, "nope");
	// Node workdir: configured, remembered, workspace fallback, and missing directory.
	const ws = tree(t, { "package.json": true });
	const node = probeRuntime("node", { config: normalizeConfig({ runtimes: { node: ws } }), environment: {}, platform: WIN, home: ws, io: emptyDirs });
	assert.equal(node.found, true);
	assert.equal(node.workdir, ws);
	assert.equal(node.source, "config");
	assert.equal(node.path, ws);
	assert.equal(node.executable, null);
	const nodeMissing = probeRuntime("node", { config: normalizeConfig({ runtimes: { node: "Z:/no-such-workspace" } }), environment: {}, platform: WIN, home: ws, io: emptyDirs });
	assert.equal(nodeMissing.found, false);
	assert.equal(nodeMissing.workdir, "Z:/no-workspace".replace("no-workspace", "no-such-workspace"));
	// The standalone runtime's directory fallback without a bin wrapper still finds the executable at the root.
	const daf = tree(t, { "daf.exe": true });
	const dafRuntime = probeRuntime("opengis-daf", { config: normalizeConfig({ runtimes: { daf: daf } }), environment: {}, platform: WIN, home: daf, run: runOk("daf 1.0.0"), io: emptyDirs });
	assert.equal(dafRuntime.found, true);
	assert.equal(dafRuntime.executable, join(daf, "daf.exe"));
});

test("probeRuntime honours remembered runtimes before PATH and builds errors for unknown paths", (t) => {
	const base = scratch(t);
	const saved = touch(join(base, "PrefJava", "bin", "java.exe"));
	const pathDir = join(base, "pathbin");
	touch(join(pathDir, "java.exe"));
	const prefs = createPrefsStore({ dataRoot: join(base, "dsh") });
	prefs.rememberRuntime("jdk", { path: join(base, "PrefJava") });
	const fromPrefs = probeRuntime("java", { config: normalizeConfig({}), prefs, environment: { PATH: pathDir }, platform: WIN, home: base, knownDirs: [], run: runOk("java 21"), io: emptyDirs });
	assert.equal(fromPrefs.source, "preference");
	assert.equal(fromPrefs.executable, saved);
	assert.ok(fromPrefs.checked.includes("preference"));
	// Configured path wins over the remembered one.
	const cfgDir = touch(join(base, "CfgJava", "bin", "java.exe"));
	const cfg = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: join(base, "CfgJava") } }), prefs, environment: { PATH: pathDir }, platform: WIN, home: base, knownDirs: [], run: runOk("java 25"), io: emptyDirs });
	assert.equal(cfg.source, "config");
	assert.equal(cfg.executable, cfgDir);
	// A non-existent absolute configured path is rejected (not treated as a bare command name).
	const staleCfg = probeRuntime("python", { config: normalizeConfig({ runtimes: { python: join(base, "no-such-python.exe") } }), environment: { PATH: pathDir }, platform: "linux", home: base, knownDirs: [], run: runOk("Python 3.12.16"), io: emptyDirs });
	assert.equal(staleCfg.found, false);
	assert.equal(staleCfg.source, "missing");
	assert.ok(staleCfg.checked.includes(join(base, "no-such-python.exe")));
	// auto=false skips PATH/Python fallbacks but keeps config/preference.
	const noAuto = probeRuntime("java", { config: normalizeConfig({}), auto: false, environment: { PATH: pathDir }, platform: WIN, home: base, knownDirs: [], run: runOk("java 21"), io: emptyDirs });
	assert.equal(noAuto.found, false);
	assert.equal(noAuto.source, "missing");
	// A configured bare executable name that is not a file resolves by name when it is on disk under a bin dir.
	const nameOnly = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: join(base, "virtual", "bin") } }), environment: { PATH: pathDir }, platform: WIN, home: base, knownDirs: [], run: runOk("java 17"), io: { statSync: (candidate) => ({ isFile: () => /java\.exe$/iu.test(candidate), isDirectory: () => /virtual|bin/iu.test(candidate) }), readdirSync: noReaddir } });
	assert.equal(nameOnly.found, true);
	assert.equal(nameOnly.source, "config");
	// A bare executable name (no path separator) is accepted as-is.
	const bareName = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: "java.exe" } }), environment: { PATH: pathDir }, platform: WIN, home: base, knownDirs: [], run: runOk("java 17"), io: emptyDirs });
	assert.equal(bareName.found, true);
	assert.equal(bareName.executable, "java.exe");
	assert.equal(bareName.source, "config");
	// A configured directory that holds no executable falls through to the next candidate.
	const emptyDir = tree(t, { "placeholder.txt": true });
	const fallthrough = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: emptyDir } }), environment: { PATH: pathDir }, platform: WIN, home: base, knownDirs: [], run: runOk("java 17"), io: emptyDirs });
	assert.equal(fallthrough.found, true);
	assert.equal(fallthrough.source, "path");
	assert.equal(fallthrough.executable, join(pathDir, "java.exe"));
	// Docker remembered under runtimes.docker (not just tools.docker) is honoured before PATH.
	const dockerDir = touch(join(base, "docker-pref", "docker.exe"));
	prefs.rememberRuntime("docker", { path: dockerDir });
	const dockerPref = probeRuntime("docker", { config: normalizeConfig({}), prefs, environment: { PATH: "" }, platform: WIN, home: base, knownDirs: [], run: runOk("Docker 27"), io: emptyDirs });
	assert.equal(dockerPref.found, true);
	assert.equal(dockerPref.source, "preference");
	assert.equal(dockerPref.executable, dockerDir);
	// pythonInterpreters scans versioned apps/PythonXXX directories under a root.
	const appsIo = { readdirSync: () => [{ name: "Python312", isDirectory: () => true }, { name: "Python311", isDirectory: () => true }, { name: "Other", isDirectory: () => true }, { name: "file.txt", isDirectory: () => false }] };
	const scanned = pythonInterpreters({ platform: "win32", environment: {}, root: "C:/OSGeo4W", io: appsIo });
	// pythonInterpreters builds paths with win32.join when platform is win32, on every host OS.
	assert.ok(scanned.includes(win32.join("C:/OSGeo4W", "apps", "Python312", "python.exe")));
	assert.ok(scanned.includes(win32.join("C:/OSGeo4W", "apps", "Python311", "python.exe")));
	// An OSGeo4W tree whose bin directory cannot be listed still scans via the regular lookup.
	const unreadableRoot = tree(t, { "bin/gdalinfo.exe": true });
	const unreadableBin = probeRuntime("osgeo4w", { config: normalizeConfig({ runtimes: { osgeo4w: unreadableRoot } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: runFail, io: { statSync: (candidate) => ({ isFile: () => /\.(?:exe|bat)$/iu.test(candidate), isDirectory: () => !/\.(?:exe|bat)$/iu.test(candidate) }), readdirSync: () => { throw new Error("EACCES"); } } });
	assert.equal(unreadableBin.found, true);
});

test("QGIS release and LTS lines are detected separately from OSGeo4W, Program Files and generic roots", (t) => {
	const base = scratch(t);
	// OSGeo4W-like layout shipping only the LTS line: apps/qgis-ltr/bin/qgis_process.exe + wrapper.
	const osgeo = tree(t, {
		"bin/gdalinfo.exe": true,
		"bin/grass86.bat": true,
		"bin/qgis_process-qgis-ltr.bat": true,
		"apps/qgis-ltr/bin/qgis_process.exe": true,
		"apps/qgis-ltr/python/qgis/__init__.py": true,
		"apps/qgis-ltr/qtplugins/provider_test.dll": true,
		"apps/qt5/bin/qt.conf": true,
		"apps/Python312/python.exe": true,
		"bin/python.exe": true,
		"share/proj/proj.db": "dir",
		"apps/gdal/share/gdal/gdalvrt.xsd": true
	});
	const ltr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [osgeo], environment: {}, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("3.44.17-Solothurn") : { status: 0, stdout: "QGIS 3.44.17-Solothurn", stderr: "" }, io: undefined });
	assert.equal(ltr.found, true);
	assert.equal(ltr.source, "known-dir");
	assert.equal(ltr.root, osgeo);
	assert.equal(ltr.prefix, join(osgeo, "apps", "qgis-ltr"));
	assert.equal(ltr.executable, join(osgeo, "apps", "qgis-ltr", "bin", "qgis_process.exe"));
	assert.equal(ltr.version, "3.44.17-Solothurn");
	assert.equal(ltr.binaries.qgis.qgis_process, ltr.executable);
	assert.deepEqual(ltr.pythons, [join(osgeo, "bin", "python.exe"), join(osgeo, "bin", "python3.exe"), join(osgeo, "apps", "Python312", "python.exe")].filter((candidate, index, all) => all.indexOf(candidate) === index && optionsIsFile(candidate, osgeo)));
	assert.equal(ltr.env.QGIS_PREFIX_PATH, join(osgeo, "apps", "qgis-ltr"));
	assert.equal(ltr.env.PYTHONPATH, join(osgeo, "apps", "qgis-ltr", "python"));
	assert.equal(ltr.env.QT_PLUGIN_PATH, join(osgeo, "apps", "qgis-ltr", "qtplugins"));
	assert.equal(ltr.env.GDAL_DATA, join(osgeo, "apps", "gdal", "share", "gdal"));
	assert.equal(ltr.env.PROJ_LIB, join(osgeo, "share", "proj"));
	assert.equal(ltr.env.PROJ_DATA, join(osgeo, "share", "proj"));
	assert.equal(ltr.env.PATH, [join(osgeo, "apps", "qgis-ltr", "bin"), join(osgeo, "apps", "qt5", "bin"), join(osgeo, "bin")].join(";"));
	// The same auto-discovered OSGeo4W root must NOT be claimed by the release runtime.
	const release = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [osgeo], environment: {}, platform: WIN, home: base, run: () => ({ status: 0, stdout: "QGIS 4.2.3", stderr: "" }) });
	assert.equal(release.found, false);
	assert.equal(release.source, "missing");
	// Standalone Program Files installs: a 4.x release directory and a 3.x LTS directory.
	const releaseRoot = tree(t, { "bin/qgis_process.exe": true, "bin/qgis_mapserv.fcgi": true, "apps/qgis/bin/qgis_process.exe": true, "bin/python.exe": true });
	const ltrRoot = tree(t, { "bin/qgis_process-qgis-ltr.bat": true, "bin/qgis_process.exe": true, "bin/python.exe": true });
	const releaseDetected = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [releaseRoot, ltrRoot], environment: {}, platform: WIN, home: base, run: () => ({ status: 0, stdout: "QGIS 4.2.3", stderr: "" }) });
	assert.equal(releaseDetected.found, true);
	assert.equal(releaseDetected.root, releaseRoot);
	assert.equal(releaseDetected.executable, join(releaseRoot, "apps", "qgis", "bin", "qgis_process.exe"), "the line-specific apps/qgis/bin executable is preferred");
	assert.equal(releaseDetected.binaries.qgis["qgis_mapserv.fcgi"], join(releaseRoot, "bin", "qgis_mapserv.fcgi"));
	assert.equal(releaseDetected.version, "4.2.3");
	// Even when both roots are candidates, each line only claims its own root.
	const lineRun = (exe, args) => {
		const isRelease = exe.includes(join(releaseRoot, "apps")) || exe.includes(join(releaseRoot, "bin", "qgis_process-")) === false && exe.startsWith(releaseRoot);
		return isPyProbe(args) ? pyOk(isRelease ? "4.2.3" : "3.44.15") : { status: 0, stdout: isRelease ? "QGIS 4.2.3" : "QGIS 3.44.15", stderr: "" };
	};
	const ltrDetected = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [releaseRoot, ltrRoot], environment: {}, platform: WIN, home: base, run: lineRun });
	assert.equal(ltrDetected.found, true);
	assert.equal(ltrDetected.root, ltrRoot);
	assert.equal(ltrDetected.executable, join(ltrRoot, "bin", "qgis_process.exe"));
	assert.equal(ltrDetected.version, "3.44.15");
	const releaseOnLtr = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [ltrRoot], environment: {}, platform: WIN, home: base, run: () => ({ status: 0, stdout: "QGIS 3.44.15", stderr: "" }) });
	assert.equal(releaseOnLtr.found, false, "a 3.x root is not claimed by the release line when it has no release wrapper");
	// Explicit configuration is never reclassified by the version banner: a configured LTS root works for qgis-ltr and the reverse for qgis.
	const explicitLtr = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": ltrRoot } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("3.44.15") : { status: 0, stdout: "QGIS 3.44.15", stderr: "" } });
	assert.equal(explicitLtr.source, "config");
	assert.equal(explicitLtr.executable, join(ltrRoot, "bin", "qgis_process.exe"));
	// Generic layout (no line-specific wrapper): the major version decides during auto-discovery, explicit config keeps any version.
	const generic = tree(t, { "bin/qgis_process": true });
	const genericRelease = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: () => ({ status: 0, stdout: "QGIS 4.0.1", stderr: "" }) });
	assert.equal(genericRelease.found, true);
	assert.equal(genericRelease.source, "known-dir");
	const genericLtr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: () => ({ status: 0, stdout: "QGIS 3.40.12", stderr: "" }) });
	assert.equal(genericLtr.found, true);
	const wrongLine = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: () => ({ status: 0, stdout: "QGIS 4.2.3", stderr: "" }) });
	assert.equal(wrongLine.found, false, "a 4.x generic root is not claimed by the LTS line during auto-discovery");
	// A generic root whose version banner cannot be parsed is not claimed during auto-discovery either.
	const noVersion = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: () => ({ status: 0, stdout: "QGIS unknown", stderr: "" }) });
	assert.equal(noVersion.found, false);
	const genericExplicit = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": generic } }), bundleRoots: [], environment: {}, platform: "linux", home: base, run: () => ({ status: 0, stdout: "QGIS 4.2.3", stderr: "" }) });
	assert.equal(genericExplicit.found, true, "an explicitly configured path is used as given");
	assert.equal(genericExplicit.source, "config");
	// A configured wrapper path (.bat): executable points at the wrapper.
	const wrapperPath = join(ltrRoot, "bin", "qgis_process-qgis-ltr.bat");
	const wrapper = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": wrapperPath } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: () => ({ status: 0, stdout: "QGIS 3.44.15", stderr: "" }) });
	assert.equal(wrapper.found, true);
	assert.equal(wrapper.executable, wrapperPath);
	// A configured bin directory underneath an apps/qgis-ltr prefix resolves the prefix and install root.
	const ltrOnly = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": join(osgeo, "apps", "qgis-ltr", "bin") } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("3.44.17") : { status: 0, stdout: "QGIS 3.44.17", stderr: "" } });
	assert.equal(ltrOnly.found, true);
	assert.equal(ltrOnly.prefix, join(osgeo, "apps", "qgis-ltr"));
	assert.equal(ltrOnly.root, osgeo);
	assert.equal(ltrOnly.source, "config");
	// Python-only QGIS install (no qgis_process): PyQGIS still satisfies the qgis library.
	const pyOnly = tree(t, { "bin/python.exe": true, "apps/Python312/python.exe": true, "apps/Python312/Lib/site-packages/qgis/core.py": true, "bin/qgis_process-qgis-ltr.bat": true });
	const pyOnlyRuntime = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": pyOnly } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("3.44.15") : { status: 1, stdout: "", stderr: "" } });
	assert.equal(pyOnlyRuntime.found, true);
	assert.notEqual(pyOnlyRuntime.pyqgis, null);
	assert.equal(pyOnlyRuntime.pyqgis.version, "3.44.15");
	// A configured root that provides nothing is missing.
	const emptyRoot = tree(t, { "readme.txt": true });
	const empty = probeRuntime("qgis", { config: normalizeConfig({ runtimes: { qgis: emptyRoot } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: runFail });
	assert.equal(empty.found, false);
	assert.ok(empty.checked.includes(emptyRoot));
	// A root without any QGIS files is skipped by auto-discovery (not claimed by either line).
	assert.equal(probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [emptyRoot], environment: {}, platform: WIN, home: base, run: runFail }).found, false);
	assert.equal(probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [emptyRoot], environment: {}, platform: WIN, home: base, run: runFail }).found, false);
	// A Python-only generic root is matched to the line by its PyQGIS version during auto-discovery.
	const pyGeneric = tree(t, { "bin/python.exe": true });
	const pyGenericLtr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [pyGeneric], environment: {}, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("3.44.15") : { status: 1, stdout: "", stderr: "" } });
	assert.equal(pyGenericLtr.found, true);
	assert.equal(pyGenericLtr.pyqgis.version, "3.44.15");
	assert.equal(pyGenericLtr.executable, join(pyGeneric, "bin", "python.exe"));
	const pyGenericRelease = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [pyGeneric], environment: {}, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("4.2.3") : { status: 1, stdout: "", stderr: "" } });
	assert.equal(pyGenericRelease.found, true);
	assert.equal(pyGenericRelease.version, "4.2.3");
	const pyGenericWrong = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [pyGeneric], environment: {}, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("3.44.15") : { status: 1, stdout: "", stderr: "" } });
	assert.equal(pyGenericWrong.found, false, "a 3.x generic Python-only root is not claimed by the release line during auto-discovery");
	// A wrapper-only OSGeo4W root (no qgis_process.exe, no PyQGIS interpreter reporting success) still has an executable.
	const wrapperOnly = tree(t, { "bin/qgis_process-qgis-ltr.bat": true });
	const wrapperRuntime = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [wrapperOnly], environment: {}, platform: WIN, home: base, run: (exe) => ({ status: 0, stdout: "QGIS 3.44.15", stderr: "" }) });
	assert.equal(wrapperRuntime.found, true);
	assert.equal(wrapperRuntime.executable, join(wrapperOnly, "bin", "qgis_process-qgis-ltr.bat"));
	assert.equal(wrapperRuntime.source, "known-dir");
	// A configured executable inside an apps/qgis/bin prefix resolves prefix and install root; a configured prefix directory does too.
	const prefixExec = probeRuntime("qgis", { config: normalizeConfig({ runtimes: { qgis: join(releaseRoot, "apps", "qgis", "bin", "qgis_process.exe") } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: runOk("QGIS 4.2.3") });
	assert.equal(prefixExec.found, true);
	assert.equal(prefixExec.prefix, join(releaseRoot, "apps", "qgis"));
	assert.equal(prefixExec.root, releaseRoot);
	const prefixDir = probeRuntime("qgis", { config: normalizeConfig({ runtimes: { qgis: join(releaseRoot, "apps", "qgis") } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: runOk("QGIS 4.2.3") });
	assert.equal(prefixDir.found, true);
	assert.equal(prefixDir.prefix, join(releaseRoot, "apps", "qgis"));
	assert.equal(prefixDir.root, releaseRoot);
	// A configured release bin directory that is not under a qgis/qgis-ltr prefix uses its parent as root.
	const flatBin = tree(t, { "bin/qgis_process.exe": true });
	const flat = probeRuntime("qgis", { config: normalizeConfig({ runtimes: { qgis: join(flatBin, "bin") } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: runOk("QGIS 4.2.3") });
	assert.equal(flat.found, true);
	assert.equal(flat.root, flatBin);
	assert.equal(flat.prefix, flatBin);
	// OSGeo4W layout scanning: gdal/proj/grass wrapper/pdal, python osgeo probe and env derivation.
	const osgeoRuntime = probeRuntime("osgeo4w", { config: normalizeConfig({ runtimes: { osgeo4w: osgeo } }), bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => isPyProbe(args) ? pyOk("3.13.4") : runOk("x")() });
	assert.equal(osgeoRuntime.found, true);
	assert.deepEqual(osgeoRuntime.binaries.gdal.gdalinfo, join(osgeo, "bin", "gdalinfo.exe"));
	assert.equal(osgeoRuntime.binaries.grass.grass, join(osgeo, "bin", "grass86.bat"));
	assert.equal(osgeoRuntime.pythons.length >= 2, true);
	assert.equal(osgeoRuntime.python.interpreter, osgeoRuntime.pythons[0]);
	assert.equal(osgeoRuntime.python.version, "3.13.4");
	assert.equal(osgeoRuntime.env.GDAL_DATA, join(osgeo, "apps", "gdal", "share", "gdal"));
	assert.equal(osgeoRuntime.env.PROJ_LIB, join(osgeo, "share", "proj"));
	assert.equal(osgeoRuntime.env.PATH, join(osgeo, "bin"));
});

/** Report whether a candidate path exists under a base directory (real filesystem). */
function optionsIsFile(candidate, base) {
	try {
		return statSync(candidate).isFile() && candidate.startsWith(base);
	} catch {
		return false;
	}
}

test("discoverTools shares runtime results across libraries and reports the covering runtime", (t) => {
	const base = scratch(t);
	const jdk = tree(t, { "bin/java.exe": true });
	const osgeo = tree(t, { "bin/gdalinfo.exe": true, "bin/ogr2ogr.exe": true, "bin/projinfo.exe": true, "bin/pdal.exe": true, "share/proj/proj.db": "dir", "apps/gdal/share/gdal/gdalvrt.xsd": true });
	const snapshot = discoverTools({
		config: normalizeConfig({ runtimes: { java: jdk, osgeo4w: osgeo } }),
		environment: { PATH: "" },
		platform: WIN,
		home: base,
		cwd: base,
		bundleRoots: [],
		knownDirs: [],
		run: (exe, args) => isPyProbe(args) ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: /java/iu.test(exe) ? "java 25.0.5" : exe.includes("pdal") ? "pdal 2.10.0" : "GDAL 3.13.4", stderr: "" }
	});
	assert.equal(snapshot.runtimes.java.found, true);
	assert.equal(snapshot.runtimes.osgeo4w.found, true);
	assert.equal(snapshot.runtimes.docker.found, false);
	for (const library of ["geotools", "jts", "geometry-api-java", "opengis-utils-for-java"]) {
		const record = snapshot.tools[library];
		assert.equal(record.found, true, library);
		assert.equal(record.runtime, "java");
		assert.equal(record.source, "config");
		assert.equal(record.executable, join(jdk, "bin", "java.exe"));
		assert.equal(record.binaries.java.version, "25.0.5");
	}
	for (const library of ["gdal", "proj"]) {
		const record = snapshot.tools[library];
		assert.equal(record.found, true, library);
		assert.equal(record.runtime, "osgeo4w");
		assert.equal(record.source, "config");
		assert.ok(record.checked.includes("runtime:osgeo4w"));
		assert.equal(record.env.GDAL_DATA, join(osgeo, "apps", "gdal", "share", "gdal"));
	}
	assert.deepEqual(snapshot.tools.pdal.binaries.pdal, { path: join(osgeo, "bin", "pdal.exe"), version: "2.10.0" });
	assert.equal(snapshot.tools.grass.found, false, "no grass wrapper in this OSGeo4W tree");
	assert.equal(snapshot.tools["opengis-all"].runtime, null);
	assert.equal(snapshot.tools["opengis-all"].source, "skill");
	// summarizeEnvironment and summarizeRuntimes expose compact evidence.
	const env = summarizeEnvironment(snapshot);
	assert.equal(env.gdal.runtime, "osgeo4w");
	assert.equal(env.jts.path, join(jdk, "bin", "java.exe"));
	assert.equal(env.jts.version, "25.0.5");
	const runtimes = summarizeRuntimes(snapshot);
	assert.equal(runtimes.java.found, true);
	assert.equal(runtimes.java.kind, "language");
	assert.equal(runtimes.java.label, "Java 运行时（JDK/JRE）");
	assert.equal(runtimes.osgeo4w.prefix, null);
	assert.deepEqual(runtimes.java.libraries, ["geotools", "jts", "geometry-api-java", "opengis-utils-for-java"]);
	assert.equal(runtimes.docker.path, null);
	assert.deepEqual(summarizeRuntimes(undefined), {});
});

test("QGIS libraries combine the qgis and qgis-ltr runtime records, preferring configured lines", (t) => {
	const base = scratch(t);
	const ltrRoot = tree(t, { "apps/qgis-ltr/bin/qgis_process.exe": true, "apps/qgis-ltr/python/qgis/__init__.py": true, "bin/python.exe": true });
	const releaseRoot = tree(t, { "bin/qgis_process.exe": true, "apps/qgis/bin/qgis_process.exe": true });
	const options = {
		config: normalizeConfig({ runtimes: { qgis: releaseRoot, "qgis-ltr": ltrRoot } }),
		environment: { PATH: "" },
		platform: WIN,
		home: base,
		bundleRoots: [],
		knownDirs: [],
		run: (exe, args) => isPyProbe(args) ? pyOk("3.44.15") : { status: 0, stdout: exe.includes("qgis-ltr") ? "QGIS 3.44.15" : "QGIS 4.2.3", stderr: "" }
	};
	const snapshot = discoverTools(options);
	assert.equal(snapshot.runtimes.qgis.found, true);
	assert.equal(snapshot.runtimes["qgis-ltr"].found, true);
	assert.equal(snapshot.tools.qgis.found, true);
	assert.equal(snapshot.tools.qgis.runtime, "qgis", "the release line is listed first and wins when both are configured");
	assert.equal(snapshot.tools.qgis.binaries.qgis_process.path, join(releaseRoot, "apps", "qgis", "bin", "qgis_process.exe"));
	assert.equal(snapshot.tools.qgis.binaries.qgis_process.version, "4.2.3");
	assert.equal(snapshot.tools.qgis.python, null, "no PyQGIS probe was run without a bundled python in the release root");
	assert.equal(snapshot.tools.qgis.env.QGIS_PREFIX_PATH, join(releaseRoot, "apps", "qgis"));
	assert.deepEqual(snapshot.tools.qgis.checked, ["runtime:qgis"]);
	// Only LTS configured: the qgis library is satisfied by the qgis-ltr line and reports it.
	const ltrOnly = discoverTools({ ...options, config: normalizeConfig({ runtimes: { "qgis-ltr": ltrRoot } }) });
	assert.equal(ltrOnly.tools.qgis.found, true);
	assert.equal(ltrOnly.tools.qgis.runtime, "qgis-ltr");
	assert.equal(ltrOnly.tools.qgis.root, ltrRoot);
	assert.equal(ltrOnly.tools.qgis.env.QGIS_PREFIX_PATH, join(ltrRoot, "apps", "qgis-ltr"));
	const py = ltrOnly.tools.qgis.python;
	assert.equal(py.module, "qgis");
	assert.equal(py.version, "3.44.15");
	// Neither line available: the qgis library is missing and keeps its checked locations.
	// Neither line configured and no importable bindings (the import probe fails): the qgis library is missing.
	const none = discoverTools({ ...options, config: normalizeConfig({}), bundleRoots: [], run: (exe, args) => isPyProbe(args) ? { status: 1, stdout: "", stderr: "ModuleNotFoundError" } : { status: 1, stdout: "", stderr: "" } });
	assert.equal(none.runtimes.qgis.found, false);
	assert.equal(none.runtimes["qgis-ltr"].found, false);
	assert.equal(none.tools.qgis.found, false);
	assert.equal(none.tools.qgis.source, "missing");
	assert.ok(none.tools.qgis.checked.includes("python-import"));
	// knownBundleRoots lists OSGeo4W/Program Files/HOME roots for qgis and qgis-ltr without duplicates.
	const roots = knownBundleRoots("qgis-ltr", { platform: "linux", environment: {}, home: "/home/u", io: emptyDirs });
	assert.equal(roots.includes("/usr"), true);
	assert.deepEqual(knownBundleRoots("unknown", { platform: "linux", environment: {}, home: "/home/u", io: emptyDirs }), []);
	const winRoots = knownBundleRoots("qgis", { platform: "win32", environment: { OSGEO4W_ROOT: "D:/OSGeo4W", ProgramFiles: "C:/PF" }, home: "C:/Users/u", io: emptyDirs });
	assert.equal(winRoots[0], "D:/OSGeo4W");
	assert.ok(winRoots.includes(join("C:/PF", "QGIS")) === false);
	assert.deepEqual(knownBundleRoots("osgeo4w", { platform: "win32", environment: { OSGEO4W_ROOT: "D:/OSGeo4W" }, home: "C:/Users/u", io: emptyDirs }), ["D:/OSGeo4W", "C:\\OSGeo4W", "C:\\OSGeo4W64"]);
});

test("node runtime requires a real directory and carries config env", (t) => {
	const base = scratch(t);
	const missing = join(base, "no-such-workspace");
	const missingRecord = probeRuntime("node", { config: normalizeConfig({ runtimes: { node: { path: missing, env: { NODE_OPTIONS: "--max-old-space-size=4096" } } } }), environment: {}, platform: WIN, home: base, io: emptyDirs });
	assert.equal(missingRecord.found, false);
	assert.equal(missingRecord.source, "missing");
	assert.match(missingRecord.error, /工作区目录不存在/u);
	assert.equal(missingRecord.env.NODE_OPTIONS, "--max-old-space-size=4096");
	const real = join(base, "ws");
	mkdirSync(real, { recursive: true });
	const foundRecord = probeRuntime("node", { config: normalizeConfig({ runtimes: { node: { path: real, env: { NODE_OPTIONS: "--max-old-space-size=4096" } } } }), environment: {}, platform: WIN, home: base, io: emptyDirs });
	assert.equal(foundRecord.found, true);
	assert.equal(foundRecord.source, "config");
	assert.equal(foundRecord.env.NODE_OPTIONS, "--max-old-space-size=4096");
	// Remembered node path/env are honoured before the workspace fallback.
	const prefs = createPrefsStore({ dataRoot: join(base, "dsh") });
	prefs.rememberRuntime("node", { path: real, env: { NODE_ENV: "development" } });
	const fromPrefs = probeRuntime("node", { config: normalizeConfig({}), prefs, environment: {}, platform: WIN, home: base, cwd: base, io: emptyDirs });
	assert.equal(fromPrefs.source, "preference");
	assert.equal(fromPrefs.env.NODE_ENV, "development");
	// Workspace fallback ignores an explicit empty cwd and reports missing when absent.
	const cwdRecord = probeRuntime("node", { config: normalizeConfig({}), environment: {}, platform: WIN, home: base, cwd: real, io: emptyDirs });
	assert.equal(cwdRecord.source, "workspace");
	assert.equal(cwdRecord.found, true);
});

test("probe helpers never throw on non-Error causes", () => {
	assert.equal(probeVersion("x", { run: () => { throw null; } }).error, "null");
	assert.equal(probeVersion("x", { run: () => { throw "boom"; } }).error, "boom");
	assert.equal(probeVersion("x", { run: () => { throw { code: "EACCES" }; } }).error, "EACCES");
	assert.equal(probeVersion("x", { run: () => { throw { message: "oops" }; } }).error, "oops");
	assert.equal(probeVersion("x", { run: () => { throw {}; } }).error, "[object Object]");
	const stringError = probeVersion("x", { run: () => ({ status: null, stdout: "", stderr: "", error: "spawn EACCES" }) });
	assert.equal(stringError.version, null);
	assert.equal(stringError.error, "spawn EACCES");
	assert.equal(probeVersion("\u0000", {}).version, null, "the real runner never throws on an invalid executable");
	assert.equal(typeof probeVersion(undefined, {}).error, "string");
	assert.equal(probePythonModule("python", "x", { run: () => { throw null; } }).error, "null");
	assert.equal(probePythonModule("python", "x", { run: () => { throw "nope"; } }).error, "nope");
	assert.equal(probePythonModule("python", "x", { run: () => { throw { code: "ETIMEDOUT" }; } }).error, "ETIMEDOUT");
	assert.equal(probeDockerImage("docker", "x", { run: () => { throw null; } }).error, "null");
	assert.equal(probeDockerImage("docker", "x", { run: () => { throw "gone"; } }).error, "gone");
	assert.equal(probeDockerImage("docker", "x", { run: () => { throw { code: "ENOENT" }; } }).error, "ENOENT");
	assert.equal(probeDockerImage("docker", "x", { run: () => { throw { message: "bad" }; } }).error, "bad");
	assert.equal(parseVersion({ toString() { throw new Error("bad"); } }), null);
	const throwingPrefs = { read() { throw new Error("prefs exploded"); } };
	const runtime = probeRuntime("java", { config: normalizeConfig({}), prefs: throwingPrefs, environment: { PATH: "" }, platform: WIN, home: "/tmp", knownDirs: [], io: emptyDirs });
	assert.equal(runtime.found, false);
	assert.equal(runtime.source, "missing");
	const library = probeLibrary("gdal", { config: normalizeConfig({}), prefs: throwingPrefs, environment: { PATH: "" }, platform: WIN, home: "/tmp", knownDirs: [], io: emptyDirs });
	assert.equal(library.found, false);
	const noClock = discoverTools({ now: () => { throw new Error("clock exploded"); } });
	assert.deepEqual(noClock.tools, {});
	assert.equal(noClock.error, "clock exploded");
});

test("scanConfiguredEntry ignores unknown binaries keys", (t) => {
	const base = scratch(t);
	const real = touch(join(base, "bin", "gdalinfo.exe"));
	const bogus = touch(join(base, "bin", "not-a-gis-tool.exe"));
	assert.deepEqual(scanConfiguredEntry({ binaries: { gdalinfo: real, bogus } }, ["gdalinfo"], WIN), [{ binary: "gdalinfo", path: real }]);
	assert.deepEqual(scanConfiguredEntry({ binaries: { bogus } }, ["gdalinfo"], WIN), []);
	assert.deepEqual(scanConfiguredEntry({ binaries: { gdalinfo: real } }, ["ogr2ogr"], WIN), []);
	assert.deepEqual(scanConfiguredEntry({ binaries: "nope", root: 5 }, ["gdalinfo"], WIN), []);
	// A hand-built normalized config with only a foreign binaries key is not found as config.
	const config = { runtimes: {}, tools: { gdal: { binaries: { bogus } } }, discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 }, prefer: [], remember: { enabled: true } };
	const record = probeLibrary("gdal", { config, knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, io: emptyDirs, run: runOk("GDAL 3.13.4") });
	assert.equal(record.found, false);
	assert.equal(record.source, "missing");
});

test("tools.qgis.root goes through locateQgis/qgisEnv with python and equivalent runtime alignment", (t) => {
	const base = scratch(t);
	const calls = [];
	const runner = (exe, args) => {
		calls.push({ exe, args });
		if (isPyProbe(args)) return pyOk("3.44.15");
		return { status: 0, stdout: exe.includes("qgis-ltr") ? "QGIS 3.44.15" : "QGIS 4.2.3", stderr: "" };
	};
	// Flat root: bin/qgis_process.exe + bin/python.exe.
	const flatRoot = tree(t, { "bin/qgis_process.exe": true, "bin/python.exe": true, "share/proj/proj.db": "dir", "apps/gdal/share/gdal/gdalvrt.xsd": true });
	const flatConfig = normalizeConfig({ tools: { qgis: { root: flatRoot } } });
	const flat = probeLibrary("qgis", { config: flatConfig, knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner, io: emptyDirs });
	assert.equal(flat.found, true);
	assert.equal(flat.source, "config");
	assert.equal(flat.runtime, "qgis");
	assert.equal(flat.root, flatRoot, "record.root is the install root");
	assert.equal(flat.executable, join(flatRoot, "bin", "qgis_process.exe"));
	assert.equal(flat.binaries.qgis_process.version, "4.2.3");
	assert.equal(flat.env.QGIS_PREFIX_PATH, flatRoot);
	assert.equal(flat.env.PATH, join(flatRoot, "bin"));
	assert.equal(flat.env.GDAL_DATA, join(flatRoot, "apps", "gdal", "share", "gdal"));
	assert.equal(flat.env.PROJ_LIB, join(flatRoot, "share", "proj"));
	assert.equal(flat.python.module, "qgis");
	assert.equal(flat.python.interpreter, join(flatRoot, "bin", "python.exe"));
	assert.equal(flat.python.version, "3.44.15");
	assert.equal(calls.some((call) => /\.fcgi$/iu.test(call.exe)), false);
	// Equivalent runtimes.qgis.path on the flat root yields the same plan fields.
	const runtimeFlat = discoverTools({ config: normalizeConfig({ runtimes: { qgis: { path: flatRoot, env: { CUSTOM_QGIS: "1" } } } }), knownDirs: [], bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner, io: emptyDirs });
	assert.equal(runtimeFlat.runtimes.qgis.found, true);
	assert.equal(runtimeFlat.tools.qgis.found, true);
	assert.equal(runtimeFlat.tools.qgis.root, flat.root);
	assert.equal(runtimeFlat.tools.qgis.executable, flat.executable);
	assert.equal(runtimeFlat.tools.qgis.env.QGIS_PREFIX_PATH, flat.env.QGIS_PREFIX_PATH);
	assert.equal(runtimeFlat.tools.qgis.env.CUSTOM_QGIS, "1", "runtime env reaches the plan env");
	assert.equal(runtimeFlat.tools.qgis.binaries.qgis_process.version, flat.binaries.qgis_process.version);
	assert.equal(runtimeFlat.tools.qgis.python.interpreter, flat.python.interpreter);
	// apps/<line> root: apps/qgis with bundled Python.
	const appsRoot = tree(t, { "apps/qgis/bin/qgis_process.exe": true, "apps/qgis/python/qgis/__init__.py": true, "apps/qgis/qtplugins/plugin.dll": true, "apps/Python312/python.exe": true, "share/proj/proj.db": "dir" });
	const apps = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: appsRoot } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner });
	assert.equal(apps.found, true);
	assert.equal(apps.runtime, "qgis");
	assert.equal(apps.root, appsRoot);
	assert.equal(apps.prefix, join(appsRoot, "apps", "qgis"));
	assert.equal(apps.executable, join(appsRoot, "apps", "qgis", "bin", "qgis_process.exe"));
	assert.equal(apps.env.QGIS_PREFIX_PATH, join(appsRoot, "apps", "qgis"));
	assert.equal(apps.env.PYTHONPATH, join(appsRoot, "apps", "qgis", "python"));
	assert.equal(apps.env.QT_PLUGIN_PATH, join(appsRoot, "apps", "qgis", "qtplugins"));
	assert.equal(apps.env.PATH, [join(appsRoot, "apps", "qgis", "bin"), join(appsRoot, "apps", "qt5", "bin"), join(appsRoot, "bin")].filter((dir) => existsSync(dir)).join(";"));
	assert.equal(apps.python.interpreter, join(appsRoot, "apps", "Python312", "python.exe"));
	// LTS root aligned with runtimes.qgis-ltr.path.
	const ltrRoot = tree(t, { "apps/qgis-ltr/bin/qgis_process.exe": true, "apps/qgis-ltr/python/qgis/__init__.py": true, "bin/python.exe": true });
	const ltrViaTools = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: ltrRoot } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner, io: emptyDirs });
	const ltrViaRuntime = discoverTools({ config: normalizeConfig({ runtimes: { "qgis-ltr": ltrRoot } }), knownDirs: [], bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner, io: emptyDirs });
	assert.equal(ltrViaTools.found, true);
	assert.equal(ltrViaTools.runtime, "qgis-ltr", "the apps/qgis-ltr layout decides the line");
	assert.equal(ltrViaTools.root, ltrRoot);
	assert.equal(ltrViaTools.prefix, join(ltrRoot, "apps", "qgis-ltr"));
	assert.equal(ltrViaRuntime.tools.qgis.found, true);
	assert.equal(ltrViaRuntime.tools.qgis.runtime, "qgis-ltr");
	assert.equal(ltrViaRuntime.tools.qgis.root, ltrViaTools.root);
	assert.equal(ltrViaRuntime.tools.qgis.executable, ltrViaTools.executable);
	assert.equal(ltrViaRuntime.tools.qgis.env.QGIS_PREFIX_PATH, ltrViaTools.env.QGIS_PREFIX_PATH);
	assert.equal(ltrViaRuntime.tools.qgis.binaries.qgis_process.version, ltrViaTools.binaries.qgis_process.version);
	assert.equal(ltrViaRuntime.tools.qgis.python.interpreter, ltrViaTools.python.interpreter);
	// A mapserv-only root is accepted and never spawned with --version.
	const mapservRoot = tree(t, { "bin/qgis_mapserv.fcgi": true });
	const mapservCalls = [];
	const mapserv = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: mapservRoot } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => { mapservCalls.push(exe); return runFail(); }, io: emptyDirs });
	assert.equal(mapserv.found, true);
	assert.equal(mapserv.executable, join(mapservRoot, "bin", "qgis_mapserv.fcgi"));
	assert.equal(mapserv.binaries["qgis_mapserv.fcgi"].path, join(mapservRoot, "bin", "qgis_mapserv.fcgi"));
	assert.equal(mapserv.python, null);
	assert.deepEqual(mapservCalls, [], "a FastCGI binary is never executed as a version probe");
	// An explicitly configured binary overrides the located one; bogus keys are ignored, fcgi never spawned.
	const explicitExe = join(flatRoot, "bin", "qgis_process.exe");
	const explicit = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: flatRoot, binaries: { qgis_process: explicitExe }, env: { QT_QPA_PLATFORM: "offscreen" } } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner, io: emptyDirs });
	assert.equal(explicit.binaries.qgis_process.path, explicitExe);
	assert.equal(explicit.binaries.qgis_process.version, "4.2.3");
	assert.equal(explicit.env.QT_QPA_PLATFORM, "offscreen");
	assert.equal(explicit.env.QGIS_PREFIX_PATH, flatRoot, "derived env and tool env are merged");
	// A root that is not QGIS-like falls back to the generic configured binaries scan
	// (Library/bin is covered by scanConfiguredEntry, not by locateQgis).
	const plain = tree(t, { "Library/bin/qgis_process.exe": true });
	const fallback = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: plain } } }), knownDirs: [], bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner, io: emptyDirs });
	assert.equal(fallback.found, true);
	assert.equal(fallback.source, "config");
	assert.equal(fallback.binaries.qgis_process.path, join(plain, "Library", "bin", "qgis_process.exe"));
	assert.equal(fallback.binaries.qgis_process.version, "4.2.3");
	// A missing root with failed Python probes is honestly reported as missing.
	const missing = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: join(plain, "missing") } } }), knownDirs: [], bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => (isPyProbe(args) ? runFail() : runner(exe, args)), io: emptyDirs });
	assert.equal(missing.found, false);
	assert.equal(missing.source, "missing");
});

test("QGIS tools root preference and explicit config env merge consistently", (t) => {
	const base = scratch(t);
	const root = tree(t, { "bin/qgis_process.exe": true, "bin/python.exe": true });
	const prefs = createPrefsStore({ dataRoot: join(base, "dsh") });
	prefs.remember("qgis", { root, env: { QGIS_PREF_ENV: "1" } });
	const record = probeLibrary("qgis", { config: normalizeConfig({ runtimes: { qgis: { env: { QGIS_RUN_ENV: "2" } } } }), prefs, knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => (isPyProbe(args) ? pyOk("4.2.3") : runOk("QGIS 4.2.3")()), io: emptyDirs });
	assert.equal(record.found, true);
	assert.equal(record.source, "preference");
	assert.equal(record.runtime, "qgis");
	assert.equal(record.env.QGIS_PREF_ENV, "1");
	assert.equal(record.env.QGIS_RUN_ENV, "2");
	assert.equal(record.python.interpreter, join(root, "bin", "python.exe"));
});

test("env propagation merges runtime, tool and derived env across runtime kinds", (t) => {
	const base = scratch(t);
	// Standalone runtime with config env, plus per-library tool env.
	const duckDir = tree(t, { "bin/duckdb.exe": true });
	const duckRuntime = probeRuntime("duckdb", { config: normalizeConfig({ runtimes: { duckdb: { path: duckDir, env: { DUCKDB_RUNTIME_ENV: "1" } } } }), environment: {}, platform: WIN, home: base, run: runOk("duckdb 1.1.0"), io: emptyDirs });
	assert.equal(duckRuntime.env.DUCKDB_RUNTIME_ENV, "1");
	const duck = probeLibrary("duckdb-spatial", { config: normalizeConfig({ runtimes: { duckdb: { path: duckDir, env: { DUCKDB_RUNTIME_ENV: "1" } } }, tools: { "duckdb-spatial": { env: { DUCKDB_TOOL_ENV: "2" } } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runOk("duckdb 1.1.0"), io: emptyDirs });
	assert.equal(duck.found, true);
	assert.equal(duck.env.DUCKDB_RUNTIME_ENV, "1");
	assert.equal(duck.env.DUCKDB_TOOL_ENV, "2");
	// Python runtime env (PYTHONPATH) reaches both the runtime record and the python-import plan/probe.
	const pyRoot = tree(t, { "bin/python.exe": true });
	const seenPyEnv = [];
	const pyConfig = normalizeConfig({ runtimes: { python: { path: pyRoot, env: { PYTHONPATH: "/custom/site" } } }, tools: { shapely: { env: { SHAPELY_ENV: "1" } } } });
	const pyRuntime = probeRuntime("python", { config: pyConfig, environment: {}, platform: WIN, home: base, knownDirs: [], run: runOk("Python 3.12.16"), io: emptyDirs });
	assert.equal(pyRuntime.found, true);
	assert.equal(pyRuntime.env.PYTHONPATH, "/custom/site");
	const shapely = probeLibrary("shapely", { config: pyConfig, runtimeRecords: { python: pyRuntime }, environment: {}, platform: WIN, home: base, knownDirs: [], run: (exe, args, opts) => { seenPyEnv.push(opts.env); return pyOk("2.2.0"); }, io: emptyDirs });
	assert.equal(shapely.source, "python-import");
	assert.equal(shapely.env.PYTHONPATH, "/custom/site");
	assert.equal(shapely.env.SHAPELY_ENV, "1");
	assert.equal(seenPyEnv.some((env) => env.PYTHONPATH === "/custom/site" && env.SHAPELY_ENV === "1"), true, "the probe subprocess receives the same env as the plan");
	// Node runtime env reaches node-dep records.
	const ws = tree(t, { "package.json": true });
	writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { leaflet: "^1.9.4" } }), "utf8");
	mkdirSync(join(ws, "node_modules", "leaflet"), { recursive: true });
	writeFileSync(join(ws, "node_modules", "leaflet", "package.json"), JSON.stringify({ version: "1.9.4" }), "utf8");
	const nodeConfig = normalizeConfig({ runtimes: { node: { path: ws, env: { NODE_OPTIONS: "--max-old-space-size=4096" } } } });
	const nodeRuntime = probeRuntime("node", { config: nodeConfig, environment: {}, platform: WIN, home: base, io: emptyDirs });
	assert.equal(nodeRuntime.env.NODE_OPTIONS, "--max-old-space-size=4096");
	const leaflet = probeLibrary("leaflet", { config: nodeConfig, runtimeRecords: { node: nodeRuntime }, environment: {}, platform: WIN, home: base, cwd: ws, knownDirs: [], run: runFail, io: emptyDirs });
	assert.equal(leaflet.source, "node-dep");
	assert.equal(leaflet.env.NODE_OPTIONS, "--max-old-space-size=4096");
	// Language runtime env (JAVA_HOME + config) reaches Java library records.
	const jdk = tree(t, { "bin/java.exe": true });
	const javaConfig = normalizeConfig({ runtimes: { java: { path: jdk, env: { JAVA_TOOL_OPTIONS: "-Xmx1g" } } }, tools: { jts: { env: { JTS_ENV: "1" } } } });
	const javaRuntime = probeRuntime("java", { config: javaConfig, environment: {}, platform: WIN, home: base, knownDirs: [], run: runOk("java 25"), io: emptyDirs });
	const jts = probeLibrary("jts", { config: javaConfig, runtimeRecords: { java: javaRuntime }, environment: {}, platform: WIN, home: base, knownDirs: [], run: runOk("java 25"), io: emptyDirs });
	assert.equal(jts.found, true);
	assert.equal(jts.env.JAVA_HOME, jdk);
	assert.equal(jts.env.JAVA_TOOL_OPTIONS, "-Xmx1g");
	assert.equal(jts.env.JTS_ENV, "1");
	// Bundle + tool env merge (OSGeo4W gdal).
	const osgeo = tree(t, { "bin/gdalinfo.exe": true, "share/proj/proj.db": "dir", "apps/gdal/share/gdal/gdalvrt.xsd": true });
	const gdalConfig = normalizeConfig({ runtimes: { osgeo4w: { path: osgeo, env: { OSGEO_ENV: "1" } } }, tools: { gdal: { env: { GDAL_TOOL_ENV: "2" } } } });
	const gdal = probeLibrary("gdal", { config: gdalConfig, environment: {}, platform: WIN, home: base, knownDirs: [], run: runOk("GDAL 3.13.4"), io: emptyDirs });
	assert.equal(gdal.found, true);
	assert.equal(gdal.env.OSGEO_ENV, "1");
	assert.equal(gdal.env.GDAL_TOOL_ENV, "2");
	assert.equal(gdal.env.GDAL_DATA, join(osgeo, "apps", "gdal", "share", "gdal"));
	// Docker runtime + tool env merge.
	const dockerDir = tree(t, { "docker.exe": true });
	const dockerConfig = normalizeConfig({ runtimes: { docker: { path: join(dockerDir, "docker.exe"), env: { DOCKER_HOST: "unix:///tmp/docker.sock" } } }, tools: { geoserver: { env: { GEOSERVER_ENV: "1" } } } });
	const geoserver = probeLibrary("geoserver", { config: dockerConfig, environment: {}, platform: WIN, home: base, knownDirs: [], run: (exe, args) => (args[0] === "image" ? { status: 0, stdout: "sha256:img", stderr: "" } : runOk("Docker 27")()), io: emptyDirs });
	assert.equal(geoserver.found, true);
	assert.equal(geoserver.env.DOCKER_HOST, "unix:///tmp/docker.sock");
	assert.equal(geoserver.env.GEOSERVER_ENV, "1");
});

test("mergeProbeEnv keeps case-distinct variables on POSIX and dedups on win32", (t) => {
	const base = scratch(t);
	const bin = touch(join(base, "bin", "gdalinfo.exe"));
	const makeConfig = (env, runtimeEnv) => ({ runtimes: runtimeEnv === undefined ? {} : { osgeo4w: { env: runtimeEnv } }, tools: { gdal: { binaries: { gdalinfo: bin }, env } }, discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 }, prefer: [], remember: { enabled: true } });
	const seen = [];
	const recordAndCapture = (platform, environment, toolEnv) => {
		const config = makeConfig(toolEnv);
		probeLibrary("gdal", { config, knownDirs: [], environment, platform, home: base, io: emptyDirs, run: (exe, args, opts) => { seen.push(opts.env); return { status: 0, stdout: "GDAL 3.13.4", stderr: "" }; } });
		return seen[seen.length - 1];
	};
	const posix = recordAndCapture("linux", { PATH: "", custom_flag: "host-lower" }, { CUSTOM_FLAG: "tool-upper", other_flag: "tool-other" });
	assert.equal(posix.custom_flag, "host-lower", "POSIX keeps the differently-cased host variable");
	assert.equal(posix.CUSTOM_FLAG, "tool-upper", "POSIX keeps the differently-cased tool variable too");
	assert.equal(posix.other_flag, "tool-other");
	const win = recordAndCapture("win32", { Path: "C:/host", custom_flag: "host-lower" }, { PATH: "C:/cfg", CUSTOM_FLAG: "tool-upper" });
	assert.equal(win.PATH.startsWith("C:/cfg"), true, "the tool PATH overrides the host Path");
	assert.equal(win.PATH.includes("C:/host"), true, "the host PATH is prepended for probes, not dropped");
	assert.equal(Object.hasOwn(win, "Path"), false, "win32 removes the differently-cased duplicate");
	assert.equal(win.CUSTOM_FLAG, "tool-upper");
	assert.equal(Object.hasOwn(win, "custom_flag"), false, "win32 removes the differently-cased duplicate");
});

test("QGIS bundle probing skips FastCGI version probes and bounds spawns", (t) => {
	const base = scratch(t);
	const root = tree(t, { "bin/qgis_process.exe": true, "bin/qgis_mapserv.fcgi": true, "apps/qgis/bin/qgis_process.exe": true, "apps/qgis/python/qgis/__init__.py": true, "bin/python.exe": true });
	const calls = [];
	const runner = (exe, args) => {
		calls.push({ exe, args });
		if (isPyProbe(args)) return pyOk("4.2.3");
		return { status: 0, stdout: "QGIS 4.2.3", stderr: "" };
	};
	const snapshot = discoverTools({ config: normalizeConfig({ runtimes: { qgis: { path: root, env: { QGIS_TEST_ENV: "1" } } } }), knownDirs: [], bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: runner, io: emptyDirs });
	assert.equal(snapshot.runtimes.qgis.found, true);
	assert.equal(snapshot.runtimes.qgis.version, "4.2.3");
	assert.equal(snapshot.runtimes.qgis.pyqgis.interpreter, join(root, "bin", "python.exe"));
	assert.equal(snapshot.runtimes.qgis.pyqgis.index, 0);
	assert.equal(snapshot.tools.qgis.found, true);
	assert.equal(snapshot.tools.qgis.binaries.qgis_process.version, "4.2.3");
	assert.equal(snapshot.tools.qgis.binaries["qgis_mapserv.fcgi"].version, "4.2.3");
	assert.equal(snapshot.tools.qgis.env.QGIS_TEST_ENV, "1");
	const fcgiCalls = calls.filter((call) => /\.fcgi/iu.test(call.exe) || call.args.some((arg) => String(arg).includes(".fcgi")));
	assert.deepEqual(fcgiCalls, [], "qgis_mapserv.fcgi is never executed");
	const qgisCalls = calls.filter((call) => /qgis_process/iu.test(call.exe));
	assert.equal(qgisCalls.length, 1, "qgis_process --version is spawned once per snapshot");
	const qgisPythonCalls = calls.filter((call) => isPyProbe(call.args) && call.args.some((arg) => String(arg).includes("qgis.core")));
	assert.equal(qgisPythonCalls.length, 1, "the qgis runtime probes PyQGIS once per root");
	assert.ok(qgisPythonCalls.length + qgisCalls.length <= 3, "QGIS discovery spawns stay bounded");
	assert.equal(calls.some((call) => call.args[0] === "--version" && call.args.length === 1), true);
});

test("Docker inspect failures are classified and reported without pull hints", (t) => {
	const base = scratch(t);
	assert.equal(probeDockerImage("docker", "x", { run: () => ({ status: 1, stdout: "", stderr: "Error response from daemon: No such image: x" }) }).error, "image-missing");
	assert.equal(probeDockerImage("docker", "x", { run: () => ({ status: 1, stdout: "", stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" }) }).error, "daemon-unreachable");
	assert.equal(probeDockerImage("docker", "x", { run: () => ({ status: 1, stdout: "", stderr: "open //./pipe/docker_engine: The system cannot find the file specified." }) }).error, "daemon-unreachable");
	assert.equal(probeDockerImage("docker", "x", { run: () => ({ status: 1, stdout: "", stderr: "permission denied while trying to connect to the Docker daemon socket" }) }).error, "permission-denied");
	assert.equal(probeDockerImage("docker", "x", { run: () => ({ status: 1, stdout: "", stderr: "Error response from daemon: weird failure\nsecond line" }) }).error, "unknown: Error response from daemon: weird failure");
	assert.equal(probeDockerImage("docker", "x", { run: () => ({ status: 1, stdout: "", stderr: "" }) }).error, "unknown");
	const dockerDir = tree(t, { "docker.exe": true });
	const docker = join(dockerDir, "docker.exe");
	const config = normalizeConfig({});
	const probeWithStderr = (stderr) => probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: dockerDir }, platform: WIN, home: base, run: (exe, args) => (args[0] === "image" ? { status: 1, stdout: "", stderr } : runOk("Docker 27")()), io: emptyDirs });
	const daemonDown = probeWithStderr("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
	assert.equal(daemonDown.found, false);
	assert.match(daemonDown.error, /无法连接 Docker 守护进程/u);
	assert.equal(daemonDown.error.includes("拉取镜像"), false, "a stopped daemon must not suggest pulling an image");
	assert.equal(daemonDown.binaries.docker === undefined, true);
	const denied = probeWithStderr("permission denied while trying to connect to the Docker daemon socket");
	assert.match(denied.error, /无权访问 Docker 守护进程/u);
	assert.equal(denied.error.includes("拉取镜像"), false);
	const weird = probeWithStderr("Error response from daemon: weird failure\nsecond line");
	assert.match(weird.error, /Docker 镜像检查失败（unknown: Error response from daemon: weird failure）/u);
	const spawnFailure = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: dockerDir }, platform: WIN, home: base, run: (exe, args) => (args[0] === "image" ? { status: null, stdout: "", stderr: "", error: new Error("spawn EACCES") } : runOk("Docker 27")()), io: emptyDirs });
	assert.match(spawnFailure.error, /Docker 镜像检查失败（spawn EACCES）/u);
	const emptyId = probeLibrary("geoserver", { knownDirs: [], config, environment: { PATH: dockerDir }, platform: WIN, home: base, run: (exe, args) => (args[0] === "image" ? { status: 0, stdout: "", stderr: "" } : runOk("Docker 27")()), io: emptyDirs });
	assert.match(emptyId.error, /docker 可用，但本地未找到镜像/u);
	void docker;
});

test("Python import probe is workspace-isolated, bytecode-free and marker-only", (t) => {
	const base = scratch(t);
	const workspace = join(base, "workspace");
	mkdirSync(workspace, { recursive: true });
	const sentinel = join(base, "sentinel.txt");
	writeFileSync(join(workspace, "opengis_workspace_only_module.py"), "open(" + JSON.stringify(sentinel) + ", 'w').write('pwned')\n__version__ = '9.9.9'\n", "utf8");
	// A runner that reports where it ran proves the workspace is not the cwd.
	const seen = [];
	const captured = probePythonModule("python", "shapely", { cwd: workspace, run: (exe, args, opts) => { seen.push({ args, opts }); return pyOk("2.2.0"); } });
	assert.equal(captured.ok, true);
	assert.equal(seen[0].args[0], "-B");
	assert.equal(seen[0].args.includes("-I"), false, "site-packages stay importable");
	assert.notEqual(seen[0].opts.cwd, workspace);
	assert.equal(existsSync(seen[0].opts.cwd), false, "neutral cwd is cleaned up");
	assert.equal(existsSync(sentinel), false);
	// Non-marker stdout is rejected even when it looks like a version and status is 0.
	const spoof = probePythonModule("python", "shapely", { run: () => ({ status: 0, stdout: "9.9.9\n", stderr: "" }) });
	assert.equal(spoof.ok, false);
	assert.match(spoof.error, /missing version marker/u);
	// Real interpreter check (skipped when Python is unavailable): PYTHONPATH module imports and writes no __pycache__.
	const python = findRealPython();
	if (python === null) return;
	const modDir = join(base, "pymods");
	mkdirSync(modDir, { recursive: true });
	writeFileSync(join(modDir, "opengis_probe_fixture.py"), "__version__ = '1.2.3'\n", "utf8");
	const real = probePythonModule(python, "opengis_probe_fixture", { env: { ...process.env, PYTHONPATH: modDir } });
	assert.equal(real.ok, true, real.error ?? "");
	assert.equal(real.version, "1.2.3");
	assert.equal(existsSync(join(modDir, "__pycache__")), false, "-B must not write __pycache__");
	// A child process whose cwd is the workspace must not import the workspace's shapely.py.
	const probeUrl = new URL("../lib/probe.js", import.meta.url).href;
	const childCode = "import(" + JSON.stringify(probeUrl) + ").then((m) => { const r = m.probePythonModule(process.argv[1], 'opengis_workspace_only_module', { env: { ...process.env, PYTHONPATH: " + JSON.stringify(modDir) + " } }); process.stdout.write(JSON.stringify({ ok: r.ok, error: r.error })); });";
	const child = spawnSync(process.execPath, ["-e", childCode, python], { cwd: workspace, encoding: "utf8" });
	assert.equal(child.status, 0, child.stderr);
	const outcome = JSON.parse(child.stdout);
	assert.equal(outcome.ok, false, "the workspace shapely.py must not be imported");
	assert.equal(existsSync(sentinel), false, "the workspace module must never execute");
});

test("Python and QGIS probes get independent cold-start timeouts", (t) => {
	const base = scratch(t);
	const root = tree(t, { "bin/qgis_process.exe": true, "bin/python.exe": true });
	const versionTimeouts = [];
	const pythonTimeouts = [];
	const config = normalizeConfig({});
	const runtime = probeRuntime("qgis", { config, bundleRoots: [root], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args, opts) => { if (isPyProbe(args)) { pythonTimeouts.push(opts.timeout); return pyOk("4.2.3"); } versionTimeouts.push(opts.timeout); return { status: 0, stdout: "QGIS 4.2.3", stderr: "" }; } });
	assert.equal(runtime.found, true);
	assert.deepEqual(versionTimeouts, [8000], "QGIS --version uses the QGIS default timeout");
	assert.deepEqual(pythonTimeouts, [10000], "PyQGIS import uses the Python default timeout");
	const pyRoot = tree(t, { "bin/python.exe": true });
	const pyTimeouts = [];
	const pyConfig = normalizeConfig({ runtimes: { python: { path: pyRoot } } });
	const pyRuntime = probeRuntime("python", { config: pyConfig, environment: {}, platform: WIN, home: base, knownDirs: [], run: (exe, args) => { if (isPyProbe(args)) return runFail(); return runOk("Python 3.12.16")(); } });
	probeLibrary("shapely", { config: pyConfig, runtimeRecords: { python: pyRuntime }, environment: {}, platform: WIN, home: base, knownDirs: [], run: (exe, args, opts) => { if (isPyProbe(args)) { pyTimeouts.push(opts.timeout); return { status: null, stdout: "", stderr: "", error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) }; } return runFail(); } });
	assert.deepEqual(pyTimeouts, [10000]);
	// An explicit discovery.probeTimeoutMs overrides the per-probe defaults.
	const explicitVersion = [];
	const explicitPython = [];
	const shortConfig = normalizeConfig({ discovery: { probeTimeoutMs: 500 } });
	probeRuntime("qgis", { config: shortConfig, bundleRoots: [root], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args, opts) => { if (isPyProbe(args)) { explicitPython.push(opts.timeout); return pyOk("4.2.3"); } explicitVersion.push(opts.timeout); return { status: 0, stdout: "QGIS 4.2.3", stderr: "" }; } });
	assert.deepEqual(explicitVersion, [500]);
	assert.deepEqual(explicitPython, [500]);
	// A Python probe timeout is reported and never treated as found.
	const timedOut = probeLibrary("shapely", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: "" }, platform: "linux", home: base, run: (exe, args) => { if (isPyProbe(args)) return { status: null, stdout: "", stderr: "", error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) }; return runFail(); }, io: emptyDirs });
	assert.equal(timedOut.found, false);
	assert.match(timedOut.error, /Python 导入探测超时/u);
	const timedOutQgis = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [tree(t, { "bin/qgis_process.exe": true })], environment: {}, platform: WIN, home: base, run: () => ({ status: null, stdout: "", stderr: "", error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) }) });
	assert.equal(timedOutQgis.found, false, "a generic QGIS root whose version probe times out is not claimed");
});

test("inferRoot recognises Library/bin, apps/<line>/bin and Contents/MacOS/bin and never derives homes from bare names", (t) => {
	const base = scratch(t);
	// OSGeo4W Library/bin/java.exe -> install root derives JAVA_HOME.
	const osgeoJava = tree(t, { "Library/bin/java.exe": true });
	const javaFromLib = probeRuntime("java", { config: normalizeConfig({}), environment: { PATH: join(osgeoJava, "Library", "bin") }, platform: WIN, home: base, knownDirs: [], run: runOk("java 25"), io: emptyDirs });
	assert.equal(javaFromLib.found, true);
	assert.equal(javaFromLib.executable, join(osgeoJava, "Library", "bin", "java.exe"));
	assert.equal(javaFromLib.root, osgeoJava);
	assert.equal(javaFromLib.env.JAVA_HOME, osgeoJava);
	// apps/<line>/bin/qgis_process -> install root.
	const appsRoot = tree(t, { "apps/qgis/bin/qgis_process.exe": true });
	const qgis = probeLibrary("qgis", { config: normalizeConfig({}), environment: { PATH: join(appsRoot, "apps", "qgis", "bin") }, platform: WIN, home: base, knownDirs: [], bundleRoots: [], run: runOk("QGIS 4.2.3"), io: emptyDirs });
	assert.equal(qgis.found, true);
	assert.equal(qgis.root, appsRoot, "apps/<line>/bin resolves to the install root, not apps/<line>");
	// Contents/MacOS/bin/qgis_process -> the Contents/MacOS root.
	const macRoot = tree(t, { "Contents/MacOS/bin/qgis_process": true });
	const mac = probeLibrary("qgis", { config: normalizeConfig({}), environment: { PATH: join(macRoot, "Contents", "MacOS", "bin") }, platform: WIN, home: base, knownDirs: [], bundleRoots: [], run: runOk("QGIS 4.2.3"), io: emptyDirs });
	assert.equal(mac.found, true);
	assert.equal(mac.root, join(macRoot, "Contents", "MacOS"));
	// A bare command name has no root and must not derive JAVA_HOME / DOTNET_ROOT.
	const bareJava = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: "java.exe" } }), environment: {}, platform: WIN, home: base, knownDirs: [], run: runOk("java 25"), io: emptyDirs });
	assert.equal(bareJava.found, true);
	assert.equal(bareJava.root, null);
	assert.equal(Object.hasOwn(bareJava.env, "JAVA_HOME"), false);
	const bareDotnet = probeRuntime("dotnet", { config: normalizeConfig({ runtimes: { dotnet: "dotnet.exe" } }), environment: {}, platform: WIN, home: base, knownDirs: [], run: runOk("dotnet 11.0"), io: emptyDirs });
	assert.equal(bareDotnet.found, true);
	assert.equal(bareDotnet.root, null);
	assert.equal(Object.hasOwn(bareDotnet.env, "DOTNET_ROOT"), false);
	// A relative configured path also does not derive a home variable.
	const relative = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: "./bin/java" } }), environment: {}, platform: "linux", home: base, knownDirs: [], run: runOk("java 21"), io: emptyDirs });
	assert.equal(relative.found, true);
	assert.equal(Object.hasOwn(relative.env, "JAVA_HOME"), false);
	// An absolute root that does not exist (injected io) does not derive JAVA_HOME either.
	const virtualRoot = "C:\\VirtualJDK";
	const virtualExe = "C:\\VirtualJDK\\bin\\java.exe";
	const virtualIo = { readdirSync: noReaddir, statSync: (candidate) => ({ isFile: () => candidate === virtualExe, isDirectory: () => false }) };
	const virtual = probeRuntime("java", { config: normalizeConfig({ runtimes: { java: virtualExe } }), environment: {}, platform: WIN, home: base, knownDirs: [], run: runOk("java 21"), io: virtualIo });
	assert.equal(virtual.found, true);
	assert.equal(virtual.root, virtualRoot);
	assert.equal(Object.hasOwn(virtual.env, "JAVA_HOME"), false, "a non-existent root must not derive JAVA_HOME");
});

test("multi-interpreter bundles try every Python until one imports the module", (t) => {
	const base = scratch(t);
	const qgisRoot = tree(t, { "apps/qgis-ltr/bin/qgis_process.exe": true, "bin/python.exe": true, "apps/Python312/python.exe": true });
	const runtime = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": qgisRoot } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => { if (isPyProbe(args)) return exe.includes("Python312") ? pyOk("3.44.15") : { status: 1, stdout: "", stderr: "ModuleNotFoundError" }; return { status: 0, stdout: "QGIS 3.44.15", stderr: "" }; } });
	assert.equal(runtime.found, true);
	assert.equal(runtime.pyqgis.interpreter, join(qgisRoot, "apps", "Python312", "python.exe"));
	assert.equal(runtime.pyqgis.index, 1, "the successful interpreter index is recorded");
	assert.equal(runtime.pyqgis.version, "3.44.15");
	assert.equal(runtime.pythons.length, 2);
	// OSGeo4W bundle probes all interpreters too.
	const osgeo = tree(t, { "bin/gdalinfo.exe": true, "bin/python.exe": true, "apps/Python312/python.exe": true });
	const osgeoRuntime = probeRuntime("osgeo4w", { config: normalizeConfig({ runtimes: { osgeo4w: osgeo } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => { if (isPyProbe(args)) return exe.includes("Python312") ? pyOk("3.13.4") : { status: 1, stdout: "", stderr: "ModuleNotFoundError" }; return { status: 0, stdout: "x", stderr: "" }; } });
	assert.equal(osgeoRuntime.found, true);
	assert.equal(osgeoRuntime.python.interpreter, join(osgeo, "apps", "Python312", "python.exe"));
	assert.equal(osgeoRuntime.python.index, 1);
	assert.equal(osgeoRuntime.python.version, "3.13.4");
	// tools.qgis.root uses the same loop.
	const toolsRoot = tree(t, { "bin/qgis_process.exe": true, "bin/python.exe": true, "apps/Python312/python.exe": true });
	const tools = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: toolsRoot } } }), knownDirs: [], environment: {}, platform: WIN, home: base, run: (exe, args) => { if (isPyProbe(args)) return exe.includes("Python312") ? pyOk("4.2.3") : { status: 1, stdout: "", stderr: "ModuleNotFoundError" }; return { status: 0, stdout: "QGIS 4.2.3", stderr: "" }; } });
	assert.equal(tools.found, true);
	assert.equal(tools.python.interpreter, join(toolsRoot, "apps", "Python312", "python.exe"));
	assert.equal(tools.python.index, 1);
});

test("checked lists stay bounded with a long PATH and record actual candidates", (t) => {
	const base = scratch(t);
	const sep = process.platform === "win32" ? ";" : ":";
	const longDirs = Array.from({ length: 60 }, (_, index) => join(base, "path-" + index));
	const longPath = longDirs.join(sep);
	const known = Array.from({ length: 40 }, (_, index) => join(base, "known-" + index));
	const shapely = probeLibrary("shapely", { config: normalizeConfig({}), knownDirs: known, environment: { PATH: longPath }, platform: process.platform, home: base, run: (exe, args) => (isPyProbe(args) ? { status: 1, stdout: "", stderr: "ModuleNotFoundError" } : runFail()), io: emptyDirs });
	assert.equal(shapely.found, false);
	assert.ok(shapely.checked.includes("python-import"));
	assert.ok(shapely.checked.includes(process.platform === "win32" ? "python.exe" : "python3"));
	assert.ok(shapely.checked.includes("shapely"));
	assert.ok(shapely.checked.length <= 8, "shapely checked stays bounded: " + JSON.stringify(shapely.checked));
	assert.equal(shapely.checked.some((entry) => longDirs.includes(entry) || known.includes(entry)), false, "no PATH/known dir is recorded for a binary-less library");
	const nodeWs = join(base, "ws");
	mkdirSync(nodeWs, { recursive: true });
	writeFileSync(join(nodeWs, "package.json"), JSON.stringify({ dependencies: { leaflet: "^1.9.4" } }), "utf8");
	const leaflet = probeLibrary("leaflet", { config: normalizeConfig({}), knownDirs: known, environment: { PATH: longPath }, platform: process.platform, home: base, cwd: nodeWs, run: runFail, io: emptyDirs });
	assert.equal(leaflet.found, false);
	assert.ok(leaflet.checked.includes("node-dep"));
	assert.ok(leaflet.checked.includes("leaflet"));
	assert.ok(leaflet.checked.length <= 5, "node checked stays bounded: " + JSON.stringify(leaflet.checked));
	assert.equal(leaflet.checked.some((entry) => longDirs.includes(entry) || known.includes(entry)), false);
	// Docker images are recorded as attempted candidates.
	const dockerDir = tree(t, { "docker.exe": true });
	const geoserver = probeLibrary("geoserver", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: dockerDir }, platform: WIN, home: base, run: (exe, args) => (args[0] === "image" ? { status: 1, stdout: "", stderr: "No such image" } : runOk("Docker 27")()), io: emptyDirs });
	assert.equal(geoserver.checked.includes("runtime:docker"), true);
	assert.equal(geoserver.checked.includes("docker.osgeo.org/geoserver"), true);
	assert.equal(geoserver.checked.includes("geoserver"), true);
});

test("QGIS line classification prefers layout and line-specific wrappers over the version", (t) => {
	const base = scratch(t);
	// Future major (5.x) generic root belongs to the release train.
	const generic = tree(t, { "bin/qgis_process": true });
	const future = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 5.1.0") });
	assert.equal(future.found, true);
	assert.equal(future.version, "5.1.0");
	const futureLtr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 5.1.0") });
	assert.equal(futureLtr.found, false);
	// A 3.x non-LTS release stays on the release train.
	const release3 = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 3.42.0") });
	assert.equal(release3.found, true);
	const release3Ltr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 3.42.0") });
	assert.equal(release3Ltr.found, false);
	// A 3.x LTS build stays on the LTS train.
	const lts3 = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 3.40.12") });
	assert.equal(lts3.found, true);
	const lts3Release = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 3.40.12") });
	assert.equal(lts3Release.found, false);
	// The generic qgis_process.bat wrapper is NOT line-specific: it must still pass the version check.
	const genericWrapper = tree(t, { "bin/qgis_process.bat": true });
	const genericWrong = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [genericWrapper], environment: {}, platform: WIN, home: base, run: runOk("QGIS 3.44.15") });
	assert.equal(genericWrong.found, false, "the generic wrapper cannot bypass the version check");
	const genericRight = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [genericWrapper], environment: {}, platform: WIN, home: base, run: runOk("QGIS 4.2.3") });
	assert.equal(genericRight.found, true);
	assert.equal(genericRight.executable, join(genericWrapper, "bin", "qgis_process.bat"));
	const ltrGenericWrong = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [genericWrapper], environment: {}, platform: WIN, home: base, run: runOk("QGIS 4.2.3") });
	assert.equal(ltrGenericWrong.found, false);
	// A line-specific wrapper decides the line even when the banner disagrees.
	const releaseWrapper = tree(t, { "bin/qgis_process-qgis.bat": true });
	const releaseByWrapper = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [releaseWrapper], environment: {}, platform: WIN, home: base, run: runOk("QGIS 3.44.15") });
	assert.equal(releaseByWrapper.found, true, "the line-specific wrapper is authoritative");
	assert.equal(releaseByWrapper.executable, join(releaseWrapper, "bin", "qgis_process-qgis.bat"));
	assert.equal(probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [releaseWrapper], environment: {}, platform: WIN, home: base, run: runOk("QGIS 3.44.15") }).found, false);
	const ltrWrapper = tree(t, { "bin/qgis_process-qgis-ltr.bat": true });
	const ltrByWrapper = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [ltrWrapper], environment: {}, platform: WIN, home: base, run: runOk("QGIS 4.2.3") });
	assert.equal(ltrByWrapper.found, true);
	// A layout-specific apps/qgis root is authoritative even with a 3.x banner.
	const releaseLayout = tree(t, { "apps/qgis/bin/qgis_process.exe": true });
	const releaseByLayout = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [releaseLayout], environment: {}, platform: WIN, home: base, run: runOk("QGIS 3.44.15") });
	assert.equal(releaseByLayout.found, true);
	assert.equal(releaseByLayout.executable, join(releaseLayout, "apps", "qgis", "bin", "qgis_process.exe"));
	// A mapserv-only root is accepted and recorded without spawning.
	const mapservOnly = tree(t, { "bin/qgis_mapserv.fcgi": true });
	const spawned = [];
	const mapserv = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [mapservOnly], environment: {}, platform: WIN, home: base, run: (exe) => { spawned.push(exe); return runFail(); } });
	assert.equal(mapserv.found, true);
	assert.equal(mapserv.executable, join(mapservOnly, "bin", "qgis_mapserv.fcgi"));
	assert.equal(mapserv.version, null);
	assert.deepEqual(mapserv.binaries.qgis["qgis_mapserv.fcgi"], join(mapservOnly, "bin", "qgis_mapserv.fcgi"));
	assert.deepEqual(spawned, []);
});

test("GRASS versioned wrappers are found through tools.grass.root, extraPaths and PATH", (t) => {
	const base = scratch(t);
	const root = tree(t, { "bin/grass86.bat": true });
	const wrapper = join(root, "bin", "grass86.bat");
	const viaRoot = probeLibrary("grass", { config: normalizeConfig({ tools: { grass: { root } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runOk("GRASS 8.6.0") });
	assert.equal(viaRoot.found, true);
	assert.equal(viaRoot.source, "config");
	assert.equal(viaRoot.binaries.grass.path, wrapper);
	assert.equal(viaRoot.executable, wrapper);
	assert.equal(viaRoot.root, root);
	assert.equal(viaRoot.binaries.grass.version, "8.6.0");
	const viaExtra = probeLibrary("grass", { config: normalizeConfig({ discovery: { extraPaths: [join(root, "bin")] } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runOk("GRASS 8.6.0") });
	assert.equal(viaExtra.found, true);
	assert.equal(viaExtra.source, "config");
	assert.equal(viaExtra.binaries.grass.path, wrapper);
	const viaPath = probeLibrary("grass", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: join(root, "bin") }, platform: WIN, home: base, run: runOk("GRASS 8.6.0") });
	assert.equal(viaPath.found, true);
	assert.equal(viaPath.source, "path");
	assert.equal(viaPath.binaries.grass.path, wrapper);
	assert.equal(viaPath.root, root);
	// scanConfiguredEntry also resolves the versioned wrapper from a root.
	assert.deepEqual(scanConfiguredEntry({ root }, ["grass"], WIN), [{ binary: "grass", path: wrapper }]);
	// A directory without a wrapper still yields null (readdir failures are tolerated).
	const empty = tree(t, { "bin/readme.txt": true });
	assert.equal(probeLibrary("grass", { config: normalizeConfig({ tools: { grass: { root: empty } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: runOk("GRASS") }).found, false);
});

test("node dependencies distinguish declared ranges from installed packages", (t) => {
	const base = scratch(t);
	const ws = join(base, "ws");
	mkdirSync(join(ws, "node_modules", "maplibre-gl"), { recursive: true });
	writeFileSync(join(ws, "node_modules", "maplibre-gl", "package.json"), JSON.stringify({ version: "6.17.0" }), "utf8");
	writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { "maplibre-gl": "^6.17.0", leaflet: "^1.9.4" } }), "utf8");
	const config = normalizeConfig({});
	const installed = probeLibrary("maplibre-gl-js", { config, knownDirs: [], environment: { PATH: "" }, platform: "linux", home: base, cwd: ws, run: runFail, io: emptyDirs });
	assert.equal(installed.found, true);
	assert.equal(installed.source, "node-dep");
	assert.deepEqual(installed.node, { module: "maplibre-gl", version: "6.17.0", declared: "^6.17.0", installed: true, workdir: ws });
	const declared = probeLibrary("leaflet", { config, knownDirs: [], environment: { PATH: "" }, platform: "linux", home: base, cwd: ws, run: runFail, io: emptyDirs });
	assert.equal(declared.found, false);
	assert.equal(declared.source, "missing");
	assert.deepEqual(declared.node, { module: "leaflet", version: null, declared: "^1.9.4", installed: false, workdir: ws });
	assert.match(declared.error, /npm install/u);
	// summarizeEnvironment never reports a declared range as the version.
	const summary = summarizeEnvironment({ tools: { installed, declared } });
	assert.equal(summary.installed.version, "6.17.0");
	assert.equal(summary.installed.source, "node-dep");
	assert.equal(summary.installed.declared, "^6.17.0");
	assert.deepEqual(summary.installed.node, { module: "maplibre-gl", installed: true, version: "6.17.0", declared: "^6.17.0" });
	assert.equal(summary.declared.version, null);
	assert.equal(summary.declared.source, "missing");
	assert.equal(summary.declared.declared, "^1.9.4");
	assert.deepEqual(summary.declared.node, { module: "leaflet", installed: false, version: null, declared: "^1.9.4" });
	// Installed without a declared range, and installed with a malformed package.json.
	const undeclared = join(base, "undeclared");
	mkdirSync(join(undeclared, "node_modules", "leaflet"), { recursive: true });
	writeFileSync(join(undeclared, "node_modules", "leaflet", "package.json"), JSON.stringify({ name: "leaflet" }), "utf8");
	const noVersion = probeLibrary("leaflet", { config, knownDirs: [], environment: { PATH: "" }, platform: "linux", home: base, cwd: undeclared, run: runFail, io: emptyDirs });
	assert.equal(noVersion.found, true);
	assert.deepEqual(noVersion.node, { module: "leaflet", version: null, declared: null, installed: true, workdir: undeclared });
	writeFileSync(join(undeclared, "node_modules", "leaflet", "package.json"), "{bad", "utf8");
	const malformed = probeLibrary("leaflet", { config, knownDirs: [], environment: { PATH: "" }, platform: "linux", home: base, cwd: undeclared, run: runFail, io: emptyDirs });
	assert.equal(malformed.found, true);
	assert.equal(malformed.node.installed, true);
	assert.equal(malformed.node.version, null);
});

test("discovery cache TTL starts at probe completion and refresh does not double-probe", (t) => {
	const base = scratch(t);
	const root = tree(t, { "bin/duckdb.exe": true });
	let clock = 10_000;
	let probes = 0;
	const discovery = createDiscovery({
		config: normalizeConfig({ runtimes: { duckdb: root }, discovery: { cacheTtlMs: 1000 } }),
		knownDirs: [],
		prefs: createPrefsStore({ dataRoot: join(base, "dsh") }),
		environment: { PATH: "" },
		platform: WIN,
		home: base,
		now: () => clock,
		io: emptyDirs,
		run: () => {
			probes += 1;
			clock += 500; // the probe is slower than a fraction of the TTL
			return { status: 0, stdout: "DuckDB 1.1.0", stderr: "" };
		}
	});
	const first = discovery.discover();
	assert.equal(first.cached, false);
	const completion = clock;
	assert.equal(first.cachedAt, new Date(completion).toISOString(), "cachedAt is the completion time");
	assert.equal(first.snapshot.checkedAt, new Date(completion).toISOString());
	assert.equal(first.snapshot.runtimes.duckdb.found, true);
	const probesAfterFirst = probes;
	assert.ok(probesAfterFirst >= 1);
	const second = discovery.discover();
	assert.equal(second.cached, true, "a slow probe is not born expired");
	assert.equal(probes, probesAfterFirst, "the cached snapshot avoids a duplicate full probe");
	clock = completion + 600;
	assert.equal(discovery.discover().cached, true, "TTL counts from completion");
	clock = completion + 1000; // exactly ttl after completion: expired
	const third = discovery.discover();
	assert.equal(third.cached, false);
	assert.ok(Date.parse(third.cachedAt) > completion, "the refreshed cachedAt moves forward");
	const probesAfterThird = probes;
	assert.ok(probesAfterThird > probesAfterFirst);
	// refresh forces exactly one probe; the following call reuses the refreshed snapshot.
	const beforeRefresh = probes;
	const refreshed = discovery.discover({ refresh: true });
	assert.equal(refreshed.cached, false);
	assert.ok(probes > beforeRefresh);
	const probesAfterRefresh = probes;
	const afterRefresh = discovery.discover();
	assert.equal(afterRefresh.cached, true);
	assert.equal(afterRefresh.snapshot, refreshed.snapshot);
	assert.equal(probes, probesAfterRefresh, "/refresh followed by a read does not probe twice");
	// A non-monotonic clock invalidates instead of serving a stale entry.
	clock -= 100_000;
	const rolled = discovery.discover();
	assert.equal(rolled.cached, false);
	assert.ok(probes > probesAfterRefresh);
});

test("defensive probe branches tolerate throwing io and malformed inputs", () => {
	// isDirectory/isFile catch a throwing statSync.
	const throwingIo = { statSync: () => { throw new Error("EACCES"); }, readdirSync: noReaddir };
	const runtime = probeRuntime("java", { config: normalizeConfig({}), environment: { PATH: "/fake" }, platform: "linux", home: "/tmp", knownDirs: [], io: throwingIo, run: runFail });
	assert.equal(runtime.found, false);
	assert.equal(findInDirectory("/fake", "java", "linux", throwingIo), null);
	// scanConfiguredEntry catches a throwing getter and returns an empty list.
	const hostile = { binaries: { gdalinfo: "/x" } };
	Object.defineProperty(hostile, "root", { get() { throw new Error("boom"); } });
	assert.deepEqual(scanConfiguredEntry(hostile, ["gdalinfo"], WIN, throwingIo), []);
	// probeRuntime catches a throwing knownDirectories/io seam and degrades to a structured record.
	const throwingPrefs = { get read() { throw new Error("prefs getter exploded"); } };
	const degraded = probeRuntime("osgeo4w", { config: normalizeConfig({}), prefs: throwingPrefs, environment: {}, platform: WIN, home: "/tmp", bundleRoots: [], io: throwingIo });
	assert.equal(degraded.found, false);
	// probeLibrary catches an exception thrown by injected runtime records and degrades.
	const badOptions = { config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: "/tmp", knownDirs: [], io: throwingIo };
	Object.defineProperty(badOptions, "runtimeRecords", { get() { throw new Error("runtime records exploded"); } });
	const library = probeLibrary("gdal", badOptions);
	assert.equal(library.found, false);
	assert.match(library.error, /runtime records exploded/u);
	// A record whose checked array is hostile still yields a structured fallback.
	const badNow = probeRuntime("java", { config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: "/tmp", knownDirs: [], run: runFail, now: () => { throw new Error("clock exploded"); } });
	assert.equal(badNow.found, false);
	assert.equal(badNow.error, "clock exploded");
});

test("matchesQgisLine handles unknown version majors and odd banners", (t) => {
	const base = scratch(t);
	const generic = tree(t, { "bin/qgis_process": true });
	// Unknown/unsupported major versions are never claimed by either line.
	for (const banner of ["QGIS 2.18.0", "QGIS abc", "QGIS"]) {
		const release = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk(banner) });
		const ltr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk(banner) });
		assert.equal(release.found, false, banner + " must not be claimed by the release line");
		assert.equal(ltr.found, false, banner + " must not be claimed by the LTS line");
	}
	// A version suffix that states LTR/LTS pins a generic root to the LTS line.
	const ltrMarker = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 4.2.3-LTR") });
	assert.equal(ltrMarker.found, true);
	assert.equal(probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [generic], environment: {}, platform: "linux", home: base, run: runOk("QGIS 4.2.3-LTR") }).found, false);
});

test("QGIS tools root resolves PyQGIS line by version for python-only roots", (t) => {
	const base = scratch(t);
	const pyRoot = tree(t, { "bin/python.exe": true });
	const ltr = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: pyRoot } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => (isPyProbe(args) ? pyOk("3.44.15") : runFail()) });
	assert.equal(ltr.found, true);
	assert.equal(ltr.runtime, "qgis-ltr", "a 3.44 PyQGIS-only root resolves to the LTS line");
	assert.equal(ltr.python.interpreter, join(pyRoot, "bin", "python.exe"));
	assert.equal(ltr.executable, join(pyRoot, "bin", "python.exe"));
	const release = probeLibrary("qgis", { config: normalizeConfig({ tools: { qgis: { root: pyRoot } } }), knownDirs: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => (isPyProbe(args) ? pyOk("4.2.3") : runFail()) });
	assert.equal(release.found, true);
	assert.equal(release.runtime, "qgis");
	assert.equal(release.python.version, "4.2.3");
});

test("QGIS library root preference and Python-only runtime coverage", (t) => {
	const base = scratch(t);
	// A Python-only runtime record has no binaries; the library falls back to python-import.
	const pyOnly = tree(t, { "bin/python.exe": true });
	const snapshot = discoverTools({ config: normalizeConfig({ runtimes: { "qgis-ltr": pyOnly } }), knownDirs: [], bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => (isPyProbe(args) ? pyOk("3.44.15") : runFail()) });
	assert.equal(snapshot.runtimes["qgis-ltr"].found, true);
	assert.equal(snapshot.tools.qgis.found, true);
	assert.equal(snapshot.tools.qgis.source, "python-import");
	assert.equal(snapshot.tools.qgis.python.module, "qgis");
	assert.equal(snapshot.tools.qgis.root, pyOnly);
	assert.equal(snapshot.tools.qgis.python.index, 0);
});

/** Locate a usable Python interpreter for the real-subprocess test, or null. */
function findRealPython() {
	for (const candidate of [process.env.OPENGIS_PYTHON, "python", "python3"]) {
		if (typeof candidate !== "string" || candidate.length === 0) continue;
		const probe = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 5000 });
		if (probe.error === undefined && probe.status === 0) return candidate;
	}
	return null;
}
