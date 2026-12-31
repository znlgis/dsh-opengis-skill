import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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
	assert.equal(probePythonModule("python", "shapely", { run: runOk("2.2.0\n") }).ok, true);
	assert.equal(probePythonModule("python", "shapely", { run: runOk("2.2.0") }).version, "2.2.0");
	assert.equal(probePythonModule("python", "whitebox", { run: runOk("unknown") }).version, "unknown");
	assert.equal(probePythonModule("python", "x", { run: runFail }).ok, false);
	assert.equal(probePythonModule("python", "x", { run: () => ({ status: 1, stdout: "", stderr: "", error: new Error("spawn failed") }) }).error, "spawn failed");
	assert.equal(probePythonModule("python", "x", { run: () => null }).error, "probe returned no result");
	assert.equal(probePythonModule("python", "x", { run: () => { throw new Error("nope"); } }).ok, false);
	const emptyLast = probePythonModule("python", "x", { run: runOk("") });
	assert.equal(emptyLast.ok, true);
	assert.equal(emptyLast.version, null);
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
	const found = probeLibrary("qgis", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), io: emptyDirs, run: (exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "ModuleNotFoundError" } : { status: 0, stdout: "QGIS 3.44", stderr: "" }) });
	assert.equal(found.found, false);
	assert.equal(found.source, "missing");
	assert.ok(found.checked.includes("python-import"));
	const py = probeLibrary("shapely", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), run: (exe, args) => (args[0] === "-c" ? { status: 0, stdout: "2.2.0\n", stderr: "" } : { status: 1, stdout: "", stderr: "" }), io: emptyDirs });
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
	assert.equal(node.node.version, "6.17.0");
	const declaredOnly = probeLibrary("leaflet", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: join(base, "empty-ws"), run: runFail, io: emptyDirs });
	assert.equal(declaredOnly.found, false);
	// A declared (not installed) node dependency is reported with its version range.
	writeFileSync(join(ws, "package.json"), JSON.stringify({ dependencies: { leaflet: "^1.9.4" } }), "utf8");
	const leafletDeclared = probeLibrary("leaflet", { knownDirs: [], config: normalizeConfig({}), environment: { PATH: "" }, platform: "linux", home: join(base, "home"), cwd: ws, run: runFail, io: emptyDirs });
	assert.equal(leafletDeclared.found, true);
	assert.equal(leafletDeclared.node.version, "^1.9.4");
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
	// A sensitive env name in the tool config is not injected into probe subprocesses.
	const seen = [];
	const config = normalizeConfig({ tools: { gdal: { env: { GDAL_DATA: "C:/gdal", MY_TOKEN: "secret" } } } });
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
		assert.equal(declared.source, "node-dep");
		assert.equal(declared.node.version, "^1.9.4");
		// A node_modules package.json without a version yields a null installed version.
		mkdirSync(join(ws, "node_modules", "leaflet"), { recursive: true });
		writeFileSync(join(ws, "node_modules", "leaflet", "package.json"), JSON.stringify({ name: "leaflet" }), "utf8");
		const installed = probeLibrary("leaflet", { config: normalizeConfig({}), knownDirs: [], environment: { PATH: "" }, platform: "linux", home: ws, cwd: ws, io: emptyDirs, run: runFail });
		assert.equal(installed.node.version, "^1.9.4");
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
	const ltr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [osgeo], environment: {}, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.44.17-Solothurn\n", stderr: "" } : { status: 0, stdout: "QGIS 3.44.17-Solothurn", stderr: "" }, io: undefined });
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
		return args[0] === "-c" ? { status: 0, stdout: isRelease ? "4.2.3\n" : "3.44.15\n", stderr: "" } : { status: 0, stdout: isRelease ? "QGIS 4.2.3" : "QGIS 3.44.15", stderr: "" };
	};
	const ltrDetected = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [releaseRoot, ltrRoot], environment: {}, platform: WIN, home: base, run: lineRun });
	assert.equal(ltrDetected.found, true);
	assert.equal(ltrDetected.root, ltrRoot);
	assert.equal(ltrDetected.executable, join(ltrRoot, "bin", "qgis_process.exe"));
	assert.equal(ltrDetected.version, "3.44.15");
	const releaseOnLtr = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [ltrRoot], environment: {}, platform: WIN, home: base, run: () => ({ status: 0, stdout: "QGIS 3.44.15", stderr: "" }) });
	assert.equal(releaseOnLtr.found, false, "a 3.x root is not claimed by the release line when it has no release wrapper");
	// Explicit configuration is never reclassified by the version banner: a configured LTS root works for qgis-ltr and the reverse for qgis.
	const explicitLtr = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": ltrRoot } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.44.15\n", stderr: "" } : { status: 0, stdout: "QGIS 3.44.15", stderr: "" } });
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
	const ltrOnly = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": join(osgeo, "apps", "qgis-ltr", "bin") } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.44.17\n", stderr: "" } : { status: 0, stdout: "QGIS 3.44.17", stderr: "" } });
	assert.equal(ltrOnly.found, true);
	assert.equal(ltrOnly.prefix, join(osgeo, "apps", "qgis-ltr"));
	assert.equal(ltrOnly.root, osgeo);
	assert.equal(ltrOnly.source, "config");
	// Python-only QGIS install (no qgis_process): PyQGIS still satisfies the qgis library.
	const pyOnly = tree(t, { "bin/python.exe": true, "apps/Python312/python.exe": true, "apps/Python312/Lib/site-packages/qgis/core.py": true, "bin/qgis_process-qgis-ltr.bat": true });
	const pyOnlyRuntime = probeRuntime("qgis-ltr", { config: normalizeConfig({ runtimes: { "qgis-ltr": pyOnly } }), bundleRoots: [], environment: {}, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.44.15\n", stderr: "" } : { status: 1, stdout: "", stderr: "" } });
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
	const pyGenericLtr = probeRuntime("qgis-ltr", { config: normalizeConfig({}), bundleRoots: [pyGeneric], environment: {}, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.44.15\n", stderr: "" } : { status: 1, stdout: "", stderr: "" } });
	assert.equal(pyGenericLtr.found, true);
	assert.equal(pyGenericLtr.pyqgis.version, "3.44.15");
	assert.equal(pyGenericLtr.executable, join(pyGeneric, "bin", "python.exe"));
	const pyGenericRelease = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [pyGeneric], environment: {}, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "4.2.3\n", stderr: "" } : { status: 1, stdout: "", stderr: "" } });
	assert.equal(pyGenericRelease.found, true);
	assert.equal(pyGenericRelease.version, "4.2.3");
	const pyGenericWrong = probeRuntime("qgis", { config: normalizeConfig({}), bundleRoots: [pyGeneric], environment: {}, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.44.15\n", stderr: "" } : { status: 1, stdout: "", stderr: "" } });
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
	const osgeoRuntime = probeRuntime("osgeo4w", { config: normalizeConfig({ runtimes: { osgeo4w: osgeo } }), bundleRoots: [], environment: { PATH: "" }, platform: WIN, home: base, run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.13.4\n", stderr: "" } : runOk("x")() });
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
		run: (exe, args) => args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: /java/iu.test(exe) ? "java 25.0.5" : exe.includes("pdal") ? "pdal 2.10.0" : "GDAL 3.13.4", stderr: "" }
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
		run: (exe, args) => args[0] === "-c" ? { status: 0, stdout: "3.44.15\n", stderr: "" } : { status: 0, stdout: exe.includes("qgis-ltr") ? "QGIS 3.44.15" : "QGIS 4.2.3", stderr: "" }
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
	const none = discoverTools({ ...options, config: normalizeConfig({}), bundleRoots: [], run: (exe, args) => args[0] === "-c" ? { status: 1, stdout: "", stderr: "ModuleNotFoundError" } : { status: 1, stdout: "", stderr: "" } });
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
